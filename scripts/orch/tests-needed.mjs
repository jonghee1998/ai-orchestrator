#!/usr/bin/env node
// 전체(무거운) 테스트가 필요한지 판단 (엔진 2.101.0). 결정적, AI 호출 없음. 2.162.0: 최종 PR은 스텝 PR이 같은 코드로 전체 테스트를 통과했으면 건너뜀(ci-reuse.mjs).
//   node tests-needed.mjs [base-ref]   → GITHUB_OUTPUT full=true|false, 이유는 표준 출력·실행 요약
// 기준은 '데이터를 건드렸나'(사람 결정 2026-12-18 "매매 로직이라기보단 데이터를 건들때를 기준으로 나눠야지").
// 퀀트는 무엇을 바꾸든 스텝마다 파이썬 테스트 1,844개(4~7.5분)를 다 돌렸다. 화면만 바꾼 스텝엔 그 테스트가 볼 것이 없다.
//
// 가볍게(full=false)는 바뀐 파일이 **모두** 저장소 docs/impact-map.json `lightTestPaths`(화면만인 경로)에 들어가고,
// 그중 하나도 '데이터 파일'이 아닐 때뿐이다. 데이터 파일 = data-files.mjs isDataFile 한 규칙(엔진 기본 + 저장소 `dataPaths`·`heavyTestPaths`,
// 화면 시안 검사와 같은 답 — 2.151.0).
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
import { dataFileReason } from "./data-files.mjs";   // 2.151.0 데이터 파일 판단은 이 한 규칙만
import { writeOutputs } from "./gh-output.mjs";   // 2.152.0 GitHub 출력 쓰기는 한 곳
import { noticeLine, reuseFromEvent } from "./ci-reuse.mjs";   // 2.162.0 최종 PR 검사 재사용

/** 바뀌면 언제나 전체: 검사 설정·의존성 목록. */
export const ALWAYS = [".github/workflows/ci.yml", "docs/impact-map.json", "package.json", "package-lock.json", "requirements.txt", "pyproject.toml"];
/** '데이터만 기준' 모드에서 언제나 전체로 보는 테스트 실행 설정(어느 파일도 import하지 않지만 테스트 결과를 바꿈). */
export const RUNNER_CONFIG = ["pytest.ini", "**/pytest.ini", "setup.cfg", "tox.ini", "**/conftest.py", "**/vitest.config.*", "**/vitest.workspace.*", "**/jest.config.*", "**/jest.setup.*", "**/vitest.setup.*", "**/.mocharc*", "**/tsconfig*.json", "**/babel.config.*", "**/.babelrc*", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", ".nvmrc", ".node-version", ".npmrc", "**/.env*",
  // 파이썬 버전·잠금(점검 구멍 2), vite 설정(점검 구멍 5), 하위 package.json·워크플로·액션, 스냅샷(점검 구멍 7)
  "uv.lock", "poetry.lock", "Pipfile", "Pipfile.lock", ".python-version", ".tool-versions", "environment.yml", "environment.yaml", "constraints*.txt", "**/requirements*.txt",
  "**/vite.config.*", "**/package.json", ".github/**", "**/__snapshots__/**", "**/*.snap", "**/*.ambr", "**/*.snapshot"];
/** RUNNER_CONFIG 중 JS 파일(heavyDeps가 출발점으로 따라감). */
const RUNNER_JS = ["**/vitest.config.*", "**/vitest.workspace.*", "**/vite.config.*", "**/jest.config.*", "**/jest.setup.*", "**/vitest.setup.*"];
// 엔진이 언제나 데이터로 보는 경로는 data-files.mjs ENGINE_DATA_RULES(저장소 dataPaths와 합쳐짐). 저장소 목록이 실수로 이것을 덮어도 전체가 돈다.
// 2.151.0 전에는 여기 따로 목록이 있었고 화면 시안 쪽 목록과 어긋났다(api 폴더·.csv·하위 db/ 등) — 다시 만들지 않는다(data-files.test).

/** impact-map lightMode → 판단 모드. 안 적으면 '자동'(2.130.0 기본): 목록을 만들 수 있으면 데이터만 기준. "allow"를 적어야 끔. */
export const lightModeOf = (map) => map?.lightMode === "allow" ? "allow" : map?.lightMode === "data-only" ? "data-only" : "auto";

