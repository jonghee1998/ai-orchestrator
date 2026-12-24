// Auto mode: write the next plan without a person, so the project keeps moving after a run finishes.
//   node plan-next.mjs prepare  → outputs: skip, reason, codex_prompt, claude_prompt (+ files in $RUNNER_TEMP)
//   node plan-next.mjs publish  → opens the "[plan] …" Issue as the owner (plan-review → auto start follows),
//                                 or records "nothing to do" and the human to-do list in the orch:human Issue.
// Flow inside plan-next.yml: Codex (read-only) writes a fact sheet about the current phase's remaining work and the
// code it touches → Claude (Opus) picks the next piece of work and writes the plan, using the fact sheet.
// 2.245.0 (work-source.mjs): only work of a phase still open in docs/roadmap.json becomes a plan. With no open phase the run only looks for
// work and lists it in the idea box ([idea] Issues, label orch:found) — it never writes a plan. Whatever else the AI finds goes to the same list.
// 2.250.0 (ask.mjs): an Issue with the orch:ask label comes first and skips every guard below except pause/weekly lock — one ordered job, also with auto mode off.
// Guards (automatic plans): auto mode only; nothing open ([plan] Issue or orch:run, except one run on its last check — prewrite.mjs); a blocked run holds planning only while Codex PM may
// still resume it (C.PARK_AFTER_MIN) — after that it waits for a person and the next plan avoids its area; a daily cap;
// after "nothing to do" it does not run again until main changes — and, unless a place to pick work from changed too, for MINOR_REST_H hours.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { writerGate } from "./models.mjs";
import { client } from "./github.mjs";
import { openAlert } from "./repeat-guard.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";
import { codexOpen } from "./codex-memo.mjs";
import { limitUntil } from "./limit.mjs";
import { outputWriter } from "./gh-output.mjs";
import { writeMarker, readMarker, stripMarkers } from "./markers.mjs";   // 2.159.0 표식 한 곳
import { kstDay } from "./iso-time.mjs";   // 2.159.0 한국 날짜 한 곳
import { bashRule, PLAN_BASH } from "./bash-rule.mjs";
import { PLAN_MARK, nearlyDone, lookAt, baseNote, baseLost, withAfter } from "./prewrite.mjs";
import { FOUND_MAX, readAuto, readPhases, mayStart, readFound, openFound, openNext, isNextStep, readNextStep, nextStepRule, fileFound, readFinds, planIdea, phaseSection, foundSection, foundRule, letters } from "./work-source.mjs";
import { PM_LABEL } from "./outside-work.mjs";
import { nextAsk, beginAsk, askPrompt, fileAsk, askOn, holdAsk, planOf, ASK_ONE_STEP } from "./ask.mjs";   // 2.250.0 시킨 일의 계획 쓰기
import { findFor, findOn } from "./find-files.mjs";   // 2.254.0 볼 만한 파일을 프로그램이 먼저
import { SCREEN_ONLY_MARK } from "./screen-gate.mjs";

export const HUMAN_LABEL = "orch:human";
export { PLAN_MARK };
export const DEFAULT_DAILY_CAP = 8;


/**
 * Should plan-next run now?
 * @param issues   open + recently closed issues (REST /issues objects; PRs are ignored)
 * @param human    the orch:human Issue or null
 * @param mainSha  current main HEAD
 * @param codex Codex가 지금 대신 쓸 수 있나(codex-memo.codexOpen과 스위치 codexDev를 함께 본 값)
 * @param phases 저절로 할 로드맵 단계(work-source.readPhases). 남은 단계가 없거나 사용자가 진행하기로 한 프로젝트가 아니면(readAuto hold, 2.246.0) []이고, 계획을 쓰지 않고 찾은 일만 목록에 적는다(결과 list: true). null = 못 읽음 → 쓰지 않음
 * @param wantNext 로드맵의 다음 할 일을 아이디어함에 하나 올릴 차례(hold이고 남은 단계가 있고 열린 것이 없음, 2.246.0). @param nextClosedAt 마지막 그 항목이 닫힌 시각
 * @param found 아이디어함에 열려 있는 찾은 일 수(null = 못 읽음)
 */
export function gate({ auto, issues, human, mainSha, nowMs = Date.now(), dailyCap = DEFAULT_DAILY_CAP, switches = null, source = null, codex = false, phases = null, found = null, wantNext = false, nextClosedAt = null }) {
  if (!auto) return { skip: true, reason: "자동 모드 꺼짐" };
  // 2.98.0: 일시정지·모델 스위치도 엔진 스텝과 같이 따른다(switches 없으면 예전처럼 자동 모드만).
  const w = switches ? writerGate("plan-write", switches, nowMs, codex) : { skip: false, claude: true };
  if (w.skip) return { skip: true, reason: w.reason };
  const real = issues.filter((i) => !i.pull_request);
  // 2.95.5: 막나/안 막나는 C.runState·C.blocksNextPlan 한 곳에서 — 여기는 이유 문구만 고른다(순찰 G2와 같은 판정).
  const state = (i) => C.runState(i, nowMs);
  const open = real.filter((i) => !["closed", "cancelled"].includes(state(i)));
  const alert = openAlert(open);   // 2.25.0: 같은 이유 반복 중단 알림 — 닫힐 때까지 새 계획을 쓰지 않는다
  if (alert) return { skip: true, reason: `같은 이유로 반복해서 멈춘 알림이 열려 있음 (#${alert.number}) — 원인을 고치고 닫으면 다시` };
  const parked = open.filter((i) => state(i) === "parked");   // 사람 판단 대기 run은 막지 않고, 계획 AI에게 피하라고 알려 준다
  // 2.221.0: 막는 것이 끝나는 중인 계획 하나뿐이면 미리 쓴다(prewrite.mjs)
  const blockers = open.filter((i) => C.blocksNextPlan(i, nowMs)), blocker = blockers[0], base = blockers.length === 1 ? nearlyDone(blocker, nowMs) : null;
  if (blocker && !base) {
    const st = state(blocker);
    if (st === "blocked") return { skip: true, reason: `중단된 run 이 있음 (#${blocker.number}) — 자동 재개 시도 중(${C.PARK_AFTER_MIN}분)` };
    if (st === "running") return { skip: true, reason: `진행 중인 run 이 있음 (#${blocker.number})` };
    return { skip: true, reason: `열린 계획이 있음 (#${blocker.number})` };
  }
  if (!Array.isArray(phases)) return { skip: true, reason: "docs/roadmap.json을 읽지 못함 — 로드맵에 남은 일인지 확인할 수 없어 쓰지 않음" };
  const list = !phases.length, st = readNextState(human?.body);
  if (list) {   // 2.245.0: 로드맵이 끝난 저장소 — 저절로 할 일이 없다. 찾은 일을 하루 한 번, 목록이 찰 때까지만 적는다
    if (base) return { skip: true, reason: `진행 중인 run 이 있음 (#${blocker.number}) — 저절로 할 로드맵 단계가 없어 미리 쓸 것이 없음` };
    if (found === null) return { skip: true, reason: "아이디어함의 찾은 일을 읽지 못함" };
    if (found >= FOUND_MAX && !wantNext) return { skip: true, reason: `저절로 할 로드맵 단계가 없고, 찾은 일 ${found}개가 아이디어함에서 결정을 기다림` };
    const since = nowMs - Date.parse(st?.listAt ?? "");   // 기록이 없거나 깨졌거나(NaN) 앞날이면 쉬지 않음
    const chosen = wantNext && Date.parse(nextClosedAt ?? "") > Date.parse(st?.listAt ?? "");   // 지난번에 올린 다음 할 일을 사용자가 골랐거나 닫음 → 하루를 기다리지 않고 그다음 것
    if (since >= 0 && since < LIST_REST_H * 3600_000 && !chosen) return { skip: true, reason: `저절로 할 로드맵 단계가 없음 — 찾은 일은 ${LIST_REST_H}시간에 한 번만 살펴봄` };
  }
  const today = kstDay(nowMs);
  const made = real.filter((i) => (i.body ?? "").includes(PLAN_MARK) && i.created_at && kstDay(Date.parse(i.created_at)) === today).length;
  if (made >= dailyCap) return { skip: true, reason: `오늘 자동 계획 ${made}개로 하루 상한(${dailyCap})에 닿음` };
  // 다음 할 일을 올릴 차례면 main·로드맵이 그대로여도 본다(고르거나 닫는 것은 main을 바꾸지 않는다). 되풀이는 위의 하루 한 번(listAt)이 막는다
  if (!wantNext && st?.none && st.mainSha === mainSha) return { skip: true, reason: "지난번에 할 일 없음으로 끝났고 그 뒤 main 이 바뀌지 않음" };
  if (!wantNext && restsOnSameSource(st, { source, human, issues, nowMs })) return { skip: true, reason: `할 일 없음으로 끝난 뒤 고를 자리(로드맵·인수인계·끝난 계획)가 그대로 — ${MINOR_REST_H}시간마다 다시 봄` };
  // 2.213.0: Claude 한도로 못 쓴 것은 풀릴 때 다시(전에는 한도 동안 10분·60분마다 헛돌고, 풀린 뒤에도 최대 1시간을 더 쉬었다).
  // Claude가 쓸 차례가 아니거나 Codex가 대신 쓸 수 있으면 쉬지 않고 아래 실패 규칙(10분·60분)만 따른다.
  if (w.claude && !codex && Date.parse(st?.limitUntil ?? "") > nowMs) return { skip: true, reason: `Claude 사용량 한도 — ${st.limitUntil}에 다시 확인` };
  if (st?.failAt && nowMs - Date.parse(st.failAt) < failCoolMin(st.failCount) * 60_000)
    return { skip: true, reason: `${failCoolMin(st.failCount)}분 안에 계획 작성이 실패함(${st.failCount ?? 1}번째) — 잠시 뒤 다시` };
  return { skip: false, parked: parked.map(parkedInfo), claude: w.claude, base, list };
}

