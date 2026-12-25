import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 경로 점검(12-13): 워크플로가 CLI로만 부르는 엔진 갈래(plan-next publish·final-sync report·pm-unblock publish·pm-merge run)를
// 실제 CLI 그대로 돌린다. 네트워크 대신 --import로 넣은 가짜 fetch가 정해 둔 응답을 주고, 받은 요청을 줄마다 적는다.
// 엔진 코드는 바꾸지 않는다 — 각 갈래가 실제로 돌았는지(보낸 요청·출력)만 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as C from "./core.mjs";
import { planHash, decide, previousReviews } from "./plan-review.mjs";
import { humanBody, HUMAN_LABEL, PLAN_MARK, readNextState } from "./plan-next.mjs";
import { writeMarker } from "./markers.mjs";
import { askedMark } from "./ask.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orch-cli-"));

// 가짜 fetch: routes = [{ method, path(정규식, /repos/o/r 뒤 경로), status, body }]. 못 찾으면 404. 2쪽부터는 빈 배열(페이지 끝).
const STUB = path.join(tmp, "fetch-stub.mjs");
fs.writeFileSync(STUB, `import fs from "node:fs";
const routes = JSON.parse(fs.readFileSync(process.env.STUB_ROUTES, "utf8"));
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const method = init.method ?? "GET";
  const p = u.pathname.replace(/^\\/repos\\/o\\/r/, "");
  fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ method, path: p, query: u.search, auth: init.headers?.Authorization, body: init.body ? JSON.parse(init.body) : null }) + "\\n");
  const r = routes.find((x) => x.method === method && new RegExp(x.path).test(p) && (!x.query || u.search.includes(x.query)));
  const status = r ? r.status ?? 200 : 404;
  if (r?.seq) r.body = r.seq[Math.min((r.hits = (r.hits ?? 0) + 1), r.seq.length) - 1];   // 부를 때마다 다른 답
  let body = r ? r.body ?? {} : { message: "Not Found" };
  if (Array.isArray(body) && Number(u.searchParams.get("page") ?? 1) > 1) body = [];
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
};
`);

