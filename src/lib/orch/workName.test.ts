import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { activeAgents, agentMeta, type AgentItem } from "./agents";
import { flowEntries, stageBoard } from "./lifecycle";
import { parseAiJobs, parseRun, plannerRuns, type Idea } from "./model";
import { parsePendingPlan } from "./plans";
import { issueName, jobName, plainOf, workName } from "./workName";

const REPO = "o/r";
const GOAL = "PLANNER_JOBS의 slice를 고친다";
const PLAIN = "작업 이름이 끝까지 보여요";
const plan = (extra: object = {}) => ({ goal: GOAL, steps: [{ id: 1, title: "t1", task: "x", done_when: ["ok"] }], ...extra });
const body = (extra: object = {}, state?: object) => "```json\n" + JSON.stringify(plan(extra)) + "\n```" + (state ? `\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, ...state })} -->` : "");
const run = (extra: object = {}, title = "[plan] 이름 고치기", state: object = { status: "implementing", step: 1 }) => parseRun(REPO, { number: 7, html_url: "u7", title, body: body(extra, state) })!;
const pending = (extra: object = {}, title = "[plan] 이름 고치기") => parsePendingPlan(REPO, { number: 8, html_url: "u8", title, body: body(extra), state: "open", labels: [], user: { login: "o" } }, [])!;
/* eslint-disable @typescript-eslint/no-explicit-any */
const load = (rel: string) => (new Function("p", "return import(p)") as (p: string) => Promise<any>)(pathToFileURL(path.resolve(rel)).href);

test("plainOf: 글자가 아니거나 비었거나 200자를 넘으면 null, 아니면 빈칸만 정리", () => {
  for (const v of [null, undefined, 3, {}, ["가"], "", " ", " \n\t ", "가".repeat(201), "😀".repeat(201)]) assert.equal(plainOf(v), null, JSON.stringify(v));
  assert.equal(plainOf("가".repeat(200)), "가".repeat(200));
  assert.equal(plainOf("😀".repeat(200)), "😀".repeat(200), "글자 수는 UTF-16 길이가 아니라 [...s].length");
  assert.equal(plainOf(`  ${"가".repeat(200)}\n`), "가".repeat(200), "정리한 뒤에 센다");
  assert.equal(plainOf(" 가\r\n나  \t 다\n\n라 "), "가 나 다 라");
});

test("issueName: 머리표 하나를 빼고, 비었거나 줄인 제목이면 null", () => {
  assert.equal(issueName("[plan] 가 나"), "가 나");
  assert.equal(issueName("[plan]  가\n 나 "), "가 나");
  assert.equal(issueName("[idea] 가"), "가");
  assert.equal(issueName("[orch]가"), "가");
  for (const v of ["[plan]", "[plan]  ", "", "  ", null, undefined, 5, "[plan] 가 나…", "가 나...", "가 나… "]) assert.equal(issueName(v), null, JSON.stringify(v));
  assert.equal(issueName("가 나"), "가 나");
  assert.equal(issueName("가 [plan] 나"), "가 [plan] 나", "맨 앞이 아니면 그대로");
  assert.equal(issueName("[plan] [idea] 가"), "[idea] 가", "하나만 뺀다");
  assert.equal(issueName("가…나"), "가…나", "가운데 '…'는 줄인 제목이 아님");
});

test("workName: plain → 제목 → goal 차례", () => {
  assert.equal(workName({ plain: PLAIN, title: "[plan] 제목", goal: "목표" }), PLAIN);
  assert.equal(workName({ plain: PLAIN, goal: "목표" }), PLAIN);
  assert.equal(workName({ title: "[plan] 제목", goal: "목표" }), "제목");
  assert.equal(workName({ plain: " ", title: "[plan] 제목", goal: "목표" }), "제목");
  assert.equal(workName({ plain: "가".repeat(201), title: "[plan] 줄인 제목…", goal: "목표" }), "목표");
  assert.equal(workName({ goal: "목표" }), "목표");
});

test("jobName: 한글이 한 글자라도 있으면 실행 이름, 없으면 활동", () => {
  assert.equal(jobName("plan-next", "다음 계획 쓰는 중"), "다음 계획 쓰는 중");
  assert.equal(jobName("lab-fable design", "실험 설계 중"), "실험 설계 중");
  assert.equal(jobName("[plan] 가격 화면 고치기", "계획 감사 중"), "가격 화면 고치기");
  assert.equal(jobName("plan-next 가", "활동"), "plan-next 가");
  for (const t of ["", "[plan]", "가격 화면…"]) assert.equal(jobName(t, "활동"), "활동", t);
});

