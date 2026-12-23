import assert from "node:assert/strict";
import test from "node:test";
import { CODEX_CLIENT_ID, CODEX_VAR, accountIdFrom, codexLive, needsRefresh, parseWham, pollDeviceLogin, readCodexLive, resetCodexCacheForTest, seal, startDeviceLogin, unseal, type CodexAuth } from "./codexLive";
import { expireCodex, parseUsage, withCodexLive, type UsageView } from "./model";

const ENV = { ORCH_GITHUB_TOKEN: "fake-gh-token", CONTROL_ADMIN_TOKEN: "fake-admin-secret-for-test" };
const NOW = Date.parse("2026-12-05T03:00:00Z");
const REPO = "jonghee1998/ai-orchestrator";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: Record<string, unknown>) => `h.${b64(payload)}.s`;
const ACCOUNT = { "https://api.openai.com/auth": { chatgpt_account_id: "acct-test" } };
const access = (expSec: number, tag = "a") => jwt({ exp: expSec, tag, ...ACCOUNT });
const auth = (over: Partial<CodexAuth> = {}): CodexAuth => ({ v: 1, idToken: jwt(ACCOUNT), accessToken: access(NOW / 1000 + 86400), refreshToken: "rt-old", accountId: "acct-test", lastRefresh: new Date(NOW - 3600_000).toISOString(), ...over });

const WHAM = { plan_type: "plus", email: "someone@example.com", rate_limit: { allowed: true, limit_reached: false, primary_window: { used_percent: 23, limit_window_seconds: 18000, reset_at: NOW / 1000 + 3600 }, secondary_window: { used_percent: 61.25, limit_window_seconds: 604800, reset_at: NOW / 1000 + 86400 } } };

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
type Handler = (c: Call) => { status: number; json?: unknown } | undefined;
function fake(handler: Handler) {
  const calls: Call[] = [];
  let stored: string | null = null;
  const f = (async (url: string | URL, init?: RequestInit) => {
    const c: Call = { url: String(url), method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>) }, body: String(init?.body ?? "") };
    calls.push(c);
    const res = (status: number, j?: unknown) => new Response(j === undefined ? null : JSON.stringify(j), { status });
    const v = `https://api.github.com/repos/${REPO}/actions/variables/${CODEX_VAR}`;
    if (c.url === v && c.method === "GET") return stored === null ? res(404, { message: "Not Found" }) : res(200, { name: CODEX_VAR, value: stored });
    if (c.url === v && c.method === "PATCH") { if (stored === null) return res(404, {}); stored = JSON.parse(c.body).value; return res(204); }
    if (c.url === `https://api.github.com/repos/${REPO}/actions/variables` && c.method === "POST") { stored = JSON.parse(c.body).value; return res(201, {}); }
    const r = handler(c);
    return r ? res(r.status, r.json) : res(500, {});
  }) as typeof fetch;
  return { f, calls, get stored() { return stored; }, set stored(v: string | null) { stored = v; } };
}

test("seal/unseal round trip; wrong key or tampered value → null; key from CONTROL_ADMIN_TOKEN only", () => {
  const a = auth();
  const s = seal(a, ENV);
  assert.ok(s.startsWith("v1.") && !s.includes("rt-old"));
  assert.deepEqual(unseal(s, ENV), a);
  assert.equal(unseal(s, { ...ENV, CONTROL_ADMIN_TOKEN: "other" }), null);
  assert.equal(unseal(s.slice(0, -4) + "AAAA", ENV), null);
  assert.equal(unseal(s, {}), null);
  assert.equal(unseal(null, ENV), null);
});

test("token helpers: account id claim, refresh when expiring or older than 8 days", () => {
  assert.equal(accountIdFrom("bad", jwt(ACCOUNT)), "acct-test");
  assert.equal(accountIdFrom(jwt({})), null);
  assert.equal(needsRefresh(auth(), NOW), false);
  assert.equal(needsRefresh(auth({ accessToken: access(NOW / 1000 + 60) }), NOW), true);
  assert.equal(needsRefresh(auth({ lastRefresh: new Date(NOW - 9 * 86400_000).toISOString() }), NOW), true);
});

