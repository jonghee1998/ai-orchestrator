// claudex 루프 (PM 계획 감사): PM(Claude)이 쓴 계획 Issue를 Codex가 감사하고, PM이 고치면 다시 감사한다. 최대 3라운드.
// Codex를 쓸 수 없으면(OFF·한도·로그인 없음) Claude(models.mjs plan-audit)가 대신 감사한다(2.20.0: 쓰이지 않던 planner·architect 보조 에이전트 안내 제거).
// 사람이 orch:go를 붙이기 전 단계에서만 동작하고, 계획 본문이 바뀌었을 때만 새 라운드를 연다.
//   node plan-review.mjs gate      → output: run (true|false) — 별도 잡, orch-usage 자리를 차지하지 않음
//   node plan-review.mjs judge     → outputs: judge (true|false), args (+ $RUNNER_TEMP/short-judge.md) — 짧은 길 후보면 위험한 일인지 AI에 묻는다(2.269.0)
//   node plan-review.mjs prepare   → outputs: skip, reason, round, reviewer(codex|claude), hash, prompt (+ $RUNNER_TEMP/plan-review-prompt.md)
//   node plan-review.mjs publish   → 감사 결과 댓글 1개 (작성자 github-actions[bot])
//   node plan-review.mjs start     → 자동 모드 시작(소유자 토큰). 로드맵 일이 아니면 시작하지 않고 아이디어함으로 (work-source.startPlan)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { client } from "./github.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";
import { outputWriter } from "./gh-output.mjs";
import { writeMarker, commentMarkers } from "./markers.mjs";   // 2.159.0 표식 한 곳
import { readImpactMap } from "./tool-guide.mjs";
import { reviseNote } from "./reconcile.mjs";
import { bashRule, PLAN_BASH } from "./bash-rule.mjs";
import { planBase, baseNote } from "./prewrite.mjs";
import { joinBody } from "./join-steps.mjs";
import { auditFixOn, auditFixReady, auditFixText, rememberPlain } from "./plan-revise.mjs";
import { shortOn, judgePrompt, parseJudge } from "./short-path.mjs";   // 2.263.0 · 2.269.0
import { modelFor } from "./models.mjs";
import { selfWritten, readPhases, roadmapCheck, startPlan } from "./work-source.mjs";
import { askedBy } from "./ask.mjs";
import { draftOn, draftWhyNot } from "./draft.mjs";

export const MAX_ROUNDS = 3;

/**
 * S6 (2.15.0): a plan of 1~2 steps whose audit found nothing high gets one round; bigger or riskier plans keep MAX_ROUNDS.
 * Only a usable audit (OK / REVISE) counts: a failed audit (ERROR) is not a "found nothing" and keeps MAX_ROUNDS.
 */
export const SMALL_PLAN_STEPS = 2;
export function roundCap(plan, findings, verdict) {
  if (!["OK", "REVISE"].includes(verdict)) return MAX_ROUNDS;
  const small = (plan?.steps?.length ?? Infinity) <= SMALL_PLAN_STEPS;
  return small && !(findings ?? []).some((f) => f?.severity === "high") ? 1 : MAX_ROUNDS;
}

/** 2.200.0: 지난 감사 뒤 다음 라운드가 남았는지. 고치며 스텝을 빼 작은 계획이 됐어도 지난 감사 때 컸으면 다시 감사한다(전에는 감사도 시작도 안 하고 멈출 수 있었다). */
export const capAfter = (plan, last) => ((last?.parts?.steps?.length ?? 0) > SMALL_PLAN_STEPS ? MAX_ROUNDS : roundCap(plan, last?.findings, last?.verdict));

export const planHash = (plan) => crypto.createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 16);

/**
 * Earlier rounds, oldest first. Only comments by the Actions bot count (a person cannot forge a round).
 * hash(2.263.0): 지금 계획의 지문. 주면 옛 본문이 받은 짧은 길 라운드(AI 감사가 아님)는 없던 것으로 친다 — 그 뒤 위험한 일로 고친 계획이 AI 감사를 1라운드부터 제 횟수만큼 받게.
 */
export function previousReviews(comments, hash = null) {
  return commentMarkers(comments, "plan-review", { trust: C.isActionsBot, accept: (j) => Number.isInteger(j.round) && typeof j.hash === "string" && j.changed !== true })   // changed(2.266.0): 감사하는 사이 본문이 바뀌어 판정하지 않은 것 — 라운드로도, 이미 감사한 것으로도 세지 않는다
    .map(({ data: j }) => ({ round: j.round, hash: j.hash, verdict: j.verdict, reviewer: j.reviewer, findings: Array.isArray(j.findings) ? j.findings : [], ...(typeof j.inRoadmap === "boolean" ? { inRoadmap: j.inRoadmap } : {}), ...(j.parts ? { parts: j.parts } : {}), ...(j.short === true ? { short: true } : {}) }))
    .filter((r) => !(hash && r.short && r.hash !== hash))
    .sort((a, b) => a.round - b.round);
}

