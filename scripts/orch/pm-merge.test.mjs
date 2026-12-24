import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { failCount, pmFailNext, SELF_CHECKS, decidePmMerge, HUMAN_ONLY_RE, RECUR_REASON, CONFLICT_REASON, conflictMark, needsNote, pmReviewPrompt, CI_LINE, shouldDisableAutoMerge, disableAutoMerge, preflightWarning, PREFLIGHT_WARN, PM_REVIEW_SWEEP, PM_FAIL_NEXT, pmReviewNext, replacedCandidates, replacedComments, decideWithCarried, reviewPrevious, insteadOf, PM_REVIEW_PROBES, probeNote } from "./pm-merge.mjs";
import * as C from "./core.mjs";
import { CODEX_BOT } from "./core.mjs";

const SHA = "b".repeat(40);
const pr = (o = {}) => ({ number: 5, state: "open", merged: false, draft: false, user: { login: "o" }, head: { sha: SHA, repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, mergeable: true, body: "## 재발 방지\n- 테스트", ...o });
const ok = [{ name: "test", status: "completed", conclusion: "success" }, { name: "screens", status: "completed", conclusion: "success" }];
const codex = (sha, unresolved, status = "completed") => [{ user: CODEX_BOT, created_at: "2026-12-05T00:00:00Z", body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${sha}","has_any_findings":${unresolved},"has_unresolved_findings":${unresolved},"status":"${status}"}} -->` }];
const base = (o = {}) => ({ pr: pr(), owner: "o", labels: ["orch:pm"], files: ["docs/a.md"], checks: ok, comments: codex(SHA, false), ...o });

test("merges a labelled owner PR once CI passes and Codex has no findings on the head", () => {
  assert.deepEqual(decidePmMerge(base()), { action: "merge", reason: "CI 통과 + Codex 지적 없음" });
});

test("waits for CI, Codex, findings, conflicts; Codex OFF needs CI only", () => {
  assert.equal(decidePmMerge(base({ checks: [{ name: "test", status: "in_progress", conclusion: null }] })).reason, "CI 대기");
  assert.match(decidePmMerge(base({ checks: [{ name: "test", status: "completed", conclusion: "failure" }] })).reason, /CI 실패: test/);
  assert.equal(decidePmMerge(base({ comments: codex(SHA, true) })).action, "review", "Codex 지적 → Claude 재판정 요청");
  assert.equal(decidePmMerge(base({ comments: codex(SHA, true), opusOn: false })).reason, "Codex 지적 미해결, Opus OFF");
  assert.equal(decidePmMerge(base({ comments: codex("c".repeat(40), false) })).action, "ask-codex");   // review of an older head does not count
  // 2.150.0: 진행 중은 TIMERS.codexAppWaitMin(15분)까지만 기다린다(그 뒤는 아래 '멈춘 Codex 검수' 테스트) — 진행 중 표식 10분 뒤 시각으로 고정.
  assert.equal(decidePmMerge(base({ comments: codex(SHA, false, "running"), nowMs: Date.parse("2026-12-05T00:10:00Z") })).action, "wait");
  assert.equal(decidePmMerge(base({ pr: pr({ mergeable: false }) })).action, "wait");
  assert.equal(decidePmMerge(base({ comments: [], codexOn: false })).action, "review");   // Codex OFF → Claude 대체 검수
  assert.equal(decidePmMerge(base({ checks: [] })).reason, "CI 기록 없음");
});

test("never merges: no label, not owner, fork, draft, not main, forged Codex comment", () => {
  assert.equal(decidePmMerge(base({ labels: [] })).action, "skip");
  assert.equal(decidePmMerge(base({ pr: pr({ user: { login: "x" } }) })).action, "skip");
  assert.equal(decidePmMerge(base({ pr: pr({ head: { sha: SHA, repo: { full_name: "x/r" } } }) })).action, "skip");
  assert.equal(decidePmMerge(base({ pr: pr({ draft: true }) })).action, "skip");
  assert.equal(decidePmMerge(base({ pr: pr({ base: { ref: "dev", repo: { full_name: "o/r" } } }) })).action, "skip");
  const forged = codex(SHA, false).map((c) => ({ ...c, user: { login: "someone", id: 1, type: "User" } }));
  assert.notEqual(decidePmMerge(base({ comments: forged })).action, "merge");
});

test("human-only changes (production DB migrations, order/trading code) are skipped with a reason", () => {
  for (const f of ["db/migrations/0003_x.sql", "supabase/migrations/2026_x.sql", "quant/kis_client.py", "quant/order/send.py", "lib/orders.ts"]) assert.ok(HUMAN_ONLY_RE.test(f), f);
  for (const f of ["docs/ORCH_MANUAL.md", "scripts/orch/main.mjs", "quant/lab/ranker.py", "app/page.tsx"]) assert.ok(!HUMAN_ONLY_RE.test(f), f);
  const d = decidePmMerge(base({ files: ["docs/a.md", "quant/kis_client.py"] }));
  assert.equal(d.action, "skip");
  assert.match(d.reason, /사람 반영 대상/);
});

const ACT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const limit = [{ user: CODEX_BOT, created_at: "2026-12-05T01:00:00Z", body: "You have reached your Codex usage limits for code reviews." }];
const claude = (sha, verdict) => ({ user: ACT, created_at: "2026-12-05T02:00:00Z", body: C.claudeReviewComment({ sha, verdict, summary: "s", findings: verdict === "FAIL" ? [{ path: "a", line: 1, body: "b" }] : [], runUrl: "u" }) });
test("Codex unavailable (limit/OFF): ask Claude (Opus) once per commit, merge on its PASS", () => {
  assert.equal(decidePmMerge(base({ comments: limit })).action, "review");
  const asked = [...limit, { user: { login: "o", id: 9, type: "User" }, created_at: "2026-12-05T01:30:00Z", body: `<!-- orch-pm-review-req:v1 ${SHA} -->` }];
  const askedAt = Date.parse("2026-12-05T01:30:00Z");
  assert.equal(decidePmMerge(base({ comments: asked, nowMs: askedAt + 10 * 60_000 })).reason, "Claude 검수 진행 중");
  assert.equal(decidePmMerge(base({ comments: asked, nowMs: askedAt + 91 * 60_000 })).action, "review");   // 판정 없이 90분 → 다시 요청
  assert.equal(decidePmMerge(base({ comments: [...asked, claude(SHA, "PASS")] })).action, "merge");
  assert.equal(decidePmMerge(base({ comments: [...asked, claude(SHA, "FAIL")] })).reason, "Claude 대체 검수 지적 미해결");
  assert.equal(decidePmMerge(base({ comments: [...asked, claude("c".repeat(40), "PASS")], nowMs: askedAt })).action, "wait");   // 다른 커밋의 PASS는 무효
  const forged = { ...claude(SHA, "PASS"), user: { login: "someone", id: 2, type: "User" } };
  assert.equal(decidePmMerge(base({ comments: [...asked, forged], nowMs: askedAt })).action, "wait");
  assert.match(decidePmMerge(base({ comments: limit, opusOn: false })).reason, /Opus OFF/);
});

test("Codex findings: Claude (Opus) re-judges them — merge only on a PASS made after the findings", () => {
  const AT = Date.parse("2026-12-05T00:00:00Z");   // Codex 지적 시각
  const cj = (verdict, at) => ({ ...claude(SHA, verdict), created_at: at });
  const req = (at) => ({ user: { login: "o", id: 9, type: "User" }, created_at: at, body: `<!-- orch-pm-review-req:v1 ${SHA} -->` });
  const fail = codex(SHA, true);
  assert.equal(decidePmMerge(base({ comments: [...fail, cj("PASS", "2026-12-05T00:10:00Z")] })).action, "merge");
  assert.match(decidePmMerge(base({ comments: [...fail, cj("PASS", "2026-12-05T00:10:00Z")] })).reason, /오탐/);
  assert.match(decidePmMerge(base({ comments: [...fail, cj("FAIL", "2026-12-05T00:10:00Z")] })).reason, /Codex 지적 유효/);
  // 지적보다 먼저 나온 PASS(대체 검수 등)는 재판정이 아니다 → 새로 요청
  assert.equal(decidePmMerge(base({ comments: [cj("PASS", "2026-12-04T23:00:00Z"), ...fail] })).action, "review");
  // 요청 후 진행 중 / 90분 무판정이면 다시 / 지적 이전 요청은 무시
  assert.equal(decidePmMerge(base({ comments: [...fail, req("2026-12-05T00:05:00Z")], nowMs: AT + 20 * 60_000 })).reason, "Claude 검수 진행 중");
  assert.equal(decidePmMerge(base({ comments: [...fail, req("2026-12-05T00:05:00Z")], nowMs: AT + 100 * 60_000 })).action, "review");
  assert.equal(decidePmMerge(base({ comments: [req("2026-12-04T23:00:00Z"), ...fail], nowMs: AT + 5 * 60_000 })).action, "review");
  // 사람 반영 대상은 재판정과 무관하게 건너뜀
  assert.equal(decidePmMerge(base({ files: ["db/migrations/001.sql"], comments: [...fail, cj("PASS", "2026-12-05T00:10:00Z")] })).action, "skip");
});

test("no Codex review on the head (new commit): ask '@codex review' once, then Claude fallback after 30 minutes", () => {
  const T = Date.parse("2026-12-05T03:00:00Z");
  const ask = { user: { login: "o", id: 9, type: "User" }, created_at: "2026-12-05T03:00:00Z", body: `@codex review\n\n<!-- orch-pm-codex-req:v1 ${SHA} -->` };
  const old = codex("a".repeat(40), false);   // 이전 커밋 검수만 있음
  assert.equal(decidePmMerge(base({ comments: old, nowMs: T })).action, "ask-codex");
  assert.equal(decidePmMerge(base({ comments: [...old, ask], nowMs: T + 10 * 60_000 })).reason, "Codex 검수 대기");
  const late = decidePmMerge(base({ comments: [...old, ask], nowMs: T + 31 * 60_000 }));
  assert.equal(late.action, "review");
  assert.match(late.reason, /no_response/);
  assert.equal(decidePmMerge(base({ comments: [...old, ask, { ...codex(SHA, false)[0], created_at: "2026-12-05T03:20:00Z" }], nowMs: T + 31 * 60_000 })).action, "merge");
});

test("Codex 한도 메모(2.36.0): 메모가 유효하면 @codex를 부르지도 30분 기다리지도 않고 바로 Claude 대체 검수", () => {
  const T = Date.parse("2026-12-12T00:00:00Z");
  const until = "2026-12-12T03:00:00Z";
  const d = decidePmMerge(base({ comments: [], codexLimitedUntil: until, nowMs: T }));
  assert.equal(d.action, "review");
  assert.match(d.reason, /usage_limit/);
  // 메모가 지나면 다시 Codex부터
  assert.equal(decidePmMerge(base({ comments: [], codexLimitedUntil: until, nowMs: Date.parse(until) + 1 })).action, "ask-codex");
  // Codex가 이미 이 커밋에 답했으면 그 판정을 그대로 쓴다(메모는 빈자리만 채움)
  assert.equal(decidePmMerge(base({ codexLimitedUntil: until, nowMs: T })).action, "merge");
  // 메모 없으면 기존대로
  assert.equal(decidePmMerge(base({ comments: [], nowMs: T })).action, "ask-codex");
});

test("2.42.0: 본문에 '재발 방지'가 없으면 반영하지 않고 기다린다 (지침 R7)", () => {
  const ok = { pr: pr(), owner: "o", labels: ["orch:pm"], files: ["a.mjs"], checks: [{ name: "test", status: "completed", conclusion: "success" }], comments: codex(SHA, false) };
  assert.equal(decidePmMerge(ok).action, "merge");
  for (const body of ["", null, "테스트를 넣었어요"]) {
    const d = decidePmMerge({ ...ok, pr: pr({ body }) });
    assert.deepEqual(d, { action: "wait", reason: RECUR_REASON }, String(body));
  }
  assert.equal(decidePmMerge({ ...ok, pr: pr({ body: "재발방지: 변이 검사" }) }).action, "merge", "띄어쓰기 없이 써도 됨");
  // 사람 반영 대상은 여전히 먼저 skip(본문과 상관없이)
  assert.equal(decidePmMerge({ ...ok, pr: pr({ body: "" }), files: ["db/migrations/001.sql"] }).action, "skip");
});

test("2.42.0: main과 충돌하면 기다리고, 커밋마다 한 번만 알린다", () => {
  const d = decidePmMerge({ pr: pr({ mergeable: false }), owner: "o", labels: ["orch:pm"], files: ["a.mjs"], checks: [], comments: [] });
  assert.deepEqual(d, { action: "wait", reason: CONFLICT_REASON });
  const sha2 = "d".repeat(40);
  const noted = [{ body: `${conflictMark(SHA)}\n알림` }];
  assert.equal(needsNote([], conflictMark(SHA)), true);
  assert.equal(needsNote(noted, conflictMark(SHA)), false, "같은 커밋은 한 번만");
  assert.equal(needsNote(noted, conflictMark(sha2)), true, "새 커밋이 또 충돌하면 다시 알림");
  assert.equal(needsNote([{ body: null }], conflictMark(SHA)), true);
});

test("2.53.0: 합치기는 CI가 통과해야만 하니, 프롬프트가 전체 테스트·타입 검사를 다시 돌리라고 하지 않는다", () => {
  // 올리기 전 검사를 안 돌린 PR은 CI가 대기·실패면 검수 요청 자체가 없음
  assert.notEqual(decidePmMerge(base({ checks: [{ name: "test", status: "in_progress" }], comments: [], codexOn: false })).action, "review");
  assert.notEqual(decidePmMerge(base({ checks: [{ name: "test", status: "completed", conclusion: "failure" }], comments: [], codexOn: false })).action, "review");
  assert.equal(decidePmMerge(base({ comments: [], codexOn: false })).action, "review");
  const p = pmReviewPrompt({ number: 5, title: "t", body: "b" });
  assert.ok(p.includes(CI_LINE));
  assert.doesNotMatch(p, /`npm test`|npm run typecheck/, "no full re-run (reviewer's allowedTools has no npm run, so it was denied)");
  assert.match(p, /node --test 파일/);
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-pm-merge.yml", import.meta.url), "utf8");
  const tools = y.match(/--allowedTools "([^"]+)"/)[1];
  assert.doesNotMatch(tools, /Bash\(npm/, "PM 검수자는 npm을 돌리지 않음(전체 테스트는 CI가 봄) — 2.53.0에서 뺀 권한");
  assert.match(tools, /Bash\(node:\*\)/);
});

const PF = `\npm-preflight: ✅ doc-sync 통과 (기준 origin/main, 커밋 ${SHA.slice(0, 7)})`;
const ciNow = (o = {}) => base({ pr: pr({ body: "## 재발 방지\n- 테스트\n" + PF }), checks: [{ name: "lint", status: "completed", conclusion: "success" }, { name: "test", status: "in_progress", conclusion: null }], comments: limit, ...o });

test("2.239.0 [경로]·[되풀이] Codex 없이 하는 Claude 검수는 CI가 도는 동안 한 번만 열고, 합치기는 CI가 통과해야 한다", () => {
  assert.equal(decidePmMerge(ciNow()).action, "review");
  assert.equal(decidePmMerge(ciNow({ comments: [], codexOn: false })).action, "review", "Codex OFF");
  assert.equal(decidePmMerge(ciNow({ comments: [], codexLimitedUntil: "2026-12-06T00:00:00Z", nowMs: Date.parse("2026-12-05T00:00:00Z") })).action, "review", "한도 메모");
  const at = Date.parse("2026-12-05T01:30:00Z"), asked = [...limit, { user: { login: "o", id: 9, type: "User" }, created_at: "2026-12-05T01:30:00Z", body: `<!-- orch-pm-review-req:v1 ${SHA} -->` }];
  assert.deepEqual([decidePmMerge(ciNow({ comments: asked, nowMs: at + 60_000 }))].map((d) => [d.action, d.reason]), [["wait", "Claude 검수 진행 중"]], "두 번 부르지 않음");
  // 판정이 CI보다 먼저 나옴: PASS여도 CI가 끝날 때까지 안 합치고, CI가 실패하면 안 합친다
  const passed = [...asked, claude(SHA, "PASS")];
  assert.deepEqual(decidePmMerge(ciNow({ comments: passed })), { action: "wait", reason: "CI 대기" });
  assert.match(decidePmMerge(ciNow({ comments: passed, checks: [{ name: "test", status: "completed", conclusion: "failure" }] })).reason, /CI 실패/);
  assert.equal(decidePmMerge(ciNow({ comments: passed, checks: ok })).action, "merge");
});

test("2.239.0 [없음]·[경계]·[실패] CI를 기다리는 때: 올리기 전 검사가 없거나 실패, CI 기록 없음·실패, Codex가 볼 수 있음, Codex 지적 재판정", () => {
  for (const body of ["## 재발 방지\n- 테스트", "## 재발 방지\npm-preflight: ❌ 테스트 실패", "## 재발 방지\npm-preflight:", "## 재발 방지\npm-preflight: ✅ x (기준 m, 커밋 ccccccc)", "## 재발 방지\npm-preflight: ✅ x"]) assert.deepEqual(decidePmMerge(ciNow({ pr: pr({ body }) })), { action: "wait", reason: "CI 대기" }, body);
  assert.equal(decidePmMerge(ciNow({ checks: [] })).reason, "CI 기록 없음");
  assert.match(decidePmMerge(ciNow({ checks: [{ name: "test", status: "completed", conclusion: "failure" }] })).reason, /CI 실패/);
  assert.deepEqual(decidePmMerge(ciNow({ checks: [{ name: "screens", status: "completed", conclusion: "failure" }, { name: "test", status: "in_progress", conclusion: null }] })), { action: "wait", reason: "CI 대기" }, "하나가 이미 실패했으면 나머지가 돌고 있어도 안 엶");
  assert.equal(decidePmMerge(ciNow({ checks: [{ name: "engine-canary", status: "completed", conclusion: "failure" }, { name: "test", status: "in_progress", conclusion: null }] })).action, "review", "시험장 검사(SELF_CHECKS) 실패는 세지 않음");
  assert.deepEqual(decidePmMerge(ciNow({ comments: [] })), { action: "wait", reason: "CI 대기" }, "Codex를 쓸 수 있으면 전처럼(PR을 열면 Codex가 스스로 봄)");
  assert.deepEqual(decidePmMerge(ciNow({ comments: codex(SHA, true) })), { action: "wait", reason: "CI 대기" }, "Codex 지적 재판정은 CI 결과를 봐야 함");
  assert.deepEqual(decidePmMerge(ciNow({ comments: codex(SHA, false) })), { action: "wait", reason: "CI 대기" });
  assert.deepEqual(decidePmMerge(ciNow({ opusOn: false })), { action: "wait", reason: "CI 대기" });
  assert.equal(decidePmMerge(ciNow({ labels: [] })).action, "skip");
  // 검수 지시: CI가 도는 중에도 끝난 뒤에도 맞는 말만. Codex OFF·한도면 Codex 지적이 남은 채 CI 도는 중에 열릴 수 있다
  assert.equal(decidePmMerge(ciNow({ comments: codex(SHA, true), codexOn: false })).action, "review");
  assert.equal(decidePmMerge(ciNow({ comments: [...codex(SHA, true), { ...limit[0], created_at: "2026-12-05T03:00:00Z" }] })).action, "review");
  for (const found of [[], [{ path: "a", line: 1, body: "이 변경으로 CI가 실패한다" }]]) {
    const p = pmReviewPrompt({ number: 5, title: "t", body: "b" }, found);
    assert.ok(p.includes(CI_LINE) && !/이미 통과했다/.test(p), JSON.stringify(found));
  }
  assert.match(CI_LINE, /아직 안 끝난 것도, 'CI가 실패한다'는 지적도 FAIL 이유로 세지 않는다/);
});

test("2.93.0: Claude FAIL on an earlier head → a Codex pass on the new head is not enough; Claude must PASS the new head too", () => {
  const OLD = "c".repeat(40);
  const earlier = { ...claude(OLD, "FAIL"), created_at: "2026-12-05T00:30:00Z" };
  const d = decidePmMerge(base({ comments: [earlier, ...codex(SHA, false)] }));
  assert.equal(d.action, "review", "Codex PASS alone no longer merges after a Claude FAIL");
  assert.match(d.reason, /앞 커밋 Claude FAIL/);
  assert.equal(decidePmMerge(base({ comments: [earlier, ...codex(SHA, false)], opusOn: false })).action, "wait");
  const asked = { user: { login: "o", id: 9, type: "User" }, created_at: "2026-12-05T01:30:00Z", body: `<!-- orch-pm-review-req:v1 ${SHA} -->` };
  assert.equal(decidePmMerge(base({ comments: [earlier, ...codex(SHA, false), asked], nowMs: Date.parse("2026-12-05T01:40:00Z") })).reason, "Claude 검수 진행 중");
  assert.equal(decidePmMerge(base({ comments: [earlier, ...codex(SHA, false), claude(SHA, "PASS")] })).action, "merge", "Claude PASS on the new head → merge");
  assert.equal(decidePmMerge(base({ comments: [earlier, ...codex(SHA, false), claude(SHA, "FAIL")] })).action, "wait");
  // The latest Claude verdict on earlier heads counts: a later PASS on an earlier head clears an older FAIL.
  const OLDER = "d".repeat(40);
  const older = { ...claude(OLDER, "FAIL"), created_at: "2026-12-05T00:10:00Z" };
  const passLater = { ...claude(OLD, "PASS"), created_at: "2026-12-05T00:40:00Z" };
  assert.equal(decidePmMerge(base({ comments: [older, passLater, ...codex(SHA, false)] })).action, "merge");
  // A forged FAIL (not from Actions) changes nothing.
  assert.equal(decidePmMerge(base({ comments: [{ ...earlier, user: { login: "x", id: 3, type: "User" } }, ...codex(SHA, false)] })).action, "merge");
});

test("2.93.0: the Claude re-check prompt carries the earlier FAIL findings (it checks its own finding)", () => {
  const p = pmReviewPrompt({ number: 5, title: "t", body: "b" }, [], [{ sha: "ccccccc", path: "src/a.mjs", line: 3, body: "경계값 누락" }]);
  assert.match(p, /지난 검수 지적/);
  assert.match(p, /src\/a\.mjs:3.*경계값 누락/);
  assert.match(p, new RegExp(C.REVIEW_MEMORY.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(pmReviewPrompt({ number: 5, title: "t", body: "b" }), /지난 검수 지적/);
});

test("2.93.0: GitHub auto-merge on a PM PR whose review has not passed is turned off (PM PRs #574·#569 merged before any review)", async () => {
  const on = pr({ auto_merge: { merge_method: "squash" }, node_id: "PR_x" });
  assert.equal(shouldDisableAutoMerge(on, ["orch:pm"], { action: "ask-codex" }), true);
  assert.equal(shouldDisableAutoMerge(on, ["orch:pm"], { action: "wait" }), true);
  assert.equal(shouldDisableAutoMerge(on, ["orch:pm"], { action: "review" }), true);
  assert.equal(shouldDisableAutoMerge(on, ["orch:pm"], { action: "merge" }), false, "review passed: the engine merges it now");
  assert.equal(shouldDisableAutoMerge(pr({ auto_merge: null }), ["orch:pm"], { action: "wait" }), false);
  assert.equal(shouldDisableAutoMerge(on, [], { action: "skip" }), false, "only orch:pm PRs");
  const calls = [], logs = [];
  const rw = { graphql: async (q, v) => { calls.push(["gql", q, v]); return {}; }, post: async (p, b) => { calls.push(["post", p, b.body]); return {}; } };
  await disableAutoMerge(rw, on, [], (l) => logs.push(l));
  assert.match(calls[0][1], /disablePullRequestAutoMerge/);
  assert.deepEqual(calls[0][2], { id: "PR_x" });
  assert.equal(calls[1][1], "/issues/5/comments");
  assert.match(calls[1][2], /자동 병합/);
  assert.match(logs.join("\n"), /auto-merge/);
  // A second patrol (auto-merge somehow back on) turns it off again but does not comment twice.
  const before = calls.length;
  await disableAutoMerge(rw, on, [{ body: calls[1][2] }], () => {});
  assert.equal(calls.length, before + 1);
  // Failure is logged, never thrown.
  await disableAutoMerge({ graphql: async () => { throw new Error("denied"); }, post: async () => {} }, on, [], (l) => logs.push(l));
  assert.match(logs.at(-1), /failed/);
});

test("2.106.0 pm-preflight 줄이 없는 orch:pm PR은 경고만(반영 판단은 그대로)", () => {
  const noLine = pr({ body: "## 재발 방지\n- 테스트" });
  assert.equal(preflightWarning(noLine, ["orch:pm"]), PREFLIGHT_WARN);
  assert.match(PREFLIGHT_WARN, /<허브 클론>\/scripts\/orch\/pm-preflight\.mjs/, "프로젝트 저장소엔 scripts/orch가 없으니 허브 클론 경로로 돌리는 법을 알려 줌(Codex #693)");
  assert.equal(decidePmMerge(base({ pr: noLine })).action, "merge", "경고일 뿐 반영은 막지 않음");
  const withLine = pr({ body: "## 재발 방지\n- 테스트\n\npm-preflight: ✅ doc-sync 통과 · 패치노트 2.106.0 > 2.104.11 (기준 origin/main, 커밋 abc1234)" });
  assert.equal(preflightWarning(withLine, ["orch:pm"]), null);
  assert.equal(preflightWarning(noLine, []), null, "orch:pm 아닌 PR은 안 봄");
  assert.equal(preflightWarning(pr({ draft: true, body: "" }), ["orch:pm"]), null, "초안은 안 봄");
  // pm-merge 실행이 경고 댓글을 PR마다 한 번 남긴다(표시로 중복 방지)
  const src = fs.readFileSync(new URL("./pm-merge.mjs", import.meta.url), "utf8");
  assert.match(src, /needsNote\(comments, PREFLIGHT_MARK\)/);
});

// 2.119.0 재발 방지: 12-19 허브 #711 — GitHub 연결 장애(19:56~20:12) 뒤 Codex 앱이 PR 알림을 못 받아 요약 글조차 없는데
// @codex review를 부르고 30분을 그냥 기다렸다. Codex 글이 하나도 없으면 10분 뒤 Claude 대체 검수(검수를 건너뛰지 않음).
test("2.119.0 Codex 앱이 이 PR에 글을 한 번도 안 남겼으면 10분 뒤 Claude 대체 검수, 한 번이라도 남겼으면 지금처럼 30분", () => {
  const T = Date.parse("2026-12-05T03:00:00Z");
  const ask = { user: { login: "o", id: 9, type: "User" }, created_at: "2026-12-05T03:00:00Z", body: `@codex review\n\n<!-- orch-pm-codex-req:v1 ${SHA} -->` };
  assert.equal(decidePmMerge(base({ comments: [ask], nowMs: T + 9 * 60_000 })).reason, "Codex 검수 대기", "10분 전에는 기다림");
  const silent = decidePmMerge(base({ comments: [ask], nowMs: T + 10 * 60_000 }));
  assert.equal(silent.action, "review");
  assert.match(silent.reason, /no_sign/);
  // 이전 커밋을 검수한 Codex 글이 있으면(알림은 받는 PR) 30분 기다림 그대로
  const old = codex("a".repeat(40), false);
  assert.equal(decidePmMerge(base({ comments: [...old, ask], nowMs: T + 12 * 60_000 })).reason, "Codex 검수 대기");
  // 사람이 codex 흉내 이름으로 쓴 글은 Codex 글로 세지 않음
  const fake = { user: { login: "chatgpt-codex-connector", id: 1, type: "User" }, created_at: "2026-12-05T02:00:00Z", body: "hi" };
  assert.match(decidePmMerge(base({ comments: [fake, ask], nowMs: T + 10 * 60_000 })).reason, /no_sign/);
  // 10분 뒤 Codex 판정이 오면 그것으로 반영
  assert.equal(decidePmMerge(base({ comments: [ask, { ...codex(SHA, false)[0], created_at: "2026-12-05T03:11:00Z" }], nowMs: T + 12 * 60_000 })).action, "merge");
});

test("2.144.1: 미리 시험 검사(engine-canary)가 진행 중·실패여도 PM PR 합치기를 막지 않음", async () => {
  for (const c of [{ status: "in_progress", conclusion: null }, { status: "completed", conclusion: "failure", completed_at: "2026-12-20T00:00:00Z" }]) {
    const d = decidePmMerge(base({ checks: [{ name: "test", status: "completed", conclusion: "success" }, { name: "engine-canary", ...c }] }));
    assert.equal(d.action, "merge", JSON.stringify(c));
  }
  assert.ok(SELF_CHECKS.includes("engine-canary"));
  const fs = await import("node:fs");
  const y = fs.readFileSync(new URL("../../.github/workflows/canary.yml", import.meta.url), "utf8");
  assert.match(y, /^    name: engine-canary\b/m, "canary.yml 잡 이름과 SELF_CHECKS가 같음");
});

// 재발 방지: 12-23 허브 #914 — CI와 시험장이 다 통과했는데 대체 검수가 5시간 한도에 걸려 ERROR 하나를 남기고 'PM 확인 필요'로 영영 멈춤.
test("2.196.0 [실패·되풀이] 판정을 못 남긴 Claude 검수를 스스로 다시 부름: 한도면 풀린 뒤, 다른 오류는 바로·1시간·5시간 뒤 세 번까지, 요청 뒤에는 기다림", () => {
  const T0 = Date.parse("2026-12-23T05:43:18Z"), LIFT = "2026-12-23T06:10:00.000Z";
  const at = (min) => new Date(T0 + min * 60_000).toISOString();
  const err = (min, limitUntil = null, user = { login: "github-actions[bot]", id: 41898282, type: "Bot" }, sha = SHA) => ({ user, created_at: at(min), body: C.claudeReviewComment({ sha, verdict: "ERROR", summary: "x", findings: [], runUrl: "u", limitUntil }) });
  const req = (min) => ({ user: { login: "o" }, created_at: at(min), body: `<!-- orch-pm-review-req:v1 ${SHA} -->` });
  const go = (comments, nowMin, o = {}) => decidePmMerge(base({ comments, codexOn: false, nowMs: T0 + nowMin * 60_000, ...o }));
  const lim = [req(-3), err(0, LIFT)];
  assert.match(go(lim, 5).reason, /Claude 사용량 한도\(~.*풀리면 다시 검수/);
  assert.equal(go(lim, 5).action, "wait");
  assert.equal(go(lim, 27).action, "wait", "딱 풀린 시각에는 아직(1분 여유)");
  const again = go(lim, 28);
  assert.equal(again.action, "review"); assert.match(again.reason, /한도가 풀린 뒤 다시 요청/);
  assert.equal(go([...lim, req(28)], 40).reason, "Claude 검수 진행 중", "한 번 부르면 결과를 기다림");
  assert.equal(go([...lim, req(28), err(30, at(300)), req(301), err(303, at(600))], 602).action, "review", "한도에 여러 번 걸려도 풀릴 때마다 다시");
  // 한도가 아닌 오류
  assert.equal(go([req(-3), err(0)], 1).action, "review");
  const two = [req(-3), err(0), req(1), err(4)];
  assert.match(go(two, 63).reason, /2번 실패 — 60분 뒤/);
  assert.equal(go(two, 64).action, "review", "딱 60분");
  const three = [...two, req(64), err(70)];
  assert.equal(go(three, 369).action, "wait"); assert.equal(go(three, 370).action, "review");
  assert.match(go([...three, req(370), err(375)], 9999).reason, /4번 실패 — PM 확인 필요/);
  const junk = [0, 1, 2, 3].map((m) => err(m, m % 2 ? "깨진 시각" : "2099-01-01T00:00:00Z"));
  assert.match(go(junk, 9999).reason, /PM 확인 필요/, "말이 안 되는 시각은 한도로 치지 않음 — 끝없이 다시 부르지 않음");
  assert.match(go([req(-3), err(0)], 1, { opusOn: false }).reason, /Opus OFF/);
  // 남이 흉내 낸 ERROR·다른 커밋의 ERROR는 세지 않음
  assert.equal(go([err(0, null, { login: "x", id: 1, type: "User" }), err(0, null, undefined, "c".repeat(40))], 1).action, "review");
  // Codex 지적 → 재판정이 한도에 걸린 경우도 같은 길, 지적보다 앞선 ERROR는 세지 않음
  const cx = codex(SHA, true).map((c) => ({ ...c, created_at: at(-10) }));
  const re = (comments, nowMin) => decidePmMerge(base({ comments: [...cx, ...comments], nowMs: T0 + nowMin * 60_000 }));
  assert.match(re([err(-20), err(-15), req(-3), err(0, LIFT)], 5).reason, /재판정: Claude 사용량 한도/);
  assert.equal(re([err(-20), err(-15), req(-3), err(0, LIFT)], 28).action, "review");
});

test("2.196.0 [없음] review-publish: 한도로 끊긴 기록이면 풀리는 시각을 표식과 글에 남기고, 기록이 없거나 판정이 있으면 안 남김", async () => {
  const until = "2026-12-23T06:10:00.000Z";
  const body = C.claudeReviewComment({ sha: SHA, verdict: "ERROR", summary: "s", findings: [], runUrl: "u", limitUntil: until });
  assert.equal(C.parseClaudeReview(body).limitUntil, until);
  assert.match(body, /Claude 사용량 한도: .*풀리면 자동으로 다시 검수/);
  assert.ok(!("limitUntil" in C.parseClaudeReview(C.claudeReviewComment({ sha: SHA, verdict: "PASS", summary: "s", findings: [], runUrl: "u" }))));
  const src = fs.readFileSync(new URL("./pm-merge.mjs", import.meta.url), "utf8");
  assert.match(src, /verdict === "ERROR"\) \{ try \{ limited = limitUntil\(/);
  const yml = fs.readFileSync(new URL("../../.github/workflows/engine-pm-merge.yml", import.meta.url), "utf8");
  assert.match(yml, /tokens\.mjs" pm-merge "\$RUNNER_TEMP\/claude-execution-output\.json"/, "검수 기록 파일 이름이 그대로");
});

// 12-22~23: PM PR 지적 90건 중 27건을 첫 검수가 놓쳤다(스텝 검수는 55건 중 4건). 스텝 지시에 있는 규칙이 PM PR 지시에 없었다.
test("2.199.0 [되풀이] PM PR 검수 지시: 첫 검수부터 끝 파일까지 모두 적게, 수정 회차는 지난 지적과 고친 곳부터 보되 놓친 문제도 FAIL", () => {
  const pr = { number: 5, title: "t", body: "b" };
  const first = pmReviewPrompt(pr), again = pmReviewPrompt(pr, [], [{ sha: "ccccccc", path: "a.mjs", line: 1, body: "x" }]);
  for (const p of [first, again]) for (const r of [C.REVIEW_ALL, PM_REVIEW_SWEEP]) assert.ok(p.includes(r));
  assert.ok(!first.includes("수정 회차 순서"));
  assert.ok(again.includes(pmReviewNext("ccccccc")) && again.includes("git diff ccccccc..HEAD"));
  assert.match(pmReviewNext("x"), /앞 검수가 놓친 실제 문제를 찾으면 그것도 FAIL/);
  assert.ok(!again.includes(C.REVIEW_CONVERGE), "스텝용 '좁게' 규칙은 PM PR에 안 씀(기준을 낮추지 않음)");
});

// #918 첫 검수가 파일을 끝까지 보고도 6개를 놓쳤다(찾은 문제의 옆자리 3, 같은 번호 두 번 1, 함께 쓰는 글의 충돌 1, 이름과 다른 테스트 1).
test("2.202.0 [되풀이] PM PR 검수 지시: 함수마다 넣어 본 것을 적고 찾은 문제의 옆자리도 해 보게 — 첫 검수와 수정 회차 모두, 끝 파일 규칙 바로 뒤", () => {
  const pr = { number: 5, title: "t", body: "b" };
  for (const p of [pmReviewPrompt(pr), pmReviewPrompt(pr, [{ path: "a", line: 1, body: "x" }], [{ sha: "ccccccc", path: "a.mjs", line: 1, body: "x" }])]) {
    assert.ok(p.includes(`${PM_REVIEW_SWEEP}\n\n${PM_REVIEW_PROBES}\n\n`));
    const shape = JSON.parse(/^\{"verdict".*$/m.exec(p)[0].replace('"PASS"|"FAIL"', '"PASS"'));
    assert.equal(probeNote(JSON.stringify(shape)), "함수별 확인 1곳.", "결과 틀에 적은 probes 모양을 엔진이 그대로 읽음");
  }
  for (const w of [/띄어쓰기뿐인 글/, /같은 번호 두 번/, /그 조건이 쓰지 않는 값/, /쓰는 곳을 모두 찾아/, /단언이 정말로 확인/, /반대쪽 조건/]) assert.match(PM_REVIEW_PROBES, w);
});

test("2.202.0 [빈 값·없음·겹침] probeNote: 같은 곳은 한 번만 세고, 표가 없거나 넣어 본 것이 비었거나 못 읽는 파일이면 '표 없음'이라고 적음", () => {
  const n = (probes) => probeNote(JSON.stringify({ verdict: "PASS", summary: "s", findings: [], probes }));
  assert.equal(n([{ at: "a:f", tried: ["빈 글 → null"] }, { at: " a:f ", tried: ["x"] }, { at: "b:g", tried: ["y"] }]), "함수별 확인 2곳.");
  assert.equal(probeNote('```json\n{"verdict":"PASS","probes":[{"at":"a","tried":["x"]}]}\n```'), "함수별 확인 1곳.", "코드 블록으로 감싼 판정");
  for (const v of [undefined, null, [], {}, "a", [null], [{ at: "a" }], [{ at: "a", tried: [] }], [{ at: "a", tried: ["", " ", null] }], [{ at: " ", tried: ["x"] }], [{ tried: ["x"] }]]) assert.equal(n(v), "⚠️ 함수별 확인 표 없음.", JSON.stringify(v));
  for (const t of ["", "깨짐", null, undefined, "null", "[]"]) assert.equal(probeNote(t), "⚠️ 함수별 확인 표 없음.");
});

test("2.199.0 [잘림] PM PR 본문 뒤쪽의 경우 표까지 검수자가 받음", () => {
  assert.ok(pmReviewPrompt({ number: 5, title: "t", body: `${"가".repeat(7000)}| [빈 값] 끝 줄 |` }).includes("[빈 값] 끝 줄"));
  const cut = pmReviewPrompt({ number: 5, title: "t", body: "나".repeat(9500) });
  assert.match(cut, /본문이 길어 여기서 잘림/);
  assert.doesNotMatch(pmReviewPrompt({ number: 5, title: "t", body: "나".repeat(9000) }), /여기서 잘림/);
});

const NOW = Date.parse("2026-12-23T00:00:00Z"), ago = (h) => new Date(NOW - h * 3600_000).toISOString();
const old = (number, ref, o = {}) => ({ number, head: { ref }, merged_at: null, closed_at: ago(1), labels: [{ name: "orch:pm" }], ...o });
test("2.199.0 [순서·경계·빈 값] 이어받은 PR 고르기: 하루 안에 합치지 않고 닫은 PM PR만, '#번호 대신'이나 끝 한두 자리만 다른 갈래면 확실", () => {
  const pr = { number: 884, body: "#883 대신 올림. 계기: #878, #88은 무관, owner/other#877 대신", head: { ref: "time/resume-188b" } };
  const got = replacedCandidates(pr, [old(883, "x/other"), old(881, "time/none"), old(878, "s"), old(877, "o"), old(880, "a", { merged_at: ago(1) }), old(879, "b", { closed_at: ago(25) }), old(876, "orch/run-1", { labels: [] }), old(900, "time/resume-9"), null], NOW);
  assert.deepEqual(got, [{ number: 883, sure: true }, { number: 881, sure: false }, { number: 878, sure: false }, { number: 877, sure: false }]);
  const ref = (a, b) => replacedCandidates({ number: 9, head: { ref: a } }, [old(8, b)], NOW)[0].sure;
  assert.deepEqual([ref("time/x3", "time/x2"), ref("time/x2", "time/x"), ref("struct/changes-dir2", "struct/changes-dir"), ref("pm-1223", "pm-1222"), ref("", "")], [true, true, true, false, false]);
  for (const v of [[], null, undefined]) assert.deepEqual(replacedCandidates(pr, v, NOW), []);
  const many = replacedCandidates({ number: 950, body: "#905 대신" }, [old(905, "q"), ...Array.from({ length: 30 }, (_, i) => old(910 + i, "q"))], NOW);
  assert.deepEqual([many.length, many[0].number, many[1].number], [31, 905, 939], "확실한 것 먼저, 나머지도 빠뜨리지 않음");
});

const BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const failed = (body) => ({ user: BOT, created_at: ago(2), body: C.claudeReviewComment({ sha: "a".repeat(40), verdict: "FAIL", summary: "s", findings: [{ path: "p.mjs", line: 1, body }], runUrl: "u" }) });
const roOf = (comments, closed) => ({ get: async () => closed, all: async (p) => { const c = comments[Number(/issues\/(\d+)/.exec(p)[1])]; if (!c) throw new Error("502"); return c; } });
test("2.199.0 [실패·없음] 닫고 새로 연 PR: 앞 PR의 FAIL 지적을 검수에 넘기고, 남이 쓴 번호·그냥 언급·읽기 실패는 무시하고 검수는 그대로", async () => {
  const user = (login, body) => ({ user: { login, type: "User" }, body });
  const ro = roOf({ 12: [failed("앞 지적"), user("own", "고쳐서 #14로 다시 올렸습니다")], 11: [failed("무관"), user("stranger", "#14로 다시 올렸습니다")], 10: [failed("언급"), user("own", "#14 참고, #142로 옮김")] }, [old(13, "z"), old(12, "y"), old(11, "x"), old(10, "w")]);
  const got = await replacedComments(ro, { number: 14, body: "", head: { ref: "new" } }, "own", NOW);
  assert.deepEqual(C.previousFailFindings(got, "b".repeat(40)).map((f) => f.body), ["앞 지적"]);
  assert.deepEqual(await replacedComments({ get: async () => { throw new Error("x"); } }, { number: 14 }, "own", NOW), []);
  const src = fs.readFileSync(new URL("./pm-merge.mjs", import.meta.url), "utf8");
  assert.match(src, /const previous = reviewPrevious\(own, await replacedComments\(ro, pr, /, "검수 준비가 실제로 넘김");
  assert.match(src, /let d = await decideWithCarried\(ro, /, "합치기 판정이 실제로 씀");
  assert.match(src, /next: verdict === "FAIL" \? pmFailNext\(failCount\(past, env\.SHA\)\) : ""/, "검수 결과 댓글에 실제로 붙음");
});

test("2.199.0 [순서] 새로 열어서 Claude 재확인을 건너뛰지 못함: Codex가 통과시켜도 앞 PR에 Claude FAIL이 있으면 이 커밋을 다시 봄", async () => {
  const args = { ...base({ nowMs: NOW }) };
  args.pr = { ...args.pr, number: 14, body: `${args.pr.body}\n#12 대신` };
  assert.equal(decidePmMerge(args).action, "merge", "앞 PR이 없으면 지금처럼 합침");
  const closed = [old(12, "y")];
  const d = await decideWithCarried(roOf({ 12: [failed("앞 지적")] }, closed), args);
  assert.equal(d.action, "review");
  assert.equal((await decideWithCarried(roOf({ 12: [] }, closed), args)).action, "merge");
  const pass = { user: BOT, created_at: "2026-12-22T23:30:00Z", body: C.claudeReviewComment({ sha: args.pr.head.sha, verdict: "PASS", summary: "s", runUrl: "u" }) };
  assert.equal((await decideWithCarried(roOf({ 12: [failed("앞 지적")] }, closed), { ...args, comments: [...args.comments, pass] })).action, "merge", "다시 보고 통과하면 합침");
  let reads = 0;
  await decideWithCarried({ get: async () => { reads++; return []; } }, { ...args, comments: [] });
  assert.equal(reads, 0, "합칠 차례가 아니면 더 읽지 않음");
});

// #917 첫 검수: 새로 연 PR에서 Claude 재확인을 건너뛰는 길 셋(같은 커밋·읽기 실패·잘린 목록).
const replacing = (over = {}) => { const args = base({ nowMs: NOW }); return { ...args, pr: { ...args.pr, number: 14, body: `${args.pr.body}\n#12 대신`, ...over } }; };
const failOf = (sha, body = "앞 지적") => ({ user: BOT, created_at: ago(2), body: C.claudeReviewComment({ sha, verdict: "FAIL", summary: "s", findings: [{ path: "p.mjs", line: 1, body }], runUrl: "u" }) });
test("2.199.0 [되풀이] 고치지 않고 같은 커밋으로 새로 열어도 앞 PR의 FAIL을 세고, 검수 지시에도 넘김", async () => {
  const args = replacing(), head = args.pr.head.sha;
  assert.equal((await decideWithCarried(roOf({ 12: [failOf(head)] }, [old(12, "y")]), args)).action, "review");
  assert.deepEqual(reviewPrevious([], [failOf(head)], head).map((f) => f.body), ["앞 지적"]);
  const own = failOf("c".repeat(40), "이 PR 지적");
  assert.deepEqual(reviewPrevious([own, failOf(head, "이 커밋 지적")], [failOf(head), failOf("d".repeat(40), "이 PR 지적")], head).map((f) => f.body), ["이 PR 지적", "앞 지적"], "이 PR 것 먼저, 같은 글은 한 번, 이 PR의 지금 커밋 판정은 뺌");
  const lots = { user: BOT, created_at: ago(1), body: C.claudeReviewComment({ sha: "e".repeat(40), verdict: "FAIL", summary: "s", findings: Array.from({ length: 12 }, (_, i) => ({ path: "q", line: 1, body: `이 PR ${i}` })), runUrl: "u" }) };
  assert.ok(reviewPrevious([lots], [failOf(head)], head).some((f) => f.body === "앞 지적"), "이 PR 지적이 많아도 앞 PR 지적이 밀려나지 않음");
});

test("2.199.0 [실패] 합치기 직전에 닫힌 PR 목록·앞 PR·앞 PR 댓글을 못 읽으면 합치지 않고 기다림, Claude가 이 커밋을 통과시켰으면 더 읽지 않음", async () => {
  const args = replacing(), boom = async () => { throw Object.assign(new Error("x"), { status: 502 }); };
  const wait = async (ro) => { const d = await decideWithCarried(ro, args); assert.equal(d.action, "wait"); assert.match(d.reason, /못 읽음\(502\)/); };
  await wait({ get: boom, all: async () => [] });
  await wait({ get: async () => [old(12, "y")], all: boom });
  await wait({ get: async (p) => (p.startsWith("/pulls?") ? [] : boom()), all: async () => [] });
  const pass = { user: BOT, created_at: "2026-12-22T23:30:00Z", body: C.claudeReviewComment({ sha: args.pr.head.sha, verdict: "PASS", summary: "s", runUrl: "u" }) };
  assert.equal((await decideWithCarried({ get: boom, all: boom }, { ...args, comments: [...args.comments, pass] })).action, "merge");
});

test("2.199.0 [잘림] 하루에 닫힌 PR이 한 쪽을 넘거나 앞 PR이 목록에 없어도 앞 PR의 FAIL을 찾음, 하루가 지난 쪽에서 멈춤", async () => {
  const row = (n, h) => ({ ...old(n, "q"), updated_at: ago(h), labels: [] });
  const full = (h) => Array.from({ length: 100 }, (_, i) => row(100 + i, h));
  const args = replacing({ number: 900, body: `${replacing().pr.body.replace(/#12 대신/, "")}`, head: { ...replacing().pr.head, ref: "struct/a2" } });
  const paged = (pages, log = []) => ({ log, get: async (p) => { log.push(p); return pages[Number(/page=(\d+)$/.exec(p)[1]) - 1]; }, all: async (p) => (p.includes("/700/") ? [failOf("a".repeat(40))] : []) });
  const two = paged([full(1), [{ ...old(700, "struct/a"), updated_at: ago(3) }]]);
  assert.equal((await decideWithCarried(two, args)).action, "review", "둘째 쪽의 앞 PR");
  const stop = paged([full(30)]);
  assert.equal((await decideWithCarried(stop, args)).action, "merge"); assert.equal(stop.log.length, 1, "하루가 지났으면 더 안 읽음");
  const direct = { get: async (p) => (p === "/pulls/12" ? old(12, "y", { closed_at: ago(80) }) : []), all: async () => [failOf("a".repeat(40))] };
  assert.equal((await decideWithCarried(direct, replacing())).action, "review", "본문에 적은 앞 PR은 언제 닫았든 직접 읽음");
  assert.equal((await decideWithCarried({ get: async (p) => (p === "/pulls/12" ? null : []) }, replacing())).action, "merge", "그 번호가 PR이 아니면(404) 없음");
});

test("2.199.0 [순서] 이어받은 PR이 또 다른 PR을 이어받았으면 그 앞 PR의 FAIL까지 따라감", async () => {
  const closed = [old(12, "y", { body: "#11 대신" }), old(11, "z", { body: "#12 대신" }), old(10, "w")];
  assert.equal((await decideWithCarried(roOf({ 12: [], 11: [failOf("a".repeat(40))], 10: [failOf("a".repeat(40), "무관")] }, closed), replacing())).action, "review");
  assert.equal((await decideWithCarried(roOf({ 12: [], 11: [], 10: [failOf("a".repeat(40), "무관")] }, closed), replacing())).action, "merge", "이어받지 않은 PR은 세지 않음");
});

// #917 두 번째 검수: 앞 PR이 둘 이상일 때.
test("2.199.0 [겹침·순서] 앞 PR 둘 중 하나만 FAIL이면 다른 앞 PR의 PASS가 앞이든 뒤든 가리지 않고, 같은 앞 PR에서 뒤에 PASS가 나왔어도 이 커밋을 다시 봄", async () => {
  const at = (h, verdict) => ({ user: BOT, created_at: ago(h), body: C.claudeReviewComment({ sha: "a".repeat(40), verdict, summary: "s", findings: verdict === "FAIL" ? [{ path: "p", line: 1, body: "b" }] : [], runUrl: "u" }) });
  const args = replacing({ body: `${replacing().pr.body}, #11 대신` }), closed = [old(12, "y"), old(11, "z")];
  const act = async (c12, c11) => (await decideWithCarried(roOf({ 12: c12, 11: c11 }, closed), args)).action;
  assert.equal(await act([at(2, "PASS")], [at(5, "FAIL")]), "review");
  assert.equal(await act([at(5, "PASS")], [at(2, "FAIL")]), "review");
  assert.equal(await act([], [at(5, "FAIL"), at(2, "PASS")]), "review");
  assert.equal(await act([at(5, "PASS")], [at(2, "PASS")]), "merge");
  const stranger = { ...at(2, "FAIL"), user: { login: "x", type: "User" } };
  assert.equal(await act([], [stranger]), "merge", "남이 흉내 낸 판정은 세지 않음");
});

test("2.199.0 [경계·잘림] 앞 번호를 나열하거나 범위로 적어도 모두 이어받은 것으로 읽고, 그냥 언급·다른 저장소·다른 줄·뒤 번호는 뺌", async () => {
  const read = (body, number = 900) => insteadOf({ number, body });
  for (const t of ["#11, #12 대신", "#11·#12 대신", "#11 #12 대신", "#11과 #12를 대신", "#11번, #12번 대신", "PR #11 및 PR #12 대신", "#11 PR과 #12 PR을 대신 올림", "#11 / #12대신"]) assert.deepEqual(read(`x\n${t}`), [11, 12], t);
  assert.deepEqual(read("#877~#884 대신"), [877, 878, 879, 880, 881, 882, 883, 884]);
  assert.deepEqual(read("#884 대신. #877 – #879, #881 대신"), [877, 878, 879, 881, 884]);
  assert.deepEqual(read("#1~#500 대신"), [1, 500], "너무 넓은 범위는 양 끝만");
  assert.deepEqual(read("계기: #878\n#883 대신"), [883]);
  assert.deepEqual(read("#878은 무관, o/r#877 대신, o/r#5, #12 대신, #950 대신"), [12]);
  assert.deepEqual(read("#11, 다른 말 #12 대신"), [12]);
  for (const v of ["", null, undefined, "대신", "#대신", `#1${" ".repeat(60000)}`]) assert.deepEqual(read(v), []);
  assert.deepEqual(read("o/r#5, #12 대신, #11 대신"), [11, 12]); assert.deepEqual(read("#13과 o/r#12 대신"), []);
  const t = Date.now();
  assert.deepEqual(read("#1, ".repeat(15000) + "끝"), []); assert.deepEqual(read("#1, ".repeat(15000) + "#2 대신"), [1, 2]);
  assert.ok(Date.now() - t < 2000, "긴 나열에서도 되짚기가 폭발하지 않음");
  const d = await decideWithCarried(roOf({ 12: [], 11: [failOf("a".repeat(40))] }, [old(12, "y"), old(11, "z")]), replacing({ body: replacing().pr.body.replace("#12 대신", "#11·#12 대신") }));
  assert.equal(d.action, "review");
});

test("2.215.0 [되풀이] 세 번째 되돌아오면 범위부터 줄이라고 안내 — 같은 커밋·PASS·남이 쓴 표시는 안 셈", () => {
  const sha = (x) => x.repeat(40);
  const c = (x, verdict, user = BOT) => ({ user, body: C.claudeReviewComment({ sha: sha(x), verdict, summary: "s", findings: [], runUrl: "u" }) });
  const n = (list) => failCount(list, sha("f"));
  assert.equal(n([]), 1); assert.equal(n(null), 1, "앞 기록 없음·못 읽음");
  assert.equal(n([c("a", "FAIL")]), 2);
  assert.equal(n([c("a", "FAIL"), c("b", "FAIL")]), 3);
  assert.equal(n([c("a", "FAIL"), c("a", "FAIL"), c("f", "FAIL")]), 2, "같은 커밋은 한 번, 지금 커밋도 한 번");
  assert.equal(n([c("a", "PASS"), c("b", "ERROR"), c("d", "FAIL", { login: "someone", type: "User" })]), 1);
  assert.equal(pmFailNext(2), PM_FAIL_NEXT);
  for (const k of [3, 7]) {
    const body = C.claudeReviewComment({ sha: sha("f"), verdict: "FAIL", summary: "s", findings: [{ path: "p", line: 1, body: "b" }], runUrl: "u", next: pmFailNext(k) });
    assert.match(body, new RegExp(`${k}번 되돌아왔습니다\\. 고치기 전에 범위부터`)); assert.match(body, /검수 기준은 그대로/); assert.ok(body.includes(PM_FAIL_NEXT));
    assert.equal(C.parseClaudeReview(body).verdict, "FAIL"); assert.equal(C.parseClaudeReview(body).findings.length, 1);
  }
});

test("2.199.0 [경로] 검수 FAIL 댓글에 '같은 PR에서 고치기' 안내가 붙어도 판정 표시는 그대로 읽힘", () => {
  const body = C.claudeReviewComment({ sha: "a".repeat(40), verdict: "FAIL", summary: "s", findings: [{ path: "p", line: 1, body: "b" }], runUrl: "u", next: PM_FAIL_NEXT });
  assert.ok(body.includes(PM_FAIL_NEXT));
  assert.equal(C.parseClaudeReview(body).findings.length, 1);
  assert.ok(!C.claudeReviewComment({ sha: "a".repeat(40), verdict: "PASS", runUrl: "u" }).includes("**다음**"));
});

test("2.219.0 [실패·되풀이] mergeNow: GitHub이 거절하면 커밋마다 한 번만 PR에 적고, 그사이 새 커밋·일시 오류는 적지 않고 다음에 다시", async () => {
  const { mergeNow, mergeRefusedMark } = await import("./pm-merge.mjs"), pr = { number: 7, title: "t", head: { sha: "a".repeat(40) } };
  const run = async (status, comments = [], noteFails = false, live = { merged: false }, why = "At least 1 \\\"approving\\\" review is required. @o <!-- x -->", extra = {}) => { const sent = []; const rw = { get: async () => { if (!live) throw new Error("502"); return live; }, put: async () => { if (status) throw Object.assign(new Error(`PUT /x -> ${status}: {"message":"${why}","documentation_url":"https://x"}`), { status, ...extra }); }, post: async (p, b) => { if (noteFails) throw new Error("503"); sent.push(b.body); } }; return [await mergeNow(rw, pr, comments, "🏁 반영"), sent]; };
  const [ok, notes] = await run(0); assert.equal(ok, true); assert.match(notes[0], /🏁 반영/);
  for (const st of [403, 405, 422]) { const [r, n] = await run(st); assert.equal(r, false); assert.equal(n.length, 1); assert.ok(n[0].startsWith(mergeRefusedMark(pr.head.sha))); assert.ok(n[0].includes(`(${st} — At least 1 approving review is required. o -- x --)`), n[0]); }
  for (const st of [409, 500, 503]) assert.deepEqual(await run(st), [false, []], String(st));
  assert.deepEqual(await run(405, [{ body: mergeRefusedMark(pr.head.sha) }]), [false, []], "같은 커밋은 한 번"); assert.equal((await run(405, [{ body: mergeRefusedMark("b".repeat(40)) }]))[1].length, 1);
  assert.deepEqual(await run(0, [], true), [true, []], "합친 뒤 글만 실패하면 합친 것");
  assert.ok((await run(405, [], false, undefined, "Repository rule violations found\\n\\nRequired check \\u0022test\\u0022 is\\texpected.\\n"))[1][0].includes("(405 — Repository rule violations found Required check test is expected.)"), "줄바꿈·\\u 글자");
  for (const why of ["Merge already in progress", "Base branch was modified. Review and try the merge again."]) assert.deepEqual(await run(405, [], false, undefined, why), [false, []], why);
  const pend = async (min, why = '4 of 4 required status checks are expected.') => { pr.updated_at = min == null ? undefined : new Date(Date.now() - min * 60_000).toISOString(); try { return (await run(405, [], false, undefined, why))[1].length; } finally { delete pr.updated_at; } };
  assert.deepEqual([await pend(1), await pend(29), await pend(31), await pend(null)], [0, 0, 1, 1], "필수 검사가 아직이면 30분까지 기다림"); assert.equal(await pend(1, 'Repository rule violations found\\n\\nRequired status check \\"test\\" is expected.'), 0);
  assert.deepEqual(await run(403, [], false, undefined, "You have exceeded a secondary rate limit", { rateLimited: true }), [false, []], "사용량 제한");
  for (const st of [405, 502]) assert.deepEqual(await run(st, [], false, { merged: true }), [true, []], "실제로는 합쳐졌으면 거절이 아님"); assert.deepEqual(await run(405, [], false, null), [false, []], "다시 못 읽으면 적지 않음");
});
