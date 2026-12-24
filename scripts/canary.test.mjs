import { test } from "node:test";
import assert from "node:assert/strict";
import { closeOldTrials, limitEnd, LIMIT_WAIT_MAX_MIN, decide, follow, permissionHint, readCanary, canaryMarker, trialBody, ENGINE_PATH_RE, TIMEOUT_MIN, followNext, FOLLOW_MIN, FOLLOW_EVERY_MS, engineTree, PRE_KEEP, FUTURE_SKEW_MIN, trialProblem, sandboxIssue, failEffects, tick, PARALLEL_MAX, parallelOk, compareEngineChange, engineTreeStrict, PRE_FP_V, KICK_AFTER_MIN } from "./canary.mjs";
import { parsePlan, parallelPlan, parallelCap } from "./orch/core.mjs";
import { stateMarker } from "./orch/core.mjs";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const A = "a".repeat(40), B = "b".repeat(40);

test("canary: 엔진 파일이 바뀌면 시작, 안 바뀌었거나 실패한 커밋이면 쉼, 시험장이 준비 전이면 not-ready", () => {
  const st = { failed: [] };
  assert.equal(decide({ st, mainSha: A, changed: [], ready: true, nowMs: NOW }).action, "idle");
  assert.equal(decide({ st, mainSha: A, changed: ["scripts/orch/main.mjs"], ready: true, nowMs: NOW }).action, "start");
  assert.equal(decide({ st, mainSha: A, changed: ["scripts/orch/main.mjs"], ready: false, nowMs: NOW }).action, "not-ready");
  assert.equal(decide({ st: { failed: [A] }, mainSha: A, changed: ["x"], ready: true, nowMs: NOW }).action, "idle");
  assert.equal(decide({ st: { failed: [A] }, mainSha: B, changed: ["x"], ready: true, nowMs: NOW }).action, "start");
});

test("canary: 시험 결과 — 완료면 통과, 중단·취소·닫힘·2시간 넘김이면 실패, 시작 신호를 놓쳤으면 두 번까지 다시", () => {
  const trial = (min, kicks = 0) => ({ failed: [], trial: { sha: A, issue: 5, startedAt: ago(min), kicks } });
  const box = (status, extra = {}) => ({ state: status ? { status, ...extra } : null, labels: [], open: true });
  assert.equal(decide({ st: trial(30), mainSha: B, changed: ["x"], sandbox: box("done", { parallel: 2 }), nowMs: NOW }).action, "pass");
  // 2.23.3: 동시 실행 없이 끝난 시험은 통과가 아니다(동시 실행 경로를 거치지 않은 엔진이 프로젝트로 가지 않게).
  const np = decide({ st: trial(30), mainSha: B, changed: ["x"], sandbox: box("done", { parallel: null }), nowMs: NOW });
  assert.equal(np.action, "fail");
  assert.match(np.reason, /동시 실행 없이/);
  const f = decide({ st: trial(30), mainSha: A, changed: [], sandbox: box("blocked", { reason: "CI 실패" }), nowMs: NOW });
  assert.equal(f.action, "fail");
  assert.match(f.reason, /CI 실패/);
  assert.equal(decide({ st: trial(30), mainSha: A, changed: [], sandbox: box("cancelled"), nowMs: NOW }).action, "fail");
  assert.equal(decide({ st: trial(30), mainSha: A, changed: [], sandbox: { state: null, labels: [], open: false }, nowMs: NOW }).action, "fail");
  assert.equal(decide({ st: trial(TIMEOUT_MIN + 1), mainSha: A, changed: [], sandbox: box("reviewing"), nowMs: NOW }).action, "fail");
  assert.equal(decide({ st: trial(40), mainSha: A, changed: [], sandbox: box("reviewing"), nowMs: NOW }).action, "wait");
  assert.equal(decide({ st: trial(16), mainSha: A, changed: [], sandbox: box(null), nowMs: NOW }).action, "kick");
  assert.equal(decide({ st: trial(16, 1), mainSha: A, changed: [], sandbox: box(null), nowMs: NOW }).action, "wait", "두 번째는 30분 뒤");
  assert.equal(decide({ st: trial(31, 2), mainSha: A, changed: [], sandbox: box(null), nowMs: NOW }).action, "wait", "세 번은 안 함");
  assert.equal(decide({ st: trial(16), mainSha: A, changed: [], sandbox: { state: null, labels: ["orch:wait"], open: true }, nowMs: NOW }).action, "wait");
});

test("canary: 기록 표식·엔진 경로·시험 계획", () => {
  const st = { failed: [A], passed: B, trial: { sha: A, issue: 3, startedAt: ago(1) } };
  assert.deepEqual(readCanary(`글\n\n${canaryMarker(st)}`), st);
  assert.deepEqual(readCanary("표식 없음"), { failed: [] });
  for (const f of ["scripts/orch/main.mjs", ".github/workflows/engine-claude-work.yml", ".github/actions/orch-engine/action.yml"]) assert.ok(ENGINE_PATH_RE.test(f), f);
  for (const f of [".github/workflows/claude-work.yml", "scripts/canary.mjs", "docs/ORCH_MANUAL.md"]) assert.ok(!ENGINE_PATH_RE.test(f), f);
  const p = parsePlan(trialBody(A, "o/hub"));
  assert.equal(p.ok, true, p.error);
  assert.equal(p.plan.steps.length, 2);
  assert.equal(p.plan.auto_merge, true);
  // 2.23.3: 카나리 계획은 기본 동시 실행(변수 없음)에서 실제로 두 스텝이 함께 도는 계획이어야 한다.
  assert.equal(parallelPlan(p.plan, parallelCap({})), true, "canary plan must exercise parallel steps with the default");
});

test("2.23.1 permissionHint: a token permission error becomes a fix-it line; other errors still fail the run", () => {
  const h = permissionHint({ status: 403 }, "o/orch-sandbox");
  assert.match(h, /BOT_PAT/);
  assert.match(h, /orch-sandbox/);
  assert.match(h, /https:\/\/github\.com\/settings\/personal-access-tokens/);
  assert.equal(permissionHint({ status: 404 }, "o/orch-sandbox") !== null, true);
  assert.equal(permissionHint({ status: 500 }, "o/orch-sandbox"), null);
  assert.equal(permissionHint(new Error("x"), "o/orch-sandbox"), null);
});

test("2.90.2 시험 지켜보기: 시험 중이면 30초 뒤 다시 보고, 통과하면 바로 다시 봐서 다음 엔진을 열고, 그 밖이나 시간이 다 되면 멈춤", () => {
  const now = Date.parse("2026-12-12T07:00:00Z"), until = now + FOLLOW_MIN * 60_000;
  for (const a of ["wait", "start", "kick"]) assert.equal(followNext(a, now, until), FOLLOW_EVERY_MS, a);
  assert.equal(followNext("pass", now, until), 0);
  for (const a of ["idle", "fail", "not-ready", undefined]) assert.equal(followNext(a, now, until), null, String(a));
  assert.equal(followNext("wait", until, until), null);
  assert.equal(followNext("pass", until + 1, until), null);
});

test("2.90.2 시험 지켜보기: 워크플로 제한 시간이 지켜보는 시간보다 김(중간에 잘리면 통과해도 못 옮김)", async () => {
  const fs = await import("node:fs");
  const y = fs.readFileSync(new URL("../.github/workflows/canary.yml", import.meta.url), "utf8");
  const t = Number(/timeout-minutes:\s*(\d+)/.exec(y)?.[1]);
  assert.ok(t >= FOLLOW_MIN + 3, `canary.yml timeout-minutes ${t} < 지켜보기 ${FOLLOW_MIN}분 + 3`);
  assert.ok(FOLLOW_MIN < 20, "다음 정기 실행(20분 간격)과 겹치지 않게");
});

test("2.100.7 permissionHint: 사용량 제한 403은 토큰 권한 안내로 바꾸지 않음", () => {
  assert.equal(permissionHint({ status: 403, rateLimited: true }, "o/orch-sandbox"), null);
});

// 2.144.1 미리 시험 (사람 결정 12-20 "두 가지로 해": 합친 뒤 약 5분 승격 기다림 줄이기).
// 엔진을 바꾸는 PM PR은 검수·CI를 기다리는 동안 PR head로 시험장 계획을 먼저 돌리고, 합친 main 엔진이 같으면 바로 옮긴다.
const T0 = Date.parse("2026-12-20T03:00:00Z");
const MAIN1 = "a".repeat(40), PRSHA = "b".repeat(40);
const cand = { sha: PRSHA, pr: 760, tree: "t-pr" };
const done = (parallel = 2) => ({ state: { status: "done", parallel }, labels: [], open: false });

test("2.144.1 미리 시험: main에 옮길 엔진이 없고 PR 엔진이 새것이면 미리 시험을 연다", () => {
  const base = { st: { failed: [] }, mainSha: MAIN1, changed: [], sandbox: null, ready: true, nowMs: T0, mainTree: "t-main" };
  assert.equal(decide({ ...base, candidate: cand }).action, "pre-start");
  assert.equal(decide({ ...base, candidate: null }).action, "idle");
  assert.equal(decide({ ...base, candidate: { ...cand, tree: "t-main" } }).action, "idle", "PR 엔진이 main과 같으면 시험할 것 없음");
  assert.equal(decide({ ...base, candidate: { ...cand, tree: null } }).action, "idle", "지문을 못 읽으면 미리 시험 안 함");
  assert.equal(decide({ ...base, st: { failed: [PRSHA] }, candidate: cand }).action, "idle", "이미 실패한 커밋");
  assert.equal(decide({ ...base, st: { failed: [], pre: [{ sha: PRSHA, pr: 760, tree: "t-pr", v: 2 }] }, candidate: cand }).action, "idle", "이미 통과한 엔진");
  assert.equal(decide({ ...base, ready: false, candidate: cand }).action, "idle", "시험장 준비 전");
});

test("2.144.1 미리 시험: main에 옮길 엔진이 있으면 main 시험이 먼저(미리 시험은 안 엶)", () => {
  const d = decide({ st: { failed: [] }, mainSha: MAIN1, changed: ["scripts/orch/main.mjs"], sandbox: null, ready: true, nowMs: T0, mainTree: "t-main", candidate: cand });
  assert.equal(d.action, "start");
});

test("2.144.1 미리 시험 결과: 통과하면 지문만 기록(engine-stable 안 옮김), 실패·진행 중은 그대로", () => {
  const trial = { sha: PRSHA, issue: 900, startedAt: new Date(T0 - 4 * 60_000).toISOString(), kicks: 0, pr: 760, tree: "t-pr" };
  const at = (sandbox) => decide({ st: { failed: [], trial }, mainSha: MAIN1, changed: [], sandbox, ready: true, nowMs: T0 }).action;
  assert.equal(at(done()), "pre-pass");
  assert.equal(at(done(1)), "pre-fail", "동시 실행 없이 끝나면 실패");
  assert.equal(at({ state: { status: "blocked", reason: "x" }, labels: [], open: true }), "pre-fail");
  assert.equal(at({ state: { status: "implementing" }, labels: ["orch:run"], open: true }), "wait");
  // 예전 main 시험(pr 없음)은 그대로 pass
  assert.equal(decide({ st: { failed: [], trial: { ...trial, pr: undefined } }, mainSha: MAIN1, changed: [], sandbox: done(), ready: true, nowMs: T0 }).action, "pass");
});

test("2.144.1 합친 뒤: main 엔진 지문이 미리 통과한 것과 같으면 시험 없이 바로 옮기고, 다르거나 모르면 예전처럼 시험", () => {
  const st = { failed: [], pre: [{ sha: PRSHA, pr: 760, tree: "t-pr", issue: 900, v: 2 }] };
  const at = (o) => decide({ st, mainSha: MAIN1, changed: ["scripts/orch/main.mjs"], sandbox: null, ready: true, nowMs: T0, ...o }).action;
  assert.equal(at({ mainTree: "t-pr" }), "pass-tree");
  assert.equal(at({ mainTree: "t-other" }), "start", "사이에 다른 엔진 PR이 합쳐짐");
  assert.equal(at({ mainTree: null }), "start", "지문 못 읽음");
  assert.equal(at({ mainTree: "t-pr", changed: ["(engine-stable가 main 뒤가 아님: diverged)"] }), "start", "engine-stable이 main 뒤가 아니면 바로 옮기지 않음");
  assert.equal(decide({ st: { ...st, failed: [MAIN1] }, mainSha: MAIN1, changed: ["scripts/orch/main.mjs"], sandbox: null, ready: true, nowMs: T0, mainTree: "t-pr" }).action, "idle", "실패한 main 커밋은 그대로 쉼");
});

test("2.144.1 엔진 지문: 엔진 경로 파일만, 순서 무관, 모드·내용이 다르면 다름, 잘렸거나 비면 null", () => {
  const e = (path, sha, mode = "100644", type = "blob") => ({ path, sha, mode, type });
  const a = { tree: [e("scripts/orch/main.mjs", "1"), e(".github/workflows/engine-x.yml", "2"), e("src/app/page.tsx", "3"), e("scripts/orch", "9", "040000", "tree")] };
  const b = { tree: [e(".github/workflows/engine-x.yml", "2"), e("scripts/orch/main.mjs", "1"), e("src/app/page.tsx", "999"), e("docs/x.md", "4")] };
  assert.equal(engineTree(a), engineTree(b), "엔진 밖 파일은 무관");
  assert.match(engineTree(a), /^[0-9a-f]{16}$/);
  assert.notEqual(engineTree(a), engineTree({ tree: [e("scripts/orch/main.mjs", "1x"), e(".github/workflows/engine-x.yml", "2")] }));
  assert.notEqual(engineTree(a), engineTree({ tree: [e("scripts/orch/main.mjs", "1", "100755"), e(".github/workflows/engine-x.yml", "2")] }));
  assert.notEqual(engineTree(a), engineTree({ tree: [e("scripts/orch/main.mjs", "1")] }), "파일이 빠져도 다름");
  assert.equal(engineTree({ ...a, truncated: true }), null);
  assert.equal(engineTree({ tree: [e("src/a.ts", "1")] }), null);
  assert.equal(engineTree(null), null);
  assert.ok(PRE_KEEP >= 3);
});

test("2.144.1 지켜보기: 미리 시험 시작은 기다리고, 통과·실패·바로 옮김 뒤에는 바로 다시 봄(합쳐졌으면 그 차례에 옮김), 15초 간격", () => {
  const until = T0 + FOLLOW_MIN * 60_000;
  assert.equal(followNext("pre-start", T0, until), FOLLOW_EVERY_MS);
  for (const a of ["pre-pass", "pre-fail", "pass-tree"]) assert.equal(followNext(a, T0, until), 0, a);
  assert.equal(FOLLOW_EVERY_MS, 15_000);
});

