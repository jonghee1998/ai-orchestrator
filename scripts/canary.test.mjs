import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, permissionHint, readCanary, canaryMarker, trialBody, ENGINE_PATH_RE, TIMEOUT_MIN, followNext, FOLLOW_MIN, FOLLOW_EVERY_MS } from "./canary.mjs";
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
