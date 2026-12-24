// 한 줄(2.260.0, 스위치 ORCH_ONE_QUEUE) — 저장소마다 '다음 할 일'을 정하는 실행을 한 번에 하나만 돌린다.
// 전에는 이벤트마다 줄이 따로라(Issue·스텝 PR·최종 PR·순찰) 여러 실행이 같은 계획을 함께 정했다. 12-24 08:41Z 퀀트 #785는 검수 이벤트와 순찰이
// 같은 FAIL을 7초 차이로 처리해 고치는 AI가 둘 돌았고, 12-13~24 엔진 변경 172개 중 35개가 이런 겹침과 놓친 이벤트를 잇는 고침이었다.
// 켜면 이벤트는 '깨우기'일 뿐이다. 깨어난 실행은 무엇이 깨웠는지 보지 않고 GitHub의 지금 모습(라벨·상태·PR·실행 목록)만 읽어 모든 계획을 차례로 본다.
// 그래서 도는 동안 온 이벤트 여럿이 대기 칸 하나로 합쳐져도 잃는 것이 없다. 이벤트에만 실려 오던 정보를 지금 모습에서 읽는 판단이 여기 있다(읽기·쓰기는 main.mjs).
import { hasLabel, LABELS } from "./core.mjs";
import { labelNames, TIMERS, ENDED } from "./reconcile.mjs";

/** 워크플로의 줄 이름 식(== 'on')과 같은 판단이어야 한다 — GitHub 식은 대소문자를 가리지 않는다. */
export const oneQueue = (env = {}) => String(env.ORCH_ONE_QUEUE ?? "").toLowerCase() === "on";

const isOf = (x, event, name) => x?.event === event && x.label?.name === name;
/** who가 이 라벨을 마지막으로 붙인 때(ms), 없으면 NaN. live면 마지막으로 뗀 뒤에 붙인 것만 = 지금 붙어 있는 라벨이 who의 것인가. */
export function labeledAt(events, name, who, live = false) {
  const all = events ?? [], from = live ? all.findLastIndex((x) => isOf(x, "unlabeled", name)) + 1 : 0;
  return Date.parse(all.slice(from).findLast((x) => isOf(x, "labeled", name) && x.actor?.login === who)?.created_at);
}

/** 지금 붙어 있는 라벨을 붙인 기록이 목록에 있나(누가 붙였든) — 마지막으로 뗀 뒤의 것만. */
const shown = (events, name) => (events ?? []).findLastIndex((x) => isOf(x, "labeled", name)) > (events ?? []).findLastIndex((x) => isOf(x, "unlabeled", name));

/** 닫힌 Issue에 닫은 뒤(같은 초는 아님) 이 라벨을 붙였나. 닫은 때나 붙인 기록을 모르면 아니다. */
export const labeledAfterClose = (issue, events, name) => Date.parse((events ?? []).findLast((x) => x?.event === "labeled" && x.label?.name === name)?.created_at) > Date.parse(issue?.closed_at ?? "");

/** 이벤트 목록까지 읽어 볼 Issue인가: 시작·취소 라벨이 붙은 Issue(소유자가 쓴 것만 — 공개 저장소). 닫힌 것은 부른 쪽이 orch:go가 남은 것만 넘긴다. */
export function hasSignal(issue, owner) {
  if (!issue || issue.pull_request || !owner || issue.user?.login !== owner) return false;
  const l = labelNames(issue);
  return l.includes("orch:go") || l.includes("orch:cancel");
}

/**
 * 시작·취소 라벨이 지금 뜻하는 것: "cancel" | "start" | "restart"(취소하고 새로 시작) | null. 소유자가 붙인 것만 센다 — 소유자의 옛 기록이 있어도 떼어진 뒤 남이 다시 붙인 라벨은 아니다.
 * 취소가 이번 진행보다 뒤(마지막 시작 라벨이나 시작 시각보다 나중)면 취소, 그 위에 시작이 붙어 있으면 둘 다(두 신호가 한 실행에 합쳐져도 취소를 잃지 않게). 그 전에 붙은 취소는 이미 지난 것이라 없는 셈.
 * 이미 '취소됨'인데 라벨이 남았으면 취소하던 실행이 끝을 못 낸 것 — 같은 답을 돌려줘 마저 하게 한다(cancel이 이어 함).
 * 라벨은 보이는데 붙인 기록이 아직 없으면 "unknown" — 이번 실행은 그 계획을 건드리지 않고 다음 실행에 맡긴다(null은 '할 일이 없음을 앎').
 */