test("2.144.1 canary.yml: PR로 불려도 main 코드를 돌리고, 이 저장소 갈래·orch:pm PR만, head를 넘김", async () => {
  const fs = await import("node:fs");
  const y = fs.readFileSync(new URL("../.github/workflows/canary.yml", import.meta.url), "utf8");
  assert.match(y, /pull_request:\n\s+types: \[labeled, synchronize\]/);
  assert.match(y, /ref: main/, "PR 코드를 비밀값과 함께 돌리지 않음");
  assert.match(y, /persist-credentials: false/);
  assert.match(y, /head\.repo\.full_name == github\.repository/);
  assert.match(y, /contains\(github\.event\.pull_request\.labels\.\*\.name, 'orch:pm'\)/);
  assert.match(y, /CANARY_PR_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.doesNotMatch(y, /pull_request_target/);
  assert.doesNotMatch(y.split("run:").slice(1).join(""), /\$\{\{/, "run 줄에 ${{ }} 직접 넣지 않음");
});

test("2.144.2 canary.yml: 잡이 건너뛰어질 PR 이벤트는 따로 줄을 세워 기다리던 main 반영 실행을 밀어내지 않음, 받는 조건과 줄 조건이 같음", async () => {
  const fs = await import("node:fs");
  const y = fs.readFileSync(new URL("../.github/workflows/canary.yml", import.meta.url), "utf8");
  const group = /^  group: \$\{\{ (.*) \}\}$/m.exec(y)?.[1];
  assert.ok(group, "concurrency group이 식");
  assert.match(group, /&& 'canary' \|\| format\('canary-skip-\{0\}', github\.run_id\)$/);
  const cond = (s) => s.replace(/\s+/g, " ").trim();
  const jobIf = /if: >-\n((?:      .*\n)+)/.exec(y)?.[1];
  assert.ok(jobIf);
  const pr = cond(jobIf).replace(/^vars\.ORCH_PAUSED != 'on' && vars\.ORCH_PAUSED != 'true' && /, "");
  assert.equal(cond(group.replace(/ && 'canary' \|\|.*$/, "")), pr, "잡이 받는 PR 조건 = 같은 줄에 서는 조건");
  assert.match(y, /cancel-in-progress: false/);
});

// ---------------------------------------------------------------- 2.144.7 깨진 기록은 진행 중이 아니라 중단·제외
const okTrial = (o = {}) => ({ sha: A, issue: 7, startedAt: ago(10), kicks: 0, ...o });
const rv = (status = "reviewing") => ({ state: { status }, labels: [], open: true });
const notStarted = { state: null, labels: [], open: true };
const dec = (trial, sandbox = rv()) => decide({ st: { failed: [], trial }, mainSha: B, changed: [], sandbox, ready: true, nowMs: NOW });
const PRX = { pr: 760, tree: "t-pr" };
const at = (ms) => new Date(ms).toISOString();

test("canary 깨진 기록: 시작 시각이 깨지면 시험장 상태와 무관하게 fail·pre-fail", () => {
  const noKey = okTrial(); delete noKey.startedAt;
  const bad = [null, 0, 1734660000000, ["2026-12-11T11:00:00Z"], undefined, "", "2026-12-11T11:00:00", "2026-02-30T00:00:00Z", "2026-12-11T25:00:00Z", "어제"];
  for (const startedAt of bad) {
    const r = dec(okTrial({ startedAt }));
    assert.equal(r.action, "fail", String(startedAt));
    assert.match(r.reason, /시작 시각/);
    assert.equal(dec(okTrial({ startedAt, ...PRX })).action, "pre-fail", `pre ${String(startedAt)}`);
    // 시험장이 끝났어도(done, 동시 실행 2) 완료로 승격하지 않음
    assert.equal(dec(okTrial({ startedAt }), done(2)).action, "fail", `done ${String(startedAt)}`);
  }
  assert.match(dec(noKey).reason, /시작 시각/);
  assert.equal(dec(noKey).action, "fail");
  assert.equal(dec({ ...noKey, ...PRX }).action, "pre-fail");
});

test("canary 깨진 기록: 시작 시각 미래 경계", () => {
  assert.equal(FUTURE_SKEW_MIN, 10);
  const m = FUTURE_SKEW_MIN * 60_000;
  assert.equal(dec(okTrial({ startedAt: at(NOW + m) })).action, "wait", "정확히 10분은 깨진 게 아님");
  const r = dec(okTrial({ startedAt: at(NOW + m + 1) }));
  assert.equal(r.action, "fail");
  assert.match(r.reason, /미래/);
  assert.equal(dec(okTrial({ startedAt: at(NOW + 5 * 60_000) })).action, "wait");
  assert.equal(dec(okTrial({ startedAt: at(NOW + 11 * 60_000) })).action, "fail");
  assert.equal(dec(okTrial({ startedAt: at(NOW + m), ...PRX })).action, "wait");
  assert.equal(dec(okTrial({ startedAt: at(NOW + m + 1), ...PRX })).action, "pre-fail");
});

test("canary 깨진 기록: 커밋·번호·형식", () => {
  for (const sha of ["abc", null]) assert.equal(dec(okTrial({ sha })).action, "fail", `sha ${sha}`);
  for (const issue of ["5", 0, -1, 1.5, null]) assert.equal(dec(okTrial({ issue })).action, "fail", `issue ${issue}`);
  const noIssue = okTrial(); delete noIssue.issue;
  assert.equal(dec(noIssue).action, "fail");
  for (const t of ["x", []]) assert.equal(dec(t).action, "fail", JSON.stringify(t));
  assert.equal(dec(okTrial({ pr: "760", tree: "t-pr" })).action, "fail");
  assert.deepEqual(trialProblem(okTrial(), NOW), null);
  assert.deepEqual(trialProblem(okTrial({ ...PRX, issue: 0 }), NOW), { reason: "시험장 번호", pre: true });
  assert.deepEqual(trialProblem(okTrial({ pr: "760" }), NOW), { reason: "PR 번호", pre: false });
});

test("canary 깨진 기록: pr 유실·지문 깨짐", () => {
  const lost = okTrial({ tree: "t-pr" });   // pr 키 없음
  const r = dec(lost, done(2));
  assert.equal(r.action, "fail");
  assert.match(r.reason, /PR 번호/);
  assert.equal(dec(lost, rv()).action, "fail");
  assert.equal(dec(okTrial({ tree: "t-pr", pr: undefined }), done(2)).action, "pass", "pr 키는 있고 값만 undefined(재귀 모양)");
  for (const tree of [undefined, "", 5]) {
    const t = okTrial({ pr: 760, tree });
    const x = dec(t);
    assert.equal(x.action, "pre-fail", String(tree));
    assert.match(x.reason, /지문/);
  }
  const noTree = okTrial({ pr: 760 });
  assert.equal(dec(noTree).action, "pre-fail");
});

test("canary 깨진 기록: kicks 경계", () => {
  for (const kicks of ["1", -1, 1.5, null]) {
    assert.equal(dec(okTrial({ kicks, startedAt: ago(16) }), notStarted).action, "wait", `kicks ${kicks}`);
    const f = dec(okTrial({ kicks, startedAt: ago(121) }), notStarted);
    assert.equal(f.action, "fail", `kicks ${kicks} 121분`);
    assert.match(f.reason, /2시간/);
    assert.equal(dec(okTrial({ kicks, startedAt: ago(121), ...PRX }), notStarted).action, "pre-fail");
  }
  const old = okTrial({ startedAt: ago(16) }); delete old.kicks;
  assert.equal(dec(old, notStarted).action, "kick", "kicks 키 없음 = 옛 기록");
});

test("canary sandboxIssue·failEffects", () => {
  assert.equal(sandboxIssue({ trial: okTrial() }), 7);
  for (const issue of ["5", 0, -1, 1.5, null]) assert.equal(sandboxIssue({ trial: okTrial({ issue }) }), null, String(issue));
  const noIssue = okTrial(); delete noIssue.issue;
  assert.equal(sandboxIssue({ trial: noIssue }), null);
  for (const trial of [undefined, "x", []]) assert.equal(sandboxIssue({ trial }), null);
  assert.equal(sandboxIssue({}), null);

  const e = failEffects({ failed: [B], trial: okTrial({ pr: 760 }) });
  assert.deepEqual(e, { sha7: "aaaaaaa", cancelIssue: 7, prComment: 760, failed: [B, A] });
  const full = Array.from({ length: 20 }, (_, i) => String(i).padStart(40, "0"));
  const f20 = failEffects({ failed: full, trial: okTrial() }).failed;
  assert.equal(f20.length, 20);
  assert.equal(f20.at(-1), A);
  assert.equal(f20[0], full[1], "가장 오래된 것이 빠짐");
  const broken = failEffects({ failed: [B], trial: { sha: "abc", issue: "5", startedAt: ago(1) } });
  assert.deepEqual(broken, { sha7: "(기록 깨짐)", cancelIssue: null, prComment: null, failed: [B] });
  assert.deepEqual(failEffects({ failed: [B], trial: okTrial({ issue: "5", pr: 760 }) }), { sha7: "aaaaaaa", cancelIssue: null, prComment: 760, failed: [B, A] });
});

test("canary readCanary: 깨진 failed·pre는 걸러 읽음", () => {
  const rd = (o) => readCanary(canaryMarker(o));
  for (const failed of [null, "x", {}, 5]) assert.deepEqual(rd({ failed }).failed, [], JSON.stringify(failed));
  assert.deepEqual(rd({ passed: A }).failed, []);
  assert.deepEqual(rd({ failed: [A, "xyz", 5, B] }).failed, [A, B]);
  for (const pre of [{}, "x"]) assert.ok(!("pre" in rd({ failed: [], pre })), JSON.stringify(pre));
  assert.ok(!("pre" in rd({ failed: [] })));
  const good = { sha: PRSHA, pr: 760, tree: "t-pr", issue: 900, v: 2 };
  const mix = [good, { pr: 760, tree: "t" }, { sha: PRSHA, pr: "760", tree: "t" }, { sha: PRSHA, pr: 760, tree: "" }, null, []];
  assert.deepEqual(rd({ failed: [], pre: mix }).pre, [good]);
  const weird = rd({ failed: [], pre: [{ ...good, issue: { toString: null }, at: 5 }] });
  assert.deepEqual(weird.pre, [{ sha: PRSHA, pr: 760, tree: "t-pr", v: 2 }]);
  const d = decide({ st: weird, mainSha: A, changed: ["scripts/orch/main.mjs"], sandbox: null, ready: true, nowMs: NOW, mainTree: "t-pr" });
  assert.equal(d.action, "pass-tree");
  assert.doesNotMatch(d.reason, /undefined|\[object/);
  assert.equal(decide({ st: rd({ failed: null }), mainSha: A, changed: ["scripts/orch/main.mjs"], sandbox: null, ready: true, nowMs: NOW }).action, "start");
  // 정상 pre 왕복
  const st = { failed: [A], pre: [{ ...good, at: "2026-12-20T03:00:00.000Z" }], passed: B, passedAt: "x", blocked: { sha: A } };
  assert.deepEqual(rd(st), st);
});

test("canary 원문: 검증 안 된 번호·Date.parse를 쓰지 않음", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./canary.mjs", import.meta.url), "utf8");
  const n = (s) => src.split(s).length - 1;
  assert.equal(n("/issues/${st.trial.issue}"), 0);
  assert.ok(n("sandboxIssue(") >= 2);
  assert.ok(n("trialProblem(") >= 3);
  assert.equal(n("Date.parse("), 0);
  assert.ok(n("isoTime(") >= 1);
  assert.ok(n("failEffects(") >= 3);
});

// ---- tick 모의
const REG = { hub: "o/hub", engine: { stableRef: "engine-stable", canaryRef: "engine-canary", canaryRepo: "o/box" } };
function mocks(st, { hubRoutes = {}, boxGet = () => { throw new Error("box.get 불림"); }, readLock = async () => ({ lock: "" }), candidate = null } = {}) {
  const hr = [], br = [];
  const rec = { number: 1, body: `기록\n\n${canaryMarker(st)}` };
  const routes = { "/git/ref/heads/main": { object: { sha: A } }, "/git/ref/heads/engine-stable": { object: { sha: A } }, ...hubRoutes };
  const hub = {
    all: async (p) => { hr.push({ m: "all", p }); return [rec]; },
    get: async (p) => { hr.push({ m: "get", p }); if (!(p in routes)) throw new Error(`hub 모의에 없음: ${p}`); return routes[p]; },
    post: async (p, body) => { hr.push({ m: "post", p, body }); return { number: 99 }; },
    patch: async (p, body) => { hr.push({ m: "patch", p, body }); return {}; },
    del: async (p) => { hr.push({ m: "del", p }); return null; },
  };
  const box = {
    get: async (p) => { br.push({ m: "get", p }); return boxGet(p); },
    post: async (p, body) => { br.push({ m: "post", p, body }); return { number: 5 }; },
    patch: async (p, body) => { br.push({ m: "patch", p, body }); return {}; },
    del: async (p) => { br.push({ m: "del", p }); return null; },
    all: async (p) => { br.push({ m: "all", p }); return []; },
  };
  const saved = () => hr.filter((r) => r.m === "patch" && r.p === "/issues/1").map((r) => readCanary(r.body.body));
  const run = () => tick(candidate, { reg: REG, nowMs: NOW, hub, box, readLock });
  return { hr, br, run, saved, hub };
}
const stOf = (trial, failed = [B]) => ({ failed, trial });
const failIssues = (hr) => hr.filter((r) => r.m === "post" && r.p === "/issues");

test("canary tick: 깨진 진행 중 시험은 시험장을 부르지 않고 중단", async () => {
  // (a) 시험장 번호 깨짐
  let m = mocks(stOf(okTrial({ issue: "5" })));
  assert.equal(await m.run(), "fail");
  assert.equal(m.br.length, 0);
  let [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, A]);
  assert.equal(failIssues(m.hr).length, 1);
  assert.match(failIssues(m.hr)[0].body.title, /aaaaaaa/);
  assert.match(failIssues(m.hr)[0].body.body, /\(기록 깨짐\)/);
  // (b) 번호는 정상, 시각만 깨짐 — 시험장 Issue·호출 파일 조회·취소 라벨 모두 없음
  m = mocks(stOf(okTrial({ startedAt: null })));
  assert.equal(await m.run(), "fail");
  assert.equal(m.br.length, 0);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, A]);
  // (c) sha 깨짐
  m = mocks(stOf(okTrial({ sha: "abc" })));
  assert.equal(await m.run(), "fail");
  assert.equal(m.br.length, 0);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B]);
  assert.match(failIssues(m.hr)[0].body.title, /\(기록 깨짐\)/);
  // (d) 미리 시험, 시험장 번호 0
  m = mocks(stOf(okTrial({ sha: PRSHA, issue: 0, ...PRX })));
  assert.equal(await m.run(), "pre-fail");
  assert.equal(m.br.length, 0);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, PRSHA]);
  const c = m.hr.filter((r) => r.p === "/issues/760/comments");
  assert.equal(c.length, 1);
  assert.match(c[0].body.body, /\(기록 깨짐\)/);
  // (e) PR 번호가 문자열
  m = mocks(stOf(okTrial({ pr: "760", tree: "t-pr" })));
  assert.equal(await m.run(), "fail");
  assert.equal(m.br.length, 0);
  assert.equal(m.hr.filter((r) => /^\/issues\/760/.test(r.p ?? "")).length, 0);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, A]);
  // pr 760인데 tree 없음
  m = mocks(stOf(okTrial({ pr: 760 })));
  assert.equal(await m.run(), "pre-fail");
  assert.equal(m.br.length, 0);
  assert.equal(m.hr.filter((r) => r.p === "/issues/760/comments").length, 1);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, A]);
  // pr 760인데 tree가 숫자·빈 문자열 (같은 종류)
  for (const tree of ["", 5]) {
    m = mocks(stOf(okTrial({ pr: 760, tree })));
    assert.equal(await m.run(), "pre-fail", String(tree));
    assert.equal(m.br.length, 0);
    assert.equal(m.hr.filter((r) => r.p === "/issues/760/comments").length, 1);
    [s] = m.saved();
    assert.ok(!("trial" in s));
    assert.deepEqual(s.failed, [B, A]);
  }
  // pr 키만 유실(tree만 남음)
  m = mocks(stOf(okTrial({ tree: "t-pr" })));
  assert.equal(await m.run(), "fail");
  assert.equal(m.br.length, 0);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, A]);
  // (g) 시험장 조회가 던져도 깨진 시각이면 던지지 않고, 시험장 요청 0회, 저장까지 끝남
  const boom = () => { throw Object.assign(new Error("HTTP 500"), { status: 500 }); };
  m = mocks(stOf(okTrial({ startedAt: "어제" })), { boxGet: boom });
  assert.equal(await m.run(), "fail");
  assert.equal(m.br.length, 0);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, A]);
  // (g) 같은 종류: 미리 시험의 깨진 시각, 깨진 번호
  m = mocks(stOf(okTrial({ startedAt: null, ...PRX })), { boxGet: boom });
  assert.equal(await m.run(), "pre-fail");
  assert.equal(m.br.length, 0);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, A]);
  m = mocks(stOf(okTrial({ issue: 0 })), { boxGet: boom });
  assert.equal(await m.run(), "fail");
  assert.equal(m.br.length, 0);
  [s] = m.saved();
  assert.ok(!("trial" in s));
  assert.deepEqual(s.failed, [B, A]);
});

test("canary tick: 멀쩡한 시험은 시험장을 조회", async () => {
  const body = `계획\n${stateMarker({ v: 1, status: "reviewing" })}`;
  const m = mocks(stOf(okTrial({ startedAt: ago(40) })), {
    boxGet: (p) => p === "/issues/7" ? { state: "open", labels: [], body }
      : p === "/contents/.github/workflows/orchestrator.yml" ? { content: Buffer.from("uses: x@engine-canary").toString("base64") } : null,
  });
  assert.equal(await m.run(), "wait");
  assert.equal(m.br.filter((r) => r.p === "/issues/7").length, 1);
  assert.equal(m.br.filter((r) => r.p === "/contents/.github/workflows/orchestrator.yml").length, 1);
});

