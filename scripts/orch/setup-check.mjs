// 설정 점검 (엔진 2.23.7). 2026-12-11 사용자 결정: 새 프로젝트 설정(Secret·main 보호 규칙)은 지금처럼 사람이 직접 넣는다.
// 대신 빠진 것을 순찰이 찾아 고칠 곳 링크와 함께 알린다 — 빠진 Secret은 AI 단계가 실패로만 드러나고,
// 빠진 필수 검사는 검사가 안 끝난 PR도 반영될 수 있어 아무도 모른 채 남는다(퀀트 main은 test만 필수였음).
//
// 무엇을 보나(모두 읽기만, 라벨만 직접 만듦):
//   1) Secret 있음: 호출 파일이 check_secrets: true 를 넘기면 엔진 워크플로가 값 대신 있음/없음만 env로 준다(값은 절대 안 넘김).
//      예전 호출 파일(넘기지 않음)은 '모름'으로 두고 알리지 않는다.
//   2) main 보호 규칙: 허브 docs/projects.json에 있는 저장소만. 삭제 막기·강제 푸시 막기·requiredChecks가 필수 검사에 다 있는지.
//      ruleset(Settings → Rules)과 예전 방식 브랜치 보호(Settings → Branches)를 둘 다 본다.
//   3) 엔진 라벨: 없으면 만든다(사람에게 묻지 않음).
//   4) 허브 목록이 낡았는지(2.84.0): 이 저장소 CI에 검사 잡(다른 프로젝트가 필수로 쓰는 이름)이 있거나 main 규칙이 요구하는데
//      허브 목록 requiredChecks에 없으면 알린다. 12-12 ai-teaching: CI에 screens·db가 있었지만 목록이 test·pii뿐이라
//      main 규칙에서 둘이 빠진 걸 2)가 못 잡았다.
//   5) (2.88.0) '합친 뒤 작업 갈래 자동 삭제(Automatically delete head branches)'가 켜져 있는지. 2026-12-12 퀀트·ai-teaching·개인 대시보드가 꺼져 있어
//      합친 작업 갈래가 쌓였다(사용자 결정 3). 저장소 정보에 그 값이 없으면(권한 부족) 모름으로 두고 알리지 않는다.
//   6) (2.104.1) CI가 숨김 폴더(.screens/ 등)를 올리는데 include-hidden-files: true가 없는지. 2026-12-18 허브·퀀트·개인 대시보드·ai-teaching
//      화면 테스트가 스크린샷을 찍고도 하나도 안 남기고 있었다(upload-artifact v4가 숨김 파일을 기본으로 뺌).
//   7) (2.223.0) 허브 등록부에 없는 저장소인지. 없으면 2)·4)와 공통 도구 점검을 하나도 못 하므로 그 사실을 알린다. 일부러 뺀 곳(excluded, 예: 시험장)은 조용함.
// 문제가 있으면 orch:setup Issue 하나를 열거나 고치고, 다 고쳐지면 닫는다. 확인을 못 한 항목은 알리지도, 닫지도 않는다.

import { hiddenArtifactUploads } from "./workflow-lint.mjs";
import { HUB_REPO as HUB } from "./test-switches.mjs"; export { HUB };

export const SETUP_LABEL = "orch:setup";
export const SETUP_MARK = "<!-- orch-setup-check -->";

/** 엔진이 쓰는 라벨과 색. ensureLabels(시작)와 이 점검(순찰)이 같은 목록을 쓴다. */
export const ENGINE_LABELS = {
  "orch:go": "0e8a16", "orch:cancel": "b60205", "orch:run": "1d76db",
  "orch:blocked": "d93f0b", "orch:done": "5319e7", "orch:wait": "fbca04", "orch:starting": "bfd4f2",
  // 2.183.0 [버그]: 화면 확인 라벨. 엔진은 orch:screen-review만 붙이고 orch:screen-ok는 사용자만 붙여서, 허브·티칭·대시보드에 라벨이 아예 없었다
  // (사용자가 붙일 수 없음, 허브 #803). screen-gate.mjs SCREEN_OK·SCREEN_REVIEW와 같은 이름 — setup-check.test가 대조.
  "orch:screen-ok": "0e8a16", "orch:screen-review": "c5def5",
  "orch:ask": "d4c5f9",   // 2.250.0: 붙이면 엔진이 그 Issue의 계획을 쓴다(ask.mjs ASK_LABEL)
};

