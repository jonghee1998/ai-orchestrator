import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OLD_NOTES, mergeNotes } from "../patchnotes";
import { AGENT_ORDER, type AgentId } from "./agents";
import { FLAG_KEYS, type FlagKey, configuredRepos } from "./model";

const ROOT = process.cwd();
const PATCH_NOTES = mergeNotes(JSON.stringify(fs.readdirSync(path.join(ROOT, "docs/changes")).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, "docs/changes", f), "utf8")))), OLD_NOTES);
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), "utf8");
const lines = (s: string): string[] => s.split("\n");

/** `start` 로 시작하는 줄부터 `endPrefix` 로 시작하는 다음 줄 전까지. 못 찾으면 null. */
function section(text: string, start: string, endPrefix: string): string | null {
  const ls = lines(text);
  const i = ls.findIndex((l) => l.startsWith(start));
  if (i < 0) return null;
  let j = ls.findIndex((l, k) => k > i && l.startsWith(endPrefix));
  if (j < 0) j = ls.length;
  return ls.slice(i, j).join("\n");
}

test("docs G: ORCH_MANUAL 운영 배포 절은 first-parent 기준·단계별 확인 안내", () => {
  const sec = section(read("docs/ORCH_MANUAL.md"), "## 운영 배포", "## ");
  assert.ok(sec, "'## 운영 배포' 절을 찾지 못함");
  assert.ok(sec.includes("--first-parent"));
  for (const bad of ["머지된 수입니다", "머지 대기", "업데이트(머지)", "마지막으로 배포한 커밋"]) {
    assert.ok(!sec.includes(bad), `운영 배포 절에 '${bad}' 가 남아 있음`);
  }
  const one = (prefix: string): string => {
    const hit = lines(sec).filter((l) => l.startsWith(prefix));
    assert.equal(hit.length, 1, `'${prefix}' 로 시작하는 줄이 정확히 1개가 아님`);
    return hit[0];
  };
  const base = one("- 기준점:");
  for (const k of ["prod-deployed", "--first-parent"]) assert.ok(base.includes(k), `기준점 줄에 ${k} 없음`);
  const card = one("- 프로젝트 카드 머리의 배포 문구");
  for (const k of [
    "404", "대기가 0", "배포 완료", "배포 대기 ?",
    "`prod-deployed...main`", "404 또는 기준점 뒤 대기가 0이면 '배포 완료'", "404 이외", "기본 브랜치", "main 브랜치가 없",
    "404로 답할 때", "`total_commits`", "250개 이상", "배포 대기 250", "Deployments", "Actions",
  ]) assert.ok(card.includes(k), `카드 문구 줄에 ${k} 없음`);
  for (const phrase of [
    "404 이외의 오류(403·500 등)나 읽기 실패는 '배포 대기 ?'",
    "`total_commits`가 받은 커밋 수와 다르면(250개에서 잘린 경우 포함) '배포 대기 ?'",
    "`total_commits` 없이 커밋이 250개 이상 오면 '배포 대기 ?'",
    "한 줄로 이어진(단일 체인) 커밋 250개가 `total_commits` 250과 함께 모두 오면 '배포 대기 250'",
  ]) assert.ok(card.includes(phrase), `카드 문구 줄에 '${phrase}' 없음`);
  assert.ok(!card.includes("250개 초과"), "카드 문구 줄에 옛 문구 '250개 초과' 가 남아 있음");
  const req = one("- 배포 요청 확인:");
  for (const k of ["Actions", "`deploy`", "Trigger Vercel deploy hook"]) assert.ok(req.includes(k), `배포 요청 확인 줄에 ${k} 없음`);
  assert.ok(!req.includes("prod-deployed"), "배포 요청 확인 줄에 태그 이야기가 있음");
  const tag = one("- 기준 갱신 확인:");
  for (const k of ["Remember deployed commit", "prod-deployed"]) assert.ok(tag.includes(k), `기준 갱신 확인 줄에 ${k} 없음`);
  const build = one("- 빌드 확인:");
  for (const k of ["Vercel", "Deployments"]) assert.ok(build.includes(k), `빌드 확인 줄에 ${k} 없음`);
});

