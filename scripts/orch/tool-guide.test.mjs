import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frontMatter, readInstalledTools, pathsHitGlobs, requiredSkills, toolGuide, skillPathsOf, hasPlaywright, pkgHasPlaywright, screenStep, screenLookLine } from "./tool-guide.mjs";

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
  assert.match(src, /toolGuide\(\{ tools: readInstalledTools\("\."\), impact, step, mode, ciFailed, playwright \}\)/);
  // 2.85.0: 화면 스텝이면 브라우저 설치 신호(screen)를 내보내고, 워크플로가 그 신호로 Playwright 브라우저를 깐다
  assert.match(src, /setOutput\("screen", playwright && screenStep\(\{ impact, step \}\) !== null/);
  const wf = fs.readFileSync(path.join(HUB, ".github/workflows/engine-claude-work.yml"), "utf8");
  assert.match(wf, /steps\.prep\.outputs\.screen == 'true'[\s\S]*npx playwright install --with-deps chromium/);
  // 프롬프트 파일·출력은 가이드를 붙인 뒤에 쓴다
  const at = (re) => src.search(re);
  assert.ok(at(/if \(mode === "implement"\) prompt = withToolGuide/) < at(/fs\.writeFileSync\(path\.join\(env\.RUNNER_TEMP \?\? "\.", "work-prompt\.md"\), prompt\)/));
});

test("2.85.0 화면 직접 확인 지시: 화면 스텝 + Playwright 있을 때만, 스킬이 하나도 없어도 붙는다", () => {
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

test("2.85.0 Playwright 있는지: dependencies·devDependencies의 playwright·@playwright/test, 허브 자신도 있음", () => {
  assert.equal(pkgHasPlaywright(JSON.stringify({ devDependencies: { "@playwright/test": "^1" } })), true);
  assert.equal(pkgHasPlaywright(JSON.stringify({ dependencies: { playwright: "^1" } })), true);
  assert.equal(pkgHasPlaywright(JSON.stringify({ dependencies: { next: "15" } })), false);
  assert.equal(pkgHasPlaywright("not json"), false);
  assert.equal(hasPlaywright(HUB), true);
  assert.equal(hasPlaywright(fs.mkdtempSync(path.join(os.tmpdir(), "pw-"))), false);
});
