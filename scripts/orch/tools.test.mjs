import test from "node:test";
import assert from "node:assert/strict";
import { formatTools, summarizeTools } from "./tools.mjs";
import * as C from "./core.mjs";

const use = (name, input = {}) => ({ type: "tool_use", name, input });
const msgs = [
  { type: "system", subtype: "init" },
  { type: "assistant", message: { content: [{ type: "text", text: "hi" }, use("Read", { file_path: "a" }), use("Skill", { skill: "verification-loop" })] } },
  { type: "assistant", message: { content: [use("Bash", { command: "npm run typecheck 2>&1 | tail" }), use("Bash", { command: "npm test" }), use("Bash", { command: "npm run build" }), use("Bash", { command: "ls" })] } },
  { type: "assistant", message: { content: [use("Task", { subagent_type: "build-error-resolver", prompt: "fix" }), use("Agent", {}), use("Edit", {})] } },
  { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } },
  { type: "result", num_turns: 17 },
];

test("summarizeTools: counts, skills, sub-agents, verification commands", () => {
  const s = summarizeTools(msgs);
  assert.equal(s.counts.Bash, 4);
  assert.deepEqual(s.skills, ["verification-loop"]);
  assert.deepEqual(s.agents, ["build-error-resolver", "general"]);
  assert.deepEqual(s.verify, ["npm typecheck", "npm test", "npm build"]);
  assert.equal(s.turns, 17);
  const line = formatTools(s);
  assert.match(line, /^🧰 도구: Bash 4/);
  assert.match(line, /스킬: `verification-loop`/);
  assert.match(line, /보조 에이전트: `build-error-resolver`, `general`/);
  assert.doesNotMatch(line, /\n/);
});

test("summarizeTools: empty / malformed input is safe", () => {
  assert.equal(formatTools(summarizeTools(null)), "");
  assert.equal(formatTools(summarizeTools([{ type: "assistant", message: { content: "x" } }])), "");
  const none = formatTools(summarizeTools([{ type: "assistant", message: { content: [use("Read")] } }]));
  assert.match(none, /스킬: 없음 \| 보조 에이전트: 없음 \| 검증 명령: 없음/);
});

test("prBody includes the tool line; summary extraction and ECC cell read it back", () => {
  const plan = C.validatePlan({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }).plan;
  const line = formatTools(summarizeTools(msgs));
  const body = C.prBody(5, plan, 1, "## 변경 요약\n- 바꿈", line);
  assert.match(body, /### 도구 사용 \(자동 기록\)\n🧰/);
  assert.equal(C.extractSummary(body).summary, "- 바꿈", "tool section never leaks into the report summary");
  assert.equal(C.eccCell(body), "verification-loop / build-error-resolver, general");
  assert.equal(C.eccCell(C.prBody(5, plan, 1, "s", "🧰 도구: Read 1 | 스킬: 없음 | 보조 에이전트: 없음 | 검증 명령: 없음")), "없음");
  assert.equal(C.eccCell("no record"), "-");
  assert.doesNotMatch(C.prBody(5, plan, 1, "s"), /도구 사용/);
});

test("2.20.0: review prompt no longer names unused review agents but enforces tool-rule violations; verdict comment keeps tools", () => {
  const plan = C.validatePlan({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }).plan;
  for (const p of [C.reviewPrompt(plan, 1, "origin/orch/run-1"), C.reviewPrompt(plan, 1, "origin/orch/run-1", { reviewer: "codex" })]) {
    for (const a of ["code-reviewer", "security-reviewer", "typescript-reviewer", "react-reviewer"]) assert.doesNotMatch(p, new RegExp(a));
    assert.match(p, /## 도구 규칙 위반 \(자동 확인\)` 절이 있으면 FAIL/);
  }
  const rp = C.recheckPrompt(plan, [1], "origin/main");
  assert.doesNotMatch(rp, /code-reviewer/);
  assert.match(C.implementPrompt(plan, 1), /도구 규칙\(필수, 엔진이 실행 기록으로 확인\)/);
  assert.match(C.implementPrompt(plan, 1), /impeccable\/SKILL\.md/);
  const SHA = "a".repeat(40);
  const ACT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
  const tools = "🧰 도구: Task 2 | 스킬: 없음 | 보조 에이전트: `code-reviewer`, `security-reviewer` | 검증 명령: `npm test`";
  const body = C.claudeReviewComment({ sha: SHA, verdict: "PASS", summary: "ok", findings: [], runUrl: "u", tools });
  assert.match(body, /### 도구 사용 \(자동 기록\)\n🧰 .*code-reviewer/);
  assert.equal(C.claudeReviewVerdict([{ user: ACT, body, updated_at: "1" }], SHA).result, "pass");
  assert.doesNotMatch(C.claudeReviewComment({ sha: SHA, verdict: "PASS", summary: "", findings: [], runUrl: "u" }), /도구 사용/);
});

test("prBody shows the implementing model when known", () => {
  const plan = C.validatePlan({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }).plan;
  assert.match(C.prBody(5, plan, 1, "s", "", "opus (검수 2회 실패로 상향)"), /^구현 모델: opus \(검수 2회 실패로 상향\)$/m);
  assert.doesNotMatch(C.prBody(5, plan, 1, "s"), /구현 모델/);
  assert.equal(C.extractSummary(C.prBody(5, plan, 1, "## 변경 요약\n- 바꿈", "", "sonnet (자동(일반 작업))")).summary, "- 바꿈");
});
