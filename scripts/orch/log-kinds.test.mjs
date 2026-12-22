// 2.157.0 진행 기록 문구 한 장부(log-kinds.mjs) 재발 방지. 계기: 12-22 구조 점검 — 주간 회고(retro classify)와 속도 기록(speed 상황)이
// 같은 기록을 다르게 갈랐다('Codex 검수 FAIL (CI 결과를 기다리지 않고 …)'를 회고는 CI 실패로, '화면 검사(CI) 실패'를 속도는 CI 실패 아님으로).
// 이 파일: (1) 엔진이 실제로 남기는 줄(옛 줄 포함) 표를 두 읽는 곳이 같게 가르는지 (2) 쓰는 곳이 장부 문구로 쓰는지
// (3) 쓰는 곳·읽는 곳이 문구·판별식을 다시 적으면 실패하는 소스 검사.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as K from "./log-kinds.mjs";
import * as C from "./core.mjs";
import { classify } from "../retro.mjs";
import { planTimeline } from "../speed.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(HERE, "..");
const read = (rel) => fs.readFileSync(path.join(SCRIPTS, rel), "utf8");
const OWNER = { login: "o", id: 1, type: "User" };

/** 속도 기록이 한 줄을 어떤 상황으로 보나(최소 계획: 시작 → 그 줄 → 끝). */
function speedSituations(line) {
  const at = (m) => new Date(Date.parse("2026-12-22T00:00:00Z") + m * 60_000).toISOString();
  const c = (m, text) => ({ user: OWNER, created_at: at(m), body: `${K.LOG_MARK}\n${text}` });
  return planTimeline({
    issue: { repo: "o/r", number: 1, title: "[plan] x", created_at: at(0), closed_at: at(30), state: "closed", body: "" },
    comments: [c(1, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(5, line), c(20, "🎉 전체 1개 스텝 통과. 자동 반영"), c(25, "🏁 반영")],
  }).situations;
}
const retroKinds = (line) => classify(`${K.LOG_MARK}\n${line}`);

// [줄, 스텝 검증 실패 줄인가, CI 실패인가]. 엔진(main.mjs·core.mjs)이 남기는 그대로의 문구, 옛 줄 포함.
const TAIL = ". Claude에게 수정을 맡겼습니다 (1/3).";
const LINES = [
  [`🔁 Step 1 검증 실패: Codex 검수 FAIL (CI 결과를 기다리지 않고 바로 수정)${TAIL}`, true, false],        // 2.99.0 — 회고가 CI로 셌음
  [`🔁 Step 1 검증 실패: Claude 대체 검수 FAIL (CI 결과를 기다리지 않고 바로 수정)${TAIL}`, true, false],
  [`🔁 Step 1 검증 실패: Codex 미해결 지적 있음 (CI 결과를 기다리지 않고 바로 수정)${TAIL}`, true, false],
  [`🔁 Step 2 검증 실패: 화면 검사(CI) 실패: screens, lint${TAIL}`, true, true],                       // 2.143.0 — 속도가 놓쳤음
  [`🔁 Step 1 검증 실패: CI 실패: test, lint${TAIL}`, true, true],
  [`🔁 Step 1 검증 실패: Codex 검수 FAIL / CI 실패: test${TAIL}`, true, true],
  [`🔁 Step 1 검증 실패: Codex 미해결 지적 있음${TAIL}`, true, false],
  [`🔁 Step 3 검증 실패: Claude 대체 검수가 두 번 연속 끝나기 전에 멈춤${TAIL}`, true, false],
  [`🔁 Step 1 검증 실패: 새 화면 주소 \`/lab\`가 사진 목록에 없어 사진이 찍히지 않습니다${TAIL}`, true, false],
  ["🔧 최종 PR #12의 CI가 실패했습니다(test). main을 합쳐 Claude에게 원인 수정을 맡겼습니다 (1/2).", false, true],
  ["⛔ **중단** (Step 0): 최종 PR CI 실패: test (main과 합쳤을 때 문제)", false, true],
  ["**CI 실패 수정 1회차 반영** · 구현 모델: claude-sonnet-x", false, true],
  ["✅ Step 1 통과 (#9, Codex 지적 없음 + CI 통과) → Step 2 구현 시작", false, false],
  ["📝 Step 1 PR #9", false, false],
];

test("2.157.0 실제 기록 줄 표: 주간 회고와 속도 기록이 같은 답(검수 실패 vs CI 실패)", () => {
  for (const [line, verify, ci] of LINES) {
    assert.equal(K.isCiFailText(line), ci, `장부 판별: ${line}`);
    assert.equal(K.verifyFailKind(line), verify ? (ci ? "ci" : "review") : null, `검증 실패 종류: ${line}`);
    const r = retroKinds(line);
    assert.equal(r.includes("verify_fail_ci"), verify && ci, `회고 CI: ${line}`);
    assert.equal(r.includes("verify_fail_review"), verify && !ci, `회고 검수: ${line}`);
    const s = speedSituations(line);
    assert.equal(s.includes("ciFail"), ci, `속도 ciFail: ${line}`);
    assert.equal(s.includes("fixRounds"), verify, `속도 fixRounds: ${line}`);
  }
});

test("2.157.0 쓰는 곳 → 읽는 곳: core.decide 이유와 main의 '🔁 Step N 검증 실패' 줄을 두 읽는 곳이 맞게 가름", () => {
  const cases = [
    [{ result: "fail", direct: true }, { result: "pending" }, false],
    [{ result: "fail", source: "claude" }, { result: "none" }, false],
    [{ result: "fail" }, { result: "pending" }, false],
    [{ result: "fail", direct: true }, { result: "failure", failed: [{ name: "test" }] }, true],
    [{ result: "pass" }, { result: "failure", failed: [{ name: "test" }, { name: "lint" }] }, true],
    [{ result: "fail", direct: true }, { result: "success" }, false],
  ];
  for (const [codex, ci, isCi] of cases) {
    const d = C.decide(codex, ci);
    assert.equal(d.action, "fail");
    const line = `${K.verifyFailText(1, d.reason)}${TAIL}`;
    assert.equal(K.verifyFailKind(line), isCi ? "ci" : "review", line);
    assert.equal(retroKinds(line).includes("verify_fail_ci"), isCi, line);
    assert.equal(speedSituations(line).includes("ciFail"), isCi, line);
  }
  assert.equal(C.decide({ result: "fail", direct: true }, { result: "pending" }).reason, `${K.FAIL.codexReview} ${K.FAIL.ciNoWait}`);
  assert.equal(C.decide({ result: "pass" }, { result: "failure", failed: [{ name: "a" }, { name: "b" }] }).reason, "CI 실패: a, b");
  assert.equal(K.screenCiFailReason([{ name: "screens" }]), "화면 검사(CI) 실패: screens");
  assert.ok(K.VERIFY_FAIL_LINE_RE.test(K.verifyFailText(7, "x")));
  assert.equal(K.VERIFY_FAIL_LINE_RE.exec(K.verifyFailText(12, "x"))[1], "12");
});

test("2.157.0 [경계]·[빈 값]·[잘림]: 빈 값·null·이름 없는 CI·'CI'만 든 글·아주 긴 이유", () => {
  for (const v of ["", null, undefined, 0]) { assert.equal(K.isCiFailText(v), false); assert.equal(K.verifyFailKind(v), null); }
  assert.equal(K.ciFailReason([]), "CI 실패: ");
  assert.equal(K.ciFailReason(undefined), "CI 실패: ");
  assert.equal(K.ciFailReason(["a", { name: "b" }, {}]), "CI 실패: a, b, ");
  assert.equal(K.isCiFailText("CI 통과 · CI 시작 대기 · CI 대기"), false, "'CI' 글자만으로는 실패 아님");
  assert.equal(K.isCiFailText("CI실패"), false, "띄어쓰기 없는 말은 엔진이 쓰지 않음");
  const long = `🔁 Step 1 검증 실패: ${"Codex 검수 FAIL ".repeat(2000)}(CI 결과를 기다리지 않고 바로 수정)`;
  assert.equal(K.verifyFailKind(long), "review");
  assert.equal(K.verifyFailKind(`${long} / CI 실패: t`), "ci");
  assert.equal(K.reviewFailReason(undefined), K.FAIL.codexOpen);
});

// ---------------------------------------------------------------- 소스 검사

const SRC_FILES = () => {
  const out = [];
  for (const dir of [SCRIPTS, HERE]) {
    for (const f of fs.readdirSync(dir)) if (f.endsWith(".mjs") && !f.endsWith(".test.mjs")) out.push(path.relative(SCRIPTS, path.join(dir, f)).split(path.sep).join("/"));
  }
  return out;
};

test("2.157.0 소스 검사: 실패 이유 문구는 log-kinds.mjs에만(쓰는 곳이 다시 적으면 실패)", () => {
  const own = ["orch/log-kinds.mjs"];
  for (const rel of SRC_FILES().filter((r) => !own.includes(r))) {
    const code = read(rel).split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).map((l) => l.replace(/\/\/ .*$/, "")).join("\n");
    for (const lit of ["(CI 결과를 기다리지 않고 바로 수정)", '"Claude 대체 검수 FAIL"', '"Codex 미해결 지적 있음"', "`화면 검사(CI) 실패", "검증 실패: ${", "`CI 실패: ${"]) {
      assert.ok(!code.includes(lit), `${rel}: '${lit}'를 직접 씀 — log-kinds.mjs 문구를 쓰기`);
    }
  }
  assert.match(read("orch/main.mjs"), /screenCiFailReason\(ci\.failed\)/);
  assert.match(read("orch/main.mjs"), /verifyFailText\(st\.step, reason\)/);
  assert.match(read("orch/core.mjs"), /reviewFailReason\(codex\)/);
  assert.match(read("orch/core.mjs"), /ciFailReason\(ci\.failed\)/);
});

