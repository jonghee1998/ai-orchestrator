// 운영 배포 확인 (상황판 2.104.5). 계기 12-18: 새 화면(2.104.0)을 합쳤는데 '10개마다 배포' 규칙 때문에
// 실제 주소에는 옛 화면이 남았고, 화면 테스트는 CI 안에서 새로 빌드한 화면만 봐서 아무도 몰랐다.
//   screen-changed  — 마지막 배포(태그 prod-deployed) 뒤 화면 파일이 바뀌었으면 'true' 출력 (deploy.yml이 바로 배포)
//   wait            — 배포 요청 뒤 실제 주소의 빌드 커밋(<meta name="orch-build">)이 EXPECT 이후가 될 때까지 기다림
//   drift           — 실제 주소 빌드 커밋과 main 사이에 화면 변경이 30분 넘게 남아 있으면 알림 (health.yml)
// 실패·어긋남은 허브의 [deploy] Issue(라벨 orch:deploy) 하나에 적고, 맞으면 그 Issue를 닫는다.
import { execFileSync } from "node:child_process";

/** 화면(상황판 앱) 빌드에 들어가는 파일. 엔진(scripts/·.github/)·문서만 바뀐 건 10개마다 배포 그대로. 한 곳에서만 정한다.
 *  docs/projects.json은 src/lib/orch/registry.ts가 빌드 때 묶어 상황판 프로젝트 목록을 만드므로 화면 파일이다
 *  (src/ 밖에서 빌드에 들어가는 파일이 새로 생기면 여기와 deploy-workflow.test의 '빌드 입력 전수' 검사가 같이 잡는다). */
export const SCREEN_PATH_RE = /^(src\/|public\/|docs\/projects\.json$|next\.config\.mjs$|tailwind\.config\.ts$|postcss\.config\.mjs$|package(-lock)?\.json$|tsconfig\.json$)/;
/** GitHub compare API가 돌려주는 바뀐 파일 수 상한. 이만큼 왔으면 목록이 잘렸을 수 있다. */
export const COMPARE_FILES_CAP = 300;
export const DEPLOY_LABEL = "orch:deploy";
export const DRIFT_GRACE_MIN = 30;
/** 커밋 하나의 파일 목록을 따라갈 최대 페이지 수('Get a commit' API는 페이지당 300개). */
export const COMMIT_FILE_PAGES_CAP = 10;
/** 'Get a commit' API가 커밋당 돌려주는 파일 수 상한. 여기 닿으면 next가 없어도 잘렸을 수 있다. */
export const COMMIT_FILES_API_CAP = 3000;
/** drift의 커밋별 조회 전체 시간 예산(8분). health.yml 잡 제한 15분 안에 report 호출 시간을 남긴다. */
export const DRIFT_BUDGET_MS = 480000;
/** GitHub 페이지 요청 하나의 제한 시간. */
export const REQUEST_TIMEOUT_MS = 20000;
const API_ORIGIN = "https://api.github.com";
/** 운영 주소를 못 찾았을 때 wait·drift가 찍고 [deploy] Issue에 적는 안내. */
export const NO_PROD_URL_MSG = "운영 주소를 모름(ORCH_PROD_URL 변수·저장소 Website 둘 다 비어 있음) — 실제 주소 확인을 못 했어요. Actions Variables의 ORCH_PROD_URL 또는 저장소 About → Website에 운영 주소를 넣어 주세요";

export const screenFiles = (files) => files.filter((f) => SCREEN_PATH_RE.test(f));

/** screen-changed 판정. tag: 'present'|'missing'|'unknown', files: 바뀐 파일 목록(null이면 diff 실패).
 *  태그가 없거나 비교를 못 했으면 화면 변경 있음('true')으로 본다 — '변경 없음'으로 뭉개지 않는다. */
export function screenChangedResult({ tag, files }) {
  if (tag !== "present" || !Array.isArray(files)) return "true";
  return screenFiles(files).length ? "true" : "false";
}

/** 실제 주소 HTML에서 빌드 커밋을 읽는다. 없으면 null (이 표시가 생기기 전 빌드). */
export function buildFromHtml(html) {
  const m = /<meta[^>]*name="orch-build"[^>]*content="([0-9a-f]{7,40})"/i.exec(html) ?? /<meta[^>]*content="([0-9a-f]{7,40})"[^>]*name="orch-build"/i.exec(html);
  return m ? m[1] : null;
}

