import assert from "node:assert/strict";
import test from "node:test";
import { CODEX_GRACE_MS, MIN_RUNS, TOP_N, classify, ideasToFile, limitFromUsage, parseClaude, parseClaudeFromBody, parseCodex, parseCodexFromBody, plan, readState, reportBody, summarizeRepo, totals, weekOf } from "./retro.mjs";
import { LOG_MARK } from "./orch/core.mjs";

test("weekOf: Sunday 01:00 KST window (7 days before it)", () => {
  // 2026-12-06 is a Sunday. 01:00 KST = 2026-12-05T16:00Z.
  assert.deepEqual(weekOf(Date.parse("2026-12-05T16:00:00Z")), { week: "2026-12-06", since: "2026-11-28T16:00:00.000Z", until: "2026-12-05T16:00:00.000Z" });
  assert.equal(weekOf(Date.parse("2026-12-05T15:59:00Z")).week, "2026-11-29");   // Sun 00:59 KST → still last week
  assert.equal(weekOf(Date.parse("2026-12-09T03:00:00Z")).week, "2026-12-06");   // Wednesday → this Sunday's retro
});

test("windowOf is the inverse of weekOf; unfinished older week (≤2 weeks) is resumed first", async () => {
  const { windowOf, unfinishedWeek } = await import("./retro.mjs");
  assert.deepEqual(windowOf("2026-12-06"), weekOf(Date.parse("2026-12-05T16:00:00Z")));
  const st = (week, o = {}) => ({ week, claude: "done", codex: "done", final: true, ...o });
  assert.equal(unfinishedWeek([st("2026-12-06"), st("2026-11-29", { ideasPending: ["가"] })], "2026-12-06"), "2026-11-29");
  assert.equal(unfinishedWeek([st("2026-11-29", { claude: "pending" })], "2026-12-06"), "2026-11-29");
  assert.equal(unfinishedWeek([st("2026-11-29")], "2026-12-06"), null);
  assert.equal(unfinishedWeek([st("2026-11-08", { claude: "pending" })], "2026-12-06"), null);   // 너무 오래된 건 포기
});

test("classify engine log lines (same wording as main.mjs)", () => {
  assert.deepEqual(classify("⛔ **중단** (Step 2): 최종 PR이 main과 충돌해 자동 정리하지 못했습니다 (a.ts)."), ["blocked", "conflict_blocked"]);
  assert.deepEqual(classify("🔀 최종 PR #12이 main과 충돌합니다 (그사이 다른 작업이 반영됨)."), ["conflict"]);
  assert.deepEqual(classify("⏸️ 대기 (Step 1): Claude 사용량 한도 — 12-06(일) 05:00에 재개"), ["limit_hold"]);
  assert.deepEqual(classify("🔁 Step 2 검증 실패: CI 실패(test). Claude에게 수정을 맡겼습니다 (1/3)."), ["verify_fail_ci"]);
  assert.deepEqual(classify("🔁 Step 2 검증 실패: Codex 지적 2건. Claude에게 수정을 맡겼습니다 (1/3)."), ["verify_fail_review"]);
  assert.deepEqual(classify("**수정 2회차 반영** · 구현 모델: claude-sonnet-x"), ["fix_round"]);
  assert.deepEqual(classify("🔁 Codex 한도라 Claude(Opus) 대체 검수를 요청했습니다 (PR #3)."), ["fallback_review"]);
  assert.deepEqual(classify("✅ Step 1 통과 (Claude(Opus) 대체 검수 PASS). Step 2 구현을 맡겼습니다."), []);
  assert.deepEqual(classify("🩺 순찰 보충 (R7): 이벤트가 놓친 일을 순찰이 이어 갔습니다."), ["patrol_catch"]);
  assert.deepEqual(classify("🩺 작업 시간대·일시정지가 풀려 중단 원인 진단(PM)을 부릅니다."), [], "R15 is planned work, not a catch");
  assert.deepEqual(classify("▶️ 자동 반영을 멈추고 사용자 반영 대기로 바꿨습니다."), ["user_merge_wait"]);
  assert.deepEqual(classify("🏁 최종 PR #9을 main에 자동 반영했습니다 (위험 낮음). 완료!"), ["done"]);
  assert.deepEqual(classify("그냥 댓글"), []);
});

