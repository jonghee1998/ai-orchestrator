import test from "node:test";
import assert from "node:assert/strict";
import { createRefreshCenter, createSharedGet } from "./center";

const tick = () => new Promise((r) => setTimeout(r, 0));

test("refreshAll runs every registered loader immediately and records last success", async () => {
  let t = 1000; const c = createRefreshCenter(() => t);
  const calls: string[] = [];
  c.register("a", async () => { calls.push("a"); return true; });
  c.register("b", async () => { calls.push("b"); return true; });
  const snap = await c.refreshAll();
  assert.deepEqual(calls.sort(), ["a", "b"]);
  assert.equal(snap.lastSuccessAt, 1000); assert.deepEqual(snap.failed, []); assert.equal(snap.inFlight, false);
});

test("concurrent clicks dedupe into one run; loading flag is set while in flight", async () => {
  const c = createRefreshCenter(); let n = 0; let release!: () => void;
  c.register("a", () => new Promise<boolean>((res) => { n++; release = () => res(true); }));
  const p1 = c.refreshAll(); const p2 = c.refreshAll(); const p3 = c.refreshAll();
  assert.equal(p1, p2); assert.equal(p2, p3);
  assert.equal(c.getSnapshot().inFlight, true);
  await tick(); release(); await p1;
  assert.equal(n, 1); assert.equal(c.getSnapshot().inFlight, false);
  const p4 = c.refreshAll(); await tick(); release(); await p4; assert.equal(n, 2, "a new click after completion runs again");
});

test("partial failure is reported, timestamp still advances, throwing loader counts as failure", async () => {
  let t = 5; const c = createRefreshCenter(() => t);
  c.register("ok", async () => true); c.register("bad", async () => false); c.register("boom", async () => { throw new Error("x"); });
  const s = await c.refreshAll();
  assert.deepEqual(s.failed.sort(), ["bad", "boom"]); assert.equal(s.lastSuccessAt, 5);
});

test("total failure keeps the previous successful timestamp (no fake refresh)", async () => {
  let t = 10; const c = createRefreshCenter(() => t); let ok = true;
  c.register("a", async () => ok);
  await c.refreshAll(); assert.equal(c.getSnapshot().lastSuccessAt, 10);
  t = 20; ok = false; const s = await c.refreshAll();
  assert.equal(s.lastSuccessAt, 10); assert.deepEqual(s.failed, ["a"]);
});

test("unregistered loaders are not called; subscribers are notified", async () => {
  const c = createRefreshCenter(); let n = 0; let notified = 0;
  c.subscribe(() => notified++);
  const off = c.register("a", async () => { n++; return true; }); off();
  await c.refreshAll(); assert.equal(n, 0); assert.ok(notified > 0);
});

test("sharedGet dedupes concurrent identical GETs, separates tokens/paths, and does not cache after settle", async () => {
  let n = 0; const seen: string[] = [];
  const f = async (p: string, init: { headers: Record<string, string> }) => { n++; seen.push(`${p}|${init.headers["x-admin-token"]}`); await tick(); return { status: 200, json: async () => ({ p }) }; };
  const g = createSharedGet(f as never);
  const [a, b] = await Promise.all([g("/api/dashboard", "t"), g("/api/dashboard", "t")]);
  assert.equal(n, 1); assert.equal(a, b);
  await Promise.all([g("/api/dashboard", "u"), g("/api/runs", "t")]); assert.equal(n, 3);
  await g("/api/dashboard", "t"); assert.equal(n, 4);
  assert.ok(seen.every((s) => s.includes("|")));
});

test("sharedGet join:false never joins an in-flight GET and is never joined by default calls", async () => {
  let n = 0; const releases: Array<() => void> = [];
  const f = async () => { const k = ++n; await new Promise<void>((r) => releases.push(r)); return { status: 200, json: async () => ({ k }) }; };
  const g = createSharedGet(f as never);
  const a = g("/api/orch", "t");
  const b = g("/api/orch", "t", { join: false });
  await tick();
  assert.equal(n, 2, "join:false fetched again while a GET was in flight");
  assert.notEqual(a, b);
  const c = g("/api/orch", "t");
  assert.equal(c, a, "default call joins the original in-flight GET, not the join:false one");
  await tick(); assert.equal(n, 2);
  const d = g("/api/orch", "t", { join: false }); await tick();
  assert.equal(n, 3); assert.notEqual(d, a); assert.notEqual(d, b);
  releases.forEach((r) => r());
  const [ra, rb, rc, rd] = await Promise.all([a, b, c, d]);
  assert.deepEqual([ra.body, rb.body, rc.body, rd.body], [{ k: 1 }, { k: 2 }, { k: 1 }, { k: 3 }]);
});

test("sharedGet: with only a join:false GET in flight, a default call fetches on its own", async () => {
  let n = 0; const releases: Array<() => void> = [];
  const f = async () => { n++; await new Promise<void>((r) => releases.push(r)); return { status: 200, json: async () => ({ n }) }; };
  const g = createSharedGet(f as never);
  const fresh = g("/x", "t", { join: false }); await tick();
  const plain = g("/x", "t"); await tick();
  assert.equal(n, 2); assert.notEqual(plain, fresh);
  assert.equal(g("/x", "t"), plain, "later default calls join the default one");
  releases.forEach((r) => r()); await Promise.all([fresh, plain]);
});

test("sharedGet: rejected fetch clears pending so next call retries", async () => {
  let n = 0; const g = createSharedGet((async () => { n++; if (n === 1) throw new Error("net"); return { status: 200, json: async () => ({}) }; }) as never);
  await assert.rejects(g("/x", "t")); await g("/x", "t"); assert.equal(n, 2);
});

test("sharedGet: 로그인이 풀린 답(401)이면 알리고, 막힘(403)이나 서버 오류(503)면 알리지 않는다", async () => {
  let told = 0;
  const g = createSharedGet((async (p: string) => ({ status: Number(p), json: async () => ({}) })) as never, () => { told++; });
  const seen = []; for (const s of ["200", "403", "503", "401"]) { await g(s, "t"); seen.push(told); }
  assert.deepEqual(seen, [0, 0, 0, 1]);
});
