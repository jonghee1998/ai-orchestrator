// Auto mode: PM(Claude) applies the latest plan-audit findings to the plan Issue, without a person.
//   node plan-revise.mjs prepare  → outputs: skip, reason, prompt   (plan-revise.yml, before Claude)
//   node plan-revise.mjs check    → outputs: retry, prompt, resume_args   (2.203.0, right after Claude: no usable result → same talk once more)
//   node plan-revise.mjs usable   → exit 0 when there is a usable result (Codex fallback is skipped)
//   node plan-revise.mjs publish  → replaces the plan JSON in the Issue body (owner PAT, so the edit opens the
//                                   next audit round), posts what was done, and on the final round adds orch:go.
// Claude writes .orch/PLAN_EDITS.json (only the changed places) or .orch/PLAN_REVISED.json (the whole revised plan), and .orch/PLAN_REVISE_NOTES.md (finding → change).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { writerGate } from "./models.mjs";
import { client } from "./github.mjs";
import { previousReviews, roundCap, MAX_ROUNDS } from "./plan-review.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";
import { outputWriter } from "./gh-output.mjs";
import { resumeArgs } from "./case-check.mjs";
import { limitUntil } from "./limit.mjs";

export const NOTE_MARK = "<!-- orch:pm-auto -->";
export const EDITS_FILE = ".orch/PLAN_EDITS.json", FULL_FILE = ".orch/PLAN_REVISED.json", NOTES_FILE = ".orch/PLAN_REVISE_NOTES.md", DONE_FILE = ".orch/PLAN_ALREADY_DONE.md";
const LIST_FIELDS = ["done_when", "stop_if", "paths", "needs"];
const PLAN_FIELDS = ["goal", "context", "phase", "model", "max_retries", "auto_merge", "try"], STEP_FIELDS = ["title", "task", "model", ...LIST_FIELDS];

/** Should we revise now? Needs auto mode, an open [plan] issue not yet started, and a REVISE as the latest round. */
export function decideRevise({ issue, comments, owner, auto }) {
  comments = C.trustedOnly(comments, owner);   // 2.30.0: 남이 단 '이미 반영함' 표시로 수정을 막을 수 없게
  if (!auto) return { skip: true, reason: "자동 모드 꺼짐" };
  if (issue.state !== "open" || issue.pull_request) return { skip: true, reason: "열린 계획 Issue 아님" };
  if (!C.isPlanIssue(issue)) return { skip: true, reason: "[plan] Issue 아님" };
  const stop = C.planStopLabel(issue);   // 2.160.0: 목록은 core 한 곳(orch:wait 포함)
  if (stop) return { skip: true, reason: `이미 시작됨 (${stop})` };
  const parsed = C.parsePlan(issue.body);
  if (!parsed.ok) return { skip: true, reason: `계획 형식 오류: ${parsed.error}` };
  const last = previousReviews(comments).at(-1);
  if (!last || last.verdict !== "REVISE") return { skip: true, reason: "최근 감사가 수정 필요가 아님" };
  const done = comments.some((c) => (c.body ?? "").startsWith(NOTE_MARK) && (c.body ?? "").includes(`round:${last.round}`));
  if (done) return { skip: true, reason: `감사 ${last.round}라운드 지적은 이미 반영함` };
  return { skip: false, plan: parsed.plan, review: last, final: last.round >= roundCap(parsed.plan, last.findings, last.verdict) };
}

/**
 * 2.203.0: 전에는 언제나 계획 전체를 다시 쓰게 했다. 긴 계획(퀀트 #728, 약 2만 자)에서 AI가 그 대신 스크립트로 고치려다 막힌 명령만 네 번 부르고
 * 결과 없이 끝나 계획이 멈췄다. 고친 자리만 적으면 쓰는 글도 줄고, 안 고친 곳이 바뀌지도 않는다.
 */
