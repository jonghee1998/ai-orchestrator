// 주간 회고 (아이디어 #419): 매주 일요일 01:00 KST, 등록 프로젝트 전체의 지난 7일 엔진 기록을 역할별(PM·구현·검수·운영)로
// 집계하고, Codex 의견 → Claude(PM) 종합으로 병목 Top5와 개선안을 [retro] Issue 하나에 남긴다(허브 전용, 코드 변경 없음).
// 자가개선은 '제안'까지만: 근거가 충분한 개선안 최대 5개(Top 5, 없으면 그 주는 생략)를 [idea] Issue로 올려 기존 아이디어함 검토 → 계획 절차를 탄다.
// 한도·일시정지·모델 OFF로 못 돌면 Issue에 '대기'로 남기고, 3시간마다 도는 점검이 이어 받는다(2.204.0: 해제 시각까지 잠들어 기다리는 실행 없음 — 줄을 며칠씩 막아 다른 점검이 모두 취소됐음).
//   node scripts/retro.mjs prepare      → outputs: skip, issue, codex, claude (+ $RUNNER_TEMP/retro-*.json·md)
//   node scripts/retro.mjs claude-prompt→ outputs: prompt
//   node scripts/retro.mjs publish      → Issue 본문 갱신, 필요하면 [idea] 등록
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "./orch/core.mjs";
import { client } from "./orch/github.mjs";
import { decideGate } from "./orch/gate.mjs";
import { applyWeeklyLock } from "./orch/weekly-lock.mjs";
import { readUsage } from "./orch/usage.mjs";
import { loadToolUsage, unusedSection } from "./orch/tool-usage.mjs";
import { patrolRepos } from "./keeper.mjs";
import { loadPmLedger, ledgerSection } from "./pm-ledger.mjs";
import { outputWriter } from "./orch/gh-output.mjs";
import { verifyFailKind, VERIFY_FAIL } from "./orch/log-kinds.mjs";   // 2.157.0 진행 기록 문구 한 장부(속도 기록과 같은 판별)
import { previousReviews } from "./orch/plan-review.mjs";   // 2.157.0 감사 판정과 같은 작성자 확인(Actions 봇만)
import { latestReview as latestIdeaReview } from "./orch/idea-review.mjs";
import { failGroups, fixedFailIds, endedFailIds, FAILS, PATROL_EVENTS, isPatrol } from "./health.mjs";   // 2.232.0 '그 뒤 다시 성공'은 건강검진과 같은 판단
import { patrolFileOf } from "./engine-callers.mjs";
import { pauseSpans, patrolLow, activeMs, inPause } from "./orch/pause-log.mjs";   // 2.204.0 일시정지였던 시간(건강검진과 같은 판단)
import { writeMarker, readMarker, replaceMarker } from "./orch/markers.mjs";   // 2.159.0 표식 한 곳
import { kst, KST_OFFSET } from "./orch/iso-time.mjs";   // 2.159.0 한국 시각 한 곳

export const RETRO_LABEL = "orch:retro";
const DAY = 24 * 3600 * 1000;
const KST = KST_OFFSET;
/** 이보다 적은 run(시작+완료)만 있으면 '데이터 부족': 개선안은 쓰되 [idea]로 올리지 않는다. */
export const MIN_RUNS = 3;
/** Codex 의견을 이 시간까지 기다린 뒤에는 Claude 의견만으로 확정한다. */
export const CODEX_GRACE_MS = 48 * 3600 * 1000;
/** 역할별 병목·전체 개선안·[idea] 등록의 최대 개수 (Top 5). 해당하는 게 없으면 그 주는 개선 없이 기록만 남긴다. */
export const TOP_N = 5;
export const MAX_IDEAS = TOP_N;

// ---------------------------------------------------------------- week

/** 가장 최근의 '일요일 01:00 KST'(≤ now)와 그 앞 7일. week = 그 일요일 날짜(KST). */
export function weekOf(nowMs) {
  const k = new Date(nowMs + KST);
  let t = Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate(), 1) - ((k.getUTCDay() + 7) % 7) * DAY; // 이번 주 일요일 01:00 (KST 벽시계)
  if (t > nowMs + KST) t -= 7 * DAY;
  const until = t - KST;
  return { week: new Date(t).toISOString().slice(0, 10), since: new Date(until - 7 * DAY).toISOString(), until: new Date(until).toISOString() };
}

/** week(일요일 날짜, KST) → 그 회고의 기간. weekOf의 역함수. */
export function windowOf(week) {
  const until = Date.parse(`${week}T01:00:00+09:00`);
  return { week, since: new Date(until - 7 * DAY).toISOString(), until: new Date(until).toISOString() };
}

/** 이번 주보다 앞선 회고 중 아직 끝나지 않은 것(최근 2주 안). 주가 바뀌어도 이어서 끝낸다. */
export function unfinishedWeek(states, currentWeek) {
  const cutoff = new Date(Date.parse(`${currentWeek}T00:00:00Z`) - 14 * DAY).toISOString().slice(0, 10);
  return states.filter((st) => st?.week && st.week < currentWeek && st.week >= cutoff)
    .filter((st) => st.claude !== "done" || !st.final || st.ideasPending?.length || st.notifyPending)
    .map((st) => st.week).sort().reverse()[0] ?? null;
}

// ---------------------------------------------------------------- engine log → events

/** 엔진 로그 댓글 한 개 → 사건 종류(여러 개일 수 있음). 문구는 scripts/orch/main.mjs의 로그와 같다. */
export function classify(body) {
  const b = String(body ?? "");
  const out = [];
  if (/^⛔/m.test(b)) out.push("blocked");
  if (/충돌해 자동 정리하지 못했습니다/.test(b)) out.push("conflict_blocked");
  else if (/^🔀 최종 PR .*충돌/m.test(b)) out.push("conflict");
  if (/^⏸️.*(한도|limit)/m.test(b)) out.push("limit_hold");
  else if (/^⏸️/m.test(b)) out.push("hold");
  // 2.157.0: 'CI' 글자만 보던 것을 log-kinds 판별로('Codex 검수 FAIL (CI 결과를 기다리지 않고 …)'은 검수 지적).
  const vf = verifyFailKind(b);
  if (vf) out.push(vf === "ci" ? "verify_fail_ci" : "verify_fail_review");
  // 엔진 main.mjs 수정 로그 4종(일반·재검수·CI 실패·최종 PR 검수 지적)
  if (/\*\*(?:재검수 |CI 실패 |최종 PR 검수 지적 )?수정 \d+회차 반영\*\*/.test(b)) out.push("fix_round");
  if (/대체 검수를 요청/.test(b)) out.push("fallback_review");   // 요청 때 한 번만(뒤따르는 'PASS' 로그는 세지 않음)
  if (/Claude 재검수 FAIL/.test(b)) out.push("recheck_fail");
  if (/사용자 반영 대기|반영\(Merge\)을 기다리고/.test(b)) out.push("user_merge_wait");
  if (/^🏁/m.test(b)) out.push("done");
  if (/결과 없이 끝나 한 번 더/.test(b)) out.push("empty_run");
  if (/^🚀/m.test(b)) out.push("start");
  if (/^🩺 순찰 보충/m.test(b)) out.push("patrol_catch");   // 이벤트를 놓쳐 순찰(최대 20분 뒤)이 이어 간 일 (2.22.0)
  return out;
}

/**
 * 2.204.0: 대체 검수를 부른 이유(main.mjs route "claude"의 why 문구) → 종류. 한도·오류로 대신한 것과 원래 그래야 하는 것(Codex가 구현한 스텝)을
 * 한 숫자로 세면 장애인지 정상인지 회고가 매주 못 가렸다(#626).
 */
