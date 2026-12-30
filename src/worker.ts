import {
  renderBadgeSvg,
  renderCardPng,
  renderCardSvg,
  renderModelPageHtml,
  resolveModelSlug,
  sanitizeReceiptBucket,
} from "./cards.ts";
import { MIN_POSTS_FOR_VERDICT, SITE_DOMAIN } from "./config.ts";
import type { BaselineInfo, ModelPulse, PulseSnapshot } from "./types.ts";

interface D1DatabaseLike {
  prepare(sql: string): {
    bind(...args: unknown[]): { run(): Promise<unknown>; all(): Promise<{ results?: any[] }> };
    all(): Promise<{ results?: any[] }>;
  };
}

interface WorkerEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DB?: D1DatabaseLike;
  STATS_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

const VALID_MODELS = new Set(["claude", "chatgpt", "gemini", "deepseek"]);

function currentHourBucket(): string {
  return new Date().toISOString().slice(0, 13); // YYYY-MM-DDTHH
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function readBaselines(env: WorkerEnv): Promise<Partial<Record<"claude" | "chatgpt" | "gemini" | "deepseek", { avgComplaintRate: number; samples: number }>>> {
  const out: any = {};
  if (!env?.DB) return out;
  try {
    const { results } = await env.DB.prepare(
      "SELECT model_id, AVG(complaint_rate) AS avg_rate, COUNT(*) AS n FROM lobo_baseline WHERE created_at >= datetime('now', '-14 days') GROUP BY model_id",
    ).all();
    for (const r of results || []) {
      if (VALID_MODELS.has(r.model_id)) {
        out[r.model_id] = { avgComplaintRate: Number(r.avg_rate) || 0, samples: Number(r.n) || 0 };
      }
    }
  } catch {
    // ignore if table absent
  }
  return out;
}

const HN_BASELINE_TABLE =
  "CREATE TABLE IF NOT EXISTS lobo_hn_baseline (model_id TEXT NOT NULL, hour_bucket TEXT NOT NULL, complaint_rate REAL NOT NULL, complaints INTEGER NOT NULL, total_posts INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (model_id, hour_bucket))";

async function readHackerNewsBaselines(env: WorkerEnv): Promise<Partial<Record<"claude" | "chatgpt" | "gemini" | "deepseek", BaselineInfo>>> {
  const out: any = {};
  if (!env.DB) throw new Error("Database unavailable");
  await env.DB.prepare(HN_BASELINE_TABLE).all();
  const now = Date.now();
  // Compare only with HN windows that ended before the current 24-hour window began.
  const { results } = await env.DB.prepare(
    "SELECT model_id, complaint_rate, complaints, created_at FROM lobo_hn_baseline WHERE created_at >= ? AND created_at <= ? ORDER BY created_at DESC",
  ).bind(new Date(now - 14 * 86400000).toISOString(), new Date(now - 86400000).toISOString()).all();
  const selected = new Map<string, any[]>();
  for (const r of results || []) {
    if (!VALID_MODELS.has(r.model_id)) continue;
    const rows = selected.get(r.model_id) ?? [];
    const last = rows[rows.length - 1];
    // Hourly records describe overlapping windows. Use one non-overlapping 24h window at a time.
    if (!last || Date.parse(last.created_at) - Date.parse(r.created_at) >= 24 * 3600000 - 60000) rows.push(r);
    selected.set(r.model_id, rows);
  }
  for (const [id, rows] of selected) {
    out[id] = {
      avgComplaintRate: rows.reduce((sum, r) => sum + Number(r.complaint_rate), 0) / rows.length,
      avgComplaints: rows.reduce((sum, r) => sum + Number(r.complaints), 0) / rows.length,
      samples: rows.length,
      days: new Set(rows.map((r) => String(r.created_at).slice(0, 10))).size,
    };
  }
  return out;
}

async function recordBaselineSnapshot(snapshot: any, env: WorkerEnv, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
  if (!env?.DB || !Array.isArray(snapshot?.models)) return;
  const db = env.DB;
  const bucket = currentHourBucket();
  if (Array.isArray(snapshot.hnHistory) && snapshot.hnHistory.length) {
    await db.prepare(HN_BASELINE_TABLE).all();
    const now = Date.now();
    const valid = snapshot.hnHistory.slice(0, 28).filter((h: any) => {
      const t = Date.parse(h?.dataAsOf);
      return VALID_MODELS.has(h?.model) && Number.isFinite(t) &&
        t >= now - 14 * 86400000 && t <= now - 86400000 + 60000 &&
        Number.isFinite(h.complaintRate) && h.complaintRate >= 0 && h.complaintRate <= 1 &&
        Number.isInteger(h.complaints) && h.complaints >= 0 &&
        Number.isInteger(h.totalPosts) && h.totalPosts >= MIN_POSTS_FOR_VERDICT;
    });
    await Promise.all(valid.map((h: any) =>
      db.prepare(
        "INSERT OR IGNORE INTO lobo_hn_baseline (model_id, hour_bucket, complaint_rate, complaints, total_posts, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(h.model, new Date(h.dataAsOf).toISOString().slice(0, 13), h.complaintRate, h.complaints, h.totalPosts, new Date(h.dataAsOf).toISOString()).run(),
    ));
  }
  // Hacker News has its own history; never mix it into the existing Reddit baseline.
  const hnModels = snapshot.models.filter((m: any) =>
    VALID_MODELS.has(m.id) && m.source === "hackernews" && !m.stale &&
    m.communityStatus !== "unknown" && m.counts?.totalScanned >= MIN_POSTS_FOR_VERDICT);
  if (hnModels.length) {
    await db.prepare(HN_BASELINE_TABLE).all();
    await Promise.all(hnModels.map((m: any) =>
      db.prepare(
        "INSERT OR REPLACE INTO lobo_hn_baseline (model_id, hour_bucket, complaint_rate, complaints, total_posts, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(
        m.id, bucket, Number(m.complaintRate) || 0,
        (m.counts?.nerfReports || 0) + (m.counts?.outageReports || 0),
        m.counts.totalScanned, new Date(m.dataAsOf).toISOString(),
      ).run(),
    ));
  }
  const writes = snapshot.models
    .filter((m: any) => VALID_MODELS.has(m.id) && (m.source === undefined || m.source === "reddit") && !m.stale && m.status !== "unknown")
    .map((m: any) =>
      Promise.resolve(
        env.DB!.prepare(
          "INSERT OR REPLACE INTO lobo_baseline (model_id, hour_bucket, complaint_rate, complaints, total_posts) VALUES (?, ?, ?, ?, ?)",
        )
          .bind(
            m.id,
            bucket,
            Number(m.complaintRate) || 0,
            (m.counts?.nerfReports || 0) + (m.counts?.outageReports || 0),
            m.counts?.totalScanned || 0,
          )
          .run(),
      ).catch(() => {}),
    );
  if (writes.length && ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(Promise.all(writes));
  }
}

// One row holds the last snapshot the cron built; visitors read it instead of fetching Reddit.
async function readStoredSnapshot(env: WorkerEnv): Promise<PulseSnapshot | null> {
  if (!env?.DB) return null;
  try {
    const { results } = await env.DB.prepare("SELECT json FROM lobo_snapshot WHERE id = 1").all();
    return results?.[0]?.json ? (JSON.parse(results[0].json) as PulseSnapshot) : null;
  } catch {
    return null; // table not created yet: the first refresh creates it
  }
}

async function keyMatches(request: Request, env: WorkerEnv): Promise<boolean> {
  const supplied = request.headers.get("x-automadic-key");
  if (!env?.STATS_KEY || !supplied) return false;
  const [a, b] = await Promise.all([sha256Hex(supplied), sha256Hex(env.STATS_KEY)]);
  return a === b;
}

/**
 * The fetch runs on VGER (bin/push-snapshot.ts): Arctic Shift answers 429 to Cloudflare's shared egress IPs.
 * This endpoint only stores what VGER built.
 */
async function handleSnapshotPush(request: Request, env: WorkerEnv, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
  if (!(await keyMatches(request, env))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!env.DB) return Response.json({ error: "No database" }, { status: 503 });
  const snapshot = (await request.json().catch(() => null)) as PulseSnapshot | null;
  const ids = Array.isArray(snapshot?.models) ? snapshot!.models.map((m) => m.id) : [];
  if (!snapshot?.generatedAt || ids.length !== VALID_MODELS.size || !ids.every((id) => VALID_MODELS.has(id))) {
    return Response.json({ error: "Malformed snapshot" }, { status: 400 });
  }
  if (snapshot.models.some((m) => m.source !== undefined && m.source !== "reddit" && m.source !== "hackernews")) {
    return Response.json({ error: "Malformed snapshot source" }, { status: 400 });
  }
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS lobo_snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
  ).all();
  await env.DB.prepare("INSERT OR REPLACE INTO lobo_snapshot (id, json, created_at) VALUES (1, ?, datetime('now'))")
    .bind(JSON.stringify({ ...snapshot, hnHistory: undefined }))
    .run();
  await recordBaselineSnapshot(snapshot, env, ctx);
  return Response.json({ ok: true, generatedAt: snapshot.generatedAt }, { headers: { "Cache-Control": "no-store" } });
}

async function readCrowdVotes1h(env: WorkerEnv): Promise<Record<string, number>> {
  const out: Record<string, number> = { claude: 0, chatgpt: 0, gemini: 0, deepseek: 0 };
  if (!env?.DB) return out;
  try {
    const { results } = await env.DB.prepare(
      "SELECT model_id, COUNT(*) AS n FROM lobo_votes WHERE created_at >= datetime('now', '-60 minutes') GROUP BY model_id",
    ).all();
    for (const r of results || []) {
      if (VALID_MODELS.has(r.model_id)) out[r.model_id] = Number(r.n) || 0;
    }
  } catch {
    // ignore
  }
  return out;
}

async function handleVote(request: Request, env: WorkerEnv): Promise<Response> {
  if (!env?.DB) return Response.json({ error: "Voting unavailable" }, { status: 503 });
  const ua = request.headers.get("user-agent") || "";
  if (TRAFFIC_BOT_UA.test(ua)) return Response.json({ error: "Bots cannot vote" }, { status: 403 });

  let body: any = null;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const modelId = typeof body?.modelId === "string" ? body.modelId.trim().toLowerCase() : "";
  if (!VALID_MODELS.has(modelId)) {
    return Response.json({ error: "Unknown model" }, { status: 400 });
  }
  if (typeof body?.website === "string" && body.website.trim().length > 0) {
    return Response.json({ ok: true, count1h: 0 });
  }

  // Optional Cloudflare Turnstile verification when secret is configured
  if (env.TURNSTILE_SECRET_KEY) {
    const token = typeof body?.turnstileToken === "string" ? body.turnstileToken : "";
    if (!token) return Response.json({ error: "Verification required" }, { status: 400 });
    const params = new URLSearchParams();
    params.set("secret", env.TURNSTILE_SECRET_KEY);
    params.set("response", token);
    const verify = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
    });
    const outcome = (await verify.json().catch(() => ({}))) as { success?: boolean };
    if (!outcome.success) return Response.json({ error: "Verification failed" }, { status: 403 });
  }

  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const bucket = currentHourBucket();
  const pepper = env.STATS_KEY ?? "";
  const voterHash = await sha256Hex(`${ip}|${ua}|${bucket}|${pepper}`);

  try {
    await env.DB.prepare(
      "INSERT INTO lobo_votes (model_id, hour_bucket, voter_hash) VALUES (?, ?, ?) ON CONFLICT (model_id, hour_bucket, voter_hash) DO NOTHING",
    )
      .bind(modelId, bucket, voterHash)
      .run();
    const counts = await readCrowdVotes1h(env);
    return Response.json(
      { ok: true, modelId, count1h: counts[modelId] ?? 0 },
      { headers: { "Cache-Control": "no-store", ...CORS_HEADERS } },
    );
  } catch {
    return Response.json({ error: "Could not record vote" }, { status: 500 });
  }
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function handleWaitlistSignup(request: Request, env: WorkerEnv): Promise<Response> {
  if (!env?.DB) return Response.json({ error: "Waitlist unavailable" }, { status: 503 });
  let body: any = null;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  // Honeypot trap for bots: pretend success, store nothing.
  if (typeof body?.website === "string" && body.website.trim().length > 0) {
    return Response.json({ ok: true });
  }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return Response.json({ error: "Please enter a valid email address." }, { status: 400 });
  }
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 200) : null;
  try {
    await env.DB.prepare(
      "INSERT INTO alert_waitlist (site, email, note) VALUES ('isitlobotomized', ?, ?) ON CONFLICT (site, email) DO NOTHING",
    )
      .bind(email, note)
      .run();
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not save signup right now." }, { status: 500 });
  }
}

