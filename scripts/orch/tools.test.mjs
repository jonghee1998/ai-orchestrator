import test from "node:test";
import assert from "node:assert/strict";
import { screenBash, formatTools, summarizeTools } from "./tools.mjs";
import * as C from "./core.mjs";

const use = (name, input = {}) => ({ type: "tool_use", name, input });
const msgs = [
  { type: "system", subtype: "init" },
  { type: "assistant", message: { content: [{ type: "text", text: "hi" }, use("Read", { file_path: "a" }), use("Skill", { skill: "verification-loop" })] } },
  { type: "assistant", message: { content: [use("Bash", { command: "npm run typecheck 2>&1 | tail" }), use("Bash", { command: "npm test" }), use("Bash", { command: "npm run build" }), use("Bash", { command: "ls" })] } },
  { type: "assistant", message: { content: [use("Task", { subagent_type: "build-error-resolver", prompt: "fix" }), use("Agent", {}), use("Edit", {})] } },
  { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } },
  { type: "result", num_turns: 17 },
];

test("summarizeTools: counts, skills, sub-agents, verification commands", () => {
  const s = summarizeTools(msgs);
  assert.equal(s.counts.Bash, 4);
  assert.deepEqual(s.skills, ["verification-loop"]);
  assert.deepEqual(s.agents, ["build-error-resolver", "general"]);
  assert.deepEqual(s.verify, ["npm typecheck", "npm test", "npm build"]);
  assert.equal(s.turns, 17);
  const line = formatTools(s);
  assert.match(line, /^🧰 도구: Bash 4/);
  assert.match(line, /스킬: `verification-loop`/);
  assert.match(line, /보조 에이전트: `build-error-resolver`, `general`/);
  assert.doesNotMatch(line, /\n/);
});

test("summarizeTools: empty / malformed input is safe", () => {
  assert.equal(formatTools(summarizeTools(null)), "");
  assert.equal(formatTools(summarizeTools([{ type: "assistant", message: { content: "x" } }])), "");
  const none = formatTools(summarizeTools([{ type: "assistant", message: { content: [use("Read")] } }]));
  assert.match(none, /스킬: 없음 \| 보조 에이전트: 없음 \| 검증 명령: 없음/);
});

