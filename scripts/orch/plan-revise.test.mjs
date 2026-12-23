import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { decideRevise, replacePlan, checkRevised, noteComment, revisePrompt, NOTE_MARK, alreadyDoneComment, applyEdits, readRevision, retryPrompt } from "./plan-revise.mjs";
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
  assert.match(src, /const r = resultOf\(d\.plan, d\.final\);/, "publish가 마지막 라운드인지 넘김");
  assert.equal(readRevision({ full: moved, plan: PLAN, final: true }).ok, false);
  assert.equal(readRevision({ edits: JSON.stringify([{ field: "goal", set: "다른 목표" }]), plan: PLAN, final: true }).ok, false, "고친 자리 목록으로도 목표는 못 바꿈");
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
  assert.match(y, /if node "\$RUNNER_TEMP\/orch\/plan-revise\.mjs" usable; then exit 0; fi/);   // 2.203.0: 파일이 있기만 한 것이 아니라 쓸 수 있을 때만
});

// 2.203.0 — 퀀트 #728(12-23): 약 2만 자 계획을 통째로 다시 쓰는 대신 스크립트로 고치려다 막힌 명령만 네 번 부르고 결과 없이 끝나 계획이 멈췄다.
const BIG = { goal: "목표", context: "바탕", max_retries: 2, steps: [
  { id: 1, title: "A", task: "가를 고친다.\n(1) 90%를 본다. $& 그대로", done_when: ["첫 줄", "둘째 줄: 90% 통과"], paths: ["a.py"], needs: [] },
  { id: 2, title: "B", task: "나를 고친다.", done_when: ["첫 줄"], paths: ["b.py"], needs: [] }] };
test("2.203.0 [경계·순서] applyEdits: 글 바꾸기·더하기·빼기·정하기가 차례로 적용되고, 안 적은 곳과 원래 계획은 그대로", () => {
  const before = JSON.stringify(BIG);
  const r = applyEdits(BIG, [
    { step: 1, field: "task", find: "(1) 90%를 본다.", replace: "(1) 95%를 본다. $& $1" },
    { step: 1, field: "task", find: "95%를", replace: "96%를" },
    { step: "1", field: "done_when", find: "90% 통과", replace: "96% 통과" },
    { step: 1, field: "done_when", add: "셋째 줄" }, { step: 1, field: "done_when", add: "셋째 줄" },
    { step: 1, field: "done_when", remove: "첫 줄" },
    { step: 2, field: "needs", set: [1] }, { step: 2, field: "stop_if", add: "막히면" },
    { step: 2, field: "task", add: "덧붙임" }, { field: "context", find: "바탕", replace: "" }, { field: "max_retries", set: 3 }]);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.plan.steps[0].task, "가를 고친다.\n(1) 96%를 본다. $& $1 $& 그대로", "바꿀 글의 $ 기호도 글자 그대로");
  assert.deepEqual(r.plan.steps[0].done_when, ["둘째 줄: 96% 통과", "셋째 줄"]);
  assert.deepEqual([r.plan.steps[1].needs, r.plan.steps[1].stop_if, r.plan.steps[1].task, r.plan.context, r.plan.max_retries, r.plan.steps[1].done_when], [[1], ["막히면"], "나를 고친다.\n\n덧붙임", "", 3, ["첫 줄"]]);
  assert.equal(JSON.stringify(BIG), before);
});

test("2.203.0 [실패·없음] applyEdits: 하나라도 못 하면 아무것도 안 바꾸고 못 한 것을 모두 알림(없는 스텝·항목, 없거나 여러 번 나오는 글, 겹친 지시, 이상한 모양)", () => {
  const bad = (e, re) => { const r = applyEdits(BIG, [{ step: 1, field: "title", set: "바뀜" }, e]); assert.equal(r.ok, false, JSON.stringify(e)); assert.match(r.error, re); assert.equal(r.plan, undefined); };
  bad({ step: 9, field: "task", add: "x" }, /2번째: Step 9이 없음/);
  bad({ step: 1, field: "id", set: 3 }, /고칠 수 없는 항목 "id"/);
  bad({ field: "task", add: "x" }, /스텝 항목이면 step을 적기/);
  bad({ field: "steps", set: [] }, /고칠 수 없는 항목/);
  bad({ step: 1, field: "__proto__", set: {} }, /고칠 수 없는 항목/);
  bad({ step: 1, field: "task", find: "없는 글", replace: "x" }, /없음: 없는 글/);
  bad({ step: 1, field: "done_when", find: "줄", replace: "x" }, /2번 나옴/);
  bad({ step: 1, field: "task", find: "", replace: "x" }, /비울 수 없음/);
  bad({ step: 1, field: "task", find: "가를" }, /replace는 글이어야/);
  bad({ step: 1, field: "done_when", remove: "첫" }, /그대로 있지 않음/);
  bad({ step: 1, field: "task", add: " " }, /더할 수 없음/);
  bad({ field: "max_retries", add: "x" }, /더할 수 없음/);
  bad({ step: 1, field: "task", add: "x", set: "y" }, /하나만 적기/);
  bad({ step: 1, field: "task" }, /하나만 적기/);
  for (const e of [null, "x", 3, []]) bad(e, /모양이 다름/);
  assert.match(applyEdits(BIG, [null, { step: 9 }]).error, /1번째.*2번째/, "못 한 것을 한 번에 모두");
  for (const v of [null, undefined, {}, "x"]) assert.equal(applyEdits(BIG, v).ok, false);
});

