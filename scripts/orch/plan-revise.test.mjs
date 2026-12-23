import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { emptyRun, decideRevise, replacePlan, checkRevised, noteComment, revisePrompt, NOTE_MARK, alreadyDoneComment, samePlan, applyChanges, CHANGES_RULE, WHOLE_RULE } from "./plan-revise.mjs";
import * as C from "./core.mjs";
import { autoNext, MAX_ROUNDS } from "./plan-review.mjs";

const PLAN = { goal: "목표", steps: [{ id: 1, title: "스텝", task: "do", done_when: ["npm test 통과"] }] };
const body = (p = PLAN) => "계획\n\n```json\n" + JSON.stringify(p) + "\n```\n\n끝";
const BOT = { id: 41898282, login: "github-actions[bot]", type: "Bot" };
const review = (round, verdict, findings = [{ step: 1, severity: "high", body: "고칠 것" }]) => ({
  user: BOT, body: `<!-- orch-plan-review:v1 ${JSON.stringify({ round, hash: `h${round}`, verdict, reviewer: "codex", findings })} -->\n### 감사` });
const issue = (o = {}) => ({ state: "open", title: "[plan] x", labels: [], body: body(), ...o });

test("autoNext: OK → go, REVISE → revise (final on the last round), off / no verdict → none", () => {
  assert.deepEqual(autoNext({ review: { verdict: "OK" }, round: 1, auto: true }), { next: "go", final: false });
  assert.deepEqual(autoNext({ review: { verdict: "REVISE" }, round: 1, auto: true }), { next: "revise", final: false });
  assert.deepEqual(autoNext({ review: { verdict: "REVISE" }, round: MAX_ROUNDS, auto: true }), { next: "revise", final: true });
  assert.deepEqual(autoNext({ review: { verdict: "OK" }, round: 1, auto: false }), { next: "none", final: false });
  assert.deepEqual(autoNext({ review: null, round: 1, auto: true }), { next: "none", final: false });
});

test("decideRevise: needs auto, open [plan], not started, latest REVISE not yet handled", () => {
  const c = [review(1, "REVISE")];
  assert.equal(decideRevise({ issue: issue(), comments: c, auto: false }).skip, true);
  assert.equal(decideRevise({ issue: issue({ labels: [{ name: "orch:run" }] }), comments: c, auto: true }).skip, true);
  assert.equal(decideRevise({ issue: issue({ title: "[idea] x" }), comments: c, auto: true }).skip, true);
  assert.equal(decideRevise({ issue: issue(), comments: [review(1, "OK")], auto: true }).skip, true);
  const d = decideRevise({ issue: issue(), comments: c, auto: true });
  assert.equal(d.skip, false);
  assert.equal(d.final, false);
  assert.equal(d.review.round, 1);
  const handled = [...c, { user: { login: "o", type: "User" }, body: `${NOTE_MARK} round:1\n...` }];
  assert.equal(decideRevise({ issue: issue(), comments: handled, owner: "o", auto: true }).skip, true, "same round twice is skipped");
  // 2.30.0: 남이 단 '반영함' 표시로는 수정을 막을 수 없음
  const strangerNote = [...c, { user: { login: "x", type: "User" }, body: `${NOTE_MARK} round:1\n...` }];
  assert.equal(decideRevise({ issue: issue(), comments: strangerNote, owner: "o", auto: true }).skip, false);
  const forged = [{ user: { login: "o", id: 1 }, body: review(3, "REVISE").body }];
  assert.equal(decideRevise({ issue: issue(), comments: forged, auto: true }).skip, true, "only the Actions bot's rounds count");
  const last = [review(1, "REVISE"), review(2, "REVISE"), review(3, "REVISE")];
  assert.equal(decideRevise({ issue: issue(), comments: last, auto: true }).final, true);
});

test("revisePrompt carries the plan, findings and the final-round rule", () => {
  const p = revisePrompt({ plan: PLAN, review: { round: 3, findings: [{ step: 1, severity: "high", body: "고칠 것" }] }, final: true });
  assert.match(p, /"goal": "목표"/);
  assert.match(p, /\[high\] Step 1: 고칠 것/);
  assert.match(p, /마지막 라운드/);
  assert.match(p, /PLAN_REVISED\.json/);
});

