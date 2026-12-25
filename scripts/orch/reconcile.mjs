// 순찰 하나로 (엔진 2.21.0, 개선 14번).
// The patrol (orchestrator.yml: schedule, push to main, dispatch) reads every open run and asks this module what to do
// now. All patrol timers live here, in one table, and every decision is a pure function of (state, facts, now) — no
// GitHub calls, no clock reads — so each rule has a test that makes it fire and one that keeps it quiet.
// main.mjs gathers only the facts `needs()` names, then runs the returned actions through its existing handlers.
// Events still do the real work; the patrol only catches what an event missed.
import { planState } from "./markers.mjs";   // 2.159.0 표식 한 곳(의존 없는 잎 모듈이라 core와 순환 없음)

/** 2.100.6: PM 진단(pm-unblock·순찰 R15)을 부르지 않고 사람이 판단하는 중단 종류 — 세 곳(block·R15·decideUnblock)이 이 한 목록만 본다. */
export const HUMAN_BLOCK_KINDS = ["final", "branch", "plan", "start", "ask"];   // 2.100.9: plan — 사람이 고친 계획 형식이 깨짐. 2.226.0: start — 시작이 하루 세 번 끊김. 2.263.0: ask — 부탁이 두 가지로 읽히거나 위험한 일이 들어 있어 합치기 전에 사용자에게 물음

/** 순찰 타이머(분). 엔진 안에서 '몇 분 지났으면'을 정하는 곳은 여기 한 곳뿐(점검: reconcile.test.mjs). */
export const TIMERS = Object.freeze({
  codexSilentMin: 40,     // R3: Codex 직접 검수를 요청했는데 결과가 없음 → 한 번 더 요청
  codexAppWaitMin: 15,    // 2.93.2: Codex 앱 검수가 도는 중(진행 중 표식·👀·막 열린 최종 PR)이면 Claude PASS·최종 PR 반영을 이만큼까지 기다림
  samePhotosWaitMin: 5,   // 2.217.0: 최종 PR 사진 묶음이 올라오기를 이만큼 기다린 뒤 사진 확인을 부탁(main 사진이 있을 때만)
  codexNoLoginMin: 180,   // 2.93.2: 직접 Codex 검수가 '로그인 없음'이면 이만큼 Codex를 건너뛰고 바로 Claude, 지나면 다시 Codex 시도
  reviewIdleMin: 120,     // R2·R4: 검수 중인데 판정이 없음 → 중단
  recoverMergedMin: 10,   // R14: 스텝 PR이 합쳐졌는데 상태가 '검수 중' → 저장이 빠진 것, 통과 마무리
  workPushedMin: 10,      // R6·R7: 구현을 맡긴 뒤 실행이 없음 → 올린 작업 회수, 결과 없이 끝났으면 한 번 더
  workIdleMin: 75,        // R8: 구현·수정 결과가 없음 → 회수 또는 중단
  finalSyncMin: 15,       // R11: 최종 PR main 합치기 결과가 없음 → Claude가 풀거나 중단
  draftWaitMin: 20,       // 2.253.0: 구현 준비가 아직 쓰는 중인 초안을 기다리는 시간(draft.mjs) — 남은 시간은 처음부터 다시 쓰는 시간보다 언제나 짧다
  draftStaleMin: 25,      // 2.253.0: 이보다 오래된 '쓰는 중' 초안은 끊긴 것
  draftKeepMin: 180,      // 2.253.0: 다 쓴 초안을 이어 쓸 수 있는 시간 — 넘으면 취소하고 다시 쓴 계획 등이 옛 초안을 줍지 않게 버림
  parkMin: 30,            // P: 중단된 run이 이만큼 지나면 사람 판단 대기 — 다른 일을 막지 않음
  pmCodexWaitMin: 30,     // pm-merge: PM PR 새 커밋에 @codex review를 부른 뒤 답이 없으면 Claude 대체 검수 (2.22.0에 표로)
  pmCodexSilentMin: 10,   // pm-merge(2.119.0): Codex 앱이 이 PR에 글을 한 번도 안 남겼으면(PR 알림을 못 받음) 30분 대신 이만큼 뒤 Claude 대체 검수
  pmReviewRetryMin: 90,   // pm-merge: Claude 대체 검수를 요청했는데 판정이 없으면 다시 요청 (2.22.0에 표로)
  replacedPrMin: 1440,   // 2.199.0 pm-merge: 합치지 않고 닫은 지 이만큼 안 지난 PM PR만 새 PR이 이어받은 것으로 볼 수 있음(본문에 적은 번호는 상관없음)
  repeatWindowMin: 1440,  // 반복 중단 알림(2.25.0): 이 시간 안에 같은 이유로 두 번 멈추면 orch:alert, 자동 새 계획 멈춤
  planIdleMin: 120,       // G7(2.63.0): 시작 전 자동 계획이 이만큼 아무 변화 없으면 감사·수정·시작을 다시 부름
  planStaleMin: 1440,     // G7: 이만큼 멈춘 자동 계획은 내용이 낡았을 수 있어 닫고 새로 씀
  planOldMin: 10080,      // G7(2.237.0): 사람이 쓴 계획은 이만큼(7일) 그대로면 놓아 둔 것 — 다시 부르지 않음(주간 잠금이 풀린 뒤까지는 봄)
  planReviseFailMin: 20,  // G7(2.82.1): PM 자동 수정이 고친 계획을 쓰지 못한 계획은 다시 불러도 같은 결과 — 순찰 한 번 뒤 닫고 새로 씀
  planRunFailMin: 15,     // G7(2.156.0): 마지막 감사·수정 실행이 실패·취소·건너뜀(잠금 등)이면 120분 대신 이만큼 뒤 다시 부름(순찰 한 번 뒤)
  planRunLookbackMin: 60, // G7(2.156.0): 그 실행을 찾을 때 마지막 감사(없으면 계획을 만든 때)보다 이만큼 앞부터 본다(이벤트 실행이 바뀐 시각보다 먼저 만들어질 수 있음)
  planQuickWindowMin: 1440, // G7(2.156.0): 빠른 다시 부르기 횟수를 세는 창(하루)
  askCoolMin: 10,         // G14(2.250.0): 부탁(orch:ask)의 계획 쓰기가 결과 없이 끝난 뒤 다시 쓰기까지
  missedGoMin: 10,        // G10(2.139.0): orch:go가 붙은 채 이만큼 그대로면 시작 이벤트를 놓친 것 — 순찰이 대신 시작
  cancelWaitMin: 60,      // G13(2.238.0): 끝난 계획의 재시작에 붙은 orch:cancel은 취소 실행이 처리하게 이만큼 기다림
  labelRepairMaxMin: 1440, // G12: 상태를 저장한 지 하루가 넘은 '도는 중' run에는 orch:run을 붙이지 않음(사람이 일부러 떼어 둔 것일 수 있음)
  labelRepairMin: 10,     // G12(2.212.0): Issue가 이만큼 그대로인데 상태와 라벨이 어긋나 있으면 라벨 쓰기가 빠진 것(막 바뀐 것은 이벤트 실행이 쓰는 중일 수 있음)
  outsideWindowMin: 1440, // G11(2.141.0): 엔진 밖 PR은 순찰마다 지난 하루를 본다(순찰이 몇 시간 빠져도 놓치지 않게)
  mergeRefusedMin: 30,    // pm-merge(2.219.0): 필수 검사가 '아직'이라 합치기를 거절당한 PR을 이만큼은 말없이 기다림
  outsideCloseMin: 4320,  // G11(2.204.0): 적힌 PR이 모두 끝나고 3일 동안 새로 적힌 것이 없으면 알림을 닫음
  patrolJudgeMin: 120,    // 2.204.0: 일시정지가 풀린 지 이만큼 안 됐으면 순찰이 적다고 말하지 않음(건강검진·주간 회고, pause-log.mjs)
  screenPhotoWaitMin: 45, // 2.189.0: 화면 확인 부탁 뒤 사진 묶음이 이만큼 안 올라오면(올리는 중 그대로) 확인 대기로 main 합치기를 미루지 않음
});
/** G7: 멈춘 자동 계획을 다시 부르는 횟수. 넘으면 닫고 새 계획(plan-next)에 맡긴다. */
export const PLAN_RETRY_MAX = 2;
export const STALE_PLAN_MARK = "<!-- orch-stale-plan:v1 -->";
/** G7(2.156.0): 실패·건너뜀 뒤 빠른 다시 부르기 — 엔진 계획은 하루에 이만큼까지(넘으면 한 번 알리고 120분 규칙으로), 사람 계획은 감사 한 번에 이만큼까지(넘으면 한 번 알리고 끝, 2.237.0). 표시는 G7 횟수(STALE_PLAN_MARK)와 따로 센다. */
export const PLAN_QUICK_MAX = 3;
export const PLAN_QUICK_MARK = "<!-- orch-plan-quick:v1 -->";
export const PLAN_QUICK_CAP_MARK = "<!-- orch-plan-quick-cap:v1 -->";