const TRAFFIC_BOT_UA =
  /bingbot|googlebot|duckduckbot|yandex|baiduspider|slurp|ahrefs|semrush|petalbot|gptbot|claudebot|bytespider|applebot|headlesschrome|curl\/|python-urllib|python-requests|wget\//i;
const TRAFFIC_AI_SEARCH =
  /(^|\.)(chatgpt\.com|chat\.openai\.com|perplexity\.ai|claude\.ai|copilot\.microsoft\.com|gemini\.google\.com|you\.com|meta\.ai)$/i;
const TRAFFIC_ORGANIC_SEARCH =
  /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.brave\.com|ecosia\.org|search\.yahoo\.com)$/i;

function classifyTrafficRequest(request: Request): string {
  const ua = request.headers.get("user-agent") || "";
  if (/oai-searchbot/i.test(ua)) return "bot:oai-searchbot";
  if (/gptbot|chatgpt-user/i.test(ua)) return "bot:gptbot";
  if (/perplexitybot|perplexity-user/i.test(ua)) return "bot:perplexitybot";
  if (/claudebot|claude-web|anthropic-ai/i.test(ua)) return "bot:claudebot";
  if (/googlebot|google-extended|googleother/i.test(ua)) return "bot:googlebot";
  if (/bingbot|adidxbot/i.test(ua)) return "bot:bingbot";
  if (TRAFFIC_BOT_UA.test(ua)) return "bot:other";
  const cf = (request as any).cf;
  if (
    cf?.botManagement?.verifiedBot ||
    cf?.verifiedBotCategory ||
    request.headers.get("sec-fetch-mode") !== "navigate" ||
    request.headers.get("sec-fetch-dest") !== "document"
  ) {
    return "bot:scraper";
  }

  const url = new URL(request.url);
  const utmSource = (url.searchParams.get("utm_source") || "").toLowerCase();
  const utmMedium = (url.searchParams.get("utm_medium") || "").toLowerCase();
  if (utmSource === "google_ads" || utmMedium === "cpc" || url.searchParams.has("gclid")) return "paid";
  const referer = request.headers.get("referer") || "";
  if (referer) {
    try {
      const refHost = new URL(referer).hostname.toLowerCase();
      if (refHost && refHost !== url.hostname.toLowerCase()) {
        if (TRAFFIC_AI_SEARCH.test(refHost)) return "ai_search";
        if (TRAFFIC_ORGANIC_SEARCH.test(refHost)) return "organic_search";
        return "referral";
      }
    } catch {
      // ignore malformed referer
    }
  }
  return "direct";
}

