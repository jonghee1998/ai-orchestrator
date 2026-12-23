// Auto mode: PM(Claude) applies the latest plan-audit findings to the plan Issue, without a person.
//   node plan-revise.mjs prepare  → outputs: skip, reason, prompt   (plan-revise.yml, before Claude)
//   node plan-revise.mjs publish  → replaces the plan JSON in the Issue body (owner PAT, so the edit opens the
//                                   next audit round), posts what was done, and on the final round adds orch:go.
// Claude writes .orch/PLAN_REVISED.json (the whole revised plan) and .orch/PLAN_REVISE_NOTES.md (finding → change).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { writerGate } from "./models.mjs";
import { client } from "./github.mjs";
import { previousReviews, capAfter, MAX_ROUNDS, planHash } from "./plan-review.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";
import { outputWriter } from "./gh-output.mjs";

export const NOTE_MARK = "<!-- orch:pm-auto -->";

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
  const phase = rawPhase(issue.body);
  return { skip: false, plan: { ...parsed.plan, ...(phase !== undefined ? { phase } : {}) }, review: last, final: last.round >= capAfter(parsed.plan, last) };   // 감사·순찰과 같은 판단(capAfter)
}
/** 계획 본문의 phase(로드맵 단계). parsePlan은 엔진이 쓰는 칸만 남기므로 따로 읽는다 — 상황판이 이 값으로 단계를 묶는다(#918 검수 지적: 고치면 사라졌음). */
function rawPhase(body) {
  try { return JSON.parse(C.planBlockRe().exec(body ?? "")?.[1] ?? "null")?.phase ?? undefined; } catch { return undefined; }
}

export function revisePrompt({ plan, review, final }) {
  return [
    "너는 이 저장소의 PM(Claude)이다. 자동 모드라 사람 없이 계획 감사 지적을 반영해 계획을 고친다. 저장소 코드는 바꾸지 않는다(.orch/ 결과 파일 두 개만 쓴다).",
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
    "- **이미 된 일(2.95.2)**: 저장소를 읽어 보니 계획의 일이 이미 main에 들어가 있거나 열린 PR이 하고 있으면, '확인만 하고 닫기'처럼 코드를 안 바꾸는 계획으로 고치지 않는다(엔진은 커밋이 없는 스텝을 '변경 사항 없이 끝남'으로 멈춰 사람을 부른다). 대신 `.orch/PLAN_ALREADY_DONE.md`에 근거(열어 본 파일·줄, 또는 PR 번호)를 두세 줄로 쓰고 `.orch/PLAN_REVISED.json`은 쓰지 않는다. 엔진이 계획을 '이미 됨'으로 닫는다. 일부만 되어 있으면 남은 부분만 하는 계획으로 고친다.",
    "- 계획 형식: goal, steps(최대 10개, 각 id·title·task·done_when, 선택 stop_if·model·paths·needs), 선택 phase·context·max_retries(0~3)·auto_merge·try. 기존 필드는 유지한다. paths(스텝이 바꿀 파일·폴더)·needs(먼저 끝나야 할 스텝 id, 없으면 [])가 빠진 스텝은 채우고, 스텝을 고치면 그 paths·needs도 맞춘다(동시 실행 판단에 쓰임).",
    ...C.planSelfCheckBlock(),
    "## 결과 (둘 다 반드시 작성 — 이미 된 일이면 위 규칙대로 PLAN_ALREADY_DONE.md 하나만)",
    "1. `.orch/PLAN_REVISED.json`: 고친 계획 JSON 전체(코드 블록 없이 JSON만).",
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

/** 정규화한 계획이 같은가. 글자로 비교하면 엔진이 채운 빈 칸(model: null)만으로 '바뀜'이 되어, 고칠 것이 없는데 다음 감사를 기다리며 멈췄다(2.200.0). */
export const samePlan = (a, b) => {
  const x = C.validatePlan(normalizeModels(structuredClone(a))), y = C.validatePlan(normalizeModels(structuredClone(b)));
  return x.ok && y.ok && planHash(x.plan) === planHash(y.plan);
};

/**
 * Validate Claude's output against the old plan.
 * 2.88.0(사용자 결정 2026-12-12 "추천대로" 4번): 마지막 라운드가 아니면 목표(goal) 문장을 고쳐도 받는다 — 다음 라운드 감사가
 * 고친 계획을 다시 본다. 전에는 감사 지적을 따르다 목표 문장이 바뀌면 거절돼 계획이 멈췄다(PD #183 8시간, 허브 #508·#357).
 * 마지막 라운드는 고친 뒤 감사 없이 바로 시작하므로 목표는 그대로여야 한다.
 */
export function checkRevised(text, oldPlan, { final = true } = {}) {
  let raw;
  try { raw = JSON.parse(C.aiJsonText(text)); } catch (e) { return { ok: false, error: `JSON 파싱 실패: ${e.message}` }; }
  if (raw && typeof raw === "object" && raw.phase === undefined && oldPlan.phase !== undefined) raw.phase = oldPlan.phase;   // AI가 빠뜨려도 단계를 이어받음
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
  setOutput("skip", "false");
  setOutput("prompt", prompt);
}

async function publish() {
  const { gh, n, issue, d } = await load();
  if (d.skip) return console.log(`[plan-revise] skip #${n} at publish: ${d.reason}`);
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  const doneNote = alreadyDoneComment({ round: d.review.round, reason: read(".orch/PLAN_ALREADY_DONE.md") });
  if (doneNote) {   // 2.95.2: 이미 된 일 → 코드 없는 계획으로 시작하지 않고 닫는다(닫힘 이벤트로 엔진이 run 을 정리)
    await gh.post(`/issues/${n}/comments`, { body: doneNote });
    await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "not_planned" });
    return console.log(`[plan-revise] #${n} round ${d.review.round}: 이미 된 일 → 닫음`);
  }
  const notes = read(".orch/PLAN_REVISE_NOTES.md");
  const r = checkRevised(read(".orch/PLAN_REVISED.json"), d.plan, { final: d.final });
  let changed = false;
  if (r.ok && !samePlan(r.plan, d.plan)) {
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
  const cmd = { prepare, publish }[process.argv[2]];
  if (!cmd) { console.error("usage: plan-revise.mjs prepare|publish"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
