import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PATCH_NOTES } from "../patchnotes";
import { AGENT_ORDER, type AgentId } from "./agents";
import { FLAG_KEYS, type FlagKey, configuredRepos } from "./model";

const ROOT = process.cwd();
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

const NEW_PROJECT = (): string => read("docs/NEW_PROJECT.md");
const engineSection = (): string | null => section(NEW_PROJECT(), "2. **엔진 설치**", "3. **");
const chapter = (n: number, next: number): string | null => section(NEW_PROJECT(), `## ${n}.`, `## ${next}.`);

test("docs A: NEW_PROJECT 엔진 설치 구간의 워크플로 목록 = .github/workflows (ci.yml 제외)", () => {
  const actual = fs.readdirSync(path.join(ROOT, ".github/workflows"))
    .filter((f) => /\.ya?ml$/.test(f) && f !== "ci.yml" && !f.startsWith("engine-")); // engine-*.yml = 허브에만 있는 엔진 본문(2.16.0), 설치하지 않음
  assert.ok(actual.length > 0, "실제 워크플로 목록이 비어 있음");
  const sec = engineSection();
  assert.ok(sec, "NEW_PROJECT.md에서 '2. **엔진 설치**' 구간을 찾지 못함");
  const documented = [...new Set([...sec.matchAll(/`([^`\s/]+\.ya?ml)`/g)].map((m) => m[1]))].filter((f) => f !== "ci.yml");
  const missing = actual.filter((f) => !documented.includes(f));
  const extra = documented.filter((f) => !actual.includes(f));
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, `문서에 없음: ${missing.join(", ")} / 실제로 없음: ${extra.join(", ")}`);
});

test("docs B: ORCH_MANUAL auto_merge 행·워크플로 개수·자동 모드 2번", () => {
  const doc = read("docs/ORCH_MANUAL.md");
  const rows = lines(doc).filter((l) => l.startsWith("| `auto_merge` |"));
  assert.equal(rows.length, 1);
  assert.ok(rows[0].includes("ORCH_AUTO"));
  assert.ok(!doc.includes("워크플로 4개"));
  const sec = section(doc, "### 자동 모드", "### ") ?? section(doc, "### 자동 모드", "## ");
  assert.ok(sec, "자동 모드 절을 찾지 못함");
  const two = lines(sec).filter((l) => l.startsWith("2. **수정 필요**"));
  assert.equal(two.length, 1);
  assert.ok(two[0].includes("기존 계획"));
  assert.ok(two[0].includes("마지막 라운드 전"));
});

test("docs C: PM_HANDOFF auto_merge: false 줄은 자동 모드를 언급", () => {
  const hit = lines(read("docs/PM_HANDOFF.md")).filter((l) => l.includes("auto_merge: false"));
  assert.ok(hit.length > 0);
  for (const l of hit) assert.ok(l.includes("ORCH_AUTO") || l.includes("자동 모드"), l);
});

test("docs D: NEW_PROJECT 엔진 설치 구간(head SHA·VERCEL_DEPLOY_HOOK)과 4장(ORCH_AUTO·BOT_PAT)", () => {
  const sec = engineSection();
  assert.ok(sec);
  assert.ok(sec.includes("head SHA"));
  assert.ok(sec.includes("VERCEL_DEPLOY_HOOK"));
  const ch4 = chapter(4, 5) ?? section(NEW_PROJECT(), "## 4.", "## 5.");
  assert.ok(ch4, "4장을 찾지 못함");
  assert.ok(ch4.includes("ORCH_AUTO"));
  assert.ok(ch4.includes("BOT_PAT"));
});

test("docs E: NEW_PROJECT 8번 스위치 초기화에 ORCH_AUTO·ORCH_CODEX_DEV·ORCH_FABLE", () => {
  const l = lines(NEW_PROJECT()).filter((x) => x.startsWith("8. **스위치 초기화**"));
  assert.equal(l.length, 1);
  assert.ok(l[0].includes("ORCH_AUTO"));
  assert.ok(l[0].includes("ORCH_CODEX_DEV"));
  assert.ok(l[0].includes("ORCH_FABLE"));
  assert.ok(l[0].includes("ORCH_FABLE`는 기본이 on"));
});

test("docs F: NEW_PROJECT 1장 9번 main 보호·끝난 기준", () => {
  const ch1 = section(NEW_PROJECT(), "## 1.", "## 2.");
  assert.ok(ch1, "1장을 찾지 못함");
  const nine = lines(ch1).filter((l) => l.startsWith("9. **main 보호"));
  assert.equal(nine.length, 1);
  assert.ok(nine[0].includes("필수 검사"));
  assert.ok(nine[0].includes("SECURITY_CHECKLIST.md"));
  const done = lines(ch1).filter((l) => l.startsWith("- **끝난 기준**"));
  assert.equal(done.length, 1);
  assert.ok(done[0].includes("필수 검사"));
});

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

test("docs H: PM_HANDOFF 현재 상태의 상황판 버전은 PATCH_NOTES 에 있고 2.8.4 이상", () => {
  const sec = section(read("docs/PM_HANDOFF.md"), "## 현재 상태", "## ");
  assert.ok(sec, "'## 현재 상태' 절을 찾지 못함");
  const m = sec.match(/상황판 v(\d+\.\d+\.\d+)/);
  assert.ok(m, "현재 상태에 '상황판 vX.Y.Z' 가 없음");
  const v = m[1];
  assert.ok(PATCH_NOTES.some((n) => n.version === v), `PATCH_NOTES 에 ${v} 가 없음`);
  const num = (s: string): number[] => s.split(".").map(Number);
  const [a, b] = [num(v), num("2.8.4")];
  const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  assert.ok(cmp >= 0, `${v} 는 2.8.4 보다 낮음`);
});

test("docs I: ORCH_MANUAL 10장 프로젝트 행은 지금 카드 화면 기준", () => {
  const sec = section(read("docs/ORCH_MANUAL.md"), "## 10.", "## ");
  assert.ok(sec, "10장을 찾지 못함");
  const cond = "단계 묶음('단계 미지정' 제외)이 하나 이상 있을 때만";
  const rows = lines(sec).filter((l) => l.startsWith("| 프로젝트 |"));
  assert.equal(rows.length, 1, "'| 프로젝트 |' 줄이 정확히 1개가 아님");
  const row = rows[0];
  for (const k of [
    "완료 기록", "패치노트", "배포 완료", "배포 대기", "인프라", "확장", "계획", "개발", "통합",
    "추가 검토", "확인 필요", "남은 할 일 없음", "열기", "로드맵을 읽었을 때", cond, "'진행'·'할 일' 항목만",
  ]) assert.ok(row.includes(k), `프로젝트 행에 ${k} 없음`);
  for (const k of ["5 완료", "다음 배포까지", "0 인프라", "6 확장", "1 검토·2 계획"]) {
    assert.ok(!row.includes(k), `프로젝트 행에 옛 문구 ${k} 가 남음`);
  }
  const ph = lines(sec).filter((l) => l.startsWith("  - `phases`가 있으면 프로젝트 카드의"));
  assert.equal(ph.length, 1, "phases 하위 항목 줄이 정확히 1개가 아님");
  assert.ok(ph[0].includes(cond), "phases 줄에 단계 묶음 조건 문구 없음");
  assert.ok(!sec.includes("0·6단계"), "10장에 '0·6단계' 가 남음");
  assert.ok(sec.includes("인프라·확장 체크리스트"), "10장에 '인프라·확장 체크리스트' 없음");
});

test("docs H: ORCH_MANUAL 4장 ORCH_FABLE 행 1개·대체 순서, Architecture Variables 순서", () => {
  const rows = lines(read("docs/ORCH_MANUAL.md")).filter((l) => l.startsWith("| `ORCH_FABLE`"));
  assert.equal(rows.length, 1);
  const cells = rows[0].split("|").map((c) => c.trim());
  assert.equal(cells[3], "on");
  for (const w of ["Opus", "Sonnet", "대기"]) assert.ok(cells[4].includes(w), w);
  const arch = read("src/components/workspace/ArchitectureScreen.tsx");
  assert.ok(arch.includes("ORCH_OPUS · ORCH_FABLE"));
});

test("docs J: ORCH_MANUAL 7장 결과 화면 테스트 명령은 npm 스크립트", () => {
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
  const AGENT_LABEL: Record<AgentId, string> = { sonnet: "Sonnet", opus: "Opus", fable: "Fable", codex: "Codex", user: "사용자" };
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
    "실험실 설계·판정 · 깊은 분석(계획이 지정할 때)",
    "스위치를 한 곳 이상 읽었고 읽은 모든 프로젝트에서 그 AI가 꺼져 있으면 'OFF'",
    "스위치를 하나도 읽지 못하면 OFF 로 표시하지 않음",
    "사용자 행에는 OFF 가 없음",
    "OFF 가 아니면서 맡은 일이 없으면 '쉬는 중'",
    "OFF 인 행에는 '쉬는 중'과 맡은 일이 표시되지 않음",
  ]) assert.ok(agentPart.includes(w), w);
  for (const w of ["모두 맞추기", "n개 프로젝트에 적용", "일부 실패", "읽지 못함", "관리자 로그인"]) assert.ok(row.includes(w), w);
  for (const w of ["Sonnet / Opus / Codex / 전체 일시정지", "Sonnet·Opus·Codex·사용자"]) assert.ok(!row.includes(w), `옛 목록: ${w}`);
});

