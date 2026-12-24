// 2.255.0 [토큰]: 부탁 글에서 손댈 파일을 프로그램이 먼저 찾는다(AI 없이).
// 계기(12-25): 계획을 쓰는 AI 하나가 평균 42만 자를 읽고 그 절반 넘게가 '어디를 고치나' 찾기였다. 부탁 하나의 계획 쓰기 $1.66~1.93.
// 무엇을: 부탁의 낱말이 드문 순서로 파일마다 점수를 매기고, 비슷한 지난 커밋에서 바뀐 파일과 이어진 파일(import·짝 테스트·자주 같이 바뀜)을 더한다.
// 얼마나 맞나(12-22~24에 끝난 계획 51개, 경로를 지운 설명 글로, 실제로 고친 파일 432개 가운데): 앞 12개에 30%, 40개에 58%. 지난 커밋이 없으면 46%.
//   그래서 목록은 출발점일 뿐이다: AI는 언제나 직접 더 찾아 읽을 수 있고, 목록에 없다고 안 봐도 되는 것이 아니다(findSection에 적는다).
// 끄고 켜기: ORCH_FIND_FILES(기본 끔 — 토큰이 정말 주는지 시험장에서 앞뒤를 잰 뒤 정한다). 실패하면 목록 없이 예전처럼 쓴다.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { withTestSwitches } from "./test-switches.mjs";

/** 켜져 있나(기본 끔). 읽을 수 없는 값도 끔. */
export const findOn = (e = {}) => /^\s*(on|true|1)\s*$/i.test(String(withTestSwitches(e).ORCH_FIND_FILES ?? ""));

/** 볼 필요 없는 파일: 잠금 파일·그림·데이터·엔진이 저절로 쓰는 기록. */
const SKIP_RE = /^\.orch\/|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|poetry\.lock)$|(^|\/)(node_modules|\.next|dist|coverage|__snapshots__|fixtures?)\/|\.(png|jpe?g|gif|webp|ico|svg|pdf|woff2?|ttf|zip|gz|parquet|csv|lock|map|min\.js)$/i;
const TEXT_RE = /\.(m?[jt]sx?|cjs|py|sql|ya?ml|json|md|css|toml|sh|html|txt)$/i;
const DOC_RE = /\.(md|txt)$|^docs\//i;
export const TEST_RE = /(^|\/)(tests?|e2e|__tests__)\/|\.(test|spec)\.[mc]?[jt]sx?$|(^|\/)test_[^/]+\.py$/i;
export const FILE_MAX = 400_000;
export const usable = (f) => TEXT_RE.test(f) && !SKIP_RE.test(f);

/** 조사·어미: 낱말 끝에서 떼어 코드의 말과 맞춘다. 긴 것부터. */
const TAIL = ["에서는", "으로는", "이라고", "까지는", "하면서", "합니다", "했습니다", "됩니다", "입니다", "이에요", "으로", "에서", "에게", "까지", "부터", "보다", "처럼", "마다", "이나", "라고", "하는", "하게", "하고", "하기", "하면", "되는", "되게", "되면", "된다", "한다", "했을", "됐을", "해도", "돼도", "이", "가", "을", "를", "은", "는", "의", "에", "로", "와", "과", "도", "만", "나", "한", "할", "된", "될"];
/** 어느 부탁에나 나오는 말: 점수를 흐린다. */
const STOP = new Set("때문 지금 다음 이번 경우 하나 먼저 그대로 바꾸 고치 만들 확인 사용자 계획 추가 처음 모두 다시 전부 있는 없는 않는 않게 같은 이미 아직 이제 그리고 하지만 또는 위해 대한 따라 통해 정도 이상 이하 전에 뒤에 the and for with from this that not are was when into should must can will only".split(" "));

