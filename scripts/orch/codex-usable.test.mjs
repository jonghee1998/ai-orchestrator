import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.150.0 "지금 Codex로 검수할 수 있나?" 한 곳 판단(core.codexUsable)과, 그 판단을 따로 하다 생긴 두 버그의 재발 방지.
//  1) 아이디어함(idea-review)이 Codex 한도 메모(라벨 orch:codex-limit)를 안 보고 한도 중에도 Codex를 불렀다.
//  2) PM PR 반영(pm-merge)이 Codex 앱 검수가 '진행 중'에서 멈추면 끝없이 'Codex 검수 대기'였다.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import * as C from "./core.mjs";
import { CODEX_BOT } from "./core.mjs";
import { TIMERS } from "./reconcile.mjs";
import { decide as ideaDecide } from "./idea-review.mjs";
import { decide as planDecide } from "./plan-review.mjs";
import { decidePmMerge } from "./pm-merge.mjs";
import { plan as retroPlan } from "../retro.mjs";

const T = Date.parse("2026-12-22T06:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const ON = { codex: true };
const label = (until, why = "limit") => ({ name: C.CODEX_LIMIT_LABEL, description: C.codexLimitDesc(until, why) });

test("2.150.0 codexUsable: 이유마다(off·limit·login·no_key·ok) 한 가지 답", () => {
  assert.deepEqual(C.codexUsable({ sw: { codex: false }, nowMs: T }), { ok: false, why: "off", until: null });
  assert.deepEqual(C.codexUsable({ sw: ON, nowMs: T }), { ok: true, why: null, until: null });
  assert.deepEqual(C.codexUsable({ sw: ON, hasKey: false, nowMs: T }), { ok: false, why: "no_key", until: null });
  const u = iso(T + 3600_000);
  assert.deepEqual(C.codexUsable({ sw: ON, st: { codexLimitedUntil: u }, nowMs: T }), { ok: false, why: "limit", until: u });
  assert.deepEqual(C.codexUsable({ sw: ON, st: { codexLimitedUntil: u, codexLimitWhy: "login" }, nowMs: T }), { ok: false, why: "login", until: u });
  assert.deepEqual(C.codexUsable({ sw: ON, memoLabel: label(u), nowMs: T }), { ok: false, why: "limit", until: u });
  assert.deepEqual(C.codexUsable({ sw: ON, memoLabel: label(u, "login"), nowMs: T }), { ok: false, why: "login", until: u });
  assert.deepEqual(C.codexUsable({ sw: ON, memoUntil: u, nowMs: T }), { ok: false, why: "limit", until: u });
  assert.deepEqual(C.codexUsable({ sw: ON, memoUntil: u, memoWhy: "login", nowMs: T }), { ok: false, why: "login", until: u });
  // 순서: OFF가 먼저(한도·열쇠보다), 한도가 열쇠 없음보다 먼저(스텝 검수 안내 문구가 예전과 같게)
  assert.equal(C.codexUsable({ sw: { codex: false }, hasKey: false, memoUntil: u, nowMs: T }).why, "off");
  assert.equal(C.codexUsable({ sw: ON, hasKey: false, memoUntil: u, nowMs: T }).why, "limit");
  // run 상태(이 계획이 직접 만난 한도)가 저장소 메모보다 먼저
  const later = iso(T + 7200_000);
  assert.deepEqual(C.codexUsable({ sw: ON, st: { codexLimitedUntil: u }, memoUntil: later, memoWhy: "login", nowMs: T }), { ok: false, why: "limit", until: u });
});

test("2.150.0 codexUsable: 메모·한도가 지났으면 다시 Codex, 지나지 않았으면 Claude([경계] 딱 지금 = 지난 것)", () => {
  const past = iso(T - 1);
  assert.equal(C.codexUsable({ sw: ON, st: { codexLimitedUntil: past }, nowMs: T }).ok, true);
  assert.equal(C.codexUsable({ sw: ON, memoUntil: past, nowMs: T }).ok, true);
  assert.equal(C.codexUsable({ sw: ON, memoLabel: label(past), nowMs: T }).ok, true);
  // [경계] 풀리는 시각 == 지금: 이미 풀린 것으로 본다(세 근거 모두 같게)
  assert.equal(C.codexUsable({ sw: ON, st: { codexLimitedUntil: iso(T) }, nowMs: T }).ok, true);
  assert.equal(C.codexUsable({ sw: ON, memoUntil: iso(T), nowMs: T }).ok, true);
  assert.equal(C.codexUsable({ sw: ON, memoLabel: label(iso(T)), nowMs: T }).ok, true);
  // 1ms 뒤면 아직 한도
  assert.equal(C.codexUsable({ sw: ON, st: { codexLimitedUntil: iso(T + 1) }, nowMs: T }).ok, false);
  assert.equal(C.codexUsable({ sw: ON, memoUntil: iso(T + 1), nowMs: T }).ok, false);
  assert.equal(C.codexUsable({ sw: ON, memoLabel: label(iso(T + 1)), nowMs: T }).ok, false);
  // 지난 run 상태 한도 + 아직 유효한 저장소 메모 → 메모를 따름(withRepoLimit와 같게)
  assert.equal(C.codexUsable({ sw: ON, st: { codexLimitedUntil: past, codexLimitWhy: "login" }, memoUntil: iso(T + 60_000), nowMs: T }).why, "limit");
});

test("2.150.0 codexUsable: 이상한 값(잘못된 날짜·NaN·Infinity·아주 큰 수·빈 값)은 한도로 보지 않음, 라벨은 8일 넘게 먼 시각도 무시", () => {
  for (const bad of ["not-a-date", "", "2026-13-45T99:99:99Z", null, undefined, 0, Number.MAX_VALUE, NaN, Infinity, {}]) {
    assert.equal(C.codexUsable({ sw: ON, st: { codexLimitedUntil: bad }, nowMs: T }).ok, true, `st ${String(bad)}`);
    assert.equal(C.codexUsable({ sw: ON, memoUntil: bad, nowMs: T }).ok, true, `memo ${String(bad)}`);
  }
  assert.equal(C.codexUsable({ sw: ON, memoLabel: { description: "Codex 사용량 한도 이상한글 까지" }, nowMs: T }).ok, true);
  assert.equal(C.codexUsable({ sw: ON, memoLabel: {}, nowMs: T }).ok, true);
  // 라벨은 8일 넘게 먼 시각을 무시(codexLimitMemo), run 상태는 예전처럼 그대로 믿음
  const far = iso(T + 9 * 24 * 3600_000);
  assert.equal(C.codexUsable({ sw: ON, memoLabel: label(far), nowMs: T }).ok, true);
  assert.equal(C.codexUsable({ sw: ON, st: { codexLimitedUntil: "+275760-09-13T00:00:00.000Z" }, nowMs: T }).ok, false, "날짜가 가질 수 있는 가장 먼 시각도 run 상태면 한도");
  // nowMs가 이상하면 한도로 보지 않는다(Codex를 먼저 시도 → 실패하면 엔진의 기존 대체 검수 길)
  const u = iso(T + 3600_000);
  for (const now of [NaN, Infinity, Number.MAX_VALUE]) assert.equal(C.codexUsable({ sw: ON, memoUntil: u, nowMs: now }).ok, true, `now ${now}`);
  // 빈 입력: 스위치가 없으면 OFF로 본다(그래서 Claude가 함), st·라벨이 없으면 한도 없음, 열쇠는 모름 = 있다
  assert.equal(C.codexUsable().why, "off");
  assert.equal(C.codexUsable({}).why, "off");
  assert.equal(C.codexUsable({ sw: {} }).why, "off");
  assert.deepEqual(C.codexUsable({ sw: ON, st: null, memoLabel: null, memoUntil: null, hasKey: undefined, nowMs: T }), { ok: true, why: null, until: null });
});

test("2.150.0 pickImpl(Codex 구현 넘김)도 codexUsable과 같은 답 — 메모 한도·로그인 없음이면 넘기지 않음", () => {
  const lim = { claudeLimitedUntil: iso(T + 3600_000) };
  const sw = { codex: true, codexDev: true };
  assert.equal(C.pickImpl(lim, sw, T), "codex");
  assert.equal(C.pickImpl({ ...lim, codexLimitedUntil: iso(T + 60_000) }, sw, T), "claude");
  assert.equal(C.pickImpl({ ...lim, codexLimitedUntil: iso(T) }, sw, T), "codex", "[경계] 한도가 딱 지금 풀림");
  assert.equal(C.pickImpl(C.withRepoLimit(lim, iso(T + 60_000), T, "login"), sw, T), "claude");
  assert.equal(C.pickImpl(lim, { codex: false, codexDev: true }, T), "claude");
});

test("2.150.0 계획 감사(plan-review)·회고(retro)도 codexUsable 판단 그대로(메모·열쇠·스위치)", () => {
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["npm test 통과"] }] };
  const issue = { number: 7, body: "설명\n\n```json\n" + JSON.stringify(plan) + "\n```", labels: [] };
  assert.equal(planDecide({ issue, comments: [], env: {}, hasCodexKey: true, nowMs: T }).reviewer, "codex");
  assert.equal(planDecide({ issue, comments: [], env: {}, hasCodexKey: true, codexLimitedUntil: iso(T + 60_000), nowMs: T }).reviewer, "claude");
  assert.equal(planDecide({ issue, comments: [], env: {}, hasCodexKey: true, codexLimitedUntil: iso(T), nowMs: T }).reviewer, "codex", "[경계] 메모가 딱 지금 풀림");
  assert.equal(planDecide({ issue, comments: [], env: {}, hasCodexKey: false, nowMs: T }).reviewer, "claude");
  assert.equal(planDecide({ issue, comments: [], env: {}, nowMs: T }).reviewer, "claude", "열쇠를 안 넘기면(예전처럼) 없다고 봄");
  const env = { ALLOW_RUN: "true", ORCH_HAS_CODEX_KEY: "yes" };
  const week = "2026-12-21T15:00:00Z";
  assert.equal(retroPlan({ state: null, env, usage: null, nowMs: T, weekUntil: week }).codex, true);
  const usage = { codex: { quota: { weekly: { pct: 100, resetsAt: iso(T + 3600_000) } } } };
  assert.equal(retroPlan({ state: null, env, usage, nowMs: T, weekUntil: week }).codex, false);
  assert.equal(retroPlan({ state: null, env: { ALLOW_RUN: "true", ORCH_HAS_CODEX_KEY: "no" }, usage: null, nowMs: T, weekUntil: week }).codex, false);
});

