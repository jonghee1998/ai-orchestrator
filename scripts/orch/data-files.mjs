// 2.151.0 '이 파일이 데이터 파일인가'의 한 규칙. 엔진 안 모든 판단(화면 시안 검사 mockup.mjs, 데이터 테스트 고르기
// tests-needed.mjs의 decide·lightCoversData, 설정 점검 check-projects U4, 최종 검사 기다림 main.mjs)이 이 함수 하나만 쓴다.
// 계기: 12-22 주간 점검 — 두 목록이 어긋났다. 시안 쪽(mockup DATA_PATH_RE)은 package.json·테스트를 '데이터'로 세고 api 폴더는 몰랐고,
// 테스트 고르기 쪽(tests-needed DATA_GLOBS)은 api 폴더를 데이터로 세고 .csv·supabase/·하위 db/는 몰랐다. 그래서 같은 파일을
// 한쪽은 데이터, 다른 쪽은 아니라고 했다(예: app/api/x/route.ts는 시안이 화면 파일이면 통과, data.csv는 테스트 고르기가 건너뜀).
//
// 규칙(데이터 파일 = 아래 넷 중 하나, 또는 저장소 docs/impact-map.json의 dataPaths·heavyTestPaths 글롭에 걸림):
//   1) 폴더 이름이 db·database·migration(s)·supabase·fixture(s)·api 인 폴더 안(어느 깊이든) — DB 접근·API 경로·DB 구조·시험용 데이터
//   2) 맨 위 또는 src/ 바로 아래 data·dataset(s) 폴더 안 — app/data/page.tsx 같은 '/data 주소 화면'은 데이터가 아님(퀀트 화면)
//   3) 확장자 .py .ipynb .sql .csv .tsv .parquet .feather .db .sqlite .sqlite3 .pkl .h5 — 데이터 파이프라인·데이터 자체
//   4) requirements*.txt(어느 깊이든) — 파이썬 데이터 코드의 의존성
// 엔진 규칙(1~4)은 대소문자를 가리지 않는다(Data/·X.SQL도 데이터). 저장소 글롭은 적은 그대로(대소문자 구분) 맞춘다.
// 경로는 '\'를 '/'로, 앞 './'를 지우고 본다. 빈 값·null·'./'만 있는 경로는 데이터 아님.
// 데이터와 화면 둘 다에 걸리면 데이터가 이긴다(부르는 쪽이 데이터를 먼저 본다).
//
// '데이터 파일이 아닌데 다른 이유로 막거나 전체를 돌리는 것'은 부르는 쪽이 따로, 다른 이름으로 가진다:
//   - 화면 시안(mockup.mjs isNotScreenFile): package.json·잠금·pyproject·.env·테스트 파일·scripts/(화면 목록 빼고)는
//     '화면 파일이 아님'으로 막는다(데이터라서가 아님).
//   - 테스트 고르기(tests-needed.mjs ALWAYS·RUNNER_CONFIG): 검사 설정·의존성·테스트 실행 설정이 바뀌면 전체(데이터라서가 아님).
// 재발 방지: data-files.test.mjs(규칙·이상한 경로·두 쪽이 같은 답·부르는 쪽이 자기 데이터 목록을 다시 만들면 실패).
// 가볍게 둔다(아무것도 import하지 않음) — core.mjs가 mockup.mjs를 불러 쓰고, 화면 테스트도 core.mjs를 불러 쓴다(허브 점검 U2).

/**
 * 아주 작은 glob(엔진 한 곳, 2.207.0): `**` = 아무 경로, 폴더 하나를 통째로 쓴 `**`(맨 앞이나 `/` 뒤, 바로 뒤가 `/`)는 폴더 0개 이상, `*` = 한 폴더 안. doc-sync·mockup·wording이 이것을 쓴다.
 * 전에는 세 벌이었고 셋 다 `src/` + `**` + `/x.ts`가 `src/ax.ts`까지 골랐다.
 */
export function globRe(g) {
  let s = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") { const whole = i === 0 || g[i - 1] === "/"; i++; if (whole && g[i + 1] === "/") { i++; s += "(?:.*/)?"; } else s += ".*"; }
    else if (c === "*") s += "[^/]*";
    else s += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${s}$`);
}

/** 경로를 비교하기 좋게: 문자열로, '\' → '/', 앞 './' 지움. 값이 없으면 "". */
export function normPath(p) {
  if (p === null || p === undefined) return "";
  return String(p).replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

/** 엔진이 어느 저장소에서나 데이터로 보는 규칙(위 1~4). label은 이유 문구에 쓴다. */
export const ENGINE_DATA_RULES = Object.freeze([
  { re: /(^|\/)(db|database|migrations?|supabase|fixtures?|api)(\/|$)/i, label: "엔진 기본: DB·API·마이그레이션·픽스처 폴더" },
  { re: /^(src\/)?(data|datasets?)(\/|$)/i, label: "엔진 기본: 맨 위·src/의 data 폴더" },
  { re: /\.(py|ipynb|sql|csv|tsv|parquet|feather|db|sqlite3?|pkl|h5)$/i, label: "엔진 기본: 파이썬·SQL·데이터 파일" },
  { re: /(^|\/)requirements[^/]*\.txt$/i, label: "엔진 기본: requirements 파일" },
]);

/** 글자 그대로 찾는 정규식 조각. */
export const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 설정의 glob 목록 칸 읽기(글자가 아닌 것은 버림). */
export const globsOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []);

/** 저장소가 데이터로 적은 글롭: impact-map dataPaths + heavyTestPaths(데이터 테스트 자체도 데이터 — 바꾸면 그 테스트를 돌려야 함). */
export const projectDataGlobs = (impact = {}) => [...globsOf(impact?.dataPaths), ...globsOf(impact?.heavyTestPaths)];

/**
 * 경로(파일, 또는 'src/ui/'·'src/ui' 같은 폴더)가 글롭 하나에 걸리면 그 글롭, 아니면 null.
 * 폴더로 보이는 경로(끝이 '/'이거나 마지막 이름에 '.'이 없음)는 그 안의 파일(x.tsx)로도 맞춰 본다 — 계획 paths에 폴더를 적을 수 있어서.
 */
export function pathHit(p, globs) {
  const s = normPath(p);
  if (!s) return null;
  const last = s.replace(/\/$/, "").split("/").pop() ?? "";
  const probes = s.endsWith("/") ? [s, `${s}x.tsx`] : last.includes(".") ? [s] : [s, `${s}/x.tsx`];
  for (const g of globsOf(globs)) {
    const r = globRe(g);
    if (probes.some((x) => r.test(x))) return g;
  }
  return null;
}

/**
 * 이 경로가 데이터 파일이면 그 이유(엔진 규칙 이름 또는 저장소 글롭), 아니면 null.
 * @param {string} p 저장소 기준 경로
 * @param {{dataPaths?: string[], heavyTestPaths?: string[]}} impact docs/impact-map.json(그 두 키만 봄)
 * @returns {string|null}
 */
export function dataFileReason(p, impact = {}) {
  const s = normPath(p);
  if (!s) return null;
  for (const r of ENGINE_DATA_RULES) if (r.re.test(s)) return r.label;
  return pathHit(s, projectDataGlobs(impact));
}

/** 이 경로가 데이터 파일인가(dataFileReason의 예·아니오). */
export const isDataFile = (p, impact = {}) => dataFileReason(p, impact) !== null;
