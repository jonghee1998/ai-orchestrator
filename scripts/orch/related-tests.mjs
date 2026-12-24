#!/usr/bin/env node
// 2.252.0 [시간·토큰]: 이번 작업이 바꾼 파일과 이어진 테스트만 돌리고 실패한 것만 짧게 보여 주는 도구. 구현·고치기 AI가 전체 테스트 대신 쓴다.
// 계기(12-22~24 구현·고치기 기록): 허브는 한 번 만들 때 전체 `npm test`를 평균 2.2번(2분 23초), 한 번 고칠 때 2.4번 돌렸다. 같은 전체 테스트를 PR을 열면 CI가 같은 커밋에서
// 또 돌린다. 사용자 12-25 "검증할때도 무작정 전체 테스트 돌리거나 하면 시간 오래걸리고 토큰 살살녹잖아". 전체 확인은 CI가 한 번 하고(합치기 조건은 그대로) 작업 중에는 이 도구를 쓴다.
//   node <엔진>/related-tests.mjs [테스트 파일 …]   파일을 주면 그것만. 안 주면 고른다. 끝값: 모두 통과 0, 하나라도 실패·못 돎 1
// 고르는 순서: 바꾼 테스트 → 바꾼 파일과 이름이 같은 테스트 → 바꾼 파일을 이름·경로로 읽는 테스트(여럿을 읽는 것, 작은 것 먼저). 최대 MAX_FILES개, 나머지는 이름만 알린다(CI가 돌림).
// 같이 하는 것: 타입 검사(package.json의 typecheck), tsconfig.test.json이 있으면 .test.ts 빌드, 파이썬은 pytest. 재발 방지: related-tests.test.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isTestPath, isNodeTest } from "./test-files.mjs";
import { testsReferencing, buildTsTests, TS_BUILD_DIR } from "./pm-preflight.mjs";
import { shellSegments, splitsPytest, START_FILE } from "./ci-shape.mjs";

export const MAX_FILES = 15;
export const OUT_MAX = 6000;
/** 이보다 큰 테스트 파일(흐름 전체 시험 등, 몇 분)은 바꾼 것일 때만 돌린다. 나머지는 CI. */
export const MAX_BYTES = 250_000;

const base = (f) => path.posix.basename(f);
/** 파일 이름에서 확장자와 test 표시를 뗀 몸통. a/b.test.mjs → b, test_x.py → x */
const stem = (f) => base(f).replace(/\.[cm]?[jt]sx?$|\.py$/i, "").replace(/\.(test|spec)$/i, "").replace(/^test_|_test$/g, "");