test("parseWham keeps numbers only (primary = 5h, secondary = weekly)", () => {
  const w = parseWham(WHAM);
  assert.deepEqual(w, { fiveHour: { pct: 23, resetsAt: new Date(NOW + 3600_000).toISOString() }, weekly: { pct: 61.3, resetsAt: new Date(NOW + 86400_000).toISOString() }, allowed: true });
  assert.ok(!JSON.stringify(w).includes("example.com"));
  assert.equal(parseWham({ rate_limit: { primary_window: { used_percent: -3 } } }), null);
  assert.equal(parseWham({}), null);
});

test("no stored login → needsLogin, no OpenAI call; missing key or GitHub token → not configured", async () => {
  const x = fake(() => undefined);
  assert.deepEqual(await readCodexLive(ENV, NOW, x.f), { ok: false, error: "실시간 로그인 전", needsLogin: true });
  assert.ok(x.calls.every((c) => c.url.startsWith("https://api.github.com/")));
  assert.equal(await codexLive({ CONTROL_ADMIN_TOKEN: "x" }, false, NOW, x.f), null);
  assert.equal(await codexLive({ ORCH_GITHUB_TOKEN: "x" }, false, NOW, x.f), null);
});

test("fresh login → wham/usage with bearer, account id and codex-cli agent", async () => {
  const x = fake((c) => (c.url === "https://chatgpt.com/backend-api/wham/usage" ? { status: 200, json: WHAM } : undefined));
  x.stored = seal(auth(), ENV);
  const r = await readCodexLive(ENV, NOW, x.f);
  assert.equal(r.ok && r.fiveHour?.pct, 23);
  const w = x.calls.find((c) => c.url.includes("wham"))!;
  assert.match(w.headers.authorization, /^Bearer h\./);
  assert.equal(w.headers["chatgpt-account-id"], "acct-test");
  assert.equal(w.headers["user-agent"], "codex-cli");
  assert.ok(!JSON.stringify(r).includes("rt-old") && !JSON.stringify(r).includes("h."));
});

test("expiring token → refresh (JSON, client id) → stores rotated token before reading usage", async () => {
  const newAccess = access(NOW / 1000 + 10 * 86400, "new");
  const x = fake((c) => {
    if (c.url === "https://auth.openai.com/oauth/token") return { status: 200, json: { access_token: newAccess, refresh_token: "rt-new", id_token: jwt(ACCOUNT) } };
    if (c.url.includes("wham")) return { status: 200, json: WHAM };
  });
  x.stored = seal(auth({ accessToken: access(NOW / 1000 + 10) }), ENV);
  const r = await readCodexLive(ENV, NOW, x.f);
  assert.equal(r.ok, true);
  const ref = JSON.parse(x.calls.find((c) => c.url.endsWith("/oauth/token"))!.body);
  assert.deepEqual(ref, { client_id: CODEX_CLIENT_ID, grant_type: "refresh_token", refresh_token: "rt-old" });
  const saved = unseal(x.stored, ENV)!;
  assert.equal(saved.refreshToken, "rt-new");
  assert.equal(saved.accessToken, newAccess);
  assert.equal(saved.lastRefresh, new Date(NOW).toISOString());
  assert.equal(x.calls.find((c) => c.url.includes("wham"))!.headers.authorization, `Bearer ${newAccess}`);
});

