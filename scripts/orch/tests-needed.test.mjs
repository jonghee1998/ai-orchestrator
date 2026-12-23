import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ENGINE_DATA_RULES } from "./data-files.mjs";
import { decide, ALWAYS, lightCoversData, heavyRefs, isHeavyTest, heavyDeps, staticReadPath, stripJsComments, pyImports, externalPackages, RUNNER_CONFIG, lightModeOf, pyDynamicRead, pyDirNames } from "./tests-needed.mjs";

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
  for (const r of ENGINE_DATA_RULES) assert.ok(r.re instanceof RegExp && r.label.length);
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
test("2.223.0 [실패][없음] 데이터 테스트를 못 읽으면 전체, 이번에 지운 테스트를 못 읽는 것은 정상", () => {
  const files = ["tests/test_a.py", "tests/test_b.py", "app/page.tsx"];
  const read = (f) => { if (f === "tests/test_b.py") throw new Error("EACCES"); return ""; };
  const go = (refs) => decide({ changed: ["app/page.tsx"], lightPaths: ["app/**"], event: "pull_request", refs });
  const bad = go(heavyRefs(files, read));
  assert.equal(bad.full, true); assert.match(bad.why, /test_b\.py를 못 읽음/);
  assert.equal(go(heavyRefs(files, read, [], ["tests/test_b.py"])).full, false);
  assert.equal(go(heavyRefs(files, () => "")).full, false);
});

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
  // 2.152.0: 출력은 gh-output.mjs의 여러 줄 형식(key<<구분자 / 값 / 구분자). 옛 key=value 줄도 읽는다.
  const lines = fs.readFileSync(out, "utf8").split("\n"), o = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^([\w-]+)<<(.+)$/.exec(lines[i]);
    if (m) { const v = []; for (i++; i < lines.length && lines[i] !== m[2]; i++) v.push(lines[i]); o[m[1]] = v.join("\n"); continue; }
    const kv = /^([\w-]+)=(.*)$/.exec(lines[i]); if (kv) o[kv[1]] = kv[2];
  }
  return o;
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

