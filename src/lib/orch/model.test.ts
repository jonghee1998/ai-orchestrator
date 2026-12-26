import assert from "node:assert/strict";
import test from "node:test";
import { parsePatchNotes, FLAG_KEYS, nowStepsLabel, STATUS_LABEL, approveMessage, deployLabel, configuredRepos, registryRepos, sortRuns, switchChange, switchesFromVars } from "./model";
import { readRepo, writeSwitch } from "./github";
import { parseCardRun } from "./card";
import { formatKstShort } from "../time/kst";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { runPosition } from "./lifecycle";

/** 새 엔진의 카드 Issue와 그 상태 댓글. */
const cardIssue = (n: number, o: object = {}) => ({ number: n, html_url: `https://gh/i/${n}`, title: "[카드] x", body: "### 지금 → 바뀐 뒤\n가 → 나", state: "open", labels: [{ name: "orch:run" }], user: { login: "o" }, ...o });
const cardMark = (state: object) => ({ user: { login: "o" }, body: `<!-- orch-card ${JSON.stringify(state)} -->` });

test("sortRuns: needs-user first, finished last", () => {
  const order = sortRuns([
    parseCardRun("o/r", cardIssue(1, { state: "closed", labels: [{ name: "orch:done" }] }), [])!,
    parseCardRun("o/r", cardIssue(2), [cardMark({ phase: "make" })])!,
    parseCardRun("o/r", cardIssue(3), [cardMark({ phase: "ask", ask: { kind: "stuck" } })])!,
  ]).map((r) => r.number);
  assert.deepEqual(order, [3, 2, 1]);
});

test("switches: same defaults as the engine; dashboard changes validated", () => {
  assert.deepEqual(switchesFromVars([]), { sonnet: true, opus: true, fable: true, codex: true, paused: false, auto: false, codexDev: true });
  assert.equal(switchesFromVars([{ name: "ORCH_AUTO", value: "on" }]).auto, true);
  assert.deepEqual(switchChange("auto", true), { ok: true, name: "ORCH_AUTO", value: "on" });
  assert.deepEqual(switchesFromVars([{ name: "ORCH_CODEX", value: "off" }, { name: "ORCH_PAUSED", value: "on" }, { name: "ORCH_WINDOW", value: " 08:00-24:00 " }]),
    { sonnet: true, opus: true, fable: true, codex: false, paused: true, auto: false, codexDev: true });
  assert.deepEqual(switchChange("codex", false), { ok: true, name: "ORCH_CODEX", value: "off" });
  assert.deepEqual(switchChange("paused", true), { ok: true, name: "ORCH_PAUSED", value: "on" });
  // 2.104.0 재발 방지: 작업 시간대는 없앴다 — 남아 있는 ORCH_WINDOW 값은 읽지 않고(위), 화면에서 바꾸려 해도 거부.
  assert.equal(switchChange("window", "22:00-06:00").ok, false);
  assert.equal(switchChange("window", "").ok, false);
  assert.equal(switchChange("codex", "off").ok, false, "flags must be boolean");
  assert.equal(switchChange("gpt", true).ok, false);
  assert.equal(switchChange("__proto__", true).ok, false);
});

test("configuredRepos: ORCH_REPOS list, falls back to GITHUB_REPO, rejects junk", () => {
  assert.deepEqual(configuredRepos({ ORCH_REPOS: "a/b, c/d ,a/b,bad,../x" }), ["a/b", "c/d"]);
  assert.deepEqual(configuredRepos({ GITHUB_REPO: "o/r" }), ["o/r"]);
  assert.deepEqual(configuredRepos({}), []);
});

