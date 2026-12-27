// 2.144.0: 화면 테스트의 가짜 데이터가 새 엔진의 카드 모양인지 test 잡에서 늘 본다.
// 엔진 파일만 바뀐 PR은 화면 사진 검사를 건너뛰므로(screens-reads.mjs), 엔진 고침이 가짜 데이터를 깨면 여기서 잡힌다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubFixtures, waitingCards, REPO, REPO2 } from "./fixtures.mjs";

const get = (fx, p) => fx("GET", new URL(`https://api.github.com${p}`));

test("REPO2: 진행·대기 중인 실행이 없고, 실행 단계(jobs)를 읽는 자료도 없다", () => {
  const fx = githubFixtures(new Date("2026-12-20T00:00:00Z"));
  for (const repo of [REPO, REPO2]) for (const status of ["in_progress", "queued"])
    assert.equal(get(fx, `/repos/${repo}/actions/runs?status=${status}&per_page=100`).body.workflow_runs.length, 0, `${repo} ${status}`);
  assert.equal(get(fx, `/repos/${REPO2}/actions/runs/901/jobs?per_page=100`), null);
});

test("fixtures: 기다리는 카드는 기본 응답에 없고, 카드 상태는 모두 소유자가 단 엔진 댓글에서 온다", () => {
  const now = new Date("2026-12-26T00:00:00Z"), { issues, comments } = waitingCards(now);
  assert.deepEqual(issues.map((i) => i.number), [14, 15, 16]);
  const state = (list) => JSON.parse(/<!-- orch-card (\{.*\}) -->/.exec(list.find((c) => c.body.startsWith("<!-- orch-card ")).body)[1]);
  assert.ok(state(comments[14]).until > now.getTime(), "시각은 지금에 맞춰 옮겨짐");
  const fx = githubFixtures(now);
  for (const q of ["state=open&per_page=100", "labels=orch%3Adone&state=closed", "state=all"])
    for (const i of get(fx, `/repos/${REPO}/issues?${q}`).body) assert.ok(![14, 15, 16].includes(i.number), `${q} #${i.number}`);
  for (const [repo, numbers] of [[REPO, [13, 11, 12]], [REPO2, [31, 32, 33]]]) {
    const open = get(fx, `/repos/${repo}/issues?state=open&per_page=100`).body;
    assert.deepEqual(open.map((i) => i.number), numbers);
    for (const i of open.filter((x) => x.labels.length)) {
      const list = get(fx, `/repos/${repo}/issues/${i.number}/comments`).body;
      assert.ok(list.every((c) => c.user.login === "example") && state(list).phase, `#${i.number}`);
    }
  }
});