/** env의 "yes"/"no" → true/false, 그 밖(예전 호출 파일이라 비어 있음) → null(모름). */
export function readSecretFlags(env = process.env) {
  const f = (v) => (v === "yes" ? true : v === "no" ? false : null);
  const claude = f(env.ORCH_HAS_CLAUDE_TOKEN), codexKey = f(env.ORCH_HAS_CODEX_KEY);
  return claude == null && codexKey == null ? null : { claude, codexKey };
}

/** GET /rules/branches/main 결과에서 삭제 막기·강제 푸시 막기·필수 검사 이름. */
export function readRules(rules) {
  const list = Array.isArray(rules) ? rules : [];
  const checks = new Set();
  for (const r of list) {
    if (r.type !== "required_status_checks") continue;
    for (const c of r.parameters?.required_status_checks ?? []) checks.add(c.context);
  }
  return {
    deletion: list.some((r) => r.type === "deletion"),
    forcePush: list.some((r) => r.type === "non_fast_forward"),
    checks: [...checks],
  };
}

/**
 * 예전 방식 브랜치 보호(Settings → Branches, GET /branches/main)를 ruleset 읽기(readRules)에 더한다 — Claude 대체 검수 #496.
 * /rules/branches/main은 ruleset만 돌려주므로, 예전 방식으로만 보호한 저장소가 "다 빠졌다"는 거짓 알림을 받지 않게.
 * 예전 방식 보호는 따로 허용하지 않는 한 삭제·강제 푸시를 막는다(GitHub 기본). 필수 검사 이름을 못 읽으면 null(모름).
 * protected는 ruleset만 있어도 true다(실제 네 저장소 모두 protected:true, protection.enabled:false) — 예전 방식인지는 protection.enabled로 본다.
 */
export function mergeClassic(rules, branch) {
  if (!branch?.protected) return rules;
  const p = branch.protection;
  if (p && p.enabled === false) return rules;                       // ruleset만으로 보호됨
  if (!p) return rules.deletion || rules.forcePush || rules.checks.length ? rules : null;   // 보호 내용을 못 봄 — ruleset도 없으면 모름
  const contexts = p.required_status_checks?.contexts;
  if (!Array.isArray(contexts)) return null;
  return { deletion: true, forcePush: true, checks: [...new Set([...rules.checks, ...contexts])] };
}

/** ci.yml 글에서 잡 이름 목록(jobs: 아래 두 칸 들여쓴 키). check-projects E3도 같은 함수를 쓴다. */
export function ciJobsOf(ci) {
  const text = String(ci ?? "");
  const at = text.search(/^jobs:/m);
  if (at < 0) return [];
  return [...text.slice(at).matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1]);
}

/** 검사 잡 이름들: 허브 목록에서 어느 프로젝트든 필수로 쓰는 이름(test·pii·screens·db 등). */
export function gateNames(registry) {
  return [...new Set((registry?.projects ?? []).flatMap((p) => p.requiredChecks ?? []))];
}

/**
 * 허브 목록에 빠진 검사: CI 잡 중 검사 이름인 것 + main 규칙이 이미 요구하는 것 − 목록. jobs·rules가 null(못 읽음)이면 그쪽은 안 본다.
 */
export function unlistedChecks({ entry, jobs = null, rules = null, gates = [] }) {
  if (!entry) return [];
  const listed = new Set(entry.requiredChecks ?? []);
  const seen = new Set([...(jobs ?? []).filter((j) => gates.includes(j)), ...(rules?.checks ?? [])]);
  return [...seen].filter((c) => !listed.has(c)).sort();
}