test("canary tick: pass-tree 끝까지", async () => {
  const trees = { truncated: false, tree: [
    { type: "blob", mode: "100644", path: "scripts/orch/main.mjs", sha: "1".repeat(40) },
    { type: "blob", mode: "100644", path: "README.md", sha: "2".repeat(40) },
  ] };
  const T = engineTree(trees);
  assert.match(T, /^[0-9a-f]{16}$/);
  for (const [issue, want] of [[{ toString: null }, "시험장 번호 없음"], [900, "o/box#900"]]) {
    const m = mocks({ failed: [], pre: [{ sha: PRSHA, pr: 760, tree: T, issue, v: 2 }] }, {
      hubRoutes: {
        "/git/ref/heads/engine-stable": { object: { sha: B } },
        [`/compare/${B}...${A}`]: { status: "ahead", files: [{ filename: "scripts/orch/main.mjs" }] },
        [`/git/trees/${A}?recursive=1`]: trees,
      },
      boxGet: (p) => {
        if (p !== "/contents/.github/workflows/orchestrator.yml") throw new Error(`box 허용 안 됨: ${p}`);
        return { content: Buffer.from("uses: x@engine-canary").toString("base64") };
      },
    });
    assert.equal(await m.run(), "pass-tree");
    assert.equal(m.br.length, 1);
    const p = m.hr.filter((r) => r.m === "patch" && r.p === "/git/refs/heads/engine-stable");
    assert.equal(p.length, 1);
    assert.deepEqual(p[0].body, { sha: A, force: false });
    const [s] = m.saved();
    assert.equal(s.passed, A);
    assert.equal(s.pre.length, 1);
    const cm = m.hr.filter((r) => r.m === "post" && r.p === "/issues/1/comments");
    assert.equal(cm.length, 1);
    assert.ok(cm[0].body.body.includes(want), cm[0].body.body);
    assert.doesNotMatch(cm[0].body.body, /undefined|\[object/);
  }
});

// ---- 2.146.0 주간 잠금 중 카나리. 12-20 11:04 KST: 7일 사용량 60% = 잠금 60% → 시험장 계획도 '대기'로 멈춤.
// 전에는 그래도 시험을 열어 2시간 뒤 '[canary] 중단'(엔진 탓처럼 보이는 알림)으로 끝났다.
const LOCK = "Claude 주간 사용량 잠금(지금 60% ≥ 잠금 60%) — 상황판에서 잠금 %를 올리거나 12/25 00:00(한국시간) 주간 초기화 때 풀림";

test("주간 잠금 카나리(2.146.0): 잠금 중엔 새 시험·미리 시험을 열지 않고 미룸, 안 잠기면 그대로", () => {
  const base = { st: { failed: [] }, mainSha: A, changed: ["scripts/orch/main.mjs"], ready: true, nowMs: NOW };
  assert.equal(decide(base).action, "start");
  const d = decide({ ...base, locked: LOCK });
  assert.equal(d.action, "lock-wait");
  assert.equal(d.sha, A);
  assert.match(d.reason, /주간 사용량 잠금/);
  const cand = { sha: B, pr: 777, tree: "t-pr" };
  assert.equal(decide({ ...base, changed: [], candidate: cand, mainTree: "t-main" }).action, "pre-start");
  assert.deepEqual(decide({ ...base, changed: [], candidate: cand, mainTree: "t-main", locked: LOCK }).action, "lock-wait");
  assert.equal(decide({ ...base, changed: [], locked: LOCK }).action, "idle", "옮길 엔진이 없으면 잠금과 무관");
  assert.equal(decide({ ...base, ready: false, locked: LOCK }).action, "not-ready", "시험장 준비 전 안내가 먼저");
  assert.equal(followNext("lock-wait", NOW, NOW + 60_000), null, "잠금 중엔 15초마다 지켜보지 않음");
});

test("주간 잠금 카나리(2.146.0): 진행 중 시험장 계획이 주간 잠금으로 대기면 2시간 제한으로 실패 처리하지 않음", () => {
  const held = (reason) => ({ state: { status: "implementing", held: { mode: "implement", reason } }, labels: ["orch:run"], open: true });
  const st = stOf(okTrial({ startedAt: ago(TIMEOUT_MIN + 30) }));
  assert.equal(decide({ st, mainSha: A, changed: [], sandbox: held(LOCK), ready: true, nowMs: NOW }).action, "wait");
  assert.equal(decide({ st, mainSha: A, changed: [], sandbox: held("Opus OFF"), ready: true, nowMs: NOW }).action, "fail", "다른 이유의 대기는 예전처럼 2시간 뒤 실패");
  const pre = stOf(okTrial({ startedAt: ago(TIMEOUT_MIN + 30), pr: 760, tree: "t" }));
  assert.equal(decide({ st: pre, mainSha: A, changed: [], sandbox: held(LOCK), ready: true, nowMs: NOW }).action, "wait", "미리 시험도 같음");
});

test("주간 잠금 카나리(2.146.0): tick이 잠금을 읽어 시험장에 계획을 열지 않고 기록에 한 번만 알림, 읽기 실패면 예전처럼 시작", async () => {
  const routes = { "/git/ref/heads/engine-stable": { object: { sha: B } }, [`/compare/${B}...${A}`]: { status: "ahead", files: [{ filename: "scripts/orch/main.mjs" }] },
    [`/git/trees/${A}?recursive=1`]: { truncated: false, tree: [] }, "/git/ref/heads/engine-canary": { object: { sha: B } } };
  const boxGet = (p) => (p === "/contents/.github/workflows/orchestrator.yml" ? { content: Buffer.from("uses: x@engine-canary").toString("base64") } : null);
  let m = mocks({ failed: [] }, { hubRoutes: routes, boxGet, readLock: async () => ({ lock: LOCK }) });
  assert.equal(await m.run(), "lock-wait");
  assert.equal(m.br.filter((r) => r.m === "post" && r.p === "/issues").length, 0, "시험장 계획 안 엶");
  assert.equal(m.hr.filter((r) => r.p.startsWith("/git/refs/heads/engine-canary")).length, 0, "engine-canary도 안 옮김");
  let [s] = m.saved();
  assert.equal(s.lockWait, A);
  assert.equal(m.hr.filter((r) => r.m === "post" && r.p === "/issues/1/comments").length, 1);
  m = mocks({ failed: [], lockWait: A }, { hubRoutes: routes, boxGet, readLock: async () => ({ lock: LOCK }) });
  assert.equal(await m.run(), "lock-wait");
  assert.equal(m.hr.filter((r) => r.m === "post" && r.p === "/issues/1/comments").length, 0, "같은 커밋은 다시 안 알림");
  m = mocks({ failed: [], lockWait: A }, { hubRoutes: routes, boxGet, readLock: async () => { throw new Error("502"); } });
  assert.equal(await m.run(), "start", "읽기 실패는 안 잠김(엔진과 같음)");
  [s] = m.saved();
  assert.ok(!("lockWait" in s), "시작하면 미룸 표시를 지움");
  assert.equal(s.trial.sha, A);
});

// ---- 2.147.0 동시 실행 값은 정수 2~4만 통과
const NOKEY = { state: { status: "done" }, labels: [], open: false };
const PAR_OK = [2, 3, 4];
const PAR_BAD = ["2", "3", [2], 2.5, 5, 100, 0, 1, -2, null, NaN, Infinity, true, {}];
const preDec = (sandbox) => decide({ st: stOf(okTrial({ pr: 760, tree: "t" })), mainSha: B, changed: [], sandbox, ready: true, nowMs: NOW }).action;

test("canary parallelOk: decide 표 — 정수 2~4만 통과", () => {
  assert.equal(PARALLEL_MAX, 4);
  for (const v of PAR_OK) {
    assert.equal(parallelOk(v), true, String(v));
    assert.equal(dec(okTrial(), done(v)).action, "pass", String(v));
    assert.equal(preDec(done(v)), "pre-pass", `pre ${v}`);
  }
  for (const v of PAR_BAD) {
    assert.equal(parallelOk(v), false, String(v));
    assert.equal(dec(okTrial(), done(v)).action, "fail", String(v));
    assert.equal(preDec(done(v)), "pre-fail", `pre ${String(v)}`);
  }
  assert.equal(parallelOk(undefined), false);
  assert.equal(dec(okTrial(), NOKEY).action, "fail", "키 없음");
  assert.match(dec(okTrial(), NOKEY).reason, /동시 실행 없이/);
  assert.equal(preDec(NOKEY), "pre-fail", "키 없음 미리 시험");
  assert.match(dec(okTrial(), done(1)).reason, /동시 실행 없이/);
  assert.match(dec(okTrial(), done(null)).reason, /동시 실행 없이/);
  assert.match(dec(okTrial(), done("2")).reason, /동시 실행 값이 정수 2~4가 아님\("2"\)/);
  assert.match(dec(okTrial(), done(5)).reason, /#7의 동시 실행 값이 정수 2~4가 아님\(5\)/);
  assert.ok(dec(okTrial(), done("x".repeat(100))).reason.length < 120);
});

test("canary parallelOk: 원문 — parallel >= 2 비교가 없음", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./canary.mjs", import.meta.url), "utf8");
  assert.equal(src.split("parallel >= 2").length - 1, 0);
  assert.ok(src.includes("parallelOk(sandbox.state.parallel)"));
});

const OLD_PASSED = "c".repeat(40);
const parTick = (parallel, trial = okTrial({ startedAt: ago(40) }), passed) => mocks(passed ? { ...stOf(trial), passed } : stOf(trial), {
  boxGet: (p) => p === `/issues/${trial.issue}` ? { state: "closed", labels: [], body: `계획\n${stateMarker({ v: 1, status: "done", parallel })}` }
    : p === "/contents/.github/workflows/orchestrator.yml" ? { content: Buffer.from("uses: x@engine-canary").toString("base64") } : null,
});
const stablePatch = (hr) => hr.filter((r) => r.m === "patch" && r.p === "/git/refs/heads/engine-stable");

test("canary parallelOk: tick — 형식 틀린 값(배열·객체·참거짓·NaN)도 fail, 옮기지 않음", async () => {
  for (const v of [[2], {}, true, NaN, 2.5, 5, 0]) {
    const m = parTick(v);
    assert.equal(await m.run(), "fail", JSON.stringify(v));
    assert.equal(stablePatch(m.hr).length, 0, JSON.stringify(v));
    assert.equal(failIssues(m.hr).length, 1, JSON.stringify(v));
    assert.equal(m.saved()[0].failed.at(-1), A);
  }
});

test("canary parallelOk: tick — 문자열 값은 fail, 2는 pass", async () => {
  let m = parTick("2");
  assert.equal(await m.run(), "fail");
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(m.hr.filter((r) => r.m === "post" && r.p === "/git/refs").length, 0);
  assert.equal(failIssues(m.hr).length, 1);
  const [s] = m.saved();
  assert.equal(s.failed.at(-1), A);
  assert.notEqual(s.passed, A);
  m = parTick(2);
  assert.equal(await m.run(), "pass");
  assert.equal(stablePatch(m.hr).length, 1);
  assert.equal(failIssues(m.hr).length, 0);
});

test("canary parallelOk: tick — 실패해도 이전 passed 보존", async () => {
  for (const v of ["2", [2], {}, true, NaN, 2.5, 5, 0, null]) {
    const m = parTick(v, undefined, OLD_PASSED);
    assert.equal(await m.run(), "fail", JSON.stringify(v));
    const s = m.saved().at(-1);
    assert.equal(s.passed, OLD_PASSED, `일반 ${JSON.stringify(v)}`);
    assert.equal(s.failed.at(-1), A);
  }
  const m = parTick(5, okTrial({ sha: PRSHA, startedAt: ago(40), pr: 760, tree: "t-pr" }), OLD_PASSED);
  assert.equal(await m.run(), "pre-fail");
  const s = m.saved().at(-1);
  assert.equal(s.passed, OLD_PASSED, "미리 시험");
  assert.ok(!(s.pre ?? []).some((p) => p.sha === PRSHA));
});

// ---- 2.147.0 Step 2: compare 목록을 믿을 수 있을 때만 '엔진 변경'을 센다 + 대체 판정용 엄격 지문
const ENG = "scripts/orch/main.mjs";
const many = (n) => Array.from({ length: n }, (_, i) => ({ filename: `docs/f${i}.md`, status: "modified" }));

test("canary compareEngineChange: 경우 표 1)~7)", () => {
  const un = (reason) => ({ trusted: false, reason });
  const ok = (changed) => ({ trusted: true, changed });
  const cases = [
    // 1) 객체 아님
    ["null", null, un("응답 형식")],
    ["배열", [], un("응답 형식")],
    ["문자열", "ahead", un("응답 형식")],
    // 2) diverged·behind — 목록 검사보다 먼저(files가 깨져 있어도)
    ["diverged", { status: "diverged", files: [null] }, ok(["(engine-stable가 main 뒤가 아님: diverged)"])],
    ["behind", { status: "behind" }, ok(["(engine-stable가 main 뒤가 아님: behind)"])],
    // 3) 그 밖의 상태
    ["상태 키 없음", { files: [] }, un("비교 상태")],
    ["상태 빈 값", { status: "", files: [] }, un("비교 상태")],
    ["상태 숫자", { status: 1, files: [] }, un("비교 상태")],
    ["상태 weird", { status: "weird", files: [] }, un("비교 상태")],
    // 4) files 없음·배열 아님
    ["files 없음", { status: "ahead" }, un("파일 목록 없음")],
    ["files 객체", { status: "ahead", files: { filename: ENG } }, un("파일 목록 없음")],
    ["files null", { status: "identical", files: null }, un("파일 목록 없음")],
    // 5) 깨진 항목
    ["null 항목", { status: "ahead", files: [{ filename: ENG }, null] }, un("파일 항목 깨짐")],
    ["filename 없음", { status: "ahead", files: [{ status: "modified" }] }, un("파일 항목 깨짐")],
    ["filename 빈 값", { status: "ahead", files: [{ filename: "" }] }, un("파일 항목 깨짐")],
    ["filename 숫자", { status: "ahead", files: [{ filename: 5 }] }, un("파일 항목 깨짐")],
    ["renamed인데 previous 없음", { status: "ahead", files: [{ filename: "scripts/x.mjs", status: "renamed" }] }, un("파일 항목 깨짐")],
    // 6) 상한
    ["300개", { status: "ahead", files: many(300) }, un("파일 목록 300개 상한 — 잘렸을 수 있음")],
    ["301개", { status: "ahead", files: many(301) }, un("파일 목록 300개 상한 — 잘렸을 수 있음")],
    ["299개", { status: "ahead", files: many(299) }, ok([])],
    ["299개 + 엔진", { status: "ahead", files: [...many(298), { filename: ENG }] }, ok([ENG])],
    // 7) 정상
    ["엔진 수정", { status: "ahead", files: [{ filename: ENG, status: "modified" }, { filename: "src/a.ts" }] }, ok([ENG])],
    ["삭제된 엔진 파일", { status: "ahead", files: [{ filename: ".github/actions/x/action.yml", status: "removed" }] }, ok([".github/actions/x/action.yml"])],
    ["rename 옛 경로만 엔진", { status: "ahead", files: [{ filename: "scripts/x.mjs", previous_filename: "scripts/orch/x.mjs", status: "renamed" }] }, ok(["scripts/orch/x.mjs"])],
    ["rename 새 경로만 엔진", { status: "ahead", files: [{ filename: "scripts/orch/x.mjs", previous_filename: "scripts/x.mjs", status: "renamed" }] }, ok(["scripts/orch/x.mjs"])],
    ["중복 제거", { status: "ahead", files: [{ filename: ENG, previous_filename: ENG, status: "renamed" }, { filename: ENG }] }, ok([ENG])],
    ["엔진 아닌 파일만", { status: "ahead", files: [{ filename: "src/a.ts" }, { filename: "docs/b.md", status: "removed" }] }, ok([])],
    ["빈 배열", { status: "identical", files: [] }, ok([])],
  ];
  for (const [name, cmp, want] of cases) assert.deepEqual(compareEngineChange(cmp), want, name);
  assert.deepEqual(compareEngineChange({ status: "behind" }, "stable-x"), ok(["(stable-x가 main 뒤가 아님: behind)"]), "stableRef 인자");
});

test("canary compareEngineChange: 원문 — deploy-verify 함수를 쓰고 cmp.files ?? []가 없음", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./canary.mjs", import.meta.url), "utf8");
  assert.match(src, /import \{[^}]*\bchangedPaths\b[^}]*\} from "\.\/deploy-verify\.mjs"/);
  assert.match(src, /import \{[^}]*\bfileEntriesOk\b[^}]*\} from "\.\/deploy-verify\.mjs"/);
  assert.match(src, /import \{[^}]*\bCOMPARE_FILES_CAP\b[^}]*\} from "\.\/deploy-verify\.mjs"/);
  assert.equal(src.split("cmp.files ?? []").length - 1, 0);
  assert.ok(src.split("compareEngineChange(cmp").length - 1 >= 1, "tick이 compareEngineChange를 씀");
});