// 2.127.0: '데이터만 기준' 모드(lightMode: "data-only", 사람 결정 2026-12-19 결정 1) — 화면만이 아닌 코드도
// 데이터 경로가 아니고 데이터 테스트가 불러 쓰지 않으면 데이터 테스트를 건너뛴다. 모르면 전체.
const SBX = {
  "test-data/prices.test.mjs": 'import { test } from "node:test";\nimport { average } from "../src/data/prices.mjs";',
  "src/data/prices.mjs": 'import { sum } from "../sum.mjs";\nexport const average = (xs) => sum(xs) / xs.length;',
  "src/sum.mjs": "export const sum = (xs) => xs.reduce((a, b) => a + b, 0);",
  "src/text.mjs": "export const trim = (s) => s.trim();",
  "src/ui/page.mjs": "export const x = 1;",
};
const sbxRead = (f) => { if (!(f in SBX)) throw new Error("no"); return SBX[f]; };
const LIGHT = ["src/ui/**", "docs/**", "*.md"], DATA = ["src/data/**", "test-data/**"];
test("2.127.0 데이터만 기준: 데이터와 무관한 코드는 건너뛰고, 데이터 테스트가 (끝까지 따라가) 불러 쓰는 파일·데이터 경로·모르는 import는 전체", () => {
  const deps = heavyDeps(Object.keys(SBX), sbxRead, ["test-data/**"]);
  assert.deepEqual([...deps.keys()].sort(), ["src/data/prices.mjs", "src/sum.mjs"]);
  const d = (changed, extra = {}) => decide({ changed, lightPaths: LIGHT, dataPaths: DATA, event: "pull_request", mode: "data-only", deps, ...extra });
  // [경로] 데이터와 무관한 코드 → 건너뜀
  assert.equal(d(["src/text.mjs"]).full, false);
  assert.match(d(["src/text.mjs"]).why, /데이터와 무관/);
  // [겹침] 화면 파일과 섞여도 건너뜀
  assert.equal(d(["src/text.mjs", "src/ui/page.mjs"]).full, false);
  // [되풀이] 데이터 테스트가 두 단계 건너 불러 쓰는 파일(prices → sum) → 전체
  assert.equal(d(["src/sum.mjs"]).full, true);
  assert.match(d(["src/sum.mjs"]).why, /불러 씀: src\/sum\.mjs/);
  // [실패] 데이터 경로 → 전체
  assert.equal(d(["src/data/prices.mjs"]).full, true);
  // [없음] 불러 쓰는 목록을 못 만들었으면 전체
  assert.equal(d(["src/text.mjs"], { deps: null }).full, true);
  // [빈 값] 모드를 안 켠 저장소는 예전처럼(화면만 아니면 전체)
  assert.equal(d(["src/text.mjs"], { mode: "allow" }).full, true);
  // [경계] 별칭 import(@/…)나 못 찾는 상대 경로가 있으면 모름 → 전체
  const alias = heavyDeps(["test-data/a.test.mjs", "src/text.mjs"], (f) => (f.endsWith("a.test.mjs") ? 'import x from "@/lib/x";' : ""), ["test-data/**"]);
  assert.ok(alias.unknown);
  assert.equal(d(["src/text.mjs"], { deps: alias }).full, true);
  const missing = heavyDeps(["test-data/b.test.mjs"], () => 'import y from "./nope.mjs";', ["test-data/**"]);
  assert.ok(missing.unknown);
  // [순서] require·동적 import·export from도 따라감
  const forms = heavyDeps(["test-data/c.test.mjs", "src/a.mjs", "src/b.mjs", "src/c.mjs"], (f) => ({ "test-data/c.test.mjs": 'const a = require("../src/a.mjs"); await import("../src/b.mjs");', "src/a.mjs": 'export { z } from "./c.mjs";' }[f] ?? ""), ["test-data/**"]);
  assert.deepEqual([...forms.keys()].sort(), ["src/a.mjs", "src/b.mjs", "src/c.mjs"]);
  // [실패] 데이터 테스트 파일 자체를 고치거나 새로 추가(heavyTestPaths) → 전체(2.127.0 Claude 검수 지적)
  const dh = (changed) => d(changed, { dataPaths: ["src/data/**"], heavyGlobs: ["test-data/**"] });
  assert.equal(dh(["test-data/prices.test.mjs"]).full, true);
  assert.equal(dh(["test-data/new-spread.test.mjs"]).full, true, "새로 추가한 데이터 테스트");
  assert.equal(dh(["src/text.mjs"]).full, false);
  // [경로] 데이터 테스트(또는 그 테스트가 불러 쓰는 모듈)가 글자로 읽는 파일 → 그 테스트(2.127.0 Claude 검수 지적 2)
  const RD = {
    "tests/data.test.mjs": 'import { x } from "../src/lib/x.mjs";',
    "src/lib/x.mjs": 'import fs from "node:fs";\nexport const x = JSON.parse(fs.readFileSync("config/rules.json", "utf8"));',
    "config/rules.json": "{}",
    "test-data/u.test.mjs": 'const t = readFileSync(new URL("../fixtures/u.csv", import.meta.url));',
    "fixtures/u.csv": "a",
    "src/other.mjs": "",
  };
  const rd = heavyDeps(Object.keys(RD), (f) => RD[f] ?? "", ["tests/**", "test-data/**"]);
  assert.equal(rd.unknown, undefined);
  assert.deepEqual(rd.get("config/rules.json"), ["tests/data.test.mjs"], "모듈이 저장소 뿌리 기준으로 읽는 파일");
  assert.deepEqual(rd.get("fixtures/u.csv"), ["test-data/u.test.mjs"], "테스트 폴더 기준 상대 경로");
  const dr = (changed) => decide({ changed, lightPaths: LIGHT, dataPaths: [], event: "pull_request", mode: "data-only", deps: rd, heavyGlobs: ["tests/**", "test-data/**"] });
  assert.equal(dr(["config/rules.json"]).full, true);
  assert.equal(dr(["fixtures/u.csv"]).full, true);
  assert.equal(dr(["src/other.mjs"]).full, false);
  // [없음] 읽기는 하는데 무엇을 읽는지 글자로 못 찾음, 또는 폴더 통째 읽기 → 모름 → 전체
  const dyn = heavyDeps(["test-data/d.test.mjs"], () => "const t = fs.readFileSync(path.join(dir, name));", ["test-data/**"]);
  assert.match(dyn.unknown, /글자로 못 정함/);
  const dir = heavyDeps(["test-data/e.test.mjs", "fixtures/a.csv"], () => 'for (const f of fs.readdirSync("fixtures")) fs.readFileSync("fixtures/a.csv");', ["test-data/**"]);
  assert.match(dir.unknown, /폴더 통째/);
  assert.equal(decide({ changed: ["src/other.mjs"], lightPaths: LIGHT, dataPaths: [], event: "pull_request", mode: "data-only", deps: dyn }).full, true);
  // [실패] 데이터 테스트가 읽던 파일·불러 쓰던 모듈을 지움 → 전체(2.127.0 Claude 검수 지적 3). CLI는 HEAD 목록 + 바뀐(지운) 파일을 넘긴다.
  const DEL = { "tests/data.test.mjs": 'readFileSync("config/a.json"); readFileSync("config/rules.json"); import { y } from "../src/y.mjs";', "config/a.json": "{}" };
  const delRead = (f) => { if (!(f in DEL)) throw new Error("ENOENT"); return DEL[f]; };
  const del = heavyDeps(["tests/data.test.mjs", "config/a.json", "config/rules.json", "src/y.mjs"], delRead, ["tests/**"]);
  assert.deepEqual(del.get("config/rules.json"), ["tests/data.test.mjs"], "지운 파일도 목록에 있으면 이어짐");
  assert.match(del.unknown, /src\/y\.mjs를 못 읽음/, "지운 JS 모듈은 못 읽어 모름");
  assert.equal(decide({ changed: ["config/rules.json"], lightPaths: LIGHT, dataPaths: [], event: "pull_request", mode: "data-only", deps: del }).full, true);
  // [겹침] 상대 import가 있는 모듈이 계산한 경로로 읽음 → 모름 → 전체(import 글자를 '읽는 파일'로 세지 않음, 2.127.0 Claude 검수 지적 4)
  const LD = {
    "tests/data.test.mjs": 'import { load } from "../src/lib/loader.mjs";',
    "src/lib/loader.mjs": 'import { u } from "./util.mjs";\nexport const load = (n) => fs.readFileSync(new URL(`../../config/${n}.json`, import.meta.url));',
    "src/lib/util.mjs": "export const u = 1;", "config/rules.json": "{}",
  };
  const ld = heavyDeps(Object.keys(LD), (f) => LD[f] ?? "", ["tests/**/*.test.mjs"]);
  assert.match(ld.unknown ?? "", /loader\.mjs: 읽는 파일을 글자로 못 정함/);
  assert.equal(decide({ changed: ["config/rules.json"], lightPaths: LIGHT, dataPaths: [], event: "pull_request", mode: "data-only", deps: ld }).full, true);
  // [경계] 읽기 인자 꼴: 글자·new URL(글자, import.meta.url)·path.join(__dirname, 글자)는 정해짐, 변수·템플릿·없는 파일은 모름
  const SET = new Set(["config/rules.json", "src/lib/x.json"]);
  assert.equal(staticReadPath('"config/rules.json"', "src/lib/m.mjs", SET), "config/rules.json");
  assert.equal(staticReadPath('path.join(__dirname, "x.json")', "src/lib/m.mjs", SET), "src/lib/x.json");
  assert.equal(staticReadPath('resolve(ROOT, "config", "rules.json")', "src/lib/m.mjs", SET), "config/rules.json");
  assert.equal(staticReadPath('new URL("./x.json", import.meta.url)', "src/lib/m.mjs", SET), "src/lib/x.json");
  for (const a of ["RULES", "`config/${x}`", '"nope.json"', 'new URL("./x.json", base)', 'path.join(dir, "x.json")']) assert.equal(staticReadPath(a, "src/lib/m.mjs", SET), null, a);
  // [경로] 자식 프로세스·워커로 다른 스크립트를 돌림, package.json에 없는 패키지 이름(작업 공간·tsconfig 별칭) → 모름 → 전체(2.127.0 스스로 찾은 구멍)
  const sp = heavyDeps(["test-data/s.test.mjs"], () => 'import { execFileSync } from "node:child_process";\nexecFileSync("node", ["scripts/x.mjs"]);', ["test-data/**"], new Set());
  assert.match(sp.unknown ?? "", /따로 실행/);
  const wk = heavyDeps(["test-data/w.test.mjs"], () => 'const w = new Worker(new URL("./w.mjs", import.meta.url));', ["test-data/**"], new Set());
  assert.match(wk.unknown ?? "", /따로 실행/);
  const BARE_IMPORTS = 'import { test } from "node:test";\nimport fs from "fs";\nimport fp from "lodash/fp";\nimport s from "@scope/pkg/sub";';
  assert.equal(heavyDeps(["test-data/p.test.mjs"], () => BARE_IMPORTS, ["test-data/**"], new Set(["lodash", "@scope/pkg"])).unknown, undefined, "내장·package.json 패키지");
  assert.match(heavyDeps(["test-data/p.test.mjs"], () => BARE_IMPORTS + '\nimport l from "@lib/x";', ["test-data/**"], new Set(["lodash", "@scope/pkg"])).unknown ?? "", /@lib\/x가 package\.json에 없음/);
  assert.match(heavyDeps(["test-data/p.test.mjs"], () => 'import u from "my-workspace-pkg";', ["test-data/**"], new Set()).unknown ?? "", /package\.json에 없음/, "작업 공간 저장소(이름 목록 비움)");
  assert.equal(heavyDeps(["test-data/p.test.mjs"], () => 'import u from "whatever";', ["test-data/**"]).unknown, undefined, "package.json을 못 읽으면 이름 확인 안 함(예전 동작)");
  // [경로] 파이썬 데이터 테스트가 있으면 모름 → 전체, 테스트 실행 설정 변경 → 전체(2.127.0 Claude 검수 지적 5)
  const pyd = heavyDeps(["tests/test_rules.py", "config/rules/a.yaml", "app/page.tsx"], () => 'for p in (ROOT/"config"/"rules").glob("*.yaml"): p.read_text()', []);
  assert.match(pyd.unknown ?? "", /파이썬 데이터 테스트 쪽 tests\/test_rules\.py/);
  for (const src of ['for f in os.listdir("config"): pass', 'open(f"config/{name}.yaml")', 'open("config/{}.yaml".format(n))', 'p = "config/{}.yaml".format(n)\nopen(p)', 'subprocess.run(["node", "x.mjs"])', 'for f in (ROOT / "docs").iterdir(): pass'])
    assert.match(heavyDeps(["tests/test_x.py"], () => src, []).unknown ?? "", /글자로 못 정함/, src);
  // 글자로 적힌 경로만 읽는 파이썬 테스트(시험장 test/test_docs.py 모양)는 모름이 아님 — heavyRefs가 그 테스트만 골라 돌림
  assert.equal(heavyDeps(["test/test_docs.py"], () => 'text = (ROOT / "docs/ui-notes.md").read_text(encoding="utf-8")\nassert "배너 문구" in text', ["test/**"]).unknown, undefined);
  const dp = (changed, dd = deps) => decide({ changed, lightPaths: ["app/**"], dataPaths: [], event: "pull_request", mode: "data-only", deps: dd });
  assert.equal(dp(["config/rules/a.yaml"], pyd).full, true);
  for (const f of ["pytest.ini", "setup.cfg", "tox.ini", "vitest.config.ts", "packages/a/jest.config.js", "tsconfig.json", "tsconfig.test.json", "yarn.lock", ".mocharc.yml"]) assert.equal(dp([f]).full, true, f);
  assert.match(dp(["vitest.config.ts"]).why, /테스트 실행 설정 변경/);
  assert.equal(dp(["src/text.mjs"]).full, false, "설정이 아닌 무관한 코드는 그대로 건너뜀");
  // [경로] 숨은 읽기(import.meta.glob·createRequire·dotenv), JS가 아닌 데이터 테스트(셸), .env 변경 → 전체(2.127.0 스스로 찾은 구멍)
  for (const src of ['const m = import.meta.glob("../data/*.json");', 'const req = createRequire(import.meta.url); req("./x.json");', 'import "dotenv/config";']) {
    assert.match(heavyDeps(["test-data/h.test.mjs"], () => src, ["test-data/**"], new Set(["dotenv"])).unknown ?? "", /숨은 방법|폴더 통째/, src);
  }
  assert.match(heavyDeps(["test-data/run.sh", "test-data/a.test.mjs"], (f) => (f.endsWith(".mjs") ? "" : "node scripts/x.mjs"), ["test-data/**"]).unknown ?? "", /JS가 아닌 데이터 테스트 test-data\/run\.sh/);
  assert.equal(heavyDeps(["test-data/a.test.mjs", "test-data/fixture.json", "test-data/README.md"], () => "", ["test-data/**"]).unknown, undefined, "데이터 폴더의 json·md는 테스트가 아님");
  assert.equal(dp([".env.test"]).full, true);
  // [경로] tests/ 밖 heavyTestPaths 파이썬 데이터 테스트가 글자로 읽는 파일 → 그 테스트를 골라 돌림(2.127.0 Claude 검수 지적 6)
  const OUT = { "checks/test_rules.py": 'open("config/rules.yaml").read()' };
  const outRefs = heavyRefs(["checks/test_rules.py", "config/rules.yaml", "app/page.tsx"], (f) => OUT[f] ?? "", ["checks/**/*.py"]);
  assert.deepEqual(outRefs.get("config/rules.yaml"), ["checks/test_rules.py"]);
  assert.equal(heavyRefs(["checks/test_rules.py", "config/rules.yaml"], (f) => OUT[f] ?? "").has("config/rules.yaml"), false, "heavyTestPaths를 안 넘기면 예전처럼 tests/만");
  const outD = decide({ changed: ["config/rules.yaml"], lightPaths: ["app/**"], dataPaths: [], event: "pull_request", mode: "data-only", deps: new Map(), refs: outRefs, heavyGlobs: ["checks/**/*.py"] });
  assert.deepEqual([outD.full, outD.tests], [false, ["checks/test_rules.py"]]);
  // [빈 값] 아무것도 안 읽는 테스트(시험장 prices.test)는 모름이 아님
  assert.equal(deps.unknown, undefined);
  // [잘림] 설정 파일(ALWAYS)은 모드와 상관없이 전체
  assert.equal(d(["package.json"]).full, true);
});

