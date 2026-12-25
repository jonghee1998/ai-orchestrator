import "./test-env.mjs";
// 엔진 2.259.0: 어느 스텝을 검수 없이 모으고, 어느 스텝에서 모은 것을 함께 검수할지. 실제 흐름은 flow.test '2.259.0'.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { gatherOn, gatherPlan, gatherPre, gathered, groupView, coversPlan, GATHER_MAX } from "./gather.mjs";
import * as C from "./core.mjs";

const steps = [1, 2, 3].map((id) => ({ id }));
const held = (lines) => ({ reviewer: "gathered", provisional: true, lines });
const at = (o) => gatherPlan({ on: true, steps, step: 1, lines: 100, ...o });

test("2.259.0 [빈 값] 스위치: 비었으면 켬, 읽을 수 없는 값은 끔", () => {
  for (const v of [undefined, "", " ", "on", "ON", "1", "true"]) assert.equal(gatherOn({ ORCH_GATHER: v }), true, String(v));
  for (const v of ["off", "0", "false", "maybe"]) assert.equal(gatherOn({ ORCH_GATHER: v }), false, v);
});

test("2.259.0 [경계] 모으는 상한과 한 번에 검수하는 상한: 딱 그만큼은 되고 한 줄 넘으면 안 된다", () => {
  assert.deepEqual(at({ lines: GATHER_MAX }), { gather: true, group: null });
  assert.deepEqual(at({ lines: GATHER_MAX + 1 }), { gather: false, group: null }, "모은 것이 없으면 이 스텝만 검수");
  const one = { 1: held(1000) };
  assert.deepEqual(at({ step: 2, stepInfo: one, lines: GATHER_MAX - 1000 }), { gather: true, group: null });
  assert.deepEqual(at({ step: 2, stepInfo: one, lines: GATHER_MAX - 999 }), { gather: false, group: [1, 2] }, "넘으면 여기서 함께 검수");
  for (const lines of [2000, 2001, 90_000, null]) assert.deepEqual(at({ step: 3, stepInfo: one, lines }), { gather: false, group: [1, 3] }, `모은 것이 있으면 크기와 상관없이 함께: ${lines}`);
});

test("2.259.0 [경계] 아주 큰 값·아주 작은 값: 줄 수의 합이 넘쳐도(1e308 둘) 더 모으지 않고 함께 검수하고, 0줄은 모은다", () => {
  for (const big of [1e308, Number.MAX_VALUE, Infinity]) assert.deepEqual(at({ step: 2, stepInfo: { 1: held(big) }, lines: big }), { gather: false, group: [1, 2] }, String(big));
  assert.deepEqual(at({ lines: 0 }), { gather: true, group: null }); assert.deepEqual(at({ step: 3, stepInfo: { 1: held(0) }, lines: 0 }).group, [1, 3]);
});

test("2.259.0 [없음] 줄 수를 하나라도 모르면 모으지 않는다. 이미 모은 것은 그래도 함께 검수한다", () => {
  for (const lines of [null, undefined, NaN]) assert.deepEqual(at({ lines }), { gather: false, group: null });
  assert.deepEqual(at({ step: 3, stepInfo: { 1: held(undefined), 2: held(5) } }), { gather: false, group: [1, 2, 3] });
});

test("2.259.0 [경로] 마지막 스텝·동시에 도는 스텝·화면 시안·다시 만드는 스텝·스위치 꺼짐은 모으지 않고, 꺼도 이미 모은 것은 함께 검수한다", () => {
  for (const o of [{ step: 3 }, { lane: 1 }, { mockup: true }, { attempt: 2 }, { on: false }]) assert.equal(at(o).gather, false, JSON.stringify(o));
  assert.deepEqual(at({ step: 2, on: false, stepInfo: { 1: held(5) } }).group, [1, 2]);
  assert.deepEqual(at({ step: 2, attempt: 2, stepInfo: { 1: held(5) } }).group, [1, 2]);
  assert.deepEqual(gathered({ 10: held(1), 2: held(1), 3: { reviewer: "claude" }, 4: { reviewer: "merged", provisional: true }, 5: { ...held(1), provisional: false } }), [2, 10], "아직 검수 전인 것만, 번호 차례대로");
});

