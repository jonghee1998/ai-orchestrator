import assert from "node:assert/strict";
import test from "node:test";
import { activeAgents, agentMeta, pickModel, resolveModel } from "./agents";
import { parseRun, type OrchRun, type OrchStatus, type RunStep, type Switches } from "./model";

const sw = (o: Partial<Switches> = {}): Switches => ({ sonnet: true, opus: true, fable: true, codex: true, paused: false, auto: false, codexDev: true, ...o });
const step = (id: number, o: Partial<RunStep> = {}): RunStep => ({ id, title: `스텝 ${id}`, state: "current", checks: [], model: null, task: null, ...o });
function run(o: Partial<OrchRun> = {}): OrchRun {
  return {
    repo: "o/a", number: 1, url: "u1", goal: "g", name: "g", status: "implementing", statusLabel: "", step: 1, nowSteps: [1], total: 1, passed: 0, steps: [step(1)],
    pr: null, finalPr: null, retries: 0, maxRetries: 3, planModel: null, held: null, reason: null, updatedAt: null, needsUser: false, next: "", phase: null, ...o,
  };
}
const row = (rows: ReturnType<typeof activeAgents>, a: string) => rows.find((r) => r.agent === a)!;

test("activeAgents: 계획 형식이 깨진 작업은 사용자 줄에만 있다", () => {
  const broken = (status: OrchStatus, o: Partial<OrchRun> = {}) =>
    run({ status, steps: [], total: 0, nowSteps: [], passed: 0, step: 2, planError: "계획 형식을 읽지 못함", needsUser: true, ...o });
  for (const status of ["implementing", "fixing", "reviewing", "rechecking", "finalizing"] as const) {
    for (const held of [null, "Claude 사용량 한도"]) {
      const rows = activeAgents([broken(status, { held, screenWait: status === "finalizing" ? "ask" : null })], { "o/a": sw() });
      assert.deepEqual(row(rows, "user").items.map((i) => i.activity), ["계획 형식 확인 필요"], `${status} ${held}`);
      for (const a of ["sonnet", "opus", "fable", "codex"]) assert.equal(row(rows, a).items.length, 0, `${status} ${a}`);
    }
  }
  const blocked = activeAgents([broken("blocked")], { "o/a": sw() });
  assert.deepEqual(row(blocked, "user").items.map((i) => i.activity), ["멈춤 확인 필요"]);
  const merge = activeAgents([broken("awaiting_merge")], { "o/a": sw() });
  assert.deepEqual(row(merge, "user").items.map((i) => i.activity), ["반영 승인 대기"]);
  const item = row(blocked, "user").items[0];
  assert.ok(!agentMeta(item, "나").includes("/0"));
  assert.ok(!agentMeta({ ...item, activity: "검수 중", step: 2, total: 0 }, "Opus").includes("/0"));
  assert.equal(agentMeta({ ...item, activity: "검수 중", step: 2, total: 3, number: 758 }, "Opus"), "Opus · 검수 중 2/3 · #758");
});

// ---- engine parity: compare the copy against scripts/orch/core.mjs
type Core = {
  pickModel: (plan: unknown, id: number, retries: number) => { model: string; why: string };
  resolveModel: (pick: { model: string; why: string }, sw: Switches) => { model: string } | { hold: string };
};
async function core(): Promise<Core> {
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  return (new Function("p", "return import(p)") as (p: string) => Promise<Core>)(pathToFileURL(path.resolve("scripts/orch/core.mjs")).href);
}
const kind = (m: string | null) => (m === null ? "hold" : /opus/i.test(m) ? "opus" : "sonnet");

type PStep = { id: number; title?: string; task?: string; model?: string; paths?: string[] };

