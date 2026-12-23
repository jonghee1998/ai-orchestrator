import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.167.0 구현 AI 도구 시간 재기(tool-time.mjs) 재발 방지.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { timeShape, hookRecord, summarize, formatSummary, settingsJson } from "./tool-time.mjs";

const SCRIPT = new URL("./tool-time.mjs", import.meta.url).pathname;

test("2.167.0 [경로] timeShape: 하위 명령까지(npm test·npm run typecheck·python3 -m pytest·node --test), 파일을 지정하면 (일부), 값·경로는 안 남김", () => {
  assert.equal(timeShape("npm test"), "npm test");
  assert.equal(timeShape("npm run typecheck"), "npm run typecheck");
  assert.equal(timeShape("python3 -m pytest -q -n auto tests"), "python3 -m pytest");
  assert.equal(timeShape("python3 -m pytest -q tests/test_prices.py::test_a"), "python3 -m pytest (일부)");
  assert.equal(timeShape("node --test tests/x.test.mjs"), "node --test (일부)");
  assert.equal(timeShape("npx tsc --noEmit"), "npx tsc");
  assert.equal(timeShape("cd web && npm test"), "cd && npm test", "cd 폴더 이름은 안 남김");
  assert.equal(timeShape("grep -rn secretValue src"), "grep", "아는 도구가 아니면 첫 낱말만(찾는 값 안 남김)");
  assert.equal(timeShape("git diff --stat"), "git diff");
  const s = timeShape("grep -rn 'secretValue' src/lib/a.ts");
  assert.doesNotMatch(s, /secretValue|src\/lib/);
  assert.equal(timeShape("FOO=1 npm test"), "환경변수 앞붙임");
});

test("2.167.0 [빈 값] timeShape·hookRecord: 빈 명령·이상한 입력은 '?' 또는 기록 안 함", () => {
  for (const c of ["", null, undefined, "   "]) assert.equal(timeShape(c), "?");
  for (const x of [null, 1, "x", {}, { hook_event_name: "Stop", tool_name: "Bash" }, { hook_event_name: "PreToolUse" }]) assert.equal(hookRecord(x), null);
  assert.deepEqual(hookRecord({ hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "a", tool_input: { file_path: "/secret/x" } }, 5), { t: 5, e: "pre", id: "a", tool: "Read", shape: "Read" }, "파일 경로는 안 남김");
});

test("2.167.0 [겹침] summarize: 앞뒤를 tool_use_id로 짝짓고, 동시에 돈 호출도 따로 세며, 끝나지 않은 호출은 다음 호출까지(2.174.0)", () => {
  const L = [
    { t: 0, e: "pre", id: "a", shape: "npm test" },
    { t: 100, e: "pre", id: "b", shape: "Read" },
    { t: 150, e: "post", id: "b", shape: "Read" },
    { t: 420_000, e: "post", id: "a", shape: "npm test" },
    { t: 430_000, e: "pre", id: "c", shape: "npm test" },
    { t: 500_000, e: "pre", id: "d", shape: "Edit" },
    { t: 500_010, e: "post", id: "d", shape: "Edit" },
  ].map((x) => JSON.stringify(x));
  const s = summarize([...L, "{깨진 줄", "", JSON.stringify({ t: "x", e: "pre", shape: "a" })]);
  const npm = s.rows.find((r) => r.shape === "npm test");
  assert.equal(npm.n, 2);
  assert.equal(npm.open, 1, "c는 끝나지 않음");
  assert.equal(npm.ms, 420_000 + (500_000 - 430_000), "c는 다음 호출 d가 시작한 때까지");
  assert.equal(s.rows[0].shape, "npm test", "오래 걸린 순");
  assert.equal(s.calls, 4);
});

test("2.167.0 [순서] summarize: id가 없으면 같은 모양의 가장 오래된 열린 호출과 짝짓기, 앞 없는 뒤 기록은 무시", () => {
  const s = summarize([
    { t: 0, e: "pre", shape: "npm test" }, { t: 10, e: "pre", shape: "npm test" },
    { t: 100, e: "post", shape: "npm test" }, { t: 200, e: "post", shape: "npm test" }, { t: 300, e: "post", shape: "Read" },
  ]);
  assert.deepEqual(s.rows, [{ shape: "npm test", ms: 100 + 190, n: 2, open: 0, fail: 0 }]);
});

