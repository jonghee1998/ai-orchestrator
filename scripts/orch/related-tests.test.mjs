import "./test-env.mjs";
// 2.258.1 관련 테스트만: 고르는 순서·상한, 실패만 보이는 출력, 저장소마다 쓰는 깃발, CI에 전체를 맡겨도 되는지 판단.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pickTests, testRange, literal, changedFiles, clip, failuresOnly, main, MAX_FILES, MAX_BYTES } from "./related-tests.mjs";
import { testCommands, FULL_SUITE_BLOCK, runsFullTestsOnPr, usesRelated, fullTestsInCi, relatedOn, RELATED_CMD } from "./ci-shape.mjs";
import * as C from "./core.mjs";
import * as CC from "./case-check.mjs";
import { summarizeTools } from "./tools.mjs";

/** 도구가 따라 하는 가장 단순한 test 명령. */
const NODE = 'node --test "**/*.test.mjs"';

test("2.258.1 [순서·경계] 고르기: 바꾼 테스트 → 이름이 같은 테스트 → 읽는 테스트, 상한과 큰 파일은 CI에 맡기고 바꾼 테스트는 언제나 돈다", () => {
  const text = { "src/price.mjs": "", "test/price.test.mjs": "x", "test/a.test.mjs": "../src/price.mjs", "test/both.test.mjs": "../src/price.mjs ../src/other-file.mjs", "src/other-file.mjs": "", "test/new.test.mjs": "y", "test/flow.test.mjs": "../src/price.mjs", "test/none.test.mjs": "z", "tests/test_price.py": "" };
  const files = Object.keys(text), size = (f) => (f === "test/flow.test.mjs" ? MAX_BYTES + 1 : text[f].length);
  const changed = ["src/price.mjs", "src/other-file.mjs", "test/new.test.mjs"];
  const r = pickTests(changed, files, (f) => text[f], size);
  assert.deepEqual(r.run, ["test/new.test.mjs", "tests/test_price.py", "test/price.test.mjs", "test/both.test.mjs", "test/a.test.mjs"]);
  assert.deepEqual(r.left, ["test/flow.test.mjs"], "큰 흐름 시험은 CI");
  assert.deepEqual(pickTests(["test/flow.test.mjs"], files, (f) => text[f], size).run, ["test/flow.test.mjs"], "바꾼 것이면 커도 돈다");
  const many = Object.fromEntries([["src/core-x.mjs", ""], ...Array.from({ length: 40 }, (_, i) => [`test/t${i}.test.mjs`, "core-x.mjs"])]);
  const m = pickTests(["src/core-x.mjs"], Object.keys(many), (f) => many[f]);
  assert.equal(m.run.length, MAX_FILES); assert.equal(m.left.length, 40 - MAX_FILES);
  const own = Object.keys(many).filter((f) => f.startsWith("test/"));
  assert.equal(pickTests(own, Object.keys(many), (f) => many[f]).run.length, 40, "바꾼 테스트는 상한 없이");
});

test("2.258.1 [없음·빈 값] 바뀐 것이 없거나 관련 테스트가 없으면 빈 목록, 못 읽는 파일이 있어도 멈추지 않는다", () => {
  assert.deepEqual(pickTests([], ["a.test.mjs"], () => ""), { run: [], left: [] });
  assert.deepEqual(pickTests(["docs/x.md"], ["docs/x.md", "a.test.mjs"], () => { throw new Error("x"); }), { run: [], left: [] });
});

test("2.258.1 [경로] 확장자 없는 TS import(같은 폴더·위 폴더·@/ 별칭·폴더의 index)도 찾고, 상한을 넘은 것은 남은 목록에 알린다", () => {
  const text = { "src/lib/orch/model.ts": "", "src/lib/orch/index.ts": "", "src/lib/orch/lanes.test.ts": 'import { a } from "./model";', "src/lib/x.test.tsx": 'import type { A } from "./orch/model";', "src/app/p.test.ts": 'const m = await import("@/lib/orch/model");',
    "src/lib/r.test.js": "const m = require('./orch/model.js')", "src/lib/i.test.ts": 'import x from "./orch";', "src/lib/no.test.ts": 'import y from "./other/model"; // model', "src/lib/orch/models.test.ts": 'import { z } from "./models";' };
  const files = Object.keys(text), pick = (c, f = files, t = text) => pickTests(c, f, (x) => t[x]);
  assert.deepEqual(pick(["src/lib/orch/model.ts"]).run.sort(), ["src/app/p.test.ts", "src/lib/orch/lanes.test.ts", "src/lib/r.test.js", "src/lib/x.test.tsx"]);
  assert.deepEqual(pick(["src/lib/orch/index.ts"]).run, ["src/lib/i.test.ts"]);
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`src/t${i}.test.ts`, 'from "./m"']));
  const r = pick(["src/m.ts"], [...Object.keys(many), "src/m.ts"], { ...many, "src/m.ts": "" });
  assert.equal(r.run.length, MAX_FILES); assert.equal(r.left.length, 20 - MAX_FILES);
  // 허브의 실제 파일: 화면 모델을 가져다 쓰는 테스트를 하나도 빠뜨리지 않는다
  const root = new URL("../../", import.meta.url), dir = "src/lib/orch", real = fs.readdirSync(new URL(dir, root)).map((f) => `${dir}/${f}`), body = (f) => fs.readFileSync(new URL(f, root), "utf8");
  const users = real.filter((f) => /\.test\.ts$/.test(f) && /from "\.\/model"/.test(body(f))), got = pickTests([`${dir}/model.ts`], real, body);
  assert.ok(users.length > MAX_FILES); assert.deepEqual(users.filter((f) => ![...got.run, ...got.left].includes(f)), []);
});

test("2.258.1 [경로] 파이썬 테스트 폴더의 도우미만 바꾸면 도우미는 돌리지 않고 그것을 쓰는 테스트를 고른다", () => {
  const text = { "tests/helpers.py": "x=1", "tests/conftest.py": "", "tests/test_a.py": "from tests.helpers import x\n", "tests/test_b.py": "import os\n", "tests/__init__.py": "" };
  const files = Object.keys(text), read = (f) => text[f];
  assert.deepEqual(pickTests(["tests/helpers.py"], files, read).run, ["tests/test_a.py"]);
  assert.deepEqual(pickTests(["tests/helpers.py", "tests/test_b.py"], files, read).run, ["tests/test_b.py", "tests/test_a.py"]);
  assert.ok(!pickTests(["tests/conftest.py", "tests/__init__.py"], files, read).run.some((f) => /conftest|__init__/.test(f)));
});

test("2.258.1 [경로·없음] 파이썬 모듈을 이름으로 가져다 쓰는 테스트를 찾고(점 이름·괄호로 여러 줄·patch 글자·상대), 표준 모듈과 섞지 않는다", () => {
  const text = { "quant/ingest/http.py": "", "quant/ingest/__init__.py": "", "src/pkg/core.py": "", "tests/test_a.py": "from quant.ingest.http import get\n", "tests/test_b.py": "import os, quant.ingest.http as h\n", "tests/test_c.py": "from quant.ingest import (\n    store,  # 저장\n    http,\n)\n",
    "tests/test_d.py": "@patch('quant.ingest.http.get')\ndef test(): pass\n", "tests/test_e.py": "import http\nfrom http import client\n# quant.ingest.http\n", "tests/test_f.py": "    from quant.ingest import store\n", "tests/test_g.py": "from pkg.core import x\n", "tests/test_h.py": "from .helpers import y\n", "tests/helpers.py": "" };
  const files = Object.keys(text), pick = (f) => pickTests([f], files, (x) => text[x]).run.sort();
  assert.deepEqual(pick("quant/ingest/http.py"), ["a", "b", "c", "d"].map((x) => `tests/test_${x}.py`));
  assert.deepEqual(pick("quant/ingest/__init__.py"), ["a", "b", "c", "d", "f"].map((x) => `tests/test_${x}.py`), "꾸러미 파일은 그 안을 쓰는 테스트 모두");
  assert.deepEqual(pick("src/pkg/core.py"), ["tests/test_g.py"], "src를 경로에 넣는 저장소");
  assert.deepEqual(pick("tests/helpers.py"), ["tests/test_h.py"]);
});

