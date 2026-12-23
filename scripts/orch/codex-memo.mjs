// 2.206.0: 허브 usage.yml이 3시간마다 재는 실제 Codex 남은 양으로 모든 저장소의 한도 메모(라벨 orch:codex-limit)를 같게 맞춘다.
//   node scripts/orch/codex-memo.mjs <codex-limits.json>
// Codex 한도는 계정 하나인데 메모는 저장소마다 따로 적고 늦은 시각으로만 고쳤다. 12-19에 '12-25까지'로 적은 뒤 주간 한도가 일찍 새로 시작돼
// 허브·ai-teaching은 12-20·12-22에 Codex로 검수했는데, 퀀트는 같은 날 59번을 '한도'라며 Claude(Opus)로 돌렸다.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import * as C from "./core.mjs";
import { client } from "./github.mjs";

/**
 * 잰 값 → { until }(지금 쓸 수 있으면 null), 믿을 수 없으면 null.
 * 믿으려면: 읽기에 성공했고, 사용률이 숫자인 창이 하나는 있고, 못 쓰는 상태면 풀리는 시각을 안다(allowed:false인데 시각이 없거나 지났으면 모름).
 */
export function quotaUntil(quota, nowMs = Date.now()) {
  if (quota?.ok !== true) return null;
  if (C.fullWithoutReset(quota) || ![quota.fiveHour, quota.weekly].some((w) => Number.isFinite(w?.pct))) return null;
  const until = C.exhaustedUntil(quota, nowMs);
  return !until && C.quotaExhausted(quota, nowMs) ? null : { until };
}

/**
 * 저장소 한 곳의 메모를 어떻게 고치나 → 새 설명, 고칠 것이 없으면 null.
 * '로그인 없음' 메모는 그 저장소 열쇠 문제라 건드리지 않는다. 1분 안 차이는 같은 시각으로 본다.
 */
export function memoFix(label, until, nowMs = Date.now()) {
  const now = C.codexLimitMemo(label, nowMs);
  if (now && C.codexMemoWhy(label) === "login") return null;
  // 메모가 지났거나 없어도 '한도 없음'을 적는다: 도는 계획은 자기 상태에 더 늦은 옛 시각을 갖고 있을 수 있고, 적어 둬야 그것을 버린다(limitByMemo)
  if (!until) return label?.description === C.CODEX_FREE_DESC ? null : C.CODEX_FREE_DESC;
  return now && Math.abs(Date.parse(now) - Date.parse(until)) < 60_000 ? null : C.codexLimitDesc(until);
}

/** 메모를 맞출 저장소: 허브·프로젝트·시험장(2.219.0 — 시험장만 이틀 이른 옛 시각을 갖고 있었다). */
export const memoRepos = (reg) => [...new Set([reg?.hub, ...(reg?.projects ?? []).map((p) => p.repo), reg?.engine?.canaryRepo].filter(Boolean))];

/** 저장소마다 메모를 맞춘다. 한 곳이 실패해도 나머지는 계속(그 저장소는 예전처럼 스스로 부딪혀 알게 됨). */
export async function syncMemos({ gh, repos, quota, nowMs = Date.now(), log = console.log }) {
  const read = quotaUntil(quota, nowMs), done = [];
  if (!read) { log("[codex-memo] 잰 값이 없거나 풀리는 시각을 몰라 메모를 그대로 둠"); return done; }
  const { until } = read;
  for (const repo of repos) {
    const path = `/repos/${repo}/labels/${encodeURIComponent(C.CODEX_LIMIT_LABEL)}`;
    try {
      const label = await gh.get(path, { allow404: true });
      const description = memoFix(label, until, nowMs);
      if (!description) continue;
      if (label) await gh.patch(path, { description });
      else await gh.post(`/repos/${repo}/labels`, { name: C.CODEX_LIMIT_LABEL, color: "ededed", description });
      done.push(repo);
      log(`[codex-memo] ${repo}: ${description}`);
    } catch (e) { log(`[codex-memo] ${repo} 못 맞춤: ${e.status ?? e.message}`); }
  }
  return done;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let quota = null;
  try { quota = JSON.parse(fs.readFileSync(process.argv[2], "utf8")); } catch { /* 못 잼 */ }
  const reg = JSON.parse(fs.readFileSync("docs/projects.json", "utf8"));
  await syncMemos({ gh: client(process.env.BOT_PAT, reg.hub), repos: memoRepos(reg), quota });
}

/**
 * 2.213.0: 지금 이 저장소에서 Codex를 불러도 되나 — 스위치·로그인 열쇠·한도 메모(core.codexUsable)를 함께 본다. 워크플로의 Codex 단계는 준비 스크립트가
 * 이 답으로 낸 출력만 본다. 전에는 yml이 스위치만 봐서, 한도 메모가 12-26까지인데 12-22 밤부터 계획 쓰기 24번이 모두 Codex를 불러 실패했다.
 * 메모를 못 읽으면 부른다(예전과 같음 — 실패해도 Claude가 이어 함).
 */
export async function codexOpen(gh, sw, env = process.env, nowMs = Date.now()) {
  if (!sw?.codex || !C.hasCodexKey(env)) return false;   // 열쇠가 없는 저장소는 부를 수 없음(값 대신 ORCH_HAS_CODEX_KEY=yes|no)
  const label = await gh.get(`/labels/${encodeURIComponent(C.CODEX_LIMIT_LABEL)}`, { allow404: true }).catch(() => null);
  return C.codexUsable({ sw, hasKey: true, memoLabel: label, nowMs }).ok;
}
