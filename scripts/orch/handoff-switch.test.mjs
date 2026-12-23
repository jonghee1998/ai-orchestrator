import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.154.0 시험장 전용 handoff 시험 스위치: 인수인계 글(.orch/SUMMARY.md)을 handoff 다섯 절로 쓰게 하고 앞 글을 그대로 넘긴다.
// 꺼짐(또는 시험장 밖·기한 지남)이면 지시가 글자 하나까지 같아야 한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { readTestSwitches, handoffOn, SANDBOX_REPO, MAX_HOURS, SWITCH_ENV } from "./test-switches.mjs";

const NOW = Date.parse("2026-12-22T06:00:00Z");
const iso = (ms) => new Date(NOW + ms).toISOString();
const box = (j, repo = SANDBOX_REPO) => ({ GITHUB_REPOSITORY: repo, ORCH_TEST_SWITCHES: typeof j === "string" ? j : JSON.stringify(j) });
const ON = { until: iso(3600_000), handoff: true };

const plan = {
  goal: "목표", context: "맥락", max_retries: 3,
  steps: [1, 2, 3].map((id) => ({ id, title: `스텝${id}`, task: "할 일", done_when: ["a", "b"], stop_if: ["x"], paths: [`src/${id}`] })),
};
// 2.153.0까지 RULES에 글자 그대로 있던 두 줄 — 꺼짐이면 지시에 이 글자가 그대로 있어야 한다.
const OLD_FMT = "  - `## 변경 요약` 3~5줄\n\n  - `## 완료 기준 확인` done_when 항목별 ✅/❌와 근거(실행한 명령과 실제 출력 숫자)";
const prompts = () => ({
  implement: C.implementPrompt(plan, 2),
  lanes: C.implementPrompt(plan, 3, { passed: [1], concurrent: [2] }),
  fix: C.fixPrompt(plan, 2, { round: 1, maxRetries: 3, findings: [{ path: "a.js", line: 1, body: "x" }], reviewBodies: ["r"], ciFailed: [] }),
  merge: C.mergePrompt(plan, 3, ["a"]),
  finalReviewFix: C.finalReviewFixPrompt(plan, { findings: [] }),
  finalCiFix: C.finalCiFixPrompt(plan, []),
});
const HEADS = ["## 변경 요약", "## 정한 것과 이유", "## 안 한 것·남은 것", "## 다음 단계가 알아야 할 것", "## 완료 기준 확인"].map((h) => `\`${h}\``);

test("2.154.0 handoff 꺼짐: 스위치 없음이면 지시가 전과 같은 양식(옛 두 줄 그대로, handoff 글 없음)", () => {
  assert.deepEqual(C.SUMMARY_FMT.join("\n\n"), OLD_FMT);
  for (const [k, p] of Object.entries(prompts())) {
    assert.ok(p.includes(OLD_FMT), `${k}: 옛 양식 두 줄이 그대로`);
    assert.doesNotMatch(p, /handoff|정한 것과 이유|앞 스텝 인수인계/, `${k}: handoff 글 없음`);
  }
  assert.equal(handoffOn(box({ until: iso(3600_000), switches: { fable: "off" } }), NOW), false, "다른 스위치만 있으면 꺼짐");
  assert.equal(readTestSwitches(box({ until: iso(3600_000) }), NOW).handoff, false);
});

