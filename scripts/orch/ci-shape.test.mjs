// 2.169.0 ci-shape: CI가 전체 테스트를 shard로 나눠 돌리는지 읽기.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hasShardMatrix, shardedFullTests, fullSuiteCommand, FULL_SUITE_BLOCK, shellSegments, splitsPytest, pytestRule, PYTEST_SPLIT_RULE } from "./ci-shape.mjs";
import { spawnSync } from "node:child_process";
import { guardDecision, settingsJson, guardSettingsJson } from "./tool-time.mjs";
import * as TT from "./tool-time.mjs";
import * as CC from "./case-check.mjs";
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

// ---- 2.192.0 [시간] 전체 테스트 막기: 지시만으로는 계획 맥락·완료 기준의 'npm test 통과'와 도구 규칙 줄의 `npm test`에 밀려
// 퀀트 구현 AI가 전체를 계속 돌렸다(#679 Step 3 `node --test && python3 -m pytest` 9분 07초, 12-21~23 구현 잡 38개 중 전체 테스트 45분).
test("2.192.0 [경로] fullSuiteCommand: 전체 테스트 명령(npm test·npm run test·npm t, 인자 없는·뿌리 폴더 pytest, 파일 없는 node --test)은 그 조각을 돌려줌", () => {
  for (const [cmd, hit] of [
    ["npm test", "npm test"], ["npm run test", "npm run test"], ["npm t", "npm t"],
    ["npm test 2>&1 | tail -30", "npm test"],
    ["python3 -m pytest", "python3 -m pytest"], ["python3 -m pytest -q -n auto tests", "python3 -m pytest -q -n auto tests"],
    ["pytest tests/", "pytest tests/"], ["python -m pytest .", "python -m pytest ."],
    ["node --test", "node --test"], ["node --test tests/", "node --test tests/"],
    ["node --test tests/a.test.mjs && python3 -m pytest", "python3 -m pytest"],   // #679 Step 3의 모양: 뒤 조각이 전체
    ["npm run typecheck && npm test", "npm test"], ["cd web && npm test", "npm test"], ["CI=1 npm test", "CI=1 npm test"],
    ["python3 -m pytest -q --durations=20 tests", "python3 -m pytest -q --durations=20 tests"],
    // 스스로 검수: npm은 `--` 뒤 인자를 test 스크립트 마지막 명령에만 붙여(퀀트 `… && python3 -m pytest -q -n auto tests`) 그래도 전체
    ["npm test -- tests/x.test.mjs", "npm test -- tests/x.test.mjs"],
    // glob은 사실상 전체(퀀트 테스트 파일은 모두 test_*.py), 내보내기 대상·--junitxml 값은 파일 인자가 아님
    ["python3 -m pytest -q tests/test_*.py", "python3 -m pytest -q tests/test_*.py"], ["pytest tests/*", "pytest tests/*"],
    ["python3 -m pytest -q > logs/out.txt", "python3 -m pytest -q"], ["python3 -m pytest -q --junitxml /tmp/r.xml", "python3 -m pytest -q --junitxml /tmp/r.xml"],
  ]) assert.equal(fullSuiteCommand(cmd), hit, cmd);
});

test("2.192.0 [경로]·[경계] fullSuiteCommand: 파일·경로·:: 인자, -k·--test-name-pattern으로 고른 실행, 다른 명령은 null(막지 않음)", () => {
  for (const cmd of [
    "npm run typecheck", "python3 -m pytest -q tests/test_a.py 2>&1", "python3 -m pytest -q tests/test_a.py > o.txt", "npm run test:node", "npm run build",
    "python3 -m pytest -q tests/test_x.py", "pytest tests/test_a.py::test_b", "python3 -m pytest tests/lab/", "python3 -m pytest -k shard",
    "node --test scripts/orch/x.test.mjs", "node --test --test-name-pattern=shard",
    "node scripts/x.mjs", "python3 -c 'print(1)'", "git diff", "grep -n npm README.md",
  ]) assert.equal(fullSuiteCommand(cmd), null, cmd);
  for (const v of [null, undefined, "", "   ", 3, {}]) assert.equal(fullSuiteCommand(v), null);
  // 값을 받는 깃발의 값은 파일로 치지 않는다 — `-k tests/x`는 이름 고르기라 막지 않고, `-n 4`만 있으면 전체
  assert.equal(fullSuiteCommand("python3 -m pytest -n 4"), "python3 -m pytest -n 4");
  assert.equal(fullSuiteCommand("python3 -m pytest --ignore tests/slow"), "python3 -m pytest --ignore tests/slow");
});

