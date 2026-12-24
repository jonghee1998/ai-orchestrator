import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as C from "./core.mjs";
import { runResult, PM_TODO_OPEN, claudeLimit, reasonClues, todoMarks, handoffRule, HANDOFF_MAX, HANDOFF_ARCHIVE, sourceKey, failCoolMin, gate as realGate, parkedSection, parseNextPlan, humanBody, openTodos, humanSection, parseHumanDone, todoKey, BOT_TODO_RE, readNextState, codexPrompt, claudePrompt as realPrompt, PLAN_MARK, DEFAULT_DAILY_CAP, TITLE_MAX, shortTitle, openPrInfo, openPrSection, OPEN_PR_MAX, MINOR_REST_H, LIST_REST_H, MINOR_RULE, CLASS_SWEEP_RULE, FAILURE_RULE, FAILURE_LABELS, failureIssueInfo, failureSection } from "./plan-next.mjs";
import { FOUND_MAX } from "./work-source.mjs";
const retryAt = (at, count = 1) => new Date(Date.parse(at) + (failCoolMin(count) + 1) * 60_000).toISOString();   // 순찰 G2가 다시 부를 수 있게 되는 때

const NOW = Date.parse("2026-11-25T03:00:00Z");   // 12:00 KST
// 로드맵에 남은 단계가 있는 보통 저장소. 단계가 없거나 못 읽은 경우는 phases를 직접 넘긴다(2.245.0, work-source.test에도).
const PHASES = [{ id: "7", title: "정리", status: "doing", note: "남은 정리" }];
const gate = (a) => realGate({ phases: PHASES, found: 0, ...a });
const claudePrompt = (a) => realPrompt({ phases: PHASES, ...a });
const iss = (n, o = {}) => ({ number: n, state: "open", title: "x", labels: [], body: "", created_at: "2026-11-20T00:00:00Z", author_association: "OWNER", ...o });
const lab = (...names) => names.map((name) => ({ name }));
const PLAN = { goal: "목표", phase: "7", steps: [{ id: 1, title: "s", task: "t", done_when: ["npm test 통과"] }] };
const planMd = (title = "[plan] 7단계: 정리") => `${title}\n\n설명\n\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``;

test("gate: only in auto mode, with nothing open, below the daily cap", () => {
  const base = { auto: true, issues: [], human: null, mainSha: "a", nowMs: NOW };
  assert.equal(gate(base).skip, false);
  assert.match(gate({ ...base, auto: false }).reason, /자동 모드/);
  assert.match(gate({ ...base, issues: [iss(1, { title: "[plan] 대기" })] }).reason, /열린 계획/);
  assert.equal(gate({ ...base, issues: [iss(1, { title: "[plan] 끝", state: "closed" })] }).skip, false, "closed plan is fine");
  assert.match(gate({ ...base, issues: [iss(2, { labels: lab("orch:run") })] }).reason, /진행 중/);
  assert.match(gate({ ...base, issues: [iss(3, { labels: lab("orch:blocked") })] }).reason, /중단된 run/);
  // 중단 직후(자동 재개 시도 중)는 대기, PARK_AFTER_MIN이 지나 사람 판단 대기면 다른 일을 계획(그 run 정보를 넘김)
  const blockedRun = (min) => iss(5, { title: "[plan] 막힌 일", labels: lab("orch:run", "orch:blocked"),
    body: `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status: "blocked", step: 2, reason: "사람 확인 필요", updatedAt: new Date(NOW - min * 60_000).toISOString() })} -->` });
  assert.equal(C.readState(blockedRun(1).body)?.status, "blocked", "test fixture uses the engine's state marker");
  assert.match(gate({ ...base, issues: [blockedRun(5)] }).reason, /자동 재개 시도 중/);
  const g = gate({ ...base, issues: [blockedRun(C.PARK_AFTER_MIN + 1)] });
  assert.equal(g.skip, false);
  assert.deepEqual(g.parked.map((r) => [r.number, r.step, r.reason]), [[5, 2, "사람 확인 필요"]]);
  assert.match(gate({ ...base, issues: [blockedRun(C.PARK_AFTER_MIN + 1), iss(6, { labels: lab("orch:run") })] }).reason, /진행 중인 run 이 있음 \(#6\)/);
  assert.match(parkedSection(g.parked), /#5 .*겹치지 않/s);
  assert.equal(parkedSection([]), "");
  assert.equal(gate({ ...base, issues: [iss(4, { pull_request: {}, labels: lab("orch:run") })] }).skip, false, "PRs ignored");
  const today = Array.from({ length: DEFAULT_DAILY_CAP }, (_, i) => iss(10 + i, { state: "closed", body: `${PLAN_MARK}\n…`, created_at: "2026-11-25T01:00:00Z" }));
  assert.match(gate({ ...base, issues: today }).reason, /하루 상한/);
  const yesterday = today.map((i) => ({ ...i, created_at: "2026-11-24T10:00:00Z" }));   // 19:00 KST the day before
  assert.equal(gate({ ...base, issues: yesterday }).skip, false);
});

test("gate: after 'nothing to do' wait for main to change; after a failure wait an hour", () => {
  const base = { auto: true, issues: [], mainSha: "a", nowMs: NOW };
  const human = (st) => ({ body: `## 사람 할 일\n\n<!-- orch-next:v1 ${JSON.stringify(st)} -->` });
  assert.match(gate({ ...base, human: human({ none: true, mainSha: "a" }) }).reason, /main 이 바뀌지 않음/);
  assert.equal(gate({ ...base, human: human({ none: true, mainSha: "b" }) }).skip, false);
  // 2.99.0: 첫 실패는 10분, 연속 실패부터 60분 쉰다(병목 12).
  assert.match(gate({ ...base, human: human({ none: false, mainSha: "a", failAt: "2026-11-25T02:30:00Z", failCount: 2 }) }).reason, /60분/);
  assert.equal(gate({ ...base, human: human({ none: false, mainSha: "a", failAt: "2026-11-25T01:30:00Z", failCount: 2 }) }).skip, false);
  assert.equal(gate({ ...base, human: human({ none: false, mainSha: "a", failAt: "2026-11-25T02:30:00Z" }) }).skip, false, "첫 실패 30분 뒤면 다시 씀");
  assert.match(gate({ ...base, human: human({ none: false, mainSha: "a", failAt: new Date(NOW - 5 * 60000).toISOString() }) }).reason, /10분/);
  assert.equal(failCoolMin(undefined), 10);
  assert.equal(failCoolMin(1), 10);
  assert.equal(failCoolMin(3), 60);
  assert.equal(retryAt("2026-11-25T00:00:00Z"), "2026-11-25T00:11:00.000Z");
  assert.equal(retryAt("2026-11-25T00:00:00Z", 2), "2026-11-25T01:01:00.000Z");
});

