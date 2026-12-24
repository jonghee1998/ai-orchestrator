import assert from "node:assert/strict";
import test from "node:test";
import { activeAgents } from "./agents";
import type { OrchRun, RunLane, RunStep, Switches, WorkMark } from "./model";

const sw = (o: Partial<Switches> = {}): Switches => ({ sonnet: true, opus: true, fable: true, codex: true, paused: false, auto: false, codexDev: true, ...o });
const step = (id: number, o: Partial<RunStep> = {}): RunStep => ({ id, title: `스텝 ${id}`, state: "current", checks: [], model: null, task: null, ...o });
const lane = (n: number, status: RunLane["status"], o: Partial<RunLane> = {}): RunLane => ({ step: n, status, retries: 0, held: null, ...o });
function run(o: Partial<OrchRun> = {}): OrchRun {
  return {
    repo: "o/a", number: 1, url: "u1", goal: "g", name: "g", status: "implementing", statusLabel: "", step: 1, nowSteps: [1, 2], total: 2, passed: 0, steps: [step(1), step(2)],
    pr: null, finalPr: null, retries: 0, maxRetries: 3, planModel: null, held: null, reason: null, updatedAt: null, needsUser: false, next: "", phase: null, ...o,
  };
}
const row = (rows: ReturnType<typeof activeAgents>, a: string) => rows.find((r) => r.agent === a)!;
const view = (rows: ReturnType<typeof activeAgents>, a: string) => row(rows, a).items.map((i) => `${i.step} ${i.activity}`);
const sws = { "o/a": sw() };

test("activeAgents: 레인 없으면 run 값 한 항목", () => {
  for (const lanes of [undefined, null, []]) {
    const rows = activeAgents([run({ lanes })], sws);
    assert.deepEqual(view(rows, "sonnet"), ["1 구현 중"]);
  }
});

test("activeAgents: 레인 1 implementing + 레인 2 reviewing → sonnet·codex 한 줄씩", () => {
  const rows = activeAgents([run({ lanes: [lane(1, "implementing"), lane(2, "reviewing")] })], sws);
  assert.deepEqual(view(rows, "sonnet"), ["1 구현 중"]);
  assert.deepEqual(view(rows, "codex"), ["2 검수 중"]);
  assert.equal(row(rows, "opus").items.length, 0);
});

test("activeAgents: 레인 1 held, 레인 2 fixing(retries 2) → opus 하나", () => {
  const rows = activeAgents([run({ lanes: [lane(1, "implementing", { held: "이유" }), lane(2, "fixing", { retries: 2 })] })], sws);
  assert.deepEqual(view(rows, "opus"), ["2 수정 중"]);
  assert.equal(row(rows, "sonnet").items.length, 0);
  assert.equal(row(rows, "codex").items.length, 0);
});

test("activeAgents: 레인마다 항목 — 둘 다 implementing이면 sonnet 두 개", () => {
  const rows = activeAgents([run({ lanes: [lane(1, "implementing"), lane(2, "implementing")] })], sws);
  assert.deepEqual(view(rows, "sonnet"), ["1 구현 중", "2 구현 중"]);
});

test("activeAgents: 레인마다 자기 스텝의 model로 모델을 고른다", () => {
  const rows = activeAgents([run({ steps: [step(1), step(2, { model: "opus" })], lanes: [lane(1, "implementing"), lane(2, "implementing")] })], sws);
  assert.deepEqual(view(rows, "sonnet"), ["1 구현 중"]);
  assert.deepEqual(view(rows, "opus"), ["2 구현 중"]);
});

// ---- Step 2: 레인마다 엔진이 적은 표식·한도로 고른다
const NOW = Date.parse("2026-12-23T12:00:00Z");
const mk = (o: Partial<WorkMark> = {}): WorkMark => ({ codexAsked: false, claudeAsked: false, codexFailed: false, impl: null, dispatchedAt: null, ...o });

test("activeAgents: 레인마다 자기 표식으로 검수자를 고른다", () => {
  const rows = activeAgents([run({ lanes: [lane(1, "reviewing", { mark: mk({ claudeAsked: true }) }), lane(2, "reviewing", { mark: mk({ codexAsked: true }) })] })], sws, [], NOW);
  assert.deepEqual(view(rows, "opus"), ["1 검수 중"]);
  assert.deepEqual(view(rows, "codex"), ["2 검수 중"]);
  assert.equal(row(rows, "sonnet").items.length, 0);
});

test("activeAgents: run 값 mark가 레인과 달라도 레인 것을 쓴다", () => {
  // run 값은 claudeAsked지만 레인은 codexAsked → codex. 레인에 mark가 없으면 run 값을 빌리지 않는다.
  const rows = activeAgents([run({ mark: mk({ claudeAsked: true }), lanes: [lane(1, "reviewing", { mark: mk({ codexAsked: true }) }), lane(2, "reviewing")] })], sws, [], NOW);
  assert.deepEqual(view(rows, "codex"), ["1 검수 중", "2 검수 중"]);
  assert.equal(row(rows, "opus").items.length, 0);
});

test("activeAgents: Claude 한도 전에 맡긴 레인은 sonnet, 한도 뒤에 맡긴 레인은 codex", () => {
  const limits = { claudeUntil: "2026-12-23T18:00:00Z", claudeAt: "2026-12-23T08:00:00Z", codexUntil: null };
  const rows = activeAgents([run({ limits, lanes: [
    lane(1, "implementing", { mark: mk({ dispatchedAt: "2026-12-23T07:00:00Z" }) }),
    lane(2, "implementing", { mark: mk({ dispatchedAt: "2026-12-23T09:00:00Z" }) }),
  ] })], sws, [], NOW);
  assert.deepEqual(view(rows, "sonnet"), ["1 구현 중"]);
  assert.deepEqual(view(rows, "codex"), ["2 구현 중"]);
});
