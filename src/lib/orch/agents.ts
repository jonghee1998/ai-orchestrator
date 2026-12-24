import type { AiJob, OrchRun, RunLimits, Switches, WorkMark } from "./model";
import { jobName } from "./workName";

// Which AI is working on what right now. Pure: no I/O.
// The engine does not store "the model in use", so it is recomputed here with a copy of
// scripts/orch/core.mjs pickModel / resolveModel (agents.test.ts compares both against the real engine).
//
// Known limits (the screen can differ from reality):
//  - lanes: a side-by-side run (OrchRun.lanes) gets one item per lane, each with its own step's model.
//  - held: runs waiting on a switch (OrchRun.held; with lanes: only when every lane is held) and held lanes are
//    left out. Exception: a run with screenWait (photo check pending) is shown on the user row even if held remains. A run or lane WITHOUT held is recomputed with the
//    switches as they are NOW (a blocked run with blockedWait 'pm'/'resume' resumes by itself, so it is on no row), so if the owner flipped a switch after the engine assigned the model, the shown model
//    can differ from the one actually running.
//  - review: reviewerOf reads the engine's own marks (codexReviewFor / claudeReviewFor / codexFallbackFor, cleared by the
//    engine at every new review round) and the recorded Codex limit, so Opus standing in for Codex shows as Opus.
//    A review already asked is shown as asked, whatever the switches say now. If nobody can review, the run is left out.
//    A mockup run (OrchRun.mockup) waits only for the file check and CI, so its review is on no AI row.
//  - implement/fix: codexBuilds recomputes the engine's pickImpl from the recorded Claude limit at the time the step was
//    dispatched (dispatchedAt). The engine does not store who was given the work (impl is saved only when the result is
//    posted), so this is an approximation. Remaining limits:
//    * a Codex limit recorded after the dispatch can make the implementer wrong;
//    * a Codex limit written only on the repo label is unknown until a review is asked; and when the label memo says
//      "no limit" or an earlier time, the engine hands the work to Codex (limitByMemo) while state.codexLimitedUntil stays
//      as is, so the implementer can look like Claude for the whole step;
//    * a repo with no direct Codex login that only waits for the GitHub Codex app is not told apart;
//    * 알려진 한계: two lanes hitting the Claude limit one after another make the engine (holdUntilLimit) overwrite the run's
//      claudeLimitedAt with the later time, so a lane handed to Codex earlier can show as Sonnet/Opus;
//    * 알려진 한계: another lane's clearLiftedLimit clears the run's claudeLimitedUntil / claudeLimitedAt, so a lane Codex
//      was already working on can show as Claude (codexBuilds is then always false);
//    These three implementer limits are pinned by tests at their current (false) value.
//  - planError: a run whose plan JSON could not be read (OrchRun.planError) has no steps, so no model can be picked; it is one
//    '계획 형식 확인 필요' item on the user row (blocked·awaiting_merge keep their usual user-row text) and on no AI row, held or not.
//  - planner runs (plan-next·plan-review·plan-revise·pm-unblock·pm-merge·idea-review): the Claude model is recomputed with the
//    switches as they are NOW, so flipping a switch after the run started can differ; during the prepare/cleanup steps
//    (no Claude/Codex step in progress) the run is on no row.

export type AgentId = "sonnet" | "opus" | "fable" | "codex" | "user";
/** name: 화면에 보여 주는 작업 이름(workName.ts). goal: 계획 목표, 계획 밖 AI 작업은 실행 이름. */
export interface AgentItem { repo: string; number: number; url: string; goal: string; name: string; step: number | null; total: number; activity: string; label?: string }
/** off: this AI is OFF in every repo whose switches were read (user: always false). */
export interface AgentRow { agent: AgentId; off: boolean; items: AgentItem[] }

export const AGENT_ORDER: AgentId[] = ["sonnet", "opus", "fable", "codex", "user"];

