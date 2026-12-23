import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRuleViolations, formatViolations, toolRulesReport, RULES_HEADING, SCREEN_HEADING, screenWarnings, formatScreenWarnings } from "./tool-rules.mjs";
import { summarizeTools } from "./tools.mjs";

const use = (name, input = {}) => ({ type: "tool_use", name, input });
const rec = (...uses) => [{ type: "assistant", message: { content: uses } }, { type: "result", num_turns: 3 }];
const UI = ["src/app/**/*.tsx", "src/components/**"];

test("도구 규칙(2.20.0): 검증 명령이 없으면 위반, 있으면 통과", () => {
  const none = summarizeTools(rec(use("Edit", {}), use("Bash", { command: "ls" })));
  assert.equal(toolRuleViolations({ summary: none, files: ["src/lib/a.ts"], uiPaths: UI }).length, 1);
  assert.match(toolRuleViolations({ summary: none, files: ["src/lib/a.ts"], uiPaths: UI })[0], /검증 명령/);
  const ok = summarizeTools(rec(use("Bash", { command: "npm test" })));
  assert.deepEqual(toolRuleViolations({ summary: ok, files: ["src/lib/a.ts"], uiPaths: UI }), []);
});

test("도구 규칙: 화면 파일을 바꾸면 impeccable 필요 — Skill 도구나 스킬 파일 읽기 둘 다 인정", () => {
  const files = ["src/app/page.tsx", "src/lib/a.ts"];
  const noSkill = summarizeTools(rec(use("Bash", { command: "npm run typecheck" })));
  const v = toolRuleViolations({ summary: noSkill, files, uiPaths: UI });
  assert.equal(v.length, 1);
  assert.match(v[0], /impeccable/);
  assert.match(v[0], /src\/app\/page\.tsx/);
  for (const u of [use("Skill", { skill: "impeccable" }), use("Read", { file_path: ".claude/skills/impeccable/SKILL.md" }), use("Read", { file_path: "/home/runner/work/x/x/.claude/skills/impeccable/reference/craft-floor.md" })]) {
    const s = summarizeTools(rec(use("Bash", { command: "npm test" }), u));
    assert.deepEqual(toolRuleViolations({ summary: s, files, uiPaths: UI }), [], JSON.stringify(u));
  }
  // uiPaths가 없는 저장소는 화면 규칙 없음
  assert.deepEqual(toolRuleViolations({ summary: noSkill, files, uiPaths: undefined }), []);
});

test("도구 규칙: 기록 없음·바뀐 파일 없음은 판단하지 않음(막지 않음)", () => {
  assert.deepEqual(toolRuleViolations({ summary: null, files: ["src/app/page.tsx"], uiPaths: UI }), []);
  assert.deepEqual(toolRuleViolations({ summary: summarizeTools([]), files: ["a"], uiPaths: UI }), []);
  const none = summarizeTools(rec(use("Edit", {})));
  assert.deepEqual(toolRuleViolations({ summary: none, files: [], uiPaths: UI }), []);
  assert.equal(formatViolations([]), "");
  assert.ok(formatViolations(["x"]).startsWith(RULES_HEADING));
});

test("toolRulesReport: 실행 기록 파일 + 시작 커밋 impact-map 의 uiPaths 로 위반 절을 만듦", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));
  const exec = path.join(dir, "exec.json");
  fs.writeFileSync(exec, JSON.stringify(rec(use("Edit", {}))));
  const calls = [];
  const git = (...a) => {
    calls.push(a.join(" "));
    if (a[0] === "diff") return "src/components/x.tsx\nREADME.md";
    if (a[0] === "show") return JSON.stringify({ uiPaths: UI });
    if (a[0] === "ls-tree") return "impeccable\nverification-loop";   // 2.143.0: impeccable 규칙은 설치돼 있을 때만
    return "";
  };
  const r = toolRulesReport("abc123", { execFile: exec, git });
  assert.ok(r.startsWith(RULES_HEADING));
  assert.match(r, /검증 명령/);
  assert.match(r, /impeccable/);
  assert.ok(calls.includes("show abc123:docs/impact-map.json"), "화면 경로는 시작 커밋에서 읽음(구현자가 못 바꿈)");
  assert.ok(calls.includes("diff --cached --name-only abc123"));
  const noImpeccable = toolRulesReport("abc123", { execFile: exec, git: (...a) => (a[0] === "ls-tree" ? "verification-loop" : git(...a)) });
  assert.doesNotMatch(noImpeccable, /impeccable/, "2.143.0: 설치 안 된 impeccable은 위반 아님(시험장 #871)");
  assert.match(noImpeccable, /검증 명령/);
  assert.equal(toolRulesReport("abc", { execFile: path.join(dir, "none.json"), git }), "", "기록 파일 없음(Codex 구현) → 판단 안 함");
  fs.writeFileSync(exec, "{not json");
  assert.equal(toolRulesReport("abc", { execFile: exec, git }), "", "깨진 기록 → 판단 안 함");
});

