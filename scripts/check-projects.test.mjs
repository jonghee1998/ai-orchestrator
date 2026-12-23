import { test } from "node:test";
import { decide as decideScreens } from "./orch/screens-needed.mjs";
import { screensReads } from "./orch/screens-reads.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { aiCostGaps, aiRecordSteps, checkProject, diffDirs, SEC_HEADERS, targetProblems, lightTestProblems } from "./check-projects.mjs";
import { engineVersion } from "./orch/changes.mjs";
import { projectCaller } from "./engine-callers.mjs";

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reg = JSON.parse(fs.readFileSync(path.join(HUB, "docs/projects.json"), "utf8"));
const byId = (r) => Object.fromEntries(r.map((x) => [x.id, x]));

test("등록부: 엔진 워크플로 목록 = 허브 실제 워크플로(ci.yml 제외), 공통·허브 전용·선택이 겹치지 않음", () => {
  const actual = fs.readdirSync(path.join(HUB, ".github/workflows")).filter((f) => f !== "ci.yml").sort();
  // 2.16.0: 엔진 워크플로마다 허브에만 있는 본문 engine-<이름>.yml
  const listed = [...reg.engine.workflows, ...reg.engine.workflows.map((f) => `engine-${f}`), ...reg.engine.hubOnlyWorkflows, ...reg.engine.optionalWorkflows].sort();
  assert.deepEqual(listed, actual);
  assert.equal(new Set(listed).size, listed.length);
  assert.match(engineVersion(HUB), /^\d+\.\d+\.\d+$/);   // 2.196.0: docs/changes 기록에서
  assert.equal(reg.projects.filter((p) => p.role === "hub").length, 1);
});

test("허브 자신은 점검을 통과(❌ 없음)", () => {
  const hub = reg.projects.find((p) => p.role === "hub");
  const fails = checkProject({ ...hub, connection: { run: "x", control: "y" } }, HUB, reg).filter((x) => x.level === "FAIL");
  assert.deepEqual(fails, []);
});

