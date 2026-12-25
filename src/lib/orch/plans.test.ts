import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PLAN_STOP_LABELS, isPlanCandidate, parseBrokenPlan, shortError, parsePendingPlan, parsePlan, planHash, validatePlan, type PlanComment, type PlanIssue } from "./plans";
import { approvePlan, readPendingPlans, readRepo } from "./github";

const REPO = "o/r";
const BOT = { id: 41898282, type: "Bot", login: "github-actions[bot]" };
const plan = { goal: "목표", steps: [{ id: 1, title: "t1", task: "x", done_when: ["npm test 통과"] }, { id: 2, title: "t2", task: "y", done_when: ["ok"] }] };
const body = (p: unknown = plan) => "설명\n\n```json\n" + JSON.stringify(p) + "\n```";
const issue = (extra: Partial<PlanIssue> = {}): PlanIssue => ({
  number: 7, title: "[plan] 계획", body: body(), html_url: `https://github.com/${REPO}/issues/7`, state: "open", labels: [], user: { login: "o" }, ...extra,
});
const marker = (round: number, hash: string, verdict = "REVISE", reviewer = "codex") =>
  `<!-- orch-plan-review:v1 ${JSON.stringify({ round, hash, verdict, reviewer, findings: [] })} -->\n### 계획 감사`;
const comment = (round: number, hash: string, verdict = "REVISE", user: PlanComment["user"] = BOT, at = `2026-11-2${round}T00:00:00Z`): PlanComment =>
  ({ user, body: marker(round, hash, verdict), created_at: at });
const H = planHash((parsePlan(body()) as { ok: true; plan: Parameters<typeof planHash>[0] }).plan);

test("plans: a valid owner plan is pending, with its latest bot review", () => {
  const p = parsePendingPlan(REPO, issue(), [comment(1, H, "OK")])!;
  assert.deepEqual(
    { ...p, review: p.review },
    { repo: REPO, number: 7, url: `https://github.com/${REPO}/issues/7`, goal: "목표", name: "계획", steps: 2, hash: H, phase: null,
      review: { round: 1, verdict: "OK", reviewer: "codex", at: "2026-11-21T00:00:00Z", hash: H, stale: false } },
  );
  assert.match(p.hash, /^[0-9a-f]{16}$/);
  assert.equal(parsePendingPlan(REPO, issue(), [])!.review, null, "no review yet");
});

test("plans: non-owner author, stop labels, non-[plan] title, closed, PR, broken JSON are not pending", () => {
  assert.equal(parsePendingPlan(REPO, issue({ user: { login: "someone" } }), []), null, "only the repo owner's plans (engine rule)");
  assert.equal(parsePendingPlan(REPO, issue({ user: null }), []), null);
  for (const l of ["orch:go", "orch:run", "orch:done", "orch:blocked", "orch:cancel"]) {
    assert.equal(parsePendingPlan(REPO, issue({ labels: [{ name: l }] }), []), null, l);
    assert.equal(parsePendingPlan(REPO, issue({ labels: [l] }), []), null, `${l} (string label)`);
  }
  assert.ok(parsePendingPlan(REPO, issue({ labels: [{ name: "enhancement" }] }), []), "other labels are fine");
  assert.equal(parsePendingPlan(REPO, issue({ title: "계획 [plan]" }), []), null);
  assert.equal(parsePendingPlan(REPO, issue({ title: "[Plan] x" }), []), null);
  assert.equal(parsePendingPlan(REPO, issue({ state: "closed" }), []), null);
  assert.equal(parsePendingPlan(REPO, issue({ pull_request: {} }), []), null);
  assert.equal(parsePendingPlan(REPO, issue({ body: "```json\n{ goal: 깨짐\n```" }), []), null, "broken JSON");
  assert.equal(parsePendingPlan(REPO, issue({ body: "계획 없음" }), []), null, "no json block");
  assert.equal(parsePendingPlan(REPO, issue({ body: body({ goal: "g" }) }), []), null, "no steps");
});

