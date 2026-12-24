// 2.250.0 [토큰]: 시킨 일의 계획을 엔진이 쓴다 — 판단은 이 파일 한 곳.
// 계기(12-24에 끝난 시킨 일 6개를 잼): 일 하나 평균 $22 가운데 $14.6을 일을 맡은 PM 대화가 썼다. 대화는 앱 지시와 기록 약 28만 토큰을 안고 시작해,
// 코드를 읽어 계획을 쓰는 동안 45만~65만까지 커지고 그 전체를 매번 다시 읽는다. 같은 계획을 엔진에서 쓰면 몇만 토큰으로 시작한다.
// 그래서 PM은 부탁만 넘긴다: 소유자 이름으로 쓴 Issue(아이디어함의 [idea]도 됨)에 `orch:ask` 라벨 → plan-next가 그 부탁 하나의 계획을 쓴다 → 감사·시작은 지금 그대로.
//   이 계획에는 자동 계획 표시(PLAN_MARK)를 붙이지 않는다 = 시킨 일(work-source.mayStart). 로드맵·하루 상한·'할 일 없음' 쉬기와 무관하다.
// 결과: 계획을 올림 → 부탁을 '완료'로 닫음 / 쓸 수 없음 → 이유를 적고 라벨을 뗌 / 실패·한도 → 라벨을 둔 채 쉬었다 다시(ASK_TRIES번까지).
import crypto from "node:crypto";
import * as C from "./core.mjs";
import { readMarker, writeMarker, stripMarkers } from "./markers.mjs";
import { TIMERS, minutesSince, isPlanIssue } from "./reconcile.mjs";
import { bashRule, PLAN_BASH } from "./bash-rule.mjs";
import { withTestSwitches } from "./test-switches.mjs";

export const ASK_LABEL = "orch:ask";
/** 결과 없이 끝난 쓰기를 다시 해 보는 횟수. 넘으면 라벨을 떼고 알린다(조용히 되풀이하지 않게). 사용량 한도는 세지 않는다. */
export const ASK_TRIES = 3;
/** 지시에 넣는 부탁 글의 상한(바이트, 한글 약 2만 자). 지시 전체가 인자·환경변수 하나의 한도(리눅스 131,072바이트)를 넘으면 AI가 시작도 못 한다. 넘으면 자르고 잘렸다고 적는다. */
export const ASK_MAX = 60_000;
const cutBytes = (t, max) => { const b = Buffer.from(t); return b.length <= max ? t : new TextDecoder().decode(b.subarray(0, max), { stream: true }); };   // 글자 가운데서 자르지 않는다
/** 계획을 쓰는 지시와 고치는 지시가 같이 쓰는 한 줄(감사가 되돌려도 다시 쪼개지 않게). */
export const ASK_ONE_STEP = "- **스텝은 하나가 기본이다.** 스텝마다 구현 AI와 검수 AI가 처음부터 다시 읽는다. 앞 스텝의 결과를 쓰는 화면·문서·테스트는 그 스텝에 같이 넣는다(데이터와 화면도). 둘 이상으로 나누는 것은 파일이 안 겹치고 서로 기다리지 않아 동시에 할 수 있을 때, 또는 바꿀 파일이 20개를 넘을 때만이고, 나눈 이유를 본문에 한 줄 적는다. 아래 점검 6번의 '한 스텝에 다 몰지 않는다'보다 이 줄이 먼저다.";

/** 켜져 있나(저장소 변수 ORCH_ASK, 기본 켬). 읽을 수 없는 값은 끔 — PM이 예전처럼 계획을 직접 쓴다. */
export const askOn = (e = {}) => ["", "on", "true", "1"].includes(String(withTestSwitches(e).ORCH_ASK ?? "").trim().toLowerCase());

