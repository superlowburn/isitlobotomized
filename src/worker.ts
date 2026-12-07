import { CACHE_TTL_MS, SITE_DOMAIN } from "./config.ts";
import { getPulseSnapshot } from "./pulse.ts";

interface WorkerEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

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

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (pathname === "/api/health") {
      return jsonResponse({ ok: true, service: "model-pulse", domain: SITE_DOMAIN, runtime: "cloudflare-workers" }, 200, 30);
    }

    if (pathname === "/api/pulse") {
      const forceRefresh = url.searchParams.get("refresh") === "1";
      const cacheKey = new Request(`${url.origin}/api/pulse`, { method: "GET" });
      const cache = (caches as unknown as { default: Cache }).default;

      if (!forceRefresh) {
        const cached = await cache.match(cacheKey);
        if (cached) return cached;
      }

      try {
        const snapshot = await getPulseSnapshot({ forceRefresh });
        const ttlSec = Math.max(60, Math.floor(CACHE_TTL_MS / 1000));
        const res = jsonResponse(snapshot, 200, ttlSec);
        ctx.waitUntil(cache.put(cacheKey, res.clone()));
        return res;
      } catch (err) {
        return jsonResponse(
          { error: "Could not load live pulse right now", detail: err instanceof Error ? err.message : String(err) },
          503,
          10,
        );
      }
    }

    return env.ASSETS.fetch(request);
  },
};
