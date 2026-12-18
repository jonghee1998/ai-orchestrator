import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decide, ALWAYS, DATA_GLOBS, lightCoversData, heavyRefs, isHeavyTest } from "./tests-needed.mjs";

// 퀀트(2026-12-18)와 같은 모양의 설정
const light = ["app/**/*.tsx", "app/**/*.css", "components/**", "public/**", "docs/**", "*.md", "tests/*.test.mjs", "scripts/screens/**"];
const dataPaths = ["lib/**", "quant/**"];
const pr = (changed, l = light) => decide({ changed, lightPaths: l, dataPaths, event: "pull_request" });

test("2.101.0 화면만 바꾼 스텝: 전체(데이터) 테스트를 건너뜀", () => {
  const r = pr(["app/indicator/[id]/page.tsx", "components/Spark.tsx", "app/globals.css", "docs/BRIEF.md", "tests/format.test.mjs"]);
  assert.equal(r.full, false, r.why);
});

test("2.101.0 재발 방지: 데이터를 건드린 스텝은 화면 파일이 섞여 있어도 언제나 전체 테스트", () => {
  for (const f of ["quant/brief/events.py", "db/migrations/0012_job_status.sql", "lib/streak.ts", "lib/auth/sql.ts",
    "app/api/admin/reset/route.ts", "tests/test_detail.py", "tests/db/96_admin.test.sql", "tests/fixtures/streak_cases.json",
    "requirements.txt", "scripts/ingest/run.py"]) {
    const r = pr(["components/Spark.tsx", f]);
    assert.equal(r.full, true, `${f}: ${r.why}`);
  }
});

test("2.101.0 재발 방지: 저장소 lightTestPaths가 데이터 경로를 실수로 덮어도 전체 테스트(엔진 기본 데이터 경로가 이김)", () => {
  const careless = ["**"];   // 모든 것을 '화면만'이라고 적은 잘못된 설정
  for (const f of ["quant/x.py", "db/a.sql", "app/api/me/route.ts", "x/migrations/1.sql", "tests/fixtures/a.json", "data/prices.csv"])
    assert.equal(decide({ changed: [f], lightPaths: careless, dataPaths: [], event: "pull_request" }).full, true, f);
  for (const g of DATA_GLOBS) assert.ok(typeof g === "string" && g.length);
});

test("2.101.0 목록 밖의 새 경로, 설정·의존성 변경, main push, 비교 실패, 목록 없음 → 언제나 전체", () => {
  assert.equal(pr(["components/a.tsx", "brand-new/thing.ts"]).full, true, "새 경로");
  for (const f of ALWAYS) assert.equal(pr(["components/a.tsx", f]).full, true, f);
  assert.equal(decide({ changed: ["components/a.tsx"], lightPaths: light, event: "push" }).full, true, "main push");
  assert.equal(decide({ changed: null, lightPaths: light, event: "pull_request" }).full, true, "git diff 실패");
  assert.equal(decide({ changed: [], lightPaths: light, event: "pull_request" }).full, true, "빈 비교");
  assert.equal(decide({ changed: ["components/a.tsx"], lightPaths: [], event: "pull_request" }).full, true, "목록 없음");
  assert.equal(decide({ changed: ["components/a.tsx"], lightPaths: null, event: "pull_request" }).full, true, "목록 없음(null)");
});

test("2.101.0 lightCoversData: 화면 목록이 데이터 파일을 덮으면 찾아냄(설정 점검 U4가 씀)", () => {
  const files = ["lib/streak.ts", "lib/format.ts", "components/Spark.tsx", "quant/a.py", "app/api/me/route.ts"];
  const bad = lightCoversData(files, ["lib/**", "components/**", "app/**"], ["lib/streak.ts"]);
  assert.deepEqual(bad.map((b) => b.file).sort(), ["app/api/me/route.ts", "lib/streak.ts"]);
  assert.deepEqual(lightCoversData(files, light, dataPaths), []);
});

