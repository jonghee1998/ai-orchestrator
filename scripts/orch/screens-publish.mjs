#!/usr/bin/env node
// 엔진 2.153.0: 화면 사진(폰 폭)을 저장소의 전용 갈래 `orch-screens`에 올린다 — PM이 api.github.com(contents·git blobs)만으로 사진을 받게.
// 계기(12-22): 사용자 지침 "화면을 바꾼 일은 폰 너비 사진을 직접 보고 확인한 뒤에만 보고". PM 작업 환경은 artifact(zip)가 있는
// blob 주소(productionresultssa*.blob.core.windows.net)를 못 열어 사진을 못 봤다. 잡 로그 글자 방식(screens-log.mjs)은 12장·4MB 한도라
// 폭·브라우저가 빠지고, 로그가 잘리면 사진이 깨졌다.
//
// 어디서 도나: 엔진 본문 engine-orchestrator.yml의 `screens-publish` 잡 — 저장소 CI 'ci'가 끝나면(workflow_run) 그 실행의 screens artifact를
//   받아 이 스크립트에 넘긴다. PR 코드는 읽기만 하고(2.217.0: 사진에 나오는 파일 목록 만들기, coversAt) 돌리지 않는다(artifact 속 PNG는 자료로만 다룸: 이름 규칙·PNG 머리글·크기 확인).
//   GITHUB_TOKEN은 읽기만(artifact 받기). 갈래에 올리기(push)는 엔진이 원래 쓰는 BOT_PAT로, 이 단계에서만. 포크 PR은 잡 조건에서 뺌.
//
// 갈래 모양(이 갈래만의 기록 — main 기록과 섞이지 않는 부모 없는 커밋 하나, 올릴 때마다 새로 만들어 강제 갱신):
//   manifest.json                         모든 묶음 목록 [{ pr, sha, dir, publishedAt, bytes, files }]
//   pr-<번호>/<커밋 7자>/index.json        이 묶음의 목록(아래 buildIndex)
//   pr-<번호>/<커밋 7자>/<사진>.png
//   main/<커밋 7자>/index.json            2.217.0: main에 반영된 커밋의 비교 목록(shots — 찍은 사진 전부의 이름·픽셀 지문)만, 사진 파일 없음
//   (PR 묶음의 index.json에도 shots와 covers — 찍힌 화면에 실제로 쓰이는 파일 목록 — 가 있다)
//   README.md, vercel.json(배포 서비스가 이 갈래를 빌드하지 않게)
// 정리: 올릴 때마다 14일 지난 묶음, 같은 PR의 오래된 묶음(최근 2개만), 갈래 전체 150MB 넘는 몫(오래된 것부터)을 뺀다.
//
//   node screens-publish.mjs <사진 폴더>
//   env: GITHUB_REPOSITORY, SCREENS_PR(비면 커밋으로 PR을 찾음), SCREENS_SHA, SCREENS_RUN, BOT_PAT, READ_TOKEN(PR 찾기)
import { coversIn } from "./screen-covers.mjs";
import { pixelDigest } from "./png-pixels.mjs";   // 2.217.0 사진 픽셀 지문(사진이 main과 같으면 확인 없이 넘어감)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { countApi } from "./github.mjs";
import { fitTop } from "./png-crop.mjs";

export const BRANCH = "orch-screens";
export const MAX_TOTAL = 24 * 1024 * 1024;       // 한 번에 올리는 사진 합계 (2.155.0: 8→24MB)
export const MAX_FILE = 10 * 1024 * 1024;        // 사진 한 장 (2.155.0: 3→10MB — 세로로 긴 패치노트 화면이 3MB를 넘어 빠졌다, #819)
export const MAX_FILES = 60;                     // 한 번에 올리는 장 수
export const KEEP_DAYS = 14;                     // 이보다 오래된 묶음은 지움(딱 14일은 남김)
export const KEEP_PER_PR = 2;                    // PR마다 최근 묶음 수
export const KEEP_MAIN = 30;                     // 2.217.0: main 묶음(pr 0) 최근 수 — 사진 파일 없이 index.json(픽셀 지문)만 올려 작다. 최종 PR이 고치기 전 사진과 비교할 때 읽는다
export const BRANCH_CAP = 400 * 1024 * 1024;     // 갈래 전체 사진 합계 (2.155.0: 150→400MB, 묶음 한도를 올린 만큼)
export const PHONE_WIDTHS = Object.freeze([390, 360, 430]);   // 고르는 순서도 이 순서
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DAY = 86_400_000;
const HEX64 = /^[0-9a-f]{64}$/;

