// GitHub REST I/O for the orchestrator dashboard. Server-only.
//   reads : run Issues (labels orch:run·orch:wait·orch:blocked open, orch:done recent), repository variables (ORCH_*),
//           pending '[plan]' Issues + their plan-review comments, recent '[idea]' Issues + their idea-review comments,
//           docs/roadmap.json · docs/patchnotes.json · docs/architecture.json (contents API) and first-parent commits since tag prod-deployed (compare API; Contents: Read)
//   writes: one repository variable per switch change, then wakes the engine (orchestrator.yml dispatch);
//           'orch:go' label on plan approval; one '[idea]' Issue per idea
// Token: ORCH_GITHUB_TOKEN (fine-grained: Issues read and write, Variables read/write, Actions read/write).
//   Issues: Read and write 필요(계획 승인·아이디어 등록), 토큰 주인이 저장소 소유자여야 등록한 아이디어가 화면에 보임
//   (화면은 저장소 소유자가 쓴 '[idea]' Issue만 보여 준다).
// Reads fall back to GITHUB_READ_TOKEN / GITHUB_TOKEN; writes never do.
import type { PatchNote } from "@/lib/patchnotes";
import { ARCH_MAX_BYTES, USAGE_RETRY_MS, appFromEnv, parseAppLink, type RoadmapApp, type DeployMode, parseArchitecture, type Architecture, deployEveryFromVars, isSelfRepo, parseRoadmap, parseRun, parseUsage, parseRetro, type RetroView, sortRuns, switchesFromVars, usageStale, type Idea, type OrchRun, type BrokenPlan, type PendingPlan, type RepoView, type Roadmap, type UsageRefresh, type UsageView, parsePatchNotes, parseAiJobs, plannerRuns, plannerAgentOf, PLANNER_JOBS, type AiJob, type IssueLike, HOLD_LABEL, personHeld } from "./model";
import { isPlanCandidate, parseBrokenPlan, parsePendingPlan, type PlanComment, type PlanIssue } from "./plans";
import { isCard, parseCardRun, type CardComment } from "./card";
import { HUB_REPO, SANDBOX_REPO, WEEKLY_CAP_LABEL, WEEKLY_MEMO_LABEL, parseWeekMemo, weekMemo, type WeekReading } from "./weeklyLock";
import { etagKey, limitedUntil, readJsonKeeping, savedAnswer } from "./githubHttp";
import { formatKstShort } from "../time/kst";
import { IDEA_PREFIX, MAX_MINE, isIdeaCandidate, parseIdea, type IdeaComment, type IdeaIssue } from "./ideas";

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = typeof fetch;
const apiBase = () => process.env.ORCH_GITHUB_API?.trim() || "https://api.github.com"; // override for tests / GHES

export const readToken = (env: Env) => env.ORCH_GITHUB_TOKEN?.trim() || env.GITHUB_READ_TOKEN?.trim() || env.GITHUB_TOKEN?.trim() || "";
export const writeToken = (env: Env) => env.ORCH_GITHUB_TOKEN?.trim() || "";

export class GitHubError extends Error {
  /** limitedUntil: GitHub 한 시간 몫이 차서 난 오류면 풀리는 시각(ms). */
  constructor(public status: number, message: string, public limitedUntil: number | null = null) { super(message); }
}