let seq = 0;
/** scripts/orch/<script> <args>를 새 node로 돌린다. cwd는 매번 새 빈 폴더(files = { 상대경로: 내용 }). */
function runCli(script, args, routes, { files = {}, env = {} } = {}) {
  const dir = path.join(tmp, `run-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, s] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), s);
  }
  const routesFile = path.join(dir, "routes.json"), logFile = path.join(dir, "calls.log");
  fs.writeFileSync(routesFile, JSON.stringify(routes));
  fs.writeFileSync(logFile, "");
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ORCH_") && k !== "GITHUB_OUTPUT"));
  const res = spawnSync(process.execPath, ["--import", pathToFileURL(STUB).href, path.join(HERE, script), ...args], {
    cwd: dir, encoding: "utf8",
    env: { ...base, GITHUB_REPOSITORY: "o/r", BOT_PAT: "pat", READ_TOKEN: "ro", ORCH_RETRY_WAITS_MS: "0,0,0", RUNNER_TEMP: dir,
      STUB_ROUTES: routesFile, STUB_LOG: logFile, ...env },
  });
  const calls = fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { status: res.status, out: `${res.stdout}${res.stderr}`, calls };
}
const sent = (calls, method, re) => calls.filter((c) => c.method === method && re.test(c.path));

// ---------------------------------------------------------------- plan-next publish (A3·A4)

/** 저장소의 docs/roadmap.json. 기본은 남은 단계 하나, 사용자가 진행하기로 함(계획을 쓰는 경우). auto null = 칸 없음. */
const roadmap = (phases = [{ id: "1", title: "첫 단계", status: "doing", note: "할 일" }], auto = "on") => ({ method: "GET", path: "^/contents/docs/roadmap\\.json$", body: { content: Buffer.from(JSON.stringify({ auto: auto ?? undefined, phases })).toString("base64") } });
const planNextRoutes = (human = null) => [
  roadmap(),
  { method: "GET", path: "^/issues$", query: "labels=orch%3Afound", body: [] },
  { method: "GET", path: "^/issues$", body: human ? [human] : [] },
  { method: "GET", path: "^/git/ref/heads/main$", body: { object: { sha: "a".repeat(40) } } },
  { method: "POST", path: "^/labels$", status: 201 },
  { method: "POST", path: "^/issues$", status: 201, body: { number: 900, state: "open" } },
  { method: "PATCH", path: "^/issues/\\d+$", body: {} },
];

test("경로 점검(12-13) A3: plan-next publish — 할 일이 없으면(NEXT_NONE.md) '다음 계획 없음'을 사람 할 일 Issue에 남김", () => {
  const r = runCli("plan-next.mjs", ["publish"], planNextRoutes(), { files: { ".orch/NEXT_NONE.md": "로드맵이 모두 끝남\n" }, env: { ORCH_AUTO: "on" } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /🤖 자동 모드: 다음 계획 없음 — 로드맵이 모두 끝남/);
  const made = sent(r.calls, "POST", /^\/issues$/);
  assert.equal(made.length, 1, "계획 Issue는 만들지 않고 사람 할 일 Issue 하나만");
  assert.equal(made[0].body.title, "사람 할 일 (자동 모드)");
  assert.deepEqual(made[0].body.labels, [HUMAN_LABEL]);
  assert.match(made[0].body.body, /<!-- orch-next:v1 \{[^\n]*"none":true[^\n]*"reason":"로드맵이 모두 끝남"/);
});

// 2.246.0 재발 방지: 로드맵에 할 일이 남은 퀀트가 시키지 않은 다음 일을 계속 시작하려 했다(사용자 12-24 "지금 하던거 끝나고 새로 시작만 안하면 되는데").
test("2.246.0 plan-next 실제 실행: 진행하기로 한 프로젝트(auto: on)가 아니면 남은 단계가 있어도 계획을 만들지 않고, 로드맵의 다음 할 일 하나와 찾은 일만 아이디어함에 적는다. 모르는 값이면 아무것도 안 함", () => {
  const temp = fs.mkdtempSync(path.join(tmp, "auto-")), env = { ORCH_AUTO: "on", RUNNER_TEMP: temp };
  const foundRoute = (list) => ({ method: "GET", path: "^/issues$", query: "labels=orch%3Afound&state=all", body: list });
  const routes = (auto, found = [], human = null) => [roadmap(undefined, auto), foundRoute(found), { method: "POST", path: "^/issues/\\d+/comments$", status: 201 }, ...planNextRoutes(human)];
  const FOUND = '[{"title":"빈 값에서 멈춤","why":"a.mjs:3","how":"막기","phase":null}]', NEXT_STEP = '{"title":"다음 일","why":"w","how":"h","phase":1}', STEP = '<!-- orch-found:v1 {"from":null,"step":"1"} -->';
  const files = { ".orch/NEXT_PLAN.md": `[plan] 다음 단계 일\n\n${planBody(1, { phase: "1" })}`, ".orch/FOUND.json": FOUND, ".orch/NEXT_STEP.json": NEXT_STEP }, onlyFound = { ".orch/FOUND.json": FOUND, ".orch/NEXT_STEP.json": NEXT_STEP };
  const publish = (r, f) => { const out = runCli("plan-next.mjs", ["publish"], r, { files: f, env }); assert.equal(out.status, 0, out.out); return out; };
  const titles = (r) => sent(r.calls, "POST", /^\/issues$/).map((c) => c.body.title);
  const prompt = () => { assert.equal(runCli("plan-next.mjs", ["claude"], [], { env }).status, 0); return fs.readFileSync(path.join(temp, "plan-next-pm.md"), "utf8"); };
  const NEXT = "[idea] 로드맵 1단계: 다음 일", idea = (n, title, o = {}) => ({ number: n, title, state: "open", labels: [{ name: "orch:found" }], ...o });
  for (const auto of [null, "hold"]) {
    assert.match(runCli("plan-next.mjs", ["prepare"], routes(auto), { env }).out, /skip=false/);
    const text = prompt(); assert.doesNotMatch(text, /NEXT_PLAN/); assert.match(text, /로드맵의 다음 할 일 하나[\s\S]*/); assert.match(text, /단계 1 "첫 단계"/);
    const r = publish(routes(auto), files);
    assert.deepEqual(titles(r), [NEXT, "[idea] 빈 값에서 멈춤", "사람 할 일 (자동 모드)"], "시키지 않은 계획은 만들지 않음, 다음 할 일은 하나만");
    assert.match(sent(r.calls, "POST", /^\/issues$/)[0].body.body, /^로드맵의 다음 할 일입니다\. \*\*아직 시작하지 않았고/);
    const st = readNextState(sent(r.calls, "POST", /^\/issues$/).at(-1).body.body);
    assert.deepEqual([st.none, !!st.failAt, !!st.listAt], [true, false, true], "하루 쉼");
  }
  // 찾은 일 5개로 차 있어도 다음 할 일은 올림. 이미 열려 있으면 또 올리지 않고, 5개가 차 있으면 부르지 않음
  const five = [1, 2, 3, 4, 5].map((n) => idea(800 + n, `[idea] 일 ${n}`)), open = idea(810, "[idea] 로드맵 1단계: 하던 이야기", { body: STEP });
  assert.deepEqual(titles(publish(routes("hold", five), onlyFound)).slice(0, 2), [NEXT, "사람 할 일 (자동 모드)"]);
  assert.ok(!titles(publish(routes("hold", [open]), onlyFound)).some((t) => /로드맵 1단계/.test(t)));
  assert.match(runCli("plan-next.mjs", ["prepare"], routes("hold", [open]), { env }).out, /skip=false/); assert.doesNotMatch(prompt(), /다음 할 일 하나/);
  assert.match(runCli("plan-next.mjs", ["prepare"], routes("hold", [...five, open]), { env }).out, /결정을 기다림/);
  // 다음 할 일만 적어도 끝난 것 · 두 파일 중 하나가 깨져도 다른 쪽은 올라감 · 없는 단계면 이유를 남김 · 앞머리를 흉내 낸 찾은 일은 상한에 셈
  const put = (f, found = []) => { const r = publish(routes("hold", found), f), all = sent(r.calls, "POST", /^\/issues$/), st = readNextState(all.at(-1).body.body); return [all.slice(0, -1).map((c) => c.body.title), st.none, st.reason]; };
  assert.deepEqual(put({ ".orch/NEXT_STEP.json": NEXT_STEP }).slice(0, 2), [[NEXT], true]);
  assert.deepEqual(put({ ".orch/NEXT_STEP.json": NEXT_STEP, ".orch/FOUND.json": "[{" }).slice(0, 2), [[NEXT], false]);
  const torn = put({ ".orch/NEXT_STEP.json": "{", ".orch/FOUND.json": FOUND }); assert.deepEqual(torn.slice(0, 2), [["[idea] 빈 값에서 멈춤"], true]); assert.match(torn[2], /NEXT_STEP\.json\)을 읽지 못함/);
  assert.deepEqual(put({ ".orch/FOUND.json": JSON.stringify([1, 2, 3, 4, 5].map((n) => ({ title: `로드맵 1단계: 흉내 ${n}` }))) }, [open, ...five.slice(0, 4)])[0], ["[idea] 흉내 1"]);
  // 실제로 저장된 상태(같은 main)로 다시: 하루 안에는 쉬고, 올린 항목을 고르거나 닫으면 바로 그다음 것. 전에 '할 일 없음'으로 끝난 저장소도 첫 항목은 올림
  const saved = sent(publish(routes("hold"), onlyFound).calls, "POST", /^\/issues$/).at(-1).body, human = { number: 7, labels: [{ name: HUMAN_LABEL }], state: "open", title: saved.title, body: saved.body };
  const again = (found, h = human) => runCli("plan-next.mjs", ["prepare"], routes("hold", found, h), { env }).out;
  assert.match(again([open]), /24시간에 한 번만/);
  for (const state_reason of ["completed", "not_planned"]) assert.match(again([{ ...open, state: "closed", state_reason, closed_at: new Date(Date.now() + 1000).toISOString() }]), /skip=false/);
  assert.match(again([], { ...human, body: human.body.replace(/"listAt":"[^"]*",?/, "") }), /skip=false/);
  // 쓰는 사이 on으로 바뀜: 단계를 적은 항목은 찾은 일로 올리지 않음
  assert.deepEqual(titles(publish(routes("on"), onlyFound)).slice(0, -1), ["[idea] 빈 값에서 멈춤"]);
  // on: 계획을 만들고, 올려 둔 다음 할 일은 계획할 수 있게 목록에서 빼고 닫음(라벨도 뗌). 찾은 일은 그대로
  runCli("plan-next.mjs", ["prepare"], routes("on", [open, five[0]]), { env }); assert.doesNotMatch(prompt(), /하던 이야기/); assert.match(prompt(), /일 1/);
  const on = publish(routes("on", [open, five[0]]), files);
  assert.ok(titles(on).includes("[plan] 다음 단계 일")); assert.deepEqual(sent(on.calls, "PATCH", /^\/issues\/8\d\d$/).map((c) => [c.path, c.body.state, c.body.labels]), [["/issues/810", "closed", []]]);
  assert.match(runCli("plan-next.mjs", ["prepare"], routes("멈춤"), { env }).out, /읽지 못함/); assert.deepEqual(titles(publish(routes("멈춤"), files)), []);
});

// 2.245.0 재발 방지: 로드맵이 끝난 뒤에도 자동 모드가 검수 지적에서 일을 골라 스스로 시작했다(허브 #991, 사용자 12-24).
test("2.245.0 plan-next 실제 실행: 로드맵이 끝났으면 AI가 계획을 써도 계획 Issue를 만들지 않고 아이디어함에만, 그 뒤 하루는 부르지 않는다", () => {
  const temp = fs.mkdtempSync(path.join(tmp, "list-")), env = { ORCH_AUTO: "on", RUNNER_TEMP: temp };
  const routes = (human = null, map = roadmap([{ id: "1", status: "done" }])) => [map, ...planNextRoutes(human)];
  assert.match(runCli("plan-next.mjs", ["prepare"], routes(), { env }).out, /skip=false/);
  const ask = runCli("plan-next.mjs", ["claude"], [], { env }); assert.equal(ask.status, 0, ask.out);
  assert.doesNotMatch(fs.readFileSync(path.join(temp, "plan-next-pm.md"), "utf8"), /NEXT_PLAN/);
  const titles = (r) => sent(r.calls, "POST", /^\/issues$/).map((c) => c.body.title);
  const wrote = { ".orch/NEXT_PLAN.md": `[plan] 검수 지적 고치기\n\n${planBody(1, { phase: "1" })}`, ".orch/FOUND.json": '[{"title":"빈 값에서 멈춤","why":"a.mjs:3","how":"막기"}]' };
  const pub = runCli("plan-next.mjs", ["publish"], routes(), { files: wrote, env });
  assert.equal(pub.status, 0, pub.out);
  assert.deepEqual(titles(pub), ["[idea] 검수 지적 고치기", "[idea] 빈 값에서 멈춤", "사람 할 일 (자동 모드)"]);
  const human = { number: 7, labels: [{ name: HUMAN_LABEL }], state: "open", title: "사람 할 일 (자동 모드)", body: sent(pub.calls, "POST", /^\/issues$/).at(-1).body.body };
  const later = routes(human).map((r) => (r.path.includes("heads/main") ? { ...r, body: { object: { sha: "b".repeat(40) } } } : r));
  assert.match(runCli("plan-next.mjs", ["prepare"], later, { env }).out, /24시간에 한 번만/);
  // 남은 단계가 있어도 다른 단계를 적은 계획은 만들지 않음. 맞는 단계면 만들고, 함께 찾은 일은 목록으로
  assert.deepEqual(titles(runCli("plan-next.mjs", ["publish"], planNextRoutes(), { files: { ...wrote, ".orch/NEXT_PLAN.md": wrote[".orch/NEXT_PLAN.md"].replace('"phase":"1"', '"phase":"9"') }, env }))[0], "[idea] 검수 지적 고치기");
  assert.deepEqual(titles(runCli("plan-next.mjs", ["publish"], planNextRoutes(), { files: wrote, env })), ["[idea] 빈 값에서 멈춤", "[plan] 검수 지적 고치기", "사람 할 일 (자동 모드)"]);
  // 남은 단계가 있는데 쓸 계획이 안 나오면(제목 틀림·단계 빠짐·다른 단계) 찾은 일이 있어도 '할 일 없음'이 아니라 실패로 적어 다시 부름
  const stateOf = (r) => readNextState(sent(r.calls, "POST", /^\/issues$/).at(-1).body.body);
  for (const [plan, found] of [[`제목 없음\n\n${planBody(1, { phase: "1" })}`, true], [`[plan] 일\n\n${planBody(1)}`, false], [`[plan] 일\n\n${planBody(1, { phase: "9" })}`, true], ["", true]]) {
    const r = runCli("plan-next.mjs", ["publish"], planNextRoutes(), { files: { ".orch/NEXT_PLAN.md": plan, ...(found ? { ".orch/FOUND.json": wrote[".orch/FOUND.json"] } : {}) }, env });
    const st = stateOf(r); assert.deepEqual([st.none, !!st.failAt, st.failCount], [false, true, 1], `${plan.slice(0, 20)} ${r.out}`);
    if (found) assert.ok(titles(r).includes("[idea] 빈 값에서 멈춤"));
  }
  // #998 검수 지적: 찾은 일만 적는 실행 — 하나도 못 올렸으면 실패(하루 쉬지 않음), 빈 목록은 '찾은 일 없음', 깨진 글·파일 없음은 실패
  const down = { method: "POST", path: "^/issues$", status: 500 }, locked = { method: "POST", path: "^/labels$", status: 403 };
  const human0 = { number: 7, labels: [{ name: HUMAN_LABEL }], state: "open", title: "사람 할 일 (자동 모드)", body: "" };
  const listRun = (files, extra = []) => { const r = runCli("plan-next.mjs", ["publish"], [...extra, ...routes(human0)], { files, env }); assert.equal(r.status, 0, r.out); const st = readNextState(sent(r.calls, "PATCH", /^\/issues\/7$/).at(-1).body.body); return [st.none, !!st.failAt, !!st.listAt, st.reason]; };
  const F = (text) => ({ ".orch/FOUND.json": text }), found1 = F(wrote[".orch/FOUND.json"]), planOnly = { ".orch/NEXT_PLAN.md": wrote[".orch/NEXT_PLAN.md"] };
  assert.deepEqual(listRun(found1), [true, false, true, "저절로 할 로드맵 단계 없음 — 찾은 일 1개"]);
  for (const bad of [down, locked]) for (const files of [found1, { ...found1, ".orch/NEXT_NONE.md": "없음" }]) assert.deepEqual(listRun(files, [bad]), [false, true, false, "찾은 일을 아이디어함에 올리지 못함"]);
  assert.deepEqual(listRun(planOnly, [down]).slice(0, 3), [false, true, false], "쓴 계획을 올리지 못함");
  assert.deepEqual(listRun(planOnly).slice(0, 3), [true, false, true]);
  assert.deepEqual(listRun(F("[]")), [true, false, true, "저절로 할 로드맵 단계 없음 — 찾은 일 없음"]);
  for (const files of [F("[{"), {}, { ...F("[{"), ".orch/NEXT_NONE.md": "적음" }, { ...F('{"items":[{"title":"가"}]}'), ".orch/NEXT_NONE.md": "적음" }]) assert.deepEqual(listRun(files).slice(0, 3), [false, true, false]);
  // Claude 한도에 걸려 끝났으면 찾은 일이 있어도 풀리는 시각까지 쉼(남은 단계가 있는 실행, 올리기까지 실패한 목록 실행 모두)
  const log = path.join(temp, "claude-execution-output.json"), resetsAt = Math.floor(Date.now() / 1000) + 4 * 3600;
  fs.writeFileSync(log, JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt, rateLimitType: "five_hour" } }]));
  for (const rs of [planNextRoutes(human0), [down, ...routes(human0)]]) {
    const r = runCli("plan-next.mjs", ["publish"], rs, { files: found1, env }), st = readNextState(sent(r.calls, "PATCH", /^\/issues\/7$/).at(-1).body.body);
    assert.deepEqual([st.none, Date.parse(st.limitUntil) > Date.now() + 3 * 3600_000, st.failAt], [false, true, undefined], r.out);
  }
  fs.rmSync(log);
  assert.deepEqual(listRun({ ".orch/NEXT_NONE.md": "적을 일 없음" }).slice(0, 3), [true, false, true]);
  // 하루 상한 0이나 음수면 스스로 계획을 쓰지 않음(전에는 0이 기본값 8로 읽혔다). 빈 값·글자는 기본값
  for (const [v, skip] of [["0", true], ["-1", true], [" 0 ", true], ["", false], ["글자", false], ["3", false]]) assert.equal(/하루 상한\(0\)에 닿음/.test(runCli("plan-next.mjs", ["prepare"], planNextRoutes(), { env: { ...env, ORCH_DAILY_PLANS: v } }).out), skip, v);
  assert.deepEqual(titles(runCli("plan-next.mjs", ["publish"], planNextRoutes(), { files: wrote, env: { ...env, ORCH_DAILY_PLANS: "0" } })), []);
  // 로드맵을 못 읽으면 쓰지도 올리지도 않음
  const blind = { method: "GET", path: "^/contents/docs/roadmap\\.json$", status: 500 };
  assert.match(runCli("plan-next.mjs", ["prepare"], routes(null, blind), { env }).out, /skip: docs\/roadmap\.json을 읽지 못함/);
  assert.deepEqual(titles(runCli("plan-next.mjs", ["publish"], routes(null, blind), { files: wrote, env })), []);
});

test("2.263.0 [순서·잘림] plan-review publish 실제 실행: AI 없는 감사 도중 본문이 보통 계획으로 바뀌거나 깨져도 짧은 길로 읽지 않는다(2.266.0: 바뀐 본문은 판정하지 않고 다시 감사)", () => {
  const bad = planBody(1, { steps: [{ id: 1, title: "t", task: "고친다", done_when: ["ok"], stop_if: [], paths: [".github/workflows/x.yml"] }] });
  const run = (body, hash, labels = []) => {
    const temp = fs.mkdtempSync(path.join(tmp, "audit-")), out = path.join(temp, "out.txt"); fs.writeFileSync(out, "");
    const r = runCli("plan-review.mjs", ["publish"], [{ method: "GET", path: "^/issues/5$", body: { number: 5, title: "[plan] 일", state: "open", user: { login: "o" }, labels, body } }, { method: "GET", path: "^/issues/5/comments$", body: [] }, { method: "POST", path: "^/issues/5/", status: 201 }],
      { env: { ORCH_AUTO: "on", ISSUE: "5", GITHUB_TOKEN: "t", RUNNER_TEMP: temp, GITHUB_OUTPUT: out, ROUND: "1", HASH: hash, REVIEWER: "mechanical", CLAUDE_RAN: "false" } });
    return { text: sent(r.calls, "POST", /comments$/)[0].body.body, next: /next<<(\S+)\n(\w+)\n\1/.exec(fs.readFileSync(out, "utf8"))?.[2] };
  };
  const changed = run(bad, "감사할 때의 지문"), broken = run("```json\n{,\n```", "x"), short = run(bad, planHash(C.parsePlan(bad).plan));
  assert.deepEqual([changed.next, /본문이 바뀌어 다시 감사/.test(changed.text), /짧은 길|"short"/.test(changed.text)], ["none", true, false]);
  // 판정하지 않은 라운드는 횟수로도 '이미 감사함'으로도 세지 않는다: 바뀐 본문도, 되돌린 본문도 1라운드부터 본다
  const back = run(bad, planHash(C.parsePlan(planBody(1)).plan)), said = [{ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, body: back.text }];
  assert.deepEqual(previousReviews(said), []); assert.doesNotMatch(back.text, /화면 시안|감사 실패/);
  assert.deepEqual(previousReviews([{ ...said[0], body: broken.text }]), [], "본문이 깨진 때도");
  for (const body of [bad, planBody(1)]) { const d = decide({ issue: { number: 5, title: "[plan] 일", state: "open", user: { login: "o" }, labels: [], body }, comments: said, env: { ORCH_OPUS: "on" }, hasCodexKey: false }); assert.deepEqual([d.skip, d.round, d.reviewer], [false, 1, "claude"], d.reason); }
  assert.deepEqual([broken.next, /읽을 수 없게 바뀌었습니다: 계획 JSON[\s\S]*고치면 처음부터 감사/.test(broken.text), /짧은 길|"short"|바뀐 본문을 처음부터/.test(broken.text)], ["none", true, false], "읽을 수 없으면 오류를 알려 준다");
  const off = run(bad, "x", [{ name: "orch:cancel" }]); assert.deepEqual([off.next, /취소됐거나 닫힌/.test(off.text), /처음부터 감사/.test(off.text)], ["none", true, false]);
  assert.deepEqual([short.next, /"short":true/.test(short.text)], ["go", true]);
});

test("2.269.0 [설정·실패·순서] plan-review judge → prepare 실제 실행: 짧은 길 후보만 묻고, 위험하지 않다는 답이 지금 본문의 것일 때만 감사를 건너뛴다", () => {
  const steps = (o = {}) => [{ id: 1, title: "t", task: "고친다", done_when: ["ok"], stop_if: [], paths: ["src/a.mjs"], ...o }], plan = planBody(1, { steps: steps() });
  const run = (cmd, body, { temp = fs.mkdtempSync(path.join(tmp, "judge-")), ...env } = {}) => {
    const out = path.join(temp, `out-${cmd}.txt`); fs.writeFileSync(out, "");
    const r = runCli("plan-review.mjs", [cmd], [{ method: "GET", path: "^/issues/5$", body: { number: 5, title: "[plan] 일", state: "open", user: { login: "o" }, labels: [], body } }, { method: "GET", path: "^/issues/5/comments$", body: [] }, { method: "POST", path: "^/issues/5/", status: 201 }],
      { env: { ORCH_SHORT: "on", ORCH_CODEX: "off", ISSUE: "5", GITHUB_TOKEN: "t", RUNNER_TEMP: temp, GITHUB_OUTPUT: out, ...env } });
    const text = fs.readFileSync(out, "utf8"), get = (k) => new RegExp(`^${k}<<(\\S+)\\n([\\s\\S]*?)\\n?\\1$`, "m").exec(text)?.[2]; return { r, temp, get };
  };
  // 묻는 때: 켜져 있고 코드로 아는 막을 이유가 없고 큰 모델이 켜져 있을 때만
  for (const [name, body, env, want] of [["후보", plan, {}, "true"], ["꺼 둠", plan, { ORCH_SHORT: "" }, "false"], ["엔진 파일", planBody(1, { steps: steps({ paths: [".github/workflows/x.yml"] }) }), {}, "false"], ["시안", planBody(1, { kind: "mockup" }), {}, "false"], ["큰 모델 끔", plan, { ORCH_OPUS: "off" }, "false"], ["본문 깨짐", "```json\n{,\n```", {}, "false"]]) {
    const j = run("judge", body, env); assert.equal(j.get("judge"), want, `${name}: ${j.r.out}`); assert.equal(fs.existsSync(path.join(j.temp, "short-judge.md")), want === "true", name);
  }
  const answer = (result, { body = plan, later = body, ...env } = {}) => {
    const j = run("judge", body); if (result !== null) fs.writeFileSync(path.join(j.temp, "short-judge.json"), JSON.stringify({ is_error: false, result }));
    const p = run("prepare", later, { temp: j.temp, JUDGE: j.get("judge"), JUDGE_HASH: j.get("hash"), ...env }); return [p.get("reviewer"), p.get("not_short") ?? ""];
  };
  assert.deepEqual(answer('{"risky":[]}'), ["mechanical", ""]);
  assert.deepEqual(answer('{"risky":[{"kind":"money","quote":"주문을 두 배로"}]}'), ["claude", "돈·주문: 주문을 두 배로"]);
  for (const [name, a] of [["파일 없음", answer(null)], ["못 읽는 답", answer("음")], ["그사이 본문이 바뀜", answer('{"risky":[]}', { later: planBody(1, { goal: "다른 일", steps: steps() }) })]]) assert.deepEqual(a, ["claude", "위험한 일인지 가르지 못함"], name);
  assert.deepEqual(answer('{"risky":[]}', { JUDGE: "" }), ["claude", ""], "묻지 않았으면 짧은 길이 아니다");
  // 왜 보통 길로 갔는지는 감사 글에 한 줄로 남고, 계획에서 따온 말이 표시나 부름이 되지 않는다
  const temp = fs.mkdtempSync(path.join(tmp, "judge-")), hash = planHash(C.parsePlan(plan).plan); fs.writeFileSync(path.join(temp, "codex-plan-review.json"), JSON.stringify({ verdict: "OK", summary: "s", findings: [] }));
  const said = sent(run("publish", plan, { temp, ROUND: "1", HASH: hash, REVIEWER: "codex", CLAUDE_RAN: "false", NOT_SHORT: "저장된 자료 지우기: <!-- orch:x --> @o 지운다" }).r.calls, "POST", /comments$/)[0].body.body;
  assert.match(said, /짧은 길로 만들지 않고 감사합니다: 저장된 자료 지우기: !-- orch:x -- o 지운다$/);
  assert.equal(previousReviews([{ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, body: said }]).length, 1);
});

test("2.245.0 plan-review 실제 실행: 자동 계획은 로드맵 단계를 보여 주고 답을 받는다 — 답이 없으면 판정 없음, 로드맵을 못 읽으면 실패로 끝남, 시작은 로드맵 일일 때만", () => {
  const it = (extra, own = true) => ({ number: 5, title: "[plan] 일", state: "open", user: { login: "o" }, labels: [], body: `${own ? PLAN_MARK : ""}\n${planBody(1, extra)}` });
  const review = (inRoadmap) => ({ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, body: writeMarker("plan-review", { round: 1, hash: "h", verdict: "OK", reviewer: "claude", findings: [], inRoadmap }) });
  const run = (cmd, issue, { map = roadmap(), comments = [], answer = null } = {}) => {
    const temp = fs.mkdtempSync(path.join(tmp, "audit-")), out = path.join(temp, "out.txt"); fs.writeFileSync(out, "");
    const r = runCli("plan-review.mjs", [cmd], [map, { method: "GET", path: "^/issues/5$", body: issue }, { method: "GET", path: "^/issues/5/comments$", body: comments }, { method: "POST", path: "^/issues/5/", status: 201 }, ...planNextRoutes()],
      { files: answer ? { ".orch/PLAN_REVIEW.json": JSON.stringify(answer) } : {}, env: { ORCH_AUTO: "on", ISSUE: "5", GITHUB_TOKEN: "t", RUNNER_TEMP: temp, GITHUB_OUTPUT: out, ROUND: "1", HASH: "h", REVIEWER: "claude", CLAUDE_RAN: "true" } });
    return { ...r, set: fs.readFileSync(out, "utf8"), schema: fs.existsSync(path.join(temp, "plan-review-schema.json")) ? fs.readFileSync(path.join(temp, "plan-review-schema.json"), "utf8") : "" };
  };
  const mine = run("prepare", it({ phase: "1" })), asked = run("prepare", it({}, false), { map: { ...roadmap(), status: 500 } });
  assert.match(mine.set, /단계 1 "첫 단계" \(doing\): 할 일/); assert.match(mine.schema, /in_roadmap/);
  assert.equal(asked.status, 0, asked.out); assert.doesNotMatch(asked.set + asked.schema, /in_roadmap/);
  assert.notEqual(run("prepare", it({ phase: "1" }), { map: { ...roadmap(), status: 500 } }).status, 0);
  const ok = { verdict: "OK", summary: "s", findings: [] }, next = (r) => /next<<(\S+)\n(\w+)\n\1/.exec(r.set)?.[2];
  assert.equal(next(run("publish", it({ phase: "1" }), { answer: { ...ok, in_roadmap: true } })), "go");
  const mute = run("publish", it({ phase: "1" }), { answer: ok });
  assert.equal(next(mute), "none"); assert.match(sent(mute.calls, "POST", /comments$/)[0].body.body, /in_roadmap\) 답하지 않음/);
  assert.equal(next(run("publish", it({}, false), { answer: ok })), "go", "시킨 계획은 묻지 않음");
  const fix = { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "high", body: "틀림" }], in_roadmap: false };
  assert.equal(next(run("publish", it({}, false), { answer: fix })), "revise", "시킨 계획에 묻지 않은 답이 섞여 와도 고치기를 건너뛰지 않음");
  const go = (r) => sent(r.calls, "POST", /^\/issues\/5\/labels$/).length;
  assert.equal(go(run("start", it({ phase: "1" }), { comments: [review(true)] })), 1);
  assert.equal(go(run("start", it({}, false))), 1);
  const off = run("start", it({ phase: "1" }), { comments: [review(false)] });
  assert.equal(off.status, 0, off.out); assert.equal(go(off), 0);
  assert.equal(sent(off.calls, "PATCH", /^\/issues\/5$/)[0].body.state, "closed");
  const blind = run("start", it({ phase: "1" }), { map: { ...roadmap(), status: 500 }, comments: [review(true)] });
  assert.notEqual(blind.status, 0); assert.equal(go(blind), 0);
});

test("2.200.0 [토큰] plan-next: '할 일 없음'을 남길 때 AI가 본 때의 지문을 같이 적고, main만 바뀐 다음 차례는 AI를 부르지 않는다", () => {
  const temp = path.join(tmp, "next-source");
  fs.mkdirSync(temp, { recursive: true });
  const docs = (sha) => ({ method: "GET", path: "^/git/trees/[0-9a-f]+:docs$", body: { tree: [{ path: "PM_HANDOFF.md", sha }, { path: "roadmap.json", sha: "r1" }] } });
  const env = { ORCH_AUTO: "on", RUNNER_TEMP: temp };
  const first = runCli("plan-next.mjs", ["prepare"], [docs("h1"), ...planNextRoutes()], { env });
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /skip=false/);
  const pub = runCli("plan-next.mjs", ["publish"], [docs("h2"), ...planNextRoutes()], { files: { ".orch/NEXT_NONE.md": "로드맵이 모두 끝남\n" }, env });
  const human = { number: 7, labels: [{ name: HUMAN_LABEL }], state: "open", title: "사람 할 일 (자동 모드)", body: sent(pub.calls, "POST", /^\/issues$/)[0].body.body };
  assert.match(human.body, /"seenAt":"20\d\d-/, "AI가 보기 시작한 때도 남김(보는 사이 닫힌 PR을 놓치지 않게)");
  assert.match(runCli("plan-next.mjs", ["prepare"], [docs("h1"), ...planNextRoutes(human)], { env }).out, /main 이 바뀌지 않음/);
  const later = planNextRoutes(human).map((r) => (r.path.includes("heads/main") ? { ...r, body: { object: { sha: "b".repeat(40) } } } : r));
  const same = runCli("plan-next.mjs", ["prepare"], [docs("h1"), ...later], { env });
  assert.match(same.out, /\[plan-next\] skip: 할 일 없음으로 끝난 뒤 고를 자리/);
  const moved = runCli("plan-next.mjs", ["prepare"], [docs("h2"), ...later], { env });
  assert.match(moved.out, /skip=false/, "쓰는 동안 바뀐 인수인계는 새 일로 봄");
  const unread = runCli("plan-next.mjs", ["prepare"], later, { env });
  assert.equal(unread.status, 0, unread.out);
  assert.match(unread.out, /skip=false/, "docs를 못 읽으면 예전처럼 다시 봄");
  const cut = docs("h1");
  cut.body.truncated = true;
  assert.match(runCli("plan-next.mjs", ["prepare"], [cut, ...later], { env }).out, /skip=false/, "잘린 목록은 못 읽은 것으로 봄");
  // 최근 만든 100개 밖의 것: 방금 닫힌 오래된 계획·PR은 최근 닫힌 목록으로 읽고, 못 읽으면 쉬지 않는다
  const next = (query, status, body, h = human) => runCli("plan-next.mjs", ["prepare"], [docs("h1"), { method: "GET", path: "^/issues$", query, status, body }, ...planNextRoutes(h).map((r) => (r.path.includes("heads/main") ? later.find((x) => x.path === r.path) : r))], { env }).out;
  assert.match(next("labels=orch%3Ahealth", 200, [{ number: 2, title: "[health] x", author_association: "OWNER", state: "open", labels: [], body: "🔴 배포 실패" }]), /skip: 할 일 없음으로 끝난 뒤/, "2.245.0: 실패 알림에서는 계획을 고르지 않으므로 다시 쓰지 않음");
  assert.match(next("state=closed&sort=updated", 404, {}), /최근 닫힌 목록 읽기 실패[\s\S]*skip=false/);
  assert.match(next("state=closed&sort=updated", 200, [{ number: 3, title: "[plan] 오래된 계획", state: "closed", closed_at: "2026-12-23T01:00:00Z", labels: [], body: "" }]), /skip=false/);
});

test("2.200.0 plan-next: AI가 쓰는 사이 고를 자리가 바뀌거나 사람이 할 일을 체크하면 다음 차례에 다시 보고, main만 바뀌었으면 쉰다", () => {
  const human = (lines, state = {}) => ({ number: 7, labels: [{ name: HUMAN_LABEL }], state: "open", title: "사람 할 일 (자동 모드)", body: `## 사람 할 일\n\n${lines.join("\n")}\n\n${humanBody("", { state })}` });
  const main = (routes, c) => routes.map((r) => (r.path.includes("heads/main") ? { ...r, body: { object: { sha: c.repeat(40) } } } : r));
  const doc = (sha) => ({ method: "GET", path: "^/git/trees/[0-9a-f]+:docs$", body: { tree: [{ path: "PM_HANDOFF.md", sha }] } }), docs = doc("h1");
  const round = (name, atPublish, lines) => {
    const temp = path.join(tmp, name); fs.mkdirSync(temp, { recursive: true });
    const env = { ORCH_AUTO: "on", RUNNER_TEMP: temp };
    runCli("plan-next.mjs", ["prepare"], [docs, ...main(planNextRoutes(human(["- [ ] 가", "- [ ] 나"])), "a")], { env });
    const pub = runCli("plan-next.mjs", ["publish"], [docs, ...main(planNextRoutes(human(lines)), atPublish)], { files: { ".orch/NEXT_NONE.md": "할 일 없음\n", ".orch/HUMAN_TODO.md": "- 다\n" }, env });
    const body = sent(pub.calls, "PATCH", /^\/issues\/7$/)[0].body.body;
    return (c, d = docs) => runCli("plan-next.mjs", ["prepare"], [d, ...main(planNextRoutes({ ...human([]), body }), c)], { env }).out;
  };
  const same = round("nx-same", "a", ["- [ ] 가", "- [ ] 나"]);
  assert.match(same("a"), /main 이 바뀌지 않음/);
  assert.match(same("b"), /고를 자리/);
  const during = round("nx-main", "b", ["- [ ] 가", "- [ ] 나"]);
  assert.match(during("b"), /고를 자리.*그대로/, "쓰는 사이 main만 바뀌었으면 고를 자리로 판단해 쉼");
  assert.match(during("b", doc("h2")), /skip=false/, "쓰는 사이 인수인계도 바뀌었으면 다시 봄");
  assert.match(round("nx-todo", "a", ["- [x] 가", "- [ ] 나"])("b"), /skip=false/, "쓰는 사이 사람이 체크함");
});

test("2.200.0 plan-next claude: 긴 인수인계를 실제로 읽어 정리 규칙을 지시문에 넣는다", () => {
  const ask = (n) => {
    const temp = path.join(tmp, `nx-long-${n}`); fs.mkdirSync(temp, { recursive: true });
    fs.writeFileSync(path.join(temp, "plan-next-roadmap.json"), JSON.stringify({ phases: [{ id: "1", title: "t", status: "doing", note: "" }], found: [] }));
    const r = runCli("plan-next.mjs", ["claude"], [], { files: { "docs/PM_HANDOFF.md": "가".repeat(n) }, env: { RUNNER_TEMP: temp } });
    assert.equal(r.status, 0, r.out);
    return fs.readFileSync(path.join(temp, "plan-next-pm.md"), "utf8");
  };
  assert.match(ask(30_001), /긴 인수인계 정리/);
  assert.doesNotMatch(ask(30_000), /긴 인수인계 정리/);
});

test("2.200.0 plan-revise publish: 반영 기록이 다음 감사까지 전해지고, 고칠 것이 없으면(빈 칸만 다름) 바로 시작한다", async () => {
  const { reviewComment, decide, reviewPrompt } = await import("./plan-review.mjs");
  const plan = { goal: "g", steps: [1, 2, 3].map((id) => ({ id, title: "t", task: `일 ${id}`, done_when: ["d"] })) };
  const it = { number: 5, state: "open", title: "[plan] x", labels: [], user: { login: "o" }, body: "```json\n" + JSON.stringify(plan) + "\n```" };
  const audit = { user: { id: 41898282, type: "Bot", login: "github-actions[bot]" }, created_at: "2026-12-23T00:00:00Z", body: reviewComment({ round: 1, hash: "h", reviewer: "claude", review: { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "high", body: "지적" }] } }) };
  const routes = [{ method: "GET", path: "^/issues/5$", body: it }, { method: "GET", path: "^/issues/5/comments$", body: [audit] }, { method: "PATCH", path: "^/issues/5$", body: {} }, { method: "POST", path: "^/issues/5/(comments|labels)$", status: 201, body: {} }];
  const run = (out) => runCli("plan-revise.mjs", ["publish"], routes, { files: { ".orch/PLAN_REVISED.json": JSON.stringify(out), ".orch/PLAN_REVISE_NOTES.md": "- 지적 1 → 스텝 1의 할 일을 고침" }, env: { ISSUE: "5", ORCH_AUTO: "on" } });
  const r = run({ ...plan, steps: plan.steps.map((x) => (x.id === 1 ? { ...x, task: "새 일" } : x)) });
  assert.equal(r.status, 0, r.out);
  assert.ok(sent(r.calls, "POST", /comments$/)[0], r.out + JSON.stringify(r.calls));
  const note = sent(r.calls, "POST", /comments$/)[0].body.body;
  assert.match(note, /스텝 1의 할 일을 고침/);
  assert.equal(sent(r.calls, "POST", /labels$/).length, 0);
  const next = { ...it, body: sent(r.calls, "PATCH", /^\/issues\/5$/)[0].body.body };
  const d = decide({ issue: next, comments: [audit, { user: { login: "o", type: "User" }, body: note }], env: { GITHUB_REPOSITORY: "o/r", ORCH_OPUS: "true" }, hasCodexKey: false });
  assert.match(reviewPrompt({ plan: d.plan, round: 2, previous: d.previous, reviewer: "claude" }), /스텝 1의 할 일을 고침/);
  const none = run({ ...plan, model: null });
  assert.equal(sent(none.calls, "PATCH", /^\/issues\/5$/).length, 0, "본문을 다시 쓰지 않음");
  assert.deepEqual(sent(none.calls, "POST", /labels$/)[0].body.labels, ["orch:go"]);
});

