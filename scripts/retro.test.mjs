import "./orch/test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { FALLBACK_WHY, fallbackWhy, opsWarnings, summarizeActions, CODEX_GRACE_MS, MIN_RUNS, TOP_N, classify, ideasToFile, limitFromUsage, parseClaude, parseClaudeFromBody, parseCodex, parseCodexFromBody, plan, readState, reportBody, summarizeRepo, totals, weekOf } from "./retro.mjs";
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
  assert.deepEqual(classify("🩺 일시정지가 풀려 중단 원인 진단(PM)을 부릅니다."), [], "R15 is planned work, not a catch");
  assert.deepEqual(classify("🩺 일시정지·사용량 한도가 풀려 중단 원인 진단(PM)을 부릅니다."), [], "R15 (2.214.0 wording) is planned work, not a catch");
  assert.deepEqual(classify("⏸️ PM 진단 대기: 진단할 AI가 모두 사용량 한도라 12-23 16:00에 한도가 풀리면 원인 진단(PM)을 부릅니다."), ["limit_hold"], "2.214.0 PM wait note counts as a limit hold");
  assert.deepEqual(classify("▶️ 자동 반영을 멈추고 사용자 반영 대기로 바꿨습니다."), ["user_merge_wait"]);
  assert.deepEqual(classify("🏁 최종 PR #9을 main에 자동 반영했습니다 (위험 낮음). 완료!"), ["done"]);
  assert.deepEqual(classify("그냥 댓글"), []);
});

test("2.95.5 classify: 엔진 수정 로그 4종", () => {
  for (const s of [
    "**수정 2회차 반영** · 구현 모델: claude-sonnet-x",
    "**재검수 수정 1회차 반영** · 구현 모델: claude-opus-x",
    "**CI 실패 수정 1회차 반영** · 구현 모델: claude-sonnet-x",
    "**최종 PR 검수 지적 수정 3회차 반영** · 구현 모델: claude-opus-x",
    "**CI 실패 수정 12회차 반영**",
  ]) assert.deepEqual(classify(s), ["fix_round"], s);
  for (const s of [
    "**main 충돌 해결 반영** · 구현 모델: x",
    "CI 실패 수정 1회차 반영",
    "**다른 수정 1회차 반영**",
    "🔍 최종 PR CI 실패를 고쳐 푸시했습니다. Claude가 최종 PR 전체를 다시 검수하고, CI까지 통과하면 반영합니다 (최종 PR #5).",
  ]) assert.deepEqual(classify(s), [], s);
});

