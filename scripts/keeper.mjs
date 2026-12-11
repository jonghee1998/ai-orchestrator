// 순찰 지킴이 (허브 전용, 엔진 2.26.0). keeper.yml이 부른다.
// 2026-12-11 진단: GitHub 정기 실행(cron)이 프로젝트 순찰을 하루 72번 중 1~3번만 돌렸다(퀀트 12-02~11).
// 순찰이 거의 안 도니 놓친 이벤트·멈춘 run·대기 계획이 몇 시간씩 그대로 있었다.
// 그래서 허브에서 잡 하나가 6시간 가까이 깨어 있으면서 20분마다 등록된 모든 저장소의 순찰을 직접 깨운다:
//   - 등록부(docs/projects.json) 저장소마다 repository_dispatch(orch-patrol) — BOT_PAT(Contents 쓰기)로. 호출 파일 orchestrator.yml이 받는다.
//   - 허브의 canary.yml(20분마다)·retro.yml(3시간마다)은 workflow_dispatch — GITHUB_TOKEN(actions: write)로.
//   끝나기 전에 keeper.yml을 스스로 다시 부르고, 매시 cron과 허브 순찰(G6)도 꺼진 지킴이를 다시 띄운다(어느 하나만 살아도 이어짐).
//   둘이 겹쳐 뜨면 번호가 큰 쪽이 바로 물러난다(동시 실행 그룹은 기다리는 실행을 취소로 남겨 회고 숫자를 흐리므로 쓰지 않음).
// 엔진 시험장은 깨우지 않는다(카나리가 깨울 때만 도는 곳).
//   node scripts/keeper.mjs          → 루프
//   KEEPER_ONCE=1 node scripts/keeper.mjs → 한 번만(수동 점검)
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { client } from "./orch/github.mjs";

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

/** n번째(0부터) 깨우기에서 할 일. */
export function tickActions(n, repos) {
  const acts = repos.map((repo) => ({ kind: "patrol", repo }));
  acts.push({ kind: "workflow", file: "canary.yml" });
  if (n % RETRO_EVERY === 0) acts.push({ kind: "workflow", file: "retro.yml" });
  return acts;
}

/** 한 번 깨우기. 실패는 모아서 돌려준다(한 저장소 실패가 나머지를 막지 않음). */
export async function tick({ n, registry, bot, hub, log = console.log }) {
  const fails = [];
  for (const a of tickActions(n, patrolRepos(registry))) {
    try {
      if (a.kind === "patrol") await bot.post(`/repos/${a.repo}/dispatches`, { event_type: PATROL_EVENT, client_payload: { tick: n } });
      else await hub.post(`/actions/workflows/${a.file}/dispatches`, { ref: "main" });
      log(`keeper: ${a.kind === "patrol" ? `patrol ${a.repo}` : a.file} ok`);
    } catch (e) {
      fails.push(`${a.repo ?? a.file}: ${e.message}`);
      console.log(`::warning::지킴이: ${a.repo ?? a.file} 깨우기 실패 — ${e.message}`);
    }
  }
  return fails;
}

/** 먼저 돌던 지킴이가 있으면 이 실행은 물러난다(번호가 작은 쪽이 남음). after = 나를 부르고 끝나는 앞 지킴이(무시). */
export function shouldYield(runs, selfId, after) {
  return (runs ?? []).some((r) => r.id !== selfId && String(r.id) !== String(after ?? "") && r.id < selfId);
}

async function othersRunning(hub) {
  const out = [];
  for (const status of ["in_progress", "queued"]) {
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
  if (!once && shouldYield(await othersRunning(hub), selfId, env.KEEPER_AFTER)) { console.log("keeper: 이미 도는 지킴이가 있어 물러남"); return; }
  for (let n = 0; ; n++) {
    const registry = JSON.parse(fs.readFileSync("docs/projects.json", "utf8"));
    const fails = await tick({ n, registry, bot, hub });
    if (fails.length === patrolRepos(registry).length + 1 && fails.length) throw new Error(`모든 깨우기 실패: ${fails.join(" / ")}`);
    if (once) return;
    if ((Date.now() - started) / 60000 + TICK_MIN > RUN_FOR_MIN) break;
    await new Promise((r) => setTimeout(r, TICK_MIN * 60000));
  }
  // 다음 지킴이. 나는 곧 끝나므로 다음 지킴이가 나를 보고 물러나지 않게 내 번호를 넘긴다.
  await hub.post("/actions/workflows/keeper.yml/dispatches", { ref: "main", inputs: { after: String(selfId) } });
  console.log("keeper: next keeper dispatched");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
