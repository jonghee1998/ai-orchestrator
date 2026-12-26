import assert from "node:assert/strict";
import { test } from "node:test";
import { cardState, isCard, parseCardRun, pastRun } from "./card";
import past from "./past-plans.json";

const body = "### 무엇을\n테두리\n\n### 지금 → 바뀐 뒤\n- 회색 → 파랑\n";
const say = (state: object, login = "o") => ({ body: `<!-- orch-card ${JSON.stringify(state)} -->\n- 시작`, user: { login } });
const issue = (labels: string[], state = "open", b = body) => ({ number: 7, html_url: "u", title: "[카드] 테두리", body: b, state, labels: labels.map((name) => ({ name })), user: { login: "o" } });
const run = (labels: string[], state: object | null, open = "open") => parseCardRun("o/r", issue(labels, open), state ? [say(state)] : [], 1000)!;

test("카드 상태가 화면의 상태로 옮겨진다", () => {
  assert.equal(run([], null).status, "waiting");
  assert.equal(run(["orch:run"], { phase: "make", round: 1 }).status, "implementing");
  assert.equal(run(["orch:run"], { phase: "make", round: 2 }).status, "fixing");
  assert.equal(run(["orch:run"], { phase: "check" }).status, "reviewing");
  assert.equal(run(["orch:run"], { phase: "settle" }).status, "finalizing");
  assert.equal(run(["orch:done"], { phase: "done" }, "closed").status, "done");
  assert.equal(run(["orch:cancel"], { phase: "cancelled" }, "closed").status, "cancelled");
  assert.equal(run([], null).name, "테두리");
});

test("사람을 기다리는 것과 한도를 기다리는 것", () => {
  const photo = run(["orch:screen-review"], { phase: "ask", ask: { kind: "photo", at: 5 }, pr: 9 });
  assert.deepEqual([photo.statusLabel, photo.screenWait, photo.needsUser, photo.finalPr], ["사진 확인 대기", "ask", true, 9]);
  const ask = run(["orch:human"], { phase: "ask", ask: { kind: "card" } });
  assert.deepEqual([ask.status, ask.needsUser], ["blocked", true]);
  assert.equal(run(["orch:human"], { phase: "make" }).needsUser, true, "사람이 멈춘 카드");
  const both = run(["orch:human", "orch:screen-review"], { phase: "ask", ask: { kind: "photo" } });
  assert.deepEqual([both.status, both.screenWait, run(["orch:human"], null).status], ["blocked", null, "blocked"], "멈춤이 먼저");
  const wait = run(["orch:run"], { phase: "make", until: 2000 });
  assert.deepEqual([wait.held, wait.needsUser], ["Claude 사용량 한도", false]);
});

test("소유자가 아닌 댓글과 옛 계획은 읽지 않는다", () => {
  assert.equal(cardState([say({ phase: "done" }, "x")], "o"), null);
  assert.equal(cardState([say({ phase: "make" }), { body: "<!-- orch-card {깨짐 -->", user: { login: "o" } }], "o")?.phase, "make");
  assert.equal(isCard({ body: "```json\n{}\n```" }), false);
  assert.equal(parseCardRun("o/r", issue([], "open", "계획"), []), null);
  assert.equal(parseCardRun("o/r", { ...issue([]), user: { login: "x" } }, []), null, "공개 저장소라 남이 연 같은 모양의 Issue도 온다");
});

test("승인: 시작을 시키지 않은 카드에만 값이 있고, 카드 글이 바뀌면 값도 바뀐다", () => {
  const a = run([], null).approve;
  assert.match(a!, /^[0-9a-f]{16}$/);
  assert.notEqual(parseCardRun("o/r", issue([], "open", `${body}\n더함`), [])!.approve, a);
  for (const r of [run(["orch:go"], null), run(["orch:human"], null), run([], { phase: "make" }), run([], null, "closed")]) assert.equal(r.approve, undefined);
});

test("지난 계획은 뽑아 둔 파일에서만 읽는다: 끝난 것만, 로드맵 단계와 함께", () => {
  const url = "https://github.com/x", repo = "jonghee1998/ai-teaching";
  const p = pastRun(repo, { number: 347, html_url: url })!;
  assert.deepEqual([p.status, p.phase, p.url, p.needsUser], ["done", "7", url, false]);
  assert.deepEqual([pastRun(repo, { number: 1, html_url: url }), pastRun("o/r", { number: 347, html_url: url })], [null, null]);
  const stopped = past["jonghee1998/Quant-Auto-Trade"].find((x) => x.status === "cancelled")!;
  assert.equal(pastRun("jonghee1998/Quant-Auto-Trade", { number: stopped.number, html_url: url }), null);
});