test("wham 401 → one refresh and retry; refresh refused → login needed", async () => {
  let n = 0;
  const x = fake((c) => {
    if (c.url.endsWith("/oauth/token")) return { status: 200, json: { access_token: access(NOW / 1000 + 86400, "r"), refresh_token: "rt-2" } };
    if (c.url.includes("wham")) return n++ === 0 ? { status: 401, json: {} } : { status: 200, json: WHAM };
  });
  x.stored = seal(auth(), ENV);
  assert.equal((await readCodexLive(ENV, NOW, x.f)).ok, true);
  assert.equal(x.calls.filter((c) => c.url.includes("wham")).length, 2);

  const y = fake((c) => (c.url.endsWith("/oauth/token") ? { status: 401, json: { error: "invalid_grant" } } : c.url.includes("wham") ? { status: 401, json: {} } : undefined));
  y.stored = seal(auth(), ENV);
  assert.deepEqual(await readCodexLive(ENV, NOW, y.f), { ok: false, error: "로그인 만료", needsLogin: true });
  const z = fake((c) => (c.url.includes("wham") ? { status: 403, json: {} } : undefined));
  z.stored = seal(auth(), ENV);
  assert.deepEqual(await readCodexLive(ENV, NOW, z.f), { ok: false, error: "조회 실패(403)", needsLogin: false });
});

test("device login: start returns code + verify URL; pending on 403; approval exchanges code and stores login", async () => {
  const s = await startDeviceLogin(fake((c) => (c.url.endsWith("/deviceauth/usercode") ? { status: 200, json: { device_auth_id: "dev_1", user_code: "ABCD-1234", interval: "5" } } : undefined)).f);
  assert.deepEqual(s, { ok: true, deviceAuthId: "dev_1", userCode: "ABCD-1234", url: "https://auth.openai.com/codex/device", interval: 5 });

  const pending = fake((c) => (c.url.endsWith("/deviceauth/token") ? { status: 403, json: {} } : undefined));
  assert.deepEqual(await pollDeviceLogin("dev_1", "ABCD-1234", ENV, NOW, pending.f), { ok: true, status: "pending" });
  assert.equal(pending.stored, null);

  const ok = fake((c) => {
    if (c.url.endsWith("/deviceauth/token")) return { status: 200, json: { authorization_code: "ac", code_verifier: "cv", code_challenge: "cc" } };
    if (c.url.endsWith("/oauth/token")) return { status: 200, json: { id_token: jwt(ACCOUNT), access_token: access(NOW / 1000 + 86400), refresh_token: "rt-first" } };
  });
  assert.deepEqual(await pollDeviceLogin("dev_1", "ABCD-1234", ENV, NOW, ok.f), { ok: true, status: "done" });
  const ex = ok.calls.find((c) => c.url.endsWith("/oauth/token"))!;
  assert.equal(ex.headers["content-type"], "application/x-www-form-urlencoded");
  const form = new URLSearchParams(ex.body);
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("redirect_uri"), "https://auth.openai.com/deviceauth/callback");
  assert.equal(form.get("code_verifier"), "cv");
  assert.equal(form.get("client_id"), CODEX_CLIENT_ID);
  assert.equal(unseal(ok.stored, ENV)?.refreshToken, "rt-first");
  assert.equal(unseal(ok.stored, ENV)?.accountId, "acct-test");
});

test("cache: 60 s for GET polling, force reads again", async () => {
  resetCodexCacheForTest();
  const x = fake((c) => (c.url.includes("wham") ? { status: 200, json: WHAM } : undefined));
  x.stored = seal(auth(), ENV);
  await codexLive(ENV, false, NOW, x.f);
  const n = x.calls.length;
  await codexLive(ENV, false, NOW + 30_000, x.f);
  assert.equal(x.calls.length, n);
  await codexLive(ENV, true, NOW + 31_000, x.f);
  assert.ok(x.calls.length > n);
  resetCodexCacheForTest();
});

