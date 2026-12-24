#!/usr/bin/env node
// 구조 변경 ↔ 문서 정합성 검사 (결정적, AI 호출 없음). 규칙: 저장소의 docs/impact-map.json.
//   node scripts/orch/doc-sync.mjs [base-ref]   (CI test 잡에서 실행, 기본 base: origin/main)
// 1) 영향 규칙: 바뀐 파일이 규칙의 when 경로에 걸리면, 같은 변경(base...HEAD)에서 must 파일 중 하나 이상도 바뀌어야 한다.
//    - (2.90.1) must에 docs/architecture.json이 있으면 그 파일은 꼭 같이(다른 문서만으로는 통과 안 함). 면제 `Arch-Impact: none - 이유`.
//    - main으로 가는 PR·main push(= 최종 반영)에서는 실패, 스텝 PR(orch/run-* 대상)에서는 경고만(문서는 뒤 스텝에 넣어도 됨).
//    - 정말 문서 영향이 없으면 커밋 메시지에 `Docs-Impact: none - <이유>` 줄을 남긴다(검수가 이유를 본다).
// 2) 환경변수 명세: 워크플로의 secrets.X·vars.X, 코드의 process.env.X·os.environ["X"]·os.getenv("X") 이름이
//    envDoc 파일의 설정표(첫 칸 `이름`)에 모두 있어야 한다. 값은 읽지도 출력하지도 않는다. 항상 실패 처리.
// 3) (2.33.0) 구조 지도: impact-map `structureRoots`(모듈 폴더 glob, 예 "quant/*/", "app/*/")에 걸리는 폴더(= 모듈)는
//    docs/architecture.json 어딘가에 그 경로가 글자로 있어야 한다(보통 '코드 지도' 표: 경로 | 하는 일).
//    - 이번 변경에서 새로 생긴 모듈이 빠졌으면 영향 규칙과 같이 main 대상은 실패, 스텝 PR은 경고.
//    - 원래부터 빠진 모듈은 안내만(ℹ️). 정말 구조와 무관하면 그 폴더 파일을 만든 커밋에 `Arch-Impact: none - <이유>`.
//    상황판 구조 탭은 main의 architecture.json을 바로 읽으므로, 반영되면 화면 구조도 바로 바뀐다.
// 4) (2.46.0) 새 화면은 화면 테스트에: scripts/screens/run.mjs가 있는 저장소에서 새 화면 경로(app/**/page.*)는
//    scripts/screens/ 코드에 그 경로가 있어야 한다(테스트가 연다). 판정은 screen-routes.mjs, 면제 `Screens-Impact: none - <이유>`.
// 5) (2.105.0) 문서 속 테스트 개수: docs/ORCH_MANUAL.md·docs/PM_HANDOFF.md에 "`weeklyLock.test` 17개"처럼 (백틱 이름 바로 뒤) 쓴 개수가
//    그 테스트 파일의 실제 test(·it( 수와 맞는지 본다. 이번 변경에서 바뀐 줄이 틀리면 실패, 원래부터 틀린 줄은 안내만(옛 기록은 그때 숫자라서).
//    이번에 더한 수는 "N개 추가"로 쓰면 세지 않는다. 파일을 못 찾거나 여러 개면 건너뛴다. 근거: 허브 #662 — 매뉴얼에 5개라 썼는데 실제 17개(검수 FAIL 5.2분).
// 6) (2.196.0) 변경 기록: docs/changes가 있는 저장소(허브)는 바뀐 기록 파일의 형식·번호·같이 고친 문서를 확인하고, 공통 엔진(규칙의 engine: true)이
//    바뀌었으면 새 기록(engine: true)이 있어야 한다. 형식 오류는 스텝 PR도 실패, 기록이 빠진 것은 영향 규칙처럼 main 대상만 실패.
// 이 파일은 scripts/orch/ 에 있어 구현 AI가 바꿀 수 없고, 모든 프로젝트에 같은 내용으로 설치된다.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { docsNotice, RUN_REF_RE } from "./ci-reuse.mjs";
import { changeErrors, CHANGES_DIR } from "./changes.mjs";
import { isGlobPath, normPath, pathsOverlap } from "./core.mjs";
import { globRe, escRe } from "./data-files.mjs";
import { screenRoutesCheck, screensTextOf, screensScriptProblem, SCREENS_WAIVER_RE } from "./screen-routes.mjs";

export { globRe };
const matchAny = (f, globs) => globs.some((g) => globRe(g).test(f));

export const WAIVER_RE = /^Docs-Impact:\s*none\s*-\s*\S/im;
export const ARCH_WAIVER_RE = /^Arch-Impact:\s*none\s*-\s*\S/im;
/**
 * 면제 범위: `Docs-Impact: none - 이유`는 그 줄을 단 커밋이 바꾼 파일에만 적용한다.
 * 같은 파일을 면제 없는 커밋도 바꿨으면 면제되지 않는다.
 * @param {{msg: string, files: string[]}[]} commits
 * @returns {Set<string>} 면제된 파일
 */
