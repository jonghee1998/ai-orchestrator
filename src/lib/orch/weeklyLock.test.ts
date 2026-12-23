// 2.103.0 Claude 주간 사용량 잠금 — 상황판 쪽 재발 방지.
// ① weeklyLock.ts(화면) 규칙 = scripts/orch/core.mjs(엔진) 규칙 (같은 값이면 같은 잠금 %·같은 잠김 판정)
// ② POST claude-cap: 10단위만 저장, 저장한 값 = 다음 GET 화면 값, 엔진을 깨움
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import Module from "node:module";
import { WEEKLY_CAP_LABEL, WEEKLY_MEMO_LABEL, HUB_REPO, SANDBOX_REPO, capFor, capValue, parseWeekMemo, pickWeekReading, validCap, weekMemo, weeklyCapSaveText, weeklyLockLines, weeklyLockView, kstShort, type WeekReading } from "./weeklyLock";
import { resetRepoCacheForTest } from "./repoCache";
import { resetCodexCacheForTest } from "./codexLive";
import { claudeLive, resetLiveCacheForTest } from "./liveUsage";
import { resetWeekMemoSyncForTest, syncWeekMemo } from "./weekMemoSync";
import { writeWeekMemo } from "./github";

type Core = {
  validCap: (v: unknown) => number | null;
  capFor: (raw: unknown, nowMs: number) => number;
  capValue: (pct: unknown, resetsAt: unknown, nowMs: number) => string | null;
  weekMemo: (r: WeekReading) => string;
  parseWeekMemo: (d: unknown) => WeekReading | null;
  pickWeekReading: (rs: unknown[], nowMs: number) => WeekReading | null;
  weeklyLockReason: (r: WeekReading | null, cap: number, nowMs: number) => string | null;
  WEEKLY_CAP_STEPS: number[];
  WEEKLY_CAP_DEFAULT: number;
  WEEKLY_CAP_LABEL: string;
  WEEKLY_MEMO_LABEL: string;
};
async function core(): Promise<Core> {
  const { pathToFileURL } = await import("node:url");
  return (new Function("p", "return import(p)") as (p: string) => Promise<Core>)(pathToFileURL(path.resolve("scripts/orch/core.mjs")).href);
}

const NOW = Date.parse("2026-12-18T06:00:00Z");
const RESET = "2026-12-24T15:00:00.000Z";
const iso = (min: number) => new Date(NOW + min * 60_000).toISOString();

test("2.103.0 화면 규칙 = 엔진 규칙(10단위·초기화 후 50·메모 형식·최신 기록 고르기·잠김 판정)", async () => {
  const C = await core();
  assert.equal(C.WEEKLY_CAP_LABEL, WEEKLY_CAP_LABEL);
  assert.equal(C.WEEKLY_MEMO_LABEL, WEEKLY_MEMO_LABEL);
  assert.equal(C.WEEKLY_CAP_DEFAULT, 50);
  const caps: unknown[] = [0, 5, 10, "10", 20, 49, 50, 55, 60, 70, 80, 90, 100, 110, "abc", "", null, undefined, " 30 ", "50%", 50.5, -10];
  for (const v of caps) assert.equal(validCap(v), C.validCap(v), `validCap(${JSON.stringify(v)})`);
  const nows = [NOW, Date.parse(RESET) - 1, Date.parse(RESET), Date.parse(RESET) + 1, NOW - 9 * 24 * 3600_000];
  const raws = ["", `70@${RESET}`, `55@${RESET}`, `30@${iso(-1)}`, `100@${RESET}`, "70", `70@${new Date(NOW + 9 * 24 * 3600_000).toISOString()}`, "abc@x"];
  for (const n of nows) for (const r of raws) assert.equal(capFor(r, n), C.capFor(r, n), `capFor(${r}, ${n})`);
  for (const p of [10, 55, 70, "abc"]) for (const r of [RESET, null, iso(-1), "x"]) assert.equal(capValue(p, r, NOW), C.capValue(p, r, NOW), `capValue(${p}, ${r})`);
  const readings: WeekReading[] = [
    { pct: 63.4, resetsAt: RESET, checkedAt: iso(-5) },
    { pct: 40, resetsAt: RESET, checkedAt: iso(-60) },
    { pct: 100, resetsAt: iso(-60), checkedAt: iso(-3 * 24 * 60) },
    { pct: 90, resetsAt: RESET, checkedAt: iso(30) },
  ];
  for (const r of readings) {
    assert.equal(weekMemo(r), C.weekMemo(r));
    assert.deepEqual(parseWeekMemo(weekMemo(r)), C.parseWeekMemo(C.weekMemo(r)));
  }
  for (const set of [readings, readings.slice(1), readings.slice(2), [readings[1], readings[0]], []]) {
    assert.deepEqual(pickWeekReading(set, NOW), C.pickWeekReading(set, NOW));
  }
  // 잠김 판정: 화면의 locked = 엔진이 잠금 이유를 만드는지
  for (const cap of [`50@${RESET}`, `60@${RESET}`, `70@${RESET}`, "", `30@${iso(-1)}`]) {
    for (const set of [readings, readings.slice(1), readings.slice(2)]) {
      const v = weeklyLockView(cap, set, NOW);
      assert.equal(v.cap, C.capFor(cap, NOW));
      assert.equal(v.locked, C.weeklyLockReason(C.pickWeekReading(set, NOW), C.capFor(cap, NOW), NOW) !== null, `${cap} ${JSON.stringify(set)}`);
    }
  }
});

test("2.103.0 화면 상태: 기한 지난 저장값은 50과 기한 없음, 유효하면 그 주 초기화 시각", () => {
  assert.deepEqual(weeklyLockView(`70@${RESET}`, [], NOW), { cap: 70, stored: `70@${RESET}`, reading: null, locked: false, capUntil: RESET });
  const old = weeklyLockView(`50@${iso(-1)}`, [], NOW);
  assert.equal(old.cap, 50);
  assert.equal(old.capUntil, null, "지난 주 기한은 보여 주지 않음");
  const r = { pct: 51, resetsAt: RESET, checkedAt: iso(-1) };
  assert.equal(weeklyLockView("", [r], NOW).locked, true, "저장값 없으면 기본 50%로 잠김");
  assert.equal(weeklyLockView(`60@${RESET}`, [r], NOW).locked, false);
});

// ---------------------------------------------------------------- route.ts claude-cap

