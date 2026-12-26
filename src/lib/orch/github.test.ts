import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import Module from "node:module";
import { ArchitectureFormatError, approvePlan, createIdea, GitHubError, createLimiter, readArchitecture, readRepo, readRepoDetailed, readVariable, refreshUsageIfStale, writeVariable } from "./github";
import { resetRepoCacheForTest } from "./repoCache";
import { ideaHash } from "./ideas";
import { parsePlan, planHash, type PlanComment, type PlanIssue } from "./plans";
import { ARCH_MAX_BYTES, SELF_REPO, mergedSwitches } from "./model";
import { cookieName, csrfToken, issueSession } from "../session/session";
import { resetCodexCacheForTest, seal, type CodexAuth } from "./codexLive";

const REPO = "o/r";
const ENV = { ORCH_GITHUB_TOKEN: "test-write-token-value" };
const plan = { goal: "목표", steps: [{ id: 1, title: "t1", task: "x", done_when: ["npm test 통과"] }] };
const body = (p: unknown = plan) => "설명\n\n```json\n" + JSON.stringify(p) + "\n```";
const H = planHash((parsePlan(body()) as { ok: true; plan: Parameters<typeof planHash>[0] }).plan);
const issue = (extra: Partial<PlanIssue> = {}): PlanIssue => ({
  number: 7, title: "[plan] 계획", body: body(), html_url: `https://github.com/${REPO}/issues/7`, state: "open", labels: [], user: { login: "o" }, ...extra,
});

type Call = { method: string; path: string; body: unknown };
/** Fake GitHub: serves the Issue + comments, records every request. */
type FakeOpts = {
  /** 멈춤 표시(orch:human) 떼기 응답(기본 200). */
  unholdStatus?: number;
  labelStatus?: number; issueStatus?: number; saveFail?: Record<string, number>; wakeFail?: string[]; architecture?: Record<string, { status: number; body?: unknown }>;
  /** usage.yml runs?per_page=1 answers 200 { workflow_runs: [] } for any repo (unset → 404). */
  usageRuns?: boolean;
  /** usage.yml dispatches POST status for any repo (unset → 404). */
  usageDispatchStatus?: number;
  /** Sealed CODEX_LIVE_AUTH value on SELF_REPO (unset → 404 = never logged in). */
  codexAuth?: string;
  /** chatgpt.com wham/usage answer (unset → 404). */
  wham?: { status: number; body?: unknown };
};
function fakeGitHub(i: PlanIssue, comments: PlanComment[] = [], opts: FakeOpts = {}) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    calls.push({ method, path: u.pathname + u.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    if (method === "GET" && u.pathname === `/repos/${REPO}/issues/${i.number}`) return json(200, i);
    if (method === "GET" && u.pathname === `/repos/${REPO}/issues/${i.number}/comments`) return json(200, comments);
    if (method === "POST" && u.pathname === `/repos/${REPO}/issues/${i.number}/labels`) return json(opts.labelStatus ?? 200, [{ name: "orch:go" }]);
    if (method === "DELETE" && u.pathname === `/repos/${REPO}/issues/${i.number}/labels/orch%3Ahuman`) return json(opts.unholdStatus ?? 200, opts.unholdStatus ? { message: "no" } : []);
    if (method === "POST" && u.pathname === `/repos/${REPO}/issues`) return json(opts.issueStatus ?? 201, { number: 42, html_url: `https://github.com/${REPO}/issues/42` });
    // Switch writes for any repo: PATCH variable (saveFail[repo] = status) then orchestrator.yml dispatch (wakeFail).
    const sw = /^\/repos\/([^/]+\/[^/]+)\/actions\/(variables\/ORCH_[A-Z]+|workflows\/orchestrator\.yml\/dispatches)$/.exec(u.pathname);
    if (sw && method === "PATCH") return opts.saveFail?.[sw[1]] ? json(opts.saveFail[sw[1]], { message: "no" }) : new Response(null, { status: 204 });
    if (sw && method === "POST") return opts.wakeFail?.includes(sw[1]) ? json(500, { message: "no" }) : new Response(null, { status: 204 });
    // docs/architecture.json per repo (architecture[repo] = { status, body }); missing → 404.
    const arch = /^\/repos\/([^/]+\/[^/]+)\/contents\/docs\/architecture\.json$/.exec(u.pathname);
    if (arch && method === "GET" && opts.architecture?.[arch[1]]) return json(opts.architecture[arch[1]].status, opts.architecture[arch[1]].body ?? { message: "x" });
    // 지금 확인 (refresh-usage): usage.yml runs/dispatches, the dashboard's Codex login variable and wham/usage.
    if (u.hostname === "api.github.com" && method === "GET" && /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/usage\.yml\/runs$/.test(u.pathname) && opts.usageRuns) return json(200, { total_count: 0, workflow_runs: [] });
    if (u.hostname === "api.github.com" && method === "POST" && /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/usage\.yml\/dispatches$/.test(u.pathname) && opts.usageDispatchStatus) {
      return opts.usageDispatchStatus === 204 ? new Response(null, { status: 204 }) : json(opts.usageDispatchStatus, { message: "no" });
    }
    if (u.hostname === "api.github.com" && method === "GET" && u.pathname === `/repos/${SELF_REPO}/actions/variables/CODEX_LIVE_AUTH` && opts.codexAuth) return json(200, { name: "CODEX_LIVE_AUTH", value: opts.codexAuth });
    if (u.hostname === "chatgpt.com" && method === "GET" && u.pathname === "/backend-api/wham/usage" && opts.wham) return json(opts.wham.status, opts.wham.body ?? {});
    return json(404, { message: "Not Found" });
  }) as typeof fetch;
  const labelPosts = () => calls.filter((c) => c.method === "POST" && c.path.endsWith("/labels"));
  const writes = () => calls.filter((c) => c.method !== "GET");
  return { f, calls, labelPosts, writes };
}

test("approvePlan: a pending plan with the same hash gets exactly one orch:go label POST", async () => {
  const g = fakeGitHub(issue());
  assert.deepEqual(await approvePlan(REPO, 7, H, ENV, g.f), { ok: true, issue: 7 });
  assert.deepEqual(g.labelPosts(), [{ method: "POST", path: `/repos/${REPO}/issues/7/labels`, body: { labels: ["orch:go"] } }]);
  assert.equal(g.writes().length, 1, "no other writes");
});

test("approvePlan: 사람이 멈춰 둔 계획(orch:human)을 승인하면 멈춤 표시를 먼저 떼고 orch:go를 붙인다(2.265.0)", async () => {
  const g = fakeGitHub(issue({ labels: [{ name: "orch:human" }] }));
  assert.deepEqual(await approvePlan(REPO, 7, H, ENV, g.f), { ok: true, issue: 7 });
  assert.deepEqual(g.writes().map((c) => `${c.method} ${c.path}`), [`DELETE /repos/${REPO}/issues/7/labels/orch%3Ahuman`, `POST /repos/${REPO}/issues/7/labels`]);
  const gone = fakeGitHub(issue({ labels: [{ name: "orch:human" }] }), [], { unholdStatus: 404 });
  assert.deepEqual(await approvePlan(REPO, 7, H, ENV, gone.f), { ok: true, issue: 7 }, "그새 이미 떼어졌으면 그대로 시작");
  assert.equal(gone.labelPosts().length, 1);
  const down = fakeGitHub(issue({ labels: [{ name: "orch:human" }] }), [], { unholdStatus: 500 });
  await assert.rejects(approvePlan(REPO, 7, H, ENV, down.f), GitHubError); assert.equal(down.labelPosts().length, 0, "못 뗐으면 시작한 것처럼 하지 않음");
});

test("approvePlan: an Issue already running (orch:run) is not_pending and gets no label", async () => {
  for (const l of ["orch:run", "orch:go", "orch:done", "orch:wait"]) {
    const g = fakeGitHub(issue({ labels: [{ name: l }] }));
    assert.deepEqual(await approvePlan(REPO, 7, H, ENV, g.f), { ok: false, error: "not_pending" }, l);
    assert.equal(g.writes().length, 0, l);
  }
});

test("approvePlan: non-owner author, closed, non-[plan] or broken plan → not_pending, no label", async () => {
  for (const extra of [{ user: { login: "someone" } }, { user: null }, { state: "closed" }, { title: "계획" }, { body: "계획 없음" }, { pull_request: {} }] as Partial<PlanIssue>[]) {
    const g = fakeGitHub(issue(extra));
    assert.deepEqual(await approvePlan(REPO, 7, H, ENV, g.f), { ok: false, error: "not_pending" }, JSON.stringify(extra));
    assert.equal(g.writes().length, 0);
  }
});

test("approvePlan: the plan changed after the screen was opened → plan_changed, no label", async () => {
  const g = fakeGitHub(issue({ body: body({ ...plan, goal: "바뀐 목표" }) }));
  assert.deepEqual(await approvePlan(REPO, 7, H, ENV, g.f), { ok: false, error: "plan_changed" });
  assert.equal(g.writes().length, 0);
});

test("approvePlan: no write token → GitHubError 503 and no GitHub request; label failure → GitHubError", async () => {
  const g = fakeGitHub(issue());
  await assert.rejects(approvePlan(REPO, 7, H, { GITHUB_TOKEN: "read-only-test-token" }, g.f), (e) => e instanceof GitHubError && e.status === 503);
  assert.equal(g.calls.length, 0);
  const bad = fakeGitHub(issue(), [], { labelStatus: 403 });
  await assert.rejects(approvePlan(REPO, 7, H, ENV, bad.f), (e) => e instanceof GitHubError && e.status === 403);
});

// ---------------------------------------------------------------- readRepo: orch:wait 계획 (2.191.1)

const waitIssue = (n: number, extra: object = {}) => ({ ...issue({ number: n, labels: [{ name: "orch:wait" }] }), ...extra });
/** orch:run / orch:wait 목록만 정해 주는 가짜 GitHub. 나머지 조회는 빈 목록·404. */
type ListExtra = { blocked?: Ans; open?: unknown; openStatus?: number; commentsStatus?: number };
function fakeLists(run: unknown, wait: { status?: number; body: unknown }, extra: ListExtra = {}) {
  const calls: string[] = [];
  const f = (async (url: string | URL) => {
    const u = new URL(String(url));
    calls.push(u.pathname + u.search);
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
    if (u.pathname === `/repos/${REPO}/issues` && u.searchParams.get("labels") === "orch:run") return json(200, run);
    if (u.pathname === `/repos/${REPO}/issues` && u.searchParams.get("labels") === "orch:wait") return json(wait.status ?? 200, wait.body);
    if (u.pathname === `/repos/${REPO}/issues` && u.searchParams.get("labels") === "orch:blocked" && extra.blocked) {
      if (extra.blocked === "throw") throw new TypeError("network down");
      return json(extra.blocked.status ?? 200, extra.blocked.body);
    }
    if (u.pathname === `/repos/${REPO}/issues` && !u.searchParams.get("labels") && u.searchParams.get("state") === "open") return json(extra.openStatus ?? 200, extra.open ?? []);
    if (u.pathname.endsWith("/comments") && extra.commentsStatus) return json(extra.commentsStatus, {});
    if (u.pathname === `/repos/${REPO}/issues`) return json(200, []);
    // 다른 읽기는 모두 성공(또는 정상 '없음' 404)이라, complete가 false면 orch:wait 때문임.
    if (u.pathname === `/repos/${REPO}/actions/variables`) return json(200, { total_count: 0, variables: [] });
    if (u.pathname === `/repos/${REPO}/actions/runs`) return json(200, { workflow_runs: [] });
    if (u.pathname === `/repos/${REPO}`) return json(200, {});
    return json(404, {});
  }) as typeof fetch;
  return { f, calls };
}

test("readRepo: orch:wait 계획을 작업으로 읽는다(시작 대기, 한 번만, PR 제외, 빈 목록이면 전과 같음)", async () => {
  const running = { ...issue({ number: 5, labels: [{ name: "orch:run" }, { name: "orch:wait" }] }) };
  const g = fakeLists([running], { body: [waitIssue(7), waitIssue(5), waitIssue(9, { pull_request: {} })] });
  const v = await readRepo(REPO, ENV, g.f);
  assert.equal(v.runsError, null);
  assert.deepEqual(v.runs.map((r) => [r.number, r.status]).sort(), [[5, "waiting"], [7, "waiting"]], "orch:wait만 있는 7이 한 번, 5는 한 번만, PR 9는 뺌");
  assert.deepEqual(v.plans, [], "orch:wait는 승인 대기 목록에 없음");
  assert.ok(g.calls.includes(`/repos/${REPO}/issues?labels=orch:wait&state=open&per_page=100`));
  const none = await readRepo(REPO, ENV, fakeLists([running], { body: [] }).f);
  assert.deepEqual(none.runs.map((r) => r.number), [5]);
  assert.equal(none.runsError, null);
});

test("readRepo: orch:wait 조회 실패·배열 아님·꽉 참은 runsError로 드러난다", async () => {
  const wait100 = Array.from({ length: 100 }, (_, i) => waitIssue(1000 + i));
  assert.equal((await readRepoDetailed(REPO, ENV, fakeLists([], { body: [] }).f)).complete, true, "기준: 다른 읽기는 모두 성공");
  for (const [name, w] of [["500", { status: 500, body: {} }], ["객체", { body: { message: "x" } }], ["100개", { body: wait100 }]] as const) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, ENV, fakeLists([], w).f);
    assert.notEqual(d.view.runsError, null, name);
    assert.equal(d.complete, false, name);
    assert.deepEqual(d.view.runs, [], `${name}: 읽은 만큼만 보여 주지 않음`);
  }
});

test("readRepo: orch:wait 99개는 오류 없이 모두 나온다", async () => {
  const d = await readRepoDetailed(REPO, ENV, fakeLists([], { body: Array.from({ length: 99 }, (_, i) => waitIssue(1000 + i)) }).f);
  assert.equal(d.view.runsError, null);
  assert.equal(d.view.runs.length, 99);
});

// ---------------------------------------------------------------- readRepo: orch:blocked 계획·깨진 계획 (run #991 Step 2)

const stateMark = (o: object) => `\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, ...o })} -->`;
const blockedIssue = (n: number, extra: object = {}) => ({
  ...issue({ number: n, labels: [{ name: "orch:blocked" }], body: body() + stateMark({ status: "blocked", blockKind: "start", step: null, reason: "시작이 하루 세 번 끊김", issue: n }) }), ...extra,
});
const BLOCKED_URL = `/repos/${REPO}/issues?labels=orch:blocked&state=open&per_page=100`;

test("readRepo: orch:blocked만 붙은 계획이 작업으로 한 번 나온다 (완료 1)", async () => {
  const g = fakeLists([], { body: [] }, { blocked: { body: [blockedIssue(7)] } });
  const v = await readRepo(REPO, ENV, g.f);
  assert.equal(v.runsError, null);
  assert.equal(v.runs.length, 1);
  assert.deepEqual([v.runs[0].number, v.runs[0].status, v.runs[0].needsUser, v.runs[0].reason], [7, "blocked", true, "시작이 하루 세 번 끊김"]);
  assert.equal(g.calls.filter((c) => c === BLOCKED_URL).length, 1, "요청 주소가 한 번");
});

test("readRepo: 같은 번호가 run·wait·blocked에 모두 있으면 한 번만 나온다 (완료 2)", async () => {
  const same = blockedIssue(7, { labels: [{ name: "orch:run" }, { name: "orch:wait" }, { name: "orch:blocked" }] });
  const g = fakeLists([same], { body: [same] }, { blocked: { body: [same, blockedIssue(9, { pull_request: {} }), { ...issue({ number: 11, labels: [{ name: "orch:blocked" }], body: "계획도 상태도 없음" }) }] } });
  const v = await readRepo(REPO, ENV, g.f);
  assert.equal(v.runsError, null);
  assert.deepEqual(v.runs.map((r) => r.number), [7], "7은 한 번, PR 9는 빠지고, 계획도 상태도 없는 11은 작업이 아님");
});

