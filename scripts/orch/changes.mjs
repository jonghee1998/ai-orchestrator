#!/usr/bin/env node
// 변경 기록 한 곳 (엔진 2.196.0): 변경마다 `docs/changes/<버전>.json` 파일 하나. 엔진 버전·패치노트·PM 인수인계가 모두 이 파일들에서 나온다.
// 계기(12-23, 세 갈래를 같이 돌리기 전 측정): 이어진 main 변경 60쌍 중 58쌍이 서로 부딪혔고, 부딪힌 파일은 거의 늘 같은 기록 파일
//   (PM_HANDOFF 55, patchnotes.ts 54, VERSION·NEW_PROJECT·ENGINE_QUEUE_PLAN 45)의 같은 줄이었다. 그래서 엔진 PR을 한 번에 하나만 열 수 있었다.
//   변경마다 새 파일이면 git이 부딪힐 줄이 없다. 같은 번호를 둘이 쓰면 같은 파일 이름이라 반드시 git 충돌로 드러난다(조용히 겹치지 않음).
// 엔진 버전 = engine: true인 기록 중 가장 큰 번호. 늦게 합쳐진 작은 번호가 버전을 되돌리지 않는다.
//   node scripts/orch/changes.mjs version            엔진 버전
//   node scripts/orch/changes.mjs next [major|minor|patch]   다음 빈 번호(main과 열린 PR이 쓴 번호를 건너뜀)
//   node scripts/orch/changes.mjs list [개수]         최근 기록(번호, 제목, 개발 메모) — PM이 '최근 반영 내용'을 볼 때
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { DAY_RE } from "./iso-time.mjs";

