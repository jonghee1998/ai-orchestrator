import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { start } from "../ai.mjs";
import { github } from "../gh.mjs";
import { goOn, track } from "../next.mjs";
import { cutFirst } from "../runs.mjs";
import { talk } from "../claude.mjs";
import { newState, readState } from "../state.mjs";
import { MODELS, allow, closed, models, nameOf, remember } from "../switches.mjs";
import { read, weekly } from "../week.mjs";
import { decideGate } from "../../scripts/orch/gate.mjs";
import { failures, runners } from "../tests.mjs";
import { CARD } from "./fixture.mjs";

const ISSUE = { title: "카드", body: CARD };
const NOW = Date.parse("2026-12-26T07:00:00Z"), WEEK = "초기화 2026-12-31T15:00:00.000Z";
function fake() {
  const gh = { log: [], comments: [], async get() { return ISSUE; }, async patch() {}, async label(_, add) { gh.log.push(...add); }, async dispatch(i) { gh.log.push(`run ${i.phase}`); },
    async post(_, b) { gh.comments.push({ id: gh.comments.length + 1, user: { login: "me" }, body: b.body }); return { id: gh.comments.length }; }, say: (n, b) => gh.post("", { body: `🤖 ${b}` }) };
  return gh;
}
const run = async (steps, s = newState(NOW)) => { const gh = fake(); for (const x of steps) await goOn(gh, 1, s, { phase: "make", why: "까닭", ...x }, NOW); return { gh, s }; };

