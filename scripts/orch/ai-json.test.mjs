// 2.147.1: AI가 결과 파일에 쓴 JSON을 읽는 곳 다섯(검수 판정·계획 감사·계획 고치기·PM 막힘 풀기·아이디어 의견)과 다음 계획.
// 계기: Claude 5.6부터 API 양식 보장이 빠짐(12-21 변경 기록, 사용자 12-22 "저것들 위주로 확인/테스트 할것들 해봐").
// 깨진 답이 통과·승인·재개로 읽히면 안 되고, 통째로 감싼 코드 블록은 다섯 곳 모두 같게 읽어야 한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { parseReview } from "./plan-review.mjs";
import { checkRevised } from "./plan-revise.mjs";
import { parseClaude } from "./idea-review.mjs";
import { parseNextPlan } from "./plan-next.mjs";
import { applyDecision } from "./pm-unblock.mjs";

const plan = { goal: "g", context: "c", steps: [{ id: 1, title: "t", task: "x", done_when: ["a"], paths: ["a.mjs"], needs: [] }] };
const READERS = {
  "검수 판정 REVIEW.json": ['{"verdict":"PASS","summary":"좋음","findings":[]}', (t) => C.parseReviewFile(t)?.verdict ?? null, "PASS"],
  "계획 감사 PLAN_REVIEW.json": ['{"verdict":"OK","summary":"좋음","findings":[]}', (t) => parseReview(t)?.verdict ?? null, "OK"],
  "계획 고치기 PLAN_REVISED.json": [JSON.stringify(plan), (t) => (checkRevised(t, plan, { final: true }).ok ? "ok" : null), "ok"],
  "PM 막힘 풀기 PM_DECISION.json": ['{"action":"resume","cause":"원인","notes":[{"step":1,"text":"[PM 지시] x"}]}', (t) => { const r = applyDecision(plan, t); return r.ok ? r.action : null; }, "resume"],
  "아이디어 의견 IDEA_REVIEW.json": ['{"claude":{"value":"high","effort":"S","risk":"low","steps":1,"recommend":"now","reasons":"r"},"summary":{"recommend":"now","text":"t","agree":"a","disagree":"d"}}', (t) => parseClaude(t)?.summary?.recommend ?? null, "now"],
};
const BROKEN = (j) => ({
  "앞에 설명 글": "검수 결과입니다.\n" + j,
  "뒤에 설명 글": j + "\n이상입니다.",
  "뒤 쉼표": j.replace(/\}$/, ",}"),
  "중간에 잘림": j.slice(0, Math.floor(j.length * 0.6)),
  "빈 파일": "",
  "없음(undefined)": undefined,
  "두 번 씀": j + "\n" + j,
  "작은따옴표": j.replace(/"/g, "'"),
  "닫는 블록 없이 잘림": "```json\n" + j.slice(0, Math.floor(j.length * 0.6)),
});

test("2.147.1 깨진 AI 결과는 다섯 곳 모두 통과·승인·재개로 읽히지 않고 예외도 없음", () => {
  for (const [name, [good, read, ok]] of Object.entries(READERS)) {
    assert.equal(read(good), ok, `${name}: 정상 답`);
    for (const [k, t] of Object.entries(BROKEN(good))) assert.equal(read(t), null, `${name}: ${k}`);
  }
});

test("2.147.1 통째로 감싼 코드 블록·BOM·앞뒤 빈 줄은 다섯 곳 모두 같게 읽음(전에는 검수 판정만 못 읽어 같은 커밋 재검수)", () => {
  for (const [name, [good, read, ok]] of Object.entries(READERS)) {
    for (const t of ["```json\n" + good + "\n```", "```\n" + good + "\n```", "\ufeff" + good, "\n\n" + good + "\n\n"]) assert.equal(read(t), ok, `${name}: ${JSON.stringify(t.slice(0, 12))}`);
  }
  // 감싸도 내용 검사는 그대로: 블록 안 FAIL 지적 없음·모르는 판정은 여전히 못 씀
  assert.equal(C.parseReviewFile('```json\n{"verdict":"FAIL","summary":"x","findings":[]}\n```'), null);
  assert.equal(C.parseReviewFile('```json\n{"verdict":"pass","summary":"x","findings":[]}\n```'), null);
  assert.equal(parseReview('```json\n{"verdict":"REVISE","summary":"x","findings":[{"step":1,"severity":"low","body":"b"}]}\n```'), null);
});

test("2.147.1 다음 계획(NEXT_PLAN.md)은 블록이 없거나 잘리면 계획으로 안 침", () => {
  const np = `[plan] 제목\n\n본문\n\n\`\`\`json\n${JSON.stringify(plan)}\n\`\`\``;
  assert.ok(!parseNextPlan(np).error);
  for (const t of [`[plan] 제목\n\n${JSON.stringify(plan)}`, np.slice(0, np.length - 30), ""]) assert.ok(parseNextPlan(t).error, JSON.stringify(t.slice(-20)));
});

test("2.147.1 AI JSON 다듬기는 core.mjs 한 곳 — 다른 엔진 파일에 같은 정규식 복사본이 없어야 함", () => {
  const dir = new URL("./", import.meta.url);
  const copies = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs") && f !== "core.mjs")
    .filter((f) => fs.readFileSync(new URL(f, dir), "utf8").includes('replace(/^```(?:json)?'));
  assert.deepEqual(copies, []);
});