/** 올려도 되는 사진 이름: 영문·숫자·. _ - 만, 점 두 개 없음, 길이 제한. 공백·한글·경로(`/`, `..`)는 거부. */
export const safeName = (n) => typeof n === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.png$/.test(n) && !n.includes("..");

/** 사진 이름 → { name, browser, width, route } (폰 폭 사진이 아니면 null). 이름 규칙: `<화면>[-webkit]-<폭>.png`(screens-proof.mjs). */
export function parseShot(name) {
  if (!safeName(name)) return null;
  const m = /^(.*?)-(\d{3,4})\.png$/.exec(name);
  if (!m) return null;
  const width = Number(m[2]);
  if (!PHONE_WIDTHS.includes(width)) return null;
  const webkit = /webkit/i.test(name);
  const route = m[1].replace(/-?webkit-?/i, "-").replace(/^-+|-+$/g, "") || m[1];
  return { name, browser: webkit ? "webkit" : "chromium", width, route };
}

const rank = (s) => (s.browser === "webkit" ? 0 : 3) + PHONE_WIDTHS.indexOf(s.width);

/**
 * 올릴 사진 고르기. entries: [{ name, bytes, png }] (png: 첫 8바이트가 PNG 머리글인가). 순서: 사파리 390·360·430 → 크롬 390·360·430, 같은 칸은 이름순.
 * → { files: [{ name, browser, width, route, bytes }], skipped: [{ name, reason }], total }
 * 폰 폭이 아닌 사진(예: 1280)은 조용히 뺀다(skipped에도 안 넣음). 이름이 위험하거나·PNG가 아니거나·한도를 넘으면 skipped에 이유와 함께.
 */
export function selectShots(entries, { maxTotal = MAX_TOTAL, maxFile = MAX_FILE, maxFiles = MAX_FILES } = {}) {
  const skipped = [];
  const cands = [];
  const seen = new Set();
  for (const e of entries ?? []) {
    const name = e?.name;
    if (typeof name !== "string" || !/\.png$/i.test(name)) continue;
    if (!safeName(name)) { skipped.push({ name: String(name).slice(0, 80), reason: "이름 규칙 밖(영문·숫자·. _ - 만)" }); continue; }
    const s = parseShot(name);
    if (!s) continue;
    if (seen.has(name)) { skipped.push({ name, reason: "같은 이름이 또 있음" }); continue; }
    seen.add(name);
    if (!e.png) { skipped.push({ name, reason: "PNG 아님" }); continue; }
    const bytes = Number(e.bytes);
    if (!Number.isFinite(bytes) || bytes <= 0) { skipped.push({ name, reason: "빈 파일" }); continue; }
    if (bytes > maxFile) { skipped.push({ name, reason: `한 장 크기 한도(${maxFile}바이트) 넘음` }); continue; }
    cands.push({ ...s, bytes, ...(e.cropped ? { cropped: e.cropped } : {}) });
  }
  cands.sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = [];
  let total = 0;
  for (const c of cands) {
    if (files.length >= maxFiles) { skipped.push({ name: c.name, reason: `장 수 한도(${maxFiles}장)` }); continue; }
    if (total + c.bytes > maxTotal) { skipped.push({ name: c.name, reason: `전체 크기 한도(${maxTotal}바이트)` }); continue; }
    total += c.bytes;
    files.push(c);
  }
  return { files, skipped, total };
}

