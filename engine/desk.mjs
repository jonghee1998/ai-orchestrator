// 다음에 할 일을 정하는 단 한 곳. 무슨 일로 깨어나든 지금 모습을 처음부터 읽고 정한다.
import { GUIDE, parseCard } from "./card.mjs";
import { WORKFLOW } from "./gh.mjs";
import { goOn } from "./next.mjs";
import { route } from "./scope.mjs";
import { closed, paused } from "./switches.mjs";
import { LABEL, ask, branchOf, ended, hear, name, newState, note, mark, pause, readState, resume, saveState, since, tell } from "./state.mjs";

const runName = /^card #(\d+) /;
export const LOST_MS = 4 * 60_000;   // 깨운 실행이 목록에 보이기까지 기다려 주는 시간

/** 사용자가 이 작업을 세웠나: 그만두기(cancel)나 멈춤(halt). 깨우는 자리와 도는 자리가 이것 하나로 본다. 엔진이 여쭙느라 붙인 것은 멈춤이 아니다. */
export function halted({ labels, open, state }) {
  if (!open || labels.includes(LABEL.cancel)) return "cancel";
  return labels.includes(LABEL.human) && state?.phase !== "ask" ? "halt" : null;
}
/** 카드 하나에 할 일. 순수 함수라 표로 시험한다. 카드끼리는 기다리지 않는다: 같은 곳을 고쳤으면 나중 것이 합칠 때 새 main에 맞춘다. */
export function decide({ labels, open, state, active, now }) {
  const has = (l) => labels.includes(LABEL[l]);
  const stop = halted({ labels, open, state });
  if (stop === "cancel") return has("cancel") || has("run") ? "cancel" : "none";   // 이미 닫힌 것은 손댈 것이 없다
  if (stop === "halt") return active || has("run") ? "halt" : "none";   // 그 라벨을 떼기 전에는 다시 시작하지 않는다
  if (state?.phase === "ask") return has("go") || (has("photoOk") && state.ask?.kind === "final") ? "answer" : "none";
  if (active) return "none";
  if (state?.until && state.until > now) return "none";
  if (!has("run")) return has("go") ? "start" : "none";
  if (now - (state?.sent ?? 0) < LOST_MS) return "none";
  return "resume";
}

/** 이어서 돌린다. run이 있으면 그 실행의 끊긴 자리만 다시 돌린다(앞 자리가 남긴 것을 그대로 쓴다). */
export async function wake(gh, n, s, phase, now = Date.now(), run = null) {
  if (phase === "make" && !await fit(gh, n, s, await gh.get(`/issues/${n}`))) return;
  Object.assign(resume(s, now), { phase, sent: now }); delete s.until;
  await saveState(gh, n, s);
  if (run) await gh.rerun(run);
  else await gh.dispatch({ issue: String(n), phase });
}
/** 이 명세로 만들어도 되나: 고칠 곳이 있거나 먼저 여쭐 것이면 여쭙고 false. 만들러 갈 때마다(wake) 본다: 도중에 고치신 명세도 처음 것과 똑같이 본다. 크기만 처음에만 본다. */
async function fit(gh, n, s, issue) {
  const { card, problems: wrong, big } = parseCard(issue.title, issue.body), problems = s.code ? wrong : [...wrong, ...big];   // 이미 낸 코드가 있으면 나누기에는 늦었다
  if (problems.length) await ask(gh, n, s, "card", `카드에 고칠 곳이 있어 ${s.sent ? "멈췄어요" : "시작하지 않았어요"}.\n${problems.map((p) => `- ${p}`).join("\n")}\n사용자께 여쭐 것은 없어요. 명세를 쓴 Claude가 고쳐요. 쓰는 법: ${GUIDE}`);
  else if (route(card.answers).askBefore && s.ok.before !== name(card.why.store)) await ask(gh, n, s, "before", `저장된 것의 모양이 바뀌는 일이라 만들기 전에 여쭤요.\n- 되돌리는 법: ${card.why.store}`);
  else return true;
  return false;
}

export async function desk(gh, { owner, now = Date.now(), log = console.log }) {
  if (paused()) return log("전체 멈춤이 켜져 있어 아무것도 하지 않음");
  const seen = new Map();
  for (const l of ["cancel", "run", "go", "human", "photoOk"]) for (const i of await gh.all(`/issues?state=open&labels=${encodeURIComponent(LABEL[l])}`)) if (!i.pull_request && i.user?.login === owner) seen.set(i.number, i);
  for (const i of await gh.get(`/issues?state=closed&labels=${encodeURIComponent(LABEL.run)}&per_page=20`)) if (!i.pull_request && i.user?.login === owner) seen.set(i.number, i);
  // 작업 사이를 건너는 실행은 상태로 고른 목록에 안 잡힐 때가 있어 최근 목록도 본다. 상태로 고른 것은 오래된 실행을 다시 돌릴 때를 위한 것이다.
  const listed = await Promise.all(["", "status=queued&", "status=in_progress&"].map((q) => gh.get(`/actions/workflows/${WORKFLOW.engine}/runs?${q}per_page=100`)));
  const runs = [...new Map(listed.flatMap((r) => r.workflow_runs).map((r) => [r.id, r])).values()];
  const cards = [];
  for (const i of [...seen.values()].sort((a, b) => a.number - b.number)) {
    const state = readState(await gh.all(`/issues/${i.number}/comments`), owner);
    const { labels } = state?.phase === "ask" ? await gh.get(`/issues/${i.number}`) : i;   // 목록을 읽은 뒤에 여쭌 것이면 목록의 라벨은 그 물음의 답이 아니다
    cards.push({ n: i.number, issue: i, open: i.state === "open", labels: labels.map((l) => l.name), state, runs: runs.filter((r) => Number(runName.exec(r.display_title)?.[1]) === i.number) });
  }
  for (const c of cards) { const active = c.runs.filter((r) => r.status !== "completed"); c.active = active.length ? active : null; }
  for (const c of cards) {
    const act = decide({ ...c, now });
    if (act !== "none") log(`#${c.n}: ${act}`);
    try { await ACTS[act]?.(gh, c, { owner, now }); } catch (e) { log(`::warning::#${c.n} ${act}: ${e.message}`); }
  }
}

