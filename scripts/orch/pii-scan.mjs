#!/usr/bin/env node
// 공개 저장소 개인정보 검사: PR(또는 push)에서 "추가된 줄"만 보고 실데이터 패턴을 찾으면 실패한다.
// 사용: node scripts/orch/pii-scan.mjs [base-ref]   (기본 base: origin/main, 없으면 HEAD~1)
// 줄 끝에 `pii-allow` 주석이 있으면 그 줄은 건너뛴다(가짜 데이터임을 사람이 확인한 경우만).
// 이 파일은 scripts/orch/ 에 있어 구현 AI가 바꿀 수 없다.
import { execFileSync } from "node:child_process";
import { HUNK_RE } from "./diff-shape.mjs";

/**
 * 2.204.0: 16자리 숫자가 카드번호일 수 있나 — 0·1로 시작하지 않고(0은 채움 글자, 1은 밀리초·마이크로초 시각) 끝자리 검산(룬)이 맞음.
 * 전에는 아무 16자리나 막아, ai-teaching #322가 앞에 0을 채운 시험 값 '0…090' 두 줄로 막히고 고치기 한 바퀴를 더 돌았다.
 */
export function looksLikeCard(digits) {
  const d = String(digits ?? "");
  if (!/^[2-9]\d{15}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 16; i++) { let n = Number(d[i]); if (i % 2 === 0) { n *= 2; if (n > 9) n -= 9; } sum += n; }
  return sum % 10 === 0;
}

export const RULES = [
  { name: "카드번호", re: /(?<![0-9A-Fa-f-])\d{4}-\d{4}-\d{4}-\d{4}(?![0-9A-Fa-f-])/ },
  { name: "카드번호(붙여쓰기)", re: /(?<![0-9A-Za-z])\d{16}(?![0-9A-Za-z])/, test: looksLikeCard },
  { name: "휴대폰 번호", re: /(?<!\d)01[016789]-?\d{3,4}-?\d{4}(?!\d)/ },
  { name: "주민등록번호", re: /(?<!\d)\d{6}-[1-4]\d{6}(?!\d)/ },
  { name: "금액(원)", re: /(?<![0-9,])(?:[1-9]\d{4,}|[1-9]\d{0,2}(?:,\d{3}){1,})(?=\s?원)/, min: 10000 },
  { name: "JWT/Supabase 키", re: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/ },
  { name: "Supabase 비밀키", re: /sb_secret_[A-Za-z0-9_-]{10,}/ },
];
// .claude/skills/impeccable: 허브와 같은 외부 스킬 원문(내용은 scripts/check-projects.mjs가 허브 원본과 대조, 허브는 ecc/third-party.lock.json 해시 고정).
const SKIP_FILES = [/^package-lock\.json$/, /^scripts\/orch\/pii-scan(\.test)?\.mjs$/, /^\.claude\/skills\/impeccable\//];

/** unified diff → [{file, line, text}] (추가된 줄만) */
export function addedLines(diff) {
  const out = []; let file = null, ln = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("+++ ")) { file = raw.slice(4).replace(/^b\//, ""); continue; }
    const h = HUNK_RE.exec(raw);
    if (h) { ln = Number(h[1]); continue; }
    if (!file || file === "/dev/null") continue;
    if (raw.startsWith("+")) { out.push({ file, line: ln, text: raw.slice(1) }); ln++; }
    else if (!raw.startsWith("-")) ln++;
  }
  return out;
}

export function scan(lines) {
  const hits = [];
  for (const l of lines) {
    if (SKIP_FILES.some((r) => r.test(l.file))) continue;
    if (/pii-allow/.test(l.text)) continue;
    for (const r of RULES) {
      const g = new RegExp(r.re.source, "g");
      const ok = [...l.text.matchAll(g)].some((m) => (!r.test || r.test(m[0])) && (!r.min || Number(m[0].replace(/,/g, "")) >= r.min)); // 1만원 미만은 예시·설명으로 봄
      if (ok) hits.push({ ...l, rule: r.name });
    }
  }
  return hits;
}

function main() {
  const base = process.argv[2] || process.env.PII_BASE || "origin/main";
  const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 });
  let diff;
  try {
    // base가 이미 HEAD를 포함하면(main push에서 기본값 origin/main) 빈 비교가 되므로 직전 커밋과 비교한다.
    if (git(["merge-base", base, "HEAD"]).trim() === git(["rev-parse", "HEAD"]).trim()) throw new Error("base contains HEAD");
    diff = git(["diff", "--unified=0", `${base}...HEAD`]);
  } catch { diff = git(["diff", "--unified=0", "HEAD~1", "HEAD"]); }
  const hits = scan(addedLines(diff));
  if (!hits.length) { console.log("pii-scan: 추가된 줄에서 개인정보 패턴 없음"); return; }
  // 값은 다시 출력하지 않는다(공개 로그). 위치와 종류만.
  for (const h of hits) console.log(`::error file=${h.file},line=${h.line}::개인정보 의심(${h.rule}) — 실데이터면 지우고, 가짜 데이터면 줄 끝에 pii-allow 주석`);
  process.exitCode = 1;
}
if (import.meta.url === `file://${process.argv[1]}`) main();