/** 묶음 폴더 이름. pr: 1 이상 정수(PR 묶음) 또는 0(2.217.0 main 묶음 `main/<커밋 7자>`), sha: 16진수 7~40자. 어긋나면 던짐(경로를 만들지 않음). */
export function shotDir(pr, sha) {
  if (!Number.isSafeInteger(pr) || pr < 0) throw new Error(`PR 번호 형식 아님: ${pr}`);
  if (typeof sha !== "string" || !/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error(`커밋 형식 아님: ${sha}`);
  return `${pr === 0 ? "main" : `pr-${pr}`}/${sha.slice(0, 7).toLowerCase()}`;
}
const DIR_RE = /^(?:pr-\d+|main)\/[0-9a-f]{7}$/;

/** 2.184.0: 올릴 사진이 0장이어도 묶음(index.json)을 올려야 하나 — 폴더에 찍힌 PNG가 하나라도 있으면(전부 빠진 것) 올린다. */
export function zeroIndexNeeded(entries) {
  return Array.isArray(entries) && entries.some((e) => e && typeof e.name === "string" && /\.png$/i.test(e.name));
}

/** 묶음 index.json 내용(schema 1). fetch-screens.mjs가 읽는다. */
export function buildIndex({ repo, pr, sha, runId = null, publishedAt, files, skipped = [], shots = null }) {
  const dir = shotDir(pr, sha);
  return {
    schema: 1,
    repo,
    pr,
    sha: sha.toLowerCase(),
    dir,
    runId: runId == null || runId === "" ? null : String(runId),
    publishedAt,
    files: files.map((f) => ({ name: f.name, path: `${dir}/${f.name}`, browser: f.browser, width: f.width, route: f.route, bytes: f.bytes, ...(f.cropped ? { cropped: f.cropped } : {}) })),
    skipped: skipped.slice(0, 100),
    ...(shots ? { shots } : {}),
  };
}

const entryOk = (e) => e && Number.isSafeInteger(e.pr) && e.pr >= 0 && typeof e.dir === "string" && DIR_RE.test(e.dir) && (e.pr === 0) === e.dir.startsWith("main/") && Number.isFinite(Date.parse(e.publishedAt ?? ""));

/**
 * 갈래 정리 계획. entries: 지금 manifest 목록, add: 새 묶음 항목(정리 대상이 아님), dirs: 지금 갈래에 실제로 있는 묶음 폴더들.
 * → { keep: [...](새 항목 포함, 최근 먼저), drop: [폴더...] }
 * 규칙: (1) 형식이 깨진 항목·목록에 없는 폴더는 지움 (2) 같은 폴더(같은 PR·커밋)는 새 것으로 바꿈 (3) 나이 > keepDays면 지움(딱 keepDays는 남김)
 *       (4) PR마다 최근 keepPerPr개 (5) 전체 bytes가 capBytes 넘으면 오래된 것부터 지움(새 묶음은 지우지 않음).
 */
export function planPrune({ entries = [], add, dirs = [], now = Date.now(), keepDays = KEEP_DAYS, keepPerPr = KEEP_PER_PR, capBytes = BRANCH_CAP }) {
  const drop = new Set();
  const cutoff = now - keepDays * DAY;
  let list = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!entryOk(e)) { if (typeof e?.dir === "string" && DIR_RE.test(e.dir)) drop.add(e.dir); continue; }
    if (add && e.dir === add.dir) continue;                         // 새 것으로 바꿈(폴더째 다시 씀)
    if (Date.parse(e.publishedAt) < cutoff) { drop.add(e.dir); continue; }
    list.push(e);
  }
  if (add) list.push(add);
  list.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || (a === add ? -1 : b === add ? 1 : 0));
  const perPr = new Map();
  list = list.filter((e) => {
    const n = (perPr.get(e.pr) ?? 0) + 1;
    perPr.set(e.pr, n);
    if (n > (e.pr === 0 ? KEEP_MAIN : keepPerPr) && e !== add) { drop.add(e.dir); return false; }
    return true;
  });
  let sum = list.reduce((s, e) => s + (Number(e.bytes) || 0), 0);
  for (let i = list.length - 1; i >= 0 && sum > capBytes; i--) {
    if (list[i] === add) continue;
    sum -= Number(list[i].bytes) || 0;
    drop.add(list[i].dir);
    list.splice(i, 1);
  }
  const keptDirs = new Set(list.map((e) => e.dir));
  for (const d of dirs) if (!keptDirs.has(d) && d !== add?.dir) drop.add(d);
  if (add) drop.delete(add.dir);
  return { keep: list, drop: [...drop].sort() };
}

