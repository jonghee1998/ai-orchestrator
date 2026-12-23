#!/usr/bin/env node
// Claude 주간 사용량 기록 (엔진 2.103.0). 잠금 판정은 weekly-lock.mjs·core.mjs.
//   node scripts/orch/weekly-record.mjs <claude-execution-output.json 또는 usage.jsonl>
//     → 실행 기록의 마지막 rate_limit_event(7일 사용률·초기화 시각)를 이 저장소 라벨 orch:claude-week 설명에 남김(BOT_PAT).
//       Claude 단계가 끝난 뒤에 돌아서 AI는 토큰을 보지 못한다. 실패해도 워크플로를 멈추지 않는다(기록용).
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import * as C from "./core.mjs";
import { countApi } from "./github.mjs";
import { events } from "./limit.mjs";

const API = "https://api.github.com";

/** 실행 기록(JSON 배열 또는 줄마다 JSON) → 마지막 rate_limit_event의 7일 창 {pct, resetsAt} 또는 null. */
export function weekFromTranscript(text) {
  let w = null;
  for (const e of events(text)) {
    const s = e?.type === "rate_limit_event" ? e.rate_limit_info?.unifiedWindows?.seven_day : null;
    if (s && typeof s.utilization === "number" && Number.isFinite(s.utilization) && typeof s.resetsAt === "number" && s.resetsAt > 0) {
      w = { pct: Math.round(s.utilization * 1000) / 10, resetsAt: new Date(s.resetsAt * 1000).toISOString() };
    }
  }
  return w;
}

/** 이 저장소 라벨에 사용량 메모를 쓴다. 기록이 없으면 아무것도 안 함. */
export async function recordWeek(text, env = process.env, { fetchFn = fetch, nowMs = Date.now() } = {}) {
  const w = weekFromTranscript(text);
  if (!w) return { wrote: false, why: "기록 없음" };
  const token = env.BOT_PAT;
  if (!token || !env.GITHUB_REPOSITORY) return { wrote: false, why: "토큰 없음" };
  const description = C.weekMemo({ ...w, checkedAt: new Date(nowMs).toISOString() });
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "orch-weekly-lock", Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const base = `${API}/repos/${env.GITHUB_REPOSITORY}/labels`;
  let res = countApi(token, await fetchFn(`${base}/${encodeURIComponent(C.WEEKLY_MEMO_LABEL)}`, { method: "PATCH", headers, body: JSON.stringify({ description }) }));
  if (res.status === 404) res = countApi(token, await fetchFn(base, { method: "POST", headers, body: JSON.stringify({ name: C.WEEKLY_MEMO_LABEL, color: "ededed", description }) }));
  return { wrote: res.ok, why: res.ok ? description : `HTTP ${res.status}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  let text = "";
  try { if (file && fs.existsSync(file)) text = fs.readFileSync(file, "utf8"); } catch { /* 없음 */ }
  recordWeek(text).then((r) => console.log(`[weekly-record] ${r.wrote ? r.why : `안 씀 (${r.why})`}`)).catch((e) => console.log(`[weekly-record] 실패: ${e.message}`));
}
