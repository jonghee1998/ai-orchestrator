// 2.151.0 '데이터 파일인가' 한 규칙 재발 방지. 계기: 12-22 주간 점검 — 화면 시안 쪽 목록(package.json·테스트를 데이터로 셈)과
// 테스트 고르기 쪽 목록(api 폴더를 데이터로 셈)이 같은 파일에 다른 답을 냈다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isDataFile, dataFileReason, normPath, pathHit, ENGINE_DATA_RULES, projectDataGlobs } from "./data-files.mjs";
import { mockupProblems, mockupOutside, isNotScreenFile, mockupForbidden } from "./mockup.mjs";
import { decide, lightCoversData } from "./tests-needed.mjs";
import * as C from "./core.mjs";

// 퀀트 docs/impact-map.json(12-22) 그대로 — DB 라이브러리 12개를 dataPaths에 적음.
const QUANT = {
  uiPaths: ["app/**/*.tsx", "app/**/*.css", "components/**"],
  lightTestPaths: ["app/**/*.tsx", "app/**/*.css", "components/**", "public/**", "docs/**", "*.md", "scripts/screens/**", "tests/*.test.mjs", "lib/format.ts"],
  dataPaths: ["quant/**", "lib/auth/sql.ts", "lib/auth/store.ts", "lib/auth/http.ts", "lib/detail.ts", "lib/events.ts", "lib/filings.ts", "lib/filingsView.ts", "lib/macroFresh.ts", "lib/source.ts", "lib/status.ts", "lib/storage.ts", "lib/streak.ts", "db/**", "tests/fixtures/**", "tests/integration/**", "app/api/**"],
  heavyTestPaths: ["tests/**/*.py", "tests/fixtures/**"],
};
const SANDBOX = { uiPaths: ["src/ui/**"], lightTestPaths: ["canary/**", "src/ui/**", "test/ui-*.test.mjs", "docs/**", "*.md"], dataPaths: ["src/data/**", "test-data/**"], heavyTestPaths: ["test-data/**"], lightMode: "data-only" };

test("데이터 파일: api 경로·DB·마이그레이션·픽스처·파이썬·SQL·데이터 형식·requirements (엔진 기본, 저장소 설정 없이)", () => {
  for (const f of ["app/api/me/route.ts", "src/app/api/x/route.ts", "api/handler.js", "db/schema.ts", "src/db/client.ts", "tests/db/admin.test.mjs",
    "database/seed.ts", "supabase/functions/a.ts", "x/migrations/1.sql", "prisma/migration/2.ts", "tests/fixtures/a.json", "fixture/b.json",
    "data/prices.csv", "src/data/prices.mjs", "datasets/a.json", "dataset/b.txt",
    "quant/a.py", "nb/explore.ipynb", "q/x.sql", "reports/a.csv", "out/b.tsv", "c.parquet", "d.feather", "local.db", "e.sqlite", "f.sqlite3", "g.pkl", "h.h5",
    "requirements.txt", "requirements-dev.txt", "svc/requirements.txt"]) {
    assert.equal(isDataFile(f), true, f);
    assert.match(dataFileReason(f), /^엔진 기본/, f);
  }
});

test("데이터 파일 아님: 화면·화면 부품·문서·package.json·테스트 파일·스크립트·api 닮은 이름", () => {
  for (const f of ["app/lab/page.tsx", "app/data/page.tsx", "components/data/Table.tsx", "lib/data/x.ts", "src/components/Card.tsx", "docs/PM_HANDOFF.md",
    "package.json", "package-lock.json", "pyproject.toml", ".env.local", "src/lib/x.test.ts", "tests/ui.test.mjs", "spec/a.spec.ts", "scripts/build.mjs",
    "scripts/screens/fixtures.mjs", "src/rapi/x.ts", "src/apis/x.ts", "foomigrations/x.ts", "xfixtures/a.json", "src/dbx/a.ts", "api.md", "db.md.txt",
    "notes/requirements.md"]) {
    assert.equal(isDataFile(f), false, f);
    assert.equal(dataFileReason(f), null, f);
  }
});

test("저장소 설정: dataPaths(퀀트 DB 라이브러리 12개)·heavyTestPaths도 데이터, 이유는 그 글롭", () => {
  for (const f of ["lib/streak.ts", "lib/auth/sql.ts", "lib/storage.ts", "tests/integration/x.test.ts"]) assert.equal(isDataFile(f, QUANT), true, f);
  assert.equal(dataFileReason("lib/streak.ts", QUANT), "lib/streak.ts");
  assert.equal(dataFileReason("tests/integration/x.test.ts", QUANT), "tests/integration/**");
  assert.equal(isDataFile("lib/format.ts", QUANT), false, "목록에 없는 lib 파일");
  assert.equal(isDataFile("test-data/case.json", SANDBOX), true, "heavyTestPaths(데이터 테스트 자체)");
  assert.equal(isDataFile("lib/streak.ts"), false, "설정 없으면 lib 파일은 데이터 아님");
  assert.deepEqual(projectDataGlobs({ dataPaths: ["a/**", "", null, 3], heavyTestPaths: "x" }), ["a/**"], "빈 값·글자 아님·목록 아님은 버림");
  assert.equal(isDataFile("a/b.ts", { dataPaths: "a/**" }), false, "목록이 아니면 무시");
});

