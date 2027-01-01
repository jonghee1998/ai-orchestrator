// Claude 주간 사용량 잠금의 상황판 쪽: 보여 줄 글과 고를 수 있는 %. 라벨을 읽고 잠겼는지 정하는 것은 week.js 하나이고, 엔진도 같은 파일을 쓴다.
// 잠긴 동안은 Claude·Codex 모두 새 작업을 시작하지 않는다(하던 작업 하나는 끝냄) — 사용자 결정 2026-12-18.
import { newest, weekly, type Reading as WeekReading } from "./week";

export type { WeekReading };
export const HUB_REPO = "jonghee1998/ai-orchestrator";
export const SANDBOX_REPO = "jonghee1998/orch-sandbox";
export const WEEKLY_CAP_STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;
export const WEEKLY_CAP_LABEL = "orch:claude-cap";
export const WEEKLY_MEMO_LABEL = "orch:claude-week";

/** 상황판에서 고를 수 있는 값만. 라벨에 직접 적은 값(75% 같은 것)은 그대로 읽고 보여 준다. */
export function validCap(v: unknown): number | null {
  const s = String(v ?? "").trim();
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return (WEEKLY_CAP_STEPS as readonly number[]).includes(n) ? n : null;
}

/** 상황판에 보여 줄 잠금 상태. */
export interface WeeklyLockView { cap: number; stored: string; reading: WeekReading | null; locked: boolean; capUntil: string | null }

export function weeklyLockView(capRaw: unknown, readings: readonly (WeekReading | null | undefined)[], nowMs = Date.now()): WeeklyLockView {
  const w = weekly(capRaw, readings, nowMs);
  return { cap: w.limit, stored: String(capRaw ?? "").trim(), reading: newest(readings, nowMs), locked: w.shut, capUntil: w.until };
}

/** "12/25 0시" 또는 "12/25 0시 30분" (한국 시각). */
export function kstShort(iso: string): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t + 9 * 3600_000);
  const min = d.getUTCMinutes();
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${d.getUTCHours()}시${min ? ` ${min}분` : ""}`;
}

/**
 * 2.104.0 AI ON/OFF 카드 맨 위 '주간 잠금' 두 줄(사용자가 정한 문구 12-18).
 *   state: "현상태: 운영 중" | "현상태: 주간 허용 한도 초과로 멈춤"
 *   hint : "한도가 찼을 경우: % 올리거나 {초기화 시각} 초기화 예정" (2.104.4: 잠김 여부와 상관없이 공지처럼 항상) — 시각은 Claude가 알려 준 이번 주 초기화 시각(매주 바뀜, 고정값 아님).
 */
export function weeklyLockLines(lock: Pick<WeeklyLockView, "locked" | "reading" | "capUntil">): { state: string; hint: string } {
  const state = `현상태: ${lock.locked ? "주간 허용 한도 초과로 멈춤" : "운영 중"}`;
  const when = kstShort(lock.reading?.resetsAt ?? lock.capUntil ?? "");
  // 2.104.4: 운영 중이든 멈춤이든 공지처럼 항상 보이는 안내(사용자 12-18 "한도가 찼을 경우: 하고 공지처럼 상시로").
  return { state, hint: when ? `한도가 찼을 경우: % 올리거나 ${when} 초기화 예정` : "한도가 찼을 경우: % 올리거나 주간 초기화 때 초기화 예정(시각 확인 중)" };
}

/** 주간 잠금 저장(POST claude-cap) 결과를 화면 문구로. 2.104.1: week_unknown은 영문 코드 대신 안내 문장. */
export function weeklyCapSaveText(httpOk: boolean, body: { ok?: boolean; cap?: number; error?: string } | null, writeUnconfiguredText: string): string {
  if (httpOk && body?.ok) return `${body.cap}%로 저장했어요`;
  const error = body?.error;
  if (error === "write_unconfigured") return writeUnconfiguredText;
  if (error === "week_unknown") return "주간 초기화 시각을 아직 몰라 저장하지 않았어요 · 잠시 뒤 다시 골라 주세요";
  return error ? `저장 실패 · ${error}` : "저장 실패";
}