/** 화면 파일을 바꾼 커밋만 고른다(엔진·문서만 바꾼 커밋의 오래된 시각으로 유예 30분을 재지 않게). */
export const screenCommits = (commits) => commits.filter((c) => screenFiles(c.files ?? []).length > 0);

/** 커밋 시각이 now보다 이만큼(5분)까지 앞서면 시계 오차로 보고 now로 친다. 더 앞서면 믿을 수 없는 시각. */
export const DRIFT_FUTURE_SKEW_MS = 300000;
const COMMIT_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/;
const daysInMonth = (y, m) => (m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);

/** 커밋 시각(밀리초). 시간대 있는 ISO 8601 문자열이고 실제 있는 날짜일 때만 읽는다. 그 밖(문자열 아님·형식 다름·없는 날짜)과
 *  now+5분 넘는 미래는 NaN(= 날짜 모름 → 경고 쪽). 5분 이내 미래는 now. now가 유한한 숫자가 아니면 NaN. */
export function commitTime(value, now) {
  if (typeof now !== "number" || !Number.isFinite(now)) return NaN;
  if (typeof value !== "string") return NaN;
  const m = COMMIT_TIME_RE.exec(value);
  if (!m) return NaN;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo) || h > 23 || mi > 59 || s > 59) return NaN;
  if (m[8] !== "Z" && (Number(m[9]) > 23 || Number(m[10]) > 59)) return NaN;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return NaN;
  if (t > now + DRIFT_FUTURE_SKEW_MS) return NaN;
  return t > now ? now : t;
}

/** 화면 변경이 남은 커밋 중 가장 오래된 것이 몇 분 지났는지. 남은 게 없으면 null. */
export function driftMinutes(commits, now = Date.now()) {
  const times = commits.map((c) => commitTime(c.date, now)).filter(Number.isFinite);
  return times.length ? Math.floor((now - Math.min(...times)) / 60000) : null;
}

