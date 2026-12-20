// 화면 테스트가 실제로 기대는 저장소 파일 (엔진 2.144.0). 결정적, AI 호출 없음.
// screens-needed(CI)와 check-projects U2(매일 점검)가 같은 목록을 쓴다: 여기 든 파일이 바뀌면 screensSkipPaths에 걸려도 화면 테스트를 돈다.
//   ① 화면 스크립트(scripts/screens/*)가 글자로 가리키는 파일 전부, 그 스크립트가 import하는 코드는 import를 따라가며
//   ② ci.yml screens 잡이 `node <파일>`로 직접 돌리는 스크립트와 그 import
// 화면 스크립트가 import하는 엔진 코드(scripts/orch/, 가짜 데이터 만들기용)는 세지 않는다: 엔진과 상황판의 판단이 같은지는
// test 잡(src/lib/orch/plans.test.ts·ideas.test.ts)이, 가짜 데이터가 만들어지는지는 scripts/screens/fixtures.test.mjs가 늘 본다.
// 덕분에 screensSkipPaths는 'scripts/orch/**'처럼 넓게 적어도 된다(새 엔진 파일마다 목록에 더하지 않아도 화면 검사를 건너뜀).
import fs from "node:fs";
import path from "node:path";

export const DECIDER = "scripts/orch/screens-needed.mjs";
export const ENGINE_DIR = "scripts/orch/";
const CODE = /\.(m?[jt]s|cjs)$/;
const LIT = /['"`]([^'"`\s$]*\/[^'"`\s$]*\.[A-Za-z0-9]+)['"`]/g;
const IMP = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"`]([^'"`\s$]+\.[A-Za-z0-9]+)['"`]/g;

function readText(p) {
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
}
function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}
function listCode(dir, rel) {
  const out = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(path.join(dir, d), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.posix.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (CODE.test(e.name)) out.push(p);
    }
  };
  walk(rel);
  return out.sort();
}

/** ci.yml screens 잡이 `node <경로>`로 직접 돌리는 저장소 스크립트(있는 것만 판단은 부르는 쪽). */
export function screensJobScripts(ci) {
  const text = String(ci ?? "");
  const m = /^  screens:\s*$/m.exec(text);
  if (!m) return [];
  const rest = text.slice(m.index + m[0].length);
  const end = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  const job = end < 0 ? rest : rest.slice(0, end);
  const out = new Set();
  for (const r of job.matchAll(/\bnode\s+(?:--[\w-]+(?:=\S+)?\s+)*([\w./-]+\.(?:m?js|cjs))\b/g)) out.add(path.posix.normalize(r[1]));
  out.delete(DECIDER);   // 판단 스크립트 자신은 화면을 시험하지 않는다(자기 단위 테스트가 지킴)
  return [...out].sort();
}

/**
 * 화면 테스트가 기대는 파일 → 처음 그 파일을 가리킨 파일.
 * @param {string} dir 저장소 경로
 * @returns {Map<string,string>}
 */
export function screensReads(dir, { screensDir = "scripts/screens", ci = readText(path.join(dir, ".github/workflows/ci.yml")) } = {}) {
  const reads = new Map();
  const own = new Set(listCode(dir, screensDir));
  const job = screensJobScripts(ci).filter((f) => isFile(path.join(dir, f)));
  for (const f of own) reads.set(f, screensDir);
  for (const f of job) reads.set(f, ".github/workflows/ci.yml (screens)");
  const viaJob = new Set(job);   // 잡이 직접 돌리는 스크립트에서 이어진 코드는 엔진 코드라도 센다(검사 자체이므로)
  const queue = [...own, ...job];
  const seen = new Set(queue);
  while (queue.length) {
    const rel = queue.shift();
    const fromJob = viaJob.has(rel);
    // 화면 스크립트는 글자로 가리킨 파일 전부, 그 밖의 코드는 import만 따라간다(그 코드가 읽는 데이터 파일은 빼고).
    for (const m of readText(path.join(dir, rel)).matchAll(own.has(rel) ? LIT : IMP)) {
      const lit = m[1];
      if (/^[a-z]+:\/\//i.test(lit)) continue;
      const file = lit.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(rel), lit)) : path.posix.normalize(lit);
      if (file.startsWith("..") || !isFile(path.join(dir, file))) continue;
      if (!fromJob && file.startsWith(ENGINE_DIR) && CODE.test(file)) continue;   // 가짜 데이터용 엔진 import (위 설명)
      if (!reads.has(file)) reads.set(file, rel);
      if (CODE.test(file) && !seen.has(file)) { seen.add(file); queue.push(file); if (fromJob) viaJob.add(file); }
    }
  }
  return reads;
}
