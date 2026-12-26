// 순찰 지킴이 (허브 전용, 엔진 2.26.0). keeper.yml이 부른다.
// 2026-12-11 진단: GitHub 정기 실행(cron)이 프로젝트 순찰을 하루 72번 중 1~3번만 돌렸다(퀀트 12-02~11).
// 순찰이 거의 안 도니 놓친 이벤트·멈춘 run·대기 계획이 몇 시간씩 그대로 있었다.
// 그래서 허브에서 잡 하나가 6시간 가까이 깨어 있으면서 20분마다 등록된 모든 저장소의 순찰을 직접 깨운다:
//   - 등록부(docs/projects.json) 저장소마다 repository_dispatch(orch-patrol) — BOT_PAT(Contents 쓰기)로. orch.yml이 받는다.
//   - 허브의 retro.yml·health.yml·usage.yml(3시간마다)은 workflow_dispatch — GITHUB_TOKEN(actions: write)로.
//   끝나기 전에 keeper.yml을 스스로 다시 부르고, 매시 cron도 꺼진 지킴이를 다시 띄운다(어느 하나만 살아도 이어짐).
//   둘이 겹쳐 뜨면 번호가 큰 쪽이 바로 물러난다(동시 실행 그룹은 기다리는 실행을 취소로 남겨 회고 숫자를 흐리므로 쓰지 않음).
// 엔진 시험장은 깨우지 않는다.
//   node scripts/keeper.mjs          → 루프
//   KEEPER_ONCE=1 node scripts/keeper.mjs → 한 번만(수동 점검)
import fs from "node:fs";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { client, RUN_ACTIVE } from "./orch/github.mjs";
import { readWeeklyLock } from "./orch/weekly-lock.mjs";
import { QUIET_UNTIL } from "./health.mjs";
import { kstWall } from "./orch/iso-time.mjs";   // 2.159.0 한국 시각 한 곳

export const TICK_MIN = 20;          // 순찰 깨우기 간격
export const RUN_FOR_MIN = 340;      // 잡 시간 한도(6시간) 안에서 다음 지킴이에게 넘기는 시각
export const RETRO_EVERY = 9;        // 9번째 깨우기마다(3시간) 회고 따라잡기
export const PATROL_EVENT = "orch-patrol";

/** 등록부 → 순찰을 깨울 저장소 목록(시험장 제외, 중복 제거). */
export function patrolRepos(registry) {
  const canary = registry?.engine?.canaryRepo;
  const out = [];
  for (const p of registry?.projects ?? []) if (p?.repo && p.repo !== canary && !out.includes(p.repo)) out.push(p.repo);
  return out;
}

/** 깨우기 사이에 주간 잠금과 GitHub 몫을 읽는 간격(분), 풀리는 시각 뒤 여유(초). */
const LIMIT_MAX_MS = 8 * 86400_000;   // 이보다 먼 초기화 시각은 이상한 값
export const LIMIT_POLL_MIN = 2;
export const LIMIT_MARGIN_SEC = 60;

/** 다음에 깰 때까지 잘 시간(ms): 다음 정기 깨우기·다음 읽기·다음 잠금 풀림 중 가장 이른 것. */
export function sleepMs(nowMs, tickAt, nextAt) {
  const at = Math.min(tickAt, nowMs + LIMIT_POLL_MIN * 60000, nextAt ?? Infinity);
  return Math.max(1000, at - nowMs);
}

/**
 * 주간 잠금 풀림 깨우기. 주간 잠금(Claude 7일 사용량 ≥ 잠금 %)이 풀려도 순찰이 와야 일이 이어지므로, LIMIT_POLL_MIN분마다 잠금을 읽어
 * 잠겨 있다가 풀리면 모든 저장소를 바로 깨운다. 잠긴 동안은 초기화 시각 LIMIT_MARGIN_SEC초 뒤에 맞춰 읽는다.
 * 기록을 못 읽었으면 초기화 시각 전에는 풀렸다고 보지 않는다(헛걸음이 됨).
 * @param prev·cur { lock, resetsAt, read } — read: 사용량 기록을 실제로 읽었나
 */
export function lockLift(prev, cur, nowMs) {
  const reset = Date.parse((cur?.lock ? cur : prev)?.resetsAt ?? "");
  if (cur?.lock) {
    const at = reset + LIMIT_MARGIN_SEC * 1000;
    return { lifted: false, nextAt: at > nowMs && at - nowMs <= LIMIT_MAX_MS ? at : null };
  }
  return { lifted: !!prev?.lock && !!(cur?.read || nowMs >= reset), nextAt: null };
}

export async function readLock(token, hub, read = readWeeklyLock) {
  const r = await read({ READ_TOKEN: token, GITHUB_REPOSITORY: hub }).catch(() => ({ lock: "", reading: null }));
  return { lock: r.lock || "", resetsAt: r.reading?.resetsAt ?? null, read: !!r.reading };
}

