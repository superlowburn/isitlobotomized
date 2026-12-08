import { CACHE_TTL_MS, MODELS, WINDOW_HOURS } from "./config.ts";
import { fetchAllSubreddits, fetchCommentsForPost } from "./reddit.ts";
import { buildPulseSnapshot, classifyPost, evaluateComments, scoreModel } from "./scorer.ts";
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

export async function computeFreshSnapshot(baselines?: Partial<Record<ModelConfig["id"], BaselineInfo>>): Promise<PulseSnapshot> {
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
    const stale = model.subreddits.every((sub) => bySubreddit.get(sub)?.stale ?? true);
    return scoreModel(model, posts, stale, nowSec, {
      officialStatus: officialStatuses[model.id] ?? null,
      baseline: baselines?.[model.id] ?? null,
    });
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
      inFlight = computeFreshSnapshot(options.baselines).finally(() => {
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
      inFlight = computeFreshSnapshot(options?.baselines).finally(() => {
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
