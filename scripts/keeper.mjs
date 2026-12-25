// 순찰 지킴이 (허브 전용, 엔진 2.26.0). keeper.yml이 부른다.
// 2026-12-11 진단: GitHub 정기 실행(cron)이 프로젝트 순찰을 하루 72번 중 1~3번만 돌렸다(퀀트 12-02~11).
// 순찰이 거의 안 도니 놓친 이벤트·멈춘 run·대기 계획이 몇 시간씩 그대로 있었다.
// 그래서 허브에서 잡 하나가 6시간 가까이 깨어 있으면서 20분마다 등록된 모든 저장소의 순찰을 직접 깨운다:
//   - 등록부(docs/projects.json) 저장소마다 repository_dispatch(orch-patrol) — BOT_PAT(Contents 쓰기)로. 호출 파일 orchestrator.yml(새 엔진은 orch.yml)이 받는다.
//   - 허브의 canary.yml(20분마다)·retro.yml·health.yml·usage.yml(3시간마다)은 workflow_dispatch — GITHUB_TOKEN(actions: write)로.
//   끝나기 전에 keeper.yml을 스스로 다시 부르고, 매시 cron과 허브 순찰(G6)도 꺼진 지킴이를 다시 띄운다(어느 하나만 살아도 이어짐).
//   둘이 겹쳐 뜨면 번호가 큰 쪽이 바로 물러난다(동시 실행 그룹은 기다리는 실행을 취소로 남겨 회고 숫자를 흐리므로 쓰지 않음).
// 엔진 시험장은 깨우지 않는다(카나리가 깨울 때만 도는 곳).
// 3시간마다 프로젝트 호출 파일이 엔진(engine-stable)과 같은지 보고(새 엔진 프로젝트는 뺌), 다르면 허브에 [설정] Issue 하나(2.34.0).
//   node scripts/keeper.mjs          → 루프
//   KEEPER_ONCE=1 node scripts/keeper.mjs → 한 번만(수동 점검)
import fs from "node:fs";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { client, RUN_ACTIVE } from "./orch/github.mjs";
import { CLAUDE_LIMIT_LABEL, limitMemoAt } from "./orch/core.mjs";
import { readWeeklyLock } from "./orch/weekly-lock.mjs";
import { readTestSwitches, SANDBOX_REPO, TEST_FILE } from "./orch/test-switches.mjs";
import { projectCaller, usesNext } from "./engine-callers.mjs";
import { QUIET_UNTIL, DRIFT_MARK } from "./health.mjs";
import { kstWall } from "./orch/iso-time.mjs";   // 2.159.0 한국 시각 한 곳
import { SETUP_LABEL } from "./orch/setup-check.mjs";
import { LIMIT_MAX_MS } from "./orch/limit.mjs";

export const TICK_MIN = 20;          // 순찰 깨우기 간격
export const RUN_FOR_MIN = 340;      // 잡 시간 한도(6시간) 안에서 다음 지킴이에게 넘기는 시각
export const RETRO_EVERY = 9;        // 9번째 깨우기마다(3시간) 회고 따라잡기
export const PATROL_EVENT = "orch-patrol";
export { DRIFT_MARK };   // 2.88.0: health.mjs에서 정의(건강검진이 같은 차이를 두 번 알리지 않으려고 읽음)

/** 등록부 → 순찰을 깨울 저장소 목록(시험장 제외, 중복 제거). */
export function patrolRepos(registry) {
  const canary = registry?.engine?.canaryRepo;
  const out = [];
  for (const p of registry?.projects ?? []) if (p?.repo && p.repo !== canary && !out.includes(p.repo)) out.push(p.repo);
  return out;
}

/**
 * 2.145.0 한도 풀림 깨우기. 계획이 Claude 사용량 한도로 멈추면 엔진이 저장소 라벨 orch:claude-limit에 풀리는 시각을 적는다
 * (core.mjs claudeLimitDesc). 지킴이는 깨우기 사이에 LIMIT_POLL_MIN분마다 그 메모를 읽고, 풀리는 시각 LIMIT_MARGIN_SEC초 뒤에
 * 그 저장소 순찰을 바로 깨운다(순찰 R5가 대기를 풀고 다시 맡김). 2026-12-20 퀀트 #579: 02:10 KST에 풀렸는데 다음 깨우기를
 * 기다려 02:24에 이어짐(20분마다 깨우기라 평균 10분·최대 20분 늦음). 시험장도 한도 깨우기는 받는다(정기 깨우기는 안 함).
 */
