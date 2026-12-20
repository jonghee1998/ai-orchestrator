// 순찰 지킴이(2.26.0). 2026-12 퀀트: GitHub cron이 순찰을 하루 72번 중 1~3번만 돌린 일의 재발 방지.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { patrolRepos, tickActions, tick, isMorningTick, shouldYield, callerDrift, reportDrift, DRIFT_MARK, TICK_MIN, RUN_FOR_MIN, RETRO_EVERY, PATROL_EVENT,
  limitRepos, limitWakes, sleepMs, waitForTick, readLimitMemos, blobSha, keeperChanged, LIMIT_POLL_MIN, LIMIT_MARGIN_SEC } from "./keeper.mjs";
import { CLAUDE_LIMIT_LABEL, claudeLimitDesc, limitMemoAt } from "./orch/core.mjs";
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

// ---- 2.145.0 한도 풀림 깨우기. 2026-12-20 퀀트 #579: 02:10 KST에 한도가 풀렸는데 다음 정기 깨우기까지 기다려 02:24에 이어짐.
const T0 = Date.parse("2026-12-20T01:00:00Z");
const at = (min) => new Date(T0 + min * 60000).toISOString();

test("한도 깨우기(2.145.0): 메모는 엔진이 쓴 글을 그대로 읽고, 정기 깨우기 대상 + 시험장을 봄", () => {
  const u = at(30);
  assert.equal(limitMemoAt({ description: claudeLimitDesc(u) }), u);
  assert.ok(claudeLimitDesc(u).length <= 100, "GitHub 라벨 설명 100자 제한");
  assert.equal(limitMemoAt({ description: "아무 글" }), null);
  assert.equal(limitMemoAt(null), null);
  const repos = limitRepos(REG);
  assert.ok(repos.includes(REG.engine.canaryRepo), "시험장도 한도 깨우기는 받음");
  assert.deepEqual(repos.filter((r) => r !== REG.engine.canaryRepo), patrolRepos(REG), "나머지는 정기 깨우기 대상 그대로");
});

test("한도 깨우기(2.145.0): 풀린 시각 1분 뒤에 한 번만, 오래된 메모·먼 시각·이상한 글은 안 깨움", () => {
  assert.equal(LIMIT_MARGIN_SEC, 60);
  const memos = { "o/a": at(10), "o/b": at(-5), "o/c": at(-30), "o/d": null, "o/e": "x", "o/f": at(60 * 24 * 9) };
  const woken = new Map();
  let r = limitWakes(memos, woken, T0);
  assert.deepEqual(r.due, [{ repo: "o/b", until: at(-5) }], "5분 전에 풀린 것만 지금(30분 전 것은 정기 깨우기가 이미 돌았음)");
  assert.equal(r.nextAt, T0 + 11 * 60000, "다음은 o/a가 풀리고 1분 뒤");
  woken.set("o/b", at(-5));
  assert.deepEqual(limitWakes(memos, woken, T0).due, [], "같은 메모로 두 번 깨우지 않음");
  assert.deepEqual(limitWakes(memos, woken, T0 + 10 * 60000 + 59_000).due, [], "풀리고 59초 뒤는 아직");
  assert.deepEqual(limitWakes(memos, woken, T0 + 11 * 60000).due, [{ repo: "o/a", until: at(10) }]);
  woken.set("o/b", "옛 시각");
  assert.deepEqual(limitWakes({ "o/b": at(-5) }, woken, T0).due.map((d) => d.repo), ["o/b"], "새 메모면 다시 깨움");
});

test("한도 깨우기(2.145.0): 정기 깨우기·메모 읽기·한도 풀림 중 가장 이른 때 깸", () => {
  assert.equal(LIMIT_POLL_MIN, 2);
  assert.equal(sleepMs(T0, T0 + 20 * 60000, null), LIMIT_POLL_MIN * 60000);
  assert.equal(sleepMs(T0, T0 + 20 * 60000, T0 + 45_000), 45_000, "풀리는 시각에 딱 맞춰 깸");
  assert.equal(sleepMs(T0, T0 + 30_000, T0 + 45_000), 30_000);
  assert.equal(sleepMs(T0, T0 - 5, null), 1000, "음수로 자지 않음");
});