/** 2.88.0: '자동 삭제 꺼짐' 경고 문구. 열린 [설정] Issue에 이 글자가 있는지로 그 경고가 열려 있는지 본다. */
export const DELETE_BRANCH_TEXT = "합친 뒤 작업 갈래 자동 삭제";

/**
 * 알릴 문제 목록(없으면 []). 사람에게 보일 문장 — 무엇이 빠졌고, 없으면 무슨 일이 생기고, 어디서 고치는지(링크).
 * secrets: readSecretFlags 결과(null = 모름), codex: Codex 스위치, entry: 허브 목록의 이 저장소(null = 목록에 없음),
 * rules: readRules 결과(null = 못 읽음).
 */
/**
 * 2.141.0: 화면 검사가 있는 저장소의 CI가 사파리(WebKit)로 찍고 확인하는가. 빠진 것 목록(없으면 []).
 * 계기(12-19): 사파리 검사가 허브 CI에만 있었다. 새 프로젝트·기존 프로젝트 모두 이 점검이 [설정] Issue로 알린다.
 */
export function safariGaps({ ci, hasScreens }) {
  if (!hasScreens || typeof ci !== "string") return [];
  const out = [];
  if (!/(?:playwright install|pw-install\.sh)[^\n]*\bwebkit\b/.test(ci)) out.push("`npx playwright install --with-deps chromium webkit`(사파리 엔진 설치)");
  if (!/screens-proof\.mjs/.test(ci)) out.push("화면 검사 뒤 `node \"$RUNNER_TEMP/orch/screens-proof.mjs\" .screens`(사파리 사진 확인)");
  if (!/screens-log\.mjs/.test(ci)) out.push(
    "`node \"$RUNNER_TEMP/orch/screens-log.mjs\" out .screens`(사진을 잡 로그에 남겨 PM이 사용자에게 보여 줌)");
  return out;
}

/**
 * 2.179.0: 화면 검사 설치(pw-install.sh)가 시스템 패키지(.deb) 보관을 쓰는가. 안 쓰면 true(알림).
 * 계기(12-23): 우분투 미러가 느리면 webkit용 140MB를 두 번 다 못 받아 화면 검사 실패(퀀트 #671). 엔진 2.178.0이 보관을 넣었고 프로젝트 CI는 이 줄로 맞춘다.
 */
export function aptCacheGap({ ci, hasScreens }) {
  if (!hasScreens || typeof ci !== "string" || !/pw-install\.sh/.test(ci)) return false;
  return !(/PW_APT_CACHE:\s*~\/\.orch-apt/.test(ci) && /path:\s*~\/\.orch-apt/.test(ci));
}

