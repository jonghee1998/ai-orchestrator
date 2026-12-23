import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLock, parseLockMessage, lockMessage, isStale, parseFreeNote } from "./lock.mjs";
import { fakeGh } from "./fake-git.mjs";

process.env.ORCH_LOCK_SETTLE_MS = "1";   // confirm() waits this long before re-reading the ref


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
  assert.equal((await b.holder()).free, true, "released = points at a free marker");
  const c = createLock(gh, "codex", { owner: "run-c", staleMin: 15, now });
  assert.equal(await c.tryAcquire(), true, "a free lock is taken at once");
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

test("two starters reclaiming the same stale lock at once: only one gets it, whatever the timing", async () => {
  // The second starter's writes (delete / update) arrive 0..12 round trips late, so its read of the stale holder can
  // land before the first starter's takeover and its write after it — the interleaving Codex reproduced on PR #461.
  const lag = (gh, n) => {
    const wait = async () => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
    return { get: (...a) => gh.get(...a), post: (...a) => gh.post(...a),
      patch: async (...a) => (await wait(), gh.patch(...a)), del: async (...a) => (await wait(), gh.del(...a)) };
  };
  for (let k = 0; k <= 12; k++) {
    const gh = fakeGh();
    let t = Date.parse("2026-12-11T00:00:00Z");
    const now = () => t;
    const old = createLock(gh, "start", { owner: "old", staleMin: 5, now });
    assert.equal(await old.tryAcquire(), true);
    t += 30 * 60000; // the old starter was interrupted and never released
    const a = createLock(gh, "start", { owner: "a", staleMin: 5, now });
    const b = createLock(lag(gh, k), "start", { owner: "b", staleMin: 5, now });
    const got = await Promise.all([a.tryAcquire(), b.tryAcquire()]);
    assert.equal(got.filter(Boolean).length, 1, `lag ${k}: the reclaim is a compare-and-swap`);
    const winner = got[0] ? a : b;
    assert.equal((await winner.holder()).owner, got[0] ? "a" : "b", `lag ${k}`);
    assert.equal(await old.renew(), false, "the interrupted owner cannot take it back");
    assert.equal(await winner.renew(), true);
  }
});

test("a late release racing a reclaim never frees the new owner's lock", async () => {
  const lag = (gh, n) => {
    const wait = async () => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
    return { get: (...a) => gh.get(...a), post: (...a) => gh.post(...a),
      patch: async (...a) => (await wait(), gh.patch(...a)), del: async (...a) => (await wait(), gh.del(...a)) };
  };
  for (let k = 0; k <= 12; k++) {
    const gh = fakeGh();
    let t = Date.parse("2026-12-11T00:00:00Z");
    const now = () => t;
    const a = createLock(lag(gh, k), "start", { owner: "a", staleMin: 5, now });
    assert.equal(await a.tryAcquire(), true);
    t += 30 * 60000; // a is slow; its lock looks stale and b reclaims while a releases
    const b = createLock(gh, "start", { owner: "b", staleMin: 5, now });
    const [, bGot] = await Promise.all([a.release(), b.tryAcquire()]);
    const c = createLock(gh, "start", { owner: "c", staleMin: 5, now });
    if (bGot) {
      assert.equal((await b.holder()).owner, "b", `lag ${k}: b keeps its lock`);
      assert.equal(await c.tryAcquire(), false, `lag ${k}: a third starter cannot get in`);
    } else {
      assert.equal(await c.tryAcquire(), true, `lag ${k}: a released first, the lock is simply free`);
    }
  }
});