test("plans: forged markers by people are ignored; the last round wins; changed plan → stale", () => {
  const human = { id: 1, type: "User", login: "o" };
  const forged = parsePendingPlan(REPO, issue(), [comment(1, H, "REVISE"), comment(2, H, "OK", human), comment(3, H, "OK", { id: 41898282, type: "User" })])!;
  assert.deepEqual([forged.review!.round, forged.review!.verdict], [1, "REVISE"], "only Bot id 41898282 counts");
  assert.equal(parsePendingPlan(REPO, issue(), [comment(1, H, "OK", human)])!.review, null);

  const multi = parsePendingPlan(REPO, issue(), [comment(1, "aaaa", "REVISE"), comment(3, H, "OK"), comment(2, "bbbb", "REVISE"), { user: BOT, body: "그냥 댓글" }, { user: BOT, body: "<!-- orch-plan-review:v1 {broken -->" }])!;
  assert.deepEqual([multi.review!.round, multi.review!.verdict, multi.review!.stale], [3, "OK", false]);
  assert.equal(parsePendingPlan(REPO, issue(), [comment(1, H, "weird")])!.review!.verdict, "ERROR");

  const edited = parsePendingPlan(REPO, issue({ body: body({ ...plan, goal: "바뀐 목표" }) }), [comment(1, H, "OK")])!;
  assert.notEqual(edited.hash, H);
  assert.deepEqual([edited.review!.hash, edited.review!.stale], [H, true]);
});

type Engine = { parsePlan: (b: string) => { ok: boolean; plan?: unknown; error?: string }; planHash?: (p: unknown) => string };
const load = (rel: string) => (new Function("p", "return import(p)") as (p: string) => Promise<Engine>)(pathToFileURL(path.resolve(rel)).href);

test("plans: top-level phase is read from the raw JSON and never changes the hash", () => {
  const withPhase = (phase: unknown) => parsePendingPlan(REPO, issue({ body: body({ ...plan, phase }) }), [])!;
  const base = parsePendingPlan(REPO, issue(), [])!;
  assert.equal(base.phase, null);
  assert.equal(withPhase("6").phase, "6");
  assert.equal(withPhase(6).phase, "6");
  assert.equal(withPhase("12345678901").phase, null);
  assert.equal(withPhase({}).phase, null);
  for (const v of ["6", 6, "12345678901", {}]) assert.equal(withPhase(v).hash, base.hash);
  assert.equal(planHash((parsePlan(body({ ...plan, phase: "6" })) as { plan: Parameters<typeof planHash>[0] }).plan), base.hash);
});

