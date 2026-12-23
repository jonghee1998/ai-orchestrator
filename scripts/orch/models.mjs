#!/usr/bin/env node
// Claude 모델 정책 한 곳 (엔진 2.19.0, 개선 6번). 엔진 워크플로는 모델을 직접 적지 않고 여기서 받는다.
//   node scripts/orch/models.mjs <역할>   → GITHUB_OUTPUT model=<모델> args=<claude_args 조각> why=<대체 이유>
// 역할 → 모델 종류(opus·sonnet)를 정하고, 상황판 스위치(ORCH_OPUS·ORCH_SONNET·ORCH_FABLE)는 core.mjs resolveModel 로 적용한다.
// 둘 다 OFF면 정책 모델을 그대로 낸다 — 실행할지 말지는 각 워크플로의 관문(prepare·gate)이 이미 정한다.
// 스텝 구현·수정 모델은 계획·스텝 지정과 위험 작업 판단이 있어 core.mjs pickModel 이 정한다(여기 표와 별개).
import { pathToFileURL } from "node:url";
import { readSwitches, resolveModel, gateReason, MODEL_HEAVY, MODEL_LIGHT, modelId } from "./core.mjs";
import { swapModel } from "./test-switches.mjs";
import { writeOutputs } from "./gh-output.mjs";   // 2.152.0: GitHub 출력 쓰기 한 곳

/** 역할 → 모델과 이유. 바꿀 때는 이 표만 고치고 매뉴얼 4장 표를 맞춘다(docs 테스트가 확인). */
export const POLICY = {
  "plan-write": { model: MODEL_HEAVY, why: "다음 계획 작성 — 스텝 나누기·완료 기준이 전체 품질을 정함" },
  "plan-audit": { model: MODEL_HEAVY, why: "계획 감사(Codex를 못 쓸 때) — 놓친 위험을 찾는 독립 검토" },
  "step-review": { model: MODEL_HEAVY, why: "스텝 검수(Codex 대체·Codex가 구현한 스텝) — 반영 여부를 정함" },
  "plan-revise": { model: MODEL_LIGHT, why: "계획 수정 — 감사 지적을 반영하는 편집, 다시 감사받음" },
  "idea-review": { model: MODEL_LIGHT, why: "아이디어 검토 — 의견만 남김" },
  "pm-unblock": { model: MODEL_HEAVY, why: "멈춤 진단 — 원인 판단" },
  "pm-merge": { model: MODEL_HEAVY, why: "PM PR 대체 검수 — 반영 여부를 정함" },
  "retro": { model: MODEL_HEAVY, why: "주간 회고 — 한 주의 기록을 종합해 개선안을 냄" },
};

/** @returns {{model: string, args: string, why: string}} */
export function modelFor(role, env = {}) {
  const p = POLICY[role];
  if (!p) throw new Error(`알 수 없는 역할: ${role} (scripts/orch/models.mjs POLICY)`);
  const r = resolveModel({ model: p.model, why: "" }, readSwitches(env));
  const model = modelId(swapModel(r.hold ? p.model : r.model, env));   // 2.147.0: 시험장 모델 바꿔 시험 · 2.148.0: 정식 이름(Opus 5.6)
  return { model, args: `--model ${model}`, why: r.hold ? "" : r.why.replace(/^ → /, "") };
}

/**
 * 2.98.0 계획 쓰기·계획 수정처럼 "Claude가 쓰고, Claude가 못 쓰면 Codex가 대신 쓰는" 단계의 관문 한 곳.
 * 상황판 스위치를 엔진 스텝과 똑같이 따른다:
 *   전체 일시정지·주간 사용량 잠금 → 건너뜀(gateReason)
 *   이 역할의 Claude 모델이 꺼짐(대체 모델도 꺼짐) → Codex 개발 대체(ORCH_CODEX·ORCH_CODEX_DEV)가 켜져 있으면 Codex만 씀, 아니면 건너뜀
 * 전엔 이 두 단계가 자동 모드만 보고, 일시정지 중에도 계획을 쓰고 Claude가 모두 꺼져도 Opus로 썼다(12-13 스위치 점검).
 * 2.213.0: Codex가 지금 되는지(한도·로그인·열쇠, codex-memo.codexOpen)를 codex로 넘기면 그 답을 쓴다 — 안 되면 쓸 AI가 없으므로 건너뜀.
 *   전엔 스위치만 봐서, 아무 AI도 돌지 않은 채 '실패'로 세거나 못 고친 계획을 그대로 시작할 수 있었다(#938 검수 지적).
 * @returns {{skip: boolean, reason?: string, claude?: boolean}}
 */
export function writerGate(role, sw, nowMs = Date.now(), codex = true) {
  const closed = gateReason(sw, nowMs);
  if (closed) return { skip: true, reason: closed };
  const p = POLICY[role];
  if (!p) throw new Error(`알 수 없는 역할: ${role} (scripts/orch/models.mjs POLICY)`);
  const hold = resolveModel({ model: p.model, why: "" }, sw).hold;
  if (!hold) return { skip: false, claude: true };
  if (sw.codex && sw.codexDev && codex) return { skip: false, claude: false };
  if (sw.codex && sw.codexDev) return { skip: true, reason: `${hold} · Codex도 지금 못 씀(한도·로그인)` };
  return { skip: true, reason: `${hold} · Codex 개발 대체도 꺼짐` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const m = modelFor(process.argv[2], process.env);
  const out = `model=${m.model}\nargs=${m.args}\nwhy=${m.why}\n`;
  writeOutputs({ model: m.model, args: m.args, why: m.why });
  process.stdout.write(out);
}
