import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.143.0 화면 시안 계획(kind: "mockup") 재발 방지. 12-19 사용자: "지금 나오는 시안, 데이터 건드릴거 없이 금방 나와야하는거아니야?"
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as C from "./core.mjs";
import { isMockup, isNotScreenFile, isUiPath, mockupProblems, mockupOutside, MOCKUP_PLAN_RULE, mockupPhotoReuse, routeLinesOnly, addedScreensText } from "./mockup.mjs";
import { screenAskText } from "./screen-gate.mjs";
import { decide as reviewDecide, reviewComment, readImpactMap, MECHANICAL_SUMMARY, planHash } from "./plan-review.mjs";
import { toolRuleViolations } from "./tool-rules.mjs";
import { globRe as docGlobRe } from "./doc-sync.mjs";
import { globRe } from "./mockup.mjs";
import { isDataFile } from "./data-files.mjs";
import { notOwnCode } from "./case-check.mjs";

const step = (id, paths) => ({ id, title: `t${id}`, task: "고정 글로 화면만", done_when: ["npm run typecheck 통과"], ...(paths ? { paths } : {}) });
const mk = (steps, extra = {}) => C.validatePlan({ kind: "mockup", goal: "시안", steps, ...extra });
const QUANT = { uiPaths: ["app/**", "src/components/**"], dataPaths: ["src/lib/labDb.ts"], heavyTestPaths: ["tests/**/*.py", "tests/fixtures/**"], lightTestPaths: ["app/**", "src/components/**", "docs/**"] };
// 2.143.1: 시험장 impact-map 그대로(화면 경로가 lightTestPaths에도 있음) — 2.143.0이 이걸 데이터로 세어 #879를 막음.
const SANDBOX = { uiPaths: ["src/ui/**"], lightTestPaths: ["canary/**", "src/ui/**", "test/ui-*.test.mjs", "docs/**", "*.md"], dataPaths: ["src/data/**", "test-data/**"], heavyTestPaths: ["test-data/**"], lightMode: "data-only" };

test("validatePlan: kind는 mockup만, 없는 계획의 정규화(해시)는 그대로", () => {
  assert.equal(mk([step(1, ["app/lab/"])]).plan.kind, "mockup");
  assert.equal(C.validatePlan({ kind: "big", goal: "g", steps: [step(1)] }).ok, false);
  const plain = C.validatePlan({ goal: "g", steps: [step(1)] });
  assert.ok(plain.ok && !("kind" in plain.plan), "보통 계획에는 kind가 안 생김");
  assert.equal(planHash(plain.plan), planHash(C.validatePlan({ goal: "g", steps: [step(1)] }).plan));
});

test("mockupProblems: 한 단계·paths 있음·화면 파일만이어야 통과", () => {
  assert.deepEqual(mockupProblems(mk([step(1, ["app/lab/"])]).plan, QUANT), []);
  assert.deepEqual(mockupProblems(mk([step(1, ["app/lab/page.tsx", "src/components/LabCard.tsx"])]).plan, QUANT), []);
  const two = mockupProblems(mk([step(1, ["app/lab/"]), step(2, ["app/lab/"])]).plan, QUANT);
  assert.ok(two.some((f) => /한 단계다\(지금 2개\)/.test(f.body)) && two.every((f) => f.severity === "high"));
  assert.ok(mockupProblems(mk([step(1)]).plan, QUANT).some((f) => /paths에 바꿀 화면 파일/.test(f.body)));
  for (const p of ["src/lib/labDb.ts", "tests/test_lab.py", "tests/fixtures/x.json", "quant/lab/cli.py", "data/lab.csv", "supabase/migrations/1.sql", "app/api/lab/route.ts"]) {
    assert.ok(mockupProblems(mk([step(1, ["app/lab/", p])]).plan, QUANT).some((f) => /데이터를 건드리지 않는다/.test(f.body)), p);
  }
  // 2.151.0: package.json·테스트 파일은 '데이터'가 아니라 '화면 파일이 아님'으로 막는다(데이터 규칙은 테스트 고르기와 같은 한 규칙).
  for (const p of ["package.json", "src/lib/x.test.ts", "scripts/build.mjs", ".env.local"]) {
    const f = mockupProblems(mk([step(1, ["app/lab/", p])]).plan, QUANT);
    assert.ok(f.some((x) => /화면 파일이 아니다/.test(x.body)) && !f.some((x) => /데이터를 건드리지 않는다/.test(x.body)), p);
  }
  assert.ok(mockupProblems(mk([step(1, ["src/lib/format.ts"])]).plan, QUANT).some((f) => /uiPaths 밖/.test(f.body)), "화면 밖 코드");
  assert.deepEqual(mockupProblems(C.validatePlan({ goal: "g", steps: [step(1), step(2)] }).plan, QUANT), [], "보통 계획은 검사 안 함");
});

