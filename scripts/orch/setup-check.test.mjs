import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { missingCommonTools, readSecretFlags, readRules, mergeClassic, setupProblems, registryEntry, ensureEngineLabels, ENGINE_LABELS, ciJobsOf, gateNames, unlistedChecks, checkSetup, SETUP_MARK, DELETE_BRANCH_TEXT } from "./setup-check.mjs";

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

// 2.84.0 재발 방지: 12-12 ai-teaching — CI에 screens·db 잡이 있었지만 허브 목록 requiredChecks가 test·pii뿐이라
// main 규칙에서 둘이 빠진 것을 설정 점검이 못 잡았다. 목록이 실제보다 낡으면 알린다.
test("ciJobsOf reads job names under jobs: only", () => {
  const ci = "name: ci\non:\n  pull_request:\n  push:\njobs:\n  test:\n    runs-on: x\n  screens:\n    steps:\n      - run: a\n  db:\n";
  assert.deepEqual(ciJobsOf(ci), ["test", "screens", "db"], "trigger keys (pull_request/push) are not jobs");
  assert.deepEqual(ciJobsOf(""), []);
  assert.deepEqual(ciJobsOf(null), []);
  assert.deepEqual(ciJobsOf("name: ci\non:\n  push:\n"), [], "no jobs: block");
});

test("unlistedChecks: the ai-teaching case is caught; other jobs and unknowns stay quiet", () => {
  const reg = { projects: [{ repo: "a/q", requiredChecks: ["test", "pii", "screens", "db"] }, { repo: "a/t", requiredChecks: ["test", "pii"] }] };
  const gates = gateNames(reg);
  assert.deepEqual(gates.sort(), ["db", "pii", "screens", "test"]);
  const entry = reg.projects[1];
  assert.deepEqual(unlistedChecks({ entry, jobs: ["test", "pii", "screens", "db"], gates }), ["db", "screens"], "the real 12-12 gap");
  assert.deepEqual(unlistedChecks({ entry, jobs: ["test", "pii", "lint"], gates }), [], "a job no project gates on is not a check to list");
  assert.deepEqual(unlistedChecks({ entry, jobs: null, rules: { checks: ["test", "pii", "e2e"] }, gates }), ["e2e"], "main rules already require it -> the list is behind");
  assert.deepEqual(unlistedChecks({ entry: reg.projects[0], jobs: ["test", "pii", "screens", "db"], rules: { checks: ["test", "pii", "screens", "db"] }, gates }), [], "matching -> quiet");
  assert.deepEqual(unlistedChecks({ entry: null, jobs: ["screens"], gates }), [], "not in the hub list -> not checked");
});

test("setupProblems: unlisted checks are one line that names them and where the PM fixes it", () => {
  const p = setupProblems({ repo: "o/r", unlisted: ["db", "screens"] });
  assert.equal(p.length, 1);
  assert.match(p[0], /`db`·`screens`/);
  assert.match(p[0], /docs\/projects\.json requiredChecks/);
  assert.match(p[0], /사용자 할 일 없음/);
  assert.match(p[0], /https:\/\/github\.com\/jonghee1998\/ai-orchestrator\/blob\/main\/docs\/projects\.json/);
  assert.deepEqual(setupProblems({ repo: "o/r", unlisted: [] }), []);
});

function fakeGh({ registry, ci, rules, ciFails = false, repoInfo, openIssues = [] }) {
  const posted = [], patched = [];
  const enc = (s) => ({ content: Buffer.from(s).toString("base64") });
  return {
    posted, patched,
    get: async (p) => {
      if (p.includes("docs/projects.json")) return enc(JSON.stringify(registry));
      if (p === "/rules/branches/main") return rules;
      if (p === "/branches/main") return { protected: true, protection: { enabled: false } };
      if (p.startsWith("/contents/.github/workflows/ci.yml")) { if (ciFails) throw new Error("boom"); return ci == null ? null : enc(ci); }
      if (p.startsWith("/contents/")) return [];
      if (p.startsWith("/labels")) return Object.keys(ENGINE_LABELS).map((name) => ({ name }));
      if (p.startsWith("/issues")) return openIssues;
      if (repoInfo !== undefined && p.startsWith("/repos/")) { if (repoInfo instanceof Error) throw repoInfo; return repoInfo; }
      throw new Error(`unexpected ${p}`);
    },
    post: async (p, b) => { posted.push({ p, b }); return {}; },
    patch: async (p, b) => { patched.push({ p, b }); return {}; },
  };
}

