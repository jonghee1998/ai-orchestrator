import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { globRe, impactViolations, partialDocs, ARCH_DOC, envNames, documentedEnv, envViolations, ENGINE_ENV, skippedEnv, exampleEnv, EXAMPLE_ENV_RE, testCountClaims, countTests, resolveTestFile, testCountCheck, addedLines, TEST_COUNT_DOCS } from "./doc-sync.mjs";

test("globRe: ** 와 * 구분", () => {
  assert.ok(globRe("scripts/orch/**").test("scripts/orch/core.mjs"));
  assert.ok(globRe("supabase/**").test("supabase/migrations/1.sql"));
  assert.ok(globRe(".github/workflows/*.yml").test(".github/workflows/ci.yml"));
  assert.ok(!globRe(".github/workflows/*.yml").test(".github/workflows/x/ci.yml"));
  assert.ok(globRe("package.json").test("package.json"));
  assert.ok(!globRe("package.json").test("app/package.json"));
});

const RULES = [
  { id: "engine", when: ["scripts/orch/**"], except: ["scripts/orch/*.test.mjs"], must: ["docs/ORCH_MANUAL.md", "docs/NEW_PROJECT.md"], why: "엔진" },
  { id: "db", when: ["db/**"], must: ["docs/architecture.json"], why: "DB" },
];

test("영향 규칙: 문서가 같이 바뀌면 통과, 빠지면 위반", () => {
  assert.deepEqual(impactViolations(["scripts/orch/core.mjs", "docs/ORCH_MANUAL.md"], RULES), []);
  const v = impactViolations(["scripts/orch/core.mjs", "db/1.sql", "docs/architecture.json"], RULES);
  assert.equal(v.length, 1);
  assert.equal(v[0].rule, "engine");
  assert.deepEqual(impactViolations(["scripts/orch/core.test.mjs"], RULES), [], "예외 경로");
  assert.deepEqual(impactViolations(["README.md"], RULES), []);
  assert.deepEqual(impactViolations([], undefined), []);
});

test("envNames: 워크플로·코드에서 이름만 뽑고 GitHub 기본값은 뺌", () => {
  const wf = "env:\n  A: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}\n  B: ${{ vars.ORCH_AUTO }}\n  C: ${{ secrets.GITHUB_TOKEN }}\nif: vars.LAB_AUTO == 'on'";
  assert.deepEqual(envNames(wf, "workflow").sort(), ["CLAUDE_CODE_OAUTH_TOKEN", "LAB_AUTO", "ORCH_AUTO"]);
  const code = `const a = process.env.ORCH_REPOS; process.env["X_KEY"]; os.environ["DATABASE_URL"]; os.environ.get("FRED_KEY"); os.getenv("TIINGO") ; process.env.NODE_ENV; env.ORCH_SELF_REPO; env?.CRON_SECRET`;
  assert.deepEqual(envNames(code, "code").sort(), ["CRON_SECRET", "DATABASE_URL", "FRED_KEY", "ORCH_REPOS", "ORCH_SELF_REPO", "TIINGO", "X_KEY"]);
});

test("documentedEnv: 표 첫 칸의 `이름`만", () => {
  assert.deepEqual([...documentedEnv("| `A_B` | Secret |\n| 설명 `C` |\n|`D`|x `E` |\n| `F`·`G_H` | Variable |")].sort(), ["A_B", "D", "F", "G_H"]);
});

test("envViolations: 설정표에 없는 소비 이름은 누락, 표에만 있는 이름은 참고", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docsync-"));
  fs.mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.writeFileSync(path.join(root, ".github/workflows/a.yml"), "x: ${{ secrets.BOT_PAT }}\ny: ${{ vars.ORCH_PAUSED }}\n");
  fs.writeFileSync(path.join(root, "lib/a.ts"), "process.env.APP_KEY");
  fs.writeFileSync(path.join(root, "lib/a.test.ts"), "process.env.ONLY_IN_TEST");
  fs.writeFileSync(path.join(root, "docs/M.md"), "| `BOT_PAT` | Secret |\n| `ORCH_PAUSED` | Variable |\n| `OLD` | x |\n| `EXT` | x |\n");
  const r = envViolations(root, { envDoc: "docs/M.md", codeDirs: ["lib"], envExternal: ["EXT"] });
  assert.deepEqual(r.missing.map(([n]) => n), ["APP_KEY"]);
  assert.deepEqual(r.unused, ["OLD"]);
  assert.deepEqual(envViolations(root, { envDoc: "docs/none.md", codeDirs: [] }).missing.length, 1);
});

