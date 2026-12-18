import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { routeOf, routesOf, routeCovered, skipped, screenRoutesCheck, screensScriptProblem, SCREENS_WAIVER_RE } from "./screen-routes.mjs";

test("2.46.0 새 화면: page 파일 → 화면 경로", () => {
  assert.equal(routeOf("app/page.tsx"), "/");
  assert.equal(routeOf("app/news/[id]/page.tsx"), "/news/[id]");
  assert.equal(routeOf("app/(main)/learn/[lesson]/page.tsx"), "/learn/[lesson]", "(그룹) 폴더는 경로가 아님");
  assert.equal(routeOf("src/app/about/page.jsx"), "/about");
  assert.equal(routeOf("app/news/layout.tsx"), null);
  assert.equal(routeOf("components/page.tsx"), null);
  assert.deepEqual([...routesOf(["app/page.tsx", "scripts/screens/error-fixture/app/(main)/boom/page.tsx"]).keys()], ["/"], "화면 테스트의 가짜 앱은 뺌");
});

test("2.46.0 새 화면: 화면 테스트가 경로를 여나(글자로)", () => {
  const t = "await page.goto(base + '/start', o); go(`/news/${id}`); fetch(\"/terms?x=1\"); visit('/')";
  assert.ok(routeCovered("/start", t));
  assert.ok(routeCovered("/terms", t));
  assert.ok(routeCovered("/news/[id]", t), "동적 경로는 고정 부분 + /");
  assert.ok(routeCovered("/", t));
  assert.ok(!routeCovered("/star", t), "앞부분만 같으면 아님");
  assert.ok(!routeCovered("/stock/[code]", t));
  assert.ok(!routeCovered("/", "go('/start')"), "/start는 / 가 아님");
  assert.ok(!routeCovered("/lab", "// lab 화면 설명 /lab"), "따옴표 없이 글에만 있으면 아님");
  assert.ok(skipped("/admin/users/[id]", ["/admin/**"]));
  assert.ok(skipped("/admin", ["/admin/**"]));
  assert.ok(!skipped("/administer", ["/admin/**"]));
  assert.ok(skipped("/me", ["/me"]));
});

test("2.46.0 새 화면: 새 화면만 막고, 원래 빠진 건 안내, 화면 테스트 없으면 안 봄", () => {
  const base = ["scripts/screens/run.mjs", "app/page.tsx", "app/lab/page.tsx"];
  const head = [...base, "app/news/[id]/page.tsx", "app/trend/page.tsx"];
  const text = "goto('/'); goto(`/trend`)";
  let r = screenRoutesCheck({ headFiles: head, baseFiles: base, screensText: text });
  assert.deepEqual(r.missingNew, ["/news/[id]"]);
  assert.deepEqual(r.missingOld, ["/lab"]);
  assert.deepEqual(r.added.sort(), ["/news/[id]", "/trend"]);
  r = screenRoutesCheck({ headFiles: head, baseFiles: base, screensText: text, skipRoutes: ["/news/**"] });
  assert.deepEqual(r.missingNew, [], "PM이 정한 예외");
  r = screenRoutesCheck({ headFiles: head, baseFiles: base, screensText: text, waived: new Set(["app/news/[id]/page.tsx"]) });
  assert.deepEqual(r.missingNew, [], "Screens-Impact 면제");
  r = screenRoutesCheck({ headFiles: head.filter((f) => !f.startsWith("scripts/")), baseFiles: base, screensText: text });
  assert.equal(r.active, false);
  assert.deepEqual(r.missingNew, [], "화면 테스트가 없는 저장소는 이 검사를 안 함(check-projects U3가 알림)");
  assert.ok(SCREENS_WAIVER_RE.test("x\nScreens-Impact: none - 로그인한 관리자만 열림\n"));
  assert.ok(!SCREENS_WAIVER_RE.test("Screens-Impact: none"));
});

test("2.46.0 새 화면: CLI — 새 화면을 화면 테스트가 안 열면 main 대상 실패, 스텝 PR 경고, 넣으면 통과", async () => {
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const script = fileURLToPath(new URL("./doc-sync.mjs", import.meta.url));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docsync-screens-"));
  const g = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@example.com"); g("config", "user.name", "t");
  w("docs/impact-map.json", JSON.stringify({ version: 1, envDoc: "docs/ENV.md", codeDirs: [], rules: [] }));
  w("docs/ENV.md", "| `이름` | 설명 |\n");
  w("app/page.tsx", "export default 1\n");
  w("scripts/screens/run.mjs", "await page.goto(base + '/');\n");
  w("package.json", JSON.stringify({ scripts: { screens: "node scripts/screens/run.mjs" } }));
  g("add", "-A"); g("commit", "-q", "-m", "base");
  g("checkout", "-q", "-b", "feat");
  w("app/lab/page.tsx", "export default 2\n");
  g("add", "-A"); g("commit", "-q", "-m", "add lab");
  const run = (target) => spawnSync(process.execPath, [script, "main"], { cwd: root, encoding: "utf8", env: { ...process.env, GITHUB_BASE_REF: target, GITHUB_REF: "", GITHUB_ACTIONS: "" } });
  let r = run("main");
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /❌ 새 화면 `\/lab`을 화면 테스트\(scripts\/screens\/\)가 열지 않음/);
  r = run("orch/run-1");
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /⚠️ 새 화면 `\/lab`/);
  w("scripts/screens/run.mjs", "await page.goto(base + '/');\nawait page.goto(base + '/lab');\n");
  g("add", "-A"); g("commit", "-q", "-m", "screens");
  r = run("main");
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /✅ 새 화면: 화면 2개 중 새 화면 1개 모두 화면 테스트가 엶/);
  w("package.json", JSON.stringify({ scripts: {} }));
  g("add", "-A"); g("commit", "-q", "-m", "drop screens script");
  r = run("orch/run-1");
  assert.equal(r.status, 1, "스크립트가 없으면 CI screens 잡이 어차피 실패하므로 스텝 PR에서도 막음");
  assert.match(r.stdout, /❌ 화면 테스트: package\.json에 `screens` 스크립트 없음/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("2.46.0 화면 테스트: CI가 부르는 npm run screens가 있어야 한다(퀀트 #468 첫 CI 실패)", () => {
  assert.equal(screensScriptProblem(JSON.stringify({ scripts: { screens: "node scripts/screens/run.mjs" } })), null);
  assert.equal(screensScriptProblem(JSON.stringify({ scripts: { screens: "npm run build && node scripts/screens/run.mjs && npm run screens:admin" } })), null);
  assert.match(screensScriptProblem(JSON.stringify({ scripts: {} })), /스크립트 없음/);
  assert.match(screensScriptProblem(JSON.stringify({})), /스크립트 없음/);
  assert.match(screensScriptProblem(JSON.stringify({ scripts: { screens: " " } })), /스크립트 없음/);
  assert.match(screensScriptProblem(JSON.stringify({ scripts: { screens: "echo skip" } })), /부르지 않음/);
  assert.match(screensScriptProblem("{"), /읽지 못함/);
  assert.match(screensScriptProblem(""), /읽지 못함/);
});
