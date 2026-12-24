import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  SITUATIONS, TOKEN_WARN, parseTokenArtifact, tokenCost, tokenSummary, dayWarning, prevTokenTotals, dailyComment,
  summarize, planTimeline, collectTokens, tokenTable, shouldPublish, publishDaily, dueWindows, SPEED_CATCH_UP, dailyComment as dailyCommentOf, SPEED_MARK,
  bottleneckRows, bottleneckList,
} from "./speed.mjs";
import { artifactName } from "./orch/tokens.mjs";
import { CODEX_APP_LIMIT_NOTE, stateMarker } from "./orch/core.mjs";
import { collectRepo } from "./speed.mjs";

const rules = fs.readFileSync("docs/pm/rules.md", "utf8");
// 2.157.0: 진행 기록은 믿는 작성자(저장소 소유자 — 엔진이 소유자 토큰으로 씀) 것만 센다.
const OWNER = { login: "o", id: 1, type: "User" };

test("상황 기준: speed.mjs SITUATIONS = 지침 장부 '속도 상황 기준' 표(키·순서)", () => {
  const sec = rules.split("## 속도 상황 기준")[1]?.split("\n## ")[0] ?? "";
  const keys = [...sec.matchAll(/^\| (\w+) \| /gm)].map((m) => m[1]).filter((k) => k !== "키");
  assert.deepEqual(keys, SITUATIONS.map(([k]) => k));
  assert.match(rules, /\| R18 \|.*\| 자동:속도-기록 \|/);
  assert.match(rules, /\| R20 \|.*\| 자동:토큰-기록 \|/);
});

test("토큰 경고 기준: TOKEN_WARN 값이 지침 장부 '토큰 효율'과 같음", () => {
  const sec = rules.split("## 토큰 효율")[1] ?? "";
  assert.ok(sec.includes(`$${TOKEN_WARN.runCost} 이상`));
  assert.ok(sec.includes(`캐시 읽기 ${TOKEN_WARN.cacheRead / 10000}만 이상`));
  assert.ok(sec.includes(`고치기 ${TOKEN_WARN.fixRounds}번 이상`));
  assert.ok(sec.includes(`${TOKEN_WARN.dayRatio}배 초과`));
});

test("토큰 아티팩트 이름: tokens.mjs가 만든 이름을 speed가 그대로 읽음", () => {
  const s = { role: "step-impl", models: ["claude-haiku-5-5", "claude-opus-5-5"], input: 120, output: 5000, cacheRead: 900000, cacheWrite: 40000, turns: 20, seconds: 300 };
  const name = artifactName(s, { GITHUB_JOB: "work_main", GITHUB_RUN_ATTEMPT: "2" });
  assert.equal(name, "orch-tokens_step-impl_opus_120_5000_900000_40000_20_300_work_main_2");
  const r = parseTokenArtifact(name);
  assert.deepEqual(r, { role: "step-impl", fam: "opus", input: 120, output: 5000, cacheRead: 900000, cacheWrite: 40000, cacheWrite1h: 40000, turns: 20, seconds: 300, job: "work_main", attempt: 2 });
  assert.equal(tokenCost(r), 0.6, "옛 기록은 모두 1시간 보관(2.197.0)");
  assert.equal(parseTokenArtifact("screens-390"), null);
  assert.equal(parseTokenArtifact("orch-tokens_x_gpt_1_1_1_1_1_1_j_1"), null);
  assert.equal(artifactName(null), "");
});

test("2.197.0 캐시 쓰기 값: 5분·1시간 몫을 나눠 계산하고, 이름에 1시간 몫을 남김", () => {
  const s = { role: "step-impl", models: ["claude-opus-5-6"], input: 0, output: 0, cacheRead: 0, cacheWrite: 100000, turns: 1, seconds: 1 };
  const cost = (w) => tokenCost(parseTokenArtifact(artifactName({ ...s, ...(w == null ? {} : { cacheWrite1h: w }) }, { GITHUB_JOB: "work" })));
  assert.equal(cost(0), 0.5, "5분 보관만");
  assert.equal(cost(100000), 0.8, "1시간 보관만");
  assert.equal(cost(40000), 0.62, "섞임");
  assert.equal(cost(null), 0.8, "구분 없는 옛 기록은 1시간");
  const r = parseTokenArtifact(artifactName({ ...s, cacheWrite1h: 0 }, { GITHUB_JOB: "work_a", GITHUB_RUN_ATTEMPT: "3" }));
  assert.deepEqual([r.job, r.attempt, r.cacheWrite1h], ["work_a", 3, 0]);
  assert.equal(parseTokenArtifact("orch-tokens_a_opus_1_1_1_5_1_1_j_1_w1h9").cacheWrite1h, 5, "전체보다 클 수 없음");
  assert.equal(parseTokenArtifact("orch-tokens_a_opus_1_1_1_5_1_1_j_1_w1h"), null);
});

