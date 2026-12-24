#!/usr/bin/env node
// 2.167.0 구현 AI가 시간을 어디에 쓰는지 잰다(도구별·명령 모양별 걸린 시간).
// 계기: 12-22 퀀트 #651 — 스텝마다 구현 Claude 단계가 36~43분(55턴), 단계 시간의 대부분인데 어디서 쓰는지 알 수 없었다.
// 실행 기록(claude-execution-output.json)에는 시각이 없어, Claude Code 훅(PreToolUse·PostToolUse)이 도구 호출 앞뒤 시각을 남긴다.
//   node tool-time.mjs hook          — 훅이 부른다. stdin의 훅 JSON에서 도구 이름·명령 모양만(값·경로 없음) 시각과 함께 한 줄 남긴다.
//                                      무슨 일이 있어도 조용히 0으로 끝난다(Claude 작업을 막지 않음).
//   node tool-time.mjs settings <파일> — 훅을 단 Claude 설정 파일을 쓴다(--settings로 넘김).
//   node tool-time.mjs report [기록] [이름] [결과] — 도구·모양별 합계를 잡 요약과 로그에 남긴다(2.208.0 이름: 구현 AI 말고 다른 단계, 결과: 그 단계의 outcome).
// 남기는 것은 tools.bashShape 같은 '모양'뿐이다(명령 값·파일 경로·글은 남기지 않음 — 로그는 공개 저장소에서 누구나 봄).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { QUOTED_RE, HEREDOC_RE, fullTestsInCi, usesRelated, fullSuiteCommand, FULL_SUITE_BLOCK, splitsPytest } from "./ci-shape.mjs";

export const LOG_NAME = "orch-tool-times.jsonl";
const logPath = (env = process.env) => env.ORCH_TOOL_TIME_LOG || path.join(env.RUNNER_TEMP || ".", LOG_NAME);

/**
 * 명령 이름으로 남겨도 되는 낱말(아는 도구만). 이 밖의 첫 낱말은 '기타'로 — 자리를 잘못 읽어(줄 이음·셸 문법) 인자 값이
 * 명령 자리에 와도 공개 기록에 찍히지 않게 하는 마지막 울타리(2.167.0 검수 지적 3번: `\` 줄 이음 뒤 값이 명령으로 찍힘).
 */
export const KNOWN_CMDS = new Set(["npm", "npx", "pnpm", "yarn", "node", "python3", "python", "pytest", "git", "tsc", "bash", "sh", "make",
  "ls", "cat", "head", "tail", "grep", "rg", "wc", "mkdir", "echo", "printf", "cd", "find", "sed", "awk", "jq", "cp", "mv", "rm", "touch",
  "diff", "sort", "uniq", "xargs", "curl", "pwd", "test", "true", "sleep", "env", "which", "tee", "cut", "tr", "du", "df", "chmod",
  "egrep", "rmdir", "cmp", "gh", "wget", "export", "for", "while", "if", "do", "done", "then", "fi", "timeout", "date", "stat", "file", "openssl", "base64"]);
/** 하위 명령·(일부)를 보는 도구. */
const SUB_TOOLS = new Set(["npm", "npx", "pnpm", "yarn", "node", "python3", "python", "pytest", "git"]);
// 스크립트·도구 이름(정해진 자리에서만). 글자로 시작하고 영문·숫자·_·.·-만, 콜론은 test:node 같은 이름 사이에만 —
// 주소·경로·사용자 정보(/·@·://)는 받지 않는다(검수 지적: `npx https://u:비밀@host/pkg`가 그대로 찍힘).
const NAME = /^(?=.{1,30}$)[a-z][\w.-]*(?::[\w.-]+)*$/i;
const NPM_VERBS = new Set(["test", "t", "run", "run-script", "exec", "ci", "install", "i", "build", "start", "x"]);
export const GIT_VERBS = new Set(["status", "diff", "log", "add", "rm", "mv", "commit", "show", "push", "pull", "fetch", "checkout", "switch", "restore",
  "branch", "stash", "rev-parse", "ls-files", "grep", "blame", "merge", "rebase", "reset", "tag", "cherry-pick", "worktree", "remote", "config", "init", "clone", "apply", "clean", "cat-file", "merge-base"]);