/**
 * Decide whether to run a review round now.
 * @returns {{skip:true, reason:string} | {skip:false, round:number, reviewer:"codex"|"claude", hash:string, plan:object, previous:object|null}}
 */
export function decide({ issue, comments, env, hasCodexKey, codexLimitedUntil = null, nowMs = Date.now(), judged = false }) {
  const stop = C.planStopLabel(issue);   // 2.160.0: 목록은 core 한 곳(orch:wait 포함)
  if (stop) return { skip: true, reason: `이미 승인/진행된 계획 (${stop})` };
  if (issue.pull_request) return { skip: true, reason: "PR" };
  // 2.100.3: 한 번 시작했던 계획(엔진 상태가 본문에 있음)이나 닫힌 계획은 감사하지 않는다. 시험장 S8b(#361): 취소가 본문의 상태를
  // 고치면서 'edited' 이벤트가 나고, 라벨이 모두 떨어진 뒤라 감사가 돌아 Codex를 썼다. 자동 모드였다면 OK 판정이 취소한 계획을
  // 다시 시작(orch:go)시킬 수 있었다. 다시 돌리려면 소유자가 orch:go를 붙인다(엔진이 처음 시작처럼 처리).
  if (issue.state === "closed") return { skip: true, reason: "닫힌 계획" };
  const ran = C.readState(issue.body, issue.number);
  if (ran?.status) return { skip: true, reason: `이미 시작했던 계획 (상태: ${ran.status})` };
  const parsed = C.parsePlan(issue.body);
  if (!parsed.ok) return { skip: true, reason: `계획 형식 오류: ${parsed.error}` };
  const hash = planHash(parsed.plan);
  const prev = previousReviews(comments, hash);
  if (prev.at(-1)?.hash === hash) return { skip: true, reason: "이 계획은 이미 감사함 (본문 변경 없음)" };
  if (prev.length >= MAX_ROUNDS) return { skip: true, reason: `감사 ${MAX_ROUNDS}라운드를 모두 사용함` };
  if (prev.length && prev.length >= capAfter(parsed.plan, prev.at(-1))) return { skip: true, reason: "작은 계획(스텝 2개 이하, 큰 지적 없음)이라 감사는 1회만" };
  const sw = C.readSwitches(env);
  if (sw.paused) return { skip: true, reason: "전체 일시정지 중" };
  if (sw.lock) return { skip: true, reason: sw.lock };   // 2.103.0 주간 사용량 잠금
  // 2.143.0 화면 시안: AI 감사 없이 자동 검사(lintPlan: 한 단계·화면 파일만)로만 판정한다 — 사진까지 빨리 가게.
  // 2.263.0 짧은 길: 감사 없이 바로(시킨 일만 — 스스로 찾은 일은 로드맵 일인지 감사가 봐야 한다).
  if (parsed.plan.kind === "mockup" || goesShort(issue, env, judged)) return { skip: false, round: prev.length + 1, reviewer: "mechanical", hash, plan: parsed.plan, previous: prev.at(-1) ?? null };
  // 2.36.0: 저장소 Codex 한도 메모가 아직 유효하면 Codex를 시도하지 않고 바로 Claude가 감사한다.
  // 2.150.0: "지금 Codex를 쓸 수 있나"는 core.codexUsable 한 곳 판단.
  const codexOk = C.codexUsable({ sw, hasKey: !!hasCodexKey, memoUntil: codexLimitedUntil, nowMs }).ok;
  const reviewer = codexOk ? "codex" : sw.opus ? "claude" : null;
  if (!reviewer) return { skip: true, reason: "감사할 모델이 없음 (Codex·Opus 모두 사용 불가)" };
  // 2.200.0: 지난 지적을 어떻게 반영했는지 적은 PM 글(소유자 댓글)도 넘긴다 — 다시 보는 라운드가 고친 곳부터 보게.
  const last = prev.at(-1);
  const notes = last ? reviseNote(comments, String(env.GITHUB_REPOSITORY ?? "").split("/")[0], last.round) : null;
  return { skip: false, round: prev.length + 1, reviewer, hash, plan: parsed.plan, previous: last ? { ...last, ...(notes ? { notes } : {}), ...(prev.length >= 2 && prev.slice(-2).every(auditedBefore) ? { twice: true } : {}) } : null };
}

/**
 * 2.263.0 짧은 길로 갈 계획이면 하나로 합친 것, 아니면 null. 감사를 건너뛸지와 시작할 때 합칠지를 이 한 곳이 정한다 — 못 합치면 처음부터 AI 감사를 거치는 지금 길.
 * judged(2.269.0): 이 본문에 위험한 일이 없다고 AI가 답했나. 답을 모르면 짧은 길이 아니다.
 */
