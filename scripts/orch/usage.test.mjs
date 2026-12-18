import test from "node:test";
import assert from "node:assert/strict";
import { claudeFromStream, codexFromComments, codexStatus, readUsage, usageBody } from "./usage.mjs";
import { CODEX_BOT } from "./core.mjs";
import * as C from "./core.mjs";

const EVENT = '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1795219200,"rateLimitType":"five_hour","unifiedWindows":{"five_hour":{"utilization":0.11,"resetsAt":1795219200,"status":"allowed"},"seven_day":{"utilization":0.21,"resetsAt":1795705200,"status":"allowed"}}}}';

test("claudeFromStream: last rate_limit_event, fraction → percent, epoch → ISO", () => {
  const text = ['{"type":"system","subtype":"init"}', "not json", EVENT, '{"type":"result"}'].join("\n");
  const c = claudeFromStream(text);
  assert.equal(c.status, "allowed");
  assert.deepEqual(c.fiveHour, { pct: 11, resetsAt: "2026-11-21T00:00:00.000Z", status: "allowed" });
  assert.equal(c.sevenDay.pct, 21);
  assert.equal(claudeFromStream(""), null);
  assert.equal(claudeFromStream('{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}').fiveHour, null, "old CLI without windows");
});

test("codexFromComments: trusted bot only; only the last limit/review times (no 'limited' guess)", () => {
  const bot = { login: CODEX_BOT.login, id: CODEX_BOT.id };
  const now = Date.parse("2026-11-21T00:00:00Z");
  const c = (user, body, at) => ({ user, body, created_at: at, updated_at: at });
  const limit = c(bot, "You have reached your Codex usage limits for code reviews.", "2026-11-20T17:00:00Z");
  const done = (at) => c(bot, '<!-- codex-review-state:v1 {"code_review":{"status":"completed"}} -->', at);
  const fake = c({ login: CODEX_BOT.login, id: 1 }, "usage limits", "2026-11-20T23:00:00Z");
  assert.deepEqual(codexFromComments([done("2026-11-20T10:00:00Z"), limit, fake], now),
    { lastLimitAt: "2026-11-20T17:00:00Z", lastReviewAt: "2026-11-20T10:00:00Z" });
});

// 2.98.1 재발 방지: 12-13 상황판이 Codex 5시간 7%·주간 52%인데 "한도 소진 · Opus 대체 검수"를 띄웠다.
// 원인: 표시는 Codex 앱의 한도 댓글을 24시간 믿었고(04:06 댓글 → 09:36 리뷰까지), 엔진은 라벨 메모·리셋 시각으로 이미 Codex로 돌아와 있었다.
test("2.98.1 codexStatus: 한도 판단은 엔진과 같다 — 메모(라벨) 또는 실제 남은 양, 앱의 한도 댓글은 근거 아님", () => {
  const now = Date.parse("2026-12-13T00:45:00Z");
  const label = (until, why = "limit") => ({ name: C.CODEX_LIMIT_LABEL, description: C.codexLimitDesc(until, why) });
  const q = (fh, wk, fhReset = "2026-12-13T05:24:24Z", wkReset = "2026-12-19T04:03:15Z") =>
    ({ allowed: true, fiveHour: { pct: fh, resetsAt: fhReset }, weekly: { pct: wk, resetsAt: wkReset } });
  // 12-13 그대로: 메모는 12-12 19:09에 지남, 사용률 7%/52% → 정상
  assert.deepEqual(codexStatus({ memoLabel: label("2026-12-12T19:09:05Z"), quota: q(7, 52), nowMs: now }), { limited: false, limitedUntil: null, limitWhy: null });
  // 메모가 아직 안 지남 → 걸림 + 풀리는 시각
  assert.deepEqual(codexStatus({ memoLabel: label("2026-12-13T03:00:00Z"), quota: q(7, 52), nowMs: now }),
    { limited: true, limitedUntil: "2026-12-13T03:00:00.000Z", limitWhy: "limit" });
  // 로그인 없음 메모 → 걸림이지만 이유는 login
  assert.equal(codexStatus({ memoLabel: label("2026-12-13T01:00:00Z", "login"), nowMs: now }).limitWhy, "login");
  // 메모 없이 실제로 다 씀(주간 100%, 리셋 아직) → 걸림, 풀리는 시각 = 그 리셋
  assert.deepEqual(codexStatus({ quota: q(7, 100), nowMs: now }), { limited: true, limitedUntil: "2026-12-19T04:03:15.000Z", limitWhy: "limit" });
  // 이번 조회 실패로 남은 예전 값이 100%여도 그 리셋이 지났으면 정상(한도가 풀린 뒤 Codex로 돌아옴)
  assert.equal(codexStatus({ quota: q(100, 52, "2026-12-12T20:00:00Z"), nowMs: now }).limited, false);
  // 아무 근거 없음 → 정상
  assert.equal(codexStatus({ nowMs: now }).limited, false);
  // PR #629 검수 지적: 다 썼는데 리셋 시각을 모르면(normalizeLimits가 null로 둠) 걸림 + 시각 없음
  assert.deepEqual(codexStatus({ quota: { allowed: false, fiveHour: { pct: 100, resetsAt: null }, weekly: null }, nowMs: now }),
    { limited: true, limitedUntil: null, limitWhy: "limit" });
  assert.deepEqual(codexStatus({ quota: { allowed: null, fiveHour: { pct: 100, resetsAt: null }, weekly: { pct: 40, resetsAt: null } }, nowMs: now }),
    { limited: true, limitedUntil: null, limitWhy: "limit" });
  assert.equal(C.quotaExhausted({ allowed: true, fiveHour: { pct: 99, resetsAt: null } }, now), false);
});

