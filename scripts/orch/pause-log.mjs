// 2.204.0: 지난 기간 중 일시정지(ORCH_PAUSED)였던 시간을 허브 지킴이(keeper.yml) 실행 기록으로 되짚는다.
// 변수는 지금 값만 알 수 있어서, 일시정지를 막 풀면 건강검진이 '순찰 4/72회 — 절반도 못 돎'으로 주인을 불렀고(2026-12-18·12-22),
// 주간 회고도 일시정지 이틀을 고장으로 세었다(#758). 지킴이 잡은 일시정지일 때만 skipped로 끝난다(keeper.yml의 if).
// 건강검진(health.mjs)과 주간 회고(retro.mjs)가 이 한 곳을 같이 쓴다.
import { isoTime } from "./iso-time.mjs";
import { TIMERS } from "./reconcile.mjs";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const ms = (v) => { const t = isoTime(v); return Number.isFinite(t) ? t : null; };

/**
 * 지킴이 실행 목록 → 일시정지 구간 [{ from, to }](ms, 시간 순). to가 null이면 아직 풀린 기록이 없음.
 * 시작: 첫 skipped 바로 앞에 끝난 실제 실행의 끝(없으면 첫 skipped). 예약 실행이 자주 빠져 그 사이가 고장인지 일시정지인지 모르므로 일시정지로 본다
 * (지킴이가 멈춘 것 자체는 건강검진의 다른 줄이 따로 알린다). 끝: 그 뒤 처음 만들어진 실제 실행. 시각이 깨진 실행은 버린다.
 */
export function pauseSpans(runs) {
  const list = (Array.isArray(runs) ? runs : []).map((r) => ({ at: ms(r?.created_at), end: ms(r?.updated_at), skipped: r?.conclusion === "skipped" }))
    .filter((r) => r.at != null).sort((a, b) => a.at - b.at || Number(b.skipped) - Number(a.skipped));
  const spans = [];
  let open = null, lastEnd = null;
  for (const r of list) {
    if (r.skipped) { open ??= { from: lastEnd == null ? r.at : Math.min(lastEnd, r.at), to: null }; continue; }
    if (open) { spans.push({ ...open, to: r.at }); open = null; }
    lastEnd = Math.max(lastEnd ?? r.at, r.end ?? r.at);
  }
  if (open) spans.push(open);
  return spans;
}

/** 그 시각이 일시정지 구간 안인가. 일시정지 중에 돈 순찰을 '켜져 있던 시간의 순찰'로 세면, 풀린 뒤 순찰이 하나도 안 돌아도 넉넉해 보인다. */
export const inPause = (spans, at) => Number.isFinite(at) && (spans ?? []).some((s) => at >= s.from && at < (s.to ?? Infinity));

/** [from, to) 가운데 일시정지가 아니었던 시간(ms). spans는 pauseSpans 결과. */
export function activeMs(spans, from, to) {
  let paused = 0, last = from;
  for (const s of spans ?? []) {
    const a = Math.max(s.from, last), b = Math.min(s.to ?? to, to);
    if (b > a) { paused += b - a; last = b; }
  }
  return Math.max(0, to - from - paused);
}

/**
 * 순찰이 모자란가. n = [from, to) 안에서 일시정지가 아닐 때 돈 순찰 수(부르는 쪽이 inPause로 뺀다), perDay = 하루 기대 횟수, ratio = 이 비율 아래면 모자람.
 * @returns {{ paused: boolean, activeH: number, expected: number, low: boolean }} 일시정지가 없으면 예전 기준 그대로.
 */
export function patrolLow({ n, spans = [], from, to, perDay, ratio }) {
  const active = activeMs(spans, from, to);
  const expected = Math.round((perDay * active) / DAY);
  const paused = active < to - from;
  return { paused, activeH: Math.floor(active / HOUR), expected, low: (!paused || active >= TIMERS.patrolJudgeMin * 60_000) && n < ((perDay * active) / DAY) * ratio };
}