export function setupProblems({ repo, secrets = null, codex = true, entry = null, unlistedRepo = false, rules = null, missingTools = [], unlisted = [], deleteBranch = null, hiddenUploads = [], safari = [], aptCache = false }) {
  const out = [];
  const secretLink = `https://github.com/${repo}/settings/secrets/actions/new`;
  if (secrets?.claude === false) {
    out.push(`Secret \`CLAUDE_CODE_OAUTH_TOKEN\`이 없습니다. 없으면 AI 구현·검수가 실패합니다. 컴퓨터에서 \`claude setup-token\`으로 만든 값을 이름 \`CLAUDE_CODE_OAUTH_TOKEN\`으로 넣어 주세요: ${secretLink}`);
  }
  if (codex && secrets?.codexKey === false) {
    out.push(`Secret \`CODEX_AUTH_KEY\`가 없습니다. 없으면 Codex 대신 Opus가 검수합니다. 20자 이상 아무 문자열을 이름 \`CODEX_AUTH_KEY\`로 넣고(${secretLink}), codex-login을 한 번 실행해 주세요: https://github.com/${repo}/actions/workflows/codex-login.yml`);
  }
  if (unlistedRepo) {
    out.push(`이 저장소가 허브 등록부(docs/projects.json)에 없습니다. 없으면 상황판·지킴이·건강검진에 안 잡히고, main 보호·필수 검사·공통 도구 점검도 못 합니다. PM이 허브 등록부에 올리면 됩니다(순서: 허브 docs/NEW_PROJECT.md 10번): https://github.com/${HUB}/blob/main/docs/projects.json`);
  }
  if (entry && rules) {
    const miss = [];
    if (!rules.deletion) miss.push("main 삭제 막기(Restrict deletions)");
    if (!rules.forcePush) miss.push("강제 푸시 막기(Block force pushes)");
    const checks = (entry.requiredChecks ?? []).filter((c) => !rules.checks.includes(c));
    if (checks.length) miss.push(`필수 검사 ${checks.map((c) => `\`${c}\``).join("·")}(Require status checks to pass)`);
    if (miss.length) out.push(`main 보호 규칙에 ${miss.join(", ")}이 빠졌습니다. 빠진 검사가 끝나기 전에도 PR이 반영될 수 있습니다. 고치는 곳: https://github.com/${repo}/settings/rules`);
  }
  if (unlisted.length) {
    out.push(`검사 ${unlisted.map((c) => `\`${c}\``).join("·")}가 이 저장소 CI나 main 규칙에는 있는데 허브 목록(docs/projects.json requiredChecks)에는 없습니다. 목록에 없으면 main 규칙에서 이 검사가 빠져도 이 점검이 알아채지 못합니다. PM이 허브 목록에 넣습니다(사용자 할 일 없음): https://github.com/${HUB}/blob/main/docs/projects.json`);
  }
  if (hiddenUploads.length) {
    out.push(`CI가 숨김 폴더 ${hiddenUploads.map((h) => `\`${h.path}\``).join("·")}를 결과물로 올리는데 \`include-hidden-files: true\`가 없어 아무것도 안 남습니다(화면 테스트 스크린샷 등). PM이 .github/workflows/ci.yml ${hiddenUploads.map((h) => `${h.line}번째 줄`).join("·")} 업로드에 그 줄을 넣습니다(사용자 할 일 없음): https://github.com/${repo}/blob/main/.github/workflows/ci.yml`);
  }
  if (aptCache) {
    out.push(`화면 검사 설치가 시스템 패키지(.deb)를 보관하지 않습니다 — CI 'screens' 잡의 설치 단계에 \`env: PW_APT_CACHE: ~/.orch-apt\`와 그 앞 \`actions/cache\`(path \`~/.orch-apt\`)가 없습니다. 없으면 우분투 미러가 느릴 때 브라우저용 패키지를 못 받아 화면 검사가 실패합니다(엔진 2.178.0, 퀀트 #671). PM이 허브 ci.yml screens 잡과 같게 고칩니다(사용자 할 일 없음): https://github.com/${repo}/blob/main/.github/workflows/ci.yml`);
  }
  if (safari.length) {
    out.push(`화면 검사(scripts/screens/)가 사파리(WebKit) 기준으로 돌지 않습니다 — CI 'screens' 잡에 ${safari.join(", ")}가 없습니다. 없으면 아이폰에서만 깨지는 화면을 못 잡고, 화면이 바뀐 일의 사용자 확인 사진도 못 만듭니다(엔진 2.141.0). PM이 .github/workflows/ci.yml과 scripts/screens/run.mjs를 고칩니다(사용자 할 일 없음): https://github.com/${repo}/blob/main/.github/workflows/ci.yml`);
  }
  if (entry && deleteBranch === false) {
    out.push(`'${DELETE_BRANCH_TEXT}(Automatically delete head branches)'가 꺼져 있습니다. 끄면 합친 작업 갈래가 계속 쌓입니다(엔진은 켜진 상태로 돕니다). 고치는 곳: https://github.com/${repo}/settings 의 Pull Requests 칸에서 켜 주세요.`);
  }
  if (missingTools.length) {
    out.push(`공통 도구 ${missingTools.map((t) => `\`${t}\``).join("·")}가 없습니다. 엔진이 스텝마다 쓸 도구를 이 목록으로 정해서, 없으면 이 프로젝트만 검증·디자인 절차가 빠집니다. PM이 허브에서 \`node scripts/sync-engine.mjs <이 저장소 경로>\`로 넣고 PR을 올립니다(사용자 할 일 없음). 안내: https://github.com/${HUB}/blob/main/docs/NEW_PROJECT.md`);
  }
  return out;
}