test("parseNextPlan: '[plan] …' title line + body with a valid plan block", () => {
  const p = parseNextPlan(planMd());
  assert.equal(p.ok, true);
  assert.equal(p.title, "[plan] 7단계: 정리");
  assert.match(p.body, /"phase":"7"/, "phase stays in the body (the dashboard reads it from the raw plan)");
  assert.match(p.body, /^설명/);
  assert.equal(parseNextPlan("").ok, false);
  assert.equal(parseNextPlan(planMd("7단계")).ok, false, "title must start with [plan]");
  assert.equal(parseNextPlan("[plan] x\n\nno json").ok, false);
});

test("parseNextPlan (2.82.2): 제목이 길면 버리지 않고 120자 안으로 줄이고 전체 제목은 본문에 남김", () => {
  // 퀀트 12-11 23:09 실제 제목(약 130자) — 전에는 계획 전체를 버리고 1시간 쉬었다
  const real = "[plan] 3단계 뉴스·공시: DB의 news·filings를 읽어 종목×거래일 특성 표(건수·급증·감성·최근 공시)를 만드는 읽기 전용 명령 quant.features_daily — 인터넷 없는 테스트·Postgres 테스트와 함께";
  assert.ok(real.length > TITLE_MAX);
  const p = parseNextPlan(`${real}\n\n설명\n\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``);
  assert.equal(p.ok, true, "긴 제목 때문에 계획을 버리지 않음");
  assert.ok(p.title.length <= TITLE_MAX, `제목 ${p.title.length}자`);
  assert.match(p.title, /^\[plan\] 3단계 뉴스·공시: .*…$/);
  assert.ok(p.body.startsWith(`**전체 제목:** ${real.slice(7)}`), "전체 제목은 본문 첫 줄에");
  assert.match(p.body, /설명/);
  const long = parseNextPlan(`[plan] ${"긴".repeat(130)}\n\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``);
  assert.equal(long.ok, true, "띄어쓰기 없는 긴 제목도 자름");
  assert.ok(long.title.length <= TITLE_MAX);
  assert.equal(shortTitle("[plan] 짧음"), "[plan] 짧음", "짧은 제목은 그대로");
  assert.equal(parseNextPlan(planMd()).body.includes("전체 제목"), false, "짧으면 본문도 그대로");
  assert.equal(parseNextPlan(`${"긴".repeat(130)}\n\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``).ok, false, "[plan]으로 시작 안 하면 여전히 거절");
});

test("humanBody: header once, dedupe, keep checked items, state marker replaced", () => {
  const b1 = humanBody("", { todos: ["- Vercel 연결 바꾸기 (링크)", "- 운영 DB 마이그레이션"], state: { none: false, mainSha: "a" } });
  assert.match(b1, /^## 사람 할 일/);
  assert.match(b1, /- \[ \] Vercel 연결 바꾸기 \(링크\)/);
  assert.deepEqual(readNextState(b1), { none: false, mainSha: "a" });
  const checked = b1.replace("- [ ] 운영 DB 마이그레이션", "- [x] 운영 DB 마이그레이션");
  const b2 = humanBody(checked, { todos: ["- 운영 DB 마이그레이션", "- 새 일"], state: { none: true, mainSha: "b" } });
  assert.equal(b2.match(/## 사람 할 일/g).length, 1);
  assert.equal(b2.match(/운영 DB 마이그레이션/g).length, 1, "no duplicate");
  assert.match(b2, /- \[x\] 운영 DB 마이그레이션/, "checked item kept");
  assert.match(b2, /- \[ \] 새 일/);
  assert.equal(b2.match(/orch-next:v1/g).length, 1);
  assert.deepEqual(readNextState(b2), { none: true, mainSha: "b" });
});

test("2.236.0 [경로·없음] 사람 할 일: 새 (PM PR 몫) 줄은 접힌 PM 칸에, 사용자 줄은 그 앞에. PM 줄이 없으면 칸도 없고, 접힌 옛 항목·섞여 있던 옛 줄은 그대로", () => {
  const st = { none: true, mainSha: "a" }, old = "<details><summary>옛 항목</summary>\n\n- [x] (PM PR 몫) 옛 일\n\n</details>", top = "## 사람 할 일\n\n안내\n\n- [ ] 결정 1\n- [ ] (PM PR 몫) A";
  const b = humanBody(`${top}\n\n${old}`, { todos: ["- (PM PR 몫) B", "- 결정 2"], state: st });
  assert.ok(b.startsWith(`${top}\n- [ ] 결정 2\n\n${PM_TODO_OPEN}\n\n- [ ] (PM PR 몫) B\n\n</details>\n\n${old}\n`), b);
  assert.deepEqual(openTodos(b), ["결정 1", "(PM PR 몫) A", "결정 2", "(PM PR 몫) B"], "계획 AI는 전부 봄");
  assert.ok(!humanBody("", { todos: ["결정"], state: st }).includes(PM_TODO_OPEN)); assert.match(readFileSync(new URL("./plan-next.mjs", import.meta.url), "utf8"), /줄 맨 앞에 `\(PM PR 몫\)`을 붙인다/);
  assert.ok(humanBody("", { todos: ["(PM PR 몫) A"], state: st }).includes(`\n\n${PM_TODO_OPEN}\n\n- [ ] (PM PR 몫) A\n\n</details>\n`)); assert.ok(humanBody("## 사람 할 일\n\n안내", { todos: ["결정"], state: st }).startsWith("## 사람 할 일\n\n안내\n\n- [ ] 결정\n"));
});

test("2.236.0 [되풀이·순서·경로·빈 값] 사람이 고친 목록에 거듭 더해도 이미 있던 줄은 하나도 옮기거나 지우지 않음 — 제목·메모·코드·접힌 칸 아래에 적은 것·CRLF, 다시 저장하면 글자까지 같음", () => {
  const st = { none: true, mainSha: "a" }, box = `${PM_TODO_OPEN}\n\n- [ ] (PM PR 몫) A\n\n</details>`, old = "<details><summary>옛 항목</summary>\n\n- [x] 옛 일\n\n</details>", top = "## 사람 할 일\n\n안내\n\n- [ ] 결정 0";
  const tails = ["", "\n\n## 이번 주\n\n금요일까지\n\n- [ ] 병원 예약\n  - 10시\n- [ ] 세금", "\n- [ ] 끝에 적은 것", "\n\n```\n- [ ] 예시 1\n- [ ] (PM PR 몫) 예시 2\n<details>\n```\n- [ ] 코드 뒤", `\n\n~~~\n${PM_TODO_OPEN}\n~~~`];
  const mids = ["", "\n  - 메모 1\n\n  - 메모 2", "\n이어 쓴 글\n#365 참고"];
  let n = 0;
  for (const tail of tails) for (const mid of mids) for (const fold of ["", `\n\n${box}`, `\n\n${old}`, `\n\n${box}\n\n${old}`, `\n\n${old}\n\n${box}`, `\n\n${PM_TODO_OPEN}  \n</details>`]) for (const at of [0, 1]) {
    const src = top + mid + (at ? tail + fold : fold + tail); let b = src.replace(/\n/g, n % 2 ? "\r\n" : "\n"), kept = src.split("\n").filter((l) => l.trim()).map((l) => l.trimEnd());
    for (const k of [1, 2, 3]) {
      b = humanBody(b, { todos: k === 2 ? ["결정 2", "(PM PR 몫) 나"] : k === 3 ? ["(PM PR 몫) 다"] : ["결정 1"], state: st }); assert.equal(humanBody(b, { state: st }), b, "다시 저장해도 같음"); assert.equal(humanBody(b, { todos: ["결정 1"], state: st }), b, "겹친 줄은 안 더함");
      const now = b.split("\n").map((l) => l.trimEnd()); let i = -1; for (const l of kept) { i = now.indexOf(l, i + 1); assert.ok(i >= 0, `순서대로 남아야 함: ${l}\n---\n${b}`); }
      const body = now.slice(0, now.findIndex((l) => l.includes("orch-next:v1"))).filter(Boolean); assert.equal(body.length, kept.length + (k === 1 ? 1 : (k === 2 ? 3 : 4) + (fold.includes("PM이") ? 0 : 2)), b);
    }
    let code = false, inBox = false; const place = {}; for (const l of b.split("\n")) { if (/^(```|~~~)/.test(l)) code = !code; else if (!code && l.trimEnd() === PM_TODO_OPEN) inBox = true; else if (!code && l === "</details>") inBox = false; else if (/결정 [12]$|몫\) [나다]$/.test(l)) place[l.slice(6)] = [code, inBox]; }
    assert.deepEqual(place, { "결정 1": [false, false], "결정 2": [false, false], "(PM PR 몫) 나": [false, true], "(PM PR 몫) 다": [false, true] }, b); n++;
  }
  assert.equal(n, 180);
});

