import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { AGENT_ORDER } from "./agents";
import type { OrchRun, UsageView } from "./model";
import { PATCH_NOTES } from "../patchnotes";
import {
  columnUnknown, hiddenPlansText, phaseHeadText, phaseUpcomingText, plansEmpty, plansUnknown, remainingHeadText,
  agentsReadLines, decisionRuns, decisionsCountText, decisionsEmptyText, idleText, retroEmptyText, runsReadLines, usageEmptyText, usageReadLines,
} from "./readNotes";

const panels = fs.readFileSync(path.join(process.cwd(), "src/components/orch/OrchPanels.tsx"), "utf8");
const lanesRun = (number: number, lanesError?: string | null) => ({ number, ...(lanesError === undefined ? {} : { lanesError }) }) as OrchRun;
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

test("readNotes: agentsReadLines 레인 오류", () => {
  const repo = { repo: "o/a", runs: [lanesRun(7, "동시 진행 스텝을 읽지 못함"), lanesRun(8, null), lanesRun(9), lanesRun(10, "x")] };
  assert.deepEqual(agentsReadLines([repo]), ["a #7 동시 진행 스텝을 읽지 못해 일부만 표시", "a #10 동시 진행 스텝을 읽지 못해 일부만 표시"]);
  assert.deepEqual(agentsReadLines([{ repo: "o/a", runs: [lanesRun(8, null), lanesRun(9)] }]), []);
});

test("readNotes: 저장소 둘 중 두 번째만 오류", () => {
  const second = { repo: "o/b", runsError: "HTTP 500", aiJobsError: "잘림", switchesError: "HTTP 403", usageError: "깨짐", retroError: "배열 아님", runs: [lanesRun(3, "e")] };
  const repos = [{ repo: "o/a" }, second];
  assert.deepEqual(agentsReadLines(repos), [
    "b 작업 불러오기 실패 · HTTP 500",
    "b Actions AI 작업 불러오기 실패 · 잘림",
    "b 스위치 불러오기 실패 · HTTP 403 (모두 켜짐으로 계산)",
    "b #3 동시 진행 스텝을 읽지 못해 일부만 표시",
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
  for (const f of ["agentsReadLines(", "idleGroups(", "runsReadLines(", "decisionsEmptyText(", "decisionsCountText(", "usageReadLines(", "usageEmptyText(", "retroEmptyText(", "heldLaneText(", "decisionRuns("])
    assert.ok(panels.includes(f), f);
  for (const t of ["모든 작업이 자동으로 진행 중입니다", "아직 회고가 없습니다", "아직 사용량 기록이 없습니다"]) assert.ok(!panels.includes(t), t);
  assert.match(panels, /key=\{`[^`]*\$\{it\.step\}[^`]*`\}/);
});

test("readNotes: decisionRuns는 결정 목록에 남길 run만 받은 순서대로 돌려준다", () => {
  const mk = (number: number, extra: Partial<OrchRun>) => ({ number, needsUser: false, status: "implementing", held: null, ...extra }) as OrchRun;
  const lane = (step: number, held: string | null) => ({ step, held }) as unknown as NonNullable<OrchRun["lanes"]>[number];
  const runs = [
    mk(1, { needsUser: true, status: "awaiting_merge" }),
    mk(2, { held: "한도 대기" }),
    mk(3, { lanes: [lane(1, "앞 스텝 대기"), lane(2, null)] }),
    mk(4, { status: "blocked", blockedWait: "pm" }),
    mk(5, { status: "blocked", blockedWait: "resume" }),
    mk(6, {}),
    mk(7, { status: "done" }),
  ];
  const before = JSON.stringify(runs);
  assert.deepEqual(decisionRuns(runs).map((r) => r.number), [1, 2, 3, 4, 5]);
  assert.equal(JSON.stringify(runs), before, "입력을 바꾸지 않음");
  assert.deepEqual(decisionRuns([...runs].reverse()).map((r) => r.number), [5, 4, 3, 2, 1], "받은 순서 그대로");
  assert.deepEqual(decisionRuns([]), []);
  assert.deepEqual(decisionRuns([runs[5], runs[6]]), []);
});

test("readNotes: 소스 — tone은 blockedWait 있는 blocked만 회색", () => {
  const m = /const tone = \(r: OrchRun\) =>\n([\s\S]*?);\n/.exec(panels);
  assert.ok(m, "tone 함수");
  const lines = m[1].split("\n").map((s) => s.trim());
  assert.match(lines[0], /^r\.status === "blocked" && r\.blockedWait \? "bg-unknown\/10 text-text-muted"/);
  assert.match(lines[1], /^: r\.status === "blocked" \? "bg-danger\/10 text-danger"/);
  assert.match(panels, /filter\(\(r\) => r\.needsUser\)\.length/, "숫자는 needsUser만 센다");
});

test("readNotes: DESIGN.md 작업 상태 배지 표에 blockedWait 줄이 있다", () => {
  const design = fs.readFileSync(path.join(process.cwd(), "DESIGN.md"), "utf8");
  assert.match(design, /\| 저절로 이어질 멈춤 \(blocked \+ blockedWait\) \| `bg-unknown\/10 text-text-muted` \|/);
});

test("readNotes: docs/changes에 DESIGN.md를 가리키는 engine false 기록이 있다", () => {
  const dir = path.join(process.cwd(), "docs/changes");
  const hit = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))
    .filter((j) => j.engine === false && Array.isArray(j.docs) && j.docs.includes("DESIGN.md"));
  assert.ok(hit.length >= 1);
});

