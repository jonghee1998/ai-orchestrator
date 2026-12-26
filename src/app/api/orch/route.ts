// Orchestrator engine status + ON/OFF switches for the mobile dashboard.
//   GET  (read)          → runs and switches for every repo in ORCH_REPOS
//   POST (admin + CSRF)  → { repo, key, value } writes one ORCH_* repository variable and wakes the engine
//                          { key, value, scope: "all" } writes it to every configured repo (one failure does not stop
//                          the rest) → 200 { ok: every repo saved, results: [{ repo, saved, woke, error? }] }
//                          { action: "refresh-usage" } reads Claude usage live now (ORCH_CLAUDE_TOKEN) and runs usage.yml
//                          in every configured repo (2-minute throttle) for Codex
//                          → ok: any usage.yml request not unavailable, Claude live ok, or Codex live ok (codexLive)
// GET also carries claudeLive: a live Claude read cached 60 s (null when ORCH_CLAUDE_TOKEN is not set), and
// canRefreshUsage: the 지금 확인 button works with either a GitHub write token or ORCH_CLAUDE_TOKEN.
// GET also carries codexLive: a live Codex read with the dashboard's own Codex login (60 s cache, null when it
// cannot store one). { action: "codex-login-start" } / { action: "codex-login-poll", deviceAuthId, userCode }
// run that login (device code, admin only) — see src/lib/orch/codexLive.ts.
//                          { action: "approve", repo, issue, hash } re-checks a card that has not started and adds 'orch:go'
//                          { action: "idea", repo, title, body } creates one '[idea] title' Issue (title 1~80, body ≤4000)
//                          { action: "claude-cap", value: 10|20|…|100 } Claude 주간 사용량 잠금 %를 허브에 저장하고 엔진을 깨움(2.103.0).
//                          그 주 초기화 시각까지만 유효 — 지나면 엔진·화면 모두 기본 50%. 10단위가 아니면 400 bad_cap.
// GET also carries weeklyLock: { cap, stored, reading, locked, capUntil } — 엔진과 같은 규칙(weeklyLock.ts ↔ engine/switches.mjs).
// GET reads each repo through a 60-second per-repo cache (repoCache.ts); every repos[i] carries readAt (ms, when the read
// that produced it started). GET ?fresh=1 bypasses that cache and the Codex live cache. Every POST past auth and body
// checks clears this instance's repo cache before answering. 보장 범위: 같은 인스턴스는 쓰기 뒤 모든 GET 이 새로 읽고,
// 인스턴스가 여러 개면 다른 인스턴스 캐시는 최대 60초 남는다(쓰기를 한 화면은 ?fresh=1 과 저장소별 readAt 으로 보완).
// The engine (GitHub Actions) reads the same variables before every new dispatch, so OFF is enforced
// even when this app is down.
import { NextResponse } from "next/server";
import { authorize } from "@/lib/session/guard";
import { requireRead, NOSTORE } from "../_auth";
import { switchChange } from "@/lib/orch/model";
import { dashboardRepos } from "@/lib/orch/registry";
import { applySwitchAll } from "@/lib/orch/switchAll";
import { claudeLive, claudeToken } from "@/lib/orch/liveUsage";
import { codexLive, pollDeviceLogin, startDeviceLogin } from "@/lib/orch/codexLive";
import { GitHubError, approveCard, checkIdea, createIdea, describeGitHubError, readToken, readWeeklyLock, refreshUsageIfStale, requestUsageRun, writeSwitch, writeToken, writeWeekMemo, writeWeeklyCap } from "@/lib/orch/github";
import { pickWeekReading, validCap, weeklyLockView, type WeekReading, type WeeklyLockView } from "@/lib/orch/weeklyLock";
import type { ClaudeLiveView } from "@/lib/orch/model";
import { clearRepoCache, readRepoCached, readWeeklyLockCached } from "@/lib/orch/repoCache";
import { awaitWeekMemoIdle, syncWeekMemo } from "@/lib/orch/weekMemoSync";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: Request): Promise<Response> {
  const denied = requireRead(req);
  if (denied) return denied;
  const repos = dashboardRepos(process.env);
  if (!repos.length || !readToken(process.env)) return NextResponse.json({ mode: "unconfigured" }, { headers: NOSTORE });
  const fresh = new URL(req.url).searchParams.get("fresh") === "1";
  const [views, live, codex, week] = await Promise.all([
    Promise.all(repos.map(async (r) => {
      const { view: v, readAt } = await readRepoCached(r, process.env, { force: fresh });
      // Outside the cache: a stale usage snapshot still asks for a usage.yml run on every GET.
      return v.usage ? { ...v, readAt, usageRefresh: await refreshUsageIfStale(r, v.usage, process.env) } : { ...v, readAt };
    })),
    claudeLive(process.env),
    fresh ? codexLive(process.env, true) : codexLive(process.env),
    readWeeklyLockCached(repos, process.env, { force: fresh }),
  ]);
  const weeklyLock = await weeklyLockWithLive(week, live);
  return NextResponse.json(
    { mode: "live", generatedAt: new Date().toISOString(), canWrite: Boolean(writeToken(process.env)), canRefreshUsage: Boolean(writeToken(process.env) || claudeToken(process.env)), repos: views, claudeLive: live, codexLive: codex, weeklyLock },
    { headers: NOSTORE },
  );
}

