import "./test-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as Q from "./one-queue.mjs";

const T = (min) => new Date(Date.parse("2026-12-25T00:00:00Z") + min * 60_000).toISOString();
const ev = (name, min, by = "o") => ({ event: "labeled", label: { name }, actor: { login: by }, created_at: T(min) });
const issue = (...names) => ({ user: { login: "o" }, labels: names.map((name) => ({ name })) });

test("한 줄 스위치: on일 때만 켜짐(없음·다른 값은 지금과 같음), 대소문자는 워크플로 식처럼 가리지 않음", () => {
  for (const v of ["on", "ON", "On"]) assert.equal(Q.oneQueue({ ORCH_ONE_QUEUE: v }), true, v);
  for (const v of [undefined, "", "off", " on", "true", "1"]) assert.equal(Q.oneQueue({ ORCH_ONE_QUEUE: v }), false, String(v));
  assert.equal(Q.oneQueue(), false);
});

const act = (names, events, st) => Q.labelAct(issue(...names), events, "o", st);
test("한 줄 [순서] 시작·취소 라벨: 나중에 붙인 쪽을 따르고, 소유자가 붙인 기록만 센다", () => {
  assert.equal(act(["orch:go"], [ev("orch:go", 2)]), "start");
  assert.equal(act(["orch:go"], [ev("orch:go", 2, "x")]), null, "남이 붙인 시작");
  assert.equal(act(["orch:go", "orch:cancel"], [ev("orch:go", 1), ev("orch:cancel", 2)]), "cancel");
  assert.equal(act(["orch:go", "orch:cancel"], [ev("orch:cancel", 1), ev("orch:go", 2)]), "start", "옛 취소");
  assert.equal(act(["orch:go", "orch:cancel"], [ev("orch:go", 1), ev("orch:cancel", 1)]), "cancel", "같은 초면 적힌 차례로");
  assert.equal(act(["orch:cancel"], [ev("orch:cancel", 1), ev("orch:go", 2)]), null, "처리된 옛 취소");
  assert.equal(act(["orch:cancel"], [ev("orch:cancel", 1)]), "cancel");
  assert.equal(act(["orch:go", "orch:cancel"], [ev("orch:cancel", 1), ev("orch:go", 2, "x")]), "cancel", "남의 시작이 소유자의 취소를 가리지 않음");
  assert.equal(act(["orch:go", "orch:cancel"], [ev("orch:go", 1), ev("orch:cancel", 2, "x")]), "start", "남의 취소가 소유자의 시작을 막지 않음");
});

test("한 줄 [겹침·순서] 도는 계획에 취소와 시작을 잇달아 붙임: 취소하고 새로 시작. 끝난 계획·시작 전에 붙어 있던 옛 취소는 시작만", () => {
  const evs = [ev("orch:go", 1), ev("orch:cancel", 10), ev("orch:go", 11)], both = ["orch:go", "orch:cancel"];
  for (const status of ["implementing", "reviewing", "blocked", "finalizing"]) assert.equal(act(both, evs, { status, startedAt: T(2) }), "restart", status);
  assert.equal(act(both, evs, { status: "done", startedAt: T(2) }), "start");
  assert.equal(act(both, evs, { status: "cancelled", startedAt: T(2) }), "restart", "취소하다 끊김 — 마저 취소하고 시작"); assert.equal(act(["orch:cancel"], evs.slice(0, 2), { status: "cancelled", startedAt: T(2) }), "cancel");
  assert.equal(act(["orch:cancel"], evs, { status: "implementing", startedAt: T(2) }), "cancel", "시작 라벨만 사라져도 취소는 남음");
  assert.equal(act(both, evs, { status: "blocked", startedAt: T(10.5) }), "start", "옛 취소가 남은 채 시작했던 계획");
  assert.equal(act(both, evs, { status: "blocked" }), "start", "시작 시각을 모름"); assert.equal(act(both, evs, null), "start");
});

