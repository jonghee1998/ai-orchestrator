// 다시 쌓이지 않게: 글과 코드가 상한을 넘으면 실패한다. 하나를 넣으려면 하나를 뺀다. 상한은 줄인 만큼 같이 내리고, 올리려면 무엇이 왜 늘었는지 커밋에 적는다.
// 줄이 아니라 글자로 센다: 긴 줄 하나에 몰아 적으면 줄 수는 그대로다. 설명(주석)은 빼고 센다: 까닭을 적은 글을 깎아 맞추지 않게. 구조 그림(figure.mjs)은 화면에 나올 글이라 따로 센다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { SHEET } from "../scope.mjs";

const MOST = { 기준: 1500, 엔진: 113_200, 그림: 18_000 };
const root = new URL("..", import.meta.url), size = (...files) => files.reduce((n, f) => n + fs.readFileSync(new URL(f, root), "utf8").replace(f.endsWith(".mjs") ? /^\s*(?:\/\/|\/?\*).*\n|\s{3}\/\/ .*$/gm : /^\s*#.*\n|\s{3}# .*$/gm, "").length, 0);
test("기준 글과 엔진의 크기 상한", () => {
  const files = fs.readdirSync(root).filter((f) => /\.(mjs|sh|yml)$/.test(f) && f !== "figure.mjs");
  for (const f of [...files, "figure.mjs"].filter((f) => f.endsWith(".mjs"))) assert.equal(spawnSync(process.execPath, ["--check", new URL(f, root).pathname], { encoding: "utf8" }).stderr, "", "읽히지 않는 파일");
  const now = { 기준: SHEET.length, 엔진: size(...files, "../.github/workflows/next.yml"), 그림: size("figure.mjs") };
  for (const [k, n] of Object.entries(now)) assert.ok(n <= MOST[k], `${k} ${n}자 > ${MOST[k]}자`);
});
