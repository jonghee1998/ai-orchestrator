import test from "node:test";
import assert from "node:assert/strict";
import { createLiveLoader, type LiveView } from "./live-loader";
import type { SharedResponse } from "./center";
import { mergeOrchRepos } from "../orch/mergeRepos";

const R = (status: number, body: unknown): SharedResponse => ({ status, body });
const defer = <T,>() => { let res!: (v: T) => void; const p = new Promise<T>((r) => { res = r; }); return { p, res }; };

function live(responses: Array<SharedResponse | Error | Promise<SharedResponse>>) {
  const views: LiveView<number>[] = [];
  let i = 0;
  const l = createLiveLoader<number>({
    path: "/api/x", getToken: () => "tok",
    accept: () => (st, b) => (st === 200 && typeof (b as any)?.n === "number" ? (b as any).n : null),
    get: async () => { const r = responses[i++]; if (r instanceof Error) throw r; return r; },
    onChange: (v) => views.push(v),
  });
  return { l, views };
}

test("live: HTTP failure on a later poll keeps last good data and surfaces error", async () => {
  const { l, views } = live([R(200, { n: 1 }), R(500, {})]);
  assert.equal(await l.load(), true);
  assert.equal(await l.load(), false);
  const v = views.at(-1)!;
  assert.deepEqual(v.state, { kind: "ok", data: 1 });
  assert.equal(v.error, "HTTP 500");
});
test("live: network error after success keeps data; later success clears error", async () => {
  const { l, views } = live([R(200, { n: 1 }), new Error("boom"), R(200, { n: 2 })]);
  await l.load(); await l.load();
  assert.equal(views.at(-1)!.error, "네트워크 오류");
  assert.deepEqual(views.at(-1)!.state, { kind: "ok", data: 1 });
  await l.load();
  assert.deepEqual(views.at(-1), { state: { kind: "ok", data: 2 }, error: null });
});
test("live: failure before any good data replaces state (no stale to keep); 401 clears", async () => {
  const { l, views } = live([R(500, {}), R(200, { n: 1 }), R(401, {})]);
  await l.load();
  assert.deepEqual(views.at(-1)!.state, { kind: "error", detail: "HTTP 500" });
  await l.load(); await l.load();
  assert.deepEqual(views.at(-1), { state: { kind: "unauth" }, error: null });
});
test("live: stale response race — older slow response cannot overwrite newer one", async () => {
  const slow = defer<SharedResponse>();
  const { l, views } = live([slow.p, R(200, { n: 2 })]);
  const first = l.load();
  assert.equal(await l.load(), true);
  slow.res(R(500, {}));
  assert.equal(await first, false);
  assert.deepEqual(views.at(-1), { state: { kind: "ok", data: 2 }, error: null });
});
test("live: authenticated success with mocked response sends token and returns data", async () => {
  const calls: string[][] = [];
  const views: LiveView<number>[] = [];
  const l = createLiveLoader<number>({ path: "/api/x", getToken: () => " secret ", accept: () => (_s, b) => (b as any).n, get: async (p, t) => { calls.push([p, t]); return R(200, { n: 7 }); }, onChange: (v) => views.push(v) });
  assert.equal(await l.load(), true);
  assert.deepEqual(calls, [["/api/x", "secret"]]);
  assert.deepEqual(views.at(-1)!.state, { kind: "ok", data: 7 });
});
// ---- fresh / merge / lifecycle (상황판 새로고침·쓰기 직후 재조회)
type Repo = { repo: string; readAt?: number; v: string };
type O = { mode: string; repos: Repo[] };
const o = (a: number | undefined, b: number | undefined): O => ({ mode: "live", repos: [{ repo: "A", readAt: a, v: `a${a}` }, { repo: "B", readAt: b, v: `b${b}` }] });
const vals = (v: LiveView<O> | undefined) => (v?.state.kind === "ok" ? v.state.data.repos.map((r) => r.v) : v?.state.kind);
type Pending = { res: (r: SharedResponse) => void; rej: (e: Error) => void };

