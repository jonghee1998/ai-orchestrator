import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as C from "./core.mjs";
import { fileURLToPath } from "node:url";
import { frontMatter, readInstalledTools, pathsHitGlobs, requiredSkills, toolGuide, skillPathsOf, hasPlaywright, pkgHasPlaywright, screenStep, screenLookLine, SCREENS_IN_CI, hasScreensScript } from "./tool-guide.mjs";

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sk = (...names) => names.map((name) => ({ name, description: `${name} 설명` }));
const ALL = { skills: sk("impeccable", "tdd-workflow", "verification-loop"), agents: sk("build-error-resolver", "react-build-resolver") };
const IMPACT = { uiPaths: ["app/**/*.tsx", "components/**"], skillPaths: { "quant-research": ["quant/**"], "backtest-expert": ["quant/lab/**"] } };

test("frontMatter reads name and description (quoted or not); no front matter -> null", () => {
  assert.deepEqual(frontMatter('---\nname: x\ndescription: "Use it"\nother: 1\n---\nbody'), { name: "x", description: "Use it" });
  assert.equal(frontMatter("# no front matter"), null);
});

test("readInstalledTools reads the hub's real .claude (every common tool is listed with its description)", () => {
  const t = readInstalledTools(HUB);
  assert.deepEqual(t.skills.map((s) => s.name), ["impeccable", "tdd-workflow", "verification-loop"]);
  assert.deepEqual(t.agents.map((a) => a.name), ["build-error-resolver", "react-build-resolver"]);
  assert.ok(t.skills.every((s) => s.description.length > 10) && t.agents.every((a) => a.description.length > 10));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "tg-"));
  assert.deepEqual(readInstalledTools(empty), { skills: [], agents: [] });
});

test("pathsHitGlobs compares folder prefixes with the glob's fixed prefix", () => {
  assert.equal(pathsHitGlobs(["app/"], ["app/**/*.tsx"]), true);
  assert.equal(pathsHitGlobs(["app/dashboard"], ["app/**/*.tsx"]), true);
  assert.equal(pathsHitGlobs(["quant/lab/"], ["quant/**"]), true);
  assert.equal(pathsHitGlobs(["quant"], ["quant/lab/**"]), true);
  assert.equal(pathsHitGlobs(["lib/db/"], ["app/**/*.tsx", "components/**"]), false);
  assert.equal(pathsHitGlobs(["application/"], ["app/**"]), false);
  assert.equal(pathsHitGlobs(["README.md"], ["*.md"]), true);
});

test("requiredSkills: step.paths decides for sure; without paths it is conditional; uninstalled skills are skipped", () => {
  const screen = requiredSkills({ tools: ALL, impact: IMPACT, step: { paths: ["app/home/"] } });
  assert.deepEqual(screen.map((r) => [r.skill, r.sure]), [["impeccable", true]]);
  assert.deepEqual(requiredSkills({ tools: ALL, impact: IMPACT, step: { paths: ["lib/"] } }), []);
  const cond = requiredSkills({ tools: ALL, impact: IMPACT, step: {} });
  assert.deepEqual(cond.map((r) => [r.skill, r.sure]), [["impeccable", false]]);
  const quant = { ...ALL, skills: [...ALL.skills, ...sk("quant-research", "backtest-expert")] };
  assert.deepEqual(requiredSkills({ tools: quant, impact: IMPACT, step: { paths: ["quant/lab/x/"] } }).map((r) => r.skill), ["quant-research", "backtest-expert"]);
  assert.deepEqual(skillPathsOf({ skillPaths: { ok: ["a/**"], "bad name!": ["b/**"], empty: [] } }), { ok: ["a/**"] });
});

