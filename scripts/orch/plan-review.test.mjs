import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import { test } from "node:test";
import assert from "node:assert/strict";
import * as C from "./core.mjs";
import { decide, parseReview, previousReviews, reviewComment, reviewPrompt, planHash, roundCap, autoNext, MAX_ROUNDS } from "./plan-review.mjs";

const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["npm test 통과"] }] };
const H = planHash(C.parsePlan("```json\n" + JSON.stringify(plan) + "\n```").plan);
const body = (p = plan) => "설명\n\n```json\n" + JSON.stringify(p) + "\n```";
const BOT = { id: 41898282, type: "Bot", login: "github-actions[bot]" };
const issue = (extra = {}) => ({ number: 7, body: body(), labels: [], ...extra });
const posted = (round, hash, verdict = "REVISE", user = BOT) => ({ user, body: reviewComment({ round, hash, reviewer: "codex", review: { verdict, summary: "s", findings: [{ step: 1, severity: "high", body: "b" }] }, runUrl: "u" }) });

test("decide: first round goes to Codex when on and logged in, else Opus", () => {
  const d = decide({ issue: issue(), comments: [], env: {}, hasCodexKey: true });
  assert.equal(d.skip, false); assert.equal(d.round, 1); assert.equal(d.reviewer, "codex"); assert.equal(d.hash, H);
  assert.equal(decide({ issue: issue(), comments: [], env: { ORCH_CODEX: "off" }, hasCodexKey: true }).reviewer, "claude");
  assert.equal(decide({ issue: issue(), comments: [], env: {}, hasCodexKey: false }).reviewer, "claude");
  assert.match(decide({ issue: issue(), comments: [], env: { ORCH_CODEX: "off", ORCH_OPUS: "off" }, hasCodexKey: true }).reason, /감사할 모델이 없음/);
  assert.match(decide({ issue: issue(), comments: [], env: { ORCH_PAUSED: "on" }, hasCodexKey: true }).reason, /일시정지/);
});

test("decide: stops once approved, when unchanged, after 3 rounds; bad JSON is reported", () => {
  for (const l of ["orch:go", "orch:run", "orch:done"]) assert.equal(decide({ issue: issue({ labels: [{ name: l }] }), comments: [], env: {}, hasCodexKey: true }).skip, true);
  const h = H;
  assert.match(decide({ issue: issue(), comments: [posted(1, h)], env: {}, hasCodexKey: true }).reason, /이미 감사/);
  const d2 = decide({ issue: issue(), comments: [posted(1, "old")], env: {}, hasCodexKey: true });
  assert.equal(d2.round, 2); assert.equal(d2.previous.findings[0].body, "b");
  const full = Array.from({ length: MAX_ROUNDS }, (_, i) => posted(i + 1, `h${i}`));
  assert.match(decide({ issue: issue(), comments: full, env: {}, hasCodexKey: true }).reason, /3라운드/);
  assert.match(decide({ issue: issue({ body: "```json\n{bad\n```" }), comments: [], env: {}, hasCodexKey: true }).reason, /형식 오류/);
});

test("previousReviews: only the Actions bot counts (a person cannot fake a round)", () => {
  const person = { id: 1, type: "User", login: "someone" };
  assert.equal(previousReviews([posted(1, "x", "OK", person)]).length, 0);
  assert.equal(previousReviews([posted(2, "b"), posted(1, "a")])[0].round, 1);
});

test("parseReview: strict shape; REVISE needs a blocking finding; fenced JSON accepted", () => {
  assert.deepEqual(parseReview('{"verdict":"OK","summary":"fine","findings":[]}'), { verdict: "OK", summary: "fine", findings: [] });
  assert.equal(parseReview('{"verdict":"REVISE","summary":"","findings":[{"step":1,"severity":"low","body":"nit"}]}'), null);
  assert.equal(parseReview("You've hit your usage limit."), null);
  assert.equal(parseReview('```json\n{"verdict":"REVISE","summary":"s","findings":[{"step":null,"severity":"high","body":"x"}]}\n```').findings[0].step, null);
});

