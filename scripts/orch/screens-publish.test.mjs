// 엔진 2.153.0 재발 방지: 화면 사진을 갈래 orch-screens에 올리기(고르기·한도·이름·정리·실제 git 올리기·워크플로 권한).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as P from "./screens-publish.mjs";
import { prunable } from "./prune-branches.mjs";
import { screenAskText } from "./screen-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = (n = 100, fill = 1) => Buffer.concat([PNG, Buffer.alloc(n, fill)]);
const e = (name, bytes = 1000, isPng = true) => ({ name, bytes, png: isPng });
const SHA = "0123456789abcdef0123456789abcdef01234567";
const DAY = 86_400_000;

test("2.153.0 고르기: 폰 폭(390·360·430) 사진만, 사파리 먼저(390→360→430) 그다음 크롬, 같은 칸은 이름순 — 1280 같은 넓은 폭은 조용히 뺌", () => {
  const r = P.selectShots([e("b-390.png"), e("a-390.png"), e("a-430.png"), e("a-webkit-360.png"), e("a-webkit-390.png"), e("a-1280.png"), e("notes.txt"), e("a-360.png")]);
  assert.deepEqual(r.files.map((f) => f.name), ["a-webkit-390.png", "a-webkit-360.png", "a-390.png", "b-390.png", "a-360.png", "a-430.png"]);
  assert.deepEqual(r.skipped, [], "넓은 폭·글 파일은 뺀 목록에 안 넣음");
  assert.equal(r.total, 6000);
  const w = r.files[0];
  assert.deepEqual({ browser: w.browser, width: w.width, route: w.route }, { browser: "webkit", width: 390, route: "a" });
  assert.deepEqual(P.parseShot("agents-webkit-expanded-390.png"), { name: "agents-webkit-expanded-390.png", browser: "webkit", width: 390, route: "agents-expanded" });
  assert.equal(P.parseShot("home-391.png"), null, "폰 폭 아님");
  assert.equal(P.parseShot("home.png"), null, "폭 없음");
});

test("2.153.0 고르기: 빈 목록·null·PNG가 아닌 파일·빈 파일", () => {
  assert.deepEqual(P.selectShots([]), { files: [], skipped: [], total: 0 });
  assert.deepEqual(P.selectShots(null), { files: [], skipped: [], total: 0 });
  const r = P.selectShots([e("a-390.png", 1000, false), e("b-390.png", 0), e("c-390.png", NaN), e("d-390.png", -5)]);
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.skipped.map((s) => [s.name, s.reason]), [["a-390.png", "PNG 아님"], ["b-390.png", "빈 파일"], ["c-390.png", "빈 파일"], ["d-390.png", "빈 파일"]]);
});

test("2.153.0 고르기 [경계]: 한 장 크기 한도(딱 한도는 올림, 1바이트 넘으면 뺌)·전체 크기 한도·장 수 한도", () => {
  const one = P.selectShots([e("a-390.png", P.MAX_FILE), e("b-390.png", P.MAX_FILE + 1)]);
  assert.deepEqual(one.files.map((f) => f.name), ["a-390.png"]);
  assert.match(one.skipped[0].reason, /한 장 크기 한도/);
  const huge = P.selectShots([e("x-webkit-390.png", 50 * 1024 * 1024)]);
  assert.equal(huge.files.length, 0, "아주 큰 사진 한 장(50MB)은 그 장만 뺌");
  const tot = P.selectShots([e("a-webkit-390.png", 3), e("b-390.png", 3), e("c-390.png", 3)], { maxTotal: 6, maxFile: 10 });
  assert.deepEqual(tot.files.map((f) => f.name), ["a-webkit-390.png", "b-390.png"], "전체 한도에 딱 맞으면 올리고 넘는 장은 뺌");
  assert.match(tot.skipped[0].reason, /전체 크기 한도/);
  const many = P.selectShots(Array.from({ length: 65 }, (_, i) => e(`s${String(i).padStart(2, "0")}-390.png`, 10)));
  assert.equal(many.files.length, P.MAX_FILES);
  assert.equal(many.skipped.length, 5);
  assert.match(many.skipped[0].reason, /장 수 한도/);
});

test("2.153.0 이름: 공백·한글·경로(../, /, \\)·숨김·아주 긴 이름은 거부하고 뺀 목록에 이유", () => {
  const bad = ["home page-390.png", "홈-390.png", "../evil-390.png", "a/../b-390.png", "sub/a-390.png", "a\\b-390.png", ".hidden-390.png", "-dash-390.png", `${"a".repeat(130)}-390.png`, "a..b-390.png", "a-390.png\n"];
  for (const n of bad) assert.equal(P.safeName(n), false, n);
  const r = P.selectShots(bad.map((n) => e(n)));
  assert.deepEqual(r.files, []);
  assert.equal(r.skipped.length, bad.length - 1, "줄바꿈 이름은 .png로 끝나지 않아 아예 안 봄");
  assert.ok(r.skipped.every((s) => /이름 규칙 밖/.test(s.reason)));
  assert.equal(P.safeName("agents-webkit-390.png"), true);
  assert.equal(P.safeName(null), false);
  const dup = P.selectShots([e("a-390.png"), e("a-390.png")]);
  assert.equal(dup.files.length, 1);
  assert.match(dup.skipped[0].reason, /같은 이름/);
});

