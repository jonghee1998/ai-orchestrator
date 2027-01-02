import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { newState, render } from "../state.mjs";
import { CARD } from "./fixture.mjs";
import { world } from "./hub.mjs";
import { cardCheckPrompt, makePrompt, reviewPrompt } from "../prompts.mjs";
import { parseCard } from "../card.mjs";
import { shipped } from "../runs.mjs";
import { ACTS } from "../desk.mjs";

const WORK = CARD.replace("- 보이는 것: 예, 테두리 색\n- 하는 일: 아니오", "- 보이는 것: 아니오\n- 하는 일: 예, 더하기").replace("`app/globals.css`", "`src/add.mjs`");
const ADD = "// 1\n// 2\n// 3\nexport const add = (a, b) => a - b;\n", GOOD = ADD.replace("a - b", "a + b");
const TESTS = 'import test from "node:test"; import assert from "node:assert"; import { add } from "../src/add.mjs";\nfor (const n of [1, 2, 3, 4]) test(`더하기 ${n}`, () => assert.equal(add(n, 1), n + 1));\n';
const files = { "package.json": '{"type":"module","scripts":{"test":"node --test \\"test/*.test.mjs\\""}}', "src/add.mjs": ADD, "test/add.test.mjs": TESTS, "app/globals.css": "a { color: red }\n", ".github/workflows/ci.yml": "a\n" };
const DONE = { stop: null, answers: {}, examples: ["바뀜", "없을 때", "다른 곳"].map((kind) => ({ kind, example: "e", input: "1", result: "2" })), extra: [], summary: "고침" };
const write = (f, t) => `fs.writeFileSync(${JSON.stringify(f)}, ${JSON.stringify(t)});`, done = write(".orch/done.json", JSON.stringify(DONE));
const at = (o) => ({ ...newState(Date.now()), ...o }), START = { body: WORK, files, state: at() };
const FOUND = { code: "x", findings: [{ reason: 1, where: "a:1", what: "안 됨" }], notes: [], unseen: [] };