export function goesShort(issue, e, judged = false) {
  const p = judged === true && shortOn(e) && !selfWritten(issue) ? C.parsePlan(issue?.body) : null;
  return p?.ok && !C.shortBlocked(p.plan) ? joinBody(issue.body, { short: true }) : null;
}
/** 시작할 때: 지금 본문이 위험한 일이 아니라는 답을 이미 받았나. 감사 댓글(깃허브 액션 봇만)의 짧은 길 표시와 지문이 같거나, 짧은 길로 시작한 적 있는 그대로의 본문(state.shortHash). */
export function judgedShort(comments, plan, state = null) {
  const hash = planHash(plan);
  return state?.shortHash === hash || previousReviews(comments, hash).some((r) => r.short && r.hash === hash);
}

export const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "summary", "findings"],
  properties: {
    verdict: { type: "string", enum: ["OK", "REVISE"] },
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["step", "severity", "body"],
        properties: { step: { type: ["integer", "null"] }, severity: { type: "string", enum: C.LEVELS }, body: { type: "string" } },
      },
    },
  },
};

/**
 * 2.200.0 [토큰]: 두 번째 라운드부터는 고친 곳부터 본다. 12-20~23 퀀트 계획 18번의 2·3라운드 감사가 1라운드와 똑같이 들었다($1.4~1.5) —
 * 이미 확인한 파일·함수 이름을 처음부터 다시 확인했다. 새 문제를 찾는 눈은 좁히지 않는다: 2라운드 이후의 큰 지적은 대부분 고치며 새로 쓴 규칙에서 나왔다(#679·#693·#710).
 * 앞 감사가 실패(ERROR)했거나 자동 검사뿐이면 아무도 계획을 보지 않은 것이라 붙이지 않는다(auditedBefore).
 */
export const AUDIT_AGAIN = "- **다시 보는 라운드(2.200.0)**: 앞 라운드가 이 계획을 이미 통째로 확인했다. ① 지난 지적이 제대로 반영됐는지 ② 반영하며 새로 쓰거나 바꾼 규칙·완료 기준·숫자가 서로, 그리고 실제 코드와 맞는지(새 구멍은 대부분 여기서 나온다)를 먼저 깊게 본다. 바뀌지 않은 스텝의 파일·함수·줄 번호가 실제로 있는지는 다시 확인하지 않는다. 다만 읽다가 큰 문제(high·medium)를 찾으면 바뀌지 않은 곳이라도 적는다.";
/**
 * 2.200.0 [토큰]: 세 번째 라운드인데 두 번째에 큰(high) 지적이 없었으면 바뀐 곳과 그 영향만 본다. 라운드는 없애지 않는다 —
 * 퀀트에서 그런 세 번째 감사 5번 중 2번은 새로 쓴 글에서 중간 지적이 나왔다(#679·#710). 어디가 바뀌었는지 모르거나, 스텝을 빼거나 순서를 바꿨거나(moved), 목표·맥락 같은 맨 위 칸을 바꿨거나(top),
 * 앞 두 라운드 중 하나라도 실패·자동 검사뿐이면(twice 없음) AUDIT_AGAIN만 쓴다.
 */
export const AUDIT_CHANGED = "- **바뀐 곳만 보는 라운드(2.200.0)**: 앞의 두 라운드가 계획을 통째로 봤고 지난 라운드에 큰(high) 문제가 없었다. 위 '지난 감사 뒤 바뀐 곳'의 스텝과 그 영향 — 바뀐 스텝을 기다리는(needs) 스텝, 같은 파일·이름·숫자·규칙을 쓰는 스텝, 바뀐 글이 말하는 코드·테스트 — 만 본다. 그 안에서는 새로 쓴 문장을 하나씩 실제 코드와 맞춰 보고 medium까지 빠짐없이 적는다. 그 밖의 스텝은 다시 열어 확인하지 않는다.";
const auditedBefore = (p) => Boolean(p) && ["OK", "REVISE"].includes(p.verdict) && p.reviewer !== "mechanical";

