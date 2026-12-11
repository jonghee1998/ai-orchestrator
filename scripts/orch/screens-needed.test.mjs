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
