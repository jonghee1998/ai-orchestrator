// claudex 루프 (PM 계획 감사): PM(Claude)이 쓴 계획 Issue를 Codex가 감사하고, PM이 고치면 다시 감사한다. 최대 3라운드.
// Codex를 쓸 수 없으면(OFF·한도·로그인 없음) Claude(models.mjs plan-audit)가 대신 감사한다(2.20.0: 쓰이지 않던 planner·architect 보조 에이전트 안내 제거).
// 사람이 orch:go를 붙이기 전 단계에서만 동작하고, 계획 본문이 바뀌었을 때만 새 라운드를 연다.
//   node plan-review.mjs gate      → output: run (true|false) — 별도 잡, orch-usage 자리를 차지하지 않음
//   node plan-review.mjs prepare   → outputs: skip, reason, round, reviewer(codex|claude), hash, prompt (+ $RUNNER_TEMP/plan-review-prompt.md)
//   node plan-review.mjs publish   → 감사 결과 댓글 1개 (작성자 github-actions[bot])
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { client } from "./github.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";

export const MAX_ROUNDS = 3;
const MARK_RE = /<!-- orch-plan-review:v1 ([\s\S]*?) -->/;
const ACTIONS_BOT_ID = 41898282;
const STOP_LABELS = ["orch:go", "orch:run", "orch:done", "orch:blocked", "orch:cancel"];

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

export const planHash = (plan) => crypto.createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 16);

/** Earlier rounds, oldest first. Only comments by the Actions bot count (a person cannot forge a round). */
export function previousReviews(comments) {
  const out = [];
  for (const c of comments ?? []) {
    if (c?.user?.id !== ACTIONS_BOT_ID || c?.user?.type !== "Bot") continue;
    const m = MARK_RE.exec(c.body ?? "");
    if (!m) continue;
    try {
      const j = JSON.parse(m[1]);
      if (Number.isInteger(j.round) && typeof j.hash === "string") out.push({ round: j.round, hash: j.hash, verdict: j.verdict, reviewer: j.reviewer, findings: Array.isArray(j.findings) ? j.findings : [] });
    } catch { /* ignore */ }
  }
  return out.sort((a, b) => a.round - b.round);
}

/**
 * Decide whether to run a review round now.
 * @returns {{skip:true, reason:string} | {skip:false, round:number, reviewer:"codex"|"claude", hash:string, plan:object, previous:object|null}}
 */
export function decide({ issue, comments, env, hasCodexKey, codexLimitedUntil = null, nowMs = Date.now() }) {
  const labels = (issue.labels ?? []).map((l) => (typeof l === "string" ? l : l.name));
  const stop = labels.find((l) => STOP_LABELS.includes(l));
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
  const prev = previousReviews(comments);
  if (prev.at(-1)?.hash === hash) return { skip: true, reason: "이 계획은 이미 감사함 (본문 변경 없음)" };
  if (prev.length >= MAX_ROUNDS) return { skip: true, reason: `감사 ${MAX_ROUNDS}라운드를 모두 사용함` };
  if (prev.length && prev.length >= roundCap(parsed.plan, prev.at(-1).findings, prev.at(-1).verdict)) return { skip: true, reason: "작은 계획(스텝 2개 이하, 큰 지적 없음)이라 감사는 1회만" };
  const sw = C.readSwitches(env);
  if (sw.paused) return { skip: true, reason: "전체 일시정지 중" };
  if (sw.lock) return { skip: true, reason: sw.lock };   // 2.103.0 주간 사용량 잠금
  // 2.143.0 화면 시안: AI 감사 없이 자동 검사(lintPlan: 한 단계·화면 파일만)로만 판정한다 — 사진까지 빨리 가게.
  if (parsed.plan.kind === "mockup") return { skip: false, round: prev.length + 1, reviewer: "mechanical", hash, plan: parsed.plan, previous: prev.at(-1) ?? null };
  // 2.36.0: 저장소 Codex 한도 메모가 아직 유효하면 Codex를 시도하지 않고 바로 Claude가 감사한다.
  const codexOk = sw.codex && hasCodexKey && !C.codexLimited({ codexLimitedUntil }, nowMs);
  const reviewer = codexOk ? "codex" : sw.opus ? "claude" : null;
  if (!reviewer) return { skip: true, reason: "감사할 모델이 없음 (Codex·Opus 모두 사용 불가)" };
  return { skip: false, round: prev.length + 1, reviewer, hash, plan: parsed.plan, previous: prev.at(-1) ?? null };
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
        properties: { step: { type: ["integer", "null"] }, severity: { type: "string", enum: ["high", "medium", "low"] }, body: { type: "string" } },
      },
    },
  },
};

