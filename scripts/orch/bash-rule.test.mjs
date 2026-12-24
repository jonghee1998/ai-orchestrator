import "./test-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { bashRule, PLAN_BASH, PM_REVIEW_BASH, STEP_REVIEW_BASH, PREREVIEW_BASH, READ_BASH, LOCK_ARG } from "./bash-rule.mjs";
import { reviewPrompt as stepPrompt, recheckPrompt } from "./core.mjs";
import { prereviewPrompt } from "./prereview.mjs";
import { claudePrompt, codexPrompt, recentDone, doneSection, DONE_MAX, failureIssueInfo } from "./plan-next.mjs";
import { reviewPrompt } from "./plan-review.mjs";
import { revisePrompt } from "./plan-revise.mjs";
import { pmReviewPrompt } from "./pm-merge.mjs";
import { selfReviewPrompt } from "./pm-preflight.mjs";

const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] };
const HEAD = "## 셸 명령 (되는 것만 부른다)";
const once = (text, rule) => { assert.equal(text.split(HEAD).length, 2, "한 번만"); assert.ok(text.includes(rule), "그 단계의 목록"); };

test("2.210.0 [경로] 지시에 적은 명령 목록이 워크플로 --allowedTools와 같다(권한은 그대로, 한쪽만 바뀌면 잡음)", () => {
  for (const [file, list] of [["plan-next", PLAN_BASH], ["plan-review", PLAN_BASH], ["plan-revise", PLAN_BASH], ["pm-merge", PM_REVIEW_BASH], ["claude-review", STEP_REVIEW_BASH]]) {
    const y = fs.readFileSync(new URL(`../../.github/workflows/engine-${file}.yml`, import.meta.url), "utf8");
    const lines = y.split("\n").filter((l) => /--allowedTools "/.test(l));
    assert.ok(lines.length > 0, file);
    for (const l of lines) assert.deepEqual([...l.matchAll(/Bash(?:\([^)]*\))?/g)].map((m) => m[0]).sort(), list.map((x) => `Bash(${x}:*)`).sort(), file);
  }
  // 미리 검수는 구현 워크플로 안의 한 단계라 그 단계만 떼어 본다.
  const w = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8");
  const step = w.slice(w.indexOf("prompt: ${{ steps.prereview.outputs.prompt }}"));
  assert.ok(w.includes("prompt: ${{ steps.prereview.outputs.prompt }}"));
  assert.deepEqual([...step.match(/--allowedTools "([^"]*)"/)[1].matchAll(/Bash(?:\([^)]*\))?/g)].map((m) => m[0]).sort(), PREREVIEW_BASH.map((x) => `Bash(${x}:*)`).sort(), "미리 검수");
});

/** claude-code-action 단계마다 claude_args 줄들(워크플로 전부). */
function claudeSteps(dir = new URL("../../.github/workflows/", import.meta.url)) {
  return fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).flatMap((f) => fs.readFileSync(new URL(f, dir), "utf8").split(/\n      - /)
    .filter((s) => s.includes("uses: anthropics/claude-code-action"))
    .map((s) => ({ f, args: (/\n {10}claude_args: >-\n((?: {12}.*(?:\n|$))+)/.exec(s)?.[1] ?? "").split("\n").map((l) => l.trim()).filter(Boolean) })));
}

test("2.247.0 [경로] 계획·검수·PM·회고·아이디어 검수 AI는 모두 목록 밖 명령을 막고, 구현 워크플로(미리 검수 포함)만 acceptEdits다 — 새 단계가 빠뜨려도, 더 넓은 모드로 바꿔도 잡음", () => {
  const steps = claudeSteps();
  const lock = steps.filter((s) => s.args.includes(LOCK_ARG)).map((s) => s.f).sort();
  assert.deepEqual(lock, ["engine-claude-review.yml", "engine-plan-next.yml", "engine-plan-review.yml", "engine-plan-revise.yml", "engine-pm-merge.yml", "engine-pm-unblock.yml", "idea-review.yml", "retro.yml"]);
  for (const { f, args } of steps) {
    const modes = args.filter((l) => /permission-mode|dangerously|add-dir/.test(l));
    assert.deepEqual(modes, [f === "engine-claude-work.yml" ? "--permission-mode acceptEdits" : LOCK_ARG], `${f}: 권한 모드가 없거나 다름`);
  }
});