/**
 * 2.200.0 [토큰]: 다음 계획을 고를 자리의 지문 — 로드맵·인수인계 파일, 끝난 계획. 모르면 null(쉬지 않음).
 * 전에는 '할 일 없음' 뒤에도 main이 한 번 바뀔 때마다 처음부터 다시 읽었다: 12-23 허브는 엔진 PR이 합쳐질 때마다 5시간에 6번(한 번 약 $1.5) 돌아 매번 같은 답이었다.
 * 2.245.0: 실패 알림은 더 보지 않는다 — 알림에서 계획을 고르지 않으므로 알림이 열려 있다고 다시 쓸 이유가 없다(알림은 그 Issue가 직접 알린다).
 * @param docs GET /git/trees/{main}:docs 의 tree 배열
 */
export const SOURCE_DOCS = ["PM_HANDOFF.md", "roadmap.json"];
export function sourceKey(docs, issues) {
  if (!Array.isArray(docs) || !Array.isArray(issues)) return null;
  const files = SOURCE_DOCS.map((f) => `${f}:${docs.find((e) => e?.path === f)?.sha ?? "-"}`);
  if (files.every((x) => x.endsWith(":-"))) return null;
  const real = issues.filter((i) => i && !i.pull_request);
  const closed = real.filter((i) => i.state === "closed" && /^\[plan\]/.test(String(i.title ?? ""))).map((i) => String(i.closed_at ?? "")).sort().at(-1) ?? "";
  return crypto.createHash("sha256").update(JSON.stringify([files, closed])).digest("hex").slice(0, 16);
}
/** '할 일 없음' 뒤 고를 자리가 그대로면 MINOR_REST_H 시간 쉰다. 다른 run·PR과 겹쳐서 없던 것이거나 사람이 할 일을 체크했으면 쉬지 않는다. */
export function restsOnSameSource(st, { source, human, issues = [], nowMs }) {
  if (!st?.none || !source || st.source !== source) return false;
  // 겹쳐서 없던 것이면 그 run·PR이 끝날 때 할 수 있다: 이유에 적힌 번호가 그 뒤 닫혔으면 다시 보고, '겹침'이면 쉬지 않는다
  const { overlap, refs } = st.refs ? st : reasonClues(st.reason);
  if (overlap) return false;
  for (const n of refs) {   // 읽은 목록에 없는 번호는 닫혔는지 모르므로 쉬지 않는다
    const i = issues.find((x) => x?.number === n);
    if (!i || Date.parse(i.closed_at ?? "") > Date.parse(st.seenAt ?? st.at)) return false;
  }
  const age = nowMs - Date.parse(st.at ?? "");
  if (!(age >= 0 && age < MINOR_REST_H * 3600_000)) return false;
  // 그때 열려 있던 할 일이 하나라도 체크되거나 사라졌으면 다시 본다. 수로 세면 하나를 체크하고 하나를 새로 적었을 때 놓친다(#918 검수 지적)
  const open = new Set(todoMarks(human?.body));
  return !(Array.isArray(st.todos) && st.todos.some((t) => !open.has(t)));
}
/** '할 일 없음' 이유에서 겹쳐서 없던 것인지(겹치다의 모든 꼴)와 적힌 번호. 상태에는 이유를 잘라 적으므로 자르기 전에 뽑아 둔다. */
export function reasonClues(reason) {
  const r = String(reason ?? "").normalize("NFC");
  return { overlap: /겹[치침쳐쳤친칠칩]/.test(r), refs: [...new Set([...r.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))].slice(0, 30) };
}
/** 열려 있는 사람 할 일(로그인 알림 같은 봇 줄 빼고)의 짧은 지문. */
export const todoMarks = (body) => [...new Set(openTodos(body).filter((t) => !BOT_TODO_RE.test(t)).map((t) => crypto.createHash("sha256").update(todoKey(t)).digest("hex").slice(0, 8)))];

/** 사람 판단을 기다리는 run 요약(다음 계획이 겹치지 않게). */
export function parkedInfo(issue) {
  const st = C.readState(issue.body, issue.number) ?? {};
  const p = C.parsePlan(issue.body);
  return { number: issue.number, title: String(issue.title ?? "").slice(0, 120), step: st.step ?? null, reason: String(st.reason ?? "").slice(0, 300), goal: p.ok ? String(p.plan.goal ?? "").slice(0, 300) : "" };
}

export function parkedSection(parked) {
  if (!parked?.length) return "";
  return [
    "## 사람 판단을 기다리는 run (건드리지 않는다)",
    ...parked.map((r) => `- #${r.number} ${r.title} — Step ${r.step ?? "-"} 중단: ${r.reason}${r.goal ? ` (목표: ${r.goal})` : ""}`),
    "- 위 run 이 고치던 일·파일·기능과 겹치지 않고, 그 결과에 의존하지 않는 일을 고른다. 그 run 의 문제를 대신 풀거나 같은 파일을 바꾸지 않는다.",
    "- 겹치지 않는 일이 없으면 계획을 쓰지 않는다(.orch/NEXT_NONE.md 에 '사람 판단 대기 run 과 겹침'이라고 쓴다).",
  ].join("\n");
}

/**
 * 2.95.2: 아직 안 합쳐진 PR(PM PR·사람 PR 등) 요약. 계획 AI가 이미 PR로 고치는 중인 일을 다시 계획하지 않게 한다
 * (12-12 허브 #616: PM PR #615가 고치는 건강검진 조회 분리를 사람 할 일 목록에서 보고 다시 계획 → 감사가 '이미 됨 확인' 계획으로 바꿔 한 번 헛돎).
 * run 갈래(`orch/…`)의 PR은 진행 중 run 이 이미 막으므로 뺀다. 최대 10개, PR마다 파일 30개까지.
 * @param prs REST /pulls 객체(files: string[] 를 붙여서)
 */
export const OPEN_PR_MAX = 10;
export function openPrInfo(prs) {
  return (Array.isArray(prs) ? prs : [])
    .filter((p) => p && !String(p.head?.ref ?? "").startsWith("orch/"))
    .slice(0, OPEN_PR_MAX)
    .map((p) => ({ number: p.number, title: String(p.title ?? "").replace(/\s+/g, " ").slice(0, 120), branch: String(p.head?.ref ?? "").slice(0, 60), files: (p.files ?? []).slice(0, 30).map((f) => String(f).slice(0, 120)) }));
}
export function openPrSection(prs) {
  if (!prs?.length) return "";
  return [
    "## 아직 안 합쳐진 PR (이미 누가 고치는 중 — 건드리지 않는다)",
    ...prs.map((p) => `- #${p.number} ${p.title} (갈래 \`${p.branch}\`)${p.files.length ? ` — 바꾸는 파일: ${p.files.join(", ")}` : ""}`),
    "- 위 PR이 하는 일이나 바꾸는 파일과 겹치는 일은 고르지 않는다. 사람 할 일·인수인계·검수 지적에 같은 일이 적혀 있어도 이 PR이 하고 있으면 고르지 않는다(합쳐지면 main에 들어온다).",
    "- 겹치지 않는 일이 없으면 계획을 쓰지 않는다(.orch/NEXT_NONE.md 에 '열린 PR과 겹침 (#번호)'이라고 쓴다).",
  ].join("\n");
}

export const readNextState = (body) => readMarker(body, "next");

const CONTEXT_FILES = "`docs/roadmap.json`(진행 단계·상태), `docs/PM_HANDOFF.md`(현재 상태·결정·다음 할 일·계획 작성 체크리스트), `docs/DIAGNOSIS.md`·`docs/ORCH_MANUAL.md`·`CLAUDE.md`(있으면)";

/** '할 일 없음' 뒤 쉬는 시간, 로드맵이 끝난 저장소가 찾은 일을 살펴보는 간격. */
export const MINOR_REST_H = 6, LIST_REST_H = 24;
/**
 * 2.95.3: 작은 검수 지적은 일거리가 아니다(사람 결정 12-12 "추천대로 바꿔") — 허브가 로드맵을 끝낸 뒤 하루에 계획 5개·PR 약 20개를 문구 다듬기에 썼다.
 * 2.245.0: 로드맵 밖의 일은 계획하지 않으므로, 이제 찾은 일 목록에 무엇을 적을지에 쓴다.
 */
export const MINOR_RULE = [
  "- **작은 검수 지적은 목록에도 적지 않는다(2.95.3)**: 동작이 틀리지 않은 지적 — 문구·표현·말투·맞춤법, 이름 바꾸기, 주석·문서 다듬기, 동작이 같은 정리(리팩터링), 취향 — 은 빼고 실제 문제만 적는다.",
  "  실제 문제: 버그(틀린 결과·예외·데이터 손상), 기능이 빠지거나 요구와 다름, 보안·권한 문제, 실패하는 테스트·검사, 문서가 실제 동작과 달라 사람이 잘못 쓰게 되는 것.",
].join("\n");

/**
 * 2.105.0: 같은 종류는 한 계획에서 다 훑는다. 12-18 배포 확인 연쇄: 자동 계획 4개(126분)가 매번 '통합 검수에서 찾은 버그 2건'만
 * 고쳐 같은 파일로 돌아왔고(구멍은 모두 '모르면 성공'·GitHub API 한도라는 한 종류), 그동안 실제 실패 알림 #667([deploy], 배포마다 실패)은 아무도 보지 않았다.
 * 재발 방지: plan-next.test(규칙 문구·실패 알림 목록).
 */