test("2.127.0 (Claude 검수 지적 3): 데이터만 기준 모드 CLI — 데이터 테스트가 읽던 파일을 지우면 전체, 무관한 코드만 바꾸면 건너뜀", () => {
  const { d, g } = repo({
    "tests/data.test.mjs": 'import fs from "node:fs";\nfs.readFileSync("config/a.json"); fs.readFileSync("config/rules.json");\n',
    "config/a.json": "{}", "config/rules.json": "{}", "src/text.mjs": "export const t = 1;\n",
  }, ["public/**"]);
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ lightTestPaths: ["public/**"], lightMode: "data-only", heavyTestPaths: ["tests/**"] }));
  g("commit", "-qam", "data-only"); g("checkout", "-q", "main"); g("merge", "-q", "pr"); g("checkout", "-q", "pr");
  g("rm", "-q", "config/rules.json"); g("commit", "-qm", "rm");
  assert.equal(cli(d).full, "true", "지운 파일을 아직 읽는 데이터 테스트");
  g("checkout", "-q", "main"); g("checkout", "-qb", "pr2");
  fs.writeFileSync(path.join(d, "src/text.mjs"), "export const t = 2;\n"); g("commit", "-qam", "text");
  assert.equal(cli(d).full, "false", "데이터와 무관한 코드");
});