export const CHANGES_DIR = "docs/changes";
/** 2.194.x까지의 패치노트(옛 배열)가 있는 파일. 이 번호 이상은 docs/changes에만 쓴다. */
export const PATCH_NOTES_FILE = "src/lib/patchnotes.ts";
export const FIRST_CHANGE_VERSION = "2.196.0";
const FILE_RE = /^docs\/changes\/(\d+\.\d+\.\d+)\.json$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** "2.106.0" 비교. a>b면 양수. 형식이 틀리면 NaN. */
export function cmpVersion(a, b) {
  const p = (v) => (/^\d+\.\d+\.\d+$/.test(String(v ?? "").trim()) ? String(v).trim().split(".").map(Number) : null);
  const x = p(a), y = p(b);
  if (!x || !y) return NaN;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
export const maxVersion = (vs) => (vs ?? []).filter((v) => VERSION_RE.test(String(v))).reduce((m, v) => (m == null || cmpVersion(v, m) > 0 ? v : m), null);

/** 저장소 경로 → 변경 기록 파일이면 그 번호, 아니면 null. */
export const changeVersionOf = (f) => FILE_RE.exec(String(f ?? ""))?.[1] ?? null;
/** docs/changes 아래의 파일인가(이름이 틀린 것도). README만 뺀다. */
export const isChangePath = (f) => String(f ?? "").startsWith(`${CHANGES_DIR}/`) && String(f) !== `${CHANGES_DIR}/README.md`;

/** 옛 패치노트 배열의 맨 위(가장 새) 버전. 없으면 null. */
export function topPatchVersion(text) {
  const s = String(text ?? "");
  const i = s.indexOf("PATCH_NOTES");
  const m = /version:\s*["'](\d+\.\d+\.\d+)["']/.exec(i >= 0 ? s.slice(i) : s);
  return m ? m[1] : null;
}

const realDay = (d) => DAY_RE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const str = (x) => typeof x === "string" && x.trim().length > 0;
const NONE_RE = /^none\s*-\s*\S/i;
/** 2.199.0: 목록 안에 "none - 이유" 하나만 적은 것도 같은 뜻으로 받는다(#913에서 충돌을 푼 AI가 이렇게 적어 CI가 실패). */
const docsOf = (d) => (Array.isArray(d) && d.length === 1 && NONE_RE.test(String(d[0])) ? d[0] : d);

/**
 * 기록 하나 읽기. @returns {{change: object|null, errors: string[]}} — errors가 있으면 change는 null.
 * 형식: { version, date, engine?, title, items[], dev?, docs?, pr? }
 *   engine: 공통 엔진(scripts/orch·엔진 워크플로)이 바뀌었으면 true. dev: 다음 PM이 볼 개발 메모(파일·함수·재발 방지).
 *   docs: 같이 고친 문서 목록, 고칠 문서가 없으면 "none - 이유". 엔진 변경은 꼭 적는다.
 */
export function parseChange(file, text) {
  const errors = [];
  const bad = (m) => errors.push(`${file}: ${m}`);
  const ver = changeVersionOf(file);
  if (!ver || !VERSION_RE.test(ver)) return { change: null, errors: [`${file}: 파일 이름은 <x.y.z>.json이어야 함`] };
  if (/^(<{7} |={7}$|>{7} )/m.test(String(text ?? ""))) return { change: null, errors: [`${file}: 충돌 표시가 남아 있음`] };
  let j;
  try { j = JSON.parse(String(text ?? "")); } catch (e) { return { change: null, errors: [`${file}: JSON을 읽지 못함(${String(e.message).slice(0, 80)})`] }; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return { change: null, errors: [`${file}: 객체가 아님`] };
  if (j.docs !== undefined) j.docs = docsOf(j.docs);
  if (j.version !== ver) bad(`version(${JSON.stringify(j.version ?? null)})이 파일 이름(${ver})과 다름`);
  if (!str(j.date) || !realDay(j.date)) bad("date는 실제 날짜 YYYY-MM-DD");
  if (j.engine !== undefined && typeof j.engine !== "boolean") bad("engine은 true·false");
  if (!str(j.title)) bad("title 없음");
  if (!Array.isArray(j.items) || !j.items.length || !j.items.every(str)) bad("items는 빈 글 없는 목록(1개 이상)");
  else if (new Set(j.items).size !== j.items.length) bad("items에 같은 글이 두 번");
  if (j.dev !== undefined && !str(j.dev)) bad("dev는 글");
  if (j.pr !== undefined && !(Number.isInteger(j.pr) && j.pr > 0)) bad("pr은 PR 번호");
  const docsOk = Array.isArray(j.docs) ? j.docs.length > 0 && j.docs.every(str) : typeof j.docs === "string" && NONE_RE.test(j.docs);
  if (j.docs !== undefined && !docsOk) bad('docs는 고친 문서 목록 또는 "none - 이유"');
  if (j.engine === true && j.docs === undefined) bad('엔진 변경은 docs(고친 문서 목록 또는 "none - 이유")를 적어야 함');
  if (j.engine === true && !str(j.dev)) bad("엔진 변경은 dev(다음 PM이 볼 메모: 바뀐 파일·함수, 재발 방지)를 적어야 함");
  const known = ["version", "date", "engine", "title", "items", "dev", "docs", "pr"];
  const extra = Object.keys(j).filter((k) => !known.includes(k));
  if (extra.length) bad(`모르는 칸: ${extra.slice(0, 5).join(", ")}`);
  return errors.length ? { change: null, errors } : { change: j, errors: [] };
}

/** root의 기록 전부(최신 번호 먼저)와 오류. 폴더가 없으면 빈 목록. */
export function readChanges(root = ".") {
  const dir = path.join(root, CHANGES_DIR);
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e?.code === "ENOENT") return { changes: [], errors: [] }; throw e; }
  const changes = [], errors = [];
  for (const n of names) {
    const f = `${CHANGES_DIR}/${n}`;
    if (!isChangePath(f)) continue;
    const r = parseChange(f, fs.readFileSync(path.join(dir, n), "utf8"));
    if (r.change) changes.push(r.change); else errors.push(...r.errors);
  }
  changes.sort((a, b) => cmpVersion(b.version, a.version));
  return { changes, errors };
}

/** 지금 엔진 버전(engine: true 중 가장 큰 번호). 기록이 없거나 하나라도 못 읽으면 예외 — 틀린 버전을 조용히 쓰지 않는다. */
export function engineVersion(root = ".") {
  const { changes, errors } = readChanges(root);
  if (errors.length) throw new Error(errors[0]);
  const v = changes.find((c) => c.engine)?.version;
  if (!v) throw new Error(`${CHANGES_DIR}: 엔진 변경 기록 없음`);
  return v;
}

/** 화면(패치노트)에 보일 칸만: version·date·pr·title·items. 깨진 기록이 있으면 예외(화면에서 조용히 빠지지 않게). */
export function screenNotes(root = ".") {
  const { changes, errors } = readChanges(root);
  if (errors.length) throw new Error(errors[0]);
  return changes.map(({ version, date, pr, title, items }) => ({ version, date, ...(pr ? { pr } : {}), title, items }));
}

/** 다음 빈 번호: 쓴 번호들 가운데 가장 큰 것에서 올린다. */
export function nextVersion(taken, bump = "minor") {
  const [a, b, c] = (maxVersion(taken) ?? "0.0.0").split(".").map(Number);
  return bump === "major" ? `${a + 1}.0.0` : bump === "patch" ? `${a}.${b}.${c + 1}` : `${a}.${b + 1}.0`;
}

/**
 * 이번 변경(base...HEAD)의 기록 검사 — doc-sync(CI)와 pm-preflight가 같이 쓴다.
 * @param {object} o
 * @param {string[]} o.changed      바뀐 파일(지운 것 포함)
 * @param {(f: string) => string|null} o.head   지금 판 글(없으면 null)
 * @param {(f: string) => string|null} o.base   기준 판 글(없으면 null)
 * @param {boolean} o.engineChanged  공통 엔진 파일이 바뀌었나(면제된 것 빼고)
 * @param {boolean} [o.whole]        최종 반영 전체를 보나. 스텝 PR(false)은 앞 스텝이 고친 문서가 안 보이므로 docs 대조를 하지 않는다
 * @returns {{errors: string[], added: object[]}} errors: 형식이 깨졌거나 약속과 다름(늘 실패)
 */
export function changeErrors({ changed, head, base, engineChanged = false, whole = true }) {
  const errors = [], added = [];
  for (const f of (changed ?? []).filter(isChangePath)) {
    const h = head(f), b = base(f);
    if (h == null) { errors.push(`${f}: 이미 반영된 변경 기록은 지우지 않음`); continue; }
    const r = parseChange(f, h);
    errors.push(...r.errors);
    if (!r.change) continue;
    if (b != null) {
      const was = parseChange(f, b).change;
      if (was && Boolean(was.engine) !== Boolean(r.change.engine)) errors.push(`${f}: 이미 반영된 기록의 engine 값은 바꾸지 않음(엔진 버전이 되돌아감)`);
      continue;
    }
    if (cmpVersion(r.change.version, FIRST_CHANGE_VERSION) < 0) errors.push(`${f}: ${FIRST_CHANGE_VERSION}보다 작은 번호는 옛 패치노트가 쓴 번호`);
    added.push(r.change);
    if (whole && Array.isArray(r.change.docs)) {
      const missing = r.change.docs.filter((d) => !changed.includes(d));
      if (missing.length) errors.push(`${f}: docs에 적은 문서가 이번 변경에 없음: ${missing.slice(0, 5).join(", ")}`);
    }
  }
  if (engineChanged && !added.some((c) => c.engine)) errors.push(`공통 엔진이 바뀌었는데 새 변경 기록(engine: true)이 없음 — \`node scripts/orch/changes.mjs next\`로 번호를 받아 ${CHANGES_DIR}/<번호>.json을 더하기`);
  return { errors, added };
}

/** 양쪽이 같은 번호 파일을 새로 만든 충돌 글 → {ours, theirs}. 그 밖(한쪽이 고친 것, 표시가 깨짐)은 null. */
export function splitClash(text) {
  const ours = [], theirs = [];
  let side = null, hunks = 0;
  for (const l of String(text ?? "").split("\n")) {
    if (l.startsWith("<<<<<<< ")) { if (side) return null; side = "o"; hunks++; continue; }
    if (l.startsWith("||||||| ")) { if (side !== "o") return null; side = "b"; continue; }
    if (l === "=======") { if (side !== "o" && side !== "b") return null; side = "t"; continue; }
    if (l.startsWith(">>>>>>> ")) { if (side !== "t") return null; side = null; continue; }
    if (side === "b") { if (l.trim()) return null; continue; }   // 바탕에 글이 있으면 새 파일끼리가 아님
    if (side !== "t") ours.push(l);
    if (side !== "o") theirs.push(l);
  }
  return hunks && !side ? { ours: ours.join("\n"), theirs: theirs.join("\n") } : null;
}

/**
 * 두 PR이 같은 번호를 썼을 때(main이 먼저 반영): main 것은 그대로, 우리 것은 다음 빈 번호 파일로 옮긴다.
 * @returns {{keep: string, file: string, text: string}|null} keep: 그 파일에 남길 글(main 것), file·text: 새로 만들 우리 기록
 */
export function renumberClash(file, text, taken) {
  const s = changeVersionOf(file) && splitClash(text);
  if (!s) return null;
  const o = parseChange(file, s.ours).change, t = parseChange(file, s.theirs).change;
  if (!o || !t) return null;
  const patch = !/\.0$/.test(o.version);
  const version = nextVersion([...taken, o.version], patch ? "patch" : "minor");
  const re = new RegExp(`(?<![\\d.])${o.version.replaceAll(".", "\\.")}(?![\\d.]*\\d)`, "g");   // 제목·글에 적은 자기 번호도 같이
  const renamed = JSON.parse(JSON.stringify(o).replace(re, version));
  return { keep: s.theirs, file: `${CHANGES_DIR}/${version}.json`, text: formatChange({ ...renamed, version }) };
}
/**
 * 충돌 파일들을 한꺼번에 푼다(final-sync·run-catchup 공용). 하나라도 못 풀면 아무것도 쓰지 않는다(AI 몫).
 * @returns {{ok: true, writes: {file: string, text: string}[], added: string[]} | {ok: false, file: string, why: string}} added: 새로 만든 파일(git add 필요)
 */
export function resolveConflicts(files, { resolver, read, taken = () => takenVersions(".") }) {
  const writes = [], added = [], used = [];
  if (!files.length) return { ok: false, file: "(없음)", why: "충돌 파일 없음" };
  for (const f of files) {
    // 풀 줄 아는 파일만 읽는다. 양쪽이 다르게 이름을 바꿨거나 한글 이름(git이 따옴표로 감쌈)이면 작업 폴더에 그 이름이 없다 —
    // 못 읽어도 던지지 않고 '못 풂'으로 돌려줘야 부르는 쪽이 합치기를 되돌린다(#914 검수).
    const fix = changeVersionOf(f) ? null : resolver(f);
    if (!fix && !changeVersionOf(f)) return { ok: false, file: f, why: "not auto-resolvable" };
    let text;
    try { text = read(f); } catch { return { ok: false, file: f, why: "unreadable" }; }
    if (!fix) {
      const r = renumberClash(f, text, [...taken(), ...used]);
      if (!r) return { ok: false, file: f, why: "unsafe conflict" };
      used.push(changeVersionOf(r.file));
      writes.push({ file: f, text: r.keep }, { file: r.file, text: r.text });
      added.push(r.file);
      continue;
    }
    const fixed = fix(text);
    if (fixed === null) return { ok: false, file: f, why: "unsafe conflict" };
    writes.push({ file: f, text: fixed });
  }
  return { ok: true, writes, added };
}
export const formatChange = (c) => `${JSON.stringify(c, null, 2)}\n`;

/** root가 쓰고 있는 번호 전부: 기록 파일 이름 + 옛 패치노트 맨 위. */
export function takenVersions(root = ".") {
  let names = [];
  try { names = fs.readdirSync(path.join(root, CHANGES_DIR)); } catch { /* 폴더 없음 */ }
  let old = null;
  try { old = topPatchVersion(fs.readFileSync(path.join(root, PATCH_NOTES_FILE), "utf8")); } catch { /* 없음 */ }
  return [...names.map((n) => changeVersionOf(`${CHANGES_DIR}/${n}`)), old].filter(Boolean);
}

/** 열린 PR들이 쓴 번호 [{ pr, branch, sha(머리 커밋), version }](gh가 있을 때만). 못 읽으면 null — 부르는 쪽이 알린다. */
export function openPrVersions(cwd = ".") {
  try {
    const gh = (p, q) => execFileSync("gh", ["api", p, "--jq", q], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 }).split("\n").filter(Boolean);
    const repo = execFileSync("git", ["config", "--get", "remote.origin.url"], { cwd, encoding: "utf8" }).trim().replace(/\.git$/, "").split(/[/:]/).slice(-2).join("/");
    return gh(`repos/${repo}/pulls?state=open&per_page=100`, '.[] | "\\(.number) \\(.head.ref) \\(.head.sha)"').map((l) => l.split(" "))
      .flatMap(([n, branch, sha]) => gh(`repos/${repo}/pulls/${n}/files?per_page=100`, '.[] | select(.status == "added") | .filename')
        .map((f) => ({ pr: Number(n), branch, sha, version: changeVersionOf(f) })).filter((x) => x.version));
  } catch { return null; }
}

