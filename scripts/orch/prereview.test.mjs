import "./test-env.mjs";
// 2.129.0 미리 검수(사람 결정 2026-12-19 결정 5) — 어려운 스텝(동시 실행·대기 뒤 모양)만 PR 열기 전에 다른 Claude 세션이 검수하고,
// 지적이 있으면 같은 작업 안에서 구현 대화를 이어서 고친다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { prereviewNeeded, prereviewPrompt, prereviewFix, prereviewNote, prereviewResult, restorePlan, snapshot, workLines, PREREVIEW_FILE, PREREVIEW_TIME_RULE } from "./prereview.mjs";
import { shapeSites } from "./case-check.mjs";
import { groupView } from "./gather.mjs";
import * as C from "./core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "prereview.mjs");
const lines = (file, text) => text.split("\n").map((t, i) => ({ file, line: i + 1, text: t, added: true }));

test("2.129.0 미리 검수: 처음 구현이고 동시 실행·대기 뒤 모양이 있을 때만", () => {
  const conc = shapeSites(lines("src/q.mjs", "let pending = null;\nexport async function save(v) {\n  chain = chain.then(() => write(v));\n  return chain;\n}"));
  const gap = shapeSites(lines("src/w.mjs", "await waitIdle();\nawait store.save(cap);"));
  const plain = shapeSites(lines("src/text.mjs", "export const squash = (s) => s.replace(/\\s+/g, ' ');"));
  // [경로] 동시 실행 모양
  assert.equal(prereviewNeeded({ mode: "implement", shapes: conc }).run, true);
  assert.match(prereviewNeeded({ mode: "implement", shapes: conc }).why, /src\/q\.mjs:\d/);
  // [경로] 대기 뒤 모양
  assert.equal(prereviewNeeded({ mode: "implement", shapes: gap }).run, true);
  // [빈 값] 평범한 코드·모양 정보 없음
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain }).run, false);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: null }).run, false);
  // [순서] 고치기 회차·main 합치기·BLOCKED는 안 함(고치기 회차는 정식 검수 지적을 고치는 중)
  assert.equal(prereviewNeeded({ mode: "fix", shapes: conc }).run, false);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: conc, merging: true }).run, false);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: conc, blocked: true }).run, false);
});

test("2.129.0 미리 검수 지시: 정식 검수 지시를 쓰되 변경 범위는 작업 폴더, 결과 파일은 PREREVIEW.json", () => {
  const plan = { goal: "g", max_retries: 3, steps: [{ id: 1, title: "t", task: "저장 줄 세우기", done_when: ["같은 값 쓰기는 한 번"], stop_if: [] }] };
  const base = C.reviewPrompt(plan, 1, "abc123", { reviewer: "claude" });
  assert.match(base, /git diff abc123\.\.\.HEAD/);
  const p = prereviewPrompt(base, "abc123");
  assert.doesNotMatch(p, /\.\.\.HEAD/, "커밋 전이라 ...HEAD는 아무것도 안 보임");
  assert.match(p, /`git diff abc123`\(커밋 안 한 변경 포함\)/);
  assert.match(p, /git status --short/);
  assert.doesNotMatch(p, /\.orch\/REVIEW\.json/);
  assert.match(p, /\.orch\/PREREVIEW\.json/);
  assert.match(p, /커밋 전이다/);
  assert.match(p, /코드는 고치지 않는다/);
  assert.match(p, /저장 줄 세우기/, "스텝 지시가 들어감");
});

test("2.129.0 미리 검수 결과 → 고치기 지시와 SUMMARY 글", () => {
  const fail = { verdict: "FAIL", summary: "s", findings: [{ path: "src/q.mjs", line: 3, body: "예약됐지만 시작 전인 쓰기에 같은 값이 합류 안 함" }] };
  const fx = prereviewFix(fail);
  assert.match(fx, /src\/q\.mjs:3/);
  assert.match(fx, /CASES\.md/);
  assert.match(fx, /안 고침 — 이유/, "틀린 지적은 이유를 적고 안 고침");
  // [빈 값] PASS·지적 없는 FAIL·결과 없음 → 고치기 없음
  assert.equal(prereviewFix({ verdict: "PASS", findings: [] }), null);
  assert.equal(prereviewFix({ verdict: "FAIL", findings: [{ path: "x", body: "  " }] }), null);
  assert.equal(prereviewFix(null), null);
  // [잘림] 지적이 많으면 10개까지
  const many = { verdict: "FAIL", findings: Array.from({ length: 14 }, (_, i) => ({ path: `f${i}`, body: `b${i}` })) };
  assert.match(prereviewFix(many), /10\. `f9`/);
  assert.doesNotMatch(prereviewFix(many), /11\. /);
  assert.match(prereviewNote(fail), /지적 1개 → 같은 작업 안에서 고침/);
  assert.match(prereviewNote({ verdict: "PASS", summary: "문제 없음" }), /통과: 문제 없음/);
  assert.match(prereviewNote(null), /결과 없음/);
  assert.equal(prereviewNote(null, { ran: false }), "");
});

test("2.129.0 검수자가 작업 폴더를 건드려도 커밋에 안 섞임(되돌릴 목록)", () => {
  const before = { "src/q.mjs": "impl", "test/q.test.mjs": "t" };
  const snap = snapshot(Object.keys(before), (f) => Buffer.from(before[f]));
  const now = { ...before, "src/q.mjs": "검수자가 덮어씀", "test/scratch.test.mjs": "x", "README.md": "덮어씀" };
  const plan = restorePlan(snap, [...Object.keys(now), ".orch/try.mjs"], (f) => { if (!(f in now)) throw new Error("ENOENT"); return Buffer.from(now[f]); }, new Set(["README.md", "src/q.mjs"]));
  assert.deepEqual(plan.restore, ["src/q.mjs"], "구현이 바꾼 파일은 구현 내용으로");
  assert.deepEqual(plan.remove, ["test/scratch.test.mjs"], "검수자가 새로 만든 파일은 지움");
  assert.deepEqual(plan.checkout, ["README.md"], "깨끗하던 추적 파일은 되돌림");
  // [빈 값] 아무것도 안 건드림
  assert.deepEqual(restorePlan(snap, Object.keys(before), (f) => Buffer.from(before[f]), new Set()), { restore: [], remove: [], checkout: [] });
});

function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pre-"));
  const g = (...a) => execFileSync("git", a, { cwd: d, encoding: "utf8" });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  fs.mkdirSync(path.join(d, "src")); fs.writeFileSync(path.join(d, "src/q.mjs"), "export const x = 1;\n"); fs.writeFileSync(path.join(d, "README.md"), "r\n");
  g("add", "-A"); g("commit", "-qm", "base");
  return { d, g, start: g("rev-parse", "HEAD").trim() };
}
function cli(d, cmd, env) {
  const out = path.join(d, "..", `${path.basename(d)}.out`);
  fs.writeFileSync(out, "");
  const log = execFileSync("node", [CLI, cmd], { cwd: d, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: out, ...env } });
  const o = {}, t = fs.readFileSync(out, "utf8").split("\n");
  for (let i = 0; i < t.length; i++) {
    const m = /^(\w+)<<(\S+)$/.exec(t[i]);
    if (m) { const end = t.indexOf(m[2], i + 1); o[m[1]] = t.slice(i + 1, end).join("\n"); i = end; }
    else if (t[i].includes("=")) { const [k, ...v] = t[i].split("="); o[k] = v.join("="); }
  }
  return { o, log };
}

