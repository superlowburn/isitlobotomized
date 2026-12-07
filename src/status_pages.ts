import type { ModelConfig, OfficialStatus } from "./types.ts";

const STATUS_ENDPOINTS: Partial<Record<ModelConfig["id"], { api: string; page: string }>> = {
  claude: { api: "https://status.anthropic.com/api/v2/status.json", page: "https://status.anthropic.com" },
  chatgpt: { api: "https://status.openai.com/api/v2/status.json", page: "https://status.openai.com" },
  deepseek: { api: "https://status.deepseek.com/api/v2/status.json", page: "https://status.deepseek.com" },
};

const VALID_INDICATORS = new Set(["none", "minor", "major", "critical"]);

async function fetchOneStatus(api: string, page: string): Promise<OfficialStatus | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(api, {
      headers: { Accept: "application/json", "User-Agent": "isitlobotomized/0.1" },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const json = (await res.json()) as { status?: { indicator?: string; description?: string } };
    const ind = json?.status?.indicator || "none";
    const indicator = (VALID_INDICATORS.has(ind) ? ind : "none") as OfficialStatus["indicator"];
    return {
      indicator,
      description: (json?.status?.description || "All Systems Operational").slice(0, 120),
      url: page,
    };
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

export async function fetchAllOfficialStatuses(): Promise<Partial<Record<ModelConfig["id"], OfficialStatus>>> {
  const entries = Object.entries(STATUS_ENDPOINTS) as [ModelConfig["id"], { api: string; page: string }][];
  const results = await Promise.all(
    entries.map(async ([id, cfg]) => [id, await fetchOneStatus(cfg.api, cfg.page)] as const),
  );
  const out: Partial<Record<ModelConfig["id"], OfficialStatus>> = {};
  for (const [id, st] of results) {
    if (st) out[id] = st;
  }
  return out;
}
