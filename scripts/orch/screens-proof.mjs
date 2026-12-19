#!/usr/bin/env node
// 엔진 2.141.0: 화면 검사가 사파리(WebKit) 폰 사진을 찍었는지 확인한다 — 없으면 CI 'screens' 잡을 실패시킨다.
// 계기(12-19): 사파리 검사가 허브 CI에만 있었고 다른 프로젝트 화면 검사는 크롬만 썼다. 아이폰(사파리)에서만 깨지는 화면을 못 잡음.
// 사진 이름 규칙: 사파리는 이름에 `webkit`과 `-390`/`-360`(예 `home-webkit-390.png`), 크롬 비교는 `-390.png`이고 webkit이 아닌 것.
//   node screens-proof.mjs [폴더=.screens]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const isWebkit = (n) => /webkit/i.test(n);
export function proofProblems(names) {
  const png = (names ?? []).filter((n) => /\.png$/i.test(n));
  const wk390 = png.filter((n) => isWebkit(n) && /-390\.png$/i.test(n));
  const wk360 = png.filter((n) => isWebkit(n) && /-360\.png$/i.test(n));
  const ch390 = png.filter((n) => !isWebkit(n) && /-390\.png$/i.test(n));
  const problems = [];
  if (!wk390.length) problems.push("사파리(WebKit) 폭 390 사진 없음(이름에 webkit과 -390)");
  if (!wk360.length) problems.push("사파리(WebKit) 폭 360 사진 없음(이름에 webkit과 -360)");
  if (!ch390.length) problems.push("크롬 비교용 폭 390 사진 없음(-390.png, webkit 아님)");
  return { problems, counts: { webkit390: wk390.length, webkit360: wk360.length, chrome390: ch390.length } };
}

function main(argv) {
  const dir = argv[0] || ".screens";
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const { problems, counts } = proofProblems(names);
  if (problems.length) {
    console.error(`❌ SCREENS-PROOF (${path.resolve(dir)}): ${problems.join(" · ")}`);
    console.error("화면 검사(scripts/screens/run.mjs)가 webkit.launch()로 폭 390·360 사진을, chromium으로 폭 390 사진을 남겨야 합니다(엔진 2.141.0). CI는 npx playwright install --with-deps chromium webkit.");
    return 1;
  }
  console.log(`✅ SCREENS-PROOF: 사파리 390 ${counts.webkit390}장 · 사파리 360 ${counts.webkit360}장 · 크롬 390 ${counts.chrome390}장`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
