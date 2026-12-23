import "./orch/test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// deploy.yml '업데이트 세기' 단계를 실제 bash로 돌려 실행 요약이 맞는지 본다 (상황판 2.73.0).
// 계기: 태그 prod-deployed가 없을 때도 요약이 '마지막 배포 이후 업데이트 10개'라고 거짓으로 적었다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, existsSync } from "node:fs";
import { screenChangedResult, changedPaths, parseNameOnlyZ, buildFromHtml, screenFiles, screenCommits, driftMinutes, driftAge, commitTime, DRIFT_FUTURE_SKEW_MS, SCREEN_PATH_RE, COMPARE_FILES_CAP, COMMIT_FILE_PAGES_CAP, COMMIT_FILES_API_CAP, DRIFT_BUDGET_MS, REQUEST_TIMEOUT_MS, nextLink, isGithubApiUrl, ghPage, gh, collectCommitFiles, fileEntriesOk, compareShapeOk, waitForLive, buildMatches } from "./deploy-verify.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";

const yml = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8");

function countScript() {
  const at = yml.indexOf("id: count");
  assert.ok(at > 0, "count 단계가 있어야 함");
  const run = yml.indexOf("run: |", at);
  const end = yml.indexOf("\n      - name:", run);
  return yml.slice(run + "run: |".length, end).split("\n").map((l) => l.replace(/^ {10}/, "")).join("\n");
}

const LEAK = "LEAK-MARKER-/secret/path";

function findRealGit() {
  for (const d of (process.env.PATH ?? "").split(":")) {
    if (!d) continue;
    const p = join(d, "git");
    if (existsSync(p)) return p;
  }
  throw new Error("git을 PATH에서 못 찾음");
}

/** 가짜 git: FAKE_GIT_FAIL이 첫 인자(diff·rev-parse)와 같으면 LEAK을 stderr에 쓰고 128, 아니면 진짜 git에 그대로 넘긴다. */
function makeFakeGitBin() {
  const bin = mkdtempSync(join(tmpdir(), "fakegit-"));
  const file = join(bin, "git");
  writeFileSync(file, `#!/bin/sh\nif [ "$1" = "$FAKE_GIT_FAIL" ]; then echo "${LEAK}" >&2; exit 128; fi\nexec "${findRealGit()}" "$@"\n`);
  chmodSync(file, 0o755);
  return bin;
}

function runCount({ tag, commitsAfterTag = 0, every = "10", force = "false", files = [], base = [], moves = [], after = [], failDiff = false }) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe", maxBuffer: 256 * 1024 * 1024 });
  const ident = ["-c", "user.email=t@t", "-c", "user.name=t"];
  git("init", "-q");
  git(...ident, "commit", "-q", "--allow-empty", "-m", "0");
  if (base.length) {
    for (const f of base) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), "same content"); }
    git("add", "-A");
    git(...ident, "commit", "-q", "-m", "base");
  }
  if (tag) git("tag", "prod-deployed");
  if (moves.length) {
    for (const [from, to] of moves) { mkdirSync(join(dir, to, ".."), { recursive: true }); git("mv", from, to); }
    git(...ident, "commit", "-q", "-m", "move");
  }
  if (after.length) {
    for (const f of after) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), "x"); }
    git("add", "-A");
    git(...ident, "commit", "-q", "-m", "after");
  }
  for (let i = 0; i < commitsAfterTag; i++) git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", String(i + 1));
  for (const f of files) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), "x");
    git("add", f);
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", f);
  }
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(new URL("./deploy-verify.mjs", import.meta.url), join(dir, "scripts", "deploy-verify.mjs"));
  // 2.152.0: deploy-verify.mjs는 시각 읽기를 scripts/orch/iso-time.mjs에서 가져온다(deploy.yml은 저장소 전체를 받음).
  mkdirSync(join(dir, "scripts", "orch"), { recursive: true });
  copyFileSync(new URL("./orch/iso-time.mjs", import.meta.url), join(dir, "scripts", "orch", "iso-time.mjs"));
  copyFileSync(new URL("./orch/github.mjs", import.meta.url), join(dir, "scripts", "orch", "github.mjs"));   // 2.218.0 호출 수 세기
  copyFileSync(new URL("./orch/changed-paths.mjs", import.meta.url), join(dir, "scripts", "orch", "changed-paths.mjs"));   // 2.223.0 옛 경로까지 뽑기(엔진과 한 벌)
  const out = join(dir, "out"), sum = join(dir, "sum");
  writeFileSync(out, ""); writeFileSync(sum, "");
  execFileSync("bash", ["-e", "-c", countScript()], {
    cwd: dir, stdio: "pipe",
    env: {
      ...process.env, EVERY: every, FORCE: force, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum,
      ...(failDiff ? { PATH: `${makeFakeGitBin()}:${process.env.PATH}`, FAKE_GIT_FAIL: "diff" } : {}),
    },
  });
  return { out: readFileSync(out, "utf8"), sum: readFileSync(sum, "utf8") };
}

test("태그가 없으면 첫 배포라고 적고 배포한다", () => {
  const r = runCount({ tag: false });
  assert.match(r.out, /go=true/);
  assert.match(r.sum, /첫 배포/);
  assert.doesNotMatch(r.sum, /마지막 배포 이후 업데이트/);
});

test("태그가 있으면 실제 개수를 적고 기준 미만이면 배포 안 함", () => {
  const r = runCount({ tag: true, commitsAfterTag: 3 });
  assert.match(r.sum, /마지막 배포 이후 업데이트 3개 \/ 기준 10개/);
  assert.doesNotMatch(r.out, /go=true/);
});

test("기준에 닿으면 배포", () => {
  const r = runCount({ tag: true, commitsAfterTag: 2, every: "2" });
  assert.match(r.out, /go=true/);
  assert.match(r.sum, /업데이트 2개 \/ 기준 2개/);
});

// 12-18: 새 화면(2.104.0)을 합쳤는데 '10개마다 배포' 때문에 실제 주소엔 옛 화면이 남았다 (상황판 2.104.5).
test("화면 파일이 바뀌면 개수가 모자라도 바로 배포", () => {
  const r = runCount({ tag: true, files: ["src/components/workspace/OrchPanels.tsx"] });
  assert.match(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: true/);
});

test("엔진·문서만 바뀌면 10개마다 배포 그대로", () => {
  const r = runCount({ tag: true, files: ["scripts/orch/core.mjs", "docs/PM_HANDOFF.md", ".github/workflows/ci.yml"] });
  assert.doesNotMatch(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: false/);
});

test("화면 파일을 문서 폴더로 옮겨도 바로 배포", () => {
  const r = runCount({ tag: true, base: ["public/a.png"], moves: [["public/a.png", "docs/a.png"]] });
  assert.match(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: true/);
});

test("문서 파일을 화면 폴더로 옮기면 바로 배포", () => {
  const r = runCount({ tag: true, base: ["docs/a.png"], moves: [["docs/a.png", "public/a.png"]] });
  assert.match(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: true/);
});

test("문서끼리 옮기면 10개마다 그대로", () => {
  const r = runCount({ tag: true, base: ["docs/a.md"], moves: [["docs/a.md", "docs/b.md"]] });
  assert.doesNotMatch(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: false/);
});

test("한글 이름 화면 파일을 문서 폴더로 옮겨도 바로 배포", () => {
  const r = runCount({ tag: true, base: ["public/그림.png"], moves: [["public/그림.png", "docs/그림.png"]] });
  assert.match(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: true/);
});

test("한글 이름 문서끼리 옮기면 10개마다 그대로", () => {
  const r = runCount({ tag: true, base: ["docs/그림.md"], moves: [["docs/그림.md", "docs/그림2.md"]] });
  assert.doesNotMatch(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: false/);
});

test("경로 출력이 1MiB를 넘어도 화면 변경을 놓치지 않음", () => {
  const dirName = "d".repeat(100);
  const docs = Array.from({ length: 6000 }, (_, i) => `docs/${dirName}/${String(i).padStart(6, "0")}${"f".repeat(94)}.md`);
  const r = runCount({ tag: true, after: [...docs, "src/z.ts"] });
  assert.match(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: true/);
});

test("태그가 있는데 마지막 배포와 비교(git diff)가 실패하면 화면 변경 true로 배포", () => {
  const r = runCount({ tag: true, commitsAfterTag: 3, failDiff: true });
  assert.match(r.out, /go=true/);
  assert.match(r.sum, /화면 변경: true/);
  assert.match(r.sum, /마지막 배포 이후 업데이트 3개/);
});

test("screenChangedResult 판정", () => {
  assert.equal(screenChangedResult({ tag: "present", files: [] }), "false");
  assert.equal(screenChangedResult({ tag: "present", files: ["src/a.ts"] }), "true");
  assert.equal(screenChangedResult({ tag: "present", files: null }), "true");
  assert.equal(screenChangedResult({ tag: "missing", files: null }), "true");
  assert.equal(screenChangedResult({ tag: "unknown", files: null }), "true");
});

// screen-changed를 자식 프로세스로 직접 실행. failOn: 가짜 git이 실패시킬 첫 인자(없으면 진짜 git).
function runCli({ tag, files = [], failOn }) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-cli-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  const ident = ["-c", "user.email=t@t", "-c", "user.name=t"];
  git("init", "-q");
  git(...ident, "commit", "-q", "--allow-empty", "-m", "0");
  if (tag) git("tag", "prod-deployed");
  for (const f of files) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), "x");
    git("add", f);
    git(...ident, "commit", "-q", "-m", f);
  }
  const script = fileURLToPath(new URL("./deploy-verify.mjs", import.meta.url));
  const env = { ...process.env };
  if (failOn) { env.PATH = `${makeFakeGitBin()}:${process.env.PATH}`; env.FAKE_GIT_FAIL = failOn; }
  const r = spawnSync("node", [script, "screen-changed"], { cwd: dir, env, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const WARN = "::warning::화면 변경을 확인하지 못해 배포합니다(마지막 배포와 비교 실패)";

test("CLI: 태그 없음 → true, 경고 없음", () => {
  const r = runCli({ tag: false });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "true");
  assert.doesNotMatch(r.stderr, /::warning::/);
});

for (const [name, failOn] of [["태그 확인 실패", "rev-parse"], ["diff 실패", "diff"]]) {
  test(`CLI: ${name} → true + 경고 한 줄, 오류 원문 안 샘`, () => {
    const r = runCli({ tag: true, files: ["docs/a.md"], failOn });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "true");
    assert.equal(r.stderr.trim(), WARN);
    assert.equal(r.stderr.trim().split("\n").length, 1);
    assert.ok(!r.stdout.includes(LEAK) && !r.stderr.includes(LEAK));
  });
}

test("CLI: 태그 있음 + 문서만 바뀜 → false, 경고 없음", () => {
  const r = runCli({ tag: true, files: ["docs/a.md"] });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "false");
  assert.doesNotMatch(r.stderr, /::warning::/);
});

test("CLI: 태그 있음 + 화면 파일 바뀜 → true, 경고 없음", () => {
  const r = runCli({ tag: true, files: ["src/a.ts"] });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "true");
  assert.doesNotMatch(r.stderr, /::warning::/);
});

test("changedPaths·parseNameOnlyZ", () => {
  const rename = { filename: "docs/a.png", previous_filename: "public/a.png", status: "renamed" };
  assert.deepEqual(changedPaths([rename, { filename: "src/x.ts" }]), ["docs/a.png", "public/a.png", "src/x.ts"]);
  assert.deepEqual(changedPaths(undefined), []);
  assert.deepEqual(changedPaths(null), []);
  assert.deepEqual(screenFiles(changedPaths([rename])), ["public/a.png"]);
  assert.deepEqual(parseNameOnlyZ("public/그림.png\0docs/그림.png\0"), ["public/그림.png", "docs/그림.png"]);
  assert.deepEqual(parseNameOnlyZ(""), []);
  assert.deepEqual(parseNameOnlyZ(null), []);
  assert.deepEqual(parseNameOnlyZ(undefined), []);
});

test("화면 파일 목록", () => {
  assert.deepEqual(screenFiles(["src/app/page.tsx", "public/a.png", "package.json", "next.config.mjs", "scripts/x.mjs", "docs/a.md", "src2/x"]), ["src/app/page.tsx", "public/a.png", "package.json", "next.config.mjs"]);
  assert.ok(!SCREEN_PATH_RE.test(".github/workflows/deploy.yml"));
  // 프로젝트 등록부는 상황판 빌드에 묶인다 (Codex 지적)
  assert.ok(SCREEN_PATH_RE.test("docs/projects.json"));
  assert.ok(!SCREEN_PATH_RE.test("docs/projects.json.bak"));
});

test("src/ 밖에서 화면 빌드에 들어가는 파일은 모두 화면 파일로 본다 (빌드 입력 전수)", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const { join, resolve, relative, dirname } = await import("node:path");
  const root = resolve(new URL("..", import.meta.url).pathname);
  const outside = new Set();
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(ts|tsx|mjs|js|css)$/.test(n)) continue;
      for (const m of readFileSync(p, "utf8").matchAll(/(?:from|import\()\s*["'](\.{1,2}\/[^"']+)["']/g)) {
        const rel = relative(root, resolve(dirname(p), m[1])).replace(/\\/g, "/");
        if (!rel.startsWith("src/")) outside.add(rel);
      }
    }
  };
  walk(join(root, "src"));
  // 2.196.0: next.config.mjs도 빌드 때 파일을 읽어 화면에 넣는다(패치노트 docs/changes) — src/만 따라가면 못 본다.
  for (const m of readFileSync(join(root, "next.config.mjs"), "utf8").matchAll(/from\s*["']\.\/([^"']+)["']/g)) outside.add(m[1]);
  assert.ok(outside.has("scripts/orch/changes.mjs"), "next.config가 읽는 모듈");
  for (const n of readdirSync(join(root, "docs/changes")).filter((f) => f.endsWith(".json"))) outside.add(`docs/changes/${n}`);
  assert.ok(!SCREEN_PATH_RE.test("docs/changes/README.md"));
  assert.ok(outside.has("docs/projects.json"), "지금 알려진 바깥 빌드 입력");
  for (const f of outside) assert.ok(SCREEN_PATH_RE.test(f), `${f}가 화면 빌드에 들어가는데 SCREEN_PATH_RE에 없음`);
});

test("실제 주소 HTML에서 빌드 커밋 읽기", () => {
  assert.equal(buildFromHtml('<head><meta name="orch-build" content="66fc05f0123456789abcdef0123456789abcdef0"/></head>'), "66fc05f0123456789abcdef0123456789abcdef0");
  assert.equal(buildFromHtml('<meta content="abc1234" name="orch-build">'), "abc1234");
  assert.equal(buildFromHtml('<meta name="orch-build" content="local">'), null);
  assert.equal(buildFromHtml("<head></head>"), null);
});

test("남은 화면 변경이 몇 분째인지", () => {
  const now = Date.parse("2026-12-18T09:00:00Z");
  assert.equal(driftMinutes([{ date: "2026-12-18T08:00:00Z" }, { date: "2026-12-18T08:45:00Z" }], now), 60);
  assert.equal(driftMinutes([], now), null);
});

test("배포 뒤 실제 주소 확인과 매일 어긋남 확인이 연결돼 있다", () => {
  assert.match(yml, /name: Verify live site[\s\S]*deploy-verify\.mjs wait/);
  assert.match(yml, /issues: write/);
  const health = readFileSync(new URL("../.github/workflows/health.yml", import.meta.url), "utf8");
  assert.match(health, /deploy-verify\.mjs drift/);
  const layout = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /"orch-build": process\.env\.VERCEL_GIT_COMMIT_SHA/);
});