test("2.129.0 미리 검수 CLI(진짜 git): gate → 검수자 흉내 → fix → join", () => {
  const { d, start } = repo();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pre-rt-"));
  const env = { RUNNER_TEMP: tmp, START_SHA: start, MODE: "implement" };
  fs.writeFileSync(path.join(tmp, "review-base.md"), "검수 지시\n- 변경 범위: `git diff abc...HEAD`\n`.orch/REVIEW.json`에 쓴다");
  // [빈 값] 평범한 변경 → 미리 검수 안 함
  fs.writeFileSync(path.join(d, "src/q.mjs"), "export const x = 2;\n");
  assert.equal(cli(d, "gate", env).o.run, "false");
  // 어려운 변경(줄 세우기)
  const impl = "let chain = Promise.resolve();\nexport function save(v) {\n  chain = chain.then(() => write(v));\n  return chain;\n}\n";
  fs.writeFileSync(path.join(d, "src/q.mjs"), impl);
  const implTranscript = [{ type: "system", subtype: "init", session_id: "11111111-2222-3333-4444-555555555555" }, { type: "result" }];
  fs.writeFileSync(path.join(tmp, "claude-execution-output.json"), JSON.stringify(implTranscript));
  const g1 = cli(d, "gate", env);
  assert.equal(g1.o.run, "true");
  assert.match(g1.o.prompt, /PREREVIEW\.json/);
  assert.match(g1.o.prompt, new RegExp(`git diff ${start}`));
  // 검수자 흉내: 실행 기록 덮어씀, 판정 파일, 실험 파일, 깨끗하던 파일 덮어씀, 구현 파일 덮어씀
  fs.writeFileSync(path.join(tmp, "claude-execution-output.json"), JSON.stringify([{ type: "system", subtype: "init", session_id: "99999999-2222-3333-4444-555555555555" }]));
  fs.mkdirSync(path.join(d, ".orch"), { recursive: true });
  fs.writeFileSync(path.join(d, PREREVIEW_FILE), JSON.stringify({ verdict: "FAIL", summary: "s", findings: [{ path: "src/q.mjs", line: 3, body: "실패한 쓰기 뒤 사슬이 끊김" }] }));
  fs.mkdirSync(path.join(d, "test")); fs.writeFileSync(path.join(d, "test/scratch.test.mjs"), "x");
  fs.writeFileSync(path.join(d, "README.md"), "덮어씀\n");
  fs.writeFileSync(path.join(d, "src/q.mjs"), "망가뜨림\n");
  const f = cli(d, "fix", env);
  assert.equal(f.o.retry, "true");
  assert.match(f.o.prompt, /실패한 쓰기 뒤 사슬이 끊김/);
  assert.equal(f.o.resume_args, "--resume 11111111-2222-3333-4444-555555555555", "구현 대화를 이어서");
  assert.equal(fs.readFileSync(path.join(d, "src/q.mjs"), "utf8"), impl, "구현 내용 그대로");
  assert.equal(fs.readFileSync(path.join(d, "README.md"), "utf8"), "r\n");
  assert.equal(fs.existsSync(path.join(d, "test/scratch.test.mjs")), false);
  assert.equal(fs.existsSync(path.join(d, PREREVIEW_FILE)), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, "claude-execution-output.json"), "utf8")), implTranscript, "구현 실행 기록을 되돌림");
  assert.match(fs.readFileSync(path.join(tmp, "prereview-note.md"), "utf8"), /지적 1개/);
  // 고치기 실행이 기록을 덮어씀 → join이 이어 붙임
  const fixT = [{ type: "system", subtype: "init", session_id: "11111111-2222-3333-4444-555555555555" }, { type: "result", n: 2 }];
  fs.writeFileSync(path.join(tmp, "claude-execution-output.json"), JSON.stringify(fixT));
  cli(d, "join", env);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "claude-execution-output.json"), "utf8")).length, 4);
  // [실패] 검수가 끝나기 전에 멈춤(임시 판정 그대로) → 고치기 없음, 결과 없음 글
  cli(d, "gate", env);
  fs.writeFileSync(path.join(d, PREREVIEW_FILE), JSON.stringify({ verdict: "FAIL", summary: "검수 진행 중 중단됨", findings: [{ path: ".", body: "검수가 끝나기 전에 멈췄다" }] }));
  const f2 = cli(d, "fix", env);
  assert.equal(f2.o.retry, "false");
  assert.match(fs.readFileSync(path.join(tmp, "prereview-note.md"), "utf8"), /결과 없음/);
  // [없음] 판정 파일이 아예 없음(한도·오류) → 그대로 PR
  cli(d, "gate", env);
  assert.equal(cli(d, "fix", env).o.retry, "false");
});