const buildRoot = path.resolve(__dirname, "../..");
type Resolve = (request: string, ...rest: unknown[]) => string;
const M = Module as unknown as { _resolveFilename: Resolve };
const origResolve = M._resolveFilename;
M._resolveFilename = function (request: string, ...rest: unknown[]) {
  return origResolve.call(this, request.startsWith("@/") ? path.join(buildRoot, request.slice(2)) : request, ...rest);
};

const ADMIN = "test-admin-token-for-weekly-lock";
const REPO = "o/r";
type Call = { host: string; method: string; path: string; body?: string };
/** 실시간 Claude(Anthropic) 가짜 응답: live 가 있으면 usage 가 그 값을 주고, fail 이면 usage 500 · messages 401. */
type LiveOpt = { live?: { pct: number; resetsAt: string }; fail?: boolean };
/** 2.104.6 메모 라벨 실패 흉내(참조로 넘겨 테스트 중간에 바꿀 수 있음): 허브 메모 PATCH·POST 처음 N번 500, 메모 GET 500. */
type MemoOpts = { failMemoWrites?: number; failMemoReads?: boolean; holdMemoWrites?: Promise<void> };

function fakeGitHub(labels: Record<string, Record<string, string>>, liveOpt: LiveOpt = {}, memoOpts: MemoOpts = {}) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    calls.push({ host: u.hostname, method, path: u.pathname, body: init?.body ? String(init.body) : undefined });
    const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    if (u.hostname === "api.github.com") {
      const memoPath = `/labels/${encodeURIComponent(WEEKLY_MEMO_LABEL)}`;
      const isMemoRead = method === "GET" && u.pathname.endsWith(memoPath);
      const isHubMemoWrite = (method === "PATCH" && u.pathname === `/repos/${HUB_REPO}${memoPath}`)
        || (method === "POST" && u.pathname === `/repos/${HUB_REPO}/labels` && JSON.parse(String(init?.body ?? "{}")).name === WEEKLY_MEMO_LABEL);
      if (isMemoRead && memoOpts.failMemoReads) return json(500, { message: "boom" });
      if (isHubMemoWrite && memoOpts.holdMemoWrites) await memoOpts.holdMemoWrites; // 풀 때까지 응답을 미룸(호출은 이미 calls 에 기록됨)
      if (isHubMemoWrite && (memoOpts.failMemoWrites ?? 0) > 0) { memoOpts.failMemoWrites = (memoOpts.failMemoWrites ?? 0) - 1; return json(500, { message: "boom" }); }
    }
    if (u.hostname === "api.anthropic.com") {
      if (u.pathname === "/api/oauth/usage" && method === "GET" && liveOpt.live && !liveOpt.fail) return json(200, { seven_day: { utilization: liveOpt.live.pct, resets_at: liveOpt.live.resetsAt } });
      if (u.pathname === "/api/oauth/usage") return json(500, {});
      return json(401, {});
    }
    const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(u.pathname);
    if (!m) return json(404, {});
    const [, repo, rest = ""] = m;
    const lm = /^\/labels\/(.+)$/.exec(rest);
    if (lm) {
      const name = decodeURIComponent(lm[1]);
      if (method === "GET") return labels[repo]?.[name] == null ? json(404, { message: "Not Found" }) : json(200, { name, description: labels[repo][name] });
      if (method === "PATCH") {
        if (labels[repo]?.[name] == null) return json(404, { message: "Not Found" });
        labels[repo][name] = JSON.parse(String(init!.body)).description;
        return json(200, {});
      }
    }
    if (rest === "/labels" && method === "POST") { const b = JSON.parse(String(init!.body)); (labels[repo] ??= {})[b.name] = b.description; return json(201, {}); }
    if (rest === "/actions/workflows/orchestrator.yml/dispatches" && method === "POST") return new Response(null, { status: 204 });
    if (method !== "GET") return json(404, {});
    if (rest === "") return json(200, { homepage: null });
    if (rest === "/issues" || rest.endsWith("/runs") || rest === "/actions/variables") return json(200, rest === "/issues" ? [] : { total_count: 0, workflow_runs: [], variables: [] });
    return json(404, { message: "Not Found" });
  }) as typeof fetch;
  return { f, calls, labels };
}

