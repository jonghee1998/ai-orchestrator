// 화면(Next.js app 폴더의 page 파일)마다 화면 검사(scripts/screens/)가 그 주소를 여는지 본다. 안 여는 화면은 사진이 안 찍혀 바뀌어도 아무도 모른다.
const RUNNER = "scripts/screens/run.mjs";
const DIR = "scripts/screens/";
const PAGE_RE = /^(?:src\/)?app\/(?:(.*)\/)?page\.(?:tsx|jsx|ts|js|mdx)$/;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** page 파일 → 주소. (그룹)과 @칸은 빼고 [동적] 칸은 그대로 둔다. page가 아니면 null. */
export function routeOf(file) {
  const m = PAGE_RE.exec(file);
  if (!m) return null;
  return "/" + (m[1] ?? "").split("/").filter((s) => s && !(s.startsWith("(") && s.endsWith(")")) && !s.startsWith("@")).join("/");
}

/** 화면 검사 글자에 이 주소가 따옴표 바로 뒤에 있나('/start', `/news/${id}`, "/terms?x=1"). 동적 칸은 그 앞까지와 '/'로 본다. */
export function routeCovered(route, text) {
  const segs = route.split("/").filter(Boolean);
  const at = segs.findIndex((s) => s.startsWith("["));
  const fixed = at < 0 ? segs : segs.slice(0, at), dynamic = at >= 0;
  if (!fixed.length) return dynamic ? /["'`]\//.test(text) : /["'`]\/(?=["'`?#])/.test(text);
  return new RegExp(`["'\`]${escRe("/" + fixed.join("/"))}${dynamic ? "/" : "(?=[\"'`?#/])"}`).test(text);
}

/** 화면 검사가 없거나, `npm run screens`가 그것을 안 부르거나, 찍는 도구가 없거나, 안 여는 화면이 있으면 그 말. 없으면 null. */
export function screensProblem(files, read) {
  const routes = [...new Set(files.filter((f) => !f.startsWith(DIR)).map(routeOf).filter((r) => r !== null))];
  if (!files.includes(RUNNER)) return `화면 검사(${RUNNER})가 없어 화면 ${routes.length}개를 아무도 안 봄`;
  const pkg = JSON.parse(read("package.json") ?? "{}");
  if (!pkg.scripts?.screens?.includes(RUNNER)) return `package.json의 screens가 ${RUNNER}를 부르지 않음`;
  if (!["@playwright/test", "playwright"].some((n) => pkg.devDependencies?.[n] ?? pkg.dependencies?.[n])) return "package.json에 화면을 찍는 도구(@playwright/test)가 없음";
  const text = files.filter((f) => f.startsWith(DIR) && /\.(?:mjs|cjs|js|ts|tsx|json)$/.test(f)).map((f) => read(f) ?? "").join("\n");
  const miss = routes.filter((r) => !routeCovered(r, text)).sort();
  return miss.length ? `화면 검사가 열지 않는 화면 ${miss.length}개: ${miss.slice(0, 10).join(", ")}${miss.length > 10 ? " 등" : ""}` : null;
}
