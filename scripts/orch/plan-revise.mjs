// Auto mode: PM(Claude) applies the latest plan-audit findings to the plan Issue, without a person.
//   node plan-revise.mjs prepare  → outputs: skip, reason, prompt   (plan-revise.yml, before Claude)
//   node plan-revise.mjs publish  → replaces the plan JSON in the Issue body (owner PAT, so the edit opens the
//                                   next audit round), posts what was done, and on the final round adds orch:go.
// Claude writes .orch/PLAN_REVISED.json (only the changed text, or the whole plan when steps are added/removed; 2.203.0) and .orch/PLAN_REVISE_NOTES.md (finding → change).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { writerGate } from "./models.mjs";
import { client } from "./github.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { previousReviews, auditsDone, capAfter, MAX_ROUNDS, planHash } from "./plan-review.mjs";
import { startHashMark } from "./reconcile.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";
import { outputWriter } from "./gh-output.mjs";
import { authFailed, limitUntil } from "./limit.mjs";
import { codexOpen } from "./codex-memo.mjs";
import { bashRule, PLAN_BASH } from "./bash-rule.mjs";
import { planBase, baseNote, prewritten } from "./prewrite.mjs";
import { startPlan } from "./work-source.mjs";
import { askedBy, ASK_ONE_STEP } from "./ask.mjs";
import { withTestSwitches } from "./test-switches.mjs";
import { PM_REVISE_MARK as NOTE_MARK } from "./reconcile.mjs"; export { NOTE_MARK };


/** Should we revise now? Needs auto mode, an open [plan] issue not yet started, and a REVISE as the latest round. */
export function decideRevise({ issue, comments, owner, auto }) {
  comments = C.trustedOnly(comments, owner);   // 2.30.0: 남이 단 '이미 반영함' 표시로 수정을 막을 수 없게
  if (!auto) return { skip: true, reason: "자동 모드 꺼짐" };
  if (issue.state !== "open" || issue.pull_request) return { skip: true, reason: "열린 계획 Issue 아님" };
  if (!C.isPlanIssue(issue)) return { skip: true, reason: "[plan] Issue 아님" };
  const stop = C.planStopLabel(issue);   // 2.160.0: 목록은 core 한 곳(orch:wait 포함)
  if (stop) return { skip: true, reason: `이미 시작됨 (${stop})` };
  if (C.runState(issue) === "cancelled") return { skip: true, reason: "취소된 계획" };   // 2.238.0: 감사·수정이 도는 사이 취소됨 — 고쳐서 다시 시작하지 않는다
  const parsed = C.parsePlan(issue.body);
  if (!parsed.ok) return { skip: true, reason: `계획 형식 오류: ${parsed.error}` };
  const reviews = previousReviews(comments), last = reviews.at(-1);
  if (!last || last.verdict !== "REVISE") return { skip: true, reason: "최근 감사가 수정 필요가 아님" };
  const done = comments.some((c) => (c.body ?? "").startsWith(NOTE_MARK) && (c.body ?? "").includes(`round:${last.round}`));
  if (done) return { skip: true, reason: `감사 ${last.round}라운드 지적은 이미 반영함` };
  return { skip: false, plan: { ...parsed.plan, ...C.boardFields(issue.body) }, review: last, final: auditsDone(reviews) >= capAfter(parsed.plan, last) };   // 감사·순찰과 같은 판단(capAfter)
}

/** 2.203.0: 고친 곳만 적는 법(applyChanges가 읽는 모양). */
export const CHANGES_RULE = [
  "1. `.orch/PLAN_REVISED.json`: 코드 블록 없이 JSON만. **스텝을 넣거나 빼거나 순서를 바꾸지 않으면** 안 바뀌는 글을 다시 쓰지 말고 바꿀 곳만 적는다. 엔진이 지금 계획에 넣는다.",
  '   {"partial":true,"edits":[{"step":2,"field":"task","find":"지금 글 그대로","replace":"고친 글"}],"steps":[{"id":3,"done_when":["…전체 목록…"]}]}',
  "   - `edits`: 긴 글이나 목록 한 항목의 일부를 바꾼다. `find`는 그 칸에서 **딱 한 번만** 나오게 앞뒤 글을 넉넉히, 글자 그대로 옮긴다. 덧붙일 때는 바로 앞 문장을 find로 잡고 replace에 그 문장과 새 문장을 함께 쓴다. 계획 맨 위 칸(`context` 등)은 step을 null로.",
  "   - `edits` 하나하나는 **지금 계획**에서 찾는다(앞에 적은 고침이 들어간 글이 아님). 같은 자리를 두 번 적거나 겹치게 적지 않는다. 한 문장에 지적이 둘 걸리면 고침 하나로 묶는다.",
  "   - `steps`: 칸 하나를 통째로 바꿀 때 **지금 계획에 있는 id**와 바꿀 칸만 적는다(목록 칸은 전체 목록). 맨 위 칸을 통째로 바꾸려면 `\"goal\":\"…\"`처럼 바로 적는다. `model`을 빼려면 null. 바꾸지 않는 칸은 적지 않는다. 같은 칸을 `edits`와 `steps`에 함께 적지 않는다.",
  '   - 고칠 것이 하나도 없으면 `{"partial":true}`만 적는다.',
  "   - 하나라도 맞지 않으면(find가 없거나 두 번 나옴, 없는 id, 모르는 칸, 적은 것이 하나도 바꾸지 않음) 아무것도 넣지 않고 처음부터 다시 쓰게 된다.",
  "   - **스텝을 넣거나 빼거나 순서를 바꾸면, 또는 한 스텝을 처음부터 다시 쓰면** 고친 계획 전체를 적고 맨 앞에 `\"partial\":false`를 넣는다(`edits` 없이).",
].join("\n");
const NOTES_RULE = "2. `.orch/PLAN_REVISE_NOTES.md`: 지적 번호마다 한 줄씩 '반영: 무엇을 어떻게' 또는 '반영 안 함: 근거'. 쉬운 한국어로.";
export const WHOLE_RULE = "1. `.orch/PLAN_REVISED.json`: 고친 계획 JSON 전체(코드 블록 없이 JSON만).";