test("면제는 선언한 커밋의 파일에만: 다른 커밋의 구조 변경은 그대로 검사", async () => {
  const { waivedFiles } = await import("./doc-sync.mjs");
  const commits = [
    { msg: "README 오타\n\nDocs-Impact: none - 오타만", files: ["README.md", "scripts/orch/a.mjs"] },
    { msg: "엔진 동작 변경", files: ["scripts/orch/core.mjs"] },
    { msg: "둘 다 바꿈", files: ["scripts/orch/a.mjs"] },
  ];
  const w = waivedFiles(commits);
  assert.deepEqual([...w], ["README.md"], "a.mjs는 면제 없는 커밋도 바꿨으므로 면제 아님");
  const changed = ["README.md", "scripts/orch/core.mjs", "scripts/orch/a.mjs"].filter((f) => !w.has(f));
  assert.equal(impactViolations(changed, RULES).length, 1);
  assert.equal(waivedFiles([{ msg: "Docs-Impact: none", files: ["x"] }]).size, 0, "이유 없는 선언은 무효");
});

test("2.33.0 구조 지도: structureRoots 모듈 판정과 architecture.json 대조", async () => {
  const { modulesOf, structureCheck, structureRootsOf, ARCH_WAIVER_RE } = await import("./doc-sync.mjs");
  assert.deepEqual(structureRootsOf({ structureRoots: ["quant/*", "app/*/", "", "src/**", 3] }), ["quant/*/", "app/*/"]);
  assert.deepEqual(structureRootsOf({}), []);
  assert.deepEqual(modulesOf(["quant/kr/a.py", "quant/x.py", "quant/__pycache__/z.pyc", "app/news/page.tsx", "app/page.tsx", "lib/a.ts"], ["quant/*/", "app/*/"]), ["app/news", "quant/kr"]);
  const roots = ["quant/*/", "app/*/"];
  const baseFiles = ["quant/kr/a.py", "app/page.tsx"];
  const headFiles = [...baseFiles, "quant/tax/t.py", "app/news/page.tsx"];
  // 새 모듈 2개 중 quant/tax만 문서에 있음 → app/news가 빠짐(새 모듈), quant/kr는 원래부터 빠짐(안내만)
  const r = structureCheck({ headFiles, baseFiles, roots, archText: '{"rows":[["quant/tax","세금"]]}' });
  assert.deepEqual(r.added, ["app/news", "quant/tax"]);
  assert.deepEqual(r.missingNew, ["app/news"]);
  assert.deepEqual(r.missingOld, ["quant/kr"]);
  // 문서에 다 있으면 빠진 것 없음
  assert.deepEqual(structureCheck({ headFiles, baseFiles, roots, archText: "app/news quant/tax quant/kr" }).missingNew, []);
  // Arch-Impact 면제: 그 모듈 파일을 만든 커밋이 면제를 달았으면 새 모듈이어도 통과
  assert.deepEqual(structureCheck({ headFiles, baseFiles, roots, archText: "quant/tax", waived: new Set(["app/news/page.tsx"]) }).missingNew, []);
  // 경로 경계: 비슷한 이름의 다른 경로(접두사 형제·더 긴 경로의 일부)는 인정하지 않음
  assert.deepEqual(structureCheck({ headFiles, baseFiles, roots, archText: '{"rows":[["app/newsletter","소식지"],["src/quant/tax","x"]]}' }).missingNew, ["app/news", "quant/tax"]);
  assert.deepEqual(structureCheck({ headFiles, baseFiles, roots, archText: '`app/news`, "quant/tax".' }).missingNew, []);
  // 면제 범위: 새 모듈의 새 파일 중 하나라도 면제 없는 커밋에서 생겼으면 그 모듈은 면제 아님
  const headMixed = [...headFiles, "app/news/fixture.json"];
  assert.deepEqual(structureCheck({ headFiles: headMixed, baseFiles, roots, archText: "quant/tax", waived: new Set(["app/news/fixture.json"]) }).missingNew, ["app/news"]);
  assert.deepEqual(structureCheck({ headFiles: headMixed, baseFiles, roots, archText: "quant/tax", waived: new Set(["app/news/fixture.json", "app/news/page.tsx"]) }).missingNew, []);
  assert.ok(ARCH_WAIVER_RE.test("x\nArch-Impact: none - 시험용 폴더\n"));
  assert.ok(!ARCH_WAIVER_RE.test("Arch-Impact: none"), "이유 없는 면제는 안 됨");
  // 기준이 없으면 아무 모듈도 새것이 아님(같은 목록 비교) → 실패 없음
  assert.deepEqual(structureCheck({ headFiles, baseFiles: headFiles, roots, archText: "" }).missingNew, []);
});