/** 사진 폴더 → [{ name, bytes, png, file }]. 하위 폴더는 3단계까지, 일반 파일만(링크·장치 파일은 안 봄). 같은 이름이 두 곳에 있으면 둘 다 넘김(고르기에서 뺌). */
/**
 * 2.181.0 [버그] 한 장 크기 한도(maxFile)를 넘는 긴 사진은 빼지 않고 윗부분을 잘라 tmpDir에 써서 올린다.
 * 허브 #803: 확인할 바로 그 화면(패치노트, 세로로 아주 긴 한 장)이 10MB를 넘어 360·390·430 셋 다 빠졌다.
 * 자른 사진은 entry에 cropped: { rows, height }(남긴 줄 / 원래 높이)를 달고, index.json에도 남겨 '일부만'임을 알린다.
 * 자를 수 없는 PNG(16비트·비월 등)·읽기 실패는 그대로 둔다 → selectShots가 예전처럼 '한 장 크기 한도'로 뺀다.
 */
export function shrinkLong(entries, { maxFile = MAX_FILE, tmpDir } = {}) {
  return (entries ?? []).map((e) => {
    if (!e?.png || !(Number(e.bytes) > maxFile) || !tmpDir || !safeName(e.name)) return e;
    let fit = null;
    try { fit = fitTop(fs.readFileSync(e.file), maxFile); } catch { return e; }
    if (!fit || fit.rows >= fit.height) return e;
    const file = path.join(tmpDir, e.name);
    try { fs.mkdirSync(tmpDir, { recursive: true }); fs.writeFileSync(file, fit.data); } catch { return e; }
    return { ...e, file, bytes: fit.data.length, cropped: { rows: fit.rows, height: fit.height } };
  });
}

/** 2.217.0 픽셀 지문을 붙인다 — shrinkLong보다 먼저: 자른 뒤에 셈하면 잘린 아래쪽이 바뀌어도 같다고 나온다. 못 풀거나 빈 화면이면 null(비교하는 쪽이 같다고 보지 않음). */
export const withPixels = (e) => {
  const d = e.png ? pixelDigest(readOrNull(e.file)) : null;
  return { ...e, pixels: d && !d.flat ? d.hash : null, ...(d?.flat ? { flat: true } : {}) };   // 빈 화면(한 색)은 지문 없이 — 비교하는 쪽이 묻는다
};

/**
 * 2.217.0 비교 목록: CI가 찍은 PNG를 하나도 빼지 않고 이름과 지문을 남긴다 — 갈래에 올리지 않는 것(넓은 폭·폭 없는 이름·크기나 장 수 한도로 빠진 것)도.
 * 지문이 null이면(빈 화면·못 읽음) 비교하는 쪽이 묻는다. 너무 많으면(MAX_COMPARE) 말없이 자르지 않고 null = 비교 안 함(묻는다).
 */
export const MAX_COMPARE = 2000;
export const compareList = (entries) => (entries.length > MAX_COMPARE ? null
  : entries.map((e) => ({ name: String(e.name).slice(0, 200), pixels: HEX64.test(e.pixels ?? "") ? e.pixels : null })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));

export function collect(dir, depth = 0) {
  const out = [];
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of list) {
    const p = path.join(dir, d.name);
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isDirectory()) { if (depth < 3) out.push(...collect(p, depth + 1)); continue; }
    if (!st.isFile() || !/\.png$/i.test(d.name)) continue;
    let png = false;
    try { const fd = fs.openSync(p, "r"); const b = Buffer.alloc(8); fs.readSync(fd, b, 0, 8, 0); fs.closeSync(fd); png = b.equals(PNG_MAGIC); } catch { /* 못 읽음 */ }
    out.push({ name: d.name, bytes: st.size, png, file: p });
  }
  return out;
}

