#!/usr/bin/env node
// 경우 먼저 검사 (엔진 2.107.0, 결정적, AI 호출 없음).
// 계기(speed-1218, 사용자 2026-12-18 "결국 1차검수 실패 줄이는게 주요 목적" · "제대로막아"): 1차 검수 실패의 가장 큰 몫이
// '경우의 수를 안 따짐'(동시 실행·순서·빈 값)이었다 — 허브 #668(동시 쓰기 반례 3번, 33.7분), #670(줄 선 순서 반대, 9.4분),
// #686(마지막 응답 없음, 6.7분). 2.105.0은 SUMMARY에 경우 표를 '적으라'고만 했고(판정·감시·동시성 코드만) 아무도 확인하지 않았다.
// 이제 코드를 바꾸는 모든 스텝은
//   1) 코드를 고치기 **전에** .orch/CASES.md에 경우 표(| 경우 | 기대 동작 | 지키는 테스트 |)를 먼저 쓴다.
//   2) 구현이 끝나면 이 검사가 기계로 본다: 표가 없거나 진짜 경우가 0개면 실패, 경우마다 적은 테스트 이름이
//      이번 변경의 테스트 파일 추가 줄에 실제로 있어야 한다(없으면 실패). 코드보다 표를 늦게 썼으면 경고.
//   3) 실패하면 검수에 넘기기 전에 같은 작업 안에서 구현 AI를 한 번 더 불러 빠진 경우·테스트를 채우게 한다
//      (engine-claude-work 'Claude (경우 표 채우기)'). 그래도 모자라면 SUMMARY에 ⚠️로 적혀 검수자가 본다.
// PM PR(orch:pm)은 pm-preflight.mjs가 같은 checkCases로 PR 본문의 경우 표를 본다.
//   node case-check.mjs check   (env START_SHA, MODE, RUNNER_TEMP) → GITHUB_OUTPUT retry=true|false, prompt=…
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { isDocLikePath, CASE_GROUPS, CASES_FIRST_CASES, LATER_PATHS_FILE } from "./core.mjs";
import { docsLeft } from "./doc-sync.mjs";
import { changeErrors, CHANGES_DIR } from "./changes.mjs";
import { readTestSwitches } from "./test-switches.mjs";
import { summarizeTools, WRITE_TOOLS } from "./tools.mjs";
import { toolRuleViolations } from "./tool-rules.mjs";
import { addedLinesByFile, wordingHits, wordingMessages } from "./wording.mjs";
import { MOCKUP_MARK } from "./mockup.mjs";   // 2.143.0 화면 시안
import { outputWriter } from "./gh-output.mjs";
import { isTestPath } from "./test-files.mjs";
import { fullTestsInCi, usesRelated, RELATED_CMD, splitsPytest, pytestRule } from "./ci-shape.mjs";   // 2.192.0
import { HUNK_RE } from "./diff-shape.mjs";

export const CASES_FILE = ".orch/CASES.md";
/** 표에 꼭 따져 볼 묶음(모든 코드 공통, core.CASE_GROUPS). 2.105.0 CASE_TABLE_CASES에 겹침·되풀이·경계를 더했다(#668·#670·#686). */
export const CASE_PROMPTS = CASES_FIRST_CASES;
export const GROUP_LABELS = CASE_GROUPS.map(([l]) => l);
/** 첫 칸 앞머리 [묶음] → 묶음 이름(없으면 null). */
export const groupOf = (kase) => {
  const m = /^\s*\[([^\]]+)\]/.exec(String(kase ?? ""));
  return m && GROUP_LABELS.includes(m[1].trim()) ? m[1].trim() : null;
};

const CODE_EXT = /\.(m?[jt]sx?|cjs|py|sql|go|rs|sh|rb|java|kt|swift|php|cs)$/i;
/** 경우 표가 필요한 '코드' 파일: 코드 확장자이고 문서·테스트·글 데이터가 아님(.orch 제외). */
export const isCodeFile = (f) => {
  const s = String(f ?? "");
  return !s.startsWith(".orch/") && CODE_EXT.test(s) && !isDocLikePath(s);
};
// 2.157.0: 테스트 파일 판정은 test-files.mjs 한 규칙(부르는 곳이 예전처럼 여기서 가져갈 수 있게 다시 내보냄).
export { isTestPath };

const NA = /^(해당\s*없음|없음|n\/?a|-|—)(?=$|[\s—\-:,(])/i;
const NA_EXPECT = /^(해당\s*없음|n\/a)(?=$|[\s—\-:,(])/i;
const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());

/**
 * 마크다운 경우 표 읽기. 머리줄(첫 칸에 '경우')과 구분줄(---)을 빼고, 칸이 3개 이상인 줄을 한 경우로 본다.
 * 표가 여러 개면 '경우' 머리줄 뒤의 표만 읽는다.
 * @returns {{case: string, expect: string, test: string, na: boolean}[]}
 */
export function parseCases(text) {
  const out = [];
  let inTable = false;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("|")) { inTable = false; continue; }
    const c = cells(line);
    if (c.every((x) => /^:?-{2,}:?$/.test(x) || x === "")) continue;
    if (!inTable) {
      if (/경우|case/i.test(c[0] ?? "")) inTable = true;
      continue;
    }
    if (c.length < 3 || !c[0]) continue;
    const [kase, expect, ...rest] = c;
    const test = rest.join(" | ").trim();
    // 해당 없음은 테스트 칸으로 본다. 기대 칸의 '없음'은 '결과 없음'이라는 진짜 기대일 수 있다(#696 Codex P2) — 기대 칸은 '해당 없음'·n/a만 해당 없음.
    // 2.110.0: 첫 칸에 '[묶음] 해당 없음 — 이유'로 적은 줄도 해당 없음(시험장 #614: 이유가 첫 칸에 있어 '이유 없음'으로 잘못 걸림).
    const caseNa = NA_EXPECT.test(kase.replace(/^\s*\[[^\]]+\]\s*/, ""));
    out.push({ case: kase, expect, test, na: caseNa || NA.test(test) || NA_EXPECT.test(expect) });
  }
  return out;
}

/** 커밋 글의 면제 줄: 마지막 반영 검사(doc-sync)가 읽는 Impact 세 가지와 올리기 전 검사가 읽는 Docs-Skip. */
export const WAIVER_LINE = /^(?:(?:Docs|Arch|Screens)-Impact:\s*none\s*-\s*\S|Docs-Skip:\s*\S+\s*-\s*\S)/i;
/** SUMMARY를 max자에 맞추되 엔진이 붙인 꼬리 글(tails)은 통째로 남기고 앞쪽 AI 글만 줄인다(#696 Codex P2). */
export function fitSummary(body, tails, max = 6000) {
  const b = String(body ?? "");
  let t = (tails ?? []).filter(Boolean).join("\n\n");
  // 2.207.0: 잘릴 때는 면제 줄을 꼬리에도 남긴다 — 커밋 글에서 사라지면 마지막 반영 검사가 실패한다.
  // 엔진 꼬리 글(tails)이 먼저라, 자리가 남는 만큼만 넣는다. 들여 쓴 보기 줄은 면제가 아니므로 옮기지 않는다.
  if (b.length + (t ? t.length + 2 : 0) > max) {
    let left = max - t.length - 4;
    const keep = [...new Set(b.split("\n").map((l) => l.trimEnd()).filter((l) => WAIVER_LINE.test(l)))].filter((l) => l.length + 1 <= left && (left -= l.length + 1, true));   // 안 들어간 줄의 길이는 빼지 않는다(뒤의 짧은 줄은 들어갈 수 있음)
    t = [keep.join("\n"), t].filter(Boolean).join("\n\n");
  }
  if (!t) return b.slice(0, max);
  if (!b) return t.slice(0, max);
  const room = Math.max(0, max - t.length - 2);
  return `${b.slice(0, room)}\n\n${t}`.slice(0, max);
}