const byOwner = (i) => i?.author_association === "OWNER";
/**
 * 부탁으로 받을 수 없는 까닭 [이유, 그때 맞는 방법], 받을 수 있으면 null. 라벨 이벤트·순찰·계획 쓰기가 모두 이 판단 하나만 쓴다.
 * 공개 저장소라 소유자가 쓴 글만 — 남이 쓴 글은 라벨이 붙은 뒤에도 고칠 수 있다(시작 라벨 orch:go와 같은 기준). 계획을 부탁으로 받으면 옮기며 닫을 때 돌던 계획이 취소된다.
 */
export function askRefusal(i, on = true) {
  const own = `소유자 이름으로 새 Issue를 열어 \`${ASK_LABEL}\` 라벨을 붙여 주세요.`;
  if (!on) return ["이 저장소에서 꺼 두었습니다(저장소 변수 `ORCH_ASK`).", `켠 뒤 \`${ASK_LABEL}\` 라벨을 다시 붙여 주세요.`];
  if (i.pull_request) return ["PR이 아니라 Issue만 받습니다.", own];
  if (!byOwner(i)) return ["공개 저장소라 소유자가 직접 쓴 Issue만 받습니다.", own];
  return isPlanIssue(i) || C.hasLabel(i, C.LABELS.run) ? ["이미 계획입니다.", `시작하려면 \`${C.LABELS.go}\` 라벨을 붙여 주세요.`] : null;
}
export const isAsk = (i) => !!i && i.state === "open" && C.hasLabel(i, ASK_LABEL) && !askRefusal(i);
/** 이 계획이 어느 부탁에서 왔나(번호 또는 null). 올리다 끊겨도 같은 부탁의 계획을 두 번 만들지 않게 본문에 적는다. */
export const askedBy = (plan) => readMarker(plan?.body, "asked")?.ask ?? null;
const askKey = (i) => crypto.createHash("sha256").update(`${i.title}\n${i.body ?? ""}`).digest("hex").slice(0, 16);
export const askedMark = (ask) => writeMarker("asked", { ask: ask.number, key: askKey(ask) });
/** 이 부탁(지금 글 그대로)으로 이미 올린, 아직 살아 있는 계획. 올린 뒤 부탁을 닫기 전에 끊긴 때다. 취소·끝난 계획이나 글을 고친 부탁은 새로 쓴다. */
export const planOf = (plans, ask) => (plans ?? []).find((p) => !p.pull_request && p.state === "open" && byOwner(p) && !C.isCalledOff(p) && askedBy(p) === ask.number && readMarker(p.body, "asked").key === askKey(ask)) ?? null;

/**
 * 쓰기 상태는 부탁에 다는 댓글 하나에 적고 그 댓글을 고쳐 쓴다. 본문에 적으면 아이디어함 의견(idea-review)이 '글이 바뀜'으로 보고 다시 돈다.
 * state: { tries: 이번까지 쓴 횟수, at: 마지막으로 쓰기 시작한 때, until?: 한도가 풀리는 때 } 없으면 {}.
 */
export function askNote(comments) {
  const hit = (comments ?? []).findLast((c) => byOwner(c) && readMarker(c.body, "ask"));
  return { id: hit?.id ?? null, state: hit ? readMarker(hit.body, "ask") : {} };
}
async function writeNote(gh, n, id, text, state) {
  const body = `${writeMarker("ask", state)}\n${text}`;
  return id ? gh.patch(`/issues/comments/${id}`, { body }) : gh.post(`/issues/${n}/comments`, { body });
}
/** 쉬는 중인가(한도가 풀리는 때까지, 아니면 쓰기 시작한 뒤 askCoolMin분). */
export const askRests = (st, nowMs = Date.now()) => Date.parse(st?.until ?? "") > nowMs || (!!st?.at && !st.until && minutesSince(st.at, nowMs) < TIMERS.askCoolMin);