export const minutesSince = (iso, nowMs = Date.now()) => (iso ? (nowMs - Date.parse(iso)) / 60000 : Infinity);

/**
 * 규칙 표. ORCH_MANUAL의 순찰 표와 같은 id를 쓴다(점검: 모든 id가 설명서 표에 있음).
 * when/then은 사람이 읽는 설명, 판단은 아래 함수들이 한다.
 */
export const RULES = Object.freeze([
  { id: "R1", status: "reviewing", when: "검수 중인 PR이 있음", then: "PR을 다시 판정(놓친 CI·검수 이벤트 보충)" },
  { id: "R2", status: "reviewing", when: `판정할 수 없는 상태로 ${TIMERS.reviewIdleMin}분`, then: "중단" },
  { id: "R3", status: "reviewing", when: `Codex 직접 검수 요청 뒤 ${TIMERS.codexSilentMin}분 결과 없음(커밋당 한 번)`, then: "Codex 검수 다시 요청" },
  { id: "R4", status: "reviewing", when: `검수 판정 없이 ${TIMERS.reviewIdleMin}분`, then: "중단" },
  { id: "R5", status: "implementing·fixing", when: "스위치·한도로 보류됨", then: "다시 맡기기(한도가 안 풀렸거나 꺼져 있으면 계속 보류)" },
  { id: "R6", status: "implementing", when: `맡긴 지 ${TIMERS.workPushedMin}분, 실행 중인 작업 없음`, then: "브랜치에 올라온 작업이 있으면 회수" },
  { id: "R7", status: "implementing·fixing", when: `R6에서 회수할 것이 없고 이번 요청의 실행이 결과 없이 끝남(구현) 또는 아예 시작되지 않음(구현·수정)(한 번)`, then: "한 번 더 맡기기" },
  { id: "R8", status: "implementing·fixing", when: `맡긴 지 ${TIMERS.workIdleMin}분, 실행 중인 작업 없음`, then: "회수, 없으면 중단" },
  { id: "R9", status: "awaiting_merge", when: "자동 모드가 켜졌고 최종 PR이 열려 있음", then: "자동 반영 경로(finalizing)로" },
  { id: "R10", status: "finalizing·rechecking", when: "최종 PR이 열려 있음", then: "최종 PR 다시 판정" },
  { id: "R11", status: "awaiting_merge", when: `최종 PR이 main과 충돌(정리 결과 없이 ${TIMERS.finalSyncMin}분이면 Claude 정리 또는 중단)`, then: "main 합치기" },
  { id: "R12", status: "awaiting_merge·finalizing", when: "최종 PR이 반영됨", then: "완료" },
  { id: "R13", status: "awaiting_merge·finalizing", when: "최종 PR이 반영 없이 닫힘", then: "취소" },
  { id: "R14", status: "reviewing", when: `스텝 PR이 합쳐졌는데 ${TIMERS.recoverMergedMin}분째 '검수 중'`, then: "통과 마무리(다음 스텝으로)" },
  { id: "R15", status: "blocked", when: "중단 때 관문(일시정지·자동 모드)이 닫혔거나 진단할 AI가 모두 사용량 한도라(2.214.0) PM 진단을 못 불렀고 지금은 열림(중단당 한 번)", then: "PM 진단(pm-unblock) 부르기" },
  { id: "L1", status: "레인", when: "병렬 run(2.23.0)인데 진행 중인 레인이 없고 끝나지도 않음", then: "다음 스텝 시작 또는 최종 PR" },
  { id: "L2", status: "implementing", when: `모든 스텝이 통과했는데 최종 PR이 ${TIMERS.recoverMergedMin}분째 없음(2.259.1)`, then: `최종 PR 열기(그새 스텝이 늘었으면 그 스텝부터), ${TIMERS.workIdleMin}분 넘게 못 열면 이유를 적고 중단` },
  { id: "P", status: "blocked", when: `중단된 지 ${TIMERS.parkMin}분`, then: "사람 판단 대기 — 다음 계획·순찰을 막지 않음" },
  { id: "G1", status: "-", when: "자동 모드, 진행 중인 run 없음 — 또는 진행 중이어도 기다리는 계획(시안·코드)이 있음(2.191.1)", then: "기다리던 계획 시작(진행 중이면 시안과, 진행 중인 run과 경로가 안 겹치고 상한 안인 코드 계획만)" },
  { id: "G2", status: "-", when: "자동 모드, 진행 중인 run과 열린 계획 없음", then: "다음 계획 쓰기(plan-next)" },
  { id: "G3", status: "-", when: "열린 PM PR(orch:pm)이 있음", then: "pm-merge 실행(놓친 CI·검수 이벤트 보충, 예전 매시 cron 대신)" },
  { id: "G4", status: "-", when: "순찰마다, BOT_PAT이 있으면(2.23.2)", then: "BOT_PAT 쓰기 권한·만료(14일 전) 점검, 문제면 orch:token Issue 하나, 고치면 닫음" },
  { id: "G5", status: "-", when: "순찰마다, BOT_PAT이 있으면(2.23.7)", then: "빠진 설정 점검(허브 등록부에 없음·Secret·main 보호 규칙·엔진 라벨), 라벨은 만들고 나머지는 고칠 곳 링크와 함께 orch:setup Issue 하나, 고치면 닫음" },
  { id: "G6", status: "-", when: "허브에서만, 일시정지가 아니면(2.26.0)", then: "순찰 지킴이(keeper.yml)가 돌거나 기다리는 중이 아니면 띄움" },
  { id: "G7", status: "-", when: `자동 모드(일시정지가 아닐 때), 시작 전 자동 계획([plan])이 ${TIMERS.planIdleMin}분째 변화 없음(2.63.0). 마지막 감사·수정 실행이 실패·취소·건너뜀이면 ${TIMERS.planRunFailMin}분(2.156.0, 2.237.0부터 사람이 쓴 계획도 — 다시 부르기만 하고 닫지 않음)`, then: `마지막 감사대로 다시 부름(감사·수정·시작, ${PLAN_RETRY_MAX}번까지). 실패·건너뜀 뒤 빠른 다시 부르기는 하루 ${PLAN_QUICK_MAX}번까지(넘으면 한 번 알리고 ${TIMERS.planIdleMin}분 규칙). 사람이 쓴 계획은(orch:go가 붙은 적 없을 때만) 이 다시 부르기만, 감사 한 번에 ${PLAN_QUICK_MAX}번까지(넘으면 한 번 알리고 끝, ${TIMERS.planOldMin / 1440}일 넘게 그대로면 안 봄). 수정까지 끝나고 시작 라벨만 못 붙였으면 orch:go만 붙임(2.237.0). 그래도 멈추거나 ${TIMERS.planStaleMin / 60}시간 넘으면 닫고 다음 계획 쓰기. PM 자동 수정이 고친 계획을 쓰지 못했으면 ${TIMERS.planReviseFailMin}분 뒤 바로 닫음(2.82.1). 미리 쓴 계획(2.221.0)은 앞 계획이 취소·멈춤이면 바로 닫음` },
  { id: "G8", status: "-", when: "열린 반복 알림(orch:alert)에 적힌 run이 모두 끝까지 통과(orch:done)(2.88.0). 취소가 섞였으면 그 뒤 다른 run 2개가 통과하고 같은 이유로 멈춘 run이 없을 때(2.207.0)", then: "알림을 닫음(원인이 고쳐진 것 — 같은 이유로 또 멈추면 다시 열림)" },
  { id: "G10", status: "-", when: `순찰마다, 일시정지·주간 잠금이 아니면: 열린 [plan]에 소유자가 붙인 orch:go가 ${TIMERS.missedGoMin}분째 그대로(2.139.0). orch:cancel도 있으면 취소에 맡기되, 이미 끝난 취소의 덜 뗀 라벨이면 시작(2.259.1)`, then: "시작 이벤트(라벨 붙임)를 처리할 실행이 엔진 내려받기 403 등으로 실패한 것 — 순찰이 대신 시작(자동 모드와 무관, 사람이 붙인 라벨도)" },
  { id: "G13", status: "-", when: `순찰마다, 일시정지·주간 잠금이 아니면: 열린 계획에 orch:starting('시작 중' 표시)이 ${TIMERS.missedGoMin}분째 그대로(2.226.0)`, then: `시작하다 끊긴 것 — orch:go를 다시 붙임(하루 3번까지, 그 뒤엔 이유를 적고 멈춤). 그 뒤 상태가 저장됐거나 orch:cancel(이미 끝난 취소의 덜 뗀 라벨은 빼고, 2.259.1)·orch:go·orch:wait가 있거나 닫았다 다시 연 계획이면 표시만 뗌(끝났던 계획의 재시작에 붙은 orch:cancel은 ${TIMERS.cancelWaitMin}분까지 취소 실행에 맡김, 2.238.0)` },
  { id: "G14", status: "-", when: "순찰마다, 일시정지·주간 잠금이 아니면: 쉬는 중이 아닌 부탁(orch:ask)이 남아 있음(2.250.0)", then: "그 부탁의 계획 쓰기(plan-next)" },
  { id: "G11", status: "-", when: "순찰마다, BOT_PAT이 있으면: 지난 하루 열렸거나 반영된 PR 중 갈래가 orch/도 아니고 orch:pm 라벨도 없는 것(봇 제외)(2.141.0)", then: "[엔진 밖 작업] Issue(orch:outside) 하나에 적고, 열린 것은 orch:pm을 붙여 pm-merge 규칙(재발 방지·CI·검수·화면 시안)을 따르게 함. 적힌 PR이 모두 끝나고 3일 동안 새로 없으면 닫음(2.204.0)" },
  { id: "G12", status: "-", when: `순찰마다: 열린 계획의 상태와 라벨이 ${TIMERS.labelRepairMin}분째 어긋남(멈춤인데 orch:blocked 없음, 도는 중인데 orch:run이 없거나 orch:blocked·orch:done이 남음 — 둘은 상태가 저장된 지 ${TIMERS.labelRepairMaxMin / 60}시간 안이거나 orch:run이 남은 멈춤. 완료인데 orch:run이 남음, 취소인데 orch:run·orch:blocked·orch:cancel이 남음 — 닫힌 계획은 orch:run·orch:cancel이 남은 것만, 열린 계획에 orch:go·orch:wait·orch:starting이 있으면 다시 시작하는 중이라 그대로)(2.212.0)`, then: "라벨을 상태에 맞추고, 완료면 닫기와 다음 계획까지, 취소면 PR·AI·자동 계획 정리까지 마저 함" },
  { id: "G9", status: "-", when: "순찰마다, BOT_PAT이 있으면: 끝난 계획(닫힘·orch:done)인데 본문 진행 표시가 '완료'가 아니거나(2.97.0) 진행 칸이 빈 채(2.98.4)", then: "본문 진행 표시를 '완료'로 맞추고 남은 진행·중단 라벨을 뗌(ai-teaching #190처럼 '중단'이 남아 상황판이 멈춘 계획으로 보이던 것)" },
]);

