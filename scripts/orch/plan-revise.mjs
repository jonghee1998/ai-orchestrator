// Auto mode: PM(Claude) applies the latest plan-audit findings to the plan Issue, without a person.
//   node plan-revise.mjs prepare  → outputs: skip, reason, prompt   (plan-revise.yml, before Claude)
//   node plan-revise.mjs publish  → replaces the plan JSON in the Issue body (owner PAT, so the edit opens the
//                                   next audit round), posts what was done, and on the final round adds orch:go.
// Claude writes .orch/PLAN_REVISED.json (only the changes, 2.200.0; a whole plan is still accepted) and .orch/PLAN_REVISE_NOTES.md (finding → change).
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

export const PARTIAL_RULE = [
  "1. `.orch/PLAN_REVISED.json`: **고친 곳만** 적은 JSON(코드 블록 없이 JSON만). 엔진이 지금 계획에 합친다. 안 바뀌는 글을 다시 쓰지 않는다.",
  '   {"partial":true,"edits":[{"step":2,"field":"task","find":"지금 글 그대로","replace":"고친 글"}],"steps":[{"id":2,"done_when":["…전체 목록…"]}],"remove":[],"context":"…"}',
  "   - `edits`: 긴 글(`task`, `context`는 step을 null로)이나 목록의 한 항목에서 일부만 바꿀 때. `find`는 그 칸에서 **딱 한 번만** 나오게 앞뒤 글을 넉넉히, 글자 그대로 옮긴다. 덧붙일 때는 바로 앞 문장을 find로 잡고 replace에 그 문장과 새 문장을 함께 쓴다.",
  "   - `steps`: 칸 하나를 통째로 바꿀 때 그 칸만 적는다(목록 칸은 전체 목록). 없는 id는 새 스텝이라 모든 칸을 적는다(맨 뒤에 붙음). `remove`는 뺄 스텝 id — 남은 스텝의 번호와 `needs`는 엔진이 다시 맞춘다(여기 적는 번호는 모두 **지금 계획의 번호**). 다만 글 속에 적힌 '스텝 3' 같은 번호는 직접 고친다. 맨 위 칸(`goal`·`context` 등)은 바꿀 때만 적는다(빈 값은 '안 바꿈'으로 본다).",
  "   - 쓰지 않는 칸은 빼도 된다. 거의 모두 바꿔야 하면 `partial` 없이 계획 전체를 적어도 된다.",
].join("\n");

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
    PARTIAL_RULE,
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
 * 2.200.0 [토큰]: 고친 곳만 적은 결과({"partial":true, …})를 지금 계획에 합친다. 전에는 지적 몇 개를 고치려고 계획 전체(1.5만~2.5만 자)를 다시 썼다 —
 * 12-22~23 고치기 27번이 한 번에 평균 2만 2천 토큰을 썼고 대부분이 안 바뀐 글이었다.
 * - goal·context 등 맨 위 칸: 적은 칸만 바꾼다.  - steps: [{id, 바꿀 칸…}] — 있는 id면 적은 칸만, 없는 id면 새 스텝.  - remove: [id].
 * - edits: [{step: 2 | null, field: "task", find, replace}] — 긴 글의 일부만. find가 그 칸(목록이면 항목들)에서 정확히 한 번 나와야 한다.
 * 못 넣은 것은 problems에 남긴다(부르는 쪽이 버리지 않고 알린다). final이면 다음 감사가 없으니, 못 넣은 고침을 그 스텝 글 끝(스텝을 모르면 context 끝)에 덧붙여 구현 AI가 보게 한다.
 * 있는 스텝의 빈 값(null·빈 글, 빈 done_when·paths)은 맨 위 칸처럼 "안 바꿈" — 그대로 덮으면 계획 검사에 걸려 함께 낸 고침까지 모두 버려졌다(#918 검수 지적).
 */
export function mergePartial(oldPlan, part, { final = false } = {}) {
  const plan = structuredClone(oldPlan);
  const problems = [], extra = [];
  /** 못 넣은 것: 알리고, 마지막 라운드면 구현 AI가 볼 자리(스텝 글 끝, 없으면 context 끝)에도 적는다. */
  const lost = (why, value, id = null) => { problems.push(why); if (final && value !== undefined) extra.push({ id, text: typeof value === "string" ? value : `(감사 반영: 엔진이 계획에 넣지 못한 고침 — ${why}) ${JSON.stringify(value).slice(0, 1500)}` }); };
  const idOf = (x) => (typeof x === "string" && /^\d+$/.test(x.trim()) ? Number(x) : x);   // "2"도 2로
  const blank = (k, v) => v === null || v === "" || (["done_when", "paths"].includes(k) && Array.isArray(v) && !v.length);
  // 칸 하나의 모양이 틀렸다고 결과 전체가 거절되지 않게, 넣기 전에 칸마다 계획 검사를 해 본다
  const OK_STEP = { id: 1, title: "t", task: "t", done_when: ["d"] };
  const fits = (top = {}, step = {}) => C.validatePlan(normalizeModels(structuredClone({ goal: "g", ...top, steps: [{ ...OK_STEP, ...step }] }))).ok;
  for (const [k, v] of Object.entries(part)) {
    if (["partial", "steps", "remove", "edits"].includes(k)) continue;
    if (v === null || v === "") continue;   // 빈 값은 '안 바꿈' — 예시 틀을 그대로 두고 비운 context가 계획의 맥락을 지우지 않게
    if (k === "goal" && final) { if (v !== oldPlan.goal) problems.push("goal: 마지막 라운드라 바꾸지 않음"); continue; }   // 목표 하나 때문에 나머지 고침까지 버리지 않는다
    if (TOP_KEYS.includes(k)) { if (fits({ [k]: v }) && (k !== "context" || typeof v === "string")) plan[k] = v; else lost(`${k}: 형식이 맞지 않음`, v); } else lost(`모르는 칸 '${C.oneLine(k, 40)}'`, v);
  }
  const at = (id) => plan.steps.find((s) => s.id === id);
  for (const k of ["steps", "remove", "edits"]) if (part[k] !== undefined && part[k] !== null && !Array.isArray(part[k])) lost(`${k}가 목록이 아님`, part[k]);
  const remove = (Array.isArray(part.remove) ? part.remove : []).map(idOf), gone = new Map();
  // needs를 적은 스텝과 안 적은 스텝(바로 앞을 기다림)이 섞였으면, 빼기 전에 지금 번호로 모두 적어 둔다 — 뺀 뒤에는 '바로 앞'이 다른 스텝이 된다
  if (remove.length && plan.steps.some((s) => Array.isArray(s.needs))) for (const s of plan.steps) s.needs = [...C.stepNeeds(s)];
  for (const id of remove) {
    const s = at(id);
    if (!s) { problems.push(`뺄 스텝 ${id}이 없음`); continue; }
    gone.set(id, C.stepNeeds(s));
    plan.steps = plan.steps.filter((x) => x.id !== id);
  }
  for (const raw of Array.isArray(part.steps) ? part.steps : []) {
    const id = idOf(raw?.id);
    if (!Number.isInteger(id) || id < 1) { lost("id 없는 스텝", raw ?? undefined); continue; }
    const s = { id };
    for (const [k, v] of Object.entries(raw)) {
      if (k === "id" || blank(k, v)) continue;
      if (!STEP_KEYS.includes(k)) lost(`Step ${id}: 모르는 칸 '${C.oneLine(k, 40)}'`, v, id);
      else if (k === "needs" ? !Array.isArray(v) : !fits({}, { [k]: v })) lost(`Step ${id} ${k}: 형식이 맞지 않음`, v, id);
      else s[k] = k === "needs" ? v.map(idOf) : v;
    }
    const cur = at(id);
    if (cur) Object.assign(cur, s);
    else if (["title", "task", "done_when"].every((k) => k in s)) plan.steps.push(s);
    else lost(`새 스텝 ${id}: 제목·할 일·완료 기준이 다 있어야 함`, raw);
  }
  plan.steps.sort((a, b) => a.id - b.id);
  for (const e of Array.isArray(part.edits) ? part.edits : []) {
    const id = idOf(e?.step ?? null), o = id === null ? plan : at(id);
    const name = `${id === null ? "계획" : `Step ${id}`} ${e?.field}`;
    // 마지막 라운드에서 못 넣은 고침: 구현 AI가 읽을 말로 바꿔 덧붙인다. 목표는 마지막 라운드에 바꿀 수 없으니 알리기만 한다
    const miss = (why) => lost(`${name}: ${why}`, typeof e?.replace !== "string" || !e.replace.trim() || e.field === "goal" ? undefined
      : `(감사 반영: 이 ${id === null ? "계획" : "스텝"}의 ${C.oneLine(e.field ?? "글", 20)}에서 ${typeof e.find === "string" && e.find ? `"${e.find}" 부분은 ` : ""}"${e.replace}"로 고친 것으로 읽는다. 다르면 이 줄을 따른다.)`, id);
    const cur = o?.[e?.field];
    const list = typeof cur === "string" ? [cur] : Array.isArray(cur) && cur.every((x) => typeof x === "string") ? cur : null;
    if (!list || typeof e.find !== "string" || !e.find || typeof e.replace !== "string") { miss("고칠 자리나 글이 없음"); continue; }
    const hits = list.reduce((n, x) => n + x.split(e.find).length - 1, 0);
    if (hits === 1 && final && id === null && e.field === "goal") { problems.push("goal: 마지막 라운드라 바꾸지 않음"); continue; }
    if (hits !== 1) { miss(`'${C.oneLine(e.find, 60)}'이 ${hits}번 나옴(한 번이어야 함)`); continue; }
    const next = list.map((x) => x.split(e.find).join(e.replace)).filter((x) => x.trim());
    if (!next.length && !(e.field === "context" || e.field === "stop_if")) { problems.push(`${name}: 고치면 칸이 비어 넣지 않음`); continue; }
    o[e.field] = typeof cur === "string" ? next[0] ?? "" : next;
  }
  for (const x of extra) { const s = x.id === null ? null : at(x.id), o = s ?? plan, to = s ? "task" : "context"; o[to] = `${typeof o[to] === "string" ? o[to] : ""}\n\n${x.text}`.trim(); }
  // 빼거나 건너뛴 번호를 1부터 다시 매기고 needs도 맞춘다(엔진은 1부터 차례인 번호만 받음). 뺀 스텝을 기다리던 스텝은 그 스텝이 기다리던 것을 대신 기다린다
  const num = new Map(plan.steps.map((s, i) => [s.id, i + 1]));
  const to = (x) => (num.has(x) ? [num.get(x)] : gone.has(x) ? gone.get(x).flatMap(to) : null);
  for (const s of plan.steps) {
    if (Array.isArray(s.needs)) {
      const next = s.needs.map(to);
      if (next.includes(null) || next.flat().some((x) => x >= num.get(s.id))) { problems.push(`Step ${s.id}: needs에 없거나 뒤에 있는 스텝 — 바로 앞 스텝을 기다리게 함`); delete s.needs; } else s.needs = [...new Set(next.flat())];
    }
    s.id = num.get(s.id);
  }
  return { plan, problems };
}
/** 엔진이 읽는 칸(validatePlan) + 기존 계획의 phase. 이 밖의 칸은 조용히 버리지 않고 알린다(예: edits를 edit로 적음). */
const TOP_KEYS = ["goal", "context", "phase", "model", "max_retries", "auto_merge", "try", "after", "kind"];
const STEP_KEYS = ["id", "title", "task", "done_when", "stop_if", "model", "paths", "needs"];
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
  let problems = [];
  if (raw?.partial === true) {
    ({ plan: raw, problems } = mergePartial(oldPlan, raw, { final }));
    // 하나도 못 넣었으면 '고칠 것이 없음'이 아니라 실패다 — 그대로 두면 지적을 안 고친 계획이 바로 시작된다
    if (problems.length && samePlan(raw, oldPlan)) return { ok: false, error: `고친 곳을 하나도 넣지 못함: ${problems.join("; ")}` };
  }
  if (raw && typeof raw === "object" && raw.phase === undefined && oldPlan.phase !== undefined) raw.phase = oldPlan.phase;   // 전체를 다시 쓴 결과에도 단계를 이어받음
  normalizeModels(raw);
  const v = C.validatePlan(raw);
  if (!v.ok) return problems.length ? { ...v, error: `${v.error} (${problems.join("; ")})` } : v;
  if (final && v.plan.goal !== oldPlan.goal) return { ok: false, error: "목표(goal)가 바뀜(마지막 라운드)" };
  return { ok: true, plan: raw, problems };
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
  const extra = !r.ok ? `\n\n⚠️ 고친 계획을 쓰지 못했습니다: ${r.error}`
    : r.problems.length ? `\n\n⚠️ 계획에 넣지 못한 고침 ${r.problems.length}개(나머지는 넣음):\n${r.problems.map((x) => `- ${x}`).join("\n").slice(0, 800)}` : "";
  await gh.post(`/issues/${n}/comments`, { body: noteComment({ round: d.review.round, final: d.final, notes: notes.trim().slice(0, 5000) + extra, changed, start }) });
  if (start) await gh.post(`/issues/${n}/labels`, { labels: [C.LABELS.go] });   // owner label → the engine starts
  console.log(`[plan-revise] #${n} round ${d.review.round} changed=${changed} final=${d.final}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { prepare, publish }[process.argv[2]];
  if (!cmd) { console.error("usage: plan-revise.mjs prepare|publish"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