/** 지금 쓸 부탁 하나(번호가 작은 것부터, 쉬는 것은 건너뜀)와 그 상태 댓글. 없으면 null. 받을 수 없는 것(PR 포함)은 이유를 적고 라벨을 뗀다. plan-next와 순찰 G14가 같이 쓴다. */
export async function nextAsk(gh, { nowMs = Date.now(), on = true } = {}) {
  const asks = (await gh.all(`/issues?labels=${encodeURIComponent(ASK_LABEL)}&state=open`)).filter((i) => i.state === "open" && C.hasLabel(i, ASK_LABEL)).sort((a, b) => a.number - b.number);
  // 먼저 받을 수 없는 것을 모두 돌려보낸다. 이것이 실패해도 다른 부탁과 자동 계획은 막지 않는다(다음 순찰에 다시)
  for (const issue of asks) {
    const bad = askRefusal(issue, on);
    if (bad) await refuseAsk(gh, issue, ...bad).catch((e) => console.log(`[ask] #${issue.number}: 돌려보내지 못함 (${e?.status ?? "오류"})`));
  }
  for (const issue of on ? asks.filter(isAsk) : []) {
    const note = askNote(await gh.all(`/issues/${issue.number}/comments`));
    if (!askRests(note.state, nowMs)) return { issue, note };
  }
  return null;
}
/** 쓰기 시작을 적는다. 결과를 적기 전에 실행이 죽어도 횟수가 남아 끝없이 다시 쓰지 않는다. @returns false = 이미 ASK_TRIES번 써서 돌려보냄 */
export async function beginAsk(gh, { issue, note }, now = new Date().toISOString()) {
  const tries = (note.state.tries ?? 0) + 1;
  if (tries > ASK_TRIES) { await sendBack(gh, issue, note.id, `계획 쓰기가 ${ASK_TRIES}번 결과 없이 끝났습니다.`); return false; }
  await writeNote(gh, issue.number, note.id, "✍️ 이 부탁의 계획을 쓰고 있습니다.", { tries, at: now });
  return true;
}
/** 라벨 하나만 뗀다. 목록을 통째로 덮어쓰면 그사이 붙은 라벨(돌던 계획의 취소·멈춤)이 사라진다. 404 = 이미 떼어짐. */
const dropLabel = (gh, n) => gh.del(`/issues/${n}/labels/${encodeURIComponent(ASK_LABEL)}`).catch((e) => { if (e?.status !== 404) throw e; });
/** 부탁으로 받을 수 없는 Issue(PR, 남이 쓴 글, 기능을 꺼 둠)에 붙인 라벨을 이유와 함께 뗀다. @param how 그때 맞는 방법 한 문장 */
export const refuseAsk = (gh, issue, why, how) => sendBack(gh, issue, null, why, how);
/** 지금 쓸 AI가 없으면(모델을 모두 껐거나 한도) 이유를 적고 쉰다. 횟수로 세지 않는다. */
export const holdAsk = (gh, { issue, note }, why, nowMs = Date.now()) => writeNote(gh, issue.number, note.id, `⏳ 지금은 계획을 쓸 수 없어(${C.oneLine(why, 200)}) 나중에 다시 해 봅니다.`, { ...note.state, until: new Date(nowMs + 60 * 60_000).toISOString() });
async function sendBack(gh, issue, id, why, how = `글을 고친 뒤 \`${ASK_LABEL}\` 라벨을 다시 붙이면 새로 씁니다.`) {
  await writeNote(gh, issue.number, id, `⚠️ 이 부탁으로 계획을 쓰지 않았습니다: ${why}\n\n${how}`, {});
  await dropLabel(gh, issue.number);
  console.log(`[ask] #${issue.number}: 돌려보냄 — ${why}`);
}

/**
 * 부탁 하나의 계획만 쓰게 하는 지시. 고를 일이 없으므로 로드맵·인수인계·할 일 목록·실패 알림을 넣지 않고 읽게 하지도 않는다.
 * @param rules plan-next.planRules(asked) — 계획 형식·감사 기준은 자동 계획과 같은 목록(여기서 따로 적지 않는다)
 */