const match = (f, globs) => globs.find((g) => globRe(g).test(f)) ?? null;

/**
 * @param {{ changed: string[]|null, lightPaths: string[]|null, dataPaths?: string[]|null, event?: string }} a
 * @returns {{ full: boolean, why: string }}
 */
/**
 * 2.142.0: impact-map 변경이 '이번에 새로 만들거나 바꾼 파일을 가벼운 목록에 한 줄씩 더한 것'뿐인가.
 * 퀀트 #567 Step 1: 새 화면 글 파일(lib/labPlan.ts)을 lightTestPaths에 더했다는 이유만으로 데이터 테스트 전체(4분 반)를 돌았다.
 * 안전하게 좁게 본다: 다른 키는 모두 그대로, lightTestPaths·uiPaths·screensSkipPaths는 앞 목록을 하나도 지우지 않고 뒤에 더하기만,
 * 더한 항목은 와일드카드 없는 파일 경로이고 그 파일이 이번 변경에 들어 있어야 한다(넓은 경로를 가볍게 만들어 데이터 시험을 피하는 것 막음).
 * 그 파일이 데이터 경로인지는 decide가 그대로 본다. → { ok, why }
 */
export const GROW_KEYS = ["lightTestPaths", "uiPaths", "screensSkipPaths"];
export function impactGrowthOnly({ base, head, changed = [] }) {
  if (!base || !head || typeof base !== "object" || typeof head !== "object") return { ok: false, why: "impact-map을 읽지 못함" };
  const keys = new Set([...Object.keys(base), ...Object.keys(head)]);
  for (const k of keys) {
    if (GROW_KEYS.includes(k)) continue;
    if (JSON.stringify(base[k]) !== JSON.stringify(head[k])) return { ok: false, why: `impact-map ${k} 변경` };
  }
  const added = [];
  for (const k of GROW_KEYS) {
    const b = base[k] ?? [], h = head[k] ?? [];
    if (!Array.isArray(b) || !Array.isArray(h)) return { ok: false, why: `impact-map ${k} 모양이 목록이 아님` };
    if (h.length < b.length || b.some((x, i) => h[i] !== x)) return { ok: false, why: `impact-map ${k}에서 지우거나 바꾼 항목 있음` };
    added.push(...h.slice(b.length));
  }
  if (!added.length) return { ok: false, why: "impact-map 변경(더한 항목 없음)" };
  const bad = added.find((g) => typeof g !== "string" || /[*?[\]{}]/.test(g) || !changed.includes(g));
  if (bad !== undefined) return { ok: false, why: `impact-map에 더한 '${bad}'가 이번에 바꾼 파일 경로가 아님` };
  return { ok: true, why: `impact-map은 이번 파일 ${added.length}개를 목록에 더한 것뿐` };
}