function makeProject() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "proj-"));
  fs.mkdirSync(path.join(d, ".github/workflows"), { recursive: true });
  for (const f of reg.engine.workflows) fs.writeFileSync(path.join(d, ".github/workflows", f), projectCaller(fs.readFileSync(path.join(HUB, ".github/workflows", f), "utf8"), { hub: reg.hub, ref: reg.engine.stableRef }));
  const act = `      - uses: ${reg.hub}/${reg.engine.action}@${reg.engine.stableRef}\n`;
  fs.writeFileSync(path.join(d, ".github/workflows/ci.yml"), `name: ci\non:\n  pull_request:\njobs:\n  test:\n    steps:\n${act}      - run: node "$RUNNER_TEMP/orch/doc-sync.mjs"\n  pii:\n    steps:\n${act}      - run: node "$RUNNER_TEMP/orch/pii-scan.mjs"\n`);
  fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ scripts: { test: "node --test src/*.test.mjs" } }));
  fs.writeFileSync(path.join(d, "CLAUDE.md"), "`.github/`와 `scripts/orch/` 금지. `.orch/SUMMARY.md`.\n");
  fs.writeFileSync(path.join(d, "AGENTS.md"), "x");
  fs.mkdirSync(path.join(d, "docs"));
  fs.writeFileSync(path.join(d, "docs/ORCH_MANUAL.md"), `https://github.com/${reg.hub}/blob/main/docs/ORCH_MANUAL.md\n## 이 저장소 설정\n`);
  fs.writeFileSync(path.join(d, "docs/PM_HANDOFF.md"), "## 현재 상태\n## 결정한 것\n## 장애·원인\n## 다음 할 일\n");
  fs.writeFileSync(path.join(d, "docs/roadmap.json"), JSON.stringify({ setup: [], phases: [] }));
  fs.writeFileSync(path.join(d, "docs/architecture.json"), JSON.stringify({ version: 1, purpose: "p", sections: [{ no: "01", blocks: [{ type: "table", head: ["경로", "하는 일"], rows: [["src/core", "핵심"]] }] }] }));
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/ORCH_MANUAL.md", rules: [], structureRoots: ["src/*/"] }));
  fs.mkdirSync(path.join(d, "src/core"), { recursive: true });
  fs.writeFileSync(path.join(d, "src/core/a.mjs"), "export {};\n");
  for (const t of reg.engine.commonTools ?? []) {
    fs.mkdirSync(path.dirname(path.join(d, t)), { recursive: true });
    fs.cpSync(path.join(HUB, t), path.join(d, t), { recursive: true });
  }
  return d;
}
const PROJ = { repo: "o/p", role: "project", public: true, ui: false, requiredChecks: ["test", "pii"], connection: { run: "#1", control: "2026-12-01" } };

test("표준대로 만든 프로젝트는 통과", () => {
  const r = checkProject(PROJ, makeProject(), reg);
  assert.deepEqual(r.filter((x) => x.level !== "OK"), []);
});

test("S1 셸 삽입 (2.30.0): run 셸 안에 바로 쓴 입력 값은 WARN, env로 넘기면 OK", () => {
  const d = makeProject();
  const f = path.join(d, ".github/workflows/ingest.yml");
  fs.writeFileSync(f, "on: workflow_dispatch\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: python x.py --days ${{ inputs.days }}\n");
  let r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["S1 셸 삽입"].level, "WARN");
  assert.match(r["S1 셸 삽입"].text, /ingest\.yml:6/);
  fs.writeFileSync(f, "on: workflow_dispatch\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: python x.py --days \"$DAYS\"\n        env:\n          DAYS: ${{ inputs.days }}\n");
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["S1 셸 삽입"].level, "OK");
});

test("D4 구조 지도 (2.33.0): 구조 문서에 없는 모듈·structureRoots 없음은 WARN", () => {
  const d = makeProject();
  fs.mkdirSync(path.join(d, "src/tax"), { recursive: true });
  fs.writeFileSync(path.join(d, "src/tax/t.mjs"), "export {};\n");
  let r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["D4 구조 지도"].level, "WARN");
  assert.match(r["D4 구조 지도"].text, /없는 모듈 1개: src\/tax/);
  // 비슷한 이름(src/taxes)만 있으면 여전히 빠진 것으로 본다(경로 경계)
  const archPath = path.join(d, "docs/architecture.json");
  const archOrig = fs.existsSync(archPath) ? fs.readFileSync(archPath, "utf8") : "";
  fs.writeFileSync(archPath, archOrig + "\n" + JSON.stringify({ rows: [["src/taxes", "세금들"]] }));
  r = byId(checkProject(PROJ, d, reg));
  assert.match(r["D4 구조 지도"].text, /없는 모듈 1개: src\/tax/);
  fs.writeFileSync(archPath, archOrig);
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/ORCH_MANUAL.md", rules: [] }));
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["D4 구조 지도"].level, "WARN");
  assert.match(r["D4 구조 지도"].text, /structureRoots/);
});

test("U3 화면 테스트 (2.46.0): 화면 프로젝트는 화면 테스트가 모든 화면을 여는지 본다", () => {
  const d = makeProject();
  const UI = { ...PROJ, ui: true };
  fs.mkdirSync(path.join(d, "app/news/[id]"), { recursive: true });
  fs.writeFileSync(path.join(d, "app/page.tsx"), "export default 1\n");
  fs.writeFileSync(path.join(d, "app/news/[id]/page.tsx"), "export default 2\n");
  let r = byId(checkProject(UI, d, reg));
  assert.equal(r["U3 화면 테스트"].level, "WARN");
  assert.match(r["U3 화면 테스트"].text, /화면 테스트\(scripts\/screens\/run\.mjs\) 없음/);
  fs.mkdirSync(path.join(d, "scripts/screens"), { recursive: true });
  fs.writeFileSync(path.join(d, "scripts/screens/run.mjs"), "await page.goto(base + '/');\n");
  r = byId(checkProject(UI, d, reg));
  assert.equal(r["U3 화면 테스트"].level, "FAIL", "화면 테스트는 있는데 CI가 부를 npm run screens가 없음(퀀트 #468)");
  assert.match(r["U3 화면 테스트"].text, /`screens` 스크립트 없음/);
  const pkgPath = path.join(d, "package.json");
  const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, "utf8")) : {};
  fs.writeFileSync(pkgPath, JSON.stringify({ ...pkg, scripts: { ...(pkg.scripts ?? {}), screens: "node scripts/screens/run.mjs" } }));
  r = byId(checkProject(UI, d, reg));
  assert.equal(r["U3 화면 테스트"].level, "WARN");
  assert.match(r["U3 화면 테스트"].text, /열지 않는 화면 1개: \/news\/\[id\]/);
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/ORCH_MANUAL.md", rules: [], structureRoots: ["src/*/"], screensSkipRoutes: ["/news/**"] }));
  r = byId(checkProject(UI, d, reg));
  assert.equal(r["U3 화면 테스트"].level, "OK");
  assert.equal(byId(checkProject(PROJ, d, reg))["U3 화면 테스트"], undefined, "화면 없는 프로젝트는 안 봄");
});

test("옛 방식 엔진 복사본·scripts/orch를 부르는 파일이 있으면 E1 FAIL (2.16.0)", () => {
  const d = makeProject();
  fs.cpSync(path.join(HUB, reg.engine.dir), path.join(d, reg.engine.dir), { recursive: true });
  let r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["E1 엔진"].level, "FAIL");
  assert.match(r["E1 엔진"].text, /옛 방식 복사본/);
  fs.rmSync(path.join(d, reg.engine.dir), { recursive: true });
  fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ scripts: { test: "node --test scripts/orch/*.test.mjs" } }));
  fs.appendFileSync(path.join(d, ".github/workflows/ci.yml"), "  x:\n    steps:\n      - run: node scripts/orch/gate.mjs opus\n");
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["E1 엔진"].level, "FAIL");
  assert.match(r["E1 엔진"].text, /package\.json/);
  assert.match(r["E1 엔진"].text, /ci\.yml/);
});

test("호출 파일이 허브와 다르거나(옛 복사본 포함) 엔진 본문·허브 전용 워크플로가 있으면 E2 FAIL", () => {
  const d = makeProject();
  fs.copyFileSync(path.join(HUB, ".github/workflows/engine-wait.yml"), path.join(d, ".github/workflows/engine-wait.yml"));
  fs.copyFileSync(path.join(HUB, ".github/workflows/usage.yml"), path.join(d, ".github/workflows/usage.yml"));
  fs.copyFileSync(path.join(HUB, ".github/workflows/claude-work.yml"), path.join(d, ".github/workflows/claude-work.yml"));
  const r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["E2 워크플로"].level, "FAIL");
  assert.match(r["E2 워크플로"].text, /허브 전용 usage\.yml/);
  assert.match(r["E2 워크플로"].text, /엔진 본문은 허브에만 engine-wait\.yml/);
  assert.match(r["E2 워크플로"].text, /다름 claude-work\.yml/, "허브 호출 파일 그대로(./ 경로)는 프로젝트에서 못 씀");
});

test("엔진 밖 AI 워크플로가 관문(gate.mjs) 없이 Claude를 부르면 E4 FAIL, 관문이 있으면 통과", () => {
  const d = makeProject();
  const wf = path.join(d, ".github/workflows/brief.yml");
  fs.writeFileSync(wf, "jobs:\n  w:\n    steps:\n      - uses: anthropics/claude-code-action@v1\n");
  assert.equal(byId(checkProject(PROJ, d, reg))["E4 스위치"].level, "FAIL");
  fs.writeFileSync(wf, "jobs:\n  w:\n    steps:\n      - run: node \"$RUNNER_TEMP/orch/gate.mjs\" opus\n      - uses: anthropics/claude-code-action@v1\n");
  assert.equal(byId(checkProject(PROJ, d, reg))["E4 스위치"].level, "OK");
});

test("2.209.0 엔진 밖 Claude 단계가 정해진 모양(토큰 절약 설정·사용량 기록)이 아니면 E5 FAIL — NEW_PROJECT.md의 예가 그대로 통과", () => {
  const lines = fs.readFileSync(path.join(HUB, "docs/NEW_PROJECT.md"), "utf8").split("\n"), from = lines.findIndex((l) => l === "       ```yaml");
  const block = lines.slice(from + 1, lines.indexOf("       ```", from));
  assert.ok(from > 0 && block.length > 20 && block.every((l) => l.startsWith("       ")), "목록 안 코드 칸은 모든 줄이 7칸 이상(덜 들여 쓰면 GitHub 화면에서 칸이 깨짐)");
  const doc = `${block.map((l) => l.slice(7)).join("\n")}\n`.replaceAll("<역할>", "brief-write"), second = doc.replace("(brief-write)", "(brief-check)").replace("tokens.mjs\" brief-write", "tokens.mjs\" brief-check").replace("id: tokens", "id: tokens_brief-check").replaceAll("steps.tokens.", "steps.tokens_brief-check.");
  const engine = "      - uses: jonghee1998/ai-orchestrator/.github/actions/orch-engine@engine-stable\n";
  const ok = `jobs:\n  w:\n    steps:\n${engine}${doc}`;
  assert.deepEqual(aiCostGaps(ok), []);
  assert.deepEqual(aiCostGaps(ok.replaceAll("\n", "\r\n")), [], "줄바꿈 CRLF");
  assert.deepEqual(aiCostGaps(ok.replace("TTL: 5m", "TTL: 5m   # 짧게")), [], "설정 줄 끝 주석");
  assert.deepEqual(aiCostGaps(ok.replace("prompt: …", "prompt: |\n            claude_args: 설명 # 1\n            CLAUDE_CODE_PROMPT_CACHE_TTL: 1h")), [], "지시문 속 글자는 상관없음");
  assert.deepEqual(aiCostGaps(ok.replace("        if: steps.gate.outputs.run == 'true'\n", "").replace("always() && steps.gate.outputs.run == 'true'", "always()")), [], "조건 없는 단계");
  const bad = (from, to, want) => { const y = ok.replace(from, to); assert.notEqual(y, ok, String(from)); assert.match(aiCostGaps(y).join(), want, String(from)); };
  bad("TTL: 5m", "TTL: 1h", /env의/);
  bad(/        env:\n(.*\n.*\n)        with:\n/, "        with:\n$1", /env의/);
  bad(/        env:\n(.*\n.*\n)        with:\n          prompt: …\n/, "        with:\n          prompt: |\n            env:\n$1", /env의/);
  bad(/ +--tools .*\n/, "", /--tools/);
  bad(/ +--tools .*\n/, '            --tools default\n', /--tools/);
  bad(/          prompt: …\n( +claude_args[^]*?)(?=      - name)/, '          prompt: |\n            claude_args: >-\n              --tools "Read"\n          claude_args: >-\n            --max-turns 5\n', /--tools/);
  bad("          name: ${{ steps.tokens.outputs.artifact }}\n", "", /기록·올리기/);
  bad("name: ${{ steps.tokens.outputs.artifact }}", "name: orch-tokens", /기록·올리기/);
  bad("actions/upload-artifact@v4", "actions/cache@v4", /기록·올리기/);
  bad("        id: tokens\n", "", /기록·올리기/);
  bad("if: always() && steps.gate.outputs.run == 'true'", "if: always()", /기록·올리기/);
  bad("- uses: anthropics/claude-code-action@v1", '- uses: "anthropics/claude-code-action@v1"', /정해진 모양이 아닌 Claude 단계 1개/);
  bad("- uses: anthropics/claude-code-action@v1", "- name: 글\n        uses: anthropics/claude-code-action@v1", /정해진 모양이 아닌 Claude 단계 1개/);
  assert.deepEqual(aiCostGaps(ok + second), [], "한 작업에 두 단계, id가 다름");
  assert.deepEqual(aiCostGaps(ok + second.replace("TTL: 5m", "TTL: 1h")), ["env의 토큰 절약 설정 없거나 모양이 다름 1/2"], "두 단계 중 하나만 빠져도 잡음");
  assert.match(aiCostGaps(ok + doc).join(), /겹치지 않는 기록 단계 id\(tokens\)/, "한 작업에 같은 id 두 번이면 GitHub가 파일을 거절");
  assert.deepEqual(aiCostGaps(`${ok}  other:\n    steps:\n${engine}${doc}`), [], "다른 작업이면 같은 id도 됨");
  assert.match(aiCostGaps(ok + second.replace("steps.tokens_brief-check.outputs.artifact != ''", "steps.tokens.outputs.artifact != ''")).join(), /기록·올리기/, "id를 쓰는 곳 하나만 다름");
  bad("- uses: anthropics/claude-code-action@v1", "- { uses: anthropics/claude-code-action@v1 }\n      - uses: a/b@v1", /정해진 모양이 아닌 Claude 단계 1개/);
  assert.deepEqual(aiCostGaps(ok.replace("prompt: …", "prompt: |\n            uses: anthropics/claude-code-action 를 고치지 않는다")), [], "지시문 속 글자는 단계가 아님");
  assert.deepEqual(aiCostGaps("jobs:\n  w:\n    steps:\n      - run: grep 'uses: anthropics/claude-code-action' x\n"), [], "셸 글 속 글자는 단계가 아님");
  assert.deepEqual(aiCostGaps(""), []);
  assert.deepEqual(aiCostGaps("jobs:\n  w:\n    steps:\n      # - uses: anthropics/claude-code-action@v1\n      - run: codex exec x\n"), [], "주석·Codex는 대상 아님");
  assert.match(aiCostGaps(`${ok}  other:\n    steps:\n${doc.replace("brief-write", "x")}`).join(), /엔진 액션/, "다른 작업의 엔진 액션으로는 안 됨");
  bad(engine, `${engine}        if: false\n`, /엔진 액션/);
  assert.match(aiCostGaps(`jobs:\n  w:\n    steps:\n${doc}${engine}`).join(), /엔진 액션/, "뒤에 받음");
  for (const e of ["      - name: 엔진 받기\n        uses: X\n", "      - id: orch\n        uses: X\n"]) assert.deepEqual(aiCostGaps(ok.replace(engine, e.replace("X", engine.trim().slice(8)))), [], "이름 붙인 엔진 받기");
  assert.deepEqual(aiCostGaps(ok.replaceAll("      - name:", "\n      - name:").replace("        with:\n          prompt", "\n        with:\n          prompt")), [], "사이의 빈 줄은 상관없음");
  const cond = (c) => aiCostGaps(ok.replaceAll("steps.gate.outputs.run == 'true'", c)).join();
  assert.equal(cond("!cancelled() && x"), "");
  for (const c of ['"!cancelled() && x"', "${{ x }}"]) assert.match(cond(c), /if 조건/, c);
  // 들여쓰기·따옴표가 달라도 Claude 단계는 놓치지 않는다
  const more = (l) => `${ok}  more:\n    steps:\n${l}\n        with:\n          prompt: hi\n`;
  for (const l of ["    - uses: anthropics/claude-code-action@v1", "    - name: x\n      uses: anthropics/claude-code-action@v1", "        - uses: anthropics/claude-code-action@v1", "      -  uses: anthropics/claude-code-action@v1", '      - "uses": anthropics/claude-code-action@v1', "      - uses : anthropics/claude-code-action@v1", "      - uses: 'anthropics/claude-code-action@v1'", "      - uses: Anthropics/Claude-Code-Action@v1", "      - uses: anthropics/claude-code-action/base-action@v1", "      - name: x\n        uses: anthropics/claude-code-action/base-action@beta", '      - "uses": anthropics/claude-code-action@v1 # v1', "      - uses : anthropics/claude-code-action@v1 # v1", "      - { uses: anthropics/claude-code-action@v1 # c\n        }", "      - uses: >-\n          anthropics/claude-code-action@v1", "      - uses: &c anthropics/claude-code-action@v1", "      - &c { uses: anthropics/claude-code-action@v1 }", "      - uses: anthropics/claude-code-action@feature+x"]) assert.deepEqual(aiCostGaps(more(l)), ["정해진 모양이 아닌 Claude 단계 1개"], l);
  assert.deepEqual(aiCostGaps(`${ok}  more:\n    steps: [{ uses: anthropics/claude-code-action@v1 }]\n`), ["정해진 모양이 아닌 Claude 단계 1개"], "한 줄 목록");
  // 글 칸(지시문·셸)과 주석 속 글자는 줄 전체가 같은 모양이어도 단계가 아니다
  for (const l of ["            uses: anthropics/claude-code-action@v1", "            - uses: anthropics/claude-code-action@v1"]) assert.deepEqual(aiCostGaps(ok.replace("prompt: …", `prompt: |\n            글\n\n${l}`)), [], l);
  assert.deepEqual(aiCostGaps("jobs:\n  w:\n    steps:\n      - run: |\n          cat > a.yml <<'Y'\n          - uses: anthropics/claude-code-action@v1\n          Y\n      - run: echo   # uses: anthropics/claude-code-action@v1\n"), [], "heredoc·줄 끝 주석");
  // 올리기 이름은 tokens.mjs가 만들고 허브 speed.mjs가 읽는 그 출력이어야 한다.
  assert.match(aiRecordSteps("x"), /name: \$\{\{ steps\.tokens\.outputs\.artifact \}\}/);
  assert.match(fs.readFileSync(path.join(HUB, "scripts/orch/tokens.mjs"), "utf8"), /["'`]artifact/);
  const d = makeProject(), wf = path.join(d, ".github/workflows/brief.yml");
  fs.writeFileSync(wf, ok.replace("TTL: 5m", "TTL: 1h"));
  assert.equal(byId(checkProject(PROJ, d, reg))["E5 AI 사용량"].level, "FAIL");
  for (const l of ["    - uses: anthropics/claude-code-action@v1", "      - uses: Anthropics/claude-code-action@v1", "      - uses: anthropics/claude-code-action/base-action@v1", "      - uses: anthropics/claude-code-action@v1 # v1"]) {
    fs.writeFileSync(wf, `jobs:\n  w:\n    steps:\n${l}\n`);
    for (const k of ["E4 스위치", "E5 AI 사용량"]) assert.equal(byId(checkProject(PROJ, d, reg))[k].level, "FAIL", `${k}: ${l}`);
  }
  fs.writeFileSync(wf, 'jobs:\n  w:\n    steps:\n      - run: node "$RUNNER_TEMP/orch/gate.mjs" codex\n      - name: Codex exec 실행   # Codex exec로 돌린다\n        run: codex exec -s read-only "hi"\n');
  assert.equal(byId(checkProject(PROJ, d, reg))["E4 스위치"].level, "OK", "이름·주석의 'Codex exec'는 AI 단계가 아님");
  for (const x of ["# anthropics/claude-code-base-action은 쓰지 않는다", "# Anthropics/Claude-Code-Action", "- run: |\n          npx @openai/codex exec a\n          npx @openai/codex exec b"]) {
    fs.writeFileSync(wf, `jobs:\n  w:\n    steps:\n      - run: node "$RUNNER_TEMP/orch/gate.mjs" codex\n      ${x}\n      - run: codex exec y\n`);
    assert.equal(byId(checkProject(PROJ, d, reg))["E4 스위치"].level, "OK", `예전과 같은 셈: ${x}`);
  }
  fs.writeFileSync(wf, ok.replace("claude-code-action@v1", "claude-code-base-action@beta"));
  assert.equal(byId(checkProject(PROJ, d, reg))["E5 AI 사용량"].level, "FAIL", "base-action만 쓰는 파일도 봄");
  assert.equal(byId(checkProject(PROJ, d, reg))["E4 스위치"].level, "FAIL", "관문 없는 base-action도 봄");
  fs.writeFileSync(wf, ok);
  assert.equal(byId(checkProject(PROJ, d, reg))["E5 AI 사용량"].level, "OK");
});

test("문서·형식·CI·연결 판정 누락을 잡음", () => {
  const d = makeProject();
  fs.rmSync(path.join(d, "docs/architecture.json"));
  fs.writeFileSync(path.join(d, "docs/PM_HANDOFF.md"), "## 현재 상태\n");
  fs.writeFileSync(path.join(d, ".github/workflows/ci.yml"), "name: build\non:\n  push:\njobs:\n  test:\n");
  const r = byId(checkProject({ ...PROJ, connection: { run: null, control: null } }, d, reg));
  assert.equal(r["D1 문서"].level, "FAIL");
  assert.equal(r["D2 규칙"].level, "FAIL");
  assert.match(r["D2 규칙"].text, /장애·원인/);
  assert.equal(r["E3 CI"].level, "FAIL");
  assert.match(r["E3 CI"].text, /pii/);
  assert.match(r["E3 CI"].text, /doc-sync/);
  assert.equal(r["C1 연결 판정"].level, "FAIL");
  assert.equal(byId(checkProject({ ...PROJ, connection: { run: "#1", control: null } }, makeProject(), reg))["C1 연결 판정"].level, "WARN");
});

test("C1 FAIL·WARN 문구는 다음 할 일(연결 판정 2·3 기록)을 안내하고, OK 문구는 그대로", () => {
  const fail = byId(checkProject({ ...PROJ, connection: { run: null, control: null } }, makeProject(), reg))["C1 연결 판정"];
  assert.equal(fail.level, "FAIL");
  assert.match(fail.text, /연결 판정/);
  assert.match(fail.text, /connection/);
  const warn = byId(checkProject({ ...PROJ, connection: { run: "#1", control: null } }, makeProject(), reg))["C1 연결 판정"];
  assert.equal(warn.level, "WARN");
  assert.match(warn.text, /연결 판정/);
  assert.match(warn.text, /connection/);
  const ok = byId(checkProject(PROJ, makeProject(), reg))["C1 연결 판정"];
  assert.equal(ok.level, "OK");
  assert.match(ok.text, /실행 #1 · 제어 2026-12-01/);
});

test("구조 섹션은 00(예: 수집 일정) 또는 01부터, 두 자리 오름차순", () => {
  const d = makeProject();
  const put = (nos) => fs.writeFileSync(path.join(d, "docs/architecture.json"), JSON.stringify({ version: 1, purpose: "p", sections: nos.map((no) => ({ no })) }));
  put(["00", "01", "02"]);
  assert.equal(byId(checkProject(PROJ, d, reg))["D3 로드맵·구조"].level, "OK");
  put(["02", "01"]);
  assert.equal(byId(checkProject(PROJ, d, reg))["D3 로드맵·구조"].level, "FAIL");
  put(["1"]);
  assert.equal(byId(checkProject(PROJ, d, reg))["D3 로드맵·구조"].level, "FAIL");
});

test("화면 프로젝트: 디자인 스킬이 허브와 다르면 FAIL, 같고 기준 문서가 없으면 WARN", () => {
  const d = makeProject();
  const ui = { ...PROJ, ui: true };
  assert.equal(byId(checkProject(ui, d, reg))["U1 디자인"].level, "FAIL");
  fs.cpSync(path.join(HUB, reg.engine.designSkill), path.join(d, reg.engine.designSkill), { recursive: true });
  fs.appendFileSync(path.join(d, "CLAUDE.md"), "디자인 스킬 Impeccable\n");
  assert.equal(byId(checkProject(ui, d, reg))["U1 디자인"].level, "WARN");
  fs.writeFileSync(path.join(d, "PRODUCT.md"), "x");
  fs.writeFileSync(path.join(d, "DESIGN.md"), "x");
  assert.equal(byId(checkProject(ui, d, reg))["U1 디자인"].level, "OK");
  assert.deepEqual(diffDirs(path.join(HUB, reg.engine.designSkill), path.join(d, reg.engine.designSkill)), { missing: [], extra: [], changed: [] });
});

test("A1: UI project needs an https Website (homepage) for the dashboard link; hub and no-UI are skipped", async () => {
  const { appLinkCheck } = await import("./check-projects.mjs");
  const p = { repo: "o/r", role: "project", ui: true };
  assert.equal(appLinkCheck(p, "https://app.example.invalid").level, "OK");
  assert.equal(appLinkCheck(p, "").level, "WARN");
  assert.equal(appLinkCheck(p, null).level, "WARN");
  assert.equal(appLinkCheck(p, "http://x.example.invalid").level, "WARN");
  assert.match(appLinkCheck(p, undefined).text, /확인하지 못함/);
  assert.equal(appLinkCheck({ ...p, role: "hub" }, null), null);
  assert.equal(appLinkCheck({ ...p, ui: false }, null), null);
});

test("U2 (2.144.0): 화면 테스트가 읽는 파일이 screensSkipPaths에 걸려도 새 screens-needed가 돌리면 OK, 옛 사본이면 FAIL (대시보드 #165 재발 방지)", () => {
  const d = makeProject();
  fs.mkdirSync(path.join(d, "scripts/screens"), { recursive: true });
  fs.writeFileSync(path.join(d, "docs/INGEST.md"), "x");
  fs.writeFileSync(path.join(d, "docs/OTHER.md"), "x");
  fs.writeFileSync(path.join(d, "scripts/screens/api.mjs"), "const doc = readFileSync(new URL('../../docs/INGEST.md', import.meta.url));\nconst u = 'https://example.com/a.md'; const n = 'docs/none.md';\n");
  const map = (skip) => fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/ORCH_MANUAL.md", rules: [], screensSkipPaths: skip }));
  map(["docs/**"]);
  let r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["U2 화면 건너뛰기"].level, "OK", "screens-needed가 같은 목록을 읽어 돌림");
  assert.match(r["U2 화면 건너뛰기"].text, /그중 1개는 목록에 걸려도/);
  // 이 파일이 바뀐 PR은 실제로 화면 테스트를 돈다(엔진 판단으로 확인)
  assert.equal(decideScreens({ changed: ["docs/INGEST.md"], skipPaths: ["docs/**"], event: "pull_request", mustRun: [...screensReads(d).keys()] }).run, true);
  assert.equal(decideScreens({ changed: ["docs/OTHER.md"], skipPaths: ["docs/**"], event: "pull_request", mustRun: [...screensReads(d).keys()] }).run, false, "URL·없는 파일·안 읽는 파일은 세지 않음");
  // 판단이 없는 옛 screens-needed 사본이 있으면 FAIL
  fs.mkdirSync(path.join(d, "scripts/orch"), { recursive: true });
  fs.writeFileSync(path.join(d, "scripts/orch/screens-needed.mjs"), "export function decide() {}\n");
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["U2 화면 건너뛰기"].level, "FAIL");
  assert.match(r["U2 화면 건너뛰기"].text, /docs\/INGEST\.md\(scripts\/screens\/api\.mjs, docs\/\*\*\)/);
  map(["docs/OTHER.md"]);
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["U2 화면 건너뛰기"].level, "OK");
  assert.match(r["U2 화면 건너뛰기"].text, /2개 모두/, "화면 스크립트 자신 + 읽는 파일");
});

test("U4 데이터 테스트 나누기 (2.101.0): 화면만 목록이 데이터 파일을 덮거나, 데이터 테스트가 읽는 화면 경로 파일을 ci.yml이 안 돌리면 FAIL", () => {
  const d = makeProject();
  fs.mkdirSync(path.join(d, "tests"), { recursive: true });
  fs.mkdirSync(path.join(d, "lib"), { recursive: true });
  fs.mkdirSync(path.join(d, "quant"), { recursive: true });
  fs.writeFileSync(path.join(d, "lib/streak.ts"), "export const Q = 'select 1';");
  fs.writeFileSync(path.join(d, "quant/a.py"), "x = 1");
  fs.writeFileSync(path.join(d, "docs/HANDOFF.md"), "x");
  fs.writeFileSync(path.join(d, "tests/test_doc.py"), 'h = (ROOT / "docs" / "HANDOFF.md").read_text()');
  const map = (light, data = []) => fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/ORCH_MANUAL.md", rules: [], lightTestPaths: light, dataPaths: data }));
  const ci = path.join(d, ".github/workflows/ci.yml");
  const ci0 = fs.readFileSync(ci, "utf8");
  // 목록이 없으면 항목 없음
  assert.equal(byId(checkProject(PROJ, d, reg))["U4 데이터 테스트 나누기"], undefined);
  // 데이터 파일(quant/*.py)을 덮는 목록 → FAIL
  map(["**"]);
  let r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["U4 데이터 테스트 나누기"].level, "FAIL");
  assert.match(r["U4 데이터 테스트 나누기"].text, /quant\/a\.py/);
  // 저장소 dataPaths(lib/**)도 데이터
  map(["lib/**", "docs/**"], ["lib/**"]);
  assert.match(byId(checkProject(PROJ, d, reg))["U4 데이터 테스트 나누기"].text, /lib\/streak\.ts/);
  // 목록은 맞지만 ci.yml이 판단을 안 씀 → WARN
  map(["docs/**", "components/**"]);
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["U4 데이터 테스트 나누기"].level, "WARN");
  // 판단은 쓰지만 데이터 테스트가 읽는 docs/HANDOFF.md를 돌리지 않음(outputs.tests 없음) → FAIL
  fs.writeFileSync(ci, ci0 + "\n# node \"$RUNNER_TEMP/orch/tests-needed.mjs\"\n# if: steps.need.outputs.full != 'false'\n");
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["U4 데이터 테스트 나누기"].level, "FAIL");
  assert.match(r["U4 데이터 테스트 나누기"].text, /docs\/HANDOFF\.md←tests\/test_doc\.py/);
  // 2.102.0: 고른 테스트를 돌리면서 전체 설치(light-pytest 안 씀) → WARN
  fs.writeFileSync(ci, ci0 + "\n# node \"$RUNNER_TEMP/orch/tests-needed.mjs\"\n# if: steps.need.outputs.full != 'false'\n# TESTS: ${{ steps.need.outputs.tests }}\n# run: python3 -m pytest -q $TESTS\n");
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["U4 데이터 테스트 나누기"].level, "WARN");
  assert.match(r["U4 데이터 테스트 나누기"].text, /light-pytest\.mjs/);
  fs.writeFileSync(ci, ci0 + "\n# node \"$RUNNER_TEMP/orch/tests-needed.mjs\"\n# if: steps.need.outputs.full != 'false'\n# TESTS: ${{ steps.need.outputs.tests }}\n# run: node \"$RUNNER_TEMP/orch/light-pytest.mjs\"\n");
  // 2.130.0: 데이터 테스트 위치(heavyTestPaths)를 안 적으면 데이터만 기준 모드가 못 켜짐 → WARN, 적으면 OK
  assert.match(byId(checkProject(PROJ, d, reg))["U4 데이터 테스트 나누기"].text, /못 켜짐/);
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/ORCH_MANUAL.md", rules: [], lightTestPaths: ["docs/**", "components/**"], heavyTestPaths: ["tests/**/*.py"] }));
  assert.equal(byId(checkProject(PROJ, d, reg))["U4 데이터 테스트 나누기"].level, "OK");
});