test("canary compareEngineChange: tick — 못 믿을 목록은 변경 없음이 아님", async () => {
  const run = async (cmp) => {
    const m = mocks({ failed: [] }, {
      hubRoutes: {
        "/git/ref/heads/engine-stable": { object: { sha: B } },
        [`/compare/${B}...${A}`]: cmp,
        "/git/ref/heads/engine-canary": { object: { sha: A } },
      },
      boxGet: () => null,   // 시험장 호출 파일 없음 → not-ready(시험장에 쓰지 않음)
    });
    const action = await m.run();
    assert.equal(m.hr.filter((r) => r.m === "patch" && r.p === "/git/refs/heads/engine-stable").length, 0);
    return action;
  };
  assert.equal(await run({ status: "ahead" }), "not-ready", "files 없음");
  assert.equal(await run({ status: "ahead", files: many(300) }), "not-ready", "300개 상한");
  assert.equal(await run({ status: "ahead", files: [null] }), "not-ready", "깨진 항목");
  assert.equal(await run({ status: "weird", files: [] }), "not-ready", "이상한 상태");
  assert.equal(await run({ status: "ahead", files: [{ filename: "src/a.ts" }] }), "idle", "믿을 수 있고 엔진 변경 없음");
});

test("canary engineTreeStrict: 깨진 응답은 null", () => {
  const blob = (path, o = {}) => ({ type: "blob", mode: "100644", path, sha: "1".repeat(40), ...o });
  const good = { truncated: false, tree: [blob(ENG), blob("README.md", { sha: "2".repeat(40) })] };
  assert.match(engineTreeStrict(good), /^[0-9a-f]{16}$/);
  assert.equal(engineTreeStrict(good), engineTree(good));
  const { truncated, ...noTrunc } = good;
  const cases = [
    ["tree null", null],
    ["tree 배열", [blob(ENG)]],
    ["truncated 키 없음", noTrunc],
    ["truncated true", { ...good, truncated: true }],
    ["truncated 문자열", { ...good, truncated: "false" }],
    ["tree.tree 배열 아님", { truncated: false, tree: { 0: blob(ENG) } }],
    ["tree.tree 없음", { truncated: false }],
    ["null 항목", { truncated: false, tree: [blob(ENG), null] }],
    ["배열 항목", { truncated: false, tree: [blob(ENG), []] }],
    ["path 빈 값", { truncated: false, tree: [blob(ENG), blob("")] }],
    ["path 숫자", { truncated: false, tree: [blob(ENG), blob(5)] }],
    ["엔진 mode 없음", { truncated: false, tree: [blob(ENG, { mode: undefined })] }],
    ["엔진 sha 없음", { truncated: false, tree: [blob(ENG, { sha: undefined })] }],
    ["엔진 파일 0개", { truncated: false, tree: [blob("README.md"), { type: "tree", path: "scripts/orch", mode: "040000", sha: "3".repeat(40) }] }],
    ["빈 목록", { truncated: false, tree: [] }],
  ];
  for (const [name, t] of cases) assert.equal(engineTreeStrict(t), null, name);
  // 같은 엔진 항목이 양쪽 모두 mode(sha)가 빠짐 → 둘 다 null이라 '같음'으로 못 씀(engineTree는 같은 값을 냄)
  for (const k of ["mode", "sha"]) {
    const x = { truncated: false, tree: [blob(ENG, { [k]: undefined }), blob("README.md")] };
    const y = { truncated: false, tree: [blob(ENG, { [k]: undefined }), blob("docs/a.md")] };
    assert.equal(engineTree(x), engineTree(y), `engineTree는 ${k} 빠진 두 응답을 같다고 봄`);
    assert.equal(engineTreeStrict(x), null, k);
    assert.equal(engineTreeStrict(y), null, k);
  }
});

test("canary engineTreeStrict: type·mode·sha 형식이 틀리면 전체 null", () => {
  const blob = (path, o = {}) => ({ type: "blob", mode: "100644", path, sha: "1".repeat(40), ...o });
  // (i) 엔진 경로인데 type 'blbo' — engineTree는 조용히 빼고 값을 내지만 엄격판은 null
  const typo = { truncated: false, tree: [blob(ENG), blob("scripts/orch/core.mjs", { type: "blbo" })] };
  assert.match(engineTree(typo), /^[0-9a-f]{16}$/, "engineTree는 값을 냄");
  assert.equal(engineTree(typo), engineTree({ truncated: false, tree: [blob(ENG)] }), "engineTree는 틀린 항목을 빼서 지문이 같아짐");
  assert.equal(engineTreeStrict(typo), null, "엄격판만 null");
  // (ii) 엔진 아닌 경로에 'blbo'
  assert.equal(engineTreeStrict({ truncated: false, tree: [blob(ENG), blob("README.md", { type: "blbo" })] }), null, "비엔진 blbo");
  // (iii) type이 숫자·null·배열·빈 값·대문자
  for (const type of [1, null, ["blob"], "", "Blob", undefined]) {
    assert.equal(engineTreeStrict({ truncated: false, tree: [blob(ENG), blob("README.md", { type })] }), null, `type ${JSON.stringify(type)}`);
  }
  // (iv) 엔진 blob의 mode·sha 형식
  const bad = [
    ["mode 배열", { mode: ["100644"] }], ["mode 숫자", { mode: 100644 }], ["mode 5자", { mode: "10064" }], ["mode 8 포함", { mode: "100648" }],
    ["sha 배열", { sha: ["1".repeat(40)] }], ["sha 숫자", { sha: 1111111111 }], ["sha 대문자", { sha: "A".repeat(40) }], ["sha 39자", { sha: "1".repeat(39) }],
  ];
  for (const [name, o] of bad) assert.equal(engineTreeStrict({ truncated: false, tree: [blob(ENG, o)] }), null, name);
  // 엔진 아닌 blob의 mode·sha는 지문에 안 들어가므로 따지지 않음
  const plain = { truncated: false, tree: [blob(ENG), blob("README.md", { mode: 1, sha: "x" })] };
  assert.equal(engineTreeStrict(plain), engineTree(plain));
  // (v) type 'tree'·'commit'이 섞인 정상 응답은 통과, 순서 무관
  const mixed = { truncated: false, tree: [
    { type: "tree", path: "scripts/orch", mode: "040000", sha: "3".repeat(40) },
    blob(ENG), blob(".github/workflows/engine-x.yml", { sha: "4".repeat(40) }),
    { type: "commit", path: "vendor/sub", mode: "160000", sha: "5".repeat(40) },
  ] };
  assert.match(engineTreeStrict(mixed), /^[0-9a-f]{16}$/);
  assert.equal(engineTreeStrict(mixed), engineTree(mixed));
  assert.equal(engineTreeStrict({ ...mixed, tree: [...mixed.tree].reverse() }), engineTreeStrict(mixed), "순서 무관");
});

test("canary parallelOk: tick — 미리 시험 parallel 5는 pre-fail", async () => {
  const m = parTick(5, okTrial({ sha: PRSHA, startedAt: ago(40), pr: 760, tree: "t-pr" }));
  assert.equal(await m.run(), "pre-fail");
  assert.equal(stablePatch(m.hr).length, 0);
  const [s] = m.saved();
  assert.ok(!(s.pre ?? []).some((p) => p.sha === PRSHA));
  assert.equal(s.failed.at(-1), PRSHA);
});

// ---- 2.147.0 Step 3: tick — 믿을 수 없는 compare 목록은 엔진 지문(engineTreeStrict) 대조, 모르면 시험 시작
const NOROUTE = Symbol("라우트 없음");
const eBlob = (ch, o = {}) => ({ type: "blob", mode: "100644", path: ENG, sha: ch.repeat(40), ...o });
const tOf = (...entries) => ({ truncated: false, tree: entries });
const TREE_B = tOf(eBlob("1")), TREE_A = tOf(eBlob("2"));
const CALLER = "/contents/.github/workflows/orchestrator.yml";
const boxCaller = (ready) => (p) => {
  if (p !== CALLER) throw new Error(`box 허용 안 됨: ${p}`);
  return { content: Buffer.from(ready ? "uses: x@engine-canary" : "uses: x@engine-stable").toString("base64") };
};
/** 시작(start) 경로가 부르는 것을 모두 채운 모의. cmp·treeB·treeA가 NOROUTE면 그 라우트를 빼서 hub.get이 예외를 던진다. */
function uMocks({ cmp = { status: "ahead" }, treeB = TREE_B, treeA = TREE_A, st = { failed: [], pre: [] }, ready = true, readLock, boxGet = boxCaller(ready) } = {}) {
  const hubRoutes = { "/git/ref/heads/engine-stable": { object: { sha: B } }, "/git/ref/heads/engine-canary": null };
  if (cmp !== NOROUTE) hubRoutes[`/compare/${B}...${A}`] = cmp;
  if (treeB !== NOROUTE) hubRoutes[`/git/trees/${B}?recursive=1`] = treeB;
  if (treeA !== NOROUTE) hubRoutes[`/git/trees/${A}?recursive=1`] = treeA;
  return mocks(st, { hubRoutes, boxGet, ...(readLock ? { readLock } : {}) });
}
const treesReq = (hr, sha) => hr.filter((r) => r.m === "get" && r.p === `/git/trees/${sha}?recursive=1`).length;
const anyTreesReq = (hr) => hr.filter((r) => r.m === "get" && r.p.startsWith("/git/trees/")).length;
const refsPost = (hr) => hr.filter((r) => r.m === "post" && r.p === "/git/refs").length;
const refWrites = (hr) => hr.filter((r) => (r.m === "post" && r.p === "/git/refs") || (r.m === "patch" && r.p.startsWith("/git/refs/"))).length;
/** 잠금 중으로 답하며 호출 횟수를 세는 readLock. */
const lockCounter = () => { const c = { n: 0 }; c.fn = async () => { c.n++; return { lock: LOCK }; }; return c; };
const planPosts = (br) =>br.filter((r) => r.m === "post" && r.p === "/issues" && String(r.body?.title ?? "").startsWith("[plan] 엔진 카나리")).length;

test("canary tick 2.147.0: 못 믿을 목록 — 지문 다르면 start, 같으면 idle", async () => {
  // (a) files 키 없음 + 지문 다름 + 준비됨
  let m = uMocks();
  assert.equal(await m.run(), "start");
  assert.equal(refsPost(m.hr), 1);
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(planPosts(m.br), 1);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1, "A 트리는 대체 판정·mainTree가 같이 써도 1회");
  assert.equal(m.saved().at(-1).trial.sha, A);
  // (b) files 키 없음 + 지문 같음 (잠금 중이어도 잠금을 읽지 않음)
  const lk = lockCounter();
  m = uMocks({ treeB: TREE_A, readLock: lk.fn });
  assert.equal(await m.run(), "idle");
  assert.equal(lk.n, 0);
  assert.equal(refWrites(m.hr), 0);
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(planPosts(m.br), 0);
  assert.equal(m.saved().length, 0);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
});

test("canary tick 2.147.0: 300개 상한은 지문 대조, 299개는 믿고 트리 요청 없음", async () => {
  // (c) 300개(엔진 아닌 파일만) + 지문 다름
  let m = uMocks({ cmp: { status: "ahead", files: many(300) } });
  assert.equal(await m.run(), "start");
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(planPosts(m.br), 1);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
  // 300개 + 지문 같음은 idle(믿을 수 없어도 엔진이 같음을 확인)
  m = uMocks({ cmp: { status: "ahead", files: many(300) }, treeB: TREE_A });
  assert.equal(await m.run(), "idle");
  assert.equal(refWrites(m.hr), 0);
  assert.equal(planPosts(m.br), 0);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
  // (d) 299개(엔진 아닌 파일만) — 믿을 수 있는 목록, 트리 요청 0
  const lk = lockCounter();
  m = uMocks({ cmp: { status: "ahead", files: many(299) }, readLock: lk.fn });
  assert.equal(await m.run(), "idle");
  assert.equal(anyTreesReq(m.hr), 0);
  assert.equal(refWrites(m.hr), 0);
  assert.equal(planPosts(m.br), 0);
  assert.equal(lk.n, 0);
});

test("canary tick 2.147.0: rename·삭제로 직접 감지하면 stable 지문을 읽지 않음", async () => {
  // (e) rename 옛 경로가 엔진
  let m = uMocks({ cmp: { status: "ahead", files: [{ filename: "scripts/x.mjs", previous_filename: "scripts/orch/x.mjs", status: "renamed" }] } });
  assert.equal(await m.run(), "start");
  assert.equal(treesReq(m.hr, B), 0);
  assert.equal(treesReq(m.hr, A), 1, "기존 mainTree 계산 1회");
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(planPosts(m.br), 1);
  // (k) 삭제된 엔진 파일만
  m = uMocks({ cmp: { status: "ahead", files: [{ filename: ".github/actions/x/action.yml", status: "removed" }] } });
  assert.equal(await m.run(), "start");
  assert.equal(treesReq(m.hr, B), 0);
  assert.equal(treesReq(m.hr, A), 1, "기존 mainTree 계산 1회");
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(planPosts(m.br), 1);
});

test("canary tick 2.147.0: 지문 하나를 못 읽어도 start, 같은 트리는 한 번만 요청", async () => {
  // (f) B 지문 라우트 없음
  let m = uMocks({ treeB: NOROUTE });
  assert.equal(await m.run(), "start");
  assert.equal(treesReq(m.hr, A), 1);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(planPosts(m.br), 1);
  // (f2) A 지문 라우트 없음 — 실패한 main 지문을 mainTree 계산에서 다시 읽지 않음
  m = uMocks({ treeA: NOROUTE });
  assert.equal(await m.run(), "start");
  assert.equal(treesReq(m.hr, A), 1);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(planPosts(m.br), 1);
  // 둘 다 못 읽음(null === null)도 같음이 아님
  m = uMocks({ treeA: NOROUTE, treeB: NOROUTE });
  assert.equal(await m.run(), "start");
  assert.equal(treesReq(m.hr, A), 1);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(planPosts(m.br), 1);
});

