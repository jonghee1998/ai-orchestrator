#!/usr/bin/env node
// 엔진 카나리 (엔진 2.16.0, docs/IMPROVE_2026-12.md PR2 2번). 허브 전용 — canary.yml이 main 반영·20분마다 부르고, 한 번 부르면 시험을 15분까지 지켜본다(2.90.2).
// 프로젝트는 엔진을 허브의 engine-stable에서 가져다 쓴다. main의 엔진이 바뀌면 바로 프로젝트로 가지 않고:
//   1) engine-canary를 그 커밋에 두고, 엔진 시험장(orch-sandbox, 호출 파일이 @engine-canary)에 1스텝 계획을 연다.
//   2) 그 계획이 끝까지(done) 가면 engine-stable을 그 커밋으로 옮긴다 → 그때부터 모든 프로젝트가 새 엔진을 쓴다.
//   3) 중단·취소되거나 2시간(본 주간 잠금 대기 시간은 빼고, Claude 한도에 걸리면 풀린 때부터 다시 셈) 안에 안 끝나면 허브에 "[canary] 중단" Issue를 열고, 그 커밋은 다시 시험하지 않는다(새 커밋을 기다림).
// 기록: 허브의 orch:canary Issue 본문 표식 <!-- orch-canary:v1 {...} --> (진행 중인 시험·실패한 커밋·마지막 통과).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { client } from "./orch/github.mjs";
import { readState, isCancelled } from "./orch/core.mjs";
import { probeWrite } from "./orch/token-check.mjs";
import { isoTime } from "./health.mjs";
import { readWeeklyLock } from "./orch/weekly-lock.mjs";
import { isWeeklyLock } from "./orch/core.mjs";
import { TEST_FILE } from "./orch/test-switches.mjs";
import { changedPaths, fileEntriesOk, COMPARE_FILES_CAP } from "./deploy-verify.mjs";
import { writeMarker, readMarker, stripMarkers } from "./orch/markers.mjs";   // 2.159.0 표식 한 곳
import { SHA_RE } from "./orch/ci-reuse.mjs";
import { ENDED } from "./orch/reconcile.mjs";

export const ENGINE_PATH_RE = /^(scripts\/orch\/|\.github\/workflows\/engine-|\.github\/actions\/)/;
export const TIMEOUT_MIN = 120;
export const KICK_AFTER_MIN = 15;   // 계획이 시작 안 됐으면(orch:go 이벤트를 놓침) 라벨을 다시 붙인다
/**
 * 2.211.0: 시작한 시험이 이 시간을 넘기면 시험장 순찰을 깨운다(한 번 부를 때 한 번). 시험장은 정기 순찰이 없어(keeper.mjs), 구현·검수 작업이 GitHub 호출 한도 같은 것으로
 * 죽으면 다시 맡길 것이 없다. 12-23 20:58 KST 시험장 #1429의 두 구현이 한도로 죽은 뒤 48분 동안 아무 일도 안 일어났고, 그동안 새 엔진 셋이 모든 프로젝트에 못 갔다
 * (그대로면 2시간 제한까지). 보통 시험은 15분 안에 끝난다.
 */
export const WAKE_AFTER_MIN = 15;
// 2.90.2: 한 번 부를 때 시험을 이만큼 지켜보며 끝나면 바로 옮긴다. 전에는 시험장 계획이 5분 만에 끝나도
// 다음 정기 실행(:11·:31·:51, GitHub이 늦추면 더)까지 평균 11분, 길게 17분을 기다려야 모든 프로젝트에 새 엔진이 갔다.
export const FOLLOW_MIN = 15;
export const FOLLOW_EVERY_MS = 15_000;   // 2.144.1: 30초 → 15초(시험이 끝난 뒤 옮기기까지 평균 15초 → 7초)

/**
 * 2.235.0: 새 시험을 열려면 엔진 토큰의 시간당 몫(5,000번)이 이만큼 남아 있어야 한다. 시험과 모든 프로젝트가 같은 토큰을 쓴다.
 * 12-24 03:50~04:19 KST: 시험이 5분마다 이어져 몫이 다 차, 엔진이 29분 동안 GitHub를 못 썼다(퀀트 #748은 04:00에 검수를 통과하고도 19분 멈춤). 시험 하나에 약 280번(12-24 03:20~03:47 잰 값)이 든다.
 * 미리 시험은 합친 뒤 옮기기를 5분쯤 당길 뿐이고 12-23에 73번 중 19번만 쓰였다 → 몫이 넉넉할 때만. 정식 시험은 프로젝트 몫만 남기고 연다.
 */
export const START_QUOTA = 1000, PRE_QUOTA = 3500;

/** 2.90.2: 이번 차례가 끝난 뒤 다시 볼지. 다시 보면 기다릴 ms, 그만이면 null. pass 뒤에는 바로 다시 봐서 쌓인 다음 엔진 시험을 연다. */
export function followNext(action, nowMs, untilMs) {
  if (nowMs >= untilMs) return null;
  if (action === "pass" || action === "pass-tree" || action === "pre-pass" || action === "pre-fail") return 0;
  if (action === "wait" || action === "start" || action === "kick" || action === "pre-start") return FOLLOW_EVERY_MS;
  return null;
}
export const LABEL = "orch:canary";

export const FUTURE_SKEW_MIN = 10;   // 시작 시각이 지금보다 이 분 '넘게' 미래면 깨진 기록(정확히 이 분은 아님)
const posInt = (x) => Number.isInteger(x) && x > 0;
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** 기록 읽기: 깨진 항목은 버리고 유효한 것만 남긴다(표식 없음·JSON 깨짐은 { failed: [] }). */
export function readCanary(body) {
  const s = readMarker(body, "canary");
  if (!isObj(s)) return { failed: [] };
  const out = { ...s, failed: Array.isArray(s.failed) ? s.failed.filter((x) => typeof x === "string" && SHA_RE.test(x)) : [] };
  if ("pre" in s) {
    if (!Array.isArray(s.pre)) delete out.pre;
    else {
      out.pre = s.pre.filter((p) => isObj(p) && typeof p.sha === "string" && SHA_RE.test(p.sha) && typeof p.tree === "string" && p.tree !== "" && posInt(p.pr)).map((p) => {
        const { issue, at, ...rest } = p;
        return { ...rest, ...(posInt(issue) ? { issue } : {}), ...(typeof at === "string" ? { at } : {}) };
      });
    }
  }
  return out;
}
export const canaryMarker = (st) => writeMarker("canary", st);