/**
 * 2.232.0: 이번에 더한 번호 중 먼저 열린 다른 PR이 이미 쓴 것. 12-24 새벽 한 시간에 세 번, 같은 번호의 다른 PR이 먼저 합쳐져 검수를 통과한 PR이
 * 충돌로 다시 검수받았다. 내 PR이 더 먼저 열렸으면 번호를 지킨다(나중 PR이 바꿈). 이 갈래의 PR과 이 갈래로 들어가는 스텝 PR은 뺀다(ownPr가 찾는다).
 */
export function versionClashes(own, open, branch) {
  const mine = (open ?? []).find((x) => x.branch === branch)?.pr ?? Infinity;
  return (open ?? []).filter((x) => !x.same && x.branch !== branch && !x.branch.startsWith(`${branch}-step-`) && x.pr < mine && (own ?? []).includes(x.version));
}

/**
 * 2.232.0: 지금 폴더의 PR은 어느 것이고, 열린 PR의 기록 중 내 것과 같은 것은 무엇인가 → { branch, open(각 줄에 same·unsure) }.
 * same = 내 폴더의 그 기록을 처음 더한 커밋이 그 PR 안에 있음(쌓은 갈래의 아래 PR 기록 — 아래 PR이 그 뒤 글을 고쳐도 같음). 겹침이 아니다.
 * unsure = 그 PR의 커밋이나 기록을 더한 커밋을 알 수 없거나(병합 커밋에서 더함), 이름만 다른 내 PR을 다시 쓴 것일 수 있음(이어진 원격 갈래) — 막지 않고 알리기만 한다.
 * branch: 로컬 이름의 PR → 내 번호를 처음 더한 커밋을 모두 가진 PR → 못 찾으면 로컬 이름("" = 갈래 없이 꺼내 모름).
 */