test("lintPlan이 시안 규칙을 같이 본다(계획 감사가 막음)", () => {
  const f = C.lintPlan(mk([step(1, ["app/lab/"]), step(2, ["src/lib/labDb.ts"])]).plan, QUANT);
  assert.ok(f.length >= 2 && f.some((x) => /한 단계/.test(x.body)) && f.some((x) => /데이터/.test(x.body)));
  assert.equal(C.lintPlan(mk([step(1, ["app/lab/"])]).plan, QUANT).length, 0);
});

test("isDataFile·isNotScreenFile·isUiPath: 화면 스크립트는 막지 않음, uiPaths 없으면 모름(null)", () => {
  assert.equal(isDataFile("scripts/screens/run.mjs") || isNotScreenFile("scripts/screens/run.mjs"), false);
  assert.equal(isNotScreenFile("scripts/build.mjs"), true);
  assert.equal(isDataFile("scripts/build.mjs"), false, "2.151.0: 스크립트는 데이터가 아니라 화면 파일이 아님");
  assert.equal(isUiPath("app/lab/page.tsx", QUANT), true);
  assert.equal(isUiPath("app/lab/page.tsx", {}), null);
  assert.equal(isMockup({ kind: "mockup" }), true);
  assert.equal(isMockup({}), false);
});

test("mockupOutside: 스텝 PR이 화면 밖(데이터·테스트·화면 밖 코드)을 바꾸면 잡고, .orch/는 뺌", () => {
  const s = step(1, ["app/lab/"]);
  assert.deepEqual(mockupOutside(["app/lab/page.tsx", ".orch/SUMMARY.md"], QUANT, s), []);
  assert.deepEqual(mockupOutside(["app/lab/page.tsx", "src/lib/labDb.ts", "tests/test_lab.py", "src/lib/format.ts"], QUANT, s), ["src/lib/labDb.ts", "tests/test_lab.py", "src/lib/format.ts"]);
  assert.deepEqual(mockupOutside(["web/x.tsx", "other/y.tsx"], {}, step(1, ["web/"])), ["other/y.tsx"], "uiPaths 없으면 스텝 paths 밖");
});

