// 2.158.0 경우 표 채우기를 '빠진 것만'으로 좁힘 — 재발 방지 테스트.
// 계기(속도 조사 12-22): 채우기 단계 30번 47분, 고치기 회차 6.0·8.2·9.9분(퀀트 #627 스텝 4) — 지시가 아홉 묶음 전체·테스트 재실행을
// 요구해 이미 있는 표·코드를 다시 훑고 전체 테스트를 또 돌렸다. 지시에 빠진 목록만 들어가는지, 제한값, 제한에 걸리면 새 대화 갈래를
// 건너뛰는지, Playwright 설치에 시간 제한이 있고 끊겨도 예전 실패와 같은 길로 가는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as CC from "./case-check.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const ALL = CC.GROUP_LABELS;
const naRow = (g) => `| [${g}] 이 기능에 없음 | 해당 없음 — 이 변경은 그 입력을 받지 않음 | 해당 없음 — 이유 위 |`;
const table = (rows, skip = []) => [
  "| 경우 | 기대 동작 | 지키는 테스트 |", "|---|---|---|",
  ...rows,
  ...ALL.filter((g) => !skip.includes(g) && !rows.some((r) => r.startsWith(`| [${g}]`))).map(naRow),
].join("\n");
const check = (md, addedTests = "", extra = {}) => CC.checkCases({ rows: CC.parseCases(md), changed: ["src/a.ts"], addedTests, ...extra });

