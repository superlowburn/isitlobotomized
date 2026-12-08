import { POSTS_PER_SUBREDDIT, WINDOW_HOURS } from "./config.ts";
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

const lastGoodBySubreddit = new Map<string, RedditPost[]>();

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

export async function fetchSubredditPosts(
  subreddit: string,
  windowHours = WINDOW_HOURS,
  limit = POSTS_PER_SUBREDDIT,
): Promise<{ posts: RedditPost[]; stale: boolean }> {
  const after = Math.floor(Date.now() / 1000) - windowHours * 3600;
  const params = new URLSearchParams({
    subreddit,
    after: String(after),
    limit: String(limit),
    sort: "desc",
  });
  const url = `${ARCTIC_SHIFT_BASE}?${params.toString()}`;

  const retryDelays = [700, 1600];

  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9000);
      const res = await fetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.ok) {
        const json = (await res.json()) as ArcticShiftResponse;
        const rows = Array.isArray(json.data) ? json.data : [];
        const posts = rows
          .map((row) => normalizePost(row, subreddit))
          .filter((p): p is RedditPost => p !== null);

        if (posts.length > 0) {
          lastGoodBySubreddit.set(subreddit, posts);
          return { posts, stale: false };
        }
        return { posts: lastGoodBySubreddit.get(subreddit) ?? [], stale: lastGoodBySubreddit.has(subreddit) };
      }

      const retryable = res.status === 422 || res.status === 429 || res.status >= 500;
      if (!retryable || attempt === retryDelays.length) {
        throw new Error(`HTTP ${res.status} for r/${subreddit}`);
      }
    } catch (err) {
      if (attempt === retryDelays.length) {
        console.warn(`[reddit] Failed to fetch r/${subreddit}:`, err instanceof Error ? err.message : err);
        const cached = lastGoodBySubreddit.get(subreddit);
        if (cached) {
          return { posts: cached, stale: true };
        }
        return { posts: [], stale: true };
      }
    }

    await sleep(retryDelays[attempt]);
  }

  return { posts: lastGoodBySubreddit.get(subreddit) ?? [], stale: true };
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
): Promise<Map<string, { posts: RedditPost[]; stale: boolean }>> {
  const unique = Array.from(new Set(subreddits));
  const results = new Map<string, { posts: RedditPost[]; stale: boolean }>();

  // Fetch sequentially with a short polite pause so Arctic Shift doesn't return 422
  for (let i = 0; i < unique.length; i++) {
    const sub = unique[i];
    const result = await fetchSubredditPosts(sub, windowHours);
    results.set(sub, result);
    if (i < unique.length - 1) {
      await sleep(320);
    }
  }

  return results;
}