export function reviewPrompt({ plan, round, previous, reviewer }) {
  return [
    "너는 이 저장소의 계획 감사자다. PM(Claude)이 쓴 오케스트레이터 계획을, 구현에 들어가기 전에 감사한다. 저장소 코드는 바꾸지 않는다 (결과 파일 외에는 아무것도 쓰지 않는다).",
    `라운드 ${round}/${MAX_ROUNDS}.`,
    "## 계획 (JSON)",
    "```json\n" + JSON.stringify(plan, (_k, v) => (v === null ? undefined : v), 2) + "\n```",
    previous ? `## 이전 라운드 지적 (PM이 반영했는지 확인)\n${previous.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.step ? `Step ${f.step}: ` : ""}${f.body}`).join("\n") || "(없음)"}` : "",
    "## 감사 기준",
    ...C.PLAN_AUDIT_CRITERIA,   // 2.91.0: 계획 쓰기·고치기와 같은 목록(core.mjs)
    "- 취향·문체만으로 REVISE 하지 않는다. high/medium 지적이 하나라도 있으면 REVISE, 아니면 OK.",
    reviewer === "claude"
      ? "## 결과 (반드시 작성)\n`.orch/PLAN_REVIEW.json`에 아래 형식의 JSON만 쓴다."
      : "## 결과\n최종 응답은 아래 형식의 JSON 하나만 출력한다.",
    '{"verdict":"OK"|"REVISE","summary":"판정 근거 2~4줄","findings":[{"step":1,"severity":"high"|"medium"|"low","body":"무엇이 왜 문제이고 어떻게 고치면 되는지"}]}',
  ].filter(Boolean).join("\n\n");
}

/** Validate reviewer output. Returns null when unusable (→ fallback / ERROR). */
export function parseReview(text) {
  if (!text) return null;
  const raw = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  let j;
  try { j = JSON.parse(raw); } catch { return null; }
  if (!j || !["OK", "REVISE"].includes(j.verdict)) return null;
  const findings = (Array.isArray(j.findings) ? j.findings : []).slice(0, 20).map((f) => ({
    step: Number.isInteger(f?.step) ? f.step : null,
    severity: ["high", "medium", "low"].includes(f?.severity) ? f.severity : "low",
    body: String(f?.body ?? "").slice(0, 1500),
  })).filter((f) => f.body);
  if (j.verdict === "REVISE" && !findings.some((f) => f.severity !== "low")) return null; // REVISE must say what blocks
  return { verdict: j.verdict, summary: String(j.summary ?? "").slice(0, 2000), findings };
}

/** 2.143.0: 시안 계획은 AI 감사 없이 자동 검사만. */
export const MECHANICAL_SUMMARY = "화면 시안 계획이라 AI 감사 없이 자동 검사(한 단계·화면 파일만·실행 가능한 명령)만 했습니다.";
/** 감사하는 저장소의 docs/impact-map.json(작업 폴더 = main 체크아웃). 없거나 못 읽으면 {}. */
export function readImpactMap(dir = ".") {
  try { return JSON.parse(fs.readFileSync(path.join(dir, "docs/impact-map.json"), "utf8")) ?? {}; } catch { return {}; }
}

export function reviewComment({ round, hash, reviewer, review, runUrl, note = "", auto = false, cap = MAX_ROUNDS }) {
  const who = reviewer === "codex" ? "Codex" : reviewer === "mechanical" ? "자동 검사 (화면 시안)" : "Claude Opus (Codex 대신)";
  const v = review?.verdict;
  const head = v === "OK" ? "✅ OK — 승인(`orch:go`) 가능" : v === "REVISE" ? "✏️ 수정 필요" : "⚠️ 감사 실패";
  const marker = `<!-- orch-plan-review:v1 ${JSON.stringify({ round, hash, verdict: v ?? "ERROR", reviewer, findings: review?.findings ?? [] }).replace(/-->/g, "--\\u003e")} -->`;
  const list = (review?.findings ?? []).map((f, i) => `${i + 1}. **${f.severity}**${f.step ? ` · Step ${f.step}` : ""} — ${f.body}`);
  return [
    marker,
    `### 계획 감사 ${round}/${MAX_ROUNDS} · ${who}: ${head}`,
    "",
    review?.summary || (review ? "" : `결과를 읽지 못했습니다.${note ? ` (${note})` : ""}`),
    list.length ? `\n${list.join("\n")}` : "",
    "",
    v === "REVISE" ? (round < cap ? "_PM이 계획 본문을 고치면 다음 라운드 감사가 자동으로 시작됩니다._" : `_마지막 라운드입니다${cap < MAX_ROUNDS ? " (작은 계획이라 감사 1회)" : ""}. PM이 반영 여부를 정리해 사용자에게 보고합니다._`) : "",
    auto && v === "OK" ? "_🤖 자동 모드: 바로 시작합니다(`orch:go`)._" : "",
    auto && v === "REVISE" ? (round < cap ? "_🤖 자동 모드: PM(Claude)이 지적을 반영해 계획을 고칩니다._" : "_🤖 자동 모드: PM(Claude)이 남은 지적을 반영한 뒤 바로 시작합니다._") : "",
    `[실행 로그](${runUrl})`,
  ].filter((x) => x !== "").join("\n");
}