test("2026-12-11 configuredRepos: 등록부 저장소를 더함 — 새 프로젝트는 ORCH_REPOS를 고치지 않아도 상황판에 보임", () => {
  assert.deepEqual(configuredRepos({ ORCH_REPOS: "a/b" }, ["c/d", "a/b", "bad"]), ["a/b", "c/d"]);
  assert.deepEqual(configuredRepos({}, ["c/d"]), ["c/d"]);
  assert.deepEqual(configuredRepos({ ORCH_REPOS: "a/b", ORCH_REGISTRY: "off" }, ["c/d"]), ["a/b"]);
  assert.deepEqual(configuredRepos({ ORCH_REPOS: "a/b", ORCH_REGISTRY: " OFF " }, ["c/d"]), ["a/b"]);
  assert.deepEqual(registryRepos({ projects: [{ repo: "o/a" }, { repo: 3 }, null, { role: "x" }, { repo: "o/b" }] }), ["o/a", "o/b"]);
  assert.deepEqual(registryRepos(null), []);
  assert.deepEqual(registryRepos({ projects: "x" }), []);
});

test("2026-12-11 재발 방지: 실제 등록부의 모든 프로젝트가 상황판 목록에 들어가고, API는 등록부를 빼먹지 않음", () => {
  const reg = JSON.parse(readFileSync("docs/projects.json", "utf8")) as { projects: { repo: string }[] };
  const repos = configuredRepos({}, registryRepos(reg));
  for (const p of reg.projects) assert.ok(repos.includes(p.repo), `${p.repo}가 상황판 목록에 없음`);
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const q = join(d, f); if (statSync(q).isDirectory()) walk(q); else if (/\.tsx?$/.test(q)) files.push(q); } };
  walk("src/app");
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    assert.ok(!/configuredRepos\(/.test(src), `${f}: configuredRepos를 직접 부름 — registry.ts의 dashboardRepos를 써야 등록부 저장소가 빠지지 않음`);
  }
  assert.match(readFileSync("src/lib/orch/registry.ts", "utf8"), /configuredRepos\(env, REGISTRY_REPOS\)/);
});

test("github I/O: reads runs+switches per repo, partial failure stays explicit; writes create-or-update then wake engine", async () => {
  const calls: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const u = new URL(url); const m = init?.method ?? "GET";
    calls.push(`${m} ${u.pathname}${u.search}`);
    const json = (s: number, b: unknown) => new Response(b === null ? null : JSON.stringify(b), { status: s });
    if (u.pathname.endsWith("/issues") && u.searchParams.get("state") === "open") return json(200, [cardIssue(1), cardIssue(2, { pull_request: {} })]);
    if (u.pathname.endsWith("/comments")) return json(200, [cardMark({ phase: "make" })]);
    if (u.pathname.endsWith("/issues")) return json(200, []);
    if (u.pathname.endsWith("/actions/variables") && m === "GET") return json(403, { message: "no" });
    if (u.pathname.endsWith("/actions/variables/ORCH_CODEX") && m === "PATCH") return json(404, {});
    if (u.pathname.endsWith("/actions/variables") && m === "POST") return json(201, {});
    if (u.pathname.endsWith("/dispatches")) return json(204, null);
    return json(500, {});
  }) as typeof fetch;

  const v = await readRepo("o/r", { ORCH_GITHUB_TOKEN: "t" }, f);
  assert.equal(v.runs.length, 1, "PRs filtered out");
  assert.equal(v.switches, null);
  assert.match(v.switchesError!, /권한/);

  await assert.rejects(writeSwitch("o/r", "ORCH_CODEX", "off", { GITHUB_TOKEN: "read-only" }, f), /not configured/, "writes never use the read token");
  calls.length = 0;
  assert.deepEqual(await writeSwitch("o/r", "ORCH_CODEX", "off", { ORCH_GITHUB_TOKEN: "t" }, f), { woke: true });
  assert.deepEqual(calls, [
    "PATCH /repos/o/r/actions/variables/ORCH_CODEX",
    "POST /repos/o/r/actions/variables",
    "POST /repos/o/r/actions/workflows/orch.yml/dispatches",
  ]);
});

