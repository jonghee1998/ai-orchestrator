#!/usr/bin/env node
// 2.129.0 미리 검수(사람 결정 2026-12-19 결정 5): 동시 실행 상태(줄 세우기·진행 중 표시)나 '다 끝나기를 기다린 뒤 이어서 하는 일'
// 코드를 새로 쓴 어려운 스텝만, 스텝 PR을 열기 전에 다른 Claude 세션이 한 번 검수하고, 지적이 있으면 같은 작업 안에서 구현 대화를
// 이어서 고친다. 정식 검수(Codex·Claude 대체)는 그대로 있다.
// 왜: 1차 검수 FAIL이 남는 곳은 거의 이 모양이었다(허브 #668·#670 재현 1~6차: 경우 표 규칙을 계속 늘려도 '세 호출 조합'·'한 박자'
// 같은 새 구멍이 나옴). 정식 검수 FAIL 한 번 = 검수 1~2분 + 고치기 2~3분 + CI 1~4분 + 재검수 1~2분. 미리 검수는 2~4분.
// 재발 방지: prereview.test.mjs, cli-paths.test(워크플로가 부르는 명령), flow.test(SUMMARY에 미리 검수 결과가 붙음).
//
//   node prereview.mjs gate  (env START_SHA, MODE, RUNNER_TEMP) → GITHUB_OUTPUT run=true|false, prompt=…, why=…
//   node prereview.mjs fix   → GITHUB_OUTPUT retry=true|false, prompt=…, resume_args=…  (구현 실행 기록을 되돌려 놓음)
//   node prereview.mjs join  → 구현 실행 기록 + 고치기 실행 기록을 이어 붙임
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { collect, shapeSites, resumeArgs, joinTranscripts } from "./case-check.mjs";
import { outputWriter } from "./gh-output.mjs";
import { REVIEW_UNFINISHED, REVIEW_UNFINISHED_BODY } from "./core.mjs";
import { gatherPre, PRE_FILE } from "./gather.mjs";   // 2.261.0 모아서 한 번

export const PREREVIEW_FILE = ".orch/PREREVIEW.json";
export const NOTE_FILE = "prereview-note.md";   // RUNNER_TEMP 안. commitAndPush가 SUMMARY 끝에 붙인다.

/**
 * 2.149.0: 코드가 큰 스텝도 미리 검수한다(사용자 12-22 "1번 미리 검수"). 퀀트 #627(실험실 새 기준 테스트 14개 등록, 5단계)은
 * 동시 실행 모양이 없어 미리 검수가 한 번도 안 돌았고 5단계 모두 1차 정식 검수에서 진짜 버그로 되돌아갔다(테스트끼리 이름·키 어긋남,
 * 공개 전 자료 사용 등). 되돌아간 단계마다 고치기·CI·재검수로 20분 넘게(4단계 중 118분) 들었다. 정식 검수 FAIL 한 번보다
 * 같은 작업 안의 미리 검수(2~6분)가 싸다. 작은 기능(작은 스텝, 기준 2의 5분 목표)은 그대로 건너뛴다.
 * 새로 쓴 코드 줄(문서·테스트·.orch 빼고, 추가된 줄만) 수로 판단한다.
 */
// 2.149.1: 100 → 60. 시험장 같은 계획(영업일 계산기, 새 코드 90줄)을 바꾸기 전·후로 돌렸더니 두 번 다 미리 검수 없이
// 1차 정식 검수에서 같은 버그(-0 반환)로 되돌아갔다(#969 8분50초, #976 8분30초). 작은 기능(10~30줄)은 계속 건너뛴다.
export const BIG_STEP_LINES = 60;

/** 미리 검수를 할 스텝인지: 처음 구현(고치기 회차 아님)이고 새로 쓴 줄에 동시 실행·대기 뒤 모양이 있거나(2.129.0) 새로 쓴 코드가 BIG_STEP_LINES줄 이상일 때(2.149.0). */
/**
 * 2.168.0: 제품 코드는 안 바꾸고 테스트 파일만 새로 쓴 스텝(검사 도구·린트 테스트처럼 테스트가 곧 결과물)도 테스트 줄로 크기를 잰다.
 * 계기: 퀀트 12-22 새 코드 0줄로 미리 검수를 건너뛴 스텝 4개 중 3개가 1차 정식 검수 FAIL(#634 2단계 tests/public-log.test.mjs
 * +183·+173 두 번, #658 2단계 같은 파일). 테스트와 함께 제품 코드도 바꾼 스텝은 예전처럼 제품 코드 줄만 센다(#639 33줄+테스트 290줄은 1차 통과).
 */
