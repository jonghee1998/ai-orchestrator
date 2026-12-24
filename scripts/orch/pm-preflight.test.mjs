import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { cmpVersion, topPatchVersion, versionClashes } from "./changes.mjs";
import { appendsAtEnd, shownLines, testsReferencing, isTestFile, isNodeTest, preflightLine, hasPreflightLine, preflightPassed, runPreflight, LINE_PREFIX, orchWorkFiles, TS_BUILD_DIR, strayVersions, selfReviewPrompt } from "./pm-preflight.mjs";

test("2.106.0 pm-preflight 버전 비교·패치노트 맨 위 버전", () => {
  assert.ok(cmpVersion("2.106.0", "2.104.11") > 0);
  assert.ok(cmpVersion("2.104.2", "2.104.2") === 0);
  assert.ok(cmpVersion("2.9.0", "2.10.0") < 0, "자리마다 숫자로");
  assert.ok(Number.isNaN(cmpVersion("x", "1.0.0")));
  const notes = `export type PatchNote = { version: string };\nexport const PATCH_NOTES: PatchNote[] = [\n  { version: "2.106.0", date: "2026-12-18" },\n  { version: "2.105.0" },\n];`;
  assert.equal(topPatchVersion(notes), "2.106.0", "타입 선언의 version: string은 건너뜀");
  assert.equal(topPatchVersion("없음"), null);
});

test("2.106.0 pm-preflight 바뀐 파일을 읽는 테스트 찾기(퀀트 #538: 바꾼 ci.yml을 읽는 기존 테스트를 안 돌림)", () => {
  const src = {
    "scripts/ci-speed.test.mjs": 'const y = fs.readFileSync(".github/workflows/ci.yml", "utf8");',
    "scripts/orch/core.test.mjs": 'import * as C from "./core.mjs";',
    "src/lib/x.test.ts": 'import { a } from "./index";',
    "tests/test_checks.py": '(ROOT / "docs" / "PM_HANDOFF.md").read_text()',
    "scripts/other.test.mjs": "nothing here",
  };
  const files = [...Object.keys(src), ".github/workflows/ci.yml", "scripts/orch/core.mjs", "src/lib/index.ts", "docs/PM_HANDOFF.md"];
  const read = (f) => src[f];
  assert.deepEqual(testsReferencing([".github/workflows/ci.yml"], files, read), ["scripts/ci-speed.test.mjs"]);
  assert.deepEqual(testsReferencing(["scripts/orch/core.mjs"], files, read), ["scripts/orch/core.test.mjs"], "같은 폴더 import는 이름으로");
  assert.deepEqual(testsReferencing(["src/lib/index.ts"], files, read), [], "흔한 짧은 이름(index.ts)은 경로로만");
  assert.deepEqual(testsReferencing(["docs/PM_HANDOFF.md"], files, read), ["tests/test_checks.py"], "PM_HANDOFF.md 이름");
  assert.deepEqual(testsReferencing(["scripts/other.test.mjs"], files, read), ["scripts/other.test.mjs"], "바뀐 테스트 자신");
  assert.ok(isTestFile("tests/test_a.py") && isTestFile("a/b.test.ts") && !isTestFile("scripts/orch/core.mjs"));
  assert.ok(isNodeTest("a.test.mjs") && !isNodeTest("a.test.ts") && !isNodeTest("tests/test_a.py"));
});

test("2.106.0 pm-preflight 한 줄 결과와 본문 확인(pm-merge 경고용)", () => {
  const line = preflightLine({ ok: true, parts: ["doc-sync 통과", "변경 기록 2.196.0"], base: "origin/main", head: "abc1234" });
  assert.equal(line, "pm-preflight: ✅ doc-sync 통과 · 변경 기록 2.196.0 (기준 origin/main, 커밋 abc1234)");
  assert.ok(hasPreflightLine(`## 요약\n\n${line}\n\n## 재발 방지`));
  assert.ok(hasPreflightLine("- `pm-preflight: ❌ doc-sync`"), "목록·코드 표시 안도 인정");
  assert.ok(!hasPreflightLine("## 요약\n프리플라이트는 나중에"));
  assert.ok(!hasPreflightLine(""));
  // 2.239.0: 통과한 줄이고 지금 커밋 것일 때만 — CI를 안 기다리고 검수를 시작하는 조건
  const sha = "a1b2c3d4".padEnd(40, "0"), at = (c) => preflightLine({ ok: true, parts: ["doc-sync"], base: "origin/main", head: c });
  assert.ok(preflightPassed(`## 요약\n\n${at("a1b2c3d4")}\n`, sha) && preflightPassed("- `pm-preflight: ✅ x (기준 m, 커밋 a1b2c3d)`", sha));
  assert.ok(preflightPassed(`${at("b1b2c3d4")}\n${at("a1b2c3d4")}`, sha), "옛 줄이 같이 남아 있어도 이 커밋 줄로 봄");
  const bad = (c) => at(c).replace("✅", "❌");
  for (const b of [`${at("b1b2c3d4")}\n${bad("a1b2c3d4")}`, `${at("a1b2c3d4")}\n${bad("a1b2c3d4")}`]) assert.equal(preflightPassed(b, sha), false, b);
  for (const [b, s] of [[at("b1b2c3d4"), sha], [at(""), sha], [at("a1b2c3d4").replace("✅", "❌"), sha], [`글 속 ${at("a1b2c3d4")}`, sha], ["", sha], [null, sha], [at("a1b2c3d4"), null], [at("a1b2c3d4"), ""]]) assert.equal(preflightPassed(b, s), false, `${b} / ${s}`);
  assert.ok(line.startsWith(LINE_PREFIX));
});

