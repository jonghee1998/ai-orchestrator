import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { AGENT_ORDER } from "./agents";
import type { OrchRun, UsageView } from "./model";
import {
  agentsReadLines, decisionsCountText, decisionsEmptyText, idleText, retroEmptyText, runsReadLines, usageEmptyText, usageReadLines,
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
    ["aiJobsError만", [OK, JOBS], (a) => (a === "opus" || a === "fable" ? "확인 불가" : "쉬는 중")],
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
  for (const f of ["agentsReadLines(", "idleText(", "runsReadLines(", "decisionsEmptyText(", "decisionsCountText(", "usageReadLines(", "usageEmptyText(", "retroEmptyText(", "heldLaneText("])
    assert.ok(panels.includes(f), f);
  for (const t of ["모든 작업이 자동으로 진행 중입니다", "아직 회고가 없습니다", "아직 사용량 기록이 없습니다"]) assert.ok(!panels.includes(t), t);
  assert.match(panels, /key=\{`[^`]*\$\{it\.step\}[^`]*`\}/);
});

test("readNotes: 소스 — 승인 대기 계획 없음은 오류 없을 때만", () => {
  const i = panels.indexOf("승인 대기 계획 없음</p>");
  assert.ok(i > 0);
  const before = panels.slice(Math.max(0, i - 200), i);
  assert.match(before, /!errors\.length\s*&&/);
});
