import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gate, git, lay, raise, restore } from "../gate.mjs";
import { changed, linked, runTests, tail } from "../tests.mjs";
import { say } from "../next.mjs";
import { parseCard } from "../card.mjs";
import { cardCheckPrompt, makePrompt, reviewPrompt } from "../prompts.mjs";
import { CHECKS, EXAMPLES, PROTECTED } from "../scope.mjs";
import { REVIEWS } from "../switches.mjs";
import { CARD } from "./fixture.mjs";
import { ADDED, RULES, hide, hideLines, scan, spots } from "../secrets.mjs";

const NO = { see: false, do: false, store: false, risk: false };
function repo() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "gate-"));
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), t); };
  git(["init", "-q", "-b", "main"], { cwd });
  put("package.json", '{"type":"module","scripts":{"test":"node --test \\"test/*.test.mjs\\""}}');
  put("src/add.mjs", "export const add = (a, b) => a + b;\n");
  put("src/other.mjs", "export const x = 1;\n");
  put("src/ui.css", "a { color: red }\n");
  put("README.md", "글\n");
  put("test/add.test.mjs", 'import test from "node:test"; import assert from "node:assert"; import { add } from "../src/add.mjs";\ntest("더하기", () => assert.equal(add(1, 2), 3));\n');
  put("test/other.test.mjs", 'import "../src/other.mjs";\n');
  git(["add", "-A"], { cwd }); git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "1"], { cwd });
  return { cwd, put, base: git(["rev-parse", "HEAD"], { cwd }).trim() };
}
const card = (paths, answers) => ({ paths, answers: { ...NO, ...answers }, examples: [{ kind: "바뀜" }] });
const ex = (kind) => ({ kind, example: "e", input: "1", result: "2" });
const DONE = { examples: [ex("바뀜"), ex("다른 곳"), ex("없을 때")] };
const go = (r, c, done = DONE, o) => { const g = gate({ card: c, answers: c.answers, done, base: r.base, cwd: r.cwd, ...o }); return { ...g, problems: g.problems.map(say) }; };

