import { MAX_PAGES_PER_SUBREDDIT, PAGE_SIZE, PAUSE_BETWEEN_REQUESTS_MS, WINDOW_HOURS } from "./config.ts";
import type { RedditPost } from "./types.ts";

const ARCTIC_SHIFT_BASE = "https://arctic-shift.photon-reddit.com/api/posts/search";
const ARCTIC_SHIFT_COMMENTS = "https://arctic-shift.photon-reddit.com/api/comments/search";
const USER_AGENT = "isitlobotomized/0.1 (https://isitlobotomized.automadic.ai)";

interface ArcticShiftPost {
  id?: string;
  subreddit?: string;
  title?: string;
  selftext?: string;
  created_utc?: number;
  score?: number;
  num_comments?: number;
  permalink?: string;
  url?: string;
  stickied?: boolean;
  distinguished?: string | null;
}

interface ArcticShiftResponse {
  data?: ArcticShiftPost[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePost(raw: ArcticShiftPost, fallbackSub: string): RedditPost | null {
  if (!raw.id || !raw.title) return null;
  // Ignore pinned mod megathreads / announcements
  if (raw.stickied || raw.distinguished === "moderator") return null;

  const subreddit = raw.subreddit || fallbackSub;
  const permalink = raw.permalink || `/r/${subreddit}/comments/${raw.id}/`;
  const selftext = raw.selftext === "[removed]" || raw.selftext === "[deleted]" ? "" : (raw.selftext || "");

  return {
    id: raw.id,
    subreddit,
    title: raw.title.trim(),
    selftext: selftext.trim().slice(0, 1400),
    createdUtc: raw.created_utc ?? Math.floor(Date.now() / 1000),
    score: raw.score ?? 1,
    numComments: raw.num_comments ?? 0,
    permalink,
    url: `https://www.reddit.com${permalink}`,
  };
}

export interface SubredditFetch {
  posts: RedditPost[];
  /** false when a page failed after retries, so the 24h window is incomplete */
  complete: boolean;
}

// Arctic Shift answers 422 "Timeout. Maybe slow down a bit" under load; back off generously.
const RETRY_DELAYS_MS = [1500, 4000, 9000];

async function fetchPage(params: URLSearchParams): Promise<ArcticShiftPost[] | null> {
  const url = `${ARCTIC_SHIFT_BASE}?${params.toString()}`;
  let lastFailure = "";
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      const body = await res.text();
      if (res.ok) {
        const json = JSON.parse(body) as ArcticShiftResponse;
        if (Array.isArray(json.data)) return json.data;
      }
      lastFailure = `HTTP ${res.status} ${body.slice(0, 100)}`;
      if (!res.ok && !(res.status === 422 || res.status === 429 || res.status >= 500)) break;
    } catch (err) {
      lastFailure = err instanceof Error ? err.message : String(err);
    }
    if (attempt < RETRY_DELAYS_MS.length) await sleep(RETRY_DELAYS_MS[attempt]);
  }
  console.warn(`[reddit] ${params.get("subreddit")} failed: ${lastFailure}`);
  return null;
}

export async function fetchSubredditPosts(subreddit: string, windowHours = WINDOW_HOURS): Promise<SubredditFetch> {
  const after = Math.floor(Date.now() / 1000) - windowHours * 3600;
  const posts: RedditPost[] = [];
  let before: number | null = null;

  for (let page = 0; page < MAX_PAGES_PER_SUBREDDIT; page++) {
    const params = new URLSearchParams({ subreddit, after: String(after), limit: String(PAGE_SIZE), sort: "desc" });
    if (before !== null) params.set("before", String(before));
    const rows = await fetchPage(params);
    if (rows === null) {
      return { posts, complete: false };
    }
    for (const row of rows) {
      const post = normalizePost(row, subreddit);
      if (post) posts.push(post);
    }
    const oldest = rows.reduce((min, r) => Math.min(min, r.created_utc ?? Infinity), Infinity);
    if (rows.length < PAGE_SIZE || !Number.isFinite(oldest) || oldest <= after) return { posts, complete: true };
    before = oldest;
    await sleep(PAUSE_BETWEEN_REQUESTS_MS);
  }
  // Page cap reached: a healthy fetch of a very busy subreddit; coverageHours reports the shorter span.
  return { posts, complete: true };
}

export async function fetchCommentsForPost(postId: string, limit = 15): Promise<string[]> {
  if (!postId) return [];
  const cleanId = postId.replace(/^t3_/, "");
  const params = new URLSearchParams({
    link_id: cleanId,
    limit: String(limit),
    sort: "desc",
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${ARCTIC_SHIFT_COMMENTS}?${params.toString()}`, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return [];
    const json = (await res.json()) as { data?: Array<{ author?: string; body?: string }> };
    const rows = Array.isArray(json.data) ? json.data : [];
    return rows
      .filter((c) => c.author !== "AutoModerator" && c.body && c.body !== "[deleted]" && c.body !== "[removed]")
      .map((c) => String(c.body).trim().slice(0, 600))
      .filter(Boolean);
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

export async function fetchAllSubreddits(
  subreddits: string[],
  windowHours = WINDOW_HOURS,
): Promise<Map<string, SubredditFetch>> {
  const results = new Map<string, SubredditFetch>();
  // Sequential with a pause: parallel bursts trigger Arctic Shift's 422 rate limit.
  for (const sub of new Set(subreddits)) {
    results.set(sub, await fetchSubredditPosts(sub, windowHours));
    await sleep(PAUSE_BETWEEN_REQUESTS_MS);
  }
  return results;
}