// Copies of scripts/orch/core.mjs (MODEL_LIGHT, MODEL_HEAVY, ESCALATE_AFTER, riskOf — 2.89.0).
const MODEL_LIGHT = "sonnet";
const MODEL_HEAVY = "opus";
const MODEL_FABLE = "claude-fable-5-2";
const ESCALATE_AFTER = 2;
// Not code = core.mjs isDocLikePath: DOC_PATH_RE | test-files.mjs test folders and names (these also accept '\') | TEXT_DATA_RE.
const DOC_TEST_PATH_RE = /(^|\/)docs?\/|(^|\/)scripts\/screens\/|\.(md|mdx|txt)$|(^|[\\/])(tests?|__tests__|spec|e2e)[\\/]|\.(test|spec)\.([cm]?[jt]sx?|py)$|(^|[\\/])test_[^\\/]*\.py$|_test\.py$|(^|\/)patchnotes\.[cm]?[jt]s$/i;
const RISKY_PATH_RE = /(^|\/)(migrations?|schema|supabase|prisma|auth|login|session|payments?|billing|db)(\/|\.|$)|\.sql$|(^|\/)middleware\.[jt]s$|(^|\/)\.env|(^|\/)vercel\.json$|(^|\/)\.github\/workflows\//i;
const HEAVY_TITLE_RE = /(마이그레이션|스키마|데이터베이스|인증|로그인|비밀번호|결제|권한|보안|배포|(?<![\w./-])(?:migrations?|schema|sql|database|db|auth\w*|login|session|password|oauth|payment|billing|permissions?|security|deploy\w*)(?![\w-]|\.\w))/i;
function risky(step: { title?: string | null; paths?: string[] | null } | undefined): boolean {
  const paths = step?.paths ?? [];
  const code = paths.filter((p) => !DOC_TEST_PATH_RE.test(p));
  if (paths.length && !code.length) return false;
  if (code.some((p) => RISKY_PATH_RE.test(p))) return true;
  return HEAVY_TITLE_RE.test(step?.title ?? "");
}

/** Engine default when switches could not be read: everything on. */
const DEFAULT_SWITCHES: Switches = { sonnet: true, opus: true, fable: true, codex: true, paused: false, auto: false, codexDev: true };

const isFable = (model: string) => /fable/i.test(model);
const isHeavy = (model: string) => /opus|fable/i.test(model);

export function pickModel(run: Pick<OrchRun, "steps" | "planModel">, stepId: number | null, retries: number): string {
  const step = run.steps.find((s) => s.id === stepId);
  let model: string;
  if (step?.model) model = step.model;
  else if (run.planModel && !(retries > 0 && retries < ESCALATE_AFTER)) model = run.planModel; // first fix rounds: auto pick
  else if (risky(step)) model = MODEL_HEAVY;
  else model = MODEL_LIGHT;
  if (retries >= ESCALATE_AFTER && /sonnet|haiku/i.test(model)) model = MODEL_HEAVY;
  return model;
}

/** Model after the ON/OFF switches, or null when both Sonnet and Opus are OFF (engine: hold). */
export function resolveModel(model: string, sw: Pick<Switches, "sonnet" | "opus" | "fable">): string | null {
  if (isFable(model)) {
    if (sw.fable) return MODEL_FABLE;
    model = MODEL_HEAVY;
  }
  const heavy = isHeavy(model);
  if (heavy ? sw.opus : sw.sonnet) return model;
  if (heavy && sw.sonnet) return MODEL_LIGHT;
  if (!heavy && sw.opus) return MODEL_HEAVY;
  return null;
}

const laterThan = (iso: string | null | undefined, ms: number): boolean => !!iso && Date.parse(iso) > ms;

