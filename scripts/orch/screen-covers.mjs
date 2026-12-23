// 엔진 2.210.0: 찍힌 사진에 '실제로 나오는' 화면 파일 목록(covers). '사진이 고치기 전과 같으면 확인 없이 넘어감'이 쓴다 —
// 바뀐 컴포넌트가 찍힌 화면 어디에도 없으면 사진이 같아도 아무것도 말해 주지 않으므로 사람에게 묻는다.
// 사진 이름(route)과 정확히 맞는 page 파일에서 시작해 import를 따라간다. 결정적, AI 호출 없음. 애매하면 언제나 목록에서 뺀다(빼면 묻게 될 뿐):
//  - 사진 이름이 화면 경로와 딱 같을 때만(admin-users 사진은 /admin이 아님). 동적 칸([id])은 글자 하나 이상, 단 그 이름이 다른 고정 화면의 상태
//    사진일 수 있으면(고정 화면 slug + '-') 뺀다. 이름이 다르게 지어진 사진은 impact-map screensPhotoPages { "사진 이름": "page 파일" }로 잇는다.
//  - `export … from`(모아 다시 내보내는 파일)과 `import type`은 따라가지 않는다 — 안 쓰는 컴포넌트까지 '나온다'고 세지 않게.
//  - layout·template은 넣지 않는다(찍지 않은 화면에도 걸림).
import fs from "node:fs";
import path from "node:path";
import { routeOf, SCREENS_DIR } from "./screen-routes.mjs";

const CODE = /\.(?:tsx|ts|jsx|js|mjs)$/;
const EXTS = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", "/index.tsx", "/index.ts", "/index.js"];
const slugOf = (route) => (route === "/" ? "home" : route.slice(1).split("/").map((x) => (/^\[.*\]$/.test(x) ? "*" : x)).join("-"));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 사진 이름들 → 그 사진이 연 page 파일들(위 규칙). files: 저장소 파일 목록, map: impact-map screensPhotoPages. */
export function photoPages(routes, files, map = null) {
  const pages = (files ?? []).filter((f) => !f.startsWith(SCREENS_DIR) && routeOf(f) !== null).map((f) => ({ f, slug: slugOf(routeOf(f)) }));
  const fixed = pages.filter((p) => !p.slug.includes("*")).map((p) => p.slug);
  const out = new Set();
  for (const r of new Set(routes ?? [])) {
    if (typeof r !== "string" || !r) continue;
    const named = map && typeof map === "object" && Object.hasOwn(map, r) ? map[r] : null;
    if (named) { if (pages.some((p) => p.f === named)) out.add(named); continue; }
    const exact = pages.filter((p) => p.slug === r);
    if (exact.length) { if (exact.length === 1) out.add(exact[0].f); continue; }
    if (fixed.some((s) => r.startsWith(`${s}-`))) continue;   // 고정 화면의 상태 사진일 수 있음
    const dyn = pages.filter((p) => p.slug.includes("*") && new RegExp(`^${p.slug.split("*").map(esc).join("[^]+")}$`).test(r));
    if (dyn.length === 1) out.add(dyn[0].f);
  }
  return [...out].sort();
}

/** 코드 글자에서 실제로 가져다 쓰는 import 경로들(import type·export … from 제외, 동적 import("…") 포함). */
export function importsOf(text) {
  const code = String(text ?? "").replace(/\/\*[^]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const out = [];
  for (const m of code.matchAll(/(?:^|[;\n])\s*import\s+(?!type\b)(?:[^'";]*?\bfrom\s*)?['"]([^'"\n]+)['"]/g)) out.push(m[1]);
  for (const m of code.matchAll(/\bimport\(\s*['"]([^'"\n]+)['"]\s*\)/g)) out.push(m[1]);
  return out;
}

/** page 파일들에서 import로 닿는 저장소 파일 목록(page 포함). read(파일) → 글자 또는 null. */
export function reachable(pages, files, read) {
  const has = new Set(files ?? []), seen = new Set(), todo = [...(pages ?? [])];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || !has.has(f)) continue;
    seen.add(f);
    if (!CODE.test(f)) continue;
    for (const spec of importsOf(read(f))) {
      const bases = spec.startsWith("@/") ? [spec.slice(2), `src/${spec.slice(2)}`] : spec.startsWith(".") ? [path.posix.normalize(path.posix.join(path.posix.dirname(f), spec))] : [];
      const hit = bases.flatMap((b) => EXTS.map((e) => b + e)).find((x) => has.has(x));
      if (hit) todo.push(hit);
    }
  }
  return [...seen].sort();
}

/** 받아 둔 저장소 폴더와 사진 이름들 → covers. 못 읽으면 빈 목록(= 묻는다). */
export function coversIn(dir, files, routes) {
  const read = (f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch { return null; } };
  let map = null;
  try { map = JSON.parse(read("docs/impact-map.json") ?? "{}").screensPhotoPages ?? null; } catch { /* 없음 */ }
  return reachable(photoPages(routes, files, map), files, read);
}