/** 가짜 시계로 깨우기 사이 20분을 돌린다. memoAt(nowMs) → {repo: ISO}. */
async function runWait(memoAt, tickAt = T0 + TICK_MIN * 60000) {
  let clock = T0;
  const sent = [], gets = [];
  const bot = {
    get: async (p) => { gets.push(p); const repo = /^\/repos\/([^/]+\/[^/]+)\/labels\//.exec(p)[1]; const u = memoAt(clock)[repo]; return u ? { description: claudeLimitDesc(u) } : null; },
    post: async (p, b) => { sent.push({ at: clock, p, ...b }); },
  };
  await waitForTick({ registry: { hub: "o/hub", engine: { canaryRepo: "o/sb" }, projects: [{ repo: "o/hub" }, { repo: "o/a" }, { repo: "o/sb" }] },
    bot, tickAt, woken: new Map(), log: () => {}, now: () => clock, sleep: async (ms) => { clock += ms; } });
  return { sent, gets, end: clock };
}

test("한도 깨우기(2.145.0): 깨우기 사이에 한도가 풀리면 정기 깨우기(20분)를 기다리지 않고 1분 뒤 그 저장소 순찰을 깨움", async () => {
  // 퀀트 #579처럼: 깨우기 직후(0분)에는 메모가 없고, 3분에 계획이 한도로 멈추며 12분에 풀린다고 적음.
  const { sent, gets, end } = await runWait((now) => (now >= T0 + 3 * 60000 ? { "o/a": at(12) } : {}));
  assert.deepEqual(sent, [{ at: T0 + 13 * 60000, p: "/repos/o/a/dispatches", event_type: PATROL_EVENT, client_payload: { limit: at(12) } }],
    "12분에 풀림 → 13분에 깨움 (전에는 다음 정기 깨우기인 20분)");
  assert.equal(end, T0 + TICK_MIN * 60000, "정기 깨우기 시각에 돌아감");
  assert.ok(gets.length <= (TICK_MIN / LIMIT_POLL_MIN + 2) * 3, `메모 읽기는 2분마다 저장소 3개 (${gets.length}번)`);
  assert.ok(gets.every((p) => p.includes(encodeURIComponent(CLAUDE_LIMIT_LABEL))));
});

test("한도 깨우기(2.145.0): 시험장도 깨우고, 깨우기 실패는 다음 일을 막지 않음", async () => {
  const { sent } = await runWait(() => ({ "o/sb": at(4), "o/hub": at(-2) }));
  assert.deepEqual(sent.map((s) => [s.p, s.at]), [["/repos/o/hub/dispatches", T0], ["/repos/o/sb/dispatches", T0 + 5 * 60000]]);
  let clock = T0; const tries = [];
  const bot = { get: async (p) => ({ description: claudeLimitDesc(at(-1)) }), post: async (p) => { tries.push(p); if (p.includes("o/hub")) throw new Error("403"); } };
  await waitForTick({ registry: { hub: "o/hub", projects: [{ repo: "o/hub" }, { repo: "o/a" }] }, bot, tickAt: T0 + 60000, woken: new Map(), log: () => {},
    now: () => clock, sleep: async (ms) => { clock += ms; } });
  assert.deepEqual(tries, ["/repos/o/hub/dispatches", "/repos/o/a/dispatches"], "한 저장소 실패에도 나머지는 깨움, 실패한 것도 같은 메모로 되풀이 안 함");
  const memos = await readLimitMemos({ get: async () => { throw new Error("502"); } }, ["o/a"]);
  assert.deepEqual(memos, { "o/a": null }, "못 읽으면 null(다음 읽기에 다시)");
});

test("지킴이 코드가 바뀌면 다음 깨우기에서 새 지킴이에게 넘김(2.145.0)", async () => {
  const text = "console.log('지킴이');\n";
  const git = execFileSync("git", ["hash-object", "--stdin"], { input: text, encoding: "utf8" }).trim();
  assert.equal(blobSha(text), git, "GitHub contents API의 sha와 같은 계산");
  assert.equal(await keeperChanged({ get: async () => ({ sha: git }) }, text), false);
  assert.equal(await keeperChanged({ get: async () => ({ sha: "0".repeat(40) }) }, text), true);
  assert.equal(await keeperChanged({ get: async () => { throw new Error("502"); } }, text), false, "못 읽으면 그대로 돎");
  const src = fs.readFileSync(new URL("./keeper.mjs", import.meta.url), "utf8");
  assert.match(src, /await keeperChanged\(hub, myText\)\) \{[^}]*break; \}/, "바뀌면 루프를 나와 다음 지킴이를 부름");
  assert.match(src, /await waitForTick\(\{ registry, bot, tickAt: nowMs \+ TICK_MIN \* 60000, woken \}\)/, "깨우기 사이는 한도 깨우기를 하며 기다림");
  assert.doesNotMatch(src, /setTimeout\(r, TICK_MIN \* 60000\)/, "20분을 통째로 자지 않음(한도 풀림을 놓침)");
});

