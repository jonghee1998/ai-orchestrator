#!/usr/bin/env node
// 전체(무거운) 테스트가 필요한지 판단 (엔진 2.101.0). 결정적, AI 호출 없음.
//   node tests-needed.mjs [base-ref]   → GITHUB_OUTPUT full=true|false, 이유는 표준 출력·실행 요약
// 기준은 '데이터를 건드렸나'(사람 결정 2026-12-18 "매매 로직이라기보단 데이터를 건들때를 기준으로 나눠야지").
// 퀀트는 무엇을 바꾸든 스텝마다 파이썬 테스트 1,844개(4~7.5분)를 다 돌렸다. 화면만 바꾼 스텝엔 그 테스트가 볼 것이 없다.
//
// 가볍게(full=false)는 바뀐 파일이 **모두** 저장소 docs/impact-map.json `lightTestPaths`(화면만인 경로)에 들어가고,
// 그중 하나도 '데이터 경로'가 아닐 때뿐이다. 데이터 경로 = 엔진 기본(DATA_GLOBS) + 저장소 `dataPaths`.
// 목록에 없는 새 경로·데이터 경로·설정 파일(ALWAYS)이 하나라도 바뀌면, PR이 아니면, 비교에 실패하면, 목록이 없으면 언제나 전체.
// 그래서 빠뜨려도 느려질 뿐 데이터 변경이 가벼운 검사만 받고 지나가지 않는다.
// 가벼운 검사도 타입 검사·화면용 테스트·빌드·화면 테스트는 그대로 돈다(프로젝트 ci.yml이 무거운 단계에만 조건을 붙임).
// 데이터 테스트(tests/ 아래 .py)가 글자로 읽는 파일(예: 퀀트 test_checks.py가 docs/PM_HANDOFF.md 문구를 확인)이 바뀌면,
// 전체 대신 그 테스트 파일만 돌린다: GITHUB_OUTPUT tests="tests/a.py tests/b.py". .sql 테스트가 읽는 파일이면 전체.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { builtinModules } from "node:module";
import { globRe } from "./doc-sync.mjs";