test("2.153.0 폴더·index.json 형식(schema 1): pr-<번호>/<커밋 7자>, 파일마다 경로·브라우저·폭·화면·크기", () => {
  assert.equal(P.shotDir(12, SHA), "pr-12/0123456");
  assert.equal(P.shotDir(1, "ABCDEF1"), "pr-1/abcdef1");
  assert.equal(P.shotDir(0, SHA), "main/0123456", "2.217.0: pr 0은 main 묶음");
  for (const [pr, sha] of [[-1, SHA], [1.5, SHA], ["3", SHA], [Number.MAX_SAFE_INTEGER + 2, SHA], [1, "abc"], [1, "../../x"], [1, "g".repeat(40)], [1, null]])
    assert.throws(() => P.shotDir(pr, sha), undefined, `${pr} ${sha}`);
  const { files } = P.selectShots([e("home-webkit-390.png", 10), e("home-390.png", 20)]);
  const idx = P.buildIndex({ repo: "o/r", pr: 12, sha: SHA, runId: 99, publishedAt: "2026-12-22T00:00:00.000Z", files, skipped: [{ name: "x", reason: "y" }] });
  assert.deepEqual(idx, {
    schema: 1, repo: "o/r", pr: 12, sha: SHA, dir: "pr-12/0123456", runId: "99", publishedAt: "2026-12-22T00:00:00.000Z",
    files: [
      { name: "home-webkit-390.png", path: "pr-12/0123456/home-webkit-390.png", browser: "webkit", width: 390, route: "home", bytes: 10 },
      { name: "home-390.png", path: "pr-12/0123456/home-390.png", browser: "chromium", width: 390, route: "home", bytes: 20 },
    ],
    skipped: [{ name: "x", reason: "y" }],
  });
  assert.equal(P.buildIndex({ repo: "o/r", pr: 1, sha: SHA, runId: "", publishedAt: "t", files: [] }).runId, null);
  assert.equal(P.buildIndex({ repo: "o/r", pr: 1, sha: SHA, publishedAt: "t", files: [], skipped: Array(150).fill({ name: "a", reason: "b" }) }).skipped.length, 100, "뺀 목록은 100개까지");
});

test("2.153.0 정리 [경계]: 딱 14일은 남기고 14일+1ms는 지움, 같은 PR은 최근 2개, 같은 커밋은 새 것으로 바꿈, 목록에 없는 폴더·깨진 항목은 지움", () => {
  const now = Date.parse("2026-12-22T00:00:00Z");
  const at = (ms) => new Date(now - ms).toISOString();
  const add = { pr: 9, sha: SHA, dir: "pr-9/0123456", publishedAt: new Date(now).toISOString(), bytes: 10 };
  const entries = [
    { pr: 1, dir: "pr-1/aaaaaaa", sha: "a", publishedAt: at(14 * DAY), bytes: 1 },
    { pr: 2, dir: "pr-2/bbbbbbb", sha: "b", publishedAt: at(14 * DAY + 1), bytes: 1 },
    { pr: 9, dir: "pr-9/0123456", sha: SHA, publishedAt: at(DAY), bytes: 1 },
    { pr: 9, dir: "pr-9/ccccccc", sha: "c", publishedAt: at(2 * DAY), bytes: 1 },
    { pr: 9, dir: "pr-9/ddddddd", sha: "d", publishedAt: at(3 * DAY), bytes: 1 },
    { pr: 3, dir: "pr-3/eeeeeee", sha: "e", publishedAt: "깨진 시각", bytes: 1 },
    { pr: "x", dir: "../../etc", publishedAt: at(1) },
    null,
  ];
  const r = P.planPrune({ entries, add, dirs: ["pr-1/aaaaaaa", "pr-2/bbbbbbb", "pr-9/ccccccc", "pr-9/ddddddd", "pr-3/eeeeeee", "pr-7/fffffff", "pr-9/0123456"], now });
  assert.deepEqual(r.keep.map((x) => x.dir), ["pr-9/0123456", "pr-9/ccccccc", "pr-1/aaaaaaa"]);
  assert.deepEqual(r.drop, ["pr-2/bbbbbbb", "pr-3/eeeeeee", "pr-7/fffffff", "pr-9/ddddddd"]);
  assert.ok(!r.drop.includes("../../etc"), "형식 밖 경로는 지울 목록에도 안 넣음");
  assert.equal(r.keep[0], add, "새 묶음이 맨 앞");
});

test("2.153.0 정리: 갈래 전체 한도를 넘으면 오래된 묶음부터 지우고 새 묶음은 크기가 커도 남김, 빈 목록·add 없음", () => {
  const now = Date.parse("2026-12-22T00:00:00Z");
  const mk = (pr, d, bytes) => ({ pr, sha: "x", dir: `pr-${pr}/${String(pr).repeat(7).slice(0, 7)}`, publishedAt: new Date(now - d * DAY).toISOString(), bytes });
  const add = { pr: 99, sha: SHA, dir: "pr-99/0123456", publishedAt: new Date(now).toISOString(), bytes: 500 };
  const r = P.planPrune({ entries: [mk(1, 3, 40), mk(2, 2, 40), mk(3, 1, 40)], add, now, capBytes: 100 });
  assert.deepEqual(r.keep.map((x) => x.pr), [99], "새 묶음만으로 한도를 넘어도 새 묶음은 남김");
  assert.deepEqual(r.drop.length, 3);
  const r2 = P.planPrune({ entries: [mk(1, 3, 40), mk(2, 2, 40), mk(3, 1, 40)], add: { ...add, bytes: 10 }, now, capBytes: 100 });
  assert.deepEqual(r2.keep.map((x) => x.pr), [99, 3, 2], "딱 한도(90 ≤ 100)까지 남김");
  assert.deepEqual(P.planPrune({ entries: undefined, add, now }).keep, [add]);
  assert.deepEqual(P.planPrune({ entries: [mk(1, 1, 1)], now }).keep.map((x) => x.pr), [1], "add 없이도 동작");
});

