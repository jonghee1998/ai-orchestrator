import "./lib/test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값을 지우고 시작
// 2.81.0: every *.test.mjs under scripts/ must actually run — in `npm test` or in its own CI step.
// (A new test file that nobody lists passes CI without ever running; caught while adding final-sync.test.)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(dir, e.name))) : e.name.endsWith(".test.mjs") ? [path.join(dir, e.name)] : []);
}

// 2.196.0: 목록을 손으로 적지 않고 find로 찾는다 — 새 테스트 파일을 더하는 PR 둘이 package.json 같은 줄에서 부딪혔다(최근 60쌍 중 9쌍).
test("all scripts/**/*.test.mjs are run by npm test (find), a ci.yml step, or (scripts/orch) old-engine.yml, and the list is not hand-written", () => {
  const npmTest = JSON.parse(fs.readFileSync("package.json", "utf8")).scripts.test;
  const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");
  const m = /\$\(find scripts -name "\*\.test\.mjs"((?: ! -(?:name|path) \S+)*) \| sort\)/.exec(npmTest);
  assert.ok(m, "npm test가 find scripts로 테스트를 찾아야 함(파일 이름을 하나씩 적지 않음)");
  const skipped = [...m[1].matchAll(/! -name (\S+)/g)].map((x) => x[1]);
  assert.doesNotMatch(npmTest.replace(m[0], ""), /\.test\.mjs/, "손으로 적은 테스트 파일");
  const missing = walk("scripts").map((f) => f.split(path.sep).join("/")).filter((f) => skipped.includes(path.basename(f)) && !ci.includes(f));
  assert.deepEqual(missing, [], "npm test에서 뺀 파일은 ci.yml의 따로 도는 단계에 있어야 함");
});

// 2.92.2: node 22의 --test-timeout은 테스트 하나뿐 아니라 파일 하나 전체에도 걸린다. 30초면 느린 파일(admission 등 ~20초)이
// 바쁜 CI에서 통째로 취소돼 필수 test 검사가 가끔 실패했다.
// 2.263.0: 가장 큰 flow.test가 95~120초까지 자라 같은 일이 다시 났다(PR #1021에서 두 번) → 240초. 그 아래로 내리면 실패.
test("npm test --test-timeout is at least 240000 ms (a whole slow test file must fit)", () => {
  const npmTest = JSON.parse(fs.readFileSync("package.json", "utf8")).scripts.test;
  const m = npmTest.match(/--test-timeout[= ](\d+)/);
  assert.ok(m, "npm test에 --test-timeout이 있어야 함");
  assert.ok(Number(m[1]) >= 240000, `--test-timeout=${m[1]}`);
});

// 2.186.0 [구조] Claude 대체 검수(#876)가 'flow.test 전체 실행이 검수 환경의 엔진 고정 값이 섞여 실패'해 새 시험만 따로 돌렸다.
// 엔진 러너는 ORCH_ENGINE_SHA·ORCH_* 스위치를 GITHUB_ENV에 넣고, 검수·구현 AI는 `node --test 파일`로 바로 돌리곤 해서
// npm test의 `--import test-env.mjs`(ORCH_* 지우기)를 거치지 않았다. ORCH_ 값을 쓰는 시험 파일은 스스로 test-env를 불러야 한다.
test("2.186.0 [구조] ORCH_ 값을 쓰는 시험 파일은 맨 앞에서 test-env.mjs를 불러, node --test로 따로 돌려도 바깥 ORCH_* 값에 흔들리지 않음", () => {
  const need = walk("scripts").filter((f) => /process\.env\.ORCH_|ORCH_[A-Z_]*:/.test(fs.readFileSync(f, "utf8")));
  assert.ok(need.length >= 20, `대상 파일 수 ${need.length}`);
  const missing = need.filter((f) => !/^(?:#![^\n]*\n)?import "(?:\.\/|\.\.\/)(?:(?:orch|lib)\/)?test-env\.mjs";/.test(fs.readFileSync(f, "utf8"))).map((f) => f.split(path.sep).join("/"));
  assert.deepEqual(missing, [], "맨 앞 줄에 import \"./test-env.mjs\"(위치에 맞는 상대 경로)");
});

test("2.186.0 [구조] 바깥에 ORCH_ENGINE_SHA·스위치가 있어도 flow.test를 --import 없이 돌리면 통과(엔진 러너에서 검수 AI가 돌리는 모양)", async () => {
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync(process.execPath, ["--test", "--test-name-pattern=2.184.0", "scripts/orch/flow.test.mjs"], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ORCH_ENGINE_SHA: "29aea12dc21349e04de3e2003a737f6d134d5fc6", ORCH_CODEX: "on", ORCH_OPUS: "on", ORCH_PAUSED: "off", ORCH_AUTO: "on" }, maxBuffer: 64 * 1024 * 1024,
  });
  assert.match(out, /^# fail 0$/m);
});
