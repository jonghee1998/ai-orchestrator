// 2.81.0: every *.test.mjs under scripts/ must actually run — in `npm test` or in its own CI step.
// (A new test file that nobody lists passes CI without ever running; caught while adding final-sync.test.)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(dir, e.name))) : e.name.endsWith(".test.mjs") ? [path.join(dir, e.name)] : []);
}

test("all scripts/**/*.test.mjs are run by npm test or a ci.yml step", () => {
  const npmTest = JSON.parse(fs.readFileSync("package.json", "utf8")).scripts.test;
  const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");
  const missing = walk("scripts").map((f) => f.split(path.sep).join("/")).filter((f) => !npmTest.includes(f) && !ci.includes(f));
  assert.deepEqual(missing, []);
});

// 2.92.2: node 22의 --test-timeout은 테스트 하나뿐 아니라 파일 하나 전체에도 걸린다. 30초면 느린 파일(admission 등 ~20초)이
// 바쁜 CI에서 통째로 취소돼 필수 test 검사가 가끔 실패했다. 120초 아래로 내리면 실패.
test("npm test --test-timeout is at least 120000 ms (a whole slow test file must fit)", () => {
  const npmTest = JSON.parse(fs.readFileSync("package.json", "utf8")).scripts.test;
  const m = npmTest.match(/--test-timeout[= ](\d+)/);
  assert.ok(m, "npm test에 --test-timeout이 있어야 함");
  assert.ok(Number(m[1]) >= 120000, `--test-timeout=${m[1]}`);
});
