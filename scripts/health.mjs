// 매일 건강검진 (허브 전용, 상황판 2.47.0). health.yml이 부른다(지킴이가 3시간마다·아침 08시 첫 깨우기(2.80.0), 매일 08:29 KST cron이 받침, 2.193.0 PM '사람 판단 필요' 결론 직후 repository_dispatch orch-health).
// 2026-12-11 진단: 순찰이 하루 1~3번만 돌고 계획 10개가 같은 이유로 멈췄는데, 주 1회 회고 말고는 아무도 몰랐다.
// 그래서 등록된 모든 저장소를 짧게 본다(읽기만, AI 안 씀):
//   - 열린 알림 Issue(orch:alert 같은 이유 반복 멈춤 · orch:setup 빠진 설정 · orch:token 토큰 문제) → 빨강
//   - 지난 24시간 순찰 횟수(orchestrator.yml, 새 엔진은 orch.yml의 정기 실행·지킴이 호출) — 기대 72회, 절반 미만이면 빨강
//     2.204.0: 지난 24시간에 일시정지가 있었으면(지킴이 기록, pause-log.mjs) 그 시간은 빼고 센다 — 막 풀었을 때 거짓 빨강으로 부르지 않음
//   - 3시간 넘게 사람 판단을 기다리는 계획(orch:blocked) → 빨강(주인 멘션, 2.96.0 — 전엔 24시간 넘어야 노랑, 멘션 없음).
//     2.193.0: PM이 '사람 판단 필요'로 결론 냈거나·PM 자동 재개 3번을 다 썼거나·처음부터 사람 몫인 중단(최종 PR·지워진 통합 브랜치·시작이 하루 세 번 끊김·계획 형식 문제·합치기 전에 사용자에게 물음)은
//     3시간을 기다리지 않고 빨강. 사람이 이미 재개한 계획(orch:wait 차례 대기·orch:go를 붙였는데 아직 시작 전)과 PM이 이번 중단을 막 자동 재개한 계획은 빼고.
//     pm-unblock은 '사람 판단 필요' 결론 직후 repository_dispatch orch-health로 이 점검을 부름.
//     2.196.0: 처음부터 사람 몫인 중단은 멈추는 순간(main.mjs block), 자동 재개를 다 쓴 중단은 pm-unblock이 건너뛰면서 부름(호출이 실패하면 다음 정기 점검이 알림)
//   - 2.204.0: main의 마지막 자동 검사(ci.yml)가 실패한 채 3시간 넘음 → 빨강(그 전엔 노랑)
//   - 2.219.0: Codex 로그인이 풀림(사용량 기록이 본 것) → 빨강, 그 기록을 못 읽으면 노랑. ORCH_CODEX를 끈 동안은 안 봄
//   - 지난 24시간 실행 실패(failure·startup_failure·timed_out) 3건 이상 → 노랑
//     단 PR이 그 실패 뒤에 모두 닫힌(합쳐진 것 포함) 갈래의 실패는 '아직 실패'로 세지 않고 3건 이상이면 참고 줄(ℹ️)로만 — 열린 PR·확인 못 한 것은 그대로 실패
//   - 허브: 순찰 지킴이(keeper.yml)가 돌거나 기다리는 중이 아니면 빨강(일시정지 중이면 노랑)
//   - 프로젝트 엔진 호출 파일이 허브 것(sync-engine이 쓸 글자)과 다르면 노랑(새 엔진 프로젝트는 호출 파일이 orch.yml 하나라 안 봄) — 새 트리거·권한이 그 저장소에 안 닿음
// 결과는 허브의 [health] Issue 하나(라벨 orch:health)에 쓰고, 빨강이 새로 생기거나 빨강인 채 하루가 지나면
// 그 Issue에 주인 멘션 댓글을 단다(GITHUB_TOKEN이라 알림이 감). 초록이 되면 그렇게 적고 Issue를 닫는다.
// 시각(실행·PR·댓글)은 isoTime 한 함수로만 읽는다(2.144.6): 시간대가 붙은 ISO 8601 문자열이고 실제 있는 날짜일 때만 유효, 그 밖은 깨진 시각.
//   node scripts/health.mjs
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { client, RUN_ACTIVE } from "./orch/github.mjs";
import { projectCaller, usesNext } from "./engine-callers.mjs";
import { envViolations } from "./orch/doc-sync.mjs";
import { runState, blockedMinutes, labelNames, readState as runStateOf, HUMAN_BLOCK_KINDS, isWaitingRun, LABELS, waitingScreenOnly, pmWaiting, readSwitches } from "./orch/core.mjs";
import { humanReason, MAX_AUTO_RESUMES } from "./orch/pm-unblock.mjs";
import { SCREEN_OK, SCREEN_REVIEW, SCREEN_ONLY_MARK } from "./orch/screen-gate.mjs";
import { isoTime, kstDay, kstHour, kst, KST_DAY_START_HOUR } from "./orch/iso-time.mjs";
import { pauseSpans, patrolLow, inPause } from "./orch/pause-log.mjs";
import { writeMarker, readMarker } from "./orch/markers.mjs";   // 2.159.0 표식 한 곳
import { STEP_PR_RE } from "./orch/tool-usage.mjs"; export { STEP_PR_RE };
import { SETUP_LABEL } from "./orch/setup-check.mjs";

export const HEALTH_LABEL = "orch:health";
export const ALERT_LABELS = ["orch:alert", SETUP_LABEL, "orch:token"];
// 2.88.0: 지킴이(keeper.mjs reportDrift)가 호출 파일 차이를 허브 [설정] Issue로 알리는 표시. keeper가 이 값을 가져다 쓴다(한 곳에서만 정의).
export const DRIFT_MARK = "<!-- orch-caller-drift:v1 -->";
export const PATROL_PER_DAY = 72;
export const PATROL_LOW_RATIO = 0.5;
export const MAIN_CI_RUNS = 100;   // 한 번에 읽는 main CI 실행 수(요청 하나). 취소된 실행이 많아도 마지막 판정이 보이게
export const RECENT_H = 6;   // 회복 판단 창
const RECENT_PER = (PATROL_PER_DAY * RECENT_H) / 24;
export const FAIL_WARN = 3;
export const FIX_CHECK_MAX = 40;   // 2.54.0: 실패 묶음마다 '그 뒤 다시 성공했나'를 묻는 최대 횟수(넘는 묶음은 아직 실패로 셈)
const DAY = 24 * 3600 * 1000;
/** 순찰을 부르는 이벤트. */
export const PATROL_EVENTS = ["schedule", "repository_dispatch"];
/** 옛 엔진 orchestrator.yml, 새 엔진 orch.yml. 둘 다 물어 옮기는 날에도 맞게 센다(없는 파일은 404 = 빈 목록). */
export const PATROL_FILES = ["orchestrator.yml", "orch.yml"];
export const isPatrol = (r) => /(^|\/)orch(estrator)?\.yml$/.test(r?.path ?? "") && PATROL_EVENTS.includes(r?.event);
export const FAILS = ["failure", "startup_failure", "timed_out"];
// 2.88.0: info는 상태를 올리지 않는 참고 줄(아이콘만 다름).
const RANK = { info: 0, green: 0, yellow: 1, red: 2 };
const ICON = { info: "ℹ️", green: "🟢", yellow: "🟡", red: "🔴" };
// 2.88.0에서 지난 24시간 스텝 PR·댓글의 '권한에 막힌 호출'(tools.mjs) 세기를 도입했다. 2.94.0 사람 결정(12-12)으로 읽기·출력 명령 7개를 허용 목록에 더했다.
// 허용 목록을 더 넓힐지는 앞으로도 사람이 기록을 보고 정한다. 하루 이 수 이상이면 🟡(AI가 막힐 때마다 한 턴을 버림 — PM이 허용 목록을 넓힐지 제안), 그 아래는 참고 줄만.
export const DENIED_WARN = 10;
/** 2.96.0: 멈춘 계획을 사람에게 알리는 시각(시간). PM 자동 재개는 멈춘 뒤 30분 안(parkMin)에 끝나므로 그 뒤는 사람 몫. 점검 간격(3시간)과 같게. */
export const WAIT_TELL_H = 3;
/** 2.193.0: 사람 몫인 중단 종류(reconcile HUMAN_BLOCK_KINDS)마다 알림에 적는 이유. 새 종류가 생기면 여기에도 넣는다(health.test가 목록과 맞는지 확인). */
export const HUMAN_KIND_WHY = { final: "최종 PR 문제(사람 판단)", branch: "지워진 통합 브랜치(사람 판단)", plan: "계획 형식 문제(사람 판단)", start: "시작이 세 번 끊김(사람 판단)", ask: "합치기 전에 사용자에게 물음(두 가지로 읽히거나 위험한 일)" };
/** 2.193.0: 사람 몫이 처음부터 분명한 중단 종류(최종 PR 문제·지워진 통합 브랜치·시작이 하루 세 번 끊김·계획 형식 문제·합치기 전에 사용자에게 물음)면 그 이유, 아니면 null. PM 결론은 댓글을 읽어야 해 checkRepo가 본다. */
export function humanNow(issue) {
  const st = runStateOf(issue?.body, issue?.number);
  return st && HUMAN_BLOCK_KINDS.includes(st.blockKind) ? (HUMAN_KIND_WHY[st.blockKind] ?? "사람 판단") : null;
}
// 2.152.0: 시각 읽기는 scripts/orch/iso-time.mjs 한 곳(deploy-verify.mjs도 같은 함수). canary·health.test가 여기서 가져가므로 그대로 내보낸다.
export { isoTime };