/**
 * 2.144.1 미리 시험: 엔진 파일(ENGINE_PATH_RE)만으로 만든 지문. PR head에서 미리 통과한 엔진과 합친 뒤 main 엔진이 같은지 본다.
 * @param tree GET /git/trees/{sha}?recursive=1 응답. 잘렸거나(truncated) 못 읽으면 null(미리 시험 결과를 안 씀).
 */
export function engineTree(tree) {
  if (!tree || tree.truncated || !Array.isArray(tree.tree)) return null;
  const lines = tree.tree.filter((e) => e.type === "blob" && ENGINE_PATH_RE.test(e.path)).map((e) => `${e.mode} ${e.path} ${e.sha}`).sort();
  if (!lines.length) return null;
  return crypto.createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}
export const PRE_KEEP = 5;
/** 2.146.4: 엄격 지문(engineTreeStrict)으로 만든 st.pre·trial 기록의 표식. 표식 없는 옛 기록은 재사용·중복 판단에 쓰지 않는다. */
export const PRE_FP_V = 2;
/** 지문이 tree이고 엄격 지문 표식(v)이 있는 미리 통과 기록만(비어 있는 tree는 빈 배열). 마지막 항목이 가장 새 기록. */
export const freshPre = (pre, tree) => (tree ? (Array.isArray(pre) ? pre : []).filter((p) => p?.v === PRE_FP_V && p.tree === tree) : []);

const TREE_TYPES = new Set(["blob", "tree", "commit"]);
/**
 * 2.147.0 엄격 지문(engineTree는 그대로). 2.146.4부터 compare 대체 대조 + pass-tree 재사용(main 지문) + 미리 시험 시작(후보 PR 지문)에 쓴다.
 * engineTree는 type이 'blob'이 아닌 항목을 조용히 빼서 깨진 응답끼리 지문이 같아질 수 있다 — 여기서는 항목 하나라도
 * 형식이 틀리면(엔진 경로 아닌 것 포함) 전체를 null로 한다. 잘림(truncated가 정확히 false가 아님)·엔진 blob 0개도 null.
 */
export function engineTreeStrict(tree) {
  if (!isObj(tree) || tree.truncated !== false || !Array.isArray(tree.tree)) return null;
  let engineBlobs = 0;
  for (const e of tree.tree) {
    if (!isObj(e) || typeof e.path !== "string" || e.path === "" || typeof e.type !== "string" || !TREE_TYPES.has(e.type)) return null;
    if (e.type !== "blob" || !ENGINE_PATH_RE.test(e.path)) continue;
    if (typeof e.mode !== "string" || !/^[0-7]{6}$/.test(e.mode)) return null;
    if (typeof e.sha !== "string" || !SHA_RE.test(e.sha)) return null;
    engineBlobs++;
  }
  return engineBlobs ? engineTree(tree) : null;
}

/**
 * 2.147.0: engine-stable…main compare 응답에서 바뀐 엔진 파일. 목록을 믿을 수 없으면(형식·상태·잘림·깨진 항목)
 * '변경 없음'으로 치지 않고 { trusted: false, reason }을 돌려준다. diverged·behind는 목록 검사보다 먼저 본다.
 */
export function compareEngineChange(cmp, stableRef = "engine-stable") {
  if (!isObj(cmp)) return { trusted: false, reason: "응답 형식" };
  if (cmp.status === "diverged" || cmp.status === "behind") return { trusted: true, changed: [`(${stableRef}가 main 뒤가 아님: ${cmp.status})`] };
  if (cmp.status !== "ahead" && cmp.status !== "identical") return { trusted: false, reason: "비교 상태" };
  if (!Array.isArray(cmp.files)) return { trusted: false, reason: "파일 목록 없음" };
  if (!fileEntriesOk(cmp.files)) return { trusted: false, reason: "파일 항목 깨짐" };
  if (cmp.files.length >= COMPARE_FILES_CAP) return { trusted: false, reason: `파일 목록 ${COMPARE_FILES_CAP}개 상한 — 잘렸을 수 있음` };
  return { trusted: true, changed: [...new Set(changedPaths(cmp.files).filter((f) => ENGINE_PATH_RE.test(f)))] };
}

/** Claude 5시간 한도보다 조금 넉넉하게. 이보다 먼 시각(깨진 값·주간 한도)은 기다리지 않는다 — 새 엔진 반영이 며칠씩 막히지 않게. */
export const LIMIT_WAIT_MAX_MIN = 6 * 60;
/** 진행 중 시험 기록이 멀쩡하면 null, 깨졌으면 { reason, pre }(pre: 미리 시험으로 보고 pre-fail로 끝낼지). decide와 tick이 같이 쓴다. */
export function trialProblem(t, nowMs) {
  const pre = isObj(t) && posInt(t.pr);
  const bad = (reason, forcePre = pre) => ({ reason, pre: forcePre });
  if (!isObj(t)) return bad("형식", false);
  if (typeof t.sha !== "string" || !SHA_RE.test(t.sha)) return bad("커밋");
  if (!posInt(t.issue)) return bad("시험장 번호");
  if (t.pr !== undefined && !posInt(t.pr)) return bad("PR 번호", false);
  if (t.tree !== undefined && !("pr" in t)) return bad("PR 번호(지문만 남음)", false);
  if (posInt(t.pr) && !(typeof t.tree === "string" && t.tree !== "")) return bad("미리 시험 지문", true);
  const started = isoTime(t.startedAt);
  if (Number.isNaN(started)) return bad("시작 시각");
  if (started > nowMs + FUTURE_SKEW_MIN * 60_000) return bad("시작 시각이 미래");
  // 2.222.0 Claude 한도: resumeAt(풀리는 시각)은 시작 뒤이고 limitEnd가 받는 6시간 안이어야 한다 — 먼 값이면 끝없이 기다린다.
  if (t.resumeAt !== undefined && !(isoTime(t.resumeAt) >= started && isoTime(t.resumeAt) <= nowMs + (LIMIT_WAIT_MAX_MIN + FUTURE_SKEW_MIN) * 60_000)) return bad("한도 풀리는 시각");
  // 주간 잠금 대기: lockSince(잠금 대기를 처음 본 시각)·pausedMin(끝난 대기 합계, 분). 키가 없거나 값이 undefined면 '잠금 중 아님'·0.
  const lockMs = t.lockSince === undefined ? null : isoTime(t.lockSince);
  if (lockMs !== null && (Number.isNaN(lockMs) || lockMs < started || lockMs > nowMs + FUTURE_SKEW_MIN * 60_000)) return bad("잠금 시작 시각");
  if (t.pausedMin !== undefined) {
    // Number.isFinite는 문자열·null·true·NaN·Infinity도 거른다.
    if (!Number.isFinite(t.pausedMin) || t.pausedMin < 0) return bad("잠금 대기 시간");
    // 중복 대기 방지: 끝난 대기는 지금 잠금 시작 전(없으면 지금까지)의 경과를 넘을 수 없다(정수 ms, 오차 허용 없음).
    const capMs = Math.max(0, (lockMs ?? nowMs) - started);
    if (Math.round(t.pausedMin * 60_000) > capMs) return bad("잠금 대기 시간");
  }
  return null;
}