/** 실시간 Claude 값 → 주간 기록. GET 화면과 claude-cap 저장이 같은 변환을 쓴다. */
function liveWeekReading(live: ClaudeLiveView | null): WeekReading | null {
  const s = live?.ok ? live.sevenDay : null;
  return live?.ok && s && typeof s.pct === "number" && s.resetsAt ? { pct: s.pct, resetsAt: s.resetsAt, checkedAt: live.checkedAt } : null;
}

/**
 * 유효한 실시간 값을 허브 메모에 맞출지(2.104.6). null = 유효한 실시간 값 없음.
 * skip 없음 = 써야 함(메모 없음, 또는 실시간이 더 새롭고 값이 다름) · "same" = 메모와 값이 같음 · "newer" = 메모가 같거나 더 새롭고 값이 다름(덮지 않음).
 * reading 은 항상 실시간 값 그대로(재시도 횟수 기준 = 실시간 checkedAt). memo = 본 메모(best): 같은 값의 더 새 메모 시각은
 * syncWeekMemo 가 실제로 쓸 때만 반영해 메모 시각을 되돌리지 않는다(Codex 지적, run 666 수정 2회차).
 */
function liveMemoDecision(liveReading: WeekReading | null, readings: WeekReading[]): { reading: WeekReading; skip?: "same" | "newer"; memo?: WeekReading } | null {
  if (!liveReading || !pickWeekReading([liveReading])) return null;
  const best = pickWeekReading(readings);
  if (!best) return { reading: liveReading };
  const same = liveReading.pct === best.pct && Date.parse(liveReading.resetsAt) === Date.parse(best.resetsAt);
  if (same) return { reading: liveReading, skip: "same", memo: best };
  if (Date.parse(liveReading.checkedAt) > Date.parse(best.checkedAt)) return { reading: liveReading, memo: best };
  return { reading: liveReading, skip: "newer", memo: best };
}

/** 실시간 Claude 값(있으면)을 메모들에 더해 잠금 상태를 만든다. 실시간 값이 메모보다 새롭고 다르면 허브 메모도 고쳐 엔진이 같은 값으로 판정하게(실패하면 다음 GET 에서 다시 — weekMemoSync.ts). */
async function weeklyLockWithLive(week: { capRaw: string; readings: WeekReading[] }, live: ClaudeLiveView | null): Promise<WeeklyLockView> {
  const liveReading = liveWeekReading(live);
  const d = liveMemoDecision(liveReading, week.readings);
  // skip 이 있어도 부른다: 최신 확인 시각을 등록하고, 이 프로세스가 앞서 쓴 낡은 값이 있으면 메모를 다시 맞춘다. 결과는 화면에 쓰지 않는다.
  if (d) await syncWeekMemo(d.reading, (x) => writeWeekMemo(x, process.env), { skip: d.skip, memo: d.memo });
  return weeklyLockView(week.capRaw, liveReading ? [...week.readings, liveReading] : week.readings);
}

