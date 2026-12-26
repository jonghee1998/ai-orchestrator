import type { PatchNote } from "@/lib/patchnotes";
import { formatKstShort } from "../time/kst";
import { workName } from "./workName";
// Orchestrator engine (scripts/orch) → dashboard view model. Pure: no I/O.
// Source of truth is the run Issue body: plan (first ```json block) + <!-- orch-state:v1 {...} --> marker.
// ON/OFF switches are GitHub repository variables (ORCH_*), the same values the Actions engine reads.

export type OrchStatus =
  | "waiting" | "implementing" | "reviewing" | "fixing" | "blocked"
  | "rechecking" | "finalizing" | "awaiting_merge" | "done" | "cancelled";

export const STATUS_LABEL: Record<OrchStatus, string> = {
  waiting: "시작 전",
  implementing: "구현 중",
  reviewing: "검수 중",
  fixing: "수정 중",
  blocked: "중단 · 판단 필요",
  rechecking: "Claude 재검수 중",
  finalizing: "최종 확인 중",
  awaiting_merge: "반영 승인 대기",
  done: "완료",
  cancelled: "취소",
};

export type StepState = "passed" | "current" | "pending";
export interface RunStep {
  id: number;
  title: string;
  state: StepState;
  checks: { text: string; done: boolean }[];
  /** Plan step.model (any string the engine accepts), null when unset. */
  model: string | null;
  /** Plan step.task, null when unset. */
  task: string | null;
  /** Plan step.paths (files the step will change; engine 2.89.0 picks the model from them), absent/null when unset. */
  paths?: string[] | null;
}

/** One side-by-side step (engine lanes entry). */
export interface RunLane { step: number; status: "implementing" | "reviewing" | "fixing"; retries: number; held: string | null; mark?: WorkMark }
/**
 * 스텝 단위로 엔진이 적어 둔 표식(커밋 번호 글자는 화면으로 보내지 않고 true·false로만).
 * codexReviewFor·claudeReviewFor·codexFallbackFor → *Asked·codexFailed, impl, dispatchedAt(시각으로 읽히는 글자만).
 */
export interface WorkMark { codexAsked: boolean; claudeAsked: boolean; codexFailed: boolean; impl: "codex" | "claude" | null; dispatchedAt: string | null }
/** run 단위 Claude·Codex 한도(엔진은 한도를 레인이 아니라 run에 적는다). 시각으로 못 읽으면 null. */
export interface RunLimits { claudeUntil: string | null; claudeAt: string | null; codexUntil: string | null }
const LANE_STATUSES = ["implementing", "reviewing", "fixing"];
const HELD_STATUSES = ["implementing", "reviewing", "fixing", "rechecking"];
/** scripts/health.mjs WAIT_TELL_H(3) · scripts/orch/core.mjs pmWaiting의 30분 여유. */
const WAIT_TELL_MS = 3 * 3600_000;
const PM_GRACE_MS = 30 * 60_000;
export const LANES_ERROR = "동시 진행 스텝을 읽지 못함";
export const PLAN_ERROR = "계획 형식을 읽지 못함";
/** 계획을 못 읽어도 작업 목록에 남기는 진행 중 상태(엔진 main.mjs haltBrokenPlan이 멈추기 전·후). */
const KEEP_BROKEN_STATUSES = ["implementing", "reviewing", "fixing", "blocked", "rechecking", "finalizing", "awaiting_merge"];

export interface OrchRun {
  /** Lanes of a side-by-side run (step ascending); null when none or unreadable (see lanesError). Optional for test builders. */
  lanes?: RunLane[] | null;
  /** '동시 진행 스텝을 읽지 못함' when the marker's lanes are malformed; null otherwise. */
  lanesError?: string | null;
  /** '계획 형식을 읽지 못함'(PLAN_ERROR): 계획 JSON을 못 읽은 진행 중 작업에만 있다. 읽은 작업에는 키가 없다. */
  planError?: string;
  steps: RunStep[];
  repo: string;
  number: number;
  url: string;
  goal: string;
  /** 화면에 보여 주는 작업 이름(workName.ts): 계획 JSON "plain" → Issue 제목 → goal. */
  name: string;
  status: OrchStatus;
  statusLabel: string;
  step: number | null;
  /** Steps in progress now: several when the engine runs steps side by side (2.23.0 lanes), else [step]. */
  nowSteps: number[];
  total: number;
  passed: number;
  pr: number | null;
  finalPr: number | null;
  retries: number;
  /** plan JSON max_retries (engine default 3). */
  maxRetries: number;
  /** Plan-level model (plan.model), null when unset. */
  planModel: string | null;
  held: string | null;
  /**
   * blocked인데 사람 손 없이 저절로 이어질 멈춤. "pm" = AI 한도가 풀리기를 기다리는 PM 진단(엔진 core.pmWaiting),
   * "resume" = 사람이 이미 재개해 앞 계획을 기다리는 중(orch:wait·orch:go + 멈춘 지 3시간 안, health.mjs WAIT_TELL_H).
   * 해당 없으면 키가 없다. status는 그대로 'blocked'.
   */
  blockedWait?: "pm" | "resume";
  /** blocked인데 모든 스텝이 이미 통합 갈래에 들어가 최종 PR에서 멈춘 것(모은 스텝이 아직 검수 전이라 steps로는 알 수 없음, 엔진 2.259.0). 아니면 키가 없다. */
  blockedFinal?: true;
  /**
   * 사진 확인 대기(엔진 core.waitingScreenOnly: finalizing + screenAskFp): "ask" = orch:screen-ok 라벨 없음, "labeled" = 있음, null = 아님.
   * 엔진은 부탁 댓글과 screenAskFp를 늘 함께 남긴다(최종 PR 파일 목록을 못 읽으면 묻지 않고 다음 순찰로, main.mjs askScreen).
   * 엔진이 라벨을 떼지 않아 "labeled"가 앞 부탁 때 붙은 것인지 이번 확인인지는 알 수 없다 — 그래서 "labeled"도 확인 끝으로 치지 않는다.
   */
  screenWait?: "ask" | "labeled" | null;
  /** run 단위 스텝 표식(레인이 없을 때 쓴다). 다섯 값이 모두 비면 키가 없다. */
  mark?: WorkMark;
  /** run 단위 한도. 셋 다 null이면 키가 없다. */
  limits?: RunLimits;
  /** 계획 kind가 'mockup'(엔진 mockup.mjs isMockup)일 때만 true, 아니면 키가 없다. */
  mockup?: true;
  reason: string | null;
  updatedAt: string | null;
  needsUser: boolean;
  next: string;
  /** Plan JSON top-level "phase" (roadmap phases[].id), null when unset or malformed. */
  phase: string | null;
}

export interface IssueLike {
  number: number;
  html_url: string;
  title: string;
  body?: string | null;
  state?: string;
  labels?: { name?: string }[];
  pull_request?: unknown;
}

/**
 * 2.97.0: 닫혔고 orch:done 라벨이 있는 계획 Issue는 본문 상태 표시와 상관없이 끝난 것.
 * scripts/orch/core.mjs doneByLabel과 같은 판정(model.test.ts가 둘을 맞춰 봄).
 * ai-teaching #190: 끝난 뒤 다시 돌아 본문에 '중단'이 남았고, 상황판이 본문만 읽어 '중단 · 판단 필요'로 보여 줬다.
 */
export function doneByLabel(issue: Pick<IssueLike, "state" | "labels" | "pull_request">): boolean {
  return !issue.pull_request && issue.state === "closed" && (issue.labels ?? []).some((l) => l?.name === "orch:done");
}

/** Engine state marker: one-line JSON with < > escaped; the last valid one wins (a plan may mention the marker in prose). */
const STATE_RE = /<!-- orch-state:v1 (\{[^<>\n]*\}) -->/g;
const lastState = (body: string) => {
  let found: ReturnType<typeof parseJson> = null;
  for (const m of body.matchAll(STATE_RE)) { const j = parseJson(m[1]); if (j && j.v === 1) found = j; }
  return found;
};
/**
 * 이 Issue의 엔진 상태(없으면 null) — 엔진 markers.mjs planState와 같은 판단: 마지막 유효 표식을 고른 뒤 issue 번호를 비교한다.
 * 번호가 다르면(다른 Issue에서 복사한 본문) 앞 표식으로 돌아가지 않고 상태 없음, issue 칸이 없으면 그대로 쓴다.
 * parseRun(진행 중 계획)과 plans.ts isPlanCandidate(승인 대기 계획)가 같이 쓴다.
 */
export function stateForIssue(body: string | null | undefined, issueNumber: number): Record<string, unknown> | null {
  const found = lastState(body ?? "");
  return found && found.issue != null && Number(found.issue) !== Number(issueNumber) ? null : found;
}
const PLAN_RE = /```json[^\n]*\n([\s\S]*?)```/;
const STATUSES = new Set<string>(Object.keys(STATUS_LABEL));

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** 시각으로 읽히는 글자만(아니면 null). */
const timeStr = (v: unknown): string | null => { const s = str(v); return s !== null && Number.isFinite(Date.parse(s)) ? s : null; };

/** 상태 객체(run 또는 레인)에서 스텝 표식을 읽는다. 다섯 값이 모두 비면 undefined. */
function markOf(o: Json | null): WorkMark | undefined {
  if (!o) return undefined;
  const m: WorkMark = {
    codexAsked: str(o.codexReviewFor) !== null,
    claudeAsked: str(o.claudeReviewFor) !== null,
    codexFailed: str(o.codexFallbackFor) !== null,
    impl: o.impl === "codex" || o.impl === "claude" ? o.impl : null,
    dispatchedAt: timeStr(o.dispatchedAt),
  };
  return m.codexAsked || m.claudeAsked || m.codexFailed || m.impl || m.dispatchedAt ? m : undefined;
}

