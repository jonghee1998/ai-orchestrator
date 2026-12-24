import "./test-env.mjs";
// 2.262.0 큰 스텝은 코드와 테스트를 동시에: 나누는 때, 지시에 꼭 있어야 하는 말, 권한을 넓히지 않음.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { splitOn, splitStep, SPLIT_CHARS, SPLIT_RULE } from "./split-write.mjs";

const step = (n, o = {}) => ({ id: 1, title: "t", task: "테스트도 쓴다 ".padEnd(n, "가"), done_when: [], ...o });

test("2.262.0 [빈 값·설정] 스위치: 비었거나 모르는 값이면 끔, on일 때만 켬", () => {
  for (const v of ["on", "ON", " on ", "1", "true"]) assert.equal(splitOn({ ORCH_SPLIT_WRITE: v }), true, v);
  for (const v of [undefined, "", "off", "0", "maybe"]) assert.equal(splitOn({ ORCH_SPLIT_WRITE: v }), false, String(v));
});

test("2.262.0 [경계] 지시와 완료 기준을 더한 글자 수가 딱 상한이면 나누고, 한 글자 모자라면 나누지 않는다", () => {
  assert.equal(splitStep(step(SPLIT_CHARS), { on: true }), true); assert.equal(splitStep(step(SPLIT_CHARS - 1), { on: true }), false);
  const half = step(SPLIT_CHARS / 2, { done_when: ["나".repeat(SPLIT_CHARS / 2 - 1)] }); assert.equal(splitStep(half, { on: true }), true, "줄바꿈까지 더해 딱 상한");
});

test("2.262.0 [경로·없음] 꺼짐·다시 만들기·테스트를 쓰지 않는 스텝·빈 스텝은 나누지 않는다", () => {
  const big = step(SPLIT_CHARS); assert.equal(splitStep(big, { on: false }), false); assert.equal(splitStep(big, { on: true, attempt: 1 }), true); assert.equal(splitStep(big, { on: true, attempt: 2 }), false);
  assert.equal(splitStep({ id: 1, task: "문서만 고친다".padEnd(SPLIT_CHARS, "가"), done_when: [] }, { on: true }), false); for (const s of [undefined, {}, { task: "" }]) assert.equal(splitStep(s, { on: true }), false);
  for (const t of ["tests/a.test.mjs", "add a test for x", "pytest tests/"]) assert.equal(splitStep({ task: t.padEnd(SPLIT_CHARS, "가") }, { on: true }), true, t);
});

test("2.262.0 [순서·겹침] 지시: 약속(경우 표)을 먼저 정하고, 하위 AI는 테스트 파일만 쓰며, 끝나기 전에 끝내지 않고, 못 부르면 직접 쓴다", () => {
  const at = (re) => { const i = SPLIT_RULE.search(re); assert.ok(i >= 0, String(re)); return i; };
  assert.ok(at(/CASES\.md` 경우 표를 먼저/) < at(/Agent 도구를 한 번 불러/)); assert.ok(at(/Agent 도구를 한 번 불러/) < at(/기다리지 말고 코드와 문서를/)); assert.ok(at(/기다리지 말고 코드와 문서를/) < at(/둘 다 끝나면 관련 테스트를 돌려/));
  for (const re of [/테스트 파일만 쓴다\. 코드·문서·`\.orch\/`는 고치지 않는다/, /테스트를 느슨하게 하거나 지우지 않는다/, /끝나기 전에 작업을 끝내지 않는다/, /부르지 못하거나 결과가 없으면 테스트도 직접 쓴다/]) assert.match(SPLIT_RULE, re);
});

test("2.262.0 [설정] 워크플로: 준비 단계가 스위치를 받고, 구현 AI의 허용 도구에 Agent가 이미 있다(권한을 더하지 않음)", () => {
  const steps = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8").split(/\n      - /), named = (n) => steps.find((s) => s.startsWith(`name: ${n}\n`));
  assert.match(named("Prepare branch and prompt"), /ORCH_SPLIT_WRITE: \$\{\{ \(env\.ORCH_GATE_SPLIT_WRITE \|\| vars\.ORCH_SPLIT_WRITE\) \}\}/); assert.match(named("Claude"), /--allowedTools "[^"]*\bAgent\b/);
});