test("docs H [2.196.0]: 엔진 버전·최근 반영 내용은 공용 문서에 적지 않고 docs/changes를 가리킴(동시 PR이 같은 줄에서 부딪힘)", () => {
  const sec = section(read("docs/PM_HANDOFF.md"), "## 현재 상태", "## ");
  assert.ok(sec, "'## 현재 상태' 절을 찾지 못함");
  assert.ok(sec.includes("docs/changes/<번호>.json"), "현재 상태에 docs/changes 안내 없음");
  assert.deepEqual(lines(sec).filter((l) => /^\s*- (?:상황판|엔진) (?:v)?\d+\.\d+\.\d+/.test(l)), [], "버전별 기록은 docs/changes/<번호>.json에");
  for (const f of ["docs/PM_HANDOFF.md", "docs/NEW_PROJECT.md", "docs/ENGINE_QUEUE_PLAN.md"]) assert.ok(!read(f).includes("gen:engine-version"), `${f}: 엔진 버전 생성 구간을 다시 넣지 않음`);
});

test("docs I: ORCH_MANUAL 10장 프로젝트 행은 지금 카드 화면 기준", () => {
  const sec = section(read("docs/ORCH_MANUAL.md"), "## 10.", "## ");
  assert.ok(sec, "10장을 찾지 못함");
  const rows = lines(sec).filter((l) => l.startsWith("| 프로젝트 |"));
  assert.equal(rows.length, 1, "'| 프로젝트 |' 줄이 정확히 1개가 아님");
  const row = rows[0];
  for (const k of [
    "완료 기록", "패치노트", "배포 완료", "배포 대기", "앱 열기", "답 필요 · 병합 승인", "/api/engine-figure", "직접 할 일", "로드맵", "인프라 a/b · 확장 c/d", "아이디어",
    "작업 불러오기 실패", "단계 읽기 실패", "확인 불가", "읽기 실패", "진행 중인 작업 없음", "완료 기록(패치노트) 탭에만",
  ]) assert.ok(row.includes(k), `프로젝트 행에 ${k} 없음`);
  for (const k of ["5 완료", "다음 배포까지", "0 인프라", "6 확장", "1 검토·2 계획", "대시보드 열기", "추가 검토", "남은 할 일 N과정"]) {
    assert.ok(!row.includes(k), `프로젝트 행에 옛 문구 ${k} 가 남음`);
  }
  const ph = lines(sec).filter((l) => l.startsWith("  - `phases`가 있으면 프로젝트 카드의"));
  assert.equal(ph.length, 1, "phases 하위 항목 줄이 정확히 1개가 아님");
  assert.ok(ph[0].includes("N단계 중 k단계") && ph[0].includes("N단계 모두 완료"), "phases 줄에 로드맵 줄 글이 없음");
  assert.ok(!sec.includes("0·6단계"), "10장에 '0·6단계' 가 남음");
  assert.ok(sec.includes("인프라·확장 체크리스트"), "10장에 '인프라·확장 체크리스트' 없음");
});

test("docs J: ORCH_MANUAL 결과 화면 테스트 명령은 npm 스크립트", () => {
  const doc = read("docs/ORCH_MANUAL.md");
  const ls = lines(doc).filter((l) => l.startsWith("**결과 화면 테스트"));
  assert.equal(ls.length, 1);
  const l = ls[0];
  for (const w of [
    "`npm run build && npm run screens`",
    "`npm run build && npm run screens:ok`",
    "`npm run build && npm run screens:partial`",
    "switch-ok.png",
    "switch-partial.png",
    "가짜 GitHub 서버에만",
    "실제 저장소 설정은 바꾸지 않",
  ]) assert.ok(l.includes(w), w);
  assert.ok(!/SCREENS_SWITCH=\S*\s+npm/.test(doc), "옛 환경변수 앞붙임 명령이 남음");
  const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
  for (const k of ["screens", "screens:ok", "screens:partial"]) assert.ok(k in scripts, k);
});