function limitsOf(o: Json | null): RunLimits | undefined {
  if (!o) return undefined;
  const l: RunLimits = { claudeUntil: timeStr(o.claudeLimitedUntil), claudeAt: timeStr(o.claudeLimitedAt), codexUntil: timeStr(o.codexLimitedUntil) };
  return l.claudeUntil || l.claudeAt || l.codexUntil ? l : undefined;
}

/** Plan JSON top-level "phase": a string or integer (-> string), 1~10 chars after trim; anything else -> null. */
export function phaseOf(v: unknown): string | null {
  const s = typeof v === "number" ? (Number.isInteger(v) ? String(v) : null) : str(v);
  return s && s.length <= 10 ? s : null;
}

function parseJson(text: string | undefined): Json | null {
  if (!text) return null;
  try { return obj(JSON.parse(text)); } catch { return null; }
}

/** Same default as scripts/orch/core.mjs (DEFAULT_MAX_RETRIES = 3); missing, non-integer or negative → 3. */
const maxRetriesOf = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 3);

/** 엔진 core.mjs WEEKLY_LOCK_PREFIX와 같은 글자(model.test.ts가 대조). */
const WEEKLY_LOCK_PREFIX = "Claude 주간 사용량 잠금";

/** 대기(held) 이유별 '다음' 안내. 위에서부터 먼저 맞는 하나. until = 상태 held.until(없으면 null). */
export function heldNextText(held: { reason: string; until: string | null }): string {
  const reason = held.reason ?? "";
  if (reason.startsWith(WEEKLY_LOCK_PREFIX)) return "주간 잠금이 풀리면 자동으로 이어감";
  if (reason.startsWith("전체 일시정지")) return "전체 일시정지를 풀면 자동으로 이어감";
  if (reason.startsWith("Claude 사용량 한도")) {
    const ok = typeof held.until === "string" && Number.isFinite(Date.parse(held.until));
    return ok ? `Claude 한도가 풀리면(${formatKstShort(held.until)}) 자동으로 이어감` : "Claude 한도가 풀리면 자동으로 이어감";
  }
  if (reason.includes("OFF")) return "스위치가 켜지면 자동으로 이어감";
  return "대기 이유가 풀리면 자동으로 이어감";
}

/**
 * 계획 JSON을 못 읽은 Issue. 열린 Issue(PR 아님)에 진행 중 상태 표식이 있을 때만 작업으로 남긴다(엔진 haltBrokenPlan이 멈추고 사람을 기다림).
 * 그 밖(상태 없음·waiting·cancelled·done·모르는 상태·닫힘·state 칸 없음·다른 Issue 번호의 표식)은 null.
 */
function unreadablePlanRun(repo: string, issue: IssueLike, plan: Json | null): OrchRun | null {
  if (issue.state !== "open" || issue.pull_request) return null;
  const st = stateForIssue(issue.body, issue.number);
  const raw = st ? str(st.status) : null;
  if (!st || !raw || !KEEP_BROKEN_STATUSES.includes(raw)) return null;
  const status = raw as OrchStatus;
  const name = workName({ plain: plan?.plain, title: issue.title, goal: `계획 #${issue.number}` });
  const held = HELD_STATUSES.includes(status) ? str(obj(st.held)?.reason) : null;
  const finalPr = num(st.finalPr);
  const runMark = markOf(st);
  const runLimits = limitsOf(st);
  return {
    repo,
    number: issue.number,
    url: issue.html_url,
    goal: name,
    name,
    status,
    statusLabel: held ? `대기 · ${STATUS_LABEL[status]}` : STATUS_LABEL[status],
    step: num(st.step),
    nowSteps: [],
    total: 0,
    passed: 0,
    steps: [],
    pr: num(st.pr),
    finalPr,
    retries: num(st.retries) ?? 0,
    maxRetries: 3,
    planModel: null,
    held,
    screenWait: null,
    ...(runMark ? { mark: runMark } : {}),
    ...(runLimits ? { limits: runLimits } : {}),
    lanes: null,
    lanesError: null,
    planError: PLAN_ERROR,
    reason: status === "blocked" ? str(st.reason) : null,
    updatedAt: str(st.updatedAt),
    needsUser: true,
    next: status === "blocked" ? "계획 Issue 본문의 계획 형식을 고친 뒤 orch:go(재개) 또는 orch:cancel" : "계획 Issue 본문의 계획 형식을 고쳐야 함 · 그대로면 엔진이 곧 멈춤",
    phase: null,
  };
}

/** 사람이 멈춰 둔 계획 표시. scripts/orch/reconcile.mjs HUMAN_LABEL·personHeld와 같게(model.test.ts가 대조). 계획으로 읽은 Issue에만 쓴다. */
export const HOLD_LABEL = "orch:human";
export const personHeld = (issue: { labels?: (string | { name?: string })[] | null }): boolean =>
  (issue.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === HOLD_LABEL);

