// Orchestrator entry point.
//   node scripts/orch/main.mjs event    -> orchestrator.yml (state transitions)
//   node scripts/orch/main.mjs prepare  -> claude-work.yml / work job, before Claude
//   node scripts/orch/main.mjs commit   -> claude-work.yml / work job, after Claude
//   node scripts/orch/main.mjs publish  -> claude-work.yml / publish job (open PR / request review / block)

import { shardedFullTests, splitsPytest, pytestRule } from "./ci-shape.mjs";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { pathToFileURL } from "node:url";
import { decide as testsDecide } from "./tests-needed.mjs";
import * as C from "./core.mjs";
import { client, RUN_ACTIVE } from "./github.mjs";
import { createLock } from "./lock.mjs";
import { toolRulesReport } from "./tool-rules.mjs";
import { checkWorktree as checkLineJoins, describe as describeJoin } from "./diff-shape.mjs";
import { runCheck as checkCasesNow, summaryNote as casesNote, fitSummary } from "./case-check.mjs";
import { noteClaudeAuth } from "./claude-auth.mjs";
import { codexOpen } from "./codex-memo.mjs";
import { readInstalledTools, readImpactMap, toolGuide, hasPlaywright, hasScreensScript, screenStep } from "./tool-guide.mjs";
import * as R from "./reconcile.mjs";
import { checkOwnToken } from "./token-check.mjs";
import { checkSetup, ENGINE_LABELS, HUB } from "./setup-check.mjs";
import { noteBlock, nextBlocks, reasonKey, openAlert, ALERT_LABEL, alertSettled, SETTLED_NOTE } from "./repeat-guard.mjs";
import { PLAN_MARK as AUTO_PLAN_MARK } from "./plan-next.mjs";
import { ASK_LABEL, askRefusal, nextAsk, askOn, refuseAsk } from "./ask.mjs";
import { startPlan, giveGo, selfWritten, readAuto, closeHeld, asPicked, readFound, nextUpText } from "./work-source.mjs";   // 2.245.0 저절로 시작해도 되는 일인지 한 곳
import { nearlyDone, prewritten, baseLost } from "./prewrite.mjs";
import { catchUpRunBranch } from "./run-catchup.mjs";
import { draftBranch, draftOn, takeDraft, startDraft, firstStep, isDraftTitle, DRAFT_STEP, DRAFT_RULE } from "./draft.mjs";   // 2.253.0 감사받는 동안 쓴 초안
import { shortOn, shortText, askText, dangerText, addSaid, DANGER_AGAIN, askAnswer, saidBlock } from "./short-path.mjs";   // 2.263.0 짧은 길
import { joinOn, joinBody, joinedText } from "./join-steps.mjs";   // 2.249.0 이어지는 스텝을 한 번에
import { previousReviews, planHash, autoNext, capAfter, goesShort, judgedShort, MAX_ROUNDS } from "./plan-review.mjs";
import { readTestSwitches, withTestSwitches, fakeLimitTranscript, swapModelArgs, swapModel, handoffOn } from "./test-switches.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";
import { countAutoResumes, MAX_AUTO_RESUMES, tellHub } from "./pm-unblock.mjs";
import { SCREEN_OK, SCREEN_REVIEW, screenAskMark, screenGateFiles, screenFilesIn, filesCut, screenApproved, screenAskText, photoStatus, screenAskStep, readShotIndex, screenFingerprint, screenApprovalSince, refreshPhotoLine, askPhotoMark, mustLook, samePhotosVerdict, samePhotosText, samePhotosMark } from "./screen-gate.mjs";
import { isMockup, mockupProblems, mockupOutside, MOCKUP_MARK, mockupPhotoReuse, addedScreensText, SCREENS_LIST_DIR } from "./mockup.mjs";
import { routesOf as pageRoutesOf, routeCovered, skipped as routeSkipped } from "./screen-routes.mjs";   // 2.143.0 화면 시안
import { OUTSIDE_LABEL, OUTSIDE_MARK, PM_LABEL as OUTSIDE_PM_LABEL, outsidePrs, listedNumbers, outsideLine, outsideBody, noticeOld, noticeSettled } from "./outside-work.mjs";
import { outputWriter } from "./gh-output.mjs";
import { screenCiFailReason, verifyFailText } from "./log-kinds.mjs";   // 2.157.0 진행 기록 문구 한 장부
import { onePrOn, opensToMain, notToMain } from "./one-pr.mjs";   // 2.258.0 한 단계 계획은 처음부터 main으로
import { gatherOn, gatherPlan, gathered, everGathered, groupView, coversPlan, PRE_FILE } from "./gather.mjs";   // 2.259.0 검수·CI는 모아서 한 번
import { splitOn, splitStep, SPLIT_RULE } from "./split-write.mjs";   // 2.262.0 큰 스텝은 코드와 테스트를 동시에
import { noticeFrom, stepCoversFinal, reuseMarker, passedPrNumbers, SHA_RE } from "./ci-reuse.mjs";   // 2.162.0 최종 PR 검사 재사용

const env = process.env;
const REPO = env.GITHUB_REPOSITORY;
const OWNER = REPO?.split("/")[0];
const RUN_URL = `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${REPO}/actions/runs/${env.GITHUB_RUN_ID}`;

// Write client = owner PAT (its events trigger CI and Codex). Read/dispatch client = workflow GITHUB_TOKEN.
// 2.240.0: write client의 읽기도 READ_TOKEN으로(github.mjs) — 사용자 토큰으로 읽는 것은 계획 상태(/issues)·잠금·쓴 직후뿐.
const gh = () => client(env.BOT_PAT, REPO, { readToken: env.READ_TOKEN });
const ro = () => client(env.READ_TOKEN || env.BOT_PAT, REPO);

// 순찰 타이머는 reconcile.mjs의 TIMERS 한 곳에(2.21.0).
const SELF_CHECKS = ["advance", "work", "publish"];

// 2.16.0: 엔진 고정 — 재사용 워크플로가 받은 허브 엔진 SHA(ORCH_ENGINE_SHA)를 run 시작·재개 때 저장하고, 구현·검수·충돌 정리
// 요청에 같은 SHA를 넘겨 한 스텝이 같은 엔진으로 끝까지 돈다. 2.243.0: 다음 스텝을 시작할 때는 그때의 안정 엔진으로 다시 고정한다 — 전에는
// 계획이 끝날 때까지 시작 때 엔진이라, 12-24 퀀트 #748은 02:51에 시작해 06:20 검수까지 04:16에 넣은 검수 줄이기를 못 받았다. 상태 기계(orchestrator)는 여러 run을 함께 보므로 늘 안정 엔진으로 돈다.
const engineSha = () => (SHA_RE.test(env.ORCH_ENGINE_SHA ?? "") ? env.ORCH_ENGINE_SHA : null);
const pinNow = () => (engineSha() ? { engineSha: engineSha() } : {});
const pinInputs = (run) => (SHA_RE.test(run.state?.engineSha ?? "") ? { engine: run.state.engineSha } : {});

const now = () => new Date().toISOString();
const SW = () => C.readSwitches(env);
const log = (...a) => console.log("[orch]", ...a);

const setOutput = outputWriter("orch");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
/**
 * claude-code-action rewrites the checkout's git credentials, so push with an explicit token URL.
 * (BOT_PAT is a registered secret, so Actions masks it in any log output.)
 */
function pushUrl() {
  return env.BOT_PAT ? `https://x-access-token:${env.BOT_PAT}@github.com/${REPO}.git` : "origin";
}
/**
 * 2.143.0: 새 구현 회차의 스텝 갈래 이름이 원격에 이미 있으면(취소 뒤 다시 시작한 계획이 앞 시도의 갈래를 남김) 푸시가 non-fast-forward로
 * 거절돼 '작업 실행 실패'로 멈췄다(퀀트 #567 Step 2, 12-19 15:02 — 14:31 취소 전 첫 시도의 orch/run-567-step-2). 남은 갈래를
 * orch-stale/ 아래로 옮겨 내용은 지우지 않고(정리 도구는 orch/ 갈래만 봄) 이름을 비운다. 재발 방지: flow.test '2.143.0 남은 스텝 갈래'.
 */
function moveStaleStepBranch(branch) {
  const line = gitOk("ls-remote", "--heads", "origin", `refs/heads/${branch}`).trim();
  const sha = line.split(/\s+/)[0];
  if (!sha) return null;
  const keep = `orch-stale/${branch.replace(/^orch\//, "")}-${sha.slice(0, 7)}`;
  git("fetch", "origin", `refs/heads/${branch}`);
  git("push", pushUrl(), `FETCH_HEAD:refs/heads/${keep}`);
  git("push", pushUrl(), `:refs/heads/${branch}`);
  log(`step branch ${branch} already existed (${sha.slice(0, 7)}, left by an earlier attempt) -> moved to ${keep}`);
  return keep;
}

/** Same as git() but a non-zero exit (e.g. `git grep` with no match) returns "" instead of throwing. */
function gitOk(...args) {
  try { return git(...args); } catch (e) { return String(e.stdout ?? "").trim(); }
}


// ---------------------------------------------------------------- run I/O

async function loadRun(n, c = gh()) {
  const issue = await c.get(`/issues/${n}`, { allow404: true });
  if (!issue || issue.pull_request) return null;
  const parsed = C.parsePlan(issue.body);
  const state = C.readState(issue.body, n);
  return {
    n: Number(n),
    issue,
    plan: parsed.ok ? { ...groupView(parsed.plan, state), ...(state?.short === true ? { short: true } : {}) } : null,   // 2.263.0 짧은 길 표시는 엔진 상태에만 있다(계획 글에 적혀 있어도 안 믿음)
    wholePlan: parsed.ok ? parsed.plan : null,   // 2.259.0: 모아 검수하는 동안 plan의 지금 스텝은 모은 스텝을 더한 보기. 저장·보고는 원래 계획으로
    planError: parsed.ok ? null : parsed.error,
    state,
    persisted: state,   // 2.184.0: 마지막으로 읽거나 저장한 상태(save가 메모리에서만 바꾼 값을 골라 다시 읽은 상태 위에 얹을 때 비교)
  };
}

/** 2.100.5: 취소된 run을 저장하려다 멈춤 — 이벤트 처리는 여기서 끝낸다(로그만). */
class CancelledRace extends Error {
  constructor(n) { super(`run #${n} was cancelled meanwhile; dropping this event`); this.name = "CancelledRace"; }
}
/** 2.184.0: 그사이 다른 이벤트가 run을 멈춤·끝 단계로 바꿈 — 낡은 상태로 되돌리지 않고 이 이벤트를 버린다(로그만, 순찰이 이어 감). */
class HaltedRace extends Error {
  constructor(n, status) { super(`run #${n} moved to ${status} meanwhile; dropping this event`); this.name = "HaltedRace"; }
}

/** 2.188.0: '그새 다른 이벤트가 run을 바꿔 이 이벤트를 버림' 오류 이름 — 판단을 한 곳에(다시 던지기·정상 종료·라벨 되돌리기 건너뜀). */
const RACE_ERRORS = new Set(["CancelledRace", "HaltedRace"]);

/** 2.100.5: 이 run 갈래에서 열린 PR(스텝·최종)을 모두 닫는다. 저장된 상태가 아니라 지금 열린 PR 목록을 본다. */
async function closeRunPrs(n) {
  const open = await ro().all(`/pulls?state=open&per_page=100`).catch((e) => { log(`list open PRs for #${n} failed: ${e.message}`); return []; });
  for (const pr of open.filter((p) => p.user?.login === OWNER && C.isRunBranch(p.head?.ref, n))) {
    await gh().patch(`/pulls/${pr.number}`, { state: "closed" }).catch((e) => log(`close PR #${pr.number} for #${n} failed: ${e.message}`));
    log(`closed PR #${pr.number} of cancelled run #${n}`);
  }
}

/** 2.259.0: 원래 계획. 모아 검수하는 보기(groupView)가 아닐 때는 지금 들고 있는 plan 그대로다(이번 시작에서 스텝을 합친 계획 포함). */
const wholeOf = (run) => (run.wholePlan && run.state?.group && run.plan?.steps?.length === run.wholePlan.steps.length ? run.wholePlan : run.plan);

/** 2.249.0: 이번 시작에서 스텝을 합쳤으면, 저장 직전에 다시 읽은(합치기 전) 본문도 같은 규칙으로 합친다. 이미 합친 본문은 그대로(join: false). */
function joinedAgain(run, body, plan) {
  const j = run.joined ? joinBody(body) : null;
  return j ? { body: j.body, plan: j.plan } : { body, plan };
}

/** save의 mark: 이 라벨을 본문과 같은 요청에서 더한다 — 상태와 라벨 사이에 끊길 틈이 없어야 하는 곳에만. 그 요청은 라벨 목록을 통째로 바꾸므로 방금 읽은 Issue에서 만든다. */
const markLabels = (issue, mark) => (mark && !C.hasLabel(issue, mark) ? { labels: [...(issue.labels ?? []).map((l) => l.name ?? l), mark] } : {});
async function save(run, patch, logLine, { mark = null } = {}) {
  let state;
  // 2.212.0: 새로 맡긴 요청(requestedAt)이면 '한 번 더 맡김'(R7) 표시도 새로 센다 — 부르는 곳마다 비우다 빠지면 그 요청은 R7이 다시 맡기지 않아 75분 뒤 멈췄다
  if (patch && "requestedAt" in patch && !("redispatchedAt" in patch)) patch = { ...patch, redispatchedAt: null };
  if (run.lane != null || isLaneRun(run.state)) state = await saveShared(run, patch, mark);
  else {
    // 2.100.5: 취소는 다른 이벤트 줄에서 올 수 있다 — 취소 전에 읽은 상태로 덮어쓰지 않고, 그새 연 PR도 닫는다.
    // 2.184.0: 취소만이 아니다 — 다시 읽은 상태가 더 새것이면 그 위에 patch를 얹고(다른 이벤트가 바꾼 값을 살림), 그사이 멈춤·끝
    // 단계로 갔으면 이 이벤트를 버린다(core.saveBase). 본문도 다시 읽은 것을 써서 그사이 고친 계획 글을 되돌리지 않는다.
    let base = run.state, issueBody = run.issue.body;
    if (run.state && patch?.status !== "cancelled" && run.state.status !== "cancelled") {
      const live = await gh().get(`/issues/${run.n}`).catch(() => null);
      const fresh = live ? C.readState(live.body, run.n) : null;
      if (C.cancelledUnderneath(run.state, fresh, patch)) {
        await closeRunPrs(run.n);
        throw new CancelledRace(run.n);
      }
      const pick = C.saveBase(run.state, fresh, patch, R.LANE_HALTED);
      if (pick.race) throw new HaltedRace(run.n, pick.race);
      // 2.184.0 검수 #875: 다시 읽은 상태 위에 쓸 때도 이 이벤트가 메모리에서만 바꾼 값(예: 이미 합쳐진 PR 재개가 onPass 전에 고친 status·reason·engineSha)은 살린다.
      // persisted를 모르는 run(직접 만든 보기)은 메모리 값을 고를 수 없으니 예전처럼 처음 읽은 상태 위에 쓴다.
      if (pick.base !== run.state && run.persisted) { base = { ...pick.base, ...C.localDelta(run.state, run.persisted) }; issueBody = live.body; }
    }
    state = { ...(base ?? { v: 1 }), ...patch, v: 1, issue: run.n, updatedAt: now() };   // 2.131.0: 이 상태가 어느 Issue 것인지
    const { body: text } = joinedAgain(run, issueBody, run.plan);
    const body = C.composeBody(text, wholeOf(run), state);
    await gh().patch(`/issues/${run.n}`, { body, ...markLabels(mark ? await gh().get(`/issues/${run.n}`) : run.issue, mark) });
    run.state = state;
    run.persisted = state;
    run.issue.body = body;
  }
  // 2.212.0: 상태는 이미 저장됐다. 기록 글 하나가 실패했다고(GitHub 5xx) 뒤의 라벨·시작 요청까지 건너뛰면 run이 멈춘 줄도 모르게 멈추고 다음 계획까지 막았다
  if (logLine) await comment(run.n, logLine).catch((e) => log(`log comment on #${run.n} failed (state saved): ${e.message}`));
  return state;
}

// ---------------------------------------------------------------- lanes: parallel steps (2.23.0, S7)
//
// 동시 실행 run(state.lanes가 있음)은 진행 중인 스텝마다 '레인'(lanes[stepId])에 스텝 단위 값을 둔다. 스텝 단위 처리 함수
// (dispatchWork·evaluatePR·onFail·publish·prepare·recoverPushedWork…)는 레인 보기(laneView)를 받아 예전 코드 그대로 돈다.
// run 상위 status·step·pr는 가장 낮은 진행 중 레인을 비춘다(상황판·시작 가드·pm-unblock이 그대로 읽게). 중단·취소·최종 단계는
// run 단위라 레인 상태보다 우선한다(늦게 온 레인 이벤트는 '오래된 이벤트'로 무시됨). 레인끼리는 이벤트 큐가 PR마다 따로라
// 실제로 동시에 돌므로, 저장은 run 잠금(refs/orch-lock/run-<n>) 안에서 Issue를 다시 읽어 자기 레인·run 값만 바꾼다.

/** 레인에 두는 스텝 단위 값. 이 밖의 값(passed·stepInfo·reason·한도·engineSha·finalPr…)은 run 단위. */
const LANE_KEYS = ["status", "attempt", "retries", "pr", "requestedAt", "redispatchedAt", "impl", "held", "nudged", "codexReviewFor",
  "codexFallbackFor", "claudeReviewFor", "reviewRequestedAt", "claudeRetried", "fixFrom", "conflictRedo", "appAskedFor",
  // 2.164.0 ciRerunFor: 시간 초과·취소 검사 다시 돌리기 표시는 스텝(레인)마다 — 동시 실행 레인끼리 덮어쓰면 같은 커밋을 끝없이 다시 돌림
  // 2.165.0 fixNote: 검사 기록·시안 이유도 레인마다 — 다른 레인의 기록이 고치기 지시에 섞이지 않게
  // 2.166.0 dispatchedAt: 이 스텝 작업을 마지막으로 새로 맡긴 시각 — 이보다 먼저 만들어진 실행의 결과는 낡음
  "ciRerunFor", "fixNote", "dispatchedAt",
  // 2.214.0 codexFallbackWhy: Claude로 넘긴 까닭도 커밋(레인)마다
  "codexFallbackWhy"];
/** run 단위 상태: 레인 상태보다 우선한다. */
const RUN_STATUSES = R.LANE_HALTED;   // run 전체 상태: 레인 상태보다 앞섬(reconcile L1과 같은 목록)

const isLaneRun = (st) => !!(st?.lanes && typeof st.lanes === "object");

const newLane = (attempt = 1) => ({
  status: "implementing", attempt, retries: 0, pr: null, requestedAt: now(), redispatchedAt: null, impl: null, held: null, nudged: [],
  codexReviewFor: null, codexFallbackFor: null, codexFallbackWhy: null, claudeReviewFor: null, reviewRequestedAt: null, claudeRetried: [], fixFrom: null, conflictRedo: 0, appAskedFor: null,
  fixNote: null,
  dispatchedAt: null,
  ciRerunFor: null,   // 2.164.0: 없으면 laneState가 run 상위에 비친 다른 레인 값을 읽음
});

/** 스텝 k의 보기: run 값 위에 레인 값. 레인이 없으면 'stale', run이 중단·취소·최종 단계면 그 상태. */
function laneState(st, k) {
  const l = st?.lanes?.[k];
  const out = { ...st, ...(l ?? {}), step: Number(k) };
  if (!l) out.status = "stale";
  if (RUN_STATUSES.includes(st?.status)) out.status = st.status;
  return out;
}
const laneView = (run, k) => ({ ...run, lane: Number(k), state: laneState(run.state, k) });
/** 스텝 k 이벤트가 볼 run: 동시 실행 run이면 레인 보기, 아니면 그대로. */
const stepView = (run, k) => (run && isLaneRun(run.state) ? laneView(run, k) : run);

/** run 상위 값을 가장 낮은 레인(또는 prefer — 중단한 레인)으로 맞춘다. */
function mirrorLanes(st, prefer = null) {
  const ks = Object.keys(st.lanes ?? {}).map(Number).sort((a, b) => a - b);
  if (!ks.length) return st;
  const run = RUN_STATUSES.includes(st.status);
  if (run && prefer == null) return st;
  const k = prefer != null && st.lanes[prefer] ? prefer : ks[0];
  const out = { ...st, step: k };
  for (const key of LANE_KEYS) if (key !== "status") out[key] = st.lanes[k][key] ?? null;
  if (!run) out.status = st.lanes[k].status;
  return out;
}

const lockScope = new AsyncLocalStorage();
/**
 * run 잠금. 같은 실행 흐름 안에서는 다시 잡지 않는다(재진입).
 * 2.23.1: 동시 실행 run 상태에는 저장할 때마다 1씩 늘어나는 번호(rev)가 있다. 잠금을 풀 때 마지막 rev를 잠금 커밋에 남기고,
 * 다음에 잡는 쪽은 그 rev 이상인 Issue 본문을 읽을 때까지 다시 읽는다(GitHub의 쓰기 직후 읽기 지연으로 낡은 상태를 덮어쓰지 않게).
 */
async function withRunLock(n, fn) {
  const held = lockScope.getStore();
  if (held?.has(n)) return fn();
  const lock = createLock(gh(), `run-${n}`, { owner: `${env.GITHUB_RUN_ID ?? "local"}:${n}`, staleMin: 5 });
  if (!(await lock.acquire({ waitMs: 90_000 }))) throw new Error(`run #${n} 잠금을 얻지 못했습니다(다른 실행이 쓰는 중) — 순찰이 이어 갑니다`);
  const ctx = { rev: Number(lock.prevNote?.rev) || 0 };
  try {
    return await lockScope.run(new Map([...(held ?? []), [n, ctx]]), fn);
  } finally {
    const freed = await lock.release({ note: { rev: ctx.rev } }).catch((e) => log(`run lock release failed: ${e.message}`));
    // 2.23.6: 풀기가 거절되면 잠금이 그사이 남의 것이 됐다는 뜻(같이 잡혔던 것) — 조용히 넘기지 않고 남긴다.
    if (freed === false) log(`run #${n} lock was no longer ours at release (rev ${ctx.rev}) — a racing save may have been overwritten; the patrol re-checks`);
  }
}

/** 잠금 안에서 동시 실행 run 읽기: 이 잠금이 아는 마지막 저장(rev)보다 낡은 본문이면 다시 읽고, 끝내 낡으면 덮어쓰지 않고 멈춘다. */
async function loadShared(n) {
  const ctx = lockScope.getStore()?.get(n);
  const want = ctx?.rev ?? 0;
  const run = await loadRunExpecting(n, (r) => !r?.state || (r.state.rev ?? 0) >= want);
  const got = run?.state?.rev ?? 0;
  if (run?.state && got < want) throw new Error(`run #${n} 상태가 아직 최신이 아닙니다(rev ${got} < ${want}) — 덮어쓰지 않고 순찰이 이어 갑니다`);
  if (ctx && got > ctx.rev) ctx.rev = got;
  return run;
}

/** 동시 실행 run 저장: 잠금 안에서 다시 읽고, 레인 보기면 레인 값은 그 레인에만, 나머지는 run에. */
async function saveShared(run, patch, mark = null) {
  return withRunLock(run.n, async () => {
    const fresh = await loadShared(run.n);
    if (C.cancelledUnderneath(run.state, fresh?.state, patch)) { await closeRunPrs(run.n); throw new CancelledRace(run.n); }   // 2.238.0: 레인 run도 save와 같이 — 취소를 덮어쓰지 않는다
    const base = fresh?.state ?? run.state ?? { v: 1 };
    const lanePatch = {}, top = {};
    for (const [k, v] of Object.entries(patch)) {
      if (run.lane != null && k === "step") continue;
      const toLane = run.lane != null && LANE_KEYS.includes(k) && !(k === "status" && RUN_STATUSES.includes(v));
      (toLane ? lanePatch : top)[k] = v;
    }
    let next = { ...base, ...top };
    if (run.lane != null && Object.keys(lanePatch).length && next.lanes?.[run.lane]) {
      next.lanes = { ...next.lanes, [run.lane]: { ...next.lanes[run.lane], ...lanePatch, updatedAt: now() } };
    }
    const rev = (base.rev ?? 0) + 1;
    next = mirrorLanes({ ...next, v: 1, issue: run.n, rev, updatedAt: now() }, RUN_STATUSES.includes(top.status) ? run.lane : null);
    const issue = fresh?.issue ?? run.issue;
    const text = joinedAgain(run, issue.body, fresh?.plan ?? run.plan);
    const body = C.composeBody(text.body, text.plan, next);
    await gh().patch(`/issues/${run.n}`, { body, ...markLabels(issue, mark) });
    const ctx = lockScope.getStore()?.get(run.n);
    if (ctx) ctx.rev = rev;
    run.issue.body = body;
    run.state = run.lane != null ? laneState(next, run.lane) : next;
    return run.state;
  });
}

/**
 * 동시 실행 run에서 지금 시작할 수 있는 스텝을 레인으로 열고 구현을 맡긴다. 진행 중인 레인도 시작할 스텝도 없고 모든 스텝이
 * 통과했으면 최종 PR을 연다. run 잠금 안에서, 방금 다시 읽은 run(레인 보기 아님)으로 부른다.
 */
async function schedule(run0) {
  // 잠금 안에서 다시 읽는다: 부른 쪽이 가진 상태는 그사이 레인 디스패치(보류 저장 등)로 낡았을 수 있다.
  const run = (await loadShared(run0.n)) ?? run0;
  const st = run.state;
  if (!isLaneRun(st) || RUN_STATUSES.includes(st.status)) return;
  const running = Object.keys(st.lanes).map(Number);
  const ready = C.readySteps(run.plan, { passed: st.passed ?? {}, running, cap: st.parallel ?? 2 });
  if (ready.length) {
    const lanes = { ...st.lanes };
    for (const k of ready) lanes[k] = newLane();
    const all = [...running, ...ready].sort((a, b) => a - b);
    await save(run, { lanes, ...(running.length ? {} : pinNow()) }, `▶️ Step ${ready.join("·")} 구현 시작${all.length > 1 ? ` (동시 진행: Step ${all.join("·")})` : ""}`);
    for (const k of ready) await dispatchWork(laneView(run, k), "implement");
    return;
  }
  if (running.length) return;
  if (run.plan.steps.every((s) => st.passed?.[s.id])) {
    await save(run, { lanes: null, status: "implementing", step: run.plan.steps.length, pr: null, impl: null, held: null, finalPr: null, requestedAt: now(), redispatchedAt: null });
    return openFinal(run);
  }
  // needs는 앞 스텝만 가리킬 수 있어(validatePlan) 여기 오면 안 되지만, 오면 조용히 멈추지 않고 사람에게 보인다.
  return block(run, "동시 실행 계획에서 시작할 수 있는 스텝이 없습니다 (steps의 needs를 확인해 주세요).", null, "work");
}

/**
 * 스텝 PR이 통합 브랜치(orch/run-N)의 새 변경과 겹침: 한 번은 통합 브랜치 최신에서 다시 구현, 두 번째는 중단.
 * 동시 실행 레인은 먼저 합쳐진 다른 스텝과 겹칠 때(2.23.0), 한 스텝씩 도는 계획은 그사이 사람이 통합 브랜치를 직접 고쳤을 때
 * (2.100.10, 시험장 SC12 #524 — 전에는 '스텝 PR 합치기 실패 (405): PUT … {json}' 원문으로 바로 멈춤).
 */
/** 2.144.5: 레인 스텝 PR 합치기가 405(통합 브랜치가 막 바뀜)면 같은 커밋으로 다시 합쳐 볼 횟수. 그래도 안 되면 예전처럼 다시 구현. */
export const LANE_MERGE_RETRIES = 3;

async function redoConflict(run, pr, why) {
  const where = pr.base?.ref === "main" ? "main" : "통합 브랜치";
  const by = run.lane != null ? "동시에 진행한 다른 스텝" : "그사이 들어온 다른 변경(사람이 직접 고친 것 등)";
  // 2.100.11: 두 이벤트(검수 결과·CI 등)가 같은 겹친 PR을 동시에 평가하면 다시 구현이 두 번 돌았다(시험장 #537: 🔀 두 번, 구현 작업 두 개).
  // 잠금 안에서 다시 읽어 아직 이 PR을 들고 있을 때만 한 번 차지한다.
  const claim = await withRunLock(run.n, async () => {
    const fresh = await loadShared(run.n).catch(() => null);
    const view = fresh && run.lane != null ? stepView(fresh, run.lane) : fresh;
    const st = view?.state ?? run.state;
    if (view?.state && (st.pr !== pr.number || st.status === "blocked" || (st.attempt ?? 1) !== (run.state.attempt ?? 1))) return null;
    if ((st.conflictRedo ?? 0) >= 1) return { block: st };
    const attempt = (st.attempt ?? 1) + 1;
    // 먼저 저장해 이 PR을 놓게 한다(닫힘 이벤트가 먼저 돌면 '합쳐지지 않고 닫힘'으로 중단하지 않게).
    await save(run, { ...newLane(attempt), conflictRedo: 1 },
      `🔀 Step ${st.step} PR #${pr.number}이 ${where}의 ${by}과 겹칩니다 (${why}) → 최신 코드에서 다시 구현합니다 (시도 ${attempt}).`);
    return { redo: true };
  });
  if (!claim) return log(`Step PR #${pr.number} conflict already handled by another job`);
  if (claim.block) {
    return block(run, `Step ${claim.block.step} PR #${pr.number}이 ${where}의 ${by}과 겹쳐 합칠 수 없습니다 (${why}, 다시 구현한 뒤에도). 겹치는 파일을 정리하고 orch:go를 다시 붙여 주세요.`, pr.html_url, "work");
  }
  await gh().post(`/issues/${pr.number}/comments`, { body: `${C.LOG_MARK}\n${where}에 ${by}이 먼저 들어와 이 PR과 겹칩니다. 최신 코드에서 이 스텝을 다시 구현하므로 닫습니다.` }).catch(() => {});
  await gh().patch(`/pulls/${pr.number}`, { state: "closed" }).catch((e) => log(`close PR #${pr.number} failed: ${e.message}`));
  await dispatchWork(run, "implement");
}

/** 레인 통과: 잠금 안에서 다시 읽고 통과를 적은 뒤 다음 스텝을 연다(두 레인이 동시에 통과해도 한 번씩). */
async function passLane(view, pr, stepId, info, line) {
  return withRunLock(view.n, async () => {
    const run = await loadShared(view.n);
    const st = run?.state;
    if (!st?.lanes?.[stepId] || st.passed?.[stepId]) return log(`Step ${stepId} pass already recorded`);
    const lanes = { ...st.lanes };
    delete lanes[stepId];
    await save(run, { passed: { ...(st.passed ?? {}), [stepId]: pr.number }, stepInfo: { ...(st.stepInfo ?? {}), [stepId]: info }, lanes }, line);
    return schedule(run);
  });
}

/** 중단된 동시 실행 run 재개: 끝나지 않은 레인마다 열린 PR을 닫고 새 시도로 다시 구현, 남는 자리는 다음 스텝으로. */
async function resumeLanes(run0) {
  return withRunLock(run0.n, async () => {
    const run = await loadShared(run0.n);
    const st = run.state;
    if (C.cancelledUnderneath(run0.state, st)) throw new CancelledRace(run0.n);   // 2.238.0: 잠금을 기다리는 사이 취소됨
    const lanes = {}, passed = { ...(st.passed ?? {}) }, stepInfo = { ...(st.stepInfo ?? {}) }, close = [], merged = [];
    for (const [k, l] of Object.entries(st.lanes ?? {})) {
      const pr = l.pr ? await gh().get(`/pulls/${l.pr}`, { allow404: true }) : null;
      // 합쳐졌는데 통과 기록 전에 멈춘 레인 — 2.187.0: 검수·CI 판정을 확인하지 않은 통과라 임시 통과(최종 PR Claude 재검수, 레인 없는 run 재개와 같음)
      if (pr?.merged_at) { passed[k] = pr.number; stepInfo[k] = { ...(stepInfo[k] ?? {}), reviewer: "merged", provisional: true, retries: l.retries ?? 0 }; merged.push(k); continue; }
      if (pr?.state === "open") close.push(pr.number);
      lanes[k] = newLane((l.attempt ?? 1) + 1);
    }
    const redo = Object.keys(lanes);
    await save(run, { status: "implementing", reason: null, lanes, passed, stepInfo, ...pinNow() },
      `▶️ 재개: ${redo.length ? `Step ${redo.join("·")}을 새로 구현합니다` : "남은 스텝을 이어 갑니다"}${merged.length ? ` (Step ${merged.join("·")}은 이미 합쳐져 임시 통과로 기록 — 최종 반영 전 Claude 재검수)` : ""}.`);
    for (const p of close) {
      await gh().post(`/issues/${p}/comments`, { body: `${C.LOG_MARK}\n재개로 이 스텝을 처음부터 다시 구현하므로 PR을 닫습니다.` }).catch(() => {});
      await gh().patch(`/pulls/${p}`, { state: "closed" }).catch((e) => log(`close PR #${p} failed: ${e.message}`));
    }
    await markRunning(run);
    for (const k of redo) await dispatchWork(laneView(run, k), "implement");
    return schedule(run);
  });
}

const comment = (num, text, opts) => gh().post(`/issues/${num}/comments`, { body: `${C.LOG_MARK}\n${text}` }, opts);
/** 2.212.0: 안내 글 — 5xx면 다시 쓰고, 끝내 실패해도 하던 일을 실패로 만들지 않는다(두 번 달려도 없는 것보다 낫다). */
const tell = (num, text) => comment(num, text, { retry: true }).catch((e) => log(`notice on #${num} failed: ${e.message}`));

async function ensureLabels() {
  // 2.233.0: 있는 라벨은 만들어 보지 않는다(계획을 시작할 때마다 라벨 수만큼 거절당했다). 목록을 못 읽거나 100개를 넘어 안 보이면 전처럼 만들어 본다.
  const have = new Set(((await gh().get("/labels?per_page=100").catch(() => null)) ?? []).map((l) => l?.name));
  for (const [name, color] of Object.entries(ENGINE_LABELS)) {
    if (have.has(name)) continue;
    try {
      await gh().post("/labels", { name, color }, { retry: true });
    } catch (e) {
      if (e.status !== 422) throw e; // 422 = already exists
    }
  }
}

async function setLabels(n, add = [], remove = []) {
  if (add.length) await gh().post(`/issues/${n}/labels`, { labels: add }, { retry: true });   // 2.212.0: 같은 라벨을 두 번 붙여도 같다
  for (const l of remove) {
    try {
      await gh().del(`/issues/${n}/labels/${encodeURIComponent(l)}`);
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
}

// 2.36.0 Codex 한도 메모(저장소 단위). 판단할 때마다 라벨 하나를 읽는다(GET 1번).
async function repoCodexLimit() {
  return (await repoCodexMemo()).until;
}
/** 2.93.2: 메모 시각과 이유(한도·로그인 없음). */
async function repoCodexMemo() {
  const label = await gh().get(`/labels/${encodeURIComponent(C.CODEX_LIMIT_LABEL)}`, { allow404: true }).catch(() => null);
  const until = C.codexLimitMemo(label);
  return { until, why: until ? C.codexMemoWhy(label) : null, free: C.codexMemoFree(label), label };
}
async function rememberCodexLimit(until, why = "limit") {
  if (!until || !C.memoNeedsUpdate(await repoCodexLimit(), until)) return;
  const body = { description: C.codexLimitDesc(until, why) };
  try { await gh().patch(`/labels/${encodeURIComponent(C.CODEX_LIMIT_LABEL)}`, body); }
  catch { await gh().post("/labels", { name: C.CODEX_LIMIT_LABEL, color: "ededed", ...body }).catch((e) => log(`codex limit memo: ${e.message}`)); }
}

/** 2.145.0: Claude 한도 메모(저장소 라벨). 허브 지킴이가 읽고 풀리는 시각에 순찰을 바로 깨운다. 실패해도 대기는 그대로(다음 정기 깨우기가 이어감). */
async function rememberClaudeLimit(until, since = null) {
  if (!C.validLimitUntil(until)) return;
  const label = await gh().get(`/labels/${encodeURIComponent(C.CLAUDE_LIMIT_LABEL)}`, { allow404: true }).catch(() => null);
  if (!C.claudeMemoNeedsUpdate(label, until, WEEK_READING)) return;   // 2.214.0: 일찍 풀린 옛 메모는 더 이른 새 한도로도 바꿈
  const body = { description: C.claudeLimitDesc(until, since) };   // 2.214.0: 걸린 시각도(메모만으로 주간 한도 일찍 풀림 판단)
  try {
    if (label) await gh().patch(`/labels/${encodeURIComponent(C.CLAUDE_LIMIT_LABEL)}`, body);
    else await gh().post("/labels", { name: C.CLAUDE_LIMIT_LABEL, color: "ededed", ...body });
  } catch (e) { log(`claude limit memo: ${e.message}`); }
}

/** Hold new work while switches forbid it. Logs once per distinct reason. */
async function holdWork(run, mode, reason) {
  const prev = run.state?.held;
  if (prev?.mode === mode && prev?.reason === reason) return;
  await save(run, { held: { mode, reason, since: now() } },
    `⏸️ 대기 (Step ${run.state?.step ?? "-"}): ${reason}. ${C.holdEnds(reason)} 자동으로 이어갑니다.`);
}

/** 2.214.0: 지금 구현·수정을 누가 하나(core.pickImpl) — run 상태·저장소 메모·열쇠를 같은 모양으로 넣는 한 곳. */
const implNow = (st, memo) => C.pickImpl(C.withRepoLimit(C.limitByMemo(st, memo), memo.until), SW(), Date.now(), { hasKey: hasCodexKey() });
/** 직접 Codex 열쇠가 있나 — 호출 파일이 '없다'고 알려 준 때만 false(빈 값은 모름 = 있다고 봄, 2.93.2). */
const hasCodexKey = () => env.ORCH_HAS_CODEX_KEY !== "no";

/** Claude hit the subscription usage limit: wait until it resets, then resume automatically (no block). */
async function holdUntilLimit(run, mode, until) {
  // Codex can develop while Claude is limited: hand the same step over instead of waiting.
  const memo = await repoCodexMemo();
  if (implNow({ ...run.state, claudeLimitedUntil: until, claudeLimitedAt: now(), held: null }, memo) === "codex") {
    await save(run, { claudeLimitedUntil: until, claudeLimitedAt: now(), held: null, requestedAt: now() },
      `🔀 Step ${run.state?.step ?? "-"}: Claude 사용량 한도(${C.kst(until)}까지) → Codex가 이어서 ${mode === "fix" ? "수정" : "구현"}합니다.`);
    await dispatchWork(run, mode);
    return;
  }
  await save(run, { claudeLimitedUntil: until, claudeLimitedAt: now(), held: { mode, reason: "Claude 사용량 한도", since: now(), until } },
    `⏸️ 대기 (Step ${run.state?.step ?? "-"}): Claude 사용량 한도. ${C.kst(until)}에 한도가 풀리면 바로 이어갑니다.`);
  await rememberClaudeLimit(until, now());
}

/** 2.175.0: 엔진 시작 때 읽은 가장 최근 주간 사용량 기록(weekly-lock). 한도 대기를 일찍 풀지 판단한다. */
let WEEK_READING = null;

/**
 * 2.175.0 [버그]: Claude 한도 대기 중인데 그 뒤에 잰 주간 사용량이 100% 미만이면(core.limitLiftedEarly) 한도 기록을 지우고 이어 간다.
 * 그동안은 저장된 풀리는 시각(until)까지 순찰이 매번 '아직 대기'로 넘겼다. 못 읽으면 그대로 대기(지금과 같음).
 */
async function clearLiftedLimit(run) {
  const st = run.state ?? {};
  const { until, since } = C.limitPair(st);   // 2.214.0(#919 검수): 다른 이유의 대기 since를 한도에 붙이지 않음
  if (!until || !C.limitLiftedEarly({ until, since }, WEEK_READING)) return false;
  const patch = { claudeLimitedUntil: null, claudeLimitedAt: null, requestedAt: now() };
  if (st.held?.until) patch.held = null;
  await save(run, patch, `▶️ Claude 한도가 일찍 풀렸습니다(${C.kst(WEEK_READING.checkedAt)} 확인 주간 ${WEEK_READING.pct}%, 원래 ${C.kst(until)}까지 대기) → 바로 이어갑니다.`);
  await forgetClaudeLimit(until, run.n);
  return true;
}

/** 2.214.0: 일찍 풀린 한도의 저장소 메모(orch:claude-limit)를 당긴다 — 멈춘 계획의 PM 진단(pmSeatWait)이 옛 시각까지 기다리지 않게.
 * 메모가 이 한도보다 늦으면(다른 계획이 더 늦게 걸린 한도) 그대로 둔다. 메모는 가장 늦은 시각 하나만 적으므로(memoNeedsUpdate), 당길 때
 * 열린 다른 계획에 아직 걸려 있는 한도(일찍 풀리지 않은 것)가 있으면 그중 가장 늦은 시각으로, 없으면 지금 시각으로 바꾼다(#919 검수 —
 * 다른 계획의 5시간 한도가 메모에 안 적혀 있다가 같이 지워지던 것). 지금 시각이 되면 지킴이가 '방금 풀림'으로 보고 순찰을 깨운다. */
async function forgetClaudeLimit(until, exclude = null) {
  try {
    const label = await gh().get(`/labels/${encodeURIComponent(C.CLAUDE_LIMIT_LABEL)}`, { allow404: true });
    const memo = C.limitMemoAt(label);
    if (!label || !memo || Date.parse(memo) <= Date.now() || Date.parse(memo) > Date.parse(until)) return;
    const states = [];
    for (const lbl of [C.LABELS.run, C.LABELS.blocked]) {
      for (const i of await gh().all(`/issues?labels=${encodeURIComponent(lbl)}&state=open`)) {
        if (i.number !== exclude && !i.pull_request) states.push(C.readState(i.body ?? "", i.number));
      }
    }
    const next = C.liveLimitAmong(states, WEEK_READING);
    const description = next ? C.claudeLimitDesc(next.until, next.since) : C.claudeLimitDesc(now());
    await gh().patch(`/labels/${encodeURIComponent(C.CLAUDE_LIMIT_LABEL)}`, { description });
  } catch (e) { log(`claude limit memo: ${e.message}`); }
}

async function releaseHold(run) {
  if (!run.state?.held) return;
  const was = run.state.held;
  await save(run, { held: null, requestedAt: now() }, `▶️ 대기 해제: ${was.reason} → 작업을 이어갑니다.`);
}

/**
 * 2.214.0: 검수 판정이 나왔으니 검수 대기(held.mode review)를 지운다 — 어느 길(Claude·직접 Codex·앱·이미 합쳐진 PR)로 판정이 왔든 이 한 곳.
 * 전에는 길마다 따로 지워, 앱 판정으로 끝난 계획에 '대기 중'이 남아 상황판이 결정 필요로 보였다(#919 검수). Claude 한도 기록(claudeLimitedUntil)은
 * 그대로 둔다 — 이어질 구현·수정이 그 한도를 보고 기다린다(workDecision).
 */
async function clearReviewHold(run) {
  if (run.state?.held?.mode === "review") await save(run, { held: null });
}

/** 2.214.0: 이미 기록된 Claude 한도(claudeLimitedUntil)를 기다린다는 기록·안내를 한 번 남긴다(구현·수정·검수·재검수 공통). 지킴이가 풀리는 시각에 깨우게 메모도. */
async function noteLimitHold(run, mode, line) {
  const st = run.state, until = st?.claudeLimitedUntil;
  if (!C.claudeLimited(st) || (st.held?.until === until && st.held.mode === mode)) return;
  // since는 이 한도가 걸린 시각과 짝지운다(limitPair) — 지금 시각을 붙이면 주간 한도의 '일찍 풀림'을 늦게 알아본다
  await save(run, { held: { mode, reason: "Claude 사용량 한도", since: st.claudeLimitedAt ?? now(), until } }, line);
  await rememberClaudeLimit(until, st.claudeLimitedAt);
}

/** Dispatch implement/fix work unless the ON/OFF switches hold it. Returns true if dispatched. */
/** 2.100.2: 구현을 누가 맡을지·지금 멈출지 — dispatchWork와 시작 안내 줄이 같은 판단을 쓴다(시작 줄이 '맡겼습니다'라 쓰고 바로 멈추던 것 고침). */
async function workDecision(run, mode) {
  await clearLiftedLimit(run);   // 2.175.0
  const sw = SW();
  const memo = await repoCodexMemo();
  const impl = implNow(run.state, memo);
  // Waiting for a Claude usage limit to lift: keep the hold until its reset time (the next patrol resumes it — R5),
  // unless Codex can take the work now.
  // 2.214.0: 대기 기록이 없어도 계획에 적힌 한도(claudeLimitedUntil)를 본다 — 검수 대기를 지운 뒤 한도 중인 Claude에게 수정을 바로 맡기던 것(#919 검수).
  const { until } = C.limitPair(run.state);
  const limitWait = !!(impl === "claude" && until && Date.parse(until) > Date.now());
  const pick = C.pickModel(run.plan, run.state.step, mode === "implement" ? 0 : run.state.retries ?? 0);
  const hold = (C.personHeld(run.issue) ? C.HELD_WHY : C.gateReason(sw)) ?? (impl === "codex" ? null : C.resolveModel(pick, sw).hold ?? null);
  return { impl, limitWait, hold };
}

/** 2.166.0: 같은 스텝의 아직 도는 낡은 작업 실행을 멈춘다(core.supersededWorkRuns). 못 읽거나 못 멈춰도 다시 맡기기는 그대로. */
async function cancelSupersededWork(run, at) {
  try {
    const runs = [];
    for (const status of RUN_ACTIVE) runs.push(...((await ro().get(`/actions/workflows/claude-work.yml/runs?status=${status}&per_page=50`))?.workflow_runs ?? []));
    const ids = C.supersededWorkRuns(runs, { issue: run.n, step: run.state?.step, requestedAt: at, selfId: env.GITHUB_RUN_ID ?? null });
    const done = [];
    for (const id of ids) { try { await ro().post(`/actions/runs/${id}/cancel`, {}); done.push(id); } catch (e) { log(`cancel work run ${id} failed: ${e.message}`); } }
    if (done.length) await comment(run.n, `🧹 Step ${run.state.step}을 다시 맡기기 전에, 아직 돌던 이전 작업 실행 ${done.length}개를 멈췄습니다(같은 구현이 겹쳐 돌지 않게).`);
  } catch (e) {
    log(`superseded work check failed: ${e.message}`);
  }
}

/** 이 스텝의 구현·수정 실행 제목("claude-work #12 fix step 3 …"). */
const workTitle = (n, step) => new RegExp(`#${n} (?:implement|fix) step ${step}( |$)`);
/** since(ISO)부터(시계 차이로 1분 앞까지) 만들어진 이 스텝의 구현 실행. */
async function workRunsSince(n, step, since) {
  const from = new Date(Date.parse(since) - 60_000).toISOString();
  return (await ro().all(`/actions/workflows/claude-work.yml/runs?created=${encodeURIComponent(`>=${from}`)}`))
    .filter((w) => workTitle(n, step).test(w.display_title ?? "") && Date.parse(w.created_at) >= Date.parse(from));
}
/** 2.263.0: 그사이 계획 글이 바뀌어 짧은 길로 만들면 안 되면(위험한 일·경로 모름·단계가 늘어남) 표시를 지운다. 만들기를 맡기는 자리는 모두 dispatchWork를 거치므로 여기 한 곳에서 본다. 하던 고치기는 하던 길로 마친다. */
async function leaveShort(run) {
  const why = !run.state?.short ? null : run.plan.steps.length > 1 ? "단계가 둘 이상으로 바뀜" : C.shortBlocked(run.plan) ?? (planHash(C.parsePlan(run.issue.body).plan) === run.state.shortHash ? null : "시작한 뒤 계획 글이 바뀜");
  if (!why) return;
  delete run.plan.short;
  await save(run, { short: null }, `▶️ Step ${run.state.step}: 이제 짧은 길로 만들 수 없는 계획이라(${why}) 보통 방법으로 만듭니다.`);
}
/** 2.263.0: 지금 고치기가 사용자의 답을 따르는 것인가("ask"·"danger", 아니면 null). 그 답을 받은 커밋을 고치는 동안만이라, 뒤에 다른 까닭으로 맡긴 고치기에는 묻어가지 않는다. */
const answering = (st) => (st?.askFix && st.askFix.head === st.fixFrom && !st.mergeMain && !st.ciFix && !st.recheck?.length ? st.askFix.kind : null);

async function dispatchWork(run, mode) {
  if (mode === "implement") await leaveShort(run);
  const { impl, limitWait, hold } = await workDecision(run, mode);
  if (limitWait) {
    await noteLimitHold(run, mode, `⏸️ 대기 (Step ${run.state?.step ?? "-"}): Claude 사용량 한도. ${C.kst(C.limitPair(run.state).until)}에 한도가 풀리면 바로 이어갑니다.`);
    return false;
  }
  if (hold) {
    await holdWork(run, mode, hold);
    return false;
  }
  await releaseHold(run);
  // 2.166.0: 맡긴 시각(dispatchedAt)을 먼저 저장하고 나서 앞 실행을 멈추고 맡긴다 — 멈춘 실행의 결과가 저장 전에 와서
  // 옛 시각으로 판정되면 run을 멈출 수 있다(#840 검수 지적). 저장이 실패하면 멈추지 않고 예전처럼 맡기기만.
  const at = now();
  // 2.184.0 검수 #875: 그새 취소·멈춤·끝난 run(CancelledRace·HaltedRace)이면 맡기지 않고 그대로 던진다 — 일반 저장 실패만 이어 감.
  const fenced = await save(run, { dispatchedAt: at }).then(() => true, (e) => {
    if (RACE_ERRORS.has(e?.name)) throw e;
    return (log(`dispatchedAt save failed: ${e.message}`), false);
  });
  if (fenced) await cancelSupersededWork(run, at);
  // GitHub이 5xx로 답해도 여기서 다시 보내지 않는다: 실제로는 시작됐는데 목록에 늦게 보이면 둘이 돌고, 레인이면 run 잠금을 오래 쥔다. 순찰 R7이 10분 뒤 실행이 정말 없을 때만 맡긴다(2.212.0)
  await ro().post("/actions/workflows/claude-work.yml/dispatches", {
    ref: "main",
    inputs: {
      issue: String(run.n), mode, step: String(run.state.step),
      ...(impl === "codex" ? { impl } : {}),
      // prepare의 `diagnose`가 될 수 있는 수정만 표시한다. Codex 한도·로그인 열쇠는 prepare가 더 본다(2.213.0).
      ...(impl !== "codex" && mode === "fix" && (run.state.retries ?? 0) >= 2 ? { diag: "true" } : {}),
      ...pinInputs(run),
    },
  });
  // 결과를 올릴 때 dispatchedAt보다 1분 넘게 먼저 만들어진 실행은 낡은 실행(core.staleWork).
  // 재개가 도는 실행을 그대로 기다릴 때(continueAt)는 맡기지 않으므로 바뀌지 않는다(#839 검수 지적: requestedAt은 그때도 바뀜).
  return true;
}


/**
 * The Claude verdict for `head` counts only when this run asked for it, and only if it was posted after that request
 * (2.15.0). Before, a resumed run (claudeReviewFor reset to null) re-read the old ERROR on the same commit and stopped
 * again without a new review — Quant #361·#368·#372·#384·#394·#401·#408·#410 sat blocked for days.
 */
function claudeVerdictFor(st, comments, head) {
  if (st.claudeReviewFor !== head) return { result: "none", source: "claude" };
  return C.claudeReviewVerdict(comments, head, { since: st.reviewRequestedAt ?? null, reviewer: "claude" });
}

/**
 * 2.17.0: the engine runs the Codex review itself (claude-review.yml with reviewer=codex) instead of asking the Codex
 * GitHub app with "@codex review" and waiting for it (15-minute nudge, app review failures and its separate usage
 * limit stopped runs). Counts only the direct verdict this run asked for, posted after that request.
 */
function codexDirectFor(st, comments, head) {
  if (st.codexReviewFor !== head) return { result: "none", source: "codex", direct: true };
  return C.claudeReviewVerdict(comments, head, { since: st.reviewRequestedAt ?? null, reviewer: "codex" });
}

/** 2.98.3: 다른 잡이 방금 같은 head 검수를 요청했는지 — 이 잡이 읽은 상태가 아니라 Issue를 다시 읽어 본다(레인이면 그 스텝 보기). */
/**
 * 2.100.10: 검수(claude-review.yml) 요청을 같은 head에 한 번만 보낸다 — 한 곳에서. run 잠금 안에서 상태를 다시 읽어 이미
 * 요청됐으면(asked) 보내지 않고, 아니면 요청 기록(patch)을 먼저 저장해 자리를 잡은 뒤 보낸다. 보내기가 실패하면 기록을 되돌린다.
 * 전에는 '다시 읽고 → 보내고 → 저장' 사이에 다른 이벤트 줄이 끼어 같은 커밋 검수가 두 번 돌았다(2.98.3 시험장 #294 PR #298,
 * 2.100.10 시험장 SC6 #519 PR #522 — 동시 실행 레인에서 PR 이벤트와 Issue 이벤트가 같은 초에 직접 Codex 검수를 두 번 보냄).
 */
/** 2.100.10 (시험장 SC12 #524): GitHub 오류 원문("PUT /pulls/527/merge -> 405: {json}")에서 사람이 읽을 메시지만 꺼냄. */
function apiErrorText(e) {
  const raw = String(e?.message ?? e).replace(/^.*?-> \d+: /, "");
  try { const j = JSON.parse(raw); if (j && typeof j.message === "string") return j.message; } catch { /* JSON 아님 */ }
  return raw;
}

async function dispatchReviewOnce(run, pr, { asked, patch, undo, line, inputs = {} }) {
  const head = pr.head.sha;
  const marks = (s) => ({ reviewRequestedAt: s?.reviewRequestedAt ?? null, claudeReviewFor: s?.claudeReviewFor ?? null, codexReviewFor: s?.codexReviewFor ?? null });
  let before = marks(run.state);
  const claimed = await withRunLock(run.n, async () => {
    const fresh = await loadShared(run.n).catch(() => null);
    const view = fresh && run.lane != null ? stepView(fresh, run.lane) : fresh;
    if (view?.state && asked(view.state, head)) return false;
    if (view?.state) before = marks(view.state);
    // 자리 잡기(상태 저장)와 알림 글은 따로: 글 올리기가 실패해도 요청은 나가야 한다(PR #651 검수 1 — 전에는 자리만 잡고 못 보내 멈춤).
    // 2.214.0(#919 검수): 요청 표시는 늘 하나 — 새로 부르면 다른 AI의 옛 표시를 지운다. 둘이 남으면 새 요청 시각보다 앞선 판정을 기다리다 120분 뒤 멈췄다.
    await save(run, { claudeReviewFor: null, codexReviewFor: null, ...patch, reviewRequestedAt: now() });
    return true;
  });
  if (!claimed) {
    log(`PR #${pr.number}: review for ${head.slice(0, 7)} was already requested by another job; not sending again`);
    return false;
  }
  try {
    await ro().post("/actions/workflows/claude-review.yml/dispatches", {
      ref: "main", inputs: { issue: String(run.n), pr: String(pr.number), sha: head, ...inputs, ...pinInputs(run) },
    });
  } catch (e) {
    // 요청 시각도 되돌린다(PR #651 검수 2 — 남겨 두면 그보다 먼저 온 ERROR 판정을 못 봐 재시도도 새 요청도 없이 멈춤).
    await save(run, { ...before, ...undo }).catch((e2) => log(`review claim undo failed: ${e2.message}`));
    throw e;
  }
  if (line) await comment(run.n, line).catch((e) => log(`review log comment for #${run.n} failed: ${e.message}`));
  return true;
}
const askedFor = (key) => (st, head) => C.alreadyAskedFor(st, key, head);

/** Dispatch the direct Codex review (claude-review.yml, reviewer=codex) for the PR head. Returns true when held by the gate instead. */
async function requestDirectCodex(run, pr, sw) {
  const gate = C.gateReason(sw);
  if (gate) {
    await holdWork(run, "review", gate);
    return true;
  }
  // 2.98.3·2.100.10: 같은 head를 두 이벤트가 함께 요청해도 한 번만 보낸다(dispatchReviewOnce).
  await releaseHold(run);
  await dispatchReviewOnce(run, pr, { asked: askedFor("codexReviewFor"), patch: { codexReviewFor: pr.head.sha, codexFallbackFor: null, codexFallbackWhy: null }, undo: { codexReviewFor: null },
    line: `🔍 Codex 검수를 요청했습니다 (PR #${pr.number}).`, inputs: { reviewer: "codex" } });
  return false;
}

/**
 * A failed claude-review run reaches the engine twice (its own "wake" dispatch and the workflow_run completion).
 * Once a newer review was requested, a failure from a run created before that request is stale and is ignored,
 * so it cannot block the retry that is already on its way (2.15.0). reviewRequestedAt is saved before dispatching,
 * so the new run is always created after it; 5 s covers clock skew between runners and GitHub.
 */
function staleFailure(st, runCreatedAt) {
  const run = Date.parse(runCreatedAt ?? "");
  const req = Date.parse(st?.reviewRequestedAt ?? "");
  return Number.isFinite(run) && Number.isFinite(req) && run < req - 5000;
}

async function reviewRunCreatedAt(id) {
  if (!/^\d+$/.test(String(id ?? ""))) return null;
  const r = await ro().get(`/actions/runs/${id}`, { allow404: true });
  return r?.created_at ?? null;
}

/**
 * 2.214.0 [시간]: 이 head에 부른 Claude 검수가 사용량 한도로 판정 없이 끝났으면(판정 댓글에 풀리는 시각) 누가 검수할지 정하기 전에 먼저 계획에 적는다 —
 * 다시 시도하거나 멈추지 않고, 요청 표시를 지워(claudeReviewFor null) 자리 정하기(reviewSeat)와 한도 대기(noteLimitHold)가 보통 길로 이어 가게 한다.
 * 시각이 이미 지났으면 표시만 지운다(바로 새 검수). 구현 한도와 같은 메모라 지킴이가 풀리는 시각에 순찰을 깨운다.
 * 계기: 12-23 퀀트 #714 — 5시간 한도에 걸린 검수가 0.3초 만에 끝났는데 '판정 없음'으로 한 번 더 시도한 뒤 멈춰 사람이 다시 붙여야 했다.
 */
async function noteClaudeReviewLimit(run, comments, head) {
  const cr = claudeVerdictFor(run.state ?? {}, comments, head);
  if (cr.result !== "error" || !Number.isFinite(Date.parse(cr.limitUntil ?? ""))) return;
  const until = C.validLimitUntil(cr.limitUntil);
  await save(run, { claudeReviewFor: null, ...(until ? { claudeLimitedUntil: until, claudeLimitedAt: now() } : {}) },
    `⚠️ Claude 검수가 사용량 한도에 걸려 판정을 내지 못했습니다${until ? ` (${C.kst(until)}에 풀림)` : ""}. 멈추지 않고 같은 커밋을 다시 검수합니다.`);
  if (until) await rememberClaudeLimit(until, now());
}

/** A Claude review that left no verdict (ERROR or a failed run) is requested once more for the same commit (2.15.0). */
async function retryClaudeReview(run, pr, kind) {
  const st = run.state;
  const head = pr.head.sha;
  const tried = st.claudeRetried ?? [];
  // 2.214.0(#919 검수 c853f8a): 지금 Claude가 한도면(다른 레인·계획이 걸림) 다시 부르거나 멈추지 않는다 — 요청 표시만 지우고, 한 번뿐인 재시도는 쓰지 않은 채
  // 자리 정하기로 돌려보낸다(한도 대기를 적거나 쓸 수 있는 Codex에게).
  if (C.claudeLimited(st)) {
    await save(run, { claudeReviewFor: null });
    if (kind === "recheck") await evaluateRecheck(run, pr); else await evaluatePR(pr.number);
    return true;
  }
  if (tried.includes(head)) return false;
  // Paused or weekly-locked: hold instead of dispatching, without using up the retry. Forgetting the request
  // (claudeReviewFor null) makes the normal path ask for a fresh review once work is allowed again (its own gate check).
  const gate = C.gateReason(SW());
  if (gate) {
    await save(run, { claudeReviewFor: null, held: { mode: kind === "recheck" ? "recheck" : "review", reason: gate, since: now() } },
      `⏸️ 대기 (Step ${st.step ?? "-"}): Claude ${kind === "recheck" ? "재검수" : "대체 검수"}가 판정을 남기지 못했지만 ${gate}. 다시 허용되면 새로 검수를 요청합니다.`);
    return true;
  }
  await dispatchReviewOnce(run, pr, { asked: (s, h) => (s.claudeRetried ?? []).includes(h),
    patch: { claudeReviewFor: head, claudeRetried: [...tried, head].slice(-10) }, undo: { claudeRetried: tried },
    line: `🔁 Claude ${kind === "recheck" ? "재검수" : "대체 검수"}가 판정을 남기지 못해 같은 커밋으로 한 번 더 요청했습니다 (PR #${pr.number}).` });
  return true;
}

/** extra: 멈춤 기록과 한 번에 저장할 값 — 따로 저장하면 그 사이 끊길 때 빠진다. */
async function block(run, reason, url, kind = "work", extra = {}) {
  const at = now();
  const blocks = nextBlocks(run.state, reasonKey(reason), at);
  const why = `⛔ **중단** (Step ${run.state?.step ?? "-"}): ${reason}${url ? `\n${url}` : ""}\n\n` +
    "원인을 해결한 뒤 `orch:go` 라벨을 다시 붙이면 재개합니다. 취소하려면 `orch:cancel` 라벨을 붙이세요.";
  await save(run, { status: "blocked", reason, blockKind: kind, blockedAt: at, unblockAt: null, pmWaitUntil: null, blocks, ...extra });
  // 2.212.0: 라벨이나 글 하나가 실패해도 나머지(이유 글·반복 알림·허브 알림)는 한다. 못 붙인 라벨은 순찰 G12가 맞춘다.
  const labelled = await setLabels(run.n, [C.LABELS.blocked], []).then(() => true, (e) => { log(`block label on #${run.n} failed: ${e.message}`); return false; });
  await tell(run.n, why);
  // 2.25.0: 같은 이유로 24시간 안에 두 번째 중단이면 orch:alert Issue(주인 알림) — 열려 있는 동안 자동 새 계획·대기 계획 시작을 멈춘다.
  // 2.263.0: 사용자에게 묻고 기다리는 것(ask)은 고장이 되풀이된 것이 아니라 세지 않는다.
  if (kind !== "ask") await noteBlock({ gh: gh(), repo: REPO, owner: OWNER, n: run.n, reason, blocks, nowMs: Date.parse(at), log }).catch((e) => log(`repeat guard failed: ${e.message}`));
  // Auto mode: a PM AI looks at it right away (pm-unblock.yml: Codex, or Claude Opus when Codex is OFF/limited — 2.14.0).
  // 관문이 닫혀 있거나 디스패치가 실패하면 unblockAt이 없어 순찰 R15가 관문이 열린 뒤 한 번 부른다(2.22.0).
  // 멈춤 라벨이 없으면 PM이 재개(orch:go)해도 '이미 재개됨'으로 건너뛰므로 부르지 않는다(unblockAt이 비어 G12가 라벨을 맞춘 뒤 R15가 부른다).
  // 2.214.0: 켜진 PM 자리(Codex·Claude)가 모두 사용량 한도면 지금 부르지 않는다 — 같은 한도로 결정을 못 쓰고 '사람 판단 필요'로 끝나기 때문(퀀트 #714).
  // unblockAt이 비어 있으니 한도가 풀린 뒤 순찰 R15가 한 번 부른다(Claude 한도는 지킴이가 풀리는 시각에 순찰을 깨움).
  const pmOpen = labelled && !C.HUMAN_BLOCK_KINDS.includes(kind) && !C.personHeld(run.issue) && unblockOpen(SW());   // 2.265.0: 사람이 멈춰 둔 계획은 진단하지 않는다(아직 안 불렀으니 라벨을 떼면 R15가 부름)
  const pmWait = pmOpen ? await pmDeferUntil(run) : null;
  if (pmWait) await save(run, { pmWaitUntil: pmWait }, `⏸️ PM 진단 대기: 진단할 AI가 모두 사용량 한도라 ${C.kst(pmWait)}에 한도가 풀리면 원인 진단(PM)을 부릅니다.`);
  else if (pmOpen) {
    try {
      await ro().post("/actions/workflows/pm-unblock.yml/dispatches", { ref: "main", inputs: { issue: String(run.n) } });
      await save(run, { unblockAt: now() });
    } catch (e) {
      log(`pm-unblock dispatch failed: ${e.message}`);
    }
  }
  // 2.196.0: 처음부터 사람 몫인 중단(최종 PR·지워진 통합 브랜치·시작이 세 번 끊김·계획 형식·합치기 전에 사용자에게 물음(ask, 2.263.0))은 PM 진단을 거치지 않으므로 여기서 바로 허브 건강검진을 불러 주인에게 알린다.
  // 전에는 PM이 '사람 판단 필요'로 결론 낸 중단만 바로 불렀고(2.193.0), 이 종류는 다음 정기 점검까지 최대 3시간을 기다렸다. 실패해도 정기 점검이 알림.
  if (C.HUMAN_BLOCK_KINDS.includes(kind)) await tellHub(env.BOT_PAT, log);
}

/** 2.100.9: 진행 중 계획 JSON이 깨졌으면 'plan'으로 멈추고(사람 판단) true. 멈추기 전 상태를 남겨 재개 때 그 자리로 돌아간다. */
async function haltBrokenPlan(run, keep = {}) {
  const why = C.brokenPlanReason(run?.state, run?.plan, run?.planError);
  if (!why) return false;
  const from = run.state.status;
  await block(run, why, run.issue.html_url, "plan", { planFrom: from, ...keep });   // 2.196.0: 한 번에 저장(허브 호출이 늦거나 잡이 끊겨도 돌아갈 자리가 남음)
  return true;
}

/** 2.100.9: 한 스텝(또는 레인)을 멈춘 자리에서 다시 움직인다 — 열린 구현 PR은 검수부터, 아니면 구현·수정을 다시 맡긴다. */
async function continueAt(view) {
  const st = view.state;
  if ((st.status === "implementing" || st.status === "reviewing") && st.pr) return evaluatePR(st.pr);
  if (st.status === "implementing" || st.status === "fixing") {
    // PR #649 검수(2): 순찰이 구현·수정 잡이 도는 동안 계획이 깨진 걸 보고 멈췄으면 그 잡은 아직 돌고 있다.
    // 그때 또 맡기면 같은 스텝·같은 브랜치에 구현 두 개가 겹치니(사용량 두 배, push 경합) 그 잡 결과를 기다린다.
    if ((await patrolFacts(view, ["workBusy"])).workBusy) {
      // 2.212.0: 새로 맡기지 않고 도는 실행을 기다린다 — 그 실행은 requestedAt보다 앞서 R7에는 '아예 없음'으로 보이므로 다시 맡기기를 이미 쓴 것으로 적는다(전에도 이 요청엔 R7이 안 걸렸음)
      await save(view, { requestedAt: now(), redispatchedAt: now() }, `⏳ Step ${st.step}: 멈추기 전에 맡긴 작업이 아직 돌고 있어 그 결과를 기다립니다.`);
      return;
    }
    // PR #649 검수(3): 멈추기 전(또는 멈춘 뒤) 작업이 이미 결과를 push했으면 다시 맡기지 않고 그 결과로 잇는다(순찰 R6과 같은 순서).
    // 전에는 같은 브랜치에 처음부터 다시 구현해 사용량이 두 배 들고, force 없는 push가 거절돼 'work'로 멈췄다.
    if (st.status === "implementing" && await recoverPushedWork(view)) return;
    // 최종 단계 main 충돌 해결(mergeMain)의 fixFrom은 앞 스텝 수정 때 값이 남은 것이라 비교하지 않고 충돌 해결을 다시 맡긴다(PR #649 검수).
    if (st.status === "fixing" && st.pr && st.fixFrom && !st.mergeMain) {
      const pr = await gh().get(`/pulls/${st.pr}`, { allow404: true });
      if (pr?.state === "open" && pr.head.sha !== st.fixFrom) {
        if (st.recheck?.length) {
          await save(view, { status: "rechecking", reviewRequestedAt: now(), ciFix: null }, `🔍 멈추기 전에 올라온 수정 커밋으로 최종 PR을 다시 검수합니다 (PR #${pr.number}).`);
          return evaluateRecheck(await loadRun(view.n), pr);
        }
        await save(view, { status: "reviewing", reviewRequestedAt: now(), nudged: [], codexReviewFor: null, codexFallbackFor: null, codexFallbackWhy: null, claudeReviewFor: null },
          `🔍 Step ${st.step}: 멈추기 전에 올라온 수정 커밋으로 재검증합니다 (PR #${pr.number}).`);
        return evaluatePR(pr.number);
      }
    }
    await save(view, { requestedAt: now(), redispatchedAt: null });
    return dispatchWork(view, st.status === "fixing" ? "fix" : "implement");
  }
}

/** 2.100.9: 'plan' 중단 재개. 멈추기 전 상태(planFrom)로 돌리고, 레인 run이면 레인마다 그 자리에서 이어 간다. */
async function resumePlanBlock(run) {
  const st = run.state, from = st.planFrom;
  const lanes = isLaneRun(st) && !RUN_STATUSES.includes(from);
  await save(run, { status: from, planFrom: null, reason: null, ...pinNow() },
    `▶️ 재개: 계획을 다시 읽었습니다. ${lanes ? "레인마다 멈춘 곳부터" : `멈춘 곳(${from})부터`} 이어 갑니다.`);
  await markRunning(run);
  const fresh = await loadRun(run.n);
  if (R.passedNext(fresh.state, fresh.plan)) return afterPassed(fresh);   // 2.259.1: 통과한 뒤 멈춘 것
  if (!lanes) {
    if (["implementing", "fixing", "reviewing"].includes(from)) return continueAt(fresh);
    return watchOne(run.n);
  }
  for (const k of Object.keys(fresh.state.lanes ?? {})) await continueAt(laneView(fresh, k));
  return withRunLock(run.n, async () => schedule(await loadShared(run.n)));
}

/** 2.259.1: 지금 스텝이 이미 통과한 계획(R.passedNext)을 이어 간다 — 최종 PR, 그새 사람이 스텝을 더했으면 그 스텝부터. */
async function afterPassed(run) {
  const next = R.passedNext(run.state, run.plan);
  if (!next) return;   // 그새 취소되거나 다른 실행이 이어 감
  if (next === "final") return openFinal(run);
  await save(run, { step: next, attempt: 1, retries: 0, group: null, gather: null, impl: null, requestedAt: now(), redispatchedAt: null, conflictRedo: 0, ...pinNow() }, `▶️ 계획에 단계가 더해져 Step ${next} 구현을 시작합니다.`);
  return dispatchWork(run, "implement");
}

/** PM 진단(pm-unblock)을 지금 부를 수 있나: 자동 모드, Codex나 Opus가 켜짐, 일시정지·주간 잠금이 아님. */
const unblockOpen = (sw) => !!(sw.auto && (sw.codex || sw.opus) && !C.gateReason(sw));
/** 2.214.0: PM 진단을 부를 AI가 모두 한도면 풀리는 시각(C.pmLimitWait). 저장소 메모 라벨 둘(Codex·Claude)과 run 상태를 본다. */
async function pmSeatWait(st) {
  const sw = SW();
  const label = sw.opus ? await gh().get(`/labels/${encodeURIComponent(C.CLAUDE_LIMIT_LABEL)}`, { allow404: true }).catch(() => null) : null;
  // 주간 한도가 일찍 풀렸으면(2.175.0) 그 시각은 세지 않는다 — 이 계획이 건 시각은 이 계획의 한도에만 짝짓는다(core.pmClaudeWait, #919 검수).
  const pair = C.limitPair(st);
  const claudeUntil = C.pmClaudeWait({ memo: C.limitMemoAt(label), memoSince: C.limitMemoSince(label), mine: C.validLimitUntil(pair.until), since: pair.since, reading: WEEK_READING });
  // '지금 Codex를 쓸 수 있나'(한도·로그인 없음 메모·열쇠)는 core.codexUsable 한 곳 — 못 쓰면 Codex 자리를 빼고 Claude만 본다.
  const memo = sw.codex ? await repoCodexMemo() : { until: null, why: null, label: null };
  const cu = C.codexUsable({ sw, hasKey: hasCodexKey(), memoUntil: memo.until, memoWhy: memo.why });
  return C.pmLimitWait({ sw, codexUntil: cu.until, claudeUntil, codexDown: ["login", "no_key"].includes(cu.why) });
}
/** 2.214.0: 이 멈춘 계획의 PM 진단을 언제까지 미루나(없으면 null = 지금 부름). 자동 재개 횟수를 다 썼으면 진단은 사람 알림만 남기므로 미루지 않는다. */
async function pmDeferUntil(run) {
  const wait = await pmSeatWait(run.state).catch(() => null);
  return wait && (run.state?.pmWaitUntil || await pmResumesLeft(run.n)) ? wait : null;
}
/** 2.105.0: PM 자동 재개 횟수가 남았는지(pm-unblock MAX_AUTO_RESUMES). 읽기 실패는 '모름' → 앞당기지 않음(false). */
async function pmResumesLeft(n) {
  try { return countAutoResumes(C.trustedOnly(await gh().all(`/issues/${n}/comments`), OWNER)) < MAX_AUTO_RESUMES; }
  catch (e) { log(`pm resume count read failed: ${e.message}`); return false; }
}

// ---------------------------------------------------------------- start / resume / cancel

/**
 * 2.188.0: 재개가 실패했을 때 멈춤 라벨 되돌리기 — 지금 GitHub의 상태가 아직 멈춤(저장 전에 실패)이고 Issue가 열려 있는데 멈춤 라벨이
 * 없을 때만 더한다(orch:run은 그대로 — 검수 #880: 전에는 orch:run을 떼어 순찰·상황판에서 사라졌다). 경합(그새 취소·다른 멈춤·끝남)이면
 * 그 이벤트가 라벨을 맡으므로 건드리지 않는다. 다시 읽기도 실패하면 기록만 남긴다.
 */
async function restoreBlockedLabel(n, err) {
  if (RACE_ERRORS.has(err?.name)) return;
  try {
    const live = await loadRun(n);
    if (live?.issue.state === "open" && live.state?.status === "blocked" && !C.hasLabel(live.issue, C.LABELS.blocked)) {
      await setLabels(n, [C.LABELS.blocked], []);
      log(`resume #${n} failed before saving -> restored ${C.LABELS.blocked}`);
    }
  } catch (e2) {
    log(`restore ${C.LABELS.blocked} on #${n} failed: ${e2.message}`);
  }
}

/**
 * 시작·재개(orch:go). 2.188.0 검수 #880: 멈춘 run 재개가 어느 경로든 상태 저장 전에 실패하면 멈춤 라벨을 되돌린다 — 자동 모드는 시작 잠금
 * 구간에서 멈춤 라벨을 먼저 떼므로 전에는 상태는 멈춤인데 라벨이 없어 다시 orch:go를 붙여도 'already resumed'로 건너뛰었다.
 */
async function start(run, sender) {
  try {
    const out = await startRun(run, sender);
    if (sender === OWNER) await setLabels(run.n, [], [C.LABELS.starting]).catch((e) => log(`#${run.n}: ${C.LABELS.starting} left behind (${e.message}) — patrol G13 clears it`));
    return out;
  } catch (e) {
    if (e?.name === "CancelledRace") {   // 2.238.0: 준비하는 사이 취소됨 — 상태는 취소가 적었고, 이 시작이 취소 뒤에 붙인 라벨만 뗀다
      log(e.message);
      return setLabels(run.n, [], [C.LABELS.run, C.LABELS.wait, C.LABELS.starting]);
    }
    if (run?.state?.status === "blocked") await restoreBlockedLabel(run.n, e);
    throw e;
  }
}

async function startRun(run, sender) {
  if (run.issue.user.login !== OWNER || sender !== OWNER) {
    log(`ignored: issue author ${run.issue.user.login}, sender ${sender}, owner ${OWNER}`);
    return;
  }
  // 2.265.0: 사람이 멈춰 둔 계획은 누가 붙인 orch:go로도 시작하지 않는다 — 엔진의 AI도 소유자 계정으로 붙이므로, 사람이 다시 시킨 것은 orch:human을 뗀 것으로만 안다.
  if (C.personHeld(run.issue)) {
    await setLabels(run.n, [], [C.LABELS.go]);
    return tell(run.n, `✋ ${C.HELD_WHY}이라 시작하지 않았어요. ${C.HELD_HOW}.`);
  }
  await ensureLabels();
  // 2.226.0: orch:go를 떼고 상태를 저장하기 전에 끊기면 계획이 라벨도 상태도 없이 남아 아무도 잇지 않았다 → '시작 중' 표시를 먼저 붙인다(순찰 G13이 이어 줌).
  if (C.hasLabel(run.issue, C.LABELS.starting)) await setLabels(run.n, [], [C.LABELS.starting]);   // 앞 시작이 남긴 것 — 붙은 시각을 새로
  // 덜 뗀 취소도 뗀다(남으면 다시 붙여도 이벤트가 안 와 취소할 수 없다). orch:go는 맨 끝에: 그 전에 끊기면 남은 시작 라벨을 보고 다시 한다
  await setLabels(run.n, [C.LABELS.starting], [C.LABELS.wait, ...(run.state?.status === "cancelled" ? [C.LABELS.cancel] : []), C.LABELS.go]);
  // 2.97.0: 닫힌 계획은 시작하지 않는다. 2026-12-06 ai-teaching #190은 최종 PR로 끝나 닫힌 직후 orch:go가 다시 붙어 한 번 더 돌았고,
  // 할 일이 이미 main에 있어 '변경 사항 없이 끝남'으로 멈춘 표시가 본문에 남았다. 다시 돌리려면 Issue를 먼저 다시 연다.
  if (run.issue.state !== "open") {
    await tell(run.n, "ℹ️ 닫힌 계획이라 시작하지 않았어요. 다시 돌리려면 Issue를 다시 연 뒤 `orch:go`를 붙여 주세요.");
    return;
  }
  if (!run.plan) {
    await tell(run.n, `❌ 계획을 읽을 수 없어 시작하지 않았습니다: ${run.planError}`);
    return;
  }
  // 2.15.1: 취소·완료된 상태는 새 시작과 같다(다시 orch:go를 붙인 계획). 선행 계획 확인·대기열도 처음처럼 거친다.
  let st = begunState(run.state);
  if (!liveState(run.state)) run.issue = await asPicked(gh(), run.issue);   // 2.246.0: hold인 프로젝트에서 사람이 고른 자동 계획은 시킨 일
  // 먼저 끝나야 하는 계획(plan.after)이 아직 열려 있으면 기다린다. 그 계획이 끝나면(finishRun·cancel) 자동으로 시작한다.
  if (!st && run.plan.after?.length) {
    if (run.plan.after.includes(run.n)) {
      await tell(run.n, `❌ after에 자기 자신(#${run.n})이 들어 있어 시작하지 않았습니다. 계획에서 빼고 orch:go를 다시 붙여 주세요.`);
      return;
    }
    if (await dropPrewritten(run)) return;   // 2.221.0
    const open = await pendingDeps(run.plan.after);
    if (open.length) {
      await waitTurn(run, `⏸ 먼저 끝나야 하는 계획 ${open.map((x) => `#${x}`).join(", ")}이 아직 진행 중이라 기다립니다. 끝나면 자동으로 시작합니다.`);
      return;
    }
  }
  // 2.25.0: 같은 이유 반복 알림(orch:alert)이 열려 있으면 자동 모드가 쓴 계획은 새로 시작하지 않고 기다린다(알림 전에 쓰여
  // plan-review가 나중에 orch:go를 붙인 계획 포함). 알림이 닫히면 startWaiting(순찰 G1)이 시작한다.
  // 사람이 orch:go로 재개한 멈춘 계획은 첫 단계 전에 멈췄어도(begunState가 새 시작으로 봄) 막지 않는다 — 알림 본문의 약속.
  if (!liveState(run.state) && String(run.issue.body ?? "").includes(AUTO_PLAN_MARK)) {
    const alert = openAlert(await gh().get(`/issues?labels=${encodeURIComponent(ALERT_LABEL)}&state=open&per_page=10`).catch(() => []));
    if (alert) {
      await waitTurn(run, `⏸ 같은 이유로 반복해서 멈춘 알림 #${alert.number}이 열려 있어 자동 계획은 기다립니다. 원인을 고치고 알림을 닫으면 자동으로 시작합니다.`);
      return;
    }
  }
  if (st && ["implementing", "reviewing", "fixing", "finalizing", "rechecking"].includes(st.status)) {   // 2.265.0: rechecking도 — 빠져 있어 처음부터 다시 만들었다
    await tell(run.n, `ℹ️ 이미 진행 중입니다 (${st.status}, Step ${st.step}).`);
    return watchOne(run.n);   // 2.265.0: 사람이 멈춰 뒀다가 다시 시킨 계획이면 다음 순찰을 기다리지 않고 여기서 이어 간다
  }
  if (st?.status === "awaiting_merge") {
    await tell(run.n, `ℹ️ 모든 스텝이 끝나 최종 PR #${st.finalPr} 반영(Merge)을 기다리고 있습니다.`);
    return watchOne(run.n);   // 2.265.0: 자동 모드면 바로 반영 쪽으로(R9)
  }

  // 2.23.5: 자동 모드에서는 멈춘 run 재개도 저장소에 하나씩 — 다른 run이 진행 중이면 orch:wait로 기다렸다가 그 run이 끝나면
  // 재개한다(2026-12-11 Quant 멈춘 계획 9개를 한꺼번에 재개하면 모두 동시에 돌 뻔함). 사람 판단 대기(isParked) run은 막지 않는다.
  // 시작 잠금 안에서 확인하고 진행 중 라벨로 바꿔, 같은 순간 온 다른 재개·시작이 이 run을 진행 중으로 본다.
  if (SW().auto && st?.status === "blocked") {
    const lock = createLock(gh(), "start", { owner: `${process.env.GITHUB_RUN_ID ?? "local"}:${run.n}`, staleMin: 5 });
    if (!(await lock.acquire({ waitMs: 60_000 }))) return deferStart(run, null, "재개");
    try {
      // 잠금 전에 읽은 run은 낡았을 수 있다: 같은 대기 run을 다른 run의 끝남·순찰·orch:go가 동시에 재개하려 할 수 있다
      // (서로 다른 concurrency 그룹). 잠금 안에서 다시 읽어, 그 사이 다른 실행이 이미 재개했으면(중단 라벨이 빠짐·상태가 바뀜) 그만둔다.
      const fresh = await loadRun(run.n);
      if (!fresh || fresh.issue.state !== "open" || fresh.state?.status !== "blocked" || !C.hasLabel(fresh.issue, C.LABELS.blocked) ||
          (fresh.state?.updatedAt ?? null) !== (run.state?.updatedAt ?? null)) {
        log(`resume #${run.n}: skipped — already resumed or closed by another run`);
        return;
      }
      run = fresh;
      st = liveState(fresh.state);
      const { block: busy, alongside } = isMockup(run.plan) ? { block: [], alongside: [] } : await blockingRuns(run.plan, run.n);   // 2.163.0: 화면 시안은 차례를 기다리지 않음. 2.191.0: 경로가 안 겹치면 같이 재개
      if (busy.length) return await deferStart(run, busy, "재개");
      if (alongside.length) await tell(run.n, alongsideText(alongside, "재개"));
      await markRunning(run, [C.LABELS.blocked, C.LABELS.wait]);
    } finally {
      await lock.release();
    }
  }

  // Resume from blocked
  if (st?.status === "blocked" && st.blockKind === "final") {
    // A low-risk run that only stopped on a main conflict goes back to the automatic path once the conflict is gone.
    // 자동 모드(ORCH_AUTO)면 위험도와 상관없이 자동 반영 경로로(소유자가 최종 승인을 맡김, 2026-11-24·12-03 결정).
    // 2.81.1: 자동 모드면 이유(충돌·CI 실패 등)와 상관없이 바로 자동 경로로. 전에는 충돌이 아니면 '사용자 반영 대기'로 갔다가
    // 순찰(R9 autoFinal)이 다시 자동으로 돌려 5~89분을 헛기다렸다(12-04~12-11 ai-teaching·Quant 7번, Quant #363 두 번).
    const conflict = /충돌/.test(st.reason ?? "");
    const auto = SW().auto || (conflict && st.risk === "low" && run.plan.auto_merge !== false);
    if (unreviewed(run).length) {   // 2.259.0: 임시 통과가 남았으면 사람 반영을 기다리는 계획도 재검수부터
      const pr = await gh().get(`/pulls/${st.finalPr}`, { allow404: true });
      if (pr?.state === "open") { await save(run, { reason: null, autoMerge: auto, ...pinNow() }); await markRunning(run); return recheckLeft(await loadRun(run.n), pr); }
    }
    await save(run, { status: auto ? "finalizing" : "awaiting_merge", reason: null, ...pinNow() },
      auto ? (conflict ? `▶️ 충돌이 풀려 자동 반영 경로로 돌아갑니다. 최종 PR #${st.finalPr}의 CI가 통과하면 반영합니다.`
        : `▶️ 자동 모드라 자동 반영 경로로 돌아갑니다. 최종 PR #${st.finalPr}의 CI가 통과하면 반영합니다.`)
        : `▶️ 자동 반영을 멈추고 사용자 반영 대기로 바꿨습니다. 최종 PR #${st.finalPr}을 확인해 주세요.`);
    await markRunning(run);
    if (auto) await watchOne(run.n);
    return;
  }
  // 2.100.9: 계획 형식이 깨져 멈춘 run은 처음부터 다시 하지 않고 멈춘 자리(구현·수정·검수·최종)로 돌아간다.
  // 동시 실행 run도 레인별 자리·PR을 그대로 둔다(일반 레인 재개는 열린 PR을 닫고 새로 구현하므로 그보다 먼저 본다).
  if (st?.status === "blocked" && st.blockKind === "plan" && st.planFrom) return resumePlanBlock(run);
  if (st?.status === "blocked" && isLaneRun(st)) return resumeLanes(run);
  // 2.259.1: 모든 스텝을 합친 뒤 최종 PR을 못 열어 멈춘 계획 — 마지막 스텝을 다시 만들지 않고 이어 간다(실패하면 L2가 다시 한다)
  if (st?.status === "blocked" && R.passedNext({ ...st, status: "implementing" }, run.plan)) {
    await save(run, { status: "implementing", reason: null, requestedAt: now(), ...pinNow() }, "▶️ 재개: 통과한 단계는 다시 만들지 않고 그다음부터 이어 갑니다.");
    await markRunning(run, [C.LABELS.blocked, C.LABELS.wait]);
    return afterPassed(run);   // 다시 읽지 않는다: 그새 취소됐으면 다음 저장이 알아채고 그만둔다(새로 읽은 '취소됨' 위에는 덮어쓴다)
  }
  if (st?.status === "blocked") {
    const pr = st.pr ? await gh().get(`/pulls/${st.pr}`, { allow404: true }) : null;
    if (st.blockKind === "review" && pr?.state === "open" && st.finalPr === pr.number) {
      // 2.15.0: 최종 PR 재검수(Claude 전용)가 멈춘 경우는 rechecking으로 되돌리고(reviewing으로 돌리면 evaluateFinal이
      // 재검수로 넘기지 않아 다시 멈춘다), 요청은 비운 채 evaluateRecheck에 맡긴다. 그래야 일시정지·Opus OFF·
      // Claude 한도 관문을 거쳐, 허용될 때만 새 재검수를 요청한다.
      await save(run, { status: "rechecking", reason: null, claudeReviewFor: null, claudeRetried: [], ...pinNow() },
        `▶️ 재개: 최종 PR #${pr.number}의 Claude 재검수를 다시 진행합니다.`);
      await markRunning(run);
      return evaluateRecheck(await loadRun(run.n), pr);
    } else if (st.blockKind === "ask" && pr?.state === "open") {   // 2.263.0: 사용자가 답했으면 그대로 고치고, 답 없이 이어 가면 지금대로 통과
      const said = await userAnswer(run);
      await save(run, { status: "reviewing", reason: null, askSaid: said ? addSaid(st.askSaid, st.reason, said) : (st.askSaid ?? null), ...(st.askDanger && !said ? { dangerOk: st.askHead ?? null } : {}), ...pinNow() }, said ? "▶️ 재개: 답해 주신 대로 고칩니다." : "▶️ 재개: 지금 만든 그대로 이어 갑니다.");
      await markRunning(run);
      if (said) return onFail(await loadRun(run.n), pr, "사용자가 답했습니다", { free: st.askDanger ? "danger" : "ask", note: `사용자의 답(이대로 맞춘다. 지금 코드가 이미 이 답대로면 아무것도 바꾸지 말고 SUMMARY에 그렇게 적는다):\n${said}` });
      return evaluatePR(pr.number);
    } else if (st.blockKind === "review" && pr?.state === "open") {
      await save(run, { status: "reviewing", reason: null, reviewRequestedAt: now(), nudged: [], claudeReviewFor: null, codexReviewFor: null, codexFallbackFor: null, codexFallbackWhy: null, claudeRetried: [], ...pinNow() },
        `▶️ 재개: PR #${pr.number} 재검증을 요청했습니다.`);
      await markRunning(run);
      await evaluatePR(pr.number);
      return;
    } else if (pr?.merged_at && st.pr === pr.number && !(st.passed ?? {})[st.step]) {
      // 2.185.0 [구조] 스텝 PR을 합친 직후 다른 줄이 run을 멈추면(2.184.0 HaltedRace로 늦은 통과 저장을 버림) 통과 기록 없이 멈춘다.
      // 전에는 재개가 이 스텝을 처음부터 다시 구현했다(이미 합친 코드를 또 만듦, 2.184.0 검수 참고). 레인 재개(resumeLanes)처럼
      // 합쳐진 PR은 통과로 기록하고 다음 스텝(또는 최종)으로 간다 — onPass가 이미 합쳐진 PR을 그대로 받는다.
      // 2.186.0 검수 #878: 'reviewing' 중간 저장을 하지 않는다 — 그 뒤 실패하면 순찰(R14 recoverClosedStepPR)이 같은 PR을
      // 'Codex 지적 없음 + CI 통과'로 정상 통과 기록해 임시 표시가 사라졌다. onPass가 통과·임시·다음 상태를 한 번에 저장한다.
      // 멈춤 이유·고정 값은 메모리에만 고쳐 두고 onPass 저장에 함께 싣는다(2.184.0 localDelta). onPass가 저장 전에 실패하면 상태는
      // 멈춤 그대로이고 멈춤 라벨을 되돌린다(start → restoreBlockedLabel). 라벨은 저장 뒤에.
      run.state = { ...run.state, status: "reviewing", reason: null, ...pinNow() };
      await onPass(run, pr, "merged");   // 저장 전에 실패하면 start가 멈춤 라벨을 되돌린다(2.188.0 restoreBlockedLabel)
      if (pr.base?.ref === "main") {   // 2.258.0: main에 이미 들어간 PR이라 완료까지 끝났거나, 판정을 아직 못 읽어 순찰이 이어 간다
        const live = (await loadRun(run.n))?.state?.status;
        if (live === "done") return setLabels(run.n, [], [C.LABELS.blocked]);
        if (live === "blocked") await save(run, { status: "reviewing" }, `▶️ 재개: PR #${pr.number}이 이미 main에 합쳐져 있습니다. 마무리에 필요한 기록(검수·CI 결과, 바뀐 파일)을 아직 읽지 못해, 읽히는 대로 순찰이 마무리합니다.`);
      }
      await markRunning(run);
      return;
    } else {
      if (pr?.state === "open") {
        await gh().post(`/issues/${pr.number}/comments`, { body: `${C.LOG_MARK}\n재개로 이 스텝을 처음부터 다시 구현하므로 PR을 닫습니다.` });
        await gh().patch(`/pulls/${pr.number}`, { state: "closed" });
      }
      // 2.263.0: 묻고 멈춘 사이 PR이 닫혔으면 답은 새로 만드는 지시에 싣는다.
      const said = st.blockKind === "ask" ? await userAnswer(run) : "";
      await save(run, { status: "implementing", attempt: (st.attempt ?? 1) + 1, retries: 0, pr: null, reason: null, requestedAt: now(), redispatchedAt: null, ...(said ? { askSaid: addSaid(st.askSaid, st.reason, said) } : st.blockKind === "ask" ? { askedFor: null } : {}), ...pinNow() },
        `▶️ 재개: Step ${st.step}을 새로 구현합니다 (시도 ${(st.attempt ?? 1) + 1}).`);
      await markRunning(run);   // 2.238.0: 맡기기 전에(freshStart와 같은 순서) — 맡기는 사이 취소돼도 그 뒤에 orch:run을 붙이지 않게
      await dispatchWork(run, "implement");
    }
    return;
  }

  // 2.15.0: 자동 모드에서 선행(after) 지정이 없는 새 계획은 저장소에 하나씩 — 진행 중인 run이 있으면 기다린다.
  // 두 시작이 동시에 '없음'을 읽지 않게 저장소 단위 시작 잠금 안에서 다시 조회하고 상태를 저장한다.
  // 2.221.0: 엔진이 미리 쓴 계획의 after는 순서만 지키는 것이라, 앞 계획이 끝난 뒤에는 다른 자동 계획처럼 겹침을 본다.
  if (SW().auto && (!run.plan.after?.length || prewritten(run.issue, run.plan))) {
    const lock = createLock(gh(), "start", { owner: `${process.env.GITHUB_RUN_ID ?? "local"}:${run.n}`, staleMin: 5 });
    if (!(await lock.acquire({ waitMs: 60_000 }))) return deferStart(run, null);
    try {
      // 잠금을 얻기 전에 읽은 run은 낡았을 수 있다(동시에 돈 watchdog 둘이 같은 대기 계획을 읽는 경우).
      // 잠금 안에서 다시 읽어, 그 사이 다른 실행이 이미 시작했거나(상태가 바뀜) 계획이 닫혔으면 시작하지 않는다.
      const fresh = await loadRun(run.n);
      if (!fresh || fresh.issue.state !== "open" || (fresh.state?.updatedAt ?? null) !== (run.state?.updatedAt ?? null)) {
        log(`start #${run.n}: skipped — already started or closed by another run`);
        return;
      }
      const { block: busy, alongside } = isMockup(fresh.plan) ? { block: [], alongside: [] } : await blockingRuns(fresh.plan, run.n);   // 2.163.0: 화면 시안은 차례를 기다리지 않음(화면 파일만 바꾸는 한 단계)
      if (busy.length) return await deferStart(fresh, busy);
      if (alongside.length) await tell(run.n, alongsideText(alongside, "시작"));   // 2.191.0
      return await freshStart(fresh);
    } finally {
      await lock.release();
    }
  }
  return freshStart(run);
}

/** 진행 중이거나 막 중단된(사람 판단 대기 전) 다른 run. 사람 판단 대기(isParked) run은 막지 않는다. */
async function activeRuns(exclude) {
  const out = [];
  for (const label of [C.LABELS.run, C.LABELS.blocked]) {
    const list = await gh().all(`/issues?labels=${encodeURIComponent(label)}&state=open`);
    for (const i of list) if (i.number !== exclude && C.blocksOtherRuns(i) && !out.includes(i.number)) out.push(i.number);   // 2.95.5: 판정은 core 한 곳
  }
  return out;
}

/**
 * 2.191.0 [시간]: 이 계획의 시작을 막는 run. 진행 중인 run(activeRuns + 이번 순찰에서 막 시작한 started)이 있어도, 동시 실행 상한(C.parallelCap,
 * ORCH_PARALLEL — 끄면 1) 안이고 모두와 바꾸는 경로가 겹치지 않으면(C.plansDisjoint) 막지 않는다. 계획을 못 읽으면 막는다(예전처럼 기다림).
 * @returns {{block: number[], alongside: number[]}} alongside: 막지 않고 같이 도는 run
 */
async function blockingRuns(plan, exclude, started = []) {
  const busy = [...new Set([...(await activeRuns(exclude)), ...started.filter((x) => x !== exclude)])];
  if (!busy.length) return { block: [], alongside: [] };
  const others = [];
  for (const b of busy) others.push({ n: b, run: await loadRun(b).catch(() => null) });
  // 2.198.0 [시간]: 화면 사진 확인(orch:screen-ok)만 기다리는 run은 AI를 쓰지 않으니 동시 실행 상한에서 뺀다(경로 겹침은 그대로 본다).
  // 퀀트 계획 10개가 마지막에 사진 확인을 중간 19분·길게는 223분 기다리는 동안 상한 2자리 중 하나를 잡고 있어 다음 계획이 줄 섰다.
  // 상한 1(ORCH_PARALLEL=1·off — 동시 실행을 끈 저장소)이면 예전처럼 사진 대기 run도 센다(검수: 끄는 스위치는 그대로 하나씩).
  const cap = C.parallelCap(env);
  const counted = others.filter((o) => cap === 1 || !C.waitingScreenOnly(o.run?.state)).map((o) => o.n);
  // 2.198.0 [버그]: 막는 계획만 적는다(전에는 진행 중인 계획 모두) — 경로가 겹치는 계획(못 읽으면 겹친다고 봄)이 먼저, 없으면 상한을 채운 계획.
  const overlap = others.filter((o) => !o.run?.plan || !C.plansDisjoint(plan, o.run.plan)).map((o) => o.n);
  if (overlap.length) return { block: overlap, alongside: [], why: "overlap" };
  if (counted.length + 1 > cap) return { block: counted, alongside: [], why: "cap" };
  return { block: [], alongside: busy };
}

const alongsideText = (alongside, verb) =>
  `▶️ 진행 중인 계획 ${alongside.map((x) => `#${x}`).join(", ")}과 바꾸는 경로가 겹치지 않아 기다리지 않고 함께 ${verb}합니다 (엔진 2.191.0, 경로는 계획의 스텝 paths).`;

async function deferStart(run, busy, verb = "시작") {
  await waitTurn(run, busy?.length
    ? `⏸ 자동 모드: 진행 중인 계획 ${busy.map((x) => `#${x}`).join(", ")}이 끝나면 ${verb}합니다 (한 저장소에서 바꾸는 경로가 겹치거나 경로를 모르는 계획은 하나씩, 동시 상한 ${C.parallelCap(env)}).`
    : `⏸ 다른 계획이 막 시작되는 중이라 잠시 기다립니다. 순찰 때 다시 ${verb}을 시도합니다.`);
}


/**
 * 2.238.0: 시작을 준비하는 사이(다른 실행이 처리한) 취소로 상태가 cancelled가 됐으면 그 시작을 버린다. 시작이 상태나 orch:wait를 남기기 직전에 부른다 —
 * freshStart의 저장·멈춤, 차례를 기다리는 길(waitTurn) 모두. 처음부터 cancelled였던 계획(다시 orch:go)은 updatedAt이 같아 그대로 시작한다.
 */
async function notCancelled(run) {
  const seen = (await loadRun(run.n))?.state;
  if (seen?.status === "cancelled" && seen.updatedAt !== run.state?.updatedAt) throw new CancelledRace(run.n);
}
/** 2.238.0: 상태를 저장한 뒤 orch:run을 붙이는 한 곳 — 그 사이 취소가 라벨을 다 뗐으면 다시 붙은 orch:run을 start()가 떼게 한다(남으면 다른 계획을 막음). */
async function markRunning(run, remove = [C.LABELS.blocked]) {
  await setLabels(run.n, [C.LABELS.run], remove);
  await notCancelled(run);
}
/** 2.238.0: 순찰이 목록·댓글을 읽는 사이 그만둔 계획인가(취소·닫힘, 취소 라벨만 붙은 때도) — 계획을 다시 부르거나 시작시키기 직전에 본다. */
const calledOff = async (n) => C.isCalledOff(await gh().get(`/issues/${n}`));
/** 시작하지 않고 차례를 기다리게 한다(orch:wait를 붙이는 한 곳). */
async function waitTurn(run, text) {
  await notCancelled(run);
  await setLabels(run.n, [C.LABELS.wait], []);
  await notCancelled(run);   // 붙이는 사이 취소됐으면 start()가 orch:wait를 뗀다(markRunning과 같음)
  await tell(run.n, text);
}

async function freshStart(run) {
  // 2.143.0: 시안 계획이 규칙(한 단계·화면 파일만)을 어기면 시작하지 않는다 — 계획 감사를 거치지 않고 orch:go를 붙여도.
  if (isMockup(run.plan)) {
    const probs = mockupProblems(run.plan, (await readMainImpactMap()) ?? {});
    if (probs.length) await notCancelled(run);
    if (probs.length) return block(run, `화면 시안 계획 규칙에 맞지 않아 시작하지 않습니다: ${probs.map((p) => p.body.replace(/^\[자동 검사\]\s*/, "")).join(" / ")}`, null, "plan", { step: null });
  }
  // 2.249.0 [시간]: 한 줄로 이어지는 작은 스텝은 한 번에 만든다. 본문의 계획도 같은 저장에서 바뀐다(save).
  const wasSteps = run.plan.steps.length;
  // 2.263.0 짧은 길. 감사(plan-review)와 같은 판단. 위험한 일이 아니라는 답은 감사 때 이 본문으로 받은 것만 쓴다(2.269.0).
  const short = shortOn(env) && goesShort(run.issue, env, judgedShort(await gh().all(`/issues/${run.n}/comments?per_page=100`), run.wholePlan ?? run.plan, run.state));
  const joined = short || (joinOn(env) ? joinBody(run.issue.body) : null);
  if (joined) {
    run.plan = short ? { ...joined.plan, short: true } : joined.plan;
    run.issue = { ...run.issue, body: joined.body };
    run.joined = joined.groups;
  }
  const joinNote = !joined ? "" : `\n\n${short ? shortText(wasSteps) : joinedText(joined.groups)}`;
  const main = await gh().get("/git/ref/heads/main");
  try {
    await gh().post("/git/refs", { ref: `refs/heads/${C.runBranch(run.n)}`, sha: main.object.sha }, { retry: true });
  } catch (e) {
    if (e.status !== 422) throw e; // already exists -> reuse
  }
  // 2.23.0 (S7): 동시 실행은 시작 때 정하고 run에 저장한다(중간에 ORCH_PARALLEL을 바꿔도 이 run의 방식은 그대로).
  const cap = C.parallelCap(env);
  const parallel = C.parallelPlan(run.plan, cap);
  const first = parallel ? null : await workDecision({ ...run, state: { ...(run.state ?? {}), step: 1, retries: 0, held: null } }, "implement");
  await notCancelled(run);
  await save(
    run,
    { v: 1, status: "implementing", step: 1, attempt: 1, retries: 0, pr: null, finalPr: null, passed: {}, stepInfo: {}, startedAt: now(), requestedAt: now(), reason: null, engineSha: engineSha(),
      parallel: parallel ? cap : null, lanes: parallel ? {} : null, joined: run.joined ?? null, short: short ? true : null, shortHash: short ? planHash(short.plan) : null, askedFor: null, askSaid: null, askFix: null, askDanger: null, askHead: null, dangerOk: null, ...SCREEN_ASK_RESET },   // 2.189.0 검수 #885: 취소 뒤 재시작에 옛 화면 확인 부탁을 쓰지 않게
    parallel
      ? `🚀 시작: ${run.plan.steps.length}개 스텝, 통합 브랜치 \`${C.runBranch(run.n)}\`. 경로가 겹치지 않는 스텝은 최대 ${cap}개까지 동시에 진행합니다.${joinNote}`
      : `🚀 시작: ${run.plan.steps.length}개 스텝, 통합 브랜치 \`${C.runBranch(run.n)}\`. ${C.startWhoLine(first)}${C.parallelWhyNot(run.plan, cap) ? `\n\n↪ 동시 실행 안 됨: ${C.parallelWhyNot(run.plan, cap)}.` : ""}${joinNote}`,
  );
  await markRunning(run, [C.LABELS.blocked, C.LABELS.done, C.LABELS.starting]);   // 상태가 저장됐으니 '시작 중'은 끝(2.226.0)
  if (parallel) return withRunLock(run.n, () => schedule(run));
  await dispatchWork(run, "implement");
}

async function cancel(run, sender, why, byLabel = false) {
  if (sender && sender !== OWNER) return;
  let st = run.state;
  // 선행 계획을 기다리던(orch:wait, 진행 중인 run 상태 없음) 계획도 취소되게 한다(2.14.1 — 전에는 아무 일도 안 일어남).
  // 2.15.1: 취소 상태를 남기고 기다리던 다른 계획을 깨운다. 상태가 없으면 pendingDeps()가 이 계획을 계속 '안 끝남'으로 봐
  // after로 이 계획을 기다리던 계획이 영영 시작하지 않았다.
  const waiting = !liveState(st) && C.isWaitingRun(run.issue);
  // 2.238.0: 아직 시작하지 않은 계획(감사 중·승인 대기)에 붙인 취소도 — 전에는 말없이 버려져, 자동 모드면 감사가 끝난 뒤 그대로 시작했다. 닫힌 계획은 그대로(다시 열면 처음부터).
  // 시작하는 중(orch:starting — 끊긴 것도, 끝난 계획을 다시 시작하는 것도)이거나 아직 처리 못 한 orch:go가 있으면 그 시작을 취소한다: 상태가 cancelled가 되면 notCancelled가 시작을 멈추고, 끊긴 시작은 순찰이 잇지 않는다.
  // 닫힌 계획과 닫힘 이벤트(그새 다시 열렸어도)는 이 길로 오지 않는다(다시 열면 처음부터).
  const unstarted = byLabel && !liveState(st) && !waiting && run.issue.state === "open" && C.isPlanIssue(run.issue) && (!st || [C.LABELS.starting, C.LABELS.go].some((l) => C.hasLabel(run.issue, l)));
  if (unstarted && !run.plan) {
    await setLabels(run.n, [], [C.LABELS.go, C.LABELS.starting, C.LABELS.cancel]);   // 순찰(G10·G13)이 다시 시작하지 않게 시작 라벨도
    await tell(run.n, `ℹ️ 계획을 읽을 수 없어 취소 표시를 남기지 못했어요(${run.planError}). 그만두려면 Issue를 닫아 주세요.`);
    return stopDraft(run.n);
  }
  // 2.253.0: 시작 전에 닫은 계획에는 저장할 상태가 없지만, 감사와 나란히 쓰던 초안은 멈춘다.
  if (!waiting && !unstarted && !st && run.issue.state === "closed" && C.isPlanIssue(run.issue)) return stopDraft(run.n);
  if (!waiting && !unstarted && (!st || R.ENDED.includes(st.status))) return;
  // 2.238.0: 기다림·시작 라벨은 취소 상태를 저장하기 전에 뗀다 — 'cancelled + orch:wait'가 잠깐이라도 보이면 그 사이 순찰이 '취소 뒤 다시 orch:go'로 읽고 시작한다.
  // 뗀 뒤 다시 읽는다: 떼기 전에 순찰이 이미 시작했으면 진행 중인 run으로 취소한다.
  await setLabels(run.n, [], [C.LABELS.wait, C.LABELS.go, C.LABELS.starting]);
  const seen = st?.updatedAt;
  run = (await loadRun(run.n)) ?? run;
  st = run.state;
  if (st?.status === "done" && st.updatedAt !== seen) return;   // 그새 다른 실행이 완료함 — 취소로 덮지 않는다
  // 끝났던 계획을 다시 시작한 것이면 옛 orch:done도 뗀다 — 남으면 닫힌 뒤 순찰(G9)이 '완료'로 바꾼다. 다시 읽었을 때 이미 있던 것만(저장하는 사이 완료되며 붙은 것은 그대로).
  // 2.259.1: Issue를 닫아 취소하는 계획에 orch:run이 없으면(기다림, 첫 단계 전에 멈춤) 저장한 뒤 끊겼을 때 남는 라벨이 없다 → '취소됨'을 저장하는 그 요청에서 orch:run을 표시로 붙이고 finishCancel이 맨 끝에 뗀다(그 사이 끊기면 순찰 G12가 마저).
  // 따로 붙이면 안 된다: 저장 전에 끊기면 시작도 안 한 계획이 '도는 중'으로 보여 다른 계획을 막는다. orch:cancel도 안 된다: 그 라벨은 엔진을 또 깨워, 바로 다시 열고 붙인 orch:go를 밀어낸다
  const mark = byLabel || C.hasLabel(run.issue, C.LABELS.run) ? {} : { mark: C.LABELS.run };
  const drop = [...C.cancelDropLabels(), ...(C.hasLabel(run.issue, C.LABELS.done) ? [C.LABELS.done] : [])];
  if ((waiting || unstarted) && !liveState(st)) {
    await save(run, { status: "cancelled", reason: why }, waiting ? `🚫 취소: ${why} (선행 계획을 기다리던 중이라 시작하지 않았어요)` : `🚫 취소: ${why} (시작 전이라 되돌릴 것은 없어요. 다시 하려면 ${C.closeOnCancel(run.issue.body, AUTO_PLAN_MARK) ? "Issue를 다시 열고 " : ""}\`orch:go\`를 붙여 주세요)`, mark);
    return finishCancel(run, drop);
  }
  if (liveState(st) && (await landedBeforeCancel(run))) return;   // 2.258.0
  // 동시 실행 run은 모든 레인 PR을 닫는다(2.23.0).
  const prs = isLaneRun(st) ? Object.values(st.lanes).map((l) => l.pr).filter(Boolean) : st.pr ? [st.pr] : [];
  for (const num of prs) {
    const pr = await gh().get(`/pulls/${num}`, { allow404: true });
    if (pr?.state === "open") await gh().patch(`/pulls/${pr.number}`, { state: "closed" });
  }
  await save(run, { status: "cancelled", reason: why }, `🚫 취소: ${why}`, mark);
  return finishCancel(run, drop);
}
/**
 * 2.259.1: 취소 상태를 저장한 뒤 할 일 — cancel()의 모든 길과 순찰 G12가 여기 하나로 온다(순찰 R13은 따로: 순찰 줄에서 돌아 소유자의 다시 시작과 겹칠 수 있어, 최종 PR이 이미 닫힌 계획의 라벨만 뗀다). 라벨은 맨 끝에 뗀다: 그 전에 끊기면 남은 라벨을 보고 순찰(G12)이 여기부터 다시 한다.
 * again(순찰이 마저 할 때): 읽은 뒤 소유자가 다시 시작했으면 거기서 그만둔다 — 새로 맡긴 AI를 멈추거나 계획을 닫지 않게 되돌릴 수 없는 일마다 다시 읽는다.
 */
async function finishCancel({ n, issue, state }, drop, again = false) {
  const steps = [
    () => closeRunPrs(n),   // 2.100.5: 저장된 PR 번호만 닫으면 그새 열린 최종 PR이 남았다(시험장 #474 → #476)
    () => stopDraft(n, again ? Date.parse(state.updatedAt) + 60_000 : undefined),   // 도는 구현·검수 잡과, 감사와 나란히 쓰던 초안(2.253.0)
    () => setLabels(n, [], drop.filter((l) => l === C.LABELS.done)),   // 닫기 전에: 닫힌 계획에 옛 orch:done이 보이면 순찰(G9)이 '완료'로 바꾼다
    () => closeCancelledAutoPlan({ n, issue }),
    // 2.23.5: 재개 차례를 기다리던(orch:wait) 멈춘 run도 대기열에서 뺀다.
    // 2.95.3: 멈춘(orch:blocked) run을 취소해도 blocked 라벨이 남아 자동 계획(plan-next)이 '중단된 run 이 있음'으로 영영 멈췄다(허브 #616).
    () => setLabels(n, [], drop.filter((l) => l !== C.LABELS.done)),
  ];
  for (const step of steps) {
    const live = again ? await loadRun(n) : null;
    if (live && (live.state?.updatedAt !== state.updatedAt || (live.issue.state === "open" && R.restarting(live.issue)))) return log(`#${n} restarted while its cancel was being finished; leaving it`);
    await step();
  }
  await startWaiting(n).catch((e) => log(`startWaiting failed: ${e.message}`));
}

/**
 * 2.100.2: 취소하면 이 계획의 돌고 있는(또는 줄 선) 구현·검수 잡도 멈춘다. 시험장 S7f(#355): 취소 뒤에도 구현 잡이 끝까지 돌아
 * Claude 사용량을 썼다(결과는 publish가 버려 PR은 안 생김). 실패해도 취소 자체는 이미 끝났으니 기록만 남긴다.
 */
async function stopRunJobs(n, before = Infinity) {   // before(ms): 그 뒤에 만든 실행은 다시 시작한 것이라 멈추지 않는다
  for (const wf of ["claude-work.yml", "claude-review.yml"]) {
    for (const status of RUN_ACTIVE) {
      const runs = await ro().all(`/actions/workflows/${wf}/runs?status=${status}`).catch(() => []);
      for (const w of runs.filter((x) => C.isRunJob(x.display_title, n) && !(Date.parse(x.created_at) > before))) {
        await ro().post(`/actions/runs/${w.id}/cancel`).catch((e) => log(`stop job ${w.id} for #${n} failed: ${e.message}`));
      }
    }
  }
}

/** 2.253.0: 시작 전에 취소·닫힌 계획에 도는 작업은 감사와 나란히 쓰던 초안뿐이다 — 멈추고 갈래도 지운다. */
async function stopDraft(n, before) {
  await stopRunJobs(n, before);
  await dropDraft(n);
}
/** 2.253.0: 취소·닫힘이면 초안 갈래를 지운다 — 이미 끝나 가던 초안이 올라가거나(draft.save) 다음 시작이 줍지 않게. */
async function dropDraft(n) {
  const ref = `/heads/${encodeURIComponent(draftBranch(n))}`;
  try { if (await gh().get(`/git/ref${ref}`, { allow404: true })) await gh().del(`/git/refs${ref}`); } catch (e) { log(`draft branch of #${n} not deleted: ${e.message}`); }
}

/** 2.95.3: 자동 모드가 쓴 계획을 소유자가 취소하면 닫는다(not_planned) — 열어 두면 다음 자동 계획을 막거나 순찰(G7)이 다시 살렸다. 사람이 쓴 계획은 그대로 둔다. */
async function closeCancelledAutoPlan(run) {
  if (!C.closeOnCancel(run.issue?.body, AUTO_PLAN_MARK) || run.issue?.state !== "open") return;
  await gh().patch(`/issues/${run.n}`, { state: "closed", state_reason: "not_planned" }).catch((e) => log(`close cancelled plan #${run.n} failed: ${e.message}`));
}

// ---------------------------------------------------------------- review evaluation

/** 2.265.0: 사람이 멈춰 둔 계획이면 판정·합치기를 하지 않는다. 라벨을 떼면 순찰(R1·R10)이 이어 본다. */
function heldByPerson(run) {
  if (!C.personHeld(run?.issue)) return false;
  log(`#${run.n}: held by a person (${R.HUMAN_LABEL}) -> not moving it`);
  return true;
}

async function evaluatePR(prNumber, { reviewRunFailed = false, reviewRunAt = null } = {}) {
  const pr = await gh().get(`/pulls/${prNumber}`, { allow404: true });
  if (!pr || pr.user.login !== OWNER) return;
  if (pr.state !== "open") {
    // 2.270.0: main으로 열었던 PR의 사진이 최종 PR을 연 뒤에 올라옴(screens-wake) → 그 사진을 기다리는 최종 PR을 판정한다
    const of = C.parsePrMarker(pr.body)?.issue, st = of ? (await loadRun(of))?.state : null;
    return st?.status === "finalizing" && st.mainCi?.pr === pr.number && st.finalPr ? evaluatePR(st.finalPr) : recoverClosedStepPR(pr);
  }
  const link = C.parsePrMarker(pr.body);
  if (!link) {
    const finalOf = C.parseFinalMarker(pr.body);
    return finalOf ? evaluateFinal(pr, finalOf, { reviewRunFailed, reviewRunAt }) : undefined;
  }
  const run = stepView(await loadRun(link.issue), link.step);
  if (heldByPerson(run)) return;
  let st = run?.state;
  if (await haltBrokenPlan(run)) return;   // 2.100.9
  if (!run?.plan || !st || st.status !== "reviewing" || st.pr !== pr.number || st.step !== link.step) {
    log(`PR #${prNumber}: not the active review (state=${st?.status} pr=${st?.pr})`);
    return;
  }
  // 2.23.0: 동시 실행 레인 PR이 먼저 합쳐진 다른 스텝과 겹치면(GitHub는 충돌 PR에 CI를 돌리지 않음) 다시 구현한다.
  if (run.lane != null && pr.mergeable === false) return redoConflict(run, pr, "run 브랜치와 충돌");
  if (st.gather?.pr === pr.number) return onPass(run, pr, "gathered");   // 2.259.0: 검수는 모아서 뒤 스텝과 함께 받는다
  // 2.258.0: main으로 연 스텝 PR이 그사이 main과 겹치면 GitHub이 새 커밋에 CI를 돌리지 않는다 → 돈 적이 없으면 통합 갈래로 새로 열고, 돌았으면 대상만 돌린다.
  if (pr.base?.ref === "main" && pr.mergeable === false) {
    if (env.REQUIRE_CI !== "false" && C.ciVerdict(await ro().all(`/commits/${pr.head.sha}/check-runs`), SELF_CHECKS).result === "none") return reopenOnRunBranch(run, pr);
    return (await backToRunBranch(run, pr, "main과 겹침")) ? evaluatePR(prNumber) : undefined;
  }
  // 2.143.0 화면 시안: AI 검수 없이 '화면 파일만 바꿨나' + CI(화면 검사·폰 사진)로만 판정한다.
  if (isMockup(run.plan)) return evaluateMockup(run, pr);
  const comments = await gh().all(`/issues/${pr.number}/comments`);
  const codex = C.codexVerdict(comments, pr.head.sha);
  const stepChecks = await ro().all(`/commits/${pr.head.sha}/check-runs`);
  const ci = C.ciVerdict(stepChecks, SELF_CHECKS);

  // Codex OFF, or the direct Codex review gave no verdict for this head -> independent Claude (Opus) review.
  // 2.17.0: the Codex app's own failure (e.g. its code-review usage limit) no longer forces Claude: the engine runs
  // Codex directly; only when that direct review fails too (codexFallbackFor) does Claude take over.
  const sw = SW();
  // 2.18.1: a recorded Codex usage limit sends every review straight to Claude until it lifts (no 1-3 min try per step).
  // 2.36.0: the repo memo (another plan hit the limit) counts too, so a new plan does not try Codex first.
  const memo = await repoCodexMemo();
  // 2.93.2: 직접 Codex가 못 도는 것을 이미 안다 — Secret CODEX_AUTH_KEY가 없다고 호출 파일이 알려 줌(ORCH_HAS_CODEX_KEY=no) 또는 '로그인 없음' 메모.
  // 빈 값(예전 호출 파일 = 모름)은 지금처럼 Codex 먼저. 이것은 엔진의 직접 Codex 실행만 막고, 별도 GitHub Codex 앱의 검수는 막지 않는다.
  //  - Claude(Opus)가 대신 검수할 수 있으면 처음부터 Claude(스텝마다 직접 Codex를 불러 실패하던 약 1분을 아낌).
  //  - 못 하면(Opus OFF 또는 Claude 한도) 직접 Codex를 부르지 않고 Codex 앱 판정만 쓴다: 있으면 그대로, 없으면 기다림
  //    (PR #585 지적: 전에는 route가 null이 되어 앱 PASS·FAIL을 두고 '검수할 AI 없음'으로 멈췄다).
  const head0 = pr.head.sha;
  // 2.214.0(#919 검수): 주간 한도가 일찍 풀렸는지는 검수할 자리(claudeCan·appOnly·route)를 정하기 전에 본다 — 앱만 쓰는 길에서도 알아보게.
  if (C.claudeLimited(st) && (await clearLiftedLimit(run))) st = run.state;
  await noteClaudeReviewLimit(run, comments, head0);
  st = run.state;
  const { route, appOnly, waitUntil, cu } = C.reviewSeat({ sw, hasKey: hasCodexKey(), st, memo, head: head0 });   // 2.214.0: 한 곳 판단
  if (!route) {
    await holdWork(run, "review", "검수할 수 있는 AI가 없음 (Codex OFF 또는 사용 불가 + Opus OFF)");
    return { run, pr, codex, fallback: true, held: true };
  }
  // Release a review hold once a reviewer is available and nothing new needs dispatching.
  // 2.214.0(#919 검수): Claude 한도를 기다리는 자리(waitUntil)면 풀지 않는다 — 순찰마다 '대기 해제'·'대기'를 되풀이하던 것. 판정이 나오면 clearReviewHold.
  if (st.held?.mode === "review" && !waitUntil && (route === "codex" ? st.codexReviewFor === pr.head.sha : st.claudeReviewFor === pr.head.sha)) await releaseHold(run);
  let review = codex;
  if (appOnly) {
    // 앱 판정만: pass/fail이면 아래 decide로, 진행 중·없음이면 기다린다(decide가 wait). 앱은 PR을 열 때만 스스로 검수하므로
    // 이 head에 앱 판정이 없으면 '@codex review'를 head마다 한 번 남겨 부른다.
    if (codex.result === "none" && st.appAskedFor !== head0) {
      // 2.103.0: 앱 검수 요청도 새 AI 작업이다 — 일시정지·주간 잠금이면 부르지 않고 대기(이미 나온 앱 판정은 아래에서 그대로 씀). PR #657 Codex 지적.
      const gate = C.gateReason(sw);
      if (gate) {
        await holdWork(run, "review", gate);
        return { run, pr, codex, fallback: false, held: true };
      }
      if (st.held?.mode === "review" && !waitUntil) await releaseHold(run);
      await gh().post(`/issues/${pr.number}/comments`, { body: `@codex review\n\n<!-- orch-app-review-req:v1 ${head0} -->` });
      await save(run, { appAskedFor: head0 }, `🔍 직접 Codex 검수는 로그인이 없어 돌 수 없고 Claude도 검수할 수 없어, Codex 앱에 검수를 요청했습니다 (PR #${pr.number}).`);
    }
    // 2.214.0(#919 검수): Claude 한도 때문에 앱 판정만 기다리는 동안에는 대기로 돌려준다 — 순찰 R4가 120분 뒤 멈추지 않게.
    // 앱 판정이 오면 아래 decide가 쓰고, 한도가 풀리면 claudeCan이 참이 되어 Claude가 검수한다(지킴이가 그 시각에 순찰을 깨움).
    if (waitUntil && codex.result !== "pass" && codex.result !== "fail") {   // Opus가 꺼졌으면 풀려도 Claude가 안 보므로 예전처럼(R4)
      await noteLimitHold(run, "review", `⏸️ 대기 (Step ${st.step ?? "-"}): 직접 Codex는 로그인이 없고 Claude는 사용량 한도라 Codex 앱 판정을 기다립니다. 앱 판정이 없으면 ${C.kst(waitUntil)}에 Claude 한도가 풀리면 이어 검수합니다.`);
      log(`PR #${pr.number}: app verdict only while Claude is limited -> held until ${waitUntil}`);
      return { run, pr, codex, fallback: false, held: true };
    }
    log(`PR #${pr.number}: direct Codex unavailable and Claude cannot review -> Codex app verdict only (${codex.result})`);
  } else if (route === "codex" && codex.result !== "pass" && codex.result !== "fail") {
    // The Codex app may still review on its own (e.g. when the PR opens): its verdict for this head counts if it
    // comes first. Otherwise the direct Codex review decides.
    const head = pr.head.sha;
    const dv = codexDirectFor(st, comments, head);
    const failed = dv.result === "error" || (dv.result === "none" && reviewRunFailed && st.codexReviewFor === head && !staleFailure(st, reviewRunAt));
    if (failed) {
      // 2.93.2: 한도(풀리는 시각)뿐 아니라 '로그인 없음'도 기억한다 — TIMERS.codexNoLoginMin 동안 바로 Claude, 그 뒤 다시 Codex 시도.
      // 전에는 로그인이 없는 저장소(시험장 #216)가 스텝마다 Codex를 먼저 불러 실패하고 넘어가 스텝당 약 1분을 버렸다.
      const limit = C.validLimitUntil(dv.limitUntil);
      const hitLimit = Number.isFinite(Date.parse(dv.limitUntil ?? ""));   // 2.214.0: 읽을 때 이미 지난 시각이어도 까닭은 '한도' — 실행 오류로 적으면 풀린 Codex를 이 커밋에서 다시 안 부른다
      const noLogin = !limit && dv.result === "error" && C.codexLoginMissing(dv.summary);
      const lim = limit ?? (noLogin ? new Date(Date.now() + R.TIMERS.codexNoLoginMin * 60000).toISOString() : null);
      const why = noLogin ? "login" : "limit";
      await rememberCodexLimit(lim, why);
      // 2.214.0: 한도로 넘기면 요청 표시도 비운다 — 나중에 Codex가 먼저 풀려 다시 부를 때(reviewSeat) 옛 '한도' 판정을 읽지 않게.
      await save(run, { codexFallbackFor: head, codexFallbackWhy: noLogin ? "login" : hitLimit ? "limit" : "error", ...(hitLimit ? { codexReviewFor: null } : {}), ...(lim ? { codexLimitedUntil: lim, codexLimitWhy: noLogin ? "login" : null } : {}) },
        `⚠️ Codex 직접 검수가 판정을 내지 못했습니다(${dv.summary ? C.oneLine(dv.summary, 160) : "실행 실패"}). Claude(Opus) 검수로 넘깁니다.`
        + (lim ? (noLogin ? ` Codex 로그인이 없어 ${C.kst(lim)}까지 이 저장소의 검수는 Codex를 건너뛰고 바로 Claude가 합니다(그 뒤 다시 Codex를 시도).`
          : ` Codex 사용량 한도라 ${C.kst(lim)}까지 이 저장소의 검수는 Codex를 건너뛰고 바로 Claude가 합니다.`) : ""));
      return evaluatePR(prNumber);
    }
    if (dv.result === "none") {
      if (st.codexReviewFor !== head && await requestDirectCodex(run, pr, sw)) return { run, pr, codex: dv, fallback: false, held: true };
      return { run, pr, codex: dv, fallback: false };
    }
    review = dv;
    // 2.93.2: 직접 Codex가 PASS를 먼저 냈어도 Codex 앱 검수가 이 head에서 도는 중이면 그 판정을 잠깐(상한) 기다린다 —
    // 앱 지적이 나중에 오면 아래 갈래(앱 FAIL)가 수정 라운드로 보낸다. 최종 PR #222와 같은 경쟁을 스텝 PR에서도 막는다.
    if (dv.result === "pass") {
      const app = C.codexAppRunning({ comments, head, reactions: await prReactions(pr.number) });
      if (app.wait) {
        log(`PR #${pr.number}: direct Codex passed ${head.slice(0, 7)}; waiting for the running Codex app review (${app.why}, since ${app.since})`);
        return { run, pr, codex: dv, fallback: false };
      }
    }
  } else if (route === "codex" && (st.codexReviewFor === pr.head.sha || (codex.result === "pass" && (st.short || (st.nudged ?? []).includes(pr.head.sha))))) {
    // 2.93.0: 엔진이 이 head에 Codex 직접 검수를 요청했으면 그 판정도 본다. 전에는 Codex 앱이 '지적 없음'을 먼저 내면
    // 직접 검수의 FAIL(실제 지적)을 버리고 합쳤다(Quant #487·#482, ai-teaching #297, 대시보드 #180·#169).
    // 둘 중 하나라도 FAIL이면 수정 라운드. 직접 검수가 아직이면 기다린다 — 40분 무응답이면 순찰 R3이 한 번 더 요청하고,
    // 그 뒤에도 40분 없으면 앱 판정대로.
    // 직접 검수가 판정 없이 실패(ERROR·실행 실패)하면 앱 PASS는 지금처럼 통과.
    // 순찰 R3은 40분 무응답이면 codexReviewFor를 지우고 다시 부른다. 앱 PASS가 있어도 그 두 번째 요청을 실제로 보내고 기다린다(PR #583 Codex 지적).
    const head = pr.head.sha;
    if (st.codexReviewFor !== head) {
      const held = await requestDirectCodex(run, pr, sw);
      return { run, pr, codex: { result: "none", source: "codex", direct: true }, fallback: false, ...(held ? { held: true } : {}) };
    }
    const dv = codexDirectFor(st, comments, head);
    // 그 두 번째 요청 뒤에도 codexSilentMin 동안 없으면 더 기다리지 않는다(R4 120분 중단으로 가지 않게).
    const silent = (st.nudged ?? []).includes(head) && R.minutesSince(st.reviewRequestedAt) > R.TIMERS.codexSilentMin;
    const ranOut = dv.result === "error" || silent || (dv.result === "none" && reviewRunFailed && !staleFailure(st, reviewRunAt));
    if (dv.result === "fail" || (dv.result === "pass" && codex.result === "pass")) review = dv;   // 2.259.0: 직접 검수가 통과시켰으면 앱만의 판정이 아니다(appOnly)
    else if (codex.result === "pass" && dv.result === "none" && !ranOut) {
      log(`PR #${pr.number}: Codex app passed ${head.slice(0, 7)}; waiting for the direct Codex review of the same head`);
      return { run, pr, codex: dv, fallback: false };
    }
  }
  if (route === "claude") {
    const why = st.impl === "codex" ? "Codex가 구현한 스텝이라 독립 검수를 위해" : st.codexFallbackFor === pr.head.sha && !cu.until ? "Codex 직접 검수가 판정을 내지 못해"
      : cu.until ? (cu.why === "login" ? `Codex 로그인이 없어(${C.kst(cu.until)}까지 Codex를 건너뜀)라` : `Codex 사용량 한도(${C.kst(cu.until)}까지)라`)
      : cu.why === "no_key" ? "Codex 로그인 열쇠(Secret CODEX_AUTH_KEY)가 없어" : "Codex가 OFF라";
    const cr = claudeVerdictFor(st, comments, pr.head.sha);
    log(`PR #${pr.number}: codex=${sw.codex ? codex.result : "off"} -> claude review ${cr.result}`);
    if (cr.result === "none") {
      if (reviewRunFailed && st.claudeReviewFor === pr.head.sha && !staleFailure(st, reviewRunAt)) {
        if (await retryClaudeReview(run, pr, "step")) return { run, pr, codex, fallback: true };
        return block(run, "Claude 대체 검수 워크플로가 판정 없이 실패했습니다.", pr.html_url, "review");
      }
      if (st.claudeReviewFor !== pr.head.sha) {
        // 2.214.0: 한도가 풀릴 때까지 대기를 기록하고 돌아간다(지킴이가 그 시각에 순찰을 깨움). 주간 한도가 일찍 풀렸는지는 evaluatePR 맨 앞에서 이미 봤다.
        if (waitUntil) {
          await noteLimitHold(run, "review", `⏸️ 대기 (Step ${st.step ?? "-"}): Claude(Opus) 대체 검수는 사용량 한도라 ${C.kst(st.claudeLimitedUntil)}에 Claude 한도가 풀리면 이어 검수합니다.`);
          return { run, pr, codex, fallback: true, held: true };
        }
        const gate = C.gateReason(sw);
        if (gate) {
          await holdWork(run, "review", gate);
          return { run, pr, codex, fallback: true, held: true };
        }
        await releaseHold(run);
        await dispatchReviewOnce(run, pr, { asked: askedFor("claudeReviewFor"), patch: { claudeReviewFor: pr.head.sha }, undo: { claudeReviewFor: null },
          line: `🔁 ${why} Claude(Opus) 대체 검수를 요청했습니다 (PR #${pr.number}).` });
      }
      return { run, pr, codex, fallback: true };
    }
    if (cr.result === "error") {
      if (await retryClaudeReview(run, pr, "step")) return { run, pr, codex, fallback: true };
      // 2.99.0: 두 번 다 끝나기 전에 멈췄으면 멈추지 않고 전처럼 수정 라운드(구현이 더 작게·명확하게 다시 냄).
      if (C.unfinishedError(cr)) return onFail(run, pr, "Claude 대체 검수가 두 번 연속 끝나기 전에 멈춤");
      return block(run, "Claude 대체 검수가 판정을 내지 못했습니다.", cr.url ?? pr.html_url, "review");
    }
    review = cr;
    // 2.93.2: Claude가 검수한 스텝도 Codex 앱(별도 세션, 엔진 Codex와 무관하게 PR을 본다)의 이 head 판정을 같이 본다.
    // 시험장 #219: 직접 Codex가 '로그인 없음'이라 Claude가 PASS를 줬는데, 같은 커밋의 앱 P2 지적(미해결)을 두고 합쳐졌다.
    // 앱의 미해결 지적은 FAIL로 세고(수정 지시에 앱 인라인 지적이 들어감), 앱 검수가 이 head에서 도는 중이면 잠깐(상한) 기다린다.
    if (sw.codex && cr.result === "pass") {
      if (codex.result === "fail") {
        log(`PR #${pr.number}: Claude passed ${pr.head.sha.slice(0, 7)} but the Codex app left unresolved findings on it -> fix round`);
        review = { ...codex, source: "codex" };
      } else {
        const app = C.codexAppRunning({ comments, head: pr.head.sha, reactions: await prReactions(pr.number) });
        if (app.wait) {
          log(`PR #${pr.number}: Claude passed ${pr.head.sha.slice(0, 7)}; waiting for the running Codex app review (${app.why}, since ${app.since})`);
          return { run, pr, codex, fallback: true };
        }
        if (app.ranOut) log(`PR #${pr.number}: Codex app review still running after ${R.TIMERS.codexAppWaitMin} min (${app.why}); going on with the Claude verdict`);
      }
    }
  }

  if (review.result === "pass" || review.result === "fail") await clearReviewHold(run);   // CI를 기다리는 동안에도 '검수 대기'로 보이지 않게
  const d = C.decide(review, ci, { requireCi: env.REQUIRE_CI !== "false" });
  log(`PR #${pr.number} head ${pr.head.sha.slice(0, 7)}: review=${review.source ?? "codex"}:${review.result} ci=${ci.result} -> ${d.action}`);

  if (d.action === "wait") return { run, pr, codex: review.source === "codex" ? review : codex, fallback: review.source === "claude" };
  if (d.action === "block") return block(run, d.reason, codex.url ?? pr.html_url, "review");
  // 2.106.0: Codex 앱이 사용량 한도로 이 head를 검수하지 못했으면(codexVerdict status usage_limit) 통과 기록에 따로 남긴다.
  if (d.action === "pass" && run.plan.short && review === codex) {   // 2.263.0: 앱만의 통과는 부탁 대조를 안 한 것 → Claude가 본다
    await save(run, { codexFallbackFor: pr.head.sha, codexFallbackWhy: "error" }, "🔁 Codex 직접 검수가 판정을 내지 못했습니다. 짧은 길은 부탁과 맞춰 본 검수가 있어야 해서 Claude(Opus) 검수로 넘깁니다.");
    return evaluatePR(prNumber);
  }
  // 2.263.0: 위험한 일은 사용자가 이 커밋을 이대로 넣으라고 할 때까지(dangerOk) 앞에서 무엇을 물었든 멈춘다. 갈림 물음은 한 계획에 한 번만.
  if (d.action === "pass" && run.plan.short && review.danger?.length && st.dangerOk !== pr.head.sha) return block(run, dangerText(review.danger), pr.html_url, "ask", { askDanger: true, askHead: pr.head.sha });
  if (d.action === "pass" && run.plan.short && review.asks?.length && !st.askedFor) return block(run, askText(review.asks), pr.html_url, "ask", { askedFor: pr.head.sha, askDanger: null });
  if (d.action === "pass") return onPass(run, pr, review.source === "claude" ? "claude" : "codex", { appLimit: codex.status === "usage_limit", appOnly: review === codex });
  // 2.164.0: 검수는 통과·대기인데 검사가 시간 초과·취소나 설치 단계 실패로만 끝났으면 고치지 않고 한 번 다시 돌린다(검수 FAIL이면 어차피 고침).
  if (review.result !== "fail" && ci.result === "failure" && (await rerunInfraChecks(run, pr, stepChecks, "스텝"))) return { run, pr, codex: review.source === "codex" ? review : codex, fallback: review.source === "claude" };
  // 2.105.0: 2번째 FAIL이 새 반례면(지난 지적은 고쳐짐 + 지적이 모두 다름) 세 번째로 그냥 고치지 않고 PM 재설계로 보낸다.
  const redesign = C.newCounterexampleFail({ retries: st.retries ?? 0, review, previous: C.previousFailFindings(comments, pr.head.sha), ciFailed: ci.result === "failure" });
  if (ci.result === "failure") await postCiLog(pr.number, pr.head.sha, stepChecks);   // 2.165.0 검사 기록(PR 댓글)
  return onFail(run, pr, d.reason, { redesign });
}

/**
 * A step PR that is no longer open while the run still waits on it (2.14.0). Seen when the merge landed but saving the
 * next state failed (GitHub 500 on PATCH /issues — Quant-Auto-Trade #213 sat for 5 days). Merged → finish the pass
 * (onPass tolerates the already-merged PR); closed without merge → block so a person or the PM sees it.
 * Only after TIMERS.recoverMergedMin (R14): a normal onPass merges and then saves within seconds, and the watchdog runs in its own
 * concurrency group — acting on a fresh merge would pass the step twice and dispatch the next step twice (2.14.0).
 */
/**
 * 2.188.0: 이미 합쳐진 스텝 PR을 누가 통과시켰나(순찰 R14). CI 통과가 있어야 하고, 화면 시안이면 "screen"(AI 검수 없는 단계),
 * 아니면 그 head의 엔진 검수(요청 표시 없이 검수자별 마지막 Claude·직접 Codex)·Codex 앱(스위치 켜짐) 판정 중 FAIL이 하나도 없고 PASS가 있을 때만 그 검수자.
 * 아니면 "merged"(임시 → 최종 PR에서 Claude 재검수), 못 읽거나 검사·Codex 앱 검수가 도는 중이면 null(다음 순찰에서 다시) — 사람이 FAIL 위로 손으로 합친 PR이 정상 통과로 들어가지 않게.
 */
async function mergedReviewer(run, pr) {
  const st = run.state;
  const head = pr.head.sha;
  if (st.gather?.pr === pr.number) return "gathered";   // 2.259.0: 합친 뒤 저장 전에 끊김
  // 검수 #883 뒤: 읽기 실패·CI 진행 중·Codex 앱 검수 중이면 정하지 않고(null) 다음 순찰에서 다시 본다 — 한 번의 실패가 영구 기록이 되지 않게.
  const checks = await ro().all(`/commits/${head}/check-runs`).catch(() => null);
  if (!checks) return null;
  const ci = C.ciVerdict(checks, SELF_CHECKS).result;
  if (ci === "pending") return null;
  if (!(ci === "success" || (ci === "none" && env.REQUIRE_CI === "false"))) return "merged";   // 평소 판정(C.decide)과 같이 REQUIRE_CI=false면 검사 없음도 됨
  if (isMockup(run.plan)) {
    // 검수 #883: 화면 시안은 evaluateMockup과 같은 파일 검사(화면 밖 파일·새 주소 사진 목록)를 통과할 때만 screen.
    const files = await gh().all(`/pulls/${pr.number}/files?per_page=100`).catch(() => null);
    if (!files) return null;
    const step = run.plan.steps.find((s) => s.id === st.step) ?? {};
    return (await mockupFilesWhy(files, (await readMainImpactMap()) ?? {}, step)) ? "merged" : "screen";
  }
  const comments = await gh().all(`/issues/${pr.number}/comments`).catch(() => null);
  if (!comments) return null;
  // 검수 #883: 요청 표시·시각과 상관없이 그 head에 남은 마지막 판정을 검수자별로 본다 — FAIL → 고치기 → 사람이 그 head를 합침 → 고치기
  // publish(요청 표시를 비움) 순서에서 FAIL을 못 읽고 정상 통과로 적었다. Codex 앱은 평소처럼 Codex 스위치가 켜졌을 때만 본다.
  const sw = SW();
  const claude = C.claudeReviewVerdict(comments, head, { reviewer: "claude" }).result;
  const direct = C.claudeReviewVerdict(comments, head, { reviewer: "codex" }).result;
  const app = sw.codex ? C.codexVerdict(comments, head).result : "none";
  if ([claude, direct, app].includes("fail")) return "merged";
  if (sw.codex && app !== "pass") {
    // 평소 판정처럼 앱 검수가 이 head에서 도는 중이면 기다린다(상한이 지나면 그대로) — 늦게 온 앱 지적을 놓치지 않게.
    if ((await appReviewBusy(comments, pr)).wait) return null;
  }
  if (claude === "pass") return "claude";
  if (st.group && pr.base?.ref !== "main" && direct !== "pass") return "merged";   // 2.259.0: 앱은 통합 갈래로 연 PR에서 모은 스텝을 못 본다(onPass와 같은 규칙)
  return direct === "pass" || app === "pass" ? "codex" : "merged";
}

/** 2.188.0: 이 PR head를 Codex 앱이 아직 검수하는 중인가(평소 판정과 같은 core.codexAppRunning, 상한이 지나면 wait false). */
const appReviewBusy = async (comments, pr) => C.codexAppRunning({ comments, head: pr.head.sha, reactions: await prReactions(pr.number) });

async function recoverClosedStepPR(pr) {
  const link = C.parsePrMarker(pr.body);
  if (!link) return;
  const run = stepView(await loadRun(link.issue), link.step);
  if (heldByPerson(run)) return;   // 라벨을 떼면 순찰(R14)이 마무리한다
  const st = run?.state;
  if (!run?.plan || !st || st.status !== "reviewing" || st.pr !== pr.number || st.step !== link.step) return;
  if (pr.merged_at) {
    if (!R.recoverMergedDue(pr.merged_at)) return log(`PR #${pr.number} merged just now; leaving it to the event run`);
    // 2.188.0: 엔진 검수 PASS가 그 head에 있을 때만 정상 통과. 없으면(사람이 손으로 합침·판정 전 합침) 임시 통과(merged)로
    // 적어 최종 PR에서 Claude가 다시 검수한다 — 전에는 무조건 'Codex 지적 없음'으로 적혀 검수 없이 main까지 갔다(검수 #877이 짚은 구멍의 순찰 경로).
    const reviewer = await mergedReviewer(run, pr);
    if (!reviewer) return log(`PR #${pr.number} already merged but its checks, files or reviews can't be judged yet -> next patrol`);
    log(`PR #${pr.number} already merged but run #${run.n} still reviewing it -> finishing the pass (${reviewer})`);
    return onPass(run, pr, reviewer);
  }
  return block(run, `검수 중인 스텝 PR #${pr.number}이 합쳐지지 않고 닫혔습니다.`, pr.html_url, "review");
}

const REVIEWER_TEXT = { codex: "Codex 지적 없음", claude: "Claude(Opus) 대체 검수 PASS", screen: "화면 시안: 화면 파일만 바뀜(AI 검수 없음)", merged: "통과 판정 없이 이미 합쳐진 스텝 — 재개·순찰 때 기록(2.185.0)", gathered: "검수와 CI는 뒤 스텝과 모아서 한 번에" };

const REVIEWER_SHORT = { codex: "Codex", claude: "Claude Opus (대체)", screen: "없음 (화면 시안)", merged: "확인 못 함 (판정 없이 합쳐짐 — 최종 재검수)", gathered: "모아 둠 — 최종 재검수" };

/**
 * 화면 시안 스텝 PR의 파일 검사(2.143.0 화면 밖 파일·2.143.3 새 주소가 사진 목록에 있나). 문제가 있으면 고치기 지시 글, 없으면 null.
 * 검수 #883 뒤: evaluateMockup과 순찰 R14(mergedReviewer)가 같은 판단을 쓰게 한 곳에.
 */
async function mockupFilesWhy(files, impact, step) {
  const outside = mockupOutside(files, impact, step);
  if (outside.length) return `화면 시안은 화면 파일만 바꿉니다 — 화면 밖 파일 ${outside.length}개(${outside.slice(0, 5).map((f) => `\`${f}\``).join(", ")})를 원래대로 되돌리고(새 파일이면 \`git rm\`) 보일 글·숫자는 화면 파일 안에 고정 글로 적으세요`;
  // 2.143.3: 새 주소 화면(새 page 파일)은 사진 목록에 그 주소가 있어야 실제로 찍힌다 — 이번에 더한 줄이나 main의 화면 목록에서 찾는다.
  const newRoutes = [...pageRoutesOf(files.filter((f) => ["added", "renamed", "copied"].includes(f.status)).map((f) => f.filename)).keys()].filter((r) => !routeSkipped(r, impact.screensSkipRoutes));
  if (!newRoutes.length) return null;
  const text = `${addedScreensText(files)}\n${await mainScreensText()}`;
  const missing = newRoutes.filter((r) => !routeCovered(r, text));
  return missing.length ? `새 화면 주소 ${missing.map((r) => `\`${r}\``).join(", ")}가 사진 목록에 없어 사진이 찍히지 않습니다 — \`${SCREENS_LIST_DIR}\`의 화면 목록 파일에 그 주소 한 줄을 더하세요(다른 줄은 그대로)` : null;
}

/**
 * 2.143.0 화면 시안 스텝 판정. 화면 밖(데이터·테스트·설정) 파일을 바꿨으면 수정 라운드, CI 진행 중이면 기다림,
 * CI 실패면 수정 라운드, 통과면 바로 통과(검수 AI를 부르지 않음). 금지 문구는 구현 단계(case-check)가 이미 막았다.
 */
async function evaluateMockup(run, pr) {
  const step = run.plan.steps.find((s) => s.id === run.state.step) ?? {};
  const files = (await gh().all(`/pulls/${pr.number}/files?per_page=100`).catch(() => null)) ?? null;
  if (!files) return { run, pr, codex: { result: "none" }, fallback: false };   // 못 읽으면 다음 이벤트에서 다시(통과시키지 않음)
  const why = await mockupFilesWhy(files, (await readMainImpactMap()) ?? {}, step);
  if (why) return onFail(run, pr, why, { note: why });
  const mockChecks = await ro().all(`/commits/${pr.head.sha}/check-runs`);
  const ci = C.ciVerdict(mockChecks, SELF_CHECKS);
  log(`PR #${pr.number} (화면 시안) head ${pr.head.sha.slice(0, 7)}: files ok, ci=${ci.result}`);
  if (ci.result === "failure" && (await rerunInfraChecks(run, pr, mockChecks, "시안"))) return { run, pr, codex: { result: "none" }, fallback: false };   // 2.164.0
  if (ci.result === "failure") { await postCiLog(pr.number, pr.head.sha, mockChecks); return onFail(run, pr, screenCiFailReason(ci.failed)); }   // 2.165.0 검사 기록(PR 댓글)
  if (ci.result !== "success") return { run, pr, codex: { result: "none" }, fallback: false };
  return onPass(run, pr, "screen");
}
const reviewerCell = (info, landed = null) => (C.UNJUDGED.includes(info.reviewer) ? (landed ? "통과 확인 못 함" : REVIEWER_SHORT[info.reviewer]) : info.provisional ? (landed ? "Codex (임시, 재검수 없이 합쳐짐)" : "Codex (임시) → Claude 재검수") : REVIEWER_SHORT[info.reviewer] ?? "-");   // 2.186.0: 판정 없이 합쳐진 스텝(재개·순찰 기록)은 Codex라 적지 않음

/** 통과 판정이 임시인가(Codex가 만들고 Codex가 검수, 또는 판정 없이 합쳐짐). */
const provisionalPass = (st, reviewer) => (st.impl === "codex" && reviewer === "codex") || reviewer === "merged" || reviewer === "gathered";
/** 2.259.0: 이 PR에서 함께 검수받은 앞 스텝들의 기록 — 이제 임시가 아니다. 판정 없이 합쳐졌으면(merged) 검수받은 것이 아니니 그대로 둔다.
 * 고치기나 다시 만들기는 앞 스텝 코드까지 고친다 → 그것을 Codex가 했고 검수도 Codex면 묶음 모두가 임시 통과(Claude가 다시 본다). */
const groupInfo = (st, reviewer) => Object.fromEntries((reviewer === "merged" || reviewer === "gathered" ? [] : st.group ?? []).filter((id) => id !== st.step && st.stepInfo?.[id]?.provisional)
  .map((id) => { const { provisional, ...info } = st.stepInfo[id]; return [id, { ...info, reviewer, gathered: true, ...(provisionalPass(info, reviewer) || (((st.retries ?? 0) > 0 || (st.attempt ?? 1) > 1) && provisionalPass(st, reviewer)) ? { provisional } : {}) }]; }));
/** 이 스텝 통과를 더한 stepInfo. */
const passInfo = (st, id, reviewer, appLimit) => ({ ...(st.stepInfo ?? {}), ...groupInfo(st, reviewer), [id]: { ...(reviewer === "gathered" ? { lines: st.gather?.lines } : {}), reviewer, retries: st.retries ?? 0, ...(st.impl ? { impl: st.impl } : {}), ...(provisionalPass(st, reviewer) ? { provisional: true } : {}), ...(appLimit ? { appLimit: true } : {}) } });

/**
 * 2.258.0 [시간]: main으로 연 스텝 PR(한 단계 계획)이 통과했다. 그대로 main에 합치고 계획을 끝낸다(one-pr.mjs에 까닭).
 * 조건이 다르거나 GitHub이 거절하면 대상을 통합 갈래로 돌린 PR을 돌려준다 — 부른 쪽(onPass)이 예전 길로 간다. 다 처리했으면 null.
 * 상태를 미리 바꾸지 않는다: 합친 뒤 끊기면 '검수 중인데 합쳐진 PR'이라 순찰 R14가 다시 여기로 와서 끝낸다.
 */
async function landOnMain(run, pr, judged, { appLimit = false, sure = false } = {}) {
  const st = run.state, step = run.plan.steps.find((s) => s.id === st.step), head = pr.head.sha, wasMerged = !!pr.merged_at;
  if (wasMerged && !coversPlan(run.plan.steps, st)) return pr;   // 그새 계획에 단계가 늘어남 → 통과만 적고 다음 단계로
  // 이미 합쳐졌는데 부른 쪽이 판정을 모르면(merged) 합쳐진 커밋에 남은 판정과 CI를 읽는다. 아직 모르면(null) '확인 못 함'으로 끝내지 않고 순찰(R14)에 맡긴다.
  // sure: 부른 쪽이 방금 읽었고 미룰 수 없음(취소)
  const reviewer = wasMerged && judged === "merged" && !sure ? await mergedReviewer(run, pr) : judged;
  if (!reviewer) return void log(`PR #${pr.number} already in main but its checks or reviews can't be judged yet -> next patrol`);
  const passed = { ...(st.passed ?? {}), [step.id]: pr.number }, stepInfo = passInfo(st, step.id, reviewer, appLimit);
  // 누가 합쳤나와 통과를 확인했나는 따로다: 엔진이 합친 뒤 지적이 나올 수도 있고, 통과한 PR을 사람이 합칠 수도 있다
  const landed = { by: wasMerged ? await whoMerged(pr) : "engine", known: reviewer !== "merged", provisional: Object.values(stepInfo).some((i) => i.provisional) };
  // 이미 합쳐졌으면 main과 견줄 것이 없으니 합치기 전 main(PR의 base)과 견준다
  const rep = await finalReportFor({ ...run, state: { ...st, passed, stepInfo } }, head, { base: wasMerged ? pr.base.sha ?? "main" : "main", landed }).catch((e) => ({ why: `확인하지 못함: ${C.oneLine(e.message, 120)}` }));
  if (wasMerged) return finish();
  const live = await loadRun(run.n);
  if (live?.state?.status !== "reviewing" || live.state.pr !== pr.number) return void log(`PR #${pr.number}: run #${run.n} moved on (${live?.state?.status}) -> not merging`);
  if (heldByPerson(live)) return;   // 2.265.0: 판정하는 사이 멈춰 둠
  const why = rep.why ?? notToMain({
    on: onePrOn(env), whole: coversPlan(live.wholePlan?.steps, live.state), provisional: landed.provisional, autoMerge: rep.autoMerge, screenGate: rep.screenGate || (await screenGateNow(pr)), behind: rep.cmp.behind_by && (await testedWithMain(head)) ? 0 : rep.cmp.behind_by,
    leftBehind: await runBranchAhead(run.n, head), foreign: run.plan.steps.length > 1 ? (await foreignOnFinal(run, head)).length : 0, cancelling: C.hasLabel(live.issue, C.LABELS.cancel),
  });
  if (why) return leaveMain(why);
  try {
    await mergeToMain();
    // 합치기 직전에 다른 실행이 대상을 통합 갈래로 돌렸으면 거기에 들어갔다 → 완료가 아니라 예전 길(최종 PR)로
    const now = await gh().get(`/pulls/${pr.number}`);
    if (now.base?.ref !== "main") return { ...now, merged_at: now.merged_at ?? new Date().toISOString() };
  } catch (e) {
    const again = await gh().get(`/pulls/${pr.number}`);
    if (again.merged_at && again.base?.ref !== "main") return void log(`PR #${pr.number}: moved to the run branch and merged by a concurrent run -> it opens the final PR`);
    if (again.merged_at) return mergedMeanwhile(again);
    if (/already in progress/i.test(String(e.message ?? ""))) return void log(`PR #${pr.number}: merge already in progress elsewhere -> the patrol finishes it`);
    return again.head.sha !== head ? judgeAgain() : leaveMain(`GitHub 응답 ${e.status}`);
  }
  return finish();

  /** CI가 막 끝난 직후에는 GitHub이 필수 검사를 아직 안 끝난 것으로 볼 때가 있다(2.176.0) → 몇 초 간격으로 다시. 그래도 안 되면 예전 길로 간다. */
  async function mergeToMain() {
    for (let i = 0; ; i++) {
      try { return await gh().put(`/pulls/${pr.number}/merge`, { merge_method: "merge", sha: head, commit_title: `[orch] ${run.plan.goal} (#${pr.number})` }); }
      catch (e) { if (i >= LANE_MERGE_RETRIES || !C.requiredChecksPending(e)) throw e; }
      await new Promise((r) => setTimeout(r, Number(env.ORCH_READ_WAIT_MS ?? 3000)));
    }
  }
  /** 보고서와 완료 글은 main에 들어간 것을 확인한 뒤에만 쓴다 — 먼저 쓰면 그 뒤 멈춤·고치기·취소·예전 길마다 거둬야 한다. 끊기면 순찰이 여기로 다시 온다. */
  async function finish() {
    // 보고서를 못 만들었거나 못 달았으면 완료로 적지 않고 순찰에 맡긴다(완료된 계획은 다시 보지 않아 보고서와 위험 기록이 영영 없다). 미룰 수 없거나(취소) 합친 지 한 시간이 지났으면 없다고 적고 끝낸다
    const lost = rep.text ? await reportOnce(pr.number, rep.text).then(() => null, (e) => e.message) : rep.why;
    if (lost) log(`report on PR #${pr.number} not left: ${lost}`);
    if (lost && !sure && !(wasMerged && R.minutesSince(pr.merged_at) > 60)) return null;
    await dropRunBranch(run.n).catch((e) => log(`run branch of #${run.n} not deleted: ${e.message}`));
    const note = `${REVIEWER_TEXT[reviewer]}${appLimit ? ` · ${C.CODEX_APP_LIMIT_NOTE}` : ""}`;
    const pass = landed.known ? `🎉 전체 ${run.plan.steps.length}개 스텝 ${landed.provisional ? "임시 통과(Codex 구현·검수, 재검수 없이 합쳐짐)" : "통과"} (#${pr.number}, ${note} + CI 통과).` : `ℹ️ PR #${pr.number}이 검수와 CI를 통과했는지 확인하지 못했습니다.`;
    const end = { engine: landed.known ? "을 main에 바로 반영했습니다. 완료!" : "은 엔진이 main에 합쳤습니다. 완료로 마칩니다.", person: "은 사람이 main에 직접 합쳤습니다. 완료로 마칩니다." }[landed.by] ?? "이 이미 main에 들어가 있어 완료로 마칩니다.";
    const miss = lost ? `\n\n⚠️ 완공 보고서를 남기지 못했습니다(${C.oneLine(lost, 120)}).${rep.risk ? "" : " 확인이 필요한 변경인지도 보지 못했으니 PR의 바뀐 파일을 봐 주세요."}` : "";
    await finishRun(run, `${pass}\n\n🏁 PR #${pr.number}${end}${miss}`, { passed, stepInfo, finalPr: pr.number, risk: rep.risk?.level ?? null });
    return null;
  }
  /** 다른 실행이나 사람이 먼저 main에 합쳤다: 그 실행이 끝냈으면 그만두고, 아니면 합쳐진 커밋을 처음부터 다시 읽어 마무리한다(판정한 커밋과 다를 수 있다). */
  async function mergedMeanwhile(now) {
    if (await finishedElsewhere(run.n)) return void log(`PR #${pr.number}: merged and finished by a concurrent run`);
    return landOnMain(run, now, "merged");
  }
  /** 예전 길로: 대상을 통합 갈래로 돌린 PR. 돌리는 사이 main에 합쳐졌으면 끝내고, 새 커밋이 들어왔으면 그 커밋부터 다시 판정한다. */
  async function leaveMain(why) {
    const back = await backToRunBranch(run, pr, why);
    if (back?.merged_at && back.base?.ref === "main") return mergedMeanwhile(back);
    return back && back.head.sha !== head ? judgeAgain() : back;
  }
  async function judgeAgain() {
    log(`PR #${pr.number}: head moved after the verdict on ${head.slice(0, 7)} -> judging the new head`);
    await evaluatePR(pr.number);
    return null;
  }
}

/** 2.258.0: main에 들어간 이 PR을 누가 합쳤나(엔진의 합치기 글로 안다). 못 읽으면 null — 엔진도 사람도 단정하지 않는다. */
async function whoMerged(pr) {
  const c = pr.merge_commit_sha ? await gh().get(`/commits/${pr.merge_commit_sha}`).catch(() => null) : null;
  return c?.commit?.message ? (/^\[orch\] /.test(c.commit.message) ? "engine" : "person") : null;
}

const LANDED_REPORT = "<!-- orch-landed-report:v1 -->";
/** 2.258.0: 완공 보고서는 PR 댓글 하나. 끊겼다 이어 오거나 두 실행이 함께 마무리해도 두 번 달지 않고, 그새 판정이 바뀌었으면 그 댓글을 고친다. */
async function reportOnce(number, text) {
  const body = `${C.LOG_MARK}\n${LANDED_REPORT}\n${text}`;
  for (let i = 0; ; i++) {   // 잠깐의 오류로 순찰까지 미루지 않게 몇 번 다시. 앞의 요청이 실은 달렸을 수 있어 매번 다시 읽는다
    try {
      const mine = (await gh().all(`/issues/${number}/comments`)).find((c) => c.user?.login === OWNER && c.body?.includes(LANDED_REPORT));
      if (!mine) await gh().post(`/issues/${number}/comments`, { body });
      else if (mine.body.trim() !== body.trim()) await gh().patch(`/issues/comments/${mine.id}`, { body });   // 단 뒤 완료 저장 전에 끊기고 그새 지적이 왔으면, 보고서도 계획 Issue와 같은 판정을 말하게
      return;
    } catch (e) { if (i >= 2) throw e; }
    await new Promise((r) => setTimeout(r, Number(env.ORCH_READ_WAIT_MS ?? 3000)));
  }
}

/** 2.258.0: 진행 중이던 스텝 PR이 이미 main에 들어갔으면(사람이 합침) 취소할 것이 없다 → 완료로 마친다. 순찰(R14)은 합친 지 10분 뒤에야 보므로 그 전에 Issue를 닫으면 취소로 남았다. */
async function landedBeforeCancel(run) {
  const st = run.state;
  // st.pr이 최종 PR일 때(재검수·최종 수정 중)나 이미 통과로 적은 스텝은 스텝 기록을 덮지 않게 예전처럼 취소로 둔다
  if (!run.plan || isLaneRun(st) || !st.pr || st.pr === st.finalPr || st.passed?.[st.step] || !coversPlan(run.plan.steps, st)) return false;
  const pr = await gh().get(`/pulls/${st.pr}`, { allow404: true });
  if (!pr?.merged_at || pr.base?.ref !== "main") return false;
  await onPass(run, pr, (await mergedReviewer(run, pr)) ?? "merged", { sure: true });   // 닫힌 Issue는 순찰이 다시 보지 않으니 미루지 않는다
  await stopRunJobs(run.n);   // 돌던 고치기의 결과는 쓸 곳이 없다
  await setLabels(run.n, [], C.cancelDropLabels());
  return true;
}

/** 2.258.0: 통합 갈래에 이 커밋이 담지 않은 커밋이 몇 개인가. 갈래가 없으면 0. */
async function runBranchAhead(n, sha) {
  const cmp = await gh().get(`/compare/${sha}...${encodeURIComponent(C.runBranch(n))}`, { allow404: true });
  return cmp ? cmp.ahead_by : 0;
}

/**
 * 2.259.0: 이 커밋의 CI가 지금 main과 합친 상태로 돌았나(PR의 CI는 시작할 때의 main과 합친 코드를 본다). 모르면 false.
 * main이 바뀐 때는 GitHub의 갈래 기록(activity)으로 안다 — 커밋에 적힌 날짜는 만든 때라, 늦게 올린 옛 커밋을 먼저 있던 것으로 잘못 본다.
 */
async function testedWithMain(head) {
  const last = (await gh().get("/activity?ref=refs/heads/main&per_page=1").catch(() => null))?.[0], tip = (await gh().get("/git/ref/heads/main").catch(() => null))?.object?.sha;
  const runs = (await ro().get(`/actions/runs?event=pull_request&head_sha=${head}&per_page=100`).catch(() => null))?.workflow_runs ?? [];
  const moved = Date.parse(last?.timestamp ?? ""), first = Math.min(...runs.map((r) => Date.parse(r.created_at)));
  return !!tip && last?.after === tip && runs.length > 0 && Number.isFinite(moved) && Number.isFinite(first) && moved + 60_000 < first;   // 1분: 이벤트가 만들어지고 실행이 뜨는 사이
}

/** 2.259.0: main과 겹쳐 CI가 돌지 못한 스텝 PR을 닫고 통합 갈래로 새로 연다(대상만 바꾸면 CI가 시작되지 않는다). main과 겹친 것은 최종 PR에서 푼다. */
async function reopenOnRunBranch(run, pr) {
  const st = run.state;
  // 만든 뒤 저장 전에 끊겼거나 다른 실행이 먼저 열었으면 그 PR을 이어 쓴다(같은 갈래·대상으로 또 만들면 GitHub이 422로 거절)
  const open = (await gh().get(`/pulls?state=open&head=${encodeURIComponent(`${OWNER}:${pr.head.ref}`)}`)).find((p) => p.base?.ref === C.runBranch(run.n) && p.head?.ref === pr.head.ref);
  const next = open ?? await gh().post("/pulls", { title: pr.title, head: pr.head.ref, base: C.runBranch(run.n), body: pr.body.replace("`main`에 바로", `\`${C.runBranch(run.n)}\`에 자동으로`) });
  await save(run, { pr: next.number, reviewRequestedAt: now(), nudged: [], codexReviewFor: null, codexFallbackFor: null, codexFallbackWhy: null, claudeReviewFor: null },
    `↩️ PR #${pr.number}이 main과 겹쳐 CI가 돌지 않으므로, 같은 코드로 통합 갈래에 PR #${next.number}을 새로 엽니다 (Step ${st.step}).`);
  await gh().patch(`/pulls/${pr.number}`, { state: "closed" }).catch((e) => log(`close PR #${pr.number} failed: ${e.message}`));
  return evaluatePR(next.number);
}

/** 2.258.0: main으로 연 스텝 PR의 대상을 통합 갈래로 돌린다. 돌린(또는 그새 합쳐진) PR, 못 돌리면 멈추고 null. */
async function backToRunBranch(run, pr, why) {
  try { await gh().patch(`/pulls/${pr.number}`, { base: C.runBranch(run.n) }); }
  catch (e) {
    const now = await gh().get(`/pulls/${pr.number}`);
    if (now.merged_at) return now;
    await block(run, `스텝 PR #${pr.number}을 main에 바로 반영하지 못했고(${why}), 통합 갈래로 돌리지도 못했습니다 (GitHub 응답 ${e.status}).`, pr.html_url, "review");
    return null;
  }
  await save(run, { mainCi: { pr: pr.number, sha: pr.head.sha } }, `↩️ PR #${pr.number}을 main에 바로 반영하지 않고(${why}) 통합 갈래에 합친 뒤 최종 PR을 따로 엽니다.`);   // mainCi(2.270.0): 이 커밋의 CI는 main 대상으로 돌았다
  let fresh = await gh().get(`/pulls/${pr.number}`);   // GitHub이 새 대상과 합쳐지는지 다시 계산하는 몇 초를 기다린다
  for (let i = 0; i < 4 && fresh.mergeable === null; i++) {
    await new Promise((r) => setTimeout(r, Number(env.ORCH_READ_WAIT_MS ?? 3000)));
    fresh = await gh().get(`/pulls/${pr.number}`);
  }
  return fresh;
}

/** 2.258.0: 스텝 PR이 main에 바로 들어가 쓸 일이 없어진 통합 갈래를 지운다. main에 없는 커밋이 있으면 남긴다. */
async function dropRunBranch(n) {
  const branch = C.runBranch(n);
  if (!(await gh().get(`/git/ref/heads/${encodeURIComponent(branch)}`, { allow404: true }))) return;
  if ((await gh().get(`/compare/main...${encodeURIComponent(branch)}`)).ahead_by !== 0) return log(`run branch ${branch} has commits outside main -> kept`);
  await gh().del(`/git/refs/heads/${encodeURIComponent(branch)}`);
}

/** 합치기를 다른 실행이 먼저 했을 때: 그 실행이 완료까지 했나(잠깐 기다려 봄). */
async function finishedElsewhere(n) {
  for (let i = 0; i < 3; i++) {
    if ((await loadRun(n))?.state?.status === "done") return true;
    await new Promise((r) => setTimeout(r, Number(env.ORCH_READ_WAIT_MS ?? 5000)));
  }
  return false;
}

async function onPass(run, pr, reviewer = "codex", { appLimit = false, sure = false, appOnly = false } = {}) {
  await clearReviewHold(run);
  // 2.259.0: 모으려고 연 PR이 이미 합쳐져 있으면 어느 길(순찰·다시 시작·사람이 합침)로 왔든 '모음'이다. 'merged'로 적으면 뒤 스텝과 함께 검수받지 않고 최종 PR에서 CI·앱을 안 기다렸다(#1017 일곱 번째 검수)
  if (reviewer === "merged" && run.state.gather?.pr === pr.number) reviewer = "gathered";
  // 2.259.0: Codex 앱은 PR에 보이는 변경만 본다. 통합 갈래로 연 PR에는 앞서 모은 스텝의 코드가 없으니, 앱 판정만으로는 그 스텝들이 검수받은 것이 아니다(임시 통과로 남음)
  if (appOnly && run.state.group && pr.base?.ref !== "main") run = { ...run, plan: wholeOf(run), state: { ...run.state, group: null } };
  run = { ...run, plan: wholeOf(run) };   // 2.259.0: 여기부터는 원래 계획(제목·보고서)
  const reviewNote = `${REVIEWER_TEXT[reviewer]}${appLimit ? ` · ${C.CODEX_APP_LIMIT_NOTE}` : ""}`;
  const st = run.state;
  const step = run.plan.steps.find((s) => s.id === st.step);
  const wasMain = pr.base?.ref === "main";
  if (wasMain && !(pr = await landOnMain(run, pr, reviewer, { appLimit, sure }))) return;   // 2.258.0
  const moved = wasMain && pr.base?.ref !== "main";   // 방금 대상을 돌렸으면 GitHub이 잠깐 '대상이 바뀜'(405)이라 할 수 있다
  if (pr.merged_at) log(`PR #${pr.number} was already merged; recording the pass`);
  else try {
    await gh().put(`/pulls/${pr.number}/merge`, {
      merge_method: "squash",
      sha: pr.head.sha, // refuse if the head moved since we judged it
      commit_title: `[run #${run.n}] Step ${step.id}: ${step.title} (#${pr.number})`,
    });
  } catch (e) {
    let again = await gh().get(`/pulls/${pr.number}`);
    // 2.144.5: 동시에 진행한 다른 스텝이 막 통합 브랜치에 들어오면 GitHub이 405("Base branch was modified")를 준다.
    // 파일이 안 겹치면 잠깐 뒤 같은 커밋으로 다시 합치면 들어간다 — 전에는 곧바로 처음부터 다시 구현해 3분 20초를 날렸다(카나리 미리 시험 #906).
    if ((run.lane != null || moved || reviewer === "gathered") && e.status === 405 && !again.merged_at && again.mergeable !== false && !/already in progress/i.test(String(e.message ?? ""))) {
      for (let i = 0; i < LANE_MERGE_RETRIES && !again.merged_at && again.mergeable !== false; i++) {
        await new Promise((r) => setTimeout(r, Number(env.ORCH_READ_WAIT_MS ?? 3000)));
        try {
          await gh().put(`/pulls/${pr.number}/merge`, { merge_method: "squash", sha: pr.head.sha, commit_title: `[run #${run.n}] Step ${step.id}: ${step.title} (#${pr.number})` });
          again = { ...again, merged_at: new Date().toISOString(), retried: true };
          log(`PR #${pr.number} merged on retry ${i + 1} after 405`);
        } catch (e2) {
          again = await gh().get(`/pulls/${pr.number}`);
          if (e2.status !== 405) break;
        }
      }
    }
    const fresh = again.retried ? null : (await loadRun(run.n)).state;
    const handled = run.lane != null ? !fresh?.lanes?.[run.lane] : fresh?.step !== st.step;
    if (reviewer === "gathered" && !again.merged_at && /already in progress/i.test(String(e.message ?? ""))) return log(`PR #${pr.number}: merge already in progress elsewhere -> the patrol goes on`);
    if (again.merged_at && !again.retried && handled) return log(`PR #${pr.number} already merged and handled`);
    if (!again.merged_at) {
      // 2.23.0·2.100.10: 통합 브랜치의 새 변경과 겹치면(mergeable=false) 한 번 다시 구현한다 — 레인이든 한 스텝씩이든.
      if (again.mergeable === false || (run.lane != null && e.status === 405)) return redoConflict(run, pr, `합치기 거절 ${e.status}`);
      return block(run, `스텝 PR #${pr.number}을 통합 브랜치에 합치지 못했습니다 (GitHub 응답 ${e.status}: ${C.oneLine(apiErrorText(e), 160)}).`, pr.html_url, "work");
    }
    if (!again.retried) log(`PR #${pr.number} merged by a concurrent run; continuing`);
  }
  const passed = { ...(st.passed ?? {}), [step.id]: pr.number };
  // Codex built it and Codex reviewed it (Claude was limited): pass provisionally; Claude re-checks before main.
  // 2.185.0 검수 #877: 재개 때 이미 합쳐진 PR(reviewer merged)은 검수·CI 판정을 확인하지 않은 통과라 언제나 임시 통과 —
  // 최종 PR에서 Claude가 다시 검수한다(Codex 구현·검수 스텝의 임시 표시를 지우거나, 사람이 손으로 합친 PR이 검수 없이 들어가지 않게).
  const provisional = provisionalPass(st, reviewer);
  const stepInfo = passInfo(st, step.id, reviewer, appLimit);
  const total = run.plan.steps.length;
  // 2.259.0: 함께 검수한 스텝마다 통과인지 임시 통과인지 따로 적는다(Codex가 만든 스텝만 임시로 남을 수 있다)
  const judged = [...Object.keys(groupInfo(st, reviewer)).map(Number), step.id], said = (word, ids) => (ids.length ? [`Step ${ids.join("·")} ${word}`] : []);
  const passMark = reviewer === "gathered" ? `📦 Step ${step.id} 모음` : `✅ ${[...said("통과", judged.filter((id) => !stepInfo[id].provisional)), ...said("임시 통과", judged.filter((id) => stepInfo[id].provisional))].join(", ")}`;
  const passNote = reviewer === "gathered" ? reviewNote : reviewer === "merged"
    ? `${reviewNote}, 검수·CI 판정을 확인하지 않아 최종 반영 전 Claude 재검수`
    : `${reviewNote} + CI 통과${judged.some((id) => stepInfo[id].provisional) ? ", 임시 통과는 Codex 구현·검수라 최종 반영 전 Claude 재검수" : ""}`;

  if (run.lane != null) {
    return passLane(run, pr, step.id, stepInfo[step.id],
      `✅ Step ${step.id} ${provisional ? "임시 통과" : "통과"} (#${pr.number}, ${passNote})`);
  }

  if (step.id < total) {
    await save(run, { status: "implementing", step: step.id + 1, attempt: 1, retries: 0, pr: null, passed, stepInfo, group: null, gather: null, impl: null, requestedAt: now(), redispatchedAt: null, conflictRedo: 0, ...pinNow() },
      `${passMark} (#${pr.number}, ${passNote}) → Step ${step.id + 1} 구현 시작`);
    await dispatchWork(run, "implement");
    return;
  }

  // 2.259.1: 마지막 통과를 먼저 저장한다(동시 실행 계획의 schedule과 같게) — 최종 PR을 못 열거나 끊겨도 L2가 이어 가고, 계속 못 열면 멈춘다
  await save(run, { status: "implementing", pr: null, finalPr: null, impl: null, held: null, passed, stepInfo, group: null, gather: null, requestedAt: now(), redispatchedAt: null });
  return openFinal(run);
}

async function readPackageJson(ref) {
  const f = await gh().get(`/contents/package.json?ref=${encodeURIComponent(ref)}`, { allow404: true });
  if (!f?.content) return null;
  try {
    return JSON.parse(Buffer.from(f.content, "base64").toString("utf8"));
  } catch {
    return { __unparseable: true };
  }
}

/** 완공 보고서와 반영 조건(위험·화면 확인). branch: base(기본 main)와 견줄 갈래나 커밋. landed: 스텝 PR이 main에 바로 들어간 때 { by, known, provisional }(core.finalReport). */
async function finalReportFor(run, branch, { base = "main", landed = null } = {}) {
  const st = run.state;
  const plan = run.plan;
  const cmp = await gh().get(`/compare/${base}...${encodeURIComponent(branch)}`);
  const files = cmp.files ?? [];
  const deps = files.some((f) => f.filename === "package.json")
    ? C.depDiff(await readPackageJson(base), await readPackageJson(branch))
    : [];
  const risk = C.classifyRisk(files, deps);
  // 2.141.0 화면 시안 먼저: 화면 파일이 바뀌면 사용자가 사파리 사진을 보고 orch:screen-ok를 붙여야 반영(evaluateFinal).
  const screenGate = screenGateFiles(C.changedPaths(files), await readMainImpactMap(), await hasScreensOnMain()).length > 0 || null;
  // Auto mode (ORCH_AUTO): the owner delegated final approval, so every final PR merges itself after CI.
  const auto = SW().auto;
  const autoMerge = auto || (plan.auto_merge !== false && risk.level === "low");

  const steps = [];
  for (const s of plan.steps) {
    const prNum = st.passed?.[s.id];
    const prObj = prNum ? await gh().get(`/pulls/${prNum}`, { allow404: true }) : null;
    let { summary, unmet } = C.extractSummary(prObj?.body);
    if (!summary && prNum) {
      const prFiles = await gh().get(`/pulls/${prNum}/files?per_page=100`, { allow404: true });
      summary = C.filesSummary(prFiles);
    }
    const info = st.stepInfo?.[s.id] ?? {};
    // 2.100.1: 다시 계산하지 않고 실제 기록(스텝 PR 본문·수정 댓글)에서 읽는다 — 스위치·Codex 대체가 반영된 값.
    const prComments = prNum ? await gh().all(`/issues/${prNum}/comments`).catch(() => []) : [];
    const usedModel = C.usedModelOf(prObj?.body, prComments) || C.pickModel(plan, s.id, info.retries ?? 0).model;
    steps.push({ id: s.id, title: s.title, pr: prNum, summary, unmet, model: usedModel, ecc: C.eccCell(prObj?.body), reviewer: reviewerCell(info, landed), retries: info.retries ?? 0, waiting: !!info.provisional && C.UNJUDGED.includes(info.reviewer) });
  }
  return { cmp, risk, screenGate, auto, autoMerge, text: C.finalReport({ n: run.n, plan, steps, risk, autoMerge, auto, landed }) };
}

async function openFinal(run) {
  const st = run.state;
  const plan = run.plan;
  const branch = C.runBranch(run.n);
  const { cmp, risk, screenGate, auto, autoMerge, text } = await finalReportFor(run, branch);
  // 2.162.0: 마지막 스텝 PR 검사가 같은 코드로 전체 테스트를 통과했으면 본문에 표식 — 최종 PR 검사가 전체 테스트를 다시 돌리지 않는다(ci-reuse.mjs).
  const reuse = await finalCiReuse(run, cmp).catch((e) => (log(`run #${run.n}: final CI reuse check failed: ${e.message}`), null));
  if (reuse) log(`run #${run.n}: final CI reuse ${reuse.marker ? "on" : "off"} — ${reuse.why}`);
  const finalBody = [text, reuse?.marker ?? ""].filter(Boolean).join("\n\n");
  // 2.187.0 [버그] 이 run 갈래의 최종 PR이 이미 열려 있으면 다시 만들지 않고 본문만 새로 쓴다. 최종 PR을 만든 뒤 그 번호를 저장하기 전에
  // 다른 줄이 멈추거나 실행이 끊기면(재개·순찰 L2) openFinal이 다시 불리는데, GitHub은 같은 갈래 PR 만들기를 422로 거절해 run이 멈춘 채로
  // 남았다(재개할 때마다 같은 실패). 2.186.0 검수 전 자체 점검에서 찾음.
  const open = (await gh().all(`/pulls?state=open&base=main&head=${encodeURIComponent(`${OWNER}:${branch}`)}`).catch(() => []))
    .find((p) => p.head?.ref === branch && p.base?.ref === "main");
  const final = open
    ? await gh().patch(`/pulls/${open.number}`, { title: `[orch] ${plan.goal}`, body: finalBody })
    : await gh().post("/pulls", { title: `[orch] ${plan.goal}`, head: branch, base: "main", body: finalBody });
  if (open) log(`run #${run.n}: final PR #${open.number} already open — reused (body refreshed)`);

  const provisional = plan.steps.filter((s) => st.stepInfo?.[s.id]?.provisional).map((s) => s.id);
  // 2.100.4: 스텝 PR 밖에서 통합 브랜치에 들어온 커밋이 있으면 최종 PR 전체를 Claude가 다시 검수한 뒤에만 반영한다.
  const foreign = await foreignOnFinal(run, final.head?.sha ?? branch);
  const recheck = foreign.length ? plan.steps.map((s) => s.id) : provisional;
  if (recheck.length) {
    const why = [
      // 2.186.0: 임시 통과 이유를 스텝마다(재개 때 합쳐진 것은 Codex가 만든 게 아님)
      ...provisional.map((id) => `Step ${id}은 임시 통과(${C.provisionalReason(st.stepInfo?.[id])})라`),
      foreign.length ? `통합 브랜치에 엔진이 만들지 않은(검수받지 않은) 커밋 ${foreign.length}개(${C.shortShas(foreign)})가 있어` : "",
    ].filter(Boolean).join(", ");
    await save(run, { status: "rechecking", pr: final.number, finalPr: final.number, risk: risk.level, riskReasons: risk.reasons, autoMerge, recheck, retries: 0, impl: null, claudeReviewFor: null, foreignCheck: foreign.length ? true : null, screenGate },
      `🔎 전체 ${plan.steps.length}개 스텝${provisional.some((id) => C.UNJUDGED.includes(st.stepInfo?.[id]?.reviewer)) ? "을 만들었습니다" : " 통과"}. ${why}, 최종 PR #${final.number}을 반영하기 전에 Claude(Opus)가 ${foreign.length ? "최종 PR 전체를 " : ""}다시 검수합니다.`);
    return evaluateRecheck(await loadRun(run.n), final);
  }
  return afterFinal(run, final, { autoMerge, risk, auto, screenGate });
}

/**
 * 2.162.0: 최종 PR 머리 커밋(main...통합 갈래의 끝)이 통과한 스텝 PR의 합치기 커밋이면, 그 스텝 PR 검사의 판단 알림(orch-tests-needed)을
 * 읽어 전체 테스트를 같은 tree로 통과했는지 본다 → { marker, why }. 하나라도 모르면 marker "" (최종 PR 검사가 예전처럼 다 돎).
 */
async function finalCiReuse(run, cmp) {
  const head = cmp?.commits?.at(-1)?.sha;
  if (!head) return { marker: "", why: "최종 머리 커밋을 모름" };
  let stepPr = null;
  for (const n of passedPrNumbers(run.state?.passed)) {
    const q = await gh().get(`/pulls/${n}`, { allow404: true });
    if (q?.merge_commit_sha === head) { stepPr = q; break; }
  }
  if (!stepPr?.head?.sha) return { marker: "", why: "최종 머리 커밋이 스텝 합치기가 아님" };
  const finalTree = (await gh().get(`/commits/${head}`, { allow404: true }))?.commit?.tree?.sha ?? null;
  const runs = (await ro().all(`/commits/${stepPr.head.sha}/check-runs`)).filter((r) => (r.output?.annotations_count ?? 0) > 0 && r.app?.slug === "github-actions");
  let best = null;
  for (const r of runs) {
    const notice = noticeFrom(await ro().all(`/check-runs/${r.id}/annotations`).catch(() => []));
    if (notice && (!best || String(r.started_at ?? "") > String(best.run.started_at ?? ""))) best = { run: r, notice };
  }
  const v = stepCoversFinal({ notice: best?.notice ?? null, conclusion: best?.run?.conclusion ?? null, finalTree });
  return { marker: v.ok ? reuseMarker({ head, tree: finalTree, pr: stepPr.number }) : "", why: v.ok ? `${v.why} (#${stepPr.number})` : v.why };
}

/** Final PR is open and needs no more review: auto-merge path or owner approval. */
async function afterFinal(run, final, { autoMerge, risk, auto = SW().auto, screenGate = run.state?.screenGate ?? null }) {
  const plan = run.plan;
  if (autoMerge) {
    const why = auto && (risk.level !== "low" || plan.auto_merge === false)
      ? `자동 모드 → 확인 필요 항목(${risk.reasons.map((r) => r.reason).join(", ") || "auto_merge: false"})도 완공 보고서에 남기고 자동 반영`
      : "위험 낮음";
    await save(run, { status: "finalizing", pr: null, finalPr: final.number, risk: risk.level, screenGate },
      `🎉 전체 ${plan.steps.length}개 스텝 통과. ${why} → 최종 PR #${final.number}의 CI가 통과하면 자동 반영합니다.`);
    await prewriteNext(run.n);   // 마지막 스텝 둘이 같이 돌다 끝났거나 앞서 못 불렀을 때
    // 2.115.0: 같은 코드의 스텝 CI로 바로 반영할 수 있는지 지금 본다(안 되면 최종 PR CI 완료 이벤트가 다시 봄). 2.120.0: 스텝 여럿도.
    if (plan.steps.length >= 1) {
      const fresh = await gh().get(`/pulls/${final.number}`, { allow404: true });
      if (fresh?.state === "open") await evaluateFinal(fresh, run.n, { waitChecks: true });
    }
    return;
  }
  const why = risk.reasons.length ? risk.reasons.map((r) => r.reason).join(", ") : "auto_merge: false";
  await save(run, { status: "awaiting_merge", pr: null, finalPr: final.number, risk: risk.level, screenGate },
    `🟡 전체 ${plan.steps.length}개 스텝 통과. **확인 필요** (${why}) → 최종 PR #${final.number}의 완공 보고서를 보고 반영해 주세요 (PR의 Merge 버튼).`);
}

/**
 * Claude re-check of provisional (Codex-built + Codex-reviewed) steps on the final PR. Waits while Claude is still
 * usage-limited; FAIL goes through the normal fix loop on the run branch (max_retries), PASS continues to merge.
 */
async function evaluateRecheck(run, pr, { reviewRunFailed = false, reviewRunAt = null } = {}) {
  if (heldByPerson(run)) return;
  await clearLiftedLimit(run);   // 2.175.0
  const sw = SW();
  const head = pr.head.sha;
  // 2.214.0: 이미 부른 재검수의 판정은 한도와 상관없이 먼저 읽는다(한도로 끝났으면 계획에 적고 대기)
  const comments = run.state.claudeReviewFor === head ? await gh().all(`/issues/${pr.number}/comments`) : [];
  await noteClaudeReviewLimit(run, comments, head);
  const st = run.state;
  if (C.claudeLimited(st) && st.claudeReviewFor !== head) {
    return noteLimitHold(run, "recheck", `⏸️ Claude 재검수 대기: ${C.kst(st.claudeLimitedUntil)}에 Claude 한도가 풀리면 바로 재검수합니다.`);
  }
  const gate = C.gateReason(sw) ?? (sw.opus ? null : "Opus OFF (재검수는 Claude Opus가 함)");
  if (gate) return holdWork(run, "recheck", gate);
  await releaseHold(run);
  const cr = claudeVerdictFor(st, comments, head);
  if (cr.result === "none") {
    if (reviewRunFailed && st.claudeReviewFor === head && !staleFailure(st, reviewRunAt)) {
      if (await retryClaudeReview(run, pr, "recheck")) return;
      return block(run, "Claude 재검수 워크플로가 판정 없이 실패했습니다.", pr.html_url, "review");
    }
    if (st.claudeReviewFor !== head) {
      await dispatchReviewOnce(run, pr, { asked: askedFor("claudeReviewFor"), patch: { claudeReviewFor: head }, undo: { claudeReviewFor: null },
        line: `🔁 Claude(Opus) 재검수를 요청했습니다 (최종 PR #${pr.number}).` });
    }
    return;
  }
  if (cr.result === "error") {
    if (await retryClaudeReview(run, pr, "recheck")) return;
    if (!C.unfinishedError(cr)) return block(run, "Claude 재검수가 판정을 내지 못했습니다.", cr.url ?? pr.html_url, "review");
    // 2.99.0: 두 번 다 끝나기 전에 멈춤 → 아래 FAIL과 같이 수정 라운드.
  }
  if (cr.result === "pass") {
    const info = { ...(st.stepInfo ?? {}) };
    // 2.100.4: 엔진 밖 커밋 때문에 모든 스텝을 다시 본 경우엔 임시 통과였던 스텝만 검수자 표시를 바꾼다(나머지 스텝의 원래 검수 기록 유지).
    // 2.188.0 검수 #881: 원래 검수자(merged·codex)를 recheckedFrom으로 남긴다 — 속도 기록이 판정 없이 합쳐진 스텝을 Codex 한도 대체로 세지 않게.
    for (const id of st.recheck ?? []) if (!st.foreignCheck || info[id]?.provisional) info[id] = { ...info[id], provisional: false, reviewer: "claude", ...(info[id]?.provisional ? { recheckedFrom: info[id].reviewer ?? null } : {}) };
    // reviewedHead: 이 커밋까지는 Claude가 최종 PR 전체를 보고 통과시켰다 → 반영 직전 '엔진 밖 커밋' 확인에서 뺀다.
    await save(run, { recheck: null, stepInfo: info, pr: null, finalReviewFix: null, foreignCheck: null, reviewedHead: head },
      st.foreignCheck ? `✅ Claude 재검수 PASS (엔진 밖 커밋을 포함한 최종 PR 전체).` : `✅ Claude 재검수 PASS (Step ${(st.recheck ?? []).join(", ")}).`);
    const fresh = await loadRun(run.n);
    await afterFinal(fresh, pr, { autoMerge: st.autoMerge !== false, risk: { level: st.risk ?? "low", reasons: st.riskReasons ?? [] } });
    if (st.autoMerge !== false) return evaluateFinal(await gh().get(`/pulls/${pr.number}`), run.n);
    return;
  }
  const max = run.plan.max_retries;
  if ((st.retries ?? 0) >= max) return block(run, `Claude 재검수 ${st.retries + 1}회 연속 FAIL`, pr.html_url, "review");
  // 2.100.4: 엔진 밖 커밋 재검수의 FAIL은(2.259.0: 모은 스텝이 있던 계획도) 앞 스텝 코드일 수 있다 → run 전체가 범위인 수정 지시(finalReviewFix)로 고치고, 다시 볼 때도 모든 스텝을 본다
  const whole = st.foreignCheck || everGathered(st.stepInfo) ? { finalReviewFix: true, recheck: run.plan.steps.map((s) => s.id) } : {};
  await save(run, { status: "fixing", retries: (st.retries ?? 0) + 1, fixFrom: head, requestedAt: now(), ...whole, ...SCREEN_ASK_RESET },
    `🔁 Claude 재검수 FAIL → run 브랜치에서 수정합니다 (${(st.retries ?? 0) + 1}/${max}).`);
  await dispatchWork(run, "fix");
}

/** Final PR (run branch -> main) of a low-risk run: merge once its CI passes. */
/**
 * Final PR conflicts with main (another run landed first). GitHub runs no CI on a conflicted PR, so without this the
 * run waits forever. First time for a head: ask final-sync.yml to merge main in (it auto-resolves patch-note-only
 * conflicts). If that fails or nothing changes within 15 minutes, stop and ask the user.
 * @returns {Promise<boolean>} true when the caller must not proceed (conflict being handled or blocked)
 */
async function handleFinalConflict(run, pr) {
  const fresh = pr.mergeable === undefined ? await gh().get(`/pulls/${pr.number}`) : pr;
  // 2.189.0 검수 #882: 화면 확인 부탁이 있는 최종 PR은 충돌을 확인 때까지 남겨 두므로, GitHub이 아직 계산 중(null)이면 충돌 없음으로 보고
  // 합치러 가지 않는다(합치기 405로 멈췄음) — 다음 이벤트·순찰(R10)이 다시 본다.
  if (fresh.mergeable === null && run.state?.screenAskFp) { log(`final PR #${fresh.number}: mergeable not computed yet (screen ask pending) -> next evaluation`); return true; }
  if (fresh.mergeable !== false) return false;               // true = clean; null = GitHub still computing
  // 2.189.0: 화면 확인을 기다리는 동안은 main을 합치지 않는다 — 합칠 때마다 새 커밋·CI·사진·확인 부탁이 생겼고 main이 또 움직여
  // 다시 충돌했다(허브 #803: 확인을 기다린 약 21시간 동안 충돌 정리 31번). 확인이 붙으면 그 이벤트가 여기로 와서 한 번 합친다.
  if (run.state?.screenAskShot) await refreshAskPhotoLine(run);   // 기다리든 합치든 부탁 글의 사진 줄은 실제 결과로(검수 #882)
  if (await awaitingScreenOk(run, fresh)) {
    log(`final PR #${fresh.number}: conflicts with main but waiting for ${SCREEN_OK} on #${run.n} -> syncing after approval`);
    return true;
  }
  const st = run.state, head = fresh.head.sha;
  if (st.syncFor !== head) {
    await save(run, { syncFor: head, syncAt: now() },
      `🔀 최종 PR #${pr.number}이 main과 충돌합니다 (그사이 다른 작업이 반영됨). main을 합쳐 자동 정리를 시도합니다.`);
    // 2.179.0: main 합치기(기계 충돌 정리)는 run에 고정된 엔진이 아니라 지금 안정 엔진으로 돈다(엔진 입력을 안 넘김 → 부르는 쪽 기본값).
    // 결과는 최종 PR CI가 다시 보므로 계획의 일관성(2.16.0 고정의 이유)과 무관하고, 새 충돌 정리(2.112.0 테스트 더하기·2.177.0 생성 구간 한 줄)를
    // 오래 도는 run도 쓴다. 허브 #803(엔진 2.146.2에 고정)은 2.177.0이 나온 뒤에도 PM_HANDOFF 첫 줄 충돌을 못 풀어 AI 풀기를 되풀이했다.
    await ro().post(`/actions/workflows/final-sync.yml/dispatches`, { ref: "main", inputs: { issue: String(run.n), pr: String(pr.number) } });
    return true;
  }
  const comments = await ro().all(`/issues/${pr.number}/comments?per_page=100`);
  const failed = C.finalSyncResult(comments, head);
  if (failed?.ok === false || R.finalSyncOverdue(st.syncAt)) {
    const fileList = failed?.files ?? [];
    // 자동 모드: 한 head에 한 번, 보호 경로가 아닌 충돌이면 Claude가 main을 합쳐 직접 푼다(그 뒤 CI가 다시 판정).
    // package.json·lock 충돌은 claude-work의 의존성 설치가 Claude보다 먼저 깨지므로 넘기지 않는다.
    const manifest = fileList.some((f) => /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json)$/.test(f));
    if (SW().auto && fileList.length && !manifest && !C.touchesProtected(fileList).length && st.mergeFor !== head) {
      await save(run, { status: "fixing", requestedAt: now(), pr: fresh.number, mergeMain: true, mergeFor: head, mergeFrom: st.status, mergeFiles: fileList.slice(0, 30) },
        `🤝 최종 PR #${fresh.number}의 main 충돌(${fileList.join(", ")})을 Claude에게 맡겼습니다. 양쪽 변경을 살려 합친 뒤 CI가 통과하면 반영합니다.`);
      await dispatchWork(await loadRun(run.n), "fix");
      return true;
    }
    const files = fileList.length ? ` (${fileList.join(", ")})` : "";
    await block(run, `최종 PR이 main과 충돌해 자동 정리하지 못했습니다${files}. 충돌을 풀고 orch:go를 다시 붙여 주세요.`, fresh.html_url, "final");
  }
  return true;
}

/** 아직 임시 통과(재검수를 받지 않음)인 스텝. */
const unreviewed = (run) => (run.plan?.steps ?? []).filter((s) => run.state?.stepInfo?.[s.id]?.provisional).map((s) => s.id);
/**
 * 2.259.0: 임시 통과가 남은 채로는 어떤 길로 왔든 반영하지 않고 Claude 재검수로 보낸다. 재검수 지적을 고치다 실패하면(새 커밋 없음·한도·중단 보고) 재검수 표시가 지워진 채
 * '최종' 자리에서 멈추고, 다시 시작하면 CI만 보고 합쳤다(#1017 검수 1).
 */
async function recheckLeft(run, pr) {
  const left = unreviewed(run), foreign = await foreignOnFinal(run, pr.head.sha);   // 멈춘 사이 사람이 넣은 커밋이 있으면 openFinal처럼 최종 PR 전체를 본다
  await save(run, { status: "rechecking", pr: pr.number, finalPr: pr.number, recheck: run.plan.steps.map((s) => s.id), foreignCheck: foreign.length ? true : null, retries: 0, claudeReviewFor: null, ...SCREEN_ASK_RESET },
    `🔎 Step ${left.join("·")}이 아직 임시 통과라, 최종 PR #${pr.number}을 반영하기 전에 Claude(Opus)가 전체를 다시 검수합니다.`);
  return evaluateRecheck(await loadRun(run.n), pr);
}

async function evaluateFinal(pr, n, opts = {}) {
  const run = await loadRun(n);
  if (heldByPerson(run)) return;
  if (await haltBrokenPlan(run)) return;   // 2.100.9
  const st = run?.state;
  if (st?.status === "rechecking" && st.finalPr === pr.number) return evaluateRecheck(run, pr, opts);
  if (!st || st.status !== "finalizing" || st.finalPr !== pr.number) return;
  if (await handleFinalConflict(run, pr)) return;
  if (unreviewed(run).length) return recheckLeft(run, pr);   // 2.259.0
  const finalChecks = await ro().all(`/commits/${pr.head.sha}/check-runs`);
  const ci = C.ciVerdict(finalChecks, SELF_CHECKS);
  log(`final PR #${pr.number}: ci=${ci.result} mergeable=${pr.mergeable}`);
  // 2.115.0: 스텝 1개 계획이면 같은 코드를 이미 통과한 스텝 PR CI를 쓰고, 최종 PR CI(시험장 4분 30초)를 기다리지 않는다.
  // 2.156.0: 검수 지적(지금 head의 FAIL)은 CI 결과를 기다리지 않고 바로 고친다 — 스텝 PR이 2.99.0부터 하던 것(core.decide)과 같은 규칙.
  // 어차피 수정 커밋에서 CI가 다시 돈다. 퀀트 #633: 지적 06:09:51 → CI 끝 06:17:17까지 7.7분, #612 4.3분을 그냥 기다렸다.
  // 자동 수정 1번을 이미 썼거나 엔진 밖 커밋이 있으면(전체 재검수 차례) 지금처럼 CI를 기다린 뒤 아래 순서대로 본다. 검수 PASS면 CI를 기다린다.
  if ((ci.result === "pending" || ci.result === "none") && (st.finalReviewFixes ?? 0) < 1) {
    const early = finalReviewFinding(await gh().all(`/issues/${pr.number}/comments`), pr.head.sha);
    if (early && !(await foreignOnFinal(run, pr.head.sha)).length) return startFinalReviewFix(run, pr, early, { ciPending: true });
  }
  let reused = null, photosSha = null, photosPr = null, early = false;
  // 2.143.3 한 단계 시안: 같은 코드(트리 같음·main 그대로·스텝 합치기뿐)면 스텝 PR이 찍은 사진으로 바로 확인을 묻는다.
  // 재사용으로 합치다 저장소 규칙에 거절된 head(ciReuseOff)는 최종 PR 자기 CI를 기다린다(2.115.0 스텝 CI 재사용과 같은 기준, #757 검수).
  const mock = isMockup(run.plan) && (ci.result === "pending" || ci.result === "none") && st.ciReuseOff !== pr.head.sha
    ? await mockupReuse(run, pr).catch((e) => (log(`final PR #${pr.number}: mockup photo reuse check failed: ${e.message}`), null)) : null;
  if (mock?.ok) {
    photosSha = mock.stepSha;
    photosPr = mock.stepPr ?? null;   // 2.153.0: 사진 갈래(orch-screens) 위치는 사진을 찍은 스텝 PR 번호
    reused = { ok: true, why: mock.why };   // 합치기가 거절되면 아래 catch가 ciReuseOff를 남기고 최종 CI를 기다린다·완료 글에 이유
    log(`final PR #${pr.number}: ${mock.why} -> not waiting for the same screens again`);
  } else if (ci.result === "pending" || ci.result === "none") {
    if (mock) log(`final PR #${pr.number}: mockup photos not reused (${mock.why})`);
    reused = st.ciReuseOff === pr.head.sha ? null
      : await stepCiReuse(run, pr, finalChecks, opts).catch((e) => (log(`final PR #${pr.number}: step CI reuse check failed: ${e.message}`), null));
    if (!reused?.ok) {
      if (reused) log(`final PR #${pr.number}: waiting for its own CI (${reused.why})`);
      return;
    }
    if (reused.stepSha) { photosSha = reused.stepSha; photosPr = reused.stepPr; early = true; }   // 2.270.0
    log(`final PR #${pr.number}: ${reused.why} -> not waiting for the same tests again`);
  }
  if (ci.result === "failure" && (await rerunInfraChecks(run, pr, finalChecks, "최종"))) return;   // 2.164.0 시간 초과·취소·설치 단계 실패만이면 한 번 다시
  if (ci.result === "failure") {
    const names = ci.failed.map((f) => f.name).join(", ");
    // 2.70.0: 자동 모드면 사람 대신 Claude가 run 브랜치에서 고치고(main을 먼저 합침), Claude 재검수를 거쳐야 반영한다.
    // 전에는 바로 'final' 중단이라 PM AI도 건너뛰어 사람이 올 때까지 멈췄다(Quant #363, 문서 한 줄 빠짐, 5일).
    if (C.finalCiFixable({ auto: SW().auto, state: st, head: pr.head.sha, failed: ci.failed })) {
      const k = (st.ciFixes ?? 0) + 1;
      await postCiLog(pr.number, pr.head.sha, finalChecks);   // 2.165.0 검사 기록(PR 댓글)
      await save(run, { status: "fixing", pr: pr.number, finalPr: pr.number, ciFix: true, ciFixFor: pr.head.sha, ciFixes: k, recheck: everGathered(st.stepInfo) ? run.plan.steps.map((s) => s.id) : [run.plan.steps.at(-1).id], fixFrom: pr.head.sha, requestedAt: now(), claudeReviewFor: null, ...SCREEN_ASK_RESET },
        `🔧 최종 PR #${pr.number}의 CI가 실패했습니다(${names}). main을 합쳐 Claude에게 원인 수정을 맡겼습니다 (${k}/${C.FINAL_CI_FIX_MAX}). 고친 뒤 Claude가 다시 검수하고, 통과해야 반영합니다.`);
      await dispatchWork(await loadRun(n), "fix");
      return;
    }
    const tried = st.ciFixes ? `, 자동 수정 ${st.ciFixes}번 뒤` : "";
    return block(run, `최종 PR CI 실패: ${names} (main과 합쳤을 때 문제${tried})`, pr.html_url, "final");
  }
  // 2.100.4: CI 통과만 보고 합치지 않는다 — 스텝 PR 밖에서 통합 브랜치에 들어온 커밋(사람 푸시 등)이 있으면 Claude가 최종 PR 전체를
  // 다시 검수하고 통과해야 반영한다. 시험장 #413: '전체 통과' 2초 뒤 들어온 커밋이 검수 없이 main에 반영돼 앞 스텝 변경을 덮었다.
  const foreign = await foreignOnFinal(run, pr.head.sha);
  if (foreign.length) {
    await save(run, { status: "rechecking", pr: pr.number, finalPr: pr.number, recheck: run.plan.steps.map((x) => x.id), foreignCheck: true, retries: 0, claudeReviewFor: null, ...SCREEN_ASK_RESET },
      `🔎 최종 PR #${pr.number}에 엔진이 만들지 않은(검수받지 않은) 커밋 ${foreign.length}개(${C.shortShas(foreign)})가 들어와, CI는 통과했지만 반영하지 않았습니다. Claude(Opus)가 최종 PR 전체를 다시 검수하고, 통과해야 반영합니다.`);
    return evaluateRecheck(await loadRun(n), pr);
  }
  // 2.93.0: CI만 보고 합치지 않는다. 최종 PR의 지금 head에 Codex 앱의 미해결 지적이나 엔진 검수(Codex 직접·Claude) FAIL이 있으면
  // 한 번은 run 브랜치에서 고치고(재검수 경로: 수정 → Claude 재검수 → 통과 뒤 여기로), 그 뒤에도 남으면 'final' 중단.
  // 전에는 Quant #460이 화면 숫자가 틀렸다는 실제 지적(P2)을 둔 채 CI 통과만으로 합쳐졌다.
  const finalComments = await gh().all(`/issues/${pr.number}/comments`);
  const finding = finalReviewFinding(finalComments, pr.head.sha);
  if (finding) {
    if ((st.finalReviewFixes ?? 0) >= 1) {
      return block(run, `최종 PR에 검수 지적이 남아 자동 반영하지 않았습니다 (${finding.who}, 자동 수정 1번 뒤). 지적을 보고 고친 뒤 orch:go를 다시 붙이거나 직접 반영해 주세요.`, finding.url ?? pr.html_url, "final");
    }
    return startFinalReviewFix(run, pr, finding);
  }
  // 2.93.2: Codex 앱이 최종 head를 아직 검수하는 중이면 그 판정을 기다린다(상한 TIMERS.codexAppWaitMin, 지나면 로그를 남기고 반영).
  // 시험장 #222: 앱 검수가 도는 중(10:42:02 표식)에 CI가 먼저 통과해 10:42:27에 합쳐졌고, 앱의 P2는 10:43:30에 왔다.
  // 앱이 끝나면 요약 댓글을 고치고(issue_comment edited) 그 이벤트가 여기로 다시 온다. 못 오면 순찰 R10이 다시 본다.
  // 2.106.0: 최종 PR의 커밋이 모두 이미 통과한 스텝 PR의 합치기 커밋이면(core.finalCoveredBySteps) 앱이 같은 변경을 다시 보는 것을
  // 기다리지 않는다 — 계획당 1.5~2분(speed-1218). main 합치기·충돌 풀기·최종 수정 등 스텝 밖 커밋이 있으면 지금처럼 기다린다.
  // 앱이 이미 남긴 지적(finalReviewFinding)은 위에서 그대로 본다.
  const app = await finalAppRunning(pr, finalComments, st);
  if (app.wait) {
    const covered = await finalStepCovered(run, pr.head.sha).catch((e) => (log(`final PR #${pr.number}: step coverage check failed: ${e.message}`), false));
    if (!covered) {
      log(`final PR #${pr.number}: CI passed but the Codex app review is running (${app.why}, since ${app.since}) -> waiting up to ${R.TIMERS.codexAppWaitMin} min`);
      return;
    }
    log(`final PR #${pr.number}: every commit is a step PR that already passed review -> not waiting for the Codex app re-review (${app.why})`);
  }
  if (app.ranOut) log(`final PR #${pr.number}: Codex app review not finished after ${R.TIMERS.codexAppWaitMin} min (${app.why}); merging on CI`);
  // 2.141.0 화면 시안 먼저: 자동 모드여도 사용자가 사진을 보고 계획 Issue에 orch:screen-ok를 붙여야 반영한다.
  // 수정 커밋(CI 고침·검수 지적 고침)이 화면 파일을 처음 더했을 수 있어, 처음 정한 값이 없으면 지금 PR 파일로 다시 본다(2.141.0 검수 지적).
  const gateNow = st.screenGate || (await screenGateNow(pr));
  if (gateNow === null) return log(`final PR #${pr.number}: cannot tell if screens changed -> not merging now, the patrol looks again`);
  if (gateNow && !(await screenOkFor(run.n, pr, st))) {
    const same = await samePhotosPass(run, pr, photosSha, photosPr, early);
    if (same === "wait") return;
    if (!same) return askScreen(run, pr, photosSha, photosPr, early);
  }
  if (heldByPerson(await loadRun(n))) return;   // 2.265.0: 판정하는 사이 멈춰 둠 — main에 합치는 것은 되돌리기 어려워 직전에 다시 본다
  try {
    await gh().put(`/pulls/${pr.number}/merge`, {
      merge_method: "merge",
      sha: pr.head.sha,
      commit_title: `[orch] ${run.plan.goal} (#${pr.number})`,
    });
  } catch (e) {
    // 2.115.0: 스텝 CI를 쓴 합치기를 저장소 규칙(필수 검사)이 막으면 멈추지 않고, 이 head는 최종 PR CI를 기다린다.
    if (reused && !(e.status === 405 && /already in progress/i.test(String(e.message ?? "")))) {
      log(`final PR #${pr.number}: merge on the step's CI refused (${e.status}) -> waiting for the final PR's own CI`);
      await save(run, { ciReuseOff: pr.head.sha });
      return;
    }
    // 2.26.1: 같은 PR을 다른 실행이 합치는 중이면 GitHub이 405 "Merge already in progress"를 준다. 바로 막으면 ⛔ 뒤에 🏁가 오는
    // 거짓 경보가 된다(7일 5건). 잠깐 다시 확인하고, 아직이면 막지 않고 다음 이벤트(CI 완료·순찰)가 다시 본다.
    const busy = e.status === 405 && /already in progress/i.test(String(e.message ?? ""));
    let again = await gh().get(`/pulls/${pr.number}`);
    for (let i = 0; busy && !again.merged_at && i < 3; i++) {
      await new Promise((r) => setTimeout(r, Number(env.ORCH_READ_WAIT_MS ?? 5000)));
      again = await gh().get(`/pulls/${pr.number}`);
    }
    if (!again.merged_at) {
      if (busy) { log(`final PR #${pr.number}: merge already in progress elsewhere — not blocking, next event re-checks`); return; }
      // 2.176.0 [버그]: 저장소 규칙의 필수 검사가 아직 안 끝났다는 거절(core.requiredChecksPending)은 멈추지 않고 기다린다.
      // 그 검사가 끝나면 CI 이벤트가, 놓치면 순찰 R10이 다시 합친다. 12-23 ai-teaching #317: 보이는 검사가 다 통과한 9초 뒤 합치려다
      // '필수 검사 4개 중 1개 아직(expected)'으로 405 → 중단. 몇 분 뒤 PR은 깨끗했는데 사람이 orch:go를 붙일 때까지 멈춰 있었다.
      if (C.requiredChecksPending(e)) { log(`final PR #${pr.number}: required checks not finished yet (${e.status}) — not blocking, next CI event re-checks`); return; }
      return block(run, `최종 PR 자동 반영 실패 (${e.status}): ${C.oneLine(e.message, 200)}`, pr.html_url, "final");
    }
    // 2.100.8: 다른 실행(순찰·같은 PR 이벤트, 서로 다른 concurrency 그룹)이 먼저 합쳤다. 그 실행이 곧 완료 처리하니 잠깐 기다려
    // 완료됐으면 그만둔다. 전에는 둘 다 완료 처리해 '🏁 완료!' 두 번 + 다음 계획 호출 두 번(시험장 #496, 12-13 12:49:36·12:49:40).
    // 끝내 완료가 안 되면(사람이 직접 합침 등) 여기서 완료 처리한다.
    if (await finishedElsewhere(n)) return log(`final PR #${pr.number}: merged and finished by a concurrent run`);
  }
  const ciWord = reused ? "같은 코드의 스텝 CI 통과" : "CI 통과";
  const how = st.risk && st.risk !== "low" ? `자동 모드, ${ciWord}` : `위험 낮음, ${ciWord}`;
  await finishRun(run, `🏁 최종 PR #${pr.number}을 main에 자동 반영했습니다 (${how}). 완료!`);
}

/**
 * 2.93.0: 최종 PR 검수 지적을 run 브랜치에서 한 번 고친다. 지적은 앞 스텝 코드일 수 있어 run 전체를 범위로 고치고
 * (finalReviewFix → prepare의 전용 지시), 재검수도 모든 스텝을 본다. 2.156.0: ciPending이면 CI가 끝나기 전에 바로(evaluateFinal).
 */
async function startFinalReviewFix(run, pr, finding, { ciPending = false } = {}) {
  const why = ciPending ? "CI 결과를 기다리지 않고 바로 고칩니다" : "CI가 통과했지만 반영하지 않았습니다";
  await save(run, { status: "fixing", pr: pr.number, finalPr: pr.number, finalReviewFix: true, recheck: run.plan.steps.map((x) => x.id), retries: 1, fixFrom: pr.head.sha, requestedAt: now(), claudeReviewFor: null, finalReviewFixes: 1, ...SCREEN_ASK_RESET },
    `🔧 최종 PR #${pr.number}에 ${finding.who}이 있어 ${why}. run 브랜치에서 Claude에게 수정을 맡겼습니다 (1/1). 고친 뒤 Claude가 다시 검수하고, 통과해야 반영합니다.`);
  await dispatchWork(await loadRun(run.n), "fix");
}

/**
 * 2.100.4: 최종 PR(main...head)의 커밋 중 엔진이 만들지 않은 것(core.foreignCommits). 스텝 PR 합치기 커밋은 PR의 merge_commit_sha로
 * 확인하고, 이미 Claude 재검수를 받은 커밋(reviewedHead까지)은 뺀다.
 */
async function foreignOnFinal(run, head) {
  const st = run.state ?? {};
  const commits = await compareCommits(head);
  if (!commits.length) return [];
  const reviewed = st.reviewedHead ? (await compareCommits(st.reviewedHead)).map((c) => c.sha) : [];
  const stepShas = await stepMergeShas(run, commits);
  const foreign = C.foreignCommits(commits, { stepShas, reviewed });
  if (foreign.length) log(`final PR of run #${run.n}: commits made outside the engine: ${foreign.join(", ")}`);
  return foreign;
}

/** 2.100.4: 커밋 중 이 run의 통과한 스텝 PR 합치기 커밋(PR의 merge_commit_sha와 같은 것)의 sha. */
async function stepMergeShas(run, commits) {
  const passedPrs = Object.values(run.state?.passed ?? {}).filter(Number.isFinite);
  const out = [];
  for (const c of commits) {
    const prNum = C.stepMergePr(c, run.n, passedPrs);
    if (!prNum) continue;
    const p = await gh().get(`/pulls/${prNum}`, { allow404: true });
    if (p?.merge_commit_sha === c.sha) out.push(c.sha);
  }
  return out;
}

/**
 * 2.115.0: 최종 PR CI 대신 스텝 PR CI를 써도 되는가(core.stepCiCovers). 최종 PR을 막 연 때는 검사가 아직 안 걸렸을 수 있어
 * waitChecks면 잠깐(ORCH_READ_WAIT_MS × 4) 걸리기를 기다린다.
 */
async function stepCiReuse(run, pr, finalChecks, { waitChecks = false } = {}) {
  const steps = run.plan?.steps ?? [];
  if (!steps.length) return C.stepCiCovers({ stepCount: 0 });
  // 2.259.0: 모아서 넣은 스텝은 CI 결과를 안 보고 합쳤고, 통합 갈래와 견준 마지막 스텝 CI는 그 스텝이 바꾼 파일을 보지 않는다(바뀐 파일만 보는 검사) → main과 견주는 최종 PR CI를 기다린다
  if (everGathered(run.state?.stepInfo)) return { ok: false, why: "검수·CI를 모아 받은 스텝이 있음" };
  let p = null, sameCode = false;
  if (steps.length === 1) {
    const stepPr = run.state?.passed?.[steps[0].id];
    p = Number.isFinite(stepPr) ? await gh().get(`/pulls/${stepPr}`, { allow404: true }) : null;
  } else {
    // 2.120.0: 스텝 여럿 — 최종 PR 맨 끝 커밋을 만든 스텝 PR을 찾아, 그 PR이 최종 코드와 같은 코드를 검사했는지 확인한다.
    for (const n of Object.values(run.state?.passed ?? {})) {
      if (!Number.isFinite(n)) continue;
      const q = await gh().get(`/pulls/${n}`, { allow404: true });
      if (q?.merge_commit_sha && q.merge_commit_sha === pr.head.sha) { p = q; break; }
    }
    if (!p?.head?.sha) return { ok: false, why: "최종 PR 맨 끝 커밋이 스텝 합치기가 아님" };
    const finalCommit = await gh().get(`/commits/${pr.head.sha}`, { allow404: true });
    const parent = finalCommit?.parents?.[0]?.sha;
    const stepCommit = await gh().get(`/commits/${p.head.sha}`, { allow404: true });
    const pc = parent ? await gh().get(`/compare/${parent}...${encodeURIComponent(p.head.sha)}`, { allow404: true }) : null;
    const same = C.lastStepSameCode({ finalHead: pr.head.sha, finalCommit, stepPr: p, stepCommit, behindParent: pc?.behind_by ?? null });
    if (!same.ok) return same;
    // 마지막 스텝 PR이 데이터 테스트를 건너뛰었으면(가벼운 검사), main 대상 최종 PR은 앞 스텝 파일까지 보고 전체를 돌 수 있다 → 기다림.
    const map = await readMainImpactMap();
    // 2.127.0: '데이터만 기준' 모드면 화면 경로 밖 코드도 가볍게 돌았을 수 있다(여기선 데이터 테스트가 불러 쓰는 목록을 못 만듦 → 모름).
    // 모르면 가볍게 돌았다고 보고 최종 PR 전체 검사를 기다린다(안전한 쪽).
    const files = C.changedPaths(pc?.files);
    const light = !map?.lightTestPaths?.length ? { full: true }
      // 2.130.0: 안 적은 저장소(자동)도 데이터만 기준으로 돌았을 수 있음. 단 데이터 테스트 위치(heavyTestPaths)가 없으면 자동은 늘 화면 경로 기준(목록을 못 만듦)이라 예전처럼 본다 — 기다림을 늘리지 않게.
      : (map.lightMode === "data-only" || (map.lightMode !== "allow" && map.heavyTestPaths?.length)) && files.length && !testsDecide({ changed: files, lightPaths: [...map.lightTestPaths, "**"], dataPaths: map.dataPaths ?? [], heavyGlobs: map.heavyTestPaths ?? [], event: "pull_request" }).full
        ? { full: false, why: "데이터만 기준(또는 자동) 모드에서 데이터를 안 건드림(가볍게 돌았을 수 있음)" }
        : testsDecide({ changed: files, lightPaths: map.lightTestPaths, dataPaths: map.dataPaths ?? [], event: "pull_request" });
    if (!light.full) return { ok: false, why: `마지막 스텝 PR은 가벼운 검사만 돎(${light.why}) — 최종 PR 전체 검사를 기다림` };
    sameCode = true;
  }
  if (!p?.head?.sha) return { ok: false, why: "스텝 PR을 못 읽음" };
  const cmp = await gh().get(`/compare/main...${encodeURIComponent(pr.head.sha)}`);
  const covered = await finalStepCovered(run, pr.head.sha);
  const stepChecks = await ro().all(`/commits/${p.head.sha}/check-runs`);
  // 2.270.0: 처음부터 main으로 연 PR(2.258.0)은 화면 검사도 이미 main 대상 범위로 돌았다 — 사진 확인 때문에 최종 PR을 따로 열어도 같은 검사를 또 기다리지 않는다.
  const onMain = steps.length === 1 && run.state?.mainCi?.pr === p.number && run.state.mainCi.sha === p.head.sha;
  // 사진을 물어야 하면(모를 때도) 그 PR의 사진이 다 올라온 뒤에만 쓴다. 사진은 CI보다 몇십 초 늦고, 먼저 물으면 '같으면 넘어감'이 빠지고 부탁 글이 다른 PR의 사진을 가리킨다(#1025 검수 둘).
  // 올라오면 screens-wake가, 못 깨우거나 빠진 사진이 있으면 최종 PR의 CI가 다시 판정한다. screensSameForAnyBase 저장소도 같다.
  const photos = onMain && (run.state.screenGate || (await screenGateNow(pr)) !== false);
  const screensSameBase = onMain ? !photos || photoStatus(await readShotIndex((q, o) => ro().get(q, o), p.number, p.head.sha)).ok
    : steps.length === 1 && (await readMainImpactMap())?.screensSameForAnyBase === true;
  const judge = (fin) => C.stepCiCovers({ stepCount: steps.length, sameCode, covered, behindBy: cmp.behind_by ?? null, stepChecks, finalChecks: fin, exclude: SELF_CHECKS, screensSameBase });
  let r = judge(finalChecks);
  // 다른 조건은 다 맞고 최종 PR 검사만 아직 안 걸렸을 때만 잠깐 기다린다.
  for (let i = 0; waitChecks && i < 4 && !r.ok && C.ciVerdict(finalChecks, SELF_CHECKS).result === "none" && r.why.startsWith("최종 PR에 검사가 아직"); i++) {
    await new Promise((res) => setTimeout(res, Number(env.ORCH_READ_WAIT_MS ?? 5000)));
    finalChecks = await ro().all(`/commits/${pr.head.sha}/check-runs`);
    r = judge(finalChecks);
  }
  return r.ok && photos ? { ...r, stepSha: p.head.sha, stepPr: p.number } : r;   // 사진도 그 PR이 찍은 것으로 바로 묻는다
}

/** 2.120.0: main의 docs/impact-map.json(없거나 못 읽으면 null = 나누지 않음, 언제나 전체). */
async function readMainImpactMap() {
  return mainImpactMap().catch(() => null);
}
/** 2.223.0: 없으면(404) null, 못 읽거나 깨졌으면 던진다 — '화면 아님'과 '모름'을 나눠야 하는 곳이 쓴다. */
async function mainImpactMap() {
  const f = await gh().get(`/contents/docs/impact-map.json?ref=main`, { allow404: true });
  return f?.content ? JSON.parse(Buffer.from(f.content, "base64").toString("utf8")) : null;
}

/** 2.141.0: 이 저장소 main에 화면 검사(scripts/screens/run.mjs)가 있나 — 없으면 사진을 찍을 수 없어 화면 시안 대상이 아니다. */
async function hasScreensOnMain() {
  const f = await gh().get(`/contents/scripts/screens/run.mjs?ref=main`, { allow404: true }).catch(() => null);
  return !!f?.sha;
}

/** 2.141.0: 지금 최종 PR의 파일 중 화면 파일(uiPaths)이 있나(화면 검사가 있는 저장소만). */
async function screenGateNow(pr) {
  // 2.223.0: 못 읽음을 '화면 아님'으로 보면 사용자가 사진을 안 본 화면이 합쳐진다 → null(모름, 부른 쪽이 이번엔 안 합침). 없음(404)은 그대로 false.
  try {
    if (!(await gh().get(`/contents/scripts/screens/run.mjs?ref=main`, { allow404: true }))?.sha) return false;
    const impact = await mainImpactMap();
    return screenFilesIn(await gh().all(`/pulls/${pr.number}/files`), { impact, hasScreens: true, fileCount: pr.changed_files }).length > 0;
  } catch (e) { log(`final PR #${pr.number}: screen files read failed: ${e.message}`); return null; }
}

/** 2.141.0: 소유자가 최종 PR 마지막 커밋 뒤에 계획 Issue에 orch:screen-ok를 붙였나. */
async function screenOkFor(n, pr, st = null) {
  const c = await gh().get(`/commits/${pr.head.sha}`, { allow404: true }).catch(() => null);
  const headDate = c?.commit?.committer?.date ?? c?.commit?.author?.date ?? null;
  // 2.189.0: 확인 부탁 뒤 들어온 커밋이 main 합치기뿐(이 계획의 PR 파일 내용이 그대로)이면 그 부탁 시각부터 센다.
  // 사진이 빠진 부탁이면 그 시각부터 세지 않는다(검수 #882: 사진 없이 붙인 확인이 다시 찍은 뒤에도 유효했음).
  const fp = st?.screenAskFp ? await prFingerprint(pr) : null;
  const askFp = fp && fp === st.screenAskFp && (await askPhotos(st, n)) === "ok" ? st.screenAskFp : null;
  const sinceIso = screenApprovalSince({ headDate, fp, askFp, askAt: st?.screenAskAt ?? null });
  if (!sinceIso) return false;
  const events = await gh().all(`/issues/${n}/events`).catch(() => []);
  return screenApproved({ events, owner: OWNER, sinceIso });
}

/**
 * 2.189.0: 최종 PR의 화면 파일 지문(screenFingerprint, 화면 파일만). 못 읽으면 null(지문 비교 안 함 → 예전처럼 마지막 커밋 기준).
 * 2.223.0: 목록이 잘렸거나 화면 파일이 안 보이면(다시 읽어도 같음) 이 커밋에 묶인 값 `head-…` — 부탁 기록은 남고, 커밋이 바뀌면 다시 묻는다.
 */
async function prFingerprint(pr, prFiles = undefined) {
  const files = prFiles !== undefined ? prFiles : await gh().all(`/pulls/${pr.number}/files?per_page=100`).catch(() => null);
  const impact = await mainImpactMap().catch(() => undefined);   // null = 파일이 없음(다시 읽어도 같음), undefined = 이번에 못 읽음
  if (!files || impact === undefined) return null;
  return (!filesCut(files, pr.changed_files) && screenFingerprint(files, screenGateFiles(C.changedPaths(files), impact, true))) || `head-${pr.head.sha}`;
}

/**
 * 2.189.0: 지금 화면 내용에 대해 이미 확인을 부탁했고 아직 확인이 없나. 부탁 뒤 화면 파일이 바뀌었으면(고치기 커밋 등) 그 부탁은 지금
 * 내용의 것이 아니라 기다리지 않는다(검수: 옛 부탁만 보고 충돌한 채 영영 기다릴 수 있었음) — 예전처럼 합치고 새로 묻는다.
 */
async function awaitingScreenOk(run, pr) {
  const st = run.state;
  if (!st?.screenAskFp) return false;
  if ((await prFingerprint(pr)) !== st.screenAskFp) return false;
  const photos = await askPhotos(st, run.n);
  if (photos === "fail") return false;
  // 검수: 사진 묶음이 끝내 안 올라오면(올리는 중 그대로) 영영 기다렸다 — 정해진 시간이 지나면 예전처럼 합쳐 새 사진을 찍는다.
  if (photos !== "ok" && R.screenPhotosOverdue(st.screenAskAt)) return false;   // 2.189.0 검수 #882: 사진이 빠져 확인할 수 없으면 기다리지 않고 예전처럼(합치고 다시 찍어 묻기)
  if (await screenOkFor(run.n, pr, st)) return false;
  // 검수 #886: 부탁 뒤 엔진이 만들지 않은 커밋(사람·PM 푸시)이 들어왔으면 화면 파일이 그대로여도 기다리지 않는다 — 화면 밖 문구·목록을
  // 고친 커밋일 수 있다. 예전처럼 main을 합쳐 CI가 돌고, 엔진 밖 커밋 재검수(foreignOnFinal 갈래, 부탁 기록 지움) → 새 부탁으로 이어지게.
  // head가 부탁 때와 같으면 새 커밋이 없으니 보지 않는다(읽기 줄이기). 읽기가 실패하면 기다리지 않는다(예전 동작이 안전한 쪽).
  if (pr.head?.sha !== st.screenAskShot?.ask) {
    const foreign = await foreignOnFinal(run, pr.head.sha).catch((e) => { log(`screen wait: foreign check failed, not waiting: ${e.message}`); return null; });
    if (foreign === null || foreign.length) return false;
  }
  return true;
}

/**
 * 2.189.0: 마지막 확인 부탁의 사진 상태(photoStatus.state: ok·fail·pending). 부탁 기록이 없으면 null.
 * 검수 #885: 사진 갈래는 PR마다 최근 2묶음만 남겨(screens-publish KEEP_PER_PR) main 합치기가 두 번 이어지면 부탁 때 묶음이 지워진다.
 * 묶음이 없으면 부탁 글에 남은 사진 줄 표시(합치기 전에 refreshAskPhotoLine이 실제 결과로 고쳐 둠)를 읽는다.
 */
async function askPhotos(st, n = null) {
  const shot = st?.screenAskShot;
  if (!shot?.sha || !Number.isSafeInteger(shot.pr)) return null;
  const idx = photoStatus(await readShotIndex((p, o) => ro().get(p, o), shot.pr, shot.sha)).state ?? null;
  if (idx !== "pending" || !n) return idx;
  const comments = await gh().all(`/issues/${n}/comments`).catch(() => []);
  return askPhotoMark(C.trustedOnly(comments, OWNER), shot.ask ?? shot.sha) ?? idx;   // 엔진(소유자 토큰) 글만
}

/**
 * 2.189.0 검수 #882: 충돌로 확인을 기다리는 동안에도 마지막 부탁 글의 '사진 올리는 중' 줄을 실제 결과로 고친다 — 전에는 askScreen까지
 * 가지 못해 사진 실패 경고가 확인 대기 내내 묻혔다.
 */
async function refreshAskPhotoLine(run) {
  const shot = run.state?.screenAskShot;
  if (!shot?.sha) return;
  const comments = await gh().all(`/issues/${run.n}/comments`).catch(() => []);
  const mine = comments.find((c) => String(c?.body ?? "").includes(screenAskMark(shot.ask ?? shot.sha)));
  if (!mine) return;
  const body = refreshPhotoLine(mine.body, photoStatus(await readShotIndex((p, o) => ro().get(p, o), shot.pr, shot.sha)));
  if (body) await gh().patch(`/issues/comments/${mine.id}`, { body }).catch((e) => log(`photo line update on #${run.n} failed: ${e.message}`));
}

/** 2.141.0: 화면 시안 확인을 부탁한다(커밋당 한 번). 반영하지 않고 finalizing에 머문다 — 라벨이 붙으면 그 이벤트가 다시 판정. */
/** 2.143.3: main의 화면 테스트 폴더(scripts/screens/) 코드 글자 전체(새 주소가 이미 목록에 있는지). 못 읽으면 "". */
async function mainScreensText() {
  const list = await gh().get(`/contents/${SCREENS_LIST_DIR.replace(/\/$/, "")}?ref=main`, { allow404: true }).catch(() => null);
  const files = (Array.isArray(list) ? list : []).filter((f) => f.type === "file" && /\.(?:mjs|cjs|js|ts|json)$/.test(f.name)).slice(0, 30);
  const texts = await Promise.all(files.map((f) => gh().get(`/contents/${f.path}?ref=main`, { allow404: true }).then((c) => (c?.content ? Buffer.from(c.content, "base64").toString("utf8") : "")).catch(() => "")));
  return texts.join("\n");
}

/** 2.143.3: 한 단계 시안 — 스텝 PR 사진을 최종 PR에 써도 되나(mockupPhotoReuse). ok면 그 스텝 PR head(사진이 있는 커밋)도 돌려준다. */
async function mockupReuse(run, pr) {
  const steps = run.plan?.steps ?? [];
  const stepPr = steps.length === 1 ? run.state?.passed?.[steps[0].id] : null;
  const p = Number.isInteger(stepPr) ? await gh().get(`/pulls/${stepPr}`, { allow404: true }) : null;
  if (!p?.head?.sha) return { ok: false, why: steps.length === 1 ? "스텝 PR을 못 읽음" : `스텝 ${steps.length}개` };
  const [fc, sc, cmp, covered, stepChecks] = await Promise.all([
    gh().get(`/git/commits/${pr.head.sha}`, { allow404: true }),
    gh().get(`/git/commits/${p.head.sha}`, { allow404: true }),
    gh().get(`/compare/main...${encodeURIComponent(pr.head.sha)}`),
    finalStepCovered(run, pr.head.sha),
    ro().all(`/commits/${p.head.sha}/check-runs`),
  ]);
  const r = mockupPhotoReuse({ stepCount: steps.length, covered, behindBy: cmp?.behind_by ?? null, stepTree: sc?.tree?.sha ?? null, finalTree: fc?.tree?.sha ?? null, stepChecks, exclude: SELF_CHECKS });
  return { ...r, stepSha: p.head.sha, stepPr: p.number };
}

/** 2.189.0: 계획 최종 PR 확인 부탁의 '다시 확인' 안내 — 화면 파일 지문이 그대로면 main만 들여온 커밋에는 다시 묻지 않는다(PM PR은 예전 규칙). */
/**
 * 2.189.0 검수: 엔진이 최종 PR을 고치러 갈 때(CI 고침·검수 지적 고침·재검수 FAIL 고침·엔진 밖 커밋 재검수) 화면 확인 부탁 기록을 지운다 —
 * 화면 밖 코드(src/lib 등)만 고친 커밋도 화면을 바꿀 수 있어, 앞 확인을 그대로 쓰면 안 된다. main 합치기(충돌 정리)만 앞 확인을 이어 쓴다.
 */
const SCREEN_ASK_RESET = Object.freeze({ screenAskFp: null, screenAskAt: null, screenAskShot: null });

const PLAN_SCREEN_AGAIN = "화면 파일이 바뀐 커밋이 더 생기면 다시 확인이 필요합니다(main만 들여온 커밋은 앞 확인을 그대로 씁니다).";

async function askScreen(run, pr, photosSha = null, photosPr = null, early = false) {
  log(`final PR #${pr.number}: screen files changed -> waiting for the owner's ${SCREEN_OK} on #${run.n}`);
  const comments = await gh().all(`/issues/${run.n}/comments`).catch(() => []);
  // 2.183.1: 사진 묶음은 확인 부탁과 같은 때(또는 늦게) 올라온다 — 다시 평가할 때마다 읽어 pending 줄을 실제 결과로 고친다(검수 #872).
  const photos = photoStatus(await readShotIndex((p, o) => ro().get(p, o), photosSha ? photosPr : pr.number, photosSha ?? pr.head.sha));
  const step = screenAskStep({ comments, sha: pr.head.sha, photos, text: () => null });
  if (!step) return;
  if (step.patch) {
    await gh().patch(`/issues/comments/${step.patch.id}`, { body: step.patch.body }).catch((e) => log(`photo line update on #${run.n} failed: ${e.message}`));
    return;
  }
  const prFiles = await gh().all(`/pulls/${pr.number}/files?per_page=100`).catch(() => null);
  // 2.189.0: main만 들어온 새 커밋(지문 그대로)에는 다시 묻지 않는다 — 앞 부탁의 사진과 같은 화면이고, 확인은 그 부탁 시각부터 센다(screenOkFor).
  const fp = await prFingerprint(pr, prFiles);
  // 2.223.0: 이번에 못 읽었으면 묻지 않고 다음 순찰로 — 지문 없이 묻으면 부탁 기록이 안 남아 알림도 안 가고, 같은 커밋에는 다시 묻지도 않았다
  if (!fp) return log(`final PR #${pr.number}: screen files read failed -> asking on the next look`);
  // 2.189.0 검수 #882: 앞 부탁의 사진이 정상(ok)으로 확인된 때만 — 사진이 빠졌거나 아직이면 새 커밋 사진으로 다시 묻는다.
  if (fp && fp === run.state?.screenAskFp && (await askPhotos(run.state, run.n)) === "ok") return log(`final PR #${pr.number}: same screen files as the earlier screen ask (${fp}) with photos ok -> not asking again`);
  const ui = screenFilesIn(prFiles, { impact: await readMainImpactMap(), hasScreens: true, fileCount: pr.changed_files });
  for (const n of [run.n, pr.number]) await gh().post(`/issues/${n}/labels`, { labels: [SCREEN_REVIEW] }).catch((e) => log(`label ${SCREEN_REVIEW} on #${n} failed: ${e.message}`));
  await comment(run.n, screenAskText({ sha: pr.head.sha, files: ui.length ? ui : ["(지금 목록에는 화면 파일이 없음)"], where: `이 계획 Issue(#${run.n})`, repo: REPO, photosSha, pr: pr.number, photosPr, photos, again: fp.startsWith("head-") ? "커밋이 더 생기면 다시 확인이 필요합니다." : PLAN_SCREEN_AGAIN }));
  await save(run, { screenAskFp: fp, screenAskAt: now(), screenAskShot: { pr: photosSha ? photosPr : pr.number, sha: photosSha ?? pr.head.sha, ask: pr.head.sha, ...(early ? { early } : {}) } });
  // 2.198.0 [시간]: 이제 이 run은 사진 확인만 기다려 동시 실행 자리를 비우므로(C.waitingScreenOnly) 기다리던 계획을 바로 깨운다 — 다음 순찰(최대 20분)을 기다리지 않게(검수).
  // startWaiting 안에서(재개한 run이 바로 사진을 묻는 경우) 다시 부르면 그 바깥의 startedNow를 못 봐 상한을 넘을 수 있어 건너뛴다(바깥이 이어서 셈, 검수).
  if (SW().auto && !STARTING_WAITING) await startWaiting(null).catch((e) => log(`startWaiting after screen ask failed: ${e.message}`));
  // 2.198.0 [시간]: 사진 확인은 사람만 할 수 있다 — 허브 건강검진을 바로 불러 주인에게 알린다(health screenAsksOf). 실패는 기록만(다음 정기 점검이 알림).
  await tellHub(env.BOT_PAT, (m) => log(`screen ask: ${m}`));
}

/**
 * 2.217.0 사진이 main과 같으면 확인 없이 넘어감(사용자 12-23 "똑같으면 넘어가"): 최종 PR 사진 묶음과 고치기 전 main(합치는 기준 커밋)의
 * 사진 묶음(main/<커밋>, 엔진 screens-publish가 main push CI에서 올림)을 samePhotosVerdict로 비교해 같으면 true와 기록 댓글.
 * orch:screen-ok는 붙이지 않는다(사용자만). 하나라도 못 읽거나 다르면 false — 지금처럼 묻는다. 실패는 기록만 하고 false.
 */
async function samePhotosPass(run, pr, photosSha = null, photosPr = null, early = false) {
  // 2.270.0: 이 커밋을 먼저 연 PR의 사진으로 앞당겨(early) 물었으면, 최종 PR의 사진이 같게 나와도 말을 뒤집지 않고 확인을 기다린다. 사진 없이 먼저 묻는 화면 시안은 전처럼 늦게 온 사진이 같으면 넘어간다
  const shot = run.state?.screenAskShot;
  if (shot?.early && shot.ask === pr.head.sha) return false;
  try {
    const impact = await readMainImpactMap();
    const list = (await gh().all(`/pulls/${pr.number}/files?per_page=100`).catch(() => null)) ?? [];
    // 사진 없이도 '묻는다'가 정해지면 사진을 기다리지 않고 바로 부탁한다.
    const must = mustLook({ files: list, fileCount: pr.changed_files, impact });
    if (must) { log(`final PR #${pr.number}: photos not skipped (${must})`); return false; }
    const files = C.changedPaths(list);
    const cmp = await gh().get(`/compare/main...${pr.head.sha}`).catch(() => null);
    const baseSha = cmp?.merge_base_commit?.sha;
    if (!baseSha) return early && "wait";
    const get = (p, o) => ro().get(p, o);
    const head = await readShotIndex(get, photosSha ? photosPr : pr.number, photosSha ?? pr.head.sha);
    const base = await readShotIndex(get, 0, baseSha);
    if (early && !base) return "wait";   // 견줄 main 사진이 없으면 다른지 모른다 → 앞당겨 묻지 않고 최종 PR의 검사가 끝난 뒤 전처럼
    // 사진 묶음은 이 판정과 같은 CI 완료로 올라오기 시작해 몇십 초 늦다. 비교할 main 묶음이 있으면 부탁부터 보내지 않고 잠깐 기다린다 —
    // screens-publish가 올린 뒤 이 PR을 다시 깨우고, 못 깨우면 순찰이 본다. samePhotosWaitMin이 지나도 없으면 지금처럼 묻는다.
    if (!head && base && !photosSha) {
      const w = run.state?.screenWait;
      if (w?.sha !== pr.head.sha) { await save(run, { screenWait: { sha: pr.head.sha, at: now() } }); log(`final PR #${pr.number}: waiting for the photo bundle`); return "wait"; }
      if (R.minutesSince(w.at) < R.TIMERS.samePhotosWaitMin) return "wait";
    }
    const v = samePhotosVerdict({ head, base, headSha: photosSha ?? pr.head.sha, baseSha, files: list, fileCount: pr.changed_files, impact });
    if (!v.ok) { log(`final PR #${pr.number}: photos not skipped (${v.why})`); return false; }
    // 2.270.0: 최종 PR의 검사가 도는 중에 앞당겨 보는 것은 '달라서 물어야 하는 때'뿐이다. 같으면 여기서 정하지 않고 그 검사가 끝난 뒤 전처럼 최종 PR의 사진으로 정한다(넘어간다고 적은 뒤 합치기가 거절되면 말이 뒤집힌다)
    if (early) { log(`final PR #${pr.number}: same photos so far -> deciding when its own checks finish`); return "wait"; }
    const sha = photosSha ?? pr.head.sha;
    const comments = await gh().all(`/issues/${run.n}/comments`).catch(() => []);
    if (!comments.some((c) => String(c.body ?? "").includes(samePhotosMark(sha)))) {
      const ui = screenGateFiles(files, impact, true);
      await comment(run.n, samePhotosText({ sha, baseSha, count: v.count, files: ui.length ? ui : files }));
      await save(run, { screenSame: { sha, base: baseSha, at: now(), count: v.count } });
    }
    // 앞서 사진을 기다리며 확인을 부탁했으면(사진이 늦게 올라옴) 확인 부탁 라벨을 거둬 건강검진이 더 알리지 않게 한다.
    for (const n of [run.n, pr.number]) await gh().del(`/issues/${n}/labels/${encodeURIComponent(SCREEN_REVIEW)}`).catch(() => {});
    log(`final PR #${pr.number}: ${v.why} (main ${baseSha.slice(0, 7)}) -> merging without ${SCREEN_OK}`);
    return true;
  } catch (e) {
    log(`final PR #${pr.number}: same-photo check failed: ${e.message}`);
    return false;
  }
}

/** 2.106.0: 최종 PR의 커밋이 모두 통과한 스텝 PR의 합치기 커밋인가(core.finalCoveredBySteps). 2.259.0: 모아 넣은 스텝은 자기 PR에서 CI·앱 검수를 받지 않아 아니다. */
async function finalStepCovered(run, head) {
  if (everGathered(run.state?.stepInfo)) return false;
  const commits = await compareCommits(head);
  return C.finalCoveredBySteps(commits, { stepShas: await stepMergeShas(run, commits) });
}

/**
 * 2.100.4: main...head의 커밋 전부(compare API는 한 번에 최대 250개 — 페이지를 끝까지 읽는다). 다 읽지 못했으면(total_commits보다 적음)
 * 알 수 없는 커밋 자리표시를 넣어 엔진 밖 커밋으로 세게 한다(놓치는 쪽보다 재검수 한 번이 안전).
 */
async function compareCommits(head) {
  const out = [];
  let total = 0;
  for (let page = 1; page <= 30; page++) {
    const r = await gh().get(`/compare/main...${encodeURIComponent(head)}?per_page=100&page=${page}`);
    const batch = r.commits ?? [];
    total = r.total_commits ?? total;
    out.push(...batch);
    if (batch.length < 100 || (total && out.length >= total)) break;
  }
  if (total > out.length) out.push({ sha: `unread-${total - out.length}`, commit: { committer: { name: "?" }, message: "(compare 목록을 다 읽지 못함)" } });
  return out;
}

/** 2.93.2: PR에 달린 반응(앱은 검수 중에만 👀를 단다). 읽기가 실패하면 반응 없음으로 본다(진행을 막지 않음). */
async function prReactions(n) {
  return ro().all(`/issues/${n}/reactions`).catch((e) => (log(`PR #${n}: reactions read failed: ${e.message}`), []));
}

/** 2.93.2: 최종 PR의 Codex 앱 검수가 도는 중인지(core.codexAppRunning). 읽기가 실패하면 그 신호는 없는 것으로 본다(반영을 막지 않음). */
async function finalAppRunning(pr, comments, st) {
  const reactions = await prReactions(pr.number);
  // 앱이 이 PR에 아직 아무것도 안 남겼고 PR이 막 열렸을 때만, 이 run의 마지막 스텝 PR을 앱이 검수했는지 본다(GET 1번).
  const fresh = R.minutesSince(pr.created_at) < R.TIMERS.codexAppWaitMin && !comments.some((c) => C.isTrustedCodex(c.user));
  const lastStepPr = Object.values(st?.passed ?? {}).filter(Number.isFinite).at(-1);
  const appActive = fresh && lastStepPr
    ? (await ro().all(`/issues/${lastStepPr}/comments`).catch(() => [])).some((c) => C.isTrustedCodex(c.user) && C.parseCodexState(c.body))
    : false;
  return C.codexAppRunning({ comments, reactions, head: pr.head.sha, prCreatedAt: pr.created_at ?? null, appActive });
}

/** 2.93.0: 최종 PR head에 남은 검수 지적 — Codex 앱의 미해결 지적, 또는 그 head의 최신 엔진 검수(Codex 직접·Claude)가 FAIL. 없으면 null. */
function finalReviewFinding(comments, head) {
  const app = C.codexVerdict(comments, head);
  if (app.result === "fail") return { who: "Codex 지적", url: app.url };
  const eng = C.claudeReviewVerdict(comments, head);
  if (eng.result === "fail") return { who: eng.reviewer === "codex" ? "Codex 검수 FAIL" : "Claude 검수 FAIL", url: eng.url };
  return null;
}

/** 2.248.0: 끝난 계획에 다음 후보를 따로 댓글로. 진행 기록(orch:log)이 아니다 — 후보 제목의 낱말(충돌·한도 등)이 속도·회고 집계에 섞이지 않게. */
async function tellNextUp(n) {
  const text = nextUpText(await readFound(ro()), await readAuto(ro()));
  if (text) await gh().post(`/issues/${n}/comments`, { body: text });
}
async function finishRun(run, line, patch = {}) {
  // 2.100.8: 같은 run을 다른 실행이 이미 완료 처리했으면 두 번 하지 않는다(완료 댓글·다음 계획 호출·대기 계획 시작이 겹침).
  const live = await gh().get(`/issues/${run.n}`).catch(() => null);
  if (live && C.readState(live.body, run.n)?.status === "done") return log(`run #${run.n} already finished by another run`);
  await save(run, { ...patch, status: "done" }, line);
  await closeDone(run);
}
/** 끝난 run의 라벨·닫기·다음 계획. orch:run은 맨 나중에 뗀다 — 중간에 끊기면 '끝났는데 orch:run이 붙은 계획'(열렸든 닫혔든)으로 남아 순찰 G12가 마저 한다(2.212.0). */
async function closeDone(run) {
  await setLabels(run.n, [C.LABELS.done], []);
  if (run.issue.state === "open") await gh().patch(`/issues/${run.n}`, { state: "closed", state_reason: "completed" });
  await setLabels(run.n, [], [C.LABELS.run]).catch((e) => log(`closeDone #${run.n}: ${C.LABELS.run} left for G12 — ${e.message}`));   // 기다리던 계획·다음 계획은 막지 않는다
  await tellNextUp(run.n).catch((e) => log(`run #${run.n}: 다음 후보를 적지 못함 (${e.message})`));   // 2.248.0: 상태·라벨·닫기가 끝난 뒤(순찰 G12가 마저 닫을 때도, 2.248.1) — 못 적어도 완료는 그대로
  await startWaiting(run.n).catch((e) => log(`startWaiting failed: ${e.message}`));
  await dispatchNextPlan("run 완료");
}

/** 진행 중인 run 상태만 돌려준다. 취소·완료된 상태는 '시작 전'과 같게 본다(2.15.1). */
const liveState = (st) => (st && !R.ENDED.includes(st.status) ? st : null);
/** 2.226.0: 시작·재개를 가르는 곳(startRun·startWaiting)이 함께 쓴다. 첫 단계를 정하기 전에 멈춘 계획(시안 규칙 어김·G13 상한)은 이어 갈 단계가 없어 '시작 전'과 같다. */
const begunState = (st) => { const l = liveState(st); return l?.status === "blocked" && l.step == null ? null : l; };

/** 2.221.0: 미리 쓴 계획의 앞 계획이 끝까지 못 갔으면 닫고 새로 쓰게 한다(없는 코드를 보고 쓴 계획). 닫았으면 true. */
async function dropPrewritten(run) {
  if (!prewritten(run.issue, run.plan) || run.state?.status) return false;
  if (run.issue.state !== "open") return true;   // 목록이 늦어 방금 닫은 계획이 다시 보임 — 할 일 없음
  for (const n of run.plan.after) {
    const why = baseLost(await gh().get(`/issues/${n}`, { allow404: true }));
    if (!why) continue;
    await comment(run.n, `🧹 앞 계획 #${n}이 끝나는 중일 때 미리 쓴 계획인데, #${n}이 ${why} 상태라 닫습니다. ${SW().auto ? "로드맵을 진행하는 프로젝트면 지금 코드로 다음 계획을 새로 씁니다." : "자동 모드를 켜면(로드맵을 진행하는 프로젝트) 다음 계획을 새로 씁니다."}`);
    await gh().patch(`/issues/${run.n}`, { state: "closed", state_reason: "not_planned" });
    await setLabels(run.n, [], [C.LABELS.wait, C.LABELS.go]);
    await dispatchNextPlan("미리 쓴 계획 닫음");
    return true;
  }
  return false;
}

/** plan.after 중 아직 끝나지 않은 Issue 번호. 닫혔거나 run이 완료·취소된 것은 끝난 것으로 본다(없는 번호도 막지 않음). */
async function pendingDeps(after) {
  const open = [];
  for (const d of after ?? []) {
    const r = await loadRun(d);
    if (!r || r.issue.state !== "open") continue;
    // 다시 orch:go를 받아 대기열(orch:wait)에 있는 계획은 저장된 상태가 취소·완료여도 아직 안 끝난 것으로 본다(2.15.1).
    const again = C.isWaitingRun(r.issue) || C.hasLabel(r.issue, C.LABELS.starting);
    if (!again && R.ENDED.includes(r.state?.status)) continue;
    open.push(d);
  }
  return open;
}

/** 방금 끝난 계획을 기다리던(orch:wait) 계획 중 선행 계획이 모두 끝난 것을 시작한다. */
let STARTING_WAITING = false;
async function startWaiting(doneN) {
  STARTING_WAITING = true;
  try { return await startWaitingInner(doneN); } finally { STARTING_WAITING = false; }
}
async function startWaitingInner(doneN) {
  // 2.25.0: 같은 이유 반복 알림(orch:alert)이 열려 있으면 자동 모드가 쓴 계획은 시작하지 않는다 — 닫히면 다음 순찰(G1)이 시작한다.
  // 사람이 쓴 계획·사람이 orch:go로 재개한 멈춘 run은 사람의 판단이라 그대로 둔다.
  const alert = openAlert(await gh().get(`/issues?labels=${encodeURIComponent(ALERT_LABEL)}&state=open&per_page=10`).catch(() => []));
  const waiting = await gh().get(`/issues?labels=${encodeURIComponent(C.LABELS.wait)}&state=open&per_page=50`).catch(() => []);
  let hold = null;   // 2.246.0 로드맵 일을 저절로 해도 되나(필요할 때 한 번만 읽음)
  // 닫다가 실패해도 뒤에 기다리는 시킨 계획은 계속 본다(이 계획은 순찰 G7·다음 순찰이 다시 봄)
  const drop = (w) => closeHeld(gh(), w.n).then(() => setLabels(w.n, [], [C.LABELS.wait])).catch((e) => log(`startWaiting #${w.n}: close failed (${e.message})`));
  const startedNow = [];   // 2.191.0: 이번에 시작한 run(라벨이 목록에 늦게 보일 수 있어 따로 셈)
  for (const is of [...(waiting ?? [])].sort((a, b) => a.number - b.number)) {
    if (is.pull_request) continue;
    const w = await loadRun(is.number);
    if (!w || !C.isWaitingRun(w.issue)) continue;   // 2.238.0: 목록을 읽은 뒤 취소됨(라벨을 뗌) — 취소 상태로 읽힌 계획을 '다시 orch:go'로 보고 시작하지 않게. orch:cancel 라벨은 보지 않음(옛 라벨일 수 있고, 방금 붙었으면 취소 실행이 진행 중인 것도 취소함)
    if (C.personHeld(w.issue)) continue;   // 2.265.0
    const ls = begunState(w.state);
    // 2.15.1: 취소된 뒤 다시 orch:go로 기다리던 계획도 시작한다. 2.23.5: 재개를 기다리던 멈춘 run도 같은 차례로 재개한다.
    if (!w?.plan || w.issue.state !== "open" || (ls && ls.status !== "blocked")) continue;
    // 2.246.0: 로드맵 일을 저절로 하지 않는 프로젝트(hold)면 자동 모드가 쓴 계획은 시작하지 않고 닫는다. 기다리는 이유(알림·앞 계획·차례)와 상관없이 가장 먼저 본다.
    // 시작 라벨을 붙일 때만 보면, 미리 써 두고 기다리던 계획이 앞 계획이 끝나는 순간 시작한다(12-24 퀀트 #771이 #766 뒤에서 그랬음).
    const own = !liveState(w.state) && selfWritten(w.issue);
    if (own) {
      hold ??= { auto: await readAuto(ro()) };
      if (hold.auto !== "on") {
        log(`startWaiting #${w.n} held: roadmap auto=${hold.auto}`);
        if (hold.auto === "hold" && ![C.LABELS.go, C.LABELS.starting].some((l) => C.hasLabel(w.issue, l))) await drop(w);   // 방금 orch:go로 골라 시작하는 중이면 그 실행에 맡김
        continue;
      }
    }
    if (alert && own) { log(`startWaiting #${w.n} held: repeat alert #${alert.number} is open`); continue; }
    if (!ls && w.plan.after?.length) {
      if (await dropPrewritten(w)) continue;   // 2.221.0
      if ((await pendingDeps(w.plan.after)).length) continue;
    }
    // 미리 쓴 계획은 자동 모드면 아래 '하나씩·겹침' 규칙으로, 꺼져 있으면 사람이 쓴 계획처럼 바로 시작한다.
    if (!ls && w.plan.after?.length && !(SW().auto && prewritten(w.issue, w.plan))) {
      // 2.191.2(#894 검수 참고): 순찰(doneN 없음)에서 시작하면 '선행 계획 #null'로 남았다 — 선행 계획 번호(after)를 적는다.
      await tell(w.n, C.afterStartText(doneN, w.plan.after));
      await start(w, OWNER);   // 저장 전에 실패하면 여기서 멈춘다 — 이어 가면 뒤 계획도 차례로 orch:wait를 잃는다(장애가 계획이 아니라 GitHub 쪽일 때)
      continue;
    }
    // 2.15.0: 자동 모드에서 '하나씩' 규칙으로 기다리던 계획은 가장 오래된 것 하나만, 진행 중인 run이 없을 때 시작한다.
    // 2.163.0: 화면 시안은 '하나씩' 차례에 끼지 않는다 — 진행 중인 run이 있어도 시작하고, 다음 대기 계획의 차례도 쓰지 않는다.
    // 2.191.0: 진행 중인 run과 경로가 겹치지 않으면(상한 안) 같이 시작한다(blockingRuns).
    const mock = isMockup(w.plan);
    if (!SW().auto) continue;
    const { block, alongside, why } = mock ? { block: [], alongside: [] } : await blockingRuns(w.plan, w.n, startedNow);
    const verb = ls ? "재개" : "시작";
    if (block.length) {
      // 2.198.0 [버그]: 기다리던 계획(doneN)이 끝났는데 다른 계획 때문에 계속 기다리면, 안내가 끝난 계획 번호에 머물지 않게 막는 계획을 다시 적는다
      // (12-23 퀀트 #714: '#710이 끝나면 시작' 그대로인데 실제로는 경로가 겹치는 #693을 기다림).
      if (doneN) {
        const cs = await gh().all(`/issues/${w.n}/comments`).catch(() => null);
        if (cs && C.needsStillWaitingNote(cs, doneN, block)) await tell(w.n, C.stillWaitingText(doneN, block, verb, C.parallelCap(env), why));
      }
      continue;
    }
    if (!mock) startedNow.push(w.n);
    // 같이 시작·재개하는 안내는 start()의 시작·재개 문이 남긴다(두 번 쓰지 않게, 그 문이 다시 세어 다르게 판단하면 그쪽 글만 남음).
    if (!alongside.length) await tell(w.n, doneN ? `▶️ 진행 중이던 계획 #${doneN}이 끝나 ${verb}합니다.` : `▶️ 진행 중인 계획이 없어 ${verb}합니다.`);
    await start(w, OWNER);
  }
}

/** G6: 허브 순찰 지킴이가 돌거나 기다리는 중이 아니면 띄운다(엔진 2.26.0). */
async function ensureKeeper() {
  const busy = [];
  for (const status of RUN_ACTIVE) busy.push(...((await ro().get(`/actions/workflows/keeper.yml/runs?status=${status}&per_page=5`))?.workflow_runs ?? []));
  if (busy.length) return;
  await ro().post("/actions/workflows/keeper.yml/dispatches", { ref: "main" });
  log("patrol G6: keeper was not running — dispatched");
}

/** G7: 멈춘 자동 계획 다시 잇기(판단은 reconcile.stalePlan, 여기는 읽고 실행만). */
async function stalePlans() {
  const plans = (await gh().all("/issues?state=open")).filter(C.isPlanIssue);
  for (const issue of plans) {
    if (C.personHeld(issue)) continue;   // 2.265.0: 사람이 멈춰 둔 계획은 다시 부르지도 닫지도 않는다
    // 2.221.0: 앞 계획이 사람 판단 대기로 멈추면 끝남 이벤트가 없어 미리 쓴 계획이 계속 기다리며 다음 계획을 막는다
    const pre = C.parsePlan(issue.body);
    // 2.246.0: 방금 orch:go가 붙었으면(시작 중 포함) 시작 실행과 G10·G13에 맡긴다 — 먼저 닫으면 고르신 계획이 사라진다
    const starting = [C.LABELS.go, C.LABELS.starting].some((l) => C.hasLabel(issue, l));
    if (!starting && pre.ok && prewritten(issue, pre.plan) && (await dropPrewritten(await loadRun(issue.number)).catch((e) => (log(`G7 #${issue.number}: ${e.message}`), false)))) continue;
    // 2.95.4: 2.95.3 전에 취소돼 열린 채 남은 자동 계획(예: 허브 #616)은 닫는다 — 2.95.3부터는 취소 때 바로 닫힘. 사람이 쓴 계획은 그대로 둠.
    if (issue.user?.login === OWNER && String(issue.body ?? "").includes(AUTO_PLAN_MARK) && C.runState(issue) === "cancelled") {
      log(`patrol G7: #${issue.number} close — 취소된 자동 계획`);
      await gh().post(`/issues/${issue.number}/comments`, { body: `${R.STALE_PLAN_MARK}\n🧹 순찰(G7): 취소된 자동 계획이라 닫습니다(다시 하려면 다시 열고 \`orch:go\`).` }).catch((e) => log(`G7 comment failed: ${e.message}`));
      await gh().patch(`/issues/${issue.number}`, { state: "closed", state_reason: "not_planned" }).catch((e) => log(`G7 close failed: ${e.message}`));
      continue;
    }
    const own = R.engineWritten(issue, AUTO_PLAN_MARK);
    if (!own && C.readState(issue.body, issue.number)) continue;   // 2.237.0: 이미 시작했던 사람 계획(라벨만 뗌)은 G12·소유자 몫
    if (!R.stalePlanCandidate({ auto: SW().auto, issue, owner: OWNER, autoMark: AUTO_PLAN_MARK })) continue;   // 싼 판정 먼저(댓글 읽기 전) — 가장 짧은 시간 기준으로(2.82.1)
    const comments = await gh().all(`/issues/${issue.number}/comments?per_page=100`);
    const parsed = C.parsePlan(issue.body);
    const plan = parsed.ok ? parsed.plan : null;
    const reviews = previousReviews(comments, plan && planHash(plan));
    const last = reviews.at(-1);
    // 2.156.0: 120분 전이면 마지막 감사·수정 실행이 실패·건너뜀인지 실행 목록에서 본다(그때만 읽음). 못 읽으면 120분 규칙대로. 사람 계획은 120분 규칙이 없어 늘 읽는다(못 읽으면 부르지 않음).
    const runs = R.minutesSince(issue.updated_at) < R.TIMERS.planIdleMin || !own
      ? await planRuns(issue, comments).catch((e) => (log(`G7 #${issue.number}: plan run list read failed: ${e.message}`), [])) : [];
    const quick = (mark) => (own ? R.quickRetries(comments, OWNER, Date.now(), mark) : R.quickSinceReview(comments, OWNER, mark));
    // 2.237.0: 수정까지 끝나고 시작 라벨만 못 붙였나(댓글만 본 싼 판정 → 할 일이 있을 때만 이벤트로 확인)
    const noStart = (...ev) => !!last && !!plan && !C.readState(issue.body, issue.number) && R.startPending(comments, OWNER, last.round, planHash(plan), ...ev);
    const decide = (reviseStart) => R.stalePlan({
      auto: SW().auto, issue, owner: OWNER, autoMark: AUTO_PLAN_MARK, reviews,
      retries: R.staleRetries(comments, OWNER),   // G7 댓글은 소유자 토큰(gh())으로 단다
      hash: plan ? planHash(plan) : null,
      next: last && ["OK", "REVISE"].includes(last.verdict) ? autoNext({ review: last, round: last.round, auto: true, plan }) : null,   // 실패한 감사(ERROR)는 판정이 아님 — plan-review 실행처럼 next 없음
      roundsLeft: reviews.length < MAX_ROUNDS && !(last && plan && reviews.length >= capAfter(plan, last)),
      reviewAt: R.lastReviewComment(comments)?.created_at ?? null, reviseFailed: !!last && R.reviseNoted(comments, OWNER, last.round), reviseStart,
      runs, quick: quick(R.PLAN_QUICK_MARK), quickCapNoted: quick(R.PLAN_QUICK_CAP_MARK) > 0,
      gated: !!C.gateReason(SW()),
    });
    let a = decide(noStart());
    if (a && (!own || noStart())) {
      const events = await gh().all(`/issues/${issue.number}/events`).catch((e) => (log(`G7 #${issue.number}: events read failed: ${e.message}`), null));
      if (!events) continue;   // 모르면 닫지도 알리지도 않고 다음 순찰에
      if (!own && events.some((e) => e?.event === "labeled" && e.label?.name === C.LABELS.go)) continue;   // 한 번이라도 시작 차례까지 간 사람 계획은 소유자가 정함(떼어 세워 뒀거나 엔진이 거절함)
      a = decide(noStart(events));
    }
    if (!a) continue;
    const n = issue.number;
    if (await calledOff(n)) continue;
    log(`patrol G7: #${n} ${a.act}${a.quick ? ` (quick ${a.quick}/${R.PLAN_QUICK_MAX})` : ""} — ${a.reason}`);
    if (a.act === "quickCap") {
      await gh().post(`/issues/${n}/comments`, { body: `${R.PLAN_QUICK_CAP_MARK}\n⏸️ 순찰(G7): ${a.reason}. 같은 원인이 되풀이되는지 확인해 주세요(실행 기록: Actions의 plan-review·plan-revise).` });
      continue;
    }
    if (a.act === "close") {
      await gh().post(`/issues/${n}/comments`, { body: `${R.STALE_PLAN_MARK}\n🧹 순찰(G7): 이 자동 계획을 닫습니다 — ${a.reason}. 로드맵을 진행하는 프로젝트면 다음 계획을 새로 씁니다(지금 코드 기준).` });
      await gh().patch(`/issues/${n}`, { state: "closed", state_reason: "not_planned" });
      await dispatchNextPlan("멈춘 계획 닫음");
      continue;
    }
    if (a.act === "go") {   // 소유자 토큰: 엔진은 소유자 라벨로만 시작. 로드맵 일이 아니면 아이디어함으로 옮기고 닫음, 로드맵을 못 읽으면 다음 순찰에
      const r = await startPlan(gh(), issue, last).catch((e) => `not started: ${e.message}`);
      log(`patrol G7: #${n} ${r}`);
      if (r !== "started") continue;
    }
    const what = { review: "감사를 다시 부릅니다", revise: "수정(plan-revise)을 다시 부릅니다", go: "시작(`orch:go`)을 붙였습니다" }[a.act];
    // 2.156.0: 빠른 다시 부르기는 따로 표시(G7 횟수 PLAN_RETRY_MAX에 넣지 않음, 엔진 계획은 하루, 사람 계획은 감사 한 번에 PLAN_QUICK_MAX번까지).
    await gh().post(`/issues/${n}/comments`, { body: a.quick
      ? `${R.PLAN_QUICK_MARK}\n🔁 순찰(G7): ${a.reason} — ${own ? `${R.TIMERS.planIdleMin}분을 기다리지 않고 ` : ""}${what} (빠른 다시 부르기 ${a.quick}/${R.PLAN_QUICK_MAX}).`
      : `${R.STALE_PLAN_MARK}\n🔁 순찰(G7): ${a.reason} — ${what}.` });
    if (a.act === "review") await ro().post("/actions/workflows/plan-review.yml/dispatches", { ref: "main", inputs: { issue: String(n) } });
    if (a.act === "revise") await ro().post("/actions/workflows/plan-revise.yml/dispatches", { ref: "main", inputs: { issue: String(n), final: a.final ? "true" : "false" } });
  }
}

/** G7(2.156.0): 이 계획의 감사·수정 실행 목록(run-name "plan-review #N"·"plan-revise #N"), 마지막 감사 조금 앞부터. 판정은 R.planRunMissed. */
async function planRuns(issue, comments) {
  const q = `?created=${encodeURIComponent(`>=${R.stalePlanRunsSince(issue, comments)}`)}`;
  const out = [];
  for (const wf of ["plan-review.yml", "plan-revise.yml"]) out.push(...(await ro().all(`/actions/workflows/${wf}/runs${q}`)));
  return out;
}

/** 2.250.0: 부탁 라벨이 붙음 → 계획 쓰기를 부른다. 받을 수 없는 것은 이유를 적고 라벨을 뗀다(PR 라벨은 이 이벤트로 오지 않아 순찰 G14가 nextAsk로 돌려보낸다). */
async function takeAsk(n) {
  const issue = await gh().get(`/issues/${n}`);
  if (!C.hasLabel(issue, ASK_LABEL)) return log(`#${n}: 부탁 라벨이 그새 떼어짐`);
  const bad = askRefusal(issue, askOn(env));
  if (bad) return refuseAsk(gh(), issue, ...bad);
  if (issue.state !== "open") await gh().patch(`/issues/${n}`, { state: "open" });   // 계획으로 옮기며 닫은 부탁에 라벨을 다시 붙인 것 = 다시 부탁
  return dispatchNextPlan(`부탁 #${n}`, { asked: true });
}

/**
 * Auto mode: ask plan-next for the next plan (it re-checks everything itself, so extra calls are harmless).
 * 2.106.0: 이미 줄 선 plan-next가 있으면 부르지 않고, 순찰(ifIdle)은 도는 중인 것이 있어도 부르지 않는다(reconcile.planNextBusy).
 * 목록을 못 읽으면 전처럼 부른다(놓치는 것보다 한 번 더가 낫다).
 */
async function dispatchNextPlan(why, { ifIdle = false, asked = false } = {}) {
  if (!SW().auto && !asked) return;   // 2.250.0: 시킨 일의 계획은 자동 모드가 꺼져 있어도 쓴다(시작은 지금처럼 승인)
  const runs = await ro().get("/actions/workflows/plan-next.yml/runs?per_page=10")
    .then((r) => r?.workflow_runs ?? [])
    .catch((e) => (log(`plan-next runs read failed: ${e.message}`), null));
  const busy = runs ? R.planNextBusy(runs, { running: ifIdle }) : { busy: false };
  if (busy.busy) return log(`plan-next not dispatched (${why}): run ${busy.id ?? "?"} is already ${busy.status}`);
  try {
    await ro().post("/actions/workflows/plan-next.yml/dispatches", { ref: "main" });
    log(`plan-next dispatched (${why})`);
  } catch (e) {
    log(`plan-next dispatch failed: ${e.message}`);
  }
}

/**
 * 2.221.0 [시간]: 이 계획이 끝나는 중이고(prewrite.nearlyDone) 다음 계획을 막는 것이 이 계획뿐이면 다음 계획을 지금부터 쓴다.
 * 못 불러도 이 계획이 끝날 때 예전처럼 다시 부르므로 실패는 기록만 남긴다.
 */
async function prewriteNext(n, saved = () => true) {
  if (!SW().auto) return;
  try {
    const run = await loadRunExpecting(n, saved, undefined, 3, Number(env.ORCH_READ_WAIT_MS ?? 2000));
    if (!run || !nearlyDone(run.issue)) return;
    if ((await gh().all("/issues?state=open")).some((i) => i.number !== n && C.blocksNextPlan(i))) return;
    await dispatchNextPlan(`#${n} 마지막 확인 중`, { ifIdle: true });
  } catch (e) {
    log(`early plan-next for #${n} failed: ${e.message}`);
  }
}

/**
 * 2.164.0·2.207.0: 검사가 시간 초과·취소나 설치 단계 실패로만 끝났으면(core.infraRerun) 그 검사만 한 번 다시 돌리고 기다린다. 다시 돌렸으면 true.
 * 다시 돌리기 요청이 하나도 안 되면 false — 부른 쪽이 지금처럼 고치기로 간다.
 */
async function rerunInfraChecks(run, pr, checkRuns, where) {
  const opt = { head: pr.head.sha, rerunFor: run.state?.ciRerunFor ?? null };
  // 2.207.0: 실패한 검사가 설치 단계에서 실패했는지 — 다시 돌릴 수 있을 때만 읽는다(모두 준비 실패라고 쳐도 안 되면 읽지 않음)
  const bad = (checkRuns ?? []).filter((c) => c.conclusion === "failure" && !SELF_CHECKS.includes(String(c.name ?? "").replace(/^.* \/ /, ""))).map((c) => c.id), setupFailed = [], collected = [];
  if (bad.length <= 10 && C.infraRerun(checkRuns, SELF_CHECKS, { ...opt, setupFailed: bad }).ok) {
    const rest = [];
    for (const id of bad) {
      const job = await ro().get(`/actions/jobs/${id}`).catch((e) => { log(`PR #${pr.number}: job ${id} read failed: ${e.message}`); return null; });
      if (C.setupStepFailed(job)) setupFailed.push(id); else if (C.oneStepJob(job)) rest.push([id, job]); else break;   // 단계가 여럿인 잡이 설치 말고 다른 단계에서 실패 = 코드 실패
    }
    // 2.220.0: 결과만 모으는 잡이면 원인이 아니다(앞에 설치 실패·취소가 있을 때만)
    const causes = checkRuns.filter((c) => setupFailed.includes(c.id) || C.INFRA_CONCLUSIONS.has(c.conclusion));
    for (const [id, job] of rest) if (C.collectorFailed(checkRuns.find((c) => c.id === id), job, causes)) collected.push(id);
  }
  const r = C.infraRerun(checkRuns, SELF_CHECKS, { ...opt, setupFailed, collected });
  if (!r.ok) return false;
  const done = [];
  for (const c of r.calls) {
    try { await ro().post(c.path, {}); done.push(...c.names); } catch (e) { log(`PR #${pr.number}: rerun of check ${c.ids.join(", ")} failed: ${e.message}`); }
  }
  if (!done.length) return false;
  await save(run, { ciRerunFor: pr.head.sha }, `↻ ${where} PR #${pr.number}의 검사(${done.join(", ")})가 코드 실패가 아니라 설치 실패·시간 초과·취소로 끝나 한 번 다시 돌립니다. 또 끝나지 않으면 고치기로 넘깁니다.`);
  return true;
}

/**
 * 2.165.0: 실패한(failure) Actions 검사 기록의 마지막 부분을 가져와 고치기 지시용 글로 만든다. 못 가져오면 null(고치기는 그대로).
 * 엔진 잡(actions: write)이 읽는다 — 고치는 AI의 잡에는 Actions 읽기 권한을 주지 않는다.
 */
async function ciLogNote(checkRuns) {
  const base = (name) => String(name ?? "").replace(/^.* \/ /, "");
  const failed = (checkRuns ?? []).filter((r) => r.conclusion === "failure" && r.app?.slug === "github-actions" && Number.isSafeInteger(r.id) && r.id > 0 && !SELF_CHECKS.includes(base(r.name))).slice(0, 3);
  const parts = [];
  for (const r of failed) {
    const text = await ro().get(`/actions/jobs/${r.id}/logs`).catch((e) => (log(`check ${r.id} log read failed: ${e.message}`), null));
    const ex = C.ciLogExcerpt(typeof text === "string" ? text : "");
    if (ex) parts.push(C.ciLogBlock(base(r.name), ex));
  }
  return parts.length ? parts.join("\n\n") : null;
}

/** 2.165.0: 실패한 검사 기록을 PR 댓글 하나로 남긴다(커밋마다 한 번, 못 가져오면 안 남김). 고치기 준비가 읽는다. */
async function postCiLog(prNumber, head, checkRuns) {
  try {
    const comments = await gh().all(`/issues/${prNumber}/comments`);
    if (C.ciLogFrom(comments, head, OWNER)) return;
    const note = await ciLogNote(checkRuns);
    if (note) await comment(prNumber, `${C.ciLogMarker(head)}\n🧾 실패한 검사 기록 (엔진이 가져와 고치기 지시에 넣습니다)\n\n${note}`);
  } catch (e) {
    log(`PR #${prNumber}: CI log comment failed: ${e.message}`);
  }
}

/** 2.263.0: 물음에 사용자가 단 답(없으면 ""). */
const userAnswer = async (run) => askAnswer(await gh().all(`/issues/${run.n}/comments`), { owner: OWNER, since: run.state.blockedAt, logMark: C.LOG_MARK });

async function onFail(run, pr, reason, { redesign = null, note = null, free = false } = {}) {   // free(2.263.0): 실패가 아니라 사용자의 답으로 고침 — 횟수에 넣지 않는다
  await clearReviewHold(run);
  const st = run.state;
  const max = run.plan.max_retries;
  if (!free && (st.retries ?? 0) >= max) {
    return block(run, `검증 ${st.retries + 1}회 연속 실패 (${reason})`, pr.html_url, "work");
  }
  // 2.105.0: PM이 바로 볼 수 있을 때만(자동 모드·PM 모델 켜짐·관문 열림·자동 재개 횟수 남음) 앞당긴다. 아니면 지금처럼 고치기.
  if (redesign?.redesign && (st.retries ?? 0) < max && unblockOpen(SW()) && await pmResumesLeft(run.n)) {
    log(`#${run.n} step ${st.step}: ${redesign.why} -> PM redesign`);
    return block(run, `${C.REDESIGN_PREFIX}: ${reason} — ${redesign.why}. 같은 방식으로 세 번째 고치기 대신 PM이 방식·범위를 다시 정합니다`, pr.html_url, "work");
  }
  await save(run, { status: "fixing", retries: (st.retries ?? 0) + (free ? 0 : 1), fixFrom: pr.head.sha, requestedAt: now(), fixNote: note, askFix: free ? { head: pr.head.sha, kind: free } : null },   // 2.143.0 fixNote: 검수 댓글이 없는 실패(화면 시안)의 이유를 고치기 지시에
    free ? `✏️ Step ${st.step}: ${reason}. Claude에게 수정을 맡겼습니다.` : `${verifyFailText(st.step, reason)}. Claude에게 수정을 맡겼습니다 (${(st.retries ?? 0) + 1}/${max}).`);
  await dispatchWork(run, "fix");
}

// ---------------------------------------------------------------- watchdog

/** G12(2.212.0): 상태와 라벨이 어긋난 채 남은 run을 맞춘다. 판정은 R.labelRepair, 쓰기 전에 다시 읽어 한 번 더 본다. */
async function repairLabels() {
  const closed = (await Promise.all([C.LABELS.run, C.LABELS.cancel].map((l) => gh().get(`/issues?labels=${encodeURIComponent(l)}&state=closed&per_page=100`).catch(() => [])))).flat();   // 닫은 뒤 라벨을 못 뗀 계획
  for (const i of [...await gh().all("/issues?state=open"), ...closed]) {
    if (!R.labelRepair(i, OWNER)) continue;
    try {
      const run = await loadRun(i.number), fix = R.labelRepair(run?.issue, OWNER);
      if (!fix) continue;
      log(`patrol G12: #${run.n} ${fix.why}`);
      if (fix.act === "finish" && run.issue.state === "open") await closeDone(run);
      else if (fix.act === "finish") { await setLabels(run.n, [C.LABELS.done], [C.LABELS.run]); await startWaiting(run.n); }   // 닫기까지 된 것: 못 뗀 라벨만. 또 실패하면 여기서 던져 글 없이 다음 순찰이 다시
      else if (fix.act === "cancel") await finishCancel(run, [...C.cancelDropLabels(), C.LABELS.done].filter((l) => C.hasLabel(run.issue, l)), true);
      else await setLabels(run.n, fix.add, fix.remove);
      await patrolCaught(run.n, "G12");
    } catch (e) { log(`patrol G12: #${i.number} failed: ${e.message}`); }   // 하나가 실패해도 나머지는 계속
  }
}

async function watchdog() {
  await repairLabels().catch((e) => log(`label repair failed: ${e.message}`));   // 맨 먼저: 아래 규칙들이 라벨로 고른다
  const issues = await gh().all(`/issues?labels=${encodeURIComponent(C.LABELS.run)}&state=open`);
  for (const it of issues.filter((i) => !i.pull_request)) {
    try {
      await watchOne(it.number);
    } catch (e) {
      log(`watchdog #${it.number} error: ${e.message}`);
    }
  }
  // 저장소 규칙(G1·G2): 끝남 이벤트를 놓쳤거나 막힌 run이 사람 판단 대기(isParked)로 넘어가면 기다리던 계획을 시작하고,
  // 그래도 할 일이 없으면 plan-next가 다음 계획을 정한다(놓친 디스패치·쉬는 시간 끝).
  const active = issues.some((i) => C.blocksOtherRuns(i));   // 2.95.5: 판정은 core 한 곳(취소된 run은 진행 중이 아님)
  const pmPrs = (await gh().all(`/issues?labels=${encodeURIComponent(OUTSIDE_PM_LABEL)}&state=open`)).filter((i) => i.pull_request).length;
  const alerts = (await gh().get(`/issues?labels=${encodeURIComponent(ALERT_LABEL)}&state=open&per_page=10`).catch(() => [])).filter((i) => !i.pull_request);
  const goLeft = (await gh().all(`/issues?labels=${encodeURIComponent(C.LABELS.go)}&state=open`).catch(() => [])).filter(R.isPlanIssue);
  const cutLeft = (await gh().get(`/issues?labels=${encodeURIComponent(C.LABELS.starting)}&state=open&per_page=50`).catch(() => [])).filter((i) => !i.pull_request);
  // 2.163.0: 다른 run이 돌고 있을 때만 읽는다(안 돌면 G1이 어차피 기다리는 계획을 모두 본다).
  const waitingNow = active ? (await gh().get(`/issues?labels=${encodeURIComponent(C.LABELS.wait)}&state=open&per_page=50`).catch(() => [])).filter((i) => !i.pull_request) : [];
  const mockupWaiting = waitingNow.filter((i) => C.isMockupIssue(i)).length;
  const codeWaiting = waitingNow.length - mockupWaiting;   // 2.191.1: 경로가 안 겹치면 같이 시작할 수 있는 대기 계획
  const askLeft = (await nextAsk(gh(), { on: askOn(env) }).catch((e) => (log(`부탁 읽기 실패: ${e.message}`), null)))?.issue;
  for (const a of R.reconcileRepo({ askLeft: !!askLeft, auto: SW().auto, active, pmPrs, hasToken: !!env.BOT_PAT, hub: REPO === HUB && !SW().paused, gated: !!C.gateReason(SW()), alertOpen: alerts.length > 0, goLeft: goLeft.length, cutLeft: cutLeft.length, watchOutside: true, mockupWaiting, codeWaiting })) {
    log(`patrol ${a.rule}: ${a.act}`);
    if (a.act === "startWaiting") await startWaiting(null).catch((e) => log(`startWaiting failed: ${e.message}`));
    // G2: G1이 계획을 시작했으면 그 계획이 열린 [plan]이므로 plan-next를 부르지 않는다.
    // 2.95.4: 취소된 계획(소유자가 orch:cancel)도 다음 계획을 막지 않는다 — 2026-12-12 허브 #616이 취소 뒤에도 열려 있어 순찰이 plan-next를 안 부름.
    if (a.act === "planNext" && !R.planOpen(await gh().all("/issues?state=open"), (i) => C.blocksNextPlan(i))) await dispatchNextPlan("순찰", { ifIdle: true });
    // G3: 예전 pm-merge 매시 cron 대신. pm-merge가 스스로 PR마다 판단한다(아무것도 할 게 없으면 그냥 끝남).
    if (a.act === "pmMerge") await ro().post("/actions/workflows/pm-merge.yml/dispatches", { ref: "main" }).catch((e) => log(`pm-merge dispatch failed: ${e.message}`));
    // G4 (2.23.2): 이 저장소 BOT_PAT의 쓰기 권한(틀린 본문 POST → 422/403)과 만료(14일 전). 문제면 orch:token Issue.
    if (a.act === "tokenCheck") await checkOwnToken({ gh: gh(), repo: REPO, log }).catch((e) => log(`token check failed: ${e.message}`));
    // G5 (2.23.7): 빠진 설정(Secret 있음·main 보호 규칙·엔진 라벨). 라벨은 만들고, 나머지는 고칠 곳 링크와 함께 orch:setup Issue.
    // G6 (2.26.0): 허브에서만. 순찰 지킴이(keeper.yml)가 돌고 있지 않으면 다시 띄운다 — cron·자기 호출과 함께 세 겹.
    if (a.act === "keeperCheck") await ensureKeeper().catch((e) => log(`keeper check failed: ${e.message}`));
    // G7 (2.63.0): 시작 전 자동 계획이 멈췄으면(감사·수정·시작 실행이 취소·실패) 마지막 감사대로 다시 부르고, 안 되면 닫고 새 계획.
    if (a.act === "stalePlans") await stalePlans().catch((e) => log(`stale plan check failed: ${e.message}`));
    if (a.act === "setupCheck") await checkSetup({ gh: gh(), repo: REPO, codex: SW().codex, log }).catch((e) => log(`setup check failed: ${e.message}`));
    // G8 (2.88.0): 반복 알림의 원인 run이 모두 끝까지 통과했으면 알림을 닫는다(사람이 닫을 때까지 새 계획이 막히지 않게).
    if (a.act === "alertSettle") await settleAlerts(alerts).catch((e) => log(`alert settle failed: ${e.message}`));
    // G9 (2.97.0): 끝난 계획(닫힘·orch:done)의 본문 진행 표시가 '완료'가 아니면 맞춘다(ai-teaching #190처럼 '중단'이 남은 것).
    if (a.act === "doneBoards") await syncDoneBoards().catch((e) => log(`done board sync failed: ${e.message}`));
    // G10 (2.139.0): orch:go가 붙은 채 남은 계획(시작 이벤트 실행이 실패)을 대신 시작한다.
    if (a.act === "missedGo") await startMissedGo(goLeft).catch((e) => log(`missed go check failed: ${e.message}`));
    // G13 (2.226.0): 시작하다 끊긴 계획(orch:starting이 남음)을 잇는다.
    if (a.act === "cutStarts") await settleCutStarts(cutLeft).catch((e) => log(`cut start check failed: ${e.message}`));
    // G14 (2.250.0): 라벨 이벤트를 놓쳤거나 쉬었다 다시 쓸 부탁.
    if (a.act === "askPlan") await dispatchNextPlan(`순찰, 부탁 #${askLeft.number}`, { ifIdle: true, asked: true });
    // G11 (2.141.0): 엔진 밖에서 들어온 PR 알림 + 열린 것은 orch:pm으로 엔진 규칙에.
    if (a.act === "outsideWork") await checkOutsideWork().catch((e) => log(`outside work check failed: ${e.message}`));
  }
}

/** G11: 엔진 밖 PR 찾기(판단은 outside-work.mjs, 여기는 읽고 쓰기만). */
async function checkOutsideWork() {
  const recent = await gh().get(`/pulls?state=all&sort=updated&direction=desc&per_page=50`).catch(() => []);
  const found = outsidePrs(recent ?? []);
  const open = (await gh().get(`/issues?labels=${encodeURIComponent(OUTSIDE_LABEL)}&state=open&per_page=10`).catch(() => [])).find((i) => !i.pull_request && String(i.body ?? "").includes(OUTSIDE_MARK));
  const seen = listedNumbers(open?.body);
  const fresh = found.filter((p) => !seen.has(p.number));
  if (!fresh.length) {
    if (!open || !noticeOld(open)) return;
    const prs = [];
    for (const n of seen) prs.push(await gh().get(`/pulls/${n}`).catch(() => null));
    if (!noticeSettled(open, prs)) return;
    await gh().patch(`/issues/${open.number}`, { state: "closed", state_reason: "completed" });
    return log(`patrol G11: closed notice #${open.number} (every listed PR is settled)`);
  }
  const impact = await mainImpactMap();   // 못 읽으면 던져 이번엔 적지 않는다(부른 곳이 기록)
  const lines = [], told = [];
  for (const p of fresh) {
    const prFiles = await gh().all(`/pulls/${p.number}/files`).catch((e) => (log(`patrol G11: #${p.number} files read failed, next patrol: ${e.message}`), null));
    if (!prFiles) continue;   // 2.223.0: 못 읽었는데 적으면 '화면 파일 없음'으로 남고 다시 보지 않는다
    lines.push(outsideLine(p, screenFilesIn(prFiles, { impact, hasScreens: true })));
    told.push(p.number);
    if (p.state === "open") await gh().post(`/issues/${p.number}/labels`, { labels: [OUTSIDE_PM_LABEL] }).catch((e) => log(`label orch:pm on #${p.number} failed: ${e.message}`));
  }
  if (!lines.length) return;
  log(`patrol G11: ${told.length} PR(s) outside the engine: ${told.map((x) => `#${x}`).join(", ")}`);
  if (open) await gh().patch(`/issues/${open.number}`, { body: `${open.body}\n${lines.join("\n")}` });
  else await gh().post("/issues", { title: "[엔진 밖 작업] 엔진을 거치지 않은 PR", body: outsideBody(lines), labels: [OUTSIDE_LABEL] });
}

/** G10: orch:go를 처리하지 못한 계획 시작(판단은 reconcile.missedGo, 여기는 읽고 실행만). */
async function startMissedGo(list) {
  for (const issue of list) {
    const events = await gh().all(`/issues/${issue.number}/events`).catch(() => []);
    const goActor = [...(events ?? [])].reverse().find((e) => e?.event === "labeled" && e.label?.name === C.LABELS.go)?.actor?.login ?? null;
    if (!R.missedGo({ issue, owner: OWNER, goActor, events })) continue;
    log(`patrol G10: #${issue.number} orch:go left unhandled — starting`);
    const run = await loadRun(issue.number);
    if (!run || C.hasLabel(run.issue, C.LABELS.cancel) !== C.hasLabel(issue, C.LABELS.cancel) || !R.missedGo({ issue: run.issue, owner: OWNER, goActor, events })) continue;   // 2.238.0: 목록은 순찰 맨 앞에서 읽은 것 — 그새 취소됐거나 처리됐으면 놔둠
    if (!C.personHeld(run.issue)) await tell(issue.number, `▶️ 붙인 \`orch:go\`를 처리하지 못한 채 ${R.TIMERS.missedGoMin}분이 지나(시작 실행 실패) 순찰이 대신 시작합니다.`);
    await start(run, OWNER);
  }
}

/** G13: 시작하다 끊긴 계획 잇기(판단은 reconcile.cutStart, 여기는 읽고 실행만). 다시 시작은 orch:go를 다시 붙여 보통 시작 길로 보낸다. */
async function settleCutStarts(list) {
  for (const { number: n } of list) {
    try {
      const run = await loadRun(n);   // 목록은 늦을 수 있어 방금 것으로 판단
      if (!run) continue;
      const events = await gh().all(`/issues/${n}/events`), comments = C.trustedOnly(await gh().all(`/issues/${n}/comments`), OWNER);
      const act = R.cutStart({ issue: run.issue, state: run.state, events, comments, owner: OWNER });
      if (!act) continue;
      log(`patrol G13: #${n} ${C.LABELS.starting} left -> ${act}`);
      const live = act === "clear" ? null : await gh().get(`/issues/${n}`);
      if (live && !C.hasLabel(run.issue, C.LABELS.cancel) && C.isCalledOff(live)) continue;   // 읽은 뒤 취소를 붙임(처음부터 있던 것은 cutStart가 봤다)
      if (act === "again") {
        if (!(await giveGo(gh(), n, run.state?.status === "blocked" ? [C.LABELS.blocked] : [], live))) continue;
        await tell(n, `${R.CUT_START_MARK}\n▶️ 시작하다 끊긴 계획이라 순찰이 다시 시작합니다.`);   // 붙인 뒤에 적는다 — 못 붙인 것은 세지 않게
      }
      const tired = `하루 동안 ${R.CUT_START_MAX}번 다시 시작했지만 매번 끊겼습니다(Actions의 실패 기록 확인).`;
      if (act === "stop") await (liveState(run.state) ? tell(n, `⚠️ ${tired} 원인을 고친 뒤 \`orch:go\`를 다시 붙여 주세요.`) : block(run, tired, null, "start", { step: null }));
      await setLabels(n, [], [C.LABELS.starting]);
    } catch (e) { log(`patrol G13: #${n} failed: ${e.message}`); }   // 다음 순찰이 다시
  }
}

/**
 * G9 (2.97.0): 끝난 계획(닫힘 + orch:done)인데 본문 진행 표시가 '완료'가 아닌 것을 '완료'로 맞춘다. 판정은 core.staleDoneBoard 한 곳.
 * 닫힌 orch:done 계획 전부를 읽는다(프로젝트당 100개에 GET 1번) — 예전에 남은 것(#190)도 다음 순찰에서 정리된다.
 * 쓰기 전에 Issue를 다시 읽어, 그 사이 다시 열렸거나 이미 맞춰졌으면 건드리지 않는다.
 */
async function syncDoneBoards() {
  const list = (await gh().all(`/issues?labels=${encodeURIComponent(C.LABELS.done)}&state=closed&per_page=100`)).filter((i) => C.staleDoneBoard(i));
  for (const it of list) {
    const run = await loadRun(it.number);
    if (!run?.plan || !C.staleDoneBoard(run.issue)) continue;
    const was = C.statusText(run.state?.status);
    const note = run.state?.status === "done"
      ? "🧹 순찰(G9): 이 계획은 끝났는데 진행 칸이 빈 채로 남아 있어 모두 체크로 맞췄습니다. 할 일은 없어요."
      : `🧹 순찰(G9): 이 계획은 이미 끝났는데(닫힘·\`orch:done\`) 진행 표시가 '${was}'로 남아 있어 '완료'로 맞췄습니다. 할 일은 없어요.`;
    await save(run, { status: "done", step: run.plan.steps.length, reason: null, blockKind: null, held: null }, note);
    await setLabels(run.n, [], [C.LABELS.blocked, C.LABELS.run, C.LABELS.wait]);
    log(`patrol G9: #${run.n} board ${was} -> done`);
  }
}

/** G8: 열린 반복 알림마다 적힌 run을 읽어 모두 orch:done이면(취소가 섞였으면 그 뒤 다른 run 2개가 통과하고 같은 이유로 멈춘 run이 없으면, 2.207.0) 설명 댓글을 달고 닫는다. 못 읽었으면 그대로 둔다. */
async function settleAlerts(alerts) {
  for (const al of alerts) {
    const runsOf = {};
    for (const n of alertSettled(al, {}).runs) runsOf[n] = await gh().get(`/issues/${n}`).catch(() => null);
    let s = alertSettled(al, runsOf);
    if (!s.close && s.ended) {
      const later = await gh().get(`/issues?state=closed&labels=${encodeURIComponent(C.LABELS.done)}&since=${encodeURIComponent(s.last)}&per_page=50`).catch(() => null);
      const stuck = await gh().get(`/issues?state=open&labels=${encodeURIComponent(C.LABELS.blocked)}&per_page=100`).catch(() => null);
      s = alertSettled(al, runsOf, later, stuck);
    }
    if (!s.close) continue;
    await gh().post(`/issues/${al.number}/comments`, { body: SETTLED_NOTE(s.runs, s.proof) });
    await gh().patch(`/issues/${al.number}`, { state: "closed", state_reason: "completed" });
    log(`patrol G8: closed repeat alert #${al.number} (runs ${s.runs.join(",")} ${s.proof ? `ended, later done ${s.proof.join(",")}` : "done"})`);
  }
}

/** 순찰이 읽는 사실(reconcile.needs가 고른 것만). */
async function patrolFacts(run, need) {
  const n = run.n, st = run.state, facts = {};
  if (need.includes("workBusy")) {
    // 동시 실행 레인은 자기 스텝의 실행만 본다(다른 레인의 실행이 돌고 있다고 이 레인을 기다리지 않게, 2.23.0).
    const mine = run.lane != null
      ? (t) => new RegExp(`#${n} (implement|fix) step ${st.step}( |$)`).test(t)
      : (t) => t.includes(`#${n} `);
    facts.workBusy = [
      ...(await ro().all("/actions/workflows/claude-work.yml/runs?status=in_progress")),
      ...(await ro().all("/actions/workflows/claude-work.yml/runs?status=queued")),
    ].some((w) => mine(w.display_title ?? "") && !isDraftTitle(w.display_title));
  }
  if (need.includes("workEnded") && !facts.workBusy) {
    // 2.212.0: 실행이 아예 없는 것(시작 요청이 실패함)도 따로 본다. 줄 선 실행(pending·waiting)이 있으면 도는 중
    const mine = await workRunsSince(n, st.step, st.requestedAt);
    facts.workBusy = mine.some((w) => w.status !== "completed");
    facts.workEnded = mine.length > 0 && !facts.workBusy;
    facts.workMissing = !mine.length;
  }
  if (need.includes("finalPr")) {
    const pr = await gh().get(`/pulls/${st.finalPr}`, { allow404: true });
    facts.finalPr = pr ? { open: pr.state === "open", merged: !!pr.merged_at, pr } : null;
  }
  return facts;
}

async function watchOne(n) {
  const base = await loadRun(n);
  if (heldByPerson(base)) {   // 2.265.0: 사람이 직접 합치거나 닫은 최종 PR만 적고 나머지는 그대로 둔다
    const facts = R.MERGING.includes(base.state?.status) && base.state.finalPr ? await patrolFacts(base, ["finalPr"]) : {};
    for (const a of R.reconcile(base.state, facts, { personHeld: true })) await patrolAct(base, a, facts);
    return;
  }
  if (await haltBrokenPlan(base)) return;   // 2.100.9
  if (!base?.state || !base.plan) return;
  const next = R.passedNext(base.state, base.plan);
  if (next) {
    if (!R.recoverMergedDue(base.state.updatedAt)) return;   // 방금 합친 것 — 그 실행이 최종 PR을 여는 중. 아래 규칙은 맡긴 시각을 봐서 합친 단계를 다시 만든다
    log(`patrol #${n} L2: ${next === "final" ? "openFinal" : `step ${next}`}`);
    try { await afterPassed(base); } catch (e) {   // 계속 못 열면 말없이 되풀이하지 않고 멈추고 알린다(전에는 R8이 하던 일)
      if (RACE_ERRORS.has(e?.name) || R.minutesSince(base.state.updatedAt) <= R.TIMERS.workIdleMin) throw e;
      return block(base, `모든 단계가 통과했지만 최종 PR을 열지 못했습니다: ${C.oneLine(e.message, 300)}`, null, "work");
    }
    return patrolCaught(n, "L2");
  }
  if (!isLaneRun(base.state) || RUN_STATUSES.includes(base.state.status)) return watchRun(base, () => loadRun(n));
  // 2.23.0: 동시 실행 run은 레인마다 같은 규칙(R1~R8, R14)으로 본다. 레인이 하나도 없는데 끝나지 않았으면(L1) 이어 간다.
  const ks = Object.keys(base.state.lanes).map(Number).sort((a, b) => a - b);
  if (R.laneIdle(base.state)) {
    log(`patrol #${n} L1: schedule`);
    await withRunLock(n, () => schedule(base));
    return patrolCaught(n, "L1");
  }
  for (const k of ks) {
    const cur = await loadRun(n);
    if (!isLaneRun(cur?.state) || RUN_STATUSES.includes(cur.state.status)) return;   // 앞 레인 처리로 run이 중단·마무리됨
    if (!cur.state.lanes[k]) continue;
    await watchRun(laneView(cur, k), async () => laneView(await loadRun(n), k));
  }
}

async function watchRun(start, reload) {
  let run = start;
  const n = run.n;
  const need = R.needs(run.state);
  let facts = {};
  let review = null;
  if (need.includes("review")) {
    // R1: re-evaluate in case an event was missed. Judging is itself the action; the rest decides on what it found.
    review = await evaluatePR(run.state.pr);
    const before = run.state.status;
    run = await reload();
    if (run.state.status !== before) {
      await patrolCaught(n, "R1");
      return;
    }
    facts.review = review ? { held: !!review.held, fallback: !!review.fallback, codexResult: review.codex?.result, head: review.pr?.head?.sha, url: review.pr?.html_url } : null;
  } else {
    facts = await patrolFacts(run, need);
  }
  const st = run.state;
  const sw = SW();
  // 2.214.0: 멈춘 계획의 PM 진단(R15)도 진단할 AI가 모두 한도면 풀릴 때까지 기다린다(관문이 닫힌 것과 같이).
  let pmOpen = unblockOpen(sw);
  if (pmOpen && st.status === "blocked" && st.blockedAt && !st.unblockAt && !C.HUMAN_BLOCK_KINDS.includes(st.blockKind)) {
    const wait = await pmDeferUntil(run);
    pmOpen = !wait;
    if (wait && wait !== st.pmWaitUntil) await save(run, { pmWaitUntil: wait });   // 풀리는 시각이 바뀌었을 때만 — 건강검진(core.pmWaiting)이 사람 몫으로 세지 않게
  } else if (!pmOpen && st.status === "blocked" && st.pmWaitUntil) await save(run, { pmWaitUntil: null });   // 자동 모드·AI가 꺼지거나 일시정지면 부를 주체가 없다 → 평소처럼 사람 몫
  for (const a of R.reconcile(st, facts, { auto: sw.auto, unblockOpen: pmOpen })) {
    log(`patrol #${n} ${a.rule}: ${a.act}`);
    if (a.act === "redispatch") {   // 2.212.0: 실행 목록을 읽는 사이 이벤트가 상태를 바꿨으면(결과가 올라옴·새로 맡김) 또 맡기지 않는다
      const live = (await reload())?.state;
      if (live?.status !== st.status || live?.requestedAt !== st.requestedAt || live?.step !== st.step) return;
    }
    if (await patrolAct(run, a, facts)) {
      if (R.CATCH_ACTS.includes(a.act)) await patrolCaught(n, a.rule);
      return;
    }
  }
}

/** 순찰 보충 로그 — 주간 회고가 patrol_catch로 센다(이벤트가 놓쳐 순찰까지 기다린 횟수, 2.22.0). */
const patrolCaught = (n, rule) =>
  comment(n, `🩺 순찰 보충 (${rule}): 이벤트가 놓친 일을 순찰이 이어 갔습니다.`).catch((e) => log(`patrol log failed: ${e.message}`));

/** 순찰 행동 실행 — 모두 예전부터 있던 처리 함수. true면 처리됨(뒤 행동은 하지 않음). */
async function patrolAct(run, a, facts) {
  const st = run.state, n = run.n;
  switch (a.act) {
    case "block":
      await block(run, a.reason, a.url ?? null, a.kind);
      return true;
    case "nudgeCodex":
      await save(run, { nudged: [...(st.nudged ?? []), a.head], codexReviewFor: null },
        `🔔 ${R.TIMERS.codexSilentMin}분 동안 Codex 검수 결과가 없어 다시 요청합니다 (PR #${st.pr}).`);
      await evaluatePR(st.pr);
      return true;
    case "dispatch":
      await dispatchWork(run, a.mode);
      return true;
    case "recoverPushed":
      return !!(await recoverPushedWork(run));
    case "redispatch":
      await save(run, { redispatchedAt: now() }, `♻️ Step ${st.step} ${st.status === "fixing" ? "수정" : "구현"} 실행이 결과 없이 끝났거나 시작되지 않아 한 번 더 맡깁니다.`);
      await dispatchWork(run, st.status === "fixing" ? "fix" : "implement");
      return true;
    case "autoFinal":
      await save(run, { status: "finalizing" }, `🤖 자동 모드가 켜져 있어 최종 PR #${st.finalPr}을 CI 통과 후 자동 반영합니다.`);
      await evaluateFinal(facts.finalPr.pr, n);
      return true;
    case "evaluateFinal":
      await evaluateFinal(facts.finalPr.pr, n);
      return true;
    case "finalConflict":
      return !!(await handleFinalConflict(run, facts.finalPr.pr));
    case "finish":
      await finishRun(run, `🏁 최종 PR #${st.finalPr}이 반영되어 완료 처리했습니다.`);
      return true;
    case "pmUnblock":
      await setLabels(n, [C.LABELS.blocked], []);   // 2.212.0: 멈춤 라벨이 빠진 run을 PM이 재개하면 '이미 재개됨'으로 건너뛰어 기회를 잃는다
      await ro().post("/actions/workflows/pm-unblock.yml/dispatches", { ref: "main", inputs: { issue: String(n) } });
      await save(run, { unblockAt: now(), pmWaitUntil: null }, `🩺 일시정지·사용량 한도가 풀려 중단 원인 진단(PM)을 부릅니다.`);
      return true;
    case "cancelFinal":
      await save(run, { status: "cancelled", reason: "최종 PR이 반영 없이 닫힘" }, "🚫 최종 PR이 반영 없이 닫혀 run을 종료했습니다.");
      await setLabels(n, [], [C.LABELS.run]);
      return true;
    default:
      log(`unknown patrol action ${a.act}`);
      return false;
  }
}

// ---------------------------------------------------------------- event router (orchestrator.yml)

async function onEvent() {
  const name = env.GITHUB_EVENT_NAME;
  const ev = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  log(`event ${name}/${ev.action ?? "-"}`);

  if (name === "issues") {
    if (ev.action === "labeled" && ev.label?.name === ASK_LABEL) return takeAsk(ev.issue.number);
    const run = await loadRun(ev.issue.number);
    if (!run) return;
    if (ev.action === "labeled" && ev.label?.name === C.LABELS.go) return start(run, ev.sender?.login);
    // 2.141.0: 화면 시안 확인 라벨 → 최종 PR 다시 판정(소유자가 마지막 커밋 뒤에 붙였는지는 screenOkFor가 이벤트로 본다).
    if (ev.action === "labeled" && ev.label?.name === SCREEN_OK && run.state?.status === "finalizing" && run.state.finalPr) {
      const fp = await gh().get(`/pulls/${run.state.finalPr}`, { allow404: true });
      if (fp?.state === "open") return evaluateFinal(fp, run.n);
      return;
    }
    if (ev.action === "labeled" && ev.label?.name === C.LABELS.cancel) return cancel(run, ev.sender?.login, "orch:cancel 라벨", true);
    if (ev.action === "closed") {
      if (R.MERGING.includes(run.state?.status)) return watchOne(run.n);
      return cancel(run, ev.sender?.login, "Issue가 닫힘");
    }
    return;
  }

  if (name === "issue_comment") {
    if (ev.issue?.pull_request && C.isTrustedCodex(ev.comment?.user)) return evaluatePR(ev.issue.number);
    return;
  }

  if (name === "workflow_run") {
    const wr = ev.workflow_run;
    // With `run-name`, workflow_run.name is the run title ("claude-review #1 pr 2"); use the workflow's name.
    const wf = ev.workflow?.name ?? wr.name;
    if (wf === "claude-review") {
      const m = /#(\d+) pr (\d+)/.exec(wr.display_title ?? "");
      return m ? evaluatePR(Number(m[2]), { reviewRunFailed: wr.conclusion !== "success", reviewRunAt: wr.created_at }) : undefined;
    }
    if (wf === "claude-work") {
      // The publish job handles normal results. This only catches a run cancelled before publish could act.
      const m = /#(\d+) (?:(?:implement|fix) step (\d+))?/.exec(wr.display_title ?? "");
      if (!m || wr.conclusion === "success" || isDraftTitle(wr.display_title)) return;   // 2.253.0: 초안 쓰기가 실패해도 계획은 그대로
      const loaded = await loadRun(m[1]);
      // 동시 실행 run: 제목의 스텝 레인으로 본다(스텝 번호를 못 읽으면 판단하지 않음 — 순찰이 레인마다 회수).
      if (isLaneRun(loaded?.state) && !m[2]) return;
      const run = m[2] ? stepView(loaded, Number(m[2])) : loaded;
      const st = run?.state;
      if (st && R.WORK.includes(st.status) && Date.parse(wr.created_at) >= Date.parse(st.requestedAt) - 60000) {
        if (await recoverPushedWork(run)) return;
        return block(run, `Claude 작업 워크플로가 ${wr.conclusion} 상태로 끝났습니다.`, wr.html_url, "work");
      }
      return;
    }
    // ci 실행의 pull_requests가 비어 오는 일이 있다(소유자 토큰 푸시 등). 그러면 orch/ 브랜치의 열린 PR을 찾아 판정한다(2.22.0).
    let prs = (wr.pull_requests ?? []).map((p) => p.number);
    if (!prs.length && String(wr.head_branch ?? "").startsWith("orch/")) {
      prs = (await ro().all(`/pulls?state=open&head=${encodeURIComponent(`${OWNER}:${wr.head_branch}`)}`)).map((p) => p.number);
      if (prs.length) log(`workflow_run without pull_requests -> PR #${prs.join(", #")} by branch ${wr.head_branch}`);
    }
    for (const p of prs) await evaluatePR(p);
    return;
  }

  if (name === "workflow_dispatch" && /^\d+$/.test(env.INPUT_PR ?? "")) {
    // Sent by claude-review's always-run wake step; review_run names that run so a stale failure is recognised.
    // 2.217.0: review_run이 없으면(사진 올린 뒤 screens-wake, final-sync) 검수가 끝난 것이 아니다 — 도는 검수를 '판정 없이 끝남'으로 보지 않는다.
    const ofReview = /^\d+$/.test(env.INPUT_REVIEW_RUN ?? "");
    return evaluatePR(Number(env.INPUT_PR), ofReview ? { reviewRunFailed: true, reviewRunAt: await reviewRunCreatedAt(env.INPUT_REVIEW_RUN) } : {});
  }
  // A closed orch/* PR (owner merge or close): run the watchdog now instead of waiting for the schedule,
  // which GitHub delays or drops for hours. watchOne() re-reads live state, so a duplicate is a no-op.
  if (["schedule", "workflow_dispatch", "pull_request_target", "push", "repository_dispatch"].includes(name)) return watchdog();   // repository_dispatch: 허브 지킴이(2.26.0)
}

// ---------------------------------------------------------------- claude-work: prepare / commit / publish

function expectedStatus(mode) {
  return mode === "fix" ? "fixing" : "implementing";
}

/**
 * The orchestrator saves the Issue state and dispatches work right away; a read that follows immediately can still
 * see the previous body (GitHub API read-after-write lag). Re-read a few times before deciding the work is stale.
 */
async function loadRunExpecting(n, ok, client, tries = Number(env.ORCH_READ_RETRIES ?? 4), waitMs = Number(env.ORCH_READ_WAIT_MS ?? 5000)) {
  let run = null;
  for (let i = 0; i < tries; i++) {
    run = await loadRun(n, client);
    if (ok(run)) return run;
    if (i < tries - 1) { log(`state not ready (status=${run?.state?.status}); re-reading in ${waitMs / 1000}s`); await new Promise((r) => setTimeout(r, waitMs)); }
  }
  return run;
}

/** 구현 지시의 테스트 규칙을 이 저장소의 CI에 맞춘다. */
function testsPrompt(prompt) {
  // 2.169.0: CI가 전체 테스트를 여러 갈래로 나눠 돌리는 저장소는 구현 AI가 끝내기 전에 전체를 다시 돌리지 않게(ci-shape·core.testsRule).
  const shardFile = shardedFullTests(".");
  if (shardFile) { prompt = C.testsRule(prompt, { fullInCi: true }); log(`CI가 전체 테스트를 나눠 돌림(${shardFile}) — 구현 지시: 끝내기 전 전체 테스트는 CI에 맡김`); }
  return pytestRule(prompt, splitsPytest("."), C.PYTEST_TEXTS);   // 2.227.0
}

/** 만들기 단계가 쓸 모델·생각 깊이를 낸다. */
function setModel(plan, step, mode, { retries = 0, attempt = 1 } = {}) {
  const picked = C.pickModel(plan, step, retries);
  const resolved = C.resolveModel(picked, SW());
  const pick = resolved.hold ? picked : resolved;
  log(`model: ${pick.model} (${pick.why})`);
  // Fable may be unavailable/overloaded: the CLI falls back to Opus instead of failing the step.
  // 2.147.0: 시험장 모델 바꿔 시험(test-switches.mjs models) — 다른 저장소는 그대로.
  const swapped = swapModel(pick.model, env);
  if (swapped !== pick.model) log(`시험장 시험: 모델 ${pick.model} → ${swapped}`);
  // 2.148.0: 실제로 부를 이름으로(opus → claude-opus-5-6, core.mjs MODEL_IDS) — 시험장 바꿔 시험 다음.
  const modelArgs = C.modelIdArgs(swapModelArgs(pick.model === C.MODEL_FABLE ? `--model ${pick.model} --fallback-model ${C.MODEL_HEAVY}` : `--model ${pick.model}`, env));
  const shown = C.modelId(swapped);
  setOutput("model_args", modelArgs);
  setOutput("effort_args", C.effortArgs({ model: pick.model, mode, attempt, risky: !!C.riskOf(plan.steps.find((s) => s.id === step) ?? {}), env: withTestSwitches(env) }));   // 2.252.0: 만들기 단계 하나에만 붙는다
  setOutput("model", `${shown} (${pick.why})`);
}

async function prepare() {
  if (env.STEP === DRAFT_STEP) return prepareDraft(Number(env.ISSUE));
  const n = Number(env.ISSUE), mode = env.MODE, step = Number(env.STEP);
  // 2.100.9: 계획 형식이 깨진 것은 기다려도 안 고쳐진다 — 상태만 맞으면 바로 멈춤 이유를 넘긴다(전에는 15초 기다린 뒤 조용히 건너뜀).
  const ok = (v) => v?.state?.status === expectedStatus(mode) && v.state.step === step;
  const run = stepView(await loadRunExpecting(n, (r) => ok(stepView(r, step))), step);
  const st = run?.state;
  const broken = ok(run) ? C.brokenPlanReason(st, run.plan, run.planError) : null;
  if (broken) { setOutput("prep_error", broken); setOutput("prep_kind", "plan"); throw new Error(broken); }
  if (!run?.plan || !st || st.status !== expectedStatus(mode) || st.step !== step) {
    log(`skip: state=${st?.status} step=${st?.step} (expected ${expectedStatus(mode)} step ${step})`);
    setOutput("skip", "true");
    return;
  }
  if (C.personHeld(run.issue)) {   // 2.265.0: 맡긴 뒤 실행이 뜨기 전에 멈춰 둠 — AI를 쓰지 않고, 라벨을 떼면 순찰(R5)이 다시 맡긴다
    await holdWork(run, mode, C.HELD_WHY);
    setOutput("skip", "true");
    return;
  }

  let branch, prompt, ownPr = null;   // ownPr: 2.154.0 handoff 시험 — 고치는 회차의 이 스텝 PR
  if (mode === "implement") {
    branch = C.stepBranch(n, step, st.attempt ?? 1);
    // 2.100.6: 통합 브랜치가 지워졌으면 git fetch가 죽어 'Claude 작업 실행이 실패'로만 멈추고 PM 진단이 세 번 같은 실패를 되풀이했다
    // (12-13 시험장 #489). 아직 합쳐진 스텝이 없으면 main에서 다시 만들고, 있으면 앞 결과를 잃으니 사람이 판단하게 'branch'로 멈춘다.
    const rb = C.runBranch(n);
    if (!git("ls-remote", "--heads", "origin", `refs/heads/${rb}`)) {
      const merged = (await gh().get(`/pulls?state=closed&base=${encodeURIComponent(rb)}&per_page=100`)).filter((p) => p.merged_at);
      const why = C.missingRunBranch(rb, merged.length);
      if (why) {
        setOutput("prep_error", why);
        throw new Error(why);
      }
      git("fetch", "origin", "main");
      git("push", pushUrl(), `origin/main:refs/heads/${rb}`);
      log(`run branch ${rb} was missing; recreated from main (no merged step yet)`);
    }
    // 2.82.0: 오래된 통합 브랜치면 main을 먼저 합쳐 둔다(충돌 없거나 자동 정리될 때만) — 스텝 CI가 옛 설정·옛 테스트로 돌지 않게.
    const from = env.ORCH_RUN_CATCHUP === "off"
      ? (git("fetch", "origin", C.runBranch(n)), `origin/${C.runBranch(n)}`)
      : catchUpRunBranch({ git, runBranch: C.runBranch(n), pushUrl: pushUrl(), log }).sha;
    moveStaleStepBranch(branch);
    git("checkout", "-B", branch, from);
    let drafted = false;
    prompt = C.implementPrompt(run.plan, step, run.lane != null
      ? { passed: Object.keys(st.passed ?? {}).map(Number), concurrent: Object.keys(st.lanes ?? {}).map(Number).filter((k) => k !== step) }
      : null, { prior: (st.attempt ?? 1) > 1 ? await priorFindingsFor(n, step, st.attempt, null, run.state?.startedAt) : [] });   // 2.190.0 다시 만들기: 앞 시도 지적
    // 2.259.0: 모아 검수에서 돌아와 다시 만드는 것이면, 지적이 앞 스텝 코드에 있을 수 있다
    const before = (st.attempt ?? 1) > 1 && run.lane == null ? gathered(st.stepInfo) : [];
    if (before.length) prompt += `\n\n## 아직 검수 전인 앞 스텝\n스텝 ${before.join("·")}의 코드는 이미 이 갈래에 있지만 검수를 통과하지 않았고, 이 스텝의 PR에서 함께 검수받는다. 위 지적이 그 코드에 있으면 그것도 이번에 고친다.`;
    // 2.253.0 [시간]: 감사받는 동안 미리 쓴 초안이 있으면 풀어 놓고 이어 쓰게 한다(draft.mjs). 첫 스텝의 첫 시도만.
    if (draftOn(env) && (st.attempt ?? 1) === 1 && step === run.plan.steps[0].id && !isMockup(run.plan)) {
      const d = await takeDraft({ n, step: run.plan.steps[0], git, pushTo: pushUrl(), log });
      if (d) prompt = `${d.note}\n\n${prompt}`;
      drafted = !!d;
    }
    // 2.262.0 [시간]: 이어 쓸 초안이 없으면 코드와 테스트를 동시에 쓰게 한다(Codex는 하위 AI를 부르지 못해 직접 쓴다 — 지시에 있음)
    if (!drafted && !isMockup(run.plan) && !run.plan.short && splitStep(run.plan.steps.find((s) => s.id === step), { on: splitOn(env), attempt: st.attempt ?? 1 })) prompt += `\n\n${SPLIT_RULE}`;
  } else if (st.mergeMain) {
    // 최종 PR 충돌 해결: run 브랜치에 main을 합쳐 두고(충돌 표시 남김) Claude가 푼다. 패치노트 충돌은 기존 규칙으로 먼저 정리.
    const pr = await gh().get(`/pulls/${st.pr}`);
    branch = pr.head.ref;
    git("fetch", "origin", branch, "main");
    git("checkout", "-B", branch, `origin/${branch}`);
    setOutput("start_sha", git("rev-parse", "HEAD"));
    try { git("merge", "--no-ff", "--no-commit", "origin/main"); } catch { /* conflicts are expected */ }
    let conflicted = git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
    for (const f of conflicted.filter((x) => C.AUTO_RESOLVE_FILES.includes(x))) {
      const fixed = C.resolvePatchNotes(fs.readFileSync(f, "utf8"));
      if (fixed !== null) { fs.writeFileSync(f, fixed); git("add", f); }
    }
    conflicted = git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
    // 충돌 파일 목록: 커밋 전에 이 파일들에만 충돌 표시가 남았는지 본다(테스트 픽스처의 표시 문자열은 건드리지 않게).
    fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "merge-main"), conflicted.join("\n"));
    prompt = C.mergePrompt(run.plan, step, conflicted.length ? conflicted : st.mergeFiles);
  } else if (st.ciFix) {
    // 2.70.0 최종 PR CI 실패 수정: CI는 main과 합친 상태로 돌므로 충돌 없이 합쳐지면 합쳐 둔다(커밋은 commitAndPush).
    // 충돌이면 합치지 않는다 — 충돌은 handleFinalConflict 몫.
    const pr = await gh().get(`/pulls/${st.pr}`);
    branch = pr.head.ref;
    git("fetch", "origin", branch, "main");
    git("checkout", "-B", branch, `origin/${branch}`);
    setOutput("start_sha", git("rev-parse", "HEAD"));
    try {
      git("merge", "--no-ff", "--no-commit", "origin/main");
      fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "merge-main"), "");
    } catch {
      gitOk("merge", "--abort");
    }
    const ci = C.ciVerdict(await ro().all(`/commits/${pr.head.sha}/check-runs`), SELF_CHECKS);
    prompt = withToolGuide(C.finalCiFixPrompt(run.plan, ci.failed, C.ciLogFrom(await gh().all(`/issues/${pr.number}/comments`), pr.head.sha, OWNER)), run.plan, step, "fix", ci.failed);
  } else if (st.finalReviewFix) {
    // 2.93.0: 최종 PR 검수 지적 수정 — run 전체가 범위(앞 스텝 코드 지적도 고침). 'Step N만' 규칙이 붙은 스텝 지시를 쓰지 않는다.
    const pr = await gh().get(`/pulls/${st.pr}`);
    branch = pr.head.ref;
    git("fetch", "origin", branch);
    git("checkout", "-B", branch, `origin/${branch}`);
    const { inline, reviews } = await reviewFindingsFor(pr.number, pr.head.sha);
    prompt = withToolGuide(C.finalReviewFixPrompt(run.plan, { findings: inline, reviewBodies: reviews, round: st.retries ?? 1, maxRetries: run.plan.max_retries }), run.plan, step, "fix", []);
  } else {
    const pr = await gh().get(`/pulls/${st.pr}`);
    ownPr = pr;
    branch = pr.head.ref;
    git("fetch", "origin", branch);
    git("checkout", "-B", branch, `origin/${branch}`);
    const head = pr.head.sha;
    const { inline, reviews } = await reviewFindingsFor(pr.number, head);
    const ci = C.ciVerdict(await ro().all(`/commits/${head}/check-runs`), SELF_CHECKS);
    prompt = C.fixPrompt(run.plan, step, {
      round: st.retries, maxRetries: run.plan.max_retries, answer: !!answering(st), findings: inline, reviewBodies: [...reviews, ...(st.fixNote ? [st.fixNote] : [])], ciFailed: ci.failed,
      prior: await priorFindingsFor(n, step, st.attempt ?? 1, pr, run.state?.startedAt),   // 2.190.0 앞 회차·앞 시도 지적
      ciLog: ci.failed.length ? C.ciLogFrom(await gh().all(`/issues/${pr.number}/comments`), head, OWNER) : null,   // 2.165.0
    });
    prompt = withToolGuide(prompt, run.plan, step, "fix", ci.failed);
  }
  if (mode === "implement") prompt = withToolGuide(prompt, run.plan, step, "implement", []);
  if (st.askSaid) prompt += `\n\n${saidBlock(st.askSaid)}`;   // 2.263.0: 답한 뒤의 모든 고치기·다시 만들기에

  setOutput("skip", "false");
  setOutput("branch", branch);
  if (!st.mergeMain && !st.ciFix) setOutput("start_sha", git("rev-parse", "HEAD"));
  // 2.129.0 미리 검수: 어려운 스텝(동시 실행·대기 뒤 모양)이면 PR 열기 전에 다른 Claude 세션이 검수한다(prereview.mjs gate가 모양을 보고 정함).
  // 정식 검수와 같은 지시를 쓰려고 여기서 만들어 둔다. 변경 범위 기준은 이 작업의 시작 커밋.
  // 2.143.0 화면 시안: 미리 검수(검수 지시 파일이 없으면 건너뜀)·경우 표 검사를 하지 않는다는 표시. 금지 문구·검증 명령 검사는 그대로.
  // 2.263.0 짧은 길도 같다(경우 표·미리 검수 없음).
  if (isMockup(run.plan) || run.plan.short) { try { fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", MOCKUP_MARK), run.plan.short ? "짧은 길" : "화면 시안"); } catch (e) { log(`시안 표시 못 남김: ${e.message}`); } }
  // 2.206.0: 다른 스텝이 맡지 않은 문서를 빠뜨렸는지 구현 직후에 보도록(case-check.docMisses) 아직 안 끝난 스텝의 경로를 남긴다.
  else try { fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", C.LATER_PATHS_FILE), JSON.stringify(C.laterPaths(run.plan, step, run.state?.passed ?? st.passed))); } catch (e) { log(`남은 스텝 경로 못 남김: ${e.message}`); }
  if (mode === "implement" && !isMockup(run.plan) && !run.plan.short) {
    try { fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "review-base.md"), pytestRule(C.reviewPrompt(run.plan, step, git("rev-parse", "HEAD"), { reviewer: "claude", pre: true }), splitsPytest("."), C.PYTEST_TEXTS)); }
    catch (e) { log(`미리 검수 지시 못 만듦(건너뜀): ${e.message}`); }
    const together = preGather(run, step);   // 2.261.0: 모은 스텝을 함께 볼 때의 계획 보기(없으면 null)
    if (together) try { fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "review-base-group.md"), pytestRule(C.reviewPrompt(together, step, git("rev-parse", "HEAD"), { reviewer: "claude", pre: true }), splitsPytest("."), C.PYTEST_TEXTS)); }
    catch (e) { log(`모아 미리 검수 지시 못 만듦(이 스텝만 봄): ${e.message}`); }
    // 2.136.0: Codex 미리 검수용 지시와 결과 모양(정식 Codex 검수와 같은 것).
    // 2.150.0: Codex를 지금 쓸 수 없으면(OFF·한도 메모·로그인 없음·열쇠 없음 — core.codexUsable 한 곳 판단) Codex 지시를 만들지 않는다.
    //          지시 파일이 없으면 prereview gate가 codex=false를 내고 워크플로가 Codex 단계를 건너뛰어 바로 Claude가 미리 검수한다
    //          (전에는 한도 중에도 Codex를 불러 실패한 뒤 Claude로 넘어갔다).
    try {
      fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "prereview-schema.json"), JSON.stringify(C.REVIEW_SCHEMA));
      const memo = await repoCodexMemo();
      const cu = C.codexUsable({ sw: SW(), hasKey: hasCodexKey(), st: C.limitByMemo(st, memo), memoUntil: memo.until, memoWhy: memo.why });
      if (cu.ok) fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "review-base-codex.md"), C.reviewPrompt(run.plan, step, git("rev-parse", "HEAD"), { reviewer: "codex" }));
      else log(`Codex 미리 검수 안 함(${cu.why}${cu.until ? ` ~${cu.until}` : ""}) — 미리 검수는 Claude가 함`);
      if (cu.ok && together) fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "review-base-codex-group.md"), C.reviewPrompt(together, step, git("rev-parse", "HEAD"), { reviewer: "codex" }));
    } catch (e) { log(`Codex 미리 검수 지시 못 만듦(건너뜀): ${e.message}`); }
  }
  // 2.154.0 시험장 전용 handoff 시험(test-switches.mjs "handoff":true): 인수인계 글 양식을 handoff 다섯 절로 바꾸고 앞 글을 그대로 넘긴다.
  // 스위치가 꺼졌거나 다른 저장소면 이 블록을 건너뛰어 지시가 전과 글자 하나까지 같다(test-switches.test 'handoff 꺼짐').
  if (handoffOn(env) && !isMockup(run.plan)) {
    try { prompt = await applyHandoff(prompt, run, st, step, mode, ownPr); }
    catch (e) { log(`시험 스위치 handoff: 적용 못 함(전 양식 그대로): ${e.message}`); }
  }
  prompt = testsPrompt(prompt);
  const impl = env.IMPL === "codex" ? "codex" : "claude";
  setOutput("impl", impl);
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "work-prompt.md"), prompt);
  // 2.134.0: 구현 회차는 완료 기준 목록을 남긴다 — case-check가 번호마다 '(완료 N)' 줄이 표에 있는지 본다(허브 #668 재현 3차·9차).
  if (mode === "implement") {
    try { fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "done-when.json"), JSON.stringify(run.plan.steps.find((x) => x.id === step)?.done_when ?? [])); }
    catch (e) { log(`완료 기준 목록 못 남김(건너뜀): ${e.message}`); }
  }
  // Same step failed review twice: Codex (read-only) diagnoses the root cause before the next fix.
  const diagnose = mode === "fix" && !st.mergeMain && !st.ciFix && (st.retries ?? 0) >= 2 && (await codexOpen(gh(), SW(), env));   // 2.213.0: 한도면 원인 분석을 부르지 않음
  setOutput("diagnose", diagnose ? "true" : "false");
  if (diagnose) fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "diag-prompt.md"), C.diagnosePrompt(prompt));
  if (impl === "codex") {
    log("implementer: codex (Claude usage limit)");
    setOutput("model_args", "");
    setOutput("model", "codex (Claude 사용량 한도로 대체)");
    setOutput("prompt", prompt);
    return;
  }
  // 2.100.0: 시험장 시험 — 가짜 Claude 한도(test-switches.mjs). Claude를 부르지 않고 한도 대본만 남겨 limit.mjs·holdUntilLimit·Codex 대체를 진짜로 탄다.
  const fakeUntil = readTestSwitches(env)?.fakeClaudeLimitUntil;
  setOutput("fake_limit", fakeUntil ? "true" : "false");
  if (fakeUntil) {
    log(`시험장 시험: 가짜 Claude 사용량 한도(${fakeUntil}까지)`);
    fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "claude-execution-output.json"), fakeLimitTranscript(fakeUntil));
  }
  // Already dispatched: switches turned off since then do not stop it (drain); only swap a model that is OFF.
  setModel(run.plan, step, mode, { retries: mode === "implement" ? 0 : st.retries ?? 0, attempt: st.attempt ?? 1 });
  setOutput("prompt", prompt);
}

/**
 * 2.253.0 초안(draft.mjs): 감사받는 동안 첫 스텝을 미리 쓰는 작업의 준비. 엔진 상태는 바꾸지 않는다(시작했거나 취소됐는지만 읽음. 결과는 갈래 orch/draft-N에만).
 * 계획을 못 읽거나 쓸 모델이 꺼져 있으면 건너뛴다 — 그러면 예전처럼 시작할 때 처음부터 쓴다.
 */
async function prepareDraft(n) {
  const skip = (why) => { log(`초안 안 씀: ${why}`); setOutput("skip", "true"); };
  if (!draftOn(env)) return skip("스위치 꺼짐");
  const issue = await gh().get(`/issues/${n}`);
  const f = issue.state === "open" ? firstStep(issue.body, env) : null;
  if (!f) return skip("계획을 못 읽음");
  // 이 실행이 줄 서 있는 사이 취소됐거나, 감사가 끝나 진짜 구현이 시작했으면(그 뒤 멈췄거나 끝났어도) 쓰지 않는다. 감사 중인 계획에는 상태가 없다.
  if (C.isCalledOff(issue)) return skip("취소된 계획");
  if (C.personHeld(issue)) return skip(C.HELD_WHY);
  if (C.readState(issue.body, n)?.status) return skip("구현이 이미 시작됨");
  const gate = C.gateReason(SW());
  if (gate) return skip(gate);
  if (C.resolveModel(C.pickModel(f.plan, f.step.id), SW()).hold) return skip("쓸 모델이 꺼져 있음");
  const other = startDraft(f.step);
  if (other) return skip(other);
  setOutput("skip", "false");
  setOutput("start_sha", git("rev-parse", "HEAD"));
  const prompt = `${testsPrompt(withToolGuide(C.implementPrompt(f.plan, f.step.id), f.plan, f.step.id, "implement", []))}${splitStep(f.step, { on: splitOn(env) }) ? `\n\n${SPLIT_RULE}` : ""}\n\n${DRAFT_RULE}`;
  setOutput("impl", "claude");
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "work-prompt.md"), prompt);
  setModel(f.plan, f.step.id, "implement");
  setOutput("prompt", prompt);
}

/**
 * 2.190.0: 이 스텝의 앞 회차(지금 PR의 옛 커밋)·앞 시도(다시 만들기 전 PR들, 갈래 stepBranch(n, step, a))의 검수 지적(core.priorFindings).
 * 지시를 만드는 데 쓰는 덤이라 읽기가 실패하면 빈 목록(지금처럼 지금 커밋 지적만으로 고친다).
 */
async function priorFindingsFor(n, step, attempt, currentPr = null, since = null) {
  try {
    const prs = [];
    for (let a = 1; a < attempt; a++) {
      const found = await gh().get(`/pulls?state=all&head=${encodeURIComponent(`${OWNER}:${C.stepBranch(n, step, a)}`)}&per_page=10`).catch(() => []);
      // 이 저장소의 같은 갈래만, 그리고 이 run이 시작된 뒤 PR만 — 취소 뒤 다시 시작한 계획은 같은 갈래 이름을 다시 쓰므로 옛 계획의 PR(다른 지시)이 섞이지 않게.
      prs.push(...(Array.isArray(found) ? found : []).filter((p) => C.priorAttemptPr(p, { ref: C.stepBranch(n, step, a), repo: REPO, since })));
    }
    if (currentPr) prs.push(currentPr);
    const sources = [];
    for (const p of prs.slice(-6)) {
      sources.push({ prComments: await gh().all(`/pulls/${p.number}/comments`).catch(() => []), comments: await gh().all(`/issues/${p.number}/comments`).catch(() => []), head: p === currentPr ? p.head.sha : null });
    }
    // 지금 PR의 지금 커밋 지적은 '지금 지적' 절에 이미 들어가므로 뺀다(source.head, 다른 PR은 커밋이 달라 그대로).
    return C.priorFindings(sources);
  } catch (e) {
    log(`prior findings skipped: ${e.message}`);
    return [];
  }
}

/** 수정 지시에 넣을 검수 지적: 이 head의 Codex 앱 인라인 지적·리뷰 본문 + 이 head의 엔진 검수(Codex 직접·Claude) FAIL 지적. */
async function reviewFindingsFor(prNumber, head) {
  return C.reviewFindings({
    prComments: await gh().all(`/pulls/${prNumber}/comments`),
    reviews: await gh().all(`/pulls/${prNumber}/reviews`),
    comments: await gh().all(`/issues/${prNumber}/comments`),
    head,
  });
}

/** 2.24.0: 작업 checkout(cwd)에 설치된 스킬·에이전트와 impact-map으로 '이 스텝에서 쓸 도구'를 프롬프트 끝에 붙인다(모든 프로젝트 공통). */
function withToolGuide(prompt, plan, stepId, mode, ciFailed) {
  try {
    const step = plan.steps.find((s) => s.id === stepId);
    const impact = readImpactMap(".");
    const playwright = hasPlaywright(".");
    // 2.87.0: 화면 스텝(또는 경로 모름)이고 Playwright가 있으면 워크플로가 브라우저를 설치한다(engine-claude-work 'Playwright 브라우저').
    setOutput("screen", playwright && screenStep({ impact, step }) !== null ? "true" : "false");
    const g = toolGuide({ tools: readInstalledTools("."), impact, step, mode, ciFailed, playwright, screens: hasScreensScript(".") });
    if (g) log(`tool guide: ${g.split("\n").filter((l) => l.startsWith("- **")).length} required line(s)`);
    return g ? `${prompt}\n\n${g}` : prompt;
  } catch (e) {
    log(`tool guide skipped: ${e.message}`);
    return prompt;
  }
}

/**
 * 2.154.0 시험장 handoff 시험: 구현 회차는 통과한 앞 스텝 PR(본문·엔진 댓글)의 '안 한 것·남은 것'·'다음 단계가 알아야 할 것'을,
 * 고치는 회차(일반 스텝 수정)는 이 스텝 PR의 '정한 것과 이유'까지 그대로 넘긴다. 읽기 실패한 PR은 건너뛴다(글 없이 양식만 바뀜).
 */
async function applyHandoff(prompt, run, st, step, mode, ownPr) {
  const prev = [];
  let own = "";
  const readPr = async (num, names) => {
    const pr = await gh().get(`/pulls/${num}`, { allow404: true });
    if (!pr) return "";
    const comments = await gh().all(`/issues/${num}/comments`).catch(() => []);
    return C.latestHandoff(pr.body, comments, pr.user?.login ?? "", names);
  };
  if (mode === "implement") {
    for (const s of C.handoffPrevSteps(run.plan, st.passed, step, run.lane != null)) {
      const note = await readPr(s.pr, C.HANDOFF_NEXT).catch(() => "");
      if (note) prev.push({ ...s, note });
    }
  } else if (ownPr) {
    const comments = await gh().all(`/issues/${ownPr.number}/comments`).catch(() => []);
    own = C.latestHandoff(ownPr.body, comments, ownPr.user?.login ?? "", C.HANDOFF_OWN);
  }
  const r = C.handoffPrompt(prompt, { prev, own });
  log(r.applied
    ? `시험 스위치 handoff: 인수인계 글 handoff 양식 (앞 스텝 글 ${prev.length}개${own ? "·지난 회차 글 1개" : ""})`
    : "시험 스위치 handoff: 이 지시엔 인수인계 양식 줄이 없어 그대로");
  return r.prompt;
}

function readNote(file) {
  try {
    return fs.readFileSync(path.join(".orch", file), "utf8").trim();
  } catch {
    return "";
  }
}

/** 준비 단계가 남긴 표시: "화면 시안"·"짧은 길"(2.263.0), 보통 스텝이면 null. 둘이 같은 파일을 쓰므로 한쪽에만 할 일은 글로 가른다. */
const markedAs = () => { try { return fs.readFileSync(path.join(env.RUNNER_TEMP ?? ".", MOCKUP_MARK), "utf8").trim(); } catch { return null; } };

async function commitAndPush() {
  const branch = env.BRANCH, startSha = env.START_SHA, n = env.ISSUE, step = env.STEP;
  const blocked = readNote("BLOCKED.md");
  let summary = readNote("SUMMARY.md");
  const merging0 = fs.existsSync(path.join(env.RUNNER_TEMP ?? ".", "merge-main"));
  // 2.107.0 경우 먼저: .orch/CASES.md(코드보다 먼저 쓴 경우 표)를 지우기 전에 기계로 확인해 SUMMARY에 붙인다 — 검수자가 표와 빠진 것을 본다.
  // 모자라면 이미 같은 작업 안에서 'Claude (경우 표 채우기)'가 한 번 더 돌았다(engine-claude-work). 여기는 마지막 결과를 남길 뿐 막지 않는다.
  let caseNote = "";
  if (!blocked && !merging0 && startSha && markedAs() !== "짧은 길") {   // 2.263.0 짧은 길은 경우 표를 쓰지 않는다
    try {
      const { rows, res } = checkCasesNow({ startSha, mode: env.MODE, execFile: path.join(env.RUNNER_TEMP ?? ".", "claude-execution-output.json") });
      caseNote = casesNote(res, rows, { mode: env.MODE });
      if (res.needed) log(res.ok ? `경우 표 ✅ ${res.covered}/${res.real}` : `경우 표 모자람: ${res.problems.join(" / ")}`);
    } catch (e) { log(`경우 표 확인 실패(건너뜀): ${e.message}`); }
  }
  fs.rmSync(".orch", { recursive: true, force: true });
  // 2.138.0: 맨 위 '.orch…' 낙서 파일(추적 안 하는 것만)도 지운다(시험장 #830: .orch-msg.txt 커밋 → 범위 밖 FAIL).
  try {
    const fresh = [...git("ls-files", "--others", "--exclude-standard").split("\n"), ...git("diff", "--cached", "--name-only", "--diff-filter=A").split("\n")].filter(Boolean);
    const stray = C.strayOrchFiles([...new Set(fresh)]);
    for (const f of stray) fs.rmSync(f, { force: true });
    if (stray.length) log(`구현 AI가 만든 낙서 파일 지움: ${stray.join(", ")}`);
  } catch (e) { log(`낙서 파일 확인 실패(건너뜀): ${e.message}`); }
  // 2.102.0: 문장을 지우다 줄바꿈까지 지워 다음 줄이 앞 줄 끝에 붙은 곳을 원래 두 줄로 되돌린다(퀀트 #543: 검수 FAIL → 고치기 1회 7분).
  // 구현 AI의 스스로 검수는 뜻을 읽어 공백 실수를 놓쳤다. 되돌린 것은 SUMMARY에 적어 검수자도 본다. 충돌 해결(병합)은 건드리지 않는다.
  if (!blocked && !merging0 && startSha) {
    try {
      const lj = checkLineJoins(startSha, { fix: true });
      if (lj.found.length) {
        const fixedLine = lj.fixed.length ? `엔진이 붙은 줄 ${lj.fixed.reduce((a, f) => a + f.count, 0)}곳을 원래 두 줄로 되돌림: ${lj.fixed.map((f) => `${f.file} ${f.count}곳`).join(", ")}` : "";
        const leftLines = lj.left.map((j) => `붙은 줄 같음(자동으로 안 고침 — 코드는 일부러 줄을 합쳤을 수 있어 검수가 판단): ${describeJoin(j)}`);
        log([fixedLine, ...leftLines].filter(Boolean).join("\n"));
        const note = ["### 줄바꿈 확인 (엔진 자동, 2.102.0)", ...[fixedLine, ...leftLines].filter(Boolean).map((l) => `- ${l}`)].join("\n");
        summary = summary ? `${summary}\n\n${note}` : note;
      }
    } catch (e) { log(`붙은 줄 확인 실패(건너뜀): ${e.message}`); }
  }

  const wroteSummary = Boolean(summary);   // diff --stat은 AI가 SUMMARY를 썼을 때만(엔진 글만으로는 안 붙임)
  // 2.107.0: 엔진이 붙이는 글(경우 표 검사·diff --stat)은 6000자 자르기에 잘리지 않게 AI 글 쪽을 줄여 자리를 남긴다(#696 Codex P2).
  const aiBody = summary;
  // 2.129.0: 미리 검수 결과(엔진 글) — 정식 검수자가 미리 검수 지적이 고쳐졌는지 먼저 본다.
  let preNote = "";
  try { preNote = fs.readFileSync(path.join(env.RUNNER_TEMP ?? ".", "prereview-note.md"), "utf8").trim(); } catch { /* 미리 검수 안 함 */ }
  summary = fitSummary(aiBody, [caseNote, preNote].filter(Boolean));

  if (blocked) {
    setOutput("summary", summary.slice(0, 6000));
    setOutput("blocked", blocked.slice(0, 1500));
    setOutput("changed", "false");
    return;
  }

  const merging = fs.existsSync(path.join(env.RUNNER_TEMP ?? ".", "merge-main"));
  if (merging) {
    // 충돌 표시가 하나라도 남았으면 커밋하지 않는다.
    const files = fs.readFileSync(path.join(env.RUNNER_TEMP ?? ".", "merge-main"), "utf8").split("\n").filter((f) => f && fs.existsSync(f));
    const left = files.length ? gitOk("grep", "-n", "-I", "--no-index", "-E", "^(<<<<<<<|>>>>>>>)( |$)", "--", ...files) : "";
    if (left) {
      setOutput("summary", summary.slice(0, 6000));
      setOutput("blocked", `충돌 표시가 남아 병합하지 않았습니다: ${left.split("\n").slice(0, 5).join(" / ").slice(0, 400)}`);
      setOutput("changed", "false");
      return;
    }
  }
  git("add", "-A");
  // 2.105.0: SUMMARY 끝에 스텝 전체의 바뀐 파일(git diff --stat, 기준 = run 브랜치와 갈린 곳, 없으면 시작 커밋)을 붙인다 — 검수가 'diff 확인 기록 없음'으로
  // FAIL하지 않게(허브 #683). 병합 해결은 main 변경이 섞이므로 붙이지 않는다. 커밋 메시지에도 같이 들어가 검수가 `git log -1`로 본다.
  if (wroteSummary && !merging && startSha) {
    const base = gitOk("merge-base", `origin/${C.runBranch(n)}`, "HEAD") || startSha;
    const note = C.diffStatNote(gitOk("diff", "--cached", "--stat=100", "--no-renames", base), base);
    summary = fitSummary(aiBody, [caseNote, note]);   // 아래 6000자 자르기에 stat·경우 표 검사가 잘리지 않게
  }
  setOutput("summary", summary.slice(0, 6000));
  const staged = git("diff", "--cached", "--name-only");
  const claudeCommitted = git("rev-parse", "HEAD") !== startSha;
  // 2.20.0 도구 규칙(개선 4번): 이번 실행에서 바뀐 파일과 구현 Claude 실행 기록으로 확인. 병합 해결은 제외.
  const rules = merging ? "" : toolRulesReport(startSha, { execFile: path.join(env.RUNNER_TEMP ?? ".", "claude-execution-output.json"), git: gitOk });
  setOutput("tool_rules", rules);
  // The summary also goes into the commit message, so a recovery path can rebuild the PR body.
  const message = `Run #${n} step ${step}: ${merging ? "merge main (resolve conflicts)" : env.MODE === "fix" ? "address review findings" : "implement"}${summary ? `\n\n${summary}` : ""}${rules ? `\n\n${rules}` : ""}`;
  if (merging && fs.existsSync(".git/MERGE_HEAD")) git("commit", "-m", message);
  else if (staged) git("commit", "-m", message);
  else if (claudeCommitted && summary) git("commit", "--allow-empty", "-m", message);
  // 수정 회차에서 검수 지적이 SUMMARY(완료 기준 확인 기록)뿐이면 파일 변경 없이 SUMMARY만 고친다.
  // 그대로 두면 '새 커밋 없음'으로 멈추므로, 새 SUMMARY를 담은 빈 커밋으로 반영한다(2026-12-06, ai-teaching #189·#190).
  else if (env.MODE === "fix" && summary) git("commit", "--allow-empty", "-m", message);

  const newCommits = Number(git("rev-list", "--count", `${startSha}..HEAD`) || 0);
  const names = (...range) => git("diff", "--name-only", "--no-renames", "-z", ...range).split("\0").filter(Boolean);   // 2.253.0 -z: 한글이 든 이름을 git이 따옴표로 감싸 보호 경로 검사를 비켜 가지 않게
  const changedFiles = names(`${startSha}..HEAD`);
  // 병합이면 main에서 들어온 보호 경로 변경은 정상: main과 달라진 파일만 본다(구현 AI가 보호 경로를 바꿨는지).
  const prot = C.touchesProtected(merging ? names("origin/main", "HEAD") : changedFiles);
  if (prot.length) {
    setOutput("blocked", `보호 경로를 수정해 푸시하지 않았습니다: ${prot.join(", ")}`);
    setOutput("changed", "false");
    return;
  }
  if (changedFiles.length === 0 && !(env.MODE === "fix" && newCommits > 0)) {
    setOutput("changed", "false");
    return;
  }
  git("push", pushUrl(), `HEAD:refs/heads/${branch}`);
  setOutput("changed", "true");
}

async function resolveCodexThreads(prNumber) {
  const [owner, name] = REPO.split("/");
  const data = await gh().graphql(
    `query($owner:String!,$name:String!,$pr:Int!){repository(owner:$owner,name:$name){pullRequest(number:$pr){
      reviewThreads(first:100){nodes{id isResolved comments(first:1){nodes{author{login}}}}}}}}`,
    { owner, name, pr: prNumber },
  );
  const threads = data.repository.pullRequest.reviewThreads.nodes.filter(
    (t) => !t.isResolved && C.isCodexThreadAuthor(t.comments.nodes[0]?.author),   // 2.160.0: 로그인 전체 비교(앞부분만 보면 비슷한 이름도 통과)
  );
  for (const t of threads) {
    await gh().graphql(`mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id}}}`, { id: t.id });
  }
  return threads.length;
}

/** 2.20.0: 커밋 단계가 찾은 도구 규칙 위반 절을 PR 본문·수정 댓글의 요약 뒤에 붙인다. */
const withRules = (summary) => [summary ?? "", env.TOOL_RULES ?? ""].filter(Boolean).join("\n\n");

/** 2.258.0: 이 스텝 PR을 main으로 열까(one-pr.opensToMain). 못 읽으면 예전처럼 통합 갈래로. group(2.259.0): 이 PR에서 함께 검수할 스텝. */
async function startsOnMain(run, branch, group) {
  const f = { on: onePrOn(env), whole: coversPlan(run.plan.steps, { ...run.state, group }), lane: run.lane ?? null, mockup: isMockup(run.plan) };
  if (!opensToMain({ ...f, behind: 0 })) return false;
  const cmp = await gh().get(`/compare/main...${encodeURIComponent(branch)}`).catch((e) => (log(`compare with main failed: ${e.message}`), null));
  return opensToMain({ ...f, behind: cmp?.behind_by });
}

/** 2.259.0: 스텝 갈래가 통합 갈래에 더하는 줄 수. 모르면 null(파일이 300개면 GitHub이 잘라 준 것). */
async function addedLines(run, branch) {
  const files = (await gh().get(`/compare/${encodeURIComponent(C.runBranch(run.n))}...${encodeURIComponent(branch)}`).catch((e) => (log(`added lines of ${branch} unknown: ${e.message}`), null)))?.files;
  return Array.isArray(files) && files.length < 300 && files.every((f) => Number.isFinite(f.additions)) ? files.reduce((n, f) => n + f.additions, 0) : null;
}

/** 2.259.0 [시간]: 마지막이 아닌 스텝은 검수를 기다리지 않고 모으고(gather), 모은 것은 뒤 스텝과 함께 한 번에 검수한다(group). 판단은 gather.mjs. */
async function gatherFor(run, branch) {
  const st = run.state, mockup = isMockup(run.plan), on = gatherOn(env);
  const many = run.plan.steps.length > 1 && run.lane == null && !mockup && (on || gathered(st.stepInfo).length > 0);
  const lines = many ? await addedLines(run, branch) : null;
  return { lines, ...gatherPlan({ on, steps: run.plan.steps, step: st.step, stepInfo: st.stepInfo, lines, lane: run.lane ?? null, mockup, attempt: st.attempt ?? 1 }) };
}

/**
 * 2.261.0 [시간]: 미리 검수도 모아서 한 번. 앞 스텝마다 하던 미리 검수와 고치기가 두 단계 계획에서 평균 2분, 세 단계 계획에서 12분이었다(12-22~24, 11개). 모을지는 구현이 끝나 줄 수를 알아야
 * 정해지므로(gather.mjs gatherPre), 준비는 판단 자료를 적어 두기만 한다.
 * @returns 모은 스텝이 있으면 그것들과 이 스텝을 합친 계획 보기, 없으면 null
 */
function preGather(run, step) {
  const st = run.state, on = gatherOn(env), before = gathered(st.stepInfo), file = path.join(env.RUNNER_TEMP ?? ".", PRE_FILE);
  fs.rmSync(file, { force: true });
  if (run.plan.steps.length < 2 || run.lane != null || !(on || before.length)) return null;
  try { fs.writeFileSync(file, JSON.stringify({ on, steps: run.plan.steps.map((s) => ({ id: s.id })), step, stepInfo: st.stepInfo ?? {}, attempt: st.attempt ?? 1, start: git("merge-base", "HEAD", "origin/main") })); }
  catch (e) { log(`미리 검수를 모을 자료 못 남김(스텝마다 봄): ${e.message}`); return null; }
  return before.length ? groupView(run.plan, { ...st, step, group: [...before, step], status: "reviewing" }) : null;
}

async function openStepPR(run, branch, summary, note = "", tools = env.TOOLS ?? "") {
  const step = run.state.step;
  const step0 = run.plan.steps.find((s) => s.id === step);
  const { gather, group, lines } = await gatherFor(run, branch);
  const toMain = !gather && await startsOnMain(run, branch, group);
  const pr = await gh().post("/pulls", {
    title: `[run #${run.n}] Step ${step}: ${step0.title}`,
    head: branch,
    base: toMain ? "main" : C.runBranch(run.n),
    body: C.prBody(run.n, groupView(run.plan, { group, step, status: "reviewing" }), step, summary, tools, env.MODEL ?? "", { toMain, gather }),
  });
  const patch = { status: "reviewing", pr: pr.number, group, gather: gather ? { pr: pr.number, lines } : null, reviewRequestedAt: now(), nudged: [], codexReviewFor: null, codexFallbackFor: null, codexFallbackWhy: null, claudeReviewFor: null };
  await save(run, patch, `📝 Step ${step} PR #${pr.number}을 열었습니다${note}. ${gather ? "검수와 CI는 뒤 스텝과 모아서 한 번에 받습니다." : group ? `Step ${group.join("·")}을 모아 검수와 CI를 한 번에 받습니다.` : "검수와 CI를 기다립니다."}`);
  if (run.lane != null) await confirmLaneRecord(run, step, pr.number, patch);
  await prewriteNext(run.n, (r) => stepView(r, step)?.state?.pr === pr.number);
  // 2.17.0 (S5): ask for the review now, not when CI or the next patrol wakes the engine.
  await evaluatePR(pr.number).catch((e) => log(`review request after PR open failed (patrol retries): ${e.message}`));
  return pr;
}

/**
 * 2.23.6: 동시 실행 레인이 PR을 연 기록이 다른 레인의 저장에 덮여 사라지면(sandbox #52) 그 PR은 검수를 받지 못하고 순찰(R6,
 * 15분 뒤)까지 멈춘다. 저장 직후 다시 읽어 이 레인에 PR이 남았는지 확인하고, 레인이 아직 이 PR을 모르는 구현 상태면 한 번 더 저장한다.
 */
async function confirmLaneRecord(run, step, prNumber, patch) {
  const view = (r) => stepView(r, step)?.state;
  const back = await loadRunExpecting(run.n, (r) => view(r)?.pr === prNumber, undefined, 3, Number(env.ORCH_READ_WAIT_MS ?? 2000));
  const v = view(back);
  if (!v || v.pr === prNumber || v.status !== "implementing" || v.pr != null) return;
  log(`run #${run.n} step ${step}: PR #${prNumber} record was lost (lane still implementing) — saving it again`);
  await save(laneView(back, step), patch);
}

/**
 * Recovery for implement work that was pushed but never published (e.g. the publish job was lost).
 * Returns true if a PR was opened (or already exists) for the current step branch.
 */
async function recoverPushedWork(run) {
  const st = run.state;
  if (st.status !== "implementing") return false;
  const branch = C.stepBranch(run.n, st.step, st.attempt ?? 1);
  const ref = await gh().get(`/git/ref/heads/${encodeURIComponent(branch)}`, { allow404: true });
  if (!ref) return false;
  const cmp = await gh().get(`/compare/${encodeURIComponent(C.runBranch(run.n))}...${encodeURIComponent(branch)}`);
  if (!cmp.ahead_by) return false;
  const [owner] = REPO.split("/");
  const open = await gh().get(`/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  if (open.length) {
    const g = await gatherFor(run, branch), inRun = open[0].base?.ref === C.runBranch(run.n);   // 2.259.0: main으로 열린 PR은 모으지 않는다(검수 없이 main에 들어감)
    await save(run, { status: "reviewing", pr: open[0].number, group: g.group, gather: g.gather && inRun ? { pr: open[0].number, lines: g.lines } : null, reviewRequestedAt: now(), nudged: [], codexReviewFor: null, codexFallbackFor: null, codexFallbackWhy: null, claudeReviewFor: null },
      `♻️ Step ${st.step} PR #${open[0].number}을 찾아 검증 단계로 이어갑니다.`);
    await evaluatePR(open[0].number).catch((e) => log(`review request failed (patrol retries): ${e.message}`));
    return true;
  }
  const last = cmp.commits?.at(-1)?.commit?.message ?? "";
  const summary = last.includes("\n\n") ? last.slice(last.indexOf("\n\n") + 2) : "";
  await openStepPR(run, branch, summary, " (구현 결과를 복구해서)");
  return true;
}

async function publish() {
  if (env.SKIP === "true") return log("prepare skipped; nothing to publish");
  if (env.STEP === DRAFT_STEP) return log(`초안 쓰기 ${env.WORK_RESULT} — 엔진 상태는 바꾸지 않음`);   // 2.253.0
  const n = Number(env.ISSUE), mode = env.MODE, step = Number(env.STEP);
  const run = stepView(await loadRun(n), step);
  const st = run?.state;
  // 2.100.9: 성공한 작업의 구현자(Codex·Claude)는 멈출 때도 남긴다 — 재개 뒤 push된 결과로 PR을 열 때 검수자를 바르게 고르게(PR #649 검수).
  if (st?.status === expectedStatus(mode) && st.step === step && await haltBrokenPlan(run, env.WORK_RESULT === "success" && env.IMPL ? { impl: env.IMPL } : {})) return;
  if (!run?.plan || !st || st.status !== expectedStatus(mode) || st.step !== step) {
    return log(`state moved on (${st?.status}); not publishing`);
  }
  // 2.166.0: 지금 요청보다 먼저 맡긴 낡은 실행의 결과(특히 취소·실패)는 새 실행이 돌고 있는 run을 멈추지 않게 버린다.
  const workCreatedAt = env.GITHUB_RUN_ID ? (await ro().get(`/actions/runs/${env.GITHUB_RUN_ID}`).catch(() => null))?.created_at ?? null : null;
  if (C.staleWork({ runCreatedAt: workCreatedAt, requestedAt: st.dispatchedAt })) {
    return log(`work run ${env.GITHUB_RUN_ID} (created ${workCreatedAt}) is older than the latest dispatch (${st.dispatchedAt}); not publishing its ${env.WORK_RESULT} result`);
  }
  if (env.WORK_RESULT !== "success" && env.PREP_KIND === "plan") {
    // 2.100.9: 준비 때는 계획이 깨져 있었지만 지금은 읽힌다(그사이 사람이 고침) — 낡은 준비 오류로 멈추지 않고 다시 맡긴다.
    // 최종 PR 수정(충돌·CI·검수 지적) 실패 처리보다 먼저 봐야 그 표시(ciFix 등)와 원래 작업이 남는다(PR #649 검수).
    await save(run, { requestedAt: now(), redispatchedAt: null }, `▶️ 계획이 다시 읽혀 Step ${step} 작업을 다시 맡깁니다.`);
    return dispatchWork(run, mode);
  }
  // 2.117.0: 작업 준비 단계(저장소 내려받기·엔진 내려받기·준비)에서 GitHub 연결이 잠깐 끊겨 실패하면 사람이 orch:go를 다시
  // 붙일 때까지 멈췄다(12-19 시험장 #679·#685, 3분 동안 github.com 연결 실패). AI는 아직 아무것도 안 했으니 잠깐 기다렸다 다시 맡긴다.
  // 표시: 준비가 끝나야 나오는 branch 출력이 비었고, 준비가 알아낸 멈춤 이유·한도·열쇠 거절도 아님. 같은 회차에 최대 C.INFRA_RETRY_MAX번.
  if (C.infraFailure(env) && !(env.LIMIT_UNTIL && Date.parse(env.LIMIT_UNTIL) > Date.now())) {
    const key = `${step}:${mode}:${st.attempt ?? 0}:${st.retries ?? 0}:${st.mergeMain ? "m" : ""}${st.ciFix ? "c" : ""}${st.finalReviewFix ? "r" : ""}`;
    const tries = st.infraRetry?.key === key ? Number(st.infraRetry.n) || 0 : 0;
    if (tries < C.INFRA_RETRY_MAX) {
      await new Promise((r) => setTimeout(r, C.infraRetryWaitMs(tries, env.ORCH_INFRA_WAIT_MS)));
      await save(run, { infraRetry: { key, n: tries + 1 }, requestedAt: now(), redispatchedAt: null }, `🔁 Step ${step} 작업 준비(저장소·엔진 내려받기)가 GitHub 연결 문제로 실패해 잠깐 기다렸다 다시 맡깁니다 (${tries + 1}/${C.INFRA_RETRY_MAX}). AI는 아직 아무것도 하지 않았습니다.`);
      return dispatchWork(run, mode);
    }
  }
  // 최종 PR 충돌 해결이 실패하면 최종 PR을 살린 채 'final' 중단으로 둔다(재개 시 스텝을 다시 하지 않고 충돌 처리로 돌아감).
  if ((st.mergeMain || st.ciFix || st.finalReviewFix) && (env.WORK_RESULT !== "success" || env.BLOCKED || env.CHANGED !== "true")) {
    const until = env.WORK_RESULT !== "success" ? env.LIMIT_UNTIL : null;
    const why = until && Date.parse(until) > Date.now() ? "Claude 사용량 한도" : env.BLOCKED ? `Claude 보고: ${C.oneLine(env.BLOCKED, 300)}` : env.WORK_RESULT !== "success" ? `작업 실행 ${env.WORK_RESULT}` : "새 커밋 없음";
    // 2.92.2: 열쇠 거절(만료·취소)은 충돌·CI 탓이 아니다 → 사람 할 일에 새 열쇠 줄을 넣고 그대로 말한다(전에는 이 갈래가 먼저 끝나 줄도 안 생겼다).
    const keyRejected = env.WORK_RESULT !== "success" && env.CLAUDE_AUTH === "failed" && !(until && Date.parse(until) > Date.now());
    if (keyRejected) await noteClaudeAuth(gh(), REPO, true, log);
    const keyWhy = `Claude가 로그인 열쇠(CLAUDE_CODE_OAUTH_TOKEN)를 거절했습니다(만료·취소). 사람 할 일의 '새 열쇠 넣기'를 한 뒤 orch:go를 다시 붙여 주세요.`;
    if (st.finalReviewFix) {
      // 2.93.0: 최종 PR 검수 지적 수정이 안 되면 CI 수정처럼 최종 PR을 살린 채 'final' 중단(스텝을 다시 하지 않음).
      await save(run, { status: "finalizing", finalReviewFix: null, recheck: null, pr: null });
      return block(stepView(await loadRun(n), step), keyRejected ? `최종 PR 검수 지적을 고치는 중 ${keyWhy}` : `최종 PR 검수 지적을 자동으로 고치지 못했습니다 (${why}). 지적을 보고 고친 뒤 orch:go를 다시 붙이거나 직접 반영해 주세요.`, RUN_URL, "final");
    }
    if (st.ciFix) {
      // 2.70.0: 최종 PR CI 자동 수정이 안 되면 최종 PR을 살린 채 'final' 중단(재개하면 다시 최종 PR 판단으로).
      await save(run, { status: "finalizing", ciFix: null, recheck: null, pr: null });
      return block(stepView(await loadRun(n), step), keyRejected ? `최종 PR CI 실패를 고치는 중 ${keyWhy}` : `최종 PR CI 실패를 자동으로 고치지 못했습니다 (${why}). 원인을 고치고 orch:go를 다시 붙여 주세요.`, RUN_URL, "final");
    }
    await save(run, { status: st.mergeFrom ?? "finalizing", mergeMain: null, mergeFiles: null, pr: st.finalPr ?? st.pr });
    return block(stepView(await loadRun(n), step), keyRejected ? `최종 PR의 main 충돌을 푸는 중 ${keyWhy}` : `최종 PR이 main과 충돌해 자동 정리하지 못했습니다 (Claude 충돌 해결 실패 — ${why}). 충돌을 풀고 orch:go를 다시 붙여 주세요.`, RUN_URL, "final");
  }
  if (env.WORK_RESULT !== "success" && env.PREP_ERROR) return block(run, env.PREP_ERROR, RUN_URL, env.PREP_KIND || "branch");   // 2.100.6
  if (env.WORK_RESULT !== "success") {
    const until = env.LIMIT_UNTIL;
    if (until && Date.parse(until) > Date.now()) return holdUntilLimit(run, mode, until);
    if (env.CLAUDE_AUTH === "failed") {   // 2.89.0: 열쇠 만료·취소 → 사람 할 일에 새 열쇠 넣기 줄
      await noteClaudeAuth(gh(), REPO, true, log);
      return block(run, "Claude가 로그인 열쇠(CLAUDE_CODE_OAUTH_TOKEN)를 거절했습니다(만료·취소). 사람 할 일의 '새 열쇠 넣기'를 한 뒤 orch:go를 다시 붙여 주세요.", RUN_URL, "work");
    }
    return block(run, `Claude 작업 실행이 실패했습니다 (${env.WORK_RESULT}).`, RUN_URL, "work");
  }
  if (env.IMPL !== "codex") await noteClaudeAuth(gh(), REPO, false, log);   // 성공한 Claude 실행 → 열쇠 줄이 있으면 지움
  if (env.BLOCKED) return block(run, `Claude 중단 보고: ${C.oneLine(env.BLOCKED, 600)}`, RUN_URL, "work");
  if (env.CHANGED !== "true") {
    if (mode === "fix" && answering(st) === "ask") {   // 2.263.0: 사용자의 답이 지금 만든 그대로였다(위험한 일에 단 답이면 거절일 수 있어 아래에서 다시 묻는다) → 검수와 CI를 통과한 PR을 그대로 이어 간다
      await save(run, { status: "reviewing", askFix: null }, `✅ Step ${st.step}: 답해 주신 대로 이미 만들어져 있어 바꾼 것 없이 이어 갑니다.`);
      return evaluatePR(st.pr);
    }
    if (mode === "fix" && answering(st) === "danger") return block(run, DANGER_AGAIN, null, "ask", { askDanger: true, askHead: st.fixFrom });   // 2.266.0: PR은 그대로 두고, PM AI가 이어받지 않는다
    return block(run, mode === "fix" ? "수정 요청을 받았지만 새 커밋이 없습니다." : "변경 사항 없이 끝났습니다.", RUN_URL, "work");
  }

  if (env.IMPL) await save(run, { impl: env.IMPL });   // who wrote this step (review goes to the other AI when possible)
  if (mode === "implement") return openStepPR(run, env.BRANCH, withRules(env.SUMMARY));

  if (st.mergeMain) {
    if (env.SUMMARY || env.MODEL) await gh().post(`/issues/${st.pr}/comments`, { body: `${C.LOG_MARK}\n**main 충돌 해결 반영**${env.MODEL ? ` · 구현 모델: ${env.MODEL}` : ""}\n\n${env.SUMMARY ?? ""}` });
    await save(run, { status: st.mergeFrom ?? "finalizing", mergeMain: null, syncFor: null, mergeFiles: null },
      `🤝 Claude가 main 충돌을 풀어 최종 PR #${st.pr}에 푸시했습니다. CI가 통과하면 반영합니다.`);
    return;
  }

  if (st.recheck?.length) {
    const what = st.ciFix ? `CI 실패 수정 ${st.ciFixes ?? 1}회차 반영` : st.finalReviewFix ? `최종 PR 검수 지적 수정 ${st.retries}회차 반영` : `재검수 수정 ${st.retries}회차 반영`;
    if (env.SUMMARY || env.MODEL || env.TOOL_RULES) await gh().post(`/issues/${st.pr}/comments`, { body: `${C.LOG_MARK}\n**${what}**${env.MODEL ? ` · 구현 모델: ${env.MODEL}` : ""}\n\n${withRules(env.SUMMARY)}` });
    await save(run, { status: "rechecking", reviewRequestedAt: now(), ciFix: null },
      st.ciFix ? `🔍 최종 PR CI 실패를 고쳐 푸시했습니다. Claude가 최종 PR 전체를 다시 검수하고, CI까지 통과하면 반영합니다 (최종 PR #${st.pr}).`
        : st.finalReviewFix ? `🔍 최종 PR 검수 지적을 고쳐 푸시했습니다. Claude가 최종 PR 전체를 다시 검수하고, CI까지 통과하면 반영합니다 (최종 PR #${st.pr}).`
        : `🔍 재검수 지적을 고쳐 푸시했습니다. Claude가 다시 검수합니다 (최종 PR #${st.pr}).`);
    const pr = await gh().get(`/pulls/${st.pr}`);
    return evaluateRecheck(await loadRun(n), pr);
  }
  const resolved = await resolveCodexThreads(st.pr).catch((e) => (log("resolve threads failed", e.message), 0));
  if (env.SUMMARY || env.TOOLS || env.MODEL || env.TOOL_RULES) await gh().post(`/issues/${st.pr}/comments`, { body: `${C.LOG_MARK}\n**수정 ${st.retries}회차 반영**${env.MODEL ? ` · 구현 모델: ${env.MODEL}` : ""}\n\n${withRules(env.SUMMARY)}${env.TOOLS ? `\n\n### 도구 사용 (자동 기록)\n${env.TOOLS}` : ""}` });
  await save(run, { status: "reviewing", reviewRequestedAt: now(), nudged: [], codexReviewFor: null, codexFallbackFor: null, codexFallbackWhy: null, claudeReviewFor: null, askFix: null },
    `🔍 Step ${step} 수정 커밋을 푸시하고 재검증을 요청했습니다 (PR #${st.pr}, 기존 Codex 스레드 ${resolved}건 resolve).`);
  // 2.17.0 (S5): request the review on the new head right away.
  await evaluatePR(st.pr).catch((e) => log(`review request after fix failed (patrol retries): ${e.message}`));
}

// ---------------------------------------------------------------- main

// ---------------------------------------------------------------- claude-review: prepare / publish
// Runs with the workflow GITHUB_TOKEN only (no owner PAT): reads the plan, posts one verdict comment.

async function reviewPrepare() {
  const n = Number(env.ISSUE), prNumber = Number(env.PR), sha = env.SHA;
  let run = await loadRun(n, ro());
  // 2.23.0: 동시 실행 run이면 이 PR을 가진 레인으로 본다.
  const laneOf = isLaneRun(run?.state) ? Object.entries(run.state.lanes).find(([, l]) => l?.pr === prNumber)?.[0] : null;
  if (laneOf) run = laneView(run, laneOf);
  const st = run?.state;
  const pr = await ro().get(`/pulls/${prNumber}`, { allow404: true });
  const recheck = st?.status === "rechecking" && st.finalPr === prNumber;
  if (!run?.plan || !st || (st.status !== "reviewing" && !recheck) || st.pr !== prNumber || pr?.head.sha !== sha) {
    log(`skip review: state=${st?.status} pr=${st?.pr} head=${pr?.head.sha?.slice(0, 7)}`);
    setOutput("skip", "true");
    return;
  }
  setOutput("skip", "false");
  if (run.plan.short && !recheck) setOutput("short", "true");   // 2.266.0: 판정을 올릴 때 위험한 일 칸이 있는지 본다
  const base = `origin/${st.group && !recheck ? "main" : pr.base.ref}`;   // 2.259.0: 모아 검수는 앞 스텝이 이미 통합 갈래에 있어 main과 견줘야 모두 보인다
  // 2.92.0: 검수 기억 — 이 PR 앞선 커밋의 FAIL 지적을 검수자에게 넘긴다(읽기 실패면 없이 검수).
  const previous = recheck ? [] : C.previousFailFindings(await ro().all(`/issues/${prNumber}/comments`).catch((e) => (log(`previous findings read failed: ${e.message}`), [])), sha);
  if (env.REVIEWER === "codex") {
    // Direct Codex review (2.17.0): only step reviews; the final-PR re-check stays Claude's (the other AI).
    const tmp = env.RUNNER_TEMP ?? ".";
    fs.writeFileSync(path.join(tmp, "review-prompt.md"), C.reviewPrompt(run.plan, st.step, base, { reviewer: "codex", previous, said: st.askSaid }));
    fs.writeFileSync(path.join(tmp, "review-schema.json"), JSON.stringify(C.reviewSchema(run.plan)));
    return;
  }
  // 2.93.0: 최종 PR 검수 지적 수정 뒤 재검수는 고친 지적(그 커밋의 Codex 앱 인라인 지적 + 앞 커밋 엔진 FAIL 지적)을 먼저 확인한다.
  const finalReview = recheck && st.finalReviewFix ? await finalReviewFindings(prNumber, st.fixFrom, sha).catch((e) => (log(`final review findings read failed: ${e.message}`), [])) : null;
  const reasons = Object.fromEntries((st.recheck ?? []).map((id) => [id, C.provisionalReason(st.stepInfo?.[id])]).filter(([, r]) => r));
  // 2.266.0 짧은 길: 첫 검수는 둘이 동시에(부탁과 맞춰 보기 + 겹치는 조건과 다른 길(2.267.0)). 지적을 고친 뒤 다시 볼 때는 하나만.
  if (!recheck && run.plan.short && !previous.length) {
    const s = run.plan.steps.find((x) => x.id === st.step);
    fs.mkdirSync(".orch", { recursive: true });
    fs.writeFileSync(".orch/request.md", [run.plan.goal, run.plan.context, s.task, ...s.done_when, st.askSaid ? saidBlock(st.askSaid) : ""].filter(Boolean).join("\n\n"));
    fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "second-prompt.md"), pytestRule(C.secondReviewPrompt(run.plan, st.step, base), splitsPytest("."), C.PYTEST_TEXTS));
    setOutput("second", "true");
  }
  setOutput("prompt", pytestRule(recheck ? C.recheckPrompt(run.plan, st.recheck ?? [], base, { finalReview, reasons }) : C.reviewPrompt(run.plan, st.step, base, { previous, said: st.askSaid }), splitsPytest("."), C.PYTEST_TEXTS));
}

async function finalReviewFindings(prNumber, fixFrom, head) {
  const inline = (await ro().all(`/pulls/${prNumber}/comments`))
    .filter((c) => C.isTrustedCodex(c.user) && fixFrom && (c.commit_id === fixFrom || c.original_commit_id === fixFrom))
    .map((c) => ({ path: c.path, line: c.line ?? c.original_line ?? null, body: String(c.body ?? "").slice(0, 600) }));
  return [...inline, ...C.previousFailFindings(await ro().all(`/issues/${prNumber}/comments`), head)].slice(0, 15);
}

async function reviewPublish() {
  if (env.SKIP === "true") return;
  const sha = env.SHA;
  const reviewer = env.REVIEWER === "codex" ? "codex" : "claude";
  const ran = reviewer === "codex" ? env.CODEX_OK === "true" : env.CLAUDE_OUTCOME === "success";
  let parsed = null;
  try {
    parsed = ran ? C.parseReviewFile(fs.readFileSync(".orch/REVIEW.json", "utf8"), { short: env.SHORT === "true" }) : null;
  } catch { parsed = null; }
  if (env.SECOND === "true") {   // 2.266.0
    let second = null;
    try { second = C.parseReviewFile(fs.readFileSync(C.SECOND_REVIEW_FILE, "utf8")); } catch { /* 판정 없음 */ }
    parsed = C.mergeReviews(parsed, second, `Claude 실행 결과: ${env.CLAUDE_OUTCOME}`);
  }
  // 2.99.0: 임시 판정이 그대로면 끝나기 전에 멈춘 것 — FAIL이 아니라 판정 없음(ERROR)으로 올린다(같은 커밋 재검수).
  if (C.unfinishedReview(parsed)) parsed = { verdict: "ERROR", summary: C.REVIEW_UNFINISHED_ERROR, findings: [] };
  const verdict = parsed?.verdict ?? "ERROR";
  const why = reviewer === "codex" ? `Codex: ${C.oneLine(env.CODEX_NOTE || (env.CODEX_OK === "true" ? "결과 형식 오류" : "실행 실패"), 200)}` : `Claude 실행 결과: ${env.CLAUDE_OUTCOME}`;
  const summary = parsed?.summary ?? `검수 결과 파일이 없거나 형식이 잘못되었습니다 (${why}).`;
  await ro().post(`/issues/${env.PR}/comments`, {
    body: C.claudeReviewComment({ sha, verdict, summary, findings: parsed?.findings ?? [], asks: parsed?.asks ?? [], danger: parsed?.danger ?? [], runUrl: RUN_URL, tools: env.TOOLS ?? "", reviewer,
      limitUntil: verdict === "ERROR" ? C.validLimitUntil(reviewer === "codex" ? env.CODEX_LIMIT_UNTIL : env.CLAUDE_LIMIT_UNTIL) : null }),
  });
  log(`${reviewer} review ${verdict} for ${sha.slice(0, 7)}`);
}

/** 시험용(2.214.0): 주간 사용량 기록을 넣는다 — 흐름 시험이 일찍 풀린 한도 메모를 다루려고. 엔진은 시작 때 applyWeeklyLock으로만 채운다. */
export const setWeekReadingForTest = (r) => { WEEK_READING = r ?? null; };

export const commands = { event: onEvent, prepare, commit: commitAndPush, publish, watchdog, "review-prepare": reviewPrepare, "review-publish": reviewPublish };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  if (!commands[cmd]) {
    console.error(`usage: main.mjs ${Object.keys(commands).join("|")}`);
    process.exit(2);
  }
  applyWeeklyLock(process.env).then((r) => { WEEK_READING = r?.reading ?? null; return commands[cmd](); }).catch(async (e) => {   // 2.103.0: 주간 사용량 잠금을 먼저 읽음 · 2.175.0: 그 기록으로 한도 대기를 일찍 푼다
    if (RACE_ERRORS.has(e?.name)) return log(e.message);   // 2.100.5: 그새 취소된 run, 2.184.0: 그새 멈춘·끝난 run — 정상 종료
    console.error(e);
    process.exit(1);
  });
}