test("2.261.0 [순서·실패] 모으는 계획(진짜 git): 앞 스텝은 미리 검수를 건너뛰고, 마지막 스텝에서 처음부터 모두 함께 보고 앞 스텝의 지적까지 고치게 한다", () => {
  const { d, g, start } = repo(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pre-rt-")), code = (name, n) => Array.from({ length: n }, (_, i) => `export const ${name}${i} = ${i};\n`).join("");
  const env = (s) => ({ RUNNER_TEMP: tmp, START_SHA: s, MODE: "implement" }), data = (o) => fs.writeFileSync(path.join(tmp, "gather-pre.json"), JSON.stringify({ on: true, steps: [{ id: 1 }, { id: 2 }], step: 1, stepInfo: {}, attempt: 1, start, ...o }));
  const text = (who) => `${who}\n- 변경 범위: \`git diff abc...HEAD\``; for (const [f, who] of [["review-base", "하나만"], ["review-base-group", "함께"], ["review-base-codex", "코덱스 하나만"], ["review-base-codex-group", "코덱스 함께"]]) fs.writeFileSync(path.join(tmp, `${f}.md`), text(who));
  const codex = () => fs.readFileSync(path.join(tmp, "prereview-codex-prompt.md"), "utf8");
  // 1단계: 큰 스텝이지만 모으니 건너뜀. 자료가 없거나 스위치가 꺼졌으면 예전처럼 본다
  fs.writeFileSync(path.join(d, "src/one.mjs"), code("a", 80)); data(); const g1 = cli(d, "gate", env(start)); assert.equal(g1.o.run, "false"); assert.match(g1.log, /뒤 스텝과 모아/);
  data({ on: false }); assert.equal(cli(d, "gate", env(start)).o.run, "true"); fs.rmSync(path.join(tmp, "gather-pre.json")); const old = cli(d, "gate", env(start)); assert.equal(old.o.run, "true"); assert.match(old.o.prompt, /하나만/); assert.match(codex(), /코덱스 하나만/);
  g("add", "-A"); g("commit", "-qm", "step 1"); const second = g("rev-parse", "HEAD").trim();
  // 2단계는 작아도(10줄) 함께 보니 80줄이 넘어 미리 검수. 범위는 처음부터
  fs.writeFileSync(path.join(d, "src/two.mjs"), code("b", 10)); assert.equal(cli(d, "gate", env(second)).o.run, "false", "자료가 없으면 작은 스텝은 안 봄");
  data({ step: 2, stepInfo: { 1: { reviewer: "gathered", provisional: true, lines: 80 } } }); const g2 = cli(d, "gate", env(second)); assert.equal(g2.o.run, "true"); assert.match(g2.o.prompt, /함께/); assert.match(g2.o.prompt, new RegExp(`git diff ${start}`)); assert.match(codex(), /코덱스 함께/); assert.match(codex(), new RegExp(`git diff ${start}`)); for (const t of [g2.o.prompt, codex()]) assert.match(t, /`\[스텝 2\]`이 붙은 것만/); assert.match(g2.log, /함께 봄: 1·2/);
  // 검수자가 앞 스텝 파일을 건드려도 되돌리고, 앞 스텝의 지적을 고치라고 한다
  fs.mkdirSync(path.join(d, ".orch"), { recursive: true }); fs.writeFileSync(path.join(d, PREREVIEW_FILE), JSON.stringify({ verdict: "FAIL", summary: "s", findings: [{ path: "src/one.mjs", line: 1, body: "앞 스텝의 버그" }] })); fs.writeFileSync(path.join(d, "src/one.mjs"), "망가뜨림\n");
  const f = cli(d, "fix", env(second)); assert.equal(f.o.retry, "true"); assert.match(f.o.prompt, /스텝 1·2을 함께 봤다[^\n]*앞 스텝의 코드에 있는 지적도 여기서 고친다[\s\S]*앞 스텝의 버그/); assert.equal(fs.readFileSync(path.join(d, "src/one.mjs"), "utf8"), code("a", 80)); assert.equal(fs.readFileSync(path.join(d, "src/two.mjs"), "utf8"), code("b", 10)); assert.match(fs.readFileSync(path.join(tmp, "prereview-note.md"), "utf8"), /스텝 1·2을 함께 봄/);
  // 함께 볼 지시를 못 만들었거나 시작 커밋이 없으면 이 스텝만
  for (const broke of [() => fs.rmSync(path.join(tmp, "review-base-group.md")), () => { fs.writeFileSync(path.join(tmp, "review-base-group.md"), text("함께")); data({ step: 2, start: "f".repeat(40), stepInfo: { 1: { reviewer: "gathered", provisional: true, lines: 80 } } }); }]) { broke(); fs.writeFileSync(path.join(d, "src/two.mjs"), code("b", 70)); const r = cli(d, "gate", env(second)); assert.equal(r.o.run, "true"); assert.match(r.o.prompt, /하나만/); assert.match(r.o.prompt, new RegExp(`git diff ${second}`)); fs.mkdirSync(path.join(d, ".orch"), { recursive: true }); fs.writeFileSync(path.join(d, PREREVIEW_FILE), JSON.stringify({ verdict: "FAIL", summary: "s", findings: [{ path: "a", body: "b" }] })); assert.doesNotMatch(cli(d, "fix", env(second)).o.prompt, /함께 봤다/); }
});

test("2.261.0 [순서·경계] 테스트만 쓴 큰 스텝(진짜 git)은 앞이든 뒤든 모아 볼 때 빠지지 않는다. 테스트 59줄·코드 10줄이면 안 보고, '함께 봄'도 찍지 않는다", () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => `ok(${i});\n`).join("");
  for (const [first, second, run] of [[["src/a.test.mjs", 101], ["src/b.mjs", 10], "true"], [["src/b.mjs", 10], ["src/a.test.mjs", 101], "true"], [["src/b.mjs", 10], ["src/a.test.mjs", 60], "true"], [["src/b.mjs", 10], ["src/a.test.mjs", 59], "false"]]) {
    const { d, g, start } = repo(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pre-rt-")), env = (s) => ({ RUNNER_TEMP: tmp, START_SHA: s, MODE: "implement" });
    for (const f of ["review-base", "review-base-group"]) fs.writeFileSync(path.join(tmp, `${f}.md`), f); const data = (o) => fs.writeFileSync(path.join(tmp, "gather-pre.json"), JSON.stringify({ on: true, steps: [{ id: 1 }, { id: 2 }], step: 1, stepInfo: {}, attempt: 1, start, ...o }));
    fs.writeFileSync(path.join(d, first[0]), lines(first[1])); data(); assert.equal(cli(d, "gate", env(start)).o.run, "false", "앞 스텝은 뒤에서 함께"); g("add", "-A"); g("commit", "-qm", "step 1");
    const at = g("rev-parse", "HEAD").trim(); fs.writeFileSync(path.join(d, second[0]), lines(second[1])); data({ step: 2, stepInfo: { 1: { reviewer: "gathered", provisional: true, lines: first[1] } } });
    const r = cli(d, "gate", env(at)); assert.equal(r.o.run, run, JSON.stringify([first, second])); assert.equal(/함께 봄/.test(r.log), run === "true");
  }
  assert.equal(prereviewNeeded({ mode: "implement", addedLines: 10, testLines: 101 }).run, false, "한 스텝만 볼 때는 예전 기준 그대로");
});