test("canary tick 2.147.0: compare 예외는 잡지 않고 실패(ref·기록 쓰기 0)", async () => {
  // (g)
  const m = uMocks({ cmp: NOROUTE });
  await assert.rejects(m.run(), /hub 모의에 없음: \/compare\//);
  assert.equal(refWrites(m.hr), 0);
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(m.hr.filter((r) => r.p.startsWith("/git/refs")).length, 0);
  assert.equal(m.saved().length, 0);
  assert.equal(planPosts(m.br), 0);
  assert.equal(anyTreesReq(m.hr), 0, "compare 전·예외 뒤 트리 조회 없음");
  assert.equal(treesReq(m.hr, B), 0);
  assert.equal(treesReq(m.hr, A), 0);
});

test("canary tick 2.147.0: 양쪽이 같은 방식으로 깨진 응답은 같음으로 치지 않음", async () => {
  // (i) 양쪽에 똑같은 응답 — 옛 비교(engineTree)였으면 대부분 같은 지문
  const { truncated, ...noTrunc } = tOf(eBlob("1"));
  const broken = [
    ["엔진 mode 없음", tOf(eBlob("1", { mode: undefined }))],
    ["엔진 sha 없음", tOf(eBlob("1", { sha: undefined }))],
    ["truncated 키 없음", noTrunc],
    ["truncated true", { ...tOf(eBlob("1")), truncated: true }],
    ["엔진 파일 0개", tOf({ type: "blob", mode: "100644", path: "README.md", sha: "1".repeat(40) })],
  ];
  for (const [name, t] of broken) {
    const m = uMocks({ treeB: t, treeA: t });
    assert.equal(await m.run(), "start", name);
    assert.equal(stablePatch(m.hr).length, 0, name);
    assert.equal(treesReq(m.hr, A), 1, name);
    assert.equal(treesReq(m.hr, B), 1, name);
    assert.equal(refsPost(m.hr), 1, name);
    assert.equal(planPosts(m.br), 1, name);
  }
});

test("canary tick 2.147.0: 일부 항목이 지문에서 조용히 빠지는 응답도 start", async () => {
  // (i2) 정상 엔진 blob 하나 + 엔진 경로 항목 type 'blbo' — engineTree는 그 항목을 빼서 두 지문이 같아짐
  const typo = (ch) => tOf(eBlob("1"), { type: "blbo", mode: "100644", path: "scripts/orch/core.mjs", sha: ch.repeat(40) });
  assert.equal(engineTree(typo("3")), engineTree(typo("4")), "옛 engineTree였다면 같음(idle)");
  for (const [name, tb, ta] of [
    ["blbo sha 다름", typo("3"), typo("4")],
    ["blbo sha 같음", typo("3"), typo("3")],
    ["mode 배열", tOf(eBlob("1", { mode: ["100644"] })), tOf(eBlob("1", { mode: ["100644"] }))],
    ["sha 배열", tOf(eBlob("1", { sha: ["1".repeat(40)] })), tOf(eBlob("1", { sha: ["1".repeat(40)] }))],
  ]) {
    const m = uMocks({ treeB: tb, treeA: ta });
    assert.equal(await m.run(), "start", name);
    assert.equal(stablePatch(m.hr).length, 0, name);
    assert.equal(refsPost(m.hr), 1, name);
    assert.equal(planPosts(m.br), 1, name);
    assert.equal(treesReq(m.hr, B), 1, name);
    assert.equal(treesReq(m.hr, A), 1, name);
  }
});

test("canary tick 2.147.0: 깨진 항목이 든 트리 응답도 예외 없이 start, 트리 요청 1회", async () => {
  // Codex 지적: main 트리에 깨진 항목이 있으면 엄격 지문은 null인데 mainTree(engineTree) 계산이 예외를 던지던 회귀
  const bad = (o) => ({ ...eBlob("2"), ...o });
  const weird = { toString: null };
  const cases = [
    ["null 항목", tOf(eBlob("2"), null)],
    ["문자열 항목", tOf(eBlob("2"), "x")],
    ["숫자 항목", tOf(eBlob("2"), 42)],
    ["mode {toString:null}", tOf(bad({ mode: weird }))],
    ["sha {toString:null}", tOf(bad({ sha: weird }))],
    ["path {toString:null}", tOf(bad({ path: weird }))],
  ];
  for (const [name, t] of cases) {
    // main(A)쪽만 깨짐, 양쪽 똑같이 깨짐, stable(B)쪽만 깨짐
    for (const [side, treeB, treeA] of [["A만", TREE_B, t], ["양쪽", t, t], ["B만", t, TREE_A]]) {
      const label = `${name} — ${side}`;
      const m = uMocks({ treeB, treeA });
      assert.equal(await m.run(), "start", label);
      assert.equal(stablePatch(m.hr).length, 0, label);
      assert.equal(refsPost(m.hr), 1, label);
      assert.equal(planPosts(m.br), 1, label);
      assert.equal(treesReq(m.hr, B), 1, label);
      assert.equal(treesReq(m.hr, A), 1, label);
    }
  }
});

test("canary tick 2.147.0: 못 믿을 목록은 pass-tree·실패 이력·준비 전 규칙을 따름", async () => {
  // (l) st.pre에 main 지문(engineTree)과 같은 항목이 있어도 '('로 시작하므로 pass-tree 아님
  const mainT = engineTree(TREE_A);
  let m = uMocks({ st: { failed: [], pre: [{ sha: PRSHA, pr: 760, tree: mainT, issue: 900, v: 2 }] } });
  assert.equal(await m.run(), "start");
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(planPosts(m.br), 1);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
  // (m) 실패 이력 — 잠금 중이어도 잠금을 읽지 않음
  let lk = lockCounter();
  m = uMocks({ st: { failed: [A], pre: [] }, readLock: lk.fn });
  assert.equal(await m.run(), "idle");
  assert.equal(lk.n, 0);
  assert.equal(refWrites(m.hr), 0);
  assert.equal(planPosts(m.br), 0);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
  // (m) 준비 전 — engine-canary는 두고 시험 계획은 안 엶(시험을 새로 열 차례가 아니므로 잠금도 안 읽음)
  lk = lockCounter();
  m = uMocks({ ready: false, readLock: lk.fn });
  assert.equal(await m.run(), "not-ready");
  assert.equal(lk.n, 0);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(planPosts(m.br), 0);
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
});

test("canary tick 2.147.0: 주간 잠금 — 못 믿을 목록·지문 다름이면 lock-wait, 지문 같으면 잠금 안 읽음", async () => {
  // (n)
  let calls = 0;
  let m = uMocks({ readLock: async () => { calls++; return { lock: LOCK }; } });
  assert.equal(await m.run(), "lock-wait");
  assert.equal(calls, 1);
  assert.equal(refWrites(m.hr), 0);
  assert.equal(planPosts(m.br), 0);
  assert.equal(m.saved().at(-1).lockWait, A);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
  // 읽기 예외는 안 잠김
  m = uMocks({ readLock: async () => { throw new Error("502"); } });
  assert.equal(await m.run(), "start");
  assert.equal(planPosts(m.br), 1);
  assert.equal(refsPost(m.hr), 1);
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
  // 지문 같음 + 잠금 중 → 잠금을 읽지 않고 idle
  calls = 0;
  m = uMocks({ treeB: TREE_A, readLock: async () => { calls++; return { lock: LOCK }; } });
  assert.equal(await m.run(), "idle");
  assert.equal(calls, 0);
  assert.equal(refWrites(m.hr), 0);
  assert.equal(treesReq(m.hr, B), 1);
  assert.equal(treesReq(m.hr, A), 1);
  // 실패 이력으로 idle + 잠금 중 → 잠금을 읽지 않음
  m = uMocks({ st: { failed: [A], pre: [] }, readLock: async () => { calls++; return { lock: LOCK }; } });
  assert.equal(await m.run(), "idle");
  assert.equal(calls, 0);
});

// ---- 2.146.4 Step 1: treeOf는 엄격 지문, 옛 기록(v 없음)은 재사용하지 않음
const e4 = (path, ch, o = {}) => ({ type: "blob", mode: "100644", path, sha: ch.repeat(40), ...o });
const TN = { truncated: false, tree: [e4("scripts/orch/main.mjs", "1"), e4(".github/workflows/engine-x.yml", "3"), e4("README.md", "4")] };
const TNM = { truncated: false, tree: [e4("scripts/orch/main.mjs", "2"), e4(".github/workflows/engine-x.yml", "3"), e4("README.md", "4")] };
const TNFP = engineTree(TN);
const typoItem = { path: "scripts/orch/extra.mjs", type: "blbo", mode: "100644", sha: "5".repeat(40) };
const preV2 = (o = {}) => ({ sha: PRSHA, pr: 760, tree: TNFP, issue: 900, v: 2, ...o });
const noV = (p) => { const { v, ...r } = p; return r; };
const without = (t, k) => { const { [k]: _x, ...r } = t; return r; };
const commentsOf = (hr) => hr.filter((r) => r.m === "post" && r.p === "/issues/1/comments").map((r) => r.body.body);

/** main 지문 경우: stable=B, compare는 믿을 수 있는 목록, main(A) 트리만 바꿔 끼움. */
const mainCase = ({ treeA = TN, pre = [preV2()], ready = true, trial } = {}) => mocks(trial ? { failed: [], trial } : { failed: [], pre }, {
  hubRoutes: {
    "/git/ref/heads/engine-stable": { object: { sha: B } },
    [`/compare/${B}...${A}`]: { status: "ahead", files: [{ filename: "scripts/orch/main.mjs" }] },
    ...(treeA === NOROUTE ? {} : { [`/git/trees/${A}?recursive=1`]: treeA }),
    "/git/ref/heads/engine-canary": null,
  },
  boxGet: (p) => p === "/issues/900" ? { state: "closed", labels: [], body: `계획\n${stateMarker({ v: 1, status: "done", parallel: 2 })}` } : boxCaller(ready)(p),
});
/** 후보 PR 경우: stable=main(A)이라 옮길 엔진 없음, 후보 head(PRSHA)와 main 트리를 바꿔 끼움. */
const candCase = ({ treeMain = TNM, treeCand = TN, st = { failed: [], pre: [] }, ready = true, boxGet = boxCaller(ready) } = {}) => mocks(st, {
  candidate: { sha: PRSHA, pr: 760 },
  hubRoutes: {
    "/pulls/760": { state: "open", head: { sha: PRSHA, repo: { full_name: REG.hub } } },
    ...(treeMain === NOROUTE ? {} : { [`/git/trees/${A}?recursive=1`]: treeMain }),
    ...(treeCand === NOROUTE ? {} : { [`/git/trees/${PRSHA}?recursive=1`]: treeCand }),
    "/git/ref/heads/engine-canary": null,
  },
  boxGet,
});

test("canary tick 2.146.4: main 지문 경우 표 — 정상만 pass-tree, 믿을 수 없는 트리는 start", async () => {
  // (a)
  let m = mainCase();
  assert.equal(await m.run(), "pass-tree");
  assert.equal(stablePatch(m.hr).length, 1);
  assert.equal(treesReq(m.hr, A), 1);
  // (d) 전제: 옛 engineTree는 오타 항목을 빼서 정상과 같은 지문(옛 코드면 pass-tree였음)
  const typoTree = { ...TN, tree: [...TN.tree, typoItem] };
  const noType = { ...TN, tree: [...TN.tree, without(typoItem, "type")] };
  assert.equal(engineTree(typoTree), engineTree(TN));
  assert.equal(engineTree(noType), engineTree(TN));
  const cases = [
    ["(b) truncated 키 없음", without(TN, "truncated")],
    ["(c) truncated true", { ...TN, truncated: true }],
    ["(d) type 오타", typoTree],
    ["(d) type 없음", noType],
    ["(e) mode abc", { ...TN, tree: [e4("scripts/orch/main.mjs", "1", { mode: "abc" }), ...TN.tree.slice(1)] }],
    ["(e) sha 깨짐", { ...TN, tree: [e4("scripts/orch/main.mjs", "1", { sha: "zz" }), ...TN.tree.slice(1)] }],
    ["(f) null 항목", { ...TN, tree: [...TN.tree, null] }],
    ["(g) 요청 예외", NOROUTE],
  ];
  for (const [name, treeA] of cases) {
    m = mainCase({ treeA });
    assert.equal(await m.run(), "start", name);
    assert.equal(stablePatch(m.hr).length, 0, name);
    assert.equal(planPosts(m.br), 1, name);
    assert.equal(treesReq(m.hr, A), 1, `${name} (h)`);   // (h)
  }
  // (i) 깨진 트리 + 시험장 준비 전
  m = mainCase({ treeA: without(TN, "truncated"), ready: false });
  assert.equal(await m.run(), "not-ready");
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(planPosts(m.br), 0);
});

test("canary tick 2.146.4: 옛 기록은 재사용하지 않음 — v 없는 pre, 옛 오타 지문", async () => {
  // (m)
  let m = mainCase({ pre: [noV(preV2())] });
  assert.equal(await m.run(), "start");
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(planPosts(m.br), 1);
  // (n) 오타 항목이 든 옛 트리의 engineTree가 정상 main의 엄격 지문과 우연히 같음
  const TX = { ...TN, tree: [...TN.tree, typoItem] };
  assert.equal(engineTree(TX), engineTreeStrict(TN));
  m = mainCase({ pre: [{ sha: PRSHA, pr: 760, tree: engineTree(TX), issue: 900 }] });
  assert.equal(await m.run(), "start");
  assert.equal(stablePatch(m.hr).length, 0);
  assert.equal(planPosts(m.br), 1);
});

test("canary tick 2.146.4: 진행 중 trial 지문 버전 — 옛 trial은 v 없는 pre·다시 시험 문구, v:2는 바로 옮김 문구", async () => {
  const trial = (o = {}) => ({ sha: PRSHA, issue: 900, startedAt: ago(10), kicks: 0, pr: 760, tree: TNFP, ...o });
  // (o) 옛 trial(v 없음)
  let m = mainCase({ trial: trial() });
  assert.equal(await m.run(), "pre-pass");
  let [s] = m.saved();
  assert.equal(s.pre.length, 1);
  assert.ok(!("v" in s.pre[0]));
  let cm = commentsOf(m.hr);
  assert.equal(cm.length, 1);
  assert.match(cm[0], /다시 시험합니다/);
  assert.doesNotMatch(cm[0], /바로/);
  m = mainCase({ pre: s.pre });
  assert.equal(await m.run(), "start");
  assert.equal(stablePatch(m.hr).length, 0);
  // (p) v:2 trial
  m = mainCase({ trial: trial({ v: 2 }) });
  assert.equal(await m.run(), "pre-pass");
  [s] = m.saved();
  assert.equal(s.pre[0].v, 2);
  cm = commentsOf(m.hr);
  assert.match(cm[0], /합친 뒤 main 엔진이 같으면 바로/);
  assert.doesNotMatch(cm[0], /다시 시험합니다/);
  m = mainCase({ pre: s.pre });
  assert.equal(await m.run(), "pass-tree");
  assert.equal(stablePatch(m.hr).length, 1);
});

test("canary tick 2.146.4: decide·readCanary 지문 버전 — v 없는 pre는 다시 미리 시험, v:2는 idle, readCanary는 v를 보존", () => {
  const base = { st: { failed: [] }, mainSha: MAIN1, changed: [], sandbox: null, ready: true, nowMs: T0, mainTree: "t-main", candidate: cand };
  const p = { sha: PRSHA, pr: 760, tree: "t-pr" };
  assert.equal(decide({ ...base, st: { failed: [], pre: [p] } }).action, "pre-start");   // (q)
  assert.equal(decide({ ...base, st: { failed: [], pre: [{ ...p, v: 2 }] } }).action, "idle");
  const rd = readCanary(canaryMarker({ failed: [], pre: [{ ...p, v: 2 }, p] }));   // (r)
  assert.equal(rd.pre[0].v, 2);
  assert.ok(!("v" in rd.pre[1]));
});

test("canary tick 2.146.4: 구·신 항목 공존 — v:2 항목만 쓰고 통과 안내도 신버전에서", async () => {
  const old = { sha: A, pr: 111, tree: TNFP, issue: 801 };
  const fresh = { sha: B, pr: 222, tree: TNFP, issue: 802, v: 2 };
  for (const [name, pre] of [["구,신", [old, fresh]], ["신,구", [fresh, old]]]) {
    // (s)
    let m = mainCase({ pre });
    assert.equal(await m.run(), "pass-tree", name);
    assert.equal(stablePatch(m.hr).length, 1, name);
    const cm = commentsOf(m.hr);
    assert.equal(cm.length, 1, name);
    assert.match(cm[0], /PR #222/, name);
    assert.match(cm[0], /#802/, name);
    assert.doesNotMatch(cm[0], /PR #111/, name);
    assert.doesNotMatch(cm[0], /#801/, name);
    // (t) 후보 지문이 같은 엔진 → 신버전 때문에 다시 미리 시험하지 않음
    m = candCase({ st: { failed: [], pre } });
    assert.equal(await m.run(), "idle", name);
    assert.equal(planPosts(m.br), 0, name);
  }
  const m = candCase({ st: { failed: [], pre: [{ sha: A, pr: 111, tree: TNFP, issue: 801 }] } });
  assert.equal(await m.run(), "pre-start", "구버전만 있으면 다시 미리 시험");
});

test("canary tick 2.146.4: v:2 기록이 여럿이면 마지막 기록으로 안내", async () => {
  const f1 = { sha: A, pr: 222, tree: TNFP, issue: 802, v: 2 };
  const f2 = { sha: B, pr: 333, tree: TNFP, issue: 913, v: 2 };
  const old = { sha: A, pr: 111, tree: TNFP, issue: 801 };
  for (const [name, pre] of [["신1,신2", [f1, f2]], ["신2,신1", [f2, f1]], ["구,신1,신2", [old, f1, f2]], ["신1,구,신2", [f1, old, f2]]]) {
    const last = pre.filter((p) => p.v === 2).at(-1);
    const m = mainCase({ pre });
    assert.equal(await m.run(), "pass-tree", name);
    assert.equal(stablePatch(m.hr).length, 1, name);
    const cm = commentsOf(m.hr);
    assert.equal(cm.length, 1, name);
    assert.match(cm[0], new RegExp(`PR #${last.pr}\\b`), name);
    assert.match(cm[0], new RegExp(`#${last.issue}\\b`), name);
    const other = last === f1 ? f2 : f1;
    assert.doesNotMatch(cm[0], new RegExp(`PR #${other.pr}\\b`), name);
    assert.doesNotMatch(cm[0], new RegExp(`#${other.issue}\\b`), name);
    assert.doesNotMatch(cm[0], /PR #111|#801/, name);
  }
});

test("canary tick 2.146.4: 후보 PR 지문 — 정상이면 pre-start(trial.tree 엄격 지문·v:2), 믿을 수 없으면 idle", async () => {
  // (j)
  let m = candCase();
  assert.equal(await m.run(), "pre-start");
  const t = m.saved().at(-1).trial;
  assert.equal(t.tree, engineTreeStrict(TN));
  assert.match(t.tree, /^[0-9a-f]{16}$/);
  assert.equal(t.v, 2);
  assert.equal(t.pr, 760);
  // (k)
  const bad = [
    ["truncated 키 없음", without(TN, "truncated")],
    ["type 오타", { ...TN, tree: [...TN.tree, typoItem] }],
    ["sha 깨짐", { ...TN, tree: [e4("scripts/orch/main.mjs", "1", { sha: "zz" }), ...TN.tree.slice(1)] }],
    ["요청 예외", NOROUTE],
  ];
  for (const [name, treeCand] of bad) {
    m = candCase({ treeCand });
    assert.equal(await m.run(), "idle", name);
    assert.equal(planPosts(m.br), 0, name);
    assert.equal(refWrites(m.hr), 0, name);
    assert.equal(m.saved().length, 0, name);
  }
  // (l) 순서: main만 깨짐 → 후보 지문이 있으면 pre-start, 후보만 깨짐 → idle
  m = candCase({ treeMain: without(TNM, "truncated") });
  assert.equal(await m.run(), "pre-start");
  m = candCase({ treeMain: NOROUTE });
  assert.equal(await m.run(), "pre-start");
  m = candCase({ treeCand: without(TN, "truncated") });
  assert.equal(await m.run(), "idle");
});

test("canary tick 2.146.4: 원문 — treeOf는 엄격 지문", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./canary.mjs", import.meta.url), "utf8");
  const i = src.indexOf("const treeOf = async");
  assert.ok(i > 0);
  const def = src.slice(i, src.indexOf("\n  };", i));
  assert.ok(def.includes("engineTreeStrict(raw)"));
  assert.ok(!def.includes("engineTree(raw)"));
  assert.equal(PRE_FP_V, 2);
});

// ---- 주간 잠금 대기 시간을 실행 시간에서 뺌. 잠금이 풀린 직후 시간 초과로 fail·pre-fail 하지 않고 실제 실행 시간이 2시간을 넘을 때만 중단.
// trial.lockSince = 잠금 대기를 처음 본 시각, trial.pausedMin = 이미 끝난 잠금 대기 합계(분). 잠금은 카나리가 '본' 차례 사이에서만 잰다.
const MIN = 60_000;
const lockBox = (since, status = "implementing", labels = ["orch:run"]) => ({ state: { status, held: { mode: "implement", reason: LOCK, ...(since === undefined ? {} : { since }) } }, labels, open: true });
const freeBox = (status = "implementing", labels = ["orch:run"]) => ({ state: { status }, labels, open: true });
const dAt = (trial, sandbox, nowMs = NOW) => decide({ st: stOf(trial), mainSha: A, changed: [], sandbox, ready: true, nowMs });
const applyPatch = (t, p) => { const o = { ...t, ...p }; for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
const LP = { pr: 760, tree: "t" };

test("주간 잠금 대기 제외: 잠금 첫 차례 lockSince 기록", () => {
  const t = okTrial({ startedAt: ago(150) });
  // (a) held.since가 정상이면 그 시각
  let d = dAt(t, lockBox(ago(100)));
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch.lockSince, ago(100));
  assert.deepEqual(Object.keys(d.trialPatch), ["lockSince"]);
  assert.equal(dAt(t, lockBox(at(NOW))).trialPatch.lockSince, at(NOW), "정확히 지금은 그대로");
  // (b) 깨짐·미래면 지금, 시작보다 이르면 시작 시각
  for (const since of ["x", at(NOW + 1), at(NOW + 60 * MIN), 5, null, undefined]) {
    d = dAt(t, lockBox(since));
    assert.equal(d.action, "wait", String(since));
    assert.equal(d.trialPatch.lockSince, new Date(NOW).toISOString(), String(since));
  }
  assert.equal(dAt(t, lockBox(ago(200))).trialPatch.lockSince, t.startedAt);
  // (c) 이미 lockSince가 있으면 같은 값 반복 저장 없음
  for (const since of [ago(100), ago(5), undefined]) {
    d = dAt(okTrial({ startedAt: ago(150), lockSince: ago(100) }), lockBox(since));
    assert.equal(d.action, "wait");
    assert.equal(d.trialPatch, undefined);
  }
  // 잠금 중이어도 완료·중단 판정이 먼저
  const doneLocked = { state: { status: "done", parallel: 2, held: { reason: LOCK } }, labels: [], open: false };
  d = dAt(t, doneLocked);
  assert.equal(d.action, "pass");
  assert.equal(d.trialPatch, undefined);
  assert.equal(dAt(t, { state: { status: "blocked", held: { reason: LOCK } }, labels: [], open: true }).action, "fail");
  // 끝난 대기 합계가 있어도 held.since는 규칙 (3) 그대로(겹친 합계는 lockSince 전까지로 잘림 — 아래 test)
  const tp = okTrial({ startedAt: ago(150), pausedMin: 100 });
  d = dAt(tp, lockBox(ago(100)));
  assert.equal(d.trialPatch.lockSince, ago(100));
  assert.equal(trialProblem(applyPatch(tp, d.trialPatch), NOW + MIN), null);
  assert.equal(dAt(tp, lockBox(ago(50))).trialPatch.lockSince, ago(50), "합계 구간 끝과 같으면 그대로");
});

test("주간 잠금 대기 제외: 다시 잠김 — held.since 규칙 (3) 그대로, 끝난 합계는 lockSince 전까지로 잘림", () => {
  const tp = okTrial({ startedAt: ago(150), pausedMin: 100 });
  // [held.since, 기대 lockSince, 기대 patch.pausedMin(undefined = 키 없음)]
  const cases = [
    [ago(100), ago(100), 50],          // 겹침: 상한 lockSince−startedAt = 50분으로 잘림
    [ago(151), tp.startedAt, 0],       // 시작보다 이름: lockSince = startedAt, 상한 0
    [ago(150), tp.startedAt, 0],       // 시작과 같음
    [ago(51), ago(51), 99],            // 1분 겹침: 상한 99분
    [at(NOW - 50 * MIN - 1), at(NOW - 50 * MIN - 1), (100 * MIN - 1) / MIN],   // 1ms 겹침도 정수 ms로 잘림
    [ago(50), ago(50), undefined],     // 상한과 정확히 같음 → 자르지 않음
    [ago(10), ago(10), undefined],     // 겹침 없음
    ["x", at(NOW), undefined],         // 깨짐 → 지금(상한 = 경과 ≥ 합계)
    [undefined, at(NOW), undefined],
    [at(NOW + MIN), at(NOW), undefined],
  ];
  for (const [since, wantLock, wantPaused] of cases) {
    for (const extra of [{}, LP]) {
      const t = { ...tp, ...extra };
      const d = dAt(t, lockBox(since));
      const tag = `${String(since)} ${extra.pr ? "pre" : ""}`;
      assert.equal(d.action, "wait", tag);
      assert.equal(d.trialPatch.lockSince, wantLock, tag);
      if (wantPaused === undefined) assert.ok(!("pausedMin" in d.trialPatch), tag);
      else assert.equal(d.trialPatch.pausedMin, wantPaused, tag);
      const n = applyPatch(t, d.trialPatch);
      assert.equal(trialProblem(n, NOW), null, tag);
      assert.equal(trialProblem(n, NOW + MIN), null, tag);
      // 그대로 잠긴 다음 차례 → 패치 없음
      const d2 = dAt(n, lockBox(since), NOW + MIN);
      assert.equal(d2.action, "wait", tag);
      assert.equal(d2.trialPatch, undefined, tag);
      // 해제 차례: 잘린 합계 + (지금 − lockSince), 경과를 넘지 않음
      const d3 = dAt(n, freeBox(), NOW + 10 * MIN);
      assert.equal(d3.action, "wait", tag);
      const want = Math.min(Math.round(n.pausedMin * MIN) + (NOW + 10 * MIN - Date.parse(wantLock)), 160 * MIN) / MIN;
      assert.equal(d3.trialPatch.pausedMin, want, tag);
      assert.equal(trialProblem(applyPatch(n, d3.trialPatch), NOW + 11 * MIN), null, tag);
    }
  }
});

test("주간 잠금 대기 제외: 잠금 중 wait 이유에도 끝난 대기 제외 표시", () => {
  for (const extra of [{}, LP]) {
    const tag = extra.pr ? "pre" : "plain";
    // 첫 차례(lockSince 없음)·lockSince 있는 차례 모두
    let d = dAt(okTrial({ startedAt: ago(150), pausedMin: 100, ...extra }), lockBox(ago(10)));
    assert.equal(d.action, "wait", tag);
    assert.ok(d.reason.includes("(주간 잠금 대기 100분 제외)"), d.reason);
    assert.ok(d.reason.includes("주간 잠금으로 대기 중"), d.reason);
    d = dAt(okTrial({ startedAt: ago(150), pausedMin: 100, lockSince: ago(10), ...extra }), lockBox(ago(10)));
    assert.equal(d.action, "wait", tag);
    assert.ok(d.reason.includes("(주간 잠금 대기 100분 제외)"), d.reason);
    // 잘린 경우는 잘린 값
    d = dAt(okTrial({ startedAt: ago(150), pausedMin: 100, ...extra }), lockBox(ago(100)));
    assert.ok(d.reason.includes("(주간 잠금 대기 50분 제외)"), d.reason);
    // 끝난 대기가 없으면(없음·0) 제외 문구 없음
    for (const pm of [{}, { pausedMin: 0 }]) {
      d = dAt(okTrial({ startedAt: ago(150), ...pm, ...extra }), lockBox(ago(10)));
      assert.equal(d.action, "wait", tag);
      assert.ok(!d.reason.includes("주간 잠금 대기"), d.reason);
    }
  }
});

test("주간 잠금 대기 제외: 해제 차례 합산·통과·실패·반복 잠금", () => {
  // (d) 잠금 풀림 → 2시간 넘었어도 대기 100분을 빼면 실행 50분
  const t = okTrial({ startedAt: ago(150), lockSince: ago(100) });
  let d = dAt(t, freeBox());
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch.pausedMin, 100);
  assert.ok("lockSince" in d.trialPatch);
  assert.equal(d.trialPatch.lockSince, undefined);
  assert.match(d.reason, /50분/);
  assert.match(d.reason, /주간 잠금 대기 100분 제외/);
  // 다른 이유의 held('Opus OFF')는 주간 잠금이 아님 → 잠금 해제로 침
  d = dAt(t, { state: { status: "implementing", held: { mode: "implement", reason: "Opus OFF", since: ago(1) } }, labels: ["orch:run"], open: true });
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch.pausedMin, 100);
  // (e) 같은 상태에서 완료면 통과
  d = dAt(t, done(2));
  assert.equal(d.action, "pass");
  assert.equal(d.trialPatch, undefined);
  assert.equal(dAt(t, { state: { status: "cancelled" }, labels: [], open: true }).action, "fail");
  // (f) 끝난 대기 100분을 빼도 실행 150분 > 120 → fail
  d = dAt(okTrial({ startedAt: ago(250), pausedMin: 100 }), freeBox());
  assert.equal(d.action, "fail");
  assert.match(d.reason, /2시간/);
  assert.ok(d.reason.includes("주간 잠금 대기 100분 제외"), d.reason);
  assert.equal(d.trialPatch, undefined);
  // (g) 반복 잠금: 60 + 30 = 90, 실행 110분
  d = dAt(okTrial({ startedAt: ago(200), pausedMin: 60, lockSince: ago(30) }), freeBox());
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch.pausedMin, 90);
  assert.match(d.reason, /110분/);
  // (i) 대기 제외 후 실행이 KICK_AFTER_MIN 이하이면 시작 전이어도 kick 아님
  assert.equal(KICK_AFTER_MIN, 15);
  for (const tr of [okTrial({ startedAt: ago(110), pausedMin: 100 }), okTrial({ startedAt: ago(110), lockSince: ago(100) }), okTrial({ startedAt: ago(115), pausedMin: 100 })]) {
    d = dAt(tr, notStarted);
    assert.notEqual(d.action, "kick", JSON.stringify(tr));
    assert.equal(d.action, "wait");
  }
  // (8) 한 번도 못 본 잠금은 빼지 않음(실행 시간에 포함, 실패 쪽)
  assert.equal(dAt(okTrial({ startedAt: ago(121) }), freeBox()).action, "fail");
  assert.equal(dAt(okTrial({ startedAt: ago(16) }), notStarted).action, "kick");
});

test("주간 잠금 대기 제외: 미리 시험도 같은 패치·pre-pass·pre-fail", () => {
  const plain = okTrial({ startedAt: ago(150), lockSince: ago(100) });
  const pre = { ...plain, ...LP };
  const w = dAt(pre, freeBox());
  assert.equal(w.action, "wait");
  assert.deepEqual(w.trialPatch, dAt(plain, freeBox()).trialPatch);
  assert.equal(w.trialPatch.pausedMin, 100);
  assert.ok("lockSince" in w.trialPatch && w.trialPatch.lockSince === undefined);
  assert.equal(dAt(pre, done(2)).action, "pre-pass");
  const f = dAt(okTrial({ startedAt: ago(250), pausedMin: 100, ...LP }), freeBox());
  assert.equal(f.action, "pre-fail");
  assert.ok(f.reason.includes("주간 잠금 대기 100분 제외"), f.reason);
  // 잠금 첫 차례·해제 kick도 안쪽 trialPatch를 그대로
  assert.equal(dAt(okTrial({ startedAt: ago(150), ...LP }), lockBox(ago(100))).trialPatch.lockSince, ago(100));
  assert.equal(dAt(okTrial({ startedAt: ago(150), lockSince: ago(100), ...LP }), lockBox(ago(100))).trialPatch, undefined);
  const k = dAt(okTrial({ startedAt: ago(116), lockSince: ago(100), ...LP }), notStarted);
  assert.equal(k.action, "kick");
  assert.equal(k.trialPatch.pausedMin, 100);
});

test("주간 잠금 대기 제외: 정수 ms 경계", () => {
  const X = 480016;
  const pm = X / 60_000;   // 소수 분 — 분끼리 빼면 정확히 120분이 120.00000000000001이 된다
  assert.equal(Math.round(pm * 60_000), X);
  assert.equal(dAt(okTrial({ startedAt: at(NOW - 7_200_000 - X), pausedMin: pm }), freeBox()).action, "wait", "정확히 120분");
  assert.equal(dAt(okTrial({ startedAt: at(NOW - 7_200_000 - X - 1), pausedMin: pm }), freeBox()).action, "fail", "120분+1ms");
  assert.equal(dAt(okTrial({ startedAt: at(NOW - 900_000 - X), pausedMin: pm }), notStarted).action, "wait", "kicks 0 정확히 15분");
  assert.equal(dAt(okTrial({ startedAt: at(NOW - 900_000 - X - 1), pausedMin: pm }), notStarted).action, "kick", "kicks 0 15분+1ms");
  assert.equal(dAt(okTrial({ startedAt: at(NOW - 1_800_000 - X), pausedMin: pm, kicks: 1 }), notStarted).action, "wait", "kicks 1 정확히 30분");
  assert.equal(dAt(okTrial({ startedAt: at(NOW - 1_800_000 - X - 1), pausedMin: pm, kicks: 1 }), notStarted).action, "kick", "kicks 1 30분+1ms");
  // 정수 분
  assert.equal(dAt(okTrial({ startedAt: ago(220), pausedMin: 100 }), freeBox()).action, "wait");
  assert.equal(dAt(okTrial({ startedAt: ago(221), pausedMin: 100 }), freeBox()).action, "fail");
  assert.equal(dAt(okTrial({ startedAt: ago(115), pausedMin: 100 }), notStarted).action, "wait");
  assert.equal(dAt(okTrial({ startedAt: ago(116), pausedMin: 100 }), notStarted).action, "kick");
  // 잠금 해제 직후 kick이면 합계·lockSince 삭제도 함께
  const k = dAt(okTrial({ startedAt: ago(116), lockSince: ago(100) }), notStarted);
  assert.equal(k.action, "kick");
  assert.equal(k.trialPatch.pausedMin, 100);
  assert.ok("lockSince" in k.trialPatch && k.trialPatch.lockSince === undefined);
  // 저장한 소수 분을 다시 읽어도 같은 정수 ms → 같은 경계 결과(Math.round 왕복)
  const rel = okTrial({ startedAt: at(NOW - 7_200_000 - X), lockSince: at(NOW - X) });
  const w = dAt(rel, freeBox());
  assert.equal(w.action, "wait");
  assert.equal(w.trialPatch.pausedMin, X / 60_000);
  assert.equal(Math.round(w.trialPatch.pausedMin * 60_000), X);
  const back = readCanary(canaryMarker(stOf(applyPatch(rel, w.trialPatch)))).trial;   // 기록 표식 JSON 왕복
  assert.ok(!("lockSince" in back));
  assert.equal(dAt(back, freeBox()).action, "wait");
  assert.equal(dAt({ ...back, startedAt: at(NOW - 7_200_000 - X - 1) }, freeBox()).action, "fail");
});

test("주간 잠금 대기 제외: 해제→저장→다음 차례 연속", () => {
  // (1) lockSince가 미래(+5분)인 채 해제: 더할 대기 0, 합계는 경과(100분)로 잘림
  const t1 = okTrial({ startedAt: ago(100), lockSince: at(NOW + 5 * MIN), pausedMin: 105 });
  assert.equal(trialProblem(t1, NOW), null);
  let d = dAt(t1, freeBox());
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch.pausedMin, 100);
  const n1 = applyPatch(t1, d.trialPatch);
  assert.ok(!("lockSince" in n1));
  assert.equal(trialProblem(n1, NOW + 3 * MIN), null);
  assert.equal(dAt(n1, freeBox(), NOW + 3 * MIN).action, "wait");
  // (2) (d)의 패치를 펼쳐 넣은 trial(lockSince: undefined 키가 남음)로 1분 뒤 → wait, 패치 없음
  const t2 = okTrial({ startedAt: ago(150), lockSince: ago(100) });
  const n2 = { ...t2, ...dAt(t2, freeBox()).trialPatch };
  assert.equal(trialProblem(n2, NOW + MIN), null);
  d = dAt(n2, freeBox(), NOW + MIN);
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch, undefined);
  // (3) 잠금 → 해제 → 다시 잠금 → 해제 (+ 겹친 held.since로 다시 잠금 → 해제)
  let t = okTrial({ startedAt: ago(30) });
  const rounds = [
    [NOW, lockBox(at(NOW)), { lockSince: at(NOW) }],
    [NOW + 40 * MIN, freeBox(), { pausedMin: 40 }],
    [NOW + 50 * MIN, lockBox(at(NOW + 45 * MIN)), { lockSince: at(NOW + 45 * MIN), pausedMin: 40 }],
    [NOW + 70 * MIN, freeBox(), { pausedMin: 65 }],
    [NOW + 80 * MIN, lockBox(at(NOW)), { lockSince: at(NOW), pausedMin: 30 }],   // 겹친 since는 그대로(규칙 3), 끝난 합계는 lockSince−startedAt=30분으로 잘림
    [NOW + 90 * MIN, freeBox(), { pausedMin: 120 }],   // 30 + 90, 경과 120분 이하
  ];
  for (const [now, box, want] of rounds) {
    assert.equal(trialProblem(t, now), null, `전 ${at(now)}`);
    d = dAt(t, box, now);
    assert.equal(d.action, "wait", at(now));
    t = applyPatch(t, d.trialPatch);
    assert.equal(t.lockSince, want.lockSince, at(now));
    assert.equal(t.pausedMin, want.pausedMin, at(now));
    assert.equal(trialProblem(t, now), null, `후 ${at(now)}`);
    assert.equal(trialProblem(t, now + MIN), null, `다음 ${at(now)}`);
  }
});

