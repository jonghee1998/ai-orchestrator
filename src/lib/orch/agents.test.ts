import assert from "node:assert/strict";
import test from "node:test";
import { activeAgents, workingModel } from "./agents";
import { type OrchRun, type OrchStatus, type RunStep, type Switches } from "./model";

const sw = (o: Partial<Switches> = {}): Switches => ({ sonnet: true, opus: true, fable: true, codex: true, paused: false, auto: false, codexDev: true, ...o });
const step = (id: number, o: Partial<RunStep> = {}): RunStep => ({ id, title: `스텝 ${id}`, state: "current", checks: [], ...o });
function run(o: Partial<OrchRun> = {}): OrchRun {
  return {
    repo: "o/a", number: 1, url: "u1", goal: "g", name: "g", status: "implementing", statusLabel: "", step: 1, nowSteps: [1], total: 1, passed: 0, steps: [step(1)],
    pr: null, finalPr: null, retries: 0, held: null, reason: null, updatedAt: null, needsUser: false, next: "", show: "work", at: null, kinds: null, minutes: null, cost: null, log: [], ...o,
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
  const mk = (status: OrchStatus, n: number) => run({ status, number: n, url: `u${n}`, ...(status === "blocked" ? { waits: "답을 기다림" } : {}) });
  const rows = activeAgents(
    [mk("implementing", 1), mk("fixing", 2), mk("reviewing", 3), mk("blocked", 5), mk("finalizing", 6), mk("waiting", 7), mk("done", 8), mk("cancelled", 9)],
    { "o/a": sw() },
  );
  assert.deepEqual(rows.map((r) => r.agent), ["sonnet", "opus", "fable", "codex", "user"]);
  assert.deepEqual(row(rows, "sonnet").items.map((i) => [i.number, i.activity]), [[1, "구현 중"], [2, "수정 중"]]);
  assert.deepEqual(row(rows, "codex").items.map((i) => [i.number, i.activity]), [[3, "검수 중"]]);
  assert.deepEqual(row(rows, "user").items.map((i) => [i.number, i.activity]), [[5, "답을 기다림"]]);
  assert.deepEqual(row(rows, "opus").items, []);
  const off = activeAgents([mk("implementing", 1), mk("reviewing", 3)], { "o/a": sw({ codex: false, sonnet: false }) });
  assert.deepEqual(row(off, "opus").items.map((i) => i.number), [1, 3], "Codex나 Sonnet을 끄면 Opus가 한다");
  const out = activeAgents([mk("implementing", 1), mk("reviewing", 3)], { "o/a": sw() }, [], ["codex"]);
  assert.deepEqual(["sonnet", "opus", "codex"].map((a) => row(out, a as never).items.map((i) => i.number)), [[1], [3], []], "Codex가 켜져 있어도 한도나 로그인 탓에 못 쓰면 Opus가 검수한다");
  assert.equal(row(out, "codex").off, false, "못 쓰는 것과 끈 것은 다르다");
});

test("multiple repos mix per their own switches; item fields", () => {
  const a = run({ repo: "o/a", number: 1, goal: "ga", name: "na", step: 2, total: 4, steps: [step(2)] });
  const b = run({ repo: "o/b", number: 2, url: "u2" });
  const rows = activeAgents([a, b], { "o/a": sw(), "o/b": sw({ sonnet: false }) });
  assert.deepEqual(row(rows, "sonnet").items, [{ repo: "o/a", number: 1, url: "u1", goal: "ga", name: "na", step: 2, total: 4, activity: "구현 중" }]);
  assert.deepEqual(row(rows, "opus").items.map((i) => i.repo), ["o/b"]);
});

test("empty input: four idle rows", () => {
  const rows = activeAgents([], {});
  assert.deepEqual(rows.map((r) => [r.agent, r.items.length, r.off]), [["sonnet", 0, false], ["opus", 0, false], ["fable", 0, false], ["codex", 0, false], ["user", 0, false]]);
});

// ---- switches
test("null switches → engine defaults (all on)", () => {
  const rows = activeAgents([run(), run({ status: "reviewing", number: 2 })], { "o/a": null });
  assert.deepEqual([row(rows, "sonnet").items.length, row(rows, "codex").items.length], [1, 1]);
  assert.ok(rows.every((r) => !r.off));
  assert.equal(row(activeAgents([run()], {}), "sonnet").items.length, 1); // repo missing from map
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

test("activeAgents: 답을 기다리는 run은 무엇을 기다리는지와 함께 user 행에 한 번, 아닌 finalizing·held run은 어느 행에도 없음", () => {
  for (const [status, waits] of [["finalizing", "사진 확인 대기"], ["finalizing", "합치기 확인 대기"], ["waiting", "시작 전 확인"], ["blocked", "답을 기다림"]] as const) {
    const rows = activeAgents([run({ status, waits })], { "o/a": sw() });
    assert.deepEqual(rows.flatMap((r) => r.items.map((i) => [r.agent, i.activity])), [["user", waits]]);
  }
  for (const r of [run({ status: "finalizing" }), run({ status: "finalizing", waits: null, held: "x" }), run({ status: "implementing", held: "x" })]) {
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

// ---- AI 브리프 실행 줄

test("activeAgents: 꺼진 모델의 일은 다음 모델 줄", () => {
  const base = { repo: "o/a", workflow: "brief.yml", title: "t", url: "u", activity: "AI 브리프 작성 중", startedAt: "" };
  const rows = activeAgents([], { "o/a": sw({ codex: false }) }, [{ ...base, agent: "codex" }]);
  assert.equal(row(rows, "opus").items.length, 1, "Codex를 껐으면 Opus가 한다");
  const next = activeAgents([], { "o/a": sw({ opus: false }) }, [{ ...base, agent: "opus" }]);
  assert.equal(row(next, "sonnet").items.length, 1, "Opus를 껐으면 Sonnet이 한다");
  const unread = activeAgents([], {}, [{ ...base, agent: "sonnet" }]);
  assert.equal(row(unread, "sonnet").items.length, 1, "스위치를 못 읽으면 모두 ON으로 계산");
});