async function withRoute(labels: Record<string, Record<string, string>>, env: Record<string, string | undefined>, run: (h: { post: (b: unknown, h?: Record<string, string>) => Promise<Response>; get: (q?: string) => Promise<{ weeklyLock: ReturnType<typeof weeklyLockView> }>; calls: Call[]; labels: typeof labels; opts: MemoOpts }) => Promise<void>, liveOpt: LiveOpt = {}, opts: MemoOpts = {}) {
  const keys = ["ORCH_REPOS", "ORCH_REGISTRY", "GITHUB_REPO", "ORCH_GITHUB_TOKEN", "GITHUB_READ_TOKEN", "GITHUB_TOKEN", "CONTROL_ADMIN_TOKEN", "CONTROL_READ_TOKEN", "ORCH_SELF_REPO", "ORCH_CLAUDE_TOKEN"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  const g = fakeGitHub(labels, liveOpt, opts);
  resetRepoCacheForTest();
  resetCodexCacheForTest();
  resetLiveCacheForTest();
  resetWeekMemoSyncForTest();
  try {
    for (const k of keys) delete process.env[k];
    for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
    globalThis.fetch = g.f;
    const { GET, POST } = await import("../../app/api/orch/route");
    const admin = { "x-admin-token": ADMIN };
    const post = (b: unknown, h: Record<string, string> = admin) => POST(new Request("http://localhost/api/orch", { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(b) }));
    const get = async (q = "") => {
      const r = await GET(new Request(`http://localhost/api/orch${q}`, { headers: admin }));
      assert.equal(r.status, 200);
      return (await r.json()) as { weeklyLock: ReturnType<typeof weeklyLockView> };
    };
    await run({ post, get, calls: g.calls, labels: g.labels, opts });
  } finally {
    globalThis.fetch = savedFetch;
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    resetRepoCacheForTest();
    resetCodexCacheForTest();
    resetLiveCacheForTest();
    resetWeekMemoSyncForTest();
  }
}
const ENV = { ORCH_REPOS: REPO, ORCH_REGISTRY: "off", ORCH_GITHUB_TOKEN: "ghp_test_write_token", CONTROL_ADMIN_TOKEN: ADMIN };

test("2.103.0 POST claude-cap: 10단위가 아니면 400, 인증 없으면 401, 쓰기 토큰 없으면 503 — GitHub 호출 0", async () => {
  const future = new Date(Date.now() + 3 * 24 * 3600_000).toISOString();
  await withRoute({ [REPO]: { [WEEKLY_MEMO_LABEL]: weekMemo({ pct: 30, resetsAt: future, checkedAt: new Date().toISOString() }) } }, ENV, async ({ post, calls }) => {
    for (const value of [55, 0, 5, 110, "abc", null, "50%"]) {
      const r = await post({ action: "claude-cap", value });
      assert.equal(r.status, 400, String(value));
      assert.equal(((await r.json()) as { error: string }).error, "bad_cap");
    }
    assert.equal((await post({ action: "claude-cap", value: 70 }, {})).status, 401);
    assert.equal(calls.length, 0);
  });
  await withRoute({}, { ...ENV, ORCH_GITHUB_TOKEN: undefined, GITHUB_READ_TOKEN: "ghp_read_only" }, async ({ post, calls }) => {
    assert.equal((await post({ action: "claude-cap", value: 70 })).status, 503);
    assert.equal(calls.filter((c) => c.method !== "GET").length, 0);
  });
});

test("2.103.0 POST claude-cap 70 → 허브에 '70@그 주 초기화' 저장, 엔진 깨움, 다음 GET 화면 값 = 저장 값", async () => {
  const reset = new Date(Date.now() + 3 * 24 * 3600_000).toISOString();
  const memo = weekMemo({ pct: 63, resetsAt: reset, checkedAt: new Date(Date.now() - 60_000).toISOString() });
  await withRoute({ [REPO]: { [WEEKLY_MEMO_LABEL]: memo } }, ENV, async ({ post, get, calls, labels }) => {
    const before = await get();
    assert.equal(before.weeklyLock.cap, 50, "저장값 없으면 기본 50");
    assert.equal(before.weeklyLock.locked, true, "63% ≥ 50%");
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    const j = (await r.json()) as { ok: boolean; cap: number; stored: string; woke: string[] };
    assert.equal(j.ok, true);
    assert.equal(j.cap, 70);
    assert.equal(j.stored, `70@${reset}`, "기한 = 기록의 주간 초기화 시각");
    assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
    assert.ok(calls.some((c) => c.method === "POST" && c.path === `/repos/${REPO}/actions/workflows/orchestrator.yml/dispatches`), "엔진을 깨워 대기 작업을 이어감");
    const after = await get();
    assert.equal(after.weeklyLock.cap, 70);
    assert.equal(after.weeklyLock.stored, j.stored, "화면 값 = 저장 값");
    assert.equal(after.weeklyLock.locked, false, "63% < 70% → 풀림");
    assert.equal(after.weeklyLock.capUntil, reset);
    assert.deepEqual(Object.keys(labels).sort(), [HUB_REPO, REPO].sort(), "다른 저장소 라벨은 건드리지 않음");
    assert.ok(!(SANDBOX_REPO in labels));
  });
});

// 2.104.1 재발 방지: 저장은 GET 과 같은 규칙(pickWeekReading)으로 고른 유효 초기화 시각만 쓰고, 없으면 503 week_unknown.
const ENV_LIVE = { ...ENV, ORCH_CLAUDE_TOKEN: "sk-ant-fake-test-token" };
const DAY = 24 * 3600_000;
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
const memoOf = (resetMs: number, checkedMs = -60_000, pct = 63) => weekMemo({ pct, resetsAt: inMs(resetMs), checkedAt: inMs(checkedMs) });
const githubWrites = (calls: Call[]) => calls.filter((c) => c.host === "api.github.com" && c.method !== "GET");

async function expectWeekUnknown(labels: Record<string, Record<string, string>>, env: Record<string, string | undefined>, opt: LiveOpt = {}, extra?: (calls: Call[]) => void) {
  await withRoute(labels, env, async ({ post, calls, labels: l }) => {
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 503);
    assert.equal(((await r.json()) as { error: string }).error, "week_unknown");
    assert.equal(l[HUB_REPO]?.[WEEKLY_CAP_LABEL], undefined, "허브 라벨을 만들지 않음");
    assert.equal(githubWrites(calls).length, 0, "GitHub 쓰기 0회");
    extra?.(calls);
  }, opt);
}

test("2.104.1 (a) 메모 라벨 없음·실시간 토큰 없음 → 503 week_unknown, 쓰기 0", async () => {
  await expectWeekUnknown({}, ENV);
  await expectWeekUnknown({ [REPO]: {} }, ENV);
});

test("2.104.1 (b) 메모 초기화 시각이 이미 지남 → 503 week_unknown, 쓰기 0", async () => {
  await expectWeekUnknown({ [REPO]: { [WEEKLY_MEMO_LABEL]: memoOf(-3600_000, -2 * 3600_000) } }, ENV);
});

test("2.104.1 (c) 실시간 resets_at 이 지남 + 유효 메모 → 메모 초기화 시각으로 저장", async () => {
  const reset = inMs(3 * DAY);
  const memo = weekMemo({ pct: 63, resetsAt: reset, checkedAt: inMs(-60_000) });
  await withRoute({ [REPO]: { [WEEKLY_MEMO_LABEL]: memo } }, ENV_LIVE, async ({ post, labels }) => {
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    const j = (await r.json()) as { stored: string };
    assert.equal(j.stored, `70@${reset}`);
    assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
  }, { live: { pct: 10, resetsAt: inMs(-3600_000) } });
});

test("2.104.1 (d) 실시간·메모 모두 유효하고 메모 checkedAt 이 더 새로우면 메모 초기화 시각", async () => {
  const memoReset = inMs(3 * DAY);
  const memo = weekMemo({ pct: 63, resetsAt: memoReset, checkedAt: inMs(60_000) }); // +5분까지 허용
  await withRoute({ [REPO]: { [WEEKLY_MEMO_LABEL]: memo } }, ENV_LIVE, async ({ post }) => {
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { stored: string }).stored, `70@${memoReset}`);
  }, { live: { pct: 10, resetsAt: inMs(2 * DAY) } });
});

test("2.104.1 (e) 실시간만 유효(메모 없음) → 실시간 resets_at 으로 저장", async () => {
  const liveReset = inMs(2 * DAY);
  await withRoute({}, ENV_LIVE, async ({ post, labels }) => {
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    const j = (await r.json()) as { stored: string };
    assert.equal(j.stored, `70@${liveReset}`);
    assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
  }, { live: { pct: 10, resetsAt: liveReset } });
});

test("2.104.1 (f) 실시간 조회 실패 + 메모 없음 → 503 week_unknown, GitHub 쓰기 0, Anthropic usage GET 1·messages POST 1", async () => {
  await expectWeekUnknown({}, ENV_LIVE, { fail: true }, (calls) => {
    const a = calls.filter((c) => c.host === "api.anthropic.com");
    assert.equal(a.filter((c) => c.method === "GET" && c.path === "/api/oauth/usage").length, 1);
    assert.equal(a.filter((c) => c.method === "POST" && c.path === "/v1/messages").length, 1);
    assert.equal(a.length, 2);
  });
});

