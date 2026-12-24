import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.107.0 경우 먼저(case-check) 재발 방지 테스트.
// 12-18 1차 검수 실패 3건(허브 #668·#670·#686)은 모두 "경우의 수를 안 따짐"이었다.
// 그 세 건의 경우 표를 그대로 넣어, 빠진 묶음은 검수 전에 잡히고 채운 표는 통과하는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as CC from "./case-check.mjs";

const ALL = CC.GROUP_LABELS;
const naRow = (g) => `| [${g}] 이 기능에 없음 | 해당 없음 — 이 변경은 그 입력을 받지 않음 | 해당 없음 — 이유 위 |`;
const table = (rows, skip = []) => [
  "| 경우 | 기대 동작 | 지키는 테스트 |", "|---|---|---|",
  ...rows,
  ...ALL.filter((g) => !skip.includes(g) && !rows.some((r) => r.startsWith(`| [${g}]`))).map(naRow),
].join("\n");
const check = (md, addedTests, extra = {}) => CC.checkCases({ rows: CC.parseCases(md), changed: ["src/app/build.ts", "src/app/build.test.ts"], addedTests, ...extra });

test("#686 재현: 마지막 응답 null([빈 값])을 안 따진 표는 검수 전에 잡힌다", () => {
  const md = table(["| [순서] 새 빌드가 오면 값을 바꾼다 | seen = 새 값 | `새 빌드 응답이면 seen을 바꾼다` |"], ["빈 값"]);
  const r = check(md, 'test("새 빌드 응답이면 seen을 바꾼다", ...)');
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("[빈 값]")), r.problems.join("\n"));
});
test("#686 재현: [빈 값] 줄과 그 테스트가 있으면 통과", () => {
  const md = table([
    "| [순서] 새 빌드가 오면 값을 바꾼다 | seen = 새 값 | `새 빌드 응답이면 seen을 바꾼다` |",
    "| [빈 값] 마지막 응답이 null | 옛 빌드 값을 남기지 않고 비운다 | `마지막 응답이 null이면 seen을 비운다` |",
  ]);
  const r = check(md, 'test("새 빌드 응답이면 seen을 바꾼다")\ntest("마지막 응답이 null이면 seen을 비운다")');
  assert.equal(r.ok, true, r.problems.join("\n"));
  assert.equal(r.covered, 2);
});
test("#670 재현: 순서 B→A([순서])를 안 따진 표는 잡히고, 적었는데 테스트가 없으면 또 잡힌다", () => {
  const noOrder = table(["| [겹침] POST가 자기 쓰기를 기다림 | 끝난 뒤 응답 | `POST는 자기 쓰기를 기다린다` |"], ["순서"]);
  assert.ok(check(noOrder, 'it("POST는 자기 쓰기를 기다린다")').problems.some((p) => p.includes("[순서]")));
  const withOrder = table([
    "| [겹침] POST가 자기 쓰기를 기다림 | 끝난 뒤 응답 | `POST는 자기 쓰기를 기다린다` |",
    "| [순서] 줄 선 GET 쓰기(B) 다음 POST(A) | A가 B보다 먼저 보이지 않음 | `GET 쓰기가 먼저 줄 서 있으면 POST는 그것까지 기다린다` |",
  ]);
  const r = check(withOrder, 'it("POST는 자기 쓰기를 기다린다")');   // 순서 테스트는 안 씀
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("테스트가 이번 변경에 없는 경우 1개")), r.problems.join("\n"));
});
test("#668 재현: 연속 취소([겹침]·[되풀이])를 안 따진 표는 잡힌다", () => {
  const md = table(["| [실패] 저장 실패 | 이전 상태로 되돌림 | `저장 실패면 되돌린다` |"], ["겹침", "되풀이"]);
  const r = check(md, 'test("저장 실패면 되돌린다")');
  assert.equal(r.ok, false);
  assert.ok(r.problems[0].includes("[겹침]") && r.problems[0].includes("[되풀이]"), r.problems[0]);
});
test("표가 없거나, 진짜 경우가 0개거나, 해당 없음에 이유가 없으면 실패", () => {
  assert.ok(check("", "", { present: false }).problems[0].includes("없음"));
  const allNa = table([]);
  assert.ok(check(allNa, "").problems.some((p) => p.includes("진짜 경우가 0개")));
  const noWhy = table(["| [빈 값] 빈 입력 | 빈 배열 | `빈 입력이면 빈 배열` |", "| [겹침] 동시 | 해당 없음 | 해당 없음 |"]);
  assert.ok(check(noWhy, 'test("빈 입력이면 빈 배열")').problems.some((p) => p.includes("이유가 없는 줄 1개")));
});
test("테스트 칸에 파일 이름만 적으면 이름으로 치지 않는다", () => {
  const md = table(["| [빈 값] 빈 입력 | 빈 배열 | `build.test.ts` |"]);
  assert.equal(check(md, "build.test.ts 전체").ok, false);
});
test("문서·테스트만 바꾼 변경은 경우 표가 필요 없다", () => {
  const r = CC.checkCases({ rows: [], changed: ["docs/a.md", "src/lib/patchnotes.ts", "tests/x.test.ts"], addedTests: "", present: false });
  assert.equal(r.needed, false);
  assert.equal(CC.summaryNote(r, []), "");
});
test("수정 회차는 아홉 묶음을 다 요구하지 않고, 지적 경우 한 줄+테스트면 된다", () => {
  const md = "| 경우 | 기대 동작 | 지키는 테스트 |\n|---|---|---|\n| [빈 값] 마지막 응답 null | 비움 | `null이면 비운다` |";
  assert.equal(check(md, 'test("null이면 비운다")', { mode: "fix" }).ok, true);
  assert.equal(check(md, 'test("null이면 비운다")').ok, false);   // 구현 회차면 묶음 부족
});
test("실행 기록: 경우 표를 코드보다 나중에 쓰면 경고만(실패 아님)", () => {
  const tu = (name, file_path) => ({ type: "assistant", message: { content: [{ type: "tool_use", name, input: { file_path } }] } });
  const late = CC.writeOrder([tu("Edit", "/w/repo/src/app/build.ts"), tu("Write", "/w/repo/.orch/CASES.md")]);
  assert.deepEqual(late, { cases: 2, code: 1 });
  const md = table(["| [빈 값] 빈 입력 | 빈 배열 | `빈 입력이면 빈 배열` |"]);
  const r = check(md, 'test("빈 입력이면 빈 배열")', { order: late });
  assert.equal(r.ok, true);
  assert.ok(r.warnings[0].includes("나중"));
  assert.deepEqual(CC.writeOrder([tu("Write", "/w/repo/.orch/CASES.md"), tu("Edit", "/w/repo/src/app/build.ts")]), { cases: 1, code: 2 });
});
test("SUMMARY 글과 다시 채우기 지시에 빠진 것이 그대로 들어간다", () => {
  const md = table(["| [빈 값] 빈 입력 | 빈 배열 | `빈 입력이면 빈 배열` |"], ["순서"]);
  const rows = CC.parseCases(md);
  const r = CC.checkCases({ rows, changed: ["src/a.ts"], addedTests: "" });
  const note = CC.summaryNote(r, rows);
  assert.ok(note.startsWith("### 경우 표 검사 (엔진 자동, 2.107.0): ⚠️"));
  assert.ok(note.includes("[순서]") && note.includes("| [빈 값] 빈 입력 |"));
  const p = CC.retryPrompt(r, { mode: "implement" });
  assert.ok(p.includes("[순서]") && p.includes(".orch/CASES.md") && p.includes("src/a.ts"));
});
test("실행 기록 둘 이어 붙이기: 첫 실행 뒤에 두 번째, 이미 담겨 있으면 그대로", () => {
  assert.deepEqual(CC.joinTranscripts([1, 2], [3]), [1, 2, 3]);
  assert.deepEqual(CC.joinTranscripts([1, 2], [1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(CC.joinTranscripts([1], []), [1]);
  assert.deepEqual(CC.joinTranscripts(null, [4]), [4]);
});

// CLI: 실제 git 저장소에서 check → GITHUB_OUTPUT retry 값.
const here = path.dirname(fileURLToPath(import.meta.url));
function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cc-"));
  const g = (...a) => execFileSync("git", a, { cwd: d, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  fs.mkdirSync(path.join(d, "src"), { recursive: true });
  fs.writeFileSync(path.join(d, "src/a.ts"), "export const a = 1;\n");
  g("add", "."); g("commit", "-qm", "init");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: d, encoding: "utf8" }).trim();
  return { d, sha };
}
const run = (d, sha, mode = "implement") => {
  const out = path.join(d, ".gh-out");
  fs.writeFileSync(out, "");
  execFileSync("node", [path.join(here, "case-check.mjs"), "check"], { cwd: d, env: { ...process.env, START_SHA: sha, MODE: mode, GITHUB_OUTPUT: out, RUNNER_TEMP: d }, stdio: "ignore" });
  return fs.readFileSync(out, "utf8");
};
test("CLI: 코드만 바꾸고 표가 없으면 retry=true, 표+새 테스트 파일이 있으면 retry=false", () => {
  const { d, sha } = repo();
  fs.writeFileSync(path.join(d, "src/a.ts"), "export const a = (x) => x ?? 0;\n");
  assert.match(run(d, sha), /retry<<\S+\ntrue\n/);
  fs.mkdirSync(path.join(d, ".orch"));
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(["| [빈 값] x가 없음 | 0 | `x가 없으면 0` |"]));
  fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("x가 없으면 0", () => {});\n');   // 추적 안 한 새 파일
  assert.match(run(d, sha), /retry<<\S+\nfalse\n/);
});
test("2.227.0 CLI: 파이썬 테스트를 나눠 돌리는 저장소면 이어 가기 지시 세 갈래(경우 표·검증만·경우 표만)가 모두 -n auto, 아니면 그대로", () => {
  const prompt = (out) => /prompt<<(\S+)\n([\s\S]*?)\n\1/.exec(out)[2];
  for (const [split, shard] of [[true, true], [true, false], [false, true]]) {
    const { d, sha } = repo();
    fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ scripts: { test: `python3 -m pytest -q ${split ? "-n auto " : ""}tests` } }));
    fs.mkdirSync(path.join(d, ".github/workflows"), { recursive: true });
    fs.writeFileSync(path.join(d, ".github/workflows/ci.yml"), `jobs:\n  t:\n${shard ? "    strategy:\n      matrix:\n        shard: [1, 2]\n" : ""}    steps:\n      - run: npm test\n`);
    fs.writeFileSync(path.join(d, "src/a.ts"), "export const a = (x) => x ?? 0;\n");
    fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([{ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } }]));   // 검증을 한 번도 안 돌림
    const cases = prompt(run(d, sha));
    fs.mkdirSync(path.join(d, ".orch"));
    fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(["| [빈 값] x가 없음 | 0 | `x가 없으면 0` |"]));
    fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("x가 없으면 0", () => {});\n');
    const verify = prompt(run(d, sha));
    assert.notEqual(cases, verify, "두 갈래가 다름");
    // 검증은 돌렸고 경우 표만 모자람: 예는 없지만 테스트를 돌리라고 시키므로 규칙이 한 번 붙는다
    fs.rmSync(path.join(d, ".orch"), { recursive: true });
    fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([{ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "python3 -m pytest -q tests/test_a.py" } }] } }]));
    const fill = prompt(run(d, sha));
    assert.ok(fill.includes(CC.FILL_TESTS) && !fill.includes(CC.VERIFY_MISSING));
    assert.equal(fill.split("파이썬 테스트 나눠 돌리기").length - 1, split ? 1 : 0);
    for (const p of [cases, verify]) {
      assert.equal(/pytest -q -n auto/.test(p), split, p.slice(0, 200));
      assert.equal(/pytest -q(?: tests\/|`)/.test(p), !split);
      assert.equal(p.split("파이썬 테스트 나눠 돌리기").length - 1, split ? 1 : 0);
    }
  }
});
test("CLI: 문서만 바꾸면 retry=false", () => {
  const { d, sha } = repo();
  fs.writeFileSync(path.join(d, "README.md"), "x\n");
  assert.match(run(d, sha), /retry<<\S+\nfalse\n/);
});

test("#696 Codex P2: SUMMARY가 6000자에 가까워도 경우 표 검사·stat 꼬리 글은 통째로 남는다", () => {
  const ai = "가".repeat(6000);
  const note = "### 경우 표 검사 (엔진 자동, 2.107.0): ⚠️ 모자람 — 경우 표 파일 없음";
  const stat = "### 바뀐 파일\n a.mjs | 3 ++-";
  const out = CC.fitSummary(ai, [note, stat]);
  assert.ok(out.length <= 6000);
  assert.ok(out.endsWith(`${note}\n\n${stat}`));
  assert.equal(CC.fitSummary("", [note]), note);
  assert.equal(CC.fitSummary("짧음", []), "짧음");
});

test("2.207.0 [잘림] fitSummary: 긴 요약 끝의 면제 줄이 잘리지 않고 커밋 글에 남음", () => {
  const w = ["Docs-Impact: none - 주석만 바꿈", "Arch-Impact: none - 문구", "Docs-Skip: docs/A.md - 내용 그대로"];
  const long = `${"가".repeat(6500)}\n\n${w.join("\n")}\n`;
  for (const tails of [[], ["### 경우 표 검사"]]) {
    const out = CC.fitSummary(long, tails); assert.ok(out.length <= 6000); for (const l of w) assert.ok(out.split("\n").includes(l), l);
  }
  const short = `짧음\n\n${w[0]}`; assert.equal(CC.fitSummary(short, []), short, "안 잘리면 그대로");
  assert.equal(CC.fitSummary(short, ["꼬리"]).match(/Docs-Impact/g).length, 1);
  assert.doesNotMatch(CC.fitSummary(`보기:\n    Docs-Impact: none - 예시\n${"가".repeat(6500)}`, ["꼬리"]), /^Docs-Impact/m, "들여 쓴 보기는 면제가 아님");
  const many = Array.from({ length: 12 }, (_, i) => `Docs-Skip: docs/${i}.md - ${"이유".repeat(60)}`), tail = `${"표".repeat(3500)}끝`, out2 = CC.fitSummary(`${"가".repeat(6500)}\n${many.join("\n")}`, [tail]);
  assert.ok(out2.length <= 6000 && out2.endsWith(tail), "엔진 꼬리는 통째로"); assert.ok(many.filter((l) => out2.includes(l)).length >= 12);
  const edge = `${w[0]}\n${"나".repeat(7000)}`; assert.ok(CC.fitSummary(edge, ["꼬리"]).endsWith(`${w[0]}\n\n꼬리`));
  assert.doesNotMatch(CC.fitSummary(`${"가".repeat(6500)}\nDocs-Impact: none`, []), /Docs-Impact/, "이유가 없는 줄은 면제가 아님");
  const longW = `Docs-Impact: none - ${"긴".repeat(181)}`, shortW = "Arch-Impact: none - 구조 무관";   // 긴 줄이 안 들어가도 뒤의 짧은 줄은 들어감
  for (const n of [5850, 5900, 5950]) { const o = CC.fitSummary(`${"가".repeat(6500)}\n${longW}\n${shortW}`, ["꼬".repeat(n)]); assert.ok(o.length <= 6000 && o.endsWith("꼬".repeat(n))); assert.ok(o.split("\n").includes(shortW) && !o.includes(longW), String(n)); }
});

test("2.207.0 [경로] 변경 기록 실수를 구현 직후에 말함: 형식은 바로, 빠진 문서는 남은 스텝이 없을 때만", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "rec-")), g = (...a) => execFileSync("git", a, { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
  try {
    g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
    w(".gitignore", ".gh-out\norch-*.json\n"); w("docs/impact-map.json", JSON.stringify({ rules: [] })); w("docs/A.md", "1\n");
    g("add", "-A"); g("commit", "-qm", "init"); const sha = g("rev-parse", "HEAD"); g("update-ref", "refs/remotes/origin/main", sha);
    const later = (v) => w("orch-later-paths.json", JSON.stringify(v)), rec = (o) => w("docs/changes/9.9.9.json", JSON.stringify({ version: "9.9.9", date: "2026-12-23", engine: false, title: "제목", items: ["한 일이에요."], docs: ["docs/A.md"], ...o }));
    rec({}); later([]);
    const out = run(d, sha); assert.match(out, /retry<<\S+\ntrue/); assert.match(out, /9\.9\.9\.json: docs에 적은 문서가 이번 변경에 없음: docs\/A\.md/); assert.match(out, /빠진 문서 채우기/);
    later(["src/"]); assert.match(run(d, sha), /retry<<\S+\nfalse/, "남은 스텝이 고칠 수 있음");
    w("docs/A.md", "2\n"); later([]); assert.match(run(d, sha), /retry<<\S+\nfalse/);
    rec({ version: "9.9.8" }); later(["src/"]); assert.match(run(d, sha), /retry<<\S+\ntrue/, "번호가 파일 이름과 다르면 바로");
    later(null); assert.match(run(d, sha), /retry<<\S+\nfalse/, "남은 스텝을 모르면 예전처럼");
    // 앞 스텝이 쓴 기록의 빠진 문서는 마지막 스텝이 말하고, 고치는 법도 기록에 맞게(면제 줄은 소용없음)
    rec({}); g("checkout", "-q", "--", "docs/A.md"); g("add", "-A"); g("commit", "-qm", "앞 스텝"); const two = g("rev-parse", "HEAD"); w("docs/B.md", "1\n");
    later([]); const o2 = run(d, two); assert.match(o2, /retry<<\S+\ntrue/); assert.match(o2, /docs에 적은 문서가 이번 변경에 없음: docs\/A\.md/); assert.match(o2, /목록에서 뺀다\(면제 줄은 소용없음\)/);
    later(["src/"]); assert.match(run(d, two), /retry<<\S+\nfalse/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("2.207.0 [순서·경로] 구현 직후 검사는 마지막 반영 검사와 같은 답: 앞 스텝 기록의 번호 바꾸기는 통과, 앞 스텝이 고친 문서를 되돌리면 말함", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "net-")), g = (...a) => execFileSync("git", a, { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
  const rec = (v, docs) => w(`docs/changes/${v}.json`, JSON.stringify({ version: v, date: "2026-12-23", engine: false, title: "제목", items: ["한 일이에요."], docs }));
  try {
    g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
    w(".gitignore", ".gh-out\norch-*.json\n"); w("docs/impact-map.json", JSON.stringify({ rules: [{ when: ["src/**"], must: ["docs/B.md"], why: "코드 설명" }] })); w("docs/A.md", "1\n"); w("docs/B.md", "1\n"); w("src/a.txt", "1\n");
    g("add", "-A"); g("commit", "-qm", "init"); g("update-ref", "refs/remotes/origin/main", g("rev-parse", "HEAD"));
    rec("9.9.8", ["docs/A.md"]); w("docs/A.md", "2\n"); w("docs/B.md", "2\n"); w("src/a.txt", "2\n"); g("add", "-A"); g("commit", "-qm", "앞 스텝"); const two = g("rev-parse", "HEAD");
    const later = (v) => w("orch-later-paths.json", JSON.stringify(v));
    fs.rmSync(path.join(d, "docs/changes/9.9.8.json")); rec("9.9.9", ["docs/A.md"]);
    for (const l of [[], ["src/"]]) { later(l); assert.match(run(d, two), /retry<<\S+\nfalse/, "main에 없던 기록을 지운 것은 잘못이 아님"); }
    later([]); w("docs/A.md", "1\n");
    assert.match(run(d, two), /9\.9\.9\.json: docs에 적은 문서가 이번 변경에 없음: docs\/A\.md/, "되돌린 문서는 바뀐 것이 아님");
    w("docs/A.md", "2\n"); w("docs/B.md", "1\n"); w("src/a.txt", "3\n");
    assert.match(run(d, two), /docs\/B\.md/, "문서 규칙도 되돌린 문서를 고친 것으로 치지 않음");
    // 앞 스텝이 지운 파일을 이번 스텝이 똑같이 되살리면(아직 추적 안 함) 바뀐 것이 아님
    w("docs/B.md", "2\n"); fs.rmSync(path.join(d, "src/a.txt")); g("add", "-A"); g("commit", "-qm", "지움"); const three = g("rev-parse", "HEAD");
    w("src/a.txt", "1\n"); w("docs/B.md", "1\n"); assert.match(run(d, three), /retry<<\S+\nfalse/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  for (const f of ["2.208.json", "v2.208.0.json", "note.md"]) assert.match(CC.docsPrompt([`문서 맞춤: docs/changes/${f}: 파일 이름은 <x.y.z>.json이어야 함`]), /파일 이름을 <x\.y\.z>\.json으로 바꾸거나/, f);
  assert.doesNotMatch(CC.docsPrompt(["문서 맞춤: docs/changes/1.json 변경 → docs/A.md 꼭 같이 고쳐야 함(이유: 설명)"]), /변경 기록의 잘못/);
});

test("#696 Codex P2: 기대 칸 '없음'(결과 없음)은 진짜 경우, 테스트 칸 '해당 없음'만 해당 없음", () => {
  const rows = CC.parseCases("| 경우 | 기대 | 테스트 |\n|---|---|---|\n| [없음] 목록 비어 있음 | 없음 | `빈 목록이면 아무것도 안 돌려준다` |\n| [잘림] 긴 글 | 해당 없음 — 글 안 다룸 | 해당 없음 |");
  assert.equal(rows[0].na, false);
  assert.equal(rows[1].na, true);
  const r = CC.checkCases({ rows: rows.slice(0, 1), changed: ["src/a.mjs"], addedTests: "test(\"빈 목록이면 아무것도 안 돌려준다\")", mode: "fix" });
  assert.equal(r.ok, true, r.problems.join("; "));
  assert.equal(r.real, 1);
});

// 2.110.0 재발 방지: 시험장 #614(배지 함수)가 경우 표 검사 오판으로 1차 검수 FAIL.
// ① 첫 칸에 '[겹침] 해당 없음 — 이유'를 적은 줄을 '이유 없음'으로 잡음 ② 기존 테스트를 적은 경우를 '테스트 없음'으로 잡음
// ③ 다시 채우기가 바꾸지 않은 함수의 테스트까지 더해 '범위 밖'으로 또 지적받음.
test("2.110.0 #614: 첫 칸에 '[묶음] 해당 없음 — 이유'를 적으면 해당 없음이고 이유도 있는 것", () => {
  const md = table(["| [빈 값] label이 비면 | '' | `badge: 빈 label이면 빈 글자` |", "| [겹침] 해당 없음 — 문자열만 돌려주는 동기 함수라 겹칠 자원이 없음 | | |", "| [경로] 해당 없음 — 파일·경로를 다루지 않음 | - | - |"]);
  const rows = CC.parseCases(md);
  assert.equal(rows.find((r) => r.case.startsWith("[겹침]")).na, true);
  const r = check(md, 'test("badge: 빈 label이면 빈 글자")');
  assert.equal(r.problems.some((p) => p.includes("이유가 없는 줄")), false, r.problems.join(" / "));
  assert.equal(r.ok, true, r.problems.join(" / "));
  // 이유 없이 첫 칸에 해당 없음만 적으면 여전히 잡힌다
  const bare = table(["| [빈 값] label이 비면 | '' | `badge: 빈 label이면 빈 글자` |", "| [겹침] 해당 없음 | | |"]);
  assert.ok(check(bare, 'test("badge: 빈 label이면 빈 글자")').problems.some((p) => p.includes("이유가 없는 줄 1개")));
});
test("2.110.0 #614: 이미 있는 테스트가 지키는 경우는 지킨 것으로 치고, 어디에도 없는 이름은 여전히 모자람", () => {
  const md = table(["| [빈 값] badge label 비면 | '' | `badge: 빈 label이면 빈 글자` |", "| [빈 값] banner 제목 공백 | '' | `banner: 제목을 대괄호로 감쌈` |"]);
  const r = check(md, 'test("badge: 빈 label이면 빈 글자")', { existingTests: 'test("banner: 제목을 대괄호로 감쌈", () => {})' });
  assert.equal(r.ok, true, r.problems.join(" / "));
  assert.equal(r.existing, 1);
  assert.match(CC.summaryNote(r, CC.parseCases(md)), /기존 테스트 1개/);
  const bad = check(md, 'test("badge: 빈 label이면 빈 글자")', { existingTests: 'test("footer: 빈 값", () => {})' });
  assert.ok(bad.problems.some((p) => p.includes("테스트가 이번 변경에 없는 경우 1개")));
});
test("2.110.0 #614: 다시 채우기 지시·구현 지시는 바꾸지 않은 함수의 경우·테스트를 더하지 말라고, 검수는 형식만의 모자람을 FAIL로 치지 말라고 한다", async () => {
  const C = await import("./core.mjs");
  const p = CC.retryPrompt({ problems: ["x"], code: ["src/a.mjs"] });
  assert.ok(p.includes("바꾸지 않은 함수"), p);
  assert.ok(C.IMPL_CASE_TABLE.includes("바꾸지 않은 함수") && C.IMPL_CASE_TABLE.includes("이미 있는 테스트도 된다"));
  assert.ok(C.REVIEW_CASES.includes("형식만의 모자람은 FAIL 사유가 아니다"));
  assert.equal(C.REVIEW_CASES.includes("⚠️(모자람)면 빠진 경우·테스트를 FAIL 사유로 적는다"), false);
});
test("2.110.0 CLI: 저장소에 이미 있는 테스트 이름을 적으면 retry=false", () => {
  const { d, sha } = repo();
  fs.mkdirSync(path.join(d, "test"), { recursive: true });
  fs.writeFileSync(path.join(d, "test/old.test.mjs"), 'test("기존: x가 음수면 0", () => {});\n');
  execFileSync("git", ["add", "-A"], { cwd: d }); execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "old"], { cwd: d });
  const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: d, encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(d, "src/a.ts"), "export const a = (x) => (x ?? 0) < 0 ? 0 : x;\n");
  fs.mkdirSync(path.join(d, ".orch"));
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(["| [빈 값] x가 없음 | 0 | `x가 없으면 0` |", "| [경계] x가 음수 | 0 | `기존: x가 음수면 0` |"]));
  fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("x가 없으면 0", () => {});\n');
  assert.match(run(d, base), /retry<<\S+\nfalse\n/);
});
test("2.110.0 #613: 수정 회차에 코드를 안 바꿨으면 '코드 파일을 바꾸지 않음'을 적고, 검수는 그걸 FAIL 사유로 치지 않는다", async () => {
  const r = CC.checkCases({ rows: [], changed: ["test/strings.test.mjs"], addedTests: "", mode: "fix" });
  assert.equal(r.needed, false);
  assert.match(CC.summaryNote(r, [], { mode: "fix" }), /코드 파일을 바꾸지 않음/);
  assert.equal(CC.summaryNote(r, []), "");
  const C = await import("./core.mjs");
  assert.ok(C.REVIEW_CASES.includes("코드 파일을 바꾸지 않음"));
});

// 2.111.0 재발 방지: 허브 #686 재현(시험장 #610)에서 구현 AI가 `if (got) seen = got`(앞 값을 남기는 코드)를 다시 썼다.
// 표에는 '[빈 값] 늘 null'과 '[되풀이] 불일치 되풀이 → 마지막 값'만 있고 '값이 있다가 마지막 응답이 null'은 없어 1차 검수에서 FAIL.
const STICKY_686 = "let got = null;\ntry { got = await fetchBuild(url); } catch { got = null; }\nif (got) seen = got;";
test("2.111.0 #686: 앞 값을 남기는 코드 모양을 찾고, 평범한 기본값·다른 변수 대입은 안 찾는다", () => {
  const L = (t) => t.split("\n").map((text, i) => ({ file: "src/live.mjs", line: i + 1, text }));
  const hit = CC.stickySites(L(STICKY_686));
  assert.equal(hit.length, 1); assert.equal(hit[0].line, 3);
  assert.equal(CC.stickySites(L("last = v ?? last;\nz = a || z;\nif (x !== null) y = x\nif (got) { seen = got; }")).length, 4);
  assert.equal(CC.stickySites(L("opts = opts || {};\nif (a) b = c;\nconst y = x ?? 0;\nif (ok) return x;\n// if (got) seen = got")).length, 0);
});
test("2.111.0 #686: 앞 값을 남기는 코드가 있는데 '값→마지막 응답 null' 경우가 없으면 잡히고, 적으면 통과", () => {
  const sticky = [{ file: "src/live.mjs", line: 3, text: "if (got) seen = got;" }];
  const replay = table([
    "| [빈 값] fetchBuild 늘 null | 시간이 다 되면 실패로 보고 | `늘 null이면 실패` |",
    "| [되풀이] 불일치 되풀이 → 마지막 값을 seen에 | seen은 마지막으로 받은 빌드 | `불일치가 되풀이되면 마지막 값` |",
  ]);
  const tests = 'test("늘 null이면 실패")\ntest("불일치가 되풀이되면 마지막 값")';
  const bad = check(replay, tests, { sticky });
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((p) => p.includes("앞 값을 남기는 코드") && p.includes("src/live.mjs:3")), bad.problems.join("\n"));
  const good = table([
    "| [빈 값] fetchBuild 늘 null | 시간이 다 되면 실패로 보고 | `늘 null이면 실패` |",
    "| [되풀이] 불일치 응답 뒤 마지막 응답이 null | 옛 빌드 값을 남기지 않고 비운다 | `불일치 뒤 마지막 응답이 null이면 seen을 비운다` |",
  ]);
  const ok = check(good, 'test("늘 null이면 실패")\ntest("불일치 뒤 마지막 응답이 null이면 seen을 비운다")', { sticky });
  assert.equal(ok.ok, true, ok.problems.join("\n"));
  // 앞 값을 남기는 코드가 없으면 이 검사는 끼어들지 않는다
  assert.equal(check(replay, tests).ok, true);
});
test("2.111.0 #686: 구현 지시와 [되풀이] 묶음 설명이 '값→null'을 따지라고 한다", async () => {
  const C = await import("./core.mjs");
  assert.ok(C.IMPL_CASE_TABLE.includes("앞 값을 남기는 코드") && C.IMPL_CASE_TABLE.includes("허브 #686"));
  assert.ok(C.CASE_GROUPS.find(([g]) => g === "되풀이")[1].includes("값→null"));
});
test("2.111.0 CLI: 바꾼 코드에 `if (got) seen = got`가 있고 표에 그 경우가 없으면 retry=true, 적으면 false", () => {
  const { d, sha } = repo();
  fs.writeFileSync(path.join(d, "src/a.ts"), `export async function waitForLive(fetchBuild) {\n  let seen = null;\n  ${STICKY_686.replace(/\n/g, "\n  ")}\n  return seen;\n}\n`);
  fs.mkdirSync(path.join(d, ".orch"));
  const rows = ["| [빈 값] fetchBuild 늘 null | null | `늘 null이면 null` |"];
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(rows));
  fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("늘 null이면 null", () => {});\n');
  const out1 = run(d, sha);
  assert.match(out1, /retry<<\S+\ntrue\n/);
  assert.match(out1, /앞 값을 남기는 코드/);
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table([...rows, "| [되풀이] 값이 있다가 마지막 응답이 null | seen을 비운다 | `마지막 응답이 null이면 seen을 비운다` |"]));
  fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("늘 null이면 null", () => {});\ntest("마지막 응답이 null이면 seen을 비운다", () => {});\n');
  assert.match(run(d, sha), /retry<<\S+\nfalse\n/);
});

// 2.113.0 재발 방지: 경우 표 채우기가 새 대화로 시작해 저장소·지시를 다시 읽느라 6분 들었다(시험장 #612, 18:15:34–18:21:35).
const SID = "3f2a9c1e-7b4d-4e8a-9c21-0d5e6f7a8b9c";
test("2.113.0: 실행 기록의 system init 줄에서 대화 번호를 읽고, UUID 모양이 아니면 빈 값(명령줄 주입 막기)", () => {
  assert.equal(CC.sessionIdOf([{ type: "system", subtype: "init", session_id: SID }, { type: "result" }]), SID);
  assert.equal(CC.resumeArgs([{ type: "assistant" }, { type: "system", subtype: "init", session_id: SID }]), `--resume ${SID}`);
  assert.equal(CC.sessionIdOf([{ type: "result", session_id: SID }]), SID, "init 없으면 다른 줄의 session_id");
  assert.equal(CC.resumeArgs([{ type: "system", subtype: "init", session_id: `${SID} --dangerously-skip-permissions` }]), "", "UUID 아닌 글자");
  assert.equal(CC.resumeArgs([{ type: "system", subtype: "init", session_id: "abc" }]), "");
  assert.equal(CC.resumeArgs(null), "");
  assert.equal(CC.resumeArgs([]), "");
});
test("2.113.0 CLI: save-transcript가 첫 기록을 따로 두고 resume_args를 내보낸다, 기록이 없으면 빈 값", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cc-r-"));
  const out = path.join(d, ".gh-out");
  const save = () => { fs.writeFileSync(out, ""); execFileSync("node", [path.join(here, "case-check.mjs"), "save-transcript"], { cwd: d, env: { ...process.env, GITHUB_OUTPUT: out, RUNNER_TEMP: d }, stdio: "ignore" }); return fs.readFileSync(out, "utf8"); };
  assert.match(save(), /resume_args<<\S+\n\n/);
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([{ type: "system", subtype: "init", session_id: SID }, { type: "result" }]));
  assert.match(save(), new RegExp(`resume_args<<\\S+\\n--resume ${SID}\\n`));
  assert.ok(fs.existsSync(path.join(d, "claude-execution-output-first.json")));
});
test("2.113.0 워크플로: 경우 표 채우기는 구현 대화를 이어서(--resume) 하고, 이어가기가 실패하면 새 대화로 한 번", () => {
  const wf = fs.readFileSync(path.join(here, "../../.github/workflows/engine-claude-work.yml"), "utf8");
  const i = wf.indexOf("name: Claude (경우 표 채우기, 2.107.0)");
  const j = wf.indexOf("name: Claude (경우 표 채우기, 이어가기 실패 → 새 대화)");
  assert.ok(i > 0 && j > i, "두 단계 모두 있고 순서대로");
  assert.match(wf.slice(wf.indexOf("name: Keep first transcript"), i), /id: keep/);
  assert.match(wf.slice(i, j), /id: cases_ai[\s\S]*\$\{\{ steps\.keep\.outputs\.resume_args \}\}/);
  const fb = wf.slice(j, wf.indexOf("name: Token use (step-impl, 경우 표 채우기 새 대화)"));
  assert.match(fb, /steps\.cases_ai\.outcome == 'failure'/);
  assert.match(fb, /steps\.keep\.outputs\.resume_args != ''/);
  assert.doesNotMatch(fb, /resume_args \}\}/, "새 대화 단계는 이어가기 인자를 넣지 않음");
  assert.match(fb, /Bash\(rm:\*\)/, "같은 금지 목록");
});
test("2.113.0 시험장 스위치 forceCaseRetry: 표가 맞아도 채우기 단계를 한 번 돌림, 시험장 밖·스위치 없음·고치기 회차는 그대로", () => {
  const { d, sha } = repo();
  fs.writeFileSync(path.join(d, "src/a.ts"), "export const a = (x) => x ?? 0;\n");
  fs.mkdirSync(path.join(d, ".orch"));
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(["| [빈 값] x가 없음 | 0 | `x가 없으면 0` |"]));
  fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("x가 없으면 0", () => {});\n');
  const sw = JSON.stringify({ until: new Date(Date.now() + 3600_000).toISOString(), forceCaseRetry: true });
  const runEnv = (extra, mode = "implement") => {
    const out = path.join(d, ".gh-out"); fs.writeFileSync(out, "");
    execFileSync("node", [path.join(here, "case-check.mjs"), "check"], { cwd: d, env: { ...process.env, START_SHA: sha, MODE: mode, GITHUB_OUTPUT: out, RUNNER_TEMP: d, ...extra }, stdio: "ignore" });
    return fs.readFileSync(out, "utf8");
  };
  assert.match(runEnv({}), /retry<<\S+\nfalse\n/, "스위치 없음");
  const forced = runEnv({ GITHUB_REPOSITORY: "jonghee1998/orch-sandbox", ORCH_TEST_SWITCHES: sw });
  assert.match(forced, /retry<<\S+\ntrue\n/);
  assert.match(forced, /forceCaseRetry/);
  assert.match(runEnv({ GITHUB_REPOSITORY: "someone/else", ORCH_TEST_SWITCHES: sw }), /retry<<\S+\nfalse\n/, "시험장 밖");
  assert.match(runEnv({ GITHUB_REPOSITORY: "jonghee1998/orch-sandbox", ORCH_TEST_SWITCHES: sw }, "fix"), /retry<<\S+\nfalse\n/, "고치기 회차");
});

// 2.114.0 재발 방지: 허브 #668 재현(시험장 #648 Step 1)은 경우 표 42줄·테스트가 다 있었는데 1차 검수 FAIL.
// 놓친 셋은 모두 코드 '모양'에서 나오는 경우였다 — ① 줄 세우는 쓰기가 '예약됐지만 아직 시작 전'일 때 같은 값 호출이 합류 안 함
// ② 시각 비교(checkedAt)에서 '이미 지난 초기화 시각' 경우 없음 ③ 중단(AbortController) 테스트의 가짜 fetch가 signal을 무시.
// 넷째는 TypeScript 테스트를 `node --experimental-strip-types --test`로 돌렸는데 검증 0번으로 잡혀 '도구 규칙 위반'.
const added = (text, line = 1) => ({ file: "src/lib/sync.ts", line, text, added: true });
test("2.114.0 #668: 줄 세우기·진행 중 표시·시각 비교·중단 코드 모양을 바꾼 줄에서만 찾는다", () => {
  const s = CC.shapeSites([
    added("chain = chain.then(() => write(v));"), added("this.running = true;"), added("let pending = null;"),
    added("if (Date.parse(hub.checkedAt) > Date.parse(r.checkedAt)) return;"), added("if (memo.resetsAt < now) return;"),
    added("const ac = new AbortController();"),
    { file: "src/lib/sync.ts", line: 9, text: "running = r;", added: false },   // 둘레 문맥 줄(안 바꿈)은 안 센다
  ]);
  assert.equal(s.async.length, 3);
  assert.equal(s.expiry.length, 2);
  assert.equal(s.abort.length, 1);
  const none = CC.shapeSites(["await new Promise((r) => setTimeout(r, 10));", "const currentUser = me;", "for (let i = 0; i < n; i++) {}", "if (running === x) {}", "const xs = items.map((x) => x.until);", "const p: Array<Until> = [];", "// chain = chain.then(x)",
    "const s = \"chain = chain.then(x) running = 1 a.resetsAt < b new AbortController()\";", "export const T = `글 \\`chain = chain.then(…)\\` 와 \\`running\\` = 1`;", "log('pending = ' + n);"].map((t) => added(t)));
  assert.deepEqual([none.async.length, none.expiry.length, none.abort.length], [0, 0, 0]);
});
test("2.114.0 #668: 줄 세우기 코드인데 [겹침]에 '예약됐지만 아직 시작 전'이 없으면 잡히고(시험장 #648 실제 표 모양), 네 때를 다 적으면 통과", () => {
  const shapes = { async: [{ file: "src/lib/sync.ts", line: 40, text: "running = r;" }], expiry: [], abort: [] };
  const rows648 = [
    "| [겹침] 같은 checkedAt 동시 두 호출 | write 1회, 둘 다 written | `동시 두 호출은 write 1회` |",
    "| [겹침] 같은 값 B의 쓰기가 진행 중에 B가 skip same으로 옴 | 진행 중 쓰기에 합류 | `진행 중 합류` |",
    "| [겹침] 같은 확인 시각 다른 값, 진행 중 | 줄 서서 나중 값 채택 | `다른 값은 줄 선다` |",
  ];
  const tests = rows648.map((r) => `test("${/`([^`]+)`/.exec(r)[1]}", () => {});`).join("\n");
  const r1 = check(table(rows648), tests, { shapes });
  assert.equal(r1.ok, false);
  const p = r1.problems.find((x) => x.includes("동시 실행 상태"));
  assert.ok(p && p.includes("예약됐지만 아직 시작 전") && p.includes("성공한 뒤") && p.includes("실패한 뒤") && !p.includes("'진행 중'"), r1.problems.join("\n"));
  const full = [...rows648,
    "| [겹침] 앞 쓰기가 예약됐지만 아직 시작 전에 같은 값이 옴 | 예약된 쓰기에 합류 | `예약된 쓰기에 합류` |",
    "| [겹침] 앞 쓰기가 성공한 뒤 같은 값 | 다시 쓰지 않음 | `성공 뒤 같은 값은 생략` |",
    "| [겹침] 앞 쓰기가 실패한 뒤 같은 값 | 다시 씀 | `실패 뒤 같은 값은 다시 쓴다` |",
    // 2.118.0: 네 때의 모든 순서를 도는 테스트 줄도 있어야 통과
    "| [겹침] 호출 세 개(A·B·A 다시)를 네 때의 모든 순서로 | 마지막에 부른 값이 남고 같은 값 쓰기는 한 번 | `세 호출 모든 순서` |"];
  const r2 = check(table(full), full.map((r) => `test("${/`([^`]+)`/.exec(r)[1]}", () => {});`).join("\n"), { shapes });
  assert.equal(r2.ok, true, r2.problems.join("\n"));
  // [겹침]을 '해당 없음'으로 넘기면 안 된다(줄 세우기 코드가 있으니)
  const r3 = check(table(["| [빈 값] 값 없음 | 그대로 | `값 없으면 그대로` |"]), 'test("값 없으면 그대로", () => {});', { shapes });
  assert.ok(r3.problems.some((x) => x.includes("동시 실행 상태")));
});
test("2.114.0 #668: 시각 비교 코드면 '이미 지난 시각', 중단 코드면 중단 경우가 표에 있어야 한다", () => {
  const shapes = { async: [], expiry: [{ file: "src/lib/github.ts", line: 551, text: "if (Date.parse(hub.checkedAt) > Date.parse(r.checkedAt))" }], abort: [{ file: "src/lib/github.ts", line: 512, text: "const ac = new AbortController();" }] };
  const base = ["| [순서] 허브 값이 더 새로우면 건너뜀 | skipped | `허브 값이 더 새로우면 건너뜀` |"];
  const r1 = check(table(base), 'test("허브 값이 더 새로우면 건너뜀", () => {});', { shapes });
  assert.equal(r1.problems.filter((x) => /시각 비교|중단\(AbortController/.test(x)).length, 2, r1.problems.join("\n"));
  assert.ok(r1.problems.some((x) => x.includes("signal을 보고 멈추게")), "가짜 fetch가 signal을 존중해야 한다는 안내");
  const more = [...base,
    "| [경계] 초기화 시각이 이미 지난 메모(확인 시각은 더 새 것) | 만료로 보고 덮어씀 | `만료된 메모는 덮어쓴다` |",
    "| [실패] 시간 초과로 요청 중단 | 실패로 처리하고 요청을 끊는다 | `시간 초과면 요청을 중단한다` |"];
  const r2 = check(table(more), more.map((r) => `test("${/`([^`]+)`/.exec(r)[1]}", () => {});`).join("\n"), { shapes });
  assert.equal(r2.ok, true, r2.problems.join("\n"));
  // 시험장 #648 표처럼 '시간 초과' 줄만 있으면 중단은 채워도 '이미 지난 시각'은 안 채운 것
  const onlyTimeout = [...base, "| [실패] 시간 초과로 요청 중단 | 실패로 처리하고 요청을 끊는다 | `시간 초과면 요청을 중단한다` |"];
  const r3 = check(table(onlyTimeout), onlyTimeout.map((r) => `test("${/`([^`]+)`/.exec(r)[1]}", () => {});`).join("\n"), { shapes });
  assert.ok(r3.problems.some((x) => /시각 비교/.test(x)), r3.problems.join("\n"));
  assert.ok(!r3.problems.some((x) => /중단\(AbortController/.test(x)), r3.problems.join("\n"));
});
test("2.114.0 #648: 검증 명령을 안 돌린 실행 기록은 잡고, TypeScript 테스트를 node 옵션과 함께 돌린 것도 검증으로 센다", () => {
  const bash = (command) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } });
  const edit = { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "/w/src/a.ts" } }] } };
  assert.equal(CC.noVerifyIn([edit], 2), true, "고치기만 하고 검증 0번");
  assert.equal(CC.noVerifyIn([edit, bash("node --experimental-strip-types --test src/lib/sync.test.ts")], 2), false);
  assert.equal(CC.noVerifyIn([edit, bash("npx tsx --test src/a.test.ts")], 2), false);
  assert.equal(CC.noVerifyIn([edit, bash("node --import ./scripts/orch/test-env.mjs --test x.test.mjs")], 2), false);
  assert.equal(CC.noVerifyIn([edit, bash("npm test")], 2), false);
  assert.equal(CC.noVerifyIn([edit, bash("node scripts/a.mjs --test")], 2), true, "스크립트 인자의 --test는 검증 아님");
  assert.equal(CC.noVerifyIn([], 2), false, "실행 기록이 없으면 막지 않는다");
  assert.equal(CC.noVerifyIn([edit], 0), false, "바꾼 파일이 없으면 상관없음");
});
test("2.114.0 CLI: 표는 맞고 검증만 안 돌렸으면 retry=true + 짧은 '검증 돌리기' 지시, 돌렸으면 false", () => {
  const { d, sha } = repo();
  fs.writeFileSync(path.join(d, "src/a.ts"), "export const a = (x) => x ?? 0;\n");
  fs.mkdirSync(path.join(d, ".orch"));
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(["| [빈 값] x가 없음 | 0 | `x가 없으면 0` |"]));
  fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("x가 없으면 0", () => {});\n');
  const edit = { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: path.join(d, "src/a.ts") } }] } };
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([edit]));
  const out1 = run(d, sha);
  assert.match(out1, /retry<<\S+\ntrue\n/);
  assert.match(out1, /검증 돌리기/);
  assert.doesNotMatch(out1, /경우 표 채우기/, "표는 맞으니 표 지시는 안 줌");
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([edit, { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } }]));
  assert.match(run(d, sha), /retry<<\S+\nfalse\n/);
});
test("2.114.0 CLI: 바꾼 코드에 줄 세우기(chain = chain.then)가 있고 [겹침] 네 때가 없으면 retry=true, 표가 모자라고 검증도 안 돌렸으면 한 지시에 둘 다", () => {
  const { d, sha } = repo();
  fs.writeFileSync(path.join(d, "src/a.ts"), "let chain = Promise.resolve();\nexport function save(v) {\n  chain = chain.then(() => write(v));\n  return chain;\n}\n");
  fs.mkdirSync(path.join(d, ".orch"));
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(["| [겹침] 같은 값 두 번, 진행 중 | 한 번만 씀 | `진행 중 같은 값은 한 번` |"]));
  fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("진행 중 같은 값은 한 번", () => {});\n');
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([{ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: path.join(d, "src/a.ts") } }] } }]));
  const out = run(d, sha);
  assert.match(out, /retry<<\S+\ntrue\n/);
  assert.match(out, /예약됐지만 아직 시작 전/);
  assert.match(out, /검증 명령\(`npm test`/);
});
test("2.114.0: 구현 지시가 세 모양(줄 세우기 네 때·지난 시각·중단)을 따지라고 한다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["예약됐지만 아직 시작 전", "이미 지난 시각", "signal을 보고 멈춰야", "허브 #668"]) assert.ok(C.IMPL_CASE_TABLE.includes(w), w);
});

// 2.116.0 재발 방지: 허브 #670 재현(시험장 #648 Step 2, PR #663)도 1차 검수 FAIL.
// 코드는 "메모 쓰기가 다 끝나기를 기다린 뒤(await awaitWeekMemoIdle()) cap을 저장"인데, 기다림이 끝난 뒤 저장 전 틈에
// 새 메모 쓰기가 끼어드는 경우를 표가 안 따졌다. 표에는 '기다리는 동안 새 쓰기가 추가됨'만 있었고, 2.114.0 모양에는 안 걸렸다.
const added663 = [
  { file: "replay/hub-666/src/app/api/orch/route.ts", line: 161, text: "    await awaitWeekMemoIdle();", added: true },
  { file: "replay/hub-666/src/lib/orch/weekMemoSync.ts", line: 49, text: "    const c = chain;", added: true },
  { file: "replay/hub-666/src/lib/orch/weekMemoSync.ts", line: 50, text: "    await c.then(() => undefined, () => undefined);", added: true },
  { file: "replay/hub-666/src/lib/orch/weekMemoSync.ts", line: 51, text: "    if (c === chain) return;", added: true },
];
const rows663 = [
  "| [겹침] POST 중 더 새 쓰기가 진행·지연(성공·실패) | 지연이 풀려 끝날 때까지 cap 저장·dispatch 0회 | `진행 중인 더 새 쓰기를 기다린 뒤 cap 저장` |",
  "| [겹침] 기다리는 동안 새 쓰기가 추가됨 | 체인이 바뀌었는지 다시 확인하며 반복 대기 | `대기 중 사슬에 더 새 쓰기가 붙어도 기다림` |",
];
const testsOf = (rows) => rows.map((r) => `test("${/`([^`]+)`/.exec(r)[1]}", () => {});`).join("\n");
test("2.116.0 #670: '다 끝나기를 기다린 뒤 이어서 하는' 코드 모양(대기 호출·사슬 찍어 두고 비교)을 바꾼 줄에서 찾는다", () => {
  const s = CC.shapeSites(added663);
  assert.equal(s.gap.length, 3, JSON.stringify(s.gap));
  assert.equal(s.async.length, 0, "2.114.0 모양에는 안 걸렸던 코드");
  const more = CC.shapeSites(["await queue.drain();", "await whenSettled(p);", "await this.flush();", "const t = tail;", "if (snap !== queue) continue;", "const running = inflight;"].map((t) => added(t)));
  assert.equal(more.gap.length, 6, JSON.stringify(more.gap));
  const none = CC.shapeSites(["const r = await Promise.allSettled(xs);", "const sessionId = currentSessionId;", "const p = pendingAcceptedSession;", "await sleep(10);", "const idle = isIdle();", "log(\"await waitIdle()\");", "// await drain()"].map((t) => added(t)));
  assert.equal(none.gap.length, 0, JSON.stringify(none.gap));
  assert.equal(CC.shapeSites([{ ...added663[0], added: false }]).gap.length, 0, "안 바꾼 둘레 줄은 안 센다");
});
test("2.116.0 #670: 시험장 #663 실제 표는 잡히고(대기 '동안'만 적음), '기다림이 끝난 뒤 다음 일 전' 줄을 [겹침]에 더하면 통과", () => {
  const shapes = CC.shapeSites(added663);
  const r1 = check(table(rows663), testsOf(rows663), { shapes });
  assert.equal(r1.ok, false);
  const p = r1.problems.find((x) => x.includes("대기 뒤 틈"));
  assert.ok(p && p.includes("awaitWeekMemoIdle") && p.includes("허브 #670"), r1.problems.join("\n"));
  const fixed = [...rows663, "| [겹침] 대기가 끝난 직후 cap 저장 전 사이에 새 쓰기 등록 | 저장 직전에 다시 확인해 그 쓰기도 기다림 | `대기 끝난 뒤 저장 전 새 쓰기도 기다림` |"];
  const r2 = check(table(fixed), testsOf(fixed), { shapes });
  assert.equal(r2.ok, true, r2.problems.join("\n"));
  // 같은 말을 [겹침]이 아닌 묶음에 적으면 안 센다(겹침 경우로 따져야 테스트도 겹침으로 씀)
  const wrongGroup = [...rows663, "| [순서] 대기가 끝난 직후 cap 저장 전 사이에 새 쓰기 등록 | 그 쓰기도 기다림 | `대기 끝난 뒤 저장 전 새 쓰기도 기다림` |"];
  assert.ok(check(table(wrongGroup), testsOf(wrongGroup), { shapes }).problems.some((x) => x.includes("대기 뒤 틈")));
  // 다른 말투도 된다: '틈', '재개 전', '바로 뒤 새 작업'
  for (const c of ["| [겹침] 기다림과 저장 사이 틈에 새 쓰기 | 다시 기다림 | `틈 새 쓰기` |", "| [겹침] idle 끝나고 재개 전 새 쓰기 | 다시 기다림 | `재개 전 새 쓰기` |", "| [겹침] 대기 바로 뒤 새 작업 등록 | 다시 기다림 | `바로 뒤 새 작업` |"]) {
    const rows = [...rows663, c];
    assert.equal(check(table(rows), testsOf(rows), { shapes }).ok, true, c);
  }
});
test("2.116.0 CLI: 바꾼 코드에 'await …Idle()'이 있고 그 틈 경우가 없으면 retry=true와 그 지시", () => {
  const { d, sha } = repo();
  fs.writeFileSync(path.join(d, "src/a.ts"), "import { waitIdle } from './q';\nexport async function save(v) {\n  await waitIdle();\n  return write(v);\n}\n");
  fs.mkdirSync(path.join(d, ".orch"));
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(["| [겹침] 기다리는 동안 새 쓰기 | 그것도 기다림 | `기다리는 동안 새 쓰기도 기다림` |"]));
  fs.writeFileSync(path.join(d, "src/a.test.ts"), 'test("기다리는 동안 새 쓰기도 기다림", () => {});\n');
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([{ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } }]));
  const out = run(d, sha);
  assert.match(out, /retry<<\S+\ntrue\n/);
  assert.match(out, /기다림이 끝난 뒤 다음 일/);
});
test("2.116.0: 구현 지시가 '기다림이 끝난 뒤 다음 일 전' 경우를 따지라고 한다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["기다림이 끝난 뒤 다음 일을 하기 전", "허브 #670"]) assert.ok(C.IMPL_CASE_TABLE.includes(w), w);
});

// 2.118.0 재발 방지: 시험장 #679(허브 #668 재현 3차, 엔진 2.116.0) 스텝 1도 1차 FAIL. 표에는 네 때·대기 뒤 틈 줄이 다 있었는데
// 리뷰가 찾은 건 세 호출 조합(A 성공 → 다른 값 B 진행 → A 다시: 남은 성공 표시로 A를 바로 '재사용', 복구 쓰기 합류 안 함)과
// 완료 기준 '첫 조회 시간 초과'의 테스트 누락이었다.
const rows679 = [
  "| [겹침] 같은 값 앞 쓰기가 진행 중일 때 같은 호출 | 합류(write 1회) | `동시 두 호출 write 1회` |",
  "| [겹침] 같은 값 앞 쓰기가 예약됐지만 아직 시작 전일 때 같은 호출 | 그 Promise에 합류 | `예약된 쓰기에 합류` |",
  "| [겹침] 같은 값 앞 쓰기가 성공한 뒤 같은 호출 | write 0회·reused | `성공 뒤 reused` |",
  "| [겹침] 같은 값 앞 쓰기가 실패한 뒤 같은 호출 | 다시 write | `실패 뒤 다시 write` |",
  "| [겹침] 같은 checkedAt 다른 값이 진행 중 A에 겹침(A→B, B→A) | 나중 등록 값 채택 | `다른 값 두 순서` |",
];
test("2.118.0 #679: 줄 세우기 코드인데 네 때만 한 줄씩 적은 표(시험장 #679 실제 모양)는 '모든 순서' 줄이 없어 잡히고, 그 줄을 더하면 통과", () => {
  const shapes = { async: [{ file: "replay/hub-666/src/lib/orch/weekMemoSync.ts", line: 57, text: "inflight = p;" }], expiry: [], gap: [], abort: [] };
  const r1 = check(table(rows679), testsOf(rows679), { shapes });
  assert.equal(r1.ok, false);
  const p = r1.problems.find((x) => x.includes("모든 순서"));
  assert.ok(p && p.includes("A 다시") && p.includes("같은 값 실제 쓰기는 한 번"), r1.problems.join("\n"));
  assert.ok(!r1.problems.some((x) => x.includes("'예약됐지만 아직 시작 전'")), "네 때는 이미 채움");
  for (const c of [
    "| [겹침] 호출 세 개(A·B·A 다시)를 네 때의 모든 순서로 | 마지막 값이 남고 같은 값 쓰기 한 번 | `세 호출 모든 순서` |",
    "| [겹침] 가능한 끼어들기 조합 전부 | 마지막 값이 남음 | `끼어들기 전부` |",
    "| [겹침] 세 번의 호출 순열 | 마지막 값이 남음 | `세 호출 순열` |",
  ]) {
    const rows = [...rows679, c];
    assert.equal(check(table(rows), testsOf(rows), { shapes }).ok, true, c);
  }
  // [순서]에 적으면 안 센다
  const wrong = [...rows679, "| [순서] 호출 세 개를 모든 순서로 | 마지막 값 | `세 호출 모든 순서` |"];
  assert.ok(check(table(wrong), testsOf(wrong), { shapes }).problems.some((x) => x.includes("모든 순서")));
  // 줄 세우기 코드가 없으면 요구하지 않는다
  assert.equal(check(table(rows679), testsOf(rows679), { shapes: { async: [], expiry: [], gap: [], abort: [] } }).ok, true);
});
test("2.118.0: 구현 지시가 세 호출 모든 순서 테스트와 완료 기준마다의 줄·테스트를 요구한다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["모든 순서", "A 다시", "완료 기준(done_when)마다", "첫 조회 시간 초과", "실제 쓰기·다시 읽기 함수", "공백만 있는 글자"]) assert.ok(C.IMPL_CASE_TABLE.includes(w), w);
});

// 2.122.0 재발 방지: 개인 대시보드 #220 — 화면 훅(components/dashboard/use-dashboard-data.ts)을 바꾸고 디자인 스킬 impeccable을 안 읽어
// '도구 규칙 위반'으로 1차 검수 FAIL. 엔진이 검수 전에 알 수 있는 위반이라 검증 안 돌림(2.114.0)처럼 검수 전에 이어서 고치게 한다.
const editT = (fp) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: fp } }] } });
const bashT = (command) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } });
const readT = (fp) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: fp } }] } });
test("2.122.0 ruleMissesIn: 화면 파일을 바꿨는데 impeccable을 안 쓰면 위반, 읽었으면 없음, 검증 규칙은 따로(noVerifyIn)", () => {
  const impact = { uiPaths: ["components/**"] };
  // 2.161.0: 계기였던 데이터 훅(use-dashboard-data.ts)은 화면 모양이 없어 이제 규칙 밖 — 화면을 그리는 파일로 확인한다.
  const files = ["components/dashboard/summary-card.tsx"];
  const miss = CC.ruleMissesIn({ transcript: [editT("/w/components/dashboard/summary-card.tsx"), bashT("npm test")], files, impact, installed: ["impeccable"] });
  assert.equal(miss.length, 1);
  assert.match(miss[0], /impeccable/);
  assert.deepEqual(CC.ruleMissesIn({ transcript: [editT("/w/components/dashboard/use-dashboard-data.ts"), bashT("npm test")], files: ["components/dashboard/use-dashboard-data.ts"], impact, installed: ["impeccable"] }), [], "2.161.0 훅 파일은 디자인 스킬 규칙 밖");
  assert.deepEqual(CC.ruleMissesIn({ transcript: [readT("/w/.claude/skills/impeccable/SKILL.md"), editT("/w/components/a.tsx"), bashT("npm test")], files, impact, installed: ["impeccable"] }), []);
  assert.deepEqual(CC.ruleMissesIn({ transcript: [editT("/w/components/a.tsx")], files, impact: {}, installed: [] }), [], "화면 경로 목록이 없으면 규칙 없음, 검증 안 돌림은 여기서 안 셈");
  assert.deepEqual(CC.ruleMissesIn({ transcript: [], files, impact, installed: ["impeccable"] }), [], "실행 기록이 없으면(Codex 구현 등) 막지 않음");
  assert.deepEqual(CC.ruleMissesIn({ transcript: [editT("/w/src/lib/a.ts"), bashT("npm test")], files: ["src/lib/a.ts"], impact, installed: ["impeccable"] }), [], "화면 파일이 아니면 없음");
});
test("2.122.0 CLI: 표는 맞는데 화면 파일을 바꾸고 impeccable을 안 썼으면 retry=true + 그 스킬을 읽고 적용하라는 지시", () => {
  const { d } = repo();
  fs.mkdirSync(path.join(d, "docs"), { recursive: true });
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ uiPaths: ["src/ui/**"] }));
  fs.mkdirSync(path.join(d, ".claude/skills/impeccable"), { recursive: true });
  fs.writeFileSync(path.join(d, ".claude/skills/impeccable/SKILL.md"), "# impeccable\n");
  execFileSync("git", ["add", "."], { cwd: d }); execFileSync("git", ["commit", "-qm", "map"], { cwd: d });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: d, encoding: "utf8" }).trim();
  fs.mkdirSync(path.join(d, "src/ui"), { recursive: true });
  fs.writeFileSync(path.join(d, "src/ui/badge.ts"), "export const badge = (x) => x ?? '';\n");
  fs.mkdirSync(path.join(d, ".orch"));
  fs.writeFileSync(path.join(d, ".orch/CASES.md"), table(["| [빈 값] x가 없음 | 빈 글자 | `x가 없으면 빈 글자` |"]));
  fs.writeFileSync(path.join(d, "src/ui/badge.test.ts"), 'test("x가 없으면 빈 글자", () => {});\n');
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([editT(path.join(d, "src/ui/badge.ts")), bashT("npm test")]));
  const out = run(d, sha);
  assert.match(out, /retry<<\S+\ntrue\n/);
  assert.match(out, /도구 규칙 지키기/);
  assert.match(out, /impeccable/);
  assert.doesNotMatch(out, /경우 표 채우기/, "표는 맞음");
  fs.writeFileSync(path.join(d, "claude-execution-output.json"), JSON.stringify([readT(path.join(d, ".claude/skills/impeccable/SKILL.md")), editT(path.join(d, "src/ui/badge.ts")), bashT("npm test")]));
  assert.match(run(d, sha), /retry<<\S+\nfalse\n/, "스킬을 읽었으면 다시 안 부름");
});

// 2.123.0 재발 방지: 시험장 #706 스텝 1(medianOf, PR #707) 1차 FAIL — (nums[mid - 1] + nums[mid]) / 2 가 1e308 두 개면 Infinity.
// 표 [경계]에는 '원소 1개·홀수·짝수·음수'만 있었다.
const added707 = [
  "  const nums = xs.filter((x) => typeof x === \"number\" && Number.isFinite(x));",
  "  return nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;",
].map((text, i) => ({ file: "src/sum.mjs", line: 5 + i, text, added: true }));
const rows707 = [
  "| [빈 값] 빈 배열 | null | `medianOf는 배열이 아니거나 빈 배열이면 null` |",
  "| [실패] 숫자 아닌 값 섞임(NaN·Infinity·문자열) | 무시 | `medianOf는 숫자가 아닌 값을 무시한다` |",
  "| [경계] 원소 1개, 홀수 개, 짝수 개, 음수 | 가운데 값/평균 | `medianOf는 홀수 개면 가운데 값, 짝수 개면 가운데 두 값의 평균` |",
];
test("2.123.0 #707: 숫자 입력 코드(Number.isFinite·(a + b) / 2)는 [경계]에 '아주 큰·작은 값'이 없으면 잡히고, 그 줄을 더하면 통과", () => {
  const shapes = CC.shapeSites(added707);
  assert.equal(shapes.number.length, 2);
  const r1 = check(table(rows707), testsOf(rows707), { shapes });
  assert.equal(r1.ok, false);
  const p = r1.problems.find((x) => x.includes("숫자 계산"));
  assert.ok(p && p.includes("a / 2 + b / 2") && p.includes("#706"), r1.problems.join("\n"));
  const fixed = [...rows707, "| [경계] 아주 큰 값 두 개(1e308, 1e308)의 평균 | 넘치지 않고 1e308 | `medianOf는 아주 큰 두 값의 평균이 넘치지 않는다` |"];
  assert.equal(check(table(fixed), testsOf(fixed), { shapes }).ok, true);
  for (const c of ["| [경계] Number.MAX_VALUE 입력 | 그대로 | `최댓값 입력은 그대로 돌려준다` |", "| [경계] 소수 정밀도(0.1 + 0.2) | 오차 허용 | `소수 정밀도 오차를 허용한다` |", "| [경계] 오버플로 | 넘치지 않음 | `오버플로 없이 평균을 낸다` |"]) {
    const rows = [...rows707, c];
    const r = check(table(rows), testsOf(rows), { shapes });
    assert.equal(r.ok, true, `${c}\n${r.problems.join("\n")}`);
  }
  // [순서]에 적으면 안 셈
  const wrong = [...rows707, "| [순서] 아주 큰 값 두 개 | 넘치지 않음 | `큰 값 순서` |"];
  assert.ok(check(table(wrong), testsOf(wrong), { shapes }).problems.some((x) => x.includes("숫자 계산")));
  // 화면 계산(Math.round(px / 2))이나 글자 속 표현은 숫자 입력 코드로 안 셈
  const none = CC.shapeSites(["const w = Math.round(px / 2);", "log(\"Number.isFinite(x)\");", "// (a + b) / 2", "const half = total / 2;"].map((t) => added(t)));
  assert.equal(none.number.length, 0, JSON.stringify(none.number));
});
test("2.123.0: 구현 지시가 숫자 입력 코드의 '아주 큰 값·아주 작은 값'을 따지라고 한다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["아주 큰 값·아주 작은 값", "시험장 #706"]) assert.ok(C.IMPL_CASE_TABLE.includes(w), w);
});

// 2.123.0 재발 방지(2): 시험장 #702(허브 #668 재현 4차, 엔진 2.118) 스텝 1 1차 FAIL — 표에 '모든 순서' 줄이 생겼지만 테스트가 상태 경계만 돌아
// '취소(stale)는 정해졌는데 finally가 진행 중 목록에서 지우기 전'인 한 박자를 안 지남 → A·B·A 셋 다 stale, 쓰기 0회.
const added708 = [
  "  if (cur && at < cur.at) { await awaitWeekMemoIdle(); return \"stale\"; }",
  "    if (gen !== myGen || !isCur(r)) { undoAttempt(); return \"stale\"; }",
  "  chain = chain.then(run, run);",
].map((text, i) => ({ file: "replay/hub-666/src/lib/orch/weekMemoSync.ts", line: 64 + i, text, added: true }));
test("2.123.0 #702: 동시 실행 코드에 취소·낡음(세대 비교·'stale' 돌려줌)이 있으면 [겹침]에 '취소 뒤 정리 전 한 박자' 줄이 있어야 한다", () => {
  const shapes = CC.shapeSites(added708);
  assert.ok(shapes.cancel.length >= 2, JSON.stringify(shapes.cancel));
  assert.ok(shapes.async.length >= 1);
  const base4 = [
    "| [겹침] 앞 호출이 예약됐지만 아직 시작 전 | 합류 | `예약된 쓰기에 합류` |",
    "| [겹침] 앞 호출이 진행 중 | 합류 | `진행 중 합류` |",
    "| [겹침] 앞 호출이 성공한 뒤 | 재사용 | `성공 뒤 재사용` |",
    "| [겹침] 앞 호출이 실패한 뒤 | 다시 씀 | `실패 뒤 다시 씀` |",
    "| [겹침] 모든 순서: 호출 세 개(A·B·A 다시)를 네 때마다 | 마지막 값이 남음 | `세 호출 모든 순서` |",
    "| [겹침] 기다림이 끝난 뒤 다음 일 전 사이에 새 쓰기 | 다시 기다림 | `대기 뒤 틈 새 쓰기` |",
    "| [겹침] 구조: 시험장 재현 코드 그대로 둠(2.132.0 요구 — 이 테스트는 취소 규칙을 봄) | 그대로 | `구조 그대로` |",
  ];
  const r1 = check(table(base4), testsOf(base4), { shapes });
  const p = r1.problems.find((x) => x.includes("취소·낡음"));
  assert.ok(p && p.includes("Promise.resolve") && p.includes("#702"), r1.problems.join("\n"));
  const fixed = [...base4, "| [겹침] 앞 A가 취소(stale)로 정해졌지만 inflight에서 지우기 전(한 박자)에 A 다시 | 취소된 예약에 합류하지 않고 새로 씀 | `취소 뒤 정리 전 같은 값은 새로 쓴다` |"];
  assert.equal(check(table(fixed), testsOf(fixed), { shapes }).ok, true, check(table(fixed), testsOf(fixed), { shapes }).problems.join("\n"));
  // 동시 실행 코드 없이 'stale' 이름만(배포 확인 등) 있으면 요구하지 않음
  const lone = CC.shapeSites(["  let stale;", "  stale = mins > GRACE;"].map((t) => added(t)));
  assert.equal(lone.async.length, 0);
  const rows = ["| [경계] 유예 시간 딱 그 값 | 낡지 않음 | `유예 시간 경계는 낡지 않음으로 본다` |"];
  assert.ok(!check(table(rows), testsOf(rows), { shapes: lone }).problems.some((x) => x.includes("취소·낡음")));
});
test("2.123.0: 구현 지시가 호출 사이 한 박자(await Promise.resolve())와 취소된 예약 합류 금지를 말한다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["await Promise.resolve()", "취소가 정해진 예약에는 합류하지 않는다", "시험장 #702"]) assert.ok(C.IMPL_CASE_TABLE.includes(w), w);
});

// 2.125.0 재발 방지: 시험장 #715(허브 #668 재현 5차, 엔진 2.124) 스텝 1(PR #717) 1차 FAIL 두 가지 — 실제 코드 줄과 실제 표 줄 그대로.
const added717 = [
  "let lastIssued: WeekReading | null = null; // 이 프로세스가 마지막으로 실제로 쓰기 시작한 값",
  "  lastOk = null;",
  "    if (!j.mustWrite && canSkipSame(j.r)) return \"skipped\";",
  "  chain = chain.then(run, run);",
].map((t) => added(t));
const real717 = [
  "| [실패] 재조회 500 | 확인 불능 → 쓰기 0회 failed, 더 새 허브 값 보존 | `재조회 500이면 쓰기 0회 failed` |",
  "| [실패] 재조회 시간 초과(응답 없음, signal로 중단) | 제한 시간 뒤 중단, 쓰기 0회 failed | `재조회 시간 초과면 쓰기 0회 failed` |",
  "| [겹침] 같은 값 앞 쓰기가 '예약됐지만 아직 시작 전'일 때 같은 호출 | 새 write 없이 합류, 쓰기 1회 | `예약된 같은 값 쓰기에 합류` |",
  "| [겹침] 같은 값 앞 쓰기가 '진행 중'일 때 같은 호출 | 합류(skip=same이어도 합류), 쓰기 1회 | `진행 중 같은 값 합류` |",
  "| [겹침] 같은 값 앞 쓰기가 '성공한 뒤' 같은 호출 | write 0회 reused | `성공 뒤 같은 값 재사용` |",
  "| [겹침] 같은 값 앞 쓰기가 '실패한 뒤' 같은 호출 | 상한 안에서 다시 write | `실패 뒤 같은 값 다시 씀` |",
  "| [겹침] 세 호출(A, B, A 다시)을 네 때 × 모든 순서 × 호출 사이 await 0·1·2번 | 마지막에 부른 값이 남음 | `세 호출 모든 순서 한 박자` |",
  "| [겹침] 구조: 시험장 재현 코드 그대로 둠(2.132.0 요구 — 이 테스트는 쓰기 기록·건너뛰기 규칙을 봄) | 그대로 | `구조 그대로` |",
  "| [실패] 다시 읽어 보니 같은 값이라 PATCH 없이 끝남(2.133.0 요구) | 성공(done)·쓰기 기록으로 치지 않음, skipped | `같은 값이면 성공 아님` |",  "| [겹침] 앞 작업이 다시 읽는 중(PATCH 전)에 같은 값이 옴(2.135.0 요구) | 합류해 앞 작업과 같은 결과 | `다시 읽는 중 같은 값 합류` |",
];
test("2.125.0 #715: 실제 쓰기 기록(lastIssued·lastOk)이 있으면 [실패]에 '쓰기 전 실패는 기록을 안 바꿈', 건너뛰기 판단이 있으면 [겹침]에 '부른 때 상태로 정함'이 있어야 한다", () => {
  const shapes = CC.shapeSites(added717);
  assert.ok(shapes.record.length >= 2, JSON.stringify(shapes.record));
  assert.ok(shapes.decide.length >= 1, JSON.stringify(shapes.decide));
  const r1 = check(table(real717), testsOf(real717), { shapes });
  const rec = r1.problems.find((x) => x.includes("실제 쓰기 기록"));
  const dec = r1.problems.find((x) => x.includes("건너뛰기·재사용"));
  assert.ok(rec && rec.includes("#715"), r1.problems.join("\n"));
  assert.ok(dec && dec.includes("부른 때"), r1.problems.join("\n"));
  const fixed = [
    ...real717,
    "| [실패] 실제 쓰기 전 실패(재조회 500·토큰 없음·시간 초과) | 쓰기 0회 failed, 쓰기 기록(lastIssued·lastOk)은 바꾸지 않음 | `쓰기 전 실패는 쓰기 기록을 바꾸지 않는다` |",
    "| [겹침] 앞 쓰기가 진행 중일 때 들어온 같은 값(확인 시각만 더 새 것) | 앞 쓰기가 나중에 성공해도 건너뛰지 않고 순서대로 씀 | `진행 중에 들어온 더 새 확인 시각은 건너뛰지 않는다` |",
  ];
  const r2 = check(table(fixed), testsOf(fixed), { shapes });
  assert.equal(r2.ok, true, r2.problems.join("\n"));
  // 다른 말투도 인정: '부른 때의 상태로 판단'
  const alt = [...real717, fixed[real717.length], "| [겹침] 건너뛸지는 부른 때의 상태로 판단 | 진행 중이면 생략 불가 유지 | `건너뛰기는 부른 때 상태로 정한다` |"];
  assert.equal(check(table(alt), testsOf(alt), { shapes }).ok, true);
  // [순서]에 같은 말을 적으면 안 셈, [실패]·[겹침] 줄이 하나도 없으면 둘 다 잡음
  const wrongGroup = [...real717, fixed[real717.length].replace("[실패]", "[순서]"), fixed[real717.length + 1].replace("[겹침]", "[순서]")];
  const r4 = check(table(wrongGroup), testsOf(wrongGroup), { shapes });
  assert.ok(r4.problems.some((x) => x.includes("실제 쓰기 기록")) && r4.problems.some((x) => x.includes("건너뛰기·재사용")), r4.problems.join("\n"));
  const none = ["| [빈 값] 값 없음 | 아무것도 안 함 | `값 없으면 아무것도 안 한다` |"];
  const r5 = check(table(none), testsOf(none), { shapes });
  assert.ok(r5.problems.some((x) => x.includes("실제 쓰기 기록")) && r5.problems.some((x) => x.includes("건너뛰기·재사용")), r5.problems.join("\n"));
  // 동시 실행 코드 없이 lastOk·canSkip만 있으면 요구하지 않음
  const lone = CC.shapeSites(["  lastOk = true;", "  if (canSkipSame(r)) return;"].map((t) => added(t)));
  assert.equal(lone.async.length, 0);
  const rows = ["| [빈 값] 값 없음 | 아무것도 안 함 | `값 없으면 아무것도 안 한다` |"];
  const r3 = check(table(rows), testsOf(rows), { shapes: lone });
  assert.ok(!r3.problems.some((x) => x.includes("실제 쓰기 기록") || x.includes("건너뛰기·재사용")), r3.problems.join("\n"));
});
test("2.125.0: 구현 지시가 '쓰기 전 실패는 쓰기 기록을 안 바꿈'과 '건너뛸지는 부른 때의 상태로'를 말한다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["쓰기 기록을 바꾸지 않는다", "부른 때의 상태로 정한다", "시험장 #715"]) assert.ok(C.IMPL_CASE_TABLE.includes(w), w);
});
// 2.126.0 재발 방지: 시험장 #715(허브 #670 재현 5차) 스텝 2(PR #723) 1차 FAIL — 표에 '기다림 뒤 틈' 줄은 있었지만 테스트가 앞 쓰기가 끝나기 전에 B를 등록해,
// awaitWeekMemoIdle()이 마지막 확인 뒤 돌려주고 route가 await에서 돌아오기 전 한 박자에 등록된 B보다 cap 저장이 먼저 시작되는 경우를 못 지남.
test("2.126.0 #715 스텝 2: 대기 뒤 틈 안내와 구현 지시가 '부른 쪽 await가 돌아오기 전 한 박자'와 '앞 쓰기가 끝난 뒤 새 쓰기 등록' 순서를 말한다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["부른 쪽 await가 돌아오기 전", "앞 쓰기가 끝난 뒤 await 0·1·2번 사이에 새 쓰기를 등록", "2.126.0, 시험장 #715 스텝 2"]) {
    assert.ok(C.IMPL_CASE_TABLE.includes(w), `지시: ${w}`);
  }
  assert.ok(CC.SHAPE_RULES.gap.hint.includes("부른 쪽 await가 돌아오기 전") && CC.SHAPE_RULES.gap.hint.includes("#715 스텝 2"));
  // 표에 틈 줄이 없으면 안내가 새 문구와 함께 나온다
  const shapes = CC.shapeSites([added("  await awaitWeekMemoIdle();"), added("  await writeWeeklyCap(pct);")]);
  assert.ok(shapes.gap.length >= 1);
  const rows = ["| [빈 값] 값 없음 | 아무것도 안 함 | `값 없으면 아무것도 안 한다` |"];
  const p = check(table(rows), testsOf(rows), { shapes }).problems.find((x) => x.includes("대기 뒤 틈"));
  assert.ok(p && p.includes("부른 쪽 await가 돌아오기 전"), String(p));
});

test("2.132.0 구조 바꿈: 손으로 줄 세운 쓰기(chain = chain.then·chain = run.catch)가 새로 생기면 [겹침]에 '구조:' 줄을 요구하고, 적으면 통과", () => {
  const s = CC.shapeSites([added("chain = chain.then(() => write(x));", 10), added("chain = run.catch(() => undefined);", 11)]);
  assert.equal(s.async.length, 2, JSON.stringify(s.async));
  const all = [...rows679, "| [겹침] 호출 세 개(A·B·A 다시)를 네 때의 모든 순서로 | 마지막 값이 남음 | `세 호출 모든 순서` |"];
  const r1 = check(table(all), testsOf(all), { shapes: s });
  assert.equal(r1.ok, false);
  assert.ok(r1.problems.some((x) => x.includes("손으로 줄 세운 쓰기") && x.includes("weekMemoSync")), r1.problems.join("\n"));
  for (const c of ["| [겹침] 구조: 쓰는 일꾼 하나 + 다음 칸 하나로 한 번에 하나만 씀 | 겹치는 순서 없음 | `한 번에 하나만 씀` |", "| [겹침] 구조: 외부 라이브러리 큐라 못 바꿈(이유) | 그대로 | `큐 유지` |"]) {
    const rows = [...all, c];
    assert.equal(check(table(rows), testsOf(rows), { shapes: s }).ok, true, c);
  }
  // 손으로 줄 세운 쓰기가 아닌 진행 중 표시만 있으면 '구조:'는 요구하지 않는다
  const s2 = { async: [{ file: "a.ts", line: 1, text: "inflight = p;" }], expiry: [], gap: [], abort: [] };
  assert.ok(!check(table(all), testsOf(all), { shapes: s2 }).problems.some((x) => x.includes("손으로 줄 세운 쓰기")));
});

// 2.133.0 재발 방지: 시험장 #765(재현 8차) 스텝 1 Codex 1차 FAIL — 실제로 안 쓴 것(같은 값이라 생략·다시 읽기만 하는 중)을 성공·진행 중 쓰기로 셈.
test("2.133.0 #765: 실제 쓰기 기록이 있는 동시 실행 코드면 '실제로 안 쓴 것(같은 값 생략·다시 읽기만)은 성공·쓰기 기록이 아님' 줄을 요구", () => {
  const shapes = CC.shapeSites(added717);
  const base = real717.filter((r) => !r.includes("2.133.0 요구"));
  const withRec = [...base,
    "| [실패] 실제 쓰기 전 실패(재조회 500·토큰 없음·시간 초과) | 쓰기 0회 failed, 쓰기 기록(lastIssued·lastOk)은 바꾸지 않음 | `쓰기 전 실패는 기록 그대로` |",
    "| [겹침] 앞 쓰기가 진행 중일 때 들어온 같은 값(확인 시각만 더 새 것) | 건너뛸지는 부른 때 상태로 정함, 건너뛰지 않음 | `부른 때 상태로` |"];
  const r1 = check(table(withRec), testsOf(withRec), { shapes });
  const p = r1.problems.find((x) => x.includes("실제로 안 쓴 것은 성공이 아님"));
  assert.ok(p && p.includes("#765") && p.includes("unchanged"), r1.problems.join("\n"));
  for (const c of [
    "| [실패] 다시 읽어 보니 같은 메모라 PATCH 없이 끝남 | written 아님(skipped), done·lastOk 그대로 | `같은 메모면 성공 아님` |",
    "| [실패] 다시 읽기만 하다 끝남(같은 값이라 PATCH 0회) | written 아님, lastOk 그대로 | `다시 읽기만 하면 성공 아님` |",
    "| [경계] 쓰기 함수가 unchanged를 돌려줌 | 성공으로 치지 않음 | `unchanged는 성공 아님` |",
  ]) {
    const rows = [...withRec, c];
    const r = check(table(rows), testsOf(rows), { shapes });
    assert.ok(!r.problems.some((x) => x.includes("실제로 안 쓴 것은 성공이 아님")), c + "\n" + r.problems.join("\n"));
  }
  // 동시 실행 코드 없이 lastOk만 있으면 요구하지 않음
  const lone = CC.shapeSites(["  lastOk = true;"].map((t) => added(t)));
  const rows = ["| [빈 값] 값 없음 | 아무것도 안 함 | `값 없으면 아무것도 안 한다` |"];
  assert.ok(!check(table(rows), testsOf(rows), { shapes: lone }).problems.some((x) => x.includes("실제로 안 쓴 것")));
});

test("2.134.0 #792: 완료 기준마다 '(완료 N)' 줄이 있어야 한다 — 빠지면 번호를 짚고, 붙이면 통과", () => {
  assert.deepEqual(CC.doneTags("[실패] 첫 조회 시간 초과 (완료 2)"), [2]);
  assert.deepEqual(CC.doneTags("x (완료 1, 3) y （완료 2·4）"), [1, 3, 2, 4]);
  assert.deepEqual(CC.doneTags("완료 2 라고만 씀"), []);
  const rows = [
    "| [빈 값] 값 없음 (완료 1) | 아무것도 안 함 | `값 없으면 아무것도 안 한다` |",
    "| [실패] 첫 조회 시간 초과 | 실패로 표시 | `첫 조회 시간 초과면 실패` |",
  ];
  const r1 = check(table(rows), testsOf(rows), { doneWhen: 3 });
  const p = r1.problems.find((x) => x.includes("완료 기준"));
  assert.ok(p && p.includes("2번·3번") && !p.includes("1번"), r1.problems.join("\n"));
  const ok = [
    rows[0],
    "| [실패] 첫 조회 시간 초과 (완료 2) | 실패로 표시 | `첫 조회 시간 초과면 실패` |",
    "| [경로] 문서 갱신 (완료 3) | 해당 없음 — 코드로 확인할 것이 없는 문서 기준 | 해당 없음 — 문서 |",
  ];
  const r2 = check(table(ok), testsOf(ok.slice(0, 2)), { doneWhen: 3 });
  assert.ok(!r2.problems.some((x) => x.includes("완료 기준")), r2.problems.join("\n"));
  // 수정 회차와 완료 기준 목록이 없을 때(0)는 보지 않는다
  assert.ok(!check(table(rows), testsOf(rows), { doneWhen: 3, mode: "fix" }).problems.some((x) => x.includes("완료 기준")));
  assert.ok(!check(table(rows), testsOf(rows)).problems.some((x) => x.includes("완료 기준")));
});

test("2.134.0: 완료 기준 수는 RUNNER_TEMP/done-when.json에서 읽고, 없거나 깨지면 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"));
  assert.equal(CC.doneWhenCount(dir), 0);
  fs.writeFileSync(path.join(dir, "done-when.json"), JSON.stringify(["a", "b"]));
  assert.equal(CC.doneWhenCount(dir), 2);
  fs.writeFileSync(path.join(dir, "done-when.json"), "{깨짐");
  assert.equal(CC.doneWhenCount(dir), 0);
});

test("2.134.0 #792: 구현 지시가 '같은 값은 쓸 내용 전체(시각 포함)'·'같음은 따로'·'(완료 N)'을 말하고, 완료 기준에 번호가 붙는다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["글자 하나까지", "'같음'으로 따로", "(완료 N)", "2.134.0"]) assert.ok(C.IMPL_CASE_TABLE.includes(w), w);
  const plan = { goal: "g", steps: [{ id: 1, title: "t", task: "x", paths: ["src/a.ts"], done_when: ["첫째", "둘째"], stop_if: [] }] };
  const p = C.implementPrompt(plan, 1);
  assert.ok(p.includes("1. 첫째\n2. 둘째"), p.slice(0, 400));
});

test("2.135.0 #800: 같은 값은 시작된 앞 작업(다시 읽는 중 포함)에 붙는다 — 그 줄이 [겹침]에 없으면 짚고, '진행 중 아님·생략' 줄은 2.133 요구도 못 채움", () => {
  const shapes = CC.shapeSites(added717);
  const base = real717.filter((r) => !r.includes("2.135.0 요구"));
  const r1 = check(table(base), testsOf(base), { shapes });
  const p = r1.problems.find((x) => x.includes("붙어서 같은 결과"));
  assert.ok(p && p.includes("#800") && p.includes("#765"), r1.problems.join("\n"));
  for (const c of [
    "| [겹침] 앞 작업이 허브를 다시 읽는 중(PATCH 전)에 같은 값이 옴 | 새로 쓰지 않고 앞 작업에 합류해 같은 결과(written·failed)를 받음 | `다시 읽는 중 같은 값은 합류` |",
    "| [겹침] 같은 값 호출이 앞 작업 재조회 중에 들어옴 | 앞 작업이 끝날 때까지 기다려 그 결과를 그대로 돌려줌 | `재조회 중 같은 값은 기다림` |",
  ]) {
    const rows = [...base, c];
    const r = check(table(rows), testsOf(rows), { shapes });
    assert.ok(!r.problems.some((x) => x.includes("붙어서 같은 결과")), c + "\n" + r.problems.join("\n"));
  }
  // 10차가 쓴 잘못된 줄('진행 중인 쓰기로 치지 않음, B는 생략')은 합류 줄도 아니고, 2.133 '실제로 안 쓴 것은 성공 아님' 줄로도 안 친다
  const wrong = "| [겹침] A가 다시 읽기만 하는 중(PATCH 전)에 B(skip=same) | 진행 중인 쓰기로 치지 않음, B는 생략 | `다시 읽기만 하는 중은 진행 중 아님` |";
  const rows = [...base.filter((r) => !/성공\s*아님|성공으로 치지|written 아님/.test(r)), wrong];
  const r = check(table(rows), testsOf(rows), { shapes });
  assert.ok(r.problems.some((x) => x.includes("붙어서 같은 결과")), r.problems.join("\n"));
  // 동시 실행 코드가 없으면 요구하지 않음
  const lone = CC.shapeSites(["  lastOk = true;"].map((t) => added(t)));
  const one = ["| [빈 값] 값 없음 | 아무것도 안 함 | `값 없으면 아무것도 안 한다` |"];
  assert.ok(!check(table(one), testsOf(one), { shapes: lone }).problems.some((x) => x.includes("붙어서 같은 결과")));
});

test("2.135.0: 구현 지시는 '세는 법이지 합류 규칙이 아님'을 말하고 '다시 읽기만 하는 중은 진행 중인 쓰기가 아님'은 더 말하지 않는다", async () => {
  const C = await import("./core.mjs");
  for (const w of ["세는 법", "붙어", "#800", "2.135.0"]) assert.ok(C.IMPL_CASE_TABLE.includes(w), w);
  assert.ok(!C.IMPL_CASE_TABLE.includes("다시 읽기만 하는 중인 것은"));
  assert.ok(!CC.SHAPE_RULES.record.hint2.includes("진행 중인 쓰기도 아니다"));
});

// 2.206.0 — 스텝 CI는 빠진 문서를 경고만 해 마지막 PR에서야 드러났다(퀀트 #363·#694, 매번 약 11분). 구현 직후에 같은 규칙으로 본다.
test("2.206.0 [경로·순서·없음] 빠진 문서: 남은 스텝이 맡지 않았을 때만 구현 직후에 고치게 하고, 앞 스텝이 이미 고쳤거나 모르면 조용", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "docs-")), g = (...a) => execFileSync("git", a, { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
  const save = (m) => { g("add", "-A"); g("commit", "-qm", m); return g("rev-parse", "HEAD"); };
  try {
    g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
    w(".gitignore", ".gh-out\norch-*.json\n");
    w("docs/impact-map.json", JSON.stringify({ rules: [{ id: "실험실 규칙", when: ["lab/**"], must: ["docs/LAB.md", "docs/LAB2.md"], why: "실험 설계" }] }));
    w("lab/a.txt", "1\n"); w("docs/LAB.md", "1\n");
    let sha = save("init"); g("update-ref", "refs/remotes/origin/main", sha);
    const later = (v) => w("orch-later-paths.json", JSON.stringify(v));
    w("lab/a.txt", "2\n");
    assert.match(run(d, sha), /retry<<\S+\nfalse/, "표시 파일이 없으면 예전처럼");
    later([]);
    const out = run(d, sha);
    assert.match(out, /retry<<\S+\ntrue/); assert.match(out, /lab\/a\.txt 변경 → docs\/LAB\.md \/ docs\/LAB2\.md 중 하나는 꼭 같이/); assert.match(out, /빠진 문서 채우기/); assert.match(out, /fill_turns<<\S+\n30/);
    later(["docs/"]); assert.match(run(d, sha), /retry<<\S+\nfalse/, "남은 스텝이 그 문서를 맡음");
    later(["src/"]); assert.match(run(d, sha), /retry<<\S+\ntrue/);
    later(["lab/b/"]); assert.match(run(d, sha), /retry<<\S+\nfalse/, "같은 문서가 필요한 스텝이 남았거나 같이 돌면 둘 다 고쳐 충돌하지 않게 조용히");
    // 다른 보완과 같이 나온 두 갈래(경우 표, 검증 안 돌림)에도 문서 지시가 붙음
    later([]); w("src/c.mjs", "export const a = 1;\n"); const two = run(d, sha); assert.match(two, /경우 표 채우기/); assert.match(two, /다른 파일을 건드리지 말라고 적혀 있어도 여기 적힌 문서는 고친다/); fs.rmSync(path.join(d, "src"), { recursive: true });
    w("claude-execution-output.json", JSON.stringify([{ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } }])); const three = run(d, sha);
    assert.match(three, /검증 돌리기/); assert.match(three, /다른 파일을 건드리지 말라고 적혀 있어도 여기 적힌 문서는 고친다/); fs.rmSync(path.join(d, "claude-execution-output.json"));
    later(null); assert.match(run(d, sha), /retry<<\S+\nfalse/, "경로를 모르는 스텝이 있으면 말하지 않음");
    later([]); w("docs/LAB2.md", "x\n"); assert.match(run(d, sha), /retry<<\S+\nfalse/, "문서를 새로 만들어도 됨");
    fs.rmSync(path.join(d, "docs/LAB2.md")); g("checkout", "-q", "--", "lab"); w("docs/LAB.md", "2\n"); sha = save("앞 스텝: 문서");
    w("lab/a.txt", "3\n"); assert.match(run(d, sha), /retry<<\S+\nfalse/, "앞 스텝이 이미 고침");
    g("checkout", "-q", "-B", "x", "origin/main"); w("lab/a.txt", "4\n"); sha = save("앞 스텝: 코드만"); w("src/b.txt", "1\n");
    assert.match(run(d, sha), /retry<<\S+\ntrue/, "마지막 스텝은 앞 스텝이 바꾼 파일 때문이어도 말함");
    later(["test/"]); assert.match(run(d, sha), /retry<<\S+\nfalse/, "남은 스텝이 있으면 이번에 바꾼 파일 때문일 때만"); later([]);
    // [면제] 마지막 검사가 받아 주는 이유 줄은 여기서도 받음: 이번 것은 SUMMARY, 앞 스텝 것은 커밋 글. 면제 없는 커밋도 바꿨으면 면제 아님
    g("checkout", "-q", "-B", "y", "origin/main"); w("lab/a.txt", "6\n"); w(".orch/SUMMARY.md", "요약\n\nDocs-Impact: none - 주석 한 줄\n");
    assert.match(run(d, g("rev-parse", "HEAD")), /retry<<\S+\nfalse/, "SUMMARY에 이유를 적음");
    fs.rmSync(path.join(d, ".orch/SUMMARY.md")); sha = save("앞 스텝\n\nDocs-Impact: none - 주석 한 줄"); w("lab/b.txt", "1\n");
    assert.match(run(d, sha), /retry<<\S+\ntrue/); assert.doesNotMatch(run(d, sha), /lab\/a\.txt/, "앞 스텝이 면제한 파일은 빼고 말함");
    fs.rmSync(path.join(d, "lab/b.txt")); w("lab/a.txt", "7\n"); assert.match(run(d, sha), /lab\/a\.txt 변경/, "면제 없이 또 바꿈");
    g("update-ref", "-d", "refs/remotes/origin/main"); w("lab/a.txt", "5\n");
    assert.match(run(d, sha), /retry<<\S+\nfalse/, "기준 갈래를 못 읽으면 막지 않음");
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
test("2.206.0 [빈 값·겹침] laterPaths: 이 스텝과 통과한 스텝은 빼고, 같이 도는 스텝은 넣고, 경로를 안 적은 스텝이 있으면 모름", async () => {
  const { laterPaths } = await import("./core.mjs");
  const plan = { steps: [{ id: 1, paths: ["a/"] }, { id: 2, paths: ["b/", "docs/x.md"] }, { id: 3, paths: ["c/"] }] };
  assert.deepEqual(laterPaths(plan, 1, { 3: 30 }), ["b/", "docs/x.md"]);
  assert.deepEqual(laterPaths(plan, "3", { 1: 10, 2: 20 }), []);
  assert.deepEqual(laterPaths(plan, 1), ["b/", "docs/x.md", "c/"]);
  assert.equal(laterPaths({ steps: [{ id: 1, paths: ["a"] }, { id: 2 }] }, 1), null);
  assert.deepEqual(laterPaths({ steps: [{ id: 1 }, { id: 2 }] }, 1, { 2: 5 }), []);
  for (const v of [null, undefined, {}]) assert.deepEqual(laterPaths(v, 1, null), []);
  const { docsLeft } = await import("./doc-sync.mjs");
  assert.deepEqual(docsLeft({ changed: ["lab/a"], mine: ["lab/a"], rules: undefined, later: [] }), []);
  // 글롭: '겹칠지 모름'이 아니라 실제로 맡을 수 있는지. 전에는 글롭이 하나라도 있으면 모두 맡은 것으로 봐 빠진 문서를 숨겼다(올리기 전 검수 지적)
  const { mayWrite } = await import("./doc-sync.mjs");
  for (const [p, m, want] of [["README.md", "docs/changes/*.json", false], ["src/**/*.test.ts", "DESIGN.md", false], ["docs/changes/2.1.0.json", "docs/changes/*.json", true], ["docs/", "docs/changes/*.json", true], ["docs/changes", "docs/changes/*.json", true],
    ["docs/**", "docs/A.md", true], ["docs/*.md", "docs/changes/*.json", true], ["src/**", "docs/changes/*.json", false], ["**/*.md", "docs/changes/*.json", true], ["docs/A.md", "docs/A.md", true], ["docs/A.md", "docs/B.md", false], ["app/stock/[code]/page.tsx", "docs/A.md", false],
    ["./docs/**", "docs/A.md", true], ["docs/{A,B}.md", "docs/A.md", true], ["docs/?.md", "docs/A.md", true], ["docs//changes", "docs/changes/*.json", true], [".", "docs/changes/*.json", true], ["src/{a,b}.ts", "docs/A.md", false],
    ["lab/x", "lab/**/*.py", true], ["lab/*.py", "lab/**", true], ["docs/A.md", "docs/**/*.json", false], ["lab", "lab/**", true],
    ["src/a", "src/*/x", true], ["lab/alpha", "lab/*/config.py", true], ["docs/pm", "docs/*/A.md", true], ["lab/v1.2", "lab/**/*.py", true], ["app/stock/**", "app/*/page.tsx", true], ["app/stock/", "app/*/page.tsx", true], ["app/x/y/page.tsx", "app/*/page.tsx", false], ["src/ax.ts", "src/**/x.ts", false], ["src/b.ts", "src/**", true], ["src/*/", "src/a/b.ts", true], ["scripts/orch/*.mjs", "scripts/orch/sub/x.mjs", false]]) assert.equal(mayWrite(p, m), want, `${p} · ${m}`);
  const rules = [{ id: "r", when: ["lab/**"], must: ["docs/changes/*.json"], why: "w" }];
  assert.equal(docsLeft({ changed: ["lab/a"], mine: ["lab/a"], rules, later: ["README.md"] }).length, 1);
  assert.equal(docsLeft({ changed: ["lab/a"], mine: ["lab/a"], rules, later: ["docs/changes/"] }).length, 0);
  // 규칙의 except: 문서가 필요 없는 파일(테스트)만 맡은 남은 스텝은 세지 않음. 그 폴더 전체를 맡았으면 셈
  const ex = [{ id: "u", when: ["src/**/*.ts", "src/**/*.tsx"], except: ["**/*.test.ts", "**/*.test.tsx", "src/test/**"], must: ["docs/A.md"], why: "w" }], left = (later, o = {}) => docsLeft({ changed: ["src/A.tsx"], mine: ["src/A.tsx"], rules: ex, later, ...o }).length;
  for (const p of ["src/A.test.tsx", "src/lib/a.test.ts", "src/**/*.test.ts", "src/test/", "e2e/x.py"]) assert.equal(left([p]), 1, p);
  for (const p of ["src/lib/", "src/B.tsx", "src/**"]) assert.equal(left([p]), 0, p);
  assert.equal(left([], { mine: ["src/A.test.tsx"] }), 1, "마지막 스텝이 테스트만 바꿔도 앞 스텝이 빠뜨린 문서를 말함");
  // 다른 보완과 같이 나와도 문서는 문서로 말하고, 고칠 것이 없을 때의 이유 줄을 알려 줌
  for (const t of [CC.docsAlso(["문서 맞춤: x"]), CC.docsPrompt(["문서 맞춤: x"])]) { assert.doesNotMatch(t, /변경 기록의 잘못/); assert.match(t, /문서 맞춤: x/); assert.match(t, /Docs-Impact: none - 이유/); assert.doesNotMatch(t, /SKILL\.md/); }
  // 구조 그림이 꼭 필요한 규칙: 다른 문서만 맡은 스텝이 있어도 말하고, 구조 그림을 콕 집어 말함. 구조 무관 이유가 있으면 나머지 중 하나
  const arch = [{ id: "s", when: ["lab/**"], must: ["docs/HANDOFF.md", "docs/architecture.json"], why: "w" }], ask = (o) => docsLeft({ changed: ["lab/a"], mine: ["lab/a"], rules: arch, later: [], ...o });
  assert.deepEqual(ask({}).map((v) => [v.must, v.arch, v.also]), [[["docs/architecture.json"], true, ["docs/HANDOFF.md"]]]);
  assert.equal(ask({ later: ["docs/HANDOFF.md"] }).length, 1); assert.equal(ask({ later: ["docs/architecture.json"] }).length, 0);
  assert.deepEqual(ask({ commits: [{ msg: "x\n\nArch-Impact: none - 문구", files: ["lab/a"] }] }).map((v) => [v.must, v.arch]), [[["docs/HANDOFF.md", "docs/architecture.json"], undefined]]);
  // 다른 규칙이라도 같은 문서가 필요하면 그 스텝과 충돌할 수 있음
  assert.equal(docsLeft({ changed: ["lab/a"], mine: ["lab/a"], rules: [...arch, { id: "t", when: ["ml/**"], must: ["docs/architecture.json"], why: "w" }], later: ["ml/x.py"] }).length, 0);
  const cc = fs.readFileSync(path.join(here, "case-check.mjs"), "utf8"); assert.equal(cc.match(/\{ fullInCi, related \}\), split, PYTEST_TEXTS\) \+ also\)/g).length, 2);
  assert.match(fs.readFileSync(path.join(here, "main.mjs"), "utf8"), /C\.LATER_PATHS_FILE\), JSON\.stringify\(C\.laterPaths\(run\.plan, step, /, "준비 단계가 실제로 남김");
});
