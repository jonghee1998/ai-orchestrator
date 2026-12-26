import assert from "node:assert/strict";
import test from "node:test";
import { REPO_CACHE_MS, clearRepoCache, readRepoCached, resetRepoCacheForTest } from "./repoCache";
import type { RepoView } from "./model";

const ENV = { ORCH_GITHUB_TOKEN: "fake-token" };
const view = (repo: string, tag: string, extra: Partial<RepoView> = {}): RepoView => ({
  repo, runs: [], runsError: null, switches: null, switchesError: null, plans: [], plansError: null, ideas: [], ideasError: null,
  roadmap: null, roadmapError: null, deployPending: null, deployMode: "direct", app: null, deployEvery: 10, patchNotes: null,
  patchNotesError: null, isSelf: false, aiJobs: [], usage: null, retro: null, ...({ tag } as object), ...extra,
} as RepoView);
const tagOf = (v: RepoView) => (v as unknown as { tag: string }).tag;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

/** Fake read: counts calls; each call answers from `next` (immediate) or a queued deferred. */
function reader() {
  const calls: string[] = [];
  const queue: ReturnType<typeof deferred<{ view: RepoView; complete: boolean }>>[] = [];
  let n = 0;
  const read = (repo: string) => {
    calls.push(repo);
    if (queue.length) return queue.shift()!.promise;
    n++;
    return Promise.resolve({ view: view(repo, `v${n}`), complete: true });
  };
  return { calls, read, hold: () => { const d = deferred<{ view: RepoView; complete: boolean }>(); queue.push(d); return d; } };
}

let clock = 1_000_000;
const nowMs = () => clock;

test("① second call within 60 s reads nothing more and returns the same readAt", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  const a = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  clock += 59_999;
  const b = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 1);
  assert.equal(a.readAt, 1_000_000);
  assert.equal(b.readAt, a.readAt);
  assert.equal(tagOf(b.view), tagOf(a.view));
});

test("② after 60,000 ms the next call reads again", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  clock += REPO_CACHE_MS;
  const b = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2);
  assert.equal(b.readAt, 1_060_000);
});

test("③ force always reads, readAt = that read's start", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  clock = 1_005_000;
  const d = r.hold();
  const p = readRepoCached("o/a", ENV, { read: r.read, nowMs, force: true });
  clock = 1_007_000; // finishes later than it started
  d.resolve({ view: view("o/a", "forced"), complete: true });
  const f = await p;
  assert.equal(r.calls.length, 2);
  assert.equal(f.readAt, 1_005_000);
  assert.equal(tagOf(f.view), "forced");
  const again = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2, "force result stored");
  assert.equal(again.readAt, 1_005_000);
});

test("④ incomplete result (plansError) is not stored: next call reads again", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  const d = r.hold();
  const p = readRepoCached("o/a", ENV, { read: r.read, nowMs });
  d.resolve({ view: view("o/a", "partial", { plansError: "GitHub 오류 500" }), complete: false });
  assert.equal((await p).view.plansError, "GitHub 오류 500", "still returned to the caller");
  const b = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2);
  assert.equal(b.view.plansError, null);
});

test("⑤ clearRepoCache → next call reads again", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  clearRepoCache();
  await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2);
});

test("⑥ two concurrent normal calls share one read", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  const d = r.hold();
  const p1 = readRepoCached("o/a", ENV, { read: r.read, nowMs });
  const p2 = readRepoCached("o/a", ENV, { read: r.read, nowMs });
  d.resolve({ view: view("o/a", "one"), complete: true });
  const [a, b] = await Promise.all([p1, p2]);
  assert.equal(r.calls.length, 1);
  assert.equal(tagOf(a.view), "one");
  assert.equal(tagOf(b.view), "one");
});

test("⑦ a read started before clearRepoCache neither stores nor is joined after it", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  const dA = r.hold();
  const pA = readRepoCached("o/a", ENV, { read: r.read, nowMs });
  clearRepoCache();
  const dB = r.hold();
  const pB = readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2, "post-clear call did not join A");
  dA.resolve({ view: view("o/a", "A"), complete: true });
  assert.equal(tagOf((await pA).view), "A");
  dB.resolve({ view: view("o/a", "B"), complete: true });
  assert.equal(tagOf((await pB).view), "B");
  // A finished first but was invalidated; B (after clear) is what is stored.
  const next = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2);
  assert.equal(tagOf(next.view), "B");

  // Same order without a concurrent B: A's result must not be stored.
  resetRepoCacheForTest();
  const s = reader();
  const dA2 = s.hold();
  const pA2 = readRepoCached("o/a", ENV, { read: s.read, nowMs });
  clearRepoCache();
  dA2.resolve({ view: view("o/a", "A2"), complete: true });
  await pA2;
  const after = await readRepoCached("o/a", ENV, { read: s.read, nowMs });
  assert.equal(s.calls.length, 2, "A not stored → read again");
  assert.notEqual(tagOf(after.view), "A2");
});

