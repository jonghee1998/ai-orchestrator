import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { encode, decode, pickShots, BEGIN, END, MAX_FILES } from "./screens-log.mjs";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(30000, 7)]);

test("찍은 사진을 GitHub 잡 로그(줄마다 시각 붙음)에서 그대로 되돌린다", () => {
  const text = encode([{ name: "agents-390.png", data: PNG }, { name: "agents-webkit-360.png", data: PNG }]);
  const log = text.split("\n").map((l) => `2026-12-18T14:03:11.1234567Z ${l}`).join("\n");
  const shots = decode(log);
  assert.deepEqual([...shots.keys()], ["agents-390.png", "agents-webkit-360.png"]);
  assert.ok(shots.get("agents-390.png").equals(PNG));
});

test("로그가 잘려 끝 표시가 없거나 PNG가 아니면 사진으로 치지 않는다", () => {
  const text = encode([{ name: "a-390.png", data: PNG }]);
  assert.equal(decode(text.split("\n").slice(0, -2).join("\n")).size, 0);
  const notPng = encode([{ name: "b-390.png", data: Buffer.alloc(100, 1) }]);
  assert.equal(decode(notPng).size, 0);
  const mixed = `${BEGIN}c-390.png\n##[error] 끼어든 글\n${END}c-390.png\n`;
  assert.equal(decode(mixed).size, 0);
});

test("이름이 경로처럼 생긴 사진은 찍지도 되돌리지도 않는다", () => {
  assert.equal(encode([{ name: "../x.png", data: PNG }]).includes(BEGIN), false);
  const evil = `${BEGIN}../x.png\n${PNG.toString("base64")}\n${END}../x.png\n`;
  assert.equal(decode(evil).size, 0);
});

test("고르는 사진: 폰 폭 390과 WebKit만, 최대 장수 제한", () => {
  const names = ["agents-360.png", "agents-390.png", "agents-430.png", "agents-webkit-360.png", "failures.json", "home-390.png", "architecture-expanded-390.png", "projects-390.png"];
  // 사파리 → 크롬 기본 → 펼침 사진 순(이름순이면 크기 한도에 걸려 중요한 탭이 빠졌음)
  assert.deepEqual(pickShots(names), ["agents-webkit-360.png", "agents-390.png", "home-390.png", "projects-390.png", "architecture-expanded-390.png"]);
  const many = Array.from({ length: 30 }, (_, i) => `t${String(i).padStart(2, "0")}-390.png`);
  assert.equal(pickShots(many).length, MAX_FILES);
});

test("CI screens 잡이 PR에서 사진을 로그에 찍는 단계를 갖고 있다(빠지면 PM이 다시 8~10분 임시 실행을 돌려야 함)", () => {
  const ci = fs.readFileSync(path.join(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8");
  const job = ci.slice(ci.indexOf("\n  screens:"));
  assert.match(job, /node scripts\/orch\/screens-log\.mjs out \.screens/);
  const step = job.slice(job.indexOf("screens-log.mjs out") - 400, job.indexOf("screens-log.mjs out"));
  assert.match(step, /always\(\)/, "화면 테스트가 실패해도 사진은 찍어야 함");
});

test("명령으로 큰 사진을 파이프로 찍어도 끝까지 나간다(process.exit로 잘리던 버그 재발 방지)", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "logdump-"));
  const big = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(400000, 3)]);
  fs.writeFileSync(path.join(dir, "agents-390.png"), big);
  fs.writeFileSync(path.join(dir, "agents-webkit-390.png"), big);
  const out = execFileSync(process.execPath, [path.join(import.meta.dirname, "screens-log.mjs"), "out", dir], { maxBuffer: 1 << 26 }).toString();
  const shots = decode(out);
  assert.equal(shots.size, 2);
  assert.ok(shots.get("agents-webkit-390.png").equals(big));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("로그 조각 경계의 BOM이 줄 앞에 끼어도 사진을 되돌린다(12-18 #693 실제 로그)", () => {
  const lines = encode([{ name: "architecture-expanded-390.png", data: Buffer.concat([PNG, Buffer.alloc(50000, 9)]) }]).split("\n");
  const log = lines.map((l) => `2026-12-18T14:52:23.9073652Z ${l}`);
  log[2] = "\uFEFF" + log[2]; // 실제 로그처럼 시각 앞에 BOM
  assert.equal(decode(log.join("\n")).size, 1);
});

test("한 장이 크기 한도를 넘으면 그 장만 빼고 뒤의 작은 사진은 찍는다", async () => {
  const { MAX_BYTES } = await import("./screens-log.mjs");
  const huge = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(MAX_BYTES, 1)]);
  const shots = decode(encode([{ name: "a-390.png", data: huge }, { name: "b-390.png", data: PNG }]));
  assert.deepEqual([...shots.keys()], ["b-390.png"]);
});

test("2.181.0 [버그] 허브 로그 찍기도 한도를 넘는 긴 사진(패치노트)은 윗부분만 찍는다", async () => {
  const zlib = await import("node:zlib");
  const crypto = await import("node:crypto");
  const { pngChunk, readPng } = await import("./png-crop.mjs");
  const { encode, decode, MAX_BYTES } = await import("./screens-log.mjs");
  const w = 400, h = 3000, stride = w * 4 + 1;
  const raw = crypto.randomBytes(stride * h);
  for (let y = 0; y < h; y++) raw[y * stride] = 0;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
  assert.ok(big.length > MAX_BYTES);
  const text = encode([{ name: "patch-notes-390.png", data: big }]);
  assert.match(text, /patch-notes-390\.png은 길어서 위 \d+\/3000줄만 찍음/);
  assert.ok(readPng(decode(text).get("patch-notes-390.png")).height < 3000);
});

test("2.231.0 [겹침] 사진을 로그에 찍는 도구는 한 벌(허브 사본이 따로 고쳐지며 순서가 달라졌음)", () => {
  const root = path.join(import.meta.dirname, "..");
  const makers = fs.readdirSync(root, { recursive: true }).map((f) => String(f).replaceAll("\\", "/")).filter((f) => /\.mjs$/.test(f) && !/\.test\.mjs$/.test(f) && !f.includes("node_modules/") && /SHOT-BEGIN/.test(fs.readFileSync(path.join(root, f), "utf8")));
  assert.deepEqual(makers, ["orch/screens-log.mjs"], "사진을 로그 글로 바꾸는 파일은 하나");
  const src = fs.readFileSync(path.join(import.meta.dirname, "screens-log.mjs"), "utf8");
  assert.doesNotMatch(src, /log-dump\.mjs (?:in|out)/, "안내 글도 실제 파일 이름으로");
});
