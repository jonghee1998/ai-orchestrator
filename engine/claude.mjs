// Claude Code를 명령줄로 부른다. AI에게는 로그인 열쇠만 주고 GitHub 토큰은 주지 않는다.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { keep, meter } from "./meter.mjs";
import { model } from "./switches.mjs";
import { MINUTES } from "./tests.mjs";

const READ = ["Read", "Glob", "Grep", "LS"];
const b = (l) => l.map((x) => `Bash(${x}:*)`);
/** 되는 명령. 옛 엔진과 같은 목록, 같은 세기: 만들기는 acceptEdits, 검수는 목록 밖을 모두 거절(dontAsk). */
export const MODES = {
  make: {
    allow: ["Edit", "Write", ...READ, "Task", "Agent", ...b(["npm", "npx", "node", "python3", "python", "ls", "cat", "mkdir", "echo", "printf", "head", "tail", "grep", "wc", "cd", "git status", "git diff", "git log", "git add", "git rm", "git commit"])],
    deny: b(["rm", "rmdir", "mv", "cp"]),
    permission: "acceptEdits", turns: 200, wrap: 0,
  },
  review: {
    allow: [...READ, "Write", ...b(["git diff", "git log", "git show", "npm test", "npm run", "npx tsc", "node", "pytest", "python -m pytest", "python3", "ls", "mkdir"])],
    deny: ["Edit", ...b(["rm", "rmdir", "mv", "cp", "git add", "git commit"])],
    permission: "dontAsk", turns: 80, wrap: 5,
  },
};
/**
 * 한 자리의 시계는 하나다: 자리가 시작한 때(부품을 깔기 전)부터 next.yml의 timeout-minutes까지. 점검, 만들기, 시험, 고치기가 모두 여기서 남은 시간을 나눠 쓴다.
 * SAVE = 만든 것을 남기고 끝내는 데, FIX = 시간이 다 됐을 때 올리면 안 되는 값을 고치는 데 떼어 두는 시간. PRECHECK = 만들기 전 카드 점검의 한도.
 */
export const JOB = { make: 150, review: 60 }, SAVE = 8, FIX = 10, PRECHECK = 40;
const STARTED = path.join(process.env.RUNNER_TEMP ?? "/tmp", "started");
export const startClock = (now = Date.now()) => fs.writeFileSync(STARTED, String(now));
export const left = (job, now = Date.now()) => JOB[job] - SAVE - (now - (fs.existsSync(STARTED) ? Number(fs.readFileSync(STARTED, "utf8")) : now)) / 60_000;
const COMMAND_MS = String((MINUTES + 1) * 60_000);   // 명령 하나의 한도: 이어진 시험이 끝까지 돌 만큼
const PASS = ["PATH", "HOME", "USER", "LANG", "TMPDIR", "RUNNER_TEMP", "VIRTUAL_ENV", "CLAUDE_CODE_OAUTH_TOKEN", "PLAYWRIGHT_BROWSERS_PATH", "CI"];

export function args(mode, { resume, fork } = {}) {
  const m = MODES[mode];
  return ["-p", "--output-format", "stream-json", "--include-partial-messages", "--verbose", "--model", model(mode), "--max-turns", String(m.turns), "--permission-mode", m.permission,
    "--tools", [...new Set(m.allow.map((x) => x.split("(")[0]))].join(","),   // 못 쓰는 도구는 보여 주지도 않는다
    "--allowedTools", m.allow.join(","), "--disallowedTools", m.deny.join(","), ...(resume ? ["--resume", resume, ...(fork ? ["--fork-session"] : [])] : [])];
}

const OK = new Set(["allowed", "allowed_warning"]);
const AUTH = /oauth token (has )?expired|invalid (api key|bearer token|x-api-key)|authentication_error|please run \/login|token (has been |was )?revoked/i;
/** 실행 기록에서 결과·한도가 풀리는 때·로그인 거절을 읽는다. 8일보다 먼 때는 잘못 읽은 값으로 본다. */
export function readRun(events, now = Date.now()) {
  const out = { ok: false, cut: true, session: null, until: null, auth: false, text: "" };
  for (const e of events) {
    if (e.session_id) out.session = e.session_id;
    if (e.type === "rate_limit_event" && e.rate_limit_info) {
      const i = e.rate_limit_info;
      const shut = Object.values(i.unifiedWindows ?? {}).filter((w) => w && !OK.has(String(w.status ?? ""))).map((w) => w.resetsAt * 1000).filter(Number.isFinite);
      out.until = !i.status || OK.has(String(i.status)) ? null : shut.length ? Math.max(...shut) : i.resetsAt * 1000 || null;
    }
    if (e.type === "result") {
      out.ok = !e.is_error; out.cut = false; out.text = String(e.result ?? "");
      const old = e.is_error && /usage limit[^|]*\|(\d{9,11})/i.exec(out.text);
      if (old) out.until = Number(old[1]) * 1000;
      if (e.is_error && AUTH.test(out.text)) out.auth = true;
      if (!e.is_error) out.until = null;
    }
  }
  if (out.until && (out.until <= now || out.until - now > 8 * 864e5)) out.until = null;
  return out;
}