/** 진행 상태 묶음: 구현·수정 중 / 최종 PR 합치기를 기다림 / 끝남(취소·완료). */
export const WORK = ["implementing", "fixing"], MERGING = ["awaiting_merge", "finalizing"], ENDED = ["cancelled", "done"];
const FINAL = ["awaiting_merge", "finalizing", "rechecking"];

/**
 * 이 run을 판단하려면 무엇을 읽어야 하나. main.mjs는 여기 적힌 것만 GitHub에서 읽는다.
 * review: 검수 중 PR 다시 판정(R1 — 판정 자체가 할 일), workBusy: 이 run의 구현 실행이 돌고 있나,
 * workEnded: 이번 요청의 실행이 모두 끝났나, workMissing: 아예 없나(R7), finalPr: 최종 PR 상태.
 */
export function needs(st, nowMs = Date.now()) {
  if (!st) return [];
  if (st.status === "reviewing" && st.pr) return ["review"];
  if (WORK.includes(st.status) && !st.held) {
    const waited = minutesSince(st.requestedAt, nowMs);
    const out = [];
    if (waited > TIMERS.workPushedMin) out.push("workBusy");
    if (waited > TIMERS.workPushedMin && !st.redispatchedAt && planRunsSince(st.requestedAt)) out.push("workEnded");   // 맡긴 시각을 모르면 셀 수 없음(R8만)
    return out;
  }
  if (FINAL.includes(st.status) && st.finalPr) return ["finalPr"];
  return [];
}

/**
 * 순찰이 이 run에 할 일. 차례로 실행하고, 앞 행동이 처리했다고(true) 하면 거기서 멈춘다.
 * facts.review: null(판정 불가) | { held, fallback, codexResult, head, url } — R1 판정 뒤 다시 읽은 상태(st)와 함께.
 * facts.workBusy·workEnded·workMissing: boolean. facts.finalPr: null | { open, merged }.
 * personHeld: 사람이 멈춰 둔 계획(2.265.0) — 사람이 최종 PR을 합치거나 닫은 것만 적는다.
 * @returns {{rule: string, act: string, [k: string]: any}[]}
 */
export function reconcile(st, facts = {}, { auto = false, unblockOpen = false, nowMs = Date.now(), personHeld: held = false } = {}) {
  if (!st) return [];
  if (held) return reconcile(st, facts, { nowMs }).filter((a) => HELD_ACTS.includes(a.act));   // 2.265.0
  const acts = [];

  // R15: 2.21.0부터 중단 시각(blockedAt)이 있는 run만 — 예전에 중단된 run을 업그레이드 뒤 한꺼번에 깨우지 않는다.
  if (st.status === "blocked") {
    if (unblockOpen && st.blockedAt && !st.unblockAt && !HUMAN_BLOCK_KINDS.includes(st.blockKind)) acts.push({ rule: "R15", act: "pmUnblock" });
    return acts;
  }

  if (st.status === "reviewing" && st.pr) {
    const idle = minutesSince(st.updatedAt, nowMs) > TIMERS.reviewIdleMin;
    const r = facts.review;
    if (!r) {
      if (idle) acts.push({ rule: "R2", act: "block", kind: "review", reason: `${TIMERS.reviewIdleMin}분 동안 검수 중인 PR #${st.pr}을 판정할 수 없습니다.` });
      return acts;
    }
    if (r.held) return acts;
    const nudged = st.nudged ?? [];
    if (!r.fallback && r.codexResult === "none" && st.codexReviewFor === r.head
        && minutesSince(st.reviewRequestedAt, nowMs) > TIMERS.codexSilentMin && !nudged.includes(r.head)) {
      acts.push({ rule: "R3", act: "nudgeCodex", head: r.head });
      return acts;
    }
    if (idle) acts.push({ rule: "R4", act: "block", kind: "review", url: r.url ?? null, reason: `${TIMERS.reviewIdleMin}분 동안 Codex/CI 판정이 없습니다.` });
    return acts;
  }

  if (WORK.includes(st.status)) {
    if (st.held) {
      acts.push({ rule: "R5", act: "dispatch", mode: st.held.mode === "fix" || st.status === "fixing" ? "fix" : "implement" });
      return acts;
    }
    const waited = minutesSince(st.requestedAt, nowMs);
    if (facts.workBusy) return acts;
    let recovering = false;
    if (st.status === "implementing" && waited > TIMERS.workPushedMin) {
      acts.push({ rule: "R6", act: "recoverPushed" });
      recovering = true;
    }
    // 2.212.0: 시작 요청이 실패해 실행이 아예 없으면(workMissing) 수정도 다시 맡긴다. 수정 실행이 있었으면 고친 커밋이 올라갔을 수 있어 또 맡기지 않는다
    if (waited > TIMERS.workPushedMin && !st.redispatchedAt && (facts.workMissing || (facts.workEnded && st.status === "implementing"))) acts.push({ rule: "R7", act: "redispatch" });
    if (waited > TIMERS.workIdleMin) {
      if (!recovering) acts.push({ rule: "R8", act: "recoverPushed" });
      acts.push({ rule: "R8", act: "block", kind: "work", reason: `Claude 작업이 ${Math.round(waited)}분째 결과가 없습니다.` });
    }
    return acts;
  }

  if (FINAL.includes(st.status) && st.finalPr) {
    const pr = facts.finalPr;
    const open = !!pr?.open && !pr?.merged;
    if (st.status === "awaiting_merge" && auto && open) return [{ rule: "R9", act: "autoFinal" }];
    if (["finalizing", "rechecking"].includes(st.status) && pr?.open) return [{ rule: "R10", act: "evaluateFinal" }];
    if (st.status === "awaiting_merge" && open) acts.push({ rule: "R11", act: "finalConflict" });
    if (MERGING.includes(st.status)) {
      if (pr?.merged) acts.push({ rule: "R12", act: "finish" });
      else if (pr && !pr.open) acts.push({ rule: "R13", act: "cancelFinal" });
    }
    return acts;
  }
  return acts;
}

