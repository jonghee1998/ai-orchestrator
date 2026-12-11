import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frontMatter, readInstalledTools, pathsHitGlobs, requiredSkills, toolGuide, skillPathsOf } from "./tool-guide.mjs";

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
  assert.match(src, /toolGuide\(\{ tools: readInstalledTools\("\."\), impact: readImpactMap\("\."\)/);
  // 프롬프트 파일·출력은 가이드를 붙인 뒤에 쓴다
  const at = (re) => src.search(re);
  assert.ok(at(/if \(mode === "implement"\) prompt = withToolGuide/) < at(/fs\.writeFileSync\(path\.join\(env\.RUNNER_TEMP \?\? "\.", "work-prompt\.md"\), prompt\)/));
});