test("[경계] 이상한 경로: 빈 값·null·숫자·'./'·'../'·윈도 '\\'·대문자·폴더 경로·아주 긴 경로", () => {
  for (const v of ["", null, undefined, "./", "././"]) assert.equal(isDataFile(v), false, String(v));
  assert.equal(isDataFile(123), false, "숫자");
  assert.equal(isDataFile("../"), false, "'../'만");
  assert.equal(isDataFile("../x.py"), true, "'../' 뒤 .py");
  assert.equal(isDataFile("./db/a.ts"), true, "앞 './'");
  assert.equal(normPath("app\\api\\me\\route.ts"), "app/api/me/route.ts");
  assert.equal(isDataFile("app\\api\\me\\route.ts"), true, "윈도 '\\'");
  assert.equal(isDataFile("lib\\streak.ts", QUANT), true, "윈도 '\\' + 저장소 글롭");
  for (const f of ["DB/x.ts", "SRC/DATA/X.TS", "X.SQL", "App/API/r.ts", "Requirements.TXT", "q.Py"]) assert.equal(isDataFile(f), true, `대문자 ${f}`);
  assert.equal(isDataFile("LIB/STREAK.TS", QUANT), false, "저장소 글롭은 적은 그대로(대소문자 구분)");
  assert.equal(isDataFile("quant/", QUANT), true, "폴더 경로(끝 '/')");
  assert.equal(isDataFile("quant", QUANT), true, "폴더 경로('/' 없음)");
  assert.equal(pathHit("src/ui/", ["src/ui/**/*.tsx"]), "src/ui/**/*.tsx", "폴더는 안의 화면 파일로 맞춰 봄");
  assert.equal(pathHit("lib/format.ts", ["lib/**/*.tsx"]), null, "확장자 있는 파일은 폴더로 보지 않음");
  const deep = `${"a/".repeat(5000)}x.ts`;
  const t0 = Date.now();
  assert.equal(isDataFile(deep), false);
  assert.equal(isDataFile(`${"a/".repeat(5000)}api/x.ts`), true);
  assert.equal(isDataFile(`${"a".repeat(100000)}.csv`), true);
  assert.ok(Date.now() - t0 < 1000, "긴 경로도 금방");
  for (let i = 0; i < 3; i++) assert.deepEqual([isDataFile("app/api/a.ts"), isDataFile("app/a.tsx")], [true, false], "되풀이해도 같은 답(정규식 lastIndex 없음)");
  assert.match(dataFileReason("app/api/me/route.ts", QUANT), /^엔진 기본/, "엔진 규칙을 저장소 글롭보다 먼저 봄");
});

// 두 쪽의 '데이터인가' 답: 시안은 '데이터를 건드리지 않는다' 지적, 테스트 고르기는 '데이터를 건드림' 이유, 설정 점검은 lightCoversData.
const mockupSaysData = (f, map) => mockupProblems(C.validatePlan({ kind: "mockup", goal: "g", steps: [{ id: 1, title: "t", task: "고정 글로 화면만", done_when: ["npm run typecheck 통과"], paths: ["app/lab/", f] }] }).plan, map)
  .some((x) => /데이터를 건드리지 않는다/.test(x.body));
const pickerSaysData = (f, map) => /^데이터를 건드림/.test(decide({ changed: [f], lightPaths: ["**"], dataPaths: map.dataPaths ?? [], heavyGlobs: map.heavyTestPaths ?? [], event: "pull_request" }).why);
const checkSaysData = (f, map) => lightCoversData([f], ["**"], map.dataPaths ?? [], map.heavyTestPaths ?? []).length > 0;

test("예전에 어긋나던 경우가 이제 같은 답(시안·테스트 고르기·설정 점검 = isDataFile)", () => {
  // 예전: api 경로는 시안이 몰랐고(화면 파일이면 통과), 테스트 고르기만 데이터로 셈 / .csv·supabase/·하위 db/·.ipynb는 테스트 고르기가 몰랐음
  //       package.json·테스트 파일은 시안만 데이터로 셈(테스트 고르기는 데이터 아님)
  const cases = ["app/api/me/route.ts", "reports/a.csv", "supabase/functions/a.ts", "src/db/client.ts", "nb/x.ipynb", "svc/requirements.txt",
    "package.json", "src/lib/x.test.ts", "tests/ui.test.mjs", "scripts/build.mjs", "app/data/page.tsx", "app/lab/page.tsx", "lib/streak.ts", "tests/fixtures/a.json"];
  for (const map of [{}, QUANT, SANDBOX]) for (const f of cases) {
    const want = isDataFile(f, map);
    assert.equal(mockupSaysData(f, map), want, `시안 ${f}`);
    assert.equal(pickerSaysData(f, map), want, `테스트 고르기 ${f}`);
    assert.equal(checkSaysData(f, map), want, `설정 점검 ${f}`);
  }
  assert.equal(isDataFile("app/api/me/route.ts"), true);
  assert.equal(isDataFile("package.json"), false);
});