const caseTable = (name) => ["| 경우 | 기대 동작 | 지키는 테스트 |", "|---|---|---|", `| [경계] 값 | 맞는 값 | \`${name}\` |`,
  ...["빈 값", "없음", "실패", "잘림", "겹침", "순서", "되풀이", "경로"].map((g) => `| [${g}] 상수 | 해당 없음 — 입력 없는 상수 | 해당 없음 — 위와 같음 |`)].join("\n");
// 진짜 git 저장소로 끝까지: 영향 문서 빠짐·버전 겹침·관련 테스트 실패를 잡고, 다 맞으면 ✅
const chg = (version, o = {}) => JSON.stringify({ version, date: "2026-12-23", title: "t", items: ["a"], ...o }, null, 2);
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-preflight-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t"); git("config", "user.name", "t"); git("config", "commit.gpgsign", "false");
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  w("docs/impact-map.json", JSON.stringify({ rules: [{ id: "engine", when: ["scripts/orch/**"], must: ["docs/ORCH_MANUAL.md"], why: "엔진 바꾸면 매뉴얼" }] }));
  w("docs/ORCH_MANUAL.md", "# 매뉴얼\n");
  w("scripts/orch/widget.mjs", "export const x = 1;\n");
  w("scripts/orch/widget.test.mjs", 'import test from "node:test"; import assert from "node:assert"; import { x } from "./widget.mjs"; test("x", () => assert.equal(x, 1));\n');
  w("src/lib/patchnotes.ts", 'export const PATCH_NOTES = [\n  { version: "2.104.11", date: "2026-12-18", title: "t", items: ["a"] },\n];\n');
  w("docs/changes/2.200.0.json", chg("2.200.0"));
  git("add", "-A"); git("commit", "-qm", "base");
  git("branch", "base");
  git("checkout", "-qb", "work");
  return { dir, git, w };
}

