import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { encode, decode, pickShots, BEGIN, END, MAX_FILES } from "./log-dump.mjs";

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
  const names = ["agents-360.png", "agents-390.png", "agents-430.png", "agents-webkit-360.png", "failures.json", "home-390.png"];
  assert.deepEqual(pickShots(names), ["agents-390.png", "agents-webkit-360.png", "home-390.png"]);
  const many = Array.from({ length: 30 }, (_, i) => `t${String(i).padStart(2, "0")}-390.png`);
  assert.equal(pickShots(many).length, MAX_FILES);
});

test("CI screens 잡이 PR에서 사진을 로그에 찍는 단계를 갖고 있다(빠지면 PM이 다시 8~10분 임시 실행을 돌려야 함)", () => {
  const ci = fs.readFileSync(path.join(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8");
  const job = ci.slice(ci.indexOf("\n  screens:"));
  assert.match(job, /node scripts\/screens\/log-dump\.mjs out \.screens/);
  const step = job.slice(job.indexOf("log-dump.mjs out") - 400, job.indexOf("log-dump.mjs out"));
  assert.match(step, /always\(\)/, "화면 테스트가 실패해도 사진은 찍어야 함");
});

test("명령으로 큰 사진을 파이프로 찍어도 끝까지 나간다(process.exit로 잘리던 버그 재발 방지)", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "logdump-"));
  const big = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(400000, 3)]);
  fs.writeFileSync(path.join(dir, "agents-390.png"), big);
  fs.writeFileSync(path.join(dir, "agents-webkit-390.png"), big);
  const out = execFileSync(process.execPath, [path.join(import.meta.dirname, "log-dump.mjs"), "out", dir], { maxBuffer: 1 << 26 }).toString();
  const shots = decode(out);
  assert.equal(shots.size, 2);
  assert.ok(shots.get("agents-webkit-390.png").equals(big));
  fs.rmSync(dir, { recursive: true, force: true });
});