export const FALLBACK_WHY = { limit: "사용량 한도", error: "판정 없이 끝남", login: "로그인·열쇠 없음", off: "Codex 꺼 둠", independent: "Codex가 구현해 독립 검수", other: "이유 모름" };
export function fallbackWhy(body) {
  const line = String(body ?? "").split("\n").find((l) => l.includes("대체 검수를 요청")) ?? "";
  if (/구현한 스텝이라/.test(line)) return "independent";
  if (/로그인/.test(line)) return "login";
  if (/한도/.test(line)) return "limit";
  if (/판정을 내지 못해/.test(line)) return "error";
  return /OFF/.test(line) ? "off" : "other";
}
const whyText = (w) => Object.entries(w ?? {}).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${FALLBACK_WHY[k] ?? k} ${v}`).join(", ");

const modelOf = (b) => /구현 모델: ([\w.-]+)/.exec(String(b ?? ""))?.[1] ?? null;
const REASON_RE = new RegExp(`(?:중단\\*\\* \\(Step \\d+\\):|${VERIFY_FAIL})\\s*([^\\n]{0,140})`);   // 2.157.0 문구는 log-kinds
const reasonOf = (b) => REASON_RE.exec(String(b ?? ""))?.[1]?.trim() ?? null;

/** 한 저장소의 Issue·PR + 댓글 → 지표. 날짜 범위 밖 댓글은 버린다. 원문 로그·개인정보는 담지 않는다(이유는 140자 요약만). */
export function summarizeRepo(repo, items, since, until) {
  const inRange = (t) => t && t >= since && t < until;
  const m = { repo, runsStarted: 0, runsDone: 0, planAuditRounds: 0, plansAudited: 0, events: {}, fixModels: {}, fallbackWhy: {}, reasons: [], links: {} };
  const add = (k, url) => { m.events[k] = (m.events[k] ?? 0) + 1; if (url && (m.links[k] ??= []).length < 5) m.links[k].push(url); };
  const owner = String(repo ?? "").split("/")[0];
  for (const it of items) {
    const isPlan = !it.pull_request && /^\[plan\]/i.test(it.title ?? "");
    const inWeek = (it.comments ?? []).filter((c) => inRange(c.created_at));
    // 2.157.0: 감사 라운드는 판정(plan-review previousReviews)과 같은 기준(Actions 봇이 쓴 감사 기록)으로만, 진행 기록은 믿는 작성자 것만.
    const audits = isPlan ? previousReviews(inWeek).length : 0;
    for (const c of C.engineLogComments(inWeek, owner)) {
      const body = c.body ?? "";
      for (const k of classify(body)) {
        add(k, it.html_url);
        if (k === "done" && isPlan) m.runsDone++;
        if (k === "start" && isPlan) m.runsStarted++;   // 실제 엔진 시작(🚀) — 승인 안 된 계획은 세지 않는다
        if (k === "fix_round") { const mo = modelOf(body) ?? "unknown"; m.fixModels[mo] = (m.fixModels[mo] ?? 0) + 1; }
        if (k === "fallback_review") { const w = fallbackWhy(body); m.fallbackWhy[w] = (m.fallbackWhy[w] ?? 0) + 1; }
        if ((k === "blocked" || k.startsWith("verify_fail")) && m.reasons.length < 12) { const r = reasonOf(body); if (r) m.reasons.push({ kind: k, reason: r, url: it.html_url }); }
      }
    }
    if (audits) { m.plansAudited++; m.planAuditRounds += audits; }
  }
  return m;
}

// ---------------------------------------------------------------- Actions runs → failures·patrol (2.27.0)

/**
 * 엔진 댓글만 세면 GitHub이 건너뛴 정기 순찰과 실패한 실행이 안 보였다(2026-12 퀀트: 순찰이 하루 72번 중 1~3번만 돌았는데
 * 회고는 몰랐음). 그래서 저장소마다 Actions 실행 기록에서 실패·취소(워크플로별)와 순찰 횟수를 같이 센다.
 */
export const PATROL_PER_DAY = 72;
/** 하루 순찰이 기대치의 이 비율보다 적으면 '모자란 날'. */
export const PATROL_LOW_RATIO = 0.5;
export { isPatrol };

/** 하루(start부터 24시간) 순찰 n번(일시정지 중에 돈 것은 뺀 수)이 모자란가 — 일시정지였던 시간은 빼고(2.204.0). */
const judgeDay = (n, start, spans) => patrolLow({ n, spans, from: start, to: start + DAY, perDay: PATROL_PER_DAY, ratio: PATROL_LOW_RATIO });

/** 한 주에 '그 뒤 다시 성공했나'를 물을 실패 묶음 수(워크플로×갈래). 건강검진의 하루치 40보다 넉넉히 — 넘으면 경고에 적는다(2.232.0). */
const FIX_CHECK_WEEK = 300;
/** PR이 이미 닫힌 갈래를 찾는 조회(갈래마다 1번)의 한 주 상한. Actions 토큰은 시간당 1,000번이라 저장소 네 곳의 회복 조회(저장소마다 최대 300번)에 더해지는 수를 줄임. 100갈래를 넘은 것은 실패로 남는다(경고 쪽). */
const ENDED_CHECK_WEEK = 100;
/** 실패가 아직 나는지는 기간 끝에서 이만큼으로 본다. */
const RECENT_DAYS = 2;
/** Actions 실행 목록 → { failed: {워크플로: 건수}, cancelled, failLinks, patrol: {runs, expected, lowDays, byDay} }. 기간 밖·중복은 버린다. */
export function summarizeActions(runs, since, until, spans = []) {
  const a = { failed: {}, open: {}, openStartup: 0, failedBy: {}, failedRecent: 0, cancelled: 0, failLinks: [], patrol: { runs: 0, expected: 0, lowDays: 0, byDay: [] } };
  const from = Date.parse(since), to = Date.parse(until);
  const days = Math.max(1, Math.round((to - from) / DAY));
  const byDay = Array(days).fill(0), live = Array(days).fill(0);   // live: 일시정지 중에 돈 순찰을 뺀 수(모자란지 판단용)
  const seen = new Set();
  if (runs?.fixed) a.fixed = 0;
  if (runs?.ended) a.ended = 0;
  for (const r of runs ?? []) {
    const t = Date.parse(r?.created_at ?? "");
    if (!(t >= from && t < to) || seen.has(r.id)) continue;
    seen.add(r.id);
    const wf = r.name || String(r.path ?? "").split("/").pop() || "unknown";
    if (FAILS.includes(r.conclusion)) {
      a.failed[wf] = (a.failed[wf] ?? 0) + 1;
      a.failedBy[r.conclusion] = (a.failedBy[r.conclusion] ?? 0) + 1;
      if (runs.fixed?.has(r.id)) a.fixed++;   // 2.232.0: 그 뒤 같은 작업이 다시 성공 — 지금 볼 것이 아님(#870)
      else if (runs.ended?.has(r.id)) a.ended++;   // 2.244.1: PR이 실패 뒤 모두 닫힌 갈래 — 나을 방법이 없어 참고로만
      else {
        a.open[wf] = (a.open[wf] ?? 0) + 1;
        if (r.conclusion === "startup_failure") a.openStartup++;
        if (t >= to - RECENT_DAYS * DAY) a.failedRecent++;   // 2.204.0: 이미 고친 실패인지 지금도 나는 실패인지(#625)
        if (a.failLinks.length < 5 && r.html_url) a.failLinks.push(r.html_url);
      }
    } else if (r.conclusion === "cancelled") a.cancelled++;
    if (isPatrol(r)) { a.patrol.runs++; const d = Math.min(days - 1, Math.floor((t - from) / DAY)); byDay[d]++; if (!inPause(spans, t)) live[d]++; }
  }
  a.patrol.byDay = byDay;
  const judged = live.map((n, i) => judgeDay(n, from + i * DAY, spans));   // 2.204.0: 일시정지였던 시간은 기대치에서 뺌
  a.patrol.expected = judged.reduce((x, j) => x + j.expected, 0);
  a.patrol.lowDays = judged.filter((j) => j.low).length;
  const pausedH = Math.round((to - from - activeMs(spans, from, to)) / 3600_000);
  if (pausedH > 0) a.patrol.pausedH = pausedH;
  return a;
}
const sumFailed = (a) => Object.values(a?.failed ?? {}).reduce((x, y) => x + y, 0);

/** 사람이 바로 봐야 할 운영 경고(Claude 판단과 상관없이 숫자로 붙임). 없으면 []. */
export function opsWarnings(repos) {
  const out = [];
  for (const r of repos) {
    const a = r.actions;
    if (r.noPrs) out.push(`${r.repo}: PR을 하나도 못 읽음 — 고치기 회차와 구현 모델 수는 0이 아니라 모름`);
    if (a?.unasked) out.push(`${r.repo}: 실패 묶음 ${a.unasked}개는 다시 성공했는지 확인하지 못해 실패로 셈`);
    if (!a) { if (r.actionsError) out.push(`${r.repo}: Actions 실행 기록을 못 읽음`); continue; }
    if (a.missing?.length) out.push(`${r.repo}: Actions 기록 일부를 못 읽음(${a.missing.join(", ")}) — 실패·취소 수가 실제보다 적을 수 있음`);
    if (a.capped?.length) out.push(`${r.repo}: Actions 기록이 1000개를 넘어 일부만 집계(${a.capped.join(", ")}) — 실제 수는 더 많음`);
    if (a.patrol.lowDays) out.push(`${r.repo}: 순찰이 절반도 못 돈 날 ${a.patrol.lowDays}일 (${a.patrol.runs}/${a.patrol.expected}회${a.patrol.pausedH ? `, 일시정지 ${a.patrol.pausedH}시간 뺌` : ""})`);
    const f = sumFailed(a) - (a.fixed ?? 0) - (a.ended ?? 0);
    if (f >= MIN_RUNS) out.push(`${r.repo}: 실행 실패 ${f}건${a.fixed ? `(그 뒤 다시 성공한 ${a.fixed}건 뺌)` : ""}${a.ended > 0 ? `(PR이 이미 닫힌 갈래 ${a.ended}건 뺌)` : ""} (${Object.entries(a.open ?? a.failed).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(", ")}${(a.openStartup ?? a.failedBy?.startup_failure) ? ` · 시작도 못 함 ${a.openStartup ?? a.failedBy.startup_failure}` : ""}${a.failedRecent === undefined ? "" : a.failedRecent ? ` · 마지막 ${RECENT_DAYS}일 ${a.failedRecent}건` : a.missing?.some((m) => FAILS.includes(m)) ? "" : ` · 마지막 ${RECENT_DAYS}일에는 없음`})`);
  }
  return out;
}

export function totals(repos) {
  const t = { fallbackWhy: {}, runsStarted: 0, runsDone: 0, planAuditRounds: 0, plansAudited: 0, events: {}, actionsFailed: 0, actionsCancelled: 0, patrolRuns: 0, patrolExpected: 0, patrolLowDays: 0 };
  for (const r of repos) {
    t.runsStarted += r.runsStarted; t.runsDone += r.runsDone; t.planAuditRounds += r.planAuditRounds; t.plansAudited += r.plansAudited;
    for (const [k, v] of Object.entries(r.events)) t.events[k] = (t.events[k] ?? 0) + v;
    for (const [k, v] of Object.entries(r.fallbackWhy ?? {})) t.fallbackWhy[k] = (t.fallbackWhy[k] ?? 0) + v;
    if (r.actions) {
      t.actionsFailed += sumFailed(r.actions); t.actionsCancelled += r.actions.cancelled;
      t.patrolRuns += r.actions.patrol.runs; t.patrolExpected += r.actions.patrol.expected; t.patrolLowDays += r.actions.patrol.lowDays;
    }
  }
  t.noPrs = repos.filter((r) => r.noPrs).map((r) => r.repo.split("/").pop());   // 2.232.0: 고치기 회차가 0이 아니라 모름인 저장소
  t.warnings = opsWarnings(repos);
  // 일이 적은 주라도 운영이 망가졌으면(순찰 부족·실패 반복) 데이터가 충분한 것으로 본다 — 그런 주가 바로 고쳐야 할 주다.
  t.dataEnough = t.runsStarted + t.runsDone >= MIN_RUNS || t.warnings.length > 0;
  return t;
}

// ---------------------------------------------------------------- patrol runs (2.26.2)

/** 순찰 예정 횟수: orchestrator.yml schedule cron '7,27,47 * * * *' = 하루 72번. 지킴이(repository_dispatch)는 그 보충. */
const EVENT_KEY = { schedule: "scheduled", repository_dispatch: "dispatched" };
const FAILED = new Set(FAILS);
const CANCELLED = new Set(["cancelled", "skipped"]);

/**
 * 한 저장소의 orchestrator.yml 실행 → 순찰 집계. since 이상·until 미만, schedule·repository_dispatch 만 센다.
 * 하루 구간은 since(일요일 01:00 KST)부터 24시간씩. 진행 중 실행은 개수에만 들어가고 결과(성공·실패·취소)에는 안 들어간다.
 */
export function summarizePatrol(repo, runs, since, until, spans = []) {
  const s = Date.parse(since), u = Date.parse(until);
  const n = Math.max(0, Math.ceil((u - s) / DAY));
  const days = Array.from({ length: n }, (_, i) => ({ start: new Date(s + i * DAY).toISOString(), ok: 0 }));
  const p = { repo, scheduled: 0, dispatched: 0, success: 0, failed: 0, cancelled: 0, days, shortDays: [], failLinks: [] };
  const live = Array(n).fill(0);
  for (const r of runs ?? []) {
    const key = EVENT_KEY[r?.event];
    const t = Date.parse(r?.created_at);
    if (!key || !(t >= s && t < u)) continue;
    p[key]++;
    if (r.status !== "completed") continue;
    if (r.conclusion === "success") { p.success++; const d = Math.floor((t - s) / DAY); days[d].ok++; if (!inPause(spans, t)) live[d]++; }
    else if (FAILED.has(r.conclusion)) { p.failed++; if (r.html_url && p.failLinks.length < 5) p.failLinks.push(r.html_url); }
    else if (CANCELLED.has(r.conclusion)) p.cancelled++;
  }
  p.shortDays = days.filter((d, i) => judgeDay(live[i], Date.parse(d.start), spans).low).map((d) => d.start);
  return p;
}

const kstMD = (iso) => kst(iso, "md");
const cell = (v) => String(v ?? "").replace(/[|<>\n]/g, " ");

/** 회고 본문의 순찰 표. 예전 저장 데이터(patrol 없음)나 빈 배열이면 생략한다. */
export function patrolSection(patrol) {
  if (!Array.isArray(patrol) || !patrol.length) return "";
  const rows = patrol.map((p) => {
    if (p.error) return `| ${cell(p.repo)} | 읽기 실패 |  |  |  |`;
    const short = p.partial ? "판정 보류" : p.shortDays?.length ? p.shortDays.map(kstMD).join(", ") : "없음";
    return `| ${cell(p.repo)}${p.partial ? " (일부만 집계)" : ""} | ${p.scheduled} | ${p.dispatched} | ${p.success} / ${p.failed} / ${p.cancelled} | ${short} |`;
  });
  const fails = patrol.filter((p) => !p.error && p.failLinks?.length)
    .map((p) => `- 실패 실행 (${cell(p.repo)}): ${p.failLinks.map((url, i) => `[${i + 1}](${String(url).replace(/[\s()<>]/g, "")})`).join(" ")}`);
  return [
    `### 순찰 실행 (하루 ${PATROL_PER_DAY}번 예정)`,
    `하루 = 일요일 01:00 KST 부터 24시간씩(날짜는 구간이 시작하는 KST 날짜, 01:00 시작). 부족한 날 = 정기+지킴이 합쳐 완료·성공한 실행이 ${PATROL_PER_DAY / 2}번 미만인 날(일시정지였던 시간은 빼고 셈).`,
    "",
    "| 저장소 | 정기 | 지킴이 | 성공 / 실패 / 취소 | 부족한 날 |", "|---|---|---|---|---|",
    ...rows,
    ...(fails.length ? ["", ...fails] : []),
  ].join("\n");
}