test("overlapping reads share one refresh; a refresh lost to another instance uses the newer stored copy", async () => {
  resetCodexCacheForTest();
  let refreshes = 0;
  const x = fake((c) => {
    if (c.url.endsWith("/oauth/token")) { refreshes++; return { status: 200, json: { access_token: access(NOW / 1000 + 86400, "n"), refresh_token: "rt-n" } }; }
    if (c.url.includes("wham")) return { status: 200, json: WHAM };
  });
  x.stored = seal(auth({ accessToken: access(NOW / 1000 + 1) }), ENV);
  const [r1, r2] = await Promise.all([codexLive(ENV, false, NOW, x.f), codexLive(ENV, true, NOW, x.f)]);
  assert.equal(r1?.ok && r2?.ok, true);
  assert.equal(refreshes, 1);
  resetCodexCacheForTest();

  // Instance B rotated rt-old → rt-b and saved it; our refresh with rt-old is refused.
  const y = fake((c) => {
    if (c.url.endsWith("/oauth/token")) { y.stored = seal(auth({ refreshToken: "rt-b", lastRefresh: new Date(NOW).toISOString() }), ENV); return { status: 401, json: {} }; }
    if (c.url.includes("wham")) return { status: 200, json: WHAM };
  });
  y.stored = seal(auth({ accessToken: access(NOW / 1000 + 1) }), ENV);
  assert.equal((await readCodexLive(ENV, NOW, y.f)).ok, true);
  resetCodexCacheForTest();
});

test("rotated login that failed to save is kept and saved on the next read", async () => {
  resetCodexCacheForTest();
  let failWrite = true;
  const x = fake((c) => {
    if (c.url.endsWith("/oauth/token")) return { status: 200, json: { access_token: access(NOW / 1000 + 86400, "n"), refresh_token: "rt-n" } };
    if (c.url.includes("wham")) return { status: 200, json: WHAM };
  });
  const base = x.f;
  const f = (async (url: string | URL, init?: RequestInit) => (failWrite && init?.method === "PATCH" ? new Response("{}", { status: 500 }) : base(url, init))) as typeof fetch;
  x.stored = seal(auth({ accessToken: access(NOW / 1000 + 1) }), ENV);
  assert.equal((await readCodexLive(ENV, NOW, f)).ok, true);
  assert.equal(unseal(x.stored, ENV)?.refreshToken, "rt-old");               // GitHub write failed
  failWrite = false;
  assert.equal((await readCodexLive(ENV, NOW + 1000, f)).ok, true);
  assert.equal(unseal(x.stored, ENV)?.refreshToken, "rt-n");                 // re-saved, old token not reused
  assert.equal(x.calls.filter((c) => c.url.endsWith("/oauth/token")).length, 1);
  resetCodexCacheForTest();
});

const snap: UsageView = {
  updatedAt: "2026-12-05T02:17:00Z", claude: null, claudeCheckedAt: null, claudeError: null,
  codex: { fiveHour: { pct: 5, resetsAt: null }, weekly: { pct: 9, resetsAt: null }, checkedAt: "2026-12-05T00:00:00Z", error: "조회 실패", needsLogin: true, limited: false, limitedUntil: null, limitWhy: null, lastReviewAt: null },
};
test("withCodexLive: newer live replaces Codex numbers, keeps the engine login warning; failure keeps snapshot", () => {
  const live = { ok: true as const, fiveHour: { pct: 100, resetsAt: null }, weekly: { pct: 40, resetsAt: null }, allowed: true, checkedAt: "2026-12-05T03:00:00.000Z" };
  const a = withCodexLive(snap, live);
  assert.equal(a.codexLive, true);
  assert.equal(a.usage?.codex.fiveHour?.pct, 100);
  assert.equal(a.usage?.codex.needsLogin, true); // engine (Actions) login is separate
  assert.equal(a.usage?.codex.error, null);
  assert.equal(a.usage?.codex.limited, true);
  assert.deepEqual(withCodexLive(snap, { ok: false, error: "x", needsLogin: true }), { usage: snap, codexLive: false });
  assert.equal(withCodexLive({ ...snap, codex: { ...snap.codex, checkedAt: "2026-12-05T04:00:00Z" } }, live).codexLive, false);
});

