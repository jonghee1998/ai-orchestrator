// Pending plan Issues for the dashboard. Server-only (node:crypto) — never import from a client component.
// Mirrors the engine: plan validation/normalization = scripts/orch/core.mjs validatePlan,
// hash = scripts/orch/plan-review.mjs planHash, review marker = plan-review.mjs previousReviews.
// plans.test.ts checks both against the .mjs originals; change them together.
import { createHash } from "node:crypto";
import { parseRun, phaseOf, stateForIssue, type BrokenPlan, type PendingPlan } from "./model";
import { workName } from "./workName";

export const MAX_STEPS = 10;
export const DEFAULT_MAX_RETRIES = 3;
const ACTIONS_BOT_ID = 41898282;
/** scripts/orch/reconcile.mjs PLAN_STOP_LABELS와 같게(plans.test.ts가 비교). orch:wait = 앞 계획·알림이 끝나길 기다리는 계획. */
export const PLAN_STOP_LABELS = ["orch:go", "orch:starting", "orch:wait", "orch:run", "orch:done", "orch:blocked", "orch:cancel"];
const PLAN_RE = /```json[^\n]*\n([\s\S]*?)```/;
const MARK_RE = /<!-- orch-plan-review:v1 ([\s\S]*?) -->/;

export interface PlanStep { id: number; title: string; task: string; done_when: string[]; stop_if: string[]; model: string | null; paths?: string[]; needs?: number[] }
export interface Plan { goal: string; context: string; model: string | null; max_retries: number; auto_merge: boolean; try: string; after?: number[]; kind?: string; steps: PlanStep[] }
export type PlanResult = { ok: true; plan: Plan } | { ok: false; error: string };

/* eslint-disable @typescript-eslint/no-explicit-any */
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const isPathStr = (v: unknown): v is string => isStr(v) && v.length <= 200 && !v.trim().startsWith("/") && !/(^|\/)\.\.(\/|$)/.test(v);
const MOCKUP_KIND = "mockup";
const isModel = (v: unknown) => typeof v === "string" && /^[a-z0-9][a-z0-9.\-]{0,63}$/.test(v);

/** Same rules, messages and output (field order included — it feeds the hash) as core.mjs validatePlan. */
export function validatePlan(p: any): PlanResult {
  const err = (error: string): PlanResult => ({ ok: false, error });
  if (!p || typeof p !== "object") return err("계획이 객체가 아닙니다.");
  if (!isStr(p.goal)) return err("goal이 비어 있습니다.");
  if (!Array.isArray(p.steps) || p.steps.length === 0) return err("steps가 비어 있습니다.");
  if (p.steps.length > MAX_STEPS) return err(`steps는 최대 ${MAX_STEPS}개입니다.`);
  for (const [i, s] of (p.steps as any[]).entries()) {
    const at = `steps[${i}]`;
    if (!s || typeof s !== "object") return err(`${at}가 객체가 아닙니다.`);
    if (s.id !== i + 1) return err(`${at}.id는 ${i + 1}이어야 합니다.`);
    if (!isStr(s.title)) return err(`${at}.title이 비어 있습니다.`);
    if (!isStr(s.task)) return err(`${at}.task가 비어 있습니다.`);
    if (!isStrArr(s.done_when) || s.done_when.length === 0) return err(`${at}.done_when이 비어 있습니다.`);
    if (s.stop_if !== undefined && !Array.isArray(s.stop_if)) return err(`${at}.stop_if는 배열이어야 합니다.`);
    if (s.stop_if && !isStrArr(s.stop_if)) return err(`${at}.stop_if에 빈 항목이 있습니다.`);
    if (s.paths !== undefined && !(Array.isArray(s.paths) && s.paths.length > 0 && s.paths.length <= 20 && s.paths.every(isPathStr))) {
      return err(`${at}.paths는 이 스텝이 바꿀 경로(저장소 기준, 예: "src/lib/foo/") 배열입니다. 절대 경로·'..'는 쓸 수 없습니다.`);
    }
    if (s.needs !== undefined && !(Array.isArray(s.needs) && s.needs.length <= MAX_STEPS && s.needs.every((x: unknown) => Number.isInteger(x) && (x as number) >= 1 && (x as number) < s.id))) {
      return err(`${at}.needs는 이 스텝보다 앞선 스텝 id 배열입니다(없으면 바로 앞 스텝 하나).`);
    }
  }
  const maxRetries = p.max_retries ?? DEFAULT_MAX_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3) return err("max_retries는 0~3 정수입니다.");
  if (p.model !== undefined && !isModel(p.model)) return err("model 형식이 올바르지 않습니다.");
  for (const [i, s] of (p.steps as any[]).entries()) {
    if (s.model !== undefined && !isModel(s.model)) return err(`steps[${i}].model 형식이 올바르지 않습니다.`);
  }
  if (p.auto_merge !== undefined && typeof p.auto_merge !== "boolean") return err("auto_merge는 true/false입니다.");
  if (p.join !== undefined && p.join !== null && typeof p.join !== "boolean") return err("join은 true/false입니다.");
  if (p.try !== undefined && !(typeof p.try === "string" && p.try.length <= 2000)) return err("try는 2000자 이내 문자열입니다.");
  if (p.kind !== undefined && p.kind !== MOCKUP_KIND) return err(`kind는 "${MOCKUP_KIND}"(화면 시안)만 쓸 수 있습니다(보통 계획은 kind를 빼세요).`);
  if (p.after !== undefined && !(Array.isArray(p.after) && p.after.length <= 10 && p.after.every((x: unknown) => Number.isInteger(x) && (x as number) > 0))) return err("after는 먼저 끝나야 하는 Issue 번호 배열(최대 10개)입니다.");
  return {
    ok: true,
    plan: {
      goal: p.goal.trim(),
      context: isStr(p.context) ? p.context.trim() : "",
      model: p.model ?? null,
      max_retries: maxRetries,
      auto_merge: p.auto_merge ?? true,
      try: isStr(p.try) ? p.try.trim() : "",
      // 엔진(core.mjs)과 같게: 비어 있으면 키를 넣지 않아 기존 계획 해시를 유지
      ...(Array.isArray(p.after) && p.after.length ? { after: [...new Set(p.after as number[])] } : {}),
      ...(p.kind ? { kind: p.kind as string } : {}),
      steps: (p.steps as any[]).map((s) => ({
        id: s.id,
        title: s.title.trim(),
        task: s.task.trim(),
        done_when: (s.done_when as string[]).map((x) => x.trim()),
        stop_if: ((s.stop_if ?? []) as string[]).map((x) => x.trim()),
        model: s.model ?? null,
        ...(s.paths?.length ? { paths: (s.paths as string[]).map((x) => x.trim()) } : {}),
        ...(s.needs !== undefined ? { needs: [...new Set(s.needs as number[])].sort((a, b) => a - b) } : {}),
      })),
    },
  };
}