test("2.258.1 [경로] 테스트 폴더의 JS·TS 도우미만 바꾸면 도우미는 돌리지 않고 그것을 쓰는 테스트를 고른다", () => {
  const text = { "tests/helpers.mjs": "", "src/__tests__/util.ts": "", "test/fixtures.js": "", "tests/a.test.mjs": 'import { add } from "./helpers.mjs";', "src/__tests__/b.test.ts": 'import { u } from "./util";', "test/c.spec.js": 'read("test/fixtures.js")', "tests/d.test.mjs": "" };
  const files = Object.keys(text), pick = (f) => pickTests([f], files, (x) => text[x]);
  assert.deepEqual(pick("tests/helpers.mjs"), { run: ["tests/a.test.mjs"], left: [] });
  assert.deepEqual(pick("src/__tests__/util.ts"), { run: ["src/__tests__/b.test.ts"], left: [] });
  assert.deepEqual(pick("test/fixtures.js"), { run: ["test/c.spec.js"], left: [] });
});

test("2.258.1 [잘림] 출력: 실패만 남기고 점 줄·node 안쪽 자취를 빼며, 길면 앞과 끝을 남긴다", () => {
  const out = failuresOnly("..X.\n\nFailed tests:\n\n✖ bad\n  AssertionError\n      at x (file:///a.mjs:1:2)\n      at Test.run (node:internal/test:1:1)\n");
  assert.match(out, /✖ bad[\s\S]*a\.mjs:1:2/); assert.ok(!/node:internal|\.\.X/.test(out));
  const c = clip(`앞${"가".repeat(9000)}끝`, 1000);
  assert.ok(c.length < 1100 && c.startsWith("앞") && c.endsWith("끝") && /가운데 \d+자 줄임/.test(c));
  assert.equal(clip("짧음"), "짧음");
});

test("2.258.1 [실패·되풀이] 실제로 돌리기: 관련된 것만 돌고 실패가 있으면 1·실패 글만, 고치면 0, 시작 커밋이 없으면 main과 비교", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "related-"));
  try {
    const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" });
    const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
    put("package.json", JSON.stringify({ type: "module", scripts: { test: NODE } }));
    put("src/adder.mjs", "export const add = (a, b) => a + b;\n");
    put("test/adder.test.mjs", 'import t from "node:test"; import a from "node:assert"; import { add } from "../src/adder.mjs"; t("더하기", () => a.equal(add(1, 2), 3));\n');
    put("test/far.test.mjs", 'import t from "node:test"; t("상관없는 실패", () => { throw new Error("돌면 안 됨"); });\n');
    git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "a"); git("update-ref", "refs/remotes/origin/main", "HEAD");
    const go = async (...a) => { const out = []; const code = await main(a, dir, (s) => out.push(s)); return { code, out: out.join("\n") }; };
    assert.deepEqual(await go(), { code: 0, out: "관련 테스트가 없습니다." });
    for (const f of ["src/lonely.mjs", "tests/alone.mjs"]) { put(f, "1"); assert.match((await go()).out, new RegExp(`⚠️ 바꾼 코드\\(${f}\\)의 관련 테스트를 찾지 못했습니다`)); fs.rmSync(path.join(dir, f)); }
    put("src/adder.mjs", "export const add = (a, b) => a - b;\n");
    const bad = await go();
    assert.equal(bad.code, 1); assert.match(bad.out, /❌ node 테스트 1개 파일 실패[\s\S]*더하기/); assert.ok(!bad.out.includes("돌면 안 됨"));
    put("src/adder.mjs", "export const add = (a, b) => b + a;\n");
    for (let i = 0; i < 2; i++) { const ok = await go(); assert.equal(ok.code, 0, ok.out); assert.match(ok.out, /✅ node 테스트 1개 파일 통과\n돌린 것: test\/adder\.test\.mjs$/); }
    assert.equal((await go("test/far.test.mjs")).code, 1, "이름을 주면 그 파일만");
    // `npm test`가 돌리지 않는 것을 돌렸다고 하지 않는다
    put("e2e/adder.spec.ts", 'import { add } from "../src/adder.mjs";\n');
    const spec = await go();
    assert.match(spec.out, /돌린 것: test\/adder\.test\.mjs\n`npm test`에 없는 테스트 1개는 돌리지 않았습니다[^\n]*: e2e\/adder\.spec\.ts$/); assert.equal(spec.code, 0);
    const only = await go("e2e/adder.spec.ts");
    assert.equal(only.code, 1); assert.match(only.out, /이름을 주었지만 여기서 돌리지 못했습니다[^\n]*: e2e\/adder\.spec\.ts/);
    fs.rmSync(path.join(dir, "e2e"), { recursive: true });
    // 불러오다 난 오류는 원인까지 보여 준다
    put("test/adder.test.mjs", 'import { gone } from "../src/adder.mjs";\n'); assert.match((await go()).out, /does not provide an export named 'gone'/);
    put("test/adder.test.mjs", 'import "../src/adder.mjs"; throw new Error("맨 위 원인");\n'); assert.match((await go()).out, /맨 위 원인/);
    put("test/adder.test.mjs", 'import { gone } from "../src/adder.mjs";\n');
    for (const name of ["test/adder.test.mjs", "./test/adder.test.mjs", path.join(dir, "test", "adder.test.mjs"), "test/../test/adder.test.mjs"]) assert.match((await go(name)).out, /does not provide an export named 'gone'/, name);
    const color = process.env.FORCE_COLOR; process.env.FORCE_COLOR = "1";
    try { assert.match((await go()).out, /does not provide an export named 'gone'/, "색 켠 환경"); } finally { if (color === undefined) delete process.env.FORCE_COLOR; else process.env.FORCE_COLOR = color; }
    // 보고(stdout)에만 나오는 까닭: 처리 안 된 거절, 끝난 뒤 던진 오류, 까닭을 찍고 끝냄
    const t = 'import test, { describe } from "node:test"; test("t", () => {});\n';
    for (const why of ['Promise.reject(new Error("까닭"));', 'setTimeout(() => { throw new Error("까닭"); }, 20);', 'console.log("까닭"); process.exit(1);']) { put("test/adder.test.mjs", `import "../src/adder.mjs"; ${t}${why}\n`); const r = await go(); assert.equal(r.code, 1, why); assert.match(r.out, /까닭/, why); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const CI = (o = {}) => `name: ci\non:\n  ${o.on ?? "pull_request:"}\n${o.paths ? "    paths: [src/**]\n" : ""}jobs:\n  test:\n    runs-on: x\n${o.jobIf ? "    if: github.actor == 'x'\n" : ""}    steps:\n      - uses: actions/checkout@v4\n        if: always()\n      ${o.step ?? "- run: npm test"}\n  other:\n    if: false\n    steps:\n      - run: echo\n`;
test("2.258.1 [경로·없음] CI가 PR마다 전체를 도는지: 조건 없는 npm test만, 경로 거르기·잡/단계 조건·push만·주석이면 아님", () => {
  for (const ok of [CI(), CI().replace("      - uses: actions/checkout@v4\n", "      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n          cache: npm\n"), CI().replace("      - uses: actions/checkout@v4\n", "      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 0\n          persist-credentials: false\n          submodules: true\n"), CI({ step: "- name: t\n        run: npm run test" }), CI().replace("on:\n  pull_request:", "on: [push, pull_request]"), CI().replace("on:\n  pull_request:", "on: pull_request"), CI().replace("on:\n  pull_request:", "on:\n  - push\n  - pull_request"), CI({ on: "push:\n    branches: [main]\n  pull_request:" }), CI({ on: "pull_request:\n  workflow_dispatch:\n    inputs:\n      x:\n        type: string" }), CI({ step: "- run: npm test\n        env:\n          A: ${{ secrets.A }}" })]) assert.equal(runsFullTestsOnPr(ok), true, ok);
  for (const no of [CI({ on: "push:" }), CI({ on: "pull_request_target:" }), CI({ paths: true }), CI({ jobIf: true }), CI({ step: "- if: false\n        run: npm test" }), CI({ step: "- run: npm test\n        continue-on-error: true" }),
    CI({ jobIf: true }).replace("if: github.actor == 'x'", '"if": false'), CI().replace("    runs-on: x", "    runs-on: x\n    continue-on-error: true"), CI({ step: '- "if": false\n        run: npm test' }),
    CI({ on: "workflow_dispatch:\n    inputs:\n      pull_request:\n        type: string" }), CI().replace("      - uses: actions/checkout@v4\n", "      - uses: actions/checkout@v4\n        with:\n          ref: main\n"), CI().replace("      - uses: actions/checkout@v4\n", "      - uses: actions/checkout@v4\n        with:\n          repository: a/b\n"),
    ...['"paths": [src/**]', "'paths-ignore': [docs/**]", '"branches": [main]', '"types": [labeled]', "types: [opened]"].map((b) => CI().replace("  pull_request:", `  pull_request:\n    ${b}`)),
    CI().replace("on:\n  pull_request:", "on: { pull_request: { types: [labeled] }, issues: { types: [opened] } }"), CI().replace("on:\n  pull_request:", "on: { pull_request: }"), CI({ on: "pull_request: { paths: [a] }" }), CI({ on: '"pull_request":' }),
    ...['uses: "actions/checkout@v4"\n        with:\n          sparse-checkout: src', "uses: 'actions/checkout@v4'\n        with:\n          path: pr", 'with:\n          sparse-checkout: src\n        uses: "actions/checkout@v4"', "uses: Actions/Checkout@v4\n        with:\n          sparse-checkout: src", "uses: ./local\n        with:\n          x: 1"].map((w) => CI().replace("uses: actions/checkout@v4", w)), CI().replace("      - uses: actions/checkout@v4\n", "      -\n        uses: actions/checkout@v4\n        with:\n          sparse-checkout: src\n"),
    ...["sparse-checkout: src", "path: pr", "filter: blob:none", "fetch-depth: 0\n          sparse-checkout: |\n            src", "새것: 1"].map((w) => CI().replace("      - uses: actions/checkout@v4\n", `      - uses: actions/checkout@v4\n        with:\n          ${w}\n`)),
    ...["with: { ref: main }", "with: { repository: a/b }", 'with:\n          "ref": main'].map((w) => CI().replace("      - uses: actions/checkout@v4\n", `      - uses: actions/checkout@v4\n        ${w}\n`)),
    ...['"defaults":\n  run:\n    working-directory: web', "defaults:\n  run:\n    shell: cat {0}", "<<: *x", "x-co: &co\n  ref: main"].map((h) => CI().replace("jobs:", `${h}\njobs:`)),
    ...["with: *co", "<<: *co", "with:\n          <<: *co"].map((w) => CI().replace("      - uses: actions/checkout@v4\n", `      - uses: actions/checkout@v4\n        ${w}\n`)), CI().replace("      - uses: actions/checkout@v4\n", "      - *checkout\n      - uses: actions/checkout@v4\n"),
    CI().replace("    runs-on: x", "    runs-on: x\n    environment: prod"), CI({ step: "- run: npm test\n        shell: cat {0}" }), ...["-- --test-name-pattern=x", "|| true", "--workspace web"].flatMap((x) => [CI({ step: `- run: npm test\n          ${x}` }), CI({ step: `- name: t\n        run: npm test\n          ${x}` })]), CI({ step: "- run: npm test\n        working-directory: web" }),
    ...["branches: [release]", "branches-ignore: [\"orch/**\"]", "branches:\n      - main"].map((b) => CI().replace("  pull_request:", `  pull_request:\n    ${b}`)),
    CI({ step: "- if: false\n        with:\n          list:\n            - 1\n        run: npm test" }),
    CI({ step: "# - run: npm test" }), CI({ step: "- run: npm run test:data" }), CI({ step: "- run: npm ci && npm test" }), "", null]) assert.equal(runsFullTestsOnPr(no), false, String(no));
});

test("2.258.1 [설정] 스위치: 없으면 켬, off면 CI가 전체를 나눠 도는 저장소만 예전처럼, 못 읽는 폴더는 null", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "related-ci-")); execFileSync("git", ["init", "-q"], { cwd: dir });
  try {
    assert.equal(fullTestsInCi(dir, {}), null);
    fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".github/workflows/ci.yml"), CI());
    assert.equal(fullTestsInCi(dir, {}), null, "package.json을 못 읽으면 예전처럼");
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: NODE } }));
    assert.equal(fullTestsInCi(dir, {}), "ci.yml");
    assert.equal(fullTestsInCi(dir, { ORCH_RELATED_TESTS: "off" }), null);
    for (const [scripts, want] of [[{ test: "npm run test:unit", "test:unit": "vitest run" }, null], [{ test: "npm run a", a: "npm run test" }, null], [{ test: "node --test --import ./a.mjs tests/*.test.mjs" }, "ci.yml"], [{ test: "npm run test:a && python3 -m pytest -q tests", "test:a": "node --test tests/*.test.mjs" }, "ci.yml"], ...["bun test", "deno test", "npx tap", "jasmine", "cypress run", "python -m unittest", "turbo test", "make test", "tsx --test a.ts", "node --test && jest", "echo ok", ""].map((t) => [{ test: t }, null]), [{ build: "x" }, null], [{ test: "npm run lint && node --test", lint: "eslint ." }, null]]) {
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts }));
      assert.equal(fullTestsInCi(dir, {}), want, JSON.stringify(scripts));
    }
    fs.writeFileSync(path.join(dir, ".github/workflows/ci.yml"), "jobs:\n  p:\n    strategy:\n      matrix:\n        shard: [1, 2]\n");
    assert.equal(fullTestsInCi(dir, { ORCH_RELATED_TESTS: "off" }), "ci.yml");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  for (const v of [undefined, "", "on", "1"]) assert.equal(relatedOn({ ORCH_RELATED_TESTS: v }), true);
  for (const v of ["off", "0", "x"]) assert.equal(relatedOn({ ORCH_RELATED_TESTS: v }), false);
  assert.equal(fullTestsInCi(new URL("../..", import.meta.url).pathname, {}), "ci.yml", "허브 자신도 CI가 전체를 돈다");
});