import { latestUsage, parseUsage } from "./model";
test("usage snapshot: parsed from marker, invalid numbers dropped, freshest repo wins", () => {
  const snap = (updatedAt: string, extra: object = {}) => `표\n<!-- orch-usage:v1 ${JSON.stringify({ v: 1, updatedAt,
    claude: { fiveHour: { pct: 23, resetsAt: "2026-11-21T00:00:00.000Z" }, sevenDay: { pct: "x", resetsAt: null } },
    claudeCheckedAt: updatedAt, claudeError: null,
    codex: { limited: true, lastReviewAt: null, quota: { fiveHour: { pct: 0, resetsAt: "2026-11-21T03:14:00.000Z" }, weekly: { pct: 100, resetsAt: "2026-11-24T00:52:30.000Z" } }, quotaCheckedAt: updatedAt, quotaError: null, needsLogin: false },
    ...extra })} -->`;
  const u = parseUsage(snap("2026-11-20T22:14:00Z"))!;
  assert.equal(u.claude!.fiveHour!.pct, 23);
  assert.equal(u.claude!.sevenDay!.pct, null, "non-number never shown as a value");
  assert.deepEqual([u.codex.weekly!.pct, u.codex.limited, u.codex.needsLogin], [100, true, false]);
  assert.equal(parseUsage("no marker"), null);
  assert.equal(parseUsage(snap("x", { v: 2 })), null);
  const noQuota = parseUsage(snap("2026-11-20T22:00:00Z", { codex: { needsLogin: true } }))!;
  assert.deepEqual([noQuota.codex.weekly, noQuota.codex.needsLogin], [null, true]);
  assert.equal(latestUsage([{ usage: noQuota }, { usage: u }, {}])!.updatedAt, "2026-11-20T22:14:00Z");
});

import { usageStale } from "./model";
import { refreshUsageIfStale } from "./github";

test("usage refresh: stale snapshot asks GitHub for a usage run, throttled; fresh or no token does nothing", async () => {
  const now = Date.parse("2026-11-21T04:00:00Z");
  const u = (at: string | null) => ({ ...(parseUsage(`<!-- orch-usage:v1 {"v":1,"updatedAt":"2026-11-21T00:00:00Z"} -->`) as NonNullable<ReturnType<typeof parseUsage>>), updatedAt: at });
  assert.equal(usageStale(null, now), false, "no usage issue → not set up");
  assert.equal(usageStale(u("2026-11-21T03:30:00Z"), now), false);
  assert.equal(usageStale(u("2026-11-21T00:29:00Z"), now), true);
  assert.equal(usageStale(u(null), now), true);

  const calls: string[] = [];
  const fake = (lastRun: string | null) => (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method} ${String(url).replace(/^https:\/\/api\.github\.com/, "")}`);
    if (String(url).includes("/runs")) return new Response(JSON.stringify({ workflow_runs: lastRun ? [{ created_at: lastRun }] : [] }), { status: 200 });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const env = { ORCH_GITHUB_TOKEN: "t" };

  assert.equal(await refreshUsageIfStale("o/r", u("2026-11-21T03:30:00Z"), env, now, fake(null)), "fresh");
  assert.equal(calls.length, 0);
  assert.equal(await refreshUsageIfStale("o/r", u("2026-11-21T00:29:00Z"), {}, now, fake(null)), "unavailable", "reads never dispatch without the write token");
  assert.equal(calls.length, 0);
  assert.equal(await refreshUsageIfStale("o/r", u("2026-11-21T00:29:00Z"), env, now, fake("2026-11-21T03:55:00Z")), "running");
  assert.deepEqual(calls, ["GET /repos/o/r/actions/workflows/usage.yml/runs?per_page=1"]);
  calls.length = 0;
  assert.equal(await refreshUsageIfStale("o/r", u("2026-11-21T00:29:00Z"), env, now, fake("2026-11-21T00:28:00Z")), "requested");
  assert.deepEqual(calls, ["GET /repos/o/r/actions/workflows/usage.yml/runs?per_page=1", "POST /repos/o/r/actions/workflows/usage.yml/dispatches"]);
});

import { requestUsageRun } from "./github";

test("manual usage refresh: dispatches unless a run started within 2 minutes", async () => {
  const now = Date.parse("2026-11-21T04:00:00Z");
  const calls: string[] = [];
  const fake = (lastRun: string) => (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method}`);
    if (String(url).includes("/runs")) return new Response(JSON.stringify({ workflow_runs: [{ created_at: lastRun }] }), { status: 200 });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const env = { ORCH_GITHUB_TOKEN: "t" };
  assert.equal(await requestUsageRun("o/r", env, now, undefined, fake("2026-11-21T03:59:00Z")), "running");
  assert.equal(await requestUsageRun("o/r", env, now, undefined, fake("2026-11-21T03:50:00Z")), "requested", "10 minutes ago is fine for a manual press");
  assert.deepEqual(calls, ["GET", "GET", "POST"]);
  assert.equal(await requestUsageRun("o/r", {}, now, undefined, fake("2026-11-21T03:50:00Z")), "unavailable");
});

