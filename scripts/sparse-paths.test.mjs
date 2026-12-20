// 허브 워크플로가 sparse-checkout으로 일부 파일만 받을 때, 그 워크플로가 돌리는 스크립트가 디스크에서 읽는 파일이 모두 받아졌는지 확인해요.
// 2026-12 #510: health.yml이 .github/workflows를 안 받아 health.mjs가 호출 파일을 읽다 ENOENT로 매번 실패할 뻔함(대체 검수가 잡음).
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

/** 워크플로 YAML의 sparse-checkout 목록. '|' 블록이라 actions/checkout처럼 줄을 trim만 함('#' 뒤도 경로 글자). 없으면 null(전체 받음). */
export function sparseList(yml) {
  const lines = yml.split("\n");
  const i = lines.findIndex((l) => /^\s*sparse-checkout:\s*\|\s*$/.test(l));
  if (i < 0) return null;
  const keyIndent = lines[i].match(/^\s*/)[0].length;
  const out = [];
  for (const l of lines.slice(i + 1)) {
    if (!l.trim()) continue;
    if (l.match(/^\s*/)[0].length <= keyIndent) break;   // 블록 끝(같거나 얕은 들여쓰기)
    const v = l.trim();
    if (v) out.push(v);
  }
  return out;
}
/** 스크립트가 fs.readFileSync로 읽는 저장소 상대 경로(문자열 그대로이거나 `앞부분${...}` 템플릿의 앞부분). */
export function readPaths(src) {
  const out = new Set();
  for (const m of src.matchAll(/readFileSync\(\s*(?:"([^"]+)"|'([^']+)'|`([^`$]+)(?:\$\{|`))/g)) {
    const p = m[1] ?? m[2] ?? m[3];
    if (p && !p.startsWith("/") && !/^(node:|https?:)/.test(p) && !p.includes("RUNNER_TEMP")) out.add(p);
  }
  return [...out];
}
/** 경로로 쓸 수 없는 목록 줄('#'·공백이 들어 있음 — '|' 블록에선 주석이 안 됨). */
export const badEntries = (list) => list.filter((e) => /[#\s]/.test(e));
const covered = (p, list) => list.some((e) => p === e || p.startsWith(e.replace(/\/$/, "") + "/"));

test("sparseList·readPaths: 기본 동작", () => {
  assert.deepEqual(sparseList("      sparse-checkout: |\n        scripts\n        docs/a.json   # x\n      - uses: y\n"), ["scripts", "docs/a.json   # x"]);   // 주석이 아니라 경로 글자
  assert.deepEqual(badEntries(["scripts", "docs/a.json   # x", "a b"]), ["docs/a.json   # x", "a b"]);
  assert.equal(sparseList("steps:\n  - uses: actions/checkout@v4\n"), null);
  assert.deepEqual(readPaths('fs.readFileSync("docs/projects.json", "utf8"); fs.readFileSync(`.github/workflows/${f}`); fs.readFileSync(path.join(tmp(), "x"))'), ["docs/projects.json", ".github/workflows/"]);
  assert.ok(covered(".github/workflows/", [".github/workflows"]));
  assert.ok(!covered(".github/workflows/", ["scripts", "docs/projects.json"]));
});

test("sparse-checkout 워크플로마다: 돌리는 허브 스크립트가 읽는 파일이 받아지는 경로 안에 있어요", () => {
  const dir = path.join(ROOT, ".github/workflows");
  let checked = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".yml"))) {
    const yml = read(`.github/workflows/${f}`);
    const list = sparseList(yml);
    if (!list) continue;
    assert.deepEqual(badEntries(list), [], `${f}: sparse-checkout 목록 줄에 '#'이나 공백 — '|' 블록이라 주석이 아니라 경로 글자가 돼요(주석은 블록 밖에)`);
    for (const s of new Set([...yml.matchAll(/node (scripts\/[\w/.-]+\.mjs)/g)].map((m) => m[1]))) {
      assert.ok(covered(s, list), `${f}: 실행하는 ${s}가 sparse-checkout 목록에 없어요`);
      for (const p of readPaths(read(s))) {
        assert.ok(covered(p, list), `${f}: ${s}가 읽는 ${p}가 sparse-checkout 목록(${list.join(", ")})에 없어요`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 2, `읽는 경로를 실제로 확인했어요(${checked}개)`);
});
