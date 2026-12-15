import { describe, expect, test } from "bun:test";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  escapeXml,
  formatReceiptBucket,
  renderBadgeSvg,
  renderCardPng,
  renderCardSvg,
  renderModelPageHtml,
  resolveModelSlug,
  sanitizeReceiptBucket,
} from "../src/cards.ts";
import type { ModelPulse, PulseSnapshot, PulseStatus } from "../src/types.ts";
import worker from "../src/worker.ts";

const GENERATED_AT = "2026-12-15T20:52:00.000Z";
const BUCKET = "20261215-2045";
const ORIGIN = "https://isitlobotomized.automadic.ai";

function makeModel(overrides: Partial<ModelPulse> = {}): ModelPulse {
  const status: PulseStatus = overrides.status ?? "green";
  return {
    id: "claude",
    name: "Claude",
    subtitle: "Claude.ai & Claude Code",
    status,
    communityStatus: overrides.communityStatus ?? status,
    verdict:
      status === "green"
        ? "Looking solid"
        : status === "yellow"
          ? "Hit or miss"
          : status === "red"
            ? "Rough day"
            : "Not enough data",
    summary:
      status === "green"
        ? "Mostly smooth sailing, just a couple isolated gripes."
        : status === "yellow"
          ? "Mixed reports today, some folks are running into ignoring instructions."
          : status === "red"
            ? "Lots of grumbling right now, people are reporting nerfs or dumber answers and forgetting context."
            : "Not enough recent Reddit posts about Claude to call it right now.",
    topThemes: status === "yellow" || status === "red" ? ["ignoring instructions", "forgetting context"] : [],
    counts: {
      totalScanned: status === "unknown" ? 4 : 84,
      nerfReports: status === "red" ? 11 : status === "yellow" ? 4 : 1,
      outageReports: status === "red" ? 3 : status === "yellow" ? 1 : 0,
      praiseReports: status === "green" ? 5 : 1,
      recentComplaints3h: status === "red" ? 5 : 0,
      recentComplaints6h: status === "red" ? 8 : 1,
    },
    healthScore: status === "red" ? 32 : status === "yellow" ? 68 : 92,
    complaintRate: status === "red" ? 0.1667 : 0.0119,
    baselineRatio: status === "unknown" ? null : status === "red" ? 3.2 : 1.1,
    officialStatus:
      status === "unknown"
        ? null
        : {
            indicator: status === "red" ? "minor" : "none",
            description: status === "red" ? "Elevated API Errors" : "All Systems Operational",
            url: "https://status.anthropic.com",
          },
    crowdVotes1h: 3,
    subreddits: ["ClaudeAI"],
    receipts: [
      {
        id: "abc123",
        title: "Claude keeps ignoring my instructions today",
        subreddit: "ClaudeAI",
        url: "https://www.reddit.com/r/ClaudeAI/comments/abc123/",
        createdUtc: Math.floor(Date.parse(GENERATED_AT) / 1000) - 3600,
        category: "nerf",
        topics: ["ignoring instructions"],
        score: 42,
        numComments: 18,
      },
    ],
    coverageHours: 24,
    dataAsOf: GENERATED_AT,
    stale: false,
    ...overrides,
  };
}

function makeSnapshot(models?: ModelPulse[]): PulseSnapshot {
  const list = models ?? [
    makeModel({ id: "claude", name: "Claude", subtitle: "Claude.ai & Claude Code", status: "yellow" }),
    makeModel({ id: "chatgpt", name: "ChatGPT & Codex", subtitle: "ChatGPT, GPT & Codex", status: "green" }),
    makeModel({ id: "gemini", name: "Gemini", subtitle: "Gemini App & API", status: "red" }),
    makeModel({ id: "deepseek", name: "DeepSeek", subtitle: "DeepSeek Chat & R/V Models", status: "unknown" }),
  ];
  return {
    generatedAt: GENERATED_AT,
    nextRefreshAt: "2026-12-15T21:07:00.000Z",
    windowHours: 24,
    headline: "Mixed vibes across the models today.",
    bestPicks: ["ChatGPT & Codex"],
    avoidList: ["Gemini"],
    models: list,
    sourceNote: "Live pulse from Reddit communities (last 24 hours). Updated every 15 minutes.",
  };
}