test("docs L: ORCH_MANUAL 4장·7장 Fable 대체 순서 일치", () => {
  const manual = read("docs/ORCH_MANUAL.md");
  const ch7 = section(manual, "## 7.", "## 8.");
  assert.ok(ch7, "7장을 찾지 못함");
  const fableLines = lines(ch7).filter((l) => l.startsWith('2. `"fable"`'));
  assert.equal(fableLines.length, 1, "7장 fable 2번 줄은 정확히 1개");
  const l7 = fableLines[0];
  for (const w of ["claude-fable-5-2", "ORCH_FABLE", "처음부터 Opus"]) assert.ok(l7.includes(w), w);
  const a = l7.indexOf("처음부터 Opus");
  const b = l7.indexOf("Opus도 꺼져 있으면 Sonnet");
  const c = l7.indexOf("셋 다 꺼져 있으면 대기");
  assert.ok(a >= 0 && b >= 0 && c >= 0 && a < b && b < c, `7장 순서 ${a} ${b} ${c}`);

  const rows = lines(manual).filter((l) => l.startsWith("| `ORCH_FABLE`"));
  assert.equal(rows.length, 1, "4장 ORCH_FABLE 행은 1개");
  const cell = rows[0].split("|").map((s) => s.trim())[4] ?? "";
  const o = cell.indexOf("Opus");
  const s = cell.indexOf("Sonnet");
  const w = cell.indexOf("대기");
  assert.ok(o >= 0 && s >= 0 && w >= 0 && o < s && s < w, `4장 순서 ${o} ${s} ${w}`);
});