test("toolGuide: a screen step gets 'impeccable first' as required; verification and TDD always named", () => {
  const g = toolGuide({ tools: ALL, impact: IMPACT, step: { paths: ["components/"] } });
  assert.match(g, /## 이 스텝에서 쓸 도구/);
  assert.match(g, /\*\*필수 — 화면 스텝\*\*.*`impeccable` 실행/);
  assert.match(g, /tdd-workflow/);
  assert.match(g, /끝내기 전에 Skill 도구로 `verification-loop`/);
  assert.match(g, /`build-error-resolver`: /);
  assert.match(g, /30일/);
  const other = toolGuide({ tools: ALL, impact: IMPACT, step: { paths: ["lib/"] } });
  assert.doesNotMatch(other, /필수 — 화면/);
  assert.match(toolGuide({ tools: ALL, impact: IMPACT, step: {} }), /조건부 필수 — 화면 파일/);
  assert.equal(toolGuide({ tools: { skills: [], agents: [] }, impact: IMPACT, step: {} }), "");
});

test("toolGuide fix round: CI failed -> build-error-resolver first (react one for React builds); no TDD line", () => {
  const g = toolGuide({ tools: ALL, impact: IMPACT, step: {}, mode: "fix", ciFailed: [{ name: "test", url: "u" }] });
  assert.match(g, /\*\*먼저 — CI 실패\(test\)\*\*.*`build-error-resolver`.*react-build-resolver/);
  assert.doesNotMatch(g, /tdd-workflow/);
  assert.doesNotMatch(toolGuide({ tools: ALL, impact: IMPACT, step: {}, mode: "fix", ciFailed: [] }), /CI 실패/);
});

test("project-only skills are listed by their own description (any repo, same rule)", () => {
  const tools = { skills: [{ name: "residual-edge-analyzer", description: "Separate a strategy return series" }], agents: [] };
  const g = toolGuide({ tools, impact: {}, step: {} });
  assert.match(g, /`residual-edge-analyzer`: Separate a strategy return series/);
});

test("main.mjs prepare adds the guide to both implement and fix prompts, from the work checkout (cwd)", () => {
  const src = fs.readFileSync(path.join(HUB, "scripts/orch/main.mjs"), "utf8");
  assert.match(src, /prompt = withToolGuide\(prompt, run\.plan, step, "fix", ci\.failed\)/);
  assert.match(src, /if \(mode === "implement"\) prompt = withToolGuide\(prompt, run\.plan, step, "implement", \[\]\)/);
  assert.match(src, /const impact = readImpactMap\("\."\);/);
  assert.match(src, /toolGuide\(\{ tools: readInstalledTools\("\."\), impact, step, mode, ciFailed, playwright, screens: hasScreensScript\("\."\) \}\)/);
  // 2.87.0: 화면 스텝이면 브라우저 설치 신호(screen)를 내보내고, 워크플로가 그 신호로 Playwright 브라우저를 깐다
  assert.match(src, /setOutput\("screen", playwright && screenStep\(\{ impact, step \}\) !== null/);
  const wf = fs.readFileSync(path.join(HUB, ".github/workflows/engine-claude-work.yml"), "utf8");
  assert.match(wf, /steps\.prep\.outputs\.screen == 'true'[\s\S]*pw-install\.sh" chromium/);
  // 프롬프트 파일·출력은 가이드를 붙인 뒤에 쓴다
  const at = (re) => src.search(re);
  assert.ok(at(/if \(mode === "implement"\) prompt = withToolGuide/) < at(/fs\.writeFileSync\(path\.join\(env\.RUNNER_TEMP \?\? "\.", "work-prompt\.md"\), prompt\)/));
});

test("2.87.0 화면 직접 확인 지시: 화면 스텝 + Playwright 있을 때만, 스킬이 하나도 없어도 붙는다", () => {
  const ui = { paths: ["app/data"] }, lib = { paths: ["lib/"] }, unknown = { paths: [] };
  assert.equal(screenStep({ impact: IMPACT, step: ui }), true);
  assert.equal(screenStep({ impact: IMPACT, step: unknown }), false);
  assert.equal(screenStep({ impact: IMPACT, step: lib }), null);
  assert.equal(screenStep({ impact: {}, step: ui }), null);
  assert.match(screenLookLine({ impact: IMPACT, step: ui, playwright: true }), /^- \*\*필수 — 화면 직접 확인\*\*.*390px.*Read.*\.orch\/screens\/.*SUMMARY/);
  assert.match(screenLookLine({ impact: IMPACT, step: unknown, playwright: true }), /조건부 필수 — 화면 직접 확인/);
  assert.equal(screenLookLine({ impact: IMPACT, step: lib, playwright: true }), "");
  assert.equal(screenLookLine({ impact: IMPACT, step: ui, playwright: false }), "");
  const bare = toolGuide({ tools: { skills: [], agents: [] }, impact: IMPACT, step: ui, playwright: true });
  assert.match(bare, /^## 이 스텝에서 쓸 도구[\s\S]*화면 직접 확인/);
  assert.equal(toolGuide({ tools: { skills: [], agents: [] }, impact: IMPACT, step: ui, playwright: false }), "");
  assert.match(toolGuide({ tools: ALL, impact: IMPACT, step: ui, playwright: true }), /화면 직접 확인/);
  assert.match(toolGuide({ tools: ALL, impact: IMPACT, step: ui, mode: "fix", playwright: true }), /화면 직접 확인/);
  assert.doesNotMatch(toolGuide({ tools: ALL, impact: IMPACT, step: ui }), /화면 직접 확인/);
});

// 2.268.0 재발 방지: ai-teaching #353은 35분 중 11.9분이 만들기와 고치기가 저마다 돌린 전체 화면 검사였다(CI도 같은 검사를 돌림). 고치기는 설명서 한 줄만 바꿨다.
test("2.268.0 [시간·경로] 전체 화면 검사는 CI에 맡기고, 고치기는 이번에 화면을 바꿀 때만 화면을 연다", () => {
  const FAILED = [{ name: "screens", url: "u" }, { name: "test", url: "u" }], ui = { paths: ["app/data"] }, at = (o) => toolGuide({ tools: ALL, impact: IMPACT, step: ui, playwright: true, screens: true, ...o });
  for (const [mode, text] of [["implement", at({ mode: "implement" })], ["fix", at({ mode: "fix" })], ["CI 고치기", at({ mode: "fix", ciFailed: FAILED })]]) {
    assert.equal(/\*\*먼저 — CI 실패\(screens·test\)\*\*/.test(text), mode === "CI 고치기", mode); assert.ok(text.includes(SCREENS_IN_CI), mode); assert.match(text, /390px/, `${mode}: 바뀐 화면은 여전히 직접 봄`);
    assert.doesNotMatch(text.replace(SCREENS_IN_CI, ""), /npm run screens|한 번 돌린다/, `${mode}: 다른 자리에서 전체 검사를 시키지 않음`);
  }
  // 합친 지시 전체에서: 앞쪽 지시(CI 실패 고치기)에 전체 검사를 시키는 말이 남지 않는다
  const step = (o) => ({ id: 1, title: "t", task: "k", done_when: ["ok"], stop_if: [], ...o }), plan = { goal: "g", context: "", steps: [step()] }, fix = (failed) => C.fixPrompt(plan, 1, { round: 1, maxRetries: 3, findings: [], reviewBodies: [], ciFailed: failed });
  for (const [name, p] of [["만들기", C.implementPrompt(plan, 1, {})], ["스텝 CI 고치기", fix(FAILED)], ["스텝 CI 고치기(테스트를 CI가 나눠 돌림)", C.testsRule(fix(FAILED), { fullInCi: true })], ["최종 CI 고치기", C.finalCiFixPrompt(plan, FAILED)], ["최종 CI 고치기(목록 없음)", C.finalCiFixPrompt(plan, [])]]) {
    if (name !== "만들기") assert.ok(p.includes(C.NOT_ALL_SCREENS), name);
    assert.doesNotMatch(p.replaceAll(C.NOT_ALL_SCREENS, ""), /npm run screens|검사를 모두 돌려|같은 명령을 모두/, name);
  }
  assert.match(SCREENS_IN_CI, /직접 돌리지 않는다[\s\S]*CI가 같은 커밋에서 한 번[\s\S]*좁혀 돌린다/);
  assert.match(SCREENS_IN_CI, /screens:ok[^.]*직접 돌린다/, "CI가 돌리지 않는 검사를 'CI 결과로 확인'이라고 적게 하지 않음");
  assert.ok(!at({ mode: "implement", screens: false }).includes(SCREENS_IN_CI), "화면 검사가 없는 저장소에 CI가 돌린다고 말하지 않음");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-screens-"));
  for (const [pkg, want] of [[null, false], ["{", false], ["null", false], ["{}", false], ['{"scripts":{"screens:ok":"x"}}', false], ['{"scripts":{"screens":" "}}', false], ['{"scripts":{"screens":3}}', false], ['{"scripts":{"screens":"x"}}', true]]) { if (pkg !== null) fs.writeFileSync(path.join(dir, "package.json"), pkg); assert.equal(hasScreensScript(dir), want, String(pkg)); }
  assert.match(at({ mode: "fix" }), /`git log origin\/main\.\.HEAD --format=%B`\)에 '화면 확인 경고'가 있고 그 뒤 커밋이 그 화면을 열어 봤다고 적지 않았으면[^.]*이번에 연다/, "앞 회차가 안 본 화면은 고치기가 본다");
  assert.match(at({ mode: "implement" }), /\*\*필수 — 화면 직접 확인\*\*/);
  assert.match(at({ mode: "fix" }), /조건부 필수 — 화면 직접 확인\*\*: 이번 고치기에서[\s\S]*문서·주석·테스트만 고치면 화면을 열지 않는다/); assert.doesNotMatch(at({ mode: "fix" }), /\*\*필수 — 화면 직접 확인/);
});

test("2.87.0 Playwright 있는지: dependencies·devDependencies의 playwright·@playwright/test, 허브 자신도 있음", () => {
  assert.equal(pkgHasPlaywright(JSON.stringify({ devDependencies: { "@playwright/test": "^1" } })), true);
  assert.equal(pkgHasPlaywright(JSON.stringify({ dependencies: { playwright: "^1" } })), true);
  assert.equal(pkgHasPlaywright(JSON.stringify({ dependencies: { next: "15" } })), false);
  assert.equal(pkgHasPlaywright("not json"), false);
  assert.equal(hasPlaywright(HUB), true);
  assert.equal(hasPlaywright(fs.mkdtempSync(path.join(os.tmpdir(), "pw-"))), false);
});

// 2.161.1: 디자인 스킬 지시도 검사(tool-rules designFiles)와 같은 답 — React 훅 파일만 바꾸는 스텝엔 impeccable을 요구하지 않음.
test("2.161.1 [겹침] requiredSkills: 훅 파일만 바꾸는 스텝은 impeccable 필수 아님, 훅+화면 파일이면 필수, 경로 모르면 조건부", async () => {
  const G = await import("./tool-guide.mjs");
  const R = await import("./tool-rules.mjs");
  assert.equal(R.designFiles, G.designFiles, "판정 함수 한 곳");
  assert.equal(R.HOOK_FILE, G.HOOK_FILE);
  const tools = { skills: [{ name: "impeccable" }] };
  const impact = { uiPaths: ["components/**"] };
  const sure = (paths) => G.requiredSkills({ tools, impact, step: { paths } }).filter((r) => r.skill === "impeccable").map((r) => r.sure);
  assert.deepEqual(sure(["components/dashboard/use-dashboard-data.ts"]), []);
  assert.deepEqual(sure(["./components/live/useAuthedJson.ts"]), []);
  assert.deepEqual(sure(["components/use-a.ts", "components/B.tsx"]), [true]);
  assert.deepEqual(sure(["components/AdminView.ts"]), [true], "화면을 그리는 .ts는 그대로");
  assert.deepEqual(sure([]), [false], "경로 모르면 조건부");
  assert.deepEqual(sure(["lib/x.ts"]), []);
  // 검사와 지시가 같은 답
  for (const p of ["components/use-a.ts", "components/B.tsx", "components/useful.ts"]) {
    assert.equal(sure([p]).length === 1, G.designFiles([p], impact.uiPaths).length === 1, p);
  }
  // impeccable이 설치 안 됐거나 uiPaths가 없으면 없음
  assert.deepEqual(G.requiredSkills({ tools: { skills: [] }, impact, step: { paths: ["components/B.tsx"] } }), []);
  assert.deepEqual(G.requiredSkills({ tools, impact: {}, step: { paths: ["components/B.tsx"] } }), []);
});