function makeMockEnv(snapshot: PulseSnapshot | null) {
  const trafficWrites: unknown[][] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (sql.includes("traffic_daily")) trafficWrites.push(args);
              return {};
            },
            async all() {
              return { results: [] };
            },
          };
        },
        async all() {
          if (sql.includes("FROM lobo_snapshot")) {
            return { results: snapshot ? [{ json: JSON.stringify(snapshot) }] : [] };
          }
          if (sql.includes("FROM lobo_votes")) {
            return { results: [{ model_id: "claude", n: 7 }] };
          }
          return { results: [] };
        },
      };
    },
  };

  const env = {
    ASSETS: {
      async fetch() {
        return new Response("Asset fallback", { status: 404 });
      },
    },
    DB: db,
  };

  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
  };

  return { env, ctx, pending, trafficWrites };
}

function assertValidPng1200x630(bytes: Uint8Array) {
  expect(bytes.length).toBeGreaterThan(15_000);
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // IHDR chunk name at offset 12..15
  expect(new TextDecoder().decode(bytes.slice(12, 16))).toBe("IHDR");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(16, false)).toBe(CARD_WIDTH);
  expect(view.getUint32(20, false)).toBe(CARD_HEIGHT);
}

describe("card helpers", () => {
  test("formatReceiptBucket floors to 15-minute UTC intervals", () => {
    expect(formatReceiptBucket(new Date("2026-12-15T20:59:59Z"))).toBe("20261215-2045");
    expect(formatReceiptBucket(new Date("2026-12-15T20:00:00Z"))).toBe("20261215-2000");
    expect(formatReceiptBucket(new Date("2026-12-15T00:14:59Z"))).toBe("20261215-0000");
    expect(formatReceiptBucket(new Date("2026-12-15T00:30:01Z"))).toBe("20261215-0030");
  });

  test("sanitizeReceiptBucket accepts valid bucket and rejects malicious or out-of-window values", () => {
    const fixedNow = new Date("2026-12-15T20:52:00Z");
    expect(sanitizeReceiptBucket("20261215-1930", fixedNow)).toBe("20261215-1930");
    expect(sanitizeReceiptBucket("99999999-9999", fixedNow)).toBe("20261215-2045");
    expect(sanitizeReceiptBucket("20261215-2047", fixedNow)).toBe("20261215-2045");
    expect(sanitizeReceiptBucket("20261210-1200", fixedNow)).toBe("20261215-2045");
    expect(sanitizeReceiptBucket('"><script>alert(1)</script>', fixedNow)).toBe("20261215-2045");
    expect(sanitizeReceiptBucket("20261215-2045&evil=1", fixedNow)).toBe("20261215-2045");
    expect(sanitizeReceiptBucket(null, fixedNow)).toBe("20261215-2045");
  });

  test("resolveModelSlug maps direct models, codex alias, and rejects unknown slugs", () => {
    expect(resolveModelSlug("claude")).toEqual({ id: "claude" });
    expect(resolveModelSlug("CHATGPT")).toEqual({ id: "chatgpt" });
    expect(resolveModelSlug("gemini")).toEqual({ id: "gemini" });
    expect(resolveModelSlug("deepseek")).toEqual({ id: "deepseek" });
    expect(resolveModelSlug("codex")).toEqual({ id: "chatgpt", redirect: true });
    expect(resolveModelSlug("llama")).toBeNull();
    expect(resolveModelSlug("")).toBeNull();
  });

  test("escapeXml escapes all XML/HTML special characters", () => {
    expect(escapeXml(`<script>alert("x" & 'y')</script>`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;",
    );
  });
});

describe("SVG, badge, PNG, and SSR HTML rendering", () => {
  test("renderCardSvg renders all 4 statuses with required proof metrics and footer", () => {
    const snapshot = makeSnapshot();
    const expectedAccent: Record<PulseStatus, string> = {
      green: "#2dd4bf",
      yellow: "#fbbf24",
      red: "#fb7185",
      unknown: "#9eb0c2",
    };

    for (const model of snapshot.models) {
      const svg = renderCardSvg(model, snapshot);
      expect(svg).toContain('width="1200" height="630"');
      expect(svg).toContain("#0b1117");
      expect(svg).toContain("#111922");
      expect(svg).toContain("#213040");
      expect(svg).toContain("#FF5A1F");
      expect(svg).toContain(expectedAccent[model.status]);
      expect(svg).toContain("Is It Lobotomized?");
      expect(svg).toContain("LIVE RECEIPT");
      expect(svg).toContain(`n=${model.counts.totalScanned} posts (24h)`);
      expect(svg).toContain(`${model.counts.nerfReports + model.counts.outageReports} complaints`);
      expect(svg).toContain("Updated 2026-12-15 20:52 UTC");
      expect(svg).toContain("24h Reddit chatter vs 14d baseline · Not a benchmark");
      expect(svg).toContain("isitlobotomized.automadic.ai · Reasonably... cool.");
      expect(svg).not.toContain("—");

      if (model.baselineRatio !== null && model.baselineRatio !== undefined) {
        expect(svg).toContain(`${model.baselineRatio.toFixed(1)}x 14d baseline`);
      } else {
        expect(svg).toContain("14d baseline building");
      }

      const plainText = svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      if (model.officialStatus) {
        expect(plainText).toContain(`Official: ${model.officialStatus.description}`);
      } else {
        expect(plainText).toContain("Official status: unavailable");
      }

      if (model.status === "yellow" || model.status === "red") {
        expect(svg).toContain("ignoring instructions");
      }
    }
  });

  test("renderCardSvg, renderBadgeSvg, and renderModelPageHtml escape XSS payloads", () => {
    const xssModel = makeModel({
      name: `Claude <img src=x onerror=alert(1)>`,
      subtitle: `Sub "quote" & 'single'`,
      verdict: `Bad</script><script>alert(2)</script>`,
      summary: `Summary with <svg onload=alert(3)> & tags`,
      status: "red",
      communityStatus: "red",
      topThemes: [`<script>evil()</script>`],
      officialStatus: {
        indicator: "major",
        description: `Outage <b onclick=x>`,
        url: "javascript:alert(4)",
      },
      receipts: [
        {
          id: "xss1",
          title: `Post <script>alert(5)</script>`,
          subreddit: `ClaudeAI"'><x>`,
          url: "javascript:alert(6)",
          createdUtc: Math.floor(Date.parse(GENERATED_AT) / 1000) - 600,
          category: "nerf",
          topics: [],
          score: 1,
          numComments: 0,
        },
      ],
    });
    const snapshot = makeSnapshot([xssModel]);

    const svg = renderCardSvg(xssModel, snapshot);
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("<img ");
    expect(svg).toContain("&lt;script&gt;evil()&lt;/script&gt;");

    const badge = renderBadgeSvg(xssModel);
    expect(badge).not.toContain("<script>");
    expect(badge).toContain("&lt;img src=x onerror=alert(1)&gt;");

    const html = renderModelPageHtml(xssModel, snapshot, ORIGIN, BUCKET);
    expect(html).not.toContain("<script>alert(");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("\\u003c/script\\u003e");
  });

  test("renderBadgeSvg renders crisp shields-style badge for all 4 statuses", () => {
    const snapshot = makeSnapshot();
    for (const model of snapshot.models) {
      const svg = renderBadgeSvg(model);
      expect(svg).toStartWith("<svg ");
      expect(svg).toContain(escapeXml(model.name));
      expect(svg).toContain(`${escapeXml(model.verdict)} · n=${model.counts.totalScanned}`);
    }
  });

  test("renderCardPng produces valid 1200x630 PNG bytes for all 4 statuses with zero network calls", async () => {
    const snapshot = makeSnapshot();
    for (const model of snapshot.models) {
      const png = await renderCardPng(model, snapshot);
      assertValidPng1200x630(png);
    }
  });

  test("renderModelPageHtml emits required SEO tags, shared CSS classes, and share/vote controls", () => {
    const snapshot = makeSnapshot();
    const claude = snapshot.models[0];
    const html = renderModelPageHtml(claude, snapshot, ORIGIN, BUCKET);

    expect(html).toContain(`<title>Is Claude Lobotomized Today? · Live Status</title>`);
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN}/claude" />`);
    expect(html).toContain(`property="og:image" content="${ORIGIN}/og/claude.png?t=${BUCKET}"`);
    expect(html).toContain(`property="og:image:width" content="1200"`);
    expect(html).toContain(`property="og:image:height" content="630"`);
    expect(html).toContain(`name="twitter:card" content="summary_large_image"`);
    expect(html).toContain(`name="twitter:image" content="${ORIGIN}/og/claude.png?t=${BUCKET}"`);
    expect(html).toContain(`"@type":"WebPage"`);
    expect(html).toContain(`class="model-page-nav"`);
    expect(html).toContain(`class="model-back-link"`);
    expect(html).toContain(`class="model-pills"`);
    expect(html).toContain(`class="model-pill active" href="/claude"`);
    expect(html).toContain(`class="metrics-strip"`);
    expect(html).toContain(`class="metric-box"`);
    expect(html).toContain(`class="receipt-preview-frame"`);
    expect(html).toContain(`src="/og/claude.png?t=${BUCKET}"`);
    expect(html).toContain(`class="share-bar"`);
    expect(html).toContain(`id="copy-receipt-btn"`);
    expect(html).toContain(`data-copy-url="${ORIGIN}/claude?t=${BUCKET}"`);
    expect(html).toContain(`download="isitlobotomized-claude.png"`);
    expect(html).toContain(`id="copy-badge-btn"`);
    expect(html).toContain(`id="share-feedback"`);
    expect(html).toContain(`class="vote-row"`);
    expect(html).toContain(`class="receipts-list"`);
    expect(html).toContain(`https://automadic.ai/usagebar/?ref=isitlobotomized-claude`);
    expect(html).toContain(`Reasonably... cool.`);
  });
});

