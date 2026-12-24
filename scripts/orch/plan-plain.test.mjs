import "./test-env.mjs";
// 2.244.0: 계획의 짧은 이름 칸(plain) — 상황판이 작업 이름으로 보여 주는 글. 규칙(core)·쓰기(plan-next)·고치기(plan-revise)·이어받기(pm-unblock이 쓰는 replacePlan)를 함께 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import fs, { readFileSync } from "node:fs";
import * as C from "./core.mjs";
import { parseNextPlan } from "./plan-next.mjs";
import { planHash } from "./plan-review.mjs";
import { decideRevise, replacePlan, checkRevised, revisePrompt, applyChanges, plainChanged } from "./plan-revise.mjs";

const PLAN = { goal: "목표", steps: [{ id: 1, title: "스텝", task: "do", done_when: ["npm test 통과"] }] };
const body = (p = PLAN) => "계획\n\n```json\n" + JSON.stringify(p) + "\n```\n\n끝";
const BOT = { id: 41898282, login: "github-actions[bot]", type: "Bot" };
const review = (round, verdict, findings = [{ step: 1, severity: "high", body: "고칠 것" }]) => ({
  user: BOT, body: `<!-- orch-plan-review:v1 ${JSON.stringify({ round, hash: `h${round}`, verdict, reviewer: "codex", findings })} -->\n### 감사` });
const issue = (o = {}) => ({ state: "open", title: "[plan] x", labels: [], body: body(), ...o });

test("2.244.0 [없음·경계·모양] plainProblem: 짧은 이름이 없거나 길거나 한 줄이 아니거나 한국어가 아니면 이유, 맞으면 null", () => {
  for (const v of [undefined, null, 3, {}, "", "  \n"]) assert.equal(C.plainProblem(v), "없음", String(v));
  assert.equal(C.plainProblem("가".repeat(C.PLAIN_MAX)), null);
  assert.match(C.plainProblem("가".repeat(C.PLAIN_MAX + 1)), /너무 김\(21자\)/);
  assert.match(C.plainProblem("첫 줄\n둘째 줄"), /줄바꿈/);
  assert.match(C.plainProblem("Fix the page"), /한국어/);
  for (const v of ["가짜 급락 표시 고치기", "화면 1.5배 빨리 열기", "GitHub 로그인 고치기", "ChatGPT 답 기다리기", "YouTube 영상 바로 보기", "OpenAI 한도 보여 주기", "macOS 글꼴 맞추기", "하루 100번 새로 받기", "가격 1000번까지 기록", "PR 3개 한꺼번에 보기", "PR 12개까지 보기", "바람 km/h로 보기", "on/off 버튼 넣기", "PR 3장 보기", "watchOS 알림 넣기", "iPhone ON/OFF 고치기", "ETF 가격 하루 20번 받기"]) assert.equal(C.plainProblem(v), null, v);
  // 지시에 적은 좋은 예는 통과하고, 이름에 쓰지 말 것은 지시가 말한다(글자 모양으로 가리면 멀쩡한 이름이 걸림)
  assert.equal(C.plainProblem(/좋은 예: "([^"]+)"/.exec(C.PLAN_PLAIN_RULE)[1]), null);
  assert.match(C.PLAN_PLAIN_RULE, /파일·함수·칸 이름, 코드 표시, 이슈 번호, 풀어 쓰지 않은 기술 용어는 쓰지 않는다/);
});

test("2.244.0 [모양·실패] boardFields: 상황판 칸(phase·plain)만 원문에서, 깨졌거나 없으면 빈 객체. 계획 해시에는 안 들어감", () => {
  const of = (p) => "글\n```json\n" + (typeof p === "string" ? p : JSON.stringify(p)) + "\n```";
  assert.deepEqual(C.boardFields(of({ ...PLAN, phase: "3", plain: "쉬운 말", extra: 1 })), { phase: "3", plain: "쉬운 말" });
  assert.deepEqual(C.boardFields(of({ ...PLAN, phase: null })), {});
  for (const b of [null, undefined, "", "블록 없음", of("{깨짐"), of("null"), of("3"), of("[1]")]) assert.deepEqual(C.boardFields(b), {}, String(b));
  assert.deepEqual(C.parsePlan(of({ ...PLAN, plain: "쉬운 말" })).plan, C.parsePlan(of(PLAN)).plan, "plain이 있어도 감사·승인에 쓰는 계획은 같음");
});

