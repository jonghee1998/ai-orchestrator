import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compare, diffShots, publish } from "../photos.mjs";
import { shotRuns } from "../runs.mjs";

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
test("견줄 main 사진은 사진 찍는 작업만 끝나면 쓴다: 다른 검사가 끝나기를 기다리지 않는다", async () => {
  const job = (name, status) => ({ name, status }), gh = (jobs) => ({ get: async () => ({ workflow_runs: [{ id: 2, head_sha: "b", status: "in_progress" }, { id: 1, head_sha: "a", status: "completed" }] }), all: async () => jobs });
  const late = Date.now() + 9000, t0 = Date.now();
  assert.deepEqual(await shotRuns(gh([job("screens (a)", "completed"), job("pytest", "in_progress")]), "b", late), [2, 1]); assert.ok(Date.now() - t0 < 3000);
  assert.deepEqual(await shotRuns(gh([job("screens", "in_progress")]), "zz", 0), [1]);   // 그 커밋의 실행이 없으면 끝난 것 가운데 가장 새것
});
test("바뀌어 보인다고 적은 화면이 사진에서 그대로거나 안 찍혔으면, 다른 사진이 달라도 빠뜨리지 않는다", async () => {
  const zip = (o) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "zip-")); for (const [k, v] of Object.entries(o)) fs.writeFileSync(path.join(d, k), png(v, 0)); execFileSync("python3", ["-m", "zipfile", "-c", "z.zip", ...Object.keys(o)], { cwd: d }); return fs.readFileSync(path.join(d, "z.zip")); };
  const kept = { base: zip({ "stock-390.png": A, "menu-390.png": A }), pr: zip({ "stock-390.png": A, "menu-390.png": B, "note-390.png": B }) };
  const gh = { get: async (p) => (/workflows/.test(p) ? { workflow_runs: [{ id: "base", head_sha: "b", status: "completed" }] } : /\/zip$/.test(p) ? kept[p.split("/")[3]] : { artifacts: [{ id: p.split("/")[3], name: "screens" }] }) };
  const look = async (...places) => compare(gh, "pr", "b", places);
  const r = await look({ screen: "종목 화면", shot: "stock-390.png" }, { screen: "글이 있는 종목", shot: "note-webkit-390.png" }, { screen: "메뉴", shot: "note-390.png" });
  assert.equal(r.unseen.length, 2); assert.match(r.unseen[0].text, /종목 화면.*전과 같음/); assert.match(r.unseen[1].text, /글이 있는 종목.*찍히지 않음/);
  assert.deepEqual((await look({ screen: "새 장면", shot: "note-390.png" })).changed, ["note-390.png", "menu-390.png"]);   // 바뀐 화면을 먼저 보여 드린다
  kept.pr = zip({ "menu-390.png": B }); assert.match((await look({ screen: "종목 화면", shot: "stock-390.png" })).unseen[0].text, /찍히지 않음/);   // 전에는 있던 사진이 사라진 것은 본 것이 아니다
  assert.deepEqual((await compare(gh, "pr", "b")).unseen, []);   // 보이는 것이 안 바뀌는 일
});
test("사진 이름이 한글이어도 보여 드린다", async () => {
  const gh = { repo: "me/r", get: async () => null, post: async () => ({ sha: "s" }), patch: async () => ({}) }, one = new Map([["첫 화면-webkit-390.png", png(A, 0)]]);
  assert.match(await publish(gh, 1, "abcdefgh", { changed: [...one.keys()], before: one, after: one }), /<img src="https:\/\/raw[^" ]+\/before-%EC[^" ]+\.png"/);
});