test("readNotes: 소스 — 승인 대기 계획 없음은 오류 없을 때만", () => {
  const i = panels.indexOf("승인 대기 계획 없음</p>");
  assert.ok(i > 0);
  const before = panels.slice(Math.max(0, i - 200), i);
  assert.match(before, /!errors\.length\s*&&/);
});

const ERRS = { none: {}, runs: { runsError: "HTTP 500" }, plans: { plansError: "잘림" }, ideas: { ideasError: "배열 아님" } };

test("readNotes: columnUnknown 16개 표", () => {
  // 칸 1(검토)=ideasError, 2(계획)=runsError|plansError, 3·4(개발·통합)=runsError
  const want: Record<string, boolean[]> = {
    none: [false, false, false, false],
    runs: [false, true, true, true],
    plans: [false, true, false, false],
    ideas: [true, false, false, false],
  };
  let count = 0;
  for (const [name, e] of Object.entries(ERRS)) for (const n of [1, 2, 3, 4]) {
    assert.equal(columnUnknown(e, n), want[name][n - 1], `${name} 칸${n}`);
    count++;
  }
  assert.equal(count, 16);
  assert.equal(columnUnknown({ runsError: null, plansError: null, ideasError: null }, 2), false);
  assert.equal(columnUnknown({ plansError: "   " }, 2), true, "공백만 있는 글자도 오류 글자");
});

test("readNotes: remainingHeadText 글자 그대로", () => {
  const both = { runsError: "a", plansError: "b" };
  const rows: [string, object][] = [["none", {}], ["runs", ERRS.runs], ["plans", ERRS.plans], ["both", both]];
  const want = (left: number | null, unknown: boolean) =>
    left === null ? (unknown ? "남은 할 일 확인 불가" : "남은 할 일 없음") : unknown ? `남은 할 일 ${left}과정 · 일부 확인 불가` : `남은 할 일 ${left}과정`;
  for (const left of [null, 0, 26]) for (const [name, e] of rows) assert.equal(remainingHeadText(left, e), want(left, name !== "none"), `${left} ${name}`);
  assert.equal(remainingHeadText(null, {}), "남은 할 일 없음");
  assert.equal(remainingHeadText(26, {}), "남은 할 일 26과정");
  assert.equal(remainingHeadText(0, {}), "남은 할 일 0과정");
  assert.equal(remainingHeadText(null, both), "남은 할 일 확인 불가");
  assert.equal(remainingHeadText(26, ERRS.runs), "남은 할 일 26과정 · 일부 확인 불가");
  // ideasError만 있으면 모름으로 치지 않는다
  assert.equal(remainingHeadText(null, ERRS.ideas), "남은 할 일 없음");
  assert.equal(remainingHeadText(26, ERRS.ideas), "남은 할 일 26과정");
});

