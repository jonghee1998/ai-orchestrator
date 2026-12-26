import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { AGENT_ORDER } from "./agents";
import type { UsageView } from "./model";
import { PATCH_NOTES } from "../patchnotes";
import {
  agentsReadLines, decisionsCountText, decisionsEmptyText, idleText, retroEmptyText, runsReadLines, usageEmptyText, usageReadLines,
} from "./readNotes";

const panels = fs.readFileSync(path.join(process.cwd(), "src/components/orch/OrchPanels.tsx"), "utf8");
const usage = {} as UsageView;

const OK = { repo: "o/a" };
const RUNS = { repo: "o/b", runsError: "HTTP 500" };
const JOBS = { repo: "o/b", aiJobsError: "목록이 잘림" };
const SWITCH = { repo: "o/b", switchesError: "HTTP 403" };

test("readNotes: idleText 다섯 행 × 네 경우", () => {
  const cases: [string, { repo: string }[], (a: string) => string][] = [
    ["오류 없음", [OK], () => "쉬는 중"],
    ["runsError만", [OK, RUNS], () => "확인 불가"],
    ["aiJobsError만", [OK, JOBS], (a) => (a !== "user" ? "확인 불가" : "쉬는 중")],
    ["switchesError만", [OK, SWITCH], () => "쉬는 중"],
  ];
  assert.deepEqual([...AGENT_ORDER], ["sonnet", "opus", "fable", "codex", "user"]);
  for (const [name, repos, want] of cases) for (const a of AGENT_ORDER) assert.equal(idleText(a, repos), want(a), `${name} ${a}`);
});

test("readNotes: 저장소 둘 중 두 번째만 오류", () => {
  const second = { repo: "o/b", runsError: "HTTP 500", aiJobsError: "잘림", switchesError: "HTTP 403", usageError: "깨짐", retroError: "배열 아님" };
  const repos = [{ repo: "o/a" }, second];
  assert.deepEqual(agentsReadLines(repos), [
    "b 작업 불러오기 실패 · HTTP 500",
    "b Actions AI 작업 불러오기 실패 · 잘림",
    "b 스위치 불러오기 실패 · HTTP 403 (모두 켜짐으로 계산)",
  ]);
  assert.deepEqual(runsReadLines(repos), ["b 작업 불러오기 실패 · HTTP 500"]);
  assert.equal(decisionsEmptyText(repos), "확인 불가 — 작업을 읽지 못한 프로젝트가 있습니다.");
  assert.deepEqual(usageReadLines(repos), ["b 사용량 기록 불러오기 실패 · 깨짐"]);
  assert.equal(usageEmptyText(repos), "사용량 기록을 확인할 수 없습니다.");
  assert.equal(retroEmptyText(repos), "회고 불러오기 실패 · 배열 아님");
  // 다른 저장소에 사용량 기록이 있으면 오류 줄 없음
  const withUsage = [{ repo: "o/a", usage }, second];
  assert.deepEqual(usageReadLines(withUsage), []);
  assert.equal(usageEmptyText(withUsage), "아직 사용량 기록이 없습니다. 엔진의 usage 작업이 처음 돌면 표시됩니다.");
});

test("readNotes: 빈 저장소 목록", () => {
  assert.deepEqual(agentsReadLines([]), []);
  assert.deepEqual(runsReadLines([]), []);
  assert.deepEqual(usageReadLines([]), []);
  assert.equal(decisionsEmptyText([]), "없음 — 모든 작업이 자동으로 진행 중입니다.");
  assert.equal(usageEmptyText([]), "아직 사용량 기록이 없습니다. 엔진의 usage 작업이 처음 돌면 표시됩니다.");
  assert.equal(retroEmptyText([]), "아직 회고가 없습니다. 매주 일요일 01:00에 지난 7일을 돌아봅니다.");
  assert.equal(decisionsCountText(2, []), "2");
  assert.equal(idleText("sonnet", []), "쉬는 중");
});

test("readNotes: decisionsCountText", () => {
  assert.equal(decisionsCountText(0, [RUNS]), "확인 불가");
  assert.equal(decisionsCountText(0, [OK]), "0");
  assert.equal(decisionsCountText(3, [RUNS]), "3");
});

test("readNotes: 오류가 없으면 기존 화면 문구 그대로", () => {
  const repos = [{ repo: "o/a", usageError: null, retroError: null, runsError: null }, { repo: "o/b" }];
  assert.equal(decisionsEmptyText(repos), "없음 — 모든 작업이 자동으로 진행 중입니다.");
  assert.equal(usageEmptyText(repos), "아직 사용량 기록이 없습니다. 엔진의 usage 작업이 처음 돌면 표시됩니다.");
  assert.equal(retroEmptyText(repos), "아직 회고가 없습니다. 매주 일요일 01:00에 지난 7일을 돌아봅니다.");
});

