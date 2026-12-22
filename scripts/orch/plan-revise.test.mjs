import test from "node:test";
import assert from "node:assert/strict";
import { decideRevise, replacePlan, checkRevised, noteComment, revisePrompt, NOTE_MARK, alreadyDoneComment } from "./plan-revise.mjs";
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
  const fs = await import("node:fs");
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-plan-revise.yml", import.meta.url), "utf8");
  assert.match(y, /\[ -f \.orch\/PLAN_REVISED\.json \] \|\| \[ -f \.orch\/PLAN_ALREADY_DONE\.md \]/);
});
