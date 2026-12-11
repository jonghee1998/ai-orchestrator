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