test("유예 시간은 화면을 바꾼 커밋 시각으로만 잰다 (Codex 지적)", () => {
  const now = Date.parse("2026-12-18T09:00:00Z");
  const pending = [
    { date: "2026-12-18T07:00:00Z", files: ["docs/PM_HANDOFF.md"] },
    { date: "2026-12-18T08:59:00Z", files: ["src/app/page.tsx"] },
  ];
  assert.equal(driftMinutes(screenCommits(pending), now), 1);
  assert.equal(driftMinutes(screenCommits([{ date: "2026-12-18T07:00:00Z", files: ["scripts/x.mjs"] }]), now), null);
});

test("밀린 커밋이 100개를 넘어 화면 커밋을 못 봐도 '다 배포됨'으로 닫지 않는다 (Codex 지적)", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  // 오래된 화면 커밋 1개 + 문서 커밋 100개: 파일을 본 건 최근 100개(문서)뿐
  const listed = [{ date: "2026-12-18T08:00:00Z" }];
  const inspected = [];
  for (let i = 0; i < 100; i++) {
    const d = new Date(Date.parse("2026-12-18T09:00:00Z") + i * 60000).toISOString();
    listed.push({ date: d });
    inspected.push({ date: d, files: ["docs/x.md"] });
  }
  const age = driftAge({ changedCount: 1, inspected, listed, total: 101, now });
  assert.equal(age.stale, true);
  assert.equal(age.truncated, true);
  assert.ok(age.mins >= 120, `최소 나이는 본 커밋 중 가장 오래된 것 기준: ${age.mins}`);
  assert.equal(age.mins, 240); // 파일을 안 본 커밋은 08:00 하나뿐 → 그 커밋의 나이가 증명되는 최소값
  // 나이를 아예 모르면 "모름"으로 경고
  const unknown = driftAge({ changedCount: 2, inspected: [], listed: [], total: 0, now });
  assert.equal(unknown.stale, true);
  assert.equal(unknown.unknown, true);
  // 화면 변경 없으면 정상, 30분 안이면 기다림
  assert.equal(driftAge({ changedCount: 0, inspected: [], now }).stale, false);
  const fresh = driftAge({ changedCount: 1, inspected: [{ date: "2026-12-18T11:50:00Z", files: ["src/a.tsx"] }], total: 1, now });
  assert.equal(fresh.stale, false);
  assert.equal(fresh.mins, 10);
});

test("비교 파일 목록이 300개 상한에 닿으면 '다 배포됨'으로 닫지 않는다 (Codex 지적)", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  assert.equal(COMPARE_FILES_CAP, 300);
  // 파일 목록은 잘렸고(화면 파일 안 보임) 커밋도 다 못 봄 → 모름으로 경고
  const docs = Array.from({ length: 100 }, (_, i) => ({ date: new Date(now - (100 - i) * 60000).toISOString(), files: ["docs/x.md"] }));
  const blind = driftAge({ changedCount: 0, inspected: docs, listed: docs, total: 150, filesCapped: true, now });
  assert.equal(blind.stale, true);
  assert.equal(blind.unknown, true);
  // 잘렸지만 커밋을 다 봤고 화면 커밋이 있으면 그 커밋 시각으로 잼
  const seen = [...docs.slice(0, 99), { date: new Date(now - 40 * 60000).toISOString(), files: ["src/a.tsx"] }];
  const found = driftAge({ changedCount: 0, inspected: seen, listed: seen, total: 100, filesCapped: true, now });
  assert.equal(found.stale, true);
  assert.equal(found.mins, 40);
  // 잘렸지만 커밋을 다 봤고 화면 커밋이 없으면 정상
  assert.equal(driftAge({ changedCount: 0, inspected: docs, listed: docs, total: 100, filesCapped: true, now }).stale, false);
});

test("drift는 파일 목록이 잘렸을 때 커밋별 파일을 보고 driftAge에 알려 준다", () => {
  const src = readFileSync(new URL("./deploy-verify.mjs", import.meta.url), "utf8");
  assert.match(src, /filesCapped = cmpFiles\.length >= COMPARE_FILES_CAP/);
  assert.match(src, /if \(changed\.length \|\| filesCapped\)/);
  assert.match(src, /driftAge\(\{[^}]*filesCapped/);
});

// 2.104.8: 커밋 하나가 파일 300개를 넘으면 'Get a commit' API가 첫 페이지만 줘서 뒤쪽 화면 파일을 놓쳤다.
test("nextLink: Link 헤더에서 rel=\"next\" 주소만 뽑는다", () => {
  assert.equal(nextLink('<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"'), "https://api.github.com/x?page=2");
  assert.equal(nextLink('<https://api.github.com/x?page=1>; rel="first", <https://api.github.com/x?page=5>; rel="last"'), null);
  assert.equal(nextLink(null), null);
  assert.equal(nextLink(""), null);
});

// 2.126.1: 깨진 Link 헤더를 '다음 페이지 없음'(null)으로 읽어 커밋을 끝까지 봤다고 쳤다 → 깨졌으면 던진다.
const LK2 = "https://api.github.com/x?page=2";
const LK5 = "https://api.github.com/x?page=5";
test("nextLink 경우표: 정상 Link는 null 또는 next URL(순서 무관)", () => {
  const ok = [
    [null, null],
    [undefined, null],
    ["", null],
    ['<https://api.github.com/x?page=1>; rel="first", <https://api.github.com/x?page=5>; rel="last"', null],
    [`<${LK2}>; rel="next"`, LK2],
    [`<${LK2}>; rel=next`, LK2],
    [`<${LK2}>; rel="prev next"`, LK2],
    [`<${LK2}>; rel="next", <${LK5}>; rel="last"`, LK2],
    [`<${LK5}>; rel="last", <${LK2}>; rel="next"`, LK2],
    [`<https://api.github.com/x?page=1>; rel="first", <${LK2}>; rel="next"`, LK2],
    [`< ${LK2} >; rel="next"`, LK2],
  ];
  for (const [h, want] of ok) assert.equal(nextLink(h), want, String(h));
});

test("nextLink 경우표: 깨진 Link 헤더는 던진다", () => {
  const broken = [
    '<>; rel="next"',
    '<   >; rel="next"',
    `${LK2}; rel="next"`,
    `<${LK2}; rel="next"`,
    "garbage",
    `<${LK5}>; rel="last",`,
    "   ",
    `<${LK2}>; rel="next", <https://api.github.com/x?page=3>; rel="next"`,
    `<${LK2}>;`,
    `<${LK2}>; title="x"`,
    `<${LK2}>; rel=`,
    `<${LK2}>; rel="`,
    `<${LK2}>; rel="next`,
    `<${LK2}>; rel=""`,
    `<${LK2}>; rel="next", garbage`,
    `garbage, <${LK2}>; rel="next"`,
    `<${LK5}>; rel="last", <${LK2}>; rel=`,
    `<${LK2}>; rel=, <${LK5}>; rel="last"`,
  ];
  for (const h of broken) {
    assert.throws(() => nextLink(h), (e) => e instanceof Error && /깨진 Link 헤더/.test(e.message) && !e.message.includes("api.github.com") && !e.message.includes("garbage"), JSON.stringify(h));
  }
});

// 수정 1회차(Codex): 끝 따옴표만 보고 `rel="next"junk"`를 받아들인 뒤 next가 아니라며 null을 돌려줬다.
const BAD_QUOTE_RELS = [
  `<${LK2}>; rel="next"junk"`,
  `<${LK2}>; rel="next" "last"`,
  `<${LK2}>; rel="ne"xt"`,
  `<${LK2}>; rel=""next""`,
  `<${LK2}>; rel="next"x`,
  `<${LK2}>; rel=next"`,
  `<${LK2}>; rel=ne"xt`,
  `<${LK2}>; rel=next junk`,
  `<${LK2}>; rel="next\\"`,
  `<${LK2}>; rel='next'`,
  `<${LK2}>; rel="'next'"`,
  `<${LK2}>; rel="next"; title="x`,
  `<${LK2}>; title="x"y"; rel="next"`,
  `<${LK2}>; rel="last"; rel="next"`,
  `<${LK2}>; rel="next"; rel="last"`,
  `<${LK2}>; "rel"="next"`,
];
test("nextLink 경우표: 따옴표가 섞이거나 매개변수가 깨진 rel은 던진다", () => {
  const isBroken = (e) => e instanceof Error && /깨진 Link 헤더/.test(e.message) && !e.message.includes("api.github.com") && !e.message.includes("junk");
  for (const h of BAD_QUOTE_RELS) {
    assert.throws(() => nextLink(h), isBroken, JSON.stringify(h));
    // 정상 next·last 앞/뒤 어디에 붙어도 던진다
    const bad = h.replace(LK2, "https://api.github.com/x?page=3");
    for (const combo of [`${bad}, <${LK5}>; rel="last"`, `<${LK5}>; rel="last", ${bad}`, `<${LK2}>; rel="next", ${bad}`, `${bad}, <${LK2}>; rel="next"`]) {
      assert.throws(() => nextLink(combo), isBroken, JSON.stringify(combo));
    }
  }
});
test("nextLink 경우표: 따옴표 검사를 더해도 정상 변형은 그대로 읽는다", () => {
  const ok = [
    [`<${LK2}>; rel=next`, LK2],
    [`<${LK2}>; rel="prev next"`, LK2],
    [`<${LK2}>; rel = "next"`, LK2],
    [`<${LK2}>; rel="next";`, LK2],
    [`<${LK2}>; rel="next"; title="a b"`, LK2],
    [`<${LK2}>; title="a b"; rel="next"`, LK2],
    [`<${LK2}>; REL="NEXT"`, LK2],
    [`<${LK2}>;rel="next",<${LK5}>;rel="last"`, LK2],
    [`<${LK5}>; rel="last"; title="z"`, null],
  ];
  for (const [h, want] of ok) assert.equal(nextLink(h), want, h);
});
test("nextLink 경우표(2.126.3): 빈 주소·겹친 관계 이름은 rel 종류와 상관없이 던진다", () => {
  const P1 = "https://api.github.com/x?page=1";
  const P3 = "https://api.github.com/x?page=3";
  const P6 = "https://api.github.com/x?page=6";
  const throwing = [
    '<>; rel="last"',
    '<   >; rel="first"',
    '<>; rel="prev"',
    `<${LK2}>; rel="next", <>; rel="last"`,
    `<>; rel="last", <${LK2}>; rel="next"`,
    `<${P1}>; rel="first", <>; rel="last"`,
    `<${LK2}>; rel="next next"`,
    `<${LK2}>; rel="NEXT next"`,
    `<${LK5}>; rel="last last"`,
    `<${LK2}>; rel="prev next prev"`,
    `<${LK5}>; rel="last", <${P6}>; rel="last"`,
    `<${P1}>; rel="first", <${P1}>; rel="FIRST"`,
    `<${LK2}>; rel="prev next", <${P3}>; rel="next"`,
  ];
  for (const h of throwing) {
    assert.throws(() => nextLink(h), (e) => e instanceof Error && /깨진 Link 헤더/.test(e.message) && !e.message.includes("api.github.com"), JSON.stringify(h));
  }
});
test("collectCommitFiles+ghPage(2.126.3): 빈 주소·겹친 관계 이름 Link는 failed:true, 요청 1회", async () => {
  for (const link of ['<>; rel="last"', `<${LK2}>; rel="next next"`, `<${LK5}>; rel="last", <https://api.github.com/x?page=6>; rel="last"`]) {
    const c = { n: 0 };
    const fetchImpl = async () => { c.n++; return { ok: true, status: 200, headers: { get: (h) => (h.toLowerCase() === "link" ? link : null) }, json: async () => ({ files: [{ filename: "docs/a.md" }] }) }; };
    await assert.rejects(ghPage("/repos/o/r/commits/abc", { fetchImpl, token: "test-token" }), /깨진 Link 헤더/, link);
    c.n = 0;
    const r = await collectCommitFiles((u, t) => ghPage(u ?? "/repos/o/r/commits/abc", { fetchImpl, token: "test-token", timeoutMs: t }).then((p) => ({ files: p.json.files, next: p.next })));
    assert.equal(c.n, 1, link);
    assert.deepEqual(r, { files: [], complete: false, failed: true }, link);
  }
});
test("collectCommitFiles+ghPage: 따옴표 섞인 rel(Link)은 failed:true, 요청 1회", async () => {
  for (const link of [`<${LK2}>; rel="next"junk"`, `<${LK2}>; rel="next" "last"`, `<${LK2}>; rel="last"; rel="next"`]) {
    const c = { n: 0 };
    const fetchImpl = async () => { c.n++; return { ok: true, status: 200, headers: { get: (h) => (h.toLowerCase() === "link" ? link : null) }, json: async () => ({ files: [{ filename: "docs/a.md" }] }) }; };
    await assert.rejects(ghPage("/repos/o/r/commits/abc", { fetchImpl, token: "test-token" }), /깨진 Link 헤더/, link);
    c.n = 0;
    const r = await collectCommitFiles((u, t) => ghPage(u ?? "/repos/o/r/commits/abc", { fetchImpl, token: "test-token", timeoutMs: t }).then((p) => ({ files: p.json.files, next: p.next })));
    assert.equal(c.n, 1, link);
    // ghPage가 던지므로 그 페이지 파일은 담기지 않고 조회 실패로 끝난다
    assert.deepEqual(r, { files: [], complete: false, failed: true }, link);
  }
});

test("isGithubApiUrl: https://api.github.com 주소(사용자정보 없음)만 허용", () => {
  assert.equal(isGithubApiUrl("https://api.github.com/repos/o/r/commits/x?page=2"), true);
  for (const u of ["http://api.github.com/x", "https://evil.example/x", "https://api.github.com.evil.example/x", "https://api.github.com@evil.example/x", "https://user@api.github.com/x", "https://user:pw@api.github.com/x", "not a url"]) {
    assert.equal(isGithubApiUrl(u), false, u);
  }
});

test("ghPage: 허용 안 된 주소는 요청 전에 거부하고, 정상 주소는 타임아웃·리다이렉트 금지로 한 번 부른다", async () => {
  let calls = 0;
  const seen = [];
  const fetchImpl = async (url, init) => {
    calls++;
    seen.push({ url, init });
    return { ok: true, status: 200, headers: { get: (h) => (h.toLowerCase() === "link" ? '<https://api.github.com/x?page=3>; rel="next"' : null) }, json: async () => ({ files: [] }) };
  };
  for (const u of ["https://evil.example/x", "http://api.github.com/x", "https://user@api.github.com/x", "https://user:pw@api.github.com/x"]) {
    await assert.rejects(ghPage(u, { fetchImpl, token: "test-token" }), undefined, u);
  }
  assert.equal(calls, 0);
  const r = await ghPage("https://api.github.com/x?page=2", { fetchImpl, token: "test-token" });
  assert.equal(calls, 1);
  assert.equal(seen[0].url, "https://api.github.com/x?page=2");
  assert.equal(seen[0].init.headers.authorization, "Bearer test-token");
  assert.ok(seen[0].init.signal, "signal이 있어야 함");
  assert.equal(seen[0].init.redirect, "error");
  assert.equal(r.next, "https://api.github.com/x?page=3");
  assert.deepEqual(r.json, { files: [] });
  // 경로는 api.github.com 뒤에 붙인다
  await ghPage("/repos/o/r/commits/abc", { fetchImpl, token: "test-token" });
  assert.equal(seen[1].url, "https://api.github.com/repos/o/r/commits/abc");
  // 실패 응답은 던진다
  const bad = async () => ({ ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) });
  await assert.rejects(ghPage("/x", { fetchImpl: bad, token: "test-token" }), /GitHub 404 \/x/);
});

