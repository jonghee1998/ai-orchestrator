// 엔진 2.141.0 순찰 G11: 엔진을 거치지 않고 들어온 PR을 찾아 알린다.
// 계기(12-19): 퀀트 채널 작업이 계획(orch:go)도 PM PR(orch:pm, pm-merge 검수·CI·화면 시안)도 아닌 PR(#557·#558·#560·#562)로
// 직접 반영했고, 화면 시안도 엔진 밖에서 크롬으로 찍었다. 사용자: "다른 프로젝트에서 시키는 모든 일은 이 오케스트레이터 팀 기반이고,
// 이 엔진에 있는 설정이 다 따라가야지".
// - 엔진 PR = 갈래가 orch/(계획의 스텝·최종 PR)이거나 orch:pm 라벨(pm-merge가 검수·CI·화면 시안을 거쳐 합침). 봇(dependabot 등)은 뺌.
// - 열린 엔진 밖 PR에는 orch:pm을 붙여 pm-merge 규칙(재발 방지·CI·검수·화면 시안)을 따르게 하고, 이미 반영된 것은 알림에 남긴다.
import { filesHitGlobs } from "./tool-guide.mjs";
import { TIMERS } from "./reconcile.mjs";
import { FILES_CUT } from "./screen-gate.mjs";

export const OUTSIDE_LABEL = "orch:outside";
export const OUTSIDE_MARK = "<!-- orch-outside-work:v1 -->";
export const PM_LABEL = "orch:pm";

export function isEnginePr(pr) {
  if (!pr) return true;
  if (String(pr.head?.ref ?? "").startsWith("orch/")) return true;
  if ((pr.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === PM_LABEL)) return true;
  if (pr.user?.type === "Bot") return true;
  return false;
}

/** 지난 windowMin 안에 열렸거나 반영된 엔진 밖 PR(닫히기만 한 것은 뺌). */
export function outsidePrs(prs, { nowMs = Date.now(), windowMin = TIMERS.outsideWindowMin } = {}) {
  const since = nowMs - windowMin * 60_000;
  return (prs ?? []).filter((p) => {
    if (isEnginePr(p)) return false;
    if (p.state === "open") return true;
    return !!p.merged_at && Date.parse(p.merged_at) >= since;
  });
}

/** 알림 본문에 이미 적힌 PR 번호. */
export function listedNumbers(body) {
  return new Set([...String(body ?? "").matchAll(/^- #(\d+) /gm)].map((m) => Number(m[1])));
}

/**
 * 2.204.0: 이제 닫아도 되는 알림인가 — 적힌 PR이 모두 닫혔고(합쳐졌거나 버려짐) 마지막으로 적은 지 outsideCloseMin이 지남.
 * 막 닫힌 PR이 있으면 더 기다린다: 순찰이 보는 창(outsideWindowMin) 안이면 알림을 닫자마자 같은 PR을 새 알림으로 또 적는다.
 * 전에는 아무도 안 닫아 확인할 것이 없는 알림이 계속 열려 있었다(퀀트 #572 12-19부터, 허브 #831).
 * @param {{body?: string, updated_at?: string}|null} issue
 * @param {{number: number, state: string}[]} prs 적힌 PR들의 지금 상태. 못 읽은 것이 있으면(빠짐) 닫지 않는다.
 */
export function noticeSettled(issue, prs, nowMs = Date.now()) {
  const nums = [...listedNumbers(issue?.body)];
  if (!nums.length || !noticeOld(issue, nowMs)) return false;
  const by = new Map((prs ?? []).filter(Boolean).map((p) => [p.number, p]));
  return nums.every((n) => by.get(n)?.state === "closed" && !(nowMs - Date.parse(by.get(n).closed_at ?? "") < TIMERS.outsideWindowMin * 60_000));
}
export const noticeOld = (issue, nowMs = Date.now()) => nowMs - Date.parse(issue?.updated_at ?? "") >= TIMERS.outsideCloseMin * 60_000;

export function outsideLine(pr, uiFiles = []) {
  const how = pr.state === "open" ? "열림 → orch:pm을 붙여 엔진 규칙(검수·CI·화면 시안)으로 돌림" : `반영됨 ${String(pr.merged_at ?? "").slice(0, 16).replace("T", " ")}Z — 엔진 검수·화면 시안 없이 들어감`;
  const ui = uiFiles[0] === FILES_CUT ? ` · 화면 파일 ${FILES_CUT}` : uiFiles.length ? ` · 화면 파일 ${uiFiles.length}개(${uiFiles.slice(0, 3).map((f) => `\`${f}\``).join(", ")}${uiFiles.length > 3 ? " …" : ""})` : "";
  return `- #${pr.number} ${String(pr.title ?? "").replace(/\s+/g, " ").slice(0, 80)} — 갈래 \`${pr.head?.ref ?? "?"}\` · ${how}${ui}`;
}

export function outsideBody(lines) {
  return [
    OUTSIDE_MARK,
    "엔진 순찰(G11, 엔진 2.141.0)이 계획(`orch:go`)도 PM PR(`orch:pm`)도 아닌 경로로 들어온 PR을 찾았습니다.",
    "이 저장소의 일은 엔진을 거쳐야 엔진 설정(검수·CI·사파리 화면 검사·화면 시안 확인)이 따라갑니다. 다른 채널·작업은 직접 PR을 열지 말고 계획 Issue(`orch:go`)나 `orch:pm` PR로 돌려 주세요.",
    "",
    ...lines,
  ].join("\n");
}

export const uiOf = (files, impact) => filesHitGlobs(files ?? [], (impact?.uiPaths ?? []).filter((x) => typeof x === "string"));