const stopRuns = (gh, c) => Promise.all((c.active ?? []).map((r) => gh.stop(r.id).catch(() => null)));

export const ACTS = {
  async start(gh, c, { now }) {
    const s = !c.state || ended(c.state) ? { ...newState(now), ...(c.state && Object.fromEntries(["comment", "heard", "said", "old", "card"].map((k) => [k, c.state[k]]))) } : c.state;   // 다시 연 카드는 처음부터. 하신 말씀만 이어받는다
    if (!await fit(gh, c.n, s, c.issue)) return;   // 잠겨 있어도 고칠 곳은 먼저 알린다
    const why = await closed(gh, process.env, now);
    if (why) {   // 라벨은 그대로 두어, 풀리면 다음에 깨어날 때 저절로 시작한다
      return s.log.at(-1) === why ? undefined : saveState(gh, c.n, note(pause(s, now), why));
    }
    note(s, "일을 시작함");
    await gh.label(c.n, [LABEL.run], [LABEL.go, LABEL.done]);
    await wake(gh, c.n, s, s.phase, now);   // 직접 멈추셨던 일은 멈춘 그 자리부터: 합친 뒤였으면 다시 만들지 않고 배포부터 본다
  },
  async answer(gh, c, { owner, now }) {
    const s = c.state, { kind, what, then } = s.ask, { card } = parseCard(c.issue.title, c.issue.body), heard = hear(s, { card, comments: await gh.all(`/issues/${c.n}/comments`) }, owner), said = heard || what;   // 라벨을 본 뒤에 다시 읽는다: 라벨보다 먼저 적으신 말씀을 놓치지 않게. AI가 물은 것에 이어 가라고만 하셔도 답이다
    resume(s, now);
    if (said && !heard && since(s) !== "card") tell(s, `${what}\n→ 이대로 이어 간다`);   // 물은 AI가 읽은 명세를 그 뒤에 고치셨으면 그것이 답이다
    if (said) { s.findings = []; for (const k of ["merged", "again"]) delete s[k]; }   // 합친 뒤의 답이면 새 main에서 새로 만든다. 앞서 만든 것이 이 답으로 만든 것이 아님은 다음 자리가 안다(seat.mjs의 renew)
    if (kind === "before") s.ok.before = name(card.why.store);   // 보신 되돌리는 법까지만. 그것을 고치시면 다시 여쭙는다
    if (kind === "rise") s.ok.rise = s.answers;   // 여쭌 그 답까지만. 뒤에 또 바뀌면 다시 여쭙는다
    if (kind === "final" && !said) mark(s, "final");   // 보신 그 코드에만
    s.track = {};
    note(s, said ? "답을 받아 고침" : "이어서 하라는 답을 받음");
    if (kind === "card") {   // 카드를 고쳤을 수 있으니 처음부터 다시 읽는다
      s.phase = "make";
      await gh.label(c.n, [], [LABEL.human]);
      return ACTS.start(gh, c, { now });
    }
    await gh.label(c.n, [LABEL.run], [LABEL.human, LABEL.go, LABEL.photo, LABEL.photoOk]);
    await wake(gh, c.n, s, said ? "make" : then, now);
  },
  async resume(gh, c, { now }) {
    if (!c.state) return ACTS.start(gh, c, { now });   // 카드인지부터 본다
    const s = c.state, { phase } = s;
    await gh.label(c.n, [], [LABEL.go]);
    if (s.until) return wake(gh, c.n, note(s, "사용량 한도가 풀려 이어서 함"), phase, now);   // 한도를 기다린 것은 안 끝난 것으로 세지 않는다
    const last = c.runs[0];
    const run = last && last.conclusion !== "success" && Date.parse(last.run_started_at) > (s.sent ?? 0) - 5000 ? last.id : null;   // 깨운 뒤에 돈 그 실행
    await goOn(gh, c.n, s, { phase, where: "lost", why: "실행이 도중에 끊김", run }, now);
  },
  async halt(gh, c) {
    await stopRuns(gh, c);
    if (c.state) { await saveState(gh, c.n, note(Object.assign(pause(c.state), { sent: 0 }), "사용자가 멈춤")); }
    await gh.label(c.n, [], [LABEL.run, LABEL.go]);   // 그래서 멈춤을 떼기만 해서는 다시 시작하지 않는다
  },
  async cancel(gh, c, { now }) {
    await stopRuns(gh, c);
    if (c.state?.pr) await gh.patch(`/pulls/${c.state.pr}`, { state: "closed" }).catch(() => null);
    await gh.del(`/git/refs/heads/${branchOf(c.n)}`);
    if (c.state) { Object.assign(c.state, { phase: "cancelled", end: now }); await saveState(gh, c.n, note(c.state, c.state.merged ? "여기서 끝냄. 합친 것은 그대로 있어요" : "취소함. 합친 것은 없어요")); }
    await gh.label(c.n, [], [LABEL.run, LABEL.go, LABEL.human, LABEL.photo, LABEL.cancel]);
    if (c.open) await gh.patch(`/issues/${c.n}`, { state: "closed", state_reason: "not_planned" });
  },
};
