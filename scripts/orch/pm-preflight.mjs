#!/usr/bin/env node
// PM PR 올리기 전 검사 (엔진 2.106.0, 결정적, AI 호출 없음). PM(대화 세션의 Claude)이 orch:pm PR을 열기 전에 돌리고,
// 마지막 줄(`pm-preflight: ✅ …`)을 PR 본문에 붙인다. pm-merge가 본문에 이 줄이 없으면 경고(막지는 않음)를 남긴다.
//   node scripts/orch/pm-preflight.mjs [base-ref]   (기본 origin/main. --no-fetch: origin을 새로 받지 않음, --no-run: 테스트는 찾기만,
//   --cases <파일>: 경우 표 위치, --review-prompt <파일>: 올리기 전 검수 지시를 그 파일에 씀)
// 계기(speed-1218): PM PR 검수 라운드가 하루 약 125분. 그중 상당수가 CI가 올린 뒤에야 잡는 기계 검사였다 —
//   문서 맞춤(doc-sync)·영향 문서(impact-map) 빠짐(퀀트 #538·#540·#549·#551, 대시보드 #193, 교육 #307, 허브 #664 설정표),
//   바꾼 파일을 읽는 기존 테스트를 안 돌림(퀀트 #538), 동시 PR끼리 패치노트 버전이 겹침(허브 #664 2.104.2 중복).
// 하는 일
//   1) doc-sync.mjs를 base 기준으로 그대로 돌린다(main 대상처럼 엄격: 영향 규칙·구조 지도·새 화면·환경변수).
//   2) impact-map 영향 규칙 위반을 따로 뽑아 '어느 문서를 같이 고쳐야 하는지' 한 줄씩 보여 준다(doc-sync.impactViolations 그대로).
//   3) 바뀐 파일을 이름·경로로 읽는 기존 테스트 파일을 찾는다. node로 바로 도는 것(.test.mjs/.test.js)은 돌리고,
//      .test.ts는 tsconfig.test.json이 있으면 임시 폴더에 빌드해 같이 돌린다(2.204.0). 파이썬(test_*.py)은 이름만 알린다(CI가 돌림).
//   4) 변경 기록(docs/changes/<번호>.json, 있는 저장소만): 새 기록의 형식·번호·같이 고친 문서(changes.changeErrors, CI doc-sync와 같은 함수).
//      옛 패치노트 배열(src/lib/patchnotes.ts)에는 더 쓰지 않는다(2.196.0).
// 이 파일은 scripts/orch/ 에 있어 모든 프로젝트에 같은 내용으로 설치된다(없는 파일·설정은 건너뜀).
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { impactViolations, partialDocs, waivedFiles, ARCH_WAIVER_RE } from "./doc-sync.mjs";
import { addedLinesByFile, wordingHits, wordingMessages, longDotChunks } from "./wording.mjs";
import { isTestPath, isNodeTest } from "./test-files.mjs";
import { CI_LINE, pmReviewPrompt } from "./pm-merge.mjs";
import { changeErrors, cmpVersion, isChangePath, maxVersion, takenVersions, openPrVersions, ownPr, versionClashes, CHANGES_DIR, PATCH_NOTES_FILE } from "./changes.mjs";
import { parseCases, checkCases, summaryNote, isCodeFile, diffCodeLines, stickySites, shapeSites, CASES_FILE, notOwnCode } from "./case-check.mjs";

/**
 * 2.204.0: PR을 열기 전에 새 AI에게 줄 검수 지시 — 합치기 전 검수(pm-merge.pmReviewPrompt)와 같은 글. 비교 기준만 base로 바꾸고, CI는 아직 안 돌았으므로 그렇게 적는다.
 * 12-23 허브 엔진 PR은 되돌아올 때마다 고치고 CI와 검수를 다시 돌리는 데 10분쯤 썼다(#918 네 번 이상). 같은 지시로 먼저 보면 그 지적이 PR 밖에서 나온다.
 */
