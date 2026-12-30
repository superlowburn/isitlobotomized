import { CACHE_TTL_MS, MAX_FALLBACK_AGE_MS, MIN_POSTS_FOR_VERDICT, MODELS, WINDOW_HOURS } from "./config.ts";
import { fetchHackerNews } from "./hackernews.ts";
import { arcticShiftFreshness } from "./source-check.ts";
import { fetchAllSubreddits, fetchCommentsForPost } from "./reddit.ts";
import { buildPulseSnapshot, classifyPost, evaluateComments, presentModel, scoreModel } from "./scorer.ts";
import { fetchAllOfficialStatuses } from "./status_pages.ts";
import type { BaselineInfo, HnHistorySample, ModelConfig, ModelPulse, OfficialStatus, PulseSnapshot, RedditPost } from "./types.ts";

let cachedSnapshot: PulseSnapshot | null = null;
let cachedAtMs = 0;
let inFlight: Promise<PulseSnapshot> | null = null;
let lastForcedRefreshMs = 0;

const MIN_FORCE_REFRESH_INTERVAL_MS = 30_000; // 30s cooldown on ?refresh=1

export interface PulseOptions {
  forceRefresh?: boolean;
  baselines?: Partial<Record<ModelConfig["id"], BaselineInfo>>;
}

export function hasHackerNewsHistory(baseline: BaselineInfo | null): baseline is BaselineInfo {
  return !!baseline && baseline.samples >= 3 && (baseline.days ?? 0) >= 3;
}

function hnHistoricalComplaints(baseline: BaselineInfo): number {
  return (baseline.avgComplaints ?? 0) * baseline.samples;
}

function describeBaseline(model: ModelPulse, baseline: BaselineInfo | null, source: "reddit" | "hackernews"): string {
  const name = source === "hackernews" ? "Hacker News" : "Reddit";
  if (model.communityStatus === "unknown") return "Not enough current " + name + " data to compare with history.";
  if (typeof model.baselineRatio === "number") {
    return "Complaint rate: " + model.baselineRatio.toFixed(1) + "× the " + name + " average over " + (source === "hackernews" ? (baseline?.days ?? 0) + " previous daily windows" : "the previous 14 days") + ".";
  }
  const enough = source === "hackernews" ? hasHackerNewsHistory(baseline) : !!baseline && baseline.samples >= 6;
  if (enough) return "Previous " + name + " complaints were too few for a reliable comparison.";
  return "Not enough " + name + " history yet to tell whether this complaint level is unusual.";
}

function hnSummary(model: ModelPulse, official: OfficialStatus | null): string {
  let summary: string;
  const complaints = model.counts.nerfReports + model.counts.outageReports;
  if (model.communityStatus === "unknown") {
    summary = "Not enough recent Reddit or Hacker News posts about " + model.name + " to call it right now.";
  } else if (model.communityStatus === "green") {
    summary = complaints === 0
      ? "No complaints found in the Hacker News posts scanned."
      : complaints + " complaint" + (complaints === 1 ? "" : "s") + " found in " + model.counts.totalScanned + " Hacker News posts.";
  } else {
    const themes = model.topThemes.slice(0, 2).join(" and ");
    summary = complaints + " complaints found in " + model.counts.totalScanned + " Hacker News posts" + (themes ? ", including " + themes : "") + ".";
  }
  return official && official.indicator !== "none" ? "Official status: " + official.description + ". " + summary : summary;
}

function shortenReceipt(title: string): string {
  if (title.length <= 260) return title;
  const sentences = title.split(/(?<=[.!?])\s+/);
  const flagged = sentences.find((s) => classifyPost({
    id: "", subreddit: "Hacker News", title: s, selftext: "", createdUtc: 0, score: 0, numComments: 0, permalink: "", url: "",
  }).category !== "neutral");
  const text = flagged ?? title;
  return text.length <= 260 ? text : text.slice(0, 257).trimEnd() + "...";
}