const linkFetch = (link, counter) => async () => { counter.n++; return { ok: true, status: 200, headers: { get: (h) => (h.toLowerCase() === "link" ? link : null) }, json: async () => ({ files: [] }) }; };
test('ghPage: 깨진 Link(<>; rel="next")는 reject하고 fetch는 1회', async () => {
  const c = { n: 0 };
  await assert.rejects(ghPage("/repos/o/r/commits/abc", { fetchImpl: linkFetch('<>; rel="next"', c), token: "test-token" }), /깨진 Link 헤더/);
  assert.equal(c.n, 1);
});
test("ghPage: 잘린 rel(<URL>; rel=)은 reject하고 fetch는 1회", async () => {
  const c = { n: 0 };
  await assert.rejects(ghPage("/repos/o/r/commits/abc", { fetchImpl: linkFetch("<https://api.github.com/x?page=2>; rel=", c), token: "test-token" }), /깨진 Link 헤더/);
  assert.equal(c.n, 1);
});

const docsItems = (n, prefix = "docs/d") => Array.from({ length: n }, (_, i) => ({ filename: `${prefix}${i}.md` }));

test("collectCommitFiles: 다음 페이지까지 따라가 화면 파일을 찾는다", async () => {
  const pages = [{ files: docsItems(300), next: "https://api.github.com/x?page=2" }, { files: [{ filename: "src/a.tsx" }], next: null }];
  const asked = [];
  const r = await collectCommitFiles(async (u) => { asked.push(u); return pages[asked.length - 1]; });
  assert.deepEqual(asked, [null, "https://api.github.com/x?page=2"]);
  assert.equal(r.complete, true);
  assert.ok(r.files.includes("src/a.tsx"));
  assert.equal(r.files.length, 301);
  // 한 페이지(next 없음)
  let n = 0;
  const one = await collectCommitFiles(async () => { n++; return { files: [{ filename: "docs/a.md" }], next: null }; });
  assert.equal(n, 1);
  assert.equal(one.complete, true);
  assert.deepEqual(one.files, ["docs/a.md"]);
});

test("collectCommitFiles: 페이지 상한·예외·되풀이 next에서는 complete:false", async () => {
  assert.equal(COMMIT_FILE_PAGES_CAP, 10);
  let n = 0;
  const endless = await collectCommitFiles(async () => { n++; return { files: docsItems(300), next: `https://api.github.com/x?page=${n + 1}` }; });
  assert.equal(n, 10);
  assert.equal(endless.complete, false);

  n = 0;
  const broken = await collectCommitFiles(async () => { n++; if (n === 2) throw new Error("timeout"); return { files: [{ filename: "docs/p1.md" }], next: "https://api.github.com/x?page=2" }; });
  assert.equal(broken.complete, false);
  assert.deepEqual(broken.files, ["docs/p1.md"]);

  n = 0;
  const loop = await collectCommitFiles(async () => { n++; return { files: [{ filename: "docs/a.md" }], next: "https://api.github.com/x?page=2" }; });
  assert.equal(n, 2);
  assert.equal(loop.complete, false);
});

test("collectCommitFiles: 파일 항목 3,000개에 닿으면 next가 없어도 닫지 않는다 (항목 수 기준)", async () => {
  assert.equal(COMMIT_FILES_API_CAP, 3000);
  const capped = await collectCommitFiles(async () => ({ files: docsItems(3000), next: null }));
  assert.equal(capped.complete, false);
  assert.equal(capped.files.length, 3000);
  const under = await collectCommitFiles(async () => ({ files: docsItems(2999), next: null }));
  assert.equal(under.complete, true);
  const renames = Array.from({ length: 2000 }, (_, i) => ({ filename: `docs/n${i}.md`, previous_filename: `docs/o${i}.md` }));
  const moved = await collectCommitFiles(async () => ({ files: renames, next: null }));
  assert.equal(moved.files.length, 4000);
  assert.equal(moved.complete, true);
});

test("collectCommitFiles: 시간 예산이 다 되면 더 부르지 않는다", async () => {
  let n = 0;
  const late = await collectCommitFiles(async () => { n++; return { files: [{ filename: "src/a.tsx" }], next: null }; }, { now: () => 1000, deadline: 500 });
  assert.equal(n, 0);
  assert.deepEqual(late, { files: [], complete: false, failed: true });

  n = 0;
  let t = 0;
  const clock = () => { const v = t; t = 1000; return v; };
  const mid = await collectCommitFiles(async () => { n++; return { files: [{ filename: "docs/p1.md" }], next: "https://api.github.com/x?page=2" }; }, { now: clock, deadline: 500 });
  assert.equal(n, 1);
  assert.deepEqual(mid.files, ["docs/p1.md"]);
  assert.equal(mid.complete, false);
  assert.equal(mid.failed, true);
});

test("collectCommitFiles: 응답 뒤 마감이 지나면 next가 없어도 complete:false·failed:true", async () => {
  const seq = (...vals) => { let i = 0; return () => vals[Math.min(i++, vals.length - 1)]; };
  let n = 0;
  const page = async () => { n++; return { files: [{ filename: "src/a.tsx" }, { filename: "docs/b.png", previous_filename: "public/b.png", status: "renamed" }], next: null }; };
  // ① 요청 전 499 < 500, 응답 뒤 501
  const after = await collectCommitFiles(page, { now: seq(499, 501), deadline: 500 });
  assert.equal(n, 1);
  assert.deepEqual(after, { files: ["src/a.tsx", "docs/b.png", "public/b.png"], complete: false, failed: true });
  // ③ 응답 뒤 시계가 마감과 같음
  n = 0;
  const equal = await collectCommitFiles(page, { now: seq(499, 500), deadline: 500 });
  assert.equal(n, 1);
  assert.deepEqual(equal, { files: ["src/a.tsx", "docs/b.png", "public/b.png"], complete: false, failed: true });
  // 응답 뒤에도 마감 안이면 기존처럼 complete:true(failed 없음)
  n = 0;
  const inTime = await collectCommitFiles(page, { now: seq(498, 499), deadline: 500 });
  assert.deepEqual(inTime, { files: ["src/a.tsx", "docs/b.png", "public/b.png"], complete: true });
});

test("collectCommitFiles: 응답 뒤 마감이면 next가 있어도 더 요청하지 않는다", async () => {
  const seq = (...vals) => { let i = 0; return () => vals[Math.min(i++, vals.length - 1)]; };
  let n = 0;
  const r = await collectCommitFiles(async () => { n++; return { files: [{ filename: "docs/p1.md" }], next: "https://api.github.com/x?page=2" }; }, { now: seq(499, 501, 0, 0), deadline: 500 });
  assert.equal(n, 1);
  assert.deepEqual(r, { files: ["docs/p1.md"], complete: false, failed: true });
});

test("collectCommitFiles: 요청 제한 시간은 남은 시간과 20000 중 작은 값", async () => {
  const limits = [];
  await collectCommitFiles(async (_u, t) => { limits.push(t); return { files: [], next: null }; }, { now: () => 0, deadline: 700 });
  assert.deepEqual(limits, [700]);
  limits.length = 0;
  await collectCommitFiles(async (_u, t) => { limits.push(t); return { files: [], next: null }; });
  assert.deepEqual(limits, [REQUEST_TIMEOUT_MS]);
  assert.equal(REQUEST_TIMEOUT_MS, 20000);
  // 두 페이지: 첫 요청 때 남은 30000 → 20000, 둘째 요청 때 남은 5000 → 5000
  limits.length = 0;
  let t = 0;
  const pages = [{ files: [{ filename: "docs/a.md" }], next: "https://api.github.com/x?page=2" }, { files: [{ filename: "src/b.tsx" }], next: null }];
  const r = await collectCommitFiles(async (_u, lim) => { limits.push(lim); const p = pages[limits.length - 1]; t += limits.length === 1 ? 25000 : 1000; return p; }, { now: () => t, deadline: 30000 });
  assert.deepEqual(limits, [20000, 5000]);
  assert.deepEqual(r, { files: ["docs/a.md", "src/b.tsx"], complete: true });
});

test("collectCommitFiles: NaN 마감은 요청 없이 failed:true", async () => {
  let n = 0;
  const r = await collectCommitFiles(async () => { n++; return { files: [], next: null }; }, { now: () => 0, deadline: NaN });
  assert.equal(n, 0);
  assert.deepEqual(r, { files: [], complete: false, failed: true });
  // 시계가 NaN을 돌려줘도 마감으로 본다
  n = 0;
  const r2 = await collectCommitFiles(async () => { n++; return { files: [], next: null }; }, { now: () => NaN, deadline: 500 });
  assert.equal(n, 0);
  assert.deepEqual(r2, { files: [], complete: false, failed: true });
});

test("collectCommitFiles: 조회 실패(시간 초과 예외)는 failed:true, 예외 안 던짐", async () => {
  const timeout = () => { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; return e; };
  const first = await collectCommitFiles(async () => { throw timeout(); });
  assert.deepEqual(first, { files: [], complete: false, failed: true });
  let n = 0;
  const second = await collectCommitFiles(async () => { n++; if (n === 2) throw timeout(); return { files: [{ filename: "docs/p1.md" }], next: "https://api.github.com/x?page=2" }; });
  assert.equal(n, 2);
  assert.deepEqual(second, { files: ["docs/p1.md"], complete: false, failed: true });
});

test("collectCommitFiles: 구조 한계(페이지 상한·3000개·되풀이 next)에는 failed가 없다", async () => {
  let n = 0;
  const endless = await collectCommitFiles(async () => { n++; return { files: [{ filename: `docs/p${n}.md` }], next: `https://api.github.com/x?page=${n + 1}` }; });
  assert.equal(n, COMMIT_FILE_PAGES_CAP);
  assert.equal(endless.complete, false);
  assert.equal("failed" in endless, false);
  const capped = await collectCommitFiles(async () => ({ files: docsItems(3000), next: null }));
  assert.equal(capped.complete, false);
  assert.equal("failed" in capped, false);
  n = 0;
  const loop = await collectCommitFiles(async () => { n++; return { files: [{ filename: "docs/a.md" }], next: "https://api.github.com/x?page=2" }; });
  assert.equal(n, 2);
  assert.deepEqual(loop, { files: ["docs/a.md", "docs/a.md"], complete: false });
  // 깨진 항목은 기존처럼 malformed만
  assert.deepEqual(await collectCommitFiles(async () => ({ files: [{}], next: null })), { files: [], complete: false, malformed: true });
});

// 2.126.1: next가 빈 문자열이면 `!nx`로 마지막 페이지로 쳐서 끝까지 봤다고 했다.
test('collectCommitFiles: 깨진 next(""·"  "·0·false·{}·[]·숫자)는 failed:true, 1회만 요청', async () => {
  for (const bad of ["", "  ", 0, false, {}, [], 42]) {
    let n = 0;
    const r = await collectCommitFiles(async () => { n++; return { files: [{ filename: "docs/a.md" }], next: bad }; });
    assert.equal(n, 1, JSON.stringify(bad));
    assert.deepEqual(r, { files: ["docs/a.md"], complete: false, failed: true }, JSON.stringify(bad));
  }
});
test("collectCommitFiles: next가 undefined·null이면 마지막 페이지(complete:true)", async () => {
  let n = 0;
  const u = await collectCommitFiles(async () => { n++; return { files: [{ filename: "docs/a.md" }] }; });
  assert.equal(n, 1);
  assert.deepEqual(u, { files: ["docs/a.md"], complete: true });
  const nl = await collectCommitFiles(async () => ({ files: [{ filename: "docs/a.md" }], next: null }));
  assert.deepEqual(nl, { files: ["docs/a.md"], complete: true });
});
test("collectCommitFiles: 공백 뺀 길이 1 이상인 next는 따라간다", async () => {
  const asked = [];
  const pages = [{ files: [{ filename: "docs/a.md" }], next: "a" }, { files: [{ filename: "src/b.tsx" }], next: null }];
  const r = await collectCommitFiles(async (u) => { asked.push(u); return pages[asked.length - 1]; });
  assert.deepEqual(asked, [null, "a"]);
  assert.deepEqual(r, { files: ["docs/a.md", "src/b.tsx"], complete: true });
});
test("collectCommitFiles: 첫 페이지 정상 next 뒤 둘째 페이지 next가 깨지면 failed:true", async () => {
  let n = 0;
  const r = await collectCommitFiles(async () => { n++; return { files: [{ filename: `docs/p${n}.md` }], next: n === 1 ? "https://api.github.com/x?page=2" : "" }; });
  assert.equal(n, 2);
  assert.deepEqual(r, { files: ["docs/p1.md", "docs/p2.md"], complete: false, failed: true });
});

