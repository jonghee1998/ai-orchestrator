import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AGENT_ORDER, activeAgents, agentMeta, projectWorks, type AgentItem, type AgentRow } from "./agents";
import { stageBoard } from "./lifecycle";
import { parseAiJobs, plannerRuns, type Idea } from "./model";
import { parseCardRun } from "./card";
import { idleGroups, idleProjectText } from "./readNotes";
import { NAME_LINE_MAX, issueName, jobName, plainOf, workName } from "./workName";

const REPO = "o/r";
const GOAL = "PLANNER_JOBS의 slice를 고친다";
const PLAIN = "작업 이름이 끝까지 보여요";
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
  assert.equal(jobName("한".repeat(NAME_LINE_MAX), "활동"), "한".repeat(NAME_LINE_MAX));
  assert.equal(jobName("한".repeat(NAME_LINE_MAX + 1), "활동"), "활동", "한 줄에 안 들어가면 활동");
  for (const t of ["", "[plan]", "가격 화면…"]) assert.equal(jobName(t, "활동"), "활동", t);
});

test("activeAgents: 100자 한글 실행 이름은 자르지 않고 name은 활동, 온전한 글은 goal에", () => {
  const long = "한".repeat(100);
  const json = (file: string) => ({ workflow_runs: [{ id: 1, path: `.github/workflows/${file}`, display_title: long, html_url: "u", status: "in_progress" }] });
  const jobs = [...parseAiJobs(json("brief.yml")), ...plannerRuns(json("idea-review.yml")).map((p) => ({ ...p, agent: "opus" as const, activity: "계획 감사 중", engine: true as const }))];
  assert.equal(jobs.length, 2);
  const items = activeAgents([], {}, jobs.map((j) => ({ ...j, repo: REPO }))).flatMap((x) => x.items);
  assert.deepEqual(items.map((i) => i.goal), [long, long]);
  assert.deepEqual(items.map((i) => i.name), items.map((i) => i.activity));
  // 200자까지만 읽는 상한은 남아 있다
  assert.equal(parseAiJobs({ workflow_runs: [{ path: "brief.yml", display_title: "한".repeat(300), status: "queued" }] })[0].title.length, 200);
  assert.equal(plannerRuns({ workflow_runs: [{ path: "idea-review.yml", display_title: "한".repeat(300), status: "in_progress" }] })[0].title.length, 200);
});

test("agentMeta: '누가 · 활동 단계 · #번호' 한 줄, 사용자 차례에는 단계가 없고 계획 밖 작업은 번호가 없다", () => {
  const it = (o: Partial<AgentItem>): AgentItem => ({ repo: "o/orch-second", number: 758, url: "u", goal: GOAL, name: PLAIN, step: 2, total: 3, activity: "검수 중", ...o });
  assert.equal(agentMeta(it({}), "Opus"), "Opus · 검수 중 2/3 · #758");
  assert.equal(agentMeta(it({ step: null }), "Opus"), "Opus · 검수 중 · #758");
  for (const activity of ["사진 확인 대기", "멈춤 확인 필요"]) assert.equal(agentMeta(it({ activity }), "나"), `나 · ${activity} · #758`);
  const job = (title: string) => {
    const j = { repo: "o/orch-second", workflow: "idea-review.yml", title, url: "u", agent: "opus" as const, activity: "계획 감사 중", startedAt: "", engine: true as const };
    const i = activeAgents([], {}, [j]).flatMap((r) => r.items)[0];
    return [i.name, agentMeta(i, "Opus"), i.goal];
  };
  assert.deepEqual(job("plan-review"), ["계획 감사 중", "Opus · Actions", "plan-review"]);
  assert.deepEqual(job("[plan] 가격 화면 고치기"), ["가격 화면 고치기", "Opus · 계획 감사 중", "[plan] 가격 화면 고치기"]);
  assert.deepEqual(job(""), ["계획 감사 중", "Opus · Actions", ""]);
  const long = "[plan] " + "한".repeat(NAME_LINE_MAX + 1);
  assert.deepEqual(job(long), ["계획 감사 중", "Opus · Actions", long], "한 줄에 안 들어가는 실행 이름은 눌렀을 때만(goal)");
});

test("projectWorks: 저장소 차례로 묶고, 일 없는 프로젝트는 뒤에 빈 목록으로, 꺼진 AI의 일은 빼고, 같은 계획의 동시 스텝은 붙이고 계획 밖 작업은 끝에", () => {
  const it = (repo: string, number: number, step: number | null = 1): AgentItem => ({ repo, number, url: `${repo}${number}`, goal: GOAL, name: PLAIN, step, total: 2, activity: "구현 중", ...(number ? {} : { label: "Actions" }) });
  const rows = (o: Partial<Record<string, AgentItem[]>>, off: string[] = []): AgentRow[] => AGENT_ORDER.map((agent) => ({ agent, off: off.includes(agent), items: o[agent] ?? [] }));
  const got = (r: AgentRow[], repos: string[]) => projectWorks(r, repos).map((p) => [p.repo, p.items.map((x) => `${x.agent}#${x.it.number}/${x.it.step}`)]);
  const busy = { sonnet: [it("o/b", 0, null), it("o/b", 31, 1), it("o/a", 40)], codex: [it("o/b", 31, 2), it("o/b", 9)], user: [it("o/a", 12)] };
  assert.deepEqual(got(rows(busy), ["o/a", "o/none", "o/b"]), [["o/a", ["user#12/1", "sonnet#40/1"]], ["o/b", ["codex#9/1", "sonnet#31/1", "codex#31/2", "sonnet#0/null"]], ["o/none", []]]);
  assert.deepEqual(got(rows(busy, ["codex"]), ["o/b", "o/a"])[0], ["o/b", ["sonnet#31/1", "sonnet#0/null"]], "꺼진 AI의 일은 안 보임");
  assert.deepEqual(got(rows({ opus: [it("o/new", 1)] }), []), [["o/new", ["opus#1/1"]]], "목록에 없는 저장소의 일도 사라지지 않음");
  assert.deepEqual(got(rows({}), ["o/a"]), [["o/a", []]]);
  assert.deepEqual(got(rows({}), []), []);
});