test("parseRun: plain이 있으면 name=plain, 없으면 머리표를 뺀 Issue 제목, goal은 그대로", () => {
  // 같은 Issue를 차례로 읽는다: 값이 있다가 빠지거나 못 쓰게 되면 앞 이름을 남기지 않는다.
  const got = [{ plain: PLAIN }, {}, { plain: "" }, { plain: 3 }, { plain: "가".repeat(201) }, { plain: ` ${PLAIN}\n` }].map((x) => run(x));
  assert.deepEqual(got.map((r) => r.name), [PLAIN, "이름 고치기", "이름 고치기", "이름 고치기", "이름 고치기", PLAIN]);
  assert.ok(got.every((r) => r.goal === GOAL));
  assert.equal(run({}, "[plan] 줄인 제목…").name, GOAL);
});

test("parsePendingPlan: name은 parseRun과 같고 plain은 hash를 바꾸지 않는다(엔진 planHash와도 같음)", async () => {
  const core = await load("scripts/orch/core.mjs");
  const review = await load("scripts/orch/plan-review.mjs");
  const a = pending({ plain: PLAIN, phase: "6" });
  const b = pending();
  assert.deepEqual([a.name, a.goal, a.phase], [PLAIN, GOAL, "6"], "phase와 plain을 같은 원문에서 읽는다");
  assert.deepEqual([b.name, b.goal, b.phase], ["이름 고치기", GOAL, null]);
  assert.equal(pending({}, "[plan] 줄인 제목…").name, GOAL);
  assert.equal(a.hash, b.hash);
  for (const extra of [{ plain: PLAIN }, {}]) {
    const parsed = core.parsePlan(body(extra));
    assert.ok(parsed.ok, parsed.error);
    assert.equal(review.planHash(parsed.plan), a.hash);
  }
});

test("activeAgents: 레인 둘·Codex 구현·재검수·사용자 줄 항목도 모두 name은 run.name, goal은 goal", () => {
  const NOW = Date.parse("2026-12-24T00:00:00Z");
  const steps = [1, 2].map((id) => ({ id, title: `t${id}`, task: "x", done_when: ["ok"] }));
  const items = (state: object) => activeAgents([run({ plain: PLAIN, steps }, undefined, { step: 1, ...state })], {}, [], NOW)
    .flatMap((r) => r.items.map((i) => [r.agent, i.step, i.activity, i.name, i.goal]));
  const want = (agent: string, step: number, activity: string) => [agent, step, activity, PLAIN, GOAL];
  const lanes = { 1: { status: "implementing", retries: 0 }, 2: { status: "reviewing", retries: 0 } };
  assert.deepEqual(items({ status: "implementing", lanes }), [want("sonnet", 1, "구현 중"), want("codex", 2, "검수 중")]);
  // Claude 한도 중이면 Codex가 구현한다
  assert.deepEqual(items({ status: "implementing", lanes, claudeLimitedUntil: "2026-12-24T06:00:00Z" }), [want("codex", 1, "구현 중"), want("codex", 2, "검수 중")]);
  assert.deepEqual(items({ status: "fixing", retries: 1 }), [want("sonnet", 1, "수정 중")]);
  assert.deepEqual(items({ status: "rechecking" }), [want("opus", 1, "재검수 중")]);
  assert.deepEqual(items({ status: "awaiting_merge" }), [want("user", 1, "반영 승인 대기")]);
  assert.deepEqual(items({ status: "blocked" }), [want("user", 1, "멈춤 확인 필요")]);
  assert.deepEqual(items({ status: "finalizing", screenAskFp: "x" }), [want("user", 1, "사진 확인 대기")]);
});

test("activeAgents: 100자 한글 실행 이름은 잘리지 않고 name에 그대로", () => {
  const long = "한".repeat(100);
  const json = (file: string) => ({ workflow_runs: [{ id: 1, path: `.github/workflows/${file}`, display_title: long, html_url: "u", status: "in_progress" }] });
  const jobs = [...parseAiJobs(json("brief.yml")), ...plannerRuns(json("plan-review.yml")).map((p) => ({ ...p, agent: "opus" as const, activity: "계획 감사 중", engine: true as const }))];
  assert.equal(jobs.length, 2);
  const items = activeAgents([], {}, jobs.map((j) => ({ ...j, repo: REPO }))).flatMap((x) => x.items);
  assert.deepEqual(items.map((i) => i.name), [long, long]);
  // 200자까지만 읽는 상한은 남아 있다
  assert.equal(parseAiJobs({ workflow_runs: [{ path: "brief.yml", display_title: "한".repeat(300), status: "queued" }] })[0].title.length, 200);
  assert.equal(plannerRuns({ workflow_runs: [{ path: "plan-next.yml", display_title: "한".repeat(300), status: "in_progress" }] })[0].title.length, 200);
});

