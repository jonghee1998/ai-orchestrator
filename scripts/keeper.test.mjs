// 순찰 지킴이(2.26.0). 2026-12 퀀트: GitHub cron이 순찰을 하루 72번 중 1~3번만 돌린 일의 재발 방지.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { patrolRepos, tickActions, tick, isMorningTick, shouldYield, callerDrift, reportDrift, DRIFT_MARK, TICK_MIN, RUN_FOR_MIN, RETRO_EVERY, PATROL_EVENT } from "./keeper.mjs";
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
  assert.deepEqual(t0.map((a) => a.repo ?? a.file), ["a/b", "canary.yml", "retro.yml", "health.yml"]);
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

// 2.34.0: 2026-12-12 — 지킴이가 깨워도 세 프로젝트 호출 파일에 repository_dispatch가 없어 순찰이 반나절 거의 안 돈 일의 재발 방지.
const DREG = { hub: "o/hub", engine: { stableRef: "engine-stable", canaryRepo: "o/sb", workflows: ["orchestrator.yml", "pm-merge.yml"] }, projects: [{ repo: "o/hub" }, { repo: "o/a" }, { repo: "o/b" }, { repo: "o/sb" }] };
const HUBW = { "orchestrator.yml": "on:\n  repository_dispatch:\n    types: [orch-patrol]\njobs:\n  r:\n    uses: ./.github/workflows/engine-orchestrator.yml\n", "pm-merge.yml": "jobs:\n  r:\n    uses: ./.github/workflows/engine-pm-merge.yml\n" };
const want = (f) => projectCaller(HUBW[f], { hub: "o/hub", ref: "engine-stable" });

test("호출 파일 어긋남(2.34.0): engine-stable 판과 다르거나 없으면 잡고, 허브·시험장은 안 봄, 못 읽으면 unsure", async () => {
  const proj = { "o/a": { "orchestrator.yml": want("orchestrator.yml"), "pm-merge.yml": want("pm-merge.yml") },
                 "o/b": { "orchestrator.yml": want("orchestrator.yml").replace(/  repository_dispatch:\n    types: \[orch-patrol\]\n/, ""), "pm-merge.yml": "" } };
  const asked = [];
  const r = await callerDrift({ registry: DREG, hubAt: async (f) => HUBW[f], projectAt: async (repo, f) => { asked.push(repo); return proj[repo][f]; } });
  assert.deepEqual(r.drift, [{ repo: "o/b", file: "orchestrator.yml", why: "다름" }, { repo: "o/b", file: "pm-merge.yml", why: "없음" }]);
  assert.equal(r.unsure, false);
  assert.ok(!asked.includes("o/hub") && !asked.includes("o/sb"));
  const r2 = await callerDrift({ registry: DREG, hubAt: async (f) => HUBW[f], projectAt: async () => { throw new Error("502"); } });
  assert.deepEqual(r2, { drift: [], unsure: true }, "못 읽은 건 다르다고 하지 않음");
});

test("호출 파일 어긋남 알림(2.34.0): Issue 하나 열고, 같으면 고치지 않고, 다 맞으면 닫고, 못 읽었으면 닫지 않음", async () => {
  const enc = (s) => ({ content: Buffer.from(s).toString("base64") });
  let projB = "";
  const read = { get: async (p) => {
    const m = /\/repos\/([^/]+\/[^/]+)\/contents\/\.github\/workflows\/([\w.-]+)\?ref=([\w-]+)/.exec(p);
    if (m[1] === "o/hub") { assert.equal(m[3], "engine-stable", "허브는 engine-stable 판"); return enc(HUBW[m[2]]); }
    if (m[1] === "o/b" && m[2] === "orchestrator.yml") return projB === null ? (() => { throw new Error("502"); })() : projB === "" ? null : enc(projB);
    return enc(want(m[2]));
  } };
  const issues = [];
  const hub = {
    get: async () => issues.filter((i) => i.state === "open"),
    post: async (p, b) => { if (p === "/issues") issues.push({ number: issues.length + 1, state: "open", ...b }); },
    patch: async (p, b) => Object.assign(issues.find((i) => p.endsWith(`/${i.number}`)), b),
  };
  await reportDrift({ registry: DREG, hub, read, log: () => {} });
  assert.equal(issues.length, 1);
  assert.match(issues[0].body, new RegExp(DRIFT_MARK));
  assert.match(issues[0].body, /o\/b `orchestrator\.yml`: 없음/);
  assert.deepEqual(issues[0].labels, ["orch:setup"]);
  await reportDrift({ registry: DREG, hub, read, log: () => {} });
  assert.equal(issues.length, 1, "두 번째 확인은 새로 열지 않음");
  projB = null;   // 못 읽음
  await reportDrift({ registry: DREG, hub, read, log: () => {} });
  assert.equal(issues[0].state, "open", "못 읽었으면 닫지 않음");
  projB = want("orchestrator.yml");
  await reportDrift({ registry: DREG, hub, read, log: () => {} });
  assert.equal(issues[0].state, "closed", "맞춰지면 닫음");
});