test("2.237.0 [순서·실패] plan-revise publish가 시작 라벨을 못 붙이고 실패해도, 댓글에 적은 지문으로 순찰이 '시작 대기'임을 앎 — 마지막 라운드에 고친 경우·안 고친 경우", async () => {
  const { reviewComment, planHash } = await import("./plan-review.mjs"), { startPending } = await import("./reconcile.mjs");
  const plan = { goal: "g", phase: 1, steps: [1, 2, 3].map((id) => ({ id, title: "t", task: `일 ${id}`, done_when: ["d"] })) }, before = "```json\n" + JSON.stringify(plan) + "\n```";
  const it = { number: 5, state: "open", title: "[plan] x", labels: [], user: { login: "o" }, body: before }, audit = (round) => ({ user: { id: 41898282, type: "Bot", login: "github-actions[bot]" }, created_at: `2026-12-2${round}T00:00:00Z`, body: reviewComment({ round, hash: `h${round}`, reviewer: "claude", review: { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "high", body: "지적" }] } }) });
  const routes = [{ method: "GET", path: "^/issues/5$", body: it }, { method: "GET", path: "^/issues/5/comments$", body: [audit(1), audit(2), audit(3)] }, { method: "PATCH", path: "^/issues/5$", body: {} }, { method: "POST", path: "^/issues/5/comments$", status: 201, body: {} }, { method: "POST", path: "^/issues/5/labels$", status: 422, body: { message: "Validation Failed" } }];
  for (const task of ["새 일", "일 1"]) {
    const r = runCli("plan-revise.mjs", ["publish"], routes, { files: { ".orch/PLAN_REVISED.json": JSON.stringify({ ...plan, steps: plan.steps.map((x) => (x.id === 1 ? { ...x, task } : x)) }), ".orch/PLAN_REVISE_NOTES.md": "- 고침" }, env: { ISSUE: "5", ORCH_AUTO: "on" } });
    assert.notEqual(r.status, 0, "라벨에서 실패"); const saved = sent(r.calls, "PATCH", /^\/issues\/5$/)[0]?.body.body ?? before; assert.equal(saved !== before, task === "새 일");
    const note = { user: { login: "o" }, created_at: "2026-12-24T00:00:00Z", body: sent(r.calls, "POST", /comments$/)[0].body.body }, of = (b) => planHash(C.parsePlan(b).plan);
    assert.equal(startPending([note], "o", 3, of(saved), []), true, note.body); if (saved !== before) assert.equal(startPending([note], "o", 3, of(before), []), false);
  }
});

