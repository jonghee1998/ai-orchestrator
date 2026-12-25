import "./test-env.mjs";
// 2.263.0 짧은 길: 스위치, 지금 길로 보낼 일, 감사 건너뛰기, 검수 지시와 물음(asks).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { shortOn, askAnswer } from "./short-path.mjs";
import { PLAN_MARK } from "./prewrite.mjs";
import { decide, reviewComment } from "./plan-review.mjs";

const mk = (o = {}, st = {}) => ({ goal: "카드에 날짜를 보인다", context: "", max_retries: 3, steps: [{ id: 1, title: "날짜 줄", task: "날짜를 한 줄 더한다", done_when: ["테스트 통과"], stop_if: [], paths: ["src/a.mjs"], ...st }], ...o });

test("2.263.0 [설정·빈 값] on일 때만 켬, 비었거나 모르는 값이면 끔", () => {
  for (const v of ["on", " ON ", "1", "true"]) assert.equal(shortOn({ ORCH_SHORT: v }), true, v);
  for (const v of [undefined, "", "off", "0", "maybe"]) assert.equal(shortOn({ ORCH_SHORT: v }), false, String(v));
});

test("2.263.0 [경로·없음] 돈·주문, 자료 지우기, DB 모양, 로그인·권한, 배포, 엔진 파일, 모르거나 넓은 경로, 시안은 지금 길로 간다", () => {
  for (const p of [mk(), mk({ goal: "기록 표를 접는다", context: "로그인한 뒤 보는 화면" }), mk({}, { stop_if: ["데이터를 지워야 하면 멈춘다"] }), mk({}, { paths: ["src/components/a/", "docs/"] })]) assert.equal(C.shortBlocked(p), null, JSON.stringify(p));
  for (const goal of ["매수 주문 크기를 바꾼다", "오래된 시세 자료 지우기", "옛 기록을 지웁니다", "prices 테이블에 컬럼 추가", "DB에 열 더하기", "세션 쿠키 기간 늘리기", "토큰 검사 바꾸기", "회원가입 고치기", "로그인 화면 고치기", "운영 배포 고치기", "delete old rows"]) assert.ok(C.shortBlocked(mk({ goal })), goal);
  for (const task of ["오래된 기록을 지우고 새로 쓴다", "오래된 기록을 지우는 버튼을 넣는다", "30일 지난 행을 모두 없앤다", "사용자 데이터를 제거한다", "prisma.record.deleteMany 를 부른다", "DELETE FROM prices 를 돌린다", "ALTER TABLE prices ADD COLUMN x", "주문 수량 계산을 두 배로 바꾼다"]) assert.ok(C.shortBlocked(mk({}, { task })), task);
  for (const p of ["src/lib/auth/x.ts", "src/app/api/_auth.ts", "src/lib/order.ts", "src/trading/x.ts", "scripts/orch/a.mjs", "supabase/migrations/1.sql", ".", "./", "src/", "src/**", "**"]) assert.ok(C.shortBlocked(mk({}, { paths: [p] })), p);
  for (const p of [mk({ context: "운영 데이터를 삭제한다" }), mk({}, { paths: undefined }), mk({ kind: "mockup" }), mk({ steps: [] }), null]) assert.ok(C.shortBlocked(p), JSON.stringify(p));
});