export { kstDay };   // 2.159.0: 한국 날짜는 iso-time.mjs 한 곳(health.test가 여기서 가져감)

/** 한 저장소의 읽은 값 → { level, items[] }. 숫자만 보고 정한다. */
export function judgeRepo({ repo, alerts = [], patrol = null, patrolRecent = null, patrolPause = null, paused = false, blocked = [], screenAsks = [], fails = [], fixed = 0, ended = [], keeper = null, drift = [], unusedEnv = [], denied = null, mainCi = null, error = null }) {
  const items = [];
  const add = (level, text, key) => items.push({ level, text, ...(key ? { key } : {}) });
  if (error) add("yellow", `읽기 실패(${error}) — 다음 점검 때 다시 봄`);
  for (const a of alerts) add("red", `열린 알림: [${a.title}](${a.url})`, `alert:${repo}:${a.url}`);
  if (patrol != null && patrol < PATROL_PER_DAY * PATROL_LOW_RATIO) {
    // 일시정지 중엔 지킴이가 쉬어 순찰이 적은 게 정상 → 🟡(멘션 없음). 최근 6시간이 절반 이상 돌면 회복 중(일시정지 해제 직후·지나간 장애) → 🟡.
    // 2.204.0: 지금은 풀렸어도 지난 24시간에 일시정지가 있었으면 켜져 있던 시간만큼만 기대하고 센다 — 넉넉하면 아무 말도 안 함.
    if (paused) add("yellow", `일시정지 중이라 순찰이 적음 (지난 24시간 ${patrol}/${PATROL_PER_DAY}회)`);
    else if (patrolPause?.paused && !patrolPause.low) { /* 켜져 있던 시간만큼은 돌았음 */ }
    else if (patrolRecent != null && patrolRecent >= RECENT_PER * PATROL_LOW_RATIO) add("yellow", `지난 24시간 순찰 ${patrol}/${PATROL_PER_DAY}회로 적었지만 최근 ${RECENT_H}시간은 ${patrolRecent}/${RECENT_PER}회 — 회복 중`);
    else if (patrolPause?.paused) add("red", `일시정지를 뺀 ${patrolPause.activeH}시간 순찰 ${patrolPause.n ?? patrol}/${patrolPause.expected}회 — 절반도 못 돎`);
    else add("red", `지난 24시간 순찰 ${patrol}/${PATROL_PER_DAY}회 — 절반도 못 돎`);
  }
  // 2.96.0: 멈춘 지 WAIT_TELL_H시간이 지난 계획은 PM 자동 재개가 끝난 뒤라 사람 몫 — 🔴(주인 멘션). 2026-12-06~11 퀀트 계획 10개가
  // '사람 판단 필요' 댓글만 남긴 채 4~5일 멈췄고(멘션 없음), 12-12 ai-teaching #296도 8.5시간 뒤에야 사람이 알았다.
  for (const b of blocked) add("red", b.why
    ? `사람 판단을 기다리는 계획(${b.why}, 멈춘 지 ${b.hours ?? 0}시간): [#${b.number}](${b.url}) ${b.title} — 이유를 읽고 orch:go(재개)나 orch:cancel(취소)`
    : `사람 판단을 기다리는 계획(멈춘 지 ${b.hours ?? WAIT_TELL_H}시간 넘음): [#${b.number}](${b.url}) ${b.title} — 이유를 읽고 orch:go(재개)나 orch:cancel(취소)`, `blocked:${repo}#${b.number}@${b.at ?? ""}`);
  // 2.198.0 [시간]: 최종 PR이 사진 확인(orch:screen-ok)만 기다리는 계획 — 확인은 보통 3~4분인데 부탁이 GitHub에만 남아 49분(퀀트 #710)·144분(#594) 멈췄다.
  for (const s of screenAsks) add("red", `사진 확인을 기다리는 계획(${s.mins ?? 0}분째): [#${s.number}](${s.url}) ${s.title} — 계획 Issue의 사진 안내를 보고 ${SCREEN_OK} 라벨`, `screen:${repo}#${s.number}@${s.at ?? ""}`);
  const nf = fails.reduce((x, f) => x + f.count, 0);
  // 2.54.0: 그 뒤 같은 워크플로가 다시 성공한 실패(이미 고친 것)는 빼고 센다. 뺀 수는 괄호로만 알림.
  if (nf >= FAIL_WARN) add("yellow", `지난 24시간 실행 실패 중 아직 다시 성공 못 한 ${nf}건 (${fails.slice(0, 3).map((f) => `${f.name} ${f.count}`).join(", ")})${fixed ? ` — 다른 ${fixed}건은 그 뒤 다시 성공` : ""}`);
  const ne = ended.reduce((x, f) => x + f.count, 0);
  if (ne >= FAIL_WARN) add("info", `PR이 이미 합쳐졌거나 닫힌 갈래의 실행 실패 ${ne}건 (${ended.slice(0, 3).map((f) => `${f.name} ${f.count}`).join(", ")}) — 끝난 갈래라 '아직 실패'로 세지 않음, 참고만`);
  // 2.204.0: main의 마지막 검사가 실패한 채면 뒤이은 모든 계획이 같은 실패를 물려받는다. 막 실패한 것은 고치는 중일 수 있어 🟡, WAIT_TELL_H시간이 지나면 🔴.
  if (mainCi) add(mainCi.hours >= WAIT_TELL_H ? "red" : "yellow", `main 자동 검사가 [실패한 채](${mainCi.url}) ${mainCi.hours}시간${mainCi.over ? " 넘게" : ""} — ${mainCi.title}`, `mainci:${repo}:${mainCi.id}`);
  if (keeper === "off") add("red", "순찰 지킴이(keeper.yml)가 꺼져 있음 — 다음 매시 실행이나 허브 순찰이 다시 띄움");
  if (keeper === "paused") add("yellow", "일시정지 중이라 순찰 지킴이가 쉼");
  if (drift.length) add("yellow", `엔진 호출 파일 ${drift.length}개가 허브와 다름 (${drift.slice(0, 4).join(", ")}${drift.length > 4 ? " 등" : ""}) — PM이 sync-engine으로 다시 써야 새 트리거·권한이 닿음`);
  // 2.49.0: 매일 점검 S2와 같은 판정 — 설정표·예시 env에만 있고 어디서도 안 읽는 이름(값은 안 봄). 지울지는 사람이 정하니 🟡.
  if (unusedEnv.length) add("yellow", `안 쓰는 환경변수 ${unusedEnv.length}개 (${unusedEnv.slice(0, 4).join(", ")}${unusedEnv.length > 4 ? " 등" : ""}) — 안 쓰면 설정표·예시와 GitHub 설정에서 지우고, 외부 서비스용이면 impact-map envExternal에 추가`);
  if (denied?.total) {
    const top = denied.top.slice(0, 3).map(([k, v]) => `\`${k}\` ${v}`).join(", ");
    add(denied.total >= DENIED_WARN ? "yellow" : "info", `지난 24시간 권한에 막힌 호출 ${denied.total}번 (${top}) — 허용 목록을 넓힐지는 사람이 정함${denied.total >= DENIED_WARN ? `, 하루 ${DENIED_WARN}번 이상: PM이 넓힐지 제안` : ""}`);
  }
  const level = items.reduce((l, i) => (RANK[i.level] > RANK[l] ? i.level : l), "green");
  return { repo, level, items, ...(error ? { error } : {}) };
}