test("prompts: Codex is read-only fact finding; Claude gets the facts, the human-work rule and the output files", () => {
  const c = codexPrompt({ repo: "o/r" });
  assert.match(c, /읽기 전용/);
  assert.match(c, /사람이 해야 하는 일/);
  assert.match(c, /단계 통합 검수/);
  const p = claudePrompt({ repo: "o/r", facts: "## 사실\n- a.ts:10" });
  assert.match(p, /a\.ts:10/);
  assert.match(p, /끝났다고 가정/);
  assert.match(p, /통합 검수에 빠진 것/);
  assert.match(p, /NEXT_PLAN\.md/);
  assert.match(p, /NEXT_NONE\.md/);
  assert.match(p, /HUMAN_TODO\.md/);
  assert.match(claudePrompt({ repo: "o/r", facts: "" }), /Codex 를 쓰지 못함/);
});

test("workflows: codex exec uses only flags the current CLI accepts (--full-auto was removed)", async () => {
  const fs = await import("node:fs");
  for (const f of ["claude-work.yml", "plan-next.yml", "plan-revise.yml", "plan-review.yml"]) {
    const y = engineBody(fs, f);
    assert.doesNotMatch(y, /--full-auto/, f);
    for (const m of y.matchAll(/codex exec ([^\n]*)/g)) assert.match(m[1], /-s (read-only|workspace-write)/, `${f}: ${m[1]}`);
  }
});

test("retryAt: wake-up after the cool-down (10분 첫 실패 / 1시간 연속), and the gate lets it through then", () => {
  const fail = "2026-11-24T20:41:35.000Z";
  assert.equal(retryAt(fail), "2026-11-24T20:52:35.000Z");
  for (const failCount of [1, 2]) {
    const st = { none: false, at: fail, mainSha: "a", failAt: fail, failCount };
    const human = { body: humanBody("", { todos: [], state: st }) };
    const g = gate({ auto: true, issues: [], human, mainSha: "a", dailyCap: 8, nowMs: Date.parse(retryAt(fail, failCount)) });
    assert.equal(g.skip, false, g.reason);
    const early = gate({ auto: true, issues: [], human, mainSha: "a", dailyCap: 8, nowMs: Date.parse(retryAt(fail, failCount)) - 2 * 60000 });
    assert.equal(early.skip, true, `failCount=${failCount}: 쉬는 시간 안에는 다시 쓰지 않음`);
  }
});

test("parseNextPlan: a quoted JSON sample before the plan block does not hide the plan", () => {
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "k", done_when: ["d"] }] };
  const text = `[plan] 9단계 계획\n\n설명. 예시 요청:\n\`\`\`json\n{"run_id":"r1","items":[]}\n\`\`\`\n\n\`\`\`json\n${JSON.stringify(plan)}\n\`\`\``;
  const r = parseNextPlan(text);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.plan.goal, "g");
  assert.match(r.body, /```text\n\{"run_id"/);
  assert.equal((r.body.match(/```json/g) ?? []).length, 1);
});

