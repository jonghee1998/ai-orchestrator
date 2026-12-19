import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { decide, ALWAYS } from "./screens-needed.mjs";

const skip = ["docs/**", "scripts/orch/**", ".github/workflows/engine-*.yml", "*.md"];
const pr = (changed) => decide({ changed, skipPaths: skip, event: "pull_request" });

test("S2: 화면과 무관한 경로만 바뀐 PR이면 화면 테스트를 건너뜀", () => {
  assert.equal(pr(["docs/ORCH_MANUAL.md", "scripts/orch/main.mjs", ".github/workflows/engine-claude-work.yml", "README.md"]).run, false);
});

test("S2: 하나라도 목록 밖이면(새 경로 포함) 실행 — 빠뜨리면 느려질 뿐 놓치지 않음", () => {
  assert.equal(pr(["docs/a.md", "src/app/page.tsx"]).run, true);
  assert.equal(pr(["docs/a.md", "brand-new/thing.ts"]).run, true);
  assert.equal(pr(["scripts/screens/run.mjs"]).run, true, "화면 테스트 자체");
});

test("S2: 화면 테스트 설정이 바뀌면, main push면, 정보가 없으면 항상 실행", () => {
  for (const f of ALWAYS) assert.equal(pr(["docs/a.md", f]).run, true, f);
  assert.equal(decide({ changed: ["docs/a.md"], skipPaths: skip, event: "push" }).run, true);
  assert.equal(decide({ changed: null, skipPaths: skip, event: "pull_request" }).run, true, "git diff 실패");
  assert.equal(decide({ changed: [], skipPaths: skip, event: "pull_request" }).run, true, "빈 비교");
  assert.equal(decide({ changed: ["docs/a.md"], skipPaths: [], event: "pull_request" }).run, true, "목록 없음");
});

test("S2: 이 저장소의 screensSkipPaths는 화면 코드(src·public·scripts/screens·설정 파일)를 건너뛰지 않음", () => {
  const map = JSON.parse(fs.readFileSync(new URL("../../docs/impact-map.json", import.meta.url), "utf8"));
  if (!map.screensSkipPaths) return; // 아직 S2를 쓰지 않는 저장소
  for (const f of ["src/app/page.tsx", "src/lib/orch/github.ts", "public/icon.png", "scripts/screens/run.mjs", "package.json", "package-lock.json", "next.config.mjs", "tailwind.config.ts", "tsconfig.json", "app/main.py", "templates/index.html"])
    assert.equal(decide({ changed: [f], skipPaths: map.screensSkipPaths, event: "pull_request" }).run, true, `${f}는 화면 테스트 대상이어야 함`);
});

// 2.144.0 (사람 결정 12-20 "두 가지로 해"): 엔진 파일만 바뀐 PR은 화면 사진 검사를 건너뛴다(엔진 PR마다 약 1.5~2분).
// 화면 테스트가 쓰는 파일(screens-reads.mjs)은 목록에 걸려도 돌고, 패치노트는 한 줄 더하기만 하면 건너뛴다.
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { screensReads, screensJobScripts } from "./screens-reads.mjs";

const HUB = new URL("../../", import.meta.url).pathname;
const hubMap = JSON.parse(fs.readFileSync(path.join(HUB, "docs/impact-map.json"), "utf8"));
const hubDecide = (changed, addedOnly = ["src/lib/patchnotes.ts"]) => decide({
  changed, skipPaths: hubMap.screensSkipPaths, event: "pull_request",
  mustRun: [...screensReads(HUB).keys()], addOnlyPaths: hubMap.screensAddOnlyPaths, addedOnly,
});

test("2.144.0: 엔진 파일만 바뀐 허브 PR(#755·#756·#757 실제 파일 목록)은 화면 검사를 건너뜀", () => {
  const common = ["docs/ENGINE_QUEUE_PLAN.md", "docs/NEW_PROJECT.md", "docs/PM_HANDOFF.md", "scripts/orch/VERSION", "src/lib/patchnotes.ts"];
  for (const [pr, files] of [
    [755, [...common, "scripts/orch/flow.test.mjs", "scripts/orch/main.mjs"]],
    [756, [...common, "scripts/orch/mockup.mjs", "scripts/orch/mockup.test.mjs"]],
    [757, [...common, "docs/ORCH_MANUAL.md", "scripts/orch/flow.test.mjs", "scripts/orch/main.mjs", "scripts/orch/mockup.mjs", "scripts/orch/mockup.test.mjs", "scripts/orch/screen-gate.mjs", "scripts/orch/screen-gate.test.mjs"]],
  ]) assert.equal(hubDecide(files).run, false, `#${pr}: ${hubDecide(files).why}`);
  assert.equal(hubDecide(["scripts/orch/brand-new-engine-file.mjs", ".github/ISSUE_TEMPLATE/orch-plan.md"]).run, false, "새 엔진 파일도 목록에 더하지 않고 건너뜀");
  assert.equal(hubDecide(["scripts/orch/core.mjs", "scripts/orch/plan-review.mjs"]).run, false, "가짜 데이터용 엔진 import는 test 잡이 봄");
});

