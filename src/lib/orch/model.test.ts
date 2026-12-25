import assert from "node:assert/strict";
import test from "node:test";
import { HOLD_LABEL, personHeld, heldNextText, parsePatchNotes, doneByLabel, FLAG_KEYS, nowStepsLabel, STATUS_LABEL, approveMessage, deployLabel, configuredRepos, registryRepos, parseRun, planReviewBadge, sortRuns, switchChange, switchesFromVars } from "./model";
import { readRepo, writeSwitch } from "./github";
import { formatKstShort } from "../time/kst";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { runPosition } from "./lifecycle";

const planBlock = (steps = 2) => "```json\n" + JSON.stringify({
  goal: "역할 유틸 추가",
  steps: Array.from({ length: steps }, (_, i) => ({ id: i + 1, title: `s${i + 1}`, task: "t", done_when: ["x"] })),
}) + "\n```";
const issue = (n: number, state: object | null, extra = "") => ({
  number: n, html_url: `https://gh/i/${n}`, title: "[plan] x",
  body: `${planBlock()}\n${extra}${state ? `\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, ...state })} -->` : ""}`,
});

test("parseRun: plan + state marker → view model; non-plan issues ignored", () => {
  assert.equal(parseRun("o/r", { number: 1, html_url: "u", title: "t", body: "no plan" }), null);
  const waiting = parseRun("o/r", issue(2, null))!;
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.total, 2);
  assert.match(waiting.next, /orch:go/);

  const r = parseRun("o/r", issue(3, { status: "reviewing", step: 2, passed: { 1: 10 }, pr: 11, retries: 1, updatedAt: "2026-11-20T00:00:00Z" }))!;
  assert.deepEqual([r.status, r.step, r.passed, r.pr, r.retries, r.needsUser], ["reviewing", 2, 1, 11, 1, false]);
  assert.equal(r.statusLabel, "검수 중");

  const held = parseRun("o/r", issue(4, { status: "implementing", step: 1, held: { mode: "implement", reason: "Sonnet·Opus가 모두 OFF" } }))!;
  assert.equal(held.held, "Sonnet·Opus가 모두 OFF");
  assert.match(held.statusLabel, /^대기/);
  assert.match(held.next, /자동으로 이어감/);

  const blocked = parseRun("o/r", issue(5, { status: "blocked", step: 1, reason: "검증 4회 연속 실패" }))!;
  assert.equal(blocked.needsUser, true);
  assert.equal(blocked.reason, "검증 4회 연속 실패");

  const merge = parseRun("o/r", issue(6, { status: "awaiting_merge", finalPr: 20 }))!;
  assert.equal(merge.needsUser, true);
  assert.match(merge.next, /#20/);
  assert.equal(STATUS_LABEL.awaiting_merge, "반영 승인 대기");
  assert.equal(merge.next, "완공 보고서 확인 후 반영 (최종 PR #20)");
  assert.equal(parseRun("o/r", issue(9, { status: "awaiting_merge" }))!.next, "완공 보고서 확인 후 반영 (최종 PR #?)");
  assert.equal(parseRun("o/r", issue(10, { status: "finalizing" }))!.next, "최종 CI 통과 시 자동 반영");
  assert.equal(parseRun("o/r", issue(10, { status: "rechecking" }))!.status, "rechecking");
  assert.match(parseRun("o/r", issue(10, { status: "rechecking" }))!.next, /Claude가 재검수/);

  const bogus = parseRun("o/r", issue(7, { status: "hacked" }))!;
  assert.equal(bogus.status, "waiting", "unknown status never shown as progress");
  const broken = parseRun("o/r", { number: 8, html_url: "u", title: "t", body: `${planBlock()}\n<!-- orch-state:v1 {not json -->` })!;
  assert.equal(broken.status, "waiting");
});

test("sortRuns: needs-user first, finished last", () => {
  const mk = (n: number, s: object) => parseRun("o/r", issue(n, s))!;
  const order = sortRuns([mk(1, { status: "done" }), mk(2, { status: "implementing", step: 1 }), mk(3, { status: "blocked" })]).map((r) => r.number);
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
    if (u.pathname.endsWith("/issues") && u.searchParams.get("labels") === "orch:run") return json(200, [issue(1, { status: "implementing", step: 1 }), { ...issue(2, null), pull_request: {} }]);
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
    "POST /repos/o/r/actions/workflows/orchestrator.yml/dispatches",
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

// ---- steps (list, state, checks)
const stepsOf = (n: number, state: object | null, steps = 3) => {
  const body = `${planBlock(steps)}${state ? `\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, ...state })} -->` : ""}`;
  return parseRun("o/r", { number: n, html_url: "u", title: "t", body })!;
};
const states = (r: { steps: { state: string }[] }) => r.steps.map((s) => s.state);

test("parseRun steps: in progress → passed / current / pending", () => {
  const r = stepsOf(20, { status: "implementing", step: 2, passed: { 1: true } });
  assert.deepEqual(states(r), ["passed", "current", "pending"]);
  assert.equal(r.passed, 1);
  assert.deepEqual(r.steps[0], { id: 1, title: "s1", state: "passed", checks: [{ text: "x", done: true }], model: null, task: "t" });
  assert.equal(r.planModel, null);
  assert.deepEqual(r.steps[1].checks, [{ text: "x", done: false }]);
});

test("parseRun steps: 검수를 뒤 스텝과 모아 받는 스텝은 검수받을 때까지 통과로 세지 않는다 (엔진 2.259.0)", () => {
  const info = { 1: { provisional: true, reviewer: "gathered" } }, seen = (state: object) => { const r = stepsOf(24, { step: 2, passed: { 1: 5 }, stepInfo: info, ...state }); return [states(r).join(), r.passed, r.steps[0].checks[0].done]; };
  assert.deepEqual(seen({ status: "implementing" }), ["pending,current,pending", 0, false]);
  assert.deepEqual(seen({ status: "rechecking", step: 3, passed: { 1: 5, 2: 6, 3: 7 } }), ["pending,passed,passed", 2, false]);
  assert.deepEqual(seen({ status: "implementing", stepInfo: { 1: { reviewer: "claude", gathered: true } } }), ["passed,current,pending", 1, true]);
  assert.deepEqual(seen({ status: "done", step: 3, passed: { 1: 5, 2: 6, 3: 7 } }), ["passed,passed,passed", 3, true]);
  // 모두 만들어 최종 PR의 재검수에서 멈추면 '통합'에서 멈춘 것이고, 단계에서 멈추면 그 단계다
  const at = (state: object) => runPosition(stepsOf(24, { status: "blocked", stepInfo: info, ...state }))!.label;
  assert.equal(at({ step: 3, passed: { 1: 5, 2: 6, 3: 7 }, finalPr: 20 }), "멈춤(통합)"); assert.match(at({ step: 3, passed: { 1: 5, 2: 6 } }), /^멈춤\(Step 3\)/);
});