test("docs K: ORCH_MANUAL 10장 AI 팀 행은 AGENT_ORDER·FLAG_KEYS 순서", () => {
  // 화면 코드의 AGENT_NAME·FLAG_TEXT 표시명과 같게 유지 (키가 늘면 typecheck 실패).
  const AGENT_LABEL: Record<AgentId, string> = { sonnet: "Sonnet", opus: "Opus", fable: "Fable", codex: "Codex", user: "나" };
  const FLAG_LABEL: Record<FlagKey, string> = {
    sonnet: "Claude Sonnet", opus: "Claude Opus", fable: "Claude Fable", codex: "Codex 검수",
    codexDev: "Codex 대체 개발", paused: "전체 일시정지", auto: "자동 모드",
  };
  const agents = AGENT_ORDER.map((k) => AGENT_LABEL[k]).join("·");
  const flags = FLAG_KEYS.map((k) => FLAG_LABEL[k]).join(" / ");

  const ch = section(read("docs/ORCH_MANUAL.md"), "## 10.", "## ");
  assert.ok(ch, "10장 없음");
  const rows = lines(ch).filter((l) => l.startsWith("| AI 팀 |"));
  assert.equal(rows.length, 1);
  const row = rows[0];

  // 정확 일치: 문서의 목록을 구분자로 잘라 소스 배열과 비교.
  const AI_HEAD = "**지금 일하는 AI**(";
  assert.ok(row.includes(AI_HEAD), AI_HEAD);
  const aStart = row.indexOf(AI_HEAD) + AI_HEAD.length;
  const aEnd = row.indexOf(":", aStart);
  assert.ok(aEnd > aStart, "AI 목록 뒤 ':' 없음");
  const docAgents = row.slice(aStart, aEnd);
  assert.equal(docAgents, agents);
  assert.deepEqual(docAgents.split("·"), AGENT_ORDER.map((k) => AGENT_LABEL[k]));

  const SW_HEAD = "**스위치**(";
  assert.equal(row.split(SW_HEAD).length - 1, 1, "'**스위치**(' 는 정확히 1번");
  const fStart = row.indexOf(SW_HEAD) + SW_HEAD.length;
  const fEnd = row.indexOf(")", fStart);
  assert.ok(fEnd > fStart, "스위치 목록 뒤 ')' 없음");
  const docFlags = row.slice(fStart, fEnd);
  assert.equal(docFlags, flags);
  assert.deepEqual(docFlags.split(" / "), FLAG_KEYS.map((k) => FLAG_LABEL[k]));

  // 위치 순서.
  const a = row.indexOf("**지금 일하는 AI**");
  const b = row.indexOf(agents);
  const c = row.indexOf("**사용량**");
  const d = row.indexOf(SW_HEAD);
  const e = row.indexOf("**주간 잠금**");
  for (const [n, v] of Object.entries({ a, b, c, d, e })) assert.ok(v >= 0, n);
  // 2.104.0: 주간 잠금은 AI ON/OFF 카드 맨 위(스위치 앞), 작업 시간대는 없앰.
  assert.ok(a < b && b < c && c < e && e < d, `순서 ${a} ${b} ${c} ${e} ${d}`);
  assert.ok(!row.includes("작업 시간대"), "없앤 작업 시간대가 문서에 남음");

  // 상태 문구 (AI 목록 구절 안).
  const agentPart = row.slice(a, c);
  for (const w of [
    "작업마다 두 줄",
    "이름 한 줄과 '누가 · 상태 단계 · #번호' 작은 글 한 줄",
    "누르면 자세한 설명과 원문 링크",
    "스위치를 한 곳 이상 읽었고 읽은 모든 프로젝트에서 그 AI가 꺼져 있으면 'OFF'",
    "스위치를 하나도 읽지 못하면 OFF 로 표시하지 않음",
    "'나'에는 OFF 가 없음",
    "맡은 일이 없는 AI는 맨 아래 '쉬는 AI' 한 줄에 모음",
    "OFF 인 AI가 맡은 일은 표시되지 않음",
  ]) assert.ok(agentPart.includes(w), w);
  for (const w of ["모두 맞추기", "n개 프로젝트에 적용", "일부 실패", "읽지 못함", "관리자 로그인"]) assert.ok(row.includes(w), w);
  for (const w of ["Sonnet / Opus / Codex / 전체 일시정지", "Sonnet·Opus·Codex·사용자"]) assert.ok(!row.includes(w), `옛 목록: ${w}`);
});