test("지시에는 빠진 묶음만 — 이미 따진 묶음 설명·아홉 묶음 전체는 안 들어간다", () => {
  const r = check(table(["| [빈 값] 빈 입력 | 빈 배열 | `빈 입력이면 빈 배열` |"], ["순서", "경계"]), 'test("빈 입력이면 빈 배열")');
  assert.deepEqual(r.lackingGroups, ["순서", "경계"]);
  const p = CC.retryPrompt(r, { mode: "implement" });
  assert.ok(p.includes("따지지 않은 묶음 2개"), p);
  assert.ok(p.includes("[순서] 순서 A→B와 B→A 둘 다") && p.includes("[경계]"), p);
  for (const g of ALL.filter((x) => !["순서", "경계"].includes(x))) assert.ok(!p.includes(CC.CASE_PROMPTS.find((c) => c.startsWith(`[${g}]`))), `빠지지 않은 [${g}] 설명이 들어감`);
  assert.ok(p.includes("저장소 전체를 다시 읽거나 이미 쓴 코드를 다시 쓰지 않습니다"));
  assert.ok(p.includes("표에 이미 있는 다른 줄은 그대로"));
  assert.ok(!p.includes("아홉 묶음을 모두 따진다"), "표가 있으면 전체 다시 쓰기 지시 없음");
  assert.ok(!/테스트가 이번 변경에 없는 경우/.test(p), "테스트 빠진 것이 없으면 그 칸도 없음");
});
test("테스트 없는 경우는 경우 이름과 적은 테스트를 그대로, 이미 있으면 이름만 맞추고 정말 없을 때만 새로 쓰라고", () => {
  const r = check(table(["| [빈 값] 빈 입력 | 빈 배열 | `빈 입력이면 빈 배열` |", "| [순서] B 다음 A | 마지막 값 | |"]), 'test("빈 입력이면 빈 배열")');
  assert.equal(r.missingTests.length, 1);
  assert.deepEqual(r.otherProblems, []);
  const p = CC.retryPrompt(r, { mode: "implement" });
  assert.ok(p.includes("테스트가 이번 변경에 없는 경우 1개") && p.includes("'[순서] B 다음 A' — 테스트 칸 비어 있음"), p);
  assert.ok(!p.includes("빈 입력이면 빈 배열"), "이미 지킨 경우는 목록에 없음");
  assert.ok(p.includes("정말 없을 때만 새로 쓴다") && p.includes("grep"));
  assert.ok(p.includes("바꾸지 않은 함수"));
});
test("검증을 이미 돌렸으면 새로 쓴 테스트 파일만, 안 돌렸으면 전체 검증 한 번", () => {
  const r = check(table(["| [순서] B 다음 A | 마지막 값 | `B 다음 A` |"]));
  const quick = CC.retryPrompt(r, { mode: "fix" });
  assert.ok(quick.includes("새로 쓰거나 고친 테스트 파일만") && !quick.includes("전체 검증 명령"), quick);
  const full = CC.retryPrompt(r, { mode: "fix", verifyMissing: true });
  assert.ok(full.includes("전체 검증 명령") && full.includes(CC.VERIFY_MISSING));
});
test("표가 없거나 진짜 경우가 0이면 그때만 표 전체를 새로(구현은 아홉 묶음, 수정은 지적마다)", () => {
  const none = CC.checkCases({ rows: [], changed: ["src/a.ts"], addedTests: "", present: false });
  const p = CC.retryPrompt(none, { mode: "implement" });
  assert.ok(p.includes("표를 새로 쓴다") && p.includes("아홉 묶음을 모두 따진다") && p.includes("경우 표(.orch/CASES.md)가 없음"), p);
  const pf = CC.retryPrompt(none, { mode: "fix" });
  assert.ok(pf.includes("지적마다") && !pf.includes("아홉 묶음을 모두 따진다"));
  const allNa = check(table([]));
  assert.equal(CC.fillItems(allNa).whole, true);
});
test("빈 목록: 표가 맞으면 채우기 단계가 없다(ok), 목록 없는 옛 결과 모양도 깨지지 않음", () => {
  const ok = check(table(["| [순서] B 다음 A | 마지막 값 | `B 다음 A` |"]), 'test("B 다음 A")');
  assert.equal(ok.ok, true);
  assert.deepEqual([ok.lackingGroups, ok.missingTests, ok.otherProblems], [[], [], []]);
  const legacy = CC.retryPrompt({ problems: ["x"], code: ["src/a.mjs"] });
  assert.ok(legacy.includes("- x") && legacy.includes("src/a.mjs"));
});
test("큰 목록은 20개까지 적고 '… 외 n개'로 센다, 긴 줄은 자른다", () => {
  const rows = Array.from({ length: 45 }, (_, i) => `| [순서] 경우 ${i} ${"아".repeat(300)} | 값 | |`);
  const r = check(table(rows));
  assert.equal(r.missingTests.length, 45);
  const p = CC.retryPrompt(r, { mode: "implement" });
  assert.ok(p.includes("테스트가 이번 변경에 없는 경우 45개"));
  assert.ok(p.includes("… 외 25개"), "넘친 수를 셈");
  assert.equal((p.match(/^- '\[순서\] 경우/gm) ?? []).length, CC.FILL_LIST_MAX);
  assert.ok(p.split("\n").every((l) => Array.from(l).length < 600), "한 줄이 끝없이 길지 않음");
  assert.ok(p.length < 12000, `지시 길이 ${p.length}`);
});
test("유니코드: 이모지·한글을 반쪽으로 자르지 않고, 줄바꿈은 한 칸으로", () => {
  const s = "😀".repeat(200);
  const c = CC.clipText(s, 10);
  assert.equal(Array.from(c).length, 10);
  assert.ok(c.endsWith("…") && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(c), "깨진 반쪽 글자 없음");
  assert.equal(CC.clipText("가\n나\t다"), "가 나 다");
  const r = check(table(["| [순서] 🔥 동시 저장 \"따옴표\" `백틱` | 한 번 | |"]));
  assert.ok(CC.retryPrompt(r).includes("🔥 동시 저장"));
});
test("제한값: 표·테스트만 30턴·8분, 전체 검증·도구 규칙이면 40턴·15분 (예전 60턴·제한 없음보다 작게)", () => {
  assert.deepEqual(CC.fillBudget({}), { turns: 30, minutes: 8 });
  assert.deepEqual(CC.fillBudget({ verifyMissing: true }), { turns: 40, minutes: 15 });
  assert.deepEqual(CC.fillBudget({ misses: ["impeccable 안 씀"] }), { turns: 40, minutes: 15 });
  for (const b of Object.values(CC.FILL_BUDGET)) assert.ok(b.turns < 60 && b.minutes < 60);
  // 퀀트 전체 테스트 최대 11.9분보다 길어야 전체 검증이 잘리지 않는다
  assert.ok(CC.FILL_BUDGET.full.minutes > 12);
});
test("제한에 걸렸는지: 시간이 다 됐거나 이번 기록이 턴 제한으로 끝났으면, 앞 기록의 턴 제한은 안 셈", () => {
  const t0 = 1_000_000;
  assert.equal(CC.fillCapped({ startMs: t0, nowMs: t0 + 8 * 60_000, minutes: 8 }), "time");
  assert.equal(CC.fillCapped({ startMs: t0, nowMs: t0 + 7.5 * 60_000, minutes: 8 }), "");
  const maxed = [{ type: "system", subtype: "init" }, { type: "result", subtype: "error_max_turns" }];
  assert.equal(CC.fillCapped({ startMs: t0, nowMs: t0 + 1000, minutes: 8, transcript: maxed }), "turns");
  assert.equal(CC.fillCapped({ startMs: t0, nowMs: t0 + 1000, minutes: 8, transcript: maxed, fresh: false }), "", "이 단계가 새로 쓰지 않은 기록");
  assert.equal(CC.fillCapped({ startMs: t0, nowMs: t0 + 1000, minutes: 8, transcript: [{ type: "result", subtype: "error_during_execution" }] }), "");
  assert.equal(CC.fillCapped({ startMs: NaN, nowMs: t0, minutes: 8 }), "", "시작 시각 없음 → 시간으로 막지 않음");
  assert.equal(CC.fillCapped({}), "");
});
test("CLI: 표가 모자라면 fill_turns·fill_minutes를 내고, save-transcript가 시작 시각을 남기고, fill-outcome이 capped를 낸다", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cf-"));
  const g = (...a) => execFileSync("git", a, { cwd: d, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  fs.mkdirSync(path.join(d, "src"));
  fs.writeFileSync(path.join(d, "src/a.ts"), "export const a = 1;\n");
  g("add", "."); g("commit", "-qm", "init");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: d, encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(d, "src/a.ts"), "export const a = (x) => x ?? 0;\n");
  const out = path.join(d, ".gh-out");
  const run = (cmd, extra = {}) => {
    fs.writeFileSync(out, "");
    execFileSync("node", [path.join(here, "case-check.mjs"), cmd], { cwd: d, env: { ...process.env, START_SHA: sha, MODE: "implement", GITHUB_OUTPUT: out, RUNNER_TEMP: d, ...extra }, stdio: "ignore" });
    return fs.readFileSync(out, "utf8");
  };
  const o = run("check");
  assert.match(o, /retry<<\S+\ntrue\n/);
  assert.match(o, /fill_turns<<\S+\n(30|40)\n/);
  assert.match(o, /fill_minutes<<\S+\n(8|15)\n/);
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([{ type: "result", subtype: "error_max_turns" }]));
  run("save-transcript");
  assert.ok(Number(fs.readFileSync(path.join(d, CC.FILL_START_FILE), "utf8")) > 0);
  // 이어서 채우기가 기록을 새로 쓰지 않았으면(이어가기 곧바로 실패) 앞 기록의 턴 제한은 안 셈 → 새 대화 갈래 진행
  const old = Date.now() / 1000 - 3600;
  fs.utimesSync(path.join(d, "claude-execution-output.json"), old, old);
  assert.match(run("fill-outcome", { FILL_MINUTES: "8" }), /capped<<\S+\nfalse\n/);
  // 이번 채우기가 턴 제한으로 끝남 → capped=true
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([{ type: "result", subtype: "error_max_turns" }]));
  assert.match(run("fill-outcome", { FILL_MINUTES: "8" }), /capped<<\S+\ntrue\n/);
  // 시간이 다 됨 → capped=true
  fs.writeFileSync(path.join(d, CC.FILL_START_FILE), String(Date.now() - 9 * 60_000));
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), "[]");
  assert.match(run("fill-outcome", { FILL_MINUTES: "8" }), /capped<<\S+\ntrue\n/);
});

