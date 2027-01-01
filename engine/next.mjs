// 끝나지 않은 일을 다루는 단 한 곳. 만들기와 검수는 같은 모양(ENDS)으로 끝나고, 이어 갈지 기다릴지 멈출지는 여기서만 정한다.
import { LABEL, ask, note, pause, saveState, spent } from "./state.mjs";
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
 * 코드가 달라진 것만으로는 나아진 것이 아니다: 고쳤다 되돌리기를 되풀이해도 달라 보인다. 한 대화 안에서 손을 뗀 AI만 달라졌나(moved)로 본다.
 */
export function track(t = {}, { left, size = 0, moved }) {
  const better = moved ?? (left ? t.least == null || left.length < t.least : size > (t.size ?? 0));
  return { ...(left ? { least: Math.min(t.least ?? Infinity, left.length) } : { size: Math.max(size, t.size ?? 0) }), stuck: better ? 0 : (t.stuck ?? 0) + 1 };
}
/** 더 해도 같다고 볼 때. */
export const stuck = (t) => t.stuck >= STUCK;
/** 그 자리가 다 되면 센 것을 지운다. */
export const passed = (s, ...wheres) => { for (const w of wheres) delete s.track?.[w]; };

/** 긴 목록의 앞쪽만(세는 것은 온 목록으로 한다). */
export function few(list, max = 30) {
  const rest = `그 밖에 ${list.length - max}개`;
  return list.length > max ? [...list.slice(0, max), typeof list[0] === "string" ? rest : { kind: "생략", text: rest }] : list;
}

/** 안 된 것 하나(검수의 지적, 프로그램이 거른 것, 안 찍힌 사진)는 어디서 나왔든 { kind: 종류, text }이고, 글로 쓰는 것은 여기뿐이다. */
export const say = (x) => `[${x.kind}] ${x.text}`;
/** 지금 고치는 것(findings) 말고, 앞서 검수에서 돌아온 것 모두. 최근 것부터. 만드는 AI, 검수하는 AI, 멈췄을 때 답하는 사람이 같은 것을 본다. */
export const past = (s) => few((s.fails ?? []).flatMap((f) => f.review ?? []).filter((x) => !s.findings?.some((f) => f.text === x.text)).reverse().map((x) => say(x).slice(0, 600)), 20);

/**
 * 자리가 끝나는 모양 모두. 만들기와 검수는 이 가운데 하나를 result.json의 end에 적고, 받는 곳은 take 하나다.
 * 뒤의 이름은 이어 갈 때 무엇을 세나(where). 없으면 이어 가지 않고 기다리거나 여쭙는다. more는 그 자리의 이름으로 센다.
 */
export const ENDS = { done: null, left: "gate", same: "fix", more: null, none: "ready", gone: "gone", limit: null, login: null, ask: null };
const KEY = {
  Claude: (gh) => `컴퓨터에서 \`claude setup-token\`으로 새 값을 만들어 https://github.com/${gh.repo}/settings/secrets/actions 의 CLAUDE_CODE_OAUTH_TOKEN에 넣고`,
  Codex: (gh) => `https://github.com/${gh.repo}/actions/workflows/orch.yml 을 phase에 login을 적어 돌려 다시 로그인하고`,
};
const kst = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(5, 16).replace("T", " ");

/** 자리가 남긴 것을 받는다. 다 됐으면 true이고, 아니면 여기서 기다리거나 여쭙거나 그 자리로 다시 보낸다. 아무것도 못 남겼으면 도중에 끊긴 것이다. */
export async function take(gh, n, s, r, { phase, name, size = 0 }) {
  const { end, why, until, who, left } = r ?? { end: "gone", why: "결과를 못 남기고 끝남" };
  if (!(end in ENDS)) throw new Error(`모르는 끝: ${end}`);
  if (!["none", "gone"].includes(end)) passed(s, "ready", "gone");   // 일을 했으면 자리의 탈은 잊는다
  if (end === "done") return true;
  if (end === "limit") await saveState(gh, n, note(Object.assign(pause(s), { until }), `${name} 중 사용량 한도. ${kst(until)}에 풀리면 이어서 해요`));   // desk가 그때 이어서 한다
  else if (end === "login") { s.back = phase; await ask(gh, n, s, "stop", `${name} 중에 ${who} 로그인이 거절됐어요. ${KEY[who](gh)} \`${LABEL.go}\`를 붙여 주세요.`); }
  else if (end === "ask") { await ask(gh, n, s, "stop", `${why}\n\n답을 댓글로 적고 \`${LABEL.go}\`를 붙여 주세요. 그대로 이어 가려면 \`${LABEL.go}\`만 붙이면 돼요.`, undefined, why); }
  else await goOn(gh, n, s, { phase, where: ENDS[end] ?? phase, why: `${name}: ${why}`, left, size });
  return false;
}

/** 이어 가는 경우 모두(where). 무엇을 세나이기도 하다: 같은 것끼리만 견준다. */
export const WHERES = ["make", "check", "gate", "both", "fix", "photo", "ci", "ship", "ready", "gone", "lost"];

/** 이어 갈 자리(phase)로 보내거나, 까닭과 남은 것을 알리고 멈춘다. */
export async function goOn(gh, n, s, { phase, where = phase, why, left = null, size = 0, run }, now = Date.now()) {
  if (!WHERES.includes(where)) throw new Error(`모르는 경우: ${where}`);
  s.track = { ...s.track, [where]: track(s.track?.[where], { left, size }) }; s.back = phase;
  note(s, `${why}${left ? `(남은 것 ${left.length}개)` : ""}`);
  const rest = left?.length ? `\n\n남은 것:\n${few(left, 20).map((x) => `- ${String(x).split("\n")[0]}`).join("\n")}` : "";
  const how = `\n\n이어서 하려면 \`${LABEL.go}\`, 그만두려면 \`${LABEL.cancel}\`. 방향이 있으면 댓글로 적어 주세요.`;
  const old = past(s).map((x) => `- ${x.split("\n")[0].slice(0, 200)}`);
  if (stuck(s.track[where])) return ask(gh, n, s, "stuck", `이어서 해도 나아지지 않아 멈췄어요. ${why}.${rest}${old.length ? `\n\n앞서 돌아왔던 것(최근 것부터). 같은 곳에서 이어졌으면 방법을 바꾸는 답이 빨라요:\n${old.join("\n")}` : ""}${how}`);
  const minutes = spent(s, now), times = (s.big ?? 0) + 1;
  if (minutes >= BIG.minutes * times || s.cost >= BIG.dollars * times) {
    s.big = Math.floor(Math.max(minutes / BIG.minutes, s.cost / BIG.dollars));   // 다음 물음은 지금 쓴 것 위의 첫 눈금
    return ask(gh, n, s, "big", `지금까지 가장 컸던 일만큼 썼어요(${Math.round(minutes)}분, $${s.cost.toFixed(2)}). 나아지고는 있어요. 더 할까요?${rest}${how}`);
  }
  delete s.back;
  return wake(gh, n, s, phase, now, run);
}