export const CLASS_SWEEP_RULE = `- **같은 종류는 한 번에(2.105.0)**: 단계 통합 검수에서 찾은 버그가 어떤 종류에 속하면(예: '모름'을 성공·문제 없음으로 처리, GitHub API 한도·페이지·잘림, 이름 바꾼·지운 경로, 순서 경합) 찾은 1~2곳만 고치는 계획을 쓰지 않는다. 그 종류를 관련 파일 전체에서 훑어(${C.CASE_TABLE_CASES.join("·")}) 한 계획에서 함께 고치고, 스텝 done_when에 훑은 경우와 경우마다 테스트를 적는다.`;
/** 2.245.0: 실패 알림은 계획이 아니라 목록으로(전에는 '실패 알림 먼저'로 원인을 바로 계획했다). 알림 자체는 그 Issue가 지금처럼 사용자에게 알린다. */
export const FAILURE_RULE = "- **실패 알림은 원인만 찾아 목록으로(2.245.0)**: 아래 '열린 실패 알림'(배포·건강검진·카나리 등)의 본문과 그 일을 하는 코드·워크플로를 읽고 원인을 찾아, AI가 고칠 수 있는 원인이면 `.orch/FOUND.json` 맨 앞에 적는다. 사람만 확인할 수 있는 원인(운영 응답·외부 콘솔)이면 .orch/HUMAN_TODO.md 에 무엇을 어디서 볼지 적는다. 알림을 고치는 계획은 쓰지 않는다.";

/** 열린 실패 알림 Issue(라벨 orch:deploy·orch:health·orch:canary 또는 제목 [deploy]·[health]·[canary]). PR·닫힌 것 제외, 최대 5개. */
export const FAILURE_LABELS = ["orch:deploy", "orch:health", "orch:canary"];
const FAILURE_TITLE_RE = /^\[(deploy|health|canary)\]/i;
/** scripts/canary.mjs의 기록 Issue(늘 열려 있음)에서 실패한 커밋 목록. */
const CANARY_LOG_RE = /<!-- orch-canary:v1 [^\n]*?"failed":(\[[^\]]*\])/;
/** 2.210.0: 400 → 1500자. 계획을 쓰는 AI는 GitHub를 읽을 수 없어 여기 적힌 것이 본문의 전부다. */
const FAILURE_BODY_MAX = 1500;
export function failureIssueInfo(issues) {
  return openFailures(issues)
    .filter((i) => !CANARY_LOG_RE.test(String(i.body ?? "")))   // 2.213.0: 늘 열려 있는 기록이지 고칠 실패가 아니다(#473: 지난 실패 커밋을 쓸 때마다 실패라고 알려 줬음). 승격 중단은 따로 [canary] Issue로 온다
    .slice(0, 5)
    .map((i) => ({ number: i.number, title: String(i.title ?? "").replace(/\s+/g, " ").slice(0, 120), body: String(i.body ?? "").replace(/\s+/g, " ").slice(0, FAILURE_BODY_MAX) }));
}
/** 2.210.0: 공개 저장소라 제목만으로는 아무나 알림처럼 쓸 수 있다 — 라벨이 없으면 저장소 사람·Actions 봇이 쓴 것만. */
const insider = (i) => ["OWNER", "MEMBER", "COLLABORATOR"].includes(i.author_association) || C.isActionsBot(i.user);
/** 고칠 실패를 말하는 열린 알림 Issue 원본. */
export function openFailures(issues) {
  const name = (l) => (typeof l === "string" ? l : l?.name);
  return (Array.isArray(issues) ? issues : [])
    .filter((i) => i && !i.pull_request && i.state !== "closed")
    .filter((i) => (i.labels ?? []).some((l) => FAILURE_LABELS.includes(name(l))) || (FAILURE_TITLE_RE.test(String(i.title ?? "")) && insider(i)))
    // 2.198.0: 사진 확인 대기만으로 빨강인 건강검진은 고칠 실패가 아니라 사람 확인 대기 — 실패 알림으로 넘기지 않는다(health SCREEN_ONLY_MARK).
    .filter((i) => !String(i.body ?? "").includes(SCREEN_ONLY_MARK));
}
/**
 * 2.210.0 [토큰]: 최근 끝난 계획과 합친 PM PR의 제목 — '이미 된 일'을 고르지 않게. 이미 받아 둔 Issue 목록에서 만들어 호출이 늘지 않는다.
 * 전에는 지시가 'GitHub에서 읽으라'고만 해서 계획을 쓸 때마다 gh를 부르다 거절됐다(12-23 계획 4번에 15번).
 * 라벨로만 고른다: 스텝 PR은 main이 아니라 통합 갈래에 합쳐져 아직 안 끝난 일일 수 있고, 제목은 저장소 밖 사람도 '[plan] …'로 쓸 수 있다(라벨은 못 붙임).
 */
export const DONE_MAX = 25;
export function recentDone(issues) {
  const when = (i) => (i?.pull_request ? (C.hasLabel(i, PM_LABEL) ? i.pull_request.merged_at : null) : C.doneByLabel(i) ? i.closed_at : null);
  return (Array.isArray(issues) ? issues : [])
    .filter((i) => when(i))
    .sort((a, b) => Date.parse(when(b)) - Date.parse(when(a)))
    .slice(0, DONE_MAX)
    .map((i) => ({ number: i.number, pr: !!i.pull_request, title: String(i.title ?? "").replace(/\s+/g, " ").slice(0, 120), at: String(when(i)).slice(0, 10) }));
}
export const doneSection = (done) => ["## 최근 끝난 계획과 합친 PR (이미 된 일 — 다시 계획하지 않는다)", ...done.map((d) => `- ${d.at} ${d.pr ? "PR" : "계획"} #${d.number} ${d.title}`)].join("\n");
export function failureSection(failures) {
  if (!failures?.length) return "";
  return [
    "## 열린 실패 알림",
    ...failures.map((f) => `- #${f.number} ${f.title}${f.body ? ` — ${f.body}` : ""}`),
    FAILURE_RULE,
  ].join("\n");
}

/**
 * 2.200.0 [토큰]: 인수인계가 길면 이번 계획에 정리를 한 줄 끼운다. 계획을 쓰고 감사할 때마다 읽는 문서인데 끝난 일이 '다음 할 일'에 계속 쌓였다
 * (12-23 퀀트 5만 7천 자 — 그 칸 40여 줄이 대부분 '끝'·'반영됨', 티칭 4만 5천 자). 허브는 2.196.0에서 16만 → 2만 3천 자로 옮겼다.
 */
export const HANDOFF_MAX = 30_000;
export const HANDOFF_ARCHIVE = "docs/pm/handoff-archive.md";
export function handoffRule(text, max = HANDOFF_MAX) {
  const n = typeof text === "string" ? text.length : 0;
  if (n <= max) return "";
  return [
    `- **긴 인수인계 정리(2.200.0)**: \`docs/PM_HANDOFF.md\`가 ${n.toLocaleString("en-US")}자다(기준 ${max.toLocaleString("en-US")}자). 이번에 계획을 쓰면 문서를 고치는 스텝 하나에 이 정리를 넣고 paths에 두 파일을 적는다: 이미 끝난 줄('끝'·'완료'·'반영됨'이고 남은 일이 없는 줄)만 \`${HANDOFF_ARCHIVE}\`로 **글자 그대로** 옮기고(node·python3 스크립트로 줄을 옮김, 다시 쓰거나 줄이지 않음), 원래 자리에는 그 파일을 가리키는 한 줄만 둔다.`,
    "  남은 일·사용자 결정·장애 원인·계획 작성 체크리스트는 그대로 둔다. done_when: 옮긴 줄이 보관 파일에 빠짐없이 있음, 옮긴 문서의 상대 링크가 열림, 인수인계를 읽는 테스트가 통과함. 이 정리만을 위한 계획은 쓰지 않는다.",
  ].join("\n");
}