test("화면 일인데 바뀐 화면이 사진에 없으면, 검수를 통과했어도 합치지 않고 찍는 장면을 더하러 간다", () => {
  for (const body of [CARD, CARD.replace("- 하는 일: 아니오", "- 하는 일: 예, 더하기")]) {
    const w = world({ body, files, state: at({ phase: "settle", pr: 5, done: { ...DONE, places: [{ screen: "첫 화면", shot: "home-390.png" }] }, lines: {}, verdict: { ...FOUND, findings: [] } }) });
    w.set({ comments: w.hub.comments.map((c) => ({ ...c, body: c.body.replace('"v":1', `"v":1,"code":"x","sha":"${w.git("origin", "rev-parse", "main")}"`) })) });
    const r = w.step("settle", { env: { PHASE: "settle" } }); assert.ok(r.ok, r.text);
    assert.ok(!w.hub.log.some((l) => l.includes("/merge")), "바뀐 화면을 안 보여 주고 합침");
    assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make"); assert.match(w.state.findings[0].text, /첫 화면.*home-390/);
  }
});
test("다시 고친 뒤에도 검수하고, 이미 끝난 검수는 다시 부르지 않는다", () => {
  const w = world({ ...START, state: at({ phase: "check", round: 2, code: "y", seen: { review: "x" }, sha: "y" }) });
  assert.equal(w.step("publish", { env: { PHASE: "check" } }).out.review, "true");
  const half = world({ ...START, state: at({ phase: "check", sha: "x", code: "x", verdict: { ...FOUND, unseen: ["b"] } }) });
  assert.equal(half.step("publish", { env: { PHASE: "check" } }).out.review, "true");
  const whole = world({ ...START, state: at({ phase: "check", sha: "x", code: "x", seen: { review: "x" } }) });
  assert.equal(whole.step("publish", { env: { PHASE: "check" } }).out.review, "false");
});
test("만들다 되돌리기 어려운 일이 됐으면 남은 것부터 고치고 여쭤본다: 좋다고 하시면 만든 그대로 내므로", () => {
  const risky = (o) => write(".orch/done.json", JSON.stringify({ ...DONE, answers: { risk: true }, ...o })), w = world(START);
  const r = w.step("make", { ai: [write("src/add.mjs", GOOD) + risky({ examples: [] }), risky({})] });
  assert.equal(r.calls, 2, r.text); assert.deepEqual(w.out("result.json").left, []);
  const p = w.step("publish"); assert.ok(p.ok, p.text); assert.equal(w.state.ask.kind, "rise");
  const bad = world(START); bad.step("make", { ai: Array(6).fill(write("src/add.mjs", GOOD) + risky({ examples: [] })) }); bad.step("publish");
  assert.equal(bad.state.phase, "make"); assert.equal(bad.state.track.gate.stuck, 0);
});
test("Codex가 막혀 Claude가 검수하면 둘이 나눠 보고, 하나만 끝나면 남은 것부터 잇는다", () => {
  const verdict = (o) => write(".orch/verdict.json", JSON.stringify({ findings: [], notes: [], ...o })), one = { reason: 2, where: "b:2", what: "망가짐" };
  const w = world({ ...START, state: at({ phase: "check", sha: "x", code: "x", done: DONE, answers: { see: false, do: true, store: false, risk: false } }) });
  let r = w.step("review", { ai: [verdict({ notes: ["됨"] }), verdict({ findings: [one] })] });
  assert.equal(r.calls, 2, r.text); assert.deepEqual([w.out("result.json").end, w.out("result.json").verdict], ["done", { code: "x", findings: [one], notes: ["됨"], unseen: [], by: "Opus 5.6 2개(Codex 로그인 안 됨)" }]);
  r = w.step("review", { ai: [verdict({}), `console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: ${Math.round(Date.now() / 1000) + 3600} } })); process.exit(0);`] });
  const { verdict: half, end, until } = w.out("result.json"); assert.deepEqual([half.unseen.length, end, !!until], [3, "limit", true], r.text); assert.match(half.unseen[0], /망가짐/);   // 둘째 검수가 맡았던 것 셋
  const soon = Math.round(Date.now() / 1000) + 600, full = JSON.stringify({ id: 1, result: { rateLimits: { primary: { usedPercent: 100, resetsAt: soon } } } });   // Codex가 먼저 풀리면 Claude까지 기다리지 않는다
  fs.mkdirSync(path.join(w.dir, ".codex")); fs.writeFileSync(path.join(w.dir, ".codex/auth.json"), "{}");
  fs.writeFileSync(path.join(w.dir, "bin/codex"), `#!/bin/sh\n[ "$1" = app-server ] && { echo '{"id":0}'; echo '${full}'; exit; }\necho '{"type":"turn.failed","error":{"message":"You have hit your usage limit"}}'; exit 1\n`, { mode: 0o755 });
  r = w.step("review", { ai: [verdict({}), `console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: ${soon + 3600} } })); process.exit(0);`] });
  assert.deepEqual([r.calls, w.out("result.json").end, w.out("result.json").until], [2, "limit", soon * 1000], r.text);
  const x = world({ ...START, state: at({ phase: "check", sha: "x", code: "x", done: DONE, answers: { see: false, do: true, store: false, risk: false }, verdict: half }) });
  r = x.step("review", { ai: [verdict({ findings: [one] })] });
  assert.equal(r.calls, 1, r.text); assert.deepEqual([x.out("result.json").end, x.out("result.json").verdict.findings], ["done", [one]]);
});
test("검수가 돌려보내면 자동 검사를 기다리지 않고 끄고 바로 고치러 간다. 통과했으면 끝까지 기다린다", () => {
  const w = world({ ...START, state: at({ phase: "settle", sha: "x", code: "x", pr: 5, done: DONE, lines: {} }) });
  w.leave("result.json", { end: "done", verdict: FOUND }); w.set({ slow: true });
  assert.ok(w.step("settle", { env: { PHASE: "make" } }).ok);
  assert.ok(w.hub.log.includes("POST /actions/runs/9/cancel")); assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make"); assert.equal(w.state.findings.length, 1); assert.equal(w.state.seen?.review, undefined);
  const c = world({ ...START, state: at({ phase: "settle", sha: "x", code: "x", pr: 5, done: DONE, lines: {} }) });
  c.leave("result.json", { end: "done", verdict: FOUND }); c.set({ cut: true }); c.step("settle", { env: { PHASE: "make" } });
  assert.equal(c.state.phase, "make"); assert.ok(!c.hub.log.some((l) => /rerun/.test(l)));   // 곧 새로 낼 것이라 끊긴 검사를 다시 돌리지 않는다
  const x = world({ ...START, state: at({ phase: "settle", sha: "x", code: "x", pr: 5, done: DONE, lines: {} }) });
  x.leave("result.json", { end: "done", verdict: { ...FOUND, findings: [] } }); x.set({ cut: true }); x.step("settle", { env: { PHASE: "make" } });
  assert.equal(x.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches settle"); assert.equal(x.state.seen.review, "x");   // 본 것은 남는다
});
test("합치기를 거절당하면 한 번 더 해 보고, 또 거절되면 main이 바뀐 것만 맞춰서 다시 내고 그대로면 여쭙는다", () => {
  for (const [main, want, o] of [["new", "make", { pulls: [{ mergeable: false }] }], ["old", "ask"], ["new", "done", { times: 1, pulls: [{ mergeable: null }, { mergeable: true }] }]]) {   // 셈하는 중에 거절된 것은 다 세면 합쳐진다
    const w = world({ ...START, state: at({ phase: "settle", sha: "x", base: "old", pr: 5, done: DONE, lines: {}, code: "x", seen: { review: "x" } }) }); w.set({ refuse: "Required review is missing", main, ...o });
    const r = w.step("settle", { env: { PHASE: "settle" } }); assert.ok(r.ok, r.text); assert.equal(w.state.phase, want); assert.equal(w.state.merged, want === "done" ? "abc" : undefined);
    if (want === "ask") { assert.equal(w.state.ask.then, "settle"); assert.match(w.hub.comments.at(-1).body, /Required review is missing/); }
  }
});
test("합친 뒤 배포가 초록인 것을 보고 나서만 끝났다고 한다", () => {
  const ready = { ...START, state: at({ phase: "settle", sha: "x", pr: 5, done: DONE, lines: {}, code: "x", seen: { review: "x" } }) }, run = (o) => ({ id: 30, workflow_id: 3, name: "deploy", path: ".github/workflows/deploy.yml", html_url: "https://x/30", status: "completed", conclusion: "success", created_at: "1", ...o });
  const go = (x) => { const w = world(ready); w.set(x); const r = w.step("settle", { env: { PHASE: "settle" } }); assert.ok(r.ok, r.text); assert.equal(w.state.merged, "abc"); return w; };
  const words = (w) => w.hub.comments.at(-1).body;
  let w = go({ deploys: [run()], vercel: '{"git":{"deploymentEnabled":{"main":true,"**":false}}}', statuses: [{ context: "Vercel", state: "success" }] });
  assert.equal(w.state.phase, "done"); assert.match(words(w), /끝났어요[^]*배포 초록: deploy, Vercel/);
  assert.match(words(go({})), /배포할 것이 없는 변경/);
  w = go({ deploys: [run({ conclusion: "failure" })] });
  assert.deepEqual([w.state.phase, w.state.ask.kind, w.state.ask.then, w.state.again], ["ask", "stop", "settle", [30]]); assert.match(words(w), /배포가 실패했어요: deploy\n- deploy: https:\/\/x\/30/); assert.ok(!w.hub.log.some((l) => l === "PATCH /issues/1"));
  // 더 새 배포에 밀려 취소된 것은 그 새 배포로 본다
  assert.equal(go({ deploys: [run({ conclusion: "cancelled" })], newer: [run({ id: 32, created_at: "3", conclusion: "failure" }), run({ id: 31, created_at: "2" })] }).state.phase, "done");
  assert.equal(go({ deploys: [run({ conclusion: "cancelled" })] }).state.phase, "ask");
});
test("있어야 할 배포가 안 붙으면 끝났다고 하지 않고 확인하지 못했다고 여쭙는다", async () => {
  const gh = (vercel, runs) => ({ get: async (p) => (p.includes("vercel.json") ? vercel && { content: Buffer.from(vercel).toString("base64") } : p.includes("/status") ? { statuses: [] } : { workflow_runs: runs }) }), ci = [{ path: ".github/workflows/ci.yml" }];
  for (const [vercel, runs, want] of [['{"git":{"deploymentEnabled":{"main":true,"**":false}}}', ci, ["Vercel 배포"]], ["{}", ci, ["Vercel 배포"]], [null, [], ["GitHub 실행"]], [null, ci, undefined], ['{"git":{"deploymentEnabled":false}}', ci, undefined], ['{"git":{"deploymentEnabled":{"**":false}}}', ci, undefined]]) assert.deepEqual((await shipped(gh(vercel, runs), "abc", 0, 0)).lost, want, vercel);
});
test("되돌아온 수가 두 번 연달아 안 줄거나 같은 검사가 또 실패하면 멈춰서 여쭙는다", () => {
  const w = world({ ...START, state: at({ phase: "settle", sha: "x", code: "x", pr: 5, done: DONE, lines: {} }) }), back = () => { w.turn({ phase: "settle" }); w.leave("result.json", { end: "done", verdict: FOUND }); assert.ok(w.step("settle", { env: { PHASE: "make" } }).ok); return w.state.phase; };
  w.set({ ci: {} }); assert.deepEqual([back(), back(), back()], ["make", "make", "ask"]); assert.equal(w.state.fails.length, 3);
  const c = world({ ...START, state: at({ phase: "settle", sha: "x", pr: 5, code: "x", seen: { review: "x" } }) }); c.set({ ci: { test: "2026-01-01T00:00:00Z FAILED tests/test_a.py::t - assert" } });
  assert.deepEqual([1, 2, 3].map(() => (c.turn({ phase: "settle" }), c.step("settle", { env: { PHASE: "settle" } }), c.state.phase)), ["make", "make", "ask"]);
});
test("실패한 시험이 줄어드는 동안은 같은 자리에서 끝까지 고친다", () => {
  const w = world(START), upTo = (n) => write("src/add.mjs", ADD.replace("a - b", `(a <= ${n} ? a + b : a - b)`));
  const r = w.step("make", { ai: [upTo(0) + done, upTo(1) + done, upTo(3) + done, upTo(9) + done] });
  assert.equal(r.calls, 4, r.text); assert.deepEqual(w.out("result.json").left, []);
});
test("자동 검사도 실패한 시험의 수로 센다", () => {
  const ci = (n) => ({ test: Array.from({ length: n }, (_, i) => `2026-01-01T00:00:00Z FAILED tests/test_a.py::t${i} - assert`).join("\n") });
  const w = world({ ...START, state: at({ phase: "settle", sha: "x", pr: 5, code: "x", seen: { review: "x" } }) });
  for (const n of [10, 6, 2]) { w.turn({ phase: "settle" }); w.set({ ci: ci(n) }); assert.ok(w.step("settle", { env: { PHASE: "settle" } }).ok); assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make", `${n}개`); }
});
test("시계는 하나: 앞에서 시간을 다 써도 만든 것을 남기고, 만드는 도중 끊겨도 남는다", () => {
  const w = world(START); fs.writeFileSync(path.join(w.dir, "tmp", "started"), String(Date.now() - 141 * 60_000));
  assert.ok(w.step("make", { ai: [write("src/add.mjs", GOOD)] }).ok); assert.equal(w.out("result.json").end, "more");
  const x = world(START);   // 손을 뗀 뒤 프로그램 확인이 죽는 경우
  x.step("make", { ai: [write("src/add.mjs", GOOD) + write("package.json", "{") + done] });
  assert.ok(fs.readFileSync(path.join(x.dir, "tmp/out/work.patch"), "utf8").includes("a + b"));
});
test("낼 것을 안 쓰고 스스로 끝내기를 되풀이하면 두 번만 더 묻고 넘기지만, 그사이 코드가 나아가면 끊지 않는다", () => {
  const w = world(START);   // 첫 번은 코드를 만들었고, 그 뒤 두 번은 아무것도 안 함
  for (const [phase, calls] of [["make", 3], ["make", 2], ["ask", 2]]) {
    const r = w.step("make", { ai: [write("src/add.mjs", GOOD)] }); assert.equal(r.calls, calls, r.text); assert.match(w.out("result.json").why, /안 쓰고 끝냄/);
    assert.ok(w.step("publish", { env: { PHASE: "make" } }).ok); assert.equal(w.state.phase, phase);
  }
  assert.match(w.file("orch/card-1", "src/add.mjs"), /a \+ b/);
  const x = world(START), grow = (n) => write("src/add.mjs", ADD + "// 만드는 중\n".repeat(n));   // 큰 일을 나눠 만들며 그때마다 손을 떼는 AI
  const r = x.step("make", { ai: [grow(1), grow(2), grow(3), grow(4), write("src/add.mjs", GOOD) + done] }); assert.equal(r.calls, 5, r.text); assert.deepEqual(x.out("result.json").left, []);
});
test("돈 상한은 자리 사이에서만 본다: 도는 AI는 끄지 않고, 이어서 할 것이 남았을 때만 만든 것을 남긴 채 한 번 여쭙는다", () => {
  const eat = `console.log(JSON.stringify({ type: "assistant", session_id: "s", message: { id: String(process.pid), model: "claude-sonnet-5-5", usage: { output_tokens: 60000 }, content: [] } }));`;
  for (const [end, calls, phase] of [[done, 2, "check"], ["", 4, "ask"]]) {   // 첫 대화에서 이미 $80을 넘음
    const w = world({ ...START, state: at({ cost: 79.5 }) }), r = w.step("make", { ai: [eat + write("src/add.mjs", `${ADD}// 만드는 중\n`), eat + write("src/add.mjs", GOOD) + end] });
    assert.equal(r.calls, calls, r.text); assert.ok(w.step("publish", { env: { PHASE: "make" } }).ok); assert.ok(w.state.cost > 80);
    assert.deepEqual([w.state.phase, w.state.ask?.kind], [phase, phase === "ask" ? "big" : undefined]); assert.equal(w.file("orch/card-1", "src/add.mjs"), GOOD.trim());
  }
});
test("만드는 동안 main의 워크플로 파일이 바뀌어도 지금 main 위에 올린다", () => {
  const w = world(START); w.strict();
  assert.ok(w.step("make", { ai: [write("src/add.mjs", GOOD) + done] }).ok);
  const main = w.commit({ ".github/workflows/ci.yml": "b\n" });
  const r = w.step("publish", { env: { PHASE: "make" } });
  assert.ok(r.ok, r.text); assert.equal(r.out.review, "true"); assert.equal(w.file("orch/card-1", "src/add.mjs"), GOOD.trim()); assert.equal(w.state.base, main);
});
test("그사이 main과 겹치면 겹친 채로 남기고, 이어서 풀게 한다", () => {
  const w = world(START); w.strict();
  w.step("make", { ai: [write("src/add.mjs", GOOD) + done] });
  w.commit({ "src/add.mjs": ADD.replace("a - b", "a * b"), ".github/workflows/ci.yml": "b\n" });
  const r = w.step("publish", { env: { PHASE: "make" } });
  assert.ok(r.ok, r.text); assert.notEqual(r.out.go, "true"); assert.match(w.file("orch/card-1", "src/add.mjs"), /<{7}[^]*a \* b[^]*a \+ b/);
  assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make"); assert.deepEqual(w.state.findings, []);
  w.clear();
  const next = w.step("make", { ai: [`if (!fs.readFileSync("src/add.mjs", "utf8").includes("<<<<<<<")) throw 1;` + write("src/add.mjs", GOOD) + done] });
  assert.ok(next.ok, next.text); assert.equal(w.step("publish", { env: { PHASE: "make" } }).out.review, "true");
});
test("AI가 돈 뒤에는 그때 본 이번 주 사용량을 적는다", () => {
  const w = world({ ...START, state: at({ phase: "settle", sha: "x", code: "x", pr: 5, done: DONE, lines: {} }) }), out = path.join(w.dir, "tmp", "out");
  fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, "spent.json"), JSON.stringify({ id: "1.1.review", cost: 1.5, tokens: 10, week: { pct: 54, resetsAt: Date.now() + 9e7 } }));
  assert.ok(w.step("settle", { env: { PHASE: "check" } }).ok);
  assert.ok(w.hub.log.includes("PATCH /labels/orch%3Aclaude-week")); assert.equal(w.state.cost, 1.5); assert.equal(w.state.week, undefined);
});
test("바꿀 곳이 화면뿐이어도 이어진 시험이 파이썬이면 파이썬을 깐다", () => {
  const python = (more) => world({ body: CARD, files: { ...files, ...more }, state: at() }).step("prep").out.python;
  assert.deepEqual([python({}), python({ "tests/test_a.py": 'open("app/globals.css")\n' })], ["false", "true"]);
});
test("안 쓸 준비는 하지 않는다: 파이썬과 글만 바꾸는 일의 npm 부품, 만들기 전 점검이 없는 만드는 자리의 Codex 로그인", () => {
  const prep = (spot, { risk = false, more, see = false } = {}) => {
    const body = WORK.replace("`src/add.mjs`", spot), w = world({ body, files, state: at({ answers: { risk, see }, more }) }), { npm, precheck } = w.step("prep").out;
    return `${npm} ${precheck}`;
  };
  assert.equal(prep("`quant/a.py`, `docs/LAB.md`, `docs/figure-source.json`, `.github/`"), "false false");
  for (const spot of ["`quant/a.py`, `lib/a.ts`", "`quant/ingest/`", "`content/3.json`"]) assert.equal(prep(spot), "true false", spot);
  assert.equal(prep("`quant/a.py`", { see: true }), "true false");
  assert.equal(prep("`quant/a.py`", { risk: true }), "false true"); assert.equal(prep("`quant/a.py`", { risk: true, more: [] }), "false false");
});
test("next.yml이 읽는 값은 모두 action.yml이 내보내고, 자리가 적는 이름과 같다", () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8"), yml = read("../../.github/workflows/next.yml"), action = read("../action.yml");
  const used = new Set([...yml.matchAll(/steps\.\w+\.outputs\.(\w+)/g)].map((m) => m[1])), given = [...action.matchAll(/^ {2}(\w+): .*steps\.step\.outputs\.(\w+)/gm)];
  for (const k of used) assert.ok(given.some(([, a, b]) => a === k && b === k), k);
  const w = world({ body: CARD, files, state: at() }), out = { ...w.step("prep").out, ...world({ ...START, state: at({ phase: "check", sha: "x", code: "x", done: DONE }) }).step("publish", { env: { PHASE: "check" } }).out };
  for (const k of used) assert.match(String(out[k]), /^(true|false)$/, k);
});
test("만들기, 명세 검토, 검수의 글에는 언제나 낼 파일이 적혀 있다", () => {
  const { card } = parseCard("카드", CARD);
  for (const s of [{}, { round: 2, findings: [{ kind: "가", text: "a" }], ci: "b", said: "c", more: ["d"], done: DONE }]) for (const see of [true, false]) {
    const x = at({ answers: { ...card.answers, see }, ...s });
    for (const [p, file] of [[makePrompt(card, x, { conflict: true, started: true }), "done"], [cardCheckPrompt(card, x), "card-check"], [reviewPrompt(card, x, [1, 2, 3, 4], { base: "x" }), "verdict"]]) assert.ok(p.includes(`\`.orch/${file}.json\``) && !/undefined|NaN/.test(p), p.slice(-300));
  }
});
test("만들기, 명세 검토, 검수는 같은 재료를 받는다: 사용자의 답과 더한 예가 한쪽에만 가지 않는다", () => {
  const { card } = parseCard("카드", CARD), s = at({ answers: card.answers, said: "그 고침은 따로 올려요", more: ["빈 값 → 0"], done: DONE });
  for (const p of [makePrompt(card, s), cardCheckPrompt(card, s), reviewPrompt(card, s, [1], { base: "x" })]) assert.ok(p.includes("그 고침은 따로 올려요") && p.includes("빈 값 → 0") && p.includes(card.text));
  // 검수로 오는 것은 이어진 시험을 통과한 것뿐이다. Codex의 막힌 공간에서는 다른 명령을 부르는 시험이 오류로 끝나거나(EPERM) 입력이 안 닫혀 멈춘다.
  const old = { ...s, round: 3, fails: [{ review: [{ kind: "카드의 예가 안 됨", text: "brief.yml:62 종목 조각을 안 맡김" }] }, { review: Array.from({ length: 30 }, (_, i) => ({ kind: "망가짐", text: `지적 ${i} ${"가".repeat(900)}` })) }], findings: [] };   // 답을 받아 findings가 비어도, 앞 지적은 둘 다 본다
  for (const p of [makePrompt(card, old), reviewPrompt(card, old, [1], { base: "x" })]) assert.ok(p.includes("지적 29 ") && p.includes("그 밖에 11개") && p.length < 22_000, String(p.length));
  assert.ok(!makePrompt(card, { ...old, fails: [{ review: [{ kind: "가", text: "a" }] }], findings: [{ kind: "가", text: "a" }] }).includes("돌아왔던 것"));   // 같은 말을 두 번 하지 않는다
  assert.ok(makePrompt(card, s).includes("tests.mjs") && !reviewPrompt(card, s, [1], { base: "x" }).includes("tests.mjs"));
});
test("고치러 와서 아무것도 안 바꿨으면 같은 코드를 또 검수하지 않고 안 나아진 것으로 센다", () => {
  const found = { kind: "카드의 예가 안 됨", text: "a.mjs:1 안 됨" }, back = (o) => { const w = world({ ...START, state: at({ round: 2, pr: 5, sha: "x", code: "x", fails: [{ sha: "x", review: [found] }], findings: [found], track: { fix: { least: 1, stuck: 0 } }, ...o }) }); w.commit({ "src/add.mjs": GOOD }, "orch/card-1"); return w; };
  const w = back(); for (const phase of ["make", "ask"]) { assert.ok(w.step("make", { ai: [done] }).ok); assert.equal(w.out("result.json").end, "same"); w.set({ comments: w.hub.comments }); assert.ok(w.step("publish", { env: { PHASE: "make" } }).ok); assert.equal(w.state.phase, phase); if (phase === "make") w.set({ comments: w.hub.comments.map((c) => ({ ...c, body: c.body.replace(`"sha":"${w.state.sha}"`, '"sha":"x"') })) }); }
  assert.match(w.hub.comments.at(-1).body, /나아지지 않아 멈췄어요[^]*a\.mjs:1/);
  const y = back({ fails: [], findings: [{ kind: "적은 것", text: "'그대로'인 예를 하나 돌려 적어 주세요" }] }); y.step("make", { ai: [done] }); assert.equal(y.out("result.json").end, "done");   // 적는 것만 모자라 온 것이면 코드는 그대로여도 된다
  const x = back(); x.step("make", { ai: [write("src/add.mjs", `${GOOD}// 2\n`) + done] }); assert.equal(x.out("result.json").end, "done");
});
test("AI가 물은 것에 명세를 고쳐 답하시면, 물음대로 이어 가라는 말로 읽지 않는다", () => {
  const ask = [write(".orch/done.json", JSON.stringify({ ...DONE, stop: "색은 파랑으로 할까요?" }))];
  for (const early of [false, true]) {   // 물은 뒤에, 그리고 AI가 묻는 동안에 고침
    const x = cut(), fix = () => x.edit("진하게", "빨강으로"); x.make(ask, early ? fix : () => {}); assert.equal(x.asked(), "stop"); if (!early) fix();
    assert.equal(x.desk(["orch:go"]), "make"); assert.equal(SAID(x), ""); x.w.clear(); assert.equal(x.make(make(GOODS)), 1); x.review(); assert.equal(x.settle(), "done");
  }
  const x = cut(); x.make(ask); x.edit("진하게", "빨강으로"); x.tell(); x.desk(["orch:go"]); assert.equal(SAID(x), "이름도 바꿔 주세요");
});
test("AI가 물은 것에 이어 가라고만 하셔도, 다음 AI는 무엇에 대한 답인지 안다", async () => {
  const w = world(START); w.step("make", { ai: [write(".orch/done.json", JSON.stringify({ ...DONE, stop: "색은 파랑으로 할까요?" }))] }); w.step("publish", { env: { PHASE: "make" } });
  assert.deepEqual([w.state.phase, w.state.ask.kind, w.state.ask.what], ["ask", "stop", "색은 파랑으로 할까요?"]);
  const s = w.state; await ACTS.answer({ label() {}, patch() {}, dispatch() {}, get: async () => w.hub.issue, all: async () => [] }, { n: 1, issue: w.hub.issue, state: s }, { owner: "me", now: Date.now() });
  assert.match(s.said, /파랑으로 할까요\?\n→ 이대로/); assert.deepEqual([s.phase, s.ask], ["make", undefined]);
});
/**
 * 이미 한 검수와 승낙은 그 코드에만. 틀리면 검수나 승낙 없이 합쳐지므로, 경우마다 처음부터 끝까지 돌려 본다.
 * 아래 작업은 되돌리기 어려운 일이라 검수와 합치기 전 물음을 둘 다 거친다.
 */