test("한 줄 [권한] 소유자가 붙였던 라벨이 떼어진 뒤 남이 다시 붙이면 소유자의 신호가 아니다(시작도 취소도)", () => {
  const off = (name, min) => ({ event: "unlabeled", label: { name }, actor: { login: "o" }, created_at: T(min) });
  for (const st of [null, { status: "blocked", startedAt: T(1) }, { status: "cancelled", startedAt: T(1) }]) {
    assert.equal(act(["orch:go"], [ev("orch:go", 1), off("orch:go", 2), ev("orch:go", 60, "x")], st), null);
    assert.equal(act(["orch:cancel"], [ev("orch:go", 1), ev("orch:cancel", 3), off("orch:cancel", 4), ev("orch:cancel", 60, "x")], st), null);
  }
  assert.equal(act(["orch:go"], [ev("orch:go", 1), off("orch:go", 2), ev("orch:go", 5), ev("orch:go", 6, "x")]), "start", "살아 있는 소유자의 라벨은 그대로");
});

test("한 줄 [실패] 라벨 기록이 아직 안 보이면 정하지 않고 다음 실행에 맡긴다(취소를 두고 시작하지 않음)", () => {
  assert.equal(act(["orch:go"], []), "unknown"); assert.equal(act(["orch:go"], null), "unknown");
  assert.equal(act(["orch:go", "orch:cancel"], [ev("orch:go", 1)]), "unknown");
  assert.equal(act(["orch:run"], [ev("orch:go", 1)]), null, "이미 시작한 계획");
});

test("한 줄 [경계] 신호를 볼 Issue: 소유자가 쓴 것만, PR은 아님", () => {
  assert.ok(Q.hasSignal(issue("orch:go"), "o")); assert.ok(Q.hasSignal(issue("orch:cancel"), "o"));
  assert.ok(!Q.hasSignal(issue("orch:run"), "o")); assert.ok(!Q.hasSignal(issue("orch:go"), "p")); assert.ok(!Q.hasSignal(issue("orch:go"), undefined));
  assert.ok(!Q.hasSignal({ ...issue("orch:go"), pull_request: {} }, "o")); assert.ok(!Q.hasSignal(null, "o"));
});

test("한 줄 [겹침] 부탁을 닫고 라벨을 떼는 사이에 깨어도 다시 부탁한 것으로 보지 않는다: 닫은 뒤에 붙인 라벨만", () => {
  const at = (min, events) => Q.labeledAfterClose({ closed_at: min == null ? null : T(min) }, events, "orch:ask");
  assert.equal(at(5, [ev("orch:ask", 1)]), false, "plan-next가 닫고 아직 라벨을 못 뗌"); assert.equal(at(5, [ev("orch:ask", 1), ev("orch:ask", 6)]), true, "다시 붙임");
  assert.equal(at(5, [ev("orch:ask", 5)]), false); assert.equal(at(null, [ev("orch:ask", 6)]), false); assert.equal(at(5, []), false); assert.equal(at(5, null), false);
});

test("한 줄 [놓침] 순찰이 오래 안 돌았나", () => {
  const now = Date.parse(T(100)), run = (min, event = "schedule") => ({ event, created_at: T(min) });
  assert.equal(Q.patrolLate([run(90)], now), false); assert.equal(Q.patrolLate([run(10), run(99, "workflow_run"), run(99, "workflow_dispatch")], now), true);
  assert.equal(Q.patrolLate([], now), true); assert.equal(Q.patrolLate(null, now), false, "못 읽음"); assert.equal(Q.patrolLate([{ ...run(10), run_started_at: T(99) }], now), false, "오래 기다렸다가 돈 순찰");
});