test("prBody includes the tool line; summary extraction and ECC cell read it back", () => {
  const plan = C.validatePlan({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }).plan;
  const line = formatTools(summarizeTools(msgs));
  const body = C.prBody(5, plan, 1, "## 변경 요약\n- 바꿈", line);
  assert.match(body, /### 도구 사용 \(자동 기록\)\n🧰/);
  assert.equal(C.extractSummary(body).summary, "- 바꿈", "tool section never leaks into the report summary");
  assert.equal(C.eccCell(body), "verification-loop / build-error-resolver, general");
  assert.equal(C.eccCell(C.prBody(5, plan, 1, "s", "🧰 도구: Read 1 | 스킬: 없음 | 보조 에이전트: 없음 | 검증 명령: 없음")), "없음");
  assert.equal(C.eccCell("no record"), "-");
  assert.doesNotMatch(C.prBody(5, plan, 1, "s"), /도구 사용/);
});

test("2.20.0: review prompt no longer names unused review agents but enforces tool-rule violations; verdict comment keeps tools", () => {
  const plan = C.validatePlan({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }).plan;
  for (const p of [C.reviewPrompt(plan, 1, "origin/orch/run-1"), C.reviewPrompt(plan, 1, "origin/orch/run-1", { reviewer: "codex" })]) {
    for (const a of ["code-reviewer", "security-reviewer", "typescript-reviewer", "react-reviewer"]) assert.doesNotMatch(p, new RegExp(a));
    assert.match(p, /## 도구 규칙 위반 \(자동 확인\)` 절이 있으면 FAIL/);
  }
  const rp = C.recheckPrompt(plan, [1], "origin/main");
  assert.doesNotMatch(rp, /code-reviewer/);
  assert.match(C.implementPrompt(plan, 1), /도구 규칙\(필수, 엔진이 실행 기록으로 확인\)/);
  assert.match(C.implementPrompt(plan, 1), /impeccable\/SKILL\.md/);
  const SHA = "a".repeat(40);
  const ACT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
  const tools = "🧰 도구: Task 2 | 스킬: 없음 | 보조 에이전트: `code-reviewer`, `security-reviewer` | 검증 명령: `npm test`";
  const body = C.claudeReviewComment({ sha: SHA, verdict: "PASS", summary: "ok", findings: [], runUrl: "u", tools });
  assert.match(body, /### 도구 사용 \(자동 기록\)\n🧰 .*code-reviewer/);
  assert.equal(C.claudeReviewVerdict([{ user: ACT, body, updated_at: "1" }], SHA).result, "pass");
  assert.doesNotMatch(C.claudeReviewComment({ sha: SHA, verdict: "PASS", summary: "", findings: [], runUrl: "u" }), /도구 사용/);
});

test("prBody shows the implementing model when known", () => {
  const plan = C.validatePlan({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }).plan;
  assert.match(C.prBody(5, plan, 1, "s", "", "opus (검수 2회 실패로 상향)"), /^구현 모델: opus \(검수 2회 실패로 상향\)$/m);
  assert.doesNotMatch(C.prBody(5, plan, 1, "s"), /구현 모델/);
  assert.equal(C.extractSummary(C.prBody(5, plan, 1, "## 변경 요약\n- 바꿈", "", "sonnet (자동(일반 작업))")).summary, "- 바꿈");
});

test("2.24.0: a call that ended in an error is not a use — it is listed as a failed call", () => {
  const m = [
    { type: "assistant", message: { content: [
      { type: "tool_use", id: "t1", name: "Skill", input: { skill: "verification-loop" } },
      { type: "tool_use", id: "t2", name: "Task", input: { subagent_type: "build-error-resolver" } },
      { type: "tool_use", id: "t3", name: "Skill", input: { skill: "impeccable" } },
    ] } },
    { type: "user", message: { content: [
      { type: "tool_result", tool_use_id: "t1", is_error: true, content: "Unknown skill" },
      { type: "tool_result", tool_use_id: "t2", is_error: true, content: "no such agent" },
      { type: "tool_result", tool_use_id: "t3", content: "ok" },
    ] } },
  ];
  const s = summarizeTools(m);
  assert.deepEqual(s.skills, ["impeccable"]);
  assert.deepEqual(s.agents, []);
  assert.deepEqual(s.failed, ["Skill(verification-loop)", "Task(build-error-resolver)"]);
  assert.match(formatTools(s), /실패한 호출: `Skill\(verification-loop\)`, `Task\(build-error-resolver\)`/);
  // 실패 뒤 파일로 읽어 따랐으면 사용으로 인정하고 실패 목록에서는 뺀다
  m[0].message.content.push({ type: "tool_use", id: "t4", name: "Read", input: { file_path: ".claude/skills/verification-loop/SKILL.md" } });
  const s2 = summarizeTools(m);
  assert.deepEqual(s2.skills.sort(), ["impeccable", "verification-loop"]);
  assert.deepEqual(s2.failed, ["Task(build-error-resolver)"]);
});

test("summarizeTools: Python 검증 명령도 검증으로 센다 (2.24.1, pytest만 돌린 스텝 오탐 방지)", () => {
  const cmds = ["python -m pytest -q tests/test_kr.py", "cd quant && pytest -x", "ruff check quant", "python3 -m mypy quant", "python -m unittest discover", "make test", "pnpm run lint"];
  const s = summarizeTools([{ type: "assistant", message: { content: cmds.map((command) => use("Bash", { command })) } }]);
  assert.deepEqual(s.verify, ["pytest", "ruff", "mypy", "unittest", "make test", "npm lint"]);
  // 여러 줄 스크립트: 줄바꿈 뒤도 명령 자리(리뷰 지적, 2.26.1)
  for (const c of ["cd quant\npytest -q", "set -e\npython -m pytest -q", "cd quant\nruff check .", "echo hi\n  python3 -m mypy quant"]) {
    assert.ok(summarizeTools([{ type: "assistant", message: { content: [use("Bash", { command: c })] } }]).verify.length === 1, c);
  }
  for (const c of ["cat pytest.ini\necho done", "set -e\npip install pytest-cov"]) {
    assert.deepEqual(summarizeTools([{ type: "assistant", message: { content: [use("Bash", { command: c })] } }]).verify, [], c);
  }
  const none = summarizeTools([{ type: "assistant", message: { content: [use("Bash", { command: "cat pytest.ini" }), use("Bash", { command: "pip install pytest-cov" })] } }]);
  assert.deepEqual(none.verify, [], "pytest라는 글자만 있는 명령은 검증이 아님");
});

test("summarizeTools 2.61.0: 백그라운드 검증은 결과를 읽어야 검증, 나중에 깨우기는 따로 센다", () => {
  const bg = summarizeTools([{ type: "assistant", message: { content: [use("Bash", { command: "npm test", run_in_background: true }), use("ScheduleWakeup", { delaySeconds: 300 })] } }]);
  assert.deepEqual(bg.verify, []);
  assert.deepEqual(bg.unread, ["npm test"]);
  assert.equal(bg.deferred, 1);
  const read = summarizeTools([{ type: "assistant", message: { content: [use("Bash", { command: "npm test", run_in_background: true }), use("BashOutput", { bash_id: "1" })] } }]);
  assert.deepEqual(read.verify, ["npm test"]);
  assert.deepEqual(read.unread, []);
  assert.equal(read.deferred, 0);
  const fg = summarizeTools([{ type: "assistant", message: { content: [use("Bash", { command: "npm test", timeout: 600000 })] } }]);
  assert.deepEqual(fg.verify, ["npm test"]);
  assert.deepEqual(fg.unread, []);
});

test("2.79.0 막힌 Bash 명령은 이어 붙인 모양까지 남긴다(값·경로·따옴표·heredoc 본문은 빼고)", async () => {
  const { bashShape, deniedCalls } = await import("./tools.mjs");
  const cases = [
    ["cd web && node x.js", "cd&&node"],
    ["cd web\nnpm test", "cd;npm"],
    ["cat a\nfoo b", "cat;foo"],
    ["cd web\n\nnpm test", "cd;npm"],
    ["node a.js 2>&1 | tail -20", "node|tail"],
    ["mkdir -p a && cp x a/", "mkdir&&cp"],
    ["python3 x.py; echo done", "python3;echo"],
    ["git checkout -- src", "git checkout"],
    ["git -C some/secretPath show HEAD", "git show"],
    ["git --no-pager log -1", "git log"],
    ["node -e \"a|b; c&&d\"", "node"],
    ["cat > notes.md <<'EOF'\nx | y && z\nEOF", "cat[>파일]"],
    ["grep -rn secretValue src/", "grep"],
    ["FOO=1 npm test", "환경변수 앞붙임"],
    ["npm test &&", "npm"],
    ["", "?"],
  ];
  for (const [cmd, want] of cases) assert.equal(bashShape(cmd), want, cmd);
  assert.deepEqual(deniedCalls([
    { tool_name: "Bash", tool_input: { command: "cd web && npm test" } },
    { tool_name: "Bash", tool_input: { command: "cd app && npm test -- --watch=false" } },
  ]), ["Bash(cd&&npm)×2"]);
  assert.doesNotMatch(cases.map(([c]) => bashShape(c)).join(" "), /secret|src|notes|web|EOF/);
});

test("2.61.0 권한에 막힌 호출: 도구·명령 첫 낱말만 세고, 값·경로는 남기지 않는다", async () => {
  const { deniedCalls } = await import("./tools.mjs");
  const result = { type: "result", num_turns: 9, permission_denials: [
    { tool_name: "Bash", tool_use_id: "a", tool_input: { command: "grep -rn secretValue src/" } },
    { tool_name: "Bash", tool_use_id: "b", tool_input: { command: "grep foo lib/x.ts" } },
    { tool_name: "Bash", tool_use_id: "c", tool_input: { command: "FOO=1 npm test" } },
    { tool_name: "Monitor", tool_use_id: "d", tool_input: {} },
    { tool_name: "Bash", tool_use_id: "e", tool_input: { command: "  sed -n 1,5p a.ts" } },
    { bogus: true },
  ] };
  assert.deepEqual(deniedCalls(result.permission_denials), ["Bash(grep)×2", "Bash(환경변수 앞붙임)", "Monitor", "Bash(sed)"]);
  const line = formatTools(summarizeTools([{ type: "assistant", message: { content: [use("Read")] } }, result]));
  assert.match(line, /권한에 막힌 호출 5번: `Bash\(grep\)×2`, `Bash\(환경변수 앞붙임\)`, `Monitor`, `Bash\(sed\)`/);
  assert.doesNotMatch(line, /secretValue|src\/|lib\/x/);
  assert.doesNotMatch(formatTools(summarizeTools([{ type: "assistant", message: { content: [use("Read")] } }])), /막힌/);
  assert.deepEqual(deniedCalls(undefined), []);
});

test("2.87.0 화면 열기 집계: Playwright 실행·화면 스크립트·스크린샷 읽기를 세고, 오류로 끝난 호출은 빼며, 줄에 적는다", () => {
  const u = (id, name, input) => ({ type: "tool_use", id, name, input });
  const r = (id, err = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: err ? "boom" : "ok", is_error: err }] } });
  const s = summarizeTools([
    { type: "assistant", message: { content: [u("a", "Write", { file_path: ".orch/screens/look.mjs", content: "import { chromium } from 'playwright';" })] } }, r("a"),
    { type: "assistant", message: { content: [u("b", "Bash", { command: "node .orch/screens/look.mjs" })] } }, r("b"),
    { type: "assistant", message: { content: [u("c", "Bash", { command: "npx playwright screenshot http://localhost:3000 x.png" })] } }, r("c", true),
    { type: "assistant", message: { content: [u("d", "Bash", { command: "npm run screens" })] } }, r("d"),
    { type: "assistant", message: { content: [u("e", "Read", { file_path: ".orch/screens/data-390.png" })] } }, r("e"),
    { type: "assistant", message: { content: [u("f", "Bash", { command: "npm test" })] } }, r("f"),
  ]);
  assert.equal(s.screen, 2); // 직접 만든 스크립트 실행 + npm run screens (오류 난 c는 빼고, npm test는 화면 아님)
  assert.equal(s.shots, 1);
  assert.match(formatTools(s), /화면 열기: 2번\(스크린샷 본 것 1장\)/);
  const none = summarizeTools([{ type: "assistant", message: { content: [u("x", "Bash", { command: "npm test" })] } }, r("x")]);
  assert.equal(none.screen, 0);
  assert.doesNotMatch(formatTools(none), /화면 열기/);
});

