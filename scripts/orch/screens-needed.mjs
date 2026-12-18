#!/usr/bin/env node
// 화면 테스트가 필요한지 판단 (엔진 2.18.0, 개선 S2). 결정적, AI 호출 없음.
//   node scripts/orch/screens-needed.mjs [base-ref]   → GITHUB_OUTPUT run=true|false, 이유는 표준 출력
// CI screens 잡은 잡 자체를 건너뛰지 않고(필수 검사 'screens'가 성공으로 남아야 엔진이 판정함) 단계만 건너뛴다.
// 저장소의 docs/impact-map.json `screensSkipPaths`(화면에 영향이 없는 경로)에 바뀐 파일이 **모두** 들어갈 때만 false.
// 목록에 없는 새 경로는 언제나 화면 테스트를 돌린다 — 빠뜨려도 느려질 뿐 놓치지 않게, '화면 경로' 대신 '안 봐도 되는 경로'를 적는다.
// 화면 테스트 설정(ci.yml)이 바뀌었거나, PR이 아니거나(main push), 비교에 실패하면 항상 true.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { globRe } from "./doc-sync.mjs";

export const ALWAYS = [".github/workflows/ci.yml", "docs/impact-map.json"];

/** @returns {{ run: boolean, why: string }} */
export function decide({ changed, skipPaths, event }) {
  if (event && event !== "pull_request") return { run: true, why: `PR이 아님(${event})` };
  if (!Array.isArray(skipPaths) || skipPaths.length === 0) return { run: true, why: "screensSkipPaths 없음" };
  if (!Array.isArray(changed)) return { run: true, why: "바뀐 파일을 알 수 없음" };
  if (changed.length === 0) return { run: true, why: "바뀐 파일 없음(비교 확인 불가로 봄)" };
  const always = changed.find((f) => ALWAYS.includes(f));
  if (always) return { run: true, why: `${always} 변경` };
  const res = skipPaths.map(globRe);
  const ui = changed.find((f) => !res.some((r) => r.test(f)));
  if (ui) return { run: true, why: `화면에 영향 가능: ${ui}` };
  return { run: false, why: `바뀐 파일 ${changed.length}개 모두 화면과 무관(screensSkipPaths)` };
}

function changedFiles(base) {
  try {
    return execFileSync("git", ["diff", "--name-only", "--no-renames", `${base}...HEAD`], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    return null;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const base = process.argv[2] || "origin/main";
  let skipPaths = null;
  try { skipPaths = JSON.parse(fs.readFileSync(path.resolve("docs/impact-map.json"), "utf8")).screensSkipPaths ?? null; } catch { /* 없음 → 항상 실행 */ }
  const r = decide({ changed: changedFiles(base), skipPaths, event: process.env.GITHUB_EVENT_NAME });
  console.log(`화면 테스트 ${r.run ? "실행" : "건너뜀"}: ${r.why}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${r.run}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `화면 테스트 ${r.run ? "실행" : "건너뜀"}: ${r.why}\n`);
}