/** 부탁 글 → 낱말과 무게. 코드 이름·따옴표 안의 글·경로는 뜻이 뚜렷하니 무겁게. */
export function terms(text) {
  const t = String(text ?? "").normalize("NFC"), out = new Map();
  const add = (w, k) => { const x = w.trim().toLowerCase(); if (x.length >= 2 && x.length <= 80 && !STOP.has(x)) out.set(x, Math.max(out.get(x) ?? 0, k)); };
  for (const m of t.matchAll(/[`'"“‘「]([^`'"”’」\n]{2,60})[`'"”’」]/g)) add(m[1], 2.5);
  for (const m of t.matchAll(/[A-Za-z_$][\w$]*(?:[-.][\w$]+)*/g)) {
    const w = m[0], named = /[a-z][A-Z]|[_\-.]/.test(w);
    if (w.length >= 3) add(w, named ? 2.5 : /^[A-Z0-9]{3,}$/.test(w) ? 1.4 : 1);
    if (named) for (const p of w.split(/[-_.]|(?<=[a-z])(?=[A-Z])/)) if (p.length >= 4) add(p, 0.6);
  }
  for (const m of t.matchAll(/[가-힣]{2,}/g)) {
    let w = m[0];
    const tail = TAIL.find((x) => w.endsWith(x) && w.length - x.length >= 2);
    if (tail) w = w.slice(0, -tail.length);
    if (w.length >= 2) add(w, 1);
  }
  return out;
}

const count = (hay, needle) => { let n = 0, i = -1; while (n < 30 && (i = hay.indexOf(needle, i + 1)) >= 0) n++; return n; };

/** 파일 안의 상대 경로·@/ import → 저장소의 파일. 파이썬은 점 경로. */
export function importsOf(file, src, has) {
  const out = new Set(), dir = path.posix.dirname(file);
  const hit = (base) => { for (const x of ["", ".ts", ".tsx", ".mjs", ".js", ".jsx", ".py", "/index.ts", "/index.tsx", "/index.mjs", "/__init__.py"]) if (has(base + x)) return out.add(base + x); };
  if (file.endsWith(".py")) {
    for (const m of src.matchAll(/^\s*(?:from\s+([\w.]+)\s+import\s+([\w, ]+)|import\s+([\w.]+))/gm)) {
      const mod = (m[1] ?? m[3]).replace(/^\.+/, (d) => (d.length > 1 ? "../" : "")).replace(/\./g, "/");
      for (const base of [mod, path.posix.join(dir, mod)]) { hit(base); for (const n of (m[2] ?? "").split(",")) if (n.trim()) hit(`${base}/${n.trim()}`); }
    }
  } else for (const m of src.matchAll(/(?:from|import|require\()\s*\(?["']([^"'\n]+)["']/g)) {
    const p = m[1];
    if (p.startsWith(".")) hit(path.posix.normalize(path.posix.join(dir, p)));
    else if (/^[@~]\//.test(p)) { hit(`src/${p.slice(2)}`); hit(p.slice(2)); }
  }
  out.delete(file);
  return [...out];
}

/** 파일 이름의 뼈대: src/lib/a/foo.ts · tests/foo.test.ts · tests/test_foo.py → foo */
export const stem = (f) => path.posix.basename(f).replace(/^test_/, "").replace(/(\.(test|spec))?\.[^.]+$/, "").toLowerCase();

/** 무게(지난 계획 51개의 절반으로 바꿔 보고 나머지 절반으로 확인, 12-25. 값을 바꿔도 맞히는 비율은 거의 같다). */
export const WEIGHT = Object.freeze({ past: 0.5, imports: 0.25, twin: 0.7, together: 0.9, doc: 0.35, test: 0.7, seeds: 10 });

/**
 * @param {{ask: string, files: Map<string,string>, commits?: {msg: string, files: string[]}[], max?: number, W?: typeof WEIGHT}} x files: 경로 → 글, commits: 지난 커밋(가까운 것부터)
 * @returns {{file: string, score: number, why: string, lines: number[]}[]}
 */
export function rankFiles({ ask, files, commits = [], max = 20, W = WEIGHT }) {
  const want = terms(ask), names = [...files.keys()].filter(usable), text = String(ask ?? "");
  const low = new Map(names.map((f) => [f, files.get(f).toLowerCase()]));
  const kind = (f) => (DOC_RE.test(f) ? W.doc : TEST_RE.test(f) ? W.test : 1);
  const found = new Map();
  // 1) 파일의 글과 이름
  const own = bm25(want, names, (f) => low.get(f), (f, w, s) => { if (!found.has(f)) found.set(f, []); found.get(f).push([w, s]); });
  for (const [w, k] of want) if (w.length >= 4 && /^[a-z0-9_\-.]+$/.test(w)) for (const f of names) if (f.toLowerCase().includes(w)) own.set(f, (own.get(f) ?? 0) + 4 * k);
  // 2) 비슷한 지난 일에서 바뀐 파일: 커밋 글은 우리말이라 코드에 없는 말도 잇는다
  const near = commits.filter((c) => c.files.length <= 60).slice(0, 400), msgs = near.map((c) => c.msg.toLowerCase());
  const like = [...bm25(want, near.map((_, i) => i), (i) => msgs[i])].sort((a, b) => b[1] - a[1]).slice(0, 15), past = new Map();
  for (const [i, s] of like) for (const f of near[i].files) if (low.has(f)) past.set(f, (past.get(f) ?? 0) + s / Math.sqrt(near[i].files.length));
  const score = new Map(), why = new Map();
  const mix = (m, w, label) => { const top = Math.max(0, ...m.values()); if (top) for (const [f, s] of m) { score.set(f, (score.get(f) ?? 0) + w * (s / top)); if (label && !why.has(f)) why.set(f, label); } };
  mix(own, 1); mix(past, W.past, "비슷한 지난 일에서 바뀜");
  for (const f of names) if (score.has(f)) score.set(f, score.get(f) * kind(f));
  // 3) 앞선 파일과 이어진 파일
  const seeds = [...score].sort((a, b) => b[1] - a[1]).slice(0, W.seeds), extra = new Map(), seen = new Map(), has = (f) => low.has(f);
  const push = (f, s, w) => { if (has(f) && s > (extra.get(f)?.[0] ?? 0)) extra.set(f, [s, w]); };
  for (const c of near) for (const f of c.files) seen.set(f, (seen.get(f) ?? 0) + 1);
  for (const [s, v] of seeds) {
    const b = path.posix.basename(s);
    for (const f of importsOf(s, files.get(s), has)) push(f, v * W.imports, `${b}가 부르는 파일`);
    if (!DOC_RE.test(s)) for (const f of names) if (f !== s && stem(f) === stem(s) && TEST_RE.test(f) !== TEST_RE.test(s)) push(f, v * W.twin, `${b}의 짝`);
    const pals = new Map();
    for (const c of near) if (c.files.includes(s)) for (const f of c.files) if (f !== s) pals.set(f, (pals.get(f) ?? 0) + 1 / Math.sqrt(c.files.length));
    for (const [f, n] of pals) push(f, v * W.together * Math.min(1, (n * 2) / ((seen.get(s) ?? 0) + 1)), `${b}와 자주 같이 바뀜`);
  }
  for (const [f, [s, w]] of extra) { score.set(f, (score.get(f) ?? 0) + s); if (!why.has(f)) why.set(f, w); }
  for (const f of names) if (text.includes(f)) { score.set(f, 100 + (score.get(f) ?? 0)); why.set(f, "부탁에 적힌 파일"); }
  return [...score].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, max).map(([file, s]) => ({ file, score: s, why: why.get(file) ?? "부탁의 말이 있음", lines: linesOf(low.get(file), found.get(file) ?? []) }));
}

/** 드문 말일수록 무겁게(BM25). 열에 넷이 넘는 곳에 나오는 말은 고르는 데 도움이 안 되니 뺀다. */
function bm25(want, ids, textOf, on = null) {
  const out = new Map(), avg = ids.reduce((n, i) => n + textOf(i).length, 0) / Math.max(1, ids.length) || 1;
  for (const [w, k] of want) {
    const hits = ids.map((i) => [i, count(textOf(i), w)]).filter(([, n]) => n);
    if (!hits.length || (ids.length > 10 && hits.length > ids.length * 0.4)) continue;
    const idf = Math.log(1 + ids.length / hits.length);
    for (const [i, n] of hits) {
      const s = k * idf * ((n * 2.2) / (n + 1.2 * (0.35 + 0.65 * (textOf(i).length / avg))));
      out.set(i, (out.get(i) ?? 0) + s);
      on?.(i, w, k * idf);
    }
  }
  return out;
}

/** 가장 드문 낱말들이 모인 줄 세 곳까지. */
function linesOf(src, ws) {
  if (!ws.length) return [];
  const w = [...ws].sort((a, b) => b[1] - a[1]).slice(0, 8), rows = src.split("\n").map((l, i) => [i + 1, w.reduce((n, [t, k]) => n + (l.includes(t) ? k : 0), 0)]).filter((r) => r[1] > 0).sort((a, b) => b[1] - a[1] || a[0] - b[0]), out = [];
  for (const [n] of rows) { if (out.every((x) => Math.abs(x - n) > 15)) out.push(n); if (out.length === 3) break; }
  return out.sort((a, b) => a - b);
}

/** 함수·클래스 머리글이 있는 줄: [줄 번호, 이름]. 큰 파일을 통째로 읽지 않고 그 자리만 읽게 한다. */
export function symbolsOf(file, src) {
  const re = file.endsWith(".py") ? /^\s{0,4}(?:async\s+)?(?:def|class)\s+(\w+)/ : /^(?:(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface)\s+([\w$]+)|export\s+(?:const|let|type)\s+([\w$]+)|const\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>|(?:test|it|describe)\(\s*["'`](.{1,36}))/;
  return src.split("\n").flatMap((l, i) => { const m = re.exec(l); return m ? [[i + 1, m.slice(1).find(Boolean)]] : []; });
}

/** 이보다 긴 파일(글자)만 지도를 만든다. 짧은 파일은 통째로 읽는 편이 싸다. */
export const MAP_MIN = 15_000, MAP_FILES = 6, MAP_MAX = 7_000;
/**
 * 계획에 적힌 긴 파일의 지도(줄 번호와 함수 이름)를 감사 지시에 붙인다.
 * 계기(12-20~24 감사 40번): 긴 파일을 한 번에 1.9개씩 통째로 열었고, 그런 파일 74개가 모두 계획에 이름이 있었다. 지도를 보고 필요한 자리만 열면 한 번에 최대 4만5천 자가 준다.
 * 읽지 말라는 뜻이 아니다 — 확인에 필요하면 어디든 더 연다(지시에 적는다). 못 만들면 "".
 */
export function fileMap(plan, { on = false, dir = "." } = {}) {
  if (!on) return "";
  try {
    const root = path.resolve(dir), named = new Set(JSON.stringify(plan ?? {}).match(/[\w@.[\]()-]+(?:\/[\w@.[\]()-]+)+\.\w+/g) ?? []), out = [];
    for (const f of named) {
      const at = path.resolve(root, f);
      if (!usable(f) || f.includes("..") || !at.startsWith(root + path.sep) || !fs.lstatSync(at, { throwIfNoEntry: false })?.isFile()) continue;
      const src = fs.readFileSync(at, "utf8");
      if (src.length < MAP_MIN || src.length > FILE_MAX) continue;
      const syms = symbolsOf(f, src), top = syms.length > 60 && f.endsWith(".py") ? syms.filter(([n]) => !/^\s/.test(src.split("\n")[n - 1])) : syms;
      if (top.length >= 3) out.push([src.length, `- \`${f}\` (${src.split("\n").length}줄): ${top.slice(0, 60).map(([n, name]) => `${n} ${name}`).join(", ")}${top.length > 60 ? " …" : ""}`]);
    }
    const rows = out.sort((a, b) => b[0] - a[0]).slice(0, MAP_FILES).map((x) => x[1]);
    if (!rows.length) return "";
    const head = ["## 긴 파일의 지도 (프로그램이 뽑은 줄 번호와 함수 이름)", "아래 파일은 통째로 열지 말고, 이 지도와 Grep으로 확인할 자리를 찾아 그 근처를 넉넉히 읽는다. 확인에 필요하면 어디든 더 읽는다 — 덜 보라는 뜻이 아니라 상관없는 줄을 빼라는 뜻이다."];
    while (rows.length > 1 && Buffer.byteLength([...head, ...rows].join("\n")) > MAP_MAX) rows.pop();
    return [...head, ...rows].join("\n");
  } catch (e) { console.log(`::warning::[find-files] 지도를 만들지 못해 없이 감사함 (${String(e?.message ?? e).split("\n")[0].slice(0, 200)})`); return ""; }
}

/** 저장소(지금 폴더)의 글 파일과 지난 커밋. 커밋을 못 읽으면(얕은 복사) 파일만으로 찾는다. */
export function readRepo(dir = ".", { git = (...a) => execFileSync("git", ["-C", dir, "-c", "core.quotepath=false", ...a], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] }) } = {}) {
  const files = new Map();
  for (const f of git("ls-files", "-z").split("\0").filter(usable)) {
    try { const at = path.join(dir, f), st = fs.lstatSync(at); if (st.isFile() && st.size <= FILE_MAX) files.set(f, fs.readFileSync(at, "utf8")); } catch { /* 지워진 파일 */ }
  }
  let commits = [];
  try { commits = parseLog(git("log", "-n", "400", "--no-renames", "--format=%x00%s%n%b%x01", "--name-only")); } catch { /* 파일만으로 */ }
  return { files, commits };
}
export const parseLog = (text) => text.split("\0").filter(Boolean).map((c) => { const [msg, f = ""] = c.split("\x01"); return { msg: msg.slice(0, 3000), files: f.split("\n").map((x) => x.trim()).filter(Boolean) }; }).filter((c) => c.files.length);

/** 지시에 붙이는 절의 상한(바이트). 부탁 글 상한(ask.ASK_MAX)과 더해도 지시 하나의 한도 안. */
export const SECTION_MAX = 9_000;
const HEAD = 12, NAMES = 28;
/**
 * 계획 쓰는 지시에 붙이는 절. 파일 이름과 줄 번호·함수 이름만 넣고 글은 넣지 않는다. 찾은 것이 없으면 "".
 * @param {ReturnType<typeof rankFiles>} ranked @param {Map<string,string>} files
 */
export function findSection(ranked, files) {
  const ok = ranked.filter((r) => !/[`\n\r]/.test(r.file));
  if (!ok.length) return "";
  const line = (r) => {
    const src = files.get(r.file) ?? "", n = src.split("\n").length;
    const near = n > 150 ? [...new Map(r.lines.map((l) => symbolsOf(r.file, src).findLast(([a]) => a <= l)).filter(Boolean)).entries()].map(([l, name]) => `${l} ${name}`) : [];
    return `- \`${r.file}\` (${n}줄${near.length ? `; ${near.join(", ")}` : ""}) — ${r.why}`;
  };
  const out = [
    "## 먼저 볼 만한 파일 (프로그램이 부탁 글로 뽑은 것)",
    "AI가 고른 것이 아니라 낱말과 지난 커밋으로 뽑았다. 지난 계획에서는 실제로 고친 파일의 절반 조금 넘게만 이 안에 있었으니, 상관없는 것은 건너뛰고 빠진 것은 Grep으로 직접 찾는다. 괄호 안은 전체 줄 수와, 부탁의 말이 모인 자리의 줄 번호·함수 이름이다 — 긴 파일은 그 근처부터 읽는다.",
    ...ok.slice(0, HEAD).map(line),
  ];
  const rest = ok.slice(HEAD, HEAD + NAMES).map((r) => `\`${r.file}\``);
  if (rest.length) out.push(`그다음(이름만): ${rest.join(" · ")}`);
  while (Buffer.byteLength(out.join("\n")) > SECTION_MAX && out.length > 3) out.pop();
  return out.join("\n");
}

/** 부탁 → 절. 무엇이 잘못돼도 계획 쓰기는 막지 않는다(빈 글 = 예전처럼). */
export function findFor(ask, { dir = ".", on = false, read = readRepo } = {}) {
  if (!on) return "";
  try {
    const { files, commits } = read(dir), t0 = Date.now(), ranked = rankFiles({ ask: `${ask.title ?? ""}\n${ask.body ?? ""}`, files, commits, max: HEAD + NAMES });
    console.log(`[find-files] 파일 ${files.size}개·커밋 ${commits.length}개에서 ${ranked.length}개를 뽑음 (${Date.now() - t0}ms)`);
    return findSection(ranked, files);
  } catch (e) { console.log(`::warning::[find-files] 파일을 뽑지 못해 목록 없이 씀 (${String(e?.message ?? e).split("\n")[0].slice(0, 200)})`); return ""; }
}