// 2.98.1 재발 방지: 한도가 풀렸는데 상황판에 "한도 소진 · Opus 대체 검수"가 남던 문제(12-13, Codex 7%/52%).
test("2.98.1 withCodexLive/parseUsage: 풀리는 시각이 지난 '걸림'은 버린다, 아직이면 유지, 실시간이 다 썼다고 하면 걸림", () => {
  const now = Date.parse("2026-12-13T00:45:30Z");
  const live = { ok: true as const, fiveHour: { pct: 7, resetsAt: null }, weekly: { pct: 52, resetsAt: null }, allowed: true, checkedAt: "2026-12-13T00:45:17.000Z" };
  const stale = { ...snap, codex: { ...snap.codex, needsLogin: false, limited: true, limitedUntil: "2026-12-12T19:09:05Z", limitWhy: "limit" as const } };
  assert.equal(withCodexLive(stale, live, now).usage?.codex.limited, false, "한도 풀린 뒤 실시간 7%/52% → 정상");
  const still = { ...stale, codex: { ...stale.codex, limitedUntil: "2026-12-13T03:00:00Z" } };
  assert.equal(withCodexLive(still, live, now).usage?.codex.limited, true, "메모가 아직이면 걸림(엔진도 Opus로 감)");
  const full = { ...live, weekly: { pct: 100, resetsAt: null } };
  assert.deepEqual([withCodexLive(stale, full, now).usage?.codex.limited, withCodexLive(stale, full, now).usage?.codex.limitWhy], [true, "limit"]);
  const oldFull = { ...live, weekly: { pct: 100, resetsAt: "2026-12-12T20:00:00Z" } };
  assert.equal(withCodexLive(stale, oldFull, now).usage?.codex.limited, false, "리셋이 이미 지난 100%는 엔진처럼 버림");
  const body = (codex: object) => `<!-- orch-usage:v1 ${JSON.stringify({ v: 1, updatedAt: "2026-12-13T00:00:00Z", codex })} -->`;
  assert.equal(parseUsage(body({ limited: true, limitedUntil: "2026-12-12T19:09:05Z" }), now)?.codex.limited, false, "묵은 스냅샷도 시각 지나면 정상");
  assert.equal(parseUsage(body({ limited: true, limitedUntil: "2026-12-13T03:00:00Z", limitWhy: "login" }), now)?.codex.limitWhy, "login");
  assert.equal(parseUsage(body({ limited: true }), now)?.codex.limited, true, "예전 스냅샷(시각 없음)은 적힌 그대로");
});

test("2.98.1 withCodexLive: 풀리는 시각을 다시 계산 — 지난 스냅샷 시각 버림, 더 늦은 실시간 창, 시각 모르면 null (#629 검수 지적)", () => {
  const now = Date.parse("2026-12-13T02:00:00Z");
  const live = { ok: true as const, fiveHour: { pct: 7, resetsAt: "2026-12-13T05:00:00Z" }, weekly: { pct: 100, resetsAt: "2026-12-18T00:00:00Z" }, allowed: false, checkedAt: "2026-12-13T01:59:00.000Z" };
  const lim = (until: string | null) => ({ ...snap, codex: { ...snap.codex, needsLogin: false, limited: true, limitedUntil: until, limitWhy: "limit" as const } });
  const at = (u: ReturnType<typeof withCodexLive>) => u.usage?.codex.limitedUntil ?? null;
  assert.equal(at(withCodexLive(lim("2026-12-13T01:00:00Z"), live, now)), "2026-12-18T00:00:00.000Z", "지난 01:00 대신 주간 리셋");
  assert.equal(at(withCodexLive(lim("2026-12-13T03:00:00Z"), live, now)), "2026-12-18T00:00:00.000Z", "더 늦게 풀리는 실시간 창");
  assert.equal(at(withCodexLive(lim("2026-12-19T00:00:00Z"), live, now)), "2026-12-19T00:00:00.000Z", "스냅샷이 더 늦으면 스냅샷");
  assert.equal(at(withCodexLive(lim("2026-12-13T01:00:00Z"), { ...live, weekly: { pct: 100, resetsAt: null }, allowed: true }, now)), null, "다 썼는데 시각 모름");
  assert.equal(at(withCodexLive(lim("2026-12-13T01:00:00Z"), { ...live, weekly: { pct: 40, resetsAt: null }, allowed: true }, now)), null, "정상이면 null");
});