/**
 * 순찰 보충: 이벤트가 했어야 할 일을 순찰이 대신 이어 간 행동(R1 다시 판정으로 상태가 바뀐 것은 main.mjs가 함께 센다).
 * 엔진은 이때 '🩺 순찰 보충' 로그를 남기고 주간 회고가 patrol_catch로 센다 — 즉시 깨우기(S5)가 새는 곳을 보이게(2.22.0).
 */
export const CATCH_ACTS = Object.freeze(["recoverPushed", "redispatch", "finish", "cancelFinal"]);

/** R14: 합쳐진 스텝 PR을 순찰이 마무리해도 되나(막 합쳐진 PR은 이벤트 실행이 처리 중일 수 있음). */
export const recoverMergedDue = (mergedAt, nowMs = Date.now()) => minutesSince(mergedAt, nowMs) >= TIMERS.recoverMergedMin;

/** 2.189.0: 화면 확인 부탁 뒤 사진을 더 기다리지 않아도 되나(부탁 시각을 모르면 기다리지 않음). */
export const screenPhotosOverdue = (askAt, nowMs = Date.now()) => !Number.isFinite(Date.parse(askAt ?? "")) || minutesSince(askAt, nowMs) >= TIMERS.screenPhotoWaitMin;

/** R11: 최종 PR main 합치기 결과를 더 기다리지 않아도 되나. */
export const finalSyncOverdue = (syncAt, nowMs = Date.now()) => minutesSince(syncAt, nowMs) > TIMERS.finalSyncMin;

/** P: 중단된 run이 사람 판단 대기로 넘어갔나(blockedAt이 없던 예전 run은 updatedAt). */
export const parkedSince = (st, nowMs = Date.now()) => minutesSince(st?.blockedAt ?? st?.updatedAt, nowMs) >= TIMERS.parkMin;

/**
 * L1(2.23.0): 병렬 run(`st.lanes`가 있음)인데 진행 중인 레인이 하나도 없고 run이 끝나거나 멈추지도 않았으면
 * 다음 스텝을 열거나 최종 PR로 넘어가야 한다(레인 통과와 다음 스텝 시작 사이에서 실행이 끊긴 경우).
 */
export const LANE_HALTED = ["blocked", "cancelled", "done", "finalizing", "awaiting_merge", "rechecking"];
export function laneIdle(st) {
  return !!st?.lanes && typeof st.lanes === "object" && !Object.keys(st.lanes).length && !LANE_HALTED.includes(st.status);
}

/**
 * L2(2.259.1): 모든 스텝이 통과했는데 최종 PR을 열기 전에 실행이 끊겼나. 동시 실행 계획은 레인을 비우고 '구현 중'으로 저장한 뒤 최종 PR을 연다 —
 * 그 사이에 끊기면 R6이 이미 합친 마지막 스텝의 갈래로 PR을 또 열어 검수를 한 번 더 했다(한 자리씩 죽여 보는 시험이 찾음).
 */
export const finalLeft = (st, plan) => passedNext(st, plan) === "final";
/** 지금 스텝이 이미 통과한 계획이 이어 갈 곳: "final"(모두 통과 — 최종 PR) | 다음 스텝 번호(최종 PR을 못 연 사이 사람이 스텝을 더함) | null(해당 없음). 순찰(L2)과 재개가 같이 쓴다. */
export function passedNext(st, plan) {
  if (st?.status !== "implementing" || st.pr || st.finalPr || (st.lanes && typeof st.lanes === "object") || !plan?.steps?.length) return null;
  const left = plan.steps.find((s) => !st.passed?.[s.id]);
  return !left ? "final" : st.passed?.[st.step] ? left.id : null;
}

/**
 * 저장소 전체 규칙(G1·G2). active: 사람 판단 대기가 아닌 진행 중 run이 있음.
 * G2(planNext)는 G1 뒤에 열린 계획을 다시 읽어 planOpen()이 false일 때만 plan-next를 부른다.
 */
export function reconcileRepo({ auto = false, active = false, pmPrs = 0, hasToken = false, hub = false, gated = false, alertOpen = false, goLeft = 0, cutLeft = 0, watchOutside = false, askLeft = false, mockupWaiting = 0, codeWaiting = 0 } = {}) {
  const acts = auto && !active ? [{ rule: "G1", act: "startWaiting" }, { rule: "G2", act: "planNext" }] : [];
  // 2.163.0: 화면 시안은 차례에 끼지 않으므로, 다른 run이 돌고 있어도 기다리는 시안(2.163.0 전 엔진이 줄 세운 것)이 있으면 시작한다.
  // 2.191.1(#892 검수 참고): 기다리는 코드 계획도 — startWaiting이 진행 중인 run과 경로가 안 겹치고 상한 안인 것만 시작하고(blockingRuns)
  // 나머지는 계속 기다리게 한다. 전에는 시작 잠금을 못 얻어 미뤄졌거나 겹치던 run이 사람 판단 대기로 빠진 뒤에도 남은 run이 끝날 때까지 기다렸다.
  if (auto && active && (mockupWaiting > 0 || codeWaiting > 0)) acts.push({ rule: "G1", act: "startWaiting" });
  if (pmPrs > 0) acts.push({ rule: "G3", act: "pmMerge" });
  // G9(2.97.0): 끝난 계획(닫힘·orch:done)의 본문 진행 표시를 '완료'로 맞춘다. Issue를 쓰므로 토큰이 있을 때, 자동 모드·일시정지와 무관하게.
  if (hasToken) acts.push({ rule: "G4", act: "tokenCheck" }, { rule: "G5", act: "setupCheck" }, { rule: "G9", act: "doneBoards" });
  if (hub) acts.push({ rule: "G6", act: "keeperCheck" });
  // run이 돌고 있어도 본다(멈춘 계획은 run과 무관하게 다음 계획을 막음). 일시정지·주간 잠금(gated)이면 감사가 건너뛰어
  // 진행이 생길 수 없으니 아무것도 안 함 — 안 그러면 사람 없이 닫기·새 계획 쓰기가 6시간마다 되풀이됨(2.63.0 검수 지적).
  if (auto && !gated) acts.push({ rule: "G7", act: "stalePlans" });
  // G8(2.88.0): 열린 반복 알림의 원인 run이 모두 끝났으면 닫는다. 자동 모드와 무관(사람이 돌린 run이 고쳐도 닫힘).
  if (alertOpen) acts.push({ rule: "G8", act: "alertSettle" });
  // G10(2.139.0): orch:go를 받아 시작할 실행이 실패하면 아무도 다시 부르지 않았다. 일시정지·주간 잠금이면 시작해도 멈추므로 건너뜀.
  // goLeft = orch:go가 붙은 열린 계획 수(오래됐는지·누가 붙였는지는 missedGo가 하나씩 판단).
  if (goLeft > 0 && !gated) acts.push({ rule: "G10", act: "missedGo" });
  if (cutLeft > 0 && !gated) acts.push({ rule: "G13", act: "cutStarts" });   // 2.226.0
  if (askLeft && !gated) acts.push({ rule: "G14", act: "askPlan" });   // 2.250.0: 시킨 일이라 자동 모드·진행 중인 run과 무관
  // G11(2.141.0): 엔진을 거치지 않은 PR을 찾아 알린다(Issue·라벨을 쓰므로 토큰이 있을 때, 일시정지와 무관 — 알리기만 함).
  if (watchOutside && hasToken) acts.push({ rule: "G11", act: "outsideWork" });
  return acts;
}

/** 2.226.0 G13 표시 댓글·하루 상한(원인이 그대로면 끝없이 다시 시작하지 않게). */
export const CUT_START_MARK = "<!-- orch-cut-start:v1 -->", CUT_START_MAX = 3;
/**
 * G13(2.226.0): orch:starting이 남은 계획을 어떻게 할까. start()는 orch:go를 떼기 전에 이 라벨을 붙이고 끝나면 떼므로, 남아 있으면 시작하다 끊긴 것이다.
 * "again"(다시 시작) | "clear"(표시만 뗌) | "stop"(하루 상한 — 이유를 적고 멈춤) | null(아직·다음에)
 */
