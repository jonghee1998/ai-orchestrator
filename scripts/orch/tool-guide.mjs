// 스텝별 도구 지정 (엔진 2.24.0). 결정적, AI 호출 없음. 모든 프로젝트 공통.
// 구현·수정 프롬프트를 만들 때 그 저장소(작업 checkout)에 설치된 스킬·보조 에이전트를 읽어
// "이 스텝에서 무엇을 언제 쓰나"를 프롬프트 끝에 붙인다. 설치 목록이 저장소마다 달라도 같은 규칙으로 동작한다.
//   - 화면 스텝(step.paths가 impact-map `uiPaths`와 겹침) → impeccable 먼저(필수)
//   - impact-map `skillPaths`({스킬: [경로 glob]})와 겹치는 스텝 → 그 스킬 먼저(필수, 프로젝트 전용 스킬용)
//   - step.paths가 없으면 '그 파일을 바꾸게 되면 먼저'로 조건부 지정
//   - 수정 회차에 CI가 실패했으면 build-error-resolver(React 빌드면 react-build-resolver)로 먼저 진단
//   - 끝내기 전 verification-loop, 새 기능·버그 수정은 tdd-workflow
//   - (2.87.0) 화면 스텝이고 저장소에 Playwright가 있으면 '화면을 직접 열어 보고 보이는 문제는 고친다'(필수, 플러그인 없이).
//     사용자 결정 2026-12-12: 실험에서 결과가 좋아진 건 플러그인이 아니라 이 지시 덕이었음. tool-rules.mjs가 화면을 한 번도 안 열면 경고한다.
// 같은 규칙을 tool-rules.mjs가 실행 기록으로 사후 확인한다(필수인데 안 쓰면 '도구 규칙 위반').
import fs from "node:fs";
import path from "node:path";
import { globRe } from "./doc-sync.mjs";