test("2.167.0 [경계] formatSummary: 분·초, 위에서 top개만, 기록 없으면 한 줄", () => {
  assert.deepEqual(formatSummary({ calls: 0, rows: [], total: 0 }), ["도구 시간 기록 없음"]);
  const rows = Array.from({ length: 12 }, (_, i) => ({ shape: `s${i}`, ms: (12 - i) * 61_000, n: 1, open: 0 }));
  const out = formatSummary({ calls: 12, total: rows.reduce((a, r) => a + r.ms, 0), rows }, { top: 3 });
  assert.equal(out.length, 4);
  assert.match(out[1], /`s0` 1번 12분 12초/);
  assert.match(out[0], /도구 호출 12번/);
});

test("2.167.0 [실패] hook 모드: 깨진 입력·쓸 수 없는 기록 자리에도 0으로 끝나고 아무것도 안 찍음(Claude 작업을 막지 않음)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-"));
  const log = path.join(dir, "t.jsonl");
  const run = (input, env = {}) => execFileSync(process.execPath, [SCRIPT, "hook"], { input, env: { ...process.env, ORCH_TOOL_TIME_LOG: log, ...env }, encoding: "utf8" });
  assert.equal(run("{깨짐"), "");
  assert.equal(run(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "x", tool_input: { command: "npm test" } })), "");
  assert.match(fs.readFileSync(log, "utf8"), /"shape":"npm test"/);
  assert.equal(run(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash" }), { ORCH_TOOL_TIME_LOG: path.join(dir, "없는폴더", "t.jsonl") }), "");
});

test("2.167.0 [경로] settings·report: 훅 설정은 앞뒤 둘 다 이 스크립트, report는 합계를 찍음", () => {
  const j = settingsJson("/x/tool-time.mjs");
  for (const k of ["PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionDenied"]) assert.equal(j.hooks[k][0].hooks[0].command, "node '/x/tool-time.mjs' hook");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-"));
  const log = path.join(dir, "t.jsonl");
  fs.writeFileSync(log, [{ t: 0, e: "pre", id: "a", shape: "npm test" }, { t: 65_000, e: "post", id: "a", shape: "npm test" }].map((x) => JSON.stringify(x)).join("\n"));
  const out = execFileSync(process.execPath, [SCRIPT, "report", log], { env: { ...process.env, GITHUB_STEP_SUMMARY: "" }, encoding: "utf8" });
  assert.match(out, /\[tool-time\] 도구 호출 1번, 도구 안에서 쓴 시간 1분 05초/);
  assert.match(out, /`npm test` 1번 1분 05초/);
});