test("pickModel/resolveModel match scripts/orch/core.mjs", async () => {
  const eng = await core();
  const cases: { plan: { model?: string; steps: PStep[] }; retries: number }[] = [];
  const add = (steps: PStep[], model?: string, retries = 0) => cases.push({ plan: { ...(model ? { model } : {}), steps }, retries });
  add([{ id: 1, title: "버튼 색 변경", task: "색만 바꾼다" }]); // plain
  add([{ id: 1, title: "버튼", task: "로그인 세션 수정" }]); // task text no longer counts (2.89.0)
  add([{ id: 1, title: "버튼", task: "x", paths: ["lib/auth/session.ts"] }]); // risky path
  add([{ id: 1, title: "권한표 문서", task: "x", paths: ["docs/BOT_PAT.md", "tests/a.test.mjs"] }]); // docs/tests only
  add([{ id: 1, title: "배포 점검", task: "x", paths: ["scripts/check.mjs"] }]); // risky title
  add([{ id: 1, title: "DB 마이그레이션", task: "x" }]); // risky in title only
  add([{ id: 1, title: "t", task: "x", model: "opus" }]); // step
  add([{ id: 1, title: "t", task: "x", model: "sonnet" }], "opus"); // step beats plan
  add([{ id: 1, title: "t", task: "x" }], "opus"); // plan
  add([{ id: 1, title: "t", task: "x" }], "sonnet");
  add([{ id: 1, title: "t", task: "x", model: "claude-opus-4-5" }]); // full model id
  add([{ id: 1, title: "t", task: "x", model: "claude-sonnet-4-5" }]);
  add([{ id: 1, title: "t", task: "x", model: "claude-haiku-4-5" }], undefined, 2);
  add([{ id: 1, title: "t", task: "x" }], undefined, 2); // escalate
  add([{ id: 1, title: "t", task: "x" }], undefined, 1); // not yet
  add([{ id: 1, title: "t", task: "x", model: "opus" }], undefined, 5);
  add([{ id: 1, title: "t" }]); // no task
  add([{ id: 1, title: "인증 정리" }], "sonnet", 3); // plan sonnet + retries
  const switchSets = [sw(), sw({ sonnet: false }), sw({ opus: false }), sw({ sonnet: false, opus: false })];
  for (const { plan, retries } of cases) {
    for (const s of switchSets) {
      const e = eng.pickModel(plan, 1, retries);
      const er = eng.resolveModel(e, s);
      const r = run({
        planModel: plan.model ?? null,
        retries,
        steps: plan.steps.map((p) => step(p.id, { title: p.title ?? "", task: p.task ?? null, model: p.model ?? null, paths: p.paths ?? null })),
      });
      const mine = pickModel(r, 1, retries);
      const ctx = JSON.stringify({ plan, retries, s });
      assert.equal(mine, e.model, ctx);
      assert.equal(kind(resolveModel(mine, s)), "hold" in er ? "hold" : kind(er.model), ctx);
    }
  }
});

test("pickModel: 스텝 모델·계획 모델·경로·제목·고치기 횟수의 모든 조합이 엔진과 같다", async () => {
  const eng = await core();
  const NOTE = "배포 패치노트", LOGIN = "로그인 정리";   // 둘 다 위험한 제목: 경로가 모두 코드가 아니면 가벼운 일
  const kinds: { title: string; paths?: string[] }[] = [
    { title: "버튼 색 변경" }, { title: "버튼 색 변경", paths: ["src/lib/ui.ts"] }, { title: "버튼", paths: ["src/lib/auth/a.ts"] },
    { title: LOGIN }, { title: LOGIN, paths: [] },
    ...["src/lib/patchnotes.ts", "src/lib/patchnotes.js", "patchnotes.mjs", "src/lib/patchnotes.tsx", "src/lib/my-patchnotes.ts"].map((p) => ({ title: NOTE, paths: [p] })),
    ...["spec/foo.spec.ts", "e2e/a.ts", "spec/auth/helper.ts", "src/Spec/login.ts", "./spec/a.ts", "tests/auth/a.py", "src\\spec\\auth.ts", "src/__tests__/db/a.json",
      "src/a.test.cjs", "src/auth.test.py", "src/auth.spec.py", "src/test_auth.py", "src\\test_a.py", "auth_test.py",
      "docs/login.html", "docs\\login.html", "README.md", "scripts/screens/run.mjs",
      "src/inspect/a.ts", "src/special/a.ts", "src/latest.ts", "contest/a.js", "spec.ts"].map((p) => ({ title: LOGIN, paths: [p] })),
    { title: "버튼", paths: ["spec/a.ts", "src/lib/auth/x.ts"] }, { title: NOTE, paths: ["src/lib/patchnotes.ts", "src/lib/ui.ts"] },
  ];
  const seen = new Set<string>();
  for (const stepModel of [undefined, "sonnet", "opus"]) for (const planModel of [undefined, "sonnet", "opus", "fable"]) for (const k of kinds) for (const retries of [0, 1, 2, 3]) for (const id of [1, 9]) {
    const plan = { ...(planModel ? { model: planModel } : {}), steps: [{ id: 1, task: "x", ...k, ...(stepModel ? { model: stepModel } : {}) }] };
    const r = run({ planModel: planModel ?? null, steps: [step(1, { title: k.title, model: stepModel ?? null, paths: k.paths ?? null })] });
    const want = eng.pickModel(plan, id, retries).model;
    assert.equal(pickModel(r, id, retries), want, JSON.stringify({ stepModel, planModel, ...k, retries, id }));
    seen.add(want);
  }
  assert.deepEqual([...seen].sort(), ["fable", "opus", "sonnet"]);
});

