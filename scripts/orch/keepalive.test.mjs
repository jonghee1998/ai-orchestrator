import { test } from "node:test";
import assert from "node:assert/strict";
import { keepaliveBody, TODO_KEY } from "./keepalive.mjs";
import { readNextState, humanBody } from "./plan-next.mjs";

test("keepalive: 로그인이 없으면 사람 할 일에 한 번만 넣고 자동 모드 상태는 그대로, 살아나면 지움", () => {
  const st = { none: true, at: "2026-12-11T00:00:00.000Z", mainSha: "a" };
  const base = humanBody("", { todos: ["다른 할 일"], state: st });
  const added = keepaliveBody(base, { need: true, repo: "o/r" });
  assert.match(added, new RegExp(`- \\[ \\] ${TODO_KEY}: .*https://github\\.com/o/r/actions/workflows/codex-login\\.yml`));
  assert.match(added, /- \[ \] 다른 할 일/);
  assert.deepEqual(readNextState(added), st);
  assert.equal(keepaliveBody(added, { need: true, repo: "o/r" }), null, "이미 있으면 그대로");
  const removed = keepaliveBody(added, { need: false, repo: "o/r" });
  assert.doesNotMatch(removed, new RegExp(TODO_KEY));
  assert.match(removed, /- \[ \] 다른 할 일/);
  assert.deepEqual(readNextState(removed), st);
  assert.equal(keepaliveBody(removed, { need: false, repo: "o/r" }), null);
});

test("keepalive: 사람 할 일 Issue가 없을 때 만들 본문", () => {
  const b = keepaliveBody("", { need: true, repo: "o/r" });
  assert.match(b, /## 사람 할 일/);
  assert.match(b, new RegExp(TODO_KEY));
  assert.deepEqual(readNextState(b), {});
});

test("keepalive (2.92.2): 체크된 로그인 줄 + 다시 로그인 필요 → 체크 안 된 줄로 돌아옴", () => {
  const st = { none: true };
  const added = keepaliveBody(humanBody("", { todos: ["다른 할 일"], state: st }), { need: true, repo: "o/r" });
  const ticked = added.replace(`- [ ] ${TODO_KEY}`, `- [x] ${TODO_KEY}`);
  const again = keepaliveBody(ticked, { need: true, repo: "o/r" });
  assert.notEqual(again, null);
  assert.match(again, new RegExp(`- \\[ \\] ${TODO_KEY}`));
  assert.doesNotMatch(again, new RegExp(`- \\[[xX]\\] ${TODO_KEY}`));
  assert.equal(again.split(TODO_KEY).length - 1, 1);
  assert.deepEqual(readNextState(again), st);
  assert.equal(keepaliveBody(ticked, { need: false, repo: "o/r" }), null);
});
