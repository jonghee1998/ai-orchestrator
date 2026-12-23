import type { AgentId } from "./agents";
import type { RepoView } from "./model";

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
  if ((agent === "opus" || agent === "fable") && repos.some((v) => v.aiJobsError)) return UNKNOWN;
  return "쉬는 중";
}

export function runsReadLines(repos: R[]): string[] {
  return repos.filter((v) => v.runsError).map((v) => `${short(v.repo)} 작업 불러오기 실패 · ${v.runsError}`);
}

export function decisionsEmptyText(repos: R[]): string {
  return anyRunsError(repos) ? "확인 불가 — 작업을 읽지 못한 프로젝트가 있습니다." : "없음 — 모든 작업이 자동으로 진행 중입니다.";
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
