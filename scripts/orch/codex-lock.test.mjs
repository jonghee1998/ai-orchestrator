import { test } from "node:test";
import assert from "node:assert/strict";
import { acquire, release, makeOwnerDone, STALE_MIN } from "./codex-lock.mjs";
import { fakeGh } from "./fake-git.mjs";

/** fake git API + Actions runs: runs[id] = "in_progress" | "completed". */
function ghWithRuns(runs) {
  const gh = fakeGh();
  const get = gh.get.bind(gh);
  gh.get = async (p, opts = {}) => {
    const m = /^\/actions\/runs\/(\d+)$/.exec(p);
    if (m) {
      if (runs[m[1]] === "error") throw Object.assign(new Error("500"), { status: 500 });
      return runs[m[1]] ? { status: runs[m[1]] } : (opts.allow404 ? null : Promise.reject(Object.assign(new Error("404"), { status: 404 })));
    }
    return get(p, opts);
  };
  return gh;
}

test("owner check: only a finished (or missing) run gives up the lock; an API error keeps it", async () => {
  const gh = ghWithRuns({ 1: "in_progress", 2: "completed", 3: "error" });
  const done = makeOwnerDone(gh);
  assert.equal(await done("1"), false);
  assert.equal(await done("2"), true);
  assert.equal(await done("3"), false);
  assert.equal(await done("9"), true);       // run no longer exists
  assert.equal(await done("local"), true);   // not a run id
});

test("second job waits; it gets the lock only after the first releases it", async () => {
  const gh = ghWithRuns({ 10: "in_progress", 11: "in_progress" });
  const a = await acquire({ gh, owner: "10", waitMin: 0, pollMs: 1 });
  assert.ok(a);
  assert.equal(await acquire({ gh, owner: "11", waitMin: 0, pollMs: 1 }), null);
  assert.equal(await release({ gh, owner: "10", sha: a }), true);
  assert.ok(await acquire({ gh, owner: "11", waitMin: 0, pollMs: 1 }));
});

test("a lock left by a finished run is reclaimed after STALE_MIN; a running owner's old lock is kept", async () => {
  let t = Date.parse("2026-12-11T00:00:00Z");
  const now = () => t;
  const runs = { 20: "in_progress", 21: "in_progress" };
  const gh = ghWithRuns(runs);
  assert.ok(await acquire({ gh, owner: "20", waitMin: 0, pollMs: 1, now }));
  t += (STALE_MIN + 60) * 60_000; // an hour later, owner still running (e.g. Codex implementation)
  assert.equal(await acquire({ gh, owner: "21", waitMin: 0, pollMs: 1, now }), null);
  runs[20] = "completed";            // owner cancelled without releasing
  assert.ok(await acquire({ gh, owner: "21", waitMin: 0, pollMs: 1, now }));
});

test("a late release from the old owner never frees the new owner's lock", async () => {
  let t = Date.parse("2026-12-11T00:00:00Z");
  const now = () => t;
  const runs = { 30: "in_progress", 31: "in_progress", 32: "in_progress" };
  const gh = ghWithRuns(runs);
  const old = await acquire({ gh, owner: "30", waitMin: 0, pollMs: 1, now });
  t += (STALE_MIN + 1) * 60_000;
  runs[30] = "completed";
  assert.ok(await acquire({ gh, owner: "31", waitMin: 0, pollMs: 1, now }));
  assert.equal(await release({ gh, owner: "30", sha: old }), false);
  assert.equal(await acquire({ gh, owner: "32", waitMin: 0, pollMs: 1, now }), null);
});
