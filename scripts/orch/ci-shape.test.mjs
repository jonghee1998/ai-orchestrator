// 2.169.0 ci-shape: CI가 전체 테스트를 shard로 나눠 돌리는지 읽기.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hasShardMatrix, shardedFullTests } from "./ci-shape.mjs";
import * as C from "./core.mjs";

test("2.169.0 [경로] hasShardMatrix: matrix 블록 아래 shard 키(퀀트 ci.yml 모양)·한 줄 모양은 참", () => {
  assert.equal(hasShardMatrix("jobs:\n  pytest:\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3]\n"), true);
  assert.equal(hasShardMatrix("    strategy:\n      matrix:   # 나눠 돌림\n\n        # 주석\n        python: ['3.12']\n        shard:\n          - 1\n          - 2\n"), true);
  assert.equal(hasShardMatrix("strategy:\n  matrix: { shard: [1, 2] }\n"), true);
});

test("2.169.0 [없음]·[경계] hasShardMatrix: shard가 matrix 밖·다른 키·주석·글자 안이면 거짓, 빈 값도 거짓", () => {
  assert.equal(hasShardMatrix("    strategy:\n      matrix:\n        node: [20, 22]\n    env:\n      shard: 1\n"), false, "matrix 블록이 끝난 뒤의 shard");
  assert.equal(hasShardMatrix("      matrix:\n        sharded: [1]\n"), false, "비슷한 이름");
  assert.equal(hasShardMatrix("      matrix:\n        # shard: [1, 2]\n        node: [22]\n"), false, "주석");
  assert.equal(hasShardMatrix("      - run: echo 'matrix: shard: 1'\n"), false, "글자 안");
  for (const v of ["", null, undefined, 42]) assert.equal(hasShardMatrix(v), false, String(v));
});

