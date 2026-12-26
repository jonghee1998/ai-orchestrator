import assert from "node:assert/strict";
import test from "node:test";
import { limitedUntil } from "./githubHttp";

const NOW = Date.parse("2026-12-23T19:46:00Z");
const RESET = Date.parse("2026-12-23T20:16:00Z");
const reset = { "x-ratelimit-reset": String(RESET / 1000) };
const at = (status: number, headers: Record<string, string>, message = "x") =>
  limitedUntil(new Response(JSON.stringify({ message }), { status, headers }), NOW);

test("limitedUntil: 몫이 찬 403·429는 풀리는 시각, 시각이 없으면 1분 뒤, 몫 표시가 없으면 null", async () => {
  assert.equal(await at(403, { "x-ratelimit-remaining": "0", ...reset }), RESET);
  assert.equal(await at(429, { "x-ratelimit-remaining": "0", ...reset }), RESET);
  assert.equal(await at(403, reset, "API rate limit exceeded for user ID 1."), RESET, "본문 안내만 있어도");
  assert.equal(await at(429, { "retry-after": "120" }), NOW + 120_000);
  assert.equal(await at(403, { "x-ratelimit-remaining": "4000", ...reset }, "You have exceeded a secondary rate limit."), NOW + 60_000, "한 시간 몫이 남았으면 그 시각은 쓰지 않음");
  assert.equal(await at(429, {}), NOW + 60_000, "시각 없는 429");
  assert.equal(await at(403, { "x-ratelimit-remaining": "4000", ...reset }, "Resource not accessible by personal access token"), null);
  assert.equal(await at(403, {}), null);
  assert.equal(await at(404, { "x-ratelimit-remaining": "0", ...reset }), null);
  assert.equal(await at(500, {}), null);
});
