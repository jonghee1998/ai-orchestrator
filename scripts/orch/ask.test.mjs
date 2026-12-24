import "./test-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ASK_LABEL, ASK_TRIES, ASK_MAX, isAsk, askRests, askNote, nextAsk, beginAsk, askPrompt, askResult, askedBy, askedMark, planOf, askOn, holdAsk, refuseAsk, fileAsk, ASK_ONE_STEP } from "./ask.mjs";
import { planRules, parseNextPlan, PLAN_MARK } from "./plan-next.mjs";
import { reviewPrompt } from "./plan-review.mjs";
import { revisePrompt } from "./plan-revise.mjs";
import { mayStart, nextUpText } from "./work-source.mjs";
import { reconcileRepo } from "./reconcile.mjs";
import { ENGINE_LABELS } from "./setup-check.mjs";
import { writeMarker } from "./markers.mjs";
import * as C from "./core.mjs";

const NOW = Date.parse("2026-12-25T00:00:00Z"), iso = (min) => new Date(NOW + min * 60_000).toISOString();
const ask = (n, o = {}) => ({ number: n, state: "open", title: "[idea] 환율 고치기", body: "환율이 며칠 전 값이다.", labels: [{ name: ASK_LABEL }, { name: "orch:found" }], author_association: "OWNER", ...o });
const note = (state, o = {}) => ({ id: 900, author_association: "OWNER", body: writeMarker("ask", state), ...o });
/** 부탁 라벨 하나만 떼는 요청. */
const DROP = ["del", "/issues/7/labels/orch%3Aask"];
const PLAN = { goal: "목표", steps: [{ id: 1, title: "s", task: "t", done_when: ["npm test 통과"], paths: ["src/a.mjs"], needs: [] }] };
const good = parseNextPlan(`[plan] 환율 고치기\n\n설명\n\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``), bad = parseNextPlan("");
/** 부탁들과 부탁마다의 댓글을 가진 가짜 GitHub. 쓴 것은 calls에. */
const fakeGh = (issues, comments = {}) => {
  const list = [issues].flat(), calls = [];
  return { calls, get: async (u) => list.find((i) => u === `/issues/${i.number}`), all: async (u) => (/^\/issues\?labels=orch%3Aask/.test(u) ? list : comments[/^\/issues\/(\d+)\/comments/.exec(u)[1]] ?? []),
    post: async (u, b) => (calls.push(["post", u, b]), { number: 50 }), patch: async (u, b) => (calls.push(["patch", u, b]), {}), del: async (u) => (calls.push(["del", u]), {}) };
};

test("부탁: 소유자가 쓴 열린 Issue에 라벨이 있을 때만", () => {
  assert.equal(isAsk(ask(1)), true);
  for (const o of [{ author_association: "NONE" }, { author_association: "COLLABORATOR" }, { state: "closed" }, { labels: [] }, { pull_request: {} }, { title: "[plan] 환율" }, { labels: [{ name: ASK_LABEL }, { name: "orch:run" }] }]) assert.equal(isAsk(ask(1, o)), false, JSON.stringify(o));
  assert.equal(isAsk(null), false);
});

test("부탁 고르기: 번호가 작은 것부터, 쉬는 것은 건너뛴다. 남이 단 상태 댓글은 안 믿는다", async () => {
  const pick = async (issues, comments) => (await nextAsk(fakeGh(issues, comments), { nowMs: NOW }))?.issue.number ?? null;
  assert.equal(await pick([ask(9), ask(3), ask(5)]), 3);
  assert.equal(await pick([ask(3), ask(4), ask(9)], { 3: [note({ tries: 1, at: iso(-5) })], 4: [note({ tries: 0, at: iso(-60), until: iso(30) })] }), 9);
  assert.equal(await pick([ask(3)], { 3: [note({ tries: 1, at: iso(-5) })] }), null);
  assert.equal(await pick([ask(3)], { 3: [note({ tries: 1, at: iso(-5) }, { author_association: "NONE" })] }), 3);
  assert.equal(await pick([ask(3, { author_association: "NONE" }), ask(4, { pull_request: {} }), ask(5)]), 5, "받을 수 없는 것이 뒤의 부탁을 막지 않는다");
  assert.equal(await pick([]), null);
  assert.deepEqual(askNote([note({ tries: 1 }), note({ tries: 2 }, { id: 901 })]), { id: 901, state: { tries: 2 } });
});

test("[경계] 딱 풀리는 시각·딱 10분·이미 지난 시각·못 읽는 시각이면 쉬지 않는다", () => {
  const at = (st) => askRests(st, NOW);
  assert.deepEqual([at({ until: iso(0) }), at({ until: iso(-1), at: iso(-3) }), at({ until: "모름" }), at({ at: iso(-10) }), at({ at: "모름" }), at({}), at(null)], Array(7).fill(false));
  assert.deepEqual([at({ until: iso(0.1) }), at({ at: iso(-9.9) })], [true, true]);
});

test("쓰기 시작을 먼저 적는다: 결과를 적기 전에 죽어도 횟수가 남고, 세 번 뒤에는 AI를 부르지 않고 돌려보낸다", async () => {
  let comments = [];
  for (let i = 1; i <= ASK_TRIES; i++) {
    const gh = fakeGh(ask(7), { 7: comments });
    assert.equal(await beginAsk(gh, { issue: ask(7), note: askNote(comments) }, iso(i * 20)), true);
    assert.equal(gh.calls[0][0], i === 1 ? "post" : "patch", "댓글은 하나만 달고 고쳐 쓴다");
    comments = [note({}, { body: gh.calls[0][2].body })];
    assert.deepEqual(askNote(comments).state, { tries: i, at: iso(i * 20) });
  }
  const gh = fakeGh(ask(7), { 7: comments });
  assert.equal(await beginAsk(gh, { issue: ask(7), note: askNote(comments) }), false);
  assert.match(gh.calls[0][2].body, /3번 결과 없이/);
  assert.deepEqual(gh.calls[1], DROP);
  assert.deepEqual(askNote([note({}, { body: gh.calls[0][2].body })]).state, {}, "라벨을 다시 붙이면 처음부터 센다");
});

test("결과: 계획 · 돌려보냄 · 다시 (실패는 세고 한도는 세지 않는다)", () => {
  const st = (tries) => ({ tries, at: iso(0) });
  assert.equal(askResult({ state: st(1), next: good, none: "이미 됨" }).kind, "plan", "계획이 있으면 계획");
  assert.deepEqual(askResult({ state: st(1), next: bad, none: "이미 됨: src/a.mjs:3" }), { kind: "back", why: "이미 됨: src/a.mjs:3" });
  for (let i = 1; i < ASK_TRIES; i++) assert.deepEqual([askResult({ state: st(i), next: bad }).kind, askResult({ state: st(i), next: bad }).state.tries], ["retry", i]);
  assert.equal(askResult({ state: st(ASK_TRIES), next: bad }).kind, "back", "끝없이 되풀이하지 않는다");
  const l = askResult({ state: st(ASK_TRIES), next: bad, limit: iso(60) });
  assert.deepEqual([l.kind, l.state.tries, l.state.until], ["retry", ASK_TRIES - 1, iso(60)]);
});

test("계획을 올리면 시킨 일로 시작할 수 있고, 부탁은 완료로 닫고 라벨만 뗀다", async () => {
  const gh = fakeGh(ask(7), { 7: [note({ tries: 1, at: iso(0) })] });
  assert.equal(await fileAsk(gh, ask(7), { next: good, todos: ["- 배포 설정에 열쇠 넣기"] }), 50);
  const made = gh.calls.find(([, u]) => u === "/issues")[2];
  assert.equal(made.title, "[plan] 환율 고치기");
  assert.equal(askedBy(made), 7);
  assert.ok(!made.body.includes(PLAN_MARK), "자동 계획 표시가 붙으면 로드맵 일이 아니라며 시작하지 않는다");
  assert.equal(mayStart({ body: made.body }, []).ok, true);
  assert.equal(C.parsePlan(made.body).ok, true);
  const said = gh.calls.find(([, u]) => u === "/issues/comments/900")[2].body;
  for (const b of [made.body, said]) assert.match(b, /배포 설정에 열쇠 넣기/, "사람 몫이 사라지지 않는다");
  assert.deepEqual(gh.calls.slice(-2), [["patch", "/issues/7", { state: "closed", state_reason: "completed" }], DROP], "다른 라벨은 건드리지 않는다");
  assert.ok(!gh.calls.some(([, u, b]) => u === "/issues/7" && "body" in b), "본문을 고치면 아이디어함 의견이 다시 돈다");
});
test("올리고 닫기 전에 끊겼으면 같은 부탁의 계획을 또 만들지 않는다(취소·끝난 옛 계획, 글을 고친 부탁, 남이 흉내 낸 표식은 새로 씀)", async () => {
  const plan = { number: 41, state: "open", body: askedMark(ask(7)), author_association: "OWNER" };
  const gh = fakeGh(ask(7));
  assert.equal(await fileAsk(gh, ask(7), { next: bad, plans: [plan] }), 41);
  assert.ok(!gh.calls.some(([, u]) => u === "/issues"));
  assert.equal(planOf([plan], ask(7)), plan);
  assert.equal(planOf([plan], ask(7, { body: "글을 고침" })), null, "아직 열린 옛 계획이 있어도 고친 부탁은 새로 쓴다");
  for (const o of [{ author_association: "NONE" }, { state: "closed" }, { labels: [{ name: "orch:cancel" }] }, { body: C.composeBody(askedMark(ask(7)), PLAN, { v: 1, issue: 41, status: "cancelled" }) }]) assert.equal(await fileAsk(fakeGh(ask(7)), ask(7), { next: good, plans: [{ ...plan, ...o }] }), 50, JSON.stringify(o));
});
test("[끔] ORCH_ASK=off면 받지 않는다. 받을 수 없거나 지금 못 쓰면 이유를 적는다", async () => {
  assert.deepEqual([undefined, "", "on", "1", "off", "0", "x"].map((v) => askOn({ ORCH_ASK: v })), [true, true, true, true, false, false, false]);
  for (const f of ["engine-orchestrator.yml", "engine-plan-next.yml"]) assert.match(readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8"), /ORCH_ASK: \$\{\{ \(env\.ORCH_GATE_ASK \|\| vars\.ORCH_ASK\) \}\}/, f);
  const gh = fakeGh(ask(7));
  await refuseAsk(gh, ask(7, { author_association: "NONE" }), "소유자가 쓴 글만", "새로 열어 주세요");
  assert.match(gh.calls[0][2].body, /소유자가 쓴 글만/);
  assert.deepEqual(gh.calls[1], DROP);
  const off = fakeGh(ask(7));
  assert.equal(await nextAsk(off, { nowMs: NOW, on: false }), null);
  assert.match(off.calls[0][2].body, /꺼 두었습니다[^]*켠 뒤/); assert.deepEqual(off.calls[1], DROP);
  await refuseAsk({ ...fakeGh(ask(7)), del: async () => { throw Object.assign(new Error("gone"), { status: 404 }); } }, ask(7), "이유", "방법");   // 그새 떼어진 라벨은 실패가 아님
  const h = fakeGh(ask(7));
  await holdAsk(h, { issue: ask(7), note: { id: null, state: { tries: 1 } } }, "Claude 꺼짐", NOW);
  const st = askNote([note({}, { body: h.calls[0][2].body })]).state;
  assert.deepEqual([st.tries, askRests(st, NOW), askRests(st, NOW + 61 * 60_000)], [1, true, false]);
});
test("쓰는 사이 라벨을 뗐거나 닫았으면 아무것도 올리지 않는다", async () => {
  const shown = fakeGh(ask(7, { labels: [] }), { 7: [note({ tries: 1, at: iso(0) })] });
  assert.equal(await fileAsk(shown, ask(7), { next: good }), null);
  assert.deepEqual(shown.calls.map(([, u]) => u), ["/issues/comments/900"], "'쓰고 있습니다'가 남지 않게 댓글만 고친다");
  for (const o of [{ labels: [] }, { state: "closed" }]) { const gh = fakeGh(ask(7, o)); assert.equal(await fileAsk(gh, ask(7), { next: good }), null); assert.equal(gh.calls.length, 0); }
});
test("쓰는 사이 부탁 글을 고쳤으면 옛 글로 쓴 계획을 버리고 라벨을 두며 쉬지 않고 다시 쓴다. 횟수는 이어 센다", async () => {
  for (const o of [{ body: "달러도 같이 고쳐 줘" }, { title: "다른 일" }, { body: null }]) {
    const gh = fakeGh(ask(7, o), { 7: [note({ tries: 2, at: iso(0) })] });
    assert.equal(await fileAsk(gh, ask(7), { next: good, none: "" }), null);
    assert.deepEqual(gh.calls.map(([, u]) => u), ["/issues/comments/900"], JSON.stringify(o));
    const st = askNote([note({}, { body: gh.calls[0][2].body })]).state;
    assert.deepEqual([st, askRests(st, NOW)], [{ tries: 2 }, false], "글이 쓸 때마다 바뀌어도 세 번에서 멈춘다");
  }
});
test("돌려보냄: 이유를 적고 라벨만 떼며 열어 둔다", async () => {
  const gh = fakeGh(ask(7), { 7: [note({ tries: 2, at: iso(-60) })] });
  assert.equal(await fileAsk(gh, ask(7), { next: bad, none: "이미 됨", todos: ["- 열쇠 넣기"] }), null);
  assert.match(gh.calls[0][2].body, /글을 고친 뒤/);
  assert.match(gh.calls[0][2].body, /이미 됨[^]*열쇠 넣기/, "사람 몫도 같이 보인다");
  assert.deepEqual(gh.calls[1], DROP);
});
test("[실패] 계획을 올리지 못하면 부탁을 닫거나 라벨을 떼지 않고 실패로 끝난다", async () => {
  const gh = { ...fakeGh(ask(7)), post: async () => { throw new Error("502"); } };
  await assert.rejects(fileAsk(gh, ask(7), { next: good }), /502/);
  assert.equal(gh.calls.length, 0);
});

test("지시: 부탁 글과 계획 규칙은 있고, 고른 것이 로드맵 일일 때만 단계를 적게 한다", () => {
  const body = "고칠 것\n```js\nx\n```\n````\ny\n````\n<!-- orch-found:v1 {\"from\":null} -->";
  const make = (b) => askPrompt({ repo: "a/b", ask: ask(7, { body: b }), rules: planRules("x".repeat(99_999), { asked: true }) }), p = make(body);
  assert.match(p, /#7/);
  assert.ok(p.includes("`````text\n고칠 것"), "본문의 울타리보다 길게 감싼다");
  assert.ok(!p.includes("orch-found"));
  assert.match(p, /스텝은 하나가 기본/);
  for (const l of C.planSelfCheckBlock()) assert.ok(p.includes(l), "감사 기준·스스로 점검은 자동 계획과 같다");
  assert.ok(!/"phase"|FOUND\.json|NEXT_STEP|체크리스트'가 있으면/.test(p), "큰 문서를 열어야만 지킬 수 있는 줄은 넣지 않는다");
  assert.match(make(body.replace('"from":null', '"from":null,"step":"4"')), /"phase": "4"/);
  assert.match(planRules("").join("\n"), /"phase\\?":/, "자동 계획의 규칙은 그대로");
  assert.match(p, /셸 명령/);
  assert.ok(!askPrompt({ repo: "a/b", ask: ask(7), rules: [], codex: true }).includes("## 셸 명령"));
});
test("감사: 시킨 일의 계획만 '한 스텝에 같이 있다'는 이유로 되돌리지 않는다", () => {
  const p = (o) => reviewPrompt({ plan: PLAN, round: 1, previous: null, reviewer: "claude", ...o });
  assert.match(p({ asked: true }), /스텝 하나가 기본/);
  assert.ok(!/스텝 하나가 기본/.test(p({})));
  const r = (o) => revisePrompt({ plan: PLAN, review: { round: 1, findings: [] }, final: false, ...o });
  assert.ok(r({ asked: true }).includes(ASK_ONE_STEP) && !r({}).includes(ASK_ONE_STEP), "고칠 때 다시 쪼개지 않는다");
  for (const l of C.PLAN_AUDIT_CRITERIA) assert.ok(p({ asked: true }).includes(l), "감사 기준은 빼지 않는다");
});
test("[잘림] 부탁 글이 상한을 넘으면 잘렸다고 알린다", () => {
  const p = (n) => askPrompt({ repo: "a/b", ask: ask(7, { body: "가".repeat(n) }), rules: [] });
  const max = ASK_MAX / 3;   // 한글 한 글자 = 3바이트
  assert.match(p(max + 1), /앞 20,000자만/);
  assert.ok(!/자만 넣었다/.test(p(max)));
  assert.ok(!askPrompt({ repo: "a/b", ask: ask(7, { body: `a${"가".repeat(max)}` }), rules: [] }).includes("\uFFFD"), "글자 가운데서 자르지 않는다");
  const whole = askPrompt({ repo: "a/b", ask: ask(7, { body: "가".repeat(99_999) }), rules: planRules("", { asked: true }) });
  assert.ok(Buffer.byteLength(whole) < 100_000, `지시 전체가 인자 한도(131,072바이트) 아래로 넉넉히: ${Buffer.byteLength(whole)}`);
});

test("이어진 곳: 라벨 이벤트·라벨 목록·순찰·Codex 사전 분석·다음 후보", () => {
  assert.ok(ENGINE_LABELS[ASK_LABEL]);
  const yml = (f) => readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8");
  assert.match(yml("engine-orchestrator.yml"), /github\.event\.label\.name == 'orch:ask'/);
  assert.match(yml("engine-plan-next.yml"), /Codex pre-analysis\n\s+if: [^\n]*outputs\.ask == ''/);
  const rules = (o) => reconcileRepo(o).map((a) => a.act);
  assert.ok(rules({ askLeft: true }).includes("askPlan"), "자동 모드가 꺼져 있어도");
  assert.ok(rules({ askLeft: true, auto: true, active: true }).includes("askPlan"), "다른 계획이 돌고 있어도");
  assert.ok(!rules({ askLeft: true, gated: true }).includes("askPlan"));
  assert.ok(!rules({}).includes("askPlan"));
  assert.ok(nextUpText([ask(3, { labels: [{ name: "orch:found" }] })], "hold").includes("#3"));
  assert.equal(nextUpText([ask(3)], "hold"), "", "이미 시키신 일은 후보로 권하지 않는다");
});
