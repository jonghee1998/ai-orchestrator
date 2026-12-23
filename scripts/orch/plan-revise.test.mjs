import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { decideRevise, replacePlan, checkRevised, noteComment, revisePrompt, NOTE_MARK, alreadyDoneComment, samePlan, retryPrompt } from "./plan-revise.mjs";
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
  assert.match(src, /checkRevised\(read\("\.orch\/PLAN_REVISED\.json"\), d\.plan, \{ final: d\.final \}\)/, "publish가 마지막 라운드인지 넘김");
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
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-plan-revise.yml", import.meta.url), "utf8");
  assert.match(y, /if node "\$RUNNER_TEMP\/orch\/plan-revise\.mjs" usable; then exit 0; fi/);   // 2.205.0: 파일이 있기만 한 것이 아니라 쓸 수 있을 때만
});

test("2.203.0 [토큰] 고친 곳만 적은 결과를 지금 계획에 합친다: 글 일부·칸·새 스텝·빼기", async () => {
  const { mergePartial, PARTIAL_RULE } = await import("./plan-revise.mjs");
  const old = { goal: "g", context: "맥락 하나. 맥락 둘.", steps: [
    { id: 1, title: "a", task: "앞 문장. 고칠 문장. 뒤 문장.", done_when: ["하나", "둘은 틀림"], paths: ["x"], needs: [] },
    { id: 2, title: "b", task: "그대로", done_when: ["셋"], paths: ["y"], needs: [1] }] };
  const keep = JSON.stringify(old);
  const { plan, problems } = mergePartial(old, { partial: true, context: "새 맥락. 맥락 둘.", edits: [
    { step: 1, field: "task", find: "고칠 문장.", replace: "고친 $& 문장. 새 문장." }, { step: 1, field: "done_when", find: "둘은 틀림", replace: "둘은 맞음" },
    { step: null, field: "context", find: "맥락 둘.", replace: "맥락 셋." }], steps: [{ id: 2, needs: [] }, { id: 3, title: "c", task: "새", done_when: ["넷"], paths: ["z"], needs: [2] }] });
  assert.deepEqual(problems, []);
  assert.equal(plan.steps[0].task, "앞 문장. 고친 $& 문장. 새 문장. 뒤 문장.", "바꾸는 글의 $ 기호는 그대로");
  assert.deepEqual(plan.steps[0].done_when, ["하나", "둘은 맞음"]);
  assert.equal(plan.context, "새 맥락. 맥락 셋.");
  assert.deepEqual(plan.steps[1], { ...old.steps[1], needs: [] }, "적은 칸만 바뀜");
  assert.deepEqual(plan.steps.map((s) => s.id), [1, 2, 3]);
  assert.ok(!("partial" in plan) && !("edits" in plan));
  assert.equal(JSON.stringify(old), keep, "지금 계획은 안 바뀜");
  assert.deepEqual(mergePartial(old, { partial: true, remove: [2] }).plan.steps.map((s) => s.id), [1]);
  assert.match(revisePrompt({ plan: PLAN, review: { round: 1, findings: [] }, final: false }), /"partial":true/);
  assert.ok(PARTIAL_RULE.includes("딱 한 번만"));
});