test("approveMessage: success, plan_changed and errors", () => {
  assert.equal(approveMessage(200, { ok: true }).ok, true);
  assert.deepEqual(approveMessage(409, { error: "plan_changed" }), { ok: false, text: "카드가 바뀌었습니다. 새로고침 후 다시 확인하세요" });
  assert.match(approveMessage(409, { error: "not_pending" }).text, /승인 대기 카드가 아닙니다/);
  assert.match(approveMessage(503, { error: "write_unconfigured" }).text, /ORCH_GITHUB_TOKEN/);
  assert.match(approveMessage(401, { error: "unauthorized" }).text, /관리자 로그인/);
  assert.equal(approveMessage(502, { error: "github_error", detail: "권한 없음 또는 저장소 없음" }).text, "승인 실패 · 권한 없음 또는 저장소 없음");
  assert.equal(approveMessage(500, null).ok, false);
});

test("parsePatchNotes: valid entries only, newest first; array or {notes}; nothing valid → null", async () => {
  const { parsePatchNotes } = await import("./model");
  const n = (version: string, extra = {}) => ({ version, date: "2026-11-22", title: "t", items: ["a"], ...extra });
  const got = parsePatchNotes(JSON.stringify([n("1.2.0"), n("1.10.0", { pr: 5 }), { version: "x" }, n("2.0.0", { items: [] }), n("1.0.0", { pr: -1 })]))!;
  assert.deepEqual(got.map((x) => x.version), ["1.10.0", "1.2.0", "1.0.0"]);
  assert.equal(got[0].pr, 5);
  assert.equal("pr" in got[2], false);
  assert.deepEqual(parsePatchNotes(JSON.stringify({ notes: [n("0.1.0")] }))!.map((x) => x.version), ["0.1.0"]);
  assert.equal(parsePatchNotes("not json"), null);
  assert.equal(parsePatchNotes("[]"), null);
  assert.equal(parsePatchNotes(JSON.stringify([{ version: "1.0.0" }])), null);
});

test("deployLabel: direct / batch 0 → 배포 완료, batch N → 배포 대기 N, unknown·null → 배포 대기 ?", () => {
  assert.equal(deployLabel("direct", null), "배포 완료");
  assert.equal(deployLabel("batch", 0), "배포 완료");
  assert.equal(deployLabel("batch", 3), "배포 대기 3");
  assert.equal(deployLabel("unknown", null), "배포 대기 ?");
});

