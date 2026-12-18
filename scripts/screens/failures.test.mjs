import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tagOf, buildFailures, writeFailures } from "./failures.mjs";

test("tagOf: 태그 있음", () => {
  assert.equal(tagOf("[switch-ok] 문구"), "switch-ok");
});

test("tagOf: 태그 없음", () => {
  assert.equal(tagOf("태그 없는 문구"), null);
  assert.equal(tagOf("실행 실패: x"), null);
});

test("buildFailures: 빈 배열이면 null", () => {
  assert.equal(buildFailures([], { scenario: "tabs", widths: [360] }), null);
});

test("buildFailures: 실패 목록", () => {
  const doc = buildFailures(["[a] x", "y"], { scenario: "tabs", widths: [360] });
  assert.equal(doc.scenario, "tabs");
  assert.deepEqual(doc.widths, [360]);
  assert.equal(doc.count, 2);
  assert.equal(doc.failures[0].tag, "a");
  assert.equal(doc.failures[0].message, "[a] x");
  assert.equal(doc.failures[1].tag, null);
  assert.equal(doc.failures[1].message, "y");
});

test("writeFailures: 파일 쓰기·파일 지우기·없을 때 지우기", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "screens-failures-"));
  try {
    const out = path.join(dir, "nested");
    const file = path.join(out, "failures.json");
    const doc = buildFailures(["[switch-ok] 문구", "y"], { scenario: "ok", widths: [360, 390, 430] });
    writeFailures(out, doc);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), doc);
    writeFailures(out, null);
    assert.equal(fs.existsSync(file), false);
    assert.doesNotThrow(() => writeFailures(out, null));
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