test("readRepo: 합치는 차례는 run → wait → blocked → done, 같은 번호는 먼저 온 것이 남는다 (완료 2)", async () => {
  const mk = (n: number, label: string, reason: string, extra: object = {}) =>
    issue({ number: n, labels: [{ name: label }], body: body() + stateMark({ status: "blocked", step: null, reason, issue: n }), ...extra });
  const doneVersion = issue({ number: 9, state: "closed", labels: [{ name: "orch:done" }], body: body() + stateMark({ status: "done", issue: 9 }) });
  const g = fakeLists(
    [mk(7, "orch:run", "R")],
    { body: [mk(7, "orch:wait", "W"), mk(8, "orch:wait", "W8")] },
    { blocked: { body: [mk(7, "orch:blocked", "B"), mk(8, "orch:blocked", "B8"), mk(9, "orch:blocked", "B9")] } },
  );
  // done 응답은 fakeLists가 [] 로 주므로 blocked+done 겹침은 별도 응답으로 시험
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === `/repos/${REPO}/issues` && u.searchParams.get("labels") === "orch:done") return new Response(JSON.stringify([doneVersion]), { status: 200 });
    return g.f(url, init);
  }) as typeof fetch;
  const v = await readRepo(REPO, ENV, f);
  const by = new Map(v.runs.map((r) => [r.number, r]));
  assert.equal(v.runs.length, 3);
  assert.equal(by.get(7)!.reason, "R", "run+wait+blocked → run 것");
  assert.equal(by.get(8)!.reason, "W8", "wait+blocked → wait 것");
  assert.equal(by.get(9)!.status, "blocked", "blocked+done → blocked 것");
  assert.equal(by.get(9)!.reason, "B9");
});

test("readRepo: orch:blocked만 붙은 깨진 계획이 이미 작업 목록에 있으면 brokenPlans에 또 나오지 않는다 (완료 4)", async () => {
  for (const label of ["orch:blocked", "orch:wait"]) {
    const i = issue({ number: 5, body: brokenBody, labels: [{ name: label }] });
    const v = await readRepo(REPO, ENV, fakeLists([], { body: label === "orch:wait" ? [i] : [] }, { blocked: { body: label === "orch:blocked" ? [i] : [] }, open: [i] }).f);
    assert.deepEqual(v.runs.map((r) => r.number), [5], label);
    assert.ok(v.runs[0].planError, label);
    assert.deepEqual(v.brokenPlans, [], label);
  }
});

test("readRepo: orch:blocked 조회 실패·배열 아님·꽉 참은 runsError로 드러난다 (완료 3)", async () => {
  const b100 = Array.from({ length: 100 }, (_, i) => blockedIssue(2000 + i));
  for (const [name, blocked] of [["500", { status: 500, body: {} }], ["네트워크 예외", "throw"], ["배열 아님", { body: { message: "x" } }], ["100개", { body: b100 }]] as [string, Ans][]) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, ENV, fakeLists([], { body: [] }, { blocked }).f);
    assert.notEqual(d.view.runsError, null, name);
    assert.deepEqual(d.view.runs, [], name);
    assert.equal(d.complete, false, name);
  }
});

test("readRepo: orch:blocked 99개는 오류 없이 모두 나온다 (완료 3)", async () => {
  const d = await readRepoDetailed(REPO, ENV, fakeLists([], { body: [] }, { blocked: { body: Array.from({ length: 99 }, (_, i) => blockedIssue(2000 + i)) } }).f);
  assert.equal(d.view.runsError, null);
  assert.equal(d.view.runs.length, 99);
});

const brokenBody = "```json\n{ 깨짐\n```" + stateMark({ status: "blocked", issue: 5, reason: "x" });

test("readRepo: 깨진 JSON 진행 중 계획은 runs에 planError와 한 번, brokenPlans는 [] (완료 4)", async () => {
  const i = issue({ number: 5, body: brokenBody, labels: [{ name: "orch:run" }, { name: "orch:blocked" }] });
  const v = await readRepo(REPO, ENV, fakeLists([i], { body: [] }, { blocked: { body: [i] }, open: [i] }).f);
  assert.deepEqual(v.runs.map((r) => r.number), [5]);
  assert.ok(v.runs[0].planError, "planError가 있음");
  assert.deepEqual(v.brokenPlans, []);
});

test("readRepo: 열린 목록 1쪽은 한 번만 읽고 깨진 계획만 있으면 complete true (완료 8)", async () => {
  const broken = issue({ number: 4, body: "계획 없음", labels: [{ name: "orch:go" }] });
  const g = fakeLists([], { body: [] }, { open: [broken] });
  const d = await readRepoDetailed(REPO, ENV, g.f);
  assert.equal(g.calls.filter((c) => c === `/repos/${REPO}/issues?state=open&per_page=100`).length, 1);
  assert.deepEqual(d.view.brokenPlans?.map((b) => b.number), [4]);
  assert.equal(d.complete, true);
});

test("readRepo: 열린 목록 조회 403이면 brokenPlans·plansHidden은 비고 plansError가 있다 (완료 7)", async () => {
  const d = await readRepoDetailed(REPO, ENV, fakeLists([], { body: [] }, { openStatus: 403 }).f);
  assert.deepEqual([d.view.brokenPlans, d.view.plansHidden], [[], 0]);
  assert.notEqual(d.view.plansError, null);
});

test("readRepo: 댓글 조회만 500이면 plansError가 있어도 brokenPlans·plansHidden은 채운다 (완료 7)", async () => {
  const cands = Array.from({ length: 6 }, (_, k) => issue({ number: 10 + k, comments: 1 }));
  const broken = issue({ number: 3, body: "계획 없음" });
  const d = await readRepoDetailed(REPO, ENV, fakeLists([], { body: [] }, { open: [broken, ...cands], commentsStatus: 500 }).f);
  assert.notEqual(d.view.plansError, null);
  assert.deepEqual(d.view.brokenPlans?.map((b) => b.number), [3]);
  assert.equal(d.view.plansHidden, 1);
});

test("readRepo: 후보가 정확히 5개면 plansHidden 0, 6개면 1 (완료 7)", async () => {
  const mk = (n: number) => Array.from({ length: n }, (_, k) => issue({ number: 10 + k, comments: 0 }));
  for (const [n, hidden] of [[5, 0], [6, 1]] as const) {
    const v = await readRepo(REPO, ENV, fakeLists([], { body: [] }, { open: mk(n) }).f);
    assert.equal(v.plansHidden, hidden, `${n}개`);
    assert.equal(v.plans.length, 5);
  }
});

// ---------------------------------------------------------------- readRepo: 모르는 값을 오류 필드로 (Step 2)

type Ans = { status?: number; body?: unknown } | "throw";
type Over = { inProgress?: Ans | Ans[]; queued?: Ans | Ans[]; usage?: Ans; retro?: Ans; run?: Ans; done?: Ans; vars?: Ans; jobs?: Record<number, Ans> };
/** 정상 기본값 위에 칸마다 응답을 바꿔 끼우는 가짜 GitHub. 나머지는 모두 정상(또는 정상 '없음')이라 complete가 false면 바꾼 칸 때문임. */
function fakeRepoReads(over: Over = {}) {
  const calls: string[] = [];
  const f = (async (url: string | URL) => {
    const u = new URL(String(url));
    calls.push(u.pathname + u.search);
    const answer = (r: Ans | undefined, dflt: unknown) => {
      if (r === "throw") throw new TypeError("network down");
      return new Response(JSON.stringify(r ? r.body : dflt), { status: r?.status ?? 200 });
    };
    const label = u.searchParams.get("labels");
    if (u.pathname === `/repos/${REPO}/issues`) {
      if (label === "orch:run") return answer(over.run, []);
      if (label === "orch:done") return answer(over.done, []);
      if (label === "orch:usage") return answer(over.usage, []);
      if (label === "orch:retro") return answer(over.retro, []);
      return answer(undefined, []);
    }
    if (u.pathname === `/repos/${REPO}/actions/variables`) return answer(over.vars, { total_count: 0, variables: [] });
    if (u.pathname === `/repos/${REPO}/actions/runs`) {
      const mine = u.searchParams.get("status") === "in_progress" ? over.inProgress : over.queued;
      const page = Number(u.searchParams.get("page") ?? "1");
      // 배열이면 쪽별 응답(배열 밖의 쪽은 빈 목록), 아니면 1쪽에만 적용하고 나머지 쪽은 빈 목록.
      const pick = Array.isArray(mine) ? mine[page - 1] : page === 1 ? mine : undefined;
      if (pick === undefined && (Array.isArray(mine) || page > 1)) return answer(undefined, { workflow_runs: [] });
      return answer(pick, { workflow_runs: [] });
    }
    // 실행 하나의 단계 목록(jobs[id]로 정함, 안 정하면 일하는 AI 없는 정상 응답).
    const jm = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/jobs$/.exec(u.pathname);
    if (jm) return answer(over.jobs?.[Number(jm[1])], { total_count: 0, jobs: [] });
    if (u.pathname === `/repos/${REPO}`) return answer(undefined, {});
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

/** 관계없는 칸(계획·아이디어)이 null로 남고 complete가 false인지. */
async function expectFailure(over: Over, env: Record<string, string | undefined> = ENV) {
  resetRepoCacheForTest();
  const d = await readRepoDetailed(REPO, env, fakeRepoReads(over).f);
  assert.equal(d.complete, false);
  assert.equal(d.view.plansError, null);
  assert.equal(d.view.ideasError, null);
  return d.view;
}

const aiRun = (n: number, file = "brief.yml") => ({ path: `.github/workflows/${file}`, display_title: `작업 ${n}`, html_url: `https://github.com/${REPO}/actions/runs/${n}`, run_started_at: "2026-12-23T00:00:00Z", status: "in_progress" });
const aiRuns = (from: number, count: number) => Array.from({ length: count }, (_, k) => aiRun(from + k));
/** 5쪽 모두 100개로 꽉 찬 응답 배열(url은 쪽마다 겹치지 않음). extra로 total_count 등을 모든 쪽에 붙인다. */
const fullPages = (from: number, extra: Record<string, unknown> = {}): Ans[] =>
  Array.from({ length: 5 }, (_, p) => ({ body: { ...extra, workflow_runs: aiRuns(from + p * 100, 100) } }));
const urlsOf = (v: { aiJobs?: { url?: string | null }[] }) => (v.aiJobs ?? []).map((j) => j.url);

test("readRepo: aiJobs 읽기 실패·잘림은 aiJobsError로 드러난다(읽은 쪽 작업은 남김)", async () => {
  const one = { body: { total_count: 1, workflow_runs: [aiRun(1)] } };
  const other = { body: { total_count: 1, workflow_runs: [aiRun(2, "retro.yml")] } };
  // 한쪽만 문제: 두 방향 모두 다른 쪽 작업이 남는다.
  for (const [name, bad] of [["500", { status: 500, body: {} }], ["네트워크 예외", "throw"], ["workflow_runs 없음", { body: { total_count: 0 } }], ["배열 아님", { body: { workflow_runs: {} } }]] as [string, Ans][]) {
    const a = await expectFailure({ inProgress: bad, queued: other });
    assert.notEqual(a.aiJobsError, null, `in_progress ${name}`);
    assert.deepEqual(a.aiJobs?.map((j) => j.workflow), ["retro.yml"], `in_progress ${name}: queued 쪽 작업 유지`);
    const b = await expectFailure({ inProgress: one, queued: bad });
    assert.notEqual(b.aiJobsError, null, `queued ${name}`);
    assert.deepEqual(b.aiJobs?.map((j) => j.workflow), ["brief.yml"], `queued ${name}: in_progress 쪽 작업 유지`);
  }
  // 양쪽 실패: 빈 배열 + 오류
  for (const bad of [{ status: 500, body: {} }, "throw", { body: {} }] as Ans[]) {
    const v = await expectFailure({ inProgress: bad, queued: bad });
    assert.deepEqual(v.aiJobs, []);
    assert.notEqual(v.aiJobsError, null);
  }
  assert.equal((await expectFailure({ inProgress: { status: 500, body: {} }, queued: { status: 500, body: {} } })).aiJobsError, "GitHub 오류 500");
  // 잘림: total_count가 받은 개수보다 큼 / total_count 없이 100개 — 읽은 작업은 남긴다.
  const t1 = await expectFailure({ inProgress: fullPages(1, { total_count: 101 }) });
  assert.equal(t1.aiJobsError, "목록이 잘려 일부만 읽음");
  assert.equal(t1.aiJobs?.length, 500);
  const t2 = await expectFailure({ queued: fullPages(1000), inProgress: one });
  assert.equal(t2.aiJobsError, "목록이 잘려 일부만 읽음");
  assert.equal(t2.aiJobs?.length, 501);
  // 실패와 잘림이 같이 있으면 실패 글을 쓴다.
  const both = await expectFailure({ inProgress: { status: 500, body: {} }, queued: fullPages(1) });
  assert.equal(both.aiJobsError, "GitHub 오류 500");
});

test("readRepo: aiJobs 정상 경우는 aiJobsError가 null", async () => {
  resetRepoCacheForTest();
  const g = fakeRepoReads({
    inProgress: { body: { workflow_runs: aiRuns(1, 99) } },
    queued: { body: { total_count: 100, workflow_runs: aiRuns(200, 100).map((r) => ({ ...r, status: "queued" })) } },
  });
  const d = await readRepoDetailed(REPO, ENV, g.f);
  assert.equal(d.view.aiJobsError, null, "total_count 없이 99개, total_count 100에 100개");
  assert.equal(d.view.aiJobs?.length, 199);
  assert.equal(d.complete, true);
  assert.ok(g.calls.includes(`/repos/${REPO}/actions/runs?status=in_progress&per_page=100`));
  resetRepoCacheForTest();
  const empty = await readRepoDetailed(REPO, ENV, fakeRepoReads().f);
  assert.equal(empty.view.aiJobsError, null, "양쪽 빈 목록");
  assert.deepEqual(empty.view.aiJobs, []);
  assert.equal(empty.complete, true);
});

test("readRepo: 사용량 읽기 실패·형식 오류는 usageError로 드러난다", async () => {
  for (const [name, r] of [["500", { status: 500, body: {} }], ["네트워크 예외", "throw"], ["객체 응답", { body: { message: "x" } }]] as [string, Ans][]) {
    const v = await expectFailure({ usage: r });
    assert.equal(v.usage, null, name);
    assert.notEqual(v.usageError, null, name);
  }
  const noMark = await expectFailure({ usage: { body: [{ body: "표식 없는 글" }] } });
  assert.equal(noMark.usage, null);
  assert.equal(noMark.usageError, "사용량 기록 형식 오류");
  const noBody = await expectFailure({ usage: { body: [{}] } });
  assert.equal(noBody.usageError, "사용량 기록 형식 오류", "본문 없는 Issue");
  // 정상: 빈 배열(사용량을 쓰지 않는 저장소)과 읽을 수 있는 Issue
  resetRepoCacheForTest();
  const empty = await readRepoDetailed(REPO, ENV, fakeRepoReads({ usage: { body: [] } }).f);
  assert.equal(empty.view.usage, null);
  assert.equal(empty.view.usageError, null);
  assert.equal(empty.complete, true);
  resetRepoCacheForTest();
  const ok = await readRepoDetailed(REPO, ENV, fakeRepoReads({ usage: { body: [{ body: "<!-- orch-usage:v1 " + JSON.stringify({ v: 1, updatedAt: "2026-12-23T00:00:00Z" }) + " -->" }] } }).f);
  assert.notEqual(ok.view.usage, null);
  assert.equal(ok.view.usageError, null);
});

const SELF_ENV = { ...ENV, ORCH_SELF_REPO: REPO };

test("readRepo: 회고 읽기 실패·형식 오류는 retroError로 드러난다", async () => {
  for (const [name, r] of [["500", { status: 500, body: {} }], ["네트워크 예외", "throw"], ["객체 응답", { body: { message: "x" } }]] as [string, Ans][]) {
    const v = await expectFailure({ retro: r }, SELF_ENV);
    assert.equal(v.retro, null, name);
    assert.notEqual(v.retroError, null, name);
  }
  const noMark = await expectFailure({ retro: { body: [{ body: "표식 없는 글", html_url: "https://example.invalid/1" }] } }, SELF_ENV);
  assert.equal(noMark.retro, null);
  assert.equal(noMark.retroError, "회고 기록 형식 오류");
  // 정상: 빈 배열, PR뿐, 읽을 수 있는 회고
  for (const body of [[], [{ pull_request: {}, body: "x" }]]) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, SELF_ENV, fakeRepoReads({ retro: { body } }).f);
    assert.equal(d.view.retro, null);
    assert.equal(d.view.retroError, null);
    assert.equal(d.complete, true);
  }
  resetRepoCacheForTest();
  const ok = await readRepoDetailed(REPO, SELF_ENV, fakeRepoReads({ retro: { body: [{ body: '<!-- orch-retro:v1 {"week":"2026-12-20"} -->', html_url: "https://example.invalid/1" }] } }).f);
  assert.equal(ok.view.retro?.week, "2026-12-20");
  assert.equal(ok.view.retroError, null);
});

test("readRepo: 자기 저장소가 아니면 회고를 묻지 않는다", async () => {
  resetRepoCacheForTest();
  const g = fakeRepoReads({ retro: { status: 500, body: {} } });
  const d = await readRepoDetailed(REPO, { ...ENV, ORCH_SELF_REPO: "o/self" }, g.f);
  assert.equal(g.calls.filter((c) => c.includes("orch:retro")).length, 0);
  assert.equal(d.view.retroError, null);
  assert.equal(d.complete, true);
});

test("readRepo: orch:run·orch:done 목록 형식·잘림은 runsError로 드러난다", async () => {
  const runIss = (n: number) => issue({ number: n, labels: [{ name: "orch:run" }] });
  const doneIss = (n: number) => issue({ number: n, labels: [{ name: "orch:done" }], state: "closed" });
  for (const [name, over] of [
    ["run 객체", { run: { body: { message: "x" } } }],
    ["run 100개", { run: { body: Array.from({ length: 100 }, (_, k) => runIss(1000 + k)) } }],
    ["done 객체", { done: { body: { message: "x" } } }],
  ] as [string, Over][]) {
    const v = await expectFailure(over);
    assert.notEqual(v.runsError, null, name);
    assert.deepEqual(v.runs, [], name);
  }
  resetRepoCacheForTest();
  const ok = await readRepoDetailed(REPO, ENV, fakeRepoReads({ run: { body: Array.from({ length: 99 }, (_, k) => runIss(1000 + k)) } }).f);
  assert.equal(ok.view.runsError, null, "99개");
  assert.equal(ok.view.runs.length, 99);
  assert.equal(ok.complete, true);
  resetRepoCacheForTest();
  const g = fakeRepoReads({ done: { body: Array.from({ length: 20 }, (_, k) => doneIss(2000 + k)) } });
  const full = await readRepoDetailed(REPO, ENV, g.f);
  assert.equal(full.view.runsError, null, "done 20개는 꽉 차도 정상");
  assert.equal(full.complete, true);
  assert.ok(g.calls.includes(`/repos/${REPO}/issues?labels=orch:run&state=open&per_page=100`));
});

test("readRepo: 변수 목록이 모호하면 기본값으로 넘기지 않고 오류", async () => {
  for (const [name, body] of [["{}", {}], ["total_count 0만", { total_count: 0 }], ["total_count 5에 빈 목록", { total_count: 5, variables: [] }], ["variables 배열 아님", { variables: {} }]] as [string, unknown][]) {
    const v = await expectFailure({ vars: { body } });
    assert.equal(v.switches, null, name);
    assert.notEqual(v.switchesError, null, name);
  }
});

test("readRepo: 변수 목록이 비었다는 정상 응답은 기본 스위치", async () => {
  for (const body of [{ variables: [] }, { total_count: 0, variables: [] }]) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, ENV, fakeRepoReads({ vars: { body } }).f);
    assert.equal(d.view.switchesError, null, JSON.stringify(body));
    assert.notEqual(d.view.switches, null);
    assert.equal(d.complete, true);
  }
});