test("2.98.1 withCodexLive/parseUsage: 다 쓴 창 하나라도 리셋 시각을 모르면 풀리는 시각도 모름 — 이른 창 시각으로 '정상'이 되지 않음 (#629 검수 지적)", () => {
  const now = Date.parse("2026-12-13T02:00:00Z");
  const live = { ok: true as const, fiveHour: { pct: 100, resetsAt: "2026-12-13T03:00:00Z" }, weekly: { pct: 100, resetsAt: null }, allowed: false, checkedAt: "2026-12-13T01:59:00.000Z" };
  const r = withCodexLive(null, live, now);
  assert.equal(r.usage?.codex.limited, true);
  assert.equal(r.usage?.codex.limitedUntil, null, "03:00이 아니라 모름");
  // 스냅샷이 시각 모름(null)으로 걸림이면, 실시간 창 시각이 있어도 모름 유지
  const unknownSnap = { ...snap, codex: { ...snap.codex, needsLogin: false, limited: true, limitedUntil: null, limitWhy: "limit" as const } };
  const r2 = withCodexLive(unknownSnap, { ...live, weekly: { pct: 40, resetsAt: "2026-12-18T00:00:00Z" } }, now);
  assert.equal(r2.usage?.codex.limited, true);
  assert.equal(r2.usage?.codex.limitedUntil, null);
});

// ---------------------------------------------------------------- 초기화 시각이 지난 Codex 사용량은 '확인 불가'
const EXP_NOW = Date.parse("2026-12-20T00:00:00Z");
const EXP_NOTE = "지난 기록은 초기화 시각이 지나 표시하지 않음";
const PAST = "2026-12-19T23:00:00Z";
const FUTURE = "2026-12-20T02:00:00Z";
const expSnap = (over: Partial<UsageView["codex"]> = {}): UsageView => ({ ...snap, codex: { ...snap.codex, fiveHour: { pct: 37, resetsAt: FUTURE }, weekly: { pct: 100, resetsAt: PAST }, error: null, needsLogin: false, checkedAt: "2026-12-19T22:00:00Z", ...over } });

test("withCodexLive: 실시간 null·실패·기록이 더 새로움 — 초기화 지난 창은 확인 불가", () => {
  const live = { ok: true as const, fiveHour: { pct: 1, resetsAt: FUTURE }, weekly: { pct: 2, resetsAt: FUTURE }, allowed: true, checkedAt: "2026-12-19T21:00:00Z" };
  const cases: [string, ReturnType<typeof withCodexLive>][] = [
    ["실시간 null", withCodexLive(expSnap(), null, EXP_NOW)],
    ["실시간 실패", withCodexLive(expSnap(), { ok: false, error: "x", needsLogin: false }, EXP_NOW)],
    ["기록이 더 새로움", withCodexLive(expSnap(), live, EXP_NOW)],
  ];
  for (const [name, r] of cases) {
    assert.equal(r.codexLive, false, name);
    assert.deepEqual(r.usage?.codex.weekly, { pct: null, resetsAt: null }, name);
    assert.deepEqual(r.usage?.codex.fiveHour, { pct: 37, resetsAt: FUTURE }, name);
    assert.equal(r.usage?.codex.error, EXP_NOTE, name);
  }
});