// 화면 변경이 얼마나 밀렸는지 판정. inspected = 파일까지 본 커밋(최근 것부터 최대 100개),
// listed = 비교 결과에 나온 커밋 전체(날짜만), total = 밀린 커밋 총수,
// filesCapped = 비교 결과의 파일 목록이 상한(300개)에 닿아 잘렸을 수 있음.
// '확인 못 한 커밋' U = (a) 파일 목록을 끝까지 못 본 커밋(complete === false)
//   + (b) 파일을 안 본 커밋(listed 중 inspected보다 앞쪽) + (c) 목록 밖 커밋(total이 listed·inspected보다 많음,
//   날짜는 모르지만 listed·inspected 전부보다 오래됐다).
// 확인된 화면 커밋 S가 있으면 그중 가장 오래된 것의 나이를 쓰고, S보다 엄격히 오래되거나 날짜 모르는 U가 있으면 '최소 N분째'.
// S가 없으면 화면 변경은 U 안에 있으므로 증명되는 최소값만 쓴다: (a)(b) 중 가장 최근 날짜의 나이,
// (c)만 남으면 본 날짜 중 가장 오래된 것의 나이. 하한을 증명 못 하면(날짜 모르는 (a)(b)) "모름"으로 경고한다.
// U 중 30분 넘은 것(또는 날짜 모름)이 있으면 S가 최근이어도 경고한다 — 절대 "다 배포됨"으로 닫지 않는다.
// complete가 없는 항목은 다 본 것으로 친다.
export function driftAge({ changedCount, inspected, listed = [], total, filesCapped = false, now = Date.now() }) {
  // 조회 실패(시간 초과·요청 실패·목록 없는 응답·예산 소진) 커밋이 하나라도 있으면 날짜·유예와 관계없이 '모름'으로 경고한다.
  if (inspected.some((c) => c.failed === true)) return { mins: null, stale: true, unknown: true, truncated: true };
  // 총개수가 정수가 아니거나 음수면(또는 양수인데 목록이 전부 비어 있으면) 믿을 수 없다 → '모름'.
  if (total !== undefined && (!Number.isInteger(total) || total < 0)) return { mins: null, stale: true, unknown: true, truncated: true };
  if (total > 0 && !listed.length && !inspected.length) return { mins: null, stale: true, unknown: true, truncated: true };
  const fromCommits = screenCommits(inspected);
  const incomplete = inspected.filter((c) => c.complete === false);
  if (!changedCount && !fromCommits.length) {
    const truncated = (total ?? listed.length) > inspected.length;
    // 끝까지 못 본 커밋에 화면 파일이 있을 수 있다 → 모름.
    if (incomplete.length) return { mins: null, stale: true, unknown: true, truncated: true };
    // 파일 목록도 잘렸고 커밋도 다 못 봤으면 화면 변경이 없다고 말할 수 없다.
    if (filesCapped && truncated) return { mins: null, stale: true, unknown: true, truncated: true };
    return { mins: null, stale: false, unknown: false, truncated: false };
  }
  // (a)(b): 날짜(읽히지 않으면 NaN)만 모은다.
  const unseen = listed.slice(0, Math.max(0, listed.length - inspected.length));
  const uTimes = [...incomplete, ...unseen].map((c) => commitTime(c.date, now));
  const uKnown = uTimes.filter(Number.isFinite);
  const uUndated = uKnown.length < uTimes.length;
  // (c): 목록 밖 커밋(날짜 모름, 가장 오래됨).
  const beyond = (total ?? listed.length) > Math.max(listed.length, inspected.length);
  const ageOf = (t) => Math.floor((now - t) / 60000);
  // 경고 판정은 분으로 내리기 전 실제 경과 시간(ms)으로 한다. 표시용 분(mins)은 내림 그대로.
  const overGrace = (t) => now - t > DRIFT_GRACE_MIN * 60000;
  const uOld = uUndated || uKnown.some(overGrace);

  let mins;
  let stale;
  let truncated;
  if (fromCommits.length) {
    mins = driftMinutes(fromCommits, now);
    const screenTimes = fromCommits.map((c) => commitTime(c.date, now)).filter(Number.isFinite);
    const oldestScreen = screenTimes.length ? Math.min(...screenTimes) : -Infinity;
    // 같은 커밋이 S와 (a)에 동시에 있을 수 있으므로 엄격히 '더 이름'만 잘림으로 본다.
    // 날짜를 못 읽은 화면 커밋은 30분을 넘었을 수 있다 → 날짜 있는 커밋이 있을 때 '최소 N분째'로 경고.
    // (모두 못 읽으면 mins null → unknown 경고로 아래에서 처리, truncated는 기존 값 유지)
    const screenUndated = screenTimes.length > 0 && screenTimes.length < fromCommits.length;
    truncated = uUndated || uKnown.some((t) => t < oldestScreen) || beyond || screenUndated;
    stale = (screenTimes.length > 0 && overGrace(oldestScreen)) || uOld || beyond || screenUndated;
  } else if (uUndated) {
    // 날짜 모르는 확인 못 한 커밋이 더 최근일 수 있어 하한을 증명할 수 없다.
    return { mins: null, stale: true, unknown: true, truncated: true };
  } else if (uKnown.length) {
    mins = ageOf(Math.max(...uKnown));
    truncated = true;
    stale = overGrace(Math.max(...uKnown)) || uOld || beyond;
  } else if (beyond) {
    const seen = [...listed, ...inspected].map((c) => commitTime(c.date, now)).filter(Number.isFinite);
    mins = seen.length ? ageOf(Math.min(...seen)) : null;
    truncated = true;
    stale = true;
  } else {
    mins = null;
    truncated = (total ?? listed.length) > inspected.length;
    stale = true;
  }
  const unknown = mins === null;
  // 파일 응답이 깨진 커밋이 있으면 최근이어도 유예하지 않고 경고한다.
  const bad = inspected.some((c) => c.malformed === true);
  return { mins, stale: unknown || stale || bad, unknown, truncated: truncated || bad };
}

/** GitHub 파일 항목에서 경로를 모두 뽑는다: 새 경로(filename)와 이름 바꾼 옛 경로(previous_filename). */
export function changedPaths(files) {
  const out = [];
  for (const f of files ?? []) {
    if (f?.filename) out.push(f.filename);
    if (f?.previous_filename) out.push(f.previous_filename);
  }
  return out;
}