test("plans: validation, normalization and hash match the engine (core.mjs parsePlan + plan-review.mjs planHash)", async () => {
  const core = await load("scripts/orch/core.mjs");
  const review = await load("scripts/orch/plan-review.mjs");
  const step = (id: number, extra: object = {}) => ({ id, title: ` t${id} `, task: ` task ${id} `, done_when: [" a ", "b"], ...extra });
  const valid: unknown[] = [
    plan,
    { goal: " g ", context: " c ", steps: [step(1)] },
    { goal: "g", model: "opus", steps: [step(1, { model: "sonnet" }), step(2)] },
    { goal: "g", auto_merge: false, max_retries: 0, steps: [step(1)] },
    { goal: "g", auto_merge: true, max_retries: 3, try: " 시도 ", steps: [step(1, { stop_if: [" s1 ", "s2"] })] },
    { goal: "g", max_retries: null, context: "", try: "", steps: [step(1, { stop_if: [] })] },
    { steps: [step(1)], goal: "key order differs", extra: "ignored" },
    { goal: "g", steps: Array.from({ length: 10 }, (_, i) => step(i + 1)) },
    ...[true, false, null].map((join) => ({ goal: "g", join, steps: [step(1)] })),   // 2.249.0
    // 2.191.1: paths · needs · kind (지문에 들어감)
    { goal: "g", steps: [step(1, { paths: ["  src/a/  ", "docs/"] })] },
    { goal: "g", steps: [step(1, { paths: Array.from({ length: 20 }, (_, i) => `src/p${i}/`) })] },
    { goal: "g", steps: [step(1, { paths: ["a".repeat(200)] })] },
    { goal: "g", steps: [step(1), step(2, { needs: [] })] },
    { goal: "g", steps: [step(1), step(2), step(3, { needs: [2, 1, 1] })] },
    { goal: "g", kind: "mockup", steps: [step(1)] },
    { goal: "g", after: [5, 5, 3], kind: "mockup", steps: [step(1, { paths: [" x/ "] }), step(2, { paths: ["y/"], needs: [1, 1] })] },
  ];
  const invalid: unknown[] = [
    null, [], "str", {},
    { goal: " ", steps: [step(1)] },
    { goal: "g" }, { goal: "g", steps: [] }, { goal: "g", steps: "x" },
    { goal: "g", steps: Array.from({ length: 11 }, (_, i) => step(i + 1)) },
    { goal: "g", steps: [null] },
    { goal: "g", steps: [step(2)] }, { goal: "g", steps: [step(1), step(3)] }, { goal: "g", steps: [step(1, { id: "1" })] },
    { goal: "g", steps: [step(1, { title: "" })] }, { goal: "g", steps: [step(1, { task: 3 })] },
    { goal: "g", steps: [step(1, { done_when: [] })] }, { goal: "g", steps: [step(1, { done_when: ["ok", " "] })] }, { goal: "g", steps: [step(1, { done_when: "x" })] },
    { goal: "g", steps: [step(1, { stop_if: "x" })] }, { goal: "g", steps: [step(1, { stop_if: null })] }, { goal: "g", steps: [step(1, { stop_if: [""] })] },
    { goal: "g", max_retries: 4, steps: [step(1)] }, { goal: "g", max_retries: -1, steps: [step(1)] }, { goal: "g", max_retries: 1.5, steps: [step(1)] }, { goal: "g", max_retries: "2", steps: [step(1)] },
    { goal: "g", model: "Opus", steps: [step(1)] }, { goal: "g", model: null, steps: [step(1)] }, { goal: "g", model: "-x", steps: [step(1)] }, { goal: "g", model: "a".repeat(65), steps: [step(1)] },
    { goal: "g", steps: [step(1, { model: "bad model" })] }, { goal: "g", steps: [step(1, { model: null })] },
    { goal: "g", auto_merge: "true", steps: [step(1)] }, { goal: "g", auto_merge: null, steps: [step(1)] },
    { goal: "g", join: "false", steps: [step(1)] }, { goal: "g", join: 0, steps: [step(1)] }, { goal: "g", join: [], steps: [step(1)] },   // 2.249.0
    { goal: "g", try: 1, steps: [step(1)] }, { goal: "g", try: "x".repeat(2001), steps: [step(1)] },
    // 2.191.1: paths · needs · kind
    ...[null, "src/", [], Array.from({ length: 21 }, (_, i) => `p${i}/`), ["a".repeat(201)], [" "], ["/etc"], ["../x"], ["a/../b"]].map((paths) => ({ goal: "g", steps: [step(1, { paths })] })),
    ...[null, "1", [0], [1.5], ["1"], [1], [2], Array.from({ length: 11 }, () => 1)].map((needs) => ({ goal: "g", steps: [step(1, { needs })] })),
    { goal: "g", steps: [step(1), step(2, { needs: [2] }), step(3)] },
    { goal: "g", steps: [step(1), step(2, { needs: [3] }), step(3)] },
    { goal: "g", steps: [...Array.from({ length: 10 }, (_, i) => step(i + 1))].map((s, i) => (i === 9 ? { ...s, needs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 2] } : s)) },
    { goal: "g", kind: null, steps: [step(1)] }, { goal: "g", kind: "x", steps: [step(1)] },
  ];
  const bodies = [...valid, ...invalid].map((p) => body(p));
  bodies.push("no block", "```json\n{ broken\n```", "```json title\n" + JSON.stringify(plan) + "\n```");
  let ok = 0;
  for (const b of bodies) {
    const mine = parsePlan(b), theirs = core.parsePlan(b);
    assert.equal(mine.ok, theirs.ok, b);
    if (!mine.ok || !theirs.ok) { assert.equal(!mine.ok && mine.error, theirs.error, b); continue; }
    ok++;
    assert.deepEqual(mine.plan, theirs.plan, b);
    assert.equal(JSON.stringify(mine.plan), JSON.stringify(theirs.plan), "same field order (feeds the hash)");
    assert.equal(planHash(mine.plan), review.planHash!(theirs.plan), b);
  }
  assert.equal(ok, valid.length + 1, "all valid plans (plus the titled block) compared");
  const pending = parsePendingPlan(REPO, issue({ body: body(valid[4]) }), [])!;
  assert.equal(pending.hash, review.planHash!(core.parsePlan(body(valid[4])).plan));
});

