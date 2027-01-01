// 끝나지 않은 일을 다루는 단 한 곳. 모든 자리는 '됨', '아직 안 된 것(left)', '안 끝남(size)' 가운데 하나만 내고, 이어 갈지 멈출지는 여기서만 정한다.
import { LABEL, ask, note, spent } from "./state.mjs";
import { wake } from "./desk.mjs";

/**
 * 두 번 연달아 나아지지 않으면 멈춘다(검수는 볼 때마다 새것을 하나 더 찾기도 해서 한 번은 더 해 본다).
 * 앞 지적을 다 고쳤어도 새것이 같은 수로 이어지면 방법이 틀린 것일 때가 많다: 퀀트 #845, #888은 여기서 멈춰 방법을 바꾸고 바로 통과했다.
 */
export const STUCK = 2;
/** 카드 하나가 여기에 닿으면 한 번 여쭙는다. 자리 사이에서만 본다: 도는 AI를 끄면 하던 대화를 잃는다. 근거: 가장 큰 일(퀀트 #818)이 355분, $83. 헛도는 것은 STUCK이 막는다. */
export const BIG = { minutes: 360, dollars: 80 };
/** 자동 검사를 한 번에 기다리는 분. 넘으면 안 끝난 것으로 넘겨 이어서 기다린다. */
export const CI_WAIT = 35;

/**
 * 나아졌나. 셀 수 있으면 안 된 것의 수(적을수록 나음), 도중에 끊겨 못 세면 남긴 것의 크기(클수록 나음).
 * 코드가 달라진 것만으로는 나아진 것이 아니다: 고쳤다 되돌리기를 되풀이해도 달라 보인다.
 */
export function track(t = {}, { left, size = 0 }) {
  const better = left ? t.least == null || left.length < t.least : size > (t.size ?? 0);
  return { ...(left ? { least: Math.min(t.least ?? Infinity, left.length) } : { size: Math.max(size, t.size ?? 0) }), stuck: better ? 0 : (t.stuck ?? 0) + 1 };
}
/** 자동 검사가 틀려서가 아니라 끊겨서 멈췄나: 맨 먼저 멈춘 것을 본다(하나가 끊기면 뒤에 모으는 검사는 실패로 적힌다). */
export const cutFirst = (jobs) => jobs.filter((j) => !["success", "skipped"].includes(j.conclusion)).sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at))[0]?.conclusion !== "failure";
/** 그 자리가 다 되면 센 것을 지운다. */
export const passed = (s, ...wheres) => { for (const w of wheres) delete s.track?.[w]; };

/** 긴 목록의 앞쪽만(세는 것은 온 목록으로 한다). */
export const few = (list, max = 30) => (list.length > max ? [...list.slice(0, max), `그 밖에 ${list.length - max}개`] : list);

/** 검수에서 돌아온 것 모두, 최근 것부터. 만드는 AI, 검수하는 AI, 멈췄을 때 답하는 사람이 같은 것을 본다. */
export const past = (s) => few((s.fails ?? []).flatMap((f) => f.review ?? []).reverse().map((x) => x.slice(0, 600)), 20);

/** 이어 가는 경우 모두(where). 무엇을 세나이기도 하다: 같은 것끼리만 견준다. */
export const WHERES = ["make", "check", "gate", "both", "fix", "photo", "ci", "ship", "ready", "lost"];

/** 이어 갈 자리(phase)로 보내거나, 까닭과 남은 것을 알리고 멈춘다. */
export async function goOn(gh, n, s, { phase, where = phase, why, left = null, size = 0, run }, now = Date.now()) {
  if (!WHERES.includes(where)) throw new Error(`모르는 경우: ${where}`);
  s.track = { ...s.track, [where]: track(s.track?.[where], { left, size }) }; s.back = phase;
  note(s, `${why}${left ? `(남은 것 ${left.length}개)` : ""}`);
  const rest = left?.length ? `\n\n남은 것:\n${few(left, 20).map((x) => `- ${String(x).split("\n")[0]}`).join("\n")}` : "";
  const how = `\n\n이어서 하려면 \`${LABEL.go}\`, 그만두려면 \`${LABEL.cancel}\`. 방향이 있으면 댓글로 적어 주세요.`;
  const old = past(s).filter((x) => !left?.some((l) => String(l).startsWith(x))).map((x) => `- ${x.split("\n")[0].slice(0, 200)}`);
  if (s.track[where].stuck >= STUCK) return ask(gh, n, s, "stuck", `이어서 해도 나아지지 않아 멈췄어요. ${why}.${rest}${old.length ? `\n\n앞서 돌아왔던 것(최근 것부터). 같은 곳에서 이어졌으면 방법을 바꾸는 답이 빨라요:\n${old.join("\n")}` : ""}${how}`);
  const minutes = spent(s, now), times = (s.big ?? 0) + 1;
  if (minutes >= BIG.minutes * times || s.cost >= BIG.dollars * times) {
    s.big = Math.floor(Math.max(minutes / BIG.minutes, s.cost / BIG.dollars));   // 다음 물음은 지금 쓴 것 위의 첫 눈금
    return ask(gh, n, s, "big", `지금까지 가장 컸던 일만큼 썼어요(${Math.round(minutes)}분, $${s.cost.toFixed(2)}). 나아지고는 있어요. 더 할까요?${rest}${how}`);
  }
  delete s.back;
  return wake(gh, n, s, phase, now, run);
}