async function call(f: Fetch, token: string, method: string, path: string, body?: unknown): Promise<unknown> {
  const url = `${apiBase()}${path}`;
  const key = method === "GET" ? etagKey(token, url) : null;
  const had = key ? savedAnswer(key) : undefined;
  const r = await f(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(had ? { "if-none-match": had.etag } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!r.ok && !(r.status === 304 && had)) throw new GitHubError(r.status, `${method} ${path.split("?")[0]} → ${r.status}`, await limitedUntil(r));
  if (r.status === 204) return null;
  return key ? readJsonKeeping(key, r, had) : r.json();
}

const describe = (e: unknown) =>
  e instanceof GitHubError
    ? e.limitedUntil !== null ? `GitHub 사용량 제한 · ${formatKstShort(e.limitedUntil)}쯤 풀림`
      : e.status === 401 ? "토큰 인증 실패" : e.status === 403 || e.status === 404 ? "권한 없음 또는 저장소 없음" : `GitHub 오류 ${e.status}`
    : "네트워크 오류";

/** 형식 오류(RecordFormatError)는 메시지 그대로, 그 밖은 describe 결과. */
const errorText = (e: unknown) => (e instanceof RecordFormatError ? e.message : describe(e));

/** orch:run·orch:wait·orch:blocked 목록 한 쪽 크기. 이만큼 꽉 차면 다음 쪽이 있을 수 있어 오류로 본다. */
const WAIT_PER_PAGE = 100;

async function readRuns(f: Fetch, token: string, repo: string, limit: ReturnType<typeof createLimiter>, openIssues: Promise<PlanIssue[]>): Promise<OrchRun[]> {
  const [open, done, wait, blocked] = await Promise.all([
    call(f, token, "GET", `/repos/${repo}/issues?labels=orch:run&state=open&per_page=${WAIT_PER_PAGE}`),
    call(f, token, "GET", `/repos/${repo}/issues?labels=orch:done&state=closed&per_page=20&sort=updated`),
    call(f, token, "GET", `/repos/${repo}/issues?labels=orch:wait&state=open&per_page=${WAIT_PER_PAGE}`),
    call(f, token, "GET", `/repos/${repo}/issues?labels=orch:blocked&state=open&per_page=${WAIT_PER_PAGE}`),
  ]);
  // orch:run 목록도 같은 이유로: 배열이 아니거나 꽉 차면(다음 쪽이 있을 수 있음) 읽은 만큼만 보여 주지 않는다.
  if (!Array.isArray(open)) throw new GitHubError(500, "orch:run: 목록이 배열이 아님");
  if (open.length >= WAIT_PER_PAGE) throw new GitHubError(500, "orch:run: 목록이 꽉 차 다음 쪽이 있을 수 있음");
  // orch:done은 '최근 20개'가 의도라 꽉 차도 정상이다. 배열이 아닐 때만 던진다.
  if (!Array.isArray(done)) throw new GitHubError(500, "orch:done: 목록이 배열이 아님");
  // orch:wait 계획은 승인 대기 목록에서도 빠지므로 여기서 놓치면 어디에도 안 보인다: 잘리거나 형식이 다르면 조용히 넘기지 않는다.
  if (!Array.isArray(wait)) throw new GitHubError(500, "orch:wait: 목록이 배열이 아님");
  if (wait.length >= WAIT_PER_PAGE) throw new GitHubError(500, "orch:wait: 목록이 꽉 차 다음 쪽이 있을 수 있음");
  // orch:blocked만 붙은 계획(시작 전에 멈춤)도 같은 이유로 놓치면 어디에도 안 보인다.
  if (!Array.isArray(blocked)) throw new GitHubError(500, "orch:blocked: 목록이 배열이 아님");
  if (blocked.length >= WAIT_PER_PAGE) throw new GitHubError(500, "orch:blocked: 목록이 꽉 차 다음 쪽이 있을 수 있음");
  // 차례: run → wait → blocked → done. 같은 번호는 먼저 온 것 한 번만.
  const seen = new Set<number | undefined>();
  const merged = ([...open, ...wait, ...blocked, ...done] as { number?: number; pull_request?: unknown }[]).filter((i) => {
    if (seen.has(i?.number)) return false;
    seen.add(i?.number);
    return true;
  });
  const issues = merged.filter((i) => !i.pull_request) as IssueLike[];
  // 새 엔진 카드: 여쭙거나 사진을 기다릴 땐 orch:run이 없어 열린 목록에서 찾는다. 끝난 카드는 라벨로 알 수 있어 댓글을 읽지 않는다. 열린 목록을 못 읽으면 승인 대기 쪽에 오류가 보이므로 나머지 작업은 그대로 보여 준다.
  const listed = ((await openIssues.catch(() => [])) as IssueLike[]).filter((i) => !i.pull_request);
  const cards = [...issues, ...listed.filter((i) => !seen.has(i.number))].filter(isCard);
  const cardRuns = await Promise.all(cards.map(async (i) => parseCardRun(repo, i, i.state === "closed" ? [] : await readComments<CardComment>(f, token, repo, i.number, limit))));
  return sortRuns([...issues.map((i) => parseRun(repo, i)), ...cardRuns].filter((r): r is OrchRun => r !== null));
}

const VARS_PER_PAGE = 100;
/** GitHub allows 500 repository variables, so 5 pages; more than this means the listing never ended. */
const VARS_MAX_PAGES = 10;

/**
 * Every repository variable, page by page (stops at total_count or a short page). Any failing page throws,
 * so the caller shows switches as unreadable (null) instead of guessing defaults from a partial list.
 */
async function readVars(f: Fetch, token: string, repo: string) {
  const vars: { name: string; value: string }[] = [];
  for (let page = 1; ; page++) {
    if (page > VARS_MAX_PAGES) throw new GitHubError(500, "variables: too many pages");
    const j = (await call(f, token, "GET", `/repos/${repo}/actions/variables?per_page=${VARS_PER_PAGE}&page=${page}`)) as { total_count?: unknown; variables?: { name: string; value: string }[] } | null;
    if (!Array.isArray(j?.variables)) throw new GitHubError(500, "variables: 응답에 variables 배열이 없음");
    const list = j.variables;
    vars.push(...list);
    const total = typeof j?.total_count === "number" && Number.isFinite(j.total_count) ? j.total_count : null;
    if (total !== null && vars.length >= total) break;
    if (list.length === 0) {
      // 변수가 있다고 하면서(total_count > 0) 목록이 비면 1쪽이어도 기본 스위치로 넘기지 않는다.
      if (total !== null && total > 0) throw new GitHubError(500, "variables: listing ended before total_count");
      break;
    }
    if (total === null && list.length < VARS_PER_PAGE) break;
  }
  return { switches: switchesFromVars(vars), deployEvery: deployEveryFromVars(vars) };
}

export class RoadmapFormatError extends Error {}
export class PatchNotesFormatError extends Error {}

/** docs/patchnotes.json on the default branch (other projects). Throws GitHubError (404 = no file) or PatchNotesFormatError. */
async function readPatchNotes(f: Fetch, token: string, repo: string): Promise<PatchNote[]> {
  const j = (await call(f, token, "GET", `/repos/${repo}/contents/docs/patchnotes.json`)) as { content?: string; encoding?: string } | null;
  if (typeof j?.content !== "string" || (j.encoding && j.encoding !== "base64")) throw new PatchNotesFormatError("patchnotes.json 내용 없음");
  const notes = parsePatchNotes(Buffer.from(j.content, "base64").toString("utf8"));
  if (!notes) throw new PatchNotesFormatError("patchnotes.json 형식 오류");
  return notes;
}

/** docs/roadmap.json on the default branch. Throws GitHubError (404 = no file) or RoadmapFormatError. */
async function readRoadmap(f: Fetch, token: string, repo: string): Promise<Roadmap> {
  const j = (await call(f, token, "GET", `/repos/${repo}/contents/docs/roadmap.json`)) as { content?: string; encoding?: string } | null;
  if (typeof j?.content !== "string" || (j.encoding && j.encoding !== "base64")) throw new RoadmapFormatError("roadmap.json 내용 없음");
  const roadmap = parseRoadmap(Buffer.from(j.content, "base64").toString("utf8"));
  if (!roadmap) throw new RoadmapFormatError("roadmap.json 형식 오류");
  return roadmap;
}

export class ArchitectureFormatError extends Error {}

/** base64 length of ARCH_MAX_BYTES bytes (GitHub wraps the content with newlines; those are stripped first). */
const ARCH_MAX_BASE64 = Math.ceil(ARCH_MAX_BYTES / 3) * 4;
const ARCH_TOO_LARGE = "architecture.json 크기 초과 (64KB)";

/**
 * docs/architecture.json on the default branch. null = no file (404). Throws GitHubError (other failures) or
 * ArchitectureFormatError (no content, over 65,536 bytes — checked from the size metadata and base64 length before
 * decoding and again after — or malformed).
 */
export async function readArchitecture(repo: string, env: Env, f: Fetch = fetch): Promise<Architecture | null> {
  let j: { content?: unknown; encoding?: unknown; size?: unknown } | null;
  try {
    j = (await call(f, readToken(env), "GET", `/repos/${repo}/contents/docs/architecture.json`)) as typeof j;
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
  if (typeof j?.size === "number" && j.size > ARCH_MAX_BYTES) throw new ArchitectureFormatError(ARCH_TOO_LARGE);
  if (typeof j?.content !== "string" || (j.encoding && j.encoding !== "base64")) throw new ArchitectureFormatError("architecture.json 내용 없음");
  const b64 = j.content.replace(/\s+/g, "");
  if (b64.length > ARCH_MAX_BASE64) throw new ArchitectureFormatError(ARCH_TOO_LARGE);
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length > ARCH_MAX_BYTES) throw new ArchitectureFormatError(ARCH_TOO_LARGE);
  const arch = parseArchitecture(bytes.toString("utf8"));
  if (!arch) throw new ArchitectureFormatError("architecture.json 형식 오류");
  return arch;
}

type CompareCommit = { sha?: unknown; parents?: unknown } | null | undefined;

/** Unpaged compare returns at most this many commits. */
const COMPARE_MAX_COMMITS = 250;

/**
 * First-parent commits between tag prod-deployed and main → { mode: 'batch', count } — the same count as deploy.yml
 * (`git rev-list --count --first-parent prod-deployed..HEAD`): each squash merge, direct commit and merge commit on main
 * counts once; commits inside merged branches (including their root commits) do not.
 * The walk starts at the only commit no other commit in the set names as a parent and follows parents[0] while it stays
 * in the set; an empty parents array is a root commit and ends the walk.
 * mode 'unknown' when the list may be incomplete or malformed: total_commits not a non-negative integer or different from
 * commits.length (cut at 250, or total_commits > 0 with an empty list), 250 commits without total_commits, no single head,
 * an element that is not an object, a missing/empty sha, a duplicate sha, parents missing or not an array, a parent
 * without a sha, or a cycle.
 * 404 는 태그 prod-deployed 가 없다는 뜻으로 보고 mode 'direct' 로 돌려준다(카드에는 deployLabel 이 '배포 완료'로 표시).
 * 첫 배포 전인 배치 저장소, 기본 브랜치가 main 이 아니거나 토큰이 접근 못 하는 저장소도 404 라 같게 보인다
 * (구별하려고 API 를 더 부르지 않는다).
 * Any other failure or a response without a commits array → mode 'unknown'. count is null unless mode is 'batch'.
 */
async function readDeployPending(f: Fetch, token: string, repo: string): Promise<{ mode: DeployMode; count: number | null; complete: boolean }> {
  // complete=false only when the request itself failed (not 404): a malformed answer is still a complete read.
  const unknown = { mode: "unknown" as const, count: null, complete: true };
  try {
    const j = (await call(f, token, "GET", `/repos/${repo}/compare/prod-deployed...main`)) as
      | { commits?: CompareCommit[]; total_commits?: unknown }
      | null;
    if (!Array.isArray(j?.commits)) return unknown;
    const commits = j.commits;
    const total = j.total_commits;
    if (total !== undefined) {
      if (typeof total !== "number" || !Number.isInteger(total) || total < 0 || total !== commits.length) return unknown;
    } else if (commits.length >= COMPARE_MAX_COMMITS) {
      return unknown;
    }
    if (commits.length === 0) return { mode: "batch", count: 0, complete: true };
    const isSha = (v: unknown): v is string => typeof v === "string" && v !== "";
    const bySha = new Map<string, string[]>();
    for (const c of commits) {
      if (typeof c !== "object" || c === null || !isSha(c.sha) || bySha.has(c.sha) || !Array.isArray(c.parents)) return unknown;
      const parents: string[] = [];
      for (const p of c.parents as unknown[]) {
        if (typeof p !== "object" || p === null || !isSha((p as { sha?: unknown }).sha)) return unknown;
        parents.push((p as { sha: string }).sha);
      }
      bySha.set(c.sha, parents);
    }
    const named = new Set<string>();
    for (const parents of bySha.values()) for (const p of parents) named.add(p);
    const heads = [...bySha.keys()].filter((s) => !named.has(s));
    if (heads.length !== 1) return unknown;
    const seen = new Set<string>();
    let cur: string | undefined = heads[0];
    while (cur !== undefined && bySha.has(cur)) {
      if (seen.has(cur) || seen.size >= commits.length) return unknown;
      seen.add(cur);
      const parents: string[] = bySha.get(cur)!;
      cur = parents.length === 0 ? undefined : parents[0];
    }
    return { mode: "batch", count: seen.size, complete: true };
  } catch (e) {
    const missing = e instanceof GitHubError && e.status === 404;
    return { mode: missing ? "direct" : "unknown", count: null, complete: missing };
  }
}

/** 사용량·회고 기록이 있는데 읽을 수 없는 형식일 때(RoadmapFormatError와 같은 방식: 메시지를 그대로 화면 오류로 씀). */
export class RecordFormatError extends Error {}

/**
 * 사용량 스냅샷 Issue. 응답이 배열이 아니면 던진다. 빈 배열 = 사용량을 쓰지 않는 저장소(정상, null).
 * Issue가 있는데 표식을 못 읽으면 RecordFormatError.
 */
async function readUsageIssue(f: Fetch, token: string, repo: string): Promise<UsageView | null> {
  const list = await call(f, token, "GET", `/repos/${repo}/issues?labels=orch:usage&state=open&per_page=1`);
  if (!Array.isArray(list)) throw new GitHubError(500, "orch:usage: 목록이 배열이 아님");
  if (list.length === 0) return null;
  const usage = parseUsage((list[0] as { body?: string } | null)?.body);
  if (!usage) throw new RecordFormatError("사용량 기록 형식 오류");
  return usage;
}

/** Plans read per repo; each costs one comments request. */
export const MAX_PENDING_PLANS = 5;

/** Tiny concurrency limiter: runs at most `max` tasks at once, the rest wait in FIFO order. */
export function createLimiter(max: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    while (active < max && queue.length) {
      active++;
      queue.shift()!();
    }
  };
  return <T>(fn: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        let p: Promise<T>;
        try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
        p.then(resolve, reject).finally(() => { active--; next(); });
      });
      next();
    });
}

