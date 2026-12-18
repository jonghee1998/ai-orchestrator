#!/usr/bin/env node
// Claude 주간 사용량 잠금 (엔진 2.103.0). 규칙(잠금 %·초기화 후 50%·10단위·낡은 기록 무시)은 core.mjs에 있고,
// 여기서는 기록을 읽기만 한다(쓰기는 weekly-record.mjs — 화면 테스트가 따라 읽는 진입점이 limit.mjs까지 끌고 가지 않게 나눔).
//   applyWeeklyLock(env)  — 엔진 진입점(main·gate·plan-*·pm-*·idea-review)이 맨 먼저 부른다:
//     등록된 모든 저장소 + 허브 + 시험장의 orch:claude-week 중 가장 최근 유효한 값과 허브 orch:claude-cap(잠금 %)을 읽어
//     env.ORCH_CLAUDE_LOCK 에 잠금 이유를 채운다(없으면 빈 값). readSwitches → gateReason 이 그 이유로 모든 새 작업을 멈춘다.
//     읽기 실패는 '잠금 안 함'(fail open): 진짜 한도에 닿으면 기존 한도 처리(claudeLimitedUntil·holdWork)가 맡는다.
//   시험장(orch-sandbox)만: .github/orch-test-switches.json 의 fakeClaudeWeek {pct, resetsAt}·claudeCap 으로 덮어 시험한다.
import { pathToFileURL } from "node:url";
import * as C from "./core.mjs";
import { SANDBOX_REPO, readTestSwitches } from "./test-switches.mjs";

export const HUB = "jonghee1998/ai-orchestrator";
const API = "https://api.github.com";

async function getJson(fetchFn, token, path, timeoutMs = 10_000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${API}${path}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "orch-weekly-lock", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: ac.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; } finally { clearTimeout(timer); }
}

/** 기록을 볼 저장소: 허브 + 시험장 + 등록된 프로젝트(허브 docs/projects.json). 목록을 못 읽어도 허브·시험장·자기 저장소는 본다. */
export async function lockRepos({ fetchFn = fetch, token, self } = {}) {
  const set = new Set([HUB, SANDBOX_REPO]);
  if (self) set.add(self);
  const f = await getJson(fetchFn, token, `/repos/${HUB}/contents/docs/projects.json?ref=main`);
  try {
    const reg = JSON.parse(Buffer.from(f?.content ?? "", "base64").toString("utf8"));
    for (const p of reg?.projects ?? []) if (typeof p?.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(p.repo)) set.add(p.repo);
  } catch { /* 목록 없음 — 기본 저장소만 */ }
  return [...set];
}

/** 지금 잠금 상태를 읽는다. @returns {{lock: string, cap: number, reading: object|null, capRaw: string}} */
export async function readWeeklyLock(env = {}, { fetchFn = fetch, nowMs = Date.now() } = {}) {
  const token = env.READ_TOKEN || env.GITHUB_TOKEN || env.GH_TOKEN || env.BOT_PAT || "";
  const repos = await lockRepos({ fetchFn, token, self: env.GITHUB_REPOSITORY });
  const label = encodeURIComponent(C.WEEKLY_MEMO_LABEL);
  const memos = await Promise.all(repos.map((r) => getJson(fetchFn, token, `/repos/${r}/labels/${label}`)));
  const readings = memos.map((l) => C.parseWeekMemo(l?.description)).filter(Boolean);
  const capLabel = await getJson(fetchFn, token, `/repos/${HUB}/labels/${encodeURIComponent(C.WEEKLY_CAP_LABEL)}`);
  let capRaw = String(capLabel?.description ?? "").trim();
  let reading = C.pickWeekReading(readings, nowMs);
  const t = readTestSwitches(env, nowMs);   // 시험장만
  if (t?.fakeClaudeWeek) reading = t.fakeClaudeWeek;
  if (t?.claudeCap) capRaw = C.capValue(t.claudeCap, t.until, nowMs) ?? capRaw;
  const cap = C.capFor(capRaw, nowMs);
  return { lock: C.weeklyLockReason(reading, cap, nowMs) ?? "", cap, reading, capRaw };
}

/**
 * 엔진 진입점이 맨 먼저 부른다. env.ORCH_CLAUDE_LOCK 을 채운다(이미 값이 있으면 — 테스트·상위 단계가 넘긴 경우 — 그대로 둠).
 * 2.103.0 사용자 결정: 잠긴 동안은 Claude·Codex 모두 새 작업을 멈춘다. 하던 작업 하나는 끝낸다 — opts.cmd가 FINISH_CMDS면 잠그지 않음.
 */
// 이미 시작한 작업을 마무리하는 단계(AI가 끝낸 결과 올리기·커밋). 잠금은 새 작업 시작만 막으므로 여기선 읽지 않는다 —
// 그 작업의 Claude 실행이 방금 기준을 넘겨도 결과를 버리지 않게(허브 #657 Codex 지적: pm-unblock publish가 끝난 진단을 버림).
export const FINISH_CMDS = new Set(["publish", "commit", "review-publish", "claude", "claude-prompt"]);

export async function applyWeeklyLock(env = process.env, opts = {}) {
  if (FINISH_CMDS.has(opts.cmd)) { env.ORCH_CLAUDE_LOCK = ""; return { lock: "", finishing: true }; }
  if (env.ORCH_CLAUDE_LOCK != null && env.ORCH_CLAUDE_LOCK !== "") return { lock: env.ORCH_CLAUDE_LOCK, skipped: true };
  try {
    const r = await readWeeklyLock(env, opts);
    env.ORCH_CLAUDE_LOCK = r.lock;
    console.log(`[weekly-lock] ${r.lock || `안 잠김 (잠금 ${r.cap}%, 지금 ${r.reading ? `${r.reading.pct}%` : "기록 없음"})`}`);
    return r;
  } catch (e) {
    env.ORCH_CLAUDE_LOCK = "";
    console.log(`[weekly-lock] 읽기 실패 — 잠그지 않음: ${e.message}`);
    return { lock: "", error: e.message };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd] = process.argv.slice(2);
  if (cmd === "show") {
    readWeeklyLock(process.env).then((r) => console.log(JSON.stringify(r)));
  } else {
    console.error("usage: weekly-lock.mjs show   (기록 쓰기는 weekly-record.mjs)");
    process.exit(2);
  }
}