test("2.203.0 plan-revise: 고친 곳을 넣어 올리고, 맞지 않으면 쓰지 않고 계획 전체를 쓰는 방식으로 한 번만 다시 부르고, 그 사이 바뀐 계획은 덮어쓰지 않는다", async () => {
  const { reviewComment, planHash } = await import("./plan-review.mjs");
  const mk = (n, o = {}) => ({ ...o, goal: "g", steps: Array.from({ length: n }, (_, i) => ({ id: i + 1, title: `t${i + 1}`, task: `일 ${i + 1}`, done_when: ["d"] })) });
  const it = (plan, note = "") => ({ number: 5, state: "open", title: "[plan] x", labels: [], user: { login: "o" }, body: `${note}\n\`\`\`json\n${JSON.stringify(plan)}\n\`\`\`` });
  const fix = { partial: true, edits: [{ step: 1, field: "task", find: "일 1", replace: "새 일" }] }, miss = { partial: true, edits: [{ step: 1, field: "task", find: "없는 글", replace: "x" }] };
  const AGAIN = "/actions/workflows/plan-revise.yml/dispatches", NOTE = "/issues/5/comments", GO = "/issues/5/labels";
  const go = ({ round = 1, before = it(mk(3)), after = before, out = fix, mode = "false", hash = "h", down = false }) => {
    const audit = { user: { id: 41898282, type: "Bot", login: "github-actions[bot]" }, created_at: "2026-12-23T00:00:00Z", body: reviewComment({ round, hash, reviewer: "claude", review: { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "high", body: "지적" }] } }) };
    const env = { ISSUE: "5", ORCH_AUTO: "on", RUNNER_TEMP: fs.mkdtempSync(path.join(tmp, "revise-")), GITHUB_TOKEN: "wf", REVISE_MODE: mode, ORCH_REDISPATCH_WAIT_MS: "0" };
    const routes = (issue) => [{ method: "GET", path: "^/issues/5$", body: issue }, { method: "GET", path: "^/issues/5/comments$", body: [audit] }, { method: "PATCH", path: "^/issues/5$", body: {} }, ...(down ? [{ method: "POST", path: AGAIN, status: 503, body: {} }] : []), { method: "POST", path: `^(${NOTE}|${GO}|${AGAIN})$`, status: 201, body: {} }];
    const prep = runCli("plan-revise.mjs", ["prepare"], routes(before), { env });
    assert.match(prep.out, /skip=false/, prep.out);
    const r = runCli("plan-revise.mjs", ["publish"], routes(after), { files: { ".orch/PLAN_REVISED.json": JSON.stringify(out), ".orch/PLAN_REVISE_NOTES.md": "- 고침" }, env });
    assert.equal(r.status, 0, r.out);
    const again = sent(r.calls, "POST", /dispatches$/)[0], patch = sent(r.calls, "PATCH", /^\/issues\/5$/)[0]?.body.body;
    return { asked: fs.readFileSync(path.join(env.RUNNER_TEMP, "plan-revise-prompt.md"), "utf8"), plan: patch ? C.parsePlan(patch).plan : null, posts: sent(r.calls, "POST", /./).map((c) => c.path), again: again?.body.inputs, auth: again?.auth, note: sent(r.calls, "POST", /comments$/)[0]?.body.body };
  };
  const seen = (x) => [x.plan?.steps[0].task ?? null, x.posts, x.again?.final ?? null];
  assert.deepEqual(seen(go({})), ["새 일", [NOTE], null], "고친 본문이 다음 감사를 연다");
  assert.deepEqual(seen(go({ round: 3 })), ["새 일", [NOTE, GO], null], "마지막 라운드는 바로 시작");
  assert.deepEqual(seen(go({ out: { partial: true } })), [null, [NOTE, GO], null], "고칠 것이 없으면 바로 시작");
  // 맞지 않으면 쓰지도 시작하지도 않고 다시 부름. 다시 부른 실행은 전체를 쓰고, 또 맞지 않으면 되풀이하지 않는다
  for (const round of [1, 3]) {
    const x = go({ round, out: miss });
    assert.deepEqual([seen(x), x.auth, x.again.issue], [[null, [AGAIN], "whole"], "Bearer wf", "5"], "BOT_PAT에는 Actions 권한이 없음");
  }
  assert.match(go({}).asked, /"partial":true/);
  const whole = go({ mode: "whole", out: { ...mk(4), context: "넣고 뺌" } });
  assert.doesNotMatch(whole.asked, /"partial"/);
  assert.deepEqual([whole.plan.steps.length, whole.posts], [4, [NOTE]]);
  const twice = go({ mode: "whole", out: miss });
  assert.deepEqual(seen(twice), [null, [NOTE], null]);
  assert.match(twice.note, /⚠️ 고친 계획을 쓰지 못했습니다: goal이 비어[\s\S]*사람이 확인/);
  // 다시 부르지 못하면(세 번) 조용히 서 있지 않고 예전처럼 알린다
  const lost = go({ out: miss, down: true });
  assert.deepEqual(seen(lost), [null, [AGAIN, AGAIN, AGAIN, NOTE], "whole"]);
  assert.match(lost.note, /⚠️ 고친 계획을 쓰지 못했습니다/);
  assert.deepEqual(seen(go({ round: 3, out: miss, down: true }))[1], [AGAIN, AGAIN, AGAIN, NOTE, GO]);
  const stuck = go({ round: 3, after: it(mk(2)), down: true });
  assert.deepEqual([stuck.posts, stuck.note.startsWith("<!-- orch:pm-auto -->")], [[AGAIN, AGAIN, AGAIN, NOTE], false], "반영 표시가 아니라 다시 실행하면 이어짐");
  // 그 사이 사람이 계획을 바꿈: 라운드가 남았으면 바뀐 본문이 감사를 열고, 감사가 안 열리는 경우(마지막 라운드·감사받은 글로 되돌림·단계만 바꿈)는 다시 부름
  const hash = planHash(C.parsePlan(it(mk(3)).body).plan);
  assert.deepEqual(seen(go({ after: it(mk(2)) })), [null, [], null]);
  assert.deepEqual(seen(go({ round: 3, after: it(mk(2)) })), [null, [AGAIN], "true"]);
  assert.deepEqual(seen(go({ before: it(mk(2)), after: it(mk(3)), hash })), [null, [AGAIN], "false"]);
  assert.deepEqual(seen(go({ before: it(mk(3, { phase: "1" })), after: it(mk(3, { phase: "2" })), hash })), [null, [AGAIN], "false"]);
  assert.deepEqual(seen(go({ after: it(mk(3), "사람이 앞글만 고침") })), ["새 일", [NOTE], null], "계획이 그대로면 반영");
  // 워크플로가 토큰과 방식을 두 단계에 넘긴다
  const wf = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-plan-revise.yml"), "utf8"), envOf = (cmd) => wf.slice(wf.indexOf(`plan-revise.mjs" ${cmd}`)).split("- name:")[0];
  for (const cmd of ["prepare", "publish"]) assert.match(envOf(cmd), /REVISE_MODE: \$\{\{ inputs\.final \}\}/);
  assert.match(envOf("publish"), /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
});

test("경로 점검(12-13) A4: plan-next publish — 계획 쓰기 실패는 첫 번째면 10분, 3시간 안 연속이면 60분 뒤 다시", () => {
  const bad = { ".orch/NEXT_PLAN.md": "계획을 쓰지 못했습니다 (한도)\n" };
  const first = runCli("plan-next.mjs", ["publish"], planNextRoutes(), { files: bad, env: { ORCH_AUTO: "on" } });
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /🤖 자동 모드: 다음 계획 작성 실패\(1번째\) — .* \(10분 뒤 다시 시도\)/);
  assert.match(sent(first.calls, "POST", /^\/issues$/)[0].body.body, /"failCount":1/);

  // 30분 전 첫 실패(쉬는 10분은 지남)가 적힌 사람 할 일 Issue가 있으면 두 번째 실패로 세고 기존 Issue를 고친다
  const prevFail = new Date(Date.now() - 30 * 60_000).toISOString();
  const human = { number: 41, title: "사람 할 일 (자동 모드)", labels: [{ name: HUMAN_LABEL }], state: "open",
    body: humanBody("", { todos: [], state: { none: false, at: prevFail, mainSha: "a".repeat(40), failAt: prevFail, failCount: 1, reason: "x" } }) };
  const second = runCli("plan-next.mjs", ["publish"], planNextRoutes(human), { files: bad, env: { ORCH_AUTO: "on" } });
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /다음 계획 작성 실패\(2번째\) — .* \(60분 뒤 다시 시도\)/);
  assert.equal(sent(second.calls, "POST", /^\/issues$/).length, 0, "새 Issue 없음");
  const patched = sent(second.calls, "PATCH", /^\/issues\/41$/);
  assert.equal(patched.length, 1);
  assert.match(patched[0].body.body, /"failCount":2/);
});

test("2.213.0 [경로·실패] plan-revise: 쓸 AI가 없으면 건너뛰고, Claude 한도로 못 고치면 아무것도 적지 않아 순찰이 다시 부름 — 1라운드도 마지막 라운드도", async () => {
  const { reviewComment } = await import("./plan-review.mjs"), sec = Math.floor(Date.now() / 1000) + 7200;
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "일", done_when: ["d"] }] };
  const issue = { number: 5, state: "open", title: "[plan] x", labels: [], user: { login: "o" }, body: `\n\`\`\`json\n${JSON.stringify(plan)}\n\`\`\`` };
  for (const round of [1, 3]) {
    const audit = { user: { id: 41898282, type: "Bot", login: "github-actions[bot]" }, created_at: "2026-12-23T00:00:00Z", body: reviewComment({ round, hash: "h", reviewer: "claude", review: { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "high", body: "지적" }] } }) };
    const routes = [{ method: "GET", path: "^/issues/5$", body: issue }, { method: "GET", path: "^/issues/5/comments$", body: [audit] }, { method: "PATCH", path: ".", body: {} }, { method: "POST", path: ".", status: 201, body: {} }];
    const label = { method: "GET", path: "^/labels/", body: { name: C.CODEX_LIMIT_LABEL, description: `Codex 한도 ${new Date(sec * 1000).toISOString()}` } };
    const env = { ISSUE: "5", ORCH_AUTO: "on", RUNNER_TEMP: fs.mkdtempSync(path.join(tmp, "revise-limit-")), GITHUB_TOKEN: "wf", REVISE_MODE: "false", ORCH_REDISPATCH_WAIT_MS: "0", ORCH_HAS_CODEX_KEY: "yes" };
    const off = { ORCH_SONNET: "off", ORCH_OPUS: "off", ORCH_FABLE: "off" };
    assert.match(runCli("plan-revise.mjs", ["prepare"], [label, ...routes], { env: { ...env, ...off } }).out, /skip=true/, `${round}라운드`);
    assert.match(runCli("plan-revise.mjs", ["prepare"], routes, { env: { ...env, ...off } }).out, /claude=false[\s\S]*codex=true/);
    assert.match(runCli("plan-revise.mjs", ["prepare"], [label, ...routes], { env }).out, /claude=true[\s\S]*codex=false/);
    fs.writeFileSync(path.join(env.RUNNER_TEMP, "claude-execution-output.json"), JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: sec } }]));
    const r = runCli("plan-revise.mjs", ["publish"], routes, { env });
    assert.equal(r.status, 0, r.out); assert.match(r.out, /Claude 사용량 한도/); assert.deepEqual([...sent(r.calls, "POST", /./), ...sent(r.calls, "PATCH", /./)], [], `${round}라운드: 댓글·시작 없음`);
  }
});

