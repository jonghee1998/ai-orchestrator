import "./test-env.mjs";
// 순찰 하나로(2.21.0, 개선 14번): 규칙마다 '걸리는 예'와 '안 걸리는 예', 그리고 타이머가 다시 흩어지지 않게 하는 점검.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { alertBody, alertSettled, SETTLED_NOTE } from "./repeat-guard.mjs";
import { finalLeft, passedNext, cutStart, CUT_START_MARK, CUT_START_MAX, labelRepair, TIMERS, RULES, CATCH_ACTS, needs, reconcile, reconcileRepo, missedGo, planOpen, planNextBusy, stalePlan, cancelledState, staleRetries, STALE_PLAN_MARK, PLAN_RETRY_MAX, recoverMergedDue, finalSyncOverdue, parkedSince, laneIdle, LANE_HALTED } from "./reconcile.mjs";
import * as C from "./core.mjs";

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NOW = Date.parse("2026-12-11T12:00:00Z");
/** G12 보기: 상태 표식이 있는 소유자(o)의 열린 계획 #7. */
const marked = (status, labels, extra = {}) => ({ number: 7, state: "open", user: { login: "o" }, labels, updated_at: ago(TIMERS.labelRepairMin), body: C.stateMarker({ v: 1, issue: 7, status, updatedAt: extra.saved ?? ago(TIMERS.labelRepairMin) }), ...extra });
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const rules = (acts) => acts.map((a) => `${a.rule}:${a.act}`);
const run = (st, facts, opts = {}) => rules(reconcile(st, facts, { nowMs: NOW, ...opts }));

// 규칙 id → [걸리는 예, 안 걸리는 예]. 아래 '모든 규칙에 예가 있음' 점검이 RULES와 이 표를 맞춘다.
const H = { head: "h1", codexResult: "pass", fallback: false, held: false, url: "u" };
const MARK = "<!-- orch:auto-plan -->";
// G7 판정 도우미: 기본은 '마지막 감사 수정 필요, 2시간 멈춤'인 자동 계획
const sp = ({ idle = 180, auto = true, body = `${MARK}\n계획`, labels = [], title = "[plan] a", reviews = [{ round: 1, hash: "h", verdict: "REVISE" }], retries = 0, hash = "h", next = { next: "revise", final: false }, roundsLeft = true, author = "me", owner = "me", reviseFailed = false, reviseStart = false, runs = [], quick = 0, quickCapNoted = false, gated = false, updatedAt } = {}) =>
  stalePlan({ auto, issue: { number: 155, state: "open", title, body, labels, updated_at: updatedAt ?? ago(idle), user: { login: author } }, owner, autoMark: MARK, reviews, retries, hash, next, roundsLeft, reviseFailed, reviseStart, runs, quick, quickCapNoted, gated, nowMs: NOW });

