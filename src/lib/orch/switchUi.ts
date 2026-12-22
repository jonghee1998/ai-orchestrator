// AI 팀 탭 'AI ON/OFF' (모든 프로젝트에 한 번에 적용): 응답 → 사용자 문구, '모두 맞추기' 순차 저장.
// 화면(OrchSwitchesPanel)과 분리한 순수 함수라 DOM 없이 테스트한다.
import { FLAG_KEYS, switchChange, type MergedSwitches, type SwitchKey, type Switches } from "./model";
import type { SwitchAllRepoResult } from "./switchAll";

export type SwitchTone = "ok" | "warn";
export interface SwitchMessage { tone: SwitchTone; text: string }

/** 짧은 키 이름: 차이 줄·실패 메시지에 쓴다. */
/** 스위치 이름: 카드 행 제목·차이 줄·실패 메시지가 모두 이것을 쓴다(2.104.0 이름 정리). */
export const SWITCH_LABEL: Record<SwitchKey, string> = { sonnet: "Claude Sonnet", opus: "Claude Opus", fable: "Claude Fable", codex: "Codex 검수", codexDev: "Codex 대체 개발", paused: "전체 일시정지", auto: "자동 모드" };

/**
 * 스위치마다 이름 아래 작은 한 줄(사용자가 정한 문구 12-18). 엔진의 실제 대체 순서와 같아야 한다:
 * models.resolveModel(Sonnet↔Opus, Fable→Opus), core.reviewRoute(Codex→Opus), core.pickImpl(Codex 대체 개발), gateReason(일시정지).
 */
export const SWITCH_HINT: Record<SwitchKey, string> = {
  sonnet: "켜짐: 구현 담당 / 꺼짐: Opus가 대신 구현",
  opus: "켜짐: 어려운 구현 담당 / 꺼짐: Sonnet이 대신 구현",
  fable: "켜짐: 분석·설계 담당 / 꺼짐: Opus가 대신 분석",
  codex: "켜짐: Codex가 검수 / 꺼짐: Opus가 대신 검수",
  codexDev: "켜짐: Claude 한도 차면 Codex가 구현 / 꺼짐: Claude 한도 차면 멈춤",
  paused: "운영 중: 평소대로 / 멈춤: 새 일 전부 멈춤",
  auto: "켜짐: 시작·반영 자동 / 꺼짐: 직접 눌러야 시작·반영",
};

/** 2.104.4: 화면에는 켜짐 한 줄·꺼짐 한 줄로 나눠 보여 준다(사용자 12-18 "켜짐 한 줄, 꺼짐 한 줄"). 문구 원본은 SWITCH_HINT 하나. */
export function switchHintLines(k: SwitchKey): [string, string] {
  const [on, off] = SWITCH_HINT[k].split(" / ");
  return [on, off];
}

export const WRITE_UNCONFIGURED_TEXT = "서버에 쓰기 토큰(ORCH_GITHUB_TOKEN)이 없어 읽기만 가능합니다.";

const short = (repo: string) => repo.split("/")[1] ?? repo;

/** POST /api/orch { key, value, scope: "all" } 의 HTTP 상태와 본문. status 0 = 네트워크 오류. */
export interface SwitchAllResponse { status: number; body: unknown }

function bodyResults(body: unknown): SwitchAllRepoResult[] | null {
  const r = (body as { results?: unknown } | null)?.results;
  return Array.isArray(r) ? (r as SwitchAllRepoResult[]) : null;
}
function bodyError(res: SwitchAllResponse): string {
  if (res.status === 0) return "네트워크 오류";
  const b = res.body as { detail?: unknown; error?: unknown } | null;
  return typeof b?.detail === "string" ? b.detail : typeof b?.error === "string" ? b.error : `HTTP ${res.status}`;
}

/**
 * 한 번의 scope all 저장 결과 → 문구. 전체 성공 문구('{n}개 프로젝트에 적용')는 모든 저장소가 저장·깨우기 성공일 때만.
 * 503 = 쓰기 토큰 없음, 다른 오류 상태 = '저장 실패 · 사유', 빈 대상 = '적용할 프로젝트 없음'.
 */
