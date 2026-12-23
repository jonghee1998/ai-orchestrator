// 2.95.5: run/계획 상태 판정은 core.runState 한 곳 — 2.95.3·2.95.4 때 '취소된 계획' 판정이 plan-next·순찰 G2·진행 중 run 세기에
// 따로 있어서 한 곳씩 고쳤다(두더지 잡기). 이 테스트는 (1) 모든 모양에서 세 판정이 같은 답을 내는지, (2) 다른 파일이 상태를 따로 읽지 않는지 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { gate } from "./plan-next.mjs";
import { planOpen } from "./reconcile.mjs";

const NOW = Date.parse("2026-11-25T03:00:00Z");
const st = (status, blockedAt) => `<!-- orch-state:v1 ${JSON.stringify({ v: 1, status, step: 1, ...(blockedAt ? { blockedAt } : {}) })} -->`;
const MOCK = `시안\n\n\`\`\`json\n${JSON.stringify({ kind: "mockup", goal: "화면 시안", steps: [{ id: 1, title: "시안", task: "고정 글로 화면만", done_when: ["화면 사진"], paths: ["src/ui/"] }] })}\n\`\`\`\n`;
const lab = (...n) => n.map((name) => ({ name }));
const iss = (o) => ({ number: 7, state: "open", title: "[plan] 계획", labels: [], body: "", created_at: "2026-11-20T00:00:00Z", ...o });
const SHAPES = {
  "시작 전 계획": [iss({}), "idle", true, false],
  "차례 기다리는 계획": [iss({ labels: lab("orch:wait") }), "waiting", true, false],
  "진행 중 run": [iss({ labels: lab("orch:run"), body: st("running") }), "running", true, true],
  "막 멈춘 run": [iss({ labels: lab("orch:blocked"), body: st("blocked", "2026-11-25T02:55:00Z") }), "blocked", true, true],
  "사람 판단 대기 run": [iss({ labels: lab("orch:blocked"), body: st("blocked", "2026-11-24T00:00:00Z") }), "parked", false, false],
  "취소됐는데 멈춤 표시 남음(#616)": [iss({ labels: lab("orch:blocked"), body: st("cancelled") }), "cancelled", false, false],
  "취소 뒤 다시 시작(orch:go)": [iss({ labels: lab("orch:go"), body: st("cancelled") }), "idle", true, false],
  "닫힌 계획": [iss({ state: "closed" }), "closed", false, false],
  "PR": [iss({ pull_request: {} }), "none", false, false],
  "계획 아닌 Issue": [iss({ title: "메모" }), "idle", false, false],
  // 2.163.0: 화면 시안은 돌고 있어도(사진 확인 대기 포함) 다른 계획을 막지 않는다. 시작 전 시안 계획은 열린 계획이라 다음 자동 계획만 막음.
  "돌고 있는 화면 시안": [iss({ labels: lab("orch:run"), body: MOCK + st("running") }), "running", false, false],
  "막 멈춘 화면 시안": [iss({ labels: lab("orch:blocked"), body: MOCK + st("blocked", "2026-11-25T02:55:00Z") }), "blocked", false, false],
  "시작 전 화면 시안": [iss({ body: MOCK }), "idle", true, false],
  "계획 블록이 깨진 run(시안인지 모름)": [iss({ labels: lab("orch:run"), body: '```json\n{"kind":"mockup",\n```' + st("running") }), "running", true, true],
};
const RUN_REASONS = /열린 계획|중단된 run|진행 중인 run/;

for (const [name, [issue, want, blocksNext, blocksRuns]] of Object.entries(SHAPES)) {
  test(`2.95.5 상태 한 곳: ${name}`, () => {
    assert.equal(C.runState(issue, NOW), want);
    assert.equal(C.blocksNextPlan(issue, NOW), blocksNext);
    assert.equal(C.blocksOtherRuns(issue, NOW), blocksRuns);
    // plan-next와 순찰 G2가 같은 답
    const g = gate({ auto: true, issues: [issue], human: null, mainSha: "a", nowMs: NOW });
    assert.equal(!!(g?.skip && RUN_REASONS.test(g.reason)), blocksNext, `plan-next: ${g?.reason}`);
    assert.equal(planOpen([issue], (i) => C.blocksNextPlan(i, NOW)), blocksNext, "순찰 G2");
  });
}

