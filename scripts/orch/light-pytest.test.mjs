// 가벼운 검사의 파이썬 테스트 (엔진 2.102.0) 재발 방지 테스트.
// 화면만 바꾼 스텝은 pytest만 깔고 고른 테스트를 돌린다. 패키지가 없어 못 돈 흔적이 있으면 전체 설치 뒤 다시 돌려,
// 결과가 전체 설치 때보다 약해지지 않게 한다(진짜 실패는 그대로, importorskip으로 건너뛴 것도 다시 돎).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pytestSpec, needsFullInstall, main } from "./light-pytest.mjs";

test("requirements.txt에서 pytest 줄만 고른다 (pytest-xdist 등은 아님)", () => {
  assert.equal(pytestSpec("requests>=2.32,<3\npytest>=8,<9\npytest-xdist>=3.6,<4   # 병렬\n"), "pytest>=8,<9");
  assert.equal(pytestSpec("pytest-xdist>=3.6\n# pytest>=7\n"), "pytest");
  assert.equal(pytestSpec("pytest == 8.3.4  # 고정\n"), "pytest==8.3.4");
  assert.equal(pytestSpec("Pytest\n"), "pytest");
  assert.equal(pytestSpec(""), "pytest");
});

test("패키지가 없어서 생긴 결과면 전체 설치로 다시, 진짜 실패·정상 건너뜀은 그대로", () => {
  assert.equal(needsFullInstall(2, "E   ModuleNotFoundError: No module named 'pandas'\n!!! Interrupted: 1 error during collection"), true);
  assert.equal(needsFullInstall(4, "ImportError while loading conftest '/w/tests/conftest.py'."), true);
  assert.equal(needsFullInstall(1, "FAILED tests/t.py::test_a - ModuleNotFoundError: No module named 'numpy'"), true);   // 함수 안에서 늦게 import
  assert.equal(needsFullInstall(2, "ImportError while importing test module '/w/tests/t.py'."), true);
  assert.equal(needsFullInstall(0, "SKIPPED [1] tests/t.py:3: could not import 'pandas': No module named 'pandas'\n1 passed, 1 skipped"), true);   // importorskip
  assert.equal(needsFullInstall(1, "FAILED tests/t.py::test_a - AssertionError: assert 1 == 2"), false);   // 진짜 실패
  assert.equal(needsFullInstall(0, "SKIPPED [1] tests/t.py:3: 휴장일이라 건너뜀\n1 passed, 1 skipped"), false);
  assert.equal(needsFullInstall(0, "42 passed in 0.4s"), false);
  assert.equal(needsFullInstall(5, "no tests ran"), false);
  // 모듈 전체가 importorskip으로 건너뛰어져 모은 테스트 0개(종료 5)여도 패키지 없음 흔적이면 전체 설치(검수 지적 2.102.0)
  assert.equal(needsFullInstall(5, "SKIPPED [1] tests/test_x.py:3: could not import 'torch': No module named 'torch'\n1 skipped in 0.01s"), true);
});

// 가짜 python: pip·pytest 호출을 기록하고, 시나리오대로 답한다(실제 설치·네트워크 없이 흐름만 확인).
function fakeProject(scenario) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lightpy-"));
  const log = path.join(dir, "calls.log");
  const py = path.join(dir, "fake-python");
  fs.writeFileSync(py, `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
const calls = fs.readFileSync(${JSON.stringify(log)}, "utf8");
const full = calls.includes("pip install -r");
if (args[1] === "pip") process.exit(0);
const sc = ${JSON.stringify(scenario)};
if (sc === "pass") { console.log("42 passed"); process.exit(0); }
if (sc === "fail") { console.log("FAILED tests/t.py::test_a - AssertionError"); process.exit(1); }
if (sc === "missing") { if (full) { console.log("3 passed"); process.exit(0); } console.log("E   ModuleNotFoundError: No module named 'pandas'"); process.exit(2); }
if (sc === "missing-then-fail") { if (full) { console.log("FAILED tests/t.py::test_b - AssertionError"); process.exit(1); } console.log("E   ModuleNotFoundError: No module named 'pandas'"); process.exit(2); }
if (sc === "skipped") { if (full) { console.log("2 passed"); process.exit(0); } console.log("SKIPPED [1] tests/t.py:3: could not import 'torch': No module named 'torch'\\n1 passed, 1 skipped"); process.exit(0); }
process.exit(9);
`);
  fs.chmodSync(py, 0o755);
  fs.writeFileSync(path.join(dir, "requirements.txt"), "pandas>=2\npytest>=8,<9\ntorch>=2.4\n");
  const env = { TESTS: "tests/test_checks.py", PYTHON: py, REQS: path.join(dir, "requirements.txt") };
  const calls = () => fs.readFileSync(log, "utf8").trim().split("\n");
  return { env, calls, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const quiet = (fn) => { const w = process.stdout.write; process.stdout.write = () => true; try { return fn(); } finally { process.stdout.write = w; } };

test("통과하면 pytest만 설치하고 끝 — requirements 전체는 설치하지 않음", () => {
  const p = fakeProject("pass");
  assert.equal(quiet(() => main(p.env)), 0);
  assert.deepEqual(p.calls(), ["-m pip install -q pytest>=8,<9", "-m pytest -q -rs tests/test_checks.py"]);
  p.done();
});

test("진짜 실패는 다시 돌리지 않고 그대로 실패", () => {
  const p = fakeProject("fail");
  assert.equal(quiet(() => main(p.env)), 1);
  assert.ok(!p.calls().some((c) => c.includes("install -r")));
  p.done();
});

test("패키지가 없어 못 돌면 전체 설치 뒤 다시 돌리고, 그 결과(통과·실패)를 그대로 따른다", () => {
  const a = fakeProject("missing");
  assert.equal(quiet(() => main(a.env)), 0);
  assert.deepEqual(a.calls().slice(2), [`-m pip install -r ${a.env.REQS}`, "-m pytest -q -rs tests/test_checks.py"]);
  a.done();
  const b = fakeProject("missing-then-fail");
  assert.equal(quiet(() => main(b.env)), 1);
  b.done();
});

test("importorskip으로 건너뛴 테스트가 있으면 통과여도 전체 설치로 다시 돌림 (약해지지 않게)", () => {
  const p = fakeProject("skipped");
  assert.equal(quiet(() => main(p.env)), 0);
  assert.ok(p.calls().some((c) => c.includes("install -r")));
  assert.equal(p.calls().filter((c) => c.includes("pytest -q")).length, 2);
  p.done();
});

test("고른 테스트가 없으면 아무것도 설치하지 않음", () => {
  assert.equal(quiet(() => main({ TESTS: " " })), 0);
});