/** 목록 한 쪽 크기. 이만큼 꽉 차면 다음 쪽이 있을 수 있다. */
const LIST_PER_PAGE = 100;
/** 열린 Issue 목록(계획·아이디어가 같이 씀) 쪽 상한: 500개. PR이 섞여 와서 넉넉히 잡는다. */
const OPEN_ISSUES_MAX_PAGES = 5;
/** 댓글 쪽 상한: 1000개. */
const COMMENTS_MAX_PAGES = 10;

/**
 * `path`(per_page=100 포함)를 1쪽부터 읽는다. 1쪽 주소에는 page를 붙이지 않고 2쪽부터 &page=N을 붙인다.
 * 100개보다 적게 온 쪽에서 끝낸다(딱 100개면 다음 쪽을 한 번 더 묻고, 빈 목록이면 정상 끝).
 * 응답이 배열이 아니거나 조회가 실패하거나 상한째 쪽도 꽉 차면 던진다 — 읽은 만큼만 돌려주지 않는다.
 * `gate`가 있으면 쪽마다 거쳐 간다(동시 조회 제한).
 */
export async function readAllPages<T>(f: Fetch, token: string, path: string, maxPages: number, gate?: ReturnType<typeof createLimiter>): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const url = page === 1 ? path : `${path}&page=${page}`;
    const get = () => call(f, token, "GET", url);
    const j = await (gate ? gate(get) : get());
    if (!Array.isArray(j)) throw new GitHubError(500, `${path.split("?")[0]}: 목록이 배열이 아님`);
    out.push(...(j as T[]));
    if (j.length < LIST_PER_PAGE) return out;
  }
  throw new GitHubError(500, `${path.split("?")[0]}: 쪽 상한(${maxPages})까지 꽉 차 다음 쪽이 있을 수 있음`);
}