export function cutStart({ issue, state = null, events, comments, owner, nowMs = Date.now() }) {
  const labels = labelNames(issue);
  if (issue?.state !== "open" || !labels.includes("orch:starting")) return null;
  if (!Date.parse(issue.updated_at) || minutesSince(issue.updated_at, nowMs) < TIMERS.missedGoMin) return null;   // 지금 시작하는 중일 수 있음(읽을 수 없는 시각도)
  const at = (events ?? []).findLastIndex((e) => e?.event === "labeled" && e.label?.name === "orch:starting"), ev = events?.[at];
  if (issue.user?.login !== owner || (ev && ev.actor?.login !== owner)) return "clear";   // 엔진이 붙인 것이 아님
  if (personHeld(issue)) return "clear";   // 2.265.0: 사람이 멈춰 둠 — 잇지 않는다
  // 시작은 됐고 표시만 못 뗌. 멈춘 계획은 멈춘 시각으로 — 순찰이 멈춘 채 저장하는 값(unblockAt 등)도 updatedAt을 바꾼다
  const saved = state?.status === "blocked" ? state.blockedAt : state?.updatedAt;
  if (RUNNING.includes(state?.status) || state?.status === "awaiting_merge" || Date.parse(saved) >= Date.parse(ev?.created_at)) return "clear";
  // 2.238.0: 끝난 계획의 재시작 — 취소 실행이 이 표시를 보고 그 시작을 취소하므로 한동안 먼저 떼지 않는다. 그 실행이 실패했으면 전처럼 표시를 뗀다(남겨 두면 이 계획을 기다리는 계획이 영영 시작하지 않음)
  const cancelAt = events?.findLast((e) => e?.event === "labeled" && e.label?.name === "orch:cancel")?.created_at;
  if (labels.includes("orch:cancel") && state?.status === "done" && minutesSince(cancelAt, nowMs) < TIMERS.cancelWaitMin) return null;
  if (["orch:go", "orch:wait"].some((l) => labels.includes(l)) || (labels.includes("orch:cancel") && !spentCancel(state, events))) return "clear";   // 이미 다시 시작될 차례이거나 취소를 붙인 계획 — 그쪽이 정함
  if (ev && events.slice(at).some((e) => e?.event === "closed")) return "clear";   // 닫았다 다시 연 계획은 orch:go를 새로 받아야 시작
  const tries = (comments ?? []).filter((c) => String(c?.body ?? "").includes(CUT_START_MARK) && minutesSince(c.created_at, nowMs) < 24 * 60).length;
  return tries >= CUT_START_MAX ? "stop" : "again";
}

/**
 * G10(2.139.0): 붙인 orch:go를 아무도 처리하지 않았나. start()는 맨 먼저 orch:go를 떼므로, 남아 있으면 시작 이벤트를 받은 실행이
 * 시작 전에 실패한 것이다. 2026-12-19 시험장 #837: 라벨 이벤트 실행이 허브 엔진 내려받기에서 403을 세 번 받아 실패했고,
 * 손으로 부른 순찰도 계획을 집어 가지 않아 라벨을 다시 붙일 때까지 서 있었다(밤이면 아침까지).
 * @param issue    열린 Issue (REST, labels·updated_at 포함)
 * @param owner    엔진 소유자 로그인
 * @param goActor  이 Issue에 orch:go를 마지막으로 붙인 사람(이벤트 목록에서) — 소유자가 아니면 시작하지 않음(start()와 같은 기준)
 */
export function missedGo({ issue, owner, goActor, events = null, nowMs = Date.now() }) {
  if (!issue || issue.pull_request || issue.state !== "open" || !isPlanIssue(issue)) return false;
  if (!owner || issue.user?.login !== owner || goActor !== owner) return false;
  const labels = labelNames(issue);
  if (!labels.includes("orch:go") || (labels.includes("orch:cancel") && !spentCancel(planState(issue.body, issue.number), events))) return false;
  if (!issue.updated_at) return false;
  return minutesSince(issue.updated_at, nowMs) >= TIMERS.missedGoMin;
}

/** 취소된 열린 계획을 다시 시작하려는 표시가 있나 — orch:starting은 시작하다 끊긴 것이라 G13이 먼저 본다(2.259.1). */
export const restarting = (issue) => labelNames(issue).some((l) => ["orch:go", "orch:wait", "orch:starting"].includes(l));

/**
 * 2.259.1: 붙어 있는 orch:cancel이 이미 처리된 취소의 것인가 — 취소를 저장한 뒤 라벨을 떼다 끊겨 남은 것이다. 그 위에 붙인 orch:go는 다시 시작이므로 이 라벨 때문에 미루지 않는다.
 * 취소를 저장한 뒤에 새로 붙은 것과 붙인 때를 모르는 것은 아니다.
 */
export const spentCancel = (st, events) => st?.status === "cancelled"
  && Date.parse((events ?? []).findLast((e) => e?.event === "labeled" && e.label?.name === "orch:cancel")?.created_at) <= Date.parse(st.updatedAt);

/** G12가 orch:run이 있어야 한다고 보는 상태. */
const RUNNING = ["implementing", "fixing", "reviewing", ...FINAL];
/**
 * G12(2.212.0): 상태는 저장됐는데 그 뒤 라벨 쓰기가 빠진 run. 순찰은 라벨로 run을 고르므로 이런 run은 아무도 다시 보지 않고 다음 계획까지 막는다.
 * 소유자가 연 Issue만 본다(공개 저장소: 남이 상태 표식을 흉내 낸 글에 orch:run을 붙이지 않게). 시작·재개·취소를 기다리는 라벨이 있으면 그쪽이 맡는다(취소된 계획에 남은 orch:cancel은 취소를 마저 하되, 열린 글에 go·wait가 있으면 그대로).
 * @returns null | { act: "finish" | "cancel", why } | { act: "labels", add, remove, why }
 */
export function labelRepair(issue, owner, nowMs = Date.now()) {
  if (!issue || issue.pull_request || !owner || issue.user?.login !== owner) return null;
  const st = planState(issue.body, issue.number), names = labelNames(issue), has = (l) => names.includes(l);
  if (!st) return null;
  if (!issue.updated_at || !(minutesSince(issue.updated_at, nowMs) >= TIMERS.labelRepairMin)) return null;   // 읽을 수 없는 시각(NaN)이면 손대지 않는다
  const open = issue.state === "open";
  if (!open && !((has("orch:run") && ENDED.includes(st.status)) || (has("orch:cancel") && st.status === "cancelled"))) return null;   // 닫힌 계획은 끝내다 라벨만 남은 것만
  // 열린 글에 go·wait가 있으면 취소한 계획을 다시 시작하려는 것일 수 있어 손대지 않는다
  if (st.status === "cancelled" && (!open || !restarting(issue)) && ["orch:run", "orch:blocked", "orch:cancel"].some(has)) return { act: "cancel", why: "취소가 덜 끝남" };   // 라벨만 떼면 도는 AI·열린 PR이 남을 수 있어 취소의 남은 일을 처음부터(finishCancel)
  if (has("orch:go") || has("orch:wait") || has("orch:cancel")) return null;
  if (st.status === "done") return has("orch:run") ? { act: "finish", why: "완료했는데 마무리가 안 됨" } : null;   // 다시 연 계획은 orch:run이 없다
  // 하루 넘게 그대로면 사람이 일부러 떼어 둔 것으로 본다. orch:run이 남은 멈춤은 예외 — 사람이 떼었다면 둘 다 없다
  if (!(minutesSince(st.updatedAt, nowMs) <= TIMERS.labelRepairMaxMin) && !(st.status === "blocked" && has("orch:run"))) return null;
  if (st.status === "blocked") return has("orch:blocked") ? null : { act: "labels", add: ["orch:blocked"], remove: [], why: "멈췄는데 orch:blocked가 없음" };
  if (RUNNING.includes(st.status) && (!has("orch:run") || has("orch:blocked") || has("orch:done"))) return { act: "labels", add: ["orch:run"], remove: ["orch:blocked", "orch:done"].filter(has), why: "도는 중인데 라벨이 안 맞음" };
  return null;
}

/**
 * 2.265.0: 사람이 멈춰 둔 계획인가 — 계획 Issue에 붙은 orch:human('사람 확인'). 같은 라벨을 쓰는 '사람 할 일' 목록 Issue는 계획이 아니라 아니다. 계획을 다시 움직이는 모든 길(시작·재개·순찰·PM 진단·감사·맡기기·합치기)이 이 판단 하나를 본다.
 * 엔진이 스스로 멈춘 것은 orch:blocked와 저장된 상태(held·blocked)이고, 엔진은 계획에 이 라벨을 붙이지도 떼지도 않는다(person-hold.test가 지킴) — 그래서 이 라벨만으로 사람이 멈춘 것을 안다.
 * 붙인 계정으로는 가를 수 없다: 엔진·PM AI도 소유자 토큰으로 라벨을 쓴다. 사람이 다시 시켰다 = 이 라벨을 뗐다.
 * 계기: 12-25 00:03 퀀트 #748 — 사람이 세워 둔 계획을 한도가 풀리자 순찰(R15)이 PM 진단에 넘겼고, PM이 orch:go를 붙여 main까지 갔다.
 */