test("2.258.1 [경로] 지시: 도구의 실제 경로가 들어가고 전체 테스트를 시키는 말이 없으며, 도구 실행을 검증으로 센다", () => {
  const { plan } = C.parsePlan("```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }) + "\n```");
  const p = C.implementPrompt(plan, 1), out = C.testsRule(p, { fullInCi: true, related: true });
  assert.ok(out.includes(`\`${RELATED_CMD}\``) && fs.existsSync(/"(.+)"/.exec(RELATED_CMD)[1]), "지시에 적힌 도구가 실제로 있음");
  assert.ok(!out.includes("끝내기 전에 전체(`npm test`)를 **한 번"));
  // 끄면 새 도구 이야기가 어디에도 없다(CI가 나눠 도는 저장소의 예전 글 그대로)
  const off = [C.testsRule(p, { fullInCi: true }), CC.ciVerifyRule(CC.verifyPrompt({}), { fullInCi: true }), FULL_SUITE_BLOCK("ci.yml", false, false)];
  for (const t of off) assert.ok(!t.includes("related-tests") && !t.includes("관련 테스트 도구"), t);
  assert.ok(off[0].includes(C.IMPL_TESTS_CI) && off[1].includes(CC.FULL_VERIFY_CI));
  for (const t of [CC.ciVerifyRule(CC.verifyPrompt({}), { fullInCi: true, related: true }), FULL_SUITE_BLOCK("ci.yml", false, true)]) assert.ok(t.includes(RELATED_CMD), t);
  const seen = (command) => summarizeTools([{ type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Bash", input: { command } }] } }]).verify.includes("관련 테스트");
  for (const c of [RELATED_CMD, 'node "/tmp/r/orch/related-tests.mjs"', `cd a && ${RELATED_CMD} tests/x.test.mjs 2>&1 | tail -5`, "X=1 node /r/orch/related-tests.mjs", "timeout 600 node --no-warnings '/r/orch/related-tests.mjs'", "env X=1 node /r/orch/related-tests.mjs", "if node /r/orch/related-tests.mjs; then echo ok; fi"]) assert.equal(seen(c), true, c);
  // 읽기·찾기·글 속 이름은 돌린 것이 아니다
  for (const c of ["cat /r/orch/related-tests.mjs", "grep -n x scripts/orch/related-tests.mjs", 'git commit -m "node 도구 related-tests.mjs"', 'echo "node related-tests.mjs"', "git commit -m '제목\nnode related-tests.mjs 씀'", "echo node related-tests.mjs", "node --check scripts/orch/related-tests.mjs", "cat <<EOF\nnode related-tests.mjs\nEOF", "node --check a.mjs && sed -n 1p related-tests.mjs", "node --test scripts/orch/related-tests.test.mjs"]) assert.equal(seen(c), false, c);
});

const repo = (fn) => async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "related-")));
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" });
  const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  const go = async (args = [], at = dir) => { const out = []; const code = await main(args, at, (s) => out.push(s)); return { code, out: out.join("\n") }; };
  const base = () => { git("add", "-A"); git("commit", "-qm", "a"); git("update-ref", "refs/remotes/origin/main", "HEAD"); };
  try { git("init", "-q", "-b", "main"); await fn({ dir, git, put, go, base }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const T = (name, body = "") => `import t from "node:test"; t("${name}", () => { ${body} });\n`;

// 진짜 실행을 띄우는 시험들: 저장소를 따로 만들어 쓰니 함께 돌린다(하나씩이면 CI가 1분 넘게 늦어짐). process.env를 바꾸는 둘은 아래에서 따로.
describe("관련 테스트 도구를 실제로 돌리기", { concurrency: 4 }, () => {
test("2.258.1 [경로·없음] 이름에 무늬 글자([id]·*)가 있는 테스트도 실제로 돌고, 하나도 안 돌았으면 통과라고 하지 않는다", repo(async ({ put, go, base }) => {
  put("package.json", JSON.stringify({ type: "module", scripts: { test: NODE } })); base();
  for (const f of ["app/[id]/a.test.mjs", "app/(그룹)/b.test.mjs", "app/c*.test.mjs", "한글/ㄱ ㄴ.test.mjs"]) {
    put(f, T("무늬", 'throw new Error("돌았음");')); const bad = await go([f]); assert.equal(bad.code, 1, f); assert.match(bad.out, /돌았음/, f);
    put(f, T("무늬")); const ok = await go([f]); assert.equal(ok.code, 0, ok.out); assert.match(ok.out, /✅ node 테스트 1개 파일 통과/);
  }
  assert.equal(literal("a/[id]/b*c?.mjs"), "a/[[]id]/b[*]c[?].mjs"); assert.equal(literal("tests/a.test.mjs"), "tests/a.test.mjs");
  // 하나라도 못 돌리면 통과가 아니다: 없는 이름을 섞음, 감싸도 node가 못 읽는 이름
  for (const f of ["app/gone.test.mjs", "app/{x}/d.test.mjs", "app/@(x)/e.test.mjs"]) { if (!/gone/.test(f)) put(f, T("무늬")); const r = await go(["app/[id]/a.test.mjs", f]); assert.equal(r.code, 1, r.out); assert.ok(r.out.includes(f), r.out); }
  put("empty.test.mjs", "const a = 1;\n"); const empty = await go(["empty.test.mjs"]); assert.equal(empty.code, 1); assert.match(empty.out, /하나도 돌지 않았습니다/);
  const mixed = await go(["app/[id]/a.test.mjs", "empty.test.mjs"]); assert.equal(mixed.code, 1, "옆 파일이 돌았어도"); assert.match(mixed.out, /하나도 돌지 않았습니다[^\n]*: empty\.test\.mjs/);
  put("node_modules/h/h.test.mjs", T("h")); const inside = await go(["app/[id]/a.test.mjs", "node_modules/h/h.test.mjs"]); assert.equal(inside.code, 1); assert.match(inside.out, /안 돌린 테스트 1개[^\n]*node_modules/);
  // 테스트를 도우미가 만들어도 돈 것으로 본다
  put("lib/make.mjs", 'import t from "node:test"; export const make = () => t("도우미", () => {});\n'); put("made.test.mjs", 'import { make } from "./lib/make.mjs"; make();\n'); assert.equal((await go(["made.test.mjs"])).code, 0);
  put("skip.test.mjs", 'import t from "node:test"; t.skip("나중", () => {}); console.log("pass 3"); console.log("# pass 3");\n');
  const skip = await go(["skip.test.mjs"]); assert.ok(!/✅/.test(skip.out) && /모두 건너뜀/.test(skip.out), skip.out);
  const both = await go(["app/[id]/a.test.mjs", "skip.test.mjs"]); assert.equal(both.code, 0); assert.match(both.out, /모두 건너뛴 파일\(확인한 것 아님\): skip\.test\.mjs/);
}));

test("2.258.1 [없음] describe만 있는 파일: 테스트가 없으면 실패, 통째로 건너뛰었으면 '모두 건너뜀' — 혼자 줘도, 도는 파일과 함께 줘도 같은 판정이다", repo(async ({ put, go, base }) => {
  put("package.json", JSON.stringify({ type: "module", scripts: { test: NODE } })); base(); put("a.test.mjs", T("더하기"));
  const D = (x) => `import t, { describe } from "node:test"; ${x}\n`;
  for (const [body, skipped] of [['describe("x", () => {});', false], ['describe("x", () => { describe("y", () => {}); });', false], ['describe.skip("x", () => { t("z", () => {}); });', true], ['describe("x", { skip: true }, () => { t("z", () => {}); });', true], ['describe("x", () => { t.skip("z", () => {}); });', true]]) for (const others of [[], ["a.test.mjs"]]) {
    put("b.test.mjs", D(body)); const r = await go([...others, "b.test.mjs"]);
    if (skipped) { assert.equal(r.code, 0, body + r.out); assert.match(r.out, others.length ? /모두 건너뛴 파일\(확인한 것 아님\): b\.test\.mjs/ : /모두 건너뜀/, body); if (!others.length) assert.doesNotMatch(r.out, /✅/); }
    else { assert.equal(r.code, 1, body + r.out); assert.match(r.out, /하나도 돌지 않았습니다[^\n]*: b\.test\.mjs/, body); }
  }
  put("b.test.mjs", D('describe("x", () => { t("z", () => {}); t.skip("w", () => {}); });')); const r = await go(["b.test.mjs"]); assert.equal(r.code, 0); assert.match(r.out, /✅/); assert.doesNotMatch(r.out, /건너뛴/);
}));

test("2.258.1 [경로·순서] 도우미가 만든 테스트도 그것을 부른 파일의 것으로 센다: describe 안이든 밖이든, 돌았든 건너뛰었든, 혼자든 다른 파일과 함께든 같은 판정", repo(async ({ put, go, base }) => {
  put("package.json", JSON.stringify({ type: "module", scripts: { test: NODE } })); base(); put("a.test.mjs", T("더하기"));
  put("lib/make.mjs", 'import t from "node:test"; export const make = (o = {}) => t("공통", o, () => {}); export const wrap = (n, f) => t(n, f);\n'); put("m.test.mjs", 'import { make } from "./lib/make.mjs"; make();\n');
  const D = (x) => `import t, { describe } from "node:test"; import { make, wrap } from "./lib/make.mjs"; ${x}\n`, S = "{ skip: true }";
  for (const [body, want] of [['describe("x", () => { make(); });', "ran"], ['describe("x", () => { wrap("y", () => {}); });', "ran"], ["make();", "ran"], [`t.skip("z", () => {}); make();`, "ran"], [`make(${S});`, "skipped"], [`describe("x", () => { make(${S}); });`, "skipped"], [`t.skip("z", () => {}); make(${S});`, "skipped"], ['describe("x", () => {});', "empty"], ["void make;", "empty"]])
    for (const others of [[], ["m.test.mjs", "a.test.mjs"]]) {
      put("b.test.mjs", D(body)); const r = await go([...others, "b.test.mjs"]), at = `${body} ${others}\n${r.out}`;
      assert.equal(r.code, want === "empty" ? 1 : 0, at); assert.equal(/모두 건너뛴 파일\(확인한 것 아님\): b\.test\.mjs/.test(r.out), want === "skipped", at); assert.equal(/하나도 돌지 않았습니다[^\n]*: b\.test\.mjs/.test(r.out), want === "empty", at); assert.equal(/✅/.test(r.out), want === "ran" || (want === "skipped" && others.length > 0), at);
    }
}));

/** 진짜 typescript 폴더: 이 저장소의 것(CI), 없으면 이 컴퓨터에 깔린 tsc의 것. 흉내 낸 빌드로는 나오는 자리(rootDir)를 못 본다(#1014 여섯 번째 검수). */
const TYPESCRIPT = (() => {
  const own = new URL("../../node_modules/typescript", import.meta.url).pathname; if (fs.existsSync(path.join(own, "bin/tsc"))) return own;
  for (const d of (process.env.PATH ?? "").split(":")) try { return path.resolve(path.dirname(fs.realpathSync(path.join(d, "tsc"))), ".."); } catch { /* 없음 */ }
  return null;
})();
/** .ts를 빌드해 돌리는 저장소. common: rootDir을 안 적으면 되는 공통 폴더(tsc 6부터는 적어야 한다). o: tsconfig.test.json의 compilerOptions에 더할 것, include, test: 빌드 뒤 명령 */
const built = (fn) => repo(async (r) => {
  const conf = ({ include = ["src/**/*.ts"], common = "src", test: t = 'node --test $(find .tb -name "*.test.js") $(find scripts -name "*.test.mjs")', ...o } = {}) => {
    r.put("tsconfig.test.json", JSON.stringify({ compilerOptions: { target: "es2022", lib: ["es5"], module: "commonjs", strict: false, skipLibCheck: true, types: [], outDir: ".tb", ...(+/^\d+/.exec(JSON.parse(fs.readFileSync(path.join(TYPESCRIPT, "package.json"), "utf8")).version)[0] >= 6 ? { ignoreDeprecations: "6.0", rootDir: common } : {}), incremental: false, noEmit: false, ...o }, include }));
    const out = path.posix.normalize(o.outDir ?? ".tb"); r.put("package.json", JSON.stringify({ scripts: { test: `rm -rf ${out} && tsc -p tsconfig.test.json && ${t}; result=$?; rm -rf ${out}; exit $result` } }));
  };
  r.put(".gitignore", "node_modules\n.tb\n"); r.put("scripts/a.test.mjs", T("하나")); r.put("node_modules/x", ""); fs.symlinkSync(TYPESCRIPT, path.join(r.dir, "node_modules/typescript"));
  await fn({ ...r, conf });
});
const TS = (name, body = "", top = "") => `declare const require: any, __dirname: string; const t = require("node:test"); ${top} t("${name}", () => { ${body} }); export {};\n`;

test("2.258.1 [경로·실패] .ts를 빌드해 돌리는 저장소: include·rootDir에 따라 나오는 자리가 달라도(진짜 tsc) npm test처럼 빌드한 것을 모두 돌리고 실패를 놓치지 않는다", built(async ({ dir, put, go, base, conf }) => {
  put("src/lib/m.ts", "export const m = 1;\n"); put("src/lib/k.test.ts", TS("그대로"));
  for (const o of [{}, { rootDir: "." }, { rootDir: "src" }, { include: ["src/lib/**/*.ts"], common: "src/lib" }, { include: ["src/**/*.ts", "docs/*.ts"], common: "." }, { outDir: "./out/test" , test: 'node --test $(find out/test -name "*.test.js")' }]) {
    const name = JSON.stringify(o); conf(o); put("docs/d.ts", "export const d = 1;\n"); fs.rmSync(path.join(dir, "src/lib/m.test.ts"), { force: true }); base(); assert.equal(usesRelated(dir, {}, ""), true, name);
    put("src/lib/m.test.ts", TS("깨짐", 'throw new Error("틀림");', 'const { m } = require("./m.js"); void m;'));
    const first = name === "{}"; for (const a of first ? [[], ["src/lib/m.test.ts"]] : [[]]) { const r = await go(a); assert.equal(r.code, 1, `${name} ${a}\n${r.out}`); assert.match(r.out, /틀림/, name); assert.match(r.out, /빌드한 것은 모두/, name); }
    if (first) { put("src/lib/m.test.ts", TS("고침")); const r = await go(); assert.equal(r.code, 0, `${name}\n${r.out}`); assert.match(r.out, /✅ node 테스트 2개 파일\(빌드한 것은 모두\) 통과/, name); assert.match(r.out, /^돌린 것: src\/lib\/m\.test\.ts$/m, name); }
    assert.ok(!fs.existsSync(path.join(dir, o.outDir ?? ".tb")), "빌드 폴더를 남기지 않음");
  }
  // 바꾼 테스트에 test()가 없으면 실패, 원래 그렇던 다른 파일은 npm test처럼 지나간다
  put("src/lib/k.test.ts", "export {};\n"); base(); put("src/lib/m.test.ts", TS("또")); assert.equal((await go()).code, 0); put("src/lib/m.test.ts", "export const x = 1;\n"); const e = await go(); assert.equal(e.code, 1); assert.match(e.out, /하나도 돌지 않았습니다[^\n]*m\.test\.js/);
}));

test("2.258.1 [경로·없음] .ts를 빌드해 돌리는 저장소: npm test가 이름으로 뺀 것·빌드 범위 밖·.spec.ts는 'npm test에 없는 테스트'로 알리고 끝값에 넣지 않는다. 빌드가 안 되면 까닭을 말하고 1이다", built(async ({ dir, put, go, base, conf }) => {
  conf({ test: 'node --test $(find .tb -name "*.test.js" ! -name "*.db.test.js") $(find scripts -name "*.test.mjs")' }); put("src/m.ts", "export const m = 1;\n"); put("src/m.db.test.ts", TS("DB", 'throw new Error("DB 없음");', 'const { m } = require("./m.js"); void m;')); put("src/k.test.ts", TS("그대로")); base();
  put("src/m.ts", "export const m = 2;\n"); put("scripts/a.test.mjs", T("둘")); put("e2e/login.spec.ts", "export {};\n"); put("components/x.test.tsx", "export {};\n");
  let r = await go(); assert.equal(r.code, 0, r.out); assert.match(r.out, /`npm test`에 없는 테스트 3개는 돌리지 않았습니다/); for (const f of ["src/m.db.test.ts", "e2e/login.spec.ts", "components/x.test.tsx"]) assert.ok(r.out.includes(f), f); assert.doesNotMatch(r.out, /CI가 돌림/); assert.match(r.out, /^돌린 것: scripts\/a\.test\.mjs$/m);
  for (const f of ["src/m.db.test.ts", "e2e/login.spec.ts", "components/x.test.tsx"]) { r = await go([f]); assert.equal(r.code, 1, f); assert.match(r.out, /❌ 이름을 주었지만 여기서 돌리지 못했습니다[^\n]*CI도 돌리지 않으니/, f); assert.match(r.out, /^돌린 것: 없음$/m, f); assert.doesNotMatch(r.out, /CI가 돌림/, f); }
  // 자기 자리(__dirname) 기준으로 저장소 파일을 읽는 테스트도 npm test와 같다(같은 폴더에 빌드)
  put("fixtures/x.json", "{}"); put("src/f.test.ts", TS("자리", 'require("node:fs").readFileSync(require("node:path").join(__dirname, "../fixtures/x.json"));')); r = await go(["src/f.test.ts"]); assert.equal(r.code, 0, r.out);
  put("src/f.test.ts", "const n: number = ;\n"); r = await go(); assert.equal(r.code, 1); assert.match(r.out, /❌ 테스트 빌드 실패\nsrc\/f\.test\.ts/); fs.rmSync(path.join(dir, "src/f.test.ts"));
  put("scripts/{x}.test.mjs", T("이름")); r = await go(); assert.equal(r.code, 1); assert.match(r.out, /❌ 바꾼 테스트 돌리기 실패\n[^\n]*scripts\/\{x\}\.test\.mjs/); fs.rmSync(path.join(dir, "scripts/{x}.test.mjs"));
  put(".gitignore", "node_modules\n"); base(); put("src/n.test.ts", TS("새것")); put(".tb/mine.txt", "내 파일"); r = await go(); assert.equal(r.code, 1); assert.match(r.out, /무시하지 않는 파일\(\.tb\/mine\.txt\)/); assert.ok(fs.existsSync(path.join(dir, ".tb/mine.txt")), "지우지 않음"); fs.rmSync(path.join(dir, ".tb"), { recursive: true });
  fs.rmSync(path.join(dir, "node_modules/typescript")); r = await go(); assert.equal(r.code, 1); assert.match(r.out, /❌ 테스트 빌드 실패\n[^\n]*typescript가 없어/);
}));

/** 우리 저장소들이 지금 쓰는 test 명령(허브는 진짜 package.json). */
const REAL = {
  hub: JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).scripts,
  quant: { test: "npm run test:node && python3 -m pytest -q -n auto tests", "test:node": "node --experimental-strip-types --test tests/*.test.mjs" },
  teaching: { test: "node --experimental-strip-types --test tests/*.test.mjs" },
  sandbox: { test: 'node --test "test/**/*.test.mjs" && node replay/run-tests.mjs hub-686 hub-666' },
};
test("2.258.1 [경로] testCommands: 우리 저장소들의 test 명령을 그대로 읽고, npm test가 돌리는 파일만 범위로 본다", () => {
  const look = (scripts, files) => { const c = testCommands(scripts); return [c.map((x) => x.kind), c.find((x) => x.kind === "node").flags, files.filter(testRange(c))]; };
  assert.deepEqual(look(REAL.quant, ["tests/a.test.mjs", "tests/db/a.test.mjs", "web/a.test.mjs", "tests/test_a.py", "api/test_b.py", "src/a.test.ts"]), [["node", "pytest"], ["--experimental-strip-types"], ["tests/a.test.mjs", "tests/test_a.py"]]);
  assert.deepEqual(look(REAL.teaching, ["tests/a.test.mjs", "tests/a.test.js", "tests/x/a.test.mjs", "tests/test_a.py"]), [["node"], ["--experimental-strip-types"], ["tests/a.test.mjs"]]);
  assert.deepEqual(look(REAL.sandbox, ["test/a.test.mjs", "test/x/y/a.test.mjs", "a.test.mjs", "replay/a.test.mjs"]), [["node"], [], ["test/a.test.mjs", "test/x/y/a.test.mjs"]]);
  assert.deepEqual(look(REAL.hub, ["scripts/orch/core.test.mjs", "scripts/login-smoke.test.mjs", "src/lib/orch/model.test.ts", "src/a.spec.ts", "docs/a.test.mjs"]), [["build", "node"], ["--test-timeout=120000", "--import", "./scripts/orch/test-env.mjs"], ["scripts/orch/core.test.mjs", "src/lib/orch/model.test.ts"]]);
  assert.equal(usesRelated(new URL("../..", import.meta.url).pathname, {}, ""), true, "허브 자신도 쓴다");
});

test("2.258.1 [경로·실패] testCommands: 아는 모양과 글자 하나라도 다르면 null이라 예전처럼 전체를 돌린다(명령을 읽어 흉내 내지 않음)", () => {
  const node = "node --test tests/*.test.mjs", built = (head = "rm -rf .tb && tsc -p tsconfig.test.json", tail = "; result=$?; rm -rf .tb; exit $result", n = 'node --test $(find .tb -name "*.test.js")') => `${head} && ${n}${tail}`;
  assert.ok(testCommands({ test: built() })); assert.ok(testCommands({ test: node }));
  for (const t of ["node --test", "node --test tests", "node --test tests/**/*.test.mjs", "node --test tests/*.mjs", 'node --test "**/*.spec.ts"', "node --test --test-only tests/*.test.mjs", "node --test --test-name-pattern=x tests/*.test.mjs", "node --test --test-concurrency=1 tests/*.test.mjs", "node --conditions x --test tests/*.test.mjs", "NODE_ENV=x node --test tests/*.test.mjs",
    `${node} && ${node}`, `node --test a/*.test.mjs && node --test b/*.test.mjs`, `python3 -m pytest -q tests && ${node}`, "python3 -m pytest -q a && python3 -m pytest -q b", `${node}; python3 -m pytest -q tests`, `${node} || true`, `${node} | tee log`, `${node} > log`, `echo x > y && ${node}`, `rm -rf data && ${node}`, `cd web && ${node}`, `${node} && node replay.mjs $(ls)`, `${node} && node replay.mjs > x`, `${node} && node ../x.mjs && python3 -m pytest -q tests`,
    'python3 -m pytest -q -k "not slow" tests', "python3 -m pytest -q -m slow tests", "pytest -q tests", "python3 -m pytest tests", "python -m pytest -q tests", `npm run lint && ${node}`, "npm run test:unit && python3 -m pytest -q tests", "vitest run", "",
    built(undefined, ""), built("tsc -p tsconfig.test.json"), built("rm -rf .tb; tsc -p tsconfig.test.json"), built("rm -rf .tb && tsc -b"), built("rm -rf .tb && tsc -p tsconfig.json"), built("rm -rf out && tsc -p tsconfig.test.json"), built(undefined, "; result=$?; rm -rf out; exit $result"), built(undefined, undefined, 'node --test $(find .tb -name "*.test.mjs")'), built(undefined, undefined, 'node --test $(find scripts -name "*.test.mjs")'),
    "rm -rf ../x && tsc -p tsconfig.test.json && node --test $(find ../x -name \"*.test.js\"); result=$?; rm -rf ../x; exit $result", "rm -rf node_modules && tsc -p tsconfig.test.json && node --test $(find node_modules -name \"*.test.js\"); result=$?; rm -rf node_modules; exit $result"]) assert.equal(testCommands({ test: t }), null, t);
  for (const s of [undefined, {}, { test: 1 }, { test: node, pretest: "npm run build" }, { ...REAL.quant, "pretest:node": "x" }, { ...REAL.quant, "test:node": "npm run test:node" }, { ...REAL.quant, "test:node": `${node} && node x.mjs` }]) assert.equal(testCommands(s), null, JSON.stringify(s));
});

test("2.258.1 [경로·실패] 빌드하는 저장소의 tsconfig.test.json이 아는 모양이 아니면 예전처럼 전체를 돌린다", built(async ({ dir, put, base, conf }) => {
  put("src/k.test.ts", TS("그대로")); const uses = () => { base(); return usesRelated(dir, {}, ""); }; conf(); assert.equal(uses(), true);
  for (const o of [{ incremental: true }, { incremental: undefined }, { noEmit: true }, { noEmit: undefined }, { outDir: undefined }, { composite: true }, { tsBuildInfoFile: "x" }, { emitDeclarationOnly: true }, { include: ["src"] }, { include: ["src/**/*"] }, { include: ["src/**/*.ts", "src/**/*.js"] }, { include: ["src/**/*.mts"] }, { include: [] }, { include: undefined }]) { conf(o); if ("outDir" in o || ("include" in o && !o.include)) { const c = JSON.parse(fs.readFileSync(path.join(dir, "tsconfig.test.json"), "utf8")); if ("outDir" in o) delete c.compilerOptions.outDir; else delete c.include; put("tsconfig.test.json", JSON.stringify(c)); } assert.equal(uses(), false, JSON.stringify(o)); }
  conf(); put("tsconfig.test.json", "{ // 설명\n}"); assert.equal(uses(), false, "못 읽음"); conf(); put(".gitignore", "node_modules\n"); put(".tb/a.js", "1"); assert.equal(uses(), false, "빌드 폴더에 커밋한 파일");
}));

test("2.258.1 [순서·되풀이] 같은 작업에서 두 번 돌려도 결과가 같고, 저장소에 설치한 명령(node_modules/.bin)을 찾는다", built(async ({ dir, put, go, base, conf }) => {
  conf(); put("src/m.ts", "export const m = 1;\n"); put("node_modules/.bin/mytool", "#!/bin/sh\necho hi\n"); fs.chmodSync(path.join(dir, "node_modules/.bin/mytool"), 0o755); base();
  put("src/m.test.ts", TS("도구", 'require("node:child_process").execFileSync("mytool"); throw new Error("틀림");')); const one = await go(), two = await go();
  assert.equal(one.code, 1); assert.match(one.out, /틀림/); assert.equal(two.code, 1); assert.match(two.out, /틀림/); put("src/m.test.ts", TS("도구", 'require("node:child_process").execFileSync("mytool");')); for (let i = 0; i < 2; i++) { const r = await go(); assert.equal(r.code, 0, r.out); }
}));

test("2.258.1 [경계] 테스트 이름을 파일 이름으로 지어도 돈 것으로 센다", repo(async ({ put, go, base }) => {
  put("package.json", JSON.stringify({ type: "module", scripts: { test: NODE } })); base(); put("a.test.mjs", T("a.test.mjs")); const r = await go(["a.test.mjs"]); assert.equal(r.code, 0, r.out); assert.match(r.out, /✅/);
}));

test("2.258.1 [경로·실패] npm test가 돌리지 않는 테스트(DB·따로 준비)는 바꿨어도 돌리지 않고 알리며, 이름을 주면 돌린다", repo(async ({ put, go, base }) => {
  put("package.json", JSON.stringify({ type: "module", scripts: { test: "node --test tests/*.test.mjs", "test:db": "node --test tests/db/*.test.mjs" } }));
  put("src/user.mjs", "export const u = 1;\n"); put("tests/user.test.mjs", `import "../src/user.mjs"; ${T("안")}`); put("tests/db/user.test.mjs", `import "../../src/user.mjs"; ${T("DB", 'throw new Error("DB 없음");')}`); base();
  put("src/user.mjs", "export const u = 2;\n");
  const r = await go(); assert.equal(r.code, 0, r.out); assert.match(r.out, /돌린 것: tests\/user\.test\.mjs/); assert.match(r.out, /`npm test`에 없는 테스트 1개는 돌리지 않았습니다.*tests\/db\/user\.test\.mjs/);
  const named = await go(["tests/db/user.test.mjs"]); assert.equal(named.code, 1); assert.match(named.out, /DB 없음/);
}));

test("2.258.1 [실패·없음] 안쪽 폴더에서 불러도 저장소 전체를 보고, 무엇이 바뀌었는지 못 읽으면 통과가 아니라 1로 알린다", repo(async ({ dir, git, put, go, base }) => {
  put("package.json", JSON.stringify({ type: "module", scripts: { test: NODE } }));
  put("src/adder.mjs", "export const a = 1;\n"); put("test/adder.test.mjs", `import "../src/adder.mjs"; ${T("더하기", 'throw new Error("깨짐");')}`); base();
  put("src/adder.mjs", "export const a = 2;\n");
  for (const [args, at] of [[[], "src"], [["adder.test.mjs"], "test"], [["../test/adder.test.mjs"], "src"]]) { const r = await go(args, path.join(dir, at)); assert.equal(r.code, 1, `${at} ${args}`); assert.match(r.out, /깨짐/); }
  git("update-ref", "-d", "refs/remotes/origin/main");
  const lost = await go(); assert.equal(lost.code, 1); assert.match(lost.out, /무엇이 바뀌었는지 읽지 못했습니다/);
  assert.match((await go(["test/adder.test.mjs"])).out, /깨짐/, "이름을 주면 돌린다");
  put("package.json", "{ 깨짐"); const broken = await go(["test/adder.test.mjs"]); assert.equal(broken.code, 1); assert.match(broken.out, /package\.json을 읽지 못했습니다/);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "nogit-"));
  try { const r = await go([], bare); assert.equal(r.code, 1); assert.match(r.out, /git 저장소를 읽지 못해/); } finally { fs.rmSync(bare, { recursive: true, force: true }); }
}));

test("2.258.1 [겹침·순서] 작업 중에 main을 합치면(합친 뒤·충돌을 푸는 중) main에서 온 파일은 빼고, 안 합쳤으면 시작 뒤 바꾼 것 모두", repo(async ({ dir, git, put, base }) => {
  put("a.mjs", "1\n"); put("b.mjs", "1\n"); put("c.mjs", "1\n"); base();
  const start = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim(), got = (s = start) => changedFiles(dir, s).changed.sort();
  git("checkout", "-qb", "other"); put("b.mjs", "다른 계획\n"); put("c.mjs", "다른 계획\n"); git("commit", "-qam", "b"); git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "main"); put("a.mjs", "나\n"); git("commit", "-qam", "mine"); put("새 파일.mjs", "1\n");
  assert.deepEqual(got(), ["a.mjs", "새 파일.mjs"], "main이 앞서 갔어도 안 합쳤으면 내 것만");
  git("merge", "-q", "--no-commit", "--no-ff", "other"); assert.deepEqual(got(), ["a.mjs", "새 파일.mjs"], "합치는 중");
  git("commit", "-qm", "m"); assert.deepEqual(got(), ["a.mjs", "새 파일.mjs"], "합친 뒤");
  put("c.mjs", "둘 다 고침\n"); assert.deepEqual(got(), ["a.mjs", "c.mjs", "새 파일.mjs"], "충돌을 풀며 내가 고친 것은 남는다");
  assert.deepEqual(got(""), ["a.mjs", "c.mjs", "새 파일.mjs"], "시작 커밋이 없으면 main과 비교");
  git("update-ref", "-d", "refs/remotes/origin/main"); assert.equal(changedFiles(dir, "없는커밋").changed, null);
}));

