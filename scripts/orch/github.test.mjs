import test from "node:test";
import assert from "node:assert/strict";

process.env.ORCH_RETRY_WAITS_MS = "0,0,0";
const { client, RETRYABLE } = await import("./github.mjs");

function fakeFetch(statuses) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(init.method);
    const s = statuses.shift();
    if (s === "net") throw new TypeError("fetch failed");
    return new Response(s === 200 ? JSON.stringify({ ok: true }) : "err", { status: s, headers: { "content-type": "application/json" } });
  };
  return calls;
}

test("idempotent calls retry on 5xx·429·network errors, up to 3 retries (2.13.0)", async () => {
  const gh = client("t", "o/r");
  for (const m of ["GET", "PATCH", "PUT", "DELETE"]) assert.ok(RETRYABLE.has(m));
  let calls = fakeFetch([500, 200]);
  assert.deepEqual(await gh.patch("/issues/1", { body: "x" }), { ok: true });
  assert.equal(calls.length, 2);
  calls = fakeFetch(["net", 429, 502, 200]);
  assert.deepEqual(await gh.put("/pulls/1/merge", {}), { ok: true });
  assert.equal(calls.length, 4);
  calls = fakeFetch([500, 500, 500, 500]);
  await assert.rejects(gh.get("/x"), /-> 500/);
  assert.equal(calls.length, 4);
});

test("POST is never retried; 4xx is never retried", async () => {
  const gh = client("t", "o/r");
  let calls = fakeFetch([500, 200]);
  await assert.rejects(gh.post("/issues/1/comments", { body: "x" }), /-> 500/);
  assert.equal(calls.length, 1);
  calls = fakeFetch(["net", 200]);
  await assert.rejects(gh.post("/issues/1/comments", { body: "x" }), /fetch failed/);
  assert.equal(calls.length, 1);
  calls = fakeFetch([422, 200]);
  await assert.rejects(gh.patch("/issues/1", {}), /-> 422/);
  assert.equal(calls.length, 1);
});

test("retry waits are read when a call is made, not when the module is imported (2.90.1)", async () => {
  // 허브 npm test가 ~190초 중 ~170초를 실제 2+5+10초 재시도 대기로 보냈다: 테스트 파일이 환경값을 넣기 전에
  // core·plan-next를 통해 이 모듈을 먼저 불러 기본 대기가 굳었다. 이제 부를 때마다 읽는다.
  const saved = process.env.ORCH_RETRY_WAITS_MS;
  try {
    process.env.ORCH_RETRY_WAITS_MS = "60000,60000,60000";
    process.env.ORCH_RETRY_WAITS_MS = "0,0,0";   // changed after import, as flow.test does
    const gh = client("t", "o/r");
    const calls = fakeFetch(["net", 500, 502, 200]);
    const t0 = Date.now();
    assert.deepEqual(await gh.get("/x"), { ok: true });
    assert.equal(calls.length, 4);
    assert.ok(Date.now() - t0 < 1000, "no real sleeping");
  } finally { process.env.ORCH_RETRY_WAITS_MS = saved; }
});