test("replacePlan swaps only the first json block; checkRevised keeps the goal and the plan format", () => {
  const next = { ...PLAN, steps: [{ ...PLAN.steps[0], task: "do better" }] };
  const out = replacePlan(body(), next);
  assert.match(out, /^계획\n\n```json\n/);
  assert.match(out, /do better/);
  assert.match(out, /\n```\n\n끝$/);
  assert.equal(replacePlan("no block", next), null);
  assert.equal(checkRevised(JSON.stringify(next), PLAN).ok, true);
  assert.equal(checkRevised("```json\n" + JSON.stringify(next) + "\n```", PLAN).ok, true);
  assert.equal(checkRevised(JSON.stringify({ ...next, goal: "다른 목표" }), PLAN).ok, false);
  assert.equal(checkRevised(JSON.stringify({ goal: "목표", steps: [] }), PLAN).ok, false);
  assert.equal(checkRevised("not json", PLAN).ok, false);
});

test("noteComment: marker with the round, and what happens next", () => {
  assert.match(noteComment({ round: 2, final: false, notes: "1. 반영", changed: true, start: false }), new RegExp(`^${NOTE_MARK} round:2`));
  assert.match(noteComment({ round: 2, final: false, notes: "", changed: true, start: false }), /다음 라운드/);
  assert.match(noteComment({ round: 3, final: true, notes: "", changed: true, start: true }), /바로 시작/);
  assert.match(noteComment({ round: 1, final: false, notes: "", changed: false, start: true }), /그대로 두고 바로 시작/);
  assert.match(noteComment({ round: 1, final: false, notes: "", changed: false, start: false }), /사람이 확인/);
});

test("checkRevised: unreadable model names fall back instead of stopping the plan", async () => {
  const { checkRevised, normalizeModels } = await import("./plan-revise.mjs");
  const old = { goal: "g", steps: [{ id: 1, title: "t", task: "k", done_when: ["d"] }] };
  const out = checkRevised(JSON.stringify({ goal: "g", model: "Opus (DB 변경)", steps: [{ id: 1, title: "t", task: "k", done_when: ["d"], model: null }, { id: 2, title: "t2", task: "k", done_when: ["d"], model: "Claude Sonnet" }] }), old);
  assert.equal(out.ok, true);
  assert.equal(out.plan.model, "opus");
  assert.equal("model" in out.plan.steps[0], false);
  assert.equal(out.plan.steps[1].model, "sonnet");
  assert.equal("model" in normalizeModels({ model: "!!" }), false);
});

test("2.23.1: revising keeps paths·needs and the prompt asks to fill missing ones", () => {
  const p = revisePrompt({ plan: PLAN, review: { findings: [] }, final: false });
  assert.match(p, /paths·needs\)가 빠진|paths\(스텝이 바꿀 파일·폴더\)·needs/);
  const withLanes = { goal: "목표", steps: [
    { id: 1, title: "A", task: "do", done_when: ["npm test 통과"], paths: ["src/a/"], needs: [] },
    { id: 2, title: "B", task: "do", done_when: ["npm test 통과"], paths: ["src/b/"], needs: [] },
  ] };
  const r = checkRevised(JSON.stringify(withLanes), withLanes);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.plan.steps.map((s) => [s.paths, s.needs]), [[["src/a/"], []], [["src/b/"], []]]);
});