/** Same as core.mjs parsePlan: first ```json block of the Issue body. */
export function parsePlan(body: string | null | undefined): PlanResult {
  const m = PLAN_RE.exec(body ?? "");
  if (!m) return { ok: false, error: "본문에 ```json 계획 블록이 없습니다." };
  let raw: unknown;
  try {
    raw = JSON.parse(m[1]);
  } catch (e) {
    return { ok: false, error: `계획 JSON 파싱 실패: ${(e as Error).message}` };
  }
  return validatePlan(raw);
}

/** The raw (un-normalized) plan JSON, for top-level "phase" and "plain"; the engine ignores them, so they stay out of Plan and the hash. */
function rawPlan(body: string | null | undefined): { phase?: unknown; plain?: unknown } {
  try {
    const raw = JSON.parse(PLAN_RE.exec(body ?? "")?.[1] ?? "");
    return raw && typeof raw === "object" ? raw : {};
  } catch { return {}; }
}

/** Same as plan-review.mjs planHash. */
export const planHash = (plan: Plan) => createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 16);

type Label = string | { name?: string };
export interface PlanIssue {
  number: number;
  title?: string;
  body?: string | null;
  html_url?: string;
  state?: string;
  pull_request?: unknown;
  labels?: Label[];
  /** GitHub's comment count; 0 lets us skip the comments request. */
  comments?: unknown;
  user?: { login?: string } | null;
}
export interface PlanComment {
  body?: string | null;
  created_at?: string;
  user?: { id?: number; type?: string } | null;
}

/** Latest review marker posted by the Actions bot (a person cannot forge one). Highest round wins, like previousReviews. */
function latestReview(comments: PlanComment[]) {
  const found: { round: number; hash: string; verdict: "OK" | "REVISE" | "ERROR"; reviewer: string; at: string | null }[] = [];
  for (const c of comments ?? []) {
    if (c?.user?.id !== ACTIONS_BOT_ID || c?.user?.type !== "Bot") continue;
    const m = MARK_RE.exec(c.body ?? "");
    if (!m) continue;
    try {
      const j = JSON.parse(m[1]);
      if (!Number.isInteger(j.round) || typeof j.hash !== "string" || j.changed === true) continue; // changed(엔진 2.266.0): 감사하는 사이 본문이 바뀌어 판정하지 않은 것
      found.push({
        round: j.round,
        hash: j.hash,
        verdict: j.verdict === "OK" || j.verdict === "REVISE" ? j.verdict : "ERROR",
        reviewer: typeof j.reviewer === "string" ? j.reviewer : "",
        at: typeof c.created_at === "string" ? c.created_at : null,
      });
    } catch { /* ignore broken marker */ }
  }
  return found.sort((a, b) => a.round - b.round).at(-1) ?? null; // stable: same round → later comment
}

