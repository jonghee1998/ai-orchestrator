import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  SITUATIONS, TOKEN_WARN, parseTokenArtifact, tokenCost, tokenSummary, dayWarning, prevTokenTotals, dailyComment, cardTable, recordWindow,
  collectTokens, tokenTable, shouldPublish, publishDaily, dueWindows, SPEED_CATCH_UP, SPEED_MARK,
} from "./speed.mjs";
import { artifactName } from "./orch/tokens.mjs";

const rules = fs.readFileSync("docs/pm/rules.md", "utf8");
const CARDS = [
  { repo: "o/a", number: 1, title: "가", done: true, minutes: 6, waited: 0, round: 1, cost: 0.5 }, { repo: "o/a", number: 2, title: "나", done: true, minutes: 20, waited: 0, round: 2, cost: 2 },
  { repo: "o/b", number: 3, title: "다", done: true, minutes: 9, waited: 30, round: 1, cost: 1.25 },
];

const rec = (o) => ({ repo: "o/Quant", role: "step-impl", fam: "opus", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 1, seconds: 1, ...o });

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
  assert.ok(sec.includes(`${TOKEN_WARN.dayRatio}배 초과`));
});

test("끝난 카드 표: 저장소마다·상황마다 한 줄, 카드 목록, 없으면 없다고", () => {
  const out = cardTable(CARDS);
  assert.match(out, /\| a \| 2 \| 13 \/ 20 \| 1\.25 \/ 2 \| 1 \|/);
  assert.match(out, /\| 상황: 깔끔 \| 1 \|[\s\S]*\| 상황: 다시 고침 \| 1 \|[\s\S]*\| 상황: 기다림 \| 1 \|/);
  assert.match(out, /- b #3 다: 9분 · \$1\.25 · 1번 만듦 · 기다림 30분/);
  assert.equal(cardTable([]), "- 이 기간에 끝난 카드 없음");
});

test("하루 합: 카드 비용과 예약 실행을 더하고, 많이 쓴 예약 실행을 알리며, 기계용 JSON이 다음 날 비교에 쓰임", () => {
  const ts = tokenSummary([rec({ role: "retro", cost: 3 }), rec({ role: "retro", cost: 1 })], CARDS);
  assert.deepEqual([ts.total, ts.runs, ts.big.length], [7.75, 5, 1]);
  assert.deepEqual(ts.rows.map((r) => [r.repo, r.role, r.n, r.cost]), [["Quant", "retro", 2, 4], ["a", "card", 2, 2.5], ["b", "card", 1, 1.25]]);
  const body = dailyComment(CARDS, { since: "2026-12-26T23:00", until: "2026-12-27T23:00" }, ts);
  assert.deepEqual(prevTokenTotals([{ body }]), [7.75]);
  assert.match(body, /\| a \| 카드 \| - \| 2 \| 2\.5 \| - \|/);
});

test("하루 기록: 새 엔진이 카드에 적은 값을 그대로 쓰고, 옛 계획·기간 밖은 빼며, 취소한 카드가 쓴 돈도 넣고, 못 읽은 저장소를 적는다", async () => {
  const E = { readState: (cs) => cs[0]?.state ?? null, spent: (s, end) => (end - s.t0 - s.waited) / 60_000 };
  const since = Date.parse("2026-12-26T23:00:00Z"), until = since + 86400_000, closed_at = "2026-12-27T01:00:00Z", logs = [], log = console.log;
  const issues = [{ number: 7, title: "[카드] 검색", html_url: "u", closed_at }, { number: 8, title: "[plan] 옛것", closed_at }, { number: 9, title: "[카드] 앞날", closed_at: "2026-12-26T22:59:59Z" }, { number: 10, title: "[카드] 그만둔 일", closed_at }];
  const run = async (bad) => {
    const gh = { get: async () => ({ artifacts: [] }), post: async () => assert.fail("dry면 쓰지 않음"),
      all: async (p) => { if (p.startsWith(`/repos/o/${bad}/`)) throw Object.assign(new Error("x"), { status: 502 }); return p.startsWith("/repos/o/a/issues?") ? issues : p === "/repos/o/a/issues/7/comments" ? [{ state: { t0: since, waited: 5 * 60_000, end: since + 17 * 60_000, round: 1, cost: 1.234, phase: "done" } }] : p === "/repos/o/a/issues/10/comments" ? [{ state: { t0: since, waited: 0, end: since + 60_000, cost: 4, phase: "cancelled" } }] : []; } };
    console.log = (x) => logs.push(String(x));
    try { await recordWindow({ gh, hubRepo: "o/h", repos: ["o/a", "o/b"], E, dry: true, day: "2026-12-28", since, until }); } finally { console.log = log; }
    return logs.filter((x) => x.includes("단계별 시간")).at(-1);
  };
  const ok = await run(null);
  assert.match(ok, /- a #7 검색: 12분 · \$1\.23 · 1번 만듦 · 기다림 5분/); assert.doesNotMatch(ok, /#8|#9|못 읽은/);
  assert.match(ok, /- a #10 그만둔 일: 취소 · \$4/); assert.match(ok, /합계 환산 \$5\.23 /); assert.match(ok, /\| a \| 1 \| 12 \/ 12 \|/, "취소한 것은 비용에만");
  const part = await run("b");
  assert.match(part, /못 읽은 저장소가 있어 실제보다 적어요: b/); assert.match(part, /"partial":true/);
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

test("하루 경고: 앞 기록 중간값의 1.5배를 넘을 때만", () => {
  assert.equal(dayWarning(10, []), null);
  assert.equal(dayWarning(10, [8, 9, 10]), null);
  assert.match(dayWarning(20, [8, 9, 10]), /평소\(앞 기록 중간값 \$9\)의 2\.2배/);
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
  assert.match(w, /평소\(앞 기록 중간값 \$35\.36\)/);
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



// 재발 방지: 12-20 08:07, 12-21 11:26, 12-22 09:57에 돈 기록 셋의 창이 3시간 19분 비고 1시간 29분 겹쳤다('도는 때부터 24시간 앞').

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
  const body = dailyComment([], { since: "2026-12-21T23:00", until: "2026-12-22T23:00" });
  assert.deepEqual(dueWindows([{ body, created_at: "2026-12-25T00:00:00Z" }], kst("2026-12-23T09:00:00")), []);
});