export function waivedFiles(commits, re = WAIVER_RE) {
  const waived = new Set(), plain = new Set();
  for (const c of commits) for (const f of c.files) (re.test(c.msg) ? waived : plain).add(f);
  for (const f of plain) waived.delete(f);
  return waived;
}

export const ARCH_DOC = "docs/architecture.json";
/**
 * 영향 규칙 판정 → [{rule, hit:[파일], must, why, arch?}] (위반만).
 * 2.90.1: must에 docs/architecture.json이 있는 규칙은 다른 문서만 바꿔서는 통과하지 않는다 — 구조 그림은 꼭 같이
 * (사용자 12-11 "아키텍쳐도 기능수정시 같이반영되게"; 12-12 진단: 인수인계만 고치고 그림을 빠뜨려도 통과하던 구멍).
 * 구조와 정말 무관하면 그 파일을 바꾼 커밋에 `Arch-Impact: none - 이유`(archWaived).
 */
export function impactViolations(changed, rules, archWaived = new Set()) {
  const out = [];
  for (const r of rules ?? []) {
    const hit = changed.filter((f) => matchAny(f, r.when) && !matchAny(f, r.except ?? []));
    if (!hit.length) continue;
    if (!changed.some((f) => matchAny(f, r.must))) { out.push({ rule: r.id, hit, must: r.must, why: r.why }); continue; }
    const archHit = hit.filter((f) => !archWaived.has(f));
    if ((r.must ?? []).includes(ARCH_DOC) && archHit.length && !changed.includes(ARCH_DOC)) out.push({ rule: r.id, hit: archHit, must: [ARCH_DOC], why: r.why, arch: true });
  }
  return out;
}

/**
 * 2.206.0: 이대로면 마지막 반영 검사가 실패할 규칙 → impactViolations와 같은 모양(구조 그림이 꼭 필요하면 arch와 also). 스텝 CI는 경고만 하므로
 * 마지막 PR에서야 드러나 고치고 다시 검수하느라 11분씩 걸렸다(퀀트 #363·#694). later: 아직 안 끝난 다른 스텝(같이 도는 것 포함)의 경로.
 * 다른 스텝이 그 문서를 맡았거나, 그 문서가 필요한 파일(규칙 when에서 except를 뺀 것)을 바꿀 수 있으면 말하지 않는다 — 같이 도는 두 스텝이 같은 문서를
 * 각자 고치면 합칠 때 충돌해 다시 구현한다. 남은 스텝이 없으면(마지막 스텝) 앞 스텝이 바꾼 파일 때문이어도 말한다. 그 밖에는 이번에 바꾼 파일 때문일 때만.
 * null이면(경로를 모르는 스텝이 있음) 모르므로 말하지 않는다.
 */
export function docsLeft({ changed, mine, rules, later, commits = [] }) {
  if (!Array.isArray(later)) return [];
  const waived = waivedFiles(commits), archWaived = waivedFiles(commits, ARCH_WAIVER_RE);   // 마지막 검사와 같은 면제(Docs-Impact·Arch-Impact: none - 이유)
  const needs = (p, doc) => (rules ?? []).some((r) => (r.must ?? []).some((m) => mayWrite(m, doc)) && (r.when ?? []).some((w) => mayWrite(p, w)) && !allExcept(p, r.except));
  return impactViolations(changed.filter((f) => !waived.has(f)), rules, archWaived)
    .map((v) => {
      const hit = v.hit.filter((f) => !archWaived.has(f));
      return v.arch || !v.must.includes(ARCH_DOC) || !hit.length ? v : { ...v, must: [ARCH_DOC], arch: true, also: v.must.filter((m) => m !== ARCH_DOC) };   // 구조 그림만은 다른 문서로 대신할 수 없다
    })
    .filter((v) => (!later.length || v.hit.some((f) => mine.includes(f))) && !v.must.some((m) => later.some((p) => mayWrite(p, m) || needs(p, m))));
}
/** 스텝 경로 p가 맡는 파일이 모두 except에 걸리나(테스트 파일만 맡은 스텝 등). 글롭·폴더는 그 안의 보기 이름 하나로 본다. */
function allExcept(p, except) {
  const s = normPath(p).replace(/\*+/g, "x");
  return !!s && (matchAny(s, except ?? []) || (!FILE_RE.test(s) && matchAny(`${s}/x`, except ?? [])));
}
const FILE_RE = /\.(?:mdx?|[mc]?[jt]sx?|json|py|ipynb|ya?ml|css|html?|sql|txt|csv|sh|toml|svg|png)$/i;   // 이름에 점이 있는 폴더(lab/v1.2)와 가른다
/**
 * 경로 두 개(파일·폴더·글롭)가 같은 파일을 가리킬 수 있나. pathsOverlap은 글롭이면 무조건 겹친다고 보므로, 여기서는 조각별로 맞춰 본다.
 * 글롭끼리와 globRe가 모르는 글롭(`?`·`{}`·`[]`)은 첫 글롭 앞까지의 폴더로만 본다(넓게 = 말하지 않는 쪽).
 */