test("2.223.0 [없음][빈 값] checkSetup: 등록 안 한 저장소는 '문제 0개'가 아니라 등록부에 없다고 알리고, 일부러 뺀 곳·빈 등록부·등록된 곳은 조용함", async () => {
  const registry = { projects: [{ repo: "o/q", requiredChecks: [] }], excluded: [{ repo: "O/Sandbox" }] };
  const go = async (reg, repo) => (await checkSetup({ gh: fakeGh({ registry: reg, ci: null, rules: [] }), repo, env: {}, log: () => {} })).problems.filter((p) => /등록부/.test(p)).length;
  assert.equal(await go(registry, "o/new"), 1);
  assert.equal(await go(registry, "o/sandbox"), 0, "시험장처럼 일부러 뺀 곳");
  assert.equal(await go(registry, "O/Q"), 0, "대소문자만 다른 등록된 곳");
  assert.equal(await go({ projects: [] }, "o/new"), 0, "등록부가 비어 보이면 판단하지 않음");
});

test("checkSetup opens a setup Issue when CI has a check the hub list lacks, and stays unsure when ci.yml can't be read", async () => {
  const registry = { projects: [{ repo: "o/q", requiredChecks: ["test", "pii", "screens", "db"] }, { repo: "o/t", requiredChecks: ["test", "pii"] }] };
  const rules = [{ type: "deletion" }, { type: "non_fast_forward" }, { type: "required_status_checks", parameters: { required_status_checks: ["test", "pii"].map((context) => ({ context })) } }];
  const ci = "name: ci\njobs:\n  test:\n  pii:\n  screens:\n  db:\n";
  const gh = fakeGh({ registry, ci, rules });
  const r = await checkSetup({ gh, repo: "o/t", env: {}, log: () => {} });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /`db`·`screens`/);
  const issue = gh.posted.find((x) => x.p === "/issues");
  assert.ok(issue && issue.b.body.includes(SETUP_MARK), "an orch:setup Issue was opened");
  const fixed = { projects: [registry.projects[0], { repo: "o/t", requiredChecks: ["test", "pii", "screens", "db"] }] };
  const fixedRules = [{ type: "deletion" }, { type: "non_fast_forward" }, { type: "required_status_checks", parameters: { required_status_checks: ["test", "pii", "screens", "db"].map((context) => ({ context })) } }];
  assert.deepEqual((await checkSetup({ gh: fakeGh({ registry: fixed, ci, rules: fixedRules }), repo: "o/t", env: {}, log: () => {} })).problems, [], "list and rules fixed -> quiet");
  const broken = await checkSetup({ gh: fakeGh({ registry, ci, rules, ciFails: true }), repo: "o/t", env: {}, log: () => {} });
  assert.equal(broken.unsure, true, "ci.yml read failed -> unsure, so an open Issue is not closed");
  assert.deepEqual((await checkSetup({ gh: fakeGh({ registry: fixed, ci: null, rules: fixedRules }), repo: "o/t", env: {}, log: () => {} })).problems, [], "no ci.yml -> no jobs, nothing told");
});

// 2.88.0 사용자 결정 3: 퀀트·ai-teaching·개인 대시보드가 '합친 뒤 작업 갈래 자동 삭제'를 꺼 둬 작업 갈래가 쌓였다.
test("2.88.0: 'automatically delete head branches' off is one line with the settings link; unknown (no field) says nothing", async () => {
  const entry = { requiredChecks: [] };
  const off = setupProblems({ repo: "o/r", entry, deleteBranch: false });
  assert.equal(off.length, 1);
  assert.match(off[0], /작업 갈래 자동 삭제.*https:\/\/github\.com\/o\/r\/settings/);
  assert.deepEqual(setupProblems({ repo: "o/r", entry, deleteBranch: true }), []);
  assert.deepEqual(setupProblems({ repo: "o/r", entry, deleteBranch: null }), [], "권한이 없어 값을 못 읽으면 알리지 않음");
  assert.deepEqual(setupProblems({ repo: "o/r", entry: null, deleteBranch: false }), [], "등록 안 된 저장소는 보지 않음");
  const src = fs.readFileSync(new URL("./setup-check.mjs", import.meta.url), "utf8");
  assert.match(src, /\?\.delete_branch_on_merge; deleteBranch = typeof v === "boolean" \? v : null/, "순찰이 저장소 정보에서 읽음");
  assert.match(src, /setupProblems\(\{[^}]*deleteBranch(, [^}]*)? \}\)/);
});