test("2.244.0 [경로] 계획 쓰기·고치기 지시가 짧은 이름(plain)을 넣게 하고, 쓴 plain은 Issue 본문에 남는다", async () => {
  const src = readFileSync(new URL("./plan-next.mjs", import.meta.url), "utf8");
  assert.match(src, /^ {4}C\.PLAN_PLAIN_RULE,$/m, "계획 쓰기 지시에 규칙");
  assert.match(src, /\\"plain\\":/, "계획 JSON 형식 예시에 칸");
  const r = parseNextPlan("[plan] 제목\n\n설명\n```json\n" + JSON.stringify({ plain: "쉬운 말이에요", ...PLAN }) + "\n```");
  assert.equal(r.ok, true); assert.match(r.body, /"plain":"쉬운 말이에요"/); assert.ok(!("plain" in r.plan));
});

test("2.244.0 [없음·이어받음] 고칠 때 짧은 이름(plain)이 없으면 채우라고 하고, 있으면 남기고, AI가 빠뜨리거나 비우면 지금 값을 이어받는다", () => {
  const ask = (plan) => revisePrompt({ plan, review: { round: 1, findings: [] }, final: false });
  assert.ok(ask(PLAN).includes(C.PLAN_PLAIN_RULE)); assert.match(ask(PLAN), /지금 계획의 `plain`: 없음\. 지적에 없어도 이번에 쓰거나 고친다/);
  for (const plain of ["쉬운 말이에요", "GitHub 로그인 고치기"]) assert.match(ask({ ...PLAN, plain }), /`plain`은 되도록 그대로 둔다/);
  const d = decideRevise({ issue: issue({ body: body({ plain: "쉬운 말이에요", phase: "2", ...PLAN }) }), comments: [review(1, "REVISE")], auto: true });
  assert.deepEqual([d.plan.plain, d.plan.phase], ["쉬운 말이에요", "2"]);
  for (const phase of [null, "", undefined, " ", [], {}]) assert.equal(checkRevised(JSON.stringify({ ...PLAN, phase }), d.plan, { final: false, whole: false }).plan.phase, "2", "로드맵 단계도 비우면 이어받음");
  assert.ok(!("phase" in checkRevised(JSON.stringify({ ...PLAN, phase: "" }), PLAN, { final: false, whole: false }).plan));
  for (const out of [{ ...PLAN, goal: "새 목표" }, { ...PLAN, plain: "" }, { ...PLAN, plain: null }, { ...PLAN, plain: 3 }, { partial: true, context: "새" }]) {
    assert.equal(checkRevised(JSON.stringify(out), d.plan, { final: false, whole: false }).plan.plain, "쉬운 말이에요", JSON.stringify(out));
  }
  assert.ok(!("plain" in checkRevised(JSON.stringify({ ...PLAN, plain: " " }), PLAN, { final: false, whole: false }).plan), "처음부터 없으면 빈 칸을 남기지 않음");
  assert.equal(checkRevised(JSON.stringify({ partial: true, plain: "더 쉬운 말이에요" }), d.plan, { final: true, whole: false }).plan.plain, "더 쉬운 말이에요", "마지막 라운드에도 짧은 이름은 고칠 수 있음");
  // 지금과 같은 짧은 이름만 적은 것은 '고칠 것 없음'과 같다 — 계획 전체를 다시 쓰게 부르지 않는다
  const same = checkRevised(JSON.stringify({ partial: true, plain: "쉬운 말이에요" }), d.plan, { final: false, whole: false });
  assert.deepEqual([same.ok, same.plan?.plain, plainChanged(same.plan, d.plan)], [true, "쉬운 말이에요", false]);
  for (const more of [{ goal: "목표" }, { steps: [{ id: 1, task: "do" }] }]) assert.equal(checkRevised(JSON.stringify({ partial: true, plain: "쉬운 말이에요", ...more }), d.plan, { final: false, whole: false }).ok, false, JSON.stringify(more));
  assert.match(applyChanges(d.plan, { partial: true, plain: ["목록"] }).error, /글이 아님/);
  assert.match(applyChanges(d.plan, { partial: true, plain: "" }).error, /비워 적음/);
});