/** GitHub 파일 항목 목록의 모양 검사. 하나라도 깨졌으면 false(모름으로 처리). */
export function fileEntriesOk(list) {
  if (!Array.isArray(list)) return false;
  const str = (v) => typeof v === "string" && v !== "";
  return list.every((f) => {
    if (f === null || typeof f !== "object" || Array.isArray(f)) return false;
    if (!str(f.filename)) return false;
    if (f.previous_filename !== undefined && !str(f.previous_filename)) return false;
    if (f.status === "renamed" && !str(f.previous_filename)) return false;
    return true;
  });
}

const GIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * compare 응답의 모양 검사. 하나라도 틀리면 false(모름 → 경고, Issue 안 닫음).
 * files 항목·commits 항목(sha 형식·중복)·total_commits(정수, 목록 길이 이상)·서로의 모순까지 본다.
 */
export function compareShapeOk(cmp) {
  if (!cmp || typeof cmp !== "object" || Array.isArray(cmp)) return false;
  if (!Array.isArray(cmp.files) || !fileEntriesOk(cmp.files)) return false;
  if (!Array.isArray(cmp.commits)) return false;
  const seen = new Set();
  for (const c of cmp.commits) {
    if (c === null || typeof c !== "object" || Array.isArray(c)) return false;
    if (typeof c.sha !== "string" || !GIT_SHA_RE.test(c.sha)) return false;
    const key = c.sha.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
  }
  if (!Number.isInteger(cmp.total_commits) || cmp.total_commits < cmp.commits.length) return false;
  if (cmp.commits.length === 0 && cmp.total_commits !== 0) return false;
  if (cmp.files.length > 0 && cmp.commits.length === 0) return false;
  return true;
}

/** `git diff --name-only -z` 출력(NUL 구분)을 경로 배열로. */
export function parseNameOnlyZ(out) {
  return out ? out.split("\0").filter(Boolean) : [];
}

const gitOpts = (opts, ...a) => execFileSync("git", a, { encoding: "utf8", ...opts }).trim();

/** Link 헤더에서 rel="next" 주소를 뽑는다. 없으면 null, 깨졌으면 던진다.
 *  쉼표로 나눈 모든 조각을 끝까지 검사한다: 조각마다 `<URL>; …` 꼴이고 rel 매개변수가 정확히 하나 있어야 하며,
 *  모든 매개변수 값은 따옴표 없는 토큰이거나 안에 따옴표·역슬래시가 없는 `"…"` 하나여야 한다
 *  (`rel="next"junk"`·`rel="next" "last"`처럼 따옴표가 섞이면 던진다). rel 값의 각 관계 이름에도 따옴표가 없어야 한다.
 *  모든 조각의 URL이 비지 않아야 하고(rel 종류와 상관없이), 관계 이름(소문자 기준)은 한 조각 안에서도
 *  헤더 전체에서도 한 번씩만 나와야 한다(next뿐 아니라 first·prev·last 등도 같다). 오류 메시지에 헤더 원문은 넣지 않는다. */
