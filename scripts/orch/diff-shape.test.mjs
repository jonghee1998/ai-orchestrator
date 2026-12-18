// 붙은 줄 찾기·되돌리기 (엔진 2.102.0) 재발 방지 테스트.
// 퀀트 #543: 문장을 지우다 줄바꿈까지 지워 '    - 반영됨(run #200)' 목록 줄이 앞 줄 끝에 붙어 Codex 검수 FAIL(고치기 1회 약 7분).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findLineJoins, splitJoins, checkWorktree, standaloneLine, FIX_RE } from "./diff-shape.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const patchOf = (file, hunks) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${hunks}\n`;

// 퀀트 #543과 같은 모양(줄 줄임).
const BEFORE = [
  "## 다음 할 일",
  "4. PM PR(보호 경로): 같은 PR에서 codex-login.yml 문제 정리. 로드맵 0.7·0.8·0.9는 근거가 있는 것만 완료.",
  "    - 반영됨(run #200): 로드맵 0단계 요약에 0.18 보안 검증 추가.",
  "    - 반영됨(run #489): 0.5 note를 고침.",
].join("\n");
const AFTER_BAD = [
  "## 다음 할 일",
  "4. PM PR(보호 경로): 같은 PR에서 codex-login.yml 문제 정리.    - 반영됨(run #200): 로드맵 0단계 요약에 0.18 보안 검증 추가.",
  "    - 반영됨(run #489): 0.5 note를 고침.",
].join("\n");
const AFTER_GOOD = [
  "## 다음 할 일",
  "4. PM PR(보호 경로): 같은 PR에서 codex-login.yml 문제 정리.",
  "    - 반영됨(run #200): 로드맵 0단계 요약에 0.18 보안 검증 추가.",
  "    - 반영됨(run #489): 0.5 note를 고침.",
].join("\n");
const QUANT_543 = patchOf("docs/PM_HANDOFF.md", [
  "@@ -2,2 +2 @@ ## 다음 할 일",
  "-4. PM PR(보호 경로): 같은 PR에서 codex-login.yml 문제 정리. 로드맵 0.7·0.8·0.9는 근거가 있는 것만 완료.",
  "-    - 반영됨(run #200): 로드맵 0단계 요약에 0.18 보안 검증 추가.",
  "+4. PM PR(보호 경로): 같은 PR에서 codex-login.yml 문제 정리.    - 반영됨(run #200): 로드맵 0단계 요약에 0.18 보안 검증 추가.",
].join("\n"));

test("퀀트 #543 모양: 지운 목록 줄이 앞 줄 끝에 붙은 것을 찾고, 원래 두 줄로 되돌린다", () => {
  const js = findLineJoins(QUANT_543);
  assert.equal(js.length, 1);
  assert.equal(js[0].file, "docs/PM_HANDOFF.md");
  assert.equal(js[0].newLine, 2);
  assert.equal(js[0].tail, "    - 반영됨(run #200): 로드맵 0단계 요약에 0.18 보안 검증 추가.");
  const r = splitJoins(AFTER_BAD, js);
  assert.equal(r.fixed, 1);
  assert.equal(r.text, AFTER_GOOD);
});

test("코드 파일도: 들여쓴 줄이 앞 줄 끝에 붙은 것을 찾는다 (퀀트 lib/labRounds.ts, run #504)", () => {
  const p = patchOf("lib/labRounds.ts", [
    "@@ -31,2 +31,2 @@ export const ROUNDS: Round[] = [",
    "-    round: 26, doc: '18차', planIssue: 341, judgeIssue: 343,",
    "-    conclusion: '후보 없음. 잴 칸 0',",
    "+    round: 27, doc: '19차', planIssue: 348, judgeIssue: 0,",
    "+    round: 26, doc: '18차', planIssue: 341, judgeIssue: 343,    conclusion: '후보 없음. 잴 칸 0',",
  ].join("\n"));
  const js = findLineJoins(p);
  assert.equal(js.length, 1);
  assert.equal(js[0].newLine, 32);
  assert.equal(js[0].head.trimEnd(), "    round: 26, doc: '18차', planIssue: 341, judgeIssue: 343,");
});

test("일부러 한 문단으로 합친 글, 들여쓰기만 바뀐 줄, 옮긴 줄, 짧은 줄은 세지 않는다", () => {
  // 문단 합치기: 붙은 쪽이 들여쓴 줄도 목록·제목도 아님
  assert.deepEqual(findLineJoins(patchOf("README.md", [
    "@@ -1,2 +1 @@",
    "-첫 문장은 여기서 끝나고",
    "-둘째 문장이 다음 줄에 이어집니다.",
    "+첫 문장은 여기서 끝나고 둘째 문장이 다음 줄에 이어집니다.",
  ].join("\n"))), []);
  // 들여쓰기만 바뀜
  assert.deepEqual(findLineJoins(patchOf("a.md", "@@ -1 +1 @@\n-  - 목록 항목 하나입니다\n+    - 목록 항목 하나입니다")), []);
  // 옮긴 줄: 지운 줄이 새 줄로 그대로 따로 남아 있음
  assert.deepEqual(findLineJoins(patchOf("a.md", [
    "@@ -1,2 +1,2 @@",
    "-앞 문장.",
    "-    - 반영됨: 첫 항목입니다",
    "+앞 문장.    - 반영됨: 첫 항목입니다",
    "+    - 반영됨: 첫 항목입니다",
  ].join("\n"))), []);
  // 짧은 줄은 우연히 같을 수 있음
  assert.equal(standaloneLine("  - a"), false);
  assert.equal(standaloneLine("    - 반영됨(run #200)"), true);
  assert.equal(standaloneLine("## 제목입니다 여기"), true);
  assert.equal(standaloneLine("그냥 평범한 문장입니다"), false);
});