/**
 * 진행 중 trial의 실행 시간(정수 ms)과 잠금 대기 기록 패치. trialProblem을 통과한 trial만 넣는다.
 * 잠금은 카나리가 '본' 차례 사이에서만 잰다 — 두 차례 사이에서 시작·끝나 못 본 잠금은 빼지 않는다(실행 시간에 포함, 실패 쪽).
 * @returns {{ runMs, pausedMs, locked, patch }} patch: 잠금 중 첫 차례면 { lockSince }(끝난 합계가 겹치면 잘린 pausedMin도), 해제 차례면 { lockSince: undefined, pausedMin }, 아니면 null
 */
export function trialClock(t, sandbox, nowMs) {
  const startedMs = isoTime(t.startedAt);
  const elapsedMs = nowMs - startedMs;
  let pausedMs = t.pausedMin === undefined ? 0 : Math.round(t.pausedMin * 60_000);
  const lockMs = t.lockSince === undefined ? null : isoTime(t.lockSince);
  const held = sandbox?.state?.held;
  const locked = isWeeklyLock(held?.reason);
  let patch = null;
  if (locked) {
    if (lockMs === null) {
      const sinceMs = isoTime(held.since);
      // 규칙 (3): held.since가 읽히고 지금 이하면 그 값, 아니면(깨짐·미래) 지금. 시작 시각보다 이르게 두지 않는다.
      const lockSinceMs = Math.max(!Number.isNaN(sinceMs) && sinceMs <= nowMs ? sinceMs : nowMs, startedMs);
      patch = { lockSince: new Date(lockSinceMs).toISOString() };
      // 규칙 (3)·(5) 충돌 해결: 끝난 대기 합계가 이번 잠금 시작 전 경과(lockSince−startedAt)보다 크면 겹친 것이다.
      // 겹친 부분은 이번 잠금 구간이 해제 때 다시 더하므로 합계를 그 상한으로 잘라 함께 저장한다(다음 차례 규칙 (5) 통과).
      const capMs = lockSinceMs - startedMs;
      if (pausedMs > capMs) {
        pausedMs = capMs;
        patch.pausedMin = capMs / 60_000;
      }
    }
  } else if (lockMs !== null) {
    // 해제: 이번 대기를 더하되 합계는 시작부터 지금까지 경과를 넘기지 않는다(저장값이 다음 차례 검증을 통과하게).
    pausedMs = Math.min(pausedMs + Math.max(0, nowMs - lockMs), Math.max(0, elapsedMs));
    patch = { lockSince: undefined, pausedMin: pausedMs / 60_000 };
  }
  return { runMs: Math.max(0, elapsedMs - pausedMs), pausedMs, locked, patch };
}

/**
 * 2.222.0: 시험장 계획의 어느 스텝이든 풀리는 시각이 적힌 대기(Claude 사용량 한도, held.until)에 걸려 있으면 가장 늦은 시각, 아니면 null.
 * 두 스텝이 모두 끝나야 시험이 끝나므로 한 스텝만 걸려도 시험은 그때까지 끝날 수 없다. 상위 held는 레인 사본이라 함께 봐도 같다.
 */
export function limitEnd(state, nowMs) {
  const holds = [state?.held, ...(isObj(state?.lanes) ? Object.values(state.lanes).map((l) => l?.held) : [])].filter((h) => !isWeeklyLock(h?.reason));
  const ends = holds.map((h) => isoTime(h?.until)).filter((ms) => ms > nowMs && ms <= nowMs + LIMIT_WAIT_MAX_MIN * 60_000);
  return ends.length ? Math.max(...ends) : null;
}

