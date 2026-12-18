// 2.104.14 재발 방지: 크롬 사진은 괜찮은데 아이폰 사파리에서 '주간 잠금' 선택 칸이 얇게 나왔음.
// (1) 선택 칸은 기본 모양을 끄고(appearance-none) 높이를 직접 정한다 (2) 화면 테스트가 WebKit으로도 재고 (3) CI가 WebKit을 설치한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("주간 잠금 선택 칸: appearance-none + 명시 높이 h-10 = 40px (min-h만으로는 사파리가 무시, 48px·44px는 너무 높음)", () => {
  const src = read("src/components/orch/OrchPanels.tsx");
  const sel = src.split("\n").find((l) => l.includes("<select") && l.includes('data-testid="weekly-lock-cap"')) ?? "";
  assert.ok(sel, "weekly-lock-cap select 없음");
  assert.match(sel, /appearance-none/);
  assert.match(sel, /\bh-10\b/);
  assert.doesNotMatch(sel, /\bh-1[12]\b/, "48px·44px는 너무 높다는 사용자 12-18 (2.106.2)");
  assert.match(sel, /leading-\[2\.5rem\]/, "글자 줄 높이도 40px에 맞춤");
});

test("화면 테스트가 WebKit으로 AI 팀 화면 선택 칸 높이를 재고 사진을 남김", () => {
  const run = read("scripts/screens/run.mjs");
  assert.match(run, /import \{[^}]*\bwebkit\b[^}]*\} from "playwright"/);
  assert.match(run, /webkit\.launch/);
  assert.match(run, /agents-webkit-/);
  assert.match(run, /\[webkit\][^\n]*높이/);
})

test("화면 테스트가 선택 칸 높이를 위아래 둘 다 잼 (40~42px, 2.106.2)", () => {
  const run = read("scripts/screens/run.mjs");
  assert.match(run, /const CAP_MIN_H = 40;/);
  assert.match(run, /const CAP_MAX_H = 42;/);
  assert.equal((run.match(/capH > CAP_MAX_H|h > CAP_MAX_H/g) ?? []).length, 2, "크롬·WebKit 둘 다 너무 높음 검사");
});

test("CI 화면 잡이 WebKit을 설치하고 캐시 키가 WebKit 포함판", () => {
  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /npx playwright install --with-deps chromium webkit/);
  assert.match(ci, /key: playwright-wk-/);
});