test("withCodexLive: 실시간 성공 — 지난 100%는 확인 불가·한도 아님, 남은 100%는 한도", () => {
  const mk = (resetsAt: string) => ({ ok: true as const, fiveHour: { pct: 10, resetsAt: FUTURE }, weekly: { pct: 100, resetsAt }, allowed: true, checkedAt: "2026-12-19T23:30:00Z" });
  const past = withCodexLive(expSnap(), mk(PAST), EXP_NOW);
  assert.equal(past.codexLive, true);
  assert.equal(past.usage?.codex.weekly?.pct, null);
  assert.equal(past.usage?.codex.limited, false);
  const future = withCodexLive(expSnap(), mk(FUTURE), EXP_NOW);
  assert.equal(future.usage?.codex.weekly?.pct, 100);
  assert.equal(future.usage?.codex.limited, true);
  assert.equal(future.usage?.codex.limitedUntil, new Date(FUTURE).toISOString());
});

test("expireCodex: 경계·null·모름·같은 객체", () => {
  const at = (resetsAt: string | null) => expSnap({ weekly: { pct: 100, resetsAt } });
  // 같은 시각이면 지움, 1ms 뒤면 남김
  assert.deepEqual(expireCodex(at(new Date(EXP_NOW).toISOString()), EXP_NOW)?.codex.weekly, { pct: null, resetsAt: null });
  const later = at(new Date(EXP_NOW + 1).toISOString());
  assert.equal(expireCodex(later, EXP_NOW), later);
  // 시각 모름: null · 읽을 수 없는 글자 → 그대로(같은 객체)
  const nul = at(null), junk = at("언젠가");
  assert.equal(expireCodex(nul, EXP_NOW), nul);
  assert.equal(expireCodex(junk, EXP_NOW), junk);
  assert.deepEqual(expireCodex(junk, EXP_NOW)?.codex.weekly, { pct: 100, resetsAt: "언젠가" });
  // 창이 없음
  const none = expSnap({ fiveHour: null, weekly: null });
  assert.equal(expireCodex(none, EXP_NOW), none);
  // null
  assert.equal(expireCodex(null, EXP_NOW), null);
  // 이미 있는 오류 글은 그대로, 지난 창은 지움
  const failed = expireCodex(expSnap({ error: "조회 실패" }), EXP_NOW);
  assert.equal(failed?.codex.error, "조회 실패");
  assert.deepEqual(failed?.codex.weekly, { pct: null, resetsAt: null });
  // 다섯 시간 창도 지움, 그 밖의 값은 건드리지 않음
  const base = expSnap({ fiveHour: { pct: 37, resetsAt: PAST }, limited: true, limitedUntil: FUTURE, limitWhy: "limit", needsLogin: true, lastReviewAt: PAST });
  const r = expireCodex(base, EXP_NOW)!;
  assert.deepEqual(r.codex.fiveHour, { pct: null, resetsAt: null });
  assert.deepEqual([r.codex.limited, r.codex.limitedUntil, r.codex.limitWhy, r.codex.needsLogin, r.codex.checkedAt, r.codex.lastReviewAt], [true, FUTURE, "limit", true, base.codex.checkedAt, PAST]);
  assert.equal(r.claude, base.claude);
  assert.equal(r.updatedAt, base.updatedAt);
});

// ---------------------------------------------------------------- login 뒤 이전 결과 재사용 금지 · force 는 새로 읽음

const VAR_URL = `https://api.github.com/repos/${REPO}/actions/variables/${CODEX_VAR}`;
const loginOk = (c: Call) => {
  if (c.url.endsWith("/deviceauth/token")) return { status: 200, json: { authorization_code: "ac", code_verifier: "cv" } };
  if (c.url.endsWith("/oauth/token")) return { status: 200, json: { id_token: jwt(ACCOUNT), access_token: access(NOW / 1000 + 86400), refresh_token: "rt-login" } };
  if (c.url.includes("wham")) return { status: 200, json: WHAM };
};
function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => { open = r; });
  return { p, open };
}