test("2.104.1 (g) 메모 checkedAt 이 지금+10분(5분 넘게 미래) → 503 week_unknown, 쓰기 0", async () => {
  await expectWeekUnknown({ [REPO]: { [WEEKLY_MEMO_LABEL]: memoOf(3 * DAY, 10 * 60_000) } }, ENV);
});

test("2.104.1 (h) 메모 초기화 시각이 지금+9일(8일 초과) → 503 week_unknown, 쓰기 0", async () => {
  await expectWeekUnknown({ [REPO]: { [WEEKLY_MEMO_LABEL]: memoOf(9 * DAY) } }, ENV);
});

test("2.104.1 (i) 경계 회귀: 고른 직후 초기화 시각이 지나도 7일 대체 없이 고른 시각 그대로 저장", async () => {
  const T0 = Date.parse("2026-12-18T06:00:00Z");
  const memo = weekMemo({ pct: 63, resetsAt: new Date(T0 + 1000).toISOString(), checkedAt: new Date(T0 - 60_000).toISOString() });
  const realNow = Date.now;
  let passed = false; // pickWeekReading 이 시각을 읽은 뒤
  Date.now = () => {
    if (passed) return T0 + 2000;
    if (/pickWeekReading/.test(new Error().stack ?? "")) { passed = true; return T0; }
    return T0;
  };
  try {
    await withRoute({ [REPO]: { [WEEKLY_MEMO_LABEL]: memo } }, ENV, async ({ post, labels }) => {
      const r = await post({ action: "claude-cap", value: 70 });
      assert.equal(r.status, 200);
      const j = (await r.json()) as { stored: string };
      assert.ok(passed, "pickWeekReading 안에서 시계를 읽었음");
      assert.equal(j.stored, `70@${new Date(T0 + 1000).toISOString()}`, "고른 직후 시각이 지나도 7일 대체 없음");
      assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
    });
  } finally {
    Date.now = realNow;
  }
});

test("2.104.1 weeklyCapSaveText: 저장 결과 문구 표(성공·write_unconfigured·week_unknown·기타 error·body null)", () => {
  const W = "쓰기 설정 안내";
  const WEEK = "주간 초기화 시각을 아직 몰라 저장하지 않았어요 · 잠시 뒤 다시 골라 주세요";
  const rows: [boolean, { ok?: boolean; cap?: number; error?: string } | null, string][] = [
    [true, { ok: true, cap: 70 }, "70%로 저장했어요"],
    [false, { error: "write_unconfigured" }, W],
    [false, { error: "week_unknown" }, WEEK],
    [false, { error: "boom" }, "저장 실패 · boom"],
    [false, null, "저장 실패"],
  ];
  for (const [httpOk, body, want] of rows) assert.equal(weeklyCapSaveText(httpOk, body, W), want);
  assert.doesNotMatch(weeklyCapSaveText(false, { error: "week_unknown" }, W), /week_unknown/);
});

// 2.104.0 재발 방지: AI ON/OFF 맨 위 주간 잠금 두 줄(사용자가 정한 문구 12-18).
test("2.104.0 weeklyLockLines: 현상태 문구 두 가지만, '지금:·넘으면:·풀림:' 없음", () => {
  const r: WeekReading = { pct: 30, resetsAt: RESET, checkedAt: iso(-1) };
  assert.equal(weeklyLockLines({ locked: false, reading: r, capUntil: null }).state, "현상태: 운영 중");
  assert.equal(weeklyLockLines({ locked: true, reading: { ...r, pct: 60 }, capUntil: null }).state, "현상태: 주간 허용 한도 초과로 멈춤");
  for (const locked of [true, false]) {
    const { state, hint } = weeklyLockLines({ locked, reading: r, capUntil: null });
    assert.doesNotMatch(state + hint, /지금:|넘으면:|풀림:/);
  }
});

test("2.104.0 weeklyLockLines: 초기화 시각은 Claude가 준 값 그대로(고정값 아님) — 값이 바뀌면 문구도 바뀜", () => {
  const a = weeklyLockLines({ locked: false, reading: { pct: 10, resetsAt: "2026-12-24T15:00:00.000Z", checkedAt: iso(-1) }, capUntil: null }).hint;
  const b = weeklyLockLines({ locked: false, reading: { pct: 10, resetsAt: "2026-12-31T06:30:00.000Z", checkedAt: iso(-1) }, capUntil: null }).hint;
  assert.equal(a, "한도가 찼을 경우: % 올리거나 12/25 0시 초기화 예정");
  assert.equal(b, "한도가 찼을 경우: % 올리거나 12/31 15시 30분 초기화 예정");
  // 사용량 기록이 없으면 잠금을 저장한 주의 초기화 시각, 그것도 없으면 '확인 중'(지어내지 않음)
  assert.equal(weeklyLockLines({ locked: false, reading: null, capUntil: "2026-12-24T15:00:00.000Z" }).hint, "한도가 찼을 경우: % 올리거나 12/25 0시 초기화 예정");
  assert.match(weeklyLockLines({ locked: false, reading: null, capUntil: null }).hint, /시각 확인 중/);
  assert.equal(kstShort("bad"), null);
});

test("2.104.0 화면 값 = 저장 값: weeklyLockView 의 cap·locked 가 두 줄과 선택 칸에 그대로", () => {
  const capRaw = capValue(70, RESET, NOW)!;
  const v = weeklyLockView(capRaw, [{ pct: 72, resetsAt: RESET, checkedAt: iso(-2) }], NOW);
  assert.equal(v.cap, 70);
  assert.equal(weeklyLockLines(v).state, "현상태: 주간 허용 한도 초과로 멈춤");
  const v2 = weeklyLockView(capRaw, [{ pct: 69, resetsAt: RESET, checkedAt: iso(-2) }], NOW);
  assert.equal(weeklyLockLines(v2).state, "현상태: 운영 중");
});

// 2.104.4 재발 방지: 초기화 안내는 운영 중·멈춤 상관없이 같은 문구로 항상 나온다(사용자 12-18).
test("2.104.4 weeklyLockLines: '한도가 찼을 경우:' 안내는 잠김 여부와 상관없이 같다", () => {
  const r = { pct: 10, resetsAt: "2026-12-24T15:00:00.000Z", checkedAt: new Date().toISOString() };
  const open = weeklyLockLines({ locked: false, reading: r, capUntil: null }).hint;
  const shut = weeklyLockLines({ locked: true, reading: r, capUntil: null }).hint;
  assert.equal(open, "한도가 찼을 경우: % 올리거나 12/25 0시 초기화 예정");
  assert.equal(shut, open);
});