test("readRepo: aiJobs total_count 경계값(아주 큰 값·음수·숫자 아님·받은 개수와 같거나 작음)", async () => {
  const runs = (n: number) => ({ workflow_runs: aiRuns(1, n) });
  // 아주 큰 total_count: 2쪽이 빈 목록이면 끝까지 읽은 것(정상).
  resetRepoCacheForTest();
  const bigRead = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: { body: { ...runs(5), total_count: 1e308 } } }).f);
  assert.equal(bigRead.view.aiJobsError, null, "아주 큰 total_count에 2쪽 빈 목록");
  assert.equal(bigRead.complete, true);
  assert.equal(bigRead.view.aiJobs?.length, 5);
  for (const [name, tc] of [["음수", -1], ["문자열", "101"], ["null", null]] as [string, unknown][]) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: { body: { ...runs(5), total_count: tc } } }).f);
    assert.equal(d.view.aiJobsError, null, name);
    assert.equal(d.complete, true, name);
  }
  // total_count가 받은 개수(5)보다 크면 잘림, 같거나 작으면 정상.
  resetRepoCacheForTest();
  const some = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: { body: { ...runs(5), total_count: 6 } } }).f);
  assert.equal(some.view.aiJobsError, null, "total_count 6에 5개: 2쪽이 비면 정상");
  assert.equal(some.complete, true);
  for (const tc of [5, 3, 0]) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: { body: { ...runs(5), total_count: tc } } }).f);
    assert.equal(d.view.aiJobsError, null, "total_count " + tc + "에 5개");
  }
  // 숫자가 아니면 받은 개수(100)로 판단한다.
  const str = await expectFailure({ inProgress: fullPages(1, { total_count: "5" }) });
  assert.equal(str.aiJobsError, "목록이 잘려 일부만 읽음", "total_count가 숫자가 아니고 5쪽 모두 100개");
});

/** 호출 기록에서 한 상태의 page 쿼리를 모은다(1쪽은 page 없음). */
const pagesAsked = (calls: string[], status: string) =>
  calls.filter((c) => c.startsWith(`/repos/${REPO}/actions/runs?status=${status}&`)).map((c) => new URL("https://x" + c).searchParams.get("page") ?? "1");

test("readRepo: aiJobs total_count가 부풀려져도 2쪽이 비면 정상", async () => {
  for (const [name, total, n] of [["7에 6개", 7, 6], ["120에 99개", 120, 99], ["1e308에 5개", 1e308, 5]] as [string, number, number][]) {
    resetRepoCacheForTest();
    const g = fakeRepoReads({ inProgress: [{ body: { total_count: total, workflow_runs: aiRuns(1, n) } }, { body: { total_count: total, workflow_runs: [] } }] });
    const d = await readRepoDetailed(REPO, ENV, g.f);
    assert.equal(d.view.aiJobsError, null, name);
    assert.equal(d.complete, true, name);
    assert.equal(d.view.aiJobs?.length, n, name);
    assert.ok(g.calls.includes(`/repos/${REPO}/actions/runs?status=in_progress&per_page=100&page=2`), name + ": 2쪽 요청");
  }
});

test("readRepo: aiJobs 여러 쪽을 이어 읽는다", async () => {
  const cases: [string, Ans[], number][] = [
    ["120 = 99 + 21", [{ body: { total_count: 120, workflow_runs: aiRuns(1, 99) } }, { body: { total_count: 120, workflow_runs: aiRuns(500, 21) } }], 120],
    ["130 = 100 + 30", [{ body: { total_count: 130, workflow_runs: aiRuns(1, 100) } }, { body: { total_count: 130, workflow_runs: aiRuns(500, 30) } }], 130],
    ["딱 100개", [{ body: { total_count: 100, workflow_runs: aiRuns(1, 100) } }, { body: { total_count: 100, workflow_runs: [] } }], 100],
  ];
  for (const [name, pages, n] of cases) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: pages }).f);
    assert.equal(d.view.aiJobsError, null, name);
    assert.equal(d.complete, true, name);
    assert.equal(d.view.aiJobs?.length, n, name);
  }
  // 쪽 사이에 밀려 2쪽에 1쪽과 같은 실행이 섞이면 한 번만 센다.
  resetRepoCacheForTest();
  const dup = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: [
    { body: { total_count: 105, workflow_runs: aiRuns(1, 100) } },
    { body: { total_count: 105, workflow_runs: aiRuns(98, 7) } }, // 98~100은 1쪽과 같음
  ] }).f);
  assert.equal(dup.view.aiJobsError, null);
  assert.equal(dup.view.aiJobs?.length, 104);
  assert.equal(new Set(urlsOf(dup.view)).size, 104);
});

test("readRepo: aiJobs 5쪽 모두 꽉 차면 잘림", async () => {
  for (const [name, extra] of [["total_count 있음", { total_count: 900 }], ["total_count 없음", {}], ["문자열 total_count", { total_count: "5" }]] as [string, Record<string, unknown>][]) {
    resetRepoCacheForTest();
    const g = fakeRepoReads({ inProgress: fullPages(1, extra) });
    const d = await readRepoDetailed(REPO, ENV, g.f);
    assert.equal(d.view.aiJobsError, "목록이 잘려 일부만 읽음", name);
    assert.equal(d.complete, false, name);
    assert.equal(d.view.aiJobs?.length, 500, name);
    assert.deepEqual(pagesAsked(g.calls, "in_progress"), ["1", "2", "3", "4", "5"], name);
    assert.ok(!g.calls.some((c) => c.includes("page=6")), name + ": 6쪽 요청 없음");
  }
});

test("readRepo: aiJobs 2쪽 실패는 1쪽 작업을 남기고 오류", async () => {
  const page1: Ans = { body: { total_count: 130, workflow_runs: aiRuns(1, 100) } };
  const other: Ans = { body: { total_count: 1, workflow_runs: [aiRun(900, "retro.yml")] } };
  for (const [name, bad, text] of [
    ["500", { status: 500, body: {} }, "GitHub 오류 500"], ["네트워크 예외", "throw", null],
    ["workflow_runs 없음", { body: { total_count: 130 } }, null], ["배열 아님", { body: { workflow_runs: {} } }, null],
  ] as [string, Ans, string | null][]) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: [page1, bad], queued: other }).f);
    assert.notEqual(d.view.aiJobsError, null, name);
    if (text) assert.equal(d.view.aiJobsError, text, name);
    assert.equal(d.complete, false, name);
    assert.equal(d.view.aiJobs?.length, 101, name + ": 1쪽 100개와 queued 1개 남음");
  }
});

test("readRepo: aiJobs 1쪽이 total_count 5에 빈 목록이면 모름으로 오류", async () => {
  for (const over of [{ inProgress: { body: { total_count: 5, workflow_runs: [] } } }, { queued: { body: { total_count: 5, workflow_runs: [] } } }] as Over[]) {
    const v = await expectFailure(over);
    assert.notEqual(v.aiJobsError, null);
  }
  resetRepoCacheForTest();
  const both = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: { body: { total_count: 5, workflow_runs: [] } }, queued: { body: { total_count: 5, workflow_runs: [] } } }).f);
  assert.deepEqual(both.view.aiJobs, []);
  assert.notEqual(both.view.aiJobsError, null);
  assert.equal(both.complete, false);
});

// ---------------------------------------------------------------- readRepo: planner 실행(계획 쓰기·감사 등)

const pRun = (id: number | undefined, file = "plan-next.yml", status = "in_progress") => ({ id, ...aiRun(id ?? 0, file), status });
const jobsAt = (stepName: string): Ans => ({ body: { total_count: 1, jobs: [{ status: "in_progress", steps: [{ name: "Set up job", status: "completed" }, { name: stepName, status: "in_progress" }] }] } });
const jobCalls = (calls: string[]) => calls.filter((c) => /\/actions\/runs\/\d+\/jobs/.test(c));

test("readRepo: planner 실행의 지금 단계에 따라 aiJobs가 정해진다", async () => {
  const read = async (stepName: string) => {
    resetRepoCacheForTest();
    const g = fakeRepoReads({ inProgress: { body: { total_count: 1, workflow_runs: [pRun(101)] } }, jobs: { 101: jobsAt(stepName) } });
    const d = await readRepoDetailed(REPO, ENV, g.f);
    assert.equal(d.view.aiJobsError, null, stepName);
    assert.equal(d.complete, true, stepName);
    assert.deepEqual(jobCalls(g.calls), [`/repos/${REPO}/actions/runs/101/jobs?per_page=100`]);
    return d.view.aiJobs ?? [];
  };
  const claude = await read("Claude writes the next plan");
  assert.equal(claude.length, 1);
  assert.deepEqual([claude[0].agent, claude[0].engine, claude[0].activity, claude[0].workflow], ["opus", true, "다음 계획 쓰는 중", "plan-next.yml"]);
  assert.equal((await read("Codex pre-analysis"))[0].agent, "codex");
  assert.deepEqual(await read("Codex login lock"), []);
  // sonnet 워크플로
  resetRepoCacheForTest();
  const rev = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: { body: { workflow_runs: [pRun(102, "plan-revise.yml")] } }, jobs: { 102: jobsAt("Claude revises the plan") } }).f);
  assert.deepEqual(rev.view.aiJobs?.map((j) => [j.agent, j.activity]), [["sonnet", "계획 고치는 중"]]);
});

test("readRepo: planner 실행 하나의 jobs 조회 실패는 그 실행만 빼고 오류·complete false", async () => {
  const brief = aiRun(1);
  const good = jobsAt("Claude writes the next plan");
  const bads: [string, Ans | "idless"][] = [["500", { status: 500, body: {} }], ["네트워크 예외", "throw"], ["jobs 배열 아님", { body: { jobs: {} } }], ["id 없음", "idless"]];
  for (const [name, bad] of bads) {
    for (const badFirst of [true, false]) {
      resetRepoCacheForTest();
      const first = pRun(bad === "idless" && badFirst ? undefined : 101);
      const second = pRun(bad === "idless" && !badFirst ? undefined : 102, "plan-review.yml");
      const jobs: Record<number, Ans> = { 101: badFirst && bad !== "idless" ? (bad as Ans) : good, 102: !badFirst && bad !== "idless" ? (bad as Ans) : jobsAt("Claude plan audit") };
      const d = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: { body: { workflow_runs: [brief, first, second] } }, jobs }).f);
      const label = `${name} ${badFirst ? "첫째" : "둘째"}`;
      assert.notEqual(d.view.aiJobsError, null, label);
      assert.equal(d.complete, false, label);
      const kept = d.view.aiJobs?.map((j) => j.workflow);
      assert.deepEqual(kept, ["brief.yml", badFirst ? "plan-review.yml" : "plan-next.yml"], label);
      if (name === "500") assert.equal(d.view.aiJobsError, "GitHub 오류 500", label);
      if (name === "id 없음" || name === "jobs 배열 아님") assert.equal(d.view.aiJobsError, "GitHub 오류 500", label);
    }
  }
});

test("readRepo: planner 실행 개수와 /jobs 요청 수", async () => {
  const many = (n: number) => Array.from({ length: n }, (_, k) => pRun(200 + k));
  const jobs = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, k) => [200 + k, jobsAt("Claude writes the next plan")]));
  resetRepoCacheForTest();
  const ten = fakeRepoReads({ inProgress: { body: { workflow_runs: many(10) } }, jobs: jobs(10) });
  const d10 = await readRepoDetailed(REPO, ENV, ten.f);
  assert.equal(jobCalls(ten.calls).length, 10);
  assert.equal(d10.view.aiJobsError, null);
  assert.equal(d10.complete, true);
  assert.equal(d10.view.aiJobs?.length, 10);
  resetRepoCacheForTest();
  const eleven = fakeRepoReads({ inProgress: { body: { workflow_runs: many(11) } }, jobs: jobs(11) });
  const d11 = await readRepoDetailed(REPO, ENV, eleven.f);
  assert.equal(jobCalls(eleven.calls).length, 10, "앞 10개만 읽음");
  assert.equal(d11.view.aiJobsError, "목록이 잘려 일부만 읽음");
  assert.equal(d11.complete, false);
  assert.equal(d11.view.aiJobs?.length, 10);
  assert.ok(!jobCalls(eleven.calls).some((c) => c.includes("/runs/210/")), "11번째는 읽지 않음");
  // queued planner와 planner가 아닌 실행만: 요청 0번
  resetRepoCacheForTest();
  const none = fakeRepoReads({ inProgress: { body: { workflow_runs: [aiRun(1), aiRun(2, "retro.yml")] } }, queued: { body: { workflow_runs: [pRun(300, "plan-next.yml", "queued")] } } });
  const dn = await readRepoDetailed(REPO, ENV, none.f);
  assert.equal(jobCalls(none.calls).length, 0);
  assert.equal(dn.view.aiJobsError, null);
  assert.equal(dn.complete, true);
  // 같은 id가 두 목록에 모두 오면 한 번
  resetRepoCacheForTest();
  const dup = fakeRepoReads({ inProgress: { body: { workflow_runs: [pRun(400)] } }, queued: { body: { workflow_runs: [pRun(400)] } }, jobs: { 400: jobsAt("Claude writes the next plan") } });
  const dd = await readRepoDetailed(REPO, ENV, dup.f);
  assert.equal(jobCalls(dup.calls).length, 1);
  assert.equal(dd.view.aiJobs?.length, 1);
});