export const EDITS_HELP = [
  `   - **보통은 \`${EDITS_FILE}\`**: 고칠 자리만 담은 배열. 하나가 한 곳이고 위에서부터 차례로 적용된다. step은 스텝 id(계획 전체 항목 goal·context·max_retries 등이면 뺀다).`,
  '     - 글 바꾸기: `{"step":1,"field":"task","find":"지금 글의 한 부분","replace":"새 글"}` — find는 위 JSON에 적힌 그대로(줄바꿈 \\n 포함) 짧게 옮기고, 그 항목 안에서 딱 한 번 나와야 한다. 지우려면 replace를 "".',
  '     - 더하기: `{"step":1,"field":"done_when","add":"새 줄"}` (task 같은 글이면 끝에 새 문단으로 붙는다)',
  '     - 목록에서 빼기: `{"step":1,"field":"paths","remove":"지금 줄 그대로"}`',
  '     - 통째로 정하기: `{"step":2,"field":"needs","set":[1]}`',
  `   - **스텝을 더하거나 빼거나 나누거나 순서를 바꿀 때만 \`${FULL_FILE}\`**: 고친 계획 JSON 전체. 지적에 동의하지 않아 바꿀 것이 하나도 없으면 \`${EDITS_FILE}\`에 \`[]\`를 쓰고 노트에 근거를 적는다.`,
].join("\n");

const countOf = (text, part) => { let n = 0; for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + 1)) n++; return n; };
/** 고친 자리 목록을 계획에 적용한다. 하나라도 못 하면 아무것도 바꾸지 않고 못 한 것을 모두 알려 준다. */
export function applyEdits(plan, edits) {
  if (!Array.isArray(edits)) return { ok: false, error: "고칠 자리 목록이 배열이 아님" };
  const out = structuredClone(plan), bad = [];
  edits.forEach((e, i) => {
    const no = (why) => bad.push(`${i + 1}번째: ${why}`);
    if (!e || typeof e !== "object" || Array.isArray(e)) return no("모양이 다름");
    const whole = e.step === undefined || e.step === null;
    const target = whole ? out : (out.steps ?? []).find((s) => String(s?.id) === String(e.step));
    if (!target) return no(`Step ${e.step}이 없음`);
    if (!(whole ? PLAN_FIELDS : STEP_FIELDS).includes(e.field)) return no(`고칠 수 없는 항목 ${JSON.stringify(e.field ?? null)}${whole ? "(스텝 항목이면 step을 적기)" : ""}`);
    const acts = ["find", "add", "remove", "set"].filter((k) => k in e);
    if (acts.length !== 1) return no("find·add·remove·set 가운데 하나만 적기");
    const f = e.field, now = target[f];
    if (acts[0] === "set") { target[f] = e.set; return; }
    if (acts[0] === "add") {
      if (LIST_FIELDS.includes(f) && typeof now !== "string") { if (!(now ?? []).includes(e.add)) target[f] = [...(now ?? []), e.add]; return; }
      if (typeof e.add !== "string" || !e.add.trim() || (now !== undefined && typeof now !== "string")) return no(`${f}에 더할 수 없음(글이 비었거나 글이 아닌 항목)`);
      target[f] = now ? `${now}\n\n${e.add}` : e.add;
      return;
    }
    if (acts[0] === "remove") {
      const at = Array.isArray(now) ? now.findIndex((x) => x === e.remove) : -1;
      if (at === -1) return no(`${f}에 뺄 줄이 그대로 있지 않음`);
      target[f] = now.filter((_, j) => j !== at);
      return;
    }
    if (typeof e.find !== "string" || !e.find || typeof e.replace !== "string") return no("find·replace는 글이어야 함(find는 비울 수 없음)");
    const list = Array.isArray(now) ? now : [now];
    const hits = list.map((x) => (typeof x === "string" ? countOf(x, e.find) : 0)), n = hits.reduce((a, b) => a + b, 0);
    if (n !== 1) return no(`${f}에서 찾는 글이 ${n ? `${n}번 나옴(더 길게 적기)` : "없음"}: ${e.find.slice(0, 60)}`);
    const next = list.map((x, j) => (hits[j] ? x.replace(e.find, () => e.replace) : x));
    target[f] = Array.isArray(now) ? next : next[0];
  });
  return bad.length ? { ok: false, error: `고칠 자리를 못 찾음 — ${bad.slice(0, 8).join(" / ")}` } : { ok: true, plan: out };
}