// 2.88.0 Codex 리뷰: 자동 삭제 값을 잠깐 못 읽었다고 '꺼짐' 경고를 닫으면, 다음 순찰에서 다시 열린다.
test("2.88.0: an open 'auto-delete off' setup Issue stays open while the setting can't be read; closes once it reads true", async () => {
  const registry = { projects: [{ repo: "o/t", requiredChecks: ["test"] }] };
  const rules = [{ type: "deletion" }, { type: "non_fast_forward" }, { type: "required_status_checks", parameters: { required_status_checks: [{ context: "test" }] } }];
  const ci = "name: ci\njobs:\n  test:\n";
  const open = [{ number: 7, body: `${SETUP_MARK}\n- '${DELETE_BRANCH_TEXT}(Automatically delete head branches)'가 꺼져 있습니다.` }];
  for (const repoInfo of [new Error("502"), {}]) {
    const gh = fakeGh({ registry, ci, rules, repoInfo, openIssues: open });
    const r = await checkSetup({ gh, repo: "o/t", env: {}, log: () => {} });
    assert.deepEqual(r.problems, []);
    assert.equal(gh.patched.length, 0, "읽기 실패·값 없음이면 그 경고는 닫지 않음");
  }
  const ok = fakeGh({ registry, ci, rules, repoInfo: { delete_branch_on_merge: true }, openIssues: open });
  await checkSetup({ gh: ok, repo: "o/t", env: {}, log: () => {} });
  assert.deepEqual(ok.patched.map((x) => x.b.state), ["closed"], "켜진 게 확인되면 닫음");
  const other = fakeGh({ registry, ci, rules, repoInfo: new Error("502"), openIssues: [{ number: 8, body: `${SETUP_MARK}\n- 다른 경고` }] });
  await checkSetup({ gh: other, repo: "o/t", env: {}, log: () => {} });
  assert.deepEqual(other.patched.map((x) => x.b.state), ["closed"], "자동 삭제와 상관없는 경고는 그대로 닫힘(권한 없는 저장소가 영영 못 닫는 일 없게)");
});

// 2.104.1: 허브·퀀트·개인 대시보드·ai-teaching CI가 .screens/를 올리면서 include-hidden-files가 없어 스크린샷이 하나도 안 남았다.
test("checkSetup: CI가 숨김 폴더를 include-hidden-files 없이 올리면 알리고, 고치면 조용하다 (2.104.1)", async () => {
  const registry = { projects: [{ repo: "o/t", requiredChecks: ["test", "screens"] }] };
  const rules = [{ type: "deletion" }, { type: "non_fast_forward" }, { type: "required_status_checks", parameters: { required_status_checks: ["test", "screens"].map((context) => ({ context })) } }];
  const up = (extra) => ["name: ci", "jobs:", "  test:", "    runs-on: x", "  screens:", "    steps:", "      - name: Keep screenshots", "        uses: actions/upload-artifact@v4", "        with:", "          name: screens", "          path: .screens/", ...extra, "          retention-days: 14"].join("\n");
  const bad = await checkSetup({ gh: fakeGh({ registry, ci: up([]), rules, repoInfo: { delete_branch_on_merge: true } }), repo: "o/t", env: {}, log: () => {} });
  assert.equal(bad.problems.length, 1);
  assert.match(bad.problems[0], /`\.screens\/`.*include-hidden-files: true.*8번째 줄/);
  const ok = await checkSetup({ gh: fakeGh({ registry, ci: up(["          include-hidden-files: true"]), rules, repoInfo: { delete_branch_on_merge: true } }), repo: "o/t", env: {}, log: () => {} });
  assert.deepEqual(ok.problems, []);
  const src = fs.readFileSync(new URL("./setup-check.mjs", import.meta.url), "utf8");
  assert.match(src, /setupProblems\(\{[^}]*hiddenUploads, safari, aptCache \}\)/, "순찰이 실제로 넘김(2.141.0 safari, 2.179.0 aptCache도)");
});

test("2.183.0 [버그] 엔진 라벨에 화면 확인 라벨(orch:screen-ok·orch:screen-review)이 있어 저장소마다 만들어진다 — 허브·티칭·대시보드에 없어 사용자가 붙일 수 없었음(#803)", async () => {
  const { SCREEN_OK, SCREEN_REVIEW } = await import("./screen-gate.mjs");
  assert.ok(Object.hasOwn(ENGINE_LABELS, SCREEN_OK));
  assert.ok(Object.hasOwn(ENGINE_LABELS, SCREEN_REVIEW));
  for (const c of Object.values(ENGINE_LABELS)) assert.match(c, /^[0-9a-f]{6}$/);
});
