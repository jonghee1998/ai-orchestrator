import test from "node:test";
import assert from "node:assert/strict";
import { decide, desk } from "../desk.mjs";
import { ASKS, ask, did, finalText, mark, newState, readState, render } from "../state.mjs";
import { CARD } from "./fixture.mjs";

const NOW = 1e12, st = (o) => ({ ...newState(NOW - 1e6), ...o });
const d = (o) => decide({ labels: [], open: true, state: null, active: null, now: NOW, ...o });
test("다음에 할 일 표", () => {
  const run = ["orch:run"], go = ["orch:go"], active = [{}];
  for (const [want, o] of [
    ["start", { labels: go }],
    ["none", { labels: run, active, state: st() }],
    ["resume", { labels: run, state: st({ sent: NOW - 6e5 }) }],
    ["none", { labels: run, state: st({ sent: NOW - 1e4 }) }],
    ["none", { labels: run, state: st({ until: NOW + 1 }) }],
    ["resume", { labels: run, state: st({ until: NOW - 1 }) }],
    ["halt", { labels: [...run, "orch:human"], active, state: st() }],
    // 직접 멈추신 일은 어떤 때에도 다시 시작하지 않는다
    ["halt", { labels: [...run, "orch:human"], state: st() }],
    ["none", { labels: [...go, "orch:human"], state: st() }],
    ["halt", { labels: [...run, "orch:human"], state: st({ until: NOW - 1 }) }],
    // 엔진이 여쭌 것은 답이 와야 이어 간다
    ["none", { labels: ["orch:human"], state: st({ phase: "ask" }) }],
    ["answer", { labels: ["orch:human", "orch:go"], state: st({ phase: "ask" }) }],
    ["answer", { labels: ["orch:screen-review", "orch:screen-ok"], state: st({ phase: "ask", ask: { kind: "final" } }) }],
    ["none", { labels: ["orch:human", "orch:screen-ok"], state: st({ phase: "ask", ask: { kind: "before" } }) }],
    ["cancel", { labels: [...run, "orch:cancel"], active }],
    ["cancel", { labels: run, open: false }],
    ["none", { labels: ["orch:done"], open: false }],
  ]) assert.equal(d(o), want, JSON.stringify(o));
});
test("상태는 적은 그대로 읽히고, 남이 쓴 것은 안 믿는다", () => {
  const s = st({ findings: ["a --> b <script>"], sha: "abc" }), body = render(s, NOW);
  assert.deepEqual(readState([{ id: 7, user: { login: "me" }, body }], "me"), { ...s, comment: 7 });
  assert.equal(readState([{ id: 7, user: { login: "other" }, body }], "me"), null);
});

/** 가짜 GitHub: 한 저장소의 Issue와 댓글, 깨운 실행만 흉내 낸다. */
function fake(issues) {
  for (const i of issues) i.user ??= { login: "me" };
  const log = [], comments = new Map(issues.map((i) => [i.number, i.comments ?? []]));
  let id = 1;
  const find = (n) => issues.find((i) => i.number === Number(n));
  const gh = {
    repo: "me/r", log, comments,
    async all(p) { return gh.get(p); },
    async get(p) {
      let m;
      if ((m = /^\/issues\?state=(\w+)&labels=([^&]+)/.exec(p))) return issues.filter((i) => i.state === m[1] && i.labels.some((l) => l.name === decodeURIComponent(m[2])));
      if ((m = /^\/issues\/(\d+)\/comments/.exec(p))) return comments.get(Number(m[1]));
      if ((m = /^\/issues\/(\d+)$/.exec(p))) return find(m[1]);
      if (p.includes("/runs?per_page=")) return { workflow_runs: gh.past ?? [] };   // 고르지 않은 최근 목록
      if (p.includes("/runs?status=")) return { workflow_runs: p.includes("in_progress") ? gh.runs ?? [] : [] };
      throw new Error(p);
    },
    async post(p, b) { const m = /^\/issues\/(\d+)\/comments/.exec(p); if (m) { const c = { id: id++, user: { login: "me" }, body: b.body, created_at: new Date(NOW).toISOString() }; comments.get(Number(m[1])).push(c); return c; } log.push(`POST ${p}`); return {}; },
    async patch(p, b) { const m = /^\/issues\/comments\/(\d+)/.exec(p); if (m) { for (const l of comments.values()) for (const c of l) if (c.id === Number(m[1])) c.body = b.body; } else { log.push(`PATCH ${p} ${b.state}`); const i = /^\/issues\/(\d+)$/.exec(p); if (i) find(i[1]).state = b.state; } return {}; },
    async del(p) { log.push(`DELETE ${p}`); },
    async label(n, add, drop) { const i = find(n); i.labels = [...i.labels.filter((l) => !drop.includes(l.name)), ...add.map((name) => ({ name }))]; },
    say: (n, body) => gh.post(`/issues/${n}/comments`, { body: `🤖 ${body}` }),
    async dispatch(i) { log.push(`run ${i.issue} ${i.phase}`); },
    rerun: (id) => gh.post(`/actions/runs/${id}/rerun-failed-jobs`), stop: (id) => gh.post(`/actions/runs/${id}/cancel`),
  };
  return gh;
}
const issue = (number, body, ...labels) => ({ number, title: "카드", body, state: "open", labels: labels.map((name) => ({ name })) });
const names = (i) => i.labels.map((l) => l.name).sort();
const go = (gh, now = NOW) => desk(gh, { owner: "me", now, log: () => {} });

