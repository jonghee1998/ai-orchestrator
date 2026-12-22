// 엔진 2.141.0 화면 시안 먼저 — 화면이 바뀌는 일은 사파리(WebKit) 폰 사진을 사용자가 보고 확인한 뒤에만 main에 반영한다.
// 계기(12-19): 퀀트 채널 작업이 엔진 밖에서 화면 시안을 크롬으로 찍었고, 사용자는 "화면적용은 아직, 이미지로 먼저 보여줘, 반드시",
// "다른 프로젝트에서 시키는 모든 일은 이 엔진 기반이고 엔진 설정이 다 따라가야" 라고 했다. 사파리 검사는 허브 CI에만 있었다.
//
// - 화면 검사가 있는 저장소(scripts/screens/run.mjs)에서 impact-map uiPaths에 걸리는 파일이 바뀐 일 = 화면 시안 대상.
// - 최종 PR(계획)·PM PR 모두, 소유자가 `orch:screen-ok`를 마지막 커밋보다 뒤에 붙여야 반영한다(계획은 계획 Issue에, PM PR은 그 PR에).
// - 사진은 CI 'screens' 잡이 찍고(사파리 390·360 + 크롬 390, screens-proof.mjs가 확인) 잡 로그에 글자로 남긴다(screens-log.mjs).
// - 2.153.0: 사진은 엔진 screens-publish 잡이 갈래 orch-screens(pr-<번호>/<커밋 7자>/)에도 올린다 — PM은 fetch-screens.mjs로 contents API만 써서 받는다.
import { filesHitGlobs } from "./tool-guide.mjs";
import { whereLine } from "./screens-publish.mjs";

export const SCREEN_OK = "orch:screen-ok";
export const SCREEN_REVIEW = "orch:screen-review";
export const screenAskMark = (sha) => `<!-- orch-screen-ask:v1 ${sha} -->`;

/** 화면 시안 대상 파일(없으면 []). hasScreens: 저장소에 화면 검사(scripts/screens/run.mjs)가 있나. */
export function screenGateFiles(files, impact, hasScreens) {
  if (!hasScreens) return [];
  const ui = (Array.isArray(impact?.uiPaths) ? impact.uiPaths : []).filter((x) => typeof x === "string" && x);
  if (!ui.length) return [];
  return filesHitGlobs((files ?? []).filter((f) => typeof f === "string"), ui);
}

/**
 * 소유자가 `orch:screen-ok`를 sinceIso(마지막 커밋 시각) 이후에 붙였고 그 뒤에 떼지 않았나.
 * events: GET /issues/{n}/events (오래된 것부터). 남이 붙인 라벨·옛 커밋에 붙인 확인은 세지 않는다(사진이 바뀌었을 수 있음).
 */
export function screenApproved({ events, owner, sinceIso }) {
  if (!owner) return false;
  const since = Date.parse(sinceIso ?? "") || 0;
  let ok = false;
  for (const e of events ?? []) {
    if (e?.label?.name !== SCREEN_OK) continue;
    if (e.event === "unlabeled") { ok = false; continue; }
    if (e.event !== "labeled") continue;
    ok = e.actor?.login === owner && (Date.parse(e.created_at ?? "") || 0) >= since;
  }
  return ok;
}

/** 2.153.0: 사진 갈래 줄(PR 번호를 모르면 없음 — 예전 글 그대로). */
function photoBranchLine({ repo, pr, sha }) {
  if (!Number.isSafeInteger(pr) || pr < 1 || !/^[0-9a-f]{7,40}$/i.test(String(sha ?? ""))) return [];
  return [`- 사진 파일(엔진 2.153.0): ${whereLine(repo, pr, sha)} — 잡 로그를 못 읽어도 받을 수 있음. PM은 받아서 직접 본 뒤에 보고합니다.`];
}