export function ownPr(git, open, names) {
  const ask = (...a) => { try { return git(...a).trim(); } catch { return null; } };
  const local = ask("branch", "--show-current") ?? "", up = ask("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")?.replace(/^[^/]+\//, "");
  const has = (sha) => !!sha && ask("cat-file", "-e", `${sha}^{commit}`) != null;
  const list = (open ?? []).map((x) => {
    if (!names.includes(x.version) || x.branch === local) return { ...x, same: false };
    if (!has(x.sha)) ask("fetch", "-q", "origin", `pull/${x.pr}/head`);
    const born = ask("log", "--no-renames", "--diff-filter=A", "--format=%H", "-1", "HEAD", "--", `${CHANGES_DIR}/${x.version}.json`);
    return { ...x, same: !!born && has(x.sha) && ask("merge-base", "--is-ancestor", born, x.sha) != null, unsure: !born || !has(x.sha) || x.branch === up };
  });
  const hit = list.find((x) => x.branch === local) ?? list.find((x) => names.every((v) => list.some((y) => y.pr === x.pr && y.version === v && y.same)));
  return { branch: hit?.branch ?? local, open: list };
}

function main([cmd, arg]) {
  if (cmd === "version") return console.log(engineVersion(arg ?? "."));
  if (cmd === "next") {
    if (arg && !["major", "minor", "patch"].includes(arg)) { console.error("next [major|minor|patch]"); process.exit(2); }
    let mainNames = [];
    try { mainNames = execFileSync("git", ["ls-tree", "--name-only", "origin/main", `${CHANGES_DIR}/`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").map(changeVersionOf).filter(Boolean); } catch { /* 저장소 밖 */ }
    const open = openPrVersions();
    if (open == null) console.error("⚠️ 열린 PR을 못 읽어 main과 지금 폴더의 번호만 봤음");
    return console.log(nextVersion([...takenVersions("."), ...mainNames, ...(open ?? []).map((x) => x.version)], arg));
  }
  if (cmd === "list") {
    const { changes, errors } = readChanges(".");
    for (const c of changes.slice(0, Number(arg) || 10)) console.log(`- ${c.engine ? "엔진" : "상황판"} ${c.version} (${c.date}): ${c.title}${c.dev ? `\n    ${c.dev}` : ""}`);
    if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
    return;
  }
  console.error("usage: changes.mjs version | next [major|minor|patch] | list [개수]");
  process.exit(2);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
