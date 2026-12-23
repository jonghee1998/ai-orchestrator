import assert from "node:assert/strict";
import test from "node:test";
import { claudeLive, parseRateLimitHeaders, parseUsageResponse, readClaudeLive, resetLiveCacheForTest, LIVE_CACHE_MS, LIVE_PROBE_MODEL } from "./liveUsage";
import { withClaudeLive, type UsageView } from "./model";

const TOKEN = "fake-oauth-token-for-test";
const ENV = { ORCH_CLAUDE_TOKEN: TOKEN };
const NOW = Date.parse("2026-12-05T03:00:00Z");

type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown };
type Reply = { status: number; json?: unknown; headers?: Record<string, string> } | "throw";
function fakeFetch(usage: Reply, messages: Reply) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>) }, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const r = u.endsWith("/api/oauth/usage") ? usage : messages;
    if (r === "throw") throw new Error(`network down ${u}`);
    return new Response(r.json === undefined ? null : JSON.stringify(r.json), { status: r.status, headers: r.headers });
  }) as typeof fetch;
  return { f, calls };
}

const USAGE_OK = { five_hour: { utilization: 42.5, resets_at: "2026-12-05T05:00:00+00:00" }, seven_day: { utilization: 71, resets_at: "2026-12-09T00:00:00Z" } };
const HEADERS_OK = {
  "anthropic-ratelimit-unified-5h-utilization": "0.37",
  "anthropic-ratelimit-unified-5h-reset": String(Date.parse("2026-12-05T05:00:00Z") / 1000),
  "anthropic-ratelimit-unified-7d-utilization": "0.8",
  "anthropic-ratelimit-unified-7d-reset": String(Date.parse("2026-12-09T00:00:00Z") / 1000),
};

test("usage endpoint: percent and ISO reset, no message call", async () => {
  const { f, calls } = fakeFetch({ status: 200, json: USAGE_OK }, { status: 500 });
  const r = await readClaudeLive(ENV, NOW, f);
  assert.deepEqual(r, { ok: true, fiveHour: { pct: 42.5, resetsAt: "2026-12-05T05:00:00.000Z" }, sevenDay: { pct: 71, resetsAt: "2026-12-09T00:00:00.000Z" }, checkedAt: new Date(NOW).toISOString(), source: "usage" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].headers["anthropic-beta"], "oauth-2025-04-20");
});

test("usage endpoint refused (403) → 1-token message, read rate-limit headers (0–1 → %)", async () => {
  const { f, calls } = fakeFetch({ status: 403, json: { error: "scope" } }, { status: 200, json: { id: "x" }, headers: HEADERS_OK });
  const r = await readClaudeLive(ENV, NOW, f);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.source, "headers");
  assert.deepEqual(r.fiveHour, { pct: 37, resetsAt: "2026-12-05T05:00:00.000Z" });
  assert.deepEqual(r.sevenDay, { pct: 80, resetsAt: "2026-12-09T00:00:00.000Z" });
  assert.equal(calls.length, 2);
  const body = calls[1].body as { model: string; max_tokens: number };
  assert.equal(body.model, LIVE_PROBE_MODEL);
  assert.equal(body.max_tokens, 1);
  assert.equal(calls[1].headers["anthropic-version"], "2023-06-01");
});

test("429 on the message call still yields usage from its headers", async () => {
  const { f } = fakeFetch("throw", { status: 429, json: { error: "rate" }, headers: { ...HEADERS_OK, "anthropic-ratelimit-unified-5h-utilization": "1" } });
  const r = await readClaudeLive(ENV, NOW, f);
  assert.equal(r.ok && r.fiveHour?.pct, 100);
});

test("failures → short notes without token or URL; no token → not configured", async () => {
  const rejected = await readClaudeLive(ENV, NOW, fakeFetch({ status: 401 }, { status: 401 }).f);
  assert.deepEqual(rejected, { ok: false, error: "실시간 토큰 거부" });
  const down = await readClaudeLive(ENV, NOW, fakeFetch("throw", "throw").f);
  assert.deepEqual(down, { ok: false, error: "실시간 조회 실패(연결)" });
  const noHeaders = await readClaudeLive(ENV, NOW, fakeFetch({ status: 200, json: {} }, { status: 500 }).f);
  assert.deepEqual(noHeaders, { ok: false, error: "실시간 조회 실패(500)" });
  for (const r of [rejected, down, noHeaders]) assert.ok(!JSON.stringify(r).includes(TOKEN) && !JSON.stringify(r).includes("anthropic.com"));
  assert.deepEqual(await readClaudeLive({}, NOW, fakeFetch("throw", "throw").f), { ok: false, error: "실시간 토큰 없음" });
  assert.equal(await claudeLive({ ORCH_CLAUDE_TOKEN: "  " }, false, NOW, fakeFetch("throw", "throw").f), null);
});

test("parsers reject out-of-range or missing values instead of inventing numbers", () => {
  assert.equal(parseUsageResponse({ five_hour: { utilization: -1 }, seven_day: { utilization: "x" } }), null);
  assert.deepEqual(parseUsageResponse({ five_hour: { utilization: 10, resets_at: null } }), { fiveHour: { pct: 10, resetsAt: null }, sevenDay: null });
  assert.equal(parseRateLimitHeaders(new Headers({ "anthropic-ratelimit-unified-5h-utilization": "" })), null);
  assert.equal(parseRateLimitHeaders(new Headers({ "anthropic-ratelimit-unified-5h-utilization": "abc" })), null);
});

