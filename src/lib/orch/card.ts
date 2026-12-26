// 새 엔진(허브 engine/)의 할 일 카드 → 상황판의 작업 한 줄. 상태는 저장소 소유자가 단 댓글 하나(engine/state.mjs)에 있다.
import { createHash } from "node:crypto";
import past from "./past-plans.json";
import { HOLD_LABEL, STATUS_LABEL, type IssueLike, type OrchRun, type OrchStatus } from "./model";
import { workName } from "./workName";

export interface CardComment { body?: string | null; user?: { login?: string } | null }
interface CardState { phase: string; round?: number; pr?: number; until?: number; sent?: number; held?: number; end?: number; cost?: number; ask?: { kind?: string; at?: number }; log?: string[] }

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
    pr: null, finalPr: p.finalPr, retries: p.retries, held: null, waits: null, reason: null, updatedAt: p.at, needsUser: false, next: "없음", phase: p.phase,
  };
}

const iso = (ms: number | undefined) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/** 엔진이 여쭌 것(ask.kind)마다: 어디쯤인가, 이름표, 까닭 한 줄. 엔진이 내는 이름은 scripts/card-samples.json에 모두 있다. */
const ASK: Record<string, { status: OrchStatus; label: string; why: string; quote?: true }> = {
  card: { status: "waiting", label: "카드 고칠 곳 확인", why: "카드에 고칠 곳이 있어 시작하지 않았어요" },
  before: { status: "waiting", label: "시작 전 확인", why: "저장된 것의 모양이 바뀌는 일이라 만들기 전에 여쭤요" },
  stop: { status: "blocked", label: "답을 기다림", why: "만들다가 여쭐 것이 생겼어요", quote: true },
  rise: { status: "blocked", label: "일이 커져 확인", why: "카드에 적은 것보다 큰 일이 되어 여쭤요", quote: true },
  stuck: { status: "blocked", label: "나아지지 않아 멈춤", why: "이어서 해도 나아지지 않아 방향을 여쭤요" },
  big: { status: "blocked", label: "더 할지 확인", why: "지금까지 가장 컸던 일만큼 써서 더 할지 여쭤요" },
  final: { status: "finalizing", label: "합치기 확인 대기", why: "되돌리기 어려운 일이라 합치기 전에 여쭤요" },
};
const PHOTO = { status: "finalizing", label: "사진 확인 대기", why: "바뀐 화면 사진을 보고 합칠지 여쭤요" } as const;
const WORK: Record<string, (s: CardState) => OrchStatus> = {
  make: (s) => ((s.round ?? 1) > 1 ? "fixing" : "implementing"), check: () => "reviewing", settle: () => "finalizing",
};

type Seen = Pick<OrchRun, "status" | "statusLabel" | "held" | "waits" | "reason" | "next"> & { approve?: true };
const plain = (status: OrchStatus, next: string, o: Partial<Seen> = {}): Seen => ({ status, statusLabel: STATUS_LABEL[status], held: null, waits: null, reason: null, next, ...o });
const unknown = (name: string | undefined) => plain("blocked", "채팅에서 확인", { statusLabel: `모르는 상태 ${name}`, reason: "상황판이 모르는 카드 상태예요" });

/** 라벨과 상태 댓글로 지금 모습을 정하는 단 한 곳. 순서는 엔진 desk.mjs의 decide와 같다. */
function look(s: CardState | null, has: (label: string) => boolean, closed: boolean, nowMs: number): Seen {
  if (closed && has("orch:done")) return plain("done", "없음");
  if (closed || has("orch:cancel")) return plain("cancelled", "없음");
  const last = s?.log?.at(-1) ?? null, live = s && !["done", "cancelled"].includes(s.phase) ? s : null;   // 다시 연 카드는 처음부터
  if (live?.phase === "ask") {
    const kind = live.ask?.kind, ask = kind === "final" && has("orch:screen-review") ? PHOTO : ASK[kind ?? ""];
    if (!ask) return unknown(kind);
    if (has("orch:go") || (kind === "final" && has("orch:screen-ok"))) return plain(ask.status === "finalizing" ? "finalizing" : "waiting", "곧 이어서 진행", { statusLabel: "답을 받음" });
    const asked = "quote" in ask && last?.startsWith("여쭤봄: ") ? `: ${last.slice(5)}` : "";
    return plain(ask.status, "채팅에서 답하면 이어서 진행", { statusLabel: ask.label, waits: ask.label, reason: `${ask.why}${asked}` });
  }
  if (has(HOLD_LABEL)) return plain("blocked", "채팅에서 다시 하라고 하면 이어서 진행", { statusLabel: "사용자가 멈춤", waits: "멈춤 확인 필요", reason: "사용자가 멈춘 카드예요" });
  if (!has("orch:run") || !live) {   // 아직 일하는 중이 아니다
    if (!has("orch:run") && !has("orch:go")) return plain("waiting", live ? "승인하면 멈춘 데부터 이어서 진행" : "승인하면 시작", { statusLabel: live ? "멈춘 뒤 시작 안 함" : "승인 대기", approve: true });
    const held = live?.held ? last : null;   // 스위치나 주간 잠금에 걸리면 엔진이 까닭을 적어 둔다
    return plain("waiting", held ? "풀리면 자동으로 시작" : "차례가 되면 자동으로 시작", held ? { held, statusLabel: `대기 · ${STATUS_LABEL.waiting}` } : {});
  }
  const status = WORK[live.phase]?.(live);
  if (!status) return unknown(live.phase);
  if (typeof live.until === "number" && live.until > nowMs) return plain(status, "Claude 한도가 풀리면 자동으로 이어감", { held: "Claude 사용량 한도", statusLabel: `대기 · ${STATUS_LABEL[status]}` });
  return plain(status, "자동 진행 중");
}

export function parseCardRun(repo: string, issue: IssueLike, comments: CardComment[], nowMs: number = Date.now()): OrchRun | null {
  const owner = repo.split("/")[0];
  if (issue.pull_request || !isCard(issue) || issue.user?.login !== owner) return null;
  const s = cardState(comments, owner), labels = new Set((issue.labels ?? []).map((l) => l?.name));
  const { approve, ...seen } = look(s, (l) => labels.has(l), issue.state === "closed", nowMs), { status } = seen;
  const name = workName({ title: (issue.title ?? "").replace(/^\s*\[카드\]\s*/, ""), goal: `카드 #${issue.number}` });
  const passed = status === "done";
  return {
    repo, number: issue.number, url: issue.html_url, goal: name, name, ...seen,
    step: 1, nowSteps: ["implementing", "reviewing", "fixing"].includes(status) ? [1] : [], total: 1, passed: passed ? 1 : 0,
    steps: [{ id: 1, title: name, state: passed ? "passed" : status === "waiting" || status === "cancelled" ? "pending" : "current", checks: [] }],
    pr: s?.pr ?? null, finalPr: s?.pr ?? null, retries: Math.max(0, (s?.round ?? 1) - 1),
    updatedAt: iso(s?.end ?? s?.ask?.at ?? (s?.sent || s?.held)), needsUser: seen.waits !== null || status === "blocked", phase: null,
    ...(approve ? { approve: cardHash(issue) } : {}),
  };
}