test("plans: paths·needs가 든 계획의 감사 지문이 엔진과 같아 stale이 거짓으로 뜨지 않는다", async () => {
  const core = await load("scripts/orch/core.mjs");
  const review = await load("scripts/orch/plan-review.mjs");
  const mk = (paths: string[]) => ({ goal: "g", steps: [{ id: 1, title: "a", task: "t", done_when: ["d"], paths }, { id: 2, title: "b", task: "t", done_when: ["d"], paths: ["docs/"], needs: [1] }] });
  const engineHash = review.planHash!(core.parsePlan(body(mk(["src/a/"]))).plan);
  const ok = parsePendingPlan(REPO, issue({ body: body(mk(["src/a/"])) }), [comment(1, engineHash, "OK")])!;
  assert.equal(ok.hash, engineHash);
  assert.equal(ok.review!.stale, false);
  const changed = parsePendingPlan(REPO, issue({ body: body(mk(["src/b/"])) }), [comment(1, engineHash, "OK")])!;
  assert.equal(changed.review!.stale, true);
});

test("plans: 감사하는 사이 본문이 바뀌어 판정하지 않은 표시(changed)는 엔진처럼 감사로 세지 않는다 — '감사 실패'나 '재감사 대기'로 보이지 않게", async () => {
  const engine = (await load("scripts/orch/plan-review.mjs")) as unknown as { reviewComment: (o: Record<string, unknown>) => string };
  for (const error of ["", "계획 JSON 파싱 실패"]) for (const hash of [H, "aaaa"]) {
    const skipped: PlanComment = { user: BOT, created_at: "2026-12-25T00:00:00Z", body: engine.reviewComment({ round: 1, hash, reviewer: "mechanical", review: null, runUrl: "u", changed: { error } }) };
    assert.equal(parsePendingPlan(REPO, issue(), [skipped])!.review, null);
    assert.equal(parsePendingPlan(REPO, issue(), [comment(1, H, "OK"), skipped])!.review!.verdict, "OK", "앞선 진짜 감사는 그대로");
  }
});

test("plans: validatePlan이 읽는 필드 이름이 엔진과 같다(엔진에 필드가 생기면 알 수 있게)", async () => {
  const core = (await load("scripts/orch/core.mjs")) as unknown as { validatePlan: (p: unknown) => unknown };
  const names = (src: string, v: "p" | "s") => new Set([...src.matchAll(new RegExp(`(?<![\\w.])${v}\\.(\\w+)`, "g"))].map((m) => m[1]));
  for (const v of ["p", "s"] as const) {
    const engine = names(core.validatePlan.toString(), v), mine = names(validatePlan.toString(), v);
    assert.ok(engine.size > 0 && mine.size > 0, `${v}: 필드 이름을 못 뽑음`);
    assert.deepEqual([...mine].sort(), [...engine].sort(), `${v}: 엔진과 필드 이름이 다름`);
  }
});

test("plans: PLAN_STOP_LABELS가 엔진과 같고 orch:wait 계획은 승인 대기가 아니다", async () => {
  const rec = (await load("scripts/orch/reconcile.mjs")) as unknown as { PLAN_STOP_LABELS: string[] };
  assert.ok(rec.PLAN_STOP_LABELS.length > 0);
  assert.deepEqual([...PLAN_STOP_LABELS].sort(), [...rec.PLAN_STOP_LABELS].sort());
  assert.equal(parsePendingPlan(REPO, issue({ labels: [{ name: "orch:wait" }] }), []), null);
  assert.equal(parsePendingPlan(REPO, issue({ labels: ["orch:wait"] }), []), null);
});

// ---- 취소된 계획: 엔진은 취소하면 orch:* 라벨을 모두 떼고 본문 상태만 cancelled로 남긴다(퀀트 #622)
const st = (o: object) => `\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, ...o })} -->`;
const BROKEN = '\n<!-- orch-state:v1 {"v":1,"status":} -->';

