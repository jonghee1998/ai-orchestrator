// 2.266.0 짧은 길의 두 번째 검수를 첫 검수와 동시에 돌리고, 끝나기를 기다렸다가 남김없이 끈다(engine-claude-review.yml).
//   start: 뒤에서 claude를 시작하고 바로 돌아온다. 이 단계에는 GitHub 토큰을 주지 않는다.
//   wait:  끝나기를 기다린 뒤, 남은 프로세스를 모두 끄고(--all: 러너에서만) 기록을 second.json으로 모은다. 여기에도 토큰을 주지 않는다.
// 토큰을 가진 단계(주간 기록·판정 올리기)는 첫 검수(액션이 제 토큰을 받음, 전과 같음) 말고는 모두 wait 뒤에 둔다 — 같은 러너에서 도는 AI가 다른 프로세스의 환경변수를 읽을 수 있기 때문이다.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { events } from "./limit.mjs";

const MARK = "ORCH_SECOND_REVIEW";
const files = (dir) => Object.fromEntries(["started", "done", "jsonl", "err", "json"].map((k) => [k, path.join(dir, `second.${k}`)]));
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };

// ARGS는 워크플로가 쓴 인자 글이라 셸이 따옴표를 풀게 한다(첫 검수의 claude_args와 같은 글). 10분이 넘으면 끊는다.
const SCRIPT = `eval "timeout 600 ~/.orch-cli/claude/bin/claude -p $ARGS --output-format stream-json --verbose" < "$RUNNER_TEMP/second-prompt.md" > "$RUNNER_TEMP/second.jsonl" 2> "$RUNNER_TEMP/second.err"
echo $? > "$RUNNER_TEMP/second.done"`;

/** 지금 도는 프로세스들. 번호는 다시 쓰이므로 시작한 때(born)까지 같아야 같은 프로세스다. */
const owner = (dir) => { try { return fs.statSync(dir).uid; } catch { return null; } };
function list(proc, uidOf = owner) {
  let ids = [];
  try { ids = fs.readdirSync(proc).filter((d) => /^\d+$/.test(d)); } catch { return []; }
  return ids.flatMap((id) => {
    const stat = read(path.join(proc, id, "stat")), at = stat.lastIndexOf(")"), v = stat.slice(at + 2).split(" ");
    if (at < 0 || v[0] === "Z") return [];
    return [{ pid: Number(id), ppid: Number(v[1]), born: v[19], uid: uidOf(path.join(proc, id)), marked: read(path.join(proc, id, "environ")).split("\0").includes(`${MARK}=1`) }];
  });
}
const key = (p) => `${p.pid}:${p.born}`;

export function start(env = process.env) {
  const f = files(env.RUNNER_TEMP), before = list("/proc").map(key);
  const p = spawn("bash", ["-c", SCRIPT], { detached: true, stdio: "ignore", env: { ...env, [MARK]: "1" } });
  fs.writeFileSync(f.started, JSON.stringify({ pid: p.pid, before }));
  p.unref();
  return p.pid;
}

/**
 * 둘째 검수가 남긴 프로세스: 표시를 물려받은 것과 그 아래 것(명령마다 세션을 새로 여는 CLI라 묶음 번호만으로는 다 못 끈다).
 * before(시작 전에 있던 것)를 주면, 그 뒤 새로 생긴 같은 사용자의 프로세스도 모두 — 환경을 비우고 부모까지 끝난 것은 이것으로만 잡힌다.
 * 러너에서는 이때 새로 생긴 것이 두 검수의 것뿐이다(나와 내 부모들은 뺀다). 남의 프로세스가 있는 컴퓨터에서는 before를 주지 않는다.
 */
export function leftovers(root, { before = null, proc = "/proc", self = process.pid, uidOf } = {}) {
  const all = list(proc, uidOf), by = new Map(all.map((p) => [p.pid, p])), keep = new Set(), old = before && new Set(before), uid = by.get(self)?.uid;
  for (let p = by.get(self); p && !keep.has(p.pid); p = by.get(p.ppid)) keep.add(p.pid);
  const got = new Set(all.filter((p) => p.pid === root || p.marked || (old && p.uid === uid && !old.has(key(p)))).map((p) => p.pid));
  for (let n = -1; n !== got.size;) { n = got.size; for (const p of all) if (got.has(p.ppid)) got.add(p.pid); }
  return [...got].filter((pid) => !keep.has(pid));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 첫 검수가 이미 막았으면 2분만 더 기다리고(어차피 고침), 아니면 판정이 나올 때까지 기다린다. 시작하지 못했으면 바로 돌아온다. */
export async function wait(env = process.env, { failMs = 120_000, passMs = 650_000, stepMs = 2000, all = false } = {}) {
  const f = files(env.RUNNER_TEMP);
  let from; try { from = JSON.parse(read(f.started)); } catch { return { started: false }; }
  const find = () => leftovers(from.pid, { before: all ? from.before : null });
  let first = null;
  try { first = JSON.parse(read(".orch/REVIEW.json")).verdict; } catch { /* 판정 없음 */ }
  const end = Date.now() + (first === "FAIL" ? failMs : passMs);
  while (!fs.existsSync(f.done) && Date.now() < end) await sleep(stepMs);
  const code = read(f.done).trim() || null;
  let left = find();
  for (let i = 0; left.length && i < 50; i++) {
    for (const pid of left) { try { process.kill(pid, "SIGKILL"); } catch { /* 이미 끝남 */ } }
    await sleep(100);
    left = find();
  }
  fs.writeFileSync(f.json, JSON.stringify(events(read(f.jsonl))));   // 끊겨서 잘린 줄은 건너뛴다
  return { started: true, code, left: left.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "start") console.log(`두 번째 검수를 뒤에서 시작 (pid ${start()})`);
  else if (process.argv[2] === "wait") {
    const r = await wait(process.env, { all: process.argv[3] === "--all" });
    console.log(r.started ? `두 번째 검수 종료 코드: ${r.code ?? "없음(기다리다 끔)"}` : "두 번째 검수를 시작하지 못함");
    if (r.started) console.log(read(files(process.env.RUNNER_TEMP).err).slice(0, 500));
    if (r.left) { console.log(`::error::두 번째 검수의 프로세스 ${r.left}개를 끄지 못함`); process.exit(1); }
  } else { console.error("usage: second-review.mjs start|wait [--all]"); process.exit(2); }
}
