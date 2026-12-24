// 최종 PR 검사에서 긴 테스트 다시 돌리지 않기 (엔진 2.162.0). 결정적, AI 호출 없음.
//
// 문제: 최종 PR(orch/run-N → main)은 마지막 스텝 PR이 이미 '전체 테스트'로 통과한 것과 글자 하나까지 같은 코드인데도
// 전체 테스트를 다시 돌린다(퀀트 #637 13.7분, #633 6.9분). 실제 저장소는 main 규칙에 필수 검사(test 등)가 있어,
// 엔진이 스텝 결과로 바로 합치려 하면 GitHub이 405로 거절한다(2.115.0 재사용이 실제 저장소에서 한 번도 못 쓰임).
// 스텝 PR을 빨리감기로 넣어 최종 PR 머리를 같은 커밋으로 만들어도, 최종 PR 검사가 같은 커밋에서 다시 돌면 GitHub은
// 가장 최근 검사를 보고 그게 끝날 때까지 막는다(2026-12-22 허브 실험 #829·#830, 1분 36초 막힘).
// 그래서 최종 PR 검사 자체를 짧게 한다:
//  1) 스텝 PR 검사의 tests-needed가 판단(full)과 검사한 코드의 tree를 GitHub 알림(::notice, 제목 orch-tests-needed)으로 남긴다.
//     알림은 그 검사(check run)의 annotation으로 남아 엔진이 API로 읽는다(검사 쪽은 contents:read 권한뿐이라 따로 못 씀).
//  2) 엔진이 최종 PR을 열 때, 마지막 스텝 PR의 그 검사가 통과했고 full=true이고 tree가 최종 코드 tree와 같으면
//     최종 PR 본문에 표식 `<!-- orch-ci-reuse:v1 {head, tree, pr} -->`을 넣는다.
//  3) 최종 PR 검사의 tests-needed가 이벤트(GITHUB_EVENT_PATH)의 PR 본문에서 표식을 읽고, 머리 커밋·지금 검사하는 tree가 같으면
//     전체 테스트를 건너뛴다(full=false — 타입 검사·가벼운 테스트·빌드는 그대로). 하나라도 다르면 예전처럼.
// 같은 코드에 같은 전체 테스트를 이미 통과했을 때만이라 검사하는 내용은 그대로다(사용자 12-22 "1번부터": 최종 PR 검사 재사용).
// 의존 없음 외 markers.mjs만 — tests-needed(프로젝트 CI)와 main(엔진)이 같이 쓴다.
import { writeMarker, readMarker } from "./markers.mjs";

export const NOTICE_TITLE = "orch-tests-needed";
/** 통합 갈래 이름(스텝 갈래는 아님). */
export const RUN_REF_RE = /^orch\/run-\d+$/;
export const MARKER_KIND = "ci-reuse";
/** 2.252.0: doc-sync가 스텝 PR에서 남기는 알림 제목 — main 대상으로 재도 통과인지. 읽는 곳은 one-pr.docsPassMain. */
export const DOCS_NOTICE = "orch-doc-sync";
export const docsNotice = (main) => `::notice title=${DOCS_NOTICE}::${JSON.stringify({ v: 1, main: main === true })}`;
/** 커밋 SHA 전체 · 앞부분(7~40자) · 그림 지문(sha256). */
export const SHA_RE = /^[0-9a-f]{40}$/, SHA_PART_RE = /^[0-9a-f]{7,40}$/i, HEX64_RE = /^[0-9a-f]{64}$/;

/** 1) tests-needed가 찍는 GitHub 알림 한 줄. 알림 글의 % 줄바꿈은 워크플로 명령 규칙대로 막는다. */
export function noticeLine({ full, tree }) {
  const msg = JSON.stringify({ v: 1, full: full === true, tree: SHA_RE.test(String(tree ?? "")) ? tree : null });
  return `::notice title=${NOTICE_TITLE}::${msg.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`;
}