test("parseRun: plan.model, steps[].model and steps[].task are kept", () => {
  const plan = { goal: "g", model: "opus", steps: [{ id: 1, title: "a", task: "do it", model: "claude-sonnet-x" }, { id: 2, title: "b" }] };
  const r = parseRun("o/r", { number: 30, html_url: "u", title: "t", body: "```json\n" + JSON.stringify(plan) + "\n```" })!;
  assert.equal(r.planModel, "opus");
  assert.deepEqual(r.steps.map((s) => [s.model, s.task]), [["claude-sonnet-x", "do it"], [null, null]]);
});

test("parseRun steps: blocked keeps the stopped step current", () => {
  assert.deepEqual(states(stepsOf(21, { status: "blocked", step: 2, passed: { 1: 5 }, reason: "r" })), ["passed", "current", "pending"]);
});

test("parseRun steps: done / awaiting_merge / finalizing → all passed, checks done", () => {
  for (const status of ["done", "awaiting_merge", "finalizing", "rechecking"]) {
    const r = stepsOf(22, { status, step: 3 });
    assert.deepEqual(states(r), ["passed", "passed", "passed"]);
    assert.equal(r.passed, 3);
    assert.ok(r.steps.every((s) => s.checks.every((c) => c.done)));
  }
});

test("parseRun steps: waiting / cancelled → no current", () => {
  assert.deepEqual(states(stepsOf(23, null)), ["pending", "pending", "pending"]);
  assert.deepEqual(states(stepsOf(24, { status: "waiting", step: 1 })), ["pending", "pending", "pending"]);
  assert.deepEqual(states(stepsOf(25, { status: "cancelled", step: 2, passed: { 1: 3 } })), ["passed", "pending", "pending"]);
});

test("parseRun steps: string key with PR number value", () => {
  const r = stepsOf(26, { status: "reviewing", step: 3, passed: { "1": 41, "2": 42 } });
  assert.deepEqual(states(r), ["passed", "passed", "current"]);
  assert.equal(r.passed, 2);
  assert.deepEqual(states(stepsOf(27, { status: "implementing", step: 1, passed: {} })), ["current", "pending", "pending"]);
});

test("parseRun steps: malformed input does not throw", () => {
  const plan = {
    goal: "g",
    steps: [null, "x", 7, { id: 1.5, title: "frac" }, { id: "2", title: "str" },
      { id: 3, title: "ok", done_when: "not array" },
      { id: 4, title: "t".repeat(300), done_when: [1, null, "a".repeat(300), "  ", "good"] }],
  };
  const body = "```json\n" + JSON.stringify(plan) + "\n```";
  const r = parseRun("o/r", { number: 30, html_url: "u", title: "t", body })!;
  assert.deepEqual(r.steps.map((s) => s.id), [3, 4]);
  assert.deepEqual(r.steps[0].checks, []);
  assert.equal(r.steps[1].title.length, 200);
  assert.deepEqual(r.steps[1].checks.map((c) => c.text.length), [200, 4]);
});