test("2.247.0 [경계·겹침] 막은 단계의 허용 목록은 상수와 글자까지 같다 — `gh pr view`처럼 한 줄 더하거나 --allowedTools를 두 번 적어도 잡음", () => {
  const LISTS = { "engine-claude-review.yml": STEP_REVIEW_BASH, "engine-pm-merge.yml": PM_REVIEW_BASH };   // 나머지는 계획 쓰기와 같은 목록
  const steps = claudeSteps().filter((s) => s.args.includes(LOCK_ARG));
  assert.equal(steps.length, 8);
  for (const { f, args } of steps) {
    const all = args.join(" ");
    assert.equal(all.match(/--allowed-?tools/gi)?.length, 1, `${f}: 목록은 한 번만`);
    assert.doesNotMatch(all, /--settings(?! \$\{\{ runner\.temp \}\}\/orch-tool-time-settings\.json)|--add-dir/, f);
    const tools = /--allowedTools "([^"]*)"/.exec(all)[1].split(",").filter((t) => !["Task", "Agent"].includes(t)).sort();
    assert.deepEqual(tools, ["Read", "Glob", "Grep", "Write", ...(LISTS[f] ?? PLAN_BASH).map((x) => `Bash(${x}:*)`)].sort(), f);
  }
  // 상수와 워크플로를 함께 넓혀도 잡는다: 막을 때(12-24) 사용자가 허락한 목록을 글자로 못박음. 넓히려면 사용자에게 먼저 묻는다
  assert.deepEqual([PLAN_BASH, PM_REVIEW_BASH, STEP_REVIEW_BASH].map((l) => l.join(", ")), [
    "ls, git log, mkdir",
    "git diff, git log, git show, node, ls, mkdir",
    "git diff, git log, git show, npm test, npm run, npx tsc, node, pytest, python -m pytest, python3, ls, mkdir",
  ]);
});

test("2.247.0 [값] 끄는 스위치: ORCH_CMD_LOCK이 off일 때만 모드를 빼고, 없거나 다른 값이면 막는다", () => {
  const m = /^\$\{\{ vars\.(\w+) != '(\w+)' && '([^']+)' \|\| '' \}\}$/.exec(LOCK_ARG);
  assert.ok(m, "GitHub 식 모양");
  const arg = (v) => (String(v ?? "").toLowerCase() !== m[2] ? m[3] : "");   // GitHub의 글자 비교는 대소문자를 가리지 않고, 없는 변수는 빈 글자
  assert.equal(m[1], "ORCH_CMD_LOCK");
  for (const v of [undefined, "", "on", "0"]) assert.equal(arg(v), "--permission-mode dontAsk", String(v));
  for (const v of ["off", "OFF"]) assert.equal(arg(v), "");
  assert.match(fs.readFileSync(new URL("../../docs/ORCH_MANUAL.md", import.meta.url), "utf8"), /\| `ORCH_CMD_LOCK` \|/, "끄는 법이 문서에 있어야 함");
});

test("2.216.0 [경로·경계] 스텝 검수·재검수·미리 검수 지시에 그 단계의 목록이 한 번 들어가고 Codex에는 없다 — 일부만 되는 npm·npx는 거절 목록에 적지 않는다", () => {
  const refused = (r) => r.split("\n").find((l) => l.startsWith("- 거절되는 것:"));
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"], stop_if: [] }] };
  const review = stepPrompt(plan, 1, "origin/main"), pre = stepPrompt(plan, 1, "abc", { pre: true });
  once(review, bashRule(STEP_REVIEW_BASH));
  once(recheckPrompt(plan, [1], "origin/main"), bashRule(STEP_REVIEW_BASH));
  once(prereviewPrompt(pre, "abc"), bashRule(PREREVIEW_BASH));
  // 목록이 다른 곳에도 있으면 단계마다 다른 허용 목록과 어긋난다(#942 검수: 미리 검수에 npx tsc·npm run을 쓰라는 옛 줄).
  for (const p of [review, recheckPrompt(plan, [1], "origin/main"), prereviewPrompt(pre, "abc")]) assert.doesNotMatch(p, /쓸 수 있는 명령/);
  assert.doesNotMatch(prereviewPrompt(pre, "abc"), /npm run|npx tsc|python -m pytest/);
  for (const o of [{}, { pre: true }]) assert.ok(!stepPrompt(plan, 1, "origin/main", { reviewer: "codex", ...o }).includes(HEAD));
  assert.match(refused(bashRule(STEP_REVIEW_BASH)), /^- 거절되는 것: `gh`·`cp`·`rm`, /);
  assert.match(refused(bashRule(PREREVIEW_BASH)), /^- 거절되는 것: `gh`·`npx`·`cp`·`rm`, /);
  for (const x of READ_BASH) assert.equal(bashRule(PREREVIEW_BASH).split("\n")[1].split(`\`${x}\``).length, 2, `${x} 한 번만`);
  for (const p of [review, recheckPrompt(plan, [1], "origin/main")]) { assert.match(p, /`\.orch\/` 안의 확인용 파일/); assert.doesNotMatch(p, /판정 파일 하나만/, "확인용 파일을 쓰라는 말과 어긋나지 않음"); }
});