test("docs M: ORCH_MANUAL 엔진 PR 반영 주체는 PM_HANDOFF 결정과 일치", () => {
  const manual = read("docs/ORCH_MANUAL.md");
  const handoff = read("docs/PM_HANDOFF.md");
  assert.ok(!manual.includes("PM의 PR을 사람이 반영"), "ORCH_MANUAL C0: 옛 문구 'PM의 PR을 사람이 반영' 남음");

  const common =
    "사용자가 반영하는 경우는 실전 매매·주문 코드 변경, 운영 DB 적용·운영 배포 되돌리기처럼 저장소 밖 운영 작업뿐"; // 세션 권한으로 막힌 PM PR은 pm-merge가 반영(2.11.0)
  const check = (name: string, text: string, prefix: string, end: string): void => {
    const found = lines(text).filter((l) => l.startsWith(prefix));
    assert.equal(found.length, 1, `${name}: '${prefix}' 줄은 정확히 1개 (현재 ${found.length})`);
    const l = found[0].replace(/\*\*/g, "");
    assert.ok(l.includes("PM이 올린 PR(보호 경로·엔진 포함)은"), `${name} C1: 적용 범위 없음`);
    assert.equal(l.split("PM이 직접 반영").length - 1, 1, `${name} C2: 'PM이 직접 반영'은 정확히 1번`);
    assert.ok(/CI 통과 \+ Codex\(불가 시 Opus\) 검수 지적 없음이면 PM이 직접 반영/.test(l), `${name} C2: 조건 문장 불일치`);
    for (const w of ["관계없이", "무관", "상관없이"]) assert.ok(!l.includes(w), `${name} C2: '${w}' 있음`);
    assert.equal(l.split("사용자가 반영하는 경우는").length - 1, 1, `${name} C3: '사용자가 반영하는 경우는'은 정확히 1번`);
    const i = l.indexOf("사용자가 반영하는 경우는");
    const j = l.indexOf(".", i);
    assert.ok(j >= 0, `${name} C3: 마침표 없음`);
    const sentence = l.slice(i, j + 1).replace(/\(\d\)\s*/g, "").replace("(PM이 링크 제공)", "");
    assert.equal(sentence, `${common}${end}`, `${name} C3: 예외 문장 불일치`);
  };
  check("ORCH_MANUAL", manual, "자동 모드에서도 바뀌지 않는 것", "입니다.");
  check("PM_HANDOFF", handoff, "- 반영 권한(", "이다.");

  const c4 = lines(manual).filter((l) => l.startsWith("- 자동 모드가 꺼져 있으면 사용자 승인 없이"));
  assert.equal(c4.length, 1, `ORCH_MANUAL C4: 9장 승인 규칙 줄은 정확히 1개 (현재 ${c4.length})`);
  assert.ok(c4[0].includes("run 최종 PR") && c4[0].includes("PM이 직접 올린 PR"), "ORCH_MANUAL C4: 'run 최종 PR'·'PM이 직접 올린 PR' 필요");
});

test("docs N: 연결 판정 정적 점검은 C1 제외, C1은 기록 후 최종 판정", () => {
  const ch = chapter(1, 2);
  assert.ok(ch, "NEW_PROJECT.md 1장을 찾지 못함");
  const found = lines(ch).filter((l) => l.startsWith("1. **정적 점검**"));
  assert.equal(found.length, 1, `'1. **정적 점검**' 줄은 정확히 1개 (현재 ${found.length})`);
  const l = found[0];
  assert.ok(l.includes("C1을 뺀 항목에 ❌ 없음"), "① C1 제외 조건 없음");
  assert.ok(l.includes("`## owner/repo` 블록"), "① 대상 블록 범위 없음");
  assert.ok(l.includes("전체 요약"), "② 전체 요약 설명 없음");
  assert.ok(l.includes("종료 코드 1"), "② 종료 코드 설명 없음");
  assert.ok(l.includes("`connection`"), "③ connection 없음");
  assert.ok(l.includes("`run`"), "③ run 없음");
  assert.ok(l.includes("`control`"), "③ control 없음");
  assert.ok(l.includes("기록한 뒤 다시 실행"), "④ 기록 후 재실행 없음");
  assert.ok(l.includes("C1 ✅"), "⑤ C1 ✅ 없음");
  assert.ok(l.includes("연결 완료"), "⑤ 연결 완료 없음");
  assert.ok(l.includes("check-projects.mjs"), "⑥ 명령 없음");

  const manual = section(read("docs/ORCH_MANUAL.md"), "## 0.", "## 1.");
  assert.ok(manual, "ORCH_MANUAL.md 0장을 찾지 못함");
  const m = lines(manual).filter((x) => x.startsWith("2. **점검**"));
  assert.equal(m.length, 1, `0장 '2. **점검**' 줄은 정확히 1개 (현재 ${m.length})`);
  assert.ok(m[0].includes("C1"), "0장 점검 줄에 C1 없음");
  assert.ok(m[0].includes("NEW_PROJECT.md#연결-판정"), "0장 점검 줄에 연결 판정 링크 없음");
  assert.ok(m[0].includes("❌는 그 세션의 첫 일입니다"), "0장 기존 문장 유지");
});

