// 2.81.0: final-sync resolve with real git — Markdown add/add conflicts merge on their own, edits still go to the AI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "final-sync.mjs");

function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "fsync-"));
  const g = (...a) => execFileSync("git", a, { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  g("init", "-q", "-b", "main");
  g("config", "user.name", "t"); g("config", "user.email", "t@t");
  return { d, g, w: (f, s) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), s); } };
}

/** Same merge command as engine-final-sync.yml, then `final-sync.mjs resolve <conflicted>`. */
function mergeAndResolve(r) {
  const m = spawnSync("git", ["-c", "merge.conflictStyle=diff3", "merge", "--no-edit", "main"], { cwd: r.d, encoding: "utf8" });
  assert.notEqual(m.status, 0, "expected a conflict");
  const files = r.g("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
  const res = spawnSync(process.execPath, [SCRIPT, "resolve", ...files], { cwd: r.d, encoding: "utf8" });
  return { files, status: res.status };
}

function setup(mainAdd, runAdd, baseLine = "기존 줄") {
  const r = repo();
  r.w("docs/A.md", `# A\n\n${baseLine}\n\n## 끝\n`);
  r.g("add", "."); r.g("commit", "-qm", "base");
  r.g("checkout", "-qb", "run");
  r.w("docs/A.md", `# A\n\n${runAdd}\n\n## 끝\n`); r.g("commit", "-qam", "run");
  r.g("checkout", "-q", "main");
  r.w("docs/A.md", `# A\n\n${mainAdd}\n\n## 끝\n`); r.g("commit", "-qam", "main");
  r.g("checkout", "-q", "run");
  return r;
}

test("final-sync resolve: both sides added a section at the same spot → both kept, no markers", () => {
  const r = setup("기존 줄\n\n**그쪽 절**: 그쪽 줄", "기존 줄\n\n## 우리 절\n우리 줄");
  const { files, status } = mergeAndResolve(r);
  assert.deepEqual(files, ["docs/A.md"]);
  assert.equal(status, 0);
  const out = fs.readFileSync(path.join(r.d, "docs/A.md"), "utf8");
  assert.doesNotMatch(out, /^(<<<<<<<|=======|\|\|\|\|\|\|\||>>>>>>>)/m);
  assert.equal(out, "# A\n\n기존 줄\n\n## 우리 절\n우리 줄\n\n**그쪽 절**: 그쪽 줄\n\n## 끝\n");
  assert.match(out, /^기존 줄$/m);
});

test("final-sync resolve: both sides changed the same line → refused (AI resolves)", () => {
  const r = setup("_갱신: B_", "_갱신: A_", "_갱신: 옛날_");
  const { status } = mergeAndResolve(r);
  assert.equal(status, 1);
});

test("engine-final-sync.yml merges with diff3 markers when the pinned engine knows them (else the old style)", () => {
  const yml = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-final-sync.yml"), "utf8");
  assert.match(yml, /if node "\$RUNNER_TEMP\/orch\/final-sync\.mjs" diff3 2>\/dev\/null; then style=diff3; fi/);
  assert.match(yml, /git -c merge\.conflictStyle="\$style" merge --no-edit origin\/main/);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "diff3"]).status, 0, "this engine answers yes");
});