test("readNotes: phaseHeadText 네 경우와 phaseUpcomingText", () => {
  const c = { done: 2, total: 6 };
  assert.equal(phaseHeadText(c, false, {}), "");
  assert.equal(phaseHeadText(c, false, ERRS.runs), "");
  assert.equal(phaseHeadText(c, true, {}), "단계 2/6 완료 · ");
  assert.equal(phaseHeadText(c, true, ERRS.runs), "단계 확인 불가 · ");
  assert.equal(phaseHeadText(c, true, ERRS.plans), "단계 2/6 완료 · ");
  assert.equal(phaseHeadText(c, true, ERRS.ideas), "단계 2/6 완료 · ");
  assert.equal(phaseUpcomingText(ERRS.runs), "확인 불가");
  assert.equal(phaseUpcomingText({}), "예정");
  assert.equal(phaseUpcomingText(ERRS.plans), "예정");
  assert.equal(phaseUpcomingText(ERRS.ideas), "예정");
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
  for (const f of ["readNotes.test.ts", "lanes.test.ts", "agents.lanes.test.ts", "github.test.ts"]) {
    assert.ok(line.includes(f), f);
    assert.ok(fs.existsSync(path.join(process.cwd(), "src/lib/orch", f)), `${f} 파일 없음`);
  }
});

test("readNotes: 문서 표 — 프로젝트 행", () => {
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
  const row = read("docs/ORCH_MANUAL.md").split("\n").filter((l) => l.startsWith("| 프로젝트 |"));
  assert.equal(row.length, 1);
  for (const t of ["남은 할 일 확인 불가", "단계 확인 불가"]) assert.ok(row[0].includes(t), t);
});

test("readNotes: 소스 — 칸·줄 모름 표시", () => {
  for (const f of ["columnUnknown(", "remainingHeadText(", "phaseHeadText(", "phaseUpcomingText("]) assert.ok(panels.includes(f), f);
  for (const t of ["개발 남은 일 확인 불가", "일부 확인 불가", "읽지 못해 확인할 수 없습니다"]) assert.ok(panels.includes(t), t);
  // StageProcess는 모름이고 항목 0개면 그려지지 않는다
  assert.match(panels, /const unknown = columnUnknown\(v, c\.n\) && c\.items\.length === 0;/);
  assert.match(panels, /\{!unknown && <StageProcess c=\{c\} \/>\}/);
  assert.match(panels, /unknown \? "\?" : c\.items\.length/);
  assert.match(panels, /unknown \? "\?" : n \?\? 0/);
  // 정상일 때 글은 그대로
  for (const t of ["개발 남은 일 없음", "이 단계에서 남은 일 없음", "지금 없음", "예정 단계", "단계별"]) assert.ok(panels.includes(t), t);
});

const BROKEN = [{ repo: "o/a", number: 18, url: "https://example.test/18", name: "계획 #18", error: "형식 오류" }];

test("readNotes: columnUnknown은 brokenPlans·plansHidden이 있을 때만 2번 칸을 모름으로 친다 (완료 1)", () => {
  const rows: [string, object, boolean][] = [
    ["brokenPlans 1개", { brokenPlans: BROKEN }, true],
    ["plansHidden 1", { plansHidden: 1 }, true],
    ["brokenPlans []·plansHidden 0", { brokenPlans: [], plansHidden: 0 }, false],
    ["칸 없음", {}, false],
    ["plansHidden 음수", { plansHidden: -1 }, false],
  ];
  for (const [name, e, want] of rows) {
    assert.equal(columnUnknown(e, 2), want, name);
    assert.equal(plansUnknown(e), want, `plansUnknown ${name}`);
    for (const n of [1, 3, 4]) assert.equal(columnUnknown(e, n), false, `${name} 칸${n}은 그대로`);
  }
  assert.equal(plansUnknown({ runsError: "e" }), true);
  assert.equal(plansUnknown({ plansError: "e" }), true);
  assert.equal(phaseHeadText({ done: 1, total: 2 }, true, { brokenPlans: BROKEN, plansHidden: 2 }), "단계 1/2 완료 · ");
  assert.equal(phaseUpcomingText({ plansHidden: 1 } as object), "예정");
});