/** 등록부가 요구하는 공통 도구(+화면 프로젝트면 디자인 스킬) 중 저장소에 없는 경로. 목록을 못 읽으면 null(모름). */
export async function missingCommonTools({ gh, registry, entry }) {
  const eng = registry?.engine ?? {};
  const want = [...(eng.commonTools ?? []), ...(entry?.ui && eng.designSkill ? [eng.designSkill] : [])];
  if (!want.length) return [];
  const names = {};
  for (const dir of [".claude/skills", ".claude/agents"]) {
    const list = await gh.get(`/contents/${dir}`, { allow404: true });
    if (list != null && !Array.isArray(list)) return null;
    names[dir] = new Set((list ?? []).map((e) => e.name));
  }
  return want.filter((t) => {
    const m = /^(\.claude\/(?:skills|agents))\/([^/]+)$/.exec(t);
    return m ? !names[m[1]].has(m[2]) : false;
  });
}

/** 허브 목록에서 이 저장소 항목. 대소문자 무시. 제외 목록(excluded)·없는 저장소는 null. */
export function registryEntry(registry, repo) {
  const all = [...(registry?.projects ?? [])];
  return all.find((p) => String(p.repo).toLowerCase() === String(repo).toLowerCase()) ?? null;
}

/** 엔진 라벨 중 없는 것을 만든다. 목록을 못 읽으면 건너뛴다. 만든 이름 목록. */
export async function ensureEngineLabels({ gh, log = console.log }) {
  let have;
  try { have = new Set(((await gh.get("/labels?per_page=100")) ?? []).map((l) => l.name)); }
  catch (e) { log(`setup check: label list failed: ${e.message}`); return []; }
  const made = [];
  for (const [name, color] of Object.entries(ENGINE_LABELS)) {
    if (have.has(name)) continue;
    try { await gh.post("/labels", { name, color }); made.push(name); }
    catch (e) { if (e.status === 422) continue; log(`setup check: label ${name} failed: ${e.message}`); }
  }
  if (made.length) log(`setup check: labels created ${made.join(", ")}`);
  return made;
}

/** 허브 목록(docs/projects.json)을 읽는다. 못 읽으면 null. */
async function loadRegistry(gh) {
  const f = await gh.get(`/repos/${HUB}/contents/docs/projects.json?ref=main`);
  return JSON.parse(Buffer.from(f.content ?? "", "base64").toString("utf8"));
}

/**
 * 순찰용(G5). 문제가 있으면 orch:setup Issue 하나를 열거나 고치고, 확인한 항목이 모두 괜찮으면 닫는다.
 */