/** SKILL.md·에이전트 .md 앞머리(---)에서 name·description. 없으면 null. */
export function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ""));
  if (!m) return null;
  const get = (k) => {
    const r = new RegExp(`^${k}:\\s*(.*)$`, "m").exec(m[1]);
    return r ? r[1].trim().replace(/^["']|["']$/g, "") : "";
  };
  return { name: get("name"), description: get("description") };
}

/** dir(저장소 루트)의 .claude/skills/<이름>/SKILL.md와 .claude/agents/<이름>.md. 읽기 실패는 빈 목록. */
export function readInstalledTools(dir = ".") {
  const skills = [], agents = [];
  const sd = path.join(dir, ".claude/skills");
  try {
    for (const e of fs.readdirSync(sd, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const f = path.join(sd, e.name, "SKILL.md");
      if (!fs.existsSync(f)) continue;
      const fm = frontMatter(fs.readFileSync(f, "utf8"));
      skills.push({ name: e.name, description: fm?.description ?? "" });
    }
  } catch { /* 스킬 없음 */ }
  const ad = path.join(dir, ".claude/agents");
  try {
    for (const e of fs.readdirSync(ad, { withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      const fm = frontMatter(fs.readFileSync(path.join(ad, e.name), "utf8"));
      agents.push({ name: fm?.name || e.name.replace(/\.md$/, ""), description: fm?.description ?? "" });
    }
  } catch { /* 에이전트 없음 */ }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  agents.sort((a, b) => a.name.localeCompare(b.name));
  return { skills, agents };
}

/** 2.87.0: 저장소 package.json에 playwright(또는 @playwright/test)가 있나. 없으면 화면 열기 지시를 넣지 않는다. */
export function hasPlaywright(dir = ".") {
  try { return pkgHasPlaywright(fs.readFileSync(path.join(dir, "package.json"), "utf8")); } catch { return false; }
}

/** package.json 텍스트에 playwright(또는 @playwright/test) 의존성이 있나. tool-rules.mjs가 시작 커밋 기준으로도 쓴다. */
export function pkgHasPlaywright(text) {
  try {
    const pkg = JSON.parse(text || "{}");
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    return Boolean(deps.playwright || deps["@playwright/test"]);
  } catch { return false; }
}

/** 2.87.0: 이 스텝이 화면 스텝인가. sure=true(step.paths가 uiPaths와 겹침), false(경로 모름 → 조건부), null(화면 아님·uiPaths 없음). */
export function screenStep({ impact, step }) {
  const ui = (Array.isArray(impact?.uiPaths) ? impact.uiPaths : []).filter((x) => typeof x === "string" && x);
  if (!ui.length) return null;
  const paths = step?.paths ?? [];
  if (!paths.length) return false;
  return pathsHitGlobs(paths, ui) ? true : null;
}

/** 2.268.0: 저장소의 전체 화면 검사는 CI가 같은 커밋에서 한 번 돌린다. 전에는 '끝에 한 번 돌린다'라고 시켜 만들기와 고치기가 저마다 다 돌렸다(ai-teaching #353: 35분 중 11.9분). */
export const SCREENS_IN_CI = "저장소 전체 화면 검사(`npm run screens`)는 직접 돌리지 않는다. CI가 같은 커밋에서 한 번 돌리고, 떨어지면 그 기록과 함께 고치기로 돌아온다. 완료 기준에 `npm run screens`가 그대로 적혀 있으면 'CI 결과로 확인'이라고 적는다. CI가 돌리지 않는 다른 검사(`npm run screens:ok`처럼 이름이 더 붙은 것)가 완료 기준에 있으면 그것은 직접 돌린다. 화면 검사 코드를 고쳤거나 CI의 화면 검사가 떨어져 고치는 중이면, 그 검사나 그 화면만 좁혀 돌린다.";
/** package.json에 `screens` 스크립트가 있나(CI가 부르는 이름, 2.46.0). 없거나 못 읽으면 false → 위 글을 붙이지 않는다. */
export function hasScreensScript(dir = ".") {
  try { return typeof JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"))?.scripts?.screens === "string"; } catch { return false; }
}

/** 2.87.0: 화면을 직접 열어 확인하라는 한 줄. 화면 스텝이 아니거나 Playwright가 없으면 "". */
export function screenLookLine({ impact, step, playwright, mode = "implement", screens = false }) {
  if (!playwright) return "";
  const s = screenStep({ impact, step });
  if (s === null) return "";
  // 2.268.0: 고치기는 이번에 화면 파일을 고칠 때만 — 설명서 한 줄을 고치면서도 화면을 처음부터 다시 봤다(ai-teaching #353 고치기 7.6분 중 6.1분).
  const when = mode === "fix" ? "**조건부 필수 — 화면 직접 확인**: 이번 고치기에서 화면 파일(impact-map `uiPaths`)이나 화면에 보이는 값을 바꿀 때만(문서·주석·테스트만 고치면 화면을 열지 않는다). 이 갈래의 커밋 메시지(`git log origin/main..HEAD --format=%B`)에 '화면 확인 경고'가 있고 그 뒤 커밋이 그 화면을 열어 봤다고 적지 않았으면, 아직 아무도 안 본 화면이니 이번에 연다."
    : s ? "**필수 — 화면 직접 확인**: 이 스텝은 화면을 바꾼다." : "**조건부 필수 — 화면 직접 확인**: 화면 파일(impact-map `uiPaths`)을 바꾸게 되면";
  return `- ${when} 구현이 끝나면 앱을 빌드해 띄우고(DB 없이 떠도 된다), 바뀐 화면을 저장소의 Playwright로 휴대폰 폭(390px)과 넓은 폭(1280px)에서 직접 열어 스크린샷을 찍고 Read로 눈으로 본다. 깨짐·넘침·겹침·읽기 어려운 글자가 보이면 고치고 다시 찍어 확인한다. 데이터가 없어 빈 화면이면 임시 가짜 데이터로 그려 보고 되돌린다. 로그인이 필요한 화면은 그 부분(컴포넌트)만 임시 페이지에 그려 보고 지운다. 스크린샷·임시 스크립트는 \`.orch/screens/\`에 둔다(엔진이 커밋 전에 \`.orch/\`를 지우므로 커밋되지 않는다). ${screens ? `${SCREENS_IN_CI} ` : ""}SUMMARY에 무엇을 열었고 무엇이 보였는지, 고친 것을 적는다.`;
}

/**
 * 저장소의 docs/impact-map.json. 없거나 못 읽거나 객체가 아니면(null·배열·숫자) {}.
 * 2.160.0: 읽기는 이것 한 곳 — plan-review에 따로 있던 사본(`?? {}`)은 이것을 다시 내보낸다. 전에는 파일이 `null`이면 여기는 null을
 * 돌려줘 호출하는 쪽의 `impact.uiPaths`가 예외를 냈다.
 */
export function readImpactMap(dir = ".") {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, "docs/impact-map.json"), "utf8"));
    return j && typeof j === "object" && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}

/** impact-map의 skillPaths({스킬: [glob]})를 검증된 모양으로. */
export function skillPathsOf(impact) {
  const out = {};
  const sp = impact?.skillPaths;
  if (!sp || typeof sp !== "object" || Array.isArray(sp)) return out;
  for (const [k, v] of Object.entries(sp)) {
    const globs = (Array.isArray(v) ? v : []).filter((x) => typeof x === "string" && x.trim());
    if (/^[\w.-]{1,60}$/.test(k) && globs.length) out[k] = globs;
  }
  return out;
}

const literalPrefix = (g) => {
  const s = String(g).trim().replace(/^\.\//, "");
  const i = s.search(/[*?[\]{}]/);
  const lit = i < 0 ? s : s.slice(0, i);
  return (i < 0 ? lit : lit.slice(0, lit.lastIndexOf("/") + 1)).replace(/\/+$/, "");
};

/** 스텝 경로(접두) 목록과 glob 목록이 겹치나. glob의 고정 접두(와일드카드 앞 폴더)와 폴더 경계로 비교한다. */
export function pathsHitGlobs(stepPaths, globs) {
  for (const p0 of stepPaths ?? []) {
    const p = String(p0).trim().replace(/^\.\//, "").replace(/(\/\*\*?)+$/, "").replace(/\/+$/, "");
    if (!p) continue;
    for (const g of globs ?? []) {
      const pre = literalPrefix(g);
      if (pre ? (p === pre || p.startsWith(`${pre}/`) || pre.startsWith(`${p}/`)) : globRe(g).test(p)) return true;
    }
  }
  return false;
}

/**
 * 2.161.0: 디자인 스킬(impeccable)을 요구하는 화면 파일 — uiPaths에 걸리는 파일 중 React 훅 파일(이름이 use로 시작하는
 * .ts·.js·.mjs·.cjs, 예: `use-dashboard-data.ts`·`useAuthedJson.ts`)은 뺀다. 훅은 화면 모양 없이 데이터만 다룬다.
 * 계기: 개인 대시보드 uiPaths `components/**`에 든 `components/dashboard/use-dashboard-data.ts`를 고칠 때마다 '디자인 스킬
 * 안 씀'으로 검수 FAIL → 고치기 라운드 3번(12-15~22, 라운드당 약 13.5분). 확장자로 거르지 않는 이유: 시험장 `src/ui/page.mjs`,
 * ai-teaching `components/*View.ts`는 .mjs·.ts인데 화면을 그린다. 화면 확인 경고(screenWarnings)는 그대로 넓게 본다 — 훅도 보이는 값을 바꿀 수 있어서.
 */
export const HOOK_FILE = /(^|\/)use(?:[A-Z][^/]*|-[^/]+)\.[cm]?[jt]s$/;
export function designFiles(files, uiPaths) {
  const res = (Array.isArray(uiPaths) ? uiPaths : []).filter((x) => typeof x === "string" && x).map(globRe);
  if (!res.length) return [];
  return (files ?? []).filter((f) => f && res.some((r) => r.test(f)) && !HOOK_FILE.test(String(f).replace(/\\/g, "/")));
}

/** 바뀐 파일 중 glob에 걸리는 것. */
export function filesHitGlobs(files, globs) {
  const res = (globs ?? []).map(globRe);
  return (files ?? []).filter((f) => res.some((r) => r.test(f)));
}

const has = (list, name) => (list ?? []).some((t) => t.name === name);
const short = (s, n = 140) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/**
 * 이 스텝의 필수 스킬: [{ skill, why, sure }]. sure=true면 step.paths로 확정, false면 '그 파일을 바꾸게 되면'.
 * 설치되지 않은 스킬은 넣지 않는다(설치 누락은 설정 점검 G5·check-projects가 따로 알린다).
 */
export function requiredSkills({ tools, impact, step }) {
  const out = [];
  const paths = step?.paths ?? [];
  const add = (skill, globs, label) => {
    if (!has(tools?.skills, skill) || !globs?.length) return;
    if (paths.length) { if (pathsHitGlobs(paths, globs)) out.push({ skill, why: label, globs, sure: true }); }
    else out.push({ skill, why: label, globs, sure: false });
  };
  const ui = (Array.isArray(impact?.uiPaths) ? impact.uiPaths : []).filter((x) => typeof x === "string" && x);
  // 2.161.1: 디자인 스킬은 React 훅 파일(HOOK_FILE)만 바꾸는 스텝엔 요구하지 않는다 — 검사(tool-rules designFiles)와 같은 답.
  // 전에는 검사는 훅을 빼는데 지시는 '필수 — 화면 스텝'으로 impeccable을 읽게 해, 훅만 고치는 스텝이 디자인 스킬을 읽느라 시간을 썼다.
  const uiStepPaths = paths.filter((p) => !HOOK_FILE.test(String(p).trim().replace(/^\.\//, "")));
  if (!paths.length || uiStepPaths.length) {
    if (has(tools?.skills, "impeccable") && ui.length) {
      if (paths.length) { if (pathsHitGlobs(uiStepPaths, ui)) out.push({ skill: "impeccable", why: "화면 파일", globs: ui, sure: true }); }
      else out.push({ skill: "impeccable", why: "화면 파일", globs: ui, sure: false });
    }
  }
  for (const [skill, globs] of Object.entries(skillPathsOf(impact))) if (skill !== "impeccable") add(skill, globs, `${skill} 담당 경로`);
  return out;
}

/** 프롬프트 끝에 붙일 '## 이 스텝에서 쓸 도구'. 설치된 도구가 없으면 "". */
export function toolGuide({ tools, impact, step, mode = "implement", ciFailed = [], playwright = false, screens = false }) {
  const skills = tools?.skills ?? [], agents = tools?.agents ?? [];
  const look = screenLookLine({ impact, step, playwright, mode, screens });
  if (!skills.length && !agents.length) return look ? `## 이 스텝에서 쓸 도구 (엔진이 정함 — 실행 기록으로 확인)\n${look}` : "";
  const lines = ["## 이 스텝에서 쓸 도구 (엔진이 저장소에 설치된 도구로 정함 — 실행 기록으로 확인)"];
  const req = requiredSkills({ tools, impact, step });
  const call = (s) => `Skill 도구로 \`${s}\` 실행(안 되면 \`.claude/skills/${s}/SKILL.md\`를 Read로 읽고 따름)`;
  for (const r of req.filter((x) => x.sure)) {
    lines.push(`- **필수 — ${r.skill === "impeccable" ? "화면 스텝" : `${r.why}`}**: 이 스텝 경로가 ${r.why}(${r.globs.slice(0, 4).map((g) => `\`${g}\``).join(", ")})에 걸린다. 코드를 고치기 전에 ${call(r.skill)}.`);
  }
  for (const r of req.filter((x) => !x.sure)) {
    lines.push(`- **조건부 필수 — ${r.why}**: ${r.globs.slice(0, 4).map((g) => `\`${g}\``).join(", ")} 파일을 바꾸게 되면 바꾸기 전에 ${call(r.skill)}.`);
  }
  if (look) lines.push(look);
  const failed = (ciFailed ?? []).map((x) => x?.name).filter(Boolean);
  if (mode === "fix" && failed.length && (has(agents, "build-error-resolver") || has(agents, "react-build-resolver"))) {
    const both = has(agents, "react-build-resolver") && has(agents, "build-error-resolver");
    const first = has(agents, "build-error-resolver") ? "build-error-resolver" : "react-build-resolver";
    lines.push(`- **먼저 — CI 실패(${failed.slice(0, 4).join("·")})**: 고치기 전에 Task 도구로 \`${first}\` 보조 에이전트에 원인 진단을 맡긴다${both ? "(React·Next 빌드 오류면 `react-build-resolver`)" : ""}.`);
  }
  if (has(skills, "tdd-workflow") && mode === "implement") lines.push(`- 새 기능·버그 수정이면 ${call("tdd-workflow")} — 실패하는 테스트를 먼저 쓴다.`);
  if (has(skills, "verification-loop")) lines.push(`- 끝내기 전에 ${call("verification-loop")}.`);
  const named = new Set(["impeccable", "tdd-workflow", "verification-loop", ...req.map((r) => r.skill)]);
  const rest = skills.filter((s) => !named.has(s.name));
  if (rest.length) lines.push(`- 그 밖에 설치된 스킬(설명에 맞는 작업이면 Skill 도구로 쓴다):\n${rest.map((s) => `  - \`${s.name}\`: ${short(s.description)}`).join("\n")}`);
  const restA = agents.filter((a) => !(mode === "fix" && failed.length && ["build-error-resolver", "react-build-resolver"].includes(a.name)));
  if (restA.length) lines.push(`- 보조 에이전트(Task 도구, subagent_type에 이름):\n${restA.map((a) => `  - \`${a.name}\`: ${short(a.description)}`).join("\n")}`);
  lines.push("- 쓴 도구는 엔진이 PR에 자동 기록한다. 30일 동안 한 번도 안 쓴 도구는 주간 회고에서 '뺄 후보'로 올라간다.");
  return lines.join("\n");
}