/** 파이썬 글이 가져다 쓰는 모듈 이름들(`import a.b`, `from a.b import (c, d)`, `from . import c`, 글자로 적은 `"a.b.c"` — patch·import_module). pkg: 그 파일이 든 폴더의 이름 조각. */
function pyImports(text, pkg) {
  const out = new Set(), names = (s) => s.replace(/#[^\n]*/g, "").replace(/[()\\]/g, " ").split(",").map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
  for (const [, dots, mod, list] of text.matchAll(/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]*(\([^)]*\)|(?:[^\n\\]|\\\r?\n)*)/gm)) {
    const at = [...(dots ? pkg.slice(0, pkg.length - dots.length + 1) : []), ...(mod ? [mod] : [])].join(".");
    if (at) out.add(at);
    for (const n of names(list)) out.add(at ? `${at}.${n}` : n);
  }
  for (const [, list] of text.matchAll(/^[ \t]*import[ \t]+([^\n]+)/gm)) for (const n of names(list)) out.add(n);
  for (const [, q] of text.matchAll(/["']((?:\w+\.)+\w+)["']/g)) out.add(q);
  for (const m of [...out]) { const p = m.split("."); for (let k = p.length - 1; k > 0; k--) out.add(p.slice(0, k).join(".")); }   // 안쪽 모듈을 쓰면 꾸러미(__init__)도 읽는다
  return out;
}

/** 바뀐 파이썬 모듈을 가져다 쓰는 테스트. 파일 이름 글자(`http.py`)로는 `from quant.ingest.http import x`를 못 찾는다. conftest는 이름으로 부르지 않아 CI에 맡긴다. */
function readers(src, files, read) {
  const mods = src.filter((f) => /\.py$/.test(f) && base(f) !== "conftest.py").map((f) => ({ parts: f.replace(/(\/__init__)?\.py$/, "").split("/"), helper: isTestPath(f) && !f.endsWith("__init__.py") })).filter((m) => m.parts.at(-1) !== "__init__");
  if (!mods.length) return [];
  // 전체 이름(a.b.c)이거나, 앞 폴더를 뺀 이름(src/를 경로에 넣는 저장소의 b.c). 한 마디짜리(http)는 표준 모듈과 섞이니 맨 위 파일과 테스트 도우미만.
  const want = new Set(mods.flatMap(({ parts, helper }) => parts.map((_, k) => parts.slice(k)).filter((p) => p.length > 1 || parts.length === 1 || helper).map((p) => p.join("."))));
  return files.filter((f) => isTestPath(f) && /\.py$/.test(f)).filter((f) => { try { return [...pyImports(String(read(f)), f.split("/").slice(0, -1))].some((m) => want.has(m)); } catch { return false; } });
}

const CODE = /\.d\.ts$|\.[cm]?[jt]sx?$/;
/** 돌릴 테스트인가. 테스트 폴더의 도우미(conftest.py·helpers.mjs·fixtures.ts)는 테스트가 아니다 — 돌리지 않고, 그것을 쓰는 테스트를 고른다. */
const runs = (f) => isTestPath(f) && (/\.py$/.test(f) ? /(^test_|_test\.py$)/.test(base(f)) : /\.(test|spec)\.[cm]?[jt]sx?$/i.test(f));

/** 바뀐 코드를 확장자 없이 가져다 쓰는 테스트(`from "./model"`, `@/lib/orch/model`, 폴더의 index). 파일 이름 글자로는 못 찾는다. */
function importers(src, files, read) {
  const want = new Set(src.filter((f) => CODE.test(f)).flatMap((f) => { const bare = f.replace(CODE, ""); return bare.endsWith("/index") ? [bare, bare.slice(0, -6)] : [bare]; }));
  if (!want.size) return [];
  return files.filter((t) => isTestPath(t) && CODE.test(t)).filter((t) => {
    let text = ""; try { text = String(read(t)); } catch { return false; }
    return [...text.matchAll(/\b(?:from|import|require|mock|(?:import|require)Actual)\b\s*(?:<[^>\n]*>)?\s*\(?\s*(?:\/\*.*?\*\/\s*)?["'`]([^"'`\n]+)["'`]/g)].some(([, spec]) => {
      const at = spec.startsWith(".") ? [path.posix.join(path.posix.dirname(t), spec)] : /^[@~]\//.test(spec) ? [`src/${spec.slice(2)}`, spec.slice(2)] : [spec];
      return at.some((p) => want.has(p.replace(CODE, "").replace(/\/$/, "")));
    });
  });
}

/**
 * 돌릴 테스트와 CI에 맡길 테스트.
 * @param changed 바뀐 파일, files 저장소의 파일, read(파일)→글, size(파일)→바이트
 * @returns {{run: string[], left: string[]}}
 */
export function pickTests(changed, files, read, size = () => 0, max = MAX_FILES) {
  // 도우미를 import가 아니라 파일 이름으로 읽는 테스트(6글자 미만 이름은 너무 흔해 뺀다)
  const named = (help) => { const want = help.map(base).filter((b) => b.length >= 6); return want.length ? files.filter(runs).filter((t) => { try { const s = String(read(t)); return want.some((b) => s.includes(b)); } catch { return false; } }) : []; };
  const src = changed.filter((f) => !runs(f)), all = [...changed.filter((f) => runs(f) && files.includes(f)), ...readers(src, files, read), ...testsReferencing(changed, files, read), ...importers(src, files, read), ...named(src.filter(isTestPath))].filter(runs);
  const stems = new Set(src.map(stem).filter((s) => s.length > 2 && s !== "index"));
  const rank = (t) => (changed.includes(t) ? 0 : stems.has(stem(t)) ? 1 : 2);
  const hits = (t) => { let s = ""; try { s = String(read(t)); } catch { /* 못 읽음 */ } return src.filter((f) => s.includes(base(f))).length; };
  const same = files.filter((f) => runs(f) && stems.has(stem(f)));
  const rows = [...new Set([...all, ...same])].map((t) => ({ t, r: rank(t), h: rank(t) === 2 ? hits(t) : 0, z: size(t) }))
    .sort((a, b) => a.r - b.r || b.h - a.h || a.z - b.z || (a.t < b.t ? -1 : 1));
  // 바꾼 테스트는 상한과 상관없이 모두
  const run = rows.filter((x) => x.r === 0), rest = rows.filter((x) => x.r !== 0), small = rest.filter((x) => x.z <= MAX_BYTES).slice(0, Math.max(0, max - run.length));
  run.push(...small);
  return { run: run.map((x) => x.t), left: rest.filter((x) => !small.includes(x)).map((x) => x.t) };
}

/** 저장소의 테스트 명령이 node에 주는 깃발(타입 벗기기·준비 파일)을 그대로 쓴다. */
export function nodeFlags(scripts = {}) {
  const out = [];
  for (const cmd of Object.entries(scripts).filter(([k]) => /^test(:|$)/.test(k)).sort(([a], [b]) => (a === "test" ? -1 : b === "test" ? 1 : 0)).map(([, v]) => String(v))) {
    for (const seg of shellSegments(cmd)) {
      const a = seg.words.map((x) => x.text), at = a.indexOf("node");
      if (at < 0 || !a.includes("--test")) continue;
      for (let i = at + 1; i < a.length; i++) {
        if (/^--(experimental-|no-warnings|test-timeout=|import=)/.test(a[i]) && !/^--experimental-(test-coverage|loader)/.test(a[i])) out.push(a[i]);
        else if (a[i] === "--import" && a[i + 1]) out.push("--import", a[++i]);
      }
      return out;
    }
  }
  return out;
}

/** 긴 출력은 앞(첫 실패)과 끝을 남긴다. */
export const clip = (s, max = OUT_MAX) => (s.length <= max ? s : `${s.slice(0, Math.floor(max * 0.7))}\n… (가운데 ${s.length - max}자 줄임) …\n${s.slice(-Math.floor(max * 0.3))}`);

/** node dot 보고의 점 줄을 빼고 실패 글만. 저장소 밖 호출 자취(node:internal)도 뺀다. */
export const failuresOnly = (s) => { const i = s.indexOf("Failed tests:"); return (i >= 0 ? s.slice(i) : s).split("\n").filter((l) => !/^\s+at .*\(?node:internal/.test(l) && !/^[.X]+$/.test(l.trim())).join("\n").trim(); };

const run = (cmd, args, cwd, env, timeout) => new Promise((done) => {
  const p = spawn(cmd, args, { cwd, timeout, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; if (s === p.stderr) err += d; });
  p.on("error", (e) => done({ ok: false, out: `${cmd} 실행 못 함: ${e.message}`, err: "" }));
  p.on("close", (code) => done({ ok: code === 0, code, out, err }));
});

/** 불러오다 실패한 파일(없는 이름 import·맨 위 오류)은 dot 보고에 'test failed'만 남는다 → 그 파일만 바로 불러 오류 글을 받는다(5개까지). */
async function loadErrors(out, js, flags, cwd) {
  const bad = js.filter((f) => out.split(/^✖ /m).some((b) => b.startsWith(`${f} (`) && /\n\s*'test failed'/.test(b))).slice(0, 5);
  const got = await Promise.all(bad.map(async (f) => [f, await run(process.execPath, [...flags.filter((x) => !x.startsWith("--test")), f], cwd, {}, 30_000)]));
  return got.filter(([, r]) => r.err.trim()).map(([f, r]) => `\n\n${f}을 불러오다 난 오류:\n${clip(failuresOnly(r.err), 1500)}`).join("");
}

function changedFiles(cwd) {
  const git = (...a) => { try { return execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
  const lines = (s) => (s ?? "").split("\n").filter(Boolean);
  let start = "";
  try { start = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", START_FILE), "utf8").trim(); } catch { /* 엔진 작업이 아님 */ }
  const from = (start && git("rev-parse", "--verify", `${start}^{commit}`)) || git("merge-base", "HEAD", "origin/main") || "HEAD";
  const files = [...new Set([...lines(git("-c", "core.quotePath=false", "ls-files")), ...lines(git("-c", "core.quotePath=false", "ls-files", "--others", "--exclude-standard"))])].filter((f) => fs.existsSync(path.join(cwd, f)));
  const changed = [...new Set([...lines(git("-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", from)), ...lines(git("-c", "core.quotePath=false", "ls-files", "--others", "--exclude-standard"))])].filter((f) => !f.startsWith(".orch/"));
  return { files: files.filter((f) => !f.startsWith(".orch/")), changed };
}

export async function main(argv, cwd = process.cwd(), print = console.log) {
  const named = argv.filter((a) => !a.startsWith("-"));
  const { files, changed } = changedFiles(cwd);
  const read = (f) => fs.readFileSync(path.join(cwd, f), "utf8"), size = (f) => fs.statSync(path.join(cwd, f)).size;
  const { run: tests, left } = named.length ? { run: named, left: [] } : pickTests(changed, files, read, size);
  let pkg = {};
  try { pkg = JSON.parse(read("package.json")); } catch { /* 없음 */ }
  const jobs = [], skipped = [];
  if (pkg.scripts?.typecheck && !named.length) jobs.push(["타입 검사", run("npm", ["run", "-s", "typecheck"], cwd)]);
  const flags = nodeFlags(pkg.scripts), ts = tests.filter((t) => /\.(test|spec)\.tsx?$/.test(t)), node = tests.filter(isNodeTest);
  const strip = flags.some((f) => /strip-types|transform-types/.test(f));
  const built = strip ? { built: ts, left: [], error: null } : buildTsTests(cwd, ts);
  const could = strip ? ts : ts.filter((t) => /\.test\.tsx?$/.test(t) && !built.left.includes(t));   // 빌드해 돌린 것의 원래 파일(.spec.ts는 빌드하지 않음)
  if (built.error) jobs.push(["테스트 빌드", Promise.resolve({ ok: false, out: built.error })]);
  const js = [...node, ...built.built], py = tests.filter((t) => /\.py$/.test(t));
  if (js.length) jobs.push([`node 테스트 ${js.length}개 파일`, run(process.execPath, [...flags, "--test", "--test-reporter=dot", ...(flags.some((f) => f.startsWith("--test-timeout")) ? [] : ["--test-timeout=120000"]), ...js], cwd).then(async (r) => ({ ...r, out: failuresOnly(r.out) + (r.ok ? "" : await loadErrors(r.out, js, flags, cwd)) }))]);
  if (py.length) jobs.push([`파이썬 테스트 ${py.length}개 파일`, run("python3", ["-m", "pytest", "-q", "--tb=short", "--no-header", ...(splitsPytest(cwd) && py.length > 1 ? ["-n", "auto"] : []), ...py], cwd)]);
  skipped.push(...tests.filter((t) => !js.includes(t) && !py.includes(t) && !could.includes(t)));
  let ok = true;
  for (const [name, p] of jobs) {
    const r = await p;
    ok &&= r.ok;
    print(r.ok ? `✅ ${name} 통과` : `❌ ${name} 실패\n${clip(r.out.trim() || `(출력 없음, 끝값 ${r.code})`)}`);
  }
  fs.rmSync(path.join(cwd, TS_BUILD_DIR), { recursive: true, force: true });
  if (!jobs.length) print(tests.length ? "여기서 돌릴 수 있는 테스트가 없습니다." : "이어진 테스트가 없습니다.");
  // 조용히 넘어가면 확인한 것으로 안다 — 코드를 바꿨는데 고른 테스트가 없으면 말해 준다.
  const code = changed.filter((f) => !runs(f) && /\.(?:[cm]?[jt]sx?|py)$/.test(f));
  if (!named.length && !tests.length && !left.length && code.length) print(`⚠️ 바꾼 코드(${code.slice(0, 5).join(", ")}${code.length > 5 ? " …" : ""})와 이어진 테스트를 찾지 못했습니다. 확인할 테스트 파일을 직접 주거나(뒤에 이름을 붙임) 새로 씁니다.`);
  const rest = [...left, ...skipped];
  if (tests.length && (!named.length || skipped.length)) print(`돌린 것: ${tests.filter((t) => !skipped.includes(t)).join(", ") || "없음"}`);
  if (rest.length) print(`여기서 안 돌린 테스트 ${rest.length}개(CI가 돌림): ${rest.slice(0, 8).join(", ")}${rest.length > 8 ? " …" : ""}`);
  return ok && !(named.length && skipped.length) ? 0 : 1;   // 이름으로 준 것을 못 돌렸으면 확인한 것이 아니다
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