/**
 * 하위 명령은 정해진 자리의 정해진 낱말만 남긴다(2.167.0 검수 지적: 낱말 수만 채우면 `npm test -- --token 값`의 값이 남아
 * 공개 실행 기록에 찍힐 수 있음). 옵션·그 값·자리 밖 낱말은 버린다.
 */
function subcommand(first, toks) {
  const [a, b] = toks;
  if (["npm", "pnpm", "yarn"].includes(first)) {
    if (!NPM_VERBS.has(a)) return [];
    return ["run", "run-script", "exec", "x"].includes(a) && NAME.test(b ?? "") ? [a, b] : [a];
  }
  if (first === "npx") return NAME.test(a ?? "") && !a.startsWith("-") ? [a] : [];
  if (first === "node") return a === "--test" ? [a] : [];
  if (first === "python3" || first === "python") {
    if (a === "-m" && /^[a-z_][\w.]{0,30}$/i.test(b ?? "")) return [a, b];
    // 2.178.0: 그 자리에서 쓴 코드인지만 남긴다(코드 내용은 안 남김) — 퀀트 #666 2단계에서 `python3` 한 번이 5분 36초였는데 무엇인지 몰랐다
    if (a === "-c") return ["-c(한 줄 코드)"];
    if (a === "-" || a === "HEREDOC") return ["-(붙여 넣은 코드)"];
    return [];
  }
  if (first === "git") return GIT_VERBS.has(a) ? [a] : [];
  return [];
}
/**
 * 명령 모양: 첫 낱말 + 하위 명령(npm test·npm run typecheck·python3 -m pytest·node --test·npx tsc).
 * 파일·폴더를 지정했으면 '(일부)'. 여러 명령을 이으면 '&&'로. 값·경로·글은 남기지 않는다.
 */