test("2.101.0 데이터 테스트가 읽는 화면 경로 파일이 바뀌면 그 테스트 파일만 돌림(퀀트 test_checks.py ← docs/PM_HANDOFF.md)", () => {
  const src = {
    "tests/test_checks.py": 'handoff = (ROOT / "docs" / "PM_HANDOFF.md").read_text()\nds = (ROOT / "docs" / "DATA_SOURCES.md").read_text()',
    "tests/test_windows.py": 'lab = (root / "docs/LAB.md").read_text()',
    "tests/test_runs_check.py": 'src = (ROOT / "lib" / "streak.ts").read_text()\nfor p in ("tests/streak-parity.test.mjs",): pass',
    "tests/test_x.py": 'os.path.join("docs", "DATA_SOURCES.md")',
    "tests/db/10.test.sql": "-- reads docs/SQL_NOTES.md\nselect 'docs/SQL_NOTES.md';",
  };
  const files = [...Object.keys(src), "docs/PM_HANDOFF.md", "docs/DATA_SOURCES.md", "docs/LAB.md", "lib/streak.ts", "tests/streak-parity.test.mjs", "docs/SQL_NOTES.md", "docs/BRIEF.md"];
  const refs = heavyRefs(files, (f) => src[f]);
  assert.deepEqual(refs.get("docs/PM_HANDOFF.md"), ["tests/test_checks.py"]);
  assert.deepEqual(refs.get("docs/DATA_SOURCES.md").sort(), ["tests/test_checks.py", "tests/test_x.py"]);
  assert.deepEqual(refs.get("lib/streak.ts"), ["tests/test_runs_check.py"]);
  assert.equal(refs.has("docs/BRIEF.md"), false);
  const one = pr(["app/page.tsx", "docs/PM_HANDOFF.md"]);
  assert.deepEqual(decide({ changed: ["app/page.tsx", "docs/PM_HANDOFF.md"], lightPaths: light, dataPaths, event: "pull_request", refs }),
    { full: false, tests: ["tests/test_checks.py"], why: "바뀐 파일 2개 모두 화면만 — 그 파일을 읽는 데이터 테스트 1개만 돌림" });
  assert.deepEqual(one.tests, [], "refs 없이 부르면 건너뜀(그래서 CLI는 늘 refs를 만든다)");
  assert.equal(decide({ changed: ["tests/streak-parity.test.mjs"], lightPaths: light, dataPaths, event: "pull_request", refs }).tests[0], "tests/test_runs_check.py");
  // .sql 테스트가 읽는 파일은 일부만 돌릴 수 없어 전체
  assert.equal(decide({ changed: ["docs/SQL_NOTES.md"], lightPaths: light, dataPaths, event: "pull_request", refs }).full, true);
  assert.equal(isHeavyTest("tests/test_a.py"), true);
  assert.equal(isHeavyTest("tests/a.test.mjs"), false);
});

// PR #654 Codex 지적 두 개를 진짜 git 저장소로 재현한다(판단 함수만 보면 못 잡음).
import { execFileSync as run } from "node:child_process";
import { fileURLToPath } from "node:url";
const CLI = fileURLToPath(new URL("./tests-needed.mjs", import.meta.url));
function repo(files, light) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "tn-"));
  const g = (...a) => run("git", a, { cwd: d, encoding: "utf8" });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  for (const [f, t] of Object.entries({ ...files, "docs/impact-map.json": JSON.stringify({ lightTestPaths: light }) })) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t);
  }
  g("add", "-A"); g("commit", "-qm", "base"); g("checkout", "-qb", "pr");
  return { d, g };
}
function cli(d) {
  const out = path.join(d, ".out");
  fs.writeFileSync(out, "");
  run("node", [CLI, "main"], { cwd: d, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: "" } });
  return Object.fromEntries(fs.readFileSync(out, "utf8").trim().split("\n").map((l) => l.split(/=(.*)/s).slice(0, 2)));
}

