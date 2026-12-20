import test from "node:test";
import assert from "node:assert/strict";
import * as C from "./core.mjs";
import { decideUnblock, applyDecision, unblockPrompt, RESUME_MARK, NARROW_RULE, NARROW_AT, pmNoteCount, REDESIGN_RULE, countAutoResumes, MAX_AUTO_RESUMES } from "./pm-unblock.mjs";

const plan = { goal: "g", steps: [{ id: 1, title: "t1", task: "k1", done_when: ["d"] }, { id: 2, title: "t2", task: "k2", done_when: ["d"] }] };
const OWN = { login: "o", id: 7, type: "User" };
const own = (b) => ({ user: OWN, body: b });
const body = (st) => "계획\n\n```json\n" + JSON.stringify(plan) + "\n```\n" + C.stateMarker({ v: 1, ...st });

test("decideUnblock: only blocked runs in auto mode, not final, not twice for the same stop, max 3 auto resumes", () => {
  const issue = { body: body({ status: "blocked", step: 1, reason: "r", updatedAt: "T1" }) };
  assert.equal(decideUnblock({ issue, comments: [], auto: false, codex: true }).skip, true);
  assert.equal(decideUnblock({ issue, comments: [], auto: true, codex: false }).skip, true);
  assert.equal(decideUnblock({ issue, comments: [], auto: true, codex: true }).skip, false);
  // 2.14.0: Codex OFF/limited but Opus ON → Claude takes the PM seat
  assert.equal(decideUnblock({ issue, comments: [], auto: true, codex: false, opus: true }).skip, false);
  assert.equal(decideUnblock({ issue, comments: [], auto: true, codex: false, opus: false }).skip, true);
  // 관문(전체 일시정지·주간 사용량 잠금)이 닫히면 Codex·Claude 어느 쪽도 PM 진단을 돌리지 않음
  const closed = decideUnblock({ issue, comments: [], auto: true, codex: true, opus: true, gate: "전체 일시정지(ORCH_PAUSED) 상태" });
  assert.equal(closed.skip, true);
  assert.match(closed.reason, /관문 닫힘/);
  const claudeThree = Array.from({ length: 3 }, () => own(RESUME_MARK + "\n### 🤖 Claude(Opus) PM 자동 재개"));
  assert.equal(decideUnblock({ issue, comments: claudeThree, owner: "o", auto: true, codex: true }).skip, true);
  assert.equal(decideUnblock({ issue: { body: body({ status: "implementing", step: 1 }) }, comments: [], auto: true, codex: true }).skip, true);
  assert.equal(decideUnblock({ issue: { body: body({ status: "blocked", blockKind: "final", step: 1 }) }, comments: [], auto: true, codex: true }).skip, true);
  assert.equal(decideUnblock({ issue, comments: [own("x <!-- pm-unblock:T1 -->")], owner: "o", auto: true, codex: true }).skip, true);
  const three = Array.from({ length: 3 }, () => own(RESUME_MARK + "\n### 🤖 Codex PM 자동 재개"));
  assert.equal(decideUnblock({ issue, comments: three, owner: "o", auto: true, codex: true }).skip, true);
  assert.equal(decideUnblock({ issue, comments: [own(RESUME_MARK + "\n사람 재개")], owner: "o", auto: true, codex: true }).skip, false);
  // 2.30.0 공개 저장소: 남(소유자·봇이 아닌 사람)이 단 '처리함'·'재개' 표시는 세지 않음 — 남이 PM 진단을 멈출 수 없음
  const stranger = (b) => ({ user: { login: "x", id: 9, type: "User" }, body: b });
  assert.equal(decideUnblock({ issue, comments: [stranger("x <!-- pm-unblock:T1 -->")], owner: "o", auto: true, codex: true }).skip, false);
  assert.equal(decideUnblock({ issue, comments: Array.from({ length: 3 }, () => stranger(RESUME_MARK + "\nPM 자동 재개")), owner: "o", auto: true, codex: true }).skip, false);
  assert.equal(decideUnblock({ issue, comments: [{ user: { login: "o", type: "Bot" }, body: "x <!-- pm-unblock:T1 -->" }], owner: "o", auto: true, codex: true }).skip, false, "소유자 이름을 쓴 봇은 소유자가 아님");
});

test("applyDecision: appends [PM 지시] to existing steps only; human passes through; bad input rejected", () => {
  const r = applyDecision(plan, JSON.stringify({ action: "resume", cause: "c", notes: [{ step: 1, text: "옛 클래스 유지" }, { step: 9, text: "x" }] }));
  assert.equal(r.ok, true);
  assert.equal(r.applied, 1);
  assert.match(r.plan.steps[0].task, /k1 \[PM 지시\] 옛 클래스 유지$/);
  assert.equal(plan.steps[0].task, "k1", "input not mutated");
  assert.equal(applyDecision(plan, JSON.stringify({ action: "human", cause: "파일 필요" })).action, "human");
  assert.equal(applyDecision(plan, JSON.stringify({ action: "resume", notes: [] })).ok, false);
  assert.equal(applyDecision(plan, "nope").ok, false);
  // parsePlan이 채운 model: null(지정 없음)은 형식 오류가 아니다 (#379에서 자동 해제가 막힌 원인)
  const withNull = { ...plan, model: null, steps: plan.steps.map((s) => ({ ...s, model: null })) };
  assert.equal(applyDecision(withNull, JSON.stringify({ action: "resume", cause: "c", notes: [{ step: 1, text: "x" }] })).ok, true);
  assert.match(unblockPrompt({ repo: "o/r", plan, state: { step: 1, reason: "r" }, logs: "", review: "" }), /PM_DECISION\.json/);
});