const W = { since: "2026-11-28T16:00:00.000Z", until: "2026-12-05T16:00:00.000Z" };
const log = (at, text) => ({ created_at: at, body: `${LOG_MARK}\n${text}` });
test("summarizeRepo: only comments inside the week, plan audits, fix models, reasons", () => {
  const items = [
    { number: 1, title: "[plan] A", html_url: "u1", created_at: "2026-12-01T00:00:00Z", comments: [
      { created_at: "2026-12-01T01:00:00Z", body: "<!-- orch-plan-review:v1 {} -->" },
      { created_at: "2026-12-01T02:00:00Z", body: "<!-- orch-plan-review:v1 {} -->" },
      log("2026-12-01T03:00:00Z", "🚀 시작: 3개 스텝"),
      log("2026-12-02T00:00:00Z", "⛔ **중단** (Step 1): 테스트가 계속 실패"),
      log("2026-12-03T00:00:00Z", "🏁 완료"),
      log("2026-11-20T00:00:00Z", "🏁 완료"),                  // before the week
    ] },
    { number: 2, title: "[run #1] Step 1", pull_request: {}, html_url: "u2", created_at: "2026-12-01T00:00:00Z", comments: [
      log("2026-12-01T05:00:00Z", "**수정 1회차 반영** · 구현 모델: claude-opus-x"),
      log("2026-12-01T06:00:00Z", "**수정 2회차 반영** · 구현 모델: claude-opus-x"),
    ] },
    { number: 3, title: "[plan] old", html_url: "u3", created_at: "2026-11-01T00:00:00Z", comments: [] },
    { number: 4, title: "[plan] 승인 안 됨", html_url: "u4", created_at: "2026-12-02T00:00:00Z", comments: [] },   // 만들기만 한 계획은 시작이 아님
  ];
  const m = summarizeRepo("o/r", items, W.since, W.until);
  assert.equal(m.runsStarted, 1);
  assert.equal(m.runsDone, 1);
  assert.equal(m.plansAudited, 1);
  assert.equal(m.planAuditRounds, 2);
  assert.equal(m.events.blocked, 1);
  assert.equal(m.events.done, 1);
  assert.deepEqual(m.fixModels, { "claude-opus-x": 2 });
  assert.deepEqual(m.reasons, [{ kind: "blocked", reason: "테스트가 계속 실패", url: "u1" }]);
  const t = totals([m, { ...m, repo: "o/s" }]);
  assert.equal(t.runsStarted, 2);
  assert.equal(t.events.fix_round, 4);
  assert.equal(t.events.start, 2);
  assert.equal(t.dataEnough, 2 + 2 >= MIN_RUNS);
  assert.equal(totals([]).dataEnough, false);
});

test("limitFromUsage: reset time only for windows at 100%", () => {
  const now = Date.parse("2026-12-05T16:00:00Z");
  const u = { claude: { fiveHour: { pct: 100, resetsAt: "2026-12-05T18:00:00Z" }, sevenDay: { pct: 40, resetsAt: "2026-12-09T00:00:00Z" } }, codex: { quota: { allowed: true, fiveHour: { pct: 10, resetsAt: null }, weekly: null } } };
  assert.equal(limitFromUsage(u, "claude", now), "2026-12-05T18:00:00.000Z");
  assert.equal(limitFromUsage(u, "codex", now), null);
  assert.equal(limitFromUsage(null, "claude", now), null);
});