/** 2.200.0: 스텝마다의 지문("글 지문.needs 지문", 번호는 뺌 — 앞 스텝을 빼면 번호와 needs만 밀림)과 맨 위 칸 지문. 감사 댓글 표식에 남겨 다음 라운드가 바뀐 곳을 안다. */
export function planParts(plan) {
  const h = (x) => crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 10);
  const { steps, ...top } = plan;
  return { top: h(top), steps: steps.map(({ id: _id, needs, ...s }) => `${h(s)}.${h(needs ?? null)}`) };
}
/** 지난 감사 뒤 바뀐 곳. moved = 스텝을 뺐거나 순서를 바꿈. 지난 지문이 없거나 깨졌으면 null(모름). @returns {null | {top: boolean, steps: number[], same: number[], moved: boolean}} */
export function changedParts(plan, parts) {
  if (!parts || typeof parts.top !== "string" || !Array.isArray(parts.steps) || !parts.steps.length || !parts.steps.every((x) => typeof x === "string")) return null;
  const now = planParts(plan), had = new Set(parts.steps);
  const steps = [], same = [];
  plan.steps.forEach((s, i) => (had.has(now.steps[i]) ? same : steps).push(s.id));
  // 자리로 본다: 스텝을 빼고 다른 스텝을 넣어 수가 같아져도, 남은 스텝의 자리가 밀렸으면 잡힌다(#918 검수 지적). needs만 바뀐 것은 같은 스텝.
  const text = (x) => x.split(".")[0], at = now.steps.map(text), keep = new Set(at);
  const moved = at.length < parts.steps.length || parts.steps.map(text).some((x, i) => keep.has(x) && at[i] !== x);
  return { top: now.top !== parts.top, steps, same, moved };
}
const changedText = (c) => `## 지난 감사 뒤 바뀐 곳 (엔진이 글자로 비교)\n바뀌거나 새로 생긴 스텝: ${c.steps.join(", ") || "없음"}${c.top ? " · 맨 위 칸(goal·context 등)도 바뀜" : ""}${c.moved ? " · 스텝을 빼거나 순서를 바꿈(남은 스텝이 빠진 일을 기대하지 않는지 볼 것)" : ""}\n그대로인 스텝: ${c.same.join(", ") || "없음"}`;

/** 2.245.0: 자동 모드가 쓴 계획의 감사는 로드맵 일인지도 답한다(in_roadmap). Codex는 답 양식이 정해져 있어 양식에 칸을 더한다. */
export const reviewSchema = (own) => own ? { ...REVIEW_SCHEMA, required: [...REVIEW_SCHEMA.required, "in_roadmap"], properties: { ...REVIEW_SCHEMA.properties, in_roadmap: { type: "boolean" } } } : REVIEW_SCHEMA;

/** @param roadmap 자동 모드가 쓴 계획이면 {phases, phase}(work-source), 시킨 계획이면 null */
export function reviewPrompt({ plan, round, previous, reviewer, base = null, roadmap = null, asked = false, fix = "" }) {
  const again = auditedBefore(previous), changed = again ? changedParts(plan, previous.parts) : null;
  return [
    "너는 이 저장소의 계획 감사자다. PM(Claude)이 쓴 오케스트레이터 계획을, 구현에 들어가기 전에 감사한다. 저장소 코드는 바꾸지 않는다 (결과 파일 외에는 아무것도 쓰지 않는다).",
    `라운드 ${round}/${MAX_ROUNDS}.`,
    "## 계획 (JSON)",
    "```json\n" + JSON.stringify(plan, (_k, v) => (v === null ? undefined : v), 2) + "\n```",
    previous ? `## 이전 라운드 지적 (PM이 반영했는지 확인)\n${previous.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.step ? `Step ${f.step}: ` : ""}${f.body}`).join("\n") || "(없음)"}` : "",
    previous?.notes ? `## PM이 지난 지적을 반영한 기록 (PM의 말일 뿐이니 계획 본문으로 확인한다)\n${previous.notes.slice(0, 6500)}` : "",
    changed ? changedText(changed) : "",
    !again ? "" : changed && !changed.moved && !changed.top && previous.twice && round >= MAX_ROUNDS && previous.verdict === "REVISE" && !previous.findings.some((f) => f.severity === "high") ? AUDIT_CHANGED : AUDIT_AGAIN,
    baseNote(base),
    "## 감사 기준",
    ...C.PLAN_AUDIT_CRITERIA,   // 2.91.0: 계획 쓰기·고치기와 같은 목록(core.mjs)
    asked ? "- 시킨 일의 계획은 스텝 하나가 기본이다(스텝마다 새 AI가 처음부터 다시 읽는다). 데이터·화면·문서가 한 스텝에 같이 있는 것만으로는 지적하지 않는다. 한 번에 끝내기 어려울 만큼 크거나 관련 없는 일이 섞였을 때만 지적한다." : "",
    "- 취향·문체만으로 REVISE 하지 않는다. high/medium 지적이 하나라도 있으면 REVISE, 아니면 OK.",
    roadmap ? roadmapCheck(roadmap.phases, roadmap.phase) : "",
    reviewer === "claude" ? bashRule(PLAN_BASH) : "",   // 2.210.0: Codex는 권한 방식이 달라 받지 않는다
    reviewer === "claude"
      ? "## 결과 (반드시 작성)\n`.orch/PLAN_REVIEW.json`에 아래 형식의 JSON만 쓴다."
      : "## 결과\n최종 응답은 아래 형식의 JSON 하나만 출력한다.",
    `{"verdict":"OK"|"REVISE",${roadmap ? '"in_roadmap":true|false,' : ""}"summary":"판정 근거 2~4줄","findings":[{"step":1,"severity":"high"|"medium"|"low","body":"무엇이 왜 문제이고 어떻게 고치면 되는지"}]}`,
    reviewer === "claude" ? fix : "",
  ].filter(Boolean).join("\n\n");
}

