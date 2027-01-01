// AI 명령(claude, codex)을 띄우고 한 줄에 하나씩 나오는 기록을 받는 단 한 곳. 넘겨주는 환경 변수도 여기서만 정한다: GitHub 토큰은 없다.
import { spawn } from "node:child_process";

const PASS = ["PATH", "HOME", "USER", "LANG", "TMPDIR", "RUNNER_TEMP", "VIRTUAL_ENV", "CI"];

/** each(기록, 멈추기)는 기록 하나마다 부르고, 참을 내면 모아 둔다. → { code: 끝 코드(우리가 멈췄으면 null), events, err: 오류 글의 끝 } */
export const start = (bin, args, prompt, { cwd = process.cwd(), minutes, pass = [], set = {}, each }) => new Promise((done) => {
  const env = { ...Object.fromEntries([...PASS, ...pass].filter((k) => process.env[k]).map((k) => [k, process.env[k]])), ...set };
  const p = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] }), events = []; let rest = "", err = "", cut = false;
  const stop = () => { cut = true; p.kill("SIGTERM"); }, timer = setTimeout(stop, minutes * 60_000);
  p.stdout.on("data", (d) => {
    const lines = (rest + d).split("\n"); rest = lines.pop();
    for (const l of lines) { let e; try { e = JSON.parse(l); } catch { continue; } if (e && each(e, stop)) events.push(e); }   // JSON이 아닌 줄은 넘긴다
  });
  p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
  p.on("error", (e) => { err = e.message; });
  p.on("close", (code) => { clearTimeout(timer); done({ code: cut ? null : code ?? 1, events, err }); });
  p.stdin.on("error", () => {});
  p.stdin.end(prompt);
});