test("2.213.0 [경로·실패] plan-next publish — Claude 한도로 못 썼으면 실패로 세지 않고 풀리는 시각을 적는다", () => {
  const sec = Math.floor(Date.now() / 1000) + 7200, until = new Date(sec * 1000).toISOString();
  const temp = fs.mkdtempSync(path.join(tmp, "limit-"));
  fs.writeFileSync(path.join(temp, "claude-execution-output.json"), JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: sec } }]));
  const label = { method: "GET", path: "^/labels/", body: { name: C.CODEX_LIMIT_LABEL, description: `Codex 한도 ${until}` } };
  const go = (cmd, routes, env = {}) => { const r = runCli("plan-next.mjs", [cmd], routes, { env: { ORCH_AUTO: "on", ORCH_HAS_CODEX_KEY: "yes", RUNNER_TEMP: temp, ...env } }); assert.equal(r.status, 0, r.out); return r; };
  const made = (r) => sent(r.calls, "POST", /^\/issues$/)[0].body.body;
  // Codex도 못 쓰면(한도 메모·대체 끔·로그인 열쇠 없음) 풀릴 때까지 쉰다
  for (const [routes, env] of [[[label, ...planNextRoutes()], {}], [planNextRoutes(), { ORCH_CODEX_DEV: "off" }], [planNextRoutes(), { ORCH_HAS_CODEX_KEY: "no" }]]) {
    const body = made(go("publish", routes, env));
    assert.ok(body.includes(`"limitUntil":"${until}"`), body); assert.doesNotMatch(body, /failAt|failCount/);
    const human = { number: 41, title: "사람 할 일 (자동 모드)", labels: [{ name: HUMAN_LABEL }], state: "open", body };
    assert.match(go("prepare", [routes[0] === label ? label : null, ...planNextRoutes(human)].filter(Boolean), env).out, /skip: Claude 사용량 한도/);
    // 쉬는 사이 Codex가 풀리면 바로 이어 쓴다
    assert.doesNotMatch(go("prepare", planNextRoutes(human)).out, /skip:/);
  }
  // Codex가 대신 쓸 수 있는데도 못 썼으면 예전처럼 10분 뒤 다시(실패로 셈)
  const open = made(go("publish", planNextRoutes()));
  assert.ok(open.includes(`"limitUntil":"${until}"`)); assert.match(open, /"failCount":1/);
  // Claude를 모두 끄고 Codex가 한도면 쓸 AI가 없다 — 실패로 세지 않고 건너뜀
  const noOne = go("prepare", [label, ...planNextRoutes()], { ORCH_SONNET: "off", ORCH_OPUS: "off", ORCH_FABLE: "off" });
  assert.match(noOne.out, /skip: .*Codex도 지금 못 씀/); assert.equal(sent(noOne.calls, "POST", /./).length, 0);
});

