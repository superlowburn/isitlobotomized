import { POSTS_PER_SUBREDDIT, WINDOW_HOURS } from "./config.ts";
import type { RedditPost } from "./types.ts";

const ARCTIC_SHIFT_BASE = "https://arctic-shift.photon-reddit.com/api/posts/search";
const USER_AGENT = "isitlobotomized/0.1 (https://isitlobotomized.automadic.ai)";

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

async function fetchSubredditRssFallback(subreddit: string, afterUtc: number): Promise<RedditPost[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(`https://www.reddit.com/r/${encodeURIComponent(subreddit)}/new/.rss?limit=40`, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/atom+xml, application/xml, text/xml" },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return [];
    const xml = await res.text();
    const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
    const posts: RedditPost[] = [];
    for (const entry of entries) {
      const idMatch = entry.match(/<id>([^<]+)<\/id>/);
      const titleMatch = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/);
      const linkMatch = entry.match(/<link[^>]*href="([^"]+)"/);
      const updatedMatch = entry.match(/<(?:published|updated)>([^<]+)<\/(?:published|updated)>/);
      const contentMatch = entry.match(/<content[^>]*>([\s\S]*?)<\/content>/);
      if (!idMatch || !titleMatch) continue;
      const createdUtc = updatedMatch ? Math.floor(Date.parse(updatedMatch[1]) / 1000) : Math.floor(Date.now() / 1000);
      if (Number.isFinite(createdUtc) && createdUtc < afterUtc) continue;
      const rawLink = linkMatch ? decodeXmlEntities(linkMatch[1]) : `https://www.reddit.com/r/${subreddit}/`;
      const permalink = rawLink.replace(/^https?:\/\/(?:www\.)?reddit\.com/i, "");
      const bodyText = contentMatch
        ? decodeXmlEntities(contentMatch[1]).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1400)
        : "";
      posts.push({
        id: idMatch[1].replace(/^t3_/, ""),
        subreddit,
        title: decodeXmlEntities(titleMatch[1]).trim(),
        selftext: bodyText,
        createdUtc: Number.isFinite(createdUtc) ? createdUtc : Math.floor(Date.now() / 1000),
        score: 1,
        numComments: 0,
        permalink,
        url: rawLink,
      });
    }
    return posts;
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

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
        const rssPosts = await fetchSubredditRssFallback(subreddit, after);
        if (rssPosts.length > 0) {
          lastGoodBySubreddit.set(subreddit, rssPosts);
          return { posts: rssPosts, stale: false };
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
        const rssPosts = await fetchSubredditRssFallback(subreddit, after);
        if (rssPosts.length > 0) {
          lastGoodBySubreddit.set(subreddit, rssPosts);
          return { posts: rssPosts, stale: false };
        }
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
