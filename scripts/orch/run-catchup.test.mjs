// 2.82.0: run branch catch-up with real git (a bare "origin" plus a work clone, like the runner).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { catchUpRunBranch } from "./run-catchup.mjs";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catchup-"));
  const origin = path.join(root, "origin.git"), work = path.join(root, "work"), other = path.join(root, "other");
  const sh = (cwd) => (...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  for (const d of [other, work]) {
    execFileSync("git", ["clone", "-q", origin, d], { stdio: "ignore" });
    sh(d)("config", "user.name", "t"); sh(d)("config", "user.email", "t@t");
  }
  const o = sh(other), w = (f, s) => { fs.mkdirSync(path.dirname(path.join(other, f)), { recursive: true }); fs.writeFileSync(path.join(other, f), s); };
  // main → run/1 cut; then a step lands on run/1 and main moves on (new CI setup).
  w("ci.yml", "pytest\n"); w("docs/LOG.md", "# 기록\n\n- 처음\n"); w("app.txt", "a\n");
  o("add", "."); o("commit", "-qm", "base"); o("push", "-q", "origin", "HEAD:main");
  o("checkout", "-qb", "run/1"); w("app.txt", "a\nstep1\n"); o("commit", "-qam", "step1"); o("push", "-q", "origin", "run/1");
  o("checkout", "-q", "main");
  const g = sh(work);
  // Same as the runner: work checks out main; the engine runs git there. Paths in the resolver are cwd-relative.
  const git = (...a) => g(...a);
  const io = { read: (f) => fs.readFileSync(path.join(work, f), "utf8"), write: (f, s) => fs.writeFileSync(path.join(work, f), s) };
  return { o, w, g, git, io, other, work };
}

const remoteRun = (t) => t.o("ls-remote", "origin", "refs/heads/run/1").split("\t")[0];

test("run catch-up (2.82.0): main moved on → merged into the run branch and pushed; the step starts from it", () => {
  const t = setup();
  t.w("ci.yml", "pytest -n auto\n"); t.o("commit", "-qam", "faster ci"); t.o("push", "-q", "origin", "main");
  const r = catchUpRunBranch({ git: t.git, runBranch: "run/1", ...t.io });
  assert.equal(r.result, "merged");
  assert.equal(remoteRun(t), r.sha, "run branch on origin moved to the merge");
  assert.equal(t.g("show", `${r.sha}:ci.yml`), "pytest -n auto", "step starts with main's new CI setup");
  assert.equal(t.g("show", `${r.sha}:app.txt`), "a\nstep1", "run branch work is kept");
});

test("run catch-up (2.82.0): run branch already has main → nothing pushed", () => {
  const t = setup();
  const before = remoteRun(t);
  const r = catchUpRunBranch({ git: t.git, runBranch: "run/1", ...t.io });
  assert.equal(r.result, "current");
  assert.equal(r.sha, before);
  assert.equal(remoteRun(t), before);
});

test("run catch-up (2.82.0): a real conflict is left alone — old run branch, nothing pushed, clean tree", () => {
  const t = setup();
  t.w("app.txt", "a\nmain-edit\n"); t.o("commit", "-qam", "main edits same line"); t.o("push", "-q", "origin", "main");
  const before = remoteRun(t);
  const r = catchUpRunBranch({ git: t.git, runBranch: "run/1", ...t.io });
  assert.equal(r.result, "conflict");
  assert.deepEqual(r.files, ["app.txt"]);
  assert.equal(r.sha, before);
  assert.equal(remoteRun(t), before);
  assert.equal(t.g("status", "--porcelain"), "", "no half-merged files left for the step");
});

test("run catch-up (2.82.0): Markdown add/add conflicts are settled by the final-sync resolver and pushed", () => {
  const t = setup();
  // run side adds a line, main adds another at the same spot
  t.o("checkout", "-q", "run/1"); t.w("docs/LOG.md", "# 기록\n\n- 처음\n- 런\n"); t.o("commit", "-qam", "run log"); t.o("push", "-q", "origin", "run/1");
  t.o("checkout", "-q", "main"); t.w("docs/LOG.md", "# 기록\n\n- 처음\n- 메인\n"); t.o("commit", "-qam", "main log"); t.o("push", "-q", "origin", "main");
  const r = catchUpRunBranch({ git: t.git, runBranch: "run/1", ...t.io });
  assert.equal(r.result, "merged");
  assert.deepEqual(r.files, ["docs/LOG.md"]);
  assert.equal(remoteRun(t), r.sha);
  assert.equal(t.g("show", `${r.sha}:docs/LOG.md`), "# 기록\n\n- 처음\n- 런\n- 메인");
});