function orch(opts: { merge?: boolean; path?: string } = {}) {
  const calls: Array<{ p: string; o: { join?: boolean } | undefined }> = [];
  const pend: Pending[] = [];
  const views: LiveView<O>[] = [];
  const l = createLiveLoader<O>({
    path: opts.path ?? "/api/orch", getToken: () => "tok",
    accept: () => (st, b) => (st === 200 && (b as O)?.mode === "live" ? (b as O) : null),
    get: (p, _t, op) => { calls.push({ p, o: op }); return new Promise<SharedResponse>((res, rej) => { pend.push({ res, rej }); }); },
    onChange: (v) => views.push(v),
    merge: opts.merge === false ? undefined : mergeOrchRepos,
  });
  /** load 를 시작하고, 그 요청에 응답할 함수를 돌려준다. */
  const start = (lo?: { fresh?: boolean }) => { const p = l.load(lo); const h = pend[pend.length - 1]; return { p, ok: (body: O) => h.res(R(200, body)), status: (s: number) => h.res(R(s, {})), net: () => h.rej(new Error("net")) }; };
  /** 정상 데이터를 먼저 보여 준다. */
  const seed = async (body: O) => { const s = start(); s.ok(body); assert.equal(await s.p, true); };
  return { l, calls, views, start, seed };
}

test("live fresh: load() keeps path and passes no join option; load({fresh}) adds ?fresh=1 / &fresh=1 with join:false", async () => {
  const a = orch();
  a.start(); a.start({ fresh: true });
  assert.deepEqual(a.calls, [{ p: "/api/orch", o: undefined }, { p: "/api/orch?fresh=1", o: { join: false } }]);
  const b = orch({ path: "/api/x?a=1" });
  b.start({ fresh: true }); b.start();
  assert.deepEqual(b.calls, [{ p: "/api/x?a=1&fresh=1", o: { join: false } }, { p: "/api/x?a=1", o: undefined }]);
});

test("live fresh (a): fresh → poll start; poll finishes first (old) then fresh (new) → new; fresh true, poll false", async () => {
  const t = orch();
  const f = t.start({ fresh: true }); const n = t.start();
  n.ok(o(100, 100)); assert.equal(await n.p, false);
  f.ok(o(200, 200)); assert.equal(await f.p, true);
  assert.deepEqual(vals(t.views.at(-1)), ["a200", "b200"]);
  assert.equal(t.views.length, 1, "the old poll never rendered");
});

test("live fresh (b): fresh → poll start; fresh finishes first (new) then poll (old) → stays new", async () => {
  const t = orch();
  const f = t.start({ fresh: true }); const n = t.start();
  f.ok(o(200, 200)); assert.equal(await f.p, true);
  n.ok(o(100, 100)); assert.equal(await n.p, false);
  assert.deepEqual(vals(t.views.at(-1)), ["a200", "b200"]);
});

test("live fresh (c): fresh 500 → load false and the last good data stays", async () => {
  const t = orch(); await t.seed(o(100, 100));
  const f = t.start({ fresh: true }); f.status(500);
  assert.equal(await f.p, false);
  assert.deepEqual(vals(t.views.at(-1)), ["a100", "b100"]);
  assert.equal(t.views.at(-1)!.error, "HTTP 500");
});

test("live fresh (d): a later poll answering older readAt (another instance's cache) leaves data and returns false", async () => {
  const t = orch();
  const f = t.start({ fresh: true }); f.ok(o(200, 200)); assert.equal(await f.p, true);
  const before = t.views.length;
  const n = t.start(); n.ok(o(100, 100));
  assert.equal(await n.p, false);
  assert.deepEqual(vals(t.views.at(-1)), ["a200", "b200"]);
  assert.equal(t.views.length, before);
});

test("live fresh (e): a later poll answering newer readAt is applied", async () => {
  const t = orch();
  const f = t.start({ fresh: true }); f.ok(o(200, 200)); await f.p;
  const n = t.start(); n.ok(o(300, 300));
  assert.equal(await n.p, true);
  assert.deepEqual(vals(t.views.at(-1)), ["a300", "b300"]);
});

