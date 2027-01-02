// 자리마다 함께 쓰는 것: 지금 모습을 읽고, 무엇이 남았는지 보고, 다음 자리에 넘긴다.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseCard } from "./card.mjs";
import { route } from "./scope.mjs";
import { mask } from "./codex.mjs";
import { OUT } from "./meter.mjs";
import { raise } from "./gate.mjs";
import { paused } from "./switches.mjs";
import { hide } from "./secrets.mjs";
import { halted, wake } from "./desk.mjs";
import { did, hear, note, readState, turn, unmake } from "./state.mjs";

export const n = Number(process.env.ISSUE || 0), owner = process.env.GITHUB_REPOSITORY_OWNER;
export const out = (o, to = process.env.GITHUB_OUTPUT) => { for (const [k, v] of Object.entries(o)) { console.log(`${k}=${v}`); if (to) fs.appendFileSync(to, `${k}=${v}\n`); } };
/** 자리가 남기는 것은 모두 여기로 나간다. 공개되는 자리라 로그인 값과 비밀값처럼 보이는 것을 가린다. 고친 줄(work.patch)은 그 줄만 가린 것을 받는다. */
export const save = (name, v) => { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), mask(typeof v === "string" ? v : JSON.stringify(hide(v)))); };

/** 지금 모습을 GitHub에서 읽는다. stopped: 이 자리(seat)가 일할 때가 아니다. */
export async function load(gh, seat) {
  const issue = await gh.get(`/issues/${n}`);
  const comments = await gh.all(`/issues/${n}/comments`), state = readState(comments, owner);
  const { card } = parseCard(issue.title, issue.body);
  const labels = issue.labels.map((l) => l.name);
  if (state && !state.merged) { hear(state, comments, owner); renew(card, state); }   // 합친 뒤의 말씀은 여쭌 것의 답으로만 읽는다
  return { issue, card, state, labels, stopped: !turn(state, seat) || !!halted({ labels, open: issue.state === "open", state }) || paused() };
}
export const answersOf = (card, s) => raise(card.answers, { answers: s?.answers });
const name = (text) => createHash("sha256").update(text ?? "").digest("hex").slice(0, 12);
/** 바라시는 것의 이름: 명세 글과, 댓글로 하신 말씀. 만드는 자리가 읽은 것을 상태(spec)에 적어 둔다: 만든 것과, 만들기 전에 더한 예(more)가 어느 명세의 것인지 안다. */
export const specOf = (card, s) => `${name(card.text)}.${name(s.said)}`;
/** 그 뒤에 명세나 말씀이 바뀌었으면 다 만들었다는 것을, 명세가 바뀌었으면 더한 예까지 없는 것으로 한다. 이미 합친 것은 다시 만들지 않는다. → 바뀌었나 */
export function renew(card, s) {
  if (s.merged || !s.spec || s.spec === specOf(card, s)) return false;
  unmake(s);
  if (s.spec.split(".")[0] !== name(card.text)) delete s.more;
  return true;
}
/** 만든 뒤에 명세나 말씀이 바뀌었으면 검수하거나 합치는 대신 다시 만들러 보낸다. → 보냈나 */
export async function remake(gh, card, s) {
  if (!renew(card, s)) return false;
  note(s, "만든 뒤에 명세나 말씀이 바뀌어 다시 만들러 감");
  await wake(gh, n, s, "make");
  return true;
}

/** 지금 낸 코드를 검수해야 하나. 정하는 곳은 여기뿐이고, 부를 때마다 상태에서 다시 셈한다. */
export const toReview = (card, s) => route(answersOf(card, s)).review && !did(s, "review");
/** 이 코드를 보다 만 판정. 다른 코드의 것은 없는 것이다. */
export const begun = (s) => (s.verdict?.code === s.code ? s.verdict : undefined);
/** 만들기 전에 다른 AI가 카드를 보나. 한 번 봤으면 다시 보지 않는다. */
export const checksCard = (a, s) => route(a).cardCheck && !s?.more;
export const whole = (v) => v?.unseen.length === 0;   // 끝까지 본 판정