test("run catch-up (2.82.0): another lane pushed first → no force, start from the run branch as it is now", () => {
  const t = setup();
  t.w("ci.yml", "pytest -n auto\n"); t.o("commit", "-qam", "faster ci"); t.o("push", "-q", "origin", "main");
  // the race: fetch happens, then another lane lands a step before our push
  let raced = false;
  const git = (...a) => {
    if (a[0] === "push" && !raced) {
      raced = true;
      t.o("checkout", "-q", "run/1"); t.o("pull", "-q", "--ff-only", "origin", "run/1");
      t.w("lane2.txt", "x\n"); t.o("add", "."); t.o("commit", "-qm", "lane 2"); t.o("push", "-q", "origin", "run/1");
      t.o("checkout", "-q", "main");
    }
    return t.git(...a);
  };
  const r = catchUpRunBranch({ git, runBranch: "run/1", ...t.io });
  assert.equal(r.result, "push-failed");
  assert.equal(r.sha, remoteRun(t), "starts from the other lane's push");
  assert.equal(t.g("show", `${r.sha}:lane2.txt`), "x");
});

test("run catch-up (2.82.0): main.mjs starts every implement from the caught-up run branch", () => {
  const src = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  const i = src.indexOf('if (mode === "implement") {');
  const block = src.slice(i, src.indexOf("prompt = C.implementPrompt", i));
  assert.match(block, /catchUpRunBranch\(\{ git, runBranch: C\.runBranch\(n\)/);
  assert.match(block, /git\("checkout", "-B", branch, from\)/);
});

// #914 검수: 자동 정리 대상인지 보기 전에 충돌 파일을 모두 읽어, 작업 폴더에 그 이름이 없는 충돌이면 ENOENT로 죽고 합치다 만 상태가 남았다.
test("2.196.0 [없음·경로] 따라잡기: 한글 이름 파일 충돌, 양쪽이 다르게 이름을 바꾼 충돌, 한쪽이 지운 기록 충돌도 던지지 않고 conflict로 되돌림", () => {
  const cases = {
    "한글 이름": (t, side) => { t.w("안내.txt", `${side}\n`); t.o("add", "."); },
    "이름을 다르게 바꿈": (t, side) => { t.o("mv", "ci.yml", side === "main" ? "b.yml" : "c.yml"); },
    "기록을 한쪽은 고치고 한쪽은 지움": (t, side) => { if (side === "main") t.o("rm", "-q", "docs/changes/2.1.0.json"); else { t.w("docs/changes/2.1.0.json", "{\"a\":2}\n"); t.o("add", "."); } },
  };
  for (const [name, change] of Object.entries(cases)) {
    const t = setup();
    // 바탕에 있어야 하는 파일을 두 갈래에 같이 넣는다
    t.w("안내.txt", "처음\n"); t.w("docs/changes/2.1.0.json", "{\"a\":1}\n"); t.o("add", "."); t.o("commit", "-qm", "base2"); t.o("push", "-q", "origin", "main");
    t.o("checkout", "-q", "run/1"); t.o("merge", "-q", "--no-edit", "main"); change(t, "run"); t.o("commit", "-qam", "run"); t.o("push", "-q", "origin", "run/1");
    t.o("checkout", "-q", "main"); change(t, "main"); t.o("commit", "-qam", "main"); t.o("push", "-q", "origin", "main");
    const before = remoteRun(t);
    const r = catchUpRunBranch({ git: t.git, runBranch: "run/1", ...t.io });
    assert.equal(r.result, "conflict", name);
    assert.equal(r.sha, before, name);
    assert.equal(remoteRun(t), before, name);
    assert.equal(t.g("status", "--porcelain"), "", `${name}: 작업 폴더가 깨끗함`);
    assert.throws(() => t.g("rev-parse", "-q", "--verify", "MERGE_HEAD"), undefined, `${name}: 합치다 만 상태가 없음`);
  }
});