/**
 * Auto mode (ORCH_AUTO on): what happens after a round without a person.
 *   OK                      → "go"     (add orch:go as the owner → the engine starts)
 *   REVISE, round < MAX     → "revise" (plan-revise: Claude applies the findings, the edit opens the next round)
 *   REVISE, last round      → "revise" + final (Claude applies the findings, then orch:go without another round)
 *   no usable verdict / OFF → "none"
 */
export function autoNext({ review, round, auto, plan = null }) {
  if (!auto || !review) return { next: "none", final: false };
  if (review.verdict === "OK") return { next: "go", final: false };
  return { next: "revise", final: round >= (plan ? roundCap(plan, review.findings, review.verdict) : MAX_ROUNDS) };
}

// ---------------------------------------------------------------- CLI (GitHub Actions)

const env = process.env;
function setOutput(key, value) {
  const v = String(value ?? "");
  if (!env.GITHUB_OUTPUT) return console.log(`[plan-review] ${key}=${v.slice(0, 200)}`);
  const delim = `PR_${crypto.randomBytes(6).toString("hex")}`;
  fs.appendFileSync(env.GITHUB_OUTPUT, `${key}<<${delim}\n${v}\n${delim}\n`);
}

async function prepare() {
  const gh = client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
  const n = Number(env.ISSUE);
  const issue = await gh.get(`/issues/${n}`);
  const comments = await gh.all(`/issues/${n}/comments?per_page=100`);
  const memo = C.codexLimitMemo(await gh.get(`/labels/${encodeURIComponent(C.CODEX_LIMIT_LABEL)}`, { allow404: true }).catch(() => null));
  const d = decide({ issue, comments, env, hasCodexKey: C.hasCodexKey(env), codexLimitedUntil: memo });
  if (d.skip) { console.log(`[plan-review] skip #${n}: ${d.reason}`); setOutput("skip", "true"); setOutput("reason", d.reason); return; }
  if (d.reviewer === "mechanical") {
    for (const [k, v] of Object.entries({ skip: "false", round: d.round, reviewer: d.reviewer, hash: d.hash, prompt: "" })) setOutput(k, v);
    return;
  }
  const prompt = reviewPrompt({ plan: d.plan, round: d.round, previous: d.previous, reviewer: d.reviewer });
  const claudePrompt = reviewPrompt({ plan: d.plan, round: d.round, previous: d.previous, reviewer: "claude" });
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-review-prompt.md"), prompt);
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "plan-review-schema.json"), JSON.stringify(REVIEW_SCHEMA));
  for (const [k, v] of Object.entries({ skip: "false", round: d.round, reviewer: d.reviewer, hash: d.hash, prompt: claudePrompt })) setOutput(k, v);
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
  const review = mechanical ? { verdict: "OK", summary: MECHANICAL_SUMMARY, findings: [] } : usedClaude ? claude : codex;
  const reviewer = mechanical ? "mechanical" : usedClaude ? "claude" : "codex";
  const auto = C.readSwitches(env).auto;
  // 결정적 검사(실행 불가 명령)는 감사자 판단과 상관없이 지적으로 붙이고 REVISE로 만든다.
  let plan = null;
  if (review) {
    const issue = await gh.get(`/issues/${env.ISSUE}`);
    const parsed = C.parsePlan(issue.body);
    plan = parsed.ok ? parsed.plan : null;
    const lint = plan ? C.lintPlan(plan, readImpactMap()) : [];
    if (lint.length) { review.findings = [...review.findings, ...lint]; review.verdict = "REVISE"; }
  }
  const cap = review && plan ? roundCap(plan, review.findings, review.verdict) : MAX_ROUNDS;
  const body = reviewComment({ round: Number(env.ROUND), hash: env.HASH, reviewer, review, runUrl: env.RUN_URL, note: env.NOTE ?? "", auto, cap });
  await gh.post(`/issues/${env.ISSUE}/comments`, { body });
  const nx = autoNext({ review, round: Number(env.ROUND), auto, plan });
  setOutput("next", nx.next);
  setOutput("final", nx.final ? "true" : "false");
  console.log(`[plan-review] #${env.ISSUE} round ${env.ROUND} ${reviewer} ${review?.verdict ?? "ERROR"}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { gate, prepare, publish }[process.argv[2]];
  if (!cmd) { console.error("usage: plan-review.mjs gate|prepare|publish"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