test("reviewPrompt / comment: Claude path writes a file (no unused planner·architect agents, 2.20.0); marker survives '-->' in findings", () => {
  assert.match(reviewPrompt({ plan, round: 1, previous: null, reviewer: "claude" }), /\.orch\/PLAN_REVIEW\.json/);
  assert.doesNotMatch(reviewPrompt({ plan, round: 1, previous: null, reviewer: "claude" }), /planner|architect/);
  assert.doesNotMatch(reviewPrompt({ plan, round: 1, previous: null, reviewer: "codex" }), /PLAN_REVIEW\.json/);
  const c = reviewComment({ round: 1, hash: "h", reviewer: "claude", review: { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "high", body: "a --> b" }] }, runUrl: "u" });
  assert.equal(previousReviews([{ user: BOT, body: c }])[0].findings[0].body, "a --> b");
  assert.match(c, /Claude Opus \(Codex 대신\): ✏️ 수정 필요/);
  assert.match(reviewComment({ round: 2, hash: "h", reviewer: "codex", review: null, runUrl: "u", note: "Codex 실행 실패" }), /⚠️ 감사 실패[\s\S]*Codex 실행 실패/);
});

test("S6 (2.15.0): a plan of 1~2 steps with no high finding is audited once; high findings or 3+ steps keep 3 rounds", () => {
  const two = { goal: "g", steps: [1, 2].map((id) => ({ id, title: "t", task: "x", done_when: ["npm test 통과"] })) };
  const three = { goal: "g", steps: [1, 2, 3].map((id) => ({ id, title: "t", task: "x", done_when: ["npm test 통과"] })) };
  const med = [{ step: 1, severity: "medium", body: "m" }];
  const high = [{ step: 1, severity: "high", body: "h" }];
  assert.equal(roundCap(two, med, "REVISE"), 1);
  assert.equal(roundCap(two, [], "OK"), 1);
  assert.equal(roundCap(two, high, "REVISE"), MAX_ROUNDS);
  assert.equal(roundCap(three, med, "REVISE"), MAX_ROUNDS);
  assert.equal(roundCap(two, [], "ERROR"), MAX_ROUNDS, "a failed audit is not a clean one");
  // auto mode: small plan REVISE with only medium -> PM fixes it and starts without another round
  assert.deepEqual(autoNext({ review: { verdict: "REVISE", findings: med }, round: 1, auto: true, plan: two }), { next: "revise", final: true });
  assert.deepEqual(autoNext({ review: { verdict: "REVISE", findings: high }, round: 1, auto: true, plan: two }), { next: "revise", final: false });
  // decide: after the one round, the edited small plan is not audited again
  const medPosted = { user: BOT, body: reviewComment({ round: 1, hash: "old", reviewer: "codex", review: { verdict: "REVISE", summary: "s", findings: med }, runUrl: "u", cap: 1 }) };
  assert.match(decide({ issue: issue({ body: body(two) }), comments: [medPosted], env: {}, hasCodexKey: true }).reason, /감사는 1회만/);
  assert.match(medPosted.body, /작은 계획이라 감사 1회/);
  const highPosted = { user: BOT, body: reviewComment({ round: 1, hash: "old", reviewer: "codex", review: { verdict: "REVISE", summary: "s", findings: high }, runUrl: "u" }) };
  assert.equal(decide({ issue: issue({ body: body(two) }), comments: [highPosted], env: {}, hasCodexKey: true }).round, 2);
  // a failed first audit (ERROR, no findings) of a small plan: the edited plan is audited again
  const errPosted = { user: BOT, body: reviewComment({ round: 1, hash: "old", reviewer: "codex", review: null, runUrl: "u", note: "Codex 실행 실패" }) };
  assert.equal(decide({ issue: issue({ body: body(two) }), comments: [errPosted], env: {}, hasCodexKey: true }).round, 2);
});