export const LIMIT_POLL_MIN = 2;
export const LIMIT_MARGIN_SEC = 60;

/** 한도 메모를 볼 저장소: 정기 깨우기 대상 + 시험장. */
export function limitRepos(registry) {
  const out = patrolRepos(registry);
  const canary = registry?.engine?.canaryRepo;
  if (canary && !out.includes(canary)) out.push(canary);
  return out;
}

/**
 * 지금 깨울 저장소와 다음 깨울 시각.
 * @param memos {[repo]: ISO|null} 라벨에 적힌 풀리는 시각(지났어도 그대로)
 * @param woken Map repo → 이미 깨운 시각(같은 메모로 두 번 깨우지 않음)
 * 풀린 지 TICK_MIN분이 넘은 메모는 깨우지 않는다(그사이 정기 깨우기가 이미 돌았음 — 지킴이가 새로 떠도 옛 메모로 깨우지 않게).
 */
export function limitWakes(memos, woken, nowMs) {
  const due = [];
  let nextAt = null;
  for (const [repo, until] of Object.entries(memos ?? {})) {
    const t = Date.parse(until ?? "");
    if (!Number.isFinite(t) || woken?.get(repo) === until) continue;
    const at = t + LIMIT_MARGIN_SEC * 1000;
    if (at <= nowMs) { if (nowMs - at <= TICK_MIN * 60000) due.push({ repo, until }); }
    else if (at - nowMs <= LIMIT_MAX_MS) nextAt = nextAt == null ? at : Math.min(nextAt, at);
  }
  return { due, nextAt };
}

/** 다음에 깰 때까지 잘 시간(ms): 다음 정기 깨우기·다음 메모 읽기·다음 한도 풀림 중 가장 이른 것. */
export function sleepMs(nowMs, tickAt, nextAt) {
  const at = Math.min(tickAt, nowMs + LIMIT_POLL_MIN * 60000, nextAt ?? Infinity);
  return Math.max(1000, at - nowMs);
}

/** 저장소마다 한도 메모를 읽는다. 못 읽으면 그 저장소는 null(다음 읽기에 다시). */
export async function readLimitMemos(bot, repos) {
  const out = {};
  for (const repo of repos) {
    const l = await bot.get(`/repos/${repo}/labels/${encodeURIComponent(CLAUDE_LIMIT_LABEL)}`, { allow404: true }).catch(() => null);
    out[repo] = limitMemoAt(l);
  }
  return out;
}

/**
 * 2.146.0 주간 잠금 풀림 깨우기. 주간 잠금(core.weeklyLockReason — Claude 7일 사용량 ≥ 잠금 %)이 걸리면 계획이 '대기'로 멈추고,
 * 풀려도 순찰(R5)이 와야 이어 갔다(한도와 같은 20분 기다림, 12-20 11:04 KST부터 모든 프로젝트가 60% 잠금). 지킴이가
 * LIMIT_POLL_MIN분마다 엔진과 같은 판단(weekly-lock.mjs readWeeklyLock)으로 잠금을 읽고, 잠겨 있다가 풀리면 그 묶음 저장소를 바로 깨운다.
 *   - 주간 초기화: 잠긴 동안 초기화 시각 LIMIT_MARGIN_SEC초 뒤에 맞춰 깨어 읽음(1분 안).
 *   - 상황판에서 잠금 %를 올림: 다음 읽기(2분 안)에 풀림을 봄.
 * 묶음: 등록된 저장소는 같은 잠금. 시험장은 시험 스위치(fakeClaudeWeek·claudeCap)가 있을 때만 따로 읽는다(없으면 같은 묶음).
 * 읽기가 실패해 기록이 없을 때는 초기화 시각 전이면 풀렸다고 보지 않는다(엔진은 읽기 실패면 안 잠그지만, 깨우기는 헛걸음이 됨).
 */
