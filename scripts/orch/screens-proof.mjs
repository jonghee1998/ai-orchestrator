#!/usr/bin/env node
// 엔진 2.141.0: 화면 검사가 사파리(WebKit) 폰 사진을 찍었는지 확인한다 — 없으면 CI 'screens' 잡을 실패시킨다.
// 계기(12-19): 사파리 검사가 허브 CI에만 있었고 다른 프로젝트 화면 검사는 크롬만 썼다. 아이폰(사파리)에서만 깨지는 화면을 못 잡음.
// 사진 이름 규칙: 사파리는 이름에 `webkit`과 `-390`/`-360`(예 `home-webkit-390.png`), 크롬 비교는 `-390.png`이고 webkit이 아닌 것.
//   node screens-proof.mjs [폴더=.screens]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const isWebkit = (n) => /webkit/i.test(n);

/**
 * 2.142.0: 화면 검사 기준의 한 곳. 모든 프로젝트 CI가 엔진에서 이 파일을 받아 쓰므로, 기준을 바꾸면 모든·새 프로젝트가 같이 따라간다.
 * 각 저장소 화면 검사(run.mjs)가 찍은 사진이 이 기준과 어긋나면(브라우저·폭 하나라도 빠짐) screens 잡이 실패한다.
 * 이름 규칙: 사파리는 `<이름>-webkit-<폭>.png`, 크롬은 webkit이 없는 `<이름>-<폭>.png`.
 */
export const SCREEN_MATRIX = Object.freeze([
  { browser: "webkit", label: "사파리(WebKit)", widths: [390, 360] },
  { browser: "chromium", label: "크롬", widths: [390] },
]);

export function proofProblems(names, matrix = SCREEN_MATRIX) {
  const png = (names ?? []).filter((n) => /\.png$/i.test(n));
  const problems = [];
  const counts = {};
  for (const { browser, label, widths } of matrix) {
    for (const w of widths) {
      const re = new RegExp(`-${w}\\.png$`, "i");
      const hit = png.filter((n) => re.test(n) && (browser === "webkit" ? isWebkit(n) : !isWebkit(n)));
      counts[`${browser === "webkit" ? "webkit" : "chrome"}${w}`] = hit.length;
      if (!hit.length) problems.push(`${label} 폭 ${w} 사진 없음(${browser === "webkit" ? `이름에 webkit과 -${w}` : `-${w}.png, webkit 아님`})`);
    }
  }
  return { problems, counts };
}

/** 사람이 읽는 기준 한 줄(설정 점검·오류 글). */
export const matrixText = (matrix = SCREEN_MATRIX) => matrix.map((m) => `${m.label} ${m.widths.join("·")}`).join(", ");

function main(argv) {
  const dir = argv[0] || ".screens";
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const { problems, counts } = proofProblems(names);
  if (problems.length) {
    console.error(`❌ SCREENS-PROOF (${path.resolve(dir)}): ${problems.join(" · ")}`);
    console.error(`화면 검사(scripts/screens/run.mjs)가 엔진 기준(${matrixText()})대로 사진을 남겨야 합니다(엔진 2.141.0·2.142.0). CI는 npx playwright install --with-deps chromium webkit.`);
    return 1;
  }
  console.log(`✅ SCREENS-PROOF (엔진 기준 ${matrixText()}): ${Object.entries(counts).map(([k, v]) => `${k} ${v}장`).join(" · ")}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
