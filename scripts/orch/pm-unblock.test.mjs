import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "./core.mjs";
import { decideUnblock, applyDecision, unblockPrompt, RESUME_MARK, NARROW_RULE, NARROW_AT, pmNoteCount, REDESIGN_RULE, countAutoResumes, MAX_AUTO_RESUMES, humanAnswer } from "./pm-unblock.mjs";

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
  assert.equal(decideUnblock({ issue: { ...issue, labels: [{ name: "orch:cancel" }] }, comments: [], auto: true, codex: true }).skip, true, "2.224.0 취소 요청이 붙은 run은 재개하지 않음");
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

test("2.193.0 pmSaysHuman·tellHub: 이번 중단의 '사람 판단 필요' 결론만 참, 허브 건강검진 호출(실패해도 false만), 허브 주소는 엔진을 받아 오는 주소와 같음", async () => {
  const { pmSaysHuman, tellHub, HUB_REPO, unblockTag, HUMAN_MARK, humanReason, HEALTH_EVENT, RESUME_MARK } = await import("./pm-unblock.mjs");
  const at = "2026-12-23T01:33:33.536Z";
  const c = (body, login = "o") => ({ user: { login }, body });
  const ok = `${HUMAN_MARK}\n${unblockTag(at)}\n### 🤖 Codex PM 점검 — 사람 판단 필요\n이유`;
  assert.equal(pmSaysHuman([c(ok)], at, "o"), true);
  assert.equal(pmSaysHuman([c(ok)], "2026-12-22T00:00:00Z", "o"), false, "다른 중단");
  assert.equal(pmSaysHuman([c(ok, "x")], at, "o"), false, "믿을 수 없는 작성자");
  assert.equal(pmSaysHuman([c(`<!-- orch:pm-resume -->\n${unblockTag(at)}\n### PM 자동 재개`)], at, "o"), false, "자동 재개");
  for (const v of [null, undefined, []]) assert.equal(pmSaysHuman(v, at, "o"), false);
  assert.equal(pmSaysHuman([c(ok)], "", "o"), false, "중단 시각 모름");
  const calls = [];
  const mk = (token, repo) => ({ post: async (p, b) => { calls.push([token, repo, p, b]); } });
  assert.equal(await tellHub("t", () => {}, { mk }), true);
  // repository_dispatch(BOT_PAT의 Contents 쓰기) — workflow_dispatch는 Actions 쓰기가 필요한데 BOT_PAT에는 없다(docs/BOT_PAT.md)
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ["t", HUB_REPO, "/dispatches"]);
  assert.equal(calls[0][3].event_type, HEALTH_EVENT);
  assert.equal(await tellHub("", () => {}, { mk }), false);
  assert.equal(calls.length, 1, "토큰 없으면 부르지 않음");
  const logs = [];
  assert.equal(await tellHub("t", (m) => logs.push(m), { mk: () => ({ post: async () => { throw Object.assign(new Error("no"), { status: 403 }); } }) }), false);
  assert.match(logs[0], /실패\(다음 정기 점검이 알림\): 403/);
  const wf = fs.readFileSync(new URL("../../.github/workflows/engine-pm-unblock.yml", import.meta.url), "utf8");
  assert.ok(wf.includes(`https://github.com/${HUB_REPO}.git`));
  const health = fs.readFileSync(new URL("../../.github/workflows/health.yml", import.meta.url), "utf8");
  assert.match(health, new RegExp(`repository_dispatch:\\n\\s+types: \\[${HEALTH_EVENT}\\]`), "허브 건강검진이 그 이름의 repository_dispatch를 받음");
  assert.ok(!/\/actions\/workflows\/health\.yml\/dispatches/.test(fs.readFileSync(new URL("./pm-unblock.mjs", import.meta.url), "utf8")), "Actions 쓰기가 필요한 호출로 돌아가지 않음");
  // humanReason: PM 결론, 또는 PM 자동 재개를 다 써서 사람만 남음(decideUnblock이 댓글 없이 건너뛰는 경우)
  const resume = c(`${RESUME_MARK}\n<!-- pm-unblock:x -->\n### 🤖 Codex PM 자동 재개\n원인`);
  assert.equal(humanReason([c(ok)], at, "o"), "PM이 사람 판단 필요로 결론");
  assert.equal(humanReason([resume, resume, resume], at, "o"), "PM 자동 재개 3번을 다 씀");
  assert.equal(humanReason([resume, resume], at, "o"), null);
  assert.equal(humanReason([resume, resume, c(resume.body, "x")], at, "o"), null, "남이 단 재개 표시는 안 셈");
  // #903 검수: 이번 중단(at)에 대한 자동 재개 댓글이 이미 있으면 재개 진행 중(orch:go 붙인 뒤 시작 전) → 사람 몫 아님. 앞 중단들에서 3번 다 쓴 뒤 새로 멈춘 경우만 사람 몫
  const resumeNow = c(`${RESUME_MARK}\n${unblockTag(at)}\n### 🤖 Codex PM 자동 재개\n원인`);
  assert.equal(humanReason([resume, resume, resumeNow], at, "o"), null, "3번째 재개가 바로 이번 중단 것 — 재개 중");
  assert.equal(humanReason([resume, resume, resume, resumeNow], at, "o"), null, "이번 중단을 재개했으면 앞에서 몇 번 썼든 재개 중");
  assert.equal(humanReason([resume, resume, c(resumeNow.body, "x")], at, "o"), null, "남이 단 이번 중단 재개 표시로는 판단을 바꾸지 않음(2번뿐이라 아직 아님)");
  assert.equal(humanReason([resume, resume, resume, c(resumeNow.body, "x")], at, "o"), "PM 자동 재개 3번을 다 씀", "남이 흉내 낸 이번 중단 재개 댓글로 알림을 숨길 수 없음");
});