export function lockLifts(prev, cur, nowMs) {
  const lifted = [];
  let nextAt = null;
  // 2.146.1: 앞에 있던 묶음이 이번에 없으면(시험장 시험 스위치가 끝나 프로젝트 묶음으로 합쳐짐) 프로젝트 묶음의 읽기로 판단한다.
  // 2.146.0은 사라진 묶음을 버려, 시험장 #925의 가짜 주간 잠금이 11:40에 풀렸는데 깨우지 않았다.
  const groups = [...new Set([...Object.keys(cur ?? {}), ...Object.keys(prev ?? {})])];
  for (const g of groups) {
    const c = cur?.[g] ?? cur?.projects;
    const p = prev?.[g];
    if (c?.lock) {
      const t = Date.parse(c.resetsAt ?? "");
      if (Number.isFinite(t)) { const at = t + LIMIT_MARGIN_SEC * 1000; if (at > nowMs && at - nowMs <= LIMIT_MAX_MS) nextAt = nextAt == null ? at : Math.min(nextAt, at); }
      continue;
    }
    if (!p?.lock) continue;
    const reset = Date.parse(p.resetsAt ?? "");
    if (c?.read || (Number.isFinite(reset) && nowMs >= reset)) lifted.push(g);
  }
  return { lifted, nextAt };
}

/** 묶음별 잠금 읽기. @returns {{[group]: {lock, resetsAt, read, repos}}} — read: 사용량 기록을 실제로 읽었나. */
export function lockReader({ registry, token, getSwitches, read = readWeeklyLock }) {
  const one = async (env, repos) => {
    const r = await read(env).catch(() => ({ lock: "", reading: null }));
    return { lock: r.lock || "", resetsAt: r.reading?.resetsAt ?? null, read: !!r.reading, repos };
  };
  return async (nowMs = Date.now()) => {
    const projects = patrolRepos(registry);
    const canary = registry?.engine?.canaryRepo;
    const base = { READ_TOKEN: token, GITHUB_REPOSITORY: registry.hub };
    const out = {};
    let sw = null;
    if (canary === SANDBOX_REPO && getSwitches) {
      const raw = await getSwitches().catch(() => null);
      const t = raw ? readTestSwitches({ GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: raw }, nowMs) : null;
      if (t?.fakeClaudeWeek || t?.claudeCap) sw = raw;
    }
    out.projects = await one(base, sw || !canary ? projects : [...projects, canary]);
    if (sw) out.sandbox = await one({ READ_TOKEN: token, GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: sw }, [canary]);
    return out;
  };
}

// 2.235.0: 몫이 다 찬 것으로 볼 남은 몫. 0만 보면 2분마다 읽는 사이에 다 찼다 풀린 것을 놓친다(12-24에 엔진 토큰은 1분에 70~130번 씀).
// 남은 몫은 줄기만 하므로, 이 아래를 보았다가 위로 오르면 한 시간 몫이 새로 생긴 것이다.
export const QUOTA_LOW = 300;