/** 2) 검사(check run)의 annotation 목록 → 마지막 orch-tests-needed 알림 {full, tree} 또는 null. */
export function noticeFrom(annotations) {
  let out = null;
  for (const a of Array.isArray(annotations) ? annotations : []) {
    if (a?.title !== NOTICE_TITLE) continue;
    try {
      const j = JSON.parse(String(a.message ?? ""));
      if (j && j.v === 1 && typeof j.full === "boolean") out = { full: j.full, tree: SHA_RE.test(String(j.tree ?? "")) ? j.tree : null };
    } catch { /* 깨진 알림은 건너뜀 */ }
  }
  return out;
}

/**
 * 2) 엔진: 최종 PR 본문에 재사용 표식을 넣을까. 마지막 스텝 PR의 알림을 남긴 검사가 통과(success)했고, 전체 테스트(full)를 돌렸고,
 * 그 검사가 본 tree가 최종 코드 tree와 같을 때만. → { ok, why }
 */
export function stepCoversFinal({ notice, conclusion, finalTree }) {
  if (!notice) return { ok: false, why: "스텝 검사에 판단 알림이 없음(옛 엔진이거나 판단 도구가 안 돎)" };
  if (conclusion !== "success") return { ok: false, why: `스텝 검사가 통과가 아님(${conclusion ?? "모름"})` };
  if (notice.full !== true) return { ok: false, why: "스텝 검사는 가벼운 검사만 돎" };
  if (!notice.tree || !SHA_RE.test(String(finalTree ?? ""))) return { ok: false, why: "코드 tree를 모름" };
  if (notice.tree !== finalTree) return { ok: false, why: "스텝 검사가 본 코드와 최종 코드가 다름" };
  return { ok: true, why: "마지막 스텝 PR 검사가 같은 코드로 전체 테스트를 통과" };
}

/** 2) 상태의 통과 기록({스텝: PR 번호}) → 실제 PR 번호만(양의 정수, 안전한 크기). 이상한 값(null·NaN·Infinity·1e308·글자·음수)은 뺀다. */
export function passedPrNumbers(passed) {
  return Object.values(passed && typeof passed === "object" ? passed : {}).filter((n) => Number.isSafeInteger(n) && n > 0);
}

/** 2) 최종 PR 본문에 넣을 표식. */
export function reuseMarker({ head, tree, pr }) {
  if (!SHA_RE.test(String(head ?? "")) || !SHA_RE.test(String(tree ?? "")) || !Number.isInteger(pr)) return "";
  return writeMarker(MARKER_KIND, { head, tree, pr });
}

/**
 * 3) 최종 PR 검사(tests-needed): 이벤트의 PR 본문 표식으로 전체 테스트를 건너뛸까. → { ok, why, pr }
 * 믿는 조건: pull_request 이벤트, 같은 저장소의 orch/run-* 갈래 → 기본 갈래, PR을 연 사람이 저장소 소유자(엔진 토큰),
 * 표식의 head = PR 머리 커밋, 표식의 tree = 지금 검사하는 코드 tree(main이 그새 움직여 합친 결과가 다르면 아님).
 */
export function reuseFromEvent({ event, tree, repo, owner }) {
  const pr = event?.pull_request;
  if (!pr) return { ok: false, why: "PR 검사가 아님" };
  const base = event?.repository?.default_branch;
  if (!base || pr.base?.ref !== base) return { ok: false, why: "기본 갈래 대상이 아님" };
  if (!repo || pr.head?.repo?.full_name !== repo) return { ok: false, why: "다른 저장소의 갈래" };
  if (!RUN_REF_RE.test(String(pr.head?.ref ?? ""))) return { ok: false, why: "엔진 최종 PR이 아님" };
  if (!owner || pr.user?.login !== owner) return { ok: false, why: "저장소 소유자가 연 PR이 아님" };
  const m = readMarker(pr.body ?? "", MARKER_KIND, { last: true });
  if (!m) return { ok: false, why: "재사용 표식 없음" };
  if (m.head !== pr.head?.sha) return { ok: false, why: "표식 뒤에 커밋이 더 들어옴" };
  if (!SHA_RE.test(String(tree ?? "")) || m.tree !== tree) return { ok: false, why: "검사하는 코드가 스텝 PR이 통과한 코드와 다름" };
  return { ok: true, why: `같은 코드(tree ${tree.slice(0, 7)})를 스텝 PR #${m.pr}이 전체 테스트로 이미 통과`, pr: m.pr };
}
