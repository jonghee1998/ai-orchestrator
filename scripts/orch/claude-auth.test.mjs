import test from "node:test";
import assert from "node:assert/strict";
import { claudeAuthBody, claudeAuthLine, noteClaudeAuth, CLAUDE_AUTH_KEY } from "./claude-auth.mjs";

const repo = "o/r";

test("claudeAuthBody (2.89.0): adds the new-key line once, removes it once Claude works again", () => {
  const added = claudeAuthBody("## 사람 할 일\n\n- [ ] 다른 일\n\n<!-- orch-next:v1 {\"x\":1} -->", { need: true, repo });
  assert.match(added, new RegExp(`- \\[ \\] ${CLAUDE_AUTH_KEY}`));
  assert.match(added, /settings\/secrets\/actions/);
  assert.match(added, /- \[ \] 다른 일/);
  assert.match(added, /orch-next:v1 \{"x":1\}/, "자동 모드 상태 표식은 그대로");
  assert.equal(claudeAuthBody(added, { need: true, repo }), null, "두 번 넣지 않음");
  const cleared = claudeAuthBody(added, { need: false, repo });
  assert.doesNotMatch(cleared, new RegExp(CLAUDE_AUTH_KEY));
  assert.match(cleared, /- \[ \] 다른 일/);
  assert.equal(claudeAuthBody(cleared, { need: false, repo }), null);
  assert.doesNotMatch(claudeAuthLine(repo), /[A-Za-z0-9_-]{30,}/, "값은 적지 않음");
});

test("noteClaudeAuth: creates the human Issue when missing, never throws", async () => {
  const calls = [];
  const gh = { all: async () => [], post: async (p, b) => { calls.push([p, b]); return {}; }, patch: async () => { throw new Error("x"); } };
  await noteClaudeAuth(gh, repo, true, () => {});
  assert.equal(calls.at(-1)[0], "/issues");
  assert.match(calls.at(-1)[1].body, new RegExp(CLAUDE_AUTH_KEY));
  const quiet = { all: async () => { throw new Error("down"); } };
  await noteClaudeAuth(quiet, repo, true, () => {});   // 던지지 않음
  const none = []; await noteClaudeAuth({ all: async () => [], post: async (p) => none.push(p) }, repo, false, () => {});
  assert.equal(none.length, 0, "할 일 Issue가 없고 필요도 없으면 아무것도 안 만듦");
});

test("claudeAuthBody (2.92.2): a ticked key line comes back unchecked when the key is rejected again", () => {
  const added = claudeAuthBody("## 사람 할 일\n\n- [ ] 다른 일\n\n<!-- orch-next:v1 {\"x\":1} -->", { need: true, repo });
  const ticked = added.replace(`- [ ] ${CLAUDE_AUTH_KEY}`, `- [x] ${CLAUDE_AUTH_KEY}`);
  const again = claudeAuthBody(ticked, { need: true, repo });
  assert.notEqual(again, null, "체크된 줄이 있어도 다시 거절되면 바뀌어야 함");
  assert.match(again, new RegExp(`- \\[ \\] ${CLAUDE_AUTH_KEY}`));
  assert.doesNotMatch(again, new RegExp(`- \\[[xX]\\] ${CLAUDE_AUTH_KEY}`), "체크된 줄이 두 번 남지 않음");
  assert.equal(again.split(CLAUDE_AUTH_KEY).length - 1, 1, "줄은 하나");
  assert.match(again, /- \[ \] 다른 일/);
  assert.match(again, /orch-next:v1 \{"x":1\}/);
  assert.equal(claudeAuthBody(ticked, { need: false, repo }), null, "필요 없으면 체크된 줄은 그대로");
});
