import { test } from "node:test";
import assert from "node:assert/strict";
import { createLock, parseLockMessage, lockMessage, isStale } from "./lock.mjs";

/** In-memory git refs/commits with GitHub's atomic "create ref or 422" behaviour. */
function fakeGh() {
  const refs = { "heads/main": "m0" };
  const commits = { m0: { sha: "m0", message: "main", tree: { sha: "t0" } } };
  let seq = 0;
  const err = (status) => Object.assign(new Error(String(status)), { status });
  return {
    refs, commits,
    async get(p, { allow404 } = {}) {
      let m;
      if ((m = /^\/git\/ref\/(.+)$/.exec(p))) { if (refs[m[1]]) return { object: { sha: refs[m[1]] } }; if (allow404) return null; throw err(404); }
      if ((m = /^\/git\/commits\/(.+)$/.exec(p))) { if (commits[m[1]]) return commits[m[1]]; if (allow404) return null; throw err(404); }
      throw err(500);
    },
    async post(p, body) {
      if (p === "/git/commits") { const sha = `c${++seq}`; commits[sha] = { sha, message: body.message, tree: { sha: body.tree } }; return { sha }; }
      if (p === "/git/refs") { const name = body.ref.replace(/^refs\//, ""); if (refs[name]) throw err(422); refs[name] = body.sha; return {}; }
      throw err(500);
    },
    async patch(p, body) { refs[p.replace(/^\/git\/refs\//, "")] = body.sha; return {}; },
    async del(p) { const name = p.replace(/^\/git\/refs\//, ""); if (!refs[name]) throw err(422); delete refs[name]; return null; },
  };
}

test("lock message round-trips; garbage is null; missing time is stale", () => {
  assert.deepEqual(parseLockMessage(lockMessage("run:1", "2026-12-11T00:00:00Z")), { owner: "run:1", at: "2026-12-11T00:00:00Z" });
  assert.equal(parseLockMessage("hello"), null);
  assert.equal(parseLockMessage("orch-lock {bad"), null);
  assert.equal(isStale({}, 5, Date.now()), true);
  assert.equal(isStale({ at: new Date().toISOString() }, 5, Date.now()), false);
});

test("two acquirers at once: exactly one holds the lock", async () => {
  const gh = fakeGh();
  const a = createLock(gh, "start", { owner: "a" });
  const b = createLock(gh, "start", { owner: "b" });
  const got = await Promise.all([a.tryAcquire(), b.tryAcquire()]);
  assert.deepEqual(got.filter(Boolean).length, 1);
});

test("a fresh or a still-running owner's lock is kept; a stale lock of a finished owner is reclaimed", async () => {
  const gh = fakeGh();
  let t = Date.parse("2026-12-11T00:00:00Z");
  const now = () => t;
  const a = createLock(gh, "codex", { owner: "run-a", staleMin: 15, now });
  assert.equal(await a.tryAcquire(), true);
  const alive = new Set(["run-a"]);
  const b = createLock(gh, "codex", { owner: "run-b", staleMin: 15, now, ownerDone: async (o) => !alive.has(o) });
  assert.equal(await b.tryAcquire(), false, "fresh");
  t += 40 * 60000;
  assert.equal(await b.tryAcquire(), false, "old but its run is still going (no time-only reclaim)");
  alive.delete("run-a");
  assert.equal(await b.tryAcquire(), true, "owner finished -> reclaimed");
  // the late release of the old owner must not drop b's lock
  assert.equal(await a.release(), false);
  assert.ok(gh.refs["orch-lock/codex"], "b still holds it");
  assert.equal(await b.release(), true);
  assert.equal(gh.refs["orch-lock/codex"], undefined);
});

test("renew (heartbeat) moves the time only while the lock is ours", async () => {
  const gh = fakeGh();
  let t = Date.parse("2026-12-11T00:00:00Z");
  const now = () => t;
  const a = createLock(gh, "codex", { owner: "run-a", staleMin: 15, now });
  await a.tryAcquire();
  t += 10 * 60000;
  assert.equal(await a.renew(), true);
  t += 10 * 60000;
  const b = createLock(gh, "codex", { owner: "run-b", staleMin: 15, now, ownerDone: async () => true });
  assert.equal(await b.tryAcquire(), false, "heartbeat 10 min ago keeps it fresh");
  delete gh.refs["orch-lock/codex"];
  assert.equal(await a.renew(), false, "not ours any more");
});

test("acquire waits and gets the lock once it is released", async () => {
  const gh = fakeGh();
  const a = createLock(gh, "start", { owner: "a" });
  const b = createLock(gh, "start", { owner: "b" });
  await a.tryAcquire();
  setTimeout(() => a.release(), 20);
  assert.equal(await b.acquire({ waitMs: 2000, pollMs: 5 }), true);
  const c = createLock(gh, "start", { owner: "c" });
  assert.equal(await c.acquire({ waitMs: 20, pollMs: 5 }), false, "gives up after waitMs");
});
