#!/usr/bin/env node
// 2.258.1 [시간·토큰]: 이번 작업이 바꾼 파일의 관련 테스트만 돌리고 실패한 것만 짧게 보여 주는 도구. 구현·고치기 AI가 전체 테스트 대신 쓴다.
// 계기(12-22~24 구현·고치기 기록): 허브는 한 번 만들 때 전체 `npm test`를 평균 2.2번(2분 23초), 한 번 고칠 때 2.4번 돌렸다. 같은 전체 테스트를 PR을 열면 CI가 같은 커밋에서
// 또 돌린다. 사용자 12-25 "검증할때도 무작정 전체 테스트 돌리거나 하면 시간 오래걸리고 토큰 살살녹잖아". 전체 확인은 CI가 한 번 하고(합치기 조건은 그대로) 작업 중에는 이 도구를 쓴다.
//   node <엔진>/related-tests.mjs [테스트 파일 …]   파일을 주면 그것만. 안 주면 고른다. 끝값: 모두 통과 0, 하나라도 실패·못 돎 1
// 고르는 순서: 바꾼 테스트 → 바꾼 파일과 이름이 같은 테스트 → 바꾼 파일을 이름·경로로 읽는 테스트(여럿을 읽는 것, 작은 것 먼저). 최대 MAX_FILES개, 나머지는 이름만 알린다(CI가 돌림).
// 저장소의 `npm test`가 돌리는 범위 안에서만 고른다(DB가 있어야 도는 테스트 등은 이름만 알린다). 하나도 안 돌았으면 통과라고 하지 않는다.
// 같이 하는 것: 타입 검사(package.json의 typecheck), tsconfig.test.json이 있으면 .test.ts 빌드, 파이썬은 pytest. 재발 방지: related-tests.test.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isTestPath } from "./test-files.mjs";
import { testsReferencing } from "./pm-preflight.mjs";
import { testCommands, splitsPytest, startSha, canFollow } from "./ci-shape.mjs";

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

/**
 * 저장소의 `npm test`(testCommands가 읽은 것)가 그 테스트를 돌리는가. DB·브라우저가 있어야 도는 테스트처럼 일부러 뺀 것을 작업 중에 돌려 헛되이 실패하지 않게.
 * 빌드해 돌리는 저장소의 `a/x.test.ts`는 빌드한 이름(`<빌드 폴더>/x.test.js`)으로 본다 — 무늬(find -name)는 폴더와 상관없이 이름만 가린다.
 */
export function testRange(cmds) {
  const built = cmds.find((c) => c.kind === "build")?.out, of = (kind) => cmds.filter((c) => c.kind === kind);
  return (f) => (/\.py$/.test(f) ? of("pytest").some((c) => c.has(f)) : /\.tsx?$/.test(f) ? !!built && /\.test\.tsx?$/.test(f) && of("node").some((c) => c.has(`${built}/${base(f).replace(/\.tsx?$/, ".js")}`)) : of("node").some((c) => c.has(f)));
}