test("2.167.0 [경로] 구현 잡: 훅 설정을 Claude 단계 앞에서 만들고 --settings로 넘기며, 끝나면 요약을 찍음(실패해도 계속)", () => {
  const yml = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8");
  assert.match(yml, /tool-time\.mjs" settings "\$RUNNER_TEMP\/orch-tool-time-settings\.json" \|\| echo '\{\}' > "\$RUNNER_TEMP\/orch-tool-time-settings\.json"/);
  assert.match(yml, /--max-turns 150\n\s+--settings \$\{\{ runner\.temp \}\}\/orch-tool-time-settings\.json/);
  assert.match(yml, /tool-time\.mjs" report/);
  const i = yml.indexOf("Tool timing hooks"), j = yml.indexOf("      - name: Claude\n");
  assert.ok(i > 0 && i < j, "설정 단계가 Claude 단계 앞");
});

test("2.172.0 [경로] 검수 잡(Claude 검수)도 훅 설정을 앞에서 만들고 --settings로 넘기며 요약을 찍음 — Codex 검수는 건너뜀", () => {
  const yml = fs.readFileSync(new URL("../../.github/workflows/engine-claude-review.yml", import.meta.url), "utf8");
  const step = (name) => { const i = yml.indexOf(`      - name: ${name}`); assert.ok(i > 0, name); const j = yml.indexOf("\n      - name:", i + 1); return yml.slice(i, j < 0 ? undefined : j); };
  const hooks = step("Tool timing hooks (step-review");
  assert.match(hooks, /tool-time\.mjs" settings "\$RUNNER_TEMP\/orch-tool-time-settings\.json" \|\| echo '\{\}' > "\$RUNNER_TEMP\/orch-tool-time-settings\.json"/);
  assert.match(hooks, /continue-on-error: true/);
  assert.match(hooks, /inputs\.reviewer != 'codex'/);
  const claude = step("Claude review");
  assert.match(claude, /--max-turns 40\n\s+--settings \$\{\{ runner\.temp \}\}\/orch-tool-time-settings\.json/);
  const report = step("Tool time (step-review");
  assert.match(report, /tool-time\.mjs" report/);
  assert.match(report, /continue-on-error: true/);
  assert.match(report, /if: always\(\)/);
  const at = (n) => yml.indexOf(`      - name: ${n}`);
  assert.ok(at("Tool timing hooks (step-review") < at("Claude review"), "설정이 검수 앞");
  assert.ok(at("Token use (step-review") === yml.indexOf("\n      - name:", at("Claude review") + 1) + 1, "토큰 기록은 검수 바로 뒤 그대로");
  assert.ok(at("Tool time (step-review") < at("Post verdict"), "요약은 판정 올리기 앞");
});

test("2.167.0 [경로] settings가 만든 훅 명령을 셸로 그대로 돌리면 환경 변수 없이도 정한 기록 파일에 씀(빈칸·따옴표·$ 든 경로)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt it's $HOME `x` "));
  const settings = path.join(dir, "s.json");
  const log = path.join(dir, "기록.jsonl");
  execFileSync(process.execPath, [SCRIPT, "settings", settings], { env: { ...process.env, ORCH_TOOL_TIME_LOG: log }, encoding: "utf8" });
  assert.equal(fs.readFileSync(log, "utf8"), "", "settings가 기록 파일을 비워 둠");
  const cmd = JSON.parse(fs.readFileSync(settings, "utf8")).hooks.PreToolUse[0].hooks[0].command;
  const env = { ...process.env }; delete env.ORCH_TOOL_TIME_LOG; delete env.RUNNER_TEMP;
  execFileSync("sh", ["-c", cmd], { input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "a", tool_input: { command: "npm test" } }), env, encoding: "utf8" });
  assert.match(fs.readFileSync(log, "utf8"), /"shape":"npm test"/);
});

test("2.167.0 [경계] summarize: 아주 큰·작은 시각(1e308·Infinity·NaN·음수·소수·글자·안전 범위 밖)은 건너뛰고, 이상한 끝 시각은 마지막 기록으로", () => {
  const ok = [{ t: 1_000, e: "pre", id: "a", shape: "npm test" }, { t: 61_000, e: "post", id: "a", shape: "npm test" }];
  const bad = [1e308, Number.MAX_VALUE, 2 ** 53, Infinity, -Infinity, NaN, -5, 1.5, "1000", null].map((t) => ({ t, e: "post", id: "a", shape: "npm test" }));
  const sum = summarize([...ok, ...bad, { t: 1e308, e: "pre", id: "b", shape: "git diff" }]);
  assert.deepEqual(sum.rows, [{ shape: "npm test", ms: 60_000, n: 1, open: 0, fail: 0 }]);
  const openOne = summarize([{ t: 1_000, e: "pre", id: "c", shape: "npm test" }, { t: 5_000, e: "post", id: "z", shape: "ls" }], { endMs: 1e308 });
  assert.equal(openOne.rows.find((r) => r.shape === "npm test").ms, 4_000, "끝 시각이 이상하면 마지막 기록 시각까지");
});

test("2.167.0 [되풀이] summarize: 같은 명령을 200번 돌리면 한 줄로 모아 횟수와 합계", () => {
  const lines = [];
  for (let i = 0; i < 200; i++) lines.push({ t: i * 10_000, e: "pre", id: `x${i}`, shape: "npm test" }, { t: i * 10_000 + 3_000, e: "post", id: `x${i}`, shape: "npm test" });
  const sum = summarize(lines.map((l) => JSON.stringify(l)));
  assert.deepEqual(sum.rows, [{ shape: "npm test", ms: 600_000, n: 200, open: 0, fail: 0 }]);
  assert.equal(sum.calls, 200);
});