test("ⓐ needsLogin cached → device login done → both normal and force calls read the new login (ok)", async () => {
  resetCodexCacheForTest();
  const x = fake(loginOk);
  assert.equal((await codexLive(ENV, false, NOW, x.f))?.ok, false, "never logged in → needsLogin cached");
  assert.deepEqual(await pollDeviceLogin("dev_1", "ABCD-1234", ENV, NOW, x.f), { ok: true, status: "done" });
  const normal = await codexLive(ENV, false, NOW + 1000, x.f);
  assert.equal(normal?.ok, true);
  const forced = await codexLive(ENV, true, NOW + 2000, x.f);
  assert.equal(forced?.ok, true);
  assert.equal(x.calls.filter((c) => c.url.includes("wham")).length, 2, "force read again");
  resetCodexCacheForTest();
});

test("ⓑ a read started before the login is not reused by force and does not overwrite the cache", async () => {
  resetCodexCacheForTest();
  const x = fake(loginOk);
  const g = gate();
  let hold = true;
  const f = (async (url: string | URL, init?: RequestInit) => {
    if (hold && String(url) === VAR_URL && (init?.method ?? "GET") === "GET") {
      hold = false;
      await g.p;
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }); // value before the login: none
    }
    return x.f(url, init);
  }) as typeof fetch;
  const before = codexLive(ENV, false, NOW, f);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await pollDeviceLogin("dev_1", "ABCD-1234", ENV, NOW, f), { ok: true, status: "done" });
  const forced = codexLive(ENV, true, NOW + 1000, f);
  g.open();
  const old = await before;
  assert.equal(old?.ok, false);
  assert.equal(old && !old.ok && old.needsLogin, true);
  const fresh = await forced;
  assert.equal(fresh?.ok, true, "force did not return the pre-login read");
  const wham = x.calls.filter((c) => c.url.includes("wham")).length;
  const later = await codexLive(ENV, false, NOW + 2000, f);
  assert.equal(later?.ok, true, "old read did not overwrite the cache");
  assert.equal(x.calls.filter((c) => c.url.includes("wham")).length, wham, "served from the force read's cache");
  resetCodexCacheForTest();
});

test("ⓒ another instance logged in (variable changed only): normal call keeps the cache, force reads ok", async () => {
  resetCodexCacheForTest();
  const x = fake((c) => (c.url.includes("wham") ? { status: 200, json: WHAM } : undefined));
  assert.equal((await codexLive(ENV, false, NOW, x.f))?.ok, false);
  x.stored = seal(auth({ refreshToken: "rt-other-instance" }), ENV);
  assert.equal((await codexLive(ENV, false, NOW + 1000, x.f))?.ok, false, "cached value within 60 s");
  assert.equal((await codexLive(ENV, true, NOW + 2000, x.f))?.ok, true);
  resetCodexCacheForTest();
});

test("ⓓ concurrent force ×2 + normal ×1 with a refresh due → one token refresh, at most one read at a time", async () => {
  resetCodexCacheForTest();
  let refreshes = 0, active = 0, peak = 0;
  const x = fake((c) => {
    if (c.url.endsWith("/oauth/token")) { refreshes++; return { status: 200, json: { access_token: access(NOW / 1000 + 86400, "n"), refresh_token: "rt-n" } }; }
    if (c.url.includes("wham")) return { status: 200, json: WHAM };
  });
  const f = (async (url: string | URL, init?: RequestInit) => {
    const s = String(url);
    if (s === VAR_URL && (init?.method ?? "GET") === "GET") { active++; peak = Math.max(peak, active); }
    await new Promise((r) => setTimeout(r, 2));
    const r = await x.f(url, init);
    if (s.includes("wham")) active--;
    return r;
  }) as typeof fetch;
  x.stored = seal(auth({ accessToken: access(NOW / 1000 + 1) }), ENV);
  const rs = await Promise.all([codexLive(ENV, true, NOW, f), codexLive(ENV, true, NOW, f), codexLive(ENV, false, NOW, f)]);
  assert.ok(rs.every((r) => r?.ok === true));
  assert.equal(refreshes, 1);
  assert.equal(peak, 1);
  resetCodexCacheForTest();
});