export function labelAct(issue, events, owner, st = null) {
  const l = labelNames(issue), go = l.includes("orch:go") && Number.isFinite(labeledAt(events, "orch:go", owner, true));
  if (["orch:go", "orch:cancel"].some((name) => l.includes(name) && !shown(events, name))) return "unknown";
  if (l.includes("orch:cancel")) {
    const stop = labeledAt(events, "orch:cancel", owner, true), lastGo = labeledAt(events, "orch:go", owner);
    const place = (name) => (events ?? []).findLastIndex((x) => isOf(x, "labeled", name) && x.actor?.login === owner);   // 라벨 시각은 초 단위라 같은 초에 붙인 둘은 기록에 적힌 차례로
    const live = !!st && !ENDED.includes(st.status);
    if (Number.isFinite(stop) && place("orch:cancel") > place("orch:go")) return "cancel";
    if ((live && stop > Date.parse(st.startedAt ?? "")) || (go && Number.isFinite(stop) && st?.status === "cancelled")) return go ? "restart" : "cancel";
  }
  return go ? "start" : null;
}

/** 성공한 순찰이 TIMERS.patrolLateMin분 안에 하나도 없나. workflow_dispatch는 검수 끝 깨우기에도 쓰여 순찰로 세지 않는다. 목록을 못 읽었으면(null) 아니다. */
export const patrolLate = (runs, nowMs = Date.now()) => Array.isArray(runs)
  && !runs.some((r) => ["schedule", "push", "repository_dispatch"].includes(r?.event) && nowMs - Date.parse(r.run_started_at ?? r.created_at) < TIMERS.patrolLateMin * 60_000);

const skewMs = () => Number(process.env.ORCH_CLOCK_SKEW_MS ?? 5000);   // 요청을 적은 시계(러너)와 GitHub 시계의 차이(시험에서는 0)
/** 제목이 맞고 since 뒤에 만들어진 실행이 모두 끝났으면 마지막 것, 아니면(없음·아직 돎·시각 모름) null. */
function allEnded(runs, title, since) {
  const from = Date.parse(since ?? "");
  if (!Number.isFinite(from)) return null;
  const mine = (runs ?? []).filter((r) => title.test(r?.display_title ?? "") && Date.parse(r.created_at) >= from - skewMs());
  if (!mine.length || mine.some((r) => r.status !== "completed")) return null;
  return mine.reduce((a, b) => (Date.parse(b.created_at) >= Date.parse(a.created_at) ? b : a));
}

/** 이 PR에 부른 검수 실행이 모두 끝났나(ended = 끝나면서 엔진을 깨운 실행 번호: 마지막 일이 깨우기라 목록에는 아직 도는 것으로 보인다) → evaluatePR·evaluateFinal이 받는 값(판정 글이 없을 때만 '판정 없이 끝남'으로 쓰인다). */
export function reviewFacts(runs, st, n, pr, ended = "") {
  const r = allEnded((runs ?? []).map((x) => (ended && String(x?.id) === String(ended) ? { ...x, status: "completed" } : x)), new RegExp(`#${n} pr ${pr}( |$)`), st?.reviewRequestedAt);
  return r ? { reviewRunFailed: true, reviewRunAt: r.created_at } : {};
}

/** 닫힌 계획이지만 깨어난 실행이 할 일이 없나(목록의 모습만으로 — 깰 때마다 하나씩 다시 읽지 않게): 닫은 채 합치다 멈춰 사람을 기다리는 것, 순찰 G12가 마무리할 완료 계획. */
export function closedIdle(issue, st) {
  const signal = ["orch:go", "orch:cancel", "orch:starting", "orch:wait"].some((x) => hasLabel(issue, x)), blocked = hasLabel(issue, LABELS.blocked);
  if (!st || signal) return false;
  return st.status === "blocked" ? !!issue.closed_at && st.landing === issue.closed_at && blocked : st.status === "done" && !blocked;
}

/** 이번에 맡긴 구현·수정 실행이 모두 끝났고 마지막이 성공이 아니면 그 실행, 아니면 null(성공은 publish가 이미 처리했거나 버린 것). */
export function failedWork(runs, st, n) {
  const r = allEnded(runs, new RegExp(`#${n} (?:implement|fix) step ${st?.step}( |$)`), [st?.dispatchedAt, st?.requestedAt].filter((x) => Number.isFinite(Date.parse(x ?? ""))).sort().at(-1));   // 새로 시작했는데 아직 못 맡겼으면 dispatchedAt은 앞 시작의 것이다
  return r && r.conclusion !== "success" ? r : null;
}