test("지킴이가 3시간마다 호출 파일을 확인하고, Issue 권한이 있음(2.34.0)", () => {
  const src = fs.readFileSync(new URL("./keeper.mjs", import.meta.url), "utf8");
  assert.match(src, /if \(n % RETRO_EVERY === 0\) await reportDrift\(/);
  assert.ok(src.indexOf("await reportDrift(") < src.indexOf("if (once) return;"), "한 번만 돌릴 때도 확인");
  const y = fs.readFileSync(new URL("../.github/workflows/keeper.yml", import.meta.url), "utf8");
  assert.match(y, /issues: write/);
});

test("아침 첫 깨우기(2.80.0): 조용한 시간이 끝난 08:00~08:19 KST 깨우기에 건강검진을 한 번 더 부름", async () => {
  const at = (iso) => Date.parse(iso);
  // 경계: 08:00 KST = 23:00Z
  assert.equal(isMorningTick(at("2026-12-11T22:59:59Z")), false, "07:59 KST는 아직 조용한 시간");
  assert.equal(isMorningTick(at("2026-12-11T23:00:00Z")), true);
  assert.equal(isMorningTick(at("2026-12-11T23:19:59Z")), true);
  assert.equal(isMorningTick(at("2026-12-11T23:20:00Z")), false);
  assert.equal(isMorningTick(at("2026-12-12T11:05:00Z")), false, "20:05 KST는 아님");
  const files = (n, iso) => tickActions(n, ["a/b"], at(iso)).map((a) => a.repo ?? a.file);
  assert.deepEqual(files(1, "2026-12-11T23:10:00Z"), ["a/b", "canary.yml", "health.yml"]);
  assert.deepEqual(files(1, "2026-12-11T23:30:00Z"), ["a/b", "canary.yml"]);
  assert.deepEqual(files(0, "2026-12-11T23:10:00Z"), ["a/b", "canary.yml", "retro.yml", "health.yml"], "3시간 차례와 겹치면 한 번만");
  assert.deepEqual(tickActions(1, ["a/b"]).map((a) => a.repo ?? a.file), ["a/b", "canary.yml"], "시각 없이 부르면 예전과 같음");
  // 20분 간격이면 지킴이 시작 시각과 상관없이 하루에 아침 깨우기는 정확히 한 번
  for (let off = 0; off < TICK_MIN; off++) {
    const start = at("2026-12-11T14:00:00Z") + off * 60000;
    let hits = 0;
    for (let k = 0; k < 72; k++) if (isMorningTick(start + k * TICK_MIN * 60000)) hits++;
    assert.equal(hits, 1, `시작 +${off}분`);
  }
  // tick이 시각을 넘겨받아 건강검진을 실제로 부름
  const sent = [];
  const hub = { post: async (p) => { sent.push(p); } };
  await tick({ n: 1, registry: { projects: [] }, bot: { post: async () => {} }, hub, log: () => {}, nowMs: at("2026-12-11T23:05:00Z") });
  assert.deepEqual(sent, ["/actions/workflows/canary.yml/dispatches", "/actions/workflows/health.yml/dispatches"]);
  // main은 깨우기마다 지금 시각을 넘기고, '모두 실패'는 이 깨우기에서 부른 수 전체와 비교
  const src = fs.readFileSync(new URL("./keeper.mjs", import.meta.url), "utf8");
  assert.match(src, /await tick\(\{ n, registry, bot, hub, nowMs \}\)/);
  assert.match(src, /fails\.length === tickActions\(n, patrolRepos\(registry\), nowMs\)\.length/);
});
