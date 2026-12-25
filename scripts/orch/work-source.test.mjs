import "./test-env.mjs";
// 2.245.0 재발 방지: 자동 모드가 시키지 않은 일을 스스로 골라 시작하던 것(허브 #991, 사용자 12-24 "왜 일을 알아서 시작부터 하는거지").
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import * as W from "./work-source.mjs";
import { PLAN_MARK } from "./prewrite.mjs";
import { autoNext, parseReview, reviewPrompt, reviewSchema, reviewComment, previousReviews, REVIEW_SCHEMA } from "./plan-review.mjs";

const PHASES = [{ id: "4", title: "실험실", status: "doing", note: "백테스트" }];
const ON = { auto: "on", phases: PHASES };   // 사용자가 로드맵을 진행하기로 한 프로젝트
const planText = (extra = {}) => "```json\n" + JSON.stringify({ goal: "목표", steps: [{ id: 1, title: "첫 스텝", task: "t", done_when: ["d"] }], ...extra }) + "\n```";
const auto = (extra) => ({ number: 5, title: "[plan] 일", state: "open", labels: [], user: { login: "o" }, body: `${PLAN_MARK}\n${planText(extra)}` });
const asked = { number: 5, title: "[plan] 시킨 일", state: "open", labels: [], user: { login: "o" }, body: planText() };
const file = (x) => ({ content: Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64") });

/** 가짜 GitHub: issues(번호 → Issue), roadmap(갈래 → 글, null = 없음, Error = 실패). 보낸 쓰기를 calls에 적는다. */
function fake({ issues = [], roadmap = {}, refs = [], fail = null } = {}) {
  const calls = [], map = new Map(issues.map((i) => [i.number, i])); let next = 900;
  const write = (method) => async (path, body) => {
    calls.push([method, path, body]);
    if (fail?.(method, path)) throw Object.assign(new Error("503"), { status: 503 });
    if (method === "POST" && path === "/issues") { const i = { number: ++next, state: "open", labels: [], ...body }; map.set(i.number, i); return i; }
    if (method === "PATCH") Object.assign(map.get(Number(path.split("/")[2])), body);
    return {};
  };
  return {
    calls, map, post: write("POST"), patch: write("PATCH"),
    async get(path, { allow404 } = {}) {
      const c = /^\/contents\/docs\/roadmap\.json\?ref=(.+)$/.exec(path), ref = c && decodeURIComponent(c[1]);
      const v = c ? roadmap[ref] : /^\/git\/ref\/heads\/(.+)$/.exec(path) ? (refs.includes(path.slice(15)) ? {} : null) : map.get(Number(/^\/issues\/(\d+)$/.exec(path)?.[1]));
      if (v instanceof Error) throw v;
      if (v == null) { if (allow404) return null; throw Object.assign(new Error("404"), { status: 404 }); }
      return c ? file(v) : v;
    },
    all: async (path) => { if (/^\/issues\/\d+\/comments$/.test(path)) return calls.filter(([m, p]) => m === "POST" && p === path).map(([, , b]) => b); assert.match(path, /labels=orch%3Afound&state=all/); return [...map.values()].filter((i) => (i.labels ?? []).includes(W.FOUND_LABEL)); },
  };
}
const did = (gh, method, re) => gh.calls.filter(([m, p]) => m === method && re.test(p));
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };

test("openPhases [빈 값·없음·모양]: doing·todo만 남은 단계, phases가 없으면 빈 목록, 깨졌거나 모양이 다르면 모름(null)", () => {
  const of = (phases) => W.openPhases(JSON.stringify({ phases }));
  assert.deepEqual(of([{ id: 1, status: "done" }, { id: 2, title: " 둘 ", status: "doing", note: "가\n나" }, { id: "3", status: "todo" }, { id: "4", status: "na" }, { id: "5" }, { status: "todo" }, null, { id: " ", status: "todo" }]).map((p) => [p.id, p.title, p.note]), [["2", "둘", "가 나"], ["3", "", ""]]);
  for (const none of ["{}", '{"phases":null}', '{"phases":[]}', '{"expansion":[{"id":"6.1","status":"todo"}]}']) assert.deepEqual(W.openPhases(none), [], none);
  for (const bad of ["", undefined, "{", "[]", "null", '"x"', '{"phases":{}}', '{"phases":"x"}']) assert.equal(W.openPhases(bad), null, String(bad));
});

test("readPhases [없음·실패·경로]: 파일이 없으면 빈 목록, 못 읽으면 모름, 앞 계획의 갈래가 지워졌으면 main", async () => {
  const read = (roadmap, ref) => quiet(() => W.readPhases(fake({ roadmap }), ref));
  assert.deepEqual(await read({}), []);
  assert.equal(await read({ main: new Error("500") }), null);
  assert.equal(await read({ main: "깨진 글" }), null);
  assert.deepEqual((await read({ main: { phases: PHASES } })).map((p) => p.id), ["4"]);
  const both = { main: { phases: PHASES }, "orch/run-7": { phases: [{ id: "5", status: "todo" }] } };
  assert.deepEqual((await read(both, "orch/run-7")).map((p) => p.id), ["5"]);
  assert.deepEqual((await read(both, "orch/run-8")).map((p) => p.id), ["4"]);
});

test("2.246.0 로드맵 일은 진행하기로 한 프로젝트(auto: on)만: 기본(칸·파일 없음)과 hold는 시작하지 않고 닫음, 로드맵 밖의 일은 전처럼 목록에, 시킨 계획은 시작. 모르는 값은 모름", async () => {
  const of = (auto) => W.roadmapAuto(JSON.stringify({ auto, phases: PHASES }));
  assert.deepEqual([of(undefined), of("on"), of("hold")], ["hold", "on", "hold"]);
  for (const bad of ["", "off", "HOLD", true, false, null, 0, {}]) assert.equal(of(bad), null, JSON.stringify(bad));
  for (const text of ["", "{", "[]", "null"]) assert.equal(W.roadmapAuto(text), null, text);
  const hold = { auto: "hold", phases: PHASES }, roadmap = { main: hold };
  assert.deepEqual([await W.readAuto(fake({ roadmap })), await W.readAuto(fake({})), await W.readAuto(fake({ roadmap: { main: new Error("500") } }))], ["hold", "hold", null]);
  assert.deepEqual((await quiet(() => W.readPhases(fake({ roadmap })))).map((p) => p.id), W.openPhases(JSON.stringify({ phases: PHASES })).map((p) => p.id), "감사는 hold여도 진짜 단계를 봄");
  const start = async (issue, review, map = roadmap) => { const gh = fake({ issues: [issue], roadmap: map }); const out = await quiet(() => W.startPlan(gh, issue, review)); return { gh, out, now: gh.map.get(issue.number), ideas: [...gh.map.values()].filter((i) => i.title.startsWith("[idea]")).length }; };
  assert.equal((await start(asked, null)).out, "started");
  for (const map of [roadmap, { main: { phases: PHASES } }]) {   // hold · 칸 없음(기본)
    const r = await start(auto({ phase: "4" }), { inRoadmap: true }, map);
    assert.deepEqual([r.out, r.now.state, r.ideas, did(r.gh, "POST", /labels$/).length], ["closed", "closed", 0, 0]);
  }
  for (const [issue, review] of [[auto({ phase: "4" }), { inRoadmap: false }], [auto({ phase: "99" }), { inRoadmap: true }], [auto({}), { inRoadmap: true }]]) {
    const o = await start(issue, review);
    assert.deepEqual([o.out, o.ideas], ["listed", 1]);
  }
  // hold인데 orch:go가 붙은 자동 계획 = 사람이 고름 → 자동 계획 표시를 떼어 시킨 일로. on·모르는 값·못 읽음·시킨 계획이면 그대로, 못 고치면 던짐
  const pick = async (issue, map, opt = {}) => { const gh = fake({ issues: [{ ...issue }], roadmap: map, ...opt }), out = await quiet(() => W.asPicked(gh, issue)); return [W.selfWritten(out), W.selfWritten(gh.map.get(issue.number)), C.parsePlan(out.body).ok, gh.calls.length]; };
  const p4 = auto({ phase: "4" });
  for (const map of [roadmap, {}]) assert.deepEqual(await pick(p4, map), [false, false, true, 1]);
  for (const map of [{ main: ON }, { main: { auto: "?" } }, { main: new Error("500") }]) assert.deepEqual(await pick(p4, map), [true, true, true, 0]);
  assert.deepEqual(await pick(asked, roadmap), [false, false, true, 0]);
  await assert.rejects(pick(p4, roadmap, { fail: (m) => m === "PATCH" }));
  await assert.rejects(start(auto({ phase: "4" }), { inRoadmap: true }, { main: { auto: "?", phases: PHASES } }), /auto를 읽지 못함/);
});

test("mayStart: 시킨 계획은 늘 시작, 자동 계획은 적힌 단계가 남아 있고 감사가 로드맵 일이라고 볼 때만. 모르면 시작도 목록도 아님", () => {
  for (const phases of [null, [], PHASES]) assert.equal(W.mayStart(asked, phases, { inRoadmap: false }).ok, true);
  const j = (extra, phases = PHASES, review = null) => W.mayStart(auto(extra), phases, review);
  for (const phase of ["4", 4, " 4 "]) assert.equal(j({ phase }).ok, true);
  for (const phase of [undefined, null, "", "5", "4.1", "실험실", {}, []]) { const r = j({ phase }); assert.deepEqual([r.ok, !!r.unknown], [false, false], JSON.stringify(phase)); }
  assert.deepEqual([j({ phase: "4" }, []).ok, !!j({ phase: "4" }, []).unknown], [false, false]);
  assert.deepEqual([j({ phase: "4" }, null).ok, j({ phase: "4" }, null).unknown], [false, true]);
  assert.equal(j({ phase: "4" }, PHASES, { inRoadmap: true }).ok, true);
  assert.equal(j({ phase: "4" }, PHASES, { inRoadmap: false }).ok, false);
  assert.equal(j({ phase: "4" }, PHASES, { verdict: "OK" }).ok, true, "감사의 답은 startPlan이 확인");
  // 화면 시안은 AI 감사가 없으니 단계가 맞아도 자동 모드가 스스로 시작하지 않음. 시키신 시안은 시작
  const mockup = { phase: "4", kind: "mockup", steps: [{ id: 1, title: "시안", task: "`src/app/x.tsx`를 그린다", done_when: ["x"], paths: ["src/app/x.tsx"] }] };
  assert.ok(C.isMockupIssue(auto(mockup)));
  assert.deepEqual([j(mockup).ok, !!j(mockup).unknown], [false, false]);
  assert.equal(W.mayStart({ ...asked, body: planText(mockup) }, []).ok, true);
});

test("startPlan: 로드맵 일이면 orch:go, 아니면 아이디어함에 옮기고 닫음, 시킨 계획은 로드맵을 읽지도 않음", async () => {
  const roadmap = { main: ON };
  let gh = fake({ issues: [auto({ phase: "4" })], roadmap });
  assert.equal(await quiet(() => W.startPlan(gh, auto({ phase: "4" }), { inRoadmap: true })), "started");
  assert.deepEqual(gh.calls, [["POST", "/issues/5/labels", { labels: ["orch:go"] }]]);
  gh = fake({ issues: [asked], roadmap: { main: new Error("500") } });
  assert.equal(await W.startPlan(gh, asked), "started");
  for (const [extra, map, review] of [[{ phase: "9" }, roadmap], [{}, {}], [{ phase: "4" }, roadmap, { inRoadmap: false }]]) {
    gh = fake({ issues: [auto(extra)], roadmap: map });
    assert.equal(await quiet(() => W.startPlan(gh, auto(extra), review ?? null)), "listed");
    assert.equal(did(gh, "POST", /\/labels$/).filter(([, p]) => p !== "/labels").length, 0, "시작 라벨 없음");
    const [idea] = did(gh, "POST", /^\/issues$/).map(([, , b]) => b);
    assert.equal(idea.title, "[idea] 일");
    assert.deepEqual(idea.labels, [W.FOUND_LABEL]);
    assert.match(idea.body, /저절로 시작하지 않습니다[\s\S]*1\. 첫 스텝[\s\S]*써 둔 계획: #5/);
    assert.equal(gh.map.get(5).state, "closed");
    assert.match(did(gh, "POST", /comments$/)[0][2].body, /아이디어함으로 옮겼습니다\(#901\)/);
  }
});

test("startPlan [실패·되풀이·순서]: 로드맵을 못 읽으면 던지고 아무것도 안 씀, 닫다가 끊겨 다시 불러도 같은 일을 두 번 올리지 않음, 그새 사람이 시작·닫았으면 손대지 않음", async () => {
  let gh = fake({ issues: [auto({ phase: "4" })], roadmap: { main: new Error("500") } });
  await assert.rejects(quiet(() => W.startPlan(gh, auto({ phase: "4" }))), /시작하지 않음/);
  assert.deepEqual(gh.calls, []);
  // 감사가 로드맵 일인지 답한 기록이 없으면 단계가 맞아도 시작하지 않고, 목록으로 옮기지도 않음
  for (const review of [null, { verdict: "OK" }]) {
    gh = fake({ issues: [auto({ phase: "4" })], roadmap: { main: ON } });
    await assert.rejects(quiet(() => W.startPlan(gh, auto({ phase: "4" }), review)), /답한 기록이 없음/);
    assert.deepEqual(gh.calls, []);
  }
  let broken = true;
  gh = fake({ issues: [auto()], fail: (m) => m === "PATCH" && broken });
  await assert.rejects(quiet(() => W.startPlan(gh, auto())));
  broken = false;
  assert.equal(await quiet(() => W.startPlan(gh, auto())), "listed");
  assert.equal(did(gh, "POST", /^\/issues$/).length, 1);
  for (const now of [{ labels: [{ name: "orch:go" }] }, { state: "closed" }]) {
    gh = fake({ issues: [{ ...auto(), ...now }] });
    assert.equal(await quiet(() => W.startPlan(gh, auto())), "held");
    assert.deepEqual(gh.calls, []);
  }
});

test("2.238.0 [순서] startPlan: 감사가 끝나고 시작하기 직전에 취소됐으면(라벨만 붙음·취소로 적힘) 시킨 계획도 자동 계획도 orch:go를 붙이거나 아이디어함으로 옮기지 않음", async () => {
  const off = (i) => ({ ...i, body: C.composeBody(i.body, C.parsePlan(i.body).plan, { v: 1, issue: i.number, status: "cancelled", updatedAt: "2026-12-24T00:00:00Z" }) });
  for (const [plan, review] of [[asked, null], [auto({ phase: "4" }), { inRoadmap: true }], [auto({ phase: "9" }), null]]) for (const now of [{ ...plan, labels: [{ name: "orch:cancel" }] }, off(plan)]) for (const roadmap of [{ main: ON }, { main: { phases: PHASES } }]) {   // on · hold(기본)
    const gh = fake({ issues: [now], roadmap }); assert.equal(await quiet(() => W.startPlan(gh, plan, review)), "held"); assert.deepEqual(gh.calls, []);
  }
});

test("startPlan [경로]: 앞 계획이 끝나는 중에 미리 쓴 계획은 그 갈래의 로드맵으로 본다", async () => {
  const prev = { number: 3, state: "open", title: "[plan] 앞", user: { login: "o" }, labels: [{ name: C.LABELS.run }], body: `${planText()}\n${C.stateMarker({ v: 1, issue: 3, status: "finalizing", step: 1, passed: { 1: 9 }, updatedAt: new Date().toISOString() })}` };
  const next = auto({ phase: "5", after: [3] });
  const gh = fake({ issues: [prev, next], refs: ["orch/run-3"], roadmap: { main: ON, "orch/run-3": { phases: [{ id: "4", status: "done" }, { id: "5", status: "doing" }] } } });
  assert.equal(await quiet(() => W.startPlan(gh, next, { inRoadmap: true })), "started");
});

test("찾은 일 [빈 값·형식·겹침]: 쓸 수 있는 것만, 제목이 같으면(닫힌 것 포함) 다시 안 올림, 엔진 표시를 흉내 낸 글은 지움", async () => {
  for (const bad of ["", "{", "{}", "null", '[{"why":"x"}]', '[{"title":"  "}]', '[{"title":"!!"}]', "[null,3]"]) assert.deepEqual(W.parseFound(bad), [], bad);
  const many = W.parseFound("```json\n" + JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ title: `[plan] 일 ${i}`, why: "왜", how: 3 }))) + "\n```");
  assert.equal(many.length, W.FOUND_MAX);
  assert.deepEqual(many[0], { title: "일 0", why: "왜", how: "3" });
  // 찾은 일에 단계 칸을 어떻게 적어도 버리지 않음
  for (const phase of [null, "", "  ", [], "없음", "-", 4]) assert.deepEqual(W.parseFound(JSON.stringify([{ title: "가", phase }])).map((x) => x.title), ["가"]);
  const old = { number: 11, title: "[idea] 빈 값 처리, 고치기", state: "closed", labels: [W.FOUND_LABEL], body: "" };
  const gh = fake({ issues: [old] });
  assert.equal(await W.fileFound(gh, { title: "빈 값 처리 고치기" }), 11);
  assert.equal(did(gh, "POST", /^\/issues$/).length, 0);
  const n = await W.fileFound(gh, { title: "새 일", why: `${PLAN_MARK} 흉내`, how: "" });
  const made = gh.map.get(n);
  assert.ok(!W.selfWritten(made) && !/무엇을 어떻게\*\*/.test(made.body), made.body);
  for (const why of ["<!<!---- orch:auto-plan --<!-->", "<!<!---- orch:auto-plan ---->>", "<!-<!--- orch:auto-plan --->->"]) assert.ok(!W.selfWritten({ body: W.foundBody({ why }) }), why);
  assert.deepEqual(["", " ", "[]", "```json\n[]\n```", '[{"title":"가"}]', "[{", '{"items":[{"title":"가"}]}', '[{"why":"x"}]', "null"].map((t) => W.readFinds(t).state), ["absent", "absent", "empty", "empty", "items", "broken", "broken", "broken", "broken"]);
  assert.deepEqual(W.openFound([old, made]).map((i) => i.number), [n]);
});