test("주간 잠금 대기 제외: 시각 오차 규칙", () => {
  // lockSince가 지금+5분인 채 해제 → 기존 합계 그대로(음수·경과 초과 아님)
  let d = dAt(okTrial({ startedAt: ago(30), lockSince: at(NOW + 5 * MIN), pausedMin: 10 }), freeBox());
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch.pausedMin, 10);
  assert.ok(d.trialPatch.pausedMin >= 0 && d.trialPatch.pausedMin <= 30);
  d = dAt(okTrial({ startedAt: ago(30), lockSince: at(NOW + 5 * MIN) }), freeBox());
  assert.equal(d.trialPatch.pausedMin, 0);
  // 정확히 +10분은 통과, 10분+1초는 깨짐
  const t10 = okTrial({ startedAt: ago(30), lockSince: at(NOW + 10 * MIN) });
  assert.equal(trialProblem(t10, NOW), null);
  assert.equal(dAt(t10, lockBox(ago(1))).action, "wait");
  assert.equal(dAt(t10, freeBox()).action, "wait");
  const t11 = okTrial({ startedAt: ago(30), lockSince: at(NOW + 10 * MIN + 1000) });
  for (const box of [freeBox(), lockBox(ago(1))]) {
    d = dAt(t11, box);
    assert.equal(d.action, "fail");
    assert.match(d.reason, /잠금 시작 시각/);
  }
  // startedAt이 5분 미래, held.since 없음·잠금 중 → lockSince = startedAt, 다음 차례 통과
  const fut = okTrial({ startedAt: at(NOW + 5 * MIN) });
  d = dAt(fut, lockBox(undefined));
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch.lockSince, fut.startedAt);
  const nf = applyPatch(fut, d.trialPatch);
  assert.equal(trialProblem(nf, NOW), null);
  assert.equal(trialProblem(nf, NOW + 15_000), null);
  d = dAt(nf, freeBox(), NOW + 15_000);
  assert.equal(d.action, "wait");
  assert.equal(d.trialPatch.pausedMin, 0);
  // lockSince === startedAt은 통과, 1초 이르면 깨짐
  assert.equal(trialProblem(okTrial({ startedAt: ago(30), lockSince: ago(30) }), NOW), null);
  d = dAt(okTrial({ startedAt: ago(30), lockSince: at(NOW - 30 * MIN - 1000) }), freeBox());
  assert.equal(d.action, "fail");
  assert.match(d.reason, /잠금 시작 시각/);
});

