import { afterEach, expect, test } from "bun:test";
import { computeFreshSnapshot } from "../src/pulse.ts";
import { MODELS } from "../src/config.ts";
import { normalizeHnHit } from "../src/hackernews.ts";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

const names: Record<string, string> = {
  ClaudeAI: "Claude", ChatGPT: "ChatGPT", OpenAI: "OpenAI", codex: "Codex",
  GeminiAI: "Gemini", GoogleGeminiAI: "Gemini", DeepSeek: "DeepSeek",
};

function setup(options: { primary: "up" | "down" | "partial"; hn: "many" | "few" | "down" }) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    const now = Math.floor(Date.now() / 1000);
    if (url.hostname === "arctic-shift.photon-reddit.com") {
      if (options.primary === "down") return new Response("down", { status: 500 });
      const sub = url.searchParams.get("subreddit") ?? "ClaudeAI";
      if (options.primary === "partial" && sub === "DeepSeek") return new Response("bad", { status: 400 });
      if (url.pathname.includes("comments")) return Response.json({ data: [] });
      return Response.json({ data: Array.from({ length: 12 }, (_, i) => ({
        id: sub + i, subreddit: sub, title: names[sub] + " discussion " + i, created_utc: now - 60 - i,
      })) });
    }
    if (url.hostname === "hn.algolia.com") {
      if (options.hn === "down") return new Response("bad", { status: 400 });
      const word = (url.searchParams.get("query") ?? "").split(" ")[0];
      const filters = url.searchParams.get("numericFilters") ?? "";
      const end = Number(filters.split(",").find((f) => f.startsWith("created_at_i<="))!.split("<=")[1]);
      const count = options.hn === "many" ? 20 : 3;
      const hits = Array.from({ length: count }, (_, i) => ({
        objectID: word + "-" + end + "-" + i,
        created_at_i: end - 100 - i,
        comment_text: "I used " + word + " as an AI model today.",
      }));
      return Response.json({ hits, nbHits: hits.length });
    }
    return new Response("unavailable", { status: 503 });
  }) as unknown as typeof fetch;
  return calls;
}

const strong = Object.fromEntries(MODELS.map((m) => [m.id, { avgComplaintRate: 0.5, samples: 100 }]));

test("uses Reddit first and keeps Hacker News out when Reddit works", async () => {
  const calls = setup({ primary: "up", hn: "many" });
  const s = await computeFreshSnapshot(strong, null, {});
  expect(s.models.map((m) => m.source)).toEqual(["reddit", "reddit", "reddit", "reddit"]);
  expect(calls.some((c) => c.includes("hn.algolia.com"))).toBe(false);
  expect(s.models.every((m) => m.baselineRatio === 0)).toBe(true);
}, 30000);

test("falls back to Hacker News without using the Reddit baseline", async () => {
  setup({ primary: "down", hn: "many" });
  const s = await computeFreshSnapshot(strong, null, {});
  for (const m of s.models) {
    expect(m.source).toBe("hackernews");
    expect(m.counts.totalScanned).toBe(20);
    expect(m.communityStatus).not.toBe("unknown");
    expect(m.baselineRatio).toBeNull();
    expect(m.baselineNote).toContain("Not enough Hacker News history");
  }
  expect(s.sourceNote).toContain("Hacker News");
}, 30000);

test("uses only Hacker News history for Hacker News and backfills when allowed", async () => {
  setup({ primary: "down", hn: "many" });
  const s = await computeFreshSnapshot(strong, null, async () => ({
    claude: { avgComplaintRate: 0.1, avgComplaints: 4, samples: 4, days: 4 },
    gemini: { avgComplaintRate: 0.1, samples: 2, days: 2 },
    chatgpt: { avgComplaintRate: 0.1, avgComplaints: 1, samples: 4, days: 4 },
  }));
  expect(s.models.find((m) => m.id === "claude")!.baselineRatio).toBe(0);
  // Empty baseline entries are not backfilled if any stored history exists; other models are.
  expect(s.hnHistory?.some((h) => h.model === "claude")).toBe(false);
  expect(s.hnHistory?.filter((h) => h.model === "deepseek").length).toBe(7);
  expect(s.models.find((m) => m.id === "gemini")!.baselineRatio).toBeNull();
  expect(s.models.find((m) => m.id === "chatgpt")!.baselineNote).toContain("too few");
}, 30000);

test("falls back only for the model whose Reddit fetch failed", async () => {
  setup({ primary: "partial", hn: "many" });
  const s = await computeFreshSnapshot(strong, null, {});
  expect(s.models.map((m) => m.source)).toEqual(["reddit", "reddit", "reddit", "hackernews"]);
}, 30000);

test("insufficient or unavailable fallback data stays unknown", async () => {
  setup({ primary: "down", hn: "few" });
  let s = await computeFreshSnapshot(strong, null, {});
  expect(s.models.every((m) => m.communityStatus === "unknown" && m.baselineRatio === null)).toBe(true);

  setup({ primary: "down", hn: "many" });
  const previous = await computeFreshSnapshot(strong, null, {});
  setup({ primary: "down", hn: "down" });
  s = await computeFreshSnapshot(strong, previous, {});
  expect(s.models.every((m) => m.stale && m.source === "hackernews")).toBe(true);

  previous.models.forEach((m) => { m.dataAsOf = new Date(Date.now() - 7 * 3600000).toISOString(); });
  s = await computeFreshSnapshot(strong, previous, {});
  expect(s.models.every((m) => m.communityStatus === "unknown" && m.counts.totalScanned === 0)).toBe(true);
}, 30000);

test("Hacker News parsing ignores unrelated Gemini posts and quoted complaints", () => {
  const now = Math.floor(Date.now() / 1000);
  const gemini = MODELS.find((m) => m.id === "gemini")!;
  const claude = MODELS.find((m) => m.id === "claude")!;
  expect(normalizeHnHit({ objectID: "1", created_at_i: now, comment_text: "My Gemini horoscope says rain." }, gemini)).toBeNull();
  const p = normalizeHnHit({
    objectID: "2", created_at_i: now,
    comment_text: "&gt; Claude is unusable.<p>I used Claude today. The weather is terrible.",
  }, claude);
  expect(p?.title).toBe("I used Claude today.");
  expect(p?.url).toBe("https://news.ycombinator.com/item?id=2");
});