/** 쪽 사이에 목록이 밀려 같은 Issue가 두 번 올 수 있어 번호로 한 번만 남긴다(처음 온 것을 남김). */
function uniqueByNumber<T extends { number?: number }>(list: T[]): T[] {
  const seen = new Set<number>();
  return list.filter((i) => {
    if (typeof i?.number !== "number") return true;
    if (seen.has(i.number)) return false;
    seen.add(i.number);
    return true;
  });
}

/** 열린 Issue(PR 포함) 전체: 한 저장소 읽기에서 한 번만 읽어 계획과 아이디어가 같이 쓴다. */
const readOpenIssues = async (f: Fetch, token: string, repo: string) =>
  uniqueByNumber(await readAllPages<PlanIssue & IdeaIssue>(f, token, `/repos/${repo}/issues?state=open&per_page=${LIST_PER_PAGE}`, OPEN_ISSUES_MAX_PAGES));

/** Issue 댓글을 끝까지(오래된 것부터, 쪽마다 동시 조회 제한을 거침). */
const readComments = <T>(f: Fetch, token: string, repo: string, number: number, limit: ReturnType<typeof createLimiter>) =>
  readAllPages<T>(f, token, `/repos/${repo}/issues/${number}/comments?per_page=${LIST_PER_PAGE}`, COMMENTS_MAX_PAGES, limit);

/** 승인 대기 후보(상한 전): 후보 규칙을 통과하고 계획이 읽히는 Issue. readPendingPlans와 plansHidden 계산이 같이 쓴다. */
const pendingCandidates = <T extends PlanIssue>(repo: string, issues: T[]): T[] =>
  issues.filter((i) => isPlanCandidate(repo, i) && parsePendingPlan(repo, i, []) !== null);

export async function readPendingPlans(f: Fetch, token: string, repo: string, limit: ReturnType<typeof createLimiter> = createLimiter(4), open: Promise<PlanIssue[]> = readOpenIssues(f, token, repo)): Promise<PendingPlan[]> {
  const issues = await open;
  const candidates = pendingCandidates(repo, issues).slice(0, MAX_PENDING_PLANS);
  const list = await Promise.all(candidates.map(async (i) => {
    // 댓글은 100개가 넘어도 끝까지 읽는다(최신 감사 라운드가 뒤에 있음). 0개면 묻지 않는다.
    if (i.comments === 0) return parsePendingPlan(repo, i, []);
    return parsePendingPlan(repo, i, await readComments<PlanComment>(f, token, repo, i.number, limit));
  }));
  return list.filter((p): p is PendingPlan => p !== null);
}

/** Ideas read per repo; each costs at least one comments request (GitHub hourly limit), so this is not raised. */
export const MAX_IDEAS = 15;

/**
 * 순서: 열린 목록의 아이디어 → state=all 응답에만 있는 열린 아이디어 → 닫힌 아이디어(각각 온 순서), 같은 번호는 열린 목록 쪽
 * 한 번만, 그 뒤 MAX_IDEAS로 자른다(닫힌 것이 열린 것을 밀어내지 않음). 닫힌 아이디어는 최근 Issue·PR 50개 안의 것만 보인다.
 * state=all 응답이 배열이 아니면 '닫힌 아이디어 없음'으로 치지 않고 던진다.
 */
export async function readIdeas(f: Fetch, token: string, repo: string, limit: ReturnType<typeof createLimiter> = createLimiter(4), open: Promise<IdeaIssue[]> = readOpenIssues(f, token, repo)): Promise<Idea[]> {
  const [openIssues, all] = await Promise.all([
    open,
    call(f, token, "GET", `/repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=50`),
  ]);
  if (!Array.isArray(all)) throw new GitHubError(500, "issues?state=all: 목록이 배열이 아님");
  const mine = (list: IdeaIssue[]) => list.filter((i) => isIdeaCandidate(repo, i));
  const fromAll = mine(all as IdeaIssue[]);
  const picked = uniqueByNumber([
    ...mine(openIssues),
    ...fromAll.filter((i) => i.state !== "closed"),
    ...fromAll.filter((i) => i.state === "closed"),
  ]).slice(0, MAX_IDEAS);
  const list = await Promise.all(picked.map(async (i) => {
    if (i.comments === 0) return parseIdea(repo, i, []);
    return parseIdea(repo, i, await readComments<IdeaComment>(f, token, repo, i.number, limit));
  }));
  return list.filter((x): x is Idea => x !== null);
}