export function switchResultMessage(res: SwitchAllResponse): SwitchMessage {
  if (res.status === 503) return { tone: "warn", text: `저장 실패 · ${WRITE_UNCONFIGURED_TEXT}` };
  const results = res.status === 200 ? bodyResults(res.body) : null;
  if (!results) return { tone: "warn", text: `저장 실패 · ${bodyError(res)}` };
  if (results.length === 0) return { tone: "warn", text: "적용할 프로젝트 없음" };
  const failed = results.filter((r) => !r.saved);
  const noWake = results.filter((r) => r.saved && !r.woke);
  if (failed.length) {
    const parts = failed.map((r) => `${short(r.repo)} · ${r.error ?? "저장 실패"}`);
    if (noWake.length) parts.push(`즉시 실행 요청 실패 ${noWake.map((r) => short(r.repo)).join(", ")}`);
    return { tone: "warn", text: `${failed.length === results.length ? "모두 실패" : "일부 실패"}: ${parts.join(" / ")}` };
  }
  if (noWake.length) return { tone: "warn", text: `저장 ${results.length}개 · 즉시 실행 요청 실패 ${noWake.length}개` };
  return { tone: "ok", text: `${results.length}개 프로젝트에 적용` };
}

/** 카드 위 경고 한 줄: '일부 프로젝트 값이 다름: Codex(orch-second) · Opus(a, b)'. 다름이 없으면 null. */
export function differsText(differs: MergedSwitches["differs"]): string | null {
  if (!differs.length) return null;
  return `일부 프로젝트 값이 다름: ${differs.map((d) => `${SWITCH_LABEL[d.key]}(${d.repos.map(short).join(", ")})`).join(" · ")}`;
}

/** '모두 맞추기' 키 하나의 결과. rejected = switchChange 거부 또는 요청 실패 사유(그 키는 쓰지 않았거나 결과를 모름). */
export interface AlignKeyResult { key: SwitchKey; rejected?: string; results: SwitchAllRepoResult[] }

export type SwitchPoster = (key: SwitchKey, value: boolean) => Promise<SwitchAllResponse>;

/**
 * 다른 키만 기준 값(value)으로 차례로 scope all 저장. 한 키가 거부·실패해도 그 키만 실패로 남기고 다음 키를 계속한다.
 * 순서는 FLAG_KEYS 순서.
 */
export async function alignSwitches(value: Switches, differs: MergedSwitches["differs"], post: SwitchPoster): Promise<AlignKeyResult[]> {
  const out: AlignKeyResult[] = [];
  const keys = FLAG_KEYS.filter((k) => differs.some((d) => d.key === k));
  for (const key of keys) {
    const v = value[key];
    const check = switchChange(key, v);
    if (!check.ok) { out.push({ key, rejected: check.error, results: [] }); continue; }
    let res: SwitchAllResponse;
    try { res = await post(key, v); } catch { res = { status: 0, body: null }; }
    const results = res.status === 200 ? bodyResults(res.body) : null;
    if (!results) out.push({ key, rejected: res.status === 503 ? "쓰기 토큰 없음" : bodyError(res), results: [] });
    else if (!results.length) out.push({ key, rejected: "적용할 프로젝트 없음", results: [] });
    else out.push({ key, results });
  }
  return out;
}

/** '모두 맞추기' 결과 → 한 문구. 실패는 '키: 저장소(저장 실패|즉시 실행 실패)' 또는 '키: 거부(사유)'로 식별. */
export function alignResultMessage(list: AlignKeyResult[]): SwitchMessage {
  if (!list.length) return { tone: "ok", text: "맞출 값이 없습니다" };
  const bad: string[] = [];
  for (const k of list) {
    const label = SWITCH_LABEL[k.key];
    if (k.rejected) { bad.push(`${label}: 거부(${k.rejected})`); continue; }
    const fails = k.results.filter((r) => !r.saved || !r.woke).map((r) => `${short(r.repo)}(${!r.saved ? "저장 실패" : "즉시 실행 실패"})`);
    if (fails.length) bad.push(`${label}: ${fails.join(", ")}`);
  }
  if (bad.length) return { tone: "warn", text: `일부 실패: ${bad.join(" / ")}` };
  return { tone: "ok", text: `모두 맞춤 · ${list.map((k) => SWITCH_LABEL[k.key]).join(", ")}` };
}