/** 2.244.0: 짧은 이름이 없거나 규칙과 다르면 이번에 채우게 하고, 있으면 지우지 않게 한다. */
const plainNote = (plain) => { const why = C.plainProblem(plain); return why ? `- 지금 계획의 \`plain\`: ${why}. 지적에 없어도 이번에 쓰거나 고친다(맨 위 칸이라 \`"plain":"…"\`처럼 바로 적는다).` : "- 지금 계획의 `plain`은 되도록 그대로 둔다(고친 곳만 적을 때는 적지 않는다). 목표가 바뀌어 맞지 않게 됐거나 파일·함수 이름, 번호가 들어 있을 때만 고친다."; };

/** 계획을 고칠 때의 규칙 — 따로 고치는 AI(revisePrompt)와 감사한 AI가 이어서 고칠 때(auditFixText)가 같이 쓴다. */
const reviseRules = (plan, asked = false) => [
    "- 지적에 동의하지 않으면 바꾸지 않아도 되지만, 코드 근거를 노트에 적는다.",
    "- **같은 종류는 계획 전체에서(2.91.0)**: 지적 하나를 고칠 때 같은 종류(같은 명령·같은 경로·같은 문서·같은 약한 기준·같은 빠진 경우)가 다른 스텝에도 있는지 찾아 함께 고친다. 지적된 자리만 고치면 다음 라운드가 같은 종류로 다시 '고쳐 와'를 낸다.",
    "- `.github/`·`scripts/orch/` 수정, push·PR 생성을 스텝에 넣지 않는다(구현 Claude가 할 수 없음).",
    "- **이미 된 일(2.95.2)**: 저장소를 읽어 보니 계획의 일이 이미 main에 들어가 있거나 열린 PR이 하고 있으면, '확인만 하고 닫기'처럼 코드를 안 바꾸는 계획으로 고치지 않는다(엔진은 커밋이 없는 스텝을 '변경 사항 없이 끝남'으로 멈춰 사람을 부른다). 대신 `.orch/PLAN_ALREADY_DONE.md`에 근거(열어 본 파일·줄, 또는 PR 번호)를 두세 줄로 쓰고 `.orch/PLAN_REVISED.json`은 쓰지 않는다. 엔진이 계획을 '이미 됨'으로 닫는다. 일부만 되어 있으면 남은 부분만 하는 계획으로 고친다.",
    "- 계획 형식: goal, steps(최대 10개, 각 id·title·task·done_when, 선택 stop_if·model·paths·needs), 선택 phase·plain·context·max_retries(0~3)·auto_merge·try. 기존 필드는 유지한다. paths(스텝이 바꿀 파일·폴더)·needs(먼저 끝나야 할 스텝 id, 없으면 [])가 빠진 스텝은 채우고, 스텝을 고치면 그 paths·needs도 맞춘다(동시 실행 판단에 쓰임).",
    C.PLAN_PLAIN_RULE,
    plainNote(plan.plain),
    ...(asked ? [ASK_ONE_STEP] : []),   // 2.250.0
    ...C.planSelfCheckBlock(),
];

/** 켜져 있나(ORCH_AUDIT_FIX, 기본 켬). 읽을 수 없는 값은 끔 — 모르면 예전처럼 따로 고친다. */
export function auditFixOn(e = {}) {
  const raw = String(withTestSwitches(e).ORCH_AUDIT_FIX ?? "").trim().toLowerCase();
  return raw === "" || raw === "on" || raw === "true" || raw === "1";
}
/** 감사한 AI가 고친 것이 있나(고친 계획 또는 '이미 된 일'). */
export const auditFixReady = (read) => !!(read(".orch/PLAN_REVISED.json").trim() || read(".orch/PLAN_ALREADY_DONE.md").trim());
/**
 * 2.252.0 [시간]: 감사한 AI가 같은 대화에서 계획까지 고치게 하는 지시. 전에는 '수정 필요'마다 다른 AI를 새로 띄워 같은 코드를 처음부터 다시 읽혔다
 * (12-21~24 계획 46개: 감사 68번 181분, 고치기 51번 138분). 결과 파일과 확인(checkRevised)은 따로 고칠 때와 같고, 다음 라운드 감사도 새 AI가 그대로 한다.
 */
