import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { missingCommonTools, readSecretFlags, readRules, mergeClassic, setupProblems, registryEntry, ensureEngineLabels, ENGINE_LABELS } from "./setup-check.mjs";

test("readSecretFlags: yes/no only; an old caller (empty) is unknown, never 'missing'", () => {
  assert.equal(readSecretFlags({}), null);
  assert.equal(readSecretFlags({ ORCH_HAS_CLAUDE_TOKEN: "", ORCH_HAS_CODEX_KEY: "" }), null);
  assert.deepEqual(readSecretFlags({ ORCH_HAS_CLAUDE_TOKEN: "yes", ORCH_HAS_CODEX_KEY: "no" }), { claude: true, codexKey: false });
});

test("readRules reads deletion, force push and every required check from the branch rules API", () => {
  assert.deepEqual(readRules([]), { deletion: false, forcePush: false, checks: [] });
  assert.deepEqual(readRules(null), { deletion: false, forcePush: false, checks: [] });
  const r = readRules([{ type: "deletion" }, { type: "non_fast_forward" },
    { type: "required_status_checks", parameters: { required_status_checks: [{ context: "test" }] } },
    { type: "required_status_checks", parameters: { required_status_checks: [{ context: "pii" }] } }]);
  assert.deepEqual(r, { deletion: true, forcePush: true, checks: ["test", "pii"] });
});

test("mergeClassic: old-style branch protection counts (blocks delete/force push by default, its checks join the ruleset's); unreadable checks -> unknown", () => {
  const none = readRules([]);
  assert.equal(mergeClassic(none, { protected: false }), none, "not protected the old way -> rulesets only");
  // 실제 응답(2026-12-11, 네 저장소 모두): ruleset만 있어도 protected:true, protection.enabled:false — 예전 방식으로 치면 빈 규칙이 가려진다.
  const real = { protected: true, protection: { enabled: false, required_status_checks: { checks: [], contexts: [], enforcement_level: "off" } } };
  assert.equal(mergeClassic(none, real), none, "rulesets-only protection is not old-style protection");
  assert.deepEqual(setupProblems({ repo: "o/r", entry: { requiredChecks: ["test"] }, rules: mergeClassic(none, real) }).length, 1, "so an empty ruleset is still told");
  assert.equal(mergeClassic(none, { protected: true }), null, "protected, details hidden, no ruleset -> unknown");
  const some = { deletion: true, forcePush: true, checks: ["test"] };
  assert.equal(mergeClassic(some, { protected: true }), some, "details hidden but rulesets found -> rulesets");
  assert.deepEqual(mergeClassic(none, { protected: true, protection: { enabled: true, required_status_checks: { contexts: ["test", "pii"] } } }),
    { deletion: true, forcePush: true, checks: ["test", "pii"] });
  assert.deepEqual(mergeClassic({ deletion: true, forcePush: false, checks: ["db"] }, { protected: true, protection: { enabled: true, required_status_checks: { contexts: ["test"] } } }).checks, ["db", "test"]);
  assert.equal(mergeClassic(none, { protected: true, protection: { enabled: true } }), null, "protected but checks unreadable -> unknown, not 'missing'");
  const r = mergeClassic(none, { protected: true, protection: { enabled: true, required_status_checks: { contexts: ["test", "pii"] } } });
  assert.deepEqual(setupProblems({ repo: "o/r", entry: { requiredChecks: ["test", "pii"] }, rules: r }), [], "properly protected the old way -> no false alarm");
});