export function selfReviewPrompt({ base = "origin/main", title = "", records = [], cases = "", line = "" } = {}) {
  return pmReviewPrompt({ number: "(아직 안 올림)", title, body: [records?.length ? `변경 기록: ${records.join(", ")}` : "", cases, line].filter(Boolean).join("\n\n") }, [], [], { shell: false })   // 2.210.0: 올리기 전 검수는 Actions의 명령 제한이 없는 곳에서 돈다
    .replace(CI_LINE, "CI는 아직 돌지 않았다(올리기 전). 전체 테스트는 PM이 따로 돌리니 다시 돌리지 않는다.")
    .replaceAll("origin/main", base);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LINE_PREFIX = "pm-preflight:";
// 2.157.0: 테스트 파일 판정은 test-files.mjs 한 규칙(전에는 이 파일만 e2e/·.cjs를 모르고 대소문자를 가렸고, 아래 경우 표 검사는 다른 규칙을 썼다).
export const isTestFile = isTestPath;
/** node --test로 빌드 없이 바로 도는 테스트 — 2.157.0 test-files.mjs. */
export { isNodeTest };

/**
 * 바뀐 파일을 읽는(이름·경로가 글자로 있는) 기존 테스트 파일. 바뀐 테스트 파일 자신도 넣는다.
 * 이름만 맞추면 너무 흔한 것(index.ts 등 6글자 미만)은 경로로만 찾는다.
 * @returns {string[]} 정렬된 테스트 파일
 */
export function testsReferencing(changed, files, read) {
  const out = new Set((changed ?? []).filter((f) => isTestFile(f) && (files ?? []).includes(f)));
  const targets = (changed ?? []).filter((f) => !isTestFile(f)).map((f) => ({ f, base: path.posix.basename(f) }));
  if (!targets.length) return [...out].sort();
  for (const t of (files ?? []).filter(isTestFile)) {
    if (out.has(t)) continue;
    let text;
    try { text = String(read(t) ?? ""); } catch { continue; }
    if (targets.some(({ f, base }) => text.includes(f) || (base.length >= 6 && base.includes(".") && text.includes(base)))) out.add(t);
  }
  return [...out].sort();
}

/** 2.204.0: 빌드가 필요한 테스트(.test.ts)를 만들어 두는 임시 폴더(.orch/는 커밋되지 않음). node_modules를 찾을 수 있게 저장소 안에 둔다. */
export const TS_BUILD_DIR = ".orch/preflight-build";

/**
 * 2.204.0: 관련 .test.ts를 빌드해 돌릴 수 있게 만든다. 전에는 '빌드가 필요해 안 돌림'으로 넘겨, 패치노트·문서 테스트가 합친 뒤 main에서야
 * 실패했다(12-20~22 main CI 실패 13번). tsconfig.test.json과 tsc가 있는 저장소만. 이 폴더 설정이 안 넣는 테스트는 left로 돌려준다.
 * @returns {{ built: string[], left: string[], error: string|null }} built: node --test로 돌릴 .js(저장소 기준 경로)
 */
export function buildTsTests(cwd, tests) {
  const ts = (tests ?? []).filter((t) => /\.test\.tsx?$/.test(t));
  const tsc = path.join(cwd, "node_modules/typescript/bin/tsc");
  if (!ts.length || !fs.existsSync(path.join(cwd, "tsconfig.test.json")) || !fs.existsSync(tsc)) return { built: [], left: ts, error: null };
  const dir = path.join(cwd, TS_BUILD_DIR);
  fs.rmSync(dir, { recursive: true, force: true });
  const r = spawnSync(process.execPath, [tsc, "-p", "tsconfig.test.json", "--outDir", TS_BUILD_DIR], { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 5 * 60_000 });
  if (r.status !== 0) return { built: [], left: ts, error: `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter(Boolean).slice(0, 6).join("\n") || "tsc 실패" };
  const at = (t) => path.posix.join(TS_BUILD_DIR, t.replace(/\.tsx?$/, ".js"));
  const has = (t) => fs.existsSync(path.join(cwd, at(t)));
  return { built: ts.filter(has).map(at), left: ts.filter((t) => !has(t)), error: null };
}

/**
 * 2.204.0: 문서·코드에 새로 적은 '엔진 2.x.y'가 기록에 없는 새 번호면 그 번호들. 번호를 다시 받으며 한 곳을 안 고친 것(#914 검수: 매뉴얼에 없는 2.195.0).
 * known: 지금 있는 번호 전부, own: 이번에 더한 기록 번호. 변경마다 기록 파일을 쓰기 시작한 뒤(RECORDS_FROM)의 번호와 이미 쓴 가장 큰 번호보다 큰 것을 본다
 * (그 전 옛 번호는 그대로). 큰 번호가 다르면(계획만 말하는 3.0 등) 보지 않는다.
 */
export const RECORDS_FROM = "2.196.0";
export function strayVersions(lines, known, own) {
  const set = new Set(known), before = maxVersion([...set].filter((v) => !(own ?? []).includes(v))) ?? "0.0.0";
  const found = (lines ?? []).flatMap((l) => [...String(l).matchAll(/(?:엔진|상황판)(?:\s*버전)?\s*[(`*]*(v?\d+\.\d+\.\d+(?:[`*]*\s*[·,~–-]\s*[`*]*v?\d+\.\d+\.\d+)*)(?!\.?\d)/g)].flatMap((m) => m[1].match(/\d+\.\d+\.\d+/g)));
  return [...new Set(found)].filter((v) => !set.has(v) && (cmpVersion(v, before) > 0 || cmpVersion(v, RECORDS_FROM) >= 0) && (before === "0.0.0" || v.split(".")[0] === before.split(".")[0])).sort(cmpVersion);
}

