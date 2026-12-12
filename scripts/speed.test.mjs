import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  SITUATIONS, TOKEN_WARN, parseTokenArtifact, tokenCost, tokenSummary, dayWarning, prevTokenTotals, dailyComment,
  summarize, planTimeline, collectTokens, tokenTable,
} from "./speed.mjs";
import { artifactName } from "./orch/tokens.mjs";

const rules = fs.readFileSync("docs/pm/rules.md", "utf8");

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
  assert.deepEqual(r, { role: "step-impl", fam: "opus", input: 120, output: 5000, cacheRead: 900000, cacheWrite: 40000, turns: 20, seconds: 300, job: "work_main", attempt: 2 });
  assert.equal(tokenCost(r), 0.48);
  assert.equal(parseTokenArtifact("screens-390"), null);
  assert.equal(parseTokenArtifact("orch-tokens_x_gpt_1_1_1_1_1_1_j_1"), null);
  assert.equal(artifactName(null), "");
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
});

test("상황 판별: 고치기·차례 기다림이 있는 계획", () => {
  const at = (m) => new Date(Date.parse("2026-12-12T00:00:00Z") + m * 60_000).toISOString();
  const c = (m, text) => ({ created_at: at(m), body: `<!-- orch:log -->\n${text}` });
  const p = planTimeline({
    issue: { number: 1, title: "[plan] x", created_at: at(0), closed_at: at(60), state: "closed", body: "" },
    comments: [c(5, "⏸ 차례"), c(10, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(20, "📝 Step 1 PR #9"), c(25, "🔁 Step 1 검증 실패"), c(40, "🎉 모든 스텝 통과"), c(55, "🏁 반영")],
  });
  assert.deepEqual(p.situations, ["fixRounds", "queued"]);
  assert.equal(p.queue, 5);
  assert.equal(p.total, 55);
});

test("건강검진이 매일 속도·토큰 기록을 부름(실패해도 건강검진은 계속)", () => {
  const y = fs.readFileSync(".github/workflows/health.yml", "utf8");
  const step = y.split("- name: Speed and token record")[1] ?? "";
  assert.match(step, /continue-on-error: true/);
  assert.match(step, /node scripts\/speed\.mjs/);
});