test("2.192.0 [실패]·[빈 값] guardDecision: Bash 전체 테스트만 막고 이유에 CI 파일 이름·관련 테스트 예를 담음, 깨진 입력·다른 도구는 막지 않음", () => {
  const d = guardDecision({ tool_name: "Bash", tool_input: { command: "npm run typecheck && npm test" } }, "ci.yml");
  assert.equal(d.block, true);
  assert.equal(d.hit, "npm test");
  assert.equal(d.reason, FULL_SUITE_BLOCK("ci.yml"));
  assert.match(d.reason, /CI\(ci\.yml\)/);
  assert.match(d.reason, /python3 -m pytest -q tests\/test_x\.py/);
  assert.match(d.reason, /`npm test -- 파일`은 저장소 test 스크립트 전체를 돌리므로 막힘/);   // 스스로 검수: 예전 안내는 이걸 권했음
  for (const bad of [null, undefined, "x", {}, { tool_name: "Read", tool_input: { command: "npm test" } }, { tool_name: "Bash" }, { tool_name: "Bash", tool_input: { command: "python3 -m pytest tests/test_a.py" } }])
    assert.equal(guardDecision(bad, "ci.yml").block, false);
});

test("2.192.0 [경로] settingsJson·guardSettingsJson: shard 저장소면 Bash 앞 막기 훅을 더하고(시간 재기 훅은 그대로), 아니면 예전 설정·빈 설정", () => {
  const plain = settingsJson("/x/tool-time.mjs", "/l.jsonl");
  assert.deepEqual(settingsJson("/x/tool-time.mjs", "/l.jsonl", { guard: null }), plain);
  assert.equal(plain.hooks.PreToolUse.length, 1);
  const g = settingsJson("/x/tool-time.mjs", "/l.jsonl", { guard: "ci.yml" });
  assert.deepEqual(g.hooks.PreToolUse[0], plain.hooks.PreToolUse[0]);
  // 구현 잡: 막기 훅도 시간 기록 파일을 받아 막은 호출 표시를 남김(아래 summarize 테스트)
  assert.deepEqual(g.hooks.PreToolUse[1], { matcher: "Bash", hooks: [{ type: "command", command: "node '/x/tool-time.mjs' guard 'ci.yml' '/l.jsonl'", timeout: 5 }] });
  assert.deepEqual(g.hooks.PostToolUse, plain.hooks.PostToolUse);
  assert.deepEqual(guardSettingsJson("/x/tool-time.mjs", null), {});
  assert.deepEqual(guardSettingsJson("/x/tool-time.mjs", "ci.yml").hooks.PreToolUse, [{ matcher: "Bash", hooks: [{ type: "command", command: "node '/x/tool-time.mjs' guard 'ci.yml'", timeout: 5 }] }]);
});

