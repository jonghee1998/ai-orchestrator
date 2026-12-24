// 2.82.0: before a step's implement starts, bring the run branch up to date with main.
//
// Why: a run branch is cut from main when the run starts. A long run (paused, waiting on the owner, many steps)
// keeps branching each step from that old copy, so the step PR's CI runs the old CI setup and the old tests —
// quant run #408 (branch from 12-09) ran 870 tests serially in 485–733s while main ran 1596 tests in parallel in 212s.
// Merging main in early also leaves less for the final PR's conflict check to do.
//
// Safe by design: only a clean merge (or one whose conflicts the same auto-resolver as final-sync settles) is pushed;
// anything else is aborted and the step starts from the remote run branch exactly as before.
import fs from "node:fs";
import * as C from "./core.mjs";
import { resolveConflicts } from "./changes.mjs";

/**
 * @param {object} o
 * @param {(...a: string[]) => string} o.git  throws on non-zero exit (main.mjs git())
 * @param {string} o.runBranch
 * @param {string} [o.base]   default "main"
 * @param {string} [o.pushUrl] where to push (main.mjs: the same BOT_PAT URL as commitAndPush, so it does not rely on checkout credentials)
 * @param {(m: string) => void} [o.log]
 * @param {(f: string) => string} [o.read] / [o.write]  file I/O (tests run in a temp cwd)
 * @returns {{ result: "current"|"merged"|"conflict"|"push-failed", sha: string, files?: string[] }}
 *   sha: the commit the step branch should start from.
 */
export function catchUpRunBranch({ git, runBranch, base = "main", pushUrl = "origin", log = () => {}, read = (f) => fs.readFileSync(f, "utf8"), write = (f, s) => fs.writeFileSync(f, s) }) {
  const run = `origin/${runBranch}`, main = `origin/${base}`;
  git("fetch", "origin", runBranch, base);
  const runSha = git("rev-parse", run);
  if (isAncestor(git, main, run)) return { result: "current", sha: runSha };

  git("checkout", "-q", "--detach", run);
  const msg = `orch: ${base}를 통합 브랜치에 미리 합침 (스텝 시작 전)`;
  let resolved = [];
  try {
    git("-c", "merge.conflictStyle=diff3", "merge", "--no-edit", "-m", msg, main);
  } catch {
    const files = git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
    const fixed = files.length ? resolveConflicts(files, { resolver: C.autoResolver, read }) : { ok: false };
    if (!fixed.ok) {
      try { git("merge", "--abort"); } catch { /* nothing to abort */ }
      git("checkout", "-q", "--detach", run);
      log(`run catch-up: main has conflicts with ${runBranch} (${files.join(", ") || "?"}); starting from the old run branch`);
      return { result: "conflict", sha: runSha, files };
    }
    for (const w of fixed.writes) { write(w.file, w.text); git("add", w.file); }
    git("commit", "-q", "--no-edit");
    resolved = files;
  }
  const merged = git("rev-parse", "HEAD");
  try {
    git("push", pushUrl, `HEAD:refs/heads/${runBranch}`);
  } catch {
    // Another lane moved the run branch meanwhile (non-fast-forward): use what is there now; the next step catches up.
    git("fetch", "origin", runBranch);
    const now = git("rev-parse", run);
    git("checkout", "-q", "--detach", now);
    log(`run catch-up: push to ${runBranch} lost a race; starting from the current run branch`);
    return { result: "push-failed", sha: now };
  }
  log(`run catch-up: merged ${base} into ${runBranch}${resolved.length ? ` (auto-resolved ${resolved.join(", ")})` : ""}`);
  return { result: "merged", sha: merged, files: resolved };
}

function isAncestor(git, a, b) {
  try { git("merge-base", "--is-ancestor", a, b); return true; } catch { return false; }
}