test("안 된 것이 줄어드는 동안은 이어 가고, 두 번 연달아 안 줄면 남은 것을 알리고 멈춘다", async () => {
  const ok = await run([{ left: ["a", "b", "c"] }, { left: ["a", "b"] }, { left: ["c", "d"] }, { left: ["c"] }]);
  assert.deepEqual(ok.gh.log, ["run make", "run make", "run make", "run make"]);
  const no = await run([{ left: ["a", "b"] }, { left: ["c", "d"] }, { left: ["e", "f"] }]);   // 매번 다른 지적이어도 수가 안 줄면 나아진 것이 아니다
  assert.deepEqual(no.gh.log, ["run make", "run make", "orch:human"]);
  assert.ok(no.gh.comments.some((c) => c.body.includes("까닭") && c.body.includes("- e") && c.body.includes("- f")));
});
test("지난 작업의 되돌아온 수에 대 보기: 줄어드는 큰 일은 안 멈추고, 같은 수로 이어지면 멈춰서 돌아온 것을 모두 보여 준다", async () => {
  const go = async (...counts) => (await run(counts.map((c) => ({ where: "fix", left: Array(c).fill("x") })))).gh.log.filter((l) => l === "run make").length;
  for (const [what, counts, rounds] of [["#818을 새 엔진으로", [16, 13, 8], 3], ["퀀트 857", [6, 3, 4], 3], ["퀀트 867", [2, 2, 1, 1], 4], ["퀀트 845: 방법이 틀림", [1, 1, 1], 2], ["퀀트 888: 방법이 틀림", [2, 2, 1, 1, 1], 4]]) assert.equal(await go(...counts), rounds, what);
  const s = { ...newState(NOW), fails: ["store.py:124 25일 계수가 바뀜", "store.py:118 24·25일 계수가 바뀜"].map((text) => ({ review: [{ kind: "망가짐", text }] })), findings: [{ kind: "망가짐", text: "store.py:118 24·25일 계수가 바뀜" }] }, { gh } = await run(Array(3).fill({ where: "fix", left: ["store.py:118 24·25일 계수가 바뀜"] }), s);
  assert.match(gh.comments.find((c) => c.body.includes("멈췄어요")).body, /남은 것:\n- store\.py:118[^]*앞서 돌아왔던 것[^\n]*\n- \[망가짐\] store\.py:124 25일 계수가 바뀜\n\n이어서/);
});
test("끊겨서 못 셀 때는 남긴 것이 늘었는지로 보고, 무엇을 세는지끼리만 견준다", async () => {
  assert.deepEqual((await run([{ size: 100 }, { size: 900 }, { size: 900 }, { left: ["a"], where: "gate" }])).gh.log, Array(4).fill("run make"));
  assert.equal((await run([{ size: 0 }, { size: 0 }])).gh.log.at(-1), "orch:human");
  assert.equal(track({ least: 1 }, { left: [] }).stuck, 0);
});
test("가장 컸던 일만큼 쓰면 나아지고 있어도 한 번 여쭙는다", async () => {
  const { gh, s } = await run([{ left: ["a"] }], { ...newState(NOW), cost: 81 });
  assert.equal(gh.log.at(-1), "orch:human"); assert.equal(s.ask.then, "make");
  delete s.ask; await goOn(gh, 1, s, { phase: "make", why: "까닭", left: [] }, NOW);
  assert.equal(gh.log.at(-1), "run make");
});
test("턴이 다 되면 같은 대화를 잇고, 시간이 다 되면 본 데까지 적게 한다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "talk-")), file = path.join(dir, "v.json"), said = [];
  const fakeRun = (writeAt) => async (_, say, { resume, minutes }) => { said.push([say, resume, minutes > 0]); if (said.length === writeAt) fs.writeFileSync(file, "{}"); return { session: "s" }; };
  const r = await talk("review", "시작", file, { minutes: 40, run: fakeRun(2) });
  assert.deepEqual([r.end, said.length, said[1][1]], ["done", 2, "s"]); assert.ok(said[1][0].includes(file));
  said.length = 0; await talk("review", "시작", path.join(dir, "more.json"), { minutes: 40, run: async (...a) => ({ ...await fakeRun(9)(...a), more: said.length < 5 }) }); assert.equal(said.length, 6);   // 턴이 모자란 것은 세지 않는다
  said.length = 0;
  const w = await talk("review", "시작", path.join(dir, "none.json"), { minutes: 0.001, wrap: "마무리", run: fakeRun(9) });
  assert.deepEqual([said.map((x) => x[0]), w.end], [["시작", "마무리"], "more"]);
});
test("자동 검사: 끊긴 것과 틀린 것을 맨 먼저 멈춘 것으로 가른다", () => {
  const job = (conclusion, s) => ({ conclusion, completed_at: `2026-12-26T08:03:${s}Z` });
  assert.equal(cutFirst([job("success", 32), job("cancelled", 37), job("failure", 53)]), true);    // 끊겨서, 모으는 검사가 실패로 적힘
  assert.equal(cutFirst([job("cancelled", 41), job("failure", 37), job("failure", 53)]), false);   // 하나가 틀려서 나머지를 멈춤
});
test("실패한 시험을 이름으로 하나씩 센다", () => {
  const py = "=== short test summary info ===\nFAILED tests/test_a.py::test_x[1-2] - assert 1 == 2\nFAILED tests/test_a.py::test_y\nERROR tests/test_b.py - ImportError: no\n2 failed, 1 error in 0.1s";
  assert.deepEqual(failures(py), ["tests/test_a.py::test_x[1-2]", "tests/test_a.py::test_y", "tests/test_b.py"]);
  const node = "✖ 더하기 (1.2ms)\nℹ fail 2\n✖ failing tests:\n\n✖ 더하기 (1.2ms)\n✖ 빼기 (3ms)\n";
  assert.deepEqual(failures(node), ["더하기", "빼기"]);
  assert.deepEqual(failures("Error: Cannot find module"), []);
});
test("상황판 스위치와 주간 잠금", async () => {
  const cap = "60@2026-12-31T15:00:00.000Z", memo = (p, at) => `7일 ${p}% · ${WEEK} · 확인 ${at}`;
  const week = (c, ...memos) => weekly(c, memos.map(read), NOW);
  assert.deepEqual(week(cap, memo(61, "2026-12-26T06:44:18.634Z"), memo(28, "2026-12-25T06:00:00.000Z"), null), { limit: 60, until: "2026-12-31T15:00:00.000Z", used: 61, resetsAt: "2026-12-31T15:00:00.000Z", shut: true });
  assert.equal(week("75@2026-12-31T15:00:00.000Z").limit, 75);
  assert.equal(week(cap, memo(51, "2026-12-26T06:44:18.634Z")).shut, false);
  assert.equal(week("60@2026-12-24T15:00:00.000Z", memo(51, "2026-12-26T06:44:18.634Z")).shut, true);   // 지난 주 잠금은 50%로
  const off = { ORCH_OPUS: "off", ORCH_SONNET: "false" };
  const seat = (k, e) => models(k, e).map((id) => Object.keys(MODELS).find((m) => MODELS[m] === id)).join(" ");
  assert.deepEqual([{}, { ORCH_SONNET: "off" }, { ORCH_OPUS: "off" }, off].map((e) => seat("make", e)), ["sonnet opus", "opus", "sonnet", "sonnet"]);
  // 누가 검수하나: 기본은 Codex, 껐으면 Claude. 도는 동안 모두 껐으면 바라던 것으로 끝낸다
  assert.deepEqual([{}, { ORCH_CODEX: "off" }, { ORCH_OPUS: "off" }, off, { ...off, ORCH_CODEX: "off" }].map((e) => seat("review", e)), ["astra opus sonnet", "opus sonnet", "astra sonnet", "astra", "astra"]);
  assert.deepEqual([MODELS.opus, MODELS.astra].map(nameOf), ["Opus 5.6", "GPT-6.3 Astra"]);
  const gh = { async get(p) { if (p.includes("claude-cap")) return { description: cap }; if (p.includes("claude-week")) return { description: memo(60, "2026-12-26T06:44:18.634Z") }; throw new Error("없음"); } };
  assert.match(await closed(gh, {}, NOW), /60%가 잠금 60%/);
  assert.match(await closed(gh, off, NOW), /모두 껐어요/);
  assert.equal(await closed({ get: async () => { throw new Error("못 읽음"); } }, {}, NOW), null);
});
test("AI가 띄워 둔 것이 남아 있거나 끄라는 말을 안 들어도, 자리는 끝나고 그때까지의 기록은 남는다", async () => {
  const run = (sh, minutes) => start("bash", ["-c", `echo '{"a":1}'; ${sh}`], "", { minutes, each: () => true }), t0 = Date.now();
  const [left, deaf] = await Promise.all([run("sleep 60 & exit 0", 1), run("trap '' TERM; for i in $(seq 60); do sleep 1; done", 0.01)]);
  assert.deepEqual([left.code, left.events, deaf.code, deaf.events], [0, [{ a: 1 }], null, [{ a: 1 }]]); assert.ok(Date.now() - t0 < 20_000);
});
test("GitHub가 잠깐 안 될 때: 라벨은 붙을 때까지 다시 해 보고 붙은 다음에 뗀다. 댓글과 깨우기는 두 번 하지 않는다", async () => {
  const said = [], fetchFn = async (url, { method }) => { said.push(`${method} ${url.split("/").at(-1)}`); return new Response("{}", { status: said.length < 3 ? 502 : 200 }); };
  const gh = github({ repo: "me/r", read: "x", write: "x", fetchFn, waits: [1, 1] });
  await gh.label(1, ["orch:human"], ["orch:run"]); assert.deepEqual(said, ["POST labels", "POST labels", "POST labels", "DELETE orch%3Arun"]);
  said.length = 0; await assert.rejects(gh.say(1, "a"), /502/); assert.equal(said.length, 1);
});
test("시험을 어떻게 돌리는지는 그 저장소의 npm test에서 읽는다", () => {
  assert.deepEqual(runners({ scripts: { test: "npm run test:node && python3 -m pytest -q -n auto tests", "test:node": "node --experimental-strip-types --test tests/*.test.mjs", "test:db": "node --test tests/db/*.mjs" } }),
    [{ tool: "node", flags: ["--experimental-strip-types"], globs: ["tests/*.test.mjs"] }, { tool: "pytest", flags: ["-n", "auto"], dirs: ["tests"] }]);
  assert.deepEqual(runners({ scripts: { test: "tsc && node --test $(find . -name '*.test.js')" } }), []);
  assert.equal(readState([], "me"), null);
});
test("카드 밖에서 AI를 불러도 되나: 스위치 48가지에서 옛 관문과 답이 같다", async () => {
  const gh = { get: async () => { throw new Error("못 읽음"); } }, both = ["on", "off"];
  for (const want of ["fable", "opus", "sonnet"]) for (const ORCH_FABLE of both) for (const ORCH_OPUS of both) for (const ORCH_SONNET of both) for (const ORCH_PAUSED of both) {
    const env = { ORCH_FABLE, ORCH_OPUS, ORCH_SONNET, ORCH_PAUSED }, a = await allow(gh, want, env, NOW), b = decideGate(want, env, NOW), key = JSON.stringify({ want, ...env });
    assert.equal(a.run, b.run, key);
    // 다른 것 하나: 옛 관문은 Fable이 붐빌 때 꺼 둔 모델로도 넘겼다
    if (!(want === "fable" && ORCH_FABLE === "on" && ORCH_OPUS === "off" && ORCH_SONNET === "off")) assert.equal(a.args, b.args.replace(/\bsonnet\b/, MODELS.sonnet), key);   // 새 엔진은 별명 대신 판을 적는다
  }
  await assert.rejects(allow(gh, "gpt", {}), /모르는 모델/);
});
test("주간 잠금에 닿으면 카드 밖에서도 안 부르고, 적은 메모는 읽는 쪽이 그대로 읽는다", async () => {
  const labels = { "orch:claude-cap": { description: `60@${new Date(NOW + 5 * 864e5).toISOString()}` } };
  const gh = {
    get: async (p) => labels[decodeURIComponent(p.split("/").at(-1))] ?? Promise.reject(new Error("없음")),
    patch: async (p, b) => { const n = decodeURIComponent(p.split("/").at(-1)); if (!labels[n]) throw Object.assign(new Error("없음"), { status: 404 }); Object.assign(labels[n], b); },
    post: async (_, b) => { labels[b.name] = b; },
  };
  await remember(gh, { pct: 59.9, resetsAt: NOW + 5 * 864e5 }, NOW); assert.equal((await allow(gh, "fable", {}, NOW)).run, true);
  await remember(gh, { pct: 60, resetsAt: NOW + 5 * 864e5 }, NOW + 1); assert.match((await allow(gh, "fable", {}, NOW)).reason, /60%가 잠금 60%/);
  await remember(gh, null); await remember({ patch: async () => { throw new Error("거절"); } }, { pct: 1, resetsAt: NOW });   // 못 적어도 멈추지 않는다
});