test("2.24.0: skillPaths — changing a skill's files without using it is a violation, only when that skill is installed", () => {
  const sp = { "quant-research": ["quant/**"] };
  const files = ["quant/lab/a.py"];
  const noSkill = summarizeTools(rec(use("Bash", { command: "npm test" })));
  const v = toolRuleViolations({ summary: noSkill, files, uiPaths: UI, skillPaths: sp, installed: ["quant-research"] });
  assert.equal(v.length, 1);
  assert.match(v[0], /`quant-research` 담당 파일\(`quant\/lab\/a\.py`\)/);
  assert.deepEqual(toolRuleViolations({ summary: noSkill, files, uiPaths: UI, skillPaths: sp, installed: [] }), [], "not installed -> not required");
  assert.deepEqual(toolRuleViolations({ summary: noSkill, files: ["lib/a.ts"], uiPaths: UI, skillPaths: sp, installed: ["quant-research"] }), []);
  const used = summarizeTools(rec(use("Bash", { command: "npm test" }), use("Skill", { skill: "quant-research" })));
  assert.deepEqual(toolRuleViolations({ summary: used, files, uiPaths: UI, skillPaths: sp, installed: ["quant-research"] }), []);
});

test("toolRulesReport reads skillPaths and installed skills from the start commit", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));
  const exec = path.join(dir, "exec.json");
  fs.writeFileSync(exec, JSON.stringify(rec(use("Bash", { command: "npm test" }))));
  const calls = [];
  const git = (...a) => {
    calls.push(a.join(" "));
    if (a[0] === "diff") return "quant/models/x.py";
    if (a[0] === "show") return JSON.stringify({ uiPaths: UI, skillPaths: { "quant-research": ["quant/**"] } });
    if (a[0] === "ls-tree") return "impeccable\nquant-research";
    return "";
  };
  assert.match(toolRulesReport("s1", { execFile: exec, git }), /quant-research/);
  assert.ok(calls.includes("ls-tree --name-only s1:.claude/skills"));
});

test("도구 규칙 4번(2.61.0): 나중에 깨우기로 넘기거나 백그라운드 검증 결과를 안 읽으면 위반", () => {
  const files = ["quant/a.py"];
  const wake = summarizeTools(rec(use("Bash", { command: "npm test" }), use("ScheduleWakeup", { delaySeconds: 270 })));
  const v1 = toolRuleViolations({ summary: wake, files, uiPaths: UI });
  assert.equal(v1.length, 1);
  assert.match(v1[0], /나중에 깨우기/);
  const bg = summarizeTools(rec(use("Bash", { command: "npm test", run_in_background: true })));
  const v2 = toolRuleViolations({ summary: bg, files, uiPaths: UI });
  assert.equal(v2.length, 1);
  assert.match(v2[0], /백그라운드로 돌려 놓고 결과를 읽지 않았습니다/);
  assert.match(v2[0], /`npm test`/);
  const ok = summarizeTools(rec(use("Bash", { command: "npm test", timeout: 600000 })));
  assert.deepEqual(toolRuleViolations({ summary: ok, files, uiPaths: UI }), []);
});

test("2.61.0 구현 잡 설정: Claude 단계가 Bash 제한 10분·나중에 깨우기 금지로 돈다", () => {
  const wf = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8");
  const step = wf.slice(wf.indexOf("- name: Claude\n"), wf.indexOf("- name: Token use (step-impl"));
  assert.match(step, /uses: anthropics\/claude-code-action@v1/);
  assert.match(step, /--disallowedTools "ScheduleWakeup,CronCreate[,"]/);
  assert.match(step, /BASH_DEFAULT_TIMEOUT_MS: '600000'/);
});

test("2.87.0 화면 확인 경고: 화면 파일을 바꾸고 화면을 한 번도 안 열면 경고 — 규칙 위반 제목이 아니라 FAIL로 안 이어진다", () => {
  const files = ["src/app/page.tsx"];
  const blind = summarizeTools(rec(use("Bash", { command: "npm test" })));
  const looked = summarizeTools(rec(use("Bash", { command: "npm test" }), use("Bash", { command: "npm run screens" })));
  const w = screenWarnings({ summary: blind, files, uiPaths: UI, playwright: true });
  assert.equal(w.length, 1);
  assert.match(w[0], /한 번도 직접 열어 보지 않았습니다/);
  assert.deepEqual(screenWarnings({ summary: looked, files, uiPaths: UI, playwright: true }), []);
  assert.deepEqual(screenWarnings({ summary: blind, files, uiPaths: UI, playwright: false }), []);
  assert.deepEqual(screenWarnings({ summary: blind, files: ["src/lib/a.ts"], uiPaths: UI, playwright: true }), []);
  assert.deepEqual(screenWarnings({ summary: summarizeTools([]), files, uiPaths: UI, playwright: true }), []);
  const out = formatScreenWarnings(w);
  assert.ok(out.startsWith(SCREEN_HEADING));
  assert.ok(!out.includes(RULES_HEADING));
  assert.notEqual(SCREEN_HEADING, RULES_HEADING);
});

