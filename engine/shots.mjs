#!/usr/bin/env node
// 자동 검사가 찍어야 할 사진. 아이폰(사파리)에서만 깨지는 화면이 있어 하나라도 빠지면 실패다: node shots.mjs [폴더]
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const NEED = [["사파리", 390, true], ["사파리", 360, true], ["크롬", 390, false]];   // 이름: 사파리 `이름-webkit-390.png`, 크롬 `이름-390.png`
export const missing = (names) => NEED.filter(([, w, safari]) => !names.some((n) => n.toLowerCase().endsWith(`-${w}.png`) && /webkit/i.test(n) === safari)).map(([who, w]) => `${who} 폭 ${w}`);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dir = process.argv[2] || ".screens", none = missing(fs.existsSync(dir) ? fs.readdirSync(dir) : []);
  console.log(none.length ? `::error::${dir}에 없는 사진: ${none.join(", ")}` : "필요한 사진이 모두 있음");
  process.exitCode = none.length ? 1 : 0;
}
