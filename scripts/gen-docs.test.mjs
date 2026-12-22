// scripts/gen-docs.mjs 단위·CLI 테스트 (IMPROVE_2026-12 PR5 10번). 가짜 저장소 이름만 쓴다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeValues, applyGen, GEN_FILES } from "./gen-docs.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "gen-docs.mjs");
const P = (repo, run, control) => ({ repo, connection: { run, control } });
const reg = (...projects) => ({ projects });
const VALUES = { "engine-version": "2.15.0", projects: "`o/a`", connection: "C" };

test("① engine-version·projects 값", () => {
  const v = computeValues({ version: " 2.15.0\n", registry: reg(P("o/a", "r", null), P("o/b", "r", "c")) });
  assert.equal(v["engine-version"], "2.15.0");
  assert.equal(v.projects, "`o/a`, `o/b`");
});

test("② connection 세 경우", () => {
  const f = computeValues({ version: "1.0.0", registry: reg(P("o/a", "r", "c"), { repo: "o/b" }) }).connection;
  assert.equal(f, "연결 판정(check-projects C1): 실행 기록 1/2곳, 제어 기록 1/2곳, 제어 미확인 1곳, C1 ❌");
  const w = computeValues({ version: "1.0.0", registry: reg(P("o/a", "r", "c"), P("o/b", "r", null)) }).connection;
  assert.equal(w, "연결 판정(check-projects C1): 실행 기록 2/2곳, 제어 기록 1/2곳, 제어 미확인 1곳, C1 ⚠️");
  const o = computeValues({ version: "1.0.0", registry: reg(P("o/a", "r", "c"), P("o/b", "r", "c")) }).connection;
  assert.equal(o, "연결 판정(check-projects C1): 실행 기록 2/2곳, 제어 기록 2/2곳, 제어 미확인 0곳, C1 ✅");
});

test("③ applyGen 갱신·멱등·한 줄 두 구간", () => {
  const t = "a <!-- gen:engine-version -->1.0.0<!-- /gen:engine-version --> b <!-- gen:projects -->x<!-- /gen:projects --> c";
  const r = applyGen(t, VALUES);
  assert.equal(r.text, "a <!-- gen:engine-version -->2.15.0<!-- /gen:engine-version --> b <!-- gen:projects -->`o/a`<!-- /gen:projects --> c");
  assert.deepEqual(r.changed, ["engine-version", "projects"]);
  assert.deepEqual(r.errors, []);
  const r2 = applyGen(r.text, VALUES);
  assert.equal(r2.text, r.text);
  assert.deepEqual(r2.changed, []);
});

test("④ 표식 오류는 줄 원문 보존, 다른 줄은 갱신", () => {
  const good = "<!-- gen:engine-version -->1<!-- /gen:engine-version -->";
  const cases = [
    ["닫힘 없음", "<!-- gen:projects -->x"],
    ["모르는 이름", "<!-- gen:fakemark-name-qzx -->v<!-- /gen:fakemark-name-qzx -->"],
    ["중첩", "<!-- gen:projects -->x<!-- gen:projects -->y<!-- /gen:projects -->"],
    ["중첩", "<!-- gen:projects -->x<!-- gen:connection -->y<!-- /gen:connection --><!-- /gen:projects -->"],
    ["중첩", "<!-- gen:projects -->x<!-- gen:connection -->y<!-- /gen:projects -->z<!-- /gen:connection -->"],
    ["교차", "<!-- gen:projects -->x<!-- /gen:connection -->"],
    ["단독 닫힘", "q<!-- /gen:projects -->"],
  ];
  for (const [reason, bad] of cases) {
    const tail = reason === "닫힘 없음" ? "" : ` ${good}`;
    const r = applyGen(`${good}\n${bad}${tail}\n`, VALUES);
    assert.equal(r.text, `<!-- gen:engine-version -->2.15.0<!-- /gen:engine-version -->\n${bad}${tail}\n`, reason);
    assert.equal(r.errors.length, 1, reason);
    assert.ok(r.errors[0].includes(reason), reason);
    assert.match(r.errors[0], /^2줄 /);
    assert.ok(!r.errors.some((e) => e.includes("fakemark-name-qzx")));
    assert.deepEqual(r.changed, ["engine-version"]);
  }
  const multi = applyGen("<!-- gen:projects -->x\ny<!-- /gen:projects -->", VALUES);
  assert.ok(multi.errors.length >= 1);
});

test("⑤ 두 번째 적용은 변경 0", () => {
  const a = applyGen("<!-- gen:connection -->x<!-- /gen:connection -->\n<!-- gen:projects -->y<!-- /gen:projects -->", VALUES);
  assert.equal(applyGen(a.text, VALUES).changed.length, 0);
});

test("⑥ VERSION 형식 오류는 throw", () => {
  for (const v of ["FAKEMARK_ver_2b8", "2.15", "v2.15.0", ""]) {
    assert.throws(() => computeValues({ version: v, registry: reg(P("o/a", "r", null)) }), (e) => {
      assert.ok(e.message.includes("scripts/orch/VERSION"));
      assert.ok(!e.message.includes("FAKEMARK_ver_2b8"));
      return true;
    });
  }
});

