import "./test-env.mjs";
// 엔진 2.252.0: 감사한 AI가 같은 대화에서 계획까지 고친다(plan-review publish → plan-revise publish를 한 잡에서).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { planHash, reviewPrompt } from "./plan-review.mjs";
import { auditFixOn, auditFixText, revisePrompt } from "./plan-revise.mjs";
import { stalePlan } from "./reconcile.mjs";

const STEP = { id: 1, title: "제목", task: "버튼을 고친다", done_when: ["npm test 통과"], paths: ["src/a.ts"], needs: [] };
const PLAN = { goal: "목표", steps: [STEP] };
const body = (p) => "설명\n\n```json\n" + JSON.stringify(p, null, 2) + "\n```";
const parsed = (b) => C.parsePlan(b).plan;
const FIX = JSON.stringify({ partial: true, edits: [{ step: 1, field: "task", find: "버튼을 고친다", replace: "버튼을 고치고 시험을 더한다" }] });

/** 가짜 GitHub 하나로 감사 결과 올리기와 이어서 고치기를 실제로 돌린다. */
async function world(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fix-")), db = { issue: { number: 7, state: "open", title: "[plan] 시험", user: { login: "o" }, labels: [], body: body(PLAN) }, comments: [], dispatched: [], labels: [] };
  const server = http.createServer((q, res) => {
    let b = ""; q.on("data", (x) => (b += x)); q.on("end", () => {
      const send = (v, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(code === 204 ? "" : JSON.stringify(v)); };
      const url = q.url.replace(/\?.*/, ""), bot = /ghs/.test(q.headers.authorization ?? "");
      if (/dispatches$/.test(url)) { db.dispatched.push(JSON.parse(b).inputs); return send(null, 204); }
      if (/\/issues\/7\/comments$/.test(url)) {
        if (q.method === "GET") return send(/page=1\b/.test(q.url) || !/page=/.test(q.url) ? db.comments : []);
        if (db.failNote && !bot) return send({ message: "down" }, 503);
        db.comments.push({ id: db.comments.length + 1, created_at: new Date().toISOString(), body: JSON.parse(b).body, user: bot ? { id: 41898282, type: "Bot", login: "github-actions[bot]" } : { id: 1, type: "User", login: "o" } }); return send({});
      }
      if (/\/issues\/7\/labels/.test(url) && q.method === "POST") { db.labels.push(...JSON.parse(b).labels); return send([]); }
      if (/\/issues\/7$/.test(url)) { if (q.method === "PATCH") Object.assign(db.issue, JSON.parse(b)); return send(db.issue); }
      return send(q.method === "GET" ? [] : {});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const hook = path.join(dir, "hook.mjs"), out = path.join(dir, "out");
  fs.writeFileSync(hook, `const real = globalThis.fetch; globalThis.fetch = (u, o) => real(String(u).replace("https://api.github.com", "http://127.0.0.1:${server.address().port}"), o);`);
  fs.mkdirSync(path.join(dir, ".orch"));
  const put = (f, t) => fs.writeFileSync(path.join(dir, ".orch", f), t);
  const run = (file, env) => new Promise((ok) => { fs.writeFileSync(out, ""); execFile(process.execPath, ["--import", hook, fileURLToPath(new URL(`./${file}`, import.meta.url)), "publish"], { cwd: dir, encoding: "utf8",
    env: { ...process.env, RUNNER_TEMP: dir, GITHUB_TOKEN: "ghs", BOT_PAT: "owner", GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out, ISSUE: "7", ORCH_AUTO: "on", ORCH_REDISPATCH_WAIT_MS: "0", ...env } }, (e, so, se) => ok({ code: e?.code ?? 0, log: so + se, next: /^next(?:=|<<.*\n)(\w+)/m.exec(fs.readFileSync(out, "utf8"))?.[1], applied: /^applied(?:=|<<.*\n)(\w+)/m.exec(fs.readFileSync(out, "utf8"))?.[1] })); });
  const audit = (verdict = "REVISE", env = {}, severity = "medium") => {
    put("PLAN_REVIEW.json", JSON.stringify({ verdict, summary: "s", findings: verdict === "OK" ? [] : [{ step: 1, severity, body: "시험이 없음" }] }));
    return run("plan-review.mjs", { ROUND: "1", HASH: planHash(parsed(body(PLAN))), CLAUDE_RAN: "true", REVIEWER: "claude", ...env });
  };
  try { await fn({ db, put, audit, fix: (env = {}) => run("plan-revise.mjs", { REVISE_MODE: "inline", ...env }) }); } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test("2.252.0 [순서] 감사한 AI가 고친 계획을 같은 잡에서 넣고, 마지막 라운드면 바로 시작한다", async () => {
  await world(async ({ db, put, audit, fix }) => {
    put("PLAN_REVISED.json", FIX); put("PLAN_REVISE_NOTES.md", "1. 반영: 시험을 더함");
    const a = await audit();
    assert.equal(a.next, "fix", a.log);
    const r = await fix();
    assert.equal(r.code, 0, r.log);
    assert.equal(parsed(db.issue.body).steps[0].task, "버튼을 고치고 시험을 더한다");
    assert.match(db.comments.at(-1).body, /반영: 시험을 더함/);
    assert.deepEqual(db.labels, ["orch:go"], "작은 계획이고 큰 지적이 없으면 감사 한 번 뒤 시작");
    assert.deepEqual(db.dispatched, [], "따로 고치는 실행을 부르지 않음");
  });
});

test("2.252.0 [순서] 큰 지적이면 고친 뒤 시작하지 않고 다음 감사를 기다린다", async () => {
  await world(async ({ db, put, audit, fix }) => {
    put("PLAN_REVISED.json", FIX); put("PLAN_REVISE_NOTES.md", "1. 반영");
    assert.equal((await audit("REVISE", {}, "high")).next, "fix");
    await fix();
    assert.match(parsed(db.issue.body).steps[0].task, /시험을 더한다/);
    assert.deepEqual(db.labels, []);
    assert.match(db.comments.at(-1).body, /다음 라운드 감사가 자동으로 시작됩니다/);
  });
});

test("2.252.0 [없음]·[경로]·[설정] 고친 것이 없거나 이어서 고칠 수 없는 때는 예전처럼 따로 고친다", async () => {
  await world(async ({ db, put, audit }) => {
    assert.equal((await audit()).next, "revise", "고친 파일이 없음");
    put("PLAN_REVISED.json", "  \n");
    assert.equal((await audit()).next, "revise", "빈 파일");
    put("PLAN_REVISED.json", FIX);
    assert.equal((await audit("REVISE", { ORCH_AUDIT_FIX: "off" })).next, "revise", "스위치 끔");
    assert.equal((await audit("REVISE", { HASH: "0".repeat(16) })).next, "revise", "감사하는 사이 계획이 바뀜");
    assert.equal((await audit("OK")).next, "go", "판정이 OK면 고친 파일이 있어도 넣지 않음");
    assert.equal((await audit("REVISE", { ORCH_AUTO: "off" })).next, "none", "자동 모드 꺼짐");
    db.issue.body = body({ ...PLAN, steps: [{ ...STEP, paths: [".claude/rules.md"] }] });
    assert.equal((await audit("REVISE", { HASH: planHash(parsed(db.issue.body)) })).next, "revise", "AI가 못 본 자동 검사 지적이 붙으면 따로");
  });
});

test("2.252.0 [실패] 고친 곳이 계획과 안 맞거나 목표를 바꾸면 넣지 않고 따로 다시 고치게 부른다", async () => {
  for (const bad of ["{", JSON.stringify({ partial: true, edits: [{ step: 1, field: "task", find: "없는 글", replace: "x" }] }), JSON.stringify({ partial: true, goal: "다른 목표" })]) {
    await world(async ({ db, put, audit, fix }) => {
      put("PLAN_REVISED.json", bad);
      assert.equal((await audit()).next, "fix");
      await fix();
      assert.equal(db.issue.body, body(PLAN), bad);
      assert.deepEqual(db.dispatched, [{ issue: "7", final: "whole" }], bad);
      assert.deepEqual(db.labels, []);
    });
  }
});

test("2.252.0 [되풀이] 이미 넣은 라운드를 또 넣지 않는다", async () => {
  await world(async ({ db, put, audit, fix }) => {
    put("PLAN_REVISED.json", FIX); put("PLAN_REVISE_NOTES.md", "1. 반영");
    await audit("REVISE", {}, "high"); await fix();
    const n = db.comments.length, now = db.issue.body;
    assert.notEqual((await fix()).code, 0, "따로 고치는 실행이 불리고, 그 실행도 '이미 반영함'으로 건너뜀");
    assert.equal(db.comments.length, n); assert.equal(db.issue.body, now);
  });
});

test("2.252.0 [겹침]·[빈 값] 그사이 사람이 고쳤거나 바뀐 것이 없으면 넣지도 시작하지도 않고 따로 고치게 한다", async () => {
  await world(async ({ db, put, audit, fix }) => {
    put("PLAN_REVISED.json", JSON.stringify({ partial: false, ...PLAN, steps: [{ ...STEP, task: "AI가 다시 쓴 글" }] })); put("PLAN_REVISE_NOTES.md", "1. 반영");
    assert.equal((await audit()).next, "fix");
    db.issue.body = body({ ...PLAN, steps: [{ ...STEP, task: "사람이 방금 고친 글" }] });
    const r = await fix();
    assert.notEqual(r.code, 0); assert.match(r.log, /감사한 뒤 계획이 바뀜/);
    assert.equal(parsed(db.issue.body).steps[0].task, "사람이 방금 고친 글"); assert.deepEqual(db.labels, []);
  });
  for (const none of ['{"partial":true}', '{"partial":true,"plain":"버튼 고치기"}']) await world(async ({ db, put, audit, fix }) => {
    put("PLAN_REVISED.json", none);
    await audit("REVISE", {}, "high");
    const r = await fix();
    assert.notEqual(r.code, 0, none); assert.deepEqual(db.labels, [], none); assert.equal(db.issue.body, body(PLAN)); assert.equal(db.comments.length, 1);
  });
});

test("2.252.0 [잘림] 고친 계획은 넣었는데 댓글을 못 달면 실행을 실패로 남기고, 순찰이 그 실패를 보고 사람에게 한 번 알린다", async () => {
  await world(async ({ db, put, audit, fix }) => {
    put("PLAN_REVISED.json", FIX); put("PLAN_REVISE_NOTES.md", "1. 반영");
    assert.equal((await audit()).next, "fix");
    db.failNote = true; const r = await fix(); db.failNote = false;
    assert.deepEqual([r.code, r.applied, db.labels, db.comments.length], [1, "true", [], 1]);
    assert.match(parsed(db.issue.body).steps[0].task, /시험을 더한다/, "계획은 이미 바뀜");
    // 워크플로: 따로 다시 고치지 않고 실행을 실패로
    const wf = fs.readFileSync(new URL("../../.github/workflows/engine-plan-review.yml", import.meta.url), "utf8");
    assert.match(wf, /if: always\(\) && steps\.fix\.outcome == 'failure' && steps\.fix\.outputs\.applied == 'true'\n\s+run: [^\n]*exit 1/);
    // 순찰: 감사를 단 그 실행의 실패만 센다. 고친 본문이 연 감사 실행(건너뜀)이 더 늦게 있어도
    const at = Date.parse(db.comments[0].created_at), t = (min) => new Date(at + min * 60_000).toISOString(), now = at + 40 * 60_000;
    const go = (runs, o = {}) => stalePlan({ auto: true, issue: { ...db.issue, updated_at: t(1) }, owner: "o", autoMark: "<!-- 자동 -->", reviews: [{ round: 1, hash: planHash(PLAN), verdict: "REVISE" }], hash: planHash(parsed(db.issue.body)), roundsLeft: false, reviewAt: t(0), runs, nowMs: now, ...o });
    const cut = { display_title: "plan-review #7", status: "completed", conclusion: "failure", created_at: t(-6), updated_at: t(1) }, skipped = { ...cut, conclusion: "success", created_at: t(1), updated_at: t(2) };
    assert.equal(go([cut, skipped])?.act, "quickCap"); for (const edge of [{ updated_at: t(0) }, { created_at: t(0) }]) assert.equal(go([{ ...cut, ...edge }, skipped])?.act, "quickCap", "딱 그 시각"); assert.match(go([cut, skipped]).reason, /orch:go/); assert.equal(go([cut, skipped], { quickCapNoted: true }), null, "한 번만");
    for (const runs of [[{ ...cut, conclusion: "success" }, skipped], [{ ...skipped, conclusion: "failure" }], [{ ...cut, updated_at: t(-1) }], [{ ...cut, display_title: "plan-review #77" }], []]) assert.equal(go(runs), null, JSON.stringify(runs));
  });
});

test("2.252.0 [경로] 지시: 계획 JSON에 안 보이는 지금 짧은 이름과 단계를 값까지 보여 준다", () => {
  const p = parsed(body(PLAN)), t = auditFixText({ ...p, plain: "버튼 고치기", phase: "3" });
  assert.match(t, /`plain`: "버튼 고치기", `phase`: "3"/); assert.match(auditFixText(p), /`plain`: "", `phase`: ""/);
});

test("2.252.0 [경로] 지시: Claude 감사에만 붙고, 따로 고칠 때와 규칙이 같다", () => {
  const p = parsed(body(PLAN)), fix = auditFixText({ ...p, plain: "" });
  const ask = (reviewer) => reviewPrompt({ plan: p, round: 1, previous: null, reviewer, fix });
  assert.ok(ask("claude").endsWith(fix)); assert.ok(!ask("codex").includes("이어서 고치기"));
  assert.ok(!reviewPrompt({ plan: p, round: 1, previous: null, reviewer: "claude" }).includes("이어서 고치기"));
  const own = revisePrompt({ plan: p, review: { round: 1, findings: [] }, final: true });
  for (const rule of ["같은 종류는 계획 전체에서(2.91.0)", "이미 된 일(2.95.2)", C.PLAN_PLAIN_RULE, "PLAN_REVISE_NOTES.md", '"partial":true', ...C.planSelfCheckBlock()]) for (const t of [fix, own]) assert.ok(t.includes(rule), rule);
  const wf = fs.readFileSync(new URL("../../.github/workflows/engine-plan-review.yml", import.meta.url), "utf8");
  assert.match(wf, /id: fix\n\s+if: always\(\) && steps\.post\.outputs\.next == 'fix'\n\s+continue-on-error: true/);
  assert.match(wf, /next == 'revise' \|\| \(steps\.post\.outputs\.next == 'fix' && steps\.fix\.outcome != 'success' && steps\.fix\.outputs\.applied != 'true'\)/, "넣다 실패하면 예전처럼 따로 고침");
});

test("2.252.0 [설정] 이어서 고치기 스위치: 없으면 켬, off·읽을 수 없는 값은 끔", () => {
  for (const on of [undefined, "", "on", "ON", "1", "true"]) assert.equal(auditFixOn({ ORCH_AUDIT_FIX: on }), true, String(on));
  for (const off of ["off", "0", "x"]) assert.equal(auditFixOn({ ORCH_AUDIT_FIX: off }), false, off);
});
