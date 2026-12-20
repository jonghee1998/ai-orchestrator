import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, permissionHint, readCanary, canaryMarker, trialBody, ENGINE_PATH_RE, TIMEOUT_MIN, followNext, FOLLOW_MIN, FOLLOW_EVERY_MS, engineTree, PRE_KEEP } from "./canary.mjs";
import { parsePlan, parallelPlan, parallelCap } from "./orch/core.mjs";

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
  assert.equal(decide({ ...base, st: { failed: [], pre: [{ sha: PRSHA, pr: 760, tree: "t-pr" }] }, candidate: cand }).action, "idle", "이미 통과한 엔진");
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
  const st = { failed: [], pre: [{ sha: PRSHA, pr: 760, tree: "t-pr", issue: 900 }] };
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