const RISK = WORK.replace("- 되돌리기 어려운 것: 아니오", "- 되돌리기 어려운 것: 예, 돈"), PASS = write(".orch/verdict.json", JSON.stringify({ findings: [], notes: [] }));
const put = (top, mid) => write("src/add.mjs", ADD.replace("// 1", `// ${top}`).replace("a - b", mid)), make = (text) => [text + done];
function course() {
  const w = world({ body: RISK, files, state: at({ more: [] }) }); w.set({ main: w.git("origin", "rev-parse", "main") });
  const x = {
    w, must: (r) => { assert.ok(r.ok, r.text); return r; },
    /** 만들어 올린다. → AI를 몇 번 불렀나 */
    make(ai, before = () => {}) { w.clear(); const { calls } = x.must(w.step("make", { ai })); before(); x.out = x.must(w.step("publish", { env: { PHASE: "make" } })).out; return calls; },
    review: () => x.must(w.step("review", { ref: "orch/card-1", ai: [PASS, PASS] })),
    settle: () => (x.must(w.step("settle", { env: { PHASE: "make" } })), w.state.phase),
    moveMain: (text = "새 일") => w.set({ main: w.commit({ "app/globals.css": `/* ${text} */` }) }),
    async answer(said) {
      const s = w.state, now = Date.now() + 1000;
      await ACTS.answer({ label() {}, patch() {}, dispatch() {}, get: async () => w.hub.issue, all: async () => (said ? [{ id: 900, user: { login: "me" }, body: said, created_at: new Date(now).toISOString() }] : []) }, { n: 1, issue: w.hub.issue, state: s }, { owner: "me", now });
      w.set({ comments: [{ id: 1, user: { login: "me" }, body: render(s) }], labels: ["orch:run"] }); return s.phase;
    },
    merged: () => w.hub.log.some((l) => l.endsWith("/merge")) && w.state.merged,
    /** 만들고, 검수를 지나고, 합쳐도 좋다고 하신 데까지. */
    async agreed() { x.make(make(GOODS)); x.review(); assert.equal(x.settle(), "ask"); assert.equal(await x.answer(), "settle"); return x; },
  };
  return x;
}
const GOODS = put("1", "a + b"), LINES = (...l) => write("src/add.mjs", `${l.join("\n")}\n`);
test("main만 바뀌었으면 AI도 검수도 물음도 없이 자동 검사만 다시 본다. 승낙도 그대로다", async () => {
  const x = await course().agreed(), { sha, code } = x.w.state;
  x.moveMain(); x.w.set({ refuse: "conflict", times: 1, pulls: [{ mergeable: false }] }); assert.equal(x.settle(), "make"); assert.ok(!x.merged());
  assert.equal(x.make([]), 0); assert.equal(x.out.review, "false"); assert.notEqual(x.w.state.sha, sha); assert.equal(x.w.state.code, code);
  assert.equal(x.settle(), "done"); assert.ok(x.merged());
});
test("승낙한 뒤 AI가 손대면 다시 검수하고 다시 묻는다: 한 글자든, 같은 줄의 자리만 옮겼든, main과 겹친 곳을 풀었든", async () => {
  const fail = { test: "2026-01-01T00:00:00Z FAILED tests/test_a.py::t - assert" };
  for (const text of [put("1", "a + b + 0"), LINES("export const add = (a, b) => a + b;", "// 1", "// 2", "// 3")]) {   // 둘째는 바뀐 줄의 글이 앞과 같다
    const x = await course().agreed(); x.w.set({ ci: fail }); assert.equal(x.settle(), "make"); x.w.set({ ci: undefined });
    assert.equal(x.make(make(text)), 1); assert.equal(x.out.review, "true"); x.review(); assert.equal(x.settle(), "ask"); assert.ok(!x.merged());
  }
  const x = await course().agreed(); x.w.set({ main: x.w.commit({ "src/add.mjs": ADD.replace("a - b", "a * b") }), refuse: "conflict", times: 1, pulls: [{ mergeable: false }] });
  assert.equal(x.settle(), "make"); assert.equal(x.make(make(GOODS)), 1); assert.equal(x.out.review, "true"); x.review(); assert.equal(x.settle(), "ask"); assert.ok(!x.merged());
});
test("올린 뒤 적기 전에 끊기면, 적어 둔 것과 갈래가 달라 AI가 다시 보고 검수도 다시 한다", async () => {
  const x = await course().agreed(), main = { "src/add.mjs": ADD.replace("a - b", "a * b") };
  x.w.set({ main: x.w.commit(main), refuse: "conflict", times: 1, pulls: [{ mergeable: false }] }); assert.equal(x.settle(), "make");
  const before = x.w.hub.comments; x.make(make(GOODS)); x.w.set({ comments: before });   // 겹친 곳을 풀어 올렸는데 상태는 못 적음. 이제는 안 겹친다
  assert.equal(x.make(make(GOODS)), 1); assert.equal(x.out.review, "true"); x.review(); assert.equal(x.settle(), "ask"); assert.ok(!x.merged());
});
test("댓글로 다르게 말하시면 같은 코드라도 AI가 다시 만들고, 검수하고, 묻는다", async () => {
  const x = course(); x.make(make(GOODS)); x.review(); x.settle(); assert.equal(await x.answer("이름을 바꿔 주세요"), "make");
  assert.equal(x.make(make(GOODS)), 1); assert.equal(x.out.review, "true"); x.review(); assert.equal(x.settle(), "ask");
});
test("만들다 네 답이 바뀌어 여쭌 것에 이어 가라고 하시면, AI는 안 부르지만 검수는 한다", async () => {
  const x = course(); x.w.set({ issue: { ...x.w.hub.issue, body: WORK } });
  x.make([GOODS + write(".orch/done.json", JSON.stringify({ ...DONE, answers: { risk: true } }))]); assert.equal(x.w.state.ask.kind, "rise"); assert.equal(await x.answer(), "make");
  assert.equal(x.make([]), 0); assert.equal(x.out.review, "true"); x.review(); assert.equal(x.settle(), "ask"); assert.equal(x.w.state.ask.kind, "final");
});
test("보다 만 판정은 그 코드에만 쓴다", () => {
  const go = (code) => { const w = world({ ...START, state: at({ phase: "settle", sha: "y", code: "y", pr: 5, done: DONE, lines: {} }) }); w.leave("result.json", { end: "done", verdict: { ...FOUND, code, findings: [] } }); assert.ok(w.step("settle", { env: { PHASE: "check" } }).ok); return w; };
  assert.ok(!go("x").state.merged); assert.equal(go("x").state.phase, "check"); assert.ok(go("y").state.merged);
});
test("여쭙고 기다리거나 끝난 작업은 옛 실행을 다시 돌려도 나아가지 않는다", () => {
  for (const phase of ["ask", "cancelled", "done"]) for (const name of ["make", "publish", "review", "settle"]) {
    const w = world({ ...START, state: at({ phase, ask: { kind: "final", then: "settle", at: 1 }, sha: "x", code: "x", pr: 5, done: DONE, lines: {}, seen: { review: "x", final: "x" } }) });
    w.leave("result.json", { end: "done", verdict: { ...FOUND, findings: [] } });
    const r = w.step(name, { env: { PHASE: "settle" }, ai: [GOODS, PASS] }); assert.ok(r.ok, r.text); assert.deepEqual([w.hub.log, w.state.phase, w.state.merged], [[], phase, undefined], `${phase} ${name}`);
    if (name === "review") assert.equal(r.calls, 0);
  }
  for (const more of [{ phase: "make" }, { phase: "settle", held: 1 }]) {   // 다시 만드는 중이거나, 멈췄다가 아직 시작하라고 안 하신 것
    const w = world({ ...START, state: at({ sha: "x", code: "x", pr: 5, done: DONE, lines: {}, seen: { review: "x", final: "x" }, ...more }) });
    assert.ok(w.step("settle", { env: { PHASE: "settle" } }).ok); assert.deepEqual(w.hub.log, [], JSON.stringify(more));
  }
});
test("판정은 이 자리의 AI가 쓴 것만 받고, 모양을 달리 적어도 지적과 못 본 것이 사라지지 않는다", () => {
  const state = at({ phase: "check", sha: "x", code: "x", done: DONE, answers: { do: true } }), verdict = (o) => write(".orch/verdict.json", JSON.stringify({ findings: [], notes: [], ...o }));
  const w = world({ ...START, files: { ...files, ".orch/verdict.json": JSON.stringify({ findings: [], notes: [], unseen: [] }) }, state }); w.step("review", { ai: Array(9).fill("1") });
  assert.notEqual(w.out("result.json").end, "done", "저장소에 있던 판정을 받음");
  const u = world({ ...START, state }); u.step("review", { ai: [verdict({ unseen: "환불 쪽" }), verdict({})] });
  assert.deepEqual([u.out("result.json").end, u.out("result.json").verdict.unseen], ["more", ["환불 쪽"]]);
  for (const f of [{ reason: "동작", where: "a:1", what: "안 됨" }, { where: "a:1", what: "안 됨" }, "a:1 안 됨"]) {
    const s = world({ ...START, state: at({ phase: "settle", sha: "x", code: "x", pr: 5, done: DONE, lines: {} }) }); s.leave("result.json", { end: "done", verdict: { ...FOUND, findings: [f] } });
    assert.ok(s.step("settle", { env: { PHASE: "check" } }).ok); assert.deepEqual([s.state.phase, s.state.merged], ["make", undefined]); assert.match(s.state.findings[0].text, /안 됨/);
  }
});
test("판정을 적은 뒤라도 검수가 도중에 끊겼으면 끝까지 본 것이 아니다", () => {
  const w = world({ ...START, state: at({ phase: "check", sha: "x", code: "x", done: DONE, answers: { do: true } }) });
  w.step("review", { ai: [PASS, `${PASS} console.log(JSON.stringify({ type: "result", is_error: true, session_id: "s" })); process.exit(1);`] });
  assert.deepEqual([w.out("result.json").end, w.out("result.json").verdict.unseen.length], ["more", 3]);
  // 막힌 회사가 적어 둔 지적은 버리지 않고, 남은 것만 다시 맡긴다
  const c = world({ ...START, state: at({ phase: "check", sha: "x", code: "x", done: DONE, answers: { do: true } }) }), found = { findings: [{ reason: 1, where: "a:1", what: "안 됨" }], notes: [] };
  fs.mkdirSync(path.join(c.dir, ".codex")); fs.writeFileSync(path.join(c.dir, ".codex/auth.json"), "{}");
  fs.writeFileSync(path.join(c.dir, "bin", "codex"), `#!/bin/sh\necho '${JSON.stringify(found)}' > .orch/verdict.json\nexit 1\n`, { mode: 0o755 });
  const r = c.step("review", { ai: [PASS, PASS] }), got = c.out("result.json"); assert.deepEqual([r.calls, got.end, got.verdict.findings, got.verdict.unseen.length], [0, "more", found.findings, 4], r.text);
  const h = world({ ...START, state: at({ phase: "check", sha: "x", code: "x", done: DONE, answers: { do: true }, verdict: { ...FOUND, findings: [], unseen: ["환불"] } }) });
  h.step("review", { ai: [`${PASS} console.log(JSON.stringify({ type: "result", is_error: true, session_id: "s" })); process.exit(1);`] }); assert.deepEqual(h.out("result.json").verdict.unseen, ["환불"]);
});
test("남은 것이 있어 다시 만들 때도, 예가 된 답은 남아 있다가 여쭙는다", () => {
  const x = course(); x.w.set({ issue: { ...x.w.hub.issue, body: WORK } });
  x.make(Array(6).fill(GOODS + write(".orch/done.json", JSON.stringify({ ...DONE, answers: { risk: true }, examples: [] })))); assert.equal(x.w.state.phase, "make");
  x.make(make(GOODS)); assert.equal(x.w.state.ask?.kind, "rise");   // 다음 AI는 그 답을 안 적음
});
test("만든 뒤에 명세를 고치시면, 어디서 이어 가든 옛 명세로 만든 것을 검수하거나 합치지 않고 다시 만든다", async () => {
  const edit = (x, from, to) => { const { issue } = x.w.hub, body = issue.body.replace(from, to); assert.notEqual(body, issue.body); x.w.set({ issue: { ...issue, body } }); };
  const again = (x, body) => { edit(x, ...body); return x; }, built = (o = {}) => { const x = course(); x.w.set({ issue: { ...x.w.hub.issue, body: WORK } }); x.make(make(GOODS)); x.w.turn(o); return x; };
  const sure = (x, why) => {   // 다시 만들 때 AI를 부르고, 새 코드라 검수도 다시 한다. 되돌리기 어려운 일이면 새 명세의 점검부터 한다
    const risk = x.w.hub.issue.body.includes("예, 돈"), ai = [...(risk ? [write(".orch/card-check.json", JSON.stringify({ unclear: null, missing: [] }))] : []), ...make(GOODS)];
    assert.deepEqual([x.w.state.phase, x.merged()], ["make", false], why);
    assert.equal(x.make(ai), ai.length, why); assert.equal(x.out.review, "true", why); x.review(); assert.notEqual(x.settle(), "make", why);
  };
  let x = again(built(), ["진하게", "다른 색으로"]); assert.equal(x.must(x.w.step("publish", { env: { PHASE: "check" } })).out.go, undefined); sure(x, "검수 앞에서 멈췄다 이어 감");
  x = built(); x.review(); x.w.turn({ phase: "settle" }); again(x, ["진하게", "다른 색으로"]); x.settle(); sure(x, "검수를 지나 합치기 앞에서 멈췄다 이어 감");
  x = built(); x.review(); x.w.turn({ phase: "settle" }); again(x, ["- 되돌리기 어려운 것: 아니오", "- 되돌리기 어려운 것: 예, 돈"]); x.settle(); sure(x, "네 답이 예로 바뀜"); assert.equal(x.w.state.ask.kind, "final");
  x = await course().agreed(); again(x, ["진하게", "다른 색으로"]); x.settle(); sure(x, "합쳐도 좋다는 답과 함께 명세를 고침");
  x = await course().agreed(); x.moveMain(); x.w.turn({ phase: "make" }); again(x, ["진하게", "다른 색으로"]); sure(x, "새 main에 맞추러 가는 사이에 고침");
  x = built(); x.review(); x.settle(); assert.equal(x.w.state.phase, "done"); const log = x.w.hub.log.length; x.w.turn({ phase: "settle" }); x.w.set({ issue: { ...x.w.hub.issue, state: "open" } }); again(x, ["진하게", "다른 색으로"]); assert.equal(x.settle(), "done"); assert.ok(!x.w.hub.log.slice(log).some((l) => /\/merge$| make$/.test(l)), "이미 합친 것을 다시 만들거나 합침");
  x = built({ spec: undefined }); x.review(); again(x, ["진하게", "다른 색으로"]); assert.equal(x.settle(), "done");   // 명세를 안 적어 둔 옛 상태는 전처럼
});
test("만들기 전 점검이 더한 예는 그 명세의 것이다: 명세를 고치시면 버리고 새 명세로 다시 점검한다", () => {
  const check = (t) => write(".orch/card-check.json", JSON.stringify({ unclear: null, missing: [t] })), limit = `console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: ${Math.round(Date.now() / 1000) + 3600} } })); process.exit(1);`;
  for (const end of [done, limit]) for (const edit of [true, false]) {   // 다 만든 뒤에, 그리고 만들다 끊긴 뒤에
    const x = course(), seen = path.join(x.w.dir, "said.txt"), say = `fs.appendFileSync(${JSON.stringify(seen)}, fs.readFileSync(0, "utf8"));`; x.w.turn({ more: undefined });
    assert.equal(x.make([check("옛 예"), GOODS + end]), 2); assert.deepEqual(x.w.state.more, ["옛 예"]);
    x.w.turn({ phase: "make", until: undefined, held: undefined, seen: undefined }); if (edit) x.w.set({ issue: { ...x.w.hub.issue, body: RISK.replace("진하게", "다른 색으로") } });
    assert.equal(x.must(x.w.step("prep")).out.precheck, String(edit)); assert.equal(x.make(edit ? [say + check("새 예"), say + GOODS + done] : [say + GOODS + done]), edit ? 2 : 1);
    assert.equal(fs.readFileSync(seen, "utf8").includes("옛 예"), !edit); assert.deepEqual(x.w.state.more, [edit ? "새 예" : "옛 예"]);
  }
});
/** 도중에 사람이 끼어드는 경우. 언제 끼어드셨든 다음 자리가 알아채고, 모르는 채로 합치지 않는다. */
function cut(o = {}) {
  const x = course(), { w } = x; let id = 900; w.set({ issue: { ...w.hub.issue, body: WORK }, ...o });
  return Object.assign(x, {
    tell: (t = "이름도 바꿔 주세요") => w.set({ comments: [...w.hub.comments, { id: id++, user: { login: "me" }, body: t, created_at: new Date().toISOString() }] }),
    edit(from, to) { const { issue } = w.hub, body = issue.body.replace(from, to); assert.notEqual(body, issue.body); w.set({ issue: { ...issue, body } }); },
    desk(labels) { if (labels) w.set({ labels }); if (w.state) w.turn({ sent: 1 }); x.must(w.step("desk")); return w.state.phase; },
    built: () => { x.make(make(GOODS)); x.review(); return x; }, asked: () => w.state.ask?.kind ?? w.state.phase,
    /** 누가 갈래에 커밋을 더함. file이 없으면 GitHub의 "Update branch"처럼 main을 합친다(부모가 둘인 커밋). */
    hand(file, text) {
      const d = fs.mkdtempSync(path.join(w.dir, "hand-")), g = (...a) => execFileSync("git", ["-c", "user.name=h", "-c", "user.email=h@h", ...a], { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      g("clone", "-q", "-b", "orch/card-1", path.join(w.dir, "origin"), ".");
      if (file) { fs.writeFileSync(path.join(d, file), text); g("commit", "-qam", "손"); } else g("merge", "-q", "--no-ff", "-m", "Merge", "origin/main");
      g("push", "-q");
    },
  });
}
const SAID = (x) => x.w.state.said ?? "", LIMIT = `console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: ${Math.round(Date.now() / 1000) + 3600} } })); process.exit(1);`;
test("댓글은 언제 다시든 다음 자리가 읽는다: 만든 뒤면 다시 만들고, 만들기 앞이면 AI가 보고 만든다", () => {
  let x = cut(); x.make(make(GOODS), () => x.tell()); assert.deepEqual([x.w.state.phase, x.out.review], ["make", undefined], "만드는 사이: 검수하지 않고 바로 다시 만든다");
  assert.equal(x.make(make(GOODS)), 1); assert.match(SAID(x), /이름도/); x.review(); assert.equal(x.settle(), "done", "읽은 말로는 한 번만 다시 만든다"); assert.equal(SAID(x).match(/이름도/g).length, 1);
  x = cut().built(); x.tell(); assert.equal(x.settle(), "make"); assert.ok(!x.merged());
  x = cut({ comments: [] }); x.tell(); assert.equal(x.desk(["orch:go"]), "make"); x.w.clear(); x.make(make(GOODS)); assert.match(SAID(x), /이름도/, "시작하기 전에 다신 것");
  x = cut(); x.make([GOODS + LIMIT]); x.tell(); x.w.turn({ until: 1 }); assert.equal(x.desk(), "make"); x.make(make(GOODS)); assert.match(SAID(x), /이름도/, "한도를 기다리는 사이");
  x = cut().built(); x.w.turn({ phase: "settle", seen: { ...x.w.state.seen, review: x.w.state.code } }); x.desk(["orch:run", "orch:human"]); x.tell(); assert.equal(x.desk(["orch:go"]), "settle"); x.w.clear(); assert.equal(x.settle(), "make", "멈춘 사이"); assert.ok(!x.merged());
  x = cut().built(); assert.equal(x.settle(), "done"); x.w.set({ issue: { ...x.w.hub.issue, state: "open" } }); x.tell(); x.w.git("origin", "branch", "-qD", "orch/card-1"); x.desk(["orch:go", "orch:done"]); assert.ok(!x.w.hub.labels.includes("orch:done")); x.w.clear(); x.make(make(put("1", "b + a"))); assert.match(SAID(x), /이름도/, "끝난 것을 다시 여심");
});
test("자동 검사를 기다리는 사이에 다신 댓글도 합치기 전에 읽는다", () => {
  const x = cut().built(); x.w.set({ late: { on: "ci\\.yml/runs", skip: 0, set: { say: [{ id: 950, user: { login: "me" }, body: "이름도 바꿔 주세요" }] } } });
  assert.equal(x.settle(), "make"); assert.ok(!x.merged()); assert.match(SAID(x), /이름도/); assert.equal(x.make(make(GOODS)), 1); x.review(); assert.equal(x.settle(), "done");
});
test("검수를 통과한 뒤 자동 검사를 기다리다 멈추거나 끊겨도 검수를 다시 하지 않고, 쓴 돈도 한 번만 센다", () => {
  for (const halted of [true, false]) {
    const x = cut().built(), { w } = x; w.leave("spent.json", { id: "7.1.review", cost: 1.5, tokens: 10, week: null });
    w.set({ slow: true, late: { on: "ci\\.yml/runs", skip: 0, set: { slow: false, labels: ["orch:run", "orch:human"] } } }); x.settle(); assert.ok(!x.merged()); assert.equal(w.state.cost, 1.5);
    if (halted) { x.desk(); assert.equal(x.desk(["orch:go"]), "check"); w.clear(); assert.equal(x.must(w.step("publish", { env: { PHASE: "check" } })).out.review, "false"); }
    else w.set({ labels: ["orch:run"] });   // 끊긴 그 자리만 다시 돌면 앞 자리가 남긴 것을 또 받는다
    assert.equal(x.settle(), "done"); assert.ok(x.merged()); assert.equal(w.state.cost, 1.5);
    w.leave("spent.json", { id: "7.1.review", cost: 1.5, tokens: 10, week: null }); w.turn({ phase: "settle" }); w.set({ issue: { ...w.hub.issue, state: "open" } }); assert.equal(x.settle(), "done"); assert.equal(w.state.cost, 1.5, "합친 뒤에 끊긴 것도");
  }
});
test("말씀과 명세가 다르면 나중 것이 맞다고 AI에게 말한다. 다시 연 작업도 같다", () => {
  const text = (x) => { const { card } = parseCard("카드", x.w.hub.issue.body); return [makePrompt(card, x.w.state), reviewPrompt(card, x.w.state, [1], { base: "x" })]; };
  const NEW = /사용자의 답 \(카드와 다르면 이 답이 맞다\)\n[^#]*이름도/, OLD = /카드와 다르면 카드가 맞다\)\n[^#]*이름도/;
  const both = (x, yes, no) => { for (const t of text(x)) { assert.match(t, yes); assert.doesNotMatch(t, no); } };
  const x = cut(); x.make(make(GOODS), () => x.tell()); both(x, NEW, OLD); x.make(make(GOODS)); both(x, NEW, OLD);
  x.edit("진하게", "다른 색으로"); x.review(); assert.equal(x.settle(), "make"); both(x, OLD, NEW);
  x.make(make(GOODS)); both(x, OLD, NEW); x.review(); assert.equal(x.settle(), "done");
  x.w.git("origin", "branch", "-qD", "orch/card-1"); x.w.set({ issue: { ...x.w.hub.issue, state: "open" } }); x.tell("글꼴도요"); x.desk(["orch:go", "orch:done"]); x.w.clear(); x.make(make(put("1", "b + a")));
  both(x, OLD, NEW); for (const t of text(x)) assert.match(t, /이 답이 맞다\)\n글꼴도요/);
});
test("도중에 고치신 명세도 처음 것과 똑같이 본다: 모양이 틀렸거나 먼저 여쭐 것이면 만들지 않고 여쭌다", () => {
  const broken = (x) => x.edit(/### 네 답[^]*?### 바꿀 곳/, "### 바꿀 곳"), store = (x) => x.edit("- 저장된 것: 아니오", "- 저장된 것: 예, 칸을 더함. 되돌리는 법: 칸을 지움");
  for (const [edit, kind] of [[broken, "card"], [store, "before"]]) {
    let x = cut(); x.make(make(GOODS), () => edit(x)); assert.equal(x.asked(), kind, "만드는 사이");
    x = cut().built(); edit(x); x.settle(); assert.equal(x.asked(), kind, "검수 뒤"); assert.ok(!x.merged());
    x = cut(); x.make([GOODS + LIMIT]); edit(x); x.w.turn({ until: 1 }); x.desk(); assert.equal(x.asked(), kind, "한도를 기다리는 사이");
  }
  const y = cut({ comments: [] }); store(y); y.desk(["orch:go"]); assert.equal(y.asked(), "before"); assert.equal(y.desk(["orch:go"]), "make");   // 승낙은 보신 되돌리는 법의 것이다
  y.make(make(GOODS), () => y.edit("진하게", "다른 색으로")); assert.equal(y.asked(), "make", "다른 것만 고치면 다시 안 여쭌다"); y.make(make(GOODS), () => y.edit("칸을 지움", "표를 지움")); assert.equal(y.asked(), "before");
  const x = cut().built(); x.edit("진하게", "다른 색으로"); x.w.set({ cut: true }); assert.equal(x.settle(), "make"); assert.ok(!x.w.hub.log.some((l) => l.includes("rerun")), "다시 만들 것이면 자동 검사를 기다리지 않는다");
});
test("큰 명세는 시작하지 않는다. 이미 낸 작업은 커져도 이어 가고, 멈췄다 다시 시작해도 그렇다", () => {
  const big = (x) => x.edit("### 지금 → 바뀐 뒤", `${Array.from({ length: 14 }, (_, i) => `- 사실 ${i}`).join("\n")}\n### 지금 → 바뀐 뒤`);
  let x = cut({ comments: [] }); big(x); for (let i = 0; i < 2; i++) { x.desk(["orch:go"]); assert.equal(x.asked(), "card", "안 줄이면 다시 불러도 시작하지 않는다"); }
  x = cut().built(); big(x); assert.equal(x.settle(), "make");
  x = cut().built(); big(x); x.w.turn({ phase: "make" }); x.desk(["orch:run", "orch:human"]); assert.equal(x.desk(["orch:go"]), "make"); assert.ok(!x.w.state.ask);
});
test("PR을 손으로 닫으시면 새 PR을 몰래 내지 않고 여쭌다. 이어 가라고 하시면 새로 낸다", () => {
  const posts = (x) => x.w.hub.log.filter((l) => l === "POST /pulls").length;
  for (const moved of [false, true]) {
    const x = cut().built(); x.w.set({ pull: { state: "closed", mergeable: false } }); if (moved) x.moveMain(); assert.equal(x.settle(), "make"); x.make([]); assert.equal(x.asked(), "stop"); assert.ok(!x.merged()); assert.equal(posts(x), 1);
    assert.equal(x.desk(["orch:go"]), "make"); x.w.clear(); assert.equal(x.make([]), 0); assert.equal(posts(x), 2); if (x.out.review === "true") x.review(); assert.equal(x.settle(), "done"); assert.ok(x.merged());
  }
});
test("갈래에 누가 더한 것은 AI가 보고 이어서 만든다. 앞서 만든 것도, 더한 것도 안 빠진다", () => {
  const two = (x) => { const f = path.join(x.w.dir, "two.txt"); assert.equal(x.make([`fs.writeFileSync(${JSON.stringify(f)}, fs.readFileSync("src/add.mjs", "utf8") + fs.readFileSync("app/globals.css", "utf8"));${done}`, done, done]) > 0, true); return fs.readFileSync(f, "utf8"); };
  let x = cut().built(); x.hand("app/globals.css", "/* 손 */"); assert.equal(x.settle(), "make", "main이 그대로여도 거절만 되풀이하지 않는다"); assert.ok(!x.merged());
  let seen = two(x); assert.ok(seen.includes("a + b") && seen.includes("손"), seen);
  x = cut().built(); x.moveMain(); x.hand(); x.w.turn({ phase: "make" }); seen = two(x); assert.ok(seen.includes("a + b") && seen.includes("새 일"), seen);
});
test("앞서 만든 갈래를 못 읽었으면 없는 것으로 보고 새로 만들지 않는다", () => {
  const w = world({ ...START, state: at({ sha: "x", code: "x" }) }), real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(w.dir, "bin", "git"), `#!/bin/sh\ncase " $* " in *" fetch "*|*" ls-remote "*) exit 128;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
  const r = w.step("make", { ai: make(GOODS) }); assert.deepEqual([r.ok, r.calls], [false, 0]);
});
test("자동 검사 기록의 비밀값은 실패한 시험의 이름에 들었든, 잘리는 자리에 걸렸든 댓글에 남지 않는다", () => {
  const phone = ["010", "1234", "5678"].join("-"), card = "4242".repeat(4);
  const w = world({ ...START, state: at({ phase: "settle", sha: "x", pr: 5, code: "x", seen: { review: "x" } }) });
  for (let pad = 1975; pad < 1992; pad += 4) {
    w.turn({ phase: "settle", track: {} }); w.set({ ci: { test: `2026-01-01T00:00:00Z FAILED tests/test_a.py::t[${phone}] - assert ${"가 ".repeat((pad - 55) / 2)}${card}` } });
    assert.ok(w.step("settle", { env: { PHASE: "settle" } }).ok); const text = w.hub.comments.map((c) => c.body).join("\n"); assert.ok(!text.includes(phone)); assert.ok(!text.includes("42424242"), String(pad));
  }
  const log = (n) => ({ test: Array.from({ length: n }, (_, i) => `2026-01-01T00:00:00Z FAILED tests/test_a.py::t${i}[010-1234-\x1b[31m5678\x1b[0m] - assert`).join("\n") });   // 글자색이 끼었거나, 가리고 나면 이름이 같아지는 시험   pii-allow
  for (const n of [5, 3, 1]) { w.turn({ phase: "settle", ...(n === 5 && { track: {} }) }); w.set({ ci: log(n) }); w.step("settle", { env: { PHASE: "settle" } }); assert.equal(w.state.phase, "make", `${n}개`); assert.ok(!w.hub.comments.some((c) => c.body.includes(phone))); }
});
/** 자리가 끝나는 모양(next.mjs의 ENDS)마다, 만들기와 검수가 같은 것을 남기고 같은 일이 일어나나. */
const rejected = `console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: ${Math.round(Date.now() / 1000) + 3600} } })); process.exit(1);`;
const STOPS = { limit: [rejected, 1, "", /사용량 한도/], login: [`console.log(JSON.stringify({ type: "result", is_error: true, session_id: "s", result: "OAuth token has expired" })); process.exit(1);`, 1, "ask", /Claude 로그인이 거절됐어요[^]*setup-token/],
  none: ["process.exit(1);", 2, "ask", /Claude 실행 실패/], parts: [null, 2, "ask", /부품\(npm\)을 깔지 못함/], lost: [null, 2, "ask", /결과를 못 남기고 끝남/] };
test("만들기와 검수는 막히면 똑같이 끝나고, 까닭을 똑같이 알린다", () => {
  for (const [what, [ai, times, asked, words]] of Object.entries(STOPS)) for (const seat of ["make", "review"]) {
    const check = seat === "review", w = world({ ...START, state: at(check ? { phase: "check", sha: "x", code: "x", pr: 5, done: DONE, lines: {}, answers: { do: true } } : {}) });
    for (let i = 0; i < times; i++) {
      w.clear();
      if (ai) { const r = w.step(seat, { ai: [ai, ai, ai] }); assert.ok(r.ok, r.text); assert.equal(w.out("result.json").end, what, `${seat} ${what}`); }
      if (what === "parts") w.leave("result.json", { end: "none", why: "부품(npm)을 깔지 못함" });
      const r = w.step(check ? "settle" : "publish", { env: { PHASE: check ? "check" : "make" } }); assert.ok(r.ok, r.text); assert.notEqual(r.out.go, "true");
    }
    assert.equal(w.state.phase, asked || (check ? "check" : "make"), `${seat} ${what}`); assert.equal(!!w.state.until, what === "limit");
    assert.match(asked ? w.hub.comments.at(-1).body : w.state.log.at(-1), words, `${seat} ${what}`);
    if (what === "login") assert.equal(w.state.ask.then, check ? "check" : "make");
  }
});
test("만드는 도중에 로그인이 거절되거나 한도가 차도, 그때까지 만든 것은 올려 둔다", () => {
  const shut = { auth: `console.log(JSON.stringify({ type: "result", is_error: true, session_id: "s", result: "OAuth token has expired" })); process.exit(1);`,
    until: `console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: ${Math.round(Date.now() / 1000) + 3600} } })); process.exit(1);` };
  for (const [why, end] of Object.entries(shut)) {
    const w = world(START); w.step("prep"); w.step("make", { ai: [write("src/add.mjs", GOOD) + end] });
    const r = w.step("publish", { env: { PHASE: "make" } });
    assert.ok(r.ok, r.text); assert.notEqual(r.out.go, "true"); assert.equal(w.file("orch/card-1", "src/add.mjs"), GOOD.trim());
    assert.deepEqual([w.state.phase, w.state.ask?.kind, !!w.state.until], why === "auth" ? ["ask", "stop", false] : ["make", undefined, true]);
  }
});
test("비밀값이 보인 줄은 그 줄만 가려 올리고, 덜 만든 채 끊겼어도 고치던 지적과 함께 다음에 만드는 AI에게 알린다", () => {
  const pem = (w) => `-----${w} RSA PRIVATE ${"KEY"}-----`, body = ["b0dyAAAA", "b0dyBBBB"], lines = [pem("BEGIN"), ...body, pem("END")], limit = `console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: ${Math.round(Date.now() / 1000) + 3600} } })); process.exit(1);`;
  for (const end of [limit, "", "late"]) {   // ""는 낼 것을 안 쓰고 끝내는 AI, late는 시간이 다 돼 꺼진 AI
    const w = world({ ...START, state: at({ round: 2, findings: [{ kind: "가", text: "검수가 돌려보낸 것" }] }) });
    w.step("make", { ai: [write("src/add.mjs", `${GOOD}/*\n${lines.join("\n")}\n*/\nexport const b = 2;\n`) + (end === "late" ? "" : end)] });
    if (end === "late") { const f = path.join(w.dir, "tmp/out/result.json"); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), end: "more" })); }
    const r = w.step("publish", { env: { PHASE: "make" } });
    assert.ok(r.ok, r.text); assert.equal(w.state.phase, "make"); assert.match(w.state.findings[0].text, /src\/add\.mjs 6번째 줄/); assert.equal(w.state.findings.at(-1).text, "검수가 돌려보낸 것");
    assert.equal(w.file("orch/card-1", "src/add.mjs"), `${GOOD}/*\n${Array(4).fill("(가림: 비밀값처럼 보임)").join("\n")}\n*/\nexport const b = 2;`);
    for (const text of [fs.readFileSync(path.join(w.dir, "tmp/out/work.patch"), "utf8"), JSON.stringify(w.hub)]) assert.ok(!body.some((b) => text.includes(b))); assert.equal(w.state.track?.gate, undefined);
  }
});
test("처음부터 끝까지 한 바퀴: 틀린 코드 → 검수가 돌려보냄 → 자동 검사를 끄고 고침 → 다시 검수 → 합침 → 배포 확인 → 끝", () => {
  const w = world(START), all = [], verdict = (findings) => write(".orch/verdict.json", JSON.stringify({ findings, notes: [] }));
  const phase = (name, o = {}) => { const r = w.step(name, { env: { PHASE: "make" }, ...o }); assert.ok(r.ok, `${name}: ${r.text}`); all.push(`${name}${r.calls ? ` ${r.calls}` : ""}`); return r; };
  const lap = (code, findings) => {
    w.clear(); phase("prep"); phase("make", { ai: [write("src/add.mjs", code) + write("test/add.test.mjs", "") + done] });
    assert.equal(phase("publish").out.review, "true"); phase("review", { ref: "orch/card-1", ai: [verdict(findings), verdict([])] }); phase("settle");
  };
  w.set({ slow: true }); lap(ADD.replace("a - b", "a * b"), FOUND.findings);
  assert.ok(w.hub.log.includes("POST /actions/runs/9/cancel")); assert.equal(w.hub.log.at(-1), "POST /actions/workflows/orch.yml/dispatches make"); assert.ok(!w.hub.log.some((l) => l.includes("/merge")));
  w.set({ slow: false, deploys: [{ id: 30, name: "deploy", path: "d.yml", status: "completed", conclusion: "success", created_at: "1" }] }); lap(GOOD, []);
  assert.deepEqual([w.state.phase, w.state.merged, w.state.fails.length, all.filter((x) => x === "review 2").length], ["done", "abc", 1, 2]); assert.match(w.hub.comments.at(-1).body, /끝났어요[^]*배포 초록: deploy[^]*돌아온 횟수 1번/);
});
