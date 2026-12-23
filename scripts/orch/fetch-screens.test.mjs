// 엔진 2.153.0 재발 방지: PM이 갈래 orch-screens에서 사진을 받는 CLI(인자·묶음 고르기·1MB 넘는 사진은 git blobs API·없는 것은 분명한 오류).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs, pickEntry, fetchScreens, readText, DEFAULT_ROOT } from "./fetch-screens.mjs";
import * as P from "./screens-publish.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SHA = "0123456789abcdef0123456789abcdef01234567";

test("2.153.0 fetch-screens 인자: 저장소·PR 번호·폴더·--sha, 기본 폴더 /mnt/project-files/screens/<repo>-<PR>", () => {
  assert.deepEqual(parseArgs(["o/r", "12"]), { repo: "o/r", pr: 12, out: path.join(DEFAULT_ROOT, "r-12"), sha: null });
  assert.equal(DEFAULT_ROOT, "/mnt/project-files/screens");
  assert.deepEqual(parseArgs(["o/r", "12", "/tmp/x", "--sha", "ABCDEF1"]), { repo: "o/r", pr: 12, out: "/tmp/x", sha: "abcdef1" });
  assert.deepEqual(parseArgs(["--sha=abcdef1234", "o/r", "3"]).sha, "abcdef1234");
  const bad = [[], ["o/r"], ["o", "1"], ["o/r/x", "1"], ["../r", "1"], ["o/..", "1"], ["o/r", "0"], ["o/r", "-1"], ["o/r", "1.5"], ["o/r", "abc"], ["o/r", "1234567890"], ["o/r", "1", "a", "b"], ["o/r", "1", "--sha", "xyz"], ["o/r", "1", "--sha"], ["o/r", "1", "--sha", "abc12"], ["o/r", "1", "--force"], ["o r", "1"]];
  for (const a of bad) assert.ok(parseArgs(a).error, JSON.stringify(a));
});

test("2.153.0 묶음 고르기: --sha가 없으면 그 PR의 가장 최근, 있으면 앞자리가 맞는 것, 형식이 깨진 항목은 무시", () => {
  const m = { entries: [
    { pr: 5, sha: "a".repeat(40), dir: "pr-5/aaaaaaa", publishedAt: "2026-12-20T00:00:00Z" },
    { pr: 5, sha: "b".repeat(40), dir: "pr-5/bbbbbbb", publishedAt: "2026-12-21T00:00:00Z" },
    { pr: 6, sha: "c".repeat(40), dir: "pr-6/ccccccc", publishedAt: "2026-12-22T00:00:00Z" },
    { pr: 5, sha: "d".repeat(40), dir: "../../etc", publishedAt: "2026-12-23T00:00:00Z" },
    { pr: 5, dir: "pr-5/eeeeeee", publishedAt: "2026-12-24T00:00:00Z" },
    null,
  ] };
  assert.equal(pickEntry(m, 5).dir, "pr-5/bbbbbbb");
  assert.equal(pickEntry(m, 5, "aaaaaaa").dir, "pr-5/aaaaaaa");
  assert.equal(pickEntry(m, 5, "A".repeat(40)).dir, "pr-5/aaaaaaa", "대문자 커밋도");
  assert.equal(pickEntry(m, 5, "ccccccc"), null, "다른 PR의 커밋");
  assert.equal(pickEntry(m, 7), null);
  assert.equal(pickEntry({}, 5), null);
  assert.equal(pickEntry(null, 5), null);
});

// 가짜 GitHub API: 로컬 bare 저장소의 orch-screens 갈래로 contents·git blobs API를 흉내. contents는 limit 바이트 넘는 파일 내용을 비움(실제 1MB).
function fakeApi(remote, { limit = 1_000_000, repo = "o/r" } = {}) {
  const g = (...a) => execFileSync("git", ["-C", remote, ...a], { maxBuffer: 64 << 20 });
  const calls = [];
  const get = async (p) => {
    calls.push(p);
    let m = new RegExp(`^repos/${repo}/git/blobs/([0-9a-f]{40})$`).exec(p);
    if (m) { const c = g("cat-file", "blob", m[1]); return { sha: m[1], size: c.length, encoding: "base64", content: c.toString("base64").replace(/(.{60})/g, "$1\n") }; }
    m = new RegExp(`^repos/${repo}/contents/(.*)\\?ref=orch-screens$`).exec(p);
    if (!m) return null;
    let ls;
    try { ls = g("ls-tree", "-l", "orch-screens", "--", m[1].replace(/\/$/, "")).toString().trim(); } catch { return null; }
    if (!ls) return null;
    const [meta, name] = ls.split("\t");
    const [, type, sha, size] = meta.split(/\s+/);
    if (type === "tree") {
      return g("ls-tree", "-l", `orch-screens:${m[1]}`).toString().trim().split("\n").map((l) => { const [mt, n] = l.split("\t"); const [, t, s, z] = mt.split(/\s+/); return { type: t === "tree" ? "dir" : "file", name: n, path: `${m[1]}/${n}`, sha: s, size: Number(z) || 0 }; });
    }
    const big = Number(size) > limit;
    return { type: "file", name: path.basename(name), path: name, sha, size: Number(size), encoding: big ? "none" : "base64", content: big ? "" : g("cat-file", "blob", sha).toString("base64") };
  };
  return { get, calls };
}

