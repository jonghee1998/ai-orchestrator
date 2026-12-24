// 단계별 속도·토큰 기록 (상황판 2.90.0). 등록된 모든 저장소의 '끝난 계획'을 읽기만 해서(AI 안 씀) 계획 하나가
// 단계마다 얼마나 걸렸는지 잰다. 건강검진(health.yml)이 매일 부르고, 결과는 허브의 [speed] Issue 하나에
// 날마다 댓글 한 개(표 + 기계용 JSON)로 쌓는다. 같은 방법으로 다음에도 비교하려고 docs/pm/speed.md에 방법·기준치를 적어 둔다.
// 2026-12-12 사용자: "현재 속도가 어떤지 오케스트레이터/각 프젝별로 작업할때 파악을 먼저 하고 싶은데" → 손으로 재던 것을 자동으로.
//
// 단계(모두 분):
//   대기     앞 계획이 끝난 뒤 → 다음 계획 쓰기 시작(plan-next 실행 시작). 같은 저장소 앞 계획이 없으면 비움.
//            미리 쓴 계획(엔진 2.221.0, 앞 계획이 끝나기 전에 씀)은 0. 이 계획은 차례·전체도 앞 계획이 끝난 때부터 센다(일부러 겹쳐 둔 시간이라).
//   계획쓰기 plan-next 실행 시작 → 계획 Issue 생성
//   감사     계획 Issue 생성 → ⏸(차례 기다림) 또는 🚀(시작) 기록
//   차례     ⏸ → 🚀 (한 저장소에서 계획은 하나씩이라 앞 계획을 기다린 시간)
//   스텝     🚀 → 🎉(모든 스텝 통과). 안에서 스텝마다: 구현(맡김 → 첫 PR), 검사(통과한 PR 마지막 커밋 CI 벽시계), 고치기 라운드(🔁 수)
//   마무리   🎉 → 🏁(최종 PR 반영). 최종 PR CI 벽시계 따로.
//   전체     계획 Issue 생성 → 🏁
//   날린 시간 스텝마다 첫 실패(🔁·⛔) → 그 스텝 통과. 멈춤(⛔ → ▶️) 합은 따로.
//   node scripts/speed.mjs            (GITHUB_TOKEN, GITHUB_REPOSITORY; SPEED_HOURS=24)
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { client } from "./orch/github.mjs";
import { deniedCount } from "./health.mjs";
import { engineLogComments, isActionsBot, LOG_MARK, parsePlan, UNJUDGED } from "./orch/core.mjs";   // 2.157.0 믿는 작성자 기록만(주간 회고와 같은 거름)
import { isCiFailText, VERIFY_FAIL_LINE_RE } from "./orch/log-kinds.mjs";   // 2.157.0 진행 기록 문구 한 장부
import { previousReviews } from "./orch/plan-review.mjs";   // 2.157.0 감사 판정과 같은 기준(Actions 봇 감사 기록만)
import { writeMarker, readMarker, planState } from "./orch/markers.mjs";   // 2.159.0 표식 한 곳
import { prewritten } from "./orch/prewrite.mjs";   // 2.221.0 미리 쓴 계획
import { kstDay, kstHour, KST_DAY_START_HOUR } from "./orch/iso-time.mjs";   // 2.159.0 한국 날짜 한 곳

export const SPEED_LABEL = "orch:speed";
export const SPEED_MARK = "<!-- orch-speed:v1 ";
const MIN = 60_000;
const t = (s) => (s ? Date.parse(s) : null);
const mins = (a, b) => (a != null && b != null && b >= a ? Math.round(((b - a) / MIN) * 10) / 10 : null);

/** 2.159.0: core.readState와 같은 읽기(마지막이 깨지면 앞의 정상값 — 전에는 null). */
export const readPlanState = (body) => planState(body);

/**
 * 진행 기록 댓글(<!-- orch:log -->로 시작)을 시간순 사건으로. 2.157.0: 믿는 작성자(저장소 소유자 owner·Actions 봇·Codex 봇)가 쓴 것만
 * (core.engineLogComments — 주간 회고와 같은 거름). 전에는 표식이 글 어디에 있든, 누가 썼든 셌다.
 */
export function logEvents(comments, owner = "") {
  return engineLogComments(comments, owner)
    .map((c) => ({ at: t(c.created_at), text: String(c.body).slice(LOG_MARK.length).trim() }))
    .sort((a, b) => a.at - b.at);
}

/** "Step 1·2", "Step 3" → [1,2] / [3] */
const stepNums = (s) => s.split("·").map(Number).filter((n) => n > 0);

/**
 * 상황(불필요한 기다림이 생길 만한 경우) 판별 기준. docs/pm/rules.md '속도 상황 기준'과 같은 목록·같은 순서.
 * 한 계획이 여러 상황에 들 수 있다. 아무 것에도 안 들면 clean(깔끔).
 * [키, 이름, 판별 기준(사람용)]
 */
export const SITUATIONS = [
  ["clean", "깔끔(평소)", "아래 어느 것에도 안 듦: Codex 검수·Claude 구현, 고치기·멈춤·충돌·차례 대기 없음"],
  ["codexOff", "Codex 한도 → Claude 대체 검수", "기록에 'Codex 사용량 한도' 또는 'usage_limit'(Codex 리뷰를 쓸 수 없어), 또는 스텝 검수자(stepInfo.reviewer)가 claude인데(화면 시안 screen·판정 없이 합쳐진 스텝 merged·gathered와 그 재검수 recheckedFrom은 제외) 아래 Codex 실패 줄이 없음, 또는 Codex 앱 한도(2.106.0: 통과 기록 'Codex 앱 사용량 한도로 앱 검수 없음'·stepInfo.appLimit — 엔진 검수만으로 통과)"],
  ["codexError", "Codex 실행 실패 → Claude 대체 검수", "기록에 'Codex 직접 검수가 판정을 내지 못'(결과 파일 없음·형식 오류·실행 실패)"],
  ["claudeOff", "Claude 못 씀 → Codex 구현", "스텝 구현자(stepInfo.impl)가 codex, 또는 기록에 'Claude 사용량 한도'"],
  ["fixRounds", "검수 지적 → 고치기 반복", "기록에 '🔁 Step N 검증 실패'가 1번 이상"],
  ["ciFail", "CI(자동 검사) 실패 → 다시", "기록에 'CI 실패'·'CI가 실패'·'화면 검사(CI) 실패'(스텝·화면 시안·최종 PR). 'CI 결과를 기다리지 않고'는 검수 실패라 안 셈"],
  ["conflict", "main과 부딪힘(충돌) 풀기", "기록에 '충돌'(🔀 최종 PR 충돌, 🤝 충돌 풀기) 또는 '먼저 합쳐진 다른 스텝과 겹침'"],
  ["blocked", "멈춤(⛔) → 재개 대기", "기록에 '⛔ 중단'이 1번 이상"],
  ["queued", "앞 계획 차례 기다림", "기록에 '⏸'(진행 중인 계획이 끝나면 시작)"],
  ["auditRounds", "계획 감사 2라운드 이상", "계획 Issue에 Actions 봇이 쓴 감사 판정 댓글(orch-plan-review)이 2개 이상"],
  ["missedEvent", "이벤트 놓침 → 순찰이 이어 감", "기록에 '🩺 순찰 보충'"],
  ["denied", "AI가 권한에 막힘", "스텝 PR 본문에 '권한에 막힌 호출'이 1번 이상"],
];
const SITU_RE = [
  ["codexOff", /Codex (?:앱 )?사용량 한도|usage_limit/],   // 2.106.0: 'Codex 앱 사용량 한도'(core.CODEX_APP_LIMIT_NOTE)
  ["codexError", /Codex 직접 검수가 판정을 내지 못/],
  ["claudeOff", /Claude 사용량 한도|Codex에게 (구현|수정)/],
  ["fixRounds", VERIFY_FAIL_LINE_RE],
  ["ciFail", { test: isCiFailText }],   // 2.157.0 log-kinds 판별 — '화면 검사(CI) 실패'도 CI 실패(전에는 빠짐)
  ["conflict", /충돌|먼저 합쳐진 다른 스텝과 겹/],
];
function stepRowsDenied(steps, passed, ci) {
  let n = 0;
  for (const [k, s] of Object.entries(steps)) { const num = s.prNum ?? passed[k]; n += (num && ci[num]?.denied) || 0; }
  return n;
}

