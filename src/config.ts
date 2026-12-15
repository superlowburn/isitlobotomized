import type { ModelConfig } from "./types.ts";

const env = typeof process !== "undefined" && process.env ? process.env : {};

export const SITE_DOMAIN = env.SITE_DOMAIN || "isitlobotomized.automadic.ai";
export const PORT = Number(env.PORT || 3456);
export const CACHE_TTL_MS = Number(env.CACHE_TTL_MS || 15 * 60 * 1000); // matches the 15-minute cron
export const WINDOW_HOURS = 24;
export const PAGE_SIZE = 100; // Arctic Shift maximum
export const MAX_PAGES_PER_SUBREDDIT = 10;
export const PAUSE_BETWEEN_REQUESTS_MS = 800;
/** Below this many posts a model gets the grey "not enough data" state */
export const MIN_POSTS_FOR_VERDICT = 10;
/** A model whose fetch failed reuses its last good result up to this age */
export const MAX_FALLBACK_AGE_MS = 6 * 3600 * 1000;

export const MODELS: ModelConfig[] = [
  {
    id: "claude",
    name: "Claude",
    subtitle: "Claude.ai & Claude Code",
    subreddits: ["ClaudeAI"],
    accentColor: "#d97757",
    keywords: ["claude", "anthropic", "sonnet", "opus", "haiku"],
  },
  {
    id: "chatgpt",
    name: "ChatGPT & Codex",
    subtitle: "ChatGPT, GPT & Codex",
    subreddits: ["ChatGPT", "OpenAI", "codex"],
    accentColor: "#10a37f",
    keywords: ["chatgpt", "gpt", "codex", "openai"],
  },
  {
    id: "gemini",
    name: "Gemini",
    subtitle: "Gemini App & API",
    subreddits: ["GeminiAI", "GoogleGeminiAI"],
    accentColor: "#4285f4",
    keywords: ["gemini", "bard", "ai studio"],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    subtitle: "DeepSeek Chat & R/V Models",
    subreddits: ["DeepSeek"],
    accentColor: "#5b6cf9",
    keywords: ["deepseek"],
  },
];