function setup(sizes = { "home-webkit-390.png": 300, "home-390.png": 1_200_000 }) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-"));
  const remote = path.join(d, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  const shots = path.join(d, "shots");
  fs.mkdirSync(shots);
  for (const [n, z] of Object.entries(sizes)) fs.writeFileSync(path.join(shots, n), Buffer.concat([PNG, Buffer.alloc(z, n.length)]));
  const entries = P.collect(shots);
  const sel = P.selectShots(entries);
  const files = sel.files.map((f) => ({ ...f, file: entries.find((x) => x.name === f.name).file }));
  const pub = (pr, sha, t) => { const r = P.publish({ remote, files, index: P.buildIndex({ repo: "o/r", pr, sha, publishedAt: new Date(t).toISOString(), files, skipped: sel.skipped }), now: t, sleep: () => {} }); assert.equal(r.ok, true, r.error); };
  return { d, remote, pub, shots, done: () => fs.rmSync(d, { recursive: true, force: true }) };
}

test("2.153.0 받기: 가장 최근 묶음의 사진을 모두 받고, 1MB 넘는 사진은 git blobs API로 받아 원본과 바이트가 같음", async () => {
  const s = setup();
  try {
    const t = Date.parse("2026-12-22T00:00:00Z");
    s.pub(5, "a".repeat(40), t);
    s.pub(5, SHA, t + 1000);
    const api = fakeApi(s.remote);
    const out = path.join(s.d, "out");
    const r = await fetchScreens({ repo: "o/r", pr: 5, out, get: api.get });
    assert.equal(r.dir, "pr-5/0123456");
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.saved.map((p) => path.basename(p)), ["home-webkit-390.png", "home-390.png"]);
    for (const p of r.saved) assert.ok(fs.readFileSync(p).equals(fs.readFileSync(path.join(s.shots, path.basename(p)))), p);
    assert.ok(fs.statSync(path.join(out, "home-390.png")).size > 1_000_000, "1MB 넘는 사진");
    assert.ok(api.calls.filter((c) => c.includes("/git/blobs/")).length >= 2, "사진은 blobs API");
    const older = await fetchScreens({ repo: "o/r", pr: 5, out: path.join(s.d, "out2"), sha: "aaaaaaa", get: api.get });
    assert.equal(older.dir, "pr-5/aaaaaaa");
  } finally { s.done(); }
});

test("2.153.0 받기: manifest·index가 contents API 한도를 넘어 내용이 비면 blobs API로 다시 읽음", async () => {
  const s = setup({ "a-390.png": 50 });
  try {
    s.pub(9, SHA, Date.parse("2026-12-22T00:00:00Z"));
    const api = fakeApi(s.remote, { limit: 10 });
    const text = await readText(api.get, "o/r", "manifest.json");
    assert.equal(JSON.parse(text).entries[0].pr, 9);
    assert.ok(api.calls.some((c) => c.includes("/git/blobs/")));
    const r = await fetchScreens({ repo: "o/r", pr: 9, out: path.join(s.d, "o"), get: api.get });
    assert.equal(r.saved.length, 1);
    assert.equal(await readText(api.get, "o/r", "없는.json"), null);
    await assert.rejects(readText(api.get, "o/r", "pr-9"), /파일이 아님/);
  } finally { s.done(); }
});