test("2.33.0 구조 지도: CLI — 새 모듈이 구조 문서에 없으면 main 대상 실패, 스텝 PR 경고, 넣으면 통과", async () => {
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const script = fileURLToPath(new URL("./doc-sync.mjs", import.meta.url));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docsync-arch-"));
  const g = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@example.com"); g("config", "user.name", "t");
  w("docs/impact-map.json", JSON.stringify({ version: 1, envDoc: "docs/ENV.md", codeDirs: [], rules: [], structureRoots: ["quant/*/"] }));
  w("docs/ENV.md", "| `이름` | 설명 |\n");
  w("docs/architecture.json", '{"sections":[]}');
  w("quant/kr/a.py", "x = 1\n");
  g("add", "-A"); g("commit", "-q", "-m", "base");
  g("checkout", "-q", "-b", "feat");
  w("quant/tax/t.py", "y = 2\n");
  g("add", "-A"); g("commit", "-q", "-m", "add tax");
  const run = (target) => spawnSync(process.execPath, [script, "main"], { cwd: root, encoding: "utf8", env: { ...process.env, GITHUB_BASE_REF: target, GITHUB_REF: "", GITHUB_ACTIONS: "" } });
  let r = run("main");
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /새 모듈 `quant\/tax\/`이 docs\/architecture\.json에 없음/);
  assert.match(r.stdout, /원래부터 docs\/architecture\.json에 없는 모듈 1개 — quant\/kr/);
  r = run("orch/run-1");
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /⚠️ 구조 지도: 새 모듈 `quant\/tax\/`/);
  w("docs/architecture.json", '{"sections":[{"rows":[["quant/tax","세금 계산"]]}]}');
  g("add", "-A"); g("commit", "-q", "-m", "arch");
  r = run("main");
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /✅ 구조 지도: 모듈 폴더 규칙 1개, 새 모듈 1개 모두 구조 문서에 있음/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("ENGINE_ENV(엔진 2.35.0): 허브 엔진 워크플로가 호출 저장소에서 읽는 Variables·Secrets 이름과 똑같다", () => {
  const hub = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
  const dir = path.join(hub, ".github/workflows");
  const names = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => /^engine-.*\.ya?ml$/.test(x))) for (const n of envNames(fs.readFileSync(path.join(dir, f), "utf8"), "workflow")) names.add(n);
  assert.deepEqual([...names].sort(), [...ENGINE_ENV].sort());
});

test("2.223.0 [겹침] 설정 점검이 CI에 넣으라고 하는 환경변수를 '안 쓰는 이름'이라고 하지 않는다", async () => {
  const { setupProblems } = await import("./setup-check.mjs");
  const said = setupProblems({ repo: "o/q", aptCache: true, safari: ["x"], hiddenUploads: [{ path: "p" }] }).join("\n");
  const names = [...said.matchAll(/env: ([A-Z][A-Z0-9_]+):/g)].map((m) => m[1]);
  assert.ok(names.includes("PW_APT_CACHE"));
  for (const n of names) assert.ok(skippedEnv(n) || ENGINE_ENV.has(n), `${n}: doc-sync가 지우라고 함`);
});

