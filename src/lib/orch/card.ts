// 새 엔진(허브 engine/)의 할 일 카드 → 상황판의 작업 한 줄. 상태는 저장소 소유자가 단 댓글 하나(engine/state.mjs)에 있다.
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

const iso = (ms: number | undefined) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

export function parseCardRun(repo: string, issue: IssueLike, comments: CardComment[], nowMs: number = Date.now()): OrchRun | null {
  if (issue.pull_request || !isCard(issue)) return null;
  const s = cardState(comments, repo.split("/")[0]);
  const labels = new Set((issue.labels ?? []).map((l) => l?.name));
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
  const passed = status === "done";
  return {
    repo, number: issue.number, url: issue.html_url, goal: name, name, status,
    statusLabel: screenWait ? "사진 확인 대기" : limited ? `대기 · ${STATUS_LABEL[status]}` : status === "blocked" ? "답을 기다림" : STATUS_LABEL[status],
    step: 1, nowSteps: ["implementing", "reviewing", "fixing"].includes(status) ? [1] : [], total: 1, passed: passed ? 1 : 0,
    steps: [{ id: 1, title: name, state: passed ? "passed" : status === "waiting" || status === "cancelled" ? "pending" : "current", checks: [], model: "opus", task: null }],
    pr: s?.pr ?? null, finalPr: s?.pr ?? null, retries: Math.max(0, (s?.round ?? 1) - 1), maxRetries: 3, planModel: null,
    held: limited ? "Claude 사용량 한도" : null, screenWait, lanes: null, lanesError: null,
    reason: status === "blocked" ? "카드에 적어 둔 물음의 답을 기다려요" : null,
    mark: { codexAsked: false, claudeAsked: true, codexFailed: false, impl: "claude", dispatchedAt: null },   // 새 엔진은 만들기도 검수도 Claude Opus
    updatedAt: iso(s?.end ?? s?.ask?.at ?? s?.sent),
    needsUser: status === "blocked" || screenWait !== null,
    next: status === "done" || status === "cancelled" ? "없음"
      : status === "waiting" ? "orch:go 라벨을 붙이면 시작"
      : screenWait ? "카드의 사진을 보고 orch:screen-ok 라벨을 붙이면 반영"
      : status === "blocked" ? "카드에 답을 적고 orch:human을 뗀 뒤 orch:go 붙이기"
      : limited ? "Claude 한도가 풀리면 자동으로 이어감" : "자동 진행 중",
    phase: null,
  };
}