test("2.88.0 목표 고치기: 마지막 라운드가 아니면 받고(다음 감사가 다시 봄), 마지막 라운드면 거절 — 사용자 결정 12-12 4번", async () => {
  // PD #183·허브 #508: 감사 지적을 따르다 목표 문장이 바뀌어 거절 → 계획이 몇 시간 멈춤
  const fs = await import("node:fs");
  const moved = JSON.stringify({ ...PLAN, goal: "감사 지적대로 고친 목표" });
  assert.equal(checkRevised(moved, PLAN, { final: false }).ok, true);
  const last = checkRevised(moved, PLAN, { final: true });
  assert.equal(last.ok, false);
  assert.match(last.error, /목표.*마지막 라운드/);
  assert.equal(checkRevised(moved, PLAN).ok, false, "기본값은 예전처럼 막음(부르는 쪽이 라운드를 넘겨야 풀림)");
  assert.equal(checkRevised(JSON.stringify({ goal: "x", steps: [] }), PLAN, { final: false }).ok, false, "형식 검사는 그대로");
  assert.match(revisePrompt({ plan: PLAN, review: { round: 1, findings: [] }, final: false }), /목표 바꿈: 전 → 후, 이유/);
  assert.match(revisePrompt({ plan: PLAN, review: { round: 3, findings: [] }, final: true }), /목표\(goal\) 문장은 한 글자도 바꾸지 않는다/);
  const src = fs.readFileSync(new URL("./plan-revise.mjs", import.meta.url), "utf8");
  assert.match(src, /checkRevised\(read\("\.orch\/PLAN_REVISED\.json"\), d\.plan, \{ final: d\.final, whole: env\.REVISE_MODE === WHOLE \}\)/, "publish가 마지막 라운드인지 넘김");
});

// 2.95.2 — 이미 된 일을 '확인만 하고 닫기' 계획으로 바꾸지 않고 닫는다(12-12 허브 #616: 코드 없는 스텝이 엔진에서 멈춰 사람을 부름).
test("2.95.2 revisePrompt: 이미 된 일은 코드 없는 계획 대신 PLAN_ALREADY_DONE.md", () => {
  const p = revisePrompt({ plan: { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: "y" }] }, review: { round: 1, findings: [] }, final: false });
  assert.match(p, /PLAN_ALREADY_DONE\.md/);
  assert.match(p, /확인만 하고 닫기/);
  assert.match(p, /커밋이 없는 스텝/);
});