test("2.101.0 (PR #654 지적): 데이터 파일을 화면 경로로 옮겨도(이름 바꾸기) 전체 테스트", () => {
  const prices = JSON.stringify({ rows: Array.from({ length: 40 }, (_, i) => ({ d: i, p: i * 1.5 })) });
  const { d, g } = repo({ "data/prices.json": prices, "public/a.txt": "a" }, ["public/**", "docs/**"]);
  g("mv", "data/prices.json", "public/prices.json"); g("commit", "-qm", "move");
  assert.equal(cli(d).full, "true");
});

test("2.101.0 (PR #654 지적): 데이터 테스트가 읽던 문서를 지우면 그 테스트를 돌림", () => {
  const { d, g } = repo({ "docs/HANDOFF.md": "x", "docs/other.md": "y", "tests/test_doc.py": 'h = (ROOT / "docs" / "HANDOFF.md").read_text()\n' }, ["docs/**"]);
  g("rm", "-q", "docs/HANDOFF.md"); g("commit", "-qm", "rm");
  const r = cli(d);
  assert.equal(r.full, "false");
  assert.equal(r.tests, "tests/test_doc.py");
  // 아무도 안 읽는 문서만 바꾸면 가벼운 검사
  g("checkout", "-q", "main"); g("checkout", "-qb", "pr2");
  fs.writeFileSync(path.join(d, "docs/other.md"), "z"); g("commit", "-qam", "doc");
  assert.deepEqual(cli(d), { full: "false", tests: "" });
});

test("2.101.0 (PR #654 지적): 루트 파일·폴더 변수에 붙인 이름(슬래시 없는 글자)도 찾음", () => {
  const src = {
    "tests/test_readme.py": 'r = (ROOT / "README.md").read_text()\n',
    "tests/test_open.py": 'with open("CHANGELOG.md") as f: pass\n',
    "tests/test_handoff.py": 'DOCS = ROOT / "docs"\nh = (DOCS / "HANDOFF.md").read_text()\n',
  };
  const files = [...Object.keys(src), "README.md", "CHANGELOG.md", "docs/HANDOFF.md", "docs/other.md"];
  const refs = heavyRefs(files, (f) => src[f]);
  assert.deepEqual(refs.get("README.md"), ["tests/test_readme.py"]);
  assert.deepEqual(refs.get("CHANGELOG.md"), ["tests/test_open.py"]);
  assert.deepEqual(refs.get("docs/HANDOFF.md"), ["tests/test_handoff.py"]);
  assert.equal(refs.has("docs/other.md"), false);
  assert.deepEqual(decide({ changed: ["README.md"], lightPaths: ["README.md", "*.md", "docs/**"], event: "pull_request", refs }).tests, ["tests/test_readme.py"]);
  // 진짜 git 저장소: 루트 README.md를 지워도 그것을 읽는 테스트를 돌린다
  const { d, g } = repo({ "README.md": "x", "tests/test_readme.py": src["tests/test_readme.py"] }, ["*.md"]);
  g("rm", "-q", "README.md"); g("commit", "-qm", "rm");
  assert.deepEqual(cli(d), { full: "false", tests: "tests/test_readme.py" });
});

test("2.101.0: 엔진의 '바뀐 파일' 비교(git diff --name-only 범위)는 모두 --no-renames — 옮긴 파일의 원래 경로를 놓치지 않게", () => {
  const dir = path.dirname(CLI);
  const bad = [];
  for (const f of [...fs.readdirSync(dir).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs")).map((x) => path.join(dir, x)), path.join(dir, "../check-projects.mjs")]) {
    for (const line of fs.readFileSync(f, "utf8").split("\n")) {
      if (!/"diff",\s*"--name-only"/.test(line) || /--diff-filter=U|"--cached"/.test(line)) continue;
      if (!line.includes('"--no-renames"')) bad.push(`${path.basename(f)}: ${line.trim()}`);
    }
  }
  assert.deepEqual(bad, []);
});