/** Parse one run Issue. Returns null when the Issue is not an orchestrator plan. */
export function parseRun(repo: string, issue: IssueLike, nowMs: number = Date.now()): OrchRun | null {
  const body = issue.body ?? "";
  const plan = parseJson(PLAN_RE.exec(body)?.[1]);
  const steps = Array.isArray(plan?.steps) ? (plan!.steps as unknown[]) : null;
  if (!plan || !steps || !str(plan.goal)) return unreadablePlanRun(repo, issue, plan);
  const goal = str(plan.goal)!;
  const written = stateForIssue(body, issue.number);
  const raw = written ? str(written.status) : null;
  const shown: OrchStatus = doneByLabel(issue) ? "done" : raw && STATUSES.has(raw) ? (raw as OrchStatus) : "waiting";
  // 엔진 main.mjs liveState: orch:wait(앞 계획·알림을 기다리는 중)인 열린 Issue에서 상태가 없음·취소·완료면 아직 시작 전이다.
  const notStarted = issue.state === "open" && !issue.pull_request && (issue.labels ?? []).some((l) => l?.name === "orch:wait")
    && (shown === "waiting" || shown === "cancelled" || shown === "done");
  const status: OrchStatus = notStarted ? "waiting" : shown;
  const st = notStarted ? null : written;
  const passedMap = obj(st?.passed) ?? {};
  const curStep = num(st?.step);
  // 2.23.0: 병렬 run은 st.lanes의 키가 지금 진행 중인 스텝들이다.
  const lanes = obj(st?.lanes);
  const laneIds = lanes ? Object.keys(lanes).map(Number).filter((k) => Number.isInteger(k) && k > 0) : null;
  const isNow = (id: number) => (laneIds ? laneIds.includes(id) : id === curStep);
  const allPassed = status === "done" || status === "awaiting_merge" || status === "finalizing" || status === "rechecking";
  // 엔진 2.259.0: 검수를 뒤 스텝과 모아 받으려고 먼저 합친 스텝은 검수를 받을 때까지 통과가 아니다(계획 Issue의 빈 칸과 같게, core.renderBoard)
  const waiting = (id: number) => { const i = obj(obj(st?.stepInfo)?.[String(id)]); return status !== "done" && i?.provisional === true && i.reviewer === "gathered"; };
  const runSteps: RunStep[] = [];
  for (const item of steps) {
    const s = obj(item);
    const id = s?.id;
    if (!s || typeof id !== "number" || !Number.isInteger(id)) continue;
    const state: StepState = !waiting(id) && (allPassed || Object.prototype.hasOwnProperty.call(passedMap, String(id))) ? "passed"
      : status !== "waiting" && status !== "cancelled" && isNow(id) ? "current"
      : "pending";
    const checks = (Array.isArray(s.done_when) ? s.done_when : [])
      .map((c) => str(c))
      .filter((c): c is string => c !== null)
      .map((c) => ({ text: c.slice(0, 200), done: state === "passed" }));
    runSteps.push({ id, title: (str(s.title) ?? `스텝 ${id}`).slice(0, 200), state, checks, model: str(s.model), task: typeof s.task === "string" ? s.task : null, ...(Array.isArray(s.paths) ? { paths: s.paths.filter((x: unknown): x is string => typeof x === "string").slice(0, 50) } : {}) });
  }
  // 레인 목록: 일하는 상태(구현·검수·수정)일 때만 읽는다. 칸 하나라도 깨지면 일부만 고르지 않고 오류로 둔다.
  let runLanes: RunLane[] | null = null;
  let lanesError: string | null = null;
  let firstLaneUntil: string | null = null;
  if (LANE_STATUSES.includes(status) && st && st.lanes != null) {
    const raw = obj(st.lanes);
    if (!raw) lanesError = LANES_ERROR;
    else if (Object.keys(raw).length) {
      const list: RunLane[] = [];
      for (const [key, value] of Object.entries(raw)) {
        const id = /^[1-9]\d*$/.test(key) ? Number(key) : null;
        const v = obj(value);
        const ls = v ? str(v.status) : null;
        if (id === null || !runSteps.some((s) => s.id === id) || !v || !ls || !LANE_STATUSES.includes(ls)) { list.length = 0; break; }
        const laneMark = markOf(v);
        list.push({ step: id, status: ls as RunLane["status"], retries: num(v.retries) ?? 0, held: str(obj(v.held)?.reason), ...(laneMark ? { mark: laneMark } : {}) });
      }
      if (list.length === Object.keys(raw).length) {
        runLanes = list.sort((a, b) => a.step - b.step);
        firstLaneUntil = str(obj(obj(raw[String(runLanes[0].step)])?.held)?.until);
      } else lanesError = LANES_ERROR;
    }
  }
  // 엔진이 실제로 대기를 거는 상태에서만 읽는다. block()·finishRun()은 held를 지우지 않아 옛 대기가 남을 수 있다.
  const held = !HELD_STATUSES.includes(status) ? null : runLanes ? (runLanes.every((l) => l.held) ? runLanes[0].held : null) : str(obj(st?.held)?.reason);
  // 레인 전부 대기면 가장 앞 레인의 until(run 값과 섞지 않음), 레인이 없으면 run의 held.until.
  const heldUntil = runLanes ? firstLaneUntil : str(obj(st?.held)?.until);
  // 사진 확인 대기 = 엔진 core.waitingScreenOnly(finalizing + screenAskFp 참). 라벨은 issue.labels만 읽는다(API 호출 없음).
  const screenWait: "ask" | "labeled" | null = status === "finalizing" && st?.screenAskFp
    ? ((issue.labels ?? []).some((l) => l?.name === "orch:screen-ok") ? "labeled" : "ask") : null;
  const runMark = markOf(st);
  const runLimits = limitsOf(st);
  const reason = status === "blocked" ? str(st?.reason) : null;
  const finalPr = num(st?.finalPr);
  const pr = num(st?.pr);
  // 저절로 이어질 멈춤. 시각을 못 읽거나 칸이 없으면 '저절로 이어짐'으로 치지 않는다(사용자 확인 필요 유지).
  const labelSet = new Set((issue.labels ?? []).map((l) => l?.name));
  const stoppedAtRaw = st?.blockedAt ?? st?.updatedAt;   // health.mjs와 같게: blockedAt이 있으면 그것만(읽히지 않아도 updatedAt으로 넘어가지 않음)
  const stoppedAt = typeof stoppedAtRaw === "string" ? Date.parse(stoppedAtRaw) : NaN;
  const pmUntil = typeof st?.pmWaitUntil === "string" ? Date.parse(st.pmWaitUntil) : NaN;
  const blockedWait: "pm" | "resume" | undefined = status !== "blocked" ? undefined
    : (labelSet.has("orch:wait") || labelSet.has("orch:go")) && Number.isFinite(stoppedAt) && nowMs - stoppedAt < WAIT_TELL_MS ? "resume"
    : !st?.unblockAt && Number.isFinite(pmUntil) && pmUntil + PM_GRACE_MS > nowMs ? "pm"
    : undefined;
  const needsUser = (status === "blocked" && !blockedWait) || status === "awaiting_merge" || screenWait !== null;
  const next =
    status !== "done" && status !== "cancelled" && personHeld(issue) ? "사람이 멈춰 둠 · 다시 하려면 orch:human을 떼고 orch:go 붙이기"
    : status === "waiting" && notStarted ? "앞 계획이나 알림이 정리되면 자동으로 시작 (이유는 계획 Issue 댓글)"
    : status === "waiting" ? "계획 확인 후 orch:go 라벨을 붙이면 시작"
    : blockedWait === "resume" ? "앞 계획이 끝나면 자동으로 재개 (이유는 계획 Issue 댓글)"
    : blockedWait === "pm" ? (pmUntil > nowMs ? `AI 사용량 한도가 풀리면(${formatKstShort(st!.pmWaitUntil as string)}) PM이 원인을 자동으로 진단` : "한도가 풀려 곧 PM이 원인을 자동으로 진단")
    : status === "blocked" && labelSet.has("orch:wait") ? "재개 차례를 기다리는 중 · 오래 그대로면 자동 모드와 앞 계획 확인"
    : status === "blocked" ? "사유 확인 후 orch:go(재개) 또는 orch:cancel"
    : status === "awaiting_merge" ? `완공 보고서 확인 후 반영 (최종 PR #${finalPr ?? "?"})`
    : screenWait === "ask" ? "계획 Issue의 사진을 보고 orch:screen-ok 라벨을 붙이면 반영"
    : screenWait === "labeled" ? "사진을 확인했으면 곧 자동 반영 · 오래 그대로면 orch:screen-ok 라벨을 뗐다 다시 붙이기"
    : held ? heldNextText({ reason: held, until: heldUntil })
    : status === "rechecking" ? "임시 통과 스텝을 Claude가 재검수한 뒤 반영"
    : status === "finalizing" ? "최종 CI 통과 시 자동 반영"
    : status === "done" || status === "cancelled" ? "없음"
    : "자동 진행 중";
  return {
    repo,
    number: issue.number,
    url: issue.html_url,
    goal,
    name: workName({ plain: plan.plain, title: issue.title, goal }),
    status,
    statusLabel: screenWait ? "사진 확인 대기"
      : blockedWait === "pm" ? "멈춤 · PM 진단 대기"
      : blockedWait === "resume" ? "멈춤 · 재개 대기"
      : held && HELD_STATUSES.includes(status) ? `대기 · ${STATUS_LABEL[status]}` : STATUS_LABEL[status],
    step: num(st?.step),
    nowSteps: runSteps.filter((s) => s.state === "current").map((s) => s.id),
    total: steps.length,
    passed: runSteps.filter((s) => s.state === "passed").length,
    steps: runSteps,
    pr,
    finalPr,
    retries: num(st?.retries) ?? 0,
    maxRetries: maxRetriesOf(plan.max_retries),
    planModel: str(plan.model),
    held,
    ...(blockedWait ? { blockedWait } : {}),
    ...(status === "blocked" && runSteps.length > 0 && runSteps.every((s) => Object.prototype.hasOwnProperty.call(passedMap, String(s.id))) ? { blockedFinal: true as const } : {}),
    screenWait,
    ...(runMark ? { mark: runMark } : {}),
    ...(runLimits ? { limits: runLimits } : {}),
    ...(plan.kind === "mockup" ? { mockup: true as const } : {}),
    lanes: runLanes,
    lanesError,
    reason,
    updatedAt: str(st?.updatedAt),
    needsUser,
    next,
    phase: phaseOf(plan.phase),
  };
}

/** 'Step 2 대기 · 이유' for lanes waiting while others work (joined by ' / '); null when no lanes, none held, or all held. */
export function heldLaneText(r: Pick<OrchRun, "lanes">): string | null {
  const lanes = r.lanes;
  if (!lanes?.length) return null;
  const held = lanes.filter((l) => l.held);
  if (!held.length || held.length === lanes.length) return null;
  return held.map((l) => `Step ${l.step} 대기 · ${l.held}`).join(" / ");
}

// ---------------------------------------------------------------- switches

export const SWITCH_VARS = {
  sonnet: "ORCH_SONNET",
  opus: "ORCH_OPUS",
  fable: "ORCH_FABLE",
  codex: "ORCH_CODEX",
  paused: "ORCH_PAUSED",
  auto: "ORCH_AUTO",
  codexDev: "ORCH_CODEX_DEV",
} as const;  // 2.104.0: 작업 시간대(ORCH_WINDOW) 없앰
export type SwitchKey = keyof typeof SWITCH_VARS;
export type FlagKey = SwitchKey;
export const FLAG_KEYS: FlagKey[] = ["sonnet", "opus", "fable", "codex", "codexDev", "paused", "auto"];

export interface Switches { sonnet: boolean; opus: boolean; fable: boolean; codex: boolean; paused: boolean; auto: boolean; codexDev: boolean }

const OFF_RE = /^(off|false|0|no|disabled?)$/i;
const ON_RE = /^(on|true|1|yes|enabled?)$/i;
const flag = (v: string | undefined, dflt: boolean) => {
  const t = (v ?? "").trim();
  if (!t) return dflt;
  if (OFF_RE.test(t)) return false;
  if (ON_RE.test(t)) return true;
  return dflt;
};

/** Same defaults as scripts/orch/core.mjs readSwitches: unset → AI on, not paused, auto mode off. */
export function switchesFromVars(vars: { name: string; value: string }[]): Switches {
  const get = (k: string) => vars.find((v) => v.name === k)?.value;
  return {
    sonnet: flag(get(SWITCH_VARS.sonnet), true),
    opus: flag(get(SWITCH_VARS.opus), true),
    fable: flag(get(SWITCH_VARS.fable), true),
    codex: flag(get(SWITCH_VARS.codex), true),
    paused: flag(get(SWITCH_VARS.paused), false),
    auto: flag(get(SWITCH_VARS.auto), false),
    codexDev: flag(get(SWITCH_VARS.codexDev), true),
  };
}

/** Validate a dashboard change into the repository variable write it implies. */
export function switchChange(key: unknown, value: unknown): { ok: true; name: string; value: string } | { ok: false; error: string } {
  if (typeof key !== "string" || !Object.prototype.hasOwnProperty.call(SWITCH_VARS, key)) return { ok: false, error: "unknown_switch" };
  const k = key as SwitchKey;
  if (typeof value !== "boolean") return { ok: false, error: "bad_value" };
  return { ok: true, name: SWITCH_VARS[k], value: value ? "on" : "off" };
}

/**
 * Repos the dashboard may read and change: ORCH_REPOS (comma list) or GITHUB_REPO, then every repo in the hub
 * registry (docs/projects.json, passed in as `registry`). A project registered by a reviewed PR shows up after the
 * next deploy with no server setting change (2026-12-11). ORCH_REGISTRY=off uses the env list alone (screen fixtures).
 */