test("readRepo: aiJobs 오류 문구 우선순위", async () => {
  const many = Array.from({ length: 11 }, (_, k) => pRun(500 + k));
  // 실행 하나 조회 실패가 잘림보다 앞
  resetRepoCacheForTest();
  const a = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: { body: { workflow_runs: many } }, jobs: { 500: { status: 502, body: {} } } }).f);
  assert.equal(a.view.aiJobsError, "GitHub 오류 502");
  // 목록 읽기 실패(2쪽)가 실행 하나 조회 실패보다 앞
  resetRepoCacheForTest();
  const b = await readRepoDetailed(REPO, ENV, fakeRepoReads({ inProgress: [{ body: { total_count: 101, workflow_runs: [...many.slice(0, 1), ...aiRuns(900, 99)] } }, { status: 503, body: {} }], jobs: { 500: { status: 502, body: {} } } }).f);
  assert.equal(b.view.aiJobsError, "GitHub 오류 503");
});

test("readRepo: 댓글 조회와 jobs 조회는 같은 동시 제한(4)을 나눠 쓴다", async () => {
  resetRepoCacheForTest();
  const ideas = Array.from({ length: 12 }, (_, k) => ({
    number: 700 + k, title: "[idea] 아이디어", body: "b", html_url: `https://github.com/${REPO}/issues/${700 + k}`, state: "open", labels: [], user: { login: "o" }, comments: 1,
  }));
  const g = fakeRepoReads({ inProgress: { body: { workflow_runs: Array.from({ length: 10 }, (_, k) => pRun(800 + k)) } } });
  let active = 0, peak = 0;
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === `/repos/${REPO}/issues` && u.searchParams.get("state") === "open" && !u.searchParams.has("labels")) return new Response(JSON.stringify(ideas), { status: 200 });
    const gated = /\/comments$/.test(u.pathname) || /\/jobs$/.test(u.pathname);
    if (!gated) return g.f(url, init);
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return /\/comments$/.test(u.pathname) ? new Response("[]", { status: 200 }) : g.f(url, init);
  }) as typeof fetch;
  await readRepoDetailed(REPO, ENV, f);
  assert.equal(peak, 4, "댓글·jobs를 합쳐 한 번에 4개까지");
});

test("readRepo: planner 실행 둘 다 실패하면 온 순서의 첫 오류를 쓴다(응답 순서와 무관)", async () => {
  const runs = [pRun(601), pRun(602, "plan-review.yml")];
  for (const [a, b, want] of [[502, 503, "GitHub 오류 502"], [503, 502, "GitHub 오류 503"]] as const) {
    resetRepoCacheForTest();
    const g = fakeRepoReads({ inProgress: { body: { workflow_runs: runs } }, jobs: { 601: { status: a, body: {} }, 602: { status: b, body: {} } } });
    // 첫째 실행의 응답을 둘째보다 늦게 보낸다.
    const f = (async (url: string | URL, init?: RequestInit) => {
      if (new URL(String(url)).pathname.endsWith("/runs/601/jobs")) await new Promise((r) => setTimeout(r, 30));
      return g.f(url, init);
    }) as typeof fetch;
    const d = await readRepoDetailed(REPO, ENV, f);
    assert.equal(d.view.aiJobsError, want, `${a}/${b}`);
    assert.equal(d.complete, false);
  }
});

test("readRepo: 변수 2쪽이 비었거나 variables가 없으면 1쪽만으로 기본값을 채우지 않는다", async () => {
  const filler = Array.from({ length: 100 }, (_, n) => ({ name: "OTHER_" + n, value: "x" }));
  const paged = (second: unknown, total?: number) => (async (url: string | URL) => {
    const u = new URL(String(url));
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.pathname === `/repos/${REPO}/actions/variables`) {
      return u.searchParams.get("page") === "1" ? json({ ...(total === undefined ? {} : { total_count: total }), variables: filler }) : json(second);
    }
    if (u.pathname.endsWith("/issues")) return json([]);
    if (u.pathname.endsWith("/actions/runs")) return json({ workflow_runs: [] });
    if (u.pathname === `/repos/${REPO}`) return json({});
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const cases: [string, unknown, number | undefined][] = [
    ["2쪽 빈 목록, total_count 150", { total_count: 150, variables: [] }, 150],
    ["2쪽 {}, total_count 없음", {}, undefined],
    ["2쪽 {}, total_count 150", {}, 150],
  ];
  for (const [name, second, total] of cases) {
    resetRepoCacheForTest();
    const d = await readRepoDetailed(REPO, ENV, paged(second, total));
    assert.equal(d.view.switches, null, name);
    assert.notEqual(d.view.switchesError, null, name);
    assert.equal(d.complete, false, name);
    assert.equal(d.view.plansError, null, name);
    assert.equal(d.view.ideasError, null, name);
  }
});

// ---------------------------------------------------------------- createIdea

test("createIdea: trims the title and POSTs exactly one '[idea] ' Issue", async () => {
  const g = fakeGitHub(issue());
  assert.deepEqual(await createIdea(REPO, "  상황판 채팅  ", "폰에서 바로\n물어보고 싶음", ENV, g.f), { ok: true, issue: 42, url: `https://github.com/${REPO}/issues/42` });
  assert.deepEqual(g.calls, [{ method: "POST", path: `/repos/${REPO}/issues`, body: { title: "[idea] 상황판 채팅", body: "폰에서 바로\n물어보고 싶음" } }]);
  const empty = fakeGitHub(issue());
  assert.equal((await createIdea(REPO, "x".repeat(80), undefined, ENV, empty.f)).ok, true, "80 chars and no body are fine");
  assert.deepEqual(empty.calls[0].body, { title: `[idea] ${"x".repeat(80)}`, body: "" });
  const full = fakeGitHub(issue());
  assert.equal((await createIdea(REPO, "t", "가".repeat(4000), ENV, full.f)).ok, true, "4000-char body");
});

test("createIdea: bad title/body → error with no GitHub request", async () => {
  for (const t of ["", "   ", "x".repeat(81), "두 줄\n제목", "캐리지\r리턴", 5, null, undefined]) {
    const g = fakeGitHub(issue());
    assert.deepEqual(await createIdea(REPO, t, "", ENV, g.f), { ok: false, error: "bad_title" }, JSON.stringify(t));
    assert.equal(g.calls.length, 0);
  }
  for (const b of ["가".repeat(4001), 7, { x: 1 }]) {
    const g = fakeGitHub(issue());
    assert.deepEqual(await createIdea(REPO, "제목", b, ENV, g.f), { ok: false, error: "bad_body" });
    assert.equal(g.calls.length, 0);
  }
});

test("createIdea: no write token → GitHubError 503 and no request; GitHub failure → GitHubError", async () => {
  const g = fakeGitHub(issue());
  await assert.rejects(createIdea(REPO, "제목", "", { GITHUB_TOKEN: "read-only-test-token" }, g.f), (e) => e instanceof GitHubError && e.status === 503);
  await assert.rejects(createIdea(REPO, "제목", "", {}, g.f), (e) => e instanceof GitHubError && e.status === 503);
  assert.equal(g.calls.length, 0);
  const bad = fakeGitHub(issue(), [], { issueStatus: 403 });
  await assert.rejects(createIdea(REPO, "제목", "", ENV, bad.f), (e) => e instanceof GitHubError && e.status === 403);
  assert.equal(bad.calls.length, 1, "no retry");
});

// ---------------------------------------------------------------- route.ts POST (auth + validation before any GitHub call)

// Compiled route.ts keeps the '@/...' alias; map it onto the test build root (.test-build/).
const buildRoot = path.resolve(__dirname, "../..");
type Resolve = (request: string, ...rest: unknown[]) => string;
const M = Module as unknown as { _resolveFilename: Resolve };
const origResolve = M._resolveFilename;
M._resolveFilename = function (request: string, ...rest: unknown[]) {
  return origResolve.call(this, request.startsWith("@/") ? path.join(buildRoot, request.slice(2)) : request, ...rest);
};

const ADMIN = "test-admin-token-for-route";
async function withRoute(env: Record<string, string | undefined>, i: PlanIssue, run: (post: (b: unknown, h?: Record<string, string>) => Promise<Response>, g: ReturnType<typeof fakeGitHub>) => Promise<void>, opts: FakeOpts = {}) {
  const keys = ["ORCH_REPOS", "ORCH_REGISTRY", "GITHUB_REPO", "ORCH_GITHUB_TOKEN", "GITHUB_READ_TOKEN", "GITHUB_TOKEN", "CONTROL_ADMIN_TOKEN", "CONTROL_READ_TOKEN", "ORCH_SELF_REPO", "ORCH_CLAUDE_TOKEN"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  const g = fakeGitHub(i, [], opts);
  resetRepoCacheForTest();
  resetCodexCacheForTest();
  try {
    for (const k of keys) delete process.env[k];
    for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
    globalThis.fetch = g.f;
    const { POST } = await import("../../app/api/orch/route");
    const post = (b: unknown, h: Record<string, string> = {}) =>
      POST(new Request("http://localhost/api/orch", { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(b) }));
    await run(post, g);
  } finally {
    globalThis.fetch = savedFetch;
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
}
const LIVE = { ORCH_REPOS: REPO, ORCH_REGISTRY: "off", ORCH_GITHUB_TOKEN: ENV.ORCH_GITHUB_TOKEN, CONTROL_ADMIN_TOKEN: ADMIN };
const approve = { action: "approve", repo: REPO, issue: 7, hash: H };

test("route POST approve: without a session or admin token → 401/403 and zero GitHub calls", async () => {
  await withRoute(LIVE, issue(), async (post, g) => {
    assert.equal((await post(approve)).status, 401);
    assert.equal((await post(approve, { "x-admin-token": "wrong-token-but-long-enough" })).status, 401);
    assert.equal((await post(approve, { cookie: "orch_session=forged" })).status, 401);
    assert.equal(g.calls.length, 0);
  });
});

test("route POST approve: validates repo/issue/hash (400), token (503), then approves or returns 409", async () => {
  const h = { "x-admin-token": ADMIN };
  await withRoute(LIVE, issue(), async (post, g) => {
    for (const b of [{ ...approve, repo: "x/y" }, { ...approve, issue: 0 }, { ...approve, issue: 1.5 }, { ...approve, issue: "7" }, { ...approve, hash: "abc" }, { ...approve, hash: "g123456789abcdef" }, { ...approve, hash: H + "0" }]) {
      assert.equal((await post(b, h)).status, 400, JSON.stringify(b));
    }
    assert.equal(g.calls.length, 0, "bad input never reaches GitHub");
    const ok = await post(approve, h);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, issue: 7 });
    assert.equal(g.labelPosts().length, 1);
    const changed = await post({ ...approve, hash: "0123456789abcdef" }, h);
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).error, "plan_changed");
    assert.equal(g.labelPosts().length, 1, "no second label POST");
  });
  await withRoute(LIVE, issue({ labels: [{ name: "orch:run" }] }), async (post, g) => {
    const r = await post(approve, h);
    assert.deepEqual([r.status, (await r.json()).error], [409, "not_pending"]);
    assert.equal(g.writes().length, 0);
  });
  await withRoute({ ...LIVE, ORCH_GITHUB_TOKEN: undefined, GITHUB_TOKEN: "read-only-test-token" }, issue(), async (post, g) => {
    const r = await post(approve, h);
    assert.deepEqual([r.status, (await r.json()).error], [503, "write_unconfigured"]);
    assert.equal(g.calls.length, 0);
  });
  await withRoute(LIVE, issue({ number: 8 }), async (post) => {
    const r = await post(approve, h); // Issue 7 → fake 404
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error, "github_error");
  });
});

test("route GET: RepoView.isSelf decided on the server (ORCH_SELF_REPO set → that repo; unset → SELF_REPO)", async () => {
  const OTHER = "o/second";
  const get = async () => {
    const { GET } = await import("../../app/api/orch/route");
    const r = await GET(new Request("http://localhost/api/orch", { headers: { "x-admin-token": ADMIN } }));
    assert.equal(r.status, 200);
    const j = (await r.json()) as { mode: string; repos: { repo: string; isSelf: boolean }[] };
    assert.equal(j.mode, "live");
    return Object.fromEntries(j.repos.map((v) => [v.repo, v.isSelf]));
  };
  const both = { ...LIVE, ORCH_REPOS: `${REPO},${OTHER}` };
  await withRoute({ ...both, ORCH_SELF_REPO: REPO }, issue(), async () => {
    assert.deepEqual(await get(), { [REPO]: true, [OTHER]: false });
  });
  await withRoute({ ...both, ORCH_SELF_REPO: ` ${OTHER} ` }, issue(), async () => {
    assert.deepEqual(await get(), { [REPO]: false, [OTHER]: true });
  });
  // 없음: SELF_REPO 상수(jonghee1998/ai-orchestrator)와 같은 저장소만 true
  await withRoute({ ...both, ORCH_REPOS: `${REPO},${SELF_REPO}` }, issue(), async () => {
    assert.deepEqual(await get(), { [REPO]: false, [SELF_REPO]: true });
  });
});

const idea = { action: "idea", repo: REPO, title: "상황판 채팅", body: "폰에서 바로 물어보고 싶음" };

test("route POST idea: no admin auth, read-role session or session without CSRF → 401/403 and zero GitHub calls", async () => {
  await withRoute({ ...LIVE, CONTROL_READ_TOKEN: "test-read-token-for-route" }, issue(), async (post, g) => {
    assert.equal((await post(idea)).status, 401);
    assert.equal((await post(idea, { "x-admin-token": "wrong-token-but-long-enough" })).status, 401);
    assert.equal((await post(idea, { "x-admin-token": "test-read-token-for-route" })).status, 401, "read token is not admin");
    assert.equal((await post(idea, { cookie: "orch_session=forged" })).status, 401);
    const admin = issueSession("admin", process.env, Date.now())!;
    const read = issueSession("read", process.env, Date.now())!;
    const same = { host: "localhost", origin: "http://localhost" };
    const ck = (s: typeof admin) => `${cookieName(process.env)}=${s.value}`;
    assert.equal((await post(idea, { ...same, cookie: ck(admin) })).status, 403, "no CSRF token");
    assert.equal((await post(idea, { ...same, cookie: ck(admin), "x-csrf-token": "wrong" })).status, 403);
    assert.equal((await post(idea, { ...same, cookie: ck(admin), origin: "https://evil.example", "x-csrf-token": csrfToken(admin.session, process.env) })).status, 403);
    assert.equal((await post(idea, { ...same, cookie: ck(read), "x-csrf-token": csrfToken(read.session, process.env) })).status, 403, "read role");
    assert.equal(g.calls.length, 0);
    const ok = await post(idea, { ...same, cookie: ck(admin), "x-csrf-token": csrfToken(admin.session, process.env) });
    assert.equal(ok.status, 200, "admin session + CSRF works");
    assert.equal(g.writes().length, 1);
  });
});

test("route POST idea: validates repo/title/body (400), token (503), then creates exactly one Issue", async () => {
  const h = { "x-admin-token": ADMIN };
  await withRoute(LIVE, issue(), async (post, g) => {
    for (const b of [{ ...idea, repo: "x/y" }, { ...idea, title: "" }, { ...idea, title: "  " }, { ...idea, title: "x".repeat(81) }, { ...idea, title: "두\n줄" }, { ...idea, title: 3 }, { ...idea, body: "가".repeat(4001) }, { ...idea, body: 1 }]) {
      assert.equal((await post(b, h)).status, 400, JSON.stringify(b).slice(0, 80));
    }
    assert.equal(g.calls.length, 0, "bad input never reaches GitHub");
    const ok = await post({ ...idea, title: "  상황판 채팅 " }, h);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, issue: 42, url: `https://github.com/${REPO}/issues/42` });
    assert.deepEqual(g.calls, [{ method: "POST", path: `/repos/${REPO}/issues`, body: { title: "[idea] 상황판 채팅", body: idea.body } }]);
    assert.equal((await post({ ...idea, body: "가".repeat(4000) }, h)).status, 200, "a 4000-char body fits the request limit");
    assert.equal((await post({ action: "approve", repo: REPO, issue: 7, hash: H, pad: "x".repeat(3000) }, h)).status, 413, "other actions keep the 2 KB limit");
  });
  await withRoute({ ...LIVE, ORCH_GITHUB_TOKEN: undefined, GITHUB_TOKEN: "read-only-test-token" }, issue(), async (post, g) => {
    const r = await post(idea, h);
    assert.deepEqual([r.status, (await r.json()).error], [503, "write_unconfigured"]);
    assert.equal(g.calls.length, 0);
  });
});