test("setupProblems: each gap is one line with what breaks and a link; unknowns say nothing", () => {
  const repo = "o/r";
  const good = { deletion: true, forcePush: true, checks: ["test", "pii", "db"] };
  assert.deepEqual(setupProblems({ repo, secrets: { claude: true, codexKey: true }, entry: { requiredChecks: ["test", "pii"] }, rules: good }), []);
  assert.deepEqual(setupProblems({ repo }), [], "nothing known -> nothing told");
  const claude = setupProblems({ repo, secrets: { claude: false, codexKey: true } });
  assert.equal(claude.length, 1);
  assert.match(claude[0], /CLAUDE_CODE_OAUTH_TOKEN.*AI 구현·검수가 실패.*https:\/\/github\.com\/o\/r\/settings\/secrets\/actions\/new/);
  const codex = setupProblems({ repo, secrets: { claude: true, codexKey: false } });
  assert.match(codex[0], /CODEX_AUTH_KEY.*Opus가 검수.*actions\/workflows\/codex-login\.yml/);
  assert.deepEqual(setupProblems({ repo, codex: false, secrets: { claude: true, codexKey: false } }), [], "Codex OFF -> its key is not needed");
  const rules = setupProblems({ repo, entry: { requiredChecks: ["test", "pii", "screens"] }, rules: { deletion: false, forcePush: true, checks: ["test"] } });
  assert.equal(rules.length, 1, "all rule gaps in one line");
  assert.match(rules[0], /main 삭제 막기/);
  assert.doesNotMatch(rules[0], /강제 푸시/);
  assert.match(rules[0], /`pii`·`screens`/);
  assert.match(rules[0], /https:\/\/github\.com\/o\/r\/settings\/rules/);
  assert.deepEqual(setupProblems({ repo, entry: null, rules: { deletion: false, forcePush: false, checks: [] } }), [], "not in the hub list (sandbox) -> rules not checked");
  assert.deepEqual(setupProblems({ repo, entry: { requiredChecks: ["test"] }, rules: null }), [], "rules unread -> not told");
});

test("registryEntry: case-insensitive; excluded repos (sandbox) are not entries", () => {
  const reg = { projects: [{ repo: "jonghee1998/Quant-Auto-Trade", requiredChecks: ["test"] }], excluded: [{ repo: "jonghee1998/orch-sandbox" }] };
  assert.equal(registryEntry(reg, "JongHee1998/quant-auto-trade").requiredChecks[0], "test");
  assert.equal(registryEntry(reg, "jonghee1998/orch-sandbox"), null);
  assert.equal(registryEntry(null, "a/b"), null);
});

test("the real hub list: every project has requiredChecks to compare against", () => {
  const reg = JSON.parse(fs.readFileSync(new URL("../../docs/projects.json", import.meta.url), "utf8"));
  for (const p of reg.projects) assert.ok(Array.isArray(p.requiredChecks) && p.requiredChecks.length, `${p.repo}: requiredChecks`);
});

test("ensureEngineLabels makes only the missing ones and skips when the list can't be read", async () => {
  const posted = [];
  const gh = { get: async () => [{ name: "orch:go" }, { name: "orch:run" }], post: async (_p, b) => { posted.push(b.name); } };
  const made = await ensureEngineLabels({ gh, log: () => {} });
  assert.deepEqual(made.sort(), Object.keys(ENGINE_LABELS).filter((n) => !["orch:go", "orch:run"].includes(n)).sort());
  assert.deepEqual(posted.sort(), made.sort());
  const none = await ensureEngineLabels({ gh: { get: async () => { throw new Error("x"); }, post: async () => assert.fail("no writes") }, log: () => {} });
  assert.deepEqual(none, []);
});

test("engine-orchestrator passes only yes/no for secrets, never the values, and only when the caller opts in", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-orchestrator.yml", import.meta.url), "utf8");
  for (const s of ["CLAUDE_CODE_OAUTH_TOKEN", "CODEX_AUTH_KEY"]) {
    for (const m of y.matchAll(new RegExp(`\\$\\{\\{[^}]*secrets\\.${s}[^}]*\\}\\}`, "g"))) {
      assert.match(m[0], /inputs\.check_secrets && \(secrets\.\w+ != '' && 'yes' \|\| 'no'\) \|\| ''/, `${s}: only a yes/no flag — ${m[0]}`);
    }
  }
  const caller = fs.readFileSync(new URL("../../.github/workflows/orchestrator.yml", import.meta.url), "utf8");
  assert.match(caller, /check_secrets: true/);
  assert.match(caller, /CLAUDE_CODE_OAUTH_TOKEN: \$\{\{ secrets\.CLAUDE_CODE_OAUTH_TOKEN \}\}/);
});