/** The repo's Website (About → homepage) as the card's '대시보드 열기' link: set by the PM after the first production deploy. */
async function readHomepage(f: Fetch, token: string, repo: string): Promise<RoadmapApp | null> {
  const j = (await call(f, token, "GET", `/repos/${repo}`)) as { homepage?: unknown } | null;
  return parseAppLink(j?.homepage, null);
}

/** Latest weekly retro ([retro] Issue, label orch:retro) of the hub. */
async function readRetro(f: Fetch, token: string, repo: string): Promise<RetroView | null> {
  const list = await call(f, token, "GET", `/repos/${repo}/issues?labels=orch:retro&state=all&sort=created&direction=desc&per_page=1`);
  if (!Array.isArray(list)) throw new GitHubError(500, "orch:retro: 목록이 배열이 아님");
  const i = (list as { body?: string; html_url?: string; pull_request?: unknown }[]).find((x) => !x?.pull_request);
  if (!i) return null; // 빈 배열이거나 PR뿐: 아직 회고가 없음(정상)
  const retro = parseRetro(i.body, String(i.html_url ?? ""));
  if (!retro) throw new RecordFormatError("회고 기록 형식 오류");
  return retro;
}

/** 진행 중·대기 중인 Actions 실행 목록 한 쪽 크기. 이만큼 꽉 찬 쪽 뒤에는 다음 쪽을 한 번 더 읽는다. */
const AI_JOBS_PER_PAGE = 100;
/** 한 상태당 쪽 상한: 500개. 이 쪽까지 읽고도 다음 쪽이 더 필요하면 잘림으로 본다. */
const AI_JOBS_MAX_PAGES = 5;
const AI_JOBS_TRUNCATED = "목록이 잘려 일부만 읽음";
/** planner 실행 중 단계(jobs)를 읽는 실행 수 상한. 넘으면 앞 10개만 읽고 잘림으로 본다. */
const AI_RUN_DETAIL_MAX = 10;

/**
 * 한 상태의 실행 목록을 1쪽부터 최대 5쪽까지 이어 읽는다(1쪽 주소에는 page를 붙이지 않음).
 * 한 쪽을 받은 뒤 그 쪽이 100개 이상이거나 total_count(유한한 숫자일 때)가 지금까지 받은 수보다 크면 다음 쪽을 읽는다.
 * 다음 쪽이 빈 목록이면 끝까지 읽은 것(total_count가 부풀려져 있어도 정상). 5쪽을 읽고도 더 필요하면 truncated.
 * 1쪽이 실패(조회 오류·workflow_runs가 배열 아님·total_count > 0인데 빈 목록)면 던진다.
 * 2쪽 이후 실패는 던지지 않고 읽은 쪽을 남기며 error에 describe 결과를 담는다.
 */
async function readRunList(f: Fetch, token: string, repo: string, status: string): Promise<{ body: { workflow_runs: unknown[] }; truncated: boolean; error: string | null }> {
  const all: unknown[] = [];
  for (let page = 1; page <= AI_JOBS_MAX_PAGES; page++) {
    const path = `/repos/${repo}/actions/runs?status=${status}&per_page=${AI_JOBS_PER_PAGE}`;
    let body: unknown;
    try {
      body = await call(f, token, "GET", page === 1 ? path : `${path}&page=${page}`);
      const runs = (body as { workflow_runs?: unknown } | null)?.workflow_runs;
      if (!Array.isArray(runs)) throw new GitHubError(500, `actions/runs?status=${status}: workflow_runs가 배열이 아님`);
    } catch (e) {
      if (page === 1) throw e;
      return { body: { workflow_runs: all }, truncated: false, error: describe(e) };
    }
    const runs = (body as { workflow_runs: unknown[] }).workflow_runs;
    const total = (body as { total_count?: unknown }).total_count;
    const known = typeof total === "number" && Number.isFinite(total);
    if (page === 1 && runs.length === 0 && known && total > 0) throw new GitHubError(500, `actions/runs?status=${status}: total_count ${total}인데 목록이 비어 있음`);
    all.push(...runs);
    const more = runs.length >= AI_JOBS_PER_PAGE || (known && total > all.length);
    if (!more || runs.length === 0) return { body: { workflow_runs: all }, truncated: false, error: null };
  }
  return { body: { workflow_runs: all }, truncated: true, error: null };
}

/**
 * 진행 중·대기 중인 Actions 실행에서 AI 작업만(한 번씩, 상태마다 최대 5쪽·500개까지 이어 읽음).
 * 한쪽만 실패했거나(2쪽 이후 실패 포함) 잘렸으면 읽은 작업은 그대로 돌려주고 complete=false와 error를 채운다(실패가 있으면 describe 결과, 잘리기만 했으면 안내 글).
 * 둘 다 1쪽부터 실패하면 던진다.
 */