export const HUMAN_LABEL = "orch:human";
export const personHeld = (issue) => !!issue && !issue.pull_request && labelNames(issue).includes(HUMAN_LABEL) && isPlanLike(issue);
/** 제목이 [plan]이거나, 제목과 상관없이 본문에 엔진 상태나 계획 블록이 있음(엔진은 그런 Issue도 orch:go로 시작한다). */
const isPlanLike = (issue) => isPlanIssue(issue) || !!planState(issue.body, issue.number) || /```json[^\n]*\n[\s\S]*?"steps"\s*:/.test(issue.body ?? "");
export const HELD_WHY = "사람이 멈춰 둔 계획(`orch:human`)", HELD_HOW = "다시 시키려면 `orch:human` 라벨을 뗀 뒤 `orch:go`를 붙여 주세요";
/** 같은 라벨을 쓰는 '사람 할 일' 목록 Issue — 멈춰 둔 계획을 목록으로 잘못 골라 본문에 덧쓰지 않게 계획은 뺀다. */
export const humanTodoIssue = (issues) => (issues ?? []).find((i) => !i.pull_request && !personHeld(i)) ?? null;
/** 멈춰 둔 계획에도 하는 순찰 행동: 사람이 최종 PR을 직접 합쳤거나 닫은 것을 적기만 한다. */
const HELD_ACTS = ["finish", "cancelFinal"];

/** 2.95.5: [plan] Issue인가(PR 아님) — 계획 판정은 이것만 쓴다. */
export const isPlanIssue = (i) => !!i && !i.pull_request && String(i.title ?? "").startsWith("[plan]");

/**
 * G2: 다음 계획을 막는 Issue가 있나. 2.95.5: 판정은 core.blocksNextPlan 한 곳 — 여기서 따로 판단하지 않는다
 * (2.95.3·2.95.4 때 같은 판정이 plan-next·순찰 두 곳에 따로 있어 한 곳씩 고쳤음).
 */
export const planOpen = (issues, blocksNextPlan) => (issues ?? []).some((i) => blocksNextPlan(i));

/**
 * 2.106.0: plan-next(다음 계획 쓰기)를 또 부르지 않아도 되나. 계획이 끝나면 완료 처리(finishRun)가 plan-next를 부르고,
 * 29초 뒤 main push로 깬 순찰(G2)이 '열린 계획 없음'을 보고 또 불러 두 번째 실행이 첫 실행 뒤에 6분 줄 섰다(허브 12-18
 * 50276290156·50276366939). 이미 줄 선(시작 전) 실행이 있으면 그 실행이 최신 상태를 읽으니 언제나 안 부른다.
 * 도는 중(in_progress)인 실행은 순찰처럼 '혹시 몰라' 부르는 쪽(running: true)만 안 부른다 — 계획이 막 끝난 쪽은 도는 실행이 옛 상태를
 * 봤을 수 있어 부른다. runs는 GitHub Actions 실행 목록(workflow_runs).
 */
export const PLAN_NEXT_QUEUED = Object.freeze(["queued", "waiting", "requested", "pending"]);
export function planNextBusy(runs, { running = false } = {}) {
  const hit = (runs ?? []).find((r) => PLAN_NEXT_QUEUED.includes(r?.status) || (running && r?.status === "in_progress"));
  return hit ? { busy: true, status: hit.status, id: hit.id ?? null } : { busy: false };
}

/**
 * G7(2.63.0): 시작 전 자동 계획이 멈췄나, 멈췄으면 무엇을 하나.
 * 2026-12-05 ai-teaching #155: 감사가 '수정 필요'를 냈는데 수정(plan-revise) 실행이 취소되어 아무도 다시 부르지 않았고,
 * 열린 [plan]이 6일 동안 plan-next를 막았다("열린 계획이 있음"). 이벤트 하나를 놓쳐도 순찰이 다시 이어 준다.
 * @param issue    열린 Issue (REST)
 * @param reviews  plan-review.previousReviews(comments) — 감사 라운드(오래된 것부터)
 * @param retries  이 계획에 G7이 남긴 표시 댓글 수
 * @param hash     planHash(현재 계획) 또는 계획 형식이 틀렸으면 null
 * @param reviseFailed  마지막 감사 라운드에 PM 자동 수정 표시(소유자가 단 것)가 이미 있는데 계획이 그대로 — 고친 계획을 쓰지 못한 것(2.82.1)
 * @param next     plan-review.autoNext({ review: 마지막 감사, round, auto: true, plan }) 결과(마지막 감사가 현재 본문일 때만 씀)
 * @returns null(손대지 않음) | { act: "review"|"revise"|"go"|"close", final?, reason }
 */
// orch:wait — start()가 orch:go를 떼고 '선행 계획·진행 중 run·경보' 때문에 미뤄 둔 계획. G1이 이어 주므로 G7은 손대지 않는다.
/**
 * 2.160.0: '이미 시작된 계획' 라벨 목록은 여기 한 곳 — 붙어 있으면 계획 감사·감사 지적 반영·G7이 손대지 않는다.
 * 전에는 plan-review·plan-revise·engine-plan-review.yml에 orch:wait 없는 사본이 따로 있었다. core.LABELS와 같은 이름이고
 * (core가 이 파일을 가져오므로 여기서는 글자로 적음), 워크플로 gate 목록과 함께 workflow-labels.test가 지킨다.
 */
export const PLAN_STOP_LABELS = Object.freeze(["orch:go", "orch:starting", "orch:wait", "orch:run", "orch:done", "orch:blocked", "orch:cancel"]);

/** 2.160.0: Issue·PR 라벨 이름 목록(문자열·객체 라벨 둘 다, 이름 없는 라벨은 뺌) — 사본 람다 대신 이것만 쓴다. */
export function labelNames(issue) {
  return (issue?.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name)).filter((n) => typeof n === "string" && n !== "");
}

/** 2.160.0: 시작된 계획이면 그 라벨 이름, 아니면 null. 2.265.0: 사람이 멈춰 둔 계획도 — 감사하거나 고쳐서 시작하지 않는다. */
export function planStopLabel(issue) {
  if (personHeld(issue)) return HUMAN_LABEL;
  return labelNames(issue).find((l) => PLAN_STOP_LABELS.includes(l)) ?? null;
}
/** G7 표시 댓글 수 — 순찰 자신(소유자 토큰)이 단 것만 센다. 남이 표시를 흉내 내 다시 부르기를 다 쓴 것처럼 만들지 못하게. */
export function staleRetries(comments, trusted) {
  if (!trusted) return PLAN_RETRY_MAX;   // 누가 믿을 만한지 모르면 더 부르지 않는다
  return (comments ?? []).filter((c) => c?.user?.login === trusted && String(c.body ?? "").includes(STALE_PLAN_MARK)).length;
}
/** 2.95.3: 본문의 마지막 run 상태가 cancelled인가. 2.159.0: core.readState와 같은 markers.mjs planState(전에는 순환을 피하려 복사). */
/** 상태에 적힌 번호가 이 Issue와 다르면(취소된 계획의 본문을 복사해 만든 새 계획) 취소로 보지 않는다(2.238.0). */
export const cancelledState = (body, issueNo = null) => planState(body, issueNo)?.status === "cancelled";
/** 2.237.0: 자동 모드가 쓴 계획인가. 사람·PM 대화가 쓴 계획은 G7이 닫지 않고, 감사·수정 실행이 실패·건너뜀일 때 다시 부르기만 한다. */
export const engineWritten = (issue, autoMark) => String(issue?.body ?? "").includes(autoMark);
/** G7 공통 거름: 자동·소유자·계획 Issue·시작 전·바뀐 시각이 있으면 멈춘 시간(분), 아니면 null. */
function planIdle({ auto, issue, owner, autoMark, nowMs }) {
  if (!auto || !issue || issue.pull_request || issue.state !== "open") return null;
  if (!owner || issue.user?.login !== owner) return null;   // 공개 저장소: 소유자가 아닌 사람이 표시를 흉내 낸 Issue는 다시 잇지 않는다
  if (!isPlanIssue(issue)) return null;
  if (planStopLabel(issue)) return null;   // 이미 시작됨 — run 규칙(R·P)이 맡음
  if (cancelledState(issue.body, issue.number)) return null;   // 2.95.3: 소유자가 취소한 계획은 되살리지 않는다(감사·시작 다시 부르기 금지)
  if (!issue.updated_at) return null;   // 언제 바뀌었는지 모르면 멈췄다고 보지 않는다
  const idle = minutesSince(issue.updated_at, nowMs);
  return Number.isFinite(idle) ? idle : null;   // 2.156.0: 읽을 수 없는 시각(NaN)도 모르는 것으로 — 전에는 NaN이 모든 '덜 지남' 비교를 빠져나가 멈춘 계획으로 봤다
}

/**
 * G7 싼 판정(댓글 읽기 전): stalePlan이 무엇이든 돌려줄 수 있는 계획이면 true.
 * 가장 짧은 시간 기준(2.82.1 수정 실패 닫기 planReviseFailMin)을 써야 그 길이 막히지 않는다(2.82.1 검수 지적).
 */
export function stalePlanCandidate({ auto, issue, owner, autoMark, nowMs = Date.now() }) {
  const idle = planIdle({ auto, issue, owner, autoMark, nowMs });
  if (idle !== null && idle >= TIMERS.planOldMin && !engineWritten(issue, autoMark)) return false;   // 오래 놓아 둔 사람 계획은 읽지도 않음
  return idle !== null && idle >= Math.min(TIMERS.planIdleMin, TIMERS.planReviseFailMin, TIMERS.planRunFailMin);
}

/**
 * G7(2.156.0): 이 계획의 마지막 감사(plan-review)·수정(plan-revise) 실행이 할 일을 못 하고 끝났나.
 * 허브 #710: plan-revise 실행(50376972155)이 엔진 내려받기 실패로 통째로 실패, #778: plan-review(50568299765)가 주간 사용량
 * 잠금으로 건너뜀 → 둘 다 아무도 다시 부르지 않아 순찰 G7(120분)까지 약 2시간 멈췄다.
 * @param runs  두 워크플로의 실행 목록(REST workflow_runs, display_title "plan-review #N"·"plan-revise #N")
 * @param n     계획 Issue 번호
 * @param act   stalePlan이 정한 다음 일(review|revise|go)
 * @param reviewAt 마지막 감사 댓글 시각(ISO) — 이보다 먼저 끝난 실패는 그 감사로 풀린 것
 * @returns {{ missed: boolean, why?: string, workflow?: string }}
 *  실패(failure·cancelled·timed_out·startup_failure)는 어느 일이든, 성공·건너뜀으로 끝났는데 같은 일이 아직 남았으면(감사 실행 뒤에도
 *  감사 차례, 수정 실행 뒤에도 수정 차례 = 잠금·일시정지·모델 없음으로 건너뜀) 놓친 것. 도는 중·줄 선 실행이 있으면 기다린다.
 */
export const PLAN_RUN_FAILED = Object.freeze(["failure", "cancelled", "timed_out", "startup_failure"]);
const PLAN_RUN_WORKFLOW = Object.freeze({ review: "plan-review", revise: "plan-revise" });
export function planRunMissed(runs, n, act, { only = "plan-review|plan-revise", reviewAt = null } = {}) {
  const re = new RegExp(`^(${only}) #${Number(n)}$`);
  let mine = (runs ?? []).filter((r) => r && re.test(String(r.display_title ?? "")) && Number.isFinite(Date.parse(r.created_at)));
  // 2.237.0: 할 일이 수정·시작이면 감사는 끝난 것 — 그 감사보다 먼저 끝난 실행과, 그 뒤 '이미 감사함'으로 할 일 없이 끝난 plan-review 실행(설명 글만 고쳐도 돎)은
  // 빼고 마지막 실행을 본다. 전에는 이런 실행 하나가 앞의 실패를 가려, 사람 계획이 알림도 없이 끝까지 멈췄다. 감사 뒤에 손으로 다시 돌린(Re-run) 실행은 실패를
  // 성공으로 덮지만 감사만 건너뛰고 끝난 것이라 놓친 것으로 본다.
  const before = (t) => Date.parse(t) < Date.parse(reviewAt), rerun = (r) => r.conclusion === "success" && r.run_attempt > 1 && Date.parse(r.run_started_at) >= Date.parse(reviewAt);
  if (act !== "review") mine = mine.filter((r) => r.status !== "completed" || (!before(r.updated_at) && (PLAN_RUN_FAILED.includes(r.conclusion) || !/^plan-review /.test(r.display_title) || rerun(r))));
  if (!mine.length) return { missed: false };
  const last = mine.reduce((a, b) => (Date.parse(b.created_at) > Date.parse(a.created_at) ? b : a));
  const workflow = re.exec(last.display_title)[1];
  if (last.status !== "completed") return { missed: false, workflow };   // 아직 도는 중·줄 섬 — 그 실행이 이어 준다
  if (PLAN_RUN_FAILED.includes(last.conclusion)) return { missed: true, workflow, why: `실패(${last.conclusion})` };
  if (act !== "review" && workflow === "plan-review") return { missed: true, workflow, why: "다시 돌렸지만 이미 한 감사라 건너뜀" };
  if (PLAN_RUN_WORKFLOW[act] === workflow) return { missed: true, workflow, why: "건너뜀(주간 잠금·일시정지·모델 없음 등)" };
  return { missed: false, workflow };
}
/**
 * 2.252.0: 마지막 감사를 단 바로 그 plan-review 실행이 실패로 끝났나 — 감사한 AI가 이어서 고친 계획은 넣었는데 댓글을 못 단 경우다(engine-plan-review.yml '이어서 고치기 끊김').
 * 그 뒤에 돈 실행의 실패는 감사와 상관없어 세지 않는다.
 */
