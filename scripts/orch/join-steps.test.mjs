import "./test-env.mjs";
// 2.249.0 이어지는 스텝을 한 번에. 합쳐도 계획의 글이 빠지지 않고, 함께 돌 수 있던 스텝이 줄을 서지 않고, 모르면 합치지 않는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "./core.mjs";
import { joinOn, joinSteps, joinBody, joinedText, JOIN_MAX_STEPS, JOIN_MAX_DONE, JOIN_MAX_PATHS, JOIN_MAX_CHARS, JOIN_LIGHT_INTO_HEAVY, JOIN_MAX_BODY } from "./join-steps.mjs";
import { SANDBOX_REPO } from "./test-switches.mjs";

const st = (id, o = {}) => ({ id, title: `제목${id}`, task: `할일${id}`, done_when: [`기준${id}`], paths: [`src/f${id}.ts`], ...o });
const body = (steps, o = {}) => `앞글\n\n\`\`\`json\n${JSON.stringify({ goal: "목표", ...o, steps }, null, 2)}\n\`\`\`\n\n뒷글`;
const groups = (steps, o) => joinBody(body(steps, o))?.groups ?? null;
const chars = (n) => "가".repeat(n);

test("2.249.0 [순서] 이어지는 스텝을 차례로 합치고, 작업 설명·완료 기준·중단 조건을 한 글자도 빼지 않는다", () => {
  const steps = [st(1, { stop_if: ["멈춤1"] }), st(2, { needs: [1], stop_if: ["멈춤2"], paths: ["src/f1.ts", "docs/A.md"] })];
  const j = joinBody(body(steps, { context: "맥락", phase: "9", plain: "이름", after: [7], max_retries: 2, auto_merge: false, try: "확인" }));
  assert.deepEqual(j.groups, [[1, 2]]);
  const [s] = j.plan.steps;
  assert.equal(j.plan.steps.length, 1);
  assert.ok(s.task.indexOf("할일1") < s.task.indexOf("할일2") && s.task.indexOf("할일1") > 0, "1부가 먼저");
  assert.match(s.task, /### 1부 \(원래 스텝 1\): 제목1[\s\S]*### 2부 \(원래 스텝 2\): 제목2/);
  assert.match(s.task, /뒤 부가 바꾸라고 하면 뒤 부가 맞다/);
  assert.deepEqual(s.done_when, ["[1부] 기준1", "[2부] 기준2"]);
  assert.deepEqual(s.stop_if, ["[1부] 멈춤1", "[2부] 멈춤2"]);
  assert.deepEqual(s.paths, ["src/f1.ts", "docs/A.md"], "같은 경로는 한 번");
  assert.deepEqual(s.needs, []);
  assert.equal(s.title, "제목1 + 제목2");
  assert.match(j.plan.context, /^맥락\n\n스텝 번호.*원래 스텝 1 = 지금 스텝 1의 1부, 원래 스텝 2 = 지금 스텝 1의 2부/);
  assert.deepEqual([j.plan.after, j.plan.max_retries, j.plan.auto_merge, j.plan.try], [[7], 2, false, "확인"]);
  assert.deepEqual(C.boardFields(j.body), { phase: "9", plain: "이름", join: false });
  assert.ok(j.body.startsWith("앞글") && j.body.endsWith("뒷글"), "계획 블록 밖의 글은 그대로");
  assert.match(joinedText(j.groups), /원래 스텝 1·2 → 스텝 1/);
});

test("2.249.0 [없음] needs·paths를 안 적은 옛 계획도 바로 앞 스텝을 기다리는 것으로 보고 합친다", () => {
  const old = [1, 2].map((id) => ({ id, title: "가", task: "나", done_when: ["다"] }));
  const j = joinBody(body(old));
  assert.deepEqual(j.groups, [[1, 2]]);
  assert.ok(!("paths" in j.plan.steps[0]));
  assert.equal(joinBody(body([old[0]])), null, "스텝 하나");
});

test("2.249.0 [겹침] 함께 돌 수 있는 스텝은 합치지 않고, 합치면 옆 스텝과 경로가 겹치게 될 때도 합치지 않는다", () => {
  assert.equal(groups([st(1, { needs: [] }), st(2, { needs: [] })]), null, "서로 안 기다림");
  assert.equal(groups([st(1, { needs: [] }), st(2, { needs: [1] }), st(3, { needs: [1] })]), null, "앞 스텝을 둘이 기다림");
  assert.equal(groups([st(1, { needs: [] }), st(2, { needs: [] }), st(3, { needs: [1, 2] })]), null, "둘을 기다림");
  // 1→2가 이어지고 3이 따로 도는 계획
  const side = (p3) => groups([st(1, { needs: [] }), st(2, { needs: [1] }), st(3, { needs: [], ...p3 })]);
  assert.deepEqual(side({}), [[1, 2], [3]]);
  assert.equal(side({ paths: ["src/f2.ts"] }), null, "3이 2와만 겹침 — 합치면 3이 1과도 함께 못 돎");
  assert.equal(side({ paths: undefined }), null, "경로를 모름");
  const j = joinBody(body([st(1, { needs: [] }), st(2, { needs: [1] }), st(3, { needs: [] })]));
  assert.equal(C.parallelPlan(j.plan, 2), true, "합친 뒤에도 함께 돎");
});

test("2.249.0 [순서] 거쳐서 기다리는 것까지 적은 needs도 한 줄로 보고, 남은 스텝의 번호와 needs를 새로 맞춘다", () => {
  assert.deepEqual(groups([st(1, { needs: [] }), st(2, { needs: [1] }), st(3, { needs: [1, 2] })]), [[1, 2, 3]]);
  const big = chars(JOIN_MAX_CHARS.sonnet);
  const j = joinBody(body([st(1), st(2, { needs: [1] }), st(3, { needs: [2], task: big }), st(4, { needs: [1, 3], task: big })]));
  assert.deepEqual(j.groups, [[1, 2], [3], [4]]);
  assert.deepEqual(j.plan.steps.map((s) => [s.id, s.needs]), [[1, []], [2, [1]], [3, [1, 2]]]);
  assert.equal(j.plan.steps[1].task, big, "안 합친 스텝의 글은 그대로");
  assert.match(j.plan.context, /원래 스텝 3 = 지금 스텝 2, 원래 스텝 4 = 지금 스텝 3/);
  // 가지가 갈라졌다 모이는 계획: 줄로 이어진 부분만
  const d = joinBody(body([st(1, { needs: [] }), st(2, { needs: [1] }), st(3, { needs: [2] }), st(4, { needs: [2] }), st(5, { needs: [3, 4] })]));
  assert.deepEqual(d.groups, [[1, 2], [3], [4], [5]]);
  assert.deepEqual(d.plan.steps.map((s) => s.needs), [[], [1], [1], [2, 3]]);
});

test("2.249.0 [경계] 스텝 수·글자 수·완료 기준·경로 상한을 넘으면 거기서 끊는다", () => {
  const line = (n, o = {}) => Array.from({ length: n }, (_, i) => st(i + 1, { needs: i ? [i] : [], ...o }));
  assert.equal(JOIN_MAX_STEPS, 3);
  assert.deepEqual(groups(line(5)), [[1, 2, 3], [4, 5]]);
  const pair = (a, b, model) => groups([st(1, { needs: [], task: chars(a - 3), done_when: ["기준1"], model }), st(2, { needs: [1], task: chars(b - 3), done_when: ["기준2"], model })]);
  for (const [model, max] of Object.entries(JOIN_MAX_CHARS)) {
    assert.deepEqual(pair(max - 1000, 1000, model), [[1, 2]], `${model} 상한 딱`);
    assert.equal(pair(max - 1000, 1001, model), null, `${model} 한 글자 넘음`);
  }
  const done = (n) => Array.from({ length: n }, (_, i) => `d${i}`);
  assert.deepEqual(groups([st(1, { done_when: done(JOIN_MAX_DONE - 1) }), st(2, { needs: [1] })]), [[1, 2]]);
  assert.equal(groups([st(1, { done_when: done(JOIN_MAX_DONE) }), st(2, { needs: [1] })]), null);
  const paths = (n) => Array.from({ length: n }, (_, i) => `src/p${i}.ts`);
  assert.deepEqual(groups([st(1, { paths: paths(JOIN_MAX_PATHS - 1) }), st(2, { needs: [1] })]), [[1, 2]]);
  assert.equal(groups([st(1, { paths: paths(JOIN_MAX_PATHS) }), st(2, { needs: [1] })]), null);
});

test("2.249.0 [경로] 모델: 같으면 그대로, 작은 가벼운 스텝만 큰 모델에 붙고, 합친 뒤 모델이 바뀌지 않는다", () => {
  const two = (m1, m2, n1 = 10, n2 = 10) => joinBody(body([st(1, { model: m1, task: chars(n1) }), st(2, { needs: [1], model: m2, task: chars(n2) })]));
  assert.equal(two("opus", "opus").plan.steps[0].model, "opus");
  assert.equal(two(undefined, undefined).plan.steps[0].model, null, "자동은 자동 그대로");
  assert.equal(two("opus", undefined).plan.steps[0].model, "opus");
  assert.equal(two(undefined, "opus").plan.steps[0].model, "opus");
  assert.equal(two("opus", undefined, 10, JOIN_LIGHT_INTO_HEAVY + 1), null, "가벼운 스텝이 큼");
  assert.ok(two("opus", undefined, JOIN_LIGHT_INTO_HEAVY + 1, 10), "큰 모델 스텝의 크기는 안 봄");
  assert.equal(two("fable", "opus"), null, "다른 큰 모델끼리는 안 합침");
  // 위험 경로 때문에 자동으로 opus인 스텝 + 가벼운 스텝
  const risky = joinBody(body([st(1, { paths: ["db/x.sql"] }), st(2, { needs: [1] })]));
  assert.equal(C.pickModel(risky.plan, 1).model, "opus");
  // 합친 묶음의 모델은 언제나 합치기 전 더 큰 쪽
  const title = joinBody(body([st(1, { title: "문서", paths: ["docs/A.md"] }), st(2, { needs: [1], title: "로그인 안내 글", paths: ["docs/B.md"] })]));
  assert.equal(C.pickModel(title.plan, 1).model, "sonnet");
  const mixed = joinBody(body([st(1, { title: "로그인 안내 글", paths: ["docs/A.md"] }), st(2, { needs: [1], paths: ["src/a.ts"] })]));
  assert.equal(C.pickModel(mixed.plan, 1).model, "sonnet", "둘 다 가벼웠는데 제목과 코드 경로가 만나 opus가 되지 않게");
});

test("2.249.0 [빈 값·실패] 계획이 없거나 깨졌거나 화면 시안이거나 join:false면 합치지 않는다", () => {
  for (const b of [undefined, null, "", "글만", "```json\n{깨짐\n```", body([])]) assert.equal(joinBody(b), null);
  const two = [st(1), st(2, { needs: [1] })];
  assert.equal(joinBody(body(two, { join: false })), null);
  assert.ok(joinBody(body(two, { join: true })));
  const long = JOIN_MAX_BODY - body(two).length;   // 합치면 본문이 너무 길어지는 계획은 그대로 둔다
  assert.equal(joinBody(body(two) + chars(long)), null);
  assert.ok(joinBody(body(two) + chars(long - 3000)));
  for (const bad of ["false", 0, "off"]) assert.equal(C.parsePlan(body(two, { join: bad })).ok, false, "참·거짓이 아닌 join은 계획 형식 오류");
  for (const p of [null, undefined, {}, { steps: [] }, { kind: "mockup", steps: two }]) assert.equal(joinSteps(p), null);
});

test("2.249.0 [되풀이] 합친 계획을 다시 넣으면 더 합칠 것이 없을 때 null이고, 합친 본문은 언제나 계획 형식에 맞는다", () => {
  const j = joinBody(body([st(1), st(2, { needs: [1] })]));
  assert.equal(joinBody(j.body), null);
  const five = joinBody(body([1, 2, 3, 4, 5].map((id) => st(id, id > 1 ? { needs: [id - 1] } : {}))));   // 상한에 걸려 둘로 남은 것도 다시 합치지 않는다
  assert.deepEqual(five.groups, [[1, 2, 3], [4, 5]]);
  assert.equal(joinBody(five.body), null);
  const long = joinBody(body([st(1, { title: "가".repeat(200) }), st(2, { needs: [1], title: "나".repeat(200) })])).plan.steps[0];   // 긴 제목: 줄인 것은 제목뿐
  assert.ok(long.title.length <= 200 && long.title.includes("…") && long.task.includes("가".repeat(200)) && long.task.includes("나".repeat(200)));
  // 무작위 계획 300개: 글이 빠지지 않고, 앞뒤 순서가 지켜지고, 함께 돌 수 있던 계획은 합친 뒤에도 함께 돈다
  let seed = 3;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let t = 0; t < 300; t++) {
    const n = 2 + rnd(7);
    const steps = Array.from({ length: n }, (_, i) => st(i + 1, {
      needs: Array.from({ length: i }, (_, k) => k + 1).filter(() => rnd(3) === 0), paths: [`src/x${rnd(6)}.ts`], task: `T${i + 1}T${chars(rnd(5000))}`, ...(rnd(3) ? {} : { model: "opus" }),
    }));
    const b = body(steps), before = C.parsePlan(b).plan, r = joinBody(b);
    if (!r) continue;
    assert.deepEqual(r.groups.flat().sort((x, y) => x - y), steps.map((s) => s.id));
    const at = new Map(r.groups.flatMap((g, i) => g.map((id) => [id, i + 1])));
    for (const s of before.steps) {
      const now = r.plan.steps[at.get(s.id) - 1];
      assert.ok(now.task.includes(s.task));
      assert.ok(s.done_when.every((d) => now.done_when.some((x) => x.endsWith(d))));
      for (const d of s.needs) assert.ok(at.get(d) === at.get(s.id) ? r.groups[at.get(s.id) - 1].indexOf(d) < r.groups[at.get(s.id) - 1].indexOf(s.id) : now.needs.length > 0 && at.get(d) < at.get(s.id));
    }
    if (C.parallelPlan(before, 2)) assert.equal(C.parallelPlan(r.plan, 2), true);
  }
});

test("2.249.0 [설정] 스위치: 없으면 켬, off·읽을 수 없는 값은 끔, 시험장 시험 스위치 join도 듣는다", () => {
  for (const on of [undefined, "", " ", "on", "ON", "true", "1"]) assert.equal(joinOn({ ORCH_JOIN_STEPS: on }), true, String(on));
  for (const off of ["off", "0", "false", "no", "x"]) assert.equal(joinOn({ ORCH_JOIN_STEPS: off }), false, off);
  assert.equal(joinOn(), true);
  const sw = JSON.stringify({ until: new Date(Date.now() + 3600_000).toISOString(), switches: { join: "off" } });
  assert.equal(joinOn({ GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: sw }), false);
  assert.equal(joinOn({ GITHUB_REPOSITORY: "o/r", ORCH_TEST_SWITCHES: sw }), true, "다른 저장소는 안 들음");
});
