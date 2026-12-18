// Claude 주간 사용량 잠금 (엔진 2.103.0) — 상황판 쪽. 규칙은 scripts/orch/core.mjs 와 같다
// (validCap·capFor·capValue·parseWeekMemo·pickWeekReading·weeklyLockReason). weeklyLock.test.ts 가 엔진과 대조한다.
//   잠금 %   : 허브 라벨 orch:claude-cap 설명 "<pct>@<그 주 초기화 ISO>". 10단위만. 그 주가 지나면 기본 50.
//   사용량   : 저장소마다 라벨 orch:claude-week 설명 "7일 63% · 초기화 <ISO> · 확인 <ISO>".
// 잠긴 동안은 Claude·Codex 모두 새 작업을 시작하지 않는다(하던 작업 하나는 끝냄) — 사용자 결정 2026-12-18.

export const HUB_REPO = "jonghee1998/ai-orchestrator";
export const SANDBOX_REPO = "jonghee1998/orch-sandbox";
export const WEEKLY_CAP_DEFAULT = 50;
export const WEEKLY_CAP_STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;
export const WEEKLY_CAP_LABEL = "orch:claude-cap";
export const WEEKLY_MEMO_LABEL = "orch:claude-week";
const WEEK_AHEAD_MAX_MS = 8 * 24 * 3600_000;

export interface WeekReading { pct: number; resetsAt: string; checkedAt: string }

const isoOk = (v: unknown): number | null => { const t = Date.parse(String(v ?? "")); return Number.isFinite(t) ? t : null; };

export function validCap(v: unknown): number | null {
  const s = String(v ?? "").trim();
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return (WEEKLY_CAP_STEPS as readonly number[]).includes(n) ? n : null;
}

export function capFor(raw: unknown, nowMs = Date.now()): number {
  const m = /^(\d{1,3})@(\S+)$/.exec(String(raw ?? "").trim());
  const pct = m ? validCap(m[1]) : null;
  const until = m ? isoOk(m[2]) : null;
  if (pct == null || until == null || nowMs >= until || until - nowMs > WEEK_AHEAD_MAX_MS) return WEEKLY_CAP_DEFAULT;
  return pct;
}

export function capValue(pct: unknown, resetsAt: unknown, nowMs = Date.now()): string | null {
  const p = validCap(pct);
  if (p == null) return null;
  let t = isoOk(resetsAt);
  if (t == null || t <= nowMs || t - nowMs > WEEK_AHEAD_MAX_MS) t = nowMs + 7 * 24 * 3600_000;
  return `${p}@${new Date(t).toISOString()}`;
}

export function weekMemo(r: { pct: number; resetsAt: string; checkedAt: string }): string {
  const p = Math.max(0, Math.min(100, Math.round(Number(r.pct) * 10) / 10));
  return `7일 ${p}% · 초기화 ${new Date(isoOk(r.resetsAt) ?? 0).toISOString()} · 확인 ${new Date(isoOk(r.checkedAt) ?? 0).toISOString()}`;
}

export function parseWeekMemo(desc: unknown): WeekReading | null {
  const m = /^7일 (\d{1,3}(?:\.\d)?)% · 초기화 (\S+) · 확인 (\S+)$/.exec(String(desc ?? "").trim());
  if (!m) return null;
  const pct = Number(m[1]);
  const reset = isoOk(m[2]), checked = isoOk(m[3]);
  if (!(pct >= 0 && pct <= 100) || reset == null || checked == null) return null;
  return { pct, resetsAt: new Date(reset).toISOString(), checkedAt: new Date(checked).toISOString() };
}

export function pickWeekReading(readings: readonly (WeekReading | null | undefined)[], nowMs = Date.now()): WeekReading | null {
  let best: WeekReading | null = null;
  for (const r of readings) {
    const reset = isoOk(r?.resetsAt), checked = isoOk(r?.checkedAt);
    if (!r || reset == null || checked == null || !(Number(r.pct) >= 0)) continue;
    if (reset <= nowMs || reset - nowMs > WEEK_AHEAD_MAX_MS || checked > nowMs + 5 * 60_000) continue;
    if (!best || checked > (isoOk(best.checkedAt) ?? 0)) best = r;
  }
  return best;
}

/** 상황판에 보여 줄 잠금 상태. locked는 엔진(weeklyLockReason)과 같은 판정. */
export interface WeeklyLockView { cap: number; stored: string; reading: WeekReading | null; locked: boolean; capUntil: string | null }

export function weeklyLockView(capRaw: unknown, readings: readonly (WeekReading | null | undefined)[], nowMs = Date.now()): WeeklyLockView {
  const cap = capFor(capRaw, nowMs);
  const reading = pickWeekReading(readings, nowMs);
  const m = /^(\d{1,3})@(\S+)$/.exec(String(capRaw ?? "").trim());
  const until = m && validCap(m[1]) != null ? isoOk(m[2]) : null;
  const capUntil = until != null && until > nowMs && until - nowMs <= WEEK_AHEAD_MAX_MS ? new Date(until).toISOString() : null;
  return { cap, stored: String(capRaw ?? "").trim(), reading, locked: !!reading && reading.pct >= cap, capUntil };
}