test("cache: GET reuses a read for 60 s (failures too); force reads again", async () => {
  resetLiveCacheForTest();
  const { f, calls } = fakeFetch({ status: 200, json: USAGE_OK }, { status: 500 });
  await claudeLive(ENV, false, NOW, f);
  await claudeLive(ENV, false, NOW + LIVE_CACHE_MS - 1, f);
  assert.equal(calls.length, 1);
  await claudeLive(ENV, true, NOW + 1000, f);
  assert.equal(calls.length, 2);
  await claudeLive(ENV, false, NOW + 1000 + LIVE_CACHE_MS, f);
  assert.equal(calls.length, 3);
  resetLiveCacheForTest();
  const bad = fakeFetch({ status: 401 }, { status: 401 });
  await claudeLive(ENV, false, NOW, bad.f);
  await claudeLive(ENV, false, NOW + 1, bad.f);
  assert.equal(bad.calls.length, 2); // one read (usage + message), then cached
  resetLiveCacheForTest();
});

test("cache: an older read finishing after a newer forced read does not overwrite it", async () => {
  resetLiveCacheForTest();
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const slow = (async () => { await gate; return new Response(JSON.stringify({ five_hour: { utilization: 1 } }), { status: 200 }); }) as typeof fetch;
  const fast = fakeFetch({ status: 200, json: USAGE_OK }, { status: 500 });
  const older = claudeLive(ENV, false, NOW, slow);           // poll starts first
  await claudeLive(ENV, true, NOW + 10, fast.f);            // 지금 확인 finishes first
  release();
  await older;
  const now = await claudeLive(ENV, false, NOW + 20, fakeFetch("throw", "throw").f);
  assert.equal(now?.ok && now.fiveHour?.pct, 42.5);
  resetLiveCacheForTest();
});

const snap = (claudeCheckedAt: string | null): UsageView => ({
  updatedAt: "2026-12-05T02:17:00Z",
  claude: { fiveHour: { pct: 10, resetsAt: null }, sevenDay: { pct: 20, resetsAt: null } },
  claudeCheckedAt, claudeError: null,
  codex: { fiveHour: { pct: 5, resetsAt: null }, weekly: null, checkedAt: null, error: null, needsLogin: false, limited: false, limitedUntil: null, limitWhy: null, lastReviewAt: null },
});
const live = { ok: true as const, fiveHour: { pct: 40, resetsAt: null }, sevenDay: { pct: 50, resetsAt: null }, checkedAt: "2026-12-05T03:00:00.000Z", source: "usage" as const };

test("withClaudeLive: newer live replaces Claude only; older or failed live keeps the snapshot", () => {
  const a = withClaudeLive(snap("2026-12-05T02:17:00Z"), live);
  assert.equal(a.claudeLive, true);
  assert.equal(a.usage?.claude?.fiveHour?.pct, 40);
  assert.equal(a.usage?.claudeCheckedAt, live.checkedAt);
  assert.equal(a.usage?.codex.fiveHour?.pct, 5);
  const b = withClaudeLive(snap("2026-12-05T04:00:00Z"), live);
  assert.equal(b.claudeLive, false);
  assert.equal(b.usage?.claude?.fiveHour?.pct, 10);
  const c = withClaudeLive(snap("2026-12-05T02:17:00Z"), { ok: false, error: "실시간 토큰 거부" });
  assert.equal(c.claudeLive, false);
  assert.equal(c.usage?.claude?.fiveHour?.pct, 10);
  assert.equal(c.usage?.claudeError, "실시간 토큰 거부");
  assert.deepEqual(withClaudeLive(snap(null), null), { usage: snap(null), claudeLive: false });
  const d = withClaudeLive(null, live);
  assert.equal(d.usage?.claude?.sevenDay?.pct, 50);
  assert.equal(d.usage?.codex.fiveHour, null);
});

test("withClaudeLive: 네 갈래 모두 초기화 지난 sevenDay는 확인 불가, 실패 오류 글은 그대로", () => {
  const NOW_MS = Date.parse("2026-12-20T00:00:00Z");
  const past = "2026-12-19T23:00:00Z", future = "2026-12-20T02:00:00Z";
  const old = (checkedAt: string | null): UsageView => ({ ...snap(checkedAt), claude: { fiveHour: { pct: 10, resetsAt: future }, sevenDay: { pct: 100, resetsAt: past } } });
  const liveOld = { ...live, checkedAt: "2026-12-20T00:00:00.000Z", fiveHour: { pct: 40, resetsAt: future }, sevenDay: { pct: 100, resetsAt: past } };
  const gone = { pct: null, resetsAt: null };
  const nul = withClaudeLive(old(null), null, NOW_MS);
  assert.deepEqual(nul.usage?.claude?.sevenDay, gone);
  assert.deepEqual(nul.usage?.claude?.fiveHour, { pct: 10, resetsAt: future });
  const fail = withClaudeLive(old("2026-12-19T22:00:00Z"), { ok: false, error: "실시간 토큰 거부" }, NOW_MS);
  assert.deepEqual(fail.usage?.claude?.sevenDay, gone);
  assert.equal(fail.usage?.claudeError, "실시간 토큰 거부");
  const newer = withClaudeLive(old("2026-12-20T04:00:00Z"), liveOld, NOW_MS);
  assert.equal(newer.claudeLive, false);
  assert.deepEqual(newer.usage?.claude?.sevenDay, gone);
  const ok = withClaudeLive(old("2026-12-19T22:00:00Z"), liveOld, NOW_MS);
  assert.equal(ok.claudeLive, true);
  assert.deepEqual(ok.usage?.claude?.sevenDay, gone);
  assert.deepEqual(ok.usage?.claude?.fiveHour, { pct: 40, resetsAt: future });
});
