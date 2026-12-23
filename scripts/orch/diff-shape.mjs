#!/usr/bin/env node
// 붙은 줄 찾기·되돌리기 (엔진 2.102.0).
// 문장을 지우다 뒤 줄바꿈까지 지워 다음 줄이 앞 줄 끝에 붙는 실수를 찾는다.
// 퀀트 #543(계획 #541 Step 2): '문제 정리.' 뒤 줄바꿈이 지워져 '    - 반영됨(run #200)' 목록 줄이 4번 본문에 붙었고,
// Codex 검수가 FAIL → 고치기 1회(약 7분) + 재검수. 구현 AI의 '스스로 검수'(2.92.0)는 글 뜻을 읽어서 공백 실수를 놓쳤다.
// 기계로 찾으면 확실하다: 지운 줄 B가 그대로(들여쓰기까지) 새 줄 끝에 붙어 있고, B는 따로 남지 않았고,
// 앞부분 A도 원래 따로 있던 줄(지운 줄 중 A와 같거나 A로 시작하는 줄)이다.
// 붙은 B가 들여쓴 줄이거나 목록·제목·표·인용·코드 울타리 줄일 때만 센다(문단을 일부러 한 줄로 합친 것은 세지 않는다).
//
// 쓰임: node diff-shape.mjs [기준 커밋]          — 찾은 것을 보여 주고 있으면 종료 코드 1 (구현 AI가 끝내기 전 실행)
//       node diff-shape.mjs --fix [기준 커밋]    — 문서 파일의 붙은 줄을 원래 두 줄로 되돌림(지운 줄 B를 그대로 다시 세움), 코드 파일은 알리기만. 엔진이 커밋 직전에 부른다.
// 지난 기록에서 문서(퀀트 #543)와 코드(퀀트 lib/labRounds.ts, run #504 — 그대로 main에 들어감) 둘 다 나왔다.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** diff 한 뭉치의 머리(@@ … +시작줄). */
export const HUNK_RE = /^@@ -\d+(?:,\d+)? \+(\d+)/;