export const auditFixCut = (runs, n, reviewAt) => { const at = Date.parse(reviewAt); return (runs ?? []).some((r) => r?.display_title === `plan-review #${Number(n)}` && r.status === "completed" && PLAN_RUN_FAILED.includes(r.conclusion) && Date.parse(r.created_at) <= at && Date.parse(r.updated_at) >= at); };
/** 실행을 찾을 시작 시각(ISO) — 준 시각보다 planRunLookbackMin 앞. 시각을 모르면 null(목록 전체). R7도 씀. */
export function planRunsSince(at) {
  const t = Date.parse(at) - TIMERS.planRunLookbackMin * 60000;
  return Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? new Date(t).toISOString() : null;
}
/**
 * G7(2.156.0): 실행을 찾을 시작 시각(ISO) — 마지막 감사 댓글(없으면 계획을 만든 때)보다 planRunLookbackMin 앞, 아무리 멀어도 planOldMin 안. 시각을 모르면 planOldMin 앞.
 * 2.237.0: 전에는 '계획이 바뀐 시각'부터 봤는데, 댓글 하나만 달려도(순찰 자신의 것도) 바뀐 시각이 새로워져 그 전에 실패한 실행이 목록에서 빠졌다.
 */
export function stalePlanRunsSince(issue, comments, nowMs = Date.now()) {
  const old = new Date(nowMs - TIMERS.planOldMin * 60000).toISOString(), at = planRunsSince(lastReviewComment(comments)?.created_at ?? issue?.created_at);
  return at && at > old ? at : old;
}
const lastReviewAt = (list) => list.findLastIndex((c) => c?.user?.type === "Bot" && String(c.body ?? "").startsWith("<!-- orch-plan-review:v1"));
export const lastReviewComment = (comments) => (comments ?? [])[lastReviewAt(comments ?? [])];
/** G7(2.156.0): 하루(planQuickWindowMin) 안에 순찰 자신(소유자)이 단 빠른 다시 부르기 표시 수. 믿을 사람을 모르면 상한으로. */
export function quickRetries(comments, trusted, nowMs = Date.now(), mark = PLAN_QUICK_MARK) {
  if (!trusted) return PLAN_QUICK_MAX;
  // 시각을 모르는 표시는 센다(덜 세면 하루 상한을 넘겨 되풀이될 수 있음).
  return (comments ?? []).filter((c) => c?.user?.login === trusted && String(c.body ?? "").startsWith(mark)
    && !(Number.isFinite(Date.parse(c.created_at)) && minutesSince(c.created_at, nowMs) >= TIMERS.planQuickWindowMin)).length;
}

/**
 * 2.237.0: 사람 계획의 빠른 다시 부르기 수 — 하루 창이 아니라 마지막 감사 뒤에 단 표시를 모두 센다. 순찰의 댓글이 updated_at을 새로 고쳐 '하루 지나면 그만'이
 * 오지 않으므로, 창으로 세면 날마다 3번씩 끝없이 부른다(사람 계획은 닫지 않음). 새 감사가 나오면 다시 0부터.
 */
export function quickSinceReview(comments, trusted, mark = PLAN_QUICK_MARK) {
  if (!trusted) return PLAN_QUICK_MAX;
  const list = comments ?? [];
  return list.slice(lastReviewAt(list) + 1).filter((c) => c?.user?.login === trusted && String(c.body ?? "").startsWith(mark)).length;
}

