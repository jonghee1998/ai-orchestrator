// PM PR 자동 반영: PM(대화 세션의 Claude)이 올린 PR 중 라벨 `orch:pm`이 붙은 것을, CI 통과 + Codex 검수 지적 없음이 확인되면
// 엔진이 소유자 토큰(BOT_PAT)으로 squash 반영한다. 대화 세션은 반영 권한이 막혀 있을 수 있어서(2026-12-05) 엔진이 대신한다.
// (2.93.0: 앞 커밋 Claude FAIL이면 이 커밋 Claude PASS도 필요. 검수 전 GitHub auto-merge가 켜져 있으면 끔)
// 사람이 반영하는 예외(PM_HANDOFF '반영 권한'): 실전 매매·주문 코드, 운영 DB 적용(마이그레이션) → 이 스크립트는 건너뛰고 이유를 남긴다.
// Codex를 못 쓰면(한도·오류·OFF) Claude(Opus)가 같은 엔진 규칙으로 대체 검수한다(pm-merge.yml review 잡, 커밋당 한 번 요청 — 판정을 못 남기면 retryReview).
// Codex가 지적을 남기면 Claude(Opus)가 지적마다 실제 문제인지 재판정한다: 모두 오탐(PASS)이면 반영, 하나라도 맞으면(FAIL) 대기.
//   node scripts/orch/pm-merge.mjs [run]            (env: GITHUB_REPOSITORY, BOT_PAT, READ_TOKEN, ORCH_CODEX, ORCH_OPUS)
//   node scripts/orch/pm-merge.mjs review-prepare   (env: PR, SHA) → $GITHUB_OUTPUT prompt
//   node scripts/orch/pm-merge.mjs review-publish   (env: PR, SHA, RUN_URL) → 판정 댓글(github-actions[bot])
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { client } from "./github.mjs";
import { TIMERS, minutesSince } from "./reconcile.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";
import { hasPreflightLine, preflightPassed } from "./pm-preflight.mjs";
import { WORDING_REVIEW } from "./wording.mjs";
import { SCREEN_REVIEW, screenFilesIn, screenApproved, screenAskText, photoStatus, readShotIndex, screenAskStep } from "./screen-gate.mjs";
import { outputWriter } from "./gh-output.mjs";
import { ciFailReason } from "./log-kinds.mjs";
import { limitUntil } from "./limit.mjs";
import { bashRule, PM_REVIEW_BASH } from "./bash-rule.mjs";

export const PM_LABEL = "orch:pm";
/** 엔진 자신이 만드는 체크(판정에서 뺌). main.mjs SELF_CHECKS와 같다.
 * 2.144.1: engine-canary(허브 canary.yml 미리 시험, 시험장 계획을 15분까지 지켜봄)도 뺀다 — 기다리면 합치기가 늦고, 실패해도 합친 뒤 다시 시험함. */
export const SELF_CHECKS = ["advance", "work", "publish", "pm-merge", "engine-canary"];
/** 사람이 반영해야 하는 변경: 운영 DB 마이그레이션, 증권사 주문·매매 실행 코드. */
export const HUMAN_ONLY_RE = /(^|\/)(db\/migrations|supabase\/migrations)\/|(^|\/)(kis|orders?|trading|broker)[^/]*\.(py|ts|tsx|mjs|js)$|(^|\/)quant\/(trade|order|kis)\//i;
const MARK = "<!-- orch-pm-merge:v1 -->";
/** 2.42.0: PM PR 본문에 넣은 재발 방지 장치가 없으면 반영하지 않는다(사용자 "한번 고치고 끝나는게 아니라 반복하지 않게", 지침 장부 R7). */
export const RECUR_RE = /재발\s*방지/;
export const RECUR_REASON = "본문에 '재발 방지'(이번에 넣은 장치) 없음 — PM이 PR 본문에 적으면 이어서 진행";
const RECUR_MARK = "<!-- orch-pm-recur:v1 -->";
/**
 * 2.106.0: PM이 올리기 전에 scripts/orch/pm-preflight.mjs를 돌려 그 결과 줄(`pm-preflight: …`)을 본문에 붙였나. 없으면 경고 댓글만
 * 남긴다(반영은 막지 않음). CI가 올린 뒤에야 잡던 문서 맞춤·영향 문서·관련 테스트·버전 겹침을 올리기 전에 잡으려는 것(speed-1218).
 */
export const PREFLIGHT_MARK = "<!-- orch-pm-preflight:v1 -->";
export const PREFLIGHT_CMD = "허브는 `node scripts/orch/pm-preflight.mjs`, 프로젝트 저장소는 그 폴더에서 `node <허브 클론>/scripts/orch/pm-preflight.mjs`";
export const PREFLIGHT_WARN = `본문에 'pm-preflight:' 줄 없음 — 올리기 전 검사(${PREFLIGHT_CMD})를 돌리지 않은 것 같음(경고만, 반영은 막지 않음)`;
/** 경고할 문구, 없으면 null. orch:pm 라벨이 있고 초안이 아닌 PR만. */
export function preflightWarning(pr, labels) {
  if (!(labels ?? []).includes(PM_LABEL) || pr?.draft) return null;
  return hasPreflightLine(pr?.body) ? null : PREFLIGHT_WARN;
}
/** 2.42.0: main과 충돌한 PM PR은 CI가 아예 돌지 않아 조용히 멈춘다 → 커밋마다 한 번 댓글로 알린다(PM이 PR 소식으로 바로 봄). */
export const CONFLICT_REASON = "main과 충돌 — PM이 풀어야 함";
export const conflictMark = (sha) => `<!-- orch-pm-conflict:v1 ${sha} -->`;
/** 이 표시가 달린 댓글이 아직 없으면 true. */
export const needsNote = (comments, mark) => !(comments ?? []).some((c) => String(c.body ?? "").includes(mark));
const REQ_RE = /<!-- orch-pm-review-req:v1 ([a-f0-9]{40}) -->/;
const CODEX_REQ_RE = /<!-- orch-pm-codex-req:v1 ([a-f0-9]{40}) -->/;
/** Codex는 PR을 열 때만 스스로 검수한다 → 새 커밋은 '@codex review'로 부르고, 이만큼 답이 없으면 Claude 대체 검수. */
export const CODEX_WAIT_MS = TIMERS.pmCodexWaitMin * 60_000;
export const CODEX_SILENT_MS = TIMERS.pmCodexSilentMin * 60_000;
const reqTimes = (comments, re, sha) => (comments ?? []).filter((c) => re.exec(c.body ?? "")?.[1] === sha).map((c) => Date.parse(c.created_at ?? "")).filter(Number.isFinite);

/**
 * @returns {{action: "merge"|"wait"|"skip", reason: string}}
 */
export const REVIEW_RETRY_MS = TIMERS.pmReviewRetryMin * 60_000;