async function readAiJobs(f: Fetch, token: string, repo: string, limit: ReturnType<typeof createLimiter>): Promise<{ jobs: AiJob[]; complete: boolean; error: string | null }> {
  const res = await Promise.allSettled(["in_progress", "queued"].map((s) => readRunList(f, token, repo, s)));
  const rejected = res.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (rejected && res.every((r) => r.status === "rejected")) throw rejected.reason;
  const partial = res.find((r) => r.status === "fulfilled" && r.value.error !== null);
  const failedText = rejected ? describe(rejected.reason) : partial && partial.status === "fulfilled" ? partial.value.error : null;
  const failed = failedText !== null;
  const truncated = res.some((r) => r.status === "fulfilled" && r.value.truncated);
  const seen = new Set<string>();
  const out: AiJob[] = [];
  for (const r of res) {
    if (r.status !== "fulfilled") continue;
    for (const j of parseAiJobs(r.value.body)) {
      if (j.url) {
        if (seen.has(j.url)) continue;
        seen.add(j.url);
      }
      out.push(j);
    }
  }
  // planner 실행(계획 쓰기·감사 등): 진행 중인 실행마다 지금 단계를 읽어 Claude·Codex 중 누가 일하는지 정한다.
  const planners: ReturnType<typeof plannerRuns> = [];
  const plannerIds = new Set<number>();
  for (const r of res) {
    if (r.status !== "fulfilled") continue;
    for (const p of plannerRuns(r.value.body)) {
      if (p.id !== null) {
        if (plannerIds.has(p.id)) continue;
        plannerIds.add(p.id);
      }
      planners.push(p);
    }
  }
  const asked = planners.slice(0, AI_RUN_DETAIL_MAX);
  const detail = await Promise.all(asked.map(async (p) => {
    try {
      if (p.id === null) throw new GitHubError(500, "actions/runs: 실행 id가 없음");
      const id = p.id;
      const r = plannerAgentOf(await limit(() => call(f, token, "GET", `/repos/${repo}/actions/runs/${id}/jobs?per_page=100`)));
      if (!r.ok) throw new GitHubError(500, `actions/runs/${id}/jobs: 응답을 읽을 수 없음`);
      return { agent: r.agent, error: null as string | null };
    } catch (e) {
      return { agent: null, error: describe(e) };
    }
  }));
  let detailError: string | null = null;
  detail.forEach((d, i) => {
    if (d.error !== null) { detailError ??= d.error; return; }
    if (d.agent === null) return;
    const p = asked[i];
    const spec = PLANNER_JOBS[p.workflow];
    out.push({ workflow: p.workflow, title: p.title, url: p.url, agent: d.agent === "codex" ? "codex" : spec.claude, activity: spec.activity, startedAt: p.startedAt, engine: true });
  });
  const overflow = planners.length > AI_RUN_DETAIL_MAX;
  const truncatedAll = truncated || overflow;
  const error = failedText ?? detailError ?? (truncatedAll ? AI_JOBS_TRUNCATED : null);
  return { jobs: out, complete: !failed && detailError === null && !truncatedAll, error };
}

export async function readRepo(repo: string, env: Env, f: Fetch = fetch): Promise<RepoView> {
  return (await readRepoDetailed(repo, env, f)).view;
}

/**
 * readRepo plus complete: true only when every read succeeded (failures the view hides as errors or fallbacks make it
 * false). Normal 'missing' answers — patchnotes/roadmap 404, compare 404 ('direct') and the reads skipped for this
 * repo kind — still count as complete. The 60-second cache (repoCache.ts) stores complete results only.
 * limitedUntil: 조회 하나라도 GitHub 몫이 차서 실패했으면 풀리는 시각(ms, 여럿이면 가장 늦은 것), 아니면 null.
 */
export async function readRepoDetailed(repo: string, env: Env, rawFetch: Fetch = fetch): Promise<{ view: RepoView; complete: boolean; limitedUntil: number | null }> {
  // 오류를 글로 바꿔 삼키는 조회도 있어, 오류가 아니라 응답에서 모은다.
  const limits: number[] = [];
  const f: Fetch = async (...args) => {
    const r = await rawFetch(...args);
    const at = await limitedUntil(r);
    if (at !== null) limits.push(at);
    return r;
  };
  const token = readToken(env);
  const self = isSelfRepo(repo, env);
  const limit = createLimiter(4);
  // 열린 목록은 한 번만 읽어 계획과 아이디어가 같이 쓴다. 둘 다 await하지만, 먼저 catch를 달아 두어 처리 안 된 거절 경고가 나지 않게 한다.
  const openIssues = readOpenIssues(f, token, repo);
  openIssues.catch(() => undefined);
  const [runs, sw, usage, plans, ideas, roadmap, pending, notes, jobs, retro, homepage, listed] = await Promise.allSettled([
    readRuns(f, token, repo, limit, openIssues), readVars(f, token, repo), readUsageIssue(f, token, repo), readPendingPlans(f, token, repo, limit, openIssues), readIdeas(f, token, repo, limit, openIssues),
    readRoadmap(f, token, repo), readDeployPending(f, token, repo), readPatchNotes(f, token, repo), readAiJobs(f, token, repo, limit),
    self ? readRetro(f, token, repo) : Promise.resolve(null),
    self ? Promise.resolve(null) : readHomepage(f, token, repo),
    openIssues, // 새 요청 없이 같은 약속: 깨진 계획·숨은 후보 수 계산용
  ]);
  const listedIssues = listed.status === "fulfilled" ? listed.value : [];
  const brokenPlans = listedIssues.map((i) => parseBrokenPlan(repo, i)).filter((b): b is BrokenPlan => b !== null);
  const plansHidden = Math.max(0, pendingCandidates(repo, listedIssues).length - MAX_PENDING_PLANS);
  const notesMissing = notes.status === "rejected" && notes.reason instanceof GitHubError && notes.reason.status === 404;
  // 404 = this project has no roadmap file (not an error). describe() lumps 403 and 404 together, so compare directly.
  const roadmapMissing = roadmap.status === "rejected" && roadmap.reason instanceof GitHubError && roadmap.reason.status === 404;
  const isSelf = isSelfRepo(repo, env);
  const complete =
    [runs, sw, usage, plans, ideas, pending, jobs, retro, homepage].every((r) => r.status === "fulfilled")
    && (roadmap.status === "fulfilled" || roadmapMissing)
    && (notes.status === "fulfilled" || notesMissing)
    && (pending.status === "fulfilled" && pending.value.complete)
    && (jobs.status === "fulfilled" && jobs.value.complete);
  const view: RepoView = {
    repo,
    aiJobs: jobs.status === "fulfilled" ? jobs.value.jobs : [],
    aiJobsError: jobs.status === "fulfilled" ? jobs.value.error : describe(jobs.reason),
    usage: usage.status === "fulfilled" ? usage.value : null,
    usageError: usage.status === "fulfilled" ? null : errorText(usage.reason),
    retro: retro.status === "fulfilled" ? retro.value : null,
    retroError: retro.status === "fulfilled" ? null : errorText(retro.reason),
    runs: runs.status === "fulfilled" ? runs.value : [],
    runsError: runs.status === "rejected" ? describe(runs.reason) : null,
    switches: sw.status === "fulfilled" ? sw.value.switches : null,
    switchesError: sw.status === "rejected" ? describe(sw.reason) : null,
    plans: plans.status === "fulfilled" ? plans.value : [],
    plansError: plans.status === "rejected" ? describe(plans.reason) : null,
    brokenPlans,
    plansHidden,
    ideas: ideas.status === "fulfilled" ? ideas.value : [],
    ideasError: ideas.status === "rejected" ? describe(ideas.reason) : null,
    roadmap: roadmap.status === "fulfilled" ? roadmap.value : null,
    roadmapError: roadmap.status === "fulfilled" || roadmapMissing ? null
      : roadmap.reason instanceof RoadmapFormatError ? roadmap.reason.message : describe(roadmap.reason),
    deployPending: pending.status === "fulfilled" ? pending.value.count : null,
    deployMode: pending.status === "fulfilled" ? pending.value.mode : "unknown",
    // App link: ORCH_APP_URLS > roadmap.json app; never on this dashboard's own card.
    // '대시보드 열기': ORCH_APP_URLS → roadmap.json app → 저장소 Website(homepage) 순서. Website는 운영 배포 뒤 PM이 넣는다(NEW_PROJECT 1장 11번).
    app: isSelf ? null : appFromEnv(repo, env) ?? (roadmap.status === "fulfilled" ? roadmap.value.app : null) ?? (homepage.status === "fulfilled" ? homepage.value : null),
    deployEvery: sw.status === "fulfilled" ? sw.value.deployEvery : 10,
    patchNotes: notes.status === "fulfilled" ? notes.value : null,
    patchNotesError: notes.status === "fulfilled" || notesMissing ? null
      : notes.reason instanceof PatchNotesFormatError ? notes.reason.message : describe(notes.reason),
    isSelf,
  };
  const until = limits.length ? Math.max(...limits) : null;
  if (until !== null && view.usage) limitedUsage.set(view.usage, until);
  return { view, complete, limitedUntil: until };
}

