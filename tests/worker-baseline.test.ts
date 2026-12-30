import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import worker from "../src/worker.ts";
import { MODELS } from "../src/config.ts";

test("worker stores Reddit and Hacker News baselines separately", async () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE lobo_baseline (model_id TEXT NOT NULL, hour_bucket TEXT NOT NULL, complaint_rate REAL NOT NULL, complaints INTEGER NOT NULL, total_posts INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), PRIMARY KEY (model_id, hour_bucket))");
  const DB = {
    prepare(sql: string) {
      const make = (args: any[]) => ({
        bind: (...values: any[]) => make(values),
        run: async () => db.query(sql).run(...args),
        all: async () => {
          const q = db.query(sql);
          return { results: q.columnNames.length ? q.all(...args) : (q.run(...args), []) };
        },
      });
      return make([]);
    },
  };
  const env: any = { DB, STATS_KEY: "test-key", ASSETS: { fetch: async () => new Response("") } };
  const pending: Promise<unknown>[] = [];
  const ctx: any = { waitUntil: (p: Promise<unknown>) => pending.push(p) };
  const now = Date.now();
  const models = MODELS.map((m, i) => ({
    id: m.id,
    source: i < 3 ? "hackernews" : "reddit",
    status: "green",
    communityStatus: "green",
    stale: i === 2,
    complaintRate: 0.1,
    counts: { totalScanned: 20, nerfReports: 2, outageReports: 0 },
    dataAsOf: new Date(now).toISOString(),
  }));
  const history = Array.from({ length: 3 }, (_, i) => ({
    model: "claude",
    dataAsOf: new Date(now - (i + 1) * 86400000 - 1000).toISOString(),
    complaintRate: 0.05,
    complaints: 1,
    totalPosts: 20,
  }));
  const res = await worker.fetch(new Request("https://isitlobotomized.automadic.ai/api/snapshot", {
    method: "POST",
    headers: { "x-automadic-key": "test-key", "Content-Type": "application/json" },
    body: JSON.stringify({ generatedAt: new Date(now).toISOString(), models, hnHistory: history }),
  }), env, ctx);
  expect(res.status).toBe(200);
  await Promise.all(pending);

  const reddit = db.query("SELECT model_id FROM lobo_baseline").all();
  expect(reddit).toEqual([{ model_id: "deepseek" }]);
  const hn = await (await worker.fetch(new Request("https://isitlobotomized.automadic.ai/api/baselines?source=hackernews"), env, ctx)).json() as any;
  expect(Object.keys(hn)).toEqual(["claude"]);
  expect(hn.claude.samples).toBe(3);
  expect(hn.claude.avgComplaintRate).toBeCloseTo(0.05);
  const stored = db.query("SELECT json FROM lobo_snapshot").get() as any;
  expect(JSON.parse(stored.json).hnHistory).toBeUndefined();
});