const CASES = {
  R1: [() => assert.deepEqual(needs({ status: "reviewing", pr: 5 }, NOW), ["review"]),
       () => assert.deepEqual(needs({ status: "reviewing" }, NOW), [])],
  R2: [() => assert.deepEqual(run({ status: "reviewing", pr: 5, updatedAt: ago(TIMERS.reviewIdleMin + 1) }, { review: null }), ["R2:block"]),
       () => assert.deepEqual(run({ status: "reviewing", pr: 5, updatedAt: ago(TIMERS.reviewIdleMin - 1) }, { review: null }), [])],
  R3: [() => assert.deepEqual(run({ status: "reviewing", pr: 5, updatedAt: ago(1), codexReviewFor: "h1", reviewRequestedAt: ago(TIMERS.codexSilentMin + 1) },
         { review: { ...H, codexResult: "none" } }), ["R3:nudgeCodex"]),
       () => {
         const st = { status: "reviewing", pr: 5, updatedAt: ago(1), codexReviewFor: "h1", reviewRequestedAt: ago(TIMERS.codexSilentMin + 1) };
         assert.deepEqual(run({ ...st, nudged: ["h1"] }, { review: { ...H, codexResult: "none" } }), [], "커밋당 한 번");
         assert.deepEqual(run({ ...st, reviewRequestedAt: ago(TIMERS.codexSilentMin - 1) }, { review: { ...H, codexResult: "none" } }), []);
         assert.deepEqual(run(st, { review: { ...H, codexResult: "none", fallback: true } }), [], "대체 검수 중엔 Codex를 다시 부르지 않음");
       }],
  R4: [() => assert.deepEqual(run({ status: "reviewing", pr: 5, updatedAt: ago(TIMERS.reviewIdleMin + 1) }, { review: H }), ["R4:block"]),
       () => {
         assert.deepEqual(run({ status: "reviewing", pr: 5, updatedAt: ago(TIMERS.reviewIdleMin - 1) }, { review: H }), []);
         assert.deepEqual(run({ status: "reviewing", pr: 5, updatedAt: ago(999) }, { review: { ...H, held: true } }), [], "보류 중인 검수는 시간이 가지 않음");
       }],
  R5: [() => {
         assert.deepEqual(reconcile({ status: "fixing", held: { mode: "fix" } }, {}, { nowMs: NOW }), [{ rule: "R5", act: "dispatch", mode: "fix" }]);
         assert.deepEqual(reconcile({ status: "implementing", held: { mode: "implement" } }, {}, { nowMs: NOW }), [{ rule: "R5", act: "dispatch", mode: "implement" }]);
         assert.deepEqual(needs({ status: "implementing", held: { mode: "implement" }, requestedAt: ago(999) }, NOW), [], "보류 중엔 실행 목록을 읽지 않음");
         // 2.214.0: Claude 검수 한도 대기(reviewing + held.mode review·recheck)는 R5로 구현·수정을 다시 맡기지 않음
         for (const status of ["reviewing", "rechecking"]) for (const mode of ["review", "recheck"])
           assert.ok(!reconcile({ status, pr: 5, held: { mode, reason: "Claude 사용량 한도", until: new Date(NOW + 3600e3).toISOString() } }, { review: { ...H, held: true } }, { nowMs: NOW }).some((a) => a.rule === "R5"), `${status}/${mode}`);
       },
       () => assert.deepEqual(run({ status: "implementing", requestedAt: ago(1) }, {}), [])],
  R6: [() => assert.deepEqual(run({ status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false, workEnded: false }), ["R6:recoverPushed"]),
       () => {
         assert.deepEqual(run({ status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: true }), [], "실행 중이면 기다림");
         assert.deepEqual(run({ status: "fixing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false }), [], "수정은 R8만");
       }],
  R7: [() => assert.deepEqual(run({ status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false, workEnded: true }), ["R6:recoverPushed", "R7:redispatch"]) ?? assert.deepEqual(run({ status: "fixing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false, workMissing: true }), ["R7:redispatch"], "시작 안 된 수정도(2.212.0)"),
       () => {
         const st = { status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1), redispatchedAt: ago(1) };
         assert.deepEqual(run(st, { workBusy: false, workEnded: true }), ["R6:recoverPushed"], "한 번만");
         assert.deepEqual(run({ status: "fixing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false, workEnded: true }), [], "끝난 수정은 고친 커밋이 있을 수 있음");
         assert.deepEqual(needs({ status: "fixing" }, NOW), ["workBusy"], "맡긴 시각이 없으면 세지 않음");
         assert.deepEqual(needs(st, NOW), ["workBusy"], "다시 맡긴 뒤엔 끝난 실행을 읽지 않음");
       }],
  R8: [() => {
         assert.deepEqual(run({ status: "fixing", requestedAt: ago(TIMERS.workIdleMin + 1) }, { workBusy: false }), ["R8:recoverPushed", "R8:block"]);
         assert.deepEqual(run({ status: "implementing", requestedAt: ago(TIMERS.workIdleMin + 1), redispatchedAt: ago(30) }, { workBusy: false }),
           ["R6:recoverPushed", "R8:block"], "회수는 한 번만 시도");
       },
       () => {
         assert.deepEqual(run({ status: "fixing", requestedAt: ago(TIMERS.workIdleMin + 1) }, { workBusy: true }), []);
         assert.deepEqual(needs({ status: "fixing", requestedAt: ago(TIMERS.workPushedMin - 1) }, NOW), [], "10분 전엔 실행 목록도 읽지 않음");
       }],
  R9: [() => assert.deepEqual(run({ status: "awaiting_merge", finalPr: 9 }, { finalPr: { open: true, merged: false } }, { auto: true }), ["R9:autoFinal"]),
       () => assert.deepEqual(run({ status: "awaiting_merge", finalPr: 9 }, { finalPr: { open: true, merged: false } }, { auto: false }), ["R11:finalConflict"])],
  R10: [() => {
          assert.deepEqual(run({ status: "finalizing", finalPr: 9 }, { finalPr: { open: true } }), ["R10:evaluateFinal"]);
          assert.deepEqual(run({ status: "rechecking", finalPr: 9 }, { finalPr: { open: true } }), ["R10:evaluateFinal"]);
        },
        () => assert.deepEqual(run({ status: "rechecking", finalPr: 9 }, { finalPr: { open: false, merged: true } }), [], "재검수 중 반영은 이벤트가 처리")],
  R11: [() => assert.equal(finalSyncOverdue(ago(TIMERS.finalSyncMin + 1), NOW), true),
        () => {
          assert.equal(finalSyncOverdue(ago(TIMERS.finalSyncMin - 1), NOW), false);
          assert.deepEqual(run({ status: "finalizing", finalPr: 9 }, { finalPr: { open: true } }), ["R10:evaluateFinal"], "최종 판정 중엔 충돌 정리를 따로 부르지 않음");
        }],
  R12: [() => {
          assert.deepEqual(run({ status: "awaiting_merge", finalPr: 9 }, { finalPr: { open: false, merged: true } }), ["R12:finish"]);
          assert.deepEqual(run({ status: "finalizing", finalPr: 9 }, { finalPr: { open: false, merged: true } }), ["R12:finish"]);
        },
        () => assert.deepEqual(run({ status: "awaiting_merge", finalPr: 9 }, { finalPr: null }), [], "PR을 못 읽으면 아무것도 하지 않음")],
  R13: [() => assert.deepEqual(run({ status: "awaiting_merge", finalPr: 9 }, { finalPr: { open: false, merged: false } }), ["R13:cancelFinal"]),
        () => assert.deepEqual(run({ status: "done", finalPr: 9 }, { finalPr: { open: false, merged: false } }), [])],
  R14: [() => assert.equal(recoverMergedDue(ago(TIMERS.recoverMergedMin), NOW), true),
        () => assert.equal(recoverMergedDue(ago(TIMERS.recoverMergedMin - 1), NOW), false, "막 합쳐진 PR은 이벤트 실행 몫")],
  P: [() => {
        assert.equal(parkedSince({ blockedAt: ago(TIMERS.parkMin), updatedAt: ago(1) }, NOW), true, "중단 뒤 다른 저장이 시계를 되돌리지 않음");
        assert.equal(parkedSince({ updatedAt: ago(TIMERS.parkMin) }, NOW), true, "blockedAt 없는 예전 run");
      },
      () => assert.equal(parkedSince({ blockedAt: ago(TIMERS.parkMin - 1), updatedAt: ago(999) }, NOW), false)],
  G1: [() => assert.deepEqual(rules(reconcileRepo({ auto: true, active: false })), ["G1:startWaiting", "G2:planNext", "G7:stalePlans"]),
       () => {
         assert.deepEqual(rules(reconcileRepo({ auto: true, active: true })), ["G7:stalePlans"], "진행 중이면 G1·G2는 안 함");
         // 2.163.0: 다른 run이 돌고 있어도 기다리는 화면 시안이 있으면 G1(시안만 시작). 수동 모드나 시안이 없으면 안 함.
         assert.deepEqual(rules(reconcileRepo({ auto: true, active: true, mockupWaiting: 1 })), ["G1:startWaiting", "G7:stalePlans"], "2.163.0 기다리는 시안");
         assert.deepEqual(rules(reconcileRepo({ auto: false, active: true, mockupWaiting: 1 })), [], "2.163.0 수동 모드는 안 함");
         assert.deepEqual(rules(reconcileRepo({ auto: true, active: false, mockupWaiting: 2 })), ["G1:startWaiting", "G2:planNext", "G7:stalePlans"], "2.163.0 G1 두 번 넣지 않음");
         assert.deepEqual(rules(reconcileRepo({ auto: true, active: true, codeWaiting: 1 })), ["G1:startWaiting", "G7:stalePlans"], "2.191.1 기다리는 코드 계획");
         assert.deepEqual(rules(reconcileRepo({ auto: true, active: true, codeWaiting: 1, mockupWaiting: 1 })), ["G1:startWaiting", "G7:stalePlans"], "2.191.1 G1 한 번");
         assert.deepEqual(rules(reconcileRepo({ auto: false, active: true, codeWaiting: 2 })), [], "2.191.1 수동 모드는 안 함");
         assert.deepEqual(reconcileRepo({ auto: false, active: false }), []);
       }],
  R15: [() => {
          const st = { status: "blocked", blockKind: "work", blockedAt: ago(5) };
          assert.deepEqual(run(st, {}, { unblockOpen: true }), ["R15:pmUnblock"]);
        },
        () => {
          const st = { status: "blocked", blockKind: "work", blockedAt: ago(5) };
          assert.deepEqual(run(st, {}, { unblockOpen: false }), [], "관문이 닫혀 있으면 기다림");
          assert.deepEqual(run({ ...st, unblockAt: ago(4) }, {}, { unblockOpen: true }), [], "중단당 한 번");
          assert.deepEqual(run({ ...st, blockKind: "final" }, {}, { unblockOpen: true }), [], "최종 PR 문제는 사람 몫");
          assert.deepEqual(run({ ...st, blockKind: "branch" }, {}, { unblockOpen: true }), [], "2.100.6 지워진 통합 브랜치도 사람 몫");
          assert.deepEqual(run({ status: "blocked", blockKind: "work", updatedAt: ago(999) }, {}, { unblockOpen: true }), [], "2.21.0 전에 중단된 run은 깨우지 않음");
        }],
  L1: [() => assert.equal(laneIdle({ status: "reviewing", lanes: {} }), true, "레인이 다 끝났는데 다음 스텝·최종 PR이 안 열림"),
       () => {
         assert.equal(laneIdle({ status: "implementing", lanes: { 2: { status: "implementing" } } }), false, "진행 중인 레인 있음");
         assert.equal(laneIdle({ status: "implementing", lanes: null }), false, "순차 run");
         assert.equal(laneIdle({ status: "implementing" }), false, "순차 run(예전 상태)");
         for (const status of LANE_HALTED) assert.equal(laneIdle({ status, lanes: {} }), false, `${status}는 건드리지 않음`);
       }],
  L2: [() => { assert.equal(passedNext({ status: "implementing", step: 1, passed: { 1: 5 } }, { steps: [{ id: 1 }, { id: 2 }] }), 2, "그새 스텝이 늘면 그 스텝부터"); assert.equal(finalLeft({ status: "implementing", pr: null, lanes: null, passed: { 1: 5 } }, { steps: [{ id: 1 }] }), true, "모두 통과했는데 최종 PR이 없음"); },
       () => {
         assert.equal(passedNext({ status: "implementing", step: 2, passed: { 1: 5 } }, { steps: [{ id: 1 }, { id: 2 }] }), null, "다음 스텝을 만드는 중");
         assert.equal(finalLeft({ status: "implementing", passed: {} }, { steps: [{ id: 1 }] }), false, "아직 만드는 중");
         assert.equal(finalLeft({ status: "finalizing", finalPr: 9, passed: { 1: 5 } }, { steps: [{ id: 1 }] }), false, "최종 PR이 있음");
         assert.equal(finalLeft({ status: "implementing", passed: { 1: 5 } }, null), false, "계획을 못 읽음");
       }],
  G3: [() => assert.deepEqual(rules(reconcileRepo({ auto: false, active: true, pmPrs: 1 })), ["G3:pmMerge"], "자동 모드와 무관"),
       () => assert.deepEqual(reconcileRepo({ auto: false, active: true, pmPrs: 0 }), [])],
  G4: [() => assert.deepEqual(rules(reconcileRepo({ hasToken: true })), ["G4:tokenCheck", "G5:setupCheck", "G9:doneBoards"], "할 일이 없어도 토큰은 봄"),
       () => assert.deepEqual(reconcileRepo({ hasToken: false }), [], "토큰이 없으면 엔진 자체가 실패로 드러남")],
  G5: [() => assert.ok(rules(reconcileRepo({ hasToken: true })).includes("G5:setupCheck"), "할 일이 없어도 설정은 봄"),
       () => assert.ok(!rules(reconcileRepo({ hasToken: false })).includes("G5:setupCheck"), "Issue를 쓸 토큰이 없으면 건너뜀")],
  G6: [() => assert.deepEqual(rules(reconcileRepo({ hub: true })), ["G6:keeperCheck"], "허브는 할 일이 없어도 지킴이를 봄"),
       () => assert.ok(!rules(reconcileRepo({ hasToken: true, auto: true, pmPrs: 1 })).includes("G6:keeperCheck"), "프로젝트 저장소는 지킴이가 없음")],
  G7: [() => {
         // 2026-12-05 ai-teaching #155: 감사 '수정 필요' 뒤 수정 실행이 취소되어 6일 멈춤 → 낡았으니 닫고 새 계획
         assert.equal(sp({ idle: 6 * 1440 }).act, "close");
         assert.deepEqual(sp({ idle: TIMERS.planIdleMin }), { act: "revise", final: false, reason: "감사가 수정 필요인데 수정하지 않음" });
         assert.equal(sp({ next: { next: "revise", final: true } }).final, true, "마지막 라운드면 고친 뒤 바로 시작");
         assert.equal(sp({ next: { next: "go" } }).act, "go", "감사 OK인데 시작 안 됨");
         assert.equal(sp({ reviews: [] }).act, "review", "감사가 한 번도 안 돎");
         assert.equal(sp({ reviews: [{ round: 1, hash: "old" }] }).act, "review", "고친 계획을 감사하지 않음");
         assert.equal(sp({ reviews: [{ round: 3, hash: "old" }], roundsLeft: false }).act, "close", "감사 라운드를 다 씀");
         assert.equal(sp({ retries: PLAN_RETRY_MAX }).act, "close", "다시 부르기를 다 씀");
         assert.equal(sp({ hash: null }).act, "close", "계획 형식 오류");
         assert.equal(sp({ next: null }).act, "close", "판정 없는 감사");
         // 2.63.0 검수: 마지막 감사가 실패(ERROR)면 수정을 헛되이 부르지 않고 바로 닫음(next가 revise로 잘못 와도)
         assert.deepEqual(sp({ reviews: [{ round: 1, hash: "h", verdict: "ERROR" }] }), { act: "close", reason: "마지막 감사가 판정 없이 끝남" }, "실패한 감사 뒤에는 수정을 부르지 않음");
         assert.equal(sp({ reviews: [{ round: 1, hash: "h" }], next: { next: "go" } }).act, "close", "판정 없는 감사로는 시작하지 않음");
         assert.ok(rules(reconcileRepo({ auto: true, active: true })).includes("G7:stalePlans"), "run이 돌고 있어도 봄");
         // 2.82.1 PD #183·허브 #508: PM 자동 수정이 고친 계획을 쓰지 못함(목표가 바뀜) → plan-revise는 '이미 반영함'으로 건너뜀.
         // 2시간씩 두 번 다시 부르지 않고 순찰 한 번(20분) 뒤 닫는다.
         assert.deepEqual(sp({ reviseFailed: true, idle: TIMERS.planReviseFailMin }), { act: "close", reason: "PM 자동 수정이 감사 지적으로 고친 계획을 쓰지 못함(다시 불러도 같은 결과)" });
         assert.equal(sp({ reviseFailed: true, idle: TIMERS.planIdleMin }).act, "close", "2시간 뒤에도 다시 부르지 않고 닫음");
       },
       () => {
         assert.equal(sp({ idle: TIMERS.planIdleMin - 1 }), null, "아직 진행 중일 수 있음");
         // 2.82.1: 바로 닫는 건 '수정 실패' 표시가 지금 계획(같은 해시)·REVISE 감사에 붙었을 때만
         assert.equal(sp({ reviseFailed: true, idle: TIMERS.planReviseFailMin - 1 }), null, "방금 실패 — 순찰 한 번은 기다림");
         assert.equal(sp({ reviseFailed: true, idle: 30, reviews: [{ round: 1, hash: "old", verdict: "REVISE" }] }), null, "계획이 고쳐졌으면 새 감사 차례");
         assert.equal(sp({ reviseFailed: true, idle: 30, reviews: [{ round: 1, hash: "h", verdict: "OK" }], next: { next: "go" } }), null, "감사 OK면 시작 차례(2시간 규칙)");
         assert.equal(sp({ reviseFailed: true, idle: 30, hash: null }), null, "형식 오류는 2시간 규칙대로");
         assert.equal(sp({ auto: false }), null, "자동 모드가 아니면 사람 몫");
         assert.equal(sp({ body: "사람이 쓴 계획" }), null, "사람이 쓴 계획은 실패한 실행이 없으면 건드리지 않음");
         for (const l of ["orch:go", "orch:wait", "orch:run", "orch:blocked", "orch:done", "orch:cancel"]) assert.equal(sp({ labels: [{ name: l }] }), null, `${l}: 이미 시작됐거나 G1이 이어 줄 차례`);
         // 공개 저장소: 소유자가 아닌 사람이 자동 계획 표시를 흉내 낸 Issue는 다시 잇지 않음(감사·수정·시작 모두)
         assert.equal(sp({ author: "stranger" }), null, "소유자가 쓴 Issue만");
         assert.equal(sp({ owner: "" }), null, "소유자를 모르면 손대지 않음");
         // 다시 부르기 횟수는 순찰 자신(소유자)이 단 표시 댓글만 센다
         const cm = (login, body = `${STALE_PLAN_MARK}\n🔁`) => ({ user: { login }, body });
         assert.equal(staleRetries([cm("me"), cm("stranger"), cm("stranger"), cm("me", "그냥 댓글")], "me"), 1);
         assert.equal(staleRetries([cm("stranger"), cm("stranger")], "me"), 0, "남의 표시로 다시 부르기를 다 쓴 것처럼 만들 수 없음");
         assert.equal(staleRetries([], undefined), PLAN_RETRY_MAX, "누가 믿을 만한지 모르면 더 부르지 않음");
         assert.equal(sp({ title: "버그 신고" }), null, "계획이 아님");
         assert.equal(stalePlan({ auto: true, issue: { state: "open", title: "[plan] a", body: MARK, labels: [], user: { login: "me" } }, owner: "me", autoMark: MARK, hash: "h", next: { next: "go" }, nowMs: NOW }), null, "바뀐 시각을 모르면 멈췄다고 보지 않음");
         assert.ok(!rules(reconcileRepo({ auto: false, hasToken: true })).includes("G7:stalePlans"));
         // 일시정지·주간 잠금이면 감사가 건너뛰므로 G7도 쉰다(안 그러면 사람 없이 계획 닫기·새 계획이 되풀이됨)
         assert.ok(!rules(reconcileRepo({ auto: true, active: true, gated: true })).includes("G7:stalePlans"), "일시정지 중에는 멈춘 계획을 건드리지 않음");
       }],
  // 2.88.0 ai-teaching #291: 원인 run #287이 끝까지 통과했는데 사람이 닫을 때까지 알림이 새 계획을 막았다.
  G8: [() => {
         assert.ok(rules(reconcileRepo({ alertOpen: true })).includes("G8:alertSettle"), "자동 모드와 무관");
         const al = { body: alertBody({ owner: "o", repo: "r", items: [{ key: "k", reason: "검증 3회 연속 실패", runs: [287, 290], first: ago(60), last: ago(30) }] }) };
         const done = (n) => ({ number: n, state: "closed", labels: [{ name: C.LABELS.done }] });
         assert.deepEqual([alertSettled(al, { 287: done(287), 290: done(290) })].map((s) => [s.close, s.runs, s.proof]), [[true, [287, 290], null]]);
         assert.match(SETTLED_NOTE([287]), /#287.*끝까지 통과.*다시 열려요/);
       },
       () => {
         assert.ok(!rules(reconcileRepo({ alertOpen: false, hasToken: true, auto: true })).includes("G8:alertSettle"));
         const al = { body: alertBody({ owner: "o", repo: "r", items: [{ key: "k", reason: "x", runs: [287, 290], first: ago(60), last: ago(30) }] }) };
         const done = { state: "closed", labels: [{ name: C.LABELS.done }] };
         assert.equal(alertSettled(al, { 287: done, 290: { state: "open", labels: [{ name: C.LABELS.blocked }] } }).close, false, "하나라도 아직 멈춤");
         assert.equal(alertSettled(al, { 287: done, 290: { state: "closed", labels: [{ name: "orch:cancel" }] } }).close, false, "취소된 run은 고쳐진 게 아님");
         assert.equal(alertSettled(al, { 287: done, 290: null }).close, false, "못 읽으면 닫지 않음");
         assert.equal(alertSettled({ body: "그냥 Issue" }, {}).close, false, "적힌 run이 없으면 닫지 않음");
         const src = fs.readFileSync(path.join(HUB, "scripts/orch/main.mjs"), "utf8");
         assert.match(src, /alertOpen: alerts\.length > 0/, "순찰이 열린 알림을 넘김");
         assert.match(src, /a\.act === "alertSettle"\) await settleAlerts\(alerts\)/, "G8 연결");
       }],
  // 2.97.0 ai-teaching #190: 12-06에 끝나 닫히고 orch:done인데 본문은 '⛔ 중단 — 판단 필요'로 남아 상황판이 멈춘 계획처럼 보임.
  G9: [() => {
         assert.ok(rules(reconcileRepo({ hasToken: true })).includes("G9:doneBoards"), "자동 모드·일시정지와 무관하게 늘 봄");
         assert.ok(rules(reconcileRepo({ hasToken: true, auto: true, active: true, gated: true })).includes("G9:doneBoards"), "일시정지 중에도 표시는 맞춤");
         const issue = (status, extra = {}) => ({ number: 190, state: "closed", labels: [{ name: C.LABELS.done }], body: C.stateMarker({ v: 1, status, step: 1 }), ...extra });
         for (const st of ["blocked", "implementing", "reviewing", "fixing", "finalizing", "awaiting_merge", "cancelled"]) assert.equal(C.staleDoneBoard(issue(st)), true, st);
         const src = fs.readFileSync(path.join(HUB, "scripts/orch/main.mjs"), "utf8");
         assert.match(src, /a\.act === "doneBoards"\) await syncDoneBoards\(\)/, "G9 연결");
       },
       () => {
         assert.ok(!rules(reconcileRepo({ hasToken: false })).includes("G9:doneBoards"), "Issue를 쓸 토큰이 없으면 건너뜀");
         const issue = (status, extra = {}) => ({ number: 7, state: "closed", labels: [{ name: C.LABELS.done }], body: C.stateMarker({ v: 1, status }), ...extra });
         assert.equal(C.staleDoneBoard(issue("done")), false, "이미 완료로 맞음");
         const doneEmpty = issue("done"); doneEmpty.body += "\n<!-- orch-board:start -->\n### 진행 상황 (orchestrator)\n- [ ] Step 1. a\n- [ ] Step 2. b\n<!-- orch-board:end -->";
         assert.equal(C.staleDoneBoard(doneEmpty), true, "2.98.4: 완료인데 진행 칸이 빈 채(#190)");
         const doneFull = issue("done"); doneFull.body += "\n<!-- orch-board:start -->\n### 진행 상황 (orchestrator)\n- [x] Step 1. a — 완료\n- [x] Step 2. b — 완료\n<!-- orch-board:end -->";
         assert.equal(C.staleDoneBoard(doneFull), false, "2.98.4: 모두 체크면 조용함");
         const planText = issue("done"); planText.body = "- [ ] 계획 설명 속 체크 칸\n" + planText.body;
         assert.equal(C.staleDoneBoard(planText), false, "진행 상황 블록 밖 체크 칸은 보지 않음");
         assert.equal(C.staleDoneBoard(issue("blocked", { state: "open" })), false, "열린 계획은 본문이 사실(다시 돌리는 중일 수 있음)");
         assert.equal(C.staleDoneBoard(issue("blocked", { labels: [{ name: C.LABELS.blocked }] })), false, "orch:done 없이 닫힌 계획은 건드리지 않음");
         assert.equal(C.staleDoneBoard(issue("blocked", { pull_request: {} })), false, "PR은 계획이 아님");
         assert.equal(C.staleDoneBoard({ number: 8, state: "closed", labels: [{ name: C.LABELS.done }], body: "상태 블록 없음" }), false, "진행 표시가 없으면 맞출 것도 없음");
       }],
  // 2.139.0 시험장 #837(12-19): orch:go 라벨 이벤트 실행이 허브 엔진 내려받기 403 세 번으로 실패 → 계획이 아무도 모르게 시작 안 됨.
  G10: [() => {
         assert.ok(rules(reconcileRepo({ goLeft: 1 })).includes("G10:missedGo"), "자동 모드와 무관(사람이 붙인 orch:go도)");
         assert.ok(rules(reconcileRepo({ goLeft: 1, auto: true, active: true })).includes("G10:missedGo"), "run이 돌고 있어도 봄(시작은 start()가 차례를 정함)");
         const plan = { number: 837, title: "[plan] x", state: "open", user: { login: "o" }, labels: [{ name: "orch:go" }], updated_at: ago(TIMERS.missedGoMin) };
         assert.equal(missedGo({ issue: plan, owner: "o", goActor: "o", nowMs: NOW }), true, "소유자가 붙인 orch:go가 10분째 그대로");
         assert.equal(missedGo({ issue: { ...plan, labels: ["orch:go", "orch:blocked", "orch:run"] }, owner: "o", goActor: "o", nowMs: NOW }), true, "멈춘 run 재개용 orch:go도");
         const src = fs.readFileSync(path.join(HUB, "scripts/orch/main.mjs"), "utf8");
         assert.match(src, /goLeft: goLeft\.length/, "순찰이 orch:go 계획 수를 넘김");
         assert.match(src, /a\.act === "missedGo"\) await startMissedGo\(goLeft\)/, "G10 연결");
         assert.match(src, /R\.missedGo\(\{ issue, owner: OWNER, goActor, events \}\)[\s\S]{0,600}await start\(run, OWNER\)/, "판정 뒤 start()로 시작(소유자 기준 그대로)");
       },
       () => {
         assert.ok(!rules(reconcileRepo({ goLeft: 0, auto: true, hasToken: true })).includes("G10:missedGo"), "orch:go 계획이 없으면 안 봄");
         assert.ok(!rules(reconcileRepo({ goLeft: 2, gated: true })).includes("G10:missedGo"), "일시정지·주간 잠금이면 시작해도 멈추므로 건너뜀");
         const plan = { number: 9, title: "[plan] x", state: "open", user: { login: "o" }, labels: [{ name: "orch:go" }], updated_at: ago(TIMERS.missedGoMin) };
         const no = (issue, extra = {}, why) => assert.equal(missedGo({ issue, owner: "o", goActor: "o", nowMs: NOW, ...extra }), false, why);
         no({ ...plan, updated_at: ago(TIMERS.missedGoMin - 1) }, {}, "막 붙임 — 라벨 이벤트 실행이 아직 줄 서 있을 수 있음");
         no(plan, { goActor: "x" }, "소유자가 아닌 사람이 붙인 orch:go");
         no(plan, { goActor: null }, "누가 붙였는지 모르면 시작 안 함");
         no({ ...plan, user: { login: "x" } }, {}, "소유자가 쓰지 않은 계획");
         no({ ...plan, labels: [{ name: "orch:run" }] }, {}, "orch:go가 없음(start()가 이미 뗌)");
         no({ ...plan, labels: [{ name: "orch:go" }, { name: "orch:cancel" }] }, {}, "취소 라벨이 같이 있으면 사람 몫");
         no({ ...plan, state: "closed" }, {}, "닫힌 계획");
         no({ ...plan, title: "버그" }, {}, "[plan]이 아님");
         no({ ...plan, pull_request: {} }, {}, "PR");
         no({ ...plan, updated_at: undefined }, {}, "바뀐 시각을 모르면 안 함");
       }],
  // 2.141.0 12-19 퀀트 #557·#558·#560·#562: 계획도 orch:pm도 아닌 PR로 직접 반영 → 엔진 검수·사파리 화면 검사·화면 시안이 안 따라감.
  G14: [() => assert.ok(rules(reconcileRepo({ askLeft: true })).includes("G14:askPlan"), "자동 모드·진행 중인 run과 무관"),
        () => { assert.ok(!rules(reconcileRepo({ askLeft: false, auto: true })).includes("G14:askPlan")); assert.ok(!rules(reconcileRepo({ askLeft: true, gated: true })).includes("G14:askPlan"), "일시정지면 다음에"); }],
  G13: [() => { assert.ok(rules(reconcileRepo({ cutLeft: 1 })).includes("G13:cutStarts")); assert.equal(cutStart(cut()), "again"); },
        () => { assert.ok(!rules(reconcileRepo({ cutLeft: 0 })).includes("G13:cutStarts")); assert.ok(!rules(reconcileRepo({ cutLeft: 1, gated: true })).includes("G13:cutStarts"), "일시정지면 다음에"); }],
  G12: [() => assert.equal(labelRepair(marked("blocked", ["orch:run"]), "o", NOW)?.act, "labels"),
        () => assert.equal(labelRepair(marked("blocked", ["orch:run", "orch:blocked"]), "o", NOW), null)],
  G11: [() => {
         assert.ok(rules(reconcileRepo({ watchOutside: true, hasToken: true })).includes("G11:outsideWork"), "순찰마다 봄");
         assert.ok(rules(reconcileRepo({ watchOutside: true, hasToken: true, gated: true, auto: false })).includes("G11:outsideWork"), "일시정지·수동 모드여도 알림은 함");
         const src = fs.readFileSync(path.join(HUB, "scripts/orch/main.mjs"), "utf8");
         assert.match(src, /watchOutside: true/, "순찰이 G11을 켬");
         assert.match(src, /a\.act === "outsideWork"\) await checkOutsideWork\(\)/, "G11 연결");
       },
       () => {
         assert.ok(!rules(reconcileRepo({ watchOutside: true, hasToken: false })).includes("G11:outsideWork"), "Issue를 쓸 토큰이 없으면 건너뜀");
         assert.ok(!rules(reconcileRepo({ hasToken: true })).includes("G11:outsideWork"), "켜지 않으면 안 봄(기존 호출 그대로)");
       }],
  // 2.95.5: planOpen은 판정 함수(C.blocksNextPlan)를 받아 세기만 한다.
  G2: [() => {
         assert.equal(planOpen([{ title: "[plan] a", state: "open", labels: [], body: '<!-- orch-state:v1 {"v":1,"status":"cancelled"} -->' }], C.blocksNextPlan), false, "취소된 계획만 있으면 plan-next를 부름");
         assert.equal(planOpen([{ title: "[plan] a", state: "open", labels: [], pull_request: {} }], C.blocksNextPlan), false, "PR은 계획이 아님");
       },
       () => assert.equal(planOpen([{ title: "[plan] a", state: "open", labels: [], body: "" }], C.blocksNextPlan), true)],
};

for (const [id, [fires, quiet]] of Object.entries(CASES)) {
  test(`순찰 ${id}: 걸리는 예`, fires);
  test(`순찰 ${id}: 안 걸리는 예`, quiet);
}

function cut(over = {}, { labels = [], at = 11, idle = 11, user = "o", actor = "o" } = {}) {   // 2.226.0 시작하다 끊긴 계획
  return { owner: "o", nowMs: NOW, comments: [], events: [{ event: "labeled", label: { name: "orch:starting" }, actor: { login: actor }, created_at: ago(at) }],
    issue: { number: 1, title: "[plan] x", state: "open", user: { login: user }, labels: ["orch:starting", ...labels], updated_at: ago(idle) }, ...over };
}
test("2.260.0 한 줄 [순서] 취소하고 바로 새로 시작하다 끊긴 계획: 저장 시각이 시작 표시보다 늦게 보여도(러너 시계·초 단위 라벨 시각) 라벨을 붙인 차례로 다시 시작한다. 시작 뒤에 취소를 붙였으면 표시만 뗀다", () => {
  const t = (s) => new Date(Date.UTC(2026, 11, 25, 0, 0, 0) + s * 1000).toISOString(), ev = (name, s) => ({ event: "labeled", label: { name }, actor: { login: "o" }, created_at: t(s) });
  const run = (events, one, updatedAt = t(10.9)) => cutStart({ issue: { state: "open", user: { login: "o" }, updated_at: t(11), labels: [{ name: "orch:starting" }] }, state: { status: "cancelled", updatedAt }, events, comments: [], owner: "o", nowMs: Date.parse(t(3600)), one });
  const again = [ev("orch:cancel", 5), ev("orch:go", 6), ev("orch:starting", 10)], stop = [ev("orch:go", 5), ev("orch:starting", 6), ev("orch:cancel", 7)];
  assert.equal(run(again, true), "again"); assert.equal(run(stop, true), "clear"); assert.equal(run(stop, true, t(5)), "clear");
  assert.equal(run([ev("orch:starting", 10)], true), "clear", "취소 라벨 없이 취소된 계획은 시각으로"); assert.equal(run(again, false), "clear", "끄면 전처럼 시각으로");
});

test("2.226.0 [경계·없음·순서] 시작하다 끊긴 계획(G13): 10분 전·모르는 시각은 기다리고, 저장됐거나 남이 붙였거나 취소·닫기가 뒤에 온 것은 표시만 떼고, 하루 3번 뒤엔 멈춤", () => {
  const is = (want, ...a) => assert.equal(cutStart(cut(...a)), want, JSON.stringify(a));
  is("again"); is("again", {}, { idle: TIMERS.missedGoMin }); is(null, {}, { idle: TIMERS.missedGoMin - 1 });
  const plain = cut(); is(null, { issue: { ...plain.issue, updated_at: undefined } }); is(null, { issue: { ...plain.issue, state: "closed" } }); is(null, { issue: { ...plain.issue, labels: [] } });
  const st = (status, savedAt) => ({ state: { status, updatedAt: savedAt, blockedAt: savedAt } });
  for (const status of ["implementing", "rechecking", "awaiting_merge"]) is("clear", st(status, ago(500)));
  for (const status of ["blocked", "cancelled", "done"]) { is("clear", st(status, ago(11))); is("clear", st(status, ago(5))); is("again", st(status, ago(12))); }
  is("again", { state: { status: "blocked", updatedAt: ago(5), blockedAt: ago(500) } }); is("again", { state: { status: "blocked", updatedAt: ago(5) } });   // 멈춘 채 순찰이 다른 값을 저장한 것은 시작이 아님
  is("clear", {}, { labels: ["orch:cancel"] }); 
  const asked = (min) => ({ ...st("done", ago(500)), events: [...cut().events, { event: "labeled", label: { name: "orch:cancel" }, created_at: ago(min) }] });
  is(null, asked(TIMERS.cancelWaitMin - 1), { labels: ["orch:cancel"] }); is("clear", asked(TIMERS.cancelWaitMin), { labels: ["orch:cancel"] }); is("clear", asked(1), { labels: ["orch:cancel"], user: "x" }); is("clear", st("done", ago(500)), { labels: ["orch:cancel"] });   // 취소 실행이 실패해도 끝없이 기다리지 않음(붙인 때를 모르면 바로 뗌)
  const closed = cut(); is("clear", { events: [...closed.events, { event: "closed" }] }); is("again", { events: [{ event: "closed" }, ...closed.events] });
  is("clear", {}, { labels: ["orch:go"] }); is("clear", {}, { labels: ["orch:wait"] });
  is("clear", {}, { user: "x" }); is("clear", {}, { actor: "x" });
  const told = (mins) => mins.map((m) => ({ body: CUT_START_MARK, created_at: ago(m) }));
  is("again", { comments: told([20, 40]) }); is("stop", { comments: told([20, 40, 60]) }); is("again", { comments: told([20, 40, 24 * 60]) }, {}); assert.equal(CUT_START_MAX, 3);
});

test("모든 순찰 규칙에 걸리는/안 걸리는 예가 있음", () => {
  assert.deepEqual(Object.keys(CASES).sort(), RULES.map((r) => r.id).sort());
});

test("설명서 순찰 표에 모든 규칙 id가 있음", () => {
  const manual = fs.readFileSync(path.join(HUB, "docs/ORCH_MANUAL.md"), "utf8");
  for (const r of RULES) assert.match(manual, new RegExp(`\\n\\| ${r.id} \\|`), `ORCH_MANUAL 순찰 표에 ${r.id} 없음`);
});

test("사람 판단 대기 시간은 순찰 표의 값(core.PARK_AFTER_MIN === TIMERS.parkMin)", () => {
  assert.equal(C.PARK_AFTER_MIN, TIMERS.parkMin);
  const issue = (st) => ({ labels: [{ name: C.LABELS.blocked }], body: C.stateMarker({ v: 1, ...st }) });
  assert.equal(C.isParked(issue({ status: "blocked", blockedAt: ago(TIMERS.parkMin), updatedAt: ago(1) }), NOW), true);
  assert.equal(C.isParked(issue({ status: "blocked", blockedAt: ago(1), updatedAt: ago(999) }), NOW), false);
});

// ---- 재발 방지: 타이머·잠자는 대기·cron이 다시 흩어지지 않게

const engineFiles = () => fs.readdirSync(path.join(HUB, "scripts/orch")).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"));
// 잠금의 낡음 판정(lock·codex-lock)은 순찰 타이머가 아니다. pm-merge의 기다림 2개도 2.22.0부터 TIMERS에서 온다.
const TIMER_FILES = new Set(["reconcile.mjs", "lock.mjs", "codex-lock.mjs"]);
const BOUNDS = new Set(["LIMIT_MAX_MS", "WEEK_AHEAD_MAX_MS", "OPEN_GRACE_MS", "OWN_READ_MS"]);   // 한도·주간 초기화 시각이 말이 되는지 보는 상한, 도구 시간 기록의 같이 부른 호출 여유(tool-time 2.174.0), 쓴 뒤 같은 토큰으로 읽는 동안(github 2.240.0) — 기다림이 아님

test("순찰 타이머는 reconcile.mjs 한 곳에만(분·밀리초 상수, minutesSince)", () => {
  for (const f of engineFiles()) {
    if (TIMER_FILES.has(f)) continue;
    const src = fs.readFileSync(path.join(HUB, "scripts/orch", f), "utf8");
    for (const m of src.matchAll(/\b([A-Z][A-Z0-9_]*_(?:MIN|MS))\s*=\s*\d/g)) {
      assert.ok(BOUNDS.has(m[1]), `${f}: 타이머 상수 ${m[1]} — reconcile.mjs TIMERS로 옮기기`);
    }
    assert.doesNotMatch(src, /(const|function)\s+minutesSince\b/, `${f}: 자체 minutesSince — reconcile.mjs 것을 쓰기`);
  }
});

test("잠자는 wait.yml을 다시 부르지 않음(2.21.0)", () => {
  for (const f of engineFiles()) {
    assert.doesNotMatch(fs.readFileSync(path.join(HUB, "scripts/orch", f), "utf8"), /wait\.yml\/dispatches/, `${f}: wait.yml 디스패치`);
  }
  const wfDir = path.join(HUB, ".github/workflows");
  for (const f of fs.readdirSync(wfDir).filter((x) => x.startsWith("engine-"))) {
    const y = fs.readFileSync(path.join(wfDir, f), "utf8");
    assert.doesNotMatch(y, /wait\.yml\/dispatches/, `${f}: wait.yml 디스패치`);
    assert.doesNotMatch(y, /\bsleep\s+"?\$/, `${f}: 잡 안에서 변수만큼 잠자기`);
  }
});

test("cron은 정해진 워크플로에만(순찰이 타이머를 맡음)", () => {
  const wfDir = path.join(HUB, ".github/workflows");
  const allowed = new Set(["orchestrator.yml", "usage.yml", "retro.yml", "canary.yml", "codex-keepalive.yml", "keeper.yml", "health.yml"]);   // keeper: 매시 다시 띄우기만(2.26.0), health: 매일 아침 받침(2.47.0)   // pm-merge는 2.22.0부터 순찰 G3
  for (const f of fs.readdirSync(wfDir).filter((x) => x.endsWith(".yml"))) {
    if (/\n  schedule:/.test(fs.readFileSync(path.join(wfDir, f), "utf8"))) assert.ok(allowed.has(f), `${f}: 새 cron — 순찰 규칙(reconcile.mjs)으로`);
  }
});

test("pm-merge 기다림은 순찰 타이머 표의 값(2.22.0)", async () => {
  const pm = await import("./pm-merge.mjs");
  assert.equal(pm.CODEX_WAIT_MS, TIMERS.pmCodexWaitMin * 60_000);
  assert.equal(pm.REVIEW_RETRY_MS, TIMERS.pmReviewRetryMin * 60_000);
});

test("순찰은 한 줄로 선다: 정기·푸시·수동 순찰은 같은 동시 실행 그룹, PR 없는 workflow_run은 따로(2.22.0)", () => {
  const y = fs.readFileSync(path.join(HUB, ".github/workflows/engine-orchestrator.yml"), "utf8");
  const g = /\n      group: (.*)/.exec(y)?.[1] ?? "";
  assert.match(g, /\|\| 'patrol'\) \}\}$/, "순찰은 'patrol' 그룹");
  // 2.260.0 한 줄: 줄 이름·시간 상한·엔진에 주는 값이 같은 스위치를 본다(다르면 한 줄이 아닌데 전부 보거나, 한 줄인데 자기 계획만 본다)
  const on = "(vars.ORCH_ONE_QUEUE || inputs.one_queue)", adv = y.slice(y.indexOf("  advance:"), y.indexOf("  screens-publish:"));
  assert.ok(g.startsWith(`\${{ ${on} == 'on' && 'orch-one' || format('orch-{0}', `), g); assert.ok(adv.includes(`timeout-minutes: \${{ ${on} == 'on' && 20 || 10 }}`)); assert.match(adv, /ORCH_ONE_QUEUE: \$\{\{ vars\.ORCH_ONE_QUEUE \|\| inputs\.one_queue \}\}/);
  assert.match(y, /^      one_queue: \{ required: false, type: string, default: '' \}/m); assert.match(adv, /cancel-in-progress: false/, "도는 판단은 끊지 않는다");
  assert.doesNotMatch(g, /github\.event_name \}\}$/, "이벤트 이름별 그룹이면 schedule·push 순찰이 동시에 돈다");
  assert.match(g, /github\.event_name == 'workflow_run' && 'workflow_run'/, "PR 없는 workflow_run 이 순찰에 밀려나지 않게");
});

test("순찰 보충(CATCH_ACTS)은 규칙이 실제로 내는 행동이고, 주간 회고가 그 로그를 센다 (2.22.0)", async () => {
  const acts = new Set([
    ...reconcile({ status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false, workEnded: true }, { nowMs: NOW }),
    ...reconcile({ status: "awaiting_merge", finalPr: 9 }, { finalPr: { open: false, merged: true } }, { nowMs: NOW }),
    ...reconcile({ status: "awaiting_merge", finalPr: 9 }, { finalPr: { open: false, merged: false } }, { nowMs: NOW }),
  ].map((a) => a.act));
  for (const a of CATCH_ACTS) assert.ok(acts.has(a), `CATCH_ACTS의 ${a}를 내는 규칙이 있음`);
  const { classify } = await import("../retro.mjs");
  assert.deepEqual(classify("🩺 순찰 보충 (R6): 이벤트가 놓친 일을 순찰이 이어 갔습니다."), ["patrol_catch"]);
  const main = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(main, /🩺 순찰 보충 \(\$\{rule\}\)/, "main.mjs 로그 문구가 회고 분류와 같음");
});

test("G7 싼 판정 (2.82.1 검수): stalePlanCandidate가 stalePlan이 움직일 계획을 하나도 걸러내지 않음", async () => {
  const { stalePlanCandidate } = await import("./reconcile.mjs");
  const cand = ({ idle, ...o }) => stalePlanCandidate({ auto: true, issue: { number: 155, state: "open", title: "[plan] a", body: `${MARK}\n계획`, labels: [], updated_at: ago(idle), user: { login: "me" }, ...o }, owner: "me", autoMark: MARK, nowMs: NOW });
  // 순찰 주기(20분)마다 지나가는 모든 멈춘 시간에서: 전체 판정이 무언가 하면 싼 판정도 통과해야 한다
  // 2.156.0: 실패한 감사·수정 실행 뒤 빠른 다시 부르기(15분)도 걸러내면 안 된다
  const failedRun = [{ display_title: "plan-revise #155", status: "completed", conclusion: "failure", created_at: ago(30) }];
  for (const idle of [0, 14, 15, 19, 20, 30, 60, 119, 120, 200, 1440, 2000]) {
    for (const reviseFailed of [false, true]) {
      for (const runs of [[], failedRun]) {
        const full = sp({ idle, reviseFailed, runs });
        if (full) assert.equal(cand({ idle }), true, `멈춘 ${idle}분, reviseFailed=${reviseFailed}, 실행 ${runs.length}: 전체 판정 ${full.act}인데 싼 판정이 걸러냄`);
      }
    }
  }
  assert.equal(cand({ idle: 30 }), true, "30분: 수정 실패 닫기 길이 열려 있어야 함");
  assert.equal(cand({ idle: TIMERS.planRunFailMin }), true, "15분: 실패 실행 다시 부르기 길이 열려 있어야 함");
  assert.equal(cand({ idle: Math.min(TIMERS.planReviseFailMin, TIMERS.planRunFailMin) - 1 }), false, "가장 짧은 기준 전은 댓글을 읽지 않음(싼 판정 의미 유지)");
  assert.equal(cand({ idle: 300, user: { login: "stranger" } }), false, "남의 계획");
  assert.equal(cand({ idle: 300, labels: [{ name: "orch:go" }] }), false, "이미 시작됨");
  const src = (await import("node:fs")).readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(src, /if \(!R\.stalePlanCandidate\(/, "순찰이 싼 판정으로 stalePlanCandidate를 씀");
  assert.doesNotMatch(src, /R\.stalePlan\(\{[^}]*hash: "x"/, "예전 싼 판정(reviews 없이 stalePlan 부르기)이 남지 않음");
});

test("G7 reviseNoted (2.82.1): plan-revise가 다는 표시 첫 줄을 소유자 댓글에서만 알아봄", async () => {
  const { reviseNoted, PM_REVISE_MARK } = await import("./reconcile.mjs");
  const { noteComment, NOTE_MARK } = await import("./plan-revise.mjs");
  assert.equal(PM_REVISE_MARK, NOTE_MARK, "plan-revise 표시와 같은 글자");
  const failed = { user: { login: "me" }, body: noteComment({ round: 1, final: false, notes: "x", changed: false, start: false }) };
  assert.equal(reviseNoted([failed], "me", 1), true, "plan-revise가 실제로 쓰는 댓글 모양");
  assert.equal(reviseNoted([failed], "me", 2), false, "다른 라운드");
  assert.equal(reviseNoted([{ ...failed, body: failed.body.replace("round:1", "round:10") }], "me", 1), false, "round:10은 round:1이 아님");
  assert.equal(reviseNoted([{ ...failed, user: { login: "stranger" } }], "me", 1), false, "남이 흉내 낸 표시");
  assert.equal(reviseNoted([{ user: { login: "me" }, body: `인용\n${NOTE_MARK} round:1` }], "me", 1), false, "첫 줄이 아님");
  assert.equal(reviseNoted([failed], "", 1), false, "소유자를 모르면 아님");
  const src = (await import("node:fs")).readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(src, /reviseFailed: !!last && R\.reviseNoted\(comments, OWNER, last\.round\)/, "순찰(stalePlans)이 표시를 넘김");
});


test("2.95.3 G7: 소유자가 취소한 자동 계획은 되살리지 않음", () => {
  const st = `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status: "cancelled", reason: "orch:cancel 라벨" })} -->`;
  assert.equal(cancelledState(st), true);
  assert.equal(cancelledState("<!-- orch-state:v1 {\"v\":1,\"status\":\"blocked\"} -->"), false);
  assert.equal(cancelledState(null), false);
  assert.equal(sp({ body: `${MARK}\n계획\n${st}`, next: { next: "go" } }), null, "감사 OK여도 시작을 다시 붙이지 않음");
  assert.equal(sp({ next: { next: "go" } }).act, "go", "취소 안 된 계획은 그대로");
});

test("2.95.3 엔진 취소가 blocked 라벨을 떼고 자동 계획을 닫음", () => {
  const main = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  const fn = main.slice(main.indexOf("async function cancel("), main.indexOf("// ---------------------------------------------------------------- review evaluation"));
  assert.match(fn, /C\.cancelDropLabels\(\)/);
  assert.equal((fn.match(/closeCancelledAutoPlan\(\{ n, issue \}, one\)/g) ?? []).length, 1, "닫는 곳은 finishCancel 하나(2.259.1)");
  assert.equal((fn.match(/return finishCancel\(run, (?:drop|toDrop\(\)), \{ keepGo \}\)/g) ?? []).length, 3, "덜 끝난 취소 잇기·기다리던 계획 취소·진행 중 run 취소가 모두 그 길로");
  assert.match(fn, /state_reason: "not_planned"/);
});

test("2.95.4 G7: 2.95.3 전에 취소돼 열린 자동 계획을 순찰이 닫음", () => {
  const main = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  const g7 = main.slice(main.indexOf("async function stalePlans("), main.indexOf("R.stalePlanCandidate({ auto"));
  assert.match(g7, /AUTO_PLAN_MARK\) && C\.runState\(issue\) === "cancelled"/);
  assert.match(g7, /state_reason: "not_planned"/);
});

test("2.106.0 planNextBusy: 줄 선 plan-next가 있으면 언제나 busy, 도는 중은 순찰(running)만 busy", () => {
  assert.deepEqual(planNextBusy([]), { busy: false });
  assert.deepEqual(planNextBusy(null), { busy: false });
  assert.deepEqual(planNextBusy([{ id: 1, status: "completed" }], { running: true }), { busy: false });
  assert.deepEqual(planNextBusy([{ id: 2, status: "queued" }]), { busy: true, status: "queued", id: 2 });
  for (const status of ["waiting", "requested", "pending"]) assert.equal(planNextBusy([{ id: 3, status }]).busy, true, status);
  assert.equal(planNextBusy([{ id: 4, status: "in_progress" }]).busy, false, "계획이 막 끝난 쪽: 도는 실행은 옛 상태일 수 있어 부름");
  assert.deepEqual(planNextBusy([{ id: 4, status: "in_progress" }], { running: true }), { busy: true, status: "in_progress", id: 4 });
});

test("2.119.0 pm-merge Codex 무소식 기다림도 순찰 타이머 표의 값", async () => {
  const pm = await import("./pm-merge.mjs");
  assert.equal(pm.CODEX_SILENT_MS, TIMERS.pmCodexSilentMin * 60_000);
  assert.ok(TIMERS.pmCodexSilentMin < TIMERS.pmCodexWaitMin);
});

// 2.139.0 시험장 #837: 순찰 G10의 안 걸리는 경우를 이름으로(경우 표가 가리키는 테스트).
test("2.139.0 G10: orch:go 계획이 없거나 일시정지·주간 잠금이면 순찰이 보지 않음", () => {
  assert.ok(!rules(reconcileRepo({ goLeft: 0, auto: true, hasToken: true })).includes("G10:missedGo"));
  assert.ok(!rules(reconcileRepo({ goLeft: 2, gated: true })).includes("G10:missedGo"));
  assert.ok(rules(reconcileRepo({ goLeft: 1 })).includes("G10:missedGo"));
});
test("2.139.0 G10: 누가 붙였는지 모르거나 남이 붙였거나 막 붙였거나 취소·닫힘·[plan] 아님이면 시작하지 않음", () => {
  const plan = { number: 9, title: "[plan] x", state: "open", user: { login: "o" }, labels: [{ name: "orch:go" }], updated_at: ago(TIMERS.missedGoMin) };
  const go = (issue, extra = {}) => missedGo({ issue, owner: "o", goActor: "o", nowMs: NOW, ...extra });
  assert.equal(go(plan), true);
  assert.equal(go(plan, { goActor: null }), false, "누가 붙였는지 모름");
  assert.equal(go(plan, { goActor: "x" }), false, "남이 붙임");
  assert.equal(go({ ...plan, updated_at: ago(TIMERS.missedGoMin - 1) }), false, "막 붙임");
  assert.equal(go({ ...plan, labels: [{ name: "orch:go" }, { name: "orch:cancel" }] }), false, "취소 라벨과 같이");
  assert.equal(go({ ...plan, state: "closed" }), false, "닫힘");
  assert.equal(go({ ...plan, title: "버그" }), false, "[plan] 아님");
});

// ---- 2.237.0: 허브 #965(PM 대화가 쓴 계획, 수정 실행이 GitHub 한도로 실패) — 순찰이 엔진이 쓴 계획만 봐서 아무도 다시 안 부름
test("2.237.0 [실패·경계·되풀이] 사람이 쓴 계획도 감사·수정 실행이 실패하면 15분 뒤 다시 부름 — 3번까지, 7일까지, 닫지 않음, 실패가 없으면 그대로", async () => {
  const { PLAN_QUICK_MAX, stalePlanCandidate } = await import("./reconcile.mjs");
  const r = (wf, conclusion, at = 30) => ({ display_title: `${wf} #155`, status: "completed", conclusion, created_at: ago(at) }), failed = [r("plan-revise", "failure")];
  const by = (o) => sp({ body: "사람이 쓴 계획", runs: failed, ...o });
  assert.deepEqual([by({ idle: TIMERS.planRunFailMin }).act, by({ idle: TIMERS.planRunFailMin }).quick], ["revise", 1]); assert.equal(by({ idle: TIMERS.planRunFailMin - 0.01 }), null);
  assert.equal(by({ idle: TIMERS.planIdleMin + 60 }).quick, 1, "120분이 넘어도 같은 규칙(닫기 없음)"); assert.equal(by({ idle: TIMERS.planOldMin - 1 }).act, "revise"); assert.equal(by({ idle: TIMERS.planOldMin }), null, "딱 7일이면 놓아 둔 것으로 봄");
  assert.match(by({ idle: 30, quick: PLAN_QUICK_MAX }).reason, /이번 감사에서 3번 다 써서 더 부르지 않음/); assert.equal(by({ idle: 600, quick: PLAN_QUICK_MAX, quickCapNoted: true }), null);
  assert.equal(by({ idle: 30, reviews: [], runs: [r("plan-review", "failure")] }).act, "review"); assert.equal(by({ idle: 30, reviews: [{ round: 1, hash: "h", verdict: "OK" }], next: { next: "go" }, runs: [r("plan-review", "failure")] }).act, "go");
  for (const o of [{ runs: [] }, { gated: true }, { auto: false }, { author: "stranger" }, { labels: [{ name: "orch:wait" }] }, { reviseFailed: true, runs: [r("plan-revise", "success")] }]) assert.equal(by({ idle: 200, ...o }), null, JSON.stringify(o));
  const cand = (idle, body) => stalePlanCandidate({ auto: true, issue: { number: 155, state: "open", title: "[plan] a", body, labels: [], updated_at: ago(idle), user: { login: "me" } }, owner: "me", autoMark: MARK, nowMs: NOW });
  assert.deepEqual([cand(30, "사람"), cand(TIMERS.planOldMin, "사람"), cand(TIMERS.planOldMin, MARK)], [true, false, true]);
  // 다시 불러도 안 되는 것(마지막 라운드에 고쳤는데 댓글부터 못 닮)은 사람에게 한 번 알림 — 그 수정이 연 감사 실행이 더 늦게 있어도
  const late = { roundsLeft: false, reviews: [{ round: 3, hash: "old", verdict: "REVISE" }], runs: [...failed, r("plan-review", "success", 20)] };
  assert.equal(by({ idle: 30, ...late }).act, "quickCap"); assert.match(by({ idle: 30, ...late }).reason, /`orch:go`를 붙여 주세요/); for (const roundsLeft of [false, true]) assert.match(by({ idle: 30, ...late, hash: null, roundsLeft }).reason, /형식을 고쳐 주세요\. 고친 뒤 감사가 다시 시작되지 않으면.*`orch:go`/); assert.equal(by({ idle: 30, ...late, quickCapNoted: true }), null); assert.equal(sp({ idle: 30, ...late }), null, "엔진 계획은 120분 규칙(닫고 새로)");
  assert.equal(by({ idle: 30, ...late, runs: [r("plan-review", "success")] }), null, "실패한 수정이 없으면 조용함");
});
test("2.237.0 [되풀이·겹침] 사람 계획: 실행이 계속 실패해도 순찰 자신의 댓글로 되살아나지 않고 감사 한 번에 3번 부르고 한 번 알린 뒤 끝 — 새 감사가 나오면 다시 셈", async () => {
  const { quickSinceReview, PLAN_QUICK_MARK, PLAN_QUICK_CAP_MARK } = await import("./reconcile.mjs");
  const review = { user: { login: "github-actions[bot]", type: "Bot" }, body: "<!-- orch-plan-review:v1 {} -->" }, comments = [review]; let changed = NOW; const acts = [];
  const days = (from, to) => { for (let t = from; t < to; t += 20 * 60000) {
    const at = new Date(changed).toISOString(), issue = { number: 155, state: "open", title: "[plan] a", body: "사람", labels: [], updated_at: at, user: { login: "me" } };
    const a = stalePlan({ auto: true, issue, owner: "me", autoMark: MARK, reviews: [{ round: 1, hash: "h", verdict: "REVISE" }], hash: "h", next: { next: "revise" }, quick: quickSinceReview(comments, "me"), quickCapNoted: quickSinceReview(comments, "me", PLAN_QUICK_CAP_MARK) > 0,
      runs: [{ display_title: "plan-revise #155", status: "completed", conclusion: "failure", created_at: at }], nowMs: t });
    if (a) { acts.push(a.act); comments.push({ user: { login: "me" }, body: a.act === "quickCap" ? PLAN_QUICK_CAP_MARK : PLAN_QUICK_MARK, created_at: new Date(t).toISOString() }); changed = t; }
  } };
  days(NOW, NOW + 10 * 86400000); assert.deepEqual(acts, ["revise", "revise", "revise", "quickCap"]);
  comments.push(review); changed = NOW + 11 * 86400000; days(changed, changed + 3 * 3600000); assert.equal(acts.length, 8, "새 감사 뒤엔 다시 3번");
  assert.equal(quickSinceReview([{ user: { login: "x" }, body: PLAN_QUICK_MARK }, { user: { login: "x" }, body: review.body }], "me"), 0, "남의 표시는 안 셈"); assert.equal(quickSinceReview(null, "me"), 0); assert.equal(quickSinceReview([], ""), 3);
});
test("2.237.0 [경계·빈 값] planRunMissed: 실패가 끝난 시각이 마지막 감사와 딱 같거나 모르면 세고, 아주 먼 앞날·먼 옛날 시각도 던지지 않음", async () => {
  const { planRunMissed } = await import("./reconcile.mjs"), far = (s) => new Date(s * 8.64e15).toISOString(), run = (updated_at) => [{ display_title: "plan-revise #155", status: "completed", conclusion: "failure", created_at: ago(50), updated_at }];
  const m = (at, reviewAt = ago(40), act = "revise") => planRunMissed(run(at), 155, act, { reviewAt }).missed;
  assert.deepEqual([m(ago(40)), m(ago(39)), m(ago(41)), m(undefined), m("x"), m(far(1)), m(far(-1)), m(ago(41), null), m(ago(41), "x"), m(ago(41), far(-1)), m(ago(41), far(1)), m(ago(41), ago(40), "review")], [true, true, false, true, true, true, false, true, true, true, false, true]);
});
test("2.237.0 [경로·경계·없음] 실행 목록은 바뀐 시각이 아니라 마지막 감사(없으면 만든 때)부터 읽음 — 댓글이 달려도 실패한 실행이 빠지지 않고, 멀어도 7일까지", async () => {
  const { stalePlanRunsSince } = await import("./reconcile.mjs"), L = TIMERS.planRunLookbackMin, rv = (at, type = "Bot") => ({ user: { type }, body: "<!-- orch-plan-review:v1 {} -->", created_at: at });
  const since = (created, ...cs) => (NOW - Date.parse(stalePlanRunsSince({ created_at: created, updated_at: ago(0) }, cs, NOW))) / 60000;
  assert.deepEqual([since(ago(900)), since(ago(900), rv(ago(500)), { user: { login: "me" }, body: "댓글", created_at: ago(5) }), since(ago(900), rv(ago(500), "User")), since(ago(99999)), since(ago(TIMERS.planOldMin - L))], [900 + L, 500 + L, 900 + L, TIMERS.planOldMin, TIMERS.planOldMin]);
  for (const v of ["garbage", undefined, null, "", new Date(-8.64e15).toISOString()]) assert.equal(since(v), TIMERS.planOldMin, `시작 시각 ${v}`);
});
test("2.237.0 [순서] 수정까지 끝나고 시작 라벨을 못 붙인 계획은 다시 고치거나 닫지 않고 시작만 이어 줌(사람·엔진 계획 모두) — 그 뒤 엔진이 라벨을 받았거나 사람이 또 고쳤으면 아님", async () => {
  const { startPending, startHashMark, reviseNote, PLAN_QUICK_MARK } = await import("./reconcile.mjs"), { noteComment } = await import("./plan-revise.mjs");
  const me = { login: "me" }, note = (o) => ({ user: me, created_at: ago(30), body: noteComment({ round: 1, final: true, notes: `한 일\n${startHashMark("h")}`, hash: "h", ...o }) }), say = (body, user = me) => ({ user, created_at: ago(10), body });
  const p = (cs, hash = "h", round = 1) => startPending(cs, "me", round, hash), go = note({ start: true, changed: true });
  assert.deepEqual([p([go]), p([note({ start: true })]), p([note({ changed: true })]), p([note({})]), p([]), p(null), p([go], "h", 2), p([go], null), p([note({ start: true, hash: null })], null)], [true, true, false, false, false, false, false, false, false]);
  for (const c of [say(`${PLAN_QUICK_MARK}\n🔁`), say("왜 안 시작하지?"), say("음", { login: "x" })]) assert.equal(p([go, c]), true, "보통 댓글·순찰 표시가 달려도 시작 대기");
  const ev = (at, name = "orch:go") => ({ event: "labeled", label: { name }, created_at: ago(at) }), q = (e) => startPending([go], "me", 1, "h", e);
  assert.deepEqual([q([]), q([ev(31)]), q([ev(20, "orch:plan")]), q([ev(30)]), q([ev(20)]), q([ev(31), ev(5)]), q([{ ...ev(20), created_at: "x" }]), q(null)], [true, true, true, false, false, false, false, false], "그 뒤 orch:go가 붙은 적이 있으면(엔진이 받음·소유자가 뗌) 아님, 못 읽으면 안 붙임");
  assert.equal(p([go], "사람이 또 고친 계획"), false); assert.equal(p([{ ...go, user: { login: "x" } }]), false, "남이 흉내 낸 댓글"); assert.doesNotMatch(reviseNote([note({ start: true, notes: "한 일" })], "me", 1), /orch-start-plan/);
  // 실제 순서: 고친 본문이 연 plan-review 실행이 실패한 수정 실행보다 늦음 — 그래도 시작
  const runs = [{ display_title: "plan-revise #155", status: "completed", conclusion: "failure", created_at: ago(32) }, { display_title: "plan-review #155", status: "completed", conclusion: "success", created_at: ago(31) }];
  for (const body of ["사람", MARK]) for (const idle of [30, 119, 120, 200]) for (const o of [{}, { hash: "changed", roundsLeft: false }]) assert.equal(sp({ body, idle, reviseFailed: true, reviseStart: true, runs, ...o })?.act, "go", body);
  assert.equal(sp({ idle: TIMERS.planStaleMin, reviseStart: true }).act, "close", "엔진 계획은 하루가 지나면 닫기가 먼저"); assert.equal(sp({ idle: 200, reviseStart: true, retries: 2 }).act, "close");
  assert.equal(sp({ idle: 30, reviseFailed: true, runs }).act, "close"); assert.equal(sp({ body: "사람", idle: 30, reviseFailed: true, runs }), null);
  assert.equal(sp({ body: "사람", idle: 30, reviseStart: true, quick: 3, quickCapNoted: true }), null); assert.equal(sp({ idle: 14, reviseFailed: true, reviseStart: true }), null); assert.equal(sp({ idle: 30, reviseFailed: true, reviseStart: true, gated: true }), null);
});
// ---- 2.156.0: 감사·수정 실행이 실패·건너뜀이면 120분 대신 15분 뒤 다시 부름(허브 #710·#778, 각 약 2시간 멈춤)
test("G7 빠른 다시 부르기 (2.156.0): 실패·건너뜀 실행 뒤 15분, 잠금 중·상한·보통 멈춤은 그대로", async () => {
  const { planRunMissed, planRunsSince, quickRetries, PLAN_QUICK_MAX, PLAN_QUICK_MARK, PLAN_QUICK_CAP_MARK } = await import("./reconcile.mjs");
  const r = (wf, status, conclusion, at = 30, n = 155) => ({ display_title: `${wf} #${n}`, status, conclusion, created_at: ago(at) });
  const failedRevise = [r("plan-revise", "completed", "failure")];
  // 허브 #710: plan-revise 실행이 엔진 내려받기 실패로 통째 실패 → 예전엔 120분까지 null
  const a = sp({ idle: TIMERS.planRunFailMin, runs: failedRevise });
  assert.equal(a.act, "revise");
  assert.equal(a.quick, 1);
  assert.match(a.reason, /마지막 plan-revise 실행이 실패\(failure\)/);
  for (const c of ["cancelled", "timed_out", "startup_failure"]) assert.equal(sp({ idle: 30, runs: [r("plan-revise", "completed", c)] })?.act, "revise", c);
  // [경계] 정확히 15분은 부르고, 그 직전은 기다림
  assert.equal(sp({ idle: TIMERS.planRunFailMin - 0.01, runs: failedRevise }), null, "15분 직전");
  // 허브 #778: plan-review가 주간 잠금으로 건너뜀(실행은 성공으로 끝남) → 감사 차례가 그대로면 놓친 것
  const skippedReview = [r("plan-review", "completed", "success")];
  assert.equal(sp({ idle: 30, reviews: [], runs: skippedReview })?.act, "review");
  assert.equal(sp({ idle: 30, reviews: [], runs: [r("plan-review", "completed", "skipped")] })?.act, "review", "모든 잡이 건너뛴 실행");
  assert.equal(sp({ idle: 30, runs: [r("plan-revise", "completed", "success")] })?.act, "revise", "수정 실행이 건너뜀(잠금·일시정지)");
  // 감사 OK 뒤 감사 실행이 실패(시작 라벨을 못 붙임) → 시작
  assert.equal(sp({ idle: 30, reviews: [{ round: 1, hash: "h", verdict: "OK" }], next: { next: "go" }, runs: [r("plan-review", "completed", "failure")] })?.act, "go");
  // 잠금·일시정지 중이면 다시 불러도 또 건너뜀 → 풀린 뒤
  assert.equal(sp({ idle: 30, reviews: [], runs: skippedReview, gated: true }), null, "잠금 중");
  assert.equal(sp({ idle: 30, reviews: [], runs: skippedReview, gated: false })?.act, "review", "풀리면 바로");
  // 상한: 하루 3번 다 쓰면 한 번만 알리고(quickCap) 그 뒤로는 120분 규칙
  assert.equal(sp({ idle: 30, runs: failedRevise, quick: PLAN_QUICK_MAX - 1 })?.quick, PLAN_QUICK_MAX);
  assert.equal(sp({ idle: 30, runs: failedRevise, quick: PLAN_QUICK_MAX })?.act, "quickCap");
  assert.equal(sp({ idle: 30, runs: failedRevise, quick: PLAN_QUICK_MAX, quickCapNoted: true }), null, "알림은 한 번");
  assert.equal(sp({ idle: TIMERS.planIdleMin, runs: failedRevise, quick: PLAN_QUICK_MAX, quickCapNoted: true })?.act, "revise", "120분 규칙은 그대로");
  assert.equal(sp({ idle: TIMERS.planIdleMin, runs: failedRevise }).quick, undefined, "120분 넘으면 보통 G7(횟수 PLAN_RETRY_MAX로 셈)");
  // 보통 멈춤(실행 실패 아님)은 120분 그대로
  assert.equal(sp({ idle: 60, runs: [] }), null, "실행 기록 없음");
  assert.equal(sp({ idle: 60, runs: [r("plan-review", "completed", "success")] }), null, "감사는 했고 수정 차례 — 수정 실행을 놓친 것(이벤트 누락)은 120분 규칙");
  assert.equal(sp({ idle: 60, runs: [r("plan-revise", "in_progress", null)] }), null, "도는 중");
  assert.equal(sp({ idle: 60, runs: [r("plan-review", "queued", null)] }), null, "줄 섬(Codex 잠금 대기 등)");
  // [순서] 가장 최근 실행만 본다
  assert.equal(sp({ idle: 30, runs: [r("plan-revise", "completed", "failure", 50), r("plan-revise", "in_progress", null, 20)] }), null, "실패 뒤 새 실행이 도는 중");
  assert.equal(sp({ idle: 30, runs: [r("plan-revise", "completed", "success", 50), r("plan-revise", "completed", "failure", 20)] })?.act, "revise", "최근이 실패");
  // [겹침] 다른 계획(#1550)의 실행은 이 계획(#155)으로 보지 않음
  assert.equal(sp({ idle: 30, runs: [r("plan-revise", "completed", "failure", 30, 1550)] }), null);
  assert.equal(planRunMissed([{ display_title: "plan-revise #155 extra", status: "completed", conclusion: "failure", created_at: ago(1) }], 155, "revise").missed, false, "이름이 정확히 같아야");
  // 닫기는 앞당기지 않음, 다시 부르기를 다 쓴 계획도 120분 규칙(닫기)에 맡김
  assert.equal(sp({ idle: 30, hash: null, runs: failedRevise }), null, "형식 오류 닫기는 120분");
  assert.equal(sp({ idle: 30, reviews: [{ round: 1, hash: "h", verdict: "ERROR" }], runs: failedRevise }), null, "판정 없는 감사 닫기는 120분");
  assert.equal(sp({ idle: 30, retries: PLAN_RETRY_MAX, runs: failedRevise }), null);
  // [빈 값]·큰 값·이상한 값
  assert.equal(sp({ idle: 30, runs: null }), null);
  assert.equal(sp({ idle: 30, runs: [null, {}, { display_title: "plan-revise #155", status: "completed", conclusion: "failure", created_at: "garbage" }] }), null, "시각 모르는 실행은 무시");
  assert.equal(sp({ updatedAt: "garbage", runs: failedRevise }), null, "바뀐 시각이 이상하면 멈췄다고 보지 않음");
  assert.equal(sp({ updatedAt: new Date(NOW + 365 * 86400000).toISOString(), runs: failedRevise }), null, "먼 미래 시각");
  assert.equal(stalePlan({ auto: true, issue: { number: 155, state: "open", title: "[plan] a", body: `${MARK}\n계획`, labels: [], updated_at: ago(30), user: { login: "me" } }, owner: "me", autoMark: MARK, reviews: [{ round: 1, hash: "h", verdict: "REVISE" }], hash: "h", next: { next: "revise" }, runs: failedRevise, nowMs: Number.MAX_VALUE }).act, "close", "아주 큰 now는 낡은 계획(닫기) — 빠른 길 아님");
  assert.equal(planRunsSince(ago(0)), new Date(NOW - TIMERS.planRunLookbackMin * 60000).toISOString());
  for (const v of ["garbage", undefined, null, "", new Date(-8.64e15).toISOString()]) assert.equal(planRunsSince(v), null, `시작 시각 ${v}`);
  assert.ok(planRunsSince(new Date(8.64e15).toISOString()), "가장 먼 날짜도 throw 없이");
  // 횟수: 소유자가 단 하루 안 표시만(모르는 시각은 셈 — 덜 세면 되풀이)
  const qc = (login, at, mark = PLAN_QUICK_MARK) => ({ user: { login }, body: `${mark}\n🔁`, created_at: at });
  assert.equal(quickRetries([qc("me", ago(10)), qc("me", ago(TIMERS.planQuickWindowMin - 1)), qc("me", ago(TIMERS.planQuickWindowMin)), qc("stranger", ago(1))], "me", NOW), 2, "[경계] 정확히 하루 전은 안 셈");
  assert.equal(quickRetries([qc("me", "garbage"), qc("me", undefined), qc("me", new Date(NOW + 86400000).toISOString())], "me", NOW), 3);
  assert.equal(quickRetries([qc("me", ago(1), PLAN_QUICK_CAP_MARK)], "me", NOW), 0, "상한 알림은 다시 부르기가 아님");
  assert.equal(quickRetries([qc("me", ago(1), PLAN_QUICK_CAP_MARK)], "me", NOW, PLAN_QUICK_CAP_MARK), 1);
  assert.equal(quickRetries([qc("me", ago(1), STALE_PLAN_MARK)], "me", NOW), 0, "G7 보통 표시와 따로 셈");
  assert.equal(staleRetries([qc("me", ago(1))], "me"), 0, "빠른 다시 부르기는 G7 횟수(PLAN_RETRY_MAX)에 안 들어감");
  assert.equal(quickRetries([], undefined, NOW), PLAN_QUICK_MAX, "믿을 사람을 모르면 더 부르지 않음");
  assert.equal(quickRetries(null, "me", NOW), 0);
  // 순찰 연결
  const src = fs.readFileSync(path.join(HUB, "scripts/orch/main.mjs"), "utf8");
  assert.match(src, /R\.quickRetries\(comments, OWNER, Date\.now\(\), mark\) : R\.quickSinceReview[\s\S]*runs, quick: quick\(R\.PLAN_QUICK_MARK\)/, "순찰이 실행 목록·빠른 횟수를 넘김");
  assert.match(src, /gated: !!C\.gateReason\(SW\(\)\)/);
  assert.match(src, /a\.act === "quickCap"/, "상한 알림 처리");
  assert.match(src, /plan-review\.yml", "plan-revise\.yml"/, "두 워크플로 실행을 읽음");
  for (const f of ["plan-review.yml", "plan-revise.yml"]) {
    assert.match(fs.readFileSync(path.join(HUB, ".github/workflows", f), "utf8"), new RegExp(`run-name: "${f.replace(".yml", "")} #\\$\\{\\{ inputs\\.issue`), `${f} run-name이 'plan-… #N' (planRunMissed가 찾는 이름)`);
  }
});

test("2.163.0 [빈 값] 수동 모드이거나 기다리는 시안이 0개면 다른 run이 돌 때 G1을 넣지 않음", () => {
  const rules = (acts) => acts.map((a) => `${a.rule}:${a.act}`);
  assert.deepEqual(rules(reconcileRepo({ auto: true, active: true, mockupWaiting: 0 })), ["G7:stalePlans"]);
  assert.deepEqual(rules(reconcileRepo({ auto: true, active: true })), ["G7:stalePlans"], "값 없음 = 0");
  assert.deepEqual(rules(reconcileRepo({ auto: false, active: true, mockupWaiting: 3 })), []);
  assert.deepEqual(rules(reconcileRepo({ auto: true, active: true, mockupWaiting: 1 })), ["G1:startWaiting", "G7:stalePlans"]);
});

import { screenPhotosOverdue } from "./reconcile.mjs";
test("2.189.0 화면 확인 부탁 뒤 사진 기다림 한도: 딱 그 시각·이미 지난 시각·모르는 시각·아주 큰·작은 값", () => {
  const now = Date.parse("2026-12-23T01:00:00Z");
  const ago = (m) => new Date(now - m * 60_000).toISOString();
  assert.equal(screenPhotosOverdue(ago(TIMERS.screenPhotoWaitMin), now), true, "딱 그 시각");
  assert.equal(screenPhotosOverdue(ago(TIMERS.screenPhotoWaitMin - 1), now), false, "아직");
  assert.equal(screenPhotosOverdue(ago(100000), now), true, "이미 한참 지난 부탁");
  assert.equal(screenPhotosOverdue(null, now), true, "부탁 시각을 모르면 기다리지 않음");
  assert.equal(screenPhotosOverdue("깨진 값", now), true);
  assert.equal(screenPhotosOverdue("+275760-09-13T00:00:00.000Z", now), false, "아주 큰 시각(미래)은 아직");
  assert.equal(screenPhotosOverdue("-271821-04-20T00:00:00.000Z", now), true, "아주 작은 시각");
});

test("2.212.0 [경계·빈 값·경로] labelRepair: 상태와 라벨이 10분째 어긋난 소유자 글만, 막 바뀐 것·읽을 수 없는 시각·남의 글·복사한 글은 그대로", () => {
  const fix = (...a) => labelRepair(marked(...a), "o", NOW);
  assert.deepEqual(fix("blocked", ["orch:run"]).add, ["orch:blocked"], "딱 10분도");
  for (const st of ["implementing", "fixing", "reviewing", "awaiting_merge", "finalizing", "rechecking"]) { assert.deepEqual(fix(st, []).add, ["orch:run"], st); assert.deepEqual(fix(st, ["orch:run", "orch:blocked"]).remove, ["orch:blocked"], st); assert.deepEqual(fix(st, ["orch:run", "orch:done"]).remove, ["orch:done"], "다시 시작한 계획에 남은 완료 표시(2.259.1)"); }
  assert.equal(fix("done", ["orch:run", "orch:done"]).act, "finish");
  assert.equal(fix("implementing", ["orch:run"]), null); assert.equal(fix("cancelled", ["orch:run"]).act, "cancel"); assert.equal(fix("cancelled", ["[x]", "orch:cancel", "orch:run", "orch:blocked"]).act, "cancel", "떼다 끊긴 취소"); for (const l of ["orch:go", "orch:wait", "orch:starting"]) assert.equal(fix("cancelled", [l, "orch:run", "orch:cancel"]), null, "다시 시작하려는 계획일 수 있음"); assert.equal(fix("cancelled", ["orch:cancel"])?.act, "cancel", "시작 전 계획을 취소하다 끊김"); assert.equal(fix("cancelled", []), null); assert.equal(fix("reviewing", [], { saved: ago(TIMERS.labelRepairMaxMin + 1) }), null, "하루 넘게 라벨 없이 둔 run"); assert.equal(fix("reviewing", [], { saved: "어제" }), null); assert.equal(fix("done", ["orch:done"]), null, "다시 연 계획");
  for (const l of ["orch:go", "orch:wait", "orch:cancel"]) assert.equal(fix("blocked", [l]), null, l);
  const old = { saved: ago(TIMERS.labelRepairMaxMin + 1) }; assert.equal(fix("blocked", [], old), null, "하루 넘게 표시가 하나도 없으면 사람이 뗀 것"); assert.deepEqual(fix("blocked", ["orch:run"], old).add, ["orch:blocked"], "orch:run이 남았으면 끊긴 것");
  const closed = { state: "closed" }; assert.equal(fix("done", ["orch:run", "orch:done"], closed).act, "finish", "닫은 뒤 못 뗀 것"); assert.equal(fix("cancelled", ["orch:run"], closed).act, "cancel"); assert.equal(fix("cancelled", ["orch:run", "orch:blocked", "orch:wait"], closed).act, "cancel"); assert.equal(fix("cancelled", ["orch:cancel"], closed).act, "cancel"); assert.equal(fix("done", ["orch:cancel"], closed), null); assert.equal(fix("cancelled", [], closed), null);
  for (const [st, names] of [["done", ["orch:done"]], ["implementing", []], ["blocked", ["orch:run"]], ["implementing", ["orch:run", "orch:blocked"]]]) assert.equal(fix(st, names, closed), null, `닫힌 ${st}`);
  for (const updated_at of [ago(TIMERS.labelRepairMin - 1), "", null, "어제", "2999-01-01T00:00:00Z"]) assert.equal(fix("blocked", ["orch:run"], { updated_at }), null, String(updated_at));
  assert.equal(fix("blocked", [], { user: { login: "x" } }), null, "남의 글"); assert.equal(fix("blocked", [], { state: "closed" }), null); assert.equal(fix("blocked", [], { pull_request: {} }), null);
  assert.equal(fix("blocked", [], { body: "상태 없음" }), null); assert.equal(fix("blocked", [], { number: 8 }), null, "다른 계획 본문을 복사한 글"); assert.equal(labelRepair(null, "o"), null); assert.equal(labelRepair(marked("blocked", []), ""), null);
});

test("2.207.0 [경계·빈 값] alertSettled: 마지막 반복 시각이 없거나 깨졌거나 아주 큰 값이면 안 닫고, 같은 시각에 시작한 계획은 안 셈", () => {
  const T = "2026-12-20T00:00:00.000Z", al = (last) => ({ body: alertBody({ owner: "o", repo: "r", items: [{ key: "k", reason: "x", runs: [1], first: T, last }] }) });
  const done = (number, created_at, o = {}) => ({ number, state: "closed", labels: [{ name: C.LABELS.done }], created_at, ...o }), later = "2026-12-20T00:00:01Z";
  const ask = (last, list) => alertSettled(al(last), { 1: { state: "closed", labels: [] } }, list, []).close;
  assert.equal(ask(T, [done(2, later), done(3, later)]), true);
  assert.equal(ask(T, [done(2, later), done(3, T)]), false, "딱 같은 시각");
  assert.equal(ask(T, [done(2, later), done(1, later)]), false, "알림에 적힌 계획 자신은 안 셈");
  assert.equal(ask(T, [done(2, later), done(3, later, { pull_request: {} })]), false, "PR은 안 셈");
  assert.equal(ask(T, [done(2, later), done(3, null)]), false); assert.equal(ask(T, null), false); assert.equal(ask(T, []), false);
  const two = [done(2, later), done(3, later)];
  const st = (reason) => [{ number: 9, state: "open", body: C.stateMarker({ v: 1, status: "blocked", blocks: [{ key: reason, at: later }] }) }];
  const one = { 1: { state: "closed", labels: [] } };
  assert.equal(alertSettled(al(T), one, two, st("k")).close, false, "같은 이유로 멈춘 run이 열려 있음(24시간 넘은 뒤 한 번)");
  assert.equal(alertSettled(al(T), one, two, st("다른 이유")).close, true);
  const was = (...keys) => [{ number: 9, state: "open", body: C.stateMarker({ v: 1, status: "blocked", blocks: keys.map((key) => ({ key, at: later })) }) }];
  assert.equal(alertSettled(al(T), one, two, was("k", "j")).close, true, "옛 기록만 같고 지금은 다른 이유로 멈춤"); assert.equal(alertSettled(al(T), one, two, was("j", "k")).close, false);
  assert.equal(alertSettled(al(T), one, two, null).close, false, "멈춘 목록을 못 읽음");
  for (const last of ["", "어제", "999999-01-01T00:00:00Z", "+275760-09-13T00:00:00.000Z"]) assert.equal(ask(last, [done(2, later), done(3, later)]), false, last);
});

test("2.212.0 [경계] 맡긴 시각이 없거나 깨졌거나 먼 앞날이면 다시 맡기지 않음(R7), 모르는 시각은 R8만", () => {
  for (const requestedAt of [undefined, "", "어제", "+275760-09-13T00:00:00.000Z", "-271821-04-20T00:00:00.000Z"]) assert.ok(!needs({ status: "fixing", requestedAt }, NOW).includes("workEnded"), String(requestedAt));
  assert.ok(needs({ status: "fixing", requestedAt: "0001-01-01T00:00:00Z" }, NOW).includes("workEnded"), "아주 옛 시각은 읽을 수 있어 실행이 있는지 셈");
});
