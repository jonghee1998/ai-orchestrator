// AI 명령(claude, codex)을 띄우고 한 줄에 하나씩 나오는 기록을 받는 단 한 곳. 넘겨주는 환경 변수도 여기서만 정한다: GitHub 토큰은 없다.
import { spawn } from "node:child_process";

const PASS = ["PATH", "HOME", "USER", "LANG", "TMPDIR", "RUNNER_TEMP", "VIRTUAL_ENV", "CI"];
const LAST = 5000;   // 끄라고 한 뒤, 또는 끝난 뒤 남은 출력을 기다리는 시간

/** AI가 일을 못 하게 막힌 것 모두(실행 결과의 shut). 어느 회사든 이 가운데 하나로 답한다. */
export const SHUT = { limit: "사용량 한도", login: "로그인 안 됨", none: "실행 실패" };
/** 한도가 찬 곳이 여럿이면 먼저 풀리는 때: 그때부터 그 회사가 이어서 할 수 있다. */
export const soonest = (...times) => { const l = times.filter(Boolean); return l.length ? Math.min(...l) : null; };

/** JSON을 한 줄에 하나씩 내는 명령의 출력을 읽는다. JSON이 아닌 줄은 넘긴다. */
export function readLines(stream, each) {
  let rest = "";
  stream.on("data", (d) => {
    const lines = (rest + d).split("\n"); rest = lines.pop();
    for (const l of lines) { let e; try { e = JSON.parse(l); } catch { continue; } if (e) each(e); }
  });
}
/** each(기록)는 기록 하나마다 부르고, 참을 내면 모아 둔다. → { code: 끝 코드(우리가 멈췄으면 null), events, err: 오류 글의 끝 } */
export const start = (bin, args, prompt, { cwd = process.cwd(), minutes, pass = [], set = {}, each }) => new Promise((done) => {
  const env = { ...Object.fromEntries([...PASS, ...pass].filter((k) => process.env[k]).map((k) => [k, process.env[k]])), ...set };
  const p = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] }), events = []; let err = "", cut = false;
  const end = (code) => { clearTimeout(timer); p.stdout.destroy(); p.stderr.destroy(); done({ code: cut ? null : code ?? 1, events, err }); };
  const timer = setTimeout(() => { cut = true; p.kill("SIGTERM"); setTimeout(() => p.kill("SIGKILL"), LAST).unref(); }, minutes * 60_000);
  readLines(p.stdout, (e) => { if (each(e)) events.push(e); });
  p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
  p.on("error", (e) => { err = e.message; });
  p.on("close", end); p.on("exit", (code) => setTimeout(end, LAST, code).unref());   // AI가 띄워 둔 것이 출력을 물고 있으면 close가 안 온다. 기다리다 자리의 시간이 다 되면 만든 것이 사라진다
  p.stdin.on("error", () => {});
  p.stdin.end(prompt);
});