// ---------------------------------------------------------------- state

export const readState = (body) => readMarker(body, "retro");
const stateMark = (s) => writeMarker("retro", s);

/** Snapshot(orch:usage)에서 한도 해제 시각: 5h/7d 중 100% 이상인 창의 가장 늦은 리셋. 없으면 null. */
export function limitFromUsage(u, which, nowMs) {
  const wins = which === "claude" ? [u?.claude?.fiveHour, u?.claude?.sevenDay] : [u?.codex?.quota?.fiveHour, u?.codex?.quota?.weekly];
  const blocked = wins.filter((w) => w && typeof w.pct === "number" && w.pct >= 100 && w.resetsAt && Date.parse(w.resetsAt) > nowMs);
  if (which === "codex" && u?.codex?.quota?.allowed === false && !blocked.length) return null; // 시각을 모르면 점검 주기에 맡김
  return blocked.length ? new Date(Math.max(...blocked.map((w) => Date.parse(w.resetsAt)))).toISOString() : null;
}

/**
 * 이번 실행에서 무엇을 돌릴지. state = 이번 주 Issue 상태(없으면 null).
 * codex: Codex 의견이 아직 없고 Codex를 쓸 수 있을 때. claude: 종합이 아직 없거나 Codex 의견이 새로 생겨 다시 종합할 때.
 */
export function plan({ state, env, usage, nowMs, weekUntil }) {
  const st = state ?? { claude: "pending", codex: "pending" };
  const cg = decideGate("codex", env, nowMs);
  const og = decideGate("retro", env, nowMs);   // 모델은 scripts/orch/models.mjs POLICY (2.19.0)
  const codexLimit = limitFromUsage(usage, "codex", nowMs);
  const claudeLimit = limitFromUsage(usage, "claude", nowMs);
  const codexOk = C.codexUsable({ sw: { codex: cg.run }, hasKey: C.hasCodexKey(env), memoUntil: codexLimit, nowMs }).ok;   // 2.150.0: 한 곳 판단
  const graceOver = nowMs - Date.parse(weekUntil) > CODEX_GRACE_MS;
  const codex = st.codex !== "done" && codexOk;
  // Claude: 아직 종합 전이거나, 지난 종합 뒤에 Codex 의견이 생길 이번 실행. Codex를 기다리는 중이면(유예 안) Codex가 먼저.
  // final = Codex 의견까지 종합했거나(또는 유예가 끝나 Claude만으로) 확정됨. 확정 전이면 Codex가 생기거나 유예가 끝날 때 다시 종합한다.
  const needClaude = st.claude !== "done" || (!st.final && (st.codex === "done" || codex || graceOver));
  const claude = needClaude && og.run && !claudeLimit;
  const done = st.claude === "done" && Boolean(st.final) && !(st.ideasPending?.length) && !st.notifyPending;
  // 이미 종합했고 유예 안이면, 이번 Claude 실행은 Codex 의견이 실제로 나왔을 때만(워크플로가 codex 결과로 거른다).
  const resynth = claude && st.claude === "done" && st.codex !== "done" && !graceOver;
  return { codex, claude, resynth, claudeArgs: og.args, done, why: [!cg.run ? `Codex: ${cg.reason}` : "", codexLimit ? `Codex 한도(~${codexLimit})` : "", !og.run ? `Claude: ${og.reason}` : "", claudeLimit ? `Claude 한도(~${claudeLimit})` : ""].filter(Boolean).join(" · ") };
}

// ---------------------------------------------------------------- prompts

export const CODEX_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["roles", "notes"],
  properties: {
    roles: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["role", "bottlenecks", "proposals"],
        properties: {
          role: { type: "string", enum: ["PM", "구현", "검수", "운영"] },
          bottlenecks: { type: "array", items: { type: "string" } },
          proposals: { type: "array", items: { type: "string" } },
        },
      },
    },
    notes: { type: "string" },
  },
};

