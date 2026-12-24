import "./test-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "./core.mjs";
import fs from "node:fs";
import { PLAN_MARK, nearlyDone, lookAt, planBase, baseLost, withAfter, prewritten, baseNote } from "./prewrite.mjs";
import { gate, claudePrompt, codexPrompt } from "./plan-next.mjs";
import { reviewPrompt } from "./plan-review.mjs";
import { revisePrompt } from "./plan-revise.mjs";

const plan = (n, extra = {}) => "```json\n" + JSON.stringify({ goal: "g", steps: Array.from({ length: n }, (_, i) => ({ id: i + 1, title: "t", task: "do", done_when: ["x"], paths: [`src/${i}.mjs`] })), ...extra }) + "\n```";
const withSt = (b, st) => `${b}\n${C.stateMarker(st)}`;
const issue = (number, body, st, more = {}) => ({ number, title: "[plan] 앞", state: "open", created_at: "2026-12-23T00:00:00Z", updated_at: "2026-12-23T00:00:00Z", labels: [{ name: "orch:run" }], body: st ? withSt(body, { v: 1, issue: number, ...st }) : body, ...more });
const one = (st, n = 2) => issue(7, plan(n), st);

test("2.221.0 nearlyDone: 남은 스텝이 PR 하나뿐이거나 없을 때만", () => {
  assert.deepEqual(nearlyDone(one({ status: "reviewing", step: 2, pr: 20, passed: { 1: 10 } })), { number: 7, branch: "orch/run-7-step-2" });
  assert.deepEqual(nearlyDone(one({ status: "fixing", step: 2, attempt: 3, pr: 20, passed: { 1: 10 } })), { number: 7, branch: "orch/run-7-step-2-a3" }, "다시 만든 시도의 갈래");
  assert.deepEqual(nearlyDone(one({ status: "finalizing", step: 2, passed: { 1: 10, 2: 20 } })), { number: 7, branch: null });
  assert.equal(nearlyDone(one({ status: "implementing", step: 2, pr: null, passed: { 1: 10 } })), null, "마지막 스텝을 아직 만드는 중");
  assert.equal(nearlyDone(one({ status: "reviewing", step: 1, pr: 10, passed: {} })), null, "뒤에 스텝이 남음");
  const lanes = { 2: { status: "reviewing", pr: 20 }, 3: { status: "implementing", pr: null } };
  assert.equal(nearlyDone(one({ status: "reviewing", step: 2, pr: 20, passed: { 1: 10 }, lanes }, 3)), null, "같이 도는 스텝이 둘 남음");
  assert.deepEqual(nearlyDone(one({ status: "reviewing", step: 3, pr: null, passed: { 1: 10, 2: 20 }, attempt: 1, lanes: { 3: { status: "reviewing", pr: 30, attempt: 2 } } }, 3)), { number: 7, branch: "orch/run-7-step-3-a2" }, "레인 값을 본다");
  assert.equal(nearlyDone({ ...one({ status: "blocked", step: 2, pr: 20, passed: { 1: 10 } }), labels: [{ name: "orch:blocked" }] }), null, "멈춘 계획");
  assert.equal(nearlyDone(issue(7, plan(1), null)), null);
  assert.equal(nearlyDone(null), null);
});

test("2.221.0 gate: 막는 것이 끝나는 중인 계획 하나뿐일 때만 미리 쓴다", () => {
  const a = one({ status: "reviewing", step: 2, pr: 20, passed: { 1: 10 } });
  const g = (issues) => gate({ auto: true, issues, human: null, mainSha: "m", nowMs: Date.parse("2026-12-23T01:00:00Z"), phases: [{ id: "1" }] });
  assert.deepEqual(g([a]).base, { number: 7, branch: "orch/run-7-step-2" });
  assert.equal(g([]).base, null);
  const mid = { ...one({ status: "implementing", step: 1, passed: {} }), number: 8, body: withSt(plan(2), { v: 1, issue: 8, status: "implementing", step: 1, passed: {} }) };
  assert.equal(g([a, mid]).skip, true, "다른 계획이 한창 도는 중");
  assert.equal(g([a, { ...issue(9, plan(1), null), labels: [] }]).skip, true, "이미 써 둔 계획이 있음");
});