// ---------------------------------------------------------------- route.ts POST switch { scope: "all" }

const R2 = "o/second";
const R3 = "o/third";
const ALL3 = { ...LIVE, ORCH_REPOS: `${REPO},${R2},${R3}`, CONTROL_READ_TOKEN: "test-read-token-for-route" };
const allOff = { key: "codex", value: false, scope: "all" };
const patches = (g: ReturnType<typeof fakeGitHub>) => g.calls.filter((c) => c.method === "PATCH").map((c) => c.path);

test("route POST scope all: admin cookie + CSRF → every repo PATCHed and woken, ok true", async () => {
  await withRoute(ALL3, issue(), async (post, g) => {
    const admin = issueSession("admin", process.env, Date.now())!;
    const h = { host: "localhost", origin: "http://localhost", cookie: `${cookieName(process.env)}=${admin.value}`, "x-csrf-token": csrfToken(admin.session, process.env) };
    const r = await post(allOff, h);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, results: [REPO, R2, R3].map((repo) => ({ repo, saved: true, woke: true })) });
    assert.deepEqual(patches(g), [REPO, R2, R3].map((x) => `/repos/${x}/actions/variables/ORCH_CODEX`));
    assert.ok(g.calls.filter((c) => c.method === "PATCH").every((c) => JSON.stringify(c.body) === JSON.stringify({ name: "ORCH_CODEX", value: "off" })));
    assert.equal(g.calls.filter((c) => c.method === "POST" && c.path.endsWith("/orchestrator.yml/dispatches")).length, 3);
  });
});

test("route POST scope all: read session, missing/wrong CSRF, no auth, bad input, no write token → zero GitHub calls", async () => {
  await withRoute(ALL3, issue(), async (post, g) => {
    const admin = issueSession("admin", process.env, Date.now())!;
    const read = issueSession("read", process.env, Date.now())!;
    const same = { host: "localhost", origin: "http://localhost" };
    const ck = (s: typeof admin) => `${cookieName(process.env)}=${s.value}`;
    assert.equal((await post(allOff)).status, 401);
    assert.equal((await post(allOff, { "x-admin-token": "test-read-token-for-route" })).status, 401, "read token is not admin");
    assert.equal((await post(allOff, { ...same, cookie: ck(admin) })).status, 403, "no CSRF token");
    assert.equal((await post(allOff, { ...same, cookie: ck(admin), "x-csrf-token": "wrong" })).status, 403);
    assert.equal((await post(allOff, { ...same, cookie: ck(read), "x-csrf-token": csrfToken(read.session, process.env) })).status, 403, "read role");
    const h = { ...same, cookie: ck(admin), "x-csrf-token": csrfToken(admin.session, process.env) };
    for (const b of [{ ...allOff, key: "gpt" }, { ...allOff, value: "off" }, { key: "window", value: "08:00-24:00", scope: "all" }, { ...allOff, scope: "every" }, { ...allOff, scope: true }]) {
      assert.equal((await post(b, h)).status, 400, JSON.stringify(b));
    }
    assert.equal(g.calls.length, 0);
  });
  await withRoute({ ...ALL3, ORCH_GITHUB_TOKEN: undefined, GITHUB_TOKEN: "read-only-test-token" }, issue(), async (post, g) => {
    const r = await post(allOff, { "x-admin-token": ADMIN });
    assert.deepEqual([r.status, (await r.json()).error], [503, "write_unconfigured"]);
    assert.equal(g.calls.length, 0);
  });
});

test("route POST scope all: one repo fails to save → the rest continue; wake failure reported as woke false", async () => {
  await withRoute(ALL3, issue(), async (post, g) => {
    const r = await post({ key: "fable", value: false, scope: "all" }, { "x-admin-token": ADMIN });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {
      ok: false,
      results: [
        { repo: REPO, saved: false, woke: false, error: "권한 없음 또는 저장소 없음" },
        { repo: R2, saved: true, woke: true },
        { repo: R3, saved: true, woke: false },
      ],
    });
    assert.deepEqual(patches(g), [REPO, R2, R3].map((x) => `/repos/${x}/actions/variables/ORCH_FABLE`), "continued after the failing repo");
    assert.ok(!g.calls.some((c) => c.method === "POST" && c.path === `/repos/${REPO}/actions/workflows/orchestrator.yml/dispatches`), "no wake for an unsaved repo");
  }, { saveFail: { [REPO]: 403 }, wakeFail: [R3] });
});

test("route POST scope all: no configured repos → 200 ok false, results []", async () => {
  await withRoute({ ...LIVE, ORCH_REPOS: undefined }, issue(), async (post, g) => {
    const r = await post(allOff, { "x-admin-token": ADMIN });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: false, results: [] });
    assert.equal(g.calls.length, 0);
  });
});

test("route POST single repo { repo, key, value }: same response contract as before", async () => {
  await withRoute(ALL3, issue(), async (post, g) => {
    const r = await post({ repo: R2, key: "paused", value: true }, { "x-admin-token": ADMIN });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, name: "ORCH_PAUSED", value: "on", woke: true });
    assert.deepEqual(patches(g), [`/repos/${R2}/actions/variables/ORCH_PAUSED`], "only that repo");
    assert.equal((await post({ repo: "x/y", key: "paused", value: true }, { "x-admin-token": ADMIN })).status, 400);
    assert.equal((await post({ repo: R2, key: "paused", value: "on" }, { "x-admin-token": ADMIN })).status, 400);
    assert.equal(patches(g).length, 1);
  });
  await withRoute(ALL3, issue(), async (post) => {
    const r = await post({ repo: REPO, key: "codex", value: false }, { "x-admin-token": ADMIN });
    assert.deepEqual([r.status, (await r.json()).error], [502, "github_error"]);
  }, { saveFail: { [REPO]: 500 } });
  await withRoute({ ...ALL3, ORCH_GITHUB_TOKEN: undefined, GITHUB_TOKEN: "read-only-test-token" }, issue(), async (post, g) => {
    const r = await post({ repo: REPO, key: "codex", value: false }, { "x-admin-token": ADMIN });
    assert.deepEqual([r.status, (await r.json()).error], [503, "write_unconfigured"]);
    assert.equal(g.calls.length, 0);
  });
});

// ---------------------------------------------------------------- route.ts POST { action: "refresh-usage" } (지금 확인)

const refreshUsage = { action: "refresh-usage" };
// Same fixture shape as codexLive.test.ts, but relative to the real clock (route.ts reads Date.now()).
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: Record<string, unknown>) => `h.${b64(payload)}.s`;
const ACCOUNT = { "https://api.openai.com/auth": { chatgpt_account_id: "acct-test" } };
const codexLogin = (): string => {
  const now = Date.now();
  const a: CodexAuth = { v: 1, idToken: jwt(ACCOUNT), accessToken: jwt({ exp: Math.floor(now / 1000) + 86400, ...ACCOUNT }), refreshToken: "test-rt", accountId: "acct-test", lastRefresh: new Date(now - 3600_000).toISOString() };
  return seal(a, { CONTROL_ADMIN_TOKEN: ADMIN });
};
const WHAM = { rate_limit: { allowed: true, primary_window: { used_percent: 23, reset_at: Math.floor(Date.now() / 1000) + 3600 }, secondary_window: { used_percent: 61, reset_at: Math.floor(Date.now() / 1000) + 86400 } } };
/** Actions all 'unavailable' after a real dispatch attempt: runs list succeeds empty, dispatches POST fails. */
const ACTIONS_FAIL: FakeOpts = { usageRuns: true, usageDispatchStatus: 500 };
const dispatches = (g: ReturnType<typeof fakeGitHub>) => g.calls.filter((c) => c.method === "POST" && c.path.endsWith("/actions/workflows/usage.yml/dispatches"));
const nonGitHubOrWrites = (g: ReturnType<typeof fakeGitHub>) => g.calls.filter((c) => c.method !== "GET" || c.path.includes("wham") || c.path.includes("oauth"));
type RefreshBody = { ok?: boolean; error?: string; reason?: string; results?: { repo: string; result: string }[]; codexLive?: { ok: boolean } | null; claudeLive?: unknown };

async function withRefresh(env: Record<string, string | undefined>, run: Parameters<typeof withRoute>[2], opts: FakeOpts = {}) {
  resetCodexCacheForTest();
  try { await withRoute(env, issue(), run, opts); } finally { resetCodexCacheForTest(); }
}

test("route POST refresh-usage: only Codex live succeeds (no Claude, every usage.yml dispatch fails) → 200 ok true", async () => {
  await withRefresh(ALL3, async (post, g) => {
    const r = await post(refreshUsage, { "x-admin-token": ADMIN });
    assert.equal(r.status, 200);
    const j = (await r.json()) as RefreshBody;
    assert.equal(j.ok, true);
    assert.equal(j.codexLive?.ok, true);
    assert.equal(j.claudeLive, null, "ORCH_CLAUDE_TOKEN is not set");
    assert.deepEqual(j.results, [REPO, R2, R3].map((repo) => ({ repo, result: "unavailable" })));
    assert.ok(j.results!.every((x) => x.result === "unavailable"));
    assert.equal(dispatches(g).length, 3, "a dispatch was really attempted in every configured repo");
    assert.equal(g.calls.filter((c) => c.path.endsWith("/usage.yml/runs?per_page=1")).length, 3);
    assert.equal(g.calls.filter((c) => c.path === "/backend-api/wham/usage").length, 1, "one live Codex read, reused for ok");
  }, { ...ACTIONS_FAIL, codexAuth: codexLogin(), wham: { status: 200, body: WHAM } });
});

test("route POST refresh-usage: same Actions failure, no Claude, Codex live fails → 200 ok false", async () => {
  // (a) never logged in: CODEX_LIVE_AUTH missing
  await withRefresh(ALL3, async (post, g) => {
    const r = await post(refreshUsage, { "x-admin-token": ADMIN });
    assert.equal(r.status, 200);
    const j = (await r.json()) as RefreshBody;
    assert.equal(j.ok, false);
    assert.equal(j.codexLive?.ok, false);
    assert.ok(j.results!.length === 3 && j.results!.every((x) => x.result === "unavailable"));
    assert.equal(dispatches(g).length, 3);
  }, ACTIONS_FAIL);
  // (b) logged in but wham/usage fails
  await withRefresh(ALL3, async (post, g) => {
    const r = await post(refreshUsage, { "x-admin-token": ADMIN });
    assert.equal(r.status, 200);
    const j = (await r.json()) as RefreshBody;
    assert.equal(j.ok, false);
    assert.equal(j.codexLive?.ok, false);
    assert.ok(j.results!.length === 3 && j.results!.every((x) => x.result === "unavailable"));
    assert.equal(dispatches(g).length, 3);
  }, { ...ACTIONS_FAIL, codexAuth: codexLogin(), wham: { status: 500 } });
});

test("route POST refresh-usage: no credentials → 401, admin session without CSRF → 403 reason csrf, zero fetch calls", async () => {
  await withRefresh(ALL3, async (post, g) => {
    assert.equal((await post(refreshUsage)).status, 401);
    const admin = issueSession("admin", process.env, Date.now())!;
    const r = await post(refreshUsage, { host: "localhost", origin: "http://localhost", cookie: `${cookieName(process.env)}=${admin.value}` });
    assert.equal(r.status, 403);
    assert.equal(((await r.json()) as RefreshBody).reason, "csrf");
    assert.equal(g.calls.length, 0);
  }, { ...ACTIONS_FAIL, codexAuth: codexLogin(), wham: { status: 200, body: WHAM } });
});

test("route POST refresh-usage: no write token and no Claude → 503 write_unconfigured, no OpenAI/GitHub write calls", async () => {
  await withRefresh({ ...ALL3, ORCH_GITHUB_TOKEN: undefined, GITHUB_TOKEN: "test-read-only-token" }, async (post, g) => {
    const r = await post(refreshUsage, { "x-admin-token": ADMIN });
    assert.equal(r.status, 503);
    assert.equal(((await r.json()) as RefreshBody).error, "write_unconfigured");
    assert.equal(nonGitHubOrWrites(g).length, 0);
    assert.equal(dispatches(g).length, 0);
  }, { ...ACTIONS_FAIL, codexAuth: codexLogin(), wham: { status: 200, body: WHAM } });
});

// ---------------------------------------------------------------- repository variables: every page

test("readRepo: switches read across variable pages; a failing page → switches null → mergedSwitches.value null", async () => {
  const filler = Array.from({ length: 100 }, (_, n) => ({ name: `OTHER_${n}`, value: "x" }));
  const second = [{ name: "ORCH_CODEX", value: "off" }, { name: "ORCH_WINDOW", value: "08:00-24:00" }];
  const calls: string[] = [];
  const fakeVars = (page2Status: number, total: number | undefined = 102) => (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
    if ((init?.method ?? "GET") !== "GET") return json(500, {});
    if (u.pathname === `/repos/${REPO}/actions/variables`) {
      calls.push(u.search);
      const page = u.searchParams.get("page");
      if (page === "1") return json(200, { total_count: total, variables: filler });
      if (page === "2") return json(page2Status, page2Status === 200 ? { total_count: total, variables: second } : { message: "no" });
      return json(200, { total_count: total, variables: [] });
    }
    if (u.pathname.endsWith("/issues")) return json(200, []);
    return json(404, {});
  }) as typeof fetch;
  const ok = await readRepo(REPO, { ...ENV, ORCH_SELF_REPO: REPO }, fakeVars(200));
  assert.deepEqual(ok.switches, { sonnet: true, opus: true, fable: true, codex: false, paused: false, auto: false, codexDev: true });
  assert.deepEqual(calls, ["?per_page=100&page=1", "?per_page=100&page=2"], "stops at total_count");
  assert.deepEqual(mergedSwitches([ok]).value, ok.switches);
  const noTotal = await readRepo(REPO, ENV, fakeVars(200, undefined));
  assert.equal(noTotal.switches?.codex, false, "without total_count a short page ends the listing");
  const bad = await readRepo(REPO, { ...ENV, ORCH_SELF_REPO: REPO }, fakeVars(500));
  assert.equal(bad.switches, null, "never defaults from a partial list");
  assert.ok(bad.switchesError);
  assert.equal(mergedSwitches([bad, { ...ok, repo: "o/other", isSelf: false }]).value, null);
});

// ---------------------------------------------------------------- changes not deployed yet

