// 새 엔진(허브 engine/)의 할 일 카드 → 상황판의 작업 한 줄. 상태는 저장소 소유자가 단 댓글 하나(engine/state.mjs)에 있다.
import { createHash } from "node:crypto";
import past from "./past-plans.json";
import { STATUS_LABEL, personHeld, type IssueLike, type OrchRun, type OrchStatus } from "./model";
import { workName } from "./workName";

export interface CardComment { body?: string | null; user?: { login?: string } | null }
interface CardState { phase: string; round?: number; pr?: number; until?: number; sent?: number; end?: number; cost?: number; ask?: { kind?: string; at?: number } }

const STATE_RE = /^<!-- orch-card (\{.*\}) -->/;
/** 카드 본문인가(다섯 칸 가운데 '지금 → 바뀐 뒤' 제목). 옛 계획에는 이 칸이 없다. */
export const isCard = (issue: { body?: string | null }): boolean => /^#{2,4}\s*지금\s*(→|->)\s*바뀐 뒤\s*$/m.test(issue.body ?? "");

/** 공개 저장소라 누구나 같은 모양의 댓글을 달 수 있으니 소유자 것만 믿는다. */
export function cardState(comments: CardComment[], owner: string): CardState | null {
  for (const c of [...comments].reverse()) {
    if (c.user?.login !== owner) continue;
    const m = STATE_RE.exec(c.body ?? "");
    if (!m) continue;
    try { const s = JSON.parse(m[1]) as CardState; if (typeof s?.phase === "string") return s; } catch { /* 깨진 상태는 없는 것으로 */ }
  }
  return null;
}

/** 카드 글이 그새 바뀌었는지 보는 값(승인할 때 견준다). */
const cardHash = (issue: { title?: string; body?: string | null }) => createHash("sha256").update(`${issue.title ?? ""}\n${issue.body ?? ""}`).digest("hex").slice(0, 16);

/** 옛 엔진이 끝낸 계획(12월 26일에 숫자를 뽑아 둔 파일). 로드맵 단계 옆에 끝난 번호를 보이는 데만 쓴다. */
export function pastRun(repo: string, issue: { number: number; html_url: string }): OrchRun | null {
  const p = (past as Record<string, { number: number; name: string; status: string; phase: string | null; steps: number; passed: number; retries: number; finalPr: number | null; at: string | null }[]>)[repo]?.find((x) => x.number === issue.number);
  return p?.status !== "done" ? null : {
    repo, number: p.number, url: issue.html_url, goal: p.name, name: p.name, status: "done", statusLabel: STATUS_LABEL.done, step: null, nowSteps: [], total: p.steps, passed: p.passed, steps: [],
    pr: null, finalPr: p.finalPr, retries: p.retries, maxRetries: 3, held: null, screenWait: null, reason: null, updatedAt: p.at, needsUser: false, next: "없음", phase: p.phase,
  };
}

const iso = (ms: number | undefined) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

export function parseCardRun(repo: string, issue: IssueLike, comments: CardComment[], nowMs: number = Date.now()): OrchRun | null {
  const owner = repo.split("/")[0];
  if (issue.pull_request || !isCard(issue) || issue.user?.login !== owner) return null;
  const s = cardState(comments, owner);
  const labels = new Set((issue.labels ?? []).map((l) => l?.name));
  const go = labels.has("orch:go") || labels.has("orch:run");
  const closed = issue.state === "closed", held = personHeld(issue), photo = !held && s?.phase === "ask" && s.ask?.kind === "photo";
  const status: OrchStatus = closed ? (labels.has("orch:done") ? "done" : "cancelled")
    : held ? "blocked"
    : !s ? "waiting"
    : photo ? "finalizing"
    : s.phase === "ask" ? "blocked"
    : s.phase === "check" ? "reviewing" : s.phase === "settle" ? "finalizing" : (s.round ?? 1) > 1 ? "fixing" : "implementing";
  const limited = !closed && typeof s?.until === "number" && s.until > nowMs && !photo && status !== "blocked";
  const screenWait = photo && !closed ? (labels.has("orch:screen-ok") ? "labeled" : "ask") : null;
  const name = workName({ title: (issue.title ?? "").replace(/^\s*\[카드\]\s*/, ""), goal: `카드 #${issue.number}` });
  const passed = status === "done", approve = status === "waiting" && !go;
  return {
    repo, number: issue.number, url: issue.html_url, goal: name, name, status,
    statusLabel: approve ? "승인 대기" : screenWait ? "사진 확인 대기" : limited ? `대기 · ${STATUS_LABEL[status]}` : status === "blocked" ? "답을 기다림" : STATUS_LABEL[status],
    step: 1, nowSteps: ["implementing", "reviewing", "fixing"].includes(status) ? [1] : [], total: 1, passed: passed ? 1 : 0,
    steps: [{ id: 1, title: name, state: passed ? "passed" : status === "waiting" || status === "cancelled" ? "pending" : "current", checks: [] }],
    pr: s?.pr ?? null, finalPr: s?.pr ?? null, retries: Math.max(0, (s?.round ?? 1) - 1), maxRetries: 3,
    held: limited ? "Claude 사용량 한도" : null, screenWait,
    reason: status === "blocked" ? "카드에 적어 둔 물음의 답을 기다려요" : null,
    updatedAt: iso(s?.end ?? s?.ask?.at ?? s?.sent),
    needsUser: status === "blocked" || screenWait !== null,
    next: status === "done" || status === "cancelled" ? "없음"
      : status === "waiting" ? (approve ? "승인하면 시작" : "차례가 되면 자동으로 시작")
      : screenWait ? "카드의 사진을 보고 orch:screen-ok 라벨을 붙이면 반영"
      : status === "blocked" ? "카드에 답을 적고 orch:human을 뗀 뒤 orch:go 붙이기"
      : limited ? "Claude 한도가 풀리면 자동으로 이어감" : "자동 진행 중",
    phase: null,
    ...(approve ? { approve: cardHash(issue) } : {}),
  };
}