export function configuredRepos(env: Readonly<Record<string, string | undefined>>, registry: readonly string[] = []): string[] {
  const raw = env.ORCH_REPOS?.trim() || env.GITHUB_REPO?.trim() || "";
  const extra = env.ORCH_REGISTRY?.trim().toLowerCase() === "off" ? [] : registry;
  return [...new Set([...raw.split(","), ...extra].map((s) => s.trim()).filter((s) => /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_][\w.-]*$/.test(s) && !s.includes("..")))];
}

/** Repo names from the hub registry (docs/projects.json `projects[].repo`); anything malformed is skipped. */
export function registryRepos(reg: unknown): string[] {
  const list = (reg as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(list)) return [];
  return list.map((p) => (p as { repo?: unknown } | null)?.repo).filter((r): r is string => typeof r === "string");
}

// ---------------------------------------------------------------- usage (orch:usage Issue, written by usage.yml)

export interface UsageWindow { pct: number | null; resetsAt: string | null }
export interface UsageView {
  updatedAt: string | null;
  claude: { fiveHour: UsageWindow | null; sevenDay: UsageWindow | null } | null;
  claudeCheckedAt: string | null;
  claudeError: string | null;
  codex: {
    fiveHour: UsageWindow | null;
    weekly: UsageWindow | null;
    checkedAt: string | null;
    error: string | null;
    needsLogin: boolean;
    limited: boolean;
    /** 2.98.1: 풀리는 시각(엔진과 같은 판단). 있으면 이 시각이 지나는 순간 상황판이 스스로 "정상"으로 돌아온다. */
    limitedUntil: string | null;
    limitWhy: "limit" | "login" | null;
    lastReviewAt: string | null;
  };
}

const USAGE_RE = /<!-- orch-usage:v1 ([\s\S]*?) -->/;
const window = (v: unknown): UsageWindow | null => {
  const o = obj(v);
  if (!o) return null;
  const p = num(o.pct);
  return { pct: p !== null && p >= 0 && p <= 1000 ? p : null, resetsAt: str(o.resetsAt) };
};

/** Parse the usage snapshot marker. Unknown shapes → null fields, never invented numbers. */
/**
 * 2.98.1 Codex "한도 걸림" 표시 = 엔진 판단(core.codexLimitUntil)을 적은 스냅샷 + 풀리는 시각.
 * 스냅샷은 1시간마다 갱신돼 최대 1시간 묵는다 → 풀리는 시각이 지났으면 묵은 "걸림"을 버린다.
 * 풀리는 시각이 없는 예전 스냅샷(2.96.0 이하)은 적힌 값 그대로.
 */
export function codexLimitedNow(limited: boolean, limitedUntil: string | null, nowMs = Date.now()): boolean {
  if (!limited) return false;
  if (!limitedUntil) return true;
  const t = Date.parse(limitedUntil);
  return !Number.isFinite(t) || t > nowMs;
}

export function parseUsage(body: string | null | undefined, nowMs = Date.now()): UsageView | null {
  const j = parseJson(USAGE_RE.exec(body ?? "")?.[1]);
  if (!j || j.v !== 1) return null;
  const c = obj(j.claude);
  const x = obj(j.codex) ?? {};
  const q = obj(x.quota);
  return {
    updatedAt: str(j.updatedAt),
    claude: c ? { fiveHour: window(c.fiveHour), sevenDay: window(c.sevenDay) } : null,
    claudeCheckedAt: str(j.claudeCheckedAt),
    claudeError: str(j.claudeError),
    codex: {
      fiveHour: q ? window(q.fiveHour) : null,
      weekly: q ? window(q.weekly) : null,
      checkedAt: str(x.quotaCheckedAt),
      error: str(x.quotaError),
      needsLogin: x.needsLogin === true,
      limited: codexLimitedNow(x.limited === true, str(x.limitedUntil), nowMs),
      limitedUntil: str(x.limitedUntil),
      limitWhy: x.limitWhy === "login" || x.limitWhy === "limit" ? x.limitWhy : null,
      lastReviewAt: str(x.lastReviewAt),
    },
  };
}

/** Usage is account-wide: pick the freshest snapshot across repos. */
export function latestUsage(views: { usage?: UsageView | null }[]): UsageView | null {
  return views.map((v) => v.usage ?? null).filter((u): u is UsageView => !!u)
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))[0] ?? null;
}

/**
 * 2.103.0: 예비 기록(orch:usage)의 Claude 창 중 초기화 시각이 지난 것은 지난 주 값이라 보여 주지 않는다.
 * (12-15부터 일시정지로 확인이 멈춘 기록이 '7일 100%'로 남아 실시간 조회가 실패하면 그대로 보일 뻔했다.)
 */
const EXPIRED_NOTE = "지난 기록은 초기화 시각이 지나 표시하지 않음";
/** 초기화 시각이 시각으로 읽히고 nowMs 이하인 창만 지운다. 시각을 모르는 창은 그대로(언제 초기화되는지 모름). */
function expireWindow(w: UsageWindow | null, nowMs: number): { w: UsageWindow | null; expired: boolean } {
  if (w?.resetsAt && Date.parse(w.resetsAt) <= nowMs) return { w: { pct: null, resetsAt: null }, expired: true };
  return { w, expired: false };
}

export function expireClaude(u: UsageView | null, nowMs = Date.now()): UsageView | null {
  if (!u?.claude) return u;
  const a = expireWindow(u.claude.fiveHour, nowMs), b = expireWindow(u.claude.sevenDay, nowMs);
  const claude = { fiveHour: a.w, sevenDay: b.w };
  return a.expired || b.expired ? { ...u, claude, claudeError: u.claudeError ?? EXPIRED_NOTE } : u;
}

/**
 * Codex 판: 초기화 시각이 지난 fiveHour·weekly 창은 '확인 불가'(pct null)로 바꾼다. scripts/orch/usage.mjs 는 Codex 조회가 실패하면
 * 지난 값을 그대로 남기므로, 실시간 조회도 안 될 때 '100% 사용'이 지금 값처럼 보이지 않게 한다. 바꾼 창이 없으면 받은 객체 그대로.
 * 한도 걸림(limited·limitedUntil 등)과 Claude 값은 건드리지 않는다.
 */
export function expireCodex(u: UsageView | null, nowMs = Date.now()): UsageView | null {
  if (!u) return u;
  const a = expireWindow(u.codex.fiveHour, nowMs), b = expireWindow(u.codex.weekly, nowMs);
  if (!a.expired && !b.expired) return u;
  return { ...u, codex: { ...u.codex, fiveHour: a.w, weekly: b.w, error: u.codex.error || EXPIRED_NOTE } };
}

/** Live Claude read from the dashboard server (liveUsage.ts), as sent to the browser. */
export type ClaudeLiveView =
  | { ok: true; fiveHour: UsageWindow | null; sevenDay: UsageWindow | null; checkedAt: string; source: "usage" | "headers" }
  | { ok: false; error: string };

/**
 * Claude card = live read when it worked and is newer than the snapshot; otherwise the snapshot,
 * with the live failure shown as this check's note. live = null (not configured) → snapshot unchanged.
 */
export function withClaudeLive(u: UsageView | null, live: ClaudeLiveView | null | undefined, nowMs = Date.now()): { usage: UsageView | null; claudeLive: boolean } {
  if (!live) return { usage: expireClaude(u, nowMs), claudeLive: false };
  if (live.ok) {
    if (u?.claudeCheckedAt && u.claudeCheckedAt > live.checkedAt) return { usage: expireClaude(u, nowMs), claudeLive: false };
    const claude = { fiveHour: live.fiveHour, sevenDay: live.sevenDay };
    const base: UsageView = u ?? { updatedAt: null, claude: null, claudeCheckedAt: null, claudeError: null, codex: { fiveHour: null, weekly: null, checkedAt: null, error: null, needsLogin: false, limited: false, limitedUntil: null, limitWhy: null, lastReviewAt: null } };
    return { usage: expireClaude({ ...base, claude, claudeCheckedAt: live.checkedAt, claudeError: null }, nowMs), claudeLive: true };
  }
  return { usage: expireClaude(u ? { ...u, claudeError: live.error } : u, nowMs), claudeLive: false };
}

/** Live Codex read with the dashboard's own Codex login (codexLive.ts), as sent to the browser. */
export type CodexLiveView =
  | { ok: true; fiveHour: UsageWindow | null; weekly: UsageWindow | null; allowed: boolean | null; checkedAt: string }
  | { ok: false; error: string; needsLogin: boolean };

/**
 * Codex card = live read when it worked and is newer than the snapshot; otherwise the snapshot unchanged.
 * needsLogin stays the snapshot's: it is the ENGINE (Actions cache) login, which the dashboard login does not fix.
 */