/** Who reviews the step now: the first rule that matches (engine: dispatchReviewOnce / evaluatePR). Missing mark/limits = empty. */
export function reviewerOf(mark: WorkMark | undefined, limits: RunLimits | undefined, sw: Pick<Switches, "codex" | "opus">, nowMs: number = Date.now()): "codex" | "opus" | null {
  if (mark?.claudeAsked) return "opus";
  if (mark?.codexFailed) return sw.opus ? "opus" : null;
  if (mark?.codexAsked) return "codex";
  if (mark?.impl === "codex" && sw.opus && !laterThan(limits?.claudeUntil, nowMs)) return "opus";
  if (sw.codex && !laterThan(limits?.codexUntil, nowMs)) return "codex";
  return sw.opus ? "opus" : null;
}

/** Did Codex take the implement/fix work? Approximation of engine pickImpl at dispatch time (see Known limits). */
export function codexBuilds(mark: WorkMark | undefined, limits: RunLimits | undefined, sw: Pick<Switches, "codex" | "codexDev">, nowMs: number = Date.now()): boolean {
  const d = mark?.dispatchedAt ? Date.parse(mark.dispatchedAt) : NaN;
  const at = Number.isFinite(d) ? d : nowMs;
  if (!sw.codexDev || !sw.codex) return false;
  if (!laterThan(limits?.claudeUntil, at)) return false;
  if (laterThan(limits?.codexUntil, at)) return false;
  const claudeAt = limits?.claudeAt ? Date.parse(limits.claudeAt) : NaN;
  if (Number.isFinite(d) && Number.isFinite(claudeAt) && d < claudeAt) return false;
  return true;
}

export function activeAgents(runs: OrchRun[], switchesByRepo: Record<string, Switches | null>,
  jobs: (AiJob & { repo: string })[] = [], nowMs: number = Date.now()): AgentRow[] {
  const rows: AgentRow[] = AGENT_ORDER.map((agent) => ({ agent, off: false, items: [] }));
  const byId = (id: AgentId) => rows.find((r) => r.agent === id)!;

  for (const r of runs) {
    const base = { repo: r.repo, number: r.number, url: r.url, goal: r.goal, name: r.name, step: r.step, total: r.total };
    // 계획 형식을 못 읽은 작업은 스텝을 몰라 모델을 못 고른다 → 사용자 줄 한 항목(blocked·awaiting_merge는 아래 기존 규칙).
    if (r.planError && r.status !== "blocked" && r.status !== "awaiting_merge") { byId("user").items.push({ ...base, activity: "계획 형식 확인 필요" }); continue; }
    // 사진 확인 대기는 사용자 차례다. held가 PASS 뒤 최종 단계 저장에서 안 지워져 남아 있어도 먼저 본다.
    if (r.status === "finalizing" && r.screenWait) { byId("user").items.push({ ...base, activity: "사진 확인 대기" }); continue; }
    if (r.held) continue;
    const sw = switchesByRepo[r.repo] ?? DEFAULT_SWITCHES;
    if (r.status === "implementing" || r.status === "fixing" || r.status === "reviewing") {
      // 동시에 도는 run은 레인마다 한 항목(대기 중인 레인 제외), 아니면 run 값 한 항목.
      const units: { step: number | null; status: "implementing" | "reviewing" | "fixing"; retries: number; mark?: WorkMark }[] = r.lanes?.length
        ? r.lanes.filter((l) => !l.held)
        : [{ step: r.step, status: r.status, retries: r.retries, mark: r.mark }];
      for (const u of units) {
        if (u.status === "reviewing") {
          if (r.mockup) continue;   // 시안은 파일 검사와 CI만 기다린다(엔진 evaluatePR은 AI 검수를 부르지 않음)
   // 시안은 파일 검사와 CI만 기다린다(엔진 evaluatePR은 AI 검수를 부르지 않음)
          const who = reviewerOf(u.mark, r.limits, sw, nowMs);
          if (who) byId(who).items.push({ ...base, step: u.step, activity: "검수 중" });
        } else if (codexBuilds(u.mark, r.limits, sw, nowMs)) {
          byId("codex").items.push({ ...base, step: u.step, activity: u.status === "implementing" ? "구현 중" : "수정 중" });
        } else {
          const m = resolveModel(pickModel(r, u.step, u.retries), sw);
          if (m === null) continue;
          byId(isFable(m) ? "fable" : /opus/i.test(m) ? "opus" : "sonnet").items.push({ ...base, step: u.step, activity: u.status === "implementing" ? "구현 중" : "수정 중" });
        }
      }
    } else if (r.status === "rechecking") {
      if (sw.opus) byId("opus").items.push({ ...base, activity: "재검수 중" });
    } else if (r.status === "awaiting_merge") byId("user").items.push({ ...base, activity: "반영 승인 대기" });
    else if (r.status === "blocked" && !r.blockedWait) byId("user").items.push({ ...base, activity: "멈춤 확인 필요" });
  }

  // 계획 밖 AI 작업(실험실 설계·판정 등). Fable이 꺼져 있으면 워크플로가 Opus로 돌므로 Opus 줄에.
  for (const j of jobs) {
    const sw = switchesByRepo[j.repo] ?? DEFAULT_SWITCHES;
    let who: AgentId;
    if (j.engine) {
      // planner 실행: codex는 그대로, Claude는 지금 스위치로 고른 모델(둘 다 OFF면 정책 모델 그대로 — models.mjs modelFor와 같음).
      if (j.agent === "codex") who = "codex";
      else {
        const m = resolveModel(j.agent, sw) ?? j.agent;
        who = /opus/i.test(m) ? "opus" : "sonnet";
      }
    } else who = j.agent === "fable" && sw.fable ? "fable" : "opus";
    byId(who).items.push({ repo: j.repo, number: 0, url: j.url, goal: j.title, name: jobName(j.title, j.activity), step: null, total: 0, activity: j.activity, label: "Actions" });
  }

  // off: OFF in every repo whose switches were read; none read → not off.
  const known = Object.values(switchesByRepo).filter((s): s is Switches => !!s);
  for (const k of ["sonnet", "opus", "fable", "codex"] as const) byId(k).off = known.length > 0 && known.every((s) => !s[k]);
  return rows;
}