/** 변경 기록에서 화면에 보이는 줄만(dev·docs는 화면에 안 나옴). 다른 파일은 그대로. */
export const shownLines = (f, lines) => (isChangePath(f) ? (lines ?? []).filter((l) => !/^\s*"(?:dev|docs)"\s*:/.test(l)) : lines);
/** 그 커밋에 파일이 있나. */
function gitHas(git, ref, f) { try { git("cat-file", "-e", `${ref}:${f}`); return true; } catch { return false; } }

/**
 * 2.231.0: 있던 시험 파일의 맨 끝에 새 시험을 붙인 것. 동시에 열린 PR들이 모두 같은 자리에 붙여 하나가 합쳐질 때마다 나머지가 충돌했다
 * (12-24 하룻밤에 엔진 PR 셋이 flow.test.mjs 끝에서 네 번 충돌, 그때마다 CI·검수를 다시 돎). 관련 시험 옆이나 새 파일에 두면 안 부딪힌다.
 * @param diff git diff -U0 글자, @param baseLines 기준 판의 줄 수
 */
export function appendsAtEnd(diff, baseLines) {
  return [...String(diff ?? "").matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)]
    .some((m) => baseLines > 0 && Number(m[1]) + Math.max(Number(m[2] ?? 1) - 1, 0) >= baseLines && Number(m[3] ?? 1) > Number(m[2] ?? 1) + 2);
}

/** 결과들 → PR 본문에 붙일 한 줄. */
/** 2.179.0: 바뀐 파일 중 엔진·PM 작업 파일(.orch/ 아래, 맨 위 .orch… 파일). 지운 것도 포함(커밋 차이에 있으면). */
export function orchWorkFiles(changed) {
  return (changed ?? []).filter((f) => /^\.orch(\/|[-.]|$)/.test(String(f)));
}

export function preflightLine({ ok, parts, base, head }) {
  return `${LINE_PREFIX} ${ok ? "✅" : "❌"} ${parts.join(" · ")} (기준 ${base}${head ? `, 커밋 ${head}` : ""})`;
}

/** PR 본문에 pm-preflight 줄이 있나(pm-merge 경고용). */
export const hasPreflightLine = (body) => new RegExp(`^\\s*[-*>]?\\s*\`?${LINE_PREFIX}`, "m").test(String(body ?? ""));
/** 2.239.0: 그 줄이 통과(✅)이고 이 커밋(sha)에서 돌린 것인가 — pm-merge가 CI를 안 기다리고 검수를 시작해도 되는지 볼 때 쓴다. 고친 커밋을 올린 직후의 옛 줄은 아니다. */
export function preflightPassed(body, sha) {
  const mine = [...String(body ?? "").matchAll(new RegExp(`^\\s*[-*>]?\\s*\`?${LINE_PREFIX}\\s*(✅|❌).*커밋 ([0-9a-f]{7,40})\\b`, "gm"))].filter((m) => String(sha ?? "").startsWith(m[2]));
  return mine.length > 0 && mine.every((m) => m[1] === "✅");   // 본문에 여러 줄이면 이 커밋 것만 본다
}