test("2.167.0 [잘림] hook 모드: 큰 파일을 쓰는 도구 입력(3MB)도 잘리지 않고 기록되며, 기록 줄엔 내용이 안 들어감", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-"));
  const log = path.join(dir, "t.jsonl");
  const input = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Write", tool_use_id: "w", tool_input: { file_path: "/r/big.json", content: "x".repeat(3_000_000) } });
  execFileSync(process.execPath, [SCRIPT, "hook", log], { input, encoding: "utf8" });
  const line = fs.readFileSync(log, "utf8").trim();
  assert.match(line, /"shape":"Write"/);
  assert.ok(line.length < 300, "기록 줄은 짧음(내용 안 남김)");
});

test("2.174.0 [버그] 끝나지 않은 호출(권한에 막혀 뒤 기록이 없음)은 다음 호출까지만 세고, 뒤에 아무것도 없을 때만 끝까지 — 퀀트 #666 검수 `mkdir && …` 1분 05초", () => {
  const L = [
    { t: 0, e: "pre", id: "x", shape: "mkdir && echo" },          // 막힘: 뒤 기록 없음
    { t: 3_000, e: "pre", id: "y", shape: "git diff" },
    { t: 4_000, e: "post", id: "y", shape: "git diff" },
    { t: 65_000, e: "pre", id: "z", shape: "Write" },
    { t: 65_010, e: "post", id: "z", shape: "Write" },
  ];
  const s = summarize(L);
  const blocked = s.rows.find((r) => r.shape === "mkdir && echo");
  assert.deepEqual(blocked, { shape: "mkdir && echo", ms: 3_000, n: 1, open: 1, fail: 0 }, "예전엔 65초 10ms로 셈");
  // [경계] 같이 부른 호출(1초 안의 앞 기록)은 건너뛰고 그다음 기록까지 — 1초 딱이면 건너뜀, 넘으면 끝
  const batch = summarize([{ t: 0, e: "pre", id: "a", shape: "A" }, { t: 1_000, e: "pre", id: "b", shape: "B" }, { t: 1_001, e: "post", id: "b", shape: "B" }, { t: 9_000, e: "pre", id: "c", shape: "C" }, { t: 9_001, e: "post", id: "c", shape: "C" }]);
  assert.equal(batch.rows.find((r) => r.shape === "A").ms, 1_001);
  // [경로] 정말 끝까지 걸린 호출(뒤에 아무 기록 없음)은 끝 시각까지 그대로
  const hang = summarize([{ t: 0, e: "post", id: "q", shape: "ls" }, { t: 10_000, e: "pre", id: "n", shape: "npm test" }], { endMs: 610_000 });
  assert.equal(hang.rows.find((r) => r.shape === "npm test").ms, 600_000);
  // 다음 기록이 끝 시각보다 뒤면(이상한 끝 시각) 끝 시각까지
  const early = summarize([{ t: 0, e: "pre", id: "a", shape: "A" }, { t: 50_000, e: "post", id: "z", shape: "Z" }], { endMs: 20_000 });
  assert.equal(early.rows.find((r) => r.shape === "A").ms, 20_000);
});

test("2.167.0 [실패] 실패한 도구 호출(PostToolUseFailure)도 끝으로 세고 실패 횟수를 따로 보여 줌 — 안 세면 끝나지 않은 호출로 시간이 부풀음", () => {
  const pre = hookRecord({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "f", tool_input: { command: "npm test" } }, 0);
  const bad = hookRecord({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_use_id: "f", tool_input: { command: "npm test" }, error: "exit 1" }, 90_000);
  assert.equal(bad.e, "post"); assert.equal(bad.fail, true);
  const pre2 = { t: 100_000, e: "pre", id: "g", shape: "npm test" }, ok2 = { t: 160_000, e: "post", id: "g", shape: "npm test" };
  const sum = summarize([pre, bad, pre2, ok2, { t: 600_000, e: "post", id: "z", shape: "ls" }]);
  assert.deepEqual(sum.rows.find((r) => r.shape === "npm test"), { shape: "npm test", ms: 150_000, n: 2, open: 0, fail: 1 });
  assert.match(formatSummary(sum).join("\n"), /`npm test` 2번 2분 30초 \(실패 1\)/);
  assert.equal(hookRecord({ hook_event_name: "Stop", tool_name: "Bash" }), null, "다른 이벤트는 기록 안 함");
});