test("2.23.1: a release note reaches the next acquirer (run lock rev), and only that acquirer", async () => {
  assert.deepEqual(parseFreeNote('orch-lock-free {"by":"a","at":"x","note":{"rev":7}}'), { rev: 7 });
  assert.equal(parseFreeNote('orch-lock-free {"by":"a","at":"x"}'), null);
  assert.equal(parseFreeNote("orch-lock {\"owner\":\"a\"}"), null);
  assert.equal(parseFreeNote("orch-lock-free {bad"), null);
  const gh = fakeGh();
  const a = createLock(gh, "run-9", { owner: "a" });
  assert.equal(await a.tryAcquire(), true);
  assert.equal(a.prevNote, null, "a brand-new lock has no note");
  assert.equal(await a.release({ note: { rev: 3 } }), true);
  assert.deepEqual((await a.holder()).note, { rev: 3 });
  const b = createLock(gh, "run-9", { owner: "b" });
  assert.equal(await b.tryAcquire(), true);
  assert.deepEqual(b.prevNote, { rev: 3 }, "b learns the last saved rev");
  await b.release();
  const c = createLock(gh, "run-9", { owner: "c" });
  await c.tryAcquire();
  assert.equal(c.prevNote, null, "a release without a note leaves none");
});

test("2.23.6: GitHub answers two racing takeovers of a free lock both with success -> only the one whose write stuck holds it", async () => {
  // sandbox #52: two lanes took the free run lock at the same moment; both PATCHes returned 200, both saved, one lane's record was lost.
  const lag = (gh, n) => {
    const wait = async () => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
    return { get: (...a) => gh.get(...a), post: (...a) => gh.post(...a), patch: async (...a) => (await wait(), gh.patch(...a)), del: (...a) => gh.del(...a) };
  };
  let raced = 0;
  for (let k = 0; k <= 8; k++) {
    const gh = fakeGh({ racy: true });
    const a0 = createLock(gh, "run-52", { owner: "first" });
    assert.equal(await a0.tryAcquire(), true);
    await a0.release({ note: { rev: 3 } });
    const a = createLock(gh, "run-52", { owner: "lane1" });
    const b = createLock(lag(gh, k), "run-52", { owner: "lane2" });
    // without confirm both would hold it: count the cases where both swaps answered success
    const before = gh.refs["orch-lock/run-52"];
    const got = await Promise.all([a.tryAcquire(), b.tryAcquire()]);
    const cur = gh.refs["orch-lock/run-52"];
    assert.ok(got.filter(Boolean).length <= 1, `lag ${k}: never two holders (got ${got})`);
    if (got.some(Boolean)) {
      const w = got[0] ? a : b;
      assert.equal(cur, w.sha, `lag ${k}: the holder is the commit the ref points at`);
      assert.deepEqual(w.prevNote, { rev: 3 }, `lag ${k}: the holder still learns the last rev`);
      assert.equal(await w.release({ note: { rev: 4 } }), true, `lag ${k}: the holder's release works`);
    } else {
      assert.equal((await a.holder()).free, true, `lag ${k}: nobody got it -> it is free, not stuck`);
      assert.deepEqual((await a.holder()).note, { rev: 3 }, `lag ${k}: the given-back lock keeps the rev note`);
    }
    if (cur !== before && Object.values(gh.commits).filter((c) => c.parents?.[0]?.sha === before && c.message.startsWith("orch-lock {")).length === 2) raced++;
    const c = createLock(gh, "run-52", { owner: "next" });
    assert.equal(await c.tryAcquire(), true, `lag ${k}: the lock is usable afterwards`);
  }
  assert.ok(raced > 0, "the fake really produced the double-success race");
});

test("2.23.6: a takeover whose write is never seen is given back (no lock held by nobody for 5 minutes)", async () => {
  const gh = fakeGh();
  const a0 = createLock(gh, "run-1", { owner: "first" });
  await a0.tryAcquire();
  await a0.release({ note: { rev: 9 } });
  const free = gh.refs["orch-lock/run-1"];
  // reads keep showing the old free commit (replica lag)
  const laggy = { ...gh, get: async (p, o) => (p === "/git/ref/orch-lock/run-1" ? { object: { sha: free } } : gh.get(p, o)),
    post: (...a) => gh.post(...a), patch: (...a) => gh.patch(...a), del: (...a) => gh.del(...a) };
  const a = createLock(laggy, "run-1", { owner: "a" });
  assert.equal(await a.tryAcquire(), false, "not confirmed -> not held");
  const h = await createLock(gh, "run-1", { owner: "x" }).holder();
  assert.equal(h.free, true, "given back");
  assert.deepEqual(h.note, { rev: 9 }, "with the rev note it took over");
});
