import assert from "node:assert/strict";
import test from "node:test";
import { activeAgents, agentMeta, workingModel } from "./agents";
import { type OrchRun, type OrchStatus, type RunStep, type Switches } from "./model";

const sw = (o: Partial<Switches> = {}): Switches => ({ sonnet: true, opus: true, fable: true, codex: true, paused: false, auto: false, codexDev: true, ...o });
const step = (id: number, o: Partial<RunStep> = {}): RunStep => ({ id, title: `스텝 ${id}`, state: "current", checks: [], ...o });
function run(o: Partial<OrchRun> = {}): OrchRun {
  return {
    repo: "o/a", number: 1, url: "u1", goal: "g", name: "g", status: "implementing", statusLabel: "", step: 1, nowSteps: [1], total: 1, passed: 0, steps: [step(1)],
    pr: null, finalPr: null, retries: 0, maxRetries: 3, held: null, reason: null, updatedAt: null, needsUser: false, next: "", phase: null, ...o,
  };
}
const row = (rows: ReturnType<typeof activeAgents>, a: string) => rows.find((r) => r.agent === a)!;

test("workingModel: 꺼진 모델은 차례로 다음 것(엔진 switches.mjs의 NEXT와 같은 차례), 모두 꺼졌으면 하던 모델", () => {
  assert.deepEqual((["fable", "opus", "sonnet"] as const).map((m) => workingModel(m, sw())), ["fable", "opus", "sonnet"]);
  assert.deepEqual([workingModel("fable", sw({ fable: false })), workingModel("fable", sw({ fable: false, opus: false })), workingModel("opus", sw({ opus: false })), workingModel("sonnet", sw({ sonnet: false }))], ["opus", "sonnet", "sonnet", "opus"]);
  assert.equal(workingModel("opus", sw({ opus: false, sonnet: false })), "opus");
});

test("fable row off only when OFF in every repo read", () => {
  assert.equal(row(activeAgents([], { a: sw({ fable: false }), b: sw({ fable: false }) }), "fable").off, true);
  assert.equal(row(activeAgents([], { a: sw({ fable: false }), b: sw() }), "fable").off, false);
});

// ---- assignment by status
test("status → agent assignment", () => {
  const mk = (status: OrchStatus, n: number) => run({ status, number: n, url: `u${n}` });
  const rows = activeAgents(
    [mk("implementing", 1), mk("fixing", 2), mk("reviewing", 3), mk("blocked", 5), mk("finalizing", 6), mk("waiting", 7), mk("done", 8), mk("cancelled", 9)],
    { "o/a": sw() },
  );
  assert.deepEqual(rows.map((r) => r.agent), ["sonnet", "opus", "fable", "codex", "user"]);
  assert.deepEqual(row(rows, "opus").items.map((i) => [i.number, i.activity]), [[1, "구현 중"], [2, "수정 중"], [3, "검수 중"]]);
  assert.deepEqual(row(rows, "user").items.map((i) => [i.number, i.activity]), [[5, "멈춤 확인 필요"]]);
  assert.deepEqual([row(rows, "sonnet").items, row(rows, "codex").items], [[], []]);
});

test("multiple repos mix per their own switches; item fields", () => {
  const a = run({ repo: "o/a", number: 1, goal: "ga", name: "na", step: 2, total: 4, steps: [step(2)] });
  const b = run({ repo: "o/b", number: 2, url: "u2" });
  const rows = activeAgents([a, b], { "o/a": sw(), "o/b": sw({ opus: false }) });
  assert.deepEqual(row(rows, "opus").items, [{ repo: "o/a", number: 1, url: "u1", goal: "ga", name: "na", step: 2, total: 4, activity: "구현 중" }]);
  assert.deepEqual(row(rows, "sonnet").items.map((i) => i.repo), ["o/b"]);
});

test("empty input: four idle rows", () => {
  const rows = activeAgents([], {});
  assert.deepEqual(rows.map((r) => [r.agent, r.items.length, r.off]), [["sonnet", 0, false], ["opus", 0, false], ["fable", 0, false], ["codex", 0, false], ["user", 0, false]]);
});

// ---- switches
test("null switches → engine defaults (all on)", () => {
  const rows = activeAgents([run(), run({ status: "reviewing", number: 2 })], { "o/a": null });
  assert.equal(row(rows, "opus").items.length, 2);
  assert.ok(rows.every((r) => !r.off));
  assert.equal(row(activeAgents([run()], {}), "opus").items.length, 1); // repo missing from map
});

test("off: true only when OFF in every repo with switches", () => {
  const some = activeAgents([], { "o/a": sw({ opus: false }), "o/b": sw() });
  assert.equal(row(some, "opus").off, false);
  const all = activeAgents([], { "o/a": sw({ opus: false, codex: false }), "o/b": sw({ opus: false }) });
  assert.equal(row(all, "opus").off, true);
  assert.equal(row(all, "codex").off, false);
  assert.equal(row(all, "sonnet").off, false);
  assert.equal(row(all, "user").off, false);
  const withNull = activeAgents([], { "o/a": sw({ opus: false }), "o/b": null });
  assert.equal(row(withNull, "opus").off, true); // unread repo is ignored
});