/** 몫이 찬 읽기에서 나온 사용량 기록 → 풀리는 시각. 그 결과를 다시 보여 주는 동안 낡은 사용량 때문에 GitHub에 묻지 않게 한다. */
const limitedUsage = new WeakMap<UsageView, number>();

/**
 * If the usage snapshot is stale, ask GitHub to run usage.yml now (best effort, throttled by the last run's start time).
 * GitHub often skips scheduled runs, so opening the dashboard is what keeps usage current.
 */
export async function refreshUsageIfStale(repo: string, usage: UsageView | null | undefined, env: Env, nowMs = Date.now(), f: Fetch = fetch): Promise<UsageRefresh> {
  if (!usageStale(usage, nowMs)) return "fresh";
  if (usage && nowMs < (limitedUsage.get(usage) ?? 0)) return "unavailable";
  return requestUsageRun(repo, env, nowMs, USAGE_RETRY_MS, f);
}

/** Manual refresh button: run usage.yml now unless one started in the last 2 minutes. */
export const USAGE_MANUAL_GAP_MS = 2 * 60_000;

export async function requestUsageRun(repo: string, env: Env, nowMs = Date.now(), minGapMs = USAGE_MANUAL_GAP_MS, f: Fetch = fetch): Promise<UsageRefresh> {
  const token = writeToken(env);
  if (!token) return "unavailable";
  try {
    const j = (await call(f, token, "GET", `/repos/${repo}/actions/workflows/usage.yml/runs?per_page=1`)) as { workflow_runs?: { created_at?: string }[] };
    const last = Date.parse(j.workflow_runs?.[0]?.created_at ?? "");
    if (Number.isFinite(last) && nowMs - last < minGapMs) return "running";
    await call(f, token, "POST", `/repos/${repo}/actions/workflows/usage.yml/dispatches`, { ref: "main" });
    return "requested";
  } catch {
    return "unavailable";
  }
}

/**
 * Write one switch variable, then wake the engine so held work resumes now (best effort).
 * Save failure throws (GitHubError; 503 = no write token); saved but wake failed → { woke: false }.
 */
