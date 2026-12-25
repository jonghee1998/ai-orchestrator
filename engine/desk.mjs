// 다음에 할 일을 정하는 단 한 곳. 무슨 일로 깨어나든 지금 모습을 처음부터 읽고 정한다.
import { parseCard } from "./card.mjs";
import { route, MAX_ROUNDS } from "./scope.mjs";
import { LABEL, ask, branchOf, newState, note, readState, saveState } from "./state.mjs";

export const WORKFLOW = "orch.yml";
const runName = /^card #(\d+) /;
const LOST_MS = 4 * 60_000;   // 깨운 실행이 목록에 보이기까지 기다려 주는 시간
const MAX_TRIES = 3;

/** 카드 하나에 할 일. 순수 함수라 표로 시험한다. busy: 이 저장소에서 다른 카드가 일하는 중. */
export function decide({ labels, open, state, active, busy, now }) {
  const has = (l) => labels.includes(LABEL[l]);
  if (has("cancel") || (!open && has("run"))) return "cancel";
  if (!open) return "none";
  const mine = state?.phase === "ask";              // 엔진이 여쭤보고 기다리는 중
  if (has("human") && !mine) return active || has("run") ? "halt" : "none";   // 사용자가 직접 멈춤: 그 라벨을 떼기 전에는 다시 시작하지 않는다
  if (mine) return has("go") || (has("photoOk") && state.ask?.kind === "photo") ? (busy ? "none" : "answer") : "none";
  if (active) return "none";
  if (state?.until && state.until > now) return "none";
  if (!has("run")) return has("go") && !busy ? "start" : "none";
  if (now - (state?.sent ?? 0) < LOST_MS) return "none";
  if ((state?.tries ?? 0) >= MAX_TRIES) return "lost";
  return busy ? "none" : "resume";
}

/** 자리를 쥔 카드인가: 일하는 중이거나 곧 이어 갈 것. 여쭙고 기다리거나 한도를 기다리는 카드는 자리를 비운다. */
const holds = (c, now) => c.open && (c.active || (c.labels.includes(LABEL.run) && !c.labels.includes(LABEL.human) && c.state?.phase !== "ask" && !(c.state?.until > now)));

export async function wake(gh, n, s, phase, now = Date.now()) {
  if (s.held) { s.waited += now - s.held; delete s.held; }   // 멈춰 있던 때는 일한 시간이 아니다
  s.phase = phase; s.sent = now; delete s.until;
  await saveState(gh, n, s);
  await gh.dispatch(WORKFLOW, { issue: String(n), phase });
}
const owned = (list, owner, since) => list.filter((c) => c.user?.login === owner && Date.parse(c.created_at) > since && !/^<!--|^🤖/.test(c.body)).map((c) => c.body.trim()).join("\n\n").slice(0, 6000);

export async function desk(gh, { owner, now = Date.now(), log = console.log }) {
  if (["on", "true"].includes(process.env.ORCH_PAUSED)) return log("전체 멈춤이 켜져 있어 아무것도 하지 않음");
  const seen = new Map();
  for (const l of ["cancel", "run", "go", "human", "photoOk"]) for (const i of await gh.all(`/issues?state=open&labels=${encodeURIComponent(LABEL[l])}`)) if (!i.pull_request && i.user?.login === owner) seen.set(i.number, i);
  for (const i of await gh.get(`/issues?state=closed&labels=${encodeURIComponent(LABEL.run)}&per_page=20`)) if (!i.pull_request && i.user?.login === owner) seen.set(i.number, i);
  const runs = (await Promise.all(["queued", "in_progress"].map((s) => gh.get(`/actions/workflows/${WORKFLOW}/runs?status=${s}&per_page=100`)))).flatMap((r) => r.workflow_runs);
  const cards = [];
  for (const i of [...seen.values()].sort((a, b) => a.number - b.number)) {
    const comments = await gh.all(`/issues/${i.number}/comments`);
    cards.push({ n: i.number, issue: i, comments, open: i.state === "open", labels: i.labels.map((l) => l.name), state: readState(comments, owner), active: runs.filter((r) => Number(runName.exec(r.display_title)?.[1]) === i.number) });
  }
  for (const c of cards) c.active = c.active.length ? c.active : null;
  for (const c of cards) {
    const act = decide({ ...c, now, busy: cards.some((o) => o !== c && holds(o, now) && (o.active || o.n < c.n || !c.labels.includes(LABEL.run))) });
    if (act !== "none") log(`#${c.n}: ${act}`);
    try { await ACTS[act]?.(gh, c, { owner, now }); } catch (e) { log(`::warning::#${c.n} ${act}: ${e.message}`); }
  }
}

const stopRuns = (gh, c) => Promise.all((c.active ?? []).map((r) => gh.post(`/actions/runs/${r.id}/cancel`, {}, { token: process.env.READ_TOKEN }).catch(() => null)));