test("2.192.0 [실패]·[경로] 훅 명령을 실제로 돌리면: 전체 테스트는 종료 코드 2와 이유(stderr), 관련 테스트·깨진 입력은 0 — Claude Code는 2를 '막음'으로 읽음", () => {
  const script = fileURLToPathSafe(new URL("./tool-time.mjs", import.meta.url));
  const run = (input) => spawnSync(process.execPath, [script, "guard", "ci.yml"], { input, encoding: "utf8" });
  const a = run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "python3 -m pytest -q" } }));
  assert.equal(a.status, 2);
  assert.match(a.stderr, /CI\(ci\.yml\)가 전체 테스트를/);
  assert.match(a.stderr, /막은 명령: python3 -m pytest -q/);
  assert.equal(run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "python3 -m pytest -q tests/test_a.py" } })).status, 0);
  assert.equal(run("깨진 입력").status, 0);
  assert.equal(run("").status, 0);
});

test("2.192.0 [경로] guard-settings·settings 명령: shard 저장소 폴더에서는 막기 훅이 든 설정, 아닌 폴더에서는 빈 설정·예전 설정", () => {
  const script = fileURLToPathSafe(new URL("./tool-time.mjs", import.meta.url));
  const mk = (shard) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-"));
    fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".github", "workflows", "ci.yml"), shard ? "jobs:\n  t:\n    strategy:\n      matrix:\n        shard: [1, 2, 3]\n" : "jobs:\n  t:\n    runs-on: x\n");
    return dir;
  };
  for (const shard of [true, false]) {
    const dir = mk(shard);
    const out = path.join(dir, "g.json");
    assert.equal(spawnSync(process.execPath, [script, "guard-settings", out], { cwd: dir }).status, 0);
    const g = JSON.parse(fs.readFileSync(out, "utf8"));
    if (shard) assert.equal(g.hooks.PreToolUse[0].hooks[0].command.endsWith("guard 'ci.yml'"), true); else assert.deepEqual(g, {});
    const s = path.join(dir, "s.json");
    assert.equal(spawnSync(process.execPath, [script, "settings", s], { cwd: dir, env: { ...process.env, RUNNER_TEMP: dir } }).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(s, "utf8")).hooks.PreToolUse.length, shard ? 2 : 1);
  }
});