/** fork: 앞 대화를 그대로 두고, 거기까지 읽은 새 대화로 갈라진다. apart: 저장소의 제 사본에서 돌리고, 쓴 것은 그 폴더에만 남긴다. */
export function claude(mode, prompt, { resume, fork, apart, minutes, cwd = process.cwd(), bin = "claude" } = {}) {
  const own = apart ? ["bash", fileURLToPath(new URL("apart.sh", import.meta.url)), apart] : [];
  const [cmd, ...rest] = [...own, "timeout", String(Math.max(1, minutes * 60)), bin, ...args(mode, { resume, fork })];   // 사본에서 도는 것은 밖에서 멈출 수 없어, 시계도 안에 둔다
  const env = Object.fromEntries(PASS.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  Object.assign(env, { DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", CLAUDE_CODE_PROMPT_CACHE_TTL: "5m", BASH_DEFAULT_TIMEOUT_MS: COMMAND_MS, BASH_MAX_TIMEOUT_MS: COMMAND_MS });
  return new Promise((done) => {
    const p = spawn(cmd, rest, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    const events = [], m = meter(mode); let part = "", err = "";
    p.stdout.on("data", (d) => {
      const lines = (part + d).split("\n"); part = lines.pop();
      for (const l of lines) try { const e = JSON.parse(l); if (m.add(e)) keep(m); if (e.type !== "stream_event") { events.push(e); show(e, m); } } catch { /* JSON이 아닌 줄 */ }
    });
    p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    p.on("error", (e) => { err = e.message; });
    p.on("close", (code) => { const r = readRun(events); if (!r.ok) console.log(`[claude] 끝 코드 ${code} ${err.slice(-300)}`); done(r); });
    p.stdin.on("error", () => {});
    p.stdin.end(prompt);
  });
}
/**
 * 낼 것이 나올 때까지(ready) 같은 대화를 잇는다. 시간이 다 되어 가면 본 데까지 적게 한다. → { until, auth, session, cut, missing }
 * 턴이 다 됐는지, 시간이 다 됐는지는 여기서만 다룬다.
 */
export async function talk(mode, prompt, ready, { resume, fork, apart, minutes, wrap = "", run = claude } = {}) {
  const end = Date.now() + minutes * 60_000, left = () => (end - Date.now()) / 60_000, last = MODES[mode].wrap;
  let r = null, say = prompt;
  while (left() > (r ? last : 0)) {
    r = await run(mode, say, { resume: r?.session ?? resume, fork: fork && !r, apart, minutes: left() - last });
    if (r.until || r.auth || !r.session || ready(r)) return { ...r, missing: !ready(r) };
    say = "아직 다 안 됐다. 하던 데서 이어서 마친다.";
  }
  if (last && r?.session) r = await run(mode, wrap, { resume: r.session, apart, minutes: last });
  return { ...r, missing: !ready(r) };
}
/** 낼 것이 파일일 때와, 마지막 말에 적은 JSON일 때. */
export const filed = (file) => () => fs.existsSync(file);
/** 마지막에 온전히 읽히는 JSON. 앞뒤 말에 중괄호가 섞여 있어도 된다. */
export function told(r) {
  const text = String(r?.text ?? ""), at = (c) => [...text].flatMap((x, i) => (x === c ? [i] : []));
  for (const end of at("}").reverse()) for (const start of at("{")) try { if (start < end) return JSON.parse(text.slice(start, end + 1)); } catch { /* 다음 자리 */ }
  return null;
}
/** 진행을 로그에: 도구 이름만(내용은 공개 로그에 찍지 않는다). 1분 넘게 걸린 명령만 앞머리를 적는다. */
const began = new Map();
function show(e, m) {
  for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
    if (c.type === "tool_use") { console.log(`[claude] ${c.name}`); began.set(c.id, [Date.now(), String(c.input?.command ?? c.name)]); }
    const [at, what] = began.get(c.type === "tool_result" ? c.tool_use_id : null) ?? [Infinity];
    if (Date.now() - at > 60_000) console.log(`[claude] ${Math.round((Date.now() - at) / 1000)}초 걸림: ${what.replace(/\s+/g, " ").slice(0, 160)}`);
  }
  if (e.type === "result") console.log(`[claude] ${e.subtype} ${e.num_turns}번 $${m.total().cost.toFixed(2)} 토큰(새로, 저장하며, 다시, 씀) ${Object.values(m.total().used)[0].join(" ")}`);
}
