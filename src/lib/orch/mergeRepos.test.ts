import test from "node:test";
import assert from "node:assert/strict";
import { mergeOrchRepos } from "./mergeRepos";

type D = { mode?: string; generatedAt?: string; canWrite?: boolean; canRefreshUsage?: boolean; claudeLive?: unknown; codexLive?: unknown; repos: { repo: string; readAt?: number; v: string }[] };
const d = (repos: D["repos"], top: Partial<D> = {}): D => ({ mode: "live", generatedAt: "g", canWrite: false, repos, ...top });

test("mergeOrchRepos ㉠: A=300·B=100 shown, A=200·B=150 arrives → A kept (300), B updated (150), not stale", () => {
  const prev = d([{ repo: "A", readAt: 300, v: "a300" }, { repo: "B", readAt: 100, v: "b100" }]);
  const next = d([{ repo: "A", readAt: 200, v: "a200" }, { repo: "B", readAt: 150, v: "b150" }]);
  const m = mergeOrchRepos(prev, next);
  assert.equal(m.stale, false);
  assert.deepEqual(m.data.repos, [{ repo: "A", readAt: 300, v: "a300" }, { repo: "B", readAt: 150, v: "b150" }]);
  assert.equal(m.data.repos[0], prev.repos[0]);
});

test("mergeOrchRepos ㉡: every repo older (A=200·B=50) → stale", () => {
  const prev = d([{ repo: "A", readAt: 300, v: "a300" }, { repo: "B", readAt: 100, v: "b100" }]);
  const m = mergeOrchRepos(prev, d([{ repo: "A", readAt: 200, v: "a200" }, { repo: "B", readAt: 50, v: "b50" }]));
  assert.equal(m.stale, true);
  assert.deepEqual(m.data.repos.map((r) => r.v), ["a300", "b100"]);
});

test("mergeOrchRepos ㉢: missing or non-number readAt → next item", () => {
  const prev = d([{ repo: "A", readAt: 300, v: "a300" }, { repo: "B", v: "b-old" }, { repo: "C", readAt: 300, v: "c300" }]);
  const next = d([{ repo: "A", v: "a-new" }, { repo: "B", readAt: 1, v: "b-new" }, { repo: "C", readAt: "1" as unknown as number, v: "c-new" }]);
  const m = mergeOrchRepos(prev, next);
  assert.equal(m.stale, false);
  assert.deepEqual(m.data.repos.map((r) => r.v), ["a-new", "b-new", "c-new"]);
});

test("mergeOrchRepos ㉣: added repo comes from next, removed repo drops, order follows next", () => {
  const prev = d([{ repo: "A", readAt: 300, v: "a300" }, { repo: "B", readAt: 300, v: "b300" }]);
  const next = d([{ repo: "C", readAt: 10, v: "c10" }, { repo: "A", readAt: 100, v: "a100" }]);
  const m = mergeOrchRepos(prev, next);
  assert.deepEqual(m.data.repos.map((r) => r.v), ["c10", "a300"]);
  assert.equal(m.stale, false);
});

test("mergeOrchRepos ㉤: top-level fields come from next; non-live mode returns next as is", () => {
  const prev = d([{ repo: "A", readAt: 300, v: "a300" }], { generatedAt: "old", canWrite: true, canRefreshUsage: true, claudeLive: { ok: true }, codexLive: { ok: true } });
  const next = d([{ repo: "A", readAt: 100, v: "a100" }], { generatedAt: "new", canWrite: false, canRefreshUsage: false, claudeLive: null, codexLive: { ok: false } });
  const m = mergeOrchRepos(prev, next);
  assert.equal(m.data.generatedAt, "new"); assert.equal(m.data.canWrite, false); assert.equal(m.data.canRefreshUsage, false);
  assert.equal(m.data.claudeLive, null); assert.deepEqual(m.data.codexLive, { ok: false }); assert.equal(m.data.mode, "live");
  assert.equal(m.data.repos[0].v, "a300");
  const nl = d([{ repo: "A", readAt: 100, v: "a100" }], { mode: undefined });
  assert.deepEqual(mergeOrchRepos(prev, nl), { data: nl, stale: false });
  assert.deepEqual(mergeOrchRepos({ ...prev, mode: "unconfigured" }, next), { data: next, stale: false });
});

test("mergeOrchRepos: empty next repos is never stale", () => {
  const m = mergeOrchRepos(d([{ repo: "A", readAt: 1, v: "a" }]), d([]));
  assert.deepEqual(m, { data: d([]), stale: false });
});
