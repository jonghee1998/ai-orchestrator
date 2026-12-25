// 2.265.0: 사람이 멈춰 둔 계획(orch:human)의 판단 한 곳과 그것을 쓰는 곳들. 흐름(순찰·이벤트)은 flow.test의 2.265.0.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import * as R from "./reconcile.mjs";
import { decide } from "./plan-review.mjs";
import { decideRevise } from "./plan-revise.mjs";
import { decideUnblock } from "./pm-unblock.mjs";
import { giveGo, startPlan } from "./work-source.mjs";
import { baseLost } from "./prewrite.mjs";
import { gate } from "./plan-next.mjs";

const HELD = [{ name: R.HUMAN_LABEL }], OWN = { login: "o", id: 1, type: "User" };
const body = (st = null) => "```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "a", task: "b", done_when: ["c"] }] }) + "\n```" + (st ? `\n${C.stateMarker({ v: 1, ...st })}` : "");
const issue = (labels = [], st = null, extra = {}) => ({ number: 7, title: "[plan] x", state: "open", user: OWN, body: body(st), labels, updated_at: "2026-01-01T00:00:00Z", ...extra });

test("personHeld: 계획 Issue의 orch:human만 — PR·다른 라벨·없음은 아님", () => {
  assert.equal(C.personHeld(issue(HELD)), true);
  assert.equal(C.personHeld(issue(["orch:human"])), true);
  for (const x of [{ title: "이름 바뀐 계획", body: body(), labels: HELD }, { title: "[plan] 깨진 계획", body: "", labels: HELD }]) assert.equal(C.personHeld(x), true);
  const todo = { number: 3, title: "사람 할 일 (자동 모드)", state: "open", body: "- [ ] 열쇠 넣기", labels: HELD };
  assert.equal(C.personHeld(todo), false); assert.equal(C.runState(todo), "idle");
  for (const x of [issue(), issue([{ name: "orch:blocked" }]), issue(HELD, null, { pull_request: {} }), null, {}]) assert.equal(C.personHeld(x), false);
});

test("runState: 멈춰 둔 계획은 어떤 상태든 held이고 다른 계획을 막지 않음. 취소·닫힘이 먼저", () => {
  for (const l of ["orch:run", "orch:wait", "orch:blocked", "orch:go"]) {
    const i = issue([...HELD, { name: l }], { status: "blocked", step: 1, blockedAt: new Date().toISOString() });
    assert.equal(C.runState(i), "held", l); assert.equal(C.blocksOtherRuns(i), false); assert.equal(C.blocksNextPlan(i), false);
  }
  assert.equal(C.runState(issue(HELD, { status: "cancelled" })), "cancelled");
  assert.equal(C.runState(issue(HELD, null, { state: "closed" })), "closed");
  assert.match(baseLost(issue(HELD, { status: "blocked" })), /멈춤/);
});

test("다음 계획 쓰기(gate): '사람 할 일' 목록은 피할 계획에 넣지 않고, 멈춰 둔 계획은 이유와 함께 넣음", () => {
  const todo = { number: 3, title: "사람 할 일 (자동 모드)", state: "open", body: "- [ ] 열쇠 넣기", labels: HELD };
  const g = gate({ auto: true, issues: [todo, issue(HELD, { status: "implementing", step: 1 })], human: todo, mainSha: "m", phases: [{ id: "1" }] });
  assert.equal(g.skip, false, g.reason); assert.deepEqual(g.parked.map((p) => [p.number, p.reason]), [[7, C.HELD_WHY]]);
});

test("대기 글: 댓글과 진행 칸이 같은 글 — 멈춰 둔 계획에 스위치를 찾게 하지 않음", () => {
  const board = (reason) => C.renderBoard(C.parsePlan(body()).plan, { status: "implementing", step: 1, held: { reason } });
  assert.match(board(C.HELD_WHY), /`orch:human` 라벨을 떼면 자동으로 이어감/);
  for (const [r, t] of [["Claude 사용량 한도", "한도가 풀리면"], [C.gateReason({ paused: true }), "일시정지가 풀리면"], ["Sonnet·Opus가 모두 OFF", "스위치가 켜지면"], [`${C.WEEKLY_LOCK_PREFIX}(60%)`, "잠금이 풀리면"]]) assert.ok(board(r).includes(`(${t} 자동으로 이어감)`), r);
});

test("순찰 판단: 멈춰 둔 계획은 맡기기·검수·진단·합치기·중단이 하나도 안 나오고, 사람이 합치거나 닫은 최종 PR만 적음", () => {
  const nowMs = Date.parse("2026-01-02T00:00:00Z"), at = "2026-01-01T00:00:00Z", o = { auto: true, unblockOpen: true, nowMs };
  const cases = [
    [{ status: "blocked", blockedAt: at }, {}], [{ status: "reviewing", pr: 3, updatedAt: at }, { review: null }],
    [{ status: "implementing", requestedAt: at }, { workMissing: true }], [{ status: "fixing", held: { mode: "fix" } }, {}],
    [{ status: "awaiting_merge", finalPr: 3 }, { finalPr: { open: true } }], [{ status: "finalizing", finalPr: 3 }, { finalPr: { open: true } }],
  ];
  for (const [st, facts] of cases) {
    assert.ok(R.reconcile(st, facts, o).length, `${st.status}: 멈춰 두지 않으면 할 일이 있음`);
    assert.deepEqual(R.reconcile(st, facts, { ...o, personHeld: true }), [], st.status);
  }
  const fin = { status: "finalizing", finalPr: 3 };
  assert.deepEqual(R.reconcile(fin, { finalPr: { open: false, merged: true } }, { personHeld: true }).map((a) => a.act), ["finish"]);
  assert.deepEqual(R.reconcile(fin, { finalPr: { open: false, merged: false } }, { personHeld: true }).map((a) => a.act), ["cancelFinal"]);
});

test("시작 전 계획: 감사·수정·G7·G13이 멈춰 둔 계획을 시작 쪽으로 움직이지 않음", () => {
  assert.match(decide({ issue: issue(HELD), comments: [], env: {}, hasCodexKey: true }).reason, /orch:human/);
  assert.match(decideRevise({ issue: issue(HELD), comments: [], owner: "o", auto: true }).reason, /orch:human/);
  const nowMs = Date.parse("2026-01-01T05:00:00Z"), auto = "<!-- a -->", cand = (l) => R.stalePlanCandidate({ auto: true, issue: { ...issue(l), body: body() + auto }, owner: "o", autoMark: auto, nowMs });
  assert.equal(cand([]), true); assert.equal(cand(HELD), false);
  const cut = (l) => R.cutStart({ issue: issue([{ name: "orch:starting" }, ...l]), events: [], comments: [], owner: "o", nowMs });
  assert.equal(cut([]), "again"); assert.equal(cut(HELD), "clear");
});

test("PM 진단 AI: 멈춰 둔 계획은 부르기 전에도, 결정을 올릴 때도 건너뜀(같은 판단). 엔진이 멈춘 계획은 전처럼 진단", () => {
  const st = { status: "blocked", step: 1, reason: "r", blockedAt: "2026-01-01T00:00:00Z" }, o = { comments: [], owner: "o", auto: true, codex: true };
  assert.equal(decideUnblock({ issue: issue([{ name: "orch:blocked" }], st), ...o }).skip, false);
  const d = decideUnblock({ issue: issue([{ name: "orch:blocked" }, ...HELD], st), ...o });
  assert.equal(d.skip, true); assert.equal(d.reason, C.HELD_WHY);
});

test("giveGo·startPlan: 붙이기 직전에 다시 읽어 그새 멈춰 둔 계획에는 orch:go를 붙이지 않음", async () => {
  for (const held of [false, true]) {
    const posts = [], gh = { get: async () => issue(held ? HELD : []), post: async (p, b) => { posts.push([p, b.labels]); } };
    assert.equal(await giveGo(gh, 7, ["orch:blocked"]), !held);
    assert.equal(await startPlan(gh, issue()), held ? "held" : "started");   // 부른 쪽이 읽은 때에는 표시가 없었음
    assert.deepEqual(posts, held ? [] : [["/issues/7/labels", ["orch:go", "orch:blocked"]], ["/issues/7/labels", ["orch:go"]]]);
  }
});

test("'사람 할 일' 목록 찾기: 같은 라벨이 붙은 계획·PR을 목록으로 잘못 고르지 않음", () => {
  const todo = { number: 3, title: "사람 할 일 (자동 모드)", labels: HELD };
  assert.equal(R.humanTodoIssue([issue(HELD), { ...todo, number: 9, pull_request: {} }, todo]), todo);
  assert.equal(R.humanTodoIssue([issue(HELD)]), null); assert.equal(R.humanTodoIssue(null), null);
});

test("[재발 방지] 엔진은 orch:human을 떼지 않고, 새 '사람 할 일' Issue를 만들 때 말고는 붙이지도 않음. 라벨 이름은 한 곳에만", () => {
  const dir = new URL("./", import.meta.url), wf = new URL("../../.github/workflows/", import.meta.url), bad = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs"))) {
    for (const l of fs.readFileSync(new URL(f, dir), "utf8").split("\n").map((x) => x.replace(/\/\/ .*$/, ""))) {
      if (!/HUMAN_LABEL|orch:human/.test(l) || /^\s*(\*|\/\*)/.test(l)) continue;
      if (/\.del\(|setLabels\(|\.patch\(|\.put\(|giveGo\(/.test(l) || (/\/labels`/.test(l))) bad.push(`${f}: ${l.trim().slice(0, 100)}`);
      if (f !== "reconcile.mjs" && /["']orch:human["']/.test(l)) bad.push(`${f}: 이름 사본`);
    }
  }
  for (const f of fs.readdirSync(wf)) if (/(labels\[\]=|--(add|remove)-label[^\n]*|labels\/)orch:human/.test(fs.readFileSync(new URL(f, wf), "utf8"))) bad.push(f);
  assert.deepEqual(bad, []);
});