test("시안 구현·고치기 지시: 짧고, 경우 표·전체 테스트 대신 검증 하나, 금지 문구 규칙은 그대로", () => {
  const plan = mk([step(1, ["app/lab/"])]).plan;
  const p = C.implementPrompt(plan, 1);
  assert.match(p, /화면 시안/);
  assert.match(p, /고정 글/);
  assert.match(p, /`app\/lab\/`/);
  assert.match(p, /전체 테스트·데이터 테스트는 돌리지 않는다/);
  assert.ok(p.includes(C.IMPL_SHELL_ONE));
  assert.match(p, /다시 배우기/, "금지 문구 목록");
  assert.doesNotMatch(p, /경우 표\(2\.1/, "경우 표 절차 없음");
  const normal = C.implementPrompt(C.validatePlan({ goal: "g", steps: [step(1)] }).plan, 1);
  assert.ok(p.length < normal.length / 2, `시안 지시가 짧음 (${p.length} vs ${normal.length})`);
  const f = C.fixPrompt(plan, 1, { round: 1, maxRetries: 2, findings: [], reviewBodies: ["화면 시안은 화면 파일만 바꿉니다 — src/lib/labDb.ts"], ciFailed: [] });
  assert.match(f, /src\/lib\/labDb\.ts/);
  assert.match(f, /시안 규칙/);
  assert.doesNotMatch(f, /지적을 경우로/);
});

test("계획 쓰기·감사가 같은 '시안은 한 단계' 줄을 본다", () => {
  assert.ok(C.PLAN_AUDIT_CRITERIA.includes(MOCKUP_PLAN_RULE));
  assert.ok(C.planSelfCheckBlock().join("\n").includes(MOCKUP_PLAN_RULE));
  assert.match(MOCKUP_PLAN_RULE, /"kind": "mockup"/);
  assert.match(MOCKUP_PLAN_RULE, /스텝 하나/);
  assert.match(MOCKUP_PLAN_RULE, /orch:screen-ok/);
  const tpl = fs.readFileSync(new URL("../../.github/ISSUE_TEMPLATE/orch-plan.md", import.meta.url), "utf8");
  assert.match(tpl, /"kind": "mockup"/);
});

test("계획 감사: 시안은 AI 없이 자동 검사(mechanical) — Codex·Opus가 꺼져 있어도", () => {
  const body = "시안\n\n```json\n" + JSON.stringify({ kind: "mockup", goal: "g", steps: [step(1, ["app/lab/"])] }) + "\n```";
  const d = reviewDecide({ issue: { number: 1, body, labels: [], state: "open" }, comments: [], env: { ORCH_CODEX: "off", ORCH_OPUS: "off" }, hasCodexKey: false });
  assert.equal(d.skip, false);
  assert.equal(d.reviewer, "mechanical");
  const paused = reviewDecide({ issue: { number: 1, body, labels: [], state: "open" }, comments: [], env: { ORCH_PAUSED: "on" }, hasCodexKey: false });
  assert.equal(paused.skip, true, "전체 일시정지는 그대로 지킴");
  const c = reviewComment({ round: 1, hash: "h", reviewer: "mechanical", review: { verdict: "OK", summary: MECHANICAL_SUMMARY, findings: [] }, runUrl: "u" });
  assert.match(c, /자동 검사 \(화면 시안\)/);
  const wf = fs.readFileSync(new URL("../../.github/workflows/engine-plan-review.yml", import.meta.url), "utf8");
  assert.match(wf, /id: fb\n\s+if: steps\.prep\.outputs\.skip == 'false' && steps\.prep\.outputs\.reviewer != 'mechanical'/, "시안이면 Claude 감사 안 돔");
  assert.match(wf, /REVIEWER: \$\{\{ steps\.prep\.outputs\.reviewer \}\}/);
});

test("readImpactMap: 감사 작업 폴더의 docs/impact-map.json, 없으면 {}", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mk-"));
  assert.deepEqual(readImpactMap(dir), {});
  fs.mkdirSync(path.join(dir, "docs"));
  fs.writeFileSync(path.join(dir, "docs/impact-map.json"), JSON.stringify(QUANT));
  assert.deepEqual(readImpactMap(dir).uiPaths, QUANT.uiPaths);
});

test("도구 규칙: impeccable이 설치 안 된 저장소에선 '안 씀'으로 막지 않음(시험장 #871), 설치돼 있거나 모르면 그대로", () => {
  const summary = { counts: { Edit: 1 }, verify: ["npm test"], skills: [] };
  const args = { summary, files: ["src/ui/page.mjs"], uiPaths: ["src/ui/**"] };
  assert.equal(toolRuleViolations({ ...args, installed: [] }).length, 0);
  assert.equal(toolRuleViolations({ ...args, installed: ["impeccable"] }).length, 1);
  assert.equal(toolRuleViolations({ ...args, installed: null }).length, 1, "모르면 예전처럼");
});