const ENV = { CODEX_AUTH_KEY: "x" };
const NOW = Date.parse("2026-12-05T16:05:00Z");
const UNTIL = "2026-12-05T16:00:00.000Z";
test("plan: first run does both; Claude limit → wait; Codex later → re-synthesize; finished → done", () => {
  assert.deepEqual((({ codex, claude, resynth, done }) => ({ codex, claude, resynth, done }))(plan({ state: null, env: ENV, usage: null, nowMs: NOW, weekUntil: UNTIL })), { codex: true, claude: true, resynth: false, done: false });
  const lim = { claude: { fiveHour: { pct: 100, resetsAt: "2026-12-05T20:00:00Z" } } };
  const p = plan({ state: null, env: ENV, usage: lim, nowMs: NOW, weekUntil: UNTIL });
  assert.equal(p.claude, false);
  assert.equal(p.codex, true);
  assert.equal(p.wake, "2026-12-05T20:00:00.000Z");
  const half = { week: "2026-12-06", claude: "done", codex: "pending" };
  const r = plan({ state: half, env: ENV, usage: null, nowMs: NOW + 3600_000, weekUntil: UNTIL });
  assert.equal(r.codex && r.claude && r.resynth, true);
  const noCodex = plan({ state: half, env: { ...ENV, ORCH_CODEX: "off" }, usage: null, nowMs: NOW + 3600_000, weekUntil: UNTIL });
  assert.equal(noCodex.codex || noCodex.claude, false);              // wait for Codex inside the grace period
  const late = plan({ state: half, env: { ...ENV, ORCH_CODEX: "off" }, usage: null, nowMs: Date.parse(UNTIL) + CODEX_GRACE_MS + 1, weekUntil: UNTIL });
  assert.equal(late.claude && !late.resynth, true);                  // grace over → finalize with Claude only
  assert.equal(plan({ state: { claude: "done", codex: "done", final: true }, env: ENV, usage: null, nowMs: NOW, weekUntil: UNTIL }).done, true);
  // Codex 의견은 받았는데 그 뒤 Claude 재종합이 실패(한도)한 경우: 확정 전이라 다시 종합한다(Codex 결과를 기다리지 않음).
  const notSynth = plan({ state: { claude: "done", codex: "done" }, env: ENV, usage: null, nowMs: NOW, weekUntil: UNTIL });
  assert.equal(notSynth.done, false);
  assert.equal(notSynth.claude && !notSynth.resynth && !notSynth.codex, true);
  assert.equal(plan({ state: null, env: { ...ENV, ORCH_PAUSED: "on" }, usage: null, nowMs: NOW, weekUntil: UNTIL }).claude, false);
});

test("parse results: at most Top 5, empty proposals allowed, bad roles dropped", () => {
  const top = Array.from({ length: 7 }, (_, i) => `병목 ${i}`);
  const c = parseClaude(JSON.stringify({ summary: "요약", dataEnough: true, roles: [{ role: "구현", top }, { role: "기타", top: ["x"] }], proposals: [], agree: "", disagree: "" }));
  assert.equal(c.roles.length, 1);
  assert.equal(c.roles[0].top.length, TOP_N);
  assert.deepEqual(c.proposals, []);
  assert.deepEqual(ideasToFile(c, { dataEnough: true }), []);
  assert.equal(parseClaude("not json"), null);
  const x = parseCodex(JSON.stringify({ roles: [{ role: "PM", bottlenecks: ["a"], proposals: ["b"] }], notes: "n" }));
  assert.deepEqual(x, { roles: [{ role: "PM", bottlenecks: ["a"], proposals: ["b"] }], notes: "n" });
});

test("ideasToFile: only 'now' proposals with enough data, up to 5 (2 is fine)", () => {
  const props = (n, pr = "now") => Array.from({ length: n }, (_, i) => ({ title: `개선 ${i}`, role: "운영", why: "w", how: "h", priority: pr }));
  const enough = { dataEnough: true };
  assert.equal(ideasToFile({ dataEnough: true, proposals: [...props(2), ...props(3, "later")] }, enough).length, 2);
  assert.equal(ideasToFile({ dataEnough: true, proposals: props(7) }, enough).length, 5);
  assert.deepEqual(ideasToFile({ dataEnough: false, proposals: props(3) }, enough), []);
  assert.deepEqual(ideasToFile({ dataEnough: true, proposals: props(3) }, { dataEnough: false }), []);   // 실제 집계가 부족하면 Claude 판단과 무관하게 등록 안 함
  assert.deepEqual(ideasToFile({ dataEnough: true, proposals: props(3) }, undefined), []);
});