test("2.203.0 못 넣은 고침은 버리지 않고 알리고, 하나도 못 넣으면 실패로 친다(지적을 안 고친 계획이 시작되지 않게)", async () => {
  const { mergePartial } = await import("./plan-revise.mjs");
  const old = { goal: "g", steps: [{ id: 1, title: "a", task: "같은 말 같은 말", done_when: ["d"] }] };
  const bad = [{ step: 1, field: "task", find: "없는 글", replace: "x" }, { step: 1, field: "task", find: "같은 말", replace: "x" }, { step: 9, field: "task", find: "a", replace: "b" },
    { step: 1, field: "없는칸", find: "a", replace: "b" }, { step: 1, field: "task", find: "", replace: "b" }, null, { step: 1, field: "id", find: "1", replace: "2" }];
  const r = mergePartial(old, { partial: true, edits: bad, remove: [7], steps: [null, { title: "번호 없음" }] });
  assert.equal(r.problems.length, 10);
  assert.deepEqual(r.plan, old);
  assert.match(r.problems.join("\n"), /2번 나옴/);
  const all = checkRevised(JSON.stringify({ partial: true, edits: bad }), old, { final: false });
  assert.equal(all.ok, false); assert.match(all.error, /하나도 넣지 못함/);
  const some = checkRevised(JSON.stringify({ partial: true, edits: bad.slice(0, 1), steps: [{ id: 1, title: "새 제목" }] }), old, { final: false });
  assert.equal(some.ok, true); assert.equal(some.problems.length, 1); assert.equal(some.plan.steps[0].title, "새 제목");
  const none = checkRevised(JSON.stringify({ partial: true }), old, { final: false });
  assert.equal(none.ok, true, "고칠 것이 없다고 판단한 결과는 그대로 정상"); assert.deepEqual(none.plan, old);
  assert.equal(checkRevised(JSON.stringify({ partial: true, goal: "다른 목표" }), old, { final: true }).ok, false, "마지막 라운드의 목표 바꿈은 여전히 거절");
  assert.equal(checkRevised(JSON.stringify({ partial: true, remove: [1] }), old, { final: false }).ok, false, "스텝이 하나도 없는 계획은 거절");
  assert.deepEqual(checkRevised(JSON.stringify(old), old, { final: false }).plan, old, "계획 전체를 적은 옛 형식도 받음");
});

test("2.203.0 고친 곳만: 목록이 아닌 칸·모르는 칸은 조용히 버리지 않고 알린다", () => {
  const old = { goal: "g", steps: [1, 2].map((id) => ({ id, title: `t${id}`, task: `일 ${id}`, done_when: ["d"], paths: [`src/${id}.ts`], needs: id === 2 ? [1] : [] })) };
  for (const [part, re] of [[{ edits: { step: 1, field: "task", find: "일", replace: "x" } }, /edits가 목록이 아님/], [{ edit: [{ step: 1, field: "task", find: "일 1", replace: "x" }] }, /모르는 칸 'edit'/], [{ steps: [{ id: 1, donewhen: ["x"] }] }, /Step 1: 모르는 칸 'donewhen'/]]) {
    const r = checkRevised(JSON.stringify({ partial: true, ...part }), old, { final: false });
    assert.equal(r.ok, false, "하나도 안 바뀌었는데 알릴 것이 있으면 실패");
    assert.match(r.error, re);
  }
  const some = checkRevised(JSON.stringify({ partial: true, remove: 3, edits: [{ step: 1, field: "task", find: "일 1", replace: "새 일" }] }), old);
  assert.equal(some.ok, true);
  assert.equal(some.plan.steps[0].task, "새 일");
  assert.deepEqual(some.problems, ["remove가 목록이 아님"]);
});