test("2.127.0 (따로 띄운 점검이 찾은 구멍 1~8): 데이터만 기준 모드가 allow보다 덜 돌리는 경우가 없음", () => {
  const L = ["app/**"];
  const both = (F, changed, heavy, pkg = new Set()) => {
    const files = [...new Set([...Object.keys(F), ...changed])];
    const rd = (f) => { if (!(f in F)) throw new Error("ENOENT"); return F[f]; };
    const base = { changed, lightPaths: L, dataPaths: [], event: "pull_request", refs: heavyRefs(files, rd, heavy), deps: heavyDeps(files, rd, heavy, pkg), heavyGlobs: heavy };
    return { allow: decide({ ...base, mode: "allow" }).full, data: decide({ ...base, mode: "data-only" }) };
  };
  const full = (r, msg) => { assert.equal(r.allow, true, msg); assert.equal(r.data.full, true, `${msg}: ${r.data.why}`); };
  // [되풀이] 1 파이썬 테스트가 불러 쓰는 저장소 .py 모듈(상대 import 포함)이 글자로 읽는 파일
  const PY = { "tests/test_signal.py": "from quant.signal import threshold\n", "quant/signal.py": 'import json\nfrom . import util\ndef threshold(): return json.load(open("config/thresholds.json"))\n', "quant/util.py": 'X = open("config/u.json").read()\n', "quant/__init__.py": "", "config/thresholds.json": "{}", "config/u.json": "{}" };
  full(both(PY, ["config/thresholds.json"], ["tests/**"]), "파이썬 모듈이 읽는 설정");
  full(both(PY, ["config/u.json"], ["tests/**"]), "상대 import(from . import util)로 이어진 모듈");
  assert.deepEqual(pyImports("from quant.signal import threshold\nimport os, json\nfrom .sub import a as b", "tests/test_x.py", new Set(["quant/signal.py", "tests/sub.py"])).sort(), ["quant/signal.py", "tests/sub.py"]);
  // [잘림] 2 파이썬 잠금·버전 파일, 5 vite 설정, 하위 package.json, 워크플로·액션, 7 스냅샷
  for (const f of ["uv.lock", "poetry.lock", "Pipfile.lock", ".python-version", ".tool-versions", "environment.yml", "vite.config.ts", "lib/core/package.json", ".github/actions/setup/action.yml", "tests/__snapshots__/p.test.ts.snap", "tests/__snapshots__/test_p.ambr"])
    full(both({ "tests/p.test.mjs": "", [f]: "x" }, [f], ["tests/**/*.test.mjs"]), f);
  // [경계] 3 import 괄호 안 주석·JSDoc, 확장자 없는 import → 끝까지 따라감
  const CM = { "tests/p.test.mjs": 'import {\n  average, // mean\n  /** sum */ sum,\n} from "../src/stats";\n', "src/stats.ts": 'import { m } from "./math.mjs";', "src/math.mjs": "", "src/other.mjs": "" };
  full(both(CM, ["src/math.mjs"], ["tests/**"]), "주석 든 import의 다음 단계");
  assert.equal(both(CM, ["src/other.mjs"], ["tests/**"]).data.full, false, "무관한 파일은 그대로 건너뜀");
  assert.equal(stripJsComments('const u = "http://x"; // c\n/* a\nb */ x'), 'const u = "http://x"; \n\n x');
  // [실패] 4 계산한 경로의 require·import() → 모름
  for (const src of ['const s = require(path.join(__dirname, "../src/strategy.js"));', 'const m = await import(pathToFileURL(path.resolve("src/s.mjs")).href);'])
    full(both({ "tests/p.test.mjs": src, "src/strategy.js": "", "src/s.mjs": "" }, ["src/strategy.js"], ["tests/**"]), src);
  assert.equal(both({ "tests/p.test.mjs": 'const a = require("../src/a.js"); const b = await import(`../src/b.mjs`);', "src/a.js": "", "src/b.mjs": "", "src/c.mjs": "" }, ["src/c.mjs"], ["tests/**"]).data.full, false, "글자 하나짜리 require·import()는 따라감");
  // [순서] 5 vitest 설정이 적은 setupFiles는 출발점에서 이어짐
  full(both({ "tests/a.test.ts": 'import { x } from "../src/x";', "src/x.ts": "", "vitest.config.ts": "export default { test: { setupFiles: ['./test/setup.ts'] } }", "test/setup.ts": "" }, ["test/setup.ts"], ["tests/**"]), "setupFiles");
  // [겹침] 6 작업 공간(workspace:·file:·link:) 패키지는 바깥 패키지가 아님
  assert.deepEqual([...externalPackages({ dependencies: { a: "1", "@acme/core": "workspace:*", b: "file:../b" }, devDependencies: { c: "link:x", d: "^2" } })].sort(), ["a", "d"]);
  full(both({ "tests/p.test.mjs": 'import { score } from "@acme/core";', "packages/core/src/index.mjs": "" }, ["packages/core/src/index.mjs"], ["tests/**"], externalPackages({ dependencies: { "@acme/core": "workspace:*" } })), "pnpm workspace:*");
  // [없음] 7 heavyTestPaths 없음 → 모름
  full(both({ "tests/p.test.mjs": 'import { s } from "../src/s.mjs";', "src/s.mjs": "" }, ["src/s.mjs"], []), "heavyTestPaths 없음");
  // [경로] 8 파이썬 + 잇기·% 경로, 테스트 폴더 기준 상대 경로
  full(both({ "tests/test_r.py": 'json.load(open("config/" + n + ".json"))', "config/rules.json": "{}" }, ["config/rules.json"], ["tests/**/*.py"]), "+ 잇기");
  full(both({ "tests/test_r.py": 'open("config/%s.json" % n)', "config/rules.json": "{}" }, ["config/rules.json"], ["tests/**/*.py"]), "% 잇기");
  const gold = both({ "tests/test_g.py": 'HERE = Path(__file__).parent\n(HERE / "golden/out.json").read_text()', "tests/golden/out.json": "a" }, ["tests/golden/out.json"], ["tests/**/*.py"]);
  assert.deepEqual([gold.data.full, gold.data.tests], [false, ["tests/test_g.py"]], "테스트 폴더 기준 → 그 테스트를 골라 돌림");
  // 2.151.0: .csv는 데이터 파일(화면 시안 검사와 같은 한 규칙) → 고른 테스트가 아니라 전체
  const goldCsv = both({ "tests/test_g.py": 'HERE = Path(__file__).parent\n(HERE / "golden/out.csv").read_text()', "tests/golden/out.csv": "a" }, ["tests/golden/out.csv"], ["tests/**/*.py"]);
  assert.equal(goldCsv.data.full, true, "2.151.0 .csv는 데이터 파일 → 전체");
  // [빈 값] 화면 경로 파일이라도 데이터 테스트가 불러 쓰면 전체(데이터만 기준 모드)
  assert.equal(both({ "tests/p.test.mjs": 'import { c } from "../app/const.mjs";', "app/const.mjs": "" }, ["app/const.mjs"], ["tests/**"]).data.full, true, "화면 경로인데 데이터 테스트가 불러 씀(allow는 예전처럼 건너뜀)");
  // [실패] 파이썬이 변수 경로로 읽음(open(ROOT / p)·read_csv(변수)·Path(x).read_text()) → 모름 → 전체(Claude 검수 지적 8)
  full(both({ "tests/test_rules.py": 'm = json.load(open(ROOT / "config" / "manifest.json"))\nfor p in m["files"]: yaml.safe_load(open(ROOT / p))', "config/manifest.json": "{}", "config/rules.yaml": "" }, ["config/rules.yaml"], ["tests/**/*.py"]), "open(ROOT / p)");
  for (const src of ["df = pd.read_csv(path_var)", "x = Path(x).read_text()", "a = np.load(path)", "con = sqlite3.connect(db_path)", "con = duckdb.connect(DB)"])
    assert.match(heavyDeps(["tests/test_r.py"], () => src, ["tests/**/*.py"]).unknown ?? "", /글자로 못 정함/, src);
  for (const src of ['df = pd.read_csv("data/a.csv")', 'with open("a.json") as f: d = json.load(f)', 't = (ROOT / "docs/ui-notes.md").read_text(encoding="utf-8")', 'open(os.path.join(ROOT, "a.json"))'])
    assert.equal(heavyDeps(["tests/test_r.py"], () => src, ["tests/**/*.py"]).unknown, undefined, src);
  // [겹침] 파이썬 테스트가 글자로 읽는 화면 경로 파일 → 데이터만 기준 모드도 그 테스트만 골라 돌림(설명대로, Claude 검수 지적 8의 2)
  const ui = both({ "tests/test_ui.py": 'open("app/page.tsx").read()', "app/page.tsx": "" }, ["app/page.tsx"], ["tests/**/*.py"]);
  assert.deepEqual([ui.allow, ui.data.full, ui.data.tests], [false, false, ["tests/test_ui.py"]]);
  // 화면 경로 밖 파일을 파이썬 테스트가 글자로 읽으면 데이터만 기준 모드는 그 테스트만 골라 돌림(allow는 전체)
  const cf = both({ "tests/test_c.py": 'open("config/a.yaml").read()', "config/a.yaml": "" }, ["config/a.yaml"], ["tests/**/*.py"]);
  assert.deepEqual([cf.allow, cf.data.full, cf.data.tests], [true, false, ["tests/test_c.py"]]);
  assert.ok(RUNNER_CONFIG.includes("uv.lock"));
});