const START_ONLY = Object.freeze({ act: "go", reason: "계획 수정까지 끝났는데 시작 라벨이 안 붙음" });
export function stalePlan({ auto, issue, owner, autoMark, reviews = [], retries = 0, hash = null, next = null, roundsLeft = true, reviseFailed = false, reviseStart = false, reviewAt = null, runs = [], quick = 0, quickCapNoted = false, gated = false, nowMs = Date.now() }) {
  const idle = planIdle({ auto, issue, owner, autoMark, nowMs });
  if (idle === null) return null;
  // 2.82.1: PM 자동 수정이 이 라운드 지적으로 고친 계획을 쓰지 못했으면(예: 목표가 바뀌어 거절) plan-revise는 '이미 반영함'으로
  // 건너뛰므로, 2시간씩 두 번 다시 불러도 아무 일도 없다(PD #183: 15:23부터 8시간, 허브 #508: 4.5시간 plan-next를 막음). 바로 닫는다.
  const lastR = reviews.at(-1), own = engineWritten(issue, autoMark);
  if (own && !reviseStart && reviseFailed && hash && lastR?.hash === hash && lastR.verdict === "REVISE" && idle >= TIMERS.planReviseFailMin) {
    return { act: "close", reason: "PM 자동 수정이 감사 지적으로 고친 계획을 쓰지 못함(다시 불러도 같은 결과)" };
  }
  // 2.237.0: 사람·PM 대화가 쓴 계획도 자동 모드면 감사 뒤 저절로 고치고 시작한다 — 그 실행이 실패하면 똑같이 다시 부른다(12-24 허브 #965: 수정 실행이
  // GitHub 한도로 실패해 26분 멈춤. 전에는 끝까지 아무도 안 부름). 닫기·120분 규칙은 없음, 7일(planOldMin) 넘게 그대로면 사람이 놓아 둔 것으로 본다.
  if (!own && (idle >= TIMERS.planOldMin || (!reviseStart && reviseFailed && lastR?.hash === hash))) return null;   // 고친 계획을 쓰지 못한 것은 다시 불러도 같은 결과(이유 글이 이미 달림)
  if (idle < TIMERS.planIdleMin || !own) {
    // 2.156.0: 마지막 감사·수정 실행이 실패·건너뜀이면 120분을 기다리지 않는다(스텝 '작업 준비 실패 → 잠깐 뒤 다시 맡김'과 같은 규칙).
    // 닫기는 앞당기지 않는다(120분 규칙 그대로). 잠금·일시정지 중(gated)이면 다시 불러도 또 건너뛰므로 풀린 뒤에 부른다.
    if (gated || !(idle >= TIMERS.planRunFailMin) || retries >= PLAN_RETRY_MAX) return null;
    const a = reviseStart ? START_ONLY : planAct({ reviews, hash, next, roundsLeft });
    // 사람 계획은 닫지 않으므로, 다시 불러도 안 되는 것은 사람에게 한 번 알린다(예: 마지막 라운드에 계획은 고쳤는데 댓글부터 못 단 수정)
    const stuck = a.act === "close" && !own && (planRunMissed(runs, issue.number, "go", { only: "plan-revise", reviewAt }).missed || auditFixCut(runs, issue.number, reviewAt));
    if (a.act === "close" && !stuck) return null;
    if (stuck) return quickCapNoted ? null : { act: "quickCap", reason: `계획을 고친 실행이 실패했고 ${a.reason} — ${hash ? "이대로 시작하려면 `orch:go`를 붙여 주세요" : "계획 형식을 고쳐 주세요. 고친 뒤 감사가 다시 시작되지 않으면(감사 차례를 다 쓴 계획) `orch:go`를 붙여 주세요"}` };
    const m = reviseStart ? { missed: true, workflow: "plan-revise", why: "시작 라벨을 못 붙이고 끝남" } : planRunMissed(runs, issue.number, a.act, { reviewAt });
    if (!m.missed) return null;
    const why = `마지막 ${m.workflow} 실행이 ${m.why}`;
    if (quick >= PLAN_QUICK_MAX) {
      return quickCapNoted ? null : { act: "quickCap", reason: `${why} — 빠른 다시 부르기를 ${own ? `하루 ${PLAN_QUICK_MAX}번 다 써서 ${TIMERS.planIdleMin}분 규칙으로 봄` : `이번 감사에서 ${PLAN_QUICK_MAX}번 다 써서 더 부르지 않음`}` };
    }
    return { ...a, quick: quick + 1, reason: `${a.reason}(${why})` };
  }
  if (idle >= TIMERS.planStaleMin) return { act: "close", reason: `${Math.floor(idle / 60)}시간 동안 진행이 없어 내용이 낡았을 수 있음` };
  if (retries >= PLAN_RETRY_MAX) return { act: "close", reason: `다시 부르기 ${retries}번에도 진행이 없음` };
  return reviseStart ? START_ONLY : planAct({ reviews, hash, next, roundsLeft });   // 2.237.0: 120분이 넘어도 다시 고치거나 닫지 않고 시작만
}

/** G7: 마지막 감사 기준으로 다음 일(감사·수정·시작) 또는 닫기 — 120분 규칙과 2.156.0 빠른 다시 부르기가 같이 쓴다. */
function planAct({ reviews, hash, next, roundsLeft }) {
  if (!hash) return { act: "close", reason: "계획 형식이 틀려 감사를 할 수 없음" };
  const last = reviews.at(-1);
  if (!last || last.hash !== hash) return roundsLeft ? { act: "review", reason: "바뀐 계획을 아무도 감사하지 않음" } : { act: "close", reason: "감사 라운드를 다 써서 바뀐 계획을 감사할 수 없음" };
  if (!["OK", "REVISE"].includes(last.verdict)) return { act: "close", reason: "마지막 감사가 판정 없이 끝남" };   // 감사 실패(ERROR)는 같은 계획을 다시 감사해도 건너뛰고 수정도 안 돎 — 바로 닫고 새 계획(2.63.0 검수)
  if (next?.next === "go") return { act: "go", reason: "감사 OK인데 시작하지 않음" };
  if (next?.next === "revise") return { act: "revise", final: !!next.final, reason: "감사가 수정 필요인데 수정하지 않음" };
  return { act: "close", reason: "마지막 감사가 판정 없이 끝남" };
}


/**
 * G7(2.82.1): 이 감사 라운드에 PM 자동 수정(plan-revise) 표시가 이미 있나 — 소유자가 단 것만(plan-revise.decideRevise와 같은 기준).
 * 표시 첫 줄은 `<!-- orch:pm-auto --> round:N`.
 */
export const PM_REVISE_MARK = "<!-- orch:pm-auto -->";
export function reviseNoted(comments, owner, round) {
  return reviseNote(comments, owner, round) != null;
}
/**
 * 2.237.0: 수정까지 끝나 '바로 시작합니다'라고 적었는데 시작 라벨이 안 붙은 채인가. 실행 목록으로 보지 않는다 —
 * 계획을 고치면 그 수정이 연 plan-review 실행이 더 늦게 생겨 '마지막 실행'이 실패한 수정이 아니다. 그 댓글에 적어 둔 계획 지문이 지금 계획과 같으면 그대로
 * 시작하면 되는 계획이다(그 뒤 보통 댓글이 달려도). 사람이 계획을 또 고쳤으면 지문이 달라 새 감사로 간다.
 * 그 댓글 뒤에 orch:go가 한 번이라도 붙었거나(엔진이 받아 거절·대기했거나 소유자가 떼어 세워 둠) 본문에 진행 상태가 있으면 아니다. 이벤트를 못 읽으면(null) 붙이지 않는다.
 * @param events 이 Issue의 이벤트(REST, labeled) — 없이 부르면 댓글만 보는 싼 판정
 */
export const startHashMark = (hash) => `<!-- orch-start-plan:${hash} -->`;
export function startPending(comments, owner, round, hash, events) {
  const note = reviseComment(comments, owner, round);
  if (!hash || String(note?.body ?? "").trimEnd().split("\n").at(-1) !== startHashMark(hash)) return false;
  return events === undefined || (Array.isArray(events) && !events.some((e) => e?.event === "labeled" && e.label?.name === "orch:go" && !(Date.parse(e.created_at) < Date.parse(note.created_at))));
}
function reviseComment(comments, owner, round) {
  if (!owner || !Number.isInteger(round)) return null;
  return (comments ?? []).findLast((x) => x?.user?.login === owner && String(x.body ?? "").split("\n")[0].trim() === `${PM_REVISE_MARK} round:${round}`) ?? null;
}
/** 2.200.0: 그 라운드 지적을 어떻게 반영했는지 적은 소유자 댓글 본문(표식·제목·끝 안내 뺌). 없으면 null. 여러 개면 마지막. */
export function reviseNote(comments, owner, round) {
  const c = reviseComment(comments, owner, round);
  if (!c) return null;
  return String(c.body).split("\n").slice(1).filter((l) => !/^### 🤖 PM 자동 반영|^_.*_$|^<!-- orch-start-plan:/.test(l.trim())).join("\n").trim();
}
