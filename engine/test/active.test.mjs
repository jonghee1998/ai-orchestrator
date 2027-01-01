import test from "node:test";
import assert from "node:assert/strict";
import { active } from "../active.mjs";
import { LABEL, newState, render } from "../state.mjs";

test("내보내기 전에: 도는 작업과 기다리는 작업을 가르고, 끝난 것과 남이 쓴 것은 안 센다", () => {
  const card = (phase, login = "o") => [{ user: { login }, body: render({ ...newState(0), phase }) }], issue = (number, label) => ({ number, labels: [{ name: label }] });
  const comments = { 1: card("make"), 2: card("ask"), 3: card("done"), 4: card("ask", "남"), 5: [] };
  const get = (p) => (/runs\?status=in_progress/.test(p) ? { workflow_runs: [{ display_title: "card #1 make" }, { display_title: "desk" }] } : /runs\?/.test(p) ? { workflow_runs: [] }
    : /comments/.test(p) ? comments[/issues\/(\d+)/.exec(p)[1]] : [issue(1, LABEL.run), issue(2, LABEL.photo), issue(3, LABEL.done), issue(4, LABEL.human), issue(5, LABEL.human), issue(6, "bug"), { ...issue(7, LABEL.run), pull_request: {} }]);
  assert.deepEqual(active(["o/r"], get), { run: ["o/r #1"], wait: ["o/r #2"] });
});