/** node --test는 받은 이름을 무늬로 읽는다 — `app/[id]/x.test.mjs`를 그대로 주면 0개가 돌고도 성공으로 끝난다. 무늬 글자를 글자 그대로 읽게 감싼다. */
export const literal = (f) => f.replace(/[[*?]/g, "[$&]");
/** 감싸도 그대로 못 읽는 이름(중괄호·역슬래시·`@(`). 돌렸다고 하지 않고 남긴다. */
const odd = (f) => /[{}\\]|[@+!*?]\(|(?:^|\/)node_modules\//.test(f);   // node_modules 안은 node가 말없이 뺀다

/** 긴 출력은 앞(첫 실패)과 끝을 남긴다. */
export const clip = (s, max = OUT_MAX) => (s.length <= max ? s : `${s.slice(0, Math.floor(max * 0.7))}\n… (가운데 ${s.length - max}자 줄임) …\n${s.slice(-Math.floor(max * 0.3))}`);

/** node dot 보고의 점 줄을 빼고 실패 글만. 저장소 밖 호출 자취(node:internal)도 뺀다. */
export const failuresOnly = (s) => { const i = s.indexOf("Failed tests:"); return (i >= 0 ? s.slice(i) : s).split("\n").filter((l) => !/^\s+at .*\(?node:internal/.test(l) && !/^[.X]+$/.test(l.trim())).join("\n").trim(); };

/** `npm test`처럼 저장소에 설치한 명령(node_modules/.bin)이 먼저 보이게 돌린다. */
const run = (cmd, args, cwd, env, timeout) => new Promise((done) => {
  const p = spawn(cmd, args, { cwd, timeout, env: { ...process.env, PATH: `${path.join(cwd, "node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`, NODE_TEST_CONTEXT: undefined, FORCE_COLOR: undefined, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; if (s === p.stderr) err += d; });
  p.on("error", (e) => done({ ok: false, out: `${cmd} 실행 못 함: ${e.message}`, err: "" }));
  p.on("close", (code) => done({ ok: code === 0, code, out, err }));
});

/** 불러오다 실패한 파일(없는 이름 import·맨 위 오류)은 dot 보고에 'test failed'만 남는다 → 그 파일만 바로 불러 오류 글을 받는다(5개까지). */
async function loadErrors(out, js, flags, cwd) {
  const bad = js.filter((f) => out.split(/^✖ /m).some((b) => b.startsWith(`${f} (`) && /\n\s*'test failed'/.test(b))).slice(0, 5);
  const got = await Promise.all(bad.map(async (f) => [f, await run(process.execPath, [...flags.filter((x, i) => !x.startsWith("--test") && !/^--test-(?:timeout|concurrency)$/.test(flags[i - 1] ?? "")), f], cwd, {}, 30_000)]));
  // 처리 안 된 거절·끝난 뒤의 오류는 stderr가 아니라 보고(stdout)에 나온다
  return got.map(([f, r]) => [f, r.err.trim() || r.out.trim()]).filter(([, t]) => t).map(([f, t]) => `\n\n${f}을 바로 불렀을 때의 오류:\n${clip(failuresOnly(t), 1500)}`).join("");
}

/**
 * 테스트 파일 하나를 제 실행으로 돌린다: 실패만 보이는 보고(dot)와 함께 무엇이 돌았는지를 파일로 받는다. 파일마다 따로 돌리니 도우미가 만든 테스트도 모두 그 파일의 것이다 —
 * 여러 파일을 한 실행으로 돌리면 줄에는 test()를 부른 파일(도우미)만 적혀, 어느 테스트 파일이 돌린 것인지 추측해야 했다.
 */
async function nodeFile(f, flags, cwd) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "related-rows-")), to = path.join(dir, "rows"), reporter = new URL("./related-reporter.mjs", import.meta.url).href;
  try {
    const r = await run(process.execPath, [...flags, "--test", "--test-reporter=dot", "--test-reporter-destination=stdout", `--test-reporter=${reporter}`, `--test-reporter-destination=${to}`, ...(flags.some((x) => x.startsWith("--test-timeout")) ? [] : ["--test-timeout=600000"]), literal(f)], cwd);
    let rows = []; try { rows = fs.readFileSync(to, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { /* 보고를 못 남김 */ }
    const own = rows.filter((x) => !x.whole);   // test()가 없는 파일은 파일 이름으로 '하나 통과'가 온다. describe만 있으면 묶음 줄만
    return { f, ok: r.ok, code: r.code, did: own.some((x) => !x.suite && !x.skip) ? "ran" : own.some((x) => x.skip) ? "skipped" : "empty", out: r.ok ? "" : failuresOnly(r.out) + (await loadErrors(r.out, [f], flags, cwd)) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** node 테스트 여럿. emptyOk(파일)가 아니면 test()가 하나도 안 돈 파일은 끝값이 0이어도 실패다. */
async function nodeTests(js, flags, cwd, emptyOk = () => false) {
  const todo = [...js], got = [];
  await Promise.all(Array.from({ length: Math.min(js.length, Math.max(1, os.availableParallelism() - 1)) }, async () => { while (todo.length) got.push(await nodeFile(todo.shift(), flags, cwd)); }));
  const names = (did) => js.filter((f) => got.some((r) => r.f === f && r.ok && r.did === did)), bad = js.map((f) => got.find((r) => r.f === f)).filter((r) => !r.ok), empty = names("empty");
  const bare = empty.filter((f) => !emptyOk(f)), none = bare.length ? `테스트가 하나도 돌지 않았습니다(통과가 아님): ${bare.join(", ")}\ntest()로 감싼 테스트가 있어야 합니다.` : "";
  return { ok: !bad.length && !none, code: bad[0]?.code, out: [...bad.map((r) => r.out || `${r.f}: 출력 없음, 끝값 ${r.code}`), none].filter(Boolean).join("\n\n"), ran: names("ran"), skipped: names("skipped"), empty };
}

/**
 * .ts를 빌드해 돌리는 저장소: `npm test`의 빌드 명령(tsc -p tsconfig.test.json)을 그대로 돌리고, 나온 것 중 `npm test`가 돌리는 파일을 모두 준다. 원래 파일과 짝을 추측해 고르지 않는다 —
 * 나오는 자리는 rootDir·include에 따라 달라서, 추측이 틀리면 실패할 테스트를 '없는 테스트'라며 지나쳤다(#1014 여섯 번째 검수).
 * @returns {{js: string[], inputs: Set<string>, error: string|null}} inputs: 빌드가 읽은 저장소 파일
 */
function buildTests(cwd, out, has, files) {
  const tsc = path.join(cwd, "node_modules/typescript/bin/tsc"), no = (error) => ({ js: [], inputs: new Set(), error });
  if (!fs.existsSync(tsc)) return no("node_modules에 typescript가 없어 테스트를 빌드하지 못했습니다(npm ci).");
  const kept = files.filter((f) => f.startsWith(`${out}/`));
  if (kept.length) return no(`빌드 폴더 ${out}에 git이 무시하지 않는 파일(${kept.slice(0, 3).join(", ")})이 있어 비우지 않았습니다. 빌드가 남긴 것이면 지우고 다시 돌리세요.`);
  fs.rmSync(path.join(cwd, out), { recursive: true, force: true });   // 지난번에 빌드한 것이 남아 있으면 지운 테스트까지 돈다
  const r = spawnSync(process.execPath, [tsc, "-p", "tsconfig.test.json", "--listFiles"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 5 * 60_000 });
  const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter(Boolean), listed = lines.filter((l) => path.isAbsolute(l));
  if (r.status !== 0) return no(lines.filter((l) => !listed.includes(l)).slice(0, 6).join("\n") || "tsc 실패");
  const js = fs.existsSync(path.join(cwd, out)) ? fs.readdirSync(path.join(cwd, out), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(cwd, path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join("/")).filter(has).sort() : [];
  return { js, inputs: new Set(listed.map((l) => path.relative(cwd, l).split(path.sep).join("/"))), error: js.length ? null : `tsconfig.test.json으로 빌드했지만 ${out}에 돌릴 테스트가 나오지 않았습니다.` };
}

/**
 * 파이썬 테스트 여럿. 이름은 저장소 맨 위 기준으로 고정한다(--rootdir). 파일마다 무엇이 돌았는지는 pytest의 기록(junitxml)으로 본다 — 끝줄의 'N passed'만 보면 테스트가 없는 파일이나 통째로 건너뛴 파일이 다른 파일에 묻힌다.
 */
async function pyTests(py, cwd) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "related-py-")), to = path.join(dir, "o.xml"), names = [...new Set(py.map((t) => t.split("::")[0]))];
  try {
    const r = await run("python3", ["-m", "pytest", "-q", "--tb=short", "--no-header", "--rootdir=.", `--junitxml=${to}`, "-o", "junit_family=xunit1", ...(splitsPytest(cwd) && py.length > 1 ? ["-n", "auto"] : []), ...py], cwd);
    if (!r.ok && r.code !== 5) return r;   // 5: 고른 테스트가 0개(파일이 비었거나 설정이 모두 뺌) → 아래에서 가른다
    let xml = null; try { xml = fs.readFileSync(to, "utf8"); } catch { /* 기록을 못 남김 */ }
    if (xml === null) return r.ok ? { ...r, ran: [], skipped: [], empty: [], unknown: true } : r;
    const cases = [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((m) => ({ file: /\bfile="([^"]*)"/.exec(m[1])?.[1] ?? "", skip: /<skipped\b/.test(m[2] ?? "") }));
    const of = (f) => cases.filter((c) => c.file === f), ran = names.filter((f) => of(f).some((c) => !c.skip)), skipped = names.filter((f) => !ran.includes(f) && of(f).length), none = names.filter((f) => !of(f).length);
    // 줄이 없는 파일: 테스트가 정말 없으면 실패, 있는데 설정(conftest의 고르기 등)이 뺀 것이면 이름을 알린다
    const dropped = none.filter((f) => /^\s*(?:async\s+)?def test|^\s*class Test/m.test(fs.readFileSync(path.join(cwd, f), "utf8"))), empty = none.filter((f) => !dropped.includes(f));
    return { ...r, ok: !empty.length, out: `테스트가 하나도 돌지 않았습니다(통과가 아님): ${empty.join(", ")}\ntest_로 시작하는 함수가 있어야 합니다.`, ran, skipped, dropped };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** start: 이번 작업의 시작 커밋. @returns {{files: string[], changed: string[]|null}} changed가 null이면 무엇이 바뀌었는지 못 읽은 것 */
export function changedFiles(cwd, start = startSha()) {
  const git = (...a) => { try { return execFileSync("git", ["-c", "core.quotePath=false", ...a], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
  const lines = (s) => (s ?? "").split("\n").filter(Boolean), mine = (f) => !f.startsWith(".orch/");
  const main = git("merge-base", "HEAD", "origin/main"), began = start && git("rev-parse", "--verify", `${start}^{commit}`), from = began || main;
  const fresh = lines(git("ls-files", "--others", "--exclude-standard")), diff = from ? git("diff", "--name-only", "--no-renames", from) : null;
  const files = [...new Set([...lines(git("ls-files")), ...fresh])].filter((f) => mine(f) && fs.existsSync(path.join(cwd, f)));
  if (diff === null) return { files, changed: null, from };
  let changed = [...new Set([...lines(diff), ...fresh])].filter(mine);
  // 작업 중에 main을 합쳤으면(합치는 중 포함) main에서 온 파일은 이번에 바꾼 것이 아니다 — main과 글자까지 같은 것을 뺀다.
  const merged = began && ((main && git("merge-base", "--is-ancestor", main, began) === null) || git("rev-parse", "--verify", "-q", "MERGE_HEAD") !== null);
  const own = merged ? git("diff", "--name-only", "--no-renames", "origin/main") : null;
  if (own !== null) { const keep = new Set([...lines(own), ...fresh]); changed = changed.filter((f) => keep.has(f)); }
  return { files, changed, from };
}

export async function main(argv, at = process.cwd(), print = console.log) {
  let cwd = "";
  try { cwd = execFileSync("git", "rev-parse --show-toplevel".split(" "), { cwd: at, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* git 저장소가 아님 */ }
  if (!cwd) { print("❌ git 저장소를 읽지 못해 관련 테스트를 고를 수 없습니다. 저장소 폴더에서 다시 돌리세요."); return 1; }
  // 안쪽 폴더에서 불러도 저장소 맨 위를 기준으로. 준 이름은 부른 폴더 기준, `./x`·전체 경로도 node가 보고하는 이름과 같게
  const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } }, top = real(cwd);
  const named = [...new Set(argv.filter((a) => !a.startsWith("-")).map((a) => { const p = path.resolve(at, a); return path.relative(top, path.join(real(path.dirname(p)), path.basename(p))).split(path.sep).join("/"); }))];
  const { files, changed, from } = changedFiles(cwd);
  const read = (f) => fs.readFileSync(path.join(cwd, f), "utf8"), size = (f) => fs.statSync(path.join(cwd, f)).size;
  let pkg = {};
  if (fs.existsSync(path.join(cwd, "package.json"))) try { pkg = JSON.parse(read("package.json")); } catch (e) { print(`❌ package.json을 읽지 못했습니다: ${e.message}`); return 1; }
  const cmds = canFollow(cwd, from) ? testCommands(pkg.scripts) : null;
  if (!cmds) { print("❌ 이 저장소의 `npm test`는 이 도구가 따라 하는 모양이 아니라 돌리지 않습니다(작업 중에 test 명령을 바꿨으면 되돌리거나 CI 결과로 확인). 저장소의 테스트 명령으로 확인하세요."); return 1; }
  if (!changed && !named.length) { print("❌ 무엇이 바뀌었는지 읽지 못했습니다(시작 커밋과 origin/main 둘 다 없음). 돌릴 테스트 파일 이름을 뒤에 붙여 다시 돌리세요."); return 1; }
  const flags = cmds.find((c) => c.kind === "node")?.flags ?? [], out = cmds.find((c) => c.kind === "build")?.out;
  const within = testRange(cmds), far = files.filter((f) => runs(f) && !within(f));
  const { run: tests, left } = named.length ? { run: named, left: [] } : pickTests(changed, files.filter((f) => !far.includes(f)), read, size);
  const outside = named.length || !far.length ? [] : pickTests(changed, files, read, size, Infinity).run.filter((f) => far.includes(f));
  const jobs = [], skipped = [];
  if (pkg.scripts?.typecheck && !named.length) jobs.push(["타입 검사", run("npm", ["run", "-s", "typecheck"], cwd)]);
  // 없는 파일·감싸도 못 읽는 이름은 node가 말없이 건너뛸 수 있다 → 넘기지 않고 '안 돌림'으로 남긴다
  const can = tests.filter((t) => fs.existsSync(path.join(cwd, t.split("::")[0])) && (/\.py\b/.test(t) || !odd(t)));
  // 이름을 주면 `npm test`에 없는 것도 같은 깃발로 돌린다. .ts는 타입을 벗기는 저장소만(빌드하는 저장소는 아래에서 빌드)
  const node = can.filter((t) => /\.[cm]?js$/i.test(t) || (!out && flags.includes("--experimental-strip-types") && /\.[cm]?ts$/i.test(t))), ts = out ? can.filter((t) => /\.tsx?$/.test(t)) : [];
  const gone = named.filter((t) => !fs.existsSync(path.join(cwd, t.split("::")[0])));
  if (gone.length) jobs.push(["이름으로 준 파일", Promise.resolve({ ok: false, out: `없는 파일: ${gone.join(", ")}` })]);
  const built = ts.some(within) ? buildTests(cwd, out, (f) => cmds.some((c) => c.kind === "node" && c.has(f)), files) : null, made = built?.error;
  if (made) jobs.push(["테스트 빌드", Promise.resolve({ ok: false, out: made })]);
  const could = built && !made ? ts.filter((t) => within(t) && built.inputs.has(t)) : [], mine = new Set(could.map((t) => base(t).replace(/\.tsx?$/, ".js")));   // 빌드해 돌린 것의 원래 파일
  // 빌드가 읽지 않는 파일은 tsconfig.test.json의 범위 밖이라 `npm test`도 돌리지 않는다
  const unbuilt = built && !made ? ts.filter((t) => !could.includes(t)) : [];
  const js = [...node, ...(could.length ? built.js : [])], py = can.filter((t) => /\.py$/.test(t.split("::")[0]));
  const first = js.length ? nodeTests(js, flags, cwd, (f) => !node.includes(f) && !mine.has(base(f))) : null;
  if (first) jobs.push([`node 테스트 ${js.length}개 파일${could.length ? "(빌드한 것은 모두)" : ""}`, first]);
  if (py.length) jobs.push([`파이썬 테스트 ${py.length}개 파일`, Promise.resolve(first).then(() => pyTests(py, cwd))]);   // `npm test`처럼 node가 끝난 뒤에(같은 DB·포트를 쓸 수 있음)
  const did = tests.filter((t) => node.includes(t) || py.includes(t) || could.includes(t));   // 실제로 돌린 것
  skipped.push(...tests.filter((t) => !did.includes(t) && !gone.includes(t) && (named.length || !unbuilt.includes(t)))); if (!named.length) outside.push(...unbuilt);
  const stuck = skipped.filter((f) => !named.length && !made && changed?.includes(f));
  if (stuck.length) jobs.push(["바꾼 테스트 돌리기", Promise.resolve({ ok: false, out: `여기서 돌리지 못했습니다(node·pytest가 읽지 못하는 이름): ${stuck.join(", ")}` })]);
  let ok = true;
  for (const [name, p] of jobs) {
    const r = await p, all = !r.ran || r.ran.length > 0, notes = [r.skipped?.length && `⚠️ 모두 건너뛴 파일(확인한 것 아님): ${r.skipped.join(", ")}`, r.dropped?.length && `⚠️ 저장소 설정이 고르기에서 뺀 파일(확인한 것 아님): ${r.dropped.join(", ")}`].filter(Boolean);
    ok &&= r.ok;
    if (!r.ok) print(`❌ ${name} 실패\n${clip(r.out.trim() || `(출력 없음, 끝값 ${r.code})`)}`);
    else print([r.unknown ? `⚠️ ${name}: 실패는 없지만 파일마다 무엇이 돌았는지 읽지 못함, 확인한 것 아님` : all ? `✅ ${name} 통과` : `⚠️ ${name}: 모두 건너뜀, 확인한 것 아님`, ...notes].join("\n"));
  }
  if (built && !files.some((f) => f.startsWith(`${out}/`))) fs.rmSync(path.join(cwd, out), { recursive: true, force: true });
  if (!jobs.length) print(tests.length ? "여기서 돌릴 수 있는 테스트가 없습니다." : "관련 테스트가 없습니다.");
  // 조용히 넘어가면 확인한 것으로 안다 — 코드를 바꿨는데 고른 테스트가 없으면 말해 준다.
  const code = (changed ?? []).filter((f) => !runs(f) && /\.(?:[cm]?[jt]sx?|py)$/.test(f));
  if (!named.length && !tests.length && !left.length && !outside.length && code.length) print(`⚠️ 바꾼 코드(${code.slice(0, 5).join(", ")}${code.length > 5 ? " …" : ""})의 관련 테스트를 찾지 못했습니다. 확인할 테스트 파일을 직접 주거나(뒤에 이름을 붙임) 새로 씁니다.`);
  const lost = skipped.filter((f) => !within(f) || unbuilt.includes(f)), rest = [...left, ...skipped.filter((f) => !lost.includes(f))];
  if (tests.length && (!named.length || skipped.length)) print(`돌린 것: ${did.join(", ") || "없음"}`);
  if (lost.length) print(`❌ 이름을 주었지만 여기서 돌리지 못했습니다. \`npm test\`에도 없어 CI도 돌리지 않으니 따로 확인하세요: ${lost.join(", ")}`);
  if (rest.length) print(`여기서 안 돌린 테스트 ${rest.length}개(CI가 돌림): ${rest.slice(0, 8).join(", ")}${rest.length > 8 ? " …" : ""}`);
  if (outside.length) print(`\`npm test\`에 없는 테스트 ${outside.length}개는 돌리지 않았습니다(따로 준비가 필요할 수 있음, 돌리려면 이름을 붙임): ${outside.slice(0, 8).join(", ")}${outside.length > 8 ? " …" : ""}`);
  return ok && !(named.length && skipped.length) ? 0 : 1;   // 이름으로 준 것을 못 돌렸으면 확인한 것이 아니다(바꾼 것은 위에서 ❌로 말함)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
