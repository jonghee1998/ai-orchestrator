import test from "node:test";
import assert from "node:assert/strict";
import { POLICY, modelFor } from "./models.mjs";
import { decideGate } from "./gate.mjs";

const NOON = Date.parse("2026-12-11T03:00:00Z");

test("모델 정책(2.19.0): 계획 작성·감사 대체·스텝 검수 대체는 Opus, 계획 수정·아이디어 검토는 Sonnet", () => {
  for (const r of ["plan-write", "plan-audit", "step-review", "pm-unblock", "pm-merge", "retro"]) assert.equal(modelFor(r).model, "opus", r);
  for (const r of ["plan-revise", "idea-review"]) assert.equal(modelFor(r).model, "sonnet", r);
  for (const [r, p] of Object.entries(POLICY)) assert.ok(p.why.length > 5, `${r}: 이유`);
});

test("모델 정책: 스위치 적용(Opus OFF → Sonnet, Sonnet OFF → Opus), 둘 다 OFF면 정책 모델 그대로, 모르는 역할은 오류", () => {
  assert.deepEqual(modelFor("plan-write", { ORCH_OPUS: "off" }), { model: "sonnet", args: "--model sonnet", why: "Opus OFF라 Sonnet" });
  assert.deepEqual(modelFor("plan-revise", { ORCH_SONNET: "off" }), { model: "opus", args: "--model opus", why: "Sonnet OFF라 Opus" });
  assert.equal(modelFor("plan-write", { ORCH_OPUS: "off", ORCH_SONNET: "off" }).model, "opus");
  assert.throws(() => modelFor("nope"), /알 수 없는 역할/);
});

test("gate.mjs 는 역할 이름도 받아 정책 모델로 판단(엔진 밖 AI 워크플로·pm-merge·pm-unblock·회고)", () => {
  assert.equal(decideGate("pm-merge", {}, NOON).args, "--model opus");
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