// 저장소 목록·집계 값(빈 projects 배열이면 실패 포함)은 scripts/gen-docs.mjs computeValues 와 gen-docs.test 가 보고,
// 문서 값이 최신인지는 docs V 가 본다. 여기서는 필수 구간이 있는지만 본다.
test("docs R: PM_HANDOFF 등록 프로젝트 줄에 저장소 목록·연결 판정 생성 구간이 있음", () => {
  const sec = section(read("docs/PM_HANDOFF.md"), "## 현재 상태", "## ");
  assert.ok(sec, "PM_HANDOFF '## 현재 상태' 절 없음");
  const regLines = lines(sec).filter((l) => l.startsWith("- 등록 프로젝트("));
  assert.equal(regLines.length, 1, "'- 등록 프로젝트(' 줄이 정확히 1개여야 함");
  const line = regLines[0];
  const count = (k: string): number => line.split(k).length - 1;
  assert.equal(count("<!-- gen:projects -->"), 1, "등록 프로젝트 줄에 '<!-- gen:projects -->' 가 정확히 1번이어야 함");
  assert.equal(count("<!-- gen:connection -->"), 1, "등록 프로젝트 줄에 '<!-- gen:connection -->' 가 정확히 1번이어야 함");
  assert.equal(count("제어 미확인"), 1, "'제어 미확인' 은 등록 프로젝트 줄에 정확히 1번만 나와야 함");
});

test("docs V: 생성 구간이 최신 (node scripts/gen-docs.mjs --check 가 exit 0)", () => {
  try {
    execFileSync(process.execPath, ["scripts/gen-docs.mjs", "--check"], { cwd: ROOT, stdio: "pipe" });
  } catch (e) {
    const err = e as { status?: number | null; stderr?: Buffer | string };
    const stderr = err.stderr ? String(err.stderr) : "";
    assert.fail(`gen-docs --check 실패 (exit ${err.status ?? "?"}):\n${stderr}`);
  }
});

test("docs S: ORCH_MANUAL 대시보드 열기 주소 순서 = ORCH_APP_URLS → roadmap app → 저장소 Website", () => {
  const manual = read("docs/ORCH_MANUAL.md");
  const ch10 = section(manual, "## 10.", "## ");
  assert.ok(ch10, "ORCH_MANUAL 10장을 찾지 못함");
  const ch10Lines = lines(ch10);

  // (i) 10장 프로젝트 행
  const projRows = ch10Lines.filter((l) => l.startsWith("| 프로젝트 |"));
  assert.equal(projRows.length, 1, "'| 프로젝트 |' 행이 정확히 1개여야 함");
  assert.ok(projRows[0].includes("ORCH_APP_URLS` → `roadmap.json`의 `app` → 저장소 Website"), "프로젝트 행에 새 순서 문구가 없음");

  // (ii) 옛 문구 없음
  assert.equal(manual.split("ORCH_APP_URLS` > `roadmap.json`의 `app`").length - 1, 0, "옛 '>' 순서 문구가 남아 있음");

  // (iii) 선택 필드 app 줄
  const appLines = ch10Lines.filter((l) => l.startsWith("  - 선택 필드 `\"app\""));
  assert.equal(appLines.length, 1, "선택 필드 app 줄이 정확히 1개여야 함");
  for (const part of [
    "올바른 `https://` 항목이 있으면",
    "형식이 틀린 항목은 건너뜀",
    "올바른 항목이 없으면 이 `app`을",
    "`app`도 없거나 형식이 틀리면 저장소 Website",
  ]) {
    assert.ok(appLines[0].includes(part), `app 줄에 '${part}' 없음`);
  }
  assert.equal(manual.split("`ORCH_APP_URLS`에 그 저장소가 있으면 그 값이 우선합니다.").length - 1, 0, "옛 문장이 남아 있음");

  // (iv) 5장 설정표 행
  const rows = lines(manual).filter((l) => l.startsWith("| `ORCH_APP_URLS` |"));
  assert.equal(rows.length, 1, "'| `ORCH_APP_URLS` |' 행이 정확히 1개여야 함");
  const cells = rows[0].slice(1, rows[0].lastIndexOf("|")).split("|");
  assert.equal(cells.length, 4, "설정표 행은 4칸이어야 함");
  assert.ok(cells[3].includes("저장소 Website"), "마지막 칸에 '저장소 Website' 없음");
});