const rec = (o) => ({ repo: "o/Quant", role: "step-impl", fam: "opus", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 1, seconds: 1, ...o });

test("토큰 요약: 저장소·역할·모델 묶음, 큰 실행·고치기 많은 스텝 경고, 구현 Opus 비율", () => {
  const recs = [rec({ output: 100000, cacheRead: 3_000_000 }), rec({ fam: "sonnet", output: 1000 }), rec({ role: "pm-merge", repo: "o/hub", output: 1000 })]
    .map((r) => ({ ...r, cost: tokenCost(r) }));
  const plans = [{ repo: "o/Quant", number: 489, steps: [{ step: 2, fixes: 5 }, { step: 1, fixes: 1 }] }];
  const ts = tokenSummary(recs, plans);
  assert.equal(ts.runs, 3);
  assert.equal(ts.rows[0].repo, "Quant");
  assert.equal(ts.big.length, 1);
  assert.deepEqual(ts.fixHeavy, [{ repo: "Quant", number: 489, step: 2, fixes: 5 }]);
  assert.equal(ts.implOpusShare, 50);
  const tbl = tokenTable(ts);
  assert.match(tbl, /한 번에 많이 쓴 실행 1개/);
  assert.match(tbl, /Quant #489 Step 2\(5번\)/);
  assert.match(tokenTable(tokenSummary([])), /기록 없음/);
});

test("하루 경고: 앞 기록 중간값의 1.5배를 넘을 때만", () => {
  assert.equal(dayWarning(10, []), null);
  assert.equal(dayWarning(10, [8, 9, 10]), null);
  assert.match(dayWarning(20, [8, 9, 10]), /평소\(앞 기록 중간값 \$9\)의 2\.2배/);
});

test("매일 댓글: 토큰 합이 기계용 JSON에 들어가 다음 날 비교에 쓰임", () => {
  const ts = tokenSummary([{ ...rec({ output: 50000 }), cost: 1 }]);
  const body = dailyComment(summarize([]), [], { since: "2026-12-11T00:00", until: "2026-12-12T00:00" }, [], ts, null);
  assert.match(body, /#### 토큰/);
  assert.deepEqual(prevTokenTotals([{ body }, { body: "그냥 댓글" }]), [1]);
  assert.match(dailyComment(summarize([]), [], { since: "a", until: "b" }, [], null), /토큰: 읽지 못함/);
});

test("2.180.0 [버그] 하루 경고의 '평소'에서 기록 없던 날(실행 0번·합 0)은 뺀다", () => {
  const day = (total, runs) => ({ body: `<!-- orch-speed:v1 ${JSON.stringify({ v: 3, tokens: { total, runs, implOpusShare: null, rows: [] } })} -->\n### ⏱` });
  // 12-22 실제 기록 모양: 일시정지 5일(0) + 3번뿐인 날 + 보통 날들
  const comments = [day(0.66, 3), day(32.26, 89), day(13.64, 39), day(0, 0), day(0, 0), day(0, 0), day(0, 0), day(84.54, 178), day(54.16, 143), day(38.46, 75), day(0, 0), { body: "그냥 댓글" }];
  const prev = prevTokenTotals(comments);
  assert.deepEqual(prev, [0.66, 32.26, 13.64, 84.54, 54.16, 38.46]);
  const w = dayWarning(132.98, prev);
  assert.ok(w, "많이 쓴 날은 여전히 경고");
  assert.doesNotMatch(w, /190/);
  assert.match(w, /평소\(앞 기록 중간값 \$35\.4\)/);
  // 앞 기록이 모두 0이면 비교할 '평소'가 없음 → 경고 없음
  assert.equal(dayWarning(50, prevTokenTotals([day(0, 0), day(0, 0)])), null);
  // runs 칸이 없는 옛 기록도 합이 0보다 크면 센다
  const old = { body: `<!-- orch-speed:v1 ${JSON.stringify({ v: 2, tokens: { total: 5 } })} -->` };
  assert.deepEqual(prevTokenTotals([old]), [5]);
});

test("토큰 모으기: 아티팩트 목록을 새것부터 읽다 기간보다 오래되면 멈춤", async () => {
  const calls = [];
  const now = Date.parse("2026-12-12T00:00:00Z");
  const a = (name, h) => ({ name, created_at: new Date(now - h * 3600_000).toISOString(), workflow_run: { id: 7 } });
  const pages = { 1: { artifacts: [...Array(99)].map(() => a("screens", 1)).concat([a("orch-tokens_plan-write_opus_1_1_1_1_1_1_plan_1", 2)]) }, 2: { artifacts: [a("orch-tokens_pm-merge_sonnet_1_1_1_1_1_1_m_1", 3), a("orch-tokens_pm-merge_opus_1_1_1_1_1_1_m_1", 30)] } };
  const gh = { get: async (p) => { calls.push(p); return pages[/[?&]page=(\d+)/.exec(p)[1]] ?? { artifacts: [] }; } };
  const out = await collectTokens(gh, "o/r", now - 24 * 3600_000, now);
  assert.deepEqual(out.map((r) => r.role), ["plan-write", "pm-merge"]);
  assert.equal(calls.length, 2);
  assert.equal(out[0].run, 7);
  // [잘림] 끝까지 새것뿐이면 모자란 합을 돌려주지 않음
  const endless = { get: async () => ({ artifacts: Array.from({ length: 100 }, () => a("screens", 1)) }) };
  await assert.rejects(collectTokens(endless, "o/r", now - 24 * 3600_000, now), /못 읽음/);
});

test("상황 판별: 고치기·차례 기다림이 있는 계획", () => {
  const at = (m) => new Date(Date.parse("2026-12-12T00:00:00Z") + m * 60_000).toISOString();
  const c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const p = planTimeline({
    issue: { repo: "o/r", number: 1, title: "[plan] x", created_at: at(0), closed_at: at(60), state: "closed", body: "" },
    comments: [c(5, "⏸ 차례"), c(10, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(20, "📝 Step 1 PR #9"), c(25, "🔁 Step 1 검증 실패"), c(40, "🎉 모든 스텝 통과"), c(55, "🏁 반영")],
  });
  assert.deepEqual(p.situations, ["fixRounds", "queued"]);
  assert.equal(p.queue, 5);
  assert.equal(p.total, 55);
});

test("2.90.3 차례 기다림: 시작 뒤 '⏸️ 대기 (Step N)'는 차례로 안 셈", () => {
  const at = (m) => new Date(Date.parse("2026-12-12T00:00:00Z") + m * 60_000).toISOString();
  const c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const p = planTimeline({
    issue: { repo: "o/r", number: 2, title: "[plan] y", created_at: at(0), closed_at: at(60), state: "closed", body: "" },
    comments: [c(10, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(20, "⏸️ 대기 (Step 1): Claude 사용량 한도."), c(30, "📝 Step 1 PR #9"), c(40, "🎉 전체 1개 스텝 통과. 자동 반영"), c(55, "🏁 반영")],
  });
  assert.ok(!p.situations.includes("queued"));
  assert.equal(p.queue, 0);
  assert.equal(p.audit, 10);
});

test("2.90.3 확인 필요 반영(🟡 전체 N개 스텝 통과)도 스텝 끝으로 셈", () => {
  const at = (m) => new Date(Date.parse("2026-12-12T00:00:00Z") + m * 60_000).toISOString();
  const c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const p = planTimeline({
    issue: { repo: "o/r", number: 3, title: "[plan] z", created_at: at(0), closed_at: at(90), state: "closed", body: "" },
    comments: [c(5, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(20, "📝 Step 1 PR #9"), c(40, "🟡 전체 1개 스텝 통과. **확인 필요** (x) → 최종 PR #10"), c(80, "🏁 반영")],
  });
  assert.equal(p.work, 35);
  assert.equal(p.final, 40);
  assert.equal(p.steps[0].total, 35);
});

test("2.90.3 하루 한 번: KST 08시 전·오늘 기록 있으면 안 씀 (keeper가 3시간마다 건강검진을 부름)", async () => {
  const kst = (s) => Date.parse(s + "+09:00");
  const mine = (iso) => ({ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, created_at: iso, body: `${SPEED_MARK}{} -->` });
  assert.equal(shouldPublish([], kst("2026-12-13T07:59:00")), false);
  assert.equal(shouldPublish([], kst("2026-12-13T08:29:00")), true);
  assert.equal(shouldPublish([mine("2026-12-12T23:29:00Z")], kst("2026-12-13T11:30:00")), false);
  assert.equal(shouldPublish([mine("2026-12-11T23:29:00Z")], kst("2026-12-13T08:29:00")), true);
  const posts = [];
  const gh = { all: async (u) => u.includes("/comments") ? [mine("2026-12-12T23:29:00Z")] : [{ number: 5, state: "open" }], post: async (u, b) => posts.push(u) };
  assert.equal(await publishDaily(gh, "o/h", "x", () => {}, kst("2026-12-13T14:30:00")), null);
  assert.equal(posts.length, 0);
});

test("건강검진이 매일 속도·토큰 기록을 부름(실패해도 건강검진은 계속)", () => {
  const y = fs.readFileSync(".github/workflows/health.yml", "utf8");
  const step = y.split("- name: Speed and token record")[1] ?? "";
  assert.match(step, /continue-on-error: true/);
  assert.match(step, /node scripts\/speed\.mjs/);
});

// 2.98.0 재발 방지: 08:18 KST(=전날 23:18 UTC) 기록 제목이 전날 날짜로 찍혔다(12-13 기록이 "12-12").
import { speedTitleDay } from "./speed.mjs";
test("2.98.0 speedTitleDay: 기록 제목은 한국 날짜", () => {
  assert.equal(speedTitleDay("2026-12-12T23:16"), "2026-12-13");
  assert.equal(speedTitleDay("2026-12-12T09:34"), "2026-12-12");
});

// 12-13 전체 점검 10번 "병목 찾기": 가운데값에 묻힌 긴 곳을 놓쳐서(퀀트 #489 653분) 기준 넘는 곳을 하나하나 다 적게 함.
test("병목 목록: 가운데값이 아니라 기준 넘은 곳을 모두, 긴 순서로", () => {
  const plans = [
    { repo: "o/Quant", number: 489, audit: 5, queue: 0, final: 10, blocked: 0, missedMin: 0, situations: ["clean"],
      steps: [
        { step: 1, impl: 12, afterPr: 20, waitAfterCi: 2, fixes: 0, lost: 0, denied: 0 },
        { step: 2, impl: 25, afterPr: 653, waitAfterCi: 153, fixes: 3, blocks: 1, lost: 600, denied: 4, reviewer: "codex", ci: 30 },
      ] },
    { repo: "o/hub", number: 7, audit: 45, auditRounds: 3, queue: 40, final: 35, finalCi: 20, blocked: 25, blocks: 1, missedMin: 30, missed: 2, situations: ["blocked"],
      steps: [{ step: 1, impl: 31, implBy: "codex", afterPr: 61, waitAfterCi: 0, fixes: 0, lost: 0, denied: 0, ci: 15 }] },
    { repo: "o/clean", number: 1, audit: 3, queue: 0, final: 2, blocked: 0, missedMin: 0, situations: ["clean"], steps: [{ step: 1, impl: 5, afterPr: 9, fixes: 0, lost: 0 }] },
  ];
  const rows = bottleneckRows(plans);
  const where = rows.map((r) => `${r.where}|${r.phase}`);
  // 깨끗한 계획·짧은 스텝은 안 나옴
  assert.ok(!where.some((w) => w.startsWith("clean")));
  assert.ok(!where.includes("Quant #489 Step 1|구현"));
  // 긴 곳은 다 나옴
  for (const w of ["Quant #489 Step 2|재수정", "Quant #489 Step 2|CI 끝난 뒤 대기", "Quant #489 Step 2|막힌 명령",
    "hub #7|감사", "hub #7|차례 기다림", "hub #7|마무리(최종 PR)", "hub #7|중단", "hub #7|이벤트 놓침", "hub #7 Step 1|구현", "hub #7 Step 1|PR 뒤 통과까지"]) {
    assert.ok(where.includes(w), w);
  }
  // 재수정으로 잡힌 스텝은 'PR 뒤 통과까지'를 따로 또 적지 않음(같은 시간 두 번 세지 않기)
  assert.ok(!where.includes("Quant #489 Step 2|PR 뒤 통과까지"));
  // 긴 순서
  assert.deepEqual(rows.map((r) => r.min), [...rows.map((r) => r.min)].sort((a, b) => b - a));
  assert.equal(rows[0].where, "Quant #489 Step 2");
});

test("병목 목록 글: 없으면 '없음', 많으면 30줄 + 나머지 수", () => {
  assert.match(bottleneckList([]), /기준을 넘은 곳 없음/);
  const many = Array.from({ length: 35 }, (_, i) => ({ where: `r #${i}`, phase: "구현", min: 40, why: "구현이 김" }));
  const out = bottleneckList(many).split("\n");
  assert.equal(out.length, 31);
  assert.match(out.at(-1), /그 밖에 5곳/);
});

test("하루 보고에 '병목 목록' 칸이 있음", () => {
  const plans = [{ repo: "o/Quant", number: 9, audit: 50, auditRounds: 2, queue: 0, final: 1, blocked: 0, missedMin: 0, situations: ["auditRounds"], steps: [] }];
  const sum = summarize(plans);
  const body = dailyComment(sum, plans, { since: "2026-12-12T00:00", until: "2026-12-13T00:00" }, [], null, null);
  assert.match(body, /병목 목록/);
  assert.match(body, /Quant #9 · 감사 50분/);
});

test("2.106.0 Codex 앱 사용량 한도: 통과 기록 문구·stepInfo.appLimit을 codexOff로 셈(예전 'Codex 지적 없음'만이면 깔끔)", () => {
  const at = (m) => new Date(Date.parse("2026-12-18T10:00:00Z") + m * 60_000).toISOString();
  const c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const issue = (body = "") => ({ repo: "o/r", number: 671, title: "[plan] x", created_at: at(0), closed_at: at(30), state: "closed", body });
  const base = [c(1, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(5, "📝 Step 1 PR #9")];
  const done = [c(20, "🎉 전체 2개 스텝 통과. 자동 반영"), c(25, "🏁 반영")];
  // 엔진이 남기는 그대로의 문구(core.CODEX_APP_LIMIT_NOTE)
  const p1 = planTimeline({ issue: issue(), comments: [...base, c(10, `✅ Step 1 통과 (#9, Codex 지적 없음 · ${CODEX_APP_LIMIT_NOTE} + CI 통과) → Step 2 구현 시작`), ...done] });
  assert.deepEqual(p1.situations, ["codexOff"]);
  // 마지막 스텝은 ✅ 줄이 없다 → 상태의 stepInfo.appLimit
  const st = `<!-- orch-state:v1 ${JSON.stringify({ v: 1, stepInfo: { 1: { reviewer: "codex", retries: 0, appLimit: true } } })} -->`;
  const p2 = planTimeline({ issue: issue(st), comments: [...base, ...done] });
  assert.deepEqual(p2.situations, ["codexOff"]);
  // 앱이 검수한 평소 통과는 깔끔
  const p3 = planTimeline({ issue: issue(), comments: [...base, c(10, "✅ Step 1 통과 (#9, Codex 지적 없음 + CI 통과) → Step 2 구현 시작"), ...done] });
  assert.deepEqual(p3.situations, ["clean"]);
});

import { ciWall } from "./speed.mjs";
test("2.128.0 속도 기록: 화면 검사를 크기마다 나눈 저장소는 나눈 잡까지 한 덩어리로 잼", () => {
  const r = (name, a, b) => ({ name, started_at: `2026-12-19T00:${a}Z`, completed_at: `2026-12-19T00:${b}Z`, app: { slug: "github-actions" } });
  const split = ciWall([r("test", "25:14", "25:30"), r("screens-part (desktop)", "25:14", "30:10"), r("screens-part (mobile)", "25:12", "29:51"), r("screens", "30:23", "30:26")]);
  assert.ok(Math.abs(split.screens - 5.2) < 0.05, String(split.screens));
  const one = ciWall([r("test", "00:00", "01:00"), r("screens", "00:00", "06:37")]);
  assert.ok(Math.abs(one.screens - 6.6) < 0.05, String(one.screens));
  assert.equal(ciWall([r("test", "00:00", "01:00")]).screens, null);
});

import { STEP_KINDS } from "./speed.mjs";
test("2.188.0 화면 시안(screen)·재개 기록(merged) 스텝은 'Codex 한도 → Claude 대체'로 세지 않음", () => {
  const at = (m) => new Date(Date.parse("2026-12-22T10:00:00Z") + m * 60_000).toISOString();
  const c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const base = [c(1, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(5, "📝 Step 1 PR #9"), c(20, "🎉 전체 1개 스텝 통과. 자동 반영"), c(25, "🏁 반영")];
  const issue = (info) => ({ repo: "o/r", number: 880, title: "[plan] x", created_at: at(0), closed_at: at(30), state: "closed",
    body: `<!-- orch-state:v1 ${JSON.stringify({ v: 1, stepInfo: { 1: info } })} -->` });
  for (const reviewer of ["screen", "merged"]) {
    const p = planTimeline({ issue: issue({ reviewer, retries: 0 }), comments: base });
    assert.ok(!p.situations.includes("codexOff"), `${reviewer}: ${p.situations}`);
  }
  assert.ok(planTimeline({ issue: issue({ reviewer: "claude", retries: 0 }), comments: base }).situations.includes("codexOff"));
  // 검수 #881: 끝난 계획은 최종 재검수 PASS 뒤 상태 — reviewer가 claude로 덮이고 recheckedFrom에 원래 검수자가 남는다
  const rechecked = planTimeline({ issue: issue({ reviewer: "claude", provisional: false, recheckedFrom: "merged", retries: 0 }), comments: base });
  assert.ok(!rechecked.situations.includes("codexOff"), `재검수 뒤 merged: ${rechecked.situations}`);
  assert.ok(planTimeline({ issue: issue({ reviewer: "claude", provisional: false, recheckedFrom: "codex", retries: 0 }), comments: base }).situations.includes("codexOff"), "Codex 임시 통과의 재검수는 예전처럼");
  const kind = (s) => STEP_KINDS.filter(([, , fn]) => fn(s)).map(([k]) => k);
  assert.deepEqual(kind({ reviewer: "merged", fixes: 0, blocks: 0 }), ["resumedMerged"]);
  assert.deepEqual(kind({ reviewer: "screen", fixes: 0, blocks: 0 }), ["screenStep"]);
  assert.deepEqual(kind({ reviewer: "claude", fixes: 0, blocks: 0 }), ["claudeReview"]);
  assert.deepEqual(kind({ reviewer: "claude", recheckedFrom: "merged", fixes: 0, blocks: 0 }), ["resumedMerged"], "재검수 뒤에도 판정 없이 합쳐진 스텝");
});

// 재발 방지: 12-20 08:07, 12-21 11:26, 12-22 09:57에 돈 기록 셋의 창이 3시간 19분 비고 1시간 29분 겹쳤다('도는 때부터 24시간 앞').
test("2.204.0 [순서·겹침·되풀이] 속도 기록의 하루는 한국 시간 08시로 고정: 언제 돌아도 창이 이어지고, 놓친 날은 따로 채우고, 이미 쓴 날은 다시 안 씀", () => {
  const kst = (s) => Date.parse(`${s}+09:00`);
  const rec = (day, created) => ({ body: `${SPEED_MARK}{} -->\n### ⏱ 단계별 시간 ${day}\n`, created_at: created });
  const iso = (w) => w.map((x) => [x.day, new Date(x.since).toISOString(), new Date(x.until).toISOString()]);
  const D23 = ["2026-12-23", "2026-12-21T23:00:00.000Z", "2026-12-22T23:00:00.000Z"], D22 = ["2026-12-22", "2026-12-20T23:00:00.000Z", "2026-12-21T23:00:00.000Z"];
  const prev = [rec("2026-12-21", "2026-12-21T02:26:58Z"), rec("2026-12-22", "2026-12-22T00:57:21Z")];
  for (const at of ["2026-12-23T08:00:00", "2026-12-23T11:26:00", "2026-12-24T07:59:59"]) assert.deepEqual(iso(dueWindows(prev, kst(at))), [D23], at);
  assert.deepEqual(dueWindows(prev, kst("2026-12-23T07:59:59")), []);
  assert.deepEqual(iso(dueWindows(prev.slice(0, 1), kst("2026-12-23T09:00:00"))), [D22, D23], "하루를 놓치면 그 날 것도, 창 끝과 다음 창 처음이 같음");
  const late = [...prev.slice(0, 1), rec("2026-12-22", "2026-12-23T00:00:10Z")];
  assert.deepEqual(iso(dueWindows(late, kst("2026-12-23T09:00:20"))), [D23], "늦게 채운 어제 기록을 오늘 것으로 세지 않음");
  assert.equal(shouldPublish(late, kst("2026-12-23T09:00:20"), "2026-12-23"), true);
  assert.equal(shouldPublish(late, kst("2026-12-23T09:00:20"), "2026-12-22"), false);
  assert.equal(dueWindows([rec("2026-11-01", "2026-11-01T00:00:00Z")], kst("2026-12-23T09:00:00")).length, SPEED_CATCH_UP);
  for (const v of [[], null, undefined, [{ body: null }]]) assert.deepEqual(iso(dueWindows(v, kst("2026-12-23T09:00:00"))), [D23]);
  // 실제로 쓰는 글의 제목에서 날짜를 다시 읽을 수 있음(쓰는 쪽과 읽는 쪽이 같은 모양)
  const body = dailyCommentOf(summarize([]), [], { since: "2026-12-21T23:00", until: "2026-12-22T23:00" });
  assert.deepEqual(dueWindows([{ body, created_at: "2026-12-25T00:00:00Z" }], kst("2026-12-23T09:00:00")), []);
});

test("2.204.0 [실패·경로] 속도 기록: 남이 단 같은 모양의 댓글과 앞날 기록은 무시하고, 못 읽은 저장소가 있는 날의 토큰 합은 평소 값에서 뺌", async () => {
  const { previousComments, prevTokenTotals: totals } = await import("./speed.mjs");
  const kst = (s) => Date.parse(`${s}+09:00`), bot = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
  const rec = (day, user, data = {}) => ({ user, body: `${SPEED_MARK}${JSON.stringify(data)} -->\n### ⏱ 단계별 시간 ${day}\n`, created_at: "2026-12-22T00:00:00Z" });
  const all = [rec("2026-12-22", bot), rec("2099-01-01", { login: "x", id: 5, type: "User" }), { ...rec("2026-12-23", null) }];
  const gh = { all: async (p) => (/\/comments/.test(p) ? all : [{ number: 1 }]) };
  const got = await previousComments(gh, "o/hub"); assert.deepEqual(got, [all[0]]);
  assert.deepEqual(dueWindows(got, kst("2026-12-23T09:00:00")).map((w) => w.day), ["2026-12-23"]);
  assert.equal(dueWindows([rec("2099-01-01", bot)], kst("2026-12-23T09:00:00")).length, 1, "앞날로 적힌 기록 하나로 멈추지 않음");
  assert.deepEqual(totals([rec("a", bot, { tokens: { total: 3, runs: 2 } }), rec("b", bot, { tokens: { total: 1, runs: 1, partial: true } })]), [3]);
  assert.match(tokenTable({ total: 1, runs: 1, rows: [], big: [], fixHeavy: [], partial: true }), /실제보다 적어요/);
  assert.match(tokenTable({ total: 0, runs: 0, rows: [], big: [], fixHeavy: [], partial: true }), /실제보다 적어요/);
});

test("2.221.0 미리 쓴 계획: 빈 시간은 0, 차례·전체는 앞 계획이 끝난 때부터 — 앞앞 계획부터 세지 않음", async () => {
  const at = (m) => new Date(Date.parse("2026-12-12T00:00:00Z") + m * 60_000).toISOString(), T0 = Date.parse("2026-12-12T00:00:00Z");
  const c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const body = (after, auto = true) => `${auto ? "<!-- orch:auto-plan -->\n" : ""}\`\`\`json\n${JSON.stringify({ goal: "g", ...(after ? { after } : {}), steps: [{ id: 1, title: "t", task: "do", done_when: ["x"], paths: ["src/a.mjs"] }] })}\n\`\`\``;
  const iss = (number, from, to, b) => ({ number, title: `[plan] ${number}`, state: "closed", created_at: at(from), closed_at: at(to), body: b });
  // 계획 1: 0~60분, 계획 2: 80~180분, 계획 3은 165분부터 쓰거나(미리) 181분부터 씀
  const row = async ({ write, made, start, end, after = [2], auto = true, waits = [], prev = [iss(1, 0, 60, body()), iss(2, 80, 180, body())] }) => {
    const three = iss(3, made, end, body(after, auto));
    const gh = {
      all: async (p) => (p.includes("/issues?") ? [...prev, three] : p.includes("/runs?") ? [{ run_started_at: at(write), updated_at: at(made) }]
        : p.includes("/issues/3/comments") ? [...waits.map((m) => c(m, "⏸ 먼저 끝나야 하는 계획")), c(start, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(end - 5, "🎉 전체 1개 스텝 통과. 자동 반영"), c(end, "🏁 반영")] : []),
      get: async () => null,
    };
    const r = (await collectRepo(gh, "o/r", T0 - 3600_000, T0 + 24 * 3600_000)).find((x) => x.number === 3);
    return [r.idle, r.write, r.audit, r.queue, r.total, r.situations.includes("queued")];
  };
  assert.deepEqual(await row({ write: 165, made: 170, waits: [176], start: 181, end: 211 }), [0, 5, 6, 1, 31, false], "감사까지 끝내고 앞 계획을 기다림");
  assert.deepEqual(await row({ write: 175, made: 179, start: 190, end: 220 }), [0, 4, 11, 0, 40, false], "감사하는 사이 앞 계획이 끝남");
  assert.deepEqual(await row({ write: 165, made: 170, waits: [176, 182], start: 200, end: 230 }), [0, 5, 6, 20, 50, true], "앞 계획이 끝난 뒤 다른 계획을 또 기다림");
  assert.deepEqual(await row({ write: 165, made: 170, waits: [176], start: 179, end: 209 }), [0, 5, 6, 0, 30, false], "앞 계획 Issue가 닫히기 직전에 시작");
  assert.deepEqual(await row({ write: 181, made: 186, start: 195, end: 225 }), [1, 5, 9, 0, 39, false], "앞 계획이 끝난 뒤 쓴 계획은 전과 같음");
  assert.deepEqual((await row({ write: 165, made: 170, waits: [176], start: 181, end: 211, prev: [iss(1, 0, 60, body())] }))[0], null, "앞 계획을 못 찾으면 비움");
  assert.deepEqual(await row({ write: 181, made: 186, start: 195, end: 225, after: [1] }), [1, 5, 9, 0, 39, false], "after가 더 예전 계획이면 바로 앞 계획부터");
  assert.deepEqual(await row({ write: 165, made: 170, waits: [176], start: 181, end: 211, auto: false }), [105, 5, 6, 5, 41, true], "사람이 쓴 계획은 전과 같음");
});

test("2.219.0 [실패·없음] recordWindow: 못 읽은 저장소가 있으면 기록에 어느 저장소가 빠졌는지 적고, 모두 읽었으면 안 적음", async () => {
  const { recordWindow } = await import("./speed.mjs"), logs = [], log = console.log;
  const run = async (bad, reg = {}) => {
    const posted = [], gh = { all: async (p) => { if (bad && p.startsWith(`/repos/o/${bad}/issues`)) throw Object.assign(new Error("x"), { status: 502 }); return []; }, get: async () => ({ workflow_runs: [], artifacts: [] }), post: async (p, b) => { posted.push(b.body); return {}; }, patch: async () => ({}) };
    console.log = (x) => logs.push(x); try { await recordWindow({ env: { SPEED_DRY: "1" }, gh, hubRepo: "o/h", reg, repos: ["o/a", "o/b", ...(reg.engine ? [reg.engine.canaryRepo] : [])], day: "2026-12-23", since: Date.parse("2026-12-22T23:00:00Z"), until: Date.parse("2026-12-23T23:00:00Z") }); } finally { console.log = log; }
    return logs.filter((x) => String(x).includes("단계별 시간")).at(-1);
  };
  const part = await run("b"); assert.match(part, /못 읽은 저장소가 있어 실제보다 적어요: b/); assert.doesNotMatch(await run(null), /못 읽은 저장소가 있어 실제보다 적어요: /);
  const s = await run("s", { engine: { canaryRepo: "o/s" } }); assert.doesNotMatch(s, /못 읽은 저장소가 있어/, "시험장은 표에 안 들어감"); assert.match(s, /엔진 승격: 읽지 못함/); assert.match(await run(null, { engine: { canaryRepo: "o/s" } }), /이 기간에 시험한 엔진 없음/);
});

test("2.258.0 [없음·경로] 최종 CI 시간: 스텝 PR이 main에 바로 들어갔으면 비우고(스텝 CI로 한 번만 셈), 최종 PR이 따로 있으면 그 PR의 것", () => {
  const at = (m) => new Date(Date.parse("2026-12-25T00:00:00Z") + m * 60_000).toISOString(), c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const look = (finalPr) => planTimeline({
    issue: { repo: "o/r", number: 1, title: "[plan] x", created_at: at(0), closed_at: at(20), state: "closed", body: stateMarker({ v: 1, issue: 1, status: "done", finalPr, passed: { 1: 9 }, stepInfo: { 1: { reviewer: "codex" } } }) },
    comments: [c(1, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(8, "📝 Step 1 PR #9"), c(12, "🎉 모든 스텝 통과"), c(18, "🏁 반영")], ci: { 9: { wall: 3 }, 12: { wall: 4 } },
  });
  assert.equal(look(9).finalCi, null); assert.equal(look(9).steps[0].ci, 3); assert.equal(look(12).finalCi, 4); assert.equal(look(null).finalCi, null);
});

test("2.258.0 [경로] 🎉와 🏁가 한 댓글에 있어도 통과한 때와 끝난 때를 모두 읽는다", () => {
  const at = (m) => new Date(Date.parse("2026-12-25T00:00:00Z") + m * 60_000).toISOString(), c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const r = planTimeline({ issue: { repo: "o/r", number: 1, title: "[plan] x", created_at: at(0), closed_at: at(30), state: "closed", body: stateMarker({ v: 1, issue: 1, status: "done", finalPr: 9, passed: { 1: 9 }, stepInfo: { 1: { reviewer: "codex" } } }) },
    comments: [c(1, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(8, "📝 Step 1 PR #9"), c(18, "🎉 전체 1개 스텝 통과 (#9, Codex 지적 없음 + CI 통과).\n\n🏁 PR #9을 main에 바로 반영했습니다. 완료!")] });
  assert.equal(r.total, 18); assert.equal(r.steps[0].afterPr, 10);
});

test("2.259.0 [경로·순서] 모아 검수한 계획의 시간: 모은 스텝은 모은 때에 끝나고, '✅ Step 1·2 통과'도 읽으며, 최종 재검수로 넘어간 것을 Codex 한도로 세지 않는다", () => {
  const at = (m) => new Date(Date.parse("2026-12-25T00:00:00Z") + m * 60_000).toISOString(), c = (m, text) => ({ user: OWNER, created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const look = (stepInfo) => planTimeline({
    issue: { repo: "o/r", number: 1, title: "[plan] x", created_at: at(0), closed_at: at(100), state: "closed", body: stateMarker({ v: 1, issue: 1, status: "done", passed: { 1: 9, 2: 10, 3: 11 }, stepInfo }) },
    comments: [c(1, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(5, "📝 Step 1 PR #9"), c(6, "📦 Step 1 모음 (#9, 검수와 CI는 뒤 스텝과 모아서 한 번에) → Step 2 구현 시작"), c(10, "📝 Step 2 PR #10"), c(18, "✅ Step 1·2 통과 (#10, Codex 지적 없음 + CI 통과) → Step 3 구현 시작"), c(30, "📝 Step 3 PR #11"), c(40, "🎉 모든 스텝 통과"), c(42, "🏁 반영")],
  });
  const p = look({ 1: { reviewer: "codex" }, 2: { reviewer: "codex" } }); assert.deepEqual(p.steps.map((s) => s.afterPr), [1, 8, 10]);
  assert.ok(!look({ 1: { reviewer: "claude", recheckedFrom: "gathered" } }).situations.includes("codexOff")); assert.ok(look({ 1: { reviewer: "claude" } }).situations.includes("codexOff"));
});