const finiteLines = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
export function prereviewNeeded({ mode, shapes, blocked = false, merging = false, addedLines = 0, testLines = 0, group = null } = {}) {
  if (mode !== "implement" || blocked || merging) return { run: false, why: "처음 구현이 아님" };
  const a = shapes?.async?.length ?? 0, g = shapes?.gap?.length ?? 0;
  const n = finiteLines(addedLines), t = finiteLines(testLines);
  if (!a && !g) {
    if (n >= BIG_STEP_LINES) return { run: true, why: `큰 스텝(새 코드 ${n}줄 ≥ ${BIG_STEP_LINES}) — PR 열기 전에 미리 검수` };
    // 2.261.0: 모은 스텝을 함께 볼 때는 다른 스텝의 제품 코드가 섞여 0줄이 아닐 수 있어 테스트 줄을 따로 본다 — 혼자였다면 봤을 스텝이 빠지지 않게
    if (group && t >= BIG_STEP_LINES) return { run: true, why: `모은 스텝에 새 테스트 ${t}줄(≥ ${BIG_STEP_LINES}) — PR 열기 전에 미리 검수` };
    if (n === 0 && t >= BIG_STEP_LINES) return { run: true, why: `테스트만 쓴 큰 스텝(테스트 ${t}줄 ≥ ${BIG_STEP_LINES}, 제품 코드 0줄 — 테스트가 결과물) — PR 열기 전에 미리 검수` };
    return { run: false, why: `동시 실행·대기 뒤 모양 없음, 새 코드 ${n}줄(< ${BIG_STEP_LINES}) — 미리 검수 안 함` };
  }
  const where = [...(shapes.async ?? []), ...(shapes.gap ?? [])].slice(0, 2).map((s) => `${s.file}:${s.line}`).join(", ");
  return { run: true, why: `어려운 스텝(동시 실행 ${a}곳·대기 뒤 ${g}곳: ${where}) — PR 열기 전에 미리 검수` };
}

/**
 * 2.261.0: 커밋하면 이 작업이 더하는 줄 수 — PR을 열 때 GitHub이 세는 것(additions)과 같게, 진짜로 커밋할 모양을 임시 색인에 담아 git이 센다(옮긴 파일은 고친 줄만, 바이너리는 0).
 * 못 세거나 파일이 300개를 채우면 null: PR을 열 때도 GitHub이 목록을 300개에서 잘라 모름으로 본다(main.mjs addedLines). 모르면 모으지 않는다.
 */