test("readRepo: deployPending = first-parent commits since prod-deployed (deploy.yml 기준); no tag / error → null; no pendingPrs field", async () => {
  // 가짜 40자리 sha. OUT* 은 compare 집합 밖(이미 배포된 쪽) 커밋.
  const h = (n: number) => n.toString(16).padStart(40, "0");
  const OUT = h(0xfff0), OUT2 = h(0xfff1);
  const c = (n: number, ...parents: string[]) => ({ sha: h(n), parents: parents.map((s) => ({ sha: s })) });
  // 직접 커밋 D → squash 커밋 S → 머지 커밋 M(두 번째 부모 B2, 그 안쪽 B1 도 함께 들어 있음)
  const commits = [
    { ...c(1, OUT), commit: { message: "직접 커밋" } },
    { ...c(11, OUT), commit: { message: "브랜치 커밋 1" } },
    { ...c(12, h(11)), commit: { message: "브랜치 커밋 2" } },
    { ...c(2, h(1)), commit: { message: "[run #10] Step 1: 무언가 (#11)" } },
    { ...c(3, h(2), h(12)), commit: { message: "Merge pull request #12 from o/orch/run-10" } },
  ];
  const fakeRepo = (compare: { status: number; body?: unknown }) => (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b ?? {}), { status: s });
    if ((init?.method ?? "GET") !== "GET") return json(500, {});
    if (u.pathname === `/repos/${REPO}/compare/prod-deployed...main`) return json(compare.status, compare.body);
    if (u.pathname.endsWith("/actions/variables")) return json(200, { variables: [] });
    if (u.pathname.endsWith("/issues")) return json(200, []);
    return json(404, {});
  }) as typeof fetch;
  const read = (body: unknown) => readRepo(REPO, ENV, fakeRepo({ status: 200, body }));
  const ok = await read({ commits });
  assert.equal(ok.deployPending, 3);
  assert.equal(ok.deployMode, "batch");
  assert.ok(!("pendingPrs" in ok));
  const none = await read({ commits: [] });
  assert.equal(none.deployPending, 0);
  assert.equal(none.deployMode, "batch");
  const noTag = await readRepo(REPO, ENV, fakeRepo({ status: 404, body: { message: "Not Found" } }));
  assert.equal(noTag.deployPending, null);
  assert.equal(noTag.deployMode, "direct");
  const err = await readRepo(REPO, ENV, fakeRepo({ status: 500 }));
  assert.equal(err.deployPending, null);
  assert.equal(err.deployMode, "unknown");
  const noList = await read({ status: "identical" });
  assert.equal(noList.deployPending, null);
  assert.equal(noList.deployMode, "unknown");

  // 250개가 한 줄로 이어진 체인(맨 끝 커밋의 부모는 집합 밖)
  const chain = Array.from({ length: 250 }, (_, i) => c(i + 1, i === 0 ? OUT : h(i)));
  const unknown: [string, unknown][] = [
    ["total_commits > commits.length", { total_commits: 6, commits }],
    ["total_commits 1, empty commits", { total_commits: 1, commits: [] }],
    ["250 without total_commits", { commits: chain }],
    ["element without sha", { commits: [...commits, { parents: [{ sha: h(3) }] }] }],
    ["null element", { commits: [...commits, null] }],
    ["head parents missing", { commits: [...commits.slice(0, 4), { sha: h(3) }] }],
    ["parent without sha", { commits: [{ sha: h(1), parents: [{}] }] }],
    ["duplicate sha", { commits: [...commits, c(3, h(2), h(12))] }],
    ["two heads", { commits: [c(1, OUT), c(2, OUT2)] }],
  ];
  for (const [name, body] of unknown) {
    const v = await read(body);
    assert.equal(v.deployPending, null, name);
    assert.equal(v.deployMode, "unknown", name);
  }

  const full = await read({ total_commits: 250, commits: chain });
  assert.equal(full.deployPending, 250);
  assert.equal(full.deployMode, "batch");
  // 별도 루트 이력 병합: M(parents [X, B2]), X(부모는 집합 밖), B2(parents [B1]), B1(parents [] 루트)
  const rootMerge = await read({ commits: [c(0xa, h(0xc), h(0xb2)), c(0xc, OUT), c(0xb2, h(0xb1)), c(0xb1)] });
  assert.equal(rootMerge.deployPending, 2);
  assert.equal(rootMerge.deployMode, "batch");
  // main 쪽 경로가 루트에서 끝남: Y(parents [R]), R(parents [])
  const rootEnd = await read({ commits: [c(0xe, h(0xf)), c(0xf)] });
  assert.equal(rootEnd.deployPending, 2);
  assert.equal(rootEnd.deployMode, "batch");
});

test("readRepo app: ORCH_APP_URLS beats roadmap.json app; missing there → roadmap app; own repo (isSelf) → null", async () => {
  const roadmapApp = { label: "로드맵앱", url: "https://roadmap.example.invalid/" };
  const fakeRepo = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b ?? {}), { status: s });
    if ((init?.method ?? "GET") !== "GET") return json(500, {});
    if (u.pathname.endsWith("/contents/docs/roadmap.json")) {
      return json(200, { encoding: "base64", content: Buffer.from(JSON.stringify({ setup: [], app: roadmapApp })).toString("base64") });
    }
    if (u.pathname.endsWith("/actions/variables")) return json(200, { variables: [] });
    if (u.pathname.endsWith("/issues")) return json(200, []);
    return json(404, {});
  }) as typeof fetch;
  const fromEnv = await readRepo(REPO, { ...ENV, ORCH_SELF_REPO: "o/self", ORCH_APP_URLS: `${REPO}=환경앱|https://app.example.invalid/r` }, fakeRepo);
  assert.deepEqual(fromEnv.app, { label: "환경앱", url: "https://app.example.invalid/r" });
  assert.deepEqual(fromEnv.roadmap!.app, roadmapApp);
  const fallback = await readRepo(REPO, { ...ENV, ORCH_SELF_REPO: "o/self", ORCH_APP_URLS: "o/other=https://app.example.invalid/x" }, fakeRepo);
  assert.deepEqual(fallback.app, roadmapApp);
  const noVar = await readRepo(REPO, { ...ENV, ORCH_SELF_REPO: "o/self" }, fakeRepo);
  assert.deepEqual(noVar.app, roadmapApp);
  const self = await readRepo(REPO, { ...ENV, ORCH_SELF_REPO: REPO, ORCH_APP_URLS: `${REPO}=https://app.example.invalid/self` }, fakeRepo);
  assert.equal(self.isSelf, true);
  assert.equal(self.app, null);
});

test("readRepo app: roadmap.json app beats repo Website; Website read failure leaves app null and other fields intact", async () => {
  const roadmapApp = { label: "로드맵앱", url: "https://roadmap.example.invalid/" };
  const home = "https://web.example.invalid";
  const mk = (roadmap: { status: number; body?: unknown }, repoRes: { status: number; body?: unknown }) =>
    (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const json = (s: number, b: unknown) => new Response(JSON.stringify(b ?? {}), { status: s });
      if ((init?.method ?? "GET") !== "GET") return json(500, {});
      if (u.pathname.endsWith("/contents/docs/roadmap.json")) return json(roadmap.status, roadmap.body);
      if (u.pathname === `/repos/${REPO}`) return json(repoRes.status, repoRes.body);
      if (u.pathname.endsWith("/actions/variables")) return json(200, { variables: [] });
      if (u.pathname.endsWith("/issues")) return json(200, []);
      return json(404, {});
    }) as typeof fetch;
  const b64 = (r: unknown) => ({ status: 200, body: { encoding: "base64", content: Buffer.from(JSON.stringify(r)).toString("base64") } });
  const env = { ...ENV, ORCH_SELF_REPO: "o/self" };

  // (a) roadmap app beats Website
  const a = await readRepo(REPO, env, mk(b64({ setup: [], app: roadmapApp }), { status: 200, body: { homepage: home } }));
  assert.deepEqual(a.app, roadmapApp);
  // (b) no roadmap.json → Website
  const b = await readRepo(REPO, env, mk({ status: 404 }, { status: 200, body: { homepage: home } }));
  assert.deepEqual(b.app, { label: null, url: home });
  assert.equal(b.roadmapError, null);
  // (c) Website read failure: app null, roadmap result untouched
  const c = await readRepo(REPO, env, mk(b64({ setup: [] }), { status: 500 }));
  assert.equal(c.app, null);
  assert.notEqual(c.roadmap, null);
  assert.equal(c.roadmapError, null);
  // (d) ORCH_APP_URLS beats both
  const d = await readRepo(REPO, { ...env, ORCH_APP_URLS: `${REPO}=https://app.example.invalid/r` }, mk(b64({ setup: [], app: roadmapApp }), { status: 200, body: { homepage: home } }));
  assert.equal(d.app?.url, "https://app.example.invalid/r");
});

// ---------------------------------------------------------------- docs/architecture.json (readArchitecture + GET /api/architecture)

const ARCH = { version: 1, purpose: "예시 목적", sections: [{ no: "01", kicker: "개요", title: "한눈에", blocks: [{ type: "text", lines: ["문장"] }] }] };
const BIG_ARCH = JSON.stringify({ ...ARCH, pad: "a".repeat(ARCH_MAX_BYTES) });
const archFile = (text: string, extra: Record<string, unknown> = {}) => ({
  status: 200,
  // GitHub wraps base64 content every 60 chars.
  body: { size: Buffer.byteLength(text), encoding: "base64", content: Buffer.from(text).toString("base64").replace(/(.{60})/g, "$1\n"), ...extra },
});
const archFake = (file: { status: number; body?: unknown }) => fakeGitHub(issue(), [], { architecture: { [REPO]: file } }).f;

test("readArchitecture: file → parsed; 404 → null; malformed / no content → ArchitectureFormatError; 500 → GitHubError", async () => {
  const ok = fakeGitHub(issue(), [], { architecture: { [REPO]: archFile(JSON.stringify(ARCH)) } });
  assert.deepEqual(await readArchitecture(REPO, ENV, ok.f), ARCH);
  assert.deepEqual(ok.calls.map((c) => `${c.method} ${c.path}`), [`GET /repos/${REPO}/contents/docs/architecture.json`]);
  assert.equal(await readArchitecture(REPO, ENV, fakeGitHub(issue()).f), null, "404 = no file");
  for (const file of [archFile("not json"), archFile(JSON.stringify({ version: 1, sections: [] })), archFile("{}", { content: undefined }), archFile("{}", { encoding: "none" })]) {
    await assert.rejects(readArchitecture(REPO, ENV, archFake(file)), (e) => e instanceof ArchitectureFormatError && !/크기/.test(e.message));
  }
  await assert.rejects(readArchitecture(REPO, ENV, archFake({ status: 500 })), (e) => e instanceof GitHubError && e.status === 500);
});

test("readArchitecture: over 65,536 bytes rejected by size metadata or by base64 length (before decoding)", async () => {
  const tooBig = (file: { status: number; body: unknown }) =>
    assert.rejects(readArchitecture(REPO, ENV, archFake(file)), (e) => e instanceof ArchitectureFormatError && /크기 초과/.test(e.message));
  await tooBig(archFile(JSON.stringify(ARCH), { size: ARCH_MAX_BYTES + 1 }));
  await tooBig(archFile(BIG_ARCH, { size: undefined }));
  await tooBig(archFile(BIG_ARCH, { size: 10 }));
});

const READ = "test-read-token-for-route";
const ARCH_ENV = { ...LIVE, ORCH_REPOS: `${REPO},${R2},${R3}`, CONTROL_READ_TOKEN: READ };
type ArchJson = { repos: { repo: string; architecture: unknown; error: string | null }[] };
async function getArch(h: Record<string, string> = { "x-admin-token": READ }) {
  const { GET } = await import("../../app/api/architecture/route");
  return GET(new Request("http://localhost/api/architecture", { headers: h }));
}

test("route GET /api/architecture: needs read auth; responses are no-store", async () => {
  await withRoute(ARCH_ENV, issue(), async (_post, g) => {
    for (const h of [{}, { "x-admin-token": "wrong-token-but-long-enough" }, { cookie: "orch_session=forged" }] as Record<string, string>[]) {
      const r = await getArch(h);
      assert.equal(r.status, 401, JSON.stringify(h));
      assert.equal(r.headers.get("cache-control"), "no-store");
    }
    assert.equal(g.calls.length, 0, "no GitHub call without auth");
    const ok = await getArch();
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    assert.equal(g.writes().length, 0, "read only");
  });
});

test("route GET /api/architecture: own repo (ORCH_SELF_REPO) skipped; one repo's 500 does not hide others; >64KB rejected", async () => {
  const opts: FakeOpts = { architecture: { [REPO]: archFile(JSON.stringify(ARCH)), [R2]: { status: 500 }, [R3]: archFile(BIG_ARCH) } };
  await withRoute({ ...ARCH_ENV, ORCH_REPOS: `${REPO},${R2},o/self,${R3}`, ORCH_SELF_REPO: " o/self " }, issue(), async (_post, g) => {
    const r = await getArch();
    assert.equal(r.status, 200);
    const j = (await r.json()) as ArchJson;
    assert.deepEqual(j.repos.map((x) => x.repo), [REPO, R2, R3], "own repo is not in the list");
    assert.deepEqual(j.repos[0], { repo: REPO, architecture: ARCH, error: null });
    assert.deepEqual(j.repos[1], { repo: R2, architecture: null, error: "GitHub 오류 500" });
    assert.equal(j.repos[2].architecture, null);
    assert.match(j.repos[2].error ?? "", /크기 초과/);
    assert.ok(!g.calls.some((c) => c.path.startsWith("/repos/o/self/")), "own repo's file is never read");
  }, opts);
  // ORCH_SELF_REPO unset → SELF_REPO is the own repo; a repo without the file → architecture null, error null.
  await withRoute({ ...ARCH_ENV, ORCH_REPOS: `${SELF_REPO},${R2}` }, issue(), async (_post, g) => {
    const j = (await (await getArch()).json()) as ArchJson;
    assert.deepEqual(j.repos, [{ repo: R2, architecture: null, error: null }]);
    assert.ok(!g.calls.some((c) => c.path.startsWith(`/repos/${SELF_REPO}/`)));
  });
});

test("route GET /api/architecture: no read token → every repo gets an error and GitHub is not called", async () => {
  await withRoute({ ...ARCH_ENV, ORCH_GITHUB_TOKEN: undefined }, issue(), async (_post, g) => {
    const j = (await (await getArch()).json()) as ArchJson;
    assert.deepEqual(j.repos.map((x) => [x.repo, x.architecture, Boolean(x.error)]), [[REPO, null, true], [R2, null, true], [R3, null, true]]);
    assert.equal(g.calls.length, 0);
  });
});

// ---------------------------------------------------------------- readRepo aiJobs: 한 상태 요청이 실패해도 나머지는 남는다

test("readRepo aiJobs: partial failure keeps the other status, both fail → [], dedupe by url", async () => {
  type Run = { path: string; status: string; display_title?: string; html_url?: string };
  const run = (file: string, status: string, display_title: string, html_url?: string): Run => ({ path: `.github/workflows/${file}`, status, display_title, ...(html_url ? { html_url } : {}) });
  type Side = { status: number; runs?: Run[] };
  const fake = (inProgress: Side, queued: Side) => (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
    if ((init?.method ?? "GET") !== "GET") return json(500, {});
    if (u.pathname === `/repos/${REPO}/actions/runs` && u.searchParams.has("status")) {
      const side = u.searchParams.get("status") === "in_progress" ? inProgress : queued;
      return side.status === 200 ? json(200, { workflow_runs: side.runs ?? [] }) : json(side.status, { message: "err" });
    }
    if (u.pathname.endsWith("/actions/variables")) return json(200, { variables: [] });
    if (u.pathname.endsWith("/issues")) return json(200, []);
    return json(404, {});
  }) as typeof fetch;
  const U = "https://github.example.invalid/runs/1";

  const a = await readRepo(REPO, ENV, fake({ status: 200, runs: [run("lab-fable.yml", "in_progress", "x", U)] }, { status: 500 }));
  assert.equal(a.aiJobs?.length, 1);
  assert.equal(a.aiJobs?.[0].workflow, "lab-fable.yml");

  const b = await readRepo(REPO, ENV, fake({ status: 500 }, { status: 200, runs: [run("brief.yml", "queued", "x", U)] }));
  assert.equal(b.aiJobs?.length, 1);
  assert.equal(b.aiJobs?.[0].agent, "opus");

  const c = await readRepo(REPO, ENV, fake({ status: 500 }, { status: 500 }));
  assert.deepEqual(c.aiJobs, []);

  const d = await readRepo(REPO, ENV, fake(
    { status: 200, runs: [run("lab-idea.yml", "in_progress", "진행 쪽", U)] },
    { status: 200, runs: [run("lab-idea.yml", "queued", "대기 쪽", U)] },
  ));
  assert.equal(d.aiJobs?.length, 1);
  assert.equal(d.aiJobs?.[0].title, "진행 쪽");

  const e = await readRepo(REPO, ENV, fake({ status: 200, runs: [run("lab-forecast.yml", "in_progress", "x", U)] }, { status: 200, runs: [] }));
  assert.deepEqual(e.aiJobs, []);

  const f = await readRepo(REPO, ENV, fake(
    { status: 200, runs: [run("brief.yml", "in_progress", "빈 진행")] },
    { status: 200, runs: [run("brief.yml", "queued", "빈 대기")] },
  ));
  assert.equal(f.aiJobs?.length, 2);
  assert.deepEqual(f.aiJobs?.map((j) => j.url), ["", ""]);
  assert.deepEqual(f.aiJobs?.map((j) => j.title), ["빈 진행", "빈 대기"]);
});