export interface ProjectWork { repo: string; items: { agent: AgentId; it: AgentItem }[] }

/** 지금 일하는 작업을 프로젝트별로 묶는다(사용자 12-24 "프젝별로 묶는게낫겠다"). 일이 없는 프로젝트는 빈 목록으로 뒤에 둔다. 꺼진 AI의 일은 뺀다. 같은 계획의 동시 스텝은 붙여 두고, 계획 밖 작업은 끝에. */
export function projectWorks(rows: AgentRow[], repos: string[]): ProjectWork[] {
  const all = rows.filter((r) => !r.off).flatMap((r) => r.items.map((it) => ({ agent: r.agent, it })));
  const rank = (it: AgentItem) => it.number || Number.MAX_SAFE_INTEGER;
  const order = [...new Set([...repos, ...all.map((x) => x.it.repo)])];
  const out = order.map((repo) => ({ repo, items: all.filter((x) => x.it.repo === repo).sort((a, b) => rank(a.it) - rank(b.it)) }));
  return [...out.filter((p) => p.items.length), ...out.filter((p) => !p.items.length)];
}

/** 작업 이름 아래 작은 줄 하나: 'Opus · 검수 중 2/3 · #758'. 단계는 AI가 일하는 중일 때만 붙인다(사용자 차례에는 없음). 계획 밖 작업은 번호가 없고, 활동이 이름으로 쓰였으면 'Opus · Actions'. */
export function agentMeta(it: AgentItem, who: string): string {
  if (it.label) return `${who} · ${it.name === it.activity ? it.label : it.activity}`;
  return `${who} · ${it.activity}${it.step && it.total > 0 && /중$/.test(it.activity) ? ` ${it.step}/${it.total}` : ""} · #${it.number}`;
}