// ---------------------------------------------------------------- final-sync report (G9·G10)

test("경로 점검(12-13) G9: final-sync report — 자동 정리 성공 댓글(표식 ok:true, 정리한 파일)", () => {
  const head = "c".repeat(40);
  const r = runCli("final-sync.mjs", ["report"], [{ method: "POST", path: "^/issues/7/comments$", status: 201, body: { id: 1 } }],
    { env: { GITHUB_TOKEN: "t", PR: "7", HEAD: head, OK: "true", FILES: "docs/PATCH_NOTES.md docs/a.md", RUN_URL: "https://gh/run/1" } });
  assert.equal(r.status, 0, r.out);
  const posted = sent(r.calls, "POST", /^\/issues\/7\/comments$/);
  assert.equal(posted.length, 1);
  const body = posted[0].body.body;
  assert.ok(body.startsWith(C.finalSyncMarker({ head, ok: true, files: ["docs/PATCH_NOTES.md", "docs/a.md"] })));
  assert.match(body, /🔀 main을 합쳐 충돌을 자동으로 정리했습니다 \(docs\/PATCH_NOTES\.md, docs\/a\.md\)\. CI를 다시 확인합니다\./);
  assert.match(body, /\[실행 로그\]\(https:\/\/gh\/run\/1\)/);
});

test("경로 점검(12-13) G10: final-sync report — 자동 정리 실패 댓글(표식 ok:false, 사람이 풀 파일)", () => {
  const head = "d".repeat(40);
  const r = runCli("final-sync.mjs", ["report"], [{ method: "POST", path: "^/issues/8/comments$", status: 201, body: { id: 1 } }],
    { env: { GITHUB_TOKEN: "t", PR: "8", HEAD: head, OK: "false", FILES: "src/x.mjs", RUN_URL: "https://gh/run/2" } });
  assert.equal(r.status, 0, r.out);
  const body = sent(r.calls, "POST", /^\/issues\/8\/comments$/)[0].body.body;
  assert.ok(body.startsWith(C.finalSyncMarker({ head, ok: false, files: ["src/x.mjs"] })));
  assert.match(body, /⚠️ main과의 충돌을 자동으로 정리하지 못했습니다: src\/x\.mjs\. 사람이 풀어야 합니다\./);
});

// ---------------------------------------------------------------- pm-unblock publish (H12)

const unblockPlan = { goal: "g", steps: [{ id: 1, title: "t1", task: "k1", done_when: ["d"] }] };
const blockedIssue = (n) => ({ number: n, state: "open", labels: [{ name: "orch:blocked" }],
  body: "계획\n\n```json\n" + JSON.stringify(unblockPlan) + "\n```\n" + C.stateMarker({ v: 1, status: "blocked", step: 1, reason: "검수 3번 실패", blockKind: "review", blockedAt: "2026-12-13T00:00:00.000Z" }) });
const unblockRoutes = (n) => [
  { method: "GET", path: `^/issues/${n}$`, body: blockedIssue(n) },
  { method: "GET", path: `^/issues/${n}/comments$`, body: [] },
  { method: "POST", path: `^/issues/${n}/comments$`, status: 201, body: { id: 1 } },
];