test("2.258.1 [설정·경로] 막기 훅: 스위치가 꺼졌거나 흉내 낼 수 없는 저장소면 훅에도 끔을 넘겨, 나눠 도는 저장소의 막는 글이 예전 그대로다", repo(async ({ dir, put }) => {
  put(".github/workflows/ci.yml", "jobs:\n  p:\n    strategy:\n      matrix:\n        shard: [1, 2]\n");
  const here = new URL("./tool-time.mjs", import.meta.url).pathname, input = JSON.stringify({ tool_name: "Bash", tool_input: { command: "npm test" }, cwd: dir });
  const block = (mode, sw) => {
    const file = path.join(dir, `${mode}.json`), env = { ...process.env, RUNNER_TEMP: dir, ORCH_RELATED_TESTS: sw };
    execFileSync(process.execPath, [here, mode, file], { cwd: dir, env, stdio: "pipe" });
    const cmd = JSON.parse(fs.readFileSync(file, "utf8")).hooks.PreToolUse.flatMap((h) => h.hooks).map((h) => h.command).find((c) => / guard /.test(c));
    delete env.ORCH_RELATED_TESTS;   // 검수 잡의 Claude 단계에는 이 값이 없다
    try { execFileSync("sh", ["-c", cmd], { cwd: dir, env, input, stdio: "pipe" }); return ""; } catch (e) { assert.equal(e.status, 2); return String(e.stderr); }
  };
  for (const [test_, sw, want] of [[NODE, "on", true], [NODE, "off", false], ["vitest run", "on", false]]) {
    put("package.json", JSON.stringify({ scripts: { test: test_ } }));
    for (const mode of ["settings", "guard-settings"]) { const t = block(mode, sw); assert.ok(t, "막음"); assert.equal(t.includes("related-tests.mjs"), want, `${test_} ${sw} ${mode}`); }
  }
}));