/** 결과 파일 읽기: 고친 자리 목록이 먼저, 그것을 못 쓰면 계획 전체. 어느 쪽이든 checkRevised를 지나야 한다. */
export function readRevision({ edits = "", full = "", notes = "", plan, final }) {
  let error = "결과 파일(계획)이 없음";
  if (String(edits).trim()) {
    let list = null;
    try { list = JSON.parse(C.aiJsonText(edits)); } catch (e) { error = `${EDITS_FILE} JSON 파싱 실패: ${e.message}`; }
    if (list !== null) {
      const a = Array.isArray(list) && !list.length && !String(notes).trim() ? { ok: false, error: "고칠 자리가 하나도 없고 근거 노트도 없음" } : applyEdits(plan, list);
      const r = a.ok ? checkRevised(JSON.stringify(a.plan), plan, { final }) : a;
      if (r.ok) return r;
      error = r.error;
    }
  }
  if (String(full).trim()) {
    const r = checkRevised(full, plan, { final });
    if (r.ok) return r;
    error = String(edits).trim() ? `${error} / ${r.error}` : r.error;
  }
  return { ok: false, error };
}

/** 결과를 못 읽었을 때 같은 대화에 한 번 더 부탁하는 글. */
export const retryPrompt = (error) => [
  "# 결과 파일 다시 쓰기",
  `방금 끝낸 계획 고치기의 결과를 엔진이 읽지 못했다: ${error}`,
  "저장소를 다시 조사하지 말고, 이미 정한 내용으로 결과 파일만 Write로 쓴다. 셸로 스크립트를 돌리는 것은 막혀 있다.",
  EDITS_HELP,
  `- \`${NOTES_FILE}\`(지적 번호마다 한 줄)도 없으면 쓴다.`,
].join("\n\n");