/** 엔진이 스스로 되돌리는 파일: 문서·글. 코드 파일은 찾아서 알리기만(구현 AI·검수가 판단). */
export const FIX_RE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const BLOCK_START = /^(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|\||>|```|~~~)/;

/** 붙은 B로 셀 만한 줄인지: 들여쓴 줄 또는 목록·제목·표·인용·코드 울타리로 시작. 너무 짧으면 우연일 수 있어 뺀다. */
export function standaloneLine(raw) {
  const t = raw.trim();
  if (t.length < 8) return false;
  return /^\s/.test(raw) || BLOCK_START.test(t);
}

/**
 * 한 파일의 unified diff(-U0도 가능)에서 붙은 줄을 찾는다.
 * @param {string} patch `git diff` 출력(한 파일 또는 여러 파일)
 * @returns {{file:string, newLine:number, joined:string, head:string, tail:string}[]}
 */
export function findLineJoins(patch) {
  const out = [];
  let file = null, newNo = 0, removed = [], added = [];
  const flush = () => {
    if (file && removed.length && added.length) {
      const addedSet = new Set(added.map((a) => a.text));
      for (const a of added) {
        for (const r of removed) {
          if (a.text === r || addedSet.has(r) || !standaloneLine(r)) continue;
          if (!a.text.endsWith(r)) continue;
          const head = a.text.slice(0, a.text.length - r.length);
          if (!head.trim()) continue;   // 들여쓰기만 바뀐 줄
          // 진짜 두 줄이 붙었다는 증거: 앞부분(head)도 원래 따로 있던 줄이어야 한다 — 같은 덩어리에서 지운 다른 줄이
          // head와 같거나 head로 시작(뒤 문장을 지운 경우, 퀀트 #543). 그래야 '## 제목'→'### 제목', 주석 처리 '//    a();'처럼
          // 한 줄 앞에 글자를 붙인 정상 수정을 둘로 쪼개지 않는다(검수 지적, 2.102.0).
          const h = head.trimEnd();
          if (h.trim().length < 8 || !removed.some((r2) => r2 !== r && r2.trimEnd().startsWith(h))) continue;
          out.push({ file, newLine: a.no, joined: a.text, head, tail: r });
          break;
        }
      }
    }
    removed = []; added = [];
  };
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) { flush(); file = null; continue; }
    if (line.startsWith("+++ ")) { const p = line.slice(4); file = p === "/dev/null" ? null : p.replace(/^b\//, ""); continue; }
    if (line.startsWith("--- ")) continue;
    const h = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { flush(); newNo = Number(h[1]); continue; }
    if (!file) continue;
    if (line.startsWith("-")) removed.push(line.slice(1));
    else if (line.startsWith("+")) added.push({ text: line.slice(1), no: newNo++ });
    else if (line.startsWith(" ")) { flush(); newNo++; }
    else if (line.startsWith("\\")) continue;
  }
  flush();
  return out;
}

/**
 * 파일 글에서 붙은 줄을 원래 두 줄로 되돌린다. 그 줄 번호에 정확히 같은 글이 있을 때만 바꾼다.
 * @returns {{text:string, fixed:number, missed:object[]}}
 */
export function splitJoins(text, joins) {
  const lines = text.split("\n");
  let fixed = 0;
  const missed = [];
  for (const j of [...joins].sort((a, b) => b.newLine - a.newLine)) {
    const i = j.newLine - 1;
    if (lines[i] !== j.joined) { missed.push(j); continue; }
    lines.splice(i, 1, j.head.replace(/\s+$/, ""), j.tail);
    fixed++;
  }
  return { text: lines.join("\n"), fixed, missed };
}

function gitText(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/**
 * 기준 커밋과 지금 작업 폴더(커밋 + 커밋 안 한 변경)를 비교해 붙은 줄을 찾고, --fix면 되돌린다.
 * @returns {{found:ReturnType<typeof findLineJoins>, fixed:{file:string,count:number}[], left:ReturnType<typeof findLineJoins>}}
 */
export function checkWorktree(base, { fix = false, cwd = process.cwd() } = {}) {
  const found = findLineJoins(gitText(["diff", "--no-renames", "--no-color", "-U0", base, "--"], cwd));
  const fixed = [];
  let left = found;
  if (fix) {
    left = [];
    const byFile = new Map();
    for (const j of found) byFile.set(j.file, [...(byFile.get(j.file) ?? []), j]);
    for (const [file, js] of byFile) {
      // 자동으로 고치는 건 문서 파일만. 코드는 여러 줄 글자(문자열) 안의 줄바꿈을 일부러 지운 것일 수 있어 알리기만 한다(검수 지적 2.102.0).
      if (!FIX_RE.test(file)) { left.push(...js); continue; }
      const p = `${cwd}/${file}`;
      const r = splitJoins(fs.readFileSync(p, "utf8"), js);
      if (r.fixed) { fs.writeFileSync(p, r.text); fixed.push({ file, count: r.fixed }); }
      left.push(...r.missed);
    }
  }
  return { found, fixed, left };
}

export function describe(j) {
  const show = (s) => (s.length > 60 ? `…${s.slice(-60)}` : s);
  return `${j.file}:${j.newLine} — 지운 줄 "${show(j.tail.trim())}"이 앞 줄 끝("${show(j.head.trim())}")에 붙음. 앞 글 뒤에 줄바꿈을 되살리고 원래 들여쓰기를 지킬 것`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const fix = args.includes("--fix");
  const base = args.find((a) => !a.startsWith("--")) ?? process.env.START_SHA ?? "HEAD";
  const r = checkWorktree(base, { fix });
  for (const f of r.fixed) console.log(`붙은 줄 되돌림: ${f.file} ${f.count}곳`);
  for (const j of r.left) console.log(`붙은 줄: ${describe(j)}`);
  if (!r.found.length) console.log("붙은 줄 없음");
  process.exit(r.left.length ? 1 : 0);
}