test("2.167.0 [경로] timeShape: 파이프 뒤(tail·head·grep)는 빼서 `npm test 2>&1 | tail -30`도 `npm test` — 시험장에서 `npm test tail`로 찍힘", () => {
  assert.equal(timeShape("npm test 2>&1 | tail -30"), "npm test");
  assert.equal(timeShape("python3 -m pytest -q tests/test_x.py | tail -5 && git status"), "python3 -m pytest (일부) && git status");
  assert.equal(timeShape("npm test || echo failed"), "npm test && echo", "|| 는 이어진 명령으로 그대로");
  assert.equal(timeShape("| tail"), "?", "파이프로 시작하면 모양 모름");
});

test("2.167.0 [경로] timeShape: 정해진 자리의 정해진 낱말만 — 옵션 값·자리 밖 낱말(비밀값일 수 있음)은 안 남김(검수 지적)", () => {
  const secret = "FakeToken123";
  for (const c of [`npm test -- --token ${secret}`, `npm run build ${secret}`, `node --test ${secret}`, `node ${secret}`, `git commit -m ${secret}`,
    `python3 -m pytest ${secret}`, `python3 ${secret}`, `npx --yes ${secret}`, `npm ${secret}`, `git ${secret}`, `pytest -k ${secret}`]) {
    assert.ok(!timeShape(c).includes(secret), `${c} → ${timeShape(c)}`);
  }
  assert.equal(timeShape(`npm test -- --token ${secret}`), "npm test");
  assert.equal(timeShape("npm run typecheck"), "npm run typecheck");
  assert.equal(timeShape("npx tsc --noEmit"), "npx tsc");
  assert.equal(timeShape("git commit -m S"), "git commit");
  assert.equal(timeShape(`node ${secret}`), "node");
});

test("2.167.0 [경로] timeShape: 주소·경로·사용자 정보가 든 낱말(npx https://u:비밀@host/pkg 등)은 이름으로 받지 않음(검수 지적)", () => {
  const secret = "s3cretPW";
  for (const c of [`npx https://u:${secret}@host/pkg`, `npm exec https://u:${secret}@host/pkg`, `npm run //${secret}`, `npx @scope/${secret}`,
    `npx ./${secret}`, `npx git+ssh://${secret}@h/x`, `npm run a:b@${secret}`, `npx ${"a".repeat(31)}${secret}`]) {
    assert.ok(!timeShape(c).includes(secret), `${c} → ${timeShape(c)}`);
  }
  assert.equal(timeShape("npm run test:node"), "npm run test:node", "콜론 든 스크립트 이름은 그대로");
  assert.equal(timeShape("npx playwright test"), "npx playwright");
});

test("2.167.0 [경로] timeShape: 줄 이음(\\ 줄바꿈)·모르는 첫 낱말 — 인자 값이 명령 자리에 와도 안 남고 '기타'(검수 지적)", () => {
  const secret = "FakeToken123";
  assert.equal(timeShape(`node script.mjs --token \\\n${secret}`), "node (일부)");
  assert.equal(timeShape(`npm test \\\r\n  -- --x ${secret}`), "npm test");
  assert.equal(timeShape(`node a.mjs\n${secret} --flag`), "node (일부) && 기타", "줄 이음 없이 새 줄이면 명령 자리지만 모르는 이름은 '기타'");
  assert.equal(timeShape(`${secret}`), "기타");
  assert.equal(timeShape("cd app && npm test"), "cd && npm test");
  for (const c of [`node x.mjs --token \\\n${secret}`, `${secret} && npm test`, `echo ok; ${secret}`]) assert.ok(!timeShape(c).includes(secret), `${c} → ${timeShape(c)}`);
});

test("2.169.0 [실패] 권한에 막힌 호출(PermissionDenied)도 끝으로 셈 — 안 세면 막힌 cp 한 번이 작업 끝까지 '끝나지 않은 호출'로 부풀음(퀀트 #658 10분 33초)", () => {
  const pre = hookRecord({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "d", tool_input: { command: "cp a b" } }, 1_000);
  const den = hookRecord({ hook_event_name: "PermissionDenied", tool_name: "Bash", tool_use_id: "d", tool_input: { command: "cp a b" } }, 1_200);
  assert.equal(den.e, "post"); assert.equal(den.fail, true);
  const sum = summarize([pre, den, { t: 600_000, e: "pre", id: "t", shape: "npm test" }, { t: 1_200_000, e: "post", id: "t", shape: "npm test" }]);
  assert.deepEqual(sum.rows.find((r) => r.shape === "cp"), { shape: "cp", ms: 200, n: 1, open: 0, fail: 1 });
  assert.equal(sum.rows.find((r) => r.shape === "cp").open, 0);
});