function recordTrafficHit(request: Request, env: WorkerEnv, ctx: { waitUntil(p: Promise<unknown>): void }): void {
  if (!env?.DB || request.method !== "GET") return;
  try {
    const channel = classifyTrafficRequest(request);
    const day = new Date().toISOString().slice(0, 10);
    const write = Promise.resolve(
      env.DB.prepare(
        "INSERT INTO traffic_daily (site, day, channel, hits) VALUES ('isitlobotomized', ?, ?, 1) ON CONFLICT (site, day, channel) DO UPDATE SET hits = hits + 1",
      )
        .bind(day, channel)
        .run(),
    ).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(write);
  } catch {
    // non-fatal telemetry failure
  }
}

async function handleTrafficStats(request: Request, env: WorkerEnv): Promise<Response> {
  if (!env?.STATS_KEY) return Response.json({ error: "Stats not configured" }, { status: 503 });
  const supplied = request.headers.get("x-automadic-key");
  if (!supplied) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(supplied)),
    crypto.subtle.digest("SHA-256", enc.encode(env.STATS_KEY)),
  ]);
  const av = new Uint8Array(a);
  const bv = new Uint8Array(b);
  if (av.reduce((acc, byte, i) => acc | (byte ^ bv[i]), 0)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const empty = { organic_search: 0, ai_search: 0, paid: 0, referral: 0, direct: 0, ai_crawlers: 0, search_crawlers: 0 };
  const traffic: any = { ...empty, bots: {}, last_7d: { ...empty } };
  if (env.DB) {
    try {
      const { results } = await env.DB.prepare(
        "SELECT channel, SUM(hits) AS total, SUM(CASE WHEN day >= date('now', '-6 days') THEN hits ELSE 0 END) AS last_7d FROM traffic_daily WHERE site = 'isitlobotomized' GROUP BY channel",
      ).all();
      const aiBots = new Set(["bot:oai-searchbot", "bot:gptbot", "bot:perplexitybot", "bot:claudebot"]);
      const searchBots = new Set(["bot:googlebot", "bot:bingbot"]);
      for (const row of results || []) {
        const ch = row.channel as string;
        const total = Number(row.total) || 0;
        const d7 = Number(row.last_7d) || 0;
        if (Object.prototype.hasOwnProperty.call(empty, ch)) {
          traffic[ch] = total;
          traffic.last_7d[ch] = d7;
        } else if (ch && ch.startsWith("bot:")) {
          traffic.bots[ch.slice(4)] = total;
          if (aiBots.has(ch)) {
            traffic.ai_crawlers += total;
            traffic.last_7d.ai_crawlers += d7;
          } else if (searchBots.has(ch)) {
            traffic.search_crawlers += total;
            traffic.last_7d.search_crawlers += d7;
          }
        }
      }
    } catch {
      // ignore if table absent
    }
  }
  let waitlistCount = 0;
  if (env.DB) {
    try {
      const wl = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM alert_waitlist WHERE site = 'isitlobotomized'",
      ).all();
      waitlistCount = Number(wl.results?.[0]?.n) || 0;
    } catch {
      // ignore if table absent
    }
  }
  return Response.json(
    { site: "isitlobotomized", traffic, waitlist_count: waitlistCount },
    { headers: { "Cache-Control": "no-store" } },
  );
}