test("2.203.0 고친 곳만: 가운데 스텝을 빼면 번호를 다시 매기고, 뺀 스텝을 기다리던 스텝은 그 앞 스텝을 기다린다", () => {
  const step = (id, needs) => ({ id, title: `t${id}`, task: `일 ${id}`, done_when: ["d"], ...(needs ? { needs } : {}) });
  const old = { goal: "g", steps: [step(1, []), step(2, [1]), step(3, [2]), step(4, [2, 3])] };
  const r = checkRevised(JSON.stringify({ partial: true, remove: [2], edits: [{ step: 3, field: "task", find: "일 3", replace: "고친 셋" }], steps: [{ ...step(7, [4]), title: "새 스텝" }] }), old, { final: false });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.plan.steps.map((s) => [s.id, s.title, s.needs]), [[1, "t1", []], [2, "t3", [1]], [3, "t4", [1, 2]], [4, "새 스텝", [3]]]);
  assert.equal(r.plan.steps[1].task, "고친 셋", "고침은 지금 계획의 번호로");
  const first = checkRevised(JSON.stringify({ partial: true, remove: [1] }), old, { final: false });
  assert.deepEqual(first.plan.steps.map((s) => s.needs), [[], [1], [1, 2]]);
  const noNeeds = checkRevised(JSON.stringify({ partial: true, remove: [2] }), { goal: "g", steps: [step(1), step(2), step(3, [2])] }, { final: false });
  assert.deepEqual(noNeeds.plan.steps.map((s) => s.needs), [[], [1]], "needs가 없던 스텝은 바로 앞 스텝을 기다리던 것");
  // 적은 스텝과 안 적은 스텝이 섞인 계획에서 이어진 두 스텝을 뺌: 빼는 순서와 상관없이 같은 결과
  const mix = { goal: "g", steps: [step(1), step(2), step(3), step(4, []), step(5, [3])] };
  for (const remove of [[2, 3], [3, 2]]) assert.deepEqual(checkRevised(JSON.stringify({ partial: true, remove }), mix, { final: false }).plan.steps.map((s) => [s.title, s.needs]), [["t1", []], ["t4", []], ["t5", [1]]]);
  const plain = checkRevised(JSON.stringify({ partial: true, remove: [2] }), { goal: "g", steps: [step(1), step(2), step(3)] }, { final: false });
  assert.deepEqual(plain.plan.steps.map((s) => s.needs), [undefined, undefined], "아무도 안 적은 계획은 그대로 차례대로");
  // 뺀 스텝을 새 needs에 적음 → 그 스텝이 기다리던 것, 없는 번호 → 원래대로 + 알림
  const w = checkRevised(JSON.stringify({ partial: true, remove: [2], steps: [{ id: 4, needs: [2] }] }), old, { final: false });
  assert.deepEqual([w.plan.steps[2].title, w.plan.steps[2].needs, w.problems], ["t4", [1], []]);
  const x = checkRevised(JSON.stringify({ partial: true, steps: [{ id: 4, title: "새 제목", needs: [9] }] }), old, { final: false });
  assert.deepEqual(x.plan.steps[3].needs, old.steps[3].needs, "틀린 needs는 원래대로");
  assert.match(x.problems[0], /Step 4: needs에 없거나 뒤에 있는 스텝/);
});

test("2.203.0 고친 곳만: 비워 둔 칸은 '안 바꿈'이라 계획의 맥락이 지워지지 않는다", () => {
  const old = { goal: "g", context: "중요한 맥락", steps: [{ id: 1, title: "a", task: "일", done_when: ["d"] }] };
  for (const context of ["", "  \n ", null]) {
    const r = checkRevised(JSON.stringify({ partial: true, context, goal: "", edits: [{ step: 1, field: "task", find: "일", replace: "새 일" }] }), old);
    assert.deepEqual([r.ok, r.plan.context, r.plan.goal, r.plan.steps[0].task, r.problems], [true, "중요한 맥락", "g", "새 일", []]);
  }
  // 스텝 안의 빈 값도 같다(전에는 계획 검사에 걸려 함께 낸 고침까지 모두 버려졌다 — #918 검수 지적)
  const st = { goal: "g", steps: [{ id: 1, title: "a", task: "일", done_when: ["d"], stop_if: ["멈춤"], paths: ["src/a"], needs: [] }, { id: 2, title: "b", task: "둘", done_when: ["d"], needs: [1] }] };
  const r = checkRevised(JSON.stringify({ partial: true, steps: [{ id: 1, title: "  ", task: "새 일", done_when: [], stop_if: null, paths: [], needs: null, model: null }, { id: "2", paths: null, needs: [] }] }), st, { final: false });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.problems, ["stop_if", "paths", "needs"].map((k) => `Step 1 ${k}: 비워 적어 안 바꿈`), "뺄 수도 있던 칸은 알림");
  assert.deepEqual(r.plan.steps, [{ ...st.steps[0], task: "새 일" }, { ...st.steps[1], needs: [] }], "needs: []는 뜻이 있어 바꿈");
  assert.deepEqual(checkRevised(JSON.stringify({ partial: true, steps: [{ id: 1, stop_if: [] }] }), st, { final: false }).plan.steps[0].stop_if, [], "stop_if: []도 뜻이 있음");
});