test("2.130.0 자동(기본): 목록을 만들면 데이터만 기준, 못 만들면 화면 경로 기준(지금보다 느려지지 않음)", () => {
  assert.equal(lightModeOf({}), "auto");
  assert.equal(lightModeOf({ lightMode: "allow" }), "allow");
  assert.equal(lightModeOf({ lightMode: "data-only" }), "data-only");
  const lp = ["src/ui/**"], hg = ["test-data/**"];
  const files = { "test-data/a.test.mjs": 'import { f } from "../src/data/f.mjs";', "src/data/f.mjs": "export const f = 1;", "src/tools/x.mjs": "export const x = 1;", "src/ui/v.tsx": "" };
  const deps = heavyDeps(Object.keys(files), (f) => files[f], hg);
  assert.equal(deps.unknown, undefined);
  const run = (changed, d) => decide({ changed, lightPaths: lp, event: "pull_request", mode: "auto", deps: d, heavyGlobs: hg });
  // 목록이 있으면: 데이터와 무관한 코드는 건너뜀(데이터만 기준), 데이터 테스트가 불러 쓰는 화면 파일은 전체
  assert.equal(run(["src/tools/x.mjs"], deps).full, false);
  const uiUsed = { ...files, "test-data/a.test.mjs": 'import "../src/ui/v.tsx";' };
  assert.equal(run(["src/ui/v.tsx"], heavyDeps(Object.keys(uiUsed), (f) => uiUsed[f], hg)).full, true);
  // 목록을 못 만들면: 화면 경로만 바뀌면 건너뜀(예전 그대로), 그 밖은 전체
  const unk = new Map(); unk.unknown = "모름";
  assert.equal(run(["src/ui/v.tsx"], unk).full, false);
  assert.equal(run(["src/tools/x.mjs"], unk).full, true);
  assert.equal(run(["src/tools/x.mjs"], null).full, true);
  // 명시한 data-only는 그대로 엄격: 모르면 전체
  assert.equal(decide({ changed: ["src/tools/x.mjs"], lightPaths: lp, event: "pull_request", mode: "data-only", deps: unk, heavyGlobs: hg }).full, true);
});