test("plans: 취소된 계획은 라벨이 없고 열려 있어도 승인 대기가 아니다", async () => {
  const { planState } = (await load("scripts/orch/markers.mjs")) as unknown as { planState: (b: string, no: number) => { status?: string } | null };
  const cases: [string, string, boolean][] = [
    ["(a) cancelled, issue가 이 번호", st({ status: "cancelled", issue: 7 }), false],
    ["(a) cancelled, issue가 이 번호(글자)", st({ status: "cancelled", issue: "7" }), false],
    ["(b) cancelled, issue 칸 없음", st({ status: "cancelled" }), false],
    ["(c) cancelled, issue가 다른 번호(복사한 본문)", st({ status: "cancelled", issue: 8 }), true],
    ["(d) cancelled 뒤에 깨진 표식", st({ status: "cancelled", issue: 7 }) + BROKEN, false],
    ["(e) cancelled 뒤에 running", st({ status: "cancelled", issue: 7 }) + st({ status: "running", issue: 7 }), true],
    ["running 뒤에 cancelled", st({ status: "running", issue: 7 }) + st({ status: "cancelled", issue: 7 }), false],
    ["이 번호의 cancelled 뒤에 다른 번호의 cancelled", st({ status: "cancelled", issue: 7 }) + st({ status: "cancelled", issue: 8 }), true],
    ["(f) 상태 표식 없음", "", true],
    ["(g) 깨진 표식뿐", BROKEN, true],
  ];
  for (const [name, state, pending] of cases) {
    const i = issue({ body: body() + state });
    assert.deepEqual(i.labels, [], name);
    assert.equal(isPlanCandidate(REPO, i), pending, name);
    assert.equal(parsePendingPlan(REPO, i, []) !== null, pending, name);
    assert.equal(planState(i.body!, i.number)?.status !== "cancelled", pending, `${name}: 엔진 planState와 같은 판단`);
  }
});

test("plans: 본문이 null·빈 글자·공백뿐이면 상태 없음으로 본다", () => {
  for (const b of [null, undefined, "", "  \n "]) {
    assert.equal(isPlanCandidate(REPO, issue({ body: b })), true, JSON.stringify(b));
    assert.equal(parsePendingPlan(REPO, issue({ body: b }), []), null, JSON.stringify(b));
  }
});

test("plans: 취소된 계획은 목록에 없고 승인해도 라벨을 붙이지 않는다", async () => {
  const live = issue({ number: 7 });
  const cancelled = issue({ number: 8, body: body() + st({ status: "cancelled", issue: 8 }) });
  const posts: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if ((init?.method ?? "GET") !== "GET") { posts.push(u.pathname); return json([]); }
    if (u.pathname.endsWith("/comments")) return json([]);
    if (u.pathname.endsWith("/issues")) return json([cancelled, live]);
    return json(u.pathname.endsWith("/8") ? cancelled : live);
  }) as typeof fetch;
  assert.deepEqual((await readPendingPlans(f, "t", REPO)).map((p) => p.number), [7]);
  assert.deepEqual(await approvePlan(REPO, 8, H, { ORCH_GITHUB_TOKEN: "t" }, f), { ok: false, error: "not_pending" });
  assert.deepEqual(posts, [], "취소된 계획에는 라벨을 붙이지 않음");
  assert.deepEqual(await approvePlan(REPO, 7, H, { ORCH_GITHUB_TOKEN: "t" }, f), { ok: true, issue: 7 });
  assert.deepEqual(posts, [`/repos/${REPO}/issues/7/labels`]);
});

