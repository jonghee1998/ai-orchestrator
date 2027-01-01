// 주간 사용량 잠금을 읽는 단 한 곳. 엔진과 상황판(허브의 src/lib/orch/week.js)이 글자까지 같은 이 파일을 쓴다. 다르면 release.sh가 내보내지 않는다.
//   잠금: 허브 라벨 orch:claude-cap의 설명 "75@그 주가 끝나는 때".  사용량: 저장소마다 라벨 orch:claude-week의 설명 "7일 63% · 초기화 <때> · 확인 <때>".

/** @typedef {{ pct: number, resetsAt: string, checkedAt: string }} Reading */
/** 이번 주 잠금을 정하지 않았을 때의 %. */
export const CAP = 50;
const WEEK = 8 * 864e5, AHEAD = 5 * 60_000;
/** 한도가 풀리는 때로 믿을 수 있나: 지났거나 8일보다 멀면 지난 주 것이거나 잘못 적힌 것이다. @param {string | number} t @param {number} now */
export const ends = (t, now) => +new Date(t) > now && +new Date(t) - now <= WEEK;

/** @param {Reading} r */
export const memo = (r) => `7일 ${Math.min(100, Math.round(r.pct * 10) / 10)}% · 초기화 ${new Date(r.resetsAt).toISOString()} · 확인 ${new Date(r.checkedAt).toISOString()}`;
/** @param {unknown} text @returns {Reading | null} */
export function read(text) {
  const [, pct, resetsAt, checkedAt] = /^7일 (\d{1,3}(?:\.\d)?)% · 초기화 (\S+) · 확인 (\S+)$/.exec(String(text ?? "").trim()) ?? [];
  return Number(pct) <= 100 && Date.parse(resetsAt) && Date.parse(checkedAt) ? { pct: Number(pct), resetsAt, checkedAt } : null;
}
/** 이번 주 것 가운데 가장 새것. @param {readonly (Reading | null | undefined)[]} list @returns {Reading | null} */
export const newest = (list, now = Date.now()) => list.filter((r) => !!r && ends(r.resetsAt, now) && Date.parse(r.checkedAt) <= now + AHEAD).sort((a, b) => Date.parse(b?.checkedAt ?? "") - Date.parse(a?.checkedAt ?? ""))[0] ?? null;

/** 지금 잠겼나. until은 정한 잠금이 끝나는 때(정하지 않았거나 지난 주 것이면 null이고 limit은 CAP). @param {unknown} cap @param {readonly (Reading | null | undefined)[]} list */
export function weekly(cap, list, now = Date.now()) {
  const [, pct, t] = /^(\d{1,3})@(\S+)$/.exec(String(cap ?? "").trim()) ?? [], until = Number(pct) <= 100 && ends(t, now) ? new Date(t).toISOString() : null;
  const { pct: used = null, resetsAt = null } = newest(list, now) ?? {}, limit = until ? Number(pct) : CAP;
  return { limit, until, used, resetsAt, shut: used !== null && used >= limit };
}