test("각자 목적의 추가 규칙은 '데이터'가 아닌 다른 이름으로: 시안은 화면 파일 아님으로 막고, 테스트 고르기는 설정 변경으로 전체", () => {
  for (const f of ["package.json", "package-lock.json", "pyproject.toml", ".env", "src/lib/x.test.ts", "tests/a.mjs", "__tests__/a.js", "scripts/build.mjs"]) {
    assert.equal(isDataFile(f), false, f);
    assert.equal(isNotScreenFile(f), true, f);
    assert.equal(mockupForbidden(f, QUANT), true, f);
    assert.deepEqual(mockupOutside([f], QUANT, { paths: ["app/"] }), [f], `시안 PR에서 막힘 ${f}`);
  }
  for (const f of ["scripts/screens/run.mjs", "app/lab/page.tsx", "app/data/page.tsx", ""]) assert.equal(isNotScreenFile(f), false, f);
  // 데이터이면서 테스트 폴더(tests/test_lab.py): 지적은 '데이터' 하나만(두 번 막지 않음)
  const both = mockupProblems(C.validatePlan({ kind: "mockup", goal: "g", steps: [{ id: 1, title: "t", task: "고정 글로 화면만", done_when: ["npm run typecheck 통과"], paths: ["app/lab/", "tests/test_lab.py"] }] }).plan, QUANT);
  assert.deepEqual(both.map((x) => /데이터를 건드리지 않는다/.test(x.body) ? "data" : /화면 파일이 아니다/.test(x.body) ? "notScreen" : "other"), ["data"], "데이터·테스트 겹치면 데이터 지적 하나");
  const pkg = decide({ changed: ["package.json"], lightPaths: ["**"], dataPaths: [], event: "pull_request" });
  assert.deepEqual([pkg.full, pkg.why], [true, "package.json 변경"], "package.json은 데이터가 아니라 설정 변경으로 전체");
  // 퀀트 /data 주소 화면: 예전 시안 목록은 'data' 폴더라 막았음 → 이제 화면 파일로 통과
  assert.deepEqual(mockupOutside(["app/data/page.tsx"], QUANT, { paths: ["app/"] }), []);
  // api 경로: 화면 경로(uiPaths) 안이어도 데이터가 이긴다
  assert.deepEqual(mockupOutside(["app/api/x/route.tsx"], { uiPaths: ["app/**"] }, { paths: ["app/"] }), ["app/api/x/route.tsx"]);
});

test("엔진 규칙 모양: 이유 문구가 있고 '엔진 기본'으로 시작", () => {
  assert.ok(ENGINE_DATA_RULES.length >= 4 && Object.isFrozen(ENGINE_DATA_RULES));
  for (const r of ENGINE_DATA_RULES) assert.ok(r.re instanceof RegExp && r.re.flags.includes("i") && r.label.startsWith("엔진 기본"));
});

test("원본 검사: 데이터 파일 판단은 data-files.mjs 하나 — 부르는 쪽이 자기 데이터 목록을 다시 만들면 실패", () => {
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
  // 직접 부르는 쪽은 data-files.mjs를 불러 써야 한다
  for (const [f, names] of [["./mockup.mjs", /isDataFile/], ["./tests-needed.mjs", /dataFileReason/]]) {
    const src = read(f);
    assert.match(src, /from "\.\/data-files\.mjs"/, `${f}가 data-files.mjs를 안 불러 씀`);
    assert.match(src, names, f);
  }
  // 엔진 전체(테스트 빼고)에서 데이터 목록의 흔적: 예전 이름, 예전 목록 글롭, 데이터 형식 확장자 목록
  const SIG = /\b(?:DATA_GLOBS|DATA_PATH_RE)\b|"\*\*\/\*\.sql"|"\*\*\/api\/\*\*"|datasets\?|sqlite3\?/;
  const dirs = [["./", (n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs") && n !== "data-files.mjs"], ["../", (n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs")]];
  const bad = [];
  for (const [d, keep] of dirs) for (const n of fs.readdirSync(new URL(d, import.meta.url)).filter(keep)) {
    const src = read(`${d}${n}`);
    if (SIG.test(src)) bad.push(`${d}${n}: ${src.match(SIG)[0]}`);
  }
  assert.deepEqual(bad, [], "자기 데이터 목록을 다시 만든 곳 — data-files.mjs isDataFile·dataFileReason을 쓰세요");
  // 간접으로 부르는 쪽: 설정 점검은 lightCoversData에 heavyTestPaths까지 넘긴다(decide와 같은 규칙)
  assert.match(read("../check-projects.mjs"), /lightCoversData\(files, light, [^\n]*map\.heavyTestPaths/);
});