export function timeShape(command) {
  const cmd = String(command ?? "").replace(/\\\r?\n/g, " ").replace(/^(\s*python3?)(\s+)<<-?\s*['"]?\w+['"]?[\s\S]*$/, "$1 HEREDOC").replace(HEREDOC_RE, "").replace(QUOTED_RE, "S").trim();
  if (!cmd) return "?";
  if (/^\w+=/.test(cmd)) return "환경변수 앞붙임";
  const parts = cmd.split(/\s*(?:&&|\|\||;|\n)\s*/).filter(Boolean).slice(0, 4);
  return parts.map((p) => {
    // 파이프(|) 뒤는 출력 다듬기(tail·head·grep)라 시간 모양에서 뺀다 — `npm test 2>&1 | tail`은 `npm test`(2.167.1, 시험장에서 `npm test tail`로 찍힘)
    const toks = p.split(/\s*\|\s*/)[0].split(/\s+/);
    const word = (toks[0].match(/^[\w.-]{1,20}/) ?? ["?"])[0];
    const first = KNOWN_CMDS.has(word) ? word : word === "?" ? "?" : "기타";
    // 하위 명령은 아는 도구의 정해진 자리에서만 붙인다(grep 같은 명령의 낱말 인자는 찾는 값일 수 있어 남기지 않음).
    const out = [first, ...subcommand(first, toks.slice(1))];
    // 파일·폴더를 지정했는지만 본다(값은 안 남김).
    const partial = SUB_TOOLS.has(first) && toks.slice(1).some((t) => /\/|\.(py|[cm]?[jt]s)$|::/.test(t) && !t.startsWith("-"));
    return `${out.join(" ")}${partial ? " (일부)" : ""}`;
  }).join(" && ");
}

/** 훅 입력 하나 → 기록 한 줄(없으면 null). */
export function hookRecord(input, nowMs = Date.now()) {
  if (!input || typeof input !== "object") return null;
  const ev = input.hook_event_name;
  // 실패한 호출(예: 테스트가 0이 아닌 값으로 끝남)은 PostToolUse 대신 PostToolUseFailure로 온다 — 이것도 끝으로 세고 실패 표시
  // 2.169.0: 권한에 막힌 호출은 PermissionDenied로만 온다(PostToolUse 없음) — 끝으로 안 세면 '끝나지 않은 호출'로 작업 끝까지 시간이 부풀었다(퀀트 #658: 막힌 cp 한 번이 10분 33초).
  const e = ev === "PreToolUse" ? "pre" : ev === "PostToolUse" || ev === "PostToolUseFailure" || ev === "PermissionDenied" ? "post" : null;
  const tool = typeof input.tool_name === "string" ? input.tool_name.slice(0, 40) : null;
  if (!e || !tool) return null;
  const id = typeof input.tool_use_id === "string" ? input.tool_use_id.slice(0, 80) : null;
  const shape = tool === "Bash" ? timeShape(input.tool_input?.command) : tool;
  return { t: nowMs, e, id, tool, shape, ...(ev === "PostToolUseFailure" || ev === "PermissionDenied" ? { fail: true } : {}) };
}

/**
 * 기록 줄들 → 모양별 합계. 앞뒤를 tool_use_id로 짝짓는다(없으면 같은 모양의 가장 오래된 열린 앞 기록).
 * 짝이 없는 앞 기록은 '끝나지 않음'으로 표시하고, 그 뒤 1초 넘어 처음 온 기록(다음 도구 호출)까지만 센다. 그 뒤 기록이 없으면
 * (작업이 그 도구에서 끝남) 마지막 시각까지. 2.174.0: 권한에 막힌 명령은 PermissionDenied 훅도 안 오는 경우가 있어(퀀트 #666 검수 —
 * `mkdir && …` 하나가 1분 05초로 찍힘) 작업 끝까지 세면 부풀었다. 1초는 한 번에 같이 부른 호출(같은 순간의 앞 기록)을 건너뛰려는 여유.
 * @returns {{total:number, calls:number, rows:{shape:string, ms:number, n:number, open:number, fail:number}[]}}
 */
export function summarize(lines, { endMs = null } = {}) {
  const recs = [];
  for (const l of lines ?? []) {
    try { const r = typeof l === "string" ? JSON.parse(l) : l; if (r && Number.isSafeInteger(r.t) && r.t >= 0 && (r.e === "pre" || r.e === "post") && typeof r.shape === "string") recs.push(r); } catch { /* 깨진 줄은 건너뜀 */ }
  }
  recs.sort((a, b) => a.t - b.t);
  // 2.192.0: 전체 테스트 막기 훅이 막은 호출(blocked 표시)은 0초 실패로 센다 — 막힌 호출은 뒤 기록이 없어 '끝나지 않은 호출'로
  // 다음 호출까지 시간이 붙었다(스스로 검수). 두 훅이 같이 돌아 기록 순서가 뒤바뀔 수 있어 id로 먼저 모은다.
  const blocked = new Set(recs.filter((r) => r.blocked === true && r.e === "post" && r.id).map((r) => r.id));
  const open = new Map();   // id 또는 "shape:<모양>" → [pre…]
  const rows = new Map();
  const add = (shape, ms, isOpen = false, failed = false) => {
    const r = rows.get(shape) ?? { shape, ms: 0, n: 0, open: 0, fail: 0 };
    r.ms += Math.max(0, ms); r.n += 1; if (isOpen) r.open += 1; if (failed) r.fail += 1;
    rows.set(shape, r);
  };
  for (const r of recs) {
    if (r.id && blocked.has(r.id)) { if (r.e === "pre") add(r.shape, 0, false, true); continue; }
    const key = r.id ? `id:${r.id}` : `shape:${r.shape}`;
    if (r.e === "pre") { open.set(key, [...(open.get(key) ?? []), r]); continue; }
    const q = open.get(key) ?? [];
    const pre = q.shift();
    if (q.length) open.set(key, q); else open.delete(key);
    if (pre) add(pre.shape, r.t - pre.t, false, r.fail === true);
  }
  const last = Number.isSafeInteger(endMs) && endMs >= 0 ? endMs : recs.at(-1)?.t ?? 0;
  const OPEN_GRACE_MS = 1_000;
  const nextAfter = (t) => recs.find((x) => x.t > t + OPEN_GRACE_MS)?.t ?? null;
  for (const q of open.values()) for (const pre of q) { const next = nextAfter(pre.t); add(pre.shape, (next != null && next < last ? next : last) - pre.t, true); }
  const list = [...rows.values()].sort((a, b) => b.ms - a.ms);
  return { total: list.reduce((s, r) => s + r.ms, 0), calls: list.reduce((s, r) => s + r.n, 0), rows: list };
}

const mmss = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}분 ${String(s % 60).padStart(2, "0")}초`; };
/** 요약 → 사람이 읽는 줄들(위에서 top개). */
export function formatSummary(sum, { top = 8 } = {}) {
  if (!sum?.calls) return ["도구 시간 기록 없음"];
  return [
    `도구 호출 ${sum.calls}번, 도구 안에서 쓴 시간 ${mmss(sum.total)}`,
    ...sum.rows.slice(0, top).map((r) => `- \`${r.shape}\` ${r.n}번 ${mmss(r.ms)}${r.fail ? ` (실패 ${r.fail})` : ""}${r.open ? ` (끝나지 않은 호출 ${r.open})` : ""}`),
  ];
}