test("2.144.0: 화면 테스트가 쓰는 파일은 목록에 걸려도 돈다 — 사진 확인 스크립트·패치노트 고침·화면 코드", () => {
  assert.equal(hubDecide(["scripts/orch/screens-proof.mjs"]).run, true, "screens 잡이 직접 돌리는 검사");
  assert.match(hubDecide(["scripts/orch/screens-proof.mjs"]).why, /화면 테스트가 쓰는 파일/);
  assert.equal(hubDecide(["src/lib/patchnotes.ts"], []).run, true, "패치노트에서 줄을 지우거나 고치면(더하기만 아님) 돈다");
  assert.equal(hubDecide(["scripts/orch/main.mjs", "src/lib/orch/github.ts"]).run, true, "화면 코드가 하나라도 있으면 돈다");
  assert.equal(hubDecide(["scripts/orch/main.mjs", "package.json"]).run, true, "의존성 변경은 돈다");
  // 더하기만 규칙은 목록에 든 파일에만: 다른 화면 파일은 줄을 더하기만 해도 돈다
  assert.equal(hubDecide(["src/app/page.tsx"], ["src/app/page.tsx"]).run, true);
  // 화면 테스트가 쓰는 파일 목록을 못 만들면(null) 돌린다 — 놓치지 않게
  assert.equal(decide({ changed: ["scripts/orch/main.mjs"], skipPaths: ["scripts/orch/**"], event: "pull_request", mustRun: null }).run, true);
});

test("2.144.0: screens-reads — 잡이 돌리는 스크립트와 그 import는 세고, 화면 스크립트의 엔진 import는 세지 않음, 판단 스크립트 자신은 뺌", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sr-"));
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
  w("scripts/screens/run.mjs", 'import { x } from "../orch/core.mjs";\nimport { y } from "../../lib/data.mjs";\nconst t = readFileSync("src/lib/notes.ts");\n');
  w("scripts/orch/core.mjs", 'import { z } from "./deep.mjs";\n');
  w("scripts/orch/deep.mjs", "export const z = 1;\n");
  w("lib/data.mjs", "export const y = 1;\n");
  w("src/lib/notes.ts", "x");
  w("scripts/orch/screens-proof.mjs", 'import { h } from "./proof-help.mjs";\n');
  w("scripts/orch/proof-help.mjs", "export const h = 1;\n");
  w("scripts/orch/screens-needed.mjs", 'import { g } from "./doc-sync.mjs";\n');
  w("scripts/orch/doc-sync.mjs", "export const g = 1;\n");
  const ci = "name: ci\njobs:\n  test:\n    steps:\n      - run: node scripts/orch/doc-sync.mjs\n  screens:\n    steps:\n      - run: node scripts/orch/screens-needed.mjs \"$BASE\"\n      - run: node scripts/orch/screens-proof.mjs .screens\n  pii:\n    steps:\n      - run: node scripts/orch/other.mjs\n";
  w(".github/workflows/ci.yml", ci);
  assert.deepEqual(screensJobScripts(ci), ["scripts/orch/screens-proof.mjs"], "test·pii 잡 스크립트와 판단 스크립트는 뺌");
  const r = [...screensReads(d).keys()].sort();
  assert.deepEqual(r, ["lib/data.mjs", "scripts/orch/proof-help.mjs", "scripts/orch/screens-proof.mjs", "scripts/screens/run.mjs", "src/lib/notes.ts"]);
  assert.deepEqual(screensJobScripts("name: ci\njobs:\n  test: {}\n"), [], "screens 잡 없음");
});

test("2.144.0: 실제 git 비교로 더하기만 판단 — 한 줄 더한 패치노트는 건너뛰고, 한 줄 고친 것은 돈다", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sn-"));
  const g = (...a) => execFileSync("git", a, { cwd: d, encoding: "utf8" });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  fs.mkdirSync(path.join(d, "docs")); fs.mkdirSync(path.join(d, "src/lib"), { recursive: true }); fs.mkdirSync(path.join(d, "scripts/screens"), { recursive: true });
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ screensSkipPaths: ["scripts/orch/**"], screensAddOnlyPaths: ["src/lib/patchnotes.ts"] }));
  fs.writeFileSync(path.join(d, "src/lib/patchnotes.ts"), "a\nb\n");
  fs.writeFileSync(path.join(d, "scripts/screens/run.mjs"), 'const v = readFileSync("src/lib/patchnotes.ts");\n');
  g("add", "."); g("commit", "-qm", "base");
  const run = (edit) => {
    g("checkout", "-q", "-B", "pr", "main");
    edit();
    g("commit", "-qam", "pr");
    const out = execFileSync("node", [path.join(HUB, "scripts/orch/screens-needed.mjs"), "main"], { cwd: d, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", GITHUB_OUTPUT: "" } });
    return out;
  };
  assert.match(run(() => fs.writeFileSync(path.join(d, "src/lib/patchnotes.ts"), "new\na\nb\n")), /건너뜀/);
  assert.match(run(() => fs.writeFileSync(path.join(d, "src/lib/patchnotes.ts"), "a\nB\n")), /실행: 화면 테스트가 쓰는 파일: src\/lib\/patchnotes\.ts/);
});
