import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.100.0 시험장 시험 스위치: 시험장에서만, 기한 안에서만, 정해진 스위치만 덮고, 가짜 한도는 진짜 한도 코드가 읽는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { readTestSwitches, withTestSwitches, fakeLimitTranscript, gateLines, SANDBOX_REPO, MAX_HOURS, SWITCH_ENV } from "./test-switches.mjs";
import { limitUntil } from "./limit.mjs";

const NOW = Date.parse("2026-12-13T06:00:00Z");
const iso = (min) => new Date(NOW + min * 60_000).toISOString();
const box = (j, extra = {}) => ({ GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: JSON.stringify(j), ...extra });

test("2.100.0 시험 스위치는 시험장에서만 덮는다", () => {
  const j = { until: iso(60), switches: { fable: "off", codex: "off" } };
  assert.equal(readTestSwitches({ ...box(j), GITHUB_REPOSITORY: "jonghee1998/Quant-Auto-Trade" }, NOW), null);
  const other = { GITHUB_REPOSITORY: "jonghee1998/Quant-Auto-Trade", ORCH_TEST_SWITCHES: JSON.stringify(j), ORCH_FABLE: "on" };
  assert.equal(withTestSwitches(other, NOW), other);
  const t = readTestSwitches(box(j), NOW);
  assert.deepEqual(t.switches, { ORCH_FABLE: "off", ORCH_CODEX: "off" });
  const e = withTestSwitches(box(j, { ORCH_FABLE: "on", ORCH_OPUS: "on" }), NOW);
  assert.equal(e.ORCH_FABLE, "off");
  assert.equal(e.ORCH_OPUS, "on");
});

test("2.100.0 기한이 지났거나 너무 멀거나 형식이 틀리면 통째로 무시", () => {
  assert.equal(readTestSwitches(box({ until: iso(-1), switches: { fable: "off" } }), NOW), null);
  assert.equal(readTestSwitches(box({ until: iso(MAX_HOURS * 60 + 5), switches: { fable: "off" } }), NOW), null);
  assert.equal(readTestSwitches({ GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: "{oops" }, NOW), null);
  assert.equal(readTestSwitches({ GITHUB_REPOSITORY: SANDBOX_REPO }, NOW), null);
  // 모르는 키·이상한 값은 버린다
  const t = readTestSwitches(box({ until: iso(30), switches: { fable: "off", BOT_PAT: "x", window: "$(rm -rf /)", paused: "on" } }), NOW);
  assert.deepEqual(t.switches, { ORCH_FABLE: "off", ORCH_PAUSED: "on" });
});

test("2.100.0 readSwitches·parallelCap 이 시험 스위치를 따른다(엔진의 모든 스위치 판단이 한 곳을 지남)", () => {
  const j = { until: new Date(Date.now() + 3600_000).toISOString(), switches: { fable: "off", sonnet: "off", codexDev: "off", auto: "on", parallel: "1" } };
  const sw = C.readSwitches(box(j));
  assert.equal(sw.fable, false);
  assert.equal(sw.sonnet, false);
  assert.equal(sw.codexDev, false);
  assert.equal(sw.auto, true);
  assert.equal(C.parallelCap(box(j)), 1);
  assert.deepEqual(C.resolveModel({ model: C.MODEL_FABLE, why: "계획 지정" }, sw), { model: C.MODEL_HEAVY, why: "계획 지정 → Fable OFF라 Opus" });
  assert.equal(C.readSwitches({ GITHUB_REPOSITORY: "jonghee1998/ai-teaching", ORCH_TEST_SWITCHES: JSON.stringify(j) }).fable, true);
});

test("2.100.0 가짜 Claude 한도 대본은 진짜 한도 판정(limit.mjs)이 그 시각으로 읽는다", () => {
  const until = new Date(Math.floor((Date.now() + 40 * 60_000) / 1000) * 1000).toISOString();
  assert.equal(limitUntil(fakeLimitTranscript(until)), until);
  const t = readTestSwitches(box({ until: iso(120), fakeClaudeLimitUntil: iso(40) }), NOW);
  assert.equal(t.fakeClaudeLimitUntil, iso(40));
  assert.equal(readTestSwitches(box({ until: iso(120), fakeClaudeLimitUntil: iso(-5) }), NOW).fakeClaudeLimitUntil, null);
});