test("호출 파일 어긋남(2.145.0): 시험장은 engine-canary 판(정기 실행 없음)과 비교", async () => {
  const reg = { ...DREG, engine: { ...DREG.engine, canaryRef: "engine-canary" } };
  const hubRefs = [];
  const sbWant = (f) => projectCaller(HUBW[f], { hub: "o/hub", ref: "engine-canary", noSchedule: true });
  const proj = { "o/a": { "orchestrator.yml": want("orchestrator.yml"), "pm-merge.yml": want("pm-merge.yml") }, "o/b": { "orchestrator.yml": want("orchestrator.yml"), "pm-merge.yml": want("pm-merge.yml") },
    "o/sb": { "orchestrator.yml": sbWant("orchestrator.yml").replace(/  repository_dispatch:\n    types: \[orch-patrol\]\n/, ""), "pm-merge.yml": sbWant("pm-merge.yml") } };
  const r = await callerDrift({ registry: reg, hubAt: async (f, ref) => { hubRefs.push(ref); return HUBW[f]; }, projectAt: async (repo, f) => proj[repo][f] });
  assert.deepEqual(r.drift, [{ repo: "o/sb", file: "orchestrator.yml", why: "다름" }], "2026-12-20: 시험장에 지킴이 깨우기가 빠진 것을 잡음");
  assert.ok(hubRefs.includes("engine-canary") && hubRefs.includes("engine-stable"));
  proj["o/sb"]["orchestrator.yml"] = sbWant("orchestrator.yml");
  assert.deepEqual((await callerDrift({ registry: reg, hubAt: async (f) => HUBW[f], projectAt: async (repo, f) => proj[repo][f] })).drift, []);
});

test("한도 깨우기 경계(2.145.0): 딱 그 시각·아주 먼 시각·아주 옛 시각·창 끝에 걸친 풀림", async () => {
  const woken = new Map();
  assert.deepEqual(limitWakes({ "o/a": at(0) }, woken, T0 + LIMIT_MARGIN_SEC * 1000).due.length, 1, "풀리고 딱 1분 뒤에 깨움");
  assert.deepEqual(limitWakes({ "o/a": at(0) }, woken, T0 + LIMIT_MARGIN_SEC * 1000 - 1).due.length, 0, "1ms 전은 아직");
  assert.deepEqual(limitWakes({ "o/a": at(-TICK_MIN - 1) }, woken, T0 + LIMIT_MARGIN_SEC * 1000), { due: [], nextAt: null }, "풀린 지 20분 넘으면 안 깨움");
  assert.deepEqual(limitWakes({ "o/a": "9999-12-31T23:59:59Z" }, woken, T0), { due: [], nextAt: null }, "아주 먼 시각은 기다리지 않음");
  assert.deepEqual(limitWakes({ "o/a": "1970-01-01T00:00:00Z" }, woken, T0), { due: [], nextAt: null }, "아주 옛 시각은 안 깨움");
  assert.equal(limitMemoAt({ description: "Claude 사용량 한도 2026-13-45T99:99:99Z까지" }), null, "없는 날짜는 메모로 안 읽음");
  assert.equal(sleepMs(T0, T0 + 60000, Number.MAX_VALUE), 60000);
  // 창 끝에 걸친 풀림: 20분 창이 끝나기 30초 전에 풀리면(깨울 때는 창 끝 30초 뒤) 이번 창에서는 안 깨우고, 다음 창 시작 30초 뒤에 깨움.
  let clock = T0; const sent = []; const woken2 = new Map();
  const reg = { hub: "o/hub", projects: [{ repo: "o/a" }] };
  const bot = { get: async () => ({ description: claudeLimitDesc(new Date(T0 + TICK_MIN * 60000 - 30_000).toISOString()) }), post: async (p) => { sent.push([p, clock]); } };
  const env = { bot, woken: woken2, log: () => {}, now: () => clock, sleep: async (ms) => { clock += ms; } };
  await waitForTick({ registry: reg, tickAt: T0 + TICK_MIN * 60000, ...env });
  assert.deepEqual(sent, [], "이번 창에서는 아직");
  await waitForTick({ registry: reg, tickAt: clock + TICK_MIN * 60000, ...env });
  assert.deepEqual(sent, [["/repos/o/a/dispatches", T0 + TICK_MIN * 60000 + 30_000]], "다음 창으로 이어서, 한 번만");
});