test("2.93.3 끝없는 반례: 요구를 더하지 말고 범위를 좁히라는 지시, 지시가 쌓였으면 경고", () => {
  const mk = (task) => ({ goal: "g", steps: [{ id: 2, title: "t", task, done_when: ["d"], stop_if: [], paths: [], needs: [] }] });
  const base = unblockPrompt({ repo: "o/r", plan: mk("k"), state: { step: 2, reason: "r" }, logs: "", review: "" });
  assert.ok(base.includes(NARROW_RULE));
  assert.doesNotMatch(base, /이미 \[PM 지시\]가/);
  assert.equal(pmNoteCount("a [PM 지시] b [PM 지시] c"), 2);
  assert.equal(pmNoteCount(undefined), 0);
  const many = unblockPrompt({ repo: "o/r", plan: mk("k [PM 지시] a [PM 지시] b"), state: { step: 2, reason: "r" }, logs: "", review: "" });
  assert.match(many, /Step 2에는 이미 \[PM 지시\]가 2개/);
  assert.match(many, /human/);
  assert.ok(NARROW_AT <= 2, "퀀트 #489는 지시 3개째에도 요구를 더했다");
  // 다른 스텝의 지시는 세지 않는다
  const other = { goal: "g", steps: [{ id: 1, title: "a", task: "[PM 지시] x [PM 지시] y", done_when: ["d"], stop_if: [], paths: [], needs: [] }, { id: 2, title: "b", task: "k", done_when: ["d"], stop_if: [], paths: [], needs: [] }] };
  assert.doesNotMatch(unblockPrompt({ repo: "o/r", plan: other, state: { step: 2, reason: "r" }, logs: "", review: "" }), /이미 \[PM 지시\]가/);
});

test("2.30.0 isTrustedAuthor/trustedOnly: 소유자·Actions 봇·Codex 봇만", () => {
  const cs = [own("a"), { user: C.ACTIONS_BOT, body: "b" }, { user: { login: "x", id: 1, type: "User" }, body: "c" }, { user: { login: "github-actions[bot]", id: 5, type: "Bot" }, body: "d" }, { body: "e" }];
  assert.deepEqual(C.trustedOnly(cs, "o").map((c) => c.body), ["a", "b"]);
  assert.deepEqual(C.trustedOnly(cs, undefined).map((c) => c.body), ["b"], "소유자를 모르면 봇만");
});

test("2.100.6 decideUnblock: 지워진 통합 브랜치('branch' 중단)는 PM이 재개하지 않음", () => {
  const issue = { body: body({ status: "blocked", step: 1, reason: "통합 브랜치 없음", blockKind: "branch", blockedAt: "T1" }) };
  const d = decideUnblock({ issue, comments: [], auto: true, codex: true, opus: true });
  assert.equal(d.skip, true);
  assert.match(d.reason, /통합 브랜치/);
});

test("2.105.0 재설계 요청: 엔진이 '고치기 2번째도 새 반례'로 멈추면 PM 지시는 반례 하나 더가 아니라 방식을 다시 정하게 한다", () => {
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "k", done_when: ["d"], stop_if: [], paths: [], needs: [] }] };
  const re = unblockPrompt({ repo: "o/r", plan, state: { step: 1, reason: `${C.REDESIGN_PREFIX}: Codex 검수 FAIL — 새 지적 1개` }, logs: "", review: "" });
  assert.ok(re.includes(REDESIGN_RULE));
  assert.match(REDESIGN_RULE, /반례 하나를 더 막으라는 지시를 쓰지 않는다/);
  assert.match(REDESIGN_RULE, /더 단순한 방식/);
  assert.match(REDESIGN_RULE, /A→B·B→A/);
  assert.doesNotMatch(unblockPrompt({ repo: "o/r", plan, state: { step: 1, reason: "검증 4회 연속 실패" }, logs: "", review: "" }), /재설계 요청/);
});

test("2.105.0 countAutoResumes: 엔진과 PM이 같은 셈(자동 재개 댓글만)", () => {
  const c = (body) => ({ body });
  assert.equal(countAutoResumes([c(`${RESUME_MARK}\n### 🤖 Codex PM 자동 재개`), c(`${RESUME_MARK}\n사람 판단`), c("PM 자동 재개"), c(`${RESUME_MARK}\nClaude PM 자동 재개`)]), 2);
  assert.equal(countAutoResumes(undefined), 0);
  assert.equal(MAX_AUTO_RESUMES, 3);
});
