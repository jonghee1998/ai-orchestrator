// 순찰 지킴이(2.26.0). 2026-12 퀀트: GitHub cron이 순찰을 하루 72번 중 1~3번만 돌린 일의 재발 방지.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { patrolRepos, tickActions, tick, shouldYield, TICK_MIN, RUN_FOR_MIN, RETRO_EVERY, PATROL_EVENT } from "./keeper.mjs";
import { projectCaller } from "./engine-callers.mjs";

const REG = JSON.parse(fs.readFileSync(new URL("../docs/projects.json", import.meta.url), "utf8"));

test("등록부의 모든 저장소(허브 포함)를 깨우고, 시험장은 깨우지 않음", () => {
  const repos = patrolRepos(REG);
  assert.deepEqual(repos, REG.projects.map((p) => p.repo).filter((r) => r !== REG.engine.canaryRepo));
  assert.ok(repos.includes(REG.hub));
  assert.ok(!repos.includes(REG.engine.canaryRepo));
  assert.deepEqual(patrolRepos({ engine: { canaryRepo: "x/s" }, projects: [{ repo: "x/a" }, { repo: "x/s" }, { repo: "x/a" }] }), ["x/a"]);
});

test("20분마다 순찰·카나리, 3시간마다 회고 따라잡기, 6시간 잡 한도 안에서 넘김", () => {
  assert.equal(TICK_MIN, 20);
  assert.equal(TICK_MIN * RETRO_EVERY, 180);
  assert.ok(RUN_FOR_MIN + 10 <= 355, "잡 시간 한도(355분) 전에 다음 지킴이를 부를 시간이 남음");
  const t0 = tickActions(0, ["a/b"]), t1 = tickActions(1, ["a/b"]);
  assert.deepEqual(t0.map((a) => a.repo ?? a.file), ["a/b", "canary.yml", "retro.yml"]);
  assert.deepEqual(t1.map((a) => a.repo ?? a.file), ["a/b", "canary.yml"]);
});

test("한 저장소 깨우기가 실패해도 나머지는 깨우고 실패를 돌려줌", async () => {
  const sent = [];
  const bot = { post: async (p, b) => { if (p.includes("bad")) throw new Error("403"); sent.push([p, b.event_type]); } };
  const hub = { post: async (p) => { sent.push([p]); } };
  const fails = await tick({ n: 1, registry: { projects: [{ repo: "x/bad" }, { repo: "x/good" }] }, bot, hub, log: () => {} });
  assert.deepEqual(fails.map((f) => f.split(":")[0]), ["x/bad"]);
  assert.deepEqual(sent, [["/repos/x/good/dispatches", PATROL_EVENT], ["/actions/workflows/canary.yml/dispatches"]]);
});

test("겹쳐 뜬 지킴이는 나중 것이 물러나고, 나를 부른 앞 지킴이는 무시", () => {
  assert.equal(shouldYield([{ id: 5 }, { id: 9 }], 9, ""), true, "먼저 돌던 5가 있음");
  assert.equal(shouldYield([{ id: 9 }, { id: 12 }], 9, ""), false, "내가 제일 먼저");
  assert.equal(shouldYield([{ id: 5 }, { id: 9 }], 9, "5"), false, "5는 나를 부르고 끝나는 중");
  assert.equal(shouldYield([], 9), false);
});

test("호출 파일이 지킴이의 깨우기를 받고, 엔진이 그 이벤트로 순찰함(허브·프로젝트·카나리 엔진 모두)", () => {
  const hubCaller = fs.readFileSync(new URL("../.github/workflows/orchestrator.yml", import.meta.url), "utf8");
  assert.match(hubCaller, new RegExp(`repository_dispatch:\\s*\\n\\s*types: \\[${PATROL_EVENT}\\]`));
  assert.match(projectCaller(hubCaller, { hub: REG.hub, ref: "engine-stable" }), new RegExp(`types: \\[${PATROL_EVENT}\\]`), "프로젝트 호출 파일에도 그대로");
  const eng = fs.readFileSync(new URL("../.github/workflows/engine-orchestrator.yml", import.meta.url), "utf8");
  assert.match(eng, /github\.event_name == 'repository_dispatch'/, "엔진 잡이 건너뛰지 않음");
  const main = fs.readFileSync(new URL("./orch/main.mjs", import.meta.url), "utf8");
  assert.match(main, /"repository_dispatch"\]\.includes\(name\)\) return watchdog\(\)/);
});

test("지킴이 워크플로: 매시 다시 띄우기, 6시간 안 잡 한도, 일시정지면 쉼, 허브 전용", () => {
  const y = fs.readFileSync(new URL("../.github/workflows/keeper.yml", import.meta.url), "utf8");
  assert.match(y, /cron: "3 \* \* \* \*"/);
  assert.match(y, /timeout-minutes: (\d+)/);
  assert.ok(Number(/timeout-minutes: (\d+)/.exec(y)[1]) > RUN_FOR_MIN + 5 && Number(/timeout-minutes: (\d+)/.exec(y)[1]) <= 360);
  assert.match(y, /ORCH_PAUSED/);
  assert.match(y, /actions: write/);
  assert.doesNotMatch(y, /concurrency:/, "기다리는 실행을 취소로 남기지 않음");
  assert.ok(REG.engine.hubOnlyWorkflows.includes("keeper.yml"));
});