test("2.100.0 스위치를 읽는 엔진 워크플로마다 시험장 시험 스위치 단계가 엔진 내려받기 바로 뒤에 있음", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  for (const f of fs.readdirSync(dir).filter((x) => /^engine-.*\.yml$/.test(x))) {
    const s = fs.readFileSync(new URL(f, dir), "utf8");
    if (!/vars\.ORCH_(SONNET|OPUS|FABLE|CODEX|AUTO|PAUSED)/.test(s)) continue;
    const engines = s.split("- name: Engine scripts").length - 1;
    const steps = s.split("- name: Sandbox test switches").length - 1;
    assert.ok(engines >= 1, f);
    assert.equal(steps, engines, `${f}: 엔진 내려받기마다 시험 스위치 단계`);
    assert.match(s, /if: github\.repository == 'jonghee1998\/orch-sandbox'/, f);
  }
  const w = fs.readFileSync(new URL("engine-claude-work.yml", dir), "utf8");
  assert.match(w, /- name: Claude\n\s+if: [^\n]*steps\.prep\.outputs\.fake_limit != 'true'/);
  const lim = w.indexOf("orch/limit.mjs"), fail = w.indexOf("Sandbox fake Claude limit ends the job"), commit = w.indexOf("- name: Commit and push");
  assert.ok(lim > 0 && fail > lim && commit > fail, "가짜 한도 끝내기 단계는 한도 판정 뒤, 커밋 앞");
});

// 2.100.0 검수 지적(2번): 단계 조건(if:)뿐 아니라 셸에서 AI를 고르는 단계(예전 pm-unblock "Which PM AIs are ON",
// plan-review "Decide Claude fallback" 등)도 vars.ORCH_* 를 직접 봐서 시험 스위치가 안 먹었다 → 모든 스위치를 ORCH_GATE_*.
test("2.100.0 단계용 값: 시험 스위치가 덮는 스위치만 ORCH_GATE_* 줄을 낸다(2.104.0 작업 시간대 삭제)", () => {
  assert.deepEqual(gateLines(box({ until: iso(60), switches: { codex: "off", codexDev: "on", fable: "off" } }), NOW).sort(),
    ["ORCH_GATE_CODEX=off", "ORCH_GATE_CODEX_DEV=on", "ORCH_GATE_FABLE=off"]);
  assert.deepEqual(gateLines(box({ until: iso(60), switches: { opus: "off", sonnet: "off", paused: "on", auto: "on", window: "02:00-02:01", parallel: "1", join: "off" } }), NOW).sort(),
    ["ORCH_GATE_AUTO=on", "ORCH_GATE_JOIN_STEPS=off", "ORCH_GATE_OPUS=off", "ORCH_GATE_PARALLEL=1", "ORCH_GATE_PAUSED=on", "ORCH_GATE_SONNET=off"], "window는 모르는 키라 버림(2.104.0)");
  assert.deepEqual(gateLines(box({ until: iso(60), switches: {} }), NOW), []);
  assert.deepEqual(gateLines({ ...box({ until: iso(60), switches: { codex: "off" } }), GITHUB_REPOSITORY: "jonghee1998/Quant-Auto-Trade" }, NOW), []);
  assert.deepEqual(gateLines(box({ until: iso(-1), switches: { codex: "off" } }), NOW), []);
});

test("2.249.0 설명서의 '덮을 수 있는 스위치' 목록이 엔진과 같다", { skip: !fs.existsSync("docs/ORCH_MANUAL.md") }, () => {
  const [, list] = /덮을 수 있는 스위치는 (\S+)뿐입니다/.exec(fs.readFileSync("docs/ORCH_MANUAL.md", "utf8"));
  assert.deepEqual(list.split("·").sort(), Object.keys(SWITCH_ENV).sort());
});