test("2.95.5 다른 파일이 run/계획 상태를 따로 판단하지 않음(core.runState·reconcile만)", () => {
  const dir = new URL(".", import.meta.url);
  const HOMES = new Set(["core.mjs", "reconcile.mjs"]);
  const BANNED = [
    [/\bisParked\(/, "C.runState / C.blocksNextPlan / C.blocksOtherRuns"],
    [/\bisCancelled\(/, "C.runState(i) === \"cancelled\""],
    [/\bcancelledState\(/, "C.runState"],
    [/startsWith\("\[plan\]"\)/, "C.isPlanIssue"],
    [/(===|includes\()\s*C\.LABELS\.(wait|run|blocked)\b/, "C.runState / C.isWaitingRun / C.hasLabel"],
    [/(===|includes\()\s*"orch:(wait|run|blocked)"/, "C.runState"],
  ];
  const bad = [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs") && !HOMES.has(f)).map((f) => new URL(f, dir));
  files.push(new URL("../health.mjs", dir));   // 건강검진도 같은 판정을 쓴다(2.95.5 전엔 orch:blocked 라벨만 봐서 취소된 계획을 '멈춤'으로 셈)
  for (const url of files) {
    const f = url.pathname.split("/").slice(-2).join("/");
    fs.readFileSync(url, "utf8").split("\n").forEach((line, n) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      for (const [re, use] of BANNED) if (re.test(line)) bad.push(`${f}:${n + 1} → ${use}`);
    });
  }
  assert.deepEqual(bad, [], "상태 판정은 core.mjs 한 곳에 — 따로 판단하면 한 곳만 고쳐지는 일이 되풀이됨");
});

test("2.95.5 Codex 한도 알림 판정도 한 곳(core.isCodexLimitNotice) — 검수 판정과 사용량 표가 같은 답", () => {
  assert.equal(C.isCodexLimitNotice("You have reached your Codex usage limits for code reviews."), true);
  assert.equal(C.isCodexLimitNotice("리뷰: usage limits 관련 문서 고침"), false, "한도 알림이 아닌 리뷰 글");
  const usage = fs.readFileSync(new URL("./usage.mjs", import.meta.url), "utf8");
  assert.match(usage, /isCodexLimitNotice\(/);
  assert.doesNotMatch(usage, /usage limits\?\/i/, "사용량 표가 따로 정규식을 두지 않음");
});

// 2.163.0: 화면 시안은 돌고 있어도(사진 확인 대기 포함) 다른 계획을 막지 않는다(위 표의 시안 모양도 같은 판정).
test("2.163.0 [경계] 돌고 있는·막 멈춘 시안은 막지 않고, 시작 전 시안 계획은 다음 자동 계획만 막음", () => {
  const running = iss({ labels: lab("orch:run"), body: MOCK + st("running") });
  const blocked = iss({ labels: lab("orch:blocked"), body: MOCK + st("blocked", "2026-11-25T02:55:00Z") });
  const idle = iss({ body: MOCK });
  for (const i of [running, blocked]) {
    assert.equal(C.isMockupIssue(i), true);
    assert.equal(C.blocksOtherRuns(i, NOW), false);
    assert.equal(C.blocksNextPlan(i, NOW), false);
  }
  assert.equal(C.blocksOtherRuns(idle, NOW), false);
  assert.equal(C.blocksNextPlan(idle, NOW), true);
  // 시안이 아닌 같은 모양은 그대로 막음
  assert.equal(C.blocksOtherRuns(iss({ labels: lab("orch:run"), body: st("running") }), NOW), true);
});

test("2.163.0 [실패] 계획 블록이 깨졌거나 없으면 시안인지 모르니 막는 run으로 셈", () => {
  for (const body of ['```json\n{"kind":"mockup",\n```', "", "```json\n[]\n```", '```json\n{"kind":"MOCKUP","goal":"g","steps":[]}\n```']) {
    const i = iss({ labels: lab("orch:run"), body: body + st("running") });
    assert.equal(C.isMockupIssue(i), false, body);
    assert.equal(C.blocksOtherRuns(i, NOW), true, body);
  }
  assert.equal(C.isMockupIssue(null), false);
  assert.equal(C.isMockupIssue({}), false);
});
