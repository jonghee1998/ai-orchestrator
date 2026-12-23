#!/usr/bin/env node
// Claude 주간 사용량 기록 (엔진 2.103.0). 잠금 판정은 weekly-lock.mjs·core.mjs.
//   node scripts/orch/weekly-record.mjs <claude-execution-output.json 또는 usage.jsonl>
//     → 실행 기록의 마지막 rate_limit_event(7일 사용률·초기화 시각)를 이 저장소 라벨 orch:claude-week 설명에 남김(BOT_PAT).
//     → 2.241.0: 그 실행이 Claude 사용량 한도로 끝났으면 풀리는 시각도 라벨 orch:claude-limit에 남긴다(지킴이가 그 시각에 순찰을 깨움).
//       Claude 단계가 끝난 뒤에 돌아서 AI는 토큰을 보지 못한다. 실패해도 워크플로를 멈추지 않는다(기록용).
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import * as C from "./core.mjs";
import { countApi } from "./github.mjs";
import { events, limitUntil } from "./limit.mjs";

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

/** 이 저장소 라벨 하나를 읽고 쓰는 손. 토큰·저장소를 모르면 null. */
function labelHand(env, fetchFn) {
  if (!env.BOT_PAT || !env.GITHUB_REPOSITORY) return null;
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "orch-weekly-lock", Authorization: `Bearer ${env.BOT_PAT}`, "Content-Type": "application/json" };
  const base = `${API}/repos/${env.GITHUB_REPOSITORY}/labels`;
  const send = async (method, url, body) => countApi(env.BOT_PAT, await fetchFn(url, { method, headers, body: JSON.stringify(body) }));
  return {
    read: async (name) => countApi(env.BOT_PAT, await fetchFn(`${base}/${encodeURIComponent(name)}`, { method: "GET", headers })),
    /** 설명을 바꾸고, 라벨이 없으면 만든다. */
    async write(name, description) {
      const res = await send("PATCH", `${base}/${encodeURIComponent(name)}`, { description });
      return res.status === 404 ? send("POST", base, { name, color: "ededed", description }) : res;
    },
  };
}

/** 이 저장소 라벨에 사용량 메모를 쓴다. 기록이 없으면 아무것도 안 함. */
export async function recordWeek(text, env = process.env, { fetchFn = fetch, nowMs = Date.now() } = {}) {
  const w = weekFromTranscript(text);
  if (!w) return { wrote: false, why: "기록 없음" };
  const hand = labelHand(env, fetchFn);
  if (!hand) return { wrote: false, why: "토큰 없음" };
  const description = C.weekMemo({ ...w, checkedAt: new Date(nowMs).toISOString() });
  const res = await hand.write(C.WEEKLY_MEMO_LABEL, description);
  return { wrote: res.ok, why: res.ok ? description : `HTTP ${res.status}` };
}

/**
 * 2.241.0: Claude를 부른 실행이 사용량 한도로 끝났으면 풀리는 시각을 저장소 라벨에 적는다 — 지킴이가 풀린 1분 뒤 순찰을 깨운다.
 * 전에는 구현·수정·스텝 검수만 적었다(main.mjs rememberClaudeLimit). 그래서 엔진 고침 검수·계획 쓰기가 한도에 걸리면
 * 풀린 뒤에도 다음 정기 순찰(최대 20분)을 기다렸다. 이 메모는 순찰을 깨우고 PM 진단 대기(main.mjs pmSeatWait)에도 쓰인다. 한도로 끝난 계획 감사·고치기를 언제 다시 부르는지는 G7 규칙 그대로다. 모든 Claude 단계 뒤에 도는 여기 한 곳에서 적으면 새 단계도 빠지지 않는다.
 */
export async function recordLimit(text, env = process.env, { fetchFn = fetch, nowMs = Date.now() } = {}) {
  const until = limitUntil(text, nowMs);
  if (!until) return { wrote: false, why: "한도 아님" };
  const hand = labelHand(env, fetchFn);
  if (!hand) return { wrote: false, why: "토큰 없음" };
  const got = await hand.read(C.CLAUDE_LIMIT_LABEL);
  if (!got.ok && got.status !== 404) return { wrote: false, why: `메모 읽기 HTTP ${got.status}` };   // 더 늦은 한도가 적혀 있는지 모르면 덮지 않는다
  const label = got.ok ? await got.json() : null;
  const w = weekFromTranscript(text), at = new Date(nowMs).toISOString();
  if (!C.claudeMemoNeedsUpdate(label, until, w && { ...w, checkedAt: at }, nowMs)) return { wrote: false, why: "이미 적힘" };
  const description = C.claudeLimitDesc(until, at);
  const res = await hand.write(C.CLAUDE_LIMIT_LABEL, description);
  return { wrote: res.ok, why: res.ok ? description : `HTTP ${res.status}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  let text = "";
  try { if (file && fs.existsSync(file)) text = fs.readFileSync(file, "utf8"); } catch { /* 없음 */ }
  // 하나가 실패해도 다른 하나는 적는다
  for (const [name, fn] of [["weekly-record", recordWeek], ["claude-limit", recordLimit]]) {
    await fn(text).then((r) => console.log(`[${name}] ${r.wrote ? r.why : `안 씀 (${r.why})`}`)).catch((e) => console.log(`[${name}] 실패: ${e.message}`));
  }
}