test("agentMeta: 프로젝트 · 번호 · Step · 활동 차례, 계획 밖 작업은 쓰이지 않은 실행 이름을 끝에", () => {
  const it = (o: Partial<AgentItem>): AgentItem => ({ repo: "o/orch-second", number: 31, url: "u", goal: GOAL, name: PLAIN, step: 2, total: 3, activity: "검수 중", ...o });
  assert.equal(agentMeta(it({})), "orch-second · #31 · Step 2/3 · 검수 중");
  assert.equal(agentMeta(it({ step: null, activity: "반영 승인 대기" })), "orch-second · #31 · 반영 승인 대기");
  const meta = (title: string) => {
    const job = { repo: "o/orch-second", workflow: "plan-next.yml", title, url: "u", agent: "opus" as const, activity: "다음 계획 쓰는 중", startedAt: "", engine: true as const };
    return agentMeta(activeAgents([], {}, [job]).flatMap((r) => r.items)[0]);
  };
  assert.equal(meta("plan-next"), "orch-second · Actions · 다음 계획 쓰는 중 · plan-next");
  assert.equal(meta("[plan] 가격 화면 고치기"), "orch-second · Actions · 다음 계획 쓰는 중", "이름으로 쓴 실행 이름은 되풀이하지 않음");
  assert.equal(meta("다음 계획 쓰는 중"), "orch-second · Actions · 다음 계획 쓰는 중");
  assert.equal(meta(""), "orch-second · Actions · 다음 계획 쓰는 중");
});

test("lifecycle: stageBoard title·flowEntries goal은 run.name·plan.name, 아이디어는 제목", () => {
  const idea: Idea = { repo: REPO, number: 9, url: "u9", title: "아이디어 제목", mine: "", createdAt: null, closed: false, status: "collecting", review: null };
  const v = { runs: [run({ plain: PLAIN })], plans: [pending({ plain: "계획 설명" })], ideas: [idea] };
  assert.deepEqual(stageBoard(v).flatMap((c) => c.items).map((i) => [i.kind, i.title]), [["idea", "아이디어 제목"], ["plan", "계획 설명"], ["run", PLAIN]]);
  assert.deepEqual(flowEntries(v).map((e) => [e.kind, e.goal]), [["run", PLAIN], ["plan", "계획 설명"], ["idea", "아이디어 제목"]]);
});

test("가짜 데이터: #31·#33은 plain, #11·#12·#13은 Issue 제목이 작업 이름이다", async () => {
  const fx = await load("scripts/screens/fixtures.mjs");
  const get = fx.githubFixtures(new Date("2026-12-24T00:00:00Z"));
  const names = (repo: string) => Object.fromEntries((get("GET", new URL(`https://api.github.com/repos/${repo}/issues?state=open&per_page=100`)).body as any[]).map((i) => [i.number, parseRun(repo, i)!.name]));
  assert.deepEqual(names(fx.REPO), { 11: "상황판 시험 작업", 12: "승인 대기 시험 작업", 13: "승인 기다리는 시험 계획" });
  assert.deepEqual(names(fx.REPO2), {
    31: "둘째저장소 구현 작업 이름이 두 줄이 넘게 길어도 폰에서 잘리지 않고 끝까지 보이게 고쳐서 무슨 일인지 바로 알 수 있어요",
    32: "둘째저장소 검수 작업",
    33: "둘째저장소 승인 작업은 확인만 하면 바로 반영돼요. 설명이 길어도 끝까지 보여요",
  });
});

test("OrchPanels 원문: 작업 이름은 WorkName 안에서만 그리고 자르는 클래스가 없다", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src/components/orch/OrchPanels.tsx"), "utf8");
  const CUT = /truncate|line-clamp|text-ellipsis|overflow-hidden|whitespace-nowrap/;
  const def = /\nfunction WorkName\([\s\S]*?\n\}\n/.exec(src)?.[0];
  assert.ok(def, "WorkName 함수");
  assert.doesNotMatch(def, CUT);
  assert.match(def, /data-testid="orch-work-name"/);
  assert.match(def, /min-w-0 break-words/);
  // 쓰는 자리 다섯: 지금 일하는 AI · 결정 필요 · 승인 대기 계획 · 프로젝트 작업 카드 · 단계 묶음 항목
  const uses = [...src.matchAll(/<WorkName\b([^>]*)>([^<]*)<\/WorkName>/g)];
  assert.deepEqual(uses.map((m) => m[2]).sort(), ["#{number} {item.title}", "{it.name}", "{item.title}", "{p.name}", "{r.name}"]);
  for (const m of uses) assert.doesNotMatch(m[1], CUT, m[0]);
  // WorkName 밖에서는 '목표' 줄을 보일지 비교할 때만 쓴다
  const rest = src.replace(/<WorkName\b[^>]*>[^<]*<\/WorkName>/g, "").replace(/\b(r|p)\.goal !== \1\.name\b/g, "");
  assert.doesNotMatch(rest, /\b(r|p|it)\.name\b|\bitem\.title\b/);
  assert.equal(src.match(/\{(r|p)\.goal !== \1\.name && <p className="[^"]*break-words text-xs text-text-muted">목표 · \{\1\.goal\}<\/p>\}/g)?.length, 2, "PlanCard·RunDetails의 목표 줄");
  assert.equal(src.match(/\{(r|p|it)\.goal\}/g)?.length, 2, "goal은 목표 줄에서만 그린다");
});