test("idleGroups: 쉬는 AI·모르는 AI·꺼진 AI를 글마다 한 줄로 모으고, 일하는 AI와 할 일 없는 사용자는 뺀다", () => {
  const rows = (busy: string[], off: string[] = []): AgentRow[] => AGENT_ORDER.map((agent) => ({ agent, off: off.includes(agent), items: busy.includes(agent) ? [{} as AgentItem] : [] }));
  const ok = [{ repo: "o/a" }];
  assert.deepEqual(idleGroups(rows(["opus", "user"]), ok), [{ text: "쉬는 AI", agents: ["sonnet", "fable", "codex"] }]);
  assert.deepEqual(idleGroups(rows([], ["fable"]), ok), [{ text: "쉬는 AI", agents: ["sonnet", "opus", "codex"] }, { text: "OFF", agents: ["fable"] }]);
  assert.deepEqual(idleGroups(rows(["opus"], ["opus"]), ok).at(-1), { text: "OFF", agents: ["opus"] }, "꺼진 AI는 맡은 일이 있어도 OFF");
  assert.deepEqual(idleGroups(rows([]), [{ repo: "o/a", runsError: "HTTP 500" }]), [{ text: "확인 불가", agents: [...AGENT_ORDER] }], "못 읽었으면 쉬는 중이라 하지 않고 사용자도 보인다");
  assert.deepEqual(idleGroups(rows(["sonnet"]), [{ repo: "o/a", aiJobsError: "잘림" }]), [{ text: "확인 불가", agents: ["opus", "fable", "codex"] }]);
  assert.deepEqual(idleGroups(rows([...AGENT_ORDER]), ok), []);
});

test("idleProjectText: 그 프로젝트를 못 읽었을 때만 확인 불가, 다른 프로젝트 오류나 스위치 오류는 상관없음", () => {
  assert.equal(idleProjectText({ repo: "o/a" }), "쉬는 중");
  assert.equal(idleProjectText({ repo: "o/a", runsError: null, aiJobsError: null, switchesError: "HTTP 403" }), "쉬는 중");
  for (const e of [{ runsError: "HTTP 500" }, { aiJobsError: "목록이 잘림" }]) assert.equal(idleProjectText({ repo: "o/a", ...e }), "확인 불가");
  assert.equal(idleProjectText(undefined), "쉬는 중");
});

test("lifecycle: stageBoard title은 카드 이름, 아이디어는 제목", () => {
  const idea: Idea = { repo: REPO, number: 9, url: "u9", title: "아이디어 제목", mine: "", createdAt: null, closed: false, status: "collecting", review: null };
  const card = parseCardRun(REPO, { number: 7, html_url: "u7", title: `[카드] ${PLAIN}`, body: "### 지금 → 바뀐 뒤\n가 → 나", state: "open", user: { login: "o" } }, [])!;
  assert.deepEqual(stageBoard({ runs: [card], ideas: [idea] }).flatMap((c) => c.items).map((i) => [i.kind, i.title]), [["idea", "아이디어 제목"], ["run", PLAIN]]);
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
  assert.deepEqual(uses.map((m) => m[2]).sort(), ["#{number} {item.title}", "{it.name}", "{item.title}", "{r.name}", "{r.name}"]);
  // '지금 일하는 AI'만 한 줄이고, 누르면 온전히 펴진다
  for (const m of uses) {
    if (m[2] === "{it.name}") assert.match(m[1], /"truncate .*group-open:whitespace-normal"/, m[0]);
    else assert.doesNotMatch(m[1], CUT, m[0]);
  }
  // WorkName 밖에서는 '목표' 줄을 보일지 비교할 때만 쓴다
  const rest = src.replace(/<WorkName\b[^>]*>[^<]*<\/WorkName>/g, "").replace(/\b(r|p)\.goal !== \1\.name\b/g, "");
  assert.doesNotMatch(rest, /\b(r|p|it|b)\.name\b|\bitem\.title\b/);
  assert.equal(src.match(/\{(r|p)\.goal !== \1\.name && <p className="[^"]*break-words text-xs text-text-muted">목표 · \{\1\.goal\}<\/p>\}/g)?.length, 1, "RunDetails의 목표 줄");
  assert.equal(src.match(/\{(r|p)\.goal\}/g)?.length, 1, "goal은 목표 줄에서만 그린다");
  // '지금 일하는 AI'의 긴 설명은 접힌 곳(</summary> 뒤)에만 있다
  assert.match(src, /<span className="min-w-0 break-words">\{short\(p\.repo\)\}<\/span>/, "프로젝트 이름은 저장소 이름 그대로(줄임말 금지, 사용자 12-24)");
  const work = /\nfunction AgentWork\([\s\S]*?\n\}\n/.exec(src)?.[0] ?? "";
  assert.equal(src.split("{it.goal}").length - 1, 1);
  assert.ok(work.indexOf("</summary>") > 0 && work.indexOf("{it.goal}") > work.indexOf("</summary>"));
  assert.equal(work.slice(0, work.indexOf("</summary>")).match(/<(WorkName|span)\b/g)?.length, 2, "보이는 줄은 이름과 작은 글 둘뿐");
});