export function decidePmMerge({ pr, owner, labels, files, checks, comments, carried = [], codexOn = true, opusOn = true, codexLimitedUntil = null, nowMs = Date.now() }) {
  if (!labels.includes(PM_LABEL)) return { action: "skip", reason: "orch:pm 라벨 없음" };
  if (pr.state !== "open" || pr.merged) return { action: "skip", reason: "열린 PR 아님" };
  if (pr.draft) return { action: "skip", reason: "초안" };
  if (pr.user?.login !== owner) return { action: "skip", reason: "소유자가 올린 PR만" };
  if (pr.head?.repo?.full_name !== pr.base?.repo?.full_name) return { action: "skip", reason: "다른 저장소(fork)에서 온 PR" };
  if (pr.base?.ref !== "main") return { action: "skip", reason: "main 대상이 아님" };
  const human = (files ?? []).filter((f) => HUMAN_ONLY_RE.test(f));
  if (human.length) return { action: "skip", reason: `사람 반영 대상(운영 DB·주문 코드): ${human.slice(0, 5).join(", ")}` };
  if (!RECUR_RE.test(String(pr.body ?? ""))) return { action: "wait", reason: RECUR_REASON };
  if (pr.mergeable === false) return { action: "wait", reason: CONFLICT_REASON };
  const ci = C.ciVerdict(checks, SELF_CHECKS);
  if (ci.result === "none") return { action: "wait", reason: "CI 기록 없음" };
  if (ci.result === "failure") return { action: "wait", reason: ciFailReason(ci.failed) };   // 2.157.0 문구는 log-kinds
  const { withCi, ...d } = decideReview({ pr, comments, carried, codexOn, opusOn, codexLimitedUntil, nowMs });
  if (ci.result !== "pending") return d;
  // 2.239.0: Claude 대체 검수는 CI가 도는 동안 같이 시작한다(스텝 검수와 같게). 12-22~24 PM 검수 155번이 커밋을 올리고 중간 141초 뒤에야 시작했고,
  // 그 CI 199번 중 실패는 7번(3.5%)이었다. 합치기는 지금처럼 CI가 통과해야만 한다. 이 커밋에 올리기 전 검사(pm-preflight ✅)를 안 돌린 PR은 CI를 기다린다.
  // 이미 실패한 검사가 하나라도 있거나, 올리기 전 검사가 지금 커밋 것이 아니면 헛검수가 되기 쉬워 기다린다.
  const failedAlready = C.ciVerdict((checks ?? []).filter((c) => c.conclusion), SELF_CHECKS).result === "failure";
  if (withCi && !failedAlready && preflightPassed(pr.body, pr.head.sha)) return d;
  return { action: "wait", reason: "CI 대기" };
}

/** CI가 통과했다고 보고 검수만 따진다. withCi: CI가 도는 동안 먼저 시작해도 되는 검수(Codex 없이 하는 Claude 대체 검수). */
function decideReview({ pr, comments, carried, codexOn, opusOn, codexLimitedUntil, nowMs }) {
  // 2.150.0: "지금 Codex를 쓸 수 있나"는 core.codexUsable 한 곳 판단(PM PR은 Codex 앱 검수라 열쇠는 안 봄).
  const cu = C.codexUsable({ sw: { codex: codexOn }, memoUntil: codexLimitedUntil, nowMs });
  let cx = cu.why !== "off" ? C.codexVerdict(comments, pr.head.sha) : { result: "error", status: "off" };
  // 2.36.0: 저장소 Codex 한도 메모가 유효하면 @codex를 부르거나 30분 기다리지 않고 바로 Claude 대체 검수.
  if (cx.result === "none" && !cu.ok) cx = { result: "error", status: "usage_limit" };
  // 2.150.0: Codex 앱 검수가 '진행 중'에서 멈추면 전에는 끝없이 'Codex 검수 대기'였다. 스텝 검수와 같은 규칙(core.codexAppRunning:
  // 진행 중 표식 시각부터 TIMERS.codexAppWaitMin)이 지나면 멈춘 것으로 보고 Claude 대체 검수로 넘긴다.
  if (cx.result === "pending" && !C.codexAppRunning({ comments, head: pr.head.sha, nowMs }).wait) cx = { result: "error", status: "stalled" };
  if (cx.result === "none") {
    const asked = reqTimes(comments, CODEX_REQ_RE, pr.head.sha);
    if (!asked.length) return { action: "ask-codex", reason: "이 커밋에 Codex 검수 없음 → @codex review 요청" };
    const waited = nowMs - Math.max(...asked);
    // 2.119.0: Codex 앱은 PR이 열리면 요약 글을 먼저 남긴다. 이 PR에 Codex 글이 하나도 없으면 PR 알림 자체를 못 받은 것
    // (12-19 허브 #711: GitHub 연결 장애 뒤 Codex가 PR을 못 봐 30분을 그냥 기다림) → 10분 뒤 Claude 대체 검수. 검수를 건너뛰지는 않는다.
    const codexSeen = (comments ?? []).some((c) => C.isTrustedCodex(c.user));
    if (!codexSeen && waited >= CODEX_SILENT_MS) cx = { result: "error", status: "no_sign" };
    else if (waited < CODEX_WAIT_MS) return { action: "wait", reason: "Codex 검수 대기" };
    else cx = { result: "error", status: "no_response" };   // 30분 무응답 → Claude 대체 검수
  }
  if (cx.result === "pass") {
    // 2.93.0: 앞 커밋에서 Claude가 FAIL했으면 Codex PASS만으로 합치지 않는다 — Claude가 자기 지적이 고쳐졌는지 이 커밋에서 다시 본다.
    // carried(2.199.0): 닫고 새로 연 PR이면 앞 PR의 FAIL도 같은 뜻이다 — 새로 열어서 이 확인을 건너뛰지 못하게.
    if (!priorClaudeFail(comments, pr.head.sha) && !carriedFail(carried)) return { action: "merge", reason: "CI 통과 + Codex 지적 없음" };
    const cl = C.claudeReviewVerdict(comments, pr.head.sha, { reviewer: "claude" });
    if (cl.result === "pass") return { action: "merge", reason: "CI 통과 + Codex 지적 없음 + 앞 커밋 Claude 지적을 이 커밋에서 다시 확인: PASS" };
    if (cl.result === "fail") return { action: "wait", reason: "Claude 지적 미해결(이 커밋에서도 FAIL) — 수정 필요" };
    if (cl.result === "error") return retryReview(comments, pr, nowMs, 0, "Claude 재확인", opusOn);
    if (!opusOn) return { action: "wait", reason: "앞 커밋 Claude FAIL, Opus OFF — Claude 재확인 못 함" };
    return requestReview(comments, pr, nowMs, 0, "앞 커밋 Claude FAIL → 이 커밋 Claude 재확인 요청");
  }
  if (cx.result === "fail") {
    // Codex 지적 → Claude(Opus) 재판정. 지적보다 뒤에 나온 판정만 믿는다(지적을 보고 내린 판정).
    const cl = C.claudeReviewVerdict(comments, pr.head.sha);
    const after = cl.result !== "none" && (cl.at ?? "") > (cx.at ?? "");
    if (after && cl.result === "pass") return { action: "merge", reason: "CI 통과 + Codex 지적을 Claude(Opus)가 재판정: 오탐" };
    if (after && cl.result === "fail") return { action: "wait", reason: "Codex 지적 유효(Claude 재판정) — 수정 필요" };
    if (after) return retryReview(comments, pr, nowMs, Date.parse(cx.at ?? "") || 0, "Claude 재판정", opusOn);
    if (!opusOn) return { action: "wait", reason: "Codex 지적 미해결, Opus OFF" };
    return requestReview(comments, pr, nowMs, Date.parse(cx.at ?? "") || 0, "Codex 지적 → Claude 재판정 요청");
  }
  if (cx.result !== "error") return { action: "wait", reason: "Codex 검수 대기" };
  // Codex 불가(한도·오류·OFF) → Claude(Opus) 대체 검수
  const cl = C.claudeReviewVerdict(comments, pr.head.sha);
  if (cl.result === "pass") return { action: "merge", reason: `CI 통과 + Claude(Opus) 대체 검수 PASS (Codex ${cx.status})` };
  if (cl.result === "fail") return { action: "wait", reason: "Claude 대체 검수 지적 미해결" };
  if (cl.result === "error") return retryReview(comments, pr, nowMs, 0, "Claude 대체 검수", opusOn);
  if (!opusOn) return { action: "wait", reason: `Codex 검수 불가(${cx.status}), Opus OFF` };
  return { ...requestReview(comments, pr, nowMs, 0, `Codex 검수 불가(${cx.status}) → Claude 대체 검수 요청`), withCi: true };
}

