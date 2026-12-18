// deploy.yml '업데이트 세기' 단계를 실제 bash로 돌려 실행 요약이 맞는지 본다 (상황판 2.73.0).
// 계기: 태그 prod-deployed가 없을 때도 요약이 '마지막 배포 이후 업데이트 10개'라고 거짓으로 적었다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { changedPaths, parseNameOnlyZ, buildFromHtml, screenFiles, screenCommits, driftMinutes, driftAge, SCREEN_PATH_RE, COMPARE_FILES_CAP } from "./deploy-verify.mjs";
import { execFileSync } from "node:child_process";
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

function runCount({ tag, commitsAfterTag = 0, every = "10", force = "false", files = [], base = [], moves = [], after = [] }) {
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
  const out = join(dir, "out"), sum = join(dir, "sum");
  writeFileSync(out, ""); writeFileSync(sum, "");
  execFileSync("bash", ["-e", "-c", countScript()], {
    cwd: dir, stdio: "pipe",
    env: { ...process.env, EVERY: every, FORCE: force, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum },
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