test("2.216.0 [경로] 구현 준비가 만드는 미리 검수 지시는 미리 검수 목록을 쓴다", () => {
  const src = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(src, /"review-base\.md"\), (?:pytestRule\()?C\.reviewPrompt\([^\n]*pre: true/);
});

test("2.210.0 [경로] 계획 쓰기·감사·고치기와 PM PR 검수 지시에 그 단계의 목록이 한 번씩 들어가고, Codex가 받는 지시와 올리기 전 검수에는 없다", () => {
  once(claudePrompt({ repo: "o/r", facts: "" }), bashRule(PLAN_BASH));
  once(reviewPrompt({ plan, round: 1, previous: null, reviewer: "claude" }), bashRule(PLAN_BASH));
  once(revisePrompt({ plan, review: { round: 1, findings: [] }, final: false }), bashRule(PLAN_BASH));
  once(pmReviewPrompt({ number: 1, title: "t", body: "b" }), bashRule(PM_REVIEW_BASH));
  for (const [who, text] of [
    ["Codex 감사", reviewPrompt({ plan, round: 1, previous: null, reviewer: "codex" })],
    ["Codex 계획 쓰기", claudePrompt({ repo: "o/r", facts: "", codex: true })],
    ["Codex 계획 고치기", revisePrompt({ plan, review: { round: 1, findings: [] }, final: false, codex: true })],
    ["올리기 전 검수", selfReviewPrompt({ title: "t" })],
  ]) assert.ok(!text.includes(HEAD), who);
});

test("2.210.0 [경계] 되는 명령을 거절 목록에 적지 않는다 — node가 되는 단계는 node로 확인하는 법을, 안 되는 단계는 Issue·PR을 더 볼 수 없다고 적는다", () => {
  const refused = (r) => r.split("\n").find((l) => l.startsWith("- 거절되는 것:"));
  assert.match(refused(bashRule(PLAN_BASH)), /`node`/);
  assert.match(refused(bashRule(PLAN_BASH)), /`gh`·`python3`/);
  assert.doesNotMatch(refused(bashRule(PM_REVIEW_BASH)), /`node`/);
  assert.match(bashRule(PM_REVIEW_BASH), /\.orch\/check\.mjs/);
  assert.doesNotMatch(bashRule(PLAN_BASH), /check\.mjs/);
  assert.match(bashRule(PLAN_BASH), /지시에 적힌 만큼만 볼 수 있다/);
});

test("2.210.0 [경로] 계획을 쓰는 AI와 Codex 분석에게 볼 수 없는 GitHub를 읽으라고 하지 않고, 대신 엔진이 끝난 계획·합친 PM PR 목록을 준다", () => {
  const at = (d) => `2026-12-${d}T01:00:00Z`, lab = (...n) => n.map((name) => ({ name }));
  const plan = (number, d, o = {}) => ({ number, title: `[plan] ${number}`, state: "closed", closed_at: at(d), labels: lab("orch:done"), ...o });
  const pr = (number, d, o = {}) => ({ number, title: `PR ${number}\n둘째 줄`, state: "closed", closed_at: at(d), labels: lab("orch:pm"), pull_request: { merged_at: at(d) }, ...o });
  const done = recentDone([
    plan(1, 20), pr(4, 21),
    plan(2, 22, { state: "open", closed_at: null }), plan(3, 22, { labels: lab("orch:cancel") }), plan(7, 22, { labels: [] }),   // 열림·취소·라벨 없음(남이 쓴 것)
    pr(5, 22, { pull_request: { merged_at: null } }), pr(6, 22, { labels: lab("orch:run") }), pr(8, 22, { labels: [] }),           // 안 합침·스텝 PR(통합 갈래)
    { number: 9, title: "[health] 알림", state: "closed", closed_at: at(22) }, null,
  ]);
  assert.deepEqual(done.map((d) => d.number), [4, 1], "끝난 계획과 합친 PM PR만, 최근 것부터");
  assert.equal(doneSection(done).split("\n")[1], "- 2026-12-21 PR #4 PR 4 둘째 줄");
  assert.deepEqual(recentDone(null), []);
  const many = Array.from({ length: DONE_MAX + 5 }, (_, i) => plan(i, 1, { closed_at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }));
  assert.equal(recentDone(many).length, DONE_MAX); assert.equal(recentDone(many)[0].number, DONE_MAX + 4, "넘치면 오래된 것부터 뺌");
  const failures = failureIssueInfo([{ number: 9, title: "[deploy] 실패", state: "open", labels: lab("orch:deploy"), body: "가".repeat(2000) }]);
  for (const make of [claudePrompt, codexPrompt]) {
    const p = make({ repo: "o/r", facts: "", done, failures });
    assert.ok(p.includes(doneSection(done)) && p.includes("가".repeat(1500)) && !p.includes("가".repeat(1501)), `${make.name}: 끝난 일 목록과 알림 본문 1500자`);
    assert.doesNotMatch(p, /Issue 와 머지된 PR|JSON 을 열어 보고|최근 실패 기록을 읽고/, make.name);
    assert.doesNotMatch(make({ repo: "o/r", facts: "" }), /## 최근 끝난 계획/, "없으면 칸도 없음");
  }
  assert.doesNotMatch(pmReviewPrompt({ number: 1, title: "t", body: "" }, [{ path: "a", body: "CI 실패" }]), /실제 체크 결과/);
});
