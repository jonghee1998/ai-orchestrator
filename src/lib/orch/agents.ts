import type { AiJob, OrchRun, Switches } from "./model";
import { jobName } from "./workName";

// 지금 어느 AI가 무슨 일을 하는지. 순수 함수만(I/O 없음).
// 만들기는 Sonnet, 검수는 Codex가 하고(엔진 switches.mjs의 SEATS), 꺼져 있으면 차례로 다음 모델이 한다(NEXT와 같은 차례).
// 하던 일은 스위치를 꺼도 끝까지 가므로, 일하는 중에 스위치를 바꾸면 화면과 실제가 다를 수 있다.

export type AgentId = "sonnet" | "opus" | "fable" | "codex" | "user";
/** name: 화면에 보여 주는 작업 이름(workName.ts). goal: 계획 목표, 계획 밖 AI 작업은 실행 이름. */
export interface AgentItem { repo: string; number: number; url: string; goal: string; name: string; step: number | null; total: number; activity: string; label?: string }
/** off: this AI is OFF in every repo whose switches were read (user: always false). */
export interface AgentRow { agent: AgentId; off: boolean; items: AgentItem[] }

export const AGENT_ORDER: AgentId[] = ["sonnet", "opus", "fable", "codex", "user"];

type ModelId = Exclude<AgentId, "user">;
const NEXT: Record<ModelId, ModelId[]> = { fable: ["fable", "opus", "sonnet"], opus: ["opus", "sonnet"], sonnet: ["sonnet", "opus"], codex: ["codex", "opus", "sonnet"] };
/** 바라는 모델이 꺼져 있거나 한도·로그인 탓에 못 쓰면(out) 차례로 다음 것. 모두 안 되면 하던 일이므로 바라던 모델. */
export const workingModel = (want: ModelId, sw: Pick<Switches, ModelId>, out: ModelId[] = []): ModelId => NEXT[want].find((m) => sw[m] && !out.includes(m)) ?? want;

/** Engine default when switches could not be read: everything on. */
const DEFAULT_SWITCHES: Switches = { sonnet: true, opus: true, fable: true, codex: true, paused: false, auto: false, codexDev: true };

const ACTIVITY: Partial<Record<OrchRun["status"], { activity: string; want: ModelId }>> = { implementing: { activity: "구현 중", want: "sonnet" }, fixing: { activity: "수정 중", want: "sonnet" }, reviewing: { activity: "검수 중", want: "codex" } };

export function activeAgents(runs: OrchRun[], switchesByRepo: Record<string, Switches | null>,
  jobs: (AiJob & { repo: string })[] = [], out: ModelId[] = []): AgentRow[] {
  const rows: AgentRow[] = AGENT_ORDER.map((agent) => ({ agent, off: false, items: [] }));
  const byId = (id: AgentId) => rows.find((r) => r.agent === id)!;

  for (const r of runs) {
    const base = { repo: r.repo, number: r.number, url: r.url, goal: r.goal, name: r.name, step: r.step, total: r.total };
    if (r.waits || r.status === "blocked") { byId("user").items.push({ ...base, activity: r.waits ?? r.statusLabel }); continue; }
    const doing = ACTIVITY[r.status];
    if (r.held || !doing) continue;
    byId(workingModel(doing.want, switchesByRepo[r.repo] ?? DEFAULT_SWITCHES, out)).items.push({ ...base, activity: doing.activity });
  }

  // 카드 밖 AI 작업(실험실 설계·판정, 브리프, 아이디어 검토 등).
  for (const j of jobs) {
    byId(workingModel(j.agent, switchesByRepo[j.repo] ?? DEFAULT_SWITCHES, out)).items.push({ repo: j.repo, number: 0, url: j.url, goal: j.title, name: jobName(j.title, j.activity), step: null, total: 0, activity: j.activity, label: "Actions" });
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
