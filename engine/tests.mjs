#!/usr/bin/env node
// 바뀐 것과 이어진 시험을 돌리는 단 하나의 길. 만드는 AI와 프로그램 확인이 이것을 부른다(검수는 부르지 않는다: 여기를 통과한 것만 검수로 간다).
//   node tests.mjs            바뀐 파일과 이어진 시험
//   node tests.mjs 파일...    그 시험만
// 어떻게 돌리는지(동시에 돌릴지 포함)는 그 저장소의 `npm test`에서 읽는다. 거기 없는 시험(DB가 있어야 하는 것 등)은 자동 검사의 몫이다.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const MINUTES = 8;
const ONE_THREAD = { OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1", MKL_NUM_THREADS: "1" };   // 갈래끼리 CPU를 다투지 않게

/** `npm test`를 풀어 시험 도구마다 { tool, flags, globs 또는 dirs }. */
export function runners(pkg) {
  const open = (cmd, depth = 0) => (depth > 4 ? cmd : cmd.replace(/npm run (?:-s )?([\w:-]+)/g, (_, k) => open(pkg.scripts?.[k] ?? "", depth + 1)));
  return open(pkg.scripts?.test ?? "").split(/&&|;/).flatMap((part) => {
    if (part.includes("$(")) return [];   // 실행해 봐야 아는 목록은 여기서 못 고른다(자동 검사의 몫)
    const words = (part.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, ""));
    const node = words.indexOf("--test"), py = words.indexOf("pytest");
    if (words[0] === "node" && node > 0) return [{ tool: "node", flags: words.slice(1, node), globs: words.slice(node + 1).filter((w) => /\*/.test(w) && !/[()$|]/.test(w)) }];
    if (py < 0) return [];
    const rest = words.slice(py + 1), dirs = rest.filter((w, i) => !w.startsWith("-") && !/^-[nkmp]$/.test(rest[i - 1] ?? ""));
    return [{ tool: "pytest", flags: rest.filter((w) => !dirs.includes(w) && w !== "-q"), dirs }];
  });
}
const covers = (r, f) => (r.tool === "node"
  ? !f.endsWith(".py") && r.globs.some((g) => path.matchesGlob(f, g))
  : f.endsWith(".py") && (!r.dirs.length || r.dirs.some((d) => f === d || f.startsWith(d.replace(/\/?$/, "/")))));

const RUNS = /(^|\/)test_[^/]+\.py$|_test\.py$|\.(test|spec)\.[a-z]+$/;   // 시험 폴더의 도우미는 시험이 아니라 코드다
const lit = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 그 파일을 부르거나 읽는 글. 이름만 같은 낱말은 아니다: 파이썬은 '폴더.이름'이나 import(`__init__.py`를 부르는 이름은 그 폴더), 나머지는 '이름.확장자'나 확장자 없는 import. */
const calls = (f) => {
  const { name, base, dir } = path.parse(f.replace(/\/__init__\.py$/, ".py")), n = lit(name), up = lit(path.basename(dir));
  if (!f.endsWith(".py")) return new RegExp(`(^|[^\\w])${lit(base)}($|[^\\w])|/${n}["'\`]`);
  return new RegExp([`^\\s*(import|from) ${n}\\b`, ...(up ? [`\\b${up}[./]${n}\\b`, `\\b${up} import (\\([^)]*|[^\\n]*)\\b${n}\\b`] : [])].join("|"), "m");
};
/** 바뀐 시험 파일과, 바뀐 코드를 부르거나 읽는 시험 파일. 바뀐 시험이 먼저다. */
export function linked(files, cwd) {
  const all = execFileSync("git", ["ls-files", "-c", "-o", "--exclude-standard"], { cwd, encoding: "utf8", maxBuffer: 1 << 26 }).split("\n")
    .filter((f) => RUNS.test(f) && /\.(m?[jt]sx?|cjs|py)$/.test(f) && fs.existsSync(path.join(cwd, f)));
  const code = files.filter((f) => !RUNS.test(f) && /\.(m?[jt]sx?|py|css|sql)$/.test(f)).map(calls);
  const says = (t) => { const text = fs.readFileSync(path.join(cwd, t), "utf8"); return code.some((c) => c.test(text)); };
  return [...all.filter((t) => files.includes(t)), ...all.filter((t) => !files.includes(t) && says(t))];
}