test("live fresh (e2): A=300·B=100 shown, poll answers A=200·B=150 → A stays 300, B becomes 150, load true", async () => {
  const t = orch(); await t.seed(o(300, 100));
  const n = t.start(); n.ok(o(200, 150));
  assert.equal(await n.p, true);
  const v = t.views.at(-1)!;
  assert.equal(v.state.kind, "ok");
  if (v.state.kind === "ok") assert.deepEqual(v.state.data.repos, [{ repo: "A", readAt: 300, v: "a300" }, { repo: "B", readAt: 150, v: "b150" }]);
});

test("live fresh (f): data without readAt, or a loader without merge, is applied as before", async () => {
  const t = orch(); await t.seed(o(300, 300));
  const n = t.start(); n.ok(o(undefined, undefined));
  assert.equal(await n.p, true);
  assert.deepEqual(vals(t.views.at(-1)), ["aundefined", "bundefined"]);
  const u = orch({ merge: false }); await u.seed(o(300, 300));
  const m = u.start(); m.ok(o(100, 100));
  assert.equal(await m.p, true);
  assert.deepEqual(vals(u.views.at(-1)), ["a100", "b100"]);
});

test("live fresh (g): dispose() during a fresh read → its success never renders and load is false; polls too", async () => {
  const t = orch();
  const f = t.start({ fresh: true });
  t.l.dispose();
  f.ok(o(200, 200));
  assert.equal(await f.p, false);
  assert.equal(t.views.length, 0, "onChange never called");
  const u = orch(); await u.seed(o(100, 100));
  const n = u.start(); const before = u.views.length;
  u.l.dispose(); n.ok(o(300, 300));
  assert.equal(await n.p, false);
  assert.equal(u.views.length, before);
  const e = u.start(); e.status(500);
  assert.equal(await e.p, false);
  assert.equal(u.views.length, before, "load after dispose renders nothing (errors included)");
});

test("live fresh (h): with good data, fresh → poll start → fresh 503 / network error → error shown, data kept, fresh false", async () => {
  for (const kind of ["503", "net"] as const) {
    const t = orch(); await t.seed(o(100, 100));
    const f = t.start({ fresh: true }); const n = t.start();
    if (kind === "503") f.status(503); else f.net();
    assert.equal(await f.p, false);
    const v = t.views.at(-1)!;
    assert.deepEqual(vals(v), ["a100", "b100"]);
    assert.equal(v.error, kind === "503" ? "서버 설정 없음 (unconfigured)" : "네트워크 오류");
    n.ok(o(300, 300));
    assert.equal(await n.p, false, "the poll started during the fresh read is dropped");
    assert.equal(t.views.at(-1), v);
  }
});

test("live fresh (i): without data, fresh → poll start → fresh 401 → unauth", async () => {
  const t = orch();
  const f = t.start({ fresh: true }); const n = t.start();
  f.status(401);
  assert.equal(await f.p, false);
  assert.deepEqual(t.views.at(-1), { state: { kind: "unauth" }, error: null });
  n.ok(o(100, 100)); assert.equal(await n.p, false);
  assert.deepEqual(t.views.at(-1), { state: { kind: "unauth" }, error: null });
});

test("live fresh: only the last fresh request counts; a stale merged fresh answer returns false", async () => {
  const t = orch(); await t.seed(o(300, 300));
  const f1 = t.start({ fresh: true }); const f2 = t.start({ fresh: true });
  f2.ok(o(100, 100)); assert.equal(await f2.p, false, "every repo older than shown → stale → false");
  f1.ok(o(400, 400)); assert.equal(await f1.p, false, "superseded fresh");
  assert.deepEqual(vals(t.views.at(-1)), ["a300", "b300"]);
});

test("live: no token → notoken without fetching", async () => {
  let n = 0;
  const l = createLiveLoader<number>({ path: "/a", getToken: () => "  ", accept: () => () => 1, get: async () => { n++; return R(200, {}); }, onChange: () => {} });
  assert.equal(await l.load(), false);
  assert.equal(n, 0);
  assert.equal(l.getView().state.kind, "notoken");
});
