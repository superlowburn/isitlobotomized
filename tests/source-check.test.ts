import { afterEach, expect, test } from "bun:test";
import { arcticShiftFreshness } from "../src/source-check.ts";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function mock(response: Response | Error) {
  globalThis.fetch = (async () => {
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
}

test("source check accepts fresh posts", async () => {
  mock(Response.json({ data: [{ created_utc: Math.floor(Date.now() / 1000) - 60 }] }));
  expect((await arcticShiftFreshness()).fresh).toBe(true);
});

test("source check rejects stale, empty, redirected and failed responses", async () => {
  for (const response of [
    Response.json({ data: [{ created_utc: Math.floor(Date.now() / 1000) - 7 * 3600 }] }),
    Response.json({ data: [] }),
    new Response(null, { status: 301, headers: { Location: "https://example.com/" } }),
    new Response("failure", { status: 500 }),
    new Error("network error"),
  ]) {
    mock(response);
    expect((await arcticShiftFreshness()).fresh).toBe(false);
  }
});
