// 시험장 전용 시험 스위치 (엔진 2.100.0). 전체 점검 11번(모든 경로를 시험장에서 실제로 돌리기)을 위해.
// 스위치(ORCH_FABLE 등)는 저장소 변수라 PM 세션에서 못 바꾸고, 시험장에서 한 번도 꺼 본 적이 없어
// 'Fable OFF라 Opus'·'Codex OFF'·'Claude 한도 → Codex가 이어서' 같은 경로가 실제로 돈 적이 없었다(2026-12-13 점검).
// 그래서 시험장(orch-sandbox) main의 .github/orch-test-switches.json 이 있으면 엔진 워크플로가 그 내용을
// ORCH_TEST_SWITCHES 로 넘기고, 여기서 저장소 변수 위에 덮는다. 다른 저장소에서는 아무 일도 하지 않는다.
// 형식: {"until":"<ISO, 지금부터 6시간 안>","switches":{"fable":"off","codex":"off",...},"fakeClaudeLimitUntil":"<ISO>"}
//   until 이 지났거나 6시간보다 멀면 통째로 무시(잊고 둔 파일이 시험장을 계속 바꾸지 않게).
//   2.103.0: "fakeClaudeWeek":{"pct":63,"resetsAt":"<ISO, 8일 안>"} 가짜 Claude 7일 사용량, "claudeCap":"30" 잠금 %(10단위) — 주간 잠금 시험(weekly-lock.mjs).
//   2.113.0: "forceCaseRetry":true 구현 뒤 경우 표가 맞아도 '경우 표 채우기'(구현 대화 이어서)를 한 번 돌림.
//   2.147.0: "models":{"opus":"claude-opus-5-6","sonnet":"claude-sonnet-5-6"} 엔진이 부르는 Claude 모델을 시험장에서만 바꿔 새 모델을 같은 계획으로 비교.
//     열쇠는 opus·sonnet·fable, 값은 같은 계열의 정식 이름(claude-<계열>-<숫자>[-<숫자>])만. 다른 저장소·기한 지남이면 아무것도 안 바뀐다.
//   2.154.0: "handoff":true 단계 사이 인수인계 글(.orch/SUMMARY.md)을 handoff 양식(한 일·정한 것과 이유·안 한 것·다음 단계가 알 것·확인 방법)으로
//     쓰게 하고, 다음 스텝·고치는 AI에게 앞 글의 해당 절을 그대로 넘긴다(core.mjs handoffPrompt). true(불리언)만 켜짐. 다른 저장소·기한 지남이면 그대로.
//   fakeClaudeLimitUntil: 그때까지 Claude 구현·수정이 '사용량 한도'로 끝난 것처럼 한다(진짜 한도 판정 코드 limit.mjs 를 그대로 탐).

export const SANDBOX_REPO = "jonghee1998/orch-sandbox";
/** 2.193.0: 허브 저장소(건강검진 health.yml이 사는 곳). 엔진 워크플로가 엔진을 받아 오는 주소와 같아야 한다(pm-unblock.test가 확인). */
export const HUB_REPO = "jonghee1998/ai-orchestrator";
export const TEST_FILE = ".github/orch-test-switches.json";
export const MAX_HOURS = 6;
export const SWITCH_ENV = {
  sonnet: "ORCH_SONNET", opus: "ORCH_OPUS", fable: "ORCH_FABLE", codex: "ORCH_CODEX", codexDev: "ORCH_CODEX_DEV",
  paused: "ORCH_PAUSED", auto: "ORCH_AUTO", parallel: "ORCH_PARALLEL", join: "ORCH_JOIN_STEPS", ask: "ORCH_ASK", onePr: "ORCH_ONE_PR", gather: "ORCH_GATHER", split: "ORCH_SPLIT_WRITE", short: "ORCH_SHORT", lowEffort: "ORCH_LOW_EFFORT", draft: "ORCH_DRAFT", auditFix: "ORCH_AUDIT_FIX",   // 2.104.0: 작업 시간대(window) 없앰
};
const VALUE_RE = /^[\w:.\- ]{0,20}$/;
// 2.147.0: 모델 바꿔 시험 — 엔진이 쓰는 이름(core.mjs MODEL_LIGHT/HEAVY/FABLE)에서 계열로.
export const MODEL_KEYS = { sonnet: "sonnet", opus: "opus", fable: "claude-fable-5-2" };
const MODEL_ID_RE = /^claude-(opus|sonnet|fable)-\d{1,2}(-\d{1,2})?$/;

const within = (iso, nowMs) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) && t > nowMs && t - nowMs <= MAX_HOURS * 3600_000;
};

