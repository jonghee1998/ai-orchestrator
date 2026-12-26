import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { newState } from "../state.mjs";
import { CARD } from "./fixture.mjs";
import { world } from "./hub.mjs";

const WORK = CARD.replace("- 보이는 것: 예, 테두리 색\n- 하는 일: 아니오", "- 보이는 것: 아니오\n- 하는 일: 예, 더하기").replace("`app/globals.css`", "`src/add.mjs`");
const ADD = "// 1\n// 2\n// 3\nexport const add = (a, b) => a - b;\n", GOOD = ADD.replace("a - b", "a + b");
const TESTS = 'import test from "node:test"; import assert from "node:assert"; import { add } from "../src/add.mjs";\nfor (const n of [1, 2, 3, 4]) test(`더하기 ${n}`, () => assert.equal(add(n, 1), n + 1));\n';
const files = { "package.json": '{"type":"module","scripts":{"test":"node --test \\"test/*.test.mjs\\""}}', "src/add.mjs": ADD, "test/add.test.mjs": TESTS, "app/globals.css": "a { color: red }\n", ".github/workflows/ci.yml": "a\n" };
const DONE = { stop: null, answers: {}, examples: ["바뀜", "없을 때", "그대로"].map((kind) => ({ kind, example: "e", input: "1", result: "2" })), extra: [], summary: "고침" };
const write = (f, t) => `fs.writeFileSync(${JSON.stringify(f)}, ${JSON.stringify(t)});`, done = write(".orch/done.json", JSON.stringify(DONE));
const at = (o) => ({ ...newState(Date.now()), ...o }), START = { body: WORK, files, state: at() };
const FOUND = { findings: [{ reason: 1, where: "a:1", what: "안 됨" }], notes: [], unseen: [] };