// #551 검수 지적: heredoc으로 Playwright 스크립트를 쓰기만 해도 '화면 열기'로 세어 화면 확인 경고가 빠졌다.
test("2.87.0 화면 열기는 실행만 센다: heredoc으로 스크립트를 쓰기만 하면 0, 그 뒤 node로 돌리면 1; 따옴표 안 글자도 아님", () => {
  const u = (id, name, input) => ({ type: "tool_use", id, name, input });
  const r = (id) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
  const write = "cat > .orch/screens/look.mjs <<'X'\nimport { chromium } from 'playwright';\nconst b = await chromium.launch();\nX";
  const only = summarizeTools([{ type: "assistant", message: { content: [u("a", "Bash", { command: write })] } }, r("a")]);
  assert.equal(only.screen, 0, "쓰기만 함");
  const ran = summarizeTools([
    { type: "assistant", message: { content: [u("a", "Bash", { command: write })] } }, r("a"),
    { type: "assistant", message: { content: [u("b", "Bash", { command: "node .orch/screens/look.mjs" })] } }, r("b"),
  ]);
  assert.equal(ran.screen, 1, "쓴 스크립트를 node로 돌림");
  const S = new Set();
  assert.equal(screenBash("cat > b.mjs <<EOF\nimport p from 'playwright'\nEOF\nnode b.mjs", S), true, "같은 호출에서 쓰고 바로 돌림");
  assert.equal(screenBash("node <<'X'\nconst { chromium } = require('playwright');\nX", new Set()), true, "node에 바로 넘긴 heredoc은 실행");
  assert.equal(screenBash(`node -e "require(\\"playwright\\")"`, new Set()), true, "node -e도 실행");
  assert.equal(screenBash('echo "playwright is nice"', new Set()), false, "따옴표 안 글자는 실행 아님");
  assert.equal(screenBash('git commit -m "화면 chromium 확인"', new Set()), false);
  assert.equal(screenBash("tee .orch/screens/c.mjs <<'X'\nimport 'playwright'\nX", S), false);
  assert.ok(S.has("c.mjs"), "tee로 쓴 파일도 기억");
  // #551 검수 지적 2: 브라우저를 깔기만 해도 '화면 열기'로 셈
  for (const c of ["npx playwright install chromium", "npx playwright install --with-deps chromium", "npx playwright --version", "npx playwright --help", "npm i -D playwright", "ls ~/.cache/ms-playwright", "cat scripts/screens/shot.mjs"]) {
    assert.equal(screenBash(c, new Set()), false, `준비·정보 명령은 화면 열기 아님: ${c}`);
  }
  for (const c of ["npx playwright test e2e/home.spec.ts", "npx playwright install chromium && npx playwright screenshot http://localhost:3000 a.png", "chromium --headless --screenshot=a.png http://localhost:3000", "node scripts/screens/shot.mjs", "pnpm screens"]) {
    assert.equal(screenBash(c, new Set()), true, `실제로 화면을 엶: ${c}`);
  }
  const installOnly = summarizeTools([{ type: "assistant", message: { content: [u("i", "Bash", { command: "npx playwright install --with-deps chromium" })] } }, r("i")]);
  assert.equal(installOnly.screen, 0, "설치만 하면 0 → 화면 확인 경고가 붙음");
});