/** Cheap checks that need no comments: owner-authored open '[plan]' Issue, not a PR, not yet approved/run, not cancelled. */
export function isPlanCandidate(repo: string, issue: PlanIssue): boolean {
  const owner = repo.split("/")[0];
  if (!issue || issue.user?.login !== owner) return false; // same rule as the engine (scripts/orch/main.mjs)
  if (!(issue.title ?? "").startsWith("[plan]")) return false;
  if (issue.state !== "open" || issue.pull_request) return false;
  const labels = (issue.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name ?? ""));
  if (labels.some((l) => PLAN_STOP_LABELS.includes(l))) return false;
  // 엔진은 취소하면 orch:* 라벨을 모두 떼고 본문 상태만 cancelled로 남긴다(reconcile.mjs cancelledState와 같은 판단).
  return stateForIssue(issue.body, issue.number)?.status !== "cancelled";
}

const ERROR_MAX = 120;
const RUN_LABELS = ["orch:run", "orch:wait", "orch:blocked"];

/**
 * 계획 형식이 깨져(parsePlan 실패) 승인 대기에도 작업 목록에도 안 나오는 '[plan]' Issue. 아니면 null.
 * 소유자가 쓴 열린 '[plan]' Issue(PR 아님), orch:done·orch:cancel 없음, 본문 상태가 cancelled 아님, 계획 읽기 실패일 때만.
 * orch:run·orch:wait·orch:blocked가 붙고 parseRun이 작업으로 읽는 것은 작업 목록에 이미 나오므로 null(두 번 보이지 않게).
 * orch:go·orch:starting만 붙은 깨진 계획은 엔진이 시작을 거절하므로 값을 준다.
 */
export function parseBrokenPlan(repo: string, issue: PlanIssue): BrokenPlan | null {
  if (!issue || issue.user?.login !== repo.split("/")[0]) return null;
  if (!(issue.title ?? "").startsWith("[plan]")) return null;
  if (issue.state !== "open" || issue.pull_request) return null;
  const labels = (issue.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name ?? ""));
  if (labels.includes("orch:done") || labels.includes("orch:cancel")) return null;
  if (stateForIssue(issue.body, issue.number)?.status === "cancelled") return null;
  const parsed = parsePlan(issue.body);
  if (parsed.ok) return null;
  const url = issue.html_url ?? `https://github.com/${repo}/issues/${issue.number}`;
  if (labels.some((l) => RUN_LABELS.includes(l))) {
    const asRun = parseRun(repo, { number: issue.number, html_url: url, title: issue.title ?? "", body: issue.body, state: issue.state, labels: labels.map((name) => ({ name })) });
    if (asRun !== null) return null;
  }
  return {
    repo,
    number: issue.number,
    url,
    name: workName({ title: issue.title, goal: `계획 #${issue.number}` }),
    error: shortError(parsed.error),
  };
}

/** 줄바꿈·이어진 빈칸을 빈칸 하나로 바꾸고, 글자 120자를 넘으면 앞 119자 + '…'. */
export function shortError(text: string): string {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  return chars.length > ERROR_MAX ? chars.slice(0, ERROR_MAX - 1).join("") + "…" : chars.join("");
}

/** A pending plan, or null when the Issue is not one (see isPlanCandidate) or its plan JSON is invalid. */
export function parsePendingPlan(repo: string, issue: PlanIssue, comments: PlanComment[]): PendingPlan | null {
  if (!isPlanCandidate(repo, issue)) return null;
  const parsed = parsePlan(issue.body);
  if (!parsed.ok) return null;
  const hash = planHash(parsed.plan);
  const raw = rawPlan(issue.body);
  const r = latestReview(comments);
  return {
    repo,
    number: issue.number,
    url: issue.html_url ?? `https://github.com/${repo}/issues/${issue.number}`,
    goal: parsed.plan.goal,
    name: workName({ plain: raw.plain, title: issue.title, goal: parsed.plan.goal }),
    steps: parsed.plan.steps.length,
    hash,
    phase: phaseOf(raw.phase),
    review: r ? { ...r, stale: r.hash !== hash } : null,
  };
}