test("⑧ older normal read finishing after a newer force read does not overwrite it", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  const dA = r.hold();
  const pA = readRepoCached("o/a", ENV, { read: r.read, nowMs });
  clock = 1_002_000;
  const dB = r.hold();
  const pB = readRepoCached("o/a", ENV, { read: r.read, nowMs, force: true });
  clock = 1_003_000;
  dB.resolve({ view: view("o/a", "new"), complete: true });
  assert.equal((await pB).readAt, 1_002_000);
  clock = 1_004_000;
  dA.resolve({ view: view("o/a", "old"), complete: true });
  assert.equal((await pA).readAt, 1_000_000);
  const next = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2, "no read");
  assert.equal(tagOf(next.view), "new");
  assert.equal(next.readAt, 1_002_000);
});

test("⑨ a normal call during a force read does not join it", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  const dF = r.hold();
  const pF = readRepoCached("o/a", ENV, { read: r.read, nowMs, force: true });
  const pN = readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2);
  dF.resolve({ view: view("o/a", "F"), complete: true });
  await pF;
  assert.notEqual(tagOf((await pN).view), "F");
});

test("⑩ two repos cached at different times keep their own readAt", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  clock = 1_020_000;
  await readRepoCached("o/b", ENV, { read: r.read, nowMs });
  clock = 1_030_000;
  const a = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  const b = await readRepoCached("o/b", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2);
  assert.equal(a.readAt, 1_000_000);
  assert.equal(b.readAt, 1_020_000);
  resetRepoCacheForTest();
});

test("a rejected read is not stored and the next call reads again", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  const d = r.hold();
  const p = readRepoCached("o/a", ENV, { read: r.read, nowMs });
  d.reject(new Error("boom"));
  await assert.rejects(p);
  await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2);
  resetRepoCacheForTest();
});

test("2.92.2: fresh read incomplete → next normal poll calls read again (the older entry is dropped)", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  await readRepoCached("o/a", ENV, { read: r.read, nowMs });          // older, complete → stored
  clock = 1_010_000;
  const d = r.hold();
  const p = readRepoCached("o/a", ENV, { read: r.read, nowMs, force: true });
  d.resolve({ view: view("o/a", "fresh-partial", { plansError: "GitHub 오류 500" }), complete: false });
  const f = await p;
  assert.equal(f.readAt, 1_010_000);
  clock = 1_015_000;   // still within 60 s of the older entry
  const next = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 3, "the screen already saw a newer (fresh) read, so the older entry must not be served");
  assert.ok(next.readAt > f.readAt, "the new read is newer than the fresh one the screen saw");
  resetRepoCacheForTest();
});

test("2.92.2: an incomplete fresh read does not drop an entry stored by a newer read", async () => {
  resetRepoCacheForTest(); clock = 1_000_000;
  const r = reader();
  const dF = r.hold();
  const pF = readRepoCached("o/a", ENV, { read: r.read, nowMs, force: true });
  clock = 1_002_000;
  const dN = r.hold();
  const pN = readRepoCached("o/a", ENV, { read: r.read, nowMs, force: true });
  dN.resolve({ view: view("o/a", "newer"), complete: true });
  await pN;
  dF.resolve({ view: view("o/a", "old-partial"), complete: false });
  await pF;
  const next = await readRepoCached("o/a", ENV, { read: r.read, nowMs });
  assert.equal(r.calls.length, 2, "newer entry kept");
  assert.equal(tagOf(next.view), "newer");
  resetRepoCacheForTest();
});

test("GitHub 몫이 찬 결과는 풀리는 시각까지, 길어도 10분 다시 쓰고 fresh는 바로 다시 읽는다", async () => {
  for (const [wait, hold] of [[300_000, 300_000], [3_000_000, 600_000]]) {
    resetRepoCacheForTest(); clock = 1_000_000;
    const until = clock + wait;
    let n = 0;
    const read = async () => ({ view: view("o/a", `v${++n}`, { plansError: "제한" }), complete: false, limitedUntil: until });
    const get = async (force = false) => tagOf((await readRepoCached("o/a", ENV, { read, nowMs, force })).view);
    assert.equal(await get(), "v1");
    clock += hold - 1;
    assert.equal(await get(), "v1", "그때 읽은 결과 그대로");
    clock += 1;
    assert.equal(await get(), "v2", "시간이 지나면 다시 읽음");
    assert.equal(await get(true), "v3", "fresh는 바로 다시 읽음");
  }
  resetRepoCacheForTest();
});