test("readRepo: plans + plansError alongside runs/switches/usage; plan failure leaves the rest intact", async () => {
  const calls: string[] = [];
  const many = Array.from({ length: 8 }, (_, i) => issue({ number: 100 + i, html_url: `u${100 + i}` }));
  const list = [issue({ number: 1, user: { login: "x" } }), issue({ number: 2, labels: [{ name: "orch:go" }] }), issue({ number: 3, body: "no plan" }), ...many];
  const mk = (failPlans: boolean) => (async (url: string, init?: RequestInit) => {
    const u = new URL(url); const m = init?.method ?? "GET";
    calls.push(`${m} ${u.pathname}${u.search}`);
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
    if (m !== "GET") return json(500, {});
    if (u.pathname.endsWith("/issues") && u.searchParams.get("labels")) return json(200, []);
    if (u.pathname.endsWith("/issues")) return failPlans ? json(403, {}) : json(200, list);
    if (u.pathname.endsWith("/issues/100/comments")) return json(200, [comment(1, H, "OK")]);
    if (u.pathname.endsWith("/comments")) return json(200, []);
    if (u.pathname.endsWith("/actions/variables")) return json(200, { variables: [{ name: "ORCH_PAUSED", value: "on" }] });
    return json(404, {});
  }) as typeof fetch;

  const v = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, mk(false));
  assert.equal(v.plansError, null);
  assert.deepEqual(v.plans.map((p) => p.number), [100, 101, 102, 103, 104], "non-candidates skipped, at most 5");
  assert.equal(v.plans[0].review!.verdict, "OK");
  assert.equal(calls.filter((c) => c.includes("/comments")).length, 5, "comments only for chosen candidates");
  assert.ok(calls.includes(`GET /repos/${REPO}/issues?state=open&per_page=100`));
  assert.ok(calls.includes(`GET /repos/${REPO}/issues/100/comments?per_page=100`));
  assert.deepEqual([v.runs, v.runsError, v.switchesError, v.usage], [[], null, null, null]);
  assert.ok(v.switches);
  assert.ok(calls.every((c) => c.startsWith("GET ")), "reads only");
  assert.deepEqual(v.brokenPlans?.map((b) => b.number), [3], "본문이 'no plan'인 #3은 깨진 계획");
  assert.equal(v.plansHidden, 3, "후보 8개 중 5개만 보이고 3개가 숨음");

  const bad = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, mk(true));
  assert.deepEqual(bad.plans, []);
  assert.match(bad.plansError!, /권한/);
  assert.ok(bad.switches);
  assert.deepEqual([bad.runsError, bad.switchesError], [null, null]);
});

test("parseBrokenPlan: 값을 주는 경우와 null인 경우 표 (완료 5)", () => {
  const lab = (...n: string[]) => n.map((name) => ({ name }));
  const give: [string, Partial<PlanIssue>][] = [
    ["json 블록 없음", { body: "계획 없음" }],
    ["깨진 JSON", { body: "```json\n{ 깨짐\n```" }],
    ["steps 없음", { body: body({ goal: "g" }) }],
    ["step id가 1부터 차례가 아님", { body: body({ goal: "g", steps: [{ id: 2, title: "t", task: "x", done_when: ["a"] }] }) }],
    ["본문 null", { body: null }],
    ["본문 undefined", { body: undefined }],
    ["본문 빈 글자", { body: "" }],
    ["orch:go만(객체)", { body: "x", labels: lab("orch:go") }],
    ["orch:go만(글자)", { body: "x", labels: ["orch:go"] }],
    ["orch:starting만", { body: "x", labels: lab("orch:starting") }],
    ["orch:wait인데 상태 없음", { body: "x", labels: lab("orch:wait") }],
    ["라벨 없이 상태 implementing", { body: "x" + st({ status: "implementing", issue: 7 }) }],
  ];
  for (const [name, extra] of give) {
    const b = parseBrokenPlan(REPO, issue({ ...extra }));
    assert.ok(b, name);
    assert.deepEqual([b.repo, b.number, b.url], [REPO, 7, `https://github.com/${REPO}/issues/7`], name);
  }
  const ok = (extra: Partial<PlanIssue>) => issue({ body: "x", ...extra });
  const none: [string, PlanIssue][] = [
    ["정상 계획", issue()],
    ["다른 작성자", ok({ user: { login: "someone" } })],
    ["user null", ok({ user: null })],
    ["[plan]이 아닌 제목", ok({ title: "계획" })],
    ["closed", ok({ state: "closed" })],
    ["PR", ok({ pull_request: {} })],
    ["orch:done(객체)", ok({ labels: lab("orch:done") })],
    ["orch:done(글자)", ok({ labels: ["orch:done"] })],
    ["orch:cancel(객체)", ok({ labels: lab("orch:cancel") })],
    ["orch:cancel(글자)", ok({ labels: ["orch:cancel"] })],
    ["상태 cancelled", ok({ body: "x" + st({ status: "cancelled", issue: 7 }) })],
    ["orch:run + 상태 implementing(parseRun이 값을 줌)", ok({ labels: lab("orch:run"), body: "x" + st({ status: "implementing", issue: 7 }) })],
    ["orch:blocked만 + 상태 blocked + 깨진 계획(작업 목록에 이미 있음)", ok({ body: "```json\n{ 깨짐\n```" + st({ status: "blocked", issue: 7 }), labels: lab("orch:blocked") })],
    ["orch:wait만 + 상태 blocked + 깨진 계획(작업 목록에 이미 있음)", ok({ body: "```json\n{ 깨짐\n```" + st({ status: "blocked", issue: 7 }), labels: lab("orch:wait") })],
    ["orch:run(글자) + 상태 implementing", ok({ labels: ["orch:run"], body: "x" + st({ status: "implementing", issue: 7 }) })],
  ];
  for (const [name, i] of none) assert.equal(parseBrokenPlan(REPO, i), null, name);
});

