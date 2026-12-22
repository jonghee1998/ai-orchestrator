// 2.157.0 '테스트 파일인가'의 한 규칙. 엔진 안 모든 판단이 이 함수 하나만 쓴다:
//   최종 동기화 충돌 자동 정리(core.autoResolver), 경우 표 검사(case-check — 이번 변경의 테스트·기존 테스트 이름),
//   PM 미리 검사(pm-preflight — 바뀐 파일을 읽는 테스트 고르기·경우 표), 문구 검사(wording — 테스트 안 금지 표현은 안 셈).
// 계기: 12-22 구조 점검 — 같은 판단이 4벌(같은 글자 2벌 포함)이라 답이 달랐다.
//   pm-preflight는 e2e/·.cjs를 모르고 대소문자를 가려 'src/a.test.cjs'·'e2e/login.ts'·'Tests/x.py'를 테스트로 안 봤다
//   (그래서 node로 돌릴 수 있는 .test.cjs를 안 돌림). 같은 파일 안에서 경우 표 쪽은 case-check 규칙을 써 한 파일에 기준이 둘이었다.
//   wording은 spec/는 빼고 e2e/는 안 빼서 e2e 테스트의 '금지 표현 없음' 단언을 문구 위반으로 잡았다(검수 지시와 반대).
//
// 규칙(테스트 파일 = 아래 중 하나, 대소문자 가리지 않음):
//   1) test/·tests/·__tests__/·spec/·e2e/ 폴더 안(어느 깊이든)의 코드 파일(.js .jsx .ts .tsx .mjs .cjs .mts .cts .py)
//   2) 이름이 *.test.* / *.spec.* (같은 코드 확장자)
//   3) 파이썬 test_*.py / *_test.py
// 경로는 '\'를 '/'로, 앞 './'를 지우고 본다(data-files.normPath). 빈 값·null은 테스트 아님.
// 'latest.js'·'contest/a.js'·'attestation.ts'처럼 test 글자만 든 이름은 테스트가 아니다.
// inTestDir: 테스트 폴더 안 모든 파일(문서·픽스처 포함) — 문구 검사가 테스트 폴더의 글 데이터도 빼려고 쓴다.
// 재발 방지: test-files.test.mjs(경우 표·부르는 곳이 같은 답·자기 정규식을 다시 만들면 실패).
// 가볍게 둔다(잎 모듈 data-files.mjs만 import) — core.mjs·wording.mjs가 이 파일을 불러 쓴다.
import { normPath } from "./data-files.mjs";

const TEST_DIR_RE = /(^|\/)(tests?|__tests__|spec|e2e)\//i;
const CODE_EXT_RE = /\.([cm]?[jt]sx?|py)$/i;
const TEST_NAME_RE = /\.(test|spec)\.([cm]?[jt]sx?|py)$|(^|\/)test_[^/]*\.py$|_test\.py$/i;

/** 테스트 파일 경로인가(위 규칙 1~3). */
export function isTestPath(f) {
  const s = normPath(f);
  if (!s) return false;
  return (TEST_DIR_RE.test(s) && CODE_EXT_RE.test(s)) || TEST_NAME_RE.test(s);
}

/** node --test로 빌드 없이 바로 도는 테스트 파일(*.test|spec.mjs|cjs|js). PM 미리 검사가 이것만 직접 돌린다. */
export const isNodeTest = (f) => /\.(test|spec)\.(mjs|cjs|js)$/i.test(normPath(f));

/** 테스트 폴더(test/·tests/·__tests__/·spec/·e2e/) 안의 파일인가 — 확장자는 안 봄. */
export const inTestDir = (f) => TEST_DIR_RE.test(normPath(f));