// abort 신호가 올 때까지 멈추는 가짜 fetch(신호가 없으면 영원히 멈춤 → 테스트가 2초 경주에서 진다).
const hangingFetch = (calls) => (url, init = {}) => { calls.push({ url, init }); return new Promise((_, reject) => {
  const s = init.signal;
  if (!s) return;
  if (s.aborted) reject(s.reason); else s.addEventListener("abort", () => reject(s.reason), { once: true });
}); };
const within = (p, ms) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${ms}ms 안에 안 끝남`)), ms); })]).finally(() => clearTimeout(t)); };

test("ghPage: 요청 제한 시간(timeoutMs)이 지나면 중단하고, 0·NaN이면 요청하지 않는다", async () => {
  const calls = [];
  const started = Date.now();
  await assert.rejects(within(ghPage("/repos/o/r/commits/abc", { fetchImpl: hangingFetch(calls), token: "test-token", timeoutMs: 50 }), 2000), (e) => !/안 끝남/.test(e.message));
  assert.ok(Date.now() - started < 2000);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  for (const bad of [0, NaN, -1, Infinity, "50", null]) {
    const c = [];
    await assert.rejects(ghPage("/x", { fetchImpl: hangingFetch(c), token: "test-token", timeoutMs: bad }), String(bad));
    assert.equal(c.length, 0, String(bad));
  }
});

test("gh: 기본 20초 제한(timeoutMs) 신호를 붙이고 init.signal은 그대로 쓴다", async () => {
  const calls = [];
  await assert.rejects(within(gh("/repos/o/r/issues", {}, { fetchImpl: hangingFetch(calls), token: "test-token", timeoutMs: 50 }), 2000), (e) => !/안 끝남/.test(e.message));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.github.com/repos/o/r/issues");
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  // init.signal을 주면 그 signal을 그대로 쓴다
  const ac = new AbortController();
  const seen = [];
  const ok = async (url, init) => { seen.push(init); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ a: 1 }) }; };
  assert.deepEqual(await gh("/x", { method: "POST", body: "{}", signal: ac.signal }, { fetchImpl: ok, token: "test-token" }), { a: 1 });
  assert.equal(seen[0].signal, ac.signal);
  assert.equal(seen[0].method, "POST");
  // 기본값(timeoutMs 없음)도 신호를 붙인다
  await gh("/x", {}, { fetchImpl: ok, token: "test-token" });
  assert.ok(seen[1].signal instanceof AbortSignal);
  assert.equal(seen[1].signal.aborted, false);
  // 204는 null
  const noContent = async () => ({ ok: true, status: 204, headers: { get: () => null }, json: async () => { throw new Error("no body"); } });
  assert.equal(await gh("/x", { method: "PATCH" }, { fetchImpl: noContent, token: "test-token" }), null);
});

test("driftAge: 조회 실패(failed) 커밋은 최근이어도 양방향 모두 경고", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const fail = { date: ago(5), files: [], complete: false, failed: true };
  const good = { date: ago(10), files: ["src/a.tsx"], complete: true };
  const expectUnknown = (name, r) => { assert.equal(r.stale, true, `${name}.stale`); assert.equal(r.unknown, true, `${name}.unknown`); assert.equal(r.mins, null, `${name}.mins`); assert.equal(r.truncated, true, `${name}.truncated`); };
  expectUnknown("only", driftAge({ changedCount: 1, inspected: [fail], now }));
  expectUnknown("only0", driftAge({ changedCount: 0, inspected: [fail], now }));
  expectUnknown("good-fail", driftAge({ changedCount: 1, inspected: [good, fail], now }));
  expectUnknown("fail-good", driftAge({ changedCount: 1, inspected: [fail, good], now }));
  // failed 없이 complete:false면 기존 판정 그대로(유예)
  const { failed, ...plain } = fail;
  const keep = driftAge({ changedCount: 1, inspected: [plain], now });
  assert.deepEqual(keep, { mins: 5, stale: false, unknown: false, truncated: true });
  const keep2 = driftAge({ changedCount: 1, inspected: [good, plain], now });
  assert.deepEqual(keep2, { mins: 10, stale: false, unknown: false, truncated: false });
  // failed:false는 실패 표시가 아니다
  assert.deepEqual(driftAge({ changedCount: 1, inspected: [{ ...plain, failed: false }], now }), keep);
});

test("driftAge: 끝까지 못 본 커밋이 있으면 '다 배포됨'으로 닫지 않는다", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const page2 = driftAge({ changedCount: 0, inspected: [{ date: ago(40), files: [...docsItems(300).map((f) => f.filename), "src/a.tsx"], complete: true }], now });
  assert.equal(page2.stale, true);
  assert.equal(page2.mins, 40);

  const blind = driftAge({ changedCount: 0, inspected: [{ date: ago(40), files: ["docs/a.md"], complete: false }], now });
  assert.equal(blind.stale, true);
  assert.equal(blind.unknown, true);
  assert.equal(blind.truncated, true);

  const clean = driftAge({ changedCount: 0, inspected: [{ date: ago(40), files: ["docs/a.md"], complete: true }, { date: ago(10), files: ["docs/b.md"], complete: true }], now });
  assert.equal(clean.stale, false);

  const olderBlind = driftAge({ changedCount: 0, inspected: [{ date: ago(90), files: ["docs/a.md"], complete: false }, { date: ago(40), files: ["src/a.tsx"], complete: true }], now });
  assert.equal(olderBlind.mins, 40);
  assert.equal(olderBlind.truncated, true);
  assert.equal(olderBlind.stale, true);

  const newerBlind = driftAge({ changedCount: 0, inspected: [{ date: ago(40), files: ["src/a.tsx"], complete: true }, { date: ago(10), files: ["docs/a.md"], complete: false }], now });
  assert.equal(newerBlind.mins, 40);
  assert.equal(newerBlind.truncated, false);
});

test("driftAge: 확인 못 한 커밋은 증명되는 최소 시간으로 재고, 30분 넘은 게 있으면 경고", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const check = (name, age, mins, stale, truncated, unknown) => {
    assert.equal(age.mins, mins, `${name}.mins`);
    assert.equal(age.stale, stale, `${name}.stale`);
    assert.equal(age.truncated, truncated, `${name}.truncated`);
    assert.equal(age.unknown, unknown, `${name}.unknown`);
  };
  // A: 확인된 화면 커밋은 10분 전이지만, 90분 전 커밋을 끝까지 못 봄 → 경고
  check("A", driftAge({ changedCount: 1, inspected: [{ date: ago(90), files: ["docs/a.md"], complete: false }, { date: ago(10), files: ["src/a.tsx"], complete: true }], now }), 10, true, true, false);
  // B: 못 본 커밋이 20분 전이면 아직 기다림(최소 10분째)
  check("B", driftAge({ changedCount: 1, inspected: [{ date: ago(20), files: ["docs/a.md"], complete: false }, { date: ago(10), files: ["src/a.tsx"], complete: true }], now }), 10, false, true, false);
  // C: 못 본 커밋이 화면 커밋보다 최근이면 잘림 아님
  check("C", driftAge({ changedCount: 1, inspected: [{ date: ago(10), files: ["src/a.tsx"], complete: true }, { date: ago(5), files: ["docs/a.md"], complete: false }], now }), 10, false, false, false);
  // D: 파일을 안 본 커밋 {240, 5} → 최소값은 가장 최근 5분(240 아님), 240분 커밋 때문에 경고
  const listedD = [{ date: ago(240) }, { date: ago(5) }, { date: ago(2) }];
  check("D", driftAge({ changedCount: 1, listed: listedD, inspected: [{ date: ago(2), files: ["docs/b.md"] }], total: 3, now }), 5, true, true, false);
  // E: 파일을 안 본 커밋이 {25, 5}면 아직 기다림
  const listedE = [{ date: ago(25) }, { date: ago(5) }, { date: ago(2) }];
  check("E", driftAge({ changedCount: 1, listed: listedE, inspected: [{ date: ago(2), files: ["docs/b.md"] }], total: 3, now }), 5, false, true, false);
  // F: 목록 밖 커밋만 남음 → 본 커밋 중 가장 오래된 20분이 하한
  const seenF = [{ date: ago(20), files: ["docs/a.md"] }, { date: ago(10), files: ["docs/b.md"] }];
  check("F", driftAge({ changedCount: 1, listed: seenF, inspected: seenF, total: 5, now }), 20, true, true, false);
  // G: 날짜 모르는 불완전 커밋 → 경고, 최소 10분째
  check("G", driftAge({ changedCount: 1, inspected: [{ date: undefined, files: ["docs/a.md"], complete: false }, { date: ago(10), files: ["src/a.tsx"], complete: true }], now }), 10, true, true, false);
  // H: 화면 커밋 못 찾음, 확인 못 한 커밋은 40분 전 하나 → 40
  check("H", driftAge({ changedCount: 1, inspected: [{ date: ago(40), files: ["docs/a.md"], complete: false }, { date: ago(10), files: ["docs/b.md"], complete: true }], now }), 40, true, true, false);
  // I: 같은 커밋이 화면 커밋이면서 불완전 → 자기 때문에 잘림 아님
  check("I", driftAge({ changedCount: 1, inspected: [{ date: ago(40), files: ["src/a.tsx"], complete: false }], now }), 40, true, false, false);
  // J/K: 30분 딱은 안 넘음, 31분은 넘음
  check("J", driftAge({ changedCount: 1, inspected: [{ date: ago(30), files: ["docs/a.md"], complete: false }, { date: ago(10), files: ["src/a.tsx"], complete: true }], now }), 10, false, true, false);
  check("K", driftAge({ changedCount: 1, inspected: [{ date: ago(31), files: ["docs/a.md"], complete: false }, { date: ago(10), files: ["src/a.tsx"], complete: true }], now }), 10, true, true, false);
  // L: 날짜 모르는 확인 못 한 커밋이 더 최근일 수 있음 → 하한 증명 불가(모름)
  check("L", driftAge({ changedCount: 1, inspected: [{ date: ago(90), files: ["docs/a.md"], complete: false }, { date: undefined, files: ["docs/b.md"], complete: false }], now }), null, true, true, true);
  // M: 확인 못 한 커밋 {50, 8} + 목록 밖 → 최소 8분째, 경고
  check("M", driftAge({ changedCount: 1, listed: [{ date: ago(50) }, { date: ago(8) }], inspected: [{ date: ago(8), files: ["docs/a.md"], complete: false }], total: 4, now }), 8, true, true, false);
});

// 2.126.1: 분으로 내린 뒤 > 30을 비교해 30분 1초~30분 59초를 경고하지 않았다. 판정은 밀리초로.
test("driftAge: 30분 경계는 분 내림 전 밀리초로 판정", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const at = (ms) => new Date(now - ms).toISOString();
  const MIN = 60000;
  // [이름, 경과 ms, 내림 분, stale]
  const bounds = [
    ["30:00", 30 * MIN, 30, false],
    ["30:00.001", 30 * MIN + 1, 30, true],
    ["30:59", 30 * MIN + 59000, 30, true],
    ["31:00", 31 * MIN, 31, true],
    ["29:59.999", 30 * MIN - 1, 29, false],
  ];
  const check = (name, age, mins, stale, truncated, unknown = false) => {
    assert.equal(age.mins, mins, `${name}.mins`);
    assert.equal(age.stale, stale, `${name}.stale`);
    assert.equal(age.truncated, truncated, `${name}.truncated`);
    assert.equal(age.unknown, unknown, `${name}.unknown`);
  };
  for (const [n, ms, mins, stale] of bounds) {
    // S: 확인된 화면 커밋 하나 → (b)
    check(`S ${n}`, driftAge({ changedCount: 1, inspected: [{ date: at(ms), files: ["src/a.tsx"] }], total: 1, now }), mins, stale, false);
    // (a): 불완전 커밋 + 10분 전 화면 커밋 → mins 10 고정
    check(`a ${n}`, driftAge({ changedCount: 1, inspected: [{ date: at(ms), files: ["docs/a.md"], complete: false }, { date: at(10 * MIN), files: ["src/a.tsx"], complete: true }], now }), 10, stale, true);
    // U만 → (c)
    check(`U ${n}`, driftAge({ changedCount: 1, inspected: [{ date: at(ms), files: ["docs/a.md"], complete: false }], now }), mins, stale, true);
  }
  // 파일을 안 본 listed 커밋: 못 본 커밋은 경계 하나뿐이라 mins는 그 내림 분(30), stale만 경계로 바뀜
  for (const [n, ms, stale] of [["30:00.001", 30 * MIN + 1, true], ["30:00", 30 * MIN, false]]) {
    const r = driftAge({ changedCount: 1, listed: [{ date: at(ms) }, { date: at(2 * MIN) }], inspected: [{ date: at(2 * MIN), files: ["docs/b.md"] }], total: 2, now });
    assert.equal(r.stale, stale, `listed ${n}.stale`);
    assert.equal(r.mins, 30, `listed ${n}.mins`);
    assert.equal(r.truncated, true, `listed ${n}.truncated`);
  }
});

test("driftAge: 날짜 모르는 화면 커밋은 최근 화면 커밋과 섞여도 경고", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const check = (name, age, mins, stale, truncated, unknown) => {
    assert.equal(age.mins, mins, `${name}.mins`);
    assert.equal(age.stale, stale, `${name}.stale`);
    assert.equal(age.truncated, truncated, `${name}.truncated`);
    assert.equal(age.unknown, unknown, `${name}.unknown`);
  };
  const a = (date) => ({ date, files: ["src/a.tsx"], complete: true });
  const b = () => ({ date: ago(0), files: ["src/b.tsx"], complete: true });
  const run = (inspected) => driftAge({ changedCount: inspected.length, inspected, now });
  check("N1", run([a(undefined), b()]), 0, true, true, false);
  check("N2", run([a("not-a-date"), b()]), 0, true, true, false);
  check("N3", run([a(""), b()]), 0, true, true, false);
  check("N4", run([b(), a(undefined)]), 0, true, true, false);
  check("N5", run([a(undefined)]), null, true, false, true);
  check("N6", run([a(ago(5)), b()]), 5, false, false, false);
  check("N7", run([a(null), b()]), 0, true, true, false);
  check("N8", run([b(), a(null)]), 0, true, true, false);
});

test("commitTime: 지원하는 시각과 지원하지 않는 값 경우표", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  assert.equal(DRIFT_FUTURE_SKEW_MS, 300000);
  const supported = [
    ["2026-12-18T11:59:00Z", Date.parse("2026-12-18T11:59:00Z")],
    ["2026-12-18T11:59:00.123Z", Date.parse("2026-12-18T11:59:00.123Z")],
    ["2026-12-18T11:59:00.123456789Z", Date.parse("2026-12-18T11:59:00.123Z")],
    ["2026-12-18T20:59:00+09:00", Date.parse("2026-12-18T11:59:00Z")],
    ["2024-02-29T12:00:00Z", Date.parse("2024-02-29T12:00:00Z")],
    ["2000-02-29T00:00:00Z", Date.parse("2000-02-29T00:00:00Z")],
    ["2026-04-30T12:00:00Z", Date.parse("2026-04-30T12:00:00Z")],
    [new Date(now + 60000).toISOString(), now],
    [new Date(now + 300000).toISOString(), now],
  ];
  for (const [input, want] of supported) {
    assert.ok(Number.isFinite(want), `기대값 유한: ${input}`);
    assert.equal(commitTime(input, now), want, `지원: ${input}`);
  }
  const unsupported = [
    2099, ["2099-01-01"], {}, true, null, undefined, "", "   ", "2026", "2026-12-18", "12/18/2026",
    "2026-12-18 11:59:00Z", "2026-12-18T11:59:00", "2026-13-40T00:00:00Z", "2026-02-29T12:00:00Z",
    "1900-02-29T12:00:00Z", "2026-04-31T12:00:00Z", "2026-12-18T24:00:00Z", "2026-12-18T11:60:00Z",
    "2026-12-18T11:59:60Z", "2026-12-18T11:59:00+24:00", "2026-12-18T11:59:00+09:60",
    new Date(now + 300001).toISOString(), "2099-01-01T00:00:00Z",
  ];
  for (const input of unsupported) {
    assert.ok(Number.isNaN(commitTime(input, now)), `지원 안 함: ${JSON.stringify(input) ?? String(input)}`);
  }
  // now가 유한한 숫자가 아니면 정상 문자열도 NaN
  for (const badNow of [NaN, Infinity, undefined, "2026-12-18T12:00:00Z"]) {
    assert.ok(Number.isNaN(commitTime("2026-12-18T11:59:00Z", badNow)), `now=${String(badNow)}`);
  }
  // 순수 함수: 같은 입력이면 같은 결과
  assert.equal(commitTime("2026-12-18T11:59:00Z", now), commitTime("2026-12-18T11:59:00Z", now));
});

test("driftAge: 믿을 수 없는 커밋 시각은 유예하지 않고 경고(양쪽 순서)", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const iso = (ms) => new Date(ms).toISOString();
  const show = (d) => JSON.stringify(d) ?? String(d);
  const solo = (date) => driftAge({ changedCount: 1, inspected: [{ date, files: ["src/a.tsx"] }], listed: [{ date }], total: 1, now });
  for (const date of [2099, ["2099-01-01"], "2099-01-01T00:00:00Z", "2026", "12/18/2026", "2026-02-29T12:00:00Z", iso(now + 6 * 60000), null]) {
    const r = solo(date);
    assert.equal(r.mins, null, `solo ${show(date)}.mins`);
    assert.equal(r.unknown, true, `solo ${show(date)}.unknown`);
    assert.equal(r.stale, true, `solo ${show(date)}.stale`);
    assert.deepEqual(solo(date), r, `solo ${show(date)} 두 번 같은 결과`);
  }
  // 시계 오차(5분 이내 미래)는 경과 0분
  for (const ms of [now + 2 * 60000, now + 300000]) {
    const r = solo(iso(ms));
    assert.equal(r.mins, 0, `skew ${iso(ms)}.mins`);
    assert.equal(r.stale, false, `skew ${iso(ms)}.stale`);
    assert.equal(r.unknown, false, `skew ${iso(ms)}.unknown`);
  }
  const over = solo(iso(now + 300001));
  assert.equal(over.unknown, true, "now+5분+1ms.unknown");
  assert.equal(over.stale, true, "now+5분+1ms.stale");
  // 섞임: 정상 ago(1) + 미래(숫자 2099) — 두 순서 모두
  const good = { date: ago(1), files: ["src/a.tsx"] };
  const future = { date: 2099, files: ["src/b.tsx"] };
  for (const [name, inspected] of [["정상→미래", [good, future]], ["미래→정상", [future, good]]]) {
    const r = driftAge({ changedCount: 2, inspected, listed: inspected.map((c) => ({ date: c.date })), total: 2, now });
    assert.equal(r.mins, 1, `${name}.mins`);
    assert.equal(r.stale, true, `${name}.stale`);
    assert.equal(r.truncated, true, `${name}.truncated`);
    assert.equal(r.unknown, false, `${name}.unknown`);
  }
  // 섞임: 오래된 정상 ago(40) + 미래
  const old = { date: ago(40), files: ["src/a.tsx"] };
  for (const inspected of [[old, future], [future, old]]) {
    assert.equal(driftAge({ changedCount: 2, inspected, total: 2, now }).stale, true, "old+future.stale");
  }
  // (a) 확인 못 한 커밋의 날짜가 미래
  const a = driftAge({ changedCount: 1, inspected: [{ date: "2099-01-01T00:00:00Z", files: ["docs/a.md"], complete: false }, { date: ago(10), files: ["src/a.tsx"], complete: true }], now });
  assert.equal(a.stale, true, "(a).stale");
  assert.equal(a.truncated, true, "(a).truncated");
  assert.equal(a.mins, 10, "(a).mins");
  // (b) 파일 안 본 listed 커밋의 날짜가 미래, 화면 커밋 없음
  const b = driftAge({ changedCount: 1, listed: [{ date: "2099-01-01T00:00:00Z" }, { date: ago(2) }], inspected: [{ date: ago(2), files: ["docs/b.md"] }], total: 2, now });
  assert.equal(b.mins, null, "(b).mins");
  assert.equal(b.unknown, true, "(b).unknown");
  assert.equal(b.stale, true, "(b).stale");
  // (c) 목록 밖만 남고 본 날짜가 모두 미래
  const c = driftAge({ changedCount: 1, listed: [{ date: 2099 }], inspected: [{ date: 2099, files: ["docs/b.md"] }], total: 3, now });
  assert.equal(c.mins, null, "(c).mins");
  assert.equal(c.unknown, true, "(c).unknown");
  assert.equal(c.stale, true, "(c).stale");
  // 화면 변경 없음: 날짜는 판정에 안 쓰인다
  const none = driftAge({ changedCount: 0, inspected: [{ date: 2099, files: ["docs/a.md"] }], listed: [{ date: 2099 }], total: 1, now });
  assert.equal(none.stale, false, "none.stale");
  assert.equal(none.unknown, false, "none.unknown");
  // driftMinutes
  assert.equal(driftMinutes([{ date: 2099 }], now), null);
  assert.equal(driftMinutes([{ date: "2099-01-01T00:00:00Z" }, { date: "2026-12-18T11:00:00Z" }], now), 60);
  assert.equal(driftMinutes([], now), null);
});

test("deploy-verify: 커밋 날짜는 commitTime으로만 읽는다(Date.parse(c.date) 없음)", () => {
  const src = readFileSync(new URL("./deploy-verify.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /Date\.parse\(c\.date\)/);
  assert.match(src, /export function commitTime\(value, now\)/);
  assert.match(src, /export const DRIFT_FUTURE_SKEW_MS = 300000;/);
});

test("driftAge: 잘못된 총개수·모순된 총개수는 '모름'으로 경고", () => {
  const unknown = (r, name) => { assert.equal(r.stale, true, `${name}.stale`); assert.equal(r.unknown, true, `${name}.unknown`); assert.equal(r.mins, null, `${name}.mins`); assert.equal(r.truncated, true, `${name}.truncated`); };
  for (const total of ["?", -1, 1.5, NaN, "3", null]) {
    unknown(driftAge({ changedCount: 0, inspected: [], listed: [], total, filesCapped: true }), `total=${String(total)}`);
    unknown(driftAge({ changedCount: 0, inspected: [], listed: [], total, filesCapped: false }), `total=${String(total)}/notcapped`);
  }
  // 화면 커밋이 있어도 잘못된 총개수는 모름
  unknown(driftAge({ changedCount: 1, inspected: [{ date: new Date().toISOString(), files: ["src/a.tsx"], complete: true }], listed: [{ date: new Date().toISOString() }], total: "?" }), "screen+bad-total");
  // 총개수는 양수인데 목록이 비어 있으면 모순 → 모름
  unknown(driftAge({ changedCount: 0, inspected: [], listed: [], total: 1, filesCapped: false }), "total1-empty");
  unknown(driftAge({ changedCount: 0, inspected: [], listed: [], total: 1 }), "total1-empty-default");
  // total 0·undefined(빈 목록)은 기존대로 문제 없음
  assert.equal(driftAge({ changedCount: 0, inspected: [], listed: [], total: 0 }).stale, false);
  assert.equal(driftAge({ changedCount: 0, inspected: [], listed: [] }).stale, false);
});

const H40 = (ch) => ch.repeat(40);
const shaOk = (...shas) => ({ files: [], commits: shas.map((sha) => ({ sha })), total_commits: shas.length });
test("compareShapeOk: 지원 모양은 true", () => {
  assert.equal(compareShapeOk({ files: [], commits: [], total_commits: 0 }), true);
  assert.equal(compareShapeOk(shaOk(H40("a"))), true);
  assert.equal(compareShapeOk({ files: [], commits: Array.from({ length: 250 }, (_, i) => ({ sha: i.toString(16).padStart(40, "0") })), total_commits: 400 }), true);
  assert.equal(compareShapeOk(shaOk("a".repeat(64))), true);
  assert.equal(compareShapeOk(shaOk("aBcDeF0123".repeat(4))), true);
  assert.equal(compareShapeOk({ files: [{ filename: "docs/a.md" }], commits: [{ sha: H40("b") }], total_commits: 1 }), true);
  assert.equal(compareShapeOk(shaOk(H40("a"), H40("b"))), true);
  assert.equal(compareShapeOk({ files: [], commits: [{ sha: H40("c"), commit: {} }], total_commits: 1 }), true);
});
test("compareShapeOk: 미지원 모양은 모두 false", () => {
  const f = [{ filename: "docs/a.md" }];
  const bad = {
    "null": null, "array": [], "string": "x",
    "files 없음": { commits: [], total_commits: 0 },
    "files 깨진 항목": { files: [{}], commits: [], total_commits: 0 },
    "commits 없음": { files: [], total_commits: 0 },
    "commits 객체": { files: [], commits: {}, total_commits: 0 },
    "항목 null": { files: f, commits: [null], total_commits: 1 },
    "항목 숫자": { files: f, commits: [1], total_commits: 1 },
    "항목 배열": { files: f, commits: [[]], total_commits: 1 },
    "sha 없음": { files: f, commits: [{}], total_commits: 1 },
    "sha 빈 글자": { files: f, commits: [{ sha: "" }], total_commits: 1 },
    "sha 공백": { files: f, commits: [{ sha: " " }], total_commits: 1 },
    "sha 숫자": { files: f, commits: [{ sha: 123 }], total_commits: 1 },
    "sha c1": { files: f, commits: [{ sha: "c1" }], total_commits: 1 },
    "sha g 섞임": { files: f, commits: [{ sha: "g" + "a".repeat(39) }], total_commits: 1 },
    "sha 앞뒤 공백": { files: f, commits: [{ sha: " " + H40("a") + " " }], total_commits: 1 },
    "sha 39자": { files: f, commits: [{ sha: "a".repeat(39) }], total_commits: 1 },
    "sha 41자": { files: f, commits: [{ sha: "a".repeat(41) }], total_commits: 1 },
    "같은 sha 2개": { files: docsItems(300), commits: [{ sha: H40("a") }, { sha: H40("a") }], total_commits: 2 },
    "대소문자만 다른 sha": { files: [], commits: [{ sha: H40("a") }, { sha: H40("A") }], total_commits: 2 },
    "total 없음": { files: [], commits: [] },
    "total '?'": { files: [], commits: [], total_commits: "?" },
    "total '3'": { files: [], commits: [{ sha: H40("a") }], total_commits: "3" },
    "total -1": { files: [], commits: [], total_commits: -1 },
    "total 1.5": { files: [], commits: [{ sha: H40("a") }], total_commits: 1.5 },
    "total NaN": { files: [], commits: [], total_commits: NaN },
    "total이 개수보다 작음": { files: [], commits: [{ sha: H40("a") }, { sha: H40("b") }], total_commits: 1 },
    "commits [] total 1": { files: [], commits: [], total_commits: 1 },
    "files 있는데 commits []": { files: f, commits: [], total_commits: 0 },
  };
  for (const [name, cmp] of Object.entries(bad)) assert.equal(compareShapeOk(cmp), false, name);
});

// 운영 주소를 모르면 '확인 건너뜀'으로 성공 처리했다 → [deploy] Issue에 적고 실패로 끝낸다.
// 자식 프로세스에 mock fetch 모듈을 --import로 넣는다. 정해진 주소 밖은 예외(실제 네트워크 차단).
const FAKE_EXPECT = "0123456789abcdef0123456789abcdef01234567";
// 가짜 GitHub 커밋 sha(40자리 소문자 16진수, 서로 다름). mock 소스 안과 테스트 본문이 같은 값을 쓴다.
const SHA_C1 = "1111111111111111111111111111111111111111";
const SHA_C2 = "2222222222222222222222222222222222222222";
const SHA_D = "dddddddddddddddddddddddddddddddddddddddd";
const MOCK_FETCH_SRC = `
const SHA_D = "${SHA_D}";
const SHA_C1 = "${SHA_C1}";
const SHA_C2 = "${SHA_C2}";
let off = 0; const realNow = Date.now; Date.now = () => realNow() + off;
import { appendFileSync } from "node:fs";
// 참조된 타이머로 이벤트 루프를 붙잡고, signal이 abort되면 해제하고 reject한다. signal이 없으면 계속 대기.
const hangUntilAbort = (signal) => new Promise((_, reject) => {
  const t = setInterval(() => {}, 1000);
  if (!signal) return;
  const stop = () => { clearInterval(t); reject(signal.reason ?? new Error("aborted")); };
  if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
});
const API = "https://api.github.com/repos/o/r";
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const jsonLink = (status, body, link) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", link } });
const C1P2 = API + "/commits/" + SHA_C1 + "?page=2";
const LINKS = {
  "link-empty-next": '<>; rel="next"',
  "link-no-brackets": C1P2 + '; rel="next"',
  "link-garbage": "garbage",
  "link-truncated-rel": "<" + C1P2 + ">; rel=",
  "link-next-then-garbage": "<" + C1P2 + '>; rel="next", garbage',
  "link-last-only": "<" + API + "/commits/" + SHA_C1 + '?page=1>; rel="first"',
  "link-embedded-quote": "<" + C1P2 + '>; rel="next"junk"',
  "link-two-quoted": "<" + C1P2 + '>; rel="next" "last"',
  "link-empty-last": "<" + API + "/commits/" + SHA_C1 + '?page=1>; rel="first", <>; rel="last"',
  "link-dup-next-token": "<" + C1P2 + '>; rel="next next"',
  "link-dup-last": "<" + C1P2 + '>; rel="last", <' + API + "/commits/" + SHA_C1 + '?page=3>; rel="last"',
};
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const method = (init.method ?? "GET").toUpperCase();
  appendFileSync(process.env.MOCK_LOG, JSON.stringify({ url, method, body: init.body ?? null, signal: Boolean(init.signal) }) + "\\n");
  if (method === "GET" && url === API) {
    if (process.env.MOCK_REPO === "error") return json(500, { message: "boom-repo" });
    if (process.env.MOCK_REPO === "timeout") throw new DOMException("x", "TimeoutError");
    return json(200, { homepage: process.env.MOCK_HOMEPAGE || null });
  }
  if (method === "GET" && url.startsWith(API + "/issues?labels=")) return json(200, process.env.MOCK_OPEN_ISSUE ? [{ number: 7 }] : []);
  if (method === "POST" && url === API + "/issues") return json(201, {});
  if (method === "POST" && url === API + "/issues/7/comments") return json(201, {});
  if (method === "PATCH" && url === API + "/issues/7") return json(200, {});
  if (process.env.MOCK_COMPARE) {
    const ago40 = new Date(realNow() - 40 * 60000).toISOString();
    const commit = { sha: SHA_C1, commit: { committer: { date: ago40 } } };
    const m = process.env.MOCK_COMPARE;
    const ago5 = new Date(realNow() - 5 * 60000).toISOString();
    const ago3 = new Date(realNow() - 3 * 60000).toISOString();
    const c1r = { sha: SHA_C1, commit: { committer: { date: ago5 } } };
    const c2r = { sha: SHA_C2, commit: { committer: { date: ago3 } } };
    const C1 = API + "/commits/" + SHA_C1;
    const C2 = API + "/commits/" + SHA_C2;
    const tsx = [{ filename: "src/a.tsx" }];
    if (method === "GET" && url === API + "/compare/" + process.env.EXPECT + "...main") {
      if (m === "compare-error") return json(500, { message: "boom-compare" });
      if (m === "compare-timeout") throw new DOMException("x", "TimeoutError");
      if (m === "badentry") return json(200, { total_commits: 1, files: [{ filename: "docs/a.md" }, {}], commits: [commit] });
      if (m === "badrename") return json(200, { total_commits: 1, files: [{ filename: "docs/a.png", status: "renamed" }], commits: [commit] });
      if (m === "capped-commit-badentry") return json(200, { total_commits: 1, files: Array.from({ length: 300 }, (_, i) => ({ filename: "docs/d" + i + ".md" })), commits: [commit] });
      if (m === "recent-badonly") return json(200, { total_commits: 1, files: tsx, commits: [c1r] });
      if (m === "recent-bad-then-good" || m === "recent-good-then-bad") return json(200, { total_commits: 2, files: tsx, commits: [c1r, c2r] });
      if (m === "recent-fail-only") return json(200, { total_commits: 1, files: tsx, commits: [c1r] });
      if (m === "recent-fail-then-good" || m === "recent-good-then-fail") return json(200, { total_commits: 2, files: tsx, commits: [c1r, c2r] });
      if (m === "nofiles") return json(200, { total_commits: 1, commits: [commit] });
      if (m === "nocommits") return json(200, { total_commits: 1, files: [{ filename: "docs/a.md" }] });
      if (m === "capped-commit-nofiles") return json(200, { total_commits: 1, files: Array.from({ length: 300 }, (_, i) => ({ filename: "docs/d" + i + ".md" })), commits: [commit] });
      if (m === "clean") return json(200, { total_commits: 1, files: [{ filename: "docs/a.md" }], commits: [commit] });
      const docs1 = [{ filename: "docs/a.md" }];
      const date = ago40;
      if (m === "commit-null") return json(200, { total_commits: 1, files: docs1, commits: [null] });
      if (m === "commit-nosha") return json(200, { total_commits: 1, files: docs1, commits: [{ commit: { committer: { date } } }] });
      if (m === "commit-blank-sha") return json(200, { total_commits: 1, files: docs1, commits: [{ sha: " ", commit: { committer: { date } } }] });
      if (m === "commit-bad-sha") return json(200, { total_commits: 1, files: docs1, commits: [{ sha: "not-a-sha" }] });
      if (m === "total-string") return json(200, { total_commits: "?", files: docs1, commits: [commit] });
      if (m === "total-negative") return json(200, { total_commits: -1, files: docs1, commits: [commit] });
      const docs300 = Array.from({ length: 300 }, (_, i) => ({ filename: "docs/d" + i + ".md" }));
      if (m === "capped-empty-commits") return json(200, { total_commits: 0, files: docs300, commits: [] });
      if (m === "total-without-commits") return json(200, { total_commits: 1, files: [], commits: [] });
      if (m === "dup-sha") return json(200, { total_commits: 2, files: docs300, commits: [{ sha: SHA_D, commit: { committer: { date } } }, { sha: SHA_D, commit: { committer: { date } } }] });
      if (m === "dup-sha-case") return json(200, { total_commits: 2, files: docs300, commits: [{ sha: SHA_D, commit: { committer: { date } } }, { sha: SHA_D.toUpperCase(), commit: { committer: { date } } }] });
      if (m in LINKS) return json(200, { total_commits: 1, files: docs300, commits: [c1r] });
    }
    // 2.126.1: 커밋 응답에 Link 헤더를 붙인다(깨진 것은 '모름', first만은 끝까지 봄).
    if (method === "GET" && url === C1 && m in LINKS) return jsonLink(200, { files: [{ filename: "docs/a.md" }] }, LINKS[m]);
    if (method === "GET" && (m === "dup-sha" || m === "dup-sha-case") && (url === API + "/commits/" + SHA_D || url === API + "/commits/" + SHA_D.toUpperCase())) return json(200, { files: [{ filename: "docs/a.md" }] });
    if (method === "GET" && url === C1 && m === "capped-commit-nofiles") return json(200, {});
    if (method === "GET" && url === C1 && (m === "capped-commit-badentry" || m === "recent-badonly" || m === "recent-bad-then-good")) return json(200, { files: [{}] });
    if (method === "GET" && url === C1 && m === "recent-good-then-bad") return json(200, { files: [{ filename: "src/b.tsx" }] });
    if (method === "GET" && url === C2 && m === "recent-bad-then-good") return json(200, { files: [{ filename: "src/b.tsx" }] });
    if (method === "GET" && url === C2 && m === "recent-good-then-bad") return json(200, { files: [{}] });
    // 조회 실패(500): GitHub 오류 응답은 '확인 끝'이 아니라 '모름'
    if (method === "GET" && url === C1 && (m === "recent-fail-only" || m === "recent-fail-then-good")) return json(500, { message: "boom" });
    if (method === "GET" && url === C1 && m === "recent-good-then-fail") return json(200, { files: [{ filename: "src/b.tsx" }] });
    if (method === "GET" && url === C2 && m === "recent-fail-then-good") return json(200, { files: [{ filename: "src/b.tsx" }] });
    if (method === "GET" && url === C2 && m === "recent-good-then-fail") return json(500, { message: "boom" });
  }
  if (method === "GET" && url.startsWith("https://prod.example.invalid/")) {
    if (process.env.MOCK_PROD === "hang") return hangUntilAbort(init.signal);
    if (process.env.MOCK_PROD === "bodyhang") return { ok: true, status: 200, headers: new Headers(), text: () => hangUntilAbort(init.signal) };
    if (process.env.MOCK_PROD === "late") off = 13 * 60000;
    return new Response('<html><head><meta name="orch-build" content="' + process.env.EXPECT + '"></head></html>', { status: 200, headers: { "content-type": "text/html" } });
  }
  throw new Error("mock fetch: 허용 안 된 주소 " + method + " " + url);
};
`;

function runVerify(mode, { prodUrl, homepage, openIssue = false, stepSummary = false, mockProd, mockCompare, mockRepo, waitMin = "1" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-verify-mock-"));
  const mock = join(dir, "mock-fetch.mjs");
  writeFileSync(mock, MOCK_FETCH_SRC);
  const log = join(dir, "log.jsonl");
  writeFileSync(log, "");
  const summary = join(dir, "summary.md");
  writeFileSync(summary, "");
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME ?? dir,
    GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "x", EXPECT: FAKE_EXPECT, WAIT_MIN: waitMin, MOCK_LOG: log,
    ...(mockProd ? { MOCK_PROD: mockProd } : {}),
    ...(mockCompare ? { MOCK_COMPARE: mockCompare } : {}),
    ...(mockRepo ? { MOCK_REPO: mockRepo } : {}),
    ...(prodUrl ? { ORCH_PROD_URL: prodUrl } : {}),
    ...(homepage ? { MOCK_HOMEPAGE: homepage } : {}),
    ...(openIssue ? { MOCK_OPEN_ISSUE: "1" } : {}),
    ...(stepSummary ? { GITHUB_STEP_SUMMARY: summary } : {}),
  };
  const root = fileURLToPath(new URL("..", import.meta.url));
  const script = fileURLToPath(new URL("./deploy-verify.mjs", import.meta.url));
  const r = spawnSync("node", ["--import", pathToFileURL(mock).href, script, mode], { cwd: root, env, encoding: "utf8", timeout: 60000 });
  const calls = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const count = (method, url) => calls.filter((c) => c.method === method && c.url === url).length;
  const why = `\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}\n--- calls ---\n${JSON.stringify(calls, null, 1)}`;
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, calls, count, why, summary: readFileSync(summary, "utf8") };
}

const API_REPO = "https://api.github.com/repos/o/r";

test("mock fetch는 정해진 주소 밖 호출에 예외를 던진다 (실제 네트워크 차단)", () => {
  const dir = mkdtempSync(join(tmpdir(), "deploy-verify-mock-"));
  const mock = join(dir, "mock-fetch.mjs");
  writeFileSync(mock, MOCK_FETCH_SRC);
  const log = join(dir, "log.jsonl");
  writeFileSync(log, "");
  const probe = `for (const u of ["https://example.com/", "https://api.github.com/repos/other/repo", "https://prod.example.invalid.evil/"]) { try { await fetch(u); console.log("NOT-BLOCKED " + u); } catch (e) { console.log("blocked " + u); } }`;
  const r = spawnSync("node", ["--import", pathToFileURL(mock).href, "--input-type=module", "-e", probe], { env: { PATH: process.env.PATH, MOCK_LOG: log, EXPECT: FAKE_EXPECT }, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.match(/^blocked /gm)?.length, 3, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /NOT-BLOCKED/);
  // drift: 정해진 밖 주소의 실제 사이트는 응답을 못 받아 빌드 표시를 못 읽음 → [deploy] Issue
  const d = runVerify("drift", { prodUrl: "https://elsewhere.example.invalid" });
  assert.ok(d.calls.some((c) => c.url.startsWith("https://elsewhere.example.invalid/")), d.why);
  assert.equal(d.count("POST", `${API_REPO}/issues`), 1, d.why);
  assert.match(JSON.parse(d.calls.find((c) => c.method === "POST").body).body, /orch-build/);
});

test("① wait: 운영 주소 모름 + 열린 Issue 없음 → 종료 코드 1, 새 [deploy] Issue, 요약 파일에 안내", () => {
  const r = runVerify("wait", { stepSummary: true });
  assert.equal(r.code, 1, r.why);
  assert.equal(r.count("POST", `${API_REPO}/issues`), 1, r.why);
  const post = r.calls.find((c) => c.method === "POST" && c.url === `${API_REPO}/issues`);
  const body = JSON.parse(post.body);
  assert.ok(body.labels.includes("orch:deploy"), r.why);
  assert.match(body.body, /ORCH_PROD_URL/);
  assert.match(r.summary, /ORCH_PROD_URL/);
  assert.match(r.summary, /운영 주소를 모름/);
  assert.match(r.stdout, /운영 주소를 모름\(ORCH_PROD_URL 변수·저장소 Website 둘 다 비어 있음\)/);
  assert.doesNotMatch(r.stdout + r.stderr, /확인 건너뜀/);
});

test("② drift: 운영 주소 모름 → 종료 코드 1, 새 [deploy] Issue", () => {
  const r = runVerify("drift");
  assert.equal(r.code, 1, r.why);
  assert.equal(r.count("POST", `${API_REPO}/issues`), 1, r.why);
  const body = JSON.parse(r.calls.find((c) => c.method === "POST" && c.url === `${API_REPO}/issues`).body);
  assert.ok(body.labels.includes("orch:deploy"), r.why);
  assert.match(body.body, /ORCH_PROD_URL/);
});

test("③ wait: 운영 주소 모름 + 열린 [deploy] Issue 있음 → 종료 코드 1, 그 Issue에 댓글만", () => {
  const r = runVerify("wait", { openIssue: true });
  assert.equal(r.code, 1, r.why);
  assert.equal(r.count("POST", `${API_REPO}/issues/7/comments`), 1, r.why);
  assert.equal(r.count("POST", `${API_REPO}/issues`), 0, r.why);
  const c = r.calls.find((x) => x.method === "POST" && x.url === `${API_REPO}/issues/7/comments`);
  assert.match(JSON.parse(c.body).body, /ORCH_PROD_URL/);
});

test("④ wait: ORCH_PROD_URL 없고 저장소 Website만 있으면 그 주소로 확인하고 성공", () => {
  const r = runVerify("wait", { homepage: "https://prod.example.invalid" });
  assert.equal(r.code, 0, r.why);
  assert.equal(r.count("GET", API_REPO), 1, r.why);
  assert.ok(r.calls.filter((c) => c.url.startsWith("https://prod.example.invalid/")).length >= 1, r.why);
  assert.equal(r.calls.filter((c) => c.method === "POST" && c.url.startsWith(`${API_REPO}/issues`)).length, 0, r.why);
});

test("⑤ wait: ORCH_PROD_URL이 있으면 저장소 정보(GET /repos/o/r)를 부르지 않는다", () => {
  const r = runVerify("wait", { prodUrl: "https://prod.example.invalid" });
  assert.equal(r.code, 0, r.why);
  assert.equal(r.count("GET", API_REPO), 0, r.why);
  assert.ok(r.calls.some((c) => c.url.startsWith("https://prod.example.invalid/")), r.why);
});

for (const [name, expectNote] of [["nofiles", true], ["nocommits", true], ["capped-commit-nofiles", false], ["badentry", true], ["badrename", true], ["capped-commit-badentry", false], ["recent-badonly", false], ["recent-bad-then-good", false], ["recent-good-then-bad", false]]) {
  test(`drift: compare 응답이 ${name}이면 Issue를 닫지 않고 경고만 남긴다`, () => {
    const r = runVerify("drift", { prodUrl: "https://prod.example.invalid", openIssue: true, mockCompare: name });
    assert.equal(r.code, 0, r.why);
    assert.equal(r.count("PATCH", `${API_REPO}/issues/7`), 0, r.why);
    const comments = r.calls.filter((c) => c.method === "POST" && c.url === `${API_REPO}/issues/7/comments`);
    assert.equal(comments.length, 1, r.why);
    assert.ok(!JSON.parse(comments[0].body).body.startsWith("해결:"), r.why);
    if (expectNote) assert.match(JSON.parse(comments[0].body).body, /목록이 없어/, r.why);
    assert.match(r.stdout, /::warning::/, r.why);
  });
}

// 위 반복 테스트와 같은 단언을 글자 그대로의 이름으로도 둔다(경우 표가 이름으로 찾는다).
function expectWarnOnly(name, note) {
  const r = runVerify("drift", { prodUrl: "https://prod.example.invalid", openIssue: true, mockCompare: name });
  assert.equal(r.code, 0, r.why);
  assert.equal(r.count("PATCH", `${API_REPO}/issues/7`), 0, r.why);
  const comments = r.calls.filter((c) => c.method === "POST" && c.url === `${API_REPO}/issues/7/comments`);
  assert.equal(comments.length, 1, r.why);
  const body = JSON.parse(comments[0].body).body;
  assert.ok(!body.startsWith("해결:"), r.why);
  assert.ok(!/기다림/.test(r.stdout), r.why);
  if (note) assert.match(body, /목록이 없어/, r.why);
  assert.match(r.stdout, /::warning::/, r.why);
  return r;
}
test("경우표: compare files 항목이 깨지면(badentry) Issue를 닫지 않는다", () => expectWarnOnly("badentry", true));
test("경우표: compare 이동 항목에 옛 경로가 없으면(badrename) Issue를 닫지 않는다", () => expectWarnOnly("badrename", true));
// 커밋 주소가 40자리 sha 그대로 불렸는지(가짜 GitHub가 정해진 주소로 답했는지)도 센다.
const commitCalls = (r, sha) => r.count("GET", `${API_REPO}/commits/${sha}`);
test("경우표: 개별 커밋 응답이 깨지면(capped-commit-badentry) Issue를 닫지 않는다", () => {
  const r = expectWarnOnly("capped-commit-badentry", false);
  assert.equal(commitCalls(r, SHA_C1), 1, r.why);
});
test("경우표: 최근 커밋 하나만 깨져도(recent-badonly) 유예하지 않고 경고한다", () => {
  const r = expectWarnOnly("recent-badonly", false);
  assert.equal(commitCalls(r, SHA_C1), 1, r.why);
});
test("경우표: 깨진 최근 커밋 뒤에 정상 화면 커밋이 와도(recent-bad-then-good) 경고한다", () => {
  const r = expectWarnOnly("recent-bad-then-good", false);
  assert.equal(commitCalls(r, SHA_C1), 1, r.why);
  assert.equal(commitCalls(r, SHA_C2), 1, r.why);
});
test("경우표: 정상 화면 커밋 뒤에 깨진 최근 커밋이 와도(recent-good-then-bad) 경고한다", () => {
  const r = expectWarnOnly("recent-good-then-bad", false);
  assert.equal(commitCalls(r, SHA_C1), 1, r.why);
  assert.equal(commitCalls(r, SHA_C2), 1, r.why);
});
// 커밋별 조회가 실패(GitHub 500·시간 초과)하면 그 커밋이 최근이어도 '기다림'이 아니라 '모름' 경고.
test("경우표: 최근 커밋 조회 실패만 있어도(recent-fail-only) 유예하지 않고 경고한다", () => {
  const r = expectWarnOnly("recent-fail-only", false);
  assert.equal(r.count("GET", `${API_REPO}/commits/${SHA_C1}`), 1, r.why);
  assert.match(r.stdout, /얼마나 밀렸는지 모른 채/, r.why);
});
test("경우표: 조회 실패 최근 커밋 뒤 정상 화면 커밋이 와도(recent-fail-then-good) 경고한다", () => {
  const r = expectWarnOnly("recent-fail-then-good", false);
  assert.equal(r.count("GET", `${API_REPO}/commits/${SHA_C1}`), 1, r.why);
  assert.equal(r.count("GET", `${API_REPO}/commits/${SHA_C2}`), 1, r.why);
  assert.match(r.stdout, /얼마나 밀렸는지 모른 채/, r.why);
});
test("경우표: 정상 화면 커밋 뒤 조회 실패 커밋이 와도(recent-good-then-fail) 경고한다", () => {
  const r = expectWarnOnly("recent-good-then-fail", false);
  assert.equal(r.count("GET", `${API_REPO}/commits/${SHA_C1}`), 1, r.why);
  assert.equal(r.count("GET", `${API_REPO}/commits/${SHA_C2}`), 1, r.why);
  assert.match(r.stdout, /얼마나 밀렸는지 모른 채/, r.why);
});

// 2.126.1: 커밋 응답의 Link 헤더가 깨졌으면 '끝까지 봄'이 아니라 조회 실패(모름) → 경고, Issue 안 닫음, 다음 페이지 안 따라감.
function expectLinkUnknown(name) {
  const r = expectWarnOnly(name, false);
  assert.match(r.stdout, /얼마나 밀렸는지 모른 채/, r.why);
  assert.equal(commitCalls(r, SHA_C1), 1, r.why);
  assert.equal(r.calls.filter((c) => c.url.startsWith(`${API_REPO}/commits/`) && c.url.includes("?page=")).length, 0, r.why);
  return r;
}
test("경우표: 커밋 Link가 빈 주소면(link-empty-next) Issue를 닫지 않는다", () => expectLinkUnknown("link-empty-next"));
test("경우표: 커밋 Link에 꺾쇠가 없으면(link-no-brackets) Issue를 닫지 않는다", () => expectLinkUnknown("link-no-brackets"));
test("경우표: 커밋 Link가 해석 못 할 글자면(link-garbage) Issue를 닫지 않는다", () => expectLinkUnknown("link-garbage"));
test("경우표: 커밋 Link rel이 잘리면(link-truncated-rel) Issue를 닫지 않는다", () => expectLinkUnknown("link-truncated-rel"));
test("경우표: 커밋 Link가 정상 next 뒤 깨진 조각이면(link-next-then-garbage) Issue를 닫지 않는다", () => expectLinkUnknown("link-next-then-garbage"));
// 수정 1회차(Codex): 따옴표가 섞인 rel 값을 null(next 없음)로 읽어 Issue를 닫을 수 있었다.
test("경우표: 커밋 Link rel에 따옴표가 섞이면(link-embedded-quote) Issue를 닫지 않는다", () => expectLinkUnknown("link-embedded-quote"));
test("경우표: 커밋 Link rel이 따옴표 값 두 개면(link-two-quoted) Issue를 닫지 않는다", () => expectLinkUnknown("link-two-quoted"));
// Step 2: rel 종류와 상관없이 빈 주소·겹친 관계 이름은 깨진 헤더.
test("경우표: 커밋 Link의 last 주소가 비면(link-empty-last) Issue를 닫지 않는다", () => expectLinkUnknown("link-empty-last"));
test("경우표: 커밋 Link rel에 next가 두 번 나오면(link-dup-next-token) Issue를 닫지 않는다", () => expectLinkUnknown("link-dup-next-token"));
test("경우표: 커밋 Link에 last 조각이 둘이면(link-dup-last) Issue를 닫지 않는다", () => expectLinkUnknown("link-dup-last"));
test("경우표: 커밋 Link가 first만이면(link-last-only) 기존처럼 닫는다", () => {
  const r = runVerify("drift", { prodUrl: "https://prod.example.invalid", openIssue: true, mockCompare: "link-last-only" });
  assert.equal(r.code, 0, r.why);
  assert.equal(r.count("PATCH", `${API_REPO}/issues/7`), 1, r.why);
  const comments = r.calls.filter((c) => c.method === "POST" && c.url === `${API_REPO}/issues/7/comments`);
  assert.equal(comments.length, 1, r.why);
  assert.ok(JSON.parse(comments[0].body).body.startsWith("해결:"), r.why);
  assert.equal(commitCalls(r, SHA_C1), 1, r.why);
});

// 형식 검사에서 먼저 걸려야 하므로 개별 커밋 조회(GET /commits/…)는 0회여야 한다.
const noCommitLookups = (r) => assert.equal(r.calls.filter((c) => c.url.startsWith(`${API_REPO}/commits/`)).length, 0, r.why);
test("경우표: 커밋 항목이 null이면(commit-null) Issue를 닫지 않는다", () => expectWarnOnly("commit-null", true));
test("경우표: 커밋 항목에 sha가 없으면(commit-nosha) 개별 조회 없이 경고한다", () => noCommitLookups(expectWarnOnly("commit-nosha", true)));
test("경우표: 커밋 sha가 공백이면(commit-blank-sha) 개별 조회 없이 경고한다", () => noCommitLookups(expectWarnOnly("commit-blank-sha", true)));
test("경우표: 커밋 sha 형식이 틀리면(commit-bad-sha) 개별 조회 없이 경고한다", () => noCommitLookups(expectWarnOnly("commit-bad-sha", true)));
test("경우표: 총개수가 문자열이면(total-string) Issue를 닫지 않는다", () => expectWarnOnly("total-string", true));
test("경우표: 총개수가 음수면(total-negative) Issue를 닫지 않는다", () => expectWarnOnly("total-negative", true));
test("경우표: 파일 300개인데 커밋 목록이 비면(capped-empty-commits) Issue를 닫지 않는다", () => expectWarnOnly("capped-empty-commits", true));
test("경우표: 총개수가 1인데 커밋 목록이 비면(total-without-commits) 개별 조회 없이 경고한다", () => noCommitLookups(expectWarnOnly("total-without-commits", true)));
test("경우표: 같은 sha가 두 번 나오면(dup-sha) 개별 조회 없이 경고한다", () => noCommitLookups(expectWarnOnly("dup-sha", true)));
test("경우표: 대소문자만 다른 같은 sha가 두 번 나오면(dup-sha-case) 개별 조회 없이 경고한다", () => noCommitLookups(expectWarnOnly("dup-sha-case", true)));

test("drift: compare가 정상이고 화면 변경이 없으면 기존처럼 '해결:' 댓글 후 Issue를 닫는다", () => {
  const r = runVerify("drift", { prodUrl: "https://prod.example.invalid", openIssue: true, mockCompare: "clean" });
  assert.equal(r.code, 0, r.why);
  assert.equal(r.count("PATCH", `${API_REPO}/issues/7`), 1, r.why);
  const comments = r.calls.filter((c) => c.method === "POST" && c.url === `${API_REPO}/issues/7/comments`);
  assert.equal(comments.length, 1, r.why);
  assert.ok(JSON.parse(comments[0].body).body.startsWith("해결:"), r.why);
});

// 요청 실패·시간 초과는 예외로 끝나지 않고 경고(Issue는 닫지 않음). 요청에 시간 제한 신호(signal)가 붙었는지도 기록으로 확인한다.
function expectWarnNoClose(r, bodyRe, signalUrl) {
  assert.equal(r.code, 0, r.why);
  assert.equal(r.count("PATCH", `${API_REPO}/issues/7`), 0, r.why);
  const comments = r.calls.filter((c) => c.method === "POST" && c.url === `${API_REPO}/issues/7/comments`);
  assert.equal(comments.length, 1, r.why);
  const body = JSON.parse(comments[0].body).body;
  assert.ok(!body.startsWith("해결:"), r.why);
  assert.match(body, bodyRe, r.why);
  assert.match(r.stdout, /::warning::/, r.why);
  assert.ok(!/boom|TimeoutError/.test(r.stdout + r.stderr), r.why);
  assert.ok(!/\bx\b/.test(r.stdout + r.stderr), r.why);
  const sent = r.calls.filter((c) => c.method === "GET" && c.url === signalUrl);
  assert.ok(sent.length >= 1, r.why);
  assert.ok(sent.every((c) => c.signal === true), r.why);
}
const COMPARE_URL = `${API_REPO}/compare/${FAKE_EXPECT}...main`;
test("drift: compare-error — compare 요청이 500이면 경고만 남기고 Issue를 닫지 않는다", () => {
  const r = runVerify("drift", { prodUrl: "https://prod.example.invalid", openIssue: true, mockCompare: "compare-error" });
  expectWarnNoClose(r, /비교 요청이 실패/, COMPARE_URL);
  assert.match(r.stdout, /main 비교 요청 실패로 화면 변경을 확인 못 함/, r.why);
});
test("drift: compare-timeout — compare 요청이 시간 초과면 경고만 남기고 Issue를 닫지 않는다", () => {
  const r = runVerify("drift", { prodUrl: "https://prod.example.invalid", openIssue: true, mockCompare: "compare-timeout" });
  expectWarnNoClose(r, /비교 요청이 실패/, COMPARE_URL);
  assert.match(r.stdout, /main 비교 요청 실패로 화면 변경을 확인 못 함/, r.why);
});
test("drift: 저장소 조회 실패(mockRepo error)면 경고만 남기고 Issue를 닫지 않는다", () => {
  const r = runVerify("drift", { openIssue: true, mockRepo: "error" });
  expectWarnNoClose(r, /운영 주소를 저장소 설정/, API_REPO);
  assert.match(r.stdout, /운영 주소 조회 실패로 화면 변경을 확인 못 함/, r.why);
  assert.equal(r.calls.filter((c) => c.url.startsWith("https://prod.example.invalid")).length, 0, r.why);
});
test("drift: 저장소 조회 시간 초과(mockRepo timeout)면 경고만 남기고 Issue를 닫지 않는다", () => {
  const r = runVerify("drift", { openIssue: true, mockRepo: "timeout" });
  expectWarnNoClose(r, /운영 주소를 저장소 설정/, API_REPO);
  assert.match(r.stdout, /운영 주소 조회 실패로 화면 변경을 확인 못 함/, r.why);
  assert.equal(r.calls.filter((c) => c.url.startsWith("https://prod.example.invalid")).length, 0, r.why);
});
test("drift: 저장소 조회 실패 + 열린 Issue 없음이면 새 Issue를 만든다(⑶)", () => {
  const r = runVerify("drift", { mockRepo: "error" });
  assert.equal(r.code, 0, r.why);
  assert.equal(r.count("POST", `${API_REPO}/issues`), 1, r.why);
  assert.equal(r.count("PATCH", `${API_REPO}/issues/7`), 0, r.why);
});
test("drift: ORCH_PROD_URL이 있으면 저장소 GET을 하지 않는다(⑷)", () => {
  const r = runVerify("drift", { prodUrl: "https://prod.example.invalid", mockRepo: "error", mockCompare: "clean" });
  assert.equal(r.code, 0, r.why);
  assert.equal(r.count("GET", API_REPO), 0, r.why);
});

test("collectCommitFiles: 목록이 빠진 응답은 complete:false (빈 배열은 정상)", async () => {
  assert.deepEqual(await collectCommitFiles(async () => ({})), { files: [], complete: false, failed: true });
  for (const bad of [{ files: null, next: null }, { files: {}, next: null }, { files: "x", next: null }, null]) {
    const r = await collectCommitFiles(async () => bad);
    assert.equal(r.complete, false, JSON.stringify(bad));
    assert.equal(r.failed, true, JSON.stringify(bad));
    assert.deepEqual(r.files, []);
  }
  assert.deepEqual(await collectCommitFiles(async () => ({ files: [], next: null })), { files: [], complete: true });
  let n = 0;
  const second = await collectCommitFiles(async () => { n++; return n === 1 ? { files: [{ filename: "docs/a.md" }], next: "https://api.github.com/x?page=2" } : { next: null }; });
  assert.equal(n, 2);
  assert.deepEqual(second, { files: ["docs/a.md"], complete: false, failed: true });
});

test("fileEntriesOk", () => {
  for (const ok of [[], [{ filename: "src/a.ts" }], [{ filename: "docs/a.png", previous_filename: "public/a.png", status: "renamed" }],
    [{ filename: "src/a.ts", status: "added" }], [{ filename: "src/a.ts", status: "modified" }], [{ filename: "src/a.ts", status: "removed" }],
    [{ filename: "src/a.ts", status: "copied" }], [{ filename: "public/그림 a.png" }]]) assert.equal(fileEntriesOk(ok), true, JSON.stringify(ok));
  for (const bad of [[{}], [null], ["src/a.ts"], [{ filename: "" }], [{ filename: 123 }], [{ filename: "src/a.ts", previous_filename: "" }],
    [{ filename: "docs/a.png", status: "renamed" }], [{ filename: "src/a.ts" }, {}], [[]], null, undefined, {}, "x"]) assert.equal(fileEntriesOk(bad), false, JSON.stringify(bad));
});

test("collectCommitFiles: 깨진 항목은 complete:false+malformed", async () => {
  const one = (page) => collectCommitFiles(async () => page);
  assert.deepEqual(await one({ files: [{}], next: null }), { files: [], complete: false, malformed: true });
  for (const f of [[{ filename: "src/a.ts" }, null], [{ filename: "docs/a.png", status: "renamed" }]]) {
    const r = await one({ files: f, next: null });
    assert.equal(r.complete, false);
    assert.equal(r.malformed, true);
  }
  let n = 0;
  const r2 = await collectCommitFiles(async () => { n++; return n === 1 ? { files: [{ filename: "docs/p1.md" }], next: "https://api.github.com/x?page=2" } : { files: [{ filename: "" }], next: "https://api.github.com/x?page=3" }; });
  assert.equal(n, 2);
  assert.deepEqual(r2, { files: ["docs/p1.md"], complete: false, malformed: true });
  let m = 0;
  const r3 = await collectCommitFiles(async () => { m++; return { files: [{}], next: "https://api.github.com/x?page=2" }; });
  assert.equal(m, 1);
  assert.deepEqual(r3, { files: [], complete: false, malformed: true });
  const r4 = await one({ files: [{ filename: "src/a.ts", status: "removed" }, { filename: "docs/a.png", previous_filename: "public/a.png", status: "renamed" }], next: null });
  assert.deepEqual(r4, { files: ["src/a.ts", "docs/a.png", "public/a.png"], complete: true });
});

test("driftAge: 파일 응답이 깨진 커밋(malformed)은 최근이어도 경고", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const bad = { date: ago(5), files: [], complete: false, malformed: true };
  const good = { date: ago(3), files: ["src/b.tsx"], complete: true };
  assert.equal(driftAge({ changedCount: 1, inspected: [bad], listed: [{ date: ago(5) }], total: 1, now }).stale, true);
  assert.equal(driftAge({ changedCount: 1, inspected: [bad], listed: [{ date: ago(5) }], total: 1, now }).truncated, true);
  const { malformed, ...plain } = bad;
  assert.equal(driftAge({ changedCount: 1, inspected: [plain], listed: [{ date: ago(5) }], total: 1, now }).stale, false);
  assert.equal(driftAge({ changedCount: 1, inspected: [good, bad], listed: [{ date: ago(5) }, { date: ago(3) }], total: 2, now }).stale, true);
  assert.equal(driftAge({ changedCount: 1, inspected: [bad, good], listed: [{ date: ago(5) }, { date: ago(3) }], total: 2, now }).stale, true);
});

test("driftAge: 목록 없는 커밋(complete:false)은 stale·unknown으로 닫지 않는다", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const date = new Date(now - 40 * 60000).toISOString();
  const r = driftAge({ changedCount: 0, inspected: [{ date, files: [], complete: false }], listed: [{ date }], total: 1, filesCapped: true, now });
  assert.equal(r.stale, true);
  assert.equal(r.unknown, true);
});

test("deploy-verify 소스에 목록 누락을 빈 목록으로 만드는 ?? [] 가 없다", () => {
  const src = readFileSync(new URL("./deploy-verify.mjs", import.meta.url), "utf8");
  for (const s of ["json?.files ?? []", "cmp.files ?? []", "cmp.commits ?? []"]) assert.ok(!src.includes(s), s);
});

test("운영 주소 모름을 '확인 건너뜀'으로 성공 처리하지 않는다 (소스)", () => {
  const src = readFileSync(new URL("./deploy-verify.mjs", import.meta.url), "utf8");
  assert.ok(!src.includes("확인 건너뜀"));
});

test("drift는 커밋별 파일을 다음 페이지까지 시간 예산 안에서 보고 complete를 넘긴다", () => {
  const src = readFileSync(new URL("./deploy-verify.mjs", import.meta.url), "utf8");
  assert.match(src, /const deadline = Date\.now\(\) \+ DRIFT_BUDGET_MS/);
  assert.match(src, /await collectCommitFiles\([\s\S]*?\{ deadline \}\)/);
  assert.match(src, /inspected\.push\(\{[^}]*complete/);
  // 남은 시간을 요청 제한 시간으로 넘기고, 조회 실패 표시도 inspected에 넣는다
  assert.match(src, /await collectCommitFiles\(\(u, t\) => ghPage\([^;]*\{ timeoutMs: t \}\)[\s\S]*?\{ deadline \}\)/);
  assert.match(src, /inspected\.push\(\{[^}]*failed/);
  assert.equal(DRIFT_BUDGET_MS, 480000);
  assert.equal(REQUEST_TIMEOUT_MS, 20000);
});

// wait가 WAIT_MIN 마감을 반복 시작에서만 봐서, 응답이 마감 뒤에 와도 성공으로 치고 요청·대기·git도 마감을 넘겼다.
// 가짜 시계: sleep이 시계를 앞으로 옮긴다.
function fakeClock(start = 1_000_000) {
  const c = { t: start, sleeps: [] };
  c.now = () => c.t;
  c.sleep = async (ms) => { c.sleeps.push(ms); c.t += ms; };
  return c;
}

test("waitForLive: 마감 전에 일치 응답이 오면 ok:true", async () => {
  const c = fakeClock();
  const r = await waitForLive({ fetchBuild: async () => "abc1234", matches: async () => true, deadline: c.t + 60000, now: c.now, sleep: c.sleep });
  assert.deepEqual(r, { ok: true, seen: "abc1234" });
});

test("waitForLive: 응답 뒤 시계가 마감 이상이면 일치해도 ok:false, seen은 그 값", async () => {
  const c = fakeClock();
  const deadline = c.t + 60000;
  let matched = 0;
  const r = await waitForLive({ fetchBuild: async () => { c.t = deadline; return "abc1234"; }, matches: async () => { matched++; return true; }, deadline, now: c.now, sleep: c.sleep });
  assert.deepEqual(r, { ok: false, seen: "abc1234" });
  assert.equal(matched, 0);
});

test("waitForLive: matches가 시계를 마감 이상으로 옮긴 뒤 true여도 ok:false", async () => {
  const c = fakeClock();
  const deadline = c.t + 60000;
  const r = await waitForLive({ fetchBuild: async () => "abc1234", matches: async () => { c.t = deadline + 1; return true; }, deadline, now: c.now, sleep: c.sleep });
  assert.deepEqual(r, { ok: false, seen: "abc1234" });
});

test("waitForLive: fetchBuild에 min(20000, 남은 시간), sleep에 min(pollMs, 남은 시간)", async () => {
  const c = fakeClock();
  const deadline = c.t + 45000;
  const timeouts = [];
  const r = await waitForLive({ fetchBuild: async (t) => { timeouts.push(t); c.t += 1000; return null; }, matches: async () => true, deadline, now: c.now, sleep: c.sleep });
  assert.deepEqual(r, { ok: false, seen: null });
  // 45000 남음 → 20000; 응답 1s 뒤 대기 20000 → 남은 24000 → 20000; 대기 20000 → 남은 3000 → 3000; 남은 2000 대기 → 끝
  assert.deepEqual(timeouts, [20000, 20000, 3000]);
  assert.deepEqual(c.sleeps, [20000, 20000, 2000]);
  // 남은 5000ms이면 5000 전달
  const c2 = fakeClock();
  const t2 = [];
  await waitForLive({ fetchBuild: async (t) => { t2.push(t); c2.t += 5000; return null; }, matches: async () => true, deadline: c2.t + 5000, now: c2.now, sleep: c2.sleep });
  assert.deepEqual(t2, [5000]);
  assert.deepEqual(c2.sleeps, []);
});

test("waitForLive: 마감이 이미 지났으면 fetchBuild 0회", async () => {
  const c = fakeClock();
  let calls = 0;
  const r = await waitForLive({ fetchBuild: async () => { calls++; return "abc1234"; }, matches: async () => true, deadline: c.t, now: c.now, sleep: c.sleep });
  assert.deepEqual(r, { ok: false, seen: null });
  assert.equal(calls, 0);
  // 잘못된 WAIT_MIN → deadline NaN: 끝없이 돌지 않고 바로 실패
  const rn = await waitForLive({ fetchBuild: async () => { calls++; return "abc1234"; }, matches: async () => true, deadline: NaN, now: c.now, sleep: c.sleep });
  assert.deepEqual(rn, { ok: false, seen: null });
  assert.equal(calls, 0);
});

test("waitForLive: fetchBuild·matches가 던져도 reject하지 않고 다시 시도·마감 종료", async () => {
  const c = fakeClock();
  let n = 0;
  const r = await waitForLive({
    fetchBuild: async () => { n++; if (n === 1) throw new Error("net"); return "abc1234"; },
    matches: async () => { if (n === 2) throw new Error("git"); return true; },
    deadline: c.t + 60000, now: c.now, sleep: c.sleep,
  });
  assert.deepEqual(r, { ok: true, seen: "abc1234" });
  assert.equal(n, 3);
  const c2 = fakeClock();
  const r2 = await waitForLive({ fetchBuild: async () => { throw new Error("net"); }, matches: async () => { throw new Error("x"); }, deadline: c2.t + 50000, now: c2.now, sleep: c2.sleep });
  assert.deepEqual(r2, { ok: false, seen: null });
  const c3 = fakeClock();
  const r3 = await waitForLive({ fetchBuild: async () => "abc1234", matches: async () => { throw new Error("x"); }, deadline: c3.t + 50000, now: c3.now, sleep: c3.sleep });
  assert.deepEqual(r3, { ok: false, seen: "abc1234" });
});

// Codex 반례: 이전 요청에서 불일치 빌드를 읽고 마지막 요청이 null·예외이면 이전 빌드가 seen으로 남아 실패 Issue에 표시됐다.
// seen은 매 요청의 결과(예외·빈 값은 null)여야 한다. 종료 경로(응답 뒤 마감, 대기 남은 시간 0, 반복 시작 마감)마다 확인한다.
test("waitForLive: seen은 마지막 요청 결과 — 이전 불일치 뒤 null·예외·빈 값이면 seen:null", async () => {
  const seq = (...steps) => { let i = 0; return async () => steps[Math.min(i++, steps.length - 1)](); };
  const mismatch = async () => false;
  // ① 불일치 뒤 마지막 요청이 마감 시점에 null (응답 뒤 마감 경로)
  {
    const c = fakeClock(); const deadline = c.t + 30000;
    const r = await waitForLive({ fetchBuild: seq(() => "abc1234", () => { c.t = deadline; return null; }), matches: mismatch, deadline, now: c.now, sleep: c.sleep });
    assert.deepEqual(r, { ok: false, seen: null });
  }
  // ② 불일치 뒤 마지막 요청이 마감 시점에 예외
  {
    const c = fakeClock(); const deadline = c.t + 30000;
    const r = await waitForLive({ fetchBuild: seq(() => "abc1234", () => { c.t = deadline; throw new Error("net"); }), matches: mismatch, deadline, now: c.now, sleep: c.sleep });
    assert.deepEqual(r, { ok: false, seen: null });
  }
  // ③ 불일치 뒤 마감 1ms 전에 null, 남은 1ms 대기 후 마감 (대기 경로)
  {
    const c = fakeClock(); const deadline = c.t + 40000;
    const r = await waitForLive({ fetchBuild: seq(() => "abc1234", () => { c.t = deadline - 1; return null; }), matches: mismatch, deadline, now: c.now, sleep: c.sleep, pollMs: 1 });
    assert.deepEqual(r, { ok: false, seen: null });
  }
  // ④ 불일치 뒤 예외가 계속 나다가 반복 시작에서 마감 (반복 시작 경로)
  {
    const c = fakeClock(); const deadline = c.t + 50000;
    const r = await waitForLive({ fetchBuild: seq(() => "abc1234", () => { throw new Error("net"); }), matches: mismatch, deadline, now: c.now, sleep: c.sleep });
    assert.deepEqual(r, { ok: false, seen: null });
  }
  // ⑤ 불일치 뒤 빈 문자열(빌드 표시 없음)도 null로 본다
  {
    const c = fakeClock(); const deadline = c.t + 30000;
    const r = await waitForLive({ fetchBuild: seq(() => "abc1234", () => ""), matches: mismatch, deadline, now: c.now, sleep: c.sleep });
    assert.deepEqual(r, { ok: false, seen: null });
  }
  // ⑥ 불일치 빌드가 바뀌면 마지막 값을 남긴다
  {
    const c = fakeClock(); const deadline = c.t + 30000;
    const r = await waitForLive({ fetchBuild: seq(() => "abc1234", () => "def5678"), matches: mismatch, deadline, now: c.now, sleep: c.sleep });
    assert.deepEqual(r, { ok: false, seen: "def5678" });
  }
  // ⑦ null 뒤 마지막 요청이 불일치 빌드면 그 값
  {
    const c = fakeClock(); const deadline = c.t + 30000;
    const r = await waitForLive({ fetchBuild: seq(() => null, () => "abc1234"), matches: mismatch, deadline, now: c.now, sleep: c.sleep });
    assert.deepEqual(r, { ok: false, seen: "abc1234" });
  }
});

test("waitForLive의 now 기본값은 () => Date.now() (소스)", () => {
  const src = readFileSync(new URL("./deploy-verify.mjs", import.meta.url), "utf8");
  const at = src.indexOf("export async function waitForLive(");
  assert.ok(at > 0);
  const sig = src.slice(at, src.indexOf("{\n", src.indexOf(")", src.indexOf("requestTimeoutMs", at))));
  assert.match(sig, /now = \(\) => Date\.now\(\)/);
  const body = src.slice(at, src.indexOf("\n}\n", at));
  assert.ok(!body.includes("now = Date.now"), "now = Date.now는 시계를 진입 시점에 고정한다");
});

test("buildMatches: 접두사 일치는 run 0회·true, 마감 지남은 run 0회·false", async () => {
  const c = fakeClock();
  const runs = [];
  const run = (args, t) => { runs.push({ args, t }); return ""; };
  assert.equal(await buildMatches({ expect: FAKE_EXPECT, seen: FAKE_EXPECT.slice(0, 7), deadline: c.t, now: c.now, run }), true);
  assert.equal(await buildMatches({ expect: FAKE_EXPECT.slice(0, 7), seen: FAKE_EXPECT, deadline: c.t, now: c.now, run }), true);
  assert.equal(runs.length, 0);
  assert.equal(await buildMatches({ expect: FAKE_EXPECT, seen: "fedcba9", deadline: c.t, now: c.now, run }), false);
  assert.equal(runs.length, 0);
});

test("buildMatches: 남은 700ms이면 run timeout ≤ 700, fetch 뒤 마감 지나면 merge-base 0회·false", async () => {
  const c = fakeClock();
  const runs = [];
  assert.equal(await buildMatches({ expect: FAKE_EXPECT, seen: "fedcba9", deadline: c.t + 700, now: c.now, run: (args, t) => { runs.push({ args, t }); return ""; } }), true);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.map((r) => r.args[0]), ["fetch", "merge-base"]);
  assert.deepEqual(runs[0].args, ["fetch", "-q", "origin", "fedcba9"]);
  assert.deepEqual(runs[1].args, ["merge-base", "--is-ancestor", FAKE_EXPECT, "fedcba9"]);
  for (const r of runs) assert.ok(r.t > 0 && r.t <= 700, `timeout ${r.t}`);
  // 큰 여유면 60000 상한
  const big = [];
  await buildMatches({ expect: FAKE_EXPECT, seen: "fedcba9", deadline: c.t + 10 * 60000, now: c.now, run: (args, t) => { big.push(t); return ""; } });
  assert.deepEqual(big, [60000, 60000]);
  // fetch가 시계를 마감까지 옮김 → merge-base 안 부름
  const c2 = fakeClock();
  const runs2 = [];
  const r2 = await buildMatches({ expect: FAKE_EXPECT, seen: "fedcba9", deadline: c2.t + 700, now: c2.now, run: (args) => { runs2.push(args[0]); c2.t += 700; return ""; } });
  assert.equal(r2, false);
  assert.deepEqual(runs2, ["fetch"]);
});

test("buildMatches: run이 던져도 던지지 않고, merge-base 성공이면 true·실패면 false", async () => {
  const c = fakeClock();
  const deadline = c.t + 60000;
  const ok = await buildMatches({ expect: FAKE_EXPECT, seen: "fedcba9", deadline, now: c.now, run: (args) => { if (args[0] === "fetch") throw new Error("timeout"); return ""; } });
  assert.equal(ok, true);
  const no = await buildMatches({ expect: FAKE_EXPECT, seen: "fedcba9", deadline, now: c.now, run: () => { throw new Error("not ancestor"); } });
  assert.equal(no, false);
});

test("⑥ wait: 운영 주소가 응답하지 않으면(hang) WAIT_MIN 안에 끝나고 [deploy] Issue '확인 안 됨'", () => {
  const r = runVerify("wait", { prodUrl: "https://prod.example.invalid", mockProd: "hang", waitMin: "0.1" });
  assert.notEqual(r.code, null, "60초 제한 안에 끝나야 함" + r.why);
  assert.equal(r.code, 1, r.why);
  assert.equal(r.count("POST", `${API_REPO}/issues`), 1, r.why);
  assert.match(JSON.parse(r.calls.find((c) => c.method === "POST" && c.url === `${API_REPO}/issues`).body).body, /확인 안 됨/);
});

test("⑦ wait: 헤더 뒤 본문이 멈추면(bodyhang) WAIT_MIN 안에 끝나고 [deploy] Issue '확인 안 됨'", () => {
  const r = runVerify("wait", { prodUrl: "https://prod.example.invalid", mockProd: "bodyhang", waitMin: "0.1" });
  assert.notEqual(r.code, null, "60초 제한 안에 끝나야 함" + r.why);
  assert.equal(r.code, 1, r.why);
  assert.equal(r.count("POST", `${API_REPO}/issues`), 1, r.why);
  assert.match(JSON.parse(r.calls.find((c) => c.method === "POST" && c.url === `${API_REPO}/issues`).body).body, /확인 안 됨/);
});

test("⑧ wait: 응답이 마감(12분) 뒤에 오면 같은 빌드여도 실패하고 [deploy] Issue", () => {
  const r = runVerify("wait", { prodUrl: "https://prod.example.invalid", mockProd: "late", waitMin: "12" });
  assert.equal(r.code, 1, r.why);
  assert.equal(r.count("POST", `${API_REPO}/issues`), 1, r.why);
  assert.match(JSON.parse(r.calls.find((c) => c.method === "POST" && c.url === `${API_REPO}/issues`).body).body, /12분이 지나도/);
});


// 2.104.13 재발 방지: 저장소 Website가 개발용 주소(ai-orchestrator-dev, 배포 없음)라 배포마다 실제 주소 확인이 12분 기다리다 실패(#667).
// 사용자가 알려 준 운영 주소를 deploy·health 두 워크플로가 같은 기본값으로 쓴다(변수가 있으면 변수 우선).
test("2.104.13 운영 주소 기본값: deploy·health가 같은 주소, 개발용 주소 아님", () => {
  const want = "${{ vars.ORCH_PROD_URL || 'https://ai-orchestrator-beryl-five.vercel.app' }}";
  for (const f of [".github/workflows/deploy.yml", ".github/workflows/health.yml"]) {
    const wf = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    const lines = wf.split("\n").filter((l) => l.includes("ORCH_PROD_URL:"));
    assert.ok(lines.length >= 1, `${f}: ORCH_PROD_URL 없음`);
    for (const l of lines) assert.equal(l.trim(), `ORCH_PROD_URL: ${want}`, f);
    assert.doesNotMatch(wf, /ai-orchestrator-dev\.vercel\.app/);
  }
});