/** 2.93.0: GitHub 자동 병합(auto-merge)이 켜진 orch:pm PR인데 검수가 아직 통과하지 않았으면 끈다(PM 세션이 켜서 #574·#569가 검수 전에 합쳐짐). */
/**
 * 2.141.0 화면 시안 먼저: 합칠 차례인 PM PR이 화면 파일을 바꿨으면, 소유자가 마지막 커밋 뒤에 이 PR에 orch:screen-ok를
 * 붙였을 때만 합친다. 아니면 기다림(사진 확인 부탁 댓글은 커밋당 한 번).
 */
export function screenHold(decision, { uiFiles, approved }) {
  if (decision.action !== "merge" || !uiFiles?.length || approved) return decision;
  return { action: "wait", reason: `화면 시안 확인 대기 — 화면 파일 ${uiFiles.length}개(사용자가 사파리 사진 확인 뒤 orch:screen-ok)`, screen: true };
}

export function shouldDisableAutoMerge(pr, labels, decision) {
  return (labels ?? []).includes(PM_LABEL) && !!pr?.auto_merge && decision?.action !== "merge";
}
const AUTO_MERGE_MARK = "<!-- orch-pm-automerge:v1 -->";
/** GraphQL로 끈다(REST에는 끄는 길이 없음). PR마다 한 번 댓글. 실패해도 던지지 않는다. */
export async function disableAutoMerge(rw, pr, comments, log = console.log) {
  try {
    await rw.graphql(`mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{number}}}`, { id: pr.node_id });
    log(`[pm-merge] #${pr.number} auto-merge turned off: PM PRs merge only after review (pm-merge merges them)`);
    if (needsNote(comments, AUTO_MERGE_MARK)) {
      await rw.post(`/issues/${pr.number}/comments`, { body: `${AUTO_MERGE_MARK}\n${C.LOG_MARK}\n⏸️ GitHub 자동 병합(auto-merge)을 껐어요. PM PR은 검수(Codex, 안 되면 Claude)가 통과한 뒤 엔진(pm-merge)이 반영해요 — 자동 병합을 켜면 검수 전에 합쳐져요.` });
    }
  } catch (e) {
    log(`[pm-merge] #${pr.number} auto-merge off failed: ${e.status ?? e.message}`);
  }
}

/** 2.93.0: 이 PR의 앞 커밋(지금 head가 아닌)들에 대한 Claude 판정 중 가장 최근 것이 FAIL인가(Actions 표시만 믿음). */
export function priorClaudeFail(comments, headSha) {
  let best = null;
  for (const c of comments ?? []) {
    if (!C.isTrustedActionsBot(c.user)) continue;
    const r = C.parseClaudeReview(c.body);
    if (!r || r.reviewer !== "claude" || r.sha === headSha || r.verdict === "ERROR") continue;
    const at = c.created_at ?? "";
    if (!best || at > best.at) best = { at, verdict: r.verdict };
  }
  return best?.verdict === "FAIL";
}
/**
 * 2.199.0: 이어받은 앞 PR들에 Claude FAIL이 하나라도 있었나. 뒤에 나온 PASS·다른 앞 PR의 PASS·같은 커밋인지는 따지지 않는다 —
 * 그 PASS가 이 지적을 보고 낸 것인지 알 수 없고(#917 검수), 틀려도 이 커밋을 Claude가 한 번 더 볼 뿐이다.
 */
export const carriedFail = (carried) => (carried ?? []).some((c) => {
  const r = C.isTrustedActionsBot(c.user) ? C.parseClaudeReview(c.body) : null;
  return r?.reviewer === "claude" && r.verdict === "FAIL";
});

/** 이유를 모르는 ERROR를 다시 부르기까지 기다림(분): 바로 → 1시간 → 5시간(가장 긴 짧은 한도 창). 다 쓰면 PM(형식 오류가 되풀이되면 토큰만 씀). */
export const REVIEW_ERROR_WAITS = [0, 60, 300];
/**
 * 2.196.0: 판정을 못 남긴(ERROR) Claude 검수를 스스로 다시 부른다. 전에는 'PM 확인 필요'로 끝나, 12-23 #914가 CI·시험장을 다 통과하고도
 * 5시간 사용량 한도에 걸린 검수 한 번 때문에 그대로 멈췄다(사람이 새 커밋을 올려야 풀림).
 * 한도면 풀리는 시각 1분 뒤부터(횟수 제한 없음 — 한도에 걸린 실행은 토큰을 안 씀), 그 밖의 오류는 REVIEW_ERROR_WAITS만큼 띄워서.
 */
function retryReview(comments, pr, nowMs, sinceMs, what, opusOn) {
  const errs = (comments ?? []).filter((c) => C.isTrustedActionsBot(c.user)).map((c) => ({ r: C.parseClaudeReview(c.body), at: Date.parse(c.created_at ?? "") }))
    .filter((x) => x.r?.reviewer === "claude" && x.r.sha === pr.head.sha && x.r.verdict === "ERROR" && x.at >= sinceMs).sort((a, b) => a.at - b.at);
  const last = errs.at(-1);
  const until = C.validLimitUntil(last?.r.limitUntil, last?.at);
  if (until && nowMs < Date.parse(until) + 60_000) return { action: "wait", reason: `${what}: Claude 사용량 한도(~${C.kst(until)}) — 풀리면 다시 검수` };
  const others = errs.filter((x) => !C.validLimitUntil(x.r.limitUntil, x.at)).length;
  if (others > REVIEW_ERROR_WAITS.length) return { action: "wait", reason: `${what} ${others}번 실패 — PM 확인 필요` };
  const gap = until ? 0 : REVIEW_ERROR_WAITS[Math.max(0, others - 1)] * 60_000;
  if (nowMs < (last?.at ?? 0) + gap) return { action: "wait", reason: `${what} ${others}번 실패 — ${gap / 60_000}분 뒤 다시 부름` };
  if (!opusOn) return { action: "wait", reason: `${what} 실패, Opus OFF` };
  return requestReview(comments, pr, nowMs, (last?.at ?? 0) + 1, `${what}가 판정을 못 남겨${until ? " 한도가 풀린 뒤" : ""} 다시 요청`);
}

