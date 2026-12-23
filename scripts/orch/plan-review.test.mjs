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

test("2.200.0 [토큰] 다시 보는 라운드: 지난 지적을 반영한 PM 글과 '고친 곳부터' 규칙이 붙고, 첫 라운드에는 없음", async () => {
  const { AUDIT_AGAIN } = await import("./plan-review.mjs");
  const { reviseNote } = await import("./reconcile.mjs");
  const { noteComment } = await import("./plan-revise.mjs");
  const note = (round, notes, login = "me") => ({ user: { login, type: "User" }, body: noteComment({ round, final: false, notes, changed: true, start: false }) });
  assert.equal(reviseNote([note(1, "1. 반영: A\n2. 반영 안 함: B")], "me", 1), "1. 반영: A\n2. 반영 안 함: B", "표식·제목·끝 안내는 뺌");
  assert.equal(reviseNote([note(1, "옛 글"), note(1, "새 글")], "me", 1), "새 글", "같은 라운드가 둘이면 마지막");
  for (const [cs, owner, r] of [[[], "me", 1], [null, "me", 1], [[note(1, "x")], "me", 2], [[note(1, "x", "stranger")], "me", 1], [[note(1, "x")], "", 1], [[note(1, "x")], "me", null]]) assert.equal(reviseNote(cs, owner, r), null);

  const plan = { goal: "g", steps: [1, 2, 3].map((id) => ({ id, title: "t", task: "x", done_when: ["d"], stop_if: [] })) };
  const r1 = { user: BOT, body: reviewComment({ round: 1, hash: "다른해시", reviewer: "claude", review: { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "high", body: "지적 하나" }] } }) };
  const env = { GITHUB_REPOSITORY: "me/r", ORCH_OPUS: "true" };
  const it = issue({ body: body(plan), state: "open" });
  const again = decide({ issue: it, comments: [r1, note(1, "1. 반영: 고침")], env, hasCodexKey: false });
  assert.equal(again.round, 2);
  assert.equal(again.previous.notes, "1. 반영: 고침");
  const p = reviewPrompt({ plan: again.plan, round: 2, previous: again.previous, reviewer: "claude" });
  assert.ok(p.includes(AUDIT_AGAIN) && p.includes("1. 반영: 고침") && p.includes("지적 하나"));
  const noNote = decide({ issue: it, comments: [r1], env, hasCodexKey: false });
  assert.ok(!("notes" in noNote.previous));
  const q = reviewPrompt({ plan: noNote.plan, round: 2, previous: noNote.previous, reviewer: "claude" });
  assert.ok(q.includes(AUDIT_AGAIN) && !q.includes("PM이 지난 지적을 반영한 기록"));
  const first = decide({ issue: it, comments: [], env, hasCodexKey: false });
  assert.equal(first.previous, null);
  assert.ok(!reviewPrompt({ plan: first.plan, round: 1, previous: null, reviewer: "claude" }).includes(AUDIT_AGAIN));
  assert.match(AUDIT_AGAIN, /바뀌지 않은 곳이라도 적는다/, "새 문제를 찾는 눈은 좁히지 않음");
});

test("2.200.0 [토큰] 앞 감사가 실패했거나 자동 검사뿐이면 '이미 확인했다'고 하지 않는다", async () => {
  const { AUDIT_AGAIN, AUDIT_CHANGED, planParts } = await import("./plan-review.mjs");
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"], stop_if: [] }] };
  for (const previous of [{ round: 1, verdict: "ERROR", reviewer: "claude", findings: [] }, { round: 1, verdict: "OK", reviewer: "mechanical", findings: [] }]) {
    const p = reviewPrompt({ plan, round: 3, previous: { ...previous, parts: planParts(plan) }, reviewer: "claude" });
    assert.ok(!p.includes(AUDIT_AGAIN) && !p.includes(AUDIT_CHANGED) && !p.includes("지난 감사 뒤 바뀐 곳"), previous.verdict);
  }
});

