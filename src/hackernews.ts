import { MODELS, WINDOW_HOURS } from "./config.ts";
import type { ModelConfig, RedditPost } from "./types.ts";

interface HnHit {
  objectID?: string;
  author?: string;
  created_at_i?: number;
  title?: string | null;
  story_text?: string | null;
  comment_text?: string | null;
  points?: number | null;
  num_comments?: number | null;
  _tags?: string[];
}

export interface HnResult {
  posts: RedditPost[];
  complete: boolean;
}

const UA = "isitlobotomized/0.1 (https://isitlobotomized.automadic.ai)";
const LIMIT = 1000;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pattern(keywords: string[]): RegExp {
  return new RegExp("\\b(?:" + keywords.map((k) => escapeRegex(k).replace(/\s+/g, "\\s+")).join("|") + ")\\b", "i");
}

function decodeHtml(raw: string): string {
  return raw
    .replace(/<pre[^>]*>[\s\S]*?<\/pre>/gi, " ")
    .replace(/<\/?(?:p|br|div|li)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

const AI_CONTEXT = /\b(?:ai|llm|llms|model|models|google|deepmind|chatbot|gemini\s*\d|prompt|prompts|tokens?|coding|api)\b/i;

export function normalizeHnHit(hit: HnHit, model: ModelConfig): RedditPost | null {
  if (!hit.objectID || typeof hit.created_at_i !== "number") return null;
  const raw = [hit.title, hit.story_text, hit.comment_text].filter(Boolean).join("<p>");
  if (!raw) return null;
  const text = decodeHtml(raw);
  const own = pattern(model.keywords);
  if (!own.test(text)) return null;

  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter((p) => p && !p.startsWith(">"));
  const selected: string[] = [];
  for (const p of paragraphs) {
    const sentences = p.split(/(?<=[.!?])\s+/);
    for (let i = 0; i < sentences.length; i++) {
      const sentence = sentences[i];
      if (!own.test(sentence)) continue;
      if (model.id === "gemini" && !AI_CONTEXT.test(p)) continue;
      // Drop sentences that also discuss another model family: a complaint there is ambiguous.
      const others = MODELS.some((m) => m.id !== model.id && pattern(m.keywords).test(sentence));
      if (others) continue;
      selected.push(sentence);
      const next = sentences[i + 1];
      if (next && /^(?:it|it's|its|it\s+is|this model|the model)\b/i.test(next) &&
          !MODELS.some((m) => m.id !== model.id && pattern(m.keywords).test(next))) {
        selected.push(next);
      }
    }
  }
  const relevant = [...new Set(selected)].join(" ").trim().slice(0, 1400);
  if (!relevant) return null;
  const path = "/item?id=" + hit.objectID;
  return {
    id: "hn-" + hit.objectID,
    subreddit: "Hacker News",
    title: relevant,
    selftext: "",
    createdUtc: hit.created_at_i,
    score: hit.points ?? 0,
    numComments: hit.num_comments ?? 0,
    permalink: path,
    url: "https://news.ycombinator.com" + path,
  };
}

async function query(params: URLSearchParams): Promise<{ hits: HnHit[]; nbHits: number }> {
  let error: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("https://hn.algolia.com/api/v1/search_by_date?" + params.toString(), {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        if (res.status !== 429 && res.status < 500) {
          error = new Error("HTTP " + res.status);
          break;
        }
        error = new Error("HTTP " + res.status);
      } else {
        const body = (await res.json()) as { hits?: HnHit[]; nbHits?: number };
        if (!Array.isArray(body.hits)) throw new Error("Unexpected Hacker News response");
        return { hits: body.hits, nbHits: body.nbHits ?? body.hits.length };
      }
    } catch (err) {
      error = err;
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
  throw error;
}

export async function fetchHackerNews(
  model: ModelConfig,
  endSec = Math.floor(Date.now() / 1000),
  windowHours = WINDOW_HOURS,
): Promise<HnResult> {
  const start = endSec - windowHours * 3600;
  const keywords = model.id === "chatgpt" ? [...model.keywords, "gpt"] : model.keywords;
  const words = [...new Set(keywords.map((k) => k.toLowerCase()))];
  const hits = new Map<string, HnHit>();
  let before = endSec;
  try {
    for (let page = 0; page < 5; page++) {
      const search = words.join(" ");
      const params = new URLSearchParams({
        query: search,
        optionalWords: search,
        queryType: "prefixNone",
        typoTolerance: "false",
        removeWordsIfNoResults: "none",
        removeStopWords: "false",
        restrictSearchableAttributes: "title,comment_text,story_text",
        tags: "(story,comment)",
        numericFilters: "created_at_i>=" + start + ",created_at_i<=" + before,
        hitsPerPage: String(LIMIT),
        attributesToRetrieve: "objectID,author,created_at_i,title,story_text,comment_text,points,num_comments,_tags",
        attributesToHighlight: "[]",
      });
      const result = await query(params);
      for (const h of result.hits) if (h.objectID) hits.set(h.objectID, h);
      if (result.nbHits <= result.hits.length) {
        return { posts: convert(hits, model, start, endSec), complete: true };
      }
      const oldest = result.hits.reduce((min, h) => Math.min(min, h.created_at_i ?? Infinity), Infinity);
      if (!Number.isFinite(oldest) || oldest >= before) break;
      // Include the boundary second again; IDs deduplicate overlapping results.
      before = oldest;
    }
    console.warn("[hackernews] " + model.id + " reached the page limit");
  } catch (err) {
    console.warn("[hackernews] " + model.id + " failed: " + (err instanceof Error ? err.message : String(err)));
  }
  return { posts: convert(hits, model, start, endSec), complete: false };
}

function convert(hits: Map<string, HnHit>, model: ModelConfig, start: number, end: number): RedditPost[] {
  const posts: RedditPost[] = [];
  for (const h of hits.values()) {
    if (typeof h.created_at_i !== "number" || h.created_at_i < start || h.created_at_i > end) continue;
    const post = normalizeHnHit(h, model);
    if (post) posts.push(post);
  }
  return posts;
}