/**
 * 2.183.0 [버그] 사진이 실제로 올라갔는지(갈래 orch-screens의 index.json) 확인 줄. 허브 #803: 확인할 패치노트 사진 셋이 모두 빠졌는데도
 * "사진을 보고 확인" 댓글이 그대로 나가, 사용자가 들어가 봤더니 사진이 없었다(12-23 "없는데").
 * index: 그 커밋 묶음의 index.json(없으면 null) — files·skipped. 빠진 사진이 있으면 '사진 실패'로 적어 PM이 다시 찍게 한다.
 * @returns {{ line: string, ok: boolean }}
 */
export function photoStatus(index) {
  if (!index || !Array.isArray(index.files)) return { ok: false, line: "- ⚠️ **사진 실패(아직 없음)**: 이 커밋의 사진 묶음을 갈래에서 못 찾았습니다(올리는 중이거나 올리기 실패). PM은 사진 파일을 직접 받아 보기 전에는 사용자에게 확인을 부탁하지 않고, 없으면 다시 찍습니다." };
  const skipped = (Array.isArray(index.skipped) ? index.skipped : []).filter((s) => s && typeof s.name === "string");
  const cropped = index.files.filter((f) => f && f.cropped && typeof f.name === "string");
  const crop = cropped.length ? ` 길어서 윗부분만: ${cropped.slice(0, 4).map((f) => `\`${f.name}\`(${f.cropped.rows}/${f.cropped.height}줄)`).join(", ")}.` : "";
  if (!index.files.length) return { ok: false, line: `- ⚠️ **사진 실패(0장)**: 사진 묶음에 올라간 사진이 없습니다${skipped.length ? `(빠짐 ${skipped.length}장)` : ""}. PM이 다시 찍기 전에는 확인을 부탁하지 않습니다.` };
  if (skipped.length) return { ok: false, line: `- ⚠️ **사진 실패(빠진 사진 ${skipped.length}장)**: ${skipped.slice(0, 6).map((x) => `\`${x.name}\`(${String(x.reason ?? "이유 모름").slice(0, 40)})`).join(", ")}${skipped.length > 6 ? ` 외 ${skipped.length - 6}장` : ""}. 바뀐 화면이 이 안에 있으면 사진으로 확인할 수 없으니 PM이 다시 찍습니다. 올라간 사진 ${index.files.length}장.${crop}` };
  return { ok: true, line: `- 사진 ${index.files.length}장 올라감(엔진이 갈래에서 확인).${crop}` };
}

/** 사용자 확인을 부탁하는 댓글(커밋당 한 번 — 표시로 가림). where: 확인 라벨을 붙일 곳. photos: photoStatus 결과(2.183.0, 없으면 줄 없음). */
export function screenAskText({ sha, files, where, repo, photosSha = null, pr = null, photosPr = null, photos = null }) {
  const list = files.slice(0, 8).map((f) => `\`${f}\``).join(", ") + (files.length > 8 ? ` 외 ${files.length - 8}개` : "");
  return [
    screenAskMark(sha),
    `🖼 **화면 시안 확인 필요 (엔진 2.141.0)** — 화면 파일(${list})이 바뀌어, 사용자가 사진을 보고 확인하기 전에는 main에 반영하지 않습니다.`,
    `- 사진: ${photosSha ? `같은 코드를 먼저 검사한 스텝 PR 커밋(\`${String(photosSha).slice(0, 7)}\`, 화면 시안 2.143.3)` : `이 커밋(\`${String(sha).slice(0, 7)}\`)`}의 CI \`screens\` 잡이 사파리(WebKit) 폭 390·360과 크롬 390으로 찍어 잡 로그에 남김. PM은 \`gh api repos/${repo}/actions/jobs/<잡 id>/logs > log.txt\` 뒤 \`node <엔진>/screens-log.mjs in log.txt <폴더>\`로 사진을 꺼내 사용자에게 보여 줍니다.`,
    ...photoBranchLine({ repo, pr: photosSha ? photosPr : pr, sha: photosSha ?? sha }),
    ...(photos?.line ? [photos.line] : []),
    `- 확인되면 ${where}에 \`${SCREEN_OK}\` 라벨(소유자)을 붙이면 반영합니다. 커밋이 더 생기면 다시 확인이 필요합니다.`,
  ].join("\n");
}
