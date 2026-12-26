// 2.144.0: 화면 테스트의 가짜 데이터가 새 엔진의 카드 모양인지 test 잡에서 늘 본다.
// 엔진 파일만 바뀐 PR은 화면 사진 검사를 건너뛰므로(screens-reads.mjs), 엔진 고침이 가짜 데이터를 깨면 여기서 잡힌다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubFixtures, waitingCards, REPO, REPO2 } from "./fixtures.mjs";

const get = (fx, p) => fx("GET", new URL(`https://api.github.com${p}`));

test("REPO2 idea-review 실행: in_progress 1개(id 901), queued 0개, 901 jobs 에 'Codex opinion' in_progress", () => {
  const fx = githubFixtures(new Date("2026-12-20T00:00:00Z"));
  const inProgress = get(fx, `/repos/${REPO2}/actions/runs?status=in_progress&per_page=100`);
  assert.equal(inProgress.status, 200);
  assert.equal(inProgress.body.total_count, 1);
  assert.equal(inProgress.body.workflow_runs.length, 1);
  const run = inProgress.body.workflow_runs[0];
  assert.equal(run.id, 901);
  assert.equal(run.path, ".github/workflows/idea-review.yml");
  assert.equal(run.status, "in_progress");
  assert.equal(run.html_url, `https://github.com/${REPO2}/actions/runs/901`);
  assert.equal(get(fx, `/repos/${REPO2}/actions/runs?status=queued&per_page=100`).body.workflow_runs.length, 0);
  assert.equal(get(fx, `/repos/${REPO}/actions/runs?status=in_progress&per_page=100`).body.workflow_runs.length, 0, "기준 저장소는 그대로 없음");
  const jobs = get(fx, `/repos/${REPO2}/actions/runs/901/jobs?per_page=100`).body.jobs;
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, "in_progress");
  const step = (n) => jobs[0].steps.find((s) => s.name === n);
  assert.equal(step("Codex login lock").status, "completed");
  assert.equal(step("Codex opinion").status, "in_progress");
});

const state = (c) => JSON.parse(/^<!-- orch-card (\{.*\}) -->$/.exec(c.body)[1]);

test("fixtures: 기다리는 카드 #14는 한도, #15는 답을 기다리고 기본 응답에는 없다", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  const { issues, comments } = waitingCards(now);
  assert.deepEqual(issues.map((i) => i.number), [14, 15]);
  assert.ok(state(comments[14][0]).until > now.getTime());
  assert.equal(state(comments[15][0]).phase, "ask");
  const fx = githubFixtures(now);
  for (const q of ["state=open&per_page=100", "labels=orch%3Adone&state=closed", "state=all"])
    for (const i of get(fx, `/repos/${REPO}/issues?${q}`).body) assert.ok(i.number !== 14 && i.number !== 15, `${q} #${i.number}`);
});

test("fixtures: 작업은 모두 카드이고, 하는 중인 카드에는 소유자의 상태 댓글이 하나씩 있다", () => {
  const fx = githubFixtures(new Date("2026-12-20T00:00:00Z"));
  for (const [repo, numbers] of [[REPO, [13, 11, 12]], [REPO2, [31, 32, 33]]]) {
    const open = get(fx, `/repos/${repo}/issues?state=open&per_page=100`).body;
    assert.deepEqual(open.map((i) => i.number), numbers);
    for (const i of open) {
      assert.match(i.body, /^### 지금 → 바뀐 뒤$/m);
      const c = get(fx, `/repos/${repo}/issues/${i.number}/comments`).body;
      if (i.labels.length) assert.ok(c.length === 1 && c[0].user.login === "example" && state(c[0]).phase, `#${i.number}`);
      else assert.deepEqual(c, [], "승인 대기 카드에는 상태가 없음");
    }
  }
});