test("readNotes: 소스 — OrchPanels가 함수를 쓴다", () => {
  for (const f of ["agentsReadLines(", "idleGroups(", "runsReadLines(", "decisionsEmptyText(", "decisionsCountText(", "usageReadLines(", "usageEmptyText(", "retroEmptyText(", "decisionRuns("])
    assert.ok(panels.includes(f), f);
  for (const t of ["모든 작업이 자동으로 진행 중입니다", "아직 회고가 없습니다", "아직 사용량 기록이 없습니다"]) assert.ok(!panels.includes(t), t);
  assert.match(panels, /key=\{`[^`]*\$\{it\.step\}[^`]*`\}/);
});

test("readNotes: docs/changes에 DESIGN.md를 가리키는 engine false 기록이 있다", () => {
  const dir = path.join(process.cwd(), "docs/changes");
  const hit = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))
    .filter((j) => j.engine === false && Array.isArray(j.docs) && j.docs.includes("DESIGN.md"));
  assert.ok(hit.length >= 1);
});

// 숫자별 비교: a<b면 음수
const cmpVer = (a: string, b: string) => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
const handoffOk = (handoff: string, thisItem: string) => cmpVer(handoff, thisItem) >= 0;

test("readNotes: 문서 버전 — 뒤의 버전 올림에 깨지지 않음", () => {
  // 같은 버전·뒤로 올림은 통과, 앞은 실패, 두 자리 이상 숫자는 숫자로 비교
  for (const later of ["2.193.1", "2.194.0", "2.200.0", "3.0.0"]) assert.ok(handoffOk(later, "2.193.1"), later);
  for (const earlier of ["2.193.0", "2.9.0", "1.999.9"]) assert.ok(!handoffOk(earlier, "2.193.1"), earlier);
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
  // 2.196.0: PM_HANDOFF에는 버전을 안 적고 docs/changes/<번호>.json이 원본이다.
  const note = PATCH_NOTES.find((n) => n.items.some((t) => t.includes("고친 것 4(화면): 프로젝트 카드")));
  assert.ok(note, "이번 패치노트 항목이 없음");
  const rec = JSON.parse(read("docs/changes/2.198.1.json")) as { dev: string };
  assert.ok(rec.dev.includes(`상황판 ${note.version}:`), `변경 기록에 상황판 ${note.version} 줄이 없음`);
});

test("readNotes: PM_HANDOFF 줄의 오류 필드·테스트 파일", () => {
  const line = (JSON.parse(fs.readFileSync(path.join(process.cwd(), "docs/changes/2.198.1.json"), "utf8")) as { dev: string }).dev;
  assert.ok(line.includes("상황판 2.193.1:"), "이번 항목 줄이 없음");
  for (const f of ["aiJobsError", "usageError", "retroError"]) assert.ok(line.includes(f), f);
  // 기존부터 있던 필드를 '새로 더한 셋'으로 적지 않는다(셋 묶음 괄호 안에 없음)
  assert.ok(!/오류 필드 셋\([^)]*(runsError|plansError|ideasError)/.test(line), "기존 필드를 새 셋으로 적음");
  for (const f of ["readNotes.test.ts", "github.test.ts"]) {
    assert.ok(line.includes(f), f);
    assert.ok(fs.existsSync(path.join(process.cwd(), "src/lib/orch", f)), `${f} 파일 없음`);
  }
});

test("readNotes: 문서 표 — 프로젝트 행", () => {
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
  const row = read("docs/ORCH_MANUAL.md").split("\n").filter((l) => l.startsWith("| 프로젝트 |"));
  assert.equal(row.length, 1);
  for (const t of ["작업 불러오기 실패", "확인 불가", "읽기 실패"]) assert.ok(row[0].includes(t), t);
});

test("readNotes: 소스 — 프로젝트 탭은 못 읽은 것을 없음이라 하지 않는다", () => {
  const cards = fs.readFileSync(path.join(process.cwd(), "src/components/orch/ProjectCards.tsx"), "utf8");
  for (const t of ["작업 불러오기 실패 · ", "아이디어 불러오기 실패 · ", "로드맵 읽기 실패 · ", "단계 읽기 실패 · ", "확인 불가", "읽기 실패", "진행 중인 작업 없음"]) assert.ok(cards.includes(t), t);
  assert.match(cards, /v\.runsError \? <p[^>]*text-danger[^>]*>작업 불러오기 실패/);
});
