// Summarize what the implementing Claude actually used, from claude-code-action's execution file
// (array of SDK messages). Written to the step PR so ECC skill / sub-agent use is visible and measurable.
//   node scripts/orch/tools.mjs <execution-output.json>   → GITHUB_OUTPUT tools=<one markdown line>
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { writeOutput } from "./gh-output.mjs";   // 2.152.0: GitHub 출력 쓰기 한 곳
import { QUOTED_RE, HEREDOC_RE, shellSegments } from "./ci-shape.mjs";
import { KNOWN_CMDS, GIT_VERBS } from "./tool-time.mjs";   // 2.197.0 로그에 남겨도 되는 명령 이름 한 곳
import { escRe } from "./data-files.mjs";

/** 2.258.1: 관련 테스트 도구를 실제로 돌렸는가. 읽기(cat·grep)·문법 검사(--check)·글 속 이름은 아니다. */
const ranRelated = (cmd) => shellSegments(cmd).some(({ words }) => {
  const a = words.map((x) => x.text); let i = 0;
  while (/^(?:\w+=.*|if|then|do|else|!|\{|env|time|command|exec|nohup|timeout|\d+[smh]?)$/.test(a[i] ?? "")) i++;
  if (a[i++] !== "node") return false;
  while (/^--(?!check$|eval|print)[\w-]+(?:=.*)?$/.test(a[i] ?? "")) i++;
  return /(?:^|\/)related-tests\.mjs$/.test(a[i] ?? "");
});

/** 파일을 쓰는 도구 이름(경우 표 순서 확인 case-check, 글 쓴 곳 기록 tokens). */
export const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

// 검증 명령 인식(2.24.1: Python 도구 추가 — pytest만 돌린 Quant 스텝이 '검증 안 함' 위반으로 잘못 걸리던 것 막음).
// [이름, 정규식] 순서대로 보고 맞은 것 모두 기록한다. 이름은 PR 본문 '검증' 줄에 그대로 보인다.
// Python 도구는 명령 자리(각 줄 처음 — 여러 줄 스크립트 포함 — ·; & | ( 뒤, 앞에 환경변수·uv/poetry run·python -m 허용)에 있을 때만 센다 — `cat pytest.ini`·`pip install pytest-cov`는 아님.
const py = (tool) => new RegExp(String.raw`(?:^|[;&|(])\s*(?:\w+=\S*\s+)*(?:(?:uv|poetry|pipenv)\s+run\s+)?(?:python3?\s+-m\s+)?${tool}(?=\s|$|[;&|)])`, "m");
export const VERIFY_PATTERNS = [
  ["npm typecheck", /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?typecheck\b/],
  ["npm test", /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?test\b/],
  ["npm build", /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?build\b/],
  ["npm lint", /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?lint\b/],
  ["tsc", /\bnpx\s+(?:--no-install\s+)?tsc\b/],
  ["eslint", /\bnpx\s+(?:--no-install\s+)?eslint\b/],
  ["vitest", /\bnpx\s+(?:--no-install\s+)?vitest\b/],
  ["jest", /\bnpx\s+(?:--no-install\s+)?jest\b/],
  // 2.114.0: `node --experimental-strip-types --test …`·`node --import x --test …`·`npx tsx --test`도 검증이다
  // (시험장 #648: TypeScript 테스트를 이렇게 돌렸는데 검증 0번으로 잡혀 '도구 규칙 위반' FAIL).
  ["node --test", /\b(?:node|tsx)\s+(?:--?[\w-]+(?:=\S+|\s+(?!--)[^\s-]\S*)?\s+)*--test\b/],
  ["pytest", py("pytest")],
  ["관련 테스트", { test: ranRelated }],   // 2.258.1
  ["ruff", py("ruff\\s+(?:check|format\\s+--check)")],
  ["mypy", py("mypy")],
  ["unittest", /\bpython3?\s+-m\s+unittest\b/],
  ["make test", /\bmake\s+(?:test|check)\b/],
];

/** 2.61.0: 세션이 끝나면 깨어날 수 없는 CI에서 '나중에 깨우기'는 결과를 버리는 것과 같다. */
export const DEFER_TOOLS = ["ScheduleWakeup", "CronCreate"];
export const OUTPUT_TOOLS = ["BashOutput", "TaskOutput"];

/**
 * 2.87.0: 화면을 직접 열어 본 호출(사용자 결정 2026-12-12 "지시만 넣기" — 플러그인 없이 저장소의 Playwright로).
 * Bash 명령에 playwright·chromium·`npm run screens`·scripts/screens가 있거나, playwright·chromium을 쓰는 스크립트를
 * Write/Edit로 만든 뒤 node로 돌렸거나, 브라우저 도구(mcp…playwright)를 썼으면 '화면 열기'로 센다. 스크린샷(.png·.jpg)을 Read한 것은 따로 센다.
 */
// 화면을 실제로 여는 명령 한 조각(;·&&·|·줄바꿈으로 나눈 것). 설치·버전·도움말(`playwright install chromium` 등)은 페이지를 열지 않으므로 세지 않는다(#551 검수 지적 2).
export const SCREEN_CMD = /\bplaywright\s+(?:test|screenshot|pdf|open|codegen|cr|ff|wk)\b|^\s*(?:\S*\/)?(?:chromium|chromium-browser|google-chrome|chrome)\s|\b(?:npm|pnpm|yarn)\s+(?:run\s+)?screens\b|\b(?:node|bash|sh|tsx)\s+\S*scripts\/screens\//i;
const SCREEN_SRC = /\bplaywright\b|\bchromium\b/i;
const IMAGE_FILE = /\.(?:png|jpe?g|webp)$/i;

function toolUses(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const content = m?.message?.content;
    if (m?.type !== "assistant" || !Array.isArray(content)) continue;
    for (const c of content) if (c?.type === "tool_use" && typeof c.name === "string") out.push(c);
  }
  return out;
}

