import test from "node:test";
import assert from "node:assert/strict";
import { parseToolLine, countUses, unusedTools, unusedSection, RECORD_START } from "./tool-usage.mjs";
import { formatTools } from "./tools.mjs";
import { prBody } from "./core.mjs";

const DAY = 24 * 3600 * 1000;
const line = formatTools({ counts: { Edit: 3, Skill: 1 }, skills: ["impeccable", "verification-loop"], agents: ["build-error-resolver", "general"], verify: ["npm test"], failed: [], turns: 9 });
const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"], stop_if: [] }] };

test("parseToolLine reads back exactly what prBody writes (skills, agents; 'general' is not a tool)", () => {
  const body = prBody(12, plan, 1, "요약", line, "opus");
  assert.deepEqual(parseToolLine(body), { skills: ["impeccable", "verification-loop"], agents: ["build-error-resolver"] });
  assert.equal(parseToolLine("no tool line"), null);
});

test("countUses counts only engine step PRs in the window", () => {
  const now = Date.parse("2027-02-01T00:00:00Z");
  const since = new Date(now - 30 * DAY).toISOString();
  const prs = [
    { body: prBody(1, plan, 1, "s", line), created_at: "2027-01-20T00:00:00Z" },
    { body: prBody(2, plan, 1, "s", line), created_at: "2026-12-01T00:00:00Z" }, // 기간 밖
    { body: `사람 PR\n### 도구 사용 (자동 기록)\n${line}`, created_at: "2027-01-21T00:00:00Z" }, // 엔진 스텝 PR 아님
  ];
  assert.deepEqual(countUses(prs, since), { skills: { impeccable: 1, "verification-loop": 1 }, agents: { "build-error-resolver": 1 }, prs: 1 });
});

test("unusedTools: unused for 30 days after recording and install -> candidate; younger -> watching; used -> kept", () => {
  const installed = [
    { kind: "skill", name: "impeccable", installedAt: "2026-11-01T00:00:00Z" },
    { kind: "skill", name: "tdd-workflow", installedAt: "2026-11-01T00:00:00Z" },
    { kind: "agent", name: "react-build-resolver", installedAt: "2027-01-25T00:00:00Z" },
  ];
  const uses = { skills: { impeccable: 2 }, agents: {} };
  const r = unusedTools({ installed, uses, nowMs: Date.parse("2027-02-01T00:00:00Z") });
  assert.deepEqual(r.used, [{ kind: "skill", name: "impeccable", count: 2 }]);
  assert.deepEqual(r.candidates.map((t) => t.name), ["tdd-workflow"]);
  assert.deepEqual(r.watching.map((t) => [t.name, t.days]), [["react-build-resolver", 7]]);
});

test("unusedTools: nothing is a candidate before 30 days of recording exist (record start 2.20.0)", () => {
  const installed = [{ kind: "skill", name: "tdd-workflow", installedAt: "2026-10-01T00:00:00Z" }];
  const early = unusedTools({ installed, uses: {}, nowMs: Date.parse(RECORD_START) + 29 * DAY });
  assert.equal(early.candidates.length, 0);
  assert.equal(early.watching[0].days, 29);
  const later = unusedTools({ installed, uses: {}, nowMs: Date.parse(RECORD_START) + 31 * DAY });
  assert.deepEqual(later.candidates.map((t) => t.name), ["tdd-workflow"]);
  // 설치일을 모르면(커밋 100개 초과 등) 기록 시작부터 센다
  assert.equal(unusedTools({ installed: [{ kind: "skill", name: "x", installedAt: null }], uses: {}, nowMs: Date.parse(RECORD_START) + 31 * DAY }).candidates.length, 1);
});

test("unusedSection lists candidates and watching per repo; empty when nothing to say", () => {
  const s = unusedSection([
    { repo: "o/a", candidates: [{ kind: "skill", name: "tdd-workflow" }], watching: [{ kind: "agent", name: "react-build-resolver", days: 3 }], used: [] },
    { repo: "o/b", candidates: [], watching: [], used: [{ kind: "skill", name: "impeccable", count: 1 }] },
    { repo: "o/c", error: "도구 기록 읽기 실패" },
  ]);
  assert.match(s, /### 30일 동안 안 쓴 도구 \(뺄 후보\)/);
  assert.match(s, /\*\*o\/a\*\*: 뺄 후보 스킬 `tdd-workflow` · 지켜보는 중 에이전트 `react-build-resolver`\(3일째\)/);
  assert.doesNotMatch(s, /o\/b/);
  assert.match(s, /o\/c\*\*: \(도구 기록 읽기 실패\)/);
  assert.equal(unusedSection([{ repo: "o/b", candidates: [], watching: [], used: [] }]), "");
  assert.equal(unusedSection(undefined), "");
});