/** Validate reviewer output. Returns null when unusable (→ fallback / ERROR). */
export function parseReview(text) {
  if (!text) return null;
  const j = C.parseAiJson(text);   // 2.147.1: 다듬기는 core.mjs 한 곳
  if (!j || !["OK", "REVISE"].includes(j.verdict)) return null;
  const findings = (Array.isArray(j.findings) ? j.findings : []).slice(0, 20).map((f) => ({
    step: Number.isInteger(f?.step) ? f.step : null,
    severity: C.LEVELS.includes(f?.severity) ? f.severity : "low",
    body: String(f?.body ?? "").slice(0, 1500),
  })).filter((f) => f.body);
  if (j.verdict === "REVISE" && !findings.some((f) => f.severity !== "low")) return null; // REVISE must say what blocks
  return { verdict: j.verdict, summary: String(j.summary ?? "").slice(0, 2000), findings, ...(typeof j.in_roadmap === "boolean" ? { inRoadmap: j.in_roadmap } : {}) };
}

/** 2.143.0: 시안 계획은 AI 감사 없이 자동 검사만. */
export const SHORT_SUMMARY = "짧은 길(`ORCH_SHORT`)로 만들 계획이라 AI 감사는 하지 않습니다. 부탁과 결과가 맞는지는 만든 뒤 독립 검수가 하나씩 맞춰 봅니다.";
export const MECHANICAL_SUMMARY = "화면 시안 계획이라 AI 감사 없이 자동 검사(한 단계·화면 파일만·실행 가능한 명령)만 했습니다.";
/** 감사하는 저장소의 docs/impact-map.json(작업 폴더 = main, 미리 쓴 계획이면 앞 계획의 갈래) — 2.160.0: 읽기는 tool-guide 한 곳. */
export { readImpactMap };

export function reviewComment({ round, hash, reviewer, review, runUrl, note = "", auto = false, cap = MAX_ROUNDS, parts = null, cancelled = false, changed = null }) {
  if (changed) return [   // 2.266.0 판정하지 않은 라운드: 본문이 다른 계획이 됐는지, 읽을 수 없게 됐는지(changed.error), 취소됐는지 사실대로 적는다
    writeMarker("plan-review", { round, hash, verdict: "ERROR", reviewer, findings: [], changed: true }),
    `### 계획 감사 · ${changed.error ? "⚠️ 계획을 읽을 수 없음" : cancelled ? "판정하지 않음" : "🔁 본문이 바뀌어 다시 감사"}`,
    `\n자동 검사만 하고 넘기려던 사이 계획 본문이 ${changed.error ? `읽을 수 없게 바뀌었습니다: ${changed.error}` : "바뀌어 판정하지 않았습니다."}`,
    cancelled ? "그사이 취소됐거나 닫힌 계획이라 이어 가지 않습니다. 다시 하려면 (닫혔으면 다시 열고) `orch:go`를 붙여 주세요."
      : changed.error ? "본문을 고치면 처음부터 감사합니다(이번 것은 감사 횟수에 넣지 않습니다)." : "바뀐 본문을 처음부터 감사합니다(이번 것은 감사 횟수에 넣지 않습니다).",
    `\n[실행 로그](${runUrl})`,
  ].join("\n");
  const who = reviewer === "codex" ? "Codex" : reviewer === "mechanical" ? `자동 검사 (${review?.summary === SHORT_SUMMARY ? "짧은 길" : "화면 시안"})` : "Claude Opus (Codex 대신)";
  const v = review?.verdict, short = review?.summary === SHORT_SUMMARY;
  const head = v === "OK" ? "✅ OK — 승인(`orch:go`) 가능" : v === "REVISE" ? "✏️ 수정 필요" : "⚠️ 감사 실패";
  const marker = writeMarker("plan-review", { round, hash, verdict: v ?? "ERROR", reviewer, findings: review?.findings ?? [], ...(typeof review?.inRoadmap === "boolean" ? { inRoadmap: review.inRoadmap } : {}), ...(parts ? { parts } : {}), ...(short ? { short } : {}) });
  const outside = auto && review?.inRoadmap === false;
  const list = (review?.findings ?? []).map((f, i) => `${i + 1}. **${f.severity}**${f.step ? ` · Step ${f.step}` : ""} — ${f.body}`);
  return [
    marker,
    `### 계획 감사 ${round}/${MAX_ROUNDS} · ${who}: ${head}`,
    "",
    review?.summary || (review ? "" : `결과를 읽지 못했습니다.${note ? ` (${note})` : ""}`),
    list.length ? `\n${list.join("\n")}` : "",
    "",
    outside ? "_🤖 자동 모드: 로드맵에 남은 단계의 일이 아니라고 봐 시작하지 않고 아이디어함으로 옮깁니다._" : "",
    cancelled ? "_감사하는 사이 취소됐거나 닫힌 계획이라 이어 가지 않습니다. 다시 하려면 (닫혔으면 다시 열고) `orch:go`를 붙여 주세요._"
      : v === "REVISE" && !outside ? (round < cap ? "_PM이 계획 본문을 고치면 다음 라운드 감사가 자동으로 시작됩니다._" : `_마지막 라운드입니다${cap < MAX_ROUNDS ? " (작은 계획이라 감사 1회)" : ""}. PM이 반영 여부를 정리해 사용자에게 보고합니다._`) : "",
    auto && v === "OK" && !outside ? "_🤖 자동 모드: 바로 시작합니다(`orch:go`)._" : "",
    auto && v === "REVISE" && !outside ? (round < cap ? "_🤖 자동 모드: PM(Claude)이 지적을 반영해 계획을 고칩니다._" : "_🤖 자동 모드: PM(Claude)이 남은 지적을 반영한 뒤 바로 시작합니다._") : "",
    `[실행 로그](${runUrl})`,
  ].filter((x) => x !== "").join("\n");
}

