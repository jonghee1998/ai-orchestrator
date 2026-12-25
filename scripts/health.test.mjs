import "./orch/test-env.mjs";   // 바깥 ORCH_* 값에 흔들리지 않게(맨 앞)
// 매일 건강검진(2.47.0). 2026-12 퀀트: 순찰 1~3번/일·같은 이유로 계획 10개 멈춤을 주 1회 회고 말고는 아무도 몰랐던 일의 재발 방지.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isoTime, deniedTexts, judgeRepo, overall, countRuns, failGroups, fixedFailIds, endedFailIds, decideNotify, reportBody, notifyBody, checkRepo, publish, readState, nextState, redKeys, newKeys, unknownRepos, isQuiet, kstDay, callerDrift, unusedEnvAt, parseClones, HEALTH_LABEL, HUMAN_KIND_WHY , isPatrol } from "./health.mjs";
import { HUMAN_BLOCK_KINDS } from "./orch/core.mjs";

const NOW = Date.parse("2026-12-12T00:30:00Z");   // 09:30 KST

test("judgeRepo: open alerts, low patrol (not paused, not recovering), keeper off and plans waiting on a person are red; 3+ failures are yellow; quiet repo is green", () => {
  assert.equal(judgeRepo({ repo: "o/a", alerts: [], patrol: 70, blocked: [], fails: [] }).level, "green");
  const q = judgeRepo({ repo: "o/q", alerts: [{ title: "[알림] 같은 이유로 또 멈춤", url: "u" }], patrol: 2, blocked: [{ number: 361, url: "b", title: "t" }], fails: [{ name: "claude-review", count: 4 }] });
  assert.equal(q.level, "red");
  assert.deepEqual(q.items.map((i) => i.level), ["red", "red", "red", "yellow"], "2.96.0: 사람 판단 대기 계획은 🔴");
  assert.match(q.items[1].text, /순찰 2\/72회/);
  assert.equal(judgeRepo({ repo: "o/a", patrol: 36 }).level, "green", "half is enough");
  assert.equal(judgeRepo({ repo: "o/a", patrol: 35 }).level, "red");
  assert.equal(judgeRepo({ repo: "o/a", fails: [{ name: "ci", count: 2 }] }).level, "green");
  assert.equal(judgeRepo({ repo: "o/a", fails: [{ name: "ci", count: 2 }, { name: "x", count: 1 }] }).level, "yellow");
  assert.equal(judgeRepo({ repo: "o/h", patrol: 72, keeper: "off" }).level, "red");
  assert.equal(judgeRepo({ repo: "o/h", patrol: 72, keeper: "paused" }).level, "yellow");
  assert.equal(judgeRepo({ repo: "o/a", error: "403" }).level, "yellow", "a read error is shown, not hidden as green");
  // #510 검수: 일시정지 중 순찰 부족은 🟡(멘션 없음), 최근 6시간이 절반 이상이면 회복 중 🟡, 최근도 적으면 🔴
  const pz = judgeRepo({ repo: "o/a", patrol: 2, patrolRecent: 0, paused: true });
  assert.equal(pz.level, "yellow"); assert.match(pz.items[0].text, /일시정지 중이라 순찰이 적음/);
  assert.equal(decideNotify(null, overall([pz]), NOW), null, "paused never pings the owner");
  const rec = judgeRepo({ repo: "o/a", patrol: 20, patrolRecent: 9 });
  assert.equal(rec.level, "yellow"); assert.match(rec.items[0].text, /최근 6시간은 9\/18회 — 회복 중/);
  assert.equal(judgeRepo({ repo: "o/a", patrol: 20, patrolRecent: 8 }).level, "red");
  assert.equal(overall([{ level: "green" }, { level: "yellow" }]), "yellow");
  assert.equal(overall([{ level: "yellow" }, { level: "red" }, { level: "green" }]), "red");
});

test("countRuns: patrol = orchestrator schedule + repository_dispatch in 24h; failures by workflow; duplicates and old runs dropped", () => {
  const t = new Date(NOW - 3600_000).toISOString();
  const runs = [
    { id: 1, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "schedule", conclusion: "success", created_at: t },
    { id: 2, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "repository_dispatch", conclusion: "success", created_at: t },
    { id: 2, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "repository_dispatch", conclusion: "success", created_at: t },
    { id: 3, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "issues", conclusion: "failure", created_at: t },
    { id: 4, name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "startup_failure", created_at: t },
    { id: 5, name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "timed_out", created_at: t },
    { id: 6, name: "ci", path: ".github/workflows/ci.yml", event: "push", conclusion: "failure", created_at: new Date(NOW - 2 * 86400_000).toISOString() },
  ];
  assert.deepEqual(countRuns(runs, NOW - 86400_000), { patrol: 2, fixed: 0, fails: [{ name: "ci", count: 2 }, { name: "orchestrator", count: 1 }] });
  assert.deepEqual(countRuns(runs, NOW - 86400_000, new Set([4, 5])), { patrol: 2, fixed: 2, fails: [{ name: "orchestrator", count: 1 }] }, "already-fixed failures are counted apart");
});

test("decideNotify: new red → tell; still red → once per KST day after 08:00; back to green → recovered once; yellow never pings", () => {
  assert.equal(decideNotify(null, "red", NOW), "red");
  assert.equal(decideNotify({ level: "green" }, "red", NOW), "red");
  assert.equal(decideNotify({ level: "green", notifiedDay: "2026-12-10" }, "red", Date.parse("2026-12-11T20:00:00Z")), null, "2.71.0: a new red at 05:00 KST waits for the morning (quiet hours 23–08)");
  assert.equal(decideNotify({ level: "red", notifiedDay: kstDay(NOW) }, "red", NOW), null);
  assert.equal(decideNotify({ level: "red", notifiedDay: "2026-12-11" }, "red", NOW), "red", "next day, after 08:00 KST");
  assert.equal(decideNotify({ level: "red", notifiedDay: "2026-12-11" }, "red", Date.parse("2026-12-11T20:00:00Z")), null, "05:00 KST: wait until morning");
  assert.equal(decideNotify({ level: "red" }, "green", NOW), "recovered");
  assert.equal(decideNotify({ level: "yellow" }, "green", NOW), null);
  assert.equal(decideNotify({ level: "green" }, "yellow", NOW), null);
});

test("report and notice: per-project rows, owner mention lists only red items, state round-trips", () => {
  const res = [judgeRepo({ repo: "o/quant", alerts: [{ title: "a|b", url: "u" }], patrol: 2, blocked: [{ number: 1, url: "b", title: "t" }] }), judgeRepo({ repo: "o/pd", patrol: 72 })];
  const body = reportBody(res, NOW, { level: "red", notifiedDay: "2026-12-12" });
  assert.match(body, /\*\*전체: 🔴 고칠 것 있음\*\*/);
  assert.match(body, /\| quant \| 🔴 \| 🔴 열린 알림: \[a／b\]\(u\)<br>🔴 지난 24시간 순찰 2\/72회/);
  assert.match(body, /\| pd \| 🟢 \| 이상 없음 \|/);
  assert.deepEqual(readState(body), { level: "red", notifiedDay: "2026-12-12" });
  const n = notifyBody("jh", "red", res);
  assert.match(n, /^@jh 건강검진에서 고칠 것이 3개/);
  assert.match(n, /사람 판단을 기다리는 계획.*\[#1\]\(b\)/, "2.96.0: 사람 판단 대기 계획은 멘션에 들어감");
  const y = judgeRepo({ repo: "o/y", patrol: 72, fails: [{ name: "ci", count: 3 }] });
  assert.doesNotMatch(notifyBody("jh", "red", [...res, y]), /실행 실패/, "yellow items are not in the ping");
  assert.match(notifyBody("jh", "recovered", res), /^@jh .*🟢/);
});

function fakeGh(db) {
  const calls = [];
  const gh = {
    calls,
    all: async (p) => { calls.push(["GET", p]); const h = Object.entries(db).find(([k]) => p.startsWith(k)); if (!h) return []; if (h[1] instanceof Error) throw h[1]; return h[1]; },
    post: async (p, b) => { calls.push(["POST", p, b]); return { number: 77 }; },
    patch: async (p, b) => { calls.push(["PATCH", p, b]); return {}; },
    get: async (p) => { calls.push(["GET1", p]); const v = db[p]; if (v instanceof Error) throw v; return v ?? null; },
  };
  return gh;
}

test("checkRepo reads alerts, old blocked plans, patrol and failures (24h), and the keeper only on the hub", async () => {
  const old = new Date(NOW - 2 * 86400_000).toISOString(), fresh = new Date(NOW - 3600_000).toISOString();
  const gh = fakeGh({
    "/repos/o/q/issues": [
      { number: 5, title: "[알림] x", html_url: "a", labels: [{ name: "orch:alert" }], updated_at: fresh },
      { number: 361, title: "[plan] y", html_url: "p", labels: [{ name: "orch:blocked" }], updated_at: old },
      { number: 362, title: "[plan] z", html_url: "p2", labels: [{ name: "orch:blocked" }], updated_at: fresh },
      { number: 9, pull_request: {}, labels: [{ name: "orch:alert" }] },
    ],
    "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=schedule": [{ id: 1, path: ".github/workflows/orchestrator.yml", event: "schedule", created_at: fresh }],
    "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=repository_dispatch": Object.assign(new Error("nf"), { status: 404 }),
  });
  const r = await checkRepo(gh, "o/q", NOW);
  assert.equal(r.level, "red");
  assert.deepEqual(r.items.map((i) => i.text.slice(0, 12)), ["열린 알림: [[알림]", "지난 24시간 순찰 1", "사람 판단을 기다리는 "]);
  assert.match(r.items[2].text, /#361/); assert.doesNotMatch(r.items.map((i) => i.text).join(" "), /#362/, "1시간 전 멈춤은 아직 PM 몫");
  assert.ok(!gh.calls.some(([, p]) => p.includes("keeper.yml")), "projects don't check the keeper");
  assert.ok(gh.calls.filter(([, p]) => p.includes("/actions/runs?status=")).length === 3);
  assert.equal(r.items[1].level, "red", "1 patrol in 24h, 1 in 6h");
  // 일시정지는 프로젝트 저장소의 순찰 판정에도 닿음
  const rp = await checkRepo(gh, "o/q", NOW, { paused: true });
  assert.ok(rp.items.some((i) => i.level === "yellow" && /일시정지 중이라 순찰이 적음/.test(i.text)), JSON.stringify(rp.items));
  // 최근 6시간 수는 24시간 목록에서 다시 셈(오래된 순찰은 빠짐)
  const mid = new Date(NOW - 10 * 3600_000).toISOString();
  const recov = fakeGh({ "/repos/o/r/actions/workflows/orchestrator.yml/runs?event=schedule": [
    ...Array.from({ length: 10 }, (_, i) => ({ id: i, path: "orchestrator.yml", event: "schedule", created_at: fresh })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: 100 + i, path: "orchestrator.yml", event: "schedule", created_at: mid })) ] });
  const rr = await checkRepo(recov, "o/r", NOW);
  assert.equal(rr.level, "yellow"); assert.match(rr.items[0].text, /15\/72회.*최근 6시간은 10\/18회/);
  const hub = fakeGh({ "/repos/o/h/actions/workflows/orchestrator.yml/runs?event=schedule": Array.from({ length: 72 }, (_, i) => ({ id: i, path: "orchestrator.yml", event: "schedule", created_at: fresh })) });
  assert.equal((await checkRepo(hub, "o/h", NOW, { hub: true })).items[0].text.startsWith("순찰 지킴이"), true);
  // 2.95.1: 열린 Issue 조회가 실패해도 순찰은 따로 센다(여기선 순찰 기록이 없어 🔴, 읽기 실패 줄도 함께)
  const err = await checkRepo(fakeGh({ "/repos/o/x/issues": Object.assign(new Error("x"), { status: 500 }) }), "o/x", NOW);
  assert.equal(err.level, "red");
  assert.match(err.items[0].text, /^읽기 실패\(500\)/);
  assert.ok(err.items.some((i) => /순찰 0\/72회/.test(i.text)));
});

test("publish: opens one [health] issue when not green, comments to the owner on new red, closes on recovery and whenever all green (also after yellow), no issue while green", async () => {
  const red = [judgeRepo({ repo: "o/q", patrol: 1 })];
  const g1 = fakeGh({});
  assert.deepEqual(await publish(g1, "o/h", red, NOW, () => {}), { level: "red", kind: "red", number: 77 });
  assert.ok(g1.calls.some(([m, p, b]) => m === "POST" && p === "/repos/o/h/issues" && b.labels[0] === HEALTH_LABEL));
  assert.ok(g1.calls.some(([m, p, b]) => m === "POST" && p === "/repos/o/h/issues/77/comments" && b.body.startsWith("@o ")));
  // 2.89.1: POST 본문은 '아직 못 알림' 상태라, 알림 완료 상태는 댓글 뒤 마지막 PATCH 본문에서 읽는다.
  const body = g1.calls.filter(([m, p]) => m === "PATCH" && p === "/repos/o/h/issues/77").at(-1)[2].body;
  // 같은 날 다시: 본문만 고치고 알림 없음
  const g2 = fakeGh({ "/repos/o/h/issues": [{ number: 77, state: "open", body }] });
  assert.equal((await publish(g2, "o/h", red, NOW + 3 * 3600_000, () => {})).kind, null);
  assert.ok(!g2.calls.some(([, p]) => p.endsWith("/comments")));
  // 나아짐: 한 번 알리고 닫음
  const g3 = fakeGh({ "/repos/o/h/issues": [{ number: 77, state: "open", body }] });
  assert.equal((await publish(g3, "o/h", [judgeRepo({ repo: "o/q", patrol: 72 })], NOW, () => {})).kind, "recovered");
  assert.ok(g3.calls.some(([m, p, b]) => m === "PATCH" && p === "/repos/o/h/issues/77" && b.state === "closed"));
  // 🟡로 열렸던 Issue가 🟢: 알림 없이 닫음 (#510 검수)
  const yBody = reportBody([judgeRepo({ repo: "o/q", patrol: 72, blocked: [{ number: 5, url: "u", title: "t" }] })], NOW, { level: "yellow", notifiedDay: null });
  assert.equal(readState(yBody).level, "yellow");
  const g5 = fakeGh({ "/repos/o/h/issues": [{ number: 78, state: "open", body: yBody }] });
  assert.equal((await publish(g5, "o/h", [judgeRepo({ repo: "o/q", patrol: 72 })], NOW, () => {})).kind, null);
  assert.ok(g5.calls.some(([m, p, b]) => m === "PATCH" && p === "/repos/o/h/issues/78" && b.state === "closed"), "🟡→🟢 닫힘");
  assert.ok(!g5.calls.some(([, p]) => p.endsWith("/comments")), "🟡→🟢 멘션 없음");
  // 아직 🟡면 열어 둠
  const g6 = fakeGh({ "/repos/o/h/issues": [{ number: 78, state: "open", body: yBody }] });
  await publish(g6, "o/h", [judgeRepo({ repo: "o/q", patrol: 72, fails: [{ name: "ci.yml", count: 3 }] })], NOW, () => {});
  assert.ok(!g6.calls.some(([m, , b]) => m === "PATCH" && b?.state === "closed"), "🟡 그대로면 안 닫음");
  // 초록이고 열린 Issue 없음: 아무것도 안 만듦
  const g4 = fakeGh({});
  await publish(g4, "o/h", [judgeRepo({ repo: "o/q", patrol: 72 })], NOW, () => {});
  assert.ok(!g4.calls.some(([m]) => m !== "GET"));
});

test("workflow: hub-only, read-mostly permissions, daily morning cron backup, runs health.mjs; the keeper wakes it every 3 hours", async () => {
  const y = fs.readFileSync(new URL("../.github/workflows/health.yml", import.meta.url), "utf8");
  assert.match(y, /cron: "29 23 \* \* \*"/);
  assert.match(y, /workflow_dispatch:/);
  assert.match(y, /issues: write/);
  assert.match(y, /actions: read/);
  assert.doesNotMatch(y, /secrets\.BOT_PAT|contents: write|actions: write/);
  assert.match(y, /node scripts\/health\.mjs/);
  // 2.49.0: 안 쓰는 환경변수용 얕은 받기 — 토큰 없이 공개 주소로, 결과는 HEALTH_CLONES로 넘김
  assert.match(y, /git clone -q --depth 1 "https:\/\/github\.com\/\$r"/);
  assert.match(y, /HEALTH_CLONES=/);
  assert.doesNotMatch(y, /x-access-token|github\.token[^\n]*clone/);
  const { tickActions, RETRO_EVERY } = await import("./keeper.mjs");
  assert.ok(tickActions(0, []).some((a) => a.file === "health.yml"));
  assert.ok(!tickActions(1, []).some((a) => a.file === "health.yml"));
  assert.ok(tickActions(RETRO_EVERY, []).some((a) => a.file === "health.yml"));
});

test("caller drift: a project whose engine caller differs from the hub's (or is missing) is yellow and named; the hub is not checked", async () => {
  assert.deepEqual(callerDrift({ "a.yml": "x", "b.yml": "y", "c.yml": "z" }, { "a.yml": "x", "b.yml": "OLD" }), ["b.yml", "c.yml"]);
  assert.equal(judgeRepo({ repo: "o/a", patrol: 72, drift: [] }).level, "green");
  const d = judgeRepo({ repo: "o/a", patrol: 72, drift: ["orchestrator.yml"] });
  assert.equal(d.level, "yellow");
  assert.match(d.items[0].text, /호출 파일 1개.*orchestrator\.yml.*sync-engine/);
  const b64 = (t) => ({ content: Buffer.from(t).toString("base64") });
  const callers = { "orchestrator.yml": "on:\n  repository_dispatch:\n", "wait.yml": "w" };
  const fresh = new Date(NOW - 600_000).toISOString();
  const patrol = Array.from({ length: 72 }, (_, i) => ({ id: i, path: "orchestrator.yml", event: "schedule", created_at: fresh }));
  const g = fakeGh({ "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=schedule": patrol, "/repos/o/q/contents/.github/workflows/orchestrator.yml": b64("on:\n  schedule:\n"), "/repos/o/q/contents/.github/workflows/wait.yml": b64("w") });
  const r = await checkRepo(g, "o/q", NOW, { callers });
  assert.equal(r.level, "yellow");
  assert.match(r.items.map((i) => i.text).join(), /orchestrator\.yml/);
  assert.doesNotMatch(r.items.map((i) => i.text).join(), /wait\.yml/);
  const h = fakeGh({ "/repos/o/h/actions/workflows/orchestrator.yml/runs?event=schedule": patrol });
  await checkRepo(h, "o/h", NOW, { hub: true, callers });
  assert.ok(!h.calls.some(([, p]) => p.includes("/contents/")), "hub callers are the source, not checked");
  const src = fs.readFileSync(new URL("./health.mjs", import.meta.url), "utf8");
  assert.match(src, /projectCaller\(fs\.readFileSync\(`\.github\/workflows\/\$\{f\}`[^)]*\), \{ hub: reg\.hub, ref: eng\.stableRef \}\)/, "main() builds the expected callers like sync-engine does");
  assert.match(src, /checkRepo\(gh, r, now, \{[^}]*callers: ownDrift && !usesNext\(reg, r\) \? callers : null[,}]/, "main() passes the expected callers (지킴이 Issue가 없을 때만, 2.88.0)");
  assert.match(src, /checkRepo\(gh, r, now, \{[^}]*envDir: clones\[r\]/, "main() passes the shallow clone");
});

// 2.88.0 사용자 결정 9: 지킴이 [설정] Issue(🔴 열린 알림)와 건강검진 🟡 줄이 같은 차이를 두 번 알렸다.
test("caller drift is reported once: an open keeper drift issue on the hub turns off health's own per-project comparison", async () => {
  const { keeperReportsDrift, DRIFT_MARK } = await import("./health.mjs");
  const keeper = await import("./keeper.mjs");
  assert.equal(keeper.DRIFT_MARK, DRIFT_MARK, "지킴이와 건강검진이 같은 표시를 씀");
  const gh = (issues, fail = false) => ({ all: async (p) => { assert.match(p, /labels=orch%3Asetup&state=open/); if (fail) throw new Error("x"); return issues; } });
  assert.equal(await keeperReportsDrift(gh([{ body: `${DRIFT_MARK}\n- o/a` }]), "o/hub"), true);
  assert.equal(await keeperReportsDrift(gh([{ body: "빠진 설정" }, { pull_request: {}, body: DRIFT_MARK }]), "o/hub"), false, "다른 [설정] Issue·PR은 아님");
  assert.equal(await keeperReportsDrift(gh([], true), "o/hub"), false, "못 읽으면 직접 비교해 빠뜨리지 않음");
  const src = fs.readFileSync(new URL("./health.mjs", import.meta.url), "utf8");
  assert.match(src, /const ownDrift = !\(await keeperReportsDrift\(gh, hubRepo\)\)/);
  assert.match(src, /callers: ownDrift && !usesNext\(reg, r\) \? callers : null/, "지킴이 Issue가 있으면 프로젝트별 비교를 넘기지 않음");
});

test("one rejected status filter keeps the other failure counts", async () => {
  const fresh = new Date(NOW - 600_000).toISOString();
  const g = fakeGh({ "/repos/o/q/actions/runs?status=startup_failure": Object.assign(new Error("422"), { status: 422 }), "/repos/o/q/actions/runs?status=failure": [1, 2, 3].map((id) => ({ id, name: "ci", path: "ci.yml", event: "push", conclusion: "failure", created_at: fresh })) });
  const r = await checkRepo(g, "o/q", NOW);
  assert.ok(r.items.some((i) => /아직 다시 성공 못 한 3건/.test(i.text)), JSON.stringify(r.items));
  assert.ok(!r.items.some((i) => /읽기 실패/.test(i.text)));
});

// 2.94.3: 실행 실패 상태 조회 일부 실패 — 422만 조용히, 그 밖은 읽기 실패 🟡
const PATROL_KEY = "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=schedule";
const patrol72 = (fresh) => Array.from({ length: 72 }, (_, i) => ({ id: i, path: "orchestrator.yml", event: "schedule", created_at: fresh }));
const failRuns = (fresh) => [1001, 1002, 1003].map((id) => ({ id, name: "ci", path: "ci.yml", event: "push", conclusion: "failure", created_at: fresh }));

test("partial status-filter failure (non-422) is a 🟡 read failure; all-ok is green; all-failed stays one line", async () => {
  const fresh = new Date(NOW - 600_000).toISOString();
  const texts = (r) => r.items.map((i) => i.text);
  const r1 = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), "/repos/o/q/actions/runs?status=failure": Object.assign(new Error("bad gateway"), { status: 502 }) }), "o/q", NOW);
  assert.equal(r1.level, "yellow");
  assert.equal(texts(r1).filter((t) => /읽기 실패\(502\)/.test(t)).length, 1, JSON.stringify(r1.items));
  assert.equal(r1.items.length, 1, "순찰·실행 실패 줄 없음");
  const r2 = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), "/repos/o/q/actions/runs?status=failure": failRuns(fresh), "/repos/o/q/actions/runs?status=timed_out": Object.assign(new Error("connect ECONNRESET https://api.example.test"), { code: "ECONNRESET" }) }), "o/q", NOW);
  assert.ok(texts(r2).some((t) => /아직 다시 성공 못 한 3건/.test(t)), JSON.stringify(r2.items));
  assert.ok(texts(r2).some((t) => /읽기 실패\(ECONNRESET\)/.test(t)), JSON.stringify(r2.items));
  assert.ok(!texts(r2).some((t) => /api\.example\.test|connect/.test(t)));
  const r3 = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh) }), "o/q", NOW);
  assert.equal(r3.level, "green"); assert.equal(r3.items.length, 0);
  const e502 = () => Object.assign(new Error("bad gateway"), { status: 502 });
  const r4 = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), "/repos/o/q/actions/runs?status=": e502() }), "o/q", NOW);
  assert.equal(texts(r4).filter((t) => /읽기 실패\(502\)/.test(t)).length, 1, JSON.stringify(r4.items));
});

