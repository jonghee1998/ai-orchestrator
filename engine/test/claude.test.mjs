import test from "node:test";
import assert from "node:assert/strict";
import { MODES, args, readRun } from "../claude.mjs";
import { diffShots } from "../photos.mjs";
import { notOnlyLook } from "../look.mjs";

const NOW = 1_800_000_000_000, sec = NOW / 1000;
const limit = (status, resetsAt, unifiedWindows) => ({ type: "rate_limit_event", rate_limit_info: { status, resetsAt, unifiedWindows } });
const fail = (result) => ({ type: "result", is_error: true, result });
test("한도가 풀리는 때를 읽는다", () => {
  const u = (...e) => readRun(e, NOW).until;
  assert.equal(u(limit("rejected", sec + 60), fail("limit")), NOW + 60_000);
  assert.equal(u(limit("rejected", sec + 60, { five: { status: "rejected", resetsAt: sec + 300 }, week: { status: "allowed", resetsAt: sec + 9e5 } }), fail("x")), NOW + 300_000);
  assert.equal(u(limit("rejected", sec + 60), limit("allowed", sec + 60)), null);
  assert.equal(u(limit("rejected", sec + 60), { type: "result", is_error: false }), null);
  assert.equal(u(fail(`Claude AI usage limit reached|${sec + 120}`)), NOW + 120_000);
  assert.equal(u(limit("rejected", sec + 30 * 86400), fail("x")), null);
});
test("비용과 로그인 거절", () => {
  const r = readRun([{ type: "system", session_id: "s1" }, { type: "result", is_error: false, total_cost_usd: 1.5, num_turns: 3, usage: { input_tokens: 1, output_tokens: 2 } }]);
  assert.deepEqual([r.ok, r.session, r.cost, r.tokens], [true, "s1", 1.5, 3]);
  assert.equal(readRun([fail("OAuth token has expired")]).auth, true);
});
test("명령 막기: 지우기·옮기기·올리기는 어디에도 없고, 검수는 목록 밖을 모두 거절한다", () => {
  for (const m of Object.values(MODES)) {
    for (const c of ["rm", "mv", "cp"]) assert.ok(m.deny.includes(`Bash(${c}:*)`));
    assert.ok(!m.allow.some((a) => /Bash\((git push|gh|curl|wget|sudo|bash|sh)\b/.test(a) || a === "Bash"));
  }
  const a = args("review"); assert.equal(a[a.indexOf("--permission-mode") + 1], "dontAsk"); assert.ok(MODES.review.deny.includes("Edit"));
});
test("달라진 사진만, 폰 사파리부터", () => {
  const m = (o) => new Map(Object.entries(o).map(([k, v]) => [k, Buffer.from(v)]));
  assert.deepEqual(diffShots(m({ "a-390.png": "1", "a-webkit-390.png": "1", "b-1280.png": "1" }), m({ "a-390.png": "2", "a-webkit-390.png": "2", "b-1280.png": "1" })), ["a-webkit-390.png", "a-390.png"]);
  assert.deepEqual(diffShots(null, m({ "a-390.png": "2" })), ["a-390.png"]);
});
test("겉만: 스타일 파일만이면 예, 가릴 수 없으면 아니오", () => {
  assert.equal(notOnlyLook([{ file: "a.css", before: "a", after: "b" }]), null);
  assert.match(notOnlyLook([{ file: "a.mjs", before: "a", after: "b" }]), /가릴 수 없음/);
});
