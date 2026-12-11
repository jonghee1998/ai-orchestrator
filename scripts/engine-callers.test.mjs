import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectCaller, dropSchedule, calleesOf } from "./engine-callers.mjs";

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reg = JSON.parse(fs.readFileSync(path.join(HUB, "docs/projects.json"), "utf8"));
const wf = (f) => fs.readFileSync(path.join(HUB, ".github/workflows", f), "utf8");

test("엔진 호출 파일: 모든 엔진 워크플로가 허브의 engine-<이름>.yml 하나를 부르고, 본문이 있음", () => {
  for (const f of reg.engine.workflows) {
    const y = wf(f);
    assert.deepEqual(calleesOf(y), [`engine-${f}`], f);
    assert.ok(fs.existsSync(path.join(HUB, ".github/workflows", `engine-${f}`)), `engine-${f}`);
    assert.match(y, /^      engine_ref: main$/m, `${f}: 허브는 같은 커밋의 엔진(main)`);
    assert.match(y, /^permissions: \{\}$/m, `${f}: 호출 파일 자체는 권한 없음`);
  }
});

test("엔진 본문: scripts/orch는 허브에서 받은 $RUNNER_TEMP/orch로만 부르고, 정기 실행·작업 공간 scripts/orch를 쓰지 않음", () => {
  for (const f of fs.readdirSync(path.join(HUB, ".github/workflows")).filter((f) => f.startsWith("engine-"))) {
    const y = wf(f);
    assert.match(y, /^  workflow_call:$/m, f);
    assert.doesNotMatch(y, /^\s+schedule:/m, `${f}: 트리거는 호출 파일에`);
    assert.doesNotMatch(y, /(^|[\s"'])(\.\/)?scripts\/orch\/[\w-]+\.mjs/m, `${f}: 작업 공간의 scripts/orch를 부름`);
    if (/\$RUNNER_TEMP\/orch\//.test(y)) assert.match(y, /Engine scripts \(hub, pinned ref\)/, `${f}: 엔진을 받는 단계 없음`);
  }
});

test("projectCaller: 허브 호출 파일 → 프로젝트(engine-stable)·시험장(engine-canary, 정기 실행 없음)", () => {
  const y = wf("orchestrator.yml");
  const p = projectCaller(y, { hub: reg.hub, ref: reg.engine.stableRef });
  assert.match(p, new RegExp(`uses: ${reg.hub}/\\.github/workflows/engine-orchestrator\\.yml@engine-stable$`, "m"));
  assert.match(p, /^      engine_ref: engine-stable$/m);
  assert.match(p, /^  schedule:$/m);
  assert.equal(p.split("\n").length, y.split("\n").length, "나머지 글자는 그대로");
  const c = projectCaller(y, { hub: reg.hub, ref: reg.engine.canaryRef, noSchedule: true });
  assert.match(c, /@engine-canary$/m);
  assert.doesNotMatch(c, /schedule:|cron:/);
  assert.match(c, /^  workflow_dispatch:$/m);
  assert.throws(() => projectCaller(y, { hub: "x; rm", ref: "main" }));
});

test("dropSchedule: schedule 블록만 빼고 다음 트리거는 남김", () => {
  const y = "on:\n  push:\n    branches: [main]\n  schedule:\n    - cron: \"1 * * * *\"   # a\n    - cron: \"2 * * * *\"\n  workflow_dispatch:\n    inputs: {}\n\npermissions: {}\n";
  assert.equal(dropSchedule(y), "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n    inputs: {}\n\npermissions: {}\n");
});

test("브랜치 정리: 엔진이 기대는 브랜치(main·engine-stable·engine-canary, 호출 파일의 @engine-*)는 지우지 않음", () => {
  const y = wf("engine-cleanup-branches.yml");
  const keepLine = y.split("\n").find((l) => /> "\$keep"$/.test(l.trim()) && !/>>/.test(l));
  assert.ok(keepLine, "keep 목록을 처음 쓰는 줄 없음");
  const names = new Set(["main", reg.engine.stableRef, reg.engine.canaryRef]);
  // 허브 어디서든 @engine-<이름>으로 부르는 브랜치도 모두 포함(새 승격 브랜치를 추가하고 keep을 빠뜨리는 것을 막음)
  for (const f of fs.readdirSync(path.join(HUB, ".github/workflows"))) for (const m of wf(f).matchAll(/@(engine-[a-z]+)\b/g)) names.add(m[1]);
  for (const n of names) assert.match(keepLine, new RegExp(`(^|\\s)${n}(\\s|$)`), `keep 목록에 ${n} 없음`);
});