/** PR 코멘트·요약에 쓰는 한 줄(어디에 사진이 있고 어떻게 받나). */
export const whereLine = (repo, pr, sha) =>
  `갈래 \`${BRANCH}\`의 \`${shotDir(pr, sha)}/\` — 받기: \`node <엔진>/fetch-screens.mjs ${repo} ${pr} --sha ${String(sha).slice(0, 7)}\``;

const README = `# orch-screens (엔진이 자동으로 씀 — 손대지 마세요)\n\nCI 화면 검사(screens)가 찍은 폰 폭 사진을 PR별로 모아 둡니다(엔진 2.153.0).\nPM은 \`node scripts/orch/fetch-screens.mjs <owner/repo> <PR 번호>\`로 받아 봅니다.\n이 갈래는 올릴 때마다 부모 없는 커밋 하나로 새로 쓰고, ${KEEP_DAYS}일 지난 묶음은 지웁니다.\n`;
const VERCEL = JSON.stringify({ git: { deploymentEnabled: false } }, null, 2) + "\n";

const readOrNull = (f) => { try { return fs.readFileSync(f); } catch { return null; } };

/** git 인증을 환경변수 설정으로(토큰이 명령 줄·주소에 남지 않게). */
function gitEnv(token, extraConfig = []) {
  const cfg = [...(token ? [["http.https://github.com/.extraheader", `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`]] : []), ...extraConfig];
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: String(cfg.length) };
  cfg.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}