export const auditFixText = (plan, asked = false) => [
  "## 이어서 고치기 (판정이 REVISE일 때만, 엔진 2.252.0)",
  "감사 결과를 쓴 다음 이 대화에서 바로 계획을 고친다. 이미 연 코드는 다시 열지 않고, 고치는 데 더 필요한 것만 본다. 저장소 코드는 바꾸지 않는다. 판정이 OK면 아래 파일을 쓰지 않는다.",
  "- 감사 결과의 `body`에는 무엇이 왜 문제인지만 짧게 적는다. 어떻게 고쳤는지는 아래 노트에만 적는다.",
  "- 목표(goal) 문장은 한 글자도 바꾸지 않고 범위도 넓히지 않는다. 목표를 바꿔야만 반영되는 지적이 있으면 아래 파일을 하나도 쓰지 않는다(다른 AI가 고친다).",
  ...reviseRules(plan, asked),
  `지금 계획의 \`plain\`: ${JSON.stringify(plan.plain ?? "")}, \`phase\`: ${JSON.stringify(plan.phase ?? "")} (위 계획 JSON에는 빠져 있다. 계획 전체를 쓸 때도 고칠 까닭이 없으면 이 값을 그대로 옮긴다).`,
  "### 쓸 파일 (둘 다 — 이미 된 일이면 PLAN_ALREADY_DONE.md 하나만)",
  CHANGES_RULE,
  NOTES_RULE,
].join("\n\n");