test("U2 (2.144.0): 화면 스크립트가 import하는 코드(와 그 import)도 화면 테스트 대상, 그 코드가 읽는 데이터 파일은 아님", () => {
  const d = makeProject();
  fs.mkdirSync(path.join(d, "scripts/screens"), { recursive: true });
  fs.mkdirSync(path.join(d, "lib"), { recursive: true });
  fs.writeFileSync(path.join(d, "scripts/screens/f.mjs"), 'import { a } from "../../lib/a.mjs";\n');
  fs.writeFileSync(path.join(d, "lib/a.mjs"), 'import { b } from "./b.mjs";\nconst skipMe = readFileSync("docs/OTHER.md");\n');
  fs.writeFileSync(path.join(d, "lib/b.mjs"), "export const b = 1;\n");
  fs.writeFileSync(path.join(d, "docs/OTHER.md"), "x");
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/ORCH_MANUAL.md", rules: [], screensSkipPaths: ["lib/b.mjs", "docs/**"] }));
  const reads = [...screensReads(d).keys()];
  assert.ok(reads.includes("lib/b.mjs") && reads.includes("lib/a.mjs"));
  assert.ok(!reads.includes("docs/OTHER.md"), "import한 코드가 읽는 데이터 파일은 세지 않음");
  assert.equal(decideScreens({ changed: ["lib/b.mjs"], skipPaths: ["lib/b.mjs", "docs/**"], event: "pull_request", mustRun: reads }).run, true);
  const r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["U2 화면 건너뛰기"].level, "OK");
  assert.doesNotMatch(r["U2 화면 건너뛰기"].text, /OTHER/);
});

test("pull_request_target으로 깨어나는 워크플로가 있으면 E2 FAIL (공개 저장소에서 2026-12-02부터 막힘)", () => {
  const d = makeProject();
  fs.writeFileSync(path.join(d, ".github/workflows/own.yml"), "name: own\non:\n  pull_request_target:\n    types: [closed]\njobs: {}\n");
  let r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["E2 워크플로"].level, "FAIL");
  assert.match(r["E2 워크플로"].text, /pull_request_target 씀 own\.yml/);
  fs.writeFileSync(path.join(d, ".github/workflows/own.yml"), "name: own\non: [push, pull_request_target]\njobs: {}\n");
  assert.match(byId(checkProject(PROJ, d, reg))["E2 워크플로"].text, /pull_request_target 씀 own\.yml/);
  // 주석이나 if 조건 속 이름은 트리거가 아님
  fs.writeFileSync(path.join(d, ".github/workflows/own.yml"), "name: own\non:\n  # pull_request_target: 막힘\n  push:\njobs:\n  a:\n    if: github.event_name == 'pull_request_target'\n");
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["E2 워크플로"].level, "OK");
});

test("T1 공통 도구(2.24.0): 프로젝트에 허브와 같은 공통 도구가 없으면 FAIL, 맞추면 OK", () => {
  const d = makeProject();
  const t1 = () => byId(checkProject(PROJ, d, reg))["T1 공통 도구"];
  assert.equal(t1().level, "OK");
  fs.rmSync(path.join(d, ".claude"), { recursive: true });
  assert.equal(t1().level, "FAIL");
  assert.match(t1().text, /verification-loop 없음/);
  for (const t of reg.engine.commonTools) {
    fs.mkdirSync(path.dirname(path.join(d, t)), { recursive: true });
    fs.cpSync(path.join(HUB, t), path.join(d, t), { recursive: true });
  }
  assert.equal(t1().level, "OK");
  fs.appendFileSync(path.join(d, ".claude/agents/build-error-resolver.md"), "x");
  assert.equal(t1().level, "FAIL");
  assert.match(t1().text, /build-error-resolver\.md 허브와 다름/);
});

test("S2 안 쓰는 환경변수(엔진 2.35.0): 설정표·예시 env에만 있는 이름은 WARN, 엔진이 읽는 이름·쓰는 이름은 OK", () => {
  const d = makeProject();
  const man = path.join(d, "docs/ORCH_MANUAL.md");
  fs.appendFileSync(man, "| `ORCH_AUTO` | Variable |\n| `BOT_PAT` | Secret |\n");
  fs.writeFileSync(path.join(d, ".env.example"), "BOT_PAT=\n");
  assert.equal(byId(checkProject(PROJ, d, reg))["S2 안 쓰는 환경변수"].level, "OK");
  fs.appendFileSync(man, "| `OLD_KEY` | Secret |\n");
  fs.writeFileSync(path.join(d, ".env.example"), "BOT_PAT=\n# STALE_TOKEN=\n");
  const w = byId(checkProject(PROJ, d, reg))["S2 안 쓰는 환경변수"];
  assert.equal(w.level, "WARN");
  assert.match(w.text, /OLD_KEY\(설정표\)/);
  assert.match(w.text, /STALE_TOKEN\(\.env\.example\)/);
  assert.doesNotMatch(w.text, /BOT_PAT|ORCH_AUTO/);
});

test("S3 보안 헤더 (2.41.0): Next 앱이면 next.config에 네 가지가 있어야 OK, 하나라도 빠지면 WARN, Next가 아니면 항목 없음", async () => {
  const d = makeProject();
  assert.equal(byId(checkProject(PROJ, d, reg))["S3 보안 헤더"], undefined);
  fs.writeFileSync(path.join(d, "next.config.ts"), "export default {};\n");
  let r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["S3 보안 헤더"].level, "WARN");
  assert.match(r["S3 보안 헤더"].text, /X-Frame-Options/);
  fs.writeFileSync(path.join(d, "next.config.ts"), `export default { headers: async () => [{ source: "/:path*", headers: ${JSON.stringify(SEC_HEADERS.slice(0, 3).map((key) => ({ key, value: "x" })))} }] };\n`);
  r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["S3 보안 헤더"].level, "WARN");
  assert.match(r["S3 보안 헤더"].text, /Permissions-Policy/);
  // 허브 자신의 next.config는 네 가지를 모두 모든 경로에 붙임(점검 목록과 실제 설정이 같음)
  const hubCfg = await import(path.join(HUB, "next.config.mjs"));
  assert.deepEqual(hubCfg.securityHeaders.map((h) => h.key), SEC_HEADERS);
  const routes = await hubCfg.default.headers();
  assert.deepEqual(routes, [{ source: "/:path*", headers: hubCfg.securityHeaders }]);
  assert.equal(byId(checkProject({ ...reg.projects.find((p) => p.role === "hub"), connection: { run: "x", control: "y" } }, HUB, reg))["S3 보안 헤더"].level, "OK");
});

test("E3 (2.84.0): CI에 다른 프로젝트가 필수로 쓰는 검사 잡이 있는데 requiredChecks에 없으면 FAIL — 12-12 ai-teaching screens·db 재발 방지", () => {
  const d = makeProject();
  fs.appendFileSync(path.join(d, ".github/workflows/ci.yml"), "  screens:\n    steps:\n      - run: echo\n  lint:\n    steps:\n      - run: echo\n");
  const r = byId(checkProject(PROJ, d, reg));
  assert.equal(r["E3 CI"].level, "FAIL");
  assert.match(r["E3 CI"].text, /screens/);
  assert.doesNotMatch(r["E3 CI"].text, /lint/, "a job no project gates on is not flagged");
  assert.equal(byId(checkProject({ ...PROJ, requiredChecks: ["test", "pii", "screens"] }, d, reg))["E3 CI"].level, "OK", "listed -> OK");
});

test("2026-12-13 시나리오 SC10: 등록부에 없는 인자는 R0 등록 실패, 경로를 못 받은 등록 저장소는 건너뜀 목록(❌ 줄)으로", () => {
  const r = { hub: "o/hub", projects: [{ repo: "o/hub" }, { repo: "o/a" }, { repo: "O/B" }] };
  const p = targetProblems(r, { "o/hub": "/h", "o/a": "/a", "o/new-sim": "/n" });
  assert.deepEqual(p.unknown, ["o/new-sim"]);
  assert.deepEqual(p.skipped, ["O/B"]);
  assert.deepEqual(targetProblems(r, { "o/hub": "/h", "o/a": "/a", "o/b": "/b" }), { unknown: [], skipped: [] });
});

test("2026-12-13 시나리오 SC10: 실제 실행 — 등록부에 없는 저장소를 주면 ❌ R0 줄이 나오고, 건너뛴 저장소마다 ❌ 줄이 있어 FAIL 수와 ❌ 줄 수가 같음", async () => {
  const { spawnSync } = await import("node:child_process");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cp-unknown-"));
  const out = spawnSync(process.execPath, [path.join(HUB, "scripts/check-projects.mjs"), `zz-none/not-registered=${tmp}`], { encoding: "utf8", env: { ...process.env, GITHUB_TOKEN: "" } });
  const text = out.stdout;
  assert.match(text, /## zz-none\/not-registered\n❌ R0 등록/);
  const total = Number(/❌ FAIL (\d+)개/.exec(text)?.[1]);
  const crosses = text.split("\n").filter((l) => l.startsWith("❌ ") && !l.startsWith("❌ FAIL")).length;
  assert.equal(crosses, total);
  assert.equal(out.status, 1);
});

test("U4 (2.130.0): 데이터만 기준 모드가 꺼졌거나 못 켜지면 WARN에 이유 — 등록된 모든 저장소에 기본으로 켜지는지 점검", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "u4-"));
  const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), s); };
  const map = (m) => put("docs/impact-map.json", JSON.stringify({ lightTestPaths: ["src/ui/**"], ...m }));
  put("test-data/a.test.mjs", 'import "../src/data/f.mjs";');
  put("src/data/f.mjs", "export const f = 1;");
  const files = ["test-data/a.test.mjs", "src/data/f.mjs", "docs/impact-map.json"];
  map({ heavyTestPaths: ["test-data/**"] });
  assert.equal(lightTestProblems(d, files).dataOnly, "on");
  assert.deepEqual(lightTestProblems(d, files).warn, []);
  map({});   // 데이터 테스트 위치를 안 적음 → 못 켜짐
  assert.equal(lightTestProblems(d, files).dataOnly, "off");
  assert.match(lightTestProblems(d, files).warn.join(" "), /못 켜짐\(heavyTestPaths/);
  map({ heavyTestPaths: ["test-data/**"], lightMode: "allow" });   // 끔
  assert.match(lightTestProblems(d, files).warn.join(" "), /끔\(lightMode "allow"\)/);
  put("tests/test_x.py", 'for f in os.listdir("config"): pass');   // 무엇을 읽는지 모름 → 못 켜짐(이유 표시)
  map({ heavyTestPaths: ["test-data/**"] });
  assert.match(lightTestProblems(d, [...files, "tests/test_x.py"]).warn.join(" "), /못 켜짐\(파이썬 데이터 테스트 쪽 tests\/test_x\.py/);
  fs.rmSync(d, { recursive: true, force: true });
});