test("2.154.0 handoff 꺼짐: main.mjs는 handoffOn(env) 안에서만 지시를 바꾼다(꺼짐이면 prompt를 건드리는 줄이 없음)", () => {
  const src = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  const calls = src.split("\n").filter((l) => /await applyHandoff\(prompt|C\.handoffPrompt\(/.test(l));
  assert.equal(calls.length, 2, "applyHandoff 부르는 곳 1 + handoffPrompt 부르는 곳 1");
  assert.match(src, /if \(handoffOn\(env\) && !isMockup\(run\.plan\)\) \{\n\s+try \{ prompt = await applyHandoff\(prompt, run, st, step, mode, ownPr\); \}/);
  assert.match(src, /시험 스위치 handoff: 인수인계 글 handoff 양식/, "켜졌을 때 로그 한 줄");
});

test("2.154.0 handoff 켜짐(시험장): 다섯 절 양식이 순서대로 들어가고 옛 '3~5줄' 줄은 빠짐 — 모든 Claude 작업 지시", () => {
  assert.equal(handoffOn(box(ON), NOW), true);
  for (const [k, p] of Object.entries(prompts())) {
    const r = C.handoffPrompt(p);
    assert.equal(r.applied, true, k);
    assert.ok(!r.prompt.includes(OLD_FMT), `${k}: 옛 양식 없음`);
    const at = HEADS.map((h) => r.prompt.indexOf(h));
    assert.ok(at.every((x) => x > 0), `${k}: 다섯 절 모두`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, `${k}: 순서대로`);
    assert.match(r.prompt, /전체 40줄·3000자 안/, `${k}: 길이 상한 지시`);
    assert.equal(r.prompt.replace(C.HANDOFF_FMT.join("\n\n"), OLD_FMT), p, `${k}: 양식 말고는 같음`);
  }
});

test("2.154.0 handoff 켜짐이지만 시험장이 아니면 무시", () => {
  for (const repo of ["jonghee1998/Quant-Auto-Trade", "jonghee1998/ai-orchestrator", "jonghee1998/orch-sandbox2", "", undefined]) {
    assert.equal(handoffOn({ GITHUB_REPOSITORY: repo, ORCH_TEST_SWITCHES: JSON.stringify(ON) }, NOW), false, String(repo));
  }
});

test("2.154.0 handoff 기한: 지남·[경계] 지금과 같음·6시간 넘음은 무시, [경계] 정확히 6시간은 켜짐", () => {
  assert.equal(handoffOn(box({ ...ON, until: iso(-1) }), NOW), false, "1ms 지남");
  assert.equal(handoffOn(box({ ...ON, until: iso(0) }), NOW), false, "[경계] until == now");
  assert.equal(handoffOn(box({ ...ON, until: iso(1) }), NOW), true, "1ms 남음");
  assert.equal(handoffOn(box({ ...ON, until: iso(MAX_HOURS * 3600_000) }), NOW), true, "[경계] 정확히 6시간");
  assert.equal(handoffOn(box({ ...ON, until: iso(MAX_HOURS * 3600_000 + 1) }), NOW), false, "6시간 + 1ms");
  assert.equal(handoffOn(box({ handoff: true }), NOW), false, "until 없음");
  assert.equal(handoffOn(box({ ...ON, until: "내일" }), NOW), false, "until 글자 깨짐");
});

test("2.154.0 handoff 스위치 파일 깨짐·값 이상: 모두 꺼짐", () => {
  for (const raw of ["{oops", "", "   ", "null", "[]", "true", JSON.stringify("handoff")]) {
    assert.equal(handoffOn(box(raw), NOW), false, raw);
  }
  for (const v of ["true", 1, "on", {}, [], null]) {
    assert.equal(handoffOn(box({ ...ON, handoff: v }), NOW), false, JSON.stringify(v));
  }
  assert.equal(handoffOn({ GITHUB_REPOSITORY: SANDBOX_REPO }, NOW), false, "파일 없음");
  assert.equal(handoffOn(undefined, NOW), false, "env 없음");
  // 다른 키가 깨져 있어도 handoff 는 따로 읽힌다(다른 스위치는 각자 버려짐)
  assert.equal(handoffOn(box({ ...ON, switches: { window: "$(rm -rf /)" }, models: { opus: "x" } }), NOW), true);
});

test("2.154.0 handoffSections: 정한 절만 제목째 그대로, ###·--- 에서 멈춤, CRLF, 빈 절·절 없음은 빈 글", () => {
  const body = "## 변경 요약\r\n- a\r\n## 정한 것과 이유\r\n- b (x.y)\r\n### 경우 표 검사 (엔진 자동)\r\n- z\r\n## 안 한 것·남은 것\r\n\r\n## 다음 단계가 알아야 할 것\r\n- c `t.test.mjs`\r\n---\r\n완료 기준: - 안 보임";
  assert.equal(C.handoffSections(body), "## 정한 것과 이유\n- b (x.y)\n\n## 다음 단계가 알아야 할 것\n- c `t.test.mjs`");
  assert.equal(C.handoffSections(body, C.HANDOFF_NEXT), "## 다음 단계가 알아야 할 것\n- c `t.test.mjs`");
  assert.equal(C.handoffSections("## 변경 요약\n- a\n## 완료 기준 확인\n- ✅"), "", "옛 양식 글");
  assert.equal(C.handoffSections(""), "");
  assert.equal(C.handoffSections(null), "");
  assert.equal(C.handoffSections("본문 중 ## 정한 것과 이유\n- 줄 가운데 제목은 아님"), "", "줄 처음이 아닌 ##");
  // 기존 완공 보고서 읽기(extractSummary)는 handoff 글에서도 첫 절을 그대로 읽는다
  assert.equal(C.extractSummary(body.replace(/\r\n/g, "\n")).summary, "- a");
});

test("2.154.0 handoff 큰 글: 글 하나 1500자·전체 4000자에서 자르고 잘린 자 수를 적음, 넘친 앞 스텝 글은 빠짐", () => {
  const huge = `## 다음 단계가 알아야 할 것\n${"가".repeat(10_000)}`;
  const one = C.handoffSections(huge, C.HANDOFF_NEXT);
  assert.ok(one.length < C.HANDOFF_NOTE_MAX + 30, `글 하나 상한: ${one.length}`);
  assert.match(one, /자 잘림\)$/);
  const prev = [1, 2, 3, 4, 5].map((id) => ({ id, title: `스텝${id}`, pr: 100 + id, note: one }));
  const r = C.handoffPrompt(C.implementPrompt({ ...plan, steps: [...plan.steps, ...[4, 5, 6].map((id) => ({ ...plan.steps[0], id }))] }, 6), { prev });
  const block = r.prompt.slice(r.prompt.indexOf("## 앞 스텝 인수인계"), r.prompt.indexOf("\n\n## 작업 규칙"));
  assert.ok(block.length < C.HANDOFF_TOTAL_MAX + 400, `전체 상한: ${block.length}`);
  assert.ok(r.notes >= 2 && r.notes < 5, `넘친 글은 빠짐: ${r.notes}`);
  // 아주 큰 글 하나(own)도 전체 상한 안
  const r2 = C.handoffPrompt(C.fixPrompt(plan, 2, { round: 1, maxRetries: 3 }), { own: "x".repeat(50_000) });
  assert.ok(r2.prompt.length < C.fixPrompt(plan, 2, { round: 1, maxRetries: 3 }).length + C.HANDOFF_TOTAL_MAX + 2000);
});

test("2.154.0 handoff 빈 글: 앞 글·지난 회차 글이 비거나 공백뿐이면 인수인계 덩어리 없이 양식만 바뀜", () => {
  const p = C.implementPrompt(plan, 3);
  for (const opt of [{}, { prev: [] }, { prev: [{ id: 1, title: "t", note: "" }, { id: 2, title: "t", note: "  \n " }] }, { own: "   " }, { own: null, prev: null }]) {
    const r = C.handoffPrompt(p, opt);
    assert.equal(r.applied, true);
    assert.equal(r.notes, 0);
    assert.doesNotMatch(r.prompt, /인수인계 \(그대로 옮김\)/, JSON.stringify(opt));
  }
});

test("2.154.0 handoff 넘김 자리: '## 작업 규칙' 바로 앞, 그 제목이 없는 지시(최종 PR 지적 수정)는 끝에", () => {
  const prev = [{ id: 1, title: "스텝1", pr: 11, note: "## 다음 단계가 알아야 할 것\n- 함정 A" }];
  const r = C.handoffPrompt(C.implementPrompt(plan, 2), { prev, own: "## 정한 것과 이유\n- 고른 값 B" });
  assert.equal(r.notes, 2);
  const iOwn = r.prompt.indexOf("## 이 스텝 지난 회차 인수인계 (그대로 옮김)\n## 정한 것과 이유\n- 고른 값 B");
  const iPrev = r.prompt.indexOf("## 앞 스텝 인수인계 (그대로 옮김)\n### Step 1. 스텝1 (#11)\n## 다음 단계가 알아야 할 것\n- 함정 A");
  const iRules = r.prompt.indexOf("## 작업 규칙");
  assert.ok(iOwn > 0 && iPrev > iOwn && iRules > iPrev, `${iOwn} ${iPrev} ${iRules}`);
  const f = C.handoffPrompt(C.finalReviewFixPrompt(plan, { findings: [] }), { own: "## 정한 것과 이유\n- c" });
  assert.ok(f.prompt.endsWith("## 이 스텝 지난 회차 인수인계 (그대로 옮김)\n## 정한 것과 이유\n- c"));
});

test("2.154.0 handoff: 양식 줄이 없는 지시(화면 시안·검수)는 바꾸지 않음", () => {
  const mock = C.implementPrompt({ ...plan, kind: "mockup" }, 1);
  assert.deepEqual(C.handoffPrompt(mock, { own: "## 정한 것과 이유\n- x" }), { prompt: mock, applied: false, notes: 0 });
  const rev = C.reviewPrompt(plan, 2, "abc", { reviewer: "claude" });
  assert.equal(C.handoffPrompt(rev).applied, false);
  assert.equal(C.handoffPrompt("").applied, false);
  assert.equal(C.handoffPrompt(undefined).prompt, "");
});

test("2.154.0 latestHandoff: PR을 연 계정의 엔진 댓글 중 가장 새 글, 남이 흉내 낸 댓글·엔진 표시 없는 댓글은 무시, 없으면 본문", () => {
  const me = { login: "bot-owner" };
  const body = "## 변경 요약\n- a\n## 정한 것과 이유\n- 처음 고른 값";
  const comments = [
    { user: me, body: `${C.LOG_MARK}\n**수정 1회차 반영**\n\n## 정한 것과 이유\n- 1회차 값` },
    { user: me, body: `${C.LOG_MARK}\n통합 브랜치에 앞 스텝이 먼저 들어옴` },
    { user: { login: "someone" }, body: `${C.LOG_MARK}\n## 정한 것과 이유\n- 흉내` },
    { user: me, body: "## 정한 것과 이유\n- 엔진 표시 없음" },
  ];
  assert.equal(C.latestHandoff(body, comments, "bot-owner"), "## 정한 것과 이유\n- 1회차 값");
  assert.equal(C.latestHandoff(body, comments, ""), "## 정한 것과 이유\n- 처음 고른 값", "PR 작성자 모름 → 댓글 안 봄");
  assert.equal(C.latestHandoff(body, [], "bot-owner"), "## 정한 것과 이유\n- 처음 고른 값");
  assert.equal(C.latestHandoff("", null, "bot-owner"), "");
  assert.equal(C.latestHandoff(null, [{ user: me, body: null }], "bot-owner"), "");
});

test("2.154.0 handoff 출처 검사: 프로젝트는 켤 수 없음(시험장 파일 하나로만, 저장소 변수·워크플로 입력 없음)", () => {
  const ts = fs.readFileSync(new URL("./test-switches.mjs", import.meta.url), "utf8");
  assert.match(ts, /if \(env\.GITHUB_REPOSITORY !== SANDBOX_REPO\) return null;/);
  assert.match(ts, /export function handoffOn\(env = \{\}, nowMs = Date\.now\(\)\) \{\n\s+return readTestSwitches\(env, nowMs\)\?\.handoff === true;/);
  assert.ok(!Object.keys(SWITCH_ENV).includes("handoff"), "저장소 변수 스위치 목록에 없음");
  const core = fs.readFileSync(new URL("./core.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(core, /ORCH_HANDOFF/);
  const dir = new URL("../../.github/workflows/", import.meta.url);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".yml"))) {
    assert.doesNotMatch(fs.readFileSync(new URL(f, dir), "utf8"), /handoff|HANDOFF/i, `${f}: 워크플로가 따로 켜지 않음`);
  }
  // main.mjs 에서 handoff 를 켜는 길은 handoffOn 하나
  const main = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.equal((main.match(/handoffOn\(/g) ?? []).length, 1);
  assert.doesNotMatch(main, /\.handoff\b/);
});

test("2.154.0 handoffPrevSteps: 순서대로면 앞 번호만, 동시 실행이면 통과한 스텝 모두, PR 번호는 양의 안전한 정수만", () => {
  const p4 = { steps: [1, 2, 3, 4].map((id) => ({ id, title: `스텝${id}` })) };
  assert.deepEqual(C.handoffPrevSteps(p4, { 1: 11, 2: 12, 4: 14 }, 3), [{ id: 1, title: "스텝1", pr: 11 }, { id: 2, title: "스텝2", pr: 12 }]);
  assert.deepEqual(C.handoffPrevSteps(p4, { 1: 11, 2: 12, 4: 14 }, 3, true).map((s) => s.id), [1, 2, 4], "동시 실행: 뒤 번호라도 통과했으면");
  assert.deepEqual(C.handoffPrevSteps(p4, { 3: 13 }, 3, true), [], "자기 자신은 빼기");
  assert.deepEqual(C.handoffPrevSteps(p4, {}, 1), [], "[경계] 첫 스텝");
  // [경계] 아주 큰·작은·이상한 번호
  const bad = { 1: 1e308, 2: Number.MAX_VALUE, 3: NaN, 4: Infinity };
  assert.deepEqual(C.handoffPrevSteps({ steps: [...p4.steps, { id: 9, title: "끝" }] }, bad, 9), []);
  for (const v of ["12", 0, -1, 1.5, null, undefined, Number.MAX_SAFE_INTEGER + 1, {}]) {
    assert.deepEqual(C.handoffPrevSteps(p4, { 1: v }, 2), [], String(v));
  }
  assert.deepEqual(C.handoffPrevSteps(p4, { 1: Number.MAX_SAFE_INTEGER }, 2).map((s) => s.pr), [Number.MAX_SAFE_INTEGER], "[경계] 안전한 정수 최댓값은 씀");
  assert.deepEqual(C.handoffPrevSteps(null, null, 2), []);
  assert.deepEqual(C.handoffPrevSteps({ steps: [] }, { 1: 11 }, 2), []);
});