test("2.196.0 [되풀이] 자동 재개 3번을 다 쓴 뒤 새로 멈추면 decideUnblock이 human: true(바로 알림), 이번 중단을 막 재개했으면 false, 다른 건너뜀에는 표시 없음", () => {
  const at = "2026-12-23T01:33:33.536Z";
  const issue = { body: body({ status: "blocked", step: 1, reason: "r", blockedAt: at, updatedAt: at }) };
  const r = (tag) => ({ user: OWN, body: `${RESUME_MARK}\n${tag}\n### 🤖 Codex PM 자동 재개\n원인`, created_at: "2026-12-22T00:00:00Z" });
  const used = [r("<!-- pm-unblock:a -->"), r("<!-- pm-unblock:b -->"), r("<!-- pm-unblock:c -->")];
  const go = (comments, extra = {}) => decideUnblock({ issue, comments, owner: "o", auto: true, codex: true, ...extra });
  const d = go(used);
  assert.equal(d.skip, true); assert.equal(d.human, true);
  assert.equal(go([...used, r(`<!-- pm-unblock:${at} -->`)]).human, false, "이번 중단을 막 재개함 — 재개 중");
  assert.equal(go(used.slice(0, 2)).skip, false);
  assert.ok(!go(used, { auto: false }).human, "자동 모드가 꺼져 건너뛴 것은 여기서 부르지 않음");
});

test("2.194.0 [겹침] 이번 중단 뒤 사람·PM 세션이 이미 답했으면 자동 PM은 끼어들지 않음 — 같은 중단에 결정은 하나(퀀트 #595)", () => {
  // 재발 방지: 12-20 퀀트 #595 — PM 세션이 01:48:41에 선택지 ①로 정하고 계획 본문도 고쳤는데, 2초 뒤 자동 PM이 ②로 정해 [PM 지시]를 붙이고 재개했다.
  const at = "2026-12-20T01:47:28.596Z";
  const issue = { body: body({ status: "blocked", step: 1, reason: "r", blockedAt: at, updatedAt: at }) };
  const c = (b, t, user = OWN) => ({ user, body: b, created_at: t });
  const engineBlock = c("<!-- orch:log -->\n⛔ **중단** (Step 1): 사람 결정 필요", "2026-12-20T01:47:29Z");
  const decision = c("PM 결정(2026-12-20): 중단 보고의 선택지 ①", "2026-12-20T01:48:41Z");
  // 엔진 표식 댓글만 있으면 예전처럼 자동 PM이 진단
  assert.equal(decideUnblock({ issue, comments: [engineBlock], owner: "o", auto: true, codex: true }).skip, false);
  // 소유자 계정의 답(PM 세션·사람)이 있으면 건너뜀, 이유에 작성자와 다음 할 일
  const d = decideUnblock({ issue, comments: [engineBlock, decision], owner: "o", auto: true, codex: true });
  assert.equal(d.skip, true);
  assert.match(d.reason, /이미 답이 달림\(o\).*orch:go/);
  // 중단 전에 달린 같은 댓글(앞 중단에 대한 답)은 이번 중단의 답이 아님
  assert.equal(decideUnblock({ issue, comments: [c("PM 결정: 앞 중단", "2026-12-20T01:40:00Z")], owner: "o", auto: true, codex: true }).skip, false);
  // 남(소유자·봇이 아닌 사람)이 단 댓글로는 자동 PM을 멈출 수 없음
  assert.equal(decideUnblock({ issue, comments: [c("내가 정함", "2026-12-20T01:48:41Z", { login: "x", id: 9, type: "User" })], owner: "o", auto: true, codex: true }).skip, false);
  // 엔진이 남기는 표식 댓글(검수·화면·로그)은 답으로 치지 않음
  assert.equal(decideUnblock({ issue, comments: [c("<!-- orch-claude-review:v1 {} -->\n검수", "2026-12-20T01:50:00Z")], owner: "o", auto: true, codex: true }).skip, false);
  // 시각을 모르는 댓글·중단 시각을 모르는 계획은 답으로 치지 않음(예전 동작)
  assert.equal(humanAnswer([{ user: OWN, body: "답" }], at), null);
  assert.equal(humanAnswer([decision], ""), null);
  assert.equal(humanAnswer([decision], at), "o");
  // 날짜가 깨졌거나 아주 먼 날: 깨진 날짜는 답으로 치지 않고, 아주 먼 미래 시각도 숫자로 비교만 함(넘침 없음)
  assert.equal(humanAnswer([{ user: OWN, body: "답", created_at: "not-a-date" }], at), null);
  assert.equal(humanAnswer([decision], "not-a-date"), null);
  assert.equal(humanAnswer([{ user: OWN, body: "답", created_at: "+275760-09-13T00:00:00.000Z" }], at), "o");
  assert.equal(humanAnswer([decision], "+275760-09-13T00:00:00.000Z"), null);
  // 예전 계획(blockedAt 없이 updatedAt만)도 같은 규칙
  const old = { body: body({ status: "blocked", step: 1, reason: "r", updatedAt: at }) };
  assert.equal(decideUnblock({ issue: old, comments: [decision], owner: "o", auto: true, codex: true }).skip, true);
});
