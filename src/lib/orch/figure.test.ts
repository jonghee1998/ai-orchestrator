import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { FigureFormatError, keepFigure, layout, parseFigure, pathOf, rowSteps, type Figure } from "./figure";

const TEXT = fs.readFileSync(path.join(process.cwd(), "scripts/screens/figure.json"), "utf8");
const sample = () => JSON.parse(TEXT) as Figure;

test("구조 그림: 자료의 flow·types 차례대로 자리를 잡고, 자료에 늘어난 단계와 유형도 그린다", () => {
  const f = parseFigure(TEXT), L = layout(f, 334);   // 390px 폰에서 그림 칸의 폭
  const ys = f.flow.flatMap((row) => rowSteps(row).map((id) => L.box[id].y));
  assert.deepEqual(ys, [...ys].sort((a, b) => a - b));
  assert.deepEqual([L.box.ask, L.box.card, L.box.check], [{ x: 0, y: 0, w: 76, h: 44 }, { x: 94, y: 0, w: 240, h: 44 }, { x: 16, y: 130, w: 318, h: 44 }]);
  assert.deepEqual(L.types.map((t) => t.key), ["see", "do", "store", "risk"]);
  assert.equal(pathOf(f, []), null);
  assert.equal(pathOf(f, ["store", "see"])?.summary, "승인 2번 · 독립 검수 2개 · 새 테스트 최대 1개");

  const g = sample();   // 단계 '번역'과 유형 '속도'가 생긴 자료
  g.steps.push({ ...g.steps[0], id: "translate", name: "번역" });
  g.flow.splice(4, 0, ["translate"]);
  g.types.push({ ...g.types[0], key: "speed", name: "속도" });
  for (const [k, p] of Object.entries(g.paths)) g.paths[`${k},speed`] = p;
  g.paths.speed = g.paths.see;
  const M = layout(parseFigure(JSON.stringify(g)), 334);
  assert.ok(M.box.before.y < M.box.translate.y && M.box.translate.y < M.box.precheck.y);
  assert.deepEqual(M.types.map((t) => t.key), ["see", "do", "store", "risk", "speed"]);
  assert.equal(M.H, L.H + 58);
});

test("구조 그림: 그릴 수 없는 자료는 까닭을 적어 막고, 다시 읽기에 실패하면 마지막 그림을 남긴다", () => {
  const broken = (change: (f: Figure) => unknown) => { const f = sample(); change(f); return JSON.stringify(f); };
  for (const [text, why] of [
    ["<html>", /JSON이 아님/], ["[]", /객체가 아님/],
    [broken((f) => Object.assign(f, { v: 2 })), /v가 1이 아님/],
    [broken((f) => f.flow.push(["ghost"])), /flow의 단계 'ghost'가 steps에 없음/],
    [broken((f) => { f.back.to = "ghost"; }), /back의 단계 'ghost'가 steps에 없음/],
    [broken((f) => { delete f.paths["see,do"]; }), /paths에 'see,do'가 없음/],
    [broken((f) => { f.steps[0].on = ["ghost"]; }), /steps의 'ask' on/],
    [broken((f) => { f.steps[0].sheet = [{ name: "규칙" }]; }), /steps의 'ask' 판/],
  ] as [string, RegExp][]) assert.throws(() => parseFigure(text), (e) => e instanceof FigureFormatError && why.test(e.message), String(why));

  const read = { figure: sample(), error: null }, failed = { figure: null, error: "GitHub 오류 500" };
  assert.deepEqual(keepFigure(read, failed), { figure: read.figure, error: "GitHub 오류 500" });
  assert.deepEqual(keepFigure(failed, read), read);
});
