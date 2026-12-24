import "./test-env.mjs";
// 2.252.0 이어진 테스트만: 고르는 순서·상한, 실패만 보이는 출력, 저장소마다 쓰는 깃발, CI에 전체를 맡겨도 되는지 판단.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pickTests, nodeFlags, clip, failuresOnly, main, MAX_FILES, MAX_BYTES } from "./related-tests.mjs";
import { runsFullTestsOnPr, fullTestsInCi, relatedOn, RELATED_CMD } from "./ci-shape.mjs";
import * as C from "./core.mjs";
import { summarizeTools } from "./tools.mjs";

test("2.252.0 [순서·경계] 고르기: 바꾼 테스트 → 이름이 같은 테스트 → 읽는 테스트, 상한과 큰 파일은 CI에 맡기고 바꾼 테스트는 언제나 돈다", () => {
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

test("2.252.0 [없음·빈 값] 바뀐 것이 없거나 이어진 테스트가 없으면 빈 목록, 못 읽는 파일이 있어도 멈추지 않는다", () => {
  assert.deepEqual(pickTests([], ["a.test.mjs"], () => ""), { run: [], left: [] });
  assert.deepEqual(pickTests(["docs/x.md"], ["docs/x.md", "a.test.mjs"], () => { throw new Error("x"); }), { run: [], left: [] });
});

test("2.252.0 [경로] 확장자 없는 TS import(같은 폴더·위 폴더·@/ 별칭·폴더의 index)도 찾고, 상한을 넘은 것은 남은 목록에 알린다", () => {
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

test("2.252.0 [경로] 파이썬 테스트 폴더의 도우미만 바꾸면 도우미는 돌리지 않고 그것을 쓰는 테스트를 고른다", () => {
  const text = { "tests/helpers.py": "x=1", "tests/conftest.py": "", "tests/test_a.py": "from tests.helpers import x\n", "tests/test_b.py": "import os\n", "tests/__init__.py": "" };
  const files = Object.keys(text), read = (f) => text[f];
  assert.deepEqual(pickTests(["tests/helpers.py"], files, read).run, ["tests/test_a.py"]);
  assert.deepEqual(pickTests(["tests/helpers.py", "tests/test_b.py"], files, read).run, ["tests/test_b.py", "tests/test_a.py"]);
  assert.ok(!pickTests(["tests/conftest.py", "tests/__init__.py"], files, read).run.some((f) => /conftest|__init__/.test(f)));
});

test("2.252.0 [경로·없음] 파이썬 모듈을 이름으로 가져다 쓰는 테스트를 찾고(점 이름·괄호로 여러 줄·patch 글자·상대), 표준 모듈과 섞지 않는다", () => {
  const text = { "quant/ingest/http.py": "", "quant/ingest/__init__.py": "", "src/pkg/core.py": "", "tests/test_a.py": "from quant.ingest.http import get\n", "tests/test_b.py": "import os, quant.ingest.http as h\n", "tests/test_c.py": "from quant.ingest import (\n    store,  # 저장\n    http,\n)\n",
    "tests/test_d.py": "@patch('quant.ingest.http.get')\ndef test(): pass\n", "tests/test_e.py": "import http\nfrom http import client\n# quant.ingest.http\n", "tests/test_f.py": "    from quant.ingest import store\n", "tests/test_g.py": "from pkg.core import x\n", "tests/test_h.py": "from .helpers import y\n", "tests/helpers.py": "" };
  const files = Object.keys(text), pick = (f) => pickTests([f], files, (x) => text[x]).run.sort();
  assert.deepEqual(pick("quant/ingest/http.py"), ["a", "b", "c", "d"].map((x) => `tests/test_${x}.py`));
  assert.deepEqual(pick("quant/ingest/__init__.py"), ["a", "b", "c", "d", "f"].map((x) => `tests/test_${x}.py`), "꾸러미 파일은 그 안을 쓰는 테스트 모두");
  assert.deepEqual(pick("src/pkg/core.py"), ["tests/test_g.py"], "src를 경로에 넣는 저장소");
  assert.deepEqual(pick("tests/helpers.py"), ["tests/test_h.py"]);
});

test("2.252.0 [경로] 테스트 폴더의 JS·TS 도우미만 바꾸면 도우미는 돌리지 않고 그것을 쓰는 테스트를 고른다", () => {
  const text = { "tests/helpers.mjs": "", "src/__tests__/util.ts": "", "test/fixtures.js": "", "tests/a.test.mjs": 'import { add } from "./helpers.mjs";', "src/__tests__/b.test.ts": 'import { u } from "./util";', "test/c.spec.js": 'read("test/fixtures.js")', "tests/d.test.mjs": "" };
  const files = Object.keys(text), pick = (f) => pickTests([f], files, (x) => text[x]);
  assert.deepEqual(pick("tests/helpers.mjs"), { run: ["tests/a.test.mjs"], left: [] });
  assert.deepEqual(pick("src/__tests__/util.ts"), { run: ["src/__tests__/b.test.ts"], left: [] });
  assert.deepEqual(pick("test/fixtures.js"), { run: ["test/c.spec.js"], left: [] });
});

test("2.252.0 [경로] nodeFlags: 저장소 test 명령의 타입 벗기기·준비 파일 깃발을 그대로, 없으면 빈 목록", () => {
  assert.deepEqual(nodeFlags({ test: "npm run test:node && python3 -m pytest", "test:node": "node --experimental-strip-types --test tests/*.test.mjs" }), ["--experimental-strip-types"]);
  assert.deepEqual(nodeFlags({ test: 'tsc && node --test --test-timeout=120000 --import ./a.mjs $(find . -name "*.test.js")' }), ["--test-timeout=120000", "--import", "./a.mjs"]);
  for (const s of [undefined, {}, { test: "vitest" }]) assert.deepEqual(nodeFlags(s), []);
});

test("2.252.0 [잘림] 출력: 실패만 남기고 점 줄·node 안쪽 자취를 빼며, 길면 앞과 끝을 남긴다", () => {
  const out = failuresOnly("..X.\n\nFailed tests:\n\n✖ bad\n  AssertionError\n      at x (file:///a.mjs:1:2)\n      at Test.run (node:internal/test:1:1)\n");
  assert.match(out, /✖ bad[\s\S]*a\.mjs:1:2/); assert.ok(!/node:internal|\.\.X/.test(out));
  const c = clip(`앞${"가".repeat(9000)}끝`, 1000);
  assert.ok(c.length < 1100 && c.startsWith("앞") && c.endsWith("끝") && /가운데 \d+자 줄임/.test(c));
  assert.equal(clip("짧음"), "짧음");
});

test("2.252.0 [실패·되풀이] 실제로 돌리기: 이어진 것만 돌고 실패가 있으면 1·실패 글만, 고치면 0, 시작 커밋이 없으면 main과 비교", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "related-"));
  try {
    const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" });
    const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
    put("package.json", JSON.stringify({ type: "module", scripts: { test: "node --test" } }));
    put("src/adder.mjs", "export const add = (a, b) => a + b;\n");
    put("test/adder.test.mjs", 'import t from "node:test"; import a from "node:assert"; import { add } from "../src/adder.mjs"; t("더하기", () => a.equal(add(1, 2), 3));\n');
    put("test/far.test.mjs", 'import t from "node:test"; t("상관없는 실패", () => { throw new Error("돌면 안 됨"); });\n');
    git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "a"); git("update-ref", "refs/remotes/origin/main", "HEAD");
    const go = async (...a) => { const out = []; const code = await main(a, dir, (s) => out.push(s)); return { code, out: out.join("\n") }; };
    assert.deepEqual(await go(), { code: 0, out: "이어진 테스트가 없습니다." });
    for (const f of ["src/lonely.mjs", "tests/alone.mjs"]) { put(f, "1"); assert.match((await go()).out, new RegExp(`⚠️ 바꾼 코드\\(${f}\\)와 이어진 테스트를 찾지 못했습니다`)); fs.rmSync(path.join(dir, f)); }
    put("src/adder.mjs", "export const add = (a, b) => a - b;\n");
    const bad = await go();
    assert.equal(bad.code, 1); assert.match(bad.out, /❌ node 테스트 1개 파일 실패[\s\S]*더하기/); assert.ok(!bad.out.includes("돌면 안 됨"));
    put("src/adder.mjs", "export const add = (a, b) => b + a;\n");
    for (let i = 0; i < 2; i++) { const ok = await go(); assert.equal(ok.code, 0, ok.out); assert.match(ok.out, /✅ node 테스트 1개 파일 통과\n돌린 것: test\/adder\.test\.mjs$/); }
    assert.equal((await go("test/far.test.mjs")).code, 1, "이름을 주면 그 파일만");
    // 돌리지 않은 것을 돌렸다고 하지 않는다(.spec.ts는 빌드하지 않아 못 돎)
    put("e2e/adder.spec.ts", 'import { add } from "../src/adder.mjs";\n');
    const spec = await go();
    assert.match(spec.out, /돌린 것: test\/adder\.test\.mjs\n여기서 안 돌린 테스트 1개\(CI가 돌림\): e2e\/adder\.spec\.ts$/); assert.equal(spec.code, 0);
    const only = await go("e2e/adder.spec.ts");
    assert.equal(only.code, 1); assert.match(only.out, /돌릴 수 있는 테스트가 없습니다[\s\S]*돌린 것: 없음[\s\S]*e2e\/adder\.spec\.ts/);
    fs.rmSync(path.join(dir, "e2e"), { recursive: true });
    // 불러오다 난 오류는 원인까지 보여 준다
    put("test/adder.test.mjs", 'import { gone } from "../src/adder.mjs";\n'); assert.match((await go()).out, /does not provide an export named 'gone'/);
    put("test/adder.test.mjs", 'import "../src/adder.mjs"; throw new Error("맨 위 원인");\n'); assert.match((await go()).out, /맨 위 원인/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const CI = (o = {}) => `name: ci\non:\n  ${o.on ?? "pull_request:"}\n${o.paths ? "    paths: [src/**]\n" : ""}jobs:\n  test:\n    runs-on: x\n${o.jobIf ? "    if: github.actor == 'x'\n" : ""}    steps:\n      - uses: actions/checkout@v4\n        if: always()\n      ${o.step ?? "- run: npm test"}\n  other:\n    if: false\n    steps:\n      - run: echo\n`;
test("2.252.0 [경로·없음] CI가 PR마다 전체를 도는지: 조건 없는 npm test만, 경로 거르기·잡/단계 조건·push만·주석이면 아님", () => {
  for (const ok of [CI(), CI({ step: "- name: t\n        run: npm run test" }), CI().replace("on:\n  pull_request:", "on: [push, pull_request]")]) assert.equal(runsFullTestsOnPr(ok), true, ok);
  for (const no of [CI({ on: "push:" }), CI({ on: "pull_request_target:" }), CI({ paths: true }), CI({ jobIf: true }), CI({ step: "- if: false\n        run: npm test" }), CI({ step: "- run: npm test\n        continue-on-error: true" }),
    ...["branches: [release]", "branches-ignore: [\"orch/**\"]", "branches:\n      - main"].map((b) => CI().replace("  pull_request:", `  pull_request:\n    ${b}`)),
    CI({ step: "- if: false\n        with:\n          list:\n            - 1\n        run: npm test" }),
    CI({ step: "# - run: npm test" }), CI({ step: "- run: npm run test:data" }), CI({ step: "- run: npm ci && npm test" }), "", null]) assert.equal(runsFullTestsOnPr(no), false, String(no));
});

test("2.252.0 [설정] 스위치: 없으면 켬, off면 CI가 전체를 나눠 도는 저장소만 예전처럼, 못 읽는 폴더는 null", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "related-ci-"));
  try {
    assert.equal(fullTestsInCi(dir, {}), null);
    fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".github/workflows/ci.yml"), CI());
    assert.equal(fullTestsInCi(dir, {}), "ci.yml");
    assert.equal(fullTestsInCi(dir, { ORCH_RELATED_TESTS: "off" }), null);
    for (const [scripts, want] of [[{ test: "npm run test:unit", "test:unit": "vitest run" }, null], [{ test: "npm run a", a: "npm run test" }, "ci.yml"], [{ test: "npm run lint && node --test", lint: "eslint ." }, "ci.yml"]]) {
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

test("2.252.0 [경로] 지시: 도구의 실제 경로가 들어가고 전체 테스트를 시키는 말이 없으며, 도구 실행을 검증으로 센다", () => {
  const { plan } = C.parsePlan("```json\n" + JSON.stringify({ goal: "g", steps: [{ id: 1, title: "t", task: "x", done_when: ["d"] }] }) + "\n```");
  const out = C.testsRule(C.implementPrompt(plan, 1), { fullInCi: true });
  assert.ok(out.includes(`\`${RELATED_CMD}\``) && fs.existsSync(/"(.+)"/.exec(RELATED_CMD)[1]), "지시에 적힌 도구가 실제로 있음");
  assert.ok(!out.includes("끝내기 전에 전체(`npm test`)를 **한 번"));
  const r = summarizeTools([{ type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Bash", input: { command: 'node "/tmp/r/orch/related-tests.mjs"' } }] } }]);
  assert.ok(JSON.stringify(r).includes("이어진 테스트"));
});
