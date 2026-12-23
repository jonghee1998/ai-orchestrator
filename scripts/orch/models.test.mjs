import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import test from "node:test";
import assert from "node:assert/strict";
import { POLICY, modelFor } from "./models.mjs";
import { decideGate } from "./gate.mjs";

const NOON = Date.parse("2026-12-11T03:00:00Z");

test("모델 정책(2.19.0): 계획 작성·감사 대체·스텝 검수 대체는 Opus, 계획 수정·아이디어 검토는 Sonnet", () => {
  for (const r of ["plan-write", "plan-audit", "step-review", "pm-unblock", "pm-merge", "retro"]) assert.equal(modelFor(r).model, "claude-opus-5-6", r);   // 2.148.0: 엔진 안 "opus" → 정식 이름
  for (const r of ["plan-revise", "idea-review"]) assert.equal(modelFor(r).model, "sonnet", r);
  for (const [r, p] of Object.entries(POLICY)) assert.ok(p.why.length > 5, `${r}: 이유`);
});

test("모델 정책: 스위치 적용(Opus OFF → Sonnet, Sonnet OFF → Opus), 둘 다 OFF면 정책 모델 그대로, 모르는 역할은 오류", () => {
  assert.deepEqual(modelFor("plan-write", { ORCH_OPUS: "off" }), { model: "sonnet", args: "--model sonnet", why: "Opus OFF라 Sonnet" });
  assert.deepEqual(modelFor("plan-revise", { ORCH_SONNET: "off" }), { model: "claude-opus-5-6", args: "--model claude-opus-5-6", why: "Sonnet OFF라 Opus" });
  assert.equal(modelFor("plan-write", { ORCH_OPUS: "off", ORCH_SONNET: "off" }).model, "claude-opus-5-6");
  assert.throws(() => modelFor("nope"), /알 수 없는 역할/);
});

test("gate.mjs 는 역할 이름도 받아 정책 모델로 판단(엔진 밖 AI 워크플로·pm-merge·pm-unblock·회고)", () => {
  assert.equal(decideGate("pm-merge", {}, NOON).args, "--model claude-opus-5-6");
  assert.equal(decideGate("idea-review", {}, NOON).args, "--model sonnet");
  assert.equal(decideGate("retro", { ORCH_OPUS: "off" }, NOON).args, "--model sonnet");
  assert.equal(decideGate("pm-unblock", { ORCH_OPUS: "off", ORCH_SONNET: "off" }, NOON).run, false);
});

test("매뉴얼 7장 역할별 모델 표가 POLICY와 같음(표만 바뀌고 코드가 안 바뀌는 일 방지)", async () => {
  const fs = await import("node:fs");
  const md = fs.readFileSync(new URL("../../docs/ORCH_MANUAL.md", import.meta.url), "utf8");
  const rows = new Map([...md.matchAll(/^\| `([a-z-]+)` \| (opus|sonnet|fable) \| (.+?) \|$/gm)].map((m) => [m[1], { model: m[2], why: m[3] }]));
  assert.deepEqual([...rows.keys()].sort(), Object.keys(POLICY).sort());
  for (const [r, p] of Object.entries(POLICY)) {
    assert.equal(rows.get(r).model, p.model, `${r}: 매뉴얼 모델`);
    assert.equal(rows.get(r).why, p.why, `${r}: 매뉴얼 이유`);
  }
});

// 2.98.0 재발 방지(12-13 스위치 점검): 계획 쓰기·수정이 일시정지·모델 OFF를 무시하고 Opus로 계획을 썼다.
import { writerGate } from "./models.mjs";
import * as C2 from "./core.mjs";
test("2.98.0 writerGate: 계획 쓰기·수정도 엔진 스텝과 같은 스위치 규칙", () => {
  const sw = (o = {}) => C2.readSwitches({ ORCH_AUTO: "on", ...o });
  assert.deepEqual(writerGate("plan-write", sw()), { skip: false, claude: true });
  assert.equal(writerGate("plan-write", sw({ ORCH_PAUSED: "on" })).skip, true, "일시정지 → 안 씀");
  assert.equal(writerGate("plan-write", sw({ ORCH_CLAUDE_LOCK: "주간 잠금" })).skip, true, "주간 사용량 잠금 → 안 씀");
  // 2.104.0: 작업 시간대는 없앰 — ORCH_WINDOW가 남아 있어도 막지 않음
  assert.equal(writerGate("plan-write", sw({ ORCH_WINDOW: "02:00-02:01" })).skip, false, "ORCH_WINDOW는 무시");
  // Claude 모두 꺼짐 → Codex 개발 대체가 켜져 있으면 Codex만, 꺼져 있으면 안 씀
  const off = { ORCH_SONNET: "off", ORCH_OPUS: "off" };
  assert.deepEqual(writerGate("plan-write", sw(off)), { skip: false, claude: false });
  assert.equal(writerGate("plan-write", sw({ ...off, ORCH_CODEX_DEV: "off" })).skip, true);
  assert.equal(writerGate("plan-revise", sw({ ...off, ORCH_CODEX: "off" })).skip, true);
  // 한쪽만 꺼지면 다른 Claude 모델로 씀(엔진 resolveModel과 같음)
  assert.deepEqual(writerGate("plan-write", sw({ ORCH_OPUS: "off" })), { skip: false, claude: true });
  assert.deepEqual(writerGate("plan-revise", sw({ ORCH_SONNET: "off" })), { skip: false, claude: true });
});

test("2.98.0 사람 결정(12-13 '추천대로'): 합치기·계획 쓰기는 Opus 그대로", async () => {
  const { POLICY } = await import("./models.mjs");
  for (const r of ["pm-merge", "plan-write"]) assert.equal(POLICY[r].model, "opus", `${r}는 Opus — 바꾸려면 사람 결정이 먼저`);
});
