import type { AgentId, AgentRow } from "./agents";
import { heldLaneText, type OrchRun, type RepoView } from "./model";

// '모름'(읽기 실패·형식 깨짐·잘린 목록)을 '쉬는 중'·'없음'으로 보여 주지 않기 위한 순수 문구 함수. I/O 없음.

type R = Partial<Pick<RepoView, "runs" | "runsError" | "switchesError" | "aiJobsError" | "usage" | "usageError" | "retroError">> & { repo: string };

const short = (repo: string) => repo.split("/")[1] ?? repo;
const UNKNOWN = "확인 불가";
const anyRunsError = (repos: R[]) => repos.some((v) => v.runsError);

/** AI 팀 '지금 일하는 AI' 제목 아래 오류 줄 (저장소 순서, 오류 없으면 빈 배열). */
export function agentsReadLines(repos: R[]): string[] {
  const out: string[] = [];
  for (const v of repos) {
    const n = short(v.repo);
    if (v.runsError) out.push(`${n} 작업 불러오기 실패 · ${v.runsError}`);
    if (v.aiJobsError) out.push(`${n} Actions AI 작업 불러오기 실패 · ${v.aiJobsError}`);
    if (v.switchesError) out.push(`${n} 스위치 불러오기 실패 · ${v.switchesError} (모두 켜짐으로 계산)`);
    for (const r of v.runs ?? []) if (r.lanesError) out.push(`${n} #${r.number} 동시 진행 스텝을 읽지 못해 일부만 표시`);
  }
  return out;
}

/** 맡은 일이 없는 행의 글. 읽지 못한 것이 있으면 '쉬는 중'이라 단정하지 않는다. */
export function idleText(agent: AgentId, repos: R[]): string {
  if (anyRunsError(repos)) return UNKNOWN;
  // planner 실행은 Sonnet·Codex도 하므로 user 줄 말고는 모두 모름.
  if (agent !== "user" && repos.some((v) => v.aiJobsError)) return UNKNOWN;
  return "쉬는 중";
}

/** 일이 없는 프로젝트의 글. 그 프로젝트의 작업을 읽지 못했으면 '쉬는 중'이라 단정하지 않는다. */
export function idleProjectText(v: R | undefined): string {
  return v?.runsError || v?.aiJobsError ? UNKNOWN : "쉬는 중";
}

/** 일하지 않는 AI를 글('쉬는 AI'·'확인 불가'·'OFF')마다 한 줄로 모은다. 사용자는 할 일이 없다고 확인되면 뺀다(쉬는 AI가 아님). */
export function idleGroups(rows: AgentRow[], repos: R[]): { text: string; agents: AgentId[] }[] {
  const out = new Map<string, AgentId[]>();
  for (const r of rows) {
    if (!r.off && r.items.length) continue;
    const unknown = idleText(r.agent, repos) === UNKNOWN;
    if (r.agent === "user" && !unknown) continue;
    const text = r.off ? "OFF" : unknown ? UNKNOWN : "쉬는 AI";
    out.set(text, [...(out.get(text) ?? []), r.agent]);
  }
  return ["쉬는 AI", UNKNOWN, "OFF"].flatMap((text) => (out.has(text) ? [{ text, agents: out.get(text)! }] : []));
}

type E = Partial<Pick<RepoView, "runsError" | "plansError" | "ideasError" | "brokenPlans" | "plansHidden">>;

/** 계획 쪽을 다 읽지 못했는지: 작업·계획 읽기 오류, 형식을 읽지 못한 계획, 상한에 가려진 계획. */
export function plansUnknown(v: E): boolean {
  return !!(v.runsError || v.plansError || (v.brokenPlans?.length ?? 0) > 0 || (v.plansHidden ?? 0) > 0);
}

/** 프로젝트 카드 칸 n(1 검토·2 계획·3 개발·4 통합)이 읽지 못한 데이터에 기대는지. 시작 전 작업도 계획 칸에 들어가 2는 plansUnknown을 본다. */
export function columnUnknown(v: E, n: number): boolean {
  if (n === 1) return !!v.ideasError;
  if (n === 2) return plansUnknown(v);
  if (n === 3 || n === 4) return !!v.runsError;
  return false;
}