function getEdgeCache(): Cache | null {
  const g = globalThis as unknown as { caches?: { default?: Cache } };
  return g.caches?.default ?? null;
}

async function loadCachedSnapshot(
  origin: string,
  env: WorkerEnv,
  ctx: { waitUntil(p: Promise<unknown>): void },
): Promise<PulseSnapshot | null> {
  const cache = getEdgeCache();
  const cacheKey = new Request(`${origin}/api/pulse`, { method: "GET" });

  let baseSnapshot: PulseSnapshot | null = null;
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) baseSnapshot = (await cached.json().catch(() => null)) as PulseSnapshot | null;
  }
  if (!baseSnapshot) {
    // Serve the last stored snapshot at any age; each card shows how old its data is.
    baseSnapshot = await readStoredSnapshot(env);
    if (!baseSnapshot) return null;
    // Only a miss fills the cache; re-putting on hits would keep a 60s entry alive forever.
    if (cache && ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(
        cache.put(
          cacheKey,
          new Response(JSON.stringify(baseSnapshot), {
            headers: { "Content-Type": "application/json", "Cache-Control": "max-age=60" },
          }),
        ),
      );
    }
  }
  return baseSnapshot;
}

function findModelInSnapshot(snapshot: PulseSnapshot, modelId: ModelPulse["id"]): ModelPulse | null {
  return (snapshot.models || []).find((m) => m.id === modelId) ?? null;
}

