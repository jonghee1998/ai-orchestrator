import "./lib/test-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileProblems, unusedEnvAt, SEC_HEADERS } from "./repo-files.mjs";
import { runInterpolations, jobsOf } from "./lib/workflow.mjs";
import { routeOf, routeCovered } from "./lib/screen-routes.mjs";

const PROJ = { role: "project", ui: true, requiredChecks: ["test"] };
const GOOD = {
  "CLAUDE.md": "x", "AGENTS.md": "x", "docs/roadmap.json": "{}", "docs/figure.json": "{}",
  ".github/workflows/ci.yml": "name: ci\njobs:\n  test:\n    steps:\n      - run: npm test\n",
  ".github/workflows/brief.yml": "jobs:\n  a:\n    steps:\n      - uses: x/engine@y\n        with: { run: allow, model: opus }\n      - uses: anthropics/claude-code-action@v1\n        env:\n          CLAUDE_CODE_PROMPT_CACHE_TTL: 5m\n        with:\n          claude_args: --tools Read\n      - uses: x/engine@y\n        with: { run: spent }\n",
  "next.config.mjs": SEC_HEADERS.join(" "),
  "package.json": JSON.stringify({ scripts: { screens: "node scripts/screens/run.mjs" }, devDependencies: { "@playwright/test": "1" } }),
  "app/page.tsx": "", "app/news/[id]/page.tsx": "", "scripts/screens/run.mjs": "go('/'); go(`/news/${id}`)",
};
/** 좋은 저장소에서 몇 파일만 바꾼 것(null이면 뺌)을 만들고 점검한 줄. */
const lines = (change = {}, proj = PROJ) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-files-"));
  try {
    for (const [f, text] of Object.entries({ ...GOOD, ...change })) {
      if (text === null) continue;
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    execFileSync("git", ["-C", dir, "init", "-q"]); execFileSync("git", ["-C", dir, "add", "-A"]);
    return fileProblems(dir, proj);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

test("고칠 것이 없으면 빈 목록, 있으면 고칠 것마다 한 줄", () => {
  assert.deepEqual(lines(), []);
  const one = (change, re, proj) => { const r = lines(change, proj); assert.equal(r.length, 1, JSON.stringify(r)); assert.match(r[0], re); };
  one({ "AGENTS.md": null, "docs/figure.json": null }, /문서 없음: AGENTS\.md, docs\/figure\.json/);
  one({ ".github/workflows/x.yml": "jobs:\n  a:\n    steps:\n      - run: echo ${{ github.head_ref }}\n" }, /바로 쓴 값 1곳 \(x\.yml 4줄\)/);
  one({ ".github/workflows/brief.yml": GOOD[".github/workflows/brief.yml"].replace("run: allow", "run: other") }, /brief\.yml\(run: allow\)/);
  one({ ".github/workflows/ci.yml": "jobs:\n  lint:\n" }, /ci\.yml에 없음: test/);
  one({ "next.config.mjs": SEC_HEADERS.slice(1).join(" ") }, /보안 헤더 없음: X-Content-Type-Options/);
  one({ "scripts/screens/run.mjs": "go('/')" }, /열지 않는 화면 1개: \/news\/\[id\]/);
  one({ "package.json": "{}" }, /screens가 .*부르지 않음/);
  one({ "package.json": '{"scripts":{"screens":"node scripts/screens/run.mjs"}}' }, /찍는 도구\(@playwright\/test\)가 없음/);
  one({ "scripts/screens/run.mjs": null }, /화면 2개를 아무도 안 봄/);
});

test("해당 없는 것은 보지 않음: 화면 없는 저장소, Next가 아닌 저장소, 허브의 구조 그림", () => {
  assert.deepEqual(lines({ "scripts/screens/run.mjs": null, "next.config.mjs": null }, { ...PROJ, ui: false }), []);
  assert.deepEqual(lines({ "docs/figure.json": null }, { ...PROJ, role: "hub" }), []);
});

test("허브 자신의 워크플로에는 명령에 바로 쓴 값이 없음", () => {
  const bad = fs.readdirSync(".github/workflows").flatMap((f) => runInterpolations(fs.readFileSync(`.github/workflows/${f}`, "utf8")).map((h) => `${f}:${h.line} ${h.expr}`));
  assert.deepEqual(bad, []);
});

test("워크플로에 바로 쓴 값: 여러 줄 명령도 보고, env·outputs·실행 정보·with의 run은 넘김", () => {
  const wf = ["jobs:", "  a:", "    outputs:", "      run: ${{ steps.x.outputs.y }}", "    steps:", "      - name: n", "        run: echo ${{ github.event.issue.title }}",
    "      - run: |", "          echo ok", "          git push origin HEAD:${{ steps.pr.outputs.ref }}", "        env:", "          A: ${{ inputs.a }}",
    "      - run: echo ${{ github.run_id }} ${{ runner.temp }} ${{ github.token }}", "      - run: >-", "          echo ${{ github.head_ref }}", "      - uses: x/y@v1", "        with:", "          run: ${{ inputs.b }}"].join("\n");
  assert.deepEqual(runInterpolations(wf).map((h) => h.line), [7, 10, 15]);
  assert.deepEqual(jobsOf("on:\n  push:\njobs:\n  test:\n    steps: []\n  screens:\n"), ["test", "screens"]);
  assert.deepEqual(jobsOf(null), []);
});

test("화면 주소: page 파일에서 만들고, 화면 검사 글자에 따옴표 바로 뒤로 있어야 연 것", () => {
  assert.deepEqual(["app/page.tsx", "app/news/[id]/page.tsx", "app/(main)/learn/page.tsx", "src/app/about/page.jsx", "app/news/layout.tsx", "components/page.tsx"].map(routeOf), ["/", "/news/[id]", "/learn", "/about", null, null]);
  const t = "await page.goto(base + '/start', o); go(`/news/${id}`); fetch(\"/terms?x=1\"); visit('/')";
  for (const [route, want] of [["/start", true], ["/terms", true], ["/news/[id]", true], ["/", true], ["/star", false], ["/stock/[code]", false], ["/news", true]]) assert.equal(routeCovered(route, t), want, route);
  assert.ok(!routeCovered("/", "go('/start')"));
  assert.ok(!routeCovered("/lab", "// lab 화면 설명 /lab"));
});

test("안 쓰는 환경변수: 설정표와 예시에만 있는 이름. 설정표가 없으면 볼 것 없음, 못 읽으면 던짐", () => {
  const env = (map) => ({ "docs/impact-map.json": map, "docs/M.md": "| `APP_KEY` | x |\n| `OLD_KEY` | x |\n| `ORCH_PAUSED` | Variable |\n", ".env.example": "APP_KEY=\nSTALE_ONE=\n", "lib/a.ts": "process.env.APP_KEY" });
  const [line, ...rest] = lines(env(JSON.stringify({ envDoc: "docs/M.md", codeDirs: ["lib"] })));
  assert.match(line, /안 쓰는 환경변수 2개 \(OLD_KEY, STALE_ONE\)/); assert.deepEqual(rest, []);
  assert.deepEqual(lines(env(JSON.stringify({ codeDirs: ["lib"] }))), []);
  assert.throws(() => lines(env("{ nope")), SyntaxError);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-files-"));
  assert.deepEqual(unusedEnvAt(dir), []);
  fs.mkdirSync(path.join(dir, "docs/impact-map.json"), { recursive: true });
  assert.throws(() => unusedEnvAt(dir), (e) => e?.code === "EISDIR");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("허브 자신의 next.config는 보안 헤더 네 가지를 모든 경로에 붙임(점검 목록과 실제 설정이 같음)", async () => {
  const cfg = await import("../next.config.mjs");
  assert.deepEqual(cfg.securityHeaders.map((h) => h.key), SEC_HEADERS);
  assert.deepEqual(await cfg.default.headers(), [{ source: "/:path*", headers: cfg.securityHeaders }]);
});