/**
 * Auto mode (ORCH_AUTO on): what happens after a round without a person.
 *   OK                      → "go"     (add orch:go as the owner → the engine starts)
 *   REVISE, round < MAX     → "revise" (plan-revise: Claude applies the findings, the edit opens the next round)
 *   REVISE, last round      → "revise" + final (Claude applies the findings, then orch:go without another round)
 *   no usable verdict / OFF → "none"
 *   로드맵 일이 아니라고 봄(2.245.0) → 판정과 상관없이 "go": 시작 단계(work-source.startPlan)가 시작하지 않고 아이디어함으로 옮긴다
 */
export function autoNext({ review, round, auto, plan = null }) {
  if (!auto || !review) return { next: "none", final: false };
  if (review.verdict === "OK" || review.inRoadmap === false) return { next: "go", final: false };
  return { next: "revise", final: round >= (plan ? capAfter(plan, review) : MAX_ROUNDS) };
}

// ---------------------------------------------------------------- CLI (GitHub Actions)

const env = process.env;
const setOutput = outputWriter("plan-review");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

const JUDGE_IN = "short-judge.md", JUDGE_OUT = "short-judge.json", inTemp = (f) => path.join(env.RUNNER_TEMP ?? ".", f);
/** 2.269.0: 짧은 길 후보(스위치, 시킨 일, 코드로 아는 이유 없음, 이번에 감사할 차례)만 위험한 일인지 묻는다. 큰 모델이 꺼져 있으면 묻지 않는다(작은 모델은 심은 위험 14개 중 3개를 놓침). */
async function judge() {
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY), n = Number(env.ISSUE), issue = await gh.get(`/issues/${n}`), comments = await gh.all(`/issues/${n}/comments?per_page=100`);
  const d = decide({ issue, comments, env, hasCodexKey: C.hasCodexKey(env), judged: true }), m = modelFor("plan-audit", env);
  const ask = !d.skip && d.reviewer === "mechanical" && d.plan.kind !== "mockup" && C.readSwitches(env).opus;
  if (ask) fs.writeFileSync(inTemp(JUDGE_IN), judgePrompt(d.plan));
  setOutput("judge", ask ? "true" : "false"); setOutput("args", ask ? m.args : ""); setOutput("hash", ask ? d.hash : "");
}
/** 물은 답. 묻지 않았으면 null, 답을 못 읽었거나 그사이 본문이 바뀌었으면 { ok: false }. */
function judgeAnswer(issue) {
  if (env.JUDGE !== "true") return null;
  let text = ""; try { text = fs.readFileSync(inTemp(JUDGE_OUT), "utf8"); } catch { /* 없음 */ }
  const risky = parseJudge(text), p = C.parsePlan(issue.body);
  if (!risky || !p.ok || planHash(p.plan) !== env.JUDGE_HASH) return { ok: false, why: "위험한 일인지 가르지 못함" };
  return { ok: !risky.length, why: risky.slice(0, 3).join(" / ") };
}