export function mayWrite(a, b) {
  const x = normPath(a), y = normPath(b);
  if (!x || !y) return true;
  const xg = isGlobPath(x), yg = isGlobPath(y);
  if (!xg && !yg) return pathsOverlap([x], [y]);
  const [glob, other] = xg ? [x, y] : [y, x];
  if ((xg && yg) || /[?{}[\]]/.test(glob)) {
    const root = (s) => { const segs = s.split("/"), i = segs.findIndex(isGlobPath); return (i < 0 ? segs : segs.slice(0, i)).join("/"); };
    const p = root(glob), q = root(other);
    return !p || !q || p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`);
  }
  const g = glob.split("/"), s = other.split("/"), file = FILE_RE.test(other);
  const meet = (i, j) => {
    if (j === s.length) return i === g.length || !file || g.slice(i).every((t) => t === "**");   // 폴더면 그 안에 맞는 파일이 있을 수 있다
    if (i === g.length) return !FILE_RE.test(glob);   // `src/*/`처럼 폴더를 가리키는 글롭이면 그 안의 것도
    if (g[i] === "**") return meet(i + 1, j) || meet(i, j + 1);
    return g[i].includes("**") || (globRe(g[i]).test(s[j]) && meet(i + 1, j + 1));
  };
  return meet(0, 0);
}

/**
 * 2.199.0: 규칙은 지켰지만(must 하나는 고침) 같은 규칙의 다른 문서를 안 고친 것 → [{rule, missing}]. 검수는 남은 문서도 요구해 PM PR이
 * 여섯 번 되돌아왔다(퀀트 #654·#664·#677, 티칭 #315, 대시보드 #243). 올리기 전 검사만 쓴다(CI 판정은 그대로).
 * 안 고쳐도 되면 커밋 글에 `Docs-Skip: <문서> - 이유`(구조 그림은 이미 있는 `Arch-Impact: none`도 됨). edited: 면제된 커밋이 고친 것까지 모두. must가 글롭이면(변경 기록 등) 그 규칙은 기록의 docs 칸이 맡으므로 보지 않는다.
 */
export function partialDocs(changed, rules, messages = [], { edited = changed, archWaived = new Set() } = {}) {
  const skip = new Set(messages.flatMap((m) => [...String(m ?? "").matchAll(/^Docs-Skip:[ \t]*(\S+)[ \t]*-[ \t]*\S/gim)].map((x) => x[1])));
  const out = [];
  for (const r of rules ?? []) {
    const must = r.must ?? [];
    if (must.length < 2 || must.some((m) => /[*?]/.test(m))) continue;
    const hit = changed.filter((f) => matchAny(f, r.when) && !matchAny(f, r.except ?? []));
    if (!hit.length || !edited.some((f) => must.includes(f))) continue;
    const missing = must.filter((m) => !edited.includes(m) && !skip.has(m) && !(m === ARCH_DOC && hit.every((f) => archWaived.has(f))));
    if (missing.length) out.push({ rule: r.id, missing });
  }
  return out;
}

/** structureRoots 글롭을 검증된 폴더 글롭 목록으로(끝 / 붙임, 빈 값·** 제외). */
export function structureRootsOf(cfg) {
  return (Array.isArray(cfg?.structureRoots) ? cfg.structureRoots : [])
    .filter((g) => typeof g === "string" && g.trim() && !g.includes("**"))
    .map((g) => g.trim().replace(/\/*$/, "/"));
}

/** 파일 목록 → structureRoots에 걸리는 모듈 폴더(정렬). 폴더 안에 파일이 있어야 모듈. */
export function modulesOf(files, roots) {
  const out = new Set();
  for (const root of roots) {
    const n = root.split("/").filter(Boolean).length;
    const re = globRe(root.replace(/\/$/, ""));
    for (const f of files) {
      const parts = String(f).split("/");
      if (parts.length <= n) continue;
      const dir = parts.slice(0, n).join("/");
      if (/(^|\/)(__pycache__|node_modules|\.[^/]*)$/.test(dir)) continue;
      if (re.test(dir)) out.add(dir);
    }
  }
  return [...out].sort();
}

/**
 * 구조 문서 글자에 모듈 경로가 "그 경로 그대로" 있는가(2.33.0).
 * 앞뒤가 경로 글자(영문·숫자·_ . / -)로 이어지면 다른 경로의 일부로 보고 인정하지 않는다
 * (예: "app/newsletter"가 있어도 "app/news"는 없음, "src/app/news"도 "app/news"가 아님).
 */
export function mentionsPath(text, mod) {
  const esc = escRe(mod);
  return new RegExp(`(?<![\\w./-])${esc}(?![\\w-]|\\.\\w|/[\\w])`, "u").test(String(text ?? ""));
}

/**
 * 구조 지도 판정. head/base: 그 시점 추적 파일 목록, archText: docs/architecture.json 글자, waived: Arch-Impact 면제 파일.
 * @returns {{added: string[], missingNew: string[], missingOld: string[]}}
 */
export function structureCheck({ headFiles, baseFiles, roots, archText, waived = new Set() }) {
  const head = modulesOf(headFiles, roots);
  const before = new Set(modulesOf(baseFiles ?? [], roots));
  const text = String(archText ?? "");
  const added = head.filter((m) => !before.has(m));
  const missing = head.filter((m) => !mentionsPath(text, m));
  // 면제는 그 모듈에서 이번에 새로 생긴 파일이 모두 면제 커밋에서만 바뀌었을 때만(파일 하나로 모듈 전체 면제 금지)
  const baseSet = new Set(baseFiles ?? []);
  const newFiles = headFiles.filter((f) => !baseSet.has(f));
  const waivedMods = new Set(modulesOf([...waived], roots).filter((m) => {
    const own = newFiles.filter((f) => modulesOf([f], roots).includes(m));
    return own.length > 0 && own.every((f) => waived.has(f));
  }));
  return {
    added,
    missingNew: missing.filter((m) => !before.has(m) && !waivedMods.has(m)),
    missingOld: missing.filter((m) => before.has(m)),
  };
}

export const ENV_IGNORE = new Set(["GITHUB_TOKEN", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "GITHUB_REPOSITORY", "GITHUB_ENV", "GITHUB_SHA", "GITHUB_REF", "GITHUB_BASE_REF", "GITHUB_HEAD_REF", "GITHUB_EVENT_PATH", "GITHUB_WORKSPACE", "GITHUB_RUN_ID", "GITHUB_ACTIONS", "NODE_ENV", "CI", "PATH", "HOME", "TZ", "PORT", "NEXT_RUNTIME", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "PWD", "TMPDIR", "RUNNER_TEMP"]);

/**
 * 엔진 2.35.0: 허브 엔진 워크플로(engine-*.yml)가 프로젝트(호출한 저장소)의 Variables·Secrets에서 읽는 이름.
 * 프로젝트 저장소 파일에는 안 보여도 엔진이 읽으므로 '안 쓰는 이름'이 아니다.
 * 재발 방지: doc-sync.test가 허브 engine-*.yml에서 뽑은 이름과 이 목록이 같은지 확인한다(엔진이 새 이름을 읽기 시작하면 여기도 같이 늘어야 함).
 */
export const ENGINE_ENV = new Set(["BOT_PAT", "ORCH_ASK", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_AUTH_KEY", "ORCH_AUDIT_FIX", "ORCH_AUTO", "ORCH_CMD_LOCK", "ORCH_CODEX", "ORCH_CODEX_DEV", "ORCH_DAILY_PLANS", "ORCH_FABLE", "ORCH_JOIN_STEPS", "ORCH_LOW_EFFORT", "ORCH_ONE_PR", "ORCH_ONE_QUEUE", "ORCH_RELATED_TESTS", "ORCH_OPUS", "ORCH_PARALLEL", "ORCH_PAUSED", "ORCH_RUN_CATCHUP", "ORCH_SONNET"]);

/** 판정하지 않는 이름(GitHub·실행기·화면 검사 기본값). 소비 쪽에서 빼므로 '안 쓰는 이름'에서도 뺀다. */
export const skippedEnv = (n) => ENV_IGNORE.has(n) || n.startsWith("GITHUB_") || n.startsWith("RUNNER_") || n.startsWith("SCREENS_") || n.startsWith("PW_APT_") || n.startsWith("NEXT_PHASE");

/** 예시 env 파일(.env.example 등)의 이름. 주석으로 꺼 둔 줄(# NAME=)도 예시로 센다. */
export function exampleEnv(text) {
  const out = new Set();
  for (const m of String(text ?? "").matchAll(/^[ \t]*#?[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]*)[ \t]*=/gm)) out.add(m[1]);
  return out;
}
export const EXAMPLE_ENV_RE = /(^|\/)\.env(\.[\w-]+)*\.(example|sample|template)$|(^|\/)\.dev\.vars\.example$/;

/** 텍스트에서 소비하는 환경변수 이름. kind: "workflow" | "code". */
export function envNames(text, kind) {
  const s = new Set();
  const res = kind === "workflow"
    ? [/\$\{\{\s*(?:secrets|vars)\.([A-Z][A-Z0-9_]*)\s*\}\}/g, /\b(?:secrets|vars)\.([A-Z][A-Z0-9_]*)\b/g]
    : [/process\.env\.([A-Z][A-Z0-9_]*)/g, /\benv\??\.([A-Z][A-Z0-9_]{2,})\b/g, /process\.env\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g, /os\.environ(?:\.get)?[\[(]\s*["']([A-Z][A-Z0-9_]*)["']/g, /os\.getenv\(\s*["']([A-Z][A-Z0-9_]*)["']/g];
  for (const re of res) for (const m of text.matchAll(re)) s.add(m[1]);
  return [...s].filter((n) => !skippedEnv(n));
}

/** 설정표 첫 칸(`이름`으로 시작하는 칸)의 `이름` 들 — 한 칸에 `A`·`B`처럼 여럿 있어도 모두. */
export function documentedEnv(md) {
  const out = new Set();
  for (const m of md.matchAll(/^\|\s*(`[A-Z][A-Z0-9_]*`[^|]*)\|/gm)) for (const n of m[1].matchAll(/`([A-Z][A-Z0-9_]*)`/g)) out.add(n[1]);
  return out;
}

function walk(root, rel, out) {
  const d = path.join(root, rel);
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (["node_modules", ".git", ".next", ".test-build", "__pycache__", ".venv", "venv", ".wrangler", ".open-next"].includes(e.name)) continue;
    const r = path.join(rel, e.name);
    if (e.isDirectory()) walk(root, r, out);
    else out.push(r.split(path.sep).join("/"));
  }
  return out;
}

/** 저장소 전체에서 소비 이름 → 처음 본 파일. */
export function consumedEnv(root, cfg) {
  const found = new Map();
  for (const f of walk(root, ".github/workflows", [])) {
    if (!/\.ya?ml$/.test(f)) continue;
    for (const n of envNames(fs.readFileSync(path.join(root, f), "utf8"), "workflow")) if (!found.has(n)) found.set(n, f);
  }
  for (const dir of cfg.codeDirs ?? []) {
    for (const f of walk(root, dir, [])) {
      if (!/\.(m?[jt]sx?|py)$/.test(f) || /\.test\.|(^|\/)tests?\//.test(f)) continue;
      for (const n of envNames(fs.readFileSync(path.join(root, f), "utf8"), "code")) if (!found.has(n)) found.set(n, f);
    }
  }
  return found;
}

export function envViolations(root, cfg) {
  // 2.102.0: envDoc가 없는 저장소(시험장 등)에서 path.join(undefined)로 죽던 것 — 설정표가 없으면 이 확인만 건너뜀.
  if (!cfg.envDoc) return { missing: [], unused: [], skipped: true };
  const doc = path.join(root, cfg.envDoc);
  if (!fs.existsSync(doc)) return { missing: [[`(envDoc ${cfg.envDoc} 없음)`, ""]], unused: [] };
  const documented = documentedEnv(fs.readFileSync(doc, "utf8"));
  const used = consumedEnv(root, cfg);
  const allow = new Set(cfg.envIgnore ?? []);
  const missing = [...used].filter(([n]) => !documented.has(n) && !allow.has(n));
  const keep = (n) => used.has(n) || ENGINE_ENV.has(n) || skippedEnv(n) || (cfg.envExternal ?? []).includes(n);
  const unused = [...documented].filter((n) => !keep(n));
  // 엔진 2.35.0: 예시 env 파일에만 있고 어디서도 안 읽는 이름(지울 후보). 파일 위치는 저장소 어디든.
  const exampleOnly = [];
  for (const f of walk(root, ".", [])) {
    if (!EXAMPLE_ENV_RE.test(f)) continue;
    for (const n of exampleEnv(fs.readFileSync(path.join(root, f), "utf8"))) if (!keep(n) && !exampleOnly.some(([x]) => x === n)) exampleOnly.push([n, f]);
  }
  return { missing, unused, exampleOnly };
}

/** 2.105.0: 테스트 개수를 맞춰 볼 문서. */
export const TEST_COUNT_DOCS = ["docs/ORCH_MANUAL.md", "docs/PM_HANDOFF.md"];
/** 문서 글자 → [{line, name, n}]. "`이름.test` N개"(백틱 바로 뒤 숫자)만 세고, "N개 추가·더·늘" 은 이번에 더한 수라 뺀다. */
export function testCountClaims(text) {
  const out = [];
  String(text ?? "").split("\n").forEach((l, i) => {
    for (const m of l.matchAll(/`([\w./-]+\.test(?:\.[a-z]+)?)`\s?(\d+)\s?개(?!\s?(?:추가|더|늘|증가|새로))/g)) out.push({ line: i + 1, name: m[1], n: Number(m[2]) });
  });
  return out;
}
/** 테스트 파일 글자 → test(·it( 부르는 수(줄 앞, .only·.skip·.todo 포함). */
export function countTests(text) {
  return (String(text ?? "").match(/^[ \t]*(?:test|it)(?:\.(?:only|skip|todo))?\s*\(/gm) ?? []).length;
}
/** 문서의 테스트 이름 → 추적 파일 하나(경로 그대로, 또는 끝 이름·확장자 뺀 이름이 같은 것). 없거나 여러 개면 null. */
export function resolveTestFile(name, files) {
  const same = (f) => f === name || f.endsWith(`/${name}`);
  const noExt = (f) => f.replace(/\.[a-z]+$/, "");
  const hits = (files ?? []).filter((f) => same(f) || (!/\.test\.[a-z]+$/.test(name) && same(noExt(f)) && /\.test\.[a-z]+$/.test(f)));
  return hits.length === 1 ? hits[0] : null;
}
/**
 * docs: [{path, text, changed: Set<줄 번호>|null}] (null = 바뀐 줄을 모름 → 경고), files: 추적 파일 목록, read(f) → 글자.
 * @returns {{bad: object[], old: object[], unknown: object[], checked: number}} bad = 바뀐 줄의 어긋남(실패), old = 원래부터(안내), unknown = 바뀐 줄 모름(경고)
 */
export function testCountCheck({ docs, files, read }) {
  const bad = [], old = [], unknown = [];
  let checked = 0;
  for (const d of docs ?? []) {
    for (const c of testCountClaims(d.text)) {
      const file = resolveTestFile(c.name, files);
      if (!file) continue;
      checked++;
      let actual;
      try { actual = countTests(read(file)); } catch { continue; }
      if (actual === c.n) continue;
      const row = { doc: d.path, line: c.line, name: c.name, file, said: c.n, actual };
      (d.changed === null ? unknown : d.changed.has(c.line) ? bad : old).push(row);
    }
  }
  return { bad, old, unknown, checked };
}
/** `git diff -U0` 출력 → 새 쪽에서 바뀐(더한) 줄 번호. */
export function addedLines(diff) {
  const out = new Set();
  for (const m of String(diff ?? "").matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < n; i++) out.add(start + i);
  }
  return out;
}

const git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * 비교 기준 커밋. 세 검사(영향 규칙·구조/화면 트리·테스트 개수)가 같은 기준을 쓰게 한 곳에 둔다(2.105.0, Codex #692).
 * main에 푸시된 CI에서는 origin/main이 지금 커밋 자체라 merge-base가 HEAD → 바뀐 줄이 0개가 되어 새로 틀린 내용을
 * '옛 기록'으로 넘기던 문제(테스트 개수)를 막으려고, 기준이 HEAD면 바로 앞 커밋(HEAD~1)과 비교한다.
 */
export function diffBase(baseRef, run = git) {
  let base;
  try { base = run(["merge-base", baseRef, "HEAD"]); } catch { base = run(["rev-parse", "HEAD~1"]); }
  if (base === run(["rev-parse", "HEAD"])) base = run(["rev-parse", "HEAD~1"]);
  return base;
}

function main() {
  const root = process.cwd();
  const cfgPath = path.join(root, "docs/impact-map.json");
  if (!fs.existsSync(cfgPath)) { console.error("❌ docs/impact-map.json 없음 — docs/NEW_PROJECT.md 1장"); process.exit(1); }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  let failed = false;

  // 1) 영향 규칙
  const baseRef = process.argv[2] || "origin/main";
  const target = process.env.GITHUB_BASE_REF || (process.env.GITHUB_REF === "refs/heads/main" ? "main" : "");
  const strict = target === "main" || target === "";
  let changed = [], commits = [];
  try {
    const base = diffBase(baseRef);
    changed = git(["diff", "--name-only", "--no-renames", `${base}...HEAD`]).split("\n").filter(Boolean);
    // 병합 커밋(PR CI가 검사하는 GitHub 검사용 merge 포함)은 면제 판단에서 뺀다 — 면제는 실제 작성 커밋에만.
    // 병합에서만 바뀐 파일은 어느 커밋에도 면제되지 않으므로 그대로 검사된다.
    for (const h of git(["rev-list", "--no-merges", `${base}..HEAD`]).split("\n").filter(Boolean)) {
      commits.push({ msg: git(["log", "-1", "--format=%B", h]), files: git(["show", "--name-only", "--format=", h]).split("\n").filter(Boolean) });
    }
  } catch (e) {
    // CI에서 비교 기준이 없으면 검사를 못 한 것이므로 통과시키지 않는다(checkout fetch-depth: 0 필요).
    const msg = `비교 기준(${baseRef})을 못 찾음 — ci.yml checkout에 fetch-depth: 0 필요 (${String(e.message).split("\n")[0]})`;
    if (process.env.GITHUB_ACTIONS && strict) { failed = true; console.log(`❌ ${msg}`); } else console.log(`⚠️ ${msg}, 영향 규칙 건너뜀`);
  }
  const waived = waivedFiles(commits);
  if (waived.size) console.log(`ℹ️ Docs-Impact: none 선언 커밋의 파일 ${waived.size}개는 영향 규칙에서 뺌 (검수가 이유를 확인)`);
  const v = impactViolations(changed.filter((f) => !waived.has(f)), cfg.rules, waivedFiles(commits, ARCH_WAIVER_RE));
  for (const x of v) {
    const msg = x.arch
      ? `${x.rule}: ${x.hit.slice(0, 5).join(", ")} 변경 → 구조 그림 ${ARCH_DOC}도 꼭 함께 갱신해야 함 (${x.why}; 구조와 무관하면 커밋에 Arch-Impact: none - 이유)`
      : `${x.rule}: ${x.hit.slice(0, 5).join(", ")} 변경 → ${x.must.join(" / ")} 중 하나도 함께 갱신해야 함 (${x.why})`;
    if (strict) { failed = true; console.log(`❌ ${msg}`); } else console.log(`⚠️ ${msg} — 스텝 PR이라 경고만, 최종 반영 전까지 갱신`);
  }
  if (!v.length) console.log(`✅ 영향 규칙 ${cfg.rules?.length ?? 0}개: 바뀐 파일 ${changed.length}개, 누락 없음`);

  // 6) 변경 기록 (2.196.0)
  if (fs.existsSync(path.join(root, CHANGES_DIR)) && changed.length) {
    const base = diffBase(baseRef);
    const at = (f) => { try { return git(["show", `${base}:${f}`]); } catch { return null; } };
    const now = (f) => { try { return fs.readFileSync(path.join(root, f), "utf8"); } catch { return null; } };
    const live = changed.filter((f) => !waived.has(f));
    const engineChanged = (cfg.rules ?? []).some((r) => r.engine === true && live.some((f) => matchAny(f, r.when) && !matchAny(f, r.except ?? [])));
    const cr = changeErrors({ changed, head: now, base: at, engineChanged: engineChanged && strict, whole: strict });
    for (const m of cr.errors) { failed = true; console.log(`❌ 변경 기록: ${m}`); }
    if (!cr.errors.length) console.log(`✅ 변경 기록: 새 기록 ${cr.added.length}개${cr.added.length ? ` (${cr.added.map((c) => c.version).join(", ")})` : ""}`);
  }

  // 3)·4)가 쓰는 지금/기준 파일 목록(한 번만 읽음)
  let trees = null;
  const readTrees = () => {
    if (trees) return trees;
    trees = { headFiles: [], baseFiles: null };
    try {
      trees.headFiles = git(["ls-files"]).split("\n").filter(Boolean);
      const base = diffBase(baseRef);
      trees.baseFiles = git(["ls-tree", "-r", "--name-only", base]).split("\n").filter(Boolean);
    } catch (e) { console.log(`⚠️ 비교 기준을 못 읽음(${String(e.message).split("\n")[0]}) — 새 모듈·새 화면 판정 건너뜀`); }
    return trees;
  };

  // 3) 구조 지도 (2.33.0)
  const roots = structureRootsOf(cfg);
  if (roots.length) {
    const { headFiles, baseFiles } = readTrees();
    const archPath = path.join(root, "docs/architecture.json");
    const archText = fs.existsSync(archPath) ? fs.readFileSync(archPath, "utf8") : "";
    const sc = structureCheck({ headFiles, baseFiles: baseFiles ?? headFiles, roots, archText, waived: waivedFiles(commits, ARCH_WAIVER_RE) });
    for (const m of sc.missingNew) {
      const msg = `구조 지도: 새 모듈 \`${m}/\`이 docs/architecture.json에 없음 — '코드 지도' 표에 경로와 하는 일을 한 줄 넣기(구조와 무관하면 커밋에 Arch-Impact: none - 이유)`;
      if (strict) { failed = true; console.log(`❌ ${msg}`); } else console.log(`⚠️ ${msg} — 스텝 PR이라 경고만, 최종 반영 전까지 갱신`);
    }
    if (sc.missingOld.length) console.log(`ℹ️ 구조 지도: 원래부터 docs/architecture.json에 없는 모듈 ${sc.missingOld.length}개 — ${sc.missingOld.slice(0, 12).join(", ")}${sc.missingOld.length > 12 ? " …" : ""}`);
    if (!sc.missingNew.length) console.log(`✅ 구조 지도: 모듈 폴더 규칙 ${roots.length}개, 새 모듈 ${sc.added.length}개 모두 구조 문서에 있음`);
  }

  // 4) 새 화면은 화면 테스트에 (2.46.0)
  {
    const { headFiles, baseFiles } = readTrees();
    const screensText = screensTextOf(headFiles, (f) => fs.readFileSync(path.join(root, f), "utf8"));
    const sr = screenRoutesCheck({ headFiles, baseFiles: baseFiles ?? headFiles, screensText, skipRoutes: cfg.screensSkipRoutes, waived: waivedFiles(commits, SCREENS_WAIVER_RE) });
    if (sr.active) {
      const sp = screensScriptProblem(fs.existsSync(path.join(root, "package.json")) ? fs.readFileSync(path.join(root, "package.json"), "utf8") : "");
      if (sp) { failed = true; console.log(`❌ 화면 테스트: ${sp}`); }
      for (const r of sr.missingNew) {
        const msg = `새 화면 \`${r}\`을 화면 테스트(scripts/screens/)가 열지 않음 — 그 경로를 열어 보이는지 확인하는 검사를 넣기(열 수 없는 화면이면 커밋에 Screens-Impact: none - 이유)`;
        if (strict) { failed = true; console.log(`❌ ${msg}`); } else console.log(`⚠️ ${msg} — 스텝 PR이라 경고만, 최종 반영 전까지 갱신`);
      }
      if (sr.missingOld.length) console.log(`ℹ️ 화면 테스트가 원래부터 열지 않는 화면 ${sr.missingOld.length}개 — ${sr.missingOld.slice(0, 12).join(", ")}${sr.missingOld.length > 12 ? " …" : ""}`);
      if (!sr.missingNew.length) console.log(`✅ 새 화면: 화면 ${sr.total}개 중 새 화면 ${sr.added.length}개 모두 화면 테스트가 엶`);
    }
  }

  // 5) 문서 속 테스트 개수 (2.105.0)
  {
    const { headFiles } = readTrees();
    let base = null;
    try { base = diffBase(baseRef); } catch { /* 모름(첫 커밋 등) */ }
    const docs = TEST_COUNT_DOCS.filter((d) => fs.existsSync(path.join(root, d))).map((d) => {
      let changed = null;
      if (base) { try { changed = addedLines(git(["diff", "-U0", "--no-renames", base, "--", d])); } catch { changed = null; } }
      return { path: d, text: fs.readFileSync(path.join(root, d), "utf8"), changed };
    });
    const tc = testCountCheck({ docs, files: headFiles, read: (f) => fs.readFileSync(path.join(root, f), "utf8") });
    const say = (x) => `${x.doc}:${x.line} \`${x.name}\` ${x.said}개라 적었지만 ${x.file}의 test(·it( 는 ${x.actual}개`;
    for (const x of tc.bad) { failed = true; console.log(`❌ 테스트 개수: ${say(x)} — 전체 개수면 실제 수로 고치고, 이번에 더한 수면 'N개 추가'로 쓰기`); }
    for (const x of tc.unknown) console.log(`⚠️ 테스트 개수: ${say(x)} (비교 기준이 없어 이번에 바뀐 줄인지 모름)`);
    if (tc.old.length) console.log(`ℹ️ 테스트 개수: 원래부터 다른 줄 ${tc.old.length}개(옛 기록일 수 있음) — ${tc.old.slice(0, 5).map(say).join(" / ")}`);
    if (!tc.bad.length && !tc.unknown.length) console.log(`✅ 테스트 개수: 문서에 적은 개수 ${tc.checked}곳 중 바뀐 줄은 모두 실제와 같음`);
  }

  // 2) 환경변수 명세
  const ev = envViolations(root, cfg);
  for (const [n, f] of ev.missing) { failed = true; console.log(`❌ 환경변수 ${n}(${f})가 ${cfg.envDoc} 설정표에 없음`); }
  if (ev.skipped) console.log("ℹ️ 환경변수: impact-map에 envDoc 없음 — 이 확인은 건너뜀");
  else if (!ev.missing.length) console.log(`✅ 환경변수: 쓰는 이름 모두 ${cfg.envDoc}에 있음`);
  if (ev.unused.length) console.log(`ℹ️ 설정표에만 있는 이름(외부 서비스용이면 envExternal에 추가): ${ev.unused.join(", ")}`);
  if (ev.exampleOnly?.length) console.log(`ℹ️ 예시 env 파일에만 있는 이름(어디서도 안 읽음): ${ev.exampleOnly.map(([n, f]) => `${n}(${f})`).join(", ")}`);
  // 2.252.0: 스텝 PR에서는 위 규칙 몇 개가 경고뿐이다. 이 PR을 그대로 최종 PR로 써도 되는지(one-pr.mjs) 엔진이 알 수 있게, main 대상으로 다시 재 결과를 알림으로 남긴다.
  if (!failed && RUN_REF_RE.test(process.env.GITHUB_BASE_REF ?? "")) {
    let known = true;
    try { git(["rev-parse", "--verify", "origin/main^{commit}"]); } catch { known = false; }   // main을 모르면 통과라고 하지 않는다
    const r = known && spawnSync(process.execPath, [fileURLToPath(import.meta.url), "origin/main"], { cwd: root, encoding: "utf8", env: { ...process.env, GITHUB_BASE_REF: "main" }, maxBuffer: 64 * 1024 * 1024 });
    console.log(docsNotice(known && r.status === 0));
  }
  process.exit(failed ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