export function askPrompt({ repo, ask, rules, codex = false, find = "" }) {
  const text = stripMarkers(ask.body, "found").trim(), cut = cutBytes(text, ASK_MAX), step = readMarker(ask.body, "found")?.step;   // step: 로드맵의 다음 할 일을 고른 것(work-source)
  return [
    `너는 ${repo} 의 PM(Claude)이다. 사용자가 시킨 일 하나의 계획을 쓴다. 저장소 코드는 바꾸지 않는다(.orch/ 결과 파일만 쓴다).`,
    `## 시킨 일 (#${ask.number})`,
    `제목: ${C.oneLine(ask.title, 200)}`,
    fence(cut || "(본문 없음)"),
    ...(cut !== text ? [`(글이 길어 앞 ${cut.length.toLocaleString("en-US")}자만 넣었다. 뒤에 할 일이 더 있어 보이면 계획을 쓰지 말고 나눠서 부탁해 달라고 적는다.)`] : []),
    "위 글이 할 일의 전부다. 넓히지도 줄이지도 않는다. 적힌 원인·파일·줄 번호는 틀렸거나 낡았을 수 있으니 직접 열어 확인하고, 다르면 코드를 따른다. 스텝을 나눠 적은 초안이 있으면 참고만 하고, 스텝은 아래 계획 규칙대로 나눈다.",
    ...(step ? [`이 일은 \`docs/roadmap.json\`의 단계 \`${C.oneLine(step, 40)}\`의 일이다. 계획 JSON 최상위에 "phase": "${C.oneLine(step, 40)}"을 넣는다. 이 일로 그 단계의 AI 몫이 다 끝나면 그 단계의 status를 done으로 바꾸는 것도 계획에 넣는다.`] : []),
    "## 읽는 법 (토큰을 아낀다)",
    [
      "- 시킨 일과 이어진 코드·테스트와 `docs/impact-map.json`(있으면)만 읽는다. `docs/PM_HANDOFF.md`·`docs/ORCH_MANUAL.md`·`docs/roadmap.json`은 시킨 일이 그 문서를 말할 때만 본다.",
      "- 먼저 Grep으로 자리를 찾고, 긴 파일은 필요한 줄만 읽는다. 서로 기다릴 필요 없는 읽기는 한 번에 같이 부른다. 이미 읽은 파일을 다시 읽지 않는다.",
      "- 바꿀 함수를 부르는 곳, 그 값을 쓰는 화면·문서·테스트까지 찾아본다. 감사가 가장 자주 되돌려 보내는 이유가 여기서 빠뜨린 자리다.",
    ].join("\n"),
    ...(find ? [find] : []),   // 2.255.0 find-files.findSection
    "## 계획 규칙",
    ...rules,
    ...(codex ? [] : [bashRule(PLAN_BASH)]),
    "## 결과 (1과 2 중 하나만 쓴다)",
    "1. 계획: `.orch/NEXT_PLAN.md` — 첫 줄은 Issue 제목(`[plan] ` 로 시작, 120자 이하), 빈 줄 뒤 본문. 본문은 ① 한두 문단 설명 ② `**끝난 뒤 볼 것:**` 한두 줄(어느 화면이나 기록에서 무엇이 어떻게 보이면 된 것인지 — PM이 이것만 보고 확인한다) ③ ```json 계획 블록 하나(다른 JSON 예시는 ```text 로 쓴다).",
    "2. 쓸 수 없을 때만: `.orch/NEXT_NONE.md` — 이유 한두 줄. 이미 된 일이면 근거(파일·줄), 사용자가 정해야 하는 갈림길이 있으면 그 질문 하나, 사람만 할 수 있는 일이면 무엇인지. 작은 갈림길은 묻지 말고 안전한 쪽으로 정해 계획에 적는다.",
    "3. 계획에 넣지 않은 사람 몫(비밀값·외부 콘솔·운영 확인)이 있으면: `.orch/HUMAN_TODO.md` — 한 줄에 하나, '- ' 로 시작, 무엇을 어디서 하는지 쉬운 말로.",
  ].join("\n\n");
}
/** 본문에 ```가 있어도 밖으로 새지 않는 울타리. */
function fence(text) {
  const f = "`".repeat(Math.max(3, ...[...text.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)));
  return `${f}text\n${text}\n${f}`;
}