async function prepare() {
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
  const n = Number(env.ISSUE);
  const issue = await gh.get(`/issues/${n}`);
  const comments = await gh.all(`/issues/${n}/comments?per_page=100`);
  const memo = C.codexLimitMemo(await gh.get(`/labels/${encodeURIComponent(C.CODEX_LIMIT_LABEL)}`, { allow404: true }).catch(() => null));
  const ans = judgeAnswer(issue);
  if (ans) { console.log(`[plan-review] 짧은 길 판단 #${n}: ${ans.ok ? "위험한 일 없음" : ans.why}`); setOutput("not_short", ans.ok ? "" : ans.why); }
  const d = decide({ issue, comments, env, hasCodexKey: C.hasCodexKey(env), codexLimitedUntil: memo, judged: ans?.ok === true });
  if (d.skip) { console.log(`[plan-review] skip #${n}: ${d.reason}`); setOutput("skip", "true"); setOutput("reason", d.reason); return; }
  if (d.reviewer === "mechanical") {
    for (const [k, v] of Object.entries({ skip: "false", round: d.round, reviewer: d.reviewer, hash: d.hash, prompt: "" })) setOutput(k, v);
    return;
  }
  const base = await planBase(gh, issue, d.plan);   // 2.221.0: 미리 쓴 계획이면 앞 계획의 결과가 든 갈래를 보고 감사한다
  setOutput("base_ref", base?.ref ?? "");
  const own = selfWritten(issue), phases = own ? await readPhases(gh, base?.ref ?? "main") : null;
  if (own && !phases) throw new Error(`#${n}: docs/roadmap.json을 읽지 못해 로드맵 일인지 감사할 수 없음 — 순찰이 다시 부름`);
  const roadmap = own ? { phases, phase: C.boardFields(issue.body).phase } : null;
  const asked = !!askedBy(issue);   // 2.250.0
  // 2.252.0: 자동 모드에서 Claude가 감사하면 이어서 고치기까지 한다. Codex 감사(읽기만 함)와 자동 모드가 꺼진 저장소는 예전처럼.
  const fixes = C.readSwitches(env).auto && auditFixOn(env);
  const prompt = reviewPrompt({ plan: d.plan, round: d.round, previous: d.previous, reviewer: d.reviewer, base, roadmap, asked });
  const claudePrompt = reviewPrompt({ plan: d.plan, round: d.round, previous: d.previous, reviewer: "claude", base, roadmap, asked, fix: fixes ? auditFixText({ ...d.plan, ...C.boardFields(issue.body) }, asked) : "" });
  if (fixes) rememberPlain(C.boardFields(issue.body).plain);
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-review-prompt.md"), prompt);
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-review-schema.json"), JSON.stringify(reviewSchema(own)));
  for (const [k, v] of Object.entries({ skip: "false", round: d.round, reviewer: d.reviewer, hash: d.hash, prompt: claudePrompt })) setOutput(k, v);
  // 2.253.0: 첫 감사와 나란히 첫 스텝의 초안을 쓰게 할까(워크플로가 claude-work를 스텝 draft로 부름). 확인하지 못하면 쓰지 않는다.
  if (!draftOn(env)) return;
  const running = await gh.get(`/issues?labels=${encodeURIComponent(C.LABELS.run)}&state=open&per_page=5`).then((l) => l.filter((i) => i.number !== n && ["running", "blocked", "waiting"].includes(C.runState(i))).length, () => null);   // 사람 판단을 기다리는(parked) 계획은 차례를 막지 않음
  const why = draftWhyNot({ on: true, auto: C.readSwitches(env).auto, issue, round: d.round, running, e: env });
  console.log(`[plan-review] draft #${n}: ${why ?? "씀"}`);
  setOutput("draft", why ? "false" : "true");
}

/** Cheap pre-check in its own job (no orch-usage slot): engine state edits and unchanged plans never queue a review. */
async function gate() {
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
  const n = Number(env.ISSUE);
  const issue = await gh.get(`/issues/${n}`);
  const comments = await gh.all(`/issues/${n}/comments?per_page=100`);
  const d = decide({ issue, comments, env, hasCodexKey: C.hasCodexKey(env) });
  console.log(`[plan-review] gate #${n}: ${d.skip ? `skip — ${d.reason}` : `round ${d.round}`}`);
  setOutput("run", d.skip ? "false" : "true");
}