test("2.203.0 고친 곳만: model을 비우면 지워 자동 선택으로 돌리고, 그 고침뿐이어도 '바뀜'으로 센다", () => {
  const old = { goal: "g", model: "opus", try: "눌러 보기", steps: [{ id: 1, title: "a", task: "일", done_when: ["d"], model: "opus" }, { id: 2, title: "b", task: "둘", done_when: ["d"] }] };
  const one = (part) => { const r = checkRevised(JSON.stringify({ partial: true, ...part }), old, { final: false }); assert.deepEqual([r.ok, r.problems], [true, []]); return { ...r, same: samePlan(r.plan, old) }; };
  for (const model of [null, "", " "]) {
    const step = one({ steps: [{ id: 1, model }] }), top = one({ model });
    assert.deepEqual([step.plan.steps[0].model ?? null, step.plan.model, step.same], [null, "opus", false]);
    assert.deepEqual([top.plan.model ?? null, top.plan.steps[0].model, top.same], [null, "opus", false]);
    assert.equal(one({ steps: [{ id: 2, model }] }).same, true, "원래 비어 있던 model은 바뀜이 아님");
  }
  assert.equal(one({ edits: [{ step: 1, field: "model", find: "opus", replace: "" }] }).plan.steps[0].model ?? null, null);
  const tried = one({ edits: [{ step: null, field: "try", find: "눌러 보기", replace: "" }] });
  assert.deepEqual([tried.plan.try, tried.same], ["", false]);
  assert.match(revisePrompt({ plan: PLAN, review: { round: 1, findings: [] }, final: false }), /`model`은 null이면 지워서[^\n]*`stop_if: \[\]`/);
});

test("2.203.0 고친 곳만: 못 읽는 모델 이름·어느 스텝인지 없는 edits·partial 표시 빠짐을 조용히 넘기지 않는다", async () => {
  const { problemNote } = await import("./plan-revise.mjs");
  const old = { goal: "g", model: "opus", try: "눌러", steps: [1, 2, 3].map((id) => ({ id, title: "t", task: `일 ${id}`, done_when: ["d"], ...(id < 3 ? { model: "opus" } : { needs: [1] }) })) };
  const run = (part) => checkRevised(JSON.stringify(part), old, { final: false });
  const lost = (part, re) => { const x = run({ partial: true, ...part }); assert.equal(x.ok, false, JSON.stringify(part)); assert.match(x.error, re); };
  lost({ steps: [{ id: 1, model: "소넷" }] }, /Step 1 model: 형식/);
  lost({ model: "소넷" }, /model: 형식/);
  lost({ edits: [{ step: 1, field: "model", find: "opus", replace: "소넷" }] }, /Step 1 model: 고친 값의 형식/);
  lost({ edits: [{ id: 2, field: "model", find: "opus", replace: "sonnet" }] }, /어느 스텝인지\(step\) 없음/);
  lost({ try: "" }, /try: 비워 적어 안 바꿈/);
  lost({ remove: [9] }, /뺄 스텝 9이 없음/);
  lost({ steps: [{ id: 3, needs: [9] }] }, /Step 3: needs에 없거나 뒤에 있는 스텝 — 원래대로 둠/);
  const more = run({ partial: true, edits: [{ step: 1, field: "task", find: "일 1", replace: "새 일", done_when: ["새 기준"] }] });
  assert.deepEqual([more.plan.steps[0].task, more.problems.length], ["새 일", 1]);
  assert.match(more.problems[0], /모르는 칸 done_when/);
  for (const partial of ["true", undefined, false]) {
    const x = run({ ...old, partial, edits: [{ step: 2, field: "task", find: "일 2", replace: "새 둘" }] });
    assert.deepEqual([x.ok, x.plan.steps[1].task, x.problems.length], [true, "새 둘", partial ? 0 : 1], String(partial));
  }
  // 알림이 많으면 몇 개가 더 있는지 밝힌다
  const note = problemNote(Array.from({ length: 40 }, (_, i) => `Step ${i} task: ${"가".repeat(60)}`)), shown = note.split("\n- Step").length - 1;
  assert.match(note, new RegExp(`고침 40개[\\s\\S]*- 외 ${40 - shown}개$`));
  assert.ok(note.length < 1200);
  assert.equal(problemNote([]), "");
});