/** 테스트 칸에서 찾을 이름 후보: `…` 안 글자들, 없으면 따옴표 안, 없으면 칸 전체. 4글자 미만은 버린다. */
export function testNeedles(cell) {
  const s = String(cell ?? "");
  const pick = (re) => [...s.matchAll(re)].map((m) => m[1].trim()).filter((x) => x.length >= 4);
  const bt = pick(/`([^`]+)`/g);
  if (bt.length) return bt;
  const q = pick(/["“]([^"”]+)["”]/g);
  if (q.length) return q;
  const whole = s.replace(/\s*\(.*?\)\s*$/, "").trim();
  return whole.length >= 4 ? [whole] : [];
}

/** 테스트 파일 이름만 적은 칸(예: `flow.test.mjs`)은 이름이 아니다 — 무슨 테스트인지 모른다. */
const FILE_ONLY = /^[\w./-]+\.(test|spec)\.[cm]?[jt]sx?$|^[\w./-]*test_[\w-]*\.py$/i;

/**
 * @param {{rows: ReturnType<typeof parseCases>, changed: string[], addedTests: string, order?: {cases: number, code: number}|null, present?: boolean}} a
 *   addedTests: 이번 변경에서 테스트 파일에 더한 줄 전부(이어 붙인 글자).
 * @returns {{needed: boolean, ok: boolean, problems: string[], warnings: string[], real: number, covered: number, code: string[]}}
 */
/** 2.134.0: 글에서 '(완료 1)'·'(완료 1, 3)'·'(완료 2·4)' 표시의 번호를 뽑는다. 괄호 안에 있어야 한다(본문 속 '완료'라는 말과 헷갈리지 않게). */
export function doneTags(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(/[(（]\s*완료\s*([0-9][0-9\s,，·와및]*)[)）]/g)) {
    for (const n of m[1].match(/[0-9]+/g) ?? []) out.push(Number(n));
  }
  return out;
}

/** 2.134.0: 엔진이 prepare에서 적어 둔 이번 스텝의 완료 기준 수. 파일이 없거나 못 읽으면 0(검사 안 함 — 막지 않는다). */
export function doneWhenCount(dir = process.env.RUNNER_TEMP ?? ".") {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, "done-when.json"), "utf8"));
    return Array.isArray(v) ? v.length : 0;
  } catch { return 0; }
}

export function checkCases({ rows, changed, addedTests, existingTests = "", sticky = [], shapes = null, order = null, present = true, mode = "implement", doneWhen = 0 }) {
  const code = (changed ?? []).filter(isCodeFile);
  const res = { needed: code.length > 0, ok: true, problems: [], warnings: [], real: 0, covered: 0, existing: 0, code, present, lackingGroups: [], missingTests: [] };
  if (!res.needed) return res;
  const real = (rows ?? []).filter((r) => !r.na);
  res.real = real.length;
  if (!present) res.problems.push(`경우 표(${CASES_FILE})가 없음 — 코드 ${code.length}개를 바꿨는데 경우를 먼저 적지 않음`);
  else if (!real.length) res.problems.push(`경우 표에 진짜 경우가 0개(빈 표 또는 전부 '해당 없음') — 코드 ${code.length}개를 바꿈`);
  // 구현 회차: 아홉 묶음을 모두 따졌어야 한다(진짜 경우든 '해당 없음 — 이유'든 한 줄 이상). 수정 회차는 지적마다 경우 한 줄이면 된다.
  if (present && mode !== "fix") {
    const seen = new Set((rows ?? []).map((r) => groupOf(r.case)).filter(Boolean));
    const lacking = GROUP_LABELS.filter((g) => !seen.has(g));
    res.lackingGroups = lacking;   // 2.158.0: 다시 채우기 지시에 빠진 묶음만 그대로 준다
    if (lacking.length) res.problems.push(`따지지 않은 묶음 ${lacking.length}개: ${lacking.map((g) => `[${g}]`).join(" ")} — 묶음마다 경우 한 줄 또는 '해당 없음 — 이유'`);
    const why = (x) => /[—\-:]\s*\S.*\S/.test(String(x ?? "").replace(/^\s*\[[^\]]+\]\s*/, "").replace(/^(해당\s*없음|없음|n\/?a)/i, ""));
    const naNoWhy = (rows ?? []).filter((r) => r.na && !why(r.test) && !why(r.expect) && !why(r.case));
    if (naNoWhy.length) res.problems.push(`'해당 없음'에 이유가 없는 줄 ${naNoWhy.length}개: ${naNoWhy.slice(0, 5).map((r) => `'${r.case}'`).join(", ")}`);
  }
  // 2.111.0: 앞 값을 남기는 코드가 있으면 '값 → 다음(마지막) 응답 없음·실패' 경우를 적었어야 한다(허브 #686).
  if (present && (sticky ?? []).length) {
    const has = (rows ?? []).some((r) => !r.na && STICKY_CASE.test(`${r.case} ${r.expect}`) && STICKY_EMPTY.test(`${r.case} ${r.expect}`));
    if (!has) res.problems.push(`앞 값을 남기는 코드 ${sticky.length}곳(${sticky.slice(0, 3).map((x) => `${x.file}:${x.line} \`${x.text}\``).join(", ")})이 있는데 '값이 있다가 다음·마지막 응답이 비거나 실패하는 경우'(값→null)가 표에 없음 — [되풀이]에 그 경우와 테스트를 적을 것. 앞 값을 남기는 게 맞으면 기대 동작에 이유를 적는다`);
  }
  // 2.134.0: 완료 기준(done_when)마다 '(완료 N)'을 붙인 줄이 있어야 한다(허브 #668 재현 3차·9차 두 번 같은 기준의 테스트가 빠져 1차 FAIL).
  // 지시로만 두었더니 다시 빠졌다 — 그래서 기계로 본다. 코드로 확인할 게 없는 기준은 '해당 없음 — 이유' 줄에 붙여도 된다.
  if (present && mode !== "fix" && doneWhen > 0) {
    const tagged = new Set((rows ?? []).flatMap((r) => doneTags(`${r.case} ${r.expect} ${r.test}`)));
    const lack = Array.from({ length: doneWhen }, (_, i) => i + 1).filter((n) => !tagged.has(n));
    if (lack.length) res.problems.push(`완료 기준 ${lack.map((n) => `${n}번`).join("·")}을 지키는 줄이 표에 없음 — 그 기준을 지키는 줄의 첫 칸 끝에 '(완료 N)'을 붙이고 테스트를 적을 것(코드로 확인할 게 없으면 '해당 없음 — 이유' 줄에 붙인다)`);
  }
  // 2.114.0: 동시 실행 상태·만료 시각·중단(abort) 코드가 있으면 그 모양의 경우를 적었어야 한다(허브 #668 재현 시험장 #648).
  if (present && shapes) for (const p of shapeProblems(rows, shapes)) res.problems.push(p);
  const hay = String(addedTests ?? "");
  // 2.110.0: 이미 있는 테스트가 지키는 경우도 지킨 것으로 친다(시험장 #614: 기존 테스트를 적었다고 '모자람' → 검수 FAIL,
  // 다시 채우기가 바꾸지 않은 함수의 테스트까지 더해 '범위 밖'으로 또 FAIL). 새 코드의 경우는 새 테스트가 지키는지 검수자가 본다.
  const old = String(existingTests ?? "");
  const missing = [];
  for (const r of real) {
    const needles = testNeedles(r.test).filter((n) => !FILE_ONLY.test(n));
    if (needles.length && needles.some((n) => hay.includes(n))) res.covered++;
    else if (needles.length && needles.some((n) => old.includes(n))) { res.covered++; res.existing++; }
    else missing.push(r);
  }
  res.missingTests = missing.map((r) => ({ case: r.case, test: r.test }));   // 2.158.0: 잘리지 않은 전체 목록(지시는 fillList가 자름)
  if (missing.length) {
    res.problems.push(`테스트가 이번 변경에 없는 경우 ${missing.length}개: ${missing.slice(0, 8).map((r) => `'${r.case}'${r.test ? `(적은 테스트: ${r.test.slice(0, 60)})` : "(테스트 칸 비어 있음)"}`).join(", ")}${missing.length > 8 ? " …" : ""}`);
  }
  // 2.158.0: 위 두 목록(묶음·테스트) 말고 남은 지적 — 다시 채우기 지시에 따로 그대로 준다.
  const listed = new Set(res.problems.filter((p) => p.startsWith("따지지 않은 묶음 ") || p.startsWith("테스트가 이번 변경에 없는 경우 ")));
  res.otherProblems = res.problems.filter((p) => !listed.has(p));
  if (order && order.code >= 0 && (order.cases < 0 || order.cases > order.code)) {
    res.warnings.push(order.cases < 0 ? "경우 표를 쓰는 기록이 실행 기록에 없음(다른 방법으로 썼을 수 있음)" : "경우 표를 코드보다 나중에 씀 — 다음부터 코드 전에 먼저");
  }
  res.ok = res.problems.length === 0;
  return res;
}

/**
 * 2.111.0 앞 값을 남기는 코드 찾기(허브 #686 재현 시험장 #610: 구현 AI가 \`if (got) seen = got\`를 다시 썼고, 경우 표에는
 * '늘 null'과 '불일치 되풀이'만 있고 '불일치 뒤 마지막 응답 null'(값→null)은 없어 1차 검수에서 FAIL했다).
 * 코드 줄 목록에서 '값이 있을 때만 덮어써 앞 값을 남기는' 모양을 찾는다.
 * @param {{file: string, line: number, text: string}[]} lines
 */
export const STICKY_RES = [
  /\bif\s*\(\s*([A-Za-z_$][\w$]*)\s*(?:!==?\s*(?:null|undefined)\s*)?\)\s*\{?\s*([A-Za-z_$][\w$.]*)\s*=\s*\1\s*;?\s*\}?\s*$/,
  /\b([A-Za-z_$][\w$.]*)\s*=\s*([A-Za-z_$][\w$]*)\s*(?:\?\?|\|\|)\s*\1\s*;?\s*$/,
];
export function stickySites(lines) {
  const out = [];
  for (const l of lines ?? []) {
    const t = String(l.text ?? "").replace(/\/\/.*$/, "").trim();
    if (!t || /^\s*(\*|\/\*|#)/.test(t)) continue;
    for (const re of STICKY_RES) {
      const m = re.exec(t);
      if (m && m[1] !== m[2]) { out.push({ file: l.file, line: l.line, text: t.slice(0, 80) }); break; }
    }
  }
  return out;
}
/**
 * 2.114.0 코드 모양별로 꼭 따질 경우(허브 #668 재현 시험장 #648: 경우 표 42줄·테스트 다 있었는데 1차 검수 FAIL).
 * 놓친 것은 셋 다 '모양'에서 나오는 경우였다 —
 *  ① 같은 일을 줄 세우는 코드(running·pending·chain = chain.then …)에서 '예약됐지만 아직 시작 전'인 쓰기에 같은 값 호출이 합류하지 않음
 *  ② 만료 시각(resetsAt) 비교 코드에서 '이미 지난 시각' 경우 없음
 *  ③ 중단(AbortController·signal) 코드인데 가짜 fetch가 signal을 무시해 테스트가 중단을 증명하지 못함
 * 바꾸거나 새로 쓴 줄(+줄)에서만 찾는다 — 둘레 문맥 줄까지 보면 바꾸지 않은 코드의 경우까지 요구하게 된다(범위 밖, 2.110.0).
 */
export const SHAPE_RULES = {
  async: {
    label: "동시 실행 상태(줄 세우기·진행 중 표시)",
    re: [
      /\b([A-Za-z_$][\w$.]*)\s*=\s*\1\s*\.\s*(?:then|catch|finally)\s*\(/,
      /\b(?:chain|queue|tail)\s*=\s*[\w$.]+\s*\.\s*(?:then|catch|finally)\s*\(/,   // 2.132.0: chain = run.catch(...) 도 줄 세우기
      /\b(?:running|pending|inflight|inFlight|inProgress|busy|scheduled|queued|lastDone|current)(?:Write|Run|Job|Task|Promise|Op|Call|Sync|Save)?\s*=(?!=)/,
      /\bawait\s+(?:this\.)?(?:running|pending|inflight|inFlight|chain|queue|lastDone)(?:Write|Run|Job|Task|Promise|Op|Call|Sync|Save)?\b/,
    ],
    // [겹침]에서 네 때를 다 따진다
    states: [
      ["예약됐지만 아직 시작 전", /(예약|시작\s*전|시작하기\s*전|아직\s*시작|대기\s*중|큐에|queued|scheduled|not\s*started)/i],
      ["진행 중", /(진행\s*중|실행\s*중|도는\s*중|쓰는\s*중|하는\s*중|in.?flight|running)/i],
      ["성공한 뒤", /(성공|끝난\s*뒤|완료|done|resolved)/i],
      ["실패한 뒤", /(실패|예외|오류|거부|reject|throw|던지)/i],
    ],
    group: "겹침",
    // 2.118.0: 네 때를 한 줄씩 적어도 1차 FAIL(시험장 #679, 허브 #668 재현 3차) — 리뷰가 찾은 건 세 호출 조합
    // (A 성공 → 다른 값 B 진행 → A 다시 = 앞 성공 표시가 남아 A를 바로 '재사용'으로 끝냄, 복구 쓰기에 합류 안 함).
    // 한 줄씩 적는 표로는 조합이 끝이 없으니, 모든 순서를 도는 테스트 한 개를 요구한다.
    combos: [/(모든|전부|가능한|모두)[^|]{0,12}(순서|조합|끼어들기|경우의\s*수)|세\s*(번|개)\s*(의\s*)?(호출|쓰기|요청)|순열|permut|exhaustive/i],
  },
  expiry: {
    label: "시각 비교(만료·기한·더 새 값)",
    re: [
      /\b\w*(?:reset|expir|until|deadline|ttl|validUntil|notAfter|[a-z]At\b|Date\.parse|Date\.now|getTime)\w*\b[^;]*\s[<>]=?\s|\s[<>]=?\s[^;]*\b\w*(?:reset|expir|until|deadline|ttl|validUntil|notAfter|[a-z]At\b|Date\.parse|Date\.now|getTime)/,
    ],
    need: [/(만료|지난|지남|지났|이미\s*지|과거|expired|past)/i],
    hint: "'이미 지난 시각'(만료된 값, 예: 초기화 시각이 지났는데 확인 시각은 더 새 것)과 '딱 그 시각'을 [경계]에 적고 테스트",
  },
  // 2.116.0 재발 방지: 허브 #670 재현(시험장 #648 Step 2) 1차 FAIL — "기다림이 끝난 뒤 다음 일(저장·호출)을 하기 전" 틈에
  // 새 쓰기가 끼어드는 경우를 표가 안 따짐. 2.114.0 모양(줄 세우기·진행 중 표시)에는 안 걸리는 코드였다.
  gap: {
    label: "다 끝나기를 기다린 뒤 이어서 하는 일(대기 뒤 틈)",
    re: [
      // await waitIdle() / awaitWeekMemoIdle() / q.drain() / whenSettled() / flush() 처럼 '다 끝나기를' 기다리는 호출
      /\bawait\s+(?![\w$.]*allSettled)[\w$.]*?(?:[Ii]dle|[Dd]rain|[Ss]ettle|[Qq]uiet|[Ff]lush|[Ww]aitFor|[Ww]aitUntil|[Ww]hen[A-Z]|[Aa]llDone)\w*\s*\(/,
      // const c = chain; … if (c === chain) — 사슬을 찍어 두고 기다린 뒤 바뀌었는지 보는 모양
      /\b(?:const|let|var)\s+[\w$]+\s*=\s*(?:this\.)?(?:chain|queue|tail|running|pending|inflight|inFlight|current|lastDone)(?:Write|Run|Job|Task|Promise|Op|Call|Sync|Save|Chain|Queue)?\s*;?\s*$/,
      /\b[\w$]+\s*[!=]==?\s*(?:this\.)?(?:chain|queue|tail)\b/,
    ],
    need: [/(?:(?:기다림|기다린|대기|idle|비는|빈\s*상태|끝나|끝난|풀린)[^|]{0,30}(?:뒤|직후|후|다음)[^|]{0,40}(?:전에|전\s|전$|사이|틈))|틈|재개\s*전|(?:직후|바로\s*뒤)[^|]{0,30}(?:새|다른|또)/i],
    group: "겹침",
    hint: "'기다림이 끝난 뒤 다음 일(저장·호출)을 하기 전 사이에 새 작업이 들어오는' 경우를 [겹침]에 적고 테스트 — 다 끝났는지 한 번만 보지 말고 다음 일 직전에 다시 확인할 것(허브 #670: 메모 쓰기 대기가 끝난 뒤 cap 저장 전에 새 메모 쓰기가 끼어듦). 기다리는 함수가 마지막 확인을 하고 돌려준 뒤 부른 쪽 await가 돌아오기 전에도 한 박자가 있으니, 부른 쪽에서 다음 일 바로 앞(사이에 await 없음)에 다시 확인하고, 테스트는 앞 쓰기가 끝난 뒤 await 0·1·2번 사이에 새 쓰기를 등록해 부른 쪽 저장이 그보다 먼저 시작되지 않는지 볼 것(2.126.0, 시험장 #715 스텝 2)",
  },
  // 2.123.0 재발 방지: 시험장 #706 스텝 1(medianOf, PR #707) 1차 FAIL — 짝수 개 가운데 두 값을 (a + b) / 2로 더해 아주 큰 값이면
  // Infinity가 됨. 표 [경계]에는 '원소 1개·홀짝·음수'만 있었다. 숫자 입력을 다루는 코드면 '아주 큰·작은 값'을 따지게 한다.
  // 2.123.0 재발 방지: 시험장 #702(허브 #668 재현 4차, 엔진 2.118) 스텝 1 1차 FAIL — '모든 순서' 줄은 생겼지만 테스트가 상태 경계만 돌아
  // '취소(stale)는 됐는데 finally가 inflight에서 지우기 전'인 한 박자(await Promise.resolve() 한 번)를 안 지남 → A·B·A가 취소된 Promise에 합류.
  cancel: {
    label: "취소·낡음 표시(stale·cancel)",
    re: [/\b(?:stale|cancell?ed|superseded|obsolete|isStale|markStale)\b/, /\b(?:my)?[Gg]en(?:eration)?\s*!==?\s*\w|\w\s*!==?\s*(?:my)?[Gg]en(?:eration)?\b|\bepoch\s*!==?/],
    // 글자 값으로만 나오는 결과('stale'·'cancelled'을 돌려줌)도 센다 — 다른 규칙은 글자를 지우고 보지만 이건 결과 값이 곧 모양이다.
    rawRe: [/\breturn\b[^;]*["'`](?:stale|cancell?ed|superseded)["'`]/],
    need: [/(취소|stale|낡|버려|무효)[^|]{0,40}(정리\s*전|지우기\s*전|제거\s*전|빼기\s*전|finally|한\s*박자|마이크로|microtask|Promise\.resolve)/i],
    group: "겹침",
    hint: "'취소(낡음)로 끝났지만 진행 중 목록에서 아직 안 지워진 한 박자' 사이에 같은 호출이 오는 경우를 [겹침]에 적고, 테스트는 호출 사이에 await Promise.resolve()를 0·1·2번 넣어 그 한 박자를 지나가게 할 것 — 취소가 정해진 예약에는 합류하지 않아야 한다(시험장 #702: A·B·A가 셋 다 stale, 쓰기 0회)",
  },
  number: {
    label: "숫자 계산(아주 큰·작은 값)",
    re: [/\bNumber\.isFinite\(|(?<![\w.$])isFinite\(|\bparseFloat\(|\)\s*\/\s*2\b/],
    need: [/(아주|매우|엄청)\s*(큰|작은)|큰\s*(값|수)|최댓값|최솟값|오버플로|넘침|overflow|MAX_VALUE|MAX_SAFE|MIN_VALUE|1e30\d|Infinity|정밀도|precision/i],
    group: "경계",
    hint: "'아주 큰 값·아주 작은 값'(예: 1e308 두 개의 평균, Number.MAX_VALUE, 소수 정밀도)을 [경계]에 적고 테스트 — 두 값을 더한 뒤 나누면 넘칠 수 있으니 a / 2 + b / 2처럼 계산 순서를 바꿀 것(시험장 #706: 중앙값 평균이 Infinity)",
  },
  // 2.125.0 재발 방지: 시험장 #715(허브 #668 재현 5차, 엔진 2.124) 스텝 1 1차 FAIL 두 가지.
  // (1) '실제 쓰기 기록'(lastIssued·lastOk 같은 변수)을 두는 코드에서 실제 쓰기를 시작하기 전 실패(다시 읽기 500·토큰 없음·시간 초과)도
  //     쓰기 기록을 바꿈 — 시험장 #702(재현 4차)의 '실제로 안 썼는데 written'과 같은 뿌리라 두 번째다.
  record: {
    label: "실제 쓰기 기록(lastIssued·lastOk 같은 변수)",
    re: [/\blast(?:Issued|Written|Write|Saved|Save|Ok|OK|Sent|Committed|Success|Succeeded)\w*(?:\s*:[^=;]+)?\s*=(?!=)/],
    need: [/(실제\s*쓰기\s*전|쓰기\s*전|쓰기를?\s*시작하기?\s*전|재조회|다시\s*읽기|토큰\s*없|시간\s*초과)[^|]{0,60}(쓰기\s*기록|기록|lastIssued|lastOk|last[A-Z]\w*)[^|]{0,20}(안\s*바|바꾸지|그대로|유지|남기지|안\s*남)|(쓰기\s*기록|기록|lastIssued|lastOk)[^|]{0,20}(안\s*바|바꾸지|그대로|유지)[^|]{0,60}(쓰기\s*전|재조회|다시\s*읽기|토큰|시간\s*초과|실패)/i],
    group: "실패",
    // 2.133.0 재발 방지: 시험장 #765(허브 #668 재현 8차, 엔진 2.132 — 한 번에 하나만 쓰는 구조는 지킴) 스텝 1 Codex 1차 FAIL 두 가지가 한 뿌리:
    // '실제 쓰기'를 쓰기 함수가 시작된 때로 셈 — ① 다시 읽어 보니 같은 메모라 PATCH 없이 written → done·lastOk 성공으로 기록(다음 복구가 reused로 막힘)
    // ② A가 다시 읽기만 하는 중(PATCH 전)인데 '진행 중'이라 B(skip=same)를 써 버림. 시험장 #702(재현 4차 '실제로 안 썼는데 written')와 같은 뿌리라 두 번째다.
    need2: [/(같은\s*값|변경\s*없|달라진\s*것\s*없|안\s*씀|안\s*쓴|쓰지\s*않|생략|다시\s*읽기만|재조회만|PATCH\s*(전|없이|0회)|unchanged|no.?op)[^|]{0,80}(성공|done|written|쓰기\s*기록|기록|lastOk|lastIssued)[^|]{0,30}(아님|아니|안\s*바|바꾸지|그대로|않|으로\s*치지|로\s*안\s*침|안\s*침)/i],
    hint2: "'실제 쓰기'는 되돌릴 수 없는 바깥 호출(PATCH·POST)을 보낸 순간부터다 — 다시 읽어 보니 같은 값이라 안 쓴 것(생략)은 성공(done·written)도 쓰기 기록(lastOk 등)도 아니다(세는 법일 뿐, 같은 값 호출은 앞 작업에 붙는다 — 2.135.0). 안쪽에서 'written'·'unchanged'·'failed'를 나눠 세되 정해진 바깥 사용법(콜백이 true/false를 돌려주는 등)은 바꾸지 말고(2.136.0), 그 경우를 표에 적고 테스트할 것(시험장 #765·#702) 'unchanged'는 저장된 것이 쓸 내용 전체(시각 칸 포함)와 같을 때만이다(2.134.0).",
    // 2.135.0 재발 방지: 시험장 #800(재현 10차) — 2.133 지시('다시 읽기만 하는 중은 진행 중인 쓰기가 아님')를 '합류하지 않음'으로 읽어,
    // 앞 작업이 다시 읽는 중에 들어온 같은 값이 그 작업에 붙지 않고 생략(skipped)으로 끝남(앞 작업은 written). #765는 반대로 다시 씀.
    // 둘 다 '같은 값은 시작된 앞 작업에 붙어 그 결과를 같이 받는다'를 어긴 것이라, 그 줄을 요구한다.
    need3: [/(다시\s*읽|재조회|PATCH\s*전|쓰기\s*전|바깥\s*호출\s*전)[^|]{0,80}(같은\s*값|same|같은\s*메모)[^|]{0,120}(합류|붙|같이\s*받|같은\s*결과|결과를?\s*(같이|함께|그대로)|기다려)|(같은\s*값|same|같은\s*메모)[^|]{0,80}(다시\s*읽|재조회|PATCH\s*전|쓰기\s*전|바깥\s*호출\s*전)[^|]{0,120}(합류|붙|같이\s*받|같은\s*결과|결과를?\s*(같이|함께|그대로)|기다려)/i],
    group3: "겹침",
    hint3: "같은 값 호출은 그 값의 앞 작업이 시작됐으면 다시 읽는 중이든 쓰는 중이든 그 작업에 붙어 마지막 결과를 같이 받는다 — 다시 쓰지도(시험장 #765) 따로 생략으로 끝내지도(시험장 #800) 않는다. [겹침]에 '앞 작업이 다시 읽는 중에 같은 값 → 붙어서 같은 결과'를 적고 그 순서로 테스트할 것(2.135.0)",
    hint: "'실제 쓰기를 시작하기 전에 실패'(다시 읽기 실패·토큰 없음·시간 초과)와 '실제 쓰기가 실패'를 [실패]에 따로 적고, 앞의 것은 쓰기 기록(lastIssued·lastOk 등)을 바꾸지 않음을 테스트할 것 — 실제로 쓰지 않았으면 '썼다'·'쓰기 실패'로 기록하지 않는다(시험장 #702·#715)",
  },
  // (2) 건너뛰기(같은 값 생략·재사용) 판단을 부른 때가 아니라 앞 쓰기가 끝난 뒤에 함 — 앞 쓰기가 진행 중에 들어온 '확인 시각만 더 새 값'이 건너뛰어짐.
  decide: {
    label: "건너뛰기·재사용 판단(canSkip·reuse)",
    re: [/\bcan(?:Skip|Reuse|Join|Coalesce)\w*\s*\(|\b(?:skip|reuse)(?:Same|If|When)\w*\s*\(|\bmustWrite\b|\bshouldSkip\w*\b/],
    need: [/(부른|부를|호출한|호출할|등록한|등록할|요청한)\s*(때|시점|당시)[^|]{0,30}(상태|판단|기준|정)|(진행\s*중|쓰는\s*중)[^|]{0,40}(들어온|등록된|부른)[^|]{0,60}(건너뛰지\s*않|생략하지\s*않|재사용하지\s*않|안\s*건너뛰|새로\s*씀|순서대로)/i],
    group: "겹침",
    hint: "건너뛸지(같은 값 생략·재사용)는 부른 때의 상태로 정한다 — '앞 쓰기가 진행 중일 때 들어온 같은 값(확인 시각만 더 새 것)'을 [겹침]에 적고, 앞 쓰기가 나중에 성공했다는 이유로 건너뛰지 않음을 테스트할 것(시험장 #715: B의 확인 시각이 기록 안 됨)",
  },
  abort: {
    label: "중단(AbortController·signal)",
    re: [/\bAbortController\b|\.abort\s*\(|\bAbortSignal\b/],
    need: [/(중단|abort|취소|시간\s*초과|timeout)/i],
    hint: "중단되는 경우를 적고, 테스트의 가짜 fetch는 signal을 보고 멈추게 해 실제로 중단됐는지 확인(signal을 무시하는 가짜는 중단을 증명 못 함)",
  },
};
const STRING_LIT = /(["'`])(?:\\.|(?!\1)[^\\])*\1/g;
/** 2.132.0 손으로 줄 세운 쓰기(Promise 이어 붙이기) — scripts/write-queue-guard.test.mjs와 같은 모양. */
export const HAND_QUEUE_RE = [/\b([A-Za-z_$][\w$.]*)\s*=\s*\1\s*\.\s*(?:then|catch|finally)\s*\(/, /\b(?:chain|queue|tail)\s*=\s*[\w$.]+\s*\.\s*(?:then|catch|finally)\s*\(/];
export function shapeSites(lines) {
  const out = { async: [], expiry: [], gap: [], cancel: [], number: [], abort: [], record: [], decide: [] };
  for (const l of lines ?? []) {
    if (l && l.added === false) continue;
    // 글자(따옴표·백틱 안)는 지운다 — 지시문 안의 \`chain = chain.then\` 같은 글을 코드로 세지 않게(2.114.0 PM 검사에서 잡힘)
    const t = String(l?.text ?? "").replace(STRING_LIT, '""').replace(/\/\/.*$/, "").trim();
    if (!t || /^\s*(\*|\/\*|#)/.test(t) || /^(?:import|export\s+\{)/.test(t)) continue;
    const raw = String(l?.text ?? "").replace(/\s\/\/\s.*$/, "").trim();
    for (const [k, rule] of Object.entries(SHAPE_RULES)) {
      if (out[k].length < 20 && (rule.re.some((re) => re.test(t)) || (rule.rawRe ?? []).some((re) => re.test(raw)))) out[k].push({ file: l.file, line: l.line, text: t.slice(0, 80) });
    }
  }
  return out;
}
const at = (sites) => sites.slice(0, 2).map((x) => `${x.file}:${x.line} \`${x.text}\``).join(", ");
export function shapeProblems(rows, shapes) {
  const real = (rows ?? []).filter((r) => !r.na);
  const out = [];
  const a = shapes?.async ?? [];
  if (a.length) {
    const g = SHAPE_RULES.async;
    const inGroup = real.filter((r) => groupOf(r.case) === g.group).map((r) => `${r.case} ${r.expect}`);
    const lack = g.states.filter(([, re]) => !inGroup.some((x) => re.test(x))).map(([n]) => n);
    if (lack.length) out.push(`${g.label} 코드 ${a.length}곳(${at(a)})이 있는데 [겹침]에 '${lack.join("'·'")}' 때 같은 호출이 오는 경우가 없음 — 그 때마다 한 줄씩 경우와 테스트를 적을 것(허브 #668: 예약만 되고 시작 전인 쓰기에 합류 안 함)`);
    // 2.132.0(사람 결정 "구조 바꿔"): 손으로 줄 세운 쓰기(x = x.then·chain = run.catch)는 구멍을 하나씩 막아도 다른 순서에서 또 나왔다
    // (허브 #668 재현 1~7차 모두 1차 FAIL). 그런 줄이 새로 생기면 '한 번에 하나만 쓰는 구조'로 바꾸거나 안 바꾸는 이유를 [겹침]에 '구조:'로 적게 한다.
    const hand = a.filter((x) => HAND_QUEUE_RE.some((re) => re.test(x.text)));
    if (hand.length && !inGroup.some((x) => /구조\s*[:：]|일꾼\s*하나|한\s*번에\s*하나만?\s*(쓰|돌|실행)/.test(x))) out.push(`손으로 줄 세운 쓰기 ${hand.length}곳(${at(hand)})이 있는데 [겹침]에 '구조:' 줄이 없음 — 이런 코드는 겹치는 순서 문제가 끝없이 나온다(허브 #668 재현 1~7차). 쓰는 일꾼 하나 + 다음에 쓸 값 한 칸(허브 src/lib/orch/weekMemoSync.ts, 2.132.0)으로 바꾸고 '구조: 한 번에 하나만 씀'을, 못 바꾸면 그 이유를 '구조:' 줄로 적을 것`);
    if (!inGroup.some((x) => g.combos.some((re) => re.test(x)))) out.push(`${g.label} 코드 ${a.length}곳(${at(a)})이 있는데 [겹침]에 '모든 순서' 줄이 없음 — 호출 세 개(같은 값 A, 다른 값 B, A 다시)를 앞 호출이 시작 전·진행 중·성공·실패인 모든 순서로 돌리는 테스트 하나를 쓰고(가짜 쓰기는 끝내는 때를 테스트가 정함), 조합마다 '마지막에 부른 값이 남고 같은 값 실제 쓰기는 한 번'을 확인한 뒤 그 줄을 [겹침]에 적을 것(가짜 저장소만 쓰지 말고 실제 쓰기·다시 읽기 함수를 이어서, 호출 사이에 await Promise.resolve()를 0·1·2번 넣어 finally 정리 전 한 박자도 지나가게)(허브 #668 재현 3차: A 성공 → B 진행 → A 다시가 남은 성공 표시로 바로 끝남)`);
  }
  for (const k of ["expiry", "gap", "cancel", "number", "abort", "record", "decide"]) {
    const s = shapes?.[k] ?? [];
    if (!s.length) continue;
    // 취소·낡음·쓰기 기록·건너뛰기 판단은 동시 실행 코드(줄 세우기·대기)와 함께일 때만 — 'stale'·'lastOk' 같은 이름은 다른 뜻으로도 흔하다.
    if (["cancel", "record", "decide"].includes(k) && !(shapes?.async?.length || shapes?.gap?.length)) continue;
    const r = SHAPE_RULES[k];
    const pool = r.group ? real.filter((row) => groupOf(row.case) === r.group) : real;
    if (!pool.some((row) => r.need.some((re) => re.test(`${row.case} ${row.expect}`)))) out.push(`${r.label} 코드 ${s.length}곳(${at(s)})이 있는데 그 경우가 표에 없음 — ${r.hint}`);
    // 2.133.0: 실제 쓰기 기록이 있는 코드는 '실제로 안 쓴 것(같은 값이라 생략·다시 읽기만 함)'이 성공·쓰기 기록이 아님도 따진다(묶음 상관없이).
    if (r.need2 && !real.some((row) => r.need2.some((re) => re.test(`${row.case} ${row.expect}`)))) out.push(`${r.label} 코드 ${s.length}곳(${at(s)})이 있는데 '실제로 안 쓴 것은 성공이 아님' 경우가 표에 없음 — ${r.hint2}`);
    // 2.135.0: 같은 값은 시작된 앞 작업(다시 읽는 중 포함)에 붙는다는 줄도 따진다(시험장 #800).
    if (r.need3) {
      const pool3 = r.group3 ? real.filter((row) => groupOf(row.case) === r.group3) : real;
      if (!pool3.some((row) => r.need3.some((re) => re.test(`${row.case} ${row.expect}`)))) out.push(`${r.label} 코드 ${s.length}곳(${at(s)})이 있는데 '앞 작업이 다시 읽는 중에 같은 값 → 붙어서 같은 결과' 경우가 [${r.group3}]에 없음 — ${r.hint3}`);
    }
  }
  return out;
}
/** 2.111.0: git diff(-U40) 글에서 새 쪽 줄(바뀐 줄 + 앞뒤 문맥)만 {file, line, text}로. 엔진 구현 검사와 pm-preflight가 같이 쓴다. */
export function diffCodeLines(diff) {
  const out = [];
  let file = "", ln = 0;
  for (const l of String(diff ?? "").split("\n")) {
    if (l.startsWith("+++ ")) { file = l.replace(/^\+\+\+ (b\/)?/, ""); continue; }
    if (l.startsWith("--- ")) continue;
    const h = HUNK_RE.exec(l);
    if (h) { ln = Number(h[1]); continue; }
    if (!file || l.startsWith("-") || l.startsWith("\\")) continue;
    if (l.startsWith("+") || l.startsWith(" ")) { out.push({ file, line: ln, text: l.slice(1), added: l.startsWith("+") }); ln++; }
  }
  return out;
}
/** 표에 '값이 있다가 다음·마지막 응답이 비거나 실패' 경우가 있는지. */
export const STICKY_CASE = /(마지막|다음\s*(회차|응답|번|읽기|호출)|앞\s*(회차|값)|이전\s*값|있다가|→\s*(null|없|빈|실패|예외)|\bthen\b|\blast\b)/i;
export const STICKY_EMPTY = /(null|undefined|없|비[어었]|빈|실패|예외|던지|throw|오류|못\s*읽)/i;

/**
 * 실행 기록(claude-code-action execution file)에서 첫 경우 표 쓰기와 첫 코드 파일 고치기의 순서(도구 호출 번호, 없으면 -1).
 */
export function writeOrder(messages) {
  let i = 0, cases = -1, code = -1;
  for (const m of Array.isArray(messages) ? messages : []) {
    const content = m?.message?.content;
    if (m?.type !== "assistant" || !Array.isArray(content)) continue;
    for (const c of content) {
      if (c?.type !== "tool_use") continue;
      i++;
      const input = c.input ?? {};
      const fp = String(input.file_path ?? input.notebook_path ?? "");
      const isCases = (WRITE_TOOLS.has(c.name) && /(^|\/)\.orch\/CASES\.md$/.test(fp))
        || (c.name === "Bash" && /\.orch\/CASES\.md/.test(String(input.command ?? "")) && /(>|tee\s)/.test(String(input.command ?? "")));
      if (isCases && cases < 0) cases = i;
      const rel = fp.replace(/^.*?\/(?=(src|app|lib|scripts|pages|components|server|api|db|backend|frontend|packages)\/)/, "");
      if (WRITE_TOOLS.has(c.name) && fp && !isCases && isCodeFile(rel) && code < 0) code = i;
    }
  }
  return { cases, code };
}

/** 검사 결과를 SUMMARY에 붙일 글. */
export function summaryNote(res, rows, { mode } = {}) {
  // 2.110.0: 수정 회차에 코드 파일을 안 바꿨으면(경우 표·테스트만 고침) 그렇다고 적는다 — 시험장 #613은 이 글이 없어
  // 검수자가 '지난 ⚠️가 풀렸는지 확인할 수 없음'으로 다시 FAIL했다.
  if (!res.needed) return mode === "fix" ? "### 경우 표 검사 (엔진 자동, 2.110.0): 이번 수정은 코드 파일을 바꾸지 않음(테스트·표만) — 검사할 코드 없음" : "";
  const head = res.ok ? `### 경우 표 검사 (엔진 자동, 2.107.0): ✅ 경우 ${res.real}개 · 테스트 있음 ${res.covered}/${res.real}${res.existing ? ` (그중 기존 테스트 ${res.existing}개)` : ""}` : `### 경우 표 검사 (엔진 자동, 2.107.0): ⚠️ 모자람 — 검수자는 빠진 경우를 먼저 볼 것`;
  const lines = [head, ...res.problems.map((p) => `- ❌ ${p}`), ...res.warnings.map((w) => `- ⚠️ ${w}`)];
  const real = (rows ?? []).filter((r) => !r.na);
  if (real.length) lines.push("", "| 경우 | 기대 동작 | 지키는 테스트 |", "|---|---|---|", ...real.slice(0, 30).map((r) => `| ${r.case} | ${r.expect} | ${r.test} |`));
  return lines.join("\n");
}

/** 같은 작업 안에서 구현 AI를 한 번 더 부를 때 줄 지시. */
export const VERIFY_MISSING = "검증 명령(`npm test`·`pytest`·타입 검사 등 저장소에 있는 것)을 한 번도 돌리지 않았습니다 — 이대로 검수에 가면 '도구 규칙 위반'으로 반드시 FAIL됩니다(2.114.0, 시험장 #648).";
/** 이어 가기 지시(검증·경우 표·도구 규칙 보완)의 '전체 검증' 말. 2.192.0: 상수로 — 전체를 CI에 맡기는 저장소는 ciVerifyRule이 _CI·_REL로 바꾼다. */
export const FULL_VERIFY = "저장소의 전체 검증 명령(`npm test`, 파이썬 저장소면 `python3 -m pytest -q`)";
/** 2.192.0 [시간]: 이어 가기 지시도 전체를 다시 돌리지 않게(구현 지시 core.IMPL_TESTS_CI와 같은 판단, 전체 명령은 엔진 훅이 막음). */
export const FULL_VERIFY_CI = "타입 검사(있으면)와 이번에 바꾼 코드·테스트의 관련 테스트 파일을 이름으로 돌리는 검증 명령(예 `python3 -m pytest -q tests/test_x.py`·`node --test tests/x.test.mjs` — 이 저장소는 전체 테스트를 CI가 나눠 돌리고 엔진이 전체 명령을 막는다)";
/** 2.258.1: 관련 테스트 도구판(ORCH_RELATED_TESTS 켬). */
export const FULL_VERIFY_REL = "`" + RELATED_CMD + "`(이번에 바꾼 파일의 관련 테스트·타입 검사) 또는 관련 테스트 파일을 이름으로 돌리는 검증 명령(예 `python3 -m pytest -q tests/test_x.py`·`node --test tests/x.test.mjs` — 전체 테스트는 CI가 돌리고 엔진이 전체 명령을 막는다)";
/** 경우 표만 모자랄 때(검증은 이미 돌림) 돌릴 테스트. */
export const FILL_TESTS = "새로 쓰거나 고친 테스트 파일만 돌려(코드를 고쳤으면 그 코드의 테스트 파일도 함께, 전체 테스트는 PR의 CI가 다시 돌린다)";
/** 2.227.0: 테스트를 돌리라고 시키는 이 파일의 엔진 문장(core.PYTEST_TEXTS와 같은 뜻). */
export const PYTEST_TEXTS = [FULL_VERIFY, FULL_VERIFY_CI, FULL_VERIFY_REL, FILL_TESTS];
/** 2.192.0: fullInCi면 이어 가기 지시의 '전체 검증' 말을 CI용으로. 아니면 그대로. */
export function ciVerifyRule(prompt, { fullInCi = false, related = false } = {}) {
  const p = String(prompt ?? "");
  return fullInCi ? p.split(FULL_VERIFY).join(related ? FULL_VERIFY_REL : FULL_VERIFY_CI) : p;
}

/** 2.114.0: 표는 맞는데 검증 명령만 안 돌렸을 때 이어 갈 짧은 지시. */
export function verifyPrompt({ mode } = {}) {
  return [
    "# 검증 돌리기 (엔진 2.114.0 — 검수에 넘기기 전)",
    "",
    `방금 끝낸 ${mode === "fix" ? "수정" : "구현"}에서 ${VERIFY_MISSING}`,
    "",
    "할 일:",
    `1. ${FULL_VERIFY}을 **앞에서(백그라운드 아님) 끝까지 한 번** 돌린다(Bash timeout 600000).`,
    "2. 실패하면 원인을 고치고 다시 돌려 통과시킨다. 이 스텝 범위 밖 파일은 건드리지 않는다.",
    "3. SUMMARY.md '완료 기준 확인'에 실행한 명령과 실제 출력 숫자(통과·실패 개수)를 적는다.",
  ].join("\n");
}
/**
 * 2.158.0 경우 표 채우기를 '빠진 것만'으로 좁힘. 계기(속도 조사 12-22): 이 단계가 30번 47분(퀀트 실행의 32%), 중간값 0.6분인데
 * 고치기 회차 셋이 6.0·8.2·9.9분(퀀트 #627 스텝 4 수정은 그 작업 22분의 절반) — 지시가 '아홉 묶음을 모두 따지고 테스트를 돌려라'라
 * 이미 있는 표·코드를 다시 훑고 전체 테스트(퀀트 pytest 5.5분, 최대 11.9분)를 또 돌렸다. 이제 case-check가 찾은 빠진 목록
 * (묶음·테스트 없는 경우·그 밖의 지적)만 그대로 주고, 검증 명령을 안 돌렸을 때만 전체 테스트를 돌리게 한다(나머지는 새로 쓴 테스트 파일만 — 전체는 PR CI).
 * 확인하는 것은 그대로다: 채운 뒤 main.mjs가 같은 checkCases로 다시 보고, 모자라면 SUMMARY ⚠️로 검수자가 본다.
 * 재발 방지: case-fill.test.mjs(목록만·자름·빈 목록·유니코드·제한값)·case-check.test.mjs.
 */
export const FILL_LIST_MAX = 20;   // 지시에 그대로 적는 항목 수(넘으면 '… 외 n개')
export const FILL_TEXT_MAX = 120;  // 항목 한 줄 글자 수(유니코드 글자 단위)
/** 글자(유니코드 코드 포인트) 단위로 자르기 — 이모지·한글이 반쪽으로 깨지지 않게. 줄바꿈·백틱 겹침은 한 칸 띄움으로. */
export function clipText(s, max = FILL_TEXT_MAX) {
  const a = Array.from(String(s ?? "").replace(/\s+/g, " ").trim());
  return a.length > max ? `${a.slice(0, Math.max(1, max - 1)).join("")}…` : a.join("");
}
/** 목록을 max개까지 '- ' 줄로, 넘으면 마지막에 '… 외 n개' 한 줄. */
export function fillList(items, max = FILL_LIST_MAX) {
  const a = (items ?? []).map((x) => `- ${clipText(x)}`);
  return a.length > max ? [...a.slice(0, max), `- … 외 ${a.length - max}개 — ${CASES_FILE}에서 같은 방식으로 모두 채운다`] : a;
}
/** case-check 결과에서 다시 채우기가 채울 목록. 표가 없거나 진짜 경우가 0이면 whole=true(표를 새로 써야 함). */
export function fillItems(res = {}) {
  const groups = (res.lackingGroups ?? []).map((g) => CASE_PROMPTS.find((p) => p.startsWith(`[${g}]`)) ?? `[${g}]`);
  const tests = (res.missingTests ?? []).map((r) => `'${clipText(r.case, 80)}' — ${r.test ? `적은 테스트: ${clipText(r.test, 60)}` : "테스트 칸 비어 있음"}`);
  const other = res.otherProblems ?? (res.lackingGroups || res.missingTests ? [] : res.problems ?? []);
  const whole = res.present === false || (res.needed !== false && res.real === 0);
  return { whole, groups, tests, other };
}
/**
 * 2.158.0: 다시 채우기 한 번에 주는 턴·시간. 검증 명령을 안 돌렸거나 도구 규칙을 어겼으면 전체 테스트를 한 번 돌려야 하므로
 * 퀀트 전체 테스트 최대 11.9분 + 여유로 15분·40턴. 표·테스트만이면 8분·30턴(지난 기록 29번 성공의 95%가 8.2분 안, 넓힌 지시 기준).
 * 예전: 60턴, 시간 제한 없음(잡 60분까지).
 */
export const FILL_BUDGET = { cases: { turns: 30, minutes: 8 }, full: { turns: 40, minutes: 15 } };
export function fillBudget({ verifyMissing = false, misses = [] } = {}) {
  return verifyMissing || (misses ?? []).length ? FILL_BUDGET.full : FILL_BUDGET.cases;
}
export function retryPrompt(res, { mode, verifyMissing = false, misses = [] } = {}) {
  const { whole, groups, tests, other } = fillItems(res);
  const code = (res.code ?? []).slice(0, 6).map((f) => clipText(f, 100));
  const step1 = whole
    ? `1. \`${CASES_FILE}\`에 표를 새로 쓴다(표가 없거나 진짜 경우가 0개): \`| 경우 | 기대 동작 | 지키는 테스트 |\`. 바꾼 코드(${code.join(", ")})에 대해 첫 칸을 묶음 이름으로 시작해 ${mode === "fix" ? "이번 수정의 지적마다 경우 한 줄 이상" : `아홉 묶음을 모두 따진다: ${CASE_PROMPTS.join(" · ")}. 묶음마다 한 줄 이상, 해당 없으면 \`해당 없음 — 이유\``}. 진짜 경우가 적어도 하나는 있어야 한다.`
    : `1. \`${CASES_FILE}\`에 위 '빠진 것'만 더하거나 고친다(\`| 경우 | 기대 동작 | 지키는 테스트 |\`, 첫 칸은 [묶음]). 바꾼 코드: ${code.join(", ")}. 표에 이미 있는 다른 줄은 그대로 둔다.`;
  return [
    "# 경우 표 채우기 (엔진 2.158.0 — 검수에 넘기기 전, 빠진 것만)",
    "",
    `방금 끝낸 ${mode === "fix" ? "수정" : "구현"}을 엔진이 기계로 확인했더니 경우 표에 아래 것이 빠졌습니다. 이 목록만 채우세요.`,
    "저장소 전체를 다시 읽거나 이미 쓴 코드를 다시 쓰지 않습니다(필요한 것은 이 대화에 이미 있음). 목록에 없는 파일은 건드리지 않습니다.",
    ...(verifyMissing ? ["", `- ${VERIFY_MISSING} 아래 5번에서 꼭 돌린다.`] : []),
    ...(misses.length ? ["", "도구 규칙도 어겼습니다(2.122.0) — 그 스킬의 SKILL.md를 읽고 바꾼 파일에 적용한다:", ...fillList(misses)] : []),
    "",
    "## 빠진 것",
    ...(groups.length ? ["", `따지지 않은 묶음 ${groups.length}개 — 묶음마다 한 줄: 진짜 경우 또는 \`해당 없음 — 이유\``, ...fillList(groups)] : []),
    ...(tests.length ? ["", `테스트가 이번 변경에 없는 경우 ${tests.length}개`, ...fillList(tests)] : []),
    ...(other.length ? ["", "그 밖의 지적", ...fillList(other)] : []),
    ...(whole && !groups.length && !tests.length && !other.length ? ["", "- 경우 표 전체"] : []),
    "",
    "할 일:",
    step1,
    "2. '지키는 테스트' 칸에는 테스트 파일 안에 실제로 있는 테스트 이름(test(\"…\")·it(\"…\")·def test_… 의 글자)을 백틱으로 적는다. 파일 이름만 적으면 안 된다. 먼저 grep으로 그 이름의 테스트가 이미 있는지 찾는다 — 있으면 표의 이름만 맞춘다.",
    "3. 그 경우를 지키는 테스트가 정말 없을 때만 새로 쓴다. 그 테스트가 지키는 코드 한 곳을 일부러 틀리게 바꿔 실패하는지 확인하고 되돌린다. 테스트가 실패하면 그때만 코드를 고친다(경우가 버그를 찾은 것).",
    "4. 이번 스텝에서 바꾸거나 새로 만든 함수·동작의 경우만 적는다. 바꾸지 않은 함수의 경우를 표에 넣거나 그 테스트를 새로 더하지 않는다(범위 밖이라 검수에서 FAIL). 이미 있는 테스트가 지키는 경우는 그 테스트 이름을 적으면 된다.",
    `5. ${verifyMissing ? `${FULL_VERIFY}을 앞에서(백그라운드 아님) 끝까지 한 번 돌려(Bash timeout 600000)` : FILL_TESTS} 통과를 확인하고 SUMMARY.md 끝에 '경우 표 보완: 새 테스트 n개'를 한 줄 더한다.`,
  ].join("\n");
}

/**
 * 2.113.0: 경우 표 채우기를 새 대화가 아니라 방금 끝난 구현 대화를 이어서 한다(--resume <세션>).
 * 새 대화는 저장소·지시를 처음부터 다시 읽느라 시험장 #612에서 6분(18:15:34–18:21:35) 들었다. 같은 잡·같은 작업 폴더라 대화 파일이 남아 있다.
 * 실행 기록(stream-json)의 첫 system init 줄의 session_id. UUID 모양이 아니면 '' (명령줄에 넣으므로 다른 글자는 받지 않음).
 */
export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function sessionIdOf(transcript) {
  const a = Array.isArray(transcript) ? transcript : [];
  const init = a.find((e) => e && e.type === "system" && e.subtype === "init" && typeof e.session_id === "string")
    ?? a.find((e) => e && typeof e.session_id === "string");
  const id = String(init?.session_id ?? "").trim();
  return SESSION_ID_RE.test(id) ? id : "";
}
export const resumeArgs = (transcript) => { const id = sessionIdOf(transcript); return id ? `--resume ${id}` : ""; };

/** 첫 실행 기록 뒤에 두 번째를 붙인다. 두 번째가 첫 기록을 이미 담고 있으면(같은 파일을 이어 쓴 경우) 두 번째만. */
export function joinTranscripts(first, second) {
  const a = Array.isArray(first) ? first : [], b = Array.isArray(second) ? second : [];
  if (!b.length) return a;
  if (a.length && b.length >= a.length && JSON.stringify(b.slice(0, a.length)) === JSON.stringify(a)) return b;
  return [...a, ...b];
}

function git(...args) {
  try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 }).trim(); } catch { return ""; }
}

/**
 * 2.143.0: 경우 표가 보지 않는 경로 — 엔진 작업 파일(.orch/)과 가져다 쓰는 도구(.claude/ 스킬·에이전트, 구현 AI는 못 고침).
 * 시험장에 공통 도구를 넣는 PM PR이 impeccable 스크립트(1만 줄)를 '이 PR 코드'로 읽어 경우 표 ❌ 7개가 나왔다.
 */
export const notOwnCode = (f) => /^\.(orch|claude)\//.test(String(f ?? ""));

/** 지금 작업 폴더(커밋 안 한 것 포함)에서 startSha 대비 바뀐 파일과 테스트 파일 추가 줄. */
export function collect(startSha) {
  const changed = [...new Set([
    ...git("diff", "--name-only", "--no-renames", startSha).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean).filter((f) => !notOwnCode(f)))];
  const tests = changed.filter(isTestPath);
  let added = tests.length ? git("diff", "--no-renames", "-U0", startSha, "--", ...tests).split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1)).join("\n") : "";
  for (const t of tests) {   // 새 파일(추적 안 함)은 diff에 안 나온다 → 통째로
    if (!git("ls-files", "--", t)) { try { added += "\n" + fs.readFileSync(t, "utf8"); } catch { /* 없음 */ } }
  }
  // 2.110.0: 저장소의 다른 테스트 파일 전체(이미 있는 테스트 이름 찾기용, 최대 4MB).
  let existing = "";
  for (const t of git("ls-files").split("\n").filter(isTestPath)) {
    if (existing.length > 4 << 20) break;
    try { existing += "\n" + fs.readFileSync(t, "utf8"); } catch { /* 없음 */ }
  }
  // 2.111.0: 바꾼 코드 파일의 바뀐 곳 앞뒤 40줄(앞 값을 남기는 코드 찾기용). 새 파일(추적 안 함)은 통째로.
  const code = changed.filter(isCodeFile);
  const codeLines = [];
  if (code.length) {
    codeLines.push(...diffCodeLines(git("diff", "--no-renames", "-U40", startSha, "--", ...code)));
    for (const f of code) {
      if (git("ls-files", "--", f)) continue;
      try { fs.readFileSync(f, "utf8").split("\n").forEach((text, i) => codeLines.push({ file: f, line: i + 1, text })); } catch { /* 없음 */ }
    }
  }
  return { changed, added, existing, codeLines };
}

export function runCheck({ startSha, execFile, mode = "implement" } = {}) {
  let text = "", present = false;
  try { text = fs.readFileSync(CASES_FILE, "utf8"); present = true; } catch { /* 없음 */ }
  const rows = parseCases(text);
  const { changed, added, existing, codeLines } = collect(startSha);
  let order = null;
  try { if (execFile && fs.existsSync(execFile)) order = writeOrder(JSON.parse(fs.readFileSync(execFile, "utf8"))); } catch { order = null; }
  return { rows, res: checkCases({ rows, changed, addedTests: added, existingTests: existing, sticky: mode === "fix" ? [] : stickySites(codeLines), shapes: mode === "fix" ? null : shapeSites(codeLines), order, present, mode, doneWhen: mode === "fix" ? 0 : doneWhenCount() }) };
}

/** 2.114.0: 실행 기록이 있고 파일을 바꿨는데 검증 명령이 0번이면 true. 기록이 없거나 못 읽으면 false(기록 없다고 막지 않음 — tool-rules.mjs와 같은 기준). */
export function noVerifyIn(transcript, changedCount) {
  if (!changedCount) return false;
  const s = summarizeTools(transcript);
  if (!s || !Object.keys(s.counts ?? {}).length) return false;
  return !(s.verify ?? []).length;
}
function noVerify(execFile, changedCount) {
  try { return noVerifyIn(JSON.parse(fs.readFileSync(execFile, "utf8")), changedCount); } catch { return false; }
}

/**
 * 2.122.0: 검증 말고 다른 도구 규칙(화면 파일인데 impeccable 안 씀·담당 스킬 안 씀·결과를 안 기다리고 넘김)도 검수 전에 고치게 한다.
 * 이대로 검수에 가면 '도구 규칙 위반'으로 1차 FAIL이 확정이다(개인 대시보드 #220: 화면 훅을 바꾸고 impeccable을 안 읽어 FAIL).
 * 검증 명령 규칙은 noVerifyIn이 따로 본다. 기록이 없거나 못 읽으면 [](기록 없다고 막지 않음).
 */
export function ruleMissesIn({ transcript, files, impact = {}, installed = [] } = {}) {
  const summary = summarizeTools(Array.isArray(transcript) ? transcript : []);
  if (!summary || !Object.keys(summary.counts ?? {}).length) return [];
  return toolRuleViolations({ summary, files, uiPaths: impact?.uiPaths ?? [], skillPaths: impact?.skillPaths ?? {}, installed })
    .filter((v) => !v.startsWith("검증 명령"));
}
function ruleMisses(execFile, startSha, files) {
  try {
    const transcript = JSON.parse(fs.readFileSync(execFile, "utf8"));
    const show = (spec) => { try { return execFileSync("git", ["show", spec], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return ""; } };
    let impact = {};
    try { impact = JSON.parse(show(`${startSha}:docs/impact-map.json`) || "{}"); } catch { impact = {}; }
    let installed = [];
    try { installed = execFileSync("git", ["ls-tree", "--name-only", `${startSha}:.claude/skills`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean); } catch { installed = []; }
    return ruleMissesIn({ transcript, files, impact, installed });
  } catch { return []; }
}
/**
 * 2.142.0: 이번 구현이 새로 쓴 화면·문서 줄의 금지 표현(wording.mjs 목록). 커밋 전이라 추적 중 파일은 git diff, 새 파일은 통째로 본다.
 * 못 읽으면 [](막지 않음 — 검수 지시에도 같은 규칙이 있다).
 */
export function wordingMisses(startSha, changed = []) {
  try {
    const show = (spec) => { try { return execFileSync("git", ["show", spec], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return ""; } };
    let impact = {};
    try { impact = JSON.parse(show(`${startSha}:docs/impact-map.json`) || "{}"); } catch { impact = {}; }
    const added = addedLinesByFile(git("diff", "--no-renames", "-U0", startSha));
    for (const f of changed) {
      if (added[f] || git("ls-files", "--", f)) continue;
      try { added[f] = fs.readFileSync(f, "utf8").split("\n"); } catch { /* 없음 */ }
    }
    return wordingMessages(wordingHits(added, impact?.uiPaths ?? []));
  } catch { return []; }
}

export const DOC_MISS = "문서 맞춤";
/**
 * 2.206.0: 이대로면 마지막 반영 검사(doc-sync)가 실패할 빠진 문서. 남은 스텝 경로(main.mjs prepare가 남김)를 모르거나 못 읽으면 [](예전처럼 마지막 PR에서 봄).
 */
export function docMisses(startSha, mine = [], dir = process.env.RUNNER_TEMP ?? ".") {
  try {
    const later = JSON.parse(fs.readFileSync(path.join(dir, LATER_PATHS_FILE), "utf8"));
    const rules = JSON.parse(git("show", `${startSha}:docs/impact-map.json`)).rules;
    const base = git("merge-base", "origin/main", startSha);
    if (!base) return [];
    // 기준과 지금 작업 폴더의 실제 차이. doc-sync가 마지막에 보는 것과 같게: 앞 스텝이 만들었다 지운 파일이나 고쳤다 되돌린 문서는 없다. git이 아직 모르는 새 파일은 mine에서 더한다
    const inBase = (f) => { try { execFileSync("git", ["cat-file", "-e", `${base}:${f}`], { stdio: "ignore" }); return true; } catch { return false; } };
    const names = (...a) => git("diff", "--name-only", "--no-renames", ...a, base).split("\n").filter(Boolean);
    // 앞 스텝이 지운 파일을 똑같이 되살리면 git은 아직 추적하지 않아 '지움'으로 센다
    const back = new Set(names("--diff-filter=D").filter((f) => fs.existsSync(f) && git("hash-object", "--", f) === git("rev-parse", `${base}:${f}`)));
    const changed = [...new Set([...names().filter((f) => !back.has(f)), ...mine.filter((f) => fs.existsSync(f) && !inBase(f))])];
    // 앞 스텝 커밋의 면제 줄과, 이번에 바꾼 것은 곧 커밋 글이 될 SUMMARY의 면제 줄
    const commits = git("rev-list", "--no-merges", `${base}..${startSha}`).split("\n").filter(Boolean)
      .map((h) => ({ msg: git("log", "-1", "--format=%B", h), files: git("show", "--name-only", "--format=", h).split("\n").filter(Boolean) }));
    let summary = "";
    try { summary = fs.readFileSync(".orch/SUMMARY.md", "utf8"); } catch { /* 아직 없음 */ }
    commits.push({ msg: summary, files: mine });
    return [...recordMisses({ changed, mine, later, base }), ...docsLeft({ changed, mine, rules, later, commits }).map((v) => `${DOC_MISS}: ${v.hit.slice(0, 5).join(", ")} 변경 → ${v.must.join(" / ")} ${v.arch || v.must.length < 2 ? "꼭" : "중 하나는 꼭"} 같이 고쳐야 함${v.also?.length ? `. ${v.also.join(" / ")}도 내용이 달라졌으면 함께` : ""}(${v.why})`)];
  } catch { return []; }
}
/**
 * 2.207.0: 이번 스텝이 쓴 변경 기록(docs/changes/<번호>.json)의 잘못. 형식·번호는 바로, 'docs에 적은 문서가 이번 변경에 없음'은 남은 스텝이 없을 때만 본다
 * (남은 스텝이 그 문서를 고칠 수 있음). 마지막 스텝은 앞 스텝이 쓴 기록도 본다. 전에는 이것이 마지막 PR에서야 드러났다(허브 #905, 12-23).
 */
function recordMisses({ changed, mine, later, base }) {
  if (!Array.isArray(later)) return [];
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
  const at = (f) => { try { return execFileSync("git", ["show", `${base}:${f}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; } };
  return changeErrors({ changed, head: read, base: at, whole: !later.length }).errors.filter((e) => !later.length || mine.some((f) => e.startsWith(`${f}:`))).map((e) => `${DOC_MISS}: ${e}`);
}
const RECORD_FIX = (misses) => (misses.some((m) => m.startsWith(`${DOC_MISS}: ${CHANGES_DIR}/`) && /^[^→]*?: [^→]*?: /.test(m)) ? ` \`${CHANGES_DIR}/\` 줄은 변경 기록의 잘못이다: 지운 기록은 되살리고, 파일 이름을 <x.y.z>.json으로 바꾸거나, 적힌 칸을 고치거나, 적은 문서를 실제로 고치거나, 고치지 않은 문서를 'docs' 목록에서 뺀다(면제 줄은 소용없음).` : "");
const DOC_WAIVER = "내용이 정말 달라지지 않아 고칠 것이 없으면(주석만 바꿈 등) 문서를 억지로 늘리지 말고 SUMMARY.md 앞쪽(첫 문단 바로 아래)에 `Docs-Impact: none - 이유`(구조 그림이면 `Arch-Impact: none - 이유`)를 한 줄 적는다.";
/** 다른 보완 지시(경우 표·검증·도구 규칙) 뒤에 붙이는 빠진 문서. */
export const docsAlso = (misses) => ["", "", "## 같이 고칠 문서도 빠졌습니다", "", ...misses.map((m) => `- ${m}`), "", `위 지시에 다른 파일을 건드리지 말라고 적혀 있어도 여기 적힌 문서는 고친다. 이번에 바꾼 내용이 들어갈 자리를 찾아 사실만 짧게 적는다. ${DOC_WAIVER}${RECORD_FIX(misses)}`].join("\n");
/** 빠진 문서만 고치면 될 때의 이어 갈 지시. */
export const docsPrompt = (misses) => [
  "# 빠진 문서 채우기 (엔진 2.206.0 — 검수에 넘기기 전)",
  "",
  "방금 끝낸 일을 엔진이 확인했더니 코드와 같이 고쳐야 할 문서가 빠졌습니다. 남은 스텝도 맡지 않아, 이대로면 마지막 반영 검사가 실패합니다.",
  "",
  ...misses.map((m) => `- ${m}`),
  "",
  "할 일:",
  "1. 적힌 문서에서 이번에 바꾼 내용이 들어갈 자리를 찾아 사실만 짧게 고친다(스텝 범위에 없는 문서여도 이 문서는 고친다). 코드는 건드리지 않는다.",
  `2. ${DOC_WAIVER}${RECORD_FIX(misses)}`,
  "3. 그 문서를 읽는 테스트가 있으면 그 파일만 돌린다. 전체 테스트는 다시 돌리지 않는다.",
  "4. SUMMARY.md 끝에 '문서 보완: 고친 문서'를 한 줄 더한다.",
].join("\n");

/** 2.122.0: 표는 맞는데 도구 규칙만 어겼을 때(검증 안 돌림 포함) 이어 갈 지시. */
export function rulesPrompt({ mode, verifyMissing = false, misses = [] } = {}) {
  if (!misses.length) return verifyPrompt({ mode });
  return [
    "# 도구 규칙 지키기 (엔진 2.122.0 — 검수에 넘기기 전)",
    "",
    `방금 끝낸 ${mode === "fix" ? "수정" : "구현"}을 엔진이 확인했더니 아래 규칙을 어겼습니다. 이대로 검수에 가면 '도구 규칙 위반'으로 반드시 FAIL됩니다. 검수 전에 이것만 고치세요.`,
    "",
    ...misses.map((m) => `- ${m}`),
    ...(verifyMissing ? [`- ${VERIFY_MISSING}`] : []),
    "",
    "할 일:",
    "1. 위에 적힌 스킬의 SKILL.md를 읽고, 이번에 바꾼 그 파일들에 그 지침을 실제로 적용한다(필요하면 고친다). '문구 규칙 위반' 줄은 적힌 바꿀 말(원래 용어)로 고친다. 이 스텝 범위 밖 파일은 건드리지 않는다('문서 맞춤' 줄에 적힌 문서는 고친다).",
    `2. ${FULL_VERIFY}을 앞에서(백그라운드 아님) 끝까지 한 번 돌려 통과를 확인한다(Bash timeout 600000).`,
    "3. SUMMARY.md 끝에 '도구 규칙 보완: 읽은 스킬·고친 것'을 한 줄 더한다.",
  ].join("\n");
}

/**
 * 2.158.0: 다시 채우기가 턴·시간 제한에 걸려 멈췄는지. 걸렸으면 '이어가기 실패 → 새 대화' 갈래를 돌리지 않는다 —
 * 그 갈래는 대화 파일이 없어 이어가기가 곧바로 실패한 경우용인데, 제한에 걸린 것도 같은 '실패'로 보여 같은 일을 새 대화로 또 했다.
 * transcript: 이번 채우기의 실행 기록(fresh=false면 이 단계가 새로 쓰지 않은 앞 기록 → 마지막 결과를 보지 않음).
 */
export function fillCapped({ startMs, nowMs, minutes, transcript = [], fresh = true } = {}) {
  const limit = Number(minutes) * 60_000;
  if (Number.isFinite(startMs) && Number.isFinite(nowMs) && limit > 0 && nowMs - startMs >= limit - 20_000) return "time";
  if (!fresh || !Array.isArray(transcript)) return "";
  const last = [...transcript].reverse().find((e) => e && e.type === "result");
  return last?.subtype === "error_max_turns" ? "turns" : "";
}
export const FILL_START_FILE = "cases-fill-start";

const setOutput = outputWriter("");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const cmd = process.argv[2];
  if (cmd === "check") {
    const startSha = process.env.START_SHA;
    const mode = process.env.MODE;
    if (!startSha || mode === "merge" || fs.existsSync(path.join(process.env.RUNNER_TEMP ?? ".", "merge-main")) || fs.existsSync(".orch/BLOCKED.md")) {
      setOutput("retry", "false");
      process.exit(0);
    }
    const { res } = runCheck({ startSha, mode, execFile: path.join(process.env.RUNNER_TEMP ?? ".", "claude-execution-output.json") });
    console.log(res.needed ? (res.ok ? `경우 표 ✅ ${res.covered}/${res.real}` : `경우 표 모자람: ${res.problems.join(" / ")}`) : "코드 변경 없음 — 경우 표 필요 없음");
    for (const w of res.warnings) console.log(`경고: ${w}`);
    // 2.143.0 화면 시안: 경우 표를 요구하지 않는다(새 테스트도 안 만듦). 아래 검증 명령·도구 규칙·금지 문구는 그대로 본다.
    const mockup = fs.existsSync(path.join(process.env.RUNNER_TEMP ?? ".", MOCKUP_MARK));
    if (mockup) console.log("화면 시안 — 경우 표 검사 건너뜀");
    let retry = !mockup && res.needed && !res.ok;
    // 2.113.0 시험장 전용: forceCaseRetry 스위치면 표가 맞아도 한 번 채우기 단계를 돌려 '이어서 채우기' 경로를 실제로 시험한다.
    if (!retry && !mockup && res.needed && mode !== "fix" && readTestSwitches(process.env)?.forceCaseRetry) {
      retry = true;
      res.problems = ["시험장 시험(forceCaseRetry): 표를 한 번 더 훑어 빠진 경우만 더하세요. 다 맞으면 아무것도 바꾸지 말고 끝내세요."];
      res.otherProblems = res.problems;   // 2.158.0: 지시의 '그 밖의 지적'으로 들어감
      console.log("시험장 시험 스위치: 경우 표 채우기 단계를 일부러 한 번 돌림");
    }
    // 2.114.0: 검증 명령을 한 번도 안 돌렸으면 검수 전에 이어서 돌리게 한다(안 그러면 도구 규칙 위반으로 1차 검수 FAIL 확정, 시험장 #648).
    const execPath = path.join(process.env.RUNNER_TEMP ?? ".", "claude-execution-output.json");
    const changedNow = collect(startSha).changed;
    const verifyMissing = noVerify(execPath, res.code.length || changedNow.length);
    if (verifyMissing) console.log("검증 명령을 한 번도 안 돌림 — 검수 전에 이어서 돌리게 함");
    // 2.122.0: 화면 파일인데 impeccable 안 씀 등 다른 도구 규칙도 검수 전에 고치게(고치기 회차 포함 — 회차마다 같은 규칙).
    const misses = [...ruleMisses(execPath, startSha, changedNow), ...wordingMisses(startSha, changedNow)];   // 2.142.0 문구 규칙
    for (const m of misses) console.log(`도구 규칙 위반 — 검수 전에 고치게 함: ${m}`);
    const docs = mockup ? [] : docMisses(startSha, changedNow);   // 2.206.0 빠진 문서
    for (const m of docs) console.log(`${m} — 검수 전에 고치게 함`);
    const docsOnly = docs.length && !retry && !verifyMissing && !misses.length;
    setOutput("retry", retry || verifyMissing || misses.length || docs.length ? "true" : "false");
    // 2.192.0: 전체 테스트를 CI에 맡기는 저장소는 이어 가기 지시도 관련 테스트만(ciVerifyRule)
    let fullInCi = false;
    const related = usesRelated(".");
    try { fullInCi = !!fullTestsInCi("."); } catch { /* 못 읽으면 예전 지시 */ }
    const split = splitsPytest(".");   // 2.227.0: pytest를 나눠 돌리는 저장소면 이어 가기 지시도 -n auto
    const also = docs.length ? docsAlso(docs) : "";
    if (retry) setOutput("prompt", pytestRule(ciVerifyRule(retryPrompt(res, { mode, verifyMissing, misses }), { fullInCi, related }), split, PYTEST_TEXTS) + also);
    else if (docsOnly) setOutput("prompt", docsPrompt(docs));
    else if (verifyMissing || misses.length) setOutput("prompt", pytestRule(ciVerifyRule(rulesPrompt({ mode, verifyMissing, misses }), { fullInCi, related }), split, PYTEST_TEXTS) + also);
    // 2.158.0: 다시 채우기 한 번의 턴·시간(워크플로가 --max-turns·timeout-minutes로 씀).
    if (retry || verifyMissing || misses.length || docs.length) {
      const b = docsOnly ? FILL_BUDGET.cases : fillBudget({ verifyMissing, misses: [...misses, ...docs] });
      setOutput("fill_turns", String(b.turns));
      setOutput("fill_minutes", String(b.minutes));
    }
  } else if (cmd === "fill-outcome") {
    // 2.158.0: 이어서 채우기가 제한(시간·턴)에 걸렸는지 → capped=true면 새 대화 갈래를 건너뜀.
    const dir = process.env.RUNNER_TEMP ?? ".";
    const main = path.join(dir, "claude-execution-output.json");
    let startMs = NaN, transcript = [], fresh = false;
    try { startMs = Number(fs.readFileSync(path.join(dir, FILL_START_FILE), "utf8").trim()); } catch { /* 없음 */ }
    try { fresh = Number.isFinite(startMs) && fs.statSync(main).mtimeMs >= startMs; transcript = JSON.parse(fs.readFileSync(main, "utf8")); } catch { transcript = []; }
    const why = fillCapped({ startMs, nowMs: Date.now(), minutes: Number(process.env.FILL_MINUTES), transcript, fresh });
    setOutput("capped", why ? "true" : "false");
    console.log(why ? `경우 표 채우기가 ${why === "time" ? "시간" : "턴"} 제한에 걸림 — 새 대화로 다시 하지 않음(남은 모자람은 SUMMARY ⚠️로 검수자가 봄)` : "제한에 걸리지 않음");
  } else if (cmd === "save-transcript" || cmd === "join-transcript") {
    // 두 번째 Claude 실행이 실행 기록 파일을 덮어쓰므로, 첫 기록을 따로 두었다가 뒤에 이어 붙인다(토큰·주간 사용량·도구 규칙이 둘 다 셈).
    const dir = process.env.RUNNER_TEMP ?? ".";
    const main = path.join(dir, "claude-execution-output.json"), first = path.join(dir, "claude-execution-output-first.json");
    const read = (f) => { try { const a = JSON.parse(fs.readFileSync(f, "utf8")); return Array.isArray(a) ? a : []; } catch { return []; } };
    if (cmd === "save-transcript") {
      if (fs.existsSync(main)) fs.copyFileSync(main, first);
      try { fs.writeFileSync(path.join(dir, FILL_START_FILE), String(Date.now())); } catch { /* 못 쓰면 시간 제한 판단만 빠짐 */ }
      const args = resumeArgs(read(main));   // 2.113.0: 이어서 할 대화
      setOutput("resume_args", args);
      console.log(args ? `구현 대화를 이어서 경우 표를 채움 (${args})` : "대화 번호 없음 — 새 대화로 채움");
    }
    else if (fs.existsSync(first)) { fs.writeFileSync(main, JSON.stringify(joinTranscripts(read(first), read(main)))); console.log("실행 기록 둘을 이어 붙임"); }
  } else {
    console.error("usage: case-check.mjs check|save-transcript|fill-outcome|join-transcript");
    process.exit(2);
  }
}