/** 바뀌면 언제나 전체: 검사 설정·의존성 목록. */
export const ALWAYS = [".github/workflows/ci.yml", "docs/impact-map.json", "package.json", "package-lock.json", "requirements.txt", "pyproject.toml"];
/** '데이터만 기준' 모드에서 언제나 전체로 보는 테스트 실행 설정(어느 파일도 import하지 않지만 테스트 결과를 바꿈). */
export const RUNNER_CONFIG = ["pytest.ini", "**/pytest.ini", "setup.cfg", "tox.ini", "**/conftest.py", "**/vitest.config.*", "**/vitest.workspace.*", "**/jest.config.*", "**/jest.setup.*", "**/vitest.setup.*", "**/.mocharc*", "**/tsconfig*.json", "**/babel.config.*", "**/.babelrc*", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", ".nvmrc", ".node-version", ".npmrc", "**/.env*"];
/** 엔진이 언제나 데이터로 보는 경로(저장소 dataPaths와 합쳐짐). 저장소 목록이 실수로 이것을 덮어도 전체가 돈다. */
export const DATA_GLOBS = ["**/*.sql", "**/*.py", "db/**", "**/migrations/**", "**/api/**", "requirements*.txt", "**/fixtures/**", "data/**"];

const match = (f, globs) => globs.find((g) => globRe(g).test(f)) ?? null;

/**
 * @param {{ changed: string[]|null, lightPaths: string[]|null, dataPaths?: string[]|null, event?: string }} a
 * @returns {{ full: boolean, why: string }}
 */
export function decide({ changed, lightPaths, dataPaths = [], event, refs = null, mode = "allow", deps = null, heavyGlobs = [] }) {
  if (event && event !== "pull_request") return { full: true, why: `PR이 아님(${event})` };
  if (!Array.isArray(lightPaths) || lightPaths.length === 0) return { full: true, why: "lightTestPaths 없음(이 저장소는 나누지 않음)" };
  if (!Array.isArray(changed)) return { full: true, why: "바뀐 파일을 알 수 없음" };
  if (changed.length === 0) return { full: true, why: "바뀐 파일 없음(비교 확인 불가로 봄)" };
  const always = changed.find((f) => ALWAYS.includes(f));
  if (always) return { full: true, why: `${always} 변경` };
  // 2.127.0: 데이터 테스트 파일 자체(heavyTestPaths, 새로 추가한 것 포함)를 바꾸면 그 테스트를 돌려야 하니 데이터로 본다.
  const data = [...DATA_GLOBS, ...(Array.isArray(dataPaths) ? dataPaths : []), ...(Array.isArray(heavyGlobs) ? heavyGlobs : [])];
  for (const f of changed) {
    const g = match(f, data);
    if (g) return { full: true, why: `데이터를 건드림: ${f} (${g})` };
  }
  const other = changed.find((f) => !match(f, lightPaths));
  // 2.127.0 '데이터만 기준' 모드(impact-map lightMode: "data-only", 사람 결정 2026-12-19 "ㅇㅇ좋네" — 결정 1):
  // 화면만이 아닌 코드도, 데이터 경로가 아니고 데이터 테스트가 불러 쓰지 않으면 데이터 테스트를 건너뛴다.
  // 데이터 테스트가 불러 쓰는 파일 목록(deps)을 못 만들었으면(별칭 import 등) 예전처럼 전체.
  if (other && mode === "data-only") {
    // 테스트 실행 설정(pytest.ini·vitest/jest 설정·tsconfig·잠금 파일 등)은 어느 테스트도 import하지 않지만 데이터 테스트 결과를 바꾼다(2.127.0 Claude 검수 지적 5).
    const cfg = changed.find((f) => match(f, RUNNER_CONFIG));
    if (cfg) return { full: true, why: `테스트 실행 설정 변경: ${cfg}` };
    if (!(deps instanceof Map) || deps.unknown) return { full: true, why: `데이터 테스트가 불러 쓰는 파일을 다 알 수 없음${deps?.unknown ? `(${deps.unknown})` : ""} — 전체` };
    const used = changed.find((f) => deps.has(f));
    if (used) return { full: true, why: `데이터 테스트가 불러 씀: ${used} (${deps.get(used)[0]})` };
  } else if (other) return { full: true, why: `화면만인 경로가 아님: ${other}` };
  // 화면만인 파일이라도 데이터 테스트가 그 글자를 확인하면 그 테스트 파일은 돌린다.
  const tests = new Set();
  for (const f of changed) for (const t of refs?.get(f) ?? []) {
    if (!/\.py$/.test(t) || !SAFE.test(t)) return { full: true, why: `${f}를 ${t}가 읽음(일부만 돌릴 수 없는 테스트)` };
    tests.add(t);
  }
  if (tests.size) return { full: false, tests: [...tests].sort(), why: `바뀐 파일 ${changed.length}개 모두 화면만 — 그 파일을 읽는 데이터 테스트 ${tests.size}개만 돌림` };
  if (other) return { full: false, tests: [], why: `바뀐 파일 ${changed.length}개 모두 데이터와 무관(데이터 경로 아님·데이터 테스트가 안 불러 씀) — 데이터 테스트 건너뜀` };
  return { full: false, tests: [], why: `바뀐 파일 ${changed.length}개 모두 화면만(lightTestPaths) — 데이터 테스트 건너뜀` };
}

const JS = /\.(?:mjs|cjs|js|jsx|ts|tsx|mts|cts)$/;
const IMPORT = /(?:\bimport\s*(?:[\w${}\s,*]+\s*from\s*)?|\bexport\s+[\w${}\s,*]+\s+from\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)["'`]([^"'`]+)["'`]/g;
/**
 * 2.127.0: 데이터 테스트(JS·TS)가 불러 쓰는 저장소 파일 → 그 테스트들. 상대 경로 import를 끝까지 따라간다.
 * 별칭(@/·~/·#)이나 못 찾는 상대 경로가 있으면 Map.unknown에 이유를 적는다(decide가 전체로 봄).
 * 파이썬 데이터 테스트는 .py만 불러 쓸 수 있고 .py는 언제나 데이터라 따로 따라가지 않는다.
 * @param {string[]} files 저장소 추적 파일, @param {(f:string)=>string} readFile, @param {string[]} heavyGlobs 저장소 heavyTestPaths
 */
export function heavyDeps(files, readFile, heavyGlobs = [], pkgNames = null) {
  const set = new Set(files), out = new Map(), byName = namesOf(files);
  const heavy = files.filter((f) => JS.test(f) && (isHeavyTest(f) || match(f, heavyGlobs ?? [])));
  // 파이썬 데이터 테스트: 글자로 적힌 경로는 heavyRefs가 잇고(그 테스트만 골라 돌림), 무엇을 읽는지 글자로 못 정하는 읽기
  // (glob·listdir·walk·iterdir·f-string·format·subprocess)가 있으면 모름 → 전체(2.127.0 Claude 검수 지적 5).
  for (const t of files.filter((f) => /\.py$/.test(f) && (isHeavyTest(f) || match(f, heavyGlobs ?? [])))) {
    let text = "";
    try { text = readFile(t); } catch { out.unknown = `${t}를 못 읽음`; continue; }
    const hit = PY_DYNAMIC.exec(text);
    if (hit) out.unknown = `파이썬 데이터 테스트 ${t}가 읽는 파일을 글자로 못 정함(${hit[0].trim().slice(0, 30)})`;
  }
  // JS·파이썬·SQL이 아닌 데이터 테스트(셸 스크립트 등)는 무엇을 부르는지 못 본다 → 모름(2.127.0, 스스로 찾은 구멍).
  const other = files.find((f) => match(f, heavyGlobs ?? []) && !JS.test(f) && !/\.(py|sql|json|md|txt|snap)$/.test(f) && /\.(sh|bash|zsh|ps1|rb|go|rs|java|kt)$|(^|\/)[^./]+$/.test(f));
  if (other) out.unknown = `JS가 아닌 데이터 테스트 ${other}`;
  const resolve = (from, spec) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    for (const c of [base, ...[".mjs", ".js", ".ts", ".tsx", ".cjs", ".jsx", ".mts", ".json"].map((e) => base + e), ...["index.mjs", "index.js", "index.ts", "index.tsx"].map((i) => `${base}/${i}`)]) if (set.has(c)) return c;
    return null;
  };
  for (const t of heavy) {
    const seen = new Set([t]), todo = [t];
    while (todo.length) {
      const f = todo.pop();
      if (!JS.test(f)) continue;
      let text = "";
      try { text = readFile(f); } catch { out.unknown = `${f}를 못 읽음`; continue; }
      // 글자로 읽는 파일(fs.readFileSync("config/rules.json"), new URL("../data/x.json", import.meta.url))도 잇는다.
      // 폴더 통째 읽기나, 읽기는 하는데 무엇을 읽는지 글자로 못 찾으면 모름 → 전체. 2026-12-19 Claude 검수 지적.
      const read = textRefs(text, f, set, byName);
      for (const r of read) {
        if (r === t) continue;
        if (!out.has(r)) out.set(r, []);
        if (!out.get(r).includes(t)) out.get(r).push(t);
      }
      if (DIR_READ.test(text)) out.unknown = `${f}가 폴더 통째·숨은 방법(glob·createRequire·dotenv)으로 읽음`;
      else if (RUNS_OTHER.test(text)) out.unknown = `${f}가 다른 파일을 따로 실행함(자식 프로세스·워커)`;
      else { const why = dynamicRead(text, f, set); if (why) out.unknown = `${f}: ${why}`; }
      for (const m of text.matchAll(IMPORT)) {
        const spec = m[1];
        if (/^(?:@\/|~\/|#|\/)/.test(spec)) { out.unknown = `${f}의 별칭 import ${spec}`; continue; }
        if (!spec.startsWith(".")) {
          // 패키지·node: 내장은 건너뜀. package.json에 없는 이름(작업 공간 패키지·tsconfig 별칭일 수 있음)은 모름 → 전체.
          const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
          if (pkgNames && !spec.startsWith("node:") && !BUILTIN.has(name) && !pkgNames.has(name)) out.unknown = `${f}의 import ${spec}가 package.json에 없음`;
          continue;
        }
        const r = resolve(f, spec);
        if (!r) { out.unknown = `${f}의 ${spec}를 못 찾음`; continue; }
        if (!out.has(r)) out.set(r, []);
        if (!out.get(r).includes(t)) out.get(r).push(t);
        if (!seen.has(r)) { seen.add(r); todo.push(r); }
      }
    }
  }
  return out;
}

const SAFE = /^[\w./-]+$/;
/** 데이터 테스트 파일: tests/ 또는 test/ 아래 .py·.sql. */
export const isHeavyTest = (f) => /(^|\/)tests?\//.test(f) && /\.(py|sql)$/.test(f);
const LIT = /['"`]([A-Za-z0-9_@.\-/[\]]+\/[A-Za-z0-9_@.\-[\]]+\.[A-Za-z0-9]+)['"`]/g;
const JOIN = /(?:["'][\w.\-]+["']\s*[/,]\s*)+["'][\w.\-]+\.[A-Za-z0-9]+["']/g;
// 슬래시 없는 파일 이름 글자("README.md"). 루트 파일이거나 폴더 변수에 이어 붙인 이름(DOCS / "HANDOFF.md")이라
// 같은 이름의 추적 파일 모두에 잇는다(더 많이 돌리는 쪽으로 틀림). 2026-12-18 Codex P2.
const BARE = /['"`]([A-Za-z0-9_@.\-[\]]+\.[A-Za-z0-9]+)['"`]/g;
const DIR_READ = /\b(?:readdirSync|readdir|opendirSync|opendir|globSync|glob)\s*\(|\bimport\.meta\.glob\b|\bcreateRequire\b|["'`]dotenv(?:\/config)?["'`]/;
// 자식 프로세스·워커로 다른 스크립트를 돌리면 import로 안 이어진다 → 모름(2.127.0, 스스로 찾은 구멍).
const RUNS_OTHER = /\b(?:child_process|execFileSync|execFile|execSync|spawnSync|spawn|fork)\b\s*[("]|\bnew\s+Worker\s*\(/;
const BUILTIN = new Set(builtinModules.map((m) => m.replace(/^node:/, "").split("/")[0]));
const PY_DYNAMIC = /\.r?glob\s*\(|\bglob\.i?glob\s*\(|\bos\.(?:listdir|scandir|walk)\s*\(|\.iterdir\s*\(|\b(?:subprocess|os\.system|os\.popen)\b|(?<![\w"'])[fF][rR]?["'][^"'\n]*\{|\.format\s*\(|\bimportlib\b|\b__import__\s*\(/;
const READ_CALL = /\b(?:readFileSync|readFile|createReadStream|openSync)\s*\(/g;
const LIT_ARG = /^(["'`])([^"'`$\\]+)\1$/;
const DIR_TOKEN = /^(?:__dirname|import\.meta\.dirname|process\.cwd\(\)|ROOT|root)$/;
/** 여는 괄호 바로 뒤(at)부터 맞는 닫는 괄호까지의 글. 못 찾으면 null. */
function argsAt(text, at) {
  let depth = 1, q = null;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") q = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return text.slice(at, i);
  }
  return null;
}
/** 괄호 깊이 0의 쉼표로 나눔. */
function splitTop(s) {
  const out = []; let depth = 0, q = null, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === "\\") { cur += s[++i] ?? ""; } else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") q = c;
    if (c === "(" || c === "[" || c === "{") depth++;
    if (c === ")" || c === "]" || c === "}") depth--;
    if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
/**
 * 읽기 호출의 첫 인자가 글자로 정해진 저장소 파일이면 그 경로, 아니면 null(모름).
 * 받는 꼴: "config/a.json", new URL("../x.csv", import.meta.url), path.join(__dirname, "../x.json"), resolve(ROOT, "a", "b.json").
 */
export function staticReadPath(arg, from, set) {
  const a = String(arg ?? "").trim();
  const ok = (p) => {
    const cands = [path.posix.normalize(p.replace(/^\.\//, "")), path.posix.normalize(path.posix.join(path.posix.dirname(from), p))];
    return cands.find((c) => set.has(c)) ?? null;
  };
  let m = LIT_ARG.exec(a);
  if (m) return ok(m[2]);
  m = /^new\s+URL\s*\(([\s\S]*)\)$/.exec(a);
  if (m) {
    const [u, base] = splitTop(m[1]);
    const lit = LIT_ARG.exec(u ?? "");
    return lit && /^import\.meta\.url$/.test(base ?? "") ? ok(lit[2]) : null;
  }
  m = /^(?:path\.)?(?:join|resolve)\s*\(([\s\S]*)\)$/.exec(a);
  if (m) {
    const parts = splitTop(m[1]);
    const lits = [];
    for (const p of parts) {
      if (DIR_TOKEN.test(p)) continue;
      const lit = LIT_ARG.exec(p);
      if (!lit) return null;
      lits.push(lit[2]);
    }
    return lits.length ? ok(lits.join("/")) : null;
  }
  return null;
}
/** 읽기 호출 중 하나라도 대상을 글자로 못 정하면 그 이유, 다 정해지면 ''. import 글자는 세지 않는다(2.127.0 Claude 검수 지적 4). */
function dynamicRead(text, from, set) {
  for (const m of text.matchAll(READ_CALL)) {
    const args = argsAt(text, m.index + m[0].length);
    const first = args === null ? "" : splitTop(args)[0] ?? "";
    if (!staticReadPath(first, from, set)) return `읽는 파일을 글자로 못 정함(${m[0].replace(/\s*\($/, "")}(${first.slice(0, 60)}))`;
  }
  return "";
}
function namesOf(files) {
  const byName = new Map();
  for (const f of files) {
    const b = path.posix.basename(f);
    if (!byName.has(b)) byName.set(b, []);
    byName.get(b).push(f);
  }
  return byName;
}
/** 글 안의 경로 글자 → 저장소 추적 파일. 저장소 뿌리 기준과 (from이 있으면) 그 파일 폴더 기준 둘 다 본다. */
function textRefs(text, from, set, byName) {
  const found = [...text.matchAll(LIT)].map((m) => m[1]);
  for (const m of text.matchAll(JOIN)) found.push(m[0].match(/["'][^"']+["']/g).map((q) => q.slice(1, -1)).join("/"));
  const out = new Set();
  for (const m of text.matchAll(BARE)) if (!m[1].includes("/")) for (const f of byName.get(m[1]) ?? []) out.add(f);
  for (const r of found) {
    const cands = [path.posix.normalize(r.replace(/^\.\//, ""))];
    if (from) cands.push(path.posix.normalize(path.posix.join(path.posix.dirname(from), r)));
    for (const c of cands) if (set.has(c)) out.add(c);
  }
  return [...out];
}

/**
 * 데이터 테스트가 글자로 읽는 저장소 파일 → 그 테스트 파일들. 'docs/a.md' 같은 글자, 파이썬 경로 잇기
 * (ROOT / "lib" / "streak.ts", os.path.join("docs", "a.md")), 슬래시 없는 파일 이름("README.md" → 그 이름의
 * 모든 추적 파일)을 본다. 계산해서 만드는 이름(f-string)은 못 본다.
 * @param {string[]} files 저장소 추적 파일, @param {(f:string)=>string} readFile
 * @returns {Map<string, string[]>}
 */
export function heavyRefs(files, readFile, heavyGlobs = []) {
  const set = new Set(files), out = new Map(), byName = namesOf(files);
  // 2.127.0: heavyTestPaths로 정한 파이썬·SQL 데이터 테스트(tests/ 밖)도 훑는다(Claude 검수 지적 6).
  for (const t of files.filter((f) => isHeavyTest(f) || (/\.(py|sql)$/.test(f) && match(f, heavyGlobs ?? [])))) {
    let text = "";
    try { text = readFile(t); } catch { continue; }
    for (const f of textRefs(text, null, set, byName)) {
      if (f === t) continue;
      if (!out.has(f)) out.set(f, []);
      if (!out.get(f).includes(t)) out.get(f).push(t);
    }
  }
  return out;
}

/**
 * lightTestPaths 자체가 데이터 경로를 덮는지(설정 실수). 덮어도 decide가 전체를 돌리지만, 설정을 고치라고 알린다.
 * 예: "lib/**"를 넣으면 DB 조회문이 든 lib/streak.ts도 덮는다(퀀트 2026-12-18).
 * @param {string[]} files 저장소 추적 파일
 * @returns {{file:string, glob:string, data:string}[]}
 */
export function lightCoversData(files, lightPaths, dataPaths = []) {
  const data = [...DATA_GLOBS, ...(dataPaths ?? [])];
  const out = [];
  for (const f of files ?? []) {
    const glob = match(f, lightPaths ?? []);
    const d = glob && match(f, data);
    if (d) out.push({ file: f, glob, data: d });
  }
  return out;
}

/** package.json의 의존 패키지 이름(못 읽으면 null → 이름 확인 안 함). 작업 공간(workspaces)이 있으면 그 이름들은 저장소 안이라 빼둔다. */
function packageNames() {
  try {
    const p = JSON.parse(fs.readFileSync("package.json", "utf8"));
    if (p.workspaces) return new Set();   // 작업 공간 저장소: 패키지 이름 import가 저장소 파일일 수 있어 모두 모름
    return new Set(["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) => Object.keys(p[k] ?? {})));
  } catch { return null; }
}

function trackedFiles() {
  try { return execFileSync("git", ["ls-files"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n").filter(Boolean); } catch { return []; }
}

// --no-renames: 이름 바꾸기를 '지움 + 새로 만듦' 두 경로로 본다. 기본(이름 바꾸기 감지)이면 새 경로만 나와
// data/x.json → public/x.json 이동이 '화면만'으로 보였다(PR #654 Codex 지적). 엔진의 모든 '바뀐 파일' 비교가 같은 규칙(core.test).
function changedFiles(base) {
  try {
    return execFileSync("git", ["diff", "--name-only", "--no-renames", `${base}...HEAD`], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    return null;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const base = process.argv[2] || "origin/main";
  let map = {};
  try { map = JSON.parse(fs.readFileSync(path.resolve("docs/impact-map.json"), "utf8")); } catch { /* 없음 → 언제나 전체 */ }
  const lightPaths = map.lightTestPaths ?? null;
  const changed = changedFiles(base);
  // 지운 파일도 넣는다: 테스트가 읽던 문서를 지운 PR은 그 테스트를 돌려야 한다(지금 HEAD 목록엔 없음 — PR #654 Codex 지적).
  const refs = Array.isArray(lightPaths) && lightPaths.length
    ? heavyRefs([...new Set([...trackedFiles(), ...(changed ?? [])])], (f) => fs.readFileSync(f, "utf8"), map.heavyTestPaths ?? []) : null;
  const mode = map.lightMode === "data-only" ? "data-only" : "allow";
  // 지운 파일도 넣는다(heavyRefs와 같은 이유): 데이터 테스트가 읽던 파일을 지운 PR은 그 테스트를 돌려야 한다. 지운 JS 모듈은 못 읽어 모름 → 전체.
  const deps = mode === "data-only" && Array.isArray(lightPaths) && lightPaths.length
    ? heavyDeps([...new Set([...trackedFiles(), ...(changed ?? [])])], (f) => fs.readFileSync(f, "utf8"), map.heavyTestPaths ?? [], packageNames()) : null;
  const r = decide({ changed, lightPaths, dataPaths: map.dataPaths ?? [], event: process.env.GITHUB_EVENT_NAME, refs, mode, deps, heavyGlobs: map.heavyTestPaths ?? [] });
  const line = `전체 테스트 ${r.full ? "실행" : "건너뜀(가벼운 검사만)"}: ${r.why}${r.tests?.length ? ` (${r.tests.join(", ")})` : ""}`;
  console.log(line);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `full=${r.full}\ntests=${(r.tests ?? []).join(" ")}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}