const MODEL_PAGE_RE = /^\/([a-z0-9_-]+)\/?$/i;
const OG_PNG_RE = /^\/og\/([^/]+)\.png$/i;
const CARD_SVG_RE = /^\/card\/([^/]+)\.svg$/i;
const BADGE_SVG_RE = /^\/badge\/([^/]+)\.svg$/i;

async function handleCardAsset(
  kind: "og" | "card" | "badge",
  slug: string,
  url: URL,
  method: string,
  env: WorkerEnv,
  ctx: { waitUntil(p: Promise<unknown>): void },
): Promise<Response> {
  const resolved = resolveModelSlug(slug);
  if (!resolved) {
    return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const ext = kind === "og" ? "png" : "svg";
  if (resolved.redirect) {
    return Response.redirect(`${url.origin}/${kind}/${resolved.id}.${ext}${url.search}`, 301);
  }

  const bucket = sanitizeReceiptBucket(url.searchParams.get("t"));
  const cache = getEdgeCache();
  const cacheKey = new Request(`${url.origin}/${kind}/${resolved.id}.${ext}?t=${bucket}`, { method: "GET" });

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return method === "HEAD" ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
    }
  }

  const snapshot = await loadCachedSnapshot(url.origin, env, ctx);
  if (!snapshot) {
    return new Response("No pulse stored yet", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const model = findModelInSnapshot(snapshot, resolved.id);
  if (!model) {
    return new Response("Model data unavailable", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const headers: Record<string, string> = {
    "Cache-Control": "public, max-age=300, stale-while-revalidate=300",
    ...CORS_HEADERS,
  };

  let body: Uint8Array | string;
  if (kind === "og") {
    headers["Content-Type"] = "image/png";
    body = await renderCardPng(model, snapshot);
  } else if (kind === "card") {
    headers["Content-Type"] = "image/svg+xml; charset=utf-8";
    body = renderCardSvg(model, snapshot);
  } else {
    headers["Content-Type"] = "image/svg+xml; charset=utf-8";
    body = renderBadgeSvg(model);
  }

  const response = new Response(body, { status: 200, headers });
  if (cache && ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }
  return method === "HEAD" ? new Response(null, { status: 200, headers }) : response;
}

async function handleModelPage(
  modelId: ModelPulse["id"],
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: { waitUntil(p: Promise<unknown>): void },
): Promise<Response> {
  if (request.method === "GET") {
    recordTrafficHit(request, env, ctx);
  }

  const bucket = sanitizeReceiptBucket(url.searchParams.get("t"));
  const cache = getEdgeCache();
  const cacheKey = new Request(`${url.origin}/${modelId}?t=${bucket}`, { method: "GET" });

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return request.method === "HEAD" ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
    }
  }

  const snapshot = await loadCachedSnapshot(url.origin, env, ctx);
  if (!snapshot) {
    return new Response("No pulse stored yet", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const model = findModelInSnapshot(snapshot, modelId);
  if (!model) {
    return new Response("Model data unavailable", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const votes = await readCrowdVotes1h(env);
  const enrichedModel: ModelPulse = {
    ...model,
    crowdVotes1h: votes[model.id] ?? 0,
  };

  const html = renderModelPageHtml(enrichedModel, snapshot, url.origin, bucket);
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=120, stale-while-revalidate=300",
  };
  const response = new Response(html, { status: 200, headers });
  if (cache && ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }
  return request.method === "HEAD" ? new Response(null, { status: 200, headers }) : response;
}

function jsonResponse(data: unknown, status = 200, maxAgeSec = 300): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${maxAgeSec}, stale-while-revalidate=300`,
      ...CORS_HEADERS,
    },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (url.hostname === "modelpulse.automadic.ai") {
      const target = new URL(request.url);
      target.hostname = "isitlobotomized.automadic.ai";
      return Response.redirect(target.toString(), 301);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method === "GET" && pathname === "/api/traffic-stats") {
      return handleTrafficStats(request, env);
    }

    if (request.method === "POST" && pathname === "/api/waitlist") {
      return handleWaitlistSignup(request, env);
    }

    if (request.method === "POST" && pathname === "/api/snapshot") {
      return handleSnapshotPush(request, env, ctx);
    }

    if (request.method === "GET" && pathname === "/api/baselines") {
      if (url.searchParams.get("source") === "hackernews") {
        return jsonResponse(await readHackerNewsBaselines(env), 200, 0);
      }
      return jsonResponse(await readBaselines(env), 200, 300);
    }

    if (request.method === "POST" && pathname === "/api/vote") {
      return handleVote(request, env);
    }

    if (pathname === "/api/health") {
      return jsonResponse({ ok: true, service: "isitlobotomized", domain: SITE_DOMAIN, runtime: "cloudflare-workers" }, 200, 30);
    }

    if (pathname === "/api/pulse") {
      const baseSnapshot = await loadCachedSnapshot(url.origin, env, ctx);
      if (!baseSnapshot) return jsonResponse({ error: "No pulse stored yet" }, 503, 10);

      // Attach live isolated crowd votes (never alters core status/score)
      const votes = await readCrowdVotes1h(env);
      const enriched = {
        ...baseSnapshot,
        models: (baseSnapshot.models || []).map((m: any) => ({
          ...m,
          crowdVotes1h: votes[m.id] ?? 0,
        })),
      };
      return jsonResponse(enriched, 200, 30);
    }

    if (request.method === "GET" || request.method === "HEAD") {
      if (pathname.startsWith("/og/")) {
        const match = OG_PNG_RE.exec(pathname);
        if (!match) {
          return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
        return handleCardAsset("og", match[1], url, request.method, env, ctx);
      }

      if (pathname.startsWith("/card/")) {
        const match = CARD_SVG_RE.exec(pathname);
        if (!match) {
          return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
        return handleCardAsset("card", match[1], url, request.method, env, ctx);
      }

      if (pathname.startsWith("/badge/")) {
        const match = BADGE_SVG_RE.exec(pathname);
        if (!match) {
          return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
        return handleCardAsset("badge", match[1], url, request.method, env, ctx);
      }

      const modelMatch = MODEL_PAGE_RE.exec(pathname);
      if (modelMatch) {
        const resolved = resolveModelSlug(modelMatch[1]);
        if (resolved) {
          if (resolved.redirect) {
            return Response.redirect(`${url.origin}/${resolved.id}${url.search}`, 301);
          }
          return handleModelPage(resolved.id, request, url, env, ctx);
        }
      }
    }

    const res = await env.ASSETS.fetch(request);
    if (
      request.method === "GET" &&
      res.status === 200 &&
      /^text\/html\s*(?:;|$)/i.test(res.headers.get("content-type") || "")
    ) {
      recordTrafficHit(request, env, ctx);
    }
    return res;
  },
};