// 2.104.6 재발 방지: GET 이 본 실시간 사용량을 허브 메모에 확실히 남긴다(실패하면 다음 GET 에서 다시, 동시 GET 은 한 번, 더 새 허브 메모는 보존).
const hubMemoPath = `/repos/${HUB_REPO}/labels`;
const hubMemoWrites = (calls: Call[]) => calls.filter((c) => c.host === "api.github.com" && (c.method === "PATCH" || c.method === "POST") && c.path.startsWith(hubMemoPath)
  && (c.method === "PATCH" ? c.path === `${hubMemoPath}/${encodeURIComponent(WEEKLY_MEMO_LABEL)}` : JSON.parse(c.body ?? "{}").name === WEEKLY_MEMO_LABEL));

test("2.104.6 GET: 첫 허브 메모 쓰기가 500 이면 다음 GET 에서 다시 써서 메모 = 실시간 값, 그 뒤 GET 은 다시 쓰지 않음", async () => {
  const live = { pct: 63, resetsAt: inMs(2 * DAY) };
  await withRoute({}, ENV_LIVE, async ({ get, calls, labels }) => {
    const lv = await claudeLive(process.env); // 60초 캐시를 채워 이어지는 GET 이 같은 checkedAt 을 쓰게
    assert.ok(lv?.ok);
    const reading = { pct: 63, resetsAt: live.resetsAt, checkedAt: lv.checkedAt };
    const first = await get();
    assert.equal(first.weeklyLock.locked, true, "화면 값은 쓰기 실패와 상관없이 실시간 값");
    assert.equal(labels[HUB_REPO]?.[WEEKLY_MEMO_LABEL], undefined, "첫 쓰기 실패 → 메모 없음");
    await get();
    assert.equal(labels[HUB_REPO]?.[WEEKLY_MEMO_LABEL], weekMemo(reading), "다음 GET 에서 다시 써서 메모 = 실시간 값");
    const before = hubMemoWrites(calls).length;
    await get();
    assert.equal(hubMemoWrites(calls).length, before, "성공 뒤 같은 값은 다시 쓰지 않음");
  }, { live }, { failMemoWrites: 1 });
});

test("2.104.6 GET 동시 두 번(같은 실시간 값) → 허브 메모 PATCH 1회·POST /labels 1회", async () => {
  const live = { pct: 63, resetsAt: inMs(2 * DAY) };
  await withRoute({}, ENV_LIVE, async ({ get, calls, labels }) => {
    const lv = await claudeLive(process.env);
    assert.ok(lv?.ok);
    await Promise.all([get(), get()]);
    const w = calls.filter((c) => c.host === "api.github.com" && c.method !== "GET");
    assert.equal(w.filter((c) => c.method === "PATCH" && c.path === `${hubMemoPath}/${encodeURIComponent(WEEKLY_MEMO_LABEL)}`).length, 1);
    assert.equal(w.filter((c) => c.method === "POST" && c.path === hubMemoPath).length, 1);
    assert.equal(labels[HUB_REPO][WEEKLY_MEMO_LABEL], weekMemo({ pct: 63, resetsAt: live.resetsAt, checkedAt: lv.checkedAt }));
  }, { live });
});

test("2.104.6 GET: 이 프로세스가 A 를 쓴 뒤 엔진이 더 새 값 C 로 바꾼 허브 메모는 덮어쓰지 않음", async () => {
  const live = { pct: 60, resetsAt: inMs(2 * DAY) };
  await withRoute({}, ENV_LIVE, async ({ get, calls, labels }) => {
    const lv = await claudeLive(process.env);
    assert.ok(lv?.ok);
    await get();
    assert.equal(labels[HUB_REPO][WEEKLY_MEMO_LABEL], weekMemo({ pct: 60, resetsAt: live.resetsAt, checkedAt: lv.checkedAt }), "A 기록");
    const c = weekMemo({ pct: 80, resetsAt: live.resetsAt, checkedAt: inMs(2 * 60_000) }); // 엔진이 나중에 쓴 다른 값
    labels[HUB_REPO][WEEKLY_MEMO_LABEL] = c;
    const before = hubMemoWrites(calls).length;
    await get("?fresh=1"); // 같은 실시간 캐시 값, 메모는 새로 읽음
    assert.equal(hubMemoWrites(calls).length, before);
    assert.equal(labels[HUB_REPO][WEEKLY_MEMO_LABEL], c, "C 그대로");
    // 새 실시간 checkedAt(여전히 C 보다 이전, 값 다름)으로도 C 를 덮지 않음
    resetLiveCacheForTest();
    await claudeLive(process.env);
    await get("?fresh=1");
    assert.equal(hubMemoWrites(calls).length, before);
    assert.equal(labels[HUB_REPO][WEEKLY_MEMO_LABEL], c, "C 그대로");
  }, { live });
});

test("2.104.6 GET: A 를 쓴 뒤 엔진이 실시간 B 와 같은 값·더 새 시각 C 로 바꾼 허브 메모는 C 의 시각을 지킨다", async () => {
  const live = { pct: 61, resetsAt: inMs(2 * DAY) };
  await withRoute({}, ENV_LIVE, async ({ get, labels }) => {
    assert.ok((await claudeLive(process.env))?.ok);
    await get(); // A(61%) 기록 → lastIssued = A
    assert.equal(parseWeekMemo(labels[HUB_REPO][WEEKLY_MEMO_LABEL])?.pct, 61);
    live.pct = 60; // 새 실시간 B(60%)
    resetLiveCacheForTest();
    const lvB = await claudeLive(process.env);
    assert.ok(lvB?.ok);
    const cAt = new Date(Date.parse(lvB.checkedAt) + 2 * 60_000).toISOString();
    const c = weekMemo({ pct: 60, resetsAt: live.resetsAt, checkedAt: cAt }); // 엔진이 B 보다 나중에 같은 값을 기록
    labels[HUB_REPO][WEEKLY_MEMO_LABEL] = c;
    const view = await get("?fresh=1");
    const memo = parseWeekMemo(labels[HUB_REPO][WEEKLY_MEMO_LABEL]);
    assert.equal(memo?.pct, 60);
    assert.equal(Date.parse(memo!.checkedAt), Date.parse(cAt), "메모의 더 새 확인 시각을 B 의 낡은 시각으로 되돌리지 않음");
    assert.equal(view.weeklyLock.reading?.pct, 60);
    // 그 뒤 B 와 C 사이 시각의 다른 값은 C 를 덮지 않음(메모 C 가 더 새롭고 값이 달라 skip=newer)
    live.pct = 70;
    resetLiveCacheForTest();
    await claudeLive(process.env);
    await get("?fresh=1");
    assert.equal(Date.parse(parseWeekMemo(labels[HUB_REPO][WEEKLY_MEMO_LABEL])!.checkedAt), Date.parse(cAt), "C 그대로");
    assert.equal(parseWeekMemo(labels[HUB_REPO][WEEKLY_MEMO_LABEL])?.pct, 60);
  }, { live });
});

