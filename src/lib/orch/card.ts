// 새 엔진(허브 engine/)의 할 일 카드 → 상황판의 작업 한 줄. 상태는 저장소 소유자가 단 댓글 하나(engine/state.mjs)에 있다.
import { createHash } from "node:crypto";
import { HOLD_LABEL, STATUS_LABEL, type IssueLike, type OrchRun, type OrchStatus, type ShowKind } from "./model";
import { workName } from "./workName";

export interface CardComment { body?: string | null; user?: { login?: string } | null }
interface CardState { phase: string; round?: number; pr?: number; until?: number; sent?: number; held?: number; end?: number; cost?: number; t0?: number; waited?: number; answers?: Record<string, unknown>; ask?: { kind?: string; at?: number }; log?: string[] }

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

const iso = (ms: number | undefined) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/** 엔진이 여쭌 것(ask.kind)마다: 어디쯤인가, 이름표, 까닭 한 줄, 그림의 단계 id(at). 엔진이 내는 이름은 scripts/card-samples.json에 모두 있다. */
const ASK: Record<string, { status: OrchStatus; label: string; why: string; at: string; quote?: true }> = {
  card: { status: "waiting", label: "카드 고칠 곳 확인", why: "카드에 고칠 곳이 있어 시작하지 않았어요", at: "check" },
  before: { status: "waiting", label: "시작 전 확인", why: "저장된 것의 모양이 바뀌는 일이라 만들기 전에 여쭤요", at: "before" },
  stop: { status: "blocked", label: "답을 기다림", why: "만들다가 여쭐 것이 생겼어요", at: "make", quote: true },
  rise: { status: "blocked", label: "일이 커져 확인", why: "카드에 적은 것보다 큰 일이 되어 여쭤요", at: "make", quote: true },
  stuck: { status: "blocked", label: "나아지지 않아 멈춤", why: "이어서 해도 나아지지 않아 방향을 여쭤요", at: "make" },
  big: { status: "blocked", label: "더 할지 확인", why: "지금까지 가장 컸던 일만큼 써서 더 할지 여쭤요", at: "make" },
  final: { status: "finalizing", label: "합치기 확인 대기", why: "되돌리기 어려운 일이라 합치기 전에 여쭤요", at: "final" },
};
const PHOTO = { status: "finalizing", label: "사진 확인 대기", why: "바뀐 화면 사진을 보고 합칠지 여쭤요", at: "final" } as const;
/** 일하는 단계(state.phase)마다: 상태, 그림의 단계 id. 검수는 길에 없으면 자동 검사(ci)로 본다(figure.ts의 cellOf). */
const WORK: Record<string, { status: (s: CardState) => OrchStatus; at: string }> = {
  make: { status: (s) => ((s.round ?? 1) > 1 ? "fixing" : "implementing"), at: "make" },
  check: { status: () => "reviewing", at: "review" },
  settle: { status: () => "finalizing", at: "merge" },
};

type Seen = Pick<OrchRun, "status" | "statusLabel" | "held" | "waits" | "reason" | "next" | "at" | "show"> & { approve?: true };
const plain = (status: OrchStatus, next: string, show: ShowKind, at: string | null, o: Partial<Seen> = {}): Seen => ({ status, statusLabel: STATUS_LABEL[status], held: null, waits: null, reason: null, next, show, at, ...o });
const unknown = (name: string | undefined) => plain("blocked", "채팅에서 확인", "unknown", null, { statusLabel: `모르는 상태 ${name}`, reason: "상황판이 모르는 카드 상태예요" });

/** 라벨과 상태 댓글로 지금 모습을 정하는 단 한 곳. 순서는 엔진 desk.mjs의 decide와 같다. */
function look(s: CardState | null, has: (label: string) => boolean, closed: boolean, nowMs: number): Seen {
  if (closed && has("orch:done")) return plain("done", "없음", "work", null);
  if (closed || has("orch:cancel")) return plain("cancelled", "없음", "work", null);
  const last = s?.log?.at(-1) ?? null, live = s && !["done", "cancelled"].includes(s.phase) ? s : null;   // 다시 연 카드는 처음부터
  if (live?.phase === "ask") {
    const kind = live.ask?.kind, ask = kind === "final" && has("orch:screen-review") ? PHOTO : ASK[kind ?? ""];
    if (!ask) return unknown(kind);
    if (has("orch:go") || (kind === "final" && has("orch:screen-ok"))) return plain(ask.status === "finalizing" ? "finalizing" : "waiting", "곧 이어서 진행", "got", ask.at, { statusLabel: "답을 받음" });
    const asked = "quote" in ask && last?.startsWith("여쭤봄: ") ? `: ${last.slice(5)}` : "";
    return plain(ask.status, "채팅에서 답하면 이어서 진행", "ask", ask.at, { statusLabel: ask.label, waits: ask.label, reason: `${ask.why}${asked}` });
  }
  if (has(HOLD_LABEL)) return plain("blocked", "채팅에서 다시 하라고 하면 이어서 진행", "stop", live ? WORK[live.phase]?.at ?? null : null, { statusLabel: "사용자가 멈춤", waits: "멈춤 확인 필요", reason: "사용자가 멈춘 카드예요" });
  if (!has("orch:run") || !live) {   // 아직 일하는 중이 아니다
    if (!has("orch:run") && !has("orch:go")) return plain("waiting", live ? "승인하면 멈춘 데부터 이어서 진행" : "승인하면 시작", "approve", "check", { statusLabel: live ? "멈춘 뒤 시작 안 함" : "승인 대기", approve: true });
    const held = live?.held ? last : null;   // 스위치나 주간 잠금에 걸리면 엔진이 까닭을 적어 둔다
    return plain("waiting", held ? "풀리면 자동으로 시작" : "차례가 되면 자동으로 시작", "queue", "check", held ? { held, statusLabel: `대기 · ${STATUS_LABEL.waiting}` } : {});
  }
  const work = WORK[live.phase];
  if (!work) return unknown(live.phase);
  const status = work.status(live);
  if (typeof live.until === "number" && live.until > nowMs) return plain(status, "Claude 한도가 풀리면 자동으로 이어감", "limit", work.at, { held: "Claude 사용량 한도", statusLabel: `대기 · ${STATUS_LABEL[status]}` });
  return plain(status, "자동 진행 중", "work", work.at);
}