test("2.258.1 [순서] 전체를 CI에 맡기는지는 작업을 시작한 커밋으로 정한다: 구현이 새 파일을 더하거나 package.json을 바꿔도 훅과 뒤에 만드는 지시의 답이 뒤집히지 않는다", repo(async ({ dir, put, base }) => {
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim(), look = (start) => [usesRelated(dir, {}, start), fullTestsInCi(dir, {}, start)];
  put(".github/workflows/ci.yml", CI()); put("src/a.test.mjs", T("a")); put("package.json", JSON.stringify({ scripts: { test: NODE } })); base(); const start = git("rev-parse", "HEAD");
  assert.deepEqual(look(start), [true, "ci.yml"]);
  put("pytest.ini", ""); assert.deepEqual(look(start), [true, "ci.yml"], "새로 만든 파일");
  put("package.json", JSON.stringify({ scripts: { test: "vitest" } })); assert.deepEqual(look(""), [false, null], "시작 커밋을 모르면 지금 파일로"); git("add", "-A"); git("-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "x"); assert.deepEqual(look(start), [true, "ci.yml"], "커밋한 뒤에도");
  assert.deepEqual(look(git("rev-parse", "HEAD")), [false, null], "다음 작업은 그때의 시작 커밋으로"); assert.deepEqual(look("0".repeat(40)), [false, null], "이 저장소에 없는 커밋이면 지금 파일로");
}));

test("2.258.1 [경로] pytest 설정을 따로 둔 저장소는 예전처럼 전체를 돌린다(이름·고르기·기준 폴더를 바꿀 수 있음). 의존성에만 적힌 것은 괜찮다", repo(async ({ dir, put }) => {
  put(".github/workflows/ci.yml", CI()); put("package.json", JSON.stringify({ scripts: { test: "python3 -m pytest -q tests" } })); put("tests/test_a.py", "def test_a(): pass\n");
  const uses = (f, text) => { put(f, text); const r = usesRelated(dir, {}, ""); fs.rmSync(path.join(dir, f)); return r; };
  assert.equal(usesRelated(dir, {}, ""), true);
  for (const [f, t] of [["pytest.ini", "[pytest]\npython_files = check_*.py\n"], ["pytest.ini", ""], [".pytest.ini", "[pytest]\n"], ["pytest.toml", ""], ["api/pytest.ini", "[pytest]\n"], ["tox.ini", "[pytest]\naddopts = -m 'not slow'\n"], ["setup.cfg", "[tool:pytest]\nx = 1\n"], ["pyproject.toml", '[tool.pytest.ini_options]\naddopts = "-k slow"\n'], ["pyproject.toml", '[tool]\npytest.ini_options.python_files = ["check_*.py"]\n'], ["pyproject.toml", '[tool]\npytest = { ini_options = {} }\n'], ["pyproject.toml", '[tool."pytest"]\nx = 1\n'], ["web/pyproject.toml", "[tool.pytest]\n"]]) assert.equal(uses(f, t), false, `${f} ${t}`);
  for (const [f, t] of [["pyproject.toml", '[project]\ndependencies = ["pytest>=8", "x"]\n'], ["setup.cfg", "[metadata]\nname = x\n"], ["docs/notes.txt", "[pytest]"]]) assert.equal(uses(f, t), true, `${f} ${t}`);
}));

});

