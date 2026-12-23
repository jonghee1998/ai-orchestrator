import assert from "node:assert/strict";
import test from "node:test";
import { heldLaneText, parseRun } from "./model";

const planBlock = (steps = 2) => "```json\n" + JSON.stringify({
  goal: "레인 시험",
  steps: Array.from({ length: steps }, (_, i) => ({ id: i + 1, title: `s${i + 1}`, task: "t", done_when: ["x"] })),
}) + "\n```";
const issue = (n: number, state: object | null, steps = 2) => ({
  number: n, html_url: `https://gh/i/${n}`, title: "[plan] x",
  body: `${planBlock(steps)}${state ? `\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, ...state })} -->` : ""}`,
});
const LANES_ERR = "동시 진행 스텝을 읽지 못함";
const withLanes = (lanes: unknown, status = "implementing") => parseRun("o/r", issue(40, { status, step: 1, lanes }))!;

test("parseRun: 레인 1 implementing·레인 2 reviewing → lanes 목록", () => {
  const r = withLanes({ 2: { status: "reviewing", retries: 2 }, 1: { status: "implementing", retries: "x" } });
  assert.deepEqual(r.lanes, [
    { step: 1, status: "implementing", retries: 0, held: null },
    { step: 2, status: "reviewing", retries: 2, held: null },
  ]);
  assert.equal(r.lanesError, null);
});

test("parseRun: 레인 없음(키 없음·null·빈 객체)은 lanes·lanesError 모두 null", () => {
  for (const lanes of [undefined, null, {}]) {
    const r = withLanes(lanes);
    assert.equal(r.lanes, null);
    assert.equal(r.lanesError, null);
    assert.equal(r.status, "implementing");
    assert.equal(r.step, 1);
  }
});

test("parseRun: 레인을 읽지 못함은 lanes null + lanesError", () => {
  const ok = { status: "implementing" };
  const bad: unknown[] = [
    [], "x", 3, { 1: null }, { 3: ok }, { a: ok }, { 0: ok }, { "-1": ok }, { "01": ok }, { "1.5": ok },{ 1: { status: "hacked" } }, { 1: {} },
    { 1: ok, 2: { status: "bogus" } }, { 1: ok, 2: {} }, { 1: ok, 2: null }, { 1: ok, 3: ok },
  ];
  for (const lanes of bad) {
    const r = withLanes(lanes, "reviewing");
    assert.equal(r.lanes, null, JSON.stringify(lanes));
    assert.equal(r.lanesError, LANES_ERR, JSON.stringify(lanes));
    assert.equal(r.status, "reviewing");
    assert.equal(r.step, 1);
  }
});

test("parseRun: run 단위 상태에서는 레인이 남아도 lanes·lanesError null", () => {
  const good = { 1: { status: "implementing" }, 2: { status: "reviewing" } };
  for (const status of ["blocked", "cancelled", "finalizing", "rechecking", "awaiting_merge", "done"]) {
    for (const lanes of [good, { 1: null }, "x"]) {
      const r = withLanes(lanes, status);
      assert.equal(r.lanes, null, status);
      assert.equal(r.lanesError, null, status);
    }
  }
});

test("parseRun: held — 일부 레인만 held, 전부 held, 레인 없음", () => {
  const h = (reason: string) => ({ reason });
  const one = withLanes({ 1: { status: "implementing", held: h("이유") }, 2: { status: "implementing" } });
  assert.equal(one.held, null);
  assert.ok(!one.statusLabel.startsWith("대기"));
  assert.ok(!/자동으로 이어감/.test(one.next));
  assert.equal(heldLaneText(one), "Step 1 대기 · 이유");
  const two = withLanes({ 1: { status: "implementing" }, 2: { status: "reviewing", held: h("이유") } });
  assert.equal(heldLaneText(two), "Step 2 대기 · 이유");
  const all = withLanes({ 1: { status: "implementing", held: h("앞 이유") }, 2: { status: "reviewing", held: h("뒤 이유") } });
  assert.equal(all.held, "앞 이유");
  assert.equal(heldLaneText(all), null);
  assert.ok(all.statusLabel.startsWith("대기"));
  assert.match(all.next, /자동으로 이어감/);
  const none = withLanes({ 1: { status: "implementing" }, 2: { status: "reviewing" } });
  assert.equal(heldLaneText(none), null);
  assert.equal(heldLaneText({ lanes: null }), null);
  assert.equal(heldLaneText({}), null);
  const blank = withLanes({ 1: { status: "implementing", held: h("   ") }, 2: { status: "implementing" } });
  assert.equal(heldLaneText(blank), null, "공백 이유는 held 아님");
  const three = parseRun("o/r", issue(41, { status: "implementing", step: 1, lanes: { 1: { status: "implementing", held: h("a") }, 2: { status: "implementing" }, 3: { status: "fixing", held: h("c") } } }, 3))!;
  assert.equal(heldLaneText(three), "Step 1 대기 · a / Step 3 대기 · c");
  const plain = parseRun("o/r", issue(42, { status: "implementing", step: 1, held: { reason: "R" } }))!;
  assert.equal(plain.held, "R");
  assert.match(plain.statusLabel, /^대기/);
});

test("parseRun: 모든 레인이 대기면 앞 레인의 until로 안내(run 값과 섞지 않음)", () => {
  const lanes = {
    1: { status: "implementing", held: { reason: "Claude 사용량 한도", until: "2026-12-24T00:00:00Z" } },
    2: { status: "reviewing", held: { reason: "다른 이유", until: "2026-12-25T00:00:00Z" } },
  };
  const want = "Claude 한도가 풀리면(12/24(목) 09:00 KST) 자동으로 이어감";
  assert.equal(withLanes(lanes).next, want);
  const mixed = parseRun("o/r", issue(41, { status: "implementing", step: 1, lanes, held: { reason: "Claude 사용량 한도", until: "2026-12-30T00:00:00Z" } }))!;
  assert.equal(mixed.next, want);
  const noUntil = { ...lanes, 1: { status: "implementing", held: { reason: "Claude 사용량 한도" } } };
  const r = parseRun("o/r", issue(43, { status: "implementing", step: 1, lanes: noUntil, held: { reason: "x", until: "2026-12-30T00:00:00Z" } }))!;
  assert.equal(r.next, "Claude 한도가 풀리면 자동으로 이어감");
});