// Codex 지적(run 666 수정 2회차): 같은 실시간 캐시 값이면 허브 메모 시각이 바뀌어도 총 쓰기 3회(PATCH 500 이라 PATCH 수 = 시도 수).
const hubMemoPatches = (calls: Call[]) => hubMemoWrites(calls).filter((c) => c.method === "PATCH").length;
const memoAt = (lvAt: string, min: number) => new Date(Date.parse(lvAt) + min * 60_000).toISOString();

for (const k of [1, 2, 3]) {
  test(`2.104.6 GET: 실시간 63% 쓰기 ${k}번 실패 뒤 같은 값·더 새 시각 메모가 계속 바뀌어도 추가 시도 ${3 - k}회`, async () => {
    const live = { pct: 63, resetsAt: inMs(2 * DAY) };
    await withRoute({ [HUB_REPO]: {} }, ENV_LIVE, async ({ get, calls, labels, opts }) => {
      const lv = await claudeLive(process.env);
      assert.ok(lv?.ok);
      labels[HUB_REPO][WEEKLY_MEMO_LABEL] = weekMemo({ pct: 10, resetsAt: live.resetsAt, checkedAt: inMs(-3600_000) }); // PATCH 경로(404→POST 없음)
      for (let i = 0; i < k; i++) await get("?fresh=1");
      assert.equal(hubMemoPatches(calls), k);
      for (let i = 1; i <= 4; i++) {
        labels[HUB_REPO][WEEKLY_MEMO_LABEL] = weekMemo({ pct: 63, resetsAt: live.resetsAt, checkedAt: memoAt(lv.checkedAt, i) });
        await get("?fresh=1");
        await get("?fresh=1");
      }
      assert.equal(hubMemoPatches(calls), 3, "같은 실시간 값은 메모 시각이 바뀌어도 총 3회");
      assert.equal(hubMemoWrites(calls).filter((c) => c.method === "POST").length, 0);
      assert.ok((opts.failMemoWrites ?? 0) > 0, "끝까지 계속 실패하는 조건");
    }, { live }, { failMemoWrites: 100 });
  });
}

test("2.104.6 GET: 남은 횟수 안의 복구 쓰기는 성공하고 메모의 더 새 시각을 지키며, 메모 조회가 실패해도 시각을 되돌리지 않음", async () => {
  const live = { pct: 63, resetsAt: inMs(2 * DAY) };
  await withRoute({ [HUB_REPO]: {} }, ENV_LIVE, async ({ get, calls, labels, opts }) => {
    const lv = await claudeLive(process.env);
    assert.ok(lv?.ok);
    labels[HUB_REPO][WEEKLY_MEMO_LABEL] = weekMemo({ pct: 10, resetsAt: live.resetsAt, checkedAt: inMs(-3600_000) });
    await get("?fresh=1"); // 1번째 실패
    const cAt = memoAt(lv.checkedAt, 2);
    labels[HUB_REPO][WEEKLY_MEMO_LABEL] = weekMemo({ pct: 63, resetsAt: live.resetsAt, checkedAt: cAt });
    await get("?fresh=1"); // 2번째 실패(같은 값·더 새 메모 시각 등록)
    assert.equal(hubMemoPatches(calls), 2);
    labels[HUB_REPO][WEEKLY_MEMO_LABEL] = weekMemo({ pct: 10, resetsAt: live.resetsAt, checkedAt: inMs(-3600_000) }); // 메모가 다른 낡은 값으로 바뀜
    opts.failMemoWrites = 0;
    opts.failMemoReads = true; // 메모를 못 읽어도
    await get("?fresh=1"); // 3번째 시도 성공
    assert.equal(hubMemoPatches(calls), 3);
    const m = parseWeekMemo(labels[HUB_REPO][WEEKLY_MEMO_LABEL]);
    assert.equal(m?.pct, 63);
    assert.equal(Date.parse(m!.checkedAt), Date.parse(cAt), "본 적 있는 더 새 메모 시각을 지킴");
    opts.failMemoReads = false;
    await get("?fresh=1");
    await get("?fresh=1");
    assert.equal(hubMemoPatches(calls), 3, "성공 뒤 같은 값은 다시 쓰지 않음");
  }, { live }, { failMemoWrites: 100 });
});

test("2.104.6 GET: 3번 실패 뒤 실제 실시간 checkedAt 이 새로 오면 다시 쓰고 더 새 메모 시각을 지킴", async () => {
  const live = { pct: 63, resetsAt: inMs(2 * DAY) };
  await withRoute({ [HUB_REPO]: {} }, ENV_LIVE, async ({ get, calls, labels, opts }) => {
    const lv = await claudeLive(process.env);
    assert.ok(lv?.ok);
    labels[HUB_REPO][WEEKLY_MEMO_LABEL] = weekMemo({ pct: 10, resetsAt: live.resetsAt, checkedAt: inMs(-3600_000) });
    for (let i = 0; i < 3; i++) await get("?fresh=1");
    const cAt = memoAt(lv.checkedAt, 3);
    labels[HUB_REPO][WEEKLY_MEMO_LABEL] = weekMemo({ pct: 63, resetsAt: live.resetsAt, checkedAt: cAt });
    await get("?fresh=1");
    assert.equal(hubMemoPatches(calls), 3);
    opts.failMemoWrites = 0;
    await new Promise((r) => setTimeout(r, 5));
    resetLiveCacheForTest();
    const lv2 = await claudeLive(process.env);
    assert.ok(lv2?.ok && Date.parse(lv2.checkedAt) > Date.parse(lv.checkedAt));
    await get("?fresh=1");
    assert.equal(hubMemoPatches(calls), 4, "새 실시간 값은 다시 시작");
    assert.equal(Date.parse(parseWeekMemo(labels[HUB_REPO][WEEKLY_MEMO_LABEL])!.checkedAt), Date.parse(cAt));
  }, { live }, { failMemoWrites: 100 });
});