test("2.95.2 alreadyDoneComment: 근거가 있으면 닫는 댓글(라운드 표시 포함), 비면 null", () => {
  const c = alreadyDoneComment({ round: 1, reason: "scripts/health.mjs 261~300줄에 이미 따로 try (2.95.1, #615)\n" });
  assert.ok(c.startsWith(`${NOTE_MARK} round:1`));
  assert.match(c, /이미 된 일이라 계획을 닫습니다/);
  assert.match(c, /#615/);
  assert.equal(alreadyDoneComment({ round: 2, reason: "  \n" }), null);
  assert.equal(alreadyDoneComment({ round: 2 }), null);
});

test("2.95.2 engine-plan-revise.yml: Claude가 '이미 됨'을 쓰면 Codex 대체가 다시 계획을 쓰지 않는다", async () => {
  const fs = await import("node:fs");
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-plan-revise.yml", import.meta.url), "utf8");
  assert.match(y, /\[ -f \.orch\/PLAN_REVISED\.json \] \|\| \[ -f \.orch\/PLAN_ALREADY_DONE\.md \]/);
});

test("2.200.0 고쳐도 계획의 phase(로드맵 단계)가 본문에 남는다(상황판이 단계를 묶는 값)", async () => {
  const { decideRevise, replacePlan } = await import("./plan-revise.mjs");
  const { reviewComment, planParts, decide, autoNext } = await import("./plan-review.mjs");
  const BOT = { id: 41898282, type: "Bot", login: "github-actions[bot]" };
  const mk = (n, phase) => ({ ...(phase ? { phase } : {}), goal: "g", steps: Array.from({ length: n }, (_, i) => ({ id: i + 1, title: "t", task: `일 ${i + 1}`, done_when: ["d"] })) });
  const bodyOf = (p) => "앞글\n\n```json\n" + JSON.stringify(p) + "\n```\n뒷글";
  const review = { verdict: "REVISE", summary: "s", findings: [{ step: 1, severity: "medium", body: "지적" }] };
  const comments = [{ user: BOT, body: reviewComment({ round: 1, hash: "h", reviewer: "claude", review, parts: planParts(C.parsePlan(bodyOf(mk(3))).plan) }) }];
  const it = (p) => ({ number: 1, state: "open", title: "[plan] x", labels: [], user: { login: "me" }, body: bodyOf(p) });
  const d = decideRevise({ issue: it(mk(3, "9")), comments, owner: "me", auto: true });
  assert.equal(d.plan.phase, "9", d.reason);
  for (const out of [{ ...mk(3), goal: "새 목표" }, mk(4)]) {
    const r = checkRevised(JSON.stringify(out), d.plan, { final: false });
    assert.equal(JSON.parse(C.planBlockRe().exec(replacePlan(it(mk(3, "9")).body, r.plan))[1]).phase, "9");
  }
  assert.ok(!("phase" in decideRevise({ issue: it(mk(3)), comments, owner: "me", auto: true }).plan));
  // 감사 뒤 누가 스텝을 빼 2개가 돼도 '마지막 라운드' 판단이 감사(decide)·순찰(autoNext)과 같다(#918 검수 지적)
  const small = it(mk(2)), plan = C.parsePlan(small.body).plan;
  assert.equal(decideRevise({ issue: small, comments, owner: "me", auto: true }).final, false);
  assert.equal(decide({ issue: small, comments, env: { GITHUB_REPOSITORY: "me/r", ORCH_OPUS: "true" }, hasCodexKey: false }).round, 2);
  assert.equal(autoNext({ review: { ...review, parts: planParts(C.parsePlan(bodyOf(mk(3))).plan) }, round: 1, auto: true, plan }).final, false);
});

test("2.200.0 고칠 것이 없으면 '바뀜'으로 세지 않는다(엔진이 채운 빈 칸 model:null 때문에 다음 감사를 기다리며 멈추던 것)", () => {
  const plan = C.parsePlan("```json\n" + JSON.stringify(PLAN) + "\n```").plan;
  assert.ok("model" in plan && plan.model === null, "이슈에서 읽은 계획에는 빈 칸이 있음");
  for (const out of [PLAN, plan]) {
    const r = checkRevised(JSON.stringify(out), plan, { final: false });
    assert.equal(r.ok, true, r.error);
    assert.equal(samePlan(r.plan, plan), true);
  }
  const r = checkRevised(JSON.stringify({ ...PLAN, steps: PLAN.steps.map((s) => (s.id === 1 ? { ...s, title: "새 제목" } : s)) }), plan, { final: false });
  assert.equal(samePlan(r.plan, plan), false);
});

const CH = () => ({ goal: "g", context: "맥락 하나. 맥락 둘.", model: "opus", try: "눌러 보기", steps: [1, 2, 3, 4].map((id) => ({ id, title: `t${id}`, task: `앞 ${id}. 고칠 곳. 뒤.`, done_when: ["하나", `둘 ${id}`], stop_if: ["멈춤"], model: id === 1 ? "opus" : null, paths: [`src/${id}`], ...(id > 2 ? { needs: [1] } : {}) })) });

test("2.203.0 [토큰] 고친 곳만 적은 결과를 지금 계획에 넣는다: 적은 곳만 바뀌고 나머지는 한 글자도 안 바뀐다", () => {
  const old = CH(), keep = JSON.stringify(old);
  const r = applyChanges(old, { partial: true, try: "새로 눌러 보기",
    edits: [{ step: 1, field: "task", find: "고칠 곳.", replace: "고친 $& 곳. 새 문장." }, { step: "2", field: "done_when", find: "둘 2", replace: "둘은 맞음" }, { step: 3, field: "stop_if", find: "멈춤", replace: "" }, { step: null, field: "context", find: "맥락 둘.", replace: "맥락 셋." }, { step: 4, field: "task", find: "앞 4.", replace: "" }],
    steps: [{ id: "3", done_when: ["새 기준"], needs: [] }, { id: 1, model: null }, { id: 1, title: "새 제목" }] });
  assert.equal(r.ok, true, r.error);
  const want = CH();
  want.context = "맥락 하나. 맥락 셋."; want.try = "새로 눌러 보기";
  want.steps[0].task = "앞 1. 고친 $& 곳. 새 문장. 뒤."; want.steps[0].title = "새 제목"; delete want.steps[0].model;
  want.steps[1].done_when = ["하나", "둘은 맞음"];
  Object.assign(want.steps[2], { done_when: ["새 기준"], needs: [], stop_if: [] });
  want.steps[3].task = " 고칠 곳. 뒤.";
  assert.deepEqual(r.plan, want);
  assert.equal(JSON.stringify(old), keep, "지금 계획은 안 바뀜");
  // 비울 수 있는 칸은 model(자동 선택)뿐. 고칠 것이 없으면 표시만 적는다
  for (const model of [null, "", " "]) assert.ok(!("model" in applyChanges(old, { partial: true, model }).plan));
  // 자리는 모두 지금 계획에서 찾는다: 적은 차례와 상관없고, 앞 고침이 넣은 글은 찾지 않는다
  const two = [{ step: 1, field: "task", find: "앞 1.", replace: "앞 1. 뒤." }, { step: 1, field: "task", find: " 뒤.", replace: " 끝." }];
  for (const edits of [two, [...two].reverse()]) assert.equal(applyChanges(old, { partial: true, edits }).plan.steps[0].task, "앞 1. 뒤. 고칠 곳. 끝.");
  const items = { ...old, steps: old.steps.map((s) => ({ ...s, done_when: ["가 나", "다 라"] })) };
  assert.deepEqual(applyChanges(items, { partial: true, edits: [{ step: 1, field: "done_when", find: "가 나", replace: "A" }, { step: 1, field: "done_when", find: "다 라", replace: "B" }] }).plan.steps[0].done_when, ["A", "B"], "항목이 다르면 겹친 것이 아님");
  // 지금 값을 그대로 옮긴 칸·이미 빈 칸은 바꾼 것이 아님
  assert.equal(applyChanges(old, { partial: true, max_retries: null, steps: [{ id: 2, model: null, needs: null, title: "새" }] }).plan.steps[1].title, "새");
  for (const same of [{}, { remove: [], edits: [], steps: [] }]) {
    const x = applyChanges(old, { partial: true, ...same });
    assert.deepEqual([x.ok, x.ok && samePlan(x.plan, old)], [true, true], JSON.stringify(same));
  }
});

test("2.203.0 고친 곳이 하나라도 맞지 않으면 아무것도 넣지 않고, 계획 전체를 다시 쓰게 한다", () => {
  const old = CH(), t = (id) => { const { title, task, done_when } = old.steps[id - 1]; return { title, task, done_when }; };
  const good = { step: 1, field: "task", find: "고칠 곳.", replace: "고친 곳." }, e = (o) => ({ edits: [good, { ...good, ...o }] }), s = (...x) => ({ edits: [good], steps: x });
  const bad = [
    // 글 일부: 없음·두 번·빈 글·모르는 칸·어느 스텝인지 없음·목록이 아님
    e({ step: 2, find: "없는 글" }), e({ step: 2, find: "." }), e({ step: 2, find: "" }), e({ step: 2, replace: null }), e({ step: 9 }), e({ step: 2, field: "id" }), e({ step: 3, field: "needs" }), e({ step: 2, done_when: ["x"] }),
    { edits: [good, { id: 2, field: "model", find: "opus", replace: "sonnet" }] }, { edits: [good, { field: "model", find: "opus", replace: "sonnet" }] }, { edits: [good, null] }, { edits: {} }, { edits: null },
    e({ step: 2, field: "title", find: "t2", replace: " " }), e({ step: 2, field: "paths", find: "src/2", replace: "" }), e({ step: 2, field: "paths", find: "src/2", replace: "/abs" }), e({ step: 1, field: "model", find: "opus", replace: "소넷" }),
    // 같은 자리를 두 번·겹쳐서·칸 통째와 함께 고침, 겹쳐 나오는 글, 글을 통째로 지움
    { edits: [good, good] }, { edits: [good, { ...good, replace: "다른 글." }] }, { edits: [good, { ...good, find: "곳. 뒤", replace: "x" }] }, { edits: [good], steps: [{ id: 1, task: "새 앞. 고칠 곳. 뒤." }] }, { context: "새 맥락. 맥락 둘.", edits: [{ step: null, field: "context", find: "맥락 둘.", replace: "x" }] },
    { edits: [{ step: null, field: "try", find: "눌러 보기", replace: "" }] },
    // 적은 것이 있는데 바뀌는 것이 없음, 스텝을 통째로 늘어놓음(빠진 스텝이 '빼라'는 뜻일 수 있음)
    { edits: [{ ...good, replace: good.find }] }, { edits: [good, { ...good, step: 2, replace: good.find }] }, { goal: "g" }, { steps: [{ id: 2, title: "t2" }] }, { steps: [old.steps[0], old.steps[1]] }, { steps: [{ ...old.steps[0], title: "새" }, old.steps[1]] }, { steps: old.steps },
    // 칸 통째로: 모르는 칸·비움·틀린 모양·못 읽는 모델·같은 칸 두 번·없는 스텝·틀린 needs
    s({ id: 2, titel: "x" }), s({ id: 2, title: "" }), s({ id: 2, paths: [] }), s({ id: 2, stop_if: null }), s({ id: 2, done_when: [] }), s({ id: 2, done_when: "글" }), s({ id: 2, model: "소넷" }), s({ id: 2, title: "x" }, { id: 2, title: "y" }),
    s({ id: 9, title: "x" }), s({ title: "x" }), s(null), s({ id: 2, needs: [9] }), { steps: {} },
    { goal: "" }, { goal: " " }, { context: null }, { context: ["x"] }, { try: "글".repeat(2001) }, { model: "소넷" }, { phase: "3" }, { edit: [good] },
    // 스텝을 넣고 빼는 고침은 받지 않는다: 새 스텝, 빼기, 번호를 스스로 당겨 적음(빼기 표시가 있든 없든, 몇 개든)
    s({ id: 5, title: "새", task: "일", done_when: ["d"] }), { remove: [2] }, s({ id: 2, ...t(3) }, { id: 3, ...t(4) }), { remove: [2], steps: [{ id: 2, ...t(3) }, { id: 3, ...t(4) }] }, s({ id: 3, task: t(4).task }),
  ];
  for (const part of bad) {
    const r = checkRevised(JSON.stringify({ partial: true, ...part }), old, { final: false, whole: false });
    assert.deepEqual([r.ok, r.retryWhole, "plan" in r], [false, true, false], JSON.stringify(part));
    assert.match(r.error, /^고친 곳을 계획에 넣지 못함 — ./);
  }
  // 겹쳐서 두 번 나오는 글도 두 번으로 센다
  const rep = CH(); rep.steps[0].task = "npm test && npm test && npm test";
  assert.match(applyChanges(rep, { partial: true, edits: [{ step: 1, field: "task", find: "npm test && npm test", replace: "x" }] }).error, /2번 나옴/);
  const run = (part, o) => checkRevised(typeof part === "string" ? part : JSON.stringify(part), old, { final: false, whole: false, ...o });
  // 표시(partial)가 없거나 다르면 전체인지 일부인지 알 수 없다. 읽을 수 없는 글·같은 이름의 칸 두 번(앞의 것이 말없이 사라짐)·틀린 전체·마지막 라운드의 바뀐 목표도 한 번 다시 쓰게 한다
  const G = JSON.stringify([good]), dup = [`{"partial":true,"edits":${G},"edits":${G.replace("고친", "x")}}`, `{"partial":true,"steps":[{"id":1,"title":"a","title":"b"}]}`, `{"partial":true,"edits":${G},"edi\\u0074s":[]}`];
  for (const part of [{ edits: [good] }, { ...old, edits: [good] }, { ...old, remove: [2] }, { ...old, partial: "true" }, { steps: [{ id: 3, task: "고침" }] }, { goal: "g", steps: [old.steps[0]] }, {}, [], [{ partial: true }], null, 3, "{깨짐", ...dup, { partial: false, steps: [] }])
    assert.equal(run(part).retryWhole, true, JSON.stringify(part));
  assert.equal(run({ ...old, goal: "새 목표" }, { final: true }).retryWhole, true);
  // 다시 부른 실행(whole)과 아무것도 안 적은 결과는 되풀이하지 않는다
  for (const [part, o] of [["", {}], ["  ", {}], ["{깨짐", { whole: true }], [{ partial: true, edits: [good] }, { whole: true }], [{ ...old, goal: "새 목표" }, { whole: true, final: true }]]) {
    const r = run(part, o);
    assert.deepEqual([r.ok, r.retryWhole], [false, undefined], JSON.stringify(part));
  }
  // 계획 전체를 적은 결과: 스텝을 빼려면 partial:false를 적는다. 적는 법에만 쓰는 칸은 계획에 남기지 않는다
  for (const [part, o] of [[old, {}], [{ partial: false, edits: [], remove: [], ...old }, {}], [{ partial: false, ...old, steps: old.steps.slice(0, 1) }, {}], [{ ...old, steps: old.steps.slice(0, 1) }, { whole: true }]]) {
    const r = run({ ...part, context: "새" }, o);
    assert.deepEqual([r.ok, r.plan.context, r.plan.steps.length, Object.keys(r.plan).filter((k) => ["partial", "edits", "remove"].includes(k))], [true, "새", part.steps.length, []]);
  }
});

test("2.203.0 고친 곳만 적은 결과도 마지막 라운드에 목표를 못 바꾸고, 로드맵 단계(phase)는 이어받는다", () => {
  const old = { phase: "2", ...CH() }, run = (part, final) => checkRevised(JSON.stringify({ partial: true, ...part }), old, { final, whole: false });
  assert.match(run({ goal: "새 목표" }, true).error, /마지막 라운드/);
  assert.equal(run({ goal: "새 목표" }, false).plan.goal, "새 목표");
  assert.equal(run({ phase: "2", context: "새" }, true).plan.phase, "2");
});

test("2.203.0 지시문: 보통은 고친 곳만 적게 하고, 다시 부른 실행은 계획 전체를 적게 한다", () => {
  const ask = (o) => revisePrompt({ plan: PLAN, review: { round: 1, findings: [] }, final: false, ...o });
  for (const final of [false, true]) assert.ok(ask({ final }).includes(CHANGES_RULE) && !ask({ final }).includes(WHOLE_RULE));
  assert.ok(ask({ whole: true }).includes(WHOLE_RULE) && !ask({ whole: true }).includes('"partial"'));
  // 지시문의 예시가 실제로 넣어지는 모양
  const sample = JSON.parse(CHANGES_RULE.split("\n").find((l) => l.includes('{"partial":true')).trim()), old = CH();
  old.steps[1].task = "지금 글 그대로";
  assert.equal(applyChanges(old, sample).ok, true);
  assert.match(CHANGES_RULE, /`\{"partial":true\}`만/);
  assert.match(CHANGES_RULE, /"partial":false/);
});

test("2.213.0 [없음·실패·되풀이] 결과 파일 없이 끝난 계획 고치기는 한 번 더 부르고, 한도로 끝났거나 AI가 안 돌았거나 두 번째면 부르지 않음", () => {
  const ran = JSON.stringify([{ type: "result", subtype: "success", is_error: false }]), limited = JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } }]);
  for (const text of ["", null, " \n"]) assert.equal(emptyRun({ text, transcript: ran, mode: "false" }), true, JSON.stringify(text));
  assert.equal(emptyRun({ text: "{", transcript: ran, mode: "" }), false, "적은 것이 있으면 checkRevised가 정함");
  assert.equal(emptyRun({ text: "", transcript: limited, mode: "" }), false, "한도");
  for (const transcript of ["", null, undefined]) assert.equal(emptyRun({ text: "", transcript, mode: "" }), false, "AI가 안 돎");
  assert.equal(emptyRun({ text: "", transcript: JSON.stringify([{ type: "result", is_error: true, result: "OAuth token has expired" }]), mode: "false" }), false, "로그인 만료");
  for (const mode of ["again", "whole"]) assert.equal(emptyRun({ text: "", transcript: ran, mode }), false, mode);
});