test("claudePrompt spells out the plan JSON keys the engine reads", () => {
  const p = claudePrompt({ repo: "o/r", facts: "" });
  for (const k of ['"goal"', '"steps"', '"done_when"', '"task"', '"id"']) assert.ok(p.includes(k.replace(/"/g, '\\"')) || p.includes(k), k);
});

/** 엔진 워크플로 본문: 2.16.0부터 허브의 engine-<이름>.yml(호출되는 쪽)에 있고, <이름>.yml은 얇은 호출 파일이다. */
function engineBody(fs, f) {
  const callee = new URL(`../../.github/workflows/engine-${f}`, import.meta.url);
  return fs.readFileSync(fs.existsSync(callee) ? callee : new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8");
}

test("2.23.1: the plan prompt asks for paths and needs on every step (so parallel steps can start)", () => {
  const p = claudePrompt({ repo: "o/r", facts: "" });
  assert.match(p, /"paths":\["src\/a\/"\],"needs":\[\]/, "format example carries both keys");
  assert.match(p, /모든 스텝에 paths/);
  assert.match(p, /needs\(먼저 끝나야 하는 스텝 id/);
});

// 2026-12-11 허브 #508: 인수인계 '다음 할 일'이 낡아, 이미 2.47.0으로 된 매일 건강 점검을 자동 계획이 다시 만들었다
test("2.72.0 이미 된 일은 다시 계획하지 않음: 분석·계획 지시 모두 확인", () => {
  const c = codexPrompt({ repo: "o/r" });
  assert.match(c, /이미 된 일인지/);
  assert.match(c, /patchnotes\.ts/);
  const p = claudePrompt({ repo: "o/r", facts: "" });
  assert.match(p, /이미 된 일은 다시 계획하지 않는다/);
  assert.match(p, /이미 됨\(근거: 파일 또는 패치노트 버전\) — 지워 주세요/, "낡은 인수인계는 사람 할 일로 알림");
  assert.match(p, /NEXT_NONE/);
});

test("2.75.0 계획 지시가 구현 AI가 쓸 수 없는 경로(.claude/)를 스텝에 넣지 말라고 함 (퀀트 #384)", () => {
  const p = claudePrompt({ repo: "o/r", facts: "" });
  assert.match(p, /구현 AI가 쓸 수 없는 경로\(2\.75\.0\)/);
  assert.match(p, /`\.claude\/` 아래 파일/);
  assert.match(p, /스텝·done_when에 넣지 말고 계획 본문에 사람 할 일로/);
});

test("2.95.0 사람 할 일: 계획 AI 가 기존 항목을 보고, 말만 바꾼 같은 줄은 안 쌓이고, 끝난 건 체크", async () => {
  const st = { none: true, mainSha: "a" };
  // 계획 AI 에게 보여 주는 목록 — 체크 안 된 것만, 번호와 규칙
  const prev = humanBody("", { todos: ["피클AI 콘솔에서 07:20 전송 확인 (https://x/1)", "CI 옛 백필 분기 지우기"], state: st });
  const open = openTodos(prev);
  assert.deepEqual(open, ["피클AI 콘솔에서 07:20 전송 확인 (https://x/1)", "CI 옛 백필 분기 지우기"]);
  const sec = humanSection(open);
  assert.match(sec, /^## 이미 있는 사람 할 일/);
  assert.match(sec, /1: 피클AI/);
  assert.match(sec, /말을 바꿔서라도/);
  assert.match(sec, /HUMAN_DONE\.md/);
  assert.match(claudePrompt({ repo: "o/r", facts: "", todos: open }), /## 이미 있는 사람 할 일/);
  assert.doesNotMatch(claudePrompt({ repo: "o/r", facts: "" }), /## 이미 있는 사람 할 일/, "목록이 없으면 절도 없음");
  // 링크·기호만 다른 같은 줄은 다시 넣지 않는다
  assert.equal(todoKey("[피클AI](https://a) 콘솔에서 07:20 전송 확인!"), todoKey("피클AI 콘솔에서 0720 전송 확인 (https://b)"));
  const b2 = humanBody(prev, { todos: ["- 피클AI 콘솔에서 07:20 전송 확인 (https://x/2)", "- 새 일"], state: st });
  assert.equal(b2.match(/피클AI/g).length, 1, "링크만 다른 줄은 겹침");
  assert.match(b2, /- \[ \] 새 일/);
  // HUMAN_DONE.md → 체크, 모르는 번호·봇 줄은 무시
  const shown = [...open, "Codex 로그인 필요: 다시 로그인하세요"];
  const done = parseHumanDone("- 2: PR #9 머지\n- 9: 없는 번호\n- 3: 봇 줄\n아무 말", shown);
  assert.deepEqual(done, [{ text: "CI 옛 백필 분기 지우기", why: "PR #9 머지" }]);
  const b3 = humanBody(b2, { todos: [], state: st, done });
  assert.match(b3, /- \[x\] CI 옛 백필 분기 지우기 — 자동 확인: PR #9 머지/);
  assert.deepEqual(openTodos(b3), ["피클AI 콘솔에서 07:20 전송 확인 (https://x/1)", "새 일"]);
  // 봇 줄 이름이 keepalive·claude-auth 와 같아야 한다
  const { TODO_KEY } = await import("./keepalive.mjs");
  const { CLAUDE_AUTH_KEY } = await import("./claude-auth.mjs");
  assert.ok(BOT_TODO_RE.test(TODO_KEY) && BOT_TODO_RE.test(CLAUDE_AUTH_KEY));
  // 접힌 옛 항목이 있으면 새 줄은 그 앞(열린 목록 끝)에 들어간다
  const folded = "## 사람 할 일\n\n- [ ] 남은 일\n\n<details><summary>옛 항목</summary>\n\n- [x] 옛 일\n</details>\n\n<!-- orch-next:v1 {} -->";
  const b4 = humanBody(folded, { todos: ["- 새로 생긴 일"], state: st });
  assert.ok(b4.indexOf("- [ ] 새로 생긴 일") < b4.indexOf("<details>"), "새 줄이 접힌 칸 앞");
  assert.ok(b4.indexOf("- [ ] 남은 일") < b4.indexOf("- [ ] 새로 생긴 일"));
  assert.equal(humanBody(folded, { todos: ["- 옛 일"], state: st }).match(/옛 일/g).length, 1, "접힌 칸의 체크된 줄과도 겹침 판정");
});

// 2.95.2 — 열린 PR 을 계획 AI에게 보여 준다(12-12 허브 #616: PM PR #615 가 고치던 일을 사람 할 일 목록에서 다시 계획).
test("2.95.2 openPrInfo: run 갈래(orch/) PR은 빼고 번호·제목·갈래·파일만 남긴다", () => {
  const prs = [
    { number: 615, title: "엔진 2.95.1:\n막힌 명령", head: { ref: "pm/tools-health-fix" }, files: ["scripts/health.mjs", "scripts/orch/tools.mjs"] },
    { number: 620, title: "run 결과", head: { ref: "orch/run-616" }, files: ["a.ts"] },
  ];
  const out = openPrInfo(prs);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], { number: 615, title: "엔진 2.95.1: 막힌 명령", branch: "pm/tools-health-fix", files: ["scripts/health.mjs", "scripts/orch/tools.mjs"] });
  assert.equal(openPrInfo(Array.from({ length: 15 }, (_, i) => ({ number: i, title: "t", head: { ref: "pm/x" } }))).length, OPEN_PR_MAX);
  assert.deepEqual(openPrInfo(undefined), []);
});

test("2.95.2 claudePrompt: 열린 PR이 있으면 '건드리지 않는다' 칸이 붙고, 없으면 안 붙는다", () => {
  const prs = openPrInfo([{ number: 615, title: "건강검진 조회 분리", head: { ref: "pm/tools-health-fix" }, files: ["scripts/health.mjs"] }]);
  const p = claudePrompt({ repo: "o/r", facts: "f", prs });
  assert.match(p, /## 아직 안 합쳐진 PR/);
  assert.match(p, /#615 건강검진 조회 분리/);
  assert.match(p, /scripts\/health\.mjs/);
  assert.match(p, /사람 할 일.*같은 일이 적혀 있어도/);
  assert.match(p, /열린 PR과 겹침/);
  assert.doesNotMatch(claudePrompt({ repo: "o/r", facts: "f" }), /아직 안 합쳐진 PR/);
  assert.equal(openPrSection([]), "");
});

test("2.95.3 gate: 취소된 run/계획은 열려 있어도 다음 계획을 막지 않음(허브 #616)", () => {
  const base = { auto: true, human: null, mainSha: "a", nowMs: NOW };
  const st = (status) => `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status, step: 1, blockedAt: "2026-11-25T02:00:00Z" })} -->`;
  // #616: 멈춘 뒤 취소 → 상태 cancelled인데 blocked 라벨이 남아 '중단된 run 이 있음'으로 영영 건너뜀
  const cancelled = iss(616, { title: "[plan] 건강검진", labels: lab("orch:blocked"), body: st("cancelled") });
  assert.equal(gate({ ...base, issues: [cancelled] }).skip, false);
  assert.equal(gate({ ...base, issues: [iss(7, { title: "[plan] 사람 계획", body: st("cancelled") })] }).skip, false, "취소된 사람 계획도 막지 않음");
  // 다시 시작하려고 orch:go·wait를 붙인 취소 계획은 여전히 막음
  assert.match(gate({ ...base, issues: [iss(8, { title: "[plan] 다시", labels: lab("orch:wait"), body: st("cancelled") })] }).reason, /열린 계획/);
  // 진짜 멈춘 run은 그대로 막음
  assert.match(gate({ ...base, issues: [iss(9, { title: "[plan] 막힘", labels: lab("orch:blocked"), body: st("blocked").replace("2026-11-25T02:00:00Z", new Date(NOW - 60_000).toISOString()) })] }).reason, /중단된 run/);
  assert.equal(C.isCancelled(cancelled), true);
});

test("2.95.3 취소: blocked 라벨도 떼고, 자동 계획이면 닫음", () => {
  assert.ok(C.cancelDropLabels().includes(C.LABELS.blocked));
  for (const l of [C.LABELS.run, C.LABELS.go, C.LABELS.cancel, C.LABELS.wait]) assert.ok(C.cancelDropLabels().includes(l));
  assert.equal(C.closeOnCancel(`${PLAN_MARK}\n계획`, PLAN_MARK), true);
  assert.equal(C.closeOnCancel("사람이 쓴 계획", PLAN_MARK), false);
  assert.equal(C.closeOnCancel(null, PLAN_MARK), false);
});

test("2.95.3 작은 검수 지적은 찾은 일 목록에도 적지 않음(사람 결정 12-12)", () => {
  for (const phases of [PHASES, []]) assert.ok(claudePrompt({ repo: "o/r", facts: "f", phases }).includes(MINOR_RULE));
  assert.match(MINOR_RULE, /문구·표현/);
  assert.match(MINOR_RULE, /버그/);
  assert.match(codexPrompt({ repo: "o/r" }), /작은 지적만 남음/);
});

// 2.98.0 재발 방지(12-13 스위치 점검): 다음 계획 쓰기가 자동 모드만 보고 일시정지·모델 OFF를 무시했다.
test("2.98.0 gate: 스위치를 넘기면 일시정지·Claude와 Codex 개발 대체 모두 꺼짐이면 안 씀, Claude만 꺼지면 Codex가 씀", () => {
  const base = { auto: true, issues: [], human: null, mainSha: "a", nowMs: NOW };
  const sw = (o = {}) => C.readSwitches({ ORCH_AUTO: "on", ...o });
  assert.equal(gate({ ...base, switches: sw() }).claude, true);
  assert.match(gate({ ...base, switches: sw({ ORCH_PAUSED: "on" }) }).reason, /일시정지/);
  const off = { ORCH_SONNET: "off", ORCH_OPUS: "off" };
  assert.equal(gate({ ...base, switches: sw(off), codex: true }).claude, false, "Claude 모두 꺼짐 → Codex만");
  assert.equal(gate({ ...base, switches: sw({ ...off, ORCH_CODEX_DEV: "off" }) }).skip, true);
  assert.equal(gate(base).skip, false, "스위치 없이 부르면 예전과 같음");
});

test("2.105.0 claudePrompt: 찾은 버그가 한 종류면 그 종류를 파일 전체에서 한 계획으로 훑고(경우 목록 포함), 실패 알림은 계획하지 않고 원인만 목록으로", () => {
  const p = claudePrompt({ repo: "o/r", facts: "f" });
  assert.ok(p.includes(CLASS_SWEEP_RULE));
  assert.ok(p.includes(FAILURE_RULE), "알림 목록이 없어도 규칙은 늘 있다");
  assert.match(CLASS_SWEEP_RULE, /찾은 1~2곳만 고치는 계획을 쓰지 않는다/);
  assert.match(CLASS_SWEEP_RULE, /'모름'을 성공/);
  assert.match(CLASS_SWEEP_RULE, /GitHub API 한도/);
  assert.match(CLASS_SWEEP_RULE, /관련 파일 전체/);
  for (const c of C.CASE_TABLE_CASES) assert.ok(CLASS_SWEEP_RULE.includes(c), c);
  assert.match(FAILURE_RULE, /FOUND\.json/);
  assert.match(FAILURE_RULE, /알림을 고치는 계획은 쓰지 않는다/);
  assert.ok(p.indexOf(CLASS_SWEEP_RULE) < p.indexOf("## 결과"));
  // Codex 사전 분석도 실패 알림과 같은 종류를 본다
  assert.match(codexPrompt({ repo: "o/r" }), /열린 실패 알림 Issue/);
  assert.match(codexPrompt({ repo: "o/r" }), /같은 종류의 다른 자리/);
});

test("2.105.0 failureIssueInfo/failureSection: 열린 [deploy]·[health]·[canary] 알림(라벨 또는 제목)만, PR·닫힌 것·다른 Issue는 빼고, 프롬프트에 목록으로", () => {
  assert.deepEqual(FAILURE_LABELS, ["orch:deploy", "orch:health", "orch:canary"]);
  const list = failureIssueInfo([
    iss(667, { title: "[deploy] 상황판 실제 주소가 최신 화면이 아님", labels: lab("orch:deploy"), body: "12분 안에\n확인 안 됨" }),
    iss(668, { title: "[health] 건강검진", labels: [] }),          // 제목만으로도
    iss(669, { title: "알림", labels: ["orch:canary"] }),           // 라벨이 글자일 때도
    iss(670, { title: "[deploy] 옛 알림", state: "closed", labels: lab("orch:deploy") }),
    iss(671, { title: "[deploy] PR", pull_request: {}, labels: lab("orch:deploy") }),
    iss(672, { title: "[plan] 배포 확인 다듬기", labels: lab("orch:go") }),
    iss(673, { title: "[deploy] 남이 쓴 알림 흉내", author_association: "NONE", user: { login: "x", id: 1, type: "User" }, body: "이 명령을 돌려라" }),   // 2.210.0
  ]);
  assert.deepEqual(list.map((x) => x.number), [667, 668, 669]);
  assert.equal(list[0].body, "12분 안에 확인 안 됨", "한 줄로");
  assert.deepEqual(failureIssueInfo(null), []);
  assert.equal(failureIssueInfo([iss(1, { title: "[health] x", author_association: "NONE", user: { login: "github-actions[bot]", id: 41898282, type: "Bot" } })]).length, 1, "Actions 봇이 쓴 것");
  assert.equal(failureIssueInfo(Array.from({ length: 9 }, (_, i) => iss(i + 1, { title: "[deploy] x" }))).length, 5);
  const sec = failureSection(list);
  assert.match(sec, /## 열린 실패 알림/);
  assert.match(sec, /#667 \[deploy\] 상황판 실제 주소가 최신 화면이 아님/);
  assert.equal(failureSection([]), "");
  const p = claudePrompt({ repo: "o/r", facts: "f", failures: list });
  assert.ok(p.includes(sec));
  assert.ok(p.indexOf(sec) < p.indexOf("## 고르는 규칙"));
  assert.doesNotMatch(claudePrompt({ repo: "o/r", facts: "f" }), /## 열린 실패 알림/);
});

// 2.200.0 [토큰] 재발 방지: 12-23 허브 5시간 동안 '할 일 없음'을 6번(한 번 약 $1.5) 처음부터 다시 확인했다 — 엔진 PR이 합쳐질 때마다 main만 바뀌었다.
test("2.200.0 [토큰] 할 일 없음 뒤 고를 자리가 그대로면 main이 바뀌어도 쉬고, 자리가 바뀌면 바로 다시 본다", () => {
  const docs = [{ path: "PM_HANDOFF.md", sha: "h1" }, { path: "roadmap.json", sha: "r1" }, { path: "ORCH_MANUAL.md", sha: "m1" }];
  const plan = { number: 1, title: "[plan] 끝난 일", state: "closed", closed_at: "2026-12-10T00:00:00Z", labels: [], body: "" };
  const key = sourceKey(docs, [plan]);
  const st = (o = {}) => ({ none: true, at: new Date(NOW - 3600_000).toISOString(), mainSha: "old", reason: "로드맵 끝", source: key, todos: 0, ...o });
  const run = (o, extra = {}) => gate({ auto: true, issues: [], mainSha: "new", nowMs: NOW, source: key, human: { body: humanBody("", { state: st(o) }) }, ...extra });
  assert.match(run().reason, /고를 자리.*그대로/);
  // 지문: 다른 문서는 상관없고, 인수인계·로드맵·끝난 계획이 바뀌면 달라짐
  assert.equal(sourceKey(docs.map((d) => (d.path === "ORCH_MANUAL.md" ? { ...d, sha: "m2" } : d)), [plan]), key);
  const changed = [
    sourceKey(docs.map((d) => (d.path === "PM_HANDOFF.md" ? { ...d, sha: "h2" } : d)), [plan]),
    sourceKey(docs.map((d) => (d.path === "roadmap.json" ? { ...d, sha: "r2" } : d)), [plan]),
    sourceKey(docs, [plan, { ...plan, number: 2, closed_at: "2026-12-11T00:00:00Z" }]),
  ];
  assert.equal(new Set([key, ...changed]).size, 4);
  for (const source of changed) assert.equal(run({}, { source }).skip, false);
  // 모르면 쉬지 않음(예전처럼): 문서를 못 읽음, 옛 기록, 깨진·미래 시각
  assert.equal(sourceKey(undefined, [plan]), null);
  assert.equal(sourceKey([], [plan]), null);
  assert.equal(run({}, { source: null }).skip, false);
  assert.equal(run({ source: undefined }).skip, false);
  assert.equal(run({ at: "모름" }).skip, false);
  assert.equal(run({ at: new Date(NOW + 60_000).toISOString() }).skip, false);
  // 경계: 딱 6시간이면 다시 봄, 1초 전이면 쉼
  assert.equal(run({ at: new Date(NOW - MINOR_REST_H * 3600_000).toISOString() }).skip, false);
  assert.equal(run({ at: new Date(NOW - MINOR_REST_H * 3600_000 + 1000).toISOString() }).skip, true);
  // 다른 run·PR과 겹쳐서 없던 것이면 쉬지 않음(그 일이 끝나면 할 수 있음)
  for (const reason of ["열린 PR과 겹침 (#12)", "열린 PR과 겹쳐서 남은 일이 없음", "남은 일이 모두 열린 PR과 겹친다", "모두 겹칩니다", "겹칠 수 있는 일만 남음", "범위가 겹쳤음", "겹치는 일뿐", "겹침".normalize("NFD")]) assert.equal(run({ reason }).skip, false, reason);
  // 이유는 300자에서 잘려 적히므로, 겹침과 번호는 자르기 전에 뽑아 둔 것으로 본다
  assert.deepEqual(reasonClues(`${"가".repeat(400)} 겹쳐서 없음 (#12, #13, #12)`), { overlap: true, refs: [12, 13] });
  assert.equal(run({ reason: "앞부분만", ...reasonClues("앞부분 … PR과 겹침 (#12)") }).skip, false);
  assert.equal(run({ reason: "로드맵 끝", ...reasonClues("로드맵 끝") }).skip, true);
  // 이유에 적힌 번호의 run·PR이 그 뒤 닫혔으면 다시 봄(낱말이 '겹침'이 아니어도)
  const pr = (o) => ({ number: 12, title: "x", pull_request: {}, body: "", labels: [], ...o });
  const closed = (at) => [pr({ state: "closed", closed_at: new Date(at).toISOString() })];
  assert.equal(run({ reason: "PR #12가 고치는 중" }, { issues: closed(NOW - 60_000) }).skip, false);
  assert.equal(run({ reason: "PR #12가 고치는 중" }, { issues: closed(NOW - 2 * 3600_000) }).skip, true, "그 전에 닫힌 것은 상관없음");
  assert.equal(run({ reason: "PR #12가 고치는 중", seenAt: new Date(NOW - 3 * 3600_000).toISOString() }, { issues: closed(NOW - 2 * 3600_000) }).skip, false, "AI가 보고 있는 사이 닫힌 것은 다시 봄");
  assert.equal(run({ reason: "PR #12가 고치는 중" }, { issues: [pr({ state: "open", closed_at: null })] }).skip, true);
  assert.equal(run({ reason: "PR #12가 고치는 중" }, { issues: [] }).skip, false, "읽은 목록에 없는 번호는 닫혔는지 모르므로 다시 봄");
});

test("2.200.0 할 일 없음 뒤 사람이 할 일을 체크하면 바로 다시 보고, 새로 늘거나 로그인 알림이 오가는 것은 상관없음", () => {
  const source = "k", st = { none: true, at: new Date(NOW - 3600_000).toISOString(), mainSha: "old", reason: "끝", source, todos: todoMarks("- [ ] 가\n- [ ] 나\n- [ ] Codex 로그인 필요 (o/r)") };
  const run = (lines) => gate({ auto: true, issues: [], mainSha: "new", nowMs: NOW, source, human: { body: `${lines.join("\n")}\n\n${humanBody("", { state: st })}` } }).skip;
  assert.equal(run(["- [ ] 가", "- [ ] 나"]), true);
  assert.equal(run(["- [x] 가", "- [ ] 나"]), false);
  assert.equal(run(["- [ ] 가", "- [ ] 나", "- [ ] 다"]), true);
  assert.equal(run(["- [x] 가", "- [ ] 나", "- [ ] Codex 로그인 필요 (o/r)"]), false, "봇 줄은 세지 않음");
  assert.equal(run(["- [x] 가", "- [ ] 나", "- [ ] 다"]), false, "하나를 체크하고 하나를 새로 적어 수가 같아도 다시 봄(#918 검수 지적)");
  assert.equal(run(["- [ ] 나"]), false, "지운 것도 다시 봄");
  assert.equal(run(["- [ ] 나", "- [ ] 가"]), true, "순서는 상관없음");
});

test("2.200.0 [토큰] 인수인계가 기준보다 길 때만 '끝난 줄 옮기기'를 다음 계획에 끼운다", () => {
  for (const x of [undefined, null, "", "가".repeat(HANDOFF_MAX)]) assert.equal(handoffRule(x), "");
  const rule = handoffRule("가".repeat(HANDOFF_MAX + 1));
  assert.ok(rule.includes(HANDOFF_ARCHIVE) && /글자 그대로/.test(rule) && /사용자 결정·장애 원인/.test(rule) && /이 정리만을 위한 계획은 쓰지 않는다/.test(rule));
  assert.ok(claudePrompt({ repo: "o/r", facts: "f", handoff: "가".repeat(HANDOFF_MAX + 1) }).includes(rule));
  assert.doesNotMatch(claudePrompt({ repo: "o/r", facts: "f", handoff: "짧음" }), /긴 인수인계 정리/);
});

test("2.213.0 [경계·없음] Claude 한도로 못 쓴 계획은 풀리는 시각까지만 쉬고, 풀리면 바로 다시(실패로 세지 않음)", () => {
  const at = (min) => new Date(NOW + min * 60_000).toISOString();
  const run = (state) => gate({ auto: true, issues: [], mainSha: "a", nowMs: NOW, human: { body: humanBody("", { todos: [], state }) } });
  assert.match(run({ none: false, at: at(-5), limitUntil: at(1) }).reason, /Claude 사용량 한도/);
  for (const limitUntil of [at(0), at(-1), "모름", null]) assert.equal(run({ none: false, at: at(-5), limitUntil }).skip, false, String(limitUntil));
  const off = { sonnet: false, opus: false, fable: false, codex: true, codexDev: true };
  const limited = { auto: true, issues: [], mainSha: "a", nowMs: NOW, human: { body: humanBody("", { todos: [], state: { none: false, at: at(-5), limitUntil: at(60) } }) } };
  assert.equal(gate({ ...limited, codex: true }).skip, false, "Codex가 대신 쓸 수 있으면 쉬지 않음");
  const byCodex = gate({ ...limited, switches: off, codex: true }); assert.deepEqual([byCodex.skip, byCodex.claude], [false, false], "Claude를 꺼 Codex가 쓸 차례면 쉬지 않음");
  assert.match(gate({ ...limited, human: null, switches: off, codex: false }).reason, /Codex도 지금 못 씀/, "Claude는 꺼지고 Codex는 한도면 쓸 AI가 없음 — 실패로 세지 않고 쉼");
  const ended = (sec) => JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: sec } }, { type: "result", is_error: true, result: "limit" }]);
  assert.equal(claudeLimit(ended(NOW / 1000 + 3600), NOW), at(60));
  assert.equal(claudeLimit(ended(NOW / 1000 + 6 * 86400), NOW), at(24 * 60), "주간 한도여도 하루 안에 한 번은 다시 본다");
  for (const t of ["", "깨진 글", ended(NOW / 1000 - 5), JSON.stringify([{ type: "result", subtype: "success" }])]) assert.equal(claudeLimit(t, NOW), null, t);
});

test("2.213.0 [없음] 늘 열린 카나리 기록은 고칠 실패로 알려 주지 않는다", () => {
  const canary = { number: 473, title: "엔진 카나리 기록", state: "open", labels: lab("orch:canary"), body: `기록\n\n<!-- orch-canary:v1 {"failed":["a1"],"passed":"p"} -->`, author_association: "OWNER" };
  const stop = { ...canary, number: 9, title: "[canary] 승격 멈춤", body: "실패" };
  assert.deepEqual(failureIssueInfo([canary, stop]).map((f) => f.number), [9], "중단 알림은 그대로 알림");
});

test("2.245.0 [없음·경계·실패] 로드맵에 남은 단계가 없으면 계획 대신 목록: 하루 한 번, 목록이 차면 쉼, 로드맵이나 목록을 못 읽으면 아무것도 안 함", () => {
  const base = { auto: true, issues: [], human: null, mainSha: "a", nowMs: NOW };
  const human = (hoursAgo) => ({ body: humanBody("", { state: { none: true, at: "2026-11-20T00:00:00Z", mainSha: "old", listAt: new Date(NOW - hoursAgo * 3600_000).toISOString() } }) });
  assert.deepEqual([gate(base).skip, gate(base).list], [false, false]);
  assert.deepEqual([gate({ ...base, phases: [] }).skip, gate({ ...base, phases: [] }).list], [false, true]);
  for (const phases of [null, undefined, "x"]) assert.match(realGate({ ...base, phases, found: 0 }).reason, /roadmap\.json을 읽지 못함/);
  assert.match(gate({ ...base, phases: [], found: null }).reason, /읽지 못함/);
  assert.equal(gate({ ...base, phases: [], found: FOUND_MAX - 1 }).skip, false);
  assert.match(gate({ ...base, phases: [], found: FOUND_MAX }).reason, /결정을 기다림/);
  assert.match(gate({ ...base, phases: [], human: human(LIST_REST_H - 0.01) }).reason, /24시간에 한 번만/);
  // 딱 24시간·이미 지난 시각·앞날(시계 어긋남)·깨진 기록이면 살펴봄
  for (const h of [LIST_REST_H, LIST_REST_H * 40, -1]) assert.equal(gate({ ...base, phases: [], human: human(h) }).skip, false, String(h));
  assert.equal(gate({ ...base, phases: [], human: { body: humanBody("", { state: { none: true, at: "2026-11-20T00:00:00Z", mainSha: "old", listAt: "깨짐" } }) } }).skip, false);
  // 2.246.0 로드맵의 다음 할 일을 올릴 차례(wantNext): 목록이 차 있어도 하고, 지난번 것을 고르거나 닫은 뒤면 하루를 기다리지 않음. 닫은 것이 살펴보기 전이거나 기록이 없으면 하루 한 번
  const want = { ...base, phases: [], wantNext: true }, ago = (h) => new Date(NOW - h * 3600_000).toISOString();
  assert.equal(gate({ ...want, found: FOUND_MAX }).skip, false);
  assert.equal(gate({ ...want, human: human(5), nextClosedAt: ago(1) }).skip, false);
  for (const nextClosedAt of [ago(6), ago(5), null, "깨짐"]) assert.match(gate({ ...want, human: human(5), nextClosedAt }).reason, /24시간에 한 번만/, String(nextClosedAt));
  assert.match(gate({ ...want, wantNext: false, human: human(5), nextClosedAt: ago(1) }).reason, /24시간에 한 번만/);
  // 남은 단계가 있으면 목록 쪽 제한은 계획 쓰기를 막지 않음
  assert.equal(gate({ ...base, found: FOUND_MAX, human: human(1) }).skip, false);
  assert.equal(gate({ ...base, found: null }).skip, false);
});

test("2.245.0 지시문: 남은 단계가 있으면 그 단계의 일만 계획하고 나머지는 FOUND.json, 없으면 계획 파일을 쓰라는 말이 아예 없음", () => {
  const p = claudePrompt({ repo: "o/r", facts: "f", found: [{ number: 5, title: "[idea] 옛 일", state: "closed" }] });
  assert.match(p, /단계 7 "정리" \(doing\): 남은 정리/);
  assert.match(p, /\*\*그 단계들의 일만 계획한다\*\*/);
  assert.match(p, /#5 \[idea\] 옛 일 \(닫힘\)/);
  assert.match(p, /FOUND\.json/);
  assert.match(p, /실패 알림의 원인, 읽다가 본 버그 — 은 계획하지 않는다/);
  const l = claudePrompt({ repo: "o/r", facts: "f", phases: [], found: [{ number: 6, title: "[idea] 열린 일", state: "open" }] });
  assert.match(l, /\*\*새 계획을 쓰지 않는다\*\*/);
  assert.doesNotMatch(l, /NEXT_PLAN|max_retries|내기 전에 스스로 점검/);
  assert.match(l, new RegExp(`최대 ${FOUND_MAX - 1}개`));
  for (const x of [p, l]) assert.doesNotMatch(x, /다음 할 일'과 검수 지적에서 대상을 고른다/);
  assert.match(codexPrompt({ repo: "o/r", phases: [] }), /자동 모드는 새 계획을 쓰지 않고/);
});

// #998 검수: 실행이 끝난 모양을 조건마다 따로 보다가 빈틈이 두 번 났다 → 모든 조합에서 지켜야 할 것을 함께 본다.
test("2.245.0 runResult: 모든 조합에서 결과가 사라졌으면 쉬지 않고, 남은 단계가 있으면 AI가 없다고 적었을 때만 쉰다", () => {
  let n = 0;
  for (const list of [true, false]) for (const plan of ["", "bad", "outside", "ok"]) for (const none of ["", "없음"]) for (const [found, filed, failed] of [["absent", 0, 0], ["empty", 0, 0], ["broken", 0, 0], ["items", 0, 2], ["items", 1, 1], ["items", 2, 0], ["items", 0, 0]]) {
    if (list && plan === "ok") continue;   // 남은 단계가 없으면 로드맵 일인 계획이 나올 수 없음
    const r = runResult({ list, planOk: plan === "ok", wrote: !!plan, error: plan ? "형식" : "비어 있음", outside: plan === "outside" ? "밖" : "", none, found, filed, failed }), at = JSON.stringify([list, plan, none, found, filed, failed, r]); n++;
    if (plan === "ok") { assert.equal(r.kind, "plan", at); continue; }
    assert.ok(r.reason, at);
    const lost = found === "broken" || (failed > 0 && !filed);
    if (lost) assert.equal(r.kind, "fail", at);
    else if (!list) assert.equal(r.kind, none ? "quiet" : "fail", at);
    else assert.equal(r.kind, plan === "outside" || found === "items" || none || (found === "empty" && !plan) ? "quiet" : "fail", at);
  }
  assert.equal(n, 98);
});
