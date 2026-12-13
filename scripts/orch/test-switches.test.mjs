// 2.100.0 시험장 시험 스위치: 시험장에서만, 기한 안에서만, 정해진 스위치만 덮고, 가짜 한도는 진짜 한도 코드가 읽는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { readTestSwitches, withTestSwitches, fakeLimitTranscript, gateLines, SANDBOX_REPO, MAX_HOURS } from "./test-switches.mjs";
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

// 2.100.0 검수 지적: 워크플로 단계 조건(if:)이 vars.ORCH_CODEX 를 직접 봐서 시험 스위치가 안 먹었다.
test("2.100.0 단계 조건용 값: 시험 스위치가 codex·codexDev를 덮을 때만 ORCH_GATE_* 줄을 낸다", () => {
  assert.deepEqual(gateLines(box({ until: iso(60), switches: { codex: "off", codexDev: "on", fable: "off" } }), NOW),
    ["ORCH_GATE_CODEX=off", "ORCH_GATE_CODEX_DEV=on"]);
  assert.deepEqual(gateLines(box({ until: iso(60), switches: { fable: "off" } }), NOW), []);
  assert.deepEqual(gateLines({ ...box({ until: iso(60), switches: { codex: "off" } }), GITHUB_REPOSITORY: "jonghee1998/Quant-Auto-Trade" }, NOW), []);
  assert.deepEqual(gateLines(box({ until: iso(-1), switches: { codex: "off" } }), NOW), []);
});

test("2.100.0 단계 조건 계약: 엔진 워크플로 단계 if:는 Codex 스위치를 ORCH_GATE_*를 먼저 보고, 시험장 단계가 그 값을 쓴다", () => {
  const dir = ".github/workflows";
  for (const f of fs.readdirSync(dir).filter((x) => /^engine-.*\.yml$/.test(x))) {
    const y = fs.readFileSync(`${dir}/${f}`, "utf8");
    const stepIfs = y.split("\n").filter((l) => /^ {8}if: /.test(l));
    for (const l of stepIfs) {
      assert.ok(!/(?<!\|\| )vars\.ORCH_CODEX != 'off'/.test(l), `${f}: 단계 조건이 vars.ORCH_CODEX를 직접 봄 → ${l.trim()}`);
      assert.ok(!/(?<!\|\| )vars\.ORCH_CODEX_DEV != 'off'/.test(l), `${f}: 단계 조건이 vars.ORCH_CODEX_DEV를 직접 봄 → ${l.trim()}`);
    }
    if (stepIfs.some((l) => l.includes("env.ORCH_GATE_CODEX"))) {
      const sb = y.indexOf("Sandbox test switches"), first = y.indexOf("env.ORCH_GATE_CODEX");
      assert.ok(sb >= 0 && sb < first, `${f}: 시험장 단계가 Codex 조건 단계보다 앞에 있어야 함`);
      assert.match(y, /test-switches\.mjs" gate/, `${f}: 시험장 단계가 gate 값을 써야 함`);
    }
  }
});