test("주간 잠금 대기 제외: 깨진 lockSince·pausedMin은 fail·pre-fail", () => {
  const base = { startedAt: ago(150) };
  const boxes = [freeBox(), lockBox(ago(5)), done(2)];
  for (const lockSince of [1, "2026-02-30T00:00:00Z", "2026-12-11T11:00:00", ago(151), at(NOW + 20 * MIN), null, ""]) {
    assert.deepEqual(trialProblem(okTrial({ ...base, lockSince }), NOW), { reason: "잠금 시작 시각", pre: false }, String(lockSince));
    for (const box of boxes) {
      const d = dAt(okTrial({ ...base, lockSince }), box);
      assert.equal(d.action, "fail", `${String(lockSince)} ${box.state.status}`);
      assert.match(d.reason, /잠금 시작 시각/);
      assert.equal(dAt(okTrial({ ...base, lockSince, ...LP }), box).action, "pre-fail");
    }
  }
  for (const pausedMin of ["10", -1, NaN, Infinity, -Infinity, 150 + 1 / 60_000, 1e12, null, true]) {
    assert.deepEqual(trialProblem(okTrial({ ...base, pausedMin }), NOW), { reason: "잠금 대기 시간", pre: false }, String(pausedMin));
    for (const box of boxes) {
      const d = dAt(okTrial({ ...base, pausedMin }), box);
      assert.equal(d.action, "fail", `${String(pausedMin)} ${box.state.status}`);
      assert.match(d.reason, /잠금 대기 시간/);
      assert.equal(dAt(okTrial({ ...base, pausedMin, ...LP }), box).action, "pre-fail");
    }
  }
  assert.equal(trialProblem(okTrial({ ...base, pausedMin: 150 }), NOW), null, "경과와 정확히 같으면 통과");
  assert.equal(trialProblem(okTrial({ ...base, pausedMin: 0 }), NOW), null);
  // 중복 대기: 상한 = lockSince - startedAt = 50분
  const dup = okTrial({ ...base, pausedMin: 100, lockSince: ago(100) });
  for (const box of [freeBox(), lockBox(ago(100))]) {
    const d = dAt(dup, box);
    assert.equal(d.action, "fail");
    assert.match(d.reason, /잠금 대기 시간/);
    assert.equal(dAt({ ...dup, ...LP }, box).action, "pre-fail");
  }
  assert.equal(trialProblem(okTrial({ ...base, pausedMin: 50, lockSince: ago(100) }), NOW), null, "상한과 정확히 같음");
  assert.deepEqual(trialProblem(okTrial({ ...base, pausedMin: (50 * MIN + 1) / 60_000, lockSince: ago(100) }), NOW), { reason: "잠금 대기 시간", pre: false }, "50분+1ms");
  // 두 필드가 없는 기존 trial은 기존 판정 그대로
  assert.equal(trialProblem(okTrial(base), NOW), null);
  assert.equal(dAt(okTrial({ startedAt: ago(119) }), freeBox()).action, "wait");
  assert.equal(dAt(okTrial({ startedAt: ago(121) }), freeBox()).action, "fail");
  assert.equal(dAt(okTrial({ startedAt: ago(121) }), lockBox(ago(5))).action, "wait");
});

test("주간 잠금 대기 제외: tick 저장", async () => {
  const boxWith = (state, labels = ["orch:run"]) => (p) => p === "/issues/7" ? { state: "open", labels: labels.map((name) => ({ name })), body: `계획\n${stateMarker({ v: 1, ...state })}` }
    : p === "/contents/.github/workflows/orchestrator.yml" ? { content: Buffer.from("uses: x@engine-canary").toString("base64") } : null;
  const recPatches = (m) => m.hr.filter((r) => r.m === "patch" && r.p === "/issues/1");
  const recComments = (m) => m.hr.filter((r) => r.m === "post" && r.p === "/issues/1/comments");
  const locked = { status: "implementing", held: { mode: "implement", reason: LOCK, since: ago(100) } };
  // 잠금 중 첫 차례 → lockSince 저장, 댓글 없음
  let m = mocks(stOf(okTrial({ startedAt: ago(150) })), { boxGet: boxWith(locked) });
  assert.equal(await m.run(), "wait");
  assert.equal(recPatches(m).length, 1);
  let s = m.saved().at(-1);
  assert.equal(s.trial.lockSince, ago(100));
  assert.equal(s.trial.sha, A);
  assert.equal(s.trial.kicks, 0);
  assert.deepEqual(s.failed, [B]);
  assert.equal(recComments(m).length, 0);
  // 끝난 합계가 겹치는 다시 잠김 → lockSince(held.since 그대로)와 잘린 pausedMin을 PATCH 1회로 함께 저장
  m = mocks(stOf(okTrial({ startedAt: ago(150), pausedMin: 100 })), { boxGet: boxWith(locked) });
  assert.equal(await m.run(), "wait");
  assert.equal(recPatches(m).length, 1);
  s = m.saved().at(-1);
  assert.equal(s.trial.lockSince, ago(100));
  assert.equal(s.trial.pausedMin, 50);
  assert.equal(recComments(m).length, 0);
  // 같은 lockSince가 이미 있는 잠금 차례 → PATCH 0회
  m = mocks(stOf(okTrial({ startedAt: ago(150), lockSince: ago(100) })), { boxGet: boxWith(locked) });
  assert.equal(await m.run(), "wait");
  assert.equal(recPatches(m).length, 0);
  assert.equal(recComments(m).length, 0);
  // 잠금 풀린 차례 → lockSince 키 없음, pausedMin 숫자, 중단 Issue 없음
  m = mocks(stOf(okTrial({ startedAt: ago(150), lockSince: ago(100) })), { boxGet: boxWith({ status: "implementing" }) });
  assert.equal(await m.run(), "wait");
  assert.equal(recPatches(m).length, 1);
  assert.ok(!recPatches(m)[0].body.body.includes("lockSince"));
  s = m.saved().at(-1);
  assert.ok(!("lockSince" in s.trial));
  assert.equal(typeof s.trial.pausedMin, "number");
  assert.equal(s.trial.pausedMin, 100);
  assert.equal(failIssues(m.hr).length, 0);
  assert.equal(recComments(m).length, 0);
  // 잠금 해제 후 kick 차례 → orch:go 삭제 1·재부착 1, 기록 PATCH 정확히 1(kicks+1, 합산, lockSince 키 없음)
  m = mocks(stOf(okTrial({ startedAt: ago(121), lockSince: ago(100), pausedMin: 5 })), { boxGet: boxWith({}, []) });
  assert.equal(await m.run(), "kick");
  assert.equal(m.br.filter((r) => r.m === "del" && r.p === `/issues/7/labels/${encodeURIComponent("orch:go")}`).length, 1);
  const re = m.br.filter((r) => r.m === "post" && r.p === "/issues/7/labels");
  assert.equal(re.length, 1);
  assert.deepEqual(re[0].body, { labels: ["orch:go"] });
  assert.equal(recPatches(m).length, 1);
  s = m.saved().at(-1);
  assert.equal(s.trial.kicks, 1);
  assert.equal(s.trial.pausedMin, 105);
  assert.ok(!("lockSince" in s.trial));
  assert.equal(failIssues(m.hr).length, 0);
  // 깨진 lockSince는 시험장을 부르지 않고 중단(trial 지움)
  m = mocks(stOf(okTrial({ startedAt: ago(150), lockSince: "x" })), { boxGet: boxWith(locked) });
  assert.equal(await m.run(), "fail");
  assert.equal(m.br.length, 0);
  s = m.saved().at(-1);
  assert.ok(!("trial" in s));
  assert.equal(failIssues(m.hr).length, 1);
});