// ---- 버그 1: 아이디어함이 한도 메모를 안 봄
const ideaIssue = (o = {}) => ({ number: 3, title: "[idea] 상황판 채팅", body: "폰에서 바로 물어보고 싶음", state: "open", ...o });

test("2.150.0 아이디어함은 Codex 한도 메모가 유효하면 Codex를 부르지 않음(전에는 스위치·열쇠만 봄)", () => {
  assert.equal(ideaDecide({ issue: ideaIssue(), comments: [], env: { ALLOW_RUN: "true" }, hasCodexKey: true, nowMs: T }).codex, true);
  assert.equal(ideaDecide({ issue: ideaIssue(), comments: [], env: { ALLOW_RUN: "true" }, hasCodexKey: true, codexLimitedUntil: iso(T + 60_000), nowMs: T }).codex, false);
  assert.equal(ideaDecide({ issue: ideaIssue(), comments: [], env: { ALLOW_RUN: "true" }, hasCodexKey: true, codexLimitedUntil: iso(T - 60_000), nowMs: T }).codex, true, "지난 메모는 무시");
  assert.equal(ideaDecide({ issue: ideaIssue(), comments: [], env: { ALLOW_RUN: "true" }, hasCodexKey: true, codexLimitedUntil: iso(T), nowMs: T }).codex, true, "[경계] 메모가 딱 지금 풀림");
  assert.equal(ideaDecide({ issue: ideaIssue(), comments: [], env: { ALLOW_RUN: "true" }, hasCodexKey: true, codexLimitedUntil: "이상한 값", nowMs: T }).codex, true);
  assert.equal(ideaDecide({ issue: ideaIssue(), comments: [], env: { ALLOW_RUN: "true" }, hasCodexKey: false, nowMs: T }).codex, false);
  assert.equal(ideaDecide({ issue: ideaIssue(), comments: [], env: { ALLOW_RUN: "true", ORCH_CODEX: "off" }, hasCodexKey: true, nowMs: T }).codex, false);
});

