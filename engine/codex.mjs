// Codex를 명령줄로 부른다. 검수만 한다: 저장소 폴더 안에만 쓸 수 있고 네트워크는 없다.
//   node codex.mjs login   Actions 캐시에서 꺼낸 암호화된 로그인을 푼다. FRESH=true면 풀어 두는 대신, 낡았으면 새로 받아 다시 잠근다(출력 changed).
//                          PHONE=true면 휴대폰으로 승인받아 처음부터 로그인한다(호출 파일을 phase=login으로 부름).
// 로그인을 새로 받는 곳은 한 번에 하나만 도는 desk뿐이다. 두 자리가 동시에 새로 받으면 서로를 무효로 만든다. 검수는 꺼내 쓰기만 한다.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { keep } from "./meter.mjs";

const HOME = path.join(os.homedir(), ".codex"), AUTH = path.join(HOME, "auth.json"), LOCKED = path.join(os.homedir(), ".orch", "codex-auth.enc");
/** 로그인을 새로 받는 나이(일). Codex는 8일이 지나면 스스로 새로 받으려 하므로 그 전에 받아 둔다. */
export const LOGIN_DAYS = 5;
/** 얼마나 깊이 생각하나(Codex의 말로). */
export const EFFORT = "medium";
const PASS = ["PATH", "HOME", "USER", "LANG", "TMPDIR", "RUNNER_TEMP", "VIRTUAL_ENV", "CI"];

/** app-server에 하나 묻는다. */
export const ask = (method, params = {}, { bin = "codex", ms = 45_000 } = {}) => new Promise((done) => {
  const p = spawn(bin, ["app-server"], { stdio: ["pipe", "pipe", "ignore"] }), say = (m) => p.stdin.write(`${JSON.stringify(m)}\n`);
  const end = (v) => { clearTimeout(timer); p.kill(); done(v); }, timer = setTimeout(() => end(null), ms); let rest = "";
  p.on("error", () => end(null)); p.stdin.on("error", () => {});
  p.stdout.on("data", (d) => {
    const lines = (rest + d).split("\n"); rest = lines.pop();
    for (const l of lines) {
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (m.id === 0) { say({ method: "initialized" }); say({ id: 1, method, params }); } else if (m.id === 1) end(m.result ?? null);
    }
  });
  say({ id: 0, method: "initialize", params: { clientInfo: { name: "orch", title: "orch", version: "3" } } });
});

/** 다 찬 한도가 풀리는 때(ms). 다 찬 것이 없으면 null. */
export function resetOf(limits, now = Date.now()) {
  const full = [limits?.rateLimits?.primary, limits?.rateLimits?.secondary].filter((w) => w?.usedPercent >= 100 && w.resetsAt * 1000 > now).map((w) => w.resetsAt * 1000);
  return full.length ? Math.max(...full) : null;
}
const SHUT = [[/usage limit|rate limit|quota|too many requests/i, "사용량 한도"], [/unauthori[sz]ed|401|log ?in|refresh token|access token/i, "로그인 안 됨"]];
/** 실행 기록 → { ok, session, shut: 막힌 까닭, tokens } */
export function readRun(events, code) {
  const out = { ok: code === 0, session: null, shut: "", tokens: 0 }, said = [];
  for (const e of events) {
    if (e.type === "thread.started") out.session = e.thread_id;
    if (e.type === "turn.completed") out.tokens += (e.usage?.input_tokens ?? 0) + (e.usage?.output_tokens ?? 0);
    if (e.type === "error" || e.type === "turn.failed") said.push(e.message ?? e.error?.message ?? "");
  }
  if (!out.ok && code !== null) out.shut = SHUT.find(([re]) => re.test(said.join("\n")))?.[1] ?? "실행 실패";   // code가 null이면 시간이 다 돼 우리가 멈춘 것
  return out;
}

let held = [];   // 이 자리에서 풀어 본 로그인 값
const values = (x) => (typeof x === "string" ? [x] : Object.values(x ?? {}).flatMap(values));
/** 자리 밖으로 나가는 글에서 로그인 값을 가린다. 16자만 겹쳐도 가린다. */
export const mask = (text, secrets = held) => (secrets.length ? text.replace(/[\w.+/=-]{16,}/g, (run) => (Array.from({ length: run.length - 15 }, (_, i) => run.slice(i, i + 16)).some((x) => secrets.some((s) => s.includes(x))) ? "(가림)" : run)) : text);