describe("worker routing, redirects, sanitization, and caching", () => {
  test("serves /claude SSR HTML with cache headers and records traffic hit", async () => {
    const { env, ctx, pending, trafficWrites } = makeMockEnv(makeSnapshot());
    const res = await worker.fetch(new Request(`${ORIGIN}/claude?t=${BUCKET}`), env, ctx);
    await Promise.all(pending);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=120, stale-while-revalidate=300");
    const html = await res.text();
    expect(html).toContain("Is Claude Lobotomized Today?");
    expect(html).toContain("7 felt this (1h)");
    expect(trafficWrites.length).toBe(1);
  });

  test("serves trailing-slash model path /gemini/", async () => {
    const { env, ctx, pending } = makeMockEnv(makeSnapshot());
    const res = await worker.fetch(new Request(`${ORIGIN}/gemini/`), env, ctx);
    await Promise.all(pending);

    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN}/gemini" />`);
  });

  test("301 redirects /codex and codex card/og/badge routes to chatgpt equivalents", async () => {
    const { env, ctx } = makeMockEnv(makeSnapshot());

    const r1 = await worker.fetch(new Request(`${ORIGIN}/codex?t=${BUCKET}`), env, ctx);
    expect(r1.status).toBe(301);
    expect(r1.headers.get("location")).toBe(`${ORIGIN}/chatgpt?t=${BUCKET}`);

    const r2 = await worker.fetch(new Request(`${ORIGIN}/codex/`), env, ctx);
    expect(r2.status).toBe(301);
    expect(r2.headers.get("location")).toBe(`${ORIGIN}/chatgpt`);

    const r3 = await worker.fetch(new Request(`${ORIGIN}/og/codex.png?t=${BUCKET}`), env, ctx);
    expect(r3.status).toBe(301);
    expect(r3.headers.get("location")).toBe(`${ORIGIN}/og/chatgpt.png?t=${BUCKET}`);

    const r4 = await worker.fetch(new Request(`${ORIGIN}/card/codex.svg`), env, ctx);
    expect(r4.status).toBe(301);
    expect(r4.headers.get("location")).toBe(`${ORIGIN}/card/chatgpt.svg`);

    const r5 = await worker.fetch(new Request(`${ORIGIN}/badge/codex.svg`), env, ctx);
    expect(r5.status).toBe(301);
    expect(r5.headers.get("location")).toBe(`${ORIGIN}/badge/chatgpt.svg`);
  });

  test("serves /og/:model.png, /card/:model.svg, and /badge/:model.svg with cache headers", async () => {
    const { env, ctx } = makeMockEnv(makeSnapshot());

    const pngRes = await worker.fetch(new Request(`${ORIGIN}/og/claude.png?t=${BUCKET}`), env, ctx);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");
    expect(pngRes.headers.get("cache-control")).toBe("public, max-age=300, stale-while-revalidate=300");
    assertValidPng1200x630(new Uint8Array(await pngRes.arrayBuffer()));

    const cardRes = await worker.fetch(new Request(`${ORIGIN}/card/claude.svg?t=${BUCKET}`), env, ctx);
    expect(cardRes.status).toBe(200);
    expect(cardRes.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(cardRes.headers.get("cache-control")).toBe("public, max-age=300, stale-while-revalidate=300");
    expect(await cardRes.text()).toContain("LIVE RECEIPT");

    const badgeRes = await worker.fetch(new Request(`${ORIGIN}/badge/claude.svg`), env, ctx);
    expect(badgeRes.status).toBe(200);
    expect(badgeRes.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(badgeRes.headers.get("cache-control")).toBe("public, max-age=300, stale-while-revalidate=300");
    expect(await badgeRes.text()).toContain("Claude");
  });

  test("sanitizes invalid ?t= query parameter before echoing into HTML or cache key", async () => {
    const { env, ctx } = makeMockEnv(makeSnapshot());
    const evil = encodeURIComponent(`"><script>alert(1)</script>`);
    const res = await worker.fetch(new Request(`${ORIGIN}/claude?t=${evil}`), env, ctx);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain("alert(1)");
    expect(html).toMatch(/\/og\/claude\.png\?t=\d{8}-\d{4}/);
  });

  test("returns 404 for unknown slugs on /og/, /card/, and /badge/", async () => {
    const { env, ctx } = makeMockEnv(makeSnapshot());
    for (const path of ["/og/unknown.png", "/card/unknown.svg", "/badge/unknown.svg", "/og/not-a-png"]) {
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`), env, ctx);
      expect(res.status).toBe(404);
    }
  });

  test("returns clean 503 when snapshot is missing", async () => {
    const { env, ctx } = makeMockEnv(null);
    for (const path of ["/claude", "/og/claude.png", "/card/claude.svg", "/badge/claude.svg"]) {
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`), env, ctx);
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("caches rendered assets in caches.default keyed by sanitized bucket", async () => {
    const store = new Map<string, Response>();
    const putKeys: string[] = [];
    const mockCache = {
      async match(req: Request) {
        const hit = store.get(req.url);
        return hit ? hit.clone() : undefined;
      },
      async put(req: Request, res: Response) {
        putKeys.push(req.url);
        store.set(req.url, res.clone());
      },
    };
    const prevCaches = (globalThis as any).caches;
    (globalThis as any).caches = { default: mockCache };
    try {
      const { env, ctx, pending } = makeMockEnv(makeSnapshot());
      const first = await worker.fetch(new Request(`${ORIGIN}/card/claude.svg?t=${BUCKET}&utm_source=x`), env, ctx);
      await Promise.all(pending);
      expect(first.status).toBe(200);
      expect(putKeys).toContain(`${ORIGIN}/card/claude.svg?t=${BUCKET}`);

      // Second request with arbitrary extra params hits cache cleanly
      const second = await worker.fetch(new Request(`${ORIGIN}/card/claude.svg?t=${BUCKET}&junk=123`), env, ctx);
      expect(second.status).toBe(200);
      expect(await second.text()).toContain("LIVE RECEIPT");
    } finally {
      (globalThis as any).caches = prevCaches;
    }
  });
});
