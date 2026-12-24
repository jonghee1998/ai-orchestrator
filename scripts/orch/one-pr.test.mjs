import "./test-env.mjs";
// 엔진 2.258.0: 한 단계 계획의 스텝 PR을 처음부터 main으로 열지, 통과했을 때 바로 반영해도 되는지. 실제 흐름은 flow.test '2.258.0'.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { onePrOn, opensToMain, notToMain } from "./one-pr.mjs";
import { lookAt } from "./prewrite.mjs";
import * as C from "./core.mjs";

test("2.258.0 [빈 값] 스위치: 비었으면 켬, 읽을 수 없는 값은 끔", () => {
  for (const v of [undefined, "", " ", "on", "ON", "1", "true"]) assert.equal(onePrOn({ ORCH_ONE_PR: v }), true, String(v));
  for (const v of ["off", "0", "false", "maybe"]) assert.equal(onePrOn({ ORCH_ONE_PR: v }), false, v);
});

test("2.258.0 [없음] 뒤진 수를 모르면 main으로 열지도, 바로 반영하지도 않는다", () => {
  const open = { on: true, whole: true, behind: 0 }, land = { whole: true, on: true, provisional: false, autoMerge: true, screenGate: false, behind: 0, leftBehind: 0, foreign: 0, cancelling: false };
  for (const behind of [0, 3]) assert.equal(opensToMain({ ...open, behind }), true); assert.equal(notToMain(land), null);
  for (const x of [{ on: false }, { whole: false }, { whole: undefined }, { lane: 1 }, { mockup: true }, { behind: null }, { behind: undefined }]) assert.equal(opensToMain({ ...open, ...x }), false, JSON.stringify(x));
  for (const x of [{ on: false }, { whole: false }, { whole: undefined }, { provisional: true }, { autoMerge: false }, { autoMerge: undefined }, { screenGate: true }, { screenGate: null }, { behind: 2 }, { behind: undefined }, { leftBehind: 1 }, { leftBehind: undefined }, { foreign: 1 }, { foreign: undefined }, { cancelling: true }]) assert.equal(typeof notToMain({ ...land, ...x }), "string", JSON.stringify(x));
});

test("2.258.0 [겹침] 다음 계획을 미리 쓸 때: 앞 계획이 막 main에 바로 들어가 스텝 갈래가 지워졌으면 옛 통합 갈래가 아니라 main을 본다", async () => {
  const p = { goal: "g", steps: [{ id: 1, title: "s", task: "t", done_when: ["npm test 통과"] }] }, fence = "```";
  const issue = { number: 5, state: "open", labels: [{ name: C.LABELS.run }], body: C.composeBody(`글\n\n${fence}json\n${JSON.stringify(p)}\n${fence}`, p, { v: 1, status: "reviewing", step: 1, pr: 9, passed: {}, updatedAt: new Date().toISOString() }) };
  const gh = (ahead) => ({ get: async (u) => (u.startsWith("/compare/main...") ? { ahead_by: ahead } : u.endsWith("-step-1") ? null : {}) });
  assert.equal(await lookAt(gh(0), issue), null);
  assert.deepEqual(await lookAt(gh(1), issue), { number: 5, ref: C.runBranch(5), missing: [] });
});

test("2.258.0 [경로] 스위치는 PR을 여는 곳(claude-work 마무리)과 통과를 판정하는 곳(순찰) 모두에 넘어간다", () => {
  for (const f of ["engine-claude-work.yml", "engine-orchestrator.yml"]) assert.match(fs.readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8"), /ORCH_ONE_PR: \$\{\{ \(env\.ORCH_GATE_ONE_PR \|\| vars\.ORCH_ONE_PR\) \}\}/, f);
});