test("reportBody 기준 줄: 막힌 호출 조회 1000건 한계 문장이 한 번, 막힌 호출 세기 문장 뒤·밤 문장 앞", () => {
  const S = "막힌 호출 조회는 하루 안에 갱신된 PR·댓글을 각각 최대 1000건까지만 읽어서, 그보다 많으면 일부가 빠질 수 있어요.";
  const PREV = "권한에 막힌 호출 수는 스텝 PR에 적힌 줄만 세요(엔진 2.95.1부터 줄에 총수가 적혀 다 세고, 이름을 못 적은 9종째부터는 '그 밖'으로 묶어요. 그 전 줄은 많은 순 8종까지만 적혀 실제보다 적을 수 있어요).";
  for (const res of [[], [judgeRepo({ repo: "o/a", patrol: 72 })]]) {
    const b = reportBody(res, NOW, { level: "green", notifiedDay: null });
    assert.equal(b, reportBody(res, NOW, { level: "green", notifiedDay: null }));
    const bases = b.split("\n").filter((l) => l.startsWith("기준:"));
    assert.equal(bases.length, 1);
    const line = bases[0];
    assert.equal(line.split(S).length - 1, 1, "기준 줄 안에 정확히 1번");
    assert.equal(b.split(S).length - 1, 1, "보고서 전체에서도 1번");
    assert.equal(line.split(PREV).length - 1, 1);
    assert.ok(line.indexOf(PREV) + PREV.length <= line.indexOf(S));
    assert.ok(line.indexOf(S) < line.indexOf("밤(23~08시 KST)"));
    assert.ok(line.includes(PREV + " " + S + " 밤(23~08시 KST)"), "문장이 줄 안에서 바로 이어짐");
  }
});