test("pickModel: 첫 고치기에는 계획 모델을 쓰지 않는다", () => {
  const pick = (planModel: string, title: string, model: string | null = null) => [0, 1, 2, 3].map((n) => pickModel(run({ planModel, steps: [step(1, { title, model })] }), 1, n));
  assert.deepEqual(pick("opus", "버튼 색 변경"), ["opus", "sonnet", "opus", "opus"]);
  assert.deepEqual(pick("fable", "버튼 색 변경"), ["fable", "sonnet", "fable", "fable"], "2회부터는 다시 계획 모델");
  assert.deepEqual(pick("sonnet", "로그인 수정"),["sonnet", "opus", "opus", "opus"]);
  assert.deepEqual(pick("sonnet", "버튼 색 변경", "opus"), ["opus", "opus", "opus", "opus"], "스텝 모델은 첫 고치기에도 그대로");
  const rows = activeAgents([run({ status: "fixing", retries: 1, planModel: "opus" })], { "o/a": sw() });
  assert.deepEqual([row(rows, "sonnet").items.length, row(rows, "opus").items.length], [1, 0]);
});

test("Fable resolveModel matches engine string for string", async () => {
  const eng = await core();
  const sets = [sw(), sw({ fable: false }), sw({ fable: false, opus: false }), sw({ fable: false, opus: false, sonnet: false }), sw({ fable: false, sonnet: false })];
  for (const m of ["fable", "claude-fable-5-2"]) {
    for (const withPlan of [false, true]) {
      for (const s of sets) {
        const plan = withPlan ? { model: "fable", steps: [{ id: 1, title: "t", task: "x" }] } : { steps: [{ id: 1, title: "t", task: "x", model: m }] };
        const r = run({
          planModel: withPlan ? "fable" : null,
          steps: plan.steps.map((p) => step(p.id, { title: p.title, task: p.task, model: (p as PStep).model ?? null })),
        });
        const e = eng.pickModel(plan, 1, 0);
        const er = eng.resolveModel(e, s);
        const ctx = JSON.stringify({ m, withPlan, s });
        assert.equal(resolveModel(pickModel(r, 1, 0), s), "hold" in er ? null : er.model, ctx);
      }
    }
  }
});

test("Fable implementing run goes to fable row, or opus when fable is OFF", () => {
  const r = run({ steps: [step(1, { model: "fable" })] });
  const on = activeAgents([r], { "o/a": sw() });
  assert.equal(row(on, "fable").items.length, 1);
  assert.equal(row(on, "opus").items.length, 0);
  assert.equal(row(on, "sonnet").items.length, 0);
  const off = activeAgents([r], { "o/a": sw({ fable: false }) });
  assert.equal(row(off, "fable").items.length, 0);
  assert.equal(row(off, "opus").items.length, 1);
  assert.equal(row(off, "sonnet").items.length, 0);
});

test("fable row off only when OFF in every repo read", () => {
  assert.equal(row(activeAgents([], { a: sw({ fable: false }), b: sw({ fable: false }) }), "fable").off, true);
  assert.equal(row(activeAgents([], { a: sw({ fable: false }), b: sw() }), "fable").off, false);
});

