import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { BANNED_WORDING, WORDING_IMPL, WORDING_REVIEW, wordingHits, wordingTarget, addedLinesByFile, wordingMessages, longDotChunks } from "./wording.mjs";
import * as C from "./core.mjs";
import { pmReviewPrompt } from "./pm-merge.mjs";
import { wordingMisses } from "./case-check.mjs";

const UI = ["app/**/*.tsx", "components/**"];

test("2.142.0 문구 규칙: 금지 표현 목록은 한 곳(wording.mjs)에 있고 최소 세 가지를 담는다", () => {
  const bad = BANNED_WORDING.map((w) => w.bad);
  for (const b of ["다시 배우기", "우리 기준", "이렇게 정한 이유"]) assert.ok(bad.includes(b), b);
  assert.equal(BANNED_WORDING.find((w) => w.bad === "다시 배우기").fix, "재학습");
});

test("2.142.0 문구 규칙: 화면 파일·문서의 새 줄만 보고, 테스트·엔진 자기 파일·고친 기록은 세지 않는다", () => {
  assert.ok(wordingTarget("app/lab/preview/page.tsx", UI));
  assert.ok(wordingTarget("docs/LAB_PLAN.md", UI));
  assert.ok(!wordingTarget("lib/labPlan.ts", UI), "uiPaths 밖 코드");
  assert.ok(!wordingTarget("tests/labplan.test.mjs", UI), "없음을 확인하는 테스트");
  assert.ok(!wordingTarget("scripts/orch/wording.mjs", UI));
  assert.ok(!wordingTarget("docs/PM_HANDOFF.md", UI), "고친 기록은 옛 표현을 인용");
  const hits = wordingHits({
    "app/lab/preview/page.tsx": ["<h2>우리 기준</h2>", "<p>재학습: 1년에 한 번</p>", "<h3>이렇게 정한 이유</h3>", "다시배우기"],
    "tests/labplan.test.mjs": ["assert.doesNotMatch(src, /다시 배우기/)"],
  }, UI);
  assert.deepEqual(hits.map((h) => h.bad), ["우리 기준", "이렇게 정한 이유", "다시배우기"]);
  assert.match(wordingMessages(hits)[0], /app\/lab\/preview\/page\.tsx.*우리 기준.*검증 기준/);
});

test("2.142.0 문구 규칙: git diff에서 새로 쓴 줄만 고른다(지운 줄·머리줄은 아님)", () => {
  const patch = "diff --git a/app/a.tsx b/app/a.tsx\n--- a/app/a.tsx\n+++ b/app/a.tsx\n@@ -1 +1 @@\n-<h2>우리 기준</h2>\n+<h2>검증 기준</h2>\n";
  assert.deepEqual(addedLinesByFile(patch), { "app/a.tsx": ["<h2>검증 기준</h2>"] });
  assert.deepEqual(wordingHits(addedLinesByFile(patch), UI), [], "지운 옛 표현은 세지 않음");
});

test("2.142.0 문구 규칙: 구현·스텝 검수·재검수·PM 검수 지시에 모두 들어간다", () => {
  assert.ok(C.IMPL_SELF_REVIEW.includes(WORDING_IMPL));
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"], stop_if: [] }] };
  assert.ok(C.reviewPrompt(plan, 1, "main").includes(WORDING_REVIEW));
  assert.ok(C.recheckPrompt(plan, [1], "main").includes(WORDING_REVIEW));
  assert.ok(pmReviewPrompt({ number: 1, title: "t", body: "" }).includes(WORDING_REVIEW));
  for (const b of ["다시 배우기", "우리 기준", "이렇게 정한 이유"]) assert.ok(WORDING_IMPL.includes(b) && WORDING_REVIEW.includes(b), b);
});

