// 화면·문서 문구 규칙 (엔진 2.142.0). 모든 프로젝트·새 프로젝트가 이 한 곳의 목록을 따른다.
// 계기: 퀀트 실험실 새 화면 시안(#567)이 '다시 배우기'(원래 용어: 재학습), '우리 기준', '이렇게 정한 이유' 같은
// 말랑한 풀어쓰기·구어체 제목을 썼다. 사람 결정 2026-12-19: "다시배우기->재학습 / 이렇게 정한이유 / 우리기준 / 이딴거좀 쓰지마".
// 쓰임: 구현 지시(core)·검수 지시(core·prereview·pm-merge)에 WORDING_IMPL·WORDING_REVIEW를 넣고,
//       경우 표 검사(case-check)가 구현 직후 새로 쓴 줄을 보고 걸리면 검수 전에 같은 작업 안에서 고치게 한다.
//       PM PR은 pm-preflight가 같은 목록으로 막는다.
// core가 이 파일을 불러 쓰므로 core는 불러오지 않는다(순환 금지). 2.157.0: 잎 모듈 test-files.mjs(테스트 파일 판정 한 규칙)만 불러온다.
import { isTestPath, inTestDir } from "./test-files.mjs";

/** 금지 표현과 바꿀 말. 새 표현은 여기에만 더한다(지시·검사·테스트가 모두 이 목록을 읽음). */
export const BANNED_WORDING = Object.freeze([
  { bad: "다시 배우기", fix: "재학습" },
  { bad: "다시배우기", fix: "재학습" },
  { bad: "우리 기준", fix: "기준의 이름 그대로(예: 검증 기준·판정 기준)" },
  { bad: "이렇게 정한 이유", fix: "근거 또는 설계 근거" },
  { bad: "보관함 열쇠", fix: "캐시 키" },   // 2.199.0: 대시보드 #243이 이 두 말로 되돌아옴
  { bad: "패키지 보관함", fix: "패키지 캐시" },
]);

const list = () => BANNED_WORDING.filter((w) => w.bad.includes(" ") || !BANNED_WORDING.some((o) => o !== w && o.bad.replace(/ /g, "") === w.bad))
  .map((w) => `'${w.bad}'→${w.fix}`).join(", ");

/** 구현 지시 한 줄. */
export const WORDING_IMPL = `- **화면·문서 문구(2.142.0)**: 화면 글자·제목·문서에는 그 분야의 원래 용어를 쓴다(예: 재학습·검증 기준·근거). 말랑한 풀어쓰기와 구어체 제목('우리 ~', '이렇게 ~한 이유', '~해 봐요' 식 제목)은 쓰지 않는다. 금지 표현(엔진 목록): ${list()}. 엔진이 구현 직후 새로 쓴 줄에서 이 표현을 찾으면 검수 전에 다시 고치게 한다.`;

/** 검수 지시 한 줄. */
export const WORDING_REVIEW = `- 문구 규칙(2.142.0): 이번 변경이 새로 쓴 화면 글자·제목·문서에 금지 표현(${list()})이나 원래 용어 대신 쓴 말랑한 풀어쓰기·구어체 제목이 있으면 FAIL하고 findings에 그 줄과 바꿀 말을 넣는다. 테스트 파일 안의 금지 표현(없음을 확인하는 단언 등)은 세지 않는다.`;

const DOC_RE = /\.(md|mdx|markdown|txt)$/i;
const UI_EXT = /\.(tsx|jsx|ts|js|mjs|html|vue|svelte|css)$/i;

function globToRe(g) {
  let s = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") { s += ".*"; i++; if (g[i + 1] === "/") i++; }
    else if (c === "*") s += "[^/]*";
    else s += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${s}$`);
}

/**
 * 문구를 볼 파일인가: 테스트·엔진 자기 파일(문구 목록을 담은 곳)은 빼고, 화면 파일(uiPaths)이나 문서.
 * 엔진 자기 파일: 이름에 'wording'이 들어간 파일, 엔진 문서의 문구 규칙 설명은 목록을 인용하므로 뺀다.
 */
export function wordingTarget(file, uiPaths = []) {
  const f = String(file ?? "");
  if (!f || isTestPath(f) || inTestDir(f) || /wording/i.test(f)) return false;   // 2.157.0 테스트 판정 한 규칙(e2e/ 테스트도 뺌)
  if (/(^|\/)(CHANGELOG|PM_HANDOFF|ORCH_MANUAL)\.md$/i.test(f) || /(^|\/)patchnotes\.ts$|^docs\/changes\/|^docs\/pm\/handoff-archive\.md$/.test(f)) return false;   // 고친 기록·엔진 설명은 옛 표현을 인용할 수 있음
  if (/(^|\/)docs\/pm\/rules\.md$/.test(f)) return false;   // 2.144.4: PM 지침 장부는 사용자 말을 원문 그대로 적는다(R27 원문에 금지 표현이 들어 있음)
  if (DOC_RE.test(f) || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)) return true;   // 2.199.0: 워크플로 단계 이름도 상황판·Actions에 보이는 글
  return UI_EXT.test(f) && (uiPaths ?? []).some((g) => globToRe(g).test(f));
}

/**
 * 새로 쓴 줄에서 금지 표현을 찾는다.
 * @param {Record<string,string[]>} addedByFile 파일 → 새로 쓴(+) 줄들
 * @returns {{file:string, line:string, bad:string, fix:string}[]}
 */
export function wordingHits(addedByFile = {}, uiPaths = []) {
  const out = [];
  for (const [file, lines] of Object.entries(addedByFile ?? {})) {
    if (!wordingTarget(file, uiPaths)) continue;
    for (const raw of lines ?? []) {
      const line = String(raw ?? "");
      const hit = BANNED_WORDING.find((w) => line.includes(w.bad));
      if (hit) out.push({ file, line: line.trim().slice(0, 160), bad: hit.bad, fix: hit.fix });
    }
  }
  return out;
}

/** `git diff -U0` 출력 → 파일별 새로 쓴 줄. */
export function addedLinesByFile(patch) {
  const out = {};
  let file = null;
  for (const l of String(patch ?? "").split("\n")) {
    const m = /^\+\+\+ (?:b\/)?(.+)$/.exec(l);
    if (m) { file = m[1] === "/dev/null" ? null : m[1]; continue; }
    if (file && l.startsWith("+") && !l.startsWith("+++")) (out[file] ??= []).push(l.slice(1));
  }
  return out;
}

/**
 * 2.183.1: 패치노트 줄에서 공백 없이 ·로 이은 30자 넘는 덩어리(한글 제외) — 폰 폭(390px)에서 단어 중간 끊김.
 * patchnotes.test.ts(2.147.1)와 같은 규칙. 그 테스트는 빌드가 필요해 pm-preflight가 안 돌려서(#869 CI 실패) 여기서 먼저 본다.
 */
export function longDotChunks(lines = []) {
  const bad = [];
  for (const l of lines ?? []) for (const c of String(l ?? "").match(/[^\s\u3131-\uD7A3]+/g) ?? []) if (c.includes("·") && c.length > 30) bad.push(c);
  return bad;
}

/** 검수 전에 고치게 할 문장(case-check misses·pm-preflight). */
export function wordingMessages(hits = []) {
  return hits.map((h) => `문구 규칙 위반(2.142.0): \`${h.file}\`의 '${h.bad}' → ${h.fix}로 바꾼다 (줄: ${h.line})`);
}
