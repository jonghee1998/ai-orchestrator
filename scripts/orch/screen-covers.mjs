// 엔진 2.217.0: 찍힌 사진에 '실제로 나오는' 화면 파일 목록(covers). '사진이 고치기 전과 같으면 확인 없이 넘어감'이 쓴다 —
// 바뀐 컴포넌트가 찍힌 화면 어디에도 없으면 사진이 같아도 아무것도 말해 주지 않으므로 사람에게 묻는다.
// 사진 이름(route)과 정확히 맞는 page 파일에서 시작해 import를 따라간다. 결정적, AI 호출 없음. 애매하면 언제나 목록에서 뺀다(빼면 묻게 될 뿐):
//  - 사진 이름이 화면 경로와 딱 같을 때만(admin-users 사진은 /admin이 아님). 동적 칸([id])은 글자 하나 이상, 단 그 이름이 다른 고정 화면의 상태
//    사진일 수 있으면(고정 화면 slug + '-') 뺀다. 이름이 다르게 지어진 사진은 impact-map screensPhotoPages { "사진 이름": "page 파일" }로 잇는다.
//  - `export … from`(모아 다시 내보내는 파일)과 `import type`은 따라가지 않는다 — 안 쓰는 컴포넌트까지 '나온다'고 세지 않게.
//  - layout·template은 넣지 않는다(찍지 않은 화면에도 걸림).
//  - 폰 폭에서 숨기는 부분이 든 파일은 뺀다(phoneHiddenClasses·hidesOnPhone) — 사진이 폰 폭이라 그 부분을 바꿔도 사진은 늘 같다.
//    숨기는 모양이 부모 컴포넌트에만 있으면 알 수 없다(그런 파일은 impact-map screensSameNeedLook에 적는다).
// 여러 화면이 함께 쓰는 부품은 찍힌 화면 하나에 나오면 '나온다'고 본다(공통 머리글처럼 모든 화면에 걸린 부품까지 모두 찍으라고 하면 늘 묻게 됨).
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
  for (const m of code.matchAll(/(?:^|[;\n])\s*import\s+(?!type\b)([^'";]*?\bfrom\s*)?['"]([^'"\n]+)['"]/g)) {
    const names = /^\s*\{([^}]*)\}\s*from\s*$/.exec(m[1] ?? "")?.[1].split(",").map((x) => x.trim()).filter(Boolean);
    if (names?.length && names.every((x) => /^type\s/.test(x))) continue;   // import { type A, type B } — 모두 타입
    out.push(m[2]);
  }
  for (const m of code.matchAll(/\bimport\(\s*['"]([^'"\n]+)['"]\s*\)/g)) out.push(m[1]);
  return out;
}

/** import 경로 → 저장소 파일(없으면 undefined). has: 저장소 파일 Set. */
function resolveImport(from, spec, has) {
  const bases = spec.startsWith("@/") ? [spec.slice(2), `src/${spec.slice(2)}`] : spec.startsWith(".") ? [path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))] : [];
  return bases.flatMap((b) => EXTS.map((e) => b + e)).find((x) => has.has(x));
}

/** page 파일들에서 import로 닿는 저장소 파일 목록(page 포함). read(파일) → 글자 또는 null. */
export function reachable(pages, files, read) {
  const has = new Set(files ?? []), seen = new Set(), todo = [...(pages ?? [])];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || !has.has(f)) continue;
    seen.add(f);
    if (!CODE.test(f)) continue;
    for (const spec of importsOf(read(f))) { const hit = resolveImport(f, spec, has); if (hit) todo.push(hit); }
  }
  return [...seen].sort();
}