test("envViolations(엔진 2.35.0): 엔진이 읽는 이름·기본값은 '안 씀'이 아니고, 예시 env에만 있는 이름은 지울 후보", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docsync-"));
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.writeFileSync(path.join(root, "lib/a.ts"), "process.env.APP_KEY");
  fs.writeFileSync(path.join(root, "docs/M.md"), "| `ORCH_AUTO` | Variable |\n| `GITHUB_BASE_REF` | x |\n| `SCREENS_FULL` | x |\n| `APP_KEY` | x |\n");
  fs.writeFileSync(path.join(root, ".env.example"), "APP_KEY=\n# OLD_KEY=\nexport GONE=1\nBOT_PAT=\n");
  fs.mkdirSync(path.join(root, "app"));
  fs.writeFileSync(path.join(root, "app/.env.local.example"), "APP_KEY=\nNESTED_OLD=\n");
  const r = envViolations(root, { envDoc: "docs/M.md", codeDirs: ["lib"] });
  assert.deepEqual(r.unused, []);
  assert.deepEqual(r.exampleOnly.map(([n]) => n).sort(), ["GONE", "NESTED_OLD", "OLD_KEY"]);
  assert.deepEqual([...exampleEnv("A=1\n  # B_C = x\nlower=1\n# 설명 D\n")].sort(), ["A", "B_C"]);
  assert.ok(EXAMPLE_ENV_RE.test(".env.example") && EXAMPLE_ENV_RE.test("web/.env.local.example") && EXAMPLE_ENV_RE.test(".dev.vars.example"));
  assert.ok(!EXAMPLE_ENV_RE.test(".env") && !EXAMPLE_ENV_RE.test(".env.local") && !EXAMPLE_ENV_RE.test("docs/env.md"));
});

test("영향 규칙 2.90.1: must에 구조 그림이 있으면 다른 문서만 바꿔서는 통과 안 함", () => {
  const rules = [{ id: "DB 구조", when: ["db/migrations/**"], must: [ARCH_DOC, "docs/PM_HANDOFF.md"], why: "DB" }];
  const v = impactViolations(["db/migrations/3.sql", "docs/PM_HANDOFF.md"], rules);
  assert.equal(v.length, 1);
  assert.equal(v[0].arch, true);
  assert.deepEqual(v[0].must, [ARCH_DOC]);
  assert.deepEqual(impactViolations(["db/migrations/3.sql", "docs/PM_HANDOFF.md", ARCH_DOC], rules), []);
  assert.deepEqual(impactViolations(["db/migrations/3.sql", ARCH_DOC], rules), []);
  assert.deepEqual(impactViolations(["db/migrations/3.sql", "docs/PM_HANDOFF.md"], rules, new Set(["db/migrations/3.sql"])), [], "Arch-Impact 면제");
  assert.equal(impactViolations(["db/migrations/3.sql", "db/migrations/4.sql", "docs/PM_HANDOFF.md"], rules, new Set(["db/migrations/3.sql"]))[0].hit.join(), "db/migrations/4.sql", "면제는 그 파일만");
  // 구조 그림이 must에 없는 규칙은 그대로 하나만 바뀌면 통과
  assert.deepEqual(impactViolations(["scripts/orch/core.mjs", "docs/ORCH_MANUAL.md"], RULES), []);
});

test("envViolations(엔진 2.102.0): envDoc가 없는 impact-map이면 죽지 않고 건너뜀 + CLI도 끝까지 돎", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "envskip-"));
  assert.deepEqual(envViolations(root, { codeDirs: [] }), { missing: [], unused: [], skipped: true });
  const { execFileSync } = await import("node:child_process");
  const g = (...a) => execFileSync("git", a, { cwd: root, stdio: "pipe" });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  fs.mkdirSync(path.join(root, "docs"));
  fs.writeFileSync(path.join(root, "docs/impact-map.json"), JSON.stringify({ rules: [] }));
  g("add", "-A"); g("commit", "-q", "-m", "a");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|CI$)/.test(k)));   // CI의 PR 비교 설정이 이 빈 저장소에 새지 않게
  const out = execFileSync(process.execPath, [new URL("./doc-sync.mjs", import.meta.url).pathname, "HEAD"], { cwd: root, encoding: "utf8", env });
  assert.match(out, /envDoc 없음 — 이 확인은 건너뜀/);
});