test("2.261.0 [빈 값·잘림·되풀이] 모을 자료나 함께 볼 지시가 비었거나 도중에 잘렸으면 이 스텝만 보고, 관문을 다시 돌려도 앞 실행의 묶음을 이어 쓰지 않는다", () => {
  const { d, start } = repo(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pre-rt-")), env = { RUNNER_TEMP: tmp, START_SHA: start, MODE: "implement" }, file = path.join(tmp, "gather-pre.json"), group = path.join(tmp, "review-base-group.md");
  const good = JSON.stringify({ on: true, steps: [{ id: 1 }, { id: 2 }], step: 2, stepInfo: { 1: { reviewer: "gathered", provisional: true, lines: 80 } }, attempt: 1, start }), text = (who) => `${who}\n- 변경 범위: \`git diff abc...HEAD\``;
  fs.writeFileSync(path.join(tmp, "review-base.md"), text("하나만")); fs.writeFileSync(path.join(d, "src/two.mjs"), Array.from({ length: 80 }, (_, i) => `export const b${i} = ${i};\n`).join(""));
  const gate = (data, view) => { fs.writeFileSync(file, data); fs.writeFileSync(group, view); return cli(d, "gate", env); }, saved = () => JSON.parse(fs.readFileSync(path.join(tmp, "prereview-group.json"), "utf8"));
  for (let i = 0; i < 2; i++) { const r = gate(good, text("둘다보기")); assert.equal(r.o.run, "true"); assert.match(r.o.prompt, /둘다보기/, `${i + 1}번째`); assert.deepEqual(saved(), [1, 2]); }
  for (const [name, data, view] of [["빈 자료", "", text("둘다보기")], ["잘린 자료", good.slice(0, 60), text("둘다보기")], ["빈 지시", good, ""], ["단계가 빈 자료", JSON.stringify({ on: true, steps: [], step: 1, start }), text("둘다보기")]]) { const r = gate(data, view); assert.equal(r.o.run, "true", name); assert.match(r.o.prompt, /하나만/, name); assert.doesNotMatch(r.o.prompt, /둘다보기/, name); assert.equal(saved(), null, `${name}: 앞 실행의 묶음이 남지 않음`); }
});

test("2.261.0 [경로·경계] 함께 볼 때도 경우 표의 '(완료 N)'은 이 스텝의 N번째 기준과 대조하라고 한다(이어 붙인 목록의 번호가 아님). 혼자 볼 때는 지시가 그대로다", () => {
  const plan = { goal: "g", steps: [1, 2, 3].map((id) => ({ id, title: `t${id}`, task: "x", done_when: [`기준${id}-가`, `기준${id}-나`], stop_if: [] })) }, view = groupView(plan, { status: "reviewing", step: 2, group: [1, 2], stepInfo: {} });
  const text = prereviewPrompt(C.reviewPrompt(view, 2, "abc", { pre: true }), "abc", { group: [1, 2] }); assert.match(text, /1\. \[스텝 1\] 기준1-가\n2\. \[스텝 1\] 기준1-나\n3\. \[스텝 2\] 기준2-가/, "목록의 번호는 이어진다");
  assert.match(text, /`\[스텝 2\]`이 붙은 것만 위에서부터 센 N번째 글과 대조한다/); assert.doesNotMatch(text, /아래 완료 기준의 N번 글과/); const alone = prereviewPrompt(C.reviewPrompt(plan, 2, "abc", { pre: true }), "abc"); assert.match(alone, /아래 완료 기준의 N번 글과 대조한다/); assert.doesNotMatch(alone, /붙은 것만/);
});

test("2.261.0 [경계] 바뀐 파일이 300개를 채우면 줄 수를 모르는 것으로 본다(PR을 열 때와 같게). 옮긴 파일은 하나로 센다", () => {
  const { d, g, start } = repo(), here = process.cwd(); process.chdir(d);
  try {
    fs.mkdirSync("many"); const names = Array.from({ length: 300 }, (_, i) => `many/${i}.txt`); for (const f of names) fs.writeFileSync(f, `${f}\n`.repeat(3));
    assert.equal(workLines(start, names.slice(1)), 299 * 3); assert.equal(workLines(start, names), null);
    g("add", "-A"); g("commit", "-qm", "many"); const from = g("rev-parse", "HEAD").trim(); fs.renameSync("many", "moved"); const both = [...names, ...names.map((f) => f.replace("many", "moved"))]; assert.equal(workLines(from, both), null, "300개를 옮김"); fs.renameSync("moved/0.txt", "many-0.txt"); fs.mkdirSync("many"); fs.renameSync("many-0.txt", "many/0.txt"); assert.equal(workLines(from, both.filter((f) => f !== "moved/0.txt")), 0, "299개를 옮김");
  } finally { process.chdir(here); }
});

test("2.261.0 [경계·없음] 더한 줄 수는 GitHub이 세는 것과 같다: 고친 줄·새 파일(끝 줄바꿈 있고 없고)·빈 파일·바이너리·지운 파일·옮긴 파일, 못 읽으면 모름", () => {
  const { d, g, start } = repo(), here = process.cwd(); process.chdir(d);
  try {
    assert.equal(workLines(start, []), 0);
    fs.writeFileSync("src/q.mjs", "export const x = 2;\nexport const y = 1;\n"); fs.writeFileSync("src/a b.txt", "1\n2\n3"); fs.writeFileSync("한글.md", "1\n2\n"); fs.writeFileSync("empty", ""); fs.writeFileSync("bin", Buffer.from([1, 0, 10, 10])); fs.rmSync("README.md");
    const changed = ["src/q.mjs", "src/a b.txt", "한글.md", "empty", "bin", "README.md"]; assert.equal(workLines(start, changed), 2 + 3 + 2);
    g("add", "-A"); g("commit", "-qm", "x"); assert.equal(workLines(start, changed), 2 + 3 + 2, "커밋한 뒤에도 같다"); assert.equal(workLines("f".repeat(40), changed), null); assert.equal(workLines(start, [...changed, "없는 파일"]), null);
    // 옮긴 파일은 고친 줄만 센다
    const big = Array.from({ length: 200 }, (_, i) => `줄 ${i}\n`).join(""); fs.writeFileSync("big.txt", big); g("add", "-A"); g("commit", "-qm", "y"); const from = g("rev-parse", "HEAD").trim();
    fs.renameSync("big.txt", "옮김.txt"); fs.appendFileSync("옮김.txt", "더함\n"); assert.equal(workLines(from, ["big.txt", "옮김.txt"]), 1); assert.equal(g("diff", "--cached", "--name-only"), "", "진짜 색인은 그대로");
  } finally { process.chdir(here); }
});

test("2.261.0 [경로·경계] 이름에 한글·따옴표가 든 파일의 줄도 세어, 모으지 않을 큰 스텝의 미리 검수를 건너뛰지 않는다", () => {
  for (const name of ["src/한글.mjs", 'src/a"b.mjs']) {
    const { d, start } = repo(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pre-rt-")), code = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};\n`).join("");
    fs.writeFileSync(path.join(tmp, "review-base.md"), "하나만\n- 변경 범위: `git diff abc...HEAD`"); fs.writeFileSync(path.join(tmp, "gather-pre.json"), JSON.stringify({ on: true, steps: [{ id: 1 }, { id: 2 }], step: 1, stepInfo: {}, attempt: 1, start }));
    for (const [n, run] of [[1501, "true"], [1500, "false"]]) { fs.writeFileSync(path.join(d, name), code(n)); assert.equal(cli(d, "gate", { RUNNER_TEMP: tmp, START_SHA: start, MODE: "implement" }).o.run, run, `${name} ${n}`); }
  }
});

test("2.129.0 엔진: 워크플로가 미리 검수 단계를 부르고, 커밋 때 결과를 SUMMARY에 붙임", () => {
  const y = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-claude-work.yml"), "utf8");
  for (const cmd of ["gate", "fix", "join"]) assert.match(y, new RegExp(`prereview\\.mjs" ${cmd}`));
  assert.match(y, /Claude \(미리 검수, 2\.129\.0\)[\s\S]*?--disallowedTools "Edit,/, "검수자는 코드를 고치지 않음");
  assert.match(y, /prereview_fix\.outputs\.resume_args/, "고치기는 구현 대화를 이어서");
  // 미리 검수는 경우 표 채우기 뒤, Codex 구현 갈래 앞
  assert.ok(y.indexOf("Join transcripts (경우 표 채우기 포함)") < y.indexOf("Pre-review gate"));
  assert.ok(y.indexOf("Pre-review gate") < y.indexOf("      - name: Codex\n        id: codex\n"));
  const m = fs.readFileSync(path.join(HERE, "main.mjs"), "utf8");
  assert.match(m, /review-base\.md/);
  assert.match(m, /prereview-note\.md[\s\S]{0,200}fitSummary\(aiBody, \[caseNote, preNote\]/);
});

test("2.135.0 #800: 미리 검수는 '(완료 N)' 줄을 N번 완료 기준과 대조해 짝이 맞는지 보고, 완료 기준은 번호가 붙어 들어간다", () => {
  const plan = { goal: "g", max_retries: 3, steps: [{ id: 1, title: "t", task: "x", done_when: ["첫 허브 읽기 시간 초과면 쓰기 0회", "다시 읽기 시간 초과면 failed"], stop_if: [] }] };
  const p = prereviewPrompt(C.reviewPrompt(plan, 1, "abc123", { reviewer: "claude" }), "abc123");
  assert.match(p, /완료 기준 짝 맞추기\(2\.135\.0\)/);
  assert.match(p, /'첫 읽기'와 '다시 읽기'/);
  assert.match(p, /1\. 첫 허브 읽기 시간 초과면 쓰기 0회\n2\. 다시 읽기 시간 초과면 failed/);
});

test("2.136.0 #810: Codex 미리 검수 — 정식 Codex 검수 지시로 만들고(커밋 전 범위), 결과는 같은 PREREVIEW 경로·모양, 못 하면 Claude가 함", () => {
  const plan = { goal: "g", max_retries: 3, steps: [{ id: 1, title: "t", task: "저장 줄 세우기", done_when: ["같은 값 쓰기는 한 번"], stop_if: [] }] };
  const base = C.reviewPrompt(plan, 1, "abc123", { reviewer: "codex" });
  const p = prereviewPrompt(base, "abc123");
  assert.doesNotMatch(p, /\.\.\.HEAD/);
  assert.match(p, /`git diff abc123`/);
  assert.match(p, /최종 답변\(JSON\)/);
  assert.match(p, /완료 기준 짝 맞추기/);
  assert.match(prereviewNote({ verdict: "PASS", summary: "ok" }, { reviewer: "codex" }), /· Codex\)/);
  assert.match(prereviewNote({ verdict: "PASS", summary: "ok" }), /· Claude\)/);
  const y = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-claude-work.yml"), "utf8");
  const iCodex = y.indexOf("- name: Codex (미리 검수, 2.136.0)"), iClaude = y.indexOf("- name: Claude (미리 검수, 2.129.0)"), iGate = y.indexOf("- name: Pre-review gate");
  assert.ok(iGate > 0 && iGate < iCodex && iCodex < iClaude, "게이트 → Codex → (못 하면) Claude 순서");
  const claudeIf = y.slice(iClaude, y.indexOf("\n", y.indexOf("if:", iClaude)));
  assert.match(claudeIf, /steps\.codex_pre\.outputs\.ok != 'true'/, "Codex가 결과를 내면 Claude 미리 검수는 건너뜀");
  const codexBlock = y.slice(iCodex, iClaude);
  assert.match(codexBlock, /codexlock_pre\.outputs\.held == 'true'/, "Codex 로그인 잠금을 잡을 때만");
  assert.match(codexBlock, /--output-schema "\$RUNNER_TEMP\/prereview-schema\.json"/);
  assert.match(codexBlock, /cp "\$RUNNER_TEMP\/codex-prereview\.json" \.orch\/PREREVIEW\.json/);
  assert.match(codexBlock, /ORCH_GATE_CODEX \|\| vars\.ORCH_CODEX\) != 'off'/, "Codex 끈 저장소는 안 씀");
  for (const name of ["Token use (step-review, 미리 검수)", "Claude weekly usage memo (미리 검수 뒤)"]) {
    const i = y.indexOf(`- name: ${name}`);
    assert.match(y.slice(i, y.indexOf("\n", y.indexOf("if:", i))), /^\s*if: always\(\) && steps\.prereview\.outputs\.run == 'true' && steps\.codex_pre\.outputs\.ok != 'true'$/m, `${name}: Claude가 안 돌면 구현 기록을 두 번 세지 않음`);
  }
  assert.match(y, /PREREVIEWER: \$\{\{ steps\.codex_pre\.outputs\.ok == 'true' && 'codex' \|\| 'claude' \}\}/);
});

test("2.136.0 #810: 구현 지시는 정해진 바깥 사용법(콜백이 true/false)을 바꾸지 말고 세 가지 구분은 안쪽에서만 쓰라고 한다", () => {
  assert.match(C.IMPL_CASE_TABLE, /바깥 사용법/);
  assert.match(C.IMPL_CASE_TABLE, /true\/false/);
  assert.doesNotMatch(C.IMPL_CASE_TABLE, /쓰기 함수는 'written'·'unchanged'·'failed' 셋을 돌려주고/);
});

test("2.136.0 #747 검수: Codex 미리 검수에 딸린 단계는 하나도 작업을 멈추지 않는다 — 설치·잠금 실패여도 Claude 미리 검수와 커밋이 돈다", () => {
  const y = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-claude-work.yml"), "utf8");
  const blocks = y.split(/\n      - /).filter((b) => /^name: .*\(.*미리 검수.*\)/.test(b) && /codex|Codex|login/.test(b.split("\n")[0]));
  assert.ok(blocks.length >= 8, `Codex 미리 검수 단계 ${blocks.length}개만 찾음`);
  for (const b of blocks) assert.match(b, /\n        continue-on-error: true\n/, `${b.split("\n")[0]}: 실패하면 뒤의 Claude 미리 검수·커밋이 건너뛰어짐`);
});

test("2.137.0 #822: Codex 미리 검수 2차 — 1차가 Codex였고 지적을 고쳤을 때만, 1차 지적을 먼저 다시 확인하는 지시, 순서와 멈추지 않음", async () => {
  const { recheckPrompt } = await import("./prereview.mjs");
  const p = recheckPrompt("BASE", { findings: [{ path: "a.ts", line: 3, body: "같은 값 합류 안 함" }] });
  assert.match(p, /^BASE/);
  assert.match(p, /미리 검수 2차 \(엔진 2\.137\.0\)/);
  assert.match(p, /1\. `a\.ts:3` — 같은 값 합류 안 함/);
  assert.match(p, /고쳐지지 않은 지적은 다시 findings/);
  assert.match(prereviewNote({ verdict: "PASS", summary: "ok" }, { reviewer: "codex", round: 2 }), /^### 미리 검수 2차 \(엔진 자동, 2\.129\.0 · Codex\)/);
  // CLI: 1차가 Claude였거나 고친 게 없으면 2차 안 함 (2.152.0: 출력은 늘 여러 줄 형식 — gh-output.mjs)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pre2-"));
  const out = path.join(dir, "out.txt");
  for (const env of [{ PREV_RETRY: "false", PREREVIEWER: "codex" }, { PREV_RETRY: "true", PREREVIEWER: "claude" }, { PREV_RETRY: "true", PREREVIEWER: "codex" }]) {
    fs.writeFileSync(out, "");
    execFileSync("node", [path.join(HERE, "prereview.mjs"), "recheck"], { cwd: dir, env: { ...process.env, ...env, RUNNER_TEMP: dir, GITHUB_OUTPUT: out, START_SHA: "abc" } });
    assert.match(fs.readFileSync(out, "utf8"), /^run<<(\w+)\nfalse\n\1$/m, JSON.stringify(env) + " (마지막은 1차 결과 파일이 없어서)");
  }
  const y = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-claude-work.yml"), "utf8");
  const at = (n) => { const i = y.indexOf(`- name: ${n}`); assert.ok(i > 0, n); return i; };
  const order = ["Join transcripts (미리 검수 고치기 포함)", "Pre-review round 2 gate (미리 검수 2차, 2.137.0)", "Codex (미리 검수 2차, 2.137.0)", "Pre-review round 2 result (미리 검수 2차 지적 → 고치기)", "Claude (미리 검수 2차 지적 고치기, 2.137.0)", "Join transcripts (미리 검수 2차 고치기 포함)", "Commit and push"];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} → ${order[i]}`);
  const gate = y.slice(at("Pre-review round 2 gate"), at("Codex login lock (미리 검수 2차)"));
  assert.match(gate, /steps\.prereview_fix\.outputs\.retry == 'true' && steps\.codex_pre\.outputs\.ok == 'true'/, "1차가 Codex였고 고쳤을 때만");
  const blocks = y.split(/\n      - /).filter((b) => /^name: .*2차/.test(b.split("\n")[0]));
  assert.ok(blocks.length >= 10, `2차 단계 ${blocks.length}개`);
  for (const b of blocks) assert.match(b, /\n        continue-on-error: true\n/, `${b.split("\n")[0]}: 실패하면 커밋이 건너뛰어짐`);
  assert.match(y, /ROUND: '2'/);
  // #748 검수: 2차도 잠금을 잡은 뒤 최신 암호화 로그인을 다시 받는다(고치는 사이 다른 작업이 갱신하면 옛 토큰은 무효)
  const lock2 = at("Codex login lock (미리 검수 2차)"), restore2 = at("Restore encrypted Codex login (미리 검수 2차)"), run2 = at("Codex (미리 검수 2차, 2.137.0)");
  assert.ok(lock2 < restore2 && restore2 < run2, "잠금 → 최신 로그인 받기 → Codex 2차");
  assert.match(y.slice(restore2, run2), /codexlock_pre2\.outputs\.held == 'true'[\s\S]*key: codex-auth-latest/);
});

test("2.137.0 #822: 구현 지시 — '빈'과 '비어 있지 않은'으로 나뉘면 공백만 있는 글자는 비어 있지 않은 쪽", () => {
  assert.match(C.IMPL_CASE_TABLE, /공백만 있는 글자는 '비어 있지 않은' 쪽/);
  assert.match(C.IMPL_CASE_TABLE, /#822/);
});

test("2.138.0 #830: '한 번에 하나만 쓰는' 구조 지시에 두 세부 — 첫 일도 다음 박자에 시작, 기다리기는 지시 범위(부른 때 있던 일까지만이면 그만큼)", () => {
  assert.match(C.IMPL_CASE_TABLE, /첫 일도 같은 박자에 바로 돌리지 말고 다음 박자\(await null 뒤\)에 시작/);
  assert.match(C.IMPL_CASE_TABLE, /부른 때의 일만 기다린다/);
  assert.match(C.IMPL_CASE_TABLE, /#830/);
  // 허브 상황판의 본보기 코드도 첫 일을 다음 박자에 시작한다(지시와 본보기가 어긋나지 않게)
  const hub = fs.readFileSync(path.join(HERE, "../../src/lib/orch/weekMemoSync.ts"), "utf8");
  assert.match(hub, /pumping = \(async \(\) => \{\n\s*await null;/);
});

// 2.140.0 재발 방지: 시험장 재현 16차 #847 — '대기 중 바뀌었는지 다시 확인하며 반복'을 한 번 대기로 줄여도 테스트 43개가
// 모두 통과했다. 구현 AI의 '일부러 틀리게'는 다른 곳을 바꿨고, Claude 미리 검수도 놓쳐 정식 검수에서 FAIL.
test("2.140.0 #847: 반복·다시 확인 장치는 한 번으로 줄여도 실패하는 테스트를 요구하고, 미리 검수가 복사본에서 줄여 돌려 본다", () => {
  assert.match(C.IMPL_SELF_REVIEW, /2\.140\.0: 반복·다시 확인·두 번 막기 장치/);
  assert.match(C.IMPL_SELF_REVIEW, /한 번만 하게\(반복을 빼거나 확인 하나를 빼서\) 줄여도 실패하는 테스트/);
  assert.match(C.IMPL_SELF_REVIEW, /이미 기다리는 중\(대기 지점에 닿은 뒤\)에 새 일이 들어오는/);
  const plan = { goal: "g", max_retries: 3, steps: [{ id: 1, title: "t", task: "x", done_when: ["대기 중 바뀌면 다시 기다림"], stop_if: [] }] };
  for (const reviewer of ["claude", "codex"]) {
    const p = prereviewPrompt(C.reviewPrompt(plan, 1, "abc123", { reviewer }), "abc123");
    assert.match(p, /장치 줄여 보기\(2\.140\.0\)/, reviewer);
    assert.match(p, /`\.orch\/` 아래 복사본에서 그 장치를 한 번만 하게/, reviewer);
    assert.match(p, /줄여도 테스트가 모두 통과하면 그 장치를 지키는 테스트가 없는 것이니 findings/, reviewer);
  }
});

// 2.149.0: 코드가 큰 스텝도 미리 검수(사용자 12-22 "1번 미리 검수"). 계기: 퀀트 #627 5단계 모두 1차 FAIL, 미리 검수 0번.
test("2.149.0 큰 스텝(새 코드 60줄 이상, 2.149.1)은 모양이 없어도 미리 검수, 작은 스텝은 그대로 건너뜀", async () => {
  const { BIG_STEP_LINES, addedCodeLines } = await import("./prereview.mjs");
  const plain = shapeSites(lines("src/text.mjs", "export const squash = (s) => s;"));
  assert.equal(BIG_STEP_LINES, 60);   // 2.149.1: 100 → 60
  // [경계] 59줄은 안 함, 60줄부터 함(2.149.1)
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 59 }).run, false);
  assert.match(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 59 }).why, /59줄/);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 60 }).run, true);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 90 }).run, true, "시험장 #969·#976 같은 90줄 단계");
  assert.match(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 642 }).why, /큰 스텝\(새 코드 642줄/);
  // [빈 값] 줄 수를 모름·숫자 아님·음수 → 0줄로 봄(안 함)
  for (const v of [undefined, null, NaN, -5, "abc"]) assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: v }).run, false, String(v));
  assert.equal(prereviewNeeded({ mode: "implement", shapes: null, addedLines: 150 }).run, true, "모양 정보가 없어도 큰 스텝이면 함");
  // [경계] 아주 큰 값·소수: Number.MAX_VALUE는 함, 59.9는 59줄로 내려 안 함, Infinity는 숫자로 못 믿어 0줄(안 함)
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: Number.MAX_VALUE }).run, true);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 59.9 }).run, false);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 60.5 }).run, true);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: Infinity }).run, false);
  // [순서] 고치기 회차·main 합치기·BLOCKED는 크더라도 안 함
  assert.equal(prereviewNeeded({ mode: "fix", shapes: plain, addedLines: 500 }).run, false);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 500, merging: true }).run, false);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 500, blocked: true }).run, false);
  // [겹침] 동시 실행 모양이 있으면 작은 스텝이어도 예전처럼 함(이유는 모양)
  const conc = shapeSites(lines("src/q.mjs", "chain = chain.then(() => write(x));"));
  assert.match(prereviewNeeded({ mode: "implement", shapes: conc, addedLines: 3 }).why, /어려운 스텝/);
  // addedCodeLines: 앞뒤 문맥 줄(added false)·빈 줄은 빼고, 새 파일 줄(added 없음)은 셈
  assert.equal(addedCodeLines([{ text: "a", added: true }, { text: "b", added: false }, { text: "   ", added: true }, { text: "c" }]), 2);
  assert.equal(addedCodeLines(null), 0);
});

test("2.149.0 gate 명령이 실제 git 작업 폴더에서 새 코드 줄을 세어 큰 스텝을 미리 검수로 보냄(테스트·문서 줄은 안 셈)", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const path = await import("node:path");
  const script = new URL("./prereview.mjs", import.meta.url).pathname;
  const run = (files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prerev-"));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prerev-run-"));
    const g = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString().trim();
    g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
    fs.writeFileSync(path.join(dir, "README.md"), "x\n"); g("add", "."); g("commit", "-qm", "init");
    const start = g("rev-parse", "HEAD");
    for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); }
    fs.writeFileSync(path.join(tmp, "review-base.md"), "검수 지시");
    const out = path.join(tmp, "out.txt");
    execFileSync(process.execPath, [script, "gate"], { cwd: dir, env: { ...process.env, START_SHA: start, MODE: "implement", RUNNER_TEMP: tmp, GITHUB_OUTPUT: out }, stdio: "pipe" });
    return fs.readFileSync(out, "utf8");
  };
  const code = (n) => Array.from({ length: n }, (_, i) => `x_${i} = ${i}`).join("\n") + "\n";
  assert.match(run({ "quant/lab/track/run.py": code(120) }), /^run<<(\w+)\ntrue\n\1$/m);
  assert.match(run({ "quant/lab/track/run.py": code(40) }), /^run<<(\w+)\nfalse\n\1$/m);
  assert.match(run({ "tests/test_run.py": code(300), "docs/LAB.md": code(300), "quant/x.py": code(10) }), /^run<<(\w+)\nfalse\n\1$/m, "테스트·문서 줄은 안 셈");
});

test("2.168.0 테스트만 쓴 큰 스텝(제품 코드 0줄, 테스트 60줄 이상)도 미리 검수 — 퀀트 #634·#658 공개 로그 검사 스텝이 1차 검수 FAIL", async () => {
  const { addedTestLines } = await import("./prereview.mjs");
  const plain = shapeSites(lines("src/text.mjs", "export const squash = (s) => s;"));
  // [경계] 테스트 59줄은 안 함, 60줄부터 함
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 0, testLines: 59 }).run, false);
  const r = prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 0, testLines: 183 });
  assert.equal(r.run, true);
  assert.match(r.why, /테스트만 쓴 큰 스텝\(테스트 183줄/);
  // [겹침] 제품 코드도 바꿨으면 예전처럼 제품 코드 줄만 셈(#639: 코드 33줄 + 테스트 290줄은 1차 통과)
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 33, testLines: 290 }).run, false);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 60, testLines: 0 }).run, true);
  // [빈 값]·[경계] 이상한 값은 0줄
  for (const v of [undefined, null, NaN, -5, "abc", Infinity]) assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 0, testLines: v }).run, false, String(v));
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, addedLines: 0, testLines: Number.MAX_VALUE }).run, true);
  // [순서] 고치기 회차·합치기·BLOCKED는 그대로 안 함
  assert.equal(prereviewNeeded({ mode: "fix", shapes: plain, testLines: 500 }).run, false);
  assert.equal(prereviewNeeded({ mode: "implement", shapes: plain, testLines: 500, merging: true }).run, false);
  // addedTestLines: 빈 줄 빼고 셈, 글자가 아니면 0
  assert.equal(addedTestLines("a\n\n  \nb\nc"), 3);
  assert.equal(addedTestLines(null), 0);
  assert.equal(addedTestLines(42), 0);
});

test("2.168.0 gate 명령(진짜 git): 테스트 파일만 새로 쓴 스텝은 미리 검수, 문서만이면 안 함, 제품 코드 조금+테스트 많이면 예전처럼 안 함", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const path = await import("node:path");
  const script = new URL("./prereview.mjs", import.meta.url).pathname;
  const run = (files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prerev-"));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prerev-run-"));
    const g = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString().trim();
    g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
    fs.writeFileSync(path.join(dir, "README.md"), "x\n"); g("add", "."); g("commit", "-qm", "init");
    const start = g("rev-parse", "HEAD");
    for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); }
    fs.writeFileSync(path.join(tmp, "review-base.md"), "검수 지시");
    const out = path.join(tmp, "out.txt");
    execFileSync(process.execPath, [script, "gate"], { cwd: dir, env: { ...process.env, START_SHA: start, MODE: "implement", RUNNER_TEMP: tmp, GITHUB_OUTPUT: out }, stdio: "pipe" });
    return fs.readFileSync(out, "utf8");
  };
  const body = (n) => Array.from({ length: n }, (_, i) => `test("t${i}", () => {});`).join("\n") + "\n";
  assert.match(run({ "tests/public-log.test.mjs": body(183) }), /^run<<(\w+)\ntrue\n\1$/m, "#634·#658 공개 로그 검사 같은 스텝");
  assert.match(run({ "tests/public-log.test.mjs": body(40) }), /^run<<(\w+)\nfalse\n\1$/m);
  assert.match(run({ "docs/LAB.md": body(300) }), /^run<<(\w+)\nfalse\n\1$/m, "문서만은 안 함");
  assert.match(run({ "tests/test_run.py": body(300), "quant/x.py": body(10) }), /^run<<(\w+)\nfalse\n\1$/m, "제품 코드 조금+테스트 많이는 예전처럼");
});

test("2.182.0 [시간 절약] Claude 미리 검수는 정식 검수와 같은 모델(models.mjs step-review)로 돈다 — 구현 모델(Sonnet)을 쓰지 않음", () => {
  const y = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-claude-work.yml"), "utf8");
  const model = y.indexOf("- name: Model (step-review, 미리 검수, 2.182.0)");
  const ai = y.indexOf("- name: Claude (미리 검수, 2.129.0)");
  assert.ok(model > 0 && model < ai, "모델 고르기가 미리 검수 바로 앞");
  const modelStep = y.slice(model, ai);
  assert.match(modelStep, /models\.mjs" step-review/);
  assert.match(modelStep, /if: steps\.prereview\.outputs\.run == 'true' && steps\.codex_pre\.outputs\.ok != 'true'/, "미리 검수와 같은 조건");
  for (const k of ["ORCH_SONNET", "ORCH_OPUS", "ORCH_FABLE"]) assert.match(modelStep, new RegExp(`${k}: \\$\\{\\{ \\(env\\.ORCH_GATE_${k.slice(5)} \\|\\| vars\\.${k}\\) \\}\\}`), `${k} 스위치를 따름`);
  const aiStep = y.slice(ai, y.indexOf("- name: Token use (step-review, 미리 검수)"));
  assert.match(aiStep, /\$\{\{ steps\.prereview_model\.outputs\.args \|\| steps\.prep\.outputs\.model_args \}\}/, "모델을 못 고르면 예전처럼 구현 모델");
  // 정식 Claude 대체 검수와 같은 역할 이름
  const rv = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-claude-review.yml"), "utf8");
  assert.match(rv, /models\.mjs" step-review/);
  // 미리 검수 지적 고치기는 구현 대화를 이어 가므로 구현 모델 그대로
  const fix = y.slice(y.indexOf("- name: Claude (미리 검수 지적 고치기, 2.129.0)"), y.indexOf("- name: Token use (step-impl, 미리 검수 고치기)"));
  assert.match(fix, /steps\.prep\.outputs\.model_args/);
  assert.doesNotMatch(fix, /prereview_model/);
});

test("2.208.0 [시간] 끊긴 미리 검수: 그때까지 적은 진짜 지적은 살려 고치고, 임시 글만 있으면 예전처럼 결과 없음", () => {
  const ph = { path: ".", body: C.REVIEW_UNFINISHED_BODY };
  const real = { path: "src/q.mjs", line: 3, body: "빈 값이면 NaN" };
  // [정상] 끝난 검수는 그대로
  for (const v of [{ verdict: "PASS", summary: "문제 없음", findings: [] }, { verdict: "FAIL", summary: "s", findings: [real] }]) assert.deepEqual(prereviewResult(v), v);
  // [실패] 끊김: 임시 지적은 빼고 진짜 지적만. 판정 칸이 무엇이든 고치기로 간다
  for (const verdict of ["FAIL", "PASS", undefined]) {
    const r = prereviewResult({ verdict, summary: C.REVIEW_UNFINISHED, findings: [ph, real, { body: "  " }, null] });
    assert.deepEqual(r, { verdict: "FAIL", summary: C.REVIEW_UNFINISHED, findings: [real], unfinished: true });
    assert.match(prereviewFix(r), /빈 값이면 NaN/);
    assert.doesNotMatch(prereviewFix(r), new RegExp(C.REVIEW_UNFINISHED_BODY));
    assert.match(prereviewNote(r), /지적 1개[^\n]*끝나기 전에 멈춰[^\n]*정식 검수가 처음부터 본다/);
  }
  assert.doesNotMatch(prereviewNote({ verdict: "FAIL", summary: "s", findings: [real] }), /멈춰/, "끝난 검수에는 안 붙음");
  // [경계] 임시 글에 빈칸·덧붙임이 있거나 summary가 없어도 임시 지적은 고치라고 보내지 않는다
  for (const summary of [`${C.REVIEW_UNFINISHED} \n`, `${C.REVIEW_UNFINISHED} (지적 1개)`, undefined, "문제 있음"]) {
    assert.equal(prereviewResult({ verdict: "FAIL", summary, findings: [ph] }), null, summary);
    assert.deepEqual(prereviewResult({ verdict: "FAIL", summary, findings: [ph, real] })?.findings, [real], summary);
  }
  for (const body of [`${C.REVIEW_UNFINISHED_BODY}.`, ` ${C.REVIEW_UNFINISHED_BODY} (지적 1개)`]) assert.equal(prereviewResult({ verdict: "FAIL", summary: C.REVIEW_UNFINISHED, findings: [{ path: ".", body }] }), null, body);
  // 끊긴 것으로 보는 두 길(덧붙은 임시 summary, 끝난 듯한 summary에 남은 임시 지적) 모두 PASS라고 적혀 있어도 진짜 지적을 버리지 않는다
  const kept = { verdict: "FAIL", summary: C.REVIEW_UNFINISHED, findings: [real], unfinished: true };
  assert.deepEqual(prereviewResult({ verdict: "PASS", summary: `${C.REVIEW_UNFINISHED} (지적 1개)`, findings: [real] }), kept);
  assert.deepEqual(prereviewResult({ verdict: "PASS", summary: "문제 없음", findings: [ph, real] }), kept);
  // [잘못된 값] 끝난 검수인데 지적 칸·지적 모양이 틀림 → 읽을 수 있는 지적만, 하나도 없으면 결과 없음
  assert.deepEqual(prereviewResult({ verdict: "FAIL", summary: "s", findings: [null, "x", { path: "a" }, real] }), { verdict: "FAIL", summary: "s", findings: [real] });
  for (const findings of ["x", { a: 1 }, null, [], [null], [{ body: " " }]]) assert.equal(prereviewResult({ verdict: "FAIL", summary: "s", findings }), null, JSON.stringify(findings));
  assert.deepEqual(prereviewResult({ verdict: "PASS", summary: "s", findings: "x" }), { verdict: "PASS", summary: "s", findings: [] });
  // [없음·잘못된 값] 살릴 지적이 없음 → 결과 없음
  for (const bad of [null, undefined, [], "x", 3, { summary: C.REVIEW_UNFINISHED }, { summary: C.REVIEW_UNFINISHED, findings: "x" }, { summary: C.REVIEW_UNFINISHED, findings: [] }, { summary: C.REVIEW_UNFINISHED, findings: [ph, { body: ` ${C.REVIEW_UNFINISHED_BODY}\n` }] }]) assert.equal(prereviewResult(bad), null, JSON.stringify(bad));
  // 정식 검수 지시가 쓰라고 하는 임시 판정이 바로 이 모양이다(글이 갈라지면 임시 지적을 진짜로 고치게 됨)
  const shown = C.reviewPrompt({ goal: "g", steps: [{ id: 1, title: "t", task: "a", done_when: ["b"], stop_if: [] }] }, 1, "abc", { reviewer: "claude" }).match(/`(\{"verdict":"FAIL","summary":[^`]*\})`/);
  assert.equal(prereviewResult(JSON.parse(shown[1])), null);
});

test("2.208.0 [경로] fix 명령(진짜 git): 끊긴 검수가 적어 둔 지적이 고치기 지시와 SUMMARY 글로 간다", () => {
  const { d, start } = repo();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pre-cut-"));
  const env = { RUNNER_TEMP: tmp, START_SHA: start, MODE: "implement" };
  fs.writeFileSync(path.join(tmp, "review-base.md"), "검수 지시");
  fs.writeFileSync(path.join(d, "src/q.mjs"), "let chain = Promise.resolve();\nexport function save(v) {\n  chain = chain.then(() => write(v));\n  return chain;\n}\n");
  assert.match(cli(d, "gate", env).o.prompt, /명령 하나는 3분에 끊긴다/);
  fs.mkdirSync(path.join(d, ".orch"), { recursive: true });
  fs.writeFileSync(path.join(d, PREREVIEW_FILE), JSON.stringify({ verdict: "FAIL", summary: C.REVIEW_UNFINISHED, findings: [{ path: ".", body: C.REVIEW_UNFINISHED_BODY }, { path: "src/q.mjs", line: 3, body: "실패한 쓰기 뒤 사슬이 끊김" }] }));
  const f = cli(d, "fix", env);
  assert.equal(f.o.retry, "true");
  assert.match(f.o.prompt, /1\. `src\/q\.mjs:3` — 실패한 쓰기 뒤 사슬이 끊김/);
  assert.match(fs.readFileSync(path.join(tmp, "prereview-note.md"), "utf8"), /지적 1개[^\n]*끝나기 전에 멈춰/);
  // [잘못된 값] 지적 칸이 목록이 아니어도 fix가 죽지 않고(구현 기록을 되돌리는 일까지 끝냄) 결과 없음으로
  const impl = JSON.stringify([{ type: "result", impl: true }]), main = path.join(tmp, "claude-execution-output.json");
  fs.writeFileSync(main, impl);
  cli(d, "gate", env);
  fs.writeFileSync(main, "[]");
  fs.writeFileSync(path.join(d, PREREVIEW_FILE), JSON.stringify({ verdict: "FAIL", summary: "끝", findings: "x" }));
  assert.equal(cli(d, "fix", env).o.retry, "false");
  assert.match(fs.readFileSync(path.join(tmp, "prereview-note.md"), "utf8"), /결과 없음/);
  assert.equal(fs.readFileSync(main, "utf8"), impl);
});

test("2.208.0 [시간] 미리 검수의 명령 제한은 단계 제한보다 훨씬 짧고, 지시에 적은 숫자와 워크플로 값이 같으며, 도구 시간을 따로 잰다", () => {
  const y = fs.readFileSync(path.join(HERE, "../../.github/workflows/engine-claude-work.yml"), "utf8");
  const step = (name) => { const i = y.indexOf(`      - name: ${name}`); assert.ok(i > 0, name); const j = y.indexOf("\n      - name:", i + 1); return y.slice(i, j < 0 ? undefined : j); };
  const s = step("Claude (미리 검수, 2.129.0)");
  const num = (re) => Number(s.match(re)[1]);
  const def = num(/BASH_DEFAULT_TIMEOUT_MS: '(\d+)'/), max = num(/BASH_MAX_TIMEOUT_MS: '(\d+)'/), limit = num(/timeout-minutes: (\d+)/) * 60_000;
  assert.ok(def <= max && max * 3 <= limit, `명령 하나(${max})가 검수(${limit})의 3분의 1을 넘지 않음`);
  assert.match(s, /CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1'/, "없으면 제한을 넘긴 명령이 뒤에서 계속 돌고 AI가 기다린다(시험장 #1430)");
  assert.match(PREREVIEW_TIME_RULE, new RegExp(`이 검수는 ${limit / 60_000}분에 끊기고, 명령 하나는 ${def / 60_000}분에 끊긴다`));
  // 시간 지시는 Claude 미리 검수에만(Codex는 결과를 엔진이 받아 적어 중간 저장이 없음), 정식 검수 지시에도 없음
  assert.doesNotMatch(prereviewPrompt("x", "abc"), /명령 하나는/);
  assert.match(prereviewPrompt("x", "abc", { timed: true }), /명령 하나는/);
  // 재기 설정은 검수 앞, 합계는 검수 뒤. 두 단계 모두 같은 기록 파일을 쓰고 실패해도 멈추지 않음
  const on = step("Tool timing hooks (미리 검수"), rep = step("Tool time (미리 검수");
  assert.match(on, /ORCH_TOOL_TIME_LOG: \$\{\{ runner\.temp \}\}\/orch-tool-times-prereview\.jsonl/);
  assert.match(on, /settings "\$RUNNER_TEMP\/orch-prereview-settings\.json" \|\| echo '\{\}' > "\$RUNNER_TEMP\/orch-prereview-settings\.json"/);
  assert.match(rep, /report "\$RUNNER_TEMP\/orch-tool-times-prereview\.jsonl" "미리 검수" "\$PRE_OUTCOME"/);
  assert.match(rep, /PRE_OUTCOME: \$\{\{ steps\.prereview_ai\.outcome \}\}/, "끊겼는지는 그 단계의 결과로 안다");
  for (const b of [on, rep]) assert.match(b, /continue-on-error: true/);
  assert.match(rep, /if: always\(\) && steps\.prereview\.outputs\.run == 'true'/, "12분에 끊겨도 합계를 남김");
  assert.ok(y.indexOf(on) < y.indexOf(s) && y.indexOf(s) < y.indexOf(rep));
});