test("2.130.0 파이썬 읽기 판단이 덜 겁먹음(퀀트 실측): 함수 만들기·서버 DB 연결·저장소 load 함수·root 이름은 모름으로 안 봄", () => {
  assert.equal(pyDynamicRead("def connect(url: str | None):\n    return psycopg.connect(url)\n"), "");
  assert.equal(pyDynamicRead("def load(conn, market):\n    pass\nrows = load(conn, m)\n"), "");
  assert.equal(pyDynamicRead("x = KI.load(store, 'etf')\n"), "");
  assert.notEqual(pyDynamicRead("con = sqlite3.connect(path)\n"), "");
  assert.notEqual(pyDynamicRead("a = np.load(p)\n"), "");
  assert.notEqual(pyDynamicRead("a = open(p).read()\n"), "");
  assert.deepEqual([...pyDirNames('root = Path(__file__).resolve().parents[1]\nhere = Path(__file__).parent\nx = foo()\n')].sort(), ["here", "root"]);
  assert.equal(pyDynamicRead('root = Path(__file__).resolve().parents[1]\nlab = (root / "docs/LAB.md").read_text()\n'), "");
  assert.notEqual(pyDynamicRead('lab = (other / "docs/LAB.md").read_text()\n'), "");
  // 글자 잇기 자체는 읽기 호출 인자일 때만 모름
  assert.equal(pyDynamicRead('label = t + "-01"\n'), "");
  assert.notEqual(pyDynamicRead('df = pd.read_csv(t + "-01.csv")\n'), "");
});