export async function POST(req: Request): Promise<Response> {
  const auth = authorize(req.method, req.headers, "admin");
  if (!auth.ok) return NextResponse.json({ error: auth.status === 503 ? "auth_unconfigured" : "unauthorized", reason: auth.reason }, { status: auth.status, headers: NOSTORE });
  const raw = await req.text();
  // An idea body may be 4000 chars (JSON-escaped up to 6 chars each); every other action stays under 2 KB.
  if (raw.length > 32_768) return NextResponse.json({ error: "too_large" }, { status: 413, headers: NOSTORE });
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw); } catch { return NextResponse.json({ error: "bad_request" }, { status: 400, headers: NOSTORE }); }
  if (b?.action !== "idea" && raw.length > 2048) return NextResponse.json({ error: "too_large" }, { status: 413, headers: NOSTORE });
  try {
    return await handleAction(b);
  } finally {
    clearRepoCache(); // every write path (success, failure or throw) drops this instance's repo cache before answering
  }
}

async function handleAction(b: Record<string, unknown>): Promise<Response> {
  if (b?.action === "idea") {
    const repo = typeof b.repo === "string" ? b.repo : "";
    if (!dashboardRepos(process.env).includes(repo)) return NextResponse.json({ error: "unknown_repo" }, { status: 400, headers: NOSTORE });
    const input = checkIdea(b.title, b.body);
    if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400, headers: NOSTORE });
    if (!writeToken(process.env)) return NextResponse.json({ error: "write_unconfigured" }, { status: 503, headers: NOSTORE });
    try {
      const r = await createIdea(repo, input.title, input.body, process.env);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400, headers: NOSTORE });
      return NextResponse.json({ ok: true, issue: r.issue, url: r.url }, { headers: NOSTORE });
    } catch (e) {
      const cfg = e instanceof GitHubError && e.status === 503;
      return NextResponse.json({ error: cfg ? "write_unconfigured" : "github_error", detail: describeGitHubError(e) }, { status: cfg ? 503 : 502, headers: NOSTORE });
    }
  }
  if (b?.action === "refresh-usage") {
    const repos = dashboardRepos(process.env);
    const [live, codex] = await Promise.all([claudeLive(process.env, true), codexLive(process.env, true)]);
    if (!writeToken(process.env)) {
      if (live?.ok) return NextResponse.json({ ok: true, claudeLive: live, results: [] }, { headers: NOSTORE });
      return NextResponse.json({ error: "write_unconfigured", claudeLive: live }, { status: 503, headers: NOSTORE });
    }
    const results = await Promise.all(repos.map(async (r) => ({ repo: r, result: await requestUsageRun(r, process.env) })));
    return NextResponse.json({ ok: results.some((x) => x.result !== "unavailable") || !!live?.ok || !!codex?.ok, results, claudeLive: live, codexLive: codex }, { headers: NOSTORE });
  }
  if (b?.action === "claude-cap") {
    const pct = validCap(b.value);
    if (pct == null) return NextResponse.json({ error: "bad_cap" }, { status: 400, headers: NOSTORE });
    if (!writeToken(process.env)) return NextResponse.json({ error: "write_unconfigured" }, { status: 503, headers: NOSTORE });
    const repos = dashboardRepos(process.env);
    const [week, live] = await Promise.all([readWeeklyLock(repos, process.env), claudeLive(process.env)]);
    const liveReading = liveWeekReading(live);
    // GET 과 같은 규칙으로 한 번만 고른다. 저장 문자열 헬퍼는 Date.now() 를 다시 평가해 경계에서 7일 대체가 날 수 있어 쓰지 않는다.
    const pick = pickWeekReading(liveReading ? [...week.readings, liveReading] : week.readings);
    if (!pick) return NextResponse.json({ error: "week_unknown" }, { status: 503, headers: NOSTORE });
    const stored = `${pct}@${new Date(Date.parse(pick.resetsAt)).toISOString()}`;
    // 2.104.6: 엔진을 깨우기 전에 실시간 값을 허브 메모에 맞춘다. 실패해도 저장·깨우기는 한다. 값이 없어도 진행 중인 메모 쓰기는 기다린다.
    let memo: "written" | "already" | "skipped" | "failed" = "skipped";
    const d = liveMemoDecision(liveReading, week.readings);
    if (d) {
      const o = await syncWeekMemo(d.reading, (x) => writeWeekMemo(x, process.env), { skip: d.skip, memo: d.memo });
      memo = o === "written" ? "written" : o === "reused" ? "already" : o === "failed" ? "failed" : "skipped";
    }
    // 이 요청의 쓰기가 끝나는 동안 들어온 더 새 쓰기(다른 GET)도 끝난 뒤에 cap 저장·엔진 깨우기를 한다.
    // 이 요청의 쓰기가 끝나는 동안 들어온 더 새 쓰기(다른 GET)도 끝난 뒤에 cap 저장·엔진 깨우기를 한다.
    await awaitWeekMemoIdle();
    try {
      const r = await writeWeeklyCap(stored, repos, process.env);
      return NextResponse.json({ ok: true, cap: pct, stored, woke: r.woke, memo }, { headers: NOSTORE });
    } catch (e) {
      return NextResponse.json({ error: "github_error", detail: describeGitHubError(e) }, { status: 502, headers: NOSTORE });
    }
  }
  if (b?.action === "codex-login-start" || b?.action === "codex-login-poll") {
    if (!writeToken(process.env)) return NextResponse.json({ error: "write_unconfigured" }, { status: 503, headers: NOSTORE });
    if (b.action === "codex-login-start") {
      const r = await startDeviceLogin();
      return NextResponse.json(r, { status: r.ok ? 200 : 502, headers: NOSTORE });
    }
    const id = typeof b.deviceAuthId === "string" ? b.deviceAuthId : "";
    const code = typeof b.userCode === "string" ? b.userCode : "";
    if (!/^[\w.-]{1,200}$/.test(id) || !/^[\w-]{1,32}$/.test(code)) return NextResponse.json({ error: "bad_request" }, { status: 400, headers: NOSTORE });
    const r = await pollDeviceLogin(id, code, process.env);
    return NextResponse.json(r, { status: r.ok ? 200 : 502, headers: NOSTORE });
  }
  if (b?.action === "approve") {
    const repo = typeof b.repo === "string" ? b.repo : "";
    if (!dashboardRepos(process.env).includes(repo)) return NextResponse.json({ error: "unknown_repo" }, { status: 400, headers: NOSTORE });
    const issue = b.issue;
    if (typeof issue !== "number" || !Number.isSafeInteger(issue) || issue <= 0) return NextResponse.json({ error: "bad_issue" }, { status: 400, headers: NOSTORE });
    if (typeof b.hash !== "string" || !/^[0-9a-f]{16}$/.test(b.hash)) return NextResponse.json({ error: "bad_hash" }, { status: 400, headers: NOSTORE });
    if (!writeToken(process.env)) return NextResponse.json({ error: "write_unconfigured" }, { status: 503, headers: NOSTORE });
    try {
      const r = await approveCard(repo, issue, b.hash, process.env);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409, headers: NOSTORE });
      return NextResponse.json({ ok: true, issue: r.issue }, { headers: NOSTORE });
    } catch (e) {
      const cfg = e instanceof GitHubError && e.status === 503;
      return NextResponse.json({ error: cfg ? "write_unconfigured" : "github_error", detail: describeGitHubError(e) }, { status: cfg ? 503 : 502, headers: NOSTORE });
    }
  }
  if (b?.scope !== undefined) {
    if (b.scope !== "all") return NextResponse.json({ error: "bad_scope" }, { status: 400, headers: NOSTORE });
    const repos = dashboardRepos(process.env);
    const check = switchChange(b.key, b.value);
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400, headers: NOSTORE });
    if (!writeToken(process.env)) return NextResponse.json({ error: "write_unconfigured" }, { status: 503, headers: NOSTORE });
    const out = await applySwitchAll(repos, b.key, b.value, (r, name, value) => writeSwitch(r, name, value, process.env), describeGitHubError);
    if (out.kind === "invalid") return NextResponse.json({ error: out.error }, { status: 400, headers: NOSTORE });
    return NextResponse.json({ ok: out.result.ok, results: out.result.results }, { headers: NOSTORE });
  }
  const repo = typeof b?.repo === "string" ? b.repo : "";
  if (!dashboardRepos(process.env).includes(repo)) return NextResponse.json({ error: "unknown_repo" }, { status: 400, headers: NOSTORE });
  const change = switchChange(b.key, b.value);
  if (!change.ok) return NextResponse.json({ error: change.error }, { status: 400, headers: NOSTORE });
  try {
    const r = await writeSwitch(repo, change.name, change.value, process.env);
    return NextResponse.json({ ok: true, name: change.name, value: change.value, woke: r.woke }, { headers: NOSTORE });
  } catch (e) {
    const cfg = e instanceof GitHubError && e.status === 503;
    return NextResponse.json({ error: cfg ? "write_unconfigured" : "github_error", detail: describeGitHubError(e) }, { status: cfg ? 503 : 502, headers: NOSTORE });
  }
}