export function revisePrompt({ plan, review, final }) {
  return [
    "너는 이 저장소의 PM(Claude)이다. 자동 모드라 사람 없이 계획 감사 지적을 반영해 계획을 고친다. 저장소 코드는 바꾸지 않는다(.orch/ 결과 파일 두 개만 Write로 쓴다. 셸로 스크립트를 돌리는 것(python3·node·cat >)은 막혀 있으니 시도하지 않는다).",
    `감사 ${review.round}/${MAX_ROUNDS}라운드 결과: 수정 필요.${final ? " 마지막 라운드라 고친 뒤 다시 감사하지 않고 바로 시작된다. 그러니 지적을 빠짐없이, 실제 코드로 확인해서 반영한다." : " 고치면 다음 라운드 감사가 자동으로 돈다."}`,
    "## 지금 계획 (JSON)",
    "```json\n" + JSON.stringify(plan, null, 2) + "\n```",
    "## 감사 지적",
    review.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.step ? `Step ${f.step}: ` : ""}${f.body}`).join("\n") || "(없음)",
    "## 규칙",
    "- 지적마다 저장소 코드(`CLAUDE.md`, `docs/ORCH_MANUAL.md`, `docs/PM_HANDOFF.md`의 '계획 작성 체크리스트', 관련 소스·테스트)를 직접 읽고 확인한 뒤 반영한다. 파일·함수·줄 번호는 실제로 열어 본 것만 쓴다.",
    final
      ? "- 마지막 라운드라 목표(goal) 문장은 한 글자도 바꾸지 않는다(바꾸면 거절된다). 범위도 넓히지 않는다. 목표를 바꿔야만 반영되는 지적은 '반영 안 함: 목표를 바꿔야 함'으로 노트에 적는다."
      : "- 목표(goal)와 범위는 되도록 그대로 둔다. 지적을 반영하려면 목표 문장을 고쳐야 할 때만 고치고, 노트에 '목표 바꿈: 전 → 후, 이유'를 적는다(다음 라운드 감사가 다시 본다). 지적이 범위를 넓히라고 하면, 필요한 최소만 넣거나 범위 밖이라고 노트에 적는다.",
    "- 지적에 동의하지 않으면 바꾸지 않아도 되지만, 코드 근거를 노트에 적는다.",
    "- **같은 종류는 계획 전체에서(2.91.0)**: 지적 하나를 고칠 때 같은 종류(같은 명령·같은 경로·같은 문서·같은 약한 기준·같은 빠진 경우)가 다른 스텝에도 있는지 찾아 함께 고친다. 지적된 자리만 고치면 다음 라운드가 같은 종류로 다시 '고쳐 와'를 낸다.",
    "- `.github/`·`scripts/orch/` 수정, push·PR 생성을 스텝에 넣지 않는다(구현 Claude가 할 수 없음).",
    "- **이미 된 일(2.95.2)**: 저장소를 읽어 보니 계획의 일이 이미 main에 들어가 있거나 열린 PR이 하고 있으면, '확인만 하고 닫기'처럼 코드를 안 바꾸는 계획으로 고치지 않는다(엔진은 커밋이 없는 스텝을 '변경 사항 없이 끝남'으로 멈춰 사람을 부른다). 대신 `.orch/PLAN_ALREADY_DONE.md`에 근거(열어 본 파일·줄, 또는 PR 번호)를 두세 줄로 쓰고 계획 파일(1번)은 쓰지 않는다. 엔진이 계획을 '이미 됨'으로 닫는다. 일부만 되어 있으면 남은 부분만 하는 계획으로 고친다.",
    "- 계획 형식: goal, steps(최대 10개, 각 id·title·task·done_when, 선택 stop_if·model·paths·needs), 선택 phase·context·max_retries(0~3)·auto_merge·try. 기존 필드는 유지한다. paths(스텝이 바꿀 파일·폴더)·needs(먼저 끝나야 할 스텝 id, 없으면 [])가 빠진 스텝은 채우고, 스텝을 고치면 그 paths·needs도 맞춘다(동시 실행 판단에 쓰임).",
    ...C.planSelfCheckBlock(),
    "## 결과 (둘 다 반드시 작성 — 이미 된 일이면 위 규칙대로 PLAN_ALREADY_DONE.md 하나만)",
    `1. 고친 계획. 둘 중 하나만 쓴다(코드 블록 없이 JSON만).\n${EDITS_HELP}`,
    "2. `.orch/PLAN_REVISE_NOTES.md`: 지적 번호마다 한 줄씩 '반영: 무엇을 어떻게' 또는 '반영 안 함: 근거'. 쉬운 한국어로.",
  ].join("\n\n");
}

/** Replace the first ```json block of the Issue body with the revised plan. Returns null if the body has no block. */
export function replacePlan(body, plan) {
  if (!C.planBlockRe().test(body ?? "")) return null;   // 2.160.0: 계획 블록 정규식은 core 한 곳
  const block = "```json\n" + JSON.stringify(plan, null, 2) + "\n```";
  return body.replace(C.planBlockRe(), () => block);
}

/** A model the engine cannot read ("Opus", "claude opus", null) falls back to automatic choice instead of stopping the plan. */
export function normalizeModels(plan) {
  const fix = (o) => {
    if (!o || typeof o !== "object" || !("model" in o)) return;
    const m = typeof o.model === "string" ? o.model.trim().toLowerCase().replace(/^claude[\s-]+/, "").split(/[\s(]/)[0] : "";
    if (/^[a-z0-9][a-z0-9.\-]{0,63}$/.test(m)) o.model = m;
    else delete o.model;
  };
  fix(plan);
  for (const s of Array.isArray(plan?.steps) ? plan.steps : []) fix(s);
  return plan;
}

/**
 * Validate Claude's output against the old plan.
 * 2.88.0(사용자 결정 2026-12-12 "추천대로" 4번): 마지막 라운드가 아니면 목표(goal) 문장을 고쳐도 받는다 — 다음 라운드 감사가
 * 고친 계획을 다시 본다. 전에는 감사 지적을 따르다 목표 문장이 바뀌면 거절돼 계획이 멈췄다(PD #183 8시간, 허브 #508·#357).
 * 마지막 라운드는 고친 뒤 감사 없이 바로 시작하므로 목표는 그대로여야 한다.
 */
export function checkRevised(text, oldPlan, { final = true } = {}) {
  let raw;
  try { raw = JSON.parse(C.aiJsonText(text)); } catch (e) { return { ok: false, error: `JSON 파싱 실패: ${e.message}` }; }
  normalizeModels(raw);
  const v = C.validatePlan(raw);
  if (!v.ok) return v;
  if (final && v.plan.goal !== oldPlan.goal) return { ok: false, error: "목표(goal)가 바뀜(마지막 라운드)" };
  return { ok: true, plan: raw };
}

export function noteComment({ round, final, notes, changed, start }) {
  return [
    `${NOTE_MARK} round:${round}`,
    `### 🤖 PM 자동 반영 (감사 ${round}/${MAX_ROUNDS} 지적)`,
    "",
    String(notes ?? "").trim().slice(0, 6000) || "(노트 없음)",
    "",
    start ? (changed ? "_마지막 라운드라 다시 감사하지 않고 바로 시작합니다(`orch:go`)._" : "_고칠 것이 없다고 판단해 계획을 그대로 두고 바로 시작합니다(`orch:go`)._")
      : changed ? "_계획을 고쳤습니다. 다음 라운드 감사가 자동으로 시작됩니다._"
      : "_고친 계획을 쓰지 못해 멈췄습니다. 사람이 확인해야 합니다._",
  ].join("\n");
}

/**
 * 2.95.2: 고침 AI가 '이미 된 일'이라고 판단한 계획을 닫는 댓글. 12-12 허브 #616은 고침 AI가 목표를 '확인만 하고 닫기'로 바꿔
 * 감사를 통과했지만, 엔진은 커밋 없는 스텝을 멈춤으로 처리해 사람이 orch:cancel 을 붙여야 했다.
 * @returns {string|null} 근거가 비었으면 null(평소 흐름).
 */
export function alreadyDoneComment({ round, reason }) {
  const r = String(reason ?? "").trim().slice(0, 3000);
  if (!r) return null;
  return [
    `${NOTE_MARK} round:${round}`,
    `### 🤖 PM 자동 반영 (감사 ${round}/${MAX_ROUNDS} 지적) — 이미 된 일이라 계획을 닫습니다`,
    "",
    r,
    "",
    "_코드를 바꿀 일이 남지 않아 시작하지 않고 닫습니다(엔진 2.95.2). 다시 하려면 Issue를 열고 계획을 고친 뒤 `orch:go`를 붙이세요._",
  ].join("\n");
}

// ---------------------------------------------------------------- CLI

const env = process.env;

const setOutput = outputWriter("plan-revise");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

async function load() {
  const gh = client(env.BOT_PAT, env.GITHUB_REPOSITORY);
  const n = Number(env.ISSUE);
  const issue = await gh.get(`/issues/${n}`);
  const comments = await gh.all(`/issues/${n}/comments?per_page=100`);
  return { gh, n, issue, comments, d: decideRevise({ issue, comments, owner: String(env.GITHUB_REPOSITORY ?? "").split("/")[0], auto: C.readSwitches(env).auto }) };
}

async function prepare() {
  const { n, d } = await load();
  if (d.skip) { console.log(`[plan-revise] skip #${n}: ${d.reason}`); setOutput("skip", "true"); return; }
  // 2.98.0: 일시정지·모델 스위치(엔진 스텝과 같은 규칙). 건너뛰면 순찰 G7이 나중에 다시 부른다.
  const w = writerGate("plan-revise", C.readSwitches(env));
  if (w.skip) { console.log(`[plan-revise] skip #${n}: ${w.reason}`); setOutput("skip", "true"); return; }
  setOutput("claude", w.claude ? "true" : "false");
  const prompt = revisePrompt(d);
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-revise-prompt.md"), prompt);   // Codex fallback
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", PLAN_KEEP), JSON.stringify({ plan: d.plan, final: d.final }));   // check·usable이 GitHub를 다시 읽지 않게
  setOutput("skip", "false");
  setOutput("prompt", prompt);
}

const PLAN_KEEP = "plan-revise-plan.json";
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
const resultOf = (plan, final) => readRevision({ edits: read(EDITS_FILE), full: read(FULL_FILE), notes: read(NOTES_FILE), plan, final });
/** 지금 있는 결과를 쓸 수 있나('이미 된 일'도 결과다). */
function resultNow() {
  if (read(DONE_FILE).trim()) return { ok: true };
  try { const k = JSON.parse(read(path.join(env.RUNNER_TEMP ?? ".", PLAN_KEEP))); return resultOf(k.plan, k.final); } catch (e) { return { ok: false, error: `계획 원본을 못 읽음: ${e.message}` }; }
}

/** 2.203.0: Claude가 끝났는데 결과를 못 읽으면 같은 대화를 이어 한 번 더 쓰게 한다(사용량 한도로 끝난 것이면 다시 불러도 같으므로 안 함). */
async function check() {
  const r = resultNow(), raw = read(path.join(env.RUNNER_TEMP ?? ".", "claude-execution-output.json"));
  let args = "";
  try { args = resumeArgs(JSON.parse(raw)); } catch { /* 기록 없음 → 이어서 못 함 */ }
  const retry = !r.ok && !!args && !limitUntil(raw);
  console.log(r.ok ? "[plan-revise] 결과 있음" : `[plan-revise] 결과를 못 읽음: ${r.error}${retry ? " → 같은 대화에 한 번 더" : ""}`);
  setOutput("retry", retry ? "true" : "false");
  if (retry) { setOutput("prompt", retryPrompt(r.error)); setOutput("resume_args", args); }
}

async function usable() {
  const r = resultNow();
  console.log(r.ok ? "Claude 결과 있음" : `Claude 결과 없음(${r.error})`);
  if (!r.ok) process.exitCode = 1;
}

async function publish() {
  const { gh, n, issue, d } = await load();
  if (d.skip) return console.log(`[plan-revise] skip #${n} at publish: ${d.reason}`);
  const doneNote = alreadyDoneComment({ round: d.review.round, reason: read(DONE_FILE) });
  if (doneNote) {   // 2.95.2: 이미 된 일 → 코드 없는 계획으로 시작하지 않고 닫는다(닫힘 이벤트로 엔진이 run 을 정리)
    await gh.post(`/issues/${n}/comments`, { body: doneNote });
    await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "not_planned" });
    return console.log(`[plan-revise] #${n} round ${d.review.round}: 이미 된 일 → 닫음`);
  }
  const notes = read(NOTES_FILE);
  const r = resultOf(d.plan, d.final);
  let changed = false;
  if (r.ok && JSON.stringify(r.plan) !== JSON.stringify(d.plan)) {
    const body = replacePlan(issue.body, r.plan);
    if (body) { await gh.patch(`/issues/${n}`, { body }); changed = true; }   // owner PAT → issues.edited → next audit round
  }
  // Start now: last round (no more audits), or PM decided nothing needs changing. A broken result before the
  // last round stops here for a person.
  const start = d.final || (r.ok && !changed);
  const extra = r.ok ? "" : `\n\n⚠️ 고친 계획을 쓰지 못했습니다: ${r.error}`;
  await gh.post(`/issues/${n}/comments`, { body: noteComment({ round: d.review.round, final: d.final, notes: notes + extra, changed, start }) });
  if (start) await gh.post(`/issues/${n}/labels`, { labels: [C.LABELS.go] });   // owner label → the engine starts
  console.log(`[plan-revise] #${n} round ${d.review.round} changed=${changed} final=${d.final}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { prepare, check, usable, publish }[process.argv[2]];
  if (!cmd) { console.error("usage: plan-revise.mjs prepare|check|usable|publish"); process.exit(2); }
  (["check", "usable"].includes(process.argv[2]) ? Promise.resolve() : applyWeeklyLock(process.env)).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