test("2.104.6 GET: 첫 쓰기 실패 뒤 엔진이 다른 더 새 값 C 로 바꾸면, 메모 조회가 실패해도 C 를 덮지 않음", async () => {
  const live = { pct: 60, resetsAt: inMs(2 * DAY) };
  await withRoute({}, ENV_LIVE, async ({ get, calls, labels, opts }) => {
    const lv = await claudeLive(process.env);
    assert.ok(lv?.ok);
    await get(); // 실패
    assert.equal(labels[HUB_REPO]?.[WEEKLY_MEMO_LABEL], undefined);
    const c = weekMemo({ pct: 80, resetsAt: live.resetsAt, checkedAt: memoAt(lv.checkedAt, 2) });
    (labels[HUB_REPO] ??= {})[WEEKLY_MEMO_LABEL] = c;
    await get("?fresh=1"); // skip=newer
    opts.failMemoReads = true;
    const before = hubMemoWrites(calls).length;
    await get("?fresh=1");
    await get("?fresh=1");
    assert.equal(hubMemoWrites(calls).length, before);
    assert.equal(labels[HUB_REPO][WEEKLY_MEMO_LABEL], c, "C 그대로");
  }, { live }, { failMemoWrites: 1 });
});

// 2.104.6 POST claude-cap: 엔진을 깨우기 전에 실시간 사용량 메모부터 맞춘다(진행 중인 최신 쓰기도 기다림).
const isCapWrite = (c: Call) => c.host === "api.github.com" && ((c.method === "PATCH" && c.path.endsWith(`/labels/${encodeURIComponent(WEEKLY_CAP_LABEL)}`))
  || (c.method === "POST" && c.path.endsWith("/labels") && JSON.parse(c.body ?? "{}").name === WEEKLY_CAP_LABEL));
const isDispatch = (c: Call) => c.method === "POST" && c.path.endsWith("/actions/workflows/orchestrator.yml/dispatches");
const flush = () => new Promise((r) => setTimeout(r, 25));
type CapJson = { ok: boolean; cap: number; stored: string; woke: string[]; memo: string };
function deferred() {
  let release!: () => void;
  const p = new Promise<void>((r) => { release = r; });
  return { p, release };
}

test("2.104.6 POST claude-cap (a) 메모 없음·실시간만 유효 → memo written, 허브 메모 쓰기가 dispatches·cap 저장보다 먼저", async () => {
  const live = { pct: 63, resetsAt: inMs(2 * DAY) };
  await withRoute({}, ENV_LIVE, async ({ post, calls, labels }) => {
    const lv = await claudeLive(process.env);
    assert.ok(lv?.ok);
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    const j = (await r.json()) as CapJson;
    assert.equal(j.memo, "written");
    assert.equal(labels[HUB_REPO][WEEKLY_MEMO_LABEL], weekMemo({ pct: 63, resetsAt: live.resetsAt, checkedAt: lv.checkedAt }));
    const memoIdx = calls.findIndex((c) => hubMemoWrites([c]).length === 1);
    const dispatchIdx = calls.findIndex(isDispatch);
    const capIdx = calls.findIndex(isCapWrite);
    assert.ok(memoIdx >= 0 && dispatchIdx >= 0 && capIdx >= 0);
    assert.ok(memoIdx < dispatchIdx, "메모 쓰기 → 엔진 깨우기");
    assert.ok(memoIdx < capIdx, "메모 쓰기 → cap 저장");
  }, { live });
});

test("2.104.6 POST claude-cap (b) 메모가 실시간보다 새로움 → memo skipped, 허브 메모 쓰기 0, 저장소 메모 그대로", async () => {
  const memo = weekMemo({ pct: 63, resetsAt: inMs(3 * DAY), checkedAt: inMs(60_000) });
  await withRoute({ [REPO]: { [WEEKLY_MEMO_LABEL]: memo } }, ENV_LIVE, async ({ post, calls, labels }) => {
    assert.ok((await claudeLive(process.env))?.ok);
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as CapJson).memo, "skipped");
    assert.equal(hubMemoWrites(calls).length, 0);
    assert.equal(labels[REPO][WEEKLY_MEMO_LABEL], memo);
  }, { live: { pct: 10, resetsAt: inMs(2 * DAY) } });
});

test("2.104.6 POST claude-cap (c) 실시간 resetsAt 이 지남 + 유효 메모 → memo skipped, 메모 쓰기 0", async () => {
  const memo = weekMemo({ pct: 63, resetsAt: inMs(3 * DAY), checkedAt: inMs(-60_000) });
  await withRoute({ [REPO]: { [WEEKLY_MEMO_LABEL]: memo } }, ENV_LIVE, async ({ post, calls }) => {
    assert.ok((await claudeLive(process.env))?.ok);
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as CapJson).memo, "skipped");
    assert.equal(hubMemoWrites(calls).length, 0);
  }, { live: { pct: 10, resetsAt: inMs(-3600_000) } });
});

test("2.104.6 POST claude-cap (d) 허브 메모 쓰기 실패 → 200·memo failed, cap 저장·dispatches 는 그대로 함", async () => {
  await withRoute({}, ENV_LIVE, async ({ post, calls, labels }) => {
    assert.ok((await claudeLive(process.env))?.ok);
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    const j = (await r.json()) as CapJson;
    assert.equal(j.memo, "failed");
    assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
    assert.ok(calls.some(isDispatch));
  }, { live: { pct: 63, resetsAt: inMs(2 * DAY) } }, { failMemoWrites: 100 });
});

test("2.104.6 POST claude-cap (e) GET 이 메모를 쓴 뒤 메모 읽기 실패 → memo already, 이 POST 는 허브 메모 PATCH·POST 0", async () => {
  await withRoute({}, ENV_LIVE, async ({ post, get, calls, labels, opts }) => {
    assert.ok((await claudeLive(process.env))?.ok);
    await get();
    assert.ok(labels[HUB_REPO][WEEKLY_MEMO_LABEL], "GET 이 메모를 씀");
    const before = hubMemoWrites(calls).length;
    assert.ok(before >= 1);
    opts.failMemoReads = true;
    const r = await post({ action: "claude-cap", value: 70 });
    assert.equal(r.status, 200);
    const j = (await r.json()) as CapJson;
    assert.equal(j.memo, "already");
    assert.equal(hubMemoWrites(calls).length, before, "이 POST 동안 메모 쓰기 0회");
    assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
    assert.ok(calls.some(isDispatch));
  }, { live: { pct: 63, resetsAt: inMs(2 * DAY) } });
});

