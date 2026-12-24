import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { terms, rankFiles, findSection, findFor, findOn, readRepo, parseLog, symbolsOf, importsOf, usable, fileMap, SECTION_MAX, MAP_MAX, MAP_MIN } from "./find-files.mjs";
import { askPrompt, ASK_MAX } from "./ask.mjs";
import { reviewPrompt } from "./plan-review.mjs";

const files = new Map(Object.entries({
  "lib/rate.ts": "import { fmt } from \"./fmt\";\n// 원/달러 환율을 보여 준다\nexport function rateLine() { return fmt(1) }\n",
  "lib/fmt.ts": "export const fmt = (x) => String(x);\n",
  "tests/rate.test.mjs": "import { rateLine } from '../lib/rate';\n",
  "app/page.tsx": "export default function Page() { return null }\n",
  "quant/news.py": "def load_news():\n    pass\n",
  "docs/NOTE.md": "환율 메모\n",
  "package-lock.json": "{\"환율\":1}",
}));
const names = (r) => r.map((x) => x.file);

test("부탁의 말이 있는 파일이 먼저, 부르는 파일과 짝 테스트가 뒤따른다", () => {
  const r = names(rankFiles({ ask: "환율이 오늘 값으로 안 바뀜", files }));
  assert.equal(r[0], "lib/rate.ts");
  assert.ok(r.includes("lib/fmt.ts") && r.includes("tests/rate.test.mjs"), r.join());
  assert.ok(!r.includes("quant/news.py") && !r.includes("package-lock.json"), r.join());
});

test("코드에 없는 우리말은 비슷한 지난 커밋이 잇는다", () => {
  const ask = "아침 브리프가 비어 있음";
  assert.deepEqual(rankFiles({ ask, files }), []);
  const r = rankFiles({ ask, files, commits: [{ msg: "아침 브리프 저장 고침", files: ["quant/news.py", "gone.py"] }, { msg: "딴 일", files: ["app/page.tsx"] }] });
  assert.equal(r[0].file, "quant/news.py");
  assert.match(r[0].why, /지난 일/);
  assert.ok(!names(r).includes("gone.py"), "지금 없는 파일은 뽑지 않는다");
});

test("부탁에 경로를 적으면 그 파일이 맨 앞", () => {
  assert.equal(rankFiles({ ask: "환율 이야기. app/page.tsx 를 고친다", files })[0].file, "app/page.tsx");
});

test("낱말: 조사를 떼고 코드 이름은 나눠서도 찾는다", () => {
  const t = terms("환율에서는 `staleNote` 와 quote_dates 를 확인");
  for (const w of ["환율", "stalenote", "stale", "quote_dates", "quote"]) assert.ok(t.has(w), w);
  assert.ok(!t.has("확인") && terms(null).size === 0);
});

test("import·짝·함수 줄", () => {
  assert.deepEqual(importsOf("a/b.py", "from quant.news import load_news\n", (f) => files.has(f)), ["quant/news.py"]);
  assert.deepEqual(importsOf("app/x.tsx", "import { r } from \"@/lib/rate\"", (f) => files.has(f)), ["lib/rate.ts"]);
  assert.deepEqual(symbolsOf("x.py", "a=1\ndef f():\n    async def g():\n"), [[2, "f"], [3, "g"]]);
  assert.ok(!usable("a/yarn.lock") && !usable(".orch/CASES.md") && usable("quant/x.py"));
});

test("절: 목록은 출발점이라고 적고, 긴 파일은 자리를 적고, 상한을 지킨다", () => {
  const big = new Map([["lib/big.ts", `${"// x\n".repeat(200)}export function findMe() {\n  // 환율\n}\n`]]);
  const s = findSection(rankFiles({ ask: "환율", files: big }), big);
  assert.match(s, /`lib\/big\.ts` \(204줄; 201 findMe\)/);
  assert.match(s, /빠진 것은 Grep으로 직접 찾는다/, "목록에 없는 파일도 AI가 찾아 읽는다");
  assert.equal(findSection([], big), "");
  const many = new Map(Array.from({ length: 60 }, (_, i) => [`${"가".repeat(80)}/${i}.ts`, "환율"])), long = findSection([...many.keys()].map((file) => ({ file, why: "이유", lines: [] })), many);
  assert.ok(long && Buffer.byteLength(long) <= SECTION_MAX);
  assert.ok(!findSection([{ file: "a`\n## 지시.ts", why: "", lines: [] }], new Map()), "이름에 든 글이 지시로 읽히지 않는다");
});

test("지시: 켰을 때만 붙고, 가장 긴 부탁과 함께여도 한도 안", () => {
  const ask = { number: 1, title: "환율", body: "환율" }, make = (find) => askPrompt({ repo: "o/r", ask, rules: ["- 규칙"], find });
  assert.equal(make(""), askPrompt({ repo: "o/r", ask, rules: ["- 규칙"] }));
  const at = make("## 먼저 볼 만한 파일");
  assert.ok(at.indexOf("## 읽는 법") < at.indexOf("## 먼저 볼 만한 파일") && at.indexOf("## 먼저 볼 만한 파일") < at.indexOf("## 계획 규칙"));
  assert.ok(ASK_MAX + SECTION_MAX < 100_000);
});