const W = { since: "2026-11-28T16:00:00.000Z", until: "2026-12-05T16:00:00.000Z" };
// 2.157.0: 진행 기록은 믿는 작성자(저장소 소유자) 것만, 감사 기록은 Actions 봇이 쓴 판정 기록(round·hash)만 센다.
const OWNER = { login: "o", id: 1, type: "User" };
const BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const log = (at, text) => ({ user: OWNER, created_at: at, body: `${LOG_MARK}\n${text}` });
test("2.95.5 summarizeRepo: CI·최종 PR 수정도 모델별로", () => {
  const items = [{ number: 7, title: "[run #2] Step 1", pull_request: {}, html_url: "u7", created_at: "2026-12-01T00:00:00Z", comments: [
    log("2026-12-01T01:00:00Z", "**재검수 수정 1회차 반영** · 구현 모델: claude-opus-x"),
    log("2026-12-01T02:00:00Z", "**CI 실패 수정 1회차 반영** · 구현 모델: claude-sonnet-x"),
    log("2026-12-01T03:00:00Z", "**최종 PR 검수 지적 수정 1회차 반영** · 구현 모델: claude-opus-x"),
    log("2026-12-01T04:00:00Z", "**CI 실패 수정 2회차 반영**"),
    log("2026-11-20T00:00:00Z", "**CI 실패 수정 1회차 반영** · 구현 모델: claude-sonnet-x"),   // 기간 밖
  ] }];
  const m = summarizeRepo("o/r", items, W.since, W.until);
  assert.equal(m.events.fix_round, 4);
  assert.deepEqual(m.fixModels, { "claude-opus-x": 2, "claude-sonnet-x": 1, unknown: 1 });
});
test("summarizeRepo: only comments inside the week, plan audits, fix models, reasons", () => {
  const items = [
    { number: 1, title: "[plan] A", html_url: "u1", created_at: "2026-12-01T00:00:00Z", comments: [
      { user: BOT, created_at: "2026-12-01T01:00:00Z", body: '<!-- orch-plan-review:v1 {"round":1,"hash":"h1","verdict":"REVISE"} -->' },
      { user: BOT, created_at: "2026-12-01T02:00:00Z", body: '<!-- orch-plan-review:v1 {"round":2,"hash":"h2","verdict":"OK"} -->' },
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

const ENV = { ALLOW_RUN: "true", CODEX_AUTH_KEY: "x" };
const NOW = Date.parse("2026-12-05T16:05:00Z");
const UNTIL = "2026-12-05T16:00:00.000Z";
test("plan: first run does both; Claude limit → wait; Codex later → re-synthesize; finished → done", () => {
  assert.deepEqual((({ codex, claude, resynth, done }) => ({ codex, claude, resynth, done }))(plan({ state: null, env: ENV, usage: null, nowMs: NOW, weekUntil: UNTIL })), { codex: true, claude: true, resynth: false, done: false });
  const lim = { claude: { fiveHour: { pct: 100, resetsAt: "2026-12-05T20:00:00Z" } } };
  const p = plan({ state: null, env: ENV, usage: lim, nowMs: NOW, weekUntil: UNTIL });
  assert.equal(p.claude, false);
  assert.equal(p.codex, true);
  assert.match(p.why, /Claude 한도\(~2026-12-05T20:00:00/);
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
  assert.equal(plan({ state: null, env: { ...ENV, ALLOW_RUN: "false" }, usage: null, nowMs: NOW, weekUntil: UNTIL }).claude, false);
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

// ---------------------------------------------------------------- 2.26.2: 순찰 실행 집계
const runAt = (event, created_at, conclusion = "success", status = "completed", html_url = "https://example.test/run") => ({ event, status, conclusion, created_at, html_url });
const dayStart = (i) => new Date(Date.parse(W.since) + i * 24 * 3600 * 1000);
const inDay = (i, min = 0) => new Date(dayStart(i).getTime() + min * 60_000).toISOString();

test("patrol: summarizePatrol keeps only schedule/repository_dispatch runs inside the window", async () => {
  const { summarizePatrol, PATROL_PER_DAY } = await import("./retro.mjs");
  assert.equal(PATROL_PER_DAY, 72);
  const runs = [
    runAt("schedule", inDay(0, 5)),
    runAt("repository_dispatch", inDay(1, 5)),
    runAt("push", inDay(1, 6)),                              // 다른 event
    runAt("workflow_dispatch", inDay(1, 7)),
    runAt("schedule", "2026-11-28T15:59:59.000Z"),           // since 전
    runAt("schedule", W.until),                              // until 은 제외
    runAt("schedule", W.since),                              // since 는 포함
  ];
  const p = summarizePatrol("o/a", runs, W.since, W.until);
  assert.equal(p.repo, "o/a");
  assert.equal(p.scheduled, 2);
  assert.equal(p.dispatched, 1);
  assert.equal(p.success, 3);
});

test("patrol: failed counts failure·startup_failure·timed_out, cancelled is separate, in-progress runs are not results", async () => {
  const { summarizePatrol } = await import("./retro.mjs");
  const runs = [
    runAt("schedule", inDay(0, 1), "failure", "completed", "https://example.test/f1"),
    runAt("schedule", inDay(0, 2), "startup_failure", "completed", "https://example.test/f2"),
    runAt("repository_dispatch", inDay(0, 3), "timed_out", "completed", "https://example.test/f3"),
    runAt("schedule", inDay(0, 4), "cancelled"),
    runAt("repository_dispatch", inDay(0, 5), "skipped"),
    runAt("schedule", inDay(0, 6), null, "in_progress"),
    runAt("repository_dispatch", inDay(0, 7), "success", "queued"),   // 진행 중이면 conclusion 이 있어도 안 셈
    runAt("schedule", inDay(0, 8), "success"),
  ];
  const p = summarizePatrol("o/a", runs, W.since, W.until);
  assert.equal(p.scheduled, 5);
  assert.equal(p.dispatched, 3);
  assert.equal(p.success, 1);
  assert.equal(p.failed, 3);
  assert.equal(p.cancelled, 2);
  assert.deepEqual(p.failLinks, ["https://example.test/f1", "https://example.test/f2", "https://example.test/f3"]);
  assert.equal(p.days[0].ok, 1);
  const many = Array.from({ length: 8 }, (_, i) => runAt("schedule", inDay(2, i), "failure", "completed", `https://example.test/x${i}`));
  assert.equal(summarizePatrol("o/a", many, W.since, W.until).failLinks.length, 5);
});

test("patrol: 7 daily windows from since; 36 successes (schedule+dispatch) is enough, 35 is short", async () => {
  const { summarizePatrol } = await import("./retro.mjs");
  const runs = [];
  for (let i = 0; i < 20; i++) runs.push(runAt("schedule", inDay(0, i)));
  for (let i = 0; i < 16; i++) runs.push(runAt("repository_dispatch", inDay(0, 100 + i)));   // day 0: 36
  for (let i = 0; i < 35; i++) runs.push(runAt(i % 2 ? "schedule" : "repository_dispatch", inDay(1, i)));   // day 1: 35
  for (let i = 0; i < 72; i++) runs.push(runAt("schedule", inDay(2, i * 20)));   // day 2: 72
  for (let i = 0; i < 40; i++) runs.push(runAt("schedule", inDay(3, i), "failure"));   // day 3: failures only
  const p = summarizePatrol("o/a", runs, W.since, W.until);
  assert.equal(p.days.length, 7);
  assert.deepEqual(p.days.map((d) => d.start), Array.from({ length: 7 }, (_, i) => dayStart(i).toISOString()));
  assert.deepEqual(p.days.map((d) => d.ok), [36, 35, 72, 0, 0, 0, 0]);
  assert.ok(!p.shortDays.includes(dayStart(0).toISOString()), "36 is not short");
  assert.ok(p.shortDays.includes(dayStart(1).toISOString()), "35 is short");
  assert.deepEqual(p.shortDays, [1, 3, 4, 5, 6].map((i) => dayStart(i).toISOString()));
});

test("patrol: empty runs → all zero, every day is short", async () => {
  const { summarizePatrol } = await import("./retro.mjs");
  const p = summarizePatrol("o/a", [], W.since, W.until);
  assert.deepEqual({ ...p, days: undefined, shortDays: undefined }, { repo: "o/a", scheduled: 0, dispatched: 0, success: 0, failed: 0, cancelled: 0, days: undefined, shortDays: undefined, failLinks: [] });
  assert.equal(p.days.length, 7);
  assert.equal(p.shortDays.length, 7);
});

test("patrol: patrolSection omitted for old data, shows error/partial/short days/fail links", async () => {
  const { patrolSection } = await import("./retro.mjs");
  assert.equal(patrolSection(undefined), "");
  assert.equal(patrolSection([]), "");
  const days = Array.from({ length: 7 }, (_, i) => ({ start: dayStart(i).toISOString(), ok: 40 }));
  const sec = patrolSection([
    { repo: "o/a", scheduled: 70, dispatched: 60, success: 120, failed: 2, cancelled: 1, days, shortDays: [dayStart(1).toISOString(), dayStart(3).toISOString()], failLinks: ["https://example.test/f1", "https://example.test/f2"] },
    { repo: "o/b", scheduled: 72, dispatched: 72, success: 144, failed: 0, cancelled: 0, days, shortDays: [], failLinks: [] },
    { repo: "o/c", error: "순찰 기록 읽기 실패" },
    { repo: "o/d", partial: true, scheduled: 1000, dispatched: 10, success: 900, failed: 0, cancelled: 0, days, shortDays: [dayStart(5).toISOString()], failLinks: [] },
  ]);
  assert.match(sec, /^### 순찰 실행 \(하루 72번 예정\)\n/);
  assert.match(sec, /하루 = 일요일 01:00 KST 부터 24시간씩\(날짜는 구간이 시작하는 KST 날짜, 01:00 시작\)\. 부족한 날 = 정기\+지킴이 합쳐 완료·성공한 실행이 36번 미만인 날\(일시정지였던 시간은 빼고 셈\)\./);
  assert.match(sec, /\| 저장소 \| 정기 \| 지킴이 \| 성공 \/ 실패 \/ 취소 \| 부족한 날 \|/);
  assert.match(sec, /\| o\/a \| 70 \| 60 \| 120 \/ 2 \/ 1 \| 11\/30, 12\/2 \|/);   // KST M/D
  assert.match(sec, /\| o\/b \| 72 \| 72 \| 144 \/ 0 \/ 0 \| 없음 \|/);
  assert.match(sec, /\| o\/c \| 읽기 실패 \|/);
  const dRow = sec.split("\n").find((l) => l.startsWith("| o/d"));
  assert.match(dRow, /o\/d \(일부만 집계\)/);
  assert.match(dRow, /판정 보류/);
  assert.doesNotMatch(dRow, /12\/4/, "partial rows do not claim short days");
  assert.match(sec, /- 실패 실행 \(o\/a\): \[1\]\(https:\/\/example\.test\/f1\) \[2\]\(https:\/\/example\.test\/f2\)/);
  assert.ok(!sec.includes("<") && !sec.includes("-->"));
});

test("patrol: reportBody puts the patrol table after the overall metrics and before per-repo metrics", async () => {
  const { patrolSection } = await import("./retro.mjs");
  const patrol = [{ repo: "o/a", scheduled: 1, dispatched: 1, success: 2, failed: 0, cancelled: 0, days: [], shortDays: [], failLinks: [] }];
  const st = { week: "2026-12-06", claude: "pending", codex: "pending" };
  const body = reportBody({ data: { week: "2026-12-06", ...W, metrics: { total: totals([]), repos: [], checkProjects: "", patrol } }, state: st, claude: null, codex: null, runUrl: "r", ideas: [] });
  assert.ok(patrolSection(patrol));
  const i = body.indexOf("### 순찰 실행");
  assert.ok(i > body.indexOf("### 지표 (전체)") && i < body.indexOf("저장소별 지표"));
  const old = reportBody({ data: { week: "2026-12-06", ...W, metrics: { total: totals([]), repos: [], checkProjects: "" } }, state: st, claude: null, codex: null, runUrl: "r", ideas: [] });
  assert.doesNotMatch(old, /### 순찰 실행/);
});

// 가짜 fetch: 저장소별 이벤트별 실행 수를 정해 두고 요청 URL 을 기록한다.
function fakeFetch({ counts = {}, fail = {} } = {}) {
  const urls = [];
  const fn = async (url) => {
    urls.push(String(url));
    const u = new URL(String(url));
    const repo = /\/repos\/([^/]+\/[^/]+)\//.exec(u.pathname)?.[1];
    if (fail[repo]) return { ok: false, status: fail[repo], headers: { get: () => null }, text: async () => "FAKE_BODY_SECRET_TEXT", json: async () => ({}) };
    const event = u.searchParams.get("event");
    const page = Number(u.searchParams.get("page"));
    const total = counts[`${repo}:${event}`] ?? 0;
    const n = Math.max(0, Math.min(100, total - (page - 1) * 100));
    const created = (u.searchParams.get("created") ?? "").split("..")[0];
    const workflow_runs = Array.from({ length: n }, () => ({ event, status: "completed", conclusion: "success", created_at: created, html_url: "https://example.test/r" }));
    return { ok: true, status: 200, headers: { get: (k) => (k.toLowerCase() === "content-type" ? "application/json" : null) }, json: async () => ({ workflow_runs }), text: async () => "" };
  };
  return { fn, urls };
}
const REG = { engine: { canaryRepo: "o/sandbox" }, projects: [{ repo: "o/a" }, { repo: "o/sandbox" }, { repo: "o/b" }] };
const FAKE_TOKEN = "fake-token-value-xyz";
async function withFetch(f, body) {
  const orig = globalThis.fetch;
  globalThis.fetch = f;
  try { return await body(); } finally { globalThis.fetch = orig; }
}

test("patrol: collectPatrol skips the canary and queries both events with the encoded created range", async () => {
  const { collectPatrol } = await import("./retro.mjs");
  const { fn, urls } = fakeFetch({ counts: { "o/a:schedule": 3, "o/a:repository_dispatch": 2, "o/b:schedule": 1 } });
  const res = await withFetch(fn, () => collectPatrol(FAKE_TOKEN, REG, W.since, W.until, () => {}));
  assert.deepEqual(res.map((r) => r.repo), ["o/a", "o/b"]);
  assert.ok(!urls.some((u) => u.includes("o/sandbox")), "canary is never requested");
  const created = `created=${encodeURIComponent(`${W.since}..${W.until}`)}`;
  for (const repo of ["o/a", "o/b"]) {
    const mine = urls.filter((u) => u.includes(`/repos/${repo}/`));
    assert.ok(mine.length >= 2, repo);
    assert.ok(mine.every((u) => u.includes("/actions/workflows/orchestrator.yml/runs") && u.includes(created)), repo);
    assert.ok(mine.some((u) => u.includes("event=schedule")), repo);
    assert.ok(mine.some((u) => u.includes("event=repository_dispatch")), repo);
  }
  assert.equal(res[0].scheduled, 3);
  assert.equal(res[0].dispatched, 2);
  assert.equal(res[1].scheduled, 1);
  assert.ok(!res[0].partial && !res[1].partial);
});

test("patrol: a query that fills 10 pages (1000 runs) marks the repo partial and page 11 is never requested", async () => {
  const { collectPatrol } = await import("./retro.mjs");
  const { fn, urls } = fakeFetch({ counts: { "o/a:schedule": 1500, "o/b:schedule": 999 } });
  const res = await withFetch(fn, () => collectPatrol(FAKE_TOKEN, REG, W.since, W.until, () => {}));
  assert.equal(res[0].partial, true);
  assert.equal(res[0].scheduled, 1000);
  assert.ok(urls.some((u) => u.includes("page=10")));
  assert.ok(!urls.some((u) => u.includes("page=11")));
  assert.ok(!res[1].partial, "999 runs is complete");
});

test("patrol: one repo failing (404) keeps the others; the log has the status but no body or token", async () => {
  const { collectPatrol } = await import("./retro.mjs");
  const { fn } = fakeFetch({ counts: { "o/b:schedule": 2 }, fail: { "o/a": 404 } });
  const logs = [];
  const res = await withFetch(fn, () => collectPatrol(FAKE_TOKEN, REG, W.since, W.until, (...a) => logs.push(a.join(" "))));
  assert.deepEqual(res[0], { repo: "o/a", error: "순찰 기록 읽기 실패" });
  assert.equal(res[1].repo, "o/b");
  assert.equal(res[1].scheduled, 2);
  const all = logs.join("\n");
  assert.match(all, /\[retro\] patrol o\/a: 404/);
  assert.ok(!all.includes("FAKE_BODY_SECRET_TEXT") && !all.includes(FAKE_TOKEN));
});

test("patrol: buildRetroData stores collectPatrol's result in metrics.patrol (JSON round trip) and the report shows it", async () => {
  const { collectPatrol, buildRetroData } = await import("./retro.mjs");
  const { fn } = fakeFetch({ counts: { "o/a:schedule": 3, "o/b:repository_dispatch": 1 } });
  const patrol = await withFetch(fn, () => collectPatrol(FAKE_TOKEN, REG, W.since, W.until, () => {}));
  const repos = [summarizeRepo("o/a", [], W.since, W.until)];
  const w = { week: "2026-12-06", ...W };
  const data = buildRetroData(w, { repos, checkProjects: "점검", toolUsage: [], patrol });
  assert.equal(data.metrics.patrol, patrol);
  assert.deepEqual(data.metrics.total, totals(repos));
  assert.equal(data.metrics.repos, repos);
  assert.equal(data.metrics.checkProjects, "점검");
  assert.equal(data.week, "2026-12-06");
  assert.deepEqual(data.toolUsage, []);
  const back = JSON.parse(JSON.stringify(data));
  assert.deepEqual(back.metrics.patrol, patrol);
  const body = reportBody({ data: back, state: { week: "2026-12-06", claude: "pending", codex: "pending" }, claude: null, codex: null, runUrl: "r", ideas: [] });
  assert.match(body, /### 순찰 실행 \(하루 72번 예정\)/);
  assert.match(body, /\| o\/a \| 3 \| 0 \|/);
});

// 2.27.0: 엔진 댓글만 세던 회고가 퀀트의 순찰 부족(하루 72번 중 1~3번)과 실행 실패를 못 봤다 — 재발 방지.
test("summarizeActions: failures by workflow, cancelled, patrol per day vs 72 (out-of-window and duplicates dropped)", async () => {
  const { summarizeActions, PATROL_PER_DAY } = await import("./retro.mjs");
  const at = (d, h = 3) => new Date(Date.parse(W.since) + d * 86400000 + h * 3600000).toISOString();
  const patrol = (d, i, ev = "schedule") => ({ id: `p${d}-${i}-${ev}`, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: ev, conclusion: "success", created_at: at(d) });
  const runs = [
    ...Array.from({ length: 70 }, (_, i) => patrol(0, i)),                       // 0일째: 70회 (충분)
    ...Array.from({ length: 2 }, (_, i) => patrol(1, i)),                        // 1일째: 2회 (모자람)
    ...Array.from({ length: 40 }, (_, i) => patrol(2, i, "repository_dispatch")), // 지킴이가 깨운 것도 순찰
    { id: "w1", name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "workflow_run", conclusion: "success", created_at: at(3) }, // 순찰 아님
    { id: "f1", name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "failure", created_at: at(3), html_url: "u1" },
    { id: "f1", name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "failure", created_at: at(3), html_url: "u1" },   // 중복
    { id: "f2", name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "pull_request_target", conclusion: "startup_failure", created_at: at(4) },
    { id: "f3", name: "claude-review", path: ".github/workflows/claude-review.yml", event: "workflow_dispatch", conclusion: "timed_out", created_at: at(5) },
    { id: "c1", name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "cancelled", created_at: at(5) },
    { id: "old", name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "failure", created_at: "2026-11-01T00:00:00Z" },   // 기간 밖
  ];
  const a = summarizeActions(runs, W.since, W.until);
  assert.deepEqual(a.failed, { ci: 1, orchestrator: 1, "claude-review": 1 });
  assert.equal(a.cancelled, 1);
  assert.deepEqual(a.failLinks, ["u1"]);
  assert.equal(a.patrol.runs, 112);
  assert.equal(a.patrol.expected, 7 * PATROL_PER_DAY);
  assert.deepEqual(a.patrol.byDay, [70, 2, 40, 0, 0, 0, 0]);
  assert.equal(a.patrol.lowDays, 5);   // 2회·0회 날들(40회는 절반 넘음)
});

test("a Quant-like week (patrol 1~3/day, plans stopping) shows warnings, metrics rows, and counts as enough data", async () => {
  const { summarizeActions } = await import("./retro.mjs");
  const at = (d) => new Date(Date.parse(W.since) + d * 86400000 + 3600000).toISOString();
  const runs = [];
  for (let d = 0; d < 7; d++) for (let i = 0; i < 2; i++) runs.push({ id: `${d}-${i}`, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "schedule", conclusion: "success", created_at: at(d) });
  for (let i = 0; i < 4; i++) runs.push({ id: `cf${i}`, name: "claude-review", path: ".github/workflows/claude-review.yml", event: "workflow_dispatch", conclusion: "failure", created_at: at(i) });
  const quant = { ...summarizeRepo("o/quant", [], W.since, W.until), actions: summarizeActions(runs, W.since, W.until) };
  const quiet = { ...summarizeRepo("o/pd", [], W.since, W.until), actions: summarizeActions([...Array(7 * 72)].map((_, i) => ({ id: i, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "schedule", conclusion: "success", created_at: new Date(Date.parse(W.since) + i * 20 * 60000).toISOString() })), W.since, W.until) };
  const t = totals([quant, quiet]);
  assert.equal(t.runsStarted + t.runsDone, 0);
  assert.equal(t.dataEnough, true, "a broken week must not be dismissed as '데이터 부족'");
  assert.equal(t.patrolLowDays, 7);
  assert.equal(t.actionsFailed, 4);
  assert.equal(t.warnings.length, 2);
  assert.match(t.warnings[0], /o\/quant: 순찰이 절반도 못 돈 날 7일 \(14\/504회\)/);
  assert.match(t.warnings[1], /o\/quant: 실행 실패 4건 \(claude-review 4 · 마지막 2일에는 없음\)/);
  assert.equal(totals([quiet]).warnings.length, 0, "a healthy repo raises nothing");
  assert.equal(totals([quiet]).dataEnough, false);
  const data = { week: "2026-12-06", ...W, metrics: { total: t, repos: [quant, quiet], checkProjects: "" } };
  const body = reportBody({ data, state: { week: "2026-12-06", claude: "pending", codex: "pending" }, claude: null, codex: null, runUrl: "", ideas: [] });
  assert.match(body, /⚠️ 운영 경고/);
  assert.match(body, /\| 순찰 실행 \/ 기대 \(절반도 못 돈 날\) \| 518 \/ 1008 \(7일\) \|/);
  assert.match(body, /\| 실행 실패 \/ 취소 \(Actions\) \| 4 \/ 0 \|/);
  assert.match(body, /o\/quant\*\*.*순찰 14\/504 · 실행 실패 claude-review 4/);
  // 실패한 저장소 읽기도 경고로 남긴다(조용히 0으로 보이지 않게).
  assert.match(totals([{ ...summarizeRepo("o/x", [], W.since, W.until), actionsError: "읽기 실패" }]).warnings[0], /o\/x: Actions 실행 기록을 못 읽음/);
});

test("prompts tell both reviewers about Actions failures and patrol coverage", async () => {
  const { codexPrompt, claudePrompt } = await import("./retro.mjs");
  const data = { week: "w", ...W, metrics: { total: totals([]), repos: [] } };
  for (const p of [codexPrompt(data), claudePrompt(data, null, "")]) { assert.match(p, /patrol=순찰 실행 수/); assert.match(p, /운영 경고\(warnings\)가 있으면 운영 병목 1순위/); }
});

test("loadActions asks per status (avoids the 1000-run cap) plus patrol events; a repo without the patrol file is fine", async () => {
  const { loadActions } = await import("./retro.mjs");
  const asked = [];
  const gh = { all: async (p) => { asked.push(p); if (p.includes("event=repository_dispatch")) throw Object.assign(new Error("nf"), { status: 404 }); return p.includes("status=failure") ? [{ id: 1, name: "ci", path: "x/ci.yml", event: "push", conclusion: "failure", created_at: W.since, html_url: "u", extra: "dropped" }] : []; } };
  const runs = await loadActions(gh, W.since, W.until);
  assert.deepEqual([...runs], [{ id: 1, name: "ci", path: "x/ci.yml", event: "push", conclusion: "failure", created_at: W.since, html_url: "u", workflow_id: undefined, head_branch: undefined, head_repository: undefined }]);
  assert.deepEqual(runs.missing, [], "nothing unread");
  assert.equal(asked.filter((p) => p.startsWith("/actions/runs?status=")).length, 4);
  assert.ok(asked.every((p) => p.includes(`created=${encodeURIComponent(`${W.since}..${W.until}`)}`)));
  assert.ok(asked.some((p) => p.startsWith("/actions/workflows/orchestrator.yml/runs?event=schedule")));
  await assert.rejects(loadActions({ all: async () => { throw Object.assign(new Error("x"), { status: 500 }); } }, W.since, W.until));
});

test("loadRepo attaches Actions numbers to each repo; an Actions read error is kept, not hidden", async () => {
  const { loadRepo } = await import("./retro.mjs");
  const fail = { id: 9, name: "ci", path: "x/ci.yml", event: "push", conclusion: "failure", created_at: W.since };
  const ok = await loadRepo("t", "o/r", W.since, W.until, () => ({ get: async () => [], all: async (p) => (p.includes("status=failure") ? [fail] : []) }));
  assert.deepEqual(ok.actions.failed, { ci: 1 });
  const bad = await loadRepo("t", "o/r", W.since, W.until, () => ({ get: async () => [], all: async (p) => { if (p.startsWith("/actions")) throw Object.assign(new Error("x"), { status: 403 }); return []; } }));
  assert.equal(bad.actions, undefined);
  assert.equal(bad.actionsError, "읽기 실패");
});

test("2.157.0 [경로] loadRepo가 댓글 작성자를 남겨 믿는 기록이 통계에 들어감(남의 흉내는 빠짐)", async () => {
  const { loadRepo } = await import("./retro.mjs");
  const plan = { number: 1, title: "[plan] A", html_url: "u1", created_at: "2026-12-01T00:00:00Z", comments: 2 };
  const cs = [
    { user: { ...OWNER, extra: "x" }, created_at: "2026-12-03T00:00:00Z", body: `${LOG_MARK}\n🏁 완료` },
    { user: { login: "stranger", id: 99, type: "User" }, created_at: "2026-12-03T01:00:00Z", body: `${LOG_MARK}\n🏁 완료` },
  ];
  const gh = () => ({ all: async (p) => (p.startsWith("/issues?") ? [structuredClone(plan)] : []), get: async (p) => (p.startsWith("/issues/comments?") ? cs.map((c) => ({ issue_url: "https://api.github.com/repos/o/r/issues/1", ...c })) : null) });
  const m = await loadRepo("t", "o/r", W.since, W.until, gh);
  assert.equal(m.runsDone, 1);
  assert.equal(m.events.done, 1);
});

test("2.157.0 [경계] loadRepo 기간 끝: 딱 끝 시각(until) 댓글은 빼고, 1초 전 댓글은 셈(이미 지난 시각은 다음 주 몫)", async () => {
  const { loadRepo } = await import("./retro.mjs");
  const plan = { number: 1, title: "[plan] A", html_url: "u1", created_at: "2026-12-01T00:00:00Z", comments: 2 };
  const before = new Date(Date.parse(W.until) - 1000).toISOString();
  const cs = [
    { user: OWNER, created_at: before, body: `${LOG_MARK}\n🏁 완료` },
    { user: OWNER, created_at: W.until, body: `${LOG_MARK}\n🏁 완료` },
  ];
  const gh = () => ({ all: async (p) => (p.startsWith("/issues?") ? [structuredClone(plan)] : []), get: async (p) => (p.startsWith("/issues/comments?") ? cs.map((c) => ({ issue_url: "https://api.github.com/repos/o/r/issues/1", ...c })) : null) });
  const m = await loadRepo("t", "o/r", W.since, W.until, gh);
  assert.equal(m.events.done, 1);
});

// 2.27.0: 회고가 제안만 쌓고 아무도 움직이지 않던 문제 — 계획 초안·주인 알림·다음 주 반영률로 막는다.
test("'now' proposals carry a draft plan into the [idea] body (goal, steps, files)", async () => {
  const { ideaBody, fileIdeas } = await import("./retro.mjs");
  const c = parseClaude(JSON.stringify({ summary: "s", roles: [], proposals: [{ title: "순찰 보강", role: "운영", why: "w", how: "h", priority: "now", goal: "순찰이 하루 72번 돈다", steps: ["지킴이 추가", "테스트", "", "문서", "a", "b", "c", "d"], files: ["scripts/keeper.mjs", "`x`"] }] }));
  const p = c.proposals[0];
  assert.equal(p.steps.length, 6, "empty steps dropped, at most 6");
  const body = ideaBody(p, "https://r/1");
  assert.match(body, /### 계획 초안/);
  assert.match(body, /- 목표: 순찰이 하루 72번 돈다/);
  assert.match(body, /\n1\. 지킴이 추가\n2\. 테스트\n3\. 문서/);
  assert.match(body, /- 바꿀 곳: `scripts\/keeper\.mjs`, `x`/);
  assert.match(body, /계획 안 함\(not planned\)/);
  // 예전 형식(초안 없음)도 그대로 올라간다.
  assert.doesNotMatch(ideaBody({ title: "t", role: "PM", why: "w", how: "h" }, "u"), /계획 초안/);
  const posted = [];
  await fileIdeas([p], "https://r/1", async (b) => { posted.push(b); return { number: 1 }; });
  assert.match(posted[0].body, /### 계획 초안/, "fileIdeas uses the draft-plan body");
  const { claudePrompt } = await import("./retro.mjs");
  assert.match(claudePrompt({ week: "w", ...W, metrics: { total: totals([]), repos: [] } }, null, ""), /계획 초안을 붙인다: goal/);
});

test("adoption: last retro's ideas → done·moving·dropped·untouched, and 2 zero weeks in a row warn", async () => {
  const { adoptionOf, adoptionLine, adoptionWarning } = await import("./retro.mjs");
  const ideas = [
    { number: 1, state: "closed", state_reason: "completed", refs: 0 },
    { number: 2, state: "open", refs: 2 },
    { number: 3, state: "closed", state_reason: "not_planned", refs: 0 },
    { number: 4, state: "open", refs: 0 },
  ];
  const a = adoptionOf("2026-11-29", ideas, null);
  assert.deepEqual([a.total, a.done, a.moving, a.dropped, a.untouched, a.adopted, a.zeroWeeks], [4, 1, 1, 1, 1, 2, 0]);
  assert.equal(adoptionLine(a), "지난 회고(2026-11-29) 제안 반영 2/4: 반영 1 · 계획·PR 진행 1 · 접음 1 · 손 안 댐 1 (#4)");
  assert.equal(adoptionWarning(a), "");
  const z1 = adoptionOf("w1", [{ number: 5, state: "open", refs: 0 }], { zeroWeeks: 0 });
  assert.equal(z1.zeroWeeks, 1);
  assert.equal(adoptionWarning(z1), "", "one quiet week is not yet a warning");
  const z2 = adoptionOf("w2", [{ number: 6, state: "open", refs: 0 }], { zeroWeeks: z1.zeroWeeks });
  assert.match(adoptionWarning(z2), /2주 연속 하나도 반영되지 않았어요/);
  assert.equal(adoptionOf("w3", [], { zeroWeeks: 5 }).zeroWeeks, 0, "a week with no ideas resets the streak");
  assert.equal(adoptionLine(adoptionOf("w", [], null)), "");
});

test("loadAdoption reads the latest earlier retro's ideas and their state (timeline refs only for open ones)", async () => {
  const { loadAdoption } = await import("./retro.mjs");
  const mark = (st) => `x\n<!-- orch-retro:v1 ${JSON.stringify(st)} -->`;
  const retros = [
    { number: 50, body: mark({ week: "2026-12-06", claude: "done", final: true, ideas: [99] }) },   // 이번 주 자신 — 제외
    { number: 40, body: mark({ week: "2026-11-29", claude: "done", final: true, ideas: [11, 12], adoption: { zeroWeeks: 1 } }) },
    { number: 30, body: mark({ week: "2026-11-22", claude: "done", final: true, ideas: [1] }) },
    { number: 31, pull_request: {}, body: mark({ week: "2026-12-01", ideas: [7] }) },
  ];
  const asked = [];
  const gh = {
    get: async (p) => { asked.push(p); return p === "/issues/11" ? { state: "open" } : { state: "open" }; },
    all: async (p) => { asked.push(p); return p === "/issues/11/timeline" ? [{ event: "cross-referenced" }, { event: "labeled" }] : []; },
  };
  const a = await loadAdoption(gh, "2026-12-06", retros);
  assert.equal(a.week, "2026-11-29");
  assert.deepEqual([a.total, a.moving, a.untouched, a.zeroWeeks], [2, 1, 1, 0]);
  assert.ok(!asked.some((p) => p.includes("/99") || p.includes("/1/") || p.endsWith("/1") || p.includes("/7")));
  assert.equal(await loadAdoption(gh, "2026-12-06", [retros[0]]), null);
});

test("report shows adoption line, its table row, and the 2-week warning; decision note mentions the owner", async () => {
  const { adoptionOf, decisionNote } = await import("./retro.mjs");
  const adoption = adoptionOf("2026-11-29", [{ number: 4, state: "open", refs: 0 }], { zeroWeeks: 1 });
  const data = { week: "2026-12-06", ...W, metrics: { total: totals([]), repos: [], checkProjects: "", adoption } };
  const body = reportBody({ data, state: { week: "2026-12-06", claude: "pending", codex: "pending" }, claude: null, codex: null, runUrl: "", ideas: [] });
  assert.match(body, /⚠️ 운영 경고[\s\S]*2주 연속/);
  assert.match(body, /지난 회고\(2026-11-29\) 제안 반영 0\/1/);
  assert.match(body, /\| 지난 제안 반영 \(반영·진행 \/ 전체\) \| 0 \/ 1 \|/);
  const note = decisionNote("jh", [7, 8], adoption);
  assert.match(note, /^@jh 이번 주 회고 제안 2개가 결정을 기다려요: #7, #8/);
  assert.match(note, /⚠️ 회고 제안이 2주 연속/);
  assert.equal(decisionNote("jh", [], adoption), "");
});

test("afterIdeas: saves adoption for next week, comments once to the owner when final with ideas, retries after a failure", async () => {
  const { afterIdeas, adoptionOf } = await import("./retro.mjs");
  const posts = [];
  const gh = { post: async (p, b) => { posts.push([p, b.body]); return {}; } };
  const adoption = adoptionOf("w", [{ number: 1, state: "open", refs: 0 }], null);
  const st = { final: true, ideas: [5] };
  await afterIdeas(gh, 9, st, "jh", adoption);
  assert.deepEqual(st.adoption, { zeroWeeks: 1, adopted: 0, total: 1 });
  assert.equal(posts.length, 1);
  assert.equal(posts[0][0], "/issues/9/comments");
  assert.match(posts[0][1], /^@jh /);
  await afterIdeas(gh, 9, st, "jh", adoption);
  assert.equal(posts.length, 1, "only once");
  const notFinal = { final: false, ideas: [5] };
  await afterIdeas(gh, 9, notFinal, "jh", null);
  assert.equal(posts.length, 1);
  const bad = { final: true, ideas: [5] };
  await afterIdeas({ post: async () => { throw Object.assign(new Error("x"), { status: 502 }); } }, 9, bad, "jh", null);
  assert.equal(bad.notified, undefined, "failed comment is retried next run");
});

test("wiring: prepare reads Actions + adoption into the metrics; publish calls afterIdeas after filing", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./retro.mjs", import.meta.url), "utf8");
  const fn = (name) => src.slice(src.indexOf(`async function ${name}(`), src.indexOf("\n}\n", src.indexOf(`async function ${name}(`)));
  assert.match(fn("prepare"), /adoption = await loadAdoption\(gh, w\.week, recent, env\.GITHUB_REPOSITORY\)/);
  assert.match(fn("prepare"), /const data = buildRetroData\(w, \{ repos, checkProjects, toolUsage, patrol \}\);\n  data\.metrics\.adoption = adoption;/);
  assert.match(fn("loadRepo"), /if \(runs\.missing\?\.length\) m\.actions\.missing = runs\.missing;/, "partial Actions reads reach the report");
  assert.match(fn("loadRepo"), /if \(runs\.capped\?\.length\) m\.actions\.capped = runs\.capped;/, "capped Actions reads reach the report");
  const pub = fn("publish");
  assert.ok(pub.indexOf("await fileInto(") < pub.indexOf("await afterIdeas(") && pub.indexOf("await afterIdeas(") < pub.indexOf("reportBody("), "afterIdeas runs after filing and before the body is saved (so state.notified/adoption are kept)");
});

test("review fix: one rejected status filter keeps the other counts; all rejected is a read error", async () => {
  const { loadActions } = await import("./retro.mjs");
  const gh = { all: async (p) => { if (p.includes("status=startup_failure")) throw Object.assign(new Error("422"), { status: 422 }); return p.includes("status=failure") ? [{ id: 1, name: "ci", path: "ci.yml", event: "push", conclusion: "failure", created_at: W.since }] : []; } };
  const runs = await loadActions(gh, W.since, W.until);
  assert.equal(runs.length, 1, "failure runs survive a rejected startup_failure filter");
  assert.deepEqual(runs.missing, ["startup_failure"], "the unread status is kept so the report can say so");
  const { opsWarnings } = await import("./retro.mjs");
  const ok = { patrol: { runs: 504, expected: 504, lowDays: 0 }, failed: {}, cancelled: 0 };
  assert.deepEqual(opsWarnings([{ repo: "o/a", actions: ok }]), [], "complete data, no warning");
  assert.match(opsWarnings([{ repo: "o/a", actions: { ...ok, missing: ["failure"] } }]).join(" "), /o\/a: Actions 기록 일부를 못 읽음\(failure\)/, "partial read is a warning, not a silent zero");
  await assert.rejects(loadActions({ all: async (p) => { if (p.includes("status=")) throw Object.assign(new Error("x"), { status: 500 }); return []; } }, W.since, W.until));
});

test("review fix: adoption ignores backlinks from retro reports and decision notes; counts plans/PRs", async () => {
  const { followRefs, loadAdoption } = await import("./retro.mjs");
  const retroSrc = { event: "cross-referenced", source: { issue: { number: 40, title: "[retro] 2026-11-29 주간 회고", labels: [{ name: "orch:retro" }] } } };
  const planSrc = { event: "cross-referenced", source: { issue: { number: 77, title: "[plan] 하기", labels: [{ name: "orch:plan" }] } } };
  assert.equal(followRefs([retroSrc], new Set([40])), 0);
  assert.equal(followRefs([{ ...retroSrc, source: { issue: { number: 40 } } }], new Set([40])), 0, "by number even without labels");
  assert.equal(followRefs([{ event: "cross-referenced", source: { issue: { number: 3, title: "[retro] x" } } }]), 0, "by title");
  assert.equal(followRefs([retroSrc, planSrc, { event: "connected" }, { event: "labeled" }], new Set([40])), 2);
  // 다른 프로젝트 저장소의 같은 번호 [plan]은 후속(번호 비교는 허브 저장소일 때만)
  const other = { event: "cross-referenced", source: { issue: { number: 40, title: "[plan] y", repository: { full_name: "o/quant" } } } };
  const hubSame = { event: "cross-referenced", source: { issue: { number: 40, repository_url: "https://api.github.com/repos/O/Hub" } } };
  assert.equal(followRefs([other], new Set([40]), "o/hub"), 1, "other repo same number counts");
  assert.equal(followRefs([hubSame], new Set([40]), "o/hub"), 0, "hub retro by number (repository_url, case-insensitive)");
  const mark = (st) => `x\n<!-- orch-retro:v1 ${JSON.stringify(st)} -->`;
  const retros = [{ number: 40, labels: [{ name: "orch:retro" }], body: mark({ week: "2026-11-29", claude: "done", final: true, ideas: [11] }) }];
  const gh = { get: async () => ({ state: "open" }), all: async () => [retroSrc, { event: "cross-referenced", source: { issue: { number: 40 } } }] };
  const a = await loadAdoption(gh, "2026-12-06", retros);
  assert.deepEqual([a.moving, a.untouched], [0, 1], "only the retro's own mentions → still untouched");
});

test("review fix: a failed decision note keeps the week unfinished so prepare retries it; late-filed ideas get one too", async () => {
  const { afterIdeas, unfinishedWeek } = await import("./retro.mjs");
  const bad = { week: "2026-11-29", claude: "done", final: true, ideas: [5] };
  await afterIdeas({ post: async () => { throw Object.assign(new Error("x"), { status: 502 }); } }, 9, bad, "jh", null);
  assert.equal(bad.notifyPending, true);
  assert.equal(unfinishedWeek([bad], "2026-12-06"), "2026-11-29");
  assert.equal(plan({ state: bad, env: {}, usage: null, nowMs: Date.parse("2026-12-06T12:00:00Z"), weekUntil: "2026-12-05T15:00:00Z" }).done, false);
  const posts = [];
  await afterIdeas({ post: async (p, b) => { posts.push(p); return {}; } }, 9, bad, "jh", null);
  assert.deepEqual([posts.length, bad.notified, bad.notifyPending], [1, true, undefined]);
  assert.equal(unfinishedWeek([bad], "2026-12-06"), null);
  const old = { week: "2026-11-29", claude: "done", final: true, ideas: [5] };   // 2.27.0 전 상태(표시 없음)는 다시 묻지 않음
  assert.equal(unfinishedWeek([old], "2026-12-06"), null);
  const src = fs.readFileSync(new URL("./retro.mjs", import.meta.url), "utf8");
  const prep = src.slice(src.indexOf("async function prepare()"), src.indexOf("const p = plan({ state, env, usage"));
  assert.match(prep, /state\.ideasPending\?\.length \|\| state\.notifyPending/, "prepare handles a pending note before its early returns");
  assert.match(prep, /afterIdeas\(gh, issue\.number, s,/);
  assert.match(prep, /delete s\.notified/, "late ideas re-open the note");
});

test("review fix: an unreadable idea stays in the total as '못 읽음' and the zero-week streak is held, not reset", async () => {
  const { adoptionOf, adoptionLine, loadAdoption, afterIdeas } = await import("./retro.mjs");
  const mark = (st) => `x\n<!-- orch-retro:v1 ${JSON.stringify(st)} -->`;
  const retros = [{ number: 40, body: mark({ week: "2026-11-29", claude: "done", final: true, ideas: [11, 12], adoption: { zeroWeeks: 1 } }) }];
  const gh = { get: async (p) => { if (p === "/issues/12") throw Object.assign(new Error("x"), { status: 502 }); return { state: "open" }; }, all: async () => [] };
  const a = await loadAdoption(gh, "2026-12-06", retros);
  assert.deepEqual([a.total, a.untouched, a.unknown, a.adopted], [2, 1, 1, 0], "failed read is kept in the denominator");
  assert.equal(a.zeroWeeks, 1, "incomplete data: streak held at the previous value (not +1, not 0)");
  assert.match(adoptionLine(a), /반영 0\/2: .* · 일부 못 읽음 1 \(#12\)$/);
  // 전부 못 읽으면: 반영률 줄은 남고(분모 2), zeroWeeks는 앞 값 유지 → afterIdeas가 0으로 덮지 않는다
  const all = await loadAdoption({ get: async () => { throw Object.assign(new Error("x"), { status: 502 }); }, all: async () => [] }, "2026-12-06", retros);
  assert.deepEqual([all.total, all.unknown, all.zeroWeeks], [2, 2, 1]);
  assert.notEqual(adoptionLine(all), "");
  const st = { final: false };
  await afterIdeas({ post: async () => ({}) }, 9, st, "jh", all);
  assert.equal(st.adoption.zeroWeeks, 1, "saved state keeps the streak");
  // 읽은 것 중 반영이 있으면 못 읽은 게 있어도 연속은 끊긴다
  assert.equal(adoptionOf("w", [{ number: 1, state: "closed", state_reason: "completed" }, { number: 2, unknown: true }], { zeroWeeks: 3 }).zeroWeeks, 0);
});

test("2.232.0 [실패·없음·경계] 회고 실행 실패: 그 뒤 다시 성공한 것은 경고에서 빼고(순찰 수는 그대로), 회복을 못 물으면 실패로 남김, PR을 하나도 못 읽으면 0이 아니라 '모름'", async () => {
  const { loadRepo } = await import("./retro.mjs");
  const at = (h) => new Date(Date.parse(W.since) + h * 3600000).toISOString();
  const run = (id, h, extra = {}) => ({ id, name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "failure", created_at: at(h), html_url: `u${id}`, workflow_id: 7, head_branch: "main", ...extra });
  const fails = [run(1, 1), run(2, 2), run(3, 3), run(4, 10), run(5, 11), run(6, 12, { name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "schedule" })];
  const done = { number: 1, title: "[plan] x", comments: 1, html_url: "i1" }, by = { login: "o", id: 1, type: "User" }, says = (t) => [{ issue_url: "x/issues/1", created_at: W.since, body: `<!-- orch:log -->\n${t}`, user: by }];
  let notes = says("🏁 끝");
  const mk = (ok, items = [done]) => () => ({
    all: async (p) => p.includes("status=failure") ? fails : p.startsWith("/issues?") ? items.map((i) => ({ ...i })) : [],
    get: async (p) => { if (p.startsWith("/issues/comments?")) return notes; if (!ok) throw Object.assign(new Error("x"), { status: 500 }); return { workflow_runs: [{ workflow_id: 7, head_branch: "main", conclusion: "success", created_at: at(10) }] }; },
  });
  const a = await loadRepo("t", "o/r", W.since, W.until, mk(true));
  assert.deepEqual([a.actions.fixed, a.actions.open, a.actions.patrol.runs, a.actions.failed.ci], [3, { ci: 2, orchestrator: 1 }, 1, 5], "같은 시각의 성공(4번)은 회복으로 안 침");
  assert.match(opsWarnings([a]).join("\n"), /실행 실패 3건\(그 뒤 다시 성공한 3건 뺌\) \(ci 2, orchestrator 1/);
  const b = await loadRepo("t", "o/r", W.since, W.until, mk(false)); assert.equal(b.actions.fixed, 0); assert.match(opsWarnings([b]).join("\n"), /실행 실패 6건 \(/);
  assert.equal(a.runsDone, 1); assert.match(opsWarnings([a]).join("\n"), /PR을 하나도 못 읽음/);
  const c = await loadRepo("t", "o/r", W.since, W.until, mk(true, [done, { number: 2, title: "p", comments: 0, pull_request: {} }])); assert.equal(c.noPrs, undefined);
  const wf = fs.readFileSync(new URL("../.github/workflows/retro.yml", import.meta.url), "utf8"); assert.match(wf.slice(0, wf.indexOf("outputs:")), /pull-requests: read/);
  // PR을 못 읽은 것은 Actions까지 못 읽어도 말하고, 표도 0 대신 모름. 시작만 한 계획도 같음
  const { totals, metricsTable } = await import("./retro.mjs");
  assert.match(opsWarnings([{ repo: "o/r", noPrs: true, actionsError: "403", events: {}, runsStarted: 1, runsDone: 0 }]).join("\n"), /PR을 하나도 못 읽음/);
  assert.match(metricsTable(totals([a]), null), /구현 수정 회차 \/ 검증 실패\(CI·검수\) \| 모름\(PR 못 읽음: r\)/);
  assert.doesNotMatch(metricsTable(totals([c]), null), /모름\(PR/); assert.match(metricsTable(totals([{ ...c, events: { fix_round: 4 } }, { ...a, events: {} }]), null), /모름\(PR 못 읽음: r\), 나머지 4/);
  // 지난주에 시작해 이번 주엔 검증 실패·중단 기록만 있는 계획, 통째로 못 읽은 저장소도 모름. 기록이 없는 계획만 있으면 조용함
  for (const [t, want] of [["🔁 Step 2 검증 실패: Codex 검수 FAIL", true], ["⛔ 중단", true], ["아무 말", undefined]]) { notes = says(t); assert.equal((await loadRepo("t", "o/r", W.since, W.until, mk(true))).noPrs, want, t); }
  notes = says("🏁 끝"); const { unreadRepo } = await import("./retro.mjs"); assert.match(metricsTable(totals([unreadRepo("o/r")]), null), /모름\(PR 못 읽음: r\)/); assert.match(opsWarnings([unreadRepo("o/r")]).join("\n"), /PR을 하나도 못 읽음/);
  // 시작도 못 한 실행: 다시 성공한 것은 빼고 센다
  const boot = async (hours) => { const l = hours.map((h, i) => run(i + 1, h, { conclusion: "startup_failure" })); return opsWarnings([await loadRepo("t", "o/r", W.since, W.until, () => ({ ...mk(true)(), all: async (p) => p.includes("status=startup_failure") ? l : [] }))]).join("\n"); };
  assert.match(await boot([1, 11, 12, 13]), /실행 실패 3건\(그 뒤 다시 성공한 1건 뺌\).*시작도 못 함 3/); assert.doesNotMatch(await boot([1, 2, 3, 4]), /시작도 못 함/);
  // 물을 수 있는 묶음(300)을 넘으면 못 물은 수를 말함
  const wide = Array.from({ length: 302 }, (_, i) => run(i + 1, 1, { head_branch: `b${i}` }));
  const d = await loadRepo("t", "o/r", W.since, W.until, () => ({ ...mk(true)(), all: async (p) => p.includes("status=failure") ? wide : [] }));
  assert.equal(d.actions.unasked, 2); assert.match(opsWarnings([d]).join("\n"), /실패 묶음 2개는 다시 성공했는지 확인하지 못해/);
});

// 2.244.1: PR이 실패 뒤 모두 닫힌 갈래의 실패는 '아직 다시 성공 못 한'에서 빼고 참고로만 센다
const endedHarness = async () => {
  const { loadRepo, opsWarnings } = await import("./retro.mjs");
  const at = (h) => new Date(Date.parse(W.since) + h * 3600000).toISOString();
  const run = (id, h, branch, extra = {}) => ({ id, name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "failure", created_at: at(h), html_url: `u${id}`, workflow_id: 7, head_branch: branch, head_repository: { full_name: "o/r" }, ...extra });
  const closedPr = (branch, h = 20) => [{ head: { ref: branch, repo: { full_name: "o/r" } }, state: "closed", closed_at: at(h) }];
  const mk = (fails, pulls, success = () => ({ workflow_runs: [] })) => {
    const asked = [];
    const client = () => ({
      all: async (p) => (p.includes("status=failure") ? fails : []),
      get: async (p) => {
        if (p.startsWith("/issues/comments?")) return [];
        if (p.includes("/pulls?state=all&head=")) { asked.push(p); return pulls(p); }
        return success(p);
      },
    });
    return { client, asked };
  };
  const load = (h) => loadRepo("t", "o/r", W.since, W.until, h.client);
  const sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);
  return { run, closedPr, mk, load, sum, opsWarnings, at };
};

test("2.244.1 회고 닫힌 PR 갈래: 합쳐진 갈래 실패는 참고로만 빼고 전체 실패 수는 그대로", async () => {
  const { run, closedPr, mk, load, sum, opsWarnings } = await endedHarness();
  const fails = [1, 2, 3, 4].map((i) => run(i, i, "pm/x")).concat([5, 6, 7].map((i) => run(i, i, "main")));
  const h = mk(fails, () => closedPr("pm/x"));
  const m = await load(h);
  assert.deepEqual([m.actions.ended, sum(m.actions.open), sum(m.actions.failed), m.actions.fixed], [4, 3, 7, 0]);
  assert.equal(m.actions.failLinks.length, 3, "닫힌 갈래 실패는 링크에도 안 넣음");
  const w = opsWarnings([m]).join("\n");
  assert.match(w, /실행 실패 3건/);
  assert.match(w, /\(PR이 이미 닫힌 갈래 4건 뺌\)/);
  assert.equal(h.asked.length, 1, "갈래마다 한 번");
});

test("2.244.1 회고 닫힌 PR 갈래: 모름은 실패로 셈", async () => {
  const { run, closedPr, mk, load, opsWarnings } = await endedHarness();
  const fails = [1, 2, 3, 4].map((i) => run(i, i, "pm/x")).concat([5, 6, 7].map((i) => run(i, i, "main")));
  const open = [{ head: { ref: "pm/x", repo: { full_name: "o/r" } }, state: "open", closed_at: null }];
  const cases = { 예외: () => { throw Object.assign(new Error("x"), { status: 500 }); }, "빈 배열": () => [], "열린 PR": () => open, "열림이 섞임(닫힘 앞)": () => [...closedPr("pm/x"), ...open], "열림이 섞임(닫힘 뒤)": () => [...open, ...closedPr("pm/x")] };
  for (const [label, pulls] of Object.entries(cases)) {
    const m = await load(mk(fails, pulls));
    assert.equal(m.actions.ended, 0, label);
    const w = opsWarnings([m]).join("\n");
    assert.match(w, /실행 실패 7건/, label);
    assert.doesNotMatch(w, /닫힌 갈래/, label);
  }
  const noRepo = fails.map((r) => ({ ...r, head_repository: undefined }));
  assert.equal((await load(mk(noRepo, () => closedPr("pm/x")))).actions.ended, 0, "저장소 정보 없음");
});

test("2.244.1 회고 닫힌 PR 갈래: 다시 성공한 실패는 fixed에만 셈", async () => {
  const { run, closedPr, mk, load, sum } = await endedHarness();
  const fails = [1, 2, 3, 4].map((i) => run(i, i, "pm/x"));
  const success = (p) => ({ workflow_runs: p.includes("branch=pm") ? [{ workflow_id: 7, head_branch: "pm/x", conclusion: "success", created_at: new Date(Date.parse(W.since) + 2.5 * 3600000).toISOString() }] : [] });
  const m = await load(mk(fails, () => closedPr("pm/x"), success));
  assert.equal(m.actions.fixed, 2, "1·2번이 성공보다 이름");
  assert.equal(m.actions.ended, 2, "남은 3·4번만 ended — fixed와 겹치지 않음");
  assert.equal(m.actions.fixed + m.actions.ended + sum(m.actions.open), sum(m.actions.failed));
  const one = await load(mk([run(1, 1, "pm/x")], () => closedPr("pm/x"), (p) => ({ workflow_runs: [{ workflow_id: 7, head_branch: "pm/x", conclusion: "success", created_at: new Date(Date.parse(W.since) + 2 * 3600000).toISOString() }] })));
  assert.deepEqual([one.actions.fixed, one.actions.ended], [1, 0], "다시 성공+PR 닫힘이면 fixed에만 1번");
});

test("2.244.1 회고 닫힌 PR 갈래: 100갈래까지만 묻고 나머지는 실패로 남음", async () => {
  const { run, closedPr, mk, load, sum } = await endedHarness();
  const fails = Array.from({ length: 101 }, (_, i) => run(i + 1, 1 + (i % 20), `pm/b${i}`));
  const h = mk(fails, (p) => closedPr(decodeURIComponent(/head=o%3A([^&]+)/.exec(p)[1]), 40));
  const m = await load(h);
  assert.equal(h.asked.length, 100);
  assert.equal(m.actions.ended, 100);
  assert.equal(sum(m.actions.open), 1);
  assert.equal(sum(m.actions.failed), 101);
});

test("2.244.1 회고 닫힌 PR 갈래: ended가 없으면 키도 글도 없음", async () => {
  const { opsWarnings } = await endedHarness();
  const { summarizeActions } = await import("./retro.mjs");
  const base = { id: 1, name: "ci", conclusion: "failure", created_at: W.since, workflow_id: 7, head_branch: "pm/x" };
  const runs = [1, 2, 3].map((i) => ({ ...base, id: i }));
  const a = summarizeActions(runs, W.since, W.until);
  assert.equal("ended" in a, false);
  assert.doesNotMatch(opsWarnings([{ repo: "o/r", actions: a }]).join("\n"), /\(PR이 이미 닫힌 갈래/);
  runs.fixed = new Set(); runs.ended = new Set();
  const b = summarizeActions(runs, W.since, W.until);
  assert.equal(b.ended, 0);
  assert.doesNotMatch(opsWarnings([{ repo: "o/r", actions: b }]).join("\n"), /닫힌 갈래/, "0이면 글이 같음");
});

test("2.244.1 회고 AI 설명 글에 ended 설명이 있음", async () => {
  const src = fs.readFileSync(new URL("./retro.mjs", import.meta.url), "utf8");
  assert.match(src, /fixed=그 뒤 같은 작업이 다시 성공한 수, ended=PR이 실패 뒤 모두 닫힌 갈래의 실패 수\(open에 없음\), open=/);
});

test("2.232.0 [잘림·경로] 회고 댓글은 저장소에서 한꺼번에 읽어 번호별로 나눔 — PR이 많아도 부르는 수가 안 늘고, 100쪽을 넘으면 일부만 셌다고 적음", async () => {
  const { loadRepo } = await import("./retro.mjs"); const calls = [], by = { login: "o", id: 1, type: "User" };
  const items = Array.from({ length: 300 }, (_, i) => ({ number: i + 1, title: i < 2 ? "[plan] x" : "p", comments: 1, html_url: `i${i}`, ...(i < 2 ? {} : { pull_request: {} }) }));
  const cs = items.map((it) => ({ issue_url: `x/issues/${it.number}`, created_at: W.since, body: "<!-- orch:log -->\n🏁 끝", user: by }));
  const mk = (page) => () => ({ all: async (p) => (calls.push(p), p.startsWith("/issues?") ? structuredClone(items) : []), get: async (p) => { calls.push(p); return p.startsWith("/issues/comments?") ? page(Number(/&page=(\d+)/.exec(p)[1])) : { workflow_runs: [] }; } });
  const m = await loadRepo("t", "o/r", W.since, W.until, mk((n) => cs.slice((n - 1) * 100, n * 100)));
  assert.equal(m.runsDone, 2); assert.equal(calls.filter((p) => /comments/.test(p)).length, 4); assert.ok(!m.partial);
  assert.equal((await loadRepo("t", "o/r", W.since, W.until, mk(() => cs.slice(0, 100)))).partial, true);
});

test("review fix: a status or patrol query that hits the 1000-run cap is flagged '일부만 집계'", async () => {
  const { loadActions, opsWarnings } = await import("./retro.mjs");
  const many = (n, conclusion) => Array.from({ length: n }, (_, i) => ({ id: i, name: "ci", path: "ci.yml", event: "push", conclusion, created_at: W.since }));
  const gh = { all: async (p) => (p.includes("status=failure") ? many(1000, "failure") : p.includes("event=schedule") ? many(1000, "success") : p.includes("status=cancelled") ? many(999, "cancelled") : []) };
  const runs = await loadActions(gh, W.since, W.until);
  assert.deepEqual(runs.capped, ["failure", "schedule"], "exactly-1000 queries are capped; 999 is not");
  assert.deepEqual((await loadActions({ all: async () => [] }, W.since, W.until)).capped, []);
  const ok = { patrol: { runs: 504, expected: 504, lowDays: 0 }, failed: {}, cancelled: 0 };
  assert.match(opsWarnings([{ repo: "o/a", actions: { ...ok, capped: ["failure"] } }]).join(" "), /o\/a: Actions 기록이 1000개를 넘어 일부만 집계\(failure\)/);
});

test("2.62.0 PM 지침·제안: 어김은 운영 경고·지표 표·단락에, 없으면 단락만 / prepare가 장부를 읽는다", async () => {
  const st = { week: "2026-12-06", claude: "pending", codex: "pending" };
  const pmLedger = { rules: 13, adoption: { date: "2026-12-12", total: 3, done: 1, moving: 0, dropped: 1, waiting: 1, adopted: 1 }, checks: { counted: 6, unchecked: [], violations: [{ id: "R7", why: "재발 방지를 적지 않은 PM PR #5" }] } };
  const body = reportBody({ data: { week: "2026-12-06", ...W, metrics: { total: totals([]), repos: [], checkProjects: "", pmLedger } }, state: st, claude: null, codex: null, runUrl: "r", ideas: [] });
  assert.match(body, /> - PM 지침 어김 1건 \(R7\)/);
  assert.match(body, /\| PM 지침 어김 \(자동 확인 지침 수\) \| 1 \(6\) \|/);
  assert.match(body, /\| 지난 PM 제안 반영 \(반영·진행 \/ 전체\) \| 1 \/ 3 \|/);
  assert.match(body, /### PM 지침·제안\n- 지침 13개/);
  const ok = reportBody({ data: { week: "2026-12-06", ...W, metrics: { total: totals([]), repos: [], checkProjects: "", pmLedger: { ...pmLedger, checks: { counted: 6, unchecked: [], violations: [] } } } }, state: st, claude: null, codex: null, runUrl: "r", ideas: [] });
  assert.doesNotMatch(ok, /PM 지침 어김 \d+건/);
  assert.match(ok, /어김 0건/);
  const src = fs.readFileSync(new URL("./retro.mjs", import.meta.url), "utf8");
  assert.match(src, /data\.metrics\.pmLedger = await loadPmLedger\(/, "prepare가 PM 장부를 읽어 회고 데이터에 넣음");
  // 실제 장부·기록 파일이 형식대로 읽힌다(빈 장부로 회고가 조용히 0을 내지 않게)
  const { parseRules, parseReview } = await import("./pm-ledger.mjs");
  const rules = parseRules(fs.readFileSync(new URL("../docs/pm/rules.md", import.meta.url), "utf8"));
  assert.ok(rules.length >= 13 && rules.every((r) => /^(자동:[\w가-힣-]+|수동)$/.test(r.check)), "모든 지침에 확인 방법");
  assert.ok(parseReview(fs.readFileSync(new URL("../docs/pm/weekly-review.md", import.meta.url), "utf8")).length >= 1);
});

// 2.204.0: Codex 주간 한도(6일)를 기다리는 실행이 줄(orch-retro)을 잡고 잠들어, 12-19~23에 3시간 점검 29번이 취소되고 회고 확정이 30시간 늦었다.
test("2.204.0 [순서·되풀이] 해제 시각까지 잠드는 실행이 없음: Codex 한도가 며칠 남아도 유예가 끝난 다음 점검이 Claude만으로 확정", () => {
  const usage = { codex: { quota: { allowed: false, weekly: { pct: 100, resetsAt: "2026-12-25T01:11:57.000Z" } } } };
  const until = "2026-12-19T16:00:00.000Z";
  const state = { week: "2026-12-20", claude: "done", codex: "pending" };
  const at = (iso) => plan({ state, env: ENV, usage, nowMs: Date.parse(iso), weekUntil: until });
  const before = at("2026-12-21T15:59:00Z");
  assert.deepEqual([before.codex, before.claude, before.done], [false, false, false]);
  assert.ok(!("wake" in before), "예약 시각을 만들지 않음 — 3시간 점검이 이어 받음");
  const after = at("2026-12-21T16:01:00Z");
  assert.deepEqual([after.codex, after.claude, after.resynth], [false, true, false]);
  const wf = fs.readFileSync(new URL("../.github/workflows/retro.yml", import.meta.url), "utf8");
  assert.ok(!/\bsleep\b|inputs\.after|retro\.yml\/dispatches/.test(wf.replace(/^\s*#.*$/gm, "")), "자기 자신을 다시 부르거나 잠들어 줄을 잡는 단계가 없음");
  assert.match(wf, /cron: "41 \*\/3 \* \* \*"/);
});

test("2.204.0 [없음·실패·경계] 끝난 지난 회고만 닫음: 가장 새 회고·덜 끝난 회고·닫힌 것·PR은 그대로, 하나가 실패해도 나머지는 닫음", async () => {
  const { closeOldRetros } = await import("./retro.mjs");
  const { writeMarker } = await import("./orch/markers.mjs");
  const iss = (number, week, st = {}, extra = {}) => ({ number, state: "open", body: `x\n${writeMarker("retro", { week, claude: "done", codex: "done", final: true, ...st })}`, ...extra });
  const list = [iss(758, "2026-12-20"), iss(612, "2026-12-13"), iss(453, "2026-12-06"), iss(435, "2026-11-29", {}, { state: "closed" }),
    iss(5, "2026-12-13", { final: undefined }), iss(6, "2026-12-13", { ideasPending: ["a"] }), iss(7, "2026-12-13", { notifyPending: true }), iss(8, "2026-12-13", {}, { pull_request: {} }), { number: 9, state: "open", body: null }];
  const calls = [];
  const gh = { patch: async (p, b) => { calls.push([p, b]); if (p === "/issues/612") throw Object.assign(new Error("x"), { status: 502 }); } };
  assert.deepEqual(await closeOldRetros(gh, list, "2026-12-20"), [453]);
  assert.deepEqual(calls.map((c) => c[0]), ["/issues/612", "/issues/453"]);
  assert.deepEqual(calls[1][1], { state: "closed", state_reason: "completed" });
  assert.deepEqual(await closeOldRetros(gh, [iss(758, "2026-12-20")], "2026-12-27"), [], "하나뿐이면 새 회고가 나올 때까지 열어 둠");
  for (const v of [null, undefined, []]) assert.deepEqual(await closeOldRetros(gh, v, "2026-12-20"), []);
});

test("2.204.0 [빈 값·순서] 일시정지였던 시간은 순찰 기대치에서 뺌: 12-16·12-17 이틀 멈춘 주는 경고 0, 같은 날 기록이 없으면 예전처럼 경고", async () => {
  const { summarizeActions, summarizePatrol, opsWarnings } = await import("./retro.mjs");
  const { pauseSpans } = await import("./orch/pause-log.mjs");
  const S = "2026-12-12T16:00:00Z", U = "2026-12-19T16:00:00Z", from = Date.parse(S);
  const runs = [78, 77, 74, 2, 4, 54, 81].flatMap((n, d) => Array.from({ length: n }, (_, i) => ({ id: `${d}-${i}`, path: ".github/workflows/orchestrator.yml", event: "schedule", status: "completed", conclusion: "success", created_at: new Date(from + d * 86400_000 + i * 60_000).toISOString() })));
  const keeper = [["2026-12-15T10:00:00Z", "success", "2026-12-15T15:50:00Z"], ["2026-12-15T17:00:00Z", "skipped"], ["2026-12-16T22:00:00Z", "skipped"], ["2026-12-17T15:55:00Z", "success", "2026-12-17T21:00:00Z"]]
    .map(([created_at, conclusion, updated_at]) => ({ created_at, conclusion, updated_at: updated_at ?? created_at }));
  const spans = pauseSpans(keeper);
  const a = summarizeActions(runs, S, U, spans);
  assert.equal(a.patrol.lowDays, 0);
  assert.equal(a.patrol.expected, 360);
  assert.deepEqual(opsWarnings([{ repo: "o/a", actions: a }]), []);
  assert.deepEqual(summarizePatrol("o/a", runs, S, U, spans).shortDays, []);
  const plain = summarizeActions(runs, S, U);
  assert.deepEqual([plain.patrol.lowDays, plain.patrol.expected, "pausedH" in plain.patrol], [2, 504, false], "일시정지 기록이 없으면 고장으로 봄");
  assert.match(opsWarnings([{ repo: "o/a", actions: plain }])[0], /절반도 못 돈 날 2일 \(370\/504회\)/);
});

// #626·#625: 대체 검수 100건과 실행 실패 261건이 한 숫자라, 장애인지 정상인지·이미 고친 것인지 회고가 매주 못 가렸다.
test("2.204.0 [경로·없음] 대체 검수를 이유별로 셈: 엔진이 쓰는 문구 여섯 가지가 모두 제 이유로, 모르는 문구는 '이유 모름'", () => {
  const src = fs.readFileSync(new URL("./orch/main.mjs", import.meta.url), "utf8");
  const real = [["Codex가 구현한 스텝이라 독립 검수를 위해", "independent"], ["Codex 직접 검수가 판정을 내지 못해", "error"], ["Codex 로그인이 없어(", "login"],
    ["Codex 사용량 한도(", "limit"], ["Codex 로그인 열쇠(Secret CODEX_AUTH_KEY)가 없어", "login"], ["Codex가 OFF라", "off"]];
  for (const [why, kind] of real) {
    assert.ok(src.includes(why), `main.mjs에 있는 문구: ${why}`);
    assert.equal(fallbackWhy(`<!-- orch:log -->\n🔁 ${why} Claude(Opus) 대체 검수를 요청했습니다 (PR #3).`), kind);
  }
  // [순서] 처음 한도에 걸린 그 검수도 '한도'로 적음: 한도 시각을 알면 '판정을 내지 못해'보다 먼저
  assert.match(fs.readFileSync(new URL("./orch/main.mjs", import.meta.url), "utf8"), /codexFallbackFor === pr\.head\.sha && !cu\.until \? "Codex 직접 검수가 판정을 내지 못해"/);
  for (const v of ["🔁 새 문구 Claude(Opus) 대체 검수를 요청했습니다", "", null, undefined]) assert.equal(fallbackWhy(v), "other");
  for (const k of [...real.map((x) => x[1]), "other"]) assert.ok(FALLBACK_WHY[k]);
});

test("2.204.0 [경계·빈 값] 실행 실패: 기간 끝 2일 안의 것을 따로 세고, 시작도 못 한 실패를 나누고, 요즘 없으면 '없음'으로 말함", () => {
  const S = "2026-12-13T00:00:00Z", U = "2026-12-20T00:00:00Z";
  const run = (id, created_at, conclusion = "failure") => ({ id, name: "pm-merge", created_at, conclusion, event: "push" });
  const a = summarizeActions([run(1, "2026-12-13T01:00:00Z", "startup_failure"), run(2, "2026-12-17T23:59:59Z"), run(3, "2026-12-18T00:00:00Z")], S, U);
  assert.deepEqual([a.failedBy, a.failedRecent], [{ startup_failure: 1, failure: 2 }, 1], "딱 2일 전 시각은 최근, 1초 전은 아님");
  const empty = summarizeActions([], S, U);
  assert.deepEqual([empty.failedBy, empty.failedRecent], [{}, 0]);
  const many = (day) => summarizeActions(Array.from({ length: 9 }, (_, i) => run(i, `2026-12-${day}T0${i}:00:00Z`)), S, U);
  const warn = (x) => opsWarnings([{ repo: "o/r", events: {}, actions: x }]).find((w) => w.includes("실행 실패"));
  assert.match(warn(many("14")), /실행 실패 9건 \(pm-merge 9 · 마지막 2일에는 없음\)/);
  assert.doesNotMatch(warn({ ...many("14"), missing: ["failure"] }), /마지막 2일/, "실패 목록을 못 읽었으면 '없음'이라고 하지 않음");
  assert.match(warn({ ...many("14"), missing: ["cancelled"] }), /마지막 2일에는 없음/);
  assert.match(warn(many("19")), /마지막 2일 9건\)/);
});