test("unused env (2.49.0): same rule as check-projects S2, from a shallow clone; 🟡 only, never a mention", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "health-env-"));
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.writeFileSync(path.join(root, "lib/a.ts"), "process.env.APP_KEY");
  fs.writeFileSync(path.join(root, "docs/M.md"), "| `APP_KEY` | x |\n| `OLD_KEY` | x |\n| `ORCH_PAUSED` | Variable |\n");
  fs.writeFileSync(path.join(root, ".env.example"), "APP_KEY=\nSTALE_ONE=\n");
  fs.writeFileSync(path.join(root, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/M.md", codeDirs: ["lib"] }));
  assert.deepEqual(unusedEnvAt(root).sort(), ["OLD_KEY", "STALE_ONE"]);
  assert.deepEqual(unusedEnvAt(null), []);
  assert.deepEqual(unusedEnvAt(path.join(root, "nope")), [], "missing clone is skipped, not an error");
  fs.writeFileSync(path.join(root, "docs/impact-map.json"), JSON.stringify({ codeDirs: ["lib"] }));
  assert.deepEqual(unusedEnvAt(root), [], "no envDoc → nothing to judge");
  const r = judgeRepo({ repo: "o/a", unusedEnv: ["A", "B", "C", "D", "E"] });
  assert.equal(r.level, "yellow");
  assert.match(r.items[0].text, /안 쓰는 환경변수 5개 \(A, B, C, D 등\)/);
  assert.equal(decideNotify(null, overall([r]), NOW), null);
  assert.equal(judgeRepo({ repo: "o/a", unusedEnv: [] }).level, "green");
  assert.deepEqual(parseClones(" o/a=/t/a o/b=/t/b=x "), { "o/a": "/t/a", "o/b": "/t/b=x" });
  assert.deepEqual(parseClones(undefined), {});
  // checkRepo가 받아 둔 폴더를 읽어 판정에 넣음(읽기 실패와 따로)
  const gh = { all: async () => [], get: async () => null };
  fs.writeFileSync(path.join(root, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/M.md", codeDirs: ["lib"] }));
  const c = await checkRepo(gh, "o/a", NOW, { envDir: root });
  assert.ok(c.items.some((i) => i.level === "yellow" && /안 쓰는 환경변수 2개/.test(i.text)), JSON.stringify(c.items));
});

test("already-fixed failures (2.54.0): a later success of the same workflow (startup_failure: anywhere; others: same branch) takes them out of the 🟡 count", async () => {
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const run = (id, wf, branch, conclusion, h) => ({ id, name: wf === 11 ? "orchestrator" : "ci", workflow_id: wf, head_branch: branch, path: "x.yml", event: "pull_request", conclusion, created_at: at(h) });
  const runs = [
    run(1, 11, "pm/a", "startup_failure", 20), run(2, 11, "pm/b", "startup_failure", 18),   // 워크플로 파일 문제 → 브랜치 무관 한 묶음
    run(3, 12, "pm/c", "failure", 10), run(4, 12, "pm/c", "failure", 9),                     // 같은 브랜치 두 번 → 한 묶음, 늦은 시각 기준
    run(5, 12, "pm/d", "timed_out", 2),
    run(6, 12, "pm/e", "failure", 30),                                                       // 24시간 밖
    run(7, 12, "pm/f", "success", 1),
  ];
  const groups = failGroups(runs, NOW - 86400_000);
  assert.deepEqual(groups.map((g) => [g.key, g.ids, g.at]), [["12@pm/d", [5], at(2)], ["12@pm/c", [3, 4], at(9)], ["11@*", [1, 2], at(18)]]);
  // 2.146.6: 묶음마다 가장 이른 실패 시각(first)부터 성공을 묻는다
  assert.deepEqual(groups.map((g) => [g.key, g.first]), [["12@pm/d", at(2)], ["12@pm/c", at(10)], ["11@*", at(20)]]);
  // 2.144.3: 개수만이 아니라 실제 성공 실행 목록(같은 워크플로·브랜치, 실패보다 늦은 시각)으로 회복을 본다.
  const succ = (n, wf, branch, h) => ({ total_count: n, workflow_runs: n ? [{ id: 9000 + wf, workflow_id: wf, head_branch: branch, conclusion: "success", created_at: at(h) }] : [] });
  const g = fakeGh({
    [`/repos/o/q/actions/workflows/11/runs?status=success&created=${encodeURIComponent(`>=${at(20)}`)}&per_page=1`]: succ(40, 11, "main", 17),
    [`/repos/o/q/actions/workflows/12/runs?branch=pm%2Fc&status=success&created=${encodeURIComponent(`>=${at(10)}`)}&per_page=1`]: succ(1, 12, "pm/c", 8),
    [`/repos/o/q/actions/workflows/12/runs?branch=pm%2Fd&status=success&created=${encodeURIComponent(`>=${at(2)}`)}&per_page=1`]: succ(0),
  });
  assert.deepEqual([...await fixedFailIds(g, "o/q", groups)].sort(), [1, 2, 3, 4]);
  assert.deepEqual([...await fixedFailIds(g, "o/q", groups, 1)], [], "over the cap stays failed (pm/d checked first, not fixed)");
  const boom = { get: async () => { throw Object.assign(new Error("x"), { status: 500 }); } };
  assert.equal((await fixedFailIds(boom, "o/q", groups)).size, 0, "a read error keeps them failed");
  // checkRepo 전체: 고쳐진 4건은 빠지고 남은 1건뿐이라 🟢, 고쳐지지 않았으면 🟡
  const db = { "/repos/o/q/actions/runs?status=failure": runs.filter((r) => r.conclusion === "failure"), "/repos/o/q/actions/runs?status=startup_failure": runs.filter((r) => r.conclusion === "startup_failure"), "/repos/o/q/actions/runs?status=timed_out": runs.filter((r) => r.conclusion === "timed_out"),
    "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=schedule": Array.from({ length: 72 }, (_, i) => ({ id: 1000 + i, path: "orchestrator.yml", event: "schedule", created_at: at(1) })) };
  const ok = fakeGh({ ...db,
    [`/repos/o/q/actions/workflows/11/runs?status=success&created=${encodeURIComponent(`>=${at(20)}`)}&per_page=1`]: succ(40, 11, "main", 17),
    [`/repos/o/q/actions/workflows/12/runs?branch=pm%2Fc&status=success&created=${encodeURIComponent(`>=${at(10)}`)}&per_page=1`]: succ(1, 12, "pm/c", 8) });
  const r = await checkRepo(ok, "o/q", NOW);
  assert.equal(r.level, "green", JSON.stringify(r.items));
  const bad = await checkRepo(fakeGh(db), "o/q", NOW);
  assert.equal(bad.level, "yellow");
  assert.match(bad.items[0].text, /아직 다시 성공 못 한 5건/);
  assert.match(judgeRepo({ repo: "o/q", fails: [{ name: "ci", count: 3 }], fixed: 40 }).items[0].text, /다른 40건은 그 뒤 다시 성공/);
});

test("branch-less ordinary failures (2.94.4): not grouped, never asked, stay failed; startup_failure and same-branch recovery unchanged; no cap use", async () => {
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const run = (id, wf, branch, conclusion, h) => ({ id, name: "ci", workflow_id: wf, head_branch: branch, path: "x.yml", event: "push", conclusion, created_at: at(h) });
  const since = NOW - 86400_000;
  // 2.144.3: 실제 성공 실행 목록. h = 성공 시각(묶음 at보다 늦게), branch = 성공한 브랜치
  const succ = (n, wf = 12, branch = "pm/c", h = 0.5) => ({ total_count: n, workflow_runs: n ? [{ id: 9000 + wf, workflow_id: wf, head_branch: branch, conclusion: "success", created_at: at(h) }] : [] });
  const counting = (db) => { const g = fakeGh(db); const inner = g.get; g.n = 0; g.get = async (p) => { if (!p.includes("/workflows/ci.yml/runs")) g.n++; return inner(p); }; return g; };   // main 마지막 검사(2.204.0)는 회복 확인이 아님
  const q = (wf, h, branch) => `/repos/o/q/actions/workflows/${wf}/runs?${branch ? `branch=${encodeURIComponent(branch)}&` : ""}status=success&created=${encodeURIComponent(`>=${at(h)}`)}&per_page=1`;
  // A
  const a = [run(1, 12, null, "failure", 5), run(2, 12, undefined, "failure", 4), run(3, 12, "", "failure", 3)];
  assert.deepEqual(failGroups(a, since), []);
  const ga = counting({ [q(12, 3)]: succ(1), [q(12, 5)]: succ(1) });
  assert.equal((await fixedFailIds(ga, "o/q", failGroups(a, since))).size, 0);
  assert.equal(ga.n, 0);
  const gc = counting({ "/repos/o/q/actions/runs?status=failure": a, [q(12, 3)]: succ(1), [q(12, 5)]: succ(1), [q(12, 4)]: succ(1),
    "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=schedule": Array.from({ length: 72 }, (_, i) => ({ id: 1000 + i, path: "orchestrator.yml", event: "schedule", created_at: at(1) })) });
  const ra = await checkRepo(gc, "o/q", NOW);
  assert.equal(ra.level, "yellow", JSON.stringify(ra.items));
  assert.ok(ra.items.some((i) => /아직 다시 성공 못 한 3건/.test(i.text) && !/다시 성공\)/.test(i.text) && !/다른 \d+건/.test(i.text)), JSON.stringify(ra.items));
  assert.equal(gc.n, 0);
  // B
  const b = [run(4, 12, "", "timed_out", 2)];
  assert.deepEqual(failGroups(b, since), []);
  const gb = counting({});
  await fixedFailIds(gb, "o/q", failGroups(b, since));
  assert.equal(gb.n, 0);
  assert.equal(countRuns(b, since, await fixedFailIds(gb, "o/q", failGroups(b, since))).fails.reduce((x, f) => x + f.count, 0), 1);
  // C
  const c = [run(5, 12, null, "startup_failure", 6), run(6, 12, "pm/x", "startup_failure", 5)];
  const cg = failGroups(c, since);
  assert.deepEqual(cg.map((g) => g.key), ["12@*"]);
  // 2.146.6: 조회는 가장 이른 실패(6h)부터
  assert.deepEqual([...await fixedFailIds(fakeGh({ [q(12, 6)]: succ(1, 12, "main", 4) }), "o/q", cg)].sort(), [5, 6]);
  // D
  const d = [run(7, 12, "pm/c", "failure", 4)];
  assert.deepEqual([...await fixedFailIds(fakeGh({ [q(12, 4, "pm/c")]: succ(1, 12, "pm/c", 3) }), "o/q", failGroups(d, since))], [7]);
  assert.equal((await fixedFailIds(fakeGh({ [q(12, 4, "pm/c")]: succ(0) }), "o/q", failGroups(d, since))).size, 0);
  // E
  const e = [...Array.from({ length: 41 }, (_, i) => run(100 + i, 200 + i, i % 2 ? "" : null, "failure", 1)), run(300, 12, "pm/c", "failure", 4)];
  const eg = failGroups(e, since);
  assert.equal(eg.length, 1);
  const ge = counting({ [q(12, 4, "pm/c")]: succ(1, 12, "pm/c", 3) });
  assert.deepEqual([...await fixedFailIds(ge, "o/q", eg)], [300]);
  assert.equal(ge.n, 1);
});

test("branch-less failure id duplicated later with a branch stays failed (2.94.4 fix)", async () => {
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const run = (id, wf, branch, conclusion, h) => ({ id, name: "ci", workflow_id: wf, head_branch: branch, path: "x.yml", event: "push", conclusion, created_at: at(h) });
  const since = NOW - 86400_000;
  const url = `/repos/o/q/actions/workflows/12/runs?branch=pm%2Fc&status=success&created=${encodeURIComponent(`>=${at(4)}`)}&per_page=1`;
  for (const bad of [null, undefined, "", 7, {}]) {
    const runs = [run(1, 12, bad, "failure", 4), run(1, 12, "pm/c", "failure", 4)];
    assert.deepEqual(failGroups(runs, since), [], `first branch=${String(bad)}`);
    // 2.144.3: 유효한 성공 실행 응답이어도 묶이지 않은 id는 고침에 들어가지 않는다
    const gh = fakeGh({ [url]: { total_count: 1, workflow_runs: [{ id: 9012, workflow_id: 12, head_branch: "pm/c", conclusion: "success", created_at: at(3) }] } });
    const ids = await fixedFailIds(gh, "o/q", failGroups(runs, since));
    assert.equal(ids.size, 0);
    assert.equal(countRuns(runs, since, ids).fails.reduce((x, f) => x + f.count, 0), 1);
  }
  // 반대 순서(브랜치 있는 것이 먼저)도 같은 id는 한 번만
  const rev = [run(2, 12, "pm/c", "failure", 4), run(2, 12, "", "failure", 4)];
  assert.deepEqual(failGroups(rev, since).map((g) => g.ids), [[2]]);
  // startup_failure 첫 실행 뒤 같은 id 중복도 한 번만
  const st = [run(3, 12, null, "startup_failure", 4), run(3, 12, "pm/c", "failure", 4)];
  assert.deepEqual(failGroups(st, since).map((g) => [g.key, g.ids]), [["12@*", [3]]]);
});

test("reportBody 기준 줄: 회복 확인 40묶음 한계 문장이 한 번, 'ℹ️는 참고만.' 뒤·'권한에 막힌 호출 수는' 앞 (2.94.4)", () => {
  const S = "실행 실패는 그 뒤 같은 워크플로가 다시 성공하면(시작 실패는 어느 브랜치든, 그 밖은 같은 브랜치) 빼는데, 이 확인은 최근 실패 묶음부터 최대 40묶음까지만 하고 조회가 실패하거나 브랜치를 모르는 실패는 그대로 세어서, 이미 고친 실패가 남아 보일 수 있어요.";
  for (const res of [[], [judgeRepo({ repo: "o/a", patrol: 72 })]]) {
    const b = reportBody(res, NOW, { level: "green", notifiedDay: null });
    assert.equal(b, reportBody(res, NOW, { level: "green", notifiedDay: null }));
    const bases = b.split("\n").filter((l) => l.startsWith("기준:"));
    assert.equal(bases.length, 1);
    const line = bases[0];
    assert.equal(b.split(S).length - 1, 1);
    assert.ok(!S.includes("|"));
    assert.ok(line.includes("ℹ️는 참고만. " + S + " 권한에 막힌 호출 수는"), "문장이 줄 안에서 바로 이어짐");
    assert.ok(line.indexOf("ℹ️는 참고만.") + "ℹ️는 참고만.".length <= line.indexOf(S));
  }
});

test("quiet hours (2.71.0): no mention 23:00–07:59 KST; a red held overnight is told at the first morning check; recovery is told only for a red that was told", async () => {
  const kst = (d, h, m = 0) => Date.parse(`2026-12-${d}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+09:00`);
  assert.equal(isQuiet(kst(12, 22, 59)), false); assert.equal(isQuiet(kst(12, 23)), true);
  assert.equal(isQuiet(kst(13, 7, 59)), true); assert.equal(isQuiet(kst(13, 8)), false);
  // 05:25 새 빨강: 멘션 없음, 상태는 '빨강·안 알림'
  const s1 = nextState(null, "red", decideNotify(null, "red", kst(13, 5, 25)), kst(13, 5, 25));
  assert.deepEqual(s1, { level: "red", notifiedDay: null, told: false, toldKeys: [] });
  assert.equal(nextState(s1, "red", null, kst(13, 7, 25)).told, false, "still red at 07:25, still not told");
  // 08:29 아침 점검: 그 빨강을 알림
  const k2 = decideNotify(s1, "red", kst(13, 8, 29));
  assert.equal(k2, "red");
  const s2 = nextState(s1, "red", k2, kst(13, 8, 29));
  assert.deepEqual(s2, { level: "red", notifiedDay: "2026-12-13", told: true, toldKeys: [] });
  // 같은 날 낮: 다시 안 알림, 알린 상태 유지
  assert.equal(decideNotify(s2, "red", kst(13, 11, 29)), null);
  assert.equal(nextState(s2, "red", null, kst(13, 11, 29)).told, true);
  // 알린 빨강이 낮에 나음: 한 번 알림 / 밤에 나음: 멘션 없이(닫기만)
  assert.equal(decideNotify(s2, "green", kst(13, 14)), "recovered");
  assert.equal(decideNotify(s2, "green", kst(13, 23, 30)), null);
  // 밤에 생겨 안 알린 빨강이 아침 전에 나으면(07시 초록 → 10시 초록) 나아짐 멘션도 없음
  assert.equal(decideNotify(s1, "green", kst(13, 10)), null, "never told → no recovered ping");
  assert.equal(nextState(s1, "green", null, kst(13, 7)).told, false);
  // 예전 상태(told 없음)의 빨강은 알린 것으로 봄
  assert.equal(decideNotify({ level: "red", notifiedDay: "2026-12-12" }, "green", kst(13, 10)), "recovered");
  // publish 전체: 밤 05:25엔 Issue는 열되 멘션 댓글 없음
  const g = fakeGh({});
  const out = await publish(g, "o/h", [judgeRepo({ repo: "o/q", patrol: 1 })], kst(13, 5, 25), () => {});
  assert.equal(out.kind, null);
  assert.ok(g.calls.some(([m, p]) => m === "POST" && p === "/repos/o/h/issues"));
  assert.ok(!g.calls.some(([, p]) => p.endsWith("/comments")), "no mention at night");
  assert.deepEqual(readState(g.calls.find(([m, p]) => m === "POST" && p === "/repos/o/h/issues")[2].body), { level: "red", notifiedDay: null, told: false, toldKeys: [] });
});

// 2.89.1: 댓글이 성공한 뒤에만 알림 완료 상태를 저장한다.
test("publish (2.89.1): comment failure keeps 'not told' state so the next check re-notifies; recovery retry survives quiet hours", async () => {
  const kst = (d, h, m = 0) => Date.parse(`2026-12-${d}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+09:00`);
  const red = [judgeRepo({ repo: "o/q", patrol: 1 })], green = [judgeRepo({ repo: "o/q", patrol: 72 })];
  const yellow = [judgeRepo({ repo: "o/q", patrol: 72, fails: [{ name: "ci.yml", count: 3 }] })];
  // post를 감싸 '/comments' 경로만 fails번 502로 실패시킨다.
  const mk = (body, fails = 0) => {
    const g = fakeGh(body === undefined ? {} : { "/repos/o/h/issues": [{ number: 77, state: "open", body }] });
    const orig = g.post; let left = fails;
    g.post = async (p, b) => { if (p.endsWith("/comments") && left-- > 0) { g.calls.push(["POST", p, b]); throw Object.assign(new Error("bad gateway"), { status: 502 }); } return orig(p, b); };
    return g;
  };
  const comments = (g) => g.calls.filter(([m, p]) => m === "POST" && p.endsWith("/comments")).length;
  const closes = (g) => g.calls.filter(([m, , b]) => m === "PATCH" && b?.state === "closed").length;
  const lastBody = (g) => g.calls.filter(([m, , b]) => m === "PATCH" && b?.body).at(-1)[2].body;
  const mkBody = (results, t, s) => reportBody(results, t, s);

  // (a) 새 빨강 댓글 실패
  const a = mk(undefined, 1);
  await assert.rejects(publish(a, "o/h", red, kst(13, 10), () => {}), { status: 502 });
  const aBody = a.calls.find(([m, p]) => m === "POST" && p === "/repos/o/h/issues")[2].body;
  assert.deepEqual(readState(aBody), { level: "red", notifiedDay: null, told: false, toldKeys: [] });
  assert.equal(closes(a), 0);
  // (b) 같은 날 재점검: 다시 알림
  const b = mk(aBody);
  assert.equal((await publish(b, "o/h", red, kst(13, 13), () => {})).kind, "red");
  assert.equal(comments(b), 1);
  assert.deepEqual(readState(lastBody(b)), { level: "red", notifiedDay: "2026-12-13", told: true, toldKeys: [] });
  // (c) 성공 뒤에는 같은 날 재알림 없음
  const c = mk(lastBody(b));
  assert.equal((await publish(c, "o/h", red, kst(13, 16), () => {})).kind, null);
  assert.equal(comments(c), 0);
  // (d) 못 알린 빨강이 green: 회복 멘션 없이 닫힘
  const d = mk(aBody);
  assert.equal((await publish(d, "o/h", green, kst(13, 13), () => {})).kind, null);
  assert.equal(comments(d), 0); assert.equal(closes(d), 1);
  // (e) 알린 빨강 → green에서 회복 댓글 실패: 닫지 않고 retry 표시
  const told = mkBody(red, kst(13, 10), { level: "red", notifiedDay: "2026-12-13", told: true });
  const e1 = mk(told, 1);
  await assert.rejects(publish(e1, "o/h", green, kst(13, 14), () => {}), { status: 502 });
  assert.equal(closes(e1), 0);
  const eBody = lastBody(e1);
  assert.deepEqual(readState(eBody), { level: "red", notifiedDay: "2026-12-13", told: true, retry: true });
  const e2 = mk(eBody);
  assert.equal((await publish(e2, "o/h", green, kst(13, 15), () => {})).kind, "recovered");
  assert.equal(comments(e2), 1); assert.equal(closes(e2), 1);
  assert.equal(readState(lastBody(e2)).retry, undefined, "retry 표시가 사라짐");
  // (f) 정상 경로 회귀: kind null이면 본문 PATCH 1회, 댓글 0회
  const f = mk(told);
  assert.equal((await publish(f, "o/h", red, kst(13, 16), () => {})).kind, null);
  assert.deepEqual(f.calls.filter(([m]) => m !== "GET").map(([m, p]) => `${m} ${p}`), ["PATCH /repos/o/h/issues/77"]);
  const f2 = mk(mkBody(yellow, kst(13, 10), { level: "yellow", notifiedDay: null, told: false }));
  await publish(f2, "o/h", yellow, kst(13, 13), () => {});
  assert.deepEqual(f2.calls.filter(([m]) => m !== "GET").map(([m, p]) => `${m} ${p}`), ["PATCH /repos/o/h/issues/77"]);
  // (g) 🔴 알림 → 🟡 → 🔴 댓글 실패: notifiedDay 초기화로 같은 날 다시 알림
  const g1 = mk(told);
  await publish(g1, "o/h", yellow, kst(13, 11), () => {});
  const g2 = mk(lastBody(g1), 1);
  await assert.rejects(publish(g2, "o/h", red, kst(13, 12), () => {}), { status: 502 });
  const gBody = lastBody(g2);
  assert.deepEqual(readState(gBody), { level: "red", notifiedDay: null, told: false, toldKeys: [] });
  const g3 = mk(gBody);
  assert.equal((await publish(g3, "o/h", red, kst(13, 15), () => {})).kind, "red");
  assert.equal(comments(g3), 1);
  // (h) 회복 실패 뒤 밤 🟢·🟡: 상태·열린 Issue 보존, 아침 🟢이 다시 시도
  const h1 = mk(eBody);
  assert.equal((await publish(h1, "o/h", green, kst(13, 23, 30), () => {})).kind, null);
  assert.equal(comments(h1), 0); assert.equal(closes(h1), 0);
  assert.equal(readState(lastBody(h1)).retry, true);
  const h2 = mk(lastBody(h1));
  assert.equal((await publish(h2, "o/h", green, kst(14, 8, 30), () => {})).kind, "recovered");
  assert.equal(comments(h2), 1); assert.equal(closes(h2), 1);
  const h3 = mk(eBody);
  await publish(h3, "o/h", yellow, kst(13, 23, 30), () => {});
  assert.equal(closes(h3), 0); assert.equal(comments(h3), 0);
  assert.deepEqual(readState(lastBody(h3)), { level: "red", notifiedDay: "2026-12-13", told: true, retry: true });
  // 로그에는 상태 코드만
  const logs = []; const l = mk(undefined, 1);
  await assert.rejects(publish(l, "o/h", red, kst(13, 10), (x) => logs.push(x)));
  assert.ok(logs.includes("health: 알림 댓글 실패 502"));
  // 상태 코드가 없는 오류: 주소·인증 정보·줄바꿈이 로그에 남지 않고 한 줄이다(가짜 값만 사용).
  const bad = [
    "fetch failed https://api.example.test/repos/o/h/issues/1/comments",
    "Authorization: Bearer PLACEHOLDER-TOKEN-0000 rejected",
    "line one\nline two\r\nline three",
    "token=PLACEHOLDER0000 ghp_PLACEHOLDER0000PLACEHOLDER0000 x",
    "http://example.test:8080/p?a=1 and www.example.test/x",
    "\u001b[31mcolor\u001b[0m\ttab",
  ];
  for (const msg of bad) {
    const out = []; const m = mk(undefined, 1);
    const orig = m.post;
    m.post = async (p, b) => { if (p.endsWith("/comments")) throw new Error(msg); return orig(p, b); };
    await assert.rejects(publish(m, "o/h", red, kst(13, 10), (x) => out.push(x)), { message: msg });
    assert.equal(out.length, 1);
    const line = out[0];
    assert.match(line, /^health: 알림 댓글 실패/);
    assert.doesNotMatch(line, /[\r\n\t\u001b]/, msg);
    assert.doesNotMatch(line, /https?:|www\.|example\.test|Bearer|PLACEHOLDER|ghp_|token=|Authorization/i, msg);
    assert.ok(line.length <= "health: 알림 댓글 실패 ".length + 40, msg);
  }
  // 숫자 상태 코드가 있으면 메시지에 주소가 있어도 코드만
  const lg = []; const s = mk(undefined, 0);
  const so = s.post;
  s.post = async (p, b) => { if (p.endsWith("/comments")) throw Object.assign(new Error("https://api.example.test Bearer PLACEHOLDER"), { status: 403 }); return so(p, b); };
  await assert.rejects(publish(s, "o/h", red, kst(13, 10), (x) => lg.push(x)), { status: 403 });
  assert.deepEqual(lg, ["health: 알림 댓글 실패 403"]);
  // 오류가 문자열·undefined여도 로그는 안전하고 원래 값을 다시 던진다
  for (const thrown of ["plain https://api.example.test", undefined]) {
    const out = []; const m = mk(undefined, 0);
    const orig = m.post;
    m.post = async (p, b) => { if (p.endsWith("/comments")) throw thrown; return orig(p, b); };
    await assert.rejects(publish(m, "o/h", red, kst(13, 10), (x) => out.push(x)), (e) => e === thrown);
    assert.equal(out.length, 1);
    assert.doesNotMatch(out[0], /https?:|example\.test/);
  }
});

// 2.88.0: 막힌 호출 수를 매일 점검에서 센다. 2.94.0 사람 결정(12-12)으로 읽기·출력 명령 7개를 허용했고, 더 넓힐지는 사람이 정한다.
test("denied calls: health counts 'permission-denied calls' from the last day's PR bodies and comments; info below the line, yellow at it", async () => {
  const { deniedCount, DENIED_WARN } = await import("./health.mjs");
  const { formatTools } = await import("./orch/tools.mjs");
  const line = formatTools({ counts: { Bash: 9 }, skills: [], agents: [], verify: [], denied: ["Bash(cd&&node)×3", "Monitor"] });   // 스텝 PR에 실제로 적히는 줄
  assert.match(line, /권한에 막힌 호출 4번: `Bash\(cd&&node\)×3`, `Monitor`/);
  assert.deepEqual(deniedCount([line, "권한에 막힌 호출: `Bash(cd&&node)×2` | 끝", null, "다른 글"]), { total: 6, top: [["Bash(cd&&node)", 5], ["Monitor", 1]] });
  assert.equal(deniedCount([]).total, 0);
  // 2.88.0 Codex 리뷰: 파이프가 든 명령 이름(`Bash(node|tail)`)에서 세기가 끊기던 문제
  const piped = formatTools({ counts: { Bash: 2 }, skills: [], agents: [], verify: [], denied: ["Bash(node|tail)", "Monitor"] });
  assert.deepEqual(deniedCount([piped]), { total: 2, top: [["Bash(node|tail)", 1], ["Monitor", 1]] });
  const few = judgeRepo({ repo: "o/a", patrol: 72, denied: { total: 3, top: [["Monitor", 3]] } });
  assert.equal(few.level, "green", "참고 줄은 상태를 올리지 않음");
  assert.equal(few.items[0].level, "info");
  assert.match(few.items[0].text, /권한에 막힌 호출 3번 \(`Monitor` 3\).*허용 목록을 넓힐지는 사람이 정함/);
  const many = judgeRepo({ repo: "o/a", patrol: 72, denied: { total: DENIED_WARN, top: [["Bash(cd&&node)", DENIED_WARN]] } });
  assert.equal(many.level, "yellow");
  assert.match(many.items[0].text, /PM이 넓힐지 제안/);
  assert.match(many.items[0].text, /허용 목록을 넓힐지는 사람이 정함/);
  for (const r of [few, many]) {
    assert.doesNotMatch(r.items[0].text, /지켜보는 중/);
    assert.doesNotMatch(r.items[0].text, /그대로 두고/);
  }
  assert.equal(judgeRepo({ repo: "o/a", patrol: 72, denied: { total: 0, top: [] } }).items.length, 0);
  const src = fs.readFileSync(new URL("./health.mjs", import.meta.url), "utf8");
  assert.match(src, /issues\/comments\?since=/, "checkRepo가 지난 하루 댓글을 읽음");
  assert.match(src, /out\.denied = deniedCount\(/);
});

test("denied calls: stale 'keep watching' decision is gone from health.mjs and the manual points at 2.94.0", () => {
  const src = fs.readFileSync(new URL("./health.mjs", import.meta.url), "utf8");
  assert.ok(!src.includes("그대로 두고 지켜보는 중"));
  assert.ok(!src.includes('그대로 두고 며칠 지켜보기"):'));
  const manual = fs.readFileSync(new URL("../docs/ORCH_MANUAL.md", import.meta.url), "utf8");
  const lines = manual.split("\n").filter((l) => l.includes("**권한에 막힌 호출(엔진 2.88.0)**"));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes("2.94.0"));
  assert.ok(!lines[0].includes('며칠 지켜보기"의 확인 방법이에요'));
});

// 2.88.1: 막힌 호출은 엔진 스텝 PR(본문 <!-- orch-run:N:S -->)의 본문과 그 PR 댓글만 센다.
test("deniedTexts (2.88.1): only step PR bodies (opened in the window) and comments on step PRs (posted in the window)", async () => {
  const { deniedTexts, deniedCount, STEP_PR_RE } = await import("./health.mjs");
  const since = NOW - 86400_000;
  const fresh = new Date(NOW - 3600_000).toISOString(), old = new Date(NOW - 2 * 86400_000).toISOString();
  const url = (n) => `https://api.example/repos/o/q/issues/${n}`;
  assert.match("x <!-- orch-run:12:3 --> y", STEP_PR_RE);
  assert.doesNotMatch("<!-- orch-run:x:3 -->", STEP_PR_RE);
  const prs = [
    { number: 5, created_at: fresh, body: "<!-- orch-run:1:1 -->\n권한에 막힌 호출: `Bash(cd&&node)×3`" },
    { number: 6, created_at: fresh, body: "일반 PR\n권한에 막힌 호출: `X×7`" },
    { number: 3, created_at: old, body: "<!-- orch-run:1:2 -->\n권한에 막힌 호출: `Old×40`" },
  ];
  const comments = [
    { issue_url: url(5), created_at: fresh, body: "권한에 막힌 호출: `Monitor`" },
    { issue_url: url(5), created_at: fresh, body: "권한에 막힌 호출: `Bash(node|tail)`" },
    { issue_url: url(9), created_at: fresh, body: "권한에 막힌 호출: `Issue×4`" },
    { issue_url: url(6), created_at: fresh, body: "권한에 막힌 호출: `Plain×5`" },
    { issue_url: url(3), created_at: fresh, body: "권한에 막힌 호출: `Late×2`" },
    { issue_url: url(3), created_at: old, body: "권한에 막힌 호출: `Stale×6`" },
  ];
  // 최근 스텝 PR #5: 본문 3 + 댓글 2 = 5
  assert.equal(deniedCount(deniedTexts(prs.slice(0, 2), comments.slice(0, 4), since)).total, 5);
  // 일반 Issue #9 댓글, 표시 없는 PR #6 본문·댓글 → 0
  assert.equal(deniedCount(deniedTexts([prs[1]], [comments[2], comments[3]], since)).total, 0);
  // 오래된 스텝 PR #3: 본문 빠짐, 하루 안 댓글(2)만 들어감, 하루 밖 댓글 빠짐
  const all = deniedCount(deniedTexts(prs, comments, since));
  assert.equal(all.total, 7);
  assert.deepEqual(all.top.map(([k]) => k).sort(), ["Bash(cd&&node)", "Bash(node|tail)", "Late", "Monitor"]);
  // 입력 독립 처리
  assert.equal(deniedCount(deniedTexts([prs[0]], [], since)).total, 3);
  assert.equal(deniedCount(deniedTexts([prs[0]], null, since)).total, 3);
  assert.deepEqual(deniedTexts(null, comments, since), [], "스텝 PR 번호 집합이 비면 댓글도 안 셈");
  assert.deepEqual(deniedTexts(null, null, since), []);
  assert.deepEqual(deniedTexts([], [], since), []);
  assert.deepEqual(deniedTexts(undefined, undefined, since), []);
});

test("checkRepo denied (2.88.1): step PR bodies + their comments only; PRs by updated; read failure shows no denied line", async () => {
  const fresh = new Date(NOW - 3600_000).toISOString(), old = new Date(NOW - 2 * 86400_000).toISOString();
  const url = (n) => `https://api.example/repos/o/q/issues/${n}`;
  const db = {
    "/repos/o/q/issues/comments": [
      { issue_url: url(1), created_at: fresh, body: "권한에 막힌 호출: `Monitor`" },
      { issue_url: url(3), created_at: fresh, body: "권한에 막힌 호출: `Late`" },
      { issue_url: url(9), created_at: fresh, body: "권한에 막힌 호출: `Issue×5`" },
    ],
    "/repos/o/q/issues": [],
    "/repos/o/q/pulls": [
      { number: 1, created_at: fresh, updated_at: fresh, body: "<!-- orch-run:1:1 -->\n권한에 막힌 호출: `Bash(cd&&node)×3`" },
      { number: 3, created_at: old, updated_at: fresh, body: "<!-- orch-run:1:2 -->\n권한에 막힌 호출: `Old×40`" },
      { number: 6, created_at: fresh, updated_at: fresh, body: "일반 PR\n권한에 막힌 호출: `Plain×7`" },
    ],
  };
  const gh = fakeGh(db);
  const r = await checkRepo(gh, "o/q", NOW);
  const line = r.items.find((i) => /권한에 막힌 호출/.test(i.text));
  assert.ok(line, JSON.stringify(r.items));
  assert.match(line.text, /권한에 막힌 호출 5번 /, "본문 3 + #1 댓글 1 + #3 댓글 1");
  assert.doesNotMatch(line.text, /Old|Plain|Issue/);
  const pullsCall = gh.calls.find(([, p]) => p.startsWith("/repos/o/q/pulls"));
  assert.ok(pullsCall);
  assert.match(pullsCall[1], /sort=updated/);
  assert.doesNotMatch(pullsCall[1], /per_page/);
  const commentsCall = gh.calls.find(([, p]) => p.startsWith("/repos/o/q/issues/comments"));
  assert.doesNotMatch(commentsCall[1], /per_page/);
  // updated_at이 하루 밖인 스텝 PR은 들어오지 않음
  const stale = fakeGh({ ...db, "/repos/o/q/pulls": [{ number: 1, created_at: old, updated_at: old, body: "<!-- orch-run:1:1 -->" }] });
  const rs = await checkRepo(stale, "o/q", NOW);
  assert.ok(!rs.items.some((i) => /권한에 막힌 호출/.test(i.text)), JSON.stringify(rs.items));
  // PR 조회 실패: 읽기 실패 줄, 막힌 호출 줄 없음(0번으로 보이지 않음)
  const fail = await checkRepo(fakeGh({ ...db, "/repos/o/q/pulls": Object.assign(new Error("boom"), { status: 502 }) }), "o/q", NOW);
  assert.ok(fail.items.some((i) => /읽기 실패/.test(i.text)), JSON.stringify(fail.items));
  assert.ok(!fail.items.some((i) => /권한에 막힌 호출/.test(i.text)));
});

test("denied boundary (2.88.1): 9 → info/green, 10 and 11 → yellow '하루 10번 이상'; never '번 넘음'", async () => {
  const { DENIED_WARN } = await import("./health.mjs");
  assert.equal(DENIED_WARN, 10);
  const j = (total) => judgeRepo({ repo: "o/a", patrol: 72, denied: { total, top: [["Monitor", total]] } });
  const r9 = j(9), r10 = j(10), r11 = j(11);
  assert.equal(r9.items[0].level, "info"); assert.equal(r9.level, "green");
  assert.equal(r10.items[0].level, "yellow"); assert.equal(r10.level, "yellow");
  assert.match(r10.items[0].text, /하루 10번 이상/);
  assert.equal(r11.items[0].level, "yellow"); assert.equal(r11.level, "yellow");
  for (const r of [r9, r10, r11]) assert.doesNotMatch(r.items[0].text, /번 넘음/);
});

test("denied limit (2.95.1): step PR line carries the total, so deniedCount no longer undercounts past 8 kinds or a 900-char cut; composite Bash label counts as one kind", async () => {
  const { deniedCount, DENIED_REST } = await import("./health.mjs");
  const { deniedCalls, formatTools } = await import("./orch/tools.mjs");
  const make = (denied, skills = []) => formatTools({ counts: { Bash: 1 }, skills, agents: [], verify: [], denied });
  // A: 서로 다른 10종 → 줄에는 이름 8종 + '외 2종', 총수 10은 그대로
  const tenKinds = deniedCalls(Array.from({ length: 10 }, (_, i) => ({ tool_name: `Tool${i}` })));
  assert.equal(tenKinds.length, 10);
  const a = deniedCount([make(tenKinds)]);
  assert.equal(a.total, 10, "실제 10 → 기록 10 (2.94.x까지는 8)");
  assert.equal(a.top.length, 9);
  assert.deepEqual(a.top.find(([k]) => k === DENIED_REST), [DENIED_REST, 2]);
  // B: 같은 종류 반복은 빠지지 않음
  const mon = deniedCalls(Array.from({ length: 10 }, () => ({ tool_name: "Monitor" })));
  assert.deepEqual(mon, ["Monitor×10"]);
  assert.deepEqual(deniedCount([make(mon)]), { total: 10, top: [["Monitor", 10]] });
  // C: 엔진 2.94.0 복합 표시는 한 종류
  assert.deepEqual(deniedCount([make(["Bash(mkdir&&cat[>파일,밖 경로])×3"])]), { total: 3, top: [["Bash(mkdir&&cat[>파일,밖 경로])", 3]] });
  // D: 빈 입력
  assert.deepEqual(deniedCalls([]), []);
  const d = make([]);
  assert.ok(!d.includes("권한에 막힌 호출"));
  assert.equal(deniedCount([d]).total, 0);
  // E: 뒤 칸(스킬)이 길어 900자에서 잘려도 막힌 호출은 둘째 칸이라 그대로 남음
  const e = make(["Tool0", "Tool1", "Tool2"], ["x".repeat(1000)]);
  assert.equal(e.length, 900);
  assert.equal(deniedCount([e]).total, 3, "실제 3 → 기록 3 (2.94.x까지는 잘려서 1 또는 0)");
  // F: 옛 줄(총수 없음)은 적힌 것만 센다
  assert.deepEqual(deniedCount(["권한에 막힌 호출: `Tool0`, `Monitor×2`"]), { total: 3, top: [["Monitor", 2], ["Tool0", 1]] });
});

test("checkRepo (2.88.2): a failed denied/earlier read still compares engine callers; the failure is only a read-failure line, never '0 denied'", async () => {
  const callers = { "orchestrator.yml": "on:\n  repository_dispatch:\n" };
  const b64 = (t) => ({ content: Buffer.from(t).toString("base64") });
  const fresh = new Date(NOW - 600_000).toISOString();
  const patrol = Array.from({ length: 72 }, (_, i) => ({ id: i, path: "orchestrator.yml", event: "schedule", created_at: fresh }));
  const PATROL = "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=schedule";
  const FILE = "/repos/o/q/contents/.github/workflows/orchestrator.yml";
  const e502 = () => Object.assign(new Error("boom"), { status: 502 });
  const texts = (r) => r.items.map((i) => i.text);
  const fileCalls = (g) => g.calls.filter(([m, p]) => m === "GET1" && p === FILE).length;
  const contentsCalls = (g) => g.calls.filter(([, p]) => p.includes("/contents/")).length;
  const expectDriftAndFailure = (g, r, label) => {
    assert.equal(fileCalls(g), 1, label);
    assert.ok(texts(r).some((t) => /읽기 실패\(502\)/.test(t)), `${label}: ${JSON.stringify(r.items)}`);
    assert.ok(texts(r).some((t) => /호출 파일 1개.*orchestrator\.yml/.test(t)), `${label}: ${JSON.stringify(r.items)}`);
    assert.ok(!texts(r).some((t) => /권한에 막힌 호출/.test(t)), label);
    assert.equal(r.level, "yellow", label);
  };
  // (a) PR 조회 502, 원격 호출 파일이 다름
  const ga = fakeGh({ [PATROL]: patrol, "/repos/o/q/pulls": e502(), [FILE]: b64("on:\n  schedule:\n") });
  expectDriftAndFailure(ga, await checkRepo(ga, "o/q", NOW, { callers }), "(a)");
  // (b) PR은 정상, 댓글 조회만 502 (comments 키를 issues 키보다 먼저)
  const gb = fakeGh({ [PATROL]: patrol, "/repos/o/q/issues/comments": e502(), "/repos/o/q/issues": [], "/repos/o/q/pulls": [], [FILE]: b64("on:\n  schedule:\n") });
  expectDriftAndFailure(gb, await checkRepo(gb, "o/q", NOW, { callers }), "(b)");
  // (c) PR 502, 파일은 기대와 같음: 잘못된 차이 경고 없음
  const gc = fakeGh({ [PATROL]: patrol, "/repos/o/q/pulls": e502(), [FILE]: b64(callers["orchestrator.yml"]) });
  const rc = await checkRepo(gc, "o/q", NOW, { callers });
  assert.ok(!texts(rc).some((t) => /호출 파일/.test(t)), JSON.stringify(rc.items));
  assert.ok(texts(rc).some((t) => /읽기 실패/.test(t)), JSON.stringify(rc.items));
  // (d) 허브는 호출 파일을 조회하지 않음
  const gd = fakeGh({ "/repos/o/q/pulls": e502(), [FILE]: b64("on:\n  schedule:\n") });
  await checkRepo(gd, "o/q", NOW, { hub: true, callers });
  assert.equal(contentsCalls(gd), 0);
  // (e) callers 없음(지킴이 Issue가 알림)이면 비교하지 않음
  const ge = fakeGh({ [PATROL]: patrol, "/repos/o/q/pulls": e502(), [FILE]: b64("on:\n  schedule:\n") });
  await checkRepo(ge, "o/q", NOW);
  assert.equal(contentsCalls(ge), 0);
  // (f) 앞선 열린 Issue 조회가 502여도 호출 파일 비교는 계속
  const gf = fakeGh({ "/repos/o/q/issues/comments": [], "/repos/o/q/issues": e502(), [PATROL]: patrol, [FILE]: b64("on:\n  schedule:\n") });
  const rf = await checkRepo(gf, "o/q", NOW, { callers });
  assert.ok(texts(rf).some((t) => /호출 파일 1개.*orchestrator\.yml/.test(t)), JSON.stringify(rf.items));
  assert.ok(texts(rf).some((t) => /읽기 실패\(502\)/.test(t)), JSON.stringify(rf.items));
  // (g) 호출 파일 조회 자체가 502: 차이 줄 없이 읽기 실패, 막힌 호출 결과는 유지
  const hour = new Date(NOW - 3600_000).toISOString();
  const gg = fakeGh({ [PATROL]: patrol, "/repos/o/q/pulls": [{ number: 1, created_at: hour, updated_at: hour, body: "<!-- orch-run:1:1 -->\n권한에 막힌 호출: `Monitor`" }], [FILE]: e502() });
  const rg = await checkRepo(gg, "o/q", NOW, { callers });
  assert.ok(texts(rg).some((t) => /읽기 실패\(502\)/.test(t)), JSON.stringify(rg.items));
  assert.ok(!texts(rg).some((t) => /호출 파일/.test(t)), JSON.stringify(rg.items));
  assert.ok(texts(rg).some((t) => /권한에 막힌 호출/.test(t)), JSON.stringify(rg.items));
});

// Codex 지적: 오류 설명은 허용 목록(상태 코드·알려진 네트워크 오류 코드·'오류')만. 메시지 일부를 그대로 내보내는 길이 없다.
test("safeReason: allowlist only — status, known network code or '오류'; never any part of the message", async () => {
  const { safeReason, reportFatal } = await import("./health.mjs");
  const msg = (m, extra = {}) => Object.assign(new Error(m), extra);
  const cases = [
    // 감사 반례
    [msg("getaddrinfo ENOTFOUND api.example.test"), "ENOTFOUND"],
    [msg("connect ETIMEDOUT 192.0.2.1:443"), "ETIMEDOUT"],
    [msg("Authorization: token dummy"), "오류"],
    [msg("token= dummy"), "오류"],
    // 같은 종류: IPv6·포트·공백 있는 비밀번호·인증 방식 변형·섞인 메시지
    [msg("connect [2001:db8::1]:443"), "오류"],
    [msg("connect ECONNREFUSED [2001:db8::1]:443"), "ECONNREFUSED"],
    [msg("password= sample"), "오류"],
    [msg("password : sample value"), "오류"],
    [msg("Authorization:Basic dummy"), "오류"],
    [msg("authorization = Bearer  dummy"), "오류"],
    [msg("Proxy-Authorization: Digest dummy"), "오류"],
    [msg("x-api-key: dummy"), "오류"],
    [msg("cookie: sid=dummy"), "오류"],
    [msg("user:dummy@host.example.test failed"), "오류"],
    [msg("api.example.test:8443 dummy"), "오류"],
    [msg("10.0.0.1 refused"), "오류"],
    [msg("request to https://api.example.test/x failed, reason: read ECONNRESET token=dummy"), "ECONNRESET"],
    [msg("fetch failed", { cause: msg("connect ETIMEDOUT 192.0.2.1:443", { code: "ETIMEDOUT", address: "192.0.2.1", port: 443 }) }), "ETIMEDOUT"],
    [msg("x", { code: "EAI_AGAIN", hostname: "api.example.test" }), "EAI_AGAIN"],
    [msg("x", { code: "dummy-not-a-code" }), "오류"],
    [msg("EDUMMY api.example.test"), "오류"],
    [msg("x", { name: "AbortError" }), "AbortError"],
    [msg("x", { status: 502 }), "502"],
    [msg("x", { status: "403" }), "403"],
    [msg("api.example.test", { status: 99 }), "오류"],
    [msg("api.example.test", { status: "dummy" }), "오류"],
    ["plain api.example.test", "오류"],
    ["connect ETIMEDOUT 192.0.2.1:443", "ETIMEDOUT"],
    [undefined, "오류"],
    [null, "오류"],
    [{ message: 42 }, "오류"],
  ];
  for (const [e, want] of cases) assert.equal(safeReason(e), want, String(e?.message ?? e));
  // checkRepo의 읽기 실패 줄(Issue 본문에 올라감)도 같은 허용 목록
  const leaky = await checkRepo(fakeGh({ "/repos/o/q/pulls": new Error("getaddrinfo ENOTFOUND api.example.test token= dummy") }), "o/q", NOW);
  const failLine = leaky.items.find((i) => /읽기 실패/.test(i.text));
  assert.ok(failLine, JSON.stringify(leaky.items));
  assert.match(failLine.text, /읽기 실패\(ENOTFOUND\)/);
  assert.doesNotMatch(JSON.stringify(leaky.items), /example\.test|dummy|token/);
  // 최상위 실패 처리: 원문·스택·추가 속성을 찍지 않고 안전한 한 줄 + 종료 코드 1
  const secretish = msg("request to https://api.example.test/repos/o/h failed: Authorization: token dummy", { code: "ETIMEDOUT", headers: { authorization: "token dummy" } });
  const out = [];
  assert.equal(reportFatal(secretish, (...a) => out.push(a)), 1);
  assert.equal(out.length, 1);
  assert.equal(out[0].length, 1, "문자열 하나만 출력(오류 객체를 넘기지 않음)");
  assert.equal(out[0][0], "health: 실패 ETIMEDOUT");
  const o2 = [];
  assert.equal(reportFatal(undefined, (...a) => o2.push(a)), 1);
  assert.deepEqual(o2, [["health: 실패 오류"]]);
  // 진입점이 원래 오류 객체를 console.error로 찍지 않고 reportFatal 결과로 종료한다
  const src = fs.readFileSync(new URL("./health.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /console\.error\(e\)/);
  assert.match(src, /main\(\)\.catch\(\(e\) => process\.exit\(reportFatal\(e\)\)\)/);
});

test("publish (2.89.1): comment failure logs once (no duplicate at top level), rethrows the original error, and no output carries address/auth", async () => {
  const { reportFatal } = await import("./health.mjs");
  const red = [{ repo: "o/q", level: "red", items: [{ level: "red", text: "x" }] }];
  const now = Date.parse("2026-12-13T10:00:00+09:00");
  const inputs = [
    Object.assign(new Error("getaddrinfo ENOTFOUND api.example.test"), { code: "ENOTFOUND" }),
    new Error("connect ETIMEDOUT 192.0.2.1:443 Authorization: token dummy"),
    new Error("token= dummy password= sample [2001:db8::1]:443"),
    Object.assign(new Error("https://api.example.test token dummy"), { status: 502 }),
  ];
  const forbidden = /example\.test|192\.0\.2|2001:db8|dummy|sample|https?:|Authorization|token/i;
  for (const err of inputs) {
    const g = fakeGh({ "/repos/o/h/issues": [] });
    const orig = g.post;
    g.post = async (p, b) => { if (p.endsWith("/comments")) throw err; return orig(p, b); };
    const lines = [];
    const log = (...a) => lines.push(a.map(String).join(" "));
    let caught;
    await publish(g, "o/h", red, now, log).catch((e) => { caught = e; });
    assert.equal(caught, err, "원래 오류 그대로 다시 던짐");
    assert.equal(reportFatal(caught, log), 1);
    assert.equal(lines.length, 1, `댓글 실패는 한 번만 기록: ${JSON.stringify(lines)}`);
    assert.match(lines[0], /^health: 알림 댓글 실패 (?:\d{3}|E[A-Z_]+|오류)$/);
    for (const l of lines) assert.doesNotMatch(l, forbidden, l);
  }
});

test("reportBody 기준 줄은 막힌 호출 집계 한계를 항상 알린다", () => {
  const SENT = "권한에 막힌 호출 수는 스텝 PR에 적힌 줄만 세요(엔진 2.95.1부터 줄에 총수가 적혀 다 세고, 이름을 못 적은 9종째부터는 '그 밖'으로 묶어요. 그 전 줄은 많은 순 8종까지만 적혀 실제보다 적을 수 있어요).";
  const state = { level: "green", notifiedDay: null };
  const body = reportBody([judgeRepo({ repo: "o/a", patrol: 72 })], NOW, state);
  assert.equal(body.split(SENT).length, 2, "정확히 1번");
  const line = body.split("\n").find((l) => l.startsWith("기준:"));
  assert.ok(line.includes(SENT));
  assert.ok(line.indexOf("ℹ️는 참고만.") !== -1 && line.indexOf("ℹ️는 참고만.") < line.indexOf(SENT));
  assert.ok(line.indexOf(SENT) < line.indexOf("밤(23~08시 KST)"));
  assert.ok(!SENT.includes("|"));
  const r9 = judgeRepo({ repo: "o/a", patrol: 72, denied: { total: 9, top: [["Monitor", 9]] } });
  assert.equal(r9.level, "green");
  assert.equal(r9.items[0].level, "info");
  assert.equal(reportBody([r9], NOW, state).split(SENT).length, 2);
  assert.equal(reportBody([], NOW, state).split(SENT).length, 2, "빈 입력");
  assert.equal(reportBody([r9], NOW, state), reportBody([r9], NOW, state), "멱등");
  assert.deepEqual(readState(body), state);
});

test("reportBody 기준 줄은 순찰 부족의 🟡 예외를 판정과 같게 알린다", () => {
  const PAT = "순찰이 24시간에 36회 미만(단 일시정지 중이거나 최근 6시간 순찰이 9회 이상이면 🟡)·지킴이 꺼짐·3시간 넘게 사람 판단을 기다리는 계획(PM 자동 재개가 끝난 뒤)은 🔴";
  const SENT = "권한에 막힌 호출 수는 스텝 PR에 적힌 줄만 세요(엔진 2.95.1부터 줄에 총수가 적혀 다 세고, 이름을 못 적은 9종째부터는 '그 밖'으로 묶어요. 그 전 줄은 많은 순 8종까지만 적혀 실제보다 적을 수 있어요).";
  const state = { level: "green", notifiedDay: null };
  const body = reportBody([judgeRepo({ repo: "o/a", patrol: 72 })], NOW, state);
  const line = body.split("\n").find((l) => l.startsWith("기준:"));
  assert.ok(line.includes(PAT));
  assert.equal(body.split(PAT).length, 2, "정확히 1번");
  assert.ok(line.indexOf(PAT) < line.indexOf("ℹ️는 참고만."));
  assert.ok(line.indexOf("ℹ️는 참고만.") < line.indexOf(SENT));
  assert.ok(line.indexOf(SENT) < line.indexOf("밤(23~08시 KST)"));
  assert.equal(reportBody([], NOW, state).split(PAT).length, 2, "빈 입력");
  assert.equal(reportBody([], NOW, state), reportBody([], NOW, state), "멱등");
  assert.equal(judgeRepo({ repo: "o/a", patrol: 20, patrolRecent: 0, paused: true }).level, "yellow");
  assert.equal(judgeRepo({ repo: "o/a", patrol: 20, patrolRecent: 9 }).level, "yellow");
  assert.equal(judgeRepo({ repo: "o/a", patrol: 20, patrolRecent: 8 }).level, "red");
  assert.equal(judgeRepo({ repo: "o/a", patrol: 35 }).level, "red");
  assert.equal(judgeRepo({ repo: "o/a", patrol: 36 }).level, "green");
  assert.ok(!PAT.includes("|"));
});


test("2.95.1 checkRepo: 열린 Issue 조회가 실패해도 순찰·지킴이·막힌 호출은 따로 센다", async () => {
  const fresh = new Date(NOW - 3600_000).toISOString();
  const gh = fakeGh({
    "/repos/o/h/issues": Object.assign(new Error("x"), { status: 502 }),
    "/repos/o/h/actions/workflows/orchestrator.yml/runs?event=schedule": [{ id: 1, path: ".github/workflows/orchestrator.yml", event: "schedule", created_at: fresh }],
    "/repos/o/h/actions/workflows/orchestrator.yml/runs?event=repository_dispatch": Object.assign(new Error("nf"), { status: 404 }),
  });
  const r = await checkRepo(gh, "o/h", NOW, { hub: true });
  const texts = r.items.map((i) => i.text);
  assert.ok(texts.some((t) => /^읽기 실패\(502\)/.test(t)), JSON.stringify(texts));
  assert.ok(texts.some((t) => /지난 24시간 순찰 1\/72회/.test(t)), "순찰이 적은 것도 보인다");
  assert.ok(texts.some((t) => /순찰 지킴이\(keeper\.yml\)가 꺼져 있음/.test(t)), "지킴이 점검도 돈다");
  assert.equal(r.level, "red");
  assert.ok(gh.calls.some(([, p]) => p.includes("/pulls?state=all")), "막힌 호출 조회도 한다");
  // 실행 조회가 실패해도 열린 알림은 보인다
  const g2 = fakeGh({
    "/repos/o/q/issues": [{ number: 5, title: "[알림] x", html_url: "a", labels: [{ name: "orch:alert" }], updated_at: fresh }],
    "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=schedule": Object.assign(new Error("x"), { status: 500 }),
  });
  const r2 = await checkRepo(g2, "o/q", NOW);
  assert.ok(r2.items.some((i) => /^열린 알림/.test(i.text)));
  assert.ok(!r2.items.some((i) => /순찰 0\//.test(i.text)), "못 읽은 순찰을 0회로 보이지 않는다");
});


test("2.214.0 PM 진단이 AI 한도가 풀리기를 기다리는 계획은 3시간이 넘어도 사람 몫으로 알리지 않음(#919)", async () => {
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const issue = (number, extra) => ({ number, title: `[plan] ${number}`, html_url: `u${number}`, labels: [{ name: "orch:blocked" }], updated_at: at(0.1),
    body: `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status: "blocked", blockedAt: at(5), updatedAt: at(5), ...extra })} -->` });
  const gh = fakeGh({ "/repos/o/t/issues": [
    issue(1, { pmWaitUntil: at(-2) }),                       // 2시간 뒤 풀림 → 기다리는 중
    issue(2, { pmWaitUntil: at(1) }),                        // 한 시간 전에 풀렸는데 진단이 안 옴 → 알림
    issue(3, { pmWaitUntil: at(-2), unblockAt: at(4) }),     // 이미 진단함 → 알림
    issue(4, {}),
  ] });
  const r = await checkRepo(gh, "o/t", NOW);
  assert.deepEqual(r.items.filter((i) => /사람 판단을 기다리는 계획/.test(i.text)).map((i) => /#(\d+)/.exec(i.text)[1]), ["2", "3", "4"]);
});

test("2.96.0 사람 판단 대기 계획: 멈춘 지 3시간이면 🔴·멘션, 시각은 중단 시각(blockedAt) 기준", async () => {
  // 재발 방지: 2026-12-06~11 퀀트 계획 10개(#361 등)가 'PM 점검 — 사람 판단 필요' 댓글만 남긴 채 4~5일 멈췄고,
  // 건강검진은 24시간 넘어야 🟡(멘션 없음)이었다. 12-12 ai-teaching #296도 03:36Z 멈춤 → 12:05Z에야 사람이 재개(8.5시간).
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const st = (blockedAt) => `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status: "blocked", blockedAt, updatedAt: blockedAt })} -->`;
  const issue = (number, blockedAt, updated_at = at(0.1)) => ({ number, title: `[plan] ${number}`, html_url: `u${number}`, labels: [{ name: "orch:blocked" }], body: st(blockedAt), updated_at });
  const gh = fakeGh({ "/repos/o/t/issues": [
    issue(296, at(4)),           // 4시간 전 멈춤, 방금 댓글이 달려 updated_at은 새것 → 그래도 알림
    issue(361, at(5 * 24)),      // 5일 멈춤 → 알림
    issue(400, at(1)),           // 1시간 전 멈춤 → 아직 PM 자동 재개 몫
    { ...issue(401, at(9)), labels: [] },   // 멈춤 표시 없음(취소·재개됨) → 아님
  ] });
  const r = await checkRepo(gh, "o/t", NOW);
  const waits = r.items.filter((i) => /사람 판단을 기다리는 계획/.test(i.text));
  assert.deepEqual(waits.map((i) => /#(\d+)/.exec(i.text)[1]), ["296", "361"]);
  assert.ok(waits.every((i) => i.level === "red"));
  assert.match(waits[0].text, /멈춘 지 4시간 넘음/); assert.match(waits[1].text, /멈춘 지 120시간 넘음/);
  assert.match(waits[0].text, /orch:go\(재개\)나 orch:cancel\(취소\)/);
  // 낮(09:30 KST)엔 바로 주인 멘션, 같은 날 다시는 안 함, 밤엔 아침까지 미룸
  assert.equal(decideNotify({ level: "green" }, overall([r]), NOW), "red");
  assert.equal(decideNotify({ level: "red", notifiedDay: kstDay(NOW) }, overall([r]), NOW), null);
  assert.equal(decideNotify({ level: "green" }, overall([r]), Date.parse("2026-12-11T15:00:00Z")), null, "00:00 KST는 조용한 시간");
  assert.match(notifyBody("jh", "red", [r]), /#296.*\n.*#361/s);
});

// 2.144.3: 회복 판정·실패 집계·환경변수 판정에서 '모름'(같은 시각 성공·개수만 있는 응답·시각 없는 실패·깨진 impact-map)을 회복이나 '문제 없음'으로 치지 않는다.
const hAt = (h) => new Date(NOW - h * 3600_000).toISOString();
const hRun = (id, wf, branch, conclusion, h) => ({ id, name: "ci", workflow_id: wf, head_branch: branch, path: "x.yml", event: "push", conclusion, created_at: hAt(h) });
const hUrl = (wf, h, branch) => `/repos/o/q/actions/workflows/${wf}/runs?${branch ? `branch=${encodeURIComponent(branch)}&` : ""}status=success&created=${encodeURIComponent(`>=${hAt(h)}`)}&per_page=1`;
const okRun = (over = {}) => ({ id: 9001, workflow_id: 12, head_branch: "pm/c", conclusion: "success", created_at: hAt(3), ...over });
const throwingGh = (db) => { const g = fakeGh({}); g.get = async (p) => { g.calls.push(["GET1", p]); const v = db[p]; if (typeof v === "function") return v(); return v ?? null; }; return g; };
const hTotal = (c) => c.fails.reduce((x, f) => x + f.count, 0);
const perms = (xs) => xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]));

test("2.144.3 fixedFailIds: 회복은 같은 워크플로·브랜치의 실패보다 늦은 성공 실행이 응답에 실제로 있을 때만", async () => {
  const since = NOW - 86400_000;
  const ord = failGroups([hRun(1, 12, "pm/c", "failure", 4)], since);       // 12@pm/c, at = 4시간 전
  const st = failGroups([hRun(2, 11, "pm/x", "startup_failure", 4)], since); // 11@*, at = 4시간 전
  assert.deepEqual(ord.map((g) => g.key), ["12@pm/c"]); assert.deepEqual(st.map((g) => g.key), ["11@*"]);
  const U = hUrl(12, 4, "pm/c"), US = hUrl(11, 4);
  const ids = async (res, groups = ord, url = U) => [...await fixedFailIds(fakeGh({ [url]: res }), "o/q", groups)];
  // 고침
  assert.deepEqual(await ids({ total_count: 1, workflow_runs: [okRun()] }), [1], "늦은 성공(같은 브랜치)");
  assert.deepEqual(await ids({ total_count: 1, workflow_runs: [okRun({ workflow_id: 11, head_branch: "main" })] }, st, US), [2], "startup_failure 묶음에 다른 브랜치의 늦은 성공");
  // 실패 유지
  const keep = [
    ["같은 초 성공", { total_count: 1, workflow_runs: [okRun({ created_at: hAt(4) })] }],
    ["실패보다 이른 성공", { total_count: 1, workflow_runs: [okRun({ created_at: hAt(5) })] }],
    ["total_count 5에 같은 시각 성공 한 건", { total_count: 5, workflow_runs: [okRun({ created_at: hAt(4) })] }],
    ["total_count 5, workflow_runs 없음", { total_count: 5 }],
    ["total_count 5, workflow_runs []", { total_count: 5, workflow_runs: [] }],
    ["total_count 5, workflow_runs 문자열", { total_count: 5, workflow_runs: "x" }],
    ["conclusion failure만", { total_count: 1, workflow_runs: [okRun({ conclusion: "failure" })] }],
    ["일반 실패 묶음에 다른 브랜치 성공", { total_count: 1, workflow_runs: [okRun({ head_branch: "main" })] }],
    ["created_at 없음", { total_count: 1, workflow_runs: [okRun({ created_at: undefined })] }],
    ["created_at 'nope'", { total_count: 1, workflow_runs: [okRun({ created_at: "nope" })] }],
    ["workflow_id 다름", { total_count: 1, workflow_runs: [okRun({ workflow_id: 99 })] }],
    ["workflow_id 없음", { total_count: 1, workflow_runs: [okRun({ workflow_id: undefined })] }],
    ["null 응답(404)", null],
  ];
  for (const [label, res] of keep) assert.equal((await fixedFailIds(fakeGh({ [U]: res }), "o/q", ord)).size, 0, label);
  assert.equal((await fixedFailIds(fakeGh({ [US]: { total_count: 1, workflow_runs: [okRun({ workflow_id: 11, created_at: hAt(4) })] } }), "o/q", st)).size, 0, "startup 묶음도 같은 초는 아님");
  for (const err of [new Error("x"), Object.assign(new Error("a"), { name: "AbortError" }), Object.assign(new Error("t"), { name: "TimeoutError" })]) {
    const g = throwingGh({ [U]: () => { throw err; } });
    assert.equal((await fixedFailIds(g, "o/q", ord)).size, 0, err.name);
    assert.equal(g.calls.length, 1, "요청 URL은 그대로");
  }
  // 완료 8: total_count만으로 판정하는 코드가 없다
  const src = fs.readFileSync(new URL("./health.mjs", import.meta.url), "utf8");
  assert.ok(!/total_count\s*\?\?/.test(src));
});

test("2.144.3 fixedFailIds: 정상 묶음과 깨진 묶음은 순서와 상관없이 정상 묶음 id만 고침", async () => {
  const since = NOW - 86400_000;
  const [gA] = failGroups([hRun(1, 12, "pm/c", "failure", 4)], since);
  const [gB] = failGroups([hRun(2, 13, "pm/d", "failure", 4)], since);
  const UA = hUrl(12, 4, "pm/c"), UB = hUrl(13, 4, "pm/d");
  const good = () => ({ total_count: 1, workflow_runs: [okRun()] });
  const broken = [
    ["null", () => null],
    ["예외", () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }],
    ["개수만", () => ({ total_count: 5 })],
    ["문자열", () => ({ total_count: 5, workflow_runs: "x" })],
    ["같은 초", () => ({ total_count: 5, workflow_runs: [okRun({ workflow_id: 13, head_branch: "pm/d", created_at: hAt(4) })] })],
  ];
  for (const [label, bad] of broken) {
    for (const order of [[gA, gB], [gB, gA]]) {
      const g = throwingGh({ [UA]: good, [UB]: bad });
      assert.deepEqual([...await fixedFailIds(g, "o/q", order)], [1], `${label} ${order.map((x) => x.key).join("→")}`);
      assert.equal(g.calls.length, 2, "두 묶음 다 물음");
    }
  }
});

test("2.144.3 countRuns: 시각이 없거나 깨진 실패 실행은 실패로 한 번 센다(입력 순서 무관)", () => {
  const since = NOW - 86400_000, fresh = hAt(1);
  const f = (id, created_at) => ({ id, name: "ci", path: "ci.yml", event: "push", conclusion: "failure", created_at });
  const p = (id, created_at) => ({ id, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "schedule", conclusion: "success", created_at });
  for (const broken of [undefined, "nope"]) {
    const runs = [f(1, broken), f(2, fresh)];
    assert.equal(hTotal(countRuns(runs, since)), 2, `created_at=${broken}`);
    const fx = countRuns(runs, since, new Set([1]));
    assert.equal(hTotal(fx), 2, "fixedIds에 있어도 시각 없는 실패는 고침 아님"); assert.equal(fx.fixed, 0);
    assert.equal(hTotal(countRuns([f(1, broken), f(1, broken), f(2, fresh)], since)), 2, "같은 id 두 번 → 한 번");
    assert.equal(hTotal(countRuns([{ ...f(3, broken), conclusion: "startup_failure" }, { ...f(4, broken), conclusion: "timed_out" }], since)), 2, "FAILS 결론 모두");
  }
  // 시각이 유효한데 since보다 이르면 지금처럼 뺀다
  assert.equal(hTotal(countRuns([f(5, hAt(30))], since)), 0);
  // 같은 id의 정상·깨짐 시각 항목: 두 순서 모두 fails 1·fixed 0
  for (const runs of [[f(7, fresh), f(7, "nope")], [f(7, "nope"), f(7, fresh)]]) {
    for (const fixedIds of [new Set(), new Set([7])]) {
      const c = countRuns(runs, since, fixedIds);
      assert.equal(hTotal(c), 1, JSON.stringify(runs)); assert.equal(c.fixed, 0);
    }
  }
  // 순찰: 같은 id의 정상·깨짐 순찰 두 순서 모두 1, 깨진 순찰 단독은 0
  assert.equal(countRuns([p(8, fresh), p(8, "nope")], since).patrol, 1);
  assert.equal(countRuns([p(8, "nope"), p(8, fresh)], since).patrol, 1);
  assert.equal(countRuns([p(9, "nope")], since).patrol, 0);
  assert.equal(countRuns([p(9, undefined)], since).patrol, 0);
});

test("2.144.3 countRuns: 같은 id에 시각이 깨진 항목이 섞이면 순찰·실패는 입력 순서와 상관없이 센다", () => {
  const since = NOW - 86400_000, fresh = hAt(1), old = hAt(30);
  const P = { id: 1, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "schedule", conclusion: "success", created_at: fresh };
  const check = (entries, want, fixedIds = new Set()) => {
    for (const runs of perms(entries)) {
      const c = countRuns(runs, since, fixedIds);
      assert.deepEqual({ patrol: c.patrol, fails: hTotal(c), fixed: c.fixed }, want, JSON.stringify(runs));
    }
  };
  // 표 ②: event 또는 path 누락·다름 + 정상 순찰 + 시각이 깨진 실패 → 어떤 순서든, fixedIds와 무관하게 patrol 1·fails 1·fixed 0
  const brokenFail = { ...P, conclusion: "failure", created_at: "nope" };
  for (const missing of [{ event: undefined }, { path: undefined }, { event: "push" }, { path: ".github/workflows/ci.yml" }]) {
    for (const fixedIds of [new Set(), new Set([1])]) check([{ ...P, ...missing }, P, brokenFail], { patrol: 1, fails: 1, fixed: 0 }, fixedIds);
    check([{ ...P, ...missing }, P, { ...P, created_at: undefined }], { patrol: 1, fails: 0, fixed: 0 }); // 깨진 항목이 실패가 아니어도
  }
  // 깨진 순찰 단독은 0
  check([{ ...P, created_at: "nope" }], { patrol: 0, fails: 0, fixed: 0 });
  // 조회 기간 밖(이미 지난 시각) 순찰 + 기간 안 순찰 + 깨진 항목 → 1, 기간 밖 순찰뿐이면 0
  check([{ ...P, created_at: old }, P, brokenFail], { patrol: 1, fails: 1, fixed: 0 });
  check([{ ...P, created_at: old }, brokenFail], { patrol: 0, fails: 1, fixed: 0 });
  // 표 ③: 깨진 비실패 + 기간 안 비실패·실패 → 어떤 순서든 fails 1·fixed 0, fixedIds 포함 시 fails 0·fixed 1
  const W = { ...P, path: "ci.yml", event: "push", name: "ci" };
  const mixed = [{ ...W, conclusion: null }, { ...W, conclusion: "failure" }, { ...W, conclusion: "success", created_at: "nope" }];
  check(mixed, { patrol: 0, fails: 1, fixed: 0 });
  check(mixed, { patrol: 0, fails: 0, fixed: 1 }, new Set([1]));
  // 기간 밖 실패만 있으면(나머지는 기간 안 성공·깨진 비실패) 둘 다 0
  for (const fixedIds of [new Set(), new Set([1])]) {
    check([{ ...W, conclusion: "failure", created_at: old }, W, { ...W, created_at: "nope" }], { patrol: 0, fails: 0, fixed: 0 }, fixedIds);
    check([{ ...W, conclusion: "failure", created_at: old }, { ...W, created_at: "nope" }], { patrol: 0, fails: 0, fixed: 0 }, fixedIds);
  }
});

test("2.144.3 countRuns: 시각이 모두 유효한 같은 id는 처음 나온 기간 안 항목 하나로 센다(기존 동작)", () => {
  const since = NOW - 86400_000, fresh = hAt(1), old = hAt(30);
  const P = { id: 1, name: "orchestrator", path: ".github/workflows/orchestrator.yml", event: "schedule", conclusion: "success", created_at: fresh };
  const W = { ...P, path: "ci.yml", event: "push", name: "ci" };
  const got = (runs, fixedIds = new Set()) => { const c = countRuns(runs, since, fixedIds); return { patrol: c.patrol, fails: hTotal(c), fixed: c.fixed }; };
  const S = { ...W, conclusion: "success" }, F = { ...W, conclusion: "failure" };
  // 성공→실패 / 실패→성공: fails 0 / 1
  assert.deepEqual(got([S, F]), { patrol: 0, fails: 0, fixed: 0 });
  assert.deepEqual(got([F, S]), { patrol: 0, fails: 1, fixed: 0 });
  // fixedIds 포함: fixed 0 / 1, fails 둘 다 0
  assert.deepEqual(got([S, F], new Set([1])), { patrol: 0, fails: 0, fixed: 0 });
  assert.deepEqual(got([F, S], new Set([1])), { patrol: 0, fails: 0, fixed: 1 });
  // 일반 또는 event·path 누락→순찰 / 역순: patrol 0 / 1
  for (const other of [W, { ...P, event: undefined }, { ...P, path: undefined }]) {
    assert.equal(got([other, P]).patrol, 0, JSON.stringify(other));
    assert.equal(got([P, other]).patrol, 1, JSON.stringify(other));
  }
  // 기간 밖→기간 안 및 역순: 기간 안 항목만 반영
  for (const [outside, inside, want] of [
    [{ ...F, created_at: old }, S, { patrol: 0, fails: 0, fixed: 0 }],
    [{ ...S, created_at: old }, F, { patrol: 0, fails: 1, fixed: 0 }],
    [{ ...P, created_at: old }, W, { patrol: 0, fails: 0, fixed: 0 }],
    [{ ...W, created_at: old }, P, { patrol: 1, fails: 0, fixed: 0 }],
  ]) {
    assert.deepEqual(got([outside, inside]), want, "기간 밖→기간 안");
    assert.deepEqual(got([inside, outside]), want, "기간 안→기간 밖");
  }
});

test("2.144.3 countRuns: 워크플로 이름이 Object.prototype 속성 이름이어도 실패를 숫자로 센다", () => {
  const since = NOW - 86400_000, fresh = hAt(1);
  const f = (id, name, created_at) => ({ id, name, path: "ci.yml", event: "push", conclusion: "failure", created_at });
  const NAMES = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "isPrototypeOf", "__defineGetter__", "propertyIsEnumerable"];
  for (const name of NAMES) {
    for (const t of [undefined, "nope", fresh]) {
      const runs = [f(1, name, t), f(2, name, t), f(3, name, t)];
      for (const fixedIds of [new Set(), new Set(t === fresh ? [] : [1, 2, 3])]) {
        const c = countRuns(runs, since, fixedIds);
        assert.deepEqual(c.fails, [{ name, count: 3 }], `${name} created_at=${t}`);
        assert.equal(typeof c.fails[0].count, "number");
        assert.equal(c.fixed, 0);
      }
      // 되풀이: 같은 입력을 다시 불러도 앞 회차 값이 남지 않음
      assert.deepEqual(countRuns(runs, since).fails, [{ name, count: 3 }], "두 번째 호출");
      // 경계: 3건이면 '아직 다시 성공 못 한 3건' 🟡
      const j = judgeRepo({ repo: "o/q", patrol: 72, fails: countRuns(runs, since).fails });
      assert.ok(j.items.some((i) => i.level === "yellow" && i.text.includes("아직 다시 성공 못 한 3건")), name);
    }
    // 겹침: 같은 이름의 시각 유효·깨진 실패가 섞여도 하나로 합침
    assert.deepEqual(countRuns([f(1, name, fresh), f(2, name, "nope"), f(3, name, undefined)], since).fails, [{ name, count: 3 }]);
    // 순서: 일반 이름과 섞어 두 방향
    const mix = [f(4, name, "nope"), f(5, "ci", fresh), f(6, name, fresh)];
    for (const runs of [mix, [...mix].reverse()]) {
      assert.deepEqual(countRuns(runs, since).fails, [{ name, count: 2 }, { name: "ci", count: 1 }], JSON.stringify(runs));
    }
  }
  // 빈 값: 이름 없음·빈 글자는 'unknown'으로 숫자 집계
  assert.deepEqual(countRuns([f(1, undefined, "nope"), f(2, "", fresh)], since).fails, [{ name: "unknown", count: 2 }]);
});

test("2.144.3 경계: since와 딱 같은 시각·1ms 차이·표현 가능한 최대·최소 시각", async () => {
  const since = NOW - 86400_000;
  const iso = (ms) => new Date(ms).toISOString();
  const MAX = "+275760-09-13T00:00:00.000Z", OVER = "+275760-09-13T00:00:00.001Z", MIN = "-271821-04-20T00:00:00.000Z";
  assert.ok(Number.isFinite(Date.parse(MAX)) && Number.isFinite(Date.parse(MIN)) && Number.isNaN(Date.parse(OVER)));
  const f = (id, created_at) => ({ id, name: "ci", path: "ci.yml", event: "push", conclusion: "failure", created_at });
  const p = (id, created_at) => ({ id, name: "orchestrator", path: "orchestrator.yml", event: "schedule", conclusion: "success", created_at });
  // countRuns: 딱 since는 포함, 1ms 이르면(이미 지난 시각) 뺌
  assert.equal(hTotal(countRuns([f(1, iso(since))], since)), 1, "딱 그 시각");
  assert.equal(hTotal(countRuns([f(1, iso(since - 1))], since)), 0, "1ms 이미 지남");
  assert.equal(countRuns([p(2, iso(since))], since).patrol, 1);
  assert.equal(countRuns([p(2, iso(since - 1))], since).patrol, 0);
  // 아주 큰·작은 시각: 표현 가능한 최대는 유효(창 안), 최소는 이미 지남, 최대를 넘으면 깨진 시각 → 실패로 셈·순찰 아님
  assert.equal(hTotal(countRuns([f(3, MAX)], since)), 1);
  assert.equal(hTotal(countRuns([f(3, MIN)], since)), 0);
  assert.equal(hTotal(countRuns([f(3, OVER)], since, new Set([3]))), 1, "넘친 시각은 고침 아님");
  assert.equal(countRuns([p(4, OVER)], since).patrol, 0);
  // fixedFailIds: 1ms 늦은 성공은 회복, 같은 ms는 아님, 최대 시각은 회복, 최대를 넘는 시각은 아님
  const grp = failGroups([hRun(1, 12, "pm/c", "failure", 4)], since);
  const U = hUrl(12, 4, "pm/c"), at = Date.parse(hAt(4));
  const ids = async (created_at) => [...await fixedFailIds(fakeGh({ [U]: { total_count: 1, workflow_runs: [okRun({ created_at })] } }), "o/q", grp)];
  assert.deepEqual(await ids(iso(at + 1)), [1], "1ms 늦음");
  assert.deepEqual(await ids(iso(at)), [], "딱 같은 ms");
  assert.deepEqual(await ids(iso(at - 1)), [], "1ms 이름");
  assert.deepEqual(await ids(MAX), [1]);
  assert.deepEqual(await ids(OVER), []);
  assert.deepEqual(await ids(MIN), []);
});

test("2.144.3 reportBody 기준 줄: 회복 판정 설명 문장이 한 번, 기준 줄 맨 끝", () => {
  const S = "회복으로 치는 것은 실패보다 늦게(같은 시각 제외) 만들어진 같은 워크플로(·같은 브랜치)의 성공 실행이 조회 응답에 실제로 있을 때뿐이고, 개수만 있거나 응답이 깨졌으면 실패로 세어요.";
  const NIGHT = "밤(23~08시 KST)엔 멘션하지 않고 아침 첫 점검이 알려요.";
  for (const res of [[], [judgeRepo({ repo: "o/a", patrol: 72 })], [judgeRepo({ repo: "o/q", fails: [{ name: "ci", count: 3 }] })]]) {
    const b = reportBody(res, NOW, { level: "green", notifiedDay: null });
    assert.equal(b.split(S).length - 1, 1, "보고서 전체에서 정확히 한 번");
    const bases = b.split("\n").filter((l) => l.startsWith("기준:"));
    assert.equal(bases.length, 1);
    assert.ok(bases[0].endsWith(NIGHT + " " + S), "밤 문장 바로 뒤, 기준 줄 맨 끝");
  }
});

test("2.144.3 unusedEnvAt: 깨진 impact-map·EISDIR·envDoc 폴더는 예외, 없음은 []", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "health-env-2.144.3-"));
  try {
    const mk = (name) => { const d = path.join(root, name); fs.mkdirSync(path.join(d, "docs"), { recursive: true }); return d; };
    const broken = mk("broken");
    fs.writeFileSync(path.join(broken, "docs/impact-map.json"), "{ nope");
    assert.throws(() => unusedEnvAt(broken), SyntaxError);
    const isdir = mk("isdir");
    fs.mkdirSync(path.join(isdir, "docs/impact-map.json"));
    assert.throws(() => unusedEnvAt(isdir), (e) => e?.code === "EISDIR");
    const envDir = mk("envdir");
    fs.mkdirSync(path.join(envDir, "docs/M.md"));
    fs.writeFileSync(path.join(envDir, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/M.md", codeDirs: [] }));
    assert.throws(() => unusedEnvAt(envDir), (e) => e?.code !== "ENOENT", "envViolations 예외는 []로 삼키지 않음");
    assert.deepEqual(unusedEnvAt(mk("nomap")), [], "impact-map 파일 없음");
    assert.deepEqual(unusedEnvAt(path.join(root, "missing")), [], "폴더 없음");
    const noEnv = mk("noenv");
    fs.writeFileSync(path.join(noEnv, "docs/impact-map.json"), JSON.stringify({ codeDirs: ["lib"] }));
    assert.deepEqual(unusedEnvAt(noEnv), [], "envDoc 없음");
    assert.deepEqual(unusedEnvAt(null), []);
    assert.deepEqual(unusedEnvAt(""), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("2.144.3 checkRepo: 환경변수 판정 읽기 실패는 🟡 읽기 실패 줄, 기존 실패 경고는 유지", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "health-chk-2.144.3-"));
  try {
    const brokenMap = path.join(root, "a"); fs.mkdirSync(path.join(brokenMap, "docs"), { recursive: true });
    fs.writeFileSync(path.join(brokenMap, "docs/impact-map.json"), "{ nope");
    const envFolder = path.join(root, "b"); fs.mkdirSync(path.join(envFolder, "docs/M.md"), { recursive: true });
    fs.writeFileSync(path.join(envFolder, "docs/impact-map.json"), JSON.stringify({ envDoc: "docs/M.md", codeDirs: [] }));
    const fresh = new Date(NOW - 600_000).toISOString();
    const readFail = (r) => r.items.filter((i) => i.text.startsWith("읽기 실패("));
    for (const envDir of [brokenMap, envFolder]) {
      // ① 정상 순찰(72회, 실패 0건)
      const r = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh) }), "o/q", NOW, { envDir });
      assert.equal(readFail(r).length, 1, JSON.stringify(r.items));
      assert.equal(readFail(r)[0].level, "yellow");
      assert.equal(r.level, "yellow");
      assert.ok(!r.items.some((i) => i.text.includes("다시 성공 못 한")), "실패 3건 미만이면 실행 실패 줄 없음");
      assert.ok(!r.items.some((i) => !i.text.startsWith("읽기 실패(") && ["yellow", "red"].includes(i.level)), JSON.stringify(r.items));
      // ② 미회복 실패 3건(같은 워크플로·브랜치, 성공 조회는 빈 workflow_runs)
      const fails = [1001, 1002, 1003].map((id) => ({ id, name: "ci", workflow_id: 12, head_branch: "pm/c", path: "ci.yml", event: "push", conclusion: "failure", created_at: fresh }));
      const succUrl = `/repos/o/q/actions/workflows/12/runs?branch=pm%2Fc&status=success&created=${encodeURIComponent(`>=${fresh}`)}&per_page=1`;
      const g2 = fakeGh({ [PATROL_KEY]: patrol72(fresh), "/repos/o/q/actions/runs?status=failure": fails, [succUrl]: { total_count: 0, workflow_runs: [] } });
      const r2 = await checkRepo(g2, "o/q", NOW, { envDir });
      assert.ok(g2.calls.some(([m, p]) => m === "GET1" && p === succUrl), "성공 조회를 했음");
      assert.equal(readFail(r2).length, 1, JSON.stringify(r2.items)); assert.equal(readFail(r2)[0].level, "yellow");
      assert.ok(r2.items.some((i) => i.level === "yellow" && i.text.includes("아직 다시 성공 못 한 3건")), JSON.stringify(r2.items));
      assert.equal(r2.level, "yellow");
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 2.144.6: 시각은 isoTime 하나로만 읽는다. 시간대 있는 ISO 문자열이고 실제 있는 날짜일 때만 유효, 그 밖은 깨진 시각.
test("2.144.6 isoTime 경우 표", () => {
  const Z = Date.parse("2026-12-20T00:00:00Z");
  assert.equal(isoTime("2026-12-20T00:00:00Z"), Z);
  assert.equal(isoTime("2026-12-20T00:00:00.123Z"), Z + 123);
  assert.equal(isoTime("2026-12-20T09:00:00+09:00"), Z);
  assert.equal(isoTime("2024-02-29T00:00:00Z"), Date.parse("2024-02-29T00:00:00Z"));
  assert.equal(isoTime("+275760-09-13T00:00:00.000Z"), 8.64e15);
  assert.equal(isoTime("-271821-04-20T00:00:00.000Z"), -8.64e15);
  const bad = [0, 1766188800000, null, undefined, true, ["2026-12-20T00:00:00Z"], {}, new Date(), "", "  ", "2026", "2026-12-20", "2026-12-20T00:00:00",
    "2026-12-20t00:00:00z", "2026-12-20 00:00:00Z", "2026-02-30T00:00:00Z", "2025-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-12-20T24:00:00Z",
    "2026-12-20T00:60:00Z", "2026-12-20T00:00:00+24:00", "+275760-09-13T00:00:00.001Z"];
  for (const v of bad) assert.ok(Number.isNaN(isoTime(v)), `NaN이어야 함: ${String(JSON.stringify(v))}`);
});

test("2.144.6 countRuns 깨진 시각: 0·배열·없는 날짜 실패는 실패 1건(고침 아님), 순찰은 0, 섞여도 두 순서 모두 1건", () => {
  const since = NOW - 86400_000;
  const fresh = hAt(1);
  const f = (id, created_at) => ({ id, name: "ci", path: "ci.yml", event: "push", conclusion: "failure", created_at });
  const p = (id, created_at) => ({ id, name: "orchestrator", path: "orchestrator.yml", event: "schedule", conclusion: "success", created_at });
  for (const bad of [0, ["2026-12-20T00:00:00Z"], "2026-02-30T00:00:00Z"]) {
    assert.equal(hTotal(countRuns([f(1, bad)], since)), 1, JSON.stringify(bad));
    const c = countRuns([f(1, bad)], since, new Set([1]));
    assert.equal(hTotal(c), 1); assert.equal(c.fixed, 0);
    assert.equal(countRuns([p(2, bad)], since).patrol, 0);
    for (const runs of [[f(3, fresh), f(3, bad)], [f(3, bad), f(3, fresh)]]) assert.equal(hTotal(countRuns(runs, since)), 1, JSON.stringify(runs));
  }
});

test("2.144.6 failGroups 깨진 시각: 0·배열 실패는 묶음에 없고 유효 실패만 묶음", () => {
  const since = NOW - 86400_000;
  const r = (id, created_at) => ({ ...hRun(id, 12, "pm/c", "failure", 1), created_at });
  const g = failGroups([r(1, 0), r(2, ["2026-12-20T00:00:00Z"]), r(3, "2026-02-30T00:00:00Z"), r(4, hAt(2))], since);
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].ids, [4]);
  assert.deepEqual(failGroups([r(1, 0), r(2, [])], since), []);
});

test("2.144.6 fixedFailIds 깨진 시각: 배열·숫자·없는 날짜 성공은 회복 아님, 같은 시각을 문자열로 주면 회복", async () => {
  const since = NOW - 86400_000;
  const grp = failGroups([hRun(1, 12, "pm/c", "failure", 4)], since);
  const U = hUrl(12, 4, "pm/c");
  const ids = async (created_at) => [...await fixedFailIds(fakeGh({ [U]: { total_count: 1, workflow_runs: [okRun({ created_at })] } }), "o/q", grp)];
  assert.deepEqual(await ids([hAt(3)]), []);
  assert.deepEqual(await ids(Date.parse(hAt(4)) + 3600_000), []);
  assert.deepEqual(await ids("2026-02-30T00:00:00Z"), []);
  assert.deepEqual(await ids(hAt(3)), [1]);
});

// 2.146.6: 회복은 묶음 단위가 아니라 실패마다 — 그 실패보다 늦은 같은 워크플로(·같은 브랜치) 유효한 성공이 응답에 있을 때만.
// 조회는 묶음의 가장 이른 실패(first)부터, S = 응답 속 유효한 성공 전부의 최댓값(응답 순서에 기대지 않음), isoTime(실패) < S인 실패만 고침.
test("2.146.6 fixedFailIds: 실패마다 그 뒤 성공을 본다", async () => {
  const since = NOW - 86400_000;
  const fix = async (db, groups, max) => [...await fixedFailIds(throwingGh(db), "o/q", groups, max)].sort((a, b) => a - b);
  const res = (...runs) => ({ total_count: runs.length, workflow_runs: runs });

  // A) 실패(4h) → 성공(3h) → 실패(2h) → 실패(1h): 중간 성공 앞의 실패만 회복
  const a = [hRun(1, 12, "pm/c", "failure", 4), hRun(99, 12, "pm/c", "success", 3), hRun(2, 12, "pm/c", "failure", 2), hRun(3, 12, "pm/c", "failure", 1)];
  const ag = failGroups(a, since);
  assert.deepEqual(ag.map((g) => [g.key, g.first, g.at, g.ids]), [["12@pm/c", hAt(4), hAt(1), [1, 2, 3]]]);
  const ga = throwingGh({ [hUrl(12, 4, "pm/c")]: () => res(okRun({ created_at: hAt(3) })) });
  const aIds = await fixedFailIds(ga, "o/q", ag);
  assert.deepEqual(ga.calls.map(([, p]) => p), [hUrl(12, 4, "pm/c")], "A: 조회는 가장 이른 실패부터");
  assert.deepEqual([...aIds], [1], "A: 3h 성공보다 이른 실패만");
  const ac = countRuns(a, since, aIds);
  assert.equal(ac.fixed, 1); assert.equal(hTotal(ac), 2);
  const aFails = a.filter((r) => r.conclusion === "failure");
  const aDb = { "/repos/o/q/actions/runs?status=failure": aFails,
    "/repos/o/q/actions/workflows/orchestrator.yml/runs?event=schedule": Array.from({ length: 72 }, (_, i) => ({ id: 1000 + i, path: "orchestrator.yml", event: "schedule", created_at: hAt(1) })),
    [hUrl(12, 4, "pm/c")]: res(okRun({ created_at: hAt(3) })) };
  const ar = await checkRepo(fakeGh(aDb), "o/q", NOW);
  assert.ok(!ar.items.some((i) => i.level === "yellow" && /아직 다시 성공 못 한/.test(i.text)), JSON.stringify(ar.items));

  // B) startup_failure 묶음: 실패(pm/a 20h) → 성공(main 19h) → 실패(pm/b 18h)
  const bg = failGroups([hRun(10, 11, "pm/a", "startup_failure", 20), hRun(11, 11, "pm/b", "startup_failure", 18)], since);
  assert.deepEqual(bg.map((g) => [g.key, g.first]), [["11@*", hAt(20)]]);
  const gb = throwingGh({ [hUrl(11, 20)]: () => res(okRun({ workflow_id: 11, head_branch: "main", created_at: hAt(19) })) });
  assert.deepEqual([...await fixedFailIds(gb, "o/q", bg)], [10], "B");
  assert.deepEqual(gb.calls.map(([, p]) => p), [hUrl(11, 20)]);

  // C·D·F) 실패 5h·4h
  const cg = failGroups([hRun(20, 12, "pm/c", "failure", 5), hRun(21, 12, "pm/c", "failure", 4)], since);
  const U5 = hUrl(12, 5, "pm/c");
  assert.deepEqual(await fix({ [U5]: () => res(okRun({ created_at: hAt(4) })) }, cg), [20], "C: 같은 시각 실패는 회복 아님");
  assert.deepEqual(await fix({ [U5]: () => res(okRun({ created_at: hAt(3) })) }, cg), [20, 21], "D: 모든 실패보다 늦은 성공");
  assert.deepEqual(await fix({ [U5]: () => res(okRun({ created_at: hAt(6) })) }, cg), [], "F: 모든 실패보다 이른 성공");

  // E) 유효한 성공(4h) + 유효하지 않은 늦은 실행(2h) — 순서 두 방향 모두 S=4h
  const eg = failGroups([hRun(1, 12, "pm/c", "failure", 5), hRun(2, 12, "pm/c", "failure", 3)], since);
  const good4 = okRun({ id: 9101, created_at: hAt(4) });
  for (const [label, bad] of [["다른 브랜치", okRun({ id: 9102, head_branch: "main", created_at: hAt(2) })], ["깨진 시각", okRun({ id: 9102, created_at: "nope" })], ["failure 결론", okRun({ id: 9102, conclusion: "failure", created_at: hAt(2) })]]) {
    for (const order of perms([good4, bad])) assert.deepEqual(await fix({ [U5]: () => res(...order) }, eg), [1], `E ${label} ${order.map((r) => r.id).join(",")}`);
  }

  // E2) 유효한 성공 여러 건: 실패 5h·3h·1h, 성공 4h·2h → S=2h, 두 순서 모두 [1, 2]
  const e2 = failGroups([hRun(1, 12, "pm/c", "failure", 5), hRun(2, 12, "pm/c", "failure", 3), hRun(3, 12, "pm/c", "failure", 1)], since);
  const s4 = okRun({ id: 9201, created_at: hAt(4) }), s2 = okRun({ id: 9202, created_at: hAt(2) });
  const e2Orders = perms([s4, s2]);
  assert.equal(e2Orders.length, 2);
  for (const order of e2Orders) {
    const g = throwingGh({ [U5]: () => res(...order) });
    assert.deepEqual([...await fixedFailIds(g, "o/q", e2)].sort((x, y) => x - y), [1, 2], `E2 ${order.map((r) => r.id).join(",")}`);
    assert.deepEqual(g.calls.map(([, p]) => p), [U5], "E2: 조회는 5h부터");
  }
  assert.deepEqual(await fix({ [U5]: () => res(s4, s2) }, e2), [1, 2], "E2 [4h,2h]");
  assert.deepEqual(await fix({ [U5]: () => res(s2, s4) }, e2), [1, 2], "E2 [2h,4h]");
  const other = okRun({ id: 9203, head_branch: "main", created_at: hAt(0.5) });
  for (const order of perms([s4, s2, other])) assert.deepEqual(await fix({ [U5]: () => res(...order) }, e2), [1, 2], `E2 + 다른 브랜치 ${order.map((r) => r.id).join(",")}`);

  // G) 여러 묶음, 모름은 전부 0건
  const gg = failGroups([hRun(1, 12, "pm/c", "failure", 4), hRun(2, 12, "pm/c", "failure", 2), hRun(3, 13, "pm/d", "failure", 3)], since);
  assert.equal(gg.length, 2);
  const UA = hUrl(12, 4, "pm/c"), UB = hUrl(13, 3, "pm/d");
  const unknown = [
    ["null", () => () => null],
    ["TimeoutError", () => () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }],
    ["개수만", () => () => ({ total_count: 5 })],
    ["빈 목록", () => () => ({ total_count: 5, workflow_runs: [] })],
    ["다른 브랜치 성공", (wf) => () => res(okRun({ workflow_id: wf, head_branch: "main", created_at: hAt(0.5) }))],
    ["created_at 'nope'", (wf, br) => () => res(okRun({ workflow_id: wf, head_branch: br, created_at: "nope" }))],
  ];
  for (const [label, mk] of unknown) {
    const g = throwingGh({ [UA]: mk(12, "pm/c"), [UB]: mk(13, "pm/d") });
    assert.equal((await fixedFailIds(g, "o/q", gg)).size, 0, `G ${label}`);
    assert.equal(g.calls.length, 2, `G ${label}: 두 묶음 다 물음`);
  }

  // H) failGroups 입력 순서를 뒤집어도 first·at·ids 집합이 같다(같은 id는 한 번)
  const h = [hRun(1, 12, "pm/c", "failure", 5), hRun(2, 12, "pm/c", "failure", 3), hRun(1, 12, "pm/c", "failure", 5), hRun(3, 12, "pm/c", "failure", 1),
    hRun(4, 11, "pm/a", "startup_failure", 6), hRun(5, 11, "pm/b", "startup_failure", 2)];
  const shape = (gs) => gs.map((g) => [g.key, g.first, g.at, [...g.ids].sort(), g.fails.map((f) => [f.id, f.at]).sort((x, y) => x[0] - y[0])]);
  const want = [["12@pm/c", hAt(5), hAt(1), [1, 2, 3], [[1, hAt(5)], [2, hAt(3)], [3, hAt(1)]]], ["11@*", hAt(6), hAt(2), [4, 5], [[4, hAt(6)], [5, hAt(2)]]]];
  assert.deepEqual(shape(failGroups(h, since)), want);
  assert.deepEqual(shape(failGroups([...h].reverse(), since)), want);
  assert.deepEqual(failGroups(h, since)[0].fails, [{ id: 1, at: hAt(5) }, { id: 2, at: hAt(3) }, { id: 3, at: hAt(1) }], "fails는 입력 순서");

  // I) 요청 수 = 묶음 수, 상한 1이면 최근 묶음(12@pm/c, 가장 늦은 실패 2h) 하나만
  const gi = throwingGh({ [UA]: () => res(okRun({ created_at: hAt(3) })), [UB]: () => null });
  await fixedFailIds(gi, "o/q", gg);
  assert.equal(gi.calls.length, 2);
  const gi1 = throwingGh({ [UA]: () => res(okRun({ created_at: hAt(3) })), [UB]: () => null });
  assert.deepEqual([...await fixedFailIds(gi1, "o/q", gg, 1)], [1]);
  assert.deepEqual(gi1.calls.map(([, p]) => p), [UA]);
});

// 2.146.6: S는 더하거나 나누지 않고 최댓값만 구한다 — 표현 가능한 최대·최소 시각, 최대를 넘는 깨진 시각, 1ms 차이에서도 실패마다 맞게 판정.
test("2.146.6 fixedFailIds 경계: 아주 큰·작은 시각과 1ms 차이로 S를 정한다", async () => {
  const since = NOW - 86400_000;
  const MAX = "+275760-09-13T00:00:00.000Z", OVER = "+275760-09-13T00:00:00.001Z", MIN = "-271821-04-20T00:00:00.000Z";
  const grp = failGroups([hRun(1, 12, "pm/c", "failure", 5), hRun(2, 12, "pm/c", "failure", 3)], since);
  const U = hUrl(12, 5, "pm/c");
  const fix = async (...times) => [...await fixedFailIds(fakeGh({ [U]: { total_count: times.length, workflow_runs: times.map((created_at, i) => okRun({ id: 9300 + i, created_at })) } }), "o/q", grp)].sort((a, b) => a - b);
  for (const order of perms([MAX, OVER])) assert.deepEqual(await fix(...order), [1, 2], `최대 시각은 유효, 넘친 시각은 무시 ${order.join(",")}`);
  assert.deepEqual(await fix(OVER), [], "넘친 시각만 있으면 회복 아님");
  assert.deepEqual(await fix(MIN), [], "최소 시각은 유효하지만 모든 실패보다 이름");
  for (const order of perms([MIN, hAt(4)])) assert.deepEqual(await fix(...order), [1], `최소 시각이 S를 끌어내리지 않음 ${order.join(",")}`);
  const t3 = Date.parse(hAt(3));
  assert.deepEqual(await fix(new Date(t3 + 1).toISOString()), [1, 2], "3h 실패보다 1ms 늦음");
  assert.deepEqual(await fix(hAt(3)), [1], "3h 실패와 같은 ms");
  assert.deepEqual(await fix(new Date(t3 - 1).toISOString()), [1], "3h 실패보다 1ms 이름");
});

test("2.144.6 deniedTexts 깨진 시각: 0·배열 created_at은 센다, 유효하지만 since보다 이르면 뺀다", () => {
  const since = NOW - 86400_000;
  const url = "https://api.example/repos/o/q/issues/1";
  const prs = (created_at) => [{ number: 1, created_at, body: "<!-- orch-run:1:1 -->\nPR본문" }];
  const cm = (created_at) => [{ issue_url: url, created_at, body: "댓글" }];
  for (const bad of [0, ["x"], "2026-02-30T00:00:00Z"]) {
    assert.deepEqual(deniedTexts(prs(bad), [], since).length, 1, JSON.stringify(bad));
    assert.deepEqual(deniedTexts(prs(hAt(1)), cm(bad), since), [prs(0)[0].body, "댓글"], JSON.stringify(bad));
  }
  const early = new Date(since - 1).toISOString();
  assert.deepEqual(deniedTexts(prs(early), cm(early), since), []);
});

test("2.144.6 checkRepo 깨진 updated_at: 스텝 PR이 목록에서 버려지지 않고 본문 n번+댓글 1번 집계, 하루 경계 포함/제외", async () => {
  const fresh = new Date(NOW - 3600_000).toISOString(), old = new Date(NOW - 2 * 86400_000).toISOString();
  const url = "https://api.example/repos/o/q/issues/1";
  const mk = (pr) => ({
    "/repos/o/q/issues/comments": [{ issue_url: url, created_at: fresh, body: "권한에 막힌 호출: `Monitor`" }],
    "/repos/o/q/issues": [],
    "/repos/o/q/pulls": [pr],
  });
  const prBase = { number: 1, created_at: fresh, body: "<!-- orch-run:1:1 -->\n권한에 막힌 호출: `X×4`" };
  const line = (r) => r.items.find((i) => /권한에 막힌 호출/.test(i.text));
  const cases = [["0", 0], ["배열", ["x"]], ["없는 날짜", "2026-02-30T00:00:00Z"], ["null", null]];
  for (const [name, updated_at] of cases) {
    const r = await checkRepo(fakeGh(mk({ ...prBase, updated_at })), "o/q", NOW);
    assert.match(line(r)?.text ?? "", /권한에 막힌 호출 5번 /, `updated_at ${name}: ${JSON.stringify(r.items)}`);
  }
  const rk = await checkRepo(fakeGh(mk({ ...prBase })), "o/q", NOW);
  assert.match(line(rk)?.text ?? "", /권한에 막힌 호출 5번 /, "updated_at 키 누락");
  const edge = await checkRepo(fakeGh(mk({ ...prBase, updated_at: new Date(NOW - 86400_000).toISOString() })), "o/q", NOW);
  assert.match(line(edge)?.text ?? "", /권한에 막힌 호출 5번 /, "딱 하루 전은 포함");
  // 같은 PR의 최신 댓글을 남겨 둔다: PR 필터가 이 PR을 잘못 포함하면 댓글이 집계돼 줄이 생긴다.
  const gOut = fakeGh(mk({ ...prBase, created_at: old, updated_at: new Date(NOW - 86400_001).toISOString() }));
  const out = await checkRepo(gOut, "o/q", NOW);
  assert.ok(!line(out), JSON.stringify(out.items));
  const gh = fakeGh(mk({ ...prBase, updated_at: 0 }));
  await checkRepo(gh, "o/q", NOW);
  assert.equal(gh.calls.filter(([, p]) => p.startsWith("/repos/o/q/pulls")).length, 1, "호출 수 늘지 않음");
});

// 2.146.7: 순찰·실행 실패·지킴이·호출 파일 조회를 서로 독립시킨다. 조회 하나가 실패해도 이미 읽은 결과는 버리지 않고,
// 일부만 읽힌 값은 '문제 없음'·'순찰 적음'으로 단정하지 않고 판정 없이 읽기 실패 🟡로만 보인다.
test("2.146.7 checkRepo 부분 실패: 순찰·실행 실패·지킴이·호출 파일 조회를 서로 독립, 모르면 판정 없이 읽기 실패", async () => {
  const fresh = new Date(NOW - 600_000).toISOString();
  const older = new Date(NOW - 10 * 3600_000).toISOString();   // 하루 안, 최근 6시간 밖(회복 중 🟡이 아니라 🔴가 되게)
  const RD_KEY = PATROL_KEY.replace("event=schedule", "event=repository_dispatch");
  const ST = (s) => `/repos/o/q/actions/runs?status=${s}`;
  const KEEP = (s) => `/repos/o/q/actions/workflows/keeper.yml/runs?status=${s}`;
  const FILE = (f) => `/repos/o/q/contents/.github/workflows/${f}`;
  const e502 = () => Object.assign(new Error("bad gateway"), { status: 502 });
  const leak = () => Object.assign(new Error("connect ECONNRESET https://api.example.test"), { code: "ECONNRESET" });
  const b64 = (t) => ({ content: Buffer.from(t).toString("base64") });
  const texts = (r) => r.items.map((i) => i.text);
  const count = (r, re) => texts(r).filter((t) => re.test(t)).length;
  const show = (r) => JSON.stringify(r.items);
  const noPatrol = (r, label) => assert.ok(!texts(r).some((t) => /순찰/.test(t)), `${label}: ${show(r)}`);
  const patrolN = (n, event, at = fresh) => Array.from({ length: n }, (_, i) => ({ id: 5000 + i, path: "orchestrator.yml", event, created_at: at }));

  // 1. 순찰 조회 502여도 실행 실패는 센다. 순찰 줄은 없음
  const r1 = await checkRepo(fakeGh({ [PATROL_KEY]: e502(), [ST("failure")]: failRuns(fresh) }), "o/q", NOW);
  assert.equal(count(r1, /읽기 실패\(502\)/), 1, show(r1));
  assert.ok(texts(r1).some((t) => /아직 다시 성공 못 한 3건/.test(t)), show(r1));
  noPatrol(r1, "1");
  assert.equal(r1.level, "yellow");

  // 2. 순찰 한 이벤트만 읽힘(10건 < 36) → 순찰 줄 없음(🔴·회복 중 아님). 두 순서 모두. 경계 35도 같음
  for (const [label, db] of [
    ["2a", { [PATROL_KEY]: patrolN(10, "schedule"), [RD_KEY]: e502() }],
    ["2b", { [PATROL_KEY]: e502(), [RD_KEY]: patrolN(10, "repository_dispatch") }],
    ["2c 경계 35", { [PATROL_KEY]: patrolN(35, "schedule", older), [RD_KEY]: e502() }],
    ["2d 경계 36", { [PATROL_KEY]: patrolN(36, "schedule", older), [RD_KEY]: e502() }],
  ]) {
    const r = await checkRepo(fakeGh(db), "o/q", NOW);
    noPatrol(r, label);
    assert.equal(count(r, /읽기 실패\(502\)/), 1, `${label}: ${show(r)}`);
    assert.equal(r.level, "yellow", label);
  }

  // 3. 읽은 것만으로 이미 기준 이상(72 ≥ 36) → 순찰 줄 없음, 읽기 실패만
  const r3 = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [RD_KEY]: e502() }), "o/q", NOW);
  noPatrol(r3, "3");
  assert.equal(r3.items.length, 1, show(r3));
  assert.equal(r3.level, "yellow");

  // 4. 실행 실패 세 종류 모두 502 → 순찰은 그대로 판정(🔴), 실행 실패 줄 없음, 성공 조회(회복 확인)를 하지 않음
  const p4 = patrolN(10, "schedule", older);
  p4[0] = { ...p4[0], conclusion: "failure", workflow_id: 12, head_branch: "main" };   // 회복 조회 대상이 되는 실패 순찰
  const succCalls = (g) => g.calls.filter(([, p]) => p.includes("/workflows/12/runs") || p.includes("status=success")).length;
  const g4 = fakeGh({ [PATROL_KEY]: p4, [ST("")]: e502() });
  const r4 = await checkRepo(g4, "o/q", NOW);
  assert.ok(r4.items.some((i) => i.level === "red" && /순찰 10\/72회/.test(i.text)), show(r4));
  assert.equal(r4.level, "red");
  assert.equal(count(r4, /읽기 실패\(502\)/), 1, show(r4));
  assert.equal(count(r4, /읽기 실패/), 1, show(r4));
  assert.ok(!texts(r4).some((t) => /실행 실패|다시 성공 못 한/.test(t)), show(r4));
  assert.equal(succCalls(g4), 0, JSON.stringify(g4.calls));
  // 대조: 세 상태 중 하나만 502면 성공 조회를 한다(위 0번 단언이 가드 유무를 가름)
  for (const st of ["failure", "startup_failure", "timed_out"]) {
    const gc = fakeGh({ [PATROL_KEY]: p4, [ST(st)]: e502() });
    const rc = await checkRepo(gc, "o/q", NOW);
    assert.ok(succCalls(gc) >= 1, `${st}: ${JSON.stringify(gc.calls)}`);
    assert.ok(rc.items.some((i) => i.level === "red" && /순찰 10\/72회/.test(i.text)), `${st}: ${show(rc)}`);
  }
  // 4c. 순찰 목록에 실패 3건이 있어도 실행 실패 조회를 전부 못 읽으면 실행 실패 줄을 만들지 않는다(일부만 본 수로 판정하지 않음)
  const p4c = patrolN(40, "schedule").map((r, i) => (i < 3 ? { ...r, name: "orchestrator", conclusion: "failure" } : r));
  const r4c = await checkRepo(fakeGh({ [PATROL_KEY]: p4c, [ST("")]: e502() }), "o/q", NOW);
  assert.ok(!texts(r4c).some((t) => /다시 성공 못 한/.test(t)), show(r4c));
  assert.equal(r4c.items.length, 1, show(r4c));

  // 5. 순찰·실행 실패 모두 502 → 읽기 실패 한 줄뿐
  const r5 = await checkRepo(fakeGh({ [PATROL_KEY]: e502(), [ST("")]: e502() }), "o/q", NOW);
  assert.equal(r5.items.length, 1, show(r5));
  assert.match(r5.items[0].text, /^읽기 실패\(502\)/);
  assert.equal(r5.level, "yellow");
  // 5b. 세 상태가 모두 422(조용히 넘기는 상태)여도 전부 실패면 마지막 오류를 읽기 실패로 남긴다(지금과 같음)
  const r5b = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [ST("")]: Object.assign(new Error("422"), { status: 422 }) }), "o/q", NOW);
  assert.equal(r5b.items.length, 1, show(r5b));
  assert.match(r5b.items[0].text, /^읽기 실패\(422\)/);

  // 6. 지킴이: in_progress·queued 각각. 'on'이 아닌데 오류가 있으면 판정 없음
  const r6a = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [KEEP("in_progress")]: e502(), [KEEP("queued")]: [{ id: 1 }] }), "o/q", NOW, { hub: true });
  assert.ok(!texts(r6a).some((t) => /순찰 지킴이/.test(t)), show(r6a));
  assert.equal(count(r6a, /읽기 실패\(502\)/), 1, show(r6a));
  const r6b = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [KEEP("in_progress")]: [], [KEEP("queued")]: e502() }), "o/q", NOW, { hub: true });
  assert.ok(!texts(r6b).some((t) => /순찰 지킴이/.test(t)), show(r6b));
  assert.equal(r6b.level, "yellow");
  const r6c = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [KEEP("in_progress")]: e502(), [KEEP("queued")]: e502() }), "o/q", NOW, { hub: true });
  assert.equal(r6c.items.length, 1, show(r6c));
  assert.match(r6c.items[0].text, /^읽기 실패\(502\)/);
  const r6d = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [KEEP("in_progress")]: [], [KEEP("queued")]: [] }), "o/q", NOW, { hub: true });
  assert.match(r6d.items[0].text, /^순찰 지킴이/);
  assert.equal(r6d.level, "red");

  // 7. 호출 파일: 파일마다 따로. 오류인 파일은 차이로 세지 않음. 두 순서 모두
  const callers = { "a.yml": "A", "b.yml": "B" };
  const r7a = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [FILE("a.yml")]: e502(), [FILE("b.yml")]: b64("B-old") }), "o/q", NOW, { callers });
  assert.ok(texts(r7a).some((t) => /엔진 호출 파일 1개가 허브와 다름 \(b\.yml\)/.test(t)), show(r7a));
  assert.equal(count(r7a, /읽기 실패\(502\)/), 1, show(r7a));
  const r7b = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [FILE("a.yml")]: b64("A-old"), [FILE("b.yml")]: e502() }), "o/q", NOW, { callers });
  assert.ok(texts(r7b).some((t) => /엔진 호출 파일 1개.*\(a\.yml\)/.test(t)), show(r7b));
  assert.equal(count(r7b, /읽기 실패\(502\)/), 1, show(r7b));
  const r7c = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [FILE("a.yml")]: e502(), [FILE("b.yml")]: e502() }), "o/q", NOW, { callers });
  assert.ok(!texts(r7c).some((t) => /엔진 호출 파일/.test(t)), show(r7c));
  assert.equal(r7c.items.length, 1, show(r7c));
  assert.match(r7c.items[0].text, /^읽기 실패\(502\)/);

  // 8. 주소가 든 오류: 새 fail 경로 두 곳(ⓐ repository_dispatch 순찰 조회, ⓑ 호출 파일 조회) 모두 주소를 숨긴다
  const r8a = await checkRepo(fakeGh({ [PATROL_KEY]: patrolN(10, "schedule"), [RD_KEY]: leak() }), "o/q", NOW);
  const r8b = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(fresh), [FILE("a.yml")]: b64("A"), [FILE("b.yml")]: leak() }), "o/q", NOW, { callers });
  for (const [label, r] of [["8a", r8a], ["8b", r8b]]) {
    assert.ok(!JSON.stringify(r.items).includes("api.example.test"), `${label}: ${show(r)}`);
    assert.ok(!JSON.stringify(r).includes("api.example.test"), label);
    assert.equal(count(r, /읽기 실패\(ECONNRESET\)/), 1, `${label}: ${show(r)}`);
  }
  noPatrol(r8a, "8a");
  assert.ok(!texts(r8b).some((t) => /엔진 호출 파일/.test(t)), show(r8b));
});