test("2.258.1 [겹침·순서] npm test처럼 node 묶음이 끝난 뒤에 파이썬을 돌린다. 동시 개수를 정한 저장소(같은 포트·DB를 쓰는 테스트)는 이 도구를 쓰지 않는다", repo(async ({ dir, put, go, base }) => {
  const git = (t) => put("package.json", JSON.stringify({ type: "module", scripts: { test: t } }));
  for (const f of ["--test-concurrency=1", "--test-concurrency 1", "--test-concurrency=4", "--test-isolation=none"]) { git(`node ${f} --test "**/*.test.mjs"`); assert.equal(usesRelated(dir, {}, ""), false, f); }
  git(`${NODE} && python3 -m pytest -q tests`); base();
  put("a.test.mjs", `import t from "node:test"; import fs from "node:fs"; t("a", async () => { fs.writeFileSync("shared.lock", "", { flag: "wx" }); await new Promise((r) => setTimeout(r, 300)); fs.rmSync("shared.lock"); });\n`); put("test/x.test.mjs", T("x")); put("tests/test_a.py", "def test_a(): pass\n");
  put("bin/package.json", "{}"); put("bin/python3", `#!${process.execPath}\nconst fs = require("fs"); fs.writeFileSync(process.argv.find((x) => x.startsWith("--junitxml=")).slice(11), '<testcase name="t" file="tests/test_a.py" />'); process.exit(fs.existsSync("shared.lock") ? 1 : 0);\n`); fs.chmodSync(path.join(dir, "bin/python3"), 0o755);
  const was = process.env.PATH; process.env.PATH = `${path.join(dir, "bin")}:${was}`; try { const r = await go(); assert.equal(r.code, 0, r.out); assert.match(r.out, /✅ 파이썬 테스트 1개 파일 통과/); } finally { process.env.PATH = was; }
}));