const ACTS = {
  async start(gh, c, { now }) {
    const { card, problems } = parseCard(c.issue.title, c.issue.body);
    const s = !c.state || ["done", "cancelled"].includes(c.state.phase) ? { ...newState(now), comment: c.state?.comment } : c.state;   // 다시 연 카드는 처음부터
    if (problems.length) return ask(gh, c.n, s, "card", `카드에 고칠 곳이 있어 시작하지 않았어요.\n${problems.map((p) => `- ${p}`).join("\n")}\n\n고친 뒤 \`${LABEL.go}\`를 붙여 주세요.`);
    c.labels.push(LABEL.run); c.state = s;
    if (route(card.answers).askBefore && !s.ok.before) return ask(gh, c.n, s, "before", `저장된 것의 모양이 바뀌는 일이라 만들기 전에 여쭤요.\n- 되돌리는 법: ${card.why.store}\n\n이대로 좋으면 \`${LABEL.go}\`를 붙여 주세요.`);
    note(s, "만들기 시작");
    await gh.label(c.n, [LABEL.run], [LABEL.go]);
    await wake(gh, c.n, s, "make", now);
  },
  async answer(gh, c, { owner, now }) {
    const s = c.state, { kind, at } = s.ask, said = owned(c.comments, owner, at);
    c.labels = [...c.labels.filter((l) => ![LABEL.human, LABEL.go].includes(l)), LABEL.run];
    s.waited += now - at; delete s.ask; s.tries = 0;
    if (kind === "card") { s.phase = "make"; delete s.ok.before; }
    if (said) { s.said = [s.said, said].filter(Boolean).join("\n\n").slice(-6000); s.findings = []; delete s.reuse; s.round = Math.min(s.round, MAX_ROUNDS); }
    if (["before", "rise"].includes(kind) || (!said && ["photo", "merge"].includes(kind))) s.ok[kind] = ["photo", "merge"].includes(kind) ? s.sha : true;   // 보신 그 코드에만
    if (kind === "rounds") s.round = 1;
    note(s, said ? "답을 받아 고침" : "이어서 하라는 답을 받음");
    const phase = !said && ["photo", "merge"].includes(kind) ? "settle" : "make";
    if (kind === "rise" && !said) s.reuse = "rise";
    if (kind === "card") {   // 카드를 고쳤을 수 있으니 처음부터 다시 읽는다
      await gh.label(c.n, [], [LABEL.human]);
      return ACTS.start(gh, c, { now });
    }
    await gh.label(c.n, [LABEL.run], [LABEL.human, LABEL.go, LABEL.photo, LABEL.photoOk]);
    await wake(gh, c.n, s, phase, now);
  },
  async resume(gh, c, { now }) {
    if (!c.state) return ACTS.start(gh, c, { now });   // 카드인지부터 본다
    const s = c.state;
    if (!s.until) s.tries += 1;   // 한도를 기다린 것은 실패로 세지 않는다
    note(s, s.until ? "사용량 한도가 풀려 이어서 함" : "끊긴 일을 이어서 함");
    await gh.label(c.n, [], [LABEL.go]);
    await wake(gh, c.n, s, s.phase === "ask" ? "make" : s.phase, now);
  },
  lost: (gh, c) => ask(gh, c.n, c.state, "rounds", `세 번 이어서 해 봤지만 도중에 끊겨요. 실행 기록을 봐야 해요.\n\n다시 하려면 \`${LABEL.go}\`를, 그만두려면 \`${LABEL.cancel}\`을 붙여 주세요.`),
  async halt(gh, c) {
    await stopRuns(gh, c);
    if (c.state) { Object.assign(c.state, { sent: 0, tries: 0, held: c.state.held ?? Date.now() }); await saveState(gh, c.n, note(c.state, "사용자가 멈춤")); }
    await gh.label(c.n, [], [LABEL.run, LABEL.go]);   // 그래서 멈춤을 떼기만 해서는 다시 시작하지 않는다
    c.labels = c.labels.filter((l) => ![LABEL.run, LABEL.go].includes(l));
  },
  async cancel(gh, c, { now }) {
    await stopRuns(gh, c);
    if (c.state?.pr) await gh.patch(`/pulls/${c.state.pr}`, { state: "closed" }).catch(() => null);
    await gh.del(`/git/refs/heads/${branchOf(c.n)}`);
    if (c.state) { Object.assign(c.state, { phase: "cancelled", end: now }); await saveState(gh, c.n, note(c.state, "취소함. 합친 것은 없어요")); }
    await gh.label(c.n, [], [LABEL.run, LABEL.go, LABEL.human, LABEL.photo, LABEL.cancel]);
    if (c.open) await gh.patch(`/issues/${c.n}`, { state: "closed", state_reason: "not_planned" });
    c.labels = []; c.open = false;
  },
};
