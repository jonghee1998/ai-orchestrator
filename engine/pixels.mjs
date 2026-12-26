// PNG 사진 둘이 눈에 같은지 보이는 픽셀로 견준다. 같은 화면도 다시 찍으면 파일 바이트는 달라진다(티칭 #333과 #329: 9장 모두).
// 8비트 회색·RGB·알파, 인터레이스 없는 것만. 그 밖이거나 한 색뿐인 빈 화면이면 null이고, 부르는 쪽은 다르다고 본다.
import zlib from "node:zlib";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };
const MAX_PIXELS = 60_000_000;   // 세로로 긴 화면도 넉넉히(390×20000 = 780만). 이상한 크기는 풀지 않는다.

/** PNG 버퍼 → { 크기, 픽셀 }, 또는 null. */
function pixels(buf) {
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
    let flat = true;
    for (let i = bpp; flat && i < out.length; i++) if (out[i] !== out[i - bpp]) flat = false;
    return flat ? null : { shape: `${width}x${height}:${color}`, ch, width, out };
  } catch {
    return null;
  }
}

const UNSEEN = 3;   // 255단계 가운데 이만큼까지는 눈에 보이지 않는다(티칭 #360: 같은 화면을 다시 찍어도 3까지 달랐다)
/** 두 사진이 눈에 같은가. 점 한둘은 보이지 않으므로 3×3칸에 다른 점이 셋은 모여야 다르다고 본다(1px 테두리도 셋이 이어진다). 읽을 수 없거나 빈 화면이면 다르다. */
export function same(a, b) {
  const x = pixels(a), y = pixels(b);
  if (!x || !y || x.shape !== y.shape) return false;
  const { ch, width } = x, seen = new Set();
  for (let i = 0; i < x.out.length; i++) if (Math.abs(x.out[i] - y.out[i]) > UNSEEN) seen.add(Math.floor(i / ch));
  for (const p of seen) {
    let near = 0;
    for (const row of [-width, 0, width]) for (const col of [-1, 0, 1]) if (seen.has(p + row + col) && (p % width) + col === (p + row + col) % width) near++;
    if (near > 2) return false;
  }
  return true;
}
