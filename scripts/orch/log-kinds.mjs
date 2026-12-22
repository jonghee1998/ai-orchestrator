// 2.157.0 진행 기록(엔진 로그 댓글) 글의 한 장부. 엔진이 쓰는 실패 이유 문구와, 그 글을 읽어 '무슨 일이었나'를 가르는
// 판별을 한곳에 둔다. 쓰는 곳: core.decide(검수·CI 실패 이유), main.mjs(화면 시안 CI 실패, '🔁 Step N 검증 실패:' 줄).
// 읽는 곳: 주간 회고 retro.mjs classify, 속도 기록 speed.mjs 상황 판별(ciFail·fixRounds).
// 계기: 12-22 구조 점검 — 두 읽는 곳이 문구를 따로 해석해 서로 다른 답을 냈다.
//   'Codex 검수 FAIL (CI 결과를 기다리지 않고 바로 수정)'(2.99.0) → 회고는 'CI'라는 글자만 보고 CI 실패로 셈(틀림)
//   '화면 검사(CI) 실패: screens'(2.143.0) → 속도 기록은 'CI 실패' 글자가 없어 CI 실패로 안 셈(틀림)
// 규칙: 문구를 바꾸거나 새 실패 이유를 더하면 여기서만 바꾼다. 판별식은 옛 문구도 그대로 맞춘다(이미 Issue에 남은 기록).
// 재발 방지: log-kinds.test.mjs(실제 문구 표를 두 읽는 곳이 같게 가르는지, 쓰는 곳·읽는 곳이 문구를 다시 적으면 실패).
// 가볍게 둔다(아무것도 import하지 않음) — core.mjs가 이 파일을 불러 쓴다.

/** 엔진 진행 기록 댓글의 첫 줄 표식. */
export const LOG_MARK = "<!-- orch:log -->";

/** 스텝 검증 실패 이유 문구. */
export const FAIL = Object.freeze({
  claudeReview: "Claude 대체 검수 FAIL",
  codexReview: "Codex 검수 FAIL",
  codexOpen: "Codex 미해결 지적 있음",
  ciNoWait: "(CI 결과를 기다리지 않고 바로 수정)",   // 2.99.0: 검수 FAIL이면 CI를 기다리지 않음 — CI 실패가 아니다
  ci: "CI 실패",
  screenCi: "화면 검사(CI) 실패",                    // 2.143.0 화면 시안 스텝: 검수 AI 없이 CI만
});

/** 검수 결과(codex: {source, direct}) → 검수 실패 이유. */
export const reviewFailReason = (codex) => (codex?.source === "claude" ? FAIL.claudeReview : codex?.direct ? FAIL.codexReview : FAIL.codexOpen);
const names = (failed) => (failed ?? []).map((f) => (typeof f === "string" ? f : f?.name)).join(", ");
/** CI 실패 이유. failed: 실패한 검사(이름 또는 {name}). */
export const ciFailReason = (failed) => `${FAIL.ci}: ${names(failed)}`;
export const screenCiFailReason = (failed) => `${FAIL.screenCi}: ${names(failed)}`;

/** '🔁 Step N 검증 실패: 이유' — 스텝 고치기 라운드 기록 줄의 앞부분. */
export const VERIFY_FAIL = "검증 실패:";
export const verifyFailText = (step, reason) => `🔁 Step ${step} ${VERIFY_FAIL} ${reason}`;
/** 진행 기록 글이 스텝 고치기 라운드 줄로 시작하나(속도 기록 fixRounds). */
export const VERIFY_FAIL_LINE_RE = /^🔁 Step (\d+) 검증 실패/;

/**
 * CI(자동 검사) 실패를 말하는 글인가. 새 문구 FAIL.ci·FAIL.screenCi와 다른 기록 줄('최종 PR CI 실패', '최종 PR #n의 CI가 실패했습니다',
 * '**CI 실패 수정 n회차 반영**')을 모두 맞춘다. 'CI'라는 글자만으로는 세지 않는다 — FAIL.ciNoWait는 검수 FAIL이다.
 */
export const CI_FAIL_RE = /CI 실패|CI가 실패|\(CI\) 실패/;
export const isCiFailText = (text) => CI_FAIL_RE.test(String(text ?? ""));

/** 스텝 검증 실패 기록이면 "ci"(CI 실패가 이유에 있음) 또는 "review"(검수 지적 등), 아니면 null. */
export function verifyFailKind(text) {
  const s = String(text ?? "");
  if (!s.includes(VERIFY_FAIL)) return null;
  return isCiFailText(s) ? "ci" : "review";
}