test("docs O: 엔진 대기열 PR-A~C는 2.17.0 Codex 잠금으로 대체 완료 — 인수인계 다음 할 일에 남지 않고 설계 문서에 종료 표시", () => {
  const handoff = read("docs/PM_HANDOFF.md");
  // (a) 다음 할 일에 PR-A~C·orch-usage·범위 밖 후속이 남지 않음
  const next = section(handoff, "## 다음 할 일", "## ");
  assert.ok(next, "PM_HANDOFF '## 다음 할 일' 절을 찾지 못함");
  for (const w of ["PR-A", "PR-B", "PR-C", "orch-usage", "후속(이번 보장 범위 밖)"]) {
    assert.ok(!next.includes(w), `다음 할 일에 '${w}'가 남아 있음`);
  }
  // (b) 현재 상태에 대체 완료 줄이 정확히 1개
  const cur = section(handoff, "## 현재 상태", "## ");
  assert.ok(cur, "PM_HANDOFF '## 현재 상태' 절을 찾지 못함");
  const done = lines(cur).filter((l) => l.startsWith("- 엔진 대기열 PR-A~C: "));
  assert.equal(done.length, 1, `'- 엔진 대기열 PR-A~C: ' 줄은 정확히 1개 (현재 ${done.length})`);
  for (const w of ["2.17.0", "#475", "refs/orch-lock/codex", "ENGINE_QUEUE_PLAN.md"]) {
    assert.ok(done[0].includes(w), `대체 완료 줄에 '${w}' 없음`);
  }
  // (c) 설계 문서 첫 (A)절 앞에 종료 표시 1개
  const plan = read("docs/ENGINE_QUEUE_PLAN.md");
  const pl = lines(plan);
  const a = pl.findIndex((l) => l.startsWith("## (A)"));
  assert.ok(a >= 0, "설계 문서에 '## (A)' 절 없음");
  const status = pl.slice(0, a).filter((l) => l.startsWith("> 상태: 종료"));
  assert.equal(status.length, 1, `(A)절 앞 '> 상태: 종료' 줄은 정확히 1개 (현재 ${status.length})`);
  for (const w of ["2.17.0", "#475", "refs/orch-lock/codex"]) {
    assert.ok(status[0].includes(w), `종료 표시 줄에 '${w}' 없음`);
  }
  // (d) (A)~(D) 제목은 기록으로 그대로
  for (const h of ["## (A) 대기열 정책과 보장 범위", "## (B) PR-A plan-review 분리", "## (C) PR-B claude-work fix 분리", "## (D) PR-C cancelled 자동 재시도"]) {
    assert.ok(plan.includes(`\n${h}\n`), `설계 문서 제목 없음: ${h}`);
  }
  // (e) (F)절: retro 사실 정정 + 종료 기록 표시
  const f = section(plan, "## (F)", "## ");
  assert.ok(f, "설계 문서 (F)절을 찾지 못함");
  assert.ok(!f.includes("retro`의 Codex 잡도 orch-usage"), "(F)절에 retro가 orch-usage를 쓴다는 옛 문구가 남아 있음");
  assert.ok(lines(f).some((l) => l.startsWith("> 종료된 계획의 기록")), "(F)절에 '> 종료된 계획의 기록' 줄 없음");
  // (f) IMPROVE PR7 본문이 실제 구현(needs, ORCH_PARALLEL 기본 1)과 같음
  const pr7 = section(read("docs/IMPROVE_2026-12.md"), "## PR7", "## ");
  assert.ok(pr7, "IMPROVE_2026-12.md '## PR7' 절을 찾지 못함");
  assert.ok(!pr7.includes("`after`") && !pr7.includes("기본 2"), "PR7 절에 `after` 또는 '기본 2'가 남아 있음");
  assert.ok(pr7.includes("`needs`") && pr7.includes("기본 1"), "PR7 절에 `needs`·'기본 1' 없음");
  // (g) ORCH_MANUAL 6장 Codex 잠금 줄은 종료된 설계 기록으로 링크
  const ch6 = section(read("docs/ORCH_MANUAL.md"), "## 6.", "## ");
  assert.ok(ch6, "ORCH_MANUAL 6장을 찾지 못함");
  const lock = lines(ch6).filter((l) => l.includes("Codex 잠금(엔진 2.17.0)"));
  assert.ok(lock.length >= 1, "6장에 'Codex 잠금(엔진 2.17.0)' 줄 없음");
  for (const l of lock) {
    assert.ok(!l.includes("남은 과제"), "Codex 잠금 줄에 '남은 과제'가 남아 있음");
    assert.ok(l.includes("종료된 설계 기록") && l.includes("ENGINE_QUEUE_PLAN.md"), "Codex 잠금 줄에 종료된 설계 기록 링크 없음");
  }
});

const GEN_ENGINE = "<!-- gen:engine-version -->";