/** Codex 분석(읽기 전용)도 GitHub를 읽을 길이 없어(네트워크·토큰 없음) 끝난 일·실패 알림을 엔진이 넣는다(2.210.0). */
export function codexPrompt({ repo, phases = [], next = [], found = [], failures = [], done = [], base = null }) {
  return [
    `너는 ${repo} 저장소의 분석가다. 코드는 바꾸지 않는다(읽기 전용). PM(Claude)이 다음 계획을 쓰기 전에 사실을 정리해 준다.`,
    `## 읽을 것\n${CONTEXT_FILES}, 그리고 관련 소스·테스트.`,
    "## 정리할 것 (마크다운, 3000자 안팎)",
    phases.length ? "1. 지금 진행 중인 단계(아래 '로드맵에 남은 단계'의 첫 단계)와, 그 단계에서 아직 안 끝난 일 목록(완료 근거가 된 PR·파일을 함께)."
      : "1. 저절로 할 로드맵 단계가 없다(모두 끝났거나, 사용자가 시켜야 하는 프로젝트). 자동 모드는 새 계획을 쓰지 않고, 찾은 일을 목록으로만 사용자에게 보여 준다.",
    "2. 다음에 할 만한 일 1~3개 후보: 각각 관련 파일·함수·줄 번호, 기존 테스트 파일과 바뀔 기대값, 재사용할 수 있는 기존 코드, 영향 범위, 위험(DB·인증·배포·외부 서비스). 후보마다 로드맵 남은 단계의 일인지(어느 단계, 근거가 된 문장), 아니면 그 밖(인수인계 '다음 할 일'·검수 지적·실패 알림)에서 본 일인지 적는다.",
    "   후보마다 **이미 된 일인지** 먼저 확인한다(2.72.0): 같은 기능의 파일·함수·워크플로가 이미 있는지, `docs/changes/`(변경 기록 파일)·`src/lib/patchnotes.ts`(있으면)·최근 머지된 PR에 같은 일이 있는지. 이미 됐으면 후보에서 빼고 '이미 됨: 인수인계 N번 — 근거(파일·패치노트 버전)'로 따로 적는다.",
    "3. 사람이 해야 하는 일(운영 배포, 비밀값·환경변수 설정, 외부 콘솔 작업, 사용자 확인)이 섞여 있으면 따로 표시.",
    "   열린 실패 알림 Issue(`[deploy]`·`[health]`·`[canary]`, 라벨 `orch:deploy` 등)가 있으면(아래에 엔진이 넣은 본문) 관련 코드를 읽고 실제 원인 후보를 적는다(2.105.0). 후보 버그가 한 종류(예: '모름'을 성공으로 처리, API 한도·페이지)에 속하면 같은 종류의 다른 자리도 관련 파일에서 찾아 함께 적는다.",
    "4. 그 단계의 AI 몫이 모두 끝났다고 보이면 단계 통합 검수를 한다: 단계 목표(roadmap.json 의 note, DIAGNOSIS 등 관련 문서의 해당 절)·매뉴얼·실제 코드·테스트가 서로 맞는지 보고, 빠진 것·어긋난 것을 목록으로 쓴다. 빠진 것이 없을 때만 '단계 완료로 보임'과 근거를 쓴다.",
    "   후보마다 실제 문제(버그·빠진 기능·보안·실패하는 검사)인지, 동작이 틀리지 않은 작은 지적(문구·표현·이름·주석·동작이 같은 정리)인지 표시한다(2.95.3). 작은 지적만 남았으면 '작은 지적만 남음'이라고 쓴다.",
    "추측은 '추측'이라고 쓰고, 파일·줄 번호는 실제로 열어 본 것만 쓴다.",
    ...(phases.length || next.length ? [phaseSection(phases.length ? phases : next)] : []),
    ...(next.length ? ["이 단계들에서 다음에 할 일 하나를 골라 목록에 올릴 것이다. 2번 후보에 그 단계의 일을 먼저 적는다(계획하지는 않음)."] : []),
    ...(found.length ? [foundSection(found)] : []),
    ...(failures.length ? [failureSection(failures)] : []),
    ...(done.length ? [doneSection(done)] : []),
    ...(base ? [baseNote(base)] : []),
  ].join("\n\n");
}

/** @param phases 로드맵에 남은 단계. 없으면 계획을 쓰지 않고 찾은 일만 적게 한다. @param next 다음 할 일 하나를 아이디어함에 올릴 남은 단계(hold, 2.246.0). @param found 이미 아이디어함에 올린 찾은 일 */
export function claudePrompt({ repo, facts, phases = [], next = [], found = [], parked = [], todos = [], prs = [], failures = [], done = [], handoff = "", codex = false, base = null }) {
  const room = Math.max(0, FOUND_MAX - openFound(found).length), list = !phases.length;
  return [
    list ? `너는 ${repo} 의 PM(Claude)이다. 저절로 할 로드맵 단계가 없어(모두 끝났거나, 사용자가 시켜야 하는 프로젝트) **새 계획을 쓰지 않는다**. 저장소를 살펴 고칠 만한 실제 문제를 찾아 목록으로만 적는다. 로드맵에 이미 적힌 일은 ${next.length ? "아래에서 시킨 하나만" : "적지 않는다"}. 저장소 코드는 바꾸지 않는다(.orch/ 결과 파일만 쓴다).`
      : `너는 ${repo} 의 PM(Claude)이다. 자동 모드라 사람 없이 다음 계획을 쓴다. 저장소 코드는 바꾸지 않는다(.orch/ 결과 파일만 쓴다).`,
    `## 읽을 것\n${CONTEXT_FILES}. 아래 Codex 사전 분석을 참고하되, 계획에 쓰는 파일·함수·줄 번호는 직접 열어 확인한다.`,
    "## Codex 사전 분석",
    facts?.trim() ? facts.trim().slice(0, 12000) : "(없음 — Codex 를 쓰지 못함. 직접 분석한다)",
    ...(list && !next.length ? [] : [phaseSection(list ? next : phases)]),
    ...(found.length ? [foundSection(found)] : []),
    ...(parked.length ? [parkedSection(parked)] : []),
    ...(todos.length ? [humanSection(todos)] : []),
    ...(prs.length ? [openPrSection(prs)] : []),
    ...(failures.length ? [failureSection(failures)] : []),
    ...(done.length ? [doneSection(done)] : []),
    ...(base ? [baseNote(base)] : []),
    "## 고르는 규칙",
    ...(list ? [] : ["- 위 '로드맵에 남은 단계'의 첫 단계를 이어 간다. PM_HANDOFF.md 의 결정(예: 미룬 일)을 따른다. **그 단계들의 일만 계획한다** — 엔진과 감사가 로드맵 일인지 다시 확인하고, 아니면 시작하지 않는다. 로드맵에 단계를 새로 넣거나 끝난 단계를 다시 열지 않는다."]),
    ...(list && next.length ? [nextStepRule] : []),
    foundRule(room),
    MINOR_RULE,
    FAILURE_RULE,
    "- **이미 된 일은 다시 계획하지 않는다(2.72.0)**: 고른 일이 코드·`docs/changes/`(변경 기록 파일)·`src/lib/patchnotes.ts`(있으면)·최근 머지된 PR에 이미 있으면(같은 기능의 파일·함수·워크플로) 고르지 않는다. 인수인계가 낡은 것이므로 .orch/HUMAN_TODO.md 에 '- 인수인계 다음 할 일 N번은 이미 됨(근거: 파일 또는 패치노트 버전) — 지워 주세요'를 적고 다른 일을 고른다.",
    ...(list ? [] : planRules(handoff)),
    ...(codex ? [] : [bashRule(PLAN_BASH)]),
    "## 결과 (해당하는 것만 쓴다)",
    ...(list ? [`1. ${next.length ? "로드맵의 다음 할 일: \`.orch/NEXT_STEP.json\`. " : ""}찾은 일: \`.orch/FOUND.json\` (위 형식).`, "2. 적을 만한 일이 없으면: `.orch/NEXT_NONE.md` — 이유 한두 줄."] : [
      "1. 계획을 쓸 때: `.orch/NEXT_PLAN.md` — 첫 줄은 Issue 제목(`[plan] ` 로 시작, 120자 이하 — 넘으면 엔진이 줄임), 빈 줄 뒤 본문(한두 문단 설명 + ```json 계획 블록 하나. 다른 JSON 예시는 ```text 로 쓴다).",
      "2. 계획을 쓰지 않을 때: `.orch/NEXT_NONE.md` — 이유 한두 줄. 로드맵 밖의 찾은 일이 있으면 계획을 쓰든 안 쓰든 `.orch/FOUND.json`.",
    ]),
    "3. 새 사람 할 일이 있으면: `.orch/HUMAN_TODO.md` — 한 줄에 하나, '- ' 로 시작, 무엇을 어디서(링크) 하는지 쉬운 말로. 보호 경로(`.github/`·`scripts/orch/`)를 고쳐야 하는 일은 줄 맨 앞에 `(PM PR 몫)`을 붙인다(엔진이 PM 묶음으로 따로 모음). 위 '이미 있는 사람 할 일'에 있는 일은 쓰지 않는다.",
    "4. 이미 있는 사람 할 일 중 끝났거나 겹친 것이 있으면: `.orch/HUMAN_DONE.md` — `- 번호: 근거`.",
  ].join("\n\n");
}

/** 계획을 쓸 때만 필요한 규칙(찾은 일만 적는 실행에는 주지 않는다). */
export function planRules(handoff, { asked = false } = {}) {
  const fmt = (l) => (asked ? l.replace('"phase":"9",', "") : l);   // 시킨 일은 로드맵 단계를 적지 않는다
  return [
    ...(handoffRule(handoff) ? [handoffRule(handoff)] : []),
    ...(asked ? [] : ["- Codex 통합 검수에 빠진 것·어긋난 것이 있으면 단계를 넘기기 전에 그것부터 계획한다."]),
    CLASS_SWEEP_RULE,
    ...(asked ? [] : ["- 그 단계의 AI 몫이 다 끝났으면: 다음 계획의 첫 스텝에 'docs/roadmap.json 의 그 단계 status 를 done, 다음 단계를 doing 으로' 를 넣고 다음 단계 일을 이어서 계획한다."]),
    "- 사람만 할 수 있는 일(운영 배포, 비밀값·환경변수, 외부 콘솔, 사용자 확인)은 계획에 넣지 않는다. 그 일이 끝났다고 가정하고 AI 가 할 수 있는 코드·테스트·문서를 계획한다. 사람 일은 .orch/HUMAN_TODO.md 에 적는다.",
    asked ? ASK_ONE_STEP : "- 한 계획은 스텝 2~4개. 서로 관련 없는 작은 일은 한 스텝으로 묶어 스텝 수를 줄인다. 데이터 계층과 화면은 나눈다.",
    "- **구현 AI가 쓸 수 없는 경로(2.75.0)**: `.claude/` 아래 파일(스킬·설정)은 구현 AI가 읽기만 하고 고칠 수 없다(실행 환경이 막음). `.github/`·`scripts/orch/`는 PM PR 몫이다. 그런 파일을 바꿔야 하면 스텝·done_when에 넣지 말고 계획 본문에 사람 할 일로 적는다.",
    `- 아래 '내기 전에 스스로 점검'이 모든 프로젝트 공통 체크리스트다(2.91.0).${asked ? "" : " docs/PM_HANDOFF.md 에 '계획 작성 체크리스트'가 있으면 그것도 지킨다."}`,
    asked ? "- .github/·scripts/orch/ 수정은 넣지 않는다." : "- 계획 JSON 최상위에 \"phase\": \"<위 남은 단계의 id>\" 를 꼭 넣는다(없거나 남은 단계가 아니면 엔진이 시작하지 않는다). .github/·scripts/orch/ 수정은 넣지 않는다.",
    fmt("- 계획 JSON 형식(엔진이 이 키만 읽는다): {\"phase\":\"9\",\"plain\":\"짧은 이름(20자 안)\",\"goal\":\"한 문장 목표\",\"context\":\"공통 맥락\",\"max_retries\":2,\"steps\":[{\"id\":1,\"title\":\"…\",\"task\":\"…\",\"done_when\":[\"기계로 확인할 기준\"],\"stop_if\":[\"…\"],\"paths\":[\"src/a/\"],\"needs\":[]}]}. id 는 1부터 차례로, done_when 은 1개 이상. 모든 스텝에 paths(그 스텝이 바꿀 파일·폴더, 테스트·문서 포함)와 needs(먼저 끝나야 하는 스텝 id 목록, 기다릴 것이 없으면 [])를 반드시 적는다. 엔진은 paths 가 안 겹치고 서로 기다리지 않는 스텝을 동시에 진행한다(ORCH_PARALLEL≥2). 같은 파일(공용 타입·설정·package.json·문서 목차)을 바꾸는 스텝, 앞 스텝 결과를 쓰는 스텝은 needs 로 잇는다(스텝이 셋 이상일 때 여러 스텝이 고칠 문서는 마지막 스텝에만 적는다, 2.225.0). 다른 이름(목표·plan 감싸기 등)을 쓰지 않는다."),
    C.PLAN_PLAIN_RULE,
    "- 구현 모델(2.89.0): 엔진은 스텝 paths 를 보고 DB·인증·결제·배포 코드를 바꾸면 Opus, 문서·테스트만이면 Sonnet, 그 밖엔 제목으로 고른다. 위험하지는 않지만 어려운 논리(동시 실행·캐시 무효화·알고리즘·통계 모델)는 그 스텝에 \"model\":\"opus\" 를 적는다. 쉬운 스텝엔 적지 않는다(토큰 절약).",
    ...(asked ? [] : ["- 남은 단계에 AI 가 할 일이 없거나, 남은 일이 사람만 할 수 있는 일·PM PR 몫뿐이면 계획을 쓰지 않는다."]),
    ...C.planSelfCheckBlock(),
  ];
}