/** 깨우기 사이를 기다리며 한도 풀림·주간 잠금 풀림을 깨운다. tickAt이 되면 돌아간다. */
export async function waitForTick({ registry, bot, tickAt, woken, readLocks = null, locks = {}, log = console.log, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const repos = limitRepos(registry);
  const wake = async (repo, payload, why) => {
    try {
      await bot.post(`/repos/${repo}/dispatches`, { event_type: PATROL_EVENT, client_payload: payload });
      log(`keeper: ${why} → patrol ${repo} ok`);
    } catch (e) { console.log(`::warning::지킴이: ${repo} ${why} 깨우기 실패 — ${e.message}`); }
  };
  // 2.235.0: 엔진 토큰의 GitHub 시간당 몫이 다 차면 그사이 끝난 검수·CI의 신호가 모두 실패로 사라지고, 정기 깨우기도 같은 이유로 실패한다.
  // 12-24 퀀트 #748은 04:00에 검수를 통과하고 04:19:28에야 이어졌다 — 정기 깨우기가 몫이 풀린 직후에 온 것은 운이고, 몇 초만 일렀으면 20분을 더 기다렸다.
  // 남은 몫이 QUOTA_LOW 이하인 것을 한 번이라도 보았으면(정기 깨우기·메모·잠금 읽기 어디서든) 다시 많아진 것을 보자마자 모든 저장소의 순찰을 깨운다.
  while (now() < tickAt) {
    const memos = await readLimitMemos(bot, repos);
    if (bot.quotaLow <= QUOTA_LOW && bot.quota > QUOTA_LOW) {
      bot.quotaLow = Infinity;   // 깨우는 동안 또 다 차면 다음에 다시
      for (const repo of patrolRepos(registry)) await wake(repo, { quota: true }, "GitHub 시간당 몫 풀림");
    }
    const { due, nextAt } = limitWakes(memos, woken, now());
    for (const { repo, until } of due) {
      woken.set(repo, until);
      await wake(repo, { limit: until }, `Claude 한도 풀림(${until})`);
    }
    let lockAt = null;
    if (readLocks) {
      const cur = await readLocks(now());
      const r = lockLifts(locks.prev, cur, now());
      lockAt = r.nextAt;
      for (const g of r.lifted) for (const repo of (cur[g] ?? locks.prev?.[g])?.repos ?? []) await wake(repo, { weekly: g }, "주간 잠금 풀림");
      locks.prev = cur;
    }
    await sleep(sleepMs(now(), tickAt, Math.min(nextAt ?? Infinity, lockAt ?? Infinity)));
  }
}

/**
 * 2.145.0: 지킴이는 340분 동안 시작할 때의 코드로 돈다. 허브 main의 scripts/keeper.mjs가 바뀌면 다음 깨우기에서
 * 새 지킴이를 부르고 물러난다(전에는 지킴이 코드를 고쳐도 최대 6시간 옛 코드가 돌았음).
 */
export const blobSha = (text) => crypto.createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest("hex");
export async function keeperChanged(hub, localText) {
  const f = await hub.get(`/contents/scripts/keeper.mjs?ref=main`).catch(() => null);
  return !!(f?.sha && f.sha !== blobSha(localText));
}

/**
 * 2.80.0: 조용한 시간이 끝난 뒤 첫 깨우기(KST 08:00~08:19)인가. 건강검진은 3시간마다라 지킴이 시작 시각에 따라
 * 아침 첫 점검이 10시대로 밀렸다(2026-12-12: 19:50Z 시작 → 07:50 KST는 아직 조용한 시간, 다음은 10:50).
 * 08:29 cron은 GitHub이 자주 건너뛴다. 그래서 이 깨우기에 건강검진을 한 번 더 부른다(같은 날 두 번 알리지 않음은 decideNotify가 지킴).
 */
export const isMorningTick = (nowMs) => { const d = kstWall(nowMs); return !!d && d.getUTCHours() === QUIET_UNTIL && d.getUTCMinutes() < TICK_MIN; };

/** n번째(0부터) 깨우기에서 할 일. */
export function tickActions(n, repos, nowMs = null) {
  const acts = repos.map((repo) => ({ kind: "patrol", repo }));
  acts.push({ kind: "workflow", file: "canary.yml" });
  if (n % RETRO_EVERY === 0) acts.push({ kind: "workflow", file: "retro.yml" }, { kind: "workflow", file: "health.yml" }, { kind: "workflow", file: "usage.yml" });   // 2.47.0: 건강검진도 3시간마다. 2.219.0: 사용량도 — GitHub이 예약을 빠뜨려 12-20~23에 29번 중 11번만 돌았다
  else if (nowMs != null && isMorningTick(nowMs)) acts.push({ kind: "workflow", file: "health.yml" });   // 2.80.0: 아침 첫 깨우기
  return acts;
}

/** 한 번 깨우기. 실패는 모아서 돌려준다(한 저장소 실패가 나머지를 막지 않음). */
export async function tick({ n, registry, bot, hub, log = console.log, nowMs = null }) {
  const fails = [];
  const low = bot.quotaLow;   // 2.235.0: 이번에 모두 깨우면 그 앞에 몫이 다 찼던 것은 더 챙길 것이 없다. 하나라도 못 깨우면 되돌려 두어 풀릴 때 깨운다
  let missed = false;
  bot.quotaLow = Infinity;
  for (const a of tickActions(n, patrolRepos(registry), nowMs)) {
    try {
      if (a.kind === "patrol") await bot.post(`/repos/${a.repo}/dispatches`, { event_type: PATROL_EVENT, client_payload: { tick: n } });
      else await hub.post(`/actions/workflows/${a.file}/dispatches`, { ref: "main" });
      log(`keeper: ${a.kind === "patrol" ? `patrol ${a.repo}` : a.file} ok`);
    } catch (e) {
      fails.push(`${a.repo ?? a.file}: ${e.message}`);
      if (a.kind === "patrol") missed = true;
      console.log(`::warning::지킴이: ${a.repo ?? a.file} 깨우기 실패 — ${e.message}`);
    }
  }
  if (missed) bot.quotaLow = Math.min(low, bot.quotaLow);
  return fails;
}

/**
 * 호출 파일 어긋남 (엔진 2.34.0). 2026-12-12: 지킴이(2.26.0)가 깨워도 세 프로젝트 호출 파일에 repository_dispatch가 없어
 * 반나절 동안 순찰이 거의 안 돌았다(check-projects E2가 '다름'을 보였지만 주간 회고에서만 보임).
 * 프로젝트 호출 파일은 허브 호출 파일의 engine-stable 판을 바꾼 글자(projectCaller)와 같아야 한다.
 * main 판과 비교하지 않는 이유: 엔진이 engine-stable로 옮겨지기 전에 호출 파일을 먼저 바꾸면 예전 엔진이 모르는 입력이라 실패한다.
 * @param hubAt (file) → 허브 호출 파일의 engine-stable 글자(못 읽으면 null)
 * @param projectAt (repo, file) → 프로젝트 main의 글자(없으면 "", 못 읽으면 null)
 * @returns {{drift: {repo: string, file: string, why: string}[], unsure: boolean}}
 */
export async function callerDrift({ registry, hubAt, projectAt }) {
  const eng = registry?.engine ?? {};
  const drift = [];
  let unsure = false;
  // 새 엔진으로 옮긴 곳(usesNext)은 호출 파일이 orch.yml 하나라 묻지 않는다.
  // 2.145.0: 시험장도 본다 — 허브 engine-canary 판을 @engine-canary·정기 실행 없이 바꾼 글자(sync-engine --canary와 같음).
  // 2026-12-20: 시험장 orchestrator.yml에 지킴이 깨우기(repository_dispatch)가 2.26.0부터 빠져 있었는데 아무도 몰랐다.
  const targets = [{ ref: eng.stableRef, noSchedule: false, repos: patrolRepos(registry).filter((r) => r !== registry.hub && !usesNext(registry, r)) }];
  if (eng.canaryRepo && eng.canaryRef && !usesNext(registry, eng.canaryRepo)) targets.push({ ref: eng.canaryRef, noSchedule: true, repos: [eng.canaryRepo] });
  for (const { ref, noSchedule, repos } of targets) {
    const want = {};
    for (const f of eng.workflows ?? []) {
      const t = await hubAt(f, ref).catch(() => null);
      if (t == null) { unsure = true; continue; }
      want[f] = projectCaller(t, { hub: registry.hub, ref, noSchedule });
    }
    for (const repo of repos) {
      for (const [f, w] of Object.entries(want)) {
        const got = await projectAt(repo, f).catch(() => null);
        if (got == null) { unsure = true; continue; }
        if (got === "") drift.push({ repo, file: f, why: "없음" });
        else if (got !== w) drift.push({ repo, file: f, why: "다름" });
      }
    }
  }
  return { drift, unsure };
}

const b64 = (f) => (f?.content == null ? null : Buffer.from(f.content, "base64").toString("utf8"));

/** 허브에 [설정] Issue 하나로 알리고, 모두 맞으면 닫는다. 못 읽은 곳이 있으면 닫지 않는다(일시 오류로 열고 닫기 반복 방지). */
export async function reportDrift({ registry, hub, read, log = console.log }) {
  const ref = registry.engine.stableRef;
  const { drift, unsure } = await callerDrift({
    registry,
    hubAt: async (f, at = ref) => b64(await read.get(`/repos/${registry.hub}/contents/.github/workflows/${f}?ref=${encodeURIComponent(at)}`)),
    projectAt: async (repo, f) => { const r = await read.get(`/repos/${repo}/contents/.github/workflows/${f}?ref=main`, { allow404: true }); return r === null ? "" : b64(r); },
  });
  const open = (await hub.get(`/issues?labels=${encodeURIComponent(SETUP_LABEL)}&state=open&per_page=20`).catch(() => null)) ?? null;
  if (open == null) { for (const d of drift) console.log(`::warning::호출 파일 ${d.why}: ${d.repo} ${d.file}`); return { drift, unsure }; }
  const mine = open.find((i) => !i.pull_request && String(i.body ?? "").includes(DRIFT_MARK));
  if (!drift.length) {
    if (mine && !unsure) await hub.patch(`/issues/${mine.number}`, { state: "closed" }).catch((e) => log(`drift close failed: ${e.message}`));
    return { drift, unsure };
  }
  for (const d of drift) console.log(`::warning::호출 파일 ${d.why}: ${d.repo} ${d.file}`);
  const repos = [...new Set(drift.map((d) => d.repo))];
  const body = `${DRIFT_MARK}\n지킴이가 프로젝트 호출 파일을 엔진(@${ref})과 비교했습니다. 다르면 새 엔진 기능(예: 순찰 깨우기)이 그 저장소에서 안 돕니다.\n\n`
    + drift.map((d) => `- ${d.repo} \`${d.file}\`: ${d.why}`).join("\n")
    + `\n\n고치기: 허브에서 \`node scripts/sync-engine.mjs <프로젝트 경로>\`(시험장은 \`--canary\`) → 그 저장소에 PR(라벨 orch:pm). 맞춰지면 다음 확인(3시간마다)에서 이 Issue가 닫힙니다.\n저장소: ${repos.join(", ")}`;
  try {
    if (mine) { if (mine.body !== body) await hub.patch(`/issues/${mine.number}`, { body }); }
    else {
      try { await hub.post("/labels", { name: SETUP_LABEL, color: "fbca04", description: "엔진 설정 점검" }); } catch (e) { if (e.status !== 422) throw e; }
      await hub.post("/issues", { title: "[설정] 프로젝트 호출 파일이 엔진과 다름", body, labels: [SETUP_LABEL] });
    }
  } catch (e) { log(`drift issue failed: ${e.message}`); }
  return { drift, unsure };
}

/** 먼저 돌던 지킴이가 있으면 이 실행은 물러난다(번호가 작은 쪽이 남음). after = 나를 부르고 끝나는 앞 지킴이(무시). */
export function shouldYield(runs, selfId, after) {
  return (runs ?? []).some((r) => r.id !== selfId && String(r.id) !== String(after ?? "") && r.id < selfId);
}

/**
 * 2.146.2: 먼저 돌던 지킴이가 나와 다른 지킴이 코드(scripts/keeper.mjs)로 돌면 물러나지 않는다.
 * 12-20 11:32: 2.145.0 지킴이가 새 코드로 넘겼는데, 그보다 먼저 떠 있던 옛 코드 지킴이 때문에 새 지킴이가 바로 물러나
 * 한도·주간 잠금 깨우기가 옛 지킴이가 끝날 때(최대 6시간)까지 안 돌 뻔했다. 옛 지킴이는 끝날 때 부르는 다음 지킴이가 나를 보고 물러난다.
 * @param codeOf (run) → 그 실행 커밋의 keeper.mjs blob sha(못 읽으면 null — 그때는 예전처럼 물러남)
 */
export async function yieldTo(runs, selfId, after, myBlob, codeOf) {
  for (const r of runs ?? []) {
    if (!shouldYield([r], selfId, after)) continue;
    const blob = myBlob && codeOf ? await codeOf(r).catch(() => null) : null;
    if (!blob || blob === myBlob) return r;
  }
  return null;
}

/** 2.219.0: 등록부를 깨울 때마다 허브 main에서 다시 읽는다 — 전에는 시작할 때 받은 파일을 끝까지 써서 새 프로젝트가 최대 5시간 40분 뒤에야 순찰을 받았다. 못 읽거나 깨졌으면 앞 것. */
export async function freshRegistry(hub, last) {
  try {
    const reg = JSON.parse(b64(await hub.get("/contents/docs/projects.json?ref=main")));
    if (!patrolRepos(reg).length) throw new Error("순찰할 저장소가 없음");
    return reg;
  } catch (e) { console.log(`::warning::지킴이: 등록부를 못 읽어 앞 것을 씀 — ${e.message}`); return last; }
}

async function othersRunning(hub) {
  const out = [];
  for (const status of RUN_ACTIVE) {
    const r = await hub.get(`/actions/workflows/keeper.yml/runs?status=${status}&per_page=20`);
    out.push(...(r?.workflow_runs ?? []));
  }
  return out;
}

async function main() {
  const env = process.env;
  if (!env.BOT_PAT) throw new Error("BOT_PAT 없음 — 프로젝트 순찰을 깨울 수 없음");
  const hubRepo = env.GITHUB_REPOSITORY;
  const bot = client(env.BOT_PAT, hubRepo);
  const hub = client(env.GITHUB_TOKEN, hubRepo);
  const started = Date.now();
  const once = env.KEEPER_ONCE === "1";
  const selfId = Number(env.GITHUB_RUN_ID);
  const myBlob = blobSha(fs.readFileSync(new URL(import.meta.url), "utf8"));
  const codeOf = async (r) => (await hub.get(`/contents/scripts/keeper.mjs?ref=${r.head_sha}`))?.sha ?? null;
  if (!once && await yieldTo(await othersRunning(hub), selfId, env.KEEPER_AFTER, myBlob, codeOf)) { console.log("keeper: 이미 도는 지킴이가 있어 물러남"); return; }
  const myText = fs.readFileSync(new URL(import.meta.url), "utf8");
  const woken = new Map();
  const locks = {};   // 2.146.0: 주간 잠금 앞 읽기(깨우기 창을 넘어 이어짐)
  let registry = JSON.parse(fs.readFileSync("docs/projects.json", "utf8"));
  for (let n = 0; ; n++) {
    registry = await freshRegistry(hub, registry);
    const nowMs = Date.now();
    const fails = await tick({ n, registry, bot, hub, nowMs });
    // 2.34.0: 3시간마다(회고 따라잡기와 같은 차례) 프로젝트 호출 파일이 엔진과 같은지 확인.
    if (n % RETRO_EVERY === 0) await reportDrift({ registry, hub, read: bot }).catch((e) => console.log(`::warning::호출 파일 확인 실패 — ${e.message}`));
    // 2.80.0: '모두 실패'는 이 깨우기에서 부른 수 전체와 비교(전에는 순찰+카나리만 세어 회고·건강검진 차례엔 안 맞았음).
    if (fails.length && fails.length === tickActions(n, patrolRepos(registry), nowMs).length) throw new Error(`모든 깨우기 실패: ${fails.join(" / ")}`);
    if (once) return;
    if ((Date.now() - started) / 60000 + TICK_MIN > RUN_FOR_MIN) break;
    if (n > 0 && await keeperChanged(hub, myText)) { console.log("keeper: 허브 main의 지킴이 코드가 바뀌어 새 지킴이에게 넘김"); break; }
    const readLocks = lockReader({ registry, token: env.BOT_PAT,
      getSwitches: async () => b64(await bot.get(`/repos/${SANDBOX_REPO}/contents/${TEST_FILE}?ref=main`, { allow404: true })) });
    await waitForTick({ registry, bot, tickAt: nowMs + TICK_MIN * 60000, woken, readLocks, locks });
  }
  // 다음 지킴이. 나는 곧 끝나므로 다음 지킴이가 나를 보고 물러나지 않게 내 번호를 넘긴다.
  await hub.post("/actions/workflows/keeper.yml/dispatches", { ref: "main", inputs: { after: String(selfId) } });
  console.log("keeper: next keeper dispatched");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