test("2.192.0 [버그] core.testsRule: 구현 지시의 도구 규칙 줄(`npm test`·타입 검사·빌드 실행)도 CI용(관련 테스트 파일, 전체는 엔진이 막음)으로 — 실제 implementPrompt에서", () => {
  const { plan } = C.parsePlan("```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }) + "\n```");
  const p = C.implementPrompt(plan, 1);
  assert.ok(p.includes(C.IMPL_TOOL_RULE), "기본 지시에 도구 규칙 줄이 상수 그대로");
  const ci = C.testsRule(p, { fullInCi: true });
  assert.ok(!ci.includes(C.IMPL_TOOL_RULE) && ci.includes(C.IMPL_TOOL_RULE_CI));
  assert.ok(ci.includes(C.IMPL_TESTS_CI));
  assert.ok(!/검증 명령\(`npm test`/.test(ci), "CI 저장소 지시에 'npm test를 검증 명령으로' 문장이 남지 않음");
  assert.match(C.IMPL_TOOL_RULE_CI, /엔진이 이 작업에서 전체 테스트 명령을 막는다/);
  assert.equal(C.testsRule(p, { fullInCi: false }), p);
});

test("2.192.0 [경로] 워크플로: 막기 설정 단계(실패해도 빈 설정)를 구현 Claude 앞에서 만들고, 뒤에 이어 가는 Claude 다섯 단계(경우 표 채우기 둘·미리 검수·지적 고치기 둘)가 모두 --settings로 받음", () => {
  const yml = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8");
  const step = (name) => { const i = yml.indexOf(`      - name: ${name}`); assert.ok(i > 0, name); const j = yml.indexOf("\n      - name:", i + 1); return yml.slice(i, j < 0 ? undefined : j); };
  const g = step("Full-test guard hook (전체 테스트 막기");
  assert.match(g, /tool-time\.mjs" guard-settings "\$RUNNER_TEMP\/orch-guard-settings\.json" \|\| echo '\{\}' > "\$RUNNER_TEMP\/orch-guard-settings\.json"/);
  assert.match(g, /continue-on-error: true/);
  assert.equal(g.match(/if: (.*)/)[1], "steps.prep.outputs.skip != 'true'", "구현이 Codex여도 뒤 Claude 단계가 쓰니 건너뛰기만 아니면 만든다");
  // 구현 Claude 단계 자체는 시간 재기 설정(같은 막기 훅 포함)을 쓴다
  assert.match(step("Claude\n"), /--settings \$\{\{ runner\.temp \}\}\/orch-tool-time-settings\.json/);
  const names = ["Claude (경우 표 채우기, 2.107.0)", "Claude (경우 표 채우기, 이어가기 실패", "Claude (미리 검수, 2.129.0)", "Claude (미리 검수 지적 고치기", "Claude (미리 검수 2차 지적 고치기"];
  for (const n of names) {
    // 2.208.0: 미리 검수는 시간 재기까지 든 자기 설정(orch-prereview-settings, 같은 막기 훅 포함)을 쓴다
    const want = n.startsWith("Claude (미리 검수, ") ? "orch-prereview-settings.json" : "orch-guard-settings.json";
    assert.ok(step(n).includes(`--settings \${{ runner.temp }}/${want}`), n);
    assert.ok(yml.indexOf("Full-test guard hook (전체 테스트 막기") < yml.indexOf(`      - name: ${n}`), `${n}보다 앞`);
  }
  // 이 워크플로의 claude-code-action 단계는 모두 막기 훅이 든 설정을 받는다(새 Claude 단계가 빠지지 않게)
  const claudeSteps = yml.split("\n      - name: ").filter((b) => /uses: anthropics\/claude-code-action/.test(b));
  assert.equal(claudeSteps.length, names.length + 1);
  for (const b of claudeSteps) assert.match(b, /--settings \$\{\{ runner\.temp \}\}\/orch-(tool-time|guard|prereview)-settings\.json/, b.split("\n")[0]);
});

test("2.192.0 [실패]·[순서] summarize: 막기 훅이 막은 호출(blocked 표시)은 0초 실패 — 표시가 앞 기록보다 먼저 와도(두 훅이 같이 돎) '끝나지 않은 호출'로 다음 호출까지 시간이 붙지 않음", () => {
  for (const order of ["pre-first", "mark-first"]) {
    const pre = { t: 1000, e: "pre", id: "b1", tool: "Bash", shape: "npm test" };
    const mark = { t: order === "pre-first" ? 1003 : 998, e: "post", id: "b1", tool: "Bash", shape: "npm test", fail: true, blocked: true };
    const lines = [pre, mark, { t: 61_000, e: "pre", id: "r1", tool: "Read", shape: "Read" }, { t: 61_010, e: "post", id: "r1", tool: "Read", shape: "Read" }].map((x) => JSON.stringify(x));
    const sum = TT.summarize(order === "pre-first" ? lines : [lines[1], lines[0], lines[2], lines[3]]);
    const row = sum.rows.find((r) => r.shape === "npm test");
    assert.deepEqual({ ms: row.ms, n: row.n, open: row.open, fail: row.fail }, { ms: 0, n: 1, open: 0, fail: 1 }, order);
  }
  // 표시가 없으면 예전처럼 끝나지 않은 호출(다음 호출까지) — 바꾸지 않은 동작
  const old = TT.summarize([{ t: 1000, e: "pre", id: "b1", tool: "Bash", shape: "npm test" }, { t: 61_000, e: "pre", id: "r1", tool: "Read", shape: "Read" }, { t: 61_010, e: "post", id: "r1", tool: "Read", shape: "Read" }].map((x) => JSON.stringify(x)));
  assert.equal(old.rows.find((r) => r.shape === "npm test").open, 1);
});

test("2.192.0 [경로] 훅 명령이 기록 파일을 받으면 막을 때 그 호출의 표시(blocked)를 남기고, 안 막으면 아무것도 안 씀", () => {
  const script = fileURLToPathSafe(new URL("./tool-time.mjs", import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-log-"));
  const log = path.join(dir, "t.jsonl");
  fs.writeFileSync(log, "");
  const run = (cmd, id) => spawnSync(process.execPath, [script, "guard", "ci.yml", log], { input: JSON.stringify({ tool_name: "Bash", tool_use_id: id, tool_input: { command: cmd } }), encoding: "utf8" });
  assert.equal(run("python3 -m pytest -q tests/test_a.py", "ok1").status, 0);
  assert.equal(fs.readFileSync(log, "utf8"), "");
  assert.equal(run("npm test", "bad1").status, 2);
  const recs = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(recs.length, 1);
  assert.deepEqual({ e: recs[0].e, id: recs[0].id, shape: recs[0].shape, fail: recs[0].fail, blocked: recs[0].blocked }, { e: "post", id: "bad1", shape: "npm test", fail: true, blocked: true });
});

test("2.192.0 [버그] case-check.ciVerifyRule: 이어 가기 지시(검증 돌리기·경우 표 채우기·도구 규칙 보완)의 '전체 검증 명령 한 번'도 CI 저장소면 관련 테스트로, 아니면 그대로", () => {
  for (const p of [CC.verifyPrompt({ mode: "implement" }), CC.retryPrompt({ code: ["a.py"], groups: [] }, { verifyMissing: true }), CC.rulesPrompt({ misses: ["스킬 x"], verifyMissing: true })]) {
    assert.ok(p.includes(CC.FULL_VERIFY), "기본 지시에 전체 검증 말이 상수 그대로");
    const ci = CC.ciVerifyRule(p, { fullInCi: true });
    assert.ok(!ci.includes(CC.FULL_VERIFY) && ci.includes(CC.FULL_VERIFY_CI));
    assert.equal(CC.ciVerifyRule(p, { fullInCi: false }), p);
    assert.equal(CC.ciVerifyRule(p), p);
  }
  assert.equal(CC.ciVerifyRule(null, { fullInCi: true }), "");
});

function fileURLToPathSafe(u) { return decodeURIComponent(u.pathname); }

test("2.192.0 [빈 값]·[경계] core.afterStartText: 방금 끝난 계획이 after에 있으면 그 번호만, 없으면(순찰·다른 계획) after 전부 — '#null'·엉뚱한 번호 없음(#895 검수 참고)", () => {
  assert.equal(C.afterStartText(5, [5]), "▶️ 선행 계획 #5이 끝나 시작합니다.");
  assert.equal(C.afterStartText(5, [3, 5]), "▶️ 선행 계획 #5이 끝나 시작합니다.");
  assert.equal(C.afterStartText(7, [3, 5]), "▶️ 선행 계획 #3, #5이 끝나 시작합니다.");   // 2.191.2는 '#7'
  assert.equal(C.afterStartText(null, [3]), "▶️ 선행 계획 #3이 끝나 시작합니다.");
  assert.ok(!/#null|#undefined/.test(C.afterStartText(undefined, [3])));
  assert.equal(C.afterStartText(5, undefined), "▶️ 선행 계획 이 끝나 시작합니다.");   // after가 없으면 이 함수를 부르지 않는다(main: w.plan.after?.length)
});

test("2.192.0 [경로]·[빈 값] fullSuiteCommand(검수 #898 반영): 줄 이음·따옴표·heredoc·매개변수 테스트 이름은 명령으로 잘못 읽지 않고, 감싸기·npm 깃발·subshell 속 전체는 막음", () => {
  // 여러 줄로 쓴 관련 테스트 — `\` 줄 이음을 합쳐 파일 인자를 봄
  assert.equal(fullSuiteCommand("python3 -m pytest -q \\\n  tests/test_a.py \\\n  tests/test_b.py"), null);
  assert.equal(fullSuiteCommand("node --test \\\n  tests/a.test.mjs"), null);
  // 따옴표 안 글(커밋 메시지)·heredoc 본문(SUMMARY 쓰기)은 명령이 아님
  assert.equal(fullSuiteCommand('git commit -m "feat: x\n\nnpm test 통과"'), null);
  assert.equal(fullSuiteCommand('git commit -m "fix x; npm test 통과"'), null);
  assert.equal(fullSuiteCommand("echo 'npm test' && ls"), null);
  assert.equal(fullSuiteCommand("cat > .orch/SUMMARY.md <<EOF\nnpm test 는 CI가 함\nEOF\nnpm run typecheck"), null);
  assert.equal(fullSuiteCommand("cat <<'EOF' > x\npytest\nEOF\npython3 -m pytest"), "python3 -m pytest", "heredoc 뒤 진짜 명령은 봄");
  // 매개변수 테스트 이름(pytest 실패 목록 모양)·따옴표로 감싼 파일·명령 치환으로 만든 파일 목록은 고른 실행
  assert.equal(fullSuiteCommand("python3 -m pytest -q tests/test_a.py::test_b[x-1]"), null);
  assert.equal(fullSuiteCommand('python3 -m pytest -q "tests/test a.py"'), null);
  assert.equal(fullSuiteCommand("python3 -m pytest -q $(git diff --name-only | grep test_)"), null);
  // 테스트를 돌리지 않는 pytest 깃발, 붙여 쓴 -k, 스크립트 인자인 --test, 다른 패키지(--prefix)
  for (const c of ["pytest --version", "pytest --co -q", "pytest -kshard", "node scripts/x.mjs --test", "npm --prefix web test"]) assert.equal(fullSuiteCommand(c), null, c);
  // 감싸기·npm 깃발·subshell·뒤에서 돌리기 속 전체는 그대로 막음
  for (const [c, hit] of [["timeout 600 npm test", "timeout 600 npm test"], ["(cd web && npm test)", "npm test"], ["npm run -s test", "npm run -s test"], ["npm test &", "npm test"], ["node --import ./x.mjs --test", "node --import ./x.mjs --test"]]) assert.equal(fullSuiteCommand(c), hit, c);
});

test("2.192.0 [경계] shellSegments: 조각·낱말 나누기 — 따옴표 벗김, 내보내기 대상 뺌, 파이프 뒤 안 봄, 명령 치환은 모름 표시, 닫히지 않은 따옴표도 예외 없이", () => {
  const t = (c) => shellSegments(c).map((s) => s.words.map((w) => (w.dyn ? `<${w.text}>` : w.text)).join(" "));
  assert.deepEqual(t("a 'b c' && d \"e;f\" | tail -3; g > out.txt 2>&1"), ["a b c", "d e;f", "g"]);
  assert.deepEqual(t("x $(y z) w"), ["x <> w"]);
  assert.deepEqual(t("x `y`"), ["x <>"]);
  assert.deepEqual(t("a # 주석 npm test\nb"), ["a", "b"]);
  assert.deepEqual(t("echo 'unterminated"), ["echo unterminated"]);
  assert.deepEqual(t(""), []);
});

test("2.227.0 splitsPytest: npm test가 pytest를 나눠 돌리는 저장소만", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "split-"));
  const is = (test) => { fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test } })); return splitsPytest(dir); };
  try {
    for (const t of ["npm run test:node && python3 -m pytest -q -n auto tests", "pytest -n4", "pytest -n 4 tests", "python -m pytest --numprocesses=auto", "PYTHONPATH=. pytest --numprocesses logical", "pytest -n 16"]) assert.equal(is(t), true, t);
    for (const t of ["python3 -m pytest -q tests", "pytest -n 0", "pytest -n 1", "pytest -n", "echo pytest -n auto", "node --test && head -n 4 x", "pytest -q && head -n 4 x", "node --test", ""]) assert.equal(is(t), false, t);
    fs.writeFileSync(path.join(dir, "package.json"), "{");
    assert.equal(splitsPytest(dir), false, "깨진 파일");
    fs.writeFileSync(path.join(dir, "package.json"), "null");
    assert.equal(splitsPytest(dir), false);
    fs.rmSync(path.join(dir, "package.json"));
    assert.equal(splitsPytest(dir), false, "파일 없음");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.227.0 pytestRule: 나눠 도는 저장소의 지시는 예를 모두 -n auto로 바꾸고 규칙을 한 번 붙임, 아니면 글자 그대로", () => {
  for (const base of [C.IMPL_TESTS, C.IMPL_TESTS_CI, C.REVIEW_TESTS, `${C.IMPL_TESTS_CI}\n${C.IMPL_TOOL_RULE_CI}`]) {
    assert.equal(pytestRule(base, false, C.PYTEST_TEXTS), base);
    const out = pytestRule(base, true, C.PYTEST_TEXTS);
    assert.doesNotMatch(out, /pytest -q tests\//, "하나씩 돌리는 예가 남지 않음");
    assert.match(out, /`python3 -m pytest -q -n auto tests\/test_x\.py`/);
    assert.equal(out.split(PYTEST_SPLIT_RULE).length, 2);
    assert.equal(pytestRule(out, true, C.PYTEST_TEXTS), out, "두 번 불러도 같음");
  }
  assert.equal(pytestRule("파이썬 이야기 없음", true, C.PYTEST_TEXTS), "파이썬 이야기 없음");
  assert.equal(pytestRule(null, true, C.PYTEST_TEXTS), "");
  // 규칙이 시키는 명령은 '전체 테스트 막기'에 걸리지 않고, 파일 없이 나눠 돌리면 전체로 막음
  assert.equal(fullSuiteCommand("python3 -m pytest -q -n auto tests/test_x.py"), null);
  assert.ok(fullSuiteCommand("python3 -m pytest -q -n auto"));
  assert.ok(fullSuiteCommand("python3 -m pytest -q -n auto tests"));
});

test("2.227.0 전체 테스트 막기 글: 훅을 실제로 돌리면 나눠 도는 저장소는 예가 -n auto, 아니면 전과 글자가 같음", () => {
  const script = fileURLToPathSafe(new URL("./tool-time.mjs", import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blk-")), sub = path.join(dir, "sub");
  fs.mkdirSync(sub);
  const say = (test, { cwd = dir, env = {}, input = {} } = {}) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test } }));
    const { CLAUDE_PROJECT_DIR: _, ...rest } = process.env;
    const r = spawnSync(process.execPath, [script, "guard", "ci.yml"], { cwd, env: { ...rest, ...env }, input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "python3 -m pytest -q -n auto tests" }, ...input }), encoding: "utf8" });
    assert.equal(r.status, 2);
    return r.stderr;
  };
  const split = "node --test && python3 -m pytest -q -n auto tests";
  try {
    for (const o of [{}, { cwd: sub, env: { CLAUDE_PROJECT_DIR: dir } }, { cwd: sub, input: { cwd: dir } }]) {
      const s = say(split, o);
      assert.match(s, /예: `python3 -m pytest -q -n auto tests\/test_x\.py`, `node --test/);
      assert.doesNotMatch(s, /pytest -q tests\//);
    }
    const one = say("python3 -m pytest -q tests");
    assert.ok(one.startsWith(`${FULL_SUITE_BLOCK("ci.yml")}\n`));
    assert.match(one, /예: `python3 -m pytest -q tests\/test_x\.py`, `node --test/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.227.0 이어 가기 지시(검증·경우 표·도구 규칙 보완): 나눠 도는 저장소면 관련 파일·전체 예가 모두 -n auto, 규칙은 한 번", () => {
  for (const p of [CC.verifyPrompt({ mode: "implement" }), CC.retryPrompt({ code: ["a.py"], groups: [] }, { verifyMissing: true }), CC.rulesPrompt({ misses: ["스킬 x"], verifyMissing: true })]) {
    for (const fullInCi of [true, false]) {
      const now = CC.ciVerifyRule(p, { fullInCi }), out = pytestRule(now, true, CC.PYTEST_TEXTS);
      assert.doesNotMatch(out, /pytest -q(?: tests\/|`)/, "하나씩 돌리는 예가 남지 않음");
      assert.ok(out.includes(fullInCi ? "`python3 -m pytest -q -n auto tests/test_x.py`" : "`python3 -m pytest -q -n auto`"));
      assert.equal(out.split(PYTEST_SPLIT_RULE).length, 2);
      assert.equal(pytestRule(now, false, CC.PYTEST_TEXTS), now);
    }
  }
});