test("2.87.0 toolRulesReport: 화면 경고는 시작 커밋 package.json에 Playwright가 있을 때만, 위반 절 뒤에 따로 붙는다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));
  const exec = path.join(dir, "exec.json");
  fs.writeFileSync(exec, JSON.stringify(rec(use("Bash", { command: "npm test" }), use("Skill", { skill: "impeccable" }))));
  const mk = (pkg) => (...a) => {
    if (a[0] === "diff") return "src/app/page.tsx";
    if (a[0] === "show" && a[1].endsWith(":docs/impact-map.json")) return JSON.stringify({ uiPaths: UI });
    if (a[0] === "show" && a[1] === "abc:package.json") return JSON.stringify(pkg);
    return "";
  };
  const r = toolRulesReport("abc", { execFile: exec, git: mk({ devDependencies: { "@playwright/test": "^1" } }) });
  assert.ok(r.startsWith(SCREEN_HEADING), "규칙 위반은 없고 화면 경고만");
  assert.ok(!r.includes(RULES_HEADING), "검수자가 FAIL하는 제목은 붙지 않는다");
  assert.equal(toolRulesReport("abc", { execFile: exec, git: mk({ dependencies: {} }) }), "", "Playwright 없는 저장소는 경고 안 함");
});

// 2.161.0: React 훅 파일은 디자인 스킬을 요구하지 않음(개인 대시보드 use-dashboard-data.ts로 고치기 라운드 3번).
test("2.161.0 [경로] 디자인 스킬: uiPaths 안 React 훅(use-*.ts·useX.ts)은 빼고, 화면을 그리는 .ts·.mjs·.tsx는 그대로", () => {
  const ui = ["components/**", "src/ui/**", "app/**/*.tsx"];
  const noSkill = summarizeTools(rec(use("Bash", { command: "npm test" })));
  for (const f of ["components/dashboard/use-dashboard-data.ts", "components/live/useAuthedJson.ts", "components/x/useThing.mjs", "components/x/use-y.cjs"]) {
    assert.deepEqual(toolRuleViolations({ summary: noSkill, files: [f], uiPaths: ui }), [], f);
  }
  for (const f of ["components/AdminView.ts", "src/ui/page.mjs", "components/user-card.tsx", "components/useful.ts", "components/users.ts", "components/useX.tsx", "components/use.ts", "app/use-x/page.tsx"]) {
    const v = toolRuleViolations({ summary: noSkill, files: [f], uiPaths: ui });
    assert.equal(v.length, 1, f);
    assert.match(v[0], /impeccable/);
  }
  // 훅과 화면 파일이 섞이면 화면 파일만 적힘
  const v = toolRuleViolations({ summary: noSkill, files: ["components/use-a.ts", "components/Card.tsx"], uiPaths: ui });
  assert.match(v[0], /Card\.tsx/);
  assert.doesNotMatch(v[0], /use-a\.ts/);
});

test("2.161.0 [빈 값]·[겹침] designFiles: uiPaths 없음·빈 값·이상한 값, 화면 확인 경고는 훅도 그대로 셈", async () => {
  const { designFiles } = await import("./tool-rules.mjs");
  assert.deepEqual(designFiles(["components/use-a.ts"], undefined), []);
  assert.deepEqual(designFiles(["components/A.tsx"], []), []);
  assert.deepEqual(designFiles(["components/A.tsx"], ["", null, 3, "components/**"]), ["components/A.tsx"]);
  assert.deepEqual(designFiles([null, "", "components/A.tsx"], ["components/**"]), ["components/A.tsx"]);
  assert.deepEqual(designFiles(null, ["components/**"]), []);
  const blind = summarizeTools(rec(use("Bash", { command: "npm test" }), use("Edit", { file_path: "components/use-a.ts" })));
  assert.equal(screenWarnings({ summary: blind, files: ["components/use-a.ts"], uiPaths: ["components/**"], playwright: true }).length, 1, "훅도 보이는 값을 바꿀 수 있어 경고는 그대로");
});