test("2.106.0 pm-preflight 실제 저장소: 영향 문서 빠짐·버전 겹침·관련 테스트 실패 → ❌, 고치면 ✅", () => {
  const { dir, git, w } = repo();
  try {
    const run = () => runPreflight({ cwd: dir, base: "base", fetch: false });
    // 엔진 코드만 고침(매뉴얼 없음) + 패치노트 번호를 main과 같게 + 테스트가 깨지게
    w("scripts/orch/widget.mjs", "export const x = 2;\n");
    w("docs/changes/2.201.0.json", chg("2.200.0"));   // 파일 이름과 다른 번호
    git("add", "-A"); git("commit", "-qm", "change");
    let r = run();
    assert.equal(r.ok, false);
    assert.match(r.line, /^pm-preflight: ❌ /);
    assert.match(r.line, /❌ doc-sync/);
    assert.match(r.line, /영향 문서 1건 빠짐/);
    // 2.243.0: 몇 초짜리 검사가 하나라도 ❌면 테스트는 돌리지 않고, 줄의 차례는 전과 같음
    assert.match(r.line, /빠짐 · 관련 테스트 1개 찾음\(다른 ❌부터 고치도록 안 돌림\) · ❌ 변경 기록 1건/);
    assert.ok(r.details.some((d) => /2\.201\.0\.json: version\("2\.200\.0"\)이 파일 이름/.test(d)), r.details.join("\n"));
    assert.ok(r.details.some((d) => /docs\/ORCH_MANUAL\.md/.test(d)), r.details.join("\n"));
    assert.match(r.line, /❌ 경우 표 모자람/, "2.107.0: 코드를 바꿨는데 경우 표가 없음");
    // 다 고침(2.107.0: 경우 표는 커밋하지 않는 .orch/CASES.md에)
    w("scripts/orch/widget.test.mjs", 'import test from "node:test"; import assert from "node:assert"; import { x } from "./widget.mjs"; test("x는 2를 내보낸다", () => assert.equal(x, 2));\n');
    w(".orch/CASES.md", caseTable("x는 2를 내보낸다"));
    w("docs/ORCH_MANUAL.md", "# 매뉴얼\n- x는 2\n");
    w("docs/changes/2.201.0.json", chg("2.201.0"));
    git("commit", "-qam", "fix");
    r = run();
    assert.equal(r.ok, true, `${r.line}\n${r.details.join("\n")}`);
    assert.match(r.line, /^pm-preflight: ✅ doc-sync 통과 · 영향 문서 규칙 1개 통과 · 관련 테스트 1개 파일 통과\(1개\) · 변경 기록 2\.201\.0 · 경우 표 1개·테스트 1\/1 \(기준 base, 커밋 [0-9a-f]+\)$/);
    assert.match(r.caseNote, /경우 표 검사 \(엔진 자동, 2\.107\.0\): ✅/);
    // 찾기만(--no-run)
    assert.match(runPreflight({ cwd: dir, base: "base", fetch: false, run: false }).line, /관련 테스트 1개 찾음\(안 돌림\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.106.0 pm-preflight: 비교 기준이 없으면 실패(통과로 치지 않음)", () => {
  const { dir } = repo();
  try {
    const r = runPreflight({ cwd: dir, base: "origin/없는갈래", fetch: false });
    assert.equal(r.ok, false);
    assert.match(r.line, /비교 기준 없음/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.106.0 pm-preflight 커밋 안 한 변경이 있으면 ✅ 안 줌(결과 줄은 HEAD를 증명하므로, Codex #693)", () => {
  const { dir, git, w } = repo();
  try {
    w("docs/ORCH_MANUAL.md", "# 매뉴얼\n- x\n");
    w("docs/changes/2.201.0.json", chg("2.201.0"));
    git("commit", "-qam", "ok");
    assert.equal(runPreflight({ cwd: dir, base: "base", fetch: false }).ok, true);
    // 작업 폴더만 고침(커밋 안 함) → 검사는 이 파일을 읽지만 줄은 커밋을 증명 → ❌
    w("scripts/orch/widget.mjs", "export const x = 3;\n");
    const r = runPreflight({ cwd: dir, base: "base", fetch: false });
    assert.equal(r.ok, false);
    assert.match(r.line, /❌ 커밋 안 한 변경/);
    assert.ok(r.details.some((d) => /커밋한 뒤 다시 돌리기/.test(d)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.231.0 [겹침·경계·없음] pm-preflight: 있던 시험 파일 맨 끝에 붙인 시험만 알려 주고(막지 않음), 가운데·새 파일·짧은 고침은 조용함", () => {
  const { dir, git, w } = repo(), base = Array.from({ length: 9 }, (_, i) => `// ${i + 1}`);
  const lines = (n) => Array.from({ length: n }, () => "// 새 줄"), put = (a) => w("scripts/orch/old.test.mjs", `${a.join("\n")}\n`);
  const said = () => { git("add", "-A"); git("commit", "-qm", "x"); const r = runPreflight({ cwd: dir, base: "base", fetch: false, run: false }); return r.details.some((d) => /파일 맨 끝에 붙임: scripts\/orch\/old\.test\.mjs/.test(d)); };
  try {
    put(base); git("add", "-A"); git("commit", "-qm", "old"); git("branch", "-f", "base", "HEAD");
    put([...base, ...lines(5)]); assert.equal(said(), true);
    put([...base.slice(0, 5), ...lines(5), ...base.slice(5)]); assert.equal(said(), false, "가운데");
    put([...base.slice(0, 8), ...lines(5), base[8]]); assert.equal(said(), false, "[경계] 마지막 줄 바로 앞");
    put([...base.slice(0, 8), "// 고침"]); assert.equal(said(), false, "마지막 줄만 고침");
    put(base); w("scripts/orch/new.test.mjs", `${lines(5).join("\n")}\n`); assert.equal(said(), false, "새 파일");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  for (const none of ["", null, undefined]) assert.equal(appendsAtEnd(none, 9), false);
  assert.equal(appendsAtEnd("@@ -0,0 +1,9 @@", 0), false, "[없음] 기준에 없던 파일");
});

test("2.110.0 pm-preflight: 경우 표에 저장소에 이미 있는 테스트 이름을 적어도 지킨 것으로 친다(#699 검수)", () => {
  const { dir, git, w } = repo();
  try {
    w("scripts/orch/old.test.mjs", 'import test from "node:test"; test("기존 테스트: 상수는 숫자다", () => {});\n');
    git("add", "-A"); git("commit", "-qm", "old test"); git("branch", "-f", "base", "HEAD");   // 기준(main)에 이미 있는 테스트
    w("scripts/orch/widget.mjs", "export const x = 2;\n");
    w("scripts/orch/widget.test.mjs", 'import test from "node:test"; import assert from "node:assert"; import { x } from "./widget.mjs"; test("x는 2를 내보낸다", () => assert.equal(x, 2));\n');
    w("docs/ORCH_MANUAL.md", "# 매뉴얼\n- x는 2\n");
    w("docs/changes/2.201.0.json", chg("2.201.0"));
    git("commit", "-qam", "fix");
    fs.mkdirSync(path.join(dir, ".orch"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".orch/CASES.md"), ["| 경우 | 기대 동작 | 지키는 테스트 |", "|---|---|---|", "| [경계] 값이 2 | x === 2 | `x는 2를 내보낸다` |", "| [실패] 숫자 아님 | 숫자 | `기존 테스트: 상수는 숫자다` |",
      ...["빈 값", "없음", "잘림", "겹침", "순서", "되풀이", "경로"].map((g) => `| [${g}] 해당 없음 — 입력 없는 상수 | | |`)].join("\n"));
    const r = runPreflight({ cwd: dir, base: "base", fetch: false });
    assert.equal(r.ok, true, `${r.line}\n${r.details.join("\n")}`);
    assert.match(r.caseNote, /기존 테스트 1개/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("2.111.0 pm-preflight: 앞 값을 남기는 코드(if (got) seen = got)를 바꿨는데 '값→다음 응답 null' 경우가 없으면 ❌, 적으면 ✅ (#686)", () => {
  const { dir, git, w } = repo();
  try {
    w("scripts/orch/live.mjs", "export async function waitForLive(fetchBuild) {\n  let seen = null;\n  let got = null;\n  try { got = await fetchBuild(); } catch { got = null; }\n  if (got) seen = got;\n  return seen;\n}\n");
    w("scripts/orch/live.test.mjs", 'import test from "node:test"; test("늘 null이면 null", () => {});\ntest("마지막 응답이 null이면 seen을 비운다", () => {});\n');
    w("docs/ORCH_MANUAL.md", "# 매뉴얼\n- live\n");
    w("docs/changes/2.201.0.json", chg("2.201.0"));
    git("add", "-A"); git("commit", "-qm", "live");
    fs.mkdirSync(path.join(dir, ".orch"), { recursive: true });
    const write = (extra) => fs.writeFileSync(path.join(dir, ".orch/CASES.md"), ["| 경우 | 기대 동작 | 지키는 테스트 |", "|---|---|---|", "| [빈 값] fetchBuild 늘 null | null | `늘 null이면 null` |", ...extra,
      ...["없음", "실패", "잘림", "겹침", "순서", "되풀이", "경로", "경계"].filter((g) => !extra.some((e) => e.startsWith(`| [${g}]`))).map((g) => `| [${g}] 해당 없음 — 시험용 작은 함수 | | |`)].join("\n"));
    write([]);
    const bad = runPreflight({ cwd: dir, base: "base", fetch: false });
    assert.equal(bad.ok, false, bad.line);
    assert.ok(bad.details.some((d) => d.includes("앞 값을 남기는 코드") && d.includes("scripts/orch/live.mjs:5")), bad.details.join("\n"));
    write(["| [되풀이] 값이 있다가 마지막 응답이 null | seen을 비운다 | `마지막 응답이 null이면 seen을 비운다` |"]);
    const ok = runPreflight({ cwd: dir, base: "base", fetch: false });
    assert.equal(ok.ok, true, `${ok.line}\n${ok.details.join("\n")}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3.0 준비(사람 결정 12-19 '3.0은 속도개선 확실히 잡은순간부터'): 큰 번호가 바뀌어도 버전 비교가 맞다", () => {
  assert.ok(cmpVersion("3.0.0", "2.132.0") > 0);
  assert.ok(cmpVersion("2.132.0", "3.0.0") < 0);
  assert.ok(cmpVersion("3.0.1", "3.0.0") > 0);
  assert.ok(cmpVersion("10.0.0", "9.99.99") > 0, "글자 비교가 아니라 숫자 비교");
  assert.equal(topPatchVersion('export const PATCH_NOTES = [\n  { version: "3.0.0", date: "2026-12-20" },\n  { version: "2.132.0" }'), "3.0.0");
});

test("2.143.0 pm-preflight: 가져다 쓰는 도구(.claude/ 스킬 스크립트)만 넣은 PR은 경우 표를 요구하지 않음 — 시험장 공통 도구 PR", () => {
  const { dir, git, w } = repo();
  try {
    w(".claude/skills/impeccable/scripts/live.js", "let current = null;\nexport function f(got) { if (got) current = got; if (Date.now() > Number(got)) return current; return current; }\n");
    w(".claude/skills/impeccable/SKILL.md", "# impeccable\n");
    git("add", "-A"); git("commit", "-qm", "tools");
    const r = runPreflight({ cwd: dir, base: "base", fetch: false });
    assert.ok(!r.details.some((d) => /경우 표|앞 값을 남기는 코드/.test(d)), r.details.join("\n"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.167.0 pm-preflight: 문서 생성 구간이 낡으면(gen-docs --check 실패) ❌, 고치면 그 줄이 ✅ — #842 엔진 버전을 손으로만 고쳐 CI에서야 잡힘", () => {
  const { dir, git, w } = repo();
  try {
    w("scripts/gen-docs.mjs", 'import fs from "node:fs"; const t = fs.readFileSync("docs/ORCH_MANUAL.md", "utf8"); if (process.argv.includes("--check") && !t.includes("v2")) { console.log("docs/ORCH_MANUAL.md: engine-version"); process.exit(1); }\n');
    w("docs/ORCH_MANUAL.md", "# 매뉴얼 v1\n");
    git("add", "-A"); git("commit", "-qm", "gen");
    let r = runPreflight({ cwd: dir, base: "base", fetch: false, run: false });
    assert.match(r.line, /❌ 생성 구간 낡음/);
    assert.ok(r.details.some((d) => /docs\/ORCH_MANUAL\.md: engine-version/.test(d)), r.details.join("\n"));
    assert.ok(r.details.some((d) => /gen-docs\.mjs 를 돌려/.test(d)));
    w("docs/ORCH_MANUAL.md", "# 매뉴얼 v2\n");
    git("commit", "-qam", "regen");
    r = runPreflight({ cwd: dir, base: "base", fetch: false, run: false });
    assert.match(r.line, /생성 구간 최신/);
    assert.doesNotMatch(r.line, /생성 구간 낡음/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.167.0 pm-preflight: gen-docs가 없는 저장소(프로젝트)는 생성 구간 검사를 건너뜀", () => {
  const { dir, git, w } = repo();
  try {
    w("docs/ORCH_MANUAL.md", "# 매뉴얼\n- 한 줄\n"); git("commit", "-qam", "doc");
    const r = runPreflight({ cwd: dir, base: "base", fetch: false, run: false });
    assert.doesNotMatch(r.line, /생성 구간/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.179.0 [버그] pm-preflight: 작업 파일(.orch/)이 커밋에 들어가면 ❌ — 퀀트 #671이 .orch/CASES.md를 main에 넣음", () => {
  const { dir, git, w } = repo();
  try {
    w("docs/ORCH_MANUAL.md", "# 매뉴얼\n- 한 줄\n"); w(".orch/CASES.md", "| 경우 |\n"); git("add", "-A"); git("commit", "-qm", "doc+cases");
    const r = runPreflight({ cwd: dir, base: "base", fetch: false, run: false });
    assert.equal(r.ok, false);
    assert.match(r.line, /❌ 작업 파일 커밋 1개/);
    assert.ok(r.details.some((d) => /\.orch\/CASES\.md.*git rm --cached/.test(d)));
    git("rm", "-q", "--cached", ".orch/CASES.md"); fs.writeFileSync(path.join(dir, ".gitignore"), ".orch/\n"); git("add", "-A"); git("commit", "-qm", "untrack");
    const r2 = runPreflight({ cwd: dir, base: "base", fetch: false, run: false });
    assert.doesNotMatch(r2.line, /작업 파일 커밋/, "빼면 통과(그 파일은 base와 차이 없음)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.179.0 [경계] orchWorkFiles: .orch/ 아래·맨 위 .orch… 파일만, 비슷한 이름은 아님", () => {
  assert.deepEqual(orchWorkFiles([".orch/CASES.md", ".orch-msg.txt", ".orch", "docs/.orch/x", "orch/a.md", ".orchestra.md", "src/a.ts"]), [".orch/CASES.md", ".orch-msg.txt", ".orch"]);
  assert.deepEqual(orchWorkFiles([]), []);
  assert.deepEqual(orchWorkFiles(undefined), []);
});

test("2.183.1 [버그] pm-preflight: 패치노트 새 줄에 공백 없이 '·'로 이은 30자 넘는 덩어리가 있으면 ❌, 쉼표로 고치면 통과 — #869는 CI patchnotes.test에서야 잡힘", () => {
  const { dir, git, w } = repo();
  try {
    const note = (t) => w("docs/changes/2.201.0.json", chg("2.201.0", { items: [t] }));
    assert.deepEqual(shownLines("docs/changes/2.1.0.json", ['  "title": "a",', '  "dev": "b·c",', '  "docs": ["d"]']), ['  "title": "a",'], "2.196.0: 화면에 안 보이는 칸은 안 봄");
    note("라벨 둘(orch:screen-ok·orch:screen-review)을 만듦"); git("add", "-A"); git("commit", "-qm", "note");
    const r = runPreflight({ cwd: dir, base: "base", fetch: false, run: false });
    assert.match(r.line, /❌ 패치노트 긴 '·' 덩어리 1건/);
    assert.ok(r.details.some((d) => /orch:screen-ok·orch:screen-review/.test(d)));
    note("라벨 둘(orch:screen-ok, orch:screen-review)을 만듦"); git("add", "-A"); git("commit", "-qm", "fix");
    const r2 = runPreflight({ cwd: dir, base: "base", fetch: false, run: false });
    assert.doesNotMatch(r2.line, /'·' 덩어리/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.243.0 [순서]·[실패] pm-preflight: 다른 검사가 모두 맞을 때만 테스트를 돌리고, 테스트가 깨지면 ✅가 아님", () => {
  const { dir, git, w } = repo();
  try {
    const mark = path.join(dir, "ran.txt"), go = () => { fs.rmSync(mark, { force: true }); git("add", "-A"); git("commit", "-qm", "c", "--allow-empty"); const r = runPreflight({ cwd: dir, base: "base", fetch: false }); return { ...r, ran: fs.existsSync(mark) }; };
    const body = (n) => `import test from "node:test"; import assert from "node:assert"; import fs from "node:fs"; import { x } from "./widget.mjs"; test("x는 2를 내보낸다", () => { fs.writeFileSync(${JSON.stringify(mark)}, "1"); assert.equal(x, ${n}); });\n`;
    fs.writeFileSync(path.join(dir, ".gitignore"), "ran.txt\n.orch/\n");
    w("scripts/orch/widget.mjs", "export const x = 2;\n"); w("scripts/orch/widget.test.mjs", body(2));
    w("docs/ORCH_MANUAL.md", "# 매뉴얼\n- x는 2\n"); w("docs/changes/2.201.0.json", chg("2.201.0"));
    let r = go();   // 경우 표만 없음
    assert.deepEqual([r.ok, r.ran], [false, false]); assert.match(r.line, /안 돌림\) · 변경 기록 2\.201\.0 · ❌ 경우 표 모자람/);
    w(".orch/CASES.md", caseTable("x는 2를 내보낸다")); w("scripts/orch/widget.test.mjs", body(3)); r = go();   // 다른 것은 맞고 테스트만 깨짐
    assert.deepEqual([r.ok, r.ran], [false, true]); assert.match(r.line, /^pm-preflight: ❌ .*❌ 관련 테스트 실패 1개 · 변경 기록 2\.201\.0 · 경우 표 1개/);
    w("scripts/orch/widget.test.mjs", body(2)); r = go();
    assert.deepEqual([r.ok, r.ran], [true, true], r.line);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 재발 방지: 12-20~22 허브 main 검사 13번 실패 — 패치노트·문서 테스트(.test.ts)를 '빌드가 필요해 안 돌림'으로 넘겨 합친 뒤에야 드러남.
test("2.204.0 [실패·없음·경로] pm-preflight: 관련 .test.ts도 빌드해 돌림 — 깨지면 ❌, 빌드가 안 되면 ❌, tsc나 설정이 없는 저장소는 예전처럼 이름만", () => {
  const { dir, git, w } = repo();
  try {
    const go = () => { git("add", "-A"); git("commit", "-qm", "c"); return runPreflight({ cwd: dir, base: "base", fetch: false }); };
    fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules\n.orch/\n");
    w("tsconfig.test.json", JSON.stringify({ compilerOptions: { module: "CommonJS", target: "ES2022", moduleResolution: "Node", rootDir: ".", types: ["node"], esModuleInterop: true, skipLibCheck: true }, include: ["src/lib/*.ts"] }));
    w("src/lib/sum.ts", "export const sum = (a: number, b: number) => a - b;\n");
    w("src/lib/sum.test.ts", 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { sum } from "./sum";\ntest("sum은 두 값을 더한다", () => assert.equal(sum(1, 2), 3));\n');
    w("tests/other.test.ts", "// src/lib/sum.ts\n");
    w(".orch/CASES.md", caseTable("sum은 두 값을 더한다"));   // 다른 검사가 맞아야 테스트를 돌린다(2.243.0)
    let r = go();
    assert.match(r.line, /관련 테스트 2개 찾음\(안 돌림\)/, "tsc가 없으면 이름만");
    fs.symlinkSync(fileURLToPath(new URL("../../node_modules", import.meta.url)), path.join(dir, "node_modules"));
    w("a.md", "1"); r = go();
    assert.match(r.line, /❌ 관련 테스트 실패/);
    assert.ok(r.details.some((d) => /sum\.test\.js/.test(d)), r.details.join("\n"));
    assert.ok(r.details.some((d) => /못 돌린 관련 테스트\(CI가 돌림\): tests\/other\.test\.ts$/.test(d)), "설정에 안 든 테스트는 이름만");
    assert.ok(!fs.existsSync(path.join(dir, TS_BUILD_DIR)), "임시 폴더를 남기지 않음");
    w("src/lib/sum.ts", "export const sum = (a: number, b: number) => a + b;\n"); r = go();
    assert.match(r.line, /관련 테스트 1개 파일 통과\(1개\)/);
    w("src/lib/sum.ts", "export const sum = (a: number, b: number): string => a + b;\n"); r = go();
    assert.match(r.line, /❌ 테스트 빌드/);
    assert.ok(r.details.some((d) => /sum\.ts.*TS2322/.test(d)), r.details.join("\n"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.204.0 [경로·빈 값] 올리기 전 검수 지시: 합치기 전 검수와 같은 규칙이고, 비교 기준과 'CI는 아직'만 다름 — 실제 명령이 파일로 씀", async () => {
  const { pmReviewPrompt, CI_LINE, PM_REVIEW_SWEEP, PM_REVIEW_PROBES } = await import("./pm-merge.mjs");
  const p = selfReviewPrompt({ base: "struct/a", title: "제목", records: ["docs/changes/2.1.0.json"], line: "pm-preflight: ✅", cases: "### 경우 표 검사" });
  for (const r of [PM_REVIEW_PROBES, PM_REVIEW_SWEEP.replaceAll("origin/main", "struct/a"), "제목", "docs/changes/2.1.0.json", "### 경우 표 검사", "git diff struct/a...HEAD"]) assert.ok(p.includes(r), r.slice(0, 40));
  assert.ok(!p.includes("origin/main") && !p.includes(CI_LINE)); assert.match(p, /CI는 아직 돌지 않았다/);
  assert.equal(selfReviewPrompt().length > pmReviewPrompt({ number: 1, title: "", body: "" }, [], [], { shell: false }).length - 100, true, "빈 값이어도 규칙은 그대로");
  for (const v of [null, undefined, []]) assert.doesNotMatch(selfReviewPrompt({ records: v }), /변경 기록|undefined|null,/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pf-rp-")), out = path.join(dir, "rp.md"), g = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe", encoding: "utf8" });
  try {
    g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t"); fs.writeFileSync(path.join(dir, "a.md"), "1\n"); g("add", "a.md"); g("commit", "-qm", "init"); g("branch", "base");
    fs.writeFileSync(path.join(dir, "a.md"), "2\n"); g("commit", "-qam", "바꿈");
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("./pm-preflight.mjs", import.meta.url)), "--review-prompt", out, "base", "--no-fetch", "--no-run"], { cwd: dir, encoding: "utf8" });
    assert.match(fs.readFileSync(out, "utf8"), /바꿈[\s\S]*git diff base\.\.\.HEAD/, r.stdout + r.stderr); assert.match(r.stdout, /기준 base/, "파일 이름을 기준으로 잘못 읽지 않음");
    fs.mkdirSync(path.join(dir, "docs/changes"), { recursive: true }); fs.writeFileSync(path.join(dir, "docs/changes/2.1.0.json"), JSON.stringify({ title: "기록 제목" })); g("add", "-A"); g("commit", "-qm", "main 이어받기");
    const go = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL("./pm-preflight.mjs", import.meta.url)), ...a, "--no-fetch", "--no-run"], { cwd: dir, encoding: "utf8" });
    go("base", "--review-prompt", out); assert.match(fs.readFileSync(out, "utf8"), /기록 제목/); assert.doesNotMatch(fs.readFileSync(out, "utf8"), /이어받기/);
    for (const a of [["nosuch", "--review-prompt", out], ["base", "--review-prompt"]]) { const x = go(...a); assert.equal(x.status, 1); assert.match(x.stdout, /❌ 올리기 전 검수 지시를 못 만듦/); assert.match(x.stdout, /\npm-preflight: /, "결과 줄은 언제나 나옴"); }
    assert.ok(!fs.readdirSync(dir).some((f) => f.startsWith("--")));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("2.232.0 [겹침·순서·없음] 먼저 열린 다른 PR이 쓴 번호면 알려 주고, 내가 먼저 열었거나 내 갈래의 스텝 PR이면 조용함", () => {
  const open = [{ pr: 5, branch: "a", version: "2.1.0" }, { pr: 9, branch: "me", version: "2.1.0" }, { pr: 10, branch: "b", version: "2.1.0" }, { pr: 7, branch: "me-step-1", version: "2.1.0" }];
  const hit = (own, list, branch) => versionClashes(own, list, branch).map((x) => x.pr);
  assert.deepEqual(hit(["2.1.0"], open, "me"), [5], "먼저 열린 것만 — 나중에 열린 쪽이 바꿈"); assert.deepEqual(hit(["2.1.0"], open, "a"), []);
  assert.deepEqual(hit(["2.1.0"], open, "new"), [5, 9, 10, 7], "아직 안 올린 갈래는 모두에게 양보"); assert.deepEqual(hit(["2.2.0"], open, "me"), []);
  for (const none of [null, undefined, []]) assert.deepEqual(hit(["2.1.0"], none, "me"), []);
});
test("2.232.0 [실패·없음] 올리기 전 점검이 번호 겹침을 실제로 막고, 내 PR은 이름이 달라도 알아보며, 못 읽거나 내 PR을 모르면 막지 않고 알림만", () => {
  const { dir, git, w } = repo(), V = (v) => `docs/changes/${v}.json`, sha = (r = "HEAD") => git("rev-parse", r).trim();
  const run = (rows) => { const r = runPreflight({ cwd: dir, base: "base", fetch: false, run: false, openVersions: () => rows }), text = r.details.join("\n"); return { bad: /변경 기록 1건/.test(r.line), text, quiet: !/열린 PR #/.test(text) }; };
  const add = (v, more = "") => { w(V(v), chg(v) + more); git("add", "-A"); git("commit", "-qm", `기록 ${v}${more}`); }, row = (pr, branch, version, at) => ({ pr, branch, version, sha: at });
  const GONE = "0".repeat(40);
  try {
    git("checkout", "-qb", "other", "base"); add("2.300.0", " "); add("2.301.0", " "); const other = sha();   // 같은 번호를 따로 더한 다른 PR
    git("checkout", "-q", "work"); add("2.300.0"); const mine = row(9, "work", "2.300.0", sha());
    let r = run([row(5, "other", "2.300.0", other)]); assert.ok(r.bad); assert.match(r.text, /❌ 열린 PR #5도 번호 2\.300\.0/);
    assert.ok(run([mine, row(12, "later", "2.300.0", other), row(3, "work-step-1", "2.300.0", other)]).quiet, "내가 먼저 열었거나 내 스텝 PR");
    r = run(null); assert.ok(!r.bad); assert.match(r.text, /⚠️ 열린 PR을 못 읽어/);
    r = run([row(5, "other", "2.300.0", GONE)]); assert.ok(!r.bad, "커밋을 못 받아 보면 막지 않음"); assert.match(r.text, /⚠️ 확실하지 않아 알리기만 함: 열린 PR #5/);
    git("branch", "-m", "local-name"); w("a.txt", "x"); git("add", "-A"); git("commit", "-qm", "더"); assert.ok(run([mine, row(12, "later", "2.300.0", other)]).quiet, "로컬 이름이 달라도 내 기록을 처음 더한 커밋이 있는 PR이 내 PR");
    // 아래 PR(#4) 위에 쌓은 갈래: 아래 PR의 기록은 겹침이 아니고(그 뒤 글을 고쳐 올려도), 내 새 번호는 계속 비교 — 이어진 원격 갈래가 아래 PR이어도
    const low = sha(); git("checkout", "-qb", "stacked"); add("2.301.0"); const top = sha();
    git("checkout", "-q", "local-name"); w(V("2.300.0"), `${chg("2.300.0")}\n`); git("commit", "-qam", "아래 PR 글 고침"); const moved = sha(); git("reset", "-q", "--hard", low); git("checkout", "-q", "stacked");
    for (const up of [false, true]) {
      if (up) { git("config", "remote.origin.url", path.join(dir, "none")); git("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"); git("update-ref", "refs/remotes/origin/low", low); git("branch", "-q", "--set-upstream-to=origin/low"); }
      for (const at of [low, moved]) { assert.ok(run([row(4, "low", "2.300.0", at)]).quiet, `${up}`); r = run([row(4, "low", "2.300.0", at), row(7, "other", "2.301.0", other)]); assert.ok(r.bad); assert.match(r.text, /❌ 열린 PR #7/); assert.doesNotMatch(r.text, /#4/); }
      assert.ok(run([row(4, "low", "2.300.0", moved), row(9, "stacked", "2.300.0", top), row(9, "stacked", "2.301.0", top)]).quiet, "위 갈래의 PR을 연 뒤에도");
    }
    // 이어진 원격 갈래의 PR이 같은 번호를 따로 더했으면 조용히 넘기지 않고 알림
    git("update-ref", "refs/remotes/origin/other", other); git("branch", "-q", "--set-upstream-to=origin/other"); r = run([row(5, "other", "2.301.0", other)]); assert.ok(!r.bad); assert.match(r.text, /⚠️ 확실하지 않아 알리기만 함: 열린 PR #5/);
    git("checkout", "-q", "--detach"); r = run([row(5, "x", "2.301.0", other)]); assert.ok(!r.bad); assert.match(r.text, /⚠️ 확실하지 않아 알리기만 함: 열린 PR #5/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.204.0 [겹침] strayVersions: 번호를 다시 받으며 안 고친 옛 새 번호를 잡고, 옛 번호·이번 번호·이미 있는 번호는 통과(#914 매뉴얼 2.195.0)", () => {
  const known = ["2.193.0", "2.194.0", "2.196.0"], own = ["2.196.0"];
  assert.deepEqual(strayVersions(["변경 기록(엔진 2.195.0)", "엔진 2.196.0부터", "엔진 2.90.2 때", "상황판 v2.201.1"], known, own), ["2.195.0", "2.201.1"]);
  assert.deepEqual(strayVersions(["엔진 2.194.0", "node 22.19.0", "엔진 2.196.0.1", "2.300.0"], known, own), []);
  for (const v of [null, undefined, []]) assert.deepEqual(strayVersions(v, known, own), []);
  for (const t of ["엔진 2.195.0.", "엔진(2.195.0)", "엔진 `2.195.0`", "엔진 버전 2.195.0", "엔진 2.194.0·2.195.0", "엔진 v2.194.0, 2.195.0에서", "엔진 2.194.0~2.195.0", "엔진 **2.195.0**", "**엔진 `2.194.0`~`2.195.0`**"]) assert.deepEqual(strayVersions([t], known, own), ["2.195.0"], t);
  assert.deepEqual(strayVersions(["엔진 2.1.0"], [], []), ["2.1.0"]);
  const later = ["2.194.0", "2.198.0", "2.201.5", "2.201.6"];
  assert.deepEqual(strayVersions(["엔진 2.200.9", "엔진 2.201.5", "엔진 2.195.5", "엔진 3.0.0"], later, ["2.201.6"]), ["2.200.9"], "다른 PR이 더 큰 번호를 쓴 뒤에도 잡고, 계획만 말하는 3.0은 통과");
});
test("2.199.0 [경계·순서] pm-preflight 실제 저장소: 같은 규칙의 문서를 하나만 고치면 ❌, 나머지를 면제 커밋으로 고치거나 이유를 적으면 ✅", () => {
  const { dir, git, w } = repo();
  const rules = [{ id: "engine", when: ["scripts/orch/**"], must: ["docs/ORCH_MANUAL.md", "docs/HAND.md"], why: "w" }];
  const run = () => runPreflight({ cwd: dir, base: "base", fetch: false, run: false });
  const bad = (r) => /같은 규칙의 문서 1건 안 고침/.test(r.line);
  try {
    w("docs/impact-map.json", JSON.stringify({ rules })); w("docs/HAND.md", "a\n"); git("add", "-A"); git("commit", "-qm", "rules"); git("branch", "-f", "base");
    w("scripts/orch/widget.mjs", "export const x = 1; // 고침\n"); w("docs/ORCH_MANUAL.md", "# 매뉴얼 2\n"); git("add", "-A"); git("commit", "-qm", "work");
    assert.ok(bad(run()));
    git("branch", "keep");
    w("docs/HAND.md", "b\n"); git("commit", "-qam", "문서\n\nDocs-Impact: none - 글자만");
    assert.ok(!bad(run()), "면제 커밋이 고친 문서도 고친 것으로 봄");
    git("reset", "-q", "--hard", "keep"); git("commit", "-q", "--allow-empty", "-m", "메모\n\nDocs-Skip: docs/HAND.md - 넘길 내용 없음");
    assert.ok(!bad(run()));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