/**
 * 2.198.0 [시간]: 열린 계획 중 최종 PR이 사진 확인만 기다리는 것 — 진행 중(orch:run)이고 확인 부탁 라벨(orch:screen-review)이 있으며,
 * 상태가 마지막 단계에서 부탁 기록이 남은 것(core.waitingScreenOnly — 멈춘 계획은 아님). 부탁 시각(screenAskAt)을 알림 열쇠에 넣어 새 부탁마다 한 번 알린다.
 * okAt: 계획 번호 → 마지막 orch:screen-ok 라벨 시각(ms). 엔진은 확인 라벨을 떼지 않으므로(확인은 부탁 뒤에 붙인 라벨로 셈) 라벨이 있어도
 * 부탁보다 먼저 붙은 것이면(앞 부탁의 확인) 아직 기다리는 중으로 본다(검수). 라벨이 있는데 시각을 모르면 확인된 것으로 본다(알림 없음 쪽).
 */
export function screenAsksOf(open, nowMs, okAt = {}) {
  const out = [];
  for (const i of open ?? []) {
    const ls = labelNames(i);
    if (!ls.includes(LABELS.run) || !ls.includes(SCREEN_REVIEW)) continue;
    const st = runStateOf(i.body, i.number);
    if (!waitingScreenOnly(st)) continue;
    const t = isoTime(st.screenAskAt);
    if (ls.includes(SCREEN_OK)) {
      const ok = okAt?.[i.number];
      if (!Number.isFinite(ok) || !Number.isFinite(t) || ok >= t) continue;
    }
    out.push({ number: i.number, url: i.html_url, title: String(i.title ?? "").slice(0, 60), at: st.screenAskAt ?? "", mins: Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / 60000)) : null });
  }
  return out;
}

export function overall(results) {
  return results.reduce((l, r) => (RANK[r.level] > RANK[l] ? r.level : l), "green");
}

/**
 * 지난 24시간 실행 목록 → 순찰 횟수와 워크플로별 실패(중복 제거). fixedIds에 든 실패(그 뒤 다시 성공)는 fixed로 따로 센다.
 * 2.144.3: id마다 한 번만 센다. '깨진 시각'은 isoTime이 NaN인 것(숫자·배열·null·없는 날짜·시간대 없음 등, 2.144.6). 집계 후보는 시각이 유효하고 since 이상인 항목(입력 순):
 *  - 그 id의 항목 시각이 모두 유효하면 지금과 같이 기간 안 첫 항목 하나만 후보(기간 밖 항목은 건너뜀).
 *  - 시각이 없거나 깨진 항목이 하나라도 있으면 기간 안 항목 전부가 후보(입력 순서와 상관없이 같은 결과).
 * 후보에서 순찰과 실패를 따로 각각 최대 1건 센다. 시각이 깨진 실패(FAILS)가 있으면 이미 created>=since로 조회된 것이라
 * 실패 1건으로 세고 고침으로 치지 않는다(fixedIds에 있어도). 이때도 순찰은 후보대로 센다. 시각이 깨진 순찰은 세지 않는다.
 */
