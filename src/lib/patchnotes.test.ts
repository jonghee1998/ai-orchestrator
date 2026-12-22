import test from "node:test";
import assert from "node:assert/strict";
import { CURRENT_VERSION, PATCH_NOTES, groupByMajor } from "./patchnotes";

const parse = (v: string) => v.split(".").map(Number);
function cmp(a: string, b: string) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

test("patch notes are well-formed", () => {
  for (const n of PATCH_NOTES) {
    assert.match(n.version, /^\d+\.\d+\.\d+$/);
    assert.match(n.date, /^\d{4}-\d{2}-\d{2}$/);
    if (n.pr !== undefined) assert.ok(Number.isInteger(n.pr) && n.pr > 0);
    assert.ok(n.items.length >= 1);
    assert.ok(n.title.length > 0);
  }
});

test("patch notes are strictly descending by version", () => {
  for (let i = 1; i < PATCH_NOTES.length; i++) {
    assert.ok(cmp(PATCH_NOTES[i - 1].version, PATCH_NOTES[i].version) > 0, PATCH_NOTES[i].version);
  }
});

test("current version and first/last entries", () => {
  assert.equal(CURRENT_VERSION, PATCH_NOTES[0].version);
  assert.equal(PATCH_NOTES[PATCH_NOTES.length - 1].version, "1.0.0");
  // 항목 수는 고정하지 않는다: 새 릴리스마다 맨 앞에 추가된다.
  assert.ok(PATCH_NOTES.length >= 11);
});

test("2.9.1 entry (#416) is kept right before 2.9.0", () => {
  const i = PATCH_NOTES.findIndex((n) => n.version === "2.9.1");
  assert.ok(i >= 0);
  assert.equal(PATCH_NOTES[i].pr, 416);
  assert.equal(PATCH_NOTES[i + 1]?.version, "2.9.0");
});

test("groupByMajor: newest major first, every note kept in order", () => {
  const g = groupByMajor(PATCH_NOTES);
  assert.equal(g[0].major, Number(CURRENT_VERSION.split(".")[0]));
  assert.deepEqual(g.map((x) => x.major), [...g.map((x) => x.major)].sort((a, b) => b - a));
  assert.deepEqual(g.flatMap((x) => x.notes), PATCH_NOTES);
  assert.deepEqual(groupByMajor([{ version: "2.0.0", date: "2026-01-01", title: "t", items: ["a"] }, { version: "1.2.0", date: "2026-01-01", title: "t", items: ["a"] }, { version: "1.0.0", date: "2026-01-01", title: "t", items: ["a"] }]).map((x) => [x.major, x.notes.length]), [[2, 1], [1, 2]]);
});

test("3.0 준비: 큰 번호 묶음은 3 → 2 순서, 3.0.0과 2.x가 섞여도 묶음이 둘", () => {
  const g = groupByMajor([{ version: "3.0.0", date: "2026-12-20", title: "t", items: ["i"] }, { version: "2.132.0", date: "2026-12-19", title: "t", items: ["i"] }, { version: "2.131.0", date: "2026-12-19", title: "t", items: ["i"] }]);
  assert.deepEqual(g.map((x) => [x.major, x.notes.length]), [[3, 1], [2, 2]]);
});

// 2.147.1: '·'로 붙인 영문 이름 줄(예: countRuns·failGroups·…·checkRepo)은 줄바꿈 자리가 없어 폰 폭(390px)에서
// 단어 중간에서 끊겼다(화면 검사 'checkRepo', main CI 12-20부터 실패). 패치노트 글에 공백 없이 '·'로 이은 30자 넘는 덩어리 금지.
test("2.147.1 patch notes have no long '·'-joined chunk without spaces (breaks mid-word at 390px)", () => {
  const bad: string[] = [];
  for (const n of PATCH_NOTES) {
    for (const t of [n.title, ...n.items]) {
      for (const chunk of t.match(/[^\s\u3131-\uD7A3]+/g) ?? []) if (chunk.includes("·") && chunk.length > 30) bad.push(`${n.version}: ${chunk}`);
    }
  }
  assert.deepEqual(bad, []);
});
