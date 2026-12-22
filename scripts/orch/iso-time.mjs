// 2.152.0: 시각 읽기 한 곳. 전에는 scripts/health.mjs isoTime과 scripts/deploy-verify.mjs commitTime이 같은 코드를 따로 가졌다.
// 의존 없음(다른 모듈을 import하지 않음) — 허브 스크립트·엔진(scripts/orch를 $RUNNER_TEMP/orch로 복사) 어디서든 그대로 읽힌다.
// 같은 코드를 다시 만들면 scripts/orch/shared-helpers.test.mjs가 막는다.

const ISO_RE = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/;
const daysInMonth = (y, m) => (m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);

/**
 * 2.144.6: 시간대(Z 또는 ±hh:mm)가 붙은 ISO 8601 문자열이고 실제 있는 날짜일 때만 밀리초를 돌려주고,
 * 그 밖(문자열 아님·형식 다름·없는 날짜·범위 밖 시·분·초·오프셋·표현 못 하는 시각)은 NaN(= 깨진 시각). 미래 시각도 유효.
 * 6자리 확장 연도(+275760-…)도 읽는다(Date가 표현할 수 있는 끝까지).
 */
export function isoTime(value) {
  if (typeof value !== "string") return NaN;
  const m = ISO_RE.exec(value);
  if (!m) return NaN;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo) || h > 23 || mi > 59 || s > 59) return NaN;
  if (m[8] !== "Z" && (Number(m[9]) > 23 || Number(m[10]) > 59)) return NaN;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
}