test("2.200.0 [토큰] 지난 감사 뒤 바뀐 스텝을 엔진이 알려 주고, 두 번째에 큰 지적이 없던 세 번째 라운드만 바뀐 곳을 본다", async () => {
  const { AUDIT_AGAIN, AUDIT_CHANGED, planParts, changedParts, previousReviews } = await import("./plan-review.mjs");
  const C = await import("./core.mjs");
  const mk = (tasks, goal = "g") => C.parsePlan("```json\n" + JSON.stringify({ goal, steps: tasks.map((task, i) => ({ id: i + 1, title: "t", task, done_when: ["d"] })) }) + "\n```").plan;
  const old = mk(["가", "나", "다"]);
  assert.deepEqual(changedParts(mk(["가", "나2", "다", "라"]), planParts(old)), { top: false, steps: [2, 4], same: [1, 3], moved: false });
  assert.deepEqual(changedParts(mk(["가", "다"], "g2"), planParts(old)), { top: true, steps: [], same: [1, 2], moved: true }, "가운데 스텝을 빼 번호만 밀린 것은 그대로, 뺀 것은 알림");
  assert.equal(changedParts(mk(["나", "가", "다"]), planParts(old)).moved, true, "순서만 바꿔도 알림");
  // 빼면서 새 스텝을 넣어 수가 같거나 늘어도 알림(#918 검수 지적), 제자리에서 고치거나 뒤에 붙인 것은 아님
  const four = mk(["가", "나", "다", "라"]);
  for (const now of [["가", "다", "라", "마"], ["가", "라", "마", "바"], ["가", "다", "라", "마", "바"]]) assert.equal(changedParts(mk(now), planParts(four)).moved, true, now.join());
  for (const now of [["가", "나2", "다", "라2"], ["가", "나", "다", "라", "마"]]) assert.equal(changedParts(mk(now), planParts(four)).moved, false, now.join());
  // needs를 적은 계획은 스텝을 빼면 뒤 스텝의 needs도 바뀐다 — 그래도 빠진 것을 안다
  const chain = (ts) => { const p = mk(ts); p.steps.forEach((s) => { s.needs = s.id > 1 ? [s.id - 1] : []; }); return p; };
  assert.equal(changedParts(chain(["가", "다", "라", "마"]), planParts(chain(["가", "나", "다", "라"]))).moved, true);
  const wait = structuredClone(four); wait.steps[3].needs = [1];
  assert.deepEqual(changedParts(wait, planParts(four)), { top: false, steps: [4], same: [1, 2, 3], moved: false }, "needs만 바꿔도 바뀐 스텝");
  for (const bad of [undefined, null, {}, { top: "x" }, { top: "x", steps: [] }, { top: "x", steps: [1] }]) assert.equal(changedParts(old, bad), null);
  // 표식에 남기고 다시 읽는다
  const now = mk(["가", "나2", "다"]);
  const ask = (round, severity, parts = planParts(old), { verdict = "REVISE", plan = now, twice = true } = {}) => {
    const c = { user: BOT, body: reviewComment({ round: round - 1, hash: "h", reviewer: "claude", review: { verdict, summary: "s", findings: [{ step: 2, severity, body: "지적" }] }, parts }) };
    return reviewPrompt({ plan, round, previous: { ...previousReviews([c])[0], ...(twice ? { twice } : {}) }, reviewer: "claude" });
  };
  assert.ok(ask(3, "medium").includes(AUDIT_CHANGED) && !ask(3, "medium").includes(AUDIT_AGAIN));
  assert.match(ask(3, "medium"), /바뀌거나 새로 생긴 스텝: 2\n그대로인 스텝: 1, 3/);
  for (const [why, p] of [["큰 지적이 있었음", ask(3, "high")], ["두 번째 라운드", ask(2, "medium")], ["어디가 바뀌었는지 모름", ask(3, "medium", null)], ["스텝을 뺌", ask(3, "medium", planParts(old), { plan: mk(["가", "다"]) })], ["목표만 바뀜", ask(3, "medium", planParts(old), { plan: { ...old, goal: "다른 목표" } })], ["맥락만 바뀜(모든 스텝의 지시문에 들어감)", ask(3, "medium", planParts(old), { plan: { ...old, context: "모든 스텝은 B 방식" } })], ["앞 두 라운드 중 하나가 실패", ask(3, "medium", planParts(old), { twice: false })]]) assert.ok(p.includes(AUDIT_AGAIN) && !p.includes(AUDIT_CHANGED), why);
  assert.match(AUDIT_CHANGED, /medium까지 빠짐없이/);
  assert.match(ask(3, "medium", planParts(old), { plan: mk(["가", "다"]) }), /스텝을 빼거나 순서를 바꿈/);
  // 앞 두 라운드가 모두 제대로 된 감사였는지는 decide가 댓글에서 센다
  const env = { GITHUB_REPOSITORY: "me/r", ORCH_OPUS: "true" };
  const rv = (round, verdict) => ({ user: BOT, body: reviewComment({ round, hash: `h${round}`, reviewer: "claude", review: verdict === "ERROR" ? null : { verdict, summary: "s", findings: [{ step: 2, severity: "medium", body: "지적" }] }, parts: planParts(old) }) });
  const it = issue({ body: body(JSON.parse(JSON.stringify(now, (_k, v) => (v === null ? undefined : v)))), state: "open" });
  assert.equal(decide({ issue: it, comments: [rv(1, "REVISE"), rv(2, "REVISE")], env, hasCodexKey: false }).previous.twice, true);
  assert.ok(!("twice" in decide({ issue: it, comments: [rv(1, "ERROR"), rv(2, "REVISE")], env, hasCodexKey: false }).previous));
});