export function decide({ changed, lightPaths, dataPaths = [], event, refs = null, mode = "allow", deps = null, heavyGlobs = [], impactGrew = false }) {
  // 2.130.0 '자동'(impact-map lightMode를 안 적은 저장소의 기본, 사람 지침 "개별로 놀면 안돼" — 모든·새 저장소에 같이):
  // 데이터 테스트가 불러 쓰는 목록을 다 만들었으면 '데이터만 기준', 못 만들었으면 예전 '화면 경로 기준'(allow)으로 판단한다.
  // 목록을 못 만든 저장소가 지금보다 느려지지 않게 하려는 것 — 점검(check-projects U4)이 '못 켜짐'과 이유를 알린다.
  if (mode === "auto") mode = deps instanceof Map && !deps.unknown ? "data-only" : "allow";
  if (event && event !== "pull_request") return { full: true, why: `PR이 아님(${event})` };
  if (!Array.isArray(lightPaths) || lightPaths.length === 0) return { full: true, why: "lightTestPaths 없음(이 저장소는 나누지 않음)" };
  if (!Array.isArray(changed)) return { full: true, why: "바뀐 파일을 알 수 없음" };
  if (refs?.unknown) return { full: true, why: `데이터 테스트가 읽는 파일을 다 알 수 없음(${refs.unknown}) — 전체` };
  if (changed.length === 0) return { full: true, why: "바뀐 파일 없음(비교 확인 불가로 봄)" };
  const always = changed.find((f) => ALWAYS.includes(f) && !(impactGrew && f === "docs/impact-map.json"));
  if (always) return { full: true, why: `${always} 변경` };
  if (impactGrew) changed = changed.filter((f) => f !== "docs/impact-map.json");   // 2.142.0 더하기만 한 impact-map은 판단에서 뺀다
  // 2.127.0: 데이터 테스트 파일 자체(heavyTestPaths, 새로 추가한 것 포함)를 바꾸면 그 테스트를 돌려야 하니 데이터로 본다.
  const dataImpact = { dataPaths: Array.isArray(dataPaths) ? dataPaths : [], heavyTestPaths: Array.isArray(heavyGlobs) ? heavyGlobs : [] };
  for (const f of changed) {
    const g = dataFileReason(f, dataImpact);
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
  // 데이터만 기준 모드: 화면 경로 파일이라도 데이터 테스트가 불러 쓰면 전체(목록이 있으니 확인 가능).
  if (mode === "data-only" && deps instanceof Map) {
    const cfg = changed.find((f) => match(f, RUNNER_CONFIG));
    if (cfg) return { full: true, why: `테스트 실행 설정 변경: ${cfg}` };
    const used = changed.find((f) => deps.has(f));
    if (used) return { full: true, why: `데이터 테스트가 불러 씀: ${used} (${deps.get(used)[0]})` };
  }
  // 화면만인 파일이라도 데이터 테스트가 그 글자를 확인하면 그 테스트 파일은 돌린다.
  const tests = new Set();
  for (const f of changed) for (const t of refs?.get(f) ?? []) {
    if (!/\.py$/.test(t) || !SAFE.test(t)) return { full: true, why: `${f}를 ${t}가 읽음(일부만 돌릴 수 없는 테스트)` };
    tests.add(t);
  }
  if (tests.size) return { full: false, tests: [...tests].sort(), why: `바뀐 파일 ${changed.length}개 모두 ${other ? "데이터 테스트와 무관하거나 테스트가 글자로 읽기만 함" : "화면만"} — 그 파일을 읽는 데이터 테스트 ${tests.size}개만 돌림` };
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
  const globs = heavyGlobs ?? [];
  const link = (r, t) => { if (r === t) return; if (!out.has(r)) out.set(r, []); if (!out.get(r).includes(t)) out.get(r).push(t); };
  // 데이터 테스트 위치를 안 적었으면(heavyTestPaths 없음) JS 데이터 테스트를 못 찾는다 → 모름(2.127.0 점검 구멍 7).
  if (!globs.length) out.unknown = "heavyTestPaths(데이터 테스트 위치)를 안 적음";
  // 테스트 실행 설정 중 JS 파일(vitest·vite·jest 설정)도 출발점: 그 안의 setupFiles 같은 파일을 따라간다(점검 구멍 5).
  const heavy = files.filter((f) => JS.test(f) && (isHeavyTest(f) || match(f, globs) || match(f, RUNNER_JS)));
  // 파이썬 데이터 테스트와 그 테스트가 불러 쓰는 저장소 .py 모듈: 글자로 적힌 경로는 잇고, 무엇을 읽는지 글자로 못 정하는 읽기
  // (glob·listdir·walk·iterdir·subprocess, 경로처럼 보이는 글자를 f-string·format·%·+ 잇기로 계산, 읽기 호출에 글자 아닌 경로)가 있으면 모름 → 전체(Claude 검수 지적 5, 점검 구멍 1·8).
  for (const t of files.filter((f) => /\.py$/.test(f) && (isHeavyTest(f) || match(f, globs)))) {
    const seen = new Set([t]), todo = [t];
    while (todo.length) {
      const f = todo.pop();
      let text = "";
      try { text = readFile(f); } catch { out.unknown = `${f}를 못 읽음`; continue; }
      const hit = PY_DYNAMIC.exec(text);
      if (hit) out.unknown = `파이썬 데이터 테스트 쪽 ${f}가 읽는 파일을 글자로 못 정함(${hit[0].trim().slice(0, 30)})`;
      else { const why = pyDynamicRead(text); if (why) out.unknown = `파이썬 데이터 테스트 쪽 ${f}: ${why}`; }
      // 테스트 자신이 글자로 읽는 파일은 heavyRefs가 잇는다(바뀌면 그 테스트만 골라 돌림). 불러 쓰는 모듈이 읽는 파일은
      // 어느 테스트가 쓰는지 몰라 deps에 넣어 전체로 본다(Claude 검수 지적 8).
      if (f !== t) for (const r of textRefs(text, f, set, byName)) link(r, t);
      for (const r of pyImports(text, f, set)) if (!seen.has(r)) { seen.add(r); link(r, t); todo.push(r); }
    }
  }
  // JS·파이썬·SQL이 아닌 데이터 테스트(셸 스크립트 등)는 무엇을 부르는지 못 본다 → 모름(2.127.0, 스스로 찾은 구멍).
  const other = files.find((f) => match(f, globs) && !JS.test(f) && !/\.(py|sql|json|md|txt|snap)$/.test(f) && /\.(sh|bash|zsh|ps1|rb|go|rs|java|kt)$|(^|\/)[^./]+$/.test(f));
  if (other) out.unknown = `JS가 아닌 데이터 테스트 ${other}`;
  const resolve = (from, spec) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    for (const c of [base, ...[".mjs", ".js", ".ts", ".tsx", ".cjs", ".jsx", ".mts", ".json"].map((e) => base + e), ...["index.mjs", "index.js", "index.ts", "index.tsx"].map((i) => `${base}/${i}`)]) if (set.has(c)) return c;
    // TS ESM: "./a.js"가 a.ts를 가리킴
    const ts = base.replace(/\.(m?)js$/, ".$1ts");
    if (ts !== base && set.has(ts)) return ts;
    return null;
  };
  for (const t of heavy) {
    const seen = new Set([t]), todo = [t];
    while (todo.length) {
      const f = todo.pop();
      if (!JS.test(f)) continue;
      let raw = "";
      try { raw = readFile(f); } catch { out.unknown = `${f}를 못 읽음`; continue; }
      const text = stripJsComments(raw);   // 주석 안 글자로 import를 놓치거나 잘못 세지 않게(점검 구멍 3)
      // 글자로 읽는 파일(fs.readFileSync("config/rules.json"), new URL("../data/x.json", import.meta.url))도 잇는다.
      // 글자로 찾은 JS 파일은 끝까지 따라간다(require(path.join(...)) 같은 꼴, 점검 구멍 3·4).
      for (const r of textRefs(text, f, set, byName)) {
        link(r, t);
        if (JS.test(r) && !seen.has(r)) { seen.add(r); todo.push(r); }
      }
      if (DIR_READ.test(text)) out.unknown = `${f}가 폴더 통째·숨은 방법(glob·createRequire·dotenv)으로 읽음`;
      else if (RUNS_OTHER.test(text)) out.unknown = `${f}가 다른 파일을 따로 실행함(자식 프로세스·워커)`;
      else if (DYN_IMPORT.test(text)) out.unknown = `${f}가 계산한 경로로 require·import 함`;
      else { const why = dynamicRead(text, f, set); if (why) out.unknown = `${f}: ${why}`; }
      for (const m of text.matchAll(IMPORT)) {
        const spec = m[1];
        if (/^(?:@\/|~\/|#|\/)/.test(spec)) { out.unknown = `${f}의 별칭 import ${spec}`; continue; }
        if (!spec.startsWith(".")) {
          // 패키지·node: 내장은 건너뜀. package.json에 없는 이름(작업 공간 패키지·tsconfig 별칭일 수 있음)은 모름 → 전체.
          const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
          if (pkgNames && !spec.startsWith("node:") && !BUILTIN.has(name) && !pkgNames.has(name)) out.unknown = `${f}의 import ${spec}가 package.json에 없음(또는 저장소 안 패키지)`;
          continue;
        }
        const r = resolve(f, spec);
        if (!r) { out.unknown = `${f}의 ${spec}를 못 찾음`; continue; }
        link(r, t);
        if (!seen.has(r)) { seen.add(r); todo.push(r); }
      }
    }
  }
  return out;
}

/** JS 주석을 지운다(글자·템플릿 안은 그대로). 줄 수는 유지. */
export function stripJsComments(src) {
  let out = "", q = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (q) { out += c; if (c === "\\") { out += n ?? ""; i++; } else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") { q = c; out += c; continue; }
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && n === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) { if (src[i] === "\n") out += "\n"; i++; } i++; continue; }
    out += c;
  }
  return out;
}