// ---- assignment by status
test("status → agent assignment", () => {
  const mk = (status: OrchStatus, n: number) => run({ status, number: n, url: `u${n}` });
  const rows = activeAgents(
    [mk("implementing", 1), mk("fixing", 2), mk("reviewing", 3), mk("awaiting_merge", 4), mk("blocked", 5), mk("finalizing", 6), mk("waiting", 7), mk("done", 8), mk("cancelled", 9)],
    { "o/a": sw() },
  );
  assert.deepEqual(rows.map((r) => r.agent), ["sonnet", "opus", "fable", "codex", "user"]);
  assert.deepEqual(row(rows, "sonnet").items.map((i) => [i.number, i.activity]), [[1, "구현 중"], [2, "수정 중"]]);
  assert.deepEqual(row(rows, "codex").items.map((i) => [i.number, i.activity]), [[3, "검수 중"]]);
  assert.deepEqual(row(rows, "user").items.map((i) => [i.number, i.activity]), [[4, "반영 승인 대기"], [5, "멈춤 확인 필요"]]);
  assert.deepEqual(row(rows, "opus").items, []);
});

test("activeAgents: blockedWait 있는 blocked는 user 줄에 없고 보통 blocked는 있다", () => {
  const NOWMS = Date.parse("2026-12-23T12:00:00Z");
  const mkRun = (n: number, state: object, labels: { name: string }[] = []) => parseRun("o/a", {
    number: n, html_url: `u${n}`, title: "[plan] x", labels,
    body: "```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "s1", task: "t", done_when: ["x"] }] }) + "\n```\n"
      + `<!-- orch-state:v1 ${JSON.stringify({ v: 1, step: 1, held: { reason: "Claude 사용량 한도" }, ...state })} -->`,
  }, NOWMS)!;
  const plain = mkRun(1, { status: "blocked" });
  const pm = mkRun(2, { status: "blocked", pmWaitUntil: new Date(NOWMS + 3_600_000).toISOString() });
  const resume = mkRun(3, { status: "blocked", blockedAt: new Date(NOWMS - 3_600_000).toISOString() }, [{ name: "orch:wait" }]);
  assert.equal(plain.held, null);
  assert.equal(pm.blockedWait, "pm");
  assert.equal(resume.blockedWait, "resume");
  const rows = activeAgents([plain, pm, resume], { "o/a": sw() }, [], NOWMS);
  assert.deepEqual(row(rows, "user").items.map((i) => [i.number, i.activity]), [[1, "멈춤 확인 필요"]]);
  for (const a of ["sonnet", "opus", "fable", "codex"]) assert.deepEqual(row(rows, a).items, [], a);
  const none = activeAgents([pm, resume], { "o/a": sw() }, [], NOWMS);
  assert.ok(none.every((r) => r.items.length === 0), "다섯 줄 어디에도 없음");
});

test("risky text / retries / switches move implementing to opus", () => {
  const risky = run({ steps: [step(1, { title: "로그인 수정" })] });
  assert.equal(row(activeAgents([risky], { "o/a": sw() }), "opus").items.length, 1);
  assert.equal(row(activeAgents([run({ retries: 2 })], { "o/a": sw() }), "opus").items.length, 1);
  assert.equal(row(activeAgents([run()], { "o/a": sw({ sonnet: false }) }), "opus").items.length, 1);
  assert.equal(row(activeAgents([run()], { "o/a": sw({ sonnet: false, opus: false }) }), "sonnet").items.length, 0);
});

test("reviewing: codex off → opus; both off → nobody", () => {
  const r = run({ status: "reviewing" });
  assert.equal(row(activeAgents([r], { "o/a": sw({ codex: false }) }), "opus").items[0].activity, "검수 중");
  assert.ok(activeAgents([r], { "o/a": sw({ codex: false, opus: false }) }).every((x) => x.items.length === 0));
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
  assert.equal(row(rows, "sonnet").items.length, 1);
  assert.equal(row(rows, "codex").items.length, 1);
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

test("reviewerOf: 표", () => {
  const on = sw();
  assert.equal(reviewerOf(mk({ claudeAsked: true }), lim(), on, NOW), "opus");
  assert.equal(reviewerOf(mk({ codexAsked: true, claudeAsked: true }), lim(), on, NOW), "opus");
  assert.equal(reviewerOf(mk({ codexAsked: true }), lim(), on, NOW), "codex");
  assert.equal(reviewerOf(mk({ codexAsked: true, codexFailed: true }), lim(), on, NOW), "opus");
  assert.equal(reviewerOf(mk({ codexFailed: true }), lim(), sw({ opus: false }), NOW), null);
  assert.equal(reviewerOf(mk({ codexAsked: true }), lim(), sw({ codex: false }), NOW), "codex");
  assert.equal(reviewerOf(mk({ claudeAsked: true }), lim(), sw({ opus: false }), NOW), "opus");
});

test("reviewerOf: 표식이 없으면 엔진 codexUsable·reviewRoute와 같다", async () => {
  const eng = (await core()) as unknown as EngineExtra;
  for (const codex of [true, false]) for (const opus of [true, false]) for (const until of [null, FUTURE, PAST]) {
    const s = sw({ codex, opus });
    const route = eng.reviewRoute(s, !eng.codexUsable({ sw: s, st: until ? { codexLimitedUntil: until } : {}, nowMs: NOW }).ok);
    const want = route === "claude" ? "opus" : route;
    const ctx = JSON.stringify({ codex, opus, until });
    assert.equal(reviewerOf(mk(), lim({ codexUntil: until }), s, NOW), want, ctx);
    assert.equal(reviewerOf(undefined, until ? lim({ codexUntil: until }) : undefined, s, NOW), want, ctx);
  }
});

test("reviewerOf: impl이 codex이면 Claude 한도가 없을 때 opus, 한도 중이면 codex", () => {
  const m = mk({ impl: "codex" });
  assert.equal(reviewerOf(m, lim(), sw(), NOW), "opus");
  assert.equal(reviewerOf(m, lim({ claudeUntil: PAST }), sw(), NOW), "opus");
  assert.equal(reviewerOf(m, lim({ claudeUntil: FUTURE }), sw(), NOW), "codex");
  assert.equal(reviewerOf(mk({ impl: "claude" }), lim({ claudeUntil: FUTURE }), sw(), NOW), "codex");
});

test("codexBuilds: dispatchedAt이 없으면 엔진 pickImpl과 같다", async () => {
  const eng = (await core()) as unknown as EngineExtra;
  const untils = [null, FUTURE, PAST];
  for (const cu of untils) for (const xu of untils) for (const codexDev of [true, false]) for (const codex of [true, false]) {
    const s = sw({ codexDev, codex });
    const st = { ...(cu ? { claudeLimitedUntil: cu } : {}), ...(xu ? { codexLimitedUntil: xu } : {}) };
    const ctx = JSON.stringify({ cu, xu, codexDev, codex });
    assert.equal(codexBuilds(mk(), lim({ claudeUntil: cu, codexUntil: xu }), s, NOW), eng.pickImpl(st, s, NOW) === "codex", ctx);
  }
});

test("codexBuilds: dispatchedAt 경계", () => {
  const T1 = "2026-12-23T08:00:00Z";
  const l = lim({ claudeUntil: FUTURE, claudeAt: T1 });
  const at = (d: string) => codexBuilds(mk({ dispatchedAt: d }), l, sw(), NOW);
  assert.equal(at("2026-12-23T07:59:59Z"), false);   // 한도에 걸리기 전에 맡김
  assert.equal(at(T1), true);                         // 같은 시각
  assert.equal(at("2026-12-23T08:00:01Z"), true);     // 뒤에 맡김
  // 맡길 때는 한도 중이었고 지금은 claudeUntil이 지남
  assert.equal(codexBuilds(mk({ dispatchedAt: "2026-12-23T09:00:00Z" }), lim({ claudeUntil: "2026-12-23T10:00:00Z", claudeAt: T1 }), sw(), NOW), true);
  // 한도가 풀린 뒤 맡김
  assert.equal(codexBuilds(mk({ dispatchedAt: "2026-12-23T11:00:00Z" }), lim({ claudeUntil: "2026-12-23T10:00:00Z", claudeAt: T1 }), sw(), NOW), false);
});

test("codexBuilds: 알려진 한계 — 레인 둘이 차례로 한도에 걸려 claudeAt이 늦은 시각으로 덮이면 false", () => {
  const T1 = "2026-12-23T08:00:00Z";
  const T2 = "2026-12-23T09:00:00Z";
  // 레인을 T1 직후(한도 직후)에 Codex에 맡겼다. 이후 다른 레인이 T2에 한도에 걸려 claudeAt이 T2로 바뀜.
  assert.equal(codexBuilds(mk({ dispatchedAt: "2026-12-23T08:01:00Z" }), lim({ claudeUntil: FUTURE, claudeAt: T1 }), sw(), NOW), true);
  assert.equal(codexBuilds(mk({ dispatchedAt: "2026-12-23T08:01:00Z" }), lim({ claudeUntil: FUTURE, claudeAt: T2 }), sw(), NOW), false);
});

test("codexBuilds: 알려진 한계 — claudeUntil·claudeAt이 지워지면 언제나 false", () => {
  for (const d of [null, "2026-12-23T08:01:00Z"]) for (const codexUntil of [null, PAST, FUTURE]) {
    assert.equal(codexBuilds(mk({ dispatchedAt: d, impl: "codex" }), lim({ claudeUntil: null, claudeAt: null, codexUntil }), sw(), NOW), false);
  }
  assert.equal(codexBuilds(undefined, undefined, sw(), NOW), false);
});

test("codexBuilds: 알려진 한계 — 맡긴 뒤에 기록된 Codex 한도는 구현 담당을 틀리게 한다", () => {
  // 실제로는 Codex가 맡았지만, 맡긴 뒤 Codex 한도(맡긴 시각 이후에 시작)가 적히면 상황판은 Claude로 본다.
  const l = lim({ claudeUntil: FUTURE, claudeAt: "2026-12-23T08:00:00Z", codexUntil: FUTURE });
  assert.equal(codexBuilds(mk({ dispatchedAt: "2026-12-23T08:30:00Z" }), l, sw(), NOW), false);
});

test("codexBuilds: 아주 큰·작은 시각 값과 읽을 수 없는 시각", () => {
  const MAX = "+275760-09-13T00:00:00.000Z";
  const MIN = "-271821-04-20T00:00:00.000Z";
  // 읽을 수 없는 dispatchedAt은 nowMs로 대신한다(엔진 pickImpl과 같은 결과)
  assert.equal(codexBuilds(mk({ dispatchedAt: "not-a-time" }), lim({ claudeUntil: FUTURE }), sw(), NOW), true);
  assert.equal(codexBuilds(mk({ dispatchedAt: "not-a-time" }), lim({ claudeUntil: PAST }), sw(), NOW), false);
  // 아주 먼 미래의 claudeUntil은 한도 중, 아주 먼 과거는 풀린 것
  assert.equal(codexBuilds(mk(), lim({ claudeUntil: MAX }), sw(), NOW), true);
  assert.equal(codexBuilds(mk(), lim({ claudeUntil: MIN }), sw(), NOW), false);
  // 아주 먼 미래의 codexUntil은 Codex 한도 중, 아주 큰 dispatchedAt·nowMs도 예외 없이 계산
  assert.equal(codexBuilds(mk(), lim({ claudeUntil: MAX, codexUntil: MAX }), sw(), NOW), false);
  assert.equal(codexBuilds(mk({ dispatchedAt: MIN }), lim({ claudeUntil: FUTURE, claudeAt: MAX }), sw(), NOW), false);
  assert.equal(codexBuilds(mk({ dispatchedAt: MAX }), lim({ claudeUntil: MAX, claudeAt: MIN }), sw(), NOW), false);
  assert.equal(reviewerOf(mk(), lim({ codexUntil: MAX }), sw(), Number.MAX_SAFE_INTEGER), "codex");
});

test("reviewerOf: impl이 codex인데 Opus가 OFF면 codex, 둘 다 OFF면 null", () => {
  const m = mk({ impl: "codex" });
  assert.equal(reviewerOf(m, lim(), sw({ opus: false }), NOW), "codex");
  assert.equal(reviewerOf(m, lim(), sw({ opus: false, codex: false }), NOW), null);
});

test("codexBuilds: 맡길 때 Codex도 한도 중이었으면 지금 풀렸어도 false (codexUntil은 맡긴 시각과 비교)", () => {
  const l = lim({ claudeUntil: FUTURE, claudeAt: "2026-12-23T08:00:00Z", codexUntil: "2026-12-23T10:00:00Z" });
  assert.equal(codexBuilds(mk({ dispatchedAt: "2026-12-23T09:00:00Z" }), l, sw(), NOW), false);
  assert.equal(codexBuilds(mk({ dispatchedAt: "2026-12-23T11:00:00Z" }), l, sw(), NOW), true);
});

test("activeAgents: 검수에 run·레인의 limits를 넘긴다 (Codex 한도 중이면 opus)", () => {
  const limits = lim({ codexUntil: FUTURE });
  const rows = activeAgents([run({ status: "reviewing", limits })], { "o/a": sw() }, [], NOW);
  assert.deepEqual(row(rows, "opus").items.map((i) => i.activity), ["검수 중"]);
  assert.equal(row(rows, "codex").items.length, 0);
  const lanes = activeAgents([run({ status: "reviewing", limits, lanes: [{ step: 1, status: "reviewing", retries: 0, held: null }] })], { "o/a": sw() }, [], NOW);
  assert.equal(row(lanes, "opus").items.length, 1);
  assert.equal(row(lanes, "codex").items.length, 0);
});

test("activeAgents: nowMs를 검수·구현 판단에 넘긴다 (먼 미래 날짜로 같은 run을 두 시각에)", () => {
  const T = (h: string) => Date.parse(`2031-06-01T${h}:00:00Z`);
  const review = run({ status: "reviewing", limits: lim({ codexUntil: "2031-06-01T18:00:00Z" }) });
  assert.equal(row(activeAgents([review], { "o/a": sw() }, [], T("12")), "opus").items.length, 1);
  assert.equal(row(activeAgents([review], { "o/a": sw() }, [], T("20")), "codex").items.length, 1);
  assert.equal(row(activeAgents([review], { "o/a": sw() }, [], T("20")), "opus").items.length, 0);
  const fix = run({ status: "fixing", limits: lim({ claudeUntil: "2031-06-01T10:00:00Z" }) });
  assert.deepEqual(row(activeAgents([fix], { "o/a": sw() }, [], T("12")), "sonnet").items.map((i) => i.activity), ["수정 중"]);
  assert.deepEqual(row(activeAgents([fix], { "o/a": sw() }, [], T("08")), "codex").items.map((i) => i.activity), ["수정 중"]);
});

test("activeAgents: mockup인 reviewing run은 AI 행에 없다", () => {
  const base = { status: "reviewing" as const, steps: [step(1)], nowSteps: [1], total: 1 };
  for (const s of [sw(), sw({ codex: false })]) {
    const rows = activeAgents([run({ ...base, mockup: true })], { "o/a": s }, [], NOW);
    for (const a of ["sonnet", "opus", "fable", "codex", "user"]) assert.equal(row(rows, a).items.length, 0, a);
  }
  const normal = activeAgents([run(base)], { "o/a": sw() }, [], NOW);
  assert.equal(row(normal, "codex").items.length, 1);
  const viaOpus = activeAgents([run({ ...base, mark: mk({ claudeAsked: true }) })], { "o/a": sw() }, [], NOW);
  assert.equal(row(viaOpus, "opus").items.length, 1);
  assert.equal(row(viaOpus, "codex").items.length, 0);
});

test("activeAgents: 한도로 Codex가 구현 중이면 codex 행, 아니면 지금처럼", () => {
  const l = lim({ claudeUntil: FUTURE, claudeAt: "2026-12-23T08:00:00Z" });
  const rows = activeAgents([run({ limits: l, mark: mk({ dispatchedAt: "2026-12-23T09:00:00Z" }) })], { "o/a": sw() }, [], NOW);
  assert.deepEqual(row(rows, "codex").items.map((i) => i.activity), ["구현 중"]);
  const fix = activeAgents([run({ status: "fixing", limits: l })], { "o/a": sw() }, [], NOW);
  assert.deepEqual(row(fix, "codex").items.map((i) => i.activity), ["수정 중"]);
  const plain = activeAgents([run()], { "o/a": sw() }, [], NOW);
  assert.equal(row(plain, "sonnet").items.length, 1);
  assert.equal(row(plain, "codex").items.length, 0);
});

// ---- planner 실행(계획 쓰기·감사 등) 줄
test("PLANNER_JOBS: 모델 종류가 models.mjs POLICY와 같다", async () => {
  const { PLANNER_JOBS } = await import("./model");
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  const models = await (new Function("p", "return import(p)") as (p: string) => Promise<{ POLICY: Record<string, { model: string }> }>)(pathToFileURL(path.resolve("scripts/orch/models.mjs")).href);
  const roles: Record<string, string> = { "plan-next.yml": "plan-write", "plan-review.yml": "plan-audit", "plan-revise.yml": "plan-revise", "pm-unblock.yml": "pm-unblock", "pm-merge.yml": "pm-merge", "idea-review.yml": "idea-review" };
  assert.deepEqual(Object.keys(PLANNER_JOBS).sort(), Object.keys(roles).sort());
  for (const [file, role] of Object.entries(roles)) assert.equal(PLANNER_JOBS[file].claude, kind(models.POLICY[role].model), file);
});

test("activeAgents: planner 실행 줄이 models.mjs modelFor와 같다", async () => {
  const { PLANNER_JOBS } = await import("./model");
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  const models = await (new Function("p", "return import(p)") as (p: string) => Promise<{ modelFor: (role: string, env: Record<string, string>) => { model: string } }>)(pathToFileURL(path.resolve("scripts/orch/models.mjs")).href);
  const roles: Record<string, string> = { "plan-next.yml": "plan-write", "plan-review.yml": "plan-audit", "plan-revise.yml": "plan-revise", "pm-unblock.yml": "pm-unblock", "pm-merge.yml": "pm-merge", "idea-review.yml": "idea-review" };
  const combos: [boolean, boolean][] = [[true, true], [false, true], [true, false], [false, false]]; // [sonnet, opus]
  for (const [s, o] of combos) {
    const env = { ORCH_SONNET: s ? "on" : "off", ORCH_OPUS: o ? "on" : "off" };
    for (const [file, role] of Object.entries(roles)) {
      const spec = PLANNER_JOBS[file];
      const job = { repo: "o/a", workflow: file, title: "t", url: `u-${file}`, agent: spec.claude, activity: spec.activity, startedAt: "", engine: true as const };
      const rows = activeAgents([], { "o/a": sw({ sonnet: s, opus: o }) }, [job]);
      const where = (["sonnet", "opus", "fable", "codex"] as const).filter((a) => row(rows, a).items.length > 0);
      assert.deepEqual(where, [kind(models.modelFor(role, env).model)], `sonnet ${s} opus ${o} ${file}`);
      const item = rows.flatMap((r) => r.items)[0];
      assert.deepEqual([item.label, item.number, item.step, item.activity], ["Actions", 0, null, spec.activity]);
    }
  }
});

test("activeAgents: planner 실행이 codex면 codex 줄, engine 없는 opus 작업은 지금처럼", () => {
  const base = { repo: "o/a", workflow: "plan-next.yml", title: "t", url: "u", activity: "다음 계획 쓰는 중", startedAt: "" };
  const rows = activeAgents([], { "o/a": sw({ codex: false }) }, [{ ...base, agent: "codex", engine: true }]);
  assert.equal(row(rows, "codex").items.length, 1, "스위치와 상관없이 codex 줄");
  const legacy = activeAgents([], { "o/a": sw({ opus: false }) }, [{ ...base, agent: "opus" }]);
  assert.equal(row(legacy, "opus").items.length, 1, "engine 없으면 옛 규칙(스위치 무시)");
  const unread = activeAgents([], {}, [{ ...base, agent: "sonnet", engine: true }]);
  assert.equal(row(unread, "sonnet").items.length, 1, "스위치를 못 읽으면 모두 ON으로 계산");
});