for (const outcome of ["success", "fail"] as const) {
  test(`2.104.6 POST claude-cap (f) 진행 중인 더 새 값의 메모 쓰기(${outcome})가 끝나기 전에는 cap 저장·dispatches 0`, async () => {
    const live = { pct: 63, resetsAt: inMs(2 * DAY) };
    await withRoute({}, ENV_LIVE, async ({ post, calls, labels, opts }) => {
      const lv = await claudeLive(process.env); // 낡은 값 A (캐시)
      assert.ok(lv?.ok);
      const gate = deferred();
      opts.holdMemoWrites = gate.p;
      if (outcome === "fail") opts.failMemoWrites = 100;
      const b = { pct: 64, resetsAt: live.resetsAt, checkedAt: new Date(Date.parse(lv.checkedAt) + 1000).toISOString() };
      const bw = syncWeekMemo(b, (x) => writeWeekMemo(x, process.env));
      await flush();
      assert.ok(hubMemoWrites(calls).length >= 1, "B 의 쓰기가 진행 중");
      let settled = false;
      const p = post({ action: "claude-cap", value: 70 }).then((r) => { settled = true; return r; });
      await flush();
      await flush();
      assert.equal(settled, false);
      assert.equal(calls.filter(isCapWrite).length, 0, "cap 저장 0회");
      assert.equal(calls.filter(isDispatch).length, 0, "dispatches 0회");
      gate.release();
      assert.equal(await bw, outcome === "success" ? "written" : "failed");
      const r = await p;
      assert.equal(r.status, 200);
      const j = (await r.json()) as CapJson;
      assert.equal(j.memo, "skipped");
      assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
      assert.ok(calls.filter(isDispatch).length >= 1);
      if (outcome === "success") assert.equal(labels[HUB_REPO][WEEKLY_MEMO_LABEL], weekMemo(b), "낡은 A 가 B 를 덮지 않음");
    }, { live });
  });
}

test("2.104.6 POST claude-cap (h) 이 POST 의 쓰기를 기다리는 동안 더 새 값이 줄에 들어와도 그것까지 끝나야 cap 저장·dispatches", async () => {
  const old = weekMemo({ pct: 50, resetsAt: inMs(2 * DAY), checkedAt: inMs(-3_600_000) });
  await withRoute({ [HUB_REPO]: { [WEEKLY_MEMO_LABEL]: old } }, ENV_LIVE, async ({ post, calls, labels, opts }) => {
    const lv = await claudeLive(process.env);
    assert.ok(lv?.ok);
    const gate1 = deferred();
    const gate2 = deferred();
    opts.holdMemoWrites = gate1.p;
    const p = post({ action: "claude-cap", value: 70 });
    for (let i = 0; i < 20 && hubMemoWrites(calls).length < 1; i++) await flush();
    assert.equal(hubMemoWrites(calls).length, 1, "이 POST 의 값 A 쓰기가 진행 중");
    const b = { pct: 64, resetsAt: inMs(2 * DAY), checkedAt: new Date(Date.parse(lv.checkedAt) + 1000).toISOString() };
    opts.holdMemoWrites = gate2.p; // B 의 쓰기만 따로 붙잡는다(A 는 PATCH 한 번이라 이미 gate1 에서 기다리는 중)
    const bw = syncWeekMemo(b, (x) => writeWeekMemo(x, process.env)); // A 가 진행 중일 때 줄에 들어온 더 새 값
    let settled = false;
    void p.then(() => { settled = true; });
    gate1.release();
    for (let i = 0; i < 20 && hubMemoWrites(calls).length < 2; i++) await flush();
    assert.equal(hubMemoWrites(calls).length, 2, "B 쓰기 시작");
    await flush();
    assert.equal(settled, false);
    assert.equal(calls.filter(isCapWrite).length, 0, "B 가 끝나기 전 cap 저장 0회");
    assert.equal(calls.filter(isDispatch).length, 0, "dispatches 0회");
    gate2.release();
    assert.equal(await bw, "written");
    const r = await p;
    assert.equal(r.status, 200);
    const j = (await r.json()) as CapJson;
    assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
    assert.ok(calls.filter(isDispatch).length >= 1);
    const lastMemo = calls.lastIndexOf(hubMemoWrites(calls).at(-1)!);
    assert.ok(calls.findIndex(isCapWrite) > lastMemo, "cap 저장은 B 의 메모 쓰기가 모두 끝난 뒤");
    assert.ok(calls.findIndex(isDispatch) > lastMemo);
    assert.equal(labels[HUB_REPO][WEEKLY_MEMO_LABEL], weekMemo(b));
  }, { live: { pct: 63, resetsAt: inMs(2 * DAY) } });
});

for (const [name, env, liveOpt] of [["토큰 없음", ENV, {}], ["조회 실패", ENV_LIVE, { fail: true }]] as const) {
  for (const outcome of ["success", "fail"] as const) {
    test(`2.104.6 POST claude-cap (g) 실시간 값 없음(${name}) + 유효 메모 → 진행 중인 메모 쓰기(${outcome})가 끝나야 cap 저장·dispatches`, async () => {
      const memo = weekMemo({ pct: 63, resetsAt: inMs(3 * DAY), checkedAt: inMs(-60_000) });
      await withRoute({ [REPO]: { [WEEKLY_MEMO_LABEL]: memo } }, env, async ({ post, calls, labels, opts }) => {
        const gate = deferred();
        opts.holdMemoWrites = gate.p;
        if (outcome === "fail") opts.failMemoWrites = 100;
        const bw = syncWeekMemo({ pct: 70, resetsAt: inMs(3 * DAY), checkedAt: inMs(0) }, (x) => writeWeekMemo(x, process.env));
        await flush();
        assert.ok(hubMemoWrites(calls).length >= 1, "B 의 쓰기가 진행 중");
        let settled = false;
        const p = post({ action: "claude-cap", value: 70 }).then((r) => { settled = true; return r; });
        await flush();
        await flush();
        assert.equal(settled, false);
        assert.equal(calls.filter(isCapWrite).length, 0);
        assert.equal(calls.filter(isDispatch).length, 0);
        gate.release();
        assert.equal(await bw, outcome === "success" ? "written" : "failed");
        const r = await p;
        assert.equal(r.status, 200);
        const j = (await r.json()) as CapJson;
        assert.equal(j.memo, "skipped");
        assert.equal(labels[HUB_REPO][WEEKLY_CAP_LABEL], j.stored);
        assert.ok(calls.filter(isDispatch).length >= 1);
      }, liveOpt);
    });
  }
}