test("한 줄 앞에 글자를 붙인 정상 수정은 쪼개지 않는다: 제목 단계 바꾸기, 주석 처리 (검수 지적 2.102.0)", () => {
  // '## 제목' → '### 제목': 붙인 앞부분 '#'은 원래 따로 있던 줄이 아님
  assert.deepEqual(findLineJoins(patchOf("docs/a.md", "@@ -3 +3 @@\n-## 지금 있는 제목입니다\n+### 지금 있는 제목입니다")), []);
  // 주석 처리: 쪼개면 '//' 다음 줄에 runTask();가 다시 살아남 — 절대 안 됨
  assert.deepEqual(findLineJoins(patchOf("src/a.ts", "@@ -9 +9 @@\n-    runTask(options);\n+//    runTask(options);")), []);
  // 긴 주석 앞부분이라도 그 글이 원래 따로 있던 줄이 아니면 안 쪼갬
  assert.deepEqual(findLineJoins(patchOf("src/a.py", [
    "@@ -9,2 +9,2 @@",
    "-    run_task(options)",
    "-    log_done()",
    "+# 잠시 끔(이슈 12 확인 전까지):    run_task(options)",
    "+    log_done()",
  ].join("\n"))), []);
  // 여러 줄을 한꺼번에 주석 처리해도 안 쪼갬
  assert.deepEqual(findLineJoins(patchOf("src/a.ts", [
    "@@ -9,2 +9,2 @@",
    "-    runTask(options);",
    "-    logDone(result);",
    "+//    runTask(options);",
    "+//    logDone(result);",
  ].join("\n"))), []);
});

test("코드 파일은 찾아서 알리기만 하고 고치지 않는다: 여러 줄 글자 안 줄바꿈을 일부러 지웠을 수 있음 (검수 지적 2.102.0)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diffshape-code-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  const before = "export const message = `Hello there\n    world and friends!`;\n";
  const after = "export const message = `Hello there    world and friends!`;\n";
  fs.writeFileSync(path.join(dir, "msg.ts"), before);
  git("add", "-A"); git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  fs.writeFileSync(path.join(dir, "msg.ts"), after);
  const r = checkWorktree(base, { fix: true, cwd: dir });
  assert.equal(r.found.length, 1, "찾기는 한다(검수가 볼 수 있게 SUMMARY에 적힘)");
  assert.deepEqual(r.fixed, []);
  assert.equal(r.left.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, "msg.ts"), "utf8"), after, "코드 파일은 그대로");
  assert.ok(FIX_RE.test("docs/PM_HANDOFF.md") && FIX_RE.test("README.txt") && !FIX_RE.test("lib/labRounds.ts") && !FIX_RE.test("a.py"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("되돌릴 줄 글이 지금 파일과 다르면 손대지 않고 못 되돌린 것으로 남긴다", () => {
  const js = findLineJoins(QUANT_543);
  const r = splitJoins(AFTER_GOOD, js);
  assert.equal(r.fixed, 0);
  assert.equal(r.missed.length, 1);
  assert.equal(r.text, AFTER_GOOD);
});

test("실제 git: 작업 폴더의 붙은 줄을 찾고(--fix 없이 종료 1) --fix로 되돌린다(종료 0)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diffshape-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  fs.mkdirSync(path.join(dir, "docs"));
  fs.writeFileSync(path.join(dir, "docs/PM_HANDOFF.md"), `${BEFORE}\n`);
  git("add", "-A"); git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  // 구현 AI가 커밋까지 한 경우와 안 한 경우 둘 다 봄: 여기서는 커밋함
  fs.writeFileSync(path.join(dir, "docs/PM_HANDOFF.md"), `${AFTER_BAD}\n`);
  git("commit", "-qam", "impl");
  const cli = path.join(HERE, "diff-shape.mjs");
  const check = spawnSync("node", [cli, base], { cwd: dir, encoding: "utf8" });
  assert.equal(check.status, 1, check.stdout + check.stderr);
  assert.match(check.stdout, /docs\/PM_HANDOFF\.md:2/);
  assert.equal(fs.readFileSync(path.join(dir, "docs/PM_HANDOFF.md"), "utf8"), `${AFTER_BAD}\n`);   // 확인만이면 안 바꿈
  const r = checkWorktree(base, { fix: true, cwd: dir });
  assert.deepEqual(r.fixed, [{ file: "docs/PM_HANDOFF.md", count: 1 }]);
  assert.equal(r.left.length, 0);
  assert.equal(fs.readFileSync(path.join(dir, "docs/PM_HANDOFF.md"), "utf8"), `${AFTER_GOOD}\n`);
  const again = spawnSync("node", [cli, base], { cwd: dir, encoding: "utf8" });
  assert.equal(again.status, 0, again.stdout);
  assert.match(again.stdout, /붙은 줄 없음/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("엔진 커밋 단계가 커밋 전에 붙은 줄을 되돌리고 SUMMARY에 적는다(병합 해결은 빼고)", () => {
  const src = fs.readFileSync(path.join(HERE, "main.mjs"), "utf8");
  const body = src.slice(src.indexOf("async function commitAndPush()"), src.indexOf("async function resolveCodexThreads"));
  const call = body.indexOf("checkLineJoins(startSha, { fix: true })");
  assert.ok(call > 0, "commitAndPush가 checkLineJoins(fix)를 부름");
  assert.ok(call < body.indexOf('git("add", "-A")'), "git add 전에 되돌림");
  assert.ok(call < body.indexOf('setOutput("summary"'), "SUMMARY 출력 전에 기록");
  assert.match(body.slice(0, call), /!merging0/, "충돌 해결(병합)은 건드리지 않음");
});