const PY_READ = /\bopen\s*\(|\.(?:read_text|read_bytes|open)\s*\(|\b(?:read_csv|read_json|read_parquet|read_excel|read_table|read_pickle|read_feather|loadtxt|genfromtxt|read_sql)\s*\(|\b(?:np|numpy|torch|joblib)\.load\s*\(|\b(?:sqlite3|duckdb)\.connect\s*\(/g;   // 서버 DB 연결(psycopg 등)은 저장소 파일을 안 읽음 — 파일 DB만
const PY_LIT = /^[rRbBuU]{0,2}(["'])[^"'\n]*\1$/;
const PY_DIR = /^(?:ROOT|HERE|BASE|BASE_DIR|ROOT_DIR|REPO|DATA_DIR|(?:pathlib\.)?Path\(__file__\)(?:\.resolve\(\)|\.absolute\(\))?(?:\.parent|\.parents\[\d\])*|Path\.cwd\(\)|__file__|os\.path\.dirname\((?:os\.path\.abspath\()?__file__\)?\))$/;
/** 그 파일에서 `이름 = Path(__file__).resolve().parents[1]` 처럼 저장소 안 폴더로 정해진 이름들(root, here 등). */
export function pyDirNames(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/^[ \t]*([A-Za-z_]\w*)[ \t]*=[ \t]*([^\n#]+)/gm)) if (PY_DIR.test(m[2].trim())) out.add(m[1]);
  return out;
}
/** 파이썬 경로 식이 글자로 정해지는지: "a.json", ROOT / "a" / "b.json", os.path.join(ROOT, "a.json"), Path("a.json"). */
export function pyStaticPath(expr, dirs = new Set()) {
  const isDir = (x) => PY_DIR.test(x) || dirs.has(x);
  let e = String(expr ?? "").trim();
  while (/^\(([\s\S]*)\)$/.test(e) && balanced(e.slice(1, -1))) e = e.slice(1, -1).trim();
  if (PY_LIT.test(e)) return true;
  let m = /^(?:pathlib\.)?Path\s*\(([\s\S]*)\)$/.exec(e);
  if (m) return splitTop(m[1]).every((x) => PY_LIT.test(x.trim()) || isDir(x.trim())) && splitTop(m[1]).some((x) => PY_LIT.test(x.trim()));
  m = /^os\.path\.join\s*\(([\s\S]*)\)$/.exec(e);
  if (m) return splitTop(m[1]).every((x) => PY_LIT.test(x.trim()) || isDir(x.trim()));
  const parts = splitSlash(e);
  if (parts.length > 1) return parts.every((x) => PY_LIT.test(x) || isDir(x) || pyStaticPath(x, dirs)) && parts.some((x) => PY_LIT.test(x));
  return false;
}
function balanced(s) { let d = 0; for (const c of s) { if (c === "(") d++; else if (c === ")" && --d < 0) return false; } return d === 0; }
/** 괄호 깊이 0의 '/'로 나눔(글자 안은 그대로). */
function splitSlash(s) {
  const out = []; let depth = 0, q = null, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === "\\") cur += s[++i] ?? ""; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === "/" && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += c;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}
/** 메서드 호출(.read_text( 등) 바로 앞의 받는 쪽 식. 괄호 식이면 그 괄호째, 아니면 이름. */
function receiverBefore(text, at) {
  let i = at - 1;
  if (text[i] === ")") {
    let d = 0;
    for (; i >= 0; i--) { if (text[i] === ")") d++; else if (text[i] === "(" && --d === 0) break; }
    let j = i - 1;
    while (j >= 0 && /[\w.]/.test(text[j])) j--;   // Path(...) 처럼 이름이 붙은 호출
    return text.slice(j + 1, at);
  }
  let j = i;
  while (j >= 0 && /[\w.]/.test(text[j])) j--;
  return text.slice(j + 1, at);
}
/** 파이썬 읽기 호출 중 하나라도 대상을 글자로 못 정하면 그 이유, 다 정해지면 ''. JS의 dynamicRead와 같은 규칙(Claude 검수 지적 8). */
/**
 * 2.130.0 (Claude 검수 지적 1): 경로처럼 보이는 글자('/'나 확장자 포함)를 f-string·format·%·+ 잇기로 계산하면 모름.
 * PY_READ는 아는 읽기 함수만 모은 목록이라, 목록 밖 읽기(configparser .read, polars scan_*, openpyxl, h5py 등)에 계산한 경로를
 * 넘기는 것을 이것으로 막는다. 경로처럼 안 보이는 글자 잇기(퀀트 `t + "-01"`)는 모름으로 안 본다.
 */
const PATHISH = (c) => /\//.test(c) || /\.[A-Za-z][A-Za-z0-9_]{0,15}(?=$|[\s{}'"])/.test(c);
export function pyComputedPath(text) {
  const t = String(text);
  for (const m of t.matchAll(/([rRbBuUfF]{0,2})(["'])((?:\\.|(?!\2)[^\\\n])*)\2/g)) {
    const [lit, pre, , body] = m;
    if (!PATHISH(body.replace(/\{[^{}]*\}/g, (x) => /\.[A-Za-z]/.test(x) ? "" : x))) continue;
    const before = t.slice(0, m.index).replace(/\s+$/, ""), after = t.slice(m.index + lit.length);
    const fstr = /f/i.test(pre) && /\{[^{}]+\}/.test(body);
    if (fstr || /^\s*\.format\s*\(/.test(after) || /^\s*%/.test(after) || /^\s*\+/.test(after) || before.endsWith("+"))
      return `읽는 파일을 글자로 못 정함(경로를 계산해 만듦: ${lit.slice(0, 40)})`;
  }
  return "";
}
export function pyDynamicRead(text) {
  const computed = pyComputedPath(text);
  if (computed) return computed;
  const dirs = pyDirNames(text);
  for (const m of text.matchAll(PY_READ)) {
    const name = m[0].replace(/\s*\($/, "");
    if (/\bdef\s+$/.test(text.slice(Math.max(0, m.index - 8), m.index))) continue;   // def connect(...) / def load(...) 는 함수 만들기지 읽기가 아님
    if (name.startsWith(".")) {
      const recv = receiverBefore(text, m.index);
      if (!pyStaticPath(recv, dirs)) return `읽는 파일을 글자로 못 정함(${recv.slice(0, 40)}${name}())`;
      continue;
    }
    const args = argsAt(text, m.index + m[0].length);
    const first = args === null ? "" : (splitTop(args)[0] ?? "");
    if (name === "load" && /\b(?:json|pickle|tomllib|toml|marshal)\.$/.test(text.slice(Math.max(0, m.index - 10), m.index))) continue;   // 파일 객체를 받음: 그 파일을 연 open(...)이 따로 걸린다
    if (!pyStaticPath(first, dirs)) return `읽는 파일을 글자로 못 정함(${name}(${first.slice(0, 40)}))`;
  }
  return "";
}

/** 파이썬 import → 저장소 .py 파일(못 찾으면 바깥 패키지로 보고 건너뜀). 상대 import(from .x)는 그 파일 폴더 기준. */
export function pyImports(text, from, set) {
  const out = [];
  const cands = (mod, baseDir) => {
    const rel = mod.replace(/\./g, "/");
    const roots = baseDir !== null ? [baseDir] : ["", "src", path.posix.dirname(from)];
    return roots.flatMap((r) => [path.posix.join(r, `${rel}.py`), path.posix.join(r, rel, "__init__.py")]).map((c) => path.posix.normalize(c));
  };
  for (const m of text.matchAll(/^[ \t]*(?:from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+([\w., \t()*]+)|import[ \t]+([\w., \t]+))/gm)) {
    const mods = [];
    if (m[4]) mods.push(...m[4].split(",").map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean).map((x) => [x, null]));
    else {
      const dots = m[1].length, mod = m[2];
      let base = null;
      if (dots) { base = path.posix.dirname(from); for (let k = 1; k < dots; k++) base = path.posix.dirname(base); }
      const names = m[3].replace(/[()]/g, "").split(",").map((x) => x.trim().split(/\s+as\s+/)[0]).filter((x) => x && x !== "*");
      if (mod) mods.push([mod, base]);
      for (const nm of names) mods.push([mod ? `${mod}.${nm}` : nm, base]);   // from pkg import sub(모듈일 수 있음)
    }
    for (const [mod, base] of mods) { const hit = cands(mod, base).find((c) => set.has(c)); if (hit && hit !== from) out.push(hit); }
  }
  return [...new Set(out)];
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
// 폴더 통째 읽기·다른 프로그램 실행·동적 import만 본다. 글자 잇기·f-string·format으로 만든 경로는 그 값을 넘기는 읽기 호출에서
// pyDynamicRead가 잡는다(읽기 인자가 글자가 아니면 모름). 모듈 아무 데나 있는 글자 잇기까지 모름으로 보면 파이썬 저장소는 늘 전체가 된다(퀀트 실측 2026-12-19).
export const PY_DYNAMIC = /\.r?glob\s*\(|\bglob\.i?glob\s*\(|\bos\.(?:listdir|scandir|walk)\s*\(|\.iterdir\s*\(|\b(?:subprocess|os\.system|os\.popen)\b|\bimportlib\b|\b__import__\s*\(/;
// require·import()의 인자가 글자 하나가 아님(계산한 경로) → 모름(점검 구멍 4).
const DYN_IMPORT = /\b(?:require|import)\s*\(\s*(?!["'][^"'`$\n]*["']\s*[,)]|`[^`$]*`\s*[,)])/;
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
 * @param {string[]} gone 이번 변경에서 지운 파일(못 읽는 게 정상)
 * @returns {Map<string, string[]> & {unknown?: string}}
 */
export function heavyRefs(files, readFile, heavyGlobs = [], gone = []) {
  const set = new Set(files), out = new Map(), byName = namesOf(files);
  // 2.127.0: heavyTestPaths로 정한 파이썬·SQL 데이터 테스트(tests/ 밖)도 훑는다(Claude 검수 지적 6).
  for (const t of files.filter((f) => isHeavyTest(f) || (/\.(py|sql)$/.test(f) && match(f, heavyGlobs ?? [])))) {
    let text = "";
    // 2.223.0: 이번에 지운 테스트(gone)가 아닌데 못 읽었으면 그 테스트가 무엇을 읽는지 모른다 → unknown(decide가 전체).
    try { text = readFile(t); } catch { if (!gone.includes(t)) out.unknown = `${t}를 못 읽음`; continue; }
    for (const f of textRefs(text, t, set, byName)) {   // 테스트 폴더 기준 상대 경로도(점검 구멍 8)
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
export function lightCoversData(files, lightPaths, dataPaths = [], heavyTestPaths = []) {
  // 2.151.0: decide와 같은 데이터 규칙(데이터 테스트 위치 heavyTestPaths 포함) — 예전엔 heavyTestPaths를 안 봤다.
  const dataImpact = { dataPaths: dataPaths ?? [], heavyTestPaths: heavyTestPaths ?? [] };
  const out = [];
  for (const f of files ?? []) {
    const glob = match(f, lightPaths ?? []);
    const d = glob && dataFileReason(f, dataImpact);
    if (d) out.push({ file: f, glob, data: d });
  }
  return out;
}

/** package.json의 바깥 패키지 이름. workspace:·file:·link:·portal: 버전은 저장소 안이라 뺀다(점검 구멍 6). */
export function externalPackages(p) {
  return new Set(["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
    .flatMap((k) => Object.entries(p?.[k] ?? {})).filter(([, v]) => !/^(?:workspace|file|link|portal):/.test(String(v))).map(([n]) => n));
}
/** package.json의 의존 패키지 이름(못 읽으면 null → 이름 확인 안 함). 작업 공간(workspaces)이 있으면 그 이름들은 저장소 안이라 빼둔다. */
function packageNames() {
  try {
    const p = JSON.parse(fs.readFileSync("package.json", "utf8"));
    // 작업 공간 저장소(npm·yarn workspaces, pnpm, lerna): 패키지 이름 import가 저장소 파일일 수 있어 모두 모름(점검 구멍 6)
    if (p.workspaces || ["pnpm-workspace.yaml", "lerna.json"].some((f) => fs.existsSync(f))) return new Set();
    return externalPackages(p);
  } catch { return null; }
}

function trackedFiles() {
  try { return execFileSync("git", ["ls-files"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n").filter(Boolean); } catch { return null; }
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

/** 2.162.0: 지금 체크아웃된 코드의 tree sha(PR 검사면 합친 모양). 못 읽으면 null. */
function gitTree() {
  try { return execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; } catch { return null; }
}
/** 2.162.0: GitHub 이벤트 내용(GITHUB_EVENT_PATH). 없거나 못 읽으면 null. */
function readEvent() {
  try { return process.env.GITHUB_EVENT_PATH ? JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : null; } catch { return null; }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const base = process.argv[2] || "origin/main";
  let map = {};
  try { map = JSON.parse(fs.readFileSync(path.resolve("docs/impact-map.json"), "utf8")); } catch { /* 없음 → 언제나 전체 */ }
  const lightPaths = map.lightTestPaths ?? null;
  const tracked = trackedFiles();   // 못 읽으면 null → 바뀐 파일도 모름으로 보고 전체(2.223.0: 예전엔 빈 목록 = 읽는 테스트 없음)
  const changed = tracked ? changedFiles(base) : null;
  const gone = (changed ?? []).filter((f) => !(tracked ?? []).includes(f));
  // 지운 파일도 넣는다: 테스트가 읽던 문서를 지운 PR은 그 테스트를 돌려야 한다(지금 HEAD 목록엔 없음 — PR #654 Codex 지적).
  const refs = Array.isArray(lightPaths) && lightPaths.length
    ? heavyRefs([...new Set([...(tracked ?? []), ...(changed ?? [])])], (f) => fs.readFileSync(f, "utf8"), map.heavyTestPaths ?? [], gone) : null;
  const mode = lightModeOf(map);
  // 지운 파일도 넣는다(heavyRefs와 같은 이유): 데이터 테스트가 읽던 파일을 지운 PR은 그 테스트를 돌려야 한다. 지운 JS 모듈은 못 읽어 모름 → 전체.
  const deps = mode !== "allow" && Array.isArray(lightPaths) && lightPaths.length
    ? heavyDeps([...new Set([...(tracked ?? []), ...(changed ?? [])])], (f) => fs.readFileSync(f, "utf8"), map.heavyTestPaths ?? [], packageNames()) : null;
  // 2.142.0: impact-map이 바뀌었으면 기준(base) 판과 비교해 '이번 파일을 목록에 더하기만'인지 본다.
  let impactGrew = false;
  if ((changed ?? []).includes("docs/impact-map.json")) {
    let baseMap = null;
    try { baseMap = JSON.parse(execFileSync("git", ["show", `${base}:docs/impact-map.json`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })); } catch { baseMap = null; }
    const g = impactGrowthOnly({ base: baseMap, head: map, changed });
    impactGrew = g.ok;
    console.log(`impact-map 변경 판단: ${g.why}`);
  }
  let r = decide({ changed, lightPaths, dataPaths: map.dataPaths ?? [], event: process.env.GITHUB_EVENT_NAME, refs, mode, deps, heavyGlobs: map.heavyTestPaths ?? [], impactGrew });
  // 2.162.0: 지금 검사하는 코드의 tree. 최종 PR이면 스텝 PR이 같은 tree로 전체 테스트를 이미 통과했는지(엔진이 PR 본문에 남긴 표식) 본다.
  const tree = gitTree();
  if (r.full) {
    const reuse = reuseFromEvent({ event: readEvent(), tree, repo: process.env.GITHUB_REPOSITORY, owner: process.env.GITHUB_REPOSITORY_OWNER });
    if (reuse.ok) r = { full: false, tests: [], why: `${reuse.why} — 전체 테스트는 다시 돌리지 않음(가벼운 검사·빌드는 그대로)` };
    else console.log(`최종 PR 검사 재사용 안 함: ${reuse.why}`);
  }
  const line = `전체 테스트 ${r.full ? "실행" : "건너뜀(가벼운 검사만)"}: ${r.why}${r.tests?.length ? ` (${r.tests.join(", ")})` : ""}`;
  console.log(line);
  // 2.162.0: 판단과 tree를 알림으로 남긴다 → 이 검사의 annotation. 엔진이 최종 PR을 열 때 읽는다(ci-reuse.mjs).
  console.log(noticeLine({ full: r.full, tree }));
  writeOutputs({ full: r.full, tests: (r.tests ?? []).join(" ") });
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}