const PLAN = { goal: "g", steps: [
  { id: 1, title: "하나", task: "가", done_when: ["ㄱ"], paths: ["a"], stop_if: ["멈1"] }, { id: 2, title: "둘", task: "나", done_when: ["ㄴ"], paths: ["b", "a"] }, { id: 3, stop_if: [], title: "셋", task: "다", done_when: ["ㄷ"], paths: ["c"] },
] };

test("2.259.0 [순서] 모아 검수하는 보기: 지금 스텝에 모은 스텝의 지시·완료 기준·경로가 모두 들어가고, 새로 만드는 중에는 그대로다", () => {
  const v = groupView(PLAN, { status: "reviewing", step: 3, group: [1, 3], stepInfo: { 1: held(1), 2: { reviewer: "claude" } } }), s = v.steps[2];
  assert.equal(v.steps.length, 3); assert.equal(v.steps[0], PLAN.steps[0]); assert.equal(s.id, 3); assert.equal(s.title, "하나 + 셋");
  assert.deepEqual(s.done_when, ["[스텝 1] ㄱ", "[스텝 3] ㄷ"]); assert.deepEqual(s.stop_if, ["[스텝 1] 멈1"]); assert.deepEqual(groupView(PLAN, { status: "reviewing", step: 3, group: [2, 3] }).steps[2].stop_if, []); assert.deepEqual(s.paths, ["a", "c"]);
  assert.match(s.task, /스텝 1: 하나\n가/); assert.match(s.task, /스텝 3: 셋\n다/); assert.match(s.task, /스텝 2은 이미 검수를 통과했으니/);
  assert.doesNotMatch(groupView(PLAN, { status: "fixing", step: 2, group: [1, 2] }).steps[1].task, /이미 검수를 통과/);
  for (const two of [undefined, { reviewer: "merged", provisional: true }, held(9)]) assert.doesNotMatch(groupView(PLAN, { status: "reviewing", step: 3, group: [1, 3], stepInfo: { 2: two } }).steps[2].task, /이미 검수를 통과/, "검수받지 않은 스텝을 통과했다고 하지 않음");
  for (const st of [null, { status: "reviewing", step: 3 }, { status: "implementing", step: 3, group: [1, 3] }, { status: "reviewing", step: 2, group: [1, 3] }, { status: "reviewing", step: 3, group: [3] }, { status: "reviewing", step: 3, group: [3, 9] }]) assert.equal(groupView(PLAN, st), PLAN, JSON.stringify(st));
  assert.equal(groupView({ ...PLAN, steps: PLAN.steps.map(({ paths, ...x }) => (x.id === 1 ? x : { ...x, paths })) }, { status: "reviewing", step: 3, group: [1, 3] }).steps[2].paths, undefined, "경로를 모르는 스텝이 있으면 비움");
});

test("2.259.0 [순서] 모은 스텝 가운데 하나라도 큰 모델이면 고치기도 큰 모델로 한다", () => {
  const view = (a, b, more = {}, first = {}) => groupView({ ...PLAN, ...more, steps: PLAN.steps.map((s) => ({ ...s, ...(s.id === 1 ? first : {}), model: s.id === 1 ? a : b })) }, { status: "fixing", step: 3, group: [1, 3] });
  const pick = (v, retries = 1) => C.pickModel(v, 3, retries).model;
  for (const big of ["opus", "fable", "claude-fable-5-2", "claude-opus-5-6"]) { assert.equal(pick(view(big, "sonnet")), big); assert.equal(pick(view(big)), big, "적은 이름 그대로"); }
  assert.equal(pick(view("sonnet", "sonnet")), "sonnet"); assert.equal(pick(view()), C.MODEL_LIGHT); assert.equal(pick(view("sonnet")), C.MODEL_LIGHT);
  assert.equal(pick(view(undefined, undefined, {}, { paths: ["src/lib/auth/x.ts"] })), C.MODEL_HEAVY, "적지 않은 위험한 스텝"); assert.equal(pick(view(undefined, "sonnet", {}, { paths: ["src/lib/auth/x.ts"] })), C.MODEL_HEAVY);
  for (const retries of [0, 1, 2, 3]) { const p = { model: "fable", steps: PLAN.steps.map((s) => (s.id === 1 ? { ...s, title: "로그인", paths: ["src/lib/auth/x.ts"] } : s)) }; assert.equal(pick(view(undefined, undefined, { model: "fable" }, { title: "로그인", paths: ["src/lib/auth/x.ts"] }), retries), C.pickModel({ ...PLAN, ...p }, 1, retries).model, `위험한 스텝 + 계획의 모델, ${retries}회차`); }
  // 계획에 적은 모델은 평소 규칙 그대로: 첫 고치기 회차는 스스로 고르고, 여러 번 실패하면 계획의 모델
  for (const retries of [0, 1, 2, 3]) assert.equal(pick(view(undefined, undefined, { model: "fable" }), retries), C.pickModel({ ...PLAN, model: "fable" }, 3, retries).model, `${retries}`);
});