test("docs T: IMPROVE_2026-12 진행 상황 표", () => {
  const doc = read("docs/IMPROVE_2026-12.md");
  assert.equal(lines(doc).filter((l) => l === "## 진행 상황").length, 1, "'## 진행 상황' 절이 정확히 1개여야 함");
  const sec = section(doc, "## 진행 상황", "## ");
  assert.ok(sec, "'## 진행 상황' 절이 없음");
  const secLines = lines(sec);

  const heads = secLines.filter((l) => l.startsWith("| PR |"));
  assert.equal(heads.length, 1, "'| PR |' 머리 행이 정확히 1개여야 함");
  assert.equal(heads[0].trim(), "| PR | 상태 | 반영 |", "머리 행이 '| PR | 상태 | 반영 |' 가 아님");

  const STATES = ["반영", "일부 반영", "남음"];
  for (let n = 1; n <= 7; n++) {
    const rows = secLines.filter((l) => l.startsWith(`| PR${n} |`));
    assert.equal(rows.length, 1, `'PR${n}' 행이 정확히 1개여야 함`);
    const cells = rows[0].slice(1, rows[0].lastIndexOf("|")).split("|").map((c) => c.trim());
    assert.equal(cells.length, 3, `PR${n} 행은 3칸이어야 함`);
    assert.ok(STATES.includes(cells[1]), `PR${n} 상태 '${cells[1]}' 는 ${STATES.join("·")} 중 하나여야 함`);
  }
});