test("2.203.0 고친 곳만: 새 스텝 둘이 같은 번호를 쓰면 뒤의 스텝 칸이 앞 스텝에 섞이지 않고, 한 스텝의 다른 칸을 나눠 적으면 합친다", () => {
  const old = { goal: "g", steps: [1, 2].map((id) => ({ id, title: `t${id}`, task: "일", done_when: ["d"] })) };
  const one = (steps) => checkRevised(JSON.stringify({ partial: true, steps }), old);
  const r = one([{ id: 3, title: "A", task: "에이", done_when: ["a"] }, { id: 3, title: "B", task: "비", done_when: ["b"], paths: ["src/b"], needs: [1], stop_if: ["B 전용"], model: "opus" }]);
  const a = r.plan.steps[2];
  assert.deepEqual([r.ok, r.plan.steps.length, a.title, a.task], [true, 3, "A", "에이"]);
  assert.doesNotMatch(JSON.stringify(a), /src\/b|B 전용|opus|needs":\[1\]/);
  assert.match(r.problems.join(), /Step 3: .*\('B'\)은 통째로 넣지 않음/);
  const split = one([{ id: 1, title: "새 제목" }, { id: 1, stop_if: ["멈춤"] }]);
  assert.deepEqual([split.plan.steps[0].title, split.plan.steps[0].stop_if, split.problems ?? []], ["새 제목", ["멈춤"], []]);
});

test("2.203.0 마지막 라운드에는 계획 전체를 적게 한다(못 넣은 고침을 봐 줄 다음 감사가 없음)", async () => {
  const { PARTIAL_RULE, WHOLE_RULE } = await import("./plan-revise.mjs");
  const ask = (final) => revisePrompt({ plan: PLAN, review: { round: 1, findings: [] }, final });
  assert.ok(ask(false).includes(PARTIAL_RULE) && !ask(false).includes(WHOLE_RULE));
  assert.ok(ask(true).includes(WHOLE_RULE) && !ask(true).includes(PARTIAL_RULE) && !ask(true).includes('"partial":true'));
  // 그래도 고친 곳만 적었으면 넣을 수 있는 것은 넣고 나머지는 댓글로 알린다
  const old = { goal: "g", steps: [{ id: 1, title: "a", task: "할 일", done_when: ["d"] }] };
  const r = checkRevised(JSON.stringify({ partial: true, edits: [{ step: "1", field: "task", find: "할 일", replace: "고친 일" }, { step: 7, field: "task", find: "x", replace: "일곱째" }] }), old, { final: true });
  assert.deepEqual([r.ok, r.plan.steps[0].task, r.problems.length], [true, "고친 일", 1]);
  assert.match(r.problems[0], /^Step 7 task/);
});

test("2.203.0 고친 곳만: 칸 하나의 모양이 틀려도 나머지 고침은 들어가고, 틀린 칸은 알린다", () => {
  const old = { goal: "g", try: "눌러 보기", steps: [1, 2].map((id) => ({ id, title: `t${id}`, task: `일 ${id}`, done_when: ["d"], paths: [`src/${id}`], needs: id === 2 ? [1] : [] })) };
  const bad = [[{ steps: [{ id: 1, done_when: "글" }] }, /Step 1 done_when: 형식/], [{ steps: [{ id: 1, paths: ["/etc"] }] }, /Step 1 paths: 형식/], [{ steps: [{ id: 2, needs: 1 }] }, /Step 2 needs: 형식/], [{ steps: [{ id: 1, needs: [2] }] }, /Step 1: needs에 없거나 뒤에 있는/],
    [{ steps: [{ id: 3, title: "새것" }] }, /새 스텝 3: 제목·할 일·완료 기준/], [{ max_retries: 9 }, /max_retries: 형식/], [{ goal: ["x"] }, /^goal: /], [{ context: ["x"] }, /context: 형식/], [{ steps: [{ id: 0, title: "a", task: "b", done_when: ["c"] }] }, /id 없는 스텝/], [{ edits: [{ step: 1, field: "done_when", find: "d", replace: "" }] }, /칸이 비어/],
    [{ edits: [{ step: 1, field: "paths", find: "src/1", replace: "/abs" }] }, /Step 1 paths: 고친 값의 형식/], [{ edits: [{ step: 1, field: "paths", find: "src/1", replace: "src/../x" }] }, /Step 1 paths: 고친 값의 형식/], [{ edits: [{ step: null, field: "try", find: "눌러", replace: "글".repeat(2001) }] }, /계획 try: 고친 값의 형식/],
    [{ steps: [3, 3].map((id, i) => ({ id, title: `새${i}`, task: "일", done_when: ["d"] })) }, /Step 3: 같은 칸\(title·task·done_when\)을 두 번 적어 뒤에 적은 것\('새1'\)은 통째로/], [{ steps: [{ id: 1, title: "첫째" }, { id: 1, title: "둘째", stop_if: ["s"] }] }, /Step 1: 같은 칸\(title\)/]];
  for (const [part, re] of bad) for (const final of [true, false]) {
    const edits = [...(part.edits ?? []), { step: 2, field: "task", find: "일 2", replace: "고친 둘" }];
    const r = checkRevised(JSON.stringify({ partial: true, ...part, edits }), old, { final });
    assert.equal(r.ok, true, r.error);
    assert.match(r.plan.steps[1].task, /^고친 둘/);
    assert.equal(r.problems.length, 1); assert.match(r.problems[0], re);
    assert.deepEqual(r.plan.steps.slice(0, 2).map((s) => [s.done_when, s.paths]), [[["d"], ["src/1"]], [["d"], ["src/2"]]]);
  }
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
  for (const out of [{ partial: true, edits: [{ step: 1, field: "task", find: "일 1", replace: "새 일" }] }, { ...mk(3), goal: "새 목표" }]) {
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
  for (const out of [{ partial: true }, PLAN, { partial: true, steps: [{ id: 1 }] }]) {
    const r = checkRevised(JSON.stringify(out), plan, { final: false });
    assert.equal(r.ok, true, r.error);
    assert.equal(samePlan(r.plan, plan), true);
  }
  const r = checkRevised(JSON.stringify({ partial: true, steps: [{ id: 1, title: "새 제목" }] }), plan, { final: false });
  assert.equal(samePlan(r.plan, plan), false);
});

const BIG = { goal: "목표", context: "바탕", max_retries: 2, steps: [
  { id: 1, title: "A", task: "가를 고친다.\n(1) 90%를 본다.", done_when: ["첫 줄"], paths: ["a.py"], needs: [] }, { id: 2, title: "B", task: "나를 고친다.", done_when: ["첫 줄"], paths: ["b.py"], needs: [] }] };
test("2.205.0 [경로·실패·없음] check·usable 실제 실행: 결과가 없거나 못 읽으면 같은 대화에 한 번 더, 있거나 이미 된 일이거나 한도면 다시 안 부름", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-")), tmp = path.join(dir, "tmp"), out = path.join(dir, "out");
  const id = "0f0e0d0c-1111-4222-8333-444455556666", script = fileURLToPath(new URL("./plan-revise.mjs", import.meta.url));
  const run = (cmd) => { fs.writeFileSync(out, ""); const r = spawnSync(process.execPath, [script, cmd], { cwd: dir, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: tmp, GITHUB_OUTPUT: out, BOT_PAT: "" } }); return { code: r.status, out: fs.readFileSync(out, "utf8"), log: r.stdout + r.stderr }; };
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  const edit = (find) => put(".orch/PLAN_REVISED.json", JSON.stringify({ partial: true, edits: [{ step: 1, field: "task", find, replace: "새 글" }] }));
  try {
    put("tmp/plan-revise-plan.json", JSON.stringify({ plan: BIG, final: false }));
    const talk = (extra = []) => put("tmp/claude-execution-output.json", JSON.stringify([{ type: "system", subtype: "init", session_id: id }, ...extra, { type: "result", subtype: "success", is_error: false }]));
    talk();
    let r = run("check");
    assert.equal(r.code, 0, r.log); assert.match(r.out, /retry[\s\S]*true/); assert.ok(r.out.includes(`--resume ${id}`)); assert.match(r.out, /없거나 비었음/);
    assert.equal(run("usable").code, 1);
    edit("없는 글");
    assert.match(run("check").out, /'없는 글'이 0번 나옴/, "무엇을 못 넣었는지 알려 줌"); assert.equal(run("usable").code, 1);
    talk([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } }]);
    assert.doesNotMatch(run("check").out, /true/, "한도로 끝났으면 다시 부르지 않음");
    fs.rmSync(path.join(tmp, "claude-execution-output.json"));
    assert.doesNotMatch(run("check").out, /true/, "이어 갈 대화가 없으면 다시 부르지 않음");
    talk(); edit("90%를");
    assert.doesNotMatch(run("check").out, /true/); assert.equal(run("usable").code, 0);
    // 글 속의 ``` 때문에 본문에 적으면 다시 읽히지 않는 결과: publish가 거절할 것을 여기서 먼저 알아채 다시 쓰게 함
    const body = "앞말\n```json\n" + JSON.stringify(BIG, null, 2) + "\n```\n뒷말";
    put("tmp/plan-revise-plan.json", JSON.stringify({ plan: BIG, final: false, body }));
    assert.equal(run("usable").code, 0);
    put(".orch/PLAN_REVISED.json", JSON.stringify({ partial: true, edits: [{ step: 1, field: "task", find: "90%를", replace: "```\n코드\n```" }] }));
    r = run("check"); assert.match(r.out, /true/); assert.match(r.out, /다시 읽히지 않음/); assert.equal(run("usable").code, 1);
    fs.rmSync(path.join(tmp, "plan-revise-plan.json"));
    r = run("usable"); assert.equal(r.code, 1); assert.match(r.log, /결과를 확인하지 못함/);
    fs.rmSync(path.join(dir, ".orch"), { recursive: true }); put(".orch/PLAN_ALREADY_DONE.md", "이미 됨 (#1)");
    assert.doesNotMatch(run("check").out, /true/); assert.equal(run("usable").code, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.205.0 [되풀이] 지시와 워크플로: 스크립트가 막혔다고 적고, 다시 부르기는 한 번뿐이고 명령 허용은 그대로", () => {
  assert.match(revisePrompt({ plan: BIG, review: { round: 1, findings: [] }, final: false }), /스크립트를 돌리는 것\(python3·node·cat >\)은 막혀/);
  assert.doesNotMatch(revisePrompt({ plan: BIG, review: { round: 1, findings: [] }, final: false, by: "codex" }), /막혀 있으니|Write로/, "대신 쓰는 Codex에게는 Claude 도구 안내를 주지 않음");
  assert.match(fs.readFileSync(new URL("./plan-revise.mjs", import.meta.url), "utf8"), /"plan-revise-prompt\.md"\), revisePrompt\(\{ \.\.\.d, by: "codex" \}\)/);
  assert.match(retryPrompt("이유"), /이유[\s\S]*"partial":true/);
  assert.match(retryPrompt("이유", true), /계획 \*\*전체\*\*/); assert.doesNotMatch(retryPrompt("이유", true), /"partial":true/, "마지막 라운드는 계획 전체를 적게");
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-plan-revise.yml", import.meta.url), "utf8");
  assert.equal(y.match(/plan-revise\.mjs" check/g).length, 1);
  assert.match(y, /if: steps\.check\.outputs\.retry == 'true'/);
  assert.equal(new Set(y.match(/--allowedTools ".*"/g)).size, 1); assert.equal(y.match(/--allowedTools/g).length, 2);
  assert.ok(y.indexOf('plan-revise.mjs" check') < y.indexOf('plan-revise.mjs" usable') && y.indexOf('plan-revise.mjs" usable') < y.indexOf('plan-revise.mjs" publish'));
});