test("2.244.0 [경계] plainChanged: 새 글이 있고 지금과 다를 때만 — 비움·같음·글 아님은 바뀐 것이 아님", () => {
  assert.equal(plainChanged({ plain: "가" }, {}), true); assert.equal(plainChanged({ plain: "가" }, { plain: "나" }), true);
  for (const [a, b] of [[{ plain: "가" }, { plain: "가" }], [{ plain: " " }, { plain: "가" }], [{}, { plain: "가" }], [{ plain: 3 }, {}], [null, null]]) assert.equal(plainChanged(a, b), false);
});

test("2.244.0 [경로] replacePlan: 엔진 칸만 남은 계획(PM 자동 재개)을 넣어도 phase·plain이 본문에 남고, 새 값이 있으면 새 값", () => {
  const now = body({ phase: "2", plain: "쉬운 말이에요", ...PLAN }), raw = (b) => JSON.parse(C.planBlockRe().exec(b)[1]);
  // 2.249.0: 스텝을 합치지 말라는 칸(join)도 고쳐 쓴 계획에 이어지고, 감사가 보는 글에는 안 들어간다
  const kept = replacePlan(now.replace('"goal"', '"join": false, "goal"'), PLAN);
  assert.equal(raw(kept).join, false);
  assert.deepEqual(C.withoutBoardFields({ ...C.parsePlan(kept).plan, ...C.boardFields(kept) }), C.parsePlan(now).plan);
  for (const old of [false, undefined]) for (const j of [{ join: null }, { join: true }, { join: false }, { join: "x" }, {}]) {   // AI가 무엇을 적든 지금 계획의 값
    const r = checkRevised(JSON.stringify({ ...PLAN, ...j }), { ...PLAN, ...(old === false ? { join: false } : {}) }, { final: false, whole: true });
    assert.equal(r.ok && r.plan.join, old, JSON.stringify(j));
  }
  const slim = raw(replacePlan(now, C.parsePlan(now).plan));
  assert.deepEqual([slim.phase, slim.plain, slim.goal], ["2", "쉬운 말이에요", "목표"]);
  assert.equal(raw(replacePlan(now, { ...PLAN, plain: "새 말이에요" })).plain, "새 말이에요");
  assert.deepEqual(Object.keys(raw(replacePlan(body(), PLAN))), ["goal", "steps"], "원래 없으면 안 생김");
});