export function revisePrompt({ plan, review, final, whole = false, codex = false, base = null, asked = false }) {
  return [
    "너는 이 저장소의 PM(Claude)이다. 자동 모드라 사람 없이 계획 감사 지적을 반영해 계획을 고친다. 저장소 코드는 바꾸지 않는다(.orch/ 결과 파일 두 개만 쓴다).",
    `감사 ${review.round}/${MAX_ROUNDS}라운드 결과: 수정 필요.${final ? " 마지막 라운드라 고친 뒤 다시 감사하지 않고 바로 시작된다. 그러니 지적을 빠짐없이, 실제 코드로 확인해서 반영한다." : " 고치면 다음 라운드 감사가 자동으로 돈다."}`,
    "## 지금 계획 (JSON)",
    "```json\n" + JSON.stringify(plan, null, 2) + "\n```",
    "## 감사 지적",
    review.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.step ? `Step ${f.step}: ` : ""}${f.body}`).join("\n") || "(없음)",
    ...(base ? [baseNote(base)] : []),
    "## 규칙",
    "- 지적마다 저장소 코드(`CLAUDE.md`, `docs/ORCH_MANUAL.md`, `docs/PM_HANDOFF.md`의 '계획 작성 체크리스트', 관련 소스·테스트)를 직접 읽고 확인한 뒤 반영한다. 파일·함수·줄 번호는 실제로 열어 본 것만 쓴다.",
    final
      ? "- 마지막 라운드라 목표(goal) 문장은 한 글자도 바꾸지 않는다(바꾸면 거절된다). 범위도 넓히지 않는다. 목표를 바꿔야만 반영되는 지적은 '반영 안 함: 목표를 바꿔야 함'으로 노트에 적는다."
      : "- 목표(goal)와 범위는 되도록 그대로 둔다. 지적을 반영하려면 목표 문장을 고쳐야 할 때만 고치고, 노트에 '목표 바꿈: 전 → 후, 이유'를 적는다(다음 라운드 감사가 다시 본다). 지적이 범위를 넓히라고 하면, 필요한 최소만 넣거나 범위 밖이라고 노트에 적는다.",
    ...reviseRules(plan, asked),
    ...(codex ? [] : [bashRule(PLAN_BASH)]),
    "## 결과 (둘 다 반드시 작성 — 이미 된 일이면 위 규칙대로 PLAN_ALREADY_DONE.md 하나만)",
    whole ? WHOLE_RULE : CHANGES_RULE,
    NOTES_RULE,
  ].join("\n\n");
}

/**
 * Replace the first ```json block of the Issue body with the revised plan. Returns null if the body has no block.
 * 2.244.0: 새 계획에 없는 맨 위 칸(phase·plain·join, core.BOARD_FIELDS)은 지금 본문의 값을 이어받는다 — PM 자동 재개(pm-unblock)는 엔진 칸만 남은 계획을 넘겨 phase가 사라졌다.
 */
export function replacePlan(body, plan) {
  if (!C.planBlockRe().test(body ?? "")) return null;   // 2.160.0: 계획 블록 정규식은 core 한 곳
  const block = "```json\n" + JSON.stringify({ ...C.boardFields(body), ...plan }, null, 2) + "\n```";
  return body.replace(C.planBlockRe(), () => block);
}

/** A model the engine cannot read ("Opus", "claude opus", null) falls back to automatic choice instead of stopping the plan. */
export function normalizeModels(plan) {
  const fix = (o) => {
    if (!o || typeof o !== "object" || !("model" in o)) return;
    const m = typeof o.model === "string" ? o.model.trim().toLowerCase().replace(/^claude[\s-]+/, "").split(/[\s(]/)[0] : "";
    if (C.MODEL_RE.test(m)) o.model = m;
    else delete o.model;
  };
  fix(plan);
  for (const s of Array.isArray(plan?.steps) ? plan.steps : []) fix(s);
  return plan;
}

const TOP_FIELDS = ["goal", "plain", "context", "model", "max_retries", "auto_merge", "try", "after"];
const STEP_FIELDS = ["title", "task", "done_when", "stop_if", "model", "paths", "needs"];
/**
 * 2.203.0 [토큰]: 고친 곳만 적은 결과({"partial":true, …})를 지금 계획에 넣는다. 전에는 지적 몇 개를 고치려고 계획 전체(1.5만~2.5만 자)를 다시 썼다 —
 * 12-22~23 고치기 27번이 한 번에 평균 2만 2천 토큰을 썼고 대부분이 안 바뀐 글이었다.
 * **모두 넣거나 하나도 넣지 않는다**: 하나라도 맞지 않으면 오류를 돌려주고, publish가 계획 전체를 쓰는 방식으로 한 번 다시 부른다. 넣을 수 있는 것만 넣고
 * 나머지를 알리던 처음 방식은 드문 입력마다 고침이 사라지거나 스텝이 섞였다(#918·#925 검수). 스텝을 넣고 빼는 고침(12-19~23 고치기 52번 중 3번)은 받지 않는다.
 * @returns {{ok: true, plan: object} | {ok: false, error: string}}
 */
export function applyChanges(oldPlan, part) {
  const plan = structuredClone(oldPlan), err = (error) => ({ ok: false, error });
  const { partial: _partial, steps = [], edits = [], ...top } = part;
  if (Array.isArray(top.remove) && !top.remove.length) delete top.remove;
  if (!Array.isArray(steps) || !Array.isArray(edits)) return err("steps·edits가 목록이 아님");
  const stepOf = (id) => plan.steps.find((s) => s.id === (typeof id === "string" && /^\d+$/.test(id) ? Number(id) : id));
  const isBlank = (v) => v === null || v === undefined || (typeof v === "string" && !v.trim());
  /** 칸 하나를 바꾼다. 못 바꾸면 이유. model만 비울 수 있다(자동 선택으로 돌림). */
  const put = (o, field, value) => {
    if (field === "model" && isBlank(value)) { delete o.model; return null; }
    if (field === "model" && !("model" in normalizeModels({ model: value }))) return "읽을 수 없는 모델 이름";
    if (isBlank(value) && !isBlank(o[field])) return "비워 적음";
    if (isBlank(value)) return null;
    if (["context", "plain"].includes(field) && typeof value !== "string") return "글이 아님";
    o[field] = value;
    return null;
  };
  for (const [k, v] of Object.entries(top)) {
    if ((isBlank(v) && isBlank(plan[k])) || JSON.stringify(v) === JSON.stringify(plan[k])) continue;   // 지금 값을 그대로 옮긴 것
    const why = TOP_FIELDS.includes(k) ? put(plan, k, v) : "고친 곳만 적을 때 쓸 수 없는 칸";
    if (why) return err(`${C.oneLine(k, 40)}: ${why}`);
  }
  const wrote = new Set(Object.keys(top).map((k) => `null.${k}`));
  for (const raw of steps) {
    const { id, ...cells } = raw ?? {}, s = stepOf(id);
    if (!s) return err(`steps: 지금 계획에 없는 스텝 ${C.oneLine(JSON.stringify(id) ?? "(id 없음)", 40)}`);
    // 스텝을 통째로 늘어놓은 것은 계획 전체를 쓴 것일 수 있다 — 빠진 스텝이나 칸이 '빼라'는 뜻인지 알 수 없다
    if (["title", "task", "done_when"].every((k) => k in cells)) return err(`Step ${s.id}: 스텝 전체를 적음`);
    // 스텝을 빼고 번호를 스스로 당겨 적은 것(다른 스텝의 글을 이 번호에 적음)은 스텝을 빼는 고침이다
    if (oldPlan.steps.some((x) => x.id !== s.id && ["title", "task"].some((k) => typeof cells[k] === "string" && cells[k].trim() === String(x[k]).trim()))) return err(`Step ${s.id}: 다른 스텝의 글을 적음`);
    for (const [k, v] of Object.entries(cells)) {
      const why = !STEP_FIELDS.includes(k) ? "모르는 칸" : wrote.has(`${s.id}.${k}`) ? "두 번 적음" : put(s, k, v);
      if (why) return err(`Step ${s.id} ${C.oneLine(k, 40)}: ${why}`);
      wrote.add(`${s.id}.${k}`);
    }
  }
  // 글 일부 고침은 모두 지금 계획에서 자리를 찾아 둔 뒤 한꺼번에 넣는다. 하나씩 넣으면 앞 고침이 넣은 글에서 다음 자리를 찾아 순서가 바뀌거나 두 번 들어갔다(#925 미리 검수)
  const spots = new Map();
  for (const e of edits) {
    if (!e || typeof e !== "object" || Object.keys(e).sort().join() !== "field,find,replace,step") return err("edits: step·field·find·replace 네 칸이어야 함");
    const { step, field, find, replace } = e, o = step === null ? plan : stepOf(step), key = `${step === null ? null : o?.id}.${field}`;
    const name = `${step === null ? "계획" : `Step ${C.oneLine(String(step), 10)}`} ${C.oneLine(String(field), 40)}`;
    const cur = o && (step === null ? TOP_FIELDS : STEP_FIELDS).includes(field) ? o[field] : undefined;
    const list = typeof cur === "string" ? [cur] : Array.isArray(cur) && cur.every((x) => typeof x === "string") ? cur : null;
    if (!list || typeof find !== "string" || !find || typeof replace !== "string") return err(`${name}: 고칠 자리나 글이 없음`);
    if (wrote.has(key)) return err(`${name}: 칸을 통째로 적고 일부도 적음`);
    if (find === replace) return err(`${name}: 바뀌는 것이 없음`);
    const hits = list.flatMap((x, item) => { const at = []; for (let i = x.indexOf(find); i >= 0; i = x.indexOf(find, i + 1)) at.push({ item, from: i, to: i + find.length, replace }); return at; });
    if (hits.length !== 1) return err(`${name}: '${C.oneLine(find, 60)}'이 ${hits.length}번 나옴(한 번이어야 함)`);
    const spot = spots.get(key) ?? { o, field, name, list, at: [] };
    if (spot.at.some((x) => x.item === hits[0].item && x.from < hits[0].to && hits[0].from < x.to)) return err(`${name}: 같은 자리를 두 번 고침`);
    spot.at.push(hits[0]);
    spots.set(key, spot);
  }
  for (const { o, field, name, list, at } of spots.values()) {
    const next = [...list];
    for (const x of at.sort((a, b) => b.from - a.from)) next[x.item] = next[x.item].slice(0, x.from) + x.replace + next[x.item].slice(x.to);   // 뒤에서부터 넣어 앞자리가 밀리지 않음
    if (Array.isArray(o[field])) o[field] = next.filter((x) => x.trim());   // 글을 통째로 지운 항목은 목록에서 뺌. done_when·paths가 비면 아래 계획 검사가 막는다
    else { const why = put(o, field, next[0]); if (why) return err(`${name}: ${why}`); }
  }
  // 짧은 이름만 적었으면 그것이 바뀐 것(2.244.0). 다른 곳도 적었는데 그쪽이 하나도 안 바뀌면 전처럼 오류 — 짧은 이름에 묻어 '고칠 것 없음'으로 시작하지 않게
  const other = steps.length || edits.some((e) => e.step !== null || e.field !== "plain") || Object.keys(top).some((k) => k !== "plain");
  if ((edits.length || steps.length || Object.keys(top).length) && samePlan(plan, oldPlan) && (other || (!plainChanged(plan, oldPlan) && (edits.length || top.plain !== oldPlan.plain)))) return err("적은 것이 있는데 바뀌는 것이 없음");
  const v = C.validatePlan(normalizeModels(structuredClone(plan)));
  return v.ok ? { ok: true, plan } : err(v.error);
}

/** 정규화한 계획이 같은가. 글자로 비교하면 엔진이 채운 빈 칸(model: null)만으로 '바뀜'이 되어, 고칠 것이 없는데 다음 감사를 기다리며 멈췄다(2.200.0). */
export const samePlan = (a, b) => {
  const x = C.validatePlan(normalizeModels(structuredClone(a))), y = C.validatePlan(normalizeModels(structuredClone(b)));
  return x.ok && y.ok && planHash(x.plan) === planHash(y.plan);
};
/** 2.244.0: 짧은 이름만 바뀜 — 계획 해시에 안 들어가 samePlan은 '같음'이라 하므로 따로 본다. 비운 것은 바뀐 것으로 치지 않는다(지금 값을 이어받음). */
export const plainChanged = (next, old) => typeof next?.plain === "string" && !!next.plain.trim() && next.plain !== old?.plain;

/**
 * Validate Claude's output against the old plan.
 * 2.88.0(사용자 결정 2026-12-12 "추천대로" 4번): 마지막 라운드가 아니면 목표(goal) 문장을 고쳐도 받는다 — 다음 라운드 감사가
 * 고친 계획을 다시 본다. 전에는 감사 지적을 따르다 목표 문장이 바뀌면 거절돼 계획이 멈췄다(PD #183 8시간, 허브 #508·#357).
 * 마지막 라운드는 고친 뒤 감사 없이 바로 시작하므로 목표는 그대로여야 한다.
 */
export function checkRevised(text, oldPlan, { final = true, whole = true } = {}) {
  // 2.203.0: 보통 실행(whole 아님)은 고친 곳만 적게 했으므로, 적은 것이 어디서든 맞지 않으면 계획 전체를 쓰게 한 번 다시 부른다. 아무것도 안 적었으면(AI가 못 돎) 예전처럼 멈춘다
  const bad = (error) => ({ ok: false, error, ...(!whole && String(text ?? "").trim() ? { retryWhole: true } : {}) });
  let raw;
  try { raw = JSON.parse(C.aiJsonText(text)); } catch (e) { return bad(`JSON 파싱 실패: ${e.message}`); }
  if (!whole) {
    const has = (k) => (Array.isArray(raw?.[k]) ? raw[k].length > 0 : Boolean(raw?.[k]));
    if (raw?.partial === true) {
      const r = repeatedKey(C.aiJsonText(text)) ? { ok: false, error: "같은 이름의 칸을 두 번 적음" } : applyChanges(oldPlan, raw);
      if (!r.ok) return bad(`고친 곳을 계획에 넣지 못함 — ${r.error}`);
      raw = r.plan;
    } else if (has("partial") || has("edits") || has("remove") || (raw?.partial !== false && oldPlan.steps.some((s) => !(Array.isArray(raw?.steps) && raw.steps.some((x) => x?.id === s.id))))) {
      return bad("고친 곳만 적은 것인지 계획 전체인지(partial) 분명하지 않음");
    }
  }
  if (raw && typeof raw === "object") {
    for (const k of ["partial", "edits", "remove"]) delete raw[k];   // 적는 법에만 쓰는 칸
    if (!(typeof raw.phase === "string" ? raw.phase.trim() : typeof raw.phase === "number")) { delete raw.phase; if (oldPlan.phase !== undefined) raw.phase = oldPlan.phase; }   // AI가 빠뜨리거나 비워도 단계를 이어받음
    if (typeof raw.plain !== "string" || !raw.plain.trim()) { delete raw.plain; if (oldPlan.plain !== undefined) raw.plain = oldPlan.plain; }   // 짧은 이름도(2.244.0)
    delete raw.join;   // 2.249.0: 스텝을 합칠지는 계획을 쓴 쪽이 정한 것 — AI가 무엇을 적든 지금 계획의 값
    if (oldPlan.join !== undefined) raw.join = oldPlan.join;
  }
  normalizeModels(raw);
  const v = C.validatePlan(raw);
  if (!v.ok) return bad(v.error);
  if (final && v.plan.goal !== oldPlan.goal) return bad("목표(goal)가 바뀜(마지막 라운드)");
  return { ok: true, plan: raw };
}
/** 한 객체 안에 같은 이름의 칸이 두 번 있는가. JSON.parse는 앞의 것을 말없이 버린다. text는 이미 JSON으로 읽힌 글. */
function repeatedKey(text) {
  const open = [];
  for (const [t, key] of text.matchAll(/("(?:[^"\\]|\\.)*")\s*:|"(?:[^"\\]|\\.)*"|[{}]/g)) {
    if (t === "{") open.push(new Set());
    else if (t === "}") open.pop();
    else if (key) { const k = JSON.parse(key), seen = open.at(-1); if (seen.has(k)) return true; seen.add(k); }
  }
  return false;
}

/** hash: 그대로 시작할 계획의 지문 — 시작 라벨을 못 붙이고 끝나도 순찰이 이 계획을 이어 시작한다(reconcile.startPending, 2.237.0). */
export function noteComment({ round, final, notes, changed, start, hash = null, plainOnly = false }) {
  return [
    `${NOTE_MARK} round:${round}`,
    `### 🤖 PM 자동 반영 (감사 ${round}/${MAX_ROUNDS} 지적)`,
    "",
    String(notes ?? "").trim().slice(0, 6000) || "(노트 없음)",
    "",
    start ? (changed ? "_마지막 라운드라 다시 감사하지 않고 바로 시작합니다(`orch:go`)._" : plainOnly ? "_상황판에 보이는 짧은 이름만 고치고 바로 시작합니다(`orch:go`)._" : "_고칠 것이 없다고 판단해 계획을 그대로 두고 바로 시작합니다(`orch:go`)._")
      : changed ? "_계획을 고쳤습니다. 다음 라운드 감사가 자동으로 시작됩니다._"
      : "_고친 계획을 쓰지 못해 멈췄습니다. 사람이 확인해야 합니다._",
    ...(start && hash ? [startHashMark(hash)] : []),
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

/** AI가 본 계획(감사 라운드와 지문). AI가 고치는 사이 사람이 계획을 바꿨으면 그 위에 덮어쓰지 않는다. */
const seenOf = (d) => { const { plain: _plain, ...plan } = d.plan; return JSON.stringify([d.review.round, planHash(plan)]); };   // 짧은 이름은 언제 고쳐도 되는 칸이라 뺀다(2.244.0)
/** 2.244.0: AI가 본 짧은 이름. 고치는 사이 사람이 넣거나 고쳤으면 계획의 다른 고침은 그대로 넣되 짧은 이름은 사람 것을 남긴다. 기록이 없으면(모름) 지금 본문의 것을 남긴다. */
const plainSeen = () => { try { return JSON.parse(fs.readFileSync(`${seenFile()}-plain`, "utf8")); } catch { return undefined; } };
export const keepHumanPlain = (next, now, seen) => (typeof now?.plain === "string" && now.plain.trim() && now.plain !== seen ? { ...next, plain: now.plain } : next);
const seenFile = () => path.join(env.RUNNER_TEMP ?? ".", "plan-revise-seen");
/** AI에게 보인 짧은 이름을 남긴다(plainSeen이 읽음). 감사한 AI가 고칠 때는 plan-review가 부른다. */
export const rememberPlain = (plain) => fs.writeFileSync(`${seenFile()}-plain`, JSON.stringify(plain ?? null));
/** 이 워크플로를 다시 부른다. BOT_PAT에는 Actions 권한이 없어 워크플로 토큰으로. mode는 final 입력으로 넘기고 REVISE_MODE로 받는다. */
const WHOLE = "whole";
/** 2.213.0: 결과 파일 없이 끝나 한 번 더 부른 실행(고친 곳만 적는 방식은 그대로). 이 실행도 결과가 없으면 멈춘다. */
const AGAIN = "again";
/** 2.252.0: 감사한 AI가 같은 대화에서 고친 결과를 넣는 실행(plan-review 워크플로). */
const INLINE = "inline";
/**
 * AI가 결과 파일을 하나도 안 쓰고 끝났나 — 한 번 더 부를 만한가. 12-23 퀀트 #728(약 2만 자)은 계획을 스크립트로 고치려다 막힌 명령만 되풀이하고
 * 결과 없이 끝나 계획이 멈췄다. 사용량 한도나 로그인 만료로 끝났거나 AI가 아예 안 돌았으면(기록 없음) 다시 불러도 같으므로 부르지 않는다.
 */
export function emptyRun({ text, transcript, mode }) {
  return !String(text ?? "").trim() && ![WHOLE, AGAIN].includes(mode) && !!String(transcript ?? "").trim() && !limitUntil(transcript) && !authFailed(transcript);
}
async function again(n, mode) {
  for (let i = 1; ; i++) {
    try { await client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY).post("/actions/workflows/plan-revise.yml/dispatches", { ref: "main", inputs: { issue: String(n), final: mode } }); return true; }
    catch (e) { console.log(`::warning::[plan-revise] 다시 부르기 실패(${i}/3): ${e.message}`); if (i === 3) return false; await sleep(Number(env.ORCH_REDISPATCH_WAIT_MS ?? 5000)); }
  }
}

async function prepare() {
  const { gh, n, issue, d } = await load();
  if (d.skip) { console.log(`[plan-revise] skip #${n}: ${d.reason}`); setOutput("skip", "true"); return; }
  fs.writeFileSync(seenFile(), seenOf(d));
  rememberPlain(d.plan.plain);
  // 2.98.0: 일시정지·모델 스위치(엔진 스텝과 같은 규칙). 건너뛰면 순찰 G7이 나중에 다시 부른다.
  const sw = C.readSwitches(env), codex = sw.codexDev && (await codexOpen(gh, sw, env));
  const w = writerGate("plan-revise", sw, Date.now(), codex);
  if (w.skip) { console.log(`[plan-revise] skip #${n}: ${w.reason}`); setOutput("skip", "true"); return; }
  setOutput("claude", w.claude ? "true" : "false");
  setOutput("codex", String(codex));   // 2.213.0: Codex 대체 단계는 이 값만 본다
  const base = await planBase(gh, issue, d.plan);   // 2.221.0: 미리 쓴 계획이면 앞 계획의 결과가 든 갈래를 보고 고친다
  setOutput("base_ref", base?.ref ?? "");
  const input = { ...d, whole: env.REVISE_MODE === WHOLE, base, asked: !!askedBy(issue) };
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-revise-prompt.md"), revisePrompt({ ...input, codex: true }));   // Codex fallback: 셸 명령 규칙만 뺀 같은 지시
  setOutput("skip", "false");
  setOutput("prompt", revisePrompt(input));
}

async function publish() {
  const { gh, n, issue, d } = await load();
  // 2.252.0: 감사한 AI가 이어서 고친 결과(INLINE). 그대로 넣을 수 없으면 실패로 끝내 워크플로가 예전처럼 따로 고치는 AI를 부르게 한다.
  const inline = env.REVISE_MODE === INLINE, elsewhere = (why) => { throw new Error(`이어서 고친 것을 넣지 않음 — ${why}. 따로 고치는 실행이 맡음`); };
  if (d.skip && inline) elsewhere(d.reason);
  if (d.skip) return console.log(`[plan-revise] skip #${n} at publish: ${d.reason}`);
  if (inline && planHash(C.withoutBoardFields(d.plan)) !== d.review.hash) elsewhere("감사한 뒤 계획이 바뀜");
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  const seen = read(seenFile());   // 없으면(기록 실패) 예전처럼 진행
  if (seen && seen !== seenOf(d)) {
    // 바뀐 본문이 다음 감사를 연다. 열어 줄 감사가 없으면 — 마지막 라운드, 또는 plan-review가 보는 글(맨 위 칸 phase·plain·join 뺌)이 이미 감사한 것 — 지금 계획으로 다시 고친다
    const revise = d.final || planHash(C.withoutBoardFields(d.plan)) === d.review.hash;
    if (revise && !(await again(n, String(d.final)))) await gh.post(`/issues/${n}/comments`, { body: "### 🤖 PM 자동 반영 — 멈춤\n\n고치는 사이 계획이 바뀌어 덮어쓰지 않았고, 바뀐 계획으로 다시 고치는 작업도 시작하지 못했습니다. Actions에서 `plan-revise`를 이 Issue 번호로 다시 실행하면 이어집니다." });
    return console.log(`[plan-revise] #${n}: AI가 고치는 사이 계획이 바뀜 — 덮어쓰지 않음${revise ? ", 지금 계획으로 다시 고침" : ""}`);
  }
  const doneNote = alreadyDoneComment({ round: d.review.round, reason: read(".orch/PLAN_ALREADY_DONE.md") });
  if (doneNote) {   // 2.95.2: 이미 된 일 → 코드 없는 계획으로 시작하지 않고 닫는다(닫힘 이벤트로 엔진이 run 을 정리)
    await gh.post(`/issues/${n}/comments`, { body: doneNote });
    await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "not_planned" });
    return console.log(`[plan-revise] #${n} round ${d.review.round}: 이미 된 일 → 닫음`);
  }
  const notes = read(".orch/PLAN_REVISE_NOTES.md");
  const r = checkRevised(read(".orch/PLAN_REVISED.json"), d.plan, { final: d.final || inline, whole: env.REVISE_MODE === WHOLE });
  if (r.retryWhole && (await again(n, WHOLE))) {   // 한 번만: 다시 부른 실행은 계획 전체를 쓴다. 다시 부르지 못하면 아래로 내려가 예전처럼 알린다
    return console.log(`[plan-revise] #${n}: ${r.error} → 계획 전체를 쓰는 방식으로 다시 부름`);
  }
  if (inline && !r.ok) elsewhere(r.error);
  if (inline && samePlan(r.plan, d.plan)) elsewhere("감사가 본 계획에서 바뀐 것이 없음");
  const transcript = read(path.join(env.RUNNER_TEMP ?? ".", "claude-execution-output.json")), until = limitUntil(transcript);
  // 2.213.0: 한도로 못 고친 것은 '못 고침' 댓글을 달지 않는다 — 달면 순찰이 계획을 닫고, 마지막 라운드면 안 고친 채 시작했다. 아무것도 안 남기면 순찰 G7이 다시 부른다(5시간 한도는 보통 풀린 뒤 이어 감. 다시 부르기 횟수가 다 차면 — 처음이면 7시간쯤, G7이 앞서 부른 적이 있으면 2시간~5시간 20분 — 닫고 새로 쓴다. 사람이 쓴 계획은 감사 한 번에 3번 부르고 한 번 알린 뒤 멈추며 닫지 않는다, 2.237.0).
  if (!r.ok && until) return console.log(`[plan-revise] #${n}: Claude 사용량 한도(${until}까지)로 고치지 못함 — 순찰이 다시 부름`);
  if (emptyRun({ text: read(".orch/PLAN_REVISED.json"), transcript, mode: env.REVISE_MODE }) && (await again(n, AGAIN))) {
    return console.log(`[plan-revise] #${n}: 결과 파일 없이 끝남 → 한 번 더 부름`);
  }
  // 2.221.0: 미리 쓴 계획의 after는 AI가 빠뜨려도 지킨다 — 빠지면 앞 계획이 끝나기 전에 그 코드 없이 시작한다
  if (r.ok && prewritten(issue, d.plan)) r.plan.after = [...new Set([...d.plan.after, ...(r.plan.after ?? [])])];
  if (r.ok) r.plan = keepHumanPlain(r.plan, d.plan, plainSeen());
  let changed = false, plainOnly = false, saved = issue.body;
  if (r.ok && !samePlan(r.plan, d.plan)) {
    const body = replacePlan(issue.body, r.plan);
    if (body) { await gh.patch(`/issues/${n}`, { body }); changed = true; saved = body; setOutput("applied", "true"); }   // owner PAT → issues.edited → next audit round
  } else if (r.ok && plainChanged(r.plan, d.plan)) {
    // 2.244.0: 짧은 이름만 고침 — 감사가 보는 글은 그대로라 다음 감사가 열리지 않는다. 본문만 고치고 '바뀐 것 없음'과 같은 길(바로 시작)로 간다.
    const body = replacePlan(issue.body, r.plan);
    if (body) { await gh.patch(`/issues/${n}`, { body }); plainOnly = true; saved = body; }
  }
  // Start now: last round (no more audits), or PM decided nothing needs changing. A broken result before the
  // last round stops here for a person.
  const start = d.final || (r.ok && !changed);
  const extra = r.ok ? "" : `\n\n⚠️ 고친 계획을 쓰지 못했습니다: ${r.error}`;
  await gh.post(`/issues/${n}/comments`, { body: noteComment({ round: d.review.round, final: d.final, notes: notes + extra, changed, start, plainOnly, hash: ((p) => (p.ok ? planHash(p.plan) : null))(C.parsePlan(saved)) }) });
  if (start) console.log(`[plan-revise] #${n}: ${await startPlan(gh, { ...issue, body: saved }, d.review)}`);   // 2.245.0: 로드맵 일이 아니면 시작하지 않고 아이디어함으로
  console.log(`[plan-revise] #${n} round ${d.review.round} changed=${changed} final=${d.final}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { prepare, publish }[process.argv[2]];
  if (!cmd) { console.error("usage: plan-revise.mjs prepare|publish"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