test("2.246.0 readNextStep [빈 값·형식·겹침]: 단계는 로드맵의 번호로(적는 모양이 달라도), 없는 단계면 이유. 앞머리는 엔진만, 단계가 다르면 이름이 같아도 다른 일", async () => {
  const P = [{ id: "1", title: "첫 단계" }, { id: "2단계", title: "둘" }, { id: "foundation-and-setup", title: "셋" }, { id: "6 A", title: "넷" }], of = (phase, phases = P, title = "일") => W.readNextStep(JSON.stringify({ phase, title }), phases);
  for (const said of [1, "1", " 1 ", "1단계", "단계 1", "1단계 첫 단계", '단계 1 "첫 단계"', "Phase 1"]) assert.equal(of(said).item?.title, "로드맵 1단계: 일", String(said));
  for (const said of ["2단계", "2"]) assert.equal(of(said).item?.title, "로드맵 2단계: 일");
  assert.deepEqual([of("6 A").item.step, of("foundation-and-setup").item.step], ["6 A", "foundation-and-setup"]);
  for (const said of [undefined, null, "", "9", "단계"]) { assert.match(of(said).why, /남은 단계에 없음/); assert.equal(of(said, P.slice(0, 1)).item.step, "1", "남은 단계가 하나뿐이면 그것"); }
  assert.deepEqual(W.readNextStep("", P), { item: null, why: null });
  for (const bad of ["{", "null", "[]", '{"phase":"1"}', '{"phase":"1","title":" "}']) assert.match(W.readNextStep(bad, P).why, /읽지 못함/, bad);
  assert.equal(of("1", P, "[idea] 로드맵 1단계: 로드맵 1단계: 일").item.title, "로드맵 1단계: 일");
  // 겹침: 닫은 일은 앞머리가 달라도 다시 안 올림. 둘 다 다음 할 일이고 단계가 다르면 다른 일
  const file = async (item, old) => { const gh = fake({ issues: [{ number: 30, state: "closed", labels: [W.FOUND_LABEL], title: `[idea] ${old.title}`, body: W.foundBody(old) }] }); return W.fileFound(gh, item); };
  const one = of("1").item, two = of("2").item, long = of("foundation-and-setup").item, plain = { title: "일" };
  assert.ok(W.isNextStep({ body: W.foundBody(of("6 A").item) }) && !W.isNextStep({ title: "[idea] 로드맵 1단계: 흉내", body: W.foundBody(plain) }));
  for (const [item, old, same] of [[one, one, true], [one, plain, true], [plain, one, true], [plain, long, true], [two, one, false]]) assert.equal((await file(item, old)) === 30, same, `${item.title} / ${old.title}`);
});