test("⑦ 등록부 오류는 throw, 값 누출 없음", () => {
  const bad = [
    { projects: [] },
    { projects: "FAKEMARK_repo_9f3" },
    reg(P("noslash", "r", null)),
    reg(P("FAKEMARK_repo_9f3", "r", null)),
    reg({ repo: "o/a", connection: { run: 5, control: null } }),
    reg({ repo: "o/a", connection: { run: "r", control: true } }),
    reg({ repo: "o/a", connection: "FAKEMARK_repo_9f3" }),
    reg({ repo: "o/a", connection: null }),
    reg({ repo: "o/a", connection: { run: { a: 1 } } }),
  ];
  for (const registry of bad) {
    assert.throws(() => computeValues({ version: "1.0.0", registry }), (e) => {
      assert.ok(e.message.includes("docs/projects.json"));
      assert.ok(!e.message.includes("FAKEMARK_repo_9f3"));
      return true;
    });
  }
});

// ---- CLI ----
const OLD = "<!-- gen:engine-version -->0.0.1<!-- /gen:engine-version -->\n";
function mk(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gen-docs-"));
  const base = {
    "scripts/orch/VERSION": "2.15.0\n",
    "docs/projects.json": JSON.stringify(reg(P("o/a", "r", "c"), P("o/b", "r", null))),
    "docs/PM_HANDOFF.md": OLD,
    "docs/NEW_PROJECT.md": "x\n",
    "docs/ENGINE_QUEUE_PLAN.md": "y\n",
    ...files,
  };
  for (const [f, c] of Object.entries(base)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), c);
  }
  return root;
}
const all = (root) => Object.fromEntries(["scripts/orch/VERSION", "docs/projects.json", ...GEN_FILES].map((f) => [f, fs.readFileSync(path.join(root, f))]));
const run = (root, ...a) => spawnSync(process.execPath, [SCRIPT, "--root", root, ...a], { encoding: "utf8" });
function expectFail(root, args, code, forbid = []) {
  const before = all(root);
  const r = run(root, ...args);
  assert.equal(r.status, code, `${args} ${r.stderr}`);
  assert.deepEqual(all(root), before);
  for (const s of forbid) assert.ok(!r.stdout.includes(s) && !r.stderr.includes(s), s);
  return r;
}

test("⑧ CLI: 표식 오류면 아무것도 쓰지 않음, 고치면 갱신·멱등", () => {
  const root = mk({ "docs/NEW_PROJECT.md": "<!-- gen:projects -->x\n" });
  try {
    expectFail(root, [], 2);
    expectFail(root, ["--check"], 2);
    for (const bad of [
      "<!-- gen:projects -->x<!-- gen:projects -->y<!-- /gen:projects -->\n",
      "<!-- gen:projects -->x<!-- gen:connection -->y<!-- /gen:projects -->z<!-- /gen:connection -->\n",
    ]) {
      fs.writeFileSync(path.join(root, "docs/NEW_PROJECT.md"), bad);
      expectFail(root, [], 2);
      expectFail(root, ["--check"], 2);
    }
    fs.writeFileSync(path.join(root, "docs/NEW_PROJECT.md"), "<!-- gen:projects -->x<!-- /gen:projects -->\n");
    const c = run(root, "--check");
    assert.equal(c.status, 1);
    assert.match(c.stderr, /docs\/PM_HANDOFF\.md: engine-version/);
    assert.match(c.stderr, /node scripts\/gen-docs\.mjs 를 실행하세요/);
    const g = run(root);
    assert.equal(g.status, 0, g.stderr);
    assert.equal(fs.readFileSync(path.join(root, "docs/PM_HANDOFF.md"), "utf8"), "<!-- gen:engine-version -->2.15.0<!-- /gen:engine-version -->\n");
    assert.equal(fs.readFileSync(path.join(root, "docs/NEW_PROJECT.md"), "utf8"), "<!-- gen:projects -->`o/a`, `o/b`<!-- /gen:projects -->\n");
    assert.equal(run(root, "--check").status, 0);
    assert.equal(run(root).status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("⑨ CLI: 출력 누출 없음", () => {
  const dirs = [];
  try {
    let root = mk({ "docs/projects.json": '{"projects": [FAKEMARK_json_7c1' });
    dirs.push(root);
    for (const a of [[], ["--check"]]) {
      const r = expectFail(root, a, 2, ["FAKEMARK_json_7c1"]);
      assert.ok(r.stderr.includes("docs/projects.json"));
    }
    root = mk({ "scripts/orch/VERSION": "FAKEMARK_ver_2b8\n" });
    dirs.push(root);
    for (const a of [[], ["--check"]]) expectFail(root, a, 2, ["FAKEMARK_ver_2b8"]);
    root = mk({ "docs/projects.json": JSON.stringify(reg(P("FAKEMARK_repo_9f3", "r", null))) });
    dirs.push(root);
    for (const a of [[], ["--check"]]) expectFail(root, a, 2, ["FAKEMARK_repo_9f3"]);
    root = mk({ "docs/NEW_PROJECT.md": "<!-- gen:fakemark-name-qzx -->v<!-- /gen:fakemark-name-qzx -->\n" });
    dirs.push(root);
    for (const a of [[], ["--check"]]) {
      const r = expectFail(root, a, 2, ["fakemark-name-qzx"]);
      assert.ok(r.stderr.includes("docs/NEW_PROJECT.md"));
      assert.ok(r.stderr.includes("모르는 이름"));
    }
    root = mk({});
    fs.rmSync(path.join(root, "docs/ENGINE_QUEUE_PLAN.md"));
    dirs.push(root);
    const r = run(root);
    assert.equal(r.status, 2);
    assert.equal(fs.readFileSync(path.join(root, "docs/PM_HANDOFF.md"), "utf8"), OLD);
  } finally {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
});