test("2.142.0 문구 규칙: 구현 직후 검사(case-check)가 새로 쓴 화면 줄·새 문서 파일에서 찾아 검수 전에 고치게 한다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wording-"));
  const g = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  fs.mkdirSync(path.join(dir, "docs")); fs.mkdirSync(path.join(dir, "app"));
  fs.writeFileSync(path.join(dir, "docs/impact-map.json"), JSON.stringify({ uiPaths: ["app/**/*.tsx"] }));
  fs.writeFileSync(path.join(dir, "app/page.tsx"), "<h1>실험실</h1>\n");
  g("add", "."); g("commit", "-qm", "base");
  const start = g("rev-parse", "HEAD").trim();
  fs.writeFileSync(path.join(dir, "app/page.tsx"), "<h1>실험실</h1>\n<h2>우리 기준</h2>\n");
  fs.writeFileSync(path.join(dir, "docs/NEW.md"), "# 이렇게 정한 이유\n");
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    const m = wordingMisses(start, ["app/page.tsx", "docs/NEW.md"]);
    assert.equal(m.length, 2);
    assert.ok(m.some((x) => /우리 기준/.test(x)) && m.some((x) => /docs\/NEW\.md.*이렇게 정한 이유/.test(x)));
    fs.writeFileSync(path.join(dir, "app/page.tsx"), "<h1>실험실</h1>\n<h2>검증 기준</h2>\n");
    fs.writeFileSync(path.join(dir, "docs/NEW.md"), "# 근거\n");
    assert.deepEqual(wordingMisses(start, ["app/page.tsx", "docs/NEW.md"]), []);
  } finally { process.chdir(cwd); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.144.4 문구 규칙: PM 지침 장부(docs/pm/rules.md)는 사용자 원문을 그대로 적으므로 보지 않고, 다른 PM 문서는 그대로 봄", () => {
  assert.equal(wordingTarget("docs/pm/rules.md"), false);
  assert.equal(wordingTarget("docs/pm/weekly-review.md"), true);
  assert.equal(wordingTarget("docs/pm/speed.md"), true);
  assert.equal(wordingTarget("other/docs/pm/rules.md.bak"), false, "md가 아니면 문서 아님");
  assert.deepEqual(wordingHits({ "docs/pm/rules.md": ['| R27 | 방식 | "워딩좀..다시배우기->재학습" |'] }), []);
  assert.equal(wordingHits({ "docs/pm/weekly-review.md": ["다시 배우기 화면"] }).length, 1);
});

// 2.183.1: #869 패치노트에 'orch:screen-ok·orch:screen-review'(33자)가 들어가 CI patchnotes.test만 실패 —
// 그 테스트는 빌드가 필요해 pm-preflight가 안 돌렸다. 같은 규칙을 .mjs로 두고 preflight가 패치노트 새 줄에 먼저 건다.
test("2.183.1 longDotChunks: 공백 없이 '·'로 이은 30자 넘는 덩어리만 잡음(한글·짧은 것·빈 값 제외)", () => {
  assert.deepEqual(longDotChunks(['  items: ["라벨 둘(orch:screen-ok·orch:screen-review)"]']), ['(orch:screen-ok·orch:screen-review)"]']);
  assert.deepEqual(longDotChunks(["허브·티칭·대시보드·시험장·퀀트·개인대시보드·오케스트레이터"]), []);
  assert.deepEqual(longDotChunks(["countRuns·failGroups (짧은 덩어리)", "orch:screen-ok, orch:screen-review"]), []);
  assert.deepEqual(longDotChunks(["a".repeat(29) + "·"]), []);
  assert.deepEqual(longDotChunks(["a".repeat(30) + "·"]), ["a".repeat(30) + "·"]);
  assert.deepEqual(longDotChunks(), []);
  assert.deepEqual(longDotChunks(null), []);
  assert.deepEqual(longDotChunks([null, undefined, ""]), []);
});

test("2.199.0 [경로] 워크플로 파일의 단계 이름도 문구 규칙을 봄: 대시보드 #243에서 되돌아온 두 말을 올리기 전에 찾고, 다른 yml과 코드는 안 봄", () => {
  const lines = ["      - name: 시스템 패키지 보관함 열쇠", "      - name: 시스템 패키지 보관함", "      - name: 시스템 패키지 캐시"];
  assert.deepEqual([...new Set(wordingHits({ ".github/workflows/ci.yml": lines }, []).map((h) => h.fix))].sort(), ["캐시 키", "패키지 캐시"].sort());
  assert.deepEqual(wordingHits({ "config/a.yml": lines, "scripts/a.mjs": lines }, []), []);
});