test("경로 점검(12-13) H12: pm-unblock publish — 결정 파일이 없거나 '사람'이면 재개하지 않고 '사람 판단 필요' 댓글", () => {
  const none = runCli("pm-unblock.mjs", ["publish"], unblockRoutes(12), { env: { ORCH_AUTO: "on", ISSUE: "12" } });
  assert.equal(none.status, 0, none.out);
  const c1 = sent(none.calls, "POST", /^\/issues\/12\/comments$/);
  assert.equal(c1.length, 1);
  assert.match(c1[0].body.body, /^<!-- orch:pm -->\n<!-- pm-unblock:2026-12-13T00:00:00\.000Z -->\n### 🤖 Codex PM 점검 — 사람 판단 필요\n자동으로 풀지 못함: Codex·Claude 모두 결정 파일을 쓰지 못함/);
  assert.equal(sent(none.calls, "POST", /\/labels$/).length, 0, "orch:go를 붙이지 않음");
  assert.equal(sent(none.calls, "PATCH", /./).length, 0, "계획을 고치지 않음");

  const human = runCli("pm-unblock.mjs", ["publish"], unblockRoutes(13), {
    files: { ".orch/PM_DECISION.json": JSON.stringify({ action: "human", cause: "운영 DB 접속 정보가 필요함" }) },
    env: { ORCH_AUTO: "on", ISSUE: "13", PM_BY: "claude" } });
  assert.equal(human.status, 0, human.out);
  const c2 = sent(human.calls, "POST", /^\/issues\/13\/comments$/);
  assert.equal(c2.length, 1);
  assert.match(c2[0].body.body, /### 🤖 Claude\(Opus\) PM 점검 — 사람 판단 필요\n운영 DB 접속 정보가 필요함$/);
  assert.equal(sent(human.calls, "POST", /\/labels$/).length, 0);
});

test("2.265.0: pm-unblock publish — 재개 글을 쓰는 사이 사람이 멈추면 orch:go를 안 붙이고, 재개 표시도 남기지 않음(자동 재개 횟수·'이미 처리함'에 세지 않게)", () => {
  const go = { files: { ".orch/PM_DECISION.json": JSON.stringify({ action: "resume", cause: "테스트 이름이 틀림", notes: [{ step: 1, text: "이름을 고칠 것" }] }) }, env: { ORCH_AUTO: "on", ISSUE: "12" } };
  const ok = runCli("pm-unblock.mjs", ["publish"], [...unblockRoutes(12), { method: "PATCH", path: "^/issues/", body: {} }, { method: "POST", path: "/labels$", body: [] }], go);
  assert.equal(ok.status, 0, ok.out); assert.equal(sent(ok.calls, "POST", /\/labels$/).length, 1, "멈춤이 없으면 전처럼 재개");
  const free = blockedIssue(12), held = { ...free, labels: [...free.labels, { name: "orch:human" }] };
  const r = runCli("pm-unblock.mjs", ["publish"], [{ method: "GET", path: "^/issues/12$", seq: [free, held] }, ...unblockRoutes(12), { method: "PATCH", path: "^/issues/", body: {} }], go);
  assert.equal(r.status, 0, r.out); assert.equal(sent(r.calls, "POST", /\/labels$/).length, 0);
  assert.match(sent(r.calls, "POST", /^\/issues\/12\/comments$/)[0].body.body, /pm-unblock:/);
  const last = sent(r.calls, "PATCH", /^\/issues\/comments\/1$/).at(-1).body.body;
  assert.match(last, /사람이 멈춰 둔 계획/); assert.doesNotMatch(last, /pm-unblock|orch:pm/);
});

// ---------------------------------------------------------------- pm-merge run (K8)

test("경로 점검(12-13) K8: pm-merge run — CI 통과·Codex 지적 없는 orch:pm PR을 실제로 합치고 반영 댓글", () => {
  const head = "e".repeat(40);
  const pr = { number: 5, title: "PM: 문서 정리", state: "open", merged: false, draft: false, user: { login: "o" }, labels: [{ name: "orch:pm" }],
    head: { sha: head, repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, mergeable: true, body: "## 재발 방지\n- 테스트" };
  const codexPass = { id: 1, user: { login: C.CODEX_BOT.login, id: C.CODEX_BOT.id, type: "Bot" }, created_at: "2026-12-13T00:00:00Z",
    body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${head}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"}} -->` };
  const r = runCli("pm-merge.mjs", ["run"], [
    { method: "GET", path: "^/pulls$", body: [pr] },
    { method: "GET", path: "^/labels/", status: 404 },
    { method: "GET", path: "^/pulls/5$", body: pr },
    { method: "GET", path: "^/pulls/5/files$", body: [{ filename: "docs/a.md" }] },
    { method: "GET", path: `^/commits/${head}/check-runs$`, body: { check_runs: [{ name: "test", status: "completed", conclusion: "success" }] } },
    { method: "GET", path: "^/issues/5/comments$", body: [codexPass] },
    { method: "PUT", path: "^/pulls/5/merge$", body: { merged: true } },
    { method: "POST", path: "^/issues/5/comments$", status: 201, body: { id: 2 } },
  ]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\[pm-merge\] #5 merge: CI 통과 \+ Codex 지적 없음/);
  const merged = sent(r.calls, "PUT", /^\/pulls\/5\/merge$/);
  assert.equal(merged.length, 1, "실제로 합치기 요청");
  assert.deepEqual(merged[0].body, { merge_method: "squash", sha: head, commit_title: "PM: 문서 정리 (#5)" }, "판정한 head로 고정해 squash");
  const posted = sent(r.calls, "POST", /^\/issues\/5\/comments$/);
  assert.equal(posted.length, 1);
  assert.match(posted[0].body.body, /🏁 PM PR 자동 반영 \(CI 통과 \+ Codex 지적 없음\)\./);
  assert.match(posted[0].body.body, /pm-preflight:' 줄 없음/, "2.106.0: 검사 줄 없는 PR은 반영 댓글에 경고 한 줄(댓글을 따로 더 달지 않음)");
  assert.ok(sent(r.calls, "GET", /^\/pulls$/)[0].query.includes("base=main"));
});

test("2.202.0 [경로·실패·없음·잘림] pm-merge review-publish 실제 실행: 확인한 함수 수를 요약 끝에 적고, 표가 없어도 판정은 그대로, 못 읽는 판정은 예전처럼 ERROR", () => {
  const sha = "c".repeat(40), f = [{ path: "a.mjs", line: 1, body: "틀림" }];
  const run = (file) => {
    const r = runCli("pm-merge.mjs", ["review-publish"], [{ method: "POST", path: "^/issues/5/comments$", status: 201, body: {} }], { files: file == null ? {} : { ".orch/REVIEW.json": file }, env: { PR: "5", SHA: sha, READ_TOKEN: "t", RUN_URL: "u", GITHUB_REPOSITORY: "o/r" } });
    assert.equal(r.status, 0, r.out);
    const body = sent(r.calls, "POST", /^\/issues\/5\/comments$/)[0].body.body;
    return { body, ...C.parseClaudeReview(body) };
  };
  const a = run(JSON.stringify({ verdict: "FAIL", summary: "본 파일 2/2개.", findings: f, probes: [{ at: "a.mjs:x", tried: ["null → 터짐"] }] }));
  assert.equal(a.verdict, "FAIL"); assert.equal(a.findings.length, 1); assert.match(a.body, /본 파일 2\/2개\.\n함수별 확인 1곳\./);
  const b = run(JSON.stringify({ verdict: "PASS", summary: "", findings: [] }));
  assert.equal(b.verdict, "PASS"); assert.match(b.body, /⚠️ 함수별 확인 표 없음/);
  assert.match(run(JSON.stringify({ verdict: "PASS", summary: "가".repeat(5000), findings: [], probes: [{ at: "a", tried: ["x"] }] })).body, /가\n함수별 확인 1곳\./, "[잘림] 긴 요약이 잘려도 수는 남음");
  for (const bad of [null, "깨짐", '{"verdict":"FAIL","findings":[],"probes":[{"at":"a","tried":["x"]}]}']) { const c = run(bad); assert.equal(c.verdict, "ERROR"); assert.doesNotMatch(c.body, /함수별 확인/); }
});

test("2.215.0 [경로·경계·실패] pm-merge review-publish 실제 실행: 세 번째 되돌아오면 범위 줄이기 안내, 앞 댓글을 못 읽으면 예전 안내로 결과는 남김", () => {
  const sha = (x) => x.repeat(40), user = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
  const old = (x) => ({ user, created_at: "2026-12-23T00:00:00Z", body: C.claudeReviewComment({ sha: sha(x), verdict: "FAIL", summary: "s", findings: [{ path: "a", line: 1, body: "b" }], runUrl: "u" }) });
  const run = (get, verdict = "FAIL") => {
    const r = runCli("pm-merge.mjs", ["review-publish"], [{ method: "GET", path: "^/issues/5/comments$", ...get }, { method: "POST", path: "^/issues/5/comments$", status: 201, body: {} }],
      { files: { ".orch/REVIEW.json": JSON.stringify({ verdict, summary: "s", findings: verdict === "FAIL" ? [{ path: "a", line: 1, body: "b" }] : [] }) }, env: { PR: "5", SHA: sha("c"), RUN_URL: "u" } });
    assert.equal(r.status, 0, r.out);
    const posts = sent(r.calls, "POST", /^\/issues\/5\/comments$/);
    assert.equal(posts.length, 1); assert.equal(C.parseClaudeReview(posts[0].body.body).verdict, verdict);
    return posts[0].body.body;
  };
  assert.match(run({ body: [old("a"), old("b")] }), /3번 되돌아왔습니다\. 고치기 전에 범위부터/);
  for (const get of [{ body: [old("a")] }, { body: [] }, { status: 500, body: {} }]) { const b = run(get); assert.doesNotMatch(b, /범위부터/); assert.match(b, /\*\*다음\*\*/); }
  assert.doesNotMatch(run({ body: [old("a"), old("b")] }, "PASS"), /범위부터|\*\*다음\*\*/);
});

// ---------------------------------------------------------------- 2.221.0 다음 계획 미리 쓰기(prewrite.mjs)를 실제 CLI로
const planBody = (n, extra = {}) => "```json\n" + JSON.stringify({ goal: "g", steps: Array.from({ length: n }, (_, i) => ({ id: i + 1, title: "t", task: "`src/a.mjs`를 고친다", done_when: ["x"], paths: ["src/a.mjs"] })), ...extra }) + "\n```";
/** 마지막 스텝 PR이 열린 계획(통과 스텝 1, 스텝 2 검수 중). */
const endingRun = (number, st = {}, more = {}) => ({ number, title: "[plan] 앞 계획", state: "open", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", user: { login: "o" }, labels: [{ name: C.LABELS.run }],
  body: `${planBody(2)}\n${C.stateMarker({ v: 1, issue: number, status: "reviewing", step: 2, pr: 20, passed: { 1: 10 }, ...st })}`, ...more });
const prewriteRoutes = (issues, behind = 0) => [
  { method: "GET", path: "^/issues$", query: "labels=", body: [] },
  { method: "GET", path: "^/issues$", query: "state=closed", body: [] },
  { method: "GET", path: "^/issues$", body: issues },
  ...issues.map((i) => ({ method: "GET", path: `^/issues/${i.number}$`, body: i })),
  { method: "GET", path: "^/git/ref/heads/orch/run-7(-step-2)?$", body: { object: { sha: "b".repeat(40) } } },
  { method: "GET", path: "^/compare/orch/run-7\\.\\.\\.orch/run-7-step-2$", body: { behind_by: behind } },
  { method: "GET", path: "^/pulls$", body: [] },
  ...planNextRoutes().filter((r) => r.path !== "^/issues$" || r.method !== "GET"),
];

test("2.221.0 plan-next 실제 실행: 끝나는 중인 계획의 갈래를 보고 쓰고 after를 넣는다, 그사이 앞 계획이 멈추거나 다른 계획이 끝에 오면 올리지 않는다", () => {
  const temp = fs.mkdtempSync(path.join(tmp, "prewrite-")), out = path.join(temp, "out.txt");
  const env = { ORCH_AUTO: "on", RUNNER_TEMP: temp, GITHUB_OUTPUT: out };
  const files = { ".orch/NEXT_PLAN.md": `[plan] 다음 일\n\n${planBody(1, { phase: "1" })}` };
  const go = (cmd, issues) => { fs.writeFileSync(out, ""); const r = runCli("plan-next.mjs", [cmd], prewriteRoutes(issues), { env, files }); assert.equal(r.status, 0, r.out); return { ...r, set: fs.readFileSync(out, "utf8") }; };
  const plans = (r) => sent(r.calls, "POST", /^\/issues$/).filter((c) => c.body.title.startsWith("[plan]"));

  assert.match(go("prepare", [endingRun(7)]).set, /base_ref<<(\S+)\norch\/run-7-step-2\n\1/);
  assert.match(fs.readFileSync(path.join(temp, "plan-next-codex.md"), "utf8"), /앞 계획 #7이 끝나는 중/);
  const made = plans(go("publish", [endingRun(7)]));
  assert.equal(made.length, 1);
  assert.deepEqual(C.parsePlan(made[0].body.body).plan.after, [7]);
  // 같이 돈 스텝이 먼저 합쳐져 마지막 스텝 갈래에 없으면 통합 갈래를 보고, 빠진 스텝을 두 지시에 모두 알린다
  fs.writeFileSync(out, "");
  const lane = runCli("plan-next.mjs", ["prepare"], prewriteRoutes([endingRun(7)], 1), { env });
  assert.equal(lane.status, 0, lane.out);
  assert.match(fs.readFileSync(out, "utf8"), /base_ref<<(\S+)\norch\/run-7\n\1/);
  runCli("plan-next.mjs", ["claude"], [], { env });
  for (const f of ["plan-next-codex.md", "plan-next-pm.md"]) assert.match(fs.readFileSync(path.join(temp, f), "utf8"), /아직 없는 스텝 2/);
  // 쓰는 사이 앞 계획이 끝났으면 그대로 올린다(after는 끝난 계획이라 바로 시작)
  const doneRun = endingRun(7, { status: "done" }, { state: "closed", closed_at: "2026-01-01T00:00:00Z", labels: [{ name: C.LABELS.done }] });
  assert.equal(plans(go("publish", [doneRun])).length, 1);
  // 취소됐거나 사람 판단 대기로 멈췄으면 버린다
  for (const lost of [endingRun(7, { status: "cancelled" }, { state: "closed", labels: [] }), endingRun(7, { status: "blocked", reason: "x", blockedAt: "2026-01-01T00:00:00Z" }, { labels: [{ name: C.LABELS.blocked }] })]) {
    const r = go("publish", [lost]);
    assert.equal(plans(r).length, 0);
    assert.match(r.out, /skip at publish: 앞 계획 #7/);
  }
  // 2.245.0: 쓰는 사이 마지막 스텝이 합쳐져 그 갈래가 지워졌으면 통합 갈래의 로드맵으로 본다(앞 계획이 새 단계를 열었을 수 있음)
  const merged = [{ ...roadmap([{ id: "2", title: "다음 단계", status: "doing" }]), query: "ref=orch%2Frun-7" }, { method: "GET", path: "^/git/ref/heads/orch/run-7-step-2$", status: 404 }, ...prewriteRoutes([endingRun(7)])];
  const late = runCli("plan-next.mjs", ["publish"], merged, { env, files: { ".orch/NEXT_PLAN.md": `[plan] 다음 일\n\n${planBody(1, { phase: "2" })}` } });
  assert.equal(plans(late).length, 1, late.out);
  // 본 적 없는 계획이 끝에 와 있으면 올리지 않는다
  go("prepare", []);
  assert.doesNotMatch(fs.readFileSync(out, "utf8"), /orch\/run-7/);
  const other = go("publish", [endingRun(7)]);
  assert.equal(plans(other).length, 0);
  assert.match(other.out, /skip at publish: 진행 중인 run/);
});

test("2.221.0 plan-revise 실제 실행: 미리 쓴 계획이면 그 갈래를 고르고, AI가 after를 빠뜨려도 되살린다(사람이 쓴 계획은 AI가 적은 대로)", () => {
  const review = { user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, body: writeMarker("plan-review", { round: 1, hash: "h", verdict: "REVISE", reviewer: "claude", findings: [{ step: 1, severity: "medium", body: "고쳐라" }], inRoadmap: true }) };
  for (const auto of [true, false]) {
    const temp = fs.mkdtempSync(path.join(tmp, "prewrite-rev-")), out = path.join(temp, "out.txt"); fs.writeFileSync(out, "");
    const next = { number: 8, title: "[plan] 다음", state: "open", user: { login: "o" }, labels: [], body: `${auto ? PLAN_MARK : ""}\n${planBody(1, { after: [7], phase: 1 })}` };
    const routes = [{ method: "GET", path: "^/issues/8/comments$", body: [review] }, { method: "POST", path: "^/issues/8/", status: 201 }, ...prewriteRoutes([endingRun(7), next])];
    const env = { ORCH_AUTO: "on", ISSUE: "8", GITHUB_TOKEN: "t", RUNNER_TEMP: temp, GITHUB_OUTPUT: out };
    const prep = runCli("plan-revise.mjs", ["prepare"], routes, { env });
    assert.equal(prep.status, 0, prep.out);
    assert.match(fs.readFileSync(out, "utf8"), auto ? /base_ref<<(\S+)\norch\/run-7-step-2\n\1/ : /base_ref<<(\S+)\n\n\1/);
    const plan = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(planBody(1))[1]);
    plan.steps[0].task = "`src/b.mjs`를 고친다";
    const pub = runCli("plan-revise.mjs", ["publish"], routes, { env: { ...env, REVISE_MODE: "whole" }, files: { ".orch/PLAN_REVISED.json": JSON.stringify(plan), ".orch/PLAN_REVISE_NOTES.md": "- 반영" } });
    assert.equal(pub.status, 0, pub.out);
    const saved = sent(pub.calls, "PATCH", /^\/issues\/8$/);
    assert.equal(saved.length, 1, pub.out);
    assert.deepEqual(C.parsePlan(saved[0].body.body).plan.after, auto ? [7] : undefined);
  }
});

test("2.250.0 부탁의 plan-next prepare 실제 실행: 쓰기 시작을 적고 부탁만 넘김 / 이미 올린 계획이면 AI 없이 닫음 / 모델이 꺼졌으면 이유를 적고 쉼 / 일시정지면 적지 않음 / 껐으면 돌려보냄", () => {
  const temp = fs.mkdtempSync(path.join(tmp, "ask-"));
  const ask = { number: 7, title: "환율 고치기", body: "환율이 옛 값", state: "open", author_association: "OWNER", labels: [{ name: "orch:ask" }] };
  const plan = { number: 41, state: "open", author_association: "OWNER", labels: [], body: askedMark(ask) };
  const go = (env = {}, plans = [], asks = [ask]) => {
    const r = runCli("plan-next.mjs", ["prepare"], [
      { method: "GET", path: "^/issues$", query: "labels=orch%3Aask", body: asks }, { method: "GET", path: "^/issues/7$", body: ask }, { method: "GET", path: "^/issues/7/comments$", body: [] },
      { method: "POST", path: "^/issues/7/comments$", status: 201 }, { method: "DELETE", path: "^/issues/7/labels/orch%3Aask$", body: [] }, { method: "GET", path: "^/issues$", query: "state=all", body: plans }, ...planNextRoutes()], { env: { ORCH_AUTO: "off", RUNNER_TEMP: temp, ...env } });
    assert.equal(r.status, 0, r.out);
    return { out: r.out, notes: sent(r.calls, "POST", /^\/issues\/7\/comments$/).map((c) => c.body.body), patch: sent(r.calls, "PATCH", /^\/issues\/7$/).map((c) => c.body) };
  };
  let r = go();
  assert.match(r.out, /skip=false/); assert.match(r.out, /ask=7/); assert.match(r.notes[0], /"tries":1/);
  r = go({}, [plan]);
  assert.match(r.out, /skip=true/); assert.match(r.notes[0], /계획 #41로|계획 #41으로/); assert.equal(r.patch[0].state, "closed");
  r = go({ ORCH_OPUS: "off", ORCH_SONNET: "off", ORCH_FABLE: "off", ORCH_CODEX: "off" });
  assert.match(r.out, /skip=true/); assert.match(r.notes[0], /나중에 다시 해 봅니다/); assert.match(r.notes[0], /"until":/); assert.doesNotMatch(r.notes[0], /"tries"/);
  r = go({ ORCH_PAUSED: "on" });
  assert.match(r.out, /skip=true/); assert.deepEqual([r.notes, r.patch], [[], []]);
  r = go({ ORCH_ASK: "off" });
  assert.match(r.out, /skip=true/); assert.match(r.notes[0], /꺼 두었습니다/); assert.equal(r.notes.length, 1);
});

test("2.250.0 부탁의 plan-next publish 실제 실행: 자동 모드와 무관하게 계획을 올리고 부탁을 닫으며, 기다리는 부탁이 있을 때만 plan-next를 한 번 더 부른다", () => {
  const ask = { number: 7, title: "환율 고치기", body: "환율이 옛 값", state: "open", author_association: "OWNER", labels: [{ name: "orch:ask" }] };
  for (const waiting of [[], [{ ...ask, number: 8 }]]) {
    const temp = fs.mkdtempSync(path.join(tmp, "ask-pub-"));
    fs.writeFileSync(path.join(temp, "plan-next-ask.json"), JSON.stringify({ number: 7, title: ask.title, body: ask.body }));
    const r = runCli("plan-next.mjs", ["publish"], [
      { method: "GET", path: "^/issues$", query: "labels=orch%3Aask", body: waiting }, { method: "GET", path: "^/issues/7$", body: ask }, { method: "GET", path: "^/issues/\\d+/comments$", body: [] },
      { method: "POST", path: "^/issues/7/comments$", status: 201 }, { method: "GET", path: "^/issues$", query: "state=all", body: [] },
      { method: "DELETE", path: "^/issues/7/labels/orch%3Aask$", body: [] }, { method: "POST", path: "^/actions/workflows/plan-next.yml/dispatches$", status: 204, body: null }, ...planNextRoutes(),
    ], { files: { ".orch/NEXT_PLAN.md": `[plan] 환율 고치기\n\n${planBody(1)}`, ".orch/HUMAN_TODO.md": "- 열쇠 넣기\n" }, env: { ORCH_AUTO: "off", RUNNER_TEMP: temp } });
    assert.equal(r.status, 0, r.out);
    const made = sent(r.calls, "POST", /^\/issues$/);
    assert.deepEqual(made.map((c) => c.body.title), ["[plan] 환율 고치기"]);
    assert.match(made[0].body.body, /열쇠 넣기/); assert.ok(!made[0].body.body.includes(PLAN_MARK));
    assert.deepEqual(sent(r.calls, "PATCH", /^\/issues\/7$/).map((c) => c.body.state), ["closed"]);
    assert.equal(sent(r.calls, "DELETE", /labels\/orch%3Aask$/).length, 1);
    const next = sent(r.calls, "POST", /dispatches$/);
    assert.equal(next.length, waiting.length); if (waiting.length) assert.match(next[0].auth, /ro$/);
  }
});

test("2.253.0 [경로·설정] plan-review 준비 실제 실행: 켜져 있고 시킨 일이면(부탁으로 엔진이 쓴 계획도) 첫 감사에서 초안을 쓰게 하고, 도는 계획·모름·자동 계획·2라운드·끔이면 안 쓴다. 사람을 기다리는 계획은 막지 않는다", () => {
  const plan = "```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "t", task: "src/a.mjs를 만든다", done_when: ["있다"] }] }) + "\n```";
  const issue = (body = plan) => ({ number: 5, state: "open", title: "[plan] x", user: { login: "o" }, labels: [], body });
  const other = (labels, at = new Date().toISOString()) => ({ number: 9, state: "open", labels: ["orch:run", ...labels].map((name) => ({ name })), body: C.composeBody(plan, C.parsePlan(plan).plan, { v: 1, issue: 9, status: labels.length ? "blocked" : "implementing", step: 1, passed: {}, blockedAt: at, updatedAt: at }) });
  const review = (hash) => ({ id: 1, user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, created_at: new Date().toISOString(), body: writeMarker("plan-review", { round: 1, hash, verdict: "REVISE", reviewer: "claude", findings: [{ step: 1, severity: "high", body: "x" }] }) });
  const go = ({ it = issue(), runs = [], status = 200, comments = [], env = {} } = {}) => {
    const r = runCli("plan-review.mjs", ["prepare"], [{ method: "GET", path: "^/issues/5$", body: it }, { method: "GET", path: "^/issues/5/comments$", body: comments }, { method: "GET", path: "^/issues$", query: "labels=orch%3Arun", status, body: runs }, roadmap()],
      { env: { ISSUE: "5", GITHUB_TOKEN: "ro", CLAUDE_CODE_OAUTH_TOKEN: "x", ORCH_AUTO: "on", ORCH_CODEX: "off", ORCH_DRAFT: "on", ...env } });
    assert.equal(r.status, 0, r.out); assert.match(r.out, /skip=false/, r.out);
    return /^(?:.*\s)?draft=(\w+)/m.exec(r.out)?.[1] ?? null;
  };
  assert.equal(go(), "true");
  assert.equal(go({ it: issue(`${askedMark({ number: 3, title: "부탁", body: "b" })}\n${plan}`) }), "true", "부탁으로 엔진이 쓴 계획");
  assert.equal(go({ runs: [issue()] }), "true", "자기 자신은 세지 않음");
  assert.equal(go({ runs: [other(["orch:blocked"], "2026-12-01T00:00:00Z")] }), "true", "오래 멈춰 사람을 기다림");
  assert.equal(go({ runs: [other([])] }), "false"); assert.equal(go({ runs: [other(["orch:blocked"])] }), "false", "막 멈춤");
  assert.equal(go({ status: 500 }), "false", "못 읽음");
  assert.equal(go({ it: issue(`${PLAN_MARK}\n${plan}`) }), "false", "자동 계획");
  assert.equal(go({ comments: [review("다른글")] }), "false", "2라운드");
  assert.equal(go({ env: { ORCH_AUTO: "off" } }), "false"); assert.equal(go({ env: { ORCH_DRAFT: "" } }), null, "끄면 묻지도 않음");
});
