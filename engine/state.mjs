// 카드의 상태. Issue의 엔진 댓글 하나에 사람이 읽는 줄과 함께 둔다. 카드 글은 고치지 않는다.
import { createHash } from "node:crypto";

const MARK = "<!-- orch-card ";
const RE = /<!-- orch-card (\{.*\}) -->/;

export const LABEL = { go: "orch:go", run: "orch:run", done: "orch:done", human: "orch:human", cancel: "orch:cancel", photo: "orch:screen-review", photoOk: "orch:screen-ok" };
export const branchOf = (n) => `orch/card-${n}`;
/** 카드가 있을 수 있는 단계 모두. */
export const PHASES = ["make", "check", "settle", "ask", "done", "cancelled"];
/** 자리마다 도는 단계. 그 단계가 아니거나 쉬는 중(held)인 작업은 누가 옛 실행을 다시 돌려도 나아가지 않는다. */
const TURN = { make: ["make"], publish: ["make"], recheck: ["check"], review: ["check"], settle: ["check", "settle"] };
export const turn = (s, seat) => TURN[seat].includes(s?.phase) && !s.held;
/** 다 끝난 카드인가(합쳐서든 그만두어서든). */
export const ended = (s) => ["done", "cancelled"].includes(s.phase);
export const newState = (now) => ({ v: 1, phase: "make", round: 1, t0: now, waited: 0, cost: 0, ok: {}, log: [], heard: 0 });

/** 엔진이 쓴 댓글만 믿는다(공개 저장소라 누구나 같은 모양의 댓글을 달 수 있다). */
export function readState(comments, owner) {
  for (const c of [...comments].reverse()) {
    if (c.user?.login !== owner || !c.body?.startsWith(MARK)) continue;
    try { return { ...JSON.parse(RE.exec(c.body)[1]), comment: c.id }; } catch { /* 깨진 상태는 없는 것으로 */ }
  }
  return null;
}

export const name = (text) => createHash("sha256").update(text ?? "").digest("hex").slice(0, 12);
/**
 * 사용자가 댓글로 한 말 가운데 아직 안 읽은 것을 s.said에 더한다. → 새로 읽은 말
 * 댓글을 읽는 곳은 여기뿐이다. 자리마다, 그리고 답을 받을 때 부르니 언제 적으셨든 다음 자리가 안다(바뀐 것으로 치는 것은 seat.mjs의 renew).
 * 말씀과 명세가 다르면 나중 것이 맞다: 말씀(said)은 명세를 이기고, 그 뒤에 명세를 고치시면 앞의 말씀은 지난 말씀(old)이 되어 명세에 진다.
 */
export function hear(s, { card, comments }, owner) {
  const last = s.heard ?? s.comment ?? 0, now = name(card.text);
  if (s.card && s.card !== now && s.said) { s.old = join(s.old, s.said); delete s.said; }
  s.card = now;
  const fresh = comments.filter((c) => c.id > last && c.user?.login === owner && !/^<!--|^🤖/.test(c.body)), text = fresh.map((c) => c.body.trim()).join("\n\n").slice(0, 6000);
  s.heard = Math.max(last, ...fresh.map((c) => c.id));
  if (text) tell(s, text);
  return text;
}
const join = (...l) => l.filter(Boolean).join("\n\n").slice(-6000);
export const tell = (s, text) => { s.said = join(s.said, text); };
/** 바라시는 것의 이름: 명세 글과, 댓글로 하신 말씀. 만드는 자리가 읽은 것을 상태(spec)에 적어 둔다: 만든 것과, 만들기 전에 더한 예(more)가 어느 명세의 것인지 안다. */
export const specOf = (s) => `${s.card}.${name(s.said)}`;
/** 만든 AI가 읽은 뒤에 달라진 것: 명세면 "card", 말씀뿐이면 "said", 그대로면 null. 견주는 곳은 여기뿐이다. */
export const since = (s) => (!s.spec || s.spec === specOf(s) ? null : s.spec.startsWith(`${s.card}.`) ? "said" : "card");