test("2.193.0 사람 몫이 분명한 중단은 3시간을 기다리지 않고 바로 🔴 — PM '사람 판단 필요' 결론(이번 중단 표시·믿을 작성자만), 최종 PR·지워진 통합 브랜치", async () => {
  // 재발 방지: 퀀트 #693이 12-23 01:33 멈추고 01:35 PM이 '사람 판단 필요(보호 파일 PM PR 먼저)'로 결론 냈는데, 3시간 규칙이라 04:33 넘어서야 알림이 갈 자리였다.
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const st = (blockedAt, extra = {}) => `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status: "blocked", blockedAt, updatedAt: blockedAt, ...extra })} -->`;
  const issue = (number, blockedAt, extra) => ({ number, title: `[plan] ${number}`, html_url: `u${number}`, labels: [{ name: "orch:blocked" }], body: st(blockedAt, extra), updated_at: at(0.1) });
  const human = (blockedAt, login = "o") => ({ user: { login }, body: `<!-- orch:pm -->\n<!-- pm-unblock:${blockedAt} -->\n### 🤖 Claude(Opus) PM 점검 — 사람 판단 필요\n보호 경로 PM PR 먼저` });
  const b1 = at(0.5), b2 = at(0.5), b3 = at(0.5), b4 = at(1), b5 = at(0.2), b6 = at(0.3);
  const gh = fakeGh({
    "/repos/o/t/issues/693/comments": [human(b1)],                         // PM 결론 → 바로
    "/repos/o/t/issues/694/comments": [human(at(30))],                     // 앞 중단의 결론(다른 중단 시각) → 아직 아님
    "/repos/o/t/issues/695/comments": [human(b3, "stranger")],             // 남이 흉내 낸 댓글 → 아님
    "/repos/o/t/issues/696/comments": [{ user: { login: "o" }, body: `<!-- orch:pm-resume -->\n<!-- pm-unblock:${b4} -->\n### 🤖 PM 자동 재개` }],   // 자동 재개 → 아님
    "/repos/o/t/issues/698/comments": new Error("댓글 못 읽음"),            // 못 읽으면 알리지 않고 읽기 실패로(모름을 '문제 없음'으로 안 침)
    "/repos/o/t/issues": [issue(693, b1), issue(694, b2), issue(695, b3), issue(696, b4), issue(697, b5, { blockKind: "final" }), issue(698, b6)],
  });
  const r = await checkRepo(gh, "o/t", NOW);
  const waits = r.items.filter((i) => /사람 판단을 기다리는 계획/.test(i.text));
  assert.deepEqual(waits.map((i) => /#(\d+)/.exec(i.text)[1]), ["693", "697"]);
  assert.ok(waits.every((i) => i.level === "red"));
  assert.match(waits[0].text, /PM이 사람 판단 필요로 결론, 멈춘 지 0시간/);
  assert.match(waits[1].text, /최종 PR 문제\(사람 판단\)/);
  assert.ok(r.items.some((i) => /읽기 실패|못 읽음|오류/.test(i.text)), "698 댓글을 못 읽은 것은 드러남");
  // 3시간 넘은 계획은 댓글을 읽지 않고(예전 규칙) 그대로 알림 — 호출이 늘지 않음
  const gh2 = fakeGh({ "/repos/o/t/issues": [issue(800, at(4))] });
  const r2 = await checkRepo(gh2, "o/t", NOW);
  assert.match(r2.items.find((i) => /#800/.test(i.text)).text, /멈춘 지 4시간 넘음/);
  assert.ok(!gh2.calls.some(([, p]) => /\/issues\/800\/comments/.test(p)));
});

test("2.193.0 같은 날 이미 알린 빨강이어도 멈춘 계획·열린 알림 줄이 새로 생기면 다시 멘션(🆕 표시), 숫자만 바뀐 빨강·사라졌다 남은 줄은 다시 안 알림, 밤엔 미룸", async () => {
  // 재발 방지(2.193.0 스스로 검수): decideNotify가 '오늘 알린 빨강'이면 null이라, 다른 빨강이 남아 있는 날 새로 멈춘 계획은 다음 날까지 멘션이 없었다.
  const day = Date.parse("2026-12-13T05:00:00Z");   // 14:00 KST
  const r1 = [judgeRepo({ repo: "o/q", patrol: 72, alerts: [{ title: "a", url: "ua" }] })];
  const r2 = [judgeRepo({ repo: "o/q", patrol: 72, alerts: [{ title: "a", url: "ua" }], blocked: [{ number: 693, url: "u693", title: "장부", hours: 0, why: "PM이 사람 판단 필요로 결론" }] })];
  const s1 = nextState(null, "red", "red", day, redKeys(r1));
  assert.deepEqual(s1.toldKeys, ["alert:o/q:ua"]);
  assert.deepEqual(redKeys(r2), ["alert:o/q:ua", "blocked:o/q#693@"]);
  assert.equal(decideNotify(s1, "red", day + 60_000, redKeys(r1)), null, "같은 빨강 그대로면 같은 날 다시 안 알림");
  assert.equal(decideNotify(s1, "red", day + 60_000, redKeys(r2)), "red", "새로 멈춘 계획이면 같은 날이어도 알림");
  assert.equal(decideNotify(s1, "red", Date.parse("2026-12-13T15:00:00Z"), redKeys(r2)), null, "밤(00시 KST)은 아침까지 미룸");
  assert.match(notifyBody("jh", "red", r2, newKeys(s1, redKeys(r2))), /새로 생긴 것 1개\(🆕\)\.[\s\S]*🆕 사람 판단을 기다리는 계획\(PM이 사람 판단 필요로 결론/);
  assert.ok(!/🆕 열린 알림/.test(notifyBody("jh", "red", r2, newKeys(s1, redKeys(r2)))));
  // 알린 뒤엔 둘 다 알린 것으로, 하나가 사라지면 남은 것만 기억(다시 생기면 새로 알림)
  const s2 = nextState(s1, "red", "red", day + 60_000, redKeys(r2));
  assert.deepEqual(s2.toldKeys, ["alert:o/q:ua", "blocked:o/q#693@"]);
  const s3 = nextState(s2, "red", null, day + 120_000, redKeys(r1));
  assert.deepEqual(s3.toldKeys, ["alert:o/q:ua"]);
  assert.equal(decideNotify(s3, "red", day + 180_000, redKeys(r2)), "red", "사라졌다 다시 생긴 계획은 다시 알림");
  assert.deepEqual(nextState(s2, "green", null, day, []).toldKeys, []);
  // 숫자가 바뀌는 빨강(순찰 횟수 등)은 열쇠가 없어 같은 날 다시 알리지 않음
  const low = (n) => [judgeRepo({ repo: "o/q", patrol: n })];
  const sl = nextState(null, "red", "red", day, redKeys(low(10)));
  assert.equal(decideNotify(sl, "red", day + 60_000, redKeys(low(9))), null);
  // publish: 오늘 알린 빨강 Issue가 있어도 새 계획이면 댓글이 하나 더 달리고 상태에 둘 다 기억
  const issueBody = reportBody(r1, day, s1);
  const g = fakeGh({ "/repos/o/h/issues?labels": [{ number: 9, state: "open", body: issueBody }] });
  const out = await publish(g, "o/h", r2, day + 60_000, () => {});
  assert.equal(out.kind, "red");
  const posted = g.calls.filter(([m, p]) => m === "POST" && /\/issues\/9\/comments$/.test(p));
  assert.equal(posted.length, 1);
  assert.match(posted[0][2].body, /🆕 사람 판단을 기다리는 계획/);
  const last = g.calls.filter(([m, p]) => m === "PATCH" && /\/issues\/9$/.test(p)).at(-1)[2].body;
  assert.deepEqual(readState(last).toldKeys, ["alert:o/q:ua", "blocked:o/q#693@"]);
});

test("2.193.0 checkRepo: PM 자동 재개를 3번 다 써서 사람만 남은 계획도 3시간 전에 바로 알림", async () => {
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const b = at(0.5);
  const st = `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status: "blocked", blockedAt: b, updatedAt: b })} -->`;
  const resume = { user: { login: "o" }, body: "<!-- orch:pm-resume -->\n<!-- pm-unblock:x -->\n### 🤖 Codex PM 자동 재개\n원인" };
  const gh = fakeGh({ "/repos/o/t/issues/50/comments": [resume, resume, resume], "/repos/o/t/issues": [{ number: 50, title: "[plan] 50", html_url: "u50", labels: [{ name: "orch:blocked" }], body: st, updated_at: at(0.1) }] });
  const r = await checkRepo(gh, "o/t", NOW);
  assert.match(r.items.find((i) => /#50/.test(i.text)).text, /PM 자동 재개 3번을 다 씀/);
});

test("2.193.0 [겹침] 알림 상태(pending·toldKeys) 모든 순서: 점검 A(멈춘 계획 1)·B(1·2)·A 다시를 세 순서 × 댓글 성공·실패 8가지로 실제 publish에 잇달아 — 알린 뒤 상태는 그 점검의 열쇠, 실패 뒤엔 다음 점검이 다시 알림, 같은 줄 🆕는 이어지는 동안 한 번", async () => {
  // 건강검진은 동시에 둘이 돌지 않는다(health.yml concurrency orch-health, cancel-in-progress false — 진행 중에 온 호출은 기다렸다가 새 상태를 읽고 돈다).
  // 그래서 '예약됐지만 아직 시작 전'·'진행 중'에 온 같은 호출은 앞 점검이 끝난 뒤 차례로 도는 경우와 같다 → 앞 점검이 성공한 뒤·실패한 뒤로 모두 시험한다.
  const wf = fs.readFileSync(new URL("../.github/workflows/health.yml", import.meta.url), "utf8");
  assert.match(wf, /concurrency:\n\s+group: orch-health\n\s+cancel-in-progress: false/);
  const day = Date.parse("2026-12-13T05:00:00Z");   // 14:00 KST
  const res = (nums) => [judgeRepo({ repo: "o/q", patrol: 72, blocked: nums.map((n) => ({ number: n, url: `u${n}`, title: `p${n}`, hours: 0, why: "PM이 사람 판단 필요로 결론" })) })];
  const calls = { A: [1], B: [1, 2] };
  for (const order of [["A", "B", "A"], ["B", "A", "A"], ["A", "A", "B"]]) {
    for (let mask = 0; mask < 8; mask++) {
      for (const ticks of [0, 1, 2]) {
        // 실제 publish를 같은 Issue 본문 저장소에 잇달아 돌린다(본문 PATCH가 다음 점검의 상태가 됨, 댓글 실패는 그 점검에서만)
        let body = null, failNext = false;
        const store = { all: async () => (body == null ? [] : [{ number: 9, state: "open", body }]),
          post: async (p, b) => { if (/\/comments$/.test(p)) { if (failNext) throw Object.assign(new Error("x"), { status: 502 }); return {}; } if (/\/issues$/.test(p)) { body = b.body; return { number: 9 }; } return {}; },
          patch: async (p, b) => { if (b.body != null) body = b.body; return {}; }, get: async () => null };
        const told = new Map();   // 열쇠 → 🆕로 알린 횟수(이어지는 동안)
        let prevFailed = false;
        for (let k = 0; k < order.length; k++) {
          for (let t = 0; t < ticks; t++) await Promise.resolve();
          const nums = calls[order[k]];
          const keys = nums.map((n) => `blocked:o/q#${n}@`);
          for (const key of [...told.keys()]) if (!keys.includes(key)) told.delete(key);   // 사라진 줄은 다시 생기면 새로 알림
          failNext = ((mask >> k) & 1) === 1;
          const posted = [];
          const wrap = { ...store, post: async (p, b) => { const r = await store.post(p, b); if (/\/comments$/.test(p)) posted.push(b.body); return r; } };
          const before = readState(body);
          // 알릴 때 = 오늘 아직 못 알렸거나(첫 알림이 실패했어도 포함), 앞에 알린 열쇠에 없는 줄이 있을 때. 앞 점검이 실패했으면 그 새 줄은 아직 안 알린 것이라 다시 알림.
          const expectRed = before?.notifiedDay !== "2026-12-13" || keys.some((x) => !(before?.toldKeys ?? []).includes(x));
          const run = publish(wrap, "o/h", res(nums), day + k * 60_000, () => {});
          if (failNext && expectRed) {
            await assert.rejects(run, { status: 502 });
            // 실패한 점검은 '알렸다'를 남기지 않는다: 저장된 열쇠는 앞에 알린 것 그대로(이번 새 열쇠 없음)
            assert.deepEqual(readState(body)?.toldKeys ?? [], (before?.toldKeys ?? []).filter((x) => x), `${order}/${mask}/${k} 실패 뒤 상태`);
            prevFailed = true;
            continue;
          }
          const out = await run;   // 알릴 것이 없으면 댓글을 쓰지 않아 실패할 일도 없다
          assert.equal(out.kind, expectRed ? "red" : null, `${order}/${mask}/${k} 알릴지`);
          if (prevFailed && keys.some((x) => !(before?.toldKeys ?? []).includes(x))) assert.equal(out.kind, "red", `${order}/${mask}/${k} 실패로 못 알린 줄은 다음 점검이 알림`);
          if (out.kind === "red") {
            assert.equal(posted.length, 1);
            for (const key of keys) if (posted[0].includes(`🆕 사람 판단을 기다리는 계획(PM이 사람 판단 필요로 결론, 멈춘 지 0시간): [#${key.split("#")[1]}]`)) told.set(key, (told.get(key) ?? 0) + 1);
          }
          assert.deepEqual(readState(body).toldKeys, keys, `${order}/${mask}/${k} 알린 뒤(또는 이미 알린 채) 상태는 이번 열쇠`);
          for (const [key, n] of told) assert.ok(n <= 1, `${key} 🆕가 이어지는 동안 두 번`);
          prevFailed = false;
        }
      }
    }
  }
});

test("2.193.0 [되풀이]·[실패] 열쇠는 중단마다(같은 계획이 재개됐다 새로 멈추면 같은 날도 다시 알림), 읽기 실패한 저장소의 앞 열쇠는 '모름'으로 남겨 다음 점검이 같은 중단을 🆕로 다시 알리지 않음(#900 검수)", async () => {
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const st = (blockedAt) => `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status: "blocked", blockedAt, updatedAt: blockedAt })} -->`;
  const human = (blockedAt) => ({ user: { login: "o" }, body: `<!-- orch:pm -->\n<!-- pm-unblock:${blockedAt} -->\n### 🤖 Codex PM 점검 — 사람 판단 필요\n이유` });
  const plan = (blockedAt) => ({ number: 693, title: "[plan] 693", html_url: "u693", labels: [{ name: "orch:blocked" }], body: st(blockedAt), updated_at: at(0.05) });
  const day = NOW;   // health.test 기준 시각(낮)
  // (1) 10:00 첫 중단을 알림 → 점검 없이 재개 → 새 blockedAt으로 다시 멈춤 → 점검: 다시 알림, 🆕
  const b1 = at(1.5), b2 = at(0.2);
  const r1 = await checkRepo(fakeGh({ "/repos/o/q/issues/693/comments": [human(b1)], "/repos/o/q/issues": [plan(b1)] }), "o/q", day);
  const s1 = nextState(null, "red", "red", day, redKeys([r1]));
  assert.deepEqual(s1.toldKeys, [`blocked:o/q#693@${b1}`]);
  const r2 = await checkRepo(fakeGh({ "/repos/o/q/issues/693/comments": [human(b1), human(b2)], "/repos/o/q/issues": [plan(b2)] }), "o/q", day + 60_000);
  assert.equal(decideNotify(s1, "red", day + 60_000, redKeys([r2])), "red", "같은 계획의 새 중단은 같은 날도 다시 알림");
  assert.match(notifyBody("o", "red", [r2], newKeys(s1, redKeys([r2]))), /🆕 사람 판단을 기다리는 계획/);
  // (2) 알린 뒤 다음 점검에서 그 계획 댓글만 못 읽음(열린 알림 때문에 전체는 빨강) → 그다음 점검이 다시 읽으면 🆕 다시 알림 없음
  const alert = { "/repos/o/q/issues?labels": [] };
  const withAlert = (extra) => fakeGh({ ...extra, "/repos/o/q/issues": [plan(b1), { number: 7, title: "[alert] x", html_url: "ua", labels: [{ name: "orch:alert" }], body: "", updated_at: at(1) }] });
  const rA = await checkRepo(withAlert({ "/repos/o/q/issues/693/comments": [human(b1)] }), "o/q", day);
  const sA = nextState(null, "red", "red", day, redKeys([rA]), unknownRepos([rA]));
  assert.equal(sA.toldKeys.length, 2);
  const rB = await checkRepo(withAlert({ "/repos/o/q/issues/693/comments": Object.assign(new Error("x"), { status: 502 }) }), "o/q", day + 60_000);
  assert.ok(rB.error, "댓글을 못 읽은 것이 결과에 남음");
  assert.equal(decideNotify(sA, "red", day + 60_000, redKeys([rB])), null);
  const sB = nextState(sA, "red", null, day + 60_000, redKeys([rB]), unknownRepos([rB]));
  assert.deepEqual(sB.toldKeys.sort(), sA.toldKeys.sort(), "모르는 저장소의 앞 열쇠는 남김");
  const rC = await checkRepo(withAlert({ "/repos/o/q/issues/693/comments": [human(b1)] }), "o/q", day + 120_000);
  assert.equal(decideNotify(sB, "red", day + 120_000, redKeys([rC])), null, "같은 중단을 🆕로 다시 알리지 않음");
  // 읽기에 성공한 저장소에서 사라진 열쇠는 지움(그대로 동작)
  const sD = nextState(sB, "red", null, day, ["alert:o/q:ua"], []);
  assert.deepEqual(sD.toldKeys, ["alert:o/q:ua"]);
});

test("2.193.0 [경로] 사람 몫 중단 종류마다 맞는 이유(final·branch·plan), 이미 orch:go로 재개해 차례를 기다리는 계획(orch:wait)은 3시간 전 바로 알림에서 뺌(#902 검수)", async () => {
  // 재발 방지: 계획 JSON이 깨져 멈춘 계획(blockKind 'plan')을 '지워진 통합 브랜치'로 적어 주인이 엉뚱한 곳을 찾게 했고,
  // 재개해 차례를 기다리는 계획(deferStart가 멈춤 표시를 남기고 orch:wait만 붙임)에도 30분 뒤 'orch:go 붙이라'고 멘션했다.
  assert.deepEqual(Object.keys(HUMAN_KIND_WHY).sort(), [...HUMAN_BLOCK_KINDS].sort(), "사람 몫 중단 종류가 늘면 이유도 같이");
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const st = (blockedAt, extra = {}) => `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status: "blocked", blockedAt, updatedAt: blockedAt, ...extra })} -->`;
  const issue = (number, blockedAt, extra, labels = ["orch:blocked"]) => ({ number, title: `[plan] ${number}`, html_url: `u${number}`, labels: labels.map((name) => ({ name })), body: st(blockedAt, extra), updated_at: at(0.1) });
  const human = (blockedAt) => ({ user: { login: "o" }, body: `<!-- orch:pm -->\n<!-- pm-unblock:${blockedAt} -->\n### 🤖 PM 점검 — 사람 판단 필요` });
  const w1 = at(40 / 60), w2 = at(1), w3 = at(4);   // 30분~3시간(parked) 구간이어야 새 줄을 시험함
  const gh = fakeGh({
    "/repos/o/t/issues/11/comments": [], "/repos/o/t/issues/12/comments": [], "/repos/o/t/issues/13/comments": [],
    "/repos/o/t/issues/21/comments": [human(w1)], "/repos/o/t/issues/22/comments": [], "/repos/o/t/issues/24/comments": [human(w1)],
    "/repos/o/t/issues": [
      issue(11, at(0.2), { blockKind: "final" }), issue(12, at(0.2), { blockKind: "branch" }), issue(13, at(0.2), { blockKind: "plan" }),
      issue(21, w1, {}, ["orch:blocked", "orch:wait"]),                        // PM 결론이 있어도 이미 재개해 기다리는 중 → 아직 안 알림
      issue(22, w2, { blockKind: "final" }, ["orch:blocked", "orch:wait"]),    // 처음부터 사람 몫 종류라도 재개해 기다리면 안 알림
      issue(23, w3, {}, ["orch:blocked", "orch:wait"]),                        // 3시간 넘은 기다림은 예전 규칙 그대로 알림
      issue(24, w1, { blockKind: "final" }, ["orch:blocked", "orch:go"]),     // orch:go를 붙였는데 엔진이 아직 시작 전 — 재개한 것이라 바로 안 알림
    ],
  });
  const r = await checkRepo(gh, "o/t", NOW);
  const waits = r.items.filter((i) => /사람 판단을 기다리는 계획/.test(i.text));
  const why = (n) => waits.find((i) => new RegExp(`#${n}\\b`).test(i.text))?.text ?? "";
  assert.deepEqual(waits.map((i) => /#(\d+)/.exec(i.text)[1]).sort(), ["11", "12", "13", "23"]);
  assert.match(why(11), /최종 PR 문제\(사람 판단\)/);
  assert.match(why(12), /지워진 통합 브랜치\(사람 판단\)/);
  assert.match(why(13), /계획 형식 문제\(사람 판단\)/);
  assert.ok(!/통합 브랜치/.test(why(13)), "계획 형식 문제를 브랜치 문제로 적지 않음");
  assert.ok(!gh.calls.some(([, p]) => /\/issues\/2[124]\/comments/.test(p)), "재개해 기다리는 계획은 댓글도 읽지 않음");
});

test("2.193.0 [실패] 유일한 빨강(멈춘 계획)이 읽기 실패로 노랑이 됐다 돌아와도 같은 날 다시 멘션하지 않음 — 실제 publish 잇달아, 열쇠 없는 빨강·정말 나은 뒤는 예전처럼(#903 검수)", async () => {
  const day = Date.parse("2026-12-13T05:00:00Z");   // 14:00 KST
  const blocked = (at) => ({ number: 693, url: "u693", title: "장부", hours: 0, at, why: "PM이 사람 판단 필요로 결론" });
  const red = (at = "t1") => [judgeRepo({ repo: "o/q", patrol: 72, blocked: [blocked(at)] })];
  const failed = [judgeRepo({ repo: "o/q", patrol: 72, error: "502" })];          // 댓글을 못 읽어 계획 줄이 빠지고 노랑
  const calm = [judgeRepo({ repo: "o/q", patrol: 10, paused: true })];   // 읽기 실패 없는 노랑(일시정지 중 순찰 적음)
  assert.equal(overall(calm), "yellow");
  assert.equal(overall(failed), "yellow");
  const run = async (seq) => {
    let body = null;
    const comments = [];
    const g = { all: async () => (body == null ? [] : [{ number: 9, state: "open", body }]),
      post: async (p, b) => { if (/\/comments$/.test(p)) comments.push(b.body); else if (/\/issues$/.test(p)) body = b.body; return { number: 9 }; },
      patch: async (p, b) => { if (b.body != null) body = b.body; if (b.state === "closed") body = null; return {}; }, get: async () => null };
    const kinds = [];
    for (let k = 0; k < seq.length; k++) kinds.push((await publish(g, "o/h", seq[k], day + k * 60_000, () => {})).kind ?? null);
    return { kinds, comments };
  };
  // 빨강 → 읽기 실패 노랑 → 같은 빨강: 멘션은 처음 한 번
  const a = await run([red(), failed, red()]);
  assert.deepEqual(a.kinds, ["red", null, null]);
  assert.equal(a.comments.length, 1);
  // 읽기 실패 동안 같은 계획이 새로 멈췄으면(다른 중단 시각) 다시 알림
  assert.deepEqual((await run([red("t1"), failed, red("t2")])).kinds, ["red", null, "red"]);
  // 읽기 실패 없는 노랑을 거친 뒤(정말 그 줄이 사라짐) 다시 생기면 예전처럼 알림
  assert.deepEqual((await run([red(), calm, red()])).kinds, ["red", null, "red"]);
  // 열쇠 없는 빨강(순찰 적음)이 섞이면 같은 날 되돌아와도 예전처럼 알림
  const low = [judgeRepo({ repo: "o/q", patrol: 3, blocked: [blocked("t1")] })];
  assert.deepEqual((await run([low, failed, low])).kinds, ["red", null, "red"]);
  // 다음 날 아침은 같은 줄이어도 하루 한 번 알림 그대로
  assert.equal(decideNotify({ level: "yellow", notifiedDay: kstDay(day), toldKeys: ["blocked:o/q#693@t1"] }, "red", day + 86400_000, ["blocked:o/q#693@t1"]), "red");
});

// 2.204.0: 일시정지를 막 풀면 저장소 넷이 모두 '순찰 4/72회 — 절반도 못 돎'으로 주인을 불렀다(2026-12-18 09:36, 12-22 09:57 KST).
test("2.204.0 [순서·실패] 막 풀린 일시정지는 멈춘 시간을 빼고 셈: 12-22 실제 기록이면 조용, 풀린 뒤에도 안 돌면 빨강, 기록을 못 읽으면 예전 기준", async () => {
  const { readPauses } = await import("./health.mjs");
  const { patrolLow } = await import("./orch/pause-log.mjs");
  const now = Date.parse("2026-12-22T00:57:12Z");
  const keeper = [["2026-12-20T18:00:00Z", "success"], ["2026-12-21T01:47:59Z", "skipped"], ["2026-12-21T08:22:04Z", "skipped"], ["2026-12-21T18:36:21Z", "skipped"], ["2026-12-22T00:56:21Z", null]]
    .map(([created_at, conclusion]) => ({ created_at, updated_at: created_at, conclusion }));
  const paths = [];
  const spans = await readPauses({ all: async (p) => { paths.push(p); return keeper; } }, "o/hub", "2026-12-20T00:57:12Z");
  assert.match(paths[0], /^\/repos\/o\/hub\/actions\/workflows\/keeper\.yml\/runs\?created=/);
  const judge = (n, to = now) => judgeRepo({ repo: "o/a", patrol: n, patrolRecent: 0, patrolPause: patrolLow({ n, spans, from: to - 24 * 3600_000, to, perDay: 72, ratio: 0.5 }) });
  assert.equal(judge(4).level, "green");
  const later = judge(1, now + 6 * 3600_000);
  assert.equal(later.level, "red"); assert.match(later.items[0].text, /일시정지를 뺀 6시간 순찰 1\/18회/);
  assert.equal(judgeRepo({ repo: "o/a", patrol: 4, paused: true, patrolPause: { paused: true, low: false } }).level, "yellow", "지금 일시정지 중이면 그대로 알려 줌");
  assert.deepEqual(await readPauses({ all: async () => { throw Object.assign(new Error("x"), { status: 500 }); } }, "o/hub", "x"), []);
  assert.equal(judgeRepo({ repo: "o/a", patrol: 4 }).level, "red", "기록이 없으면 고장으로 봄");
});

// 2.204.0: 12-20~22 허브 main 검사가 13번 실패하는 동안 알림이 없었고, 12-23 ai-teaching main은 8시간 넘게 빨간 채였다.
test("2.204.0 [실패·경계·없음] main 자동 검사가 실패한 채면 3시간 전엔 노랑, 딱 3시간부터 빨강 — 처음 실패한 때부터 세고, 성공하면 사라짐, ci.yml이 없으면 조용", async () => {
  const { mainCiFailure } = await import("./health.mjs");
  const now = Date.parse("2026-12-23T06:00:00Z");
  const run = (id, created_at, conclusion) => ({ id, created_at, conclusion, html_url: `u${id}`, display_title: "[orch] a|b" });
  const runs = [run(3, "2026-12-23T05:30:00Z", "cancelled"), run(1, "2026-12-23T03:00:00Z", "failure"), run(2, "2026-12-23T04:00:00Z", "timed_out"), run(0, "2026-12-23T01:00:00Z", "success")];
  const f = mainCiFailure(runs, now);
  assert.deepEqual([f.id, f.url, f.hours, f.over], [0, "u2", 3, false]); assert.ok(!/[|[\]]/.test(f.title));
  const lv = (ms) => { const r = judgeRepo({ repo: "o/a", patrol: 72, mainCi: mainCiFailure(runs, ms) }); return [r.level, r.items[0].key]; };
  assert.deepEqual(lv(now), ["red", "mainci:o/a:0"]);
  assert.equal(lv(now - 1)[0], "yellow");
  assert.equal(mainCiFailure([run(4, "2026-12-23T05:50:00Z", "success"), ...runs], now), null);
  assert.equal(mainCiFailure([run(1, "2026-12-23T03:00:00Z", "failure")], now).hours, 3, "성공 기록이 없어도 셈");
  for (const v of [null, undefined, [], [null], [run(1, "깨짐", "failure")], [run(1, null, "failure")]]) assert.equal(mainCiFailure(v, now), null);
  const path = "/repos/o/r/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=100", okPath = "/repos/o/r/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=1";
  const ok72 = { "/repos/o/r/actions/workflows/orchestrator.yml/runs?event=schedule": Array.from({ length: 72 }, (_, i) => ({ id: i, path: "orchestrator.yml", event: "schedule", created_at: new Date(NOW - 3600_000).toISOString() })) };
  assert.equal((await checkRepo(fakeGh(ok72), "o/r", NOW)).level, "green", "ci.yml 없음(404 → null)");
  const bad = await checkRepo(fakeGh({ ...ok72, [path]: { workflow_runs: [run(7, new Date(NOW - 5 * 3600_000).toISOString(), "failure")] } }), "o/r", NOW);
  assert.equal(bad.level, "red"); assert.match(bad.items[0].text, /실패한 채\]\(u7\) 5시간/);
  const err = await checkRepo(fakeGh({ ...ok72, [path]: Object.assign(new Error("x"), { status: 500 }) }), "o/r", NOW);
  assert.equal(err.level, "yellow", "못 읽으면 읽기 실패로만");
  // [되풀이] 실패가 창을 채워도 알림 이름이 그대로 → 3시간마다 다시 부르지 않음. 마지막 성공을 못 읽으면 읽기 실패로(이름을 지어내지 않음).
  const many = (n) => Array.from({ length: n }, (_, i) => run(1000 + i, new Date(NOW - (n - i) * 600_000).toISOString(), "failure"));
  const keyOf = async (runs, ok) => { const r = await checkRepo(fakeGh({ ...ok72, [path]: { workflow_runs: runs }, [okPath]: ok }), "o/r", NOW); return r.items.find((x) => x.key?.startsWith("mainci:"))?.key ?? r.level; };
  const okRun = { workflow_runs: [run(55, "2026-12-01T00:00:00Z", "success")] };
  assert.equal(await keyOf(many(100).slice(-100), okRun), "mainci:o/r:55");
  assert.equal(await keyOf([...many(99), run(55, "2026-12-01T00:00:00Z", "success")], okRun), "mainci:o/r:55", "성공이 창 안에 있을 때와 같은 이름");
  assert.equal(await keyOf(many(30), { workflow_runs: [] }), "mainci:o/r:none", "한 번도 성공한 적 없음");
  assert.equal(await keyOf(many(30), Object.assign(new Error("x"), { status: 500 })), "yellow");
  const full = await checkRepo(fakeGh({ ...ok72, [path]: { workflow_runs: many(100) }, [okPath]: okRun }), "o/r", NOW);
  assert.match(full.items[0].text, /16시간 넘게/); assert.doesNotMatch(bad.items[0].text, /넘게/);
  const cancelled = [...Array.from({ length: 40 }, (_, i) => run(2000 + i, new Date(NOW - i * 60_000).toISOString(), "cancelled")), run(7, new Date(NOW - 5 * 3600_000).toISOString(), "failure")];
  assert.equal(await keyOf(cancelled, okRun), "mainci:o/r:55", "취소된 실행이 쌓여도 실패가 보임");
});

test("2.198.0 [시간] 사진 확인만 기다리는 계획은 바로 빨강(부탁마다 한 번) — 확인됐거나 부탁 기록이 없으면 아님", async () => {
  // 재발 방지: 사진 확인은 보통 3~4분인데 부탁이 GitHub에만 남아 퀀트 #710이 49분, #594가 144분 멈췄다.
  const { screenAsksOf, judgeRepo } = await import("./health.mjs");
  const { stateMarker } = await import("./orch/core.mjs");
  const now = Date.parse("2026-12-23T05:00:00Z");
  const mk = (n, labels, st) => ({ number: n, html_url: `https://g/o/q/issues/${n}`, title: `plan ${n}`, labels: labels.map((name) => ({ name })), body: st ? `x\n${stateMarker({ v: 1, issue: n, ...st })}` : "x" });
  const ask = { status: "finalizing", screenAskFp: "fp", screenAskAt: "2026-12-23T04:33:00Z" };
  const open = [
    mk(710, ["orch:run", "orch:screen-review"], ask),
    mk(711, ["orch:run", "orch:screen-review", "orch:screen-ok"], ask),          // 이미 확인
    mk(712, ["orch:run", "orch:screen-review"], { status: "finalizing" }),       // 부탁 기록 없음(옛 라벨만)
    mk(713, ["orch:screen-review"], ask),                                         // 진행 중 아님
    mk(714, ["orch:run", "orch:screen-review"], { ...ask, screenAskAt: "깨진 시각" }),
  ];
  open.push(mk(715, ["orch:run", "orch:screen-review", "orch:screen-ok"], ask));                  // 확인 라벨이 앞 부탁 것
  open.push(mk(716, ["orch:run", "orch:screen-review", "orch:blocked"], { ...ask, status: "blocked" })); // 멈춘 계획
  const okAt = { 711: Date.parse("2026-12-23T04:40:00Z"), 715: Date.parse("2026-12-22T10:00:00Z") };
  const got = screenAsksOf(open, now, okAt);
  assert.deepEqual(got.map((s) => s.number), [710, 714, 715], "부탁 뒤 확인(711)·멈춘 계획(716)은 빼고, 앞 부탁의 확인 라벨(715)은 아직 기다림");
  assert.deepEqual(screenAsksOf([open[1]], now).map((s) => s.number), [], "확인 라벨 시각을 모르면 확인된 것으로 봄");
  assert.equal(got[0].mins, 27);
  assert.equal(got[1].mins, null, "깨진 시각은 분을 모름");
  assert.deepEqual(screenAsksOf([], now), []);
  // [경계] 아주 먼 미래(시계 어긋남)면 0분, 아주 옛날이면 큰 값이어도 유한한 분
  const far = screenAsksOf([mk(720, ["orch:run", "orch:screen-review"], { ...ask, screenAskAt: "9999-12-31T00:00:00Z" })], now);
  assert.equal(far[0].mins, 0);
  const old = screenAsksOf([mk(721, ["orch:run", "orch:screen-review"], { ...ask, screenAskAt: "1970-01-01T00:00:00Z" })], now);
  assert.ok(Number.isFinite(old[0].mins) && old[0].mins > 1e7);
  assert.deepEqual(screenAsksOf(null, now), []);
  const r = judgeRepo({ repo: "o/q", screenAsks: got.slice(0, 1) });
  assert.equal(r.level, "red");
  assert.match(r.items[0].text, /사진 확인을 기다리는 계획\(27분째\).*#710.*orch:screen-ok/);
  assert.equal(r.items[0].key, "screen:o/q#710@2026-12-23T04:33:00Z", "새 부탁(시각이 다르면)마다 새 열쇠");
  // 빨강이 사진 대기뿐이면 본문에 표식 → 허브 자동 계획이 실패 알림으로 보지 않음
  const { reportBody, onlyScreenReds, SCREEN_ONLY_MARK } = await import("./health.mjs");
  const { failureIssueInfo } = await import("./orch/plan-next.mjs");
  assert.equal(onlyScreenReds([r]), true);
  const body = reportBody([r], now, {});
  assert.ok(body.includes(SCREEN_ONLY_MARK));
  assert.deepEqual(failureIssueInfo([{ number: 1, title: "[health] 매일 건강검진", labels: [{ name: "orch:health" }], body }]), [], "사진 대기만이면 실패 알림 아님");
  const mixed = judgeRepo({ repo: "o/q", screenAsks: got.slice(0, 1), alerts: [{ title: "x", url: "u" }] });
  assert.equal(onlyScreenReds([mixed]), false);
  assert.ok(!reportBody([mixed], now, {}).includes(SCREEN_ONLY_MARK));
  assert.equal(failureIssueInfo([{ number: 1, title: "[health] 매일 건강검진", labels: [{ name: "orch:health" }], body: reportBody([mixed], now, {}) }]).length, 1, "다른 빨강이 섞이면 예전처럼 실패 알림");
  assert.equal(onlyScreenReds([]), false);
  // 사진 확인 대기만으로 빨강이었으면 확인 뒤 '다시 이상 없음' 멘션을 하지 않음(부탁마다 알림 한 번), 다른 빨강이 섞였으면 예전처럼
  const { decideNotify, nextState } = await import("./health.mjs");
  const day = Date.parse("2026-12-23T03:00:00Z");   // 12:00 KST
  const k = ["screen:o/q#710@2026-12-23T04:33:00Z"];
  const s1 = nextState(null, "red", decideNotify(null, "red", day, k, 0), day, k, [], 0);
  assert.equal(s1.screenOnly, true);
  assert.equal(decideNotify(s1, "green", day + 3600e3, [], 0), null, "확인 뒤 회복 멘션 없음");
  const s2 = nextState(null, "red", "red", day, [...k, "blocked:o/q#9@x"], [], 0);
  assert.equal(decideNotify(s2, "green", day + 3600e3, [], 0), "recovered", "멈춘 계획도 있었으면 예전처럼");
  const s3 = nextState(null, "red", "red", day, k, [], 1);
  assert.equal(decideNotify(s3, "green", day + 3600e3, [], 0), "recovered", "이름 없는 빨강도 있었으면 예전처럼");
  // 멈춘 계획이 먼저 풀리고 사진 대기만 남아도(이어진 빨강), 나으면 회복 알림 — 풀리는 순서와 상관없이(검수 #916)
  const m1 = nextState(null, "red", "red", day, [...k, "blocked:o/q#9@x"], [], 0);
  const m2 = nextState(m1, "red", decideNotify(m1, "red", day + 1800e3, k, 0), day + 1800e3, k, [], 0);
  assert.notEqual(m2.screenOnly, true);
  assert.equal(decideNotify(m2, "green", day + 3600e3, [], 0), "recovered");
  // 사진 대기 빨강을 알린 뒤 그 저장소 읽기가 한 번 실패(노랑)했다 돌아와도 같은 부탁을 다시 알리지 않음(검수 #916)
  const r1 = nextState(null, "red", "red", day, k, [], 0);
  const r2 = nextState(r1, "yellow", decideNotify(r1, "yellow", day + 1800e3, [], 0), day + 1800e3, [], ["o/q"], 0);
  assert.deepEqual(r2.toldKeys, k, "읽기 실패한 저장소의 사진 대기 열쇠는 남김");
  assert.equal(decideNotify(r2, "red", day + 3600e3, k, 0), null, "같은 부탁 다시 멘션 안 함");
  // 다른 저장소가 빨강이라 전체가 빨강으로 이어져도 같음
  const o = ["blocked:o/z#1@y"];
  const q1 = nextState(null, "red", "red", day, [...k, ...o], [], 0);
  const q2 = nextState(q1, "red", decideNotify(q1, "red", day + 1800e3, o, 0), day + 1800e3, o, ["o/q"], 0);
  assert.equal(decideNotify(q2, "red", day + 3600e3, [...k, ...o], 0), null);
});

test("2.219.0 [경로·없음·되풀이] Codex 로그인이 풀리면 허브 줄이 빨강이 되어 주인을 한 번 부르고, 못 읽거나 정상이면 그대로", async () => {
  const { readCodexLogin, addCodexLogin } = await import("./health.mjs"), { writeMarker } = await import("./orch/markers.mjs");
  const gh = (body) => ({ get: async () => { if (body instanceof Error) throw body; return body == null ? [] : [{ number: 1, body }]; } });
  const mark = (codex) => `글\n${writeMarker("usage", { codex })}`;
  assert.equal(await readCodexLogin(gh(mark({ needsLogin: true })), "o/h"), true); assert.equal(await readCodexLogin(gh(mark({ needsLogin: false })), "o/h"), false);
  for (const x of ["표식 없음", null]) assert.equal(await readCodexLogin(gh(x), "o/h"), false, "기록이 아직 없음"); assert.equal(await readCodexLogin(gh(new Error("502")), "o/h"), null, "못 읽음은 모름");
  const now = Date.parse("2026-12-23T03:00:00Z"), res = () => [judgeRepo({ repo: "o/h", patrol: 72, patrolRecent: 18 }), judgeRepo({ repo: "o/a", patrol: 72, patrolRecent: 18 })];
  assert.deepEqual(addCodexLogin(res(), false, "o/h"), res());
  assert.deepEqual(addCodexLogin([res()[1]], true, "o/h"), [res()[1]], "허브 줄이 없으면 그대로");
  const hub = addCodexLogin(res(), true, "o/h")[0]; assert.equal(hub.level, "red"); assert.match(hub.items.at(-1).text, /actions\/workflows\/codex-login\.yml/);
  const src = fs.readFileSync(new URL("../.github/workflows/health.yml", import.meta.url), "utf8"); assert.match(src, /ORCH_CODEX: \$\{\{ vars\.ORCH_CODEX \}\}\n\s+run: node scripts\/health\.mjs/, "끈 스위치를 건강검진이 앎");
  let issue = null; const told = [];
  const w = { all: async () => (issue ? [issue] : []), post: async (p, b) => { if (/comments$/.test(p)) told.push(b.body); if (/issues$/.test(p)) return (issue = { number: 1, state: "open", ...b }); return {}; }, patch: async (p, b) => Object.assign(issue, b) };
  const check = (login, h, more = []) => publish(w, "o/h", addCodexLogin([...res(), ...more], login, "o/h"), now + h * 3600_000, () => {});
  for (const t of [0, 3]) await check(true, t);
  assert.equal(told.length, 1, "같은 날 되풀이하지 않음"); assert.match(told[0], /Codex 로그인이 풀림/);
  // 못 읽은 점검은 나은 것이 아니다: 회복 알림도, 다음 점검의 재알림도, 닫기도 없음 — 다른 빨강이 함께 있어도
  await check(null, 4); assert.equal(told.length, 1); assert.equal(issue.state, "open"); await check(true, 5); assert.equal(told.length, 1, "알린 빨강 → 못 읽음 → 다시 빨강");
  const other = { repo: "o/b", level: "red", items: [{ level: "red", key: "blocked:o/b#1", text: "멈춤" }] };
  await check(null, 6, [other]); assert.equal(told.length, 2, "새 빨강만 알림"); await check(true, 7, [other]); assert.equal(told.length, 2);
  assert.match(issue.body, /기준: 열린 알림 Issue·Codex 로그인이 풀림/); // 사용량 읽기가 로그인과 상관없이 실패해도 기록이 '정상'으로 바뀌지 않음(기록 → 읽기 → 알림까지 이어서)
  const { codexQuota } = await import("./orch/usage.mjs"); let rec = codexQuota({ ok: false, needsLogin: true, error: "로그인 필요" }, null, "T1");
  for (const [k, read] of [{ ok: false, needsLogin: false, error: "조회 실패" }, null, { ok: false, needsLogin: true }].entries()) { rec = codexQuota(read, rec, "T2"); await check(await readCodexLogin(gh(mark(rec)), "o/h"), 7 + (k + 1) / 10, [other]); }
  assert.equal(told.length, 2, "풀림 → 조회 실패 → 건너뜀 → 풀림"); assert.equal(codexQuota({ ok: true }, rec, "T3").needsLogin, false, "읽기에 성공하면 지움");
  await check(false, 8); assert.equal(told.length, 3); assert.match(told[2], /다시 🟢/); assert.equal(issue.state, "closed");
});

// ── 끝난 갈래: PR이 실패 뒤 모두 닫힌 갈래의 실패는 '아직 실패'로 세지 않고 참고 줄로만 ──
const eRun = (id, wf, branch, h, over = {}) => ({ ...hRun(id, wf, branch, "failure", h), head_repository: { full_name: "o/q" }, ...over });
const pullsUrl = (branch) => `/repos/o/q/pulls?state=all&head=${encodeURIComponent(`o:${branch}`)}&per_page=100`;
const isPulls = ([, p]) => p.includes("/pulls?state=all&head=");
const pr = (branch, closedAt, over = {}) => ({ head: { ref: branch, repo: { full_name: "o/q" } }, state: "closed", closed_at: closedAt, ...over });
// fakeGh의 get은 함수 값을 몰라서 예외를 던지는 조회용으로 감싼다
const eGh = (db) => { const g = fakeGh(db); const base = g.get; g.get = async (p) => { const v = db[p]; if (typeof v === "function") { g.calls.push(["GET1", p]); return v(); } return base(p); }; return g; };
const SINCE = () => NOW - 86400_000;
const endedOf = (gh, runs, fixed, max) => endedFailIds(gh, "o/q", runs, failGroups(runs, SINCE()), fixed, max);

test("끝난 갈래 canary 실패 3건은 info 한 줄이고 green", async () => {
  const runs = [eRun(1001, 5, "pm/c", 4, { name: "canary" }), eRun(1002, 5, "pm/c", 3, { name: "canary" }), eRun(1003, 5, "pm/c", 2, { name: "canary", head_repository: { full_name: "O/Q" } })];
  const db = { [pullsUrl("pm/c")]: [pr("pm/c", hAt(1))] };
  assert.deepEqual([...await endedOf(fakeGh(db), runs)].sort(), [1001, 1002, 1003]);
  const r = await checkRepo(fakeGh({ [PATROL_KEY]: patrol72(hAt(1)), "/repos/o/q/actions/runs?status=failure": runs, ...db }), "o/q", NOW);
  assert.equal(r.level, "green", JSON.stringify(r.items));
  const info = r.items.filter((i) => i.level === "info");
  assert.equal(info.length, 1); assert.match(info[0].text, /실행 실패 3건 \(canary 3\)/);
  assert.ok(!r.items.some((i) => /아직 다시 성공 못 한/.test(i.text)));
});

test("끝난 갈래 순서와 경계: 닫힌 시각보다 1ms 이르면 포함, 같거나 늦으면 제외, 닫힌 PR 순서는 상관없음", async () => {
  const C = NOW - 3600_000, at = (ms) => new Date(ms).toISOString();
  const runs = [eRun(1, 5, "pm/c", 4, { created_at: at(C - 1) }), eRun(2, 5, "pm/c", 4, { created_at: at(C) }), eRun(3, 5, "pm/c", 4, { created_at: at(C + 1) })];
  const early = pr("pm/c", at(C - 600_000)), late = pr("pm/c", at(C));
  for (const list of [[early, late], [late, early]]) assert.deepEqual([...await endedOf(fakeGh({ [pullsUrl("pm/c")]: list }), runs)], [1]);
  assert.deepEqual([...await endedOf(fakeGh({ [pullsUrl("pm/c")]: [late] }), runs, new Set([1]))], [], "fixedIds에 든 id는 넣지 않음");
});

test("끝난 갈래 모름은 실패로 남음", async () => {
  const runs = [1, 2, 3].map((i) => eRun(1000 + i, 5, "pm/c", 4 - i * 0.1));
  const ok = pr("pm/c", hAt(1)), open = pr("pm/c", null, { state: "open" });
  const err = (status, name) => Object.assign(new Error("x"), { status, name: name ?? "Error" });
  const cases = [
    ["빈 배열", []], ["null", null], ["객체", { message: "x" }],
    ["100개", Array.from({ length: 100 }, () => ok)],
    ["열린 PR 뒤", [ok, open]], ["열린 PR 앞", [open, ok]],
    ["다른 head.ref", [ok, pr("pm/other", hAt(1))]],
    ["head.repo null", [pr("pm/c", hAt(1), { head: { ref: "pm/c", repo: null } })]],
    ["다른 저장소 head", [pr("pm/c", hAt(1), { head: { ref: "pm/c", repo: { full_name: "x/q" } } })]],
    ["closed_at null", [pr("pm/c", null)]], ["closed_at 없는 날짜", [pr("pm/c", "2026-02-30T00:00:00Z")]],
    ["500", err(500)], ["403", err(403)], ["TimeoutError", err(undefined, "TimeoutError")],
  ];
  for (const [label, res] of cases) {
    const db = { [pullsUrl("pm/c")]: res instanceof Error ? () => { throw res; } : res };
    assert.equal((await endedOf(eGh(db), runs)).size, 0, label);
    const r = await checkRepo(eGh({ [PATROL_KEY]: patrol72(hAt(1)), "/repos/o/q/actions/runs?status=failure": runs, ...db }), "o/q", NOW);
    assert.equal(r.level, "yellow", label);
    assert.ok(r.items.some((i) => i.level === "yellow" && /아직 다시 성공 못 한 3건/.test(i.text)), label + JSON.stringify(r.items));
  }
  // 99개짜리는 믿음(100개만 잘렸을 수 있음)
  assert.equal((await endedOf(fakeGh({ [pullsUrl("pm/c")]: Array.from({ length: 99 }, () => ok) }), runs)).size, 3);
});

test("끝난 갈래 아주 큰·작은 닫힌 시각", async () => {
  const runs = [eRun(1, 5, "pm/c", 4)];
  const big = pr("pm/c", "9999-12-31T23:59:59Z"), small = pr("pm/c", "1970-01-01T00:00:00Z");
  assert.deepEqual([...await endedOf(fakeGh({ [pullsUrl("pm/c")]: [small, big] }), runs)], [1], "가장 늦은 시각이 아주 커도 비교가 맞음");
  assert.deepEqual([...await endedOf(fakeGh({ [pullsUrl("pm/c")]: [small] }), runs)], [], "아주 이른 닫힘은 실패 뒤가 아님");
});

test("끝난 갈래 묻지 않는 경우", async () => {
  const closed = (b) => ({ [pullsUrl(b)]: [pr(b, hAt(1))] });
  const none = async (runs, fixed) => { const g = fakeGh({ ...closed("main"), ...closed("engine-stable"), ...closed("pm/c") }); const s = await endedOf(g, runs, fixed); return [s.size, g.calls.filter(isPulls).length]; };
  assert.deepEqual(await none([eRun(1, 5, "main", 4)]), [0, 0], "main");
  assert.deepEqual(await none([eRun(1, 5, "engine-stable", 4)]), [0, 0], "engine*");
  assert.deepEqual(await none([eRun(1, 5, "pm/c", 4, { conclusion: "startup_failure" })]), [0, 0], "startup_failure");
  assert.deepEqual(await none([hRun(1, 5, "pm/c", "failure", 4)]), [0, 0], "head_repository 없음");
  assert.deepEqual(await none([eRun(1, 5, "pm/c", 4, { head_repository: { full_name: "fork/q" } })]), [0, 0], "포크");
  assert.deepEqual(await none([eRun(1, 5, "pm/c", 4, { head_repository: {} })]), [0, 0], "full_name 없음");
  assert.deepEqual(await none([eRun(1, 5, "pm/c", 4), eRun(1, 5, "pm/c", 4, { head_repository: { full_name: "fork/q" } })]), [0, 0], "같은 id 중 하나가 포크");
  assert.deepEqual(await none([eRun(1, 5, "pm/c", 4)], new Set([1])), [0, 0], "전부 fixedIds");
  // 같은 갈래의 워크플로 묶음 둘은 조회 한 번
  const two = [eRun(1, 5, "pm/c", 4), eRun(2, 6, "pm/c", 3)];
  const g2 = fakeGh(closed("pm/c")); assert.deepEqual([...await endedOf(g2, two)].sort(), [1, 2]); assert.equal(g2.calls.filter(isPulls).length, 1);
  // max 1: 가장 최근 실패 갈래만 묻는다
  const mix = [eRun(1, 5, "pm/a", 5), eRun(2, 5, "pm/b", 2)];
  const g3 = fakeGh({ ...closed("pm/a"), ...closed("pm/b") });
  assert.deepEqual([...await endedOf(g3, mix, new Set(), 1)], [2]); assert.equal(g3.calls.filter(isPulls).length, 1);
  assert.equal(failGroups(mix, SINCE())[0].branch, "pm/b");
});

test("끝난 갈래 countRuns는 fixed 우선, 깨진 시각은 실패, 키는 그대로", () => {
  const runs = [eRun(1, 5, "a", 3), eRun(2, 5, "a", 3), eRun(3, 5, "a", 3, { created_at: "nope" }), eRun(4, 5, "a", 3)];
  const c = countRuns(runs, SINCE(), new Set([1]), new Set([1, 2, 3]));
  assert.equal(c.fixed, 1); assert.deepEqual(c.ended, [{ name: "ci", count: 1 }]); assert.deepEqual(c.fails, [{ name: "ci", count: 2 }], "깨진 시각 1 + 아직 실패 1");
  assert.deepEqual(Object.keys(countRuns(runs, SINCE())).sort(), ["fails", "fixed", "patrol"]);
  assert.deepEqual(Object.keys(countRuns(runs, SINCE(), new Set(), new Set())).sort(), ["fails", "fixed", "patrol"]);
  const named = countRuns([eRun(1, 5, "a", 3, { name: "x" }), eRun(2, 5, "a", 3, { name: "y" }), eRun(3, 5, "a", 3, { name: "y" })], SINCE(), new Set(), new Set([1, 2, 3]));
  assert.deepEqual(named.ended, [{ name: "y", count: 2 }, { name: "x", count: 1 }]); assert.deepEqual(named.fails, []);
});

test("끝난 갈래 judgeRepo·reportBody 줄", () => {
  assert.equal(judgeRepo({ repo: "o/q", patrol: 72, ended: [{ name: "canary", count: 2 }] }).items.length, 0);
  const j = judgeRepo({ repo: "o/q", patrol: 72, ended: [{ name: "a", count: 1 }, { name: "b", count: 1 }, { name: "c", count: 1 }, { name: "d", count: 1 }] });
  assert.equal(j.level, "green"); assert.equal(j.items.length, 1); assert.equal(j.items[0].level, "info");
  assert.match(j.items[0].text, /^PR이 이미 합쳐졌거나 닫힌 갈래의 실행 실패 4건 \(a 1, b 1, c 1\) — 끝난 갈래라 '아직 실패'로 세지 않음, 참고만$/);
  const m = judgeRepo({ repo: "o/q", patrol: 72, fails: [{ name: "ci", count: 3 }], ended: [{ name: "canary", count: 13 }] });
  assert.equal(m.level, "yellow"); assert.deepEqual(m.items.map((i) => i.level), ["yellow", "info"]);
  assert.match(m.items[0].text, /아직 다시 성공 못 한 3건/); assert.match(m.items[1].text, /실행 실패 13건 \(canary 13\)/);
  const body = reportBody([m], NOW, { level: "yellow" });
  const NOTE = "실행 실패 중 PR이 그 실패 뒤에 모두 닫힌(합쳐진 것 포함) 갈래의 것은 '아직 실패'로 세지 않고, 3건 이상이면 ℹ️ 줄로만 보여요. 열린 PR이 남았거나 PR 기록을 확인하지 못한 것은 그대로 실패로 세어요.";
  assert.equal(body.split(NOTE).length - 1, 1);
  const lines = body.split("\n"), i = lines.findIndex((l) => l.startsWith("지난 24시간에 일시정지가 있었으면"));
  assert.ok(i > 0); assert.equal(lines[i + 1], NOTE); assert.ok(!NOTE.includes("|"));
});

test("끝난 갈래 실행 실패를 못 읽으면 /pulls를 묻지 않음", async () => {
  const e502 = () => Object.assign(new Error("bad gateway"), { status: 502 });
  const g = fakeGh({ [PATROL_KEY]: patrol72(hAt(1)), "/repos/o/q/actions/runs?status=": e502(), [pullsUrl("pm/c")]: [pr("pm/c", hAt(1))] });
  await checkRepo(g, "o/q", NOW);
  assert.equal(g.calls.filter(isPulls).length, 0);
});

test("새 엔진(orch.yml) 순찰: 옛 파일과 함께 세고, 다른 알림은 그대로", async () => {
  assert.equal(isPatrol({ path: ".github/workflows/orch.yml", event: "repository_dispatch" }), true);
  assert.equal(isPatrol({ path: ".github/workflows/orch.yml", event: "issues" }), false);
  const at = new Date(NOW - 3600_000).toISOString();
  const runs = (file, from, n) => Array.from({ length: n }, (_, i) => ({ id: from + i, path: file, event: "repository_dispatch", created_at: at }));
  const db = {
    "/repos/o/n/issues": [{ number: 5, title: "[알림] x", html_url: "a", labels: [{ name: "orch:alert" }], updated_at: at }],
    "/repos/o/n/actions/workflows/orch.yml/runs?event=repository_dispatch": runs("orch.yml", 1, 35),
    "/repos/o/n/actions/workflows/orchestrator.yml/runs?event=repository_dispatch": runs("orchestrator.yml", 100, 35),
  };
  const r = await checkRepo(fakeGh(db), "o/n", NOW);   // 옮긴 날: 35 + 35. 한쪽만 세면 기준(36)에 못 미친다
  assert.deepEqual(r.items.map((i) => i.text.slice(0, 6)), ["열린 알림:"], JSON.stringify(r.items));
  const after = { "/repos/o/n/actions/workflows/orch.yml/runs?event=repository_dispatch": runs("orch.yml", 1, 72), "/repos/o/n/actions/workflows/orchestrator.yml": Object.assign(new Error("nf"), { status: 404 }) };
  assert.deepEqual((await checkRepo(fakeGh(after), "o/n", NOW)).items, [], "옮긴 뒤: 옛 파일은 404");
});
