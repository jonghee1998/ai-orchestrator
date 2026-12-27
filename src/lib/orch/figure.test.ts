import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { FigureFormatError, barOf, cellOf, keepFigure, layout, parseFigure, pathOf, rowSteps, stepName, typeName, type Figure } from "./figure";

const read = (name: string) => fs.readFileSync(path.join(process.cwd(), "scripts/screens", name), "utf8");

const TEXT = read("figure.json"), PROJECT = read("project-figure.json");
const sample = () => parseFigure(TEXT);

test("구조 그림: 자료의 flow·types 차례대로 자리를 잡고, 자료에 늘어난 단계와 유형도 그린다", () => {
  const f = parseFigure(TEXT), [s] = f.sections, L = layout(f, 334);   // 390px 폰에서 그림 칸의 폭
  const ys = s.flow.flatMap((row) => rowSteps(row).map((id) => L.box[id].y));
  assert.deepEqual(ys, [...ys].sort((a, b) => a - b));
  assert.deepEqual([L.box.ask, L.box.card, L.box.check], [{ x: 0, y: 0, w: 76, h: 44 }, { x: 94, y: 0, w: 240, h: 44 }, { x: 16, y: 130, w: 318, h: 44 }]);
  assert.deepEqual(L.types.map((t) => t.key), ["see", "do", "store", "risk"]);
  assert.equal(pathOf(s, [])?.summary, "변경 유형을 누르면 분류 기준과 해당 경로 표시");
  assert.equal(pathOf(s, ["store", "see"])?.summary, "승인 2번 · 독립 검수 2개 · 새 테스트 최대 1개");

  const whole = sample(), [g] = whole.sections, paths = g.paths!;   // 단계 '번역'과 유형 '속도'가 생긴 자료
  g.steps.push({ ...g.steps[0], id: "translate", name: "번역" });
  g.flow.splice(4, 0, ["translate"]);
  g.types.push({ ...g.types[0], key: "speed", name: "속도" });
  for (const [k, p] of Object.entries(paths)) paths[k ? `${k},speed` : "speed"] = p;
  const M = layout(parseFigure(JSON.stringify(whole)), 334);
  assert.ok(M.box.before.y < M.box.translate.y && M.box.translate.y < M.box.precheck.y);
  assert.deepEqual(M.types.map((t) => t.key), ["see", "do", "store", "risk", "speed"]);
  assert.equal(M.H, L.H + 58);
});

test("구조 그림: 프로젝트 자료는 구역을 차례로 쌓고, 갈래와 묶음을 나란히 두고, 양옆 줄로 잇는다", () => {
  const f = parseFigure(PROJECT), L = layout(f, 334), last = f.sections[1];
  assert.deepEqual(L.heads.map((h) => h.name), ["매일", "실험"]);
  for (const [a, b] of [["fetch", "study"], ["db", "files"], ["daily", "later"], ["past", "fresh"], ["paper", "real"]]) {
    assert.equal(L.box[a].y, L.box[b].y);
    assert.equal(L.box[a].w, L.box[b].w);
    assert.ok(L.box[a].x + L.box[a].w < L.box[b].x);
  }
  assert.ok(Object.values(L.box).every((b) => b.x >= 16 && b.x + b.w <= 318), "양옆 16px은 잇는 줄의 자리");
  assert.deepEqual(L.lines.filter((l) => l.head?.[2] === "left").length, 1);
  assert.deepEqual(L.cells.map((c) => [c.name, c.on]), [["종목", true], ["테마", false]]);
  assert.deepEqual(pathOf(last, ["theme"])?.skip, ["learn"]);
  assert.equal(pathOf(f.sections[0], ["price"]), undefined);
});

test("구조 그림: 그릴 수 없는 자료는 까닭을 적어 막고, 다시 읽기에 실패하면 마지막 그림을 남긴다", () => {
  const broken = (change: (f: Figure) => unknown) => { const f = sample(); change(f); return JSON.stringify(f); };
  for (const [text, why] of [
    ["<html>", /JSON이 아님/], ["[]", /객체가 아님/],
    [broken((f) => Object.assign(f, { v: 3 })), /v가 2가 아님/],
    [broken((f) => Object.assign(f, { v: 1 })), /v가 2가 아님/],   // 옛 v1은 바꿔 읽지 않는다
    [broken((f) => f.sections[0].flow.push(["ghost"])), /flow의 단계 'ghost'가 steps에 없음/],
    [broken((f) => { f.sections[0].back!.to = "ghost"; }), /back의 단계 'ghost'가 steps에 없음/],
    [broken((f) => { delete f.sections[0].paths!["see,do"]; }), /paths에 'see,do'가 없음/],
    [broken((f) => { f.sections[0].steps[0].on = ["ghost"]; }), /steps의 'ask' on/],
    [broken((f) => { f.sections[0].steps[0].sheet = [{ name: "규칙" }]; }), /steps의 'ask' 판/],
    [broken((f) => { f.feed = { from: "make", to: "ghost" }; }), /feed의 단계 'ghost'가 steps에 없음/],
    [broken((f) => { delete f.sections[0].pick; }), /pick과 paths/],
  ] as [string, RegExp][]) assert.throws(() => parseFigure(text), (e) => e instanceof FigureFormatError && why.test(e.message), String(why));

  const ok = { figure: sample(), error: null }, failed = { figure: null, error: "GitHub 오류 500" };
  assert.deepEqual(keepFigure(ok, failed), { figure: ok.figure, error: "GitHub 오류 500" });
  assert.deepEqual(keepFigure(failed, ok), ok);
});

test("작업 막대: 유형(화면·동작)이면 칸 7개, 하는 일만이면 6개, 같은 번호의 단계는 한 칸, 길이 없으면 null", () => {
  const f = sample();
  const names = (kinds: string[]) => barOf(f, kinds)?.map((c) => c.name);
  assert.deepEqual(names(["see", "do"]), ["착수 조건 확인", "구현", "사전 검사 · PR 생성", "독립 검수 · 자동 검사 (CI)", "병합 승인", "병합", "배포 · 완료 보고"]);
  assert.equal(names(["do"])?.length, 6);
  assert.equal(names(["see"])?.[3], "자동 검사 (CI)", "화면만이면 검수 없이 자동 검사만");
  assert.equal(barOf(f, []), null, "길에 num이 없으면 막대가 없다");
  const bar = barOf(f, ["see", "do"])!;
  assert.deepEqual([cellOf(bar, "make"), cellOf(bar, "ci"), cellOf(bar, "final"), cellOf(bar, "before"), cellOf(bar, null)], [1, 3, 4, -1, -1]);
  assert.equal(cellOf(barOf(f, ["see"])!, "review"), 3, "검수가 길에 없으면 자동 검사 칸");
  assert.deepEqual([stepName(f, "final"), typeName(f, "see"), typeName(f, "zzz")], ["병합 승인", "화면", "zzz"]);
});