export const min = (ms) => Math.round(ms / 6000) / 10;
/** 일하지 않고 기다리기 시작한 때: 멈춤·한도·잠금(held)이나 물음(ask). 기다린 시간은 아래 셋만 다룬다. */
export const idle = (s) => s.held ?? s.ask?.at;
export const pause = (s, now = Date.now()) => { s.held ??= now; return s; };
export const resume = (s, now = Date.now()) => { s.waited += now - (idle(s) ?? now); delete s.held; delete s.ask; return s; };
export const spent = (s, now) => min((idle(s) ?? now) - s.t0 - s.waited);

export function render(s, now = Date.now()) {
  const { comment, ...keep } = s;
  // HTML 주석 안에서 '-->'가 나오지 않게.
  const json = JSON.stringify(keep).replace(/--/g, "\\u002d\\u002d").replace(/</g, "\\u003c");
  return `${MARK}${json} -->\n${s.log.map((l) => `- ${l}`).join("\n")}\n\n일한 시간 ${spent(s, s.end ?? now)}분 · 비용 $${s.cost.toFixed(2)}`;
}

export async function saveState(gh, n, s) {
  if (!PHASES.includes(s.phase)) throw new Error(`모르는 단계: ${s.phase}`);
  const body = render(s);
  if (s.comment) await gh.patch(`/issues/comments/${s.comment}`, { body });
  else s.comment = (await gh.post(`/issues/${n}/comments`, { body })).id;
  return s;
}
/**
 * 이 코드에 이미 한 일: made(다 만들어 프로그램 확인을 지남) · review(끝까지 검수했고 지적이 없음) · final(합쳐도 좋다고 하심).
 * 일마다 그 일을 마친 코드의 이름을 적는다. 이름(code)은 AI가 마지막으로 손댄 코드의 커밋 번호다: 새 main에 얹기만 하면 커밋(sha)은 바뀌어도
 * 이름은 그대로라 한 일이 남고, AI가 손대면 이름이 달라져 저절로 모두 안 한 것이 된다.
 */
export const did = (s, what) => !!s.code && s.seen?.[what] === s.code;
export const mark = (s, what) => { s.seen = { ...s.seen, [what]: s.code }; };
/** 더 만들 것이 생겼다: 다음 만들기는 AI가 한다. */
export const unmake = (s) => { delete s.seen?.made; };

export const note = (s, text) => { s.log.push(text); if (s.log.length > 30) s.log.splice(1, 1); return s; };

/** 합치기 전에 한 번 여쭙는 글. 답 하나가 여기 적힌 것 모두에 대한 답이다. */
export const finalText = ({ photo, risk }) => [photo, risk].filter(Boolean).join("\n\n");

/** 여쭙는 경우 모두와, 그때 이어 가라는 답의 뜻. 답하는 법은 모든 물음에 여기서 똑같이 붙인다. */
const GO = { card: "카드를 고친 뒤 시작하려면", before: "이대로 좋으면", stop: "이대로 이어 가려면", rise: "이대로 이어 가려면", stuck: "이어서 하려면", big: "더 하려면", final: "좋으면" };
export const ASKS = Object.keys(GO);
const howTo = (kind, go) => `${go} \`${LABEL.go}\`, 답이나 고칠 것이 있으면 댓글로 적고 \`${LABEL.go}\`, 그만두려면 \`${LABEL.cancel}\`. 라벨은 ${kind === "card" ? "카드를 고친" : "사용자의 답을 받은"} Claude가 붙여요.`;

/** 사용자에게 여쭙고 멈춘다. then: 말없이 이어 가라고 하시면 갈 단계(말씀이 있으면 언제나 만들기다). go: 이어 가라는 답의 뜻이 이 물음에서만 다를 때. what: AI가 물은 것(이어 가라고만 하셔도 다음 AI가 그 답을 안다). */
export async function ask(gh, n, s, kind, text, label = LABEL.human, { then = "make", go = GO[kind], what } = {}) {
  if (!ASKS.includes(kind)) throw new Error(`모르는 물음: ${kind}`);
  await gh.label(n, [], [LABEL.go, LABEL.photoOk]);   // 먼저 뗀다: 앞서 붙은 라벨이 이 물음의 답으로 읽히면 안 된다.
  s.phase = "ask"; s.ask = { kind, at: Date.now(), then, ...(what && { what }) };
  note(s, `여쭤봄: ${text.split("\n")[0]}`);
  await gh.say(n, `${text}\n\n${howTo(kind, go)}`);
  await saveState(gh, n, s);
  await gh.label(n, [label], [LABEL.run]);
}
