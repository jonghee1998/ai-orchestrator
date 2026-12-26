// 긴 화면 사진의 윗부분만 남기기 (엔진 2.181.0). 의존 패키지 없이 node:zlib만 쓴다.
// 왜: 화면 사진을 갈래(screens-publish.mjs, 한 장 10MB)와 CI 로그(screens-log.mjs, 합 4MB)에 올리는데, 한도를 넘는 사진은 통째로 뺐다.
//   12-22 허브 #803(패치노트 글자 끊김)은 확인할 바로 그 화면 patch-notes-360·390·430.png(세로로 아주 긴 한 장, 10MB 넘음)이 셋 다 빠져서
//   PM이 사진을 못 보고 사용자에게 사진 없이 확인을 부탁해야 했다(artifact 내려받기는 막힘).
// 방법: PNG의 줄은 바로 윗줄만 보고 풀리므로(필터), 압축을 푼 데이터의 앞 N줄을 그대로 두고 높이만 N으로 바꿔 다시 압축하면 윗부분 사진이 된다.
//   점 값을 다시 계산하지 않으니 색이 바뀌지 않는다. 8비트 회색·RGB·회색+투명·RGBA, 비월(interlace) 없음만 다루고, 그 밖은 null(→ 예전처럼 뺌).
import zlib from "node:zlib";

export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SIG = PNG_MAGIC;

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** PNG를 읽어 { width, height, bitDepth, colorType, interlace, idat } — PNG가 아니거나 깨졌으면 null. */
export function readPng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return null;
  let off = 8, ihdr = null;
  const idat = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    if (off + 12 + len > buf.length) return null;
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") ihdr = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  if (!ihdr || ihdr.length < 13 || !idat.length) return null;
  return { width: ihdr.readUInt32BE(0), height: ihdr.readUInt32BE(4), bitDepth: ihdr[8], colorType: ihdr[9], interlace: ihdr[12], idat: Buffer.concat(idat) };
}

const BPP = { 0: 1, 2: 3, 4: 2, 6: 4 };   // 회색·RGB·회색+투명·RGBA (8비트 기준 한 점의 바이트)

/** 윗부분 rows줄만 남긴 PNG. 다룰 수 없는 PNG·rows가 0 이하면 null, rows가 높이 이상이면 원본 그대로. */
export function cropTop(buf, rows) {
  const p = readPng(buf);
  if (!p || p.bitDepth !== 8 || p.interlace !== 0 || !BPP[p.colorType] || !p.width) return null;
  const n = Math.floor(Number(rows));
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= p.height) return buf;
  let raw;
  try { raw = zlib.inflateSync(p.idat); } catch { return null; }
  const stride = p.width * BPP[p.colorType] + 1;   // 줄마다 앞에 필터 1바이트
  if (raw.length < stride * n) return null;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(p.width, 0); ihdr.writeUInt32BE(n, 4);
  ihdr[8] = 8; ihdr[9] = p.colorType;
  return Buffer.concat([SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw.subarray(0, stride * n), { level: 9 })), pngChunk("IEND", Buffer.alloc(0))]);
}

/**
 * 크기가 maxBytes 이하가 되게 윗부분을 잘라 { data, rows, height } — 이미 작으면 그대로(rows = height), 못 자르면 null.
 * 크기 비율로 줄 수를 어림하고, 그래도 넘으면 줄여 가며 다시 자른다(최대 6번).
 */
export function fitTop(buf, maxBytes) {
  const p = readPng(buf);
  if (!p || !(maxBytes > 0)) return null;
  if (buf.length <= maxBytes) return { data: buf, rows: p.height, height: p.height };
  let rows = Math.floor(p.height * (maxBytes / buf.length) * 0.9);
  for (let i = 0; i < 6 && rows > 0; i++) {
    const out = cropTop(buf, rows);
    if (!out) return null;
    if (out.length <= maxBytes) return { data: out, rows, height: p.height };
    rows = Math.floor(rows * (maxBytes / out.length) * 0.9);
  }
  return null;
}