test("2.130.0 (Claude 검수 지적 1): 목록 밖 읽기 함수에 계산한 경로(경로처럼 보이는 글자)를 넘기면 모름 → 자동 모드도 전체", () => {
  const cases = ['cfg.read(f"config/{env}.ini")', 'pl.scan_parquet(f"config/{name}.parquet")', 'load_workbook("config/" + name + ".xlsx")', 'from numpy import load\nload(f"config/{n}.npy")', 'p = "config/%s.yaml" % n', 'x = "{}.csv".format(n)',
    // 재검수 지적: '/' 없는 긴 확장자(.parquet 7글자·.feather)도 경로로 봄
    'pl.scan_parquet(os.path.join("store", f"{n}.parquet"))', 'pl.scan_parquet("store_" + n + ".parquet")', 'pd.read_feather_x(f"{n}.feather")'];
  for (const src of cases) {
    const files = { "tests/test_x.py": src, "config/a.ini": "" };
    const deps = heavyDeps(Object.keys(files), (f) => files[f], ["tests/**"]);
    assert.match(deps.unknown ?? "", /경로를 계산해 만듦/, src);
    const r = decide({ changed: ["config/a.ini"], lightPaths: ["app/**"], event: "pull_request", mode: "auto", deps, heavyGlobs: ["tests/**"] });
    assert.equal(r.full, true, src);
  }
  // 경로처럼 안 보이는 글자 잇기·형식 문자열은 모름 아님(퀀트 `t + "-01"`)
  for (const src of ['label = t + "-01"', 'print(f"{x:.2f} 완료")', 's = f"{a}-{b}"']) assert.equal(pyDynamicRead(src), "", src);
});