const ROLE_GUIDE = [
  "## 역할",
  "- PM(Claude): 계획 작성·감사 라운드·계획 수정·다음 계획·인수인계 문서. 지표: planAuditRounds/plansAudited, 감사 3라운드 비율.",
  "- 구현(Sonnet·Opus·Fable·Codex 대체): 지표: fix_round(모델별 fixModels), verify_fail_ci·verify_fail_review와 이유, empty_run.",
  "- 검수(Codex 기본, Opus 대체): fallback_review(Claude가 대신 검수. 이유는 fallbackWhy: limit·error·login만 장애이고 independent·off는 정상), recheck_fail.",
  "- 운영(엔진·사람): blocked, conflict·conflict_blocked(최종 PR 충돌), limit_hold(한도 대기), user_merge_wait(사람 반영 대기), patrol_catch(이벤트를 놓쳐 순찰이 이어 간 일 — 한 건마다 최대 순찰 간격만큼 늦음), checkProjects(문서·엔진 버전 점검 결과), actions(저장소별 Actions 실행 기록: failed=워크플로별 실패·startup_failure·timed_out, failedBy=실패 종류별, fixed=그 뒤 같은 작업이 다시 성공한 수, ended=PR이 실패 뒤 모두 닫힌 갈래의 실패 수(open에 없음), open=아직 다시 성공 못 한 실패(워크플로별), unasked=다시 성공했는지 못 물은 묶음 수(open에 들어 있음), failedRecent=open 중 기간 마지막 2일, cancelled=취소, patrol=순찰 실행 수/기대(하루 72회에서 일시정지였던 시간을 뺀 수), pausedH=일시정지였던 시간, lowDays=켜져 있던 시간의 절반도 못 돈 날), noPrs=PR을 못 읽어 fix_round·fixModels가 0이 아니라 모름, warnings(숫자로 뽑은 운영 경고), patrol(저장소별 정기 cron·지킴이 repository_dispatch 순찰 실행 수, 성공·실패·취소, 하루 72번 예정(일시정지였던 시간은 뺌)의 절반 미만인 날 shortDays).",
  "- 운영 경고(warnings)가 있으면 운영 병목 1순위로 보고, 원인과 막을 방법을 개선안(priority now)으로 낸다.",
  "- pmLedger: 사용자가 PM에게 준 지침(docs/pm/rules.md) 어김(checks.violations)과 지난 PM 점검 제안 반영률(adoption). 어김이 있으면 PM 역할 병목으로 다룬다.",
  "- adoption: 지난 회고 제안이 어떻게 됐는지(done 반영·moving 계획이나 PR로 이어짐·dropped 접음·untouched 손 안 댐). 손 안 댄 제안을 그대로 다시 내지 말고, 왜 안 됐는지(너무 큼·근거 약함·결정 대기) 보고 더 작게 쪼개 낸다.",
  "## 판단 기준",
  "- 숫자와 링크가 있는 것만 병목으로 쓴다. 한두 건이면 '관찰'로만 적는다.",
  "- 개선안은 구체적으로: 어떤 파일·규칙·워크플로를 어떻게 바꾸는지, 기대 효과. 프롬프트·모델 선택 규칙·워크플로는 제안만 한다(직접 고치지 않음).",
  "- 지난 회고 개선안이 있으면 효과가 있었는지 한 줄로 본다.",
  "- 저장소 문서(`docs/PM_HANDOFF.md`, `docs/ORCH_MANUAL.md`, `CLAUDE.md`)를 읽어 이미 계획된 일과 겹치지 않게 한다.",
];

export function codexPrompt(data) {
  return ["너는 이 오케스트레이터의 리뷰어(Codex)다. 지난 7일 엔진 기록 지표를 보고 역할별 병목과 개선안을 낸다. 파일은 바꾸지 않는다.",
    `## 기간\n${data.since} ~ ${data.until} (주: ${data.week})`,
    `## 지표 (JSON)\n\`\`\`json\n${JSON.stringify(data.metrics).slice(0, 60000)}\n\`\`\``,
    ...ROLE_GUIDE,
    "## 결과\n최종 응답은 JSON 하나만: {\"roles\":[{\"role\":\"PM|구현|검수|운영\",\"bottlenecks\":[\"근거 숫자·링크 포함 한 줄\"],\"proposals\":[\"무엇을 어떻게 바꿀지 한 줄\"]}],\"notes\":\"...\"}"].join("\n\n");
}

export function claudePrompt(data, codex, prev) {
  return [
    "너는 이 오케스트레이터의 PM(Claude)이다. 지난 7일 엔진 기록 지표로 주간 회고를 쓴다. Codex 의견이 있으면 함께 종합한다. 저장소 파일은 `.orch/RETRO.json` 말고는 바꾸지 않는다.",
    `## 기간\n${data.since} ~ ${data.until} (주: ${data.week})`,
    `## 지표 (JSON)\n\`\`\`json\n${JSON.stringify(data.metrics).slice(0, 60000)}\n\`\`\``,
    codex ? `## Codex 의견\n\`\`\`json\n${JSON.stringify(codex).slice(0, 12000)}\n\`\`\`` : "## Codex 의견\n(이번에는 없음 — 너의 판단만으로 쓴다)",
    prev ? `## 지난 회고 요약\n${prev}` : "",
    ...ROLE_GUIDE,
    "## 결과 (반드시 작성)",
    "`.orch/RETRO.json`에 아래 JSON만 쓴다. summary는 폰에서 읽을 3~5줄 한국어(해요체 아님, 짧고 직접적). 운영 경고(warnings)나 지난 제안 반영률(adoption)이 있으면 summary 첫 줄에 쓴다. top은 역할별 병목 최대 5개(근거 숫자와 링크, 없으면 빈 배열). proposals는 전체 개선안 최대 5개(우선순위 높은 순), priority now는 근거가 충분하고 지금 할 가치가 있는 것만. 고칠 게 없는 주는 proposals를 빈 배열로 둔다(억지로 만들지 않는다). agree/disagree는 Codex와 같은 점·다른 점 한 줄(없으면 빈 문자열). priority now 개선안에는 바로 계획으로 옮길 수 있는 계획 초안을 붙인다: goal(끝나면 무엇이 달라지는지 한 줄), steps(스텝 2~6개, 각 한 줄 — 무엇을 바꾸고 어떻게 확인하는지), files(바꿀 파일·워크플로 경로).",
    '{"summary":"...","dataEnough":true,"roles":[{"role":"PM|구현|검수|운영","top":["..."]}],"proposals":[{"title":"40자 이내","role":"PM|구현|검수|운영","why":"근거","how":"무엇을 어떻게","priority":"now|later","goal":"...","steps":["..."],"files":["..."]}],"agree":"...","disagree":"..."}',
  ].filter(Boolean).join("\n\n");
}

const parseJsonText = (t) => C.parseAiJson(t);   // 2.152.0: AI 답 다듬기·읽기는 core.mjs 한 곳(다른 다섯 곳과 같음)
const ROLES = ["PM", "구현", "검수", "운영"];
const s = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function parseCodex(text) {
  const j = parseJsonText(text);
  if (!Array.isArray(j?.roles)) return null;
  return {
    roles: j.roles.filter((r) => ROLES.includes(r?.role)).map((r) => ({ role: r.role, bottlenecks: (r.bottlenecks ?? []).slice(0, 5).map((x) => s(x, 300)), proposals: (r.proposals ?? []).slice(0, 5).map((x) => s(x, 300)) })),
    notes: s(j.notes, 800),
  };
}

export function parseClaude(text) {
  const j = parseJsonText(text);
  if (!j?.summary || !Array.isArray(j.roles)) return null;
  return {
    summary: String(j.summary).slice(0, 1200),
    dataEnough: j.dataEnough !== false,
    roles: j.roles.filter((r) => ROLES.includes(r?.role)).map((r) => ({ role: r.role, top: (r.top ?? []).slice(0, TOP_N).map((x) => s(x, 300)) })),
    proposals: (Array.isArray(j.proposals) ? j.proposals : []).slice(0, TOP_N).map((p) => ({
      title: s(p?.title, 60), role: ROLES.includes(p?.role) ? p.role : "운영", why: s(p?.why, 500), how: s(p?.how, 600), priority: p?.priority === "now" ? "now" : "later",
      // 2.27.0: '지금' 개선안은 바로 계획으로 옮길 수 있게 계획 초안(목표·스텝·바꿀 파일)을 같이 받는다.
      goal: s(p?.goal, 200), steps: (Array.isArray(p?.steps) ? p.steps : []).map((x) => s(x, 200)).filter(Boolean).slice(0, 6), files: (Array.isArray(p?.files) ? p.files : []).map((x) => s(x, 120)).filter(Boolean).slice(0, 8),
    })).filter((p) => p.title),
    agree: s(j.agree, 400), disagree: s(j.disagree, 400),
  };
}

// ---------------------------------------------------------------- 지난 제안 반영률 (2.27.0)

/**
 * 지난 회고가 올린 [idea]가 어떻게 됐는지. 회고가 제안만 쌓고 아무도 안 움직이면(2026-12) 다음 회고 첫머리에 숫자로 보이게 한다.
 * ideas: [{ number, state, state_reason, refs }] — refs = 다른 Issue·PR이 이 아이디어를 언급한 수(계획·PR로 이어졌는지).
 */