test("2.153.0 받기: 갈래·manifest가 없음 / PR 묶음 없음 / 깨진 manifest·index는 무엇이 없는지 알려 주는 오류", async () => {
  await assert.rejects(fetchScreens({ repo: "o/r", pr: 1, out: "/tmp/never", get: async () => null }), /사진 갈래 `orch-screens`.*없음/);
  const file = (obj) => ({ type: "file", encoding: "base64", content: Buffer.from(typeof obj === "string" ? obj : JSON.stringify(obj)).toString("base64"), sha: "x" });
  await assert.rejects(fetchScreens({ repo: "o/r", pr: 1, out: "/tmp/never", get: async () => file("{깨짐") }), /manifest\.json이 깨짐/);
  const man = { entries: [{ pr: 2, sha: "a".repeat(40), dir: "pr-2/aaaaaaa", publishedAt: "2026-12-22T00:00:00Z" }] };
  await assert.rejects(fetchScreens({ repo: "o/r", pr: 1, out: "/tmp/never", get: async () => file(man) }), /PR #1의 사진 묶음이 없음 — 화면 검사를 건너뛰었거나/);
  await assert.rejects(fetchScreens({ repo: "o/r", pr: 2, sha: "bbbbbbb", out: "/tmp/never", get: async () => file(man) }), /커밋 bbbbbbb의 사진 묶음이 없음 \(있는 커밋: aaaaaaa\)/);
  const noIndex = async (p) => (p.includes("manifest.json") ? file(man) : null);
  await assert.rejects(fetchScreens({ repo: "o/r", pr: 2, out: "/tmp/never", get: noIndex }), /index\.json이 없음/);
  const badIndex = async (p) => (p.includes("manifest.json") ? file(man) : file("nope"));
  await assert.rejects(fetchScreens({ repo: "o/r", pr: 2, out: "/tmp/never", get: badIndex }), /index\.json이 깨짐/);
});

test("2.153.0 받기: index의 위험한 이름(../, 공백)은 저장하지 않고, PNG가 아닌·크기가 다른·갈래에 없는 사진은 문제로 알림", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "fetchbad-"));
  try {
    const b64 = (buf) => buf.toString("base64");
    const pngBuf = Buffer.concat([PNG, Buffer.alloc(10)]);
    const man = { entries: [{ pr: 2, sha: SHA, dir: "pr-2/0123456", publishedAt: "2026-12-22T00:00:00Z" }] };
    const index = { schema: 1, sha: SHA, files: [{ name: "../../evil-390.png" }, { name: "a b-390.png" }, { name: "ok-390.png" }, { name: "txt-390.png" }, { name: "size-390.png" }, { name: "gone-390.png" }] };
    const listing = [
      { type: "file", name: "ok-390.png", sha: "s1", size: pngBuf.length },
      { type: "file", name: "txt-390.png", sha: "s2", size: 5 },
      { type: "file", name: "size-390.png", sha: "s3", size: 999 },
      { type: "file", name: "../../evil-390.png", sha: "s4", size: pngBuf.length },
    ];
    const blobs = { s1: b64(pngBuf), s2: b64(Buffer.from("hello")), s3: b64(pngBuf), s4: b64(pngBuf) };
    const get = async (p) => {
      if (p.includes("manifest.json")) return { type: "file", encoding: "base64", content: b64(Buffer.from(JSON.stringify(man))) };
      if (p.includes("index.json")) return { type: "file", encoding: "base64", content: b64(Buffer.from(JSON.stringify(index))) };
      if (p.includes("/contents/pr-2/0123456?")) return listing;
      const m = /git\/blobs\/(\w+)$/.exec(p);
      return m ? { content: blobs[m[1]], encoding: "base64" } : null;
    };
    const out = path.join(d, "out");
    const r = await fetchScreens({ repo: "o/r", pr: 2, out, get });
    assert.deepEqual(r.saved, [path.join(out, "ok-390.png")]);
    assert.equal(r.problems.length, 5);
    assert.match(r.problems.join("\n"), /이름 규칙 밖.*evil/);
    assert.match(r.problems.join("\n"), /txt-390\.png: PNG가 아니거나/);
    assert.match(r.problems.join("\n"), /size-390\.png: 크기가 다름/);
    assert.match(r.problems.join("\n"), /gone-390\.png: 갈래에 없음/);
    assert.deepEqual(fs.readdirSync(out), ["ok-390.png"]);
    assert.ok(!fs.existsSync(path.join(d, "evil-390.png")));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("2.153.0 fetch-screens 명령: 잘못된 인자는 쓰는 법과 함께 2로 끝남", () => {
  let code = 0, err = "";
  try { execFileSync("node", [path.join(ROOT, "scripts/orch/fetch-screens.mjs"), "o/r"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { code = e.status; err = e.stderr; }
  assert.equal(code, 2);
  assert.match(err, /쓰는 법: fetch-screens\.mjs <owner\/repo> <PR 번호>/);
});

test("2.210.0 'main'은 main 묶음(pr 0, main/<커밋>)을 고름", () => {
  const a = parseArgs(["o/r", "main", "--sha", "abcdef1"], { root: "/tmp" });
  assert.equal(a.pr, 0);
  assert.equal(a.out, "/tmp/r-main");
  const m = { entries: [{ pr: 0, sha: "abcdef1234", dir: "main/abcdef1", publishedAt: "2026-12-23T00:00:00Z" }, { pr: 0, sha: "abcdef1999", dir: "pr-0/abcdef1", publishedAt: "2026-12-23T01:00:00Z" }] };
  assert.equal(pickEntry(m, 0, "abcdef1").dir, "main/abcdef1", "pr 0은 main/ 폴더만");
  assert.equal(parseArgs(["o/r", "0"]).error?.startsWith("PR 번호 형식 아님"), true, "숫자 0은 그대로 거부");
});
