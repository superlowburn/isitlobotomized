import { CACHE_TTL_MS, MODELS, WINDOW_HOURS } from "./config.ts";
import { fetchAllSubreddits } from "./reddit.ts";
import { buildPulseSnapshot, scoreModel } from "./scorer.ts";
import type { PulseSnapshot } from "./types.ts";

let cachedSnapshot: PulseSnapshot | null = null;
let cachedAtMs = 0;
let inFlight: Promise<PulseSnapshot> | null = null;
let lastForcedRefreshMs = 0;

const MIN_FORCE_REFRESH_INTERVAL_MS = 30_000; // 30s cooldown on ?refresh=1

async function computeFreshSnapshot(): Promise<PulseSnapshot> {
  const allSubreddits = MODELS.flatMap((m) => m.subreddits);
  const bySubreddit = await fetchAllSubreddits(allSubreddits, WINDOW_HOURS);
  const nowSec = Math.floor(Date.now() / 1000);

  const modelPulses = MODELS.map((model) => {
    const posts = model.subreddits.flatMap((sub) => bySubreddit.get(sub)?.posts ?? []);
    const stale = model.subreddits.every((sub) => bySubreddit.get(sub)?.stale ?? true);
    return scoreModel(model, posts, stale, nowSec);
  });

  const snapshot = buildPulseSnapshot(modelPulses, WINDOW_HOURS, CACHE_TTL_MS, new Date());
  cachedSnapshot = snapshot;
  cachedAtMs = Date.now();
  return snapshot;
}

export async function getPulseSnapshot(options?: { forceRefresh?: boolean }): Promise<PulseSnapshot> {
  const now = Date.now();
  const isFresh = cachedSnapshot !== null && now - cachedAtMs < CACHE_TTL_MS;

  if (options?.forceRefresh && now - lastForcedRefreshMs >= MIN_FORCE_REFRESH_INTERVAL_MS) {
    lastForcedRefreshMs = now;
    if (!inFlight) {
      inFlight = computeFreshSnapshot().finally(() => {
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
      inFlight = computeFreshSnapshot().finally(() => {
        inFlight = null;
      });
    }
    return cachedSnapshot;
  }

  // Cold start: wait for the first fetch
  if (!inFlight) {
    inFlight = computeFreshSnapshot().finally(() => {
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