test("2.94.0 허용 명령인데 막힌 이유를 표시로 남긴다(파일로 보냄·명령 안 명령·저장소 밖 경로), 값·경로는 빼고", async () => {
  const { bashShape } = await import("./tools.mjs");
  const cases = [
    ["cat > secretNotes.md <<'EOF'\nz\nEOF", "cat[>파일]"],
    ["python3 x.py >> out.log", "python3[>파일]"],
    ["node a.js 2>&1 | tail -20", "node|tail"],
    ["node x.js > /dev/null", "node"],
    ["npm test 2>/dev/null", "npm"],
    ["cat /etc/secretFile", "cat[밖 경로]"],
    ["cat ../secretRepo/a", "cat[밖 경로]"],
    ["mkdir -p /tmp/w && cat > /tmp/w/a <<EOF\nz\nEOF", "mkdir&&cat[>파일,밖 경로]"],
    ["node -e \"$(cat secretA)\"", "node[$()]"],
    ["echo '$(x)'", "echo"],
    ["git diff HEAD~1", "git diff"],
    ["grep -rn x src", "grep"],
  ];
  for (const [cmd, want] of cases) assert.equal(bashShape(cmd), want, cmd);
  assert.doesNotMatch(cases.map(([c]) => bashShape(c)).join(" "), /secret|tmp|etc|out\.log/);
});