test("docs W: BOT_PAT.md 사용처 표 = secrets.BOT_PAT 쓰는 워크플로, 매뉴얼·점검표 링크, 비밀값 없음", () => {
  const botPat = fs.existsSync(path.join(ROOT, "docs/BOT_PAT.md")) ? read("docs/BOT_PAT.md") : "";
  assert.ok(botPat, "docs/BOT_PAT.md 없음");

  // (a) 사용처 표 = 실제로 secrets.BOT_PAT 를 쓰는 워크플로
  const wfDir = path.join(ROOT, ".github/workflows");
  const actual = fs.readdirSync(wfDir)
    .filter((f) => f.endsWith(".yml") && fs.readFileSync(path.join(wfDir, f), "utf8").includes("secrets.BOT_PAT"))
    .sort();
  assert.ok(actual.length > 0, "secrets.BOT_PAT 를 쓰는 워크플로가 하나도 없음(검사 대상이 비어 있음)");
  const s1 = section(botPat, "## 1.", "## ");
  assert.ok(s1, "BOT_PAT.md 에 '## 1.' 절 없음");
  // 표의 첫 번째 열(워크플로 칸)에서만 이름을 뽑는다 — 다른 칸(설명)에 나오는 이름은 세지 않는다
  const tableRows = lines(s1).filter((l) => l.startsWith("|"));
  assert.ok(tableRows.length >= 3, "BOT_PAT.md 1절에 사용처 표 없음");
  const firstCells = tableRows.slice(2).map((l) => l.split("|")[1].trim());
  const badCells = firstCells.filter((c) => !/^`[\w.-]+\.yml`$/.test(c));
  assert.deepEqual(badCells, [], "1절 표 첫 열은 백틱으로 감싼 워크플로 파일 이름 하나여야 함");
  const listedAll = firstCells.map((c) => c.slice(1, -1));
  const dup = listedAll.filter((f, i) => listedAll.indexOf(f) !== i);
  assert.deepEqual(dup, [], `1절 표에 같은 워크플로 행이 두 번 있음: ${dup.join(", ")}`);
  const listed = [...new Set(listedAll)].sort();
  const missing = actual.filter((f) => !listed.includes(f));
  const stale = listed.filter((f) => !actual.includes(f));
  assert.deepEqual({ missing, stale }, { missing: [], stale: [] }, `BOT_PAT.md 1절 표가 실제와 다름 — 빠짐: ${missing.join(", ") || "없음"} / 남음: ${stale.join(", ") || "없음"}`);

  // (d) 토큰 접두사 없음 — 접두사는 조각을 이어 만들어 이 파일에도 한 덩어리로 나오지 않게 한다
  const banned = [["gh", "p_"].join(""), ["github", "_pat_"].join(""), ["s", "k-"].join("")];
  for (const b of banned) assert.ok(!botPat.includes(b), `BOT_PAT.md 에 토큰 접두사가 있음 (${b.length}자)`);

  // (e) 매뉴얼 5장 BOT_PAT 행
  const m5 = section(read("docs/ORCH_MANUAL.md"), "## 5.", "## ");
  assert.ok(m5, "ORCH_MANUAL 5장 없음");
  const rows = lines(m5).filter((l) => l.startsWith("| `BOT_PAT` |"));
  assert.equal(rows.length, 1, "5장 BOT_PAT 행이 정확히 1개여야 함");
  assert.ok(rows[0].includes("BOT_PAT.md"), "5장 BOT_PAT 행에 BOT_PAT.md 없음");

  // (f) 보안 점검표
  const sec = lines(read("docs/SECURITY_CHECKLIST.md")).filter((l) => l.includes("BOT_PAT 권한 범위"));
  assert.equal(sec.length, 1, "SECURITY_CHECKLIST 'BOT_PAT 권한 범위' 행이 정확히 1개여야 함");
  assert.ok(sec[0].includes("BOT_PAT.md"), "SECURITY_CHECKLIST 'BOT_PAT 권한 범위' 행에 BOT_PAT.md 링크 없음");

  // (g) 정액 무료 분 단정 없음
  assert.ok(!read("docs/IMPROVE_2026-12.md").includes("무료 분(월 2,000분)"), "IMPROVE_2026-12.md 에 '무료 분(월 2,000분)' 단정이 남음");
  assert.ok(!botPat.includes("2,000"), "BOT_PAT.md 에 정액 한도 숫자(2,000)가 있음");
});

test("docs T2: IMPROVE_2026-12 회고 순찰 집계 버전 = 패치노트", () => {
  const sec = section(read("docs/IMPROVE_2026-12.md"), "## 순찰 지킴이", "## ");
  assert.ok(sec, "'## 순찰 지킴이' 절을 찾지 못함");
  const rows = lines(sec).filter((l) => l.startsWith("- 회고 집계("));
  assert.equal(rows.length, 1, "'- 회고 집계(' 줄이 정확히 1개여야 함");
  const m = rows[0].match(/상황판 (\d+\.\d+\.\d+)/);
  assert.ok(m, "'- 회고 집계(' 줄에서 '상황판 X.Y.Z' 버전을 찾지 못함");
  const notes = PATCH_NOTES.filter((n) => n.title.includes("순찰 실행 수"));
  assert.equal(notes.length, 1, "패치노트에 title '순찰 실행 수' 항목이 정확히 1개여야 함");
  assert.equal(m[1], notes[0].version, `개선 문서 회고 집계 버전(${m[1]}) ≠ 패치노트 버전(${notes[0].version})`);
});

