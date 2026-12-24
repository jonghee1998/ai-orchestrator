// 30일 동안 안 쓴 도구 = 뺄 후보 (엔진 2.24.0). 결정적, AI 호출 없음. 모든 등록 프로젝트 공통(허브 주간 회고가 돌림).
// 근거: 스텝 PR 본문의 '### 도구 사용 (자동 기록)' 줄(tools.mjs formatTools — "스킬: `a`, `b`", "보조 에이전트: `x`").
// 기록은 2.20.0(2026-12-11 07:54Z)부터라, 기록이 쌓인 기간과 설치 뒤 기간이 모두 30일 이상인 도구만 판정한다.
// 후보는 '제안'일 뿐이다. 빼는 건 사용자가 정한다(회고 Issue에 목록만 남김).
import { client } from "./github.mjs";
import { stepBodyOf } from "./one-pr.mjs";

export const UNUSED_DAYS = 30;
/** 도구 사용 기록(엔진 2.20.0)이 시작된 때. 이보다 앞 기간은 기록이 없어 '안 씀'으로 보지 않는다. */
export const RECORD_START = "2026-12-11T07:54:00Z";
const DAY = 24 * 3600 * 1000;
/** 스텝 PR의 표식. 2.252.0: 그대로 최종 PR이 된 스텝 PR(one-pr.mjs)은 이름이 orch-was-run으로 바뀌어 있다. 본문을 셀 때는 stepBodyOf로 스텝 몫만. */
export const STEP_PR_RE = /<!-- orch-(?:was-)?run:\d+:\d+ -->/;

/** PR 본문 → { skills, agents } (도구 사용 줄이 없으면 null). */
export function parseToolLine(body) {
  const b = String(body ?? "");
  const at = b.indexOf("### 도구 사용 (자동 기록)");
  if (at < 0) return null;
  const line = b.slice(at).split("\n").slice(1).find((l) => l.trim()) ?? "";
  const pick = (label) => {
    const m = new RegExp(`${label}:\\s*([^|]*)`).exec(line);
    return m ? [...m[1].matchAll(/`([^`]{1,60})`/g)].map((x) => x[1]) : [];
  };
  return { skills: pick("스킬"), agents: pick("보조 에이전트").filter((a) => a !== "general") };
}

/** 스텝 PR 목록(본문·created_at) → { skills: {이름: 횟수}, agents: {…}, prs: 기록이 있는 PR 수 }. */
export function countUses(prs, sinceIso) {
  const skills = {}, agents = {};
  let n = 0;
  for (const p of prs ?? []) {
    if (sinceIso && String(p.created_at ?? "") < sinceIso) continue;
    if (!STEP_PR_RE.test(String(p.body ?? ""))) continue;
    const t = parseToolLine(stepBodyOf(p.body));
    if (!t) continue;
    n++;
    for (const s of t.skills) skills[s] = (skills[s] ?? 0) + 1;
    for (const a of t.agents) agents[a] = (agents[a] ?? 0) + 1;
  }
  return { skills, agents, prs: n };
}

/**
 * installed: [{ kind: "skill"|"agent", name, installedAt(ISO|null) }]
 * → { candidates: [{kind,name,since}], watching: [{kind,name,days}], used: [{kind,name,count}] }
 * 판정 기간 시작 = max(지금-30일, 설치일, 기록 시작). 그 기간이 30일이 안 되면 '지켜보는 중'.
 */
export function unusedTools({ installed, uses, nowMs, days = UNUSED_DAYS, recordStart = RECORD_START }) {
  const out = { candidates: [], watching: [], used: [] };
  const from = nowMs - days * DAY;
  for (const t of installed ?? []) {
    const count = (t.kind === "agent" ? uses?.agents : uses?.skills)?.[t.name] ?? 0;
    if (count) { out.used.push({ kind: t.kind, name: t.name, count }); continue; }
    const start = Math.max(Date.parse(recordStart), t.installedAt ? Date.parse(t.installedAt) : 0);
    if (start > from) out.watching.push({ kind: t.kind, name: t.name, days: Math.max(0, Math.floor((nowMs - start) / DAY)) });
    else out.candidates.push({ kind: t.kind, name: t.name, since: new Date(Math.max(start, from)).toISOString() });
  }
  return out;
}

/** 한 저장소: 설치 목록(contents API) + 설치일(그 경로의 가장 오래된 커밋) + 지난 30일 스텝 PR. */
export async function loadToolUsage(token, repo, nowMs, days = UNUSED_DAYS) {
  const gh = client(token, repo);
  const since = new Date(nowMs - days * DAY).toISOString();
  const installed = [];
  const list = async (p) => (await gh.get(`/contents/${p}`, { allow404: true })) ?? [];
  for (const e of await list(".claude/skills")) if (e.type === "dir") installed.push({ kind: "skill", name: e.name, path: e.path });
  for (const e of await list(".claude/agents")) if (e.type === "file" && e.name.endsWith(".md")) installed.push({ kind: "agent", name: e.name.replace(/\.md$/, ""), path: e.path });
  for (const t of installed) {
    try {
      const cs = await gh.get(`/commits?path=${encodeURIComponent(t.path)}&per_page=100`);
      // 100개를 넘으면 가장 오래된 커밋을 못 봐서 '오래전 설치'로 본다(판정 대상).
      t.installedAt = Array.isArray(cs) && cs.length && cs.length < 100 ? cs.at(-1)?.commit?.committer?.date ?? null : null;
    } catch { t.installedAt = null; }
  }
  const prs = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh.get(`/pulls?state=all&sort=created&direction=desc&per_page=100&page=${page}`);
    if (!Array.isArray(batch) || !batch.length) break;
    prs.push(...batch.map((p) => ({ body: p.body, created_at: p.created_at })));
    if (batch.at(-1).created_at < since || batch.length < 100) break;
  }
  return { repo, ...unusedTools({ installed, uses: countUses(prs, since), nowMs, days }) };
}

/** 회고 본문 절. 후보·지켜보는 중이 모두 없으면 "". */
export function unusedSection(results) {
  const rows = (results ?? []).filter((r) => r && (r.candidates?.length || r.watching?.length || r.error));
  if (!rows.length) return "";
  const name = (t) => `${t.kind === "agent" ? "에이전트" : "스킬"} \`${t.name}\``;
  return [
    `### ${UNUSED_DAYS}일 동안 안 쓴 도구 (뺄 후보)`,
    "엔진이 스텝 PR의 도구 사용 기록으로 셉니다. 후보는 제안일 뿐이고, 빼는 건 사용자가 정합니다.",
    ...rows.map((r) => `- **${r.repo}**: ${r.error ? `(${r.error})` : [
      r.candidates?.length ? `뺄 후보 ${r.candidates.map(name).join(", ")}` : "",
      r.watching?.length ? `지켜보는 중 ${r.watching.map((t) => `${name(t)}(${t.days}일째)`).join(", ")}` : "",
    ].filter(Boolean).join(" · ")}`),
  ].join("\n");
}