test("2.248.0 nextUpText [없음·경계]: 끝난 계획에 적는 다음 후보는 로드맵 일 먼저, 열린 것만 둘까지. 로드맵을 이어 하는 프로젝트(on)와 모를 때는 찾은 일만, 없으면 빈 글", () => {
  const idea = (number, title, o = {}) => ({ number, title: `[idea] ${title}`, state: "open", body: "", ...o }), step = idea(9, "로드맵 2단계: 다음 일", { body: W.foundBody({ step: "2" }) });
  const picks = (list) => W.nextUpText(list, "hold").split("\n").filter((l) => l.startsWith("- "));
  for (const none of [null, [], [idea(1, "가", { state: "closed" })], [{ ...step, state: "closed" }]]) assert.equal(W.nextUpText(none, "hold"), "");
  assert.deepEqual(picks([idea(5, "나"), idea(3, "가"), step, idea(4, "다")]), ["- #9 로드맵 2단계: 다음 일", "- #3 가"]);
  assert.deepEqual(picks([idea(5, "나"), idea(3, "가"), idea(1, "닫음", { state: "closed" })]), ["- #3 가", "- #5 나"]);
  assert.ok(picks([idea(1, "가".repeat(300))])[0].length < 110);
  assert.deepEqual(picks([step]), ["- #9 로드맵 2단계: 다음 일"]);
  for (const auto of ["on", null]) { assert.equal(W.nextUpText([step], auto), ""); assert.doesNotMatch(W.nextUpText([step, idea(3, "가")], auto), /로드맵/); }
  assert.match(W.nextUpText([step], "hold"), /^\*\*다음에 할 만한 일\*\* \(저절로 시작하지 않습니다/);
});

test("감사: 자동 계획만 in_roadmap을 묻고(Codex 답 양식 포함), 답은 기록에 남고, false면 판정과 상관없이 시작 단계로 가 목록으로 옮겨진다", () => {
  const plan = C.parsePlan(planText()).plan, ask = (roadmap) => reviewPrompt({ plan, round: 1, previous: null, reviewer: "claude", roadmap });
  assert.match(ask({ phases: PHASES, phase: "4" }), /단계 4 "실험실"[\s\S]*단계 '4'의 일이라고 적었다[\s\S]*"in_roadmap":true\|false/);
  assert.doesNotMatch(ask(null), /in_roadmap/);
  assert.deepEqual(reviewSchema(false), REVIEW_SCHEMA);
  assert.ok(reviewSchema(true).required.includes("in_roadmap") && !REVIEW_SCHEMA.required.includes("in_roadmap"));
  assert.equal(parseReview('{"verdict":"OK","findings":[]}').inRoadmap, undefined);
  assert.equal(parseReview('{"verdict":"OK","findings":[],"in_roadmap":"true"}').inRoadmap, undefined, "참·거짓이 아니면 답이 아님");
  const no = parseReview('{"verdict":"REVISE","in_roadmap":false,"findings":[{"step":1,"severity":"high","body":"x"}]}');
  const body = reviewComment({ round: 1, hash: "h", reviewer: "claude", review: no, auto: true });
  assert.match(body, /시작하지 않고 아이디어함으로 옮깁니다/);
  assert.doesNotMatch(body, /지적을 반영해 계획을 고칩니다|바로 시작합니다/);
  const [saved] = previousReviews([{ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, body }]);
  assert.equal(saved.inRoadmap, false);
  for (const verdict of ["OK", "REVISE"]) assert.deepEqual(autoNext({ review: { verdict, inRoadmap: false, findings: [] }, round: 1, auto: true }), { next: "go", final: false });
  assert.equal(autoNext({ review: { verdict: "REVISE", inRoadmap: true, findings: [] }, round: 1, auto: true }).next, "revise");
  assert.equal(autoNext({ review: { verdict: "OK", inRoadmap: false }, round: 1, auto: false }).next, "none");
});

test("[겹침] 엔진이 시작 라벨을 붙이는 곳은 giveGo 하나(2.265.0), 새로 시작하는 길은 startPlan 하나 — 새 길이 생기면 여기서 실패한다", () => {
  const dir = new URL("./", import.meta.url), wf = new URL("../../.github/workflows/", import.meta.url), hits = [];
  // 이미 시작한 계획을 이어 가는 곳(시킨 일인지 새로 정하지 않음): pm-unblock = 멈춘 계획 재개, main.mjs G13 = 시작하다 끊긴 계획
  const resume = { "pm-unblock.mjs": 1, "main.mjs": 1 };
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs") && x !== "work-source.mjs")) {
    const lines = fs.readFileSync(new URL(f, dir), "utf8").split("\n"), n = lines.filter((l) => /\bgiveGo\(/.test(l)).length;
    if (lines.some((l) => /post\(`\/issues\/\$\{[^}]+\}\/labels`.*(LABELS\.go|orch:go)|setLabels\([^,]+, \[[^\]]*LABELS\.go/.test(l))) hits.push(`${f}: 직접 붙임`);
    if (n !== (resume[f] ?? 0)) hits.push(`${f}: ${n}`);
  }
  for (const f of fs.readdirSync(wf)) if (/labels\[\]=orch:go|--add-label[^\n]*orch:go/.test(fs.readFileSync(new URL(f, wf), "utf8"))) hits.push(f);
  assert.deepEqual(hits, []);
  assert.match(fs.readFileSync(new URL("engine-plan-review.yml", wf), "utf8"), /plan-review\.mjs" start/);
  // 자동 계획을 만드는 곳도 plan-next 하나, 만들기 전에 mayStart를 거친다
  const makers = fs.readdirSync(dir).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs") && /\$\{(AUTO_)?PLAN_MARK\}/.test(fs.readFileSync(new URL(x, dir), "utf8")));
  assert.deepEqual(makers, ["plan-next.mjs"]);
  const src = fs.readFileSync(new URL("plan-next.mjs", dir), "utf8");
  assert.ok(src.indexOf("mayStart({ body }") > 0 && src.indexOf("mayStart({ body }") < src.indexOf("title: next.title, body: text"));
});
