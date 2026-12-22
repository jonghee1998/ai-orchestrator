// 2.157.0 '테스트 파일인가' 한 규칙(test-files.mjs) 재발 방지. 계기: 12-22 구조 점검 — 같은 판단이 4벌이라
// PM 미리 검사가 .test.cjs·e2e/·대문자 폴더를 테스트로 못 보고(그래서 돌릴 수 있는 테스트를 안 돌림), 문구 검사는 e2e 테스트의
// '금지 표현 없음' 단언을 문구 위반으로 잡았다. 이 파일: 경우 표 + 부르는 곳이 같은 답 + 자기 정규식을 다시 만들면 실패하는 소스 검사.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isTestPath, inTestDir, isNodeTest } from "./test-files.mjs";
import * as C from "./core.mjs";
import * as CC from "./case-check.mjs";
import { isTestFile, testsReferencing } from "./pm-preflight.mjs";
import { wordingTarget, wordingHits } from "./wording.mjs";
import { isNotScreenFile } from "./mockup.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const TESTS = [
  "tests/a.test.mjs", "test/a.js", "tests/helper.cjs", "src/a.test.cjs", "src/a.spec.ts", "a/b.test.tsx", "x.test.mts", "x.spec.cts",
  "__tests__/Card.jsx", "spec/a.ts", "spec/deep/b.mjs", "e2e/login.ts", "apps/web/e2e/flow.spec.ts", "e2e/helpers/util.js",
  "tests/test_a.py", "test_x.py", "pkg/test_x.py", "x_test.py", "pkg/y_test.py", "tests/conftest.py", "a/b.test.py",
  "Tests/x.py", "E2E/Login.TS", "SRC/A.TEST.CJS", "__TESTS__/x.js", "Spec/A.ts",                                // 대문자
  "tests\\a.test.mjs", "e2e\\login.ts", ".\\tests\\x.py", "./tests/a.js", "././e2e/x.ts",                     // 윈도 '\'·앞 './'
  `${"deep/".repeat(500)}tests/x.test.mjs`, `${"a".repeat(5000)}.test.js`,                                   // 아주 긴 경로
];
const NOT_TESTS = [
  "latest.js", "src/latest.ts", "contest/a.js", "contests/b.ts", "attestation.ts", "src/attest/a.py", "protest_x.ts", "mytests/a.js",
  "testing/a.js", "specs/a.ts", "e2e.ts", "e2e-config.js", "test.js", "spec.ts", "tests.mjs", "x.test", "x.test.md", "x.test.json",
  "tests/README.md", "tests/fixtures/a.json", "e2e/data.csv", "spec/notes.txt", "src/testutil.ts", "test_x.js", "x_test.js",
  "scripts/orch/core.mjs", "src/app/page.tsx", "", null, undefined, 0, "./", "\\",
];

test("2.157.0 테스트 파일 경우 표: 폴더 다섯·이름 꼴·파이썬·대소문자·윈도 경로·긴 경로 / test 글자만 든 이름은 아님", () => {
  for (const f of TESTS) assert.equal(isTestPath(f), true, `테스트여야 함: ${String(f).slice(0, 80)}`);
  for (const f of NOT_TESTS) assert.equal(isTestPath(f), false, `테스트 아님: ${String(f).slice(0, 80)}`);
});

test("2.157.0 inTestDir: 테스트 폴더 안이면 문서·픽스처도(문구 검사용), 아니면 아님", () => {
  for (const f of ["tests/README.md", "tests/fixtures/a.json", "e2e/data.csv", "spec/notes.txt", "Tests\\x.md", "a/__tests__/b.txt"]) assert.equal(inTestDir(f), true, f);
  for (const f of ["latest.md", "contest/a.md", "testing/a.md", "docs/test.md", "", null, undefined]) assert.equal(inTestDir(f), false, String(f));
});

test("2.157.0 isNodeTest: node로 바로 도는 .test·.spec의 mjs·cjs·js만(대소문자·윈도 경로), 빌드·파이썬은 아님", () => {
  for (const f of ["a.test.mjs", "src/a.test.cjs", "x.spec.js", "A.TEST.JS", "tests\\a.test.mjs"]) assert.equal(isNodeTest(f), true, f);
  for (const f of ["a.test.ts", "tests/a.js", "test_a.py", "a.test.mjs.bak", "", null, undefined]) assert.equal(isNodeTest(f), false, String(f));
});