/** 이 커밋에 sinceMs 뒤 요청이 있으면 대기, 90분이 지나도 판정이 없으면(실행 실패·취소) 다시 요청한다. */
function requestReview(comments, pr, nowMs, sinceMs, reason) {
  const asked = reqTimes(comments, REQ_RE, pr.head.sha).filter((t) => t >= sinceMs);
  if (asked.length && nowMs - Math.max(...asked) < REVIEW_RETRY_MS) return { action: "wait", reason: "Claude 검수 진행 중" };
  return { action: "review", reason: `${reason}${asked.length ? " (다시)" : ""}` };
}

export const CI_PASSED_LINE = "CI(테스트·타입 검사·문서 검사 등 이 저장소의 필수 체크)는 이 커밋에서 이미 통과했다. 전체 테스트나 타입 검사를 다시 돌리지 않는다.";
/** 2.239.0: CI와 같이 도는 검수용. Codex 지적 재판정은 CI가 통과한 뒤에만 열리므로 위 줄을 쓴다('CI가 실패한다'는 지적을 가를 근거). */
export const CI_BESIDE_LINE = "CI(테스트·타입 검사·문서 검사 등 이 저장소의 필수 체크)는 이 커밋에서 따로 돌고, 통과해야만 합쳐진다. 전체 테스트나 타입 검사를 다시 돌리지 않고, CI가 아직 안 끝난 것은 FAIL 이유가 아니다.";

/**
 * 2.199.0: 12-22~23 되돌아온 지적 145건을 나눠 보니 계획 스텝 검수가 늦게 찾은 것은 55건 중 4건(7%)인데 PM PR은 90건 중 27건(30%)이었다.
 * 스텝 검수 지시에는 있는 '한 번에 모두 적기'(core.REVIEW_ALL)가 PM PR 지시에는 없었고, 고칠 때마다 PR을 새로 열어 검수가 앞 지적을 모른 채
 * 처음부터 다시 봤다(#877~#884 일곱 번). 재발 방지: pm-merge.test '2.199.0'.
 */
export const PM_REVIEW_SWEEP = "- **끝 파일까지 한 번에**: `git diff --stat origin/main...HEAD`로 바뀐 파일을 모두 세고, 하나를 찾은 뒤에도 끝 파일까지 본다. 바뀐 함수마다 ① 전에 받던 입력과 부르는 곳이 그대로 맞는지 ② 빈 값·없음·읽기 실패·겹침·순서·되풀이에서 틀리지 않는지 ③ 같은 말을 하는 주석·문서·화면 문구가 남아 어긋나지 않는지 본다. summary 끝에 '본 파일 n/N개'를 적는다.";
/**
 * 2.202.0: #918 첫 검수는 파일 14개를 끝까지 보고 7개를 적었지만 6개를 놓쳤다 — 3개는 찾은 문제의 바로 옆자리(다른 칸·옆 조건), 1개는 같은 번호 두 번,
 * 1개는 함께 쓰는 글이 다른 곳의 규칙과 어긋남, 1개는 이름과 다른 테스트. 그래서 함수마다 넣어 본 것을 적게 한다. 그 첫 커밋을 다시 검수하니 알려진 13개 중
 * 전 지시는 6개, 이 지시는 10개를 찾았다(한 번씩, 3분 15초 → 4분 43초). 재발 방지: pm-merge.test '2.202.0'.
 */
export const PM_REVIEW_PROBES = [
  "- **함수마다 해 본 것을 적는다**: 문제를 몇 개 찾은 함수가 끝난 함수는 아니다. 바뀌거나 새로 생긴 함수·조건·지시 글마다 아래에서 해당하는 것을 실제로 해 보고, 판정 파일의 `probes`에 `{\"at\":\"파일:이름\",\"tried\":[\"넣은 것 → 결과\"]}` 한 줄씩 남긴다. 최종 판정을 쓰기 전에 빠진 함수가 없는지 바뀐 파일 목록과 맞춘다.",
  "  1. 같은 값이 들어오는 길을 모두 센 뒤(예: 맨 위 칸·목록 안·부분 고침) 길마다 없음·null·빈 글·띄어쓰기뿐인 글·빈 목록·틀린 모양·같은 번호 두 번을 넣는다. 한 길에서 막은 것이 다른 길에서도 막히는지 본다.",
  "  2. 조건문마다 바로 옆에서 계산했지만 그 조건이 쓰지 않는 값을 찾아 그 값만 바꿔 넣는다(예: {top, moved}를 만들고 moved만 봄).",
  "  3. 여러 곳이 함께 쓰는 상수·지시 글·함수를 바꿨으면 쓰는 곳을 모두 찾아 열고, 새 내용이 그 자리의 다른 규칙과 어긋나지 않는지 본다.",
  "  4. 새 테스트는 이름이 말하는 일을 단언이 정말로 확인하는지 본다(이름과 반대로 동작해도 통과하면 지적).",
  "- **찾은 문제의 옆자리**: 지적을 하나 적을 때마다 같은 함수의 다른 길·다른 칸·반대쪽 조건에 같은 문제를 넣어 보고, 나오면 같이 적는다.",
].join("\n");
/** 판정 파일의 probes → 검수 댓글의 요약 끝에 붙일 한 줄. 표가 없으면 그렇다고 적는다(판정은 바꾸지 않음) — 놓친 수를 셀 때 지시를 따랐는지 가른다. */
export function probeNote(text) {
  const list = C.parseAiJson(text)?.probes;
  const done = new Set((Array.isArray(list) ? list : []).filter((p) => Array.isArray(p?.tried) && p.tried.some((t) => String(t ?? "").trim())).map((p) => String(p.at ?? "").trim()).filter(Boolean));
  return done.size ? `함수별 확인 ${done.size}곳.` : "⚠️ 함수별 확인 표 없음.";
}
/** 수정 회차: 보는 순서만 정한다. 기준은 낮추지 않는다(앞 검수가 놓친 실제 문제도 FAIL). */
export const pmReviewNext = (sha) => `- **수정 회차 순서**: ① 지난 지적 ② 고친 곳과 그것을 부르는 곳(\`git diff ${sha}..HEAD\`, 그 커밋이 없으면 PR 전체) ③ PR 나머지. 앞 검수가 놓친 실제 문제를 찾으면 그것도 FAIL이고, 다음 회차로 미루지 말고 이번에 모두 적는다.`;
/** FAIL 댓글 끝에 붙는 안내. 규칙: PM_HANDOFF '검수에서 되돌아오면 같은 PR에서 고친다'. */
export const PM_FAIL_NEXT = "**다음**: 이 PR의 갈래에 고친 커밋을 올리면 앞 지적과 고친 곳부터 다시 검수합니다. 닫고 새로 열면 고친 곳을 따로 알 수 없어 더 늦어집니다. 꼭 새로 열어야 하면 본문에 `#이번호 대신`을 적어 주세요.";
/** 2.215.0: 같은 PR이 이만큼 되돌아오면 '고치기'보다 '범위 줄이기'를 먼저 하라고 안내한다. */
export const FAIL_NARROW_AT = 3;
/** 이번 FAIL까지 되돌아온 커밋 수. Actions가 남긴 Claude FAIL만, 같은 커밋은 한 번으로 센다(그 커밋을 다시 검수해도 늘지 않음). */
export function failCount(comments, sha) {
  const seen = new Set([sha]);
  for (const c of comments ?? []) {
    const r = C.isTrustedActionsBot(c.user) ? C.parseClaudeReview(c.body) : null;
    if (r?.reviewer === "claude" && r.verdict === "FAIL") seen.add(r.sha);
  }
  return seen.size;
}
/** FAIL 안내. 판정 기준은 그대로이고 고치는 쪽의 방법만 바꾼다. */
export const pmFailNext = (n) => (n < FAIL_NARROW_AT ? PM_FAIL_NEXT
  : `**${n}번 되돌아왔습니다. 고치기 전에 범위부터 줄여 주세요.** 지적이 몰린 부분을 빼거나 더 단순한 방식으로 바꾸고, 뺀 것은 본문에 적습니다. 꼭 필요한 부분이면 이 PR에서 빼서 따로 올립니다. 검수 기준은 그대로입니다(지적을 못 본 척하거나 시험을 빼는 것은 줄이는 것이 아닙니다).\n\n${PM_FAIL_NEXT}`);