test("2.207.0 [경계] globRe는 한 곳(data-files.mjs)이고 폴더 하나를 통째로 쓴 '**/'만 폴더 0개 이상 — 비슷한 이름의 다른 파일을 고르지 않음", () => {
  assert.equal(globRe, docGlobRe);
  const own = [];
  for (const d of ["./", "../"]) for (const n of fs.readdirSync(new URL(d, import.meta.url)).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs") && x !== "data-files.mjs")) {
    if (/"\[\^\/\]\*"/.test(fs.readFileSync(new URL(`${d}${n}`, import.meta.url), "utf8"))) own.push(`${d}${n}`);
  }
  assert.deepEqual(own, [], "glob을 다시 만든 곳 — data-files.mjs globRe를 쓰세요");
  for (const [g, f, want] of [["src/**/x.ts", "src/x.ts", true], ["src/**/x.ts", "src/a/b/x.ts", true], ["src/**/x.ts", "src/ax.ts", false], ["**/x.ts", "x.ts", true], ["**/x.ts", "ax.ts", false], ["src/**", "src/a/b", true], ["a**", "ab/c", true], ["src/foo**/x.ts", "src/foox.ts", false], ["src/foo**/x.ts", "src/foo1/x.ts", true], ["src/foo**/x.ts", "src/foo/a/x.ts", true], ["a/**/**/x.ts", "a/x.ts", true]]) assert.equal(globRe(g).test(f), want, `${g} ~ ${f}`);
});

test("mockup.mjs globRe = doc-sync globRe (복사본이 어긋나지 않게)", () => {
  for (const g of ["app/**", "src/**/*.tsx", "tests/**/*.py", "a.b/[x]+(y)?.ts", "*.md", "docs/*"]) {
    for (const f of ["app/x.tsx", "app/a/b/c.tsx", "src/a/b.tsx", "tests/t/x.py", "a.b/[x]+(y)?.ts", "README.md", "docs/a.md", "docs/a/b.md"]) {
      assert.equal(globRe(g).test(f), docGlobRe(g).test(f), `${g} ~ ${f}`);
    }
  }
});

test("경우 표는 가져다 쓰는 도구(.claude/)와 엔진 작업 파일(.orch/)을 이 PR 코드로 보지 않는다", () => {
  for (const f of [".claude/skills/impeccable/scripts/live-browser.js", ".claude/agents/x.md", ".orch/SUMMARY.md"]) assert.equal(notOwnCode(f), true, f);
  for (const f of ["src/ui/page.mjs", "docs/.claude-notes.md", "x/.claude/y.js", ".github/workflows/ci.yml"]) assert.equal(notOwnCode(f), false, f);
});

test("2.143.1 가벼운 검사 경로(lightTestPaths)는 데이터가 아니다 — 시험장 #879 src/ui/page.mjs가 막힌 일", () => {
  assert.deepEqual(mockupProblems(mk([step(1, ["src/ui/page.mjs"])]).plan, SANDBOX), []);
  assert.equal(isDataFile("src/ui/page.mjs", SANDBOX), false);
  assert.equal(isDataFile("src/data/x.json", SANDBOX), true);
  assert.deepEqual(mockupOutside(["src/ui/page.mjs"], SANDBOX, step(1, ["src/ui/page.mjs"])), []);
});

