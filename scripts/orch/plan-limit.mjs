// 2.241.0: 계획 감사(plan-review)·고치기(plan-revise)가 Claude 사용량 한도로 끝났다는 표시 한 곳.
// 전에는 한도로 끝난 감사가 '판정 없음(ERROR)'으로 남아 순찰 G7이 120분 뒤 계획을 닫고 새로 썼고, 고치기는 한도 중에도 순찰이 빠른 다시 부르기
// 세 번을 다 써서 풀린 뒤 30~110분을 더 기다렸다(#977 검수가 stalePlan으로 확인). 이제 표시를 남기고, 풀린 뒤 첫 순찰이 같은 일을 다시 부른다.
import * as C from "./core.mjs";
import { PM_REVISE_MARK, PLAN_LIMIT_RETRY_MARK } from "./reconcile.mjs";
import { writeMarker, readMarker } from "./markers.mjs";

const WHAT = { review: "계획 감사", revise: "계획 고치기" };

/**
 * 순찰이 이어 주지 않는 계획(사람이 쓴 계획·자동 모드가 꺼진 저장소)에 적는 말. 감사는 지금 본문을 감사한 것으로 세어(plan-review.decide) 다시 돌려도
 * 건너뛰므로 본문을 고쳐야 하고, 고치기는 워크플로를 다시 실행하면 된다.
 */
export const planLimitByHand = (what, until) => `Claude 사용량 한도로 끝내지 못했고 이 계획은 순찰이 다시 부르지 않습니다. ${C.kst(until)}에 풀린 뒤 ${what === "review" ? "계획 본문을 조금 고치면 다시 감사합니다" : "Actions에서 `plan-revise`를 이 Issue 번호로 다시 실행하면 이어집니다"}.`;

/** 한도로 끝났다는 댓글(순찰이 이어 줄 계획만 — reconcile.planPatrolled). 감사 판정 표시(plan-review)가 아니라 라운드를 쓰지 않는다. */
export const planLimitComment = (what, until) => `${writeMarker("plan-limit", { what, until })}\n⏸️ ${WHAT[what] ?? "계획 작업"}: Claude 사용량 한도로 끝내지 못했습니다. ${C.kst(until)}에 풀리면 순찰이 이어서 다시 부릅니다.`;

/**
 * 아직 이어지지 않은 한도 표시 — 엔진(Actions 봇)이나 소유자 토큰이 단 마지막 것. 그 뒤에 감사 판정·고친 기록·순찰의 다시 부름이 있으면 이미 이어진 것이라 null.
 * @returns {null | { until: string, since: string|null }}  since = 표시를 단 때(걸린 때)
 */
export function planLimit(comments, owner) {
  let found = null;
  for (const c of comments ?? []) {
    const bot = C.isActionsBot(c?.user), mine = !!owner && c?.user?.login === owner, body = String(c?.body ?? "");
    if (!bot && !mine) continue;
    const m = readMarker(body, "plan-limit");
    if (m) found = Number.isFinite(Date.parse(m.until)) ? { until: new Date(m.until).toISOString(), since: c.created_at ?? null } : null;
    else if ((bot && readMarker(body, "plan-review")) || (mine && (body.startsWith(PM_REVISE_MARK) || body.startsWith(PLAN_LIMIT_RETRY_MARK)))) found = null;
  }
  return found;
}
