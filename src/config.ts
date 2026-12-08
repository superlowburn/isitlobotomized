import type { ModelConfig } from "./types.ts";

const env = typeof process !== "undefined" && process.env ? process.env : {};

export const SITE_DOMAIN = env.SITE_DOMAIN || "isitlobotomized.automadic.ai";
export const PORT = Number(env.PORT || 3456);
export const CACHE_TTL_MS = Number(env.CACHE_TTL_MS || 30 * 60 * 1000); // 30 minutes
export const WINDOW_HOURS = 24;
export const POSTS_PER_SUBREDDIT = 65;

export const MODELS: ModelConfig[] = [
  {
    id: "claude",
    name: "Claude",
    subtitle: "Claude.ai & Claude Code",
    subreddits: ["ClaudeAI"],
    accentColor: "#d97757",
    keywords: ["claude", "sonnet", "opus", "haiku", "claude code", "anthropic"],
  },
  {
    id: "chatgpt",
    name: "ChatGPT & Codex",
    subtitle: "ChatGPT, GPT & Codex",
    subreddits: ["ChatGPT", "OpenAI", "codex"],
    accentColor: "#10a37f",
    keywords: ["chatgpt", "gpt", "codex", "openai", "o1", "o3", "o4"],
  },
  {
    id: "gemini",
    name: "Gemini",
    subtitle: "Gemini App & API",
    subreddits: ["GeminiAI", "GoogleGeminiAI"],
    accentColor: "#4285f4",
    keywords: ["gemini", "google ai", "ai studio", "flash", "pro"],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    subtitle: "DeepSeek Chat & R/V Models",
    subreddits: ["DeepSeek"],
    accentColor: "#5b6cf9",
    keywords: ["deepseek", "r1", "r2", "v3", "v4"],
  },
];
