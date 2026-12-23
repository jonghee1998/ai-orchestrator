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

// ---------------------------------------------------------------- 한국 날짜·시각 (2.159.0)
// 전에는 한국 날짜 계산이 5벌(plan-next·health·speed·pm-ledger·sync-engine, + keeper 직접 계산), 표시 함수가 4벌
// (core.kst — 값이 없으면 RangeError 예외, core.kstText, usage.kst, retro.kstMD)이었다. 한국은 서머타임이 없어 늘 UTC+9.

/** 한국 시각 = UTC + 9시간(밀리초). */
export const KST_OFFSET = 9 * 3600_000;
/** 사용자의 하루가 시작하는 한국 시각(시). 조용한 시간(23~08시)이 끝나는 때 — health QUIET_UNTIL·speed 하루 한 번 기록이 같이 쓴다. */
export const KST_DAY_START_HOUR = 8;

/** 날짜 모양(YYYY-MM-DD). */
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const WD_KO = ["일", "월", "화", "수", "목", "금", "토"];
const toMs = (v) => (typeof v === "number" ? v : v instanceof Date ? v.getTime() : typeof v === "string" && v !== "" ? Date.parse(v) : NaN);
/** ms를 한국 벽시계로 옮긴 Date(getUTC*로 한국 시·분·요일을 읽는다). 숫자가 아니거나 표현 못 하면 null. */
export function kstWall(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  const d = new Date(ms + KST_OFFSET);
  return Number.isNaN(d.getTime()) ? null : d;
}
/** 한국 시(0~23). 깨진 값이면 NaN. */
export const kstHour = (ms) => kstWall(ms)?.getUTCHours() ?? NaN;

/**
 * 한국 날짜 "YYYY-MM-DD". dayStartHour를 주면 그 시각에 날이 바뀐다(예: 8이면 07:59까지는 전날).
 * 숫자가 아니거나 표현 못 하는 값이면 ""(전에는 RangeError 예외).
 */
export function kstDay(ms, { dayStartHour = 0 } = {}) {
  const d = kstWall(typeof ms === "number" ? ms - dayStartHour * 3600_000 : NaN);
  return d ? d.toISOString().slice(0, 10) : "";
}
/** 한국 달력 날짜 "YYYY-MM-DD"(= kstDay 기본). */
export const kstDate = (ms) => kstDay(ms);

/**
 * 한국 시각 표시. ts = ISO 문자열·밀리초·Date. 값이 없거나 깨지면 "-"(전에는 core.kst가 예외, usage.kst만 "-").
 *   full  "2026-11-21(토) 08:00 KST"   (core.kst — 상태판·진행 기록)
 *   short "11-21(토) 14:00"            (usage.mjs 사용량 표)
 *   mdhm  "11/21 14:00"                (core 주간 잠금 이유)
 *   md    "11/21"                      (retro 부족한 날)
 *   ymdhm "2026-11-21 14:00"           (health 마지막 점검)
 */
export function kst(ts, style = "full") {
  const d = kstWall(toMs(ts));
  if (!d) return "-";
  const t = d.toISOString();
  const wd = WD_KO[d.getUTCDay()];
  const p = (n) => String(n).padStart(2, "0");
  switch (style) {
    case "short": return `${t.slice(5, 10)}(${wd}) ${t.slice(11, 16)}`;
    case "mdhm": return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
    case "md": return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    case "ymdhm": return t.slice(0, 16).replace("T", " ");
    default: return `${t.slice(0, 10)}(${wd}) ${t.slice(11, 16)} KST`;
  }
}