test("held runs are excluded", () => {
  const rows = activeAgents([run({ held: "Sonnet·Opus가 모두 OFF" }), run({ status: "reviewing", held: "x", number: 2 })], { "o/a": sw() });
  assert.ok(rows.every((r) => r.items.length === 0));
});

test("activeAgents: 사진 확인 대기 run은 user 행에 한 번, screenWait 없는 finalizing·held run은 어느 행에도 없음", () => {
  for (const held of [null, "전체 일시정지(ORCH_PAUSED) 상태"]) {
    for (const screenWait of ["ask", "labeled"] as const) {
      const rows = activeAgents([run({ status: "finalizing", screenWait, held })], { "o/a": sw() });
      assert.equal(row(rows, "user").items.length, 1);
      assert.equal(row(rows, "user").items[0].activity, "사진 확인 대기");
      for (const a of ["sonnet", "opus", "fable", "codex"]) assert.equal(row(rows, a).items.length, 0, a);
    }
  }
  for (const r of [run({ status: "finalizing" }), run({ status: "finalizing", screenWait: null, held: "x" }), run({ status: "implementing", held: "x", screenWait: "ask" })]) {
    assert.ok(activeAgents([r], { "o/a": sw() }).every((x) => x.items.length === 0));
  }
});

test("Actions AI jobs: lab-fable·lab-idea → Fable (OFF면 Opus), brief → Opus, 코드 실행(lab-forecast)은 빠짐", async () => {
  const { parseAiJobs } = await import("./model");
  const json = { workflow_runs: [
    { path: ".github/workflows/lab-fable.yml", display_title: "lab-fable design", html_url: "https://example.com/1", status: "in_progress", run_started_at: "t" },
    { path: ".github/workflows/lab-fable.yml", display_title: "lab-fable judge", html_url: "https://example.com/2", status: "queued" },
    { path: ".github/workflows/lab-idea.yml", display_title: "합성 아이디어", html_url: "https://example.com/3", status: "in_progress" },
    { path: ".github/workflows/brief.yml", display_title: "brief", html_url: "https://example.com/4", status: "in_progress" },
    { path: ".github/workflows/lab-forecast.yml", display_title: "lab-forecast dev", html_url: "https://example.com/5", status: "in_progress" },
    { path: ".github/workflows/lab-fable.yml", display_title: "done", html_url: "https://example.com/6", status: "completed" },
  ] };
  const jobs = parseAiJobs(json).map((j) => ({ ...j, repo: "o/a" }));
  assert.deepEqual(jobs.map((j) => j.activity), ["실험 설계 중", "실험 판정 중", "실험 아이디어 검토 중", "AI 브리프 작성 중"]);
  const on = activeAgents([], { "o/a": sw() }, jobs);
  assert.equal(row(on, "fable").items.length, 3);
  assert.equal(row(on, "opus").items.length, 1);
  assert.equal(row(on, "fable").items[0].label, "Actions");
  const off = activeAgents([], { "o/a": sw({ fable: false }) }, jobs);
  assert.equal(row(off, "fable").items.length, 0);
  assert.equal(row(off, "opus").items.length, 4);
  assert.deepEqual(parseAiJobs({}), []);
});

// ---- Step 2: 엔진이 적은 표식으로 검수자·구현 담당 고르기
import { codexBuilds, reviewerOf } from "./agents";
import type { RunLimits, WorkMark } from "./model";

type EngineExtra = {
  codexUsable: (a: { sw: Switches; st: object; nowMs: number }) => { ok: boolean };
  reviewRoute: (sw: Switches, codexUnavailable: boolean) => "codex" | "claude" | null;
  pickImpl: (st: object, sw: Switches, nowMs: number) => "codex" | "claude";
};
const NOW = Date.parse("2026-12-23T12:00:00Z");
const FUTURE = "2026-12-23T18:00:00Z";
const PAST = "2026-12-23T06:00:00Z";
const mk = (o: Partial<WorkMark> = {}): WorkMark => ({ codexAsked: false, claudeAsked: false, codexFailed: false, impl: null, dispatchedAt: null, ...o });
const lim = (o: Partial<RunLimits> = {}): RunLimits => ({ claudeUntil: null, claudeAt: null, codexUntil: null, ...o });

// ---- planner 실행(계획 쓰기·감사 등) 줄

test("activeAgents: codex 단계면 codex 줄, Claude 작업은 꺼진 모델 대신 다음 모델 줄", () => {
  const base = { repo: "o/a", workflow: "idea-review.yml", title: "t", url: "u", activity: "아이디어 검토 중", startedAt: "" };
  const rows = activeAgents([], { "o/a": sw({ codex: false }) }, [{ ...base, agent: "codex", engine: true }]);
  assert.equal(row(rows, "codex").items.length, 1, "스위치와 상관없이 codex 줄");
  const next = activeAgents([], { "o/a": sw({ opus: false }) }, [{ ...base, agent: "opus" }]);
  assert.equal(row(next, "sonnet").items.length, 1, "Opus를 껐으면 Sonnet이 한다");
  const unread = activeAgents([], {}, [{ ...base, agent: "sonnet", engine: true }]);
  assert.equal(row(unread, "sonnet").items.length, 1, "스위치를 못 읽으면 모두 ON으로 계산");
});
