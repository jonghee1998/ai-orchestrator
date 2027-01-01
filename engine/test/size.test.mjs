// 기준 글은 AI를 부를 때마다 읽히니 짧게 둔다. 엔진은 끝없이 커지는 것만 알아챈다: 맞추려고 줄이는 수가 아니라, 넘으면 왜 커졌는지 보라는 뜻이다.
// 글자로 센다(긴 줄에 몰아 적으면 줄 수는 그대로다). 설명(주석)과, 화면에 나올 글인 구조 그림(figure.mjs)은 세지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { SHEET } from "../scope.mjs";

const MOST = { 기준: 1500, 엔진: 150_000 };
const root = new URL("..", import.meta.url), size = (...files) => files.reduce((n, f) => n + fs.readFileSync(new URL(f, root), "utf8").replace(f.endsWith(".mjs") ? /^\s*(?:\/\/|\/?\*).*\n|\s{3}\/\/ .*$/gm : /^\s*#.*\n|\s{3}# .*$/gm, "").length, 0);
test("기준 글과 엔진의 크기 상한", () => {
  const files = fs.readdirSync(root).filter((f) => /\.(mjs|sh|yml)$/.test(f) && f !== "figure.mjs");
  for (const f of [...files, "figure.mjs"].filter((f) => f.endsWith(".mjs"))) assert.equal(spawnSync(process.execPath, ["--check", new URL(f, root).pathname], { encoding: "utf8" }).stderr, "", "읽히지 않는 파일");
  const now = { 기준: SHEET.length, 엔진: size(...files, "../.github/workflows/next.yml") };
  for (const [k, n] of Object.entries(now)) assert.ok(n <= MOST[k], `${k} ${n}자 > ${MOST[k]}자`);
});