// 값이 scripts/orch/VERSION 과 같은지는 docs V(gen-docs --check)가 본다. 여기서는 필수 구간이 있는지만 본다.
test("docs P: 엔진 버전 생성 구간이 PM_HANDOFF·설계 문서 (F)절·NEW_PROJECT 엔진 설치 줄에 있음", () => {
  const cur0 = section(read("docs/PM_HANDOFF.md"), "## 현재 상태", "## ");
  assert.ok(cur0, "PM_HANDOFF '## 현재 상태' 절 없음");
  const hits = lines(cur0).filter((l) => l.startsWith("- 상황판 v"));
  assert.equal(hits.length, 1, "현재 상태에 '- 상황판 v' 줄이 정확히 하나여야 함");
  assert.ok(hits[0].includes(GEN_ENGINE), "PM_HANDOFF '- 상황판 v' 줄에 엔진 버전 생성 구간 없음");

  const f = section(read("docs/ENGINE_QUEUE_PLAN.md"), "## (F)", "## ");
  assert.ok(f, "ENGINE_QUEUE_PLAN '## (F)' 절 없음");
  const cur = section(f, "### 현재 상태", "### ");
  assert.ok(cur, "(F)절 '### 현재 상태' 없음");
  const vs = lines(cur).filter((l) => l.startsWith("- `scripts/orch/VERSION` = "));
  assert.equal(vs.length, 1, "(F)절 현재 상태에 VERSION 줄이 정확히 하나여야 함");
  assert.ok(vs[0].includes(GEN_ENGINE), "ENGINE_QUEUE_PLAN (F)절 VERSION 줄에 엔진 버전 생성 구간 없음");

  const np = lines(NEW_PROJECT()).filter((l) => l.startsWith("2. **엔진 설치**"));
  assert.equal(np.length, 1, "NEW_PROJECT '2. **엔진 설치**' 줄이 정확히 하나여야 함");
  assert.ok(np[0].includes(GEN_ENGINE), "NEW_PROJECT 엔진 설치 줄에 엔진 버전 생성 구간 없음");
});

/**
 * 워크플로 YAML 이 실제 concurrency 그룹으로 orch-usage 를 쓰면 true.
 * 부모가 `concurrency:` 인 group: 값(워크플로·잡 단위)과 `concurrency: 값` 축약형만 본다.
 * 주석 줄·인라인 주석·다른 부모(예: `with:`) 밑의 group: 은 무시한다.
 */