test("맡긴 카드는 서로 기다리지 않고 함께 돈다", async () => {
  const a = issue(1, CARD, "orch:go"), b = issue(2, CARD, "orch:go"), gh = fake([a, b]);
  await go(gh); await go(gh);
  assert.deepEqual(gh.log, ["run 1 make", "run 2 make"]);
});
test("카드가 틀리면 시작하지 않고 무엇이 빠졌는지 알린다", async () => {
  const a = issue(1, "아무 글", "orch:go"), gh = fake([a]);
  await go(gh);
  assert.deepEqual(gh.log, []); assert.deepEqual(names(a), ["orch:human"]);
  assert.ok(gh.comments.get(1).some((c) => c.body.startsWith("🤖") && c.body.includes("비어 있어요")));
  a.body = CARD; a.labels.push({ name: "orch:go" }); await go(gh);
  assert.deepEqual(gh.log, ["run 1 make"]);
});
test("저장 모양이 바뀌는 일은 만들기 전에 여쭙고, 답이 오면 시작한다", async () => {
  const a = issue(1, CARD.replace("- 저장된 것: 아니오", "- 저장된 것: 예, 칸을 더함. 되돌리는 법: 칸을 지움"), "orch:go"), gh = fake([a]);
  await go(gh);
  assert.deepEqual([gh.log, names(a)], [[], ["orch:human"]]);
  await go(gh); assert.deepEqual(gh.log, []);
  a.labels.push({ name: "orch:go" }); await go(gh);
  assert.deepEqual([gh.log, names(a)], [["run 1 make"], ["orch:run"]]);
});
test("사진 확인에 댓글로 고칠 곳을 적으면 다시 만들고, 없으면 합치러 간다", async () => {
  for (const [said, phase] of [["더 진하게 해 주세요", "make"], [null, "settle"]]) {
    const a = issue(1, CARD, "orch:screen-review", "orch:go"), s = st({ phase: "ask", ask: { kind: "final", at: NOW - 1000, then: "settle" }, sha: "abc", code: "abc" });
    a.comments = [{ id: 90, user: { login: "me" }, body: render(s, NOW), created_at: "2001-01-01" }, { id: 91, user: { login: "me" }, body: "🤖 봐 주세요", created_at: new Date(NOW).toISOString() }, { id: 92, user: { login: "other" }, body: "지워 주세요", created_at: new Date(NOW).toISOString() }];
    if (said) a.comments.push({ id: 93, user: { login: "me" }, body: said, created_at: new Date(NOW).toISOString() });
    const gh = fake([a]); await go(gh);
    assert.deepEqual(gh.log, [`run 1 ${phase}`]);
    const now = readState(gh.comments.get(1), "me");
    assert.equal(now.said ?? null, said); assert.equal(now.seen?.final, said ? undefined : "abc"); assert.equal(now.waited, 1000);
  }
});
test("사진과 되돌리기 어려운 일은 한 글로 묻고, 둘 다 적힌다", () => {
  const both = finalText({ photo: "바뀐 화면을 봐 주세요.", risk: "되돌리기 어려운 일이라 합치기 전에 여쭤요." });
  assert.ok(both.includes("바뀐 화면을 봐 주세요.") && both.includes("되돌리기 어려운 일이라"));
  assert.ok(!finalText({ photo: "바뀐 화면을 봐 주세요.", risk: false }).includes("되돌리기"));
});
test("어느 물음이든 답하는 법이 끝에 한 번, 같은 모양으로 붙는다", async () => {
  for (const kind of ASKS) {
    const said = [], gh = { async label() {}, async say(_, t) { said.push(t); }, async post() { return { id: 1 }; } };
    await ask(gh, 1, newState(NOW), kind, "물음");
    assert.match(said[0], /^물음\n\n[^`]+ `orch:go`, [^`]+ `orch:go`, 그만두려면 `orch:cancel`\. 라벨은 [^`]+Claude가 붙여요\.$/, kind);
  }
});
test("취소하면 도는 것을 끄고 갈래를 지우고 닫는다", async () => {
  const a = issue(1, CARD, "orch:run", "orch:cancel"); a.comments = [{ id: 90, user: { login: "me" }, body: render(st({ pr: 5 }), NOW) }];
  const gh = fake([a]); gh.runs = [{ id: 77, display_title: "card #1 make" }]; await go(gh);
  assert.deepEqual(gh.log, ["POST /actions/runs/77/cancel", "PATCH /pulls/5 closed", "DELETE /git/refs/heads/orch/card-1", "PATCH /issues/1 closed"]);
  assert.deepEqual([a.state, names(a)], ["closed", []]);
});

test("합친 뒤 배포가 실패해 여쭌 것: 고치라고 하면 새로 만들고, 그대로 두라고 하면 합친 것은 그대로라고 적는다", async () => {
  const s = st({ phase: "ask", ask: { kind: "stop", at: NOW - 1000, then: "settle" }, sha: "x", merged: "abc", again: [3], pr: 5 }), at = new Date(NOW).toISOString();
  for (const [said, label, want] of [["칸을 먼저 만들어 주세요", "orch:go", ["run 1 make", undefined]], [null, "orch:go", ["run 1 settle", "abc"]]]) {
    const a = issue(1, CARD, "orch:human", label); a.comments = [{ id: 90, user: { login: "me" }, body: render(s, NOW), created_at: "2001-01-01" }, ...(said ? [{ id: 91, user: { login: "me" }, body: said, created_at: at }] : [])];
    const gh = fake([a]); await go(gh); assert.deepEqual([gh.log.at(-1), readState(gh.comments.get(1), "me").merged], want);
  }
  const b = issue(1, CARD, "orch:human", "orch:cancel"); b.comments = [{ id: 90, user: { login: "me" }, body: render(s, NOW) }]; const gh = fake([b]); await go(gh);
  assert.match(readState(gh.comments.get(1), "me").log.at(-1), /합친 것은 그대로/);
});
test("앞서 붙은 시작 라벨은 새 물음의 답이 되지 않는다", async () => {
  const issues = [{ number: 1, state: "open", title: "t", body: CARD, labels: [{ name: "orch:run" }, { name: "orch:go" }] }], gh = fake(issues);
  const seen = [], say = gh.say; gh.say = (n, b) => { seen.push(issues[0].labels.map((l) => l.name)); return say(n, b); };
  await ask(gh, 1, st(), "final", "합칠까요?");
  assert.ok(!seen[0].includes("orch:go"));
});
test("목록을 읽은 뒤에 여쭌 물음은, 목록에 남은 시작 라벨로 답한 것이 되지 않는다", async () => {
  const a = issue(1, CARD, "orch:run", "orch:go"); a.comments = [{ id: 90, user: { login: "me" }, body: render(st({ phase: "ask", ask: { kind: "final", at: NOW, then: "settle" }, sha: "x", code: "x" }), NOW) }];
  const gh = fake([a]), get = gh.get; gh.get = async (p) => (p === "/issues/1" ? { ...a, labels: [{ name: "orch:human" }] } : get(p));
  await go(gh); assert.deepEqual(gh.log, []); assert.equal(readState(gh.comments.get(1), "me").phase, "ask");
});
test("라벨을 읽기 바로 앞에 적으신 말씀도 답으로 읽는다", async () => {
  const a = issue(1, CARD, "orch:human", "orch:go"); a.comments = [{ id: 90, user: { login: "me" }, body: render(st({ phase: "ask", ask: { kind: "final", at: NOW - 1000, then: "settle" }, sha: "x", code: "x" }), NOW) }];
  const gh = fake([a]), get = gh.get; gh.all = async (p) => structuredClone(await gh.get(p));
  gh.get = async (p) => { if (p === "/issues/1") gh.comments.get(1).push({ id: 91, user: { login: "me" }, body: "더 진하게", created_at: new Date(NOW).toISOString() }); return get(p); };
  await go(gh); assert.deepEqual(gh.log, ["run 1 make"]);
});
test("한 일은 그 일을 마친 코드의 이름으로만 안다: 이름이 바뀌면 모두 안 한 것이다", () => {
  const s = st({ sha: "a" }); assert.equal(did(s, "review"), false);   // 아직 낸 코드가 없음
  s.code = "a"; mark(s, "review"); mark(s, "final"); s.sha = "b"; assert.deepEqual(["made", "review", "final"].map((k) => did(s, k)), [false, true, true]);   // 얹기만 해서 커밋만 바뀜
  s.code = "b"; assert.deepEqual(["review", "final"].map((k) => did(s, k)), [false, false]);
});
test("도중에 끊긴 실행은 처음부터가 아니라 끊긴 자리만 다시 돌린다", async () => {
  const past = (started) => [{ id: 8, display_title: "desk" }, { id: 7, display_title: "card #1 make", status: "completed", conclusion: "failure", run_started_at: new Date(started).toISOString() }];
  for (const [started, want] of [[NOW - 5e5, "POST /actions/runs/7/rerun-failed-jobs"], [NOW - 9e5, "run 1 make"]]) {   // 깨우기 전의 실행이면 새로 깨운다
    const a = issue(1, CARD, "orch:run"); a.comments = [{ id: 90, user: { login: "me" }, body: render(st({ sent: NOW - 6e5 }), NOW) }];
    const gh = fake([a]); gh.past = past(started); await go(gh);
    assert.deepEqual(gh.log, [want]);
  }
});
test("상태로 고른 목록에 안 잡혀도 아직 안 끝난 실행이 있으면 끊긴 것으로 보지 않고, 멈추라면 그 실행을 멈춘다", async () => {
  for (const status of ["pending", "queued", "in_progress"]) for (const [labels, want] of [[["orch:run"], []], [["orch:run", "orch:human"], ["POST /actions/runs/7/cancel"]]]) {
    const a = issue(1, CARD, ...labels); a.comments = [{ id: 90, user: { login: "me" }, body: render(st({ sent: NOW - 6e5 }), NOW) }];
    const gh = fake([a]); gh.past = [{ id: 7, display_title: "card #1 make", status }]; await go(gh);
    assert.deepEqual(gh.log, want, `${status} ${labels}`);
  }
});
test("남이 쓴 카드는 라벨이 붙어도 하지 않는다", async () => {
  const gh = fake([{ number: 1, state: "open", title: "t", body: CARD, user: { login: "other" }, labels: [{ name: "orch:go" }] }]);
  await desk(gh, { owner: "me", now: NOW, log() {} });
  assert.deepEqual(gh.log, []);
});
test("직접 멈춘 일은 멈춤을 떼고 orch:go까지 붙여야 다시 한다", async () => {
  const issues = [{ number: 1, state: "open", title: "t", body: CARD, labels: [{ name: "orch:run" }, { name: "orch:human" }], comments: [{ id: 9, user: { login: "me" }, body: render(st({ phase: "settle" }), NOW), created_at: new Date(NOW - 1e6).toISOString() }] }];
  const gh = fake(issues), turn = () => desk(gh, { owner: "me", now: NOW + 1e7, log() {} }), runs = () => gh.log.filter((l) => l.startsWith("run")).length;
  await turn(); await turn(); assert.equal(runs(), 0);
  issues[0].labels = issues[0].labels.filter((l) => l.name !== "orch:human");
  await turn(); assert.equal(runs(), 0);
  issues[0].labels.push({ name: "orch:go" });
  await turn(); assert.equal(runs(), 1); assert.equal(gh.log.at(-1), "run 1 settle");   // 멈춘 자리부터. 처음부터 다시 만들지 않는다
});
test("상태가 없는데 일하는 중으로 적힌 Issue는 카드인지부터 본다", async () => {
  const gh = fake([{ number: 1, state: "open", title: "옛 계획", body: "카드가 아님", labels: [{ name: "orch:run" }] }]);
  await desk(gh, { owner: "me", now: NOW, log() {} });
  assert.deepEqual(gh.log.filter((l) => l.startsWith("run")), []);
});