export function adoptionOf(week, ideas, prevAdoption) {
  const a = { week, total: 0, done: 0, moving: 0, dropped: 0, untouched: 0, unknown: 0, numbers: { untouched: [], unknown: [] } };
  for (const i of ideas ?? []) {
    a.total++;
    if (i.unknown) { a.unknown++; a.numbers.unknown.push(i.number); }   // 못 읽음 — 분모에는 남기고 판정은 안 함
    else if (i.state === "closed") { if (i.state_reason === "not_planned") a.dropped++; else a.done++; }
    else if (i.refs > 0) a.moving++;
    else { a.untouched++; a.numbers.untouched.push(i.number); }
  }
  a.adopted = a.done + a.moving;
  // 제안이 있었는데 하나도 안 움직인 주가 이어진 횟수. 2주 연속이면 경고.
  // 일부라도 못 읽은 주는 '하나도 안 움직임'을 확정할 수 없다 → 앞 값을 그대로 둔다(늘리지도 0으로 되돌리지도 않음). 단 읽은 것 중 반영이 있으면 0.
  const prevZero = prevAdoption?.zeroWeeks ?? 0;
  if (a.adopted > 0) a.zeroWeeks = 0;
  else if (a.unknown > 0) a.zeroWeeks = prevZero;
  else a.zeroWeeks = a.total > 0 ? prevZero + 1 : 0;
  return a;
}
export const ADOPTION_ZERO_WEEKS = 2;
/** 2.62.0: PM 지침 어김이 있으면 운영 경고 첫머리에. */
export function pmWarning(pm) {
  const n = pm?.checks?.violations?.length ?? 0;
  return n ? `PM 지침 어김 ${n}건 (${pm.checks.violations.slice(0, 3).map((v) => v.id).join(", ")}) — 아래 'PM 지침·제안' 참고` : "";
}
export function adoptionLine(a) {
  if (!a?.total) return "";
  return `지난 회고(${a.week}) 제안 반영 ${a.adopted}/${a.total}: 반영 ${a.done} · 계획·PR 진행 ${a.moving} · 접음 ${a.dropped} · 손 안 댐 ${a.untouched}${a.numbers?.untouched?.length ? ` (${a.numbers.untouched.map((n) => `#${n}`).join(", ")})` : ""}${a.unknown ? ` · 일부 못 읽음 ${a.unknown} (${a.numbers.unknown.map((n) => `#${n}`).join(", ")})` : ""}`;
}
export function adoptionWarning(a) {
  return a?.zeroWeeks >= ADOPTION_ZERO_WEEKS ? `회고 제안이 ${a.zeroWeeks}주 연속 하나도 반영되지 않았어요 — 손 안 댄 제안을 하거나 접기로 정해 주세요` : "";
}

/** [idea] 타임라인에서 실제 후속(계획·PR이 이 아이디어를 언급/연결)만 센다. 회고 Issue가 남긴 역참조(보고서·결정 요청 댓글)는 뺀다. */
export function srcRepo(src) {
  const full = src?.repository?.full_name ?? String(src?.repository_url ?? "").match(/\/repos\/([^/]+\/[^/]+)$/)?.[1];
  return full ? full.toLowerCase() : "";
}
export function followRefs(timeline, retroNums = new Set(), hub = "") {
  // 번호 비교는 같은 저장소(허브)일 때만 — 다른 프로젝트의 [plan]/PR 번호가 허브 회고 번호와 겹쳐도 후속으로 센다.
  const sameRepo = (src) => !hub || !srcRepo(src) || srcRepo(src) === hub.toLowerCase();
  const isRetro = (src) => (sameRepo(src) && retroNums.has(src?.number)) || (src?.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === RETRO_LABEL) || /^\[retro\]/.test(String(src?.title ?? ""));
  return (timeline ?? []).filter((e) => e.event === "connected" || (e.event === "cross-referenced" && !isRetro(e.source?.issue))).length;
}

/** 이번 주보다 앞선 회고 중 [idea]를 올린 가장 최근 것과 그 아이디어들의 지금 상태. 없으면 null. */
export async function loadAdoption(gh, week, retroIssues, hub = "") {
  const retroNums = new Set(retroIssues.map((i) => i.number));
  const prev = retroIssues.filter((i) => !i.pull_request).map((i) => ({ i, st: readState(i.body) }))
    .filter(({ st }) => st?.week && st.week < week && Array.isArray(st.ideas)).sort((x, y) => (x.st.week < y.st.week ? 1 : -1))[0];
  if (!prev) return null;
  const ideas = [];
  for (const n of prev.st.ideas.slice(0, MAX_IDEAS * 2)) {
    try {
      const it = await gh.get(`/issues/${n}`);
      const tl = it.state === "open" ? await gh.all(`/issues/${n}/timeline`) : [];
      ideas.push({ number: n, state: it.state, state_reason: it.state_reason, refs: followRefs(tl, retroNums, hub) });
    } catch (e) { ideas.push({ number: n, unknown: true }); console.log(`[retro] idea #${n}: ${e.status ?? e.message}`); }
  }
  return adoptionOf(prev.st.week, ideas, prev.st.adoption);
}

// ---------------------------------------------------------------- report

const ev = (t, k) => t.events[k] ?? 0;
export function metricsTable(t, adoption, pm = null) {
  return [
    "| 지표 | 값 |", "|---|---|",
    `| run 시작 / 완료 | ${t.runsStarted} / ${t.runsDone} |`,
    `| 계획 감사 (계획 수 / 라운드) | ${t.plansAudited} / ${t.planAuditRounds} |`,
    `| 구현 수정 회차 / 검증 실패(CI·검수) | ${t.noPrs?.length ? `모름(PR 못 읽음: ${t.noPrs.join(", ")})${ev(t, "fix_round") ? `, 나머지 ${ev(t, "fix_round")}` : ""}` : ev(t, "fix_round")} / ${ev(t, "verify_fail_ci")}·${ev(t, "verify_fail_review")} |`,
    `| 대체 검수 / 재검수 FAIL | ${ev(t, "fallback_review")}${whyText(t.fallbackWhy) ? ` (${whyText(t.fallbackWhy)})` : ""} / ${ev(t, "recheck_fail")} |`,
    `| 중단 / 충돌(자동 정리 실패) | ${ev(t, "blocked")} / ${ev(t, "conflict") + ev(t, "conflict_blocked")}(${ev(t, "conflict_blocked")}) |`,
    `| 한도 대기 / 사람 반영 대기 | ${ev(t, "limit_hold")} / ${ev(t, "user_merge_wait")} |`,
    `| 실행 실패 / 취소 (Actions) | ${t.actionsFailed ?? 0} / ${t.actionsCancelled ?? 0} |`,
    `| 순찰 실행 / 기대 (절반도 못 돈 날) | ${t.patrolRuns ?? 0} / ${t.patrolExpected ?? 0} (${t.patrolLowDays ?? 0}일) |`,
    ...(adoption?.total ? [`| 지난 제안 반영 (반영·진행 / 전체) | ${adoption.adopted} / ${adoption.total} |`] : []),
    ...(pm?.checks ? [`| PM 지침 어김 (자동 확인 지침 수) | ${pm.checks.violations.length} (${pm.checks.counted}) |`] : []),
    ...(pm?.adoption ? [`| 지난 PM 제안 반영 (반영·진행 / 전체) | ${pm.adoption.adopted} / ${pm.adoption.total} |`] : []),
  ].join("\n");
}

export function reportBody({ data, state, claude, codex, runUrl, ideas }) {
  const t = data.metrics.total;
  const lines = [
    `엔진이 매주 일요일 01:00(KST)에 쓰는 주간 회고입니다. 기간: ${C.kst(data.since)} ~ ${C.kst(data.until)}. 직접 수정하지 마세요.`,
    "",
    `**상태**: Claude ${state.claude === "done" ? "✅" : `⏳ ${state.claudeNote ?? "대기"}`} · Codex ${state.codex === "done" ? "✅" : state.final ? "— (기다리다 생략)" : `⏳ ${state.codexNote ?? "대기"}`}`,
    "",
    "### 요약",
    claude?.summary ?? "_아직 종합 전입니다._",
    ...((w) => (w.length ? [`\n> ⚠️ 운영 경고 (숫자로 뽑음)\n${w.map((x) => `> - ${x}`).join("\n")}`] : []))([...(t.warnings ?? []), adoptionWarning(data.metrics.adoption), pmWarning(data.metrics.pmLedger)].filter(Boolean)),
    adoptionLine(data.metrics.adoption) ? `\n${adoptionLine(data.metrics.adoption)}` : "",
    claude && (!claude.dataEnough || !t.dataEnough) ? "\n> 데이터 부족: 건수가 적어 개선안은 참고만 합니다([idea] 자동 등록 안 함)." : "",
    "",
    ...(claude?.roles ?? []).flatMap((r) => [`#### ${r.role}`, ...(r.top.length ? r.top.map((x) => `- ${x}`) : ["- 특이 사항 없음"])]),
    "",
    claude?.proposals?.length ? "### 개선안" : "",
    ...(claude?.proposals ?? []).map((p, i) => `${i + 1}. **${p.title}** (${p.role}, ${p.priority === "now" ? "지금" : "나중"}) — ${p.how}\n   - 근거: ${p.why}`),
    claude && !claude.proposals?.length ? "_이번 주는 개선할 병목이 없어 개선안을 내지 않았습니다._" : "",
    ideas?.length ? `\n아이디어함 등록: ${ideas.map((n) => `#${n}`).join(", ")}` : "",
    claude?.agree ? `\n- Codex와 같은 점: ${claude.agree}` : "",
    claude?.disagree ? `- Codex와 다른 점: ${claude.disagree}` : "",
    "",
    unusedSection(data.toolUsage),
    "",
    "### 지표 (전체)",
    metricsTable(t, data.metrics.adoption, data.metrics.pmLedger),
    "",
    ledgerSection(data.metrics.pmLedger),
    "",
    patrolSection(data.metrics.patrol),
    "",
    "<details><summary>저장소별 지표</summary>\n",
    ...data.metrics.repos.map((r) => `- **${r.repo}**${r.error ? ` (${r.error})` : ""}${r.partial ? " (일부만 집계: Issue·PR 1,000개나 댓글 1만 개를 넘음)" : ""}${r.noPrs ? " (PR 못 읽음: 고치기 회차 모름)" : ""}: 시작 ${r.runsStarted} · 완료 ${r.runsDone} · 감사 ${r.planAuditRounds} · ${Object.entries(r.events).map(([k, v]) => `${k} ${v}`).join(" · ") || "사건 없음"}${Object.keys(r.fixModels).length ? ` · 수정 모델 ${Object.entries(r.fixModels).map(([k, v]) => `${k} ${v}`).join(", ")}` : ""}${r.actions ? ` · 순찰 ${r.actions.patrol.runs}/${r.actions.patrol.expected} · 실행 실패 ${Object.entries(r.actions.failed).map(([k, v]) => `${k} ${v}`).join(", ") || "0"} · 취소 ${r.actions.cancelled}${r.actions.missing?.length ? ` (일부 못 읽음: ${r.actions.missing.join(", ")})` : ""}${r.actions.capped?.length ? ` (일부만 집계: ${r.actions.capped.join(", ")} 1000개 초과)` : ""}` : r.actionsError ? ` · Actions: ${r.actionsError}` : ""}`),
    data.metrics.checkProjects ? `\n점검(check-projects): ${data.metrics.checkProjects}` : "",
    "</details>",
    codex ? `\n<details><summary>Codex 의견</summary>\n\n${codex.roles.map((r) => `**${r.role}**\n${r.bottlenecks.map((x) => `- 병목: ${x}`).join("\n")}\n${r.proposals.map((x) => `- 제안: ${x}`).join("\n")}`).join("\n\n")}${codex.notes ? `\n\n${codex.notes}` : ""}\n</details>` : "",
    "", runUrl ? `[실행 로그](${runUrl})` : "",
    "", stateMark(state),
    saveMark(claude, codex),
  ];
  return lines.filter((x, i, a) => !(x === "" && a[i - 1] === "")).join("\n");
}

