// 엔진 2.217.0: PNG 사진의 '보이는 픽셀'만으로 지문을 만든다 — 같은 화면을 다른 때 찍으면 파일 바이트(압축·메타 정보)는 달라도
// 픽셀은 같다(12-23 ai-teaching #333 대 #329: 9장 모두 파일 해시는 다르고 픽셀은 같음). '사진이 main과 같으면 확인 없이 넘어감'이 쓴다.
// 외부 패키지 없이 node:zlib만. 지원: 8비트 회색·RGB·회색+알파·RGBA, 인터레이스 없음(Playwright·WebKit 스크린샷 모양).
// 그 밖이면 null(같다고 보지 않음 — 비교하는 쪽이 사람에게 묻는다).
import zlib from "node:zlib";
import crypto from "node:crypto";

export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };
const MAX_PIXELS = 60_000_000;   // 세로로 긴 화면도 넉넉히(390×20000 = 780만). 이상한 크기는 풀지 않는다.

/** PNG 버퍼 → { width, height, hash }(필터를 푼 픽셀 줄의 sha256) 또는 null(형식 밖·깨짐). */
export function pixelDigest(buf) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
    let i = 8, ihdr = null;
    const idat = [];
    while (i + 12 <= buf.length) {
      const n = buf.readUInt32BE(i);
      const type = buf.toString("latin1", i + 4, i + 8);
      if (i + 12 + n > buf.length) return null;
      const data = buf.subarray(i + 8, i + 8 + n);
      if (type === "IHDR") ihdr = data;
      else if (type === "IDAT") idat.push(data);
      else if (type === "IEND") break;
      i += 12 + n;
    }
    if (!ihdr || ihdr.length < 13 || !idat.length) return null;
    const width = ihdr.readUInt32BE(0), height = ihdr.readUInt32BE(4);
    const depth = ihdr[8], color = ihdr[9], interlace = ihdr[12];
    const ch = CHANNELS[color];
    if (!ch || depth !== 8 || interlace !== 0 || !width || !height || width * height > MAX_PIXELS) return null;
    const bpp = ch, stride = width * bpp;
    const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height + 1 });   // 머리말이 말한 크기보다 크게 풀리면 던짐 → null
    if (raw.length !== (stride + 1) * height) return null;
    const out = Buffer.alloc(stride * height);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
      const f = raw[y * (stride + 1)];
      const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      const cur = out.subarray(y * stride, (y + 1) * stride);
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
        let v = line[x];
        if (f === 1) v += a;
        else if (f === 2) v += b;
        else if (f === 3) v += (a + b) >> 1;
        else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        else if (f !== 0) return null;
        cur[x] = v & 0xff;
      }
      prev = cur;
    }
    const h = crypto.createHash("sha256");
    h.update(`${width}x${height}:${color}\n`);
    h.update(out);
    // 한 색뿐인 사진 = 아직 안 그려진 빈 화면. 빈 화면끼리 같다고 넘어가지 않게 알린다.
    let flat = true;
    for (let i = bpp; flat && i < out.length; i++) if (out[i] !== out[i - bpp]) flat = false;
    return { width, height, hash: h.digest("hex"), flat };
  } catch {
    return null;
  }
}
