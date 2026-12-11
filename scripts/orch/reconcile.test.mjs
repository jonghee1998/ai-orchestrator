// 순찰 하나로(2.21.0, 개선 14번): 규칙마다 '걸리는 예'와 '안 걸리는 예', 그리고 타이머가 다시 흩어지지 않게 하는 점검.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TIMERS, RULES, CATCH_ACTS, needs, reconcile, reconcileRepo, planOpen, recoverMergedDue, finalSyncOverdue, parkedSince, laneIdle, LANE_HALTED } from "./reconcile.mjs";
import * as C from "./core.mjs";

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NOW = Date.parse("2026-12-11T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const rules = (acts) => acts.map((a) => `${a.rule}:${a.act}`);
const run = (st, facts, opts = {}) => rules(reconcile(st, facts, { nowMs: NOW, ...opts }));

// 규칙 id → [걸리는 예, 안 걸리는 예]. 아래 '모든 규칙에 예가 있음' 점검이 RULES와 이 표를 맞춘다.
const H = { head: "h1", codexResult: "pass", fallback: false, held: false, url: "u" };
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
       },
       () => assert.deepEqual(run({ status: "implementing", requestedAt: ago(1) }, {}), [])],
  R6: [() => assert.deepEqual(run({ status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false, workEnded: false }), ["R6:recoverPushed"]),
       () => {
         assert.deepEqual(run({ status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: true }), [], "실행 중이면 기다림");
         assert.deepEqual(run({ status: "fixing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false }), [], "수정은 R8만");
       }],
  R7: [() => assert.deepEqual(run({ status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1) }, { workBusy: false, workEnded: true }), ["R6:recoverPushed", "R7:redispatch"]),
       () => {
         const st = { status: "implementing", requestedAt: ago(TIMERS.workPushedMin + 1), redispatchedAt: ago(1) };
         assert.deepEqual(run(st, { workBusy: false, workEnded: true }), ["R6:recoverPushed"], "한 번만");
         assert.deepEqual(needs(st, NOW), ["workBusy"], "다시 맡긴 뒤엔 끝난 실행을 읽지 않음");
       }],
  R8: [() => {
         assert.deepEqual(run({ status: "fixing", requestedAt: ago(TIMERS.workIdleMin + 1) }, { workBusy: false }), ["R8:recoverPushed", "R8:block"]);
         assert.deepEqual(run({ status: "implementing", requestedAt: ago(TIMERS.workIdleMin + 1), redispatchedAt: ago(30) }, { workBusy: false }),
           ["R6:recoverPushed", "R8:block"], "회수는 한 번만 시도");
       },
       () => {
         assert.deepEqual(run({ status: "fixing", requestedAt: ago(TIMERS.workIdleMin + 1) }, { workBusy: true }), []);
         assert.deepEqual(needs({ status: "fixing", requestedAt: ago(TIMERS.workIdleMin - 1) }, NOW), [], "75분 전엔 실행 목록도 읽지 않음");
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
  G1: [() => assert.deepEqual(rules(reconcileRepo({ auto: true, active: false })), ["G1:startWaiting", "G2:planNext"]),
       () => {
         assert.deepEqual(reconcileRepo({ auto: true, active: true }), []);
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
          assert.deepEqual(run({ status: "blocked", blockKind: "work", updatedAt: ago(999) }, {}, { unblockOpen: true }), [], "2.21.0 전에 중단된 run은 깨우지 않음");
        }],
  L1: [() => assert.equal(laneIdle({ status: "reviewing", lanes: {} }), true, "레인이 다 끝났는데 다음 스텝·최종 PR이 안 열림"),
       () => {
         assert.equal(laneIdle({ status: "implementing", lanes: { 2: { status: "implementing" } } }), false, "진행 중인 레인 있음");
         assert.equal(laneIdle({ status: "implementing", lanes: null }), false, "순차 run");
         assert.equal(laneIdle({ status: "implementing" }), false, "순차 run(예전 상태)");
         for (const status of LANE_HALTED) assert.equal(laneIdle({ status, lanes: {} }), false, `${status}는 건드리지 않음`);
       }],
  G3: [() => assert.deepEqual(rules(reconcileRepo({ auto: false, active: true, pmPrs: 1 })), ["G3:pmMerge"], "자동 모드와 무관"),
       () => assert.deepEqual(reconcileRepo({ auto: false, active: true, pmPrs: 0 }), [])],
  G4: [() => assert.deepEqual(rules(reconcileRepo({ hasToken: true })), ["G4:tokenCheck", "G5:setupCheck"], "할 일이 없어도 토큰은 봄"),
       () => assert.deepEqual(reconcileRepo({ hasToken: false }), [], "토큰이 없으면 엔진 자체가 실패로 드러남")],
  G5: [() => assert.ok(rules(reconcileRepo({ hasToken: true })).includes("G5:setupCheck"), "할 일이 없어도 설정은 봄"),
       () => assert.ok(!rules(reconcileRepo({ hasToken: false })).includes("G5:setupCheck"), "Issue를 쓸 토큰이 없으면 건너뜀")],
  G6: [() => assert.deepEqual(rules(reconcileRepo({ hub: true })), ["G6:keeperCheck"], "허브는 할 일이 없어도 지킴이를 봄"),
       () => assert.ok(!rules(reconcileRepo({ hasToken: true, auto: true, pmPrs: 1 })).includes("G6:keeperCheck"), "프로젝트 저장소는 지킴이가 없음")],
  G2: [() => assert.equal(planOpen([{ title: "[plan] a" }], () => true), false, "사람 판단 대기 계획만 있으면 plan-next를 부름"),
       () => {
         assert.equal(planOpen([{ title: "[plan] a" }], () => false), true);
         assert.equal(planOpen([{ title: "[plan] a", pull_request: {} }], () => false), false, "PR은 계획이 아님");
       }],
};

for (const [id, [fires, quiet]] of Object.entries(CASES)) {
  test(`순찰 ${id}: 걸리는 예`, fires);
  test(`순찰 ${id}: 안 걸리는 예`, quiet);
}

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
const BOUNDS = new Set(["MAX_LIMIT_MS", "MAX_WAIT_MS"]);   // 한도 시각이 말이 되는지 보는 상한 — 기다림이 아님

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
  assert.match(g, /\|\| 'patrol' \}\}$/, "순찰은 'patrol' 그룹");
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