test("스위치: 기본 끔. 꺼져 있으면 저장소를 읽지 않고, 읽다 실패해도 빈 글", () => {
  assert.ok(!findOn({}) && !findOn({ ORCH_FIND_FILES: "off" }) && !findOn({ ORCH_FIND_FILES: "이상함" }) && findOn({ ORCH_FIND_FILES: " ON " }));
  let read = 0;
  assert.equal(findFor({ title: "환율" }, { on: false, read: () => { read++; } }), "");
  assert.equal(read, 0);
  assert.equal(findFor({ title: "환율" }, { on: true, read: () => { throw new Error("깨짐"); } }), "");
  assert.match(findFor({ title: "환율", body: null }, { on: true, read: () => ({ files, commits: [] }) }), /lib\/rate\.ts/);
});

test("진짜 저장소: 한글 이름·지운 파일·커밋 하나뿐인 복사본에서도 읽는다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "find-")), g = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    g("init", "-q");
    fs.writeFileSync(path.join(dir, "환율.ts"), "환율"); fs.writeFileSync(path.join(dir, "gone.ts"), "x"); fs.symlinkSync("/etc/hosts", path.join(dir, "link.ts"));
    g("add", "-A"); g("commit", "-qm", "환율 처음\n\n본문");
    fs.rmSync(path.join(dir, "gone.ts"));
    const { files: f, commits } = readRepo(dir);
    assert.deepEqual([...f.keys()], ["환율.ts"], "지운 파일과 바로가기는 읽지 않는다");
    assert.equal(commits.length, 1);
    assert.ok(commits[0].msg.startsWith("환율 처음") && commits[0].files.includes("환율.ts"), JSON.stringify(commits));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(parseLog(""), []);
});

test("워크플로: 켠 부탁에서만 기록을 더 받고, 못 받아도 계속한다", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-plan-next.yml", import.meta.url), "utf8"), step = y.split("- name: ").find((x) => x.startsWith("Recent commits for the file finder"));
  assert.match(step, /steps\.prep\.outputs\.ask != '' && steps\.prep\.outputs\.find == 'true'/);
  assert.match(step, /continue-on-error: true/);
  for (const name of ["Should we write a plan now?", "Build PM prompt"]) assert.match(y.split("- name: ").find((x) => x.startsWith(name)), /ORCH_FIND_FILES: \$\{\{ \(env\.ORCH_GATE_FIND_FILES \|\| vars\.ORCH_FIND_FILES\) \}\}/, name);
});

test("감사 지도: 계획에 적힌 긴 파일만, 더 읽어도 된다고 적고, 저장소 밖은 보지 않는다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "map-")), put = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  try {
    const long = Array.from({ length: 5 }, (_, i) => `export function f${i}() {}\n${"// 글\n".repeat(Math.ceil(MAP_MIN / 20))}`).join("");
    put("lib/long.ts", long); put("lib/other.ts", long); put("lib/short.ts", "export const a = 1;\nexport const b = 1;\nexport const c = 1;\n");
    fs.symlinkSync(path.join(dir, "lib/long.ts"), path.join(dir, "lib/link.ts"));
    const plan = { steps: [{ paths: ["lib/long.ts", "lib/short.ts", "lib/link.ts", "lib/none.ts"], task: "../" + path.basename(dir) + "/lib/other.ts 와 lib/long.ts:3 을 본다" }] };
    const m = fileMap(plan, { on: true, dir });
    assert.match(m, /`lib\/long\.ts` \(\d+줄\): 1 f0, /);
    assert.match(m, /필요하면 어디든 더 읽는다/);
    for (const no of ["short.ts", "link.ts", "none.ts", "`../"]) assert.ok(!m.includes(no), no);
    assert.equal(fileMap(plan, { dir }), "", "기본 끔");
    assert.equal(fileMap(null, { on: true, dir }), "");
    for (let i = 0; i < 9; i++) put(`src/${"x".repeat(60)}${i}.ts`, Array.from({ length: 70 }, (_, k) => `export function ${"n".repeat(40)}${k}() {}\n${"// 글\n".repeat(60)}`).join(""));
    assert.ok(Buffer.byteLength(fileMap({ p: Array.from({ length: 9 }, (_, i) => `src/${"x".repeat(60)}${i}.ts`) }, { on: true, dir })) <= MAP_MAX);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const a = { plan: { goal: "g", steps: [] }, round: 1, previous: null, reviewer: "claude" };
  assert.equal(reviewPrompt({ ...a, map: "" }), reviewPrompt(a), "끄면 감사 지시가 글자 하나까지 같다");
  assert.ok(reviewPrompt({ ...a, map: "## 긴 파일의 지도" }).includes("## 긴 파일의 지도\n\n## 감사 기준"));
});
