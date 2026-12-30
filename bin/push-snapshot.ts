#!/usr/bin/env bun
// Builds the pulse on VGER and pushes it to the Worker. Arctic Shift answers 429 to Cloudflare's
// shared egress IPs, so the Worker cannot fetch Reddit itself. Run every 15 minutes by launchd.
import { arcticShiftFreshness } from "../src/source-check.ts";

const availability = await arcticShiftFreshness();
if (!availability.fresh) {
  console.log(new Date().toISOString() + " skipped: " + availability.reason);
  process.exit(0);
}
const { computeFreshSnapshot } = await import("../src/pulse.ts");
import type { PulseSnapshot } from "../src/types.ts";

const SITE = process.env.LOBO_SITE || "https://isitlobotomized.automadic.ai";
const KEY_FILE = process.env.LOBO_KEY_FILE || "/Users/vger/.automadic/secrets/isitlobotomized_stats_key";

async function getJson<T>(path: string): Promise<T | null> {
  const res = await fetch(`${SITE}${path}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
  return res?.ok ? ((await res.json()) as T) : null;
}

const [previous, baselines] = await Promise.all([getJson<PulseSnapshot>("/api/pulse"), getJson<Record<string, any>>("/api/baselines")]);
const snapshot = await computeFreshSnapshot(baselines ?? undefined, previous);
for (const m of snapshot.models) delete (m as { crowdVotes1h?: number }).crowdVotes1h;

const key = (await Bun.file(KEY_FILE).text()).trim();
const res = await fetch(`${SITE}/api/snapshot`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-automadic-key": key },
  body: JSON.stringify(snapshot),
  signal: AbortSignal.timeout(30_000),
});
const summary = snapshot.models.map((m) => `${m.id}=${m.status}/${m.counts.totalScanned}${m.stale ? "*" : ""}`).join(" ");
console.log(`${new Date().toISOString()} push HTTP ${res.status} ${summary}`);
if (!res.ok) process.exit(1);