test("2.203.0 [빈 값·순서] readRevision: 고친 자리 목록이 먼저, 못 쓰면 계획 전체, 둘 다 못 쓰면 이유를 모두, 빈 목록은 노트가 있을 때만", () => {
  const e = JSON.stringify([{ step: 2, field: "title", set: "B2" }]), full = JSON.stringify({ ...BIG, context: "전체" });
  const read = (o) => readRevision({ plan: BIG, final: false, ...o });
  assert.equal(read({ edits: "```json\n" + e + "\n```", full }).plan.steps[1].title, "B2");
  assert.equal(read({ edits: "[{", full }).plan.context, "전체");
  assert.equal(read({ full }).ok, true);
  assert.match(read({}).error, /결과 파일\(계획\)이 없음/);
  assert.match(read({ edits: "[{", full: "{" }).error, /PLAN_EDITS\.json JSON 파싱 실패.* \/ JSON 파싱 실패/);
  assert.match(read({ edits: "[]" }).error, /근거 노트도 없음/);
  assert.deepEqual(read({ edits: "[]", notes: "1. 반영 안 함: 근거" }).plan, BIG);
  assert.equal(read({ edits: JSON.stringify([{ step: 1, field: "done_when", set: [] }]) }).ok, false, "고친 뒤에도 계획 형식을 봄");
});

test("2.203.0 [경로·실패] check·usable 실제 실행: 결과가 없으면 같은 대화에 한 번 더, 있거나 이미 된 일이거나 한도면 다시 안 부름", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-")), tmp = path.join(dir, "tmp"), out = path.join(dir, "out");
  const id = "0f0e0d0c-1111-4222-8333-444455556666", script = fileURLToPath(new URL("./plan-revise.mjs", import.meta.url));
  const run = (cmd) => { fs.writeFileSync(out, ""); const r = spawnSync(process.execPath, [script, cmd], { cwd: dir, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: tmp, GITHUB_OUTPUT: out, BOT_PAT: "" } }); return { code: r.status, out: fs.readFileSync(out, "utf8"), log: r.stdout + r.stderr }; };
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  try {
    put("tmp/plan-revise-plan.json", JSON.stringify({ plan: BIG, final: false }));
    const talk = (extra = []) => put("tmp/claude-execution-output.json", JSON.stringify([{ type: "system", subtype: "init", session_id: id }, ...extra, { type: "result", subtype: "success", is_error: false }]));
    talk();
    let r = run("check");
    assert.equal(r.code, 0, r.log); assert.match(r.out, /retry[\s\S]*true/); assert.ok(r.out.includes(`--resume ${id}`)); assert.match(r.out, /결과 파일\(계획\)이 없음/);
    assert.equal(run("usable").code, 1);
    put(".orch/PLAN_EDITS.json", JSON.stringify([{ step: 1, field: "task", find: "없는 글", replace: "x" }]));
    assert.match(run("check").out, /없음: 없는 글/, "무엇을 못 찾았는지 알려 줌");
    talk([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } }]);
    assert.doesNotMatch(run("check").out, /true/, "한도로 끝났으면 다시 부르지 않음");
    fs.rmSync(path.join(tmp, "claude-execution-output.json"));
    assert.doesNotMatch(run("check").out, /true/, "이어 갈 대화가 없으면 다시 부르지 않음");
    talk(); put(".orch/PLAN_EDITS.json", JSON.stringify([{ step: 2, field: "needs", set: [1] }]));
    assert.doesNotMatch(run("check").out, /true/); assert.equal(run("usable").code, 0);
    fs.rmSync(path.join(dir, ".orch"), { recursive: true }); put(".orch/PLAN_ALREADY_DONE.md", "이미 됨 (#1)");
    assert.doesNotMatch(run("check").out, /true/); assert.equal(run("usable").code, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.203.0 [되풀이] 지시와 워크플로: 고친 자리만 쓰는 길을 먼저 알리고 스크립트가 막혔다고 적음, 다시 부르기는 한 번뿐이고 명령 허용은 그대로", () => {
  const p = revisePrompt({ plan: BIG, review: { round: 1, findings: [] }, final: false });
  assert.match(p, /PLAN_EDITS\.json/); assert.match(p, /스크립트를 돌리는 것\(python3·node·cat >\)은 막혀/);
  assert.match(retryPrompt("이유"), /이유[\s\S]*PLAN_EDITS\.json/);
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-plan-revise.yml", import.meta.url), "utf8");
  assert.equal(y.match(/plan-revise\.mjs" check/g).length, 1);
  assert.match(y, /if: steps\.check\.outputs\.retry == 'true'/);
  assert.equal(new Set(y.match(/--allowedTools ".*"/g)).size, 1); assert.equal(y.match(/--allowedTools/g).length, 2);
  assert.ok(y.indexOf('plan-revise.mjs" check') < y.indexOf('plan-revise.mjs" usable') && y.indexOf('plan-revise.mjs" usable') < y.indexOf('plan-revise.mjs" publish'));
});