test("화면 일인데 사진에 달라진 것이 안 찍히면 검수 둘이 보고, 그 결과 없이는 합치지 않는다", () => {
  const w = world({ body: CARD, files, state: at({ phase: "settle", pr: 5, done: DONE, lines: {}, who: [] }) });
  w.set({ comments: w.hub.comments.map((c) => ({ ...c, body: c.body.replace('"v":1', `"v":1,"sha":"${w.git("origin", "rev-parse", "main")}"`) })) });
  assert.ok(w.step("settle", { env: { PHASE: "settle" } }).ok);
  assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches check");
  assert.deepEqual(w.step("publish", { env: { PHASE: "check" } }).out, { go: "true", who: "[1,2]" });
  w.leave("verdict-1.json", FOUND); w.leave("verdict-2.json", { ...FOUND, findings: [] });
  w.step("settle", { env: { PHASE: "check" } });
  assert.ok(!w.hub.log.some((l) => l.includes("/merge")), "검수 결과를 안 읽고 합침");
  assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make");
});
test("검수 둘은 같은 글을 한 번만 읽고 갈라져, 서로의 판정을 모른 채 저마다 낸다", () => {
  const w = world({ ...START, files: { ...files, "src/use.mjs": 'import { add } from "./add.mjs";\nexport const two = add(1, 1);\n' }, state: at({ phase: "check", sha: "x", done: DONE }) });
  w.git("seed", "checkout", "-q", "-b", "card"); w.commit({ "src/add.mjs": GOOD }, "orch/card-1");
  const ai = `fs.appendFileSync(process.env.HOME + "/asked", JSON.stringify([argv.includes("--fork-session"), argv.includes("--resume"), asked]) + "\\n");
    if (asked.includes("맡은 것")) { const w = asked.includes("되던 것이") ? 2 : 1, other = ".orch/check" + (3 - w); fs.writeFileSync(".orch/check" + w, "내 판단"); for (const t = Date.now(); Date.now() - t < 700;); if (fs.existsSync(other)) throw new Error("남의 것이 보임");
      said = "식 { a } 를 봤다. " + JSON.stringify({ findings: asked.includes("되던 것이") ? [{ reason: 2, where: "src/use.mjs:2", what: "둘째" }] : [], notes: [] }) + " 끝 }"; }`;
  assert.ok(w.step("review", { env: { WHO: "[1,2]" }, ai: [ai, ai, ai], ref: "orch/card-1" }).ok);
  const said = fs.readFileSync(path.join(w.dir, "asked"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(said.map(([fork, resume]) => [fork, resume]), [[false, false], [true, true], [true, true]]);
  assert.match(said[0][2], /-export const add = \(a, b\) => a - b;\n\+export const add = \(a, b\) => a \+ b;/); assert.match(said[0][2], /add \(\d+곳\)[^]*src\/use\.mjs:2:export const two/);
  assert.ok(said.slice(1).every(([, , t]) => !t.includes("a - b")), "맡은 일에 같은 글을 또 줌");
  assert.deepEqual([w.out("verdict-1.json").findings.length, w.out("verdict-2.json").findings[0].what], [0, "둘째"]);
  w.clear();   // 코드를 바꾸고 낸 판정은 쓰지 않는다
  assert.ok(w.step("review", { env: { WHO: "[1]" }, ai: [ai + 'fs.writeFileSync("src/add.mjs", "x");'], ref: "orch/card-1" }).ok); assert.equal(w.out("verdict-1.json").findings, undefined);
  w.clear(); fs.writeFileSync(path.join(w.dir, "asked"), "");
  assert.ok(w.step("review", { env: { WHO: "[1]" }, ai: [ai], ref: "orch/card-1" }).ok);   // 하나면 갈라질 것이 없다
  assert.equal(fs.readFileSync(path.join(w.dir, "asked"), "utf8").trim().split("\n").length, 1);
});
test("검수 중에 로그인 열쇠가 거절되면 만들 때와 같은 글로 여쭙고, 답을 받으면 검수부터 잇는다", () => {
  const w = world({ ...START, state: at({ phase: "check", sha: "x", pr: 5, done: DONE, lines: {} }) });
  w.leave("verdict-1.json", { auth: true }); w.leave("verdict-2.json", { auth: true });
  assert.ok(w.step("settle", { env: { PHASE: "check" } }).ok);
  assert.deepEqual([w.state.ask.kind, w.state.back], ["stop", "check"]); assert.ok(w.hub.comments.some((c) => c.body.includes("claude setup-token")));
});
test("다시 고친 뒤에는 검수 하나만 부르고, 이미 끝난 검수는 다시 부르지 않는다", () => {
  const w = world({ ...START, state: at({ phase: "check", round: 2, checked: true, sha: "x" }) });
  assert.equal(w.step("publish", { env: { PHASE: "check" } }).out.who, "[1]");
  const half = world({ ...START, state: at({ phase: "check", sha: "x", verdicts: { 1: { ...FOUND, unseen: [] }, 2: { ...FOUND, unseen: ["b"] } } }) });
  assert.equal(half.step("publish", { env: { PHASE: "check" } }).out.who, "[2]");
});
test("자동 검사를 다시 기다리는 동안에도 검수가 찾은 것은 남는다", () => {
  const w = world({ ...START, state: at({ phase: "settle", sha: "x", pr: 5, done: DONE, lines: {} }) });
  w.leave("verdict-1.json", { ...FOUND, findings: [] }); w.leave("verdict-2.json", FOUND);
  w.set({ cut: true }); w.step("settle", { env: { PHASE: "make" } }); assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches settle");
  w.clear(); w.set({ cut: false }); w.step("settle", { env: { PHASE: "settle" } });
  assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make"); assert.equal(w.state.findings.length, 1); assert.equal(w.state.checked, true);
});
test("실패한 시험이 줄어드는 동안은 같은 자리에서 끝까지 고친다", () => {
  const w = world(START), upTo = (n) => write("src/add.mjs", ADD.replace("a - b", `(a <= ${n} ? a + b : a - b)`));
  const r = w.step("make", { ai: [upTo(0) + done, upTo(1) + done, upTo(3) + done, upTo(9) + done] });
  assert.equal(r.calls, 4, r.text); assert.deepEqual([w.out("result.json").left, w.out("result.json").returns], [[], 3]);
});
test("자동 검사도 실패한 시험의 수로 센다", () => {
  const ci = (n) => ({ test: Array.from({ length: n }, (_, i) => `2026-01-01T00:00:00Z FAILED tests/test_a.py::t${i} - assert`).join("\n") });
  const w = world({ ...START, state: at({ phase: "settle", sha: "x", pr: 5, checked: true, untouched: true }) });
  for (const n of [10, 6, 2]) { w.set({ ci: ci(n) }); assert.ok(w.step("settle", { env: { PHASE: "settle" } }).ok); assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make", `${n}개`); }
});
test("시계는 하나: 앞에서 시간을 다 써도 만든 것을 남기고, 만드는 도중 끊겨도 남는다", () => {
  const w = world(START); fs.writeFileSync(path.join(w.dir, "tmp", "started"), String(Date.now() - 141 * 60_000));
  assert.ok(w.step("make", { ai: [write("src/add.mjs", GOOD)] }).ok); assert.equal(w.out("result.json").left, null);
  const x = world(START);   // 손을 뗀 뒤 프로그램 확인이 죽는 경우
  x.step("make", { ai: [write("src/add.mjs", GOOD) + write("package.json", "{") + done] });
  assert.ok(fs.readFileSync(path.join(x.dir, "tmp/out/work.patch"), "utf8").includes("a + b"));
});
test("만드는 동안 main의 워크플로 파일이 바뀌어도 지금 main 위에 올린다", () => {
  const w = world(START); w.strict();
  assert.ok(w.step("make", { ai: [write("src/add.mjs", GOOD) + done] }).ok);
  const main = w.commit({ ".github/workflows/ci.yml": "b\n" });
  const r = w.step("publish", { env: { PHASE: "make" } });
  assert.ok(r.ok, r.text); assert.equal(r.out.who, "[1,2]"); assert.equal(w.file("orch/card-1", "src/add.mjs"), GOOD.trim()); assert.equal(w.state.base, main);
});
test("그사이 main과 겹치면 겹친 채로 남기고, 이어서 풀게 한다", () => {
  const w = world(START); w.strict();
  w.step("make", { ai: [write("src/add.mjs", GOOD) + done] });
  w.commit({ "src/add.mjs": ADD.replace("a - b", "a * b"), ".github/workflows/ci.yml": "b\n" });
  const r = w.step("publish", { env: { PHASE: "make" } });
  assert.ok(r.ok, r.text); assert.equal(r.out.go, "false"); assert.match(w.file("orch/card-1", "src/add.mjs"), /<{7}[^]*a \* b[^]*a \+ b/);
  assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make"); assert.match(w.state.findings[0], /src\/add\.mjs/);
  w.clear();
  const next = w.step("make", { ai: [`if (!fs.readFileSync("src/add.mjs", "utf8").includes("<<<<<<<")) throw 1;` + write("src/add.mjs", GOOD) + done] });
  assert.ok(next.ok, next.text); assert.equal(w.step("publish", { env: { PHASE: "make" } }).out.who, "[1,2]");
});
test("AI가 돈 뒤에는 그때 본 이번 주 사용량을 적는다", () => {
  const w = world({ ...START, state: at({ phase: "settle", sha: "x", pr: 5, done: DONE, lines: {} }) }), out = path.join(w.dir, "tmp", "out");
  fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, "spent.json"), JSON.stringify({ cost: 1.5, used: { review: [1, 2, 3, 4] }, week: { pct: 54, resetsAt: Date.now() + 9e7 } }));
  assert.ok(w.step("settle", { env: { PHASE: "check" } }).ok);
  assert.ok(w.hub.log.includes("PATCH /labels/orch%3Aclaude-week")); assert.equal(w.state.cost, 1.5); assert.equal(w.state.week, undefined);
});