test("plan-review.yml (2.15.0): a gate job decides without touching the Codex login (no orch-usage group, no lock); only the review job runs", async () => {
  const fs = await import("node:fs");
  const callee = new URL("../../.github/workflows/engine-plan-review.yml", import.meta.url); // 2.16.0: 본문은 engine-*.yml
  const y = fs.readFileSync(fs.existsSync(callee) ? callee : new URL("../../.github/workflows/plan-review.yml", import.meta.url), "utf8");
  const gate = y.slice(y.indexOf("\n  gate:"), y.indexOf("\n  review:"));
  assert.doesNotMatch(gate, /orch-usage|codex-lock/, "gate never takes the shared slot or the Codex lock");
  assert.match(gate, /plan-review\.mjs"? gate/);
  assert.match(gate, /!contains\(github\.event\.issue\.labels\.\*\.name, 'orch:run'\)/, "started plans (engine state edits) are filtered before any runner");
  assert.match(y, /\n  review:\n    needs: gate\n    if: needs\.gate\.outputs\.run == 'true'/);
});

test("decide: Codex 한도 메모(2.36.0)가 유효하면 Codex를 건너뛰고 바로 Claude가 감사, 지나면 Codex로 복귀", () => {
  const T = Date.parse("2026-12-12T00:00:00Z");
  const until = "2026-12-12T03:00:00Z";
  assert.equal(decide({ issue: issue(), comments: [], env: {}, hasCodexKey: true, codexLimitedUntil: until, nowMs: T }).reviewer, "claude");
  assert.equal(decide({ issue: issue(), comments: [], env: {}, hasCodexKey: true, codexLimitedUntil: until, nowMs: Date.parse(until) + 1 }).reviewer, "codex");
  assert.equal(decide({ issue: issue(), comments: [], env: {}, hasCodexKey: true, codexLimitedUntil: null, nowMs: T }).reviewer, "codex");
});

test("2.72.0 감사는 이미 된 일을 다시 만드는 계획을 high로 지적", () => {
  const p = reviewPrompt({ plan, round: 1, previous: null, reviewer: "claude" });
  assert.match(p, /이미 된 일을 다시 만드는지/);
  assert.match(p, /patchnotes\.ts/);
  assert.match(p, /high로 지적/);
});

test("2.100.3 decide: 한 번 시작했던 계획(취소 등)·닫힌 계획은 감사하지 않는다", () => {
  const ran = (status) => issue({ body: body() + `\n\n<!-- orch-state:v1 ${JSON.stringify({ v: 1, status })} -->` });
  for (const st of ["cancelled", "done", "blocked", "implementing"]) assert.match(decide({ issue: ran(st), comments: [], env: {}, hasCodexKey: true }).reason, new RegExp(`이미 시작했던 계획 \\(상태: ${st}\\)`));
  assert.match(decide({ issue: issue({ state: "closed" }), comments: [], env: {}, hasCodexKey: true }).reason, /닫힌 계획/);
  // 본문에 표식 글자만 언급한 새 계획은 그대로 감사한다.
  assert.equal(decide({ issue: issue({ body: body() + "\n<!-- orch-state:v1 --> 마커 설명" }), comments: [], env: {}, hasCodexKey: true }).skip, false);
});

test("2.105.0 감사: 판정·감시·동시성·API 페이지 코드를 바꾸는 스텝의 done_when에 경우(빈 값·키 없음·잘림·시간 초과·예외·설정 없음·이름 바꿈·순서 A→B/B→A)가 없으면 REVISE", () => {
  for (const reviewer of ["claude", "codex"]) {
    const p = reviewPrompt({ plan, round: 1, previous: null, reviewer });
    assert.ok(p.includes(C.PLAN_CASE_TABLE), reviewer);
    assert.match(p, /경우 표\(2\.105\.0\)/);
    for (const c of ["빈 값", "키 없음", "시간 초과", "예외", "설정 없음", "A→B", "B→A", "페이지"]) assert.ok(p.includes(c), c);
    assert.match(p, /done_when`에 해당하는 경우/);
    assert.match(p, /없으면 medium 이상으로 지적해 REVISE/);
    assert.match(p, /'모름'을 성공으로 치는 스텝은 high/);
    assert.match(p, /high\/medium 지적이 하나라도 있으면 REVISE/);   // medium 이상이면 실제로 REVISE가 되는 통과 기준
    assert.ok(p.indexOf(C.PLAN_CASE_TABLE) < p.indexOf("## 결과"), "감사 기준 안에 있다");
  }
});

test("2.199.0 [없음] 지시에서 자주 빠진 네 가지가 계획 쓰기와 감사 지시에 똑같이 들어가고, 구현 AI는 task 조건 문장까지 확인", () => {
  for (const w of ["성공 응답인데 값이 비었을 때", "언제부터 알 수 있었는지", "뒤쪽이 영영 밀리지", "문장끼리 어긋나"]) assert.ok(C.PLAN_MISSED.includes(w), w);
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"], stop_if: [] }] };
  assert.equal(reviewPrompt({ plan, round: 1, previous: null, reviewer: "claude" }).split(C.PLAN_MISSED).length, 2);
  assert.equal(String(C.planSelfCheckBlock()).split(C.PLAN_MISSED).length, 2);
  assert.match(C.IMPL_SELF_REVIEW, /task의 조건 문장\(`\[PM 지시\]` 포함\)과 done_when 하나하나/);
});