/** claude()와 같은 모양으로 부르고 답한다. */
export function codex(mode, prompt, { model, resume, minutes, cwd = process.cwd(), bin = "codex" } = {}) {
  if (mode !== "review") throw new Error("Codex는 검수만 한다");
  if (!fs.existsSync(AUTH)) return Promise.resolve({ ok: false, session: null, shut: "로그인 안 됨" });
  held = values(JSON.parse(fs.readFileSync(AUTH, "utf8")));
  const env = Object.fromEntries(PASS.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  const args = ["exec", ...(resume ? ["resume", resume] : ["-s", "workspace-write"]), "--json", "--skip-git-repo-check", "-m", model, "-c", `model_reasoning_effort="${EFFORT}"`, ...(resume ? ["-c", 'sandbox_mode="workspace-write"'] : []), "-"];
  return new Promise((done) => {
    const p = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] }), events = []; let rest = "", err = "", cut = false;
    const timer = setTimeout(() => { cut = true; p.kill("SIGTERM"); }, minutes * 60_000);
    p.stdout.on("data", (d) => {
      const lines = (rest + d).split("\n"); rest = lines.pop();
      for (const l of lines) try { const e = JSON.parse(l); events.push(e); if (e.type === "item.completed") console.log(`[codex] ${e.item?.type}`); } catch { /* JSON이 아닌 줄 */ }
    });
    p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    p.on("error", (e) => { err = e.message; });
    p.on("close", async (code) => {
      clearTimeout(timer); const r = readRun(events, cut ? null : code ?? 1);
      keep({ total: () => ({ cost: 0, tokens: r.tokens, week: null }) });
      console.log(`[codex] 끝 코드 ${code} 토큰 ${Math.round(r.tokens / 1000)}천 ${r.shut} ${r.ok ? "" : mask(err).slice(-200)}`);
      done({ ...r, cut, until: r.shut === "사용량 한도" ? resetOf(await ask("account/rateLimits/read", {}, { bin })) ?? Date.now() + 30 * 60_000 : null });   // 풀리는 때를 못 읽으면 30분 뒤에 다시
    });
    p.stdin.on("error", () => {});
    p.stdin.end(prompt);
  });
}
/** 풀어 둔 로그인을 지운다: 다른 AI가 볼 까닭이 없다. 내 컴퓨터의 로그인은 건드리지 않는다. */
export const logout = () => { if (process.env.GITHUB_ACTIONS) fs.rmSync(HOME, { recursive: true, force: true }); };

const BIN = path.join(os.homedir(), ".orch-codex/bin/codex");
const install = () => fs.existsSync(BIN) || spawnSync("npm", ["i", "-g", "--prefix", path.join(os.homedir(), ".orch-codex"), `@openai/codex@${process.env.CODEX_CLI}`]);
const old = () => { try { return Date.now() - Date.parse(JSON.parse(fs.readFileSync(AUTH, "utf8")).last_refresh) > LOGIN_DAYS * 864e5; } catch { return true; } };
/** 휴대폰으로 승인받는 로그인. 주소와 코드만 보여 주고(say) 승인을 기다린다. → 됐나 */
export const approve = (say, { bin = BIN, minutes = 15 } = {}) => new Promise((done) => {
  const p = spawn(bin, ["login", "--device-auth"], { stdio: ["ignore", "pipe", "pipe"] }), timer = setTimeout(() => p.kill(), minutes * 60_000); let text = "", said = false;
  const read = (d) => {
    text += String(d).replace(/\x1b\[[0-9;]*m/g, "");
    const url = /https:\/\/\S+/.exec(text)?.[0], code = /\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/.exec(text)?.[0];
    if (url && code && !said) { said = true; say(url, code); }
  };
  p.stdout.on("data", read); p.stderr.on("data", read);
  p.on("error", () => { clearTimeout(timer); done(false); }); p.on("close", (c) => { clearTimeout(timer); done(c === 0); });
});
const crypt = (from, to, open) => spawnSync("openssl", ["enc", ...(open ? ["-d"] : ["-salt"]), "-aes-256-cbc", "-pbkdf2", "-iter", "200000", "-pass", "env:CODEX_AUTH_KEY", "-in", from, "-out", to]).status === 0;
async function login() {
  const out = (o) => fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(o).map(([k, v]) => `${k}=${v}\n`).join(""));
  process.umask(0o077); fs.mkdirSync(HOME, { recursive: true });
  if (process.env.PHONE === "true") {
    if (!process.env.CODEX_AUTH_KEY) throw new Error("저장소에 비밀값 CODEX_AUTH_KEY가 없어 로그인을 잠가 둘 수 없음");
    install(); fs.mkdirSync(path.dirname(LOCKED), { recursive: true });
    const changed = await approve((url, code) => { console.log(`::notice title=Codex 로그인::휴대폰에서 ${url} 을 열고 코드 ${code} 를 넣어 주세요(15분 안에)`); }) && crypt(AUTH, LOCKED, false);
    logout(); out({ changed }); if (!changed) throw new Error("Codex 로그인을 못 마침. 다시 실행해 주세요");
    return console.log("Codex 로그인을 마침");
  }
  const open = !!process.env.CODEX_AUTH_KEY && fs.existsSync(LOCKED) && crypt(LOCKED, AUTH, true);
  if (!open) { logout(); console.log("Codex 로그인 없음: 검수는 Claude가 본다"); return out({ changed: false }); }
  if (process.env.FRESH !== "true") { install(); return fs.appendFileSync(process.env.GITHUB_PATH, `${path.dirname(BIN)}\n`); }
  let changed = false;
  if (old()) {
    install(); const r = await ask("account/read", { refreshToken: true }, { bin: BIN });
    changed = !old() && crypt(AUTH, LOCKED, false);
    console.log(changed ? "Codex 로그인을 새로 받음" : `::warning::Codex 로그인을 새로 받지 못함(${r ? "그대로임" : "거절됨"}). orch를 phase=login으로 돌려 다시 로그인해야 할 수 있음`);
  } else console.log("Codex 로그인이 살아 있음");
  logout(); out({ changed });
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href && process.argv[2] === "login") await login();