test("2.143.3 한 단계 시안 사진 재사용: 같은 코드·main 그대로·스텝 합치기뿐·스텝 화면 검사 통과일 때만", () => {
  const ok = (name) => ({ name, status: "completed", conclusion: "success" });
  const base = { stepCount: 1, covered: true, behindBy: 0, stepTree: "T", finalTree: "T", stepChecks: [ok("test"), ok("screens")], exclude: ["advance"] };
  assert.equal(mockupPhotoReuse(base).ok, true);
  const no = (patch, re) => { const r = mockupPhotoReuse({ ...base, ...patch }); assert.equal(r.ok, false, JSON.stringify(patch)); assert.match(r.why, re); };
  no({ finalTree: "T2" }, /트리\)가 다름/);
  no({ finalTree: null }, /트리/);
  no({ behindBy: 1 }, /main이 1커밋/);
  no({ behindBy: null }, /main이/);
  no({ covered: false }, /다른 커밋/);
  no({ stepCount: 2 }, /스텝 2개/);
  no({ stepChecks: [ok("test")] }, /screens/);
  no({ stepChecks: [ok("test"), { name: "screens", status: "completed", conclusion: "failure" }] }, /통과한 상태가 아님/);
  no({ stepChecks: [ok("test"), { name: "screens", status: "in_progress", conclusion: null }] }, /통과한 상태가 아님/);
  no({ stepChecks: [] }, /검사 없음/);
  assert.equal(mockupPhotoReuse({ ...base, stepChecks: [ok("test"), ok("engine / screens"), ok("engine / advance")] }).ok, true, "엔진 호출 이름 꼴");
});

test("2.143.3 사진 확인 글: 재사용이면 스텝 PR 커밋을 가리키고, 아니면 최종 PR 커밋", () => {
  const a = screenAskText({ sha: "f".repeat(40), files: ["src/ui/page.mjs"], where: "#1", repo: "o/r", photosSha: "a".repeat(40) });
  assert.match(a, /스텝 PR 커밋\(`aaaaaaa`/);
  assert.match(a, /orch-screen-ask:v1 f{40}/, "묻는 표시는 최종 PR 커밋(같은 커밋에 두 번 안 물음)");
  const b = screenAskText({ sha: "f".repeat(40), files: ["src/ui/page.mjs"], where: "#1", repo: "o/r" });
  assert.match(b, /이 커밋\(`fffffff`/);
});

test("2.143.3 사진 목록(scripts/screens/) 변경은 주소 줄 더하기만 허용 — 퀀트 #578", () => {
  const add = "@@ -6,0 +7 @@\n+  { path: '/lab/preview', page: 'app/lab/preview/page.tsx', text: '실험실' },";
  assert.equal(routeLinesOnly(add).ok, true);
  assert.equal(routeLinesOnly(add + "\n+  // 새 시안 화면").ok, true, "주석 줄은 괜찮음");
  assert.match(routeLinesOnly(add + "\n-  { path: '/admin' },").why, /지운·바꾼 줄/);
  assert.match(routeLinesOnly("+const SKIP = true;").why, /주소가 아닌 줄/);
  assert.match(routeLinesOnly("").why, /patch/);
  assert.match(routeLinesOnly("@@ -1 +1 @@\n+// 주석만").why, /더한 주소 줄이 없음/);
  const s = step(1, ["app/lab/preview/", "scripts/screens/routes.mjs"]);
  const routes = (status, patch) => ({ filename: "scripts/screens/routes.mjs", status, patch });
  assert.deepEqual(mockupOutside([{ filename: "app/lab/preview/page.tsx", status: "added" }, routes("modified", add)], QUANT, s), []);
  assert.deepEqual(mockupOutside([routes("modified", add + "\n-  x")], QUANT, s), ["scripts/screens/routes.mjs"], "지우기");
  assert.deepEqual(mockupOutside([routes("added", add)], QUANT, s), ["scripts/screens/routes.mjs"], "새 파일은 안 됨");
  assert.deepEqual(mockupOutside([routes("removed", "")], QUANT, s), ["scripts/screens/routes.mjs"], "파일 지우기는 안 됨");
  assert.deepEqual(mockupOutside(["scripts/screens/routes.mjs"], QUANT, s), ["scripts/screens/routes.mjs"], "내용을 모르면 허용 안 함");
  assert.deepEqual(mockupProblems(mk([s]).plan, QUANT), [], "계획에 사진 목록 경로를 적어도 됨");
  assert.match(addedScreensText([routes("modified", add)]), /'\/lab\/preview'/);
  assert.match(C.implementPrompt(mk([s]).plan, 1), /사진 목록/);
  assert.match(MOCKUP_PLAN_RULE, /사진 목록/);
});