test("docs U2: roadmap 0.16 note = 상황판 저장소 목록 실제 설정(등록부·ORCH_REPOS 선택·ORCH_GITHUB_TOKEN)", () => {
  const roadmap = JSON.parse(read("docs/roadmap.json")) as unknown;
  const items: Array<{ id?: unknown; status?: unknown; note?: unknown }> = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (typeof o.id === "string") items.push(o);
      Object.values(o).forEach(walk);
    }
  };
  walk(roadmap);
  const hits = items.filter((it) => it.id === "0.16");
  assert.equal(hits.length, 1, "roadmap 에 id 0.16 항목이 정확히 1개여야 함");
  assert.equal(hits[0].status, "done", "id 0.16 status 가 'done' 이 아님");
  const note = hits[0].note;
  assert.equal(typeof note, "string", "id 0.16 note 가 문자열이 아님");
  for (const s of ["docs/projects.json", "ORCH_REPOS(선택)", "ORCH_GITHUB_TOKEN"]) {
    assert.ok((note as string).includes(s), `id 0.16 note 에 '${s}' 가 없음: ${String(note)}`);
  }
});

test("docs X: ORCH_MANUAL 설정표 ORCH_REPOS 선택·ORCH_REGISTRY off 행 = configuredRepos 동작", () => {
  const lines = read("docs/ORCH_MANUAL.md").split("\n");
  const repos = lines.filter((l) => l.startsWith("| `ORCH_REPOS` |"));
  assert.equal(repos.length, 1);
  assert.ok(repos[0].includes("선택"));
  assert.ok(repos[0].includes("docs/projects.json"));
  const registry = lines.filter((l) => l.startsWith("| `ORCH_REGISTRY` |"));
  assert.equal(registry.length, 1);
  assert.ok(registry[0].includes("`off`"));
  assert.ok(registry[0].includes("선택"));

  assert.deepEqual(configuredRepos({}, ["o/a"]), ["o/a"]);
  assert.deepEqual(configuredRepos({ ORCH_REPOS: "o/b" }, ["o/a"]), ["o/b", "o/a"]);
  assert.deepEqual(configuredRepos({ ORCH_REPOS: "o/b", ORCH_REGISTRY: "off" }, ["o/a"]), ["o/b"]);
});

test("docs T5: health 알림 재시도 주석·테스트 이름 버전 = 패치노트", () => {
  const notes = PATCH_NOTES.filter((n) => n.title.includes("알림 댓글이 실패해도"));
  assert.equal(notes.length, 1, JSON.stringify(notes.map((n) => n.version)));
  const v = notes[0].version;
  const mjs = read("scripts/health.mjs");
  const tst = read("scripts/health.test.mjs");
  const one = (src: string, needle: string, prefix: string): void => {
    const found = lines(src).filter((l) => l.includes(needle));
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.ok(found[0].trim().startsWith(prefix), JSON.stringify(found));
    assert.ok(!found[0].includes("2.88.3"), JSON.stringify(found));
  };
  one(mjs, "댓글이 성공한 뒤에만 알림 완료 상태를 저장", `* ${v}:`);
  const names = lines(tst).filter((l) => l.includes('test("publish (') && l.includes("comment failure"));
  assert.equal(names.length, 2, JSON.stringify(names));
  for (const l of names) {
    assert.ok(l.includes(`publish (${v}):`), JSON.stringify(l));
    assert.ok(!l.includes("2.88.3"), JSON.stringify(l));
  }
  one(tst, "댓글이 성공한 뒤에만 알림 완료 상태를 저장한다", `// ${v}:`);
  one(tst, "POST 본문은 '아직 못 알림'", `// ${v}:`);
  assert.ok(read("docs/pm/handoff-archive.md").includes(`publish (${v}): comment failure keeps 'not told' state`));
});

test("docs T6: health safeReason 버전 표기 = 패치노트", () => {
  const known = new Set(PATCH_NOTES.map((n) => n.version));
  for (const file of ["scripts/health.mjs", "scripts/health.test.mjs"]) {
    const src = read(file);
    assert.ok(!src.includes("2.88.3"), `${file}: 근거 없는 2.88.3`);
    for (const l of lines(src)) {
      if (!l.includes("safeReason") && !l.includes("허용 목록")) continue;
      for (const v of l.match(/\b2\.\d+\.\d+\b/g) ?? []) {
        assert.ok(known.has(v), `${file}: 패치노트에 없는 버전 ${v} — ${l.trim()}`);
      }
    }
  }
});

