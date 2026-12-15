import { CACHE_TTL_MS, MAX_FALLBACK_AGE_MS, MODELS, WINDOW_HOURS } from "./config.ts";
import { fetchAllSubreddits, fetchCommentsForPost } from "./reddit.ts";
import { buildPulseSnapshot, classifyPost, evaluateComments, presentModel, scoreModel } from "./scorer.ts";
import { fetchAllOfficialStatuses } from "./status_pages.ts";
import type { BaselineInfo, ModelConfig, PulseSnapshot, RedditPost } from "./types.ts";

let cachedSnapshot: PulseSnapshot | null = null;
let cachedAtMs = 0;
let inFlight: Promise<PulseSnapshot> | null = null;
let lastForcedRefreshMs = 0;

const MIN_FORCE_REFRESH_INTERVAL_MS = 30_000; // 30s cooldown on ?refresh=1

export interface PulseOptions {
  forceRefresh?: boolean;
  baselines?: Partial<Record<ModelConfig["id"], BaselineInfo>>;
}

export async function computeFreshSnapshot(
  baselines?: Partial<Record<ModelConfig["id"], BaselineInfo>>,
  previous?: PulseSnapshot | null,
): Promise<PulseSnapshot> {
  const allSubreddits = MODELS.flatMap((m) => m.subreddits);
  const [bySubreddit, officialStatuses] = await Promise.all([
    fetchAllSubreddits(allSubreddits, WINDOW_HOURS),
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

  const modelPulses = MODELS.map((model) => {
    const posts = model.subreddits.flatMap((sub) => bySubreddit.get(sub)?.posts ?? []);
    const complete = model.subreddits.every((sub) => bySubreddit.get(sub)?.complete ?? false);
    const fresh = scoreModel(model, posts, !complete, nowSec, {
      officialStatus: officialStatuses[model.id] ?? null,
      baseline: baselines?.[model.id] ?? null,
      windowHours: WINDOW_HOURS,
    });
    if (complete) return fresh;
    // A failed fetch must not replace a good reading: reuse the last good one while it is recent.
    const last = previous?.models.find((m) => m.id === model.id);
    const lastAgeMs = last?.dataAsOf ? Date.now() - Date.parse(last.dataAsOf) : Infinity;
    if (last?.communityStatus && last.communityStatus !== "unknown" && lastAgeMs <= MAX_FALLBACK_AGE_MS) {
      const official = fresh.officialStatus ?? null;
      return {
        ...last,
        ...presentModel(last.name, last.communityStatus, last.topThemes, last.counts, official),
        officialStatus: official,
        stale: true,
      };
    }
    return fresh;
  });

  const snapshot = buildPulseSnapshot(modelPulses, WINDOW_HOURS, CACHE_TTL_MS, new Date());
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
