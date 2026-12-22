// 구현 도구 규칙 (엔진 2.20.0, 개선 4번). 결정적, AI 호출 없음.
// 구현 Claude의 실행 기록(tools.mjs summarizeTools)과 이번 실행에서 바뀐 파일로 규칙 위반을 찾는다.
// 위반은 커밋 메시지·스텝 PR에 '## 도구 규칙 위반 (자동 확인)'으로 남고, 검수자는 이 절이 있으면 FAIL한다(core.mjs reviewPrompt).
//   1) 검증 명령(npm test·typecheck·build·lint, tsc, node --test, pytest·ruff·mypy 등 — tools.mjs VERIFY_PATTERNS)을 한 번도 실행하지 않음
//   2) 화면 파일(docs/impact-map.json `uiPaths`, 2.161.0부터 React 훅 파일은 뺌 — designFiles)을 바꿨는데 impeccable 스킬을 쓰지 않음(Skill 도구 또는 .claude/skills/impeccable 읽기)
//   3) (2.24.0) impact-map `skillPaths`({스킬: [glob]})에 걸리는 파일을 바꿨는데 그 스킬을 쓰지 않음 — 그 스킬이 저장소에 설치돼 있을 때만.
//      프롬프트의 '이 스텝에서 쓸 도구'(tool-guide.mjs)와 같은 규칙이다. 오류로 끝난 호출은 사용으로 세지 않는다(tools.mjs).
//   4) (2.61.0) 결과를 기다리지 않고 나중에 깨우기(ScheduleWakeup·CronCreate)로 넘김 — CI는 세션이 끝나면 다시 깨어나지 않으므로 검증 결과를 버린 것.
//      백그라운드로 돌리고 결과를 읽지 않은 검증 명령은 1)에서 검증으로 세지 않는다(tools.mjs unread).
// 실행 기록이 없으면(Codex 구현·기록 손상) 판단하지 않는다 — 기록이 없다는 이유로 막지 않는다.
// (2.87.0) 경고(FAIL 아님): 화면 파일을 바꿨고 저장소에 Playwright가 있는데 화면을 한 번도 열지 않음(tools.mjs summary.screen === 0)
//   → '## 화면 확인 경고 (자동 확인)'. 사용자 결정 2026-12-12 "지시만 넣기"(tool-guide.mjs screenLookLine)의 재발 방지.
//   검수자를 FAIL시키지 않는다 — DB·로그인 때문에 못 여는 화면도 있어서, 막기보다 PR에 드러내 사람이·매일 점검이 본다.
import fs from "node:fs";
import { globRe } from "./doc-sync.mjs";
import { summarizeTools } from "./tools.mjs";
import { skillPathsOf, filesHitGlobs, pkgHasPlaywright } from "./tool-guide.mjs";

export const RULES_HEADING = "## 도구 규칙 위반 (자동 확인)";
export const SCREEN_HEADING = "## 화면 확인 경고 (자동 확인)";