test("2.98.1 codexStatus: 다 쓴 창 하나라도 리셋 시각을 모르면 풀리는 시각 null, 걸림은 유지 (#629 검수 지적)", () => {
  const now = Date.parse("2026-12-13T02:00:00Z");
  const quota = { allowed: false, fiveHour: { pct: 100, resetsAt: "2026-12-13T03:00:00Z" }, weekly: { pct: 100, resetsAt: null } };
  assert.deepEqual(codexStatus({ quota, nowMs: now }), { limited: true, limitedUntil: null, limitWhy: "limit" });
  // 03:00이 지나도 주간이 아직 다 쓴 상태면 여전히 걸림
  assert.equal(codexStatus({ quota, nowMs: Date.parse("2026-12-13T04:00:00Z") }).limited, true);
  assert.equal(C.fullWithoutReset(quota), true);
  assert.equal(C.fullWithoutReset({ fiveHour: { pct: 100, resetsAt: "2026-12-13T03:00:00Z" }, weekly: { pct: 50, resetsAt: null } }), false, "다 안 쓴 창의 시각 없음은 상관없음");
});

test("2.98.1 표시와 실제 검수 길이 같은 답: codexStatus.limited ⇔ 엔진 reviewRoute가 Claude(Opus)로 감", () => {
  const sw = { codex: true, opus: true };
  const label = (until) => ({ name: C.CODEX_LIMIT_LABEL, description: C.codexLimitDesc(until) });
  const until = "2026-12-13T03:00:00.000Z";
  for (const nowMs of [Date.parse("2026-12-13T02:00:00Z"), Date.parse("2026-12-13T03:00:01Z")]) {
    const memoLabel = label(until);
    const stL = C.withRepoLimit({}, C.codexLimitMemo(memoLabel, nowMs), nowMs);       // main.mjs evaluatePR와 같은 순서
    const route = C.reviewRoute(sw, C.codexLimited(stL, nowMs));
    const shown = codexStatus({ memoLabel, nowMs }).limited;
    assert.equal(shown, route === "claude", `${new Date(nowMs).toISOString()}: 표시=${shown} 길=${route}`);
  }
  // 한도 풀림(시각 지남) 뒤엔 둘 다 Codex로 돌아옴
  const after = Date.parse("2026-12-13T03:00:01Z");
  assert.equal(C.reviewRoute(sw, C.codexLimited(C.withRepoLimit({}, C.codexLimitMemo(label(until), after), after), after)), "codex");
});

test("2.98.1 usageBody: 걸림이면 풀리는 시각, 로그인 없음은 그렇게 적는다", () => {
  const base = { v: 1, updatedAt: "2026-12-13T00:00:00Z", claude: null, claudeCheckedAt: null, claudeError: null };
  assert.match(usageBody({ ...base, codex: { limited: true, limitedUntil: "2026-12-13T03:00:00.000Z", limitWhy: "limit" } }), /한도 소진 — Opus가 대체 검수 중 \(12-13\(일\) 12:00에 풀림\)/);
  assert.match(usageBody({ ...base, codex: { limited: true, limitedUntil: "2026-12-13T03:00:00.000Z", limitWhy: "login" } }), /로그인 없음 — Opus/);
  assert.match(usageBody({ ...base, codex: { limited: false, limitedUntil: null } }), /상태: 정상/);
});

test("usageBody/readUsage round-trip with human table", () => {
  const u = { v: 1, updatedAt: "2026-11-21T00:00:00Z", claude: claudeFromStream(EVENT), claudeCheckedAt: "2026-11-21T00:00:00Z", claudeError: null,
    codex: { limited: true, lastLimitAt: "2026-11-20T17:00:00Z", lastReviewAt: null, checkedAt: "2026-11-21T00:00:00Z" } };
  const body = usageBody(u);
  assert.match(body, /\| 5시간 \| 11% \| 11-21\(토\) 09:00 \|/);
  assert.match(body, /한도 소진/);
  assert.deepEqual(readUsage(body), u);
  assert.equal(readUsage("nothing"), null);
});

import { codexQuota } from "./usage.mjs";
import { normalizeLimits } from "./codex-limits.mjs";

test("codex quota: app-server result normalized (no ids leak), kept on failure, login flag", () => {
  const n = normalizeLimits({ ordinaryUsageAllowed: false, accountId: "acct_secret", rateLimits: { primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 1795229741 }, secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1795481550 } }, rateLimitsByLimitId: { codex_review: { limitName: "Code review", secondary: { usedPercent: 100, resetsAt: 1795481550 } } } });
  assert.equal(JSON.stringify(n).includes("acct_secret"), false);
  assert.deepEqual(n.weekly, { pct: 100, windowMins: 10080, resetsAt: "2026-11-24T00:52:30.000Z" });
  assert.equal(n.byLimit[0].name, "Code review");
  const ok = codexQuota({ ok: true, ...n }, null, "T1");
  assert.equal(ok.quota.weekly.pct, 100);
  assert.equal(ok.needsLogin, false);
  const kept = codexQuota({ ok: false, needsLogin: true, error: "로그인 필요" }, ok, "T2");
  assert.equal(kept.quota.weekly.pct, 100, "last good value kept");
  assert.equal(kept.quotaCheckedAt, "T1");
  assert.equal(kept.needsLogin, true);
  assert.equal(codexQuota(null, kept, "T3", "3시간 주기 아님").needsLogin, true, "skipped run keeps login state");
  assert.equal(codexQuota(null, null, "T3", "로그인 필요").needsLogin, true, "no stored login");
});