test("parseRun: prose mention of the state marker in the plan context does not break state (run #239)", () => {
  const body = "설명: <!-- orch-state:v1 --> 마커를 읽는다\n\n```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }) + "\n```\n<!-- orch-state:v1 " + JSON.stringify({ v: 1, status: "implementing", step: 1 }) + " -->";
  const r = parseRun("o/r", { number: 1, title: "[plan] g", html_url: "u", body });
  assert.equal(r?.status, "implementing");
});

test("planReviewBadge: none / OK / REVISE / ERROR / stale", () => {
  const rv = (verdict: "OK" | "REVISE" | "ERROR", stale = false, round = 2) => ({ round, verdict, reviewer: "codex", at: null, hash: "h", stale });
  assert.deepEqual(planReviewBadge(null), { text: "감사 전", tone: "muted", revise: false });
  assert.deepEqual(planReviewBadge(rv("OK")), { text: "감사 OK 2/3", tone: "ok", revise: false });
  assert.deepEqual(planReviewBadge(rv("REVISE", false, 1)), { text: "수정 필요 1/3", tone: "warn", revise: true });
  assert.deepEqual(planReviewBadge(rv("ERROR")), { text: "감사 실패", tone: "danger", revise: false });
  for (const v of ["OK", "REVISE", "ERROR"] as const) assert.equal(planReviewBadge(rv(v, true)).text, "감사 후 수정됨 · 재감사 대기");
});

test("approveMessage: success, plan_changed and errors", () => {
  assert.equal(approveMessage(200, { ok: true }).ok, true);
  assert.deepEqual(approveMessage(409, { error: "plan_changed" }), { ok: false, text: "계획이 바뀌었습니다. 새로고침 후 다시 확인하세요" });
  assert.match(approveMessage(409, { error: "not_pending" }).text, /승인 대기 계획이 아닙니다/);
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

test("parseRun: 병렬 run(2.23.0)은 레인마다 진행 중으로 보이고 '지금 1·2번'으로 표시", () => {
  const lanes = parseRun("o/r", issue(20, { status: "implementing", step: 1, parallel: 2, lanes: { 1: { status: "implementing" }, 2: { status: "reviewing" } }, passed: {} }))!;
  assert.deepEqual(lanes.steps.map((s) => s.state), ["current", "current"]);
  assert.deepEqual(lanes.nowSteps, [1, 2]);
  assert.equal(nowStepsLabel(lanes), "1·2번");
  const seq = parseRun("o/r", issue(21, { status: "reviewing", step: 2, passed: { 1: 10 } }))!;
  assert.deepEqual(seq.nowSteps, [2]);
  assert.equal(nowStepsLabel(seq), "2번");
  const fin = parseRun("o/r", issue(22, { status: "finalizing", step: 2, lanes: null, passed: { 1: 10, 2: 11 } }))!;
  assert.equal(nowStepsLabel(fin), null);
});

// 2.97.0 ai-teaching #190: 끝나 닫힌(orch:done) 계획에 다시 돈 흔적('중단')이 본문에 남아도 상황판은 '완료'로 보여 준다.
test("parseRun: 닫힘 + orch:done이면 본문이 '중단'이어도 완료 (2.97.0, ai-teaching #190)", () => {
  const stale = { ...issue(190, { status: "blocked", step: 1, reason: "변경 사항 없이 끝났습니다." }), state: "closed", labels: [{ name: "orch:done" }] };
  const r = parseRun("o/r", stale)!;
  assert.equal(r.status, "done");
  assert.equal(r.statusLabel, STATUS_LABEL.done);
  assert.equal(r.needsUser, false, "판단 필요로 띄우지 않음");
  assert.equal(r.reason, null);
  assert.equal(r.next, "없음");
  assert.equal(r.passed, r.total);
  // 다시 열린 계획, orch:done 없이 닫힌 계획은 본문을 그대로 믿는다
  assert.equal(parseRun("o/r", { ...stale, state: "open" })!.status, "blocked");
  assert.equal(parseRun("o/r", { ...stale, labels: [] })!.status, "blocked");
  assert.equal(parseRun("o/r", { ...stale, pull_request: {} })!.status, "blocked");
});

test("doneByLabel: 상황판(model.ts)과 엔진(core.mjs)의 판정이 같음 (2.97.0)", async () => {
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  type Core = { doneByLabel: (i: object) => boolean };
  const core = await (new Function("p", "return import(p)") as (p: string) => Promise<Core>)(pathToFileURL(path.resolve("scripts/orch/core.mjs")).href);
  const cases = [
    { state: "closed", labels: [{ name: "orch:done" }] },
    { state: "closed", labels: [{ name: "orch:done" }, { name: "orch:blocked" }] },
    { state: "open", labels: [{ name: "orch:done" }] },
    { state: "closed", labels: [{ name: "orch:cancel" }] },
    { state: "closed", labels: [] },
    { state: "closed", labels: [{ name: "orch:done" }], pull_request: {} },
    { state: "closed" },
  ];
  for (const c of cases) assert.equal(doneByLabel(c), core.doneByLabel(c), JSON.stringify(c));
});

test("3.0 준비: 상황판 패치노트 정렬이 3.0.0 > 2.132.0 > 2.99.0(숫자 순)", () => {
  const n = (version: string) => ({ version, date: "2026-12-19", title: "t", items: ["i"] });
  assert.deepEqual(parsePatchNotes(JSON.stringify([n("2.99.0"), n("3.0.0"), n("2.132.0")]))!.map((x) => x.version), ["3.0.0", "2.132.0", "2.99.0"]);
});

// ---------------------------------------------------------------- 2.191.1: orch:wait 시작 전 표시 · 표식 issue 번호
const marks = (...states: object[]) => states.map((s) => `\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, ...s })} -->`).join("");
const waitRun = (n: number, states: object[], labels: string[], state = "open") => ({
  number: n, html_url: `https://gh/i/${n}`, title: "[plan] x", state, labels: labels.map((name) => ({ name })),
  body: planBlock() + marks(...states),
});

test("parseRun: orch:wait 열린 Issue는 시작 전으로 본다(엔진 liveState), 진행 상태는 그대로", () => {
  const old = { step: 2, passed: { 1: 10 }, pr: 11, finalPr: 12, retries: 2, held: { reason: "r" }, reason: "옛 사유" };
  for (const status of [null, "cancelled", "done", "hacked"]) {
    const r = parseRun("o/r", waitRun(40, status ? [{ status, ...old }] : [], ["orch:wait"]))!;
    assert.equal(r.status, "waiting", String(status));
    assert.deepEqual([r.passed, r.needsUser, r.step, r.pr, r.finalPr, r.held, r.reason, r.retries], [0, false, null, null, null, null, null, 0], String(status));
    assert.deepEqual(r.steps.map((s) => s.state), ["pending", "pending"], String(status));
    assert.match(r.next, /자동으로 시작/, String(status));
    assert.doesNotMatch(r.next, /orch:go/, String(status));
  }
  assert.equal(parseRun("o/r", waitRun(41, [{ status: "blocked", step: 1, reason: "r" }], ["orch:wait"]))!.status, "blocked", "멈춘 계획의 재개 대기는 범위 밖");
  assert.equal(parseRun("o/r", waitRun(42, [{ status: "implementing", step: 1 }], ["orch:wait"]))!.status, "implementing");
  for (const status of [null, "hacked"]) {
    const r = parseRun("o/r", waitRun(43, status ? [{ status }] : [], []))!;
    assert.equal(r.status, "waiting");
    assert.match(r.next, /orch:go/, "orch:wait 없는 waiting은 전과 같음");
  }
  assert.equal(parseRun("o/r", waitRun(44, [{ status: "done" }], ["orch:wait"], "closed"))!.status, "done", "닫힌 Issue는 시작 전으로 보지 않음");
});

test("parseRun: 표식의 issue 번호가 다르면 상태를 무시한다(엔진 planState와 같게)", async () => {
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  type Markers = { planState: (body: string, no: number) => { status?: string } | null };
  const mk = await (new Function("p", "return import(p)") as (p: string) => Promise<Markers>)(pathToFileURL(path.resolve("scripts/orch/markers.mjs")).href);
  const impl = { status: "implementing", step: 1 };
  const cases: [string, object[], boolean][] = [
    ["다른 번호", [{ ...impl, issue: 99 }], false],
    ["같은 번호(숫자)", [{ ...impl, issue: 50 }], true],
    ["같은 번호(문자열)", [{ ...impl, issue: "50" }], true],
    ["issue 없음", [impl], true],
    ["issue null", [{ ...impl, issue: null }], true],
    ["앞은 맞고 마지막만 다름", [{ ...impl, issue: 50 }, { status: "reviewing", step: 1, issue: 99 }], false],
    ["앞은 다르고 마지막은 맞음", [{ status: "reviewing", step: 1, issue: 99 }, { ...impl, issue: 50 }], true],
  ];
  for (const [name, states, adopted] of cases) {
    const it = waitRun(50, states, ["orch:run"]);
    const r = parseRun("o/r", it)!;
    assert.equal(r.status !== "waiting", adopted, name);
    if (adopted) assert.equal(r.status, (states.at(-1) as { status: string }).status, name);
    assert.equal(mk.planState(it.body, 50) !== null, adopted, `${name}: 엔진 planState와 같은 채택 여부`);
  }
});