test("2.157.0 소스 검사: 읽는 곳(회고·속도)은 log-kinds 판별만 쓴다", () => {
  const retro = read("retro.mjs"), speed = read("speed.mjs");
  assert.ok(!/\/CI\/\.test\(/.test(retro), "회고가 'CI' 글자만 보는 판별을 다시 만듦");
  assert.match(retro, /verifyFailKind\(b\)/);
  assert.ok(!/CI 실패\|CI가 실패/.test(speed), "속도 기록이 CI 실패 정규식을 다시 만듦");
  assert.match(speed, /\["ciFail", \{ test: isCiFailText \}\]/);
  assert.match(speed, /\["fixRounds", VERIFY_FAIL_LINE_RE\]/);
  assert.ok(!/\^🔁 Step \\d\+\) 검증 실패/.test(speed) && !/\^🔁 Step \(\\d\+\) 검증 실패/.test(speed), "속도 기록이 검증 실패 줄 정규식을 다시 만듦");
  for (const rel of SRC_FILES()) {
    if (rel === "orch/log-kinds.mjs") continue;
    assert.ok(!/=\s*"<!-- orch:log -->"/.test(read(rel)), `${rel}: 진행 기록 표식을 따로 정의함 — log-kinds.LOG_MARK(core.LOG_MARK)를 쓰기`);
  }
  assert.equal(C.LOG_MARK, K.LOG_MARK);
});
