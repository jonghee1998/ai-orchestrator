import assert from "node:assert/strict";
import { test } from "node:test";
import { cardState, isCard, parseCardRun } from "./card";
import { parseRun } from "./model";

const body = "### 무엇을\n테두리\n\n### 지금 → 바뀐 뒤\n- 회색 → 파랑\n";
const say = (state: object, login = "o") => ({ body: `<!-- orch-card ${JSON.stringify(state)} -->\n- 시작`, user: { login } });
const issue = (labels: string[], state = "open", b = body) => ({ number: 7, html_url: "u", title: "[카드] 테두리", body: b, state, labels: labels.map((name) => ({ name })) });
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
  assert.equal(parseRun("o/r", issue(["orch:run"])), null, "카드는 옛 읽기가 잡지 않아 두 번 나오지 않는다");
});