/** 긴 출력에서 실패한 곳만. */
export function tail(text, max = 2500) {
  const lines = String(text).replace(/\x1b\[[\d;]*m/g, "").split("\n").filter((l) => l.trim());
  const bad = lines.flatMap((l, i) => (/not ok|✖|AssertionError|\bError:|FAILED|error TS|❌|##\[error\]/.test(l) ? lines.slice(Math.max(0, i - 1), i + 7) : []));
  return [...new Set(bad.length ? bad : lines.slice(-30))].join("\n").slice(0, max);
}

/** 출력에서 실패한 시험의 이름(pytest, node). 하나도 못 찾으면 빈 목록. */
export function failures(text) {
  const clean = String(text).replace(/\x1b\[[\d;]*m/g, ""), names = new Set();
  for (const [, a, b, c] of clean.matchAll(/^\s*(?:(?:FAILED|ERROR) (\S+\.py\S*.*?)(?: - .*)?|not ok \d+ - (.+?)|✖ (.+?)(?: \([\d.]+m?s\))?)\s*$/gm)) if ((a ?? b ?? c) !== "failing tests:") names.add(a ?? b ?? c);
  return [...names];
}

/** → { failed: [실패한 시험마다 글 하나. 첫 글에 기록이 붙는다], open: [끝까지 못 본 시험 파일] }. 동시에 돌려 실패한 것을 혼자 다시 돌려 통과시키지 않는다. */
export function runTests(tests, cwd, minutes = MINUTES) {
  const file = path.join(cwd, "package.json"), pkg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const failed = [], open = new Set(tests), end = Date.now() + minutes * 60_000;
  for (const r of runners(pkg)) {
    const mine = tests.filter((t) => covers(r, t));
    if (!mine.length) continue;
    const [cmd, args] = r.tool === "node" ? ["node", [...r.flags, "--test", ...mine]] : ["python3", ["-m", "pytest", "-q", ...r.flags, ...mine]];
    const env = { ...process.env, ...ONE_THREAD, CI: "1", READ_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "", NODE_TEST_CONTEXT: undefined };
    const run = (c, a) => spawnSync(c, a, { cwd, encoding: "utf8", timeout: Math.max(1000, end - Date.now()), maxBuffer: 1 << 26, env });
    let x = run(cmd, args);
    if (x.status && /Cannot find (package|module)/.test(x.stdout + x.stderr) && !fs.existsSync(path.join(cwd, "node_modules"))) { run("npm", ["ci", "--no-audit", "--no-fund"]); x = run(cmd, args); }   // 파이썬 일이라 미리 안 깐 부품을 쓰는 시험
    if (x.error?.code === "ETIMEDOUT") continue;
    for (const t of mine) open.delete(t);
    if (x.status !== 0) {
      const text = `${x.stdout}\n${x.stderr}`, [first = "이어진 테스트가 실패해요", ...rest] = failures(text).map((f) => `테스트 실패: ${f}`);
      failed.push(`${first}\n${tail(text)}`, ...rest);
    }
  }
  return { failed, open: [...open] };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const cwd = process.cwd(), git = (...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).split("\n").filter(Boolean);
  const asked = process.argv.slice(2), base = git("merge-base", "HEAD", "origin/main")[0];
  const picked = asked.length ? asked : linked([...new Set([...git("diff", "--name-only", base), ...git("ls-files", "-o", "--exclude-standard")])], cwd);
  const t0 = Date.now(), { failed, open } = runTests(picked, cwd);
  console.log(failed.length ? failed.join("\n\n") : `실패 없음(${picked.length - open.length}개 파일, ${Math.round((Date.now() - t0) / 1000)}초)`);
  if (open.length) console.log(`아직 안 끝남(자동 검사가 끝까지 봄): ${open.join(", ")}`);
  process.exit(failed.length ? 1 : 0);
}