test("2.169.0 [경로]·[실패] shardedFullTests: .github/workflows의 yml·yaml 중 첫 shard 파일, 없거나 못 읽으면 null", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-shape-"));
  try {
    assert.equal(shardedFullTests(dir), null, "workflows 폴더 없음");
    const wf = path.join(dir, ".github", "workflows");
    fs.mkdirSync(wf, { recursive: true });
    fs.writeFileSync(path.join(wf, "a.yml"), "jobs:\n  t:\n    strategy:\n      matrix:\n        node: [22]\n");
    fs.writeFileSync(path.join(wf, "README.md"), "matrix:\n  shard: [1]\n");
    assert.equal(shardedFullTests(dir), null, "yml 아닌 파일은 안 봄");
    fs.writeFileSync(path.join(wf, "ci.yaml"), "jobs:\n  p:\n    strategy:\n      matrix:\n        shard: [1, 2, 3]\n");
    assert.equal(shardedFullTests(dir), "ci.yaml");
    fs.mkdirSync(path.join(wf, "x.yml"));   // 폴더라 못 읽음 → 건너뜀
    assert.equal(shardedFullTests(dir), "ci.yaml");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.169.0 [경로]·[되풀이] core.testsRule: fullInCi면 테스트 규칙 줄을 CI용으로(여러 번 있어도 모두), 아니면·줄이 없으면 그대로", () => {
  const p = `앞\\n${C.IMPL_TESTS}\\n뒤\\n${C.IMPL_TESTS}`;
  const out = C.testsRule(p, { fullInCi: true });
  assert.equal(out.split(C.IMPL_TESTS_CI).length - 1, 2);
  assert.ok(!out.includes(C.IMPL_TESTS));
  assert.match(C.IMPL_TESTS_CI, /전체\(`npm test`\)는 돌리지 않는다/);
  assert.match(C.IMPL_TESTS_CI, /타입 검사/);
  assert.equal(C.testsRule(p, { fullInCi: false }), p);
  assert.equal(C.testsRule(p), p);
  assert.equal(C.testsRule("규칙 없음", { fullInCi: true }), "규칙 없음");
  assert.equal(C.testsRule(null, { fullInCi: true }), "");
  // 구현 지시는 실제로 IMPL_TESTS 줄을 담고 있어 바꿀 수 있다
  const { plan } = C.parsePlan("```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }) + "\n```");
  assert.ok(C.testsRule(C.implementPrompt(plan, 1), { fullInCi: true }).includes(C.IMPL_TESTS_CI));
});

test("2.169.0 [없음] hasShardMatrix: 주석 처리한 한 줄 matrix·run 명령 글·블록 글자 속 matrix는 shard가 아님(검수 지적)", () => {
  assert.equal(hasShardMatrix("    strategy:\n      # matrix: { shard: [1, 2] }\n      fail-fast: false\n"), false, "주석 처리한 한 줄 matrix");
  assert.equal(hasShardMatrix("      - run: echo matrix: { shard: [1, 2] }\n"), false, "따옴표 없는 run 명령 글");
  assert.equal(hasShardMatrix("      - run: \"echo 'matrix: { shard: [1] }'\"\n"), false, "따옴표 안");
  assert.equal(hasShardMatrix("      - run: |\n          cat <<'Y'\n          matrix: { shard: [1, 2] }\n          matrix:\n            shard: [1]\n          Y\n      - run: echo\n"), false, "블록 글자 안");
  assert.equal(hasShardMatrix("      - run: |\n          echo hi\n    strategy:\n      matrix:\n        shard: [1, 2]\n"), true, "블록 글자가 끝난 뒤의 진짜 matrix");
  assert.equal(hasShardMatrix("    strategy:\n      matrix: { node: [22], shard: [1, 2] }   # 나눠 돌림\n"), true, "줄 끝 주석이 있는 한 줄 matrix");
});

test("2.171.0 [버그] core.testsRule: CI 실패 고치기 지시의 '같은 명령(npm test 등)을 로컬에서'도 바꿈 — 2.169.0 뒤에도 이 경로만 전체(퀀트 약 10분)를 다시 돌렸음", () => {
  const { plan } = C.parsePlan("```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }) + "\n```");
  const fix = C.fixPrompt(plan, 1, { round: 1, maxRetries: 3, findings: [], reviewBodies: [], ciFailed: [{ name: "test", url: "https://x/1" }], ciLog: "## 실패한 검사 기록\nnot ok 1 - a" });
  assert.ok(fix.includes(C.FIX_CI_LOCAL), "기본 지시는 예전 그대로");
  const out = C.testsRule(fix, { fullInCi: true });
  assert.ok(!out.includes(C.FIX_CI_LOCAL));
  assert.ok(out.includes(C.FIX_CI_LOCAL_CI));
  assert.ok(out.includes(C.IMPL_TESTS_CI), "작업 규칙 줄도 같이 바뀜");
  assert.ok(!out.includes(C.IMPL_TESTS));
  assert.match(C.FIX_CI_LOCAL_CI, /전체\(`npm test`\)는 다시 돌리지 않는다/);
  assert.match(C.FIX_CI_LOCAL_CI, /실패 기록이 없거나/);
  // 실패 기록 덩어리는 지시 속 순서대로 '아래'에 있음
  assert.ok(out.indexOf(C.FIX_CI_LOCAL_CI) < out.indexOf("## 실패한 검사 기록"));
  // fullInCi 아니면 글자 하나까지 그대로, CI 실패가 없는 고치기에는 그 줄 자체가 없음
  assert.equal(C.testsRule(fix, { fullInCi: false }), fix);
  const review = C.fixPrompt(plan, 1, { round: 1, maxRetries: 3, findings: [{ path: "a.js", line: 1, body: "b" }], reviewBodies: [], ciFailed: [] });
  assert.ok(!review.includes(C.FIX_CI_LOCAL));
  assert.ok(!C.testsRule(review, { fullInCi: true }).includes(C.FIX_CI_LOCAL_CI));
});

test("2.173.0 [경로] core.testsRule: main 충돌 풀기 지시의 '테스트(npm test 등 이 저장소의 검사)를 실행해'도 CI용으로 — 작업 규칙 줄도 같이", () => {
  const plan = { goal: "목표", steps: [{ id: 1, title: "t", task: "x" }] };
  const merge = C.mergePrompt(plan, 1, ["a.mjs"]);
  assert.ok(merge.includes(C.MERGE_TESTS), "기본 지시는 예전 그대로");
  const out = C.testsRule(merge, { fullInCi: true });
  assert.ok(!out.includes(C.MERGE_TESTS));
  assert.ok(out.includes(C.MERGE_TESTS_CI));
  assert.ok(out.includes(C.IMPL_TESTS_CI) && !out.includes(C.IMPL_TESTS), "작업 규칙 줄도 바뀜");
  assert.match(C.MERGE_TESTS_CI, /전체\(`npm test`\)는 다시 돌리지 않는다/);
  assert.match(C.MERGE_TESTS_CI, /충돌을 푼 파일/);
  assert.equal(C.testsRule(merge, { fullInCi: false }), merge, "나눠 돌리지 않는 저장소는 글자 하나까지 그대로");
  // 다른 지시에는 이 줄이 없어 바뀌지 않음
  const { plan: full } = C.parsePlan("```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }) + "\n```");
  assert.ok(!C.testsRule(C.implementPrompt(full, 1), { fullInCi: true }).includes(C.MERGE_TESTS_CI));
});