export function workLines(startSha, changed) {
  if (!changed.length) return 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-lines-")), env = { ...process.env, GIT_INDEX_FILE: path.join(dir, "index"), GIT_LITERAL_PATHSPECS: "1" };
  const git = (input, ...a) => execFileSync("git", a, { encoding: "utf8", env, input, stdio: "pipe", maxBuffer: 1 << 28 });
  try {
    git("", "read-tree", startSha); git(changed.join("\0"), "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul");
    // -z --numstat: `더함\t뺌\t이름\0`, 옮긴 것은 `더함\t뺌\t\0옛 이름\0새 이름\0`
    const out = git("", "diff", "--cached", "-M", "--numstat", "-z", startSha).split("\0"); let sum = 0, files = 0;
    for (let i = 0; i < out.length && out[i]; i++, files++) { const [a, , name] = out[i].split("\t"); sum += Number(a) || 0; if (!name) i += 2; }
    return files < 300 ? sum : null;
  } catch { return null; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** 2.168.0: collect().added(테스트 파일에 새로 쓴 글) 중 빈 줄이 아닌 줄 수. */
export function addedTestLines(added) {
  return typeof added === "string" ? added.split("\n").filter((l) => l.trim()).length : 0;
}

/** 2.149.0: collect().codeLines 중 새로 쓴(추가된) 줄 수. 앞뒤 문맥 줄(added false)은 빼고, 빈 줄도 뺀다. 새 파일은 통째로 추가로 셈. */
export function addedCodeLines(lines) {
  return (Array.isArray(lines) ? lines : []).filter((l) => l && l.added !== false && String(l.text ?? "").trim()).length;
}

/**
 * 2.208.0: Claude 미리 검수의 시간 지시. 퀀트 12-22~23 미리 검수 25번 중 6번이 10분을 넘겼고(보통 2~4분), 그중 3번은 12분 제한에 끊겼다(2번은 결과가
 * 하나도 안 남음). 쓴 글의 양은 짧게 끝난 검수와 비슷했다 — 나머지는 명령이 도는 시간이었다.
 * 명령 하나의 제한은 워크플로(BASH_DEFAULT_TIMEOUT_MS)가 지키고, 여기서는 잘게 돌리고 찾은 것을 바로 적게 한다.
 */
export const PREREVIEW_TIME_RULE = [
  "- 시간(2.208.0): 이 검수는 12분에 끊기고, 명령 하나는 3분에 끊긴다. 테스트는 파일 하나나 테스트 이름(`-k`, `--test-name-pattern`)으로 좁혀 돌리고, 여러 번 돌릴 일을 한 명령에 몰아넣지 않는다. 끊긴 명령은 같은 모양으로 다시 돌리지 말고 더 좁힌다.",
  `- 확인한 지적은 찾는 대로 \`${PREREVIEW_FILE}\`의 findings에 더해 다시 쓴다(끝나기 전까지 summary는 \`${REVIEW_UNFINISHED}\` 그대로). 끊겨도 그때까지 적은 지적은 고친다. 장치 줄여 보기는 다른 확인을 마친 뒤 중요한 장치부터 하나씩 한다.`,
].join("\n");

/**
 * 2.208.0: 판정 파일 → 쓸 결과. 글이 있는 진짜 지적만 남긴다(임시 판정의 글은 언제나 뺀다).
 * 끝나지 않은 검수(summary가 임시 글로 시작하거나 임시 지적이 남음)는 그때까지 적은 지적만 살려 고치기로 보낸다.
 * 살릴 것이 없거나 판정을 읽을 수 없으면 null — '결과 없음'으로 두고 정식 검수가 처음부터 본다.
 */
export function prereviewResult(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const all = (Array.isArray(parsed.findings) ? parsed.findings : []).filter((x) => x && typeof x === "object" && String(x.body ?? "").trim());
  const findings = all.filter((x) => !String(x.body).trim().startsWith(REVIEW_UNFINISHED_BODY));   // 마침표·덧붙임이 있어도 임시 글
  const cut = String(parsed.summary ?? "").trim().startsWith(REVIEW_UNFINISHED) || findings.length < all.length;
  if (cut) return findings.length ? { verdict: "FAIL", summary: REVIEW_UNFINISHED, findings, unfinished: true } : null;
  if (parsed.verdict === "PASS" || (parsed.verdict === "FAIL" && findings.length)) return { ...parsed, findings };
  return null;
}

/**
 * 정식 검수 지시(core.reviewPrompt)를 미리 검수용으로 바꾼다: 아직 커밋 전이라 변경 범위가 작업 폴더이고,
 * 커밋 메시지·SUMMARY·엔진 자동 절이 없으며, 결과 파일이 다르다.
 */
export function prereviewPrompt(reviewText, startSha, { timed = false, group = null } = {}) {
  const body = String(reviewText ?? "")
    .replace(/`git diff [^`]*\.\.\.HEAD`/g, `\`git diff ${startSha}\`(커밋 안 한 변경 포함)와 \`git status --short\`(새 파일)`)
    .replaceAll(".orch/REVIEW.json", PREREVIEW_FILE);
  return [
    "## 미리 검수 (엔진 2.129.0)",
    "구현 AI가 막 끝낸 작업을, 스텝 PR을 열기 전에 미리 검수한다. 정식 검수는 PR을 연 뒤 따로 한다. 지적은 같은 작업 안에서 구현 AI가 바로 고친다.",
    "- 아직 커밋 전이다. 커밋 메시지·`.orch/SUMMARY.md`·'경우 표 검사 (엔진 자동)'·'도구 규칙 위반' 절이 없거나 덜 써졌어도 FAIL 사유가 아니다. 보고 형식·도구 사용은 보지 않는다.",
    "- 경우 표는 `.orch/CASES.md`에 있다. 코드의 버그와 빠진 경우(특히 같은 일을 동시에 여러 번, 앞 일이 시작 전·진행 중·성공·실패인 때 들어오는 호출, 기다림이 끝난 뒤 다음 일 전 틈, 취소 뒤 정리 전 한 박자)만 찾는다.",
    "- 찾은 반례는 실제로 돌려 확인하고(node -e·작은 테스트), 확인한 것만 findings에 적는다. 확인 못 한 의심은 summary 끝 '참고:'로.",
    `- 완료 기준 짝 맞추기(2.135.0): 표에서 '(완료 N)'을 붙인 줄마다 아래 완료 기준의 ${group ? `\`[스텝 ${group.at(-1)}]\`이 붙은 것만 위에서부터 센 N번째 글과 대조한다(표는 스텝 ${group.at(-1)}의 것이라 번호도 그 스텝 것만 센다. 아래 목록의 번호가 아니다)` : "N번 글과 대조한다"}. 그 줄의 경우가 기준이 말하는 바로 그 상황인지(예: '첫 읽기'와 '다시 읽기', 라우트와 모듈 함수), 적은 테스트가 그 상황을 실제로 만들고 기준이 말한 결과를 단언하는지 테스트 코드를 열어 본다. 짝이 틀렸거나 테스트가 다른 상황을 보면 findings에 적는다(시험장 #800: '첫 허브 읽기 시간 초과' 기준에 '다시 읽기 시간 초과' 테스트를 붙여 정식 검수 FAIL).`,
    "- 장치 줄여 보기(2.140.0): 스텝 지시가 요구하거나 코드가 넣은 반복·다시 확인·두 번 막기 장치마다 `.orch/` 아래 복사본에서 그 장치를 한 번만 하게(반복을 빼거나 확인 하나를 빼서) 줄이고 테스트를 돌린다. 줄여도 테스트가 모두 통과하면 그 장치를 지키는 테스트가 없는 것이니 findings에 적는다(어떤 순서의 테스트가 필요한지 함께). 시험장 #847: 대기 반복을 한 번 대기로 줄여도 43개가 통과했는데 미리 검수가 놓치고 정식 검수가 FAIL.",
    "- 코드는 고치지 않는다. 실험용 파일은 `.orch/` 아래에만 만든다 — 그 밖에서 바뀐 파일은 검수가 끝나면 엔진이 되돌린다.",
    ...(timed ? [PREREVIEW_TIME_RULE] : []),
    body,
  ].join("\n\n");
}

/**
 * 2.137.0 Codex 미리 검수 2차: 1차 지적을 고친 뒤 같은 Codex가 한 번 더 본다 — 1차 지적이 정말 고쳐졌는지 먼저, 그다음 고치며 생긴 새 구멍.
 * 시험장 재현 13차(#822): Codex 미리 검수 1차 지적을 고친 뒤 정식 Codex 검수에서 새 반례 2개로 FAIL(한 번 돌아오면 고치기·CI·재검수 8~10분).
 */
export function recheckPrompt(basePrompt, prev) {
  const f = (prev?.findings ?? []).slice(0, 10);
  return [
    String(basePrompt ?? ""),
    "## 미리 검수 2차 (엔진 2.137.0)",
    "방금 1차 미리 검수 지적을 구현 AI가 같은 작업 안에서 고쳤다. 먼저 아래 지적이 하나씩 실제로 고쳐졌는지(테스트로) 확인하고, 그다음 고치며 새로 생긴 구멍과 1차가 놓친 반례를 찾는다. 고쳐지지 않은 지적은 다시 findings에 적는다.",
    f.length ? f.map((x, i) => `${i + 1}. \`${x.path ?? "."}${x.line ? `:${x.line}` : ""}\` — ${String(x.body ?? "").replace(/\s+/g, " ").slice(0, 400)}`).join("\n") : "(1차 지적 없음)",
  ].join("\n\n");
}

/** 미리 검수 결과 → 고치기 지시. FAIL이고 지적이 있을 때만. */
export function prereviewFix(parsed, { group = null } = {}) {
  const f = parsed?.verdict === "FAIL" ? (parsed.findings ?? []).filter((x) => x && String(x.body ?? "").trim()) : [];
  if (!f.length) return null;
  const list = f.slice(0, 10).map((x, i) => `${i + 1}. \`${x.path ?? "."}${x.line ? `:${x.line}` : ""}\` — ${String(x.body).trim().slice(0, 1200)}`);
  return [
    "## 미리 검수 지적 (엔진 2.129.0)",
    "PR을 열기 전에 다른 AI가 방금 작업을 미리 검수했고 아래 지적을 냈다. 같은 작업 안에서 이어서 고친다.",
    ...(group ? [`이 검수는 먼저 만들어 둔 스텝까지 스텝 ${group.join("·")}을 함께 봤다(엔진 2.261.0). 앞 스텝의 코드에 있는 지적도 여기서 고친다 — 이때만 이 스텝의 범위보다 지적이 먼저다.`] : []),
    ...list,
    "- 지적마다 먼저 반례를 테스트로 만들어 실패를 확인한 뒤 고친다. 그 경우를 `.orch/CASES.md`의 알맞은 묶음에 한 줄로 더하고, 지키는 테스트 이름을 적는다.",
    "- 지적이 틀렸다고 판단하면 코드를 바꾸지 말고 `.orch/SUMMARY.md` 끝에 '미리 검수 지적 N: 안 고침 — 이유'로 적는다.",
    "- 고친 뒤 관련 테스트를 다시 돌려 통과를 확인하고, `.orch/SUMMARY.md`의 '완료 기준 확인'을 맞게 고친다.",
  ].join("\n\n");
}

/** SUMMARY 끝에 붙일 엔진 글(정식 검수자가 본다). */
export function prereviewNote(parsed, { ran = true, reviewer = "claude", round = 1, group = null } = {}) {
  if (!ran) return "";
  const head = `### 미리 검수${round > 1 ? ` ${round}차` : ""} (엔진 자동, 2.129.0 · ${reviewer === "codex" ? "Codex" : "Claude"})${group ? `\n- 스텝 ${group.join("·")}을 함께 봄` : ""}`;
  if (!parsed) return `${head}\n- 결과 없음(검수가 끝나지 않음) — 정식 검수가 처음부터 본다.`;
  const f = parsed.verdict === "FAIL" ? (parsed.findings ?? []) : [];
  if (!f.length) return `${head}\n- 통과: ${String(parsed.summary ?? "").replace(/\s+/g, " ").slice(0, 300)}`;
  return [head, `- 지적 ${f.length}개 → 같은 작업 안에서 고침. 정식 검수는 아래 지적이 실제로 고쳐졌는지 먼저 확인한다.${parsed.unfinished ? " 검수가 끝나기 전에 멈춰 그때까지 찾은 지적만 있다 — 나머지는 정식 검수가 처음부터 본다." : ""}`,
    ...f.slice(0, 10).map((x, i) => `  ${i + 1}. \`${x.path ?? "."}${x.line ? `:${x.line}` : ""}\` — ${String(x.body ?? "").replace(/\s+/g, " ").slice(0, 300)}`)].join("\n");
}


/**
 * 검수자가 작업 폴더를 건드려도 커밋에 섞이지 않게: 검수 전 바뀐 파일 내용을 찍어 두고(snapshot), 검수 뒤 되돌린다(restore).
 * .orch/ 아래는 커밋 전에 지워지니 보지 않는다.
 */
export function snapshot(changed, readFile) {
  const files = {};
  for (const f of changed) { try { files[f] = readFile(f).toString("base64"); } catch { files[f] = null; } }
  return files;
}
/** @returns {{restore:string[], remove:string[], checkout:string[]}} 되돌릴 일 */
export function restorePlan(snap, changedNow, readFile, trackedAtStart) {
  const out = { restore: [], remove: [], checkout: [] };
  for (const [f, b64] of Object.entries(snap ?? {})) {
    let now = null;
    try { now = readFile(f).toString("base64"); } catch { now = null; }
    if (now !== b64) out.restore.push(f);
  }
  for (const f of changedNow) {
    if (f.startsWith(".orch/") || Object.hasOwn(snap ?? {}, f)) continue;
    (trackedAtStart.has(f) ? out.checkout : out.remove).push(f);
  }
  return out;
}

function gitOut(...args) {
  try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 }).trim(); } catch { return ""; }
}
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } }
const readArr = (f) => { const a = readJson(f); return Array.isArray(a) ? a : []; };
const setOutput = outputWriter("");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const cmd = process.argv[2];
  const dir = process.env.RUNNER_TEMP ?? ".";
  const main = path.join(dir, "claude-execution-output.json"), impl = path.join(dir, "claude-execution-output-impl.json");
  if (cmd === "gate") {
    const startSha = process.env.START_SHA;
    const merging = fs.existsSync(path.join(dir, "merge-main"));
    // 2.261.0: 뒤 스텝과 모아 받을 스텝은 미리 검수도 거기서 한 번. 모은 것을 함께 볼 스텝은 처음(main과 갈라진 곳)부터 모두 본다
    const own = startSha ? collect(startSha) : null, pre = own ? gatherPre(readJson(path.join(dir, PRE_FILE)), workLines(startSha, own.changed)) : null;
    let text = "";
    const read = (f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch { return ""; } };   // prepare가 못 쓴 것은 빈 글
    if (pre?.group) text = read("review-base-group.md");
    const group = text && gitOut("rev-parse", "--verify", `${pre.start}^{commit}`) ? pre.group : null, from = group ? pre.start : startSha;
    fs.writeFileSync(path.join(dir, "prereview-group.json"), JSON.stringify(group));
    const got = group ? collect(from) : own;
    const shapes = got ? shapeSites(got.codeLines) : null;
    const addedLines = got ? addedCodeLines(got.codeLines) : 0;   // 2.149.0 큰 스텝
    const testLines = got ? addedTestLines(got.added) : 0;   // 2.168.0 테스트만 쓴 스텝
    const r = startSha ? prereviewNeeded({ mode: process.env.MODE, shapes, blocked: fs.existsSync(".orch/BLOCKED.md"), merging, addedLines, testLines, group }) : { run: false, why: "시작 커밋 모름" };
    if (r.run && pre?.skip) Object.assign(r, { run: false, why: "검수를 뒤 스텝과 모아 받으니 미리 검수도 거기서 한 번에 함(2.261.0)" });
    console.log(r.why);
    const base = group ? text : read("review-base.md");
    if (group && r.run) console.log(`모은 스텝까지 함께 봄: ${group.join("·")}`);
    if (r.run && !base) { console.log("검수 지시 없음 — 미리 검수 건너뜀"); r.run = false; }
    setOutput("run", r.run ? "true" : "false");
    if (r.run) {
      if (fs.existsSync(main)) fs.copyFileSync(main, impl);   // 검수 실행이 실행 기록 파일을 덮어쓴다
      fs.rmSync(PREREVIEW_FILE, { force: true });
      fs.writeFileSync(path.join(dir, "prereview-snap.json"), JSON.stringify({ head: gitOut("rev-parse", "HEAD"), files: snapshot(collect(startSha).changed, fs.readFileSync) }));
      setOutput("prompt", prereviewPrompt(base, from, { timed: true, group }));
      // 2.136.0: 정식 검수가 Codex라 미리 검수도 Codex가 먼저 한다(못 하면 워크플로가 위 Claude 지시로 돌린다).
      const codexBase = read(group ? "review-base-codex-group.md" : "review-base-codex.md");
      if (codexBase) fs.writeFileSync(path.join(dir, "prereview-codex-prompt.md"), prereviewPrompt(codexBase, from, { group }));
      // 2.150.0: Codex 지시가 없으면(prepare가 core.codexUsable로 '지금 Codex 못 씀'을 봄) 워크플로가 Codex 단계(잠금 대기 포함)를 건너뛴다.
      setOutput("codex", codexBase ? "true" : "false");
    }
  } else if (cmd === "fix") {
    const parsed = readJson(PREREVIEW_FILE);
    const snap = readJson(path.join(dir, "prereview-snap.json"));
    if (snap?.head && process.env.START_SHA) {
      const tracked = new Set(gitOut("ls-tree", "-r", "-z", "--name-only", snap.head).split("\0").filter(Boolean));
      const plan = restorePlan(snap.files, collect(process.env.START_SHA).changed, fs.readFileSync, tracked);
      for (const f of plan.restore) { const b = snap.files[f]; if (b === null) fs.rmSync(f, { force: true }); else fs.writeFileSync(f, Buffer.from(b, "base64")); }
      for (const f of plan.remove) fs.rmSync(f, { force: true });
      if (plan.checkout.length) gitOut("checkout", snap.head, "--", ...plan.checkout);
      const n = plan.restore.length + plan.remove.length + plan.checkout.length;
      if (n) console.log(`검수자가 바꾼 파일 ${n}개를 되돌림: ${[...plan.restore, ...plan.remove, ...plan.checkout].slice(0, 5).join(", ")}`);
    }
    const done = prereviewResult(parsed);   // 2.208.0: 끊긴 검수도 적어 둔 지적은 살린다
    const reviewer = process.env.PREREVIEWER === "codex" ? "codex" : "claude";
    const round = process.env.ROUND === "2" ? 2 : 1;
    const group = readJson(path.join(dir, "prereview-group.json"));   // 2.261.0: 함께 본 스텝
    const note = prereviewNote(done, { reviewer, round, group });
    if (round === 2) fs.appendFileSync(path.join(dir, NOTE_FILE), `\n\n${note}`);
    else fs.writeFileSync(path.join(dir, NOTE_FILE), note);
    if (round === 1 && done) fs.writeFileSync(path.join(dir, "prereview-round1.json"), JSON.stringify(done));
    fs.rmSync(PREREVIEW_FILE, { force: true });
    // 구현 실행 기록을 되돌린다(한도 감지·도구 규칙·SUMMARY 확인이 구현 기록을 본다). 검수 기록은 따로 남긴다.
    if (reviewer === "claude" && fs.existsSync(main)) fs.copyFileSync(main, path.join(dir, "claude-execution-output-prereview.json"));
    if (fs.existsSync(impl)) fs.copyFileSync(impl, main);
    const prompt = prereviewFix(done, { group });
    console.log(done ? `미리 검수 ${done.verdict}${done.unfinished ? "(끊김, 적어 둔 지적만)" : ""}${prompt ? " — 같은 작업 안에서 고침" : ""}` : "미리 검수 결과 없음 — 그대로 PR");
    setOutput("retry", prompt ? "true" : "false");
    if (prompt) { setOutput("prompt", prompt); setOutput("resume_args", resumeArgs(readArr(main))); }
  } else if (cmd === "recheck") {
    // 2.137.0: 1차가 Codex였고 지적을 고쳤을 때만 2차. 지금 실행 기록(구현 + 1차 고치기)을 '구현 기록'으로 두고 다시 찍는다.
    const startSha = process.env.START_SHA;
    const prev = readJson(path.join(dir, "prereview-round1.json"));
    let base = "";
    try { base = fs.readFileSync(path.join(dir, "prereview-codex-prompt.md"), "utf8"); } catch { /* 1차 지시 없음 */ }
    const run = process.env.PREV_RETRY === "true" && process.env.PREREVIEWER === "codex" && !!prev && !!base && !!startSha && !fs.existsSync(".orch/BLOCKED.md");
    console.log(run ? "1차 미리 검수 지적을 고침 — Codex가 2차로 다시 본다" : "미리 검수 2차 안 함");
    setOutput("run", run ? "true" : "false");
    if (run) {
      if (fs.existsSync(main)) fs.copyFileSync(main, impl);
      fs.rmSync(PREREVIEW_FILE, { force: true });
      fs.writeFileSync(path.join(dir, "prereview-snap.json"), JSON.stringify({ head: gitOut("rev-parse", "HEAD"), files: snapshot(collect(startSha).changed, fs.readFileSync) }));
      fs.writeFileSync(path.join(dir, "prereview-codex-prompt2.md"), recheckPrompt(base, prev));
    }
  } else if (cmd === "join") {
    if (fs.existsSync(impl)) { fs.writeFileSync(main, JSON.stringify(joinTranscripts(readArr(impl), readArr(main)))); console.log("구현·미리 검수 고치기 실행 기록을 이어 붙임"); }
  } else {
    console.error("usage: prereview.mjs gate|fix|recheck|join");
    process.exit(2);
  }
}
