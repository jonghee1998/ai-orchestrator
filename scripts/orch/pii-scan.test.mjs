import test from "node:test";
import assert from "node:assert/strict";
import { addedLines, scan, looksLikeCard } from "./pii-scan.mjs";

const diff = (lines) => ["+++ b/x.ts", "@@ -0,0 +1," + lines.length + " @@", ...lines.map((l) => "+" + l)].join("\n");
const rules = (lines) => scan(addedLines(diff(lines))).map((h) => h.rule);

test("UUID 는 카드번호로 잡지 않는다", () => {
  assert.deepEqual(rules(["id:'00000000-0000-4000-8000-000000000001'"]), []);
});
test("카드번호·휴대폰·주민번호·쉼표 금액·키를 잡는다", () => {
  assert.deepEqual(rules(["1234-5678-9012-3456"]), ["카드번호"]);
  assert.deepEqual(rules(["010-1234-5678"]), ["휴대폰 번호"]);
  assert.deepEqual(rules(["900101-1234567"]), ["주민등록번호"]);
  assert.deepEqual(rules(["총 12,500원"]), ["금액(원)"]);
  assert.deepEqual(rules(["1234567원"]), ["금액(원)"]);
  assert.deepEqual(rules(["1,000원 아니고 12,500원"]), ["금액(원)"]);
  assert.deepEqual(rules(["sb_secret_abcdefghijkl"]), ["Supabase 비밀키"]);
});
test("작은 금액과 pii-allow 줄은 통과", () => {
  assert.deepEqual(rules(["1,000원 차이"]), []);
  assert.deepEqual(rules(["'12,500원' // pii-allow 가짜 예시"]), []);
});
test("삭제된 줄과 줄 번호", () => {
  const d = ["+++ b/a.md", "@@ -1,2 +1,2 @@", "-12,500원", " keep", "+010-1111-2222"].join("\n");
  const h = scan(addedLines(d));
  assert.equal(h.length, 1); assert.equal(h[0].line, 2); assert.equal(h[0].file, "a.md");
});

test("허브와 같은 외부 디자인 스킬(.claude/skills/impeccable)은 건너뛰고, 다른 .claude 파일은 검사", () => {
  const phone = "010-1234-5678";
  assert.deepEqual(scan([{ file: ".claude/skills/impeccable/scripts/data/font-index.json", line: 1, text: phone }]), []);
  assert.equal(scan([{ file: ".claude/skills/other/SKILL.md", line: 1, text: phone }]).length, 1);
});

test("2.204.0 [경계] 붙여 쓴 16자리는 검산이 맞는 것만 카드번호: 앞에 0을 채운 값·시각·검산이 틀린 값은 통과, 시험용으로 공개된 카드번호는 잡음(ai-teaching #322 오탐)", () => {
  // 값은 이 파일에 그대로 적지 않고 이어 붙인다(카드 회사가 공개한 시험 번호).
  for (const v of [["4111", "1111", "1111", "1111"], ["5555", "5555", "5555", "4444"]].map((p) => p.join(""))) {
    assert.equal(looksLikeCard(v), true);
    assert.deepEqual(rules([`x = "${v}"`]), ["카드번호(붙여쓰기)"]);
  }
  assert.deepEqual(rules(["0000000000000090", "1766486400000000", "4111111111111112", "'0000000000000000'"]), []);
  assert.deepEqual(rules([`a 0000000000000090 b ${"4111"}${"1111".repeat(3)}`]), ["카드번호(붙여쓰기)"], "한 줄에 섞여 있어도 진짜 모양은 잡음");
  assert.deepEqual(rules(["1234-5678-9012-3456"]), ["카드번호"], "네 자리씩 끊어 쓴 모양은 검산 없이 그대로 잡음");
  for (const v of [null, undefined, "", "411111111111111", "41111111111111111"]) assert.equal(looksLikeCard(v), false);
});
