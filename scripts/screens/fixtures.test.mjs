// 2.144.0: 화면 테스트의 가짜 데이터가 엔진 코드(parsePlan·planHash·ideaHash)로 만들어지는지 test 잡에서 늘 본다.
// 엔진 파일만 바뀐 PR은 화면 사진 검사를 건너뛰므로(screens-reads.mjs), 엔진 고침이 가짜 데이터를 깨면 여기서 잡힌다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubFixtures, blockedRunIssues, REPO, REPO2 } from "./fixtures.mjs";
import { parsePlan, readState, pmWaiting } from "../orch/core.mjs";
import { planHash } from "../orch/plan-review.mjs";

const get = (fx, p) => fx("GET", new URL(`https://api.github.com${p}`));

test("REPO2 plan-next 실행: in_progress 1개(id 901), queued 0개, 901 jobs 에 'Codex pre-analysis' in_progress", () => {
  const fx = githubFixtures(new Date("2026-12-20T00:00:00Z"));
  const inProgress = get(fx, `/repos/${REPO2}/actions/runs?status=in_progress&per_page=100`);
  assert.equal(inProgress.status, 200);
  assert.equal(inProgress.body.total_count, 1);
  assert.equal(inProgress.body.workflow_runs.length, 1);
  const run = inProgress.body.workflow_runs[0];
  assert.equal(run.id, 901);
  assert.equal(run.path, ".github/workflows/plan-next.yml");
  assert.equal(run.status, "in_progress");
  assert.equal(run.html_url, `https://github.com/${REPO2}/actions/runs/901`);
  assert.equal(get(fx, `/repos/${REPO2}/actions/runs?status=queued&per_page=100`).body.workflow_runs.length, 0);
  assert.equal(get(fx, `/repos/${REPO}/actions/runs?status=in_progress&per_page=100`).body.workflow_runs.length, 0, "기준 저장소는 그대로 없음");
  const jobs = get(fx, `/repos/${REPO2}/actions/runs/901/jobs?per_page=100`).body.jobs;
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, "in_progress");
  const step = (n) => jobs[0].steps.find((s) => s.name === n);
  assert.equal(step("Should we write a plan now?").status, "completed");
  assert.equal(step("Codex pre-analysis").status, "in_progress");
});

test("fixtures: blockedRunIssues의 #14는 엔진이 PM 대기로, #15는 아니라고 읽는다", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  const [a, b] = blockedRunIssues(now);
  assert.deepEqual([a.number, b.number], [14, 15]);
  for (const i of [a, b]) {
    const p = parsePlan(i.body);
    assert.ok(p.ok, p.error);
    const st = readState(i.body, i.number);
    assert.equal(st.status, "blocked");
    assert.equal(st.step, 1);
    assert.deepEqual(st.passed, {});
    assert.equal(st.reason, "시험용 멈춤 이유");
    assert.equal(Date.parse(st.blockedAt), now.getTime() - 10 * 60_000);
    assert.equal(Date.parse(st.updatedAt), now.getTime() - 10 * 60_000);
  }
  assert.equal(Date.parse(readState(a.body, 14).pmWaitUntil), now.getTime() + 2 * 3600_000);
  assert.equal(pmWaiting(readState(a.body, 14), now.getTime()), true);
  assert.equal(readState(b.body, 15).pmWaitUntil, undefined);
  assert.equal(pmWaiting(readState(b.body, 15), now.getTime()), false);
  // 기본 가짜 데이터에는 들어 있지 않다(다른 화면의 개수 검사가 달라짐)
  const open = get(githubFixtures(now), `/repos/${REPO}/issues?labels=orch%3Arun`).body;
  assert.ok(!open.some((i) => i.number === 14 || i.number === 15));
});

test("fixtures: run.mjs는 #14·#15를 검사하고 덮어쓰기를 finally에서 비운다", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./run.mjs", import.meta.url), "utf8");
  assert.ok(src.includes("checkBlockedRuns(page)"));
  assert.ok(src.includes('"orch-run-orch-screens-14"'), "run.mjs에 orch-run-orch-screens-14가 글자 그대로 없음");
  assert.ok(src.includes('"orch-run-orch-screens-15"'), "run.mjs에 orch-run-orch-screens-15가 글자 그대로 없음");
  assert.match(src, /for \(const n of \[14, 15\]\)|card\(14\)[\s\S]*card\(15\)/);
  assert.match(src, /runOverrides\.set\(REPO, blockedRunIssues\(.*\)\);[\s\S]*?\} finally \{\s*runOverrides\.clear\(\);\s*await refreshOrchCache\(pg\);/);
});

test("2.144.0: 가짜 데이터가 엔진 코드로 만들어지고 승인 대기 계획 표시가 실제 계획 hash와 같음", () => {
  const fx = githubFixtures(new Date("2026-12-20T00:00:00Z"));
  const open = get(fx, `/repos/${REPO}/issues?state=open&per_page=100`);
  assert.equal(open.status, 200);
  const pending = open.body.find((i) => i.number === 13);
  assert.ok(pending, "승인 대기 계획 #13");
  const parsed = parsePlan(pending.body);
  assert.ok(parsed.ok, parsed.error);
  const comments = get(fx, `/repos/${REPO}/issues/13/comments`).body;
  const m = /orch-plan-review:v1 (\{.*\}) -->/.exec(comments[0].body);
  assert.ok(m, "감사 표시");
  assert.equal(JSON.parse(m[1]).hash, planHash(parsed.plan), "표시 hash = 실제 planHash(화면이 '낡음'으로 보지 않음)");
  // 실행 중·끝난 계획 본문도 엔진이 읽을 수 있어야 화면이 단계를 그림
  for (const label of ["orch:run", "orch:done"]) for (const i of get(fx, `/repos/${REPO}/issues?labels=${label}`).body) assert.ok(parsePlan(i.body).ok, `#${i.number}`);
  for (const i of get(fx, `/repos/${REPO2}/issues?labels=orch:run`).body) assert.ok(parsePlan(i.body).ok, `${REPO2} #${i.number}`);
});