const shq = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
/** 훅 설정: 모든 도구 앞뒤로 이 스크립트를 부른다. 기록 파일 경로를 명령에 박아 Claude가 환경 변수를 넘기지 않아도 같은 곳에 쓴다. */
export function settingsJson(scriptPath, logFile = null, { guard = null, related = true } = {}) {
  const cmd = `node ${shq(scriptPath)} hook${logFile ? ` ${shq(logFile)}` : ""}`;
  const hook = [{ matcher: "*", hooks: [{ type: "command", command: cmd, timeout: 5 }] }];
  // 2.192.0: 전체 테스트를 CI에 맡기는 저장소(guard = 그 워크플로 파일 이름)는 Bash 앞에 전체 테스트 막기 훅을 하나 더 단다(ci-shape.fullSuiteCommand).
  const pre = guard ? [...hook, ...guardSettingsJson(scriptPath, guard, logFile, related).hooks.PreToolUse] : hook;
  return { hooks: { PreToolUse: pre, PostToolUse: hook, PostToolUseFailure: hook, PermissionDenied: hook } };
}

/** 2.192.0: 막기 훅만 든 설정(guard가 없으면 {}). related(2.258.1): 관련 테스트 도구를 안 쓰는 저장소면 훅에도 끔을 넘겨 막는 글이 예전 그대로다(검수 잡의 Claude 단계에는 스위치 값이 없음). */
export function guardSettingsJson(scriptPath, guard, logFile = null, related = true) {
  if (!guard) return {};
  return { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `${related ? "" : "ORCH_RELATED_TESTS=off "}node ${shq(scriptPath)} guard ${shq(guard)}${logFile ? ` ${shq(logFile)}` : ""}`, timeout: 5 }] }] } };
}

/**
 * 2.192.0 [시간] 전체 테스트 막기 훅의 판단: 훅 입력(JSON) → 막으면 {block:true, reason}, 아니면 {block:false}.
 * dir: 저장소 맨 위 폴더(2.227.0) — pytest를 나눠 돌리는 저장소면 막는 글의 예도 그 모양. 막을 때만 읽는다.
 * 입력이 깨졌거나 Bash가 아니면 막지 않는다(훅이 작업을 망치지 않게). 막을 때 Claude Code는 종료 코드 2의 stderr를 AI에게 보여 준다.
 */
export function guardDecision(input, shardFile, dir = null) {
  if (!input || typeof input !== "object" || input.tool_name !== "Bash") return { block: false };
  const hit = fullSuiteCommand(input.tool_input?.command);
  return hit ? { block: true, hit, reason: FULL_SUITE_BLOCK(shardFile, dir != null && splitsPytest(dir)) } : { block: false };
}

