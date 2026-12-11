// 구현 도구 규칙 (엔진 2.20.0, 개선 4번). 결정적, AI 호출 없음.
// 구현 Claude의 실행 기록(tools.mjs summarizeTools)과 이번 실행에서 바뀐 파일로 규칙 위반을 찾는다.
// 위반은 커밋 메시지·스텝 PR에 '## 도구 규칙 위반 (자동 확인)'으로 남고, 검수자는 이 절이 있으면 FAIL한다(core.mjs reviewPrompt).
//   1) 검증 명령(npm test·typecheck·build·lint, tsc, node --test 등)을 한 번도 실행하지 않음
//   2) 화면 파일(docs/impact-map.json `uiPaths`)을 바꿨는데 impeccable 스킬을 쓰지 않음(Skill 도구 또는 .claude/skills/impeccable 읽기)
// 실행 기록이 없으면(Codex 구현·기록 손상) 판단하지 않는다 — 기록이 없다는 이유로 막지 않는다.
import fs from "node:fs";
import { globRe } from "./doc-sync.mjs";
import { summarizeTools } from "./tools.mjs";

export const RULES_HEADING = "## 도구 규칙 위반 (자동 확인)";

/** @returns {string[]} 위반 문장들(없으면 빈 배열) */
export function toolRuleViolations({ summary, files, uiPaths }) {
  if (!summary || !Object.keys(summary.counts ?? {}).length) return [];
  const changed = (files ?? []).filter(Boolean);
  if (!changed.length) return [];
  const out = [];
  if (!(summary.verify ?? []).length) out.push("검증 명령(`npm test`·타입 검사·빌드 등)을 한 번도 실행하지 않았습니다. 끝내기 전에 검증해야 합니다(`verification-loop` 스킬 권장).");
  const res = (Array.isArray(uiPaths) ? uiPaths : []).filter((x) => typeof x === "string" && x).map(globRe);
  const ui = res.length ? changed.filter((f) => res.some((r) => r.test(f))) : [];
  if (ui.length && !(summary.skills ?? []).includes("impeccable")) {
    out.push(`화면 파일(${ui.slice(0, 3).map((f) => `\`${f}\``).join(", ")}${ui.length > 3 ? ` 외 ${ui.length - 3}개` : ""})을 바꿨는데 디자인 스킬 impeccable을 쓰지 않았습니다(\`.claude/skills/impeccable/SKILL.md\`를 읽고 따라야 합니다).`);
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
    let uiPaths = [];
    try { uiPaths = JSON.parse(git("show", `${startSha}:docs/impact-map.json`) || "{}").uiPaths ?? []; } catch { /* 없음 → 화면 규칙 없음 */ }
    return formatViolations(toolRuleViolations({ summary, files, uiPaths }));
  } catch (e) {
    console.error(`[tool-rules] 확인 못 함: ${e.message}`);
    return "";
  }
}