function orchUsageFromYaml(yaml: string): boolean {
  const indentOf = (l: string): number => l.length - l.trimStart().length;
  const isSkip = (l: string): boolean => l.trim() === "" || l.trim().startsWith("#");
  const values: string[] = [];
  const ls = lines(yaml);
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (isSkip(l)) continue;
    const short = /^\s*concurrency:\s*([^#\s].*)$/.exec(l);
    if (short) {
      values.push(short[1]);
      continue;
    }
    const block = /^(\s*)concurrency:\s*(#.*)?$/.exec(l);
    if (!block) continue;
    const ind = block[1].length;
    let childIndent = -1;
    for (let k = i + 1; k < ls.length; k++) {
      const c = ls[k];
      if (isSkip(c)) continue;
      const ci = indentOf(c);
      if (ci <= ind) break;
      if (childIndent < 0) childIndent = ci;
      if (ci !== childIndent) continue; // concurrency: 의 직계 자식만
      const g = /^\s*group:\s*(.*)$/.exec(c);
      if (g) values.push(g[1]);
    }
  }
  return values.some((raw) => {
    const v = raw.replace(/\s+#.*$/, "").trim();
    if (v === "orch-usage" || v === "'orch-usage'" || v === '"orch-usage"') return true;
    return v.startsWith("${{") && /(['"])orch-usage\1/.test(v);
  });
}

test("docs Q0: orch-usage concurrency 그룹 추출 규칙", () => {
  const yes = [
    "concurrency:\n  group: orch-usage   # 주석",
    "jobs:\n  a:\n    concurrency:\n      group: orch-usage",
    "concurrency:\n  group: 'orch-usage'",
    "jobs:\n  a:\n    concurrency:\n      group: ${{ (inputs.impl == 'codex' || inputs.diag == 'true') && 'orch-usage' || format('work-{0}', github.run_id) }}",
    "concurrency: orch-usage",
  ];
  const no = [
    "concurrency:\n  group: orch-wait-x\njobs:\n  a:\n    steps:\n      - uses: some/action\n        with:\n          group: orch-usage",
    "# orch-usage\nconcurrency:\n  group: prod-deploy  # orch-usage 아님",
    "concurrency:\n  group: ${{ format('work-{0}', github.run_id) }}",
  ];
  for (const y of yes) assert.equal(orchUsageFromYaml(y), true, `true 여야 함:\n${y}`);
  for (const y of no) assert.equal(orchUsageFromYaml(y), false, `false 여야 함:\n${y}`);
});

test("docs Q: ORCH_MANUAL 6장 Codex 잠금 줄의 워크플로 목록 = codex-lock 을 잡는 워크플로, orch-usage 는 아무도 안 씀(2.17.0)", () => {
  const dir = ".github/workflows";
  const files = fs.readdirSync(path.join(ROOT, dir)).filter((f) => /\.ya?ml$/.test(f));
  const still = files.filter((f) => orchUsageFromYaml(read(`${dir}/${f}`)));
  assert.deepEqual(still, [], "orch-usage 공유 그룹은 2.17.0에서 없앰(Codex 로그인 잠금으로 대체)");
  const takesLock = (y: string): boolean => lines(y).some((l) => !l.trim().startsWith("#") && /codex-lock\.mjs"? acquire/.test(l));
  const actual = new Set(
    files
      .filter((f) => takesLock(read(`${dir}/${f}`)))
      .map((f) => f.replace(/\.ya?ml$/, "").replace(/^engine-/, "")), // 2.16.0: 본문 engine-x.yml의 스텝도 워크플로 x로 센다
  );
  assert.ok(actual.size > 0, "Codex 로그인 잠금을 잡는 워크플로가 하나도 없음");

  const ch6 = section(read("docs/ORCH_MANUAL.md"), "## 6.", "## ");
  assert.ok(ch6, "ORCH_MANUAL '## 6.' 장 없음");
  const qs = lines(ch6).filter((l) => l.startsWith("- **Codex 잠금(엔진 "));
  assert.equal(qs.length, 1, "6장에 '- **Codex 잠금(엔진 ' 줄이 정확히 하나여야 함");
  assert.equal(lines(ch6).filter((l) => l.startsWith("- **대기열(엔진 ")).length, 0, "옛 orch-usage 대기열 줄이 남아 있음");
  const line = qs[0];

  const MARK = "워크플로: ";
  assert.equal(line.split(MARK).length - 1, 1, "Codex 잠금 줄에 '워크플로: ' 표식이 정확히 한 번 있어야 함");
  const rest = line.slice(line.indexOf(MARK) + MARK.length);
  const end = rest.indexOf(")");
  assert.ok(end > 0, "'워크플로: …)' 표식 구간이 비었거나 닫는 ')' 없음");
  const documented = new Set([...rest.slice(0, end).matchAll(/`([^`]+)`/g)].map((m) => m[1]));
  assert.ok(documented.size > 0, "표식 구간에 백틱 워크플로 이름이 없음");

  const missing = [...actual].filter((n) => !documented.has(n)).sort();
  const stale = [...documented].filter((n) => !actual.has(n)).sort();
  assert.deepEqual(
    { missing, stale },
    { missing: [], stale: [] },
    `문서에 빠진 이름(실제에만 있음): [${missing.join(", ")}] / 문서에만 남은 이름: [${stale.join(", ")}]`,
  );

  assert.ok(line.includes("ENGINE_QUEUE_PLAN.md"), "Codex 잠금 줄에 ENGINE_QUEUE_PLAN.md 링크 없음");
  assert.ok(line.includes("`orch:go`"), "Codex 잠금 줄에 `orch:go` 안내 없음");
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

  // (iv) 8장 설정표 행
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

test("docs U: roadmap 0.5 note 워크플로 수 = docs/projects.json engine 목록", () => {
  const roadmap = JSON.parse(read("docs/roadmap.json")) as unknown;
  const items: Array<{ id?: unknown; note?: unknown }> = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (typeof o.id === "string") items.push(o);
      Object.values(o).forEach(walk);
    }
  };
  walk(roadmap);
  const hits = items.filter((it) => it.id === "0.5");
  assert.equal(hits.length, 1, "roadmap 에 id 0.5 항목이 정확히 1개여야 함");
  const note = hits[0].note;
  assert.equal(typeof note, "string", "id 0.5 note 가 문자열이 아님");
  const noteStr = note as string;

  const engine = (JSON.parse(read("docs/projects.json")) as {
    engine: { workflows: string[]; hubOnlyWorkflows: string[]; optionalWorkflows?: string[] };
  }).engine;

  const common = /공통 엔진 워크플로 (\d+)종/.exec(noteStr);
  assert.ok(common, "note 에서 '공통 엔진 워크플로 N종' 을 읽지 못함");
  assert.equal(Number(common[1]), engine.workflows.length, "공통 엔진 워크플로 수가 engine.workflows 와 다름");

  const hubOnly = /허브 전용 (\d+)종/.exec(noteStr);
  assert.ok(hubOnly, "note 에서 '허브 전용 N종' 을 읽지 못함");
  assert.equal(Number(hubOnly[1]), engine.hubOnlyWorkflows.length, "허브 전용 워크플로 수가 engine.hubOnlyWorkflows 와 다름");

  const optional = engine.optionalWorkflows ?? [];
  if (optional.length === 1 && optional[0] === "deploy.yml") {
    assert.ok(noteStr.includes("선택 deploy"), "note 에 '선택 deploy' 없음");
  }
  assert.ok(noteStr.includes("+ ci"), "note 에 '+ ci' 없음");
});

test("docs W: BOT_PAT.md 사용처 표 = secrets.BOT_PAT 쓰는 워크플로, 시험장 권한 행, 매뉴얼·점검표 링크, 비밀값 없음", () => {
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

  // (a-2) 행별 내용: 같은 행의 '하는 일'·'필요한 권한' 칸을 실제 호출과 대조한다(파일명만 맞고 권한이 빠진 행을 잡는다)
  const rowOf = (wf: string) => {
    const r = tableRows.slice(2).find((l) => l.split("|")[1].trim() === `\`${wf}\``);
    assert.ok(r, `1절 표에 ${wf} 행 없음`);
    const cells = r.split("|").map((c) => c.trim());
    return { does: cells[2] ?? "", perms: cells[3] ?? "" };
  };
  // pm-unblock.mjs prepare: BOT_PAT 으로 /pulls/{pr}/comments(인라인 리뷰 댓글)를 읽고, 오류는 빈 목록으로 삼킨다
  const unblockSrc = read("scripts/orch/pm-unblock.mjs");
  assert.ok(/client\(env\.BOT_PAT/.test(unblockSrc) && unblockSrc.includes("/pulls/${prNum}/comments"), "pm-unblock.mjs 가 BOT_PAT 으로 PR 인라인 댓글을 읽지 않음 — 이 단언의 전제가 바뀜");
  const unblock = rowOf("engine-pm-unblock.yml");
  assert.ok(unblock.does.includes("PR 인라인 리뷰 댓글 조회"), "engine-pm-unblock.yml 행 '하는 일'에 'PR 인라인 리뷰 댓글 조회' 없음");
  assert.ok(unblock.perms.includes("Pull requests 읽기"), "engine-pm-unblock.yml 행 권한에 'Pull requests 읽기' 없음");
  assert.ok(!unblock.perms.includes("Pull requests 읽기·쓰기"), "engine-pm-unblock.yml 행은 PR을 읽기만 함 — 'Pull requests 읽기·쓰기'로 넓히지 않음");
  // codex-lock.mjs: BOT_PAT 으로 /actions/runs/{id} 를 읽어 묵은 잠금 회수 여부를 정한다 → Codex 잠금을 쓰는 워크플로 행은 Actions 읽기
  const lockSrc = read("scripts/orch/codex-lock.mjs");
  assert.ok(lockSrc.includes("/actions/runs/${owner}") && lockSrc.includes("process.env.BOT_PAT"), "codex-lock.mjs 가 BOT_PAT 으로 Actions run 을 읽지 않음 — 이 단언의 전제가 바뀜");
  const lockUsers = actual.filter((f) => fs.readFileSync(path.join(wfDir, f), "utf8").includes("codex-lock.mjs"));
  assert.ok(lockUsers.length > 0, "codex-lock.mjs 를 부르는 워크플로가 없음(검사 대상이 비어 있음)");
  // 호출 파일 행('엔진 본문과 같음')은 같은 이름의 engine-*.yml 행 권한으로 본다
  const permsOf = (f: string) => { const p = rowOf(f).perms; return p === "엔진 본문과 같음" ? rowOf(`engine-${f}`).perms : p; };
  const noActions = lockUsers.filter((f) => !permsOf(f).includes("Actions 읽기"));
  assert.deepEqual(noActions, [], `Codex 잠금을 쓰는 워크플로 행 권한에 'Actions 읽기' 없음: ${noActions.join(", ")}`);

  // (b) 권한표: 시험장 행 + 권한 출처 구분(직접 사용 / 발급 공통 / 시험장 자체)
  const s2 = section(botPat, "## 2.", "## ");
  assert.ok(s2, "BOT_PAT.md 에 '## 2.' 절 없음");
  assert.ok(lines(s2).filter((l) => l.startsWith("|") && l.includes("orch-sandbox")).length >= 1, "2절 표에 orch-sandbox 행 없음");
  for (const w of ["직접", "공통", "자체"]) assert.ok(s2.includes(w), `2절에 '${w}' 구분 문구 없음`);

  // (c) 교체 순서: 되돌리기·검증 대기·폐기 보류, 큐 등록 시각, 저장소별 Actions run 조회 200(공개 실행만으로는 증명 안 됨)
  const s3 = section(botPat, "## 3.", "## ");
  assert.ok(s3, "BOT_PAT.md 에 '## 3.' 절 없음");
  for (const w of ["https://github.com/settings/personal-access-tokens", "검증 대기", "폐기", "큐에 등록", "/actions/runs/{id}", "200", "비공개"]) assert.ok(s3.includes(w), `3절에 '${w}' 없음`);

  // (d) 토큰 접두사 없음 — 접두사는 조각을 이어 만들어 이 파일에도 한 덩어리로 나오지 않게 한다
  const banned = [["gh", "p_"].join(""), ["github", "_pat_"].join(""), ["s", "k-"].join("")];
  for (const b of banned) assert.ok(!botPat.includes(b), `BOT_PAT.md 에 토큰 접두사가 있음 (${b.length}자)`);

  // (e) 매뉴얼 8장 BOT_PAT 행 · 11장 카나리 줄 (발급 권한에 Actions 읽기 포함)
  const manual = read("docs/ORCH_MANUAL.md");
  const m8 = section(manual, "## 8.", "## ");
  assert.ok(m8, "ORCH_MANUAL 8장 없음");
  const rows = lines(m8).filter((l) => l.startsWith("| `BOT_PAT` |"));
  assert.equal(rows.length, 1, "8장 BOT_PAT 행이 정확히 1개여야 함");
  for (const w of ["BOT_PAT.md", "orch-sandbox", "Actions 읽기"]) assert.ok(rows[0].includes(w), `8장 BOT_PAT 행에 '${w}' 없음`);
  const m11 = section(manual, "## 11.", "## ");
  assert.ok(m11, "ORCH_MANUAL 11장 없음");
  const canary = lines(m11).filter((l) => l.includes("카나리: 허브 main"));
  assert.equal(canary.length, 1, "11장 카나리 줄이 정확히 1개여야 함");
  for (const w of ["BOT_PAT.md", "Actions 읽기"]) assert.ok(canary[0].includes(w), `11장 카나리 줄에 '${w}' 없음`);
  assert.ok(!canary[0].includes("시험장 Contents·Issues·Pull requests 읽기·쓰기가 필요합니다"), "11장 카나리 줄에 직접 사용·발급 권한을 섞은 옛 문장이 남음");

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

test("docs T3: retro 순찰 집계 코드 주석 버전 = 패치노트", () => {
  const notes = PATCH_NOTES.filter((n) => n.title.includes("순찰 실행 수"));
  assert.equal(notes.length, 1, "패치노트에 title '순찰 실행 수' 항목이 정확히 1개여야 함");
  const v = notes[0].version;
  const src = lines(read("scripts/retro.mjs"));
  const hdr = src.filter((l) => l.includes("patrol runs ("));
  assert.equal(hdr.length, 1, `retro.mjs 'patrol runs (' 줄이 정확히 1개여야 함: ${JSON.stringify(hdr)}`);
  assert.ok(hdr[0].includes(`patrol runs (${v})`), `retro.mjs 헤더 주석 버전 ≠ ${v}: ${hdr[0]}`);
  const idx = src.findIndex((l) => l.includes("const patrol = await collectPatrol("));
  assert.ok(idx > 0, "retro.mjs 에서 'const patrol = await collectPatrol(' 줄을 찾지 못함");
  assert.ok(src[idx - 1].trim().startsWith(`// ${v}: 순찰 실행 수`), `retro.mjs 호출부 앞 주석 버전 ≠ ${v}: ${src[idx - 1]}`);
  const tl = lines(read("scripts/retro.test.mjs")).filter((l) => l.includes(": 순찰 실행 집계"));
  assert.equal(tl.length, 1, `retro.test.mjs ': 순찰 실행 집계' 줄이 정확히 1개여야 함: ${JSON.stringify(tl)}`);
  assert.ok(tl[0].includes(`${v}: 순찰 실행 집계`), `retro.test.mjs 주석 버전 ≠ ${v}: ${tl[0]}`);
});

test("docs T4: PM_HANDOFF 체크리스트 12번 paths·needs 누락 설명 = 엔진 동작", () => {
  const sec = section(read("docs/PM_HANDOFF.md"), "## 계획 작성 체크리스트", "## ");
  assert.ok(sec !== null, "PM_HANDOFF '## 계획 작성 체크리스트' 구간을 찾지 못함");
  const found = lines(sec).filter((l) => l.startsWith("12. **`paths`·`needs`는 모든 스텝에**"));
  assert.equal(found.length, 1, `체크리스트 12번 줄이 정확히 1개여야 함: ${JSON.stringify(found)}`);
  const l12 = found[0];
  assert.ok(!l12.includes("`ORCH_PARALLEL`을 켜도 한 스텝씩"), "일부 누락만으로 계획 전체가 순차라고 단정함");
  for (const s of ["바로 앞 스텝", "같이 열리지 않", "상한이 2 이상", "하나도 없으면", "2.23.3"]) {
    assert.ok(l12.includes(s), `12번 줄에 '${s}' 가 없음: ${l12}`);
  }
  const core = read("scripts/orch/core.mjs");
  for (const s of ["step.needs ?? (step.id > 1 ? [step.id - 1] : [])", "if (cap < 2) return false;"]) {
    assert.ok(core.includes(s), `엔진 core.mjs 에 '${s}' 가 없음 — 엔진이 바뀌었으니 PM_HANDOFF 12번을 다시 볼 것`);
  }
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
  assert.ok(read("docs/PM_HANDOFF.md").includes(`publish (${v}): comment failure keeps 'not told' state`));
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

test("docs T7: health 보고서 막힌 호출 세기 문장 = 매뉴얼·패치노트 (2.94.1 한계 → 2.95.1 총수로 고침)", () => {
  for (const v of ["2.94.1", "2.95.1"]) {
    const notes = PATCH_NOTES.filter((n) => n.version === v);
    assert.equal(notes.length, 1, v);
    assert.ok(notes[0].title.includes("건강검진"), notes[0].title);
  }
  const count = (s: string, sub: string) => s.split(sub).length - 1;
  const hm = "권한에 막힌 호출 수는 스텝 PR에 적힌 줄만 세요(엔진 2.95.1부터 줄에 총수가 적혀 다 세고, 이름을 못 적은 9종째부터는 '그 밖'으로 묶어요. 그 전 줄은 많은 순 8종까지만 적혀 실제보다 적을 수 있어요).";
  assert.equal(count(read("scripts/health.mjs"), hm), 1);
  const man = "이 설명은 `[health]` Issue 본문의 기준 설명에도 적어요.";
  const manual = read("docs/ORCH_MANUAL.md");
  assert.equal(count(manual, man), 1);
  const line = lines(manual).find((l) => l.includes(man)) ?? "";
  assert.ok(line.includes("권한에 막힌 호출 N번") && line.includes("상황판 2.94.1") && line.includes("2.95.1"), "같은 줄에 새 형식·옛 한계");
});

test("docs T8: health 실행 실패 일부 조회·1000건 한계 = 매뉴얼·패치노트", () => {
  const notes = PATCH_NOTES.filter((n) => n.version === "2.94.3");
  assert.equal(notes.length, 1);
  assert.ok(notes[0].title.includes("건강검진"), notes[0].title);
  const count = (s: string, sub: string) => s.split(sub).length - 1;
  const hm = "막힌 호출 조회는 하루 안에 갱신된 PR·댓글을 각각 최대 1000건까지만 읽어서, 그보다 많으면 일부가 빠질 수 있어요.";
  assert.equal(count(read("scripts/health.mjs"), hm), 1);
  const manual = read("docs/ORCH_MANUAL.md");
  const m1 = "실행 실패는 세 종류(failure·startup_failure·timed_out)로 나눠 읽는데, GitHub가 한 종류 조회를 거절(422)하면 나머지만 세고, 그 밖의 오류로 일부를 못 읽으면 읽은 건수는 그대로 세면서 읽기 실패 🟡로 알려요(상황판 2.94.3).";
  const m2 = "이 조회 한계도 `[health]` Issue 기준 설명에 적어요(상황판 2.94.3).";
  assert.equal(count(manual, m1), 1);
  assert.equal(count(manual, m2), 1);
});