const REPLACED_MS = TIMERS.replacedPrMin * 60_000;
/** 글에 `#n 대신`·`#n로 다시 올림`처럼 이어받았다고 적었나. 그냥 언급한 번호·다른 저장소 번호(owner/repo#n)는 아니다. */
const says = (text, n, word) => new RegExp(`(?<![\\w/])#${n}(?!\\d)\\s*${word}`).test(String(text ?? ""));
// '#11 대신', '#11, #12 대신', '#11·#12번을 대신', '#11과 #12 대신', '#877~#884 대신'. 줄이 바뀌면 이어진 것으로 보지 않는다.
// 번호 사이 글을 하나씩만 본다 — 한 정규식으로 묶으면 긴 나열에서 되짚기가 폭발한다('#1, ' 24개에 0.7초).
const LISTED_RE = /^(?:번)?(?: ?PR)?(?:와|과|이랑|랑|하고)?[ ,·、/&+~∼〜–-]*(?:와|과|및|그리고)? ?(?:PR ?)?$/, INSTEAD_RE = /^(?:번)?(?: ?PR)?(?:을|를)? ?대신/, RANGE_RE = /[~∼〜–-]/;
/** 본문에 `#n 대신`이라고 적은 번호들(이 PR보다 앞 번호만). 나열한 번호는 모두, `~`로 이은 것은 그 사이 번호까지(50개 안). */
export function insteadOf(pr) {
  const out = new Set();
  for (const raw of String(pr.body ?? "").split(/[\r\n]+/)) {
    const line = raw.replace(/\s+/g, " ");
    const nums = [...line.matchAll(/#(\d{1,9})(?!\d)/g)].map((m) => ({ n: Number(m[1]), from: m.index, to: m.index + m[0].length, other: /[\w/]$/.test(line.slice(Math.max(0, m.index - 1), m.index)) }));
    for (let i = nums.length - 1, listed = false; i >= 0; i--) {   // 뒤에서부터: '대신' 바로 앞 번호, 거기에 나열로 이어진 번호
      const cur = nums[i], next = nums[i + 1], gap = line.slice(cur.to, Math.min(next?.from ?? Infinity, cur.to + 30));
      listed = !cur.other && (INSTEAD_RE.test(gap) || (listed && next.from - cur.to < 30 && LISTED_RE.test(gap)));
      if (!listed) continue;
      out.add(cur.n);
      if (next && out.has(next.n) && RANGE_RE.test(gap) && !INSTEAD_RE.test(gap) && next.n - cur.n <= 50) for (let k = cur.n + 1; k < next.n; k++) out.add(k);
    }
  }
  return [...out].filter((n) => n < pr.number).sort((a, b) => a - b);
}
/**
 * 새로 연 PR이 이어받았을 수 있는, 합치지 않은 PM PR(orch:pm) 번호들. sure: 본문에 `#앞번호 대신`이 있거나 갈래 이름이 끝의 한두 자리 번호만 다름.
 * 본문에 적은 것은 언제 닫았든, 나머지는 하루 안에 닫은 것만. 확실한 것 먼저, 그다음 최근 번호부터.
 */
export function replacedCandidates(pr, closed, nowMs = Date.now()) {
  const stem = (r) => String(r ?? "").replace(/(?<!\d)[-_]?v?\d{1,2}[a-z]?$/i, "");
  const mine = stem(pr.head?.ref), named = insteadOf(pr);
  return (closed ?? []).filter((p) => p && p.number < pr.number && !p.merged_at && (p.labels ?? []).some((l) => l.name === PM_LABEL)
      && (named.includes(p.number) || nowMs - Date.parse(p.closed_at ?? "") < REPLACED_MS))
    .map((p) => ({ number: p.number, sure: named.includes(p.number) || (!!mine && mine === stem(p.head?.ref)) }))
    .sort((a, b) => Number(b.sure) - Number(a.sure) || b.number - a.number);
}
/** 닫은 PR에 주인·엔진이 '#새번호로 …'라고 적었나. */
export const replacesByComment = (pr, comments, owner) => C.trustedOnly(comments, owner).some((c) => says(c.body, pr.number, "(?:으)?로\\s"));

/** Read-only review of a PM PR (no plan): the diff against main. Same verdict file as the engine's claude-review. */
const BODY_MAX = 9000;
const bodyText = (b) => { const t = String(b ?? ""); return t.length > BODY_MAX ? `${t.slice(0, BODY_MAX)}\n(본문이 길어 여기서 잘림 — 뒤에 있는 내용은 없는 것으로 보고 FAIL하지 말 것)` : t; };
export function pmReviewPrompt(pr, codexFindings = [], previous = [], { shell = true } = {}) {
  return [
    "너는 이 저장소의 독립 검수자다. PM이 올린 PR을 반영해도 되는지 검증한다. 코드는 수정하지 않고 판정 파일(과 필요하면 `.orch/` 안의 확인용 파일)만 쓴다.",
    `## PR\n#${pr.number} ${pr.title}\n\n${bodyText(pr.body)}`,
    // 2.93.0: 앞 커밋의 FAIL 지적(검수 기억) — 이 커밋에서 정말 고쳐졌는지 먼저 확인한다.
    ...((previous ?? []).length ? [[
      "## 지난 검수 지적",
      ...previous.map((f, i) => `${i + 1}. (커밋 ${f.sha}) \`${f.path}${f.line ? `:${f.line}` : ""}\` — ${f.body}`),
      C.REVIEW_MEMORY,
      pmReviewNext(previous[0].sha),
    ].join("\n")] : []),
    ...(codexFindings.length ? [[
      "## Codex 지적 (재판정 대상)",
      ...codexFindings.slice(0, 15).map((f, i) => `${i + 1}. \`${f.path}${f.line ? `:${f.line}` : ""}\` — ${String(f.body).slice(0, 1500)}`),
      "- 지적마다 실제 코드·커밋 메시지·CI 결과·저장소 규칙으로 맞는지 직접 확인한다(예: 'CI가 실패한다'는 지적은 아래 '할 일'의 CI 줄로 판단).",
      "- 하나라도 실제 문제이면 FAIL, 그 지적을 findings에 넣는다. 모든 지적이 근거로 확인된 오탐일 때만 PASS하고, summary에 지적별 판정 근거를 쓴다. 확인할 수 없으면 FAIL.",
    ].join("\n")] : []),
    "## 할 일",
    "- `git diff origin/main...HEAD`와 `git log origin/main..HEAD`로 바뀐 내용을 모두 읽는다.",
    "- 버그·회귀·보안(비밀값·권한·외부 입력)·테스트 누락·문서와 코드 불일치를 찾는다. 이 저장소의 `CLAUDE.md` 규칙(보호 경로, 실데이터 금지 등)을 기준으로 본다.",
    C.REVIEW_ALL,
    PM_REVIEW_SWEEP,
    PM_REVIEW_PROBES,
    // 2.53.0(2.239.0부터 CI와 같이 돌 수 있음): 합치기는 CI가 이 커밋에서 통과해야만 한다(decidePmMerge). 전체 테스트·타입 검사를 다시 돌리면 시간·토큰만 쓰고,
    // 허용 안 된 명령(npm run typecheck 등)이 거절돼 "못 돌렸다"는 군말이 판정에 섞였다(#520 검수: 거절 3번).
    `- ${codexFindings.length ? CI_PASSED_LINE : CI_BESIDE_LINE}`,
    "- 의심 가는 동작만 `node`로 작은 확인을 하거나 관련 테스트 파일 하나를 `node --test 파일`로 돌린다. 추측으로 FAIL하지 않는다.",
    WORDING_REVIEW,
    ...(shell ? [bashRule(PM_REVIEW_BASH)] : []),
    "## 결과 (반드시 작성)",
    "`.orch/REVIEW.json`에 아래 JSON만 쓴다:",
    '{"verdict":"PASS"|"FAIL","summary":"판정 근거 2~4줄","findings":[{"path":"src/x.mjs","line":12,"body":"무엇이 왜 문제이고 기대 동작은 무엇인지"}],"probes":[{"at":"src/x.mjs:이름","tried":["빈 글 → 결과"]}]}',
    "- FAIL이면 findings에 고쳐야 할 항목을 1개 이상 구체적으로 적는다. PASS면 findings는 빈 배열.",
  ].join("\n\n");
}

const setOutput = outputWriter("pm-merge");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

/**
 * 합치기 직전에만 앞 PR들의 FAIL을 더해 다시 판정한다(합칠 차례가 아니거나 Claude가 이 커밋을 이미 통과시켰으면 더 읽지 않음).
 * 앞 PR 기록을 못 읽으면 '앞 FAIL 없음'으로 치지 않고 기다린다 — 합치기는 되돌리기 어려워 읽기 실패를 통과로 보지 않는다(#917 검수).
 */
export async function decideWithCarried(ro, args) {
  const d = decidePmMerge(args);
  if (d.action !== "merge" || C.claudeReviewVerdict(args.comments, args.pr.head.sha, { reviewer: "claude" }).result === "pass") return d;
  try {
    const carried = await replacedComments(ro, args.pr, args.owner, args.nowMs, { strict: true });
    return carried.length ? decidePmMerge({ ...args, carried }) : d;
  } catch (e) {
    return { action: "wait", reason: `이어받은 앞 PR의 검수 기록을 못 읽음(${e.status ?? e.message}) — 다음 점검 때 다시 봄` };
  }
}

/** 지난 하루 동안 바뀐 닫힌 PR 전부. 한 쪽(100개)에 안 들어오면 하루 치를 다 덮을 때까지 다음 쪽을 읽는다(하루에 60개 넘게 닫히는 날이 있음). */
async function closedToday(ro, nowMs) {
  const out = [];
  for (let page = 1; ; page++) {
    const rows = await ro.get(`/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
    out.push(...rows);
    if (rows.length < 100 || nowMs - Date.parse(rows.at(-1).updated_at ?? "") >= REPLACED_MS) return out;
  }
}

/**
 * 닫고 새로 연 PR이면 앞 PR들의 검수 기록. 앞 PR도 다른 PR을 이어받았으면 그 앞까지 따라간다.
 * strict(합치기 판정): 읽기 실패를 던진다. 아니면(검수 준비) 못 읽은 것은 없음으로 — 검수는 그대로 한다.
 */
export async function replacedComments(ro, pr, owner, nowMs = Date.now(), { strict = false } = {}) {
  const soft = (p, empty) => p.catch((e) => { if (strict) throw e; return empty; });
  const closed = await soft(closedToday(ro, nowMs), []);
  const read = new Map(), used = new Set(), out = [], line = [pr];
  for (const cur of line) {
    for (const n of insteadOf(cur)) {
      if (closed.some((p) => p.number === n)) continue;
      const p = await soft(ro.get(`/pulls/${n}`, { allow404: true }), null);   // 하루가 지났거나 아직 열려 있는 앞 PR
      if (p) closed.push(p);
    }
    for (const c of replacedCandidates(cur, closed, nowMs)) {
      if (used.has(c.number)) continue;
      if (!read.has(c.number)) read.set(c.number, await soft(ro.all(`/issues/${c.number}/comments`), []));
      const cs = read.get(c.number);
      if (!c.sure && !replacesByComment(cur, cs, owner)) continue;
      used.add(c.number);
      out.push(...cs);
      line.push(closed.find((p) => p.number === c.number));
    }
  }
  return out;
}

/** 검수에 넘길 지난 지적: 이 PR의 앞 커밋 것 먼저, 그다음 이어받은 앞 PR 것(앞 PR 것은 지금과 같은 커밋이어도 넣음). */
export function reviewPrevious(own, carried, sha) {
  const mine = C.previousFailFindings(own, sha), has = new Set(mine.map((f) => `${f.path}|${f.body}`));
  return [...mine, ...C.previousFailFindings(carried, "", 24).filter((f) => !has.has(`${f.path}|${f.body}`))];
}

async function reviewPrepare() {
  const env = process.env;
  const ro = client(env.READ_TOKEN, env.GITHUB_REPOSITORY);
  const pr = await ro.get(`/pulls/${env.PR}`);
  if (pr.state !== "open" || pr.head.sha !== env.SHA) { setOutput("skip", "true"); return; }
  setOutput("skip", "false");
  // Codex가 이 커밋에 남긴 지적(인라인 리뷰 댓글)을 재판정 대상으로 넘긴다.
  const codex = (await ro.all(`/pulls/${env.PR}/comments`))
    .filter((c) => C.isTrustedCodex(c.user) && !c.in_reply_to_id && (c.commit_id === env.SHA || c.original_commit_id === env.SHA))
    .map((c) => ({ path: c.path, line: c.line ?? c.original_line ?? null, body: c.body ?? "" }));
  const own = await ro.all(`/issues/${env.PR}/comments`).catch(() => []);
  const previous = reviewPrevious(own, await replacedComments(ro, pr, String(env.GITHUB_REPOSITORY ?? "").split("/")[0]), env.SHA);
  setOutput("prompt", pmReviewPrompt(pr, codex, previous));
}

async function reviewPublish() {
  const env = process.env;
  let r = null, text = "";
  try { text = fs.readFileSync(".orch/REVIEW.json", "utf8"); r = C.parseReviewFile(text); } catch { /* none */ }
  const verdict = r?.verdict ?? "ERROR";
  let limited = null;   // 2.196.0: 사용량 한도로 판정을 못 냈으면 풀리는 시각을 같이 남긴다 → retryReview가 그 뒤 다시 부름
  if (verdict === "ERROR") { try { limited = limitUntil(fs.readFileSync(path.join(env.RUNNER_TEMP ?? ".", "claude-execution-output.json"), "utf8")); } catch { /* 기록 없음 */ } }
  const gh = client(env.READ_TOKEN, env.GITHUB_REPOSITORY);
  // 앞 기록을 못 읽으면 처음 되돌아온 것처럼 안내한다(판정에는 안 쓰는 안내 글이라 검수 결과를 막지 않음).
  const past = verdict === "FAIL" ? await gh.all(`/issues/${env.PR}/comments`).catch(() => []) : [];
  const body = C.claudeReviewComment({ sha: env.SHA, verdict, summary: r ? `${r.summary}\n${probeNote(text)}`.trim() : (limited ? "사용량 한도에 걸려 검수를 끝내지 못했습니다." : "검수 결과 파일이 없거나 형식이 맞지 않습니다."), findings: r?.findings ?? [], runUrl: env.RUN_URL, limitUntil: limited, next: verdict === "FAIL" ? pmFailNext(failCount(past, env.SHA)) : "" });
  await gh.post(`/issues/${env.PR}/comments`, { body });
  console.log(`[pm-merge] review #${env.PR} ${env.SHA.slice(0, 7)}: ${verdict}`);
}

async function mainJson(ro, file) {
  const f = await ro.get(`/contents/${file}?ref=main`, { allow404: true });
  return f?.content ? JSON.parse(Buffer.from(f.content, "base64").toString("utf8")) : null;
}
/** 이 PR이 바꾼 화면 파일. 없으면 [], 못 읽었으면 null(모름 → 이번엔 안 합침, 2.223.0 — 예전엔 못 읽으면 '화면 아님'으로 보고 합쳤다). */
export async function screenFilesOf(ro, prFiles, { fileCount = null, log = console.log } = {}) {
  try {
    const has = !!(await ro.get(`/contents/scripts/screens/run.mjs?ref=main`, { allow404: true }))?.sha;
    return screenFilesIn(prFiles, { impact: has ? await mainJson(ro, "docs/impact-map.json") : null, hasScreens: has, fileCount });
  } catch (e) { log(`[pm-merge] screen files read failed: ${e.message}`); return null; }
}

async function run() {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY;
  const owner = repo.split("/")[0];
  const ro = client(env.READ_TOKEN || env.BOT_PAT, repo);   // 워크플로 토큰: 읽기 + review 잡 디스패치(actions: write)
  const rw = env.BOT_PAT ? client(env.BOT_PAT, repo) : null;
  const sw = C.readSwitches(env);
  const paused = C.gateReason(sw);
  const prs = (await ro.all(`/pulls?state=open&base=main`)).filter((p) => (p.labels ?? []).some((l) => l.name === PM_LABEL));
  const codexLimitedUntil = prs.length ? C.codexLimitMemo(await ro.get(`/labels/${encodeURIComponent(C.CODEX_LIMIT_LABEL)}`, { allow404: true }).catch(() => null)) : null;
  for (const lite of prs) {
    const pr = await ro.get(`/pulls/${lite.number}`);
    const prFiles = await ro.all(`/pulls/${pr.number}/files`), files = C.changedPaths(prFiles);
    const checks = await ro.all(`/commits/${pr.head.sha}/check-runs`);
    const comments = await ro.all(`/issues/${pr.number}/comments`);
    let d = await decideWithCarried(ro, { pr, owner, labels: (pr.labels ?? []).map((l) => l.name), files, checks, comments, codexOn: sw.codex, opusOn: sw.opus, codexLimitedUntil });
    let uiFiles = [];
    if (d.action === "merge") {
      const ui = await screenFilesOf(ro, prFiles, { fileCount: pr.changed_files });
      if (ui === null) d = { action: "wait", reason: "화면 파일을 바꿨는지 못 읽음 — 다음 실행에서 다시 봄" };
      uiFiles = ui ?? [];
      if (uiFiles.length) {
        const c = await ro.get(`/commits/${pr.head.sha}`, { allow404: true }).catch(() => null);
        const events = await ro.all(`/issues/${pr.number}/events`).catch(() => []);
        d = screenHold(d, { uiFiles, approved: screenApproved({ events, owner, sinceIso: c?.commit?.committer?.date ?? null }) });
      }
    }
    console.log(`[pm-merge] #${pr.number} ${d.action}: ${d.reason}`);
    const pfWarn = preflightWarning(pr, (pr.labels ?? []).map((l) => l.name));
    if (pfWarn) {
      console.log(`[pm-merge] #${pr.number} warning: ${pfWarn}`);
      // 지금 합치는 PR은 반영 댓글 한 줄에 같이 적는다(댓글 하나 더 달지 않음). 기다리는 PR만 따로 한 번 알린다.
      if (rw && d.action !== "skip" && d.action !== "merge" && needsNote(comments, PREFLIGHT_MARK)) {
        await rw.post(`/issues/${pr.number}/comments`, { body: `${PREFLIGHT_MARK}\n${C.LOG_MARK}\n⚠️ PM PR 본문에 \`pm-preflight:\` 줄이 없어요. 올리기 전 검사(${PREFLIGHT_CMD}: 문서 맞춤·영향 문서·관련 테스트·버전 겹침)를 돌리고 마지막 줄을 본문에 붙여 주세요. 경고만이고 반영은 막지 않아요.` }).catch((e) => console.log(`[pm-merge] #${pr.number} preflight note failed: ${e.status ?? e.message}`));
      }
    }
    if (rw && shouldDisableAutoMerge(pr, (pr.labels ?? []).map((l) => l.name), d)) await disableAutoMerge(rw, pr, comments);
    if (d.action === "review" && rw && !paused) {
      // review 잡을 먼저 부르고(워크플로 토큰 — BOT_PAT에는 Actions 권한이 없음), 성공했을 때만 요청 표시를 남긴다.
      try {
        await ro.post(`/actions/workflows/pm-merge.yml/dispatches`, { ref: "main", inputs: { review_pr: String(pr.number), sha: pr.head.sha } });
      } catch (e) {
        console.log(`[pm-merge] #${pr.number} review dispatch failed: ${e.status ?? e.message}`);
        continue;
      }
      await rw.post(`/issues/${pr.number}/comments`, { body: `<!-- orch-pm-review-req:v1 ${pr.head.sha} -->\n${C.LOG_MARK}\n🔁 ${d.reason} (커밋 \`${pr.head.sha.slice(0, 7)}\`).` });
      continue;
    }
    if (d.action === "ask-codex" && rw && !paused) {
      // 소유자 토큰으로 불러야 Codex가 응한다. 표시(커밋 sha)로 커밋당 한 번만.
      await rw.post(`/issues/${pr.number}/comments`, { body: `@codex review\n\n<!-- orch-pm-codex-req:v1 ${pr.head.sha} -->` });
      continue;
    }
    if (d.action === "skip" && d.reason.startsWith("사람 반영") && rw && !comments.some((c) => (c.body ?? "").includes(MARK))) {
      await rw.post(`/issues/${pr.number}/comments`, { body: `${MARK}\n${C.LOG_MARK}\n⏸️ PM PR 자동 반영 제외 — ${d.reason}. 확인 후 직접 반영해 주세요.` });
    }
    if (d.reason === CONFLICT_REASON && rw && needsNote(comments, conflictMark(pr.head.sha))) {
      await rw.post(`/issues/${pr.number}/comments`, { body: `${conflictMark(pr.head.sha)}\n${C.LOG_MARK}\n⏸️ PM PR이 main과 충돌해요 — 충돌한 PR에는 CI가 돌지 않아 반영도 멈춰요. main 위로 다시 맞춰(rebase) 올려 주세요.` });
    }
    if (d.reason === RECUR_REASON && rw && needsNote(comments, RECUR_MARK)) {
      await rw.post(`/issues/${pr.number}/comments`, { body: `${RECUR_MARK}\n${C.LOG_MARK}\n⏸️ PM PR 자동 반영 대기 — PR 본문에 \`재발 방지\` 항목(이번에 넣은 테스트·점검 규칙)이 없어요. 본문에 적으면 다음 확인 때 이어서 진행해요.` });
    }
    if (d.screen && rw) {
      // 2.183.1: PM PR 확인 부탁에도 사진 묶음 확인 줄(검수 #872) — 묶음이 늦게 올라오면 다음 순찰에서 pending 줄을 고친다.
      const photos = photoStatus(await readShotIndex((p, o) => ro.get(p, o), pr.number, pr.head.sha));
      const step = screenAskStep({ comments, sha: pr.head.sha, photos, text: () => `${screenAskText({ sha: pr.head.sha, files: uiFiles, where: "이 PR(PR 라벨은 바로 깨우지 못해 다음 순찰 때 반영, 20분 안쪽)", repo, pr: pr.number, photos })}\n${C.LOG_MARK}` });
      if (step?.post) {
        await rw.post(`/issues/${pr.number}/labels`, { labels: [SCREEN_REVIEW] }).catch((e) => console.log(`[pm-merge] #${pr.number} label failed: ${e.status ?? e.message}`));
        await rw.post(`/issues/${pr.number}/comments`, { body: step.post });
      } else if (step?.patch) {
        await rw.patch(`/issues/comments/${step.patch.id}`, { body: step.patch.body }).catch((e) => console.log(`[pm-merge] #${pr.number} photo line update failed: ${e.status ?? e.message}`));
      }
    }
    if (d.action !== "merge" || !rw) continue;
    await mergeNow(rw, pr, comments, `🏁 PM PR 자동 반영 (${d.reason}).${pfWarn ? `\n⚠️ ${pfWarn}` : ""}`);
  }
}

/** GitHub 응답의 이유 한 줄("… -> 405: {\"message\":\"…\"}"). 표식·멘션·링크로 읽히지 않게 글자만. */
const refusedWhy = (e) => { const m = /"message":\s*"((?:[^"\\]|\\.){1,160})/.exec(String(e?.message ?? ""))?.[1]; return m ? ` — ${m.replace(/\\u([0-9a-f]{4})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))).replace(/\\[nrtbf]/g, " ").replace(/[^\p{L}\p{N} .,'-]/gu, " ").replace(/\s+/g, " ").trim()}` : ""; };
export const mergeRefusedMark = (sha) => `<!-- orch-pm-merge-refused:v1 ${sha} -->`;
/** 반영한다. 2.219.0: GitHub이 거절하면(보호 규칙·권한·합칠 수 없음) 커밋마다 한 번 PR에 적는다 — 전에는 실행 기록에만 남아 PR이 왜 안 합쳐지는지 아무도 몰랐다. */
export async function mergeNow(rw, pr, comments, note) {
  try {
    await rw.put(`/pulls/${pr.number}/merge`, { merge_method: "squash", sha: pr.head.sha, commit_title: `${pr.title} (#${pr.number})` });
  } catch (e) {
    console.log(`[pm-merge] #${pr.number} merge failed: ${e.status ?? e.message}`);
    // 첫 요청이 실제로는 합쳤는데 응답만 끊기면(5xx) 다시 보낸 요청이 거절된다. 사람이 그사이 합친 때도 같다 — PR을 다시 읽어 합쳐졌으면 거절이 아니다.
    const live = await rw.get(`/pulls/${pr.number}`).catch(() => null);
    if (live?.merged) return true;
    // 사용량 제한·다른 실행이 합치는 중·main이 막 바뀜은 거절이 아니다. 적으면 커밋마다 한 번뿐인 글 자리를 써 버려 진짜 이유가 안 적힌다
    // 필수 검사가 '아직'인 것(core.requiredChecksPending)도 기다리되, 글·커밋이 30분째 없는데도 그러면 영영 안 오는 검사일 수 있어 적는다
    const passing = e.rateLimited || /already in progress|Base branch was modified/i.test(String(e.message ?? ""))
      || (C.requiredChecksPending(e) && minutesSince(pr.updated_at) < TIMERS.mergeRefusedMin);
    if (!live || passing || ![403, 405, 422].includes(e.status) || !needsNote(comments, mergeRefusedMark(pr.head.sha))) return false;   // 409(그사이 새 커밋)·5xx는 다음 확인이 다시
    await rw.post(`/issues/${pr.number}/comments`, { body: `${mergeRefusedMark(pr.head.sha)}\n${C.LOG_MARK}\n⚠️ 통과했지만 GitHub이 반영을 거절했어요(${e.status}${refusedWhy(e)}). 다음 확인 때 다시 해요. 계속되면 main 보호 규칙이나 토큰 권한을 봐야 해요.` }).catch((e2) => console.log(`[pm-merge] #${pr.number} note failed: ${e2.status ?? e2.message}`));
    return false;
  }
  await rw.post(`/issues/${pr.number}/comments`, { body: `${C.LOG_MARK}\n${note}` }).catch((e) => console.log(`[pm-merge] #${pr.number} note failed: ${e.status ?? e.message}`));
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { run, "review-prepare": reviewPrepare, "review-publish": reviewPublish }[process.argv[2] ?? "run"];
  if (!cmd) { console.error("usage: pm-merge.mjs [run|review-prepare|review-publish]"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