const noComments = (t) => String(t ?? "").replace(/\/\*[^]*?\*\//g, " ");
const CLASS = /\.([\w-]+)/g;
/** 폰 폭에서 걸리는 @media·@container인가(max-width·width<·not min-width), 넓은 화면에서만 걸리는가 */
const isSmall = (at) => /max-width|width\s*<|\bnot\b[^{]*min-width/i.test(at);
const isWide = (at) => !isSmall(at) && /min-width|width\s*>|[<]=?\s*width/i.test(at);
/**
 * css 글자들에서 '좁은 화면이면 숨기는' 이름: 클래스는 `x`, 태그만으로 고르면 `<aside`. 안에 쓴 @media(css nesting)와 @apply hidden도 본다.
 * 클래스·태그로 이을 수 없는 숨김(`[data-x]`·`#id`)이 있으면 "*" — 어느 파일이 숨는지 모르니 부르는 쪽이 모두 묻는다.
 */
export function phoneHiddenClasses(cssTexts) {
  const small = new Set(), base = new Set(), wide = new Set();
  const names = (sel) => sel.split(",").filter((x) => !x.includes("::")).flatMap((x) => {   // ::before 같은 가짜 요소만 숨기는 것은 뺌
    const last = x.trim().replace(/::?[\w-]+(?:\([^)]*\))?/g, "").split(/[\s>+~]+/).pop() ?? "";
    const c = [...last.matchAll(CLASS)].map((m) => m[1]);
    if (c.length) return c;
    const tag = /^[a-z][a-z0-9-]*/i.exec(last)?.[0];
    return tag ? [`<${tag.toLowerCase()}`] : last === "&" || last === "" ? [] : ["*"];
  });
  const take = (decls, stack) => {
    const own = [...stack].reverse().find((x) => !x.startsWith("@"));
    if (!own) return;
    const at = stack.filter((x) => /^@(?:media|container)/i.test(x)).join(" ");
    const show = /(?:^|[;\s])display\s*:\s*([\w-]+)/i.exec(decls)?.[1]?.toLowerCase() ?? /(?:^|[;\s])visibility\s*:\s*([\w-]+)/i.exec(decls)?.[1]?.toLowerCase();
    const apply = [...decls.matchAll(/@apply\s+([^;]+)/g)].flatMap((m) => m[1].trim().split(/\s+/));
    const ns = names(own);
    if (hidesTokens(apply)) for (const c of ns) small.add(c);
    const off = show === "none" || show === "hidden" || apply.includes("hidden") || apply.includes("invisible");
    if (off) { for (const c of ns) if (isSmall(at)) small.add(c); else if (!at) base.add(c); }
    else if (show && isWide(at)) for (const c of ns) wide.add(c);
  };
  for (const text of cssTexts ?? []) {
    const stack = [];
    let buf = "";
    for (const ch of noComments(text)) {
      if (ch === "{") {   // 앞의 ';'까지는 바깥 규칙의 선언, 그 뒤가 새 선택자
        const k = buf.lastIndexOf(";");
        if (k >= 0) take(buf.slice(0, k), stack);
        stack.push(buf.slice(k + 1).trim()); buf = "";
      } else if (ch === "}") { take(buf, stack); stack.pop(); buf = ""; } else buf += ch;
    }
  }
  for (const c of base) if (wide.has(c)) small.add(c);
  return small;
}

const SHOW_WIDE = /^(?:sm|md|lg|xl|2xl|min-\w+|min-\[[^\]]+\]|@\w+):!?(?:block|inline|flex|grid|contents|table|visible|not-sr-only)/;
const HIDE_SMALL = /^(?:max-(?:\w+|\[[^\]]+\])|@max-\w+):!?(?:hidden|invisible|sr-only)$/;
const hidesTokens = (t) => t.some((x) => HIDE_SMALL.test(x)) || (t.some((x) => /^!?(?:hidden|invisible|sr-only)$/.test(x)) && t.some((x) => SHOW_WIDE.test(x)));

/**
 * 이 코드에 폰 폭에서 숨기는 부분이 있나. 글자(따옴표·백틱) 안의 낱말을 파일 전체로 모아 본다 — 백틱 안 조건식이나 cn("hidden", "md:block")처럼
 * 숨김과 넓은 화면 표시가 나뉘어 있어도 잡는다. 놓치는 것보다 더 묻는 쪽.
 */
export function hidesOnPhone(text, hidden = new Set()) {
  if (hidden.has("*")) return true;
  const code = noComments(text).replace(/^\s*\/\/.*$/gm, "");
  // 백틱의 ${…}는 안쪽 따옴표 글자만 본다(${label} 같은 변수 이름을 클래스로 세지 않게)
  const inner = (x) => x.replace(/\$\{([^}]*)\}/g, (_, e) => ` ${[...e.matchAll(/"([^"]*)"|'([^']*)'/g)].map((q) => q[1] ?? q[2]).join(" ")} `);
  const t = [...code.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)].flatMap((m) => (m[1] ?? m[2] ?? inner(m[3] ?? "")).split(/\s+/)).filter(Boolean);
  if (hidesTokens(t) || t.some((x) => hidden.has(x))) return true;
  if ([...hidden].some((x) => x.startsWith("<") && new RegExp(`${esc(x)}[\\s/>]`).test(code))) return true;
  // css 모듈: import s from "./x.module.css" → s.side · s["side"]
  for (const m of code.matchAll(/import\s+(\w+)\s+from\s+["'][^"']+\.module\.(?:css|scss|sass|less)["']/g))
    if ([...code.matchAll(new RegExp(`\\b${m[1]}\\.([\\w-]+)`, "g"))].some((x) => hidden.has(x[1]))) return true;
  return false;
}

/** 받아 둔 저장소 폴더와 사진 이름들 → covers. 못 읽으면 빈 목록(= 묻는다). */
export function coversIn(dir, files, routes) {
  const read = (f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch { return null; } };
  let map = null;
  try { map = JSON.parse(read("docs/impact-map.json") ?? "{}").screensPhotoPages ?? null; } catch { /* 없음 */ }
  const hidden = phoneHiddenClasses(files.filter((f) => /\.(?:css|scss|sass|less)$/.test(f) && !/(?:^|\/)node_modules\//.test(f)).map(read));
  const has = new Set(files), hide1 = (f) => hidesOnPhone(read(f), hidden);
  // 클래스 이름만 모아 둔 .ts 모듈(컴포넌트가 아닌 것)을 가져다 쓰면 그 숨김도 이 파일의 것으로 본다(ai-teaching MyAiControl ← AiPill.ts)
  const hides = (f) => hide1(f) || importsOf(read(f)).some((x) => { const g = resolveImport(f, x, has); return !!g && /\.(?:ts|js|mjs)$/.test(g) && hide1(g); });
  return reachable(photoPages(routes, files, map), files, read).filter((f) => !CODE.test(f) || !hides(f));
}