/** 엔진 core.exhaustedUntil과 같은 규칙: 다 쓴(100 %) 창 중 아직 안 지난 리셋의 가장 늦은 시각, 100 % 창 없이 사용 불가면 가장 이른 리셋, 8일 넘으면 모름. */
export function liveExhaustedUntil(live: Pick<Extract<CodexLiveView, { ok: true }>, "allowed" | "fiveHour" | "weekly">, nowMs = Date.now()): string | null {
  const wins = [live.fiveHour, live.weekly].filter((w): w is UsageWindow => !!w);
  const future = (ws: UsageWindow[]) => ws.map((w) => Date.parse(w.resetsAt ?? "")).filter((t) => Number.isFinite(t) && t > nowMs);
  // #629 검수 지적: 다 쓴 창 하나라도 리셋 시각을 모르면 풀리는 시각도 모름(엔진 core.fullWithoutReset과 같은 판단).
  if (wins.some((w) => typeof w.pct === "number" && w.pct >= 100 && !Number.isFinite(Date.parse(w.resetsAt ?? "")))) return null;
  const full = future(wins.filter((w) => typeof w.pct === "number" && w.pct >= 100));
  const t = full.length ? Math.max(...full) : live.allowed === false ? Math.min(...future(wins), Infinity) : Infinity;
  return Number.isFinite(t) && t - nowMs <= 8 * 24 * 3600 * 1000 ? new Date(t).toISOString() : null;
}
export function withCodexLive(u: UsageView | null, live: CodexLiveView | null | undefined, nowMs = Date.now()): { usage: UsageView | null; codexLive: boolean } {
  if (!live?.ok) return { usage: expireCodex(u, nowMs), codexLive: false };
  if (u?.codex.checkedAt && u.codex.checkedAt > live.checkedAt) return { usage: expireCodex(u, nowMs), codexLive: false };
  const base: UsageView = u ?? { updatedAt: null, claude: null, claudeCheckedAt: null, claudeError: null, codex: { fiveHour: null, weekly: null, checkedAt: null, error: null, needsLogin: false, limited: false, limitedUntil: null, limitWhy: null, lastReviewAt: null } };
  // 엔진 core.quotaExhausted와 같은 판단: 100 %인데 리셋 시각이 없거나 아직 안 왔으면 다 쓴 것.
  const full = (w: UsageWindow | null | undefined) => (w?.pct ?? 0) >= 100 && !(Date.parse(w?.resetsAt ?? "") <= nowMs);
  const exhausted = live.allowed === false || full(live.fiveHour) || full(live.weekly);
  // 2.98.1: 스냅샷의 "걸림"은 풀리는 시각이 지났으면 버린다(엔진이 이미 Codex로 돌아옴). 실시간 조회가 다 썼다고 하면 걸림.
  const fromSnapshot = codexLimitedNow(base.codex.limited, base.codex.limitedUntil, nowMs);
  const limited = fromSnapshot || exhausted;
  // 2.98.1 (#629 검수 지적): 풀리는 시각도 다시 계산한다 — 아직 유효한 스냅샷 시각과 실시간 다 쓴 창의 시각 중 늦은 쪽.
  // 지난 스냅샷 시각이나, 더 늦게 풀리는 실시간 창을 두고 이른 시각을 보여 주지 않게.
  const times = [fromSnapshot ? base.codex.limitedUntil : null, exhausted ? liveExhaustedUntil(live, nowMs) : null]
    .map((t) => Date.parse(t ?? "")).filter((t) => Number.isFinite(t) && t > nowMs);
  // #629 검수 지적: 걸린 근거 중 하나라도 풀리는 시각을 모르면(스냅샷 시각 없음, 실시간 다 쓴 창 시각 없음) 전체도 모름.
  const unknown = (fromSnapshot && !base.codex.limitedUntil) || (exhausted && !liveExhaustedUntil(live, nowMs));
  const limitedUntil = limited && !unknown && times.length ? new Date(Math.max(...times)).toISOString() : null;
  return {
    usage: expireCodex({ ...base, codex: { ...base.codex, fiveHour: live.fiveHour, weekly: live.weekly, checkedAt: live.checkedAt, error: null, needsLogin: base.codex.needsLogin, limited, limitedUntil, limitWhy: limited ? (fromSnapshot ? base.codex.limitWhy : "limit") : null } }, nowMs),
    codexLive: true,
  };
}

// ---------------------------------------------------------------- weekly retro ([retro] Issue, written by retro.yml)

export interface RetroView {
  week: string;
  url: string;
  summary: string | null;
  proposals: { title: string; role: string; priority: "now" | "later" }[];
  ideas: number[];
  pending: boolean;
  dataEnough: boolean;
}
const RETRO_STATE_RE = /<!-- orch-retro:v1 (\{[^<>\n]*\}) -->/;
const RETRO_SAVE_RE = /<!-- orch-retro-save:v1 (\{[^\n]*\}) -->/;
/** Latest [retro] Issue body → what the PM 브리핑 card shows. Unknown shapes → null, never invented text. */
export function parseRetro(body: string | null | undefined, url: string): RetroView | null {
  const st = parseJson(RETRO_STATE_RE.exec(body ?? "")?.[1]);
  const week = st ? str(st.week) : null;
  if (!st || !week) return null;
  const save = parseJson(RETRO_SAVE_RE.exec(body ?? "")?.[1]);
  const c = save ? obj(save.claude) : null;
  const props = Array.isArray(c?.proposals) ? (c!.proposals as unknown[]) : [];
  return {
    week,
    url,
    summary: c ? str(c.summary) : null,
    proposals: props.map((p) => obj(p)).filter((p): p is Record<string, unknown> => !!p && typeof p.title === "string")
      .slice(0, 5).map((p) => ({ title: String(p.title).slice(0, 80), role: str(p.role) ?? "", priority: p.priority === "now" ? "now" as const : "later" as const })),
    ideas: Array.isArray(st.ideas) ? (st.ideas as unknown[]).filter((n): n is number => typeof n === "number" && Number.isSafeInteger(n)) : [],
    pending: st.claude !== "done",
    dataEnough: c ? c.dataEnough !== false : true,
  };
}

/** Snapshot older than this → the dashboard asks GitHub to run usage.yml (scheduled runs are often skipped). */
export const USAGE_MAX_AGE_MS = 65 * 60_000;
/** Do not ask again while a usage run started this recently (queued, running or just finished). */
export const USAGE_RETRY_MS = 15 * 60_000;

export function usageStale(u: UsageView | null | undefined, nowMs: number, maxAgeMs = USAGE_MAX_AGE_MS): boolean {
  if (!u) return false; // no usage Issue in this repo → usage is not set up here
  const t = Date.parse(u.updatedAt ?? "");
  return !Number.isFinite(t) || nowMs - t > maxAgeMs;
}

export type UsageRefresh = "fresh" | "requested" | "running" | "unavailable";

/** A '[plan]' Issue waiting for the owner's orch:go, with the latest plan-review (audit) result. Built in plans.ts (server). */
export interface PendingPlan {
  repo: string;
  number: number;
  url: string;
  goal: string;
  /** 화면에 보여 주는 작업 이름(OrchRun.name과 같은 규칙). plain은 hash에 들어가지 않는다. */
  name: string;
  steps: number;
  /** Same as scripts/orch/plan-review.mjs planHash of the normalized plan. */
  hash: string;
  /** Plan JSON top-level "phase" (not part of the normalized plan / hash), null when unset or malformed. */
  phase: string | null;
  review: {
    round: number;
    verdict: "OK" | "REVISE" | "ERROR";
    reviewer: string;
    at: string | null;
    hash: string;
    /** The plan changed after this review (marker hash ≠ current hash). */
    stale: boolean;
  } | null;
}

/** 계획 형식이 깨져 읽을 수 없는 '[plan]' Issue(시작 전·승인 불가). 상황판이 말없이 빼지 않고 보여 주는 용도. */
export interface BrokenPlan { repo: string; number: number; url: string; name: string; error: string }

/** Plan-review rounds per plan (scripts/orch/plan-review.mjs MAX_ROUNDS). */
export const PLAN_REVIEW_ROUNDS = 3;

export type PlanBadgeTone = "ok" | "warn" | "danger" | "muted";

/** Audit badge for a pending plan card. A review of an older plan version is shown as stale, whatever its verdict. */
export function planReviewBadge(review: PendingPlan["review"]): { text: string; tone: PlanBadgeTone; revise: boolean } {
  if (!review) return { text: "감사 전", tone: "muted", revise: false };
  if (review.stale) return { text: "감사 후 수정됨 · 재감사 대기", tone: "muted", revise: false };
  const r = `${review.round}/${PLAN_REVIEW_ROUNDS}`;
  if (review.verdict === "OK") return { text: `감사 OK ${r}`, tone: "ok", revise: false };
  if (review.verdict === "REVISE") return { text: `수정 필요 ${r}`, tone: "warn", revise: true };
  return { text: "감사 실패", tone: "danger", revise: false };
}

/** Result line after POST { action: 'approve' } (status + JSON body from /api/orch). */
export function approveMessage(status: number, body: { ok?: boolean; error?: string; detail?: string } | null): { ok: boolean; text: string } {
  if (status === 200 && body?.ok) return { ok: true, text: "승인함 · orch:go 라벨을 붙였습니다. 엔진이 곧 시작합니다." };
  const e = body?.error;
  if (e === "plan_changed") return { ok: false, text: "계획이 바뀌었습니다. 새로고침 후 다시 확인하세요" };
  if (e === "not_pending") return { ok: false, text: "승인 실패 · 이미 승인됐거나 승인 대기 계획이 아닙니다. 새로고침 후 확인하세요" };
  if (e === "write_unconfigured") return { ok: false, text: "승인 실패 · 서버에 쓰기 토큰(ORCH_GITHUB_TOKEN)이 없습니다" };
  if (e === "unauthorized" || status === 401 || status === 403) return { ok: false, text: "승인 실패 · 관리자 로그인이 필요합니다" };
  return { ok: false, text: `승인 실패 · ${body?.detail ?? e ?? status}` };
}