test("카드대로 만든 일은 지나간다", () => {
  const r = repo(); r.put("src/add.mjs", "export const add = (a, b) => Number(a) + b;\n");
  const g = go(r, card(["src/add.mjs"], { do: true }));
  assert.deepEqual([g.problems, g.outside, g.stop], [[], [], null]);
});
test("이어진 테스트만 돌리고, 실패하면 돌려준다", () => {
  const r = repo(); r.put("src/add.mjs", "export const add = (a, b) => a - b;\n");
  assert.deepEqual(linked(["src/add.mjs"], r.cwd), ["test/add.test.mjs"]);
  assert.match(go(r, card(["src/add.mjs"], { do: true })).problems.join(), /테스트 실패: /);
});
test("이어진 시험은 그 코드를 부르거나 읽는 것뿐: 이름만 같은 낱말은 아니고, 시험 도우미를 바꾸면 그것을 쓰는 시험도", () => {
  const r = repo();
  r.put("tests/test_a.py", "from lab.track import run as TR\n"); r.put("tests/test_b.py", "# run it\nx = {'run': 1}\nsubprocess.run(x)\n"); r.put("tests/test_c.py", "p = 'lab/track/run.py'\n");
  r.put("tests/test_d.py", "from lab.track import (book,\n  run)\n"); r.put("tests/test_e.py", "import helper\n"); r.put("tests/helper.py", "y = 1\n"); r.put("test/card.test.ts", 'import { a } from "./card";\n');
  assert.deepEqual(linked(["lab/track/run.py"], r.cwd), ["tests/test_a.py", "tests/test_c.py", "tests/test_d.py"]);
  assert.deepEqual([linked(["lab/track/__init__.py"], r.cwd), linked(["run.py"], r.cwd)], [["tests/test_a.py", "tests/test_c.py", "tests/test_d.py"], []]);   // 폴더의 __init__.py는 그 폴더 이름으로 부른다
  assert.deepEqual([linked(["tests/helper.py"], r.cwd), linked(["test/card.ts"], r.cwd)], [["tests/test_e.py"], ["test/card.test.ts"]]);
});
test("카드 밖 파일·메모·보호된 곳은 걸러 되돌린다. 까닭을 적은 코드는 둔다", () => {
  const r = repo(); r.put("src/add.mjs", "export const add = (a, b) => b + a;\n"); r.put("src/other.mjs", "export const x = 2;\n"); r.put("README.md", "새 글\n"); r.put(".github/workflows/x.yml", "a\n"); r.put("new.txt", "a");
  const done = { ...DONE, extra: [{ path: "src/other.mjs", why: "같이 써서" }, { path: "README.md", why: "메모" }, { path: ".github/workflows/x.yml", why: "필요" }] };
  const g = go(r, card(["src/add.mjs"], { do: true }), done);
  assert.deepEqual(g.outside.sort(), [".github/workflows/x.yml", "README.md", "new.txt"]);
  const here = process.cwd(); process.chdir(r.cwd); restore(r.base, g.outside); process.chdir(here);   // 엔진이 부르는 그대로
  assert.deepEqual(git(["diff", "--cached", "--name-only", r.base], { cwd: r.cwd }).trim().split("\n"), ["src/add.mjs", "src/other.mjs"]);
  assert.equal(fs.readFileSync(path.join(r.cwd, "README.md"), "utf8"), "글\n");
  assert.ok(!fs.existsSync(path.join(r.cwd, "new.txt")));
});
test("돌려 본 결과가 없으면 돌려준다", () => {
  const r = repo(); r.put("src/add.mjs", "export const add = (a, b) => b + a;\n"); const c = card(["src/add.mjs"], { do: true });
  assert.match(go(r, c, null).problems.join(), /done\.json/);
  assert.match(go(r, c, { examples: [{ ...ex("바뀜"), result: " " }] }).problems.join(), /결과가 빈 것/);
  assert.match(go(r, c, { examples: [ex("바뀜"), ex("다른 곳")] }).problems.join(), /없을 때/);
  assert.deepEqual(go(r, card(["src/add.mjs"], {}), { examples: [ex("바뀜"), ex("다른 곳")] }).problems, []);
});
test("새 테스트는 정한 수까지만", () => {
  const r = repo(); r.put("src/add.mjs", "export const add = (a, b) => b + a;\n");
  r.put("test/new.test.mjs", 'import test from "node:test";\n' + Array.from({ length: 7 }, (_, i) => `test("${i}", () => {});\n`).join(""));
  assert.match(go(r, card(["src/add.mjs"], { do: true })).problems.join(), /새 테스트가 7개/);
  assert.match(go(r, card(["src/add.mjs"], {})).problems.join(), /카드에 없는 파일/);
});
test("저장 모양이 바뀌면 여쭌다", () => {
  const r = repo(); r.put("db/migrations/2.sql", "alter table a add b int;\n");
  const g = go(r, card(["db/migrations/2.sql"], { do: true }));
  assert.match(g.stop, /저장된 것의 모양/); assert.equal(g.answers.store, true);
  assert.equal(go(r, card(["db/migrations/2.sql"], { do: true, store: true })).stop, null);
});
test("보이는 것만이라던 일이 겉만 바뀐 게 아니면 검수로 보낸다", () => {
  const r = repo(); r.put("src/ui.css", "a { color: blue }\n"); const c = card(["src/ui.css", "src/add.mjs"], { see: true });
  const only = { examples: [ex("바뀜"), ex("다른 곳")] };
  assert.equal(go(r, c, only).answers.do, false);
  r.put("src/add.mjs", "export const add = (a, b) => b + a;\n");
  assert.equal(go(r, c, only).answers.do, true);
});
test("시험이 코드를 다시 쓰면, 겉만 바뀌었는지는 다시 쓴 뒤의 것으로 본다", () => {
  const r = repo(); r.put("test/ui.test.mjs", 'import fs from "node:fs"; fs.readFileSync("src/ui.css"); fs.writeFileSync("src/add.mjs", "export const add = () => 0;\\n");\n');
  r.base = git(["add", "-A"], r) || git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "2"], r) || git(["rev-parse", "HEAD"], r).trim(); r.put("src/ui.css", "a { color: blue }\n");
  assert.equal(go(r, card(["src/ui.css", "src/add.mjs"], { see: true }), { examples: [ex("바뀜"), ex("다른 곳")] }).answers.do, true);
});
test("시험이 카드 밖에 남긴 파일은 AI에게 돌려주지 않고 되돌리기만 한다", () => {
  const r = repo(); r.put("test/add.test.mjs", 'import fs from "node:fs"; import { add } from "../src/add.mjs"; add(1, 2); fs.writeFileSync("report.txt", "1");\n');
  r.base = git(["add", "-A"], r) || git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "2"], r) || git(["rev-parse", "HEAD"], r).trim(); r.put("src/add.mjs", "export const add = (a, b) => b + a;\n");
  const g = go(r, card(["src/add.mjs"], { do: true })); assert.deepEqual([g.problems, g.outside], [[], ["report.txt"]]);
});
test("카드 밖 파일만 바꾼 것은 바뀐 것이 없는 것이다", () => {
  const r = repo(); r.put("src/other.mjs", "export const x = 2;\n");
  assert.match(go(r, card(["src/add.mjs"], { do: true })).problems.join("\n"), /바뀐 파일이 없어요/);
});
test("만드는 AI는 네 답을 예로만 바꾼다", () => {
  const r = repo(); r.put("src/add.mjs", "export const add = (a, b) => b + a;\n");
  const g = go(r, card(["src/add.mjs"], { do: true }), { ...DONE, answers: { see: true, do: false, risk: true } });
  assert.deepEqual([g.answers.see, g.answers.do], [true, true]); assert.match(g.stop, /되돌리기 어려운 것/);
  assert.match(go(r, { ...card(["src/add.mjs"], { do: true }), answers: { ...NO, do: true, risk: true } }, DONE, { agreed: { ...NO, do: true } }).stop, /되돌리기 어려운 것/);   // 앞서 예가 됐지만 아직 안 여쭌 답
});
test("도중에 카드를 고쳐 네 답이 안 읽히면, 모르는 것은 예로 본다", () => {
  assert.deepEqual([raise({}), raise({ ...NO, store: undefined }, { answers: { see: true } })], [{ see: true, do: true, store: true, risk: true }, { ...NO, see: true, store: true }]);
});
test("카드의 예는 수로 센다: 이름을 달리 적었다고 되돌리지 않고, 빠지면 되돌린다", () => {
  const r = repo(); r.put("src/add.mjs", "export const add = (a, b) => b + a;\n");
  const c = { ...card(["src/add.mjs"], { do: true }), examples: [{ kind: "바뀜" }, { kind: "바뀜" }, { kind: "없을 때" }] }, told = (...k) => go(r, c, { examples: k.map(ex) }).problems;
  assert.deepEqual(told("바뀜", "없을 때", "다른 곳"), []); assert.match(told("없을 때", "다른 곳")[0], /예 3개를.*지금 2개/);
});
test("만들기, 검수, 명세 점검은 같은 기준을 한 번씩 받고, 시킨 것과 거르는 것이 같다", () => {
  const { card: c } = parseCard("[카드] 시험", CARD), s = { answers: { ...NO, do: true } }, all = Object.keys(CHECKS).map(Number), count = (t, x) => t.split(x).length - 1;
  const make = makePrompt(c, s), texts = [make, cardCheckPrompt(c, s), ...Object.values(REVIEWS).flat().map((l) => reviewPrompt(c, s, l, { base: "a" }))];
  for (const t of texts) for (const k of all) assert.equal(count(t, CHECKS[k].how), 1, `${k}: ${t.slice(0, 40)}`);
  for (const [who, l] of Object.entries(REVIEWS)) assert.deepEqual(l.flat().sort(), all, `${who}: 아무도 안 보는 것이 있음`);
  const r = repo(); r.put("src/add.mjs", "export const add = (a, b) => b + a;\n"); r.put("x.txt", "a");
  const told = go(r, card(["src/add.mjs"], { do: true }), { examples: [ex("바뀜")] }).problems.join("\n");   // 빠뜨리면 만들 때 들은 말 그대로 돌려받는다
  for (const t of [make, told]) for (const w of [EXAMPLES["없을 때"].what, EXAMPLES["다른 곳"].what, ...PROTECTED]) assert.ok(t.includes(w), w);
});
test("카드와 실제가 다르면 멈춘다", () => { const r = repo(); assert.equal(go(r, card(["src/add.mjs"], { do: true }), { stop: "지금 값이 달라요" }).stop, "지금 값이 달라요"); });
test("물으며 멈춰도 카드 밖 파일은 되돌린다", () => {
  const r = repo(); r.put(".github/workflows/x.yml", "a\n"); r.put("src/add.mjs", "export const add = 1;\n");
  assert.deepEqual(go(r, card(["src/add.mjs"], { do: true }), { stop: "물음", extra: [{ path: ".github/workflows/x.yml", why: "필요" }] }).outside, [".github/workflows/x.yml"]);
});
test("이름이 한글인 시험도 이어진 시험으로 돌린다", () => {
  const r = repo(); r.put("test/더하기.test.mjs", 'import "../src/add.mjs";\n'); assert.ok(linked(["src/add.mjs"], r.cwd).includes("test/더하기.test.mjs"));
});
test("바이너리로 보이거나 차이를 안 보이게 해 둔 파일의 비밀값도 찾고, 숫자로 적은 것도 가린다", () => {
  const r = repo(), key = "ghp_" + "a".repeat(36); r.put("b.dat", `\0\0\n${key}\n`); r.put("c.txt", `${key}\n`); r.put(".gitattributes", "c.txt -diff\n"); git(["add", "-A"], { cwd: r.cwd });
  assert.deepEqual(scan(git([...ADDED, "--cached", r.base], { cwd: r.cwd })).map((h) => h.file), ["b.dat", "c.txt"]);
  const o = { phone: Number("10" + "12345678"), card: Number("4111" + "111111111111"), t0: 1767312000000, usd: 1.25 }, h = hide(o);
  assert.match(h.card, /가림/); assert.deepEqual([h.t0, h.usd], [o.t0, o.usd]);
  let sum = 0; const costs = [2.4306570000000005, ...Array.from({ length: 50_000 }, (_, i) => (sum = (sum + ((i * 7919) % 99991) / 1e6) % 80))];   // 더해 온 비용: 점 뒤가 카드번호 모양이어도 숫자로 남아야 상한을 잰다
  assert.ok(costs.some((c) => /\.[2-9]\d{15}$/.test(c))); assert.deepEqual(hide(costs), costs); assert.equal(hide(`비용 ${costs[0]}달러`), `비용 ${costs[0]}달러`);
});
test("비밀값과 개인정보를 찾고, 값은 돌려주지 않는다", () => {
  const d = (l) => `+++ b/a.js\n@@ -0,0 +5 @@\n+${l}`;
  for (const [l, name] of [["const k = 'ghp_" + "a".repeat(36) + "'", "비밀 열쇠"], ["-----BEGIN RSA PRIVATE KEY-----", "비밀 열쇠"], ["전화 010-1234-5678", "휴대폰 번호"], ["postgres://u:s3cretpass@db.host/x", "비밀번호가 든 주소"], ["합계 1,250,000원", "금액(원)"]])   // pii-allow
    assert.deepEqual(scan(d(l)), [{ file: "a.js", line: 5, name }], l);
  for (const l of ["전화 010-1234-5678 // pii-allow", "const a = 1", "9,000원", "0000000000000090", "postgres://postgres:postgres@localhost/x"]) assert.deepEqual(scan(d(l)), [], l);
});
test("긴 기록에서 실패한 곳만 뽑는다", () => assert.match(tail(["ok 1", ...Array(50).fill("줄"), "not ok 2 - 더하기", "  expected: 3"].join("\n")), /^줄\nnot ok 2[\s\S]*expected: 3$/));
test("npm 부품을 미리 안 깐 자리에서 node 시험을 돌릴 때는 먼저 깐다. 파이썬 시험만 돌리면 안 깐다", () => {
  const r = repo(), run = () => runTests(["test/a.test.mjs"], r.cwd, 1), had = () => fs.existsSync(path.join(r.cwd, "node_modules"));
  r.put("package.json", '{"type":"module","scripts":{"test":"node --test test/*.test.mjs && python3 -m pytest tests"},"dependencies":{"b":"file:b"}}'); r.put("b/package.json", '{"name":"b","version":"1.0.0","type":"module","exports":"./i.js"}'); r.put("b/i.js", "export default 1;");
  r.put("package-lock.json", '{"lockfileVersion":3,"requires":true,"packages":{"":{"dependencies":{"b":"file:b"}},"b":{"version":"1.0.0"},"node_modules/b":{"resolved":"b","link":true}}}');
  r.put("tests/test_a.py", "def test_a():\n    pass\n"); runTests(["tests/test_a.py"], r.cwd, 1); assert.equal(had(), false);
  r.put("test/a.test.mjs", 'import "b"; import test from "node:test"; test("a", () => {});'); assert.deepEqual([run().failed, had()], [[], true]);
});
test("만드는 AI가 통과시킨 시험은 코드가 그대로면 프로그램 확인이 또 돌리지 않는다(나눠 돌렸어도). 코드나 시험이 바뀌거나, 실패하거나, 시간이 다 됐으면 다시 돌린다", () => {
  const r = repo(), log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ran-")), "n"), ran = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").length : 0);
  const body = (ok, wait = 0) => `import fs from "node:fs"; import test from "node:test"; import "../src/add.mjs";\ntest("세기", async () => { fs.appendFileSync(${JSON.stringify(log)}, "1"); await new Promise((d) => setTimeout(d, ${wait})); if (!${ok}) throw new Error("안 됨"); });\n`;
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: r.cwd });
  const ai = () => spawnSync("node", [fileURLToPath(new URL("../tests.mjs", import.meta.url))], { cwd: r.cwd, encoding: "utf8" }), check = () => go(r, card(["src/add.mjs"], { do: true })).problems;
  r.put("src/add.mjs", "export const add = (a, b) => Number(a) + b;\n"); r.put("test/add.test.mjs", body(true)); r.put(".orch/mine.mjs", "add.mjs 확인 1");
  assert.equal(ai().status, 0); r.put(".orch/done.json", "{}"); assert.deepEqual([check(), ran()], [[], 1]);
  r.put("test/b.test.mjs", body(true)); runTests(["test/add.test.mjs"], r.cwd); runTests(["test/b.test.mjs"], r.cwd); assert.deepEqual([runTests(["test/add.test.mjs", "test/b.test.mjs"], r.cwd), ran()], [{ failed: [], open: [] }, 3]); fs.rmSync(path.join(r.cwd, "test/b.test.mjs")); fs.writeFileSync(log, "1");
  r.put("src/other.mjs", "export const x = 2;\n"); runTests(["test/add.test.mjs"], r.cwd); assert.equal(ran(), 2);   // 시험이 안 부르는 파일이어도 코드가 바뀌면 다시
  r.put("test/add.test.mjs", body(false)); for (const n of [3, 4]) { assert.match(runTests(["test/add.test.mjs"], r.cwd).failed[0], /세기/); assert.equal(ran(), n); }
  r.put("test/add.test.mjs", body(true, 9000)); for (const n of [5, 6]) { assert.deepEqual(runTests(["test/add.test.mjs"], r.cwd, 0.05).open, ["test/add.test.mjs"]); assert.equal(ran(), n); }
});
test("npm test가 돌리는 테스트만 돌린다", () => {
  const r = repo(); r.put("test/db/add.test.mjs", 'import "../../src/add.mjs"; throw new Error("DB 없음");\n');
  r.put("package.json", '{"type":"module","scripts":{"test":"npm run test:node && pytest","test:node":"node --test test/*.test.mjs"}}');
  git(["add", "-A"], { cwd: r.cwd }); git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "2"], { cwd: r.cwd }); r.base = git(["rev-parse", "HEAD"], { cwd: r.cwd }).trim();
  r.put("src/add.mjs", "export const add = (a, b) => b + a;\n"); const c = card(["src/add.mjs"], { do: true });
  assert.deepEqual(go(r, c).problems, []);
  r.put("src/add.mjs", "export const add = (a, b) => a - b;\n"); assert.match(go(r, c).problems.join(), /테스트 실패: /);
});
test("결과 글에 비밀값처럼 보이는 것이 있으면 그 글만 가리고 나머지는 남긴다", () => {
  const done = { summary: "가짜 돈 1,250,000원으로 돌림", stop: null, examples: [{ kind: "바뀜", input: "5일", result: "-----BEGIN RSA PRIVATE KEY-----\nabc" }] };   // pii-allow
  for (const [text, want] of [["a\n-----BEGIN RSA PRIVATE KEY-----\nb1\nb2\n-----END RSA PRIVATE KEY-----\nc", "a,,,,,c"], ["a\n-----BEGIN PRIVATE KEY-----\nb1\nb2", "a,,,"], ['a\nk = "-----BEGIN PRIVATE KEY-----\\nb1\\n-----END PRIVATE KEY-----"\nc', "a,,c"]])   // pii-allow
    assert.equal(hideLines(text, [2]).split("\n").map((l) => (l.startsWith("(가림") ? "" : l)).join(), want);
  const h = hide(done);
  assert.deepEqual(Object.keys(hide({ [["010", "1234", "5678"].join("-")]: 1, 이름: 2 })), ["(가림: 휴대폰 번호처럼 보임)", "이름"]);
  assert.ok(!JSON.stringify(h).includes("1,250,000") && !JSON.stringify(h).includes("abc")); assert.match(h.summary, /^가짜 돈 \(가림[^)]*\(원\)처럼 보임\) 돌림$/);
  for (const k of [`ghp_${"a".repeat(40)}.tail`, `eyJ${"a".repeat(30)}.${"b".repeat(30)}.${"c".repeat(30)}`, "4111-1111-1111-1111"]) assert.match(hide(`앞 "${k}" 뒤`), /^앞 \(가림: [^)]*\) 뒤$/);   // pii-allow
  assert.equal(hide("번호 1234567890123456, 9,000원"), "번호 1234567890123456, 9,000원");
  assert.deepEqual([h.stop, h.examples[0].kind, h.examples[0].input], [null, "바뀜", "5일"]);
});
test("가린 글을 다시 훑으면 아무것도 안 걸리고, 걸렸던 값은 남지 않는다: 어느 값이 어떻게 붙어 있어도", () => {
  const caught = ["4111-1111-1111-1111", "4111111111111111", "010-1234-5678", "900101-1234567", "15,000원", `eyJ${"a".repeat(30)}.${"b".repeat(30)}`, `ghp_${"a".repeat(36)}`, "-----BEGIN PRIVATE KEY-----\nb1\n-----END PRIVATE KEY-----", "postgres://u:s3cretpass@db.host/x"], plain = ["9,000원", "1234567890123456", "값"];   // pii-allow
  assert.deepEqual(new Set(caught.flatMap((v) => spots(v).map((s) => s.name))), new Set(RULES.map(([name]) => name)));   // 규칙마다 하나는 있다
  const all = [...caught, ...plain];
  for (const a of all) for (const b of all) for (const c of all) for (const gap of ["", "→", ",", " ", "\n", '","']) {
    const text = [a, b, c].join(gap), out = hide(text);
    assert.deepEqual([spots(out), spots(text).filter((s) => out.includes(text.slice(s.from, s.to)))], [[], []], text);
  }
  const phone = ["010", "1234", "5678"].join(""), sha = `${"a".repeat(20)}${phone}${"b".repeat(9)}`;   // 커밋 번호 안의 숫자는 번호가 아니다. 가리면 다음 자리가 그 커밋을 못 찾는다
  assert.equal(hide(sha), sha); assert.deepEqual(hide({ base: sha }), { base: sha });
  for (const x of [`tel%3A${phone}`, `${sha}c`, `abc${phone}`, `${sha} ${phone}`]) assert.match(hide(x), /가림: 휴대폰/, x);
  assert.equal(hide("값 9,000원 → 15,000원으로"), "값 9,000원 → (가림: 금액(원)처럼 보임)");   // pii-allow
});
test("구조 그림이 있는 저장소: 바뀐 값은 그림에 저절로 들어가고, 설명 없는 새 규칙은 돌려준다", () => {
  const r = repo(), figure = { sections: [{ types: [], steps: [{ id: "a", name: "{DAYS}일", sub: "", by: "", sheet: [] }] }], common: [] };
  r.put("src/add.mjs", "export const DAYS = 3;\n"); r.put("docs/figure-source.json", JSON.stringify({ figure, code: { numbers: ["src/*.mjs"] }, rules: {} }));
  const c = card(["src/add.mjs"], { do: true }), g = go(r, c, DONE, { tests: false });
  assert.deepEqual([g.problems, g.outside, changed(r.base, r.cwd)], [[], [], ["docs/figure-source.json", "docs/figure.json", "src/add.mjs"]]);
  r.put("src/add.mjs", "export const DAYS = 3;\nexport const TRIES = 2;\n");
  assert.match(go(r, c).problems.join(), /TRIES.*설명이 없어요/);
});
test("구조 그림이 main과 겹치면 합친 코드에서 다시 만든다. 사람이 쓴 글이 겹친 것만 남긴다", () => {
  const r = repo(), at = { cwd: r.cwd }, texts = (a, b) => JSON.stringify({ figure: { sections: [{ types: [], steps: [{ id: "a", name: a, sub: b, by: "", sheet: [] }] }], common: [] }, code: { numbers: ["src/*.mjs"] }, rules: {} }, null, 1);
  const commit = (files) => { for (const [f, t] of Object.entries(files)) r.put(f, t); gate({ card: card([], {}), answers: NO, done: DONE, base: "HEAD", cwd: r.cwd, tests: false }); git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"], at); return git(["rev-parse", "HEAD"], at).trim(); };
  const start = commit({ "src/add.mjs": "export const DAYS = 3;\n", "src/other.mjs": "export const TRIES = 2;\n", "docs/figure-source.json": texts("{DAYS}일 · {TRIES}번", "") });
  const mine = commit({ "src/add.mjs": "export const DAYS = 5;\n" }), wrote = commit({ "docs/figure-source.json": texts("{DAYS}일, {TRIES}번", "") });
  git(["checkout", "-q", start], at); const main = commit({ "src/other.mjs": "export const TRIES = 4;\n" });
  assert.deepEqual(lay(mine, r.cwd), []);
  assert.match(fs.readFileSync(path.join(r.cwd, "docs/figure.json"), "utf8"), /5일 · 4번/);
  assert.match(git(["diff", "--cached", "--name-only"], at), /docs\/figure\.json/);
  git(["reset", "-q", "--hard", main], at); commit({ "docs/figure-source.json": texts("{DAYS}일 / {TRIES}번", "") });
  assert.ok(lay(wrote, r.cwd).includes("docs/figure-source.json"));
});
test("보이는 것이 바뀌는 일은 바뀐 화면마다 찍히는 사진 이름을 적어야 지나간다", () => {
  const r = repo(); r.put("src/ui.css", "a { color: blue }\n"); const c = card(["src/ui.css"], { see: true });
  const told = (places) => go(r, c, { ...DONE, places }).problems.filter((p) => p.includes("places에"));
  for (const places of [undefined, [], ["첫 화면"], [{ screen: "첫 화면" }]]) assert.equal(told(places).length, 1);
  assert.deepEqual(told([{ screen: "첫 화면", shot: "home-390.png" }]), []);
});
