#!/usr/bin/env node
// 화면 테스트가 필요한지 판단 (엔진 2.18.0, 개선 S2). 결정적, AI 호출 없음.
//   node scripts/orch/screens-needed.mjs [base-ref]   → GITHUB_OUTPUT run=true|false, 이유는 표준 출력
// CI screens 잡은 잡 자체를 건너뛰지 않고(필수 검사 'screens'가 성공으로 남아야 엔진이 판정함) 단계만 건너뛴다.
// 저장소의 docs/impact-map.json `screensSkipPaths`(화면에 영향이 없는 경로)에 바뀐 파일이 **모두** 들어갈 때만 false.
// 목록에 없는 새 경로는 언제나 화면 테스트를 돌린다 — 빠뜨려도 느려질 뿐 놓치지 않게, '화면 경로' 대신 '안 봐도 되는 경로'를 적는다.
// 2.229.0: 최종 PR은 스텝 PR이 같은 코드로 화면 검사를 통과했다는 표식이 본문에 있으면 건너뛴다(ci-reuse.mjs). 표식이 없거나 코드가 다르면 그대로 돈다.
// 화면 테스트 설정(ci.yml)이 바뀌었거나, PR이 아니거나(main push), 비교에 실패하면 항상 true.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { globRe } from "./doc-sync.mjs";
import { screensReads } from "./screens-reads.mjs";
import { writeOutput } from "./gh-output.mjs";   // 2.152.0: GitHub 출력 쓰기 한 곳
import { SCREENS_REUSE, checkedTree, noticeLine, readEvent, reuseFromEvent } from "./ci-reuse.mjs";   // 2.229.0 최종 PR 화면 검사 재사용

export const ALWAYS = [".github/workflows/ci.yml", "docs/impact-map.json"];

/**
 * mustRun(2.144.0): 화면 테스트가 기대는 파일(screens-reads.mjs) — screensSkipPaths에 걸려도 바뀌면 화면 테스트를 돈다.
 * addOnlyPaths·addedOnly(2.144.0): impact-map `screensAddOnlyPaths`에 든 파일이 줄을 더하기만 했으면(지운 줄 0) 화면과 무관으로 본다.
 *   허브 src/lib/patchnotes.ts: 엔진 PR마다 맨 앞에 버전 한 줄을 더한다 — 형식은 test 잡(patchnotes.test·typecheck·build)이 본다.
 * @returns {{ run: boolean, why: string }}
 */
export function decide({ changed, skipPaths, event, mustRun = [], addOnlyPaths = [], addedOnly = [] }) {
  if (event && event !== "pull_request") return { run: true, why: `PR이 아님(${event})` };
  if (!Array.isArray(skipPaths) || skipPaths.length === 0) return { run: true, why: "screensSkipPaths 없음" };
  if (!Array.isArray(changed)) return { run: true, why: "바뀐 파일을 알 수 없음" };
  if (changed.length === 0) return { run: true, why: "바뀐 파일 없음(비교 확인 불가로 봄)" };
  const always = changed.find((f) => ALWAYS.includes(f));
  if (always) return { run: true, why: `${always} 변경` };
  const added = new Set(addedOnly);
  const addRes = (Array.isArray(addOnlyPaths) ? addOnlyPaths : []).map(globRe);
  const justAdded = (f) => added.has(f) && addRes.some((r) => r.test(f));
  const rest = changed.filter((f) => !justAdded(f));
  if (mustRun === null) return { run: true, why: "화면 테스트가 쓰는 파일을 알 수 없음" };
  const must = new Set(mustRun);
  const read = rest.find((f) => must.has(f));
  if (read) return { run: true, why: `화면 테스트가 쓰는 파일: ${read}` };
  const res = skipPaths.map(globRe);
  const ui = rest.find((f) => !res.some((r) => r.test(f)));
  if (ui) return { run: true, why: `화면에 영향 가능: ${ui}` };
  return { run: false, why: `바뀐 파일 ${changed.length}개 모두 화면과 무관(screensSkipPaths)` };
}

/** 줄을 더하기만 한 파일(지운 줄 0, 글자 파일). 실패하면 빈 목록 → 더하기만 규칙을 안 씀. */
function addedOnlyFiles(base) {
  try {
    return execFileSync("git", ["diff", "--numstat", "--no-renames", `${base}...HEAD`], { encoding: "utf8" }).split("\n")
      .map((l) => l.split("\t")).filter((c) => c.length >= 3 && /^\d+$/.test(c[0]) && c[1] === "0").map((c) => c.slice(2).join("\t"));
  } catch {
    return [];
  }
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
  let skipPaths = null, addOnlyPaths = [];
  try {
    const map = JSON.parse(fs.readFileSync(path.resolve("docs/impact-map.json"), "utf8"));
    skipPaths = map.screensSkipPaths ?? null;
    addOnlyPaths = map.screensAddOnlyPaths ?? [];
  } catch { /* 없음 → 항상 실행 */ }
  let mustRun = [];
  try { mustRun = [...screensReads(".").keys()]; } catch { mustRun = null; /* 모르면 돌린다(놓치지 않게) */ }
  let r = decide({ changed: changedFiles(base), skipPaths, event: process.env.GITHUB_EVENT_NAME, mustRun, addOnlyPaths, addedOnly: addedOnlyFiles(base) });
  const tree = checkedTree();
  if (r.run) {
    const reuse = reuseFromEvent({ event: readEvent(), tree, repo: process.env.GITHUB_REPOSITORY, owner: process.env.GITHUB_REPOSITORY_OWNER }, SCREENS_REUSE);
    if (reuse.ok) r = { run: false, why: `${reuse.why} — 다시 돌리지 않음` };
  }
  console.log(`화면 테스트 ${r.run ? "실행" : "건너뜀"}: ${r.why}`);
  console.log(noticeLine({ full: r.run, tree }, SCREENS_REUSE));   // 이 검사의 annotation — 엔진이 최종 PR을 열 때 읽는다
  writeOutput("run", r.run);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `화면 테스트 ${r.run ? "실행" : "건너뜀"}: ${r.why}\n`);
}