export async function checkSetup({ gh, repo, codex = true, env = process.env, log = console.log }) {
  await ensureEngineLabels({ gh, log });
  const secrets = readSecretFlags(env);
  let entry = null, rules = null, unsure = false, registry = null, missingTools = [], jobs = null, deleteBranch = null, deleteUnknown = false, hiddenUploads = [], safari = [], aptCache = false;
  try { registry = await loadRegistry(gh); entry = registryEntry(registry, repo); }
  catch (e) { unsure = true; log(`setup check: registry read failed: ${e.message}`); }
  // 2.223.0: 등록 안 한 저장소는 아래 점검을 하나도 못 하는데 '문제 0개'로 답했다. 등록부를 읽었고 일부러 뺀 곳(excluded)도 아니면 그 사실을 알린다.
  const unlistedRepo = !!registry?.projects?.length && !entry && !(registry.excluded ?? []).some((p) => String(p?.repo).toLowerCase() === String(repo).toLowerCase());
  if (entry) {
    try { rules = mergeClassic(readRules(await gh.get("/rules/branches/main")), await gh.get("/branches/main")); if (!rules) unsure = true; }
    catch (e) { unsure = true; log(`setup check: rules read failed: ${e.message}`); }
    // 2.24.0: 공통 도구 빠짐(모든 프로젝트 같은 도구 — tool-guide.mjs가 이 목록으로 스텝마다 도구를 정함).
    try { const m = await missingCommonTools({ gh, registry, entry }); if (m == null) unsure = true; else missingTools = m; }
    catch (e) { unsure = true; log(`setup check: tools read failed: ${e.message}`); }
    // 2.84.0: 허브 목록이 실제 CI보다 낡았는지. ci.yml이 없으면(404) 잡 없음으로 본다.
    try {
      const f = await gh.get("/contents/.github/workflows/ci.yml", { allow404: true });
      const ci = f == null ? "" : Buffer.from(f.content ?? "", "base64").toString("utf8");
      jobs = ciJobsOf(ci);
      hiddenUploads = hiddenArtifactUploads(ci);   // 2.104.1
      const run = await gh.get("/contents/scripts/screens/run.mjs", { allow404: true });
      safari = safariGaps({ ci, hasScreens: !!run?.sha });   // 2.141.0
      aptCache = aptCacheGap({ ci, hasScreens: !!run?.sha });   // 2.179.0
    } catch (e) { unsure = true; log(`setup check: ci.yml read failed: ${e.message}`); }
    try { const v = (await gh.get(`/repos/${repo}`))?.delete_branch_on_merge; deleteBranch = typeof v === "boolean" ? v : null; }
    catch (e) { log(`setup check: repo read failed: ${e.message}`); }
    // 값을 못 읽었으면 '자동 삭제 꺼짐' 경고만은 닫지 않는다(일시 오류로 닫았다 다시 열지 않게). 다른 경고는 그대로 닫힌다.
    if (entry && deleteBranch === null) deleteUnknown = true;
  }
  const unlisted = unlistedChecks({ entry, jobs, rules, gates: gateNames(registry) });
  // Secret 모름(예전 호출 파일)은 unsure로 치지 않는다 — 그 호출 파일로는 Secret 문제를 연 적도 없으니 닫는 데 걸림이 아니다.
  const problems = setupProblems({ repo, secrets, codex, entry, unlistedRepo, rules, missingTools, unlisted, deleteBranch, hiddenUploads, safari, aptCache });
  let open;
  try { open = (await gh.get(`/issues?labels=${encodeURIComponent(SETUP_LABEL)}&state=open&per_page=10`)) ?? []; }
  catch (e) {
    for (const p of problems) console.log(`::warning::설정 점검: ${p}`);
    log(`setup issue lookup failed, skip: ${e.message}`);
    return { problems, unsure };
  }
  const mine = open.find((i) => !i.pull_request && String(i.body ?? "").includes(SETUP_MARK));
  if (!problems.length) {
    // 목록·규칙을 못 읽었으면 닫지 않는다 — 일시 오류로 경고를 닫았다 다시 열지 않게(G4와 같은 원칙).
    if (mine && !unsure && !(deleteUnknown && String(mine.body ?? "").includes(DELETE_BRANCH_TEXT))) await gh.patch(`/issues/${mine.number}`, { state: "closed" }).catch((e) => log(`setup issue close failed: ${e.message}`));
    return { problems, unsure };
  }
  for (const p of problems) console.log(`::warning::설정 점검: ${p}`);
  const body = `${SETUP_MARK}\n엔진 순찰이 이 저장소 설정을 확인했습니다. 아래를 고치면 다음 순찰이 확인하고 이 Issue를 닫습니다.\n\n${problems.map((p) => `- ${p}`).join("\n")}`;
  try {
    if (mine) { if (mine.body !== body) await gh.patch(`/issues/${mine.number}`, { body }); }
    else {
      try { await gh.post("/labels", { name: SETUP_LABEL, color: "fbca04", description: "엔진 설정 점검" }); } catch (e) { if (e.status !== 422) throw e; }
      await gh.post("/issues", { title: "[설정] 빠진 설정 점검", body, labels: [SETUP_LABEL] });
    }
  } catch (e) {
    log(`setup issue failed: ${e.message}`);
  }
  return { problems, unsure };
}
