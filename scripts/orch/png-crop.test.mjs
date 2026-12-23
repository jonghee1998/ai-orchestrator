import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readPng, cropTop, fitTop, pngChunk } from "./png-crop.mjs";
import { shrinkLong, selectShots, buildIndex, collect } from "./screens-publish.mjs";
import { encode, decode, MAX_BYTES } from "./screens-log.mjs";

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** 줄마다 필터 0~4를 돌아가며 쓰는 RGBA PNG(점 값은 noise면 무작위, 아니면 줄 번호로). */
export function makePng(width, height, { noise = false, bitDepth = 8, colorType = 6 } = {}) {
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp + 1;
  const raw = noise ? crypto.randomBytes(stride * height) : Buffer.alloc(stride * height, 7);
  for (let y = 0; y < height; y++) { raw[y * stride] = y % 5; if (!noise) raw[y * stride + 1] = y & 0xff; }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = bitDepth; ihdr[9] = colorType;
  return Buffer.concat([SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}
/** 시험용 PNG 풀기(필터 0~4) → 점 줄들. */
function pixels(buf) {
  const p = readPng(buf);
  const bpp = p.colorType === 6 ? 4 : 3, stride = p.width * bpp;
  const raw = zlib.inflateSync(p.idat);
  const rows = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < p.height; y++) {
    const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const add = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
      line[i] = (line[i] + add) & 0xff;
    }
    rows.push(line); prev = line;
  }
  return rows;
}

test("2.181.0 [경계] cropTop: 위 N줄은 원본과 점 값이 똑같고(필터 0~4 섞임) 높이만 N", () => {
  const png = makePng(7, 40, { noise: true });
  const out = cropTop(png, 13);
  assert.equal(readPng(out).height, 13);
  assert.equal(readPng(out).width, 7);
  const a = pixels(png), b = pixels(out);
  assert.equal(b.length, 13);
  for (let y = 0; y < 13; y++) assert.ok(a[y].equals(b[y]), `줄 ${y}`);
  // RGB(점 3바이트)도
  const rgb = makePng(5, 9, { noise: true, colorType: 2 });
  const o2 = cropTop(rgb, 4);
  pixels(rgb).slice(0, 4).forEach((r, y) => assert.ok(r.equals(pixels(o2)[y])));
});

test("2.181.0 [빈 값·없음·경계] cropTop·fitTop: PNG 아님·16비트·0줄은 null, 높이 이상·이미 작으면 그대로", () => {
  const png = makePng(4, 10);
  assert.equal(cropTop(Buffer.from("not png"), 3), null);
  assert.equal(cropTop(null, 3), null);
  assert.equal(cropTop(makePng(4, 10, { bitDepth: 16 }), 3), null);
  assert.equal(cropTop(png, 0), null);
  assert.equal(cropTop(png, -1), null);
  assert.equal(cropTop(png, 10), png);
  assert.equal(cropTop(png, 99), png);
  // [경계] 아주 큰 값·아주 작은 값·소수: Number.MAX_VALUE는 원본 그대로, Infinity·NaN은 null, 0.5줄은 0줄(null), 3.9줄은 3줄
  assert.equal(cropTop(png, Number.MAX_VALUE), png);
  assert.equal(cropTop(png, Infinity), null);
  assert.equal(cropTop(png, NaN), null);
  assert.equal(cropTop(png, Number.MIN_VALUE), null);
  assert.equal(readPng(cropTop(png, 3.9)).height, 3);
  assert.deepEqual(fitTop(png, png.length), { data: png, rows: 10, height: 10 });
  assert.equal(fitTop(Buffer.from("x".repeat(100)), 10), null);
  assert.equal(fitTop(png, 0), null);
  const broken = Buffer.from(png); broken.writeUInt32BE(99999, 8);   // IHDR 길이를 깨뜨림
  assert.equal(readPng(broken), null);
});

