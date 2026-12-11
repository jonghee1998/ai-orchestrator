// 새 화면은 화면 테스트에 (엔진 2.46.0). 결정적, AI 호출 없음. doc-sync.mjs(CI)와 check-projects.mjs(U3)가 쓴다.
// 사용자 요청(2026-12-11): "기능이 화면에 실제로 포함되었는가"를 자동으로 확인.
// 화면 테스트(scripts/screens/run.mjs)가 있는 저장소에서, 새로 생긴 화면 경로(Next.js app 라우터의 page 파일)는
// 화면 테스트 코드(scripts/screens/ 아래)에 그 경로가 글자로 있어야 한다 = 테스트가 그 화면을 연다.
//   - 이번 변경에서 새로 생긴 화면이 빠졌으면 main 대상은 실패, 스텝 PR은 경고(doc-sync와 같음).
//   - 원래부터 빠진 화면은 안내만(ℹ️). check-projects U3가 WARN.
//   - 화면 테스트로 열 수 없는 화면(로그인한 관리자만 등)은 impact-map `screensSkipRoutes`(PM이 관리)에 경로,
//     또는 그 page 파일을 만든 커밋에 `Screens-Impact: none - <이유>`(검수가 이유를 봄).
// 화면 테스트가 없는 저장소는 이 검사를 하지 않는다(check-projects U3가 "화면 테스트 없음"으로 알림).

export const SCREENS_WAIVER_RE = /^Screens-Impact:\s*none\s*-\s*\S/im;
export const SCREENS_RUNNER = "scripts/screens/run.mjs";
export const SCREENS_DIR = "scripts/screens/";
const PAGE_RE = /^(?:src\/)?app\/(?:(.*)\/)?page\.(?:tsx|jsx|ts|js|mdx)$/;

/** page 파일 경로 → 화면 경로. (그룹) 폴더는 빼고 [동적] 칸은 그대로 둔다. page가 아니면 null. */
export function routeOf(file) {
  const m = PAGE_RE.exec(file);
  if (!m) return null;
  const segs = (m[1] ?? "").split("/").filter((s) => s && !(s.startsWith("(") && s.endsWith(")")) && !s.startsWith("@"));
  return "/" + segs.join("/");
}

/** 파일 목록 → Map(화면 경로 → page 파일). 화면 테스트 폴더 안의 가짜 앱(fixture)은 뺀다. */
export function routesOf(files) {
  const out = new Map();
  for (const f of files ?? []) {
    if (f.startsWith(SCREENS_DIR)) continue;
    const r = routeOf(f);
    if (r !== null && !out.has(r)) out.set(r, f);
  }
  return out;
}

/**
 * CI `screens` 잡은 `npm run screens`를 부른다. 화면 테스트 파일이 있어도 package.json에 그 스크립트가 없으면
 * 잡이 "Missing script"로 실패한다(퀀트 #468 첫 CI, 2026-12-12). 문제가 있으면 이유 글자, 없으면 null.
 */
export function screensScriptProblem(pkgText) {
  let pkg;
  try { pkg = JSON.parse(pkgText ?? ""); } catch { return "package.json을 읽지 못함"; }
  const s = pkg?.scripts?.screens;
  if (typeof s !== "string" || !s.trim()) return "package.json에 `screens` 스크립트 없음 — CI `screens` 잡(`npm run screens`)이 실패함";
  if (!s.includes(SCREENS_RUNNER)) return `package.json \`screens\` 스크립트가 ${SCREENS_RUNNER}를 부르지 않음`;
  return null;
}

/** 화면 테스트 코드 글자 전체. read(파일) → 글자(못 읽으면 ""). */
export function screensTextOf(files, read) {
  return (files ?? []).filter((f) => f.startsWith(SCREENS_DIR) && /\.(?:mjs|cjs|js|ts|tsx|json)$/.test(f))
    .map((f) => { try { return read(f) ?? ""; } catch { return ""; } }).join("\n");
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 화면 테스트 코드가 이 경로를 여나. 따옴표·백틱 바로 뒤에 경로가 오는 글자로 본다
 * ('/start', "/learn/", `/news/${id}`, base + '/terms?x=1'). 동적 칸이 있으면 그 앞 고정 부분 + '/'.
 */
export function routeCovered(route, text) {
  const segs = route.split("/").filter(Boolean);
  const fixed = [];
  for (const s of segs) { if (s.startsWith("[")) break; fixed.push(s); }
  const dynamic = fixed.length < segs.length;
  if (!fixed.length) return dynamic ? /["'`]\//.test(text) : /["'`]\/(?=["'`?#])/.test(text);
  const p = esc("/" + fixed.join("/"));
  return new RegExp(dynamic ? `["'\`]${p}/` : `["'\`]${p}(?=["'\`?#/])`).test(text);
}

/** screensSkipRoutes: 정확한 경로 또는 "/admin/**"(그 아래 모두). */
export function skipped(route, skipRoutes) {
  return (skipRoutes ?? []).some((s) => typeof s === "string" && (s === route || (s.endsWith("/**") && (route === s.slice(0, -3) || route.startsWith(s.slice(0, -2))))));
}

/**
 * @param headFiles  지금 파일 목록
 * @param baseFiles  비교 기준 파일 목록(같으면 새 화면 없음)
 * @param screensText scripts/screens/ 코드 전체 글자
 * @param waived     Screens-Impact: none 커밋이 만든 파일 Set
 * @returns {{ active, added: string[], missingNew: string[], missingOld: string[], total }}
 */
export function screenRoutesCheck({ headFiles, baseFiles, screensText = "", skipRoutes = [], waived = new Set() }) {
  const active = (headFiles ?? []).includes(SCREENS_RUNNER);
  const head = routesOf(headFiles), base = routesOf(baseFiles);
  const added = [...head.keys()].filter((r) => !base.has(r));
  if (!active) return { active, added, missingNew: [], missingOld: [], total: head.size };
  const missing = [...head.entries()].filter(([r]) => !skipped(r, skipRoutes) && !routeCovered(r, screensText));
  const missingNew = missing.filter(([r, f]) => added.includes(r) && !waived.has(f)).map(([r]) => r).sort();
  const missingOld = missing.filter(([r]) => !added.includes(r)).map(([r]) => r).sort();
  return { active, added, missingNew, missingOld, total: head.size };
}