test("2.153.0 collect: 하위 폴더 3단계까지, 링크·PNG 머리글 없는 파일은 PNG 아님으로", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "collect-"));
  try {
    fs.writeFileSync(path.join(d, "a-390.png"), png());
    fs.writeFileSync(path.join(d, "fake-390.png"), Buffer.from("not a png at all"));
    fs.mkdirSync(path.join(d, "s1/s2/s3/s4"), { recursive: true });
    fs.writeFileSync(path.join(d, "s1/s2/s3/deep-390.png"), png());
    fs.writeFileSync(path.join(d, "s1/s2/s3/s4/toodeep-390.png"), png());
    try { fs.symlinkSync("/etc/passwd", path.join(d, "link-390.png")); } catch { /* 링크를 못 만드는 환경 */ }
    const got = P.collect(d).map((x) => [x.name, x.png]).sort();
    assert.deepEqual(got, [["a-390.png", true], ["deep-390.png", true], ["fake-390.png", false]]);
    assert.deepEqual(P.collect(path.join(d, "없음")), []);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// 실제 git으로: 로컬 bare 저장소를 원격으로 두고 올리기를 되풀이한다.
function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pub-"));
  const remote = path.join(d, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  execFileSync("git", ["-C", remote, "config", "uploadpack.allowFilter", "true"]);
  const shots = path.join(d, "shots");
  fs.mkdirSync(shots);
  for (const n of ["home-webkit-390.png", "home-webkit-360.png", "home-390.png"]) fs.writeFileSync(path.join(shots, n), png(200, n.length));
  const entries = P.collect(shots);
  const sel = P.selectShots(entries);
  const files = sel.files.map((f) => ({ ...f, file: entries.find((x) => x.name === f.name).file }));
  const g = (...a) => execFileSync("git", ["-C", remote, ...a], { encoding: "utf8" }).trim();
  return { d, remote, files, g, done: () => fs.rmSync(d, { recursive: true, force: true }) };
}
const idx = (pr, sha, t) => P.buildIndex({ repo: "o/r", pr, sha, publishedAt: new Date(t).toISOString(), files: [], skipped: [] });
const FILE_OK = [["protocol.file.allow", "always"]];

test("2.153.0 실제 올리기: 첫 올리기는 갈래를 만들고, 다음 올리기는 부모 없는 새 커밋 하나로 바꿔 기록이 쌓이지 않음(사진은 내용 없이 받는 길)", () => {
  const r = repo();
  try {
    const t = Date.parse("2026-12-22T00:00:00Z");
    const a = P.publish({ remote: r.remote, files: r.files, index: { ...idx(5, "a".repeat(40), t), files: [] }, now: t, sleep: () => {}, extraConfig: FILE_OK });
    assert.equal(a.ok, true, a.error);
    assert.equal(a.mode, "replace");
    const b = P.publish({ remote: r.remote, files: r.files, index: idx(6, "b".repeat(40), t + 1000), now: t + 1000, sleep: () => {}, extraConfig: FILE_OK });
    assert.equal(b.ok, true, b.error);
    assert.equal(b.filtered, true, "갈래 끝 커밋을 사진 내용 없이(blob:none) 받음");
    assert.equal(r.g("rev-list", "--count", "orch-screens"), "1", "부모 없는 커밋 하나");
    const tree = r.g("ls-tree", "-r", "--name-only", "orch-screens").split("\n");
    for (const p of ["manifest.json", "README.md", "vercel.json", "pr-5/aaaaaaa/index.json", "pr-5/aaaaaaa/home-webkit-390.png", "pr-6/bbbbbbb/home-390.png"]) assert.ok(tree.includes(p), p);
    const m = JSON.parse(r.g("show", "orch-screens:manifest.json"));
    assert.deepEqual(m.entries.map((x) => [x.pr, x.dir, x.files, x.bytes]), [[6, "pr-6/bbbbbbb", 3, 624], [5, "pr-5/aaaaaaa", 3, 624]]);
    assert.deepEqual(JSON.parse(r.g("show", "orch-screens:vercel.json")), { git: { deploymentEnabled: false } }, "배포 서비스가 이 갈래를 빌드하지 않게");
    assert.equal(r.g("log", "-1", "--format=%an", "orch-screens"), "github-actions[bot]");
  } finally { r.done(); }
});

test("2.153.0 실제 올리기: 서버·git이 내용 없이 받기를 못 하면 거름 없이 다시 받아 올림(남의 사진은 그대로)", () => {
  const r = repo();
  try {
    const t = Date.parse("2026-12-22T00:00:00Z");
    assert.equal(P.publish({ remote: r.remote, files: r.files, index: idx(5, "a".repeat(40), t), now: t, sleep: () => {} }).ok, true);
    // 내용 없이 받기를 강제로 실패시킨다(존재하지 않는 거름 이름). 예전엔 'file 주소 허용 없음'에 기댔는데, GitHub 실행기의 git은
    // file 주소에서도 거름을 허용해 filtered가 true가 됐다(PR #817 CI) — 환경에 기대지 않게 실패를 직접 만든다.
    const b = P.publish({ remote: r.remote, files: r.files, index: idx(6, "b".repeat(40), t + 1), now: t + 1, sleep: () => {}, extraConfig: FILE_OK, filterSpec: "no-such-filter:x" });
    assert.equal(b.ok, true, b.error);
    assert.equal(b.filtered, false);
    assert.ok(r.g("ls-tree", "-r", "--name-only", "orch-screens").split("\n").includes("pr-5/aaaaaaa/home-390.png"));
  } finally { r.done(); }
});

test("2.153.0 실제 올리기 [경계]: 14일 지난 묶음과 같은 PR 세 번째 묶음은 다음 올리기 때 지워짐", () => {
  const r = repo();
  try {
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const up = (pr, c, t) => { const x = P.publish({ remote: r.remote, files: r.files, index: idx(pr, c.repeat(40), t), now: t, sleep: () => {}, extraConfig: FILE_OK }); assert.equal(x.ok, true, x.error); return x.dropped; };
    assert.deepEqual(up(1, "1", t0), []);
    assert.deepEqual(up(2, "2", t0 + 14 * DAY - 5), []);
    assert.deepEqual(up(3, "a", t0 + 14 * DAY), [], "PR 1은 딱 14일 — 남김");
    assert.deepEqual(up(3, "b", t0 + 14 * DAY + 1), ["pr-1/1111111"], "PR 1은 14일+1ms — 지움");
    assert.deepEqual(up(3, "c", t0 + 14 * DAY + 2), ["pr-3/aaaaaaa"], "PR 3은 세 번째로 오래된 묶음을 지움");
    const dirs = [...new Set(r.g("ls-tree", "-r", "--name-only", "orch-screens").split("\n").map((p) => p.split("/").slice(0, 2).join("/")).filter((p) => p.startsWith("pr-")))];
    assert.deepEqual(dirs.sort(), ["pr-2/2222222", "pr-3/bbbbbbb", "pr-3/ccccccc"]);
  } finally { r.done(); }
});

test("2.153.0 실제 올리기: 저장소가 강제 푸시를 막으면 부모를 붙여 이어 쓰고, 원격이 없으면 다섯 번 시도 뒤 실패를 돌려줌(던지지 않음)", () => {
  const r = repo();
  try {
    const t = Date.parse("2026-12-22T00:00:00Z");
    assert.equal(P.publish({ remote: r.remote, files: r.files, index: idx(5, "a".repeat(40), t), now: t, sleep: () => {}, extraConfig: FILE_OK }).ok, true);
    r.g("config", "receive.denyNonFastForwards", "true");
    const b = P.publish({ remote: r.remote, files: r.files, index: idx(6, "b".repeat(40), t + 1), now: t + 1, sleep: () => {}, extraConfig: FILE_OK });
    assert.equal(b.ok, true, b.error);
    assert.equal(b.mode, "append");
    assert.equal(r.g("rev-list", "--count", "orch-screens"), "2");
    let slept = 0;
    const bad = P.publish({ remote: path.join(r.d, "없는-저장소.git"), files: r.files, index: idx(7, "c".repeat(40), t), now: t, sleep: () => { slept++; }, attempts: 3 });
    assert.equal(bad.ok, false);
    assert.equal(bad.attempts, 3);
    assert.equal(slept, 2, "시도 사이에만 쉼");
    assert.match(bad.error, /git /);
  } finally { r.done(); }
});

test("2.153.0 실제 올리기: manifest.json이 깨져 있으면 남의 사진을 지우지 않고 실패", () => {
  const r = repo();
  try {
    const t = Date.parse("2026-12-22T00:00:00Z");
    assert.equal(P.publish({ remote: r.remote, files: r.files, index: idx(5, "a".repeat(40), t), now: t, sleep: () => {}, extraConfig: FILE_OK }).ok, true);
    // 깨진 manifest로 갈래를 바꿔 둠
    const w = path.join(r.d, "w");
    execFileSync("git", ["clone", "-q", "-b", "orch-screens", r.remote, w]);
    fs.writeFileSync(path.join(w, "manifest.json"), "{깨짐");
    execFileSync("git", ["-C", w, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "broken"]);
    execFileSync("git", ["-C", w, "push", "-q", "origin", "orch-screens"]);
    const b = P.publish({ remote: r.remote, files: r.files, index: idx(6, "b".repeat(40), t + 1), now: t + 1, sleep: () => {}, attempts: 1, extraConfig: FILE_OK });
    assert.equal(b.ok, false);
    assert.ok(r.g("ls-tree", "-r", "--name-only", "orch-screens").split("\n").includes("pr-5/aaaaaaa/home-390.png"), "남의 사진 그대로");
  } finally { r.done(); }
});

test("2.153.0 동시에 두 곳이 올리면(끝 커밋이 바뀜) 다시 받아서 둘 다 남김", () => {
  const r = repo();
  try {
    const t = Date.parse("2026-12-22T00:00:00Z");
    assert.equal(P.publish({ remote: r.remote, files: r.files, index: idx(5, "a".repeat(40), t), now: t, sleep: () => {}, extraConfig: FILE_OK }).ok, true);
    // 첫 시도가 새 트리를 만든 뒤·올리기 직전에 다른 올리기가 끼어듦 → 첫 push는 끝 커밋이 바뀌어 거절(force-with-lease) → 다시 받아 올림.
    let calls = 0, slept = 0;
    const b = P.publish({ remote: r.remote, files: r.files, index: idx(6, "b".repeat(40), t + 1), now: t + 1, extraConfig: FILE_OK, sleep: () => { slept++; },
      beforePush: () => { if (calls++ === 0) assert.equal(P.publish({ remote: r.remote, files: r.files, index: idx(7, "c".repeat(40), t + 2), now: t + 2, sleep: () => {}, extraConfig: FILE_OK }).ok, true); } });
    assert.equal(b.ok, true, b.error);
    assert.equal(b.attempts, 2);
    assert.equal(b.mode, "replace", "끝 커밋이 바뀐 거절은 이어 쓰기가 아니라 다시 받기");
    assert.equal(slept, 1);
    assert.equal(r.g("rev-list", "--count", "orch-screens"), "1");
    const dirs = r.g("ls-tree", "-r", "--name-only", "orch-screens").split("\n").filter((p) => p.endsWith("index.json")).sort();
    assert.deepEqual(dirs, ["pr-5/aaaaaaa/index.json", "pr-6/bbbbbbb/index.json", "pr-7/ccccccc/index.json"]);
  } finally { r.done(); }
});

test("2.153.0 PR 번호 정하기: env 숫자 → 그대로, 비면 커밋의 열린 같은 저장소 PR, 못 찾으면 null", async () => {
  assert.equal(await P.resolvePr({ prText: "42", sha: SHA }), 42);
  for (const bad of ["0", "-1", "4.2", "4e2", " ", "abc"]) assert.equal(await P.resolvePr({ prText: bad, sha: SHA }), null, bad);
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push([url, o.headers.authorization]); return { ok: true, json: async () => [
    { number: 7, state: "closed", head: { sha: SHA, repo: { full_name: "o/r" } } },
    { number: 8, state: "open", head: { sha: SHA, repo: { full_name: "fork/r" } } },
    { number: 9, state: "open", head: { sha: SHA, repo: { full_name: "o/r" } } },
  ] }; };
  assert.equal(await P.resolvePr({ prText: "", sha: SHA, repo: "o/r", token: "t", fetchImpl }), 9);
  assert.deepEqual(calls, [[`https://api.github.com/repos/o/r/commits/${SHA}/pulls`, "Bearer t"]]);
  assert.equal(await P.resolvePr({ prText: "", sha: SHA, repo: "o/r", token: "t", fetchImpl: async () => ({ ok: false }) }), null);
  assert.equal(await P.resolvePr({ prText: "", sha: SHA, repo: "o/r", token: "t", fetchImpl: async () => { throw new Error("net"); } }), null);
  assert.equal(await P.resolvePr({ prText: "", sha: "short", repo: "o/r", token: "t", fetchImpl }), null);
  assert.equal(await P.resolvePr({ prText: undefined, sha: SHA, repo: "o/r", token: "", fetchImpl }), null);
});