export async function computeFreshSnapshot(
  baselines?: Partial<Record<ModelConfig["id"], BaselineInfo>>,
  previous?: PulseSnapshot | null,
  hnBaselines?: Partial<Record<ModelConfig["id"], BaselineInfo>> | (() => Promise<Partial<Record<ModelConfig["id"], BaselineInfo>> | null>),
): Promise<PulseSnapshot> {
  const allSubreddits = MODELS.flatMap((m) => m.subreddits);
  const fetchPrimary = async (): Promise<Map<string, { posts: RedditPost[]; complete: boolean }>> => {
    const availability = await arcticShiftFreshness();
    if (availability.fresh) return fetchAllSubreddits(allSubreddits, WINDOW_HOURS);
    console.warn("[pulse] " + availability.reason + "; using Hacker News fallback");
    return new Map(allSubreddits.map((sub) => [sub, { posts: [], complete: false }]));
  };
  const [bySubreddit, officialStatuses] = await Promise.all([
    fetchPrimary(),
    fetchAllOfficialStatuses(),
  ]);
  const nowSec = Math.floor(Date.now() / 1000);

  // Comment corroboration: inspect top replies on up to 6 flagged complaint threads
  const flaggedCandidates: RedditPost[] = [];
  const seenIds = new Set<string>();
  for (const model of MODELS) {
    for (const sub of model.subreddits) {
      for (const post of bySubreddit.get(sub)?.posts ?? []) {
        if (seenIds.has(post.id) || post.numComments <= 0) continue;
        const pre = classifyPost(post, nowSec);
        if (pre.category === "nerf" || pre.category === "outage") {
          seenIds.add(post.id);
          flaggedCandidates.push(post);
        }
      }
    }
  }
  const toCheck = flaggedCandidates
    .sort((a, b) => b.numComments - a.numComments)
    .slice(0, 4);
  for (let i = 0; i < toCheck.length; i++) {
    const post = toCheck[i];
    const comments = await fetchCommentsForPost(post.id, 15);
    if (comments.length > 0) {
      post.commentConsensus = evaluateComments(comments);
    }
    if (i < toCheck.length - 1) {
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  let canBackfill = false;
  const hnHistory: HnHistorySample[] = [];
  let resolvedHnBaselines: Partial<Record<ModelConfig["id"], BaselineInfo>> = {};
  const getHackerNews = async (model: ModelConfig) => fetchHackerNews(model);
  if (MODELS.some((model) => {
    const posts = model.subreddits.flatMap((sub) => bySubreddit.get(sub)?.posts ?? []);
    if (!model.subreddits.every((sub) => bySubreddit.get(sub)?.complete ?? false)) return true;
    return scoreModel(model, posts, false, nowSec).counts.totalScanned < MIN_POSTS_FOR_VERDICT;
  })) {
    if (typeof hnBaselines === "function") {
      const loaded = await hnBaselines().catch(() => null);
      resolvedHnBaselines = { ...(loaded ?? {}) };
      canBackfill = loaded !== null;
    } else {
      resolvedHnBaselines = hnBaselines ?? {};
    }
  }

  const modelPulses: ModelPulse[] = [];
  for (const model of MODELS) {
    const posts = model.subreddits.flatMap((sub) => bySubreddit.get(sub)?.posts ?? []);
    const complete = model.subreddits.every((sub) => bySubreddit.get(sub)?.complete ?? false);
    const official = officialStatuses[model.id] ?? null;
    const reddit = scoreModel(model, posts, !complete, nowSec, {
      officialStatus: official,
      baseline: baselines?.[model.id] ?? null,
      windowHours: WINDOW_HOURS,
    });
    reddit.source = "reddit";
    reddit.baselineNote = describeBaseline(reddit, baselines?.[model.id] ?? null, "reddit");
    if (complete && reddit.counts.totalScanned >= MIN_POSTS_FOR_VERDICT) {
      modelPulses.push(reddit);
      continue;
    }

    const hn = await getHackerNews(model);
    if (hn.complete && hn.posts.length >= MIN_POSTS_FOR_VERDICT && canBackfill &&
        !hasHackerNewsHistory(resolvedHnBaselines[model.id] ?? null) &&
        !(resolvedHnBaselines[model.id]?.samples)) {
      const samples: HnHistorySample[] = [];
      // Seven previous, non-overlapping 24-hour windows from the same source.
      for (let day = 1; day <= 7; day += 3) {
        const days = [day, day + 1, day + 2].filter((d) => d <= 7);
        const batch = await Promise.all(days.map(async (d) => {
          const end = nowSec - d * 86400;
          const past = await fetchHackerNews(model, end, WINDOW_HOURS);
          if (!past.complete) return null;
          const scored = scoreModel(model, past.posts, false, end, { windowHours: WINDOW_HOURS });
          if (scored.counts.totalScanned < MIN_POSTS_FOR_VERDICT) return null;
          return {
            model: model.id,
            dataAsOf: new Date(end * 1000).toISOString(),
            complaintRate: scored.complaintRate ?? 0,
            complaints: scored.counts.nerfReports + scored.counts.outageReports,
            totalPosts: scored.counts.totalScanned,
          } satisfies HnHistorySample;
        }));
        for (const s of batch) if (s) samples.push(s);
      }
      hnHistory.push(...samples);
      if (samples.length) {
        resolvedHnBaselines[model.id] = {
          avgComplaintRate: samples.reduce((sum, s) => sum + s.complaintRate, 0) / samples.length,
          avgComplaints: samples.reduce((sum, s) => sum + s.complaints, 0) / samples.length,
          samples: samples.length,
          days: new Set(samples.map((s) => s.dataAsOf.slice(0, 10))).size,
        };
      }
    }
    let fallback: ModelPulse | null = null;
    if (hn) {
      const baseline = resolvedHnBaselines?.[model.id] ?? null;
      // Ratios based on only a handful of historical complaints exaggerate small changes.
      const usableBaseline =
        hasHackerNewsHistory(baseline) && hnHistoricalComplaints(baseline) >= 10 ? baseline : null;
      fallback = scoreModel(model, hn.posts, !hn.complete, nowSec, {
        officialStatus: official,
        baseline: usableBaseline,
        windowHours: WINDOW_HOURS,
      });
      fallback.source = "hackernews";
      fallback.subreddits = [];
      fallback.baselineNote = describeBaseline(fallback, baseline, "hackernews");
      fallback.complaintVolumeRatio =
        usableBaseline && (usableBaseline.avgComplaints ?? 0) > 0 && fallback.communityStatus !== "unknown"
          ? Number(((fallback.counts.nerfReports + fallback.counts.outageReports) / usableBaseline.avgComplaints!).toFixed(2))
          : null;
      fallback.summary = hnSummary(fallback, official);
      fallback.receipts = fallback.receipts.map((r) => ({ ...r, title: shortenReceipt(r.title) }));
      if (hn.complete && fallback.counts.totalScanned >= MIN_POSTS_FOR_VERDICT) {
        modelPulses.push(fallback);
        continue;
      }
    }

    // Neither source gave a complete reading: reuse the last good one, with its original source, while recent.
    const last = previous?.models.find((m) => m.id === model.id);
    const lastAgeMs = last?.dataAsOf ? Date.now() - Date.parse(last.dataAsOf) : Infinity;
    if (last?.communityStatus && last.communityStatus !== "unknown" && lastAgeMs <= MAX_FALLBACK_AGE_MS) {
      const shown = presentModel(last.name, last.communityStatus, last.topThemes, last.counts, official);
      const reused: ModelPulse = {
        ...last,
        ...shown,
        officialStatus: official,
        stale: true,
        source: last.source ?? "reddit",
      };
      if (reused.source === "hackernews") reused.summary = hnSummary(reused, official);
      modelPulses.push(reused);
      continue;
    }

    // Show the actual, insufficient counts; never turn a small sample into a verdict.
    if (fallback && (hn?.complete || fallback.counts.totalScanned > reddit.counts.totalScanned) &&
        fallback.counts.totalScanned < MIN_POSTS_FOR_VERDICT) {
      modelPulses.push(fallback);
    } else if (!complete && reddit.counts.totalScanned < MIN_POSTS_FOR_VERDICT && fallback &&
               fallback.counts.totalScanned >= MIN_POSTS_FOR_VERDICT) {
      // A partial HN fetch is not published as a full reading.
      const empty = scoreModel(model, [], true, nowSec, { officialStatus: official, windowHours: WINDOW_HOURS });
      empty.source = "hackernews";
      empty.subreddits = [];
      empty.summary = hnSummary(empty, official);
      empty.baselineNote = describeBaseline(empty, resolvedHnBaselines?.[model.id] ?? null, "hackernews");
      modelPulses.push(empty);
    } else {
      if (!complete && reddit.counts.totalScanned >= MIN_POSTS_FOR_VERDICT) {
        const empty = scoreModel(model, [], true, nowSec, { officialStatus: official, windowHours: WINDOW_HOURS });
        empty.source = "reddit";
        empty.baselineNote = describeBaseline(empty, baselines?.[model.id] ?? null, "reddit");
        modelPulses.push(empty);
      } else {
        modelPulses.push(reddit);
      }
    }
  }

  const snapshot = buildPulseSnapshot(modelPulses, WINDOW_HOURS, CACHE_TTL_MS, new Date());
  if (hnHistory.length) snapshot.hnHistory = hnHistory;
  cachedSnapshot = snapshot;
  cachedAtMs = Date.now();
  return snapshot;
}

export async function getPulseSnapshot(options?: PulseOptions): Promise<PulseSnapshot> {
  const now = Date.now();
  const isFresh = cachedSnapshot !== null && now - cachedAtMs < CACHE_TTL_MS;

  if (options?.forceRefresh && now - lastForcedRefreshMs >= MIN_FORCE_REFRESH_INTERVAL_MS) {
    lastForcedRefreshMs = now;
    if (!inFlight) {
      inFlight = computeFreshSnapshot(options.baselines, cachedSnapshot).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  if (isFresh && cachedSnapshot) {
    return cachedSnapshot;
  }

  // If we have a stale snapshot, return it immediately and refresh in the background
  if (cachedSnapshot) {
    if (!inFlight) {
      inFlight = computeFreshSnapshot(options?.baselines, cachedSnapshot).finally(() => {
        inFlight = null;
      });
    }
    return cachedSnapshot;
  }

  // Cold start: wait for the first fetch
  if (!inFlight) {
    inFlight = computeFreshSnapshot(options?.baselines).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

export function warmPulseCache(): void {
  void getPulseSnapshot().catch((err) => {
    console.warn("[pulse] Warmup failed:", err instanceof Error ? err.message : err);
  });
}
