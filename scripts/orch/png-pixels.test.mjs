// 2.217.0 재발 방지: 사진이 main과 같은지 볼 때 파일 바이트가 아니라 픽셀로 본다(같은 화면도 찍을 때마다 압축 바이트가 다름).
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { pixelDigest } from "./png-pixels.mjs";

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, "latin1"), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
/** rows: 픽셀 줄(RGBA 바이트) 배열. filter: 줄마다 쓸 필터(0 그대로·1 왼쪽 차이·2 위 차이). extra: 메타 청크 추가. */
function png(rows, { filter = 0, color = 6, depth = 8, interlace = 0, level = 9, extra = [] } = {}) {
  const w = rows[0].length / 4, h = rows.length, bpp = 4;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = color; ihdr[12] = interlace;
  const raw = [];
  rows.forEach((r, y) => {
    const line = Buffer.from(r);
    if (filter === 1) for (let x = line.length - 1; x >= bpp; x--) line[x] = (line[x] - line[x - bpp]) & 0xff;
    if (filter === 2 && y > 0) for (let x = 0; x < line.length; x++) line[x] = (line[x] - rows[y - 1][x]) & 0xff;
    raw.push(Buffer.from([filter === 2 && y === 0 ? 0 : filter]), line);
  });
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), ...extra, chunk("IDAT", zlib.deflateSync(Buffer.concat(raw), { level })), chunk("IEND", Buffer.alloc(0))]);
}
const rowsOf = (w, h, f = (x, y) => [x * 9, y * 7, (x + y) * 3, 255]) => Array.from({ length: h }, (_, y) => Uint8Array.from(Array.from({ length: w }, (_, x) => f(x, y)).flat()));

test("2.217.0 같은 픽셀이면 필터·압축·메타 청크가 달라도 같은 지문, 한 점만 달라도 다른 지문", () => {
  const rows = rowsOf(7, 5);
  const a = pixelDigest(png(rows));
  assert.ok(a && /^[0-9a-f]{64}$/.test(a.hash));
  assert.deepEqual([a.width, a.height], [7, 5]);
  assert.equal(pixelDigest(png(rows, { filter: 1, level: 1 })).hash, a.hash, "왼쪽 차이 필터·다른 압축");
  assert.equal(pixelDigest(png(rows, { filter: 2, extra: [chunk("tEXt", Buffer.from("Software\0x"))] })).hash, a.hash, "위 차이 필터 + 메타 청크");
  const one = rowsOf(7, 5); one[4][27] ^= 1;   // 마지막 줄 마지막 점의 파랑 한 단계
  assert.notEqual(pixelDigest(png(one)).hash, a.hash, "한 점만 달라도 다름");
  assert.notEqual(pixelDigest(png(rowsOf(5, 7))).hash, a.hash, "크기가 다르면 다름");
});

test("2.217.0 형식 밖·깨진 사진은 null(같다고 보지 않음)", () => {
  const rows = rowsOf(3, 3);
  assert.equal(pixelDigest(Buffer.from("not a png")), null);
  assert.equal(pixelDigest(png(rows, { depth: 16 })), null, "16비트");
  assert.equal(pixelDigest(png(rows, { color: 3 })), null, "팔레트");
  assert.equal(pixelDigest(png(rows, { interlace: 1 })), null, "인터레이스");
  const ok = png(rows);
  assert.equal(pixelDigest(ok.subarray(0, ok.length - 20)), null, "잘린 파일");
  assert.equal(pixelDigest(null), null);
});

test("2.217.0 [빈 값] 한 색뿐인 사진(아직 안 그려진 화면)은 flat으로 알림, 한 점이라도 다르면 아님", () => {
  const white = rowsOf(4, 3, () => [255, 255, 255, 255]);
  assert.equal(pixelDigest(png(white)).flat, true);
  white[2][12] = 254;
  assert.equal(pixelDigest(png(white)).flat, false);
  assert.equal(pixelDigest(png(rowsOf(4, 3))).flat, false);
});