// 2.235.0: 몫이 다 찬 것으로 볼 남은 몫. 0만 보면 2분마다 읽는 사이에 다 찼다 풀린 것을 놓친다(12-24에 엔진 토큰은 1분에 70~130번 씀).
// 남은 몫은 줄기만 하므로, 이 아래를 보았다가 위로 오르면 한 시간 몫이 새로 생긴 것이다.
export const QUOTA_LOW = 300;

/** 깨우기 사이를 기다리며 주간 잠금과 GitHub 몫이 풀리면 깨운다. tickAt이 되면 돌아간다. */
export async function waitForTick({ registry, bot, tickAt, lockNow = null, locks = {}, log = console.log, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const wake = async (repo, payload, why) => {
    try {
      await bot.post(`/repos/${repo}/dispatches`, { event_type: PATROL_EVENT, client_payload: payload });
      log(`keeper: ${why} → patrol ${repo} ok`);
    } catch (e) { console.log(`::warning::지킴이: ${repo} ${why} 깨우기 실패 — ${e.message}`); }
  };
  // 2.235.0: 엔진 토큰의 GitHub 시간당 몫이 다 차면 그사이 끝난 검수·CI의 신호가 모두 실패로 사라지고, 정기 깨우기도 같은 이유로 실패한다.
  // 12-24 퀀트 #748은 04:00에 검수를 통과하고 04:19:28에야 이어졌다 — 정기 깨우기가 몫이 풀린 직후에 온 것은 운이고, 몇 초만 일렀으면 20분을 더 기다렸다.
  // 남은 몫이 QUOTA_LOW 이하인 것을 한 번이라도 보았으면다시 많아진 것을 보자마자 모든 저장소의 순찰을 깨운다.
  while (now() < tickAt) {
    await bot.get("https://api.github.com/rate_limit").catch(() => null);   // 몫을 쓰지 않고 남은 몫만 새로 본다
    if (bot.quotaLow <= QUOTA_LOW && bot.quota > QUOTA_LOW) {
      bot.quotaLow = Infinity;   // 깨우는 동안 또 다 차면 다음에 다시
      for (const repo of patrolRepos(registry)) await wake(repo, { quota: true }, "GitHub 시간당 몫 풀림");
    }
    let lockAt = null;
    if (lockNow) {
      const cur = await lockNow(), r = lockLift(locks.prev, cur, now());
      lockAt = r.nextAt;
      if (r.lifted) for (const repo of patrolRepos(registry)) await wake(repo, { weekly: true }, "주간 잠금 풀림");
      locks.prev = cur;
    }
    await sleep(sleepMs(now(), tickAt, lockAt));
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

const b64 = (f) => (f?.content == null ? null : Buffer.from(f.content, "base64").toString("utf8"));

/** 먼저 돌던 지킴이가 있으면 이 실행은 물러난다(번호가 작은 쪽이 남음). after = 나를 부르고 끝나는 앞 지킴이(무시). */
export function shouldYield(runs, selfId, after) {
  return (runs ?? []).some((r) => r.id !== selfId && String(r.id) !== String(after ?? "") && r.id < selfId);
}

/**
 * 2.146.2: 먼저 돌던 지킴이가 나와 다른 지킴이 코드(scripts/keeper.mjs)로 돌면 물러나지 않는다.
 * 12-20 11:32: 2.145.0 지킴이가 새 코드로 넘겼는데, 그보다 먼저 떠 있던 옛 코드 지킴이 때문에 새 지킴이가 바로 물러나
 * 주간 잠금 깨우기가 옛 지킴이가 끝날 때(최대 6시간)까지 안 돌 뻔했다. 옛 지킴이는 끝날 때 부르는 다음 지킴이가 나를 보고 물러난다.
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
  const locks = {};   // 2.146.0: 주간 잠금 앞 읽기(깨우기 창을 넘어 이어짐)
  let registry = JSON.parse(fs.readFileSync("docs/projects.json", "utf8"));
  for (let n = 0; ; n++) {
    registry = await freshRegistry(hub, registry);
    const nowMs = Date.now();
    const fails = await tick({ n, registry, bot, hub, nowMs });
    // 2.80.0: '모두 실패'는 이 깨우기에서 부른 수 전체와 비교.
    if (fails.length && fails.length === tickActions(n, patrolRepos(registry), nowMs).length) throw new Error(`모든 깨우기 실패: ${fails.join(" / ")}`);
    if (once) return;
    if ((Date.now() - started) / 60000 + TICK_MIN > RUN_FOR_MIN) break;
    if (n > 0 && await keeperChanged(hub, myText)) { console.log("keeper: 허브 main의 지킴이 코드가 바뀌어 새 지킴이에게 넘김"); break; }
    await waitForTick({ registry, bot, tickAt: nowMs + TICK_MIN * 60000, lockNow: () => readLock(env.BOT_PAT, registry.hub), locks });
  }
  // 다음 지킴이. 나는 곧 끝나므로 다음 지킴이가 나를 보고 물러나지 않게 내 번호를 넘긴다.
  await hub.post("/actions/workflows/keeper.yml/dispatches", { ref: "main", inputs: { after: String(selfId) } });
  console.log("keeper: next keeper dispatched");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