/** 카드 머리 '남은 할 일' 글. left=null은 '항목 없음'이라, 읽지 못했으면 '없음'이라 하지 않는다. */
export function remainingHeadText(left: number | null, v: E): string {
  const unknown = plansUnknown(v);
  if (left === null) return unknown ? "남은 할 일 확인 불가" : "남은 할 일 없음";
  return unknown ? `남은 할 일 ${left}과정 · 일부 확인 불가` : `남은 할 일 ${left}과정`;
}

/** 카드 머리 '단계 a/b 완료 · ' 글. 단계는 작업(run) 연결로 세므로 runsError일 때만 믿을 수 없다. */
export function phaseHeadText(phaseCount: { done: number; total: number }, hasPhases: boolean, v: E): string {
  if (!hasPhases) return "";
  if (v.runsError) return "단계 확인 불가 · ";
  return `단계 ${phaseCount.done}/${phaseCount.total} 완료 · `;
}

/** 단계 묶음의 '예정' 표시 글. 작업을 못 읽었으면 예정인지 모른다. */
export function phaseUpcomingText(v: E): string {
  return v.runsError ? UNKNOWN : "예정";
}

export function runsReadLines(repos: R[]): string[] {
  return repos.filter((v) => v.runsError).map((v) => `${short(v.repo)} 작업 불러오기 실패 · ${v.runsError}`);
}

export function decisionsEmptyText(repos: (R & E)[]): string {
  if (anyRunsError(repos)) return "확인 불가 — 작업을 읽지 못한 프로젝트가 있습니다.";
  if (repos.some((v) => (v.brokenPlans?.length ?? 0) > 0)) return "형식을 읽지 못한 계획이 있습니다 — 승인 대기 계획 칸을 확인하세요.";
  return "없음 — 모든 작업이 자동으로 진행 중입니다.";
}

/** 승인 대기 계획 칸에 '없음'을 보여도 되는지: 계획·깨진 계획·숨은 수·오류가 모두 없을 때만. 옛 응답처럼 두 칸이 없으면 비어 있는 것으로 본다. */
export function plansEmpty(repos: (Pick<RepoView, "repo"> & Partial<Pick<RepoView, "plans" | "plansError" | "brokenPlans" | "plansHidden">>)[]): boolean {
  return repos.every((v) => !(v.plans?.length ?? 0) && !(v.brokenPlans?.length ?? 0) && !(v.plansHidden ?? 0) && !v.plansError);
}

/** 상한에 가려진 승인 대기 계획 수 글. 0 이하·없음이면 null. */
export function hiddenPlansText(repo: string, n: number | undefined): string | null {
  return typeof n === "number" && n > 0 ? `${short(repo)} 승인 대기 계획 ${n}개 더 있음` : null;
}

/** PM 브리핑 '결정 필요' 목록에 남길 run: 사용자 확인 필요·대기(held·일부 레인)·저절로 이어질 멈춤(blockedWait). 받은 순서 그대로, 입력은 바꾸지 않음. */
export function decisionRuns(runs: OrchRun[]): OrchRun[] {
  return runs.filter((r) => r.needsUser || !!r.held || !!heldLaneText(r) || !!r.blockedWait);
}

export function decisionsCountText(needsCount: number, repos: R[]): string {
  return anyRunsError(repos) && needsCount === 0 ? UNKNOWN : String(needsCount);
}

/** 사용량 기록은 계정 전체 공용이라 한 곳이라도 있으면 오류 줄을 내지 않는다. */
export function usageReadLines(repos: R[]): string[] {
  if (repos.some((v) => v.usage)) return [];
  return repos.filter((v) => v.usageError).map((v) => `${short(v.repo)} 사용량 기록 불러오기 실패 · ${v.usageError}`);
}

export function usageEmptyText(repos: R[]): string {
  return usageReadLines(repos).length
    ? "사용량 기록을 확인할 수 없습니다."
    : "아직 사용량 기록이 없습니다. 엔진의 usage 작업이 처음 돌면 표시됩니다.";
}

export function retroEmptyText(repos: R[]): string {
  const err = repos.find((v) => v.retroError)?.retroError;
  return err ? `회고 불러오기 실패 · ${err}` : "아직 회고가 없습니다. 매주 일요일 01:00에 지난 7일을 돌아봅니다.";
}