test("2.244.0 [순서] publish 실제 실행: 짧은 이름만 고치면 본문을 한 번 고친 뒤 바로 시작(다음 감사를 기다리며 멈추지 않음), 계획도 고치면 전처럼 다음 감사를 기다림", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-plain-")), calls = [], it = { ...issue(), number: 7, user: { login: "o" }, labels: [] };
  const server = http.createServer((q, res) => { let b = ""; q.on("data", (x) => (b += x)); q.on("end", () => {
    calls.push([q.method, q.url.replace(/\?.*/, ""), b]);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(q.method === "GET" ? (/comments/.test(q.url) ? (/page=1/.test(q.url) ? [review(1, "REVISE")] : []) : it) : {})); }); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const hook = path.join(dir, "hook.mjs"); fs.writeFileSync(hook, `const real = globalThis.fetch; globalThis.fetch = (u, o) => real(String(u).replace("https://api.github.com", "http://127.0.0.1:${server.address().port}"), o);`);
  fs.mkdirSync(path.join(dir, ".orch"));
  const run = (out, cmd = "publish") => new Promise((ok) => { calls.length = 0; fs.writeFileSync(path.join(dir, ".orch/PLAN_REVISED.json"), JSON.stringify(out));
    execFile(process.execPath, ["--import", hook, fileURLToPath(new URL("./plan-revise.mjs", import.meta.url)), cmd], { cwd: dir, encoding: "utf8",
      env: { ...process.env, RUNNER_TEMP: dir, BOT_PAT: "p", GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", ISSUE: "7", ORCH_AUTO: "on", REVISE_MODE: "false", ORCH_REDISPATCH_WAIT_MS: "0" } },
      (_e, o, err) => ok({ log: o + err, writes: calls.filter((c) => c[0] !== "GET").map((c) => `${c[0]} ${c[1].split("/").pop()}`), patched: calls.filter((c) => c[0] === "PATCH").map((c) => JSON.parse(c[2]).body), notes: calls.filter((c) => /comments$/.test(c[1]) && c[0] === "POST").map((c) => JSON.parse(c[2]).body) })); });
  try {
    const only = await run({ partial: true, plain: "쉬운 말이에요" });
    assert.deepEqual(only.writes, ["PATCH 7", "POST comments", "POST labels"], only.log); assert.match(only.patched[0], /"plain": "쉬운 말이에요"/); assert.match(only.notes[0], /짧은 이름만 고치고 바로 시작/);
    // AI가 고치는 사이 사람이 짧은 이름만 넣은 것은 '계획이 바뀜'이 아님 — 결과를 버리지 않는다
    fs.writeFileSync(path.join(dir, "plan-revise-seen"), JSON.stringify([1, planHash(C.parsePlan(body()).plan)])); it.body = body({ plain: "사람이 쓴 말이에요", ...PLAN });
    const HUMAN = /"plain": "사람이 쓴 말이에요"/;
    for (const seen of ["null", JSON.stringify("옛 말이에요"), null]) {   // AI가 볼 때 없었음 · 있었음 · 기록 못 남김(모름)
      const f = path.join(dir, "plan-revise-seen-plain"); fs.rmSync(f, { force: true }); if (seen) fs.writeFileSync(f, seen);
      for (const out of [{ partial: true, context: "새 맥락" }, { partial: true, plain: "AI가 쓴 말이에요", context: "새 맥락" }, { ...PLAN, plain: "옛 말이에요", context: "새 맥락" }]) {
        const kept = await run(out); assert.deepEqual(kept.writes, ["PATCH 7", "POST comments"], kept.log); assert.match(kept.patched[0], HUMAN); assert.match(kept.patched[0], /새 맥락/);
      }
      for (const out of [{ partial: true, plain: "AI가 쓴 말이에요" }, { partial: false, ...PLAN, plain: "옛 말이에요" }]) assert.deepEqual((await run(out)).writes, ["POST comments", "POST labels"], "짧은 이름만 다르면 사람 것을 남기고 본문은 안 건드림");
    }
    // 사람이 안 건드렸으면(준비 때 본 것 = 지금 것) AI가 고친 짧은 이름이 들어간다. 본 것은 prepare가 적는다
    fs.rmSync(path.join(dir, "plan-revise-seen-plain"), { force: true }); await run({}, "prepare");
    assert.equal(fs.readFileSync(path.join(dir, "plan-revise-seen-plain"), "utf8"), JSON.stringify("사람이 쓴 말이에요"));
    assert.match((await run({ partial: true, plain: "AI가 쓴 말이에요" })).patched[0], /"plain": "AI가 쓴 말이에요"/);
    it.body = body(); for (const f of ["plan-revise-seen", "plan-revise-seen-plain"]) fs.rmSync(path.join(dir, f));
    const both = await run({ partial: true, plain: "쉬운 말이에요", context: "새 맥락" });
    assert.deepEqual(both.writes, ["PATCH 7", "POST comments"], both.log); assert.match(both.patched[0], /새 맥락/); assert.match(both.patched[0], /쉬운 말이에요/);
    // 짧은 이름과 함께 적은 다른 고침이 아무것도 안 바꾸면, '고칠 것 없음'으로 시작하지 않고 계획 전체를 쓰게 다시 부른다(올리기 전 검수 지적)
    for (const noop of [{ steps: [{ id: 1, task: "do" }] }, { goal: "목표" }, { steps: [{ id: 1, model: null }] }]) {
      const r = await run({ partial: true, plain: "쉬운 말이에요", ...noop });
      assert.deepEqual(r.writes, ["POST dispatches"], JSON.stringify(noop) + r.log);
    }
    assert.deepEqual((await run({ partial: true })).writes, ["POST comments", "POST labels"], "고칠 것이 없으면 본문은 그대로");
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
