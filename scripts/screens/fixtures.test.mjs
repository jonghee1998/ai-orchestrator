// 2.144.0: 화면 테스트의 가짜 데이터가 엔진 코드(parsePlan·planHash·ideaHash)로 만들어지는지 test 잡에서 늘 본다.
// 엔진 파일만 바뀐 PR은 화면 사진 검사를 건너뛰므로(screens-reads.mjs), 엔진 고침이 가짜 데이터를 깨면 여기서 잡힌다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubFixtures, REPO, REPO2 } from "./fixtures.mjs";
import { parsePlan } from "../orch/core.mjs";
import { planHash } from "../orch/plan-review.mjs";

const get = (fx, p) => fx("GET", new URL(`https://api.github.com${p}`));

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