test("2.105.0 testCountClaims·countTests·resolveTestFile: 문서의 '`이름.test` N개'와 실제 test(·it( 수", () => {
  assert.deepEqual(TEST_COUNT_DOCS, ["docs/ORCH_MANUAL.md", "docs/PM_HANDOFF.md"]);
  const doc = "재발 방지: `weeklyLock.test` 5개, `weekly-lock.test` 15개(…)\n`scripts/deploy-workflow.test.mjs` 6개 추가 / `flow.test`의 1개 / `a.test` 3개 더 / `b.test` 2 개";
  assert.deepEqual(testCountClaims(doc), [
    { line: 1, name: "weeklyLock.test", n: 5 },
    { line: 1, name: "weekly-lock.test", n: 15 },
    { line: 2, name: "b.test", n: 2 },
  ]);   // 'N개 추가'·'N개 더'(이번에 더한 수)와 백틱 뒤에 다른 말이 낀 것은 세지 않음
  assert.equal(countTests("test('a', () => {});\n  test(\"b\", () => {});\nit('c', f);\ntest.skip('d');\n// test('주석은 줄 앞이 아님')\nconst x = test;\n  it.only ('e')"), 5);
  const files = ["src/lib/orch/weeklyLock.test.ts", "scripts/orch/weekly-lock.test.mjs", "scripts/orch/weekly-lock.mjs", "a/x.test.mjs", "b/x.test.ts"];
  assert.equal(resolveTestFile("weeklyLock.test", files), "src/lib/orch/weeklyLock.test.ts");
  assert.equal(resolveTestFile("weekly-lock.test", files), "scripts/orch/weekly-lock.test.mjs");
  assert.equal(resolveTestFile("scripts/orch/weekly-lock.test.mjs", files), "scripts/orch/weekly-lock.test.mjs");
  assert.equal(resolveTestFile("x.test", files), null, "여러 개면 건너뜀");
  assert.equal(resolveTestFile("nope.test", files), null);
});

test("2.105.0 testCountCheck: 이번에 바뀐 줄의 틀린 개수는 실패, 원래부터 틀린 줄은 안내, 바뀐 줄을 모르면 경고", () => {
  const files = ["t/a.test.mjs", "t/b.test.mjs"];
  const src = { "t/a.test.mjs": "test('1');\ntest('2');\ntest('3');\n", "t/b.test.mjs": "test('1');\n" };
  const read = (f) => src[f];
  const text = "x `a.test` 5개\ny `b.test` 1개\nz `b.test` 4개\nw `a.test` 3개";
  const r = testCountCheck({ docs: [{ path: "docs/ORCH_MANUAL.md", text, changed: new Set([1, 2, 4]) }], files, read });
  assert.deepEqual(r.bad, [{ doc: "docs/ORCH_MANUAL.md", line: 1, name: "a.test", file: "t/a.test.mjs", said: 5, actual: 3 }]);   // 허브 #662: 5라 썼는데 실제 다름
  assert.deepEqual(r.old.map((x) => x.line), [3]);
  assert.equal(r.checked, 4);
  const u = testCountCheck({ docs: [{ path: "d", text, changed: null }], files, read });
  assert.deepEqual(u.unknown.map((x) => x.line), [1, 3]);
  assert.equal(u.bad.length, 0);
  assert.deepEqual(addedLines("@@ -3,0 +4,2 @@\n+a\n+b\n@@ -10 +12 @@\n-x\n+y\n@@ -20,3 +23,0 @@\n"), new Set([4, 5, 12]));
});