/** 2.217.0: 커밋 하나를 얕게 받아 screen-covers로 '사진에 나오는 파일' 목록을 만든다. 코드는 읽기만 하고 실행하지 않는다. 실패하면 []. */
export function coversAt({ remote, token = "", sha, routes, extraConfig = [] }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orch-covers-"));
  try {
    const git = makeGit(tmp, gitEnv(token, extraConfig));
    git(["init", "-q"]);
    git(["fetch", "-q", "--no-tags", "--depth", "1", remote, sha]);
    const files = git(["ls-tree", "-r", "-z", "--name-only", "--full-tree", "FETCH_HEAD"]).split("\0").filter(Boolean);
    git(["-c", "core.symlinks=false", "checkout", "-q", "--detach", "FETCH_HEAD"]);
    return coversIn(tmp, files, routes);
  } catch (e) {
    console.log(`::warning::사진에 나오는 파일 목록을 못 만듦(사진이 같아도 확인을 부탁함): ${e.message}`);
    return [];
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** git 명령(실패하면 던짐). env로 인증 머리글을 넘겨 토큰이 명령 줄·주소에 남지 않게. */
function makeGit(cwd, env) {
  return (args, { input, allowFail = false } = {}) => {
    try {
      return execFileSync("git", args, { cwd, env, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 << 20 }).trim();
    } catch (e) {
      if (allowFail) return null;
      const msg = String(e.stderr || e.message).replace(/AUTHORIZATION:[^\n]*/gi, "AUTHORIZATION: ***").split("\n").slice(0, 4).join(" / ");
      throw new Error(`git ${args[0]} 실패: ${msg}`);
    }
  };
}

/**
 * 갈래에 한 묶음을 올린다(다시 시도 포함). remote: 저장소 주소(시험에서는 로컬 bare 저장소), token: 없으면 인증 없이.
 * 갈래 끝 커밋은 사진 내용 없이(--filter=blob:none) 받고 manifest만 따로 받는다 — 갈래가 커져도 받는 양이 작게. 그게 안 되면(서버·git이
 * 거름을 못 함) 거름 없이 다시 받는다. extraConfig: git 설정 추가([키, 값] 목록 — 시험에서 file 주소 허용 등). filterSpec: 시험에서 거름 실패를 만들 때만 바꿈.
 * beforePush: 올리기 직전에 부름(시험에서 다른 올리기가 끼어드는 것을 흉내).
 * → { ok, commit, mode: "replace"|"append", attempts, dropped, filtered } 또는 { ok: false, error, attempts }
 */
export function publish({ remote, token = "", files, index, now = Date.now(), attempts = 5, sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), branch = BRANCH, extraConfig = [], beforePush = () => {}, filterSpec = "blob:none" }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-screens-"));
  const baseEnv = gitEnv(token, extraConfig);
  const ref = `refs/heads/${branch}`;
  const add = { pr: index.pr, sha: index.sha, dir: index.dir, publishedAt: index.publishedAt, bytes: files.reduce((s, f) => s + f.bytes, 0), files: files.length };
  let n = 0;
  /** 새 작업 저장소 하나에서 끝 커밋 받기 → 새 트리 만들기 → 올리기. 결과 또는 "nofilter"(거름 없이 다시) 또는 던짐. */
  const once = (filter) => {
    const tmp = path.join(root, `r${++n}`);
    fs.mkdirSync(tmp);
    const git = makeGit(tmp, { ...baseEnv, GIT_INDEX_FILE: path.join(tmp, "idx") });
    git(["init", "-q"]);
    git(["config", "user.name", "github-actions[bot]"]);
    git(["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
    git(["remote", "add", "origin", remote]);
    const ls = git(["ls-remote", "--heads", "origin", ref]);
    const tip = ls ? ls.split(/\s+/)[0] : "";
    let entries = [], dirs = [], treeLines = [];
    if (tip) {
      const fetchArgs = ["fetch", "-q", "--no-tags", "--depth", "1", ...(filter ? [`--filter=${filterSpec}`] : []), "origin", `+${ref}:refs/remotes/origin/${branch}`];
      if (git(fetchArgs, { allowFail: filter }) == null) return "nofilter";
      treeLines = git(["ls-tree", "-r", "-z", "--full-tree", tip]).split("\0").filter(Boolean);
      const paths = treeLines.map((l) => l.split("\t")[1]);
      dirs = [...new Set(paths.map((p) => /^((?:pr-\d+|main)\/[0-9a-f]{7})\//.exec(p)?.[1]).filter(Boolean))];
      if (paths.includes("manifest.json")) {
        const text = git(["show", `${tip}:manifest.json`], { allowFail: filter });
        if (text == null) return "nofilter";
        const m = JSON.parse(text);   // 깨졌으면 던짐 — 남의 사진을 '목록에 없음'으로 지우지 않게
        entries = Array.isArray(m?.entries) ? m.entries : [];
      }
    }
    const plan = planPrune({ entries, add, dirs, now });
    const gone = (p) => plan.drop.some((d) => p.startsWith(`${d}/`)) || p.startsWith(`${index.dir}/`) || ["manifest.json", "README.md", "vercel.json"].includes(p);
    const info = treeLines.filter((l) => !gone(l.split("\t")[1]));
    const put = (p, file) => `100644 ${git(["hash-object", "-w", "--", file])}\t${p}`;
    const write = (p, text) => { const f = path.join(tmp, `w-${p.replace(/[^\w.-]/g, "_")}`); fs.writeFileSync(f, text); return put(p, f); };
    for (const f of files) info.push(put(`${index.dir}/${f.name}`, f.file));
    info.push(write(`${index.dir}/index.json`, JSON.stringify(index, null, 2) + "\n"));
    info.push(write("manifest.json", JSON.stringify({ schema: 1, updatedAt: new Date(now).toISOString(), entries: plan.keep }, null, 2) + "\n"));
    info.push(write("README.md", README));
    info.push(write("vercel.json", VERCEL));
    git(["read-tree", "--empty"]);
    git(["update-index", "-z", "--index-info"], { input: info.join("\0") + "\0" });
    const tree = git(["write-tree"]);
    const msg = `screens: PR #${index.pr} ${index.sha.slice(0, 7)} (${files.length}장)`;
    const commit = git(["commit-tree", tree, "-m", msg]);
    beforePush();
    if (git(["push", "-q", "origin", `${commit}:${ref}`, `--force-with-lease=${ref}:${tip}`], { allowFail: true }) != null)
      return { ok: true, commit, mode: "replace", dropped: plan.drop, filtered: filter && !!tip };
    // 강제 갱신이 거절됐는데 끝 커밋이 그대로면 저장소 규칙이 강제 푸시를 막은 것 → 부모를 붙여 이어 쓴다(기록은 남지만 올리기는 됨).
    const tip2 = (git(["ls-remote", "--heads", "origin", ref]) || "").split(/\s+/)[0] || "";
    if (tip && tip2 === tip) {
      const c2 = git(["commit-tree", tree, "-p", tip, "-m", msg]);
      if (git(["push", "-q", "origin", `${c2}:${ref}`], { allowFail: true }) != null) return { ok: true, commit: c2, mode: "append", dropped: plan.drop, filtered: filter };
    }
    throw new Error(`push 거절(다른 올리기와 겹침 또는 저장소 규칙) — 끝 커밋 ${tip.slice(0, 7) || "없음"} → ${tip2.slice(0, 7) || "없음"}`);
  };
  try {
    let last = null;
    for (let i = 1; i <= attempts; i++) {
      try {
        let r = once(true);
        if (r === "nofilter") r = once(false);
        return { ...r, attempts: i };
      } catch (e) {
        last = e;
      }
      if (i < attempts) sleep(1000 + Math.floor(Math.random() * 3000) * i);
    }
    return { ok: false, error: last?.message ?? "알 수 없음", attempts };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** PR 번호 정하기: env 값 → 없으면 커밋으로 열린 PR 찾기(head가 그 커밋인 것). 못 찾으면 null. */
export async function resolvePr({ prText, sha, repo, token, fetchImpl = globalThis.fetch, api = "https://api.github.com" }) {
  const n = Number(prText);
  if (Number.isSafeInteger(n) && n > 0 && String(prText).trim() === String(n)) return n;
  if (!token || !repo || !/^[0-9a-f]{40}$/i.test(sha ?? "")) return null;
  try {
    const r = countApi(token, await fetchImpl(`${api}/repos/${repo}/commits/${sha}/pulls`, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } }));
    if (!r.ok) return null;
    const list = await r.json();
    const hit = (Array.isArray(list) ? list : []).find((p) => p?.state === "open" && p?.head?.sha === sha && p?.head?.repo?.full_name === repo);
    return hit && Number.isSafeInteger(hit.number) ? hit.number : null;
  } catch { return null; }
}

function summary(lines) {
  const f = process.env.GITHUB_STEP_SUMMARY;
  if (f) try { fs.appendFileSync(f, lines.join("\n") + "\n"); } catch { /* 요약은 덤 */ }
}

/** 2.217.0: 이 CI가 기본 갈래(main)에 반영된 커밋의 push 실행인가. SCREENS_EVENT=push이고 SCREENS_BRANCH가 기본 갈래 이름일 때만. */
export const mainPush = (env) => env.SCREENS_EVENT === "push" && !!env.SCREENS_BRANCH && env.SCREENS_BRANCH === (env.SCREENS_DEFAULT_BRANCH || "main");

async function main(argv) {
  const dir = argv[0];
  const repo = process.env.GITHUB_REPOSITORY ?? "";
  const sha = (process.env.SCREENS_SHA ?? "").trim();
  if (!dir || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9a-f]{40}$/i.test(sha)) {
    console.log(`::warning::화면 사진 올리기 건너뜀 — 입력 부족(폴더 ${dir || "없음"}, 저장소 ${repo || "없음"}, 커밋 ${sha || "없음"})`);
    return 0;
  }
  const entries = shrinkLong(collect(dir).map(withPixels), { tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), "orch-shots-")) });   // 2.181.0 긴 사진은 윗부분만
  const { files, skipped, total } = selectShots(entries);
  // 같은 이름이 두 폴더에 있으면 어느 쪽인지 모르니 둘 다 뺀다.
  const dup = new Set(entries.map((e) => e.name).filter((n, i, a) => a.indexOf(n) !== i));
  const pick = files.filter((f) => !dup.has(f.name)).map((f) => ({ ...f, ...(({ file }) => ({ file }))(entries.find((e) => e.name === f.name)) }));
  // 2.184.0 [버그] 사진은 찍혔는데 전부 빠지면(크기 한도 등) 전에는 묶음을 아예 안 올려, 확인 부탁 글이 '사진 올리는 중'으로 끝없이 남았다
  // (#873 검수 참고). 찍힌 사진이 있으면 0장 묶음(index.json만, 빠진 이유 포함)을 올려 '사진 실패(0장)'로 보이게 한다.
  if (!pick.length && !zeroIndexNeeded(entries)) {
    console.log(`화면 사진 올리기: 올릴 폰 폭 사진 없음(폴더 안 PNG ${entries.length}장${skipped.length ? `, 뺀 것 ${skipped.length}장` : ""}) — 화면 검사를 건너뛴 PR이면 정상`);
    return 0;
  }
  // 2.217.0: main에 반영된 커밋의 CI 사진은 main 묶음(pr 0, main/<커밋 7자>)으로 — 최종 PR이 고치기 전 사진으로 쓴다.
  const onMain = mainPush(process.env);
  const pr = onMain ? 0 : await resolvePr({ prText: process.env.SCREENS_PR, sha, repo, token: process.env.READ_TOKEN, api: process.env.GITHUB_API_URL || "https://api.github.com" });
  if (!onMain && !pr) { console.log(`::warning::화면 사진 올리기 건너뜀 — 커밋 ${sha.slice(0, 7)}의 열린 PR을 못 찾음`); return 0; }
  if (!process.env.BOT_PAT) { console.log("::warning::화면 사진 올리기 건너뜀 — BOT_PAT 없음(엔진 호출 파일이 BOT_PAT을 넘기는지 확인)"); return 0; }
  const index = buildIndex({ repo, pr, sha, runId: process.env.SCREENS_RUN, publishedAt: new Date().toISOString(), files: pick, skipped: [...skipped, ...[...dup].map((name) => ({ name, reason: "같은 이름이 여러 폴더에 있음" }))], shots: compareList(entries) });
  // 2.217.0: 이 사진들에 실제로 나오는 파일 목록(고친 뒤 묶음에만) — 바뀐 화면이 사진에 없으면 같아도 묻는다. 실패하면 빈 목록(= 묻는다).
  if (!onMain) index.covers = coversAt({ remote: `https://github.com/${repo}.git`, token: process.env.BOT_PAT, sha, routes: pick.map((f) => f.route) });
  const r = publish({ remote: `https://github.com/${repo}.git`, token: process.env.BOT_PAT, files: onMain ? [] : pick, index });   // main은 지문만(사진까지 올리면 허브처럼 큰 저장소는 PR 사진을 밀어냄)
  if (!r.ok) {
    console.log(`::warning::화면 사진 올리기 실패(검사 결과와 무관, 사진은 artifact·잡 로그에 그대로): ${r.error}`);
    summary([`### 화면 사진 올리기 실패`, "", `- ${r.error}`]);
    return 1;
  }
  if (onMain) { console.log(`✅ main 사진 ${pick.length}장의 픽셀 지문을 갈래 ${BRANCH}의 ${index.dir}/index.json에 올림`); return 0; }
  const line = whereLine(repo, pr, sha);
  if (!pick.length) console.log(`::warning::화면 사진이 모두 빠져 0장 묶음(빠진 이유만)을 올림 — 확인 부탁 글은 '사진 실패(0장)'로 보임: ${skipped.slice(0, 6).map((s) => `${s.name}(${s.reason})`).join(", ")}`);
  console.log(`✅ 화면 사진 ${pick.length}장(${total}바이트) 올림 — ${line}${r.mode === "append" ? " (강제 푸시가 막혀 이어 쓰기)" : ""}${r.dropped.length ? ` · 정리 ${r.dropped.length}묶음` : ""}${skipped.length ? ` · 뺀 사진 ${skipped.length}장` : ""}${pick.some((f) => f.cropped) ? ` · 길어서 윗부분만: ${pick.filter((f) => f.cropped).map((f) => `${f.name}(${f.cropped.rows}/${f.cropped.height}줄)`).join(", ")}` : ""}`);
  summary([`### 화면 사진 (폰 폭 ${pick.length}장)`, "", `- ${line}`, ...(skipped.length ? [`- 뺀 사진: ${skipped.slice(0, 10).map((s) => `${s.name}(${s.reason})`).join(", ")}`] : [])]);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.log(`::warning::화면 사진 올리기 실패: ${e.message}`); process.exitCode = 1; });