test("2.259.0 [경로] 이 PR이 계획 전체인가: 다른 스텝이 모두 들어왔고 임시 통과는 함께 검수하는 것뿐일 때만", () => {
  const st = { step: 3, passed: { 1: 11, 2: 12 }, stepInfo: { 1: held(1), 2: { reviewer: "claude" } }, group: [1, 3] };
  assert.equal(coversPlan(PLAN.steps, st), true); assert.equal(coversPlan([{ id: 1 }], { step: 1 }), true);
  for (const x of [{ group: null, stepInfo: { 1: { reviewer: "claude" }, 2: { reviewer: "claude" } } }, { group: null }, { passed: { 1: 11 } }, { stepInfo: { ...st.stepInfo, 2: { reviewer: "merged", provisional: true } } }]) assert.equal(coversPlan(PLAN.steps, { ...st, ...x }), false, JSON.stringify(x));
});

test("2.259.0 [경로] 스위치는 PR을 여는 곳과 통과를 판정하는 곳 모두에 넘어간다", () => {
  for (const f of ["engine-claude-work.yml", "engine-orchestrator.yml"]) assert.match(fs.readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8"), /ORCH_GATHER: \$\{\{ \(env\.ORCH_GATE_GATHER \|\| vars\.ORCH_GATHER\) \}\}/, f);
});

test("2.261.0 [없음·경계] 미리 검수를 어디서 할까: 정식 검수와 같은 판단이고, 자료가 없거나 깨졌으면 예전처럼 이 스텝만 본다", () => {
  const start = "a".repeat(40), data = (o) => ({ on: true, steps, step: 1, stepInfo: {}, attempt: 1, start, ...o }), alone = { skip: false, group: null, start: null };
  assert.deepEqual(gatherPre(data(), 100), { skip: true, group: null, start: null }, "뒤 스텝과 모음");
  assert.deepEqual(gatherPre(data({ step: 3, stepInfo: { 1: held(10), 2: held(20) } }), 100), { skip: false, group: [1, 2, 3], start }, "마지막 스텝에서 함께");
  assert.deepEqual(gatherPre(data(), GATHER_MAX + 1), alone, "모으기엔 너무 큰 첫 스텝"); assert.deepEqual(gatherPre(data(), null), alone, "줄 수를 모름"); assert.deepEqual(gatherPre(data({ attempt: 2 }), 100), alone, "다시 만드는 스텝");
  assert.deepEqual(gatherPre(data({ step: 2, stepInfo: { 1: held(GATHER_MAX) } }), 9000), { skip: false, group: [1, 2], start }, "커도 함께");
  for (const bad of [null, undefined, {}, [], "x", data({ start: "" }), data({ start: null }), data({ start: "HEAD" }), data({ steps: [] }), data({ steps: null })]) assert.deepEqual(gatherPre(bad, 100), alone, JSON.stringify(bad));
  for (const lines of [0, 100, GATHER_MAX, GATHER_MAX + 1]) for (const step of [1, 2, 3]) for (const info of [{}, { 1: held(50) }]) { const d = data({ step, stepInfo: info }), p = gatherPlan({ ...d, lines }), q = gatherPre(d, lines); assert.deepEqual([q.skip, q.group], [p.gather, p.group]); }
});

test("2.261.0 [경로] 스위치는 구현 준비(미리 검수를 모을지 정할 자료)에도 넘어간다", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8"), prep = y.slice(y.indexOf("id: prep\n"), y.indexOf("- name: Install dependencies"));
  assert.match(prep, /main\.mjs" prepare/); assert.match(prep, /ORCH_GATHER: \$\{\{ \(env\.ORCH_GATE_GATHER \|\| vars\.ORCH_GATHER\) \}\}/);
});