test("2.213.0 [경로·순서] publish 실제 실행: 결과가 없으면 again으로 다시 부르고 댓글을 달지 않음, 그 실행도 없으면 멈췄다고 알림, 다시 부르기가 거절되면 예전처럼 알림", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-empty-")), calls = [];
  const it = { ...issue(), number: 7, user: { login: "o" }, labels: [] };
  const server = http.createServer((q, res) => { let b = ""; q.on("data", (x) => (b += x)); q.on("end", () => {
    calls.push([q.method, q.url.replace(/\?.*/, ""), b]);
    const send = (code, v) => { res.writeHead(code, { "content-type": "application/json" }); res.end(v === undefined ? "" : JSON.stringify(v)); };
    if (/dispatches$/.test(q.url)) return send(server.refuse ? 422 : 204, server.refuse ? {} : undefined);
    if (q.method === "GET") return send(200, /comments/.test(q.url) ? (/page=1/.test(q.url) ? [review(1, "REVISE")] : []) : it);
    return send(200, {}); }); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const hook = path.join(dir, "hook.mjs"); fs.writeFileSync(hook, `const real = globalThis.fetch; globalThis.fetch = (u, o) => real(String(u).replace("https://api.github.com", "http://127.0.0.1:${server.address().port}"), o);`);
  fs.writeFileSync(path.join(dir, "claude-execution-output.json"), JSON.stringify([{ type: "result", subtype: "success" }]));
  const run = (mode) => new Promise((ok) => { calls.length = 0; execFile(process.execPath, ["--import", hook, fileURLToPath(new URL("./plan-revise.mjs", import.meta.url)), "publish"], { cwd: dir, encoding: "utf8",
    env: { ...process.env, RUNNER_TEMP: dir, BOT_PAT: "p", GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", ISSUE: "7", ORCH_AUTO: "on", REVISE_MODE: mode, ORCH_REDISPATCH_WAIT_MS: "0" } }, (e, out, err) => ok({ out: out + err, sent: calls.filter((c) => /dispatches$/.test(c[1])).map((c) => JSON.parse(c[2]).inputs), notes: calls.filter((c) => c[0] === "POST" && /comments$/.test(c[1])).map((c) => c[2]) })); });
  try {
    const first = await run("false"); assert.deepEqual(first.sent, [{ issue: "7", final: "again" }], first.out); assert.deepEqual(first.notes, []);
    const second = await run("again"); assert.deepEqual(second.sent, []); assert.equal(second.notes.length, 1); assert.match(second.notes[0], /쓰지 못해 멈췄습니다/);
    server.refuse = true; const refused = await run("false"); assert.equal(refused.sent.length, 3); assert.equal(refused.notes.length, 1);
    // 2.241.0: Claude 한도로 끝났으면 다시 부르지 않고 한도 표시만(순찰이 풀린 뒤 부름)
    const ran = fs.readFileSync(path.join(dir, "claude-execution-output.json"));
    fs.writeFileSync(path.join(dir, "claude-execution-output.json"), JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 900 } }]));
    server.refuse = false; const cut = await run("false"); assert.deepEqual(cut.sent, [], cut.out); assert.equal(cut.notes.length, 1); assert.match(cut.notes[0], /⏸️ 계획 고치기: Claude 사용량 한도.*순찰이 다시 부르지 않습니다.*plan-revise/); assert.doesNotMatch(cut.notes[0], /orch-plan-limit/, "사람이 쓴 계획");
    it.body = `<!-- orch:auto-plan -->\n${it.body}`; it.updated_at = new Date().toISOString(); const own = await run("false"); assert.equal(own.notes.length, 1, own.out); assert.match(own.notes[0], /orch-plan-limit:v1 .*계획 고치기: Claude 사용량 한도/);
    fs.writeFileSync(path.join(dir, "claude-execution-output.json"), ran);
    fs.mkdirSync(path.join(dir, ".orch")); fs.writeFileSync(path.join(dir, ".orch/PLAN_REVISED.json"), "{"); server.refuse = false;
    assert.deepEqual((await run("again")).sent, [{ issue: "7", final: "whole" }], "다시 부른 실행이 적은 것이 맞지 않으면 계획 전체를 쓰게 한 번");
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