/**
 * 한 계획의 사건 → 단계 시간. ci: { [prNumber]: { wall, end, screens } } (통과한 스텝 PR·최종 PR의 마지막 커밋).
 * early: 미리 쓴 계획(2.221.0)이면 참 — prevDone(앞 계획이 끝난 때) 전은 앞 계획이 일하던 시간이라 대기·차례·전체에서 뺀다.
 */
export function planTimeline({ issue, comments, planRunStart = null, prevDone = null, early = false, ci = {}, reviews = 0 }) {
  const ev = logEvents(comments, String(issue.repo ?? "").split("/")[0]);
  const created = t(issue.created_at);
  const first = (re, from = -Infinity) => ev.find((e) => e.at >= from && re.test(e.text))?.at ?? null;
  const start = first(/^🚀 시작/);
  // 차례 기다림은 시작 전 '⏸' 줄만. 시작 뒤 '⏸️ 대기 (Step N)'(스위치 꺼짐·Claude 한도)는 일하다 멈춘 것이라 차례가 아님.
  const queued = ev.find((e) => /^⏸/.test(e.text) && (start == null || e.at < start))?.at ?? null;
  const from = early && prevDone != null ? Math.min(Math.max(created, prevDone), start ?? Infinity) : created;
  // 자동 반영(🎉)과 확인 필요 반영(🟡) 둘 다 '전체 N개 스텝 통과'.
  const allPass = first(/^(?:🎉|🟡) 전체 \d+개 스텝 통과/) ?? first(/^🎉/);
  const done = first(/^🏁/m) ?? (issue.state === "closed" ? t(issue.closed_at) : null);
  const st = readPlanState(issue.body) ?? {};
  const steps = {};
  const step = (n) => (steps[n] ??= { dispatch: null, pr: null, pass: null, fixes: 0, blocks: 0, firstFail: null, prNum: null });
  let blockedAt = null, blockedMin = 0, blocks = 0, screenRedo = 0, missed = 0, missedMin = 0, prevAt = created;
  const seen = new Set();
  for (const e of ev) {
    let m;
    if ((m = /Step ([\d·]+)(?:을 새로)? 구현/.exec(e.text))) for (const n of stepNums(m[1])) step(n).dispatch ??= e.at;
    if ((m = /^📝 Step (\d+) PR #(\d+)/.exec(e.text))) { const s = step(+m[1]); s.pr ??= e.at; }
    if ((m = /^📦 Step (\d+) 모음 \(#(\d+)/.exec(e.text))) { const s = step(+m[1]); s.pass ??= e.at; s.prNum = +m[2]; }   // 2.259.0: 검수는 뒤 스텝과 함께 — 이 스텝은 여기서 기다림이 끝났다
    if ((m = /^✅ ((?:(?:, )?Step [\d·]+ (?:임시 )?통과)+) \(#(\d+)/.exec(e.text))) { const ns = [...m[1].matchAll(/Step ([\d·]+)/g)].flatMap((x) => stepNums(x[1])); for (const n of ns) step(n).pass ??= e.at; step(Math.max(...ns)).prNum = +m[2]; }
    if ((m = VERIFY_FAIL_LINE_RE.exec(e.text))) { const s = step(+m[1]); s.fixes++; s.firstFail ??= e.at; }
    if ((m = /^🔀 Step (\d+)/.exec(e.text))) { const s = step(+m[1]); s.firstFail ??= e.at; }
    if ((m = /^⛔ \*\*중단\*\*(?: \(Step (\d+)\))?/.exec(e.text))) {
      blocks++; blockedAt ??= e.at;
      if (m[1]) { const s = step(+m[1]); s.blocks++; s.firstFail ??= e.at; }
    }
    if (/^▶️/.test(e.text) && blockedAt != null) { blockedMin += (e.at - blockedAt) / MIN; blockedAt = null; }
    if (/화면 확인 경고/.test(e.text)) screenRedo++;
    // 순찰 보충(🩺): 이벤트를 놓쳐 순찰이 이어 감 → 바로 앞 기록부터 이 줄까지가 놓쳐서 기다린 시간(상한 30분, 다음 순찰 간격).
    if (/^🩺/.test(e.text)) { missed++; missedMin += Math.min(30, (e.at - prevAt) / MIN); }
    for (const [k, re] of SITU_RE) if (re.test(e.text)) seen.add(k);
    prevAt = e.at;
  }
  if (blockedAt != null && done != null) blockedMin += (done - blockedAt) / MIN;
  // 🚀 줄이 "Step 1 구현을 Claude에게 맡겼습니다"면 위 정규식이 Step 1 맡김으로 잡는다. 못 잡으면 시작 시각.
  if (steps[1] && steps[1].dispatch == null) steps[1].dispatch = start;
  // 마지막 스텝은 ✅ 없이 🎉로 넘어간다 → 통과 시각 = 🎉.
  for (const s of Object.values(steps)) if (s.pass == null && s.pr != null && allPass != null && s.pr <= allPass) s.pass = allPass;
  const passed = st.passed ?? {};
  const stepRows = Object.entries(steps).map(([n, s]) => {
    const prNum = s.prNum ?? passed[n] ?? null;
    const c = prNum ? ci[prNum] : null;
    const info = st.stepInfo?.[n] ?? {};
    return {
      step: +n,
      reviewer: info.reviewer ?? null,
      recheckedFrom: info.recheckedFrom ?? null,   // 2.188.0: 재검수 PASS 전 검수자(merged면 판정 없이 합쳐진 스텝)
      implBy: info.impl ?? null,
      denied: c?.denied ?? 0,
      impl: mins(s.dispatch, s.pr),
      afterPr: mins(s.pr, s.pass),
      total: mins(s.dispatch, s.pass),
      ci: c?.wall ?? null,
      screens: c?.screens ?? null,
      waitAfterCi: c?.end != null && s.pass != null ? Math.max(0, mins(c.end, s.pass) ?? 0) : null,
      fixes: s.fixes,
      blocks: s.blocks,
      lost: mins(s.firstFail, s.pass) ?? (s.firstFail != null && s.pass == null ? null : 0),
    };
  }).sort((a, b) => a.step - b.step);
  const fin = st.finalPr && !Object.values(st.passed ?? {}).includes(st.finalPr) ? ci[st.finalPr] : null;   // 2.258.0: 스텝 PR이 main에 바로 들어갔으면 최종 CI가 따로 없다
  const engineSha = st.engineSha ?? null;
  if (!seen.has("codexError") && Object.values(st.stepInfo ?? {}).some((i) => i.reviewer === "claude" && !UNJUDGED.includes(i.recheckedFrom))) seen.add("codexOff");   // 2.188.0: 화면 시안(screen)·판정 없이 합쳐진 스텝(merged, 재검수 뒤 recheckedFrom)은 Codex 한도가 아님
  if (Object.values(st.stepInfo ?? {}).some((i) => i.appLimit)) seen.add("codexOff");   // 2.106.0: 마지막 스텝은 ✅ 줄 없이 🎉로 가서 기록 글자로 못 셈
  if (Object.values(st.stepInfo ?? {}).some((i) => i.impl === "codex")) seen.add("claudeOff");
  if (ev.some((e) => /^⏸/.test(e.text) && (start == null || e.at < start) && (!early || e.at >= from))) seen.add("queued");   // 미리 쓴 계획은 앞 계획이 끝난 뒤에도 다른 계획을 기다렸을 때만
  if (reviews >= 2) seen.add("auditRounds");
  if (blocks) seen.add("blocked");
  if (missed) seen.add("missedEvent");
  if (stepRowsDenied(steps, passed, ci) > 0) seen.add("denied");
  const situations = SITUATIONS.map(([k]) => k).filter((k) => seen.has(k));
  return {
    repo: issue.repo ?? null,
    number: issue.number,
    title: String(issue.title ?? "").replace(/^\[plan\]\s*/, "").slice(0, 60),
    engineSha,
    idle: planRunStart == null ? null : early && prevDone != null ? Math.max(0, mins(prevDone, planRunStart) ?? 0) : mins(prevDone, planRunStart),
    write: mins(planRunStart, created),
    audit: mins(created, queued ?? start),
    auditRounds: reviews,
    queue: queued != null ? mins(Math.max(queued, from), start) : 0,
    work: mins(start, allPass),
    final: mins(allPass, done),
    finalCi: fin?.wall ?? null,
    total: mins(from, done),
    startToDone: mins(start, done),
    blocked: Math.round(blockedMin * 10) / 10,
    blocks,
    screenWarn: screenRedo,
    missed, missedMin: Math.round(missedMin * 10) / 10,
    situations: situations.length ? situations : ["clean"],
    lost: Math.round(stepRows.reduce((x, r) => x + (r.lost ?? 0), 0) * 10) / 10,
    steps: stepRows,
    created: issue.created_at,
    done: done != null ? new Date(done).toISOString() : null,
  };
}

/**
 * 병목 목록(12-13 전체 점검 10번 "병목 찾기"): 가운데값이 아니라 기준을 넘은 경우를 하나하나 모두 적는다.
 * 12-13에 가운데값만 보다가 퀀트 #489 수정 653분·검수 FAIL 뒤 CI 대기 같은 긴 곳을 놓쳤다.
 * 반환: [{ where, phase, min, why }] 긴 순서.
 */
export const BOTTLENECK_LIMITS = { impl: 30, afterPr: 60, waitAfterCi: 10, lost: 30, fixes: 2, denied: 3, audit: 30, queue: 30, final: 30, missedMin: 20, blocked: 1 };
export function bottleneckRows(plans, L = BOTTLENECK_LIMITS) {
  const out = [];
  for (const p of plans ?? []) {
    const at = `${p.repo ? short(p.repo) : "?"} #${p.number}`;
    const sit = (p.situations ?? []).filter((x) => x !== "clean").join(", ");
    const add = (where, phase, min, why) => out.push({ where, phase, min: Math.round((min ?? 0) * 10) / 10, why });
    if ((p.audit ?? 0) > L.audit) add(at, "감사", p.audit, `감사 ${p.auditRounds ?? 0}라운드`);
    if ((p.queue ?? 0) > L.queue) add(at, "차례 기다림", p.queue, "앞 계획이 끝나기를 기다림");
    if ((p.final ?? 0) > L.final) add(at, "마무리(최종 PR)", p.final, p.finalCi != null ? `최종 CI ${f(p.finalCi)}분` : "최종 PR 반영까지");
    if ((p.blocked ?? 0) >= L.blocked) add(at, "중단", p.blocked, `중단 ${p.blocks}번${sit ? ` [${sit}]` : ""}`);
    if ((p.missedMin ?? 0) > L.missedMin) add(at, "이벤트 놓침", p.missedMin, `순찰 보충 ${p.missed}번`);
    for (const r of p.steps ?? []) {
      const w = `${at} Step ${r.step}`;
      if ((r.impl ?? 0) > L.impl) add(w, "구현", r.impl, r.implBy === "codex" ? "Codex 구현" : "구현이 김");
      if ((r.waitAfterCi ?? 0) > L.waitAfterCi) add(w, "CI 끝난 뒤 대기", r.waitAfterCi, `검수 ${r.reviewer ?? "?"} 판정 기다림`);
      if ((r.lost ?? 0) > L.lost || (r.fixes ?? 0) >= L.fixes) add(w, "재수정", r.lost ?? 0, `수정 ${r.fixes}회${r.blocks ? `·중단 ${r.blocks}` : ""}`);
      else if ((r.afterPr ?? 0) > L.afterPr) add(w, "PR 뒤 통과까지", r.afterPr, r.ci != null ? `CI ${f(r.ci)}분` : "검수·CI");
      if ((r.denied ?? 0) >= L.denied) add(w, "막힌 명령", 0, `막힌 명령 ${r.denied}번`);
    }
  }
  return out.sort((a, b) => b.min - a.min);
}

export function bottleneckList(rows, cap = 30) {
  if (!rows.length) return "- 기준을 넘은 곳 없음";
  const lines = rows.slice(0, cap).map((r) => `- ${r.where} · ${r.phase}${r.min ? ` ${f(r.min)}분` : ""} — ${r.why}`);
  if (rows.length > cap) lines.push(`- 그 밖에 ${rows.length - cap}곳`);
  return lines.join("\n");
}

/** 체크 실행(github-actions만, 순찰 advance 제외) → { wall, end, screens, slowest }. */
export function ciWall(checkRuns) {
  const runs = (checkRuns ?? []).filter((r) => (r.app?.slug ?? "github-actions") === "github-actions" && r.started_at && r.completed_at && !/advance|orchestrat/i.test(r.name ?? ""));
  if (!runs.length) return null;
  const s = Math.min(...runs.map((r) => t(r.started_at)));
  const e = Math.max(...runs.map((r) => t(r.completed_at)));
  const slow = runs.reduce((a, r) => (t(r.completed_at) - t(r.started_at) > t(a.completed_at) - t(a.started_at) ? r : a));
  // 2.128.0: 화면 검사를 크기마다 나눈 저장소(ai-teaching screens-part (desktop)·(mobile) + 모으는 잡 screens)는 나눈 잡까지 한 덩어리로 잰다
  // — 모으는 잡만 보면 몇 초로 잡혀 화면 검사가 빨라진 것처럼 보인다.
  const scr = runs.filter((r) => r.name === "screens" || /^screens-part\b/.test(r.name ?? ""));
  const screens = scr.length ? mins(Math.min(...scr.map((r) => t(r.started_at))), Math.max(...scr.map((r) => t(r.completed_at)))) : null;
  return { wall: mins(s, e), end: e, screens, slowest: slow.name };
}

export function quantile(xs, q) {
  const v = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = (v.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return Math.round((v[lo] + (v[hi] - v[lo]) * (i - lo)) * 10) / 10;
}

export const COLS = [
  ["write", "계획 쓰기"], ["audit", "감사"], ["queue", "차례 기다림"], ["work", "스텝 전체"],
  ["impl", "스텝 구현"], ["ci", "스텝 검사(CI)"], ["waitAfterCi", "검사 뒤 판정·반영"], ["final", "마무리(최종 PR)"],
  ["total", "계획 전체"], ["lost", "실패로 날린 시간"], ["idle", "계획 사이 빈 시간"],
];

/** 계획 목록 → 저장소별 { n, cols: {key: {med, max, n}} } */
export function summarize(plans) {
  const by = {};
  for (const p of plans) (by[p.repo] ??= []).push(p);
  const out = {};
  for (const [repo, ps] of Object.entries(by)) {
    const stepVals = (k) => ps.flatMap((p) => p.steps.map((s) => s[k]));
    const planVals = (k) => ps.map((p) => p[k]);
    const cols = {};
    for (const [k] of COLS) {
      const xs = ["impl", "ci", "waitAfterCi"].includes(k) ? stepVals(k) : planVals(k);
      const v = xs.filter((x) => x != null);
      cols[k] = { med: quantile(v, 0.5), max: v.length ? Math.max(...v) : null, n: v.length };
    }
    out[repo] = {
      n: ps.length,
      steps: ps.reduce((x, p) => x + p.steps.length, 0),
      fixes: ps.reduce((x, p) => x + p.steps.reduce((y, s) => y + s.fixes, 0), 0),
      blocks: ps.reduce((x, p) => x + p.blocks, 0),
      lostSum: Math.round(ps.reduce((x, p) => x + (p.lost ?? 0), 0)),
      screens: quantile(stepVals("screens"), 0.5),
      slowest: ps.slice().sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0],
      cols,
    };
  }
  return out;
}

const short = (r) => String(r).split("/")[1];
const f = (x) => (x == null ? "–" : x >= 100 ? String(Math.round(x)) : String(x));

/** 사람용 표(한 줄 = 한 저장소, 칸 = 중간값 / 가장 느림). */
export function reportTable(sum, { since, until }) {
  const repos = Object.keys(sum);
  const head = `| 단계 (분, 중간값 / 가장 느림) | ${repos.map(short).join(" | ")} |\n|---|${repos.map(() => "---").join("|")}|`;
  const rows = COLS.map(([k, label]) => `| ${label} | ${repos.map((r) => { const c = sum[r].cols[k]; return c.n ? `${f(c.med)} / ${f(c.max)}` : "–"; }).join(" | ")} |`);
  const extra = [
    `| 계획 수 (스텝 수) | ${repos.map((r) => `${sum[r].n} (${sum[r].steps})`).join(" | ")} |`,
    `| 고치기 라운드·멈춤 | ${repos.map((r) => `${sum[r].fixes}회 · ${sum[r].blocks}번`).join(" | ")} |`,
    `| 화면 검사(screens) 중간값 | ${repos.map((r) => f(sum[r].screens)).join(" | ")} |`,
    `| 가장 느린 계획 | ${repos.map((r) => { const p = sum[r].slowest; return p ? `#${p.number} ${f(p.total)}분` : "–"; }).join(" | ")} |`,
  ];
  return [`기간: ${since} ~ ${until} (끝난 계획 기준)`, "", head, ...rows, ...extra].join("\n");
}

export const STEP_KINDS = [
  ["normal", "평소: Codex 검수, 고치기 없음", (s) => s.reviewer === "codex" && !s.fixes && !s.blocks && s.implBy !== "codex"],
  ["claudeReview", "Claude 대체 검수, 고치기 없음", (s) => s.reviewer === "claude" && !UNJUDGED.includes(s.recheckedFrom) && !s.fixes && !s.blocks && s.implBy !== "codex"],
  ["screenStep", "화면 시안(AI 검수 없음)", (s) => s.reviewer === "screen" && !s.fixes && !s.blocks],
  ["resumedMerged", "판정 없이 먼저 합쳐짐(재개·순찰 기록·모음, 최종 재검수)", (s) => UNJUDGED.includes(s.reviewer) || UNJUDGED.includes(s.recheckedFrom)],
  ["codexImpl", "Codex가 구현(Claude 못 씀)", (s) => s.implBy === "codex"],
  ["fix1", "고치기 1번", (s) => s.fixes === 1 && !s.blocks],
  ["fix2", "고치기 2번 이상", (s) => s.fixes >= 2 && !s.blocks],
  ["blocked", "멈춤(⛔) 포함", (s) => s.blocks > 0],
];

/** 상황별 표: 계획 단위(저장소 × 상황, '건수 · 중간값 / 가장 느림' 계획 전체 분) + 스텝 단위(스텝 종류별). */
export function situationSummary(plans) {
  const repos = [...new Set(plans.map((p) => p.repo))];
  const plan = {};
  for (const [k] of SITUATIONS) {
    plan[k] = {};
    for (const r of repos) {
      const xs = plans.filter((p) => p.repo === r && p.situations.includes(k)).map((p) => p.total).filter((x) => x != null);
      plan[k][r] = { n: xs.length, med: quantile(xs, 0.5), max: xs.length ? Math.max(...xs) : null };
    }
  }
  const step = {};
  for (const [k, , fn] of STEP_KINDS) {
    step[k] = {};
    for (const r of repos) {
      const ss = plans.filter((p) => p.repo === r).flatMap((p) => p.steps).filter(fn);
      const xs = ss.map((s) => s.total).filter((x) => x != null);
      step[k][r] = { n: xs.length, med: quantile(xs, 0.5), max: xs.length ? Math.max(...xs) : null, afterPr: quantile(ss.map((s) => s.afterPr), 0.5) };
    }
  }
  return { repos, plan, step };
}

export function situationTable(sit) {
  const { repos } = sit;
  const cell = (c) => (c.n ? `${c.n} · ${f(c.med)} / ${f(c.max)}` : "–");
  const h = (first) => `| ${first} | ${repos.map(short).join(" | ")} |\n|---|${repos.map(() => "---").join("|")}|`;
  const a = [h("상황 (계획 수 · 계획 전체 중간값 / 가장 느림, 분)"), ...SITUATIONS.map(([k, label]) => `| ${label} | ${repos.map((r) => cell(sit.plan[k][r])).join(" | ")} |`)];
  const b = [h("스텝 종류 (스텝 수 · 맡김→통과 중간값 / 가장 느림, 분)"), ...STEP_KINDS.map(([k, label]) => `| ${label} | ${repos.map((r) => cell(sit.step[k][r])).join(" | ")} |`)];
  return `${a.join("\n")}\n\n${b.join("\n")}`;
}

// ---- 토큰 (상황판 2.90.0). 사용자 12-12: "토큰 효율할수있는 방법도 진단할때 챙길 요소로 넣자".
// 엔진 워크플로가 Claude 실행마다 올리는 작은 아티팩트(scripts/orch/tokens.mjs artifactName)의 '이름'만 읽는다 — 로그를 받지 않음.
/**
 * 100만 토큰당 달러(API 값으로 환산한 비교용, 구독이라 실제 청구액 아님). 캐시 쓰기는 5분 보관(cw) = 입력의 1.25배, 1시간 보관(cw1h) = 2배.
 * 2.197.0 [버그]: 구독의 `claude -p`는 1시간 보관이 기본인데 5분 값으로 계산해 하루 합을 약 23% 적게 적었다(CLI 비용으로 거꾸로 계산해 확인).
 * 이제 엔진이 5분 보관을 쓰므로 새 하루 합은 옛 기록(5분 값)과 바로 비교된다. 옛 엔진에 고정된 채 돌던 계획만 잠깐 1시간 값으로 잡힌다.
 */
export const PRICE = {
  opus: { in: 4, out: 20, cr: 0.2, cw: 5, cw1h: 8 },
  sonnet: { in: 2, out: 10, cr: 0.1, cw: 2.5, cw1h: 4 },
  fable: { in: 8, out: 40, cr: 0.2, cw: 10, cw1h: 16 },
  haiku: { in: 0.1, out: 0.5, cr: 0.01, cw: 0.125, cw1h: 0.2 },
};
/** 경고 기준. docs/pm/rules.md '토큰 효율' 줄과 같은 값. */
export const TOKEN_WARN = { runCost: 2, cacheRead: 2_500_000, fixRounds: 3, dayRatio: 1.5 };

/** orch-tokens_<역할>_<모델묶음>_<입력>_<출력>_<캐시읽기>_<캐시쓰기>_<턴>_<초>_<job>_<시도>[_w1h<1시간 몫>] → 기록, 아니면 null. 옛 기록(w1h 없음)은 전부 1시간 보관. */
export function parseTokenArtifact(name) {
  const m = /^orch-tokens_([\w-]+?)_(opus|sonnet|fable|haiku|other)_(\d+)_(\d+)_(\d+)_(\d+)_(\d+)_(\d+)_([\w-]+)_(\d+)(?:_w1h(\d+))?$/.exec(String(name ?? ""));
  if (!m) return null;
  const [, role, fam, ...rest] = m;
  const [input, output, cacheRead, cacheWrite, turns, seconds] = rest.slice(0, 6).map(Number);
  return { role, fam, input, output, cacheRead, cacheWrite, cacheWrite1h: rest[8] === undefined ? cacheWrite : Math.min(+rest[8], cacheWrite), turns, seconds, job: rest[6], attempt: +rest[7] };
}

export function tokenCost(r) {
  const p = PRICE[r.fam] ?? PRICE.opus;
  const w1h = r.cacheWrite1h ?? r.cacheWrite;
  return Math.round(((r.input * p.in + r.output * p.out + r.cacheRead * p.cr + (r.cacheWrite - w1h) * p.cw + w1h * p.cw1h) / 1e6) * 100) / 100;
}

/** 한 저장소의 기간 안 토큰 기록. 아티팩트 목록은 새것부터라 기간보다 오래된 것이 나오면 멈춘다(최대 30쪽 — 놓친 날을 3일까지 채우므로). 다 못 읽으면 실패로 알려 모자란 합을 평소 값으로 쌓지 않는다. */
export async function collectTokens(gh, repo, sinceMs, untilMs) {
  const out = [];
  for (let page = 1; page <= 30; page++) {
    const data = await gh.get(`/repos/${repo}/actions/artifacts?per_page=100&page=${page}`, { allow404: true });
    const items = data?.artifacts ?? [];
    let older = false;
    for (const a of items) {
      const at = t(a.created_at);
      if (at < sinceMs) { older = true; continue; }
      if (at >= untilMs) continue;
      const r = parseTokenArtifact(a.name);
      if (r) out.push({ ...r, repo, run: a.workflow_run?.id ?? null, at: a.created_at, cost: tokenCost(r) });
    }
    if (older || items.length < 100) return out;
  }
  throw new Error("토큰 기록이 3000개를 넘어 기간 앞쪽을 못 읽음");
}

/** 저장소 × 역할 × 모델 묶음 → { n, cost, input, output, cacheRead, cacheWrite }, 큰 실행 경고. */
export function tokenSummary(recs, plans = []) {
  const rows = {};
  let total = 0;
  for (const r of recs) {
    const k = `${short(r.repo)}|${r.role}|${r.fam}`;
    const x = (rows[k] ??= { repo: short(r.repo), role: r.role, fam: r.fam, n: 0, cost: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    x.n++; x.cost += r.cost; total += r.cost;
    for (const f2 of ["input", "output", "cacheRead", "cacheWrite"]) x[f2] += r[f2];
  }
  const list = Object.values(rows).map((x) => ({ ...x, cost: Math.round(x.cost * 100) / 100 })).sort((a, b) => b.cost - a.cost);
  const big = recs.filter((r) => r.cost >= TOKEN_WARN.runCost || r.cacheRead >= TOKEN_WARN.cacheRead).sort((a, b) => b.cost - a.cost);
  const fixHeavy = plans.flatMap((p) => p.steps.filter((s) => s.fixes >= TOKEN_WARN.fixRounds).map((s) => ({ repo: short(p.repo), number: p.number, step: s.step, fixes: s.fixes })));
  const opusImpl = recs.filter((r) => r.role === "step-impl");
  return {
    total: Math.round(total * 100) / 100,
    runs: recs.length,
    rows: list,
    big,
    fixHeavy,
    implOpusShare: opusImpl.length ? Math.round((opusImpl.filter((r) => r.fam === "opus").length / opusImpl.length) * 100) : null,
  };
}

/** 앞 [speed] 댓글들의 토큰 합 중간값과 비교해 오늘이 1.5배를 넘으면 경고 한 줄. */
export function dayWarning(total, prevTotals) {
  const med = quantile(prevTotals, 0.5);
  if (med == null || med <= 0 || total <= med * TOKEN_WARN.dayRatio) return null;
  return `⚠️ 오늘 토큰 사용이 평소(앞 기록 중간값 $${med})의 ${Math.round((total / med) * 10) / 10}배예요.`;
}

export function tokenTable(ts, warn = null) {
  if (!ts.runs && !ts.partial) return "- 토큰: 이 기간 기록 없음(엔진 2.90.0부터 쌓임)";
  const head = "| 저장소 | 역할 | 모델 | 실행 | 환산 $ | 캐시 읽기 |\n|---|---|---|---|---|---|";
  const rows = ts.rows.slice(0, 15).map((r) => `| ${r.repo} | ${r.role} | ${r.fam} | ${r.n} | ${r.cost} | ${Math.round(r.cacheRead / 1000)}k |`);
  const lines = [`합계 환산 $${ts.total} (실행 ${ts.runs}번, API 값으로 바꾼 비교용)${ts.implOpusShare != null ? ` · 구현 중 Opus ${ts.implOpusShare}%` : ""}`];
  if (warn) lines.push(warn);
  if (ts.partial) lines.push("⚠️ 못 읽은 저장소가 있어 실제보다 적어요(평소 값에는 안 넣음).");
  if (ts.big.length) lines.push(`⚠️ 한 번에 많이 쓴 실행 ${ts.big.length}개(≥$${TOKEN_WARN.runCost} 또는 캐시 읽기 ≥${TOKEN_WARN.cacheRead / 1e6}M): ${ts.big.slice(0, 5).map((r) => `${short(r.repo)} ${r.role}/${r.fam} $${r.cost}${r.run ? ` (실행 ${r.run})` : ""}`).join(", ")}`);
  if (ts.fixHeavy.length) lines.push(`⚠️ 고치기 ${TOKEN_WARN.fixRounds}번 이상 스텝: ${ts.fixHeavy.map((x) => `${x.repo} #${x.number} Step ${x.step}(${x.fixes}번)`).join(", ")}`);
  return `${lines.join("\n")}\n\n${head}\n${rows.join("\n")}`;
}

/**
 * 앞 댓글의 기계용 JSON에서 토큰 합(tokens.total)만.
 * 2.180.0 [버그]: 기록이 하나도 없던 날(실행 0번·합 0 — 엔진 일시정지·기록 못 읽음)은 '평소'가 아니라 빼고 센다.
 * 전에는 0인 날이 중간값을 끌어내려(12-14~18 일시정지 5일) 12-22에 '평소($0.7)의 190배' 같은 거짓 경고가 떴다.
 */
export function prevTokenTotals(comments) {
  return (comments ?? []).map((c) => readMarker(c.body, "speed")?.tokens ?? null)
    .filter((tk) => tk != null && typeof tk.total === "number" && tk.total > 0 && !(tk.runs === 0) && !tk.partial)
    .map((tk) => tk.total);
}

/** 날마다 쌓는 댓글: 표 + 기계용 한 줄(다음에 같은 방법으로 비교). */
export function dailyComment(sum, plans, range, canary = [], tokens = null, warn = null, missed = []) {
  const sit = situationSummary(plans);
  const data = { v: 3, tokens: tokens ? { total: tokens.total, runs: tokens.runs, implOpusShare: tokens.implOpusShare, ...(tokens.partial ? { partial: true } : {}), rows: tokens.rows.map((r) => [r.repo, r.role, r.fam, r.n, r.cost]) } : null, situations: Object.fromEntries(Object.entries(sit.plan).map(([k, by]) => [k, Object.fromEntries(Object.entries(by).map(([r, c]) => [short(r), [c.n, c.med, c.max]]))])), stepKinds: Object.fromEntries(Object.entries(sit.step).map(([k, by]) => [k, Object.fromEntries(Object.entries(by).map(([r, c]) => [short(r), [c.n, c.med, c.max]]))])), since: range.since, until: range.until, repos: Object.fromEntries(Object.entries(sum).map(([r, s]) => [r, { n: s.n, steps: s.steps, fixes: s.fixes, blocks: s.blocks, lostSum: s.lostSum, cols: Object.fromEntries(Object.entries(s.cols).map(([k, c]) => [k, [c.med, c.max, c.n]])) }])) };
  const list = plans.map((p) => `- ${short(p.repo)} #${p.number}: 전체 ${f(p.total)}분 (계획쓰기 ${f(p.write)} · 감사 ${f(p.audit)}${p.queue ? ` · 차례 ${f(p.queue)}` : ""} · 스텝 ${f(p.work)} · 마무리 ${f(p.final)}${p.lost ? ` · 날림 ${f(p.lost)}` : ""}) [${p.situations.join(", ")}]`).join("\n");
  return `${writeMarker("speed", data)}\n### ⏱ 단계별 시간 ${speedTitleDay(range.until)}\n\n${missed.length ? `⚠️ 못 읽은 저장소가 있어 실제보다 적어요: ${missed.map(short).join(", ")}\n\n` : ""}${reportTable(sum, range)}\n\n#### 상황별 (기준: docs/pm/rules.md '속도 상황 기준')\n\n${situationTable(sit)}\n\n${canaryLine(canary)}\n\n#### 토큰 (기준: docs/pm/rules.md '토큰 효율')\n\n${tokens ? tokenTable(tokens, warn) : "- 토큰: 읽지 못함"}\n\n#### 병목 목록 (기준을 넘은 곳 모두, 긴 순서)\n\n${bottleneckList(bottleneckRows(plans))}\n\n<details><summary>계획별</summary>\n\n${list || "- 이 기간에 끝난 계획 없음"}\n</details>`;
}

/** 한 저장소의 기간 안 끝난 계획을 읽어 단계 시간으로. gh: client 같은 꼴({ all, get }). */
export async function collectRepo(gh, repo, sinceMs, untilMs) {
  const issues = (await gh.all(`/repos/${repo}/issues?labels=${encodeURIComponent("orch:done")}&state=closed&sort=updated&direction=desc&since=${encodeURIComponent(new Date(sinceMs - 7 * 86400_000).toISOString())}`))
    .filter((i) => !i.pull_request);
  const doneIn = issues.filter((i) => t(i.closed_at) >= sinceMs && t(i.closed_at) < untilMs).sort((a, b) => t(a.created_at) - t(b.created_at));
  if (!doneIn.length) return [];
  const created = encodeURIComponent(`>=${new Date(sinceMs - 2 * 86400_000).toISOString()}`);
  let planRuns = [];
  try { planRuns = await gh.all(`/repos/${repo}/actions/workflows/plan-next.yml/runs?created=${created}`); } catch (e) { if (e.status !== 404) throw e; }
  const closedSorted = issues.map((i) => t(i.closed_at)).sort((a, b) => a - b);
  const prCache = {};
  const ciOf = async (num) => {
    if (prCache[num] !== undefined) return prCache[num];
    const pr = await gh.get(`/repos/${repo}/pulls/${num}`, { allow404: true });
    const runs = pr ? await gh.all(`/repos/${repo}/commits/${pr.head.sha}/check-runs`) : [];
    const w = ciWall(runs);
    const denied = pr ? deniedCount([pr.body]).total : 0;
    return (prCache[num] = w ? { ...w, denied } : denied ? { denied } : null);
  };
  const out = [];
  for (const issue of doneIn) {
    const comments = await gh.all(`/repos/${repo}/issues/${issue.number}/comments`);
    const st = readPlanState(issue.body) ?? {};
    const ci = {};
    for (const num of [...Object.values(st.passed ?? {}), st.finalPr].filter(Boolean)) ci[num] = await ciOf(num);
    const c0 = t(issue.created_at);
    const run = planRuns.filter((r) => t(r.run_started_at ?? r.created_at) <= c0 && t(r.updated_at) >= c0 - 30_000)
      .sort((a, b) => t(b.run_started_at ?? b.created_at) - t(a.run_started_at ?? a.created_at))[0];
    const runStart = run ? t(run.run_started_at ?? run.created_at) : null;
    // 2.221.0: 미리 쓴 계획은 쓰기 시작 때 앞 계획이 아직 열려 있다 — '그 전에 닫힌 마지막 계획'은 앞앞 계획이라, after에 적힌 계획이 끝난 때를 본다.
    const p = parsePlan(issue.body), early = p.ok && prewritten(issue, p.plan);
    const ends = early ? p.plan.after.map((n) => t(issues.find((i) => i.number === n)?.closed_at)).filter(Number.isFinite) : [];
    const before = runStart != null ? closedSorted.filter((x) => x <= runStart).at(-1) ?? null : null;
    const prevDone = !early ? before : ends.length === p.plan.after.length ? Math.max(...ends, before ?? 0) : null;   // after의 계획을 못 찾으면 비움
    const reviews = previousReviews(comments).length;   // 2.157.0 Actions 봇 감사 기록만(판정과 같은 기준)
    out.push(planTimeline({ issue: { ...issue, repo }, comments, planRunStart: runStart, prevDone, early, ci, reviews }));
  }
  return out;
}

/**
 * 엔진 승격 기다림(허브만). 시험장 계획 제목 '엔진 카나리 <sha7>'마다:
 *   허브 main 반영(그 커밋 시각) → 시험장 계획 생성 = 시험 시작 대기, 시험장 계획 생성 → 끝 = 시험,
 *   시험장 끝 → 그 뒤 첫 성공한 canary.yml 실행 끝 = 승격 대기(그때 engine-stable이 옮겨짐). 분.
 */
export function canaryRows(sandboxIssues, commitAt, canaryRuns) {
  const ok = (canaryRuns ?? []).filter((r) => r.conclusion === "success").map((r) => ({ s: t(r.run_started_at ?? r.created_at), e: t(r.updated_at) })).sort((a, b) => a.s - b.s);
  return (sandboxIssues ?? []).map((i) => {
    const sha = /엔진 카나리 ([0-9a-f]{7,40})/.exec(i.title ?? "")?.[1];
    if (!sha) return null;
    const c = t(i.created_at), d = t(i.closed_at), m = commitAt[sha] ?? null;
    const promo = d != null ? ok.find((r) => r.s >= d) : null;
    return { sha, toStart: mins(m, c), test: mins(c, d), toPromote: promo ? mins(d, promo.e) : null, total: promo ? mins(m, promo.e) : null };
  }).filter(Boolean);
}

export function canaryLine(rows) {
  if (!rows) return "- 엔진 승격: 읽지 못함";   // 2.219.0: '없음'과 구분
  if (!rows.length) return "- 엔진 승격: 이 기간에 시험한 엔진 없음";
  const q = (k) => `${f(quantile(rows.map((r) => r[k]), 0.5))} / ${f(Math.max(...rows.map((r) => r[k]).filter((x) => x != null)))}`;
  return `- 엔진 승격 ${rows.length}번 (중간값 / 가장 느림, 분): 허브 반영→시험 시작 ${q("toStart")}, 시험장 계획 ${q("test")}, 시험 끝→승격 ${q("toPromote")}, 전체 ${q("total")}`;
}

export async function collectCanary(gh, hubRepo, sandboxRepo, sinceMs, untilMs) {
  const iss = (await gh.all(`/repos/${sandboxRepo}/issues?labels=${encodeURIComponent("orch:done")}&state=closed&sort=updated&direction=desc&since=${encodeURIComponent(new Date(sinceMs).toISOString())}`))
    .filter((i) => !i.pull_request && t(i.closed_at) >= sinceMs && t(i.closed_at) < untilMs);
  const commitAt = {};
  for (const i of iss) {
    const sha = /엔진 카나리 ([0-9a-f]{7,40})/.exec(i.title ?? "")?.[1];
    if (!sha || commitAt[sha]) continue;
    const c = await gh.get(`/repos/${hubRepo}/commits/${sha}`, { allow404: true });
    commitAt[sha] = c ? t(c.commit?.committer?.date) : null;
  }
  let runs = [];
  try { runs = await gh.all(`/repos/${hubRepo}/actions/workflows/canary.yml/runs?created=${encodeURIComponent(`>=${new Date(sinceMs).toISOString()}`)}`); } catch (e) { if (e.status !== 404) throw e; }
  return canaryRows(iss, commitAt, runs);
}

/** 열린 [speed] Issue의 최근 댓글(최대 30개). */
export async function previousComments(gh, hubRepo) {
  const issue = (await gh.all(`/repos/${hubRepo}/issues?labels=${encodeURIComponent(SPEED_LABEL)}&state=open`)).find((i) => !i.pull_request);
  return issue ? (await gh.all(`/repos/${hubRepo}/issues/${issue.number}/comments`)).filter(byEngine).slice(-30) : [];
}
/** 이 기록은 워크플로 토큰(github-actions)만 쓴다. 공개 저장소라 누구나 같은 모양의 댓글을 달 수 있어 그 밖의 글은 기록으로 치지 않는다. */
const byEngine = (c) => isActionsBot(c?.user);

export { kstDay };   // 2.159.0: iso-time.mjs 것을 예전 이름 그대로 내보냄
/** 2.98.0 기록 제목 날짜 = 한국 날짜. range.until은 UTC "YYYY-MM-DDTHH:MM"이라 08시 기록이 전날로 찍혔다(12-13 기록이 "12-12"). */
export const speedTitleDay = (untilUtc) => kstDay(Date.parse(`${String(untilUtc).slice(0, 16)}:00Z`));

/** 하루 한 번만: 건강검진은 매일 cron 말고도 keeper가 3시간마다 부른다. KST 08시 전이거나 오늘(KST) 기록이 이미 있으면 건너뜀. */
export function shouldPublish(comments, nowMs, day = kstDay(nowMs)) {
  if (day === kstDay(nowMs) && kstHour(nowMs) < KST_DAY_START_HOUR) return false;
  return !(comments ?? []).some((c) => recordDay(c) === day);
}
/** 속도 기록 댓글이 맡은 날(제목의 날짜, 없으면 올린 날). 속도 기록이 아니면 null. */
function recordDay(c) {
  if (!(c?.body ?? "").startsWith(SPEED_MARK)) return null;
  return /단계별 시간 (\d{4}-\d{2}-\d{2})/.exec(c.body)?.[1] ?? kstDay(t(c.created_at));
}

/** 놓친 날은 이만큼까지만 거슬러 쓴다. */
export const SPEED_CATCH_UP = 3;
/**
 * 2.204.0: 이제 쓸 기록들의 창 [{ day, since, until }](오래된 것부터). 하루 = 한국 시간 08시부터 다음 날 08시까지로 고정한다.
 * 전에는 '도는 때부터 24시간 앞'이라, 08:02에 돌고 다음 날 11:26에 돌면 3시간 24분이 빠지고 그 반대면 두 번 세졌다(12-19~21 기록).
 * 마지막 기록 뒤로 빠진 날이 있으면 그 날 것도 따로 쓴다(최대 SPEED_CATCH_UP). 기록이 하나도 없으면 오늘 것만.
 */
export function dueWindows(comments, nowMs) {
  const DAY = 86400_000;
  const end = (day) => Date.parse(`${day}T${String(KST_DAY_START_HOUR).padStart(2, "0")}:00:00+09:00`);
  let last = end(kstDay(nowMs));
  if (last > nowMs) last -= DAY;
  const done = (comments ?? []).map(recordDay).filter((d) => d && d <= kstDay(nowMs)).sort().at(-1) ?? null;   // 앞날로 적힌 것은 버림(기록이 영영 멈추지 않게)
  const out = [];
  for (let i = 0; i < SPEED_CATCH_UP; i++) {
    const until = last - i * DAY, day = kstDay(until);
    if (done ? day <= done : i > 0) break;
    out.unshift({ day, since: until - DAY, until });
  }
  return out;
}

export async function publishDaily(gh, hubRepo, body, log = console.log, nowMs = Date.now(), day = kstDay(nowMs)) {
  const list = (await gh.all(`/repos/${hubRepo}/issues?labels=${encodeURIComponent(SPEED_LABEL)}&state=all`)).filter((i) => !i.pull_request);
  let issue = list.find((i) => i.state === "open") ?? null;
  const prev = issue ? (await gh.all(`/repos/${hubRepo}/issues/${issue.number}/comments`)).filter(byEngine).slice(-10) : [];
  if (!shouldPublish(prev, nowMs, day)) {
    log(`speed: ${day} 기록이 이미 있거나 08시 전이라 건너뜀`);
    return null;
  }
  if (!issue) {
    try { await gh.post(`/repos/${hubRepo}/labels`, { name: SPEED_LABEL, color: "c5def5", description: "단계별 속도 기록 (자동, 매일)" }); } catch (e) { if (e.status !== 422) throw e; }
    issue = await gh.post(`/repos/${hubRepo}/issues`, { title: "[speed] 단계별 속도 기록", body: "건강검진이 매일 한 번, 하루(한국 시간 08시부터 08시까지)에 끝난 계획의 단계별 시간을 댓글로 쌓아요. 방법·기준치: docs/pm/speed.md", labels: [SPEED_LABEL] });
  }
  await gh.post(`/repos/${hubRepo}/issues/${issue.number}/comments`, { body });
  log(`speed: #${issue.number}에 기록`);
  return issue.number;
}

async function main() {
  const env = process.env;
  const hubRepo = env.GITHUB_REPOSITORY;
  const gh = client(env.GITHUB_TOKEN, hubRepo);
  const reg = JSON.parse(fs.readFileSync("docs/projects.json", "utf8"));
  const repos = [...new Set([...(reg.projects ?? []).map((p) => p.repo), reg.engine?.canaryRepo].filter(Boolean))];
  const now = Date.now();
  // 직접 볼 때(SPEED_DRY=1 또는 SPEED_HOURS)는 지금까지의 N시간, 매일 기록은 고정된 하루들. 쓸 날이 없으면 아무것도 읽지 않는다.
  const manual = env.SPEED_DRY === "1" || env.SPEED_HOURS;
  const windows = manual ? [{ day: kstDay(now), since: now - Number(env.SPEED_HOURS ?? 24) * 3600_000, until: now }] : dueWindows(await previousComments(gh, hubRepo), now);
  if (!windows.length) console.log("speed: 새로 쓸 날이 없음");
  for (const w of windows) await recordWindow({ env, gh, hubRepo, reg, repos, ...w });
}

export async function recordWindow({ env, gh, hubRepo, reg, repos, day, since, until }) {
  const plans = [], missed = [];
  for (const r of repos.filter((x) => x !== reg.engine?.canaryRepo)) {   // 시험장 계획은 표에 넣지 않으므로 읽지 않는다(엔진 승격은 아래에서 따로)
    try { plans.push(...await collectRepo(gh, r, since, until)); }
    catch (e) { missed.push(r); console.log(`::warning::speed: ${r} 읽기 실패 (${e.status ?? e.message})`); }
  }
  const range = { since: new Date(since).toISOString().slice(0, 16), until: new Date(until).toISOString().slice(0, 16) };
  let canary = [];
  if (reg.engine?.canaryRepo) { try { canary = await collectCanary(gh, hubRepo, reg.engine.canaryRepo, since, until); } catch (e) { canary = null; console.log(`::warning::speed: 엔진 승격 읽기 실패 (${e.status ?? e.message})`); } }
  const real = plans;
  const recs = [];
  let tokensOk = true;
  for (const r of [...repos.filter((x) => x !== reg.engine?.canaryRepo), hubRepo].filter((x, i, a) => a.indexOf(x) === i)) {
    try { recs.push(...await collectTokens(gh, r, since, until)); }
    catch (e) { tokensOk = false; console.log(`::warning::speed: ${r} 토큰 기록 읽기 실패 (${e.status ?? e.message})`); }
  }
  const tokens = tokensOk || recs.length ? tokenSummary(recs, real) : null;
  if (tokens && !tokensOk) tokens.partial = true;   // 못 읽은 저장소가 있음: 표에 적고, 다음 날들의 평소 값에서 뺀다
  let warn = null;
  if (tokens) { try { warn = dayWarning(tokens.total, prevTokenTotals(await previousComments(gh, hubRepo))); } catch (e) { console.log(`::warning::speed: 앞 기록 읽기 실패 (${e.status ?? e.message})`); } }
  const body = dailyComment(summarize(real), real, range, canary, tokens, warn, missed);
  console.log(body);
  if (env.SPEED_DRY !== "1") await publishDaily(gh, hubRepo, body, console.log, Date.now(), day);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e); process.exit(1); });