test("2.227.0 pytestRule은 엔진이 쓴 문장의 예만 바꾼다 — 계획·지적·경우 이름 속 같은 명령은 글자 그대로", () => {
  const one = "하나씩 `python3 -m pytest -q`와 `python3 -m pytest -q tests/test_x.py`", plan = { goal: `목표 ${one}`, context: `맥락 ${one}`, steps: [{ id: 1, title: "t", task: `지시 ${one}`, done_when: [`기준 ${one}`], stop_if: [`멈춤 ${one}`], paths: ["README.md"] }] };
  const prompts = [
    [C.implementPrompt(plan, 1), C.PYTEST_TEXTS], [C.reviewPrompt(plan, 1, "origin/x"), C.PYTEST_TEXTS], [C.recheckPrompt(plan, [1], "origin/x", { finalReview: [{ path: "README.md", line: 1, body: `지적 ${one}` }] }), C.PYTEST_TEXTS],
    [C.fixPrompt(plan, 1, { round: 1, maxRetries: 2, findings: [{ path: "README.md", line: 1, body: `지적 ${one}` }], reviewBodies: [`본문 ${one}`] }), C.PYTEST_TEXTS],
    [CC.rulesPrompt({ misses: [`빠짐 ${one}`], verifyMissing: true }), CC.PYTEST_TEXTS],
  ];
  for (const [p, texts] of prompts) {
    const mine = p.split("\n").filter((l) => l.includes(one)), out = pytestRule(p, true, texts).split("\n");
    assert.ok(mine.length);
    for (const l of mine) assert.ok(out.includes(l), l);
    assert.equal(out.join("\n").split(one).length, p.split(one).length);
    assert.match(out.join("\n"), /`python3 -m pytest -q -n auto(?: tests\/test_x\.py)?`/);
  }
});