/** One model's opinion on an idea (scripts/orch/idea-review.mjs clean()). */
export interface Opinion {
  value: "high" | "medium" | "low";
  effort: "S" | "M" | "L";
  risk: "high" | "medium" | "low";
  steps: number | null;
  recommend: "now" | "later" | "hold";
  reasons: string;
}

/** Owner-authored '[idea] 항목' Issue + the latest Actions-bot review (orch-idea:v1 marker). */
export interface Idea {
  repo: string;
  number: number;
  url: string;
  /** Title without the '[idea] ' prefix. */
  title: string;
  /** Issue body, at most 4000 chars: the owner's own opinion as written, or (when `by` is set) without the engine's intro line, markers and signature. */
  mine: string;
  /** Who filed it when not the owner: found = auto mode (label orch:found), retro = weekly retro. */
  by?: "found" | "retro";
  createdAt: string | null;
  closed: boolean;
  /** collecting = no review yet, stale = text changed after the review, codex_pending = Claude only so far. */
  status: "collecting" | "codex_pending" | "done" | "stale";
  review: {
    recommend: "now" | "later" | "hold";
    summary: string;
    agree: string;
    disagree: string;
    at: string | null;
    claude: Opinion | null;
    codex: Opinion | null;
  } | null;
}

export type DeployMode = "batch" | "direct" | "unknown";

/** Card header deploy text: everything merged is deployed ('direct', or 'batch' with 0 pending) → '배포 완료'; pending → '배포 대기 N'; unknown/unreadable → '배포 대기 ?'. */
export function deployLabel(mode: DeployMode, pending: number | null): string {
  if (mode === "direct") return "배포 완료";
  if (mode === "batch" && pending === 0) return "배포 완료";
  if (mode === "batch" && typeof pending === "number" && pending > 0) return `배포 대기 ${pending}`;
  return "배포 대기 ?";
}

/** 오케스트레이터 계획 밖에서 AI가 도는 GitHub Actions 작업(실험실 설계·판정, 아이디어 검토, AI 브리프). */
export interface AiJob { workflow: string; title: string; url: string; agent: "fable" | "opus" | "sonnet" | "codex"; activity: string; startedAt: string; /** planner 실행(엔진 AI 작업)에만 붙음 */ engine?: true }

/** planner 실행: 워크플로 파일 이름 → Claude 모델 종류·활동 글. claude 값은 scripts/orch/models.mjs POLICY와 같다(agents.test.ts가 비교). */
export const PLANNER_JOBS: Record<string, { claude: "opus" | "sonnet"; activity: string }> = {
  "plan-next.yml": { claude: "opus", activity: "다음 계획 쓰는 중" },
  "plan-review.yml": { claude: "opus", activity: "계획 감사 중" },
  "plan-revise.yml": { claude: "sonnet", activity: "계획 고치는 중" },
  "pm-unblock.yml": { claude: "opus", activity: "멈춘 계획 살펴보는 중" },
  "pm-merge.yml": { claude: "opus", activity: "PM PR 검수 중" },
  "idea-review.yml": { claude: "sonnet", activity: "아이디어 검토 중" },
};

/** 실행 목록 응답에서 진행 중(in_progress)인 planner 실행만. queued는 아직 일하는 AI가 없어 넣지 않는다. */
export function plannerRuns(json: unknown): { id: number | null; workflow: string; title: string; url: string; startedAt: string }[] {
  const runs = (json as { workflow_runs?: unknown[] } | null)?.workflow_runs;
  if (!Array.isArray(runs)) return [];
  const out: { id: number | null; workflow: string; title: string; url: string; startedAt: string }[] = [];
  for (const r of runs as ({ id?: unknown; path?: string; display_title?: string; name?: string; html_url?: string; run_started_at?: string; status?: string } | null)[]) {
    if (!r || typeof r !== "object" || r.status !== "in_progress") continue;
    const file = (r.path ?? "").split("/").pop() ?? "";
    if (!Object.prototype.hasOwnProperty.call(PLANNER_JOBS, file)) continue;
    const id = typeof r.id === "number" && Number.isSafeInteger(r.id) && r.id > 0 ? r.id : null;
    out.push({ id, workflow: file, title: (r.display_title ?? r.name ?? file).slice(0, 200), url: r.html_url ?? "", startedAt: r.run_started_at ?? "" });
  }
  return out;
}

/** 워크플로 단계 이름 → 그 단계가 도는 동안 일하는 AI. 대소문자를 구분한다. 준비·정리·메모 단계는 null. */
export function plannerStepAgent(name: unknown): "claude" | "codex" | null {
  if (typeof name !== "string") return null;
  if (name.startsWith("Claude ") && !name.startsWith("Claude weekly usage memo")) return "claude";
  if (name.startsWith("Codex ") && !name.startsWith("Codex login") && !name.startsWith("Codex limit")) return "codex";
  return null;
}

/** GET /actions/runs/{id}/jobs 응답 → 지금 일하는 AI. 읽을 수 없거나 잘린 응답은 ok:false(모름). */
export function plannerAgentOf(json: unknown): { ok: true; agent: "claude" | "codex" | null } | { ok: false } {
  const j = json as { jobs?: unknown; total_count?: unknown } | null;
  const jobs = j?.jobs;
  if (!Array.isArray(jobs)) return { ok: false };
  const total = j?.total_count;
  if (typeof total === "number" && Number.isFinite(total) && total > jobs.length) return { ok: false };
  let agent: "claude" | "codex" | null = null;
  for (const job of jobs) {
    if (!job || typeof job !== "object") return { ok: false };
    const o = job as { status?: unknown; steps?: unknown };
    if (o.status !== "in_progress") continue;
    if (!Array.isArray(o.steps)) return { ok: false };
    for (const s of o.steps) {
      if (!s || typeof s !== "object") return { ok: false };
      if (agent !== null) continue;
      const st = s as { status?: unknown; name?: unknown };
      if (st.status === "in_progress") agent = plannerStepAgent(st.name);
    }
  }
  return { ok: true, agent };
}

/** 진행 중인 Actions 실행 → AI 작업. 알려진 AI 워크플로만(코드만 도는 실험 실행 lab-forecast 등은 뺀다). */
export function parseAiJobs(json: unknown): AiJob[] {
  const runs = (json as { workflow_runs?: unknown[] })?.workflow_runs;
  if (!Array.isArray(runs)) return [];
  const out: AiJob[] = [];
  for (const r of runs as { path?: string; display_title?: string; name?: string; html_url?: string; run_started_at?: string; status?: string }[]) {
    if (r.status !== "in_progress" && r.status !== "queued") continue;
    const file = (r.path ?? "").split("/").pop() ?? "";
    const title = (r.display_title ?? r.name ?? file).slice(0, 200);
    const base = { workflow: file, title, url: r.html_url ?? "", startedAt: r.run_started_at ?? "" };
    if (file === "lab-fable.yml") out.push({ ...base, agent: "fable", activity: /design/.test(title) ? "실험 설계 중" : "실험 판정 중" });
    else if (file === "lab-idea.yml") out.push({ ...base, agent: "fable", activity: "실험 아이디어 검토 중" });
    else if (file === "brief.yml") out.push({ ...base, agent: "opus", activity: "AI 브리프 작성 중" });
    else if (file === "retro.yml") out.push({ ...base, agent: "opus", activity: "주간 회고 작성 중" });
  }
  return out;
}

export interface RepoView {
  repo: string;
  /** 계획 밖 AI 작업(진행 중). 못 읽으면 빈 배열. */
  aiJobs?: AiJob[];
  /** aiJobs를 못 읽었거나(조회 실패·형식 깨짐) 목록이 잘려 일부만 읽었을 때의 오류 글. 정상이면 null. */
  aiJobsError?: string | null;
  plans: PendingPlan[];
  plansError: string | null;
  /** 계획 형식이 깨져 승인 대기·작업 목록 어디에도 안 나오는 계획(번호는 GitHub가 준 순서). 열린 목록을 못 읽으면 []. */
  brokenPlans?: BrokenPlan[];
  /** 승인 대기 후보 중 상한(5개) 때문에 plans에 못 담은 수(후보 수 - 5, 0 이상). 열린 목록을 못 읽으면 0. */
  plansHidden?: number;
  ideas: Idea[];
  ideasError: string | null;
  usage?: UsageView | null;
  /** 사용량 기록(orch:usage Issue)을 못 읽었거나 형식이 깨졌을 때의 오류 글. 기록이 없는 저장소는 usage null에 null. */
  usageError?: string | null;
  usageRefresh?: UsageRefresh;
  /** Hub only: latest weekly retro. */
  retro?: RetroView | null;
  /** 주간 회고(orch:retro Issue)를 못 읽었거나 형식이 깨졌을 때의 오류 글. 허브가 아니면 묻지 않아 null. */
  retroError?: string | null;
  switches: Switches | null;
  switchesError: string | null;
  runs: OrchRun[];
  runsError: string | null;
  /** docs/roadmap.json; null = no file in this repo (404) or it could not be read (then roadmapError is set). */
  roadmap: Roadmap | null;
  roadmapError: string | null;
  /** First-parent commits on main since tag prod-deployed (same count as deploy.yml); null = no tag or read failed. */
  deployPending: number | null;
  /** compare prod-deployed...main: ok → 'batch', 404 (no tag) → 'direct' (deployed on every merge), other failure → 'unknown'. */
  deployMode: DeployMode;
  /** Card app link: ORCH_APP_URLS entry, else roadmap.json app; always null for this dashboard's own repo (isSelf). */
  app: RoadmapApp | null;
  /** ORCH_DEPLOY_EVERY (default 10). */
  deployEvery: number;
  /** docs/patchnotes.json (other projects' patch notes); null = no file (404) or unreadable (then patchNotesError). */
  patchNotes?: PatchNote[] | null;
  patchNotesError?: string | null;
  /** This dashboard's own repo (decided on the server: ORCH_SELF_REPO or SELF_REPO). Its card gets no 'app' link. */
  isSelf: boolean;
}