test("2.24.0: missing common tools are one line (PM fixes, no user step); listed from two directory reads", async () => {
  const reg = { engine: { commonTools: [".claude/skills/verification-loop", ".claude/skills/tdd-workflow", ".claude/agents/build-error-resolver.md"], designSkill: ".claude/skills/impeccable" } };
  const dirs = { ".claude/skills": [{ name: "impeccable" }, { name: "verification-loop" }], ".claude/agents": null };
  const calls = [];
  const gh = { get: async (p, o) => { calls.push([p, o]); return dirs[p.replace("/contents/", "")]; } };
  assert.deepEqual(await missingCommonTools({ gh, registry: reg, entry: { ui: true } }), [".claude/skills/tdd-workflow", ".claude/agents/build-error-resolver.md"]);
  assert.ok(calls.every(([, o]) => o?.allow404), "a missing folder is 'none installed', not an error");
  dirs[".claude/skills"] = [{ name: "verification-loop" }, { name: "tdd-workflow" }];
  dirs[".claude/agents"] = [{ name: "build-error-resolver.md" }];
  assert.deepEqual(await missingCommonTools({ gh, registry: reg, entry: { ui: true } }), [".claude/skills/impeccable"], "UI project also needs the design skill");
  assert.deepEqual(await missingCommonTools({ gh, registry: reg, entry: { ui: false } }), []);
  dirs[".claude/skills"] = { message: "not a list" };
  assert.equal(await missingCommonTools({ gh, registry: reg, entry: {} }), null, "unreadable -> unknown");
  const line = setupProblems({ repo: "o/r", missingTools: [".claude/skills/tdd-workflow"] });
  assert.equal(line.length, 1);
  assert.match(line[0], /공통 도구 `\.claude\/skills\/tdd-workflow`.*sync-engine.*사용자 할 일 없음/);
});

test("the real hub list names the common tools and the hub has every one of them", async () => {
  const fs = await import("node:fs");
  const reg = JSON.parse(fs.readFileSync(new URL("../../docs/projects.json", import.meta.url), "utf8"));
  assert.ok(reg.engine.commonTools.length >= 4);
  for (const t of reg.engine.commonTools) assert.ok(fs.existsSync(new URL(`../../${t}`, import.meta.url)), t);
});

// 2.85.0 사용자 결정 3: 퀀트·ai-teaching·개인 대시보드가 '합친 뒤 작업 갈래 자동 삭제'를 꺼 둬 작업 갈래가 쌓였다.
test("2.85.0: 'automatically delete head branches' off is one line with the settings link; unknown (no field) says nothing", async () => {
  const entry = { requiredChecks: [] };
  const off = setupProblems({ repo: "o/r", entry, deleteBranch: false });
  assert.equal(off.length, 1);
  assert.match(off[0], /작업 갈래 자동 삭제.*https:\/\/github\.com\/o\/r\/settings/);
  assert.deepEqual(setupProblems({ repo: "o/r", entry, deleteBranch: true }), []);
  assert.deepEqual(setupProblems({ repo: "o/r", entry, deleteBranch: null }), [], "권한이 없어 값을 못 읽으면 알리지 않음");
  assert.deepEqual(setupProblems({ repo: "o/r", entry: null, deleteBranch: false }), [], "등록 안 된 저장소는 보지 않음");
  const src = fs.readFileSync(new URL("./setup-check.mjs", import.meta.url), "utf8");
  assert.match(src, /\?\.delete_branch_on_merge; deleteBranch = typeof v === "boolean" \? v : null/, "순찰이 저장소 정보에서 읽음");
  assert.match(src, /setupProblems\(\{[^}]*deleteBranch \}\)/);
});
