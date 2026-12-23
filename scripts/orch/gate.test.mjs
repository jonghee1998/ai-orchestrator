import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideGate } from "./gate.mjs";

// 2026-12-01 03:00 UTC = 12:00 KST
const NOON = Date.parse("2026-12-01T03:00:00Z");

test("gate: 기본값이면 요청한 모델 그대로", () => {
  assert.deepEqual(decideGate("opus", {}, NOON), { run: true, args: "--model claude-opus-5-6", model: "claude-opus-5-6", reason: "" });
  assert.equal(decideGate("sonnet", {}, NOON).args, "--model sonnet");
  assert.equal(decideGate("fable", {}, NOON).args, "--model claude-fable-5-2 --fallback-model claude-opus-5-6");
  assert.equal(decideGate("codex", {}, NOON).run, true);
});

test("gate: 전체 일시정지면 모든 종류가 건너뜀", () => {
  for (const k of ["sonnet", "opus", "fable", "codex"]) {
    const p = decideGate(k, { ORCH_PAUSED: "on" }, NOON);
    assert.equal(p.run, false, k);
    assert.match(p.reason, /ORCH_PAUSED/);
  }
});

// 2.104.0 재발 방지: 작업 시간대를 없앴다 — 저장소에 ORCH_WINDOW가 남아 있어도 관문은 닫히지 않는다.
test("2.104.0 재발 방지: 관문(gate.mjs)은 ORCH_WINDOW가 남아 있어도 막지 않음", () => {
  for (const k of ["sonnet", "opus", "fable", "codex"]) {
    for (const w of ["22:00-06:00", "02:00-02:01", "엉터리"]) assert.equal(decideGate(k, { ORCH_WINDOW: w }, NOON).run, true, `${k} ${w}`);
  }
});

test("gate: 모델 대체 규칙은 엔진(resolveModel)과 같음", () => {
  assert.equal(decideGate("fable", { ORCH_FABLE: "off" }, NOON).args, "--model claude-opus-5-6");
  assert.equal(decideGate("fable", { ORCH_FABLE: "off", ORCH_OPUS: "off" }, NOON).args, "--model sonnet");
  assert.equal(decideGate("fable", { ORCH_OPUS: "off" }, NOON).args, "--model claude-fable-5-2 --fallback-model sonnet");
  assert.equal(decideGate("opus", { ORCH_OPUS: "off" }, NOON).args, "--model sonnet");
  assert.match(decideGate("opus", { ORCH_OPUS: "off" }, NOON).reason, /Opus OFF/);
  assert.equal(decideGate("sonnet", { ORCH_SONNET: "off" }, NOON).args, "--model claude-opus-5-6");
  const all = decideGate("fable", { ORCH_FABLE: "off", ORCH_OPUS: "off", ORCH_SONNET: "off" }, NOON);
  assert.equal(all.run, false);
  assert.equal(decideGate("codex", { ORCH_CODEX: "off" }, NOON).run, false);
});

test("gate: 모르는 종류는 실행하지 않음", () => {
  assert.equal(decideGate("gpt", {}, NOON).run, false);
  assert.equal(decideGate(undefined, {}, NOON).run, false);
});
