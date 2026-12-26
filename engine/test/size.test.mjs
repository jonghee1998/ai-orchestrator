// 다시 쌓이지 않게: 글과 코드가 상한을 넘으면 실패한다. 하나를 넣으려면 하나를 뺀다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { LIMITS, SHEET } from "../scope.mjs";

const root = new URL("..", import.meta.url);
const lines = (f) => fs.readFileSync(f, "utf8").split("\n").length - 1;
test("기준 글과 엔진 크기 상한", () => {
  assert.ok(SHEET.length <= LIMITS.sheetChars, `기준 글 ${SHEET.length}자 > ${LIMITS.sheetChars}`);
  const files = fs.readdirSync(root).filter((f) => /\.(mjs|sh|yml)$/.test(f)).map((f) => new URL(f, root));
  for (const f of files.filter((f) => f.pathname.endsWith(".mjs"))) assert.equal(spawnSync(process.execPath, ["--check", f.pathname], { encoding: "utf8" }).stderr, "", "읽히지 않는 파일");
  const sum = [...files, new URL("../.github/workflows/next.yml", root)].reduce((n, f) => n + lines(f), 0);
  assert.ok(sum <= LIMITS.engineLines, `엔진 ${sum}줄 > ${LIMITS.engineLines}`);
});
