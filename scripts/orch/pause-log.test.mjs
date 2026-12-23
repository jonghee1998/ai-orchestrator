// 2.204.0: 일시정지였던 시간 되짚기 (pause-log.mjs) — 건강검진·주간 회고가 같이 쓴다.
import test from "node:test";
import assert from "node:assert/strict";
import { pauseSpans, activeMs, patrolLow, inPause } from "./pause-log.mjs";
import { TIMERS } from "./reconcile.mjs";

const H = 3600_000, T = (s) => Date.parse(s);
const run = (created_at, conclusion, updated_at = created_at) => ({ created_at, conclusion, updated_at });
const MIN = TIMERS.patrolJudgeMin * 60_000;
const P = { perDay: 72, ratio: 0.5 };

test("2.204.0 [빈 값·경계] 지킴이 기록이 없거나 아주 큰 값·깨진 값이면 일시정지로 보지 않음(고장을 숨기지 않음)", () => {
  for (const v of [null, undefined, [], {}, [null], [run("깨짐", "skipped")], [run(null, "skipped")], [run(1e308, "skipped")], [run("2026-12-21T01:00:00Z", "success")]]) assert.deepEqual(pauseSpans(v), []);
  assert.deepEqual(patrolLow({ n: 4, spans: [], from: 0, to: 24 * H, ...P }), { paused: false, activeH: 24, expected: 72, low: true });
  assert.equal(patrolLow({ n: 36, spans: undefined, from: 0, to: 24 * H, ...P }).low, false, "딱 절반은 모자란 것이 아님(예전 기준 그대로)");
});

test("2.204.0 [순서·되풀이] 순서가 뒤섞이고 두 번 멈춰도 구간이 맞고, 긴 지킴이가 도는 중에 짧은 지킴이가 물러난 기록에 안 속음", () => {
  const runs = [
    run("2026-12-21T18:36:00Z", "skipped"), run("2026-12-21T08:22:00Z", "skipped"),
    run("2026-12-21T00:00:00Z", "success", "2026-12-21T05:20:00Z"), run("2026-12-21T01:55:00Z", "success", "2026-12-21T01:56:00Z"),
    run("2026-12-22T00:56:00Z", null, "2026-12-22T00:57:00Z"), run("2026-12-22T03:00:00Z", "skipped"),
  ];
  assert.deepEqual(pauseSpans(runs), [
    { from: T("2026-12-21T05:20:00Z"), to: T("2026-12-22T00:56:00Z") },
    { from: T("2026-12-22T00:57:00Z"), to: null },
  ]);
  // 앞 실행이 첫 skipped보다 늦게 끝났으면(멈춘 뒤에도 돌던 지킴이) 첫 skipped부터
  assert.deepEqual(pauseSpans([run("2026-12-21T00:00:00Z", "success", "2026-12-21T05:00:00Z"), run("2026-12-21T02:00:00Z", "skipped")]), [{ from: T("2026-12-21T02:00:00Z"), to: null }]);
});

test("2.204.0 [경계·겹침] 켜져 있던 시간: 기간 밖·걸친 구간·겹친 구간, 2시간이 안 되면 모자라다고 하지 않음", () => {
  const spans = [{ from: -5 * H, to: 2 * H }, { from: 1 * H, to: 4 * H }, { from: 20 * H, to: null }];
  assert.equal(activeMs(spans, 0, 24 * H), 16 * H);
  assert.equal(activeMs([{ from: 30 * H, to: 40 * H }], 0, 24 * H), 24 * H);
  assert.equal(activeMs([{ from: 0, to: null }], 0, 24 * H), 0);
  const gone = (h) => [{ from: 0, to: 24 * H - h }];
  assert.equal(patrolLow({ n: 0, spans: gone(MIN - 1), from: 0, to: 24 * H, ...P }).low, false);
  assert.deepEqual(patrolLow({ n: 2, spans: gone(MIN), from: 0, to: 24 * H, ...P }), { paused: true, activeH: 2, expected: 6, low: true }, "풀린 뒤에도 안 돌면 고장");
  assert.equal(patrolLow({ n: 3, spans: gone(MIN), from: 0, to: 24 * H, ...P }).low, false);
});

test("2.204.0 [순서·경계] 일시정지 중에 돈 순찰은 풀린 뒤의 순찰로 세지 않음: 풀리고 4시간 동안 0번이면 모자람", async () => {
  const spans = [{ from: 10, to: 20 }, { from: 30, to: null }];
  assert.deepEqual([9, 10, 19, 20, 30, 1e308, NaN, null, undefined].map((x) => inPause(spans, x)), [false, true, true, false, true, true, false, false, false]);
  for (const v of [null, undefined, []]) assert.equal(inPause(v, 5), false);
  const { summarizeActions, summarizePatrol } = await import("../retro.mjs");
  const from = Date.parse("2026-12-20T00:00:00Z"), iso = (h) => new Date(from + h * H).toISOString();
  const runs = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, path: ".github/workflows/orchestrator.yml", event: "schedule", status: "completed", conclusion: "success", created_at: iso(i * 3) }));
  const pause = [{ from, to: from + 20 * H }];
  const a = summarizeActions(runs, iso(0), iso(24), pause); assert.equal(a.patrol.lowDays, 1); assert.deepEqual(a.patrol.byDay, [6], "실행 수는 그대로 보임");
  assert.deepEqual(summarizePatrol("o/a", runs, iso(0), iso(24), pause).shortDays, [iso(0)]);
  const ok = runs.map((r, i) => ({ ...r, created_at: iso(20 + i / 2) })); assert.equal(summarizeActions(ok, iso(0), iso(24), pause).patrol.lowDays, 0);
});