/** 2.87.0: 화면을 직접 열지 않은 화면 변경 → 경고 문장들(없으면 빈 배열). */
export function screenWarnings({ summary, files, uiPaths, playwright }) {
  if (!playwright || !summary || !Object.keys(summary.counts ?? {}).length) return [];
  const res = (Array.isArray(uiPaths) ? uiPaths : []).filter((x) => typeof x === "string" && x).map(globRe);
  const ui = res.length ? (files ?? []).filter((f) => f && res.some((r) => r.test(f))) : [];
  if (!ui.length || (summary.screen ?? 0) > 0) return [];
  return [`화면 파일(${ui.slice(0, 3).map((f) => `\`${f}\``).join(", ")}${ui.length > 3 ? ` 외 ${ui.length - 3}개` : ""})을 바꿨는데 화면을 한 번도 직접 열어 보지 않았습니다(Playwright 실행 0번). 다음 회차에는 바뀐 화면을 휴대폰 폭·넓은 폭에서 열어 스크린샷을 보고 확인하세요.`];
}

export function formatScreenWarnings(list) {
  return list.length ? `${SCREEN_HEADING}\n${list.map((x) => `- ${x}`).join("\n")}` : "";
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

/** @returns {string[]} 위반 문장들(없으면 빈 배열) */
export function toolRuleViolations({ summary, files, uiPaths, skillPaths = {}, installed = null }) {
  if (!summary || !Object.keys(summary.counts ?? {}).length) return [];
  const changed = (files ?? []).filter(Boolean);
  if (!changed.length) return [];
  const out = [];
  if (!(summary.verify ?? []).length) {
    const bg = summary.unread ?? [];
    out.push(bg.length
      ? `검증 명령(${bg.map((v) => `\`${v}\``).join(", ")})을 백그라운드로 돌려 놓고 결과를 읽지 않았습니다. 앞에서(백그라운드 아님) 끝까지 돌려 결과를 확인해야 합니다(Bash timeout 600000).`
      : "검증 명령(`npm test`·`pytest`·타입 검사·빌드 등)을 한 번도 실행하지 않았습니다. 끝내기 전에 검증해야 합니다(`verification-loop` 스킬 권장).");
  }
  if (summary.deferred) out.push("결과를 기다리지 않고 나중에 깨우기(`ScheduleWakeup` 등)로 넘겼습니다. 이 환경은 세션이 끝나면 다시 깨어나지 않으니, 테스트는 끝날 때까지 기다려 결과를 확인해야 합니다.");
  const ui = designFiles(changed, uiPaths);
  // 2.143.0: 다른 스킬처럼 설치돼 있을 때만(installed를 모르면 null → 예전처럼 봄). 시험장 #871: impeccable이 없는 저장소에서
  // '안 씀'으로 1차 검수 FAIL. 설치 안 된 것은 setup-check가 [설정] 알림으로 따로 잡는다.
  if (ui.length && !(summary.skills ?? []).includes("impeccable") && (installed == null || installed.includes("impeccable"))) {
    out.push(`화면 파일(${ui.slice(0, 3).map((f) => `\`${f}\``).join(", ")}${ui.length > 3 ? ` 외 ${ui.length - 3}개` : ""})을 바꿨는데 디자인 스킬 impeccable을 쓰지 않았습니다(\`.claude/skills/impeccable/SKILL.md\`를 읽고 따라야 합니다).`);
  }
  for (const [skill, globs] of Object.entries(skillPathsOf({ skillPaths }))) {
    if (skill === "impeccable" || !(installed ?? []).includes(skill)) continue;
    const hit = filesHitGlobs(changed, globs);
    if (hit.length && !(summary.skills ?? []).includes(skill)) {
      out.push(`\`${skill}\` 담당 파일(${hit.slice(0, 3).map((f) => `\`${f}\``).join(", ")}${hit.length > 3 ? ` 외 ${hit.length - 3}개` : ""})을 바꿨는데 그 스킬을 쓰지 않았습니다(\`.claude/skills/${skill}/SKILL.md\`를 읽고 따라야 합니다).`);
    }
  }
  return out;
}

export function formatViolations(list) {
  return list.length ? `${RULES_HEADING}\n${list.map((x) => `- ${x}`).join("\n")}` : "";
}

/**
 * 구현 Claude 실행 기록 + 이번 실행에서 바뀐 파일(시작 커밋 대비, 스테이징 포함) → 위반 절(없으면 "").
 * 화면 경로는 시작 커밋의 docs/impact-map.json에서 읽는다(구현자가 같은 실행에서 바꿔 피할 수 없음).
 * git(...args)는 실패하면 ""를 돌려주는 함수(main.mjs gitOk).
 */
export function toolRulesReport(startSha, { execFile, git }) {
  try {
    if (!execFile || !fs.existsSync(execFile)) return "";
    const summary = summarizeTools(JSON.parse(fs.readFileSync(execFile, "utf8")));
    const files = git("diff", "--cached", "--name-only", startSha).split("\n").filter(Boolean);
    let impact = {};
    try { impact = JSON.parse(git("show", `${startSha}:docs/impact-map.json`) || "{}"); } catch { /* 없음 → 화면·스킬 경로 규칙 없음 */ }
    const installed = git("ls-tree", "--name-only", `${startSha}:.claude/skills`).split("\n").filter(Boolean);
    const rules = formatViolations(toolRuleViolations({ summary, files, uiPaths: impact.uiPaths ?? [], skillPaths: impact.skillPaths ?? {}, installed }));
    const screen = formatScreenWarnings(screenWarnings({ summary, files, uiPaths: impact.uiPaths ?? [], playwright: pkgHasPlaywright(git("show", `${startSha}:package.json`)) }));
    return [rules, screen].filter(Boolean).join("\n\n");
  } catch (e) {
    console.error(`[tool-rules] 확인 못 함: ${e.message}`);
    return "";
  }
}