test("switches: fable (ORCH_FABLE) defaults on, parses on/off, odd values → default, sits after opus in FLAG_KEYS", () => {
  assert.equal(switchesFromVars([]).fable, true);
  assert.equal(switchesFromVars([{ name: "ORCH_FABLE", value: "off" }]).fable, false);
  assert.equal(switchesFromVars([{ name: "ORCH_FABLE", value: "on" }]).fable, true);
  assert.equal(switchesFromVars([{ name: "ORCH_FABLE", value: "maybe" }]).fable, true);
  assert.deepEqual(FLAG_KEYS, ["sonnet", "opus", "fable", "codex", "codexDev", "paused", "auto"]);
  assert.deepEqual(switchChange("fable", false), { ok: true, name: "ORCH_FABLE", value: "off" });
  assert.deepEqual(switchChange("fable", true), { ok: true, name: "ORCH_FABLE", value: "on" });
});


test("3.0 준비: 상황판 패치노트 정렬이 3.0.0 > 2.132.0 > 2.99.0(숫자 순)", () => {
  const n = (version: string) => ({ version, date: "2026-12-19", title: "t", items: ["i"] });
  assert.deepEqual(parsePatchNotes(JSON.stringify([n("2.99.0"), n("3.0.0"), n("2.132.0")]))!.map((x) => x.version), ["3.0.0", "2.132.0", "2.99.0"]);
});

test("sortRuns: 사진 확인 대기가 구현 중보다 앞", () => {
  const impl = parseCardRun("o/r", cardIssue(70), [cardMark({ phase: "make", sent: Date.parse("2026-12-23T00:00:00Z") })])!;
  const wait = parseCardRun("o/r", cardIssue(71), [cardMark({ phase: "ask", ask: { kind: "photo", at: Date.parse("2026-12-01T00:00:00Z") } })])!;
  assert.deepEqual(sortRuns([impl, wait]).map((r) => r.number), [71, 70]);
});

test("changes 기록 파일: engine false이고 제목이 지정한 글", () => {
  // 번호가 충돌하면 엔진(renumberClash)이 파일 이름을 바꾸므로 이름은 고정하지 않고 title로 찾는다.
  const title = "상황판이 사진 확인 대기, 대기 이유, 실제로 일하는 AI를 엔진 기록대로 보여 줘요";
  const dir = join("docs", "changes");
  const found = readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .map((n) => ({ n, f: JSON.parse(readFileSync(join(dir, n), "utf8")) }))
    .filter((x) => x.f.title === title);
  assert.equal(found.length, 1, found.map((x) => x.n).join(","));
  const f = found[0].f;
  assert.equal(f.engine, false);
  assert.equal(f.title, "상황판이 사진 확인 대기, 대기 이유, 실제로 일하는 AI를 엔진 기록대로 보여 줘요");
  assert.match(f.docs, /^none - /);
});

// ---------------------------------------------------------------- planner 실행 (지금 일하는 AI)
import { PLANNER_JOBS, plannerAgentOf, plannerRuns, plannerStepAgent } from "./model";

test("plannerRuns: in_progress이고 PLANNER_JOBS 파일만, queued·다른 워크플로·배열 아님은 뺀다", () => {
  const r = (file: string, status: string, id: unknown = 1) => ({ id, path: `.github/workflows/${file}`, display_title: `t-${file}`, html_url: `https://x/${file}`, run_started_at: "2026-12-23T00:00:00Z", status });
  const got = plannerRuns({ workflow_runs: [r("idea-review.yml", "in_progress", 7), r("idea-review.yml", "queued", 8), r("brief.yml", "in_progress", 9), r("plan-next.yml", "in_progress", 10), r("idea-review.yml", "in_progress", "x"), r("idea-review.yml", "completed", 5), null] });
  assert.deepEqual(got, [
    { id: 7, workflow: "idea-review.yml", title: "t-idea-review.yml", url: "https://x/idea-review.yml", startedAt: "2026-12-23T00:00:00Z" },
    { id: null, workflow: "idea-review.yml", title: "t-idea-review.yml", url: "https://x/idea-review.yml", startedAt: "2026-12-23T00:00:00Z" },
  ]);
  for (const id of [0, -3, 1.5, null]) assert.equal(plannerRuns({ workflow_runs: [r("idea-review.yml", "in_progress", id)] })[0].id, null, String(id));
  for (const bad of [undefined, null, {}, { workflow_runs: {} }, []]) assert.deepEqual(plannerRuns(bad), []);
  assert.deepEqual(Object.keys(PLANNER_JOBS).sort(), ["idea-review.yml"]);
});