/** [idea]로 올릴 개선안: 데이터 충분(실제 집계 total.dataEnough와 Claude 판단 둘 다) + priority now, 최대 5개. 없으면 그 주는 등록하지 않는다. */
export function ideasToFile(claude, total) {
  if (!claude?.dataEnough || !total?.dataEnough) return [];
  return claude.proposals.filter((p) => p.priority === "now").slice(0, MAX_IDEAS);
}

// ---------------------------------------------------------------- GitHub I/O

/** 2.204.0: 그 주의 일시정지 구간(허브 지킴이 기록, 하루 앞부터). 못 읽으면 [] — 예전 기준 그대로. */
export async function loadPauses(gh, since, until) {
  const from = new Date(Date.parse(since) - DAY).toISOString();
  try { return pauseSpans(await gh.all(`/actions/workflows/keeper.yml/runs?created=${encodeURIComponent(`${from}..${until}`)}`)); }
  catch (e) { console.log(`[retro] 일시정지 기록 읽기 실패: ${e?.status ?? "오류"}`); return []; }
}

/** 통째로 못 읽은 저장소의 줄. 고치기 회차도 0이 아니라 모름(noPrs, 2.232.0). */
export const unreadRepo = (repo) => ({ repo, error: "읽기 실패", actionsError: "읽기 실패", noPrs: true, runsStarted: 0, runsDone: 0, planAuditRounds: 0, plansAudited: 0, events: {}, fixModels: {}, reasons: [], links: {} });

/** 2.232.0: 그 주에 달리거나 고친 댓글을 저장소 하나에서 한꺼번에 읽는다 — Issue·PR마다 따로 읽으면 PR까지 볼 때 저장소마다 수백 번이라 Actions 토큰의
 *  시간당 1,000번을 넘는다(12-23 기준 허브 24쪽·퀀트 11쪽). */
const COMMENT_PAGES = 100;
async function loadComments(gh, since) {
  const by = new Map();
  for (let page = 1; page <= COMMENT_PAGES; page++) {
    const got = await gh.get(`/issues/comments?since=${encodeURIComponent(since)}&sort=created&direction=asc&per_page=100&page=${page}`);
    for (const c of got ?? []) { const n = Number(String(c.issue_url ?? "").split("/").pop()); by.set(n, [...(by.get(n) ?? []), c]); }
    if ((got ?? []).length < 100) return { by, capped: false };
  }
  return { by, capped: true };
}

/** 한 저장소의 지난 기간 Issue·PR과 그 댓글(기간 안). 공개 저장소라 허브 토큰으로 읽는다. */
export async function loadRepo(token, repo, since, until, mk = client, spans = [], file) {
  const gh = mk(token, repo);
  // since 이후 바뀐 Issue·PR 전부(댓글은 아래에서 기간으로 거름). gh.all은 10쪽(1000개)까지라, 그만큼이면 '일부만 집계'로 표시한다.
  const items = await gh.all(`/issues?state=all&since=${encodeURIComponent(since)}&per_page=100`);
  const week = await loadComments(gh, since);
  for (const it of items) {
    const cs = week.by.get(it.number) ?? [];
    // 2.157.0: 작성자(user)도 남긴다 — 통계는 믿는 작성자 기록만 세므로(core.engineLogComments·previousReviews), 버리면 모든 기록이 빠진다.
    it.comments = cs.filter((c) => c.created_at < until).map((c) => ({ created_at: c.created_at, body: c.body, user: c.user ? { login: c.user.login, id: c.user.id, type: c.user.type } : null }));
  }
  const m = summarizeRepo(repo, items, since, until);
  if (items.length >= 1000 || week.capped) m.partial = true;
  if ((m.runsDone || m.runsStarted || Object.values(m.events).some(Boolean)) && !items.some((i) => i.pull_request)) m.noPrs = true;   // 2.232.0: 그 주에 엔진이 일한 계획이 있는데 PR이 없으면 읽기 권한이 없는 것
  try {
    const runs = await loadActions(gh, since, until, file);
    const groups = failGroups(runs, Date.parse(since));
    runs.fixed = await fixedFailIds(gh, repo, groups, FIX_CHECK_WEEK);
    runs.ended = await endedFailIds(gh, repo, runs, groups, runs.fixed, ENDED_CHECK_WEEK);
    m.actions = summarizeActions(runs, since, until, spans);
    if (groups.length > FIX_CHECK_WEEK) m.actions.unasked = groups.length - FIX_CHECK_WEEK;
    if (runs.missing?.length) m.actions.missing = runs.missing;
    if (runs.capped?.length) m.actions.capped = runs.capped;
  }
  catch (e) { console.log(`[retro] ${repo} actions: ${e.status ?? e.message}`); m.actionsError = "읽기 실패"; }
  return m;
}

/** 한 저장소의 순찰 실행(orchestrator.yml·orch.yml의 schedule·repository_dispatch, 기간 안). gh.all은 10쪽(1000개)까지라 닿으면 partial. */
async function loadPatrol(token, repo, since, until, spans = [], file) {
  const gh = client(token, repo);
  const created = encodeURIComponent(`${since}..${until}`);
  const runs = [];
  let partial = false;
  for (const event of Object.keys(EVENT_KEY)) {
    const got = await gh.all(`/actions/workflows/${file}/runs?event=${event}&created=${created}`);
    if (got.length >= 1000) partial = true;
    runs.push(...got);
  }
  const p = summarizePatrol(repo, runs, since, until, spans);
  if (partial) p.partial = true;
  return p;
}

/** 순찰 대상 저장소(시험장 제외) 순서대로 순찰 집계. 한 저장소가 실패해도 나머지는 계속한다(로그에는 상태 코드만). */
export async function collectPatrol(token, registry, since, until, log = console.log, spans = []) {
  const out = [];
  for (const repo of patrolRepos(registry)) {
    try { out.push(await loadPatrol(token, repo, since, until, spans, patrolFileOf(registry, repo))); }
    catch (e) { log(`[retro] patrol ${repo}: ${e?.status ?? "오류"}`); out.push({ repo, error: "순찰 기록 읽기 실패" }); }
  }
  return out;
}

/** prepare가 저장하는 회고 데이터(retro-data.json). */
export function buildRetroData(w, { repos, checkProjects, toolUsage, patrol }) {
  return { ...w, metrics: { total: totals(repos), repos, checkProjects, patrol }, toolUsage };
}

/** 기간 안 Actions 실행 중 실패·취소한 것 전부와 정기 순찰(orchestrator.yml·orch.yml의 schedule·repository_dispatch). 상태별로 나눠 1000개 상한을 피한다. */
export async function loadActions(gh, since, until, file = "orchestrator.yml") {
  const created = encodeURIComponent(`${since}..${until}`);
  const runs = [];
  // 상태마다 따로 읽어, 한 필터가 거절돼도 나머지 집계는 남긴다(모두 실패하면 그때 읽기 실패).
  const sts = [...FAILS, "cancelled"];
  const missing = [];
  const capped = [];   // gh.all은 10쪽(1000개)까지 — 닿은 질의는 일부만 읽은 것
  let lastErr = null;
  for (const st of sts) {
    try { const got = await gh.all(`/actions/runs?status=${st}&created=${created}`); if (got.length >= 1000) capped.push(st); runs.push(...got); }
    catch (e) { missing.push(st); lastErr = e; console.log(`[retro] actions status=${st}: ${e.status ?? e.message}`); }
  }
  if (missing.length === sts.length) throw lastErr;
  for (const ev of PATROL_EVENTS) {
    try { const got = await gh.all(`/actions/workflows/${file}/runs?event=${ev}&created=${created}`); if (got.length >= 1000) capped.push(ev); runs.push(...got); }
    catch (e) { if (e.status !== 404) throw e; }   // 순찰 파일이 없는 저장소
  }
  const out = runs.map((r) => ({ id: r.id, name: r.name, path: r.path, event: r.event, conclusion: r.conclusion, created_at: r.created_at, html_url: r.html_url, workflow_id: r.workflow_id, head_branch: r.head_branch, head_repository: r.head_repository ? { full_name: r.head_repository.full_name } : undefined }));
  out.missing = missing;   // 못 읽은 상태 — 보고서가 '0건'을 확정값처럼 보이지 않게
  out.capped = capped;     // 1000개 상한에 닿은 질의 — 보고서에 '일부만 집계'
  return out;
}

const env = process.env;
const tmp = () => env.RUNNER_TEMP ?? ".";
const setOutput = outputWriter("retro");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