test("2.157.0 부르는 곳이 모두 같은 답: core·case-check·pm-preflight(두 곳)·wording", () => {
  for (const f of [...TESTS, ...NOT_TESTS]) {
    const want = isTestPath(f);
    assert.equal(C.isTestFilePath(f), want, `core ${f}`);
    assert.equal(CC.isTestPath(f), want, `case-check ${f}`);
    assert.equal(isTestFile(f), want, `pm-preflight ${f}`);
  }
  // 최종 동기화 충돌 자동 정리: 테스트면 테스트 덧붙임 정리(e2e/·.cjs·대문자도)
  for (const f of ["e2e/login.ts", "src/a.test.cjs", "Tests/x.py", "spec/a.ts"]) assert.ok(C.autoResolver(f), f);
  assert.equal(C.autoResolver("src/latest.ts"), null);
});

test("2.157.0 넓은 판정도 같은 규칙으로 조립: 문서·테스트(core.isDocLikePath), 화면 파일 아님(mockup.isNotScreenFile)", () => {
  for (const f of TESTS) {
    assert.equal(C.isDocLikePath(f), true, `문서·테스트 ${String(f).slice(0, 60)}`);
    assert.equal(isNotScreenFile(f), true, `화면 아님 ${String(f).slice(0, 60)}`);
  }
  for (const f of ["tests/fixtures/a.json", "e2e/data.csv", "docs/a.ts", "scripts/screens/list.mjs", "a.md", "src/lib/patchnotes.ts"]) assert.equal(C.isDocLikePath(f), true, f);
  for (const f of ["src/latest.ts", "contest/a.js", "src/app/page.tsx", "attestation.ts"]) assert.equal(C.isDocLikePath(f), false, f);
  for (const f of ["tests", "src/__tests__", "e2e", "spec/", "package.json", "scripts/build.mjs"]) assert.equal(isNotScreenFile(f), true, `폴더·설정 ${f}`);
  for (const f of ["src/app/page.tsx", "components/Latest.tsx", "app/contest/page.tsx", "scripts/screens/list.mjs", "", null]) assert.equal(isNotScreenFile(f), false, String(f));
});

test("2.157.0 pm-preflight: 바뀐 파일을 읽는 .test.cjs·e2e·대문자 폴더 테스트도 고름(전에는 놓침)", () => {
  const files = ["src/lib/prices.ts", "src/lib/prices.test.cjs", "e2e/prices.ts", "Tests/prices_check.py", "src/latest.ts", "docs/a.md"];
  const read = (f) => ({ "src/lib/prices.test.cjs": "require('./prices.ts')", "e2e/prices.ts": "import x from '../src/lib/prices.ts'", "Tests/prices_check.py": "# src/lib/prices.ts", "src/latest.ts": "prices.ts" })[f] ?? "";
  assert.deepEqual(testsReferencing(["src/lib/prices.ts"], files, read), ["Tests/prices_check.py", "e2e/prices.ts", "src/lib/prices.test.cjs"]);
  assert.deepEqual(testsReferencing(["src/lib/prices.test.cjs"], files, read), ["src/lib/prices.test.cjs"], "바뀐 테스트 자신");
  assert.deepEqual(testsReferencing([], files, read), []);
});

test("2.157.0 문구 검사: e2e 테스트 안 금지 표현은 안 셈(검수 지시와 같게), 테스트 폴더 문서도 안 셈, 화면 파일은 셈", () => {
  const ui = ["src/**", "e2e/**", "tests/**"];
  assert.equal(wordingTarget("e2e/lab.spec.ts", ui), false);
  assert.equal(wordingTarget("e2e/lab.ts", ui), false, "전에는 문구 검사 대상이었음");
  assert.equal(wordingTarget("tests/README.md", ui), false);
  assert.equal(wordingTarget("src/latest.tsx", ui), true, "test 글자만 든 화면 파일은 그대로 검사");
  const hits = wordingHits({ "e2e/lab.ts": ["expect(page).not.toContainText('다시 배우기')"], "src/app/lab/page.tsx": ["<h1>다시 배우기</h1>"] }, ui);
  assert.deepEqual(hits.map((h) => h.file), ["src/app/lab/page.tsx"]);
});

test("2.157.0 소스 검사: 테스트 파일 정규식은 test-files.mjs 한 곳", () => {
  const own = "test-files.mjs";
  for (const f of fs.readdirSync(HERE).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs") && x !== own)) {
    const src = fs.readFileSync(path.join(HERE, f), "utf8");
    assert.ok(!/__tests__/.test(src.split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n")), `${f}: 테스트 폴더 정규식을 다시 만듦 — test-files.mjs isTestPath를 쓰기`);
    assert.ok(!/\(test\|spec\)\\\.\(/.test(src), `${f}: *.test.*·*.spec.* 정규식을 다시 만듦 — test-files.mjs isTestPath를 쓰기`);
  }
});