test("parseBrokenPlan: error는 한 줄·120자 이하, name 규칙 (완료 6)", () => {
  const short = parseBrokenPlan(REPO, issue({ body: "```json\n{ 깨짐\n```" }))!;
  assert.doesNotMatch(short.error, /[\r\n]/);
  assert.ok([...short.error].length <= 120);
  const multi = "```json\n깨짐\n나쁨\n```";
  assert.match((parsePlan(multi) as { error: string }).error, /\n/, "원문 오류에는 줄바꿈이 있음");
  const flat = parseBrokenPlan(REPO, issue({ body: multi }))!.error;
  assert.doesNotMatch(flat, /\s{2,}|[\r\n]/, "줄바꿈·이어진 빈칸 없음");
  // 실제 parsePlan 오류는 120자를 넘기 어려워, 줄이는 함수를 직접 시험한다(이모지 같은 두 칸 글자도 글자 수로 센다).
  const long = shortError("가\n\n  나 " + "😀".repeat(200));
  assert.doesNotMatch(long, /[\r\n]/);
  assert.ok(long.startsWith("가 나 😀"), "줄바꿈·이어진 빈칸은 빈칸 하나");
  assert.equal([...long].length, 120, "앞 119자 + …");
  assert.ok(long.endsWith("😀…"));
  const exact = "a".repeat(120);
  assert.equal(shortError(exact), exact, "정확히 120자는 그대로");
  assert.equal(shortError(exact + "b"), "a".repeat(119) + "…");
  assert.equal(parseBrokenPlan(REPO, issue({ title: "[plan] 이름", body: "x" }))!.name, "이름");
  assert.equal(parseBrokenPlan(REPO, issue({ title: "[plan]", body: "x" }))!.name, "계획 #7");
});

type Fixtures = { REPO: string; githubFixtures: (now: Date) => (m: string, u: URL) => { status: number; body: unknown } | null };

test("screens fixture (scripts/screens/fixtures.mjs): one pending plan, audit OK 2/3, not stale; runs not listed as plans", async () => {
  const fx = await (load("scripts/screens/fixtures.mjs") as unknown as Promise<Fixtures>);
  const gh = fx.githubFixtures(new Date());
  const calls: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const m = init?.method ?? "GET";
    calls.push(m);
    const hit = gh(m, new URL(url));
    return new Response(JSON.stringify(hit?.body ?? { message: "Not Found" }), { status: hit?.status ?? 404 });
  }) as typeof fetch;
  const v = await readRepo(fx.REPO, { ORCH_GITHUB_TOKEN: "t" }, f);
  assert.equal(v.plansError, null);
  assert.deepEqual(v.plans.map((p) => [p.number, p.goal, p.steps]), [[13, "승인 기다리는 시험 계획", 2]]);
  assert.deepEqual([v.plans[0].review?.verdict, v.plans[0].review?.round, v.plans[0].review?.stale], ["OK", 2, false]);
  assert.ok(v.runs.some((r) => r.number === 12), "runs still read");
  assert.ok(calls.every((m) => m === "GET"));
});
