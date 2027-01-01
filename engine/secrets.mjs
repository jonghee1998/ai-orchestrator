#!/usr/bin/env node
// 공개 저장소라, 더해진 줄에 비밀값이나 개인정보가 있으면 올리지 않는다. 값은 로그에 다시 찍지 않는다.
// 만드는 자리, 올리는 자리, 저장소의 자동 검사(node secrets.mjs <견줄 곳>)가 모두 이 파일 하나로 본다.
// 가짜 자료임이 분명한 줄은 끝에 `pii-allow`를 적으면 넘어간다.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function card16(d) {   // 끝자리 검산(룬). 0·1로 시작하는 것은 채움 글자나 시각
  if (!/^[2-9]\d{15}$/.test(d)) return false;
  return [...d].reduce((s, c, i) => { let n = Number(c); if (i % 2 === 0) { n *= 2; if (n > 9) n -= 9; } return s + n; }, 0) % 10 === 0;
}
export const RULES = [
  ["카드번호", /(?<![0-9A-Fa-f-])\d{4}-\d{4}-\d{4}-\d{4}(?![0-9A-Fa-f-])/],
  ["카드번호", /(?<![0-9A-Za-z])\d{16}(?![0-9A-Za-z])/, card16],
  ["휴대폰 번호", /(?<!\d)01[016789]-?\d{3,4}-?\d{4}(?!\d)/],
  ["주민등록번호", /(?<!\d)\d{6}-[1-4]\d{6}(?!\d)/],
  ["금액(원)", /(?<![0-9,])(?:[1-9]\d{4,}|[1-9]\d{0,2}(?:,\d{3})+)(?=\s?원)/, (m) => Number(m.replace(/,/g, "")) >= 10000],
  ["로그인 토큰", /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|\brt_(?=[\w.-]*\d)(?=[\w.-]*[A-Z])[\w.-]{30,}/],
  ["비밀 열쇠", /sb_secret_[\w-]{10,}|\bgh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|(?<![A-Za-z])sk-[\w-]{30,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*)/],   // 열쇠는 끝 줄까지, 없으면 글 끝까지
  ["비밀번호가 든 주소", /\b(?:postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s:@/]+:(?!postgres@|password@)[^\s@/]{6,}@/],
];
const SKIP = /^package-lock\.json$|^\.claude\/skills\/impeccable\//;   // 받아 온 그대로인 것만

/** 더해진 줄을 뽑는 법. --text: 바이너리로 보이거나 저장소가 차이를 안 보이게 해 둔 파일도 읽는다. */
export const ADDED = ["diff", "--text", "--unified=0"];
const HASH = /\b(?:[0-9a-f]{40}|[0-9a-f]{64})\b|(?<![\d.])\d+\.\d{12,}/g;   // 커밋 번호와 파일 지문, 셈한 소수. 지문은 2,500개에 하나쯤 안에 휴대폰 번호 모양이 있고, 소수는 점 뒤가 카드번호 모양일 때가 있다
/** 비밀값처럼 보이는 자리 모두. 찾는 곳은 여기뿐이고, 막는 것(scan)과 가리는 것(hide)이 같이 쓴다. */
export const spots = (all, text = all.replace(HASH, (h) => "x".repeat(h.length))) => RULES.flatMap(([name, re, test]) => [...text.matchAll(new RegExp(re, "g"))].filter((m) => !test || test(m[0])).map((m) => ({ name, from: m.index, to: m.index + m[0].length })));
/** 글 묶음에서 그 자리를, 띄어쓰기 없이 붙어 있는 글자까지 가린다. */
export function hide(x) {
  if (Array.isArray(x)) return x.map(hide);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [hide(k), hide(v)]));
  if (typeof x === "number") return Number.isInteger(x) && spots(String(x)).length ? hide(String(x)) : x;   // 소수는 셈한 값이지 번호가 아니다
  if (typeof x !== "string") return x;
  let out = "", at = 0;
  for (const { name, from, to } of spots(x).sort((a, b) => a.from - b.from)) {
    const end = to + /^\S*/.exec(x.slice(to))[0].length;
    if (from >= at) out += `${x.slice(at, from).replace(/\S*$/, "")}(가림: ${name}처럼 보임)`;   // 앞 자리에 붙어 있던 것은 이미 가려졌다
    at = Math.max(at, end);
  }
  return out + x.slice(at);
}

/** 파일에서 걸린 줄만 가린다. 여러 줄짜리 열쇠는 끝 줄까지, 없으면 파일 끝까지: 첫 줄만 가리면 본문이 남고, 다시 훑어도 안 걸린다. */
export function hideLines(text, lines) {
  let key = false;
  return text.split("\n").map((l, i) => {
    if (!key && !lines.includes(i + 1)) return l;
    const from = l.lastIndexOf("-----BEGIN"), to = l.lastIndexOf("-----END");
    if (from !== to) key = from > to;
    return "(가림: 비밀값처럼 보임)";
  }).join("\n");
}

export function scan(diff) {
  const hits = []; let file = null, line = 0, inside = false;   // 머리글은 @@ 앞에만 있다: "++ "로 시작하는 줄을 더하면 머리글처럼 보인다
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) { inside = false; continue; }
    if (!inside && raw.startsWith("+++ ")) { file = raw.slice(4).replace(/^b\//, ""); continue; }
    const h = /^@@ -\S+ \+(\d+)/.exec(raw);
    if (h) { line = Number(h[1]); inside = true; continue; }
    if (raw.startsWith("-") || !file || file === "/dev/null") continue;
    if (raw.startsWith("+") && !SKIP.test(file) && !raw.includes("pii-allow")) {
      for (const name of new Set(spots(raw.slice(1)).map((s) => s.name))) hits.push({ file, line, name });
    }
    line++;
  }
  return hits;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const base = process.argv[2] || "origin/main";
  const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
  let range = `${base}...HEAD`;
  try { if (!git("diff", "--name-only", range).trim()) range = "HEAD~1..HEAD"; } catch { range = "HEAD~1..HEAD"; }
  const hits = scan(git(...ADDED, range));
  for (const h of hits) console.log(`::error file=${h.file},line=${h.line}::${h.name}처럼 보여요. 실제 값이면 지우고, 가짜면 줄 끝에 pii-allow를 적어 주세요`);
  console.log(hits.length ? `비밀값·개인정보 ${hits.length}곳` : "비밀값·개인정보 없음");
  process.exitCode = hits.length ? 1 : 0;
}