test("fileIdeas: a failed post stays pending (retry later), successes are not repeated", async () => {
  const { fileIdeas } = await import("./retro.mjs");
  const props = ["가", "나", "다"].map((title) => ({ title, role: "운영", why: "w", how: "h", priority: "now" }));
  let n = 100;
  const post = async (b) => { if (b.title.includes("나")) throw Object.assign(new Error("x"), { status: 503 }); return { number: n++ }; };
  assert.deepEqual(await fileIdeas(props, "u", post), { filed: [100, 101], pending: ["나"] });
  const again = await fileIdeas(props, "u", async () => { throw new Error("should not post"); }, [{ number: 7, title: "[idea] 가", body: "회고: u" }, { number: 8, title: "[idea] 나", body: "u" }, { number: 9, title: "[idea] 다", body: "u" }]);
  assert.deepEqual(again, { filed: [7, 8, 9], pending: [] });   // 겹친 실행이 이미 올린 것은 다시 만들지 않음
  assert.equal(plan({ state: { claude: "done", codex: "done", final: true, ideasPending: ["나"] }, env: ENV, usage: null, nowMs: NOW, weekUntil: UNTIL }).done, false);
});

test("ideaToNudge: one unreviewed open idea older than 20 minutes", async () => {
  const { ideaToNudge } = await import("./retro.mjs");
  const at = (min) => new Date(NOW - min * 60_000).toISOString();
  assert.equal(ideaToNudge([{ number: 1, state: "open", created_at: at(60), reviewed: true }, { number: 2, state: "open", created_at: at(5), reviewed: false }, { number: 3, state: "open", created_at: at(30), reviewed: false }], NOW), 3);
  assert.equal(ideaToNudge([{ number: 4, state: "closed", created_at: at(60), reviewed: false }], NOW), null);
});

test("report keeps state and saved results for the next run (and no raw '<' or '-->' breakouts)", () => {
  const data = { week: "2026-12-06", ...W, metrics: { total: totals([]), repos: [], checkProjects: "" } };
  const claude = { summary: "요약 <b>", dataEnough: false, roles: [{ role: "PM", top: ["감사 3라운드 -->"] }], proposals: [], agree: "", disagree: "" };
  const codex = { roles: [{ role: "PM", bottlenecks: ["x"], proposals: [] }], notes: "" };
  const body = reportBody({ data, state: { week: "2026-12-06", claude: "done", codex: "done", final: true, ideas: [] }, claude, codex, runUrl: "r", ideas: [] });
  assert.equal(readState(body).week, "2026-12-06");
  assert.deepEqual(parseClaudeFromBody(body), claude);
  assert.deepEqual(parseCodexFromBody(body), codex);
  assert.match(body, /데이터 부족/);
  assert.match(body, /개선할 병목이 없어/);
  const marks = body.split("\n").filter((l) => l.startsWith("<!-- orch-retro"));
  assert.equal(marks.length, 2);
  for (const l of marks) assert.equal(l.indexOf("-->"), l.length - 3);
});

test("2.24.0: the report lists tools unused for 30 days (removal candidates) per project, before the metrics", () => {
  const toolUsage = [{ repo: "o/a", candidates: [{ kind: "skill", name: "tdd-workflow" }], watching: [], used: [] }];
  const data = { week: "2026-12-06", ...W, metrics: { total: totals([]), repos: [], checkProjects: "" }, toolUsage };
  const body = reportBody({ data, state: { week: "2026-12-06", claude: "pending", codex: "pending" }, claude: null, codex: null, runUrl: "r", ideas: [] });
  assert.match(body, /### 30일 동안 안 쓴 도구 \(뺄 후보\)\n[^\n]*\n- \*\*o\/a\*\*: 뺄 후보 스킬 `tdd-workflow`/);
  assert.ok(body.indexOf("30일 동안 안 쓴 도구") < body.indexOf("### 지표 (전체)"));
  const old = reportBody({ data: { ...data, toolUsage: undefined }, state: { week: "2026-12-06", claude: "pending", codex: "pending" }, claude: null, codex: null, runUrl: "r", ideas: [] });
  assert.doesNotMatch(old, /30일 동안/, "older saved data without tool usage still renders");
});