test("readNotes: plansEmpty 표 (완료 2)", () => {
  const plan = { repo: "o/a", number: 1 } as never;
  const rows: [string, object[], boolean][] = [
    ["모두 없음", [{ repo: "o/a", plans: [], plansError: null, brokenPlans: [], plansHidden: 0 }], true],
    ["brokenPlans만", [{ repo: "o/a", plans: [], plansError: null, brokenPlans: BROKEN, plansHidden: 0 }], false],
    ["plansHidden만", [{ repo: "o/a", plans: [], plansError: null, brokenPlans: [], plansHidden: 1 }], false],
    ["plansError만", [{ repo: "o/a", plans: [], plansError: "HTTP 500", brokenPlans: [], plansHidden: 0 }], false],
    ["plans 1개만", [{ repo: "o/a", plans: [plan], plansError: null, brokenPlans: [], plansHidden: 0 }], false],
    ["옛 응답(두 칸 없음)", [{ repo: "o/a", plans: [], plansError: null }], true],
    ["옛 응답(plans도 없음)", [{ repo: "o/a" }], true],
    ["저장소 하나만 brokenPlans", [{ repo: "o/a", plans: [] }, { repo: "o/b", plans: [], brokenPlans: BROKEN }], false],
    ["저장소 목록 없음", [], true],
  ];
  for (const [name, repos, want] of rows) assert.equal(plansEmpty(repos as never), want, name);
});

test("readNotes: hiddenPlansText와 decisionsEmptyText·remainingHeadText (완료 3)", () => {
  assert.equal(remainingHeadText(null, { brokenPlans: BROKEN }), "남은 할 일 확인 불가");
  assert.equal(remainingHeadText(26, { plansHidden: 1 }), "남은 할 일 26과정 · 일부 확인 불가");
  assert.equal(remainingHeadText(26, { brokenPlans: [], plansHidden: 0 }), "남은 할 일 26과정");
  const both = [{ repo: "o/a", runsError: "HTTP 500", brokenPlans: BROKEN }];
  assert.equal(decisionsEmptyText(both), "확인 불가 — 작업을 읽지 못한 프로젝트가 있습니다.");
  assert.equal(decisionsEmptyText([{ repo: "o/a", brokenPlans: BROKEN }]), "형식을 읽지 못한 계획이 있습니다 — 승인 대기 계획 칸을 확인하세요.");
  assert.equal(decisionsEmptyText([{ repo: "o/a", brokenPlans: [] }, { repo: "o/b" }]), "없음 — 모든 작업이 자동으로 진행 중입니다.");
  for (const n of [undefined, 0, -1]) assert.equal(hiddenPlansText("o/a", n), null, String(n));
  assert.equal(hiddenPlansText("o/orch-screens", 3), "orch-screens 승인 대기 계획 3개 더 있음");
});

test("readNotes: 소스 — 읽지 못한 계획·숨은 수 표시 (완료 5)", () => {
  for (const f of ["runStepText(", "stepRef(", "plansUnknown(", "plansEmpty(", "hiddenPlansText("]) assert.ok(panels.includes(f), f);
  assert.ok(!panels.includes("`스텝 ${r.passed}/${r.total} 통과"), "스텝 글을 직접 만들지 않음");
  assert.ok(!panels.includes("`Step ${r.step}/${r.total}`") && !/`Step \$\{[^}]*\}\/\$\{r\.total\}`/.test(panels), "Step 글을 직접 만들지 않음");
  for (const t of ["orch-broken-plan-", "형식 오류"]) assert.ok(panels.includes(t), t);
  assert.match(panels, /\{!errors\.length && plansEmpty\(repos\) && <p /);
  // 이른 return 갈래도 깨진 계획 줄을 그린다
  const def = /const (\w+) = broken\.map\(/.exec(panels);
  assert.ok(def, "깨진 계획 줄 변수");
  const early = /if \(!plans\.length\) return [^\n]*/.exec(panels)?.[0] ?? "";
  assert.ok(early.includes(`{${def[1]}}`), "이른 return 갈래가 깨진 계획 줄 변수를 쓴다");
  assert.ok(early.includes("{hiddenLines}"), "이른 return 갈래가 숨은 수 줄을 쓴다");
  assert.ok(early.includes("plansTitle"), "이른 return 갈래가 제목을 그린다");
  assert.match(panels, /<WorkName className="font-semibold">\{b\.name\}<\/WorkName>/);
  assert.match(panels, /계획 #\{b\.number\} 형식을 읽지 못함 · PM 브리핑에서 확인/);
  assert.match(panels, /issues\?q=is%3Aissue\+is%3Aopen\+in%3Atitle\+plan/);
});