test("2.200.0 고치며 스텝을 빼 작은 계획이 돼도, 지난 감사 때 컸으면 다시 감사한다(감사도 시작도 안 하고 멈추지 않게)", async () => {
  const { capAfter, planParts, autoNext, MAX_ROUNDS } = await import("./plan-review.mjs");
  const mk = (n) => ({ goal: "g", steps: Array.from({ length: n }, (_, i) => ({ id: i + 1, title: "t", task: `일 ${i}`, done_when: ["d"], stop_if: [] })) });
  const r1 = (parts) => ({ user: BOT, body: reviewComment({ round: 1, hash: "h", reviewer: "claude", review: { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "medium", body: "지적" }] }, parts }) });
  const env = { GITHUB_REPOSITORY: "me/r", ORCH_OPUS: "true" };
  const go = (parts) => decide({ issue: issue({ body: body(mk(2)), state: "open" }), comments: [r1(parts)], env, hasCodexKey: false });
  assert.equal(go(planParts(mk(3))).round, 2);
  assert.match(go(planParts(mk(2))).reason, /감사는 1회만/, "처음부터 작던 계획은 예전대로");
  assert.match(go(null).reason, /감사는 1회만/, "옛 표식은 예전대로");
  const last = { round: 1, verdict: "REVISE", findings: [{ severity: "medium" }], parts: planParts(mk(3)) };
  assert.equal(capAfter(mk(2), last), MAX_ROUNDS);
  assert.equal(autoNext({ review: last, round: 1, auto: true, plan: mk(2) }).final, false, "순찰(G7)도 같은 판단");
});

test("2.241.0 [경로]·[실패] publish 실제 실행: Claude 감사가 한도로 끝나면 판정(ERROR) 대신 한도 표시를 남기고, 한도가 아닌 실패는 전처럼 ERROR", async () => {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path"), http = await import("node:http");
  const { execFile } = await import("node:child_process"), { fileURLToPath } = await import("node:url");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-limit-")), notes = [];
  const server = http.createServer((q, res) => { let b = ""; q.on("data", (x) => (b += x)); q.on("end", () => { if (q.method === "POST") notes.push(JSON.parse(b).body); res.writeHead(200, { "content-type": "application/json" }); res.end(q.method === "GET" ? JSON.stringify(issue) : "{}"); }); });
  const mine = { number: 7, state: "open", title: "[plan] x", labels: [], user: { login: "o" }, updated_at: new Date().toISOString(), body: "<!-- orch:auto-plan -->\n계획" }; let issue = mine;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const hook = path.join(dir, "hook.mjs"), file = path.join(dir, "claude-execution-output.json"), out = path.join(dir, "out");
  fs.writeFileSync(hook, `const real = globalThis.fetch; globalThis.fetch = (u, o) => real(String(u).replace("https://api.github.com", "http://127.0.0.1:${server.address().port}"), o);`);
  const run = (events, extra = {}) => new Promise((ok) => {
    notes.length = 0; fs.writeFileSync(file, events); fs.writeFileSync(out, "");
    execFile(process.execPath, ["--import", hook, fileURLToPath(new URL("./plan-review.mjs", import.meta.url)), "publish"], { cwd: dir, encoding: "utf8",
      env: { ...process.env, RUNNER_TEMP: dir, GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", ISSUE: "7", ROUND: "1", HASH: "h", REVIEWER: "claude", CLAUDE_RAN: "true", ORCH_AUTO: "on", ORCH_CLAUDE_LOCK: "", RUN_URL: "u", GITHUB_OUTPUT: out, ...extra } }, (e, a, b) => ok({ code: e?.code ?? 0, log: a + b, notes: [...notes], out: fs.readFileSync(out, "utf8") }));
  });
  const limited = (sec) => JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + sec } }]);
  try {
    const cut = await run(limited(900));
    assert.equal(cut.notes.length, 1, cut.log); assert.match(cut.notes[0], /^<!-- orch-plan-limit:v1 \{"what":"review"/); assert.doesNotMatch(cut.notes[0], /orch-plan-review:v1/);
    assert.match(cut.out, /next[=<][\s\S]*none/);
    // 순찰이 이어 주지 않는 계획(사람이 쓴 계획·자동 모드 꺼짐)은 전처럼 감사 실패로 보이고, 까닭과 할 일을 적는다(#977 검수)
    for (const [it, extra] of [[{ ...mine, body: "사람 계획" }, {}], [mine, { ORCH_AUTO: "off" }]]) {
      issue = it; const r = await run(limited(900), extra); issue = mine;
      assert.equal(r.notes.length, 1, r.log); assert.match(r.notes[0], /orch-plan-review:v1 .*"verdict":"ERROR"/); assert.doesNotMatch(r.notes[0], /orch-plan-limit|순찰이 이어서/);
      assert.match(r.notes[0], /감사 실패[\s\S]*Claude 사용량 한도로 .*순찰이 다시 부르지 않습니다\. .*KST에 풀린 뒤 계획 본문을 조금 고치면 다시 감사/);
    }
    for (const [ev, extra] of [["[]", {}], ["", {}], [limited(-60), {}], [limited(900), { CLAUDE_RAN: "false" }]]) {
      const r = await run(ev, extra);
      assert.equal(r.notes.length, 1, r.log); assert.match(r.notes[0], /orch-plan-review:v1 .*"verdict":"ERROR"/);
    }
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