test("2.100.0 스위치 계약: 엔진 워크플로는 스위치를 (env.ORCH_GATE_X || vars.ORCH_X)로만 읽고, 그 잡에서 시험장 단계가 먼저 돈다", () => {
  const dir = ".github/workflows";
  const SW = Object.values(SWITCH_ENV).map((k) => k.replace(/^ORCH_/, "")).sort((x, y) => y.length - x.length).join("|");   // 2.249.0: 목록은 엔진의 것 그대로
  const bare = new RegExp(`(?<!\\|\\| )vars\\.ORCH_(${SW})\\b`);
  for (const f of fs.readdirSync(dir).filter((x) => /^engine-.*\.yml$/.test(x))) {
    const lines = fs.readFileSync(`${dir}/${f}`, "utf8").split("\n");
    let job = "", sandboxSeen = false, inSandbox = false, gateCalled = false;
    for (const l of lines) {
      if (/^  [A-Za-z0-9_-]+:\s*$/.test(l)) { job = l.trim(); sandboxSeen = false; inSandbox = false; gateCalled = false; }
      if (/^ {6}- /.test(l)) inSandbox = l.includes("Sandbox test switches");
      if (inSandbox) { sandboxSeen = true; if (/test-switches\.mjs" gate/.test(l)) gateCalled = true; }
      if (bare.test(l)) {
        const ok = (inSandbox && /^ {10}ORCH_CODEX(_DEV)?: \$\{\{ vars\.ORCH_CODEX(_DEV)? \}\}/.test(l))
          || (f === "engine-codex-keepalive.yml" && /^ {4}if: vars\.ORCH_CODEX != 'off'/.test(l)); // 잡 단위 if는 env를 못 읽음(문서에 적은 예외)
        assert.ok(ok, `${f} ${job}: 스위치를 vars로 직접 읽음 → ${l.trim()}`);
      }
      if (/env\.ORCH_GATE_/.test(l)) {
        assert.ok(sandboxSeen && !inSandbox, `${f} ${job}: 시험장 단계보다 앞에서 ORCH_GATE를 읽음 → ${l.trim()}`);
        assert.ok(gateCalled, `${f} ${job}: 시험장 단계가 gate 값을 쓰지 않음`);
      }
    }
  }
});

// 2.147.0: 새 모델(Opus 5.6·Sonnet 5.6)을 시험장에서만 같은 계획으로 비교 — 사용자 12-22 "엔진 5.6으로 시험해".
test("2.147.0 모델 바꿔 시험: 시험장·기한 안에서만, 같은 계열 정식 이름만", async () => {
  const { swapModel, swapModelArgs } = await import("./test-switches.mjs");
  const models = { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6" };
  const e = box({ until: iso(60), models });
  assert.deepEqual(readTestSwitches(e, NOW).models, { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6" });
  assert.equal(swapModel("opus", e, NOW), "claude-opus-5-6");
  assert.equal(swapModel("sonnet", e, NOW), "claude-sonnet-5-6");
  assert.equal(swapModel(C.MODEL_FABLE, e, NOW), C.MODEL_FABLE, "안 적은 모델은 그대로");
  assert.equal(swapModelArgs("--model opus", e, NOW), "--model claude-opus-5-6");
  assert.equal(swapModelArgs(`--model ${C.MODEL_FABLE} --fallback-model opus`, e, NOW), `--model ${C.MODEL_FABLE} --fallback-model claude-opus-5-6`);
  // 다른 저장소·기한 지남·파일 없음 → 아무것도 안 바뀜(전 프로젝트에 새 모델이 새어 나가지 않게)
  const other = { ...e, GITHUB_REPOSITORY: "jonghee1998/Quant-Auto-Trade" };
  assert.equal(swapModelArgs("--model opus", other, NOW), "--model opus");
  assert.equal(swapModel("opus", other, NOW), "opus");
  assert.equal(swapModelArgs("--model opus", box({ until: iso(-1), models }), NOW), "--model opus");
  assert.equal(swapModelArgs("--model sonnet", { GITHUB_REPOSITORY: SANDBOX_REPO }, NOW), "--model sonnet");
  // 계열이 다르거나 이상한 글자는 버림
  const bad = readTestSwitches(box({ until: iso(60), models: { opus: "claude-sonnet-5-6", sonnet: "sonnet; rm -rf /", fable: "claude-fable-9", haiku: "claude-haiku-5-5", x: "claude-opus-5-6" } }), NOW);
  assert.deepEqual(bad.models, { "claude-fable-5-2": "claude-fable-9" });
  assert.deepEqual(readTestSwitches(box({ until: iso(60), models: "claude-opus-5-6" }), NOW).models, {});
  assert.equal(swapModelArgs("", e, NOW), "");
});

test("2.147.0 모델 바꿔 시험이 엔진의 모델 출력 세 곳(구현 준비·역할별 모델·AI 단계 관문)에 다 걸림", async () => {
  const { modelFor } = await import("./models.mjs");
  const { decideGate } = await import("./gate.mjs");
  const live = { GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: JSON.stringify({ until: new Date(Date.now() + 3600_000).toISOString(), models: { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6" } }) };
  assert.equal(modelFor("plan-write", live).args, "--model claude-opus-5-6");
  assert.equal(modelFor("step-review", live).args, `--model ${/opus/.test(modelFor("step-review", {}).model) ? "claude-opus-5-6" : "claude-sonnet-5-6"}`);
  assert.equal(modelFor("plan-write", {}).args, "--model claude-opus-5-6", "시험장 밖은 기본(2.148.0 Opus 5.6)");
  const g = decideGate("opus", live);
  assert.equal(g.args, "--model claude-opus-5-6");
  assert.equal(decideGate("sonnet", live).args, "--model claude-sonnet-5-6");
  assert.equal(decideGate("opus", {}).args, "--model claude-opus-5-6");
  // 구현 준비(main.mjs)는 claude_args 를 만들 때 swapModelArgs 를 지난다 — 코드에서 빠지면 5.6 시험이 구현만 5.5로 도는 일이 생김.
  const main = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(main, /setOutput\("model_args", modelArgs\)/);
  assert.match(main, /const modelArgs = C\.modelIdArgs\(swapModelArgs\(/);
  // 엔진 안에서 --model 을 만드는 곳은 이 세 곳뿐이어야 한다(새로 생기면 바꿔 시험에서 빠짐).
  const dir = new URL("./", import.meta.url);
  const makers = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
    .filter((f) => /`--model \$\{/.test(fs.readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(makers.sort(), ["gate.mjs", "main.mjs", "models.mjs"]);
});