// ---- 사진 확인 대기 · 대기 이유 안내 (엔진 core.mjs와 대조)
type EngineCore = { waitingScreenOnly: (st: unknown) => boolean; WEEKLY_LOCK_PREFIX: string; gateReason: (sw: object) => string | null };
async function engineCore(): Promise<EngineCore> {
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  return (new Function("p", "return import(p)") as (p: string) => Promise<EngineCore>)(pathToFileURL(path.resolve("scripts/orch/core.mjs")).href);
}
const SCREEN_OK = [{ name: "orch:screen-ok" }];

test("parseRun: 사진 확인 대기 표 — 라벨 없음 'ask', 있음 'labeled'", () => {
  const st = { status: "finalizing", screenAskFp: "abc" };
  const ask = parseRun("o/r", issue(20, st))!;
  assert.equal(ask.screenWait, "ask");
  assert.equal(ask.needsUser, true);
  assert.equal(ask.statusLabel, "사진 확인 대기");
  assert.ok(ask.next.includes("orch:screen-ok 라벨을 붙이면 반영"));
  const labeled = parseRun("o/r", { ...issue(21, st), labels: SCREEN_OK })!;
  assert.equal(labeled.screenWait, "labeled");
  assert.equal(labeled.needsUser, true);
  assert.equal(labeled.statusLabel, "사진 확인 대기");
  assert.ok(labeled.next.includes("뗐다 다시 붙이기"));
  assert.equal(parseRun("o/r", { ...issue(22, st), labels: [{ name: "orch:wait" }, {}] })!.screenWait, "ask", "다른 라벨·이름 없는 라벨은 무시");
});

test("parseRun: screenWait가 null인 경우", () => {
  for (const st of [{ status: "finalizing" }, { status: "finalizing", screenAskFp: null }, { status: "finalizing", screenAskFp: "" }]) {
    const r = parseRun("o/r", issue(30, st))!;
    assert.equal(r.screenWait, null);
    assert.equal(r.needsUser, false);
    assert.equal(r.next, "최종 CI 통과 시 자동 반영");
    assert.equal(r.statusLabel, "최종 확인 중");
  }
  for (const status of ["fixing", "rechecking", "blocked", "cancelled"]) {
    const r = parseRun("o/r", { ...issue(31, { status, step: 1, screenAskFp: "abc" }), labels: SCREEN_OK })!;
    assert.equal(r.screenWait, null, status);
  }
  const done = parseRun("o/r", { ...issue(32, { status: "finalizing", screenAskFp: "abc" }), state: "closed", labels: [{ name: "orch:done" }, ...SCREEN_OK] })!;
  assert.equal(done.status, "done");
  assert.equal(done.screenWait, null);
  assert.equal(done.needsUser, false);
});

test("parseRun: screenWait 유무가 엔진 waitingScreenOnly와 같음", async () => {
  const eng = await engineCore();
  let n = 40;
  for (const status of ["waiting", "implementing", "reviewing", "fixing", "blocked", "rechecking", "finalizing", "awaiting_merge", "cancelled"]) {
    for (const fp of [undefined, null, "", "abc"]) {
      const st = { status, step: 1, ...(fp === undefined ? {} : { screenAskFp: fp }) };
      const r = parseRun("o/r", issue(n++, st))!;
      assert.equal(!!r.screenWait, eng.waitingScreenOnly(st), `${status} ${String(fp)}`);
    }
  }
});

test("parseRun: 사진 확인 대기가 held보다 앞", () => {
  const r = parseRun("o/r", issue(60, { status: "finalizing", screenAskFp: "abc", held: { reason: "전체 일시정지(ORCH_PAUSED) 상태" } }))!;
  assert.equal(r.screenWait, "ask");
  assert.equal(r.next, "계획 Issue의 사진을 보고 orch:screen-ok 라벨을 붙이면 반영");
  assert.ok(!/이어감/.test(r.next));
  assert.equal(r.statusLabel, "사진 확인 대기");
});