/** Parse Claude's NEXT_PLAN.md → {title, body, plan} or an error. */
export function parseNextPlan(text) {
  const s = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!s) return { ok: false, error: "비어 있음" };
  const nl = s.indexOf("\n");
  const title = (nl < 0 ? s : s.slice(0, nl)).trim();
  if (!/^\[plan\] \S/.test(title)) return { ok: false, error: "제목이 '[plan] …' 형식이 아님" };
  let body = nl < 0 ? "" : s.slice(nl + 1).trim();
  // 2.82.2: 제목이 길기만 하면 버리지 않고 줄인다(전체 제목은 본문 첫 줄에). 전에는 3분 걸려 쓴 계획을 버리고 1시간 쉬었다(퀀트 12-11 23:09).
  const short = shortTitle(title);
  if (short !== title) body = `**전체 제목:** ${title.slice("[plan] ".length)}\n\n${body}`;
  let p = C.parsePlan(body);
  if (!p.ok) {
    // The body may quote other JSON (an API payload, a sample) before the plan. Use the block that is a valid plan and
    // turn the other ```json fences into ```text so the engine (which reads the first ```json block) finds the plan.
    const blocks = [...body.matchAll(C.planBlockRe("g"))];
    const hit = blocks.find((m) => C.parsePlan(m[0]).ok);
    if (hit) {
      body = body.replace(C.planBlockRe("g"), (blk, _inner, at) => (at === hit.index ? blk : blk.replace(/^```json[^\n]*/, "```text")));
      p = C.parsePlan(body);
    }
  }
  if (!p.ok) return { ok: false, error: p.error };
  return { ok: true, title: short, body, plan: p.plan };
}

/** 2.82.2: Issue 제목 길이 상한. 넘으면 마지막 띄어쓰기에서 자르고 '…'를 붙인다. */
export const TITLE_MAX = 120;
export function shortTitle(title) {
  const t = String(title ?? "");
  if (t.length <= TITLE_MAX) return t;
  const cut = t.slice(0, TITLE_MAX - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > 20 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/** 2.95.0: 봇이 넣고 빼는 줄(로그인·열쇠 알림)은 AI가 끝남 처리하지 않는다. keepalive.TODO_KEY·claude-auth.CLAUDE_AUTH_KEY와 같다(테스트가 맞춤). */
export const BOT_TODO_RE = /^(Codex 로그인 필요|Claude 로그인 열쇠 다시 넣기)/;
const itemText = (l) => l.replace(/^- \[[ xX]\] /, "").trim();
/** 2.95.0: 겹침 판정용 — 링크·기호·띄어쓰기를 지운 글자만 비교한다(말만 조금 바뀐 같은 줄을 거른다). */
export const todoKey = (t) => letters(String(t ?? "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(C.URL_RE, ""));

/** 2.95.0: 사람 할 일 Issue 에서 아직 체크 안 된 항목(접힌 옛 항목 제외) — 계획 AI 에게 번호를 붙여 보여 준다. */
export function openTodos(body) {
  return String(body ?? "").split("\n").filter((l) => /^- \[ \] \S/.test(l)).map(itemText);
}

/** 2.95.0: 계획 AI 에게 보여 줄 '이미 있는 사람 할 일' 절. 같은 일을 말만 바꿔 다시 쓰던 문제(목록 520줄, 12-12) 때문. */
export function humanSection(todos) {
  if (!todos?.length) return "";
  const shown = todos.slice(0, 40);
  return [
    "## 이미 있는 사람 할 일 (번호: 내용)",
    ...shown.map((t, i) => `${i + 1}: ${t.length > 220 ? `${t.slice(0, 219)}…` : t}`),
    ...(todos.length > shown.length ? [`(그 밖에 ${todos.length - shown.length}개 더 있음)`] : []),
    "- 위 목록에 이미 있는 일은 말을 바꿔서라도 `.orch/HUMAN_TODO.md` 에 다시 쓰지 않는다. 새로 생긴 일만 쓴다.",
    "- 위 항목이 이미 끝났거나(근거: 머지된 PR·main 의 파일·닫힌 Issue) 다른 번호와 같은 일이면 `.orch/HUMAN_DONE.md` 에 한 줄에 하나 `- 번호: 근거` 로 쓴다. 겹치면 `- 번호: N번과 같음`. 사람이 바깥 콘솔·비밀값에서 하는 일은 저장소에서 확인되지 않으면 적지 않는다.",
  ].join("\n");
}

/** 2.95.0: HUMAN_DONE.md(`- 번호: 근거`) → [{text, why}]. 모르는 번호·봇 줄은 버린다. */
export function parseHumanDone(md, todos) {
  const out = [];
  for (const l of String(md ?? "").split("\n")) {
    const m = /^\s*-\s*(\d+)\s*[:：]\s*(.+)$/.exec(l);
    if (!m) continue;
    const text = todos?.[Number(m[1]) - 1];
    if (!text || BOT_TODO_RE.test(text)) continue;
    out.push({ text, why: m[2].trim().slice(0, 160) });
  }
  return out;
}

/**
 * 2.236.0: 사람 할 일 Issue에서 새 `(PM PR 몫)` 줄은 접힌 PM 칸에 넣는다 — 사용자가 볼 일 사이에 섞여(허브 #365, 다섯 줄) 정작 볼 것이 묻혔다.
 * 사람이 고치는 글이라 **이미 있는 줄은 하나도 옮기지 않고** 새 줄만 끼운다: 사용자 줄은 첫 접힌 칸(<details>) 앞, PM 줄은 PM 칸 맨 위(칸이 없으면 새로 만듦).
 * 칸은 </details>로 끝이 분명해, 그 아래에 사람이 적은 글은 계속 밖에 보인다. 코드 블록 안의 줄은 칸으로 보지 않는다.
 */
export const PM_TODO_OPEN = "<details><summary>PM이 할 일 (사용자는 안 봐도 됩니다)</summary>";
export function insertTodos(lines, add) {
  let code = null;
  const plain = lines.map((l) => { const f = /^\s*(```|~~~)/.exec(l)?.[1]; if (f && (!code || code === f)) { code = code ? null : f; return false; } return !code; });
  if (code) plain.fill(true);   // 닫지 않은 코드 표시는 코드로 보지 않음(새 줄이 코드 안에 묻히지 않게)
  const find = (ok) => lines.findIndex((l, i) => plain[i] && ok(l)), item = (l) => /^- \[[ xX]\] /.test(l ?? "");
  const mine = add.filter((l) => !PM_TODO_RE.test(l)), pm = add.filter((l) => PM_TODO_RE.test(l));
  let out = [...lines];
  const open = find((l) => l.trimEnd() === PM_TODO_OPEN), fold = find((l) => l.startsWith("<details>"));
  if (pm.length && open >= 0) {
    let k = open + 1; while (k < out.length && !out[k].trim()) k++;
    out = [...out.slice(0, open + 1), "", ...pm, ...(item(out[k]) ? [] : [""]), ...out.slice(k)];
  }
  const box = pm.length && open < 0 ? ["", PM_TODO_OPEN, "", ...pm, "", "</details>"] : [];
  if (!mine.length && !box.length) return out;
  const before = fold < 0 ? out : out.slice(0, fold), rest = fold < 0 ? [] : ["", ...out.slice(fold)];
  while (before.length && !before.at(-1).trim()) before.pop();
  if (mine.length && before.length && !/^(- |\s)/.test(before.at(-1))) mine.unshift("");
  return [...before, ...mine, ...box, ...rest];
}
const PM_TODO_RE = /^- \[ \] \(PM PR 몫\)/;

/** Merge new human to-do lines into the orch:human Issue body (dedupe, keep done ones), and set the state marker.
 *  2.95.0: 링크·기호만 다른 같은 줄도 겹침으로 보고, 새 줄은 접힌 옛 항목(<details>) 앞에 넣고, done 항목은 체크한다. */
export function humanBody(prevBody, { todos = [], state, done = [] }) {
  let lines = stripMarkers(String(prevBody ?? "").replace(/\r\n/g, "\n"), "next").split("\n");   // 웹에서 고친 본문은 줄 끝이 \r\n일 수 있음(2.236.0)
  const doneBy = new Map(done.map((d) => [d.text, d.why]));
  if (doneBy.size) lines = lines.map((l) => (/^- \[ \] /.test(l) && doneBy.has(itemText(l)) ? `- [x] ${itemText(l)} — 자동 확인: ${doneBy.get(itemText(l))}` : l));
  const have = new Set(lines.map((l) => todoKey(itemText(l))).filter(Boolean));
  const head = lines.some((l) => l.startsWith("## 사람 할 일")) ? [] : ["## 사람 할 일", "", "자동 모드가 건너뛴, 사람만 할 수 있는 일입니다. 끝나면 체크하세요. 대화를 시작하면 PM 이 이 목록부터 같이 봅니다.", ""];
  const add = [];
  for (const t of todos.map((x) => x.replace(/^-\s*(\[[ x]\]\s*)?/, "").trim()).filter(Boolean)) {
    const k = todoKey(t);
    if (!k || have.has(k)) continue;
    have.add(k);
    add.push(`- [ ] ${t}`);
  }
  const body = lines.filter((l, i, a) => !(l === "" && a[i - 1] === ""));
  const out = insertTodos([...head, ...body], add).join("\n").trim();
  return `${out}\n\n${writeMarker("next", state)}`;
}

// ---------------------------------------------------------------- CLI

const env = process.env;

const setOutput = outputWriter("plan-next");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

async function context() {
  const gh = client(env.BOT_PAT, env.GITHUB_REPOSITORY);
  const issues = await gh.get("/issues?state=all&sort=created&direction=desc&per_page=100");
  // 2.200.0: 오래전에 만든 계획·PR이 방금 닫힌 것도 보게, 최근에 바뀐 닫힌 것도 읽어 더한다(못 읽으면 쉬지 않음)
  let ok = true;
  try { const have = new Set(issues.map((i) => i?.number)); issues.push(...(await gh.get("/issues?state=closed&sort=updated&direction=desc&per_page=100")).filter((i) => !have.has(i?.number))); } catch (e) { ok = false; console.log(`[plan-next] 최근 닫힌 목록 읽기 실패 (${e?.status ?? "오류"})`); }
  const failures = await readFailures(gh, issues);
  const human = (await gh.all(`/issues?labels=${encodeURIComponent(HUMAN_LABEL)}&state=open`)).find((i) => !i.pull_request) ?? null;
  const main = await gh.get("/git/ref/heads/main");
  const mainSha = main.object.sha;
  let source = null;   // 못 읽으면 null → 예전처럼 main이 바뀌면 다시 본다
  try { const docs = await gh.get(`/git/trees/${mainSha}:docs`); source = docs?.truncated || !ok ? null : sourceKey(docs?.tree, issues); } catch (e) { console.log(`[plan-next] docs 목록 읽기 실패 (${e?.status ?? "오류"})`); }
  // 2.246.0: 로드맵 일은 사용자가 진행하기로 한 프로젝트만. 아니면(held) 로드맵이 끝난 저장소처럼 찾은 일만 적는다. 모르면 null → 쓰지 않음
  const auto = await readAuto(gh), held = auto === "hold", left = auto && (await readPhases(gh)), phases = held ? left && [] : left;
  let found = null;   // 못 읽으면 null
  try { found = await readFound(gh); } catch (e) { console.log(`[plan-next] 찾은 일 목록 읽기 실패 (${e?.status ?? "오류"})`); }
  return { gh, issues, human, mainSha, source, failures, phases, held, found, next: held && left?.length && found && !openNext(found).length ? left : [] };
}
/** 아이디어함에서 gate가 보는 것(prepare·publish가 같은 값을 쓰게 한 곳). */
const foundFacts = (found, next) => ({ found: found && openFound(found).length, wantNext: next.length > 0, nextClosedAt: (found ?? []).filter(isNextStep).map((i) => i.closed_at).filter(Boolean).sort().at(-1) ?? null });
/** 2.105.0: 열린 실패 알림 — 최근 100개 목록 밖의 오래된 알림도 놓치지 않게 라벨로도 읽는다(읽기 실패는 최근 목록만으로, 로그에 남김). */
async function readFailures(gh, issues) {
  const labeled = [], seen = new Set();
  for (const l of FAILURE_LABELS) {
    try { labeled.push(...(await gh.all(`/issues?state=open&labels=${encodeURIComponent(l)}`))); } catch (e) { console.log(`[plan-next] 실패 알림(${l}) 읽기 실패 — 최근 목록만 씀 (${e?.status ?? "오류"})`); }
  }
  return [...labeled, ...issues].filter((i) => !seen.has(i?.number) && seen.add(i?.number));
}

/**
 * 2.250.0: 시킨 일(orch:ask 부탁)이 기다리면 이번 실행은 그 계획만 쓴다. 자동 모드의 규칙(로드맵·상한·쉬기·열린 계획)은 보지 않고 일시정지·모델 스위치만 따른다.
 * @returns {Promise<boolean>} true = 이 실행은 부탁 몫(쓰거나, 지금은 못 씀)
 */
async function prepareAsk() {
  const gh = client(env.BOT_PAT, env.GITHUB_REPOSITORY);
  const next = await nextAsk(gh, { on: askOn(env) }), ask = next?.issue;
  if (!ask) return false;
  const skip = (why) => { console.log(`[plan-next] 부탁 #${ask.number} skip: ${why}`); setOutput("skip", "true"); setOutput("reason", why); return true; };
  if (planOf(await recentPlans(gh), ask)) { await fileAsk(gh, ask, { plans: await recentPlans(gh) }); return skip("이미 올린 계획이 있음"); }   // AI를 부르기 전에
  const sw = C.readSwitches(env), codex = await codexOpen(gh, sw, env), w = writerGate("plan-write", sw, Date.now(), codex);
  if (w.skip) {
    if (!C.gateReason(sw)) await holdAsk(gh, next, w.reason);   // 일시정지·주간 잠금은 순찰도 쉬므로 적지 않는다
    return skip(w.reason);
  }
  if (!(await beginAsk(gh, next))) return skip("돌려보냄");
  fs.writeFileSync(askFile(), JSON.stringify({ number: ask.number, title: ask.title, body: ask.body }));
  for (const [k, v] of Object.entries({ base_ref: "", ask: ask.number, find: findOn(env), codex, claude: w.claude !== false, list: false, skip: false })) setOutput(k, String(v));
  console.log(`[plan-next] 부탁 #${ask.number}의 계획을 씀`);
  return true;
}
const recentPlans = (gh) => gh.get("/issues?state=all&sort=created&direction=desc&per_page=100");
const askFile = () => path.join(env.RUNNER_TEMP ?? ".", "plan-next-ask.json");
/** prepare가 고른 부탁({number, title, body}). 부탁을 쓰는 실행이 아니면 null. */
const readAsk = () => (fs.existsSync(askFile()) ? JSON.parse(fs.readFileSync(askFile(), "utf8")) : null);

async function prepare() {
  if (await prepareAsk()) return;
  const { gh, issues, human, mainSha, source, failures, next, held, ...ctx } = await context();
  let phases = ctx.phases;
  const found = held ? ctx.found : ctx.found && ctx.found.filter((i) => !openNext([i]).length);   // on으로 바꿨으면 올려 둔 다음 할 일은 이제 계획할 수 있다
  const sw = C.readSwitches(env), codex = await codexOpen(gh, sw, env);
  const g = gate({ auto: sw.auto, issues, human, mainSha, dailyCap: dailyCapOf(env.ORCH_DAILY_PLANS), switches: sw, source, codex: codex && sw.codexDev, phases, ...foundFacts(found, next) });
  if (g.skip) { console.log(`[plan-next] skip: ${g.reason}`); setOutput("skip", "true"); setOutput("reason", g.reason); return; }
  let base = null;
  if (g.base) {   // 2.221.0: 앞 계획이 끝나는 중 — 그 결과가 든 갈래를 보고 미리 쓴다. 갈래를 모르면 예전처럼 끝난 뒤에
    base = await lookAt(gh, issues.find((i) => i.number === g.base.number));
    if (!base) { const reason = `진행 중인 run 이 있음 (#${g.base.number})`; console.log(`[plan-next] skip: ${reason}`); setOutput("skip", "true"); setOutput("reason", reason); return; }
    phases = await readPhases(gh, base.ref);   // 앞 계획이 단계를 넘기는 중일 수 있어 그 갈래의 로드맵을 본다
    if (!phases?.length) { const reason = `앞 계획 #${base.number}이 끝나면 저절로 할 로드맵 단계가 없음(또는 읽지 못함) — 미리 쓰지 않음`; console.log(`[plan-next] skip: ${reason}`); setOutput("skip", "true"); setOutput("reason", reason); return; }
    console.log(`[plan-next] 앞 계획 #${base.number}이 끝나는 중 — ${base.ref}를 보고 미리 씀${base.missing.length ? `(아직 없는 스텝 ${base.missing.map((s) => s.id).join(", ")})` : ""}`);
  }
  setOutput("base_ref", base?.ref ?? "");
  fs.writeFileSync(baseFile(), JSON.stringify(base));
  setOutput("codex", String(codex));   // 2.213.0: Codex 단계는 이 값만 본다
  setOutput("claude", g.claude === false ? "false" : "true");   // 2.98.0: Claude 모델이 모두 꺼지면 Codex만 씀
  const repo = env.GITHUB_REPOSITORY;
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-seen.json"), JSON.stringify({ at: new Date().toISOString(), mainSha, source, todos: todoMarks(human?.body) }));   // AI가 본 때의 상태 — 쓰는 동안 main·인수인계·할 일이 바뀌면 다음 차례에 다시 본다
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-codex.md"), codexPrompt({ repo, phases, next, found: found ?? [], failures: failureIssueInfo(failures), done: recentDone(issues), base }));
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-roadmap.json"), JSON.stringify({ phases, next, found: (found ?? []).map((i) => ({ number: i.number, title: i.title, state: i.state, step: isNextStep(i) || null })) }));   // 2.245.0
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-parked.json"), JSON.stringify(g.parked ?? []));
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-human.json"), JSON.stringify(openTodos(human?.body)));   // 2.95.0
  // 2.95.2: 열린 PR(파일 목록 포함). 읽기 실패는 계획을 막지 않고 빈 목록으로.
  let prs = [];
  try {
    const open = openPrInfo((await gh.all("/pulls?state=open")).map((p) => ({ ...p, files: [] })));
    for (const p of open) p.files = C.changedPaths(await gh.all(`/pulls/${p.number}/files`)).slice(0, 30);
    prs = open;
  } catch (e) { console.log(`[plan-next] 열린 PR 읽기 실패 — 목록 없이 진행 (${e?.status ?? "오류"})`); }
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-prs.json"), JSON.stringify(prs));
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-failures.json"), JSON.stringify(failureIssueInfo(failures)));
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-done.json"), JSON.stringify(recentDone(issues)));   // 2.210.0
  if (g.parked?.length) console.log(`[plan-next] 사람 판단 대기 run 을 피해 계획: ${g.parked.map((r) => `#${r.number}`).join(", ")}`);
  setOutput("list", String(!!g.list));   // 2.245.0: 이 실행의 결과는 찾은 일(FOUND.json)뿐
  setOutput("skip", "false");
}

const baseFile = () => path.join(env.RUNNER_TEMP ?? ".", "plan-next-base.json");
/** prepare가 본 앞 계획({number, ref, missing}). 없으면 null. */
const readBase = () => { try { return JSON.parse(fs.readFileSync(baseFile(), "utf8")); } catch { return null; } };

async function claude() {
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  const ask = readAsk();
  if (ask) {
    const input = { repo: env.GITHUB_REPOSITORY, ask, rules: planRules("", { asked: true }), find: findFor(ask, { on: findOn(env) }) };
    fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-pm.md"), askPrompt({ ...input, codex: true }));
    return setOutput("prompt", askPrompt(input));
  }
  const facts = read(path.join(env.RUNNER_TEMP ?? ".", "codex-facts.md"));
  let parked = [];
  try { parked = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", "plan-next-parked.json")) || "[]"); } catch { /* none */ }
  let todos = [];
  try { todos = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", "plan-next-human.json")) || "[]"); } catch { /* none */ }
  let prs = [];
  try { prs = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", "plan-next-prs.json")) || "[]"); } catch { /* none */ }
  let failures = [];
  try { failures = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", "plan-next-failures.json")) || "[]"); } catch { /* none */ }
  let done = [];
  try { done = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", "plan-next-done.json")) || "[]"); } catch { /* none */ }
  const { phases, next, found } = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", "plan-next-roadmap.json")));   // 없으면 실패로 끝낸다 — 로드맵을 모른 채 쓰지 않게
  const input = { repo: env.GITHUB_REPOSITORY, facts, phases, next, found, parked, todos, prs, failures, done, handoff: read("docs/PM_HANDOFF.md"), base: readBase() };
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-next-pm.md"), claudePrompt({ ...input, codex: true }));   // Codex fallback: 셸 명령 규칙만 뺀 같은 지시
  setOutput("prompt", claudePrompt(input));
}

/**
 * 2.99.0: 계획 쓰기 실패 뒤 쉬는 시간. 첫 실패는 10분 뒤 한 번 더(일시적 오류가 대부분), 연속 실패부터 1시간.
 * 전에는 첫 실패에도 1시간 쉬어 Quant가 83분을 잃었다(병목 조사 12-13, 원인 12).
 */
export const failCoolMin = (count) => ((count ?? 1) >= 2 ? 60 : 10);

/** 계획 쓰기가 Claude 한도로 끝났으면 다시 볼 시각. 며칠짜리(주간) 한도여도 하루 안에 한 번은 다시 본다(그사이 한도가 바뀔 수 있음). */
export function claudeLimit(transcript, nowMs = Date.now()) {
  const t = Date.parse(limitUntil(transcript, nowMs) ?? "");
  return t > nowMs ? new Date(Math.min(t, nowMs + 24 * 3600_000)).toISOString() : null;
}

/** 하루 자동 계획 상한(변수 ORCH_DAILY_PLANS). 0이나 음수면 0 = 자동 모드가 스스로 계획을 쓰지 않음(전에는 0이 기본값 8로 읽혔다). 빈 값·숫자 아님은 기본값. */
export const dailyCapOf = (v) => (/^\s*-?\d+\s*$/.test(String(v ?? "")) ? Math.max(0, Number(v)) : DEFAULT_DAILY_CAP);

/** 로드맵을 진행하기로 해(on) 자동 모드가 이어 하므로, 고르시라고 올려 둔 다음 할 일을 치운다. 라벨도 떼어 '하지 않기로 한 일'로 남지 않게. 실패해도 계획은 그대로. */
async function dropNext(gh, n, plan) {
  try {
    await gh.post(`/issues/${n}/comments`, { body: `로드맵을 진행하기로 하셔서 자동 모드가 남은 단계를 차례로 이어 합니다(다음 계획 #${plan}). 그래서 이 항목은 닫습니다.` });
    await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "not_planned", labels: [] });
  } catch (e) { console.log(`::warning::[plan-next] #${n}: 다음 할 일 항목을 닫지 못함 (${e?.status ?? "오류"})`); }
}

/** 찾은 일을 아이디어함에(열린 것이 FOUND_MAX개를 넘지 않게). 못 읽었거나 올리지 못한 수를 함께 돌려준다 → { filed: 번호[], failed }. */
async function listFinds(gh, finds, found) {
  const out = { filed: [], failed: 0 };
  if (!finds.length) return out;
  if (!found) { console.log("::warning::[plan-next] 찾은 일 목록을 읽지 못해 이번에 찾은 일을 올리지 않음"); return { ...out, failed: finds.length }; }
  for (const f of finds) {
    if (!f.step && openFound(found).length >= FOUND_MAX) { console.log(`[plan-next] 아이디어함의 찾은 일이 ${FOUND_MAX}개라 더 올리지 않음`); break; }
    try { out.filed.push(await fileFound(gh, f, found)); } catch (e) { out.failed++; console.log(`::warning::[plan-next] 찾은 일을 올리지 못함 (${e?.status ?? "오류"})`); }
  }
  return out;
}

/**
 * 2.245.0: 이 실행이 어떻게 끝났나 — 판단은 여기 한 곳(#998 검수에서 두 번 나뉜 조건 때문에 빈틈이 났다).
 *   plan  = 로드맵 일인 계획이 나옴 → 올림
 *   quiet = 할 일 없음으로 끝남 → 쉼
 *   fail  = 결과가 없거나 사라짐 → 10분·60분 뒤(한도면 풀릴 때) 다시 부름. 조용히 쉬지 않는다
 * @param list 저절로 할 단계가 없어 찾은 일만 적는 실행. @param planOk 로드맵 일인 계획이 있음. @param wrote NEXT_PLAN.md에 글이 있음. @param error 그 글을 계획으로 못 읽은 이유
 * @param outside 쓴 계획이 로드맵 밖이라는 이유. @param none NEXT_NONE.md 글. @param found readFinds 상태. @param filed 올린 수. @param failed 올리지 못한 수
 */
export function runResult({ list, planOk = false, wrote = false, error = "비어 있음", outside = "", none = "", found = "absent", filed = 0, failed = 0 }) {
  if (planOk) return { kind: "plan" };
  if (failed && !filed) return { kind: "fail", reason: "찾은 일을 아이디어함에 올리지 못함" };
  if (found === "broken") return { kind: "fail", reason: "찾은 일 파일(.orch/FOUND.json)을 읽지 못함" };
  if (!list) return none ? { kind: "quiet", reason: none } : { kind: "fail", reason: outside || error };   // 남은 단계가 있는데 쓸 계획이 없음
  if (outside) return { kind: "quiet", reason: outside };
  if (found === "items") return { kind: "quiet", reason: `저절로 할 로드맵 단계 없음 — ${filed ? `찾은 일 ${filed}개` : "아이디어함이 차서 더 올리지 않음"}` };
  if (none) return { kind: "quiet", reason: none };
  return found === "empty" && !wrote ? { kind: "quiet", reason: "저절로 할 로드맵 단계 없음 — 찾은 일 없음" } : { kind: "fail", reason: error };
}

/** HUMAN_TODO.md에서 할 일 줄만. */
const humanLines = (text) => text.split("\n").filter((l) => /^\s*-\s+\S/.test(l));

async function publishAsk(ask) {
  const gh = client(env.BOT_PAT, env.GITHUB_REPOSITORY);
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  const text = read(".orch/NEXT_PLAN.md"), next = parseNextPlan(text);
  if (!next.ok && text.trim()) console.log(`[plan-next] NEXT_PLAN.md 앞부분 (형식 확인용):\n${text.slice(0, 1500)}`);
  const limit = next.ok ? null : claudeLimit(read(path.join(env.RUNNER_TEMP ?? ".", "claude-execution-output.json")));
  await fileAsk(gh, ask, { next, none: read(".orch/NEXT_NONE.md"), limit, todos: humanLines(read(".orch/HUMAN_TODO.md")), plans: await recentPlans(gh) });
  // 기다리는 부탁이 더 있으면(쓰는 사이 글이 바뀐 이 부탁도) 바로 이어서(순찰을 기다리지 않게). 못 불러도 순찰 G14가 다시 부른다
  const more = (await nextAsk(gh, { on: askOn(env) }))?.issue;
  if (more) await client(env.READ_TOKEN, env.GITHUB_REPOSITORY).post("/actions/workflows/plan-next.yml/dispatches", { ref: "main" }).catch((e) => console.log(`[plan-next] 다음 부탁 #${more.number} 부르기 실패 (${e?.status ?? "오류"})`));
}

async function publish() {
  const ask = readAsk();
  if (ask) return publishAsk(ask);
  const { gh, issues, human, mainSha, phases, held, found, next: left } = await context();
  const sw = C.readSwitches(env), codex = sw.codexDev && (await codexOpen(gh, sw, env));
  const g = gate({ auto: sw.auto, issues, human, mainSha, dailyCap: dailyCapOf(env.ORCH_DAILY_PLANS), codex: true, phases, ...foundFacts(found, left) });   // 한도 쉬기는 prepare가 이미 정함
  if (g.skip) return console.log(`[plan-next] skip at publish: ${g.reason}`);
  // 2.221.0: 쓰는 사이 다른 계획이 끝에 왔으면(그 결과를 못 봄) 올리지 않는다. 보고 쓴 앞 계획이 취소됐거나 멈췄으면 없는 코드를 보고 쓴 것이라 버린다
  const base = readBase();
  if (g.base && g.base.number !== base?.number) return console.log(`[plan-next] skip at publish: 진행 중인 run 이 있음 (#${g.base.number})`);
  const front = base && (await gh.get(`/issues/${base.number}`, { allow404: true })), lost = base && baseLost(front);
  if (lost) return console.log(`[plan-next] skip at publish: 앞 계획 #${base.number} ${lost} — 다음 순찰이 새로 부름`);
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  const todos = humanLines(read(".orch/HUMAN_TODO.md"));
  let shown = [];
  try { shown = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", "plan-next-human.json")) || "[]"); } catch { /* none */ }
  const done = parseHumanDone(read(".orch/HUMAN_DONE.md"), shown);   // 2.95.0: 끝났거나 겹친 옛 항목 체크
  const next = parseNextPlan(read(".orch/NEXT_PLAN.md"));
  const none = read(".orch/NEXT_NONE.md").trim();
  const now = new Date().toISOString();
  const { items, state: readState } = readFinds(read(".orch/FOUND.json"));
  // 2.246.0: 로드맵의 다음 할 일은 올릴 차례(left)일 때만. 쓰는 사이 on으로 바뀌었거나 이미 열려 있으면 버린다(로드맵에 그대로 있음). 찾은 일과 파일을 나눠, 어느 쪽 형식이 틀려도 다른 쪽은 올라간다
  const step = left.length ? readNextStep(read(".orch/NEXT_STEP.json"), left) : { item: null, why: null };
  const finds = [...(step.item ? [step.item] : []), ...items], foundState = step.item && readState !== "broken" ? "items" : readState;
  if (step.why) console.log(`::warning::[plan-next] ${step.why}`);
  // 앞 계획의 갈래는 지금 다시 찾는다 — 쓰는 사이 스텝 갈래가 합쳐져 지워졌으면 통합 갈래, 앞 계획이 끝났으면 main.
  // 2.245.0: 로드맵 일인지는 AI의 말이 아니라 엔진이 읽은 로드맵으로 정한다(work-source.mayStart). 아니면 계획 Issue를 만들지 않고 찾은 일로 돌린다.
  const body = next.ok ? `${PLAN_MARK}\n${base ? withAfter(next.body, base.number) : next.body}` : "";
  const judged = next.ok && !held ? mayStart({ body }, base ? await readPhases(gh, (await lookAt(gh, front))?.ref ?? "main") : phases) : null;
  if (judged?.unknown) return console.log(`[plan-next] skip at publish: ${judged.why} — 다음 순찰이 새로 부름`);
  if (judged && !judged.ok) finds.unshift(planIdea({ title: next.title, plan: next.plan, why: judged.why }));
  const { filed: listed, failed } = await listFinds(gh, finds, found);
  // held인데 쓴 계획(시키지 않은 것을 썼거나, 쓰는 사이 꺼짐)은 버린다 — 로드맵에 이미 적힌 일이라 목록에 또 올리지 않는다
  const outside = held && next.ok ? "로드맵 일은 시키셔야 시작하는 프로젝트라 쓴 계획을 올리지 않음" : judged && !judged.ok ? `쓴 계획이 로드맵 일이 아님(${judged.why})${listed.length ? "" : " — 아이디어함에 올리지 못함"}` : "";
  const end = runResult({ list: !!g.list, planOk: !!judged?.ok, wrote: !!read(".orch/NEXT_PLAN.md").trim(), error: next.error, outside, none, found: foundState, filed: listed.length, failed });
  if (step.why) end.reason = `${end.reason ?? ""} · ${step.why}`;

  let state, title, note;
  if (end.kind === "fail") {
    // Claude wrote nothing usable (usage limit, error, bad format): no plan, retry after a cool-down.
    console.log(`[plan-next] NEXT_PLAN.md 앞부분 (형식 확인용):\n${read(".orch/NEXT_PLAN.md").slice(0, 1500)}`);
    const prev = readNextState(human?.body);
    const until = next.ok ? null : claudeLimit(read(path.join(env.RUNNER_TEMP ?? ".", "claude-execution-output.json")), Date.parse(now));
    const failCount = prev?.failAt && Date.parse(now) - Date.parse(prev.failAt) < 3 * 3600_000 ? (prev.failCount ?? 1) + 1 : 1;   // 3시간 안 연속 실패만 셈
    // Codex가 대신 쓸 수 있는데도 못 썼으면 한도 시각과 실패를 함께 적어, 예전처럼 10분·60분 뒤 Codex로 다시 한다
    state = { none: false, at: now, mainSha, ...(until ? { limitUntil: until } : {}), ...(until && !codex ? {} : { failAt: now, failCount }), reason: until ? "Claude 사용량 한도" : end.reason.slice(0, 300) };
    note = until && !codex ? `⏳ 자동 모드: Claude 사용량 한도라 다음 계획을 쓰지 못함 — ${until}에 다시 확인` : `🤖 자동 모드: 다음 계획 작성 실패(${failCount}번째) — ${state.reason} (${failCoolMin(failCount)}분 뒤 다시 시도)`;
  } else if (end.kind === "plan") {
    const text = `${body}\n\n---\n_🤖 자동 모드: PM(Claude)이 다음 계획을 썼습니다${read(path.join(env.RUNNER_TEMP ?? ".", "codex-facts.md")).trim() ? "(Codex 사전 분석 참고)" : ""}. 감사를 통과하면 자동으로 시작합니다._`;
    const issue = await gh.post("/issues", { title: next.title, body: text });   // owner PAT → plan-review runs (owner-authored)
    for (const i of openNext(found)) await dropNext(gh, i.number, issue.number);
    state = { none: false, at: now, mainSha, plan: issue.number };
    note = `🤖 다음 계획 #${issue.number}: ${next.title}`;
    title = next.title;
  } else {
    let seen = null;
    try { seen = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", "plan-next-seen.json"))); } catch { /* 없으면 지금 것 */ }
    state = { none: true, at: now, mainSha: seen?.mainSha ?? mainSha, reason: end.reason.slice(0, 300), ...reasonClues(end.reason), ...(g.list ? { listAt: now } : {}), ...(seen?.source ? { source: seen.source } : {}), ...(seen?.at ? { seenAt: seen.at } : {}) };
    // 이번에 AI가 스스로 체크·추가한 할 일은 사람이 한 것이 아니다: 체크한 것은 빼고 추가한 것은 넣는다(그 사이 사람이 체크한 것은 남아 있어 다시 봄)
    const before = todoMarks(human?.body), after = todoMarks(humanBody(human?.body ?? "", { todos, state, done }));
    state.todos = [...new Set([...(Array.isArray(seen?.todos) ? seen.todos : before).filter((t) => after.includes(t) || !before.includes(t)), ...after.filter((t) => !before.includes(t))])];
    note = `🤖 자동 모드: 다음 계획 없음 — ${state.reason}`;
  }
  if (listed.length) note += ` · 아이디어함 ${listed.map((n) => `#${n}`).join(", ")}`;
  // Human to-do + state marker live in one open orch:human Issue.
  if (human) {
    await gh.patch(`/issues/${human.number}`, { body: humanBody(human.body, { todos, state, done }) });
  } else {
    try { await gh.post("/labels", { name: HUMAN_LABEL, color: "fbca04", description: "자동 모드가 건너뛴 사람 할 일" }); } catch (e) { if (e.status !== 422) throw e; }
    await gh.post("/issues", { title: "사람 할 일 (자동 모드)", body: humanBody("", { todos, state }), labels: [HUMAN_LABEL] });
  }
  // Schedules are unreliable (GitHub drops them for hours): wake the watchdog ourselves when the cool-down ends.
  // 쓰기에 실패하면 10분(연속이면 1시간) 쉰다(failCoolMin). 그 뒤 다시 부르는 것은 순찰 G2(reconcile.mjs) — 잠자는 wait.yml은 2.21.0에 뺐다.
  console.log(`[plan-next] ${note}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { prepare, claude, publish }[process.argv[2]];
  if (!cmd) { console.error("usage: plan-next.mjs prepare|claude|publish"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