test("plannerStepAgent: 모르는 단계 이름은 null", () => {
  for (const n of ["Codex login lock", "Codex limit memo (x)", "Claude weekly usage memo (주간 잠금용, 2.103.0)", "codex CLI 0.177.1 (cache)",
    "Remove Codex credentials from the runner", "Build Claude prompt (with Codex opinion if any)", "Post Claude result", "", "   ", "Claude", "Codex", undefined, null, 5]) {
    assert.equal(plannerStepAgent(n), null, String(n));
  }
  assert.equal(plannerStepAgent("Claude writes the next plan"), "claude");
  assert.equal(plannerStepAgent("Codex pre-analysis"), "codex");
  assert.equal(plannerStepAgent("claude writes"), null, "대소문자 구분");
});

test("plannerStepAgent: 실제 워크플로 단계 이름", () => {
  const dir = join(process.cwd(), ".github/workflows");
  const files = ["engine-plan-next.yml", "engine-plan-review.yml", "engine-plan-revise.yml", "engine-pm-unblock.yml", "engine-pm-merge.yml", "idea-review.yml"];
  const names = new Set<string>();
  for (const f of files) {
    const lines = readFileSync(join(dir, f), "utf8").split("\n");
    let uses = 0;
    lines.forEach((line, i) => {
      if (!/uses:\s*anthropics\/claude-code-action/.test(line)) return;
      uses++;
      // 같은 단계의 name은 uses 위(또는 아래)의 가장 가까운 '- name:' 줄.
      let k = i;
      while (k >= 0 && !/^\s*- name:/.test(lines[k])) k--;
      const m = /^\s*- name:\s*(.*)$/.exec(lines[k]);
      assert.ok(m, `${f}: claude-code-action 단계 이름`);
      assert.equal(plannerStepAgent(m![1].trim()), "claude", `${f}: ${m![1]}`);
    });
    assert.ok(uses >= 1, `${f}: claude-code-action 단계 1개 이상`);
    for (const line of lines) { const m = /^\s*- name:\s*(.*)$/.exec(line); if (m) names.add(m[1].trim()); }
  }
  for (const n of ["Codex pre-analysis", "Codex PM fallback", "Codex plan audit", "Codex PM decides", "Codex opinion"]) {
    assert.ok(names.has(n), `${n} 단계가 실제로 있음`);
    assert.equal(plannerStepAgent(n), "codex", n);
  }
});

test("plannerAgentOf: 읽을 수 없는 응답은 ok:false", () => {
  const step = (name: string, status = "in_progress") => ({ name, status });
  const cases: [string, unknown][] = [
    ["jobs 키 없음", {}], ["jobs가 객체", { jobs: {} }], ["null 응답", null],
    ["total_count가 jobs보다 큼", { total_count: 2, jobs: [{ status: "completed" }] }],
    ["job이 null", { jobs: [null] }], ["job이 문자열", { jobs: ["x"] }],
    ["in_progress job의 steps 없음", { jobs: [{ status: "in_progress" }] }],
    ["steps가 배열 아님", { jobs: [{ status: "in_progress", steps: {} }] }],
    ["steps 항목이 null", { jobs: [{ status: "in_progress", steps: [step("Claude a"), null] }] }],
  ];
  for (const [name, j] of cases) assert.deepEqual(plannerAgentOf(j), { ok: false }, name);
  // total_count가 숫자가 아니거나 유한하지 않으면 비교하지 않는다.
  assert.deepEqual(plannerAgentOf({ total_count: "5", jobs: [] }), { ok: true, agent: null });
  assert.deepEqual(plannerAgentOf({ total_count: 1e308, jobs: [] }), { ok: false });
});