test("2.105.0 doc-sync CLI: 매뉴얼에 새로 쓴 테스트 개수가 실제와 다르면 실패, 'N개 추가'·맞는 수·옛 줄은 통과", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "testcount-"));
  const { execFileSync, spawnSync } = await import("node:child_process");
  const g = (...a) => execFileSync("git", a, { cwd: root, stdio: "pipe" });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  fs.mkdirSync(path.join(root, "docs")); fs.mkdirSync(path.join(root, "t"));
  fs.writeFileSync(path.join(root, "docs/impact-map.json"), JSON.stringify({ rules: [] }));
  fs.writeFileSync(path.join(root, "t/lock.test.mjs"), "test('a');\ntest('b');\n");
  fs.writeFileSync(path.join(root, "docs/ORCH_MANUAL.md"), "# 매뉴얼\n옛 기록: `lock.test` 1개\n");
  g("add", "-A"); g("commit", "-q", "-m", "base");
  const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|CI$)/.test(k)));
  const cli = new URL("./doc-sync.mjs", import.meta.url).pathname;
  const run = () => spawnSync(process.execPath, [cli, base], { cwd: root, encoding: "utf8", env });
  fs.appendFileSync(path.join(root, "docs/ORCH_MANUAL.md"), "재발 방지: `lock.test` 5개\n");
  g("commit", "-qam", "wrong");
  let r = run();
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /❌ 테스트 개수: docs\/ORCH_MANUAL\.md:3 `lock\.test` 5개라 적었지만 t\/lock\.test\.mjs의 test\(·it\( 는 2개/);
  assert.match(r.stdout, /ℹ️ 테스트 개수: 원래부터 다른 줄 1개/);   // 옛 줄(1개)은 실패 아님
  fs.writeFileSync(path.join(root, "docs/ORCH_MANUAL.md"), "# 매뉴얼\n옛 기록: `lock.test` 1개\n재발 방지: `lock.test` 2개, 이번 `lock.test` 1개 추가\n");
  g("commit", "-qam", "fixed");
  r = run();
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /✅ 테스트 개수/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("diffBase: 기준이 지금 커밋(main 푸시 CI)이면 바로 앞 커밋과 비교한다(Codex #692 — 새로 틀린 테스트 개수를 옛 기록으로 넘기던 문제)", async () => {
  const { diffBase } = await import("./doc-sync.mjs");
  const fake = (map) => (args) => { const k = args.join(" "); if (!(k in map)) throw new Error("no"); return map[k]; };
  assert.equal(diffBase("origin/main", fake({ "merge-base origin/main HEAD": "aaa", "rev-parse HEAD": "aaa", "rev-parse HEAD~1": "bbb" })), "bbb");
  assert.equal(diffBase("origin/main", fake({ "merge-base origin/main HEAD": "ccc", "rev-parse HEAD": "aaa", "rev-parse HEAD~1": "bbb" })), "ccc");
  assert.equal(diffBase("origin/x", fake({ "rev-parse HEAD": "aaa", "rev-parse HEAD~1": "bbb" })), "bbb");
});

// 퀀트 #654·#664·#677, 티칭 #315, 대시보드 #243: 규칙의 문서 둘 중 하나만 고쳐 doc-sync는 통과하고 검수에서 되돌아왔다.
test("2.199.0 [빈 값·없음·경계] partialDocs: 같은 규칙의 문서를 하나만 고치면 남은 문서를 알리고, 다 고침·이유 적음·규칙 밖·글롭 규칙이면 조용", () => {
  const rules = [{ id: "워크플로·운영", when: [".github/workflows/**"], except: [".github/workflows/x.yml"], must: ["docs/ORCH_MANUAL.md", "docs/PM_HANDOFF.md"] }];
  const ci = ".github/workflows/ci.yml", [m, h] = rules[0].must;
  assert.deepEqual(partialDocs([ci, h], rules), [{ rule: "워크플로·운영", missing: [m] }]);
  assert.deepEqual(partialDocs([ci, m, h], rules), []);
  assert.deepEqual(partialDocs([ci], rules), [], "하나도 안 고친 것은 impactViolations가 알림");
  assert.deepEqual(partialDocs([h, "a.py"], rules), []);
  assert.deepEqual(partialDocs([".github/workflows/x.yml", h], rules), []);
  assert.deepEqual(partialDocs([ci, h], rules, [`글\n\nDocs-Skip: ${m} - 시간 제한만 바뀜`]), []);
  assert.equal(partialDocs([ci, h], rules, [`글\n\nDocs-Skip: ${m} -\nCo-Authored-By: a - b`]).length, 1, "이유가 없는데 다음 줄을 이유로 읽지 않음");
  assert.deepEqual(partialDocs([ci, h], rules, [], { edited: [ci, h, m] }), [], "면제된 커밋이 고친 문서도 고친 것");
  const arch = [{ ...rules[0], must: [h, ARCH_DOC] }];
  assert.deepEqual(partialDocs([ci, h], arch), [{ rule: "워크플로·운영", missing: [ARCH_DOC] }]);
  assert.deepEqual(partialDocs([ci, h], arch, [], { archWaived: new Set([ci]) }), [], "Arch-Impact: none도 인정");
  assert.equal(partialDocs([ci, h], rules, [`Docs-Skip: ${m} -`, `Docs-Skip: docs/OTHER.md - 이유`, null]).length, 1, "이유가 없거나 다른 문서면 그대로 알림");
  assert.deepEqual(partialDocs([ci, h], [{ ...rules[0], must: [h, "docs/changes/*.json"] }]), []);
  for (const r of [[], null, undefined, [{ id: "a", when: ["**"], must: [h] }]]) assert.deepEqual(partialDocs([ci, h], r), []);
});
