// 한 단계 계획은 처음부터 main으로 PR을 연다 (엔진 2.258.0). 결정적, AI 호출 없음. main.mjs openStepPR·onPass가 쓴다.
//
// 문제: 스텝 PR(통합 갈래 대상)이 검수와 CI를 통과한 뒤, 같은 코드로 최종 PR(main 대상)을 새로 열어 CI를 처음부터 한 번 더 기다렸다
// (12-22~24 계획 50개: 마무리 평균 4.9분). 스텝 CI로 바로 합치려 하면 main의 필수 검사가 새 커밋에 아직 없어 GitHub이 405로 막는다(ci-reuse.mjs).
// 고침: 단계가 하나면 스텝 PR이 곧 계획 전체라, 대상을 처음부터 main으로 연다. CI·검수·필수 검사가 모두 main으로 가는 그 PR에서 돌아 덜 검사하는 것이 없다.
// 통과했을 때 아래 조건이 하나라도 다르면 PR 대상을 통합 갈래로 돌려 예전 길(통합 갈래에 합침 → 최종 PR)로 간다.
import { withTestSwitches } from "./test-switches.mjs";

/** 켜져 있나(ORCH_ONE_PR, 기본 켬). 읽을 수 없는 값은 끔 — 모르면 예전처럼 최종 PR을 따로 연다. */
export function onePrOn(e = {}) {
  const raw = String(withTestSwitches(e).ORCH_ONE_PR ?? "").trim().toLowerCase();
  return raw === "" || raw === "on" || raw === "true" || raw === "1";
}

/** 스텝 PR을 main으로 열어도 되나. whole: 이 PR이 계획 전체를 담나(gather.coversPlan). behind: 스텝 갈래가 main보다 뒤진 커밋 수 — 뒤져도 CI는 main과 합친 코드로 돌지만, 모르면 열지 않는다. */
export const opensToMain = ({ on, whole, lane = null, mockup = false, behind = null }) => !!on && !!whole && lane == null && !mockup && Number.isInteger(behind);

/** 검수·CI를 통과한, main으로 연 스텝 PR을 그대로 main에 합치면 안 되는 이유. 하나라도 모르거나 다르면 이유를 준다(null이면 됨). */
export function notToMain({ on, whole, provisional, autoMerge, screenGate, behind, leftBehind, foreign, cancelling }) {
  if (!on) return "스위치 꺼짐";
  if (!whole) return "이 PR이 계획 전체를 담지 않음";
  if (provisional) return "임시 통과라 최종 PR에서 다시 검수";
  if (!autoMerge) return "사람이 반영할 계획";
  if (screenGate !== false) return screenGate ? "화면이 바뀌어 사진 확인이 필요" : "화면이 바뀌었는지 모름";
  if (behind !== 0) return "CI가 돈 뒤 main이 바뀜";
  if (leftBehind !== 0) return "통합 갈래에 이 PR이 담지 않은 커밋이 있음";
  if (foreign !== 0) return "엔진 밖 커밋이 들어 있어 최종 PR에서 전체를 다시 검수";
  if (cancelling) return "취소 라벨이 붙어 있음";
  return null;
}