test("sortRuns: 사진 확인 대기가 구현 중보다 앞", () => {
  const impl = parseRun("o/r", issue(70, { status: "implementing", step: 1, updatedAt: "2026-12-23T00:00:00Z" }))!;
  const wait = parseRun("o/r", issue(71, { status: "finalizing", screenAskFp: "abc", updatedAt: "2026-12-01T00:00:00Z" }))!;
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

test("heldNextText: until이 아주 크거나 작아도 던지지 않고 괄호는 시각으로 읽힐 때만", () => {
  const r = "Claude 사용량 한도";
  for (const until of ["+275760-09-13T00:00:00.000Z", "-271821-04-20T00:00:00.000Z", "+999999-01-01T00:00:00Z", "1970-01-01T00:00:00Z", "9999-12-31T23:59:59Z"]) {
    const t = heldNextText({ reason: r, until });
    assert.ok(t === "Claude 한도가 풀리면 자동으로 이어감" || (t.startsWith("Claude 한도가 풀리면(") && !t.includes("unknown")), `${until}: ${t}`);
  }
  assert.equal(heldNextText({ reason: r, until: "1970-01-01T00:00:00Z" }), "Claude 한도가 풀리면(1/1(목) 09:00 KST) 자동으로 이어감");
});

test("사람이 멈춰 둔 계획(orch:human): 다음 할 일에 다시 시키는 방법, 끝난 계획은 그대로, 엔진과 같은 판단(2.265.0)", async () => {
  const eng = (await engineCore()) as unknown as { personHeld: (i: unknown) => boolean };
  for (const labels of [[{ name: HOLD_LABEL }], [{ name: "orch:run" }], []]) assert.equal(personHeld({ labels }), eng.personHeld({ title: "[plan] x", labels }));
  const next = (status: string | null, labels = [{ name: HOLD_LABEL }]) => parseRun("o/r", { ...issue(81, status ? { status, step: 1 } : null), state: "open", labels })!.next;
  for (const s of [null, "blocked", "implementing", "reviewing", "finalizing"]) { assert.match(next(s), /멈춰 둠.*orch:human을 떼고 orch:go/); assert.doesNotMatch(next(s, []), /멈춰 둠/); }
  for (const s of ["done", "cancelled"]) assert.equal(next(s), "없음");
});

test("heldNextText: 다섯 갈래", async () => {
  const eng = await engineCore();
  assert.equal(heldNextText({ reason: `${eng.WEEKLY_LOCK_PREFIX}(지금 60% ≥ 잠금 50%)`, until: null }), "주간 잠금이 풀리면 자동으로 이어감");
  assert.equal(heldNextText({ reason: eng.gateReason({ paused: true })!, until: null }), "전체 일시정지를 풀면 자동으로 이어감");
  assert.equal(heldNextText({ reason: "Claude 사용량 한도 때문에 기다림", until: "2026-12-24T00:00:00Z" }), "Claude 한도가 풀리면(12/24(목) 09:00 KST) 자동으로 이어감");
  for (const until of [null, "x"]) assert.equal(heldNextText({ reason: "Claude 사용량 한도", until }), "Claude 한도가 풀리면 자동으로 이어감");
  assert.equal(heldNextText({ reason: "Sonnet·Opus가 모두 OFF", until: null }), "스위치가 켜지면 자동으로 이어감");
  assert.equal(heldNextText({ reason: "모르는 이유", until: null }), "대기 이유가 풀리면 자동으로 이어감");
  // parseRun이 이 글을 쓴다(상태의 held.until을 읽음)
  const r = parseRun("o/r", issue(80, { status: "implementing", step: 1, held: { reason: "Claude 사용량 한도", until: "2026-12-24T00:00:00Z" } }))!;
  assert.match(r.next, /12\/24\(목\) 09:00 KST/);
});

// ---- 스텝 표식(mark)·한도(limits)·화면 시안(mockup) 읽기 (Step 2)
const SHA = "0123456789abcdef0123456789abcdef01234567";
const markRun = (state: object, status = "reviewing") => parseRun("o/r", issue(90, { status, step: 1, ...state }))!;
const kindIssue = (kind: unknown, hasKind = true) => ({
  number: 91, html_url: "https://gh/i/91", title: "[plan] x",
  body: "```json\n" + JSON.stringify({ goal: "g", ...(hasKind ? { kind } : {}), steps: [{ id: 1, title: "s", task: "t", done_when: ["x"] }] }) + "\n```",
});

test("parseRun: mark·limits 정상 값", () => {
  const r = markRun({
    codexReviewFor: SHA, claudeReviewFor: SHA, codexFallbackFor: SHA, impl: "codex", dispatchedAt: "2026-12-23T01:00:00Z",
    claudeLimitedUntil: "2026-12-23T05:00:00Z", claudeLimitedAt: "2026-12-23T00:30:00Z", codexLimitedUntil: "2026-12-23T03:00:00Z",
  });
  assert.deepEqual(r.mark, { codexAsked: true, claudeAsked: true, codexFailed: true, impl: "codex", dispatchedAt: "2026-12-23T01:00:00Z" });
  assert.deepEqual(r.limits, { claudeUntil: "2026-12-23T05:00:00Z", claudeAt: "2026-12-23T00:30:00Z", codexUntil: "2026-12-23T03:00:00Z" });
  assert.deepEqual(markRun({ impl: "claude" }).mark, { codexAsked: false, claudeAsked: false, codexFailed: false, impl: "claude", dispatchedAt: null });
});

test("parseRun: mark·limits 값 없음은 키 자체가 없다", () => {
  for (const state of [{}, { codexReviewFor: null, claudeReviewFor: null, codexFallbackFor: null, impl: null, dispatchedAt: null, claudeLimitedUntil: null, claudeLimitedAt: null, codexLimitedUntil: null }]) {
    const r = markRun(state);
    assert.equal("mark" in r, false);
    assert.equal("limits" in r, false);
  }
  const noState = parseRun("o/r", issue(92, null))!;
  assert.equal("mark" in noState, false);
  assert.equal("limits" in noState, false);
});

test("parseRun: 숫자·객체·공백·시각 아닌 글자는 비어 있는 값", () => {
  const bad = [3, { a: 1 }, ["x"], "   ", "", true, "not-a-time"];
  for (const v of bad) {
    const r = markRun({ codexReviewFor: v, claudeReviewFor: v, codexFallbackFor: v, impl: v, dispatchedAt: v, claudeLimitedUntil: v, claudeLimitedAt: v, codexLimitedUntil: v });
    // 시각 칸에 "not-a-time"·공백·숫자가 와도 예외 없이 비어 있다. 글자 칸은 공백 아닌 글자("not-a-time")만 true.
    const textOk = typeof v === "string" && v.trim() !== "";
    assert.equal(r.mark?.codexAsked ?? false, textOk, JSON.stringify(v));
    assert.equal(r.mark?.impl ?? null, null, JSON.stringify(v));
    assert.equal(r.mark?.dispatchedAt ?? null, null, JSON.stringify(v));
    assert.equal(r.limits, undefined, JSON.stringify(v));
  }
  const spaces = markRun({ codexReviewFor: "  ", claudeReviewFor: " ", codexFallbackFor: "\t" });
  assert.equal("mark" in spaces, false);
});

test("parseRun: dispatchedAt만 있어도 run·레인 mark가 만들어진다", () => {
  const only = { codexAsked: false, claudeAsked: false, codexFailed: false, impl: null, dispatchedAt: "2026-12-23T07:00:00Z" };
  const r = markRun({ dispatchedAt: "2026-12-23T07:00:00Z", lanes: { 1: { status: "implementing", dispatchedAt: "2026-12-23T07:00:00Z" } } }, "implementing");
  assert.deepEqual(r.mark, only);
  assert.deepEqual(r.lanes?.[0].mark, only);
});

test("parseRun: limits는 한 칸만 있어도 만들어지고 나머지는 null", () => {
  const T = "2026-12-23T18:00:00Z";
  assert.deepEqual(markRun({ codexLimitedUntil: T }).limits, { claudeUntil: null, claudeAt: null, codexUntil: T });
  assert.deepEqual(markRun({ claudeLimitedUntil: T }).limits, { claudeUntil: T, claudeAt: null, codexUntil: null });
  assert.deepEqual(markRun({ claudeLimitedAt: T }).limits, { claudeUntil: null, claudeAt: T, codexUntil: null });
});

test("parseRun: 커밋 번호 글자는 결과에 없다", () => {
  const r = markRun({ codexReviewFor: SHA, claudeReviewFor: SHA, codexFallbackFor: SHA, lanes: { 1: { status: "reviewing", codexReviewFor: SHA, claudeReviewFor: SHA, codexFallbackFor: SHA } } });
  const text = JSON.stringify(r);
  assert.equal(text.includes(SHA), false);
  assert.equal(text.includes(SHA.slice(0, 7)), false);
  assert.equal(r.lanes?.[0].mark?.codexAsked, true);
});

test("parseRun: 레인 mark는 그 레인 객체에서만 읽는다", () => {
  const r = markRun({ claudeReviewFor: SHA, lanes: { 1: { status: "reviewing", codexReviewFor: SHA }, 2: { status: "implementing" } } });
  assert.deepEqual(r.mark, { codexAsked: false, claudeAsked: true, codexFailed: false, impl: null, dispatchedAt: null });
  assert.deepEqual(r.lanes?.[0].mark, { codexAsked: true, claudeAsked: false, codexFailed: false, impl: null, dispatchedAt: null });
  assert.equal("mark" in r.lanes![1], false);
});

test("parseRun: mockup은 kind가 mockup일 때만", () => {
  assert.equal(parseRun("o/r", kindIssue("mockup"))!.mockup, true);
  for (const k of ["feature", "Mockup", "", 3, null, ["mockup"]]) assert.equal("mockup" in parseRun("o/r", kindIssue(k))!, false, JSON.stringify(k));
  assert.equal("mockup" in parseRun("o/r", kindIssue(null, false))!, false);
});

// ---------------------------------------------------------------- planner 실행 (지금 일하는 AI)
import { PLANNER_JOBS, plannerAgentOf, plannerRuns, plannerStepAgent } from "./model";

test("plannerRuns: in_progress이고 PLANNER_JOBS 파일만, queued·다른 워크플로·배열 아님은 뺀다", () => {
  const r = (file: string, status: string, id: unknown = 1) => ({ id, path: `.github/workflows/${file}`, display_title: `t-${file}`, html_url: `https://x/${file}`, run_started_at: "2026-12-23T00:00:00Z", status });
  const got = plannerRuns({ workflow_runs: [r("plan-next.yml", "in_progress", 7), r("plan-review.yml", "queued", 8), r("brief.yml", "in_progress", 9), r("pm-merge.yml", "in_progress", "x"), r("idea-review.yml", "completed", 5), null] });
  assert.deepEqual(got, [
    { id: 7, workflow: "plan-next.yml", title: "t-plan-next.yml", url: "https://x/plan-next.yml", startedAt: "2026-12-23T00:00:00Z" },
    { id: null, workflow: "pm-merge.yml", title: "t-pm-merge.yml", url: "https://x/pm-merge.yml", startedAt: "2026-12-23T00:00:00Z" },
  ]);
  for (const id of [0, -3, 1.5, null]) assert.equal(plannerRuns({ workflow_runs: [r("plan-next.yml", "in_progress", id)] })[0].id, null, String(id));
  for (const bad of [undefined, null, {}, { workflow_runs: {} }, []]) assert.deepEqual(plannerRuns(bad), []);
  assert.deepEqual(Object.keys(PLANNER_JOBS).sort(), ["idea-review.yml", "plan-next.yml", "plan-review.yml", "plan-revise.yml", "pm-merge.yml", "pm-unblock.yml"]);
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

test("parseRun blockedWait: pm은 엔진 core.pmWaiting과 모든 조합에서 같다", async () => {
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  type Core = { pmWaiting: (st: object, nowMs: number) => boolean };
  const core = await (new Function("p", "return import(p)") as (p: string) => Promise<Core>)(pathToFileURL(path.resolve("scripts/orch/core.mjs")).href);
  const waits: [string, unknown][] = [
    ["칸 없음", undefined], ["null", null], ["빈 글자", ""], ["x", "x"],
    ["+2h", wat(2 * HOUR)], ["-29분", wat(-29 * MIN)], ["-30분 정각", wat(-30 * MIN)], ["-31분", wat(-31 * MIN)],
  ];
  let pm = 0;
  for (const status of ["blocked", "reviewing", "finalizing", "done"]) {
    for (const [name, w] of waits) {
      for (const unblock of [false, true]) {
        const state: Record<string, unknown> = { v: 1, status, step: 1 };
        if (w !== undefined) state.pmWaitUntil = w;
        if (unblock) state.unblockAt = wat(-HOUR);
        const r = parseRun("o/r", issue(7, state), WNOW)!;
        const want = core.pmWaiting(state, WNOW);
        assert.equal(r.blockedWait === "pm", want, `${status} / ${name} / unblockAt ${unblock}`);
        if (want) pm++;
        if (r.blockedWait) assert.equal(r.status, "blocked");
        else assert.ok(!("blockedWait" in r), "해당 없으면 키 자체가 없음");
        assert.equal(r.status, status, "status는 바꾸지 않음");
      }
    }
  }
  assert.equal(pm, 2, "pm이 참인 조합은 blocked · unblockAt 없음 · (+2h, -29분)뿐");
});

test("parseRun blockedWait: orch:wait·orch:go 라벨과 3시간 경계", () => {
  for (const label of ["orch:wait", "orch:go"]) {
    const at = (blockedAt: number) => parseRun("o/r", withLabels(issue(7, { status: "blocked", step: 1, blockedAt: wat(blockedAt) }), label), WNOW)!;
    const near = at(-(3 * HOUR - MIN));
    assert.equal(near.blockedWait, "resume", label);
    assert.equal(near.needsUser, false);
    assert.equal(near.status, "blocked");
    const edge = at(-3 * HOUR);
    assert.ok(!("blockedWait" in edge), `${label} 정확히 3시간`);
    assert.equal(edge.needsUser, true);
    // blockedAt이 없으면 updatedAt
    const upd = parseRun("o/r", withLabels(issue(7, { status: "blocked", step: 1, updatedAt: wat(-HOUR) }), label), WNOW)!;
    assert.equal(upd.blockedWait, "resume");
    // 두 시각이 모두 없거나 시각이 아니면 모름 → 사용자 확인 필요
    for (const state of [{ status: "blocked" }, { status: "blocked", blockedAt: "x", updatedAt: "x" }, { status: "blocked", updatedAt: "x" }]) {
      const r = parseRun("o/r", withLabels(issue(7, state), label), WNOW)!;
      assert.ok(!("blockedWait" in r), JSON.stringify(state));
      assert.equal(r.needsUser, true);
    }
  }
  // 라벨이 없으면 시각이 가까워도 resume이 아님
  const none = parseRun("o/r", issue(7, { status: "blocked", blockedAt: wat(-MIN) }), WNOW)!;
  assert.ok(!("blockedWait" in none));
  // blocked가 아니면 resume을 읽지 않음
  const rev = parseRun("o/r", withLabels(issue(7, { status: "reviewing", blockedAt: wat(-MIN) }), "orch:go"), WNOW)!;
  assert.ok(!("blockedWait" in rev));
});

test("parseRun blockedWait: pm과 resume이 함께 있으면 3시간 안은 resume, 지나면 pm", () => {
  const state = (blockedAt: number) => ({ status: "blocked", step: 1, blockedAt: wat(blockedAt), pmWaitUntil: wat(2 * HOUR) });
  assert.equal(parseRun("o/r", withLabels(issue(7, state(-HOUR)), "orch:wait"), WNOW)!.blockedWait, "resume");
  assert.equal(parseRun("o/r", withLabels(issue(7, state(-3 * HOUR)), "orch:wait"), WNOW)!.blockedWait, "pm");
  assert.equal(parseRun("o/r", withLabels(issue(7, state(-4 * HOUR)), "orch:wait"), WNOW)!.blockedWait, "pm");
});

test("parseRun blocked: statusLabel과 next 다섯 경우", () => {
  const blocked = { status: "blocked", step: 1, reason: "r" };
  // 1) pm, 풀리기 전
  const until = wat(2 * HOUR);
  const pm1 = parseRun("o/r", issue(7, { ...blocked, pmWaitUntil: until }), WNOW)!;
  assert.equal(pm1.statusLabel, "멈춤 · PM 진단 대기");
  assert.equal(pm1.next, `AI 사용량 한도가 풀리면(${formatKstShort(until)}) PM이 원인을 자동으로 진단`);
  assert.equal(pm1.needsUser, false);
  // 2) pm, 풀린 뒤 30분 안
  const pm2 = parseRun("o/r", issue(7, { ...blocked, pmWaitUntil: wat(-10 * MIN) }), WNOW)!;
  assert.equal(pm2.statusLabel, "멈춤 · PM 진단 대기");
  assert.equal(pm2.next, "한도가 풀려 곧 PM이 원인을 자동으로 진단");
  // 3) resume
  const rs = parseRun("o/r", withLabels(issue(7, { ...blocked, blockedAt: wat(-HOUR) }), "orch:wait"), WNOW)!;
  assert.equal(rs.statusLabel, "멈춤 · 재개 대기");
  assert.equal(rs.next, "앞 계획이 끝나면 자동으로 재개 (이유는 계획 Issue 댓글)");
  // 4) 3시간 넘은 orch:wait
  const old = parseRun("o/r", withLabels(issue(7, { ...blocked, blockedAt: wat(-4 * HOUR) }), "orch:wait"), WNOW)!;
  assert.equal(old.statusLabel, "중단 · 판단 필요");
  assert.equal(old.next, "재개 차례를 기다리는 중 · 오래 그대로면 자동 모드와 앞 계획 확인");
  assert.equal(old.needsUser, true);
  // 5) 보통 blocked
  const plain = parseRun("o/r", issue(7, blocked), WNOW)!;
  assert.equal(plain.statusLabel, "중단 · 판단 필요");
  assert.equal(plain.next, "사유 확인 후 orch:go(재개) 또는 orch:cancel");
  assert.equal(plain.needsUser, true);
  for (const r of [pm1, pm2, rs]) assert.ok(!r.next.includes("orch:go"), r.next);
  // 기본 nowMs 인자: 넘기지 않아도 동작
  assert.equal(parseRun("o/r", issue(7, blocked))!.statusLabel, "중단 · 판단 필요");
  // 시각을 못 읽는 pmWaitUntil은 보통 blocked
  assert.equal(parseRun("o/r", issue(7, { ...blocked, pmWaitUntil: "x" }), WNOW)!.next, plain.next);
});

test("parseRun held: 대기를 거는 상태에서만 읽는다", () => {
  const held = { reason: "Claude 사용량 한도" };
  for (const status of ["blocked", "finalizing", "awaiting_merge", "done", "cancelled"]) {
    const r = parseRun("o/r", issue(7, { status, step: 1, held }), WNOW)!;
    assert.equal(r.held, null, status);
    assert.ok(!r.statusLabel.startsWith("대기 · "), status);
  }
  for (const status of ["implementing", "reviewing", "fixing", "rechecking"]) {
    const r = parseRun("o/r", issue(7, { status, step: 1, held }), WNOW)!;
    assert.equal(r.held, "Claude 사용량 한도", status);
    assert.equal(r.statusLabel, `대기 · ${STATUS_LABEL[status as keyof typeof STATUS_LABEL]}`, status);
  }
  assert.equal(parseRun("o/r", issue(7, { status: "rechecking", step: 1, held }), WNOW)!.statusLabel, "대기 · Claude 재검수 중");
});

// ---- 계획 형식이 깨진 진행 중 작업 (Step 1)
import { PLAN_ERROR, stepRef, runStepText } from "./model";

const BROKEN_PLANS: [string, string][] = [
  ["json 블록 없음", "계획 글만 있고 코드 블록이 없음"],
  ["깨진 JSON", "```json\n{ goal: \n```"],
  ["steps가 배열 아님", "```json\n" + JSON.stringify({ goal: "g", steps: "no" }) + "\n```"],
  ["goal이 빈 글자", "```json\n" + JSON.stringify({ goal: "   ", steps: [{ id: 1, title: "a" }] }) + "\n```"],
];
const KEPT = ["implementing", "reviewing", "fixing", "blocked", "rechecking", "finalizing", "awaiting_merge"] as const;
const brokenIssue = (n: number, plan: string, state: object | null, over: Record<string, unknown> = {}) => ({
  number: n, html_url: `https://gh/i/${n}`, title: "[plan] 이름", state: "open",
  body: `${plan}${state ? `\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, ...state })} -->` : ""}`, ...over,
});

test("parseRun: 깨진 계획 4가지 × 진행 중 상태 7개는 작업으로 남는다", () => {
  assert.equal(PLAN_ERROR, "계획 형식을 읽지 못함");
  let n = 0;
  for (const [label, plan] of BROKEN_PLANS) {
    for (const status of KEPT) {
      const r = parseRun("o/r", brokenIssue(5, plan, { status, step: 2 }), WNOW);
      assert.ok(r, `${label} ${status}`);
      n++;
      assert.equal(r!.status, status);
      assert.equal(r!.planError, "계획 형식을 읽지 못함");
      assert.equal(r!.needsUser, true);
      assert.deepEqual(r!.steps, []);
      assert.equal(r!.total, 0);
      assert.equal(r!.passed, 0);
      assert.deepEqual(r!.nowSteps, []);
      assert.equal(r!.maxRetries, 3);
      assert.equal(r!.planModel, null);
      assert.equal(r!.phase, null);
      assert.equal(r!.step, 2);
    }
  }
  assert.equal(n, 28);
});

test("parseRun: 깨진 계획이라도 조건이 하나라도 틀리면 null", () => {
  const plan = BROKEN_PLANS[1][1];
  const nul = (i: object, why: string) => assert.equal(parseRun("o/r", i as ReturnType<typeof brokenIssue>, WNOW), null, why);
  nul(brokenIssue(5, plan, null), "상태 없음");
  nul({ ...brokenIssue(5, plan, null), body: `${plan}\n<!-- orch-state:v1 {oops} -->` }, "깨진 상태 표식뿐");
  for (const status of ["waiting", "cancelled", "done", "hacked"]) nul(brokenIssue(5, plan, { status, step: 1 }), status);
  nul(brokenIssue(5, plan, { status: "implementing", issue: 6 }), "다른 Issue 번호");
  nul(brokenIssue(5, plan, { status: "implementing" }, { state: "closed" }), "닫힘");
  const { state: _omit, ...noState } = brokenIssue(5, plan, { status: "implementing" });
  nul(noState, "state 칸 없음");
  nul(brokenIssue(5, plan, { status: "implementing" }, { pull_request: {} }), "PR");
  // 같은 번호의 표식은 읽는다
  assert.ok(parseRun("o/r", brokenIssue(5, plan, { status: "implementing", issue: 5 }), WNOW));
});

test("parseRun: steps가 빈 배열인 계획은 읽은 계획으로 둔다", () => {
  const plan = "```json\n" + JSON.stringify({ goal: "목표", steps: [] }) + "\n```";
  const r = parseRun("o/r", brokenIssue(5, plan, { status: "implementing", step: 1 }), WNOW)!;
  assert.ok(r);
  assert.equal("planError" in r, false);
  assert.equal(r.total, 0);
  assert.equal(r.goal, "목표");
});

test("parseRun: 깨진 계획 blocked는 orch:wait·pmWaitUntil이 있어도 저절로 이어지지 않는다", () => {
  const plan = BROKEN_PLANS[0][1];
  const labels = [{ name: "orch:wait" }];
  const a = parseRun("o/r", brokenIssue(5, plan, { status: "blocked", step: 1, reason: "원인", blockedAt: wat(-3600_000) }, { labels }), WNOW)!;
  const b = parseRun("o/r", brokenIssue(5, plan, { status: "blocked", step: 1, reason: "원인", pmWaitUntil: wat(2 * 3600_000) }), WNOW)!;
  for (const r of [a, b]) {
    assert.equal("blockedWait" in r, false);
    assert.equal(r.next, "계획 Issue 본문의 계획 형식을 고친 뒤 orch:go(재개) 또는 orch:cancel");
    assert.equal(r.reason, "원인");
    assert.equal(r.needsUser, true);
    assert.equal("mockup" in r, false);
  }
  const imp = parseRun("o/r", brokenIssue(5, plan, { status: "implementing", step: 1 }), WNOW)!;
  assert.equal(imp.next, "계획 Issue 본문의 계획 형식을 고쳐야 함 · 그대로면 엔진이 곧 멈춤");
  assert.equal(imp.reason, null);
  const held = parseRun("o/r", brokenIssue(5, plan, { status: "implementing", step: 1, held: { mode: "implement", reason: "Claude 사용량 한도" } }), WNOW)!;
  assert.equal(held.statusLabel, "대기 · 구현 중");
  assert.equal(held.held, "Claude 사용량 한도");
  assert.equal(held.next, "계획 Issue 본문의 계획 형식을 고쳐야 함 · 그대로면 엔진이 곧 멈춤");
  const heldBlocked = parseRun("o/r", brokenIssue(5, plan, { status: "blocked", step: 1, held: { reason: "남은 대기" } }), WNOW)!;
  assert.equal(heldBlocked.held, null);
});

test("parseRun: 깨진 계획의 이름과 목표", () => {
  const plan = BROKEN_PLANS[1][1];
  const st = { status: "implementing", step: 1 };
  const name = (title: string) => parseRun("o/r", brokenIssue(9, plan, st, { title }), WNOW)!;
  assert.equal(name("[plan] 이름").name, "이름");
  assert.equal(name("").name, "계획 #9");
  assert.equal(name("[plan] 줄어든 제목…").name, "계획 #9");
  assert.equal(name("[plan] 이름").goal, "이름");
  assert.equal(name("").goal, "계획 #9");
  const plain = parseRun("o/r", brokenIssue(9, "```json\n" + JSON.stringify({ plain: "쉬운 설명", steps: "no" }) + "\n```", st), WNOW)!;
  assert.equal(plain.name, "쉬운 설명");
  const lane = { 2: { status: "implementing", retries: 0, held: null } };
  const l = parseRun("o/r", brokenIssue(9, plan, { ...st, lanes: lane }), WNOW)!;
  assert.equal(l.lanes, null);
  assert.equal(l.lanesError, null);
  const sw = parseRun("o/r", brokenIssue(9, plan, { status: "finalizing", screenAskFp: "fp" }), WNOW)!;
  assert.equal(sw.screenWait, null);
});

test("stepRef·runStepText: 글자 그대로", () => {
  assert.equal(stepRef(2, 3), "Step 2/3");
  assert.equal(stepRef(2, 0), "Step 2");
  const ok = parseRun("o/r", issue(3, { status: "reviewing", step: 2, passed: { 1: 10 } }), WNOW)!;
  assert.equal("planError" in ok, false);
  assert.equal(runStepText({ status: "waiting", nowSteps: [], total: 4, passed: 0 }), "4개 스텝");
  assert.equal(runStepText(ok), "스텝 1/2 통과 · 지금 2번");
  assert.equal(runStepText({ status: "done", nowSteps: [], total: 2, passed: 2 }), "스텝 2/2 통과");
  const bad = parseRun("o/r", brokenIssue(5, BROKEN_PLANS[0][1], { status: "implementing", step: 1 }), WNOW)!;
  assert.equal(runStepText(bad), "스텝 수를 읽지 못함");
});