/** 시험 스위치 파일 내용(env.ORCH_TEST_SWITCHES)을 읽는다. 시험장이 아니거나 형식이 틀리거나 기한이 지났으면 null. */
export function readTestSwitches(env = {}, nowMs = Date.now()) {
  if (env.GITHUB_REPOSITORY !== SANDBOX_REPO) return null;
  const raw = String(env.ORCH_TEST_SWITCHES ?? "").trim();
  if (!raw) return null;
  let j;
  try { j = JSON.parse(raw); } catch { return null; }
  if (!j || typeof j !== "object" || !within(j.until, nowMs)) return null;
  const switches = {};
  for (const [k, v] of Object.entries(j.switches ?? {})) {
    if (SWITCH_ENV[k] && VALUE_RE.test(String(v))) switches[SWITCH_ENV[k]] = String(v);
  }
  const fake = within(j.fakeClaudeLimitUntil, nowMs) ? new Date(Date.parse(j.fakeClaudeLimitUntil)).toISOString() : null;
  const wk = j.fakeClaudeWeek;
  const wkReset = Date.parse(wk?.resetsAt ?? "");
  const fakeClaudeWeek = wk && Number(wk.pct) >= 0 && Number(wk.pct) <= 100 && Number.isFinite(wkReset) && wkReset > nowMs && wkReset - nowMs <= LIMIT_MAX_MS
    ? { pct: Number(wk.pct), resetsAt: new Date(wkReset).toISOString(), checkedAt: new Date(nowMs).toISOString() } : null;
  const claudeCap = /^(10|20|30|40|50|60|70|80|90|100)$/.test(String(j.claudeCap ?? "")) ? String(j.claudeCap) : null;
  const forceCaseRetry = j.forceCaseRetry === true;   // 2.113.0: 경우 표 채우기(이어서) 경로 시험
  const models = {};   // 2.147.0: 엔진 이름 → 시험할 정식 이름. 계열이 다르면(opus 자리에 sonnet 이름 등) 버림.
  for (const [k, v] of Object.entries(j.models && typeof j.models === "object" ? j.models : {})) {
    const m = MODEL_ID_RE.exec(String(v));
    if (MODEL_KEYS[k] && m && m[1] === k) models[MODEL_KEYS[k]] = String(v);
  }
  const handoff = j.handoff === true;   // 2.154.0: 인수인계 글 handoff 양식 시험("true" 글자·1은 꺼짐)
  return { until: new Date(Date.parse(j.until)).toISOString(), switches, fakeClaudeLimitUntil: fake, fakeClaudeWeek, claudeCap, forceCaseRetry, models, handoff };
}

/** 저장소 변수(env) 위에 시험 스위치를 덮은 env. 시험 스위치가 없으면 env 그대로. */
export function withTestSwitches(env = {}, nowMs = Date.now()) {
  const t = readTestSwitches(env, nowMs);
  return t && Object.keys(t.switches).length ? { ...env, ...t.switches } : env;
}

/** 2.147.0: 모델 이름 하나를 시험 스위치 models 대로 바꾼다(시험장·기한 안일 때만). */
export function swapModel(model, env = {}, nowMs = Date.now()) {
  return readTestSwitches(env, nowMs)?.models?.[model] ?? model;
}

/** 2.147.0: claude_args 조각의 --model·--fallback-model 값을 시험 스위치 models 대로 바꾼다. 나머지 글자는 그대로. */
export function swapModelArgs(args, env = {}, nowMs = Date.now()) {
  const map = readTestSwitches(env, nowMs)?.models;
  if (!map || !Object.keys(map).length || !args) return args;
  return mapModelArgs(args, (m) => map[m] ?? m);
}
/** claude_args 조각의 --model·--fallback-model 값만 바꾼다(여기와 core.modelIdArgs가 함께 씀). */
export const mapModelArgs = (args, to) => String(args).replace(/(--(?:fallback-)?model )(\S+)/g, (_all, flag, m) => flag + to(m));

/** 2.154.0: 인수인계 글 handoff 양식 시험이 켜졌는지(시험장·기한 안·"handoff":true 일 때만). */
export function handoffOn(env = {}, nowMs = Date.now()) {
  return readTestSwitches(env, nowMs)?.handoff === true;
}

/** 가짜 Claude 한도의 대본(claude-execution-output.json) — limit.mjs 가 진짜 한도 이벤트처럼 읽는다. */
export function fakeLimitTranscript(untilIso) {
  const resetsAt = Math.floor(Date.parse(untilIso) / 1000);
  return `${JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt, unifiedWindows: { five_hour: { status: "rejected", resetsAt } } } })}\n`
    + `${JSON.stringify({ type: "result", is_error: true, result: "시험장 시험: 가짜 Claude 사용량 한도" })}\n`;
}

// 워크플로 단계 조건(if:)은 JS가 아니라 vars.ORCH_CODEX / vars.ORCH_CODEX_DEV 를 직접 본다(2.100.0 검수 지적).
// 그래서 시험장 단계가 시험 스위치를 덮은 실제 값을 ORCH_GATE_CODEX / ORCH_GATE_CODEX_DEV 로 $GITHUB_ENV 에 쓰고,
// 단계 조건은 (env.ORCH_GATE_CODEX || vars.ORCH_CODEX) 를 본다. 다른 저장소에선 이 단계가 안 돌아 vars 그대로.
// 2.100.0: 모든 스위치. 워크플로가 vars.ORCH_X 대신 (env.ORCH_GATE_X || vars.ORCH_X)로 읽는다. 예외(2.263.0): ORCH_SHORT는 아직 시험장에서만 켜지게 env.ORCH_GATE_SHORT만 읽는다.
export const GATE_ENV = Object.fromEntries(Object.values(SWITCH_ENV).map((k) => [k, k.replace(/^ORCH_/, "ORCH_GATE_")]));
/** 단계 조건에 쓸 값 줄(KEY=값). 시험 스위치가 그 스위치를 덮을 때만. */
export function gateLines(env = {}, nowMs = Date.now()) {
  const t = readTestSwitches(env, nowMs);
  if (!t) return [];
  return Object.entries(GATE_ENV).filter(([k]) => k in t.switches).map(([k, g]) => `${g}=${t.switches[k]}`);
}

import { fileURLToPath } from "node:url";
import { appendFileSync } from "node:fs";
import { LIMIT_MAX_MS } from "./limit.mjs";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === "gate") {
  const lines = gateLines(process.env);
  if (lines.length && process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, lines.join("\n") + "\n");
  console.log(lines.length ? `단계 조건용 시험 스위치: ${lines.join(", ")}` : "단계 조건용 시험 스위치 없음");
}

/** 기본이 끔인 스위치: on·true·1일 때만 켬(비었거나 모르는 값은 끔). */
export const onlyOn = (e, name) => /^(on|true|1)$/i.test(String(withTestSwitches(e)[name] ?? "").trim());
