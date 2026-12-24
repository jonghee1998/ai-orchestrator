import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.148.0: 엔진이 실제로 부르는 모델 이름. 사용자 12-22 "Opus만 5.6"(시험장 5.5 대 5.6 비교와 5.6 바뀐 점 확인 뒤).
// Opus 자리는 claude-opus-5-6, Sonnet은 별칭 sonnet(5.5) 그대로. 이름이 어긋나거나 한 곳이라도 옛 별칭 opus(=5.5)로 넘기면 실패.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { modelFor, POLICY } from "./models.mjs";
import { decideGate } from "./gate.mjs";
import { SANDBOX_REPO } from "./test-switches.mjs";

test("2.252.0 [설정] 생각 줄이기는 켰을 때 만들기에만 붙고, 무거운 모델은 all일 때만·위험 작업과 검수·고치기에는 안 붙는다", () => {
  const on = { ORCH_LOW_EFFORT: "on" };
  assert.equal(C.effortArgs({ model: C.MODEL_LIGHT, mode: "implement", env: on }), "--effort low");
  for (const x of [{ env: {} }, { env: { ORCH_LOW_EFFORT: "off" } }, { env: { ORCH_LOW_EFFORT: "x" } }, { model: C.MODEL_HEAVY }, { model: C.MODEL_FABLE }, { mode: "fix" }, { attempt: 2 }]) assert.equal(C.effortArgs({ model: C.MODEL_LIGHT, mode: "implement", env: on, ...x }), "", JSON.stringify(x));
  const all = { ORCH_LOW_EFFORT: "all" };
  for (const model of [C.MODEL_LIGHT, C.MODEL_HEAVY]) assert.equal(C.effortArgs({ model, mode: "implement", env: all }), "--effort low", model);
  for (const x of [{ risky: true }, { mode: "fix" }, { model: C.MODEL_FABLE }]) assert.equal(C.effortArgs({ model: C.MODEL_HEAVY, mode: "implement", env: all, ...x }), "", JSON.stringify(x));
  assert.equal(C.effortArgs({ model: C.MODEL_LIGHT, mode: "implement", risky: true, env: on }), "", "위험 작업");
  assert.match(fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8"), /effortArgs\(\{[^\n]*attempt, risky: !!C\.riskOf\(/); assert.match(fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8"), /setModel\(run\.plan, step, mode, \{[^\n]*attempt: st\.attempt \?\? 1 \}\)/);
  const wf = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8");
  assert.equal(wf.split("outputs.effort_args").length, 2, "만들기 단계 한 곳에만");
});

test("2.148.0 Opus는 claude-opus-5-6, Sonnet은 별칭 그대로(5.5) — 사람 결정 없이 바꾸지 않음", () => {
  assert.equal(C.OPUS_ID, "claude-opus-5-6");
  assert.match(C.OPUS_ID, /^claude-opus-\d+-\d+$/);
  assert.equal(C.MODEL_LIGHT, "sonnet", "Sonnet 5.6은 쓰지 않기로 함(12-22) — 바꾸려면 사람 결정");
  assert.equal(C.modelId("opus"), "claude-opus-5-6");
  assert.equal(C.modelId("sonnet"), "sonnet");
  assert.equal(C.modelId(C.MODEL_FABLE), C.MODEL_FABLE);
  assert.equal(C.modelId("claude-opus-5-5"), "claude-opus-5-5", "계획이 정식 이름을 적었으면 그대로");
  assert.equal(C.modelIdArgs(`--model ${C.MODEL_FABLE} --fallback-model opus`), `--model ${C.MODEL_FABLE} --fallback-model claude-opus-5-6`);
  assert.equal(C.modelIdArgs("--model sonnet"), "--model sonnet");
  assert.equal(C.modelIdArgs(""), "");
});

test("2.148.0 세 곳(역할별 모델·AI 단계 관문·구현 준비)이 모두 Opus 5.6으로 넘김 — 옛 별칭 '--model opus'가 남지 않음", () => {
  for (const [role, p] of Object.entries(POLICY)) {
    const m = modelFor(role, {});
    assert.equal(m.args, `--model ${p.model === C.MODEL_HEAVY ? "claude-opus-5-6" : "sonnet"}`, role);
    assert.doesNotMatch(m.args, /--model opus\b/, role);
  }
  for (const k of ["opus", "fable", "pm-merge", "pm-unblock"]) assert.doesNotMatch(decideGate(k, {}).args, /model opus\b/, k);
  assert.equal(decideGate("fable", { ORCH_FABLE: "off" }).args, "--model claude-opus-5-6");
  // 구현 준비(main.mjs): 계획이 step.model "opus"라고 적어도 정식 이름으로 넘긴다.
  const pick = C.pickModel({ steps: [{ id: 1, model: "opus" }] }, 1, 0);
  assert.equal(pick.model, "opus");
  assert.equal(C.modelIdArgs(`--model ${pick.model}`), "--model claude-opus-5-6");
  const main = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(main, /setOutput\("model_args", modelArgs\)/);
  assert.match(main, /const modelArgs = C\.modelIdArgs\(swapModelArgs\(/);
});

test("2.148.0 시험장 모델 바꿔 시험(2.147.0)은 정식 이름 바꾸기보다 먼저 — 시험장에서 다른 모델로 계속 비교 가능", () => {
  const live = { GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: JSON.stringify({ until: new Date(Date.now() + 3600_000).toISOString(), models: { opus: "claude-opus-5-5" } }) };
  assert.equal(modelFor("plan-write", live).args, "--model claude-opus-5-5");
  assert.equal(decideGate("opus", live).args, "--model claude-opus-5-5");
  assert.equal(modelFor("plan-write", { ...live, GITHUB_REPOSITORY: "jonghee1998/Quant-Auto-Trade" }).args, "--model claude-opus-5-6");
});