/**
 * 2.204.0: 끝난 지난주 이전 회고 Issue를 닫는다(가장 새 회고는 열어 둠). 제안은 각자의 [idea] Issue로 남아 다음 회고가 따라간다.
 * 덜 끝난 회고(확정 전·[idea] 다시 올리기·결정 요청 댓글이 남음)는 그대로 둔다. 실패는 기록만(3시간 뒤 다시).
 */
export async function closeOldRetros(gh, issues, currentWeek) {
  const closed = [];
  const rows = (issues ?? []).filter((i) => !i.pull_request && i.state === "open").map((i) => ({ i, st: readState(i.body) })).filter((x) => x.st?.week);
  const newest = rows.map((x) => x.st.week).sort().at(-1);
  for (const { i, st } of rows) {
    if (st.week >= newest || st.week >= currentWeek || st.claude !== "done" || !st.final || st.ideasPending?.length || st.notifyPending) continue;
    try { await gh.patch(`/issues/${i.number}`, { state: "closed", state_reason: "completed" }); closed.push(i.number); }
    catch (e) { console.log(`[retro] 지난 회고 #${i.number} 닫기 실패: ${e?.status ?? "오류"}`); }
  }
  return closed;
}

async function findIssue(gh, week) {
  const list = await gh.all(`/issues?labels=${encodeURIComponent(RETRO_LABEL)}&state=all&per_page=30`);
  return list.find((i) => !i.pull_request && readState(i.body)?.week === week) ?? null;
}