const rev = (min, o = {}) => ({ display_title: "claude-review #7 pr 70", status: "completed", conclusion: "success", created_at: T(min), ...o });
test("한 줄 [겹침] 검수가 판정 없이 끝났나: 이번 요청 뒤에 만든 실행이 모두 끝났을 때만(도는 것·옛 요청·다른 PR은 아님)", () => {
  const st = { reviewRequestedAt: T(10) };
  assert.deepEqual(Q.reviewFacts([rev(11)], st, 7, 70), { reviewRunFailed: true, reviewRunAt: T(11) });
  assert.deepEqual(Q.reviewFacts([rev(11, { status: "in_progress" })], st, 7, 70), {});
  assert.deepEqual(Q.reviewFacts([rev(11, { id: 5, status: "in_progress" })], st, 7, 70, "5"), { reviewRunFailed: true, reviewRunAt: T(11) }, "끝나면서 깨운 실행"); assert.deepEqual(Q.reviewFacts([rev(11, { id: 5, status: "in_progress" })], st, 7, 70, "6"), {});
  assert.deepEqual(Q.reviewFacts([rev(11), rev(12, { status: "queued" })], st, 7, 70), {}, "새로 부른 것이 돎");
  assert.deepEqual(Q.reviewFacts([rev(5)], st, 7, 70), {}, "지난 요청");
  assert.deepEqual(Q.reviewFacts([rev(11, { display_title: "claude-review #7 pr 700" })], st, 7, 70), {});
  assert.deepEqual(Q.reviewFacts([rev(11, { display_title: "claude-review #17 pr 70" })], st, 7, 70), {}, "다른 계획");
  assert.deepEqual(Q.reviewFacts([], st, 7, 70), {}, "목록에 아직 안 보임 — 기다린다");
  assert.deepEqual(Q.reviewFacts(null, st, 7, 70), {}); assert.deepEqual(Q.reviewFacts([rev(11)], {}, 7, 70), {});
});

const work = (min, o = {}) => ({ display_title: "claude-work #7 implement step 2", status: "completed", conclusion: "failure", created_at: T(min), ...o });
test("한 줄 [실패] 실패로 끝난 AI 작업: 이번에 맡긴 것이 모두 끝나고 마지막이 성공이 아닐 때만", () => {
  const st = { step: 2, dispatchedAt: T(10), requestedAt: T(9) };
  assert.equal(Q.failedWork([work(11)], st, 7)?.created_at, T(11));
  assert.equal(Q.failedWork([work(11, { conclusion: "success" })], st, 7), null, "결과 올리기가 처리함");
  assert.equal(Q.failedWork([work(11), work(12, { conclusion: "success" })], st, 7), null);
  assert.equal(Q.failedWork([work(11), work(12, { status: "in_progress", conclusion: null })], st, 7), null);
  assert.equal(Q.failedWork([work(8)], st, 7), null, "앞에 맡긴 것");
  assert.equal(Q.failedWork([work(11, { display_title: "claude-work #7 implement step 21" })], st, 7), null);
  for (const at of ["9999-12-31T23:59:59Z", "+275760-09-13T00:00:00.000Z", "x", "", 1e308, null]) assert.equal(Q.failedWork([work(11)], { step: 2, dispatchedAt: at, requestedAt: at }, 7), null, `읽을 수 없거나 아주 먼 시각: ${at}`);
  assert.equal(Q.failedWork([work(11, { conclusion: "cancelled" })], { step: 2, dispatchedAt: T(10), requestedAt: T(20) }, 7), null, "취소하고 새로 시작한 뒤 아직 못 맡김 — 앞 시작의 실행은 아님");
  assert.equal(Q.failedWork([work(9.5)], { ...st, dispatchedAt: null }, 7)?.created_at, T(9.5), "맡긴 시각이 없으면 요청 시각부터");
});

test("한 줄 [경로] 엔진을 깨우는 라벨이 늘면 한 줄의 신호 처리(main.settleSignals)도 같이 늘어야 한다 — 이벤트별 갈래에만 넣으면 켠 저장소에서는 아무 일도 안 일어난다", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-orchestrator.yml", import.meta.url), "utf8"), job = y.slice(y.indexOf("  advance:"), y.indexOf("  screens-publish:"));
  // go·cancel·ask·닫힘(run)은 settleSignals가, screen-ok는 도는 계획 보기(evaluateFinal)가 본다
  assert.deepEqual([...new Set([...job.matchAll(/'(orch:[\w-]+)'/g)].map((m) => m[1]))].sort(), ["orch:ask", "orch:cancel", "orch:go", "orch:run", "orch:screen-ok"], "새 라벨을 settleSignals에서도 처리한 뒤 이 목록에 더하기");
  const main = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8"), settle = main.slice(main.indexOf("async function settleSignals"), main.indexOf("async function conduct"));
  assert.match(settle, /ASK_LABEL/); assert.match(settle, /labelAct/);
});