test("readRepo: card link falls back to the repo Website (homepage); ORCH_APP_URLS still wins; self repo gets none", async () => {
  const fake = (homepage: unknown) => (async (url: string | URL) => {
    const u = new URL(String(url));
    if (u.pathname === "/repos/o/web") return new Response(JSON.stringify({ homepage }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const env = { ORCH_GITHUB_TOKEN: "test-token" };
  assert.deepEqual((await readRepo("o/web", env, fake("https://web.example.invalid"))).app, { label: null, url: "https://web.example.invalid" });
  assert.equal((await readRepo("o/web", env, fake("http://web.example.invalid"))).app, null);
  assert.equal((await readRepo("o/web", env, fake(""))).app, null);
  const viaEnv = await readRepo("o/web", { ...env, ORCH_APP_URLS: "o/web=앱|https://env.example.invalid" }, fake("https://web.example.invalid"));
  assert.equal(viaEnv.app?.url, "https://env.example.invalid");
  assert.equal((await readRepo("o/web", { ...env, ORCH_SELF_REPO: "o/web" }, fake("https://web.example.invalid"))).app, null);
});

/** Fake repo for comment-reduction tests: plan/idea Issues with given comments counts; comments answered after a delay. */
function commentsRepo(plans: Record<string, unknown>[], ideas: Record<string, unknown>[], opts: { failNumber?: number } = {}) {
  const urls: string[] = [];
  let inflight = 0, maxInflight = 0;
  const f = (async (url: string | URL) => {
    const u = new URL(String(url));
    const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    const m = /^\/repos\/o\/r\/issues\/(\d+)\/comments$/.exec(u.pathname);
    if (m) {
      urls.push(u.pathname);
      inflight++; maxInflight = Math.max(maxInflight, inflight);
      await new Promise((r) => setTimeout(r, 15));
      inflight--;
      return Number(m[1]) === opts.failNumber ? json(500, { message: "x" }) : json(200, []);
    }
    if (u.pathname === "/repos/o/r/issues") {
      return json(200, u.searchParams.get("state") === "all" ? ideas : plans);
    }
    return json(404, { message: "Not Found" });
  }) as typeof fetch;
  return { f, urls, max: () => maxInflight };
}
const planIss = (n: number, extra: Record<string, unknown> = {}) => ({ ...issue({ number: n }), ...extra });
const ideaIss = (n: number, extra: Record<string, unknown> = {}) => ({ number: n, title: "[idea] 아이디어 " + n, body: "내용", state: "open", user: { login: "o" }, ...extra });

test("readRepo: comments 0 → no comments request; 2 or missing → one request each (plans and ideas)", async () => {
  const g = commentsRepo(
    [planIss(1, { comments: 0 }), planIss(2, { comments: 2 }), planIss(3)],
    [ideaIss(11, { comments: 0 }), ideaIss(12, { comments: 2 }), ideaIss(13)],
  );
  const r = await readRepo(REPO, ENV, g.f);
  const hits = (n: number) => g.urls.filter((p) => p === `/repos/o/r/issues/${n}/comments`).length;
  assert.deepEqual([1, 2, 3, 11, 12, 13].map(hits), [0, 1, 1, 0, 1, 1]);
  assert.equal(r.plansError, null);
  assert.equal(r.ideasError, null);
});

test("readRepo: comment requests run at most 4 at a time per read (plans 5 + ideas 15) and reach 4", async () => {
  const plans = [1, 2, 3, 4, 5].map((n) => planIss(n, { comments: 1 }));
  const ideas = Array.from({ length: 15 }, (_, k) => ideaIss(100 + k, { comments: 1 }));
  const g = commentsRepo(plans, ideas);
  const r = await readRepo(REPO, ENV, g.f);
  assert.equal(g.urls.length, 20);
  assert.equal(g.max(), 4);
  assert.deepEqual(r.ideas.map((i) => i.number), ideas.map((i) => i.number), "candidate order kept");
});

test("readRepo: one failing comments request fills plansError / ideasError", async () => {
  const p = commentsRepo([planIss(1, { comments: 1 })], [], { failNumber: 1 });
  const rp = await readRepo(REPO, ENV, p.f);
  assert.ok(rp.plansError);
  const i = commentsRepo([], [ideaIss(11, { comments: 1 })], { failNumber: 11 });
  const ri = await readRepo(REPO, ENV, i.f);
  assert.ok(ri.ideasError);
});

// ---------------------------------------------------------------- 쪽 읽기: 열린 목록·댓글을 끝까지

type Resp = { status?: number; body: unknown };
/** Fake repo with paged lists: open list per page, state=all list, comments per (issue, page). Records every URL. */
function pagedRepo(o: { open?: (page: number) => Resp; all?: () => Resp; comments?: (n: number, page: number) => Resp; throwOpen?: boolean }) {
  const urls: string[] = [];
  let inflight = 0, maxInflight = 0;
  const f = (async (url: string | URL) => {
    const u = new URL(String(url));
    urls.push(u.pathname + u.search);
    const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    const rest = u.pathname.replace("/repos/o/r", "");
    const cm = /^\/issues\/(\d+)\/comments$/.exec(rest);
    if (cm) {
      inflight++; maxInflight = Math.max(maxInflight, inflight);
      await new Promise((r) => setTimeout(r, 5));
      inflight--;
      const r = o.comments?.(Number(cm[1]), Number(u.searchParams.get("page") ?? 1)) ?? { body: [] };
      return json(r.status ?? 200, r.body);
    }
    if (rest === "/issues") {
      if (u.searchParams.get("labels")) return json(200, []);
      if (u.searchParams.get("state") === "all") { const r = o.all?.() ?? { body: [] }; return json(r.status ?? 200, r.body); }
      if (o.throwOpen) throw new TypeError("fetch failed");
      const r = o.open?.(Number(u.searchParams.get("page") ?? 1)) ?? { body: [] };
      return json(r.status ?? 200, r.body);
    }
    if (rest === "") return json(200, { homepage: null });
    if (rest === "/actions/variables") return json(200, { total_count: 0, variables: [] });
    if (rest === "/actions/runs") return json(200, { total_count: 0, workflow_runs: [] });
    return json(404, { message: "Not Found" });
  }) as typeof fetch;
  const openCalls = () => urls.filter((p) => p.startsWith("/repos/o/r/issues?state=open"));
  return { f, urls, openCalls, max: () => maxInflight };
}
const prIss = (n: number) => ({ number: n, title: "PR " + n, body: "x", state: "open", user: { login: "o" }, pull_request: {} });
const prs = (from: number, count: number) => Array.from({ length: count }, (_, k) => prIss(from + k));

test("readRepo: 열린 목록 1쪽이 PR 100개면 2쪽의 계획과 아이디어도 나온다", async () => {
  const g = pagedRepo({ open: (p) => ({ body: p === 1 ? prs(1000, 100) : [planIss(7, { comments: 0 }), ideaIss(8, { comments: 0 })] }) });
  const r = await readRepo(REPO, ENV, g.f);
  assert.deepEqual(r.plans.map((p) => p.number), [7]);
  assert.deepEqual(r.ideas.map((i) => i.number), [8]);
  assert.deepEqual([r.plansError, r.ideasError], [null, null]);
  assert.deepEqual(g.openCalls(), ["/repos/o/r/issues?state=open&per_page=100", "/repos/o/r/issues?state=open&per_page=100&page=2"]);
});

test("readRepo: 열린 목록 1쪽이 정확히 100개이고 2쪽이 빈 목록이면 오류 없이 끝난다", async () => {
  const g = pagedRepo({ open: (p) => ({ body: p === 1 ? [planIss(7, { comments: 0 }), ...prs(1000, 99)] : [] }) });
  const r = await readRepoDetailed(REPO, ENV, g.f);
  assert.deepEqual([r.view.plansError, r.view.ideasError], [null, null]);
  assert.deepEqual(r.view.plans.map((p) => p.number), [7]);
  assert.equal(r.complete, true);
  assert.equal(g.openCalls().length, 2, "page 2 asked once, no page 3");
});

test("readRepo: 열린 목록 1쪽이 99개면 2쪽을 묻지 않는다", async () => {
  const g = pagedRepo({ open: () => ({ body: [planIss(7, { comments: 0 }), ...prs(1000, 98)] }) });
  const r = await readRepo(REPO, ENV, g.f);
  assert.equal(r.plansError, null);
  assert.deepEqual(g.openCalls(), ["/repos/o/r/issues?state=open&per_page=100"]);
});

test("readRepo: 1쪽 마지막 항목이 2쪽에 또 오면 한 번만 나온다", async () => {
  const g = pagedRepo({ open: (p) => ({ body: p === 1 ? [...prs(1000, 98), planIss(7, { comments: 0 }), ideaIss(8, { comments: 0 })] : [planIss(7, { comments: 0 }), ideaIss(8, { comments: 0 }), planIss(9, { comments: 0 })] }) });
  const r = await readRepo(REPO, ENV, g.f);
  assert.deepEqual(r.plans.map((p) => p.number), [7, 9]);
  assert.deepEqual(r.ideas.map((i) => i.number), [8]);
});

test("readRepo: 라벨 없는 열린 목록은 쪽마다 한 번만 묻는다(계획과 아이디어가 같이 씀)", async () => {
  const g = pagedRepo({ open: (p) => ({ body: p === 1 ? prs(1000, 100) : [planIss(7, { comments: 0 }), ideaIss(8, { comments: 0 })] }) });
  await readRepo(REPO, ENV, g.f);
  assert.equal(g.openCalls().length, 2);
  assert.equal(new Set(g.openCalls()).size, 2, "each page exactly once");
  const one = pagedRepo({ open: () => ({ body: [planIss(7, { comments: 0 }), ideaIss(8, { comments: 0 })] }) });
  await readRepo(REPO, ENV, one.f);
  assert.equal(one.openCalls().length, 1);
});

test("readRepoDetailed: 열린 목록 조회 실패 다섯 경우는 plansError·ideasError를 채우고 complete false", async () => {
  const full = () => ({ body: prs(1000, 100) });
  const cases: [string, Parameters<typeof pagedRepo>[0]][] = [
    ["1쪽 500", { open: () => ({ status: 500, body: {} }) }],
    ["2쪽만 500", { open: (p) => (p === 1 ? full() : { status: 500, body: {} }) }],
    ["네트워크 예외", { throwOpen: true }],
    ["배열이 아닌 응답", { open: () => ({ body: { message: "x" } }) }],
    ["5쪽 모두 100개", { open: full }],
  ];
  for (const [name, opts] of cases) {
    const r = await readRepoDetailed(REPO, ENV, pagedRepo({ ...opts, all: () => ({ body: [ideaIss(8, { comments: 0 })] }) }).f);
    assert.ok(r.view.plansError, name);
    assert.ok(r.view.ideasError, name);
    assert.deepEqual([r.view.plans, r.view.ideas], [[], []], name);
    assert.equal(r.complete, false, name);
  }
  const five = pagedRepo({ open: full });
  await readRepo(REPO, ENV, five.f);
  assert.equal(five.openCalls().length, 5, "stops at the 5-page limit");
});

test("readRepoDetailed: state=all 조회만 실패하거나 배열이 아니면 ideasError만 채운다", async () => {
  const open = () => ({ body: [planIss(7, { comments: 0 }), ideaIss(8, { comments: 0 })] });
  for (const [name, all] of [["500", { status: 500, body: {} }], ["객체", { body: { message: "x" } }]] as [string, Resp][]) {
    const r = await readRepoDetailed(REPO, ENV, pagedRepo({ open, all: () => all }).f);
    assert.ok(r.view.ideasError, name);
    assert.equal(r.view.plansError, null, name);
    assert.deepEqual(r.view.plans.map((p) => p.number), [7], name);
    assert.equal(r.complete, false, name);
  }
});

const CODE_ROUND = (round: number) => ({ user: { id: 41898282, type: "Bot", login: "github-actions[bot]" }, created_at: `2026-11-20T00:00:${String(round).padStart(2, "0")}Z`,
  body: `<!-- orch-plan-review:v1 ${JSON.stringify({ round, hash: H, verdict: round === 3 ? "OK" : "REVISE", reviewer: "codex", findings: [] })} -->\n### 계획 감사` });
const chatter = (k: number) => ({ user: { login: "o" }, created_at: "2026-11-20T00:00:00Z", body: "의견 " + k });
const IDEA_OP = { value: "high", effort: "S", risk: "low", steps: 2, recommend: "now", reasons: "좋음" };
const IDEA_MARK = (title: string, body: string) => ({ user: { id: 41898282, type: "Bot", login: "github-actions[bot]" }, created_at: "2026-11-21T00:00:00Z",
  body: `<!-- orch-idea:v1 ${JSON.stringify({ hash: ideaHash(title, body), recommend: "now", summary: "s", agree: "a", disagree: "", claude: IDEA_OP, codex: IDEA_OP, codexPending: false })} -->\n### 💡 종합 의견` });
const pageOf = <T,>(all: T[], page: number) => all.slice((page - 1) * 100, page * 100);

test("readRepo: 댓글 101개의 마지막 감사 라운드와 아이디어 의견 표식을 읽는다", async () => {
  const planComments = [CODE_ROUND(1), ...Array.from({ length: 99 }, (_, k) => chatter(k)), CODE_ROUND(3)]; // 101개, 마지막 라운드는 101번째
  const idea = ideaIss(8, { comments: 101 });
  const ideaComments = [...Array.from({ length: 100 }, (_, k) => chatter(k)), IDEA_MARK(String(idea.title), String(idea.body))];
  const g = pagedRepo({
    open: () => ({ body: [planIss(7, { comments: 101 }), idea] }),
    comments: (n, p) => ({ body: pageOf(n === 7 ? planComments : ideaComments, p) }),
  });
  const r = await readRepo(REPO, ENV, g.f);
  assert.deepEqual([r.plansError, r.ideasError], [null, null]);
  assert.equal(r.plans[0].review?.round, 3);
  assert.equal(r.plans[0].review?.verdict, "OK");
  assert.equal(r.ideas[0].status, "done");
  assert.ok(g.urls.includes("/repos/o/r/issues/7/comments?per_page=100&page=2"));
  assert.ok(g.urls.includes("/repos/o/r/issues/7/comments?per_page=100"), "page 1 has no page param");
});

test("readRepo: 댓글 2쪽이 500이면 계획은 plansError, 아이디어는 ideasError가 채워진다", async () => {
  const full = Array.from({ length: 100 }, (_, k) => chatter(k));
  const mk = (open: unknown[]) => pagedRepo({ open: () => ({ body: open }), comments: (_n, p) => (p === 1 ? { body: full } : { status: 500, body: {} }) });
  const rp = await readRepo(REPO, ENV, mk([planIss(7, { comments: 101 })]).f);
  assert.ok(rp.plansError);
  assert.deepEqual(rp.plans, []);
  const ri = await readRepo(REPO, ENV, mk([ideaIss(8, { comments: 101 })]).f);
  assert.ok(ri.ideasError);
  assert.deepEqual(ri.ideas, []);
});

test("readRepo: 댓글 10쪽이 모두 100개면 오류다", async () => {
  const full = Array.from({ length: 100 }, (_, k) => chatter(k));
  const g = pagedRepo({ open: () => ({ body: [planIss(7, { comments: 1000 }), ideaIss(8, { comments: 1000 })] }), comments: () => ({ body: full }) });
  const r = await readRepo(REPO, ENV, g.f);
  assert.ok(r.plansError);
  assert.ok(r.ideasError);
  assert.equal(g.urls.filter((u) => u.startsWith("/repos/o/r/issues/7/comments")).length, 10, "stops at the 10-page limit");
});

test("readRepo: 여러 쪽 댓글을 읽어도 댓글 동시 조회는 4개를 넘지 않는다", async () => {
  const plans = [1, 2, 3, 4, 5].map((n) => planIss(n, { comments: 250 }));
  const ideas = Array.from({ length: 15 }, (_, k) => ideaIss(100 + k, { comments: 250 }));
  const g = pagedRepo({ open: () => ({ body: [...plans, ...ideas] }), comments: (_n, p) => ({ body: p < 3 ? Array.from({ length: 100 }, (_x, k) => chatter(k)) : [chatter(0)] }) });
  const r = await readRepo(REPO, ENV, g.f);
  assert.deepEqual([r.plansError, r.ideasError], [null, null]);
  assert.equal(g.urls.filter((u) => u.includes("/comments")).length, 20 * 3);
  assert.equal(g.max(), 4);
});

test("createLimiter: runs at most max at once, starts the rest in order", async () => {
  const limit = createLimiter(2);
  const order: number[] = [];
  let active = 0, peak = 0;
  await Promise.all([0, 1, 2, 3, 4].map((n) => limit(async () => {
    order.push(n); active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
  })));
  assert.equal(peak, 2);
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
});

// ---------------------------------------------------------------- readRepoDetailed: complete (캐시 저장 여부)

type LiveState = { commentsStatus: number; compareStatus: number; queuedStatus: number; usageStale: boolean; codexAuth: string | null };
/** Every readRepo request answered normally (unless state says otherwise); records every request. */
function liveGitHub(st: LiveState) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    calls.push({ method, path: u.host + u.pathname + u.search, body: init?.body ? String(init.body) : undefined });
    const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    if (u.hostname === "auth.openai.com" && u.pathname.endsWith("/deviceauth/token")) return json(200, { authorization_code: "test-ac", code_verifier: "test-cv" });
    if (u.hostname === "auth.openai.com" && u.pathname === "/oauth/token") return json(200, { id_token: jwt(ACCOUNT), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 86400, ...ACCOUNT }), refresh_token: "test-rt-login" });
    if (u.hostname === "chatgpt.com") return json(200, WHAM);
    const codexVar = `/repos/${SELF_REPO}/actions/variables/CODEX_LIVE_AUTH`;
    if (u.pathname === codexVar && method === "GET") return st.codexAuth ? json(200, { name: "CODEX_LIVE_AUTH", value: st.codexAuth }) : json(404, { message: "Not Found" });
    if (u.pathname === codexVar && method === "PATCH") {
      if (!st.codexAuth) return json(404, {});
      st.codexAuth = JSON.parse(String(init!.body)).value;
      return new Response(null, { status: 204 });
    }
    if (u.pathname === `/repos/${SELF_REPO}/actions/variables` && method === "POST") { st.codexAuth = JSON.parse(String(init!.body)).value; return json(201, {}); }
    const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(u.pathname);
    if (!m) return json(404, { message: "Not Found" });
    const repo = m[1];
    const rest = m[2] ?? "";
    if (method === "POST" && rest === "/issues/7/labels") return json(200, [{ name: "orch:go" }]);
    if (method === "POST" && rest === "/actions/workflows/usage.yml/dispatches") return new Response(null, { status: 204 });
    if (method !== "GET") return json(404, { message: "Not Found" });
    if (rest === "") return json(200, { homepage: null });
    if (rest === "/issues") {
      const labels = u.searchParams.get("labels");
      if (labels === "orch:usage") return json(200, st.usageStale ? [{ body: STALE_USAGE }] : []);
      if (labels) return json(200, []);
      if (u.searchParams.get("state") === "open" && repo === REPO) return json(200, [{ ...issue(), comments: 1 }]);
      return json(200, []);
    }
    if (rest === "/issues/7") return json(200, issue());
    if (rest === "/issues/7/comments") return json(st.commentsStatus, st.commentsStatus === 200 ? [] : { message: "x" });
    if (rest === "/actions/variables") return json(200, { total_count: 0, variables: [] });
    if (rest.startsWith("/compare/")) return json(st.compareStatus, { message: "x" });
    if (rest === "/actions/runs") return json(u.searchParams.get("status") === "queued" ? st.queuedStatus : 200, { total_count: 0, workflow_runs: [] });
    if (rest === "/actions/workflows/usage.yml/runs") return json(200, { total_count: 0, workflow_runs: [] });
    return json(404, { message: "Not Found" }); // docs/*.json: no file
  }) as typeof fetch;
  return { f, calls };
}
const STALE_USAGE = "<!-- orch-usage:v1 " + JSON.stringify({ v: 1, updatedAt: "2020-01-01T00:00:00Z" }) + " -->";
const healthy = (over: Partial<LiveState> = {}): LiveState => ({ commentsStatus: 200, compareStatus: 404, queuedStatus: 200, usageStale: false, codexAuth: null, ...over });
/** Requests readRepo makes (not usage.yml runs/dispatch, the Codex variable or OpenAI). */
const repoReads = (calls: Call[]) => calls.filter((c) => c.path.startsWith("api.github.com/repos/") && !c.path.includes("/usage.yml/") && !c.path.includes("CODEX_LIVE_AUTH") && c.method === "GET");