/** trial에 trialPatch를 적용한다. 값이 undefined인 키는 지워 기록 JSON에 남지 않게 한다. */
export function patchTrial(t, patch) {
  const out = { ...t, ...(patch ?? {}) };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

/** 시험장 Issue 번호: 진행 중 시험이 객체이고 issue가 양의 정수일 때만, 아니면 null. */
export function sandboxIssue(st) {
  const t = st?.trial;
  return isObj(t) && posInt(t.issue) ? t.issue : null;
}

/** fail·pre-fail 분기가 깨진 trial에서도 예외 없이 쓰는 값(부작용 없음). */
export function failEffects(st) {
  const t = st.trial;
  const okSha = isObj(t) && typeof t.sha === "string" && SHA_RE.test(t.sha);
  return {
    sha7: okSha ? t.sha.slice(0, 7) : "(기록 깨짐)",
    cancelIssue: sandboxIssue(st),
    prComment: isObj(t) && posInt(t.pr) ? t.pr : null,
    failed: okSha ? [...st.failed, t.sha].slice(-20) : st.failed,
  };
}

export const PARALLEL_MAX = 4;   // scripts/orch/core.mjs parallelCap의 상한과 같음
/** 2.147.0: 시험장 state.parallel이 통과할 값인지 — 정수 2~4만(문자열·소수·범위 밖·NaN은 아님). */
export function parallelOk(p) {
  return Number.isInteger(p) && p >= 2 && p <= PARALLEL_MAX;
}

/**
 * 이번 차례에 할 일.
 * @param st       기록(readCanary)
 * @param mainSha  허브 main 커밋
 * @param changed  engine-stable…main 사이에 바뀐 엔진 파일(없으면 []), engine-stable이 없으면 ["(engine-stable 없음)"]
 * @param sandbox  진행 중인 시험의 시험장 Issue {state, labels, open} (시험이 없으면 null)
 * @param ready    시험장 호출 파일이 @engine-canary를 쓰는지
 * @param mainTree main 엔진 엄격 지문(engineTreeStrict), 못 믿으면 null
 * @param quota    2.235.0 엔진 토큰의 남은 시간당 몫(모르면 null → 전처럼 연다)
 * @param candidate 2.144.1 미리 시험 후보 {sha, pr, tree} — 엔진을 바꾸는 PM PR의 head. main에 옮길 엔진이 없을 때만 연다.
 */
export function decide({ st, mainSha, changed, sandbox, ready, nowMs, mainTree = null, candidate = null, locked = "", quota = null }) {
  const short = (min) => Number.isInteger(quota) && quota < min;
  const t = st.trial;
  if (t) {
    const bad = trialProblem(t, nowMs);
    if (bad) return { action: bad.pre ? "pre-fail" : "fail", reason: `진행 중 시험 기록이 깨짐(${bad.reason})` };
    if (t.pr) {   // 미리 시험(PR head): 통과해도 engine-stable은 안 옮기고 지문만 기록 — 합친 뒤 main 엔진이 같으면 바로 옮긴다
      const r = decide({ st: { ...st, trial: { ...t, pr: undefined } }, mainSha, changed, sandbox, ready, nowMs, locked });
      if (r.action === "pass") return { action: "pre-pass", reason: `미리 시험 통과(PR #${t.pr}, ${r.reason})` };
      if (r.action === "fail") return { action: "pre-fail", reason: `미리 시험 실패(PR #${t.pr}): ${r.reason}` };
      return r;   // wait·kick은 안쪽 trialPatch(잠금 대기 기록)를 그대로 전달
    }
    const kicks = t.kicks === undefined ? 0 : Number.isInteger(t.kicks) && t.kicks >= 0 ? t.kicks : null;   // 깨진 kicks면 더 붙이지 않음
    const status = sandbox?.state?.status;
    // 2.23.3: 동시 실행(기본 2)으로 돌지 않았으면 통과가 아니다 — 동시 실행 경로를 안 거친 엔진이 모든 프로젝트로 가지 않게.
    if (status === "done" && !parallelOk(sandbox.state.parallel)) {
      const p = sandbox.state.parallel;
      if (p === 1 || p === null || p === undefined) return { action: "fail", reason: `시험장 #${t.issue}이 스텝 동시 실행 없이 끝남(시험장 ORCH_PARALLEL이 1이거나 엔진이 동시 실행을 고르지 않음)` };
      return { action: "fail", reason: `시험장 #${t.issue}의 동시 실행 값이 정수 2~${PARALLEL_MAX}가 아님(${String(JSON.stringify(p)).slice(0, 40)})` };
    }
    if (status === "done") return { action: "pass", reason: `시험장 #${t.issue} 완료(동시 실행 ${sandbox.state.parallel})` };
    if (status === "blocked" || status === "cancelled") return { action: "fail", reason: `시험장 #${t.issue} ${status === "blocked" ? "중단" : "취소"}${sandbox.state.reason ? `: ${String(sandbox.state.reason).slice(0, 200)}` : ""}` };
    if (sandbox && !sandbox.open) return { action: "fail", reason: `시험장 #${t.issue}이 끝나지 않고 닫힘` };
    // 2.146.0: 시험장 계획이 주간 사용량 잠금으로 대기 중이면 엔진 탓이 아니다 — 2시간 제한으로 실패 처리하지 않고 잠금이 풀리기를 기다린다.
    // 잠금 대기 시간은 실행 시간(2시간 제한·kick)에서 뺀다. 모든 비교는 정수 ms(분끼리 빼면 부동소수 오차).
    // 2.222.0: Claude 한도에 걸리면 풀리는 시각(resumeAt)을 적어 두고, 그때부터 2시간을 다시 센다. 쉰 시간을 따로 재지 않아 카나리가 언제 보았든 결과가 같다.
    const end = limitEnd(sandbox?.state, nowMs), clock = trialClock(t, sandbox, nowMs);
    const had = t.resumeAt === undefined ? -Infinity : isoTime(t.resumeAt);
    // 한도 뒤에 주간 잠금이 이어졌다 풀리면(lockSince를 지우는 차례) 그때부터 다시 센다 — 안 그러면 잠금 시간이 일한 시간으로 들어간다.
    const unlocked = t.lockSince !== undefined && !clock.locked && had > -Infinity;
    const resumeMs = Math.max(end ?? -Infinity, had, unlocked ? nowMs : -Infinity);
    if (resumeMs > had) clock.patch = { ...clock.patch, resumeAt: new Date(resumeMs).toISOString() };
    clock.runMs = Math.max(0, Math.min(clock.runMs, nowMs - resumeMs));
    const mins = (ms) => Math.round(ms / 60_000);
    const from = resumeMs > -Infinity ? " (Claude 한도가 풀린 때부터 셈)" : "";
    const ex = from + (clock.pausedMs > 0 ? ` (주간 잠금 대기 ${mins(clock.pausedMs)}분 제외)` : "");
    const patch = clock.patch ? { trialPatch: clock.patch } : {};
    if (clock.locked) return { action: "wait", reason: `시험장 #${t.issue}이 주간 잠금으로 대기 중 — 풀리면 이어서 시험(${mins(nowMs - isoTime(t.startedAt))}분)${ex}`, ...patch };
    if (nowMs < resumeMs) return { action: "wait", reason: `시험장 #${t.issue}이 Claude 사용량 한도로 대기 중 — 풀리면 그때부터 다시 셈`, ...patch };
    if (clock.runMs > TIMEOUT_MIN * 60_000) return { action: "fail", reason: `${TIMEOUT_MIN / 60}시간 안에 안 끝남 (상태 ${status ?? "시작 전"})${ex}` };
    const started = status || (sandbox?.labels ?? []).some((l) => l === "orch:run" || l === "orch:wait");
    if (!started && kicks !== null && clock.runMs > KICK_AFTER_MIN * (kicks + 1) * 60_000 && kicks < 2) return { action: "kick", reason: `시작 신호를 놓쳐 orch:go를 다시 붙임${ex}`, ...patch };
    return { action: "wait", reason: `시험 중 (#${t.issue}, ${mins(clock.runMs)}분, ${status ?? "시작 전"})${ex}`, ...(started && clock.runMs > WAKE_AFTER_MIN * 60_000 ? { wake: true } : {}), ...patch };
  }
  if (!changed.length) {
    if (candidate?.sha && candidate.tree && candidate.tree !== mainTree && ready && !st.failed.includes(candidate.sha) && !freshPre(st.pre, candidate.tree).length) {
      if (locked) return { action: "lock-wait", reason: `PR #${candidate.pr} 미리 시험을 미룸 — ${locked}`, sha: candidate.sha };
      if (short(PRE_QUOTA)) return { action: "quota-wait", reason: `PR #${candidate.pr} 미리 시험을 건너뜀 — GitHub 시간당 몫이 ${quota}번 남음(${PRE_QUOTA}번부터 엶). 합친 뒤 시험은 그대로` };
      return { action: "pre-start", reason: `PR #${candidate.pr} 엔진을 합치기 전에 미리 시험` };
    }
    return { action: "idle", reason: "engine-stable이 main의 엔진과 같음" };
  }
  if (st.failed.includes(mainSha)) return { action: "idle", reason: `이 커밋(${mainSha.slice(0, 7)})은 카나리에서 실패함 — 새 커밋을 기다림` };
  const pre = mainTree && !changed.some((c) => c.startsWith("(")) ? freshPre(st.pre, mainTree).at(-1) : null;
  if (pre) return { action: "pass-tree", reason: `main 엔진이 미리 시험을 통과한 PR #${pre.pr}(${pre.sha.slice(0, 7)}) 엔진과 같음 — 시험장 ${pre.issue ? `#${pre.issue}` : ""} 결과로 옮김` };
  if (!ready) return { action: "not-ready", reason: "엔진 시험장이 아직 @engine-canary 호출 파일이 아님 — 시험장 전환 PR을 먼저 반영" };
  // 2.146.0: 주간 잠금 중에는 시험장 계획도 멈추므로 열지 않는다(열면 2시간 뒤 '[canary] 중단'으로 끝나 엔진 탓으로 보였다). 잠금이 풀린 뒤 차례에 시작.
  if (locked) return { action: "lock-wait", reason: `카나리 시험을 미룸 — ${locked}`, sha: mainSha };
  if (short(START_QUOTA)) return { action: "quota-wait", reason: `카나리 시험을 미룸 — GitHub 시간당 몫이 ${quota}번 남아 프로젝트 몫으로 남겨 둠(${START_QUOTA}번부터 엶). 다음 정기 차례에 다시 봄` };
  return { action: "start", reason: `엔진 파일 ${changed.length}개 바뀜` };
}

/**
 * 2.23.1: 시험장에 계획을 못 연 이유가 권한(토큰) 문제면 사람이 고칠 안내 문장, 아니면 null(그대로 실패).
 * 08:49 카나리가 403으로 죽었는데 Actions 실패로만 남아 30분 동안 아무도 몰랐던 일의 재발 방지.
 */
export function permissionHint(e, canaryRepo) {
  if (e?.rateLimited || ![401, 403, 404].includes(e?.status)) return null;   // 2.100.7: 사용량 제한은 권한 문제가 아님
  return `허브 \`BOT_PAT\`이 엔진 시험장(${canaryRepo})에 Issue를 쓸 수 없습니다(HTTP ${e.status}). 토큰 설정(https://github.com/settings/personal-access-tokens)에서 허브용 토큰의 Repository access에 ${canaryRepo.split("/")[1]}를 넣고 Contents·Issues·Pull requests를 읽기·쓰기로 주세요. 고치면 다음 카나리 차례에 자동으로 다시 시도합니다.`;
}

/**
 * 시험장에 여는 계획 본문(위험 낮음·자동 반영). 2.23.3: 경로가 다른 두 스텝(needs 없음)이라 기본 동시 실행(2)으로
 * 두 스텝이 함께 돈다 — 새 엔진은 매번 동시 실행까지 거쳐야 engine-stable이 된다.
 */
export function trialBody(sha, hub) {
  const s7 = sha.slice(0, 7);
  const plan = {
    goal: `엔진 카나리: 허브 엔진 ${s7}이 계획을 처음부터 끝까지(스텝 동시 실행 포함) 돌리는지 확인`,
    auto_merge: true,
    max_retries: 1,
    steps: [{
      id: 1,
      title: "카나리 기록 한 줄 추가",
      task: `canary/LOG.md 파일 끝에 "- ${s7}" 한 줄을 추가한다(파일이 없으면 "# 카나리 기록" 제목과 함께 만든다). 다른 파일은 건드리지 않는다.`,
      done_when: [`canary/LOG.md 마지막 줄이 "- ${s7}"`, "다른 파일 변경 없음"],
      paths: ["canary/LOG.md"],
      needs: [],
    }, {
      id: 2,
      title: "동시 실행 기록 한 줄 추가",
      task: `canary/LANE.md 파일 끝에 "- ${s7}" 한 줄을 추가한다(파일이 없으면 "# 동시 실행 기록" 제목과 함께 만든다). 다른 파일은 건드리지 않는다.`,
      done_when: [`canary/LANE.md 마지막 줄이 "- ${s7}"`, "다른 파일 변경 없음"],
      paths: ["canary/LANE.md"],
      needs: [],
    }],
  };
  return `허브 엔진 카나리 시험입니다. 허브 https://github.com/${hub}/commit/${sha} 의 엔진을 engine-canary로 받아 돌립니다. 끝까지 가면 engine-stable이 이 커밋으로 옮겨져 모든 프로젝트가 새 엔진을 씁니다.\n\n\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\``;
}

// ---------------------------------------------------------------- CLI

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 중단 알림 Issue 제목의 앞부분 — 열 때와 닫을 때가 같은 글자를 쓴다. */
export const STOP_TITLE = "[canary] 중단: 엔진 ";

/**
 * 2.204.0: 새 엔진이 통과하면 앞선 중단 알림을 닫는다. 전에는 아무도 안 닫아 12-18 알림(#656)이 그 뒤 통과 수십 번에도 열려 있었고,
 * 다음 계획을 쓰는 AI가 '열린 실패 알림'으로 계속 읽었다. 닫기가 실패해도 통과 처리는 그대로(다음 통과 때 다시).
 */
export async function closeStops(hub, { owner, sha7, log = () => {} }) {
  const closed = [];
  try {
    for (const i of await hub.all(`/issues?state=open&creator=${encodeURIComponent(owner)}`)) {
      if (i.pull_request || !String(i.title ?? "").startsWith(STOP_TITLE)) continue;
      try {
        await hub.patch(`/issues/${i.number}`, { state: "closed", state_reason: "completed" });   // 닫기 먼저: 닫기가 실패하면 통과할 때마다 같은 댓글이 쌓인다
        closed.push(i.number);
        await hub.post(`/issues/${i.number}/comments`, { body: `<!-- orch:log -->\n✅ 그 뒤 엔진 \`${sha7}\`이 시험장을 통과해 닫았습니다.` });
      } catch (e) { log(`중단 알림 #${i.number} 닫기·댓글 실패: ${e?.status ?? "오류"}`); }
    }
  } catch (e) { log(`중단 알림 읽기 실패: ${e?.status ?? "오류"}`); }
  return closed;
}

/** io(시험용): reg·hub·box·nowMs가 있으면 그것을 쓰고, 없으면 docs/projects.json·BOT_PAT·현재 시각으로 만든다. */
export async function tick(candidateIn = null, io = {}) {
  const env = process.env;
  const reg = io.reg ?? JSON.parse(fs.readFileSync(path.join(ROOT, "docs/projects.json"), "utf8"));
  const { stableRef, canaryRef, canaryRepo } = reg.engine;
  const hub = io.hub ?? client(env.BOT_PAT, reg.hub);
  const box = io.box ?? client(env.BOT_PAT, canaryRepo);
  const nowMs = io.nowMs ?? Date.now();
  const log = (s) => console.log(`[canary] ${s}`);

  // 기록 Issue
  let rec = (await hub.all(`/issues?labels=${encodeURIComponent(LABEL)}&state=open`)).find((i) => !i.pull_request) ?? null;
  if (!rec) {
    try { await hub.post("/labels", { name: LABEL, color: "c5def5", description: "엔진 카나리 기록" }); } catch (e) { if (e.status !== 422) throw e; }
    rec = await hub.post("/issues", { title: "엔진 카나리 기록", body: `허브 엔진이 엔진 시험장에서 끝까지 돈 뒤에만 engine-stable로 옮겨집니다(docs/ORCH_MANUAL.md 11장).\n\n${canaryMarker({ failed: [] })}`, labels: [LABEL] });
  }
  const st = readCanary(rec.body);
  const save = async (next, line) => {
    const body = `${stripMarkers(rec.body, "canary").trimEnd()}\n\n${canaryMarker(next)}`;
    await hub.patch(`/issues/${rec.number}`, { body });
    if (line) await hub.post(`/issues/${rec.number}/comments`, { body: line });
  };

  // 2.147.0: /git/trees 원본 응답은 sha별로 tick 안에서 한 번만 읽는다(실패도 null로 기억해 다시 요청하지 않음).
  const rawTrees = new Map();
  const rawTree = (sha) => {
    if (!rawTrees.has(sha)) {
      rawTrees.set(sha, Promise.resolve().then(() => hub.get(`/git/trees/${sha}?recursive=1`)).catch((e) => { log(`엔진 지문 못 읽음(${sha.slice(0, 7)}): ${e.message}`); return null; }));
    }
    return rawTrees.get(sha);
  };

  const mainSha = (await hub.get("/git/ref/heads/main")).object.sha;
  const stable = await hub.get(`/git/ref/heads/${stableRef}`, { allow404: true });
  let changed = [];
  if (!stable) changed = [`(${stableRef} 없음)`];
  else if (stable.object.sha !== mainSha) {
    const cmp = await hub.get(`/compare/${stable.object.sha}...${mainSha}`);   // 요청 예외는 잡지 않음(실패로 끝냄)
    const c = compareEngineChange(cmp, stableRef);
    if (c.trusted) changed = c.changed;
    else {
      // 목록을 못 믿으면 두 커밋의 엔진 엄격 지문을 대조한다. 둘 다 읽혔고 같을 때만 '변경 없음', 모르면 시험한다.
      const fromTree = engineTreeStrict(await rawTree(stable.object.sha));
      const toTree = engineTreeStrict(await rawTree(mainSha));
      if (fromTree !== null && toTree !== null && fromTree === toTree) {
        changed = [];
        log(`비교 목록을 믿을 수 없어(${c.reason}) 엔진 지문으로 확인: 같음`);
      } else {
        changed = [`(비교 목록을 믿을 수 없음: ${c.reason})`];
        log(`비교 목록을 믿을 수 없어(${c.reason}) 엔진 지문으로 확인: ${fromTree === null || toTree === null ? "지문을 못 구함" : "다름"}`);
      }
    }
  }
  let sandbox = null;
  let ready = false;
  // 깨진 진행 중 시험 기록은 시험장을 부르지 않는다(decide가 같은 검사로 바로 fail·pre-fail을 냄).
  const bad = st.trial ? trialProblem(st.trial, nowMs) : null;
  if (!bad) {
    if (st.trial) {
      const is = await box.get(`/issues/${sandboxIssue(st)}`, { allow404: true });
      sandbox = is ? { state: readState(is.body), labels: (is.labels ?? []).map((l) => l.name ?? l), open: is.state === "open" } : { state: null, labels: [], open: false };
    }
    const caller = await box.get(`/contents/.github/workflows/orchestrator.yml`, { allow404: true });
    ready = !!caller && Buffer.from(caller.content ?? "", "base64").toString("utf8").includes(`@${canaryRef}`);
  }

  // 2.144.1 미리 시험: 지문은 필요할 때만 읽는다(못 읽으면 null → 미리 시험 결과를 안 씀, 예전처럼 시험).
  // 2.146.4: main·후보 PR 지문 모두 엄격 지문 — 잘림 모름·깨진 항목이 있으면 null(pass-tree·미리 시험을 하지 않고 예전처럼 시험/쉼).
  const treeOf = async (sha) => {
    const raw = await rawTree(sha);
    let fp = null;
    try { fp = engineTreeStrict(raw); } catch (e) { log(`엔진 지문 못 구함(${sha.slice(0, 7)}): ${e.message}`); }
    if (fp === null) log(`엔진 지문을 믿을 수 없음(${sha.slice(0, 7)})`);
    return fp;
  };
  const mainTree = !st.trial && (changed.length || candidateIn) ? await treeOf(mainSha) : null;
  let candidate = null;
  if (!st.trial && !changed.length && candidateIn?.sha) {
    const pr = await hub.get(`/pulls/${candidateIn.pr}`, { allow404: true });
    // 아직 열려 있고 head가 그대로인 PR만(새로 올린 커밋이 있으면 그 커밋의 실행이 따로 옴)
    if (pr?.state === "open" && pr.head?.sha === candidateIn.sha && pr.head?.repo?.full_name === reg.hub) candidate = { ...candidateIn, tree: await treeOf(candidateIn.sha) };
  }
  let d = decide({ st, mainSha, changed, sandbox, ready, nowMs, mainTree, candidate });
  // 2.146.0: 시험을 새로 열 차례일 때만 시험장의 주간 잠금을 읽는다(엔진과 같은 판단, 시험장 시험 스위치 포함). 읽기 실패는 안 잠김.
  if (d.action === "start" || d.action === "pre-start") {
    const lockRead = io.readLock ?? (async () => {
      const f = await box.get(`/contents/${TEST_FILE}?ref=main`, { allow404: true }).catch(() => null);
      return readWeeklyLock({ READ_TOKEN: env.BOT_PAT, GITHUB_REPOSITORY: canaryRepo, ORCH_TEST_SWITCHES: f?.content ? Buffer.from(f.content, "base64").toString("utf8") : "" });
    });
    const locked = (await lockRead().catch(() => ({ lock: "" })))?.lock || "";
    d = decide({ st, mainSha, changed, sandbox, ready, nowMs, mainTree, candidate, locked, quota: hub.quota ?? null });
  }
  log(`${d.action}: ${d.reason}`);
  const t = st.trial;
  const short = (s) => s.slice(0, 7);
  if (d.wake && io.woke && !io.woke.done) {   // 순찰은 멈춘 작업만 다시 맡기고, 잘 도는 중이면 아무것도 안 한다
    io.woke.done = true;
    await box.post("/dispatches", { event_type: "orch-patrol" }).then(() => log("시험장 순찰을 깨움"), (e) => log(`시험장 순찰 깨우기 실패: ${e.message}`));
  }

  if (d.action === "quota-wait") return d.action;   // 기록·댓글 없음(쓰는 것도 몫)
  if (d.action === "pass-tree") {
    const pre = freshPre(st.pre, mainTree).at(-1);   // v:2 항목만, 그중 마지막(가장 최근) 항목의 PR·시험장을 안내
    await hub.patch(`/git/refs/heads/${stableRef}`, { sha: mainSha, force: false });
    await save({ ...st, passed: mainSha, passedAt: new Date(nowMs).toISOString() },
      `✅ 카나리 통과 (미리 시험 ${pre.issue ? `${canaryRepo}#${pre.issue}` : "시험장 번호 없음"}, PR #${pre.pr}와 엔진 같음) → \`${stableRef}\` = \`${short(mainSha)}\`. 이제 모든 프로젝트가 이 엔진을 씁니다.`);
    await closeStops(hub, { owner: reg.hub.split("/")[0], sha7: short(mainSha), log });
  } else if (d.action === "pre-pass") {
    const { trial, ...rest } = st;
    const fresh = t.v === PRE_FP_V;   // 옛 진행 중 trial은 v가 없어 v 없는 pre로 남고 재사용되지 않는다
    await save({ ...rest, pre: [...(st.pre ?? []), { sha: t.sha, pr: t.pr, tree: t.tree, issue: t.issue, at: new Date(nowMs).toISOString(), ...(fresh ? { v: PRE_FP_V } : {}) }].slice(-PRE_KEEP) },
      fresh ? `🐤 미리 시험 통과 (${canaryRepo}#${t.issue}, PR #${t.pr} \`${short(t.sha)}\`). 합친 뒤 main 엔진이 같으면 바로 \`${stableRef}\`로 옮깁니다.`
        : `🐤 미리 시험 통과 (${canaryRepo}#${t.issue}, PR #${t.pr} \`${short(t.sha)}\`). 옛 방식 지문이라 합친 뒤에도 재사용하지 않고 다시 시험합니다.`);
  } else if (d.action === "pre-fail") {
    const fx = failEffects(st);
    if (fx.cancelIssue !== null && sandbox?.open && !ENDED.includes(sandbox.state?.status)) {
      await box.post(`/issues/${fx.cancelIssue}/labels`, { labels: ["orch:cancel"] }).catch((e) => log(`시험장 취소 실패: ${e.message}`));
    }
    const { trial, ...rest } = st;
    await save({ ...rest, failed: fx.failed }, `⚠️ ${d.reason}. 합친 뒤에는 예전처럼 다시 시험합니다(\`${stableRef}\`는 그대로).`);
    if (fx.prComment !== null) {
      const link = fx.cancelIssue === null ? "(기록 깨짐)" : `https://github.com/${canaryRepo}/issues/${fx.cancelIssue}`;
      await hub.post(`/issues/${fx.prComment}/comments`, { body: `<!-- orch:log -->\n⚠️ 엔진 시험장 미리 시험에서 이 PR 엔진이 끝까지 가지 못했습니다: ${d.reason}\n시험장 계획: ${link}` }).catch((e) => log(`PR 댓글 실패: ${e.message}`));
    }
  } else if (d.action === "pass") {
    if (stable) await hub.patch(`/git/refs/heads/${stableRef}`, { sha: t.sha, force: false });
    else await hub.post("/git/refs", { ref: `refs/heads/${stableRef}`, sha: t.sha });
    await save({ failed: st.failed, passed: t.sha, passedAt: new Date(nowMs).toISOString(), ...(st.pre ? { pre: st.pre } : {}) },
      `✅ 카나리 통과 (${canaryRepo}#${t.issue}) → \`${stableRef}\` = \`${short(t.sha)}\`. 이제 모든 프로젝트가 이 엔진을 씁니다.`);
    await closeStops(hub, { owner: reg.hub.split("/")[0], sha7: short(t.sha), log });
  } else if (d.action === "fail") {
    const fx = failEffects(st);
    if (fx.cancelIssue !== null && sandbox?.open && !ENDED.includes(sandbox.state?.status)) {
      await box.post(`/issues/${fx.cancelIssue}/labels`, { labels: ["orch:cancel"] }).catch((e) => log(`시험장 취소 실패: ${e.message}`));
    }
    const shaFull = fx.sha7 === "(기록 깨짐)" ? fx.sha7 : t.sha;
    const link = fx.cancelIssue === null ? "(기록 깨짐)" : `https://github.com/${canaryRepo}/issues/${fx.cancelIssue}`;
    const issue = await hub.post("/issues", {
      title: `${STOP_TITLE}${fx.sha7}`,
      body: `엔진 시험장에서 허브 엔진 ${shaFull} 이 끝까지 가지 못했습니다. \`${stableRef}\`는 그대로라 프로젝트는 지금까지 엔진을 계속 씁니다.\n\n- 이유: ${d.reason}\n- 시험장 계획: ${link}\n- 다음: 원인을 고쳐 main에 반영하면 카나리가 새 커밋으로 다시 시험합니다.`,
    });
    await save({ failed: fx.failed, passed: st.passed, passedAt: st.passedAt, ...(st.pre ? { pre: st.pre } : {}) },
      `❌ 카나리 중단 (${d.reason}) → #${issue.number}. \`${stableRef}\`는 그대로.`);
  } else if (d.action === "lock-wait") {
    // 같은 커밋은 한 번만 알린다(20분마다 같은 댓글이 쌓이지 않게).
    if (st.lockWait !== d.sha) await save({ ...st, lockWait: d.sha }, `⏸️ ${d.reason}. 상황판에서 잠금 %를 올리거나 주간 초기화 뒤 다음 카나리 차례에 이어서 시험합니다(\`${stableRef}\`는 그대로).`);
  } else if (d.action === "kick") {
    await box.del(`/issues/${t.issue}/labels/${encodeURIComponent("orch:go")}`).catch(() => {});
    await box.post(`/issues/${t.issue}/labels`, { labels: ["orch:go"] });
    await save({ ...st, trial: patchTrial({ ...t, kicks: (t.kicks ?? 0) + 1 }, d.trialPatch) });
  } else if (d.action === "wait" && d.trialPatch) {
    // 대기 기록(주간 잠금 lockSince·pausedMin, Claude 한도 resumeAt)만 고친다 — 댓글 없음.
    await save({ ...st, trial: patchTrial(t, d.trialPatch) });
  } else if (d.action === "start" || d.action === "not-ready" || d.action === "pre-start") {
    // 2.23.2: 시작 전에 허브 토큰이 시험장에 쓸 수 있는지 먼저 본다(틀린 본문 POST → 422면 권한 있음, 아무것도 안 만들어짐).
    if (d.action !== "not-ready") {
      const { missing } = await probeWrite(box);
      if (missing.length) {
        const hint = permissionHint({ status: 403 }, canaryRepo).replace("Issue를 쓸 수 없습니다(HTTP 403)", `${missing.join("·")}를 쓸 수 없습니다`);
        log(`시작 전 권한 점검 실패: ${hint}`);
        if (st.blocked?.sha !== mainSha || st.blocked?.status !== 403) {
          await save({ ...st, blocked: { sha: mainSha, status: 403, at: new Date(nowMs).toISOString() } }, `⚠️ 카나리를 시작하지 못했습니다. ${hint}`);
        }
        return;
      }
    }
    // engine-canary는 시험장이 아직 준비 전이어도 후보 커밋에 둔다(시험장 전환 PR의 CI가 이 ref의 액션을 쓴다).
    const target = d.action === "pre-start" ? candidate.sha : mainSha;
    const cur = await hub.get(`/git/ref/heads/${canaryRef}`, { allow404: true });
    if (!cur) await hub.post("/git/refs", { ref: `refs/heads/${canaryRef}`, sha: target });
    else if (cur.object.sha !== target) await hub.patch(`/git/refs/heads/${canaryRef}`, { sha: target, force: true });
    if (d.action !== "not-ready") {
      await closeOldTrials(box).catch((e) => log(`끝난 시험 계획 닫기 실패: ${e.message}`));
      let is;
      try {
        const title = d.action === "pre-start" ? `[plan] 엔진 카나리 ${short(target)} (미리 시험 PR #${candidate.pr})` : `[plan] 엔진 카나리 ${short(target)}`;
        is = await box.post("/issues", { title, body: trialBody(target, reg.hub), labels: ["orch:go"] });
      } catch (e) {
        const hint = permissionHint(e, canaryRepo);
        if (!hint) throw e;
        log(`시험장에 계획을 못 엶: ${hint}`);
        // 같은 커밋·같은 이유는 한 번만 알린다(20분마다 같은 댓글이 쌓이지 않게). 기록 Issue 댓글은 소유자에게 알림이 간다.
        if (st.blocked?.sha !== mainSha || st.blocked?.status !== e.status) {
          await save({ ...st, blocked: { sha: mainSha, status: e.status, at: new Date(nowMs).toISOString() } }, `⚠️ 카나리를 시작하지 못했습니다. ${hint}`);
        }
        return;
      }
      const { blocked, lockWait, ...rest } = st;
      const pre = d.action === "pre-start" ? { pr: candidate.pr, tree: candidate.tree, v: PRE_FP_V } : {};
      await save({ ...rest, trial: { sha: target, issue: is.number, startedAt: new Date(nowMs).toISOString(), kicks: 0, ...pre } },
        d.action === "pre-start" ? `🐤 미리 시험 시작: PR #${candidate.pr} 엔진 \`${short(target)}\` → ${canaryRepo}#${is.number}` : `🐤 카나리 시작: 엔진 \`${short(mainSha)}\` → ${canaryRepo}#${is.number}`);
    }
  }
  return d.action;
}

async function main() {
  const until = Date.now() + Number(process.env.CANARY_FOLLOW_MIN ?? FOLLOW_MIN) * 60_000;
  // 2.144.1: PR 이벤트로 불리면 그 PR head가 미리 시험 후보(엔진을 바꾸는 PM PR, canary.yml이 고름)
  const candidate = SHA_RE.test(process.env.CANARY_PR_SHA ?? "") && /^\d+$/.test(process.env.CANARY_PR ?? "")
    ? { sha: process.env.CANARY_PR_SHA, pr: Number(process.env.CANARY_PR) } : null;
  await follow(candidate, until);
}
/** 2.236.0: 취소한 채 열려 있는 옛 카나리 계획을 닫는다(중단되면 orch:cancel만 붙여, 12-24에 셋이 열린 채 남아 순찰·점검이 매번 다시 봤다). */
export async function closeOldTrials(box) {
  for (const i of await box.get("/issues?state=open&sort=created&direction=desc&per_page=50"))
    if (!i.pull_request && i.title?.startsWith("[plan] 엔진 카나리 ") && isCancelled(i)) await box.patch(`/issues/${i.number}`, { state: "closed", state_reason: "not_planned" });
}

/** 끝날 때까지(또는 until까지) 되풀이해 본다. woke는 이번에 불린 동안 하나 — 시험장 순찰을 한 번만 깨운다(2.211.0). */
export async function follow(candidate, until, { tickFn = tick, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = (s) => console.log(`[canary] ${s}`) } = {}) {
  const woke = { done: false };
  for (;;) {
    let wait;
    try { wait = followNext(await tickFn(candidate, { woke }), now(), until); }
    catch (e) {
      // 2.236.0: GitHub 시간당 한도(12-24 03:50, 03:58)는 고장이 아니다 — 이번에 볼 수 있는 시간 안에 풀리면 기다리고, 아니면 조용히 끝낸다(20분마다 다시 봄).
      // 전에는 실패로 끝나 PR 네 번에 빨간 표시가 붙고, 돌던 시험 지켜보기도 끊겼다.
      if (!e?.rateLimited) throw e;
      wait = (e.retryAfterMs ?? 60_000) + 1000;
      if (now() + wait >= until) return log(`GitHub 시간당 한도라 이번에는 못 봄 — ${Math.ceil(wait / 60_000)}분 뒤 풀림, 다음 차례에 이어 봄`);
      log(`GitHub 시간당 한도 — ${Math.ceil(wait / 60_000)}분 기다렸다 이어 봄`);
    }
    if (wait === null) return;
    if (wait) await sleep(wait);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(e); process.exit(1); });