test("2.263.0 [순서] 켜면 시킨 계획은 AI 감사 없이 바로 넘어가고, 끄거나 위험한 일이거나 엔진이 스스로 찾은 일이면 지금처럼 감사한다", () => {
  const issue = (p, o = {}) => ({ number: 1, state: "open", title: "[plan] x", labels: [], body: "```json\n" + JSON.stringify(p) + "\n```", ...o }), who = (i, env) => decide({ issue: i, comments: [], env, hasCodexKey: false }).reviewer;
  assert.equal(who(issue(mk()), { ORCH_SHORT: "on" }), "mechanical"); assert.equal(who(issue(mk()), {}), "claude"); assert.equal(who(issue(mk({ goal: "주문 취소" })), { ORCH_SHORT: "on" }), "claude");
  assert.equal(who(issue(mk(), { body: `${PLAN_MARK}\n${issue(mk()).body}` }), { ORCH_SHORT: "on" }), "claude");
  // 합칠 수 없는 계획(경로 20개 넘음, 본문이 너무 김)은 처음부터 AI 감사를 받는다
  const wide = (k, task = "한다") => mk({ steps: Array.from({ length: 2 }, (_, i) => ({ ...mk().steps[0], id: i + 1, task, paths: Array.from({ length: k }, (_, j) => `src/s${i}/f${j}.mjs`) })) });
  assert.equal(who(issue(wide(10)), { ORCH_SHORT: "on" }), "mechanical"); for (const p of [wide(11), wide(1, "가".repeat(30_000))]) assert.equal(who(issue(p), { ORCH_SHORT: "on" }), "claude");
  // 자동 검사만 한 라운드는 감사로 세지 않는다: 위험한 일로 고친 계획은 AI 감사를 받는다
  const round = (reviewer) => [{ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, body: reviewComment({ round: 1, hash: "x", reviewer, review: { verdict: "OK", summary: "s", findings: [] }, runUrl: "u" }) }];
  const next = (reviewer) => decide({ issue: issue(mk({ goal: "주문 취소를 고친다" })), comments: round(reviewer), env: { ORCH_SHORT: "on" }, hasCodexKey: false });
  assert.deepEqual([next("mechanical").reviewer, next("mechanical").round, next("claude").skip], ["claude", 2, true]);
});

test("2.263.0 [없음·잘림] 검수 답의 asks만 받아 판정 댓글로 오가고, 짧은 길이 아니면 검수 지시와 답 모양이 그대로다", () => {
  const r = C.parseReviewFile(JSON.stringify({ verdict: "PASS", summary: "s", findings: [], asks: [" 어느 쪽? ", "", null, "b", "c", "d"] })); assert.deepEqual(r.asks, ["어느 쪽?", "b", "c"]);
  for (const asks of [undefined, [], "x", [""]]) assert.ok(!("asks" in C.parseReviewFile(JSON.stringify({ verdict: "PASS", summary: "s", findings: [], asks }))));
  const sha = "a".repeat(40), body = C.claudeReviewComment({ sha, verdict: "PASS", summary: "s", findings: [], asks: r.asks, runUrl: "u" }); assert.deepEqual(C.parseClaudeReview(body).asks, r.asks); assert.match(body, /사용자에게 물을 것\*\*\n- 어느 쪽\?/);
  const long = C.reviewPrompt(mk(), 1, "origin/main"), short = C.reviewPrompt(mk({ short: true }), 1, "origin/main", { said: "답: MK" });
  assert.doesNotMatch(long, /asks|부탁 대조/); assert.match(short, /## 부탁 대조[\s\S]*asks[\s\S]*답: MK/); assert.match(short, /독립 검수자/); assert.equal(C.reviewSchema(mk()), C.REVIEW_SCHEMA); assert.ok(C.reviewSchema({ short: true }).required.includes("asks"));
});

test("2.263.0 [이름] 답은 멈춘 뒤 주인이 직접 쓴 댓글만 본다(다른 사람·엔진 글·멈추기 전 글은 아님)", () => {
  const c = (login, at, body) => ({ user: { login }, created_at: at, body }), o = { owner: "o", since: "2026-12-25T01:00:00Z", logMark: "<!-- L -->" };
  assert.equal(askAnswer([c("o", "2026-12-25T00:59:00Z", "전"), c("x", "2026-12-25T01:01:00Z", "남"), c("o", "2026-12-25T01:01:00Z", "<!-- L --> 엔진"), c("o", "2026-12-25T01:02:00Z", " MK ")], o), "MK"); assert.equal(askAnswer(null, o), "");
});

test("2.263.0 [설정] 워크플로: 시작과 감사가 스위치를 받는다", () => {
  for (const f of ["engine-orchestrator.yml", "engine-plan-review.yml"]) assert.match(fs.readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8"), /ORCH_SHORT: \$\{\{ \(env\.ORCH_GATE_SHORT \|\| vars\.ORCH_SHORT\) \}\}/, f);
});