test("plannerAgentOf: 정상 응답이지만 일하는 AI 없음", () => {
  const none = { ok: true, agent: null };
  assert.deepEqual(plannerAgentOf({ total_count: 0, jobs: [] }), none);
  assert.deepEqual(plannerAgentOf({ jobs: [{ status: "in_progress", steps: [] }] }), none);
  assert.deepEqual(plannerAgentOf({ jobs: [{ status: "in_progress", steps: [{ name: "Claude a", status: "completed" }] }] }), none);
  assert.deepEqual(plannerAgentOf({ jobs: [{ status: "in_progress", steps: [{ name: "Set up job", status: "in_progress" }, { name: "Claude a", status: "pending" }] }] }), none);
  assert.deepEqual(plannerAgentOf({ jobs: [{ status: "queued" }, { status: "completed", name: "x" }] }), none, "in_progress가 아닌 job의 steps는 보지 않음");
  assert.deepEqual(plannerAgentOf({ total_count: 2, jobs: [{ status: "queued" }, { status: "queued" }] }), none);
  assert.deepEqual(plannerAgentOf({ jobs: [{ status: "in_progress", steps: [{ name: "Codex login lock", status: "in_progress" }] }] }), none);
  // 첫 번째 in_progress 단계 중 분류되는 것
  assert.deepEqual(plannerAgentOf({ jobs: [{ status: "in_progress", steps: [{ name: "Codex pre-analysis", status: "in_progress" }, { name: "Claude b", status: "in_progress" }] }] }), { ok: true, agent: "codex" });
  assert.deepEqual(plannerAgentOf({ jobs: [{ status: "completed" }, { status: "in_progress", steps: [{ name: "Claude b", status: "in_progress" }] }] }), { ok: true, agent: "claude" });
});

// ---------------------------------------------------------------- 멈춤·대기 판단: 엔진(core.pmWaiting, health.mjs WAIT_TELL_H)과 같게
const WNOW = Date.parse("2026-12-23T12:00:00Z");
const wat = (deltaMs: number) => new Date(WNOW + deltaMs).toISOString();
const MIN = 60_000, HOUR = 3_600_000;
const withLabels = (i: ReturnType<typeof issue>, ...names: string[]) => ({ ...i, labels: names.map((name) => ({ name })) });

// ---- 계획 형식이 깨진 진행 중 작업 (Step 1)
import { PLAN_ERROR, stepRef, runStepText } from "./model";

const BROKEN_PLANS: [string, string][] = [
  ["json 블록 없음", "계획 글만 있고 코드 블록이 없음"],
  ["깨진 JSON", "```json\n{ goal: \n```"],
  ["steps가 배열 아님", "```json\n" + JSON.stringify({ goal: "g", steps: "no" }) + "\n```"],
  ["goal이 빈 글자", "```json\n" + JSON.stringify({ goal: "   ", steps: [{ id: 1, title: "a" }] }) + "\n```"],
];
test("stepRef·runStepText: 글자 그대로", () => {
  assert.equal(stepRef(2, 3), "Step 2/3");
  assert.equal(stepRef(2, 0), "Step 2");
  assert.equal(runStepText({ status: "waiting", nowSteps: [], total: 4, passed: 0 }), "4개 스텝");
  assert.equal(runStepText({ status: "reviewing", nowSteps: [2], total: 2, passed: 1 }), "스텝 1/2 통과 · 지금 2번");
  assert.equal(runStepText({ status: "done", nowSteps: [], total: 2, passed: 2 }), "스텝 2/2 통과");
});