const wf = fs.readFileSync(path.join(root, ".github/workflows/engine-claude-work.yml"), "utf8");
const stepOf = (y, name) => { const i = y.indexOf(`name: ${name}`); assert.ok(i > 0, name); const j = y.indexOf("\n      - ", i); return y.slice(i, j < 0 ? undefined : j); };
test("워크플로: 채우기 두 단계 모두 case-check가 정한 턴·시간을 쓰고 60턴이 남지 않음", () => {
  for (const name of ["Claude (경우 표 채우기, 2.107.0)", "Claude (경우 표 채우기, 이어가기 실패 → 새 대화)"]) {
    const s = stepOf(wf, name);
    assert.match(s, /timeout-minutes: \$\{\{ fromJSON\(steps\.cases\.outputs\.fill_minutes \|\| '15'\) \}\}/, name);
    assert.match(s, /--max-turns \$\{\{ steps\.cases\.outputs\.fill_turns \|\| 30 \}\}/, name);
    assert.match(s, /continue-on-error: true/, name);
  }
  assert.doesNotMatch(wf.slice(wf.indexOf("name: Case check (경우 먼저"), wf.indexOf("name: Join transcripts (경우 표 채우기 포함)")), /--max-turns 60/);
});
test("워크플로: 제한에 걸린 이어서 채우기는 새 대화로 다시 하지 않는다(그 갈래의 토큰·메모 단계도 같이 건너뜀)", () => {
  const out = stepOf(wf, "Case fill outcome (제한에 걸렸는지, 2.158.0)");
  assert.match(out, /id: cases_fill/);
  assert.match(out, /steps\.cases_ai\.outcome == 'failure'/);
  assert.match(out, /case-check\.mjs" fill-outcome/);
  assert.match(out, /FILL_MINUTES: \$\{\{ steps\.cases\.outputs\.fill_minutes/);
  assert.ok(wf.indexOf("name: Case fill outcome") < wf.indexOf("name: Claude (경우 표 채우기, 이어가기 실패 → 새 대화)"));
  for (const name of ["Claude (경우 표 채우기, 이어가기 실패 → 새 대화)", "Token use (step-impl, 경우 표 채우기 새 대화)", "Claude weekly usage memo (경우 표 채우기 새 대화 뒤)"]) {
    assert.match(stepOf(wf, name), /steps\.cases_fill\.outputs\.capped != 'true'/, name);
  }
  // 시작 시각은 바로 앞 save-transcript가 남긴다
  assert.match(stepOf(wf, "Keep first transcript (경우 표 채우기 전)"), /case-check\.mjs" save-transcript/);
});
test("워크플로: Playwright 설치는 6분에 끊기고, 끊겨도 예전 실패와 같은 길(작업 쪽은 계속, CI 쪽은 한 번 더 뒤 실패)", () => {
  const work = stepOf(wf, "Playwright browser (screen check)");
  assert.match(work, /timeout-minutes: 6/);
  assert.match(work, /continue-on-error: true/, "끊겨도 작업은 계속(설치 실패와 같음)");
  assert.match(work, /npx playwright install --with-deps chromium/);
  const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const first = stepOf(ci, "Playwright 브라우저 설치");
  assert.match(first, /id: pw/);
  assert.match(first, /timeout-minutes: 6/);
  assert.match(first, /continue-on-error: true/);
  assert.match(first, /npx playwright install --with-deps chromium webkit/);
  const again = stepOf(ci, "Playwright 브라우저 설치 (멈췄거나 실패 → 한 번 더)");
  assert.match(again, /steps\.pw\.outcome == 'failure'/);
  const againMin = Number(/timeout-minutes: (\d+)/.exec(again)?.[1]);
  assert.ok(againMin >= 6 + 2, `한 번 더는 남은 설치 기다림(최대 2분) + 설치 6분: ${againMin}분`);
  assert.doesNotMatch(again, /continue-on-error/, "두 번째도 안 되면 잡 실패(예전 설치 실패와 같음, 사파리 검사 안 건너뜀)");
  assert.match(again, /npx playwright install --with-deps chromium webkit/);
  // 두 번 다 끊겨도 잡 시간 안
  const job = Number(/screens:\n\s+runs-on: [^\n]+\n\s+timeout-minutes: (\d+)/.exec(ci)?.[1]);
  assert.ok(job >= 6 + againMin + 5, `screens 잡 ${job}분`);
});
test("2.169.1 [버그] 한 번 더 설치는 첫 설치가 남긴 apt-get·dpkg를 먼저 정리한다(#847: dpkg 잠금으로 exit 100)", () => {
  const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const again = stepOf(ci, "Playwright 브라우저 설치 (멈췄거나 실패 → 한 번 더)");
  const wait = again.search(/pgrep -x 'apt-get\|apt\|dpkg'/);
  const kill = again.search(/sudo pkill -x 'apt-get\|apt\|dpkg' \|\| true/);
  const fix = again.search(/sudo dpkg --configure -a \|\| true/);
  const install = again.search(/npx playwright install --with-deps chromium webkit/);
  assert.ok(wait > 0 && kill > wait && fix > kill && install > fix, "기다림 → 끄기 → 잠금 정리 → 설치 순서");
  assert.match(again, /seq 1 24\); do pgrep [^\n]*\|\| break; sleep 5; done/, "최대 2분(24×5초)만 기다림");
  // 화면 검사 단계는 그대로
  assert.match(ci, /run: npm run screens/);
  assert.match(ci, /screens-proof\.mjs \.screens/);
});