test("2.95.1 권한에 막힌 호출: 총수를 같이 적고 둘째 칸에 둬서, 9종 이상이거나 줄이 900자에서 잘려도 수가 빠지지 않는다", async () => {
  const { deniedCount, DENIED_REST } = await import("../health.mjs");
  const denied = Array.from({ length: 12 }, (_, i) => (i < 2 ? `Bash(cmd${i})×3` : `Tool${i}`));   // 12종, 총 16번
  const long = Array.from({ length: 40 }, (_, i) => `very-long-skill-name-${i}`);   // 뒤 칸이 길어 900자에서 잘림
  const line = formatTools({ counts: { Bash: 20, Read: 5 }, skills: long, agents: [], verify: [], denied });
  assert.ok(line.length <= 900);
  assert.match(line, /^🧰 도구: [^|]+ \| 권한에 막힌 호출 16번: /, "막힌 호출은 둘째 칸");
  assert.match(line, / 외 4종 \| 스킬:/);
  const c = deniedCount([line]);
  assert.equal(c.total, 16, "줄에 적힌 총수를 다 센다");
  assert.deepEqual(c.top.find(([k]) => k === DENIED_REST), [DENIED_REST, 4]);
  // 옛 줄(총수 없음)도 그대로 읽는다
  assert.equal(deniedCount(["권한에 막힌 호출: `Monitor`×2, `Bash(sed)`".replace("`×2", "×2`")]).total, 3);
  assert.doesNotMatch(formatTools({ counts: { Read: 1 }, skills: [], agents: [], verify: [] }), /막힌/);
});
