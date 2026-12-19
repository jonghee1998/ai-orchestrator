// 2.132.0 재발 방지(사람 결정 2026-12-19 "구조 바꿔"): 같은 기록을 여러 곳이 손으로 줄 세워 쓰는 코드(x = x.then(...)처럼 Promise를
// 이어 붙이는 쓰기 줄, chain·queue 변수)는 겹치는 순서 문제가 끝없이 나왔다(허브 #666·#668·#670, 시험장 재현 1~7차 모두 1차 FAIL).
// 상황판(src/)과 엔진(scripts/)에 새로 생기면 실패한다. 한 번에 하나만 쓰는 구조(일꾼 하나 + 다음에 쓸 값 한 칸,
// src/lib/orch/weekMemoSync.ts)를 쓴다. 테스트 파일과 글자(지시문 안 예시)는 세지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

export const HAND_QUEUE = [
  /\b([A-Za-z_$][\w$.]*)\s*=\s*\1\s*\.\s*(?:then|catch|finally)\s*\(/,            // chain = chain.then(...)
  /\b(?:let|var)\s+(?:chain|queue|tail|writeChain|writeQueue)\w*\s*(?::[^=]+)?=\s*Promise\.resolve\s*\(/,   // let chain = Promise.resolve()
  /\b(?:chain|queue|tail)\s*=\s*[\w$.]+\s*\.\s*(?:then|catch|finally)\s*\(/,       // chain = run.catch(...)
];
const STRING_LIT = /(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g;

export function handQueueLines(text) {
  const out = [];
  String(text).split("\n").forEach((raw, i) => {
    const t = raw.replace(STRING_LIT, '""').replace(/\/\/.*$/, "").trim();
    if (!t || /^(\*|\/\*)/.test(t)) return;
    if (HAND_QUEUE.some((re) => re.test(t))) out.push({ line: i + 1, text: t.slice(0, 100) });
  });
  return out;
}

test("2.132.0 상황판·엔진에 손으로 줄 세운 쓰기(Promise 이어 붙이기) 코드가 없다", () => {
  const files = execFileSync("git", ["ls-files", "src", "scripts"], { encoding: "utf8" }).split("\n")
    .filter((f) => /\.(ts|tsx|mjs|js)$/.test(f) && !/\.test\./.test(f));
  const bad = files.flatMap((f) => handQueueLines(fs.readFileSync(f, "utf8")).map((x) => `${f}:${x.line} ${x.text}`));
  assert.deepEqual(bad, [], `손으로 줄 세운 쓰기 — 한 번에 하나만 쓰는 구조(일꾼 하나 + 다음 칸 하나, src/lib/orch/weekMemoSync.ts)로 바꾸세요:\n${bad.join("\n")}`);
});

test("2.132.0 찾기 규칙이 실제 모양을 잡고 글자·주석은 안 잡는다", () => {
  for (const s of ["chain = chain.then(() => write(x));", "let chain: Promise<unknown> = Promise.resolve();", "chain = run.catch(() => undefined);", "this.q = this.q.finally(next);"])
    assert.equal(handQueueLines(s).length, 1, s);
  for (const s of ['const tip = "chain = chain.then(f)";', "// chain = chain.then(f)", "const r = await fetch(u).then((x) => x.json());", "x = y.then(f);"])
    assert.equal(handQueueLines(s).length, 0, s);
});