/** The dashboard's own repository (patch notes tab, project card without an 'app' link). The server may override it with ORCH_SELF_REPO. */
export const SELF_REPO = "jonghee1998/ai-orchestrator";

/** Server-side: is this the dashboard's own repo? ORCH_SELF_REPO (trimmed, non-empty) wins over SELF_REPO. */
export function isSelfRepo(repo: string, env: Readonly<Record<string, string | undefined>>): boolean {
  return repo === (env.ORCH_SELF_REPO?.trim() || SELF_REPO);
}

export interface MergedSwitches {
  /** The dashboard's own repo (RepoView.isSelf) switches; null when that repo is missing or unreadable (never another repo's values). */
  value: Switches | null;
  /** Per key (FLAG_KEYS order), readable repos whose value differs from `value`. Only keys with at least one repo. */
  differs: { key: SwitchKey; repos: string[] }[];
  /** Repos whose switches could not be read (switches null), the own repo included. */
  unreadable: string[];
}

/** One switch set for "apply to every project": the own repo is the reference, the rest are compared to it. */
export function mergedSwitches(repos: RepoView[]): MergedSwitches {
  const self = repos.find((r) => r.isSelf);
  const value = self?.switches ?? null;
  const unreadable = repos.filter((r) => !r.switches).map((r) => r.repo);
  const differs: MergedSwitches["differs"] = [];
  if (value) {
    for (const key of FLAG_KEYS) {
      const list = repos.filter((r) => r.switches && r.switches[key] !== value[key]).map((r) => r.repo);
      if (list.length) differs.push({ key, repos: list });
    }
  }
  return { value: value ? { ...value } : null, differs, unreadable };
}