const fakeGh = (map) => ({ get: async (p) => map[p] ?? null });
test("2.221.0 lookAt·planBase: 앞 계획의 결과가 모두 든 갈래를 고르고, 없는 스텝은 알린다", async () => {
  const step = "orch/run-7-step-2", at = { "/git/ref/heads/orch/run-7": {}, [`/git/ref/heads/${step}`]: {}, [`/compare/orch/run-7...${step}`]: { behind_by: 0 } };
  const st = { status: "reviewing", step: 2, pr: 20, passed: { 1: 10 } }, a = one(st);
  const pick = async (map, issue = a) => { const b = await lookAt(fakeGh(map), issue); return b && [b.ref, b.missing.map((s) => s.id)]; };
  assert.deepEqual(await pick(at), [step, []]);
  // 같이 돈 스텝: 스텝 2의 갈래가 갈라진 뒤 스텝 1이 통합 갈래에 합쳐짐 — 스텝 2 갈래에는 스텝 1이 없다
  const lanes = one({ ...st, lanes: { 2: { status: "reviewing", pr: 20, attempt: 1 } } });
  assert.deepEqual(await pick({ ...at, [`/compare/orch/run-7...${step}`]: { behind_by: 2 } }, lanes), ["orch/run-7", [2]]);
  assert.deepEqual(await pick({ ...at, [`/compare/orch/run-7...${step}`]: undefined }), ["orch/run-7", [2]], "비교를 못 하면 담고 있다고 보지 않음");
  assert.deepEqual(await pick({ "/git/ref/heads/orch/run-7": {} }), ["orch/run-7", []], "그사이 합쳐져 스텝 갈래가 지워짐");
  assert.deepEqual(await pick(at, one({ ...st, passed: { 1: 10, 2: 20 }, status: "finalizing" })), ["orch/run-7", []]);
  assert.deepEqual(await pick(at, one({ ...st, status: "implementing", pr: null })), ["orch/run-7", [2]], "마지막 스텝을 다시 만드는 중");
  // 2.252.0: 마지막 스텝 PR이 곧 최종 PR이면 그 스텝은 통합 갈래에 없다
  const fin = one({ ...st, passed: { 1: 10, 2: 20 }, status: "finalizing", finalPr: 20 });
  assert.deepEqual(await pick(at, fin), [step, []]);
  assert.deepEqual(await pick({ "/git/ref/heads/orch/run-7": {} }, fin), ["orch/run-7", [2]], "main에 합쳐져 스텝 갈래가 지워짐");
  assert.deepEqual(await pick({ ...at, [`/compare/orch/run-7...${step}`]: { behind_by: 1 } }, fin), ["orch/run-7", [2]], "통합 갈래가 앞서감");
  assert.equal(await pick({ [`/git/ref/heads/${step}`]: {} }), null, "통합 갈래가 없음");
  const asked = [];
  await lookAt({ get: async (p) => { asked.push(p); return at[p] ?? null; } }, a);
  assert.ok(asked.length && asked.every((p) => /^\/(git\/ref\/heads|compare)\//.test(p)), "PR은 읽지 않음 — 감사 워크플로 토큰에 그 권한이 없음");

  const next = { body: `${PLAN_MARK}\n${plan(1, { after: [7] })}` }, p = C.parsePlan(next.body).plan;
  const see = (issue) => planBase(fakeGh({ ...at, "/issues/7": issue }), next, p);
  assert.deepEqual(await see(a), { number: 7, ref: step, missing: [] });
  assert.match(baseNote(await see(one({ ...st, status: "implementing", pr: null }))), /아래 스텝만 아직 이 폴더에 없다[\s\S]*아직 없는 스텝 2 "t": do/);
  assert.match(baseNote(await see(a)), /모두 만들어졌고/);
  assert.deepEqual(await see({ ...one({ ...st, status: "done" }), state: "closed" }), null, "앞 계획이 끝났으면 main");
  assert.equal(baseNote(null), "");
  await assert.rejects(planBase({ get: async () => { throw new Error("502"); } }, next, p), /502/, "못 읽으면 조용히 main을 보지 않는다");
  assert.equal(await planBase(fakeGh({ ...at, "/issues/7": a }), { body: plan(1, { after: [7] }) }, p), null, "사람이 쓴 계획은 예전처럼 main");
});

test("2.221.0 baseLost: 끝났거나 도는 중이면 null, 취소·멈춤이면 이유", () => {
  const done = { ...one({ status: "done", passed: {} }), state: "closed", labels: [{ name: "orch:done" }] };
  assert.equal(baseLost(done), null);
  assert.equal(baseLost({ ...done, labels: [] }), null, "라벨이 늦게 보여도 상태로");
  assert.equal(baseLost(one({ status: "finalizing", passed: {} })), null);
  assert.equal(baseLost(null), null, "못 읽음은 모름");
  assert.match(baseLost({ ...one({ status: "cancelled" }), labels: [] }), /취소/);
  assert.match(baseLost({ ...one({ status: "blocked", updatedAt: "2026-12-01T00:00:00Z", reason: "x" }), labels: [{ name: "orch:blocked" }] }), /멈춤/);
});

test("2.221.0 withAfter: 다른 칸은 그대로 두고 after만 더한다", () => {
  const b = `앞 글\n${plan(1, { phase: 3 })}\n뒤 글`, out = withAfter(b, 7);
  assert.deepEqual(C.parsePlan(out).plan.after, [7]);
  assert.equal(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(out)[1]).phase, 3);
  assert.ok(out.startsWith("앞 글") && out.endsWith("뒤 글"));
  assert.equal(withAfter(out, 7), out);
  assert.equal(withAfter("계획 없음", 7), "계획 없음");
  assert.equal(prewritten({ body: PLAN_MARK + out }, C.parsePlan(out).plan), true);
  assert.equal(prewritten({ body: out }, C.parsePlan(out).plan), false);
});

test("2.221.0 쓰기·감사·고치기 지시가 모두 앞 계획의 갈래를 보고 있다고 알린다", () => {
  const base = { number: 7, ref: "orch/run-7" }, note = baseNote(base), p = C.parsePlan(plan(1)).plan;
  const review = { round: 1, verdict: "REVISE", findings: [] };
  const all = (b) => [claudePrompt({ repo: "o/r", facts: "", base: b }), codexPrompt({ repo: "o/r", base: b }), reviewPrompt({ plan: p, round: 1, previous: null, reviewer: "claude", base: b }), revisePrompt({ plan: p, review, final: false, base: b })];
  for (const t of all(base)) assert.ok(t.includes(note));
  assert.ok(baseNote({ ...base, missing: [{ id: 2, title: "t", task: "긴 글 ".repeat(5000) }] }).length < 1500, "긴 스텝 설명은 잘라 넣는다");
  for (const t of all(null)) assert.ok(!t.includes("끝나는 중 (이 폴더"));
});

test("2.221.0 세 워크플로가 준비 단계 바로 뒤에 그 갈래를 받고, 못 받으면 결과를 올리지 않는다", () => {
  for (const f of ["next", "review", "revise"]) {
    const y = fs.readFileSync(new URL(`../../.github/workflows/engine-plan-${f}.yml`, import.meta.url), "utf8").split(/\n      - /);
    const i = y.findIndex((s) => s.includes(`plan-${f}.mjs" prepare`));
    assert.match(y[i], /id: prep/);
    assert.match(y[i + 1], /if: steps\.prep\.outputs\.base_ref != ''[\s\S]*uses: actions\/checkout@v4[\s\S]*ref: \$\{\{ steps\.prep\.outputs\.base_ref \}\}[\s\S]*persist-credentials: false/);
    assert.match(y[i + 1], /\n        id: base\n/);
    // 못 받았는데 결과 단계가 돌면 감사는 ERROR로 적혀 120분 뒤 닫히고, 마지막 라운드 고치기는 고치지 않은 계획을 시작시킨다(#951 검수)
    const post = y.filter((s) => s.includes(`plan-${f}.mjs" publish`));
    assert.equal(post.length, 1);
    const cond = /\n        if: (.*)/.exec(post[0])?.[1] ?? "";
    if (cond.includes("always()")) assert.ok(cond.includes("&& steps.base.outcome != 'failure'"), cond); else assert.equal(f, "next");
  }
});