test("2.204.0 [없음·실패·되풀이] 엔진이 통과하면 앞선 중단 알림만 닫음: 다른 Issue·PR은 그대로, 읽기·닫기가 실패해도 통과 처리는 그대로", async () => {
  const fs = await import("node:fs");
  const { closeStops, STOP_TITLE } = await import("./canary.mjs");
  const calls = [];
  const list = [{ number: 656, title: `${STOP_TITLE}2861b8d` }, { number: 657, title: `${STOP_TITLE}aaaaaaa` }, { number: 473, title: "엔진 카나리 기록" }, { number: 9, title: `${STOP_TITLE}x`, pull_request: {} }, { number: 10, title: null }];
  const hub = { all: async (p) => { calls.push(["all", p]); return list; }, post: async (p, b) => { calls.push(["post", p, b.body]); }, patch: async (p, b) => { if (p === "/issues/657") throw Object.assign(new Error("x"), { status: 502 }); calls.push(["patch", p, b]); } };
  assert.deepEqual(await closeStops(hub, { owner: "o", sha7: "bbbbbbb" }), [656]);
  const before = calls.length; list.shift();   // 656은 닫힘
  assert.deepEqual(await closeStops(hub, { owner: "o", sha7: "ccccccc" }), []);
  assert.deepEqual(calls.slice(before).map((c) => c[0]), ["all"], "닫기가 거듭 실패해도 댓글이 쌓이지 않음");
  assert.match(calls[0][1], /state=open&creator=o$/, "주인(엔진 토큰)이 연 것만 — 남이 같은 제목으로 연 글은 안 건드림");
  assert.deepEqual(calls.filter((c) => c[0] === "patch"), [["patch", "/issues/656", { state: "closed", state_reason: "completed" }]]);
  assert.match(calls.find((c) => c[0] === "post")[2], /bbbbbbb/);
  const logs = [];
  assert.deepEqual(await closeStops({ all: async () => { throw Object.assign(new Error("x"), { status: 500 }); } }, { owner: "o", sha7: "b", log: (m) => logs.push(m) }), []);
  assert.match(logs[0], /읽기 실패: 500/);
  // 여는 쪽과 닫는 쪽이 같은 제목, 통과 두 길(시험 통과·미리 시험 재사용) 모두에서 부름
  const src = fs.readFileSync(new URL("./canary.mjs", import.meta.url), "utf8");
  assert.match(src, /title: `\$\{STOP_TITLE\}/);
  assert.equal(src.match(/await closeStops\(hub/g).length, 2);
});

test("2.211.0 [되풀이·실패·경계] 시작한 시험이 15분을 넘기면 시험장 순찰을 한 번만 깨우고, 시작 전·15분 안·주간 잠금 중이면 깨우지 않는다", async () => {
  const running = { state: { status: "implementing" }, labels: ["orch:run"], open: true }, lab = { state: null, labels: ["orch:wait"], open: true }, none = { state: null, labels: [], open: true };
  const d = (min, sandbox, o = {}) => decide({ st: stOf(okTrial({ startedAt: ago(min), ...o })), mainSha: A, changed: ["x"], sandbox, ready: true, nowMs: NOW });
  assert.equal(d(16, running).wake, true); assert.equal(d(16, lab).wake, true, "대기 라벨도 시작한 것");
  assert.equal(d(15, running).wake, undefined, "딱 15분은 아직"); assert.equal(d(5, running).wake, undefined);
  assert.equal(d(16, none, { kicks: 2 }).wake, undefined, "시작 전은 orch:go 다시 붙이기 몫");
  assert.equal(d(40, running, { pausedMin: 30 }).wake, undefined, "잠금 대기 시간은 뺌");
  assert.equal(d(16, running, PRX).wake, true, "미리 시험도 같다");
  assert.deepEqual([dAt(okTrial({ startedAt: ago(40) }), lockBox(ago(1))).action, dAt(okTrial({ startedAt: ago(40) }), lockBox(ago(1))).wake], ["wait", undefined], "주간 잠금 중");
  const freed = dAt(okTrial({ startedAt: ago(40), lockSince: ago(20) }), freeBox());
  assert.equal(freed.wake, true, "잠금이 풀린 차례, 실행 20분"); assert.equal(freed.trialPatch.pausedMin, 20);
  assert.equal(dAt(okTrial({ startedAt: ago(40), lockSince: ago(30) }), freeBox()).wake, undefined, "잠금이 풀린 차례, 실행 10분");
  assert.deepEqual([d(130, running).action, d(130, running).wake], ["fail", undefined]);

  const go = async (min, { fail = false, woke = { done: false }, times = 3 } = {}) => {
    const sent = [], st = stOf(okTrial({ startedAt: ago(min) }));
    const hub = { all: async () => [{ number: 1, body: canaryMarker(st) }], get: async () => ({ object: { sha: A } }), post: async () => ({ number: 9 }), patch: async () => ({}), del: async () => null };
    const box = { get: async (p) => (p.startsWith("/issues/") ? { state: "open", labels: [{ name: "orch:run" }], body: stateMarker({ status: "implementing" }) } : null),
      post: async (p, b) => { sent.push([p, b]); if (fail) throw new Error("403"); return {}; }, patch: async () => ({}), del: async () => null, all: async () => [] };
    for (let i = 0; i < times; i++) assert.equal(await tick(null, { reg: REG, nowMs: NOW, hub, box, readLock: async () => ({ lock: "" }), ...(woke ? { woke } : {}) }), "wait");
    return sent;
  };
  const one = [["/dispatches", { event_type: "orch-patrol" }]];
  assert.deepEqual(await go(20), one, "세 번 봐도 한 번만");
  assert.deepEqual(await go(20, { fail: true }), one, "깨우기에 실패해도 시험은 그대로 기다리고 15초마다 다시 보내지 않는다");
  assert.deepEqual(await go(5), []);
  // 실제 되풀이(main → follow): 한 번 부를 때 하나의 woke를 끝까지 넘긴다
  const seen = []; let clock = 0;
  await follow({ pr: 1 }, 100_000, { now: () => clock, sleep: async (ms) => { clock += ms; }, tickFn: async (c, io) => { seen.push([c, io.woke, io.woke.done]); io.woke.done = true; return "wait"; } });
  assert.ok(seen.length > 3); assert.deepEqual(seen.map((x) => x[2]), [false, ...seen.slice(1).map(() => true)]);
  assert.ok(seen.every((x) => x[0].pr === 1 && x[1] === seen[0][1]), "같은 woke");
  const sentByFollow = []; clock = 0;
  const st0 = stOf(okTrial({ startedAt: ago(20) })), boxPost = async (p) => { sentByFollow.push(p); return {}; };
  await follow(null, 100_000, { now: () => clock, sleep: async (ms) => { clock += ms; }, tickFn: (c, io) => tick(c, { ...io, reg: REG, nowMs: NOW, readLock: async () => ({ lock: "" }),
    hub: { all: async () => [{ number: 1, body: canaryMarker(st0) }], get: async () => ({ object: { sha: A } }), post: async () => ({ number: 9 }), patch: async () => ({}), del: async () => null },
    box: { get: async (p) => (p.startsWith("/issues/") ? { state: "open", labels: [{ name: "orch:run" }], body: stateMarker({ status: "implementing" }) } : null), post: boxPost, patch: async () => ({}), del: async () => null, all: async () => [] } }) });
  assert.deepEqual(sentByFollow, ["/dispatches"]);
  // 보내는 이벤트를 시험장 호출 파일이 받는다(허브 호출 파일에서 만든 것과 같음)
  const fs = await import("node:fs");
  assert.match(fs.readFileSync(new URL("../.github/workflows/orchestrator.yml", import.meta.url), "utf8"), /repository_dispatch:\s*\n\s*types: \[orch-patrol\]/);
});

test("2.236.0 [실패·경계] GitHub 시간당 한도: 지켜보는 시간 안에 풀리면 기다렸다 이어 보고, 딱 끝 시각이거나 더 늦으면 조용히 끝내고, 다른 오류는 전처럼 실패", async () => {
  const run = async (retryAfterMs, until, err = { rateLimited: true }) => {
    let clock = 0, n = 0; const waits = [];
    await follow(null, until, { now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; }, tickFn: async () => { if (n++ === 0) throw Object.assign(new Error("403"), err, { retryAfterMs }); return "idle"; } });
    return [n, waits];
  };
  assert.deepEqual(await run(5000, 100_000), [2, [6000]]); assert.deepEqual(await run(undefined, 100_000), [2, [61_000]], "언제 풀리는지 모르면 1분");
  assert.deepEqual(await run(5000, 6000), [1, []]); assert.deepEqual(await run(1_729_000, 900_000), [1, []]);
  await assert.rejects(run(5000, 100_000, { status: 500 }), /403/);
});

test("2.236.0 [되풀이] 새 시험을 열기 전에 취소한 채 열려 있는 옛 카나리 계획만 닫음", async () => {
  const st = (status) => stateMarker({ v: 1, status }), list = [
    { number: 1, title: "[plan] 엔진 카나리 aaaaaaa", labels: [], body: st("cancelled") }, { number: 2, title: "[plan] 엔진 카나리 bbbbbbb", labels: [{ name: "orch:run" }], body: st("implementing") },
    { number: 3, title: "[plan] 다른 계획", labels: [], body: st("cancelled") }, { number: 4, title: "[plan] 엔진 카나리 ccccccc", labels: [{ name: "orch:go" }], body: st("cancelled") }, { number: 5, title: "[plan] 엔진 카나리 ddddddd", labels: [{ name: "orch:go" }], body: "" }];
  const closed = []; await closeOldTrials({ get: async () => list, patch: async (p, b) => closed.push([p, b.state]) });
  assert.deepEqual(closed, [["/issues/1", "closed"]]);
  // 실제로 새 시험을 열 때(main 시험·미리 시험) 새 계획보다 먼저 닫는다
  const boxGet = (p) => (p.startsWith("/issues?state=open") ? list : boxCaller(true)(p));
  for (const [m, want] of [[uMocks({ boxGet }), "start"], [candCase({ boxGet }), "pre-start"]]) {
    assert.equal(await m.run(), want); const shut = m.br.findIndex((r) => r.m === "patch" && r.p === "/issues/1" && r.body.state === "closed"), open = m.br.findIndex((r) => r.m === "post" && r.body?.title?.startsWith("[plan] 엔진 카나리"));
    assert.ok(shut >= 0 && open > shut, `${want}: ${shut} ${open}`);
  }
});

// ---- 2.222.0: Claude 한도에 걸린 시험은 풀리는 시각부터 2시간을 다시 센다(12-23 #943 시험이 시작 1분 뒤 한도로 쉬다 2시간을 넘겨 실패).
const heldTo = (min) => ({ mode: "implement", reason: "Claude 사용량 한도", since: ago(200), until: at(NOW + min * MIN) });
/** 엔진이 저장하는 모양: 상위 held는 가장 낮은 레인의 사본. */
const laneBox = (a, b) => ({ state: { status: "implementing", step: 1, held: a, lanes: { 1: { status: "implementing", held: a }, 2: { status: "implementing", held: b } } }, labels: ["orch:run"], open: true });

test("2.222.0 limitEnd: 한 스텝이라도 풀리는 시각이 적힌 대기면 가장 늦은 시각, 지났거나 너무 멀거나 깨졌으면 null", () => {
  assert.equal(limitEnd(laneBox(heldTo(30), null).state, NOW), NOW + 30 * MIN);
  assert.equal(limitEnd(laneBox(null, heldTo(40)).state, NOW), NOW + 40 * MIN);
  assert.equal(limitEnd(laneBox(heldTo(30), heldTo(40)).state, NOW), NOW + 40 * MIN);
  assert.equal(limitEnd({ held: heldTo(5) }, NOW), NOW + 5 * MIN, "레인이 없는 최종 단계");
  assert.equal(limitEnd({ held: heldTo(0) }, NOW), null, "정확히 풀린 때");
  assert.equal(limitEnd({ held: heldTo(LIMIT_WAIT_MAX_MIN) }, NOW), NOW + LIMIT_WAIT_MAX_MIN * MIN);
  assert.equal(limitEnd({ held: heldTo(LIMIT_WAIT_MAX_MIN + 1) }, NOW), null, "며칠짜리는 기다리지 않음");
  for (const st of [null, undefined, {}, { held: "x" }, { held: { until: "x" } }, { held: { until: null } }, { lanes: "x" }, { lanes: { 1: null } }, { held: { reason: LOCK, until: at(NOW + MIN) } }]) assert.equal(limitEnd(st, NOW), null, JSON.stringify(st));
});

test("2.222.0 한도로 쉰 시험은 풀린 때부터 2시간을 다시 세고, 그 안에 못 끝나면 실패(미리 시험도)", () => {
  for (const more of [{}, LP]) {
    const fail = more.pr ? "pre-fail" : "fail";
    let t = okTrial({ startedAt: ago(1), ...more });
    let d = dAt(t, laneBox(heldTo(118), null));
    assert.equal(d.action, "wait");
    assert.deepEqual(d.trialPatch, { resumeAt: at(NOW + 118 * MIN) });
    t = applyPatch(t, d.trialPatch);
    assert.equal(trialProblem(t, NOW), null);
    assert.equal(dAt(t, laneBox(heldTo(118), null)).trialPatch, undefined, "같은 값은 다시 저장하지 않음");
    const resume = NOW + 118 * MIN;
    assert.equal(dAt(t, laneBox(null, null), resume + TIMEOUT_MIN * MIN).action, "wait", "풀린 뒤 정확히 2시간");
    d = dAt(t, laneBox(null, null), resume + TIMEOUT_MIN * MIN + 1);
    assert.equal(d.action, fail);
    assert.match(d.reason, /2시간 안에 안 끝남.*Claude 한도가 풀린 때부터 셈/);
    // 이어 가지 못하는 엔진: 풀리는 시각이 지난 held가 그대로 남아도 끝없이 기다리지 않는다
    const stuck = { state: { status: "implementing", held: { ...heldTo(118) } }, labels: ["orch:run"], open: true };
    assert.equal(dAt(t, stuck, resume + TIMEOUT_MIN * MIN + 1).action, fail);
  }
});

test("2.222.0 못 본 사이 풀렸다가 다시 한도에 걸려도 새로 풀리는 시각부터 세고, 앞 시각으로 되돌리지 않는다", () => {
  const t = okTrial({ startedAt: ago(230), resumeAt: ago(200) });
  assert.deepEqual(dAt(t, laneBox(null, heldTo(70))).trialPatch, { resumeAt: at(NOW + 70 * MIN) });
  assert.equal(dAt(t, laneBox(null, null)).action, "fail", "다시 걸리지 않았으면 200분을 일한 것");
  const later = okTrial({ startedAt: ago(10), resumeAt: at(NOW + 70 * MIN) });
  assert.equal(dAt(later, laneBox(heldTo(30), null)).trialPatch, undefined, "더 이른 시각으로 줄이지 않음");
  // 주간 잠금과 이어짐: 잠금 기록 규칙은 그대로
  const d = dAt(t, lockBox(ago(100)));
  assert.equal(d.action, "wait");
  assert.deepEqual(Object.keys(d.trialPatch), ["lockSince"]);
  // 한도 → 주간 잠금 → 해제: 잠금 시간도 일한 시간이 아니다. 패치를 이어 붙이며 끝까지 돌린다(5분·20분 간격, 미리 시험도)
  for (const more of [{}, LP]) for (const gap of [5, 20]) {
    const day = NOW - 60 * MIN, free = 400;
    const boxAt = (m) => (m < 200 ? laneBox({ ...heldTo(0), until: at(day + 200 * MIN) }, null) : m < 205 ? laneBox(null, null) : m < free ? lockBox(at(day + 205 * MIN)) : freeBox());
    let u = okTrial({ startedAt: at(day), ...more }), failedAt = null;
    for (let m = gap; m <= 700 && failedAt === null; m += gap) {
      const r = dAt(u, boxAt(m), day + m * MIN);
      if (r.action !== "wait") { assert.equal(r.action, more.pr ? "pre-fail" : "fail"); assert.match(r.reason, /한도가 풀린 때부터 셈.*주간 잠금 대기 \d+분 제외/); failedAt = m; }
      u = applyPatch(u, r.trialPatch ?? {});
    }
    assert.ok(failedAt > free + TIMEOUT_MIN && failedAt <= free + TIMEOUT_MIN + 2 * gap, `잠금이 풀린 뒤 2시간에 실패: ${failedAt}`);
  }
  // 시작 신호(kick)·깨우기도 풀린 때부터
  assert.equal(dAt(okTrial({ startedAt: ago(119), resumeAt: ago(1) }), { state: null, labels: [], open: true }).action, "wait");
});

test("2.222.0 깨진 resumeAt은 기록 깨짐으로 끝낸다", () => {
  for (const resumeAt of ["x", null, 5, ago(500), "2099-01-01T00:00:00Z", at(NOW + (LIMIT_WAIT_MAX_MIN + FUTURE_SKEW_MIN) * MIN + 1)]) assert.match(trialProblem(okTrial({ startedAt: ago(100), resumeAt }), NOW)?.reason ?? "", /한도 풀리는 시각/, String(resumeAt));
  for (const resumeAt of [ago(100), at(NOW + (LIMIT_WAIT_MAX_MIN + FUTURE_SKEW_MIN) * MIN)]) assert.equal(trialProblem(okTrial({ startedAt: ago(100), resumeAt }), NOW), null, resumeAt);
});

// ---- 2.235.0 GitHub 시간당 몫. 12-24 03:50 KST: 시험이 몫을 다 써 엔진이 29분 멈춤.
test("2.235.0 [경계]·[빈 값]·[겹침] 몫이 모자라면 새 시험을 열지 않는다: 미리 시험은 3500번, 정식 시험은 1000번부터, 모르면 전처럼", () => {
  const base = { st: { failed: [] }, mainSha: A, changed: ["scripts/orch/main.mjs"], ready: true, nowMs: NOW };
  const pre = { ...base, changed: [], candidate: { sha: B, pr: 777, tree: "t-pr" }, mainTree: "t-main" };
  for (const [quota, main, early] of [[0, "quota-wait", "quota-wait"], [999, "quota-wait", "quota-wait"], [1000, "start", "quota-wait"], [3499, "start", "quota-wait"], [3500, "start", "pre-start"],
    [null, "start", "pre-start"], [undefined, "start", "pre-start"], [NaN, "start", "pre-start"], ["12", "start", "pre-start"]]) {
    assert.deepEqual([decide({ ...base, quota }).action, decide({ ...pre, quota }).action], [main, early], String(quota));
  }
  assert.equal(decide({ ...base, quota: 0, locked: LOCK }).action, "lock-wait", "주간 잠금 안내가 먼저");
  assert.equal(decide({ ...base, changed: [], quota: 0 }).action, "idle", "옮길 엔진이 없으면 몫과 무관");
  const tree = { ...base, mainTree: "t-pr", st: { failed: [], pre: [{ sha: B, pr: 7, tree: "t-pr", v: 2 }] }, quota: 0 };
  assert.equal(decide(tree).action, "pass-tree", "시험 없이 옮길 수 있으면 옮김");
  assert.equal(decide({ ...base, st: stOf(okTrial()), sandbox: { state: { status: "implementing" }, labels: ["orch:run"], open: true }, quota: 0 }).action, "wait", "이미 도는 시험은 그대로");
  assert.equal(followNext("quota-wait", NOW, NOW + 60_000), null, "15초마다 지켜보지 않음");
});

test("2.235.0 [경로]·[되풀이] tick: 몫이 모자라면 시험장 계획도 기록도 남기지 않고, 풀린 뒤 차례에 연다", async () => {
  const routes = { "/git/ref/heads/engine-stable": { object: { sha: B } }, [`/compare/${B}...${A}`]: { status: "ahead", files: [{ filename: "scripts/orch/main.mjs" }] },
    [`/git/trees/${A}?recursive=1`]: { truncated: false, tree: [] }, "/git/ref/heads/engine-canary": { object: { sha: B } } };
  const boxGet = (p) => (p === "/contents/.github/workflows/orchestrator.yml" ? { content: Buffer.from("uses: x@engine-canary").toString("base64") } : null);
  const at = async (quota) => { const m = mocks({ failed: [] }, { hubRoutes: routes, boxGet }); m.hub.quota = quota; return [await m.run(), m]; };
  for (let i = 0; i < 2; i++) {
    const [action, m] = await at(300);
    assert.equal(action, "quota-wait");
    assert.deepEqual([...m.hr, ...m.br].filter((r) => !["get", "all"].includes(r.m)), [], "아무것도 쓰지 않음");
  }
  const [action, m] = await at(4800);
  assert.equal(action, "start");
  assert.equal(m.saved().at(-1).trial.sha, A);
});
