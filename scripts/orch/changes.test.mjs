import "./test-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cmpVersion, maxVersion, parseChange, readChanges, engineVersion, nextVersion, changeErrors, splitClash, renumberClash, resolveConflicts, formatChange, changeVersionOf, isChangePath, takenVersions, screenNotes, CHANGES_DIR } from "./changes.mjs";
import * as C from "./core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUB = path.join(HERE, "../..");
const F = (v) => `${CHANGES_DIR}/${v}.json`;
const chg = (version, o = {}) => ({ version, date: "2026-12-23", title: `t ${version}`, items: ["계기: a", "이제 b"], ...o });
const eng = (version, o = {}) => chg(version, { engine: true, dev: "core.x", docs: "none - 시험", ...o });
const text = (c) => formatChange(c);

test("2.196.0 허브의 변경 기록은 모두 형식이 맞고 엔진 버전이 나온다", () => {
  const r = readChanges(HUB);
  assert.deepEqual(r.errors, []);
  assert.ok(r.changes.length >= 1);
  assert.ok(cmpVersion(engineVersion(HUB), "2.196.0") >= 0);
});

test("2.196.0 [순서] 엔진 버전은 engine: true 중 가장 큰 번호 — 작은 번호가 늦게 합쳐져도 되돌아가지 않음, 상황판 기록은 안 셈", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chg-"));
  try {
    assert.deepEqual(readChanges(root), { changes: [], errors: [] }, "폴더 없음");
    assert.throws(() => engineVersion(root), /엔진 변경 기록 없음/);
    fs.mkdirSync(path.join(root, CHANGES_DIR), { recursive: true });
    const w = (c) => fs.writeFileSync(path.join(root, F(c.version)), text(c));
    fs.writeFileSync(path.join(root, CHANGES_DIR, "README.md"), "글");
    w(eng("2.197.0")); w(eng("2.196.0")); w(chg("2.200.0"));
    assert.equal(engineVersion(root), "2.197.0");
    assert.deepEqual(readChanges(root).changes.map((c) => c.version), ["2.200.0", "2.197.0", "2.196.0"]);
    w(eng("2.1000.0"));
    assert.equal(engineVersion(root), "2.1000.0", "글자 순서가 아니라 숫자 순서");
    assert.deepEqual(Object.keys(screenNotes(root)[0]), ["version", "date", "title", "items"], "화면에는 dev·docs·engine이 안 넘어감");
    fs.writeFileSync(path.join(root, F("2.201.0")), "{");
    assert.throws(() => engineVersion(root), /2\.201\.0\.json/, "하나라도 못 읽으면 틀린 버전을 내지 않음");
    assert.throws(() => screenNotes(root), /2\.201\.0\.json/, "깨진 기록이면 화면 빌드가 멈춤");
    assert.deepEqual(takenVersions(root).sort(), ["2.1000.0", "2.196.0", "2.197.0", "2.200.0", "2.201.0"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("2.196.0 [경계] 번호 받기: 쓴 번호 가운데 가장 큰 것 다음, 빈 목록·깨진 값", () => {
  assert.equal(nextVersion(["2.9.0", "2.194.1", "2.10.0"]), "2.195.0");
  assert.equal(nextVersion(["2.195.0"], "patch"), "2.195.1");
  assert.equal(nextVersion(["2.195.3"], "major"), "3.0.0");
  assert.equal(nextVersion([]), "0.1.0");
  assert.equal(maxVersion(["x", null, "02.1.0"]), null);
});

test("2.196.0 [빈 값·경로] 기록 형식: 이름과 번호가 다름, 날짜 없음, 빈 항목, 엔진인데 docs·dev 없음, 모르는 칸, 충돌 표시", () => {
  const bad = (o, re, f = F("2.196.0")) => { const r = parseChange(f, typeof o === "string" ? o : JSON.stringify(o)); assert.equal(r.change, null); assert.ok(r.errors.some((e) => re.test(e)), `${re}: ${r.errors.join(" / ")}`); };
  assert.deepEqual(parseChange(F("2.196.0"), text(eng("2.196.0"))).errors, []);
  bad(chg("2.197.0"), /파일 이름\(2\.196\.0\)과 다름/);
  bad(chg("2.196.0", { date: "2026-02-30" }), /실제 날짜/);
  bad(chg("2.196.0", { date: "12/23" }), /실제 날짜/);
  bad(chg("2.196.0", { items: [] }), /items/);
  bad(chg("2.196.0", { items: ["a", " "] }), /items/);
  bad(chg("2.196.0", { items: ["a", "a"] }), /두 번/);
  bad(chg("2.196.0", { title: "" }), /title/);
  bad(chg("2.196.0", { engine: "true" }), /engine은 true·false/);
  bad(chg("2.196.0", { engine: true, dev: "x" }), /docs\(/);
  bad(chg("2.196.0", { engine: true, docs: ["a.md"] }), /dev\(/);
  bad(chg("2.196.0", { docs: "없음" }), /none - 이유/);
  bad(chg("2.196.0", { docs: [] }), /none - 이유/);
  bad(chg("2.196.0", { itmes: 1 }), /모르는 칸: itmes/);
  bad("[]", /객체가 아님/); bad("null", /객체가 아님/); bad("", /JSON/);
  bad("<<<<<<< a\n{}\n=======\n{}\n>>>>>>> b\n", /충돌 표시/);
  bad(chg("2.196.0"), /파일 이름은/, `${CHANGES_DIR}/v2.196.0.json`);
  bad(chg("2.196.0"), /파일 이름은/, `${CHANGES_DIR}/2.0196.0.json`);
  assert.equal(changeVersionOf("docs/changes/x/2.1.0.json"), null);
  assert.ok(isChangePath("docs/changes/메모.txt") && !isChangePath("docs/changes/README.md") && !isChangePath("docs/changes.md"));
});

test("2.196.0 [실패] 이번 변경 검사: 엔진이 바뀌었는데 새 기록 없음, docs에 적은 문서가 안 바뀜, 지움, engine 값 뒤집기, 옛 번호", () => {
  const run = (head, base, extra = [], engineChanged = true) => changeErrors({ changed: [...new Set([...Object.keys(head), ...Object.keys(base)]), ...extra], head: (f) => head[f] ?? null, base: (f) => base[f] ?? null, engineChanged });
  const one = F("2.196.0");
  assert.deepEqual(run({ [one]: text(eng("2.196.0")) }, {}).errors, []);
  assert.match(run({}, {}, ["scripts/orch/core.mjs"]).errors.join(), /새 변경 기록\(engine: true\)이 없음/);
  assert.match(run({ [one]: text(chg("2.196.0")) }, {}).errors.join(), /engine: true/, "상황판 기록만으로는 안 됨");
  assert.deepEqual(run({ [one]: text(chg("2.196.0")) }, {}, [], false).errors, []);
  assert.match(run({ [one]: text(eng("2.196.0", { title: "오타 고침" })) }, { [one]: text(eng("2.196.0")) }).errors.join(), /새 변경 기록/, "옛 기록을 고친 것은 새 기록이 아님");
  assert.match(run({ [one]: text(eng("2.196.0", { docs: ["docs/ORCH_MANUAL.md"] })) }, {}).errors.join(), /이번 변경에 없음: docs\/ORCH_MANUAL\.md/);
  assert.deepEqual(run({ [one]: text(eng("2.196.0", { docs: ["docs/ORCH_MANUAL.md"] })) }, {}, ["docs/ORCH_MANUAL.md"]).errors, []);
  assert.match(run({}, { [one]: text(eng("2.196.0")) }, [], false).errors.join(), /지우지 않음/);
  assert.match(run({ [one]: text(chg("2.196.0")) }, { [one]: text(eng("2.196.0")) }, [], false).errors.join(), /engine 값은 바꾸지 않음/);
  assert.match(run({ [F("2.190.0")]: text(eng("2.190.0")) }, {}).errors.join(), /옛 패치노트가 쓴 번호/);
  assert.match(run({ [F("2.196.0")]: "{" }, {}, [], false).errors.join(), /JSON/);
});

const G = (cwd) => (...a) => execFileSync("git", ["-c", "merge.conflictStyle=diff3", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
function twoPrs(a, b) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chg-git-"));
  const git = G(dir);
  git("init", "-q", "-b", "main"); git("config", "user.email", "t@t"); git("config", "user.name", "t"); git("config", "commit.gpgsign", "false");
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  w(F("2.195.0"), text(eng("2.195.0"))); git("add", "-A"); git("commit", "-qm", "base");
  git("checkout", "-qb", "pr-a"); w(F(a.version), text(a)); git("add", "-A"); git("commit", "-qm", "a");
  git("checkout", "-q", "main"); git("checkout", "-qb", "pr-b"); w(F(b.version), text(b)); git("add", "-A"); git("commit", "-qm", "b");
  git("checkout", "-q", "main"); git("merge", "-q", "--squash", "pr-a"); git("commit", "-qm", "A 반영");
  git("checkout", "-q", "pr-b");
  return { dir, git };
}

test("2.196.0 [겹침] 동시에 연 PR 둘이 각자 기록을 더하면 부딪히지 않음 — 전에는 이어진 변경 60쌍 중 58쌍이 PM_HANDOFF·패치노트·VERSION에서 충돌", () => {
  const { dir, git } = twoPrs(eng("2.197.0"), eng("2.196.0"));
  try {
    git("merge", "-q", "--no-edit", "main");
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(engineVersion(dir), "2.197.0");
    assert.equal(readChanges(dir).changes.length, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.196.0 [겹침] 둘이 같은 번호를 쓰면 git 충돌로 드러나고, final-sync가 main 것을 두고 우리 기록을 다음 번호로 옮김", () => {
  const { dir, git } = twoPrs(eng("2.196.0", { title: "먼저" }), eng("2.196.0", { title: "나중 (엔진 2.196.0)", items: ["2.196.0부터", "2.196.01·12.196.0은 그대로"] }));
  try {
    assert.throws(() => git("merge", "--no-edit", "main"));
    assert.equal(git("diff", "--name-only", "--diff-filter=U").trim(), F("2.196.0"));
    const r = spawnSync(process.execPath, [path.join(HERE, "final-sync.mjs"), "resolve", F("2.196.0")], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    git("add", "--", F("2.196.0")); git("commit", "-q", "--no-edit");
    assert.deepEqual(readChanges(dir).errors, []);
    assert.deepEqual(readChanges(dir).changes.map((c) => [c.version, c.title]), [["2.197.0", "나중 (엔진 2.197.0)"], ["2.196.0", "먼저"], ["2.195.0", "t 2.195.0"]]);
    assert.deepEqual(readChanges(dir).changes[0].items, ["2.197.0부터", "2.196.01·12.196.0은 그대로"], "글에 적은 자기 번호도 새 번호로");
    assert.equal(git("status", "--porcelain"), "", "새 파일도 커밋에 들어감");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.196.0 [잘림] 풀 수 없는 충돌은 손대지 않음: 이미 있던 기록을 둘이 고침, 깨진 표시, 다른 파일 하나라도 못 풀면 아무것도 안 씀", () => {
  const both = (o, t, base = "") => `<<<<<<< HEAD\n${o}||||||| base\n${base}=======\n${t}>>>>>>> main\n`;
  const o = text(eng("2.196.0", { title: "나" })), t = text(eng("2.196.0", { title: "너" }));
  const ok = renumberClash(F("2.196.0"), both(o, t), ["2.196.0", "2.197.0"]);
  assert.equal(ok.file, F("2.198.0")); assert.equal(ok.keep, t); assert.equal(JSON.parse(ok.text).title, "나");
  assert.equal(renumberClash(F("2.196.2"), both(text(eng("2.196.2")), text(eng("2.196.2", { title: "너" }))), ["2.196.2"]).file, F("2.196.3"), "사소한 수정은 사소한 번호로");
  assert.equal(splitClash(both(o, t, '{"version":"2.196.0"}\n')), null, "바탕이 있으면 새 파일끼리가 아님");
  assert.equal(splitClash("<<<<<<< a\nx\n"), null); assert.equal(splitClash("x\n"), null); assert.equal(splitClash("=======\n"), null);
  assert.equal(renumberClash(F("2.196.0"), both("{", t), []), null);
  const files = { [F("2.196.0")]: both(o, t), "src/a.ts": both("a\n", "b\n") };
  const r = resolveConflicts(Object.keys(files), { resolver: C.autoResolver, read: (f) => files[f], taken: () => ["2.196.0"] });
  assert.deepEqual(r, { ok: false, file: "src/a.ts", why: "not auto-resolvable" });
  assert.equal(resolveConflicts([], { resolver: C.autoResolver, read: () => "" }).ok, false);
  const two = { [F("2.196.0")]: both(o, t), [F("2.197.0")]: both(text(eng("2.197.0")), text(eng("2.197.0", { title: "z" }))) };
  const r2 = resolveConflicts(Object.keys(two), { resolver: C.autoResolver, read: (f) => two[f], taken: () => ["2.196.0", "2.197.0"] });
  assert.deepEqual(r2.added, [F("2.198.0"), F("2.199.0")], "[되풀이] 한 번에 둘이 옮겨져도 번호가 겹치지 않음");
});

test("2.196.0 [구조] 기록이 다시 공용 파일로 돌아가지 않게: VERSION 파일 없음, 영향 규칙이 docs/changes를 가리킴, 엔진 액션이 기록에서 버전을 읽음", () => {
  assert.ok(!fs.existsSync(path.join(HERE, "VERSION")));
  const cfg = JSON.parse(fs.readFileSync(path.join(HUB, "docs/impact-map.json"), "utf8"));
  const r = cfg.rules.filter((x) => x.engine === true);
  assert.equal(r.length, 1); assert.deepEqual(r[0].must, ["docs/changes/*.json"]);
  const next = fs.readFileSync(path.join(HUB, "next.config.mjs"), "utf8");
  assert.match(next, /env: \{ CHANGE_NOTES: JSON\.stringify\(changeNotes\(\)\) \}/, "패치노트 화면이 docs/changes를 읽음");
  const act = fs.readFileSync(path.join(HUB, ".github/actions/orch-engine/action.yml"), "utf8");
  assert.match(act, /changes\.mjs" version "\$GITHUB_ACTION_PATH\/\.\.\/\.\.\/\.\."/);
  const out = execFileSync(process.execPath, [path.join(HERE, "changes.mjs"), "version", path.join(HUB, ".github/actions/orch-engine/../../..")], { encoding: "utf8", cwd: os.tmpdir() });
  assert.equal(out.trim(), engineVersion(HUB));
});

test("2.196.0 doc-sync(CI): 엔진을 고치고 기록이 없으면 main 대상은 실패, 스텝 PR은 경고, 깨진 기록은 늘 실패, 폴더 없는 저장소는 건너뜀", () => {
  const { dir, git } = twoPrs(eng("2.197.0"), eng("2.196.0"));
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  const sync = (target) => { const r = spawnSync(process.execPath, [path.join(HERE, "doc-sync.mjs"), "main"], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_BASE_REF: target } }); return { ...r, out: r.stdout + r.stderr }; };
  try {
    git("checkout", "-q", "main");
    w("docs/impact-map.json", JSON.stringify({ rules: [{ id: "엔진", engine: true, when: ["scripts/orch/**"], except: ["scripts/orch/*.test.mjs"], must: ["docs/changes/*.json"], why: "x" }] }));
    git("add", "-A"); git("commit", "-qm", "map");
    git("checkout", "-qb", "eng"); w("scripts/orch/a.mjs", "1"); git("add", "-A"); git("commit", "-qm", "engine");
    assert.equal(sync("main").status, 1); assert.match(sync("main").out, /❌ 변경 기록: 공통 엔진이 바뀌었는데/);
    assert.equal(sync("orch/run-1").status, 0, "스텝 PR은 막지 않음");
    w(F("2.198.0"), text(eng("2.198.0", { docs: ["docs/앞스텝.md"] }))); git("add", "-A"); git("commit", "-qm", "docs in earlier step");
    assert.equal(sync("orch/run-1").status, 0, "앞 스텝이 고친 문서는 스텝 PR에 안 보임 — 막지 않음");
    assert.equal(sync("main").status, 1); assert.match(sync("main").out, /이번 변경에 없음: docs\/앞스텝\.md/);
    w(F("2.198.0"), text(eng("2.198.0"))); git("add", "-A"); git("commit", "-qm", "note");
    assert.equal(sync("main").status, 0, sync("main").out); assert.match(sync("main").out, /✅ 변경 기록: 새 기록 1개 \(2\.198\.0\)/);
    w(F("2.199.0"), "{"); git("add", "-A"); git("commit", "-qm", "broken");
    assert.equal(sync("orch/run-1").status, 1); assert.match(sync("orch/run-1").out, /2\.199\.0\.json/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("2.199.0 [경계] 기록의 docs에 'none - 이유'를 목록으로 적어도 같은 뜻(#913 CI 실패), 문서와 섞거나 이유가 없으면 그대로 막음", () => {
  const f = F("2.200.0"), run = (docs) => changeErrors({ changed: [f, "scripts/orch/core.mjs"], head: (x) => (x === f ? text(eng("2.200.0", { docs })) : null), base: () => null }).errors;
  assert.deepEqual(run(["none - 옮긴 기록"]), []);
  assert.equal(parseChange(f, text(eng("2.200.0", { docs: ["none - 옮긴 기록"] }))).change.docs, "none - 옮긴 기록");
  assert.equal(run(["none -"]).length, 1);
  assert.equal(run(["none - 이유", "docs/a.md"]).length, 1);
});