const LINK_PARAM_RE = /^\s*([A-Za-z0-9!#$%&*+.^_`|~-]+)\s*(?:=\s*("[^"\\]*"|[A-Za-z0-9!#$%&*+.^_`|~-]*)\s*)?$/s;
export function nextLink(header) {
  if (header === null || header === undefined || header === "") return null;
  const broken = () => new Error("깨진 Link 헤더");
  let next = null;
  const seenNames = new Set();
  for (const part of String(header).split(",")) {
    const m = /^\s*<([^<>]*)>\s*;(.*)$/s.exec(part);
    if (!m) throw broken();
    let relValue = null;
    let rels = 0;
    for (const param of m[2].split(";")) {
      if (param.trim() === "") continue;
      const p = LINK_PARAM_RE.exec(param);
      if (!p) throw broken();
      if (p[1].toLowerCase() !== "rel") continue;
      rels++;
      const raw = p[2] ?? "";
      relValue = (raw.startsWith('"') ? raw.slice(1, -1) : raw).trim();
    }
    if (rels !== 1 || !relValue) throw broken();
    if (relValue.split(/\s+/).some((t) => /["'\\]/.test(t))) throw broken();
    const url = m[1].trim();
    if (!url) throw broken();
    const names = relValue.toLowerCase().split(/\s+/);
    if (new Set(names).size !== names.length) throw broken();
    for (const n of names) {
      if (seenNames.has(n)) throw broken();
      seenNames.add(n);
    }
    if (names.includes("next")) next = url;
  }
  return next;
}

/** 인증 토큰을 실어 보내도 되는 주소인지: https://api.github.com 이고 사용자정보가 없을 때만. */
export function isGithubApiUrl(u) {
  let url;
  try { url = new URL(u); } catch { return false; }
  return url.protocol === "https:" && url.origin === API_ORIGIN && url.username === "" && url.password === "";
}

/** GitHub API 요청 공통부(헤더·오류 처리). label은 오류 메시지에 쓴다. */
async function ghRequest(url, label, init = {}, { fetchImpl = fetch, token = process.env.GITHUB_TOKEN } = {}) {
  const res = await fetchImpl(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} ${label}`);
  return res;
}

/** 요청 제한 시간이 양의 유한수인지. 아니면 요청하지 않고 던진다(0·NaN·Infinity로 제한 없는 요청이 나가지 않게). */
function checkTimeout(timeoutMs) {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || !(timeoutMs > 0)) throw new Error(`잘못된 요청 제한 시간: ${String(timeoutMs)}`);
}

/** GitHub API 요청(경로). init.signal이 없으면 timeoutMs(기본 20초) 제한을 붙인다 — compare·report·저장소 정보 모두. */
export async function gh(path, init = {}, { fetchImpl = fetch, token = process.env.GITHUB_TOKEN, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  let signal = init.signal;
  if (!signal) { checkTimeout(timeoutMs); signal = AbortSignal.timeout(timeoutMs); }
  const res = await ghRequest(`${API_ORIGIN}${path}`, path, { ...init, signal }, { fetchImpl, token });
  return res.status === 204 ? null : res.json();
}

/** 한 페이지를 읽고 Link 헤더의 다음 페이지 주소를 같이 돌려준다. 절대 주소는 api.github.com 것만 따른다.
 *  Link 헤더가 깨졌으면 nextLink 예외를 그대로 던진다(collectCommitFiles가 조회 실패로 바꾼다).
 *  timeoutMs(기본 20초) 안에 끝나지 않으면 중단하고, 양의 유한수가 아니면 요청하지 않고 던진다. */
export async function ghPage(pathOrUrl, { fetchImpl = fetch, token = process.env.GITHUB_TOKEN, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  let url;
  if (typeof pathOrUrl === "string" && pathOrUrl.startsWith("/")) url = `${API_ORIGIN}${pathOrUrl}`;
  else if (isGithubApiUrl(pathOrUrl)) url = pathOrUrl;
  else throw new Error(`허용 안 된 GitHub 주소: ${String(pathOrUrl).slice(0, 200)}`);
  checkTimeout(timeoutMs);
  const res = await ghRequest(url, pathOrUrl, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" }, { fetchImpl, token });
  return { json: res.status === 204 ? null : await res.json(), next: nextLink(res.headers.get("link")) };
}

/** 커밋 하나의 바뀐 파일을 다음 페이지까지 모은다. 끝까지 확실히 봤을 때만 complete:true. 예외는 밖으로 던지지 않는다.
 *  fetchPage(next, timeoutMs): 요청 제한 시간은 남은 시간과 REQUEST_TIMEOUT_MS 중 작은 값.
 *  조회 실패(마감 지남·NaN 마감·예외·시간 초과·목록 없는 응답·응답 뒤 마감·깨진 다음 페이지 정보)는 failed:true — driftAge가 유예 없이 '모름'으로 경고한다.
 *  페이지 상한·3000개 상한·같은 next 되풀이는 구조 한계라 failed를 붙이지 않는다. */
export async function collectCommitFiles(fetchPage, { maxPages = COMMIT_FILE_PAGES_CAP, deadline = Infinity, now = Date.now } = {}) {
  const files = [];
  const seen = new Set();
  let items = 0;
  let calls = 0;
  let next = null;
  for (;;) {
    if (calls >= maxPages) return { files, complete: false };
    const remaining = deadline - now();
    if (!(remaining > 0)) return { files, complete: false, failed: true }; // NaN 마감도 마감으로 본다
    let page;
    calls++;
    try { page = await fetchPage(next, Math.min(REQUEST_TIMEOUT_MS, remaining)); } catch { return { files, complete: false, failed: true }; }
    // 목록이 빠진 응답(없음·null·객체·문자열)을 빈 목록으로 뭉개 '끝까지 봄'으로 치지 않는다.
    if (!Array.isArray(page?.files)) return { files, complete: false, failed: true };
    if (!fileEntriesOk(page.files)) return { files, complete: false, malformed: true };
    const list = page.files;
    items += list.length;
    files.push(...changedPaths(list));
    // 응답이 마감 뒤에 왔으면 next가 없어도 '끝까지 봄'으로 치지 않고 더 요청하지 않는다.
    if (!(deadline - now() > 0)) return { files, complete: false, failed: true };
    const nx = page.next;
    if (nx === null || nx === undefined) return { files, complete: items < COMMIT_FILES_API_CAP };
    // 빈·공백 문자열이나 문자열 아닌 값(0·false·객체 등)은 '다음 페이지 없음'이 아니라 깨진 다음 페이지 정보.
    if (typeof nx !== "string" || nx.trim().length < 1) return { files, complete: false, failed: true };
    if (seen.has(nx)) return { files, complete: false };
    seen.add(nx);
    next = nx;
  }
}

/** wait: 실제 주소 빌드가 EXPECT 이후가 될 때까지 deadline 안에서만 다시 확인한다.
 *  요청 제한 시간·대기 시간은 남은 시간을 넘지 않고, 응답이나 판정이 마감 뒤에 끝나면 맞더라도 성공으로 치지 않는다.
 *  fetchBuild(timeoutMs) → 빌드 커밋 또는 null, matches(seen) → boolean. 예외는 밖으로 던지지 않는다. */
export async function waitForLive({ fetchBuild, matches, deadline, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 20000, requestTimeoutMs = REQUEST_TIMEOUT_MS }) {
  let seen = null;
  for (;;) {
    const remaining = deadline - now();
    if (!(remaining > 0)) return { ok: false, seen }; // NaN(잘못된 WAIT_MIN)도 마감으로 본다
    let got = null;
    try { got = await fetchBuild(Math.min(requestTimeoutMs, remaining)); } catch { got = null; }
    seen = got || null; // 매 요청 결과로 갱신한다: 마지막 요청이 null·예외면 이전 빌드를 남기지 않는다
    if (now() >= deadline) return { ok: false, seen };
    if (got) {
      let ok = false;
      try { ok = Boolean(await matches(got)); } catch { ok = false; }
      if (now() >= deadline) return { ok: false, seen };
      if (ok) return { ok: true, seen };
    }
    const wait = Math.min(pollMs, deadline - now());
    if (!(wait > 0)) return { ok: false, seen };
    await sleep(wait);
  }
}

/** seen 빌드가 expect를 포함하는지. 접두사가 같으면 git 없이 true, 아니면 origin에서 seen을 받아 merge-base로 본다.
 *  git 호출마다 직전에 남은 시간을 다시 재서, 마감이 지났으면 그 호출부터 하지 않고 false. 예외는 던지지 않는다. */
export async function buildMatches({ expect, seen, deadline, now = () => Date.now(), run = (args, timeoutMs) => gitOpts({ stdio: "pipe", timeout: timeoutMs }, ...args) }) {
  if (expect.startsWith(seen) || seen.startsWith(expect)) return true;
  const budget = () => { const left = deadline - now(); return !(left > 0) ? 0 : Math.max(1, Math.min(60000, left)); };
  let t = budget();
  if (!t) return false;
  try { await run(["fetch", "-q", "origin", seen], t); } catch {}
  t = budget();
  if (!t) return false;
  try { await run(["merge-base", "--is-ancestor", expect, seen], t); return true; } catch { return false; }
}

async function prodUrl(repo) {
  if (process.env.ORCH_PROD_URL) return process.env.ORCH_PROD_URL;
  const r = await gh(`/repos/${repo}`);
  return r.homepage || null;
}

/** 실제 주소의 빌드 커밋. 요청과 본문 읽기 모두 timeoutMs 안에 끝나야 하고, 실패·중단은 null. */
async function liveBuild(url, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/?orch-verify=${Date.now()}`, { headers: { "cache-control": "no-cache" }, signal });
    if (!res.ok) return null;
    // 본문 읽기가 signal을 무시하는 경우에도 중단 시점에 reject되게 같은 signal과 경주시킨다.
    const aborted = new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    aborted.catch(() => {});
    return buildFromHtml(await Promise.race([res.text(), aborted]));
  } catch { return null; }
}

async function report(repo, ok, text) {
  const open = await gh(`/repos/${repo}/issues?labels=${encodeURIComponent(DEPLOY_LABEL)}&state=open&per_page=1`);
  const issue = open[0];
  if (ok) {
    if (issue) {
      await gh(`/repos/${repo}/issues/${issue.number}/comments`, { method: "POST", body: JSON.stringify({ body: `해결: ${text}` }) });
      await gh(`/repos/${repo}/issues/${issue.number}`, { method: "PATCH", body: JSON.stringify({ state: "closed" }) });
    }
    return;
  }
  if (issue) await gh(`/repos/${repo}/issues/${issue.number}/comments`, { method: "POST", body: JSON.stringify({ body: text }) });
  else await gh(`/repos/${repo}/issues`, { method: "POST", body: JSON.stringify({ title: "[deploy] 상황판 실제 주소가 최신 화면이 아님", body: text, labels: [DEPLOY_LABEL] }) });
}

async function main() {
  const mode = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  if (mode === "screen-changed") {
    // 태그 없음(첫 배포)·확인 실패·비교 실패를 '변경 없음'으로 뭉개지 않는다. 오류 원문은 출력하지 않는다.
    let tag = "present";
    try { gitOpts({ stdio: "pipe" }, "rev-parse", "-q", "--verify", "refs/tags/prod-deployed"); } catch (e) { tag = e?.status === 1 ? "missing" : "unknown"; }
    let files = null;
    if (tag === "present") {
      try { files = parseNameOnlyZ(gitOpts({ stdio: "pipe", maxBuffer: 256 * 1024 * 1024 }, "diff", "--name-only", "-z", "--no-renames", "prod-deployed", "HEAD")); } catch { files = null; }
    }
    if (tag === "unknown" || (tag === "present" && files === null)) process.stderr.write("::warning::화면 변경을 확인하지 못해 배포합니다(마지막 배포와 비교 실패)\n");
    process.stdout.write(screenChangedResult({ tag, files }));
    return;
  }
  let url;
  if (mode === "drift") {
    // 저장소 조회가 실패·시간 초과여도 예외로 끝내지 않는다 — 화면 변경을 확인 못 한 '모름'이라 경고하고 Issue는 닫지 않는다. 오류 원문은 출력하지 않는다.
    try { url = await prodUrl(repo); } catch {
      await report(repo, false, "운영 주소를 저장소 설정(Website)에서 읽지 못해(오류 또는 20초 초과) 화면 변경을 확인 못 함 — 다음 건강검진에서 다시 확인");
      console.log("::warning::운영 주소 조회 실패로 화면 변경을 확인 못 함");
      return;
    }
  } else url = await prodUrl(repo);
  if (!url && (mode === "wait" || mode === "drift")) {
    // 주소를 모르면 실제 화면을 확인 못 한 것이다 — 성공으로 끝내지 않고 [deploy] Issue에 적는다.
    // 다른 모드는 report 없이 아래 마지막 throw(알 수 없는 모드)로 간다.
    const line = NO_PROD_URL_MSG;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) execFileSync("bash", ["-c", `echo "$0" >> "$GITHUB_STEP_SUMMARY"`, line]);
    await report(repo, false, line);
    process.exit(1);
  }
  if (mode === "wait") {
    const expect = process.env.EXPECT;
    const deadline = Date.now() + Number(process.env.WAIT_MIN ?? 12) * 60000;
    // 요청·본문 읽기·대기·git 호출 모두 마감 안에서만. 마감 뒤에 다시 판정하지 않는다.
    const { ok, seen } = await waitForLive({ fetchBuild: (t) => liveBuild(url, t), matches: (seen) => buildMatches({ expect, seen, deadline }), deadline });
    const line = ok ? `실제 주소 ${url} 가 ${seen.slice(0, 7)} 빌드로 바뀜 (요청 ${expect.slice(0, 7)})` : `배포 요청(${expect.slice(0, 7)}) 뒤 ${process.env.WAIT_MIN ?? 12}분이 지나도 실제 주소 ${url} 빌드가 ${seen ? seen.slice(0, 7) : "확인 안 됨"} — Vercel Deployments에서 빌드 실패인지 확인`;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) execFileSync("bash", ["-c", `echo "$0" >> "$GITHUB_STEP_SUMMARY"`, line]);
    await report(repo, ok, line);
    if (!ok) process.exit(1);
    return;
  }
  if (mode === "drift") {
    const seen = await liveBuild(url, REQUEST_TIMEOUT_MS);
    if (!seen) { await report(repo, false, `실제 주소 ${url} 에서 빌드 표시(orch-build)를 못 읽음 — 옛 빌드이거나 사이트가 안 열림`); return; }
    let cmp;
    try { cmp = await gh(`/repos/${repo}/compare/${seen}...main`); } catch {
      await report(repo, false, `실제 주소 ${url} 빌드 ${seen.slice(0, 7)} 와 main 비교 요청이 실패해(오류 또는 20초 초과) 화면 변경을 확인 못 함 — 다음 건강검진에서 다시 확인`);
      console.log("::warning::main 비교 요청 실패로 화면 변경을 확인 못 함");
      return;
    }
    if (!compareShapeOk(cmp)) {
      // 파일·커밋 목록이 빠졌거나 항목이 깨진 응답은 '변경 없음'이 아니다 — Issue를 닫지 않고 다음 건강검진에서 다시 본다.
      await report(repo, false, `실제 주소 ${url} 빌드 ${seen.slice(0, 7)} 와 main 비교 응답에 파일·커밋 목록이 없어서 또는 형식이 틀려 화면 변경을 확인 못 함 — 다음 건강검진에서 다시 확인`);
      console.log("::warning::main 비교 응답에 파일·커밋 목록이 없어서 또는 형식이 틀려 화면 변경을 확인 못 함");
      return;
    }
    const cmpFiles = cmp.files;
    const cmpPaths = changedPaths(cmpFiles);
    const filesCapped = cmpFiles.length >= COMPARE_FILES_CAP;
    let changed = screenFiles(cmpPaths);
    const listed = cmp.commits.map((c) => ({ date: c.commit?.committer?.date }));
    const inspected = [];
    if (changed.length || filesCapped) {
      // 파일 300개 넘는 커밋은 다음 페이지까지(커밋당 최대 10쪽, 요청당 min(20초, 남은 시간), 전체 8분). 예산이 다 되거나
      // 조회가 실패하면 그 커밋은 failed:true로 넣어 driftAge가 최근이어도 유예 없이 '모름'으로 판정하게 한다(루프는 멈추지 않음).
      const deadline = Date.now() + DRIFT_BUDGET_MS;
      for (const c of cmp.commits.slice(-100)) {
        const date = c.commit?.committer?.date;
        const { files, complete, malformed, failed } = await collectCommitFiles((u, t) => ghPage(u ?? `/repos/${repo}/commits/${c.sha}`, { timeoutMs: t }).then(({ json, next }) => ({ files: json?.files, next })), { deadline });
        inspected.push({ date, files, complete, malformed, failed });
      }
    }
    if (!changed.length) changed = [...new Set(screenCommits(inspected).flatMap((c) => screenFiles(c.files)))];
    const age = driftAge({ changedCount: changed.length, inspected, listed, total: cmp.total_commits, filesCapped });
    if (age.stale) {
      const howLong = age.unknown ? "얼마나 밀렸는지 모른 채" : `${age.truncated ? "최소 " : ""}${age.mins}분째`;
      await report(repo, false, `실제 주소 ${url} 빌드 ${seen.slice(0, 7)} 뒤로 main에 ${changed.length ? `화면 변경 ${changed.length}개 파일이` : "화면 변경이 있는지(바뀐 파일이 너무 많아 목록이 잘림)"} ${howLong} 배포 안 됨${changed.length ? ` (예: ${changed.slice(0, 3).join(", ")})` : ""} — deploy 실행 기록 확인`);
      console.log(`::warning::화면 변경 ${changed.length}개가 ${howLong} 배포 안 됨`);
    } else if (changed.length) {
      console.log(`화면 변경 ${changed.length}개가 아직 ${age.mins}분 — ${DRIFT_GRACE_MIN}분 안이라 기다림`);
    } else {
      await report(repo, true, `실제 주소 빌드 ${seen.slice(0, 7)}에 화면 변경이 다 들어가 있음`);
      console.log(`실제 주소 빌드 ${seen.slice(0, 7)} — 남은 화면 변경 없음`);
    }
    return;
  }
  throw new Error(`알 수 없는 모드: ${mode}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