function sh(cwd, cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, ...opts }).trim();
}

/**
 * 검사 전부. 돌려주는 값: {ok, line, details[]}. details는 사람이 읽는 줄(실패 이유 포함).
 * cwd: 저장소 뿌리, base: 비교 기준, run: 테스트를 실제로 돌리나.
 */
export function runPreflight({ cwd = process.cwd(), base = "origin/main", run = true, fetch = true, log = () => {}, casesFile = null, openVersions = openPrVersions } = {}) {
  const git = (...a) => sh(cwd, "git", a);
  const details = [];
  const parts = [];
  let ok = true;
  const fail = (part, more) => { ok = false; parts.push(`❌ ${part}`); if (more) details.push(...[].concat(more)); };

  if (fetch && /^origin\//.test(base)) {
    try { git("fetch", "-q", "origin", base.replace(/^origin\//, "")); } catch (e) { details.push(`⚠️ origin을 새로 받지 못함(${String(e.message).split("\n")[0]}) — 가지고 있는 ${base}로 비교`); }
  }
  let mb, head, changed, commits = [];
  try {
    mb = git("merge-base", base, "HEAD");
    head = git("rev-parse", "--short", "HEAD");
    changed = git("diff", "--name-only", "--no-renames", `${mb}...HEAD`).split("\n").filter(Boolean);
    for (const h of git("rev-list", "--no-merges", `${mb}..HEAD`).split("\n").filter(Boolean)) {
      commits.push({ msg: git("log", "-1", "--format=%B", h), files: git("show", "--name-only", "--format=", h).split("\n").filter(Boolean) });
    }
  } catch (e) {
    fail("비교 기준 없음", `❌ ${base}와 비교할 수 없음: ${String(e.message).split("\n")[0]}`);
    return { ok, line: preflightLine({ ok, parts, base, head }), details };
  }
  const dirty = (() => { try { return git("status", "--porcelain", "--untracked-files=no"); } catch { return ""; } })();
  // 검사는 작업 폴더 파일을 읽는데 결과 줄은 HEAD 커밋을 증명함 → 커밋 안 한 변경이 있으면 ✅를 주지 않음(Codex #693)
  if (dirty) fail("커밋 안 한 변경", "❌ 커밋하지 않은 변경이 있음 — 커밋한 뒤 다시 돌리기(검사는 작업 폴더를 읽지만 결과 줄은 커밋을 증명함)");
  if (!changed.length) fail("바뀐 파일 없음", `❌ ${base}...HEAD에 바뀐 파일이 없음`);
  // 2.179.0: 작업 파일(.orch/ — 경우 표 등)이 커밋에 들어가면 막는다. 12-23 퀀트 #671이 .gitignore에 .orch/가 없는 저장소에서
  // \`git add -A\`로 .orch/CASES.md를 main에 넣었고, 다음 구현 스텝이 그 파일을 지우는 변경까지 같이 커밋했다.
  const orchFiles = orchWorkFiles(changed);
  if (orchFiles.length) fail(`작업 파일 커밋 ${orchFiles.length}개`, [`❌ 작업 파일이 커밋에 들어감: ${orchFiles.slice(0, 5).join(", ")} — \`git rm --cached\`로 빼고 .gitignore에 \`.orch/\`를 넣기`]);

  // 2.231.0: 시험을 파일 끝에 붙였으면 알려 준다(막지는 않음)
  const tails = changed.filter(isTestFile).filter((f) => {
    try { return appendsAtEnd(git("diff", "-U0", "--no-renames", mb, "HEAD", "--", f), git("show", `${mb}:${f}`).split("\n").length); } catch { return false; }   // 새 파일은 기준에 없음
  });
  if (tails.length) details.push(`⚠️ 시험을 파일 맨 끝에 붙임: ${tails.slice(0, 5).join(", ")} — 다른 PR도 끝에 붙이면 충돌합니다. 관련 시험 옆이나 새 시험 파일로 옮기기`);

  // 1) doc-sync 그대로(엄격: main 대상처럼)
  const ds = spawnSync(process.execPath, [path.join(HERE, "doc-sync.mjs"), base], {
    cwd, encoding: "utf8", env: { ...process.env, GITHUB_BASE_REF: "main", GITHUB_ACTIONS: "" }, maxBuffer: 16 * 1024 * 1024,
  });
  const dsOut = `${ds.stdout ?? ""}${ds.stderr ?? ""}`;
  if (ds.status === 0) parts.push("doc-sync 통과");
  else fail("doc-sync", dsOut.split("\n").filter((l) => /^❌/.test(l)).slice(0, 12));
  log(dsOut.trim());

  // 1-1) 2.167.0: 문서 생성 구간(엔진 버전 등)이 최신인지 — 허브만 있는 scripts/gen-docs.mjs. CI의 docs V 시험은 빌드가 필요해
  // 이 검사가 돌리지 못했고, 엔진 버전만 손으로 고쳐 CI에서야 잡혔다(#842).
  if (fs.existsSync(path.join(cwd, "scripts/gen-docs.mjs"))) {
    const gd = spawnSync(process.execPath, [path.join(cwd, "scripts/gen-docs.mjs"), "--check"], { cwd, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
    if (gd.status === 0) parts.push("생성 구간 최신");
    else fail("생성 구간 낡음", [...`${gd.stdout ?? ""}${gd.stderr ?? ""}`.split("\n").filter(Boolean).slice(0, 8).map((l) => `❌ ${l}`), "❌ node scripts/gen-docs.mjs 를 돌려 생성 구간을 고친 뒤 커밋"]);
  }

  // 2) impact-map 필수 문서(doc-sync가 이미 보지만, 고칠 문서를 따로 한 줄씩)
  const cfgPath = path.join(cwd, "docs/impact-map.json");
  if (fs.existsSync(cfgPath)) {
    let cfg = null;
    try { cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")); } catch (e) { fail("impact-map 읽기", `❌ docs/impact-map.json을 읽지 못함: ${e.message}`); }
    if (cfg) {
      const waived = waivedFiles(commits);
      const v = impactViolations(changed.filter((f) => !waived.has(f)), cfg.rules, waivedFiles(commits, ARCH_WAIVER_RE));
      if (v.length) fail(`영향 문서 ${v.length}건 빠짐`, v.map((x) => `❌ 영향 규칙 ${x.rule}: ${x.hit.slice(0, 3).join(", ")} → ${x.must.join(" / ")} 중 하나도 같이 고치기`));
      else parts.push(`영향 문서 규칙 ${cfg.rules?.length ?? 0}개 통과`);
      const part = partialDocs(changed.filter((f) => !waived.has(f)), cfg.rules, commits.map((c) => c.msg), { edited: changed, archWaived: waivedFiles(commits, ARCH_WAIVER_RE) });
      if (part.length) fail(`같은 규칙의 문서 ${part.length}건 안 고침`, part.map((x) => `❌ 영향 규칙 ${x.rule}: ${x.missing.join(", ")}도 고치거나, 상관없으면 커밋 글에 \`Docs-Skip: ${x.missing[0]} - 이유\``));
      // 2.142.0 문구 규칙: 새로 쓴 화면·문서 줄의 금지 표현(엔진 목록 wording.mjs)
      let patch = "";
      try { patch = git("diff", "--no-renames", "-U0", `${base}...HEAD`); } catch { /* 위에서 비교 기준을 이미 봄 */ }
      const wh = wordingHits(addedLinesByFile(patch), cfg.uiPaths ?? []);
      if (wh.length) fail(`문구 규칙 ${wh.length}건`, wordingMessages(wh).map((m) => `❌ ${m}`));
      // 2.183.1 패치노트 '·' 덩어리(patchnotes.test.ts 규칙 — 빌드 전에 바로 알려 줌)
      const added = addedLinesByFile(patch);
      const dc = Object.keys(added).filter((f) => f === PATCH_NOTES_FILE || isChangePath(f)).flatMap((f) => longDotChunks(shownLines(f, added[f])));
      if (dc.length) fail(`패치노트 긴 '·' 덩어리 ${dc.length}건`, dc.slice(0, 5).map((c) => `❌ 공백 없이 '·'로 이은 30자 넘는 덩어리(폰에서 단어 중간 끊김): ${c} — '·' 대신 쉼표·띄어쓰기`));
    }
  } else details.push("ℹ️ docs/impact-map.json 없음 — 영향 문서 확인 건너뜀");

  const testsAt = parts.length;   // 관련 테스트 결과를 적을 자리(줄의 차례는 전과 같게)

  // 4) 변경 기록(2.196.0): 번호가 이미 main에 있으면 git 충돌이거나 '고친 기록'으로 보이므로, 새 기록 수도 적는다.
  const atBase = (f) => { try { return sh(cwd, "git", ["show", `${base}:${f}`]); } catch { return null; } };
  const atHead = (f) => { try { return fs.readFileSync(path.join(cwd, f), "utf8"); } catch { return null; } };
  if (fs.existsSync(path.join(cwd, CHANGES_DIR))) {
    const cr = changeErrors({ changed, head: atHead, base: atBase });
    const same = changed.filter((f) => isChangePath(f) && atHead(f) != null && atBase(f) != null && !gitHas(git, mb, f));
    for (const f of same) cr.errors.push(`${f}: 다른 PR이 먼저 이 번호를 씀 — \`node scripts/orch/changes.mjs next\`로 새 번호를 받아 파일 이름과 version을 바꾸기`);
    if (changed.includes(PATCH_NOTES_FILE) && /version:/.test(git("diff", "-U0", `${mb}...HEAD`, "--", PATCH_NOTES_FILE).split("\n").filter((l) => /^\+[^+]/.test(l)).join("\n"))) cr.errors.push(`${PATCH_NOTES_FILE}: 옛 패치노트에는 더 쓰지 않음 — ${CHANGES_DIR}/<번호>.json으로`);
    const lines = Object.entries(addedLinesByFile(git("diff", "-U0", `${mb}...HEAD`, "--", "*.md", "*.mjs", "*.yml", "*.ts", "*.tsx"))).filter(([f]) => !isTestFile(f)).flatMap(([, l]) => l);
    const stray = strayVersions(lines, takenVersions(cwd), cr.added.map((c) => c.version));
    if (stray.length) cr.errors.push(`기록에 없는 새 번호를 적음: ${stray.join(", ")} — 이번 변경 번호(${cr.added.map((c) => c.version).join(", ") || "없음"})로 고치기`);
    if (cr.added.length && (fetch || openVersions !== openPrVersions)) {   // 2.232.0
      const open = openVersions(cwd), names = cr.added.map((c) => c.version);
      if (open == null) details.push("⚠️ 열린 PR을 못 읽어 같은 번호를 쓰는 PR이 있는지 확인하지 못함");
      const { branch: me, open: seen } = ownPr(git, open, names);
      for (const x of versionClashes(names, seen, me)) (me && !x.unsure ? cr.errors : details).push(`${me && !x.unsure ? "" : "⚠️ 확실하지 않아 알리기만 함: "}열린 PR #${x.pr}도 번호 ${x.version}을 씀(먼저 합쳐지면 충돌해 다시 검수) — \`node scripts/orch/changes.mjs next\`로 새 번호를 받아 파일 이름과 version을 바꾸기`);
    }
    if (cr.errors.length) fail(`변경 기록 ${cr.errors.length}건`, cr.errors.map((m) => `❌ ${m}`));
    else parts.push(cr.added.length ? `변경 기록 ${cr.added.map((c) => c.version).join(", ")}` : "변경 기록 없음");
  }
  // 5) 2.107.0 경우 먼저: 코드를 바꾼 PM PR도 아홉 묶음 경우 표 + 경우마다 이번 변경의 테스트(1차 검수 실패의 가장 큰 몫, 12-18 #654·#655·#657 주간 잠금).
  //    표는 커밋하지 않는 파일(기본 .orch/CASES.md, --cases <경로>)에 쓰고, 아래 caseNote를 PR 본문에 붙인다(검수자가 읽음).
  let caseNote = "";
  {
    const cf = casesFile ? path.resolve(cwd, casesFile) : path.join(cwd, CASES_FILE);
    let text = "", present = false;
    try { text = fs.readFileSync(cf, "utf8"); present = true; } catch { /* 없음 */ }
    const own = changed.filter((f) => !notOwnCode(f));   // 2.143.0: 가져다 쓰는 도구(.claude/)는 이 PR 코드로 안 봄(엔진 case-check.collect와 같게)
    const tests = own.filter(isTestPath);
    let added = "";
    try { if (tests.length) added = git("diff", "--no-renames", "-U0", `${mb}...HEAD`, "--", ...tests).split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1)).join("\n"); } catch { /* 없음 */ }
    // 2.110.0: 저장소에 이미 있는 테스트 이름도 '지킴'으로 친다(엔진 case-check.collect와 같게, #699 검수).
    let existing = "";
    try {
      for (const t of git("ls-files").split("\n").filter(isTestPath)) {
        if (existing.length > 4 << 20) break;
        try { existing += "\n" + fs.readFileSync(path.join(cwd, t), "utf8"); } catch { /* 없음 */ }
      }
    } catch { /* 없음 */ }
    // 2.111.0: 앞 값을 남기는 코드(바뀐 곳 앞뒤 40줄)가 있으면 '값→다음 응답 null' 경우를 요구(엔진 구현 검사와 같게, #686).
    // 2.114.0: 동시 실행 상태·시각 비교·중단 코드 모양도 엔진 구현 검사와 같게(허브 #668).
    let sticky = [], shapes = null;
    try {
      const code = own.filter(isCodeFile);
      if (code.length) { const lines = diffCodeLines(git("diff", "--no-renames", "-U40", `${mb}...HEAD`, "--", ...code)); sticky = stickySites(lines); shapes = shapeSites(lines); }
    } catch { /* 없음 */ }
    const rows = parseCases(text);
    const res = checkCases({ rows, changed: own, addedTests: added, existingTests: existing, sticky, shapes, present, mode: "implement" });
    if (res.needed) {
      caseNote = summaryNote(res, rows);
      if (res.ok) parts.push(`경우 표 ${res.real}개·테스트 ${res.covered}/${res.real}`);
      else fail("경우 표 모자람", res.problems.map((p) => `❌ ${p}`).concat(`ℹ️ ${path.relative(cwd, cf) || cf}에 \`| 경우 | 기대 동작 | 지키는 테스트 |\` 표를 쓰고(커밋하지 않음) 다시 돌리기`));
    }
  }
  // 3) 바뀐 파일을 읽는 기존 테스트 — 2.243.0: 몇 초면 끝나는 위·아래 검사(문서·번호·경우 표)를 모두 본 뒤 맨 나중에 돈다. 하나라도 ❌면 어차피 고쳐서
  // 다시 돌려야 하므로 테스트(1~2분)는 돌리지 않는다. 전에는 테스트가 먼저라 번호 겹침·경우 표 모자람을 1~2분 뒤에야 알았다(12-24 #977 두 번·#979 한 번).
  // 여기서 돌릴 수 있는 테스트가 있으면 그것까지 통과해야 ✅. --no-run이거나 못 돌리는 테스트뿐이면 전처럼 '안 돌림'으로 적는다.
  const quickOk = ok, willRun = run && quickOk, after = parts.splice(testsAt);
  let files = [];
  try { files = git("ls-files").split("\n").filter(Boolean); } catch { /* none */ }
  const tests = testsReferencing(changed, files, (f) => fs.readFileSync(path.join(cwd, f), "utf8"));
  const ts = willRun ? buildTsTests(cwd, tests) : { built: [], left: [], error: null };
  const nodeTests = [...tests.filter(isNodeTest), ...ts.built];
  const other = willRun ? [...tests.filter((t) => !isNodeTest(t) && !/\.test\.tsx?$/.test(t)), ...ts.left] : tests.filter((t) => !isNodeTest(t));
  if (ts.error) fail("테스트 빌드", ts.error.split("\n").map((l) => `❌ ${l}`));
  if (!tests.length) parts.push("관련 테스트 없음");
  else if (!willRun || !nodeTests.length) {
    parts.push(`관련 테스트 ${tests.length}개 찾음(${run && !quickOk ? "다른 ❌부터 고치도록 안 돌림" : "안 돌림"})`);
    details.push(`ℹ️ 바뀐 파일을 읽는 테스트: ${tests.join(", ")}`);
  } else {
    const env = path.join(cwd, "scripts/orch/test-env.mjs");
    const args = ["--test", "--test-timeout=120000", ...(fs.existsSync(env) ? ["--import", pathToFileURL(env).href] : []), ...nodeTests];
    // NODE_TEST_CONTEXT: 이 검사 자체가 node --test 안에서 돌 때(우리 테스트) 자식 실행이 결과를 부모 형식으로 보내 늘 0으로 끝나는 것을 막음
    const { NODE_TEST_CONTEXT: _ctx, ...childEnv } = process.env;
    const r = spawnSync(process.execPath, args, { cwd, encoding: "utf8", env: childEnv, maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60_000 });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const num = (k) => Number(new RegExp(`^# ${k} (\\d+)`, "m").exec(out)?.[1] ?? NaN);
    if (r.status === 0) parts.push(`관련 테스트 ${nodeTests.length}개 파일 통과(${num("pass")}개)`);
    else fail(`관련 테스트 실패 ${Number.isNaN(num("fail")) ? "" : `${num("fail")}개`}`.trim(), [`❌ 실패한 테스트 파일 중: ${nodeTests.join(", ")}`, ...out.split("\n").filter((l) => /^not ok /.test(l)).slice(0, 10)]);
    if (other.length) details.push(`ℹ️ 여기서 못 돌린 관련 테스트(CI가 돌림): ${other.join(", ")}`);
  }

  fs.rmSync(path.join(cwd, TS_BUILD_DIR), { recursive: true, force: true });
  parts.push(...after);
  return { ok, line: preflightLine({ ok, parts, base, head }), details, caseNote };
}

function main() {
  const argv = process.argv.slice(2);
  const base = argv.find((a, i) => !a.startsWith("--") && !["--cases", "--review-prompt"].includes(argv[i - 1])) || "origin/main";
  let root = process.cwd();
  try { root = sh(process.cwd(), "git", ["rev-parse", "--show-toplevel"]); } catch { /* not a repo — runPreflight reports */ }
  const ci = argv.indexOf("--cases");
  const r = runPreflight({ cwd: root, base, run: !argv.includes("--no-run"), fetch: !argv.includes("--no-fetch"), log: argv.includes("--verbose") ? console.log : () => {}, casesFile: ci >= 0 ? argv[ci + 1] : null });
  for (const d of r.details) console.log(d);
  console.log("");
  if (r.caseNote) { console.log("PR 본문에 아래 경우 표 검사도 붙이세요(검수자가 읽음):"); console.log(r.caseNote); console.log(""); }
  const rp = argv.indexOf("--review-prompt");
  let rpOk = true;
  if (rp >= 0) {
    const file = argv[rp + 1];
    try {
      if (!file || file.startsWith("--")) throw new Error("--review-prompt 뒤에 쓸 파일 이름이 없음");
      const records = sh(root, "git", ["diff", "--name-only", "--no-renames", "--diff-filter=AM", `${base}...HEAD`, "--", CHANGES_DIR]).split("\n").filter((f) => isChangePath(f));
      const titles = records.map((f) => { try { return JSON.parse(fs.readFileSync(path.join(root, f), "utf8")).title; } catch { return null; } }).filter(Boolean);
      fs.writeFileSync(file, selfReviewPrompt({ base, title: titles.join(" · ") || sh(root, "git", ["log", "-1", "--format=%s"]), records, cases: r.caseNote, line: r.line }));
      console.log(`올리기 전 검수 지시: ${file} — 새 AI에게 이 파일대로 검수시키고, 지적을 고친 뒤 PR을 여세요.`);
    } catch (e) { rpOk = false; console.log(`❌ 올리기 전 검수 지시를 못 만듦: ${String(e.message).split("\n")[0]}`); }
  }
  console.log("PR 본문에 아래 줄을 그대로 붙이세요:");
  console.log(r.line);
  process.exit(r.ok && rpOk ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