/**
 * 쓰기가 끝난 뒤 부탁을 어떻게 할까: plan(계획을 올림) · back(이유를 적고 라벨을 뗌) · retry(라벨을 두고 쉼).
 * @param next plan-next.parseNextPlan 결과. @param none NEXT_NONE.md 글. @param limit Claude 한도가 풀리는 때(없으면 null). @param state 이번 쓰기를 시작할 때 적은 상태
 */
export function askResult({ state, next, none = "", limit = null }) {
  if (next.ok) return { kind: "plan" };
  if (none.trim()) return { kind: "back", why: C.oneLine(none, 800) };
  const tries = state?.tries ?? 1;
  if (limit) return { kind: "retry", text: `⏳ Claude 사용량 한도라 ${limit}에 다시 씁니다.`, state: { ...state, tries: tries - 1, until: limit } };   // 한도는 횟수로 세지 않는다
  if (tries >= ASK_TRIES) return { kind: "back", why: `계획 쓰기가 ${tries}번 결과 없이 끝났습니다(${C.oneLine(next.error, 200)}).` };
  return { kind: "retry", text: `⏳ 계획을 쓰지 못해(${C.oneLine(next.error, 200)}) 잠시 뒤 다시 씁니다.`, state: { ...state, tries } };
}

/**
 * 결과를 GitHub에 적는다. 부탁은 지금 다시 읽는다 — 쓰는 사이 라벨을 떼거나 닫았으면 아무것도 올리지 않고, 글을 고쳤으면 옛 글로 쓴 결과를 버리고 라벨을 둔 채 새로 쓰게 한다.
 * @param ask 쓸 때 본 부탁 { number, title, body }. @param todos 계획에 넣지 않은 사람 몫(HUMAN_TODO.md 줄). @returns 만든(또는 이미 있던) 계획 번호, 없으면 null
 */
export async function fileAsk(gh, { number: n, title, body }, { next, none, limit, todos = [], plans = [] }) {
  const issue = await gh.get(`/issues/${n}`);
  const { id, state } = askNote(await gh.all(`/issues/${n}/comments`)), had = planOf(plans, issue);
  if (!isAsk(issue)) {
    console.log(`[ask] #${n}: 그새 닫혔거나 라벨이 떼어짐 — 올리지 않음`);
    if (id) await writeNote(gh, n, id, "⏹ 쓰는 사이 닫혔거나 라벨이 떼어져 계획을 올리지 않았습니다.", {});
    return null;
  }
  if (!had && (issue.title !== title || (issue.body ?? "") !== (body ?? ""))) {
    await writeNote(gh, n, id, "✍️ 쓰는 사이 글이 바뀌어 새 글로 다시 씁니다.", { tries: state.tries });   // 쉬지 않되 횟수는 이어 센다
    return null;
  }
  const r = had ? { kind: "plan" } : askResult({ state, next, none, limit });
  if (r.kind === "retry") { await writeNote(gh, n, id, r.text, r.state); return null; }
  const mine = todos.length ? `\n\n**사람이 할 일** (계획에는 안 들어 있음)\n${todos.join("\n")}` : "";
  if (r.kind === "back") { await sendBack(gh, issue, id, `${r.why}${mine}`); return null; }
  const plan = had?.number ?? (await gh.post("/issues", { title: next.title, body: `${askedMark(issue)}\n${next.body}${mine}\n\n---\n_부탁 #${n}으로 PM(Claude)이 쓴 계획입니다. 감사를 통과하면 시작합니다._` })).number;
  await writeNote(gh, n, id, `📋 계획 #${plan}으로 옮겼습니다. 진행은 그 계획에서 봅니다.${mine}`, {});
  await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "completed" });
  await dropLabel(gh, n);
  console.log(`[ask] #${n} → 계획 #${plan}`);
  return plan;
}