/** 오류로 끝난 도구 호출 id (user 메시지의 tool_result is_error). */
function erroredIds(messages) {
  const ids = new Set();
  for (const m of Array.isArray(messages) ? messages : []) {
    const content = m?.message?.content;
    if (m?.type !== "user" || !Array.isArray(content)) continue;
    for (const c of content) if (c?.type === "tool_result" && c.is_error === true && typeof c.tool_use_id === "string") ids.add(c.tool_use_id);
  }
  return ids;
}

/** @returns {{counts: Record<string, number>, skills: string[], agents: string[], verify: string[], unread: string[], deferred: number, screen: number, shots: number, failed: string[], turns: number|null}} */
export function summarizeTools(messages) {
  const uses = toolUses(messages);
  const errored = erroredIds(messages);
  const counts = {};
  const skills = new Set();
  const agents = new Set();
  const verify = new Set();
  const failed = new Set();
  const background = new Set(); // 2.61.0: 백그라운드로 돌린 검증 명령(결과를 안 읽으면 검증으로 세지 않음)
  let deferred = 0; // 2.61.0: 결과를 기다리지 않고 나중에 깨우기로 넘긴 호출(ScheduleWakeup·CronCreate)
  let screen = 0, shots = 0; // 2.87.0: 화면 열기·스크린샷 보기
  const screenScripts = new Set(); // playwright·chromium을 쓰는 스크립트 파일(이름만)
  for (const u of uses) {
    counts[u.name] = (counts[u.name] ?? 0) + 1;
    const input = u.input ?? {};
    // 2.24.0: 오류로 끝난 호출(없는 스킬·에이전트 등)은 '사용'으로 세지 않고 실패한 호출로 따로 적는다.
    const bad = typeof u.id === "string" && errored.has(u.id);
    const use = (set, label, v) => (bad ? failed.add(`${label}(${v})`) : set.add(v));
    if (u.name === "Skill") {
      const s = input.skill ?? input.command ?? input.name;
      if (typeof s === "string" && s.trim()) use(skills, "Skill", s.trim().replace(/^\//, "").slice(0, 60));
    }
    // 2.20.0: 스킬을 Skill 도구 대신 파일로 읽어 따른 것도 사용으로 센다(impeccable 'Launcher unavailable' 절차).
    for (const k of ["file_path", "path", "pattern"]) {
      const m = typeof input[k] === "string" ? /(?:^|\/)\.claude\/skills\/([\w.-]{1,60})(?:\/|$)/.exec(input[k]) : null;
      if (m && ["Read", "Glob", "Grep"].includes(u.name)) use(skills, u.name, m[1]);
    }
    if (u.name === "Task" || u.name === "Agent") {
      const a = input.subagent_type ?? input.agent ?? input.agent_type;
      use(agents, u.name, typeof a === "string" && a.trim() ? a.trim().slice(0, 60) : "general");
    }
    if (DEFER_TOOLS.includes(u.name)) deferred++;
    if (!bad) {
      if (/^mcp__.*playwright/i.test(u.name)) screen++;
      if ((u.name === "Write" || u.name === "Edit") && typeof input.file_path === "string" && SCREEN_SRC.test(String(input.content ?? input.new_string ?? ""))) {
        screenScripts.add(input.file_path.split("/").pop());
      }
      if (u.name === "Bash" && typeof input.command === "string" && screenBash(input.command, screenScripts)) screen++;
      if (u.name === "Read" && typeof input.file_path === "string" && IMAGE_FILE.test(input.file_path)) shots++;
    }
    if (u.name === "Bash" && typeof input.command === "string") {
      for (const [name, re] of VERIFY_PATTERNS) if (re.test(input.command)) (input.run_in_background === true ? background : verify).add(name);
    }
  }
  // 백그라운드 검증은 그 결과를 읽은 기록(BashOutput·TaskOutput)이 있을 때만 검증으로 센다.
  const readBack = OUTPUT_TOOLS.some((n) => counts[n]);
  for (const v of background) if (readBack) verify.add(v);
  const result = (Array.isArray(messages) ? messages : []).find((m) => m?.type === "result");
  return {
    denied: deniedCalls(result?.permission_denials),
    counts,
    skills: [...skills],
    agents: [...agents],
    verify: [...verify],
    unread: readBack ? [] : [...background].filter((v) => !verify.has(v)),
    deferred,
    screen,
    shots,
    failed: [...failed].filter((f) => !skills.has(f.replace(/^\w+\((.*)\)$/, "$1")) && !agents.has(f.replace(/^\w+\((.*)\)$/, "$1"))),
    turns: typeof result?.num_turns === "number" ? result.num_turns : null,
  };
}

/**
 * 2.61.0: 권한에 막힌 호출(실행 기록 result.permission_denials). 막힐 때마다 AI가 한 턴을 버리고 다른 길을 찾으므로,
 * 무엇이 자주 막히는지 PR 본문에 남겨 회고에서 허용 목록을 고칠지 판단한다. 명령은 첫 낱말만(값·경로는 남기지 않음).
 * @returns {string[]} 예 ["Bash(grep)×3", "Monitor×2"], 많은 순
 */
export function deniedCalls(denials) {
  const n = new Map();
  for (const d of Array.isArray(denials) ? denials : []) {
    const tool = typeof d?.tool_name === "string" ? d.tool_name.replace(/[^\w.-]/g, "").slice(0, 30) : "";
    if (!tool) continue;
    const label = tool === "Bash" ? `Bash(${safeShape(d?.tool_input?.command)})` : tool;
    n.set(label, (n.get(label) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => (v > 1 ? `${k}×${v}` : k));
}

/**
 * 2.79.0: 막힌 Bash 명령의 '모양'. 첫 낱말만 남기면 허용 명령(node·cat·mkdir·git)이 왜 막혔는지 알 수 없었다
 * (2026-12-11 스텝 PR 10개에 `Bash(node)`·`Bash(cat)`·`Bash(git)` 등 15건 — 실제로는 `cd …&&`·`| tail`처럼 허용 밖 명령을 이어 붙인 것).
 * 이제 이어 붙인 조각마다 첫 낱말과 이음 기호를 남긴다(예 `cd&&node`, `node|tail`, `git checkout`). 따옴표 안·heredoc 본문은 버리고,
 * 값·경로·인자는 여전히 남기지 않는다(git은 하위 명령 이름만).
 */
export function bashShape(command) {
  let cmd = String(command ?? "").trim();
  cmd = cmd.replace(HEREDOC_RE, "");
  const subst = /\$\(|`/.test(cmd.replace(/'[^']*'/g, ""));   // 작은따옴표 안은 실행 안 됨
  cmd = cmd.replace(QUOTED_RE, "S");
  const marks = bashMarks(cmd, subst);
  if (/^\w+=/.test(cmd)) return "환경변수 앞붙임";
  const tokens = cmd.split(/(\|\||&&|;|\||\n)/).map((x, i) => (i % 2 ? x : x.trim()));
  const out = [];
  for (let i = 0; i < tokens.length && out.length < 9; i++) {
    const t = tokens[i];
    if (i % 2 === 1) { if (out.length) out.push(t === "\n" ? ";" : t); continue; }
    if (!t) { if (out.length) out.pop(); continue; }
    const rest = t.replace(/^(?:\w+=\S*\s+)+/, "");
    let word = (rest.match(/^[\w.-]{1,20}/) ?? ["?"])[0];
    if (word === "git") { const sub = rest.match(/^git\s+(?:-[Cc]\s+\S+\s+|--?[\w-]+(?:=\S*)?\s+)*([a-z][\w-]{0,19})/); if (sub) word = `git ${sub[1]}`; }
    out.push(word);
  }
  while (out.length && /^(?:\|\||&&|;|\|)$/.test(out[out.length - 1])) out.pop();
  const shape = out.join("") || "?";
  return marks.length ? `${shape}[${marks.join(",")}]` : shape;
}

/**
 * 명령의 모양만: 아는 명령 이름과 잇는 기호. 인자·값은 절대 남기지 않는다(#910 검수: 여러 줄 따옴표 안의 `;`·`|` 뒤 값이 명령 이름처럼 남았다).
 * ① 온전한 따옴표 묶음(여러 줄 포함)을 먼저 지우고 ② 짝 없는 따옴표부터 뒤를 버린 뒤 ③ 첫 줄만 보고 ④ 이름을 남겨도 되는 목록(tool-time.mjs 한 곳)에 없는 낱말은 '기타'로 바꾼다.
 * ④가 있어서 ①~③이 놓친 모양이 있어도 값은 로그에 나가지 않는다.
 */
export function safeShape(command) {
  const first = String(command ?? "").replace(/\\\r?\n/g, " ").trim()
    .replace(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, "S").replace(/['"][\s\S]*$/, "").split(/\r?\n/)[0];
  const [, words, marks = ""] = /^([\s\S]*?)(\[[^\]]*\])?$/.exec(bashShape(first));
  if (words === "환경변수 앞붙임") return words;
  return words.split(/(\|\||&&|;|\|)/).map((w, i) => {
    if (i % 2) return w;
    const git = /^git ([\w-]+)$/.exec(w);
    if (git) return GIT_VERBS.has(git[1]) ? w : "git 기타";
    return KNOWN_CMDS.has(w) || w === "git" ? w : "기타";
  }).join("") + marks;
}

/** 2.197.0 명령 이름 기록에서만 더 알아보는 이름(값이 남을 수 없게 정해진 낱말만). 저장소·바깥과 주고받거나 권한을 보는 명령을 '기타'에 묻지 않으려는 것. */
const AUDIT_CMDS = new Set([...KNOWN_CMDS, "printenv", "set", "source", "eval", "exec", "nc", "ncat", "telnet", "ssh", "scp", "sftp", "rsync", "ftp", "dig", "nslookup", "ping",
  "docker", "sudo", "su", "pip", "pip3", "uv", "apt", "apt-get", "brew", "tar", "zip", "unzip", "gzip", "gunzip", "ps", "kill", "pkill", "nohup", "crontab", "uname", "whoami", "id", "hostname",
  "xxd", "od", "hexdump", "strings", "sha256sum", "md5sum", "nl", "comm", "column", "basename", "dirname", "realpath", "readlink", "tree", "ln", "chown", "dd", "perl", "ruby", "php", "deno", "bun",
  "seq", "tac", "fold", "paste", "less", "more", "fd", "read", "type", "command", "ruff", "mypy", "codex", "claude", "vercel", "psql", "sqlite3", "aws", "gcloud"]);
const GH_NOUNS = new Set(["issue", "pr", "api", "run", "workflow", "repo", "release", "secret", "variable", "cache", "label", "search", "auth", "gist", "ruleset", "browse", "status", "project"]);
const GH_VERBS = new Set(["view", "list", "diff", "checks", "status", "create", "edit", "close", "reopen", "comment", "delete", "merge", "review", "ready", "run", "rerun", "cancel", "watch", "download", "enable", "disable",
  "set", "remove", "clone", "fork", "sync", "archive", "rename", "token", "login", "logout", "issues", "prs", "commits", "code", "repos"]);
/**
 * 2.197.0: 명령 하나에 든 명령 이름 전부(사용자 12-23 '막아줘' 1단계 — 목록에 없는 명령을 막기 전에 무엇을 쓰는지 기록).
 * 아는 이름만 남기고 모르는 낱말은 '기타' — 값·경로·글은 어떤 모양의 명령이어도 남지 않는다. 명령 안 명령(`$(…)`·백틱)도 센다.
 * @returns {string[]} 예 ["cd", "git log", "head"], ["gh issue view"]
 */
export function commandNames(command, depth = 0) {
  let cmd = String(command ?? "").replace(/\\\r?\n/g, " ").replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, "$3\n").replace(/'[^']*'/g, "S");
  const inner = depth < 3 ? [...cmd.matchAll(/\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/g)].flatMap((m) => commandNames(m[1] ?? m[2], depth + 1)) : [];
  cmd = cmd.replace(/\$\((?:[^()]|\([^()]*\))*\)|`[^`]*`/g, "S").replace(/"(?:\\[\s\S]|[^"\\])*"/g, "S").replace(/\d?>&\d?|&>>?/g, " ");
  const out = [];
  for (const part of cmd.split(/\|\||&&|[;|&\n(){}]/)) {
    const toks = part.trim().split(/\s+/).filter(Boolean);
    while (toks.length && /^\w+=/.test(toks[0])) toks.shift();
    while (toks.length > 1 && /^(?:do|then|else|if|while|!|time)$/.test(toks[0])) toks.shift();
    if (!toks.length || /^(?:done|fi|esac|wait|S|\[\[?|#.*)$/.test(toks[0])) continue;
    const word = toks[0].replace(/^(?:\/usr)?(?:\/local)?\/bin\//, "");
    const pick = (set, from) => toks.slice(from).find((t, i, a) => !t.startsWith("-") && !(i && /^-[A-Za-z]$/.test(a[i - 1])) && set.has(t));
    if (word === "git") out.push(`git ${pick(GIT_VERBS, 1) ?? "기타"}`);
    else if (word === "gh") { const n = GH_NOUNS.has(toks[1]) ? toks[1] : "기타"; out.push(["gh", n, ...(n !== "api" && GH_VERBS.has(toks[2]) ? [toks[2]] : [])].join(" ")); }
    else out.push(AUDIT_CMDS.has(word) ? word : "기타");
  }
  return [...out, ...inner];
}

/**
 * 2.94.0: 허용 명령(cat·node·mkdir…)인데도 막힌 호출이 12-10~12에 37건 — 모양만으로는 이유를 알 수 없었다.
 * 허용 규칙이 거르는 흔한 이유를 표시로 남긴다: 출력을 파일로 보냄(`>`·`>>`, /dev/null·`2>&1` 제외), 명령 안 명령(`$(…)`·백틱),
 * 저장소 밖 경로(절대 경로·`~`·`../`). 값·경로 자체는 남기지 않는다.
 * @param {string} cmd 따옴표 안을 S로 바꾼 명령  @param {boolean} subst
 */
export function bashMarks(cmd, subst) {
  const marks = [];
  const redirect = [...cmd.matchAll(/(?:^|[^\d&>])>>?(?!&)\s*(\S+)/g)].some((m) => m[1] !== "/dev/null");
  if (redirect) marks.push(">파일");
  if (subst) marks.push("$()");
  if (cmd.split(/[\s=]+/).some((t) => /^(?:\d?>+)?(?:\/(?!dev\/null\b)\S|~|\.\.\/)/.test(t))) marks.push("밖 경로");
  return marks;
}

/**
 * 2.87.0: 이 Bash 호출이 화면(브라우저)을 실제로 열었나. 명령 글자 전체가 아니라 '실행되는 부분'만 본다 —
 * heredoc 본문·따옴표 안 글자는 실행이 아니므로(예: `cat > look.mjs <<'X' … playwright … X`는 파일만 씀, #551 검수 지적).
 * 그런 본문이 playwright·chromium을 담고 파일로 쓰이면 Write/Edit처럼 `scripts`(파일 이름)에 넣어 두고, 나중에 node로 돌릴 때 센다.
 * node·npx·tsx 등에 바로 넘긴 heredoc이나 `node -e "…"`는 실행이므로 본문을 본다.
 * @param {string} cmd  @param {Set<string>} scripts 화면 스크립트 파일 이름(바뀜)
 */
export function screenBash(cmd, scripts) {
  const RUNNER = /\b(?:node|npx|tsx|bun|deno)\b/;
  let ran = false;
  const lines = String(cmd).split("\n");
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = /<<-?\s*(['"]?)(\w+)\1/.exec(line);
    if (!h) { kept.push(line); continue; }
    const body = [];
    let j = i + 1;
    for (; j < lines.length && lines[j].trim() !== h[2]; j++) body.push(lines[j]);
    i = j;   // 본문과 끝 표시 줄은 건너뜀
    kept.push(line.slice(0, h.index));
    if (!SCREEN_SRC.test(body.join("\n"))) continue;
    const before = line.slice(0, h.index);
    const out = /(?:>{1,2}|\btee\s+(?:-a\s+)?)\s*(['"]?)([^\s'";&|<>]+)\1/.exec(line);
    if (RUNNER.test(before) && !out) ran = true;              // node <<'X' … X — 바로 실행
    else if (out) scripts.add(out[2].split("/").pop());        // cat > x.mjs <<'X' … X — 쓰기만
  }
  // `node -e "…"`·`node -p '…'`처럼 실행할 코드를 따옴표로 넘긴 것은 실행
  const joined = kept.join("\n");
  for (const m of joined.matchAll(/\bnode\s+(?:--\S+\s+)*-[ep]\s+('[^']*'|"(?:\\.|[^"\\])*")/g)) if (SCREEN_SRC.test(m[1])) ran = true;
  const bare = joined.replace(QUOTED_RE, '""');   // 그 밖의 따옴표 안 글자는 실행이 아님(echo "playwright" 등)
  if (bare.split(/\n|&&|\|\||[;|]/).some((seg) => SCREEN_CMD.test(seg))) ran = true;
  for (const f of scripts) {
    if (f && new RegExp(String.raw`${RUNNER.source}[^\n;&|]*${escRe(f)}`).test(bare)) ran = true;
  }
  return ran;
}

/** One markdown line, safe for a step output. */
export function formatTools(s) {
  if (!s || !Object.keys(s.counts).length) return "";
  const top = Object.entries(s.counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${v}`).join(" · ");
  const list = (xs) => (xs.length ? xs.map((x) => `\`${x}\``).join(", ") : "없음");
  // 2.95.1: 막힌 호출은 총수를 같이 적고 둘째 칸에 둔다. 전에는 맨 끝 칸에 8종까지만 적혀 900자에서 잘리거나 9종째부터 빠져,
  // 건강검진·속도 측정(health.deniedCount)이 실제보다 적게 셌다. 줄에 못 적은 종류는 '외 N종'으로만 남긴다.
  const denied = s.denied ?? [];
  const deniedTotal = denied.reduce((x, d) => x + (Number(/×(\d+)$/.exec(d)?.[1]) || 1), 0);
  return [
    `🧰 도구: ${top}${s.turns ? ` (턴 ${s.turns})` : ""}`,
    ...(denied.length ? [`권한에 막힌 호출 ${deniedTotal}번: ${list(denied.slice(0, 8))}${denied.length > 8 ? ` 외 ${denied.length - 8}종` : ""}`] : []),
    `스킬: ${list(s.skills)}`,
    `보조 에이전트: ${list(s.agents)}`,
    `검증 명령: ${list(s.verify)}`,
    ...(s.screen || s.shots ? [`화면 열기: ${s.screen ?? 0}번(스크린샷 본 것 ${s.shots ?? 0}장)`] : []),
    ...((s.failed ?? []).length ? [`실패한 호출: ${list(s.failed)}`] : []),
  ].join(" | ").replace(/[\r\n]+/g, " ").slice(0, 900);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let line = "";
  try {
    const file = process.argv[2];
    if (file && fs.existsSync(file)) line = formatTools(summarizeTools(JSON.parse(fs.readFileSync(file, "utf8"))));
  } catch (e) {
    console.error(`[tools] could not summarize: ${e.message}`);
  }
  console.log(`[tools] ${line || "(no tool record)"}`);
  writeOutput("tools", line);
}