export function countRuns(runs, sinceMs, fixedIds = new Set(), endedIds = new Set()) {
  const byId = new Map();
  for (const r of runs ?? []) { if (!byId.has(r.id)) byId.set(r.id, []); byId.get(r.id).push(r); }
  let patrol = 0, fixed = 0;
  // 워크플로 이름별 실패 수. 이름이 '__proto__'·'constructor' 같은 Object.prototype 속성이어도 깨지지 않게 Map을 쓴다.
  const f = new Map();
  const bump = (r, m = f) => { const n = String(r.name || "unknown"); m.set(n, (m.get(n) ?? 0) + 1); };
  const e = new Map();   // 끝난 갈래의 실패(워크플로 이름별) — 실패로도 고침으로도 세지 않는다
  const timed = (r) => Number.isFinite(isoTime(r.created_at));
  for (const [id, list] of byId) {
    const hasBroken = list.some((r) => !timed(r));                       // 원본에서 깨진 시각 유무를 먼저 본다
    const inWindow = list.filter((r) => timed(r) && isoTime(r.created_at) >= sinceMs);
    const cand = hasBroken ? inWindow : inWindow.slice(0, 1);
    if (cand.some(isPatrol)) patrol++;
    const brokenFail = list.find((r) => !timed(r) && FAILS.includes(r.conclusion));
    if (brokenFail) { bump(brokenFail); continue; }
    const fail = cand.find((r) => FAILS.includes(r.conclusion));
    if (fail) {
      if (fixedIds.has(id)) { fixed++; continue; }
      if (endedIds.has(id)) { bump(fail, e); continue; }
      bump(fail);
    }
  }
  const byCount = (m) => [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  return { patrol, fixed, fails: byCount(f), ...(endedIds.size > 0 ? { ended: byCount(e) } : {}) };
}

/**
 * 2.54.0: 실패 실행 → '다시 성공했나'를 물을 묶음. 시작조차 못 한 실패(startup_failure)는 워크플로 파일 자체 문제라
 * 같은 워크플로가 어디서든 다시 성공하면 고쳐진 것 → 워크플로 단위. 그 밖의 실패는 같은 워크플로·같은 브랜치 단위.
 * 시각이 깨진 실패(isoTime NaN)는 묶음에 넣지 않는다(countRuns가 깨진 실패로 센다). 최근 실패 묶음(at = 가장 늦은 실패 시각)이 앞.
 * 브랜치를 모르는 일반 실패는 묶지 않아 실패로 남김(상황판 2.94.4).
 * 2.146.6: 묶음에 first(가장 이른 실패 시각 — 성공 조회 시작점)와 fails(입력 순서 [{ id, at }] — 실패마다 회복 판정)를 더한다.
 */
export function failGroups(runs, sinceMs) {
  const g = new Map(), seen = new Set();
  for (const r of runs ?? []) {
    if (seen.has(r.id) || !FAILS.includes(r.conclusion) || !(isoTime(r.created_at) >= sinceMs) || r.workflow_id == null) continue;
    const startup = r.conclusion === "startup_failure";
    seen.add(r.id); // 브랜치를 몰라 빠지는 실행도 id를 기록해 같은 id의 뒤 중복이 묶음에 들어가지 않게 한다
    if (!startup && (typeof r.head_branch !== "string" || r.head_branch === "")) continue;
    const branch = startup ? null : r.head_branch;
    const key = `${r.workflow_id}@${branch ?? "*"}`;
    const cur = g.get(key) ?? { key, workflowId: r.workflow_id, branch, at: r.created_at, first: r.created_at, ids: [], fails: [] };
    if (isoTime(r.created_at) > isoTime(cur.at)) cur.at = r.created_at;
    if (isoTime(r.created_at) < isoTime(cur.first)) cur.first = r.created_at;
    cur.ids.push(r.id);
    cur.fails.push({ id: r.id, at: r.created_at });
    g.set(key, cur);
  }
  return [...g.values()].sort((a, b) => isoTime(b.at) - isoTime(a.at));
}

/**
 * 2.144.3: 이 묶음을 고칠 수 있는 성공 실행인지. 결론 success · 유효한 시각 · 같은 워크플로 id · (브랜치 묶음이면) 같은 브랜치를
 * 모두 만족해야 한다. 필드가 없거나 시각이 isoTime으로 NaN이면 인정하지 않는다(2.144.6). 실패보다 늦은지는 2.146.6부터 fixedFailIds가 실패마다 본다.
 */
function recoversGroup(run, grp) {
  if (run?.conclusion !== "success") return false;
  if (!Number.isFinite(isoTime(run.created_at))) return false;
  if (run.workflow_id == null || run.workflow_id !== grp.workflowId) return false;
  return !grp.branch || run.head_branch === grp.branch;
}

/**
 * 2.146.6: 묶음마다 가장 이른 실패(first)부터 성공을 한 번 묻고, 응답의 유효한 성공 전부 중 가장 늦은 시각 S를 구해
 * 실패마다 S보다 엄격히 이른(같은 ms는 아님) 실패 id만 '고쳐짐'으로. 응답 순서에 기대지 않는다(최댓값).
 * 개수(total_count)만 있거나 실행 목록이 없거나 깨진 응답·유효한 성공 없음·읽기 실패·상한 초과 묶음은 그대로 실패(2.144.3).
 */
export async function fixedFailIds(gh, repo, groups, max = FIX_CHECK_MAX) {
  const ids = new Set();
  for (const grp of groups.slice(0, max)) {
    const q = [`status=success`, `created=${encodeURIComponent(`>=${grp.first}`)}`, `per_page=1`];
    if (grp.branch) q.unshift(`branch=${encodeURIComponent(grp.branch)}`);
    try {
      const res = await gh.get(`/repos/${repo}/actions/workflows/${grp.workflowId}/runs?${q.join("&")}`, { allow404: true });
      const list = res?.workflow_runs;
      if (!Array.isArray(list)) continue;
      let s = -Infinity;
      for (const r of list) if (recoversGroup(r, grp)) s = Math.max(s, isoTime(r.created_at));
      for (const f of grp.fails) if (isoTime(f.at) < s) ids.add(f.id);
    } catch { /* 모르면 아직 실패로 둔다 */ }
  }
  return ids;
}

/**
 * 끝난 갈래의 실패 id: 갈래(main·engine* 아님, 시작 실패 묶음 아님)의 PR이 하나 이상이고 전부 닫혔으며, 그 닫힌 시각 C(가장 늦은 closed_at)보다
 * 엄격히 이른 실패. 같은 갈래는 한 번만 묻고(최근 실패 갈래부터 max개까지), 이 저장소에서 돈 실행(포크 아님)만 본다.
 * 모름(조회 실패·빈 목록·배열 아님·100개로 잘림·열린 PR·다른 갈래/저장소·깨진 시각)은 끝난 것으로 치지 않아 실패로 남는다.
 */
export async function endedFailIds(gh, repo, runs, groups, fixedIds = new Set(), max = FIX_CHECK_MAX) {
  const ids = new Set();
  const same = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
  const own = (id) => { const l = (runs ?? []).filter((r) => r.id === id); return l.length > 0 && l.every((r) => same(r?.head_repository?.full_name, repo)); };
  const owner = String(repo).split("/")[0];
  const byBranch = new Map();
  for (const grp of groups) {
    if (grp.branch == null || grp.branch === "main" || grp.branch.startsWith("engine")) continue;
    const cand = grp.fails.filter((f) => !fixedIds.has(f.id) && own(f.id));
    if (!cand.length) continue;
    if (!byBranch.has(grp.branch)) byBranch.set(grp.branch, []);
    byBranch.get(grp.branch).push(...cand);
  }
  for (const [branch, fails] of [...byBranch].slice(0, max)) {
    try {
      const list = await gh.get(`/repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=100`);
      if (!Array.isArray(list) || list.length < 1 || list.length >= 100) continue;
      let c = -Infinity, ok = true;
      for (const p of list) {
        const t = isoTime(p?.closed_at);
        if (p?.head?.ref !== branch || !same(p?.head?.repo?.full_name, repo) || p?.state !== "closed" || !Number.isFinite(t)) { ok = false; break; }
        c = Math.max(c, t);
      }
      if (!ok) continue;
      for (const f of fails) if (isoTime(f.at) < c) ids.add(f.id);
    } catch { /* 모르면 아직 실패로 둔다 */ }
  }
  return ids;
}

/** 알림 판단에 쓰는 앞 상태. */
export const readState = (body) => readMarker(body, "health");
const mark = (s) => writeMarker("health", s);

// 2.71.0: 사용자의 조용한 시간(KST 23시~08시, 앱 설정과 같음). 이때는 멘션하지 않고, 아침 첫 점검이 아래 규칙으로 알린다.
export const QUIET_FROM = 23;
export const QUIET_UNTIL = KST_DAY_START_HOUR;
export const isQuiet = (nowMs) => { const h = kstHour(nowMs); return h >= QUIET_FROM || h < QUIET_UNTIL; };

/**
 * 알릴지: 조용한 시간이면 안 알림. 그 밖엔 빨강이 새로 생김 · 빨강인데 오늘(KST) 아직 안 알림이면 '빨강'.
 * 초록으로 돌아오면 그 빨강을 알렸을 때만(told) '나아짐'을 한 번. (밤에 생겼다 밤에 나은 빨강은 아침에 조용히 닫힌 채로 남음)
 */
export function decideNotify(prev, level, nowMs, keys = [], unkeyedRed = 0) {
  if (isQuiet(nowMs)) return null;
  // 2.193.0(#903 검수): 읽기 실패로 잠깐 노랑이 됐다가 돌아온 같은 날, 빨강이 모두 이미 알린 이름 붙은 줄뿐이면 다시 알리지 않는다.
  // (노랑 동안 남긴 toldKeys는 읽기 실패한 저장소의 앞 열쇠뿐 — 초록·노랑으로 정말 나았다면 비어 있어 예전처럼 알림)
  const sameDayBack = prev?.level !== "red" && prev?.notifiedDay === kstDay(nowMs) && unkeyedRed === 0 && keys.length > 0 && newKeys(prev, keys).length === 0;
  if (level === "red" && sameDayBack) return null;
  if (level === "red" && (prev?.level !== "red" || prev?.notifiedDay !== kstDay(nowMs))) return "red";
  // 2.193.0: 오늘 이미 알린 빨강이어도, 이름 붙은 빨강 줄(멈춘 계획·열린 알림)이 새로 생기면 다시 알린다 — 같은 날 두 번째로 멈춘 계획이 내일까지 묻히지 않게.
  if (level === "red" && newKeys(prev, keys).length) return "red";
  // 2.198.0(검수): 사진 확인 대기만으로 빨강이었으면 확인 뒤 '다시 이상 없음' 멘션을 또 하지 않는다(부탁마다 알림 한 번). Issue는 다음 빨강이 다시 씀.
  if (level === "green" && prev?.level === "red" && prev?.told !== false && !prev?.screenOnly) return "recovered";
  return null;
}

/** 다음 점검이 읽을 상태. told = 지금 이어지는 빨강을 주인에게 알렸는지(밤에 미뤄진 빨강은 false). */
export function nextState(prev, level, kind, nowMs, keys = [], unknown = [], unkeyed = 0) {
  const told = kind === "red" ? true : level === "red" ? (prev?.level === "red" ? prev.told ?? true : (prev?.toldKeys ?? []).length > 0) : false;
  // toldKeys: 알린 이름 붙은 빨강 줄. 알리면 지금 것 전부, 아니면 앞에 알린 것 중 아직 남은 것(사라졌다 다시 생기면 새로 알림).
  // 읽기 실패한 저장소(unknown)의 앞 열쇠는 '모름'이라 사라진 것으로 치지 않고 남긴다 — 다음 점검이 같은 줄을 🆕로 다시 알리지 않게(#900 검수).
  const keep = (k) => keys.includes(k) || unknown.some((r) => k.startsWith(`blocked:${r}#`) || k.startsWith(`alert:${r}:`) || k.startsWith(`screen:${r}#`) || k.startsWith(`mainci:${r}:`) || k === `codex-login:${r}`);
  const carried = (prev?.toldKeys ?? []).filter(keep);
  // 노랑·초록이어도 읽기 실패한 저장소의 앞 열쇠는 남긴다(#903 검수: 유일한 빨강이 읽기 실패로 노랑이 되면 비워져 다음 점검이 같은 멈춤을 다시 알림).
  const toldKeys = kind === "red" ? [...new Set([...keys, ...carried])] : carried;
  // 2.198.0: 빨강이 모두 사진 확인 대기 줄뿐인가(이름 없는 빨강 없음) — 나으면 '다시 이상 없음' 멘션을 하지 않는다(decideNotify).
  // 앞에서 이어진 알린 빨강에 다른 줄이 섞였으면(screenOnly 아님) 그 빨강이 다 나을 때까지 끄지 않는다 — 풀리는 순서와 상관없이 회복 알림(검수 #916).
  const mixedBefore = prev?.level === "red" && prev?.told !== false && !prev?.screenOnly;
  const screenOnly = level === "red" && !mixedBefore && unkeyed === 0 && keys.length > 0 && keys.every((k) => k.startsWith("screen:"));
  return { level, notifiedDay: kind === "red" ? kstDay(nowMs) : prev?.notifiedDay ?? null, told, toldKeys, ...(screenOnly ? { screenOnly } : {}) };
}

/** 2.193.0: 결과에서 이름 붙은 빨강 줄의 열쇠들(멈춘 계획·열린 알림). 숫자가 바뀌는 다른 빨강 줄은 열쇠가 없어 '새 줄' 판단에 안 씀. */
export const redKeys = (results) => results.flatMap((r) => (r.items ?? []).filter((i) => i.level === "red" && i.key).map((i) => i.key));
/** 2.193.0: 열쇠 없는 빨강 줄 수(순찰 적음 등 숫자가 바뀌는 줄) — 이런 줄이 있으면 같은 날 되돌아온 빨강도 예전처럼 알린다. */
export const unkeyedRed = (results) => results.reduce((n, r) => n + (r.items ?? []).filter((i) => i.level === "red" && !i.key).length, 0);
/** 2.193.0: 이번에 일부를 못 읽은 저장소(결과에 읽기 실패가 있음) — 그 저장소의 앞 열쇠는 남긴다. */
export const unknownRepos = (results) => results.filter((r) => r.error).map((r) => r.repo);
/** 앞 상태가 알리지 않은 열쇠. 2.193.0 전 상태(toldKeys 없음)는 빈 목록으로 본다(배포 뒤 첫 빨강 점검에서 한 번 더 알릴 수 있음). */
export const newKeys = (prev, keys) => (keys ?? []).filter((k) => !(prev?.toldKeys ?? []).includes(k));

/** 2.198.0: 빨강 줄이 모두 사진 확인 대기(열쇠 screen:)뿐인가 — 허브 자동 계획이 이 Issue를 '실패 알림'으로 보지 않게 본문에 표식(plan-next failureIssueInfo). */
export { SCREEN_ONLY_MARK };
export function onlyScreenReds(results) {
  const reds = (results ?? []).flatMap((r) => r.items ?? []).filter((i) => i.level === "red");
  return reds.length > 0 && reds.every((i) => String(i.key ?? "").startsWith("screen:"));
}

export function reportBody(results, nowMs, state) {
  const lv = overall(results);
  const lines = [
    ...(onlyScreenReds(results) ? [SCREEN_ONLY_MARK] : []),
    `등록된 모든 프로젝트의 짧은 건강검진입니다(읽기만, 3시간마다). 마지막 점검: ${kst(nowMs, "ymdhm")} KST. 직접 고치지 마세요.`,
    "", `**전체: ${ICON[lv]} ${lv === "green" ? "이상 없음" : lv === "yellow" ? "볼 것 있음" : "고칠 것 있음"}**`, "",
    "| 프로젝트 | 상태 | 내용 |", "|---|---|---|",
    ...results.map((r) => `| ${r.repo.split("/")[1]} | ${ICON[r.level]} | ${r.items.length ? r.items.map((i) => `${ICON[i.level]} ${i.text.replace(/\|/g, "／")}`).join("<br>") : "이상 없음"} |`),
    "", `기준: 열린 알림 Issue·Codex 로그인이 풀림·순찰이 24시간에 ${PATROL_PER_DAY * PATROL_LOW_RATIO}회 미만(단 일시정지 중이거나 최근 ${RECENT_H}시간 순찰이 ${RECENT_PER * PATROL_LOW_RATIO}회 이상이면 🟡)·지킴이 꺼짐·${WAIT_TELL_H}시간 넘게 사람 판단을 기다리는 계획(PM 자동 재개가 끝난 뒤)은 🔴(사람 몫이 분명한 멈춤 — PM의 '사람 판단 필요' 결론·PM 자동 재개 ${MAX_AUTO_RESUMES}번 다 씀·최종 PR 문제·지워진 통합 브랜치·시작이 하루 세 번 끊김·계획 형식 문제·합치기 전에 사용자에게 물음 — 은 ${WAIT_TELL_H}시간을 기다리지 않고 바로 🔴, 이미 재개해 차례를 기다리는(orch:wait) 계획과 PM이 막 재개한 계획은 ${WAIT_TELL_H}시간 규칙, 같은 날 이미 알렸어도 멈춘 계획·열린 알림 줄이 새로 생기면 🆕로 다시 멘션), 그 뒤 다시 성공 못 한 실행 실패 3건 이상·권한에 막힌 호출 하루 ${DENIED_WARN}번 이상은 🟡, ℹ️는 참고만. 실행 실패는 그 뒤 같은 워크플로가 다시 성공하면(시작 실패는 어느 브랜치든, 그 밖은 같은 브랜치) 빼는데, 이 확인은 최근 실패 묶음부터 최대 ${FIX_CHECK_MAX}묶음까지만 하고 조회가 실패하거나 브랜치를 모르는 실패는 그대로 세어서, 이미 고친 실패가 남아 보일 수 있어요. 권한에 막힌 호출 수는 스텝 PR에 적힌 줄만 세요(엔진 2.95.1부터 줄에 총수가 적혀 다 세고, 이름을 못 적은 9종째부터는 '그 밖'으로 묶어요. 그 전 줄은 많은 순 8종까지만 적혀 실제보다 적을 수 있어요). 막힌 호출 조회는 하루 안에 갱신된 PR·댓글을 각각 최대 1000건까지만 읽어서, 그보다 많으면 일부가 빠질 수 있어요. 밤(23~08시 KST)엔 멘션하지 않고 아침 첫 점검이 알려요. 회복으로 치는 것은 실패보다 늦게(같은 시각 제외) 만들어진 같은 워크플로(·같은 브랜치)의 성공 실행이 조회 응답에 실제로 있을 때뿐이고, 개수만 있거나 응답이 깨졌으면 실패로 세어요.`,
    "지난 24시간에 일시정지가 있었으면 그 시간은 빼고 순찰을 세어요. main의 마지막 자동 검사가 실패한 채면 🟡, 3시간이 넘으면 🔴.",
    "실행 실패 중 PR이 그 실패 뒤에 모두 닫힌(합쳐진 것 포함) 갈래의 것은 '아직 실패'로 세지 않고, 3건 이상이면 ℹ️ 줄로만 보여요. 열린 PR이 남았거나 PR 기록을 확인하지 못한 것은 그대로 실패로 세어요.",
    "", mark(state),
  ];
  return lines.join("\n");
}

export function notifyBody(owner, kind, results, fresh = []) {
  if (kind === "recovered") return `@${owner} 건강검진이 다시 🟢 이상 없음이에요. 이 Issue는 닫을게요.`;
  const reds = results.flatMap((r) => r.items.filter((i) => i.level === "red").map((i) => `- ${r.repo.split("/")[1]}: ${i.key && fresh.includes(i.key) ? "🆕 " : ""}${i.text}`));
  return [`@${owner} 건강검진에서 고칠 것이 ${reds.length}개 나왔어요.${fresh.length ? ` 새로 생긴 것 ${fresh.length}개(🆕).` : ""}`, ...reds].join("\n");
}

// ---------------------------------------------------------------- GitHub I/O

/**
 * 2.88.0: 같은 차이를 두 번 알리지 않기. 지킴이의 [설정] 호출 파일 Issue가 허브에 열려 있으면
 * 그 Issue가 이미 🔴 열린 알림으로 보이므로, 프로젝트마다 따로 비교한 🟡 줄은 만들지 않는다.
 * 그 Issue가 없을 때(지킴이가 아직 확인 전·꺼짐)만 건강검진이 직접 비교해 받친다. 못 읽으면 직접 비교(빠뜨리지 않음).
 */
export async function keeperReportsDrift(gh, hubRepo) {
  try {
    const open = await gh.all(`/repos/${hubRepo}/issues?labels=${encodeURIComponent(SETUP_LABEL)}&state=open&per_page=20`);
    return open.some((i) => !i.pull_request && String(i.body ?? "").includes(DRIFT_MARK));
  } catch { return false; }
}

/**
 * 2.88.0: 글 본문들에서 tools.mjs가 남긴 '권한에 막힌 호출: `a`×3, `b`' 줄을 모아 센다(같은 실행이 PR 본문과 댓글에 함께 남지 않음 —
 * 스텝 PR 본문은 첫 구현, 댓글은 수정 회차·검수). 각 줄은 많은 순 8개까지만 적히므로 실제보다 적게 셀 수 있다.
 * 스텝 PR(orch-run 표시) 본문과 그 PR 댓글만, 2.88.1 — 넘기는 글은 deniedTexts가 고른다.
 * @returns {{total:number, top:[string,number][]}}
 */
export function deniedCount(texts) {
  const n = new Map();
  for (const t of texts) {
    // 2.95.1: 새 줄은 '권한에 막힌 호출 N번: …' — 총수 N을 믿고, 목록에 못 적힌 나머지는 '그 밖' 한 칸으로 센다. 옛 줄(총수 없음)도 그대로 읽는다.
    for (const m of String(t ?? "").matchAll(/권한에 막힌 호출(?: (\d+)번)?: ((?:`[^`\n]*`(?:, )?)+)/g)) {
      let listed = 0;
      for (const x of m[2].matchAll(/`([^`]+)`/g)) {
        const [, k, c] = x[1].match(/^(.*?)(?:×(\d+))?$/);
        n.set(k, (n.get(k) ?? 0) + (c ? Number(c) : 1));
        listed += c ? Number(c) : 1;
      }
      const rest = m[1] ? Number(m[1]) - listed : 0;
      if (rest > 0) n.set(DENIED_REST, (n.get(DENIED_REST) ?? 0) + rest);
    }
  }
  const top = [...n.entries()].sort((a, b) => b[1] - a[1]);
  return { total: top.reduce((x, [, v]) => x + v, 0), top };
}

// 2.88.1: 엔진 스텝 PR 본문 표시(core.mjs prMarker, tool-usage.mjs와 같은 식). 엔진 모듈을 import하지 않고 여기서 정의.
// 2.95.1: 총수는 있는데 줄에 이름이 못 적힌 막힌 호출(한 실행에 9종 이상)을 모아 세는 칸 이름.
export const DENIED_REST = "그 밖(이름 못 적음)";


/**
 * 2.88.1: 막힌 호출을 셀 글만 고른다. 스텝 PR(본문이 STEP_PR_RE에 맞음) 중 sinceMs 뒤에 열린 것의 본문 +
 * 스텝 PR에 sinceMs 뒤 달린 댓글(issue_url 끝 번호로 판단, PR이 오래전에 열렸어도 넣음). 그 밖의 Issue·PR 글은 뺀다.
 * 2.144.6: created_at이 깨진(isoTime NaN) 스텝 PR 본문·댓글은 기간 안으로 보고 센다(댓글은 API가 since로 이미 걸렀고, 많이 세는 쪽이 경고 쪽).
 * @returns {string[]}
 */
export function deniedTexts(prs, comments, sinceMs) {
  const p = Array.isArray(prs) ? prs : [];
  const c = Array.isArray(comments) ? comments : [];
  const t = (x) => isoTime(x?.created_at);
  const after = (x) => !Number.isFinite(t(x)) || t(x) >= sinceMs;   // 깨진 시각은 기간 안으로 보고 센다(많이 세는 쪽이 경고 쪽)
  const steps = p.filter((x) => STEP_PR_RE.test(String(x?.body ?? "")));
  const nums = new Set(steps.map((x) => Number(x.number)));
  const out = steps.filter(after).map((x) => String(x.body));
  for (const x of c) {
    const m = /\/issues\/(\d+)$/.exec(String(x?.issue_url ?? ""));
    if (m && nums.has(Number(m[1])) && after(x)) out.push(String(x.body ?? ""));
  }
  return out;
}

/** 프로젝트 저장소의 호출 파일 글자 ↔ 허브가 기대하는 글자. 다르거나 없는 파일 이름 목록. */
export function callerDrift(expected, actual) {
  return Object.keys(expected).filter((f) => actual[f] !== expected[f]);
}

/** 내려받은 저장소 폴더에서 안 쓰는 환경변수 이름(check-projects S2와 같은 envViolations). 폴더·impact-map·envDoc이 없으면 빈 목록. */
export function unusedEnvAt(dir) {
  // 2.144.3: 폴더·impact-map(ENOENT)·envDoc이 없을 때만 빈 목록. 깨진 JSON·EISDIR·envViolations 예외는 던진다(checkRepo가 읽기 실패로 보임).
  if (!dir || !fs.existsSync(dir)) return [];   // 받기 실패한 저장소는 건너뜀
  let raw;
  try { raw = fs.readFileSync(path.join(dir, "docs/impact-map.json"), "utf8"); }
  catch (e) { if (e?.code === "ENOENT") return []; throw e; }
  const cfg = JSON.parse(raw);
  if (!cfg.envDoc) return [];
  const ev = envViolations(dir, cfg);
  return [...new Set([...(ev.unused ?? []), ...(ev.exampleOnly ?? []).map(([n]) => n)])].filter((n) => !n.startsWith("("));
}
/** HEALTH_CLONES="o/a=/tmp/a o/b=/tmp/b" → {"o/a": "/tmp/a", ...} */
export function parseClones(s) {
  return Object.fromEntries(String(s ?? "").split(/\s+/).filter((x) => x.includes("=")).map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]));
}

export async function checkRepo(gh, repo, nowMs, { hub = false, paused = false, spans = [], callers = null, envDir = null } = {}) {
  const since = new Date(nowMs - DAY).toISOString();
  const out = { repo, paused };
  const fail = (e) => { out.error ??= safeReason(e); };   // 2.88.2: 처음 난 오류만 남김. Issue 본문에도 허용 목록 설명만
  // 2.95.1: 조회를 네 묶음(열린 Issue / 순찰·실행 실패 / 지킴이 / 막힌 호출)으로 나눠, 한 묶음이 실패해도 나머지는 센다.
  // 전에는 열린 Issue 조회 하나가 실패하면 순찰·지킴이 점검까지 함께 건너뛰어, 순찰이 멈춘 날에도 '읽기 실패' 🟡만 보였다.
  try {
    const open = (await gh.all(`/repos/${repo}/issues?state=open&per_page=100`)).filter((i) => !i.pull_request);
    out.alerts = open.filter((i) => labelNames(i).some((n) => ALERT_LABELS.includes(n))).map((i) => ({ title: String(i.title ?? "").slice(0, 80), url: i.html_url }));
    // 2.95.5: 멈춤 판정은 core.runState 한 곳 — 취소된 계획(#616처럼 멈춤 표시가 남은 것)은 멈춘 계획으로 세지 않는다.
    // 2.96.0: 멈춘 시각은 core.blockedMinutes 한 곳(중단 시각 기준 — 댓글 하나로 시계가 되돌아가지 않음).
    // 2.193.0: 사람 몫이 이미 분명한 중단(PM이 '사람 판단 필요'로 결론, 최종 PR·지워진 통합 브랜치·시작이 하루 세 번 끊김·계획 형식 문제·합치기 전에 사용자에게 물음)은 3시간을 기다리지 않는다.
    const owner = String(repo).split("/")[0];
    out.blocked = [];
    for (const i of open.filter((x) => ["blocked", "parked"].includes(runState(x, nowMs)) || (runState(x, nowMs) === "held" && runStateOf(x.body, x.number)?.status === "blocked"))) {
      const mins = blockedMinutes(i, nowMs);
      if (pmWaiting(runStateOf(i.body, i.number), nowMs)) continue;   // 2.214.0: 진단할 AI의 한도가 풀리면 순찰이 PM을 부르는 중 — 사람 몫이 아님
      // 사람이 이미 재개한 계획(orch:wait 차례 대기 — deferStart가 멈춤 표시를 남김, 또는 orch:go를 붙였는데 아직 시작 전)은 바로 알리지 않는다. 3시간 규칙은 그대로.
      if (mins < WAIT_TELL_H * 60 && (isWaitingRun(i) || labelNames(i).includes(LABELS.go))) continue;   // orch:go를 붙였는데 엔진이 아직 시작 전인 계획도(#903 스스로 검수)
      let human = mins >= WAIT_TELL_H * 60 ? null : humanNow(i);
      if (mins < WAIT_TELL_H * 60 && !human) {
        const st = runStateOf(i.body, i.number);
        const at = st?.blockedAt ?? st?.updatedAt ?? "";
        try { if (at) human = humanReason(await gh.all(`/repos/${repo}/issues/${i.number}/comments`), at, owner); }
        catch (e) { fail(e); }   // 못 읽으면 바로 알림으로 치지 않고 읽기 실패로(이유는 safeReason 허용 목록만)
      }
      if (mins < WAIT_TELL_H * 60 && !human) continue;
      const st0 = runStateOf(i.body, i.number);
      out.blocked.push({ number: i.number, url: i.html_url, title: String(i.title ?? "").slice(0, 60), hours: Math.floor(mins / 60), at: st0?.blockedAt ?? st0?.updatedAt ?? "", ...(human ? { why: human } : {}) });
    }
    // 2.198.0: 확인 라벨이 붙은 후보만 라벨 시각을 읽는다(앞 부탁의 확인인지). 못 읽으면 확인된 것으로 봄(screenAsksOf).
    const okAt = {};
    for (const i of open.filter((x) => labelNames(x).includes(SCREEN_OK) && labelNames(x).includes(SCREEN_REVIEW) && labelNames(x).includes(LABELS.run))) {
      try {
        const ev = await gh.all(`/repos/${repo}/issues/${i.number}/events`);
        const last = ev.filter((e) => e?.event === "labeled" && e?.label?.name === SCREEN_OK).map((e) => isoTime(e.created_at)).filter(Number.isFinite).sort((a, b) => a - b).at(-1);
        if (Number.isFinite(last)) okAt[i.number] = last;
      } catch (e) { fail(e); }
    }
    out.screenAsks = screenAsksOf(open, nowMs, okAt);
  } catch (e) { fail(e); }
  // 상황판 2.146.7: 순찰·실행 실패 조회를 서로 독립시킨다. 한 조회가 실패해도 이미 읽은 것은 버리지 않고,
  // 일부만 읽힌 값은 '문제 없음'·'순찰 적음'으로 단정하지 않는다(판정 줄 없이 읽기 실패 🟡만).
  try {
    const created = encodeURIComponent(`>=${since}`);
    const runs = [];
    let patrolOk = true;
    for (const f of PATROL_FILES) for (const ev of PATROL_EVENTS) {
      try { runs.push(...await gh.all(`/repos/${repo}/actions/workflows/${f}/runs?event=${ev}&created=${created}`)); }
      catch (e) { if (e?.status !== 404) { fail(e); patrolOk = false; } }   // 404는 빈 목록
    }
    let bad = 0, last = null;   // 상태 조회가 일부만 실패해도 나머지는 센다. 전부 실패면 읽기 실패, 422(상태 필터 거절)만 조용히, 그 밖은 읽기 실패 🟡(상황판 2.94.3)
    for (const st of FAILS) {
      try { runs.push(...await gh.all(`/repos/${repo}/actions/runs?status=${st}&created=${created}`)); }
      catch (e) { bad++; last = e; if (e?.status !== 422) fail(e); }
    }
    const failsOk = bad < FAILS.length;
    if (!failsOk) fail(last);   // 2.146.7: 전부 실패해도 묶음을 멈추지 않고 읽기 실패로만 남긴다(순찰 판정은 따로)
    // 실행 실패를 못 읽었으면 회복 확인(성공 조회)도 하지 않는다.
    let fixed = new Set(), ended = new Set();
    if (failsOk) {
      const groups = failGroups(runs, nowMs - DAY);
      fixed = await fixedFailIds(gh, repo, groups);
      ended = await endedFailIds(gh, repo, runs, groups, fixed);
    }
    const c = countRuns(runs, nowMs - DAY, fixed, ended);
    // 순찰을 일부만 읽었으면 읽은 수만으로 이미 기준 이상일 때만 넣는다(그보다 적으면 '적음'인지 모름 → 순찰 줄 없음).
    if (patrolOk || c.patrol >= PATROL_PER_DAY * PATROL_LOW_RATIO) {
      out.patrol = c.patrol;
      out.patrolRecent = countRuns(runs, nowMs - RECENT_H * 3600_000).patrol;
      if (spans.length) {
        const n = countRuns(runs.filter((r) => !inPause(spans, isoTime(r.created_at))), nowMs - DAY).patrol;
        out.patrolPause = { n, ...patrolLow({ n, spans, from: nowMs - DAY, to: nowMs, perDay: PATROL_PER_DAY, ratio: PATROL_LOW_RATIO }) };
      }
    }
    if (failsOk) { out.fails = c.fails; out.fixed = c.fixed; out.ended = c.ended ?? []; }
  } catch (e) { fail(e); }
  // 2.204.0: main의 가장 최근 끝난 CI. 취소된 실행은 건너뛰고 본다. ci.yml이 없는 저장소(404)는 조용히.
  try {
    const got = await gh.get(`/repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=${MAIN_CI_RUNS}`, { allow404: true });
    const bad = mainCiFailure(got?.workflow_runs, nowMs);
    // 읽은 실행이 모두 실패면 마지막 성공을 따로 묻는다: 알림 이름이 '몇 개를 읽었나'에 따라 바뀌면 같은 실패로 3시간마다 다시 부른다.
    const ok = bad?.id === null ? await gh.get(`/repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=1`) : null;
    out.mainCi = bad && ok ? { ...bad, id: ok.workflow_runs?.[0]?.id ?? "none" } : bad;
  } catch (e) { fail(e); }
  if (hub) {
    // 2.146.7: in_progress·queued를 따로 묻는다. 하나라도 돌거나 기다리면 'on'. 'on'이 아닌데 못 읽은 것이 있으면 판정하지 않는다.
    let on = false, err = false;
    for (const st of RUN_ACTIVE) {
      try { if ((await gh.all(`/repos/${repo}/actions/workflows/keeper.yml/runs?status=${st}`)).length) on = true; }
      catch (e) { fail(e); err = true; }
    }
    if (on) out.keeper = "on";
    else if (!err) out.keeper = paused ? "paused" : "off";
  }
  // 2.88.0: 막힌 호출. 스텝 PR(orch-run 표시) 본문과 그 PR 댓글만, 2.88.1 — 오래전에 열린 스텝 PR의 최근 댓글도 잡도록 갱신순으로 읽고
  // 하루 안에 갱신된 PR만 남긴다(본문은 deniedTexts가 하루 안에 열린 것만 넣음). per_page·page는 gh.all이 붙인다.
  // 조회 한계: gh.all은 최대 10페이지(1000건)까지만 읽어서, 하루 안에 갱신된 PR이나 댓글이 1000건을 넘으면 일부 기록이 빠질 수 있다.
  // 2.88.2: 막힌 호출 조회 실패는 여기서 받아 읽기 실패로만 남긴다(denied 없음 = 0번으로 보이지 않음).
  try {
    const prs = (await gh.all(`/repos/${repo}/pulls?state=all&sort=updated&direction=desc`)).filter((p) => { const u = isoTime(p?.updated_at); return !Number.isFinite(u) || u >= nowMs - DAY; });
    const comments = await gh.all(`/repos/${repo}/issues/comments?since=${encodeURIComponent(since)}`);
    out.denied = deniedCount(deniedTexts(prs, comments, nowMs - DAY));
  } catch (e) { fail(e); }
  // 2.88.2: 앞선 조회가 실패해도 엔진 호출 파일 차이는 따로 비교해 보여 준다.
  // 2.146.7: 파일마다 따로 묻는다. 조회에 성공한 파일(404로 null이면 '없는 파일'로 차이에 듦)만 비교하고, 오류인 파일은 차이로 세지 않는다.
  if (callers && !hub) {
    const expected = {}, actual = {};
    for (const f of Object.keys(callers)) {
      try {
        const c = await gh.get(`/repos/${repo}/contents/.github/workflows/${f}`, { allow404: true });
        if (c?.content) actual[f] = Buffer.from(c.content, "base64").toString("utf8");
        expected[f] = callers[f];
      } catch (e) { fail(e); }
    }
    out.drift = callerDrift(expected, actual);
  }
  // 2.144.3: 환경변수 판정을 못 하면(깨진 impact-map 등) '안 쓰는 것 없음'으로 치지 않고 읽기 실패로 보인다.
  try { out.unusedEnv = unusedEnvAt(envDir); } catch (e) { fail(e); out.unusedEnv = []; }
  return judgeRepo(out);
}

/** 로그에 내보내도 되는 네트워크 오류 분류(고정 목록). 이 목록 밖의 글자는 오류 메시지에서 하나도 꺼내지 않는다. */
const NET_CODES = new Set([
  "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "EPIPE", "EPROTO",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_CLOSED", "UND_ERR_ABORTED",
]);
const SAFE_NAMES = new Set(["AbortError", "TimeoutError"]);

/**
 * 로그용 오류 설명 한 줄(허용 목록). 숫자 상태 코드 → 알려진 네트워크 오류 코드(e.code·e.cause.code·메시지 속 낱말) →
 * 알려진 오류 이름 → '오류' 순. 오류 메시지의 임의 부분(주소·인증 정보 등)은 절대 그대로 내보내지 않는다.
 */
export function safeReason(e) {
  const st = Number(e?.status);
  if (Number.isInteger(st) && st >= 100 && st <= 599) return String(st);
  for (const x of [e, e?.cause]) {
    if (typeof x?.code === "string" && NET_CODES.has(x.code)) return x.code;
  }
  for (const x of [e, e?.cause]) {
    const m = typeof x === "string" ? x : typeof x?.message === "string" ? x.message : "";
    const hit = (m.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? []).find((w) => NET_CODES.has(w));
    if (hit) return hit;
  }
  if (typeof e?.name === "string" && SAFE_NAMES.has(e.name)) return e.name;
  return "오류";
}

const REPORTED = new WeakSet();   // 이미 안전한 줄로 기록한 오류(최상위에서 다시 찍지 않음)

/** 최상위 실패 처리: 오류 원문·스택·속성을 찍지 않고 안전한 한 줄만(이미 기록한 오류는 생략). 종료 코드 1을 돌려준다. */
export function reportFatal(e, log = console.error) {
  if (!(e && typeof e === "object" && REPORTED.has(e))) log(`health: 실패 ${safeReason(e)}`);
  return 1;
}

/**
 * 2.89.1: 댓글이 성공한 뒤에만 알림 완료 상태를 저장(실패하면 다음 점검이 다시 알림). 댓글 성공 뒤 본문 저장만 실패하면 한 번 더 알릴 수 있음.
 * 알리기 전에는 '아직 못 알림' 상태(pending)를 먼저 저장한다. 회복 댓글이 실패하면 retry:true를 달아 Issue를 연 채 두고,
 * 조용한 시간의 🟢·🟡 점검은 그 상태를 그대로 보존해 아침 첫 🟢 점검이 다시 시도한다.
 */
export async function publish(gh, hubRepo, results, nowMs, log = console.log) {
  const list = (await gh.all(`/repos/${hubRepo}/issues?labels=${encodeURIComponent(HEALTH_LABEL)}&state=all&per_page=10`)).filter((i) => !i.pull_request);
  let issue = list.find((i) => i.state === "open") ?? null;
  const prev = readState(issue?.body);
  const level = overall(results);
  const keys = redKeys(results);
  const fresh = newKeys(prev, keys);
  const kind = decideNotify(prev, level, nowMs, keys, unkeyedRed(results));
  const hold = prev?.retry === true && !kind && level !== "red";
  const done = hold ? prev : nextState(prev, level, kind, nowMs, keys, unknownRepos(results), unkeyedRed(results));
  if (!issue && level === "green") { log("health: 🟢 이상 없음 (Issue 없음)"); return { level, kind: null }; }
  let pending = done;
  if (kind === "red") {
    const wasRed = prev?.level === "red";
    pending = { level: "red", notifiedDay: wasRed ? prev.notifiedDay ?? null : null, told: wasRed ? prev.told ?? true : false, toldKeys: wasRed ? prev.toldKeys ?? [] : [] };
  } else if (kind === "recovered") pending = { ...prev, retry: true };
  const body = reportBody(results, nowMs, pending);
  if (!issue) {
    try { await gh.post(`/repos/${hubRepo}/labels`, { name: HEALTH_LABEL, color: "0e8a16", description: "매일 건강검진 (자동)" }); } catch (e) { if (e.status !== 422) throw e; }
    issue = await gh.post(`/repos/${hubRepo}/issues`, { title: "[health] 매일 건강검진", body, labels: [HEALTH_LABEL] });
  } else await gh.patch(`/repos/${hubRepo}/issues/${issue.number}`, { body });
  if (kind) {
    try { await gh.post(`/repos/${hubRepo}/issues/${issue.number}/comments`, { body: notifyBody(hubRepo.split("/")[0], kind, results, fresh) }); }
    catch (e) { log(`health: 알림 댓글 실패 ${safeReason(e)}`); if (e && typeof e === "object") REPORTED.add(e); throw e; }
    await gh.patch(`/repos/${hubRepo}/issues/${issue.number}`, { body: reportBody(results, nowMs, done) });
  }
  // 전체 🟢이면 열린 Issue는 언제나 닫음(🟡로 열렸거나 🔴→🟡→🟢이어도). 멘션 알림은 🔴에서 나아졌을 때만(위 kind). 회복 댓글을 다시 시도할 때(hold)는 열어 둠.
  if (level === "green" && !hold) await gh.patch(`/repos/${hubRepo}/issues/${issue.number}`, { state: "closed", state_reason: "completed" });
  log(`health: ${ICON[level]} #${issue.number}${kind ? ` 알림=${kind}` : ""}`);
  return { level, kind, number: issue.number };
}

/**
 * 2.204.0: main의 마지막 판정이 실패면 { id, url, title, hours(첫 실패부터), over }, 아니면 null. 성공 뒤 처음 실패한 때부터 센다.
 * id = 그 앞 마지막 성공 실행(실패가 더 쌓여도 안 바뀜 → 한 번만 부름). 읽은 것 중에 성공이 없으면 null — 부르는 쪽이 따로 묻는다.
 * over = 읽은 만큼이 모두 차고 성공이 없어 실제로는 더 오래됐을 수 있음.
 * 12-23 ai-teaching main이 화면 검사 실패로 8시간 넘게 빨간데 아무도 몰랐다(그 밖의 실패는 3건이 쌓여야 노랑).
 */
export function mainCiFailure(runs, nowMs) {
  const done = (Array.isArray(runs) ? runs : []).filter((r) => r?.conclusion === "success" || FAILS.includes(r?.conclusion))
    .map((r) => ({ r, at: isoTime(r.created_at) })).filter((x) => Number.isFinite(x.at)).sort((a, b) => b.at - a.at);
  if (!done.length || done[0].r.conclusion === "success") return null;
  const ok = done.findIndex((x) => x.r.conclusion === "success");
  const first = done[(ok < 0 ? done.length : ok) - 1], last = done[0].r;
  return { id: ok < 0 ? null : done[ok].r.id, over: ok < 0 && runs.length >= MAIN_CI_RUNS, url: last.html_url, title: String(last.display_title ?? "").replace(/[\[\]|<>\n]/g, " ").slice(0, 60).trim(), hours: Math.max(0, Math.floor((nowMs - first.at) / 3600_000)) };
}

/** 2.204.0: 허브 지킴이 기록에서 읽은 일시정지 구간. 못 읽으면 [] — 예전 기준 그대로 판정(고장을 숨기지 않음). */
export async function readPauses(gh, hubRepo, sinceIso) {
  try { return pauseSpans(await gh.all(`/repos/${hubRepo}/actions/workflows/keeper.yml/runs?created=${encodeURIComponent(`>=${sinceIso}`)}`)); }
  catch (e) { console.log(`[health] 일시정지 기록 읽기 실패: ${e?.status ?? "오류"}`); return []; }
}

/** 2.219.0: 사용량 기록(orch:usage Issue)이 본 Codex 로그인 — true면 풀림, 기록이 아직 없으면 false, 못 읽으면 null. */
export async function readCodexLogin(gh, hubRepo) {
  try {
    const issue = ((await gh.get(`/repos/${hubRepo}/issues?labels=${encodeURIComponent("orch:usage")}&state=open&per_page=5`)) ?? []).find((i) => !i.pull_request);
    return readMarker(issue?.body ?? "", "usage")?.codex?.needsLogin === true;
  } catch (e) { console.log(`[health] 사용량 기록 읽기 실패: ${safeReason(e)}`); return null; }
}
/**
 * Codex 로그인이 풀리면 검수마다 Codex를 먼저 불러 실패하는데 상황판에만 작게 나왔다. 사람만 할 수 있으므로 허브 줄에 빨강으로 넣어 주인을 부른다.
 * 못 읽었으면(null) 나은 것이 아니라 모르는 것 — 읽기 실패(노랑)로 적어 앞에 알린 열쇠를 남긴다(nextState의 unknown).
 */
export function addCodexLogin(results, needsLogin, hubRepo) {
  const hub = results.find((r) => r.repo === hubRepo);
  if (needsLogin === false || !hub) return results;
  if (needsLogin == null) {
    hub.items.push({ level: "yellow", text: "Codex 로그인 상태(사용량 기록)를 못 읽음" });
    hub.error ??= "사용량 기록 읽기 실패"; if (hub.level === "green") hub.level = "yellow";
    return results;
  }
  hub.items.push({ level: "red", key: `codex-login:${hubRepo}`, text: `Codex 로그인이 풀림 — [codex-login](https://github.com/${hubRepo}/actions/workflows/codex-login.yml)을 Run workflow로 돌리고, 사용량 Issue에 올라오는 코드로 승인해 주세요(폰에서 됨)` });
  hub.level = "red";
  return results;
}

async function main() {
  const env = process.env;
  const hubRepo = env.GITHUB_REPOSITORY;
  const gh = client(env.GITHUB_TOKEN, hubRepo);
  const reg = JSON.parse(fs.readFileSync("docs/projects.json", "utf8"));
  const repos = [...new Set((reg.projects ?? []).map((p) => p?.repo).filter((r) => r && r !== reg.engine?.canaryRepo))];
  const now = Date.now();
  const paused = ["on", "true"].includes(String(env.ORCH_PAUSED ?? "").toLowerCase());
  const eng = reg.engine ?? {};
  const callers = Object.fromEntries((eng.workflows ?? []).map((f) => [f, projectCaller(fs.readFileSync(`.github/workflows/${f}`, "utf8"), { hub: reg.hub, ref: eng.stableRef })]));
  const ownDrift = !(await keeperReportsDrift(gh, hubRepo));   // 지킴이 Issue가 열려 있으면 그쪽 한 번만 알림
  const clones = parseClones(env.HEALTH_CLONES);   // health.yml이 얕게 받아 둔 저장소(안 쓰는 환경변수 판정용)
  const spans = await readPauses(gh, hubRepo, new Date(now - 2 * DAY).toISOString());
  const results = [];
  for (const r of repos) results.push(await checkRepo(gh, r, now, { hub: r === hubRepo, paused, spans, callers: ownDrift && !usesNext(reg, r) ? callers : null, envDir: clones[r] ?? null }));
  if (readSwitches(env).codex) addCodexLogin(results, await readCodexLogin(gh, hubRepo), hubRepo);   // 일부러 끈 동안에는 Codex를 부르지 않으니 알리지 않는다
  for (const r of results) for (const i of r.items) console.log(`${i.level === "red" ? "::error::" : i.level === "yellow" ? "::warning::" : ""}${r.repo}: ${i.text}`);
  await publish(gh, hubRepo, results, now);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => process.exit(reportFatal(e)));