test("2.181.0 [되풀이] fitTop: 줄여 가며 다시 잘라 한도 안에 들어가고, 남긴 줄 수를 알려 준다", () => {
  const png = makePng(60, 1200, { noise: true });   // 거의 안 줄어드는 무작위 점 → 약 290KB
  const fit = fitTop(png, 50_000);
  assert.ok(fit.data.length <= 50_000, `${fit.data.length}`);
  assert.ok(fit.rows > 0 && fit.rows < 1200);
  assert.equal(fit.height, 1200);
  assert.equal(readPng(fit.data).height, fit.rows);
});

test("2.181.0 [버그] 갈래 올리기: 한 장 한도를 넘는 긴 사진(허브 #803 패치노트)은 빼지 않고 윗부분을 올리고 index에 '일부'를 남긴다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shots-"));
  const big = makePng(60, 1200, { noise: true });
  fs.writeFileSync(path.join(dir, "patch-notes-390.png"), big);
  fs.writeFileSync(path.join(dir, "agents-390.png"), makePng(4, 10));
  fs.writeFileSync(path.join(dir, "x-390.png"), Buffer.alloc(200_000, 1));   // PNG 아님 → 그대로(뒤에서 'PNG 아님')
  const maxFile = 60_000;
  const before = selectShots(collect(dir), { maxFile });
  assert.ok(before.skipped.some((s) => s.name === "patch-notes-390.png"), "고치기 전 모양: 통째로 빠짐");
  const entries = shrinkLong(collect(dir), { maxFile, tmpDir: path.join(dir, "tmp") });
  const pn = entries.find((e) => e.name === "patch-notes-390.png");
  assert.ok(pn.cropped && pn.cropped.rows < 1200 && pn.cropped.height === 1200);
  assert.ok(pn.bytes <= maxFile && fs.statSync(pn.file).size === pn.bytes);
  assert.ok(pn.file.startsWith(path.join(dir, "tmp")), "원본은 그대로 두고 따로 씀");
  assert.equal(fs.statSync(path.join(dir, "patch-notes-390.png")).size, big.length);
  const sel = selectShots(entries, { maxFile });
  assert.ok(sel.files.some((f) => f.name === "patch-notes-390.png" && f.cropped));
  assert.ok(!sel.skipped.some((s) => s.name === "patch-notes-390.png"));
  const idx = buildIndex({ repo: "o/r", pr: 805, sha: "76ffcc8979aa9904a55e6bc02827ff70f8d8df8c", publishedAt: "2026-12-23T00:00:00Z", files: sel.files });
  assert.deepEqual(idx.files.find((f) => f.name === "patch-notes-390.png").cropped, pn.cropped);
  assert.equal(idx.files.find((f) => f.name === "agents-390.png").cropped, undefined);
  // tmpDir이 없으면(호출 실수) 손대지 않음 → 예전처럼 뺌
  assert.equal(shrinkLong(collect(dir), { maxFile }).find((e) => e.name === "patch-notes-390.png").cropped, undefined);
});

test("2.181.0 [버그] 로그 찍기: 전체 한도를 넘는 긴 사진은 윗부분만 찍고 되돌리면 PNG로 풀린다", () => {
  const big = makePng(400, 3000, { noise: true });   // 약 4.8MB > 4MB
  assert.ok(big.length > MAX_BYTES);
  const small = makePng(4, 10);
  const text = encode([{ name: "agents-390.png", data: small }, { name: "patch-notes-390.png", data: big }]);
  assert.match(text, /patch-notes-390\.png은 길어서 위 \d+\/3000줄만 찍음/);
  assert.doesNotMatch(text, /patch-notes-390\.png은 뺌/);
  const shots = decode(text);
  assert.ok(shots.get("agents-390.png").equals(small));
  const h = readPng(shots.get("patch-notes-390.png")).height;
  assert.ok(h > 0 && h < 3000);
});