/** Active runs first (needs-user first), then recent finished ones. */
export function sortRuns(runs: OrchRun[]): OrchRun[] {
  const rank = (r: OrchRun) => (r.needsUser ? 0 : ["done", "cancelled"].includes(r.status) ? 2 : 1);
  return [...runs].sort((a, b) => rank(a) - rank(b) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

/** Idea filter chips: '전체' (null) + one per repo (ORCH_REPOS order), each with its idea count. Zero-count repos keep their chip. */
export function ideaFilterChips(repos: { repo: string; ideas: Idea[] }[]): { repo: string | null; count: number }[] {
  const all = repos.reduce((n, v) => n + v.ideas.length, 0);
  return [{ repo: null, count: all }, ...repos.map((v) => ({ repo: v.repo, count: v.ideas.length }))];
}

/** Ideas to show for the chosen repo (null = all), newest first. Does not mutate the input. */
export function filterIdeas(repos: { repo: string; ideas: Idea[] }[], repo: string | null): Idea[] {
  const list = repos.filter((v) => repo === null || v.repo === repo).flatMap((v) => v.ideas);
  return [...list].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

/** Repo preselected in the register form: the filtered one, else the first repo. */
export function defaultIdeaRepo(repos: { repo: string }[], filter: string | null): string {
  return filter !== null && repos.some((v) => v.repo === filter) ? filter : (repos[0]?.repo ?? "");
}

// ---------------------------------------------------------------- roadmap (docs/roadmap.json: 0단계 setup, 6단계 expansion)

export type RoadmapStatus = "done" | "doing" | "todo" | "na";
export interface RoadmapItem {
  id: string;
  /** At most 24 chars. */
  title: string;
  status: RoadmapStatus;
  /** At most 80 chars. */
  note: string | null;
  /** PR number or file path. */
  ref: number | string | null;
  /** PM-managed to-dos (phases only; same format everywhere). Empty when unset. */
  tasks: RoadmapTask[];
}
export interface RoadmapTask { title: string; owner: "me" | "ai"; status: "done" | "todo" }
export const ROADMAP_TASK_TITLE_MAX = 40;

function roadmapTasks(v: unknown): RoadmapTask[] {
  const out: RoadmapTask[] = [];
  for (const t of Array.isArray(v) ? v : []) {
    const o = obj(t);
    const title = str(o?.title);
    if (!o || !title || (o.owner !== "me" && o.owner !== "ai") || (o.status !== "done" && o.status !== "todo")) continue;
    out.push({ title: title.slice(0, ROADMAP_TASK_TITLE_MAX), owner: o.owner, status: o.status });
  }
  return out;
}
/** Link to the project's own app screen (roadmap.json top-level "app"). The card always shows '대시보드 열기' (label kept for compatibility, not displayed). */
export interface RoadmapApp { label: string | null; url: string }
export interface Roadmap { version: number; setup: RoadmapItem[]; expansion: RoadmapItem[]; phases: RoadmapItem[]; app: RoadmapApp | null }

export const ROADMAP_TITLE_MAX = 24;
export const ROADMAP_NOTE_MAX = 80;
export const ROADMAP_APP_LABEL_MAX = 12;
const ROADMAP_STATUSES = new Set<string>(["done", "doing", "todo", "na"]);

function roadmapItem(v: unknown): RoadmapItem | null {
  const o = obj(v);
  const id = str(o?.id);
  const title = str(o?.title);
  if (!o || !id || !title) return null;
  const status = str(o.status);
  const ref = typeof o.ref === "number" && Number.isInteger(o.ref) && o.ref > 0 ? o.ref : (str(o.ref)?.slice(0, 200) ?? null);
  return {
    id: id.slice(0, 10),
    title: title.slice(0, ROADMAP_TITLE_MAX),
    status: status && ROADMAP_STATUSES.has(status) ? (status as RoadmapStatus) : "todo",
    note: str(o.note)?.slice(0, ROADMAP_NOTE_MAX) ?? null,
    ref,
    tasks: roadmapTasks(o.tasks),
  };
}

/**
 * Shared app-link check (roadmap.json "app" and ORCH_APP_URLS). Only a well-formed https:// URL is accepted; anything
 * else → null. URL and label are trimmed, label cut to 12 chars, blank/non-string label → null.
 */
export function parseAppLink(url: unknown, label: unknown): RoadmapApp | null {
  const u = str(url)?.trim();
  if (!u || !u.startsWith("https://")) return null;
  try { if (new URL(u).protocol !== "https:") return null; } catch { return null; }
  return { label: str(label)?.trim().slice(0, ROADMAP_APP_LABEL_MAX) || null, url: u };
}

/** roadmap.json "app": { label?, url } → parseAppLink. */
function roadmapApp(v: unknown): RoadmapApp | null {
  const o = obj(v);
  return o ? parseAppLink(o.url, o.label) : null;
}

/**
 * Server variable ORCH_APP_URLS: comma list of 'owner/repo=https://…' or 'owner/repo=label|https://…'.
 * Entries, repo names, labels and URLs are trimmed; repo names compared case-insensitively; the first well-formed
 * entry for the repo wins; malformed entries are skipped. No entry → null.
 */
export function appFromEnv(repo: string, env: Readonly<Record<string, string | undefined>>): RoadmapApp | null {
  const want = repo.trim().toLowerCase();
  for (const raw of (env.ORCH_APP_URLS ?? "").split(",")) {
    const entry = raw.trim();
    const eq = entry.indexOf("=");
    if (eq <= 0 || entry.slice(0, eq).trim().toLowerCase() !== want) continue;
    const value = entry.slice(eq + 1);
    const bar = value.indexOf("|");
    const app = bar >= 0 ? parseAppLink(value.slice(bar + 1), value.slice(0, bar)) : parseAppLink(value, null);
    if (app) return app;
  }
  return null;
}

/** Parse docs/roadmap.json. Not a JSON object → null; malformed items skipped, long strings cut, unknown status → todo. */
export function parseRoadmap(text: string | null | undefined): Roadmap | null {
  const j = parseJson(text ?? undefined);
  if (!j) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map(roadmapItem).filter((i): i is RoadmapItem => i !== null);
  const version = num(j.version);
  return { version: version !== null && Number.isInteger(version) && version > 0 ? version : 1, setup: list(j.setup), expansion: list(j.expansion), phases: list(j.phases), app: roadmapApp(j.app) };
}

/**
 * docs/patchnotes.json → newest first, only well-formed entries ({version 'x.y.z', date 'YYYY-MM-DD', title, items[], pr?}).
 * Accepts a bare array or { notes: [...] }. Not JSON / no valid entry → null.
 */
export function parsePatchNotes(text: string | null | undefined): PatchNote[] | null {
  const raw = (() => { try { return JSON.parse(text ?? ""); } catch { return null; } })();
  const arr: unknown[] | null = Array.isArray(raw) ? raw : raw && Array.isArray(raw.notes) ? raw.notes : null;
  if (!arr) return null;
  const ok = arr.flatMap((x) => {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.version !== "string" || !/^\d+\.\d+\.\d+$/.test(o.version) || typeof o.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.date)
      || typeof o.title !== "string" || !o.title.trim() || !Array.isArray(o.items)) return [];
    const items = o.items.filter((i): i is string => typeof i === "string" && i.trim() !== "");
    if (!items.length) return [];
    const pr = typeof o.pr === "number" && Number.isInteger(o.pr) && o.pr > 0 ? o.pr : undefined;
    return [{ version: o.version, date: o.date, title: o.title.trim(), items, ...(pr ? { pr } : {}) } as PatchNote];
  });
  if (!ok.length) return null;
  const key = (v: string) => v.split(".").map((n) => n.padStart(6, "0")).join(".");
  return ok.sort((a, b) => key(b.version).localeCompare(key(a.version)));
}

/**
 * Phase status derived from linked runs. An item whose ref is a positive integer and that matches an OrchRun number
 * takes the run's state: done → 'done'; implementing/reviewing/fixing/finalizing/awaiting_merge/waiting/blocked → 'doing';
 * cancelled keeps the roadmap value. With no matching run (an old run pushed out of the recent-20 list, or a plan Issue
 * that is not a run yet) the roadmap.json value is used as is — so the PM also sets finished phases to 'done' in roadmap.json.
 * Does not mutate the input.
 */
export function phaseStatus(items: RoadmapItem[], runs: OrchRun[]): RoadmapItem[] {
  return items.map((i) => {
    if (typeof i.ref !== "number" || !Number.isInteger(i.ref) || i.ref <= 0) return { ...i };
    const run = runs.find((r) => r.number === i.ref);
    if (!run || run.status === "cancelled") return { ...i };
    return { ...i, status: run.status === "done" ? "done" : "doing" };
  });
}

/** Checklist progress. 'na' items are left out of the total; text = '완료/전체'. */
export function roadmapCount(items: RoadmapItem[]): { done: number; doing: number; todo: number; total: number; text: string } {
  const c = { done: 0, doing: 0, todo: 0 };
  for (const i of items) if (i.status !== "na") c[i.status]++;
  const total = c.done + c.doing + c.todo;
  return { ...c, total, text: `${c.done}/${total}` };
}

// ---------------------------------------------------------------- architecture (docs/architecture.json: 구조 탭)

export type ArchTone = "plain" | "accent" | "deep";
export interface ArchBox { x: number; y: number; w: number; h: number; lines: string[]; tone: ArchTone }
export interface ArchArrow { points: [number, number][] }
export type ArchBlock =
  | { type: "text"; lines: string[] }
  | { type: "table"; head: string[]; rows: string[][] }
  | { type: "diagram"; width: number; height: number; label: string; boxes: ArchBox[]; arrows: ArchArrow[]; caption: string | null };
export interface ArchSection { no: string; kicker: string; title: string; blocks: ArchBlock[] }
export interface Architecture { version: number; purpose: string | null; sections: ArchSection[] }

/** Raw file size limit (UTF-8 bytes) for docs/architecture.json. */
export const ARCH_MAX_BYTES = 65_536;
export const ARCH_LIMITS = {
  purpose: 60, kicker: 12, title: 40, no: 4, line: 120, cell: 40, boxLine: 18, label: 120, caption: 80,
  sections: 12, blocks: 6, textLines: 8, cols: 4, rows: 20, boxes: 24, arrows: 30, boxLines: 3,
  minPoints: 2, maxPoints: 6, width: 300, minHeight: 40, maxHeight: 1200,
} as const;
const L = ARCH_LIMITS;

/** Cut to n code points (no splitting of surrogate pairs). */
const cut = (s: string, n: number) => { const a = Array.from(s); return a.length > n ? a.slice(0, n).join("") : s; };
/** Box text: at most 18 chars per line; longer → 17 chars + '…'. */
const cutEllipsis = (s: string, n: number) => { const a = Array.from(s); return a.length > n ? a.slice(0, n - 1).join("") + "…" : s; };
const strList = (v: unknown, maxItems: number, maxLen: number) =>
  (Array.isArray(v) ? v : []).map(str).filter((s): s is string => s !== null).slice(0, maxItems).map((s) => cut(s, maxLen));

function archBox(v: unknown, height: number): ArchBox | null {
  const o = obj(v);
  if (!o) return null;
  const [x, y, w, h] = [num(o.x), num(o.y), num(o.w), num(o.h)];
  if (x === null || y === null || w === null || h === null || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > L.width || y + h > height) return null;
  const lines = (Array.isArray(o.lines) ? o.lines : []).map(str).filter((s): s is string => s !== null).slice(0, L.boxLines).map((s) => cutEllipsis(s, L.boxLine));
  if (!lines.length) return null;
  const tone: ArchTone = o.tone === "accent" || o.tone === "deep" ? o.tone : "plain";
  return { x, y, w, h, lines, tone };
}

function archArrow(v: unknown, height: number): ArchArrow | null {
  const pts = obj(v)?.points;
  if (!Array.isArray(pts) || pts.length < L.minPoints || pts.length > L.maxPoints) return null;
  const points: [number, number][] = [];
  for (const p of pts) {
    if (!Array.isArray(p) || p.length !== 2) return null;
    const [x, y] = [num(p[0]), num(p[1])];
    if (x === null || y === null || x < 0 || y < 0 || x > L.width || y > height) return null;
    points.push([x, y]);
  }
  return { points };
}

function archBlock(v: unknown): ArchBlock | null {
  const o = obj(v);
  if (!o) return null;
  if (o.type === "text") {
    const lines = strList(o.lines, L.textLines, L.line);
    return lines.length ? { type: "text", lines } : null;
  }
  if (o.type === "table") {
    const head = (Array.isArray(o.head) ? o.head : []).slice(0, L.cols).map((c) => cut(typeof c === "string" ? c.trim() : "", L.cell));
    if (!head.length || head.every((c) => !c)) return null;
    const rows = (Array.isArray(o.rows) ? o.rows : []).filter(Array.isArray).slice(0, L.rows)
      .map((r: unknown[]) => head.map((_, i) => cut(typeof r[i] === "string" ? (r[i] as string).trim() : "", L.cell)));
    return rows.length ? { type: "table", head, rows } : null;
  }
  if (o.type === "diagram") {
    const height = o.height;
    if (o.width !== L.width || typeof height !== "number" || !Number.isInteger(height) || height < L.minHeight || height > L.maxHeight) return null;
    const boxes = (Array.isArray(o.boxes) ? o.boxes : []).map((b) => archBox(b, height)).filter((b): b is ArchBox => b !== null).slice(0, L.boxes);
    const arrows = (Array.isArray(o.arrows) ? o.arrows : []).map((a) => archArrow(a, height)).filter((a): a is ArchArrow => a !== null).slice(0, L.arrows);
    if (!boxes.length) return null;
    const caption = str(o.caption);
    return { type: "diagram", width: L.width, height, label: cut(str(o.label) ?? "", L.label), boxes, arrows, caption: caption ? cut(caption, L.caption) : null };
  }
  return null;
}

function archSection(v: unknown): ArchSection | null {
  const o = obj(v);
  const no = str(o?.no);
  const title = str(o?.title);
  if (!o || !no || !title) return null;
  const blocks = (Array.isArray(o.blocks) ? o.blocks : []).map(archBlock).filter((b): b is ArchBlock => b !== null).slice(0, L.blocks);
  if (!blocks.length) return null;
  return { no: cut(no, L.no), kicker: cut(str(o.kicker) ?? "", L.kicker), title: cut(title, L.title), blocks };
}

/**
 * Parse docs/architecture.json. Over 65,536 UTF-8 bytes, not a JSON object or no valid section → null.
 * Malformed blocks/sections, out-of-range boxes/arrows are dropped; long strings and lists are cut.
 * Strings stay plain text (rendered as text, never as HTML).
 */
export function parseArchitecture(text: string | null | undefined): Architecture | null {
  if (typeof text !== "string" || new TextEncoder().encode(text).length > ARCH_MAX_BYTES) return null;
  const j = parseJson(text);
  if (!j) return null;
  const sections = (Array.isArray(j.sections) ? j.sections : []).map(archSection).filter((s): s is ArchSection => s !== null).slice(0, L.sections);
  if (!sections.length) return null;
  const version = num(j.version);
  const purpose = str(j.purpose);
  return { version: version !== null && Number.isInteger(version) && version > 0 ? version : 1, purpose: purpose ? cut(purpose, L.purpose) : null, sections };
}

/** ORCH_DEPLOY_EVERY as a positive integer (deploy.yml default 10); missing or odd values → 10. */
export function deployEveryFromVars(vars: { name: string; value: string }[]): number {
  const v = (vars.find((x) => x.name === "ORCH_DEPLOY_EVERY")?.value ?? "").trim();
  return /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : 10;
}

/** 'Step 2/3', 스텝 수를 모르면(total 0) 'Step 2'. */
export function stepRef(step: number | string, total: number): string {
  return total > 0 ? `Step ${step}/${total}` : `Step ${step}`;
}

/** 작업 줄의 스텝 글. 계획을 못 읽었으면 '스텝 수를 읽지 못함'(0개·0/0으로 보이지 않게). */
export function runStepText(r: Pick<OrchRun, "status" | "nowSteps" | "total" | "passed" | "planError">): string {
  if (r.planError) return "스텝 수를 읽지 못함";
  const now = nowStepsLabel(r);
  return r.status === "waiting" ? `${r.total}개 스텝` : `스텝 ${r.passed}/${r.total} 통과${now ? ` · 지금 ${now}` : ""}`;
}

/** "2번" or, while steps run side by side, "2·3번". null when no step is in progress. */
export function nowStepsLabel(r: Pick<OrchRun, "status" | "nowSteps">): string | null {
  if (["done", "awaiting_merge", "finalizing", "rechecking", "waiting", "cancelled"].includes(r.status) || !r.nowSteps.length) return null;
  return `${r.nowSteps.join("·")}번`;
}