/** 카드가 일을 시작했나: 막대에 지금 칸을 칠하는지(시작 전이면 모두 빈 칸). */
const begun = (show: ShowKind) => !["approve", "queue", "unknown"].includes(show);

const KEYS = [["see", "보이는 것"], ["do", "하는 일"], ["store", "저장된 것"], ["risk", "되돌리기 어려운 것"]] as const;
/** 이 일의 유형(see·do·store·risk 가운데 '예'인 것). 상태의 answers가 먼저, 없으면 카드 본문의 '네 답'. 읽을 수 없으면 null. */
function kindsOf(s: CardState | null, body: string | null | undefined): string[] | null {
  const a = s?.answers;
  if (a && typeof a === "object") return KEYS.map(([k]) => k).filter((k) => a[k] === true);
  const text = (body ?? "").replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "");
  const sec = /^#{2,4}\s*네 답\s*$([\s\S]*?)(?=^#{2,4}\s|(?![\s\S]))/m.exec(text)?.[1];
  if (!sec) return null;
  const yes: string[] = [];
  for (const [k, name] of KEYS) {
    const m = new RegExp(`^\\s*[-*]\\s+${name}\\s*[:：]\\s*(예|아니오)`, "m").exec(sec);
    if (!m) return null;
    if (m[1] === "예") yes.push(k);
  }
  return yes;
}

/** 일한 시간(분). 엔진 state.mjs의 spent와 같다: (끝난 때, 물은 때, 멈춘 때, 지금 가운데 맞는 것) − t0 − waited. 시작 때를 모르면 null. */
function minutesOf(s: CardState | null, nowMs: number): number | null {
  if (typeof s?.t0 !== "number" || !Number.isFinite(s.t0)) return null;
  const to = [s.end, s.ask?.at, s.held].find((x) => typeof x === "number" && Number.isFinite(x)) ?? nowMs;
  return Math.max(0, (to - s.t0 - (typeof s.waited === "number" ? s.waited : 0)) / 60_000);
}

export function parseCardRun(repo: string, issue: IssueLike, comments: CardComment[], nowMs: number = Date.now()): OrchRun | null {
  const owner = repo.split("/")[0];
  if (issue.pull_request || !isCard(issue) || issue.user?.login !== owner) return null;
  const s = cardState(comments, owner), labels = new Set((issue.labels ?? []).map((l) => l?.name));
  const { approve, ...seen } = look(s, (l) => labels.has(l), issue.state === "closed", nowMs), { status } = seen;
  const name = workName({ title: (issue.title ?? "").replace(/^\s*\[카드\]\s*/, ""), goal: `카드 #${issue.number}` });
  const passed = status === "done", started = begun(seen.show) && !!s;
  return {
    repo, number: issue.number, url: issue.html_url, goal: name, name, ...seen,
    step: 1, nowSteps: ["implementing", "reviewing", "fixing"].includes(status) ? [1] : [], total: 1, passed: passed ? 1 : 0,
    steps: [{ id: 1, title: name, state: passed ? "passed" : status === "waiting" || status === "cancelled" ? "pending" : "current", checks: [] }],
    pr: s?.pr ?? null, finalPr: s?.pr ?? null, retries: Math.max(0, (s?.round ?? 1) - 1),
    updatedAt: iso(s?.end ?? s?.ask?.at ?? (s?.sent || s?.held)), needsUser: seen.waits !== null || status === "blocked",
    kinds: kindsOf(s, issue.body), minutes: started ? minutesOf(s, nowMs) : null, cost: started && typeof s?.cost === "number" ? s.cost : null,
    log: started ? (s?.log ?? []).filter((l) => typeof l === "string").slice(-5) : [],
    ...(approve ? { approve: cardHash(issue) } : {}),
  };
}