async function readStdin() {
  let s = "";
  // 큰 Write 입력(수 MB)도 기록되게 넉넉히
  for await (const c of process.stdin) { s += c; if (s.length > 20_000_000) break; }
  return s;
}

async function main(argv) {
  const [mode, arg] = argv;
  if (mode === "hook") {
    try {
      const rec = hookRecord(JSON.parse(await readStdin()));
      if (rec) fs.appendFileSync(arg || logPath(), `${JSON.stringify(rec)}\n`);
    } catch { /* 훅은 Claude 작업을 절대 막지 않는다 */ }
    return 0;
  }
  if (mode === "guard") {
    let d = { block: false }, input = null;
    try { input = JSON.parse(await readStdin()); d = guardDecision(input, arg, process.env.CLAUDE_PROJECT_DIR || input?.cwd || "."); } catch { /* 깨진 입력은 막지 않는다 */ }
    if (!d.block) return 0;
    // 시간 기록 파일을 받았으면(구현 잡) 막았다는 표시를 남긴다 — summarize가 이 호출을 0초 실패로 센다
    const log = argv[2];
    if (log && typeof input?.tool_use_id === "string") { try { fs.appendFileSync(log, `${JSON.stringify({ t: Date.now(), e: "post", id: input.tool_use_id.slice(0, 80), tool: "Bash", shape: timeShape(input.tool_input?.command), fail: true, blocked: true })}\n`); } catch { /* 기록 못 해도 막기는 그대로 */ } }
    process.stderr.write(`${d.reason}\n(막은 명령: ${String(d.hit).slice(0, 120)})\n`);
    return 2;
  }
  // 2.192.0: 경우 표 채우기·지적 고치기 Claude용(미리 검수는 2.208.0부터 settings) — 시간 재기 없이 전체 테스트 막기 훅만(전체 테스트를 CI에 맡기지 않는 저장소면 빈 설정 {}).
  if (mode === "guard-settings") {
    const file = arg || path.join(process.env.RUNNER_TEMP || ".", "orch-guard-settings.json");
    let guard = null;
    try { guard = fullTestsInCi("."); } catch { /* 못 읽으면 막지 않음 */ }
    fs.writeFileSync(file, JSON.stringify(guardSettingsJson(fileURLToPath(import.meta.url), guard, null, usesRelated(".")), null, 2));
    console.log(file);
    return 0;
  }
  if (mode === "settings") {
    const file = arg || path.join(process.env.RUNNER_TEMP || ".", "orch-tool-time-settings.json");
    const log = path.resolve(logPath());
    let guard = null;
    try { guard = fullTestsInCi("."); } catch { /* 못 읽으면 막지 않음(예전 동작) */ }
    fs.writeFileSync(file, JSON.stringify(settingsJson(fileURLToPath(import.meta.url), log, { guard, related: usesRelated(".") }), null, 2));
    if (guard) console.error(`[tool-time] 전체 테스트는 CI가 돌림(${guard}) — 구현 중 전체 테스트 명령은 훅으로 막음`);
    try { fs.writeFileSync(log, ""); } catch { /* 없음 */ }
    console.log(file);
    return 0;
  }
  if (mode === "report") {
    let lines = [];
    try { lines = fs.readFileSync(arg || logPath(), "utf8").split("\n").filter(Boolean); } catch { /* 없음 */ }
    // 2.208.0: 단계가 끊겼으면(결과가 success가 아님) 끊긴 마지막 명령도 지금까지 걸린 시간으로 센다(안 그러면 0초). 잘 끝난 단계는 예전 그대로.
    const who = argv[2] || "구현 AI";
    const out = formatSummary(summarize(lines, argv[3] && argv[3] !== "success" ? { endMs: Date.now() } : {}));
    console.log(`[tool-time] ${argv[2] ? `${who}: ` : ""}${out.join("\n[tool-time] ")}`);
    if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${who} 도구 시간\n${out.join("\n")}\n`); } catch { /* 없음 */ } }
    return 0;
  }
  console.error("usage: tool-time.mjs hook | guard [ci파일] | guard-settings [file] | settings [file] | report [log] [name] [outcome]");
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2)).then((c) => process.exit(c));