test("2.178.0 [경로] 그 자리에서 쓴 파이썬 코드(-c·붙여 넣기)는 그렇다는 것만 남기고 코드 내용은 남기지 않는다", () => {
  // 퀀트 #666 2단계: `python3` 한 번이 5분 36초였는데 한 줄 코드인지 붙여 넣은 코드인지조차 몰랐다
  assert.equal(timeShape('python3 -c "import secrets; print(secrets.token_hex())"'), "python3 -c(한 줄 코드)");
  assert.equal(timeShape("python3 - <<'EOF'\nimport os\nprint(os.environ['TOKEN'])\nEOF"), "python3 -(붙여 넣은 코드)");
  assert.equal(timeShape("python3 <<EOF\nprint(1)\nEOF"), "python3 -(붙여 넣은 코드)");
  assert.equal(timeShape("cd x && python3 - <<EOF\nprint(1)\nEOF"), "cd && python3 -(붙여 넣은 코드)");
  assert.equal(timeShape("python -c 'x' && git status"), "python -c(한 줄 코드) && git status");
  // 예전 모양은 그대로
  assert.equal(timeShape("python3 -m pytest -q tests/test_a.py"), "python3 -m pytest (일부)");
  assert.equal(timeShape("python3 scripts/run.py --token abc"), "python3 (일부)");
  assert.equal(timeShape("python3 --version"), "python3");
  for (const s of [timeShape('python3 -c "TOKEN=abc123"'), timeShape("python3 - <<EOF\nabc123\nEOF")]) assert.ok(!/abc123|TOKEN/.test(s), s);
});

test("2.208.0 [시간] report에 이름을 주면 그 이름으로 남기고, 단계가 끊겼으면 끊긴 마지막 명령도 걸린 시간으로 센다 — 이름이 없으면 예전 그대로", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-pre-"));
  const log = path.join(dir, "p.jsonl"), sum = path.join(dir, "sum.md");
  const run = (...a) => { fs.writeFileSync(sum, ""); return [execFileSync(process.execPath, [SCRIPT, "report", ...a], { env: { ...process.env, GITHUB_STEP_SUMMARY: sum }, encoding: "utf8" }), fs.readFileSync(sum, "utf8")]; };
  const t0 = Date.now() - 300_000;
  fs.writeFileSync(log, [{ t: t0, e: "pre", id: "a", shape: "ls" }, { t: t0 + 1000, e: "post", id: "a", shape: "ls" }, { t: t0 + 2000, e: "pre", id: "b", shape: "python3 -m pytest (일부)" }].map((r) => JSON.stringify(r)).join("\n"));
  const [out, md] = run(log, "미리 검수", "failure");
  assert.match(run(log, "미리 검수", "success")[0], /1번 0분 00초 \(끝나지 않은 호출 1\)/, "잘 끝난 단계의 짝 없는 호출(막힌 명령)은 부풀리지 않음");
  assert.match(out, /^\[tool-time\] 미리 검수: 도구 호출 2번/);
  assert.match(out, /`python3 -m pytest \(일부\)` 1번 (4분 5\d|5분 0\d)초 \(끝나지 않은 호출 1\)/, "끊긴 명령이 0초가 아님");
  assert.match(md, /^### 미리 검수 도구 시간/);
  const [old, oldMd] = run(log);
  assert.match(old, /^\[tool-time\] 도구 호출 2번/);
  assert.match(old, /`python3 -m pytest \(일부\)` 1번 0분 00초 \(끝나지 않은 호출 1\)/);
  assert.match(oldMd, /^### 구현 AI 도구 시간/);
  // [없음] 기록 파일이 없어도(검수가 시작도 못 함) 멈추지 않음
  assert.match(run(path.join(dir, "none.jsonl"), "미리 검수")[0], /미리 검수: 도구 시간 기록 없음/);
});
