import { join, extname } from "node:path";
import { PORT, SITE_DOMAIN } from "./config.ts";
import { getPulseSnapshot, warmPulseCache } from "./pulse.ts";

const PUBLIC_DIR = join(import.meta.dir, "..", "public");
const ASSETS_DIR = join(import.meta.dir, "..", "assets");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=60, stale-while-revalidate=240",
      ...extraHeaders,
    },
  });
}

async function serveStatic(filePath: string): Promise<Response | null> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) return null;
  const ext = extname(filePath);
  return new Response(file, {
    headers: {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
    },
  });
}

const server = Bun.serve({
  port: PORT,
  idleTimeout: 60,
  async fetch(req) {
    const url = new URL(req.url);
    const { pathname } = url;

    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        },
      });
    }

    if (pathname === "/api/health") {
      return jsonResponse({ ok: true, service: "model-pulse", domain: SITE_DOMAIN });
    }

    if (pathname === "/api/pulse") {
      try {
        const forceRefresh = url.searchParams.get("refresh") === "1";
        const snapshot = await getPulseSnapshot({ forceRefresh });
        return jsonResponse(snapshot);
      } catch (err) {
        return jsonResponse(
          { error: "Could not load live pulse right now", detail: err instanceof Error ? err.message : String(err) },
          503,
        );
      }
    }

    if (pathname === "/favicon.svg" || pathname === "/icon.svg") {
      const iconRes = await serveStatic(join(ASSETS_DIR, "icon.svg"));
      if (iconRes) return iconRes;
    }

    if (pathname === "/" || pathname === "/index.html") {
      const res = await serveStatic(join(PUBLIC_DIR, "index.html"));
      if (res) return res;
    }

    // Safe static file lookup in public/
    const cleanPath = pathname.replace(/^\/+/, "");
    if (cleanPath && !cleanPath.includes("..")) {
      const res = await serveStatic(join(PUBLIC_DIR, cleanPath));
      if (res) return res;
    }

    return new Response("Not Found", { status: 404 });
  },
});

console.log(`Model Pulse running at http://localhost:${server.port} (${SITE_DOMAIN})`);
warmPulseCache();