async function publish() {
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  const claude = parseReview(read(".orch/PLAN_REVIEW.json"));
  const codex = parseReview(read(path.join(env.RUNNER_TEMP ?? ".", "codex-plan-review.json")));
  const usedClaude = env.CLAUDE_RAN === "true";
  const mechanical = env.REVIEWER === "mechanical";   // 2.143.0 화면 시안
  let review = mechanical ? { verdict: "OK", summary: MECHANICAL_SUMMARY, findings: [] } : usedClaude ? claude : codex;
  const reviewer = mechanical ? "mechanical" : usedClaude ? "claude" : "codex";
  const auto = C.readSwitches(env).auto;
  // 결정적 검사(실행 불가 명령)는 감사자 판단과 상관없이 지적으로 붙이고 REVISE로 만든다.
  let plan = null, cancelled = false, linted = false, changed = null, note = env.NOTE ?? "";
  if (review) {
    const issue = await gh.get(`/issues/${env.ISSUE}`);
    if (selfWritten(issue) && !mechanical && typeof review.inRoadmap !== "boolean") { review = null; note = "로드맵 일인지(in_roadmap) 답하지 않음"; }
    if (review && !selfWritten(issue)) delete review.inRoadmap;   // 시킨 계획에는 묻지 않는다 — 답이 섞여 와도 판정(수정 필요)을 건너뛰지 않게
  }
  if (review) {
    const issue = await gh.get(`/issues/${env.ISSUE}`);
    cancelled = C.isCalledOff(issue);   // 2.238.0: 감사하는 사이 취소됨(라벨만 붙고 아직 상태를 못 적은 때도) — 감사 글만 남기고 시작·수정으로 잇지 않는다
    const parsed = C.parsePlan(issue.body);
    plan = parsed.ok ? parsed.plan : null;
    const lint = plan ? C.lintPlan(plan, readImpactMap()) : [];
    linted = lint.length > 0;
    // 2.263.0 짧은 길: 지적을 적어만 두고 바로 시작한다. AI 없이 감사한 것이 시안인지 짧은 길인지는 감사할 때의 그 본문으로만 가른다 — 감사하는 사이 보통 계획으로 바뀌거나 깨졌으면 판정하지 않고(2.266.0 changed), 바뀐 본문이 시안이면 예전처럼 시안으로 판정한다(지적이 있으면 수정 필요).
    const short = mechanical && !!plan && !plan.kind && planHash(plan) === env.HASH;
    if (short) review.summary = SHORT_SUMMARY;
    // 2.266.0: AI 없이 넘기려던 사이 보통 계획으로 바뀌거나 본문이 깨졌으면 판정하지 않는다 — 본문을 고친 이벤트가 새 본문을 처음부터 다시 감사한다(짧은 길에서 위험한 일로 바뀐 계획이 감사 없이 시작되지 않게).
    if (mechanical && !plan?.kind && !short) { review = null; changed = { error: parsed.ok ? "" : C.oneLine(parsed.error, 300) }; }
    if (review && lint.length) { review.findings = [...review.findings, ...lint]; if (!short) review.verdict = "REVISE"; }
  }
  const parts = plan && planHash(plan) === env.HASH ? planParts(plan) : null;   // 2.200.0: 감사하는 사이 본문이 바뀌었으면 남기지 않음(모름)
  const cap = review && plan ? roundCap(plan, review.findings, review.verdict) : MAX_ROUNDS;
  const body = reviewComment({ round: Number(env.ROUND), hash: env.HASH, reviewer, review, runUrl: env.RUN_URL, note, auto: auto && !cancelled, cap, parts, cancelled, changed });
  // 2.269.0: 짧은 길 후보였는데 위험한 일이라 보통 길로 가면 까닭을 한 줄로 남긴다(계획에서 따온 말이라 표시 글자는 뺀다)
  const notShort = !mechanical && env.NOT_SHORT ? `\n\nℹ️ 짧은 길로 만들지 않고 감사합니다: ${C.oneLine(env.NOT_SHORT.replace(/[<>`@]/g, ""), 400)}` : "";
  await gh.post(`/issues/${env.ISSUE}/comments`, { body: body + notShort });
  const nx = autoNext({ review, round: Number(env.ROUND), auto: auto && !cancelled, plan });
  // 2.252.0: 감사한 AI가 고친 것이 있으면 이 잡이 바로 넣는다(plan-revise.mjs publish). AI가 못 본 자동 검사 지적이 붙었거나 그사이 본문이 바뀌었으면 따로 고친다.
  const here = nx.next === "revise" && usedClaude && auditFixOn(env) && !linted && !!plan && planHash(plan) === env.HASH && auditFixReady(read);
  setOutput("next", here ? "fix" : nx.next);
  setOutput("final", nx.final ? "true" : "false");
  console.log(`[plan-review] #${env.ISSUE} round ${env.ROUND} ${reviewer} ${review?.verdict ?? "ERROR"}`);
}

/** 자동 모드 시작(워크플로의 Auto start). BOT_PAT = 소유자. */
async function start() {
  const gh = client(env.BOT_PAT, env.GITHUB_REPOSITORY), n = Number(env.ISSUE);
  const issue = await gh.get(`/issues/${n}`);
  const last = previousReviews(await gh.all(`/issues/${n}/comments?per_page=100`)).at(-1) ?? null;
  console.log(`[plan-review] #${n}: ${await startPlan(gh, issue, last)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { gate, judge, prepare, publish, start }[process.argv[2]];
  if (!cmd) { console.error("usage: plan-review.mjs gate|judge|prepare|publish|start"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