test("2.150.0 아이디어함 prepare가 계획 감사처럼 라벨 orch:codex-limit을 읽어 decide에 넘김(소스 대조)", () => {
  const src = fs.readFileSync(new URL("./idea-review.mjs", import.meta.url), "utf8");
  const prep = src.slice(src.indexOf("async function prepare"), src.indexOf("function claudePromptCmd"));
  assert.match(prep, /C\.codexLimitMemo\(await gh\.get\(`\/labels\/\$\{encodeURIComponent\(C\.CODEX_LIMIT_LABEL\)\}`/);
  assert.match(prep, /decide\(\{[^}]*codexLimitedUntil: memo/);
});

// ---- 버그 2: PM PR이 멈춘 Codex 검수를 끝없이 기다림
const SHA = "b".repeat(40);
const pmPr = (o = {}) => ({ number: 5, state: "open", merged: false, draft: false, user: { login: "o" }, head: { sha: SHA, repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, mergeable: true, body: "## 재발 방지\n- 테스트", ...o });
const ok = [{ name: "test", status: "completed", conclusion: "success" }];
const START = "2026-12-22T05:00:00Z";
const running = (at = START) => ({ user: CODEX_BOT, created_at: at, updated_at: at, body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${SHA}","has_any_findings":false,"has_unresolved_findings":false,"status":"running"}} -->` });
const pm = (o = {}) => decidePmMerge({ pr: pmPr(), owner: "o", labels: ["orch:pm"], files: ["docs/a.md"], checks: ok, comments: [running()], ...o });
const WAIT = TIMERS.codexAppWaitMin * 60_000;

test("2.150.0 PM PR: Codex 앱 검수가 '진행 중'에서 멈추면 codexAppWaitMin 뒤 Claude 대체 검수(전에는 끝없이 대기)", () => {
  const s = Date.parse(START);
  assert.equal(TIMERS.codexAppWaitMin, 15, "스텝 검수와 같은 기다림(core.codexAppRunning)");
  assert.deepEqual(pm({ nowMs: s + 60_000 }), { action: "wait", reason: "Codex 검수 대기" });
  assert.deepEqual(pm({ nowMs: s + WAIT - 1 }), { action: "wait", reason: "Codex 검수 대기" }, "[경계] 1ms 전은 아직 대기");
  assert.deepEqual(pm({ nowMs: s + WAIT }), { action: "review", reason: "Codex 검수 불가(stalled) → Claude 대체 검수 요청" }, "[경계] 딱 15분이면 멈춘 것");
  assert.equal(pm({ nowMs: s + 6 * 3600_000 }).action, "review");
  assert.equal(pm({ nowMs: Number.MAX_VALUE }).action, "review", "아주 큰 시각도 멈춤으로");
  // 멈춘 뒤 Claude 대체 검수 결과를 따른다
  const claude = (verdict) => ({ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, created_at: "2026-12-22T05:30:00Z", body: C.claudeReviewMarker({ commit_sha: SHA, verdict, summary: "s", findings: [] }) });
  assert.deepEqual(pm({ comments: [running(), claude("PASS")], nowMs: s + WAIT }), { action: "merge", reason: "CI 통과 + Claude(Opus) 대체 검수 PASS (Codex stalled)" });
  assert.equal(pm({ comments: [running(), claude("FAIL")], nowMs: s + WAIT }).reason, "Claude 대체 검수 지적 미해결");
  assert.equal(pm({ opusOn: false, nowMs: s + WAIT }).reason, "Codex 검수 불가(stalled), Opus OFF");
});

test("2.150.0 PM PR: 진행 중 시각이 이상하거나(잘못된 날짜·빈 값) 미래면 — 잴 수 없는 것은 멈춤, 미래(시계 어긋남)는 대기", () => {
  const s = Date.parse(START);
  const bad = (at) => ({ ...running(), created_at: at, updated_at: at });
  assert.equal(pm({ comments: [bad("not-a-date")], nowMs: s }).action, "review", "잘못된 날짜 → 잴 수 없어 멈춤으로(끝없이 기다리지 않음)");
  assert.equal(pm({ comments: [bad("")], nowMs: s }).action, "review", "빈 시각 → 멈춤으로");
  assert.equal(pm({ comments: [bad("2026-12-22T05:10:00Z")], nowMs: s }).action, "wait", "미래 시각은 아직 대기(스텝 검수 규칙과 같음)");
  assert.equal(pm({ nowMs: NaN }).action, "review", "nowMs NaN → 잴 수 없어 멈춤으로");
  // 진행 중이 아닌 완료 판정은 예전 그대로
  const done = { ...running(), body: running().body.replace('"running"', '"completed"') };
  assert.equal(pm({ comments: [done], nowMs: s + 6 * 3600_000 }).action, "merge");
});

test("2.150.0 PM PR: 한도 메모·Codex OFF는 예전 그대로(codexUsable로 판단)", () => {
  const s = Date.parse(START);
  assert.equal(pm({ comments: [], codexLimitedUntil: iso(s + 60_000), nowMs: s }).reason, "Codex 검수 불가(usage_limit) → Claude 대체 검수 요청");
  assert.equal(pm({ comments: [], codexLimitedUntil: iso(s), nowMs: s }).action, "ask-codex", "[경계] 메모가 딱 지금 풀림 → Codex 부름");
  assert.equal(pm({ comments: [], codexOn: false, nowMs: s }).reason, "Codex 검수 불가(off) → Claude 대체 검수 요청");
});

// ---- 재발 방지: 판단을 다시 따로 하지 않게
test("2.150.0 'Codex를 쓸 수 있나' 판단은 codexUsable 한 곳 — 부르는 곳이 직접 codexLimited·스위치 && 열쇠로 다시 판단하지 않음", () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  for (const f of ["./main.mjs", "./plan-review.mjs", "./idea-review.mjs", "./pm-merge.mjs", "../retro.mjs"]) {
    const src = read(f);
    assert.match(src, /C\.codexUsable\(/, `${f}: codexUsable을 부름`);
    assert.doesNotMatch(src, /C\.codexLimited\(/, `${f}: codexLimited로 따로 판단하지 않음`);
    assert.doesNotMatch(src, /sw\.codex && hasCodexKey|cg\.run && C\.hasCodexKey/, `${f}: 스위치 && 열쇠로 따로 판단하지 않음`);
  }
  const core = read("./core.mjs");
  const pick = core.slice(core.indexOf("export function pickImpl"), core.indexOf("export const claudeLimited"));
  assert.match(pick, /codexUsable\(/);
  // Codex 미리 검수: prepare는 codexUsable이 ok일 때만 Codex 지시를 만들고, 워크플로는 gate의 codex 출력이 true일 때만 Codex 단계를 돈다
  const main = read("./main.mjs");
  const prep = main.slice(main.indexOf("2.136.0: Codex 미리 검수용 지시"), main.indexOf('const impl = env.IMPL === "codex"'));
  assert.match(prep, /if \(cu\.ok\) fs\.writeFileSync\(path\.join\(env\.RUNNER_TEMP \?\? "\.", "review-base-codex\.md"\)/);
  assert.match(read("./prereview.mjs"), /setOutput\("codex", codexBase \? "true" : "false"\)/);
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8");
  for (const name of ["codex CLI 0.177.1 (cache, 미리 검수)", "codex CLI 0.177.1 (install if not cached, 미리 검수)", "Codex login lock (미리 검수)", "Restore encrypted Codex login (미리 검수)", "Codex (미리 검수, 2.136.0)"]) {
    const i = y.indexOf(`- name: ${name}`);
    assert.ok(i > 0, name);
    const cond = y.slice(y.indexOf("if:", i), y.indexOf("\n", y.indexOf("if:", i)));
    assert.match(cond, /steps\.prereview\.outputs\.codex == 'true'/, `${name}: Codex를 못 쓰면 건너뜀`);
  }
  const prepStep = y.slice(y.indexOf("- name: Prepare branch and prompt"), y.indexOf("- name: Install dependencies"));
  assert.match(prepStep, /ORCH_HAS_CODEX_KEY: \$\{\{ secrets\.CODEX_AUTH_KEY != '' && 'yes' \|\| 'no' \}\}/);
});
