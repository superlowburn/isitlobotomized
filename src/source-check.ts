// One cheap request before a scheduled run, so an upstream outage doesn't cause
// dozens of retries or overwrite the stored snapshot with empty readings.
export async function arcticShiftFreshness(): Promise<{ fresh: boolean; reason: string }> {
  const url = "https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=ClaudeAI&limit=1&sort=desc&fields=id,created_utc";
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "isitlobotomized/0.1 (https://isitlobotomized.automadic.ai)", Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return { fresh: false, reason: "Arctic Shift HTTP " + res.status };
    const body = (await res.json()) as { data?: Array<{ created_utc?: number }> };
    const created = body.data?.[0]?.created_utc;
    if (typeof created !== "number") return { fresh: false, reason: "Arctic Shift returned no recent post" };
    if (Date.now() / 1000 - created > 6 * 3600) {
      return { fresh: false, reason: "Arctic Shift latest post is from " + new Date(created * 1000).toISOString() };
    }
    return { fresh: true, reason: "fresh" };
  } catch (err) {
    return { fresh: false, reason: "Arctic Shift unavailable: " + (err instanceof Error ? err.message : String(err)) };
  }
}