test("2.258.1 [없음·경로] 파이썬도 파일마다 판정한다: 테스트가 없는 파일이 섞이면 실패, 통째로 건너뛴 파일은 이름을 알리고, 기록을 못 읽으면 확인했다고 하지 않는다", repo(async ({ dir, put, go, base }) => {
  put("package.json", JSON.stringify({ scripts: { test: "python3 -m pytest -q tests" } })); base();
  put("tests/test_a.py", "def test_a(): pass\n"); put("tests/test_b.py", "x = 1\n");
  // pytest 흉내: 준 파일마다 XML 환경 값에 적은 줄을 기록으로 남긴다(진짜 pytest 9의 모양)
  put("bin/python3", `#!${process.execPath}\nconst fs = require("fs"), to = process.argv.find((x) => x.startsWith("--junitxml="))?.slice(11); if (process.env.FAKE_XML !== "none") fs.writeFileSync(to, process.env.FAKE_XML); console.log("1 passed"); process.exit(Number(process.env.FAKE_CODE ?? 0));\n`); fs.chmodSync(path.join(dir, "bin/python3"), 0o755);
  const ok = (f, base_ = "") => `<testcase classname="x" name="t" file="${base_}${f}" line="0" time="0.0" />`, skip = (f) => `<testcase classname="" name="t" file="${f}" time="0.0"><skipped message="collection skipped">(&apos;x&apos;, 2)</skipped></testcase>`, was = process.env.PATH;
  process.env.PATH = `${path.join(dir, "bin")}:${was}`;
  try {
    const at = async (xml, args = ["tests/test_a.py", "tests/test_b.py"]) => { process.env.FAKE_XML = xml; return go(args); };
    let r = await at(ok("tests/test_a.py")); assert.equal(r.code, 1, r.out); assert.match(r.out, /하나도 돌지 않았습니다[^\n]*: tests\/test_b\.py/); assert.doesNotMatch(r.out, /✅/);
    r = await at(ok("tests/test_a.py") + skip("tests/test_b.py")); assert.equal(r.code, 0, r.out); assert.match(r.out, /✅[^\n]*\n⚠️ 모두 건너뛴 파일\(확인한 것 아님\): tests\/test_b\.py/);
    r = await at(skip("tests/test_a.py") + skip("tests/test_b.py")); assert.equal(r.code, 0); assert.match(r.out, /모두 건너뜀, 확인한 것 아님/); assert.doesNotMatch(r.out, /✅/);
    // 고른 테스트가 0개(끝값 5): 설정이 모두 뺀 것이면 이름을 알리고, 정말 없으면 실패
    put("tests/test_only.py", "def test_s(): pass\n"); process.env.FAKE_CODE = "5"; r = await at("", ["tests/test_only.py"]); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /✅/); assert.match(r.out, /고르기에서 뺀 파일\(확인한 것 아님\): tests\/test_only\.py/);
    r = await at("", ["tests/test_b.py"]); assert.equal(r.code, 1); assert.match(r.out, /하나도 돌지 않았습니다/); r = await at("none", ["tests/test_only.py"]); assert.equal(r.code, 1); delete process.env.FAKE_CODE;
    // 이름은 정확히 같은 파일의 것만(기준 폴더는 저장소 맨 위로 고정). 테스트가 있는데 기록에 없으면 conftest 등이 고르기에서 뺀 것
    put("api/tests/test_a.py", "x = 1\n"); r = await at(ok("tests/test_a.py"), ["tests/test_a.py", "api/tests/test_a.py"]); assert.equal(r.code, 1, "다른 폴더의 같은 이름"); assert.match(r.out, /하나도 돌지 않았습니다[^\n]*: api\/tests\/test_a\.py$/m);
    put("tests/test_slow.py", "import pytest\n@pytest.mark.slow\ndef test_s(): pass\n"); put("tests/test_cls.py", "class TestX:\n    def test_m(self): pass\n"); r = await at(ok("tests/test_a.py"), ["tests/test_a.py", "tests/test_slow.py", "tests/test_cls.py"]); assert.equal(r.code, 0, r.out); assert.match(r.out, /✅[^\n]*\n⚠️ 저장소 설정이 고르기에서 뺀 파일\(확인한 것 아님\): tests\/test_slow\.py, tests\/test_cls\.py/);
    r = await at(ok("tests/test_a.py"), ["tests/test_a.py::test_a"]); assert.equal(r.code, 0); r = await at("none"); assert.equal(r.code, 0); assert.match(r.out, /⚠️[^\n]*읽지 못함, 확인한 것 아님/); assert.doesNotMatch(r.out, /✅/);
    process.env.FAKE_CODE = "1"; r = await at(ok("tests/test_a.py") + ok("tests/test_b.py")); assert.equal(r.code, 1); assert.match(r.out, /❌ 파이썬/);
  } finally { process.env.PATH = was; delete process.env.FAKE_XML; delete process.env.FAKE_CODE; }
}));
