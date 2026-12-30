#!/usr/bin/env bun
import { SITE_DOMAIN } from "../src/config.ts";
import { getPulseSnapshot } from "../src/pulse.ts";
import type { ModelPulse, PulseSnapshot, PulseStatus } from "../src/types.ts";

const args = process.argv.slice(2);
const hasFlag = (flag: string) => args.includes(flag);
const getArgValue = (flag: string): string | undefined => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const isBar = hasFlag("--bar") || hasFlag("--swiftbar") || hasFlag("--xbar");
const isJson = hasFlag("--json");
const showReceipts = hasFlag("--receipts") || hasFlag("-r");
const apiUrl = getArgValue("--url") || process.env.MODEL_PULSE_URL;

const DOT: Record<PulseStatus, string> = {
  green: "🟢",
  yellow: "🟡",
  red: "🔴",
  unknown: "⚪",
};

const SHORT_CODE: Record<ModelPulse["id"], string> = {
  claude: "Cl",
  chatgpt: "GPT",
  gemini: "Gem",
  deepseek: "DS",
};

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
};

async function loadSnapshot(): Promise<PulseSnapshot> {
  if (apiUrl) {
    const res = await fetch(apiUrl, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${apiUrl}`);
    return (await res.json()) as PulseSnapshot;
  }
  return getPulseSnapshot();
}

function renderSwiftBar(snapshot: PulseSnapshot): void {
  // Compact menu-bar header: e.g. 🟢Cl 🟡GPT 🟢Gem 🟢DS
  const barSummary = snapshot.models
    .map((m) => `${DOT[m.status]}${SHORT_CODE[m.id]}`)
    .join(" ");

  console.log(`${barSummary} | size=12`);
  console.log("---");
  console.log(`${snapshot.headline} | size=13`);
  console.log("---");

  for (const m of snapshot.models) {
    console.log(`${DOT[m.status]} ${m.name} — ${m.verdict} | size=13`);
    console.log(`--${m.summary}`);
    if (m.receipts.length > 0) {
      console.log("-----");
      for (const r of m.receipts.slice(0, 3)) {
        const cleanTitle = r.title.replace(/\|/g, "-").slice(0, 72);
        console.log(`--[${r.subreddit === "Hacker News" ? r.subreddit : "r/" + r.subreddit}] ${cleanTitle} | href=${r.url}`);
      }
    }
  }

  console.log("---");
  console.log(`Open ${SITE_DOMAIN} | href=https://${SITE_DOMAIN}`);
  console.log("Refresh now | refresh=true");
}

function renderTerminal(snapshot: PulseSnapshot): void {
  console.log();
  console.log(`${ANSI.bold}Model Pulse${ANSI.reset} ${ANSI.dim}· Live community vibe check (24h)${ANSI.reset}`);
  console.log(`${snapshot.headline}`);
  console.log();

  for (const m of snapshot.models) {
    const color = m.status === "green" ? ANSI.green : m.status === "yellow" ? ANSI.yellow : m.status === "red" ? ANSI.red : ANSI.dim;
    const namePad = m.name.padEnd(16);
    console.log(`  ${DOT[m.status]} ${ANSI.bold}${namePad}${ANSI.reset} ${color}${m.verdict.padEnd(14)}${ANSI.reset} ${ANSI.dim}${m.summary}${ANSI.reset}`);
    if (showReceipts && m.receipts.length > 0) {
      for (const r of m.receipts.slice(0, 3)) {
        console.log(`     ${ANSI.dim}↳ [${r.subreddit === "Hacker News" ? r.subreddit : "r/" + r.subreddit}] ${r.title.slice(0, 78)}${ANSI.reset}`);
        console.log(`       ${ANSI.dim}${r.url}${ANSI.reset}`);
      }
    }
  }

  console.log();
  console.log(`${ANSI.dim}Updated ${new Date(snapshot.generatedAt).toLocaleTimeString()} · ${SITE_DOMAIN}${ANSI.reset}`);
  console.log();
}

try {
  const snapshot = await loadSnapshot();
  if (isJson) {
    console.log(JSON.stringify(snapshot, null, 2));
  } else if (isBar) {
    renderSwiftBar(snapshot);
  } else {
    renderTerminal(snapshot);
  }
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (isBar) {
    console.log("⚪ MP | size=12");
    console.log("---");
    console.log(`Could not load pulse: ${message}`);
    console.log("Retry | refresh=true");
  } else {
    console.error(`Model Pulse error: ${message}`);
  }
  process.exit(1);
}