/** One repository variable's value (server only), or null when it does not exist. Needs the write token. */
export async function readVariable(repo: string, name: string, env: Env, f: Fetch = fetch): Promise<string | null> {
  const token = writeToken(env);
  if (!token) throw new GitHubError(503, "ORCH_GITHUB_TOKEN not configured");
  try {
    const j = (await call(f, token, "GET", `/repos/${repo}/actions/variables/${name}`)) as { value?: unknown } | null;
    return typeof j?.value === "string" ? j.value : null;
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
}

/** Create or update one repository variable without waking the engine (unlike writeSwitch). */
export async function writeVariable(repo: string, name: string, value: string, env: Env, f: Fetch = fetch): Promise<void> {
  const token = writeToken(env);
  if (!token) throw new GitHubError(503, "ORCH_GITHUB_TOKEN not configured");
  try {
    await call(f, token, "PATCH", `/repos/${repo}/actions/variables/${name}`, { name, value });
  } catch (e) {
    if (!(e instanceof GitHubError && e.status === 404)) throw e;
    await call(f, token, "POST", `/repos/${repo}/actions/variables`, { name, value });
  }
}

export async function writeSwitch(repo: string, name: string, value: string, env: Env, f: Fetch = fetch): Promise<{ woke: boolean }> {
  const token = writeToken(env);
  if (!token) throw new GitHubError(503, "ORCH_GITHUB_TOKEN not configured");
  try {
    await call(f, token, "PATCH", `/repos/${repo}/actions/variables/${name}`, { name, value });
  } catch (e) {
    if (!(e instanceof GitHubError && e.status === 404)) throw e;
    await call(f, token, "POST", `/repos/${repo}/actions/variables`, { name, value });
  }
  try {
    await call(f, token, "POST", `/repos/${repo}/actions/workflows/orchestrator.yml/dispatches`, { ref: "main" });
    return { woke: true };
  } catch {
    return { woke: false };
  }
}

export type ApproveResult = { ok: true; issue: number } | { ok: false; error: "not_pending" | "plan_changed" };

/**
 * Approve a pending plan: re-read the Issue + comments, check it with the same rule as the dashboard
 * (parsePendingPlan: owner-authored, open, '[plan]', no orch:* label, valid plan JSON) and that its hash
 * still matches what the admin saw, then add the 'orch:go' label once. 사람이 멈춰 둔 계획(orch:human)이면 그 라벨을 먼저 뗀다 —
 * 승인 버튼은 사람이 다시 시킨 것이고, 엔진은 이 라벨이 있으면 시작하지 않는다(2.265.0). Throws GitHubError (503 = no write token).
 */
export async function approvePlan(repo: string, issue: number, hash: string, env: Env, f: Fetch = fetch): Promise<ApproveResult> {
  const token = writeToken(env);
  if (!token) throw new GitHubError(503, "ORCH_GITHUB_TOKEN not configured");
  const [i, comments] = await Promise.all([
    call(f, token, "GET", `/repos/${repo}/issues/${issue}`) as Promise<PlanIssue>,
    call(f, token, "GET", `/repos/${repo}/issues/${issue}/comments?per_page=100`) as Promise<PlanComment[]>,
  ]);
  const plan = i && i.number === issue ? parsePendingPlan(repo, i, Array.isArray(comments) ? comments : []) : null;
  if (!plan) return { ok: false, error: "not_pending" };
  if (plan.hash !== hash) return { ok: false, error: "plan_changed" };
  if (personHeld(i)) {
    try { await call(f, token, "DELETE", `/repos/${repo}/issues/${issue}/labels/${encodeURIComponent(HOLD_LABEL)}`); }
    catch (e) { if (!(e instanceof GitHubError && e.status === 404)) throw e; }   // 그새 이미 떼어짐
  }
  await call(f, token, "POST", `/repos/${repo}/issues/${issue}/labels`, { labels: ["orch:go"] });
  return { ok: true, issue };
}

export const MAX_IDEA_TITLE = 80;
export type IdeaInput = { ok: true; title: string; body: string } | { ok: false; error: "bad_title" | "bad_body" };

/** Title 1~80 chars after trim, single line; body 0~4000 chars (missing/null = empty). */
export function checkIdea(title: unknown, body: unknown): IdeaInput {
  const t = typeof title === "string" ? title.trim() : "";
  if (!t || t.length > MAX_IDEA_TITLE || /[\r\n]/.test(t)) return { ok: false, error: "bad_title" };
  const b = body === undefined || body === null ? "" : body;
  if (typeof b !== "string" || b.length > MAX_MINE) return { ok: false, error: "bad_body" };
  return { ok: true, title: t, body: b };
}

export type CreateIdeaResult = { ok: true; issue: number; url: string | null } | { ok: false; error: "bad_title" | "bad_body" };

/** Register one idea: validate, then a single POST of an '[idea] 항목' Issue. Throws GitHubError (503 = no write token). */
export async function createIdea(repo: string, title: unknown, body: unknown, env: Env, f: Fetch = fetch): Promise<CreateIdeaResult> {
  const input = checkIdea(title, body);
  if (!input.ok) return input;
  const token = writeToken(env);
  if (!token) throw new GitHubError(503, "ORCH_GITHUB_TOKEN not configured");
  const r = (await call(f, token, "POST", `/repos/${repo}/issues`, { title: `${IDEA_PREFIX} ${input.title}`, body: input.body })) as { number?: number; html_url?: string } | null;
  return { ok: true, issue: typeof r?.number === "number" ? r.number : 0, url: typeof r?.html_url === "string" ? r.html_url : null };
}

export { describe as describeGitHubError };

// ---------------------------------------------------------------- Claude weekly lock (엔진 2.103.0, weeklyLock.ts)

/** 잠금 %(허브 라벨)와 저장소별 사용량 메모(허브·시험장·등록된 저장소). 못 읽은 곳은 건너뜀. */
export async function readWeeklyLock(repos: readonly string[], env: Env, f: Fetch = fetch): Promise<{ capRaw: string; readings: WeekReading[] }> {
  const token = readToken(env);
  if (!token) return { capRaw: "", readings: [] };
  const all = [...new Set([HUB_REPO, SANDBOX_REPO, ...repos])];
  const label = async (repo: string, name: string) => {
    try { return ((await call(f, token, "GET", `/repos/${repo}/labels/${encodeURIComponent(name)}`)) as { description?: string } | null)?.description ?? ""; }
    catch { return ""; }
  };
  const [capRaw, ...memos] = await Promise.all([label(HUB_REPO, WEEKLY_CAP_LABEL), ...all.map((r) => label(r, WEEKLY_MEMO_LABEL))]);
  return { capRaw: capRaw.trim(), readings: memos.map(parseWeekMemo).filter((r): r is WeekReading => !!r) };
}

async function putLabel(f: Fetch, token: string, repo: string, name: string, description: string): Promise<void> {
  try {
    await call(f, token, "PATCH", `/repos/${repo}/labels/${encodeURIComponent(name)}`, { description });
  } catch (e) {
    if (!(e instanceof GitHubError && e.status === 404)) throw e;
    await call(f, token, "POST", `/repos/${repo}/labels`, { name, color: "ededed", description });
  }
}

/** 잠금 %를 허브에 저장(value = capValue 결과)하고 모든 저장소 엔진을 깨운다 — 잠금이 풀렸으면 대기 중인 작업이 이어지게. */
export async function writeWeeklyCap(value: string, repos: readonly string[], env: Env, f: Fetch = fetch): Promise<{ woke: string[] }> {
  const token = writeToken(env);
  if (!token) throw new GitHubError(503, "ORCH_GITHUB_TOKEN not configured");
  await putLabel(f, token, HUB_REPO, WEEKLY_CAP_LABEL, value);
  const woke: string[] = [];
  await Promise.all(repos.map(async (r) => {
    try { await call(f, token, "POST", `/repos/${r}/actions/workflows/orchestrator.yml/dispatches`, { ref: "main" }); woke.push(r); } catch { /* 다음 순찰이 이어감 */ }
  }));
  return { woke };
}

/** 상황판 실시간 확인 값을 허브 메모에 남긴다(엔진이 같은 값으로 판정하게). 쓰기 토큰 없으면 안 씀. */
export async function writeWeekMemo(r: WeekReading, env: Env, f: Fetch = fetch): Promise<boolean> {
  const token = writeToken(env);
  if (!token) return false;
  try { await putLabel(f, token, HUB_REPO, WEEKLY_MEMO_LABEL, weekMemo(r)); return true; } catch { return false; }
}
