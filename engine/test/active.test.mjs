import test from "node:test";
import assert from "node:assert/strict";
import { active } from "../active.mjs";
import { LABEL, newState, render } from "../state.mjs";

test("내보내기 전에: 도는 작업과 쉬는 작업을 카드 상태로 가르고, 끝난 것과 남이 쓴 것은 안 센다", () => {
  const card = (label, x, login = "o") => ({ label, comments: x && [{ user: { login }, body: render({ ...newState(0), ...x }) }] });
  const cards = {
    1: card(LABEL.run, { phase: "check", sent: 0 }),   // 실행이 목록에 아직 안 보여도 도는 것
    2: card(LABEL.photo, { phase: "ask", ask: { at: 1 } }), 3: card(LABEL.run, { phase: "make", held: 1 }),   // 물음, 한도나 멈춤
    4: card(LABEL.done, { phase: "done" }), 5: card(LABEL.human, { phase: "make" }, "남"), 6: card(LABEL.go), 7: { ...card(LABEL.run, { phase: "make" }), pull_request: {} },
  };
  const all = (p) => (/comments/.test(p) ? cards[/issues\/(\d+)/.exec(p)[1]].comments ?? [] : Object.entries(cards).filter(([, c]) => p.endsWith(`labels=${encodeURIComponent(c.label)}`)).map(([n, c]) => ({ number: Number(n), labels: [{ name: c.label }], pull_request: c.pull_request })));
  assert.deepEqual(active(["o/r"], all), { run: ["o/r #1"], wait: ["o/r #3", "o/r #2"] });
});