test("2.227.0 [재발 방지] 파이썬 테스트 예가 든 엔진 문장은 모두 PYTEST_TEXTS에 있다", () => {
  for (const M of [C, CC]) {
    const has = Object.entries(M).filter(([, v]) => typeof v === "string" && /`python3 -m pytest -q(?: tests\/test_x\.py)?`/.test(v));
    assert.ok(has.length);
    for (const [k, v] of has) assert.ok(M.PYTEST_TEXTS.includes(v), k);
  }
});

test("2.227.0 미리 검수의 마지막 지시: 나눠 돌리되 '한 명령에 몰아넣지 않는다'(2.208.0)와 어긋나는 말이 없다", async () => {
  const { prereviewPrompt, PREREVIEW_TIME_RULE } = await import("./prereview.mjs");
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "do", done_when: ["x"], stop_if: [], paths: ["a.py"] }] };
  const text = prereviewPrompt(pytestRule(C.reviewPrompt(plan, 1, "HEAD", { pre: true }), true, C.PYTEST_TEXTS), "HEAD", { timed: true });
  assert.ok(text.includes(PREREVIEW_TIME_RULE) && text.includes(PYTEST_SPLIT_RULE));
  assert.doesNotMatch(text, /한 명령에 함께|test_x\.py tests\//);
});