test("2.153.0 스크립트 전체: 입력이 없거나 사진이 없으면 0으로 끝나고 아무것도 올리지 않음(검사를 막지 않음)", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pubmain-"));
  const run = (env, args = [d]) => execFileSync("node", [path.join(ROOT, "scripts/orch/screens-publish.mjs"), ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  try {
    assert.match(run({}), /입력 부족/);
    assert.match(run({ GITHUB_REPOSITORY: "o/r", SCREENS_SHA: SHA }), /올릴 폰 폭 사진 없음/);
    fs.writeFileSync(path.join(d, "a-390.png"), png());
    assert.match(run({ GITHUB_REPOSITORY: "o/r", SCREENS_SHA: SHA, SCREENS_PR: "" }), /열린 PR을 못 찾음/);
    assert.match(run({ GITHUB_REPOSITORY: "o/r", SCREENS_SHA: SHA, SCREENS_PR: "3" }), /BOT_PAT 없음/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// ── 워크플로: 올리기 잡의 권한·조건 ──
const WF = fs.readFileSync(path.join(ROOT, ".github/workflows/engine-orchestrator.yml"), "utf8");
function job(name) {
  const lines = WF.split("\n");
  const i = lines.findIndex((l) => l === `  ${name}:`);
  assert.ok(i >= 0, `${name} 잡 없음`);
  let j = i + 1;
  while (j < lines.length && !/^  [\w-]+:\s*$/.test(lines[j])) j++;
  return lines.slice(i, j).join("\n");
}

test("2.153.0 워크플로: screens-publish 잡은 ci가 끝난 같은 저장소 PR만, GITHUB_TOKEN은 읽기만(contents: write 없음), 쓰기 열쇠 BOT_PAT은 올리기 단계 하나에만", () => {
  const j = job("screens-publish");
  assert.match(j, /github\.event_name == 'workflow_run'/);
  assert.match(j, /github\.event\.workflow\.name == 'ci'/);
  assert.match(j, /github\.event\.workflow_run\.event == 'pull_request'/);
  assert.match(j, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/, "포크 PR은 안 함");
  const perms = /\n    permissions:\n((?:      .*\n)+)/.exec(j + "\n")[1].trim().split("\n").map((l) => l.trim()).sort();
  assert.deepEqual(perms, ["actions: read", "contents: read", "pull-requests: read"]);
  assert.doesNotMatch(WF, /contents:\s*write/, "엔진 본문 어디에도 GITHUB_TOKEN 쓰기 권한 없음");
  const steps = j.split(/\n      - /).slice(1);
  const withPat = steps.filter((s) => /secrets\.BOT_PAT/.test(s));
  assert.equal(withPat.length, 1, "BOT_PAT은 한 단계에만");
  assert.match(withPat[0], /screens-publish\.mjs/);
  assert.match(withPat[0], /continue-on-error: true/, "올리기 실패가 잡을 실패로 만들지 않음");
  const dl = steps.find((s) => /download-artifact/.test(s));
  assert.ok(dl, "artifact 받기 단계");
  assert.match(dl, /continue-on-error: true/);
  assert.match(dl, /run-id: \$\{\{ github\.event\.workflow_run\.id \}\}/);
  assert.doesNotMatch(dl, /BOT_PAT/, "받기는 읽기 열쇠(github.token)로");
  assert.doesNotMatch(j, /actions\/checkout|npm (ci|install)|npx /, "PR 코드를 받지도 돌리지도 않음");
  assert.doesNotMatch(j, /concurrency:/, "기다리는 실행을 버리는 그룹 없음 — 겹침은 스크립트가 다시 시도");
});

test("2.153.0 워크플로: 올리기 잡 권한은 호출 파일(orchestrator.yml)이 주는 권한 안 — 프로젝트 호출 파일을 고칠 필요 없음", () => {
  const caller = fs.readFileSync(path.join(ROOT, ".github/workflows/orchestrator.yml"), "utf8");
  const grant = Object.fromEntries(/\n    permissions:\n((?:      .*\n)+)/.exec(caller)[1].trim().split("\n").map((l) => l.trim().split(/:\s*/)));
  const lvl = { none: 0, read: 1, write: 2 };
  const need = Object.fromEntries(/\n    permissions:\n((?:      .*\n)+)/.exec(job("screens-publish") + "\n")[1].trim().split("\n").map((l) => l.trim().split(/:\s*/)));
  for (const [k, v] of Object.entries(need)) assert.ok((lvl[grant[k]] ?? 0) >= lvl[v], `${k}: ${v} 필요, 호출 파일은 ${grant[k] ?? "없음"}`);
  assert.match(caller, /BOT_PAT: \$\{\{ secrets\.BOT_PAT \}\}/, "호출 파일이 BOT_PAT을 넘김");
  assert.match(caller, /workflows: \[ci,/, "ci가 끝나면 깨어남");
});

test("2.153.0 갈래 정리(cleanup-branches)는 orch-screens를 지우지 않음 — 합쳐진 PR의 head가 아님", () => {
  const r = prunable({ branches: [{ name: P.BRANCH, sha: "s" }, { name: "x", sha: "h" }], prs: [{ number: 1, state: "closed", head: "x", sha: "h", base: "main", mergedAt: "2026-12-01T00:00:00Z" }] });
  assert.deepEqual(r.del.map((d) => d.name), ["x"]);
});

test("2.153.0 사진 확인 글: PR 번호를 알면 갈래 위치와 받는 명령을 적고, 재사용이면 사진을 찍은 스텝 PR 번호·커밋, 모르면 예전 글 그대로", () => {
  const t = screenAskText({ sha: SHA, files: ["app/a.tsx"], where: "이 PR", repo: "o/r", pr: 12 });
  assert.match(t, /갈래 `orch-screens`의 `pr-12\/0123456\/`/);
  assert.match(t, /fetch-screens\.mjs o\/r 12 --sha 0123456/);
  const s = screenAskText({ sha: SHA, files: ["app/a.tsx"], where: "#1", repo: "o/r", pr: 30, photosSha: "a".repeat(40), photosPr: 29 });
  assert.match(s, /pr-29\/aaaaaaa/);
  assert.doesNotMatch(s, /pr-30/);
  assert.doesNotMatch(screenAskText({ sha: SHA, files: ["a"], where: "#1", repo: "o/r" }), /orch-screens/);
  assert.doesNotMatch(screenAskText({ sha: SHA, files: ["a"], where: "#1", repo: "o/r", pr: 30, photosSha: "a".repeat(40) }), /orch-screens/, "재사용인데 스텝 PR 번호를 모르면 줄 없음(틀린 위치를 적지 않음)");
});

test("2.155.0 세로로 긴 화면(패치노트 4MB대)도 올라감 — #819에서 3MB 한도로 빠졌던 것", () => {
  const e = (name, bytes) => ({ name, bytes, png: true });
  const r = P.selectShots([e("patch-notes-390.png", 4_500_000), e("patch-notes-webkit-390.png", 9_000_000), e("huge-390.png", P.MAX_FILE + 1)]);
  assert.deepEqual(r.files.map((f) => f.name).sort(), ["patch-notes-390.png", "patch-notes-webkit-390.png"]);
  assert.deepEqual(r.skipped.map((x) => x.name), ["huge-390.png"]);
  assert.equal(P.MAX_FILE, 10 * 1024 * 1024);
  assert.ok(P.MAX_TOTAL >= 2 * P.MAX_FILE, "한 묶음에 큰 사진 두 장은 들어가야 함");
  assert.ok(P.BRANCH_CAP >= 8 * P.MAX_TOTAL, "갈래가 묶음 여러 개를 담아야 함");
});

test("2.155.0 [경계] 한 장 딱 10MB는 올리고, 아주 큰 값·NaN·Infinity·0·음수 크기는 올리지 않음", () => {
  const e = (name, bytes) => ({ name, bytes, png: true });
  const r = P.selectShots([e("edge-390.png", P.MAX_FILE), e("max-390.png", Number.MAX_VALUE), e("nan-390.png", NaN), e("inf-390.png", Infinity), e("zero-390.png", 0), e("neg-390.png", -5)]);
  assert.deepEqual(r.files.map((f) => f.name), ["edge-390.png"]);
  assert.deepEqual(r.skipped.map((x) => x.name).sort(), ["inf-390.png", "max-390.png", "nan-390.png", "neg-390.png", "zero-390.png"]);
});

// 2.184.0 [버그] 찍힌 사진이 전부 빠지면(크기 한도 등) 묶음을 아예 안 올려, 확인 부탁 글이 '사진 올리는 중'으로 끝없이 남았다(#873 검수 참고).
// 찍힌 PNG가 있으면 0장 묶음(index.json과 빠진 이유)을 올려 '사진 실패(0장)'로 보이게 한다. 폴더가 비었으면(검사 건너뜀) 그대로 안 올림.
test("2.184.0 [버그] zeroIndexNeeded: 찍힌 PNG가 하나라도 있으면 0장이어도 묶음을 올림, 비었거나 PNG가 없으면 안 올림", () => {
  assert.equal(P.zeroIndexNeeded([{ name: "patch-notes-390.png", bytes: 20e6, png: true }]), true);
  assert.equal(P.zeroIndexNeeded([{ name: "home-1280.png", bytes: 1, png: true }]), true, "넓은 폭만 있어도 찍힌 것");
  assert.equal(P.zeroIndexNeeded([]), false);
  assert.equal(P.zeroIndexNeeded(null), false);
  assert.equal(P.zeroIndexNeeded(undefined), false);
  assert.equal(P.zeroIndexNeeded([{ name: "notes.txt" }, null, { name: 3 }]), false);
});

test("2.184.0 [버그] 스크립트 전체: 사진이 전부 한도로 빠져도 '올릴 사진 없음'으로 끝내지 않고 올리기로 감(BOT_PAT 없음 단계까지)", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pubzero-"));
  const run = (env) => execFileSync("node", [path.join(ROOT, "scripts/orch/screens-publish.mjs"), d], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  try {
    fs.writeFileSync(path.join(d, "home-1280.png"), png());   // 폰 폭이 아니라 빠짐
    const out = run({ GITHUB_REPOSITORY: "o/r", SCREENS_SHA: SHA, SCREENS_PR: "3" });
    assert.doesNotMatch(out, /올릴 폰 폭 사진 없음/);
    assert.match(out, /BOT_PAT 없음/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("2.184.0 실제 올리기: 0장 묶음은 index.json(빠진 이유)만 올라가고, 엔진 확인 글은 '사진 실패(0장)'로 읽음", async () => {
  const r = repo();
  try {
    const t = Date.parse("2026-12-23T00:00:00Z");
    const index = P.buildIndex({ repo: "o/r", pr: 9, sha: "c".repeat(40), publishedAt: new Date(t).toISOString(), files: [], skipped: [{ name: "patch-notes-390.png", reason: "한 장 크기 한도 넘음" }] });
    const a = P.publish({ remote: r.remote, files: [], index, now: t, sleep: () => {}, extraConfig: FILE_OK });
    assert.equal(a.ok, true, a.error);
    const tree = r.g("ls-tree", "-r", "--name-only", "orch-screens").split("\n");
    assert.ok(tree.includes("pr-9/ccccccc/index.json"));
    assert.ok(!tree.some((p) => p.startsWith("pr-9/ccccccc/") && p.endsWith(".png")));
    const got = JSON.parse(r.g("show", "orch-screens:pr-9/ccccccc/index.json"));
    const { photoStatus } = await import("./screen-gate.mjs");
    assert.match(photoStatus(got).line, /사진 실패\(0장\)[\s\S]*빠짐 1장/);
  } finally { r.done(); }
});

// 2.217.0 재발 방지: main push CI 사진도 main 묶음으로 올려 최종 PR이 고치기 전 사진과 픽셀로 비교한다(사진이 같으면 확인 없이 넘어감).
test("2.217.0 main 묶음: push·기본 갈래일 때만, 정리는 main 최근 KEEP_MAIN개", () => {
  assert.equal(P.mainPush({ SCREENS_EVENT: "push", SCREENS_BRANCH: "main" }), true);
  assert.equal(P.mainPush({ SCREENS_EVENT: "push", SCREENS_BRANCH: "trunk", SCREENS_DEFAULT_BRANCH: "trunk" }), true);
  assert.equal(P.mainPush({ SCREENS_EVENT: "push", SCREENS_BRANCH: "orch/run-1" }), false, "다른 갈래 push");
  assert.equal(P.mainPush({ SCREENS_EVENT: "pull_request", SCREENS_BRANCH: "main" }), false, "PR");
  assert.equal(P.mainPush({ SCREENS_EVENT: "push", SCREENS_BRANCH: "" }), false, "갈래 이름 없음");
  assert.equal(P.mainPush({}), false);
  const now = Date.parse("2026-12-23T00:00:00Z");
  const mains = Array.from({ length: P.KEEP_MAIN + 2 }, (_, i) => ({ pr: 0, sha: "x", dir: `main/${String(i).padStart(7, "0")}`, publishedAt: new Date(now - (i + 1) * 3600e3).toISOString(), bytes: 1 }));
  const add = { pr: 0, sha: "y", dir: "main/abcdef0", publishedAt: new Date(now).toISOString(), bytes: 1 };
  const r = P.planPrune({ entries: [...mains, { pr: 5, sha: "z", dir: "pr-5/5555555", publishedAt: new Date(now).toISOString(), bytes: 1 }], add, now });
  assert.equal(r.keep.filter((x) => x.pr === 0).length, P.KEEP_MAIN, "main은 최근 것만");
  assert.ok(r.keep.some((x) => x.dir === "pr-5/5555555"), "PR 묶음은 따로 셈");
  assert.ok(r.drop.length === 3 && r.drop.includes(`main/${String(P.KEEP_MAIN + 1).padStart(7, "0")}`));
  assert.deepEqual(P.planPrune({ entries: [{ pr: 0, sha: "x", dir: "pr-0/1234567", publishedAt: new Date(now).toISOString(), bytes: 1 }], now }).keep, [], "pr 0인데 main/ 폴더가 아니면 형식 밖");
  const src = fs.readFileSync(path.join(ROOT, "scripts/orch/screens-publish.mjs"), "utf8");
  assert.match(src, /files: onMain \? \[\] : pick, index/, "main은 사진 파일 없이 지문만(갈래 150MB에서 PR 사진을 밀어내지 않게)");
  const idx = P.buildIndex({ repo: "o/r", pr: 0, sha: SHA, publishedAt: "2026-12-23T00:00:00.000Z", files: [], shots: [] });
  assert.equal(idx.dir, "main/0123456");
});

test("2.217.0 [잘림] 픽셀 지문은 자르기 전 원본으로 — 잘린 아래쪽만 달라도 다른 지문", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "px-"));
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const chunk = (type, data) => { const td = Buffer.concat([Buffer.from(type, "latin1"), data]); let c = 0xffffffff; for (const x of td) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); const len = Buffer.alloc(4), end = Buffer.alloc(4); len.writeUInt32BE(data.length); end.writeUInt32BE((c ^ 0xffffffff) >>> 0); return Buffer.concat([len, td, end]); };
  const W = 40, H = 400;
  const shot = (last) => {   // 압축이 안 되는 무늬 + 맨 아랫줄만 last
    const raw = Buffer.alloc((W * 3 + 1) * H);
    let x = 7;
    for (let y = 0; y < H; y++) for (let i = 1; i <= W * 3; i++) { x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff; raw[y * (W * 3 + 1) + i] = y === H - 1 ? last : x >> 16; }
    const h = Buffer.alloc(13); h.writeUInt32BE(W, 0); h.writeUInt32BE(H, 4); h[8] = 8; h[9] = 2;
    return Buffer.concat([PNG.subarray(0, 8), chunk("IHDR", h), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  };
  const entry = (last) => { const file = path.join(dir, `s${last}.png`); fs.writeFileSync(file, shot(last)); return { name: `home-390.png`, png: true, bytes: fs.statSync(file).size, file }; };
  const [a, b, c] = [1, 2, 1].map((v, i) => P.shrinkLong([P.withPixels(entry(v))], { maxFile: 20_000, tmpDir: path.join(dir, `t${i}`) })[0]);
  assert.ok(a.cropped && a.cropped.rows < H, "길어서 윗부분만 올림");
  assert.deepEqual(fs.readFileSync(a.file), fs.readFileSync(b.file), "올린 사진(윗부분)은 같지만");
  assert.match(a.pixels, /^[0-9a-f]{64}$/);
  assert.notEqual(a.pixels, b.pixels, "잘린 아랫줄이 다르면 다른 지문");
  assert.equal(a.pixels, c.pixels);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("2.217.0 [경계] main 묶음 정리: 기한이 딱 된 것은 남기고 지난 것은 지움, 이상한 번호(아주 큰 값·음수·소수)와 번호가 어긋난 폴더는 지움", () => {
  const now = Date.parse("2026-12-23T12:00:00Z"), DAY = 86400e3;
  const e = (pr, dir, ageMs) => ({ pr, dir, sha: "a".repeat(40), publishedAt: new Date(now - ageMs).toISOString(), bytes: 1, files: 1 });
  const add = e(0, "main/aaaaaaa", 0);
  const entries = [e(0, "main/1111111", P.KEEP_DAYS * DAY), e(0, "main/2222222", P.KEEP_DAYS * DAY + 1000),
    e(1e308, "main/3333333", 0), e(-1, "main/4444444", 0), e(0.5, "main/5555555", 0), e(3, "main/6666666", 0), e(0, "pr-3/7777777", 0)];
  const plan = P.planPrune({ entries, add, dirs: entries.map((x) => x.dir), now });
  assert.deepEqual(plan.keep.map((x) => x.dir).sort(), ["main/1111111", "main/aaaaaaa"]);
  for (const x of entries.slice(1)) assert.ok(plan.drop.includes(x.dir), `${x.dir} 지움`);
});

test("2.217.0 비교 목록(shots): 찍은 PNG 전부 — 넓은 폭·폭 없는 이름·한도로 빠진 것·100장 넘게도, 지문 없으면 null, 너무 많으면 목록 없음", () => {
  const px = "a".repeat(64), many = Array.from({ length: 170 }, (_, i) => ({ name: `s${i}-390.png`, pixels: px }));
  const l = P.compareList([{ name: "home-1280.png", pixels: px }, { name: "switch.png", pixels: null }, { name: "home-320.png", pixels: "nope" }, ...many]);
  assert.equal(l.length, 173);
  assert.deepEqual(l.filter((x) => !x.name.startsWith("s1") && /home|switch/.test(x.name)), [{ name: "home-1280.png", pixels: px }, { name: "home-320.png", pixels: null }, { name: "switch.png", pixels: null }]);
  assert.equal(P.compareList(Array.from({ length: P.MAX_COMPARE + 1 }, () => ({ name: "a.png" }))), null, "말없이 자르지 않음");
  assert.equal(P.compareList(Array.from({ length: P.MAX_COMPARE }, () => ({ name: "a.png" }))).length, P.MAX_COMPARE);
  const idx = P.buildIndex({ repo: "o/r", pr: 3, sha: SHA, publishedAt: "2026-12-23T00:00:00.000Z", files: [], shots: l });
  assert.equal(idx.shots.length, 173);
  assert.ok(!("shots" in P.buildIndex({ repo: "o/r", pr: 3, sha: SHA, publishedAt: "2026-12-23T00:00:00.000Z", files: [] })));
});

test("2.217.0 워크플로: 사진을 올린 뒤 최종 PR과 main으로 연 PR(2.270.0)만 다시 판정 — 쓰기 권한은 사진을 만지지 않는 따로 둔 잡에만", () => {
  const j = job("screens-wake");
  assert.match(j, /needs: screens-publish/);
  assert.match(j, /startsWith\(github\.event\.workflow_run\.head_branch, 'orch\/run-'\)/, "다른 PR은 깨우지 않음");
  assert.match(j, /\(!contains\(github\.event\.workflow_run\.head_branch, '-step-'\) \|\| github\.event\.workflow_run\.pull_requests\[0\]\.base\.ref == github\.event\.repository\.default_branch\) &&/, "통합 갈래로 가는 스텝 PR(orch/run-N-step-M)은 깨우지 않음");
  assert.match(j, /pull_requests\[0\]\.number/, "번호가 없으면 전체 순찰을 부르지 않음");
  assert.match(j, /gh workflow run orchestrator\.yml/);
  assert.doesNotMatch(j, /BOT_PAT|download-artifact|node /);
  assert.deepEqual(/\n    permissions:\n((?:      .*\n)+)/.exec(j + "\n")[1].trim(), "actions: write");
});