async function prepare() {
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
  const now = Date.now();
  let w = weekOf(now);
  // 지난 회고가 덜 끝났으면(한도 대기·아이디어 재등록 등) 그것부터 마무리한다. 이번 주 회고는 다음 실행에서 쓴다.
  const recent = await gh.all(`/issues?labels=${encodeURIComponent(RETRO_LABEL)}&state=all&per_page=10`);
  const older = unfinishedWeek(recent.filter((i) => !i.pull_request).map((i) => readState(i.body)), w.week);
  if (older) w = windowOf(older);
  const issue = await findIssue(gh, w.week);
  const state = readState(issue?.body);
  const usageIssues = await gh.get(`/issues?labels=${encodeURIComponent("orch:usage")}&state=open&per_page=5`);
  const usage = readUsage((usageIssues ?? []).find((i) => !i.pull_request)?.body);
  await nudgeIdeaReviews(gh, recent, now);
  await closeOldRetros(gh, recent, w.week);
  if (issue && state?.final && (state.ideasPending?.length || state.notifyPending)) {
    // 확정된 주의 [idea] 등록이 일부 실패했으면 그것만 다시 올린다(회고는 다시 쓰지 않음). 결정 요청 댓글이 아직이면 그것도.
    const claude = parseClaudeFromBody(issue.body);
    const want = (claude?.proposals ?? []).filter((p) => (state.ideasPending ?? []).includes(p.title));
    const s = { ...state };
    const before = (s.ideas ?? []).length;
    if (want.length) await fileInto(s, want, issue.html_url);
    if ((s.ideas ?? []).length > before) delete s.notified;   // 늦게 올라간 [idea]도 결정 요청에 들어가게 다시 한 번
    await afterIdeas(gh, issue.number, s, env.GITHUB_REPOSITORY.split("/")[0], null);
    let body = replaceMarker(issue.body, "retro", s);
    if (s.ideas?.length) body = body.replace(/\n아이디어함 등록: [^\n]*/, "").replace("\n### 지표 (전체)", `\n아이디어함 등록: ${s.ideas.map((n) => `#${n}`).join(", ")}\n\n### 지표 (전체)`);
    await gh.patch(`/issues/${issue.number}`, { body });
    setOutput("skip", "true");
    return;
  }
  const p = plan({ state, env, usage, nowMs: now, weekUntil: w.until });
  console.log(`[retro] week ${w.week} state=${JSON.stringify(state)} plan=${JSON.stringify(p)}`);
  if (p.done || (!p.codex && !p.claude)) {
    setOutput("skip", "true");
    if (!p.done) {
      // 이번 주 회고를 못 쓰는 이유를 Issue에 남긴다. 3시간마다 도는 다음 점검이 이어 받는다.
      const s = { ...(state ?? { week: w.week, claude: "pending", codex: "pending" }), claudeNote: p.why || state?.claudeNote, codexNote: p.why || state?.codexNote };
      if (issue) await gh.patch(`/issues/${issue.number}`, { body: replaceMarker(issue.body, "retro", s) });
      else {
        await ensureLabel(gh);
        await gh.post("/issues", { title: `[retro] ${w.week} 주간 회고`, body: `주간 회고 대기 중입니다: ${p.why || "실행 조건 대기"} · 3시간마다 다시 확인\n\n${stateMark(s)}`, labels: [RETRO_LABEL] });
      }
    }
    return;
  }
  const registry = JSON.parse(fs.readFileSync("docs/projects.json", "utf8"));
  const projects = registry.projects.map((x) => x.repo);
  const spans = await loadPauses(gh, w.since, w.until);
  const repos = [];
  for (const r of projects) {
    try { repos.push(await loadRepo(env.GITHUB_TOKEN, r, w.since, w.until, client, spans, patrolFileOf(registry, r))); } catch (e) { console.log(`[retro] ${r}: ${e.status ?? e.message}`); repos.push(unreadRepo(r)); }
  }
  let checkProjects = "";
  try { checkProjects = fs.readFileSync(path.join(tmp(), "check-projects.txt"), "utf8").split("\n").filter((l) => /❌|⚠️|FAIL/.test(l)).slice(0, 15).join(" / ").slice(0, 1500); } catch { /* not run */ }
  // 2.24.0: 30일 동안 안 쓴 도구(뺄 후보) — 등록 프로젝트 전체, 같은 규칙.
  const toolUsage = [];
  for (const r of projects) {
    try { toolUsage.push(await loadToolUsage(env.GITHUB_TOKEN, r, now)); } catch (e) { console.log(`[retro] tools ${r}: ${e.status ?? e.message}`); toolUsage.push({ repo: r, error: "도구 기록 읽기 실패" }); }
  }
  // 2.26.2: 순찰 실행 수(정기 cron·지킴이) — 시험장 제외, keeper.mjs patrolRepos와 같은 대상.
  const patrol = await collectPatrol(env.GITHUB_TOKEN, registry, w.since, w.until, console.log, spans);
  let adoption = null;
  try { adoption = await loadAdoption(gh, w.week, recent, env.GITHUB_REPOSITORY); } catch (e) { console.log(`[retro] adoption: ${e.status ?? e.message}`); }
  const data = buildRetroData(w, { repos, checkProjects, toolUsage, patrol });
  data.metrics.adoption = adoption;
  // 2.62.0: PM 지침 장부(docs/pm/rules.md)·주간 점검 기록(docs/pm/weekly-review.md) — 지난 PM 제안 반영률과 지침 어김.
  try { data.metrics.pmLedger = await loadPmLedger({ gh, ghFor: (r) => client(env.GITHUB_TOKEN, r), registry, sinceMs: Date.parse(w.since), untilMs: Date.parse(w.until), checkProjects }); }
  catch (e) { console.log(`[retro] pm-ledger: ${e.status ?? e.message}`); data.metrics.pmLedger = { error: "PM 기록 읽기 실패" }; }
  fs.writeFileSync(path.join(tmp(), "retro-data.json"), JSON.stringify(data));
  fs.writeFileSync(path.join(tmp(), "retro-codex-prompt.md"), codexPrompt(data));
  fs.writeFileSync(path.join(tmp(), "retro-schema.json"), JSON.stringify(CODEX_SCHEMA));
  for (const [k, v] of Object.entries({ skip: "false", issue: issue?.number ?? "", codex: p.codex, claude: p.claude, resynth: p.resynth, claude_args: p.claudeArgs })) setOutput(k, v);
}

/**
 * 회고가 올린 [idea] 중 아직 의견이 없는 것 하나에 idea-review를 다시 건다(실행마다 하나 — orch-usage 대기 칸이 1개라
 * 한꺼번에 걸면 가운데가 취소된다). 올린 지 20분이 안 된 것은 자동 검토가 돌고 있을 수 있어 기다린다.
 */
export function ideaToNudge(ideas, nowMs) {
  return ideas.find((i) => !i.reviewed && i.state === "open" && nowMs - Date.parse(i.created_at) > 20 * 60_000)?.number ?? null;
}
/** 2.157.0: [idea]에 의견이 달렸나 — 아이디어 검수 판정(idea-review latestReview)과 같은 기준(Actions 봇이 쓴 검수 기록만). */
export const ideaReviewed = (comments) => latestIdeaReview(comments) !== null;
async function nudgeIdeaReviews(gh, retroIssues, nowMs) {
  try {
    const nums = retroIssues.flatMap((i) => readState(i.body)?.ideas ?? []).slice(0, 15);
    const ideas = [];
    for (const n of nums) {
      const i = await gh.get(`/issues/${n}`);
      const cs = i.comments ? await gh.all(`/issues/${n}/comments?per_page=100`) : [];
      ideas.push({ number: n, state: i.state, created_at: i.created_at, reviewed: ideaReviewed(cs) });
    }
    const n = ideaToNudge(ideas, nowMs);
    if (n) { await gh.post("/actions/workflows/idea-review.yml/dispatches", { ref: "main", inputs: { issue: String(n) } }); console.log(`[retro] idea-review 다시 요청: #${n}`); }
  } catch (e) { console.log(`[retro] idea-review 점검 실패: ${e.status ?? e.message}`); }
}

async function prevSummary(gh, week) {
  const list = await gh.all(`/issues?labels=${encodeURIComponent(RETRO_LABEL)}&state=all&per_page=10`);
  const prev = list.filter((i) => !i.pull_request && readState(i.body)?.week && readState(i.body).week < week).sort((a, b) => b.number - a.number)[0];
  if (!prev) return "";
  const m = /### 요약\n([\s\S]*?)\n### /.exec(prev.body ?? "");
  return m ? m[1].slice(0, 1500) : "";
}

async function claudePromptCmd() {
  const data = JSON.parse(fs.readFileSync(path.join(tmp(), "retro-data.json"), "utf8"));
  let codex = null;
  try { codex = parseCodex(fs.readFileSync(path.join(tmp(), "codex-retro.json"), "utf8")); } catch { /* none */ }
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
  if (!codex) codex = parseCodexFromBody((await findIssue(gh, data.week).catch(() => null))?.body); // 앞선 실행에서 받은 Codex 의견
  setOutput("prompt", claudePrompt(data, codex, await prevSummary(gh, data.week).catch(() => "")));
}

async function ensureLabel(gh) {
  try { await gh.post("/labels", { name: RETRO_LABEL, color: "d4c5f9", description: "주간 회고 (자동)" }); } catch (e) { if (e.status !== 422) throw e; }
}

/** [idea] 본문: 개선안 + 바로 계획으로 옮길 수 있는 계획 초안(2.27.0). */
export function ideaBody(p, issueUrl) {
  const draft = p.steps?.length ? [
    "", "### 계획 초안 (회고가 씀 — 하기로 하면 이 Issue에 orch:ask 라벨 → 엔진이 참고해 계획을 씀)",
    p.goal ? `- 목표: ${p.goal}` : "",
    ...p.steps.map((x, i) => `${i + 1}. ${x}`),
    p.files?.length ? `- 바꿀 곳: ${p.files.map((f) => `\`${f.replace(/`/g, "")}\``).join(", ")}` : "",
  ].filter(Boolean) : [];
  return [`주간 회고에서 올린 개선안입니다: ${issueUrl}`, "", `- 역할: ${p.role}`, `- 무엇을 어떻게: ${p.how}`, `- 근거: ${p.why}`, ...draft,
    "", "안 하기로 하면 '계획 안 함(not planned)'으로 닫아 주세요. 다음 주 회고가 반영·진행·접음·손 안 댐을 세어 보여 줘요."].join("\n");
}

/** 주인에게 결정을 묻는 댓글(회고 Issue에 GITHUB_TOKEN으로 달아 알림이 감). [idea]는 소유자 토큰으로 올라가 본인에게 알림이 안 간다. */
export function decisionNote(owner, ideas, adoption) {
  if (!ideas?.length) return "";
  return [`@${owner} 이번 주 회고 제안 ${ideas.length}개가 결정을 기다려요: ${ideas.map((n) => `#${n}`).join(", ")}. 각 아이디어에 계획 초안이 있어요 — 하기로 하면 PM에게 말하고, 안 할 건 '계획 안 함'으로 닫아 주세요.`,
    adoptionLine(adoption), adoptionWarning(adoption) ? `⚠️ ${adoptionWarning(adoption)}` : ""].filter(Boolean).join("\n\n");
}

/** 개선안을 하나씩 [idea]로 올린다. 실패한 것은 pending(제목)으로 돌려 다음 실행에서 다시 올린다(성공분은 중복 등록 안 함). */
export async function fileIdeas(proposals, issueUrl, post, existing = []) {
  const filed = [];
  const pending = [];
  for (const p of proposals) {
    // 겹친 실행이 이미 올린 같은 개선안(같은 제목 + 이 회고 링크)이면 다시 만들지 않는다.
    const dup = existing.find((i) => i.title === `[idea] ${p.title}` && String(i.body ?? "").includes(issueUrl));
    if (dup) { filed.push(dup.number); continue; }
    try {
      const r = await post({ title: `[idea] ${p.title}`, body: ideaBody(p, issueUrl) });
      filed.push(r.number);
    } catch (e) {
      console.log(`[retro] idea 등록 실패(${p.title}): ${e.status ?? e.message}`);
      pending.push(p.title);
    }
  }
  return { filed, pending };
}
const ideaPost = () => {
  if (!env.BOT_PAT) return null;
  const gh = client(env.BOT_PAT, env.GITHUB_REPOSITORY); // 소유자 토큰이라 아이디어 검토(idea-review)가 바로 붙는다
  return (body) => gh.post("/issues", body);
};
async function fileInto(state, proposals, url) {
  const post = ideaPost();
  if (!proposals.length) { state.ideas = state.ideas ?? []; delete state.ideasPending; return; }
  if (!post) { state.ideas = state.ideas ?? []; state.ideasPending = proposals.map((p) => p.title); return; }
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
  const existing = await gh.get(`/issues?state=all&sort=created&direction=desc&per_page=50`).catch(() => []);
  const r = await fileIdeas(proposals, url, post, (existing ?? []).filter((i) => !i.pull_request));
  state.ideas = [...(state.ideas ?? []), ...r.filed];
  if (r.pending.length) state.ideasPending = r.pending; else delete state.ideasPending;
}

/** 확정 뒤: 반영률을 다음 주가 읽게 상태에 남기고, 올린 [idea]가 있으면 주인에게 결정을 묻는 댓글을 한 번 단다(실패하면 다음 실행이 다시). */
export async function afterIdeas(gh, issueNumber, state, owner, adoption) {
  if (adoption) state.adoption = { zeroWeeks: adoption.zeroWeeks, adopted: adoption.adopted, total: adoption.total };
  if (!state.final || !state.ideas?.length || state.notified) return;
  state.notifyPending = true;   // 실패하면 남아서 다음 실행(prepare)이 이 주를 끝난 것으로 보지 않고 다시 단다
  try {
    await gh.post(`/issues/${issueNumber}/comments`, { body: decisionNote(owner, state.ideas, adoption) });
    state.notified = true;
    delete state.notifyPending;
  } catch (e) { console.log(`[retro] 결정 요청 댓글 실패: ${e.status ?? e.message}`); }
}

async function publish() {
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  const data = JSON.parse(read(path.join(tmp(), "retro-data.json")) || "null");
  if (!data) throw new Error("retro-data.json 없음 (prepare 실패)");
  let issue = await findIssue(gh, data.week);
  const prev = readState(issue?.body) ?? { week: data.week, claude: "pending", codex: "pending" };
  const prevClaude = issue ? parseClaudeFromBody(issue.body) : null;

  const codexText = read(path.join(tmp(), "codex-retro.json"));
  const codex = parseCodex(codexText) ?? (prev.codex === "done" ? parseCodexFromBody(issue?.body) : null);
  const claudeNew = parseClaude(read(".orch/RETRO.json"));
  const claude = claudeNew ?? prevClaude;
  const until = env.CLAUDE_LIMIT_UNTIL || null;

  const state = { ...prev, week: data.week };
  if (codex) { state.codex = "done"; delete state.codexNote; }
  else if (env.CODEX_RAN === "true") state.codexNote = env.CODEX_NOTE || "Codex 실행 실패(한도 또는 오류) — 3시간마다 다시 확인";
  if (claudeNew) { state.claude = "done"; delete state.claudeNote; }
  else if (env.CLAUDE_RAN === "true") state.claudeNote = until ? `Claude 한도(~${C.kst(until)}) — 3시간마다 다시 확인` : "Claude 실행 실패 — 3시간마다 다시 확인";
  if (claudeNew && codex) state.final = true;
  if (claudeNew && !codex && Date.now() - Date.parse(data.until) > CODEX_GRACE_MS) state.final = true;
  delete state.wake;   // 2.204.0 이전 기록에 남은 예약 시각

  if (!issue) {
    await ensureLabel(gh);
    // 자리만 먼저 만든다: 상태는 '대기'로 두고, 완료 표시는 아래 본문 저장과 함께 한다(중간에 실패해도 다음 실행이 다시 씀).
    issue = await gh.post("/issues", { title: `[retro] ${data.week} 주간 회고`, body: `주간 회고를 쓰는 중입니다.\n\n${stateMark({ week: data.week, claude: "pending", codex: "pending" })}`, labels: [RETRO_LABEL] });
  }
  if (state.final && claude && !prev.ideas) await fileInto(state, ideasToFile(claude, data.metrics.total), issue.html_url);
  await afterIdeas(gh, issue.number, state, env.GITHUB_REPOSITORY.split("/")[0], data.metrics.adoption);
  await gh.patch(`/issues/${issue.number}`, { body: reportBody({ data, state, claude, codex, runUrl: env.RUN_URL, ideas: state.ideas ?? [] }) });
  console.log(`[retro] #${issue.number} claude=${state.claude} codex=${state.codex} final=${Boolean(state.final)} ideas=${(state.ideas ?? []).join(",")}`);
}

// 이전 실행에서 쓴 결과를 본문에서 다시 읽는다(Codex만 새로 채울 때 Claude 종합을 유지하기 위해 JSON 사본을 숨겨 둔다).
export const parseClaudeFromBody = (body) => readMarker(body, "retro-save")?.claude ?? null;
export const parseCodexFromBody = (body) => readMarker(body, "retro-save")?.codex ?? null;
const saveMark = (claude, codex) => writeMarker("retro-save", { claude: claude ?? null, codex: codex ?? null });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { prepare, "claude-prompt": claudePromptCmd, publish }[process.argv[2]];
  if (!cmd) { console.error("usage: retro.mjs prepare|claude-prompt|publish"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