test("readRepoDetailed: notes/roadmap 404 and compare 404 only → complete true; deployMode direct", async () => {
  const g = liveGitHub(healthy());
  const r = await readRepoDetailed(REPO, ENV, g.f);
  assert.equal(r.complete, true);
  assert.equal(r.view.deployMode, "direct");
  assert.equal(r.view.plans.length, 1);
  assert.ok(g.calls.some((c) => c.path.endsWith("/contents/docs/roadmap.json")) && g.calls.some((c) => c.path.endsWith("/contents/docs/patchnotes.json")));
  assert.deepEqual(r.view, await readRepo(REPO, ENV, g.f));
});

test("readRepoDetailed: plan comments 500, compare 500 or only queued runs 500 → complete false, same RepoView as readRepo", async () => {
  const cases: [string, Partial<LiveState>][] = [["comments", { commentsStatus: 500 }], ["compare", { compareStatus: 500 }], ["queued", { queuedStatus: 500 }]];
  for (const [name, over] of cases) {
    const g = liveGitHub(healthy(over));
    const r = await readRepoDetailed(REPO, ENV, g.f);
    assert.equal(r.complete, false, name);
    assert.deepEqual(r.view, await readRepo(REPO, ENV, g.f), name);
    if (name === "comments") assert.ok(r.view.plansError);
    if (name === "compare") assert.equal(r.view.deployMode, "unknown");
    if (name === "queued") assert.deepEqual(r.view.aiJobs, [], "in_progress result kept (empty)");
  }
});

// ---------------------------------------------------------------- route GET: 저장소별 60초 캐시 · fresh=1 · POST 무효화 · readAt

type GetRepo = { repo: string; readAt: unknown; plansError: string | null; plans: unknown[] };
type GetBody = { readAt?: unknown; repos: GetRepo[]; codexLive: { ok: boolean } | null };
type LiveHarness = { get: (q?: string) => Promise<GetBody>; post: (b: unknown) => Promise<Response>; calls: Call[] };
async function withLive(env: Record<string, string | undefined>, st: LiveState, run: (h: LiveHarness) => Promise<void>) {
  const keys = ["ORCH_REPOS", "ORCH_REGISTRY", "GITHUB_REPO", "ORCH_GITHUB_TOKEN", "GITHUB_READ_TOKEN", "GITHUB_TOKEN", "CONTROL_ADMIN_TOKEN", "CONTROL_READ_TOKEN", "ORCH_SELF_REPO", "ORCH_CLAUDE_TOKEN"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  const g = liveGitHub(st);
  resetRepoCacheForTest();
  resetCodexCacheForTest();
  try {
    for (const k of keys) delete process.env[k];
    for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
    globalThis.fetch = g.f;
    const { GET, POST } = await import("../../app/api/orch/route");
    const h = { "x-admin-token": ADMIN };
    const get = async (q = "") => {
      const r = await GET(new Request(`http://localhost/api/orch${q}`, { headers: h }));
      assert.equal(r.status, 200);
      return (await r.json()) as GetBody;
    };
    const post = (b: unknown) => POST(new Request("http://localhost/api/orch", { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(b) }));
    await run({ get, post, calls: g.calls });
  } finally {
    globalThis.fetch = savedFetch;
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    resetRepoCacheForTest();
    resetCodexCacheForTest();
  }
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("route GET cache: second GET adds no GitHub request, same repos[i].readAt, no top-level readAt", async () => {
  await withLive(LIVE, healthy(), async ({ get, calls }) => {
    const a = await get();
    const n = calls.length;
    assert.ok(n > 0);
    await tick();
    const b = await get();
    assert.equal(calls.length, n, "no GitHub request on the cached GET");
    assert.equal(typeof a.repos[0].readAt, "number");
    assert.equal(b.repos[0].readAt, a.repos[0].readAt);
    assert.equal("readAt" in a, false);
    assert.equal("readAt" in b, false);
  });
});

test("route GET cache: two repos each carry their own readAt (one re-read, the other cached)", async () => {
  const OTHER = "o/s";
  const st = healthy({ commentsStatus: 500 }); // only REPO has a plan Issue → only REPO's read is incomplete
  await withLive({ ...LIVE, ORCH_REPOS: `${REPO},${OTHER}` }, st, async ({ get }) => {
    const a = await get();
    assert.deepEqual(a.repos.map((r) => [r.repo, typeof r.readAt]), [[REPO, "number"], [OTHER, "number"]]);
    st.commentsStatus = 200;
    await tick();
    const b = await get();
    assert.ok((b.repos[0].readAt as number) > (a.repos[0].readAt as number), "REPO read again");
    assert.equal(b.repos[1].readAt, a.repos[1].readAt, "OTHER from cache");
  });
});

test("route GET ?fresh=1 bypasses the cache and repos[i].readAt grows", async () => {
  await withLive(LIVE, healthy(), async ({ get, calls }) => {
    const a = await get();
    const n = repoReads(calls).length;
    await tick();
    const b = await get("?fresh=1");
    assert.ok(repoReads(calls).length > n, "read again");
    assert.ok((b.repos[0].readAt as number) > (a.repos[0].readAt as number));
    const m = repoReads(calls).length;
    const c = await get();
    assert.equal(repoReads(calls).length, m, "fresh result stored for later GETs");
    assert.equal(c.repos[0].readAt, b.repos[0].readAt);
  });
});

test("route POST approve → next GET reads again", async () => {
  await withLive(LIVE, healthy(), async ({ get, post, calls }) => {
    await get();
    const r = await post({ action: "approve", repo: REPO, issue: 7, hash: H });
    assert.equal(r.status, 200);
    const n = repoReads(calls).length;
    await get();
    assert.ok(repoReads(calls).length > n);
  });
});

test("route GET: plan comments 500 → plansError not cached; next GET recovers with the plan", async () => {
  const st = healthy({ commentsStatus: 500 });
  await withLive(LIVE, st, async ({ get }) => {
    const a = await get();
    assert.ok(a.repos[0].plansError);
    st.commentsStatus = 200;
    const b = await get();
    assert.equal(b.repos[0].plansError, null);
    assert.equal(b.repos[0].plans.length, 1);
  });
});

test("route GET: compare 500 or only queued runs 500 → next GET requests it again", async () => {
  const cases: [Partial<LiveState>, string][] = [[{ compareStatus: 500 }, "/compare/"], [{ queuedStatus: 500 }, "/actions/runs?status=queued"]];
  for (const [over, match] of cases) {
    await withLive(LIVE, healthy(over), async ({ get, calls }) => {
      await get();
      assert.equal(calls.filter((c) => c.path.includes(match)).length, 1, match);
      await get();
      assert.equal(calls.filter((c) => c.path.includes(match)).length, 2, match);
    });
  }
});

test("route GET: stale usage snapshot → usage.yml runs requested again on a cached GET (no readRepo request)", async () => {
  await withLive(LIVE, healthy({ usageStale: true }), async ({ get, calls }) => {
    const runs = () => calls.filter((c) => c.path.includes("/actions/workflows/usage.yml/runs")).length;
    await get();
    assert.equal(runs(), 1);
    const n = repoReads(calls).length;
    await get();
    assert.equal(runs(), 2);
    assert.equal(repoReads(calls).length, n);
  });
});

test("route GET Codex: another instance logged in → normal GET may keep the old value, ?fresh=1 gives ok", async () => {
  const st = healthy();
  await withLive(LIVE, st, async ({ get }) => {
    assert.equal((await get()).codexLive?.ok, false, "needsLogin cached");
    st.codexAuth = codexLogin();
    assert.equal((await get()).codexLive?.ok, false, "cached on this instance");
    assert.equal((await get("?fresh=1")).codexLive?.ok, true);
  });
});

test("route GET Codex: codex-login-poll done → GET ?fresh=1 gives ok", async () => {
  await withLive(LIVE, healthy(), async ({ get, post }) => {
    assert.equal((await get()).codexLive?.ok, false);
    const r = await post({ action: "codex-login-poll", deviceAuthId: "dev_test", userCode: "ABCD-1234" });
    assert.deepEqual(await r.json(), { ok: true, status: "done" });
    assert.equal((await get("?fresh=1")).codexLive?.ok, true);
  });
});

// ---------------------------------------------------------------- GitHub 한 시간 몫: etag 다시 쓰기, 몫이 찼을 때

test("etag: 다시 읽을 때 if-none-match를 보내고 304면 앞서 받은 내용을 쓴다. etag 없는 응답·쓰기 요청에는 보내지 않는다", async () => {
  const seen: string[] = [];
  let value = "a";
  const f = (async (url: string | URL, init?: RequestInit) => {
    const name = new URL(String(url)).pathname.split("/").pop();
    const had = new Headers(init?.headers).get("if-none-match");
    seen.push(`${init?.method} ${name} ${had}`);
    if (init?.method === "PATCH") return new Response(null, { status: 204 });
    if (name === "PLAIN") return new Response(JSON.stringify({ value }), { status: 200 });
    const etag = `W/"${value}"`;
    return had === etag ? new Response(null, { status: 304, headers: { etag } }) : new Response(JSON.stringify({ value }), { status: 200, headers: { etag } });
  }) as typeof fetch;
  const read = (name: string, env = ENV) => readVariable("o/etag", name, env, f);
  assert.deepEqual([await read("V"), await read("V")], ["a", "a"]);
  value = "b";
  assert.deepEqual([await read("V"), await read("V")], ["b", "b"], "바뀌면 새 내용");
  await writeVariable("o/etag", "V", "c", ENV, f);
  await read("PLAIN"); await read("PLAIN");
  await read("V", { ORCH_GITHUB_TOKEN: "other-test-token" });
  assert.deepEqual(seen, ["GET V null", 'GET V W/"a"', 'GET V W/"a"', 'GET V W/"b"', "PATCH V null", "GET PLAIN null", "GET PLAIN null", "GET V null"]);
});

test("몫이 차면 풀리는 시각을 보여 주고, 몫 표시가 없는 403·404·500·연결 오류는 지금 문구 그대로", async () => {
  const at = Date.parse("2026-12-23T20:16:00Z");
  const read = (answer: () => Response) => readRepoDetailed(REPO, ENV, (async () => answer()) as typeof fetch);
  const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(at / 1000) };
  for (const status of [403, 429]) {
    const d = await read(() => new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status, headers }));
    for (const e of [d.view.runsError, d.view.plansError, d.view.switchesError, d.view.aiJobsError]) assert.equal(e, "GitHub 사용량 제한 · 12/24(목) 05:16 KST쯤 풀림");
    assert.deepEqual([d.complete, d.limitedUntil], [false, at]);
  }
  for (const [answer, text] of [
    [() => new Response("{}", { status: 403 }), "권한 없음 또는 저장소 없음"], [() => new Response("{}", { status: 404 }), "권한 없음 또는 저장소 없음"],
    [() => new Response("{}", { status: 500 }), "GitHub 오류 500"], [() => { throw new TypeError("down"); }, "네트워크 오류"],
  ] as [() => Response, string][]) {
    const d = await read(answer);
    assert.deepEqual([d.view.runsError, d.limitedUntil], [text, null]);
  }
});

test("읽는 도중 몫이 차면, 그 결과의 낡은 사용량 때문에 풀리는 시각까지 GitHub에 묻지 않는다", async () => {
  const now = Date.now();
  const until = Math.floor(now / 1000) * 1000 + 300_000;
  const old = new Date(now - 5 * 3600_000).toISOString();
  const record = `<!-- orch-usage:v1 ${JSON.stringify({ v: 1, updatedAt: old, claude: { status: "allowed" }, codex: {} })} -->`;
  let calls = 0;
  const f = (async (url: string | URL) => {
    calls++;
    return String(url).includes("orch:usage") ? new Response(JSON.stringify([{ body: record }]), { status: 200 })
      : new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(until / 1000) } });
  }) as typeof fetch;
  const { view } = await readRepoDetailed(REPO, ENV, f);
  assert.ok(view.usage);
  calls = 0;
  assert.equal(await refreshUsageIfStale(REPO, view.usage, ENV, until - 1, f), "unavailable");
  assert.equal(calls, 0);
  await refreshUsageIfStale(REPO, view.usage, ENV, until, f);
  assert.equal(calls, 1, "풀리는 시각부터는 다시 묻는다");
});