test("2.142.0 퀀트 #567: 이번 새 파일을 lightTestPaths에 더하기만 한 impact-map 변경은 전체 테스트를 부르지 않음", async () => {
  const { impactGrowthOnly, decide: dec } = await import("./tests-needed.mjs");
  const base = { lightTestPaths: ["app/**", "tests/lab*.test.mjs"], dataPaths: ["lib/db/**"], uiPaths: ["app/**/*.tsx"], rules: [{ a: 1 }] };
  const head = { ...base, lightTestPaths: [...base.lightTestPaths, "lib/labPlan.ts"] };
  const changed = ["docs/impact-map.json", "lib/labPlan.ts", "tests/labplan.test.mjs"];
  const g = impactGrowthOnly({ base, head, changed });
  assert.equal(g.ok, true);
  const r = dec({ changed, lightPaths: head.lightTestPaths, dataPaths: base.dataPaths, event: "pull_request", impactGrew: g.ok });
  assert.equal(r.full, false, r.why);
  assert.equal(dec({ changed, lightPaths: head.lightTestPaths, dataPaths: base.dataPaths, event: "pull_request" }).full, true, "예전: impact-map 변경이면 전체");
  // 좁게 본다: 넓은 경로, 이번에 안 바꾼 파일, 지운 항목, 다른 키 변경, 데이터 경로 파일은 전체
  assert.equal(impactGrowthOnly({ base, head: { ...base, lightTestPaths: [...base.lightTestPaths, "lib/**"] }, changed }).ok, false, "와일드카드");
  assert.equal(impactGrowthOnly({ base, head: { ...base, lightTestPaths: [...base.lightTestPaths, "lib/other.ts"] }, changed }).ok, false, "이번에 안 바꾼 파일");
  assert.equal(impactGrowthOnly({ base, head: { ...base, lightTestPaths: ["lib/labPlan.ts"] }, changed }).ok, false, "앞 항목 지움");
  assert.equal(impactGrowthOnly({ base, head: { ...head, dataPaths: [] }, changed }).ok, false, "dataPaths 변경");
  assert.equal(impactGrowthOnly({ base, head: { ...head, rules: [] }, changed }).ok, false, "rules 변경");
  assert.equal(impactGrowthOnly({ base: null, head, changed }).ok, false, "기준 판 못 읽음");
  const dataHead = { ...base, lightTestPaths: [...base.lightTestPaths, "lib/db/x.ts"] };
  const ch2 = ["docs/impact-map.json", "lib/db/x.ts"];
  assert.equal(impactGrowthOnly({ base, head: dataHead, changed: ch2 }).ok, true);
  assert.equal(dec({ changed: ch2, lightPaths: dataHead.lightTestPaths, dataPaths: base.dataPaths, event: "pull_request", impactGrew: true }).full, true, "더한 파일이 데이터 경로면 여전히 전체");
});
