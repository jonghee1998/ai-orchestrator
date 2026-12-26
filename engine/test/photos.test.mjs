import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { diffShots } from "../photos.mjs";

/** 2×2 RGB 사진. level이 다르면 같은 그림이라도 파일 바이트가 다르다. */
function png(rows, level) {
  const chunk = (type, data) => { const n = Buffer.alloc(4); n.writeUInt32BE(data.length); return Buffer.concat([n, Buffer.from(type), data, Buffer.alloc(4)]); };
  const head = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(Buffer.from(rows.flatMap((r) => [0, ...r])), { level })), chunk("IEND", Buffer.alloc(0))]);
}
const A = [[1, 2, 3, 4, 5, 6], [7, 8, 9, 1, 2, 3]], B = [[1, 2, 3, 4, 5, 10], [7, 8, 13, 1, 2, 7]], NEAR = [[4, 2, 3, 4, 5, 6], [7, 8, 17, 1, 2, 11]], BLANK = [[9, 9, 9, 9, 9, 9], [9, 9, 9, 9, 9, 9]];
test("점 둘만 다르거나 셋이 3까지만 다르면 같은 사진이다. 다른 점이 셋 모이거나 빈 화면이면 다르다", () => {
  const before = new Map([["a-390.png", png(A, 0)], ["b-390.png", png(A, 0)], ["c-390.png", png(BLANK, 0)], ["d-390.png", png(A, 0)]]);
  const after = new Map([["a-390.png", png(A, 9)], ["b-390.png", png(B, 0)], ["c-390.png", png(BLANK, 0)], ["d-390.png", png(NEAR, 0)]]);
  assert.notDeepEqual(before.get("a-390.png"), after.get("a-390.png"));
  assert.deepEqual(diffShots(before, after), ["b-390.png", "c-390.png"]);
});
test("달라진 사진만, 폰 사파리부터", () => {
  const m = (o) => new Map(Object.entries(o).map(([k, v]) => [k, png(v, 0)]));
  assert.deepEqual(diffShots(m({ "a-390.png": A, "a-webkit-390.png": A, "b-1280.png": A }), m({ "a-390.png": B, "a-webkit-390.png": B, "b-1280.png": A })), ["a-webkit-390.png", "a-390.png"]);
  assert.deepEqual(diffShots(null, m({ "a-390.png": A })), ["a-390.png"]);
});
