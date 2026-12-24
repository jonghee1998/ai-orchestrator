// 엔진 2.141.0 화면 시안 먼저 — 화면이 바뀌는 일은 사파리(WebKit) 폰 사진을 사용자가 보고 확인한 뒤에만 main에 반영한다.
// 계기(12-19): 퀀트 채널 작업이 엔진 밖에서 화면 시안을 크롬으로 찍었고, 사용자는 "화면적용은 아직, 이미지로 먼저 보여줘, 반드시",
// "다른 프로젝트에서 시키는 모든 일은 이 엔진 기반이고 엔진 설정이 다 따라가야" 라고 했다. 사파리 검사는 허브 CI에만 있었다.
//
// - 화면 검사가 있는 저장소(scripts/screens/run.mjs)에서 impact-map uiPaths에 걸리는 파일이 바뀐 일 = 화면 시안 대상.
// - 최종 PR(계획)·PM PR 모두, 소유자가 `orch:screen-ok`를 마지막 커밋보다 뒤에 붙여야 반영한다(계획은 계획 Issue에, PM PR은 그 PR에).
//   2.189.0: 계획 최종 PR은 화면 파일 지문이 마지막 확인 부탁(사진 정상) 때와 같으면 그 부탁 시각부터 센다(main만 들여온 커밋은 무효로 만들지 않음).
// - 사진은 CI 'screens' 잡이 찍고(사파리 390·360 + 크롬 390, screens-proof.mjs가 확인) 잡 로그에 글자로 남긴다(screens-log.mjs).
// - 2.153.0: 사진은 엔진 screens-publish 잡이 갈래 orch-screens(pr-<번호>/<커밋 7자>/)에도 올린다 — PM은 fetch-screens.mjs로 contents API만 써서 받는다.
import { createHash } from "node:crypto";
import { changedPaths } from "./changed-paths.mjs";
import { filesHitGlobs } from "./tool-guide.mjs";
import { whereLine, shotDir, BRANCH as SCREENS_BRANCH } from "./screens-publish.mjs";
import { SHA_PART_RE, HEX64_RE } from "./ci-reuse.mjs";

/** 사진 확인만 기다려서 빨강인 건강검진 알림의 표시(health.mjs가 붙이고 plan-next가 봄). */
export const SCREEN_ONLY_MARK = "<!-- orch-health:screen-only -->";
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

/** 파일 목록이 잘려(1000개 상한) 화면 파일을 다 볼 수 없을 때 목록 대신 적는 글(2.223.0). */
export const FILES_CUT = "(바뀐 화면 파일을 다 확인하지 못함)";
/** GitHub PR 파일 목록이 다 왔나 — github.mjs all()은 1000개까지만 읽는다. fileCount는 PR의 changed_files(모르면 null). */
export const filesCut = (prFiles, fileCount = null) => (prFiles ?? []).length >= 1000 || (Number.isInteger(fileCount) && fileCount !== (prFiles ?? []).length);
/**
 * PR 파일 목록(GET /pulls/{n}/files 그대로)에서 화면 파일. 하나도 안 보이는데 목록이 잘렸으면 '화면 아님'이 아니라 FILES_CUT 하나를 준다 → 사진 확인을 묻는다.
 * pm-merge(PM PR)와 main(계획 최종 PR)이 같이 쓴다.
 */
export function screenFilesIn(prFiles, { impact, hasScreens, fileCount = null }) {
  const hit = screenGateFiles(changedPaths(prFiles), impact, hasScreens);
  if (hit.length || !hasScreens || !(impact?.uiPaths ?? []).length) return hit;
  return filesCut(prFiles, fileCount) ? [FILES_CUT] : [];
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

/**
 * 2.189.0: 최종 PR이 main에 더하는 화면 변경의 지문 — PR 파일 목록(GET /pulls/{n}/files) 중 화면 파일(uiFiles, 없으면 전부)의
 * 이름·blob·상태를 정렬해 묶는다. 화면 밖 파일(예: 거의 모든 계획이 고치는 PM_HANDOFF 첫 줄)의 충돌 정리는 지문을 바꾸지 않고,
 * 화면 파일 내용이 바뀌면(충돌 정리 포함) 달라진다. 셀 줄이 없으면 null.
 */
export function screenFingerprint(prFiles, uiFiles = null) {
  const only = Array.isArray(uiFiles) ? new Set(uiFiles) : null;   // 화면 파일만(확인 부탁이 보여 준 목록) — 화면 밖 충돌 정리는 지문을 안 바꿈
  const rows = (Array.isArray(prFiles) ? prFiles : [])
    .filter((f) => f && typeof f.filename === "string" && f.filename && (!only || only.has(f.filename) || only.has(f.previous_filename)))   // 화면 밖으로 옮긴 파일도(2.223.0)
    .map((f) => `${f.filename}\t${f.sha ?? ""}\t${f.status ?? ""}`).sort();
  return rows.length ? createHash("sha1").update(rows.join("\n")).digest("hex").slice(0, 16) : null;
}

/**
 * 2.189.0: 확인 라벨을 언제 뒤로 붙여야 하나. 기본은 마지막 커밋 시각. 확인 부탁을 남긴 때의 지문(askFp)과 지금 지문(fp)이 같으면
 * 사진 속 화면이 바뀌지 않았으니 그 부탁 시각(askAt)부터 센다 — main 합치기 커밋이 확인을 무효로 만들어 다시 묻던 것(#803: 확인 부탁 10번).
 */
export function screenApprovalSince({ headDate, fp, askFp, askAt }) {
  const head = Date.parse(headDate ?? "");
  const ask = Date.parse(askAt ?? "");
  if (!fp || !askFp || fp !== askFp || !Number.isFinite(ask)) return headDate ?? null;
  return !Number.isFinite(head) || ask < head ? askAt : headDate;
}

/** 2.153.0: 사진 갈래 줄(PR 번호를 모르면 없음 — 예전 글 그대로). */
function photoBranchLine({ repo, pr, sha }) {
  if (!Number.isSafeInteger(pr) || pr < 1 || !SHA_PART_RE.test(String(sha ?? ""))) return [];
  return [`- 사진 파일(엔진 2.153.0): ${whereLine(repo, pr, sha)} — 잡 로그를 못 읽어도 받을 수 있음. PM은 받아서 직접 본 뒤에 보고합니다.`];
}

/**
 * 2.183.0 [버그] 사진이 실제로 올라갔는지(갈래 orch-screens의 index.json) 확인 줄. 허브 #803: 확인할 패치노트 사진 셋이 모두 빠졌는데도
 * "사진을 보고 확인" 댓글이 그대로 나가, 사용자가 들어가 봤더니 사진이 없었다(12-23 "없는데").
 * index: 그 커밋 묶음의 index.json(없으면 null) — files·skipped.
 * state: pending(아직 갈래에 없음 — 사진 올리기 잡이 확인 부탁과 같은 때 돌아 늦게 올라올 수 있음, 실패 아님) / fail(0장·빠진 사진) / ok.
 * pending 줄은 묶음이 올라오면 refreshPhotoLine으로 실제 결과로 고친다(검수 #872: 한 번만 읽으면 정상 계획에도 거짓 실패가 남음).
 * @returns {{ line: string, ok: boolean, state: "pending"|"fail"|"ok" }}
 */
export function photoStatus(index) {
  if (!index || !Array.isArray(index.files)) return { ok: false, state: "pending", line: "- ⏳ **사진 올리는 중**: 이 커밋의 사진 묶음이 아직 갈래에 없습니다. 올라가면 엔진이 이 줄을 사진 수(또는 빠진 사진)로 고칩니다. PM은 사진 파일을 직접 받아 보기 전에는 확인을 부탁하지 않습니다." };
  const skipped = (Array.isArray(index.skipped) ? index.skipped : []).filter((s) => s && typeof s.name === "string");
  const cropped = index.files.filter((f) => f && f.cropped && typeof f.name === "string");
  const crop = cropped.length ? ` 길어서 윗부분만: ${cropped.slice(0, 4).map((f) => `\`${f.name}\`(${f.cropped.rows}/${f.cropped.height}줄)`).join(", ")}.` : "";
  if (!index.files.length) return { ok: false, state: "fail", line: `- ⚠️ **사진 실패(0장)**: 사진 묶음에 올라간 사진이 없습니다${skipped.length ? `(빠짐 ${skipped.length}장)` : ""}. PM이 다시 찍기 전에는 확인을 부탁하지 않습니다.` };
  if (skipped.length) return { ok: false, state: "fail", line: `- ⚠️ **사진 실패(빠진 사진 ${skipped.length}장)**: ${skipped.slice(0, 6).map((x) => `\`${x.name}\`(${String(x.reason ?? "이유 모름").slice(0, 40)})`).join(", ")}${skipped.length > 6 ? ` 외 ${skipped.length - 6}장` : ""}. 바뀐 화면이 이 안에 있으면 사진으로 확인할 수 없으니 PM이 다시 찍습니다. 올라간 사진 ${index.files.length}장.${crop}` };
  return { ok: true, state: "ok", line: `- 사진 ${index.files.length}장 올라감(엔진이 갈래에서 확인).${crop}` };
}

/** 2.183.1: 사진 줄 표시(줄 맨 앞, 안 보임) — 다시 평가할 때 pending 줄만 찾아 고친다. */
export const photoMark = (state) => `<!-- orch-screen-photos:v1 ${state} -->`;
const PHOTO_LINE_RE = /<!-- orch-screen-photos:v1 (\w+) -->[^\n]*/;

/** 2.189.0 검수 #885: 그 커밋의 확인 부탁 글에 남은 사진 줄 표시(ok·fail·pending). 글이나 표시가 없으면 null. 믿을 수 있는 글만은 부르는 쪽(엔진 글)에서. */
export function askPhotoMark(comments, sha) {
  const mine = (comments ?? []).find((c) => String(c?.body ?? "").includes(screenAskMark(sha)));
  const m = mine ? PHOTO_LINE_RE.exec(String(mine.body)) : null;
  return m && ["ok", "fail", "pending"].includes(m[1]) ? m[1] : null;
}

/** 2.183.1: 확인 부탁 글의 사진 줄이 pending이고 새 결과가 pending이 아니면 바꾼 본문, 아니면 null(그대로). */
export function refreshPhotoLine(body, photos) {
  const m = PHOTO_LINE_RE.exec(String(body ?? ""));
  if (!m || m[1] !== "pending" || !photos?.state || photos.state === "pending") return null;
  return String(body).replace(PHOTO_LINE_RE, () => `${photoMark(photos.state)}${photos.line}`);
}

/** 2.183.1: 그 커밋 사진 묶음 index.json(갈래 orch-screens) — 엔진·pm-merge 공용. get: 저장소 클라이언트의 get. 없거나 못 읽으면 null. */
export async function readShotIndex(get, prNum, sha) {
  try {
    const f = await get(`/contents/${shotDir(prNum, sha)}/index.json?ref=${SCREENS_BRANCH}`, { allow404: true });
    if (!f?.content) return null;
    const j = JSON.parse(Buffer.from(f.content, "base64").toString("utf8"));
    return j && typeof j === "object" ? j : null;
  } catch { return null; }
}

/**
 * 2.183.1: 확인 부탁 글을 새로 쓸지(post), 사진 줄만 고칠지(patch), 그대로 둘지(null) — 엔진(계획 Issue)·pm-merge(PM PR) 공용.
 * comments: 글을 쓸 곳의 댓글들. 같은 커밋 글이 있으면 새로 쓰지 않고, 그 글의 사진 줄이 pending이면 photos로 고친다.
 */
export function screenAskStep({ comments, sha, photos, text }) {
  const mine = (comments ?? []).find((c) => String(c?.body ?? "").includes(screenAskMark(sha)));
  if (!mine) return { post: text() };
  const body = refreshPhotoLine(mine.body, photos);
  return body ? { patch: { id: mine.id, body } } : null;
}

/** 사용자 확인을 부탁하는 댓글(커밋당 한 번 — 표시로 가림). where: 확인 라벨을 붙일 곳. photos: photoStatus 결과(2.183.0, 없으면 줄 없음). */
export function screenAskText({ sha, files, where, repo, photosSha = null, pr = null, photosPr = null, photos = null, again = "커밋이 더 생기면 다시 확인이 필요합니다." }) {
  const list = files.slice(0, 8).map((f) => `\`${f}\``).join(", ") + (files.length > 8 ? ` 외 ${files.length - 8}개` : "");
  return [
    screenAskMark(sha),
    `🖼 **화면 시안 확인 필요 (엔진 2.141.0)** — 화면 파일(${list})이 바뀌어, 사용자가 사진을 보고 확인하기 전에는 main에 반영하지 않습니다.`,
    `- 사진: ${photosSha ? `같은 코드를 먼저 검사한 스텝 PR 커밋(\`${String(photosSha).slice(0, 7)}\`, 화면 시안 2.143.3)` : `이 커밋(\`${String(sha).slice(0, 7)}\`)`}의 CI \`screens\` 잡이 사파리(WebKit) 폭 390·360과 크롬 390으로 찍어 잡 로그에 남김. PM은 \`gh api repos/${repo}/actions/jobs/<잡 id>/logs > log.txt\` 뒤 \`node <엔진>/screens-log.mjs in log.txt <폴더>\`로 사진을 꺼내 사용자에게 보여 줍니다.`,
    ...photoBranchLine({ repo, pr: photosSha ? photosPr : pr, sha: photosSha ?? sha }),
    ...(photos?.line ? [`${photoMark(photos.state ?? (photos.ok ? "ok" : "fail"))}${photos.line}`] : []),
    `- 확인되면 ${where}에 \`${SCREEN_OK}\` 라벨(소유자)을 붙이면 반영합니다. ${again}`,
  ].join("\n");
}

/**
 * 2.217.0 사진이 main과 같으면 확인 없이 넘어감(사용자 12-23 "똑같으면 넘어가"). 최종 PR head의 사진 묶음(head)과 고치기 전 main 커밋의
 * 사진 묶음(base, main/<커밋>)이 같은 환경·같은 자료로 찍혀 모든 화면·모든 너비에서 픽셀까지 같을 때만 { ok: true }.
 * 하나라도 아니면 { ok: false, why } — 그때는 지금처럼 사람에게 묻는다. 규칙(느슨하게 만들면 screen-gate.test가 실패):
 *  - 저장소가 쓰기로 했나: impact-map screensSameSkip가 false면 안 씀. 자료 경로(dataPaths)가 있는 저장소(퀀트처럼 CI 사진이 자료 없이
 *    '데이터 연결 중'으로 찍힘)는 screensSameSkip가 true일 때만.
 *  - 두 묶음 모두 있고, 사진이 1장 이상이며(비교는 찍은 PNG 전부 = shots, 갈래에 못 올린 것·넓은 폭도), 지문 없는 사진이 없고, 다른 화면끼리 사진이 같지 않고(로그인으로 튕김), 사진 이름 모음이 똑같다(새 화면·없어진 화면 없음).
 *  - 사진마다 픽셀 지문(pixels, 64자, 자르기 전 원본)이 양쪽에 있고 같다. 올릴 때 자른 길이(cropped)는 압축 크기에 따라 달라져 보지 않는다.
 *  - 바뀐 파일 중 impact-map screensSameNeedLook(사진에 안 나오는 화면 — 자료가 있어야 보이는 화면 등)에 든 것이 없다.
 *  - 바뀐 화면 파일(uiPaths)은 모두 찍힌 화면에 실제로 쓰이는 것이어야 한다(head.covers, screen-covers.mjs). css·설정·layout은 찍지 않은 화면에도
 *    걸리므로 묻는다. 바뀐 줄에 넓은 화면·어두운 화면 전용 모양(sm:·md:·@media…)이나 주소별 갈림(pathname)이 있어도 묻는다.
 * files: GitHub PR 파일 목록({ filename, patch }), fileCount: PR에 적힌 바뀐 파일 수. 사진 없이 정해지는 규칙은 mustLook에 모음.
 */
const WIDE_ONLY = /(?:^|[\s"'`{(:!])!?(?:(?:min|max)-)?(?:sm|md|lg|xl|2xl|tablet|laptop|desktop|print|dark):|\b(?:min|max)-\[[^\]]+\]:|(?:^|[\s"'`:])@(?:sm|md|lg|xl|2xl|\[[^\]]+\])[\w/]*:|@media|@container|matchMedia|useMediaQuery|\bmedia=|innerWidth|clientWidth|offsetWidth/m;
const PER_PAGE = /\b(?:usePathname|pathname|useSelectedLayoutSegments?)\b/;   // 화면마다 다르게 보이는 갈림
const LOOK_CONFIG = /(?:^|\/)(?:package(?:-lock)?\.json|(?:next|postcss|tailwind|vite)\.config\.[cm]?[jt]s|[^/]+\.(?:css|scss|sass|less))$/;
/**
 * 사진을 보지 않아도 '묻는다'가 정해지는 까닭(없으면 null). 엔진은 이것부터 보고, 걸리면 사진 묶음을 기다리지 않고 바로 확인을 부탁한다.
 * 모르는 것은 모두 묻는 쪽: impact-map을 못 읽음, 바뀐 화면 파일이 하나도 안 잡힘, 파일 목록이 잘렸거나(GitHub 목록은 1000개까지만 읽음) PR에 적힌 수와 다름.
 */
export function mustLook({ files = [], fileCount = null, impact = null }) {
  if (!impact || typeof impact !== "object" || Array.isArray(impact)) return "화면 설정(impact-map)을 못 읽음";
  if (impact.screensSameSkip === false) return "이 저장소는 사진 비교로 넘어가지 않게 설정함(screensSameSkip false)";
  if (Array.isArray(impact.dataPaths) && impact.dataPaths.length && impact.screensSameSkip !== true) return "자료가 있어야 보이는 화면이 있는 저장소(dataPaths) — screensSameSkip true일 때만 비교";
  const changed = (files ?? []).filter((x) => x && typeof x.filename === "string");
  if (!changed.length || filesCut(changed, fileCount)) return "바뀐 파일을 다 알 수 없음";
  const names = [...new Set(changed.flatMap((x) => [x.filename, ...(typeof x.previous_filename === "string" ? [x.previous_filename] : [])]))];
  const conf = names.find((f) => LOOK_CONFIG.test(f));
  if (conf) return `모든 화면에 걸릴 수 있는 모양·설정 파일을 바꿈: ${conf}`;
  const needLook = (Array.isArray(impact.screensSameNeedLook) ? impact.screensSameNeedLook : []).filter((x) => typeof x === "string" && x);
  const look = needLook.length ? filesHitGlobs(names, needLook) : [];
  if (look.length) return `사진에 안 나오는 화면을 바꿈(screensSameNeedLook): ${look.slice(0, 3).join(", ")}`;
  const ui = changedScreens(changed, impact);
  if (!ui.length) return "바뀐 화면 파일을 알 수 없음";
  for (const f of ui) {
    if (typeof f.patch !== "string") return `바뀐 내용을 볼 수 없음: ${f.filename}`;
    const lines = f.patch.split("\n").filter((l) => /^[+-]/.test(l)).map((l) => l.slice(1)).join("\n");   // 맨 앞 +·-를 떼야 줄 첫 칸의 md:도 보인다
    if (WIDE_ONLY.test(lines)) return `폰 사진에 안 나오는 모양을 바꿈: ${f.filename}`;
    if (PER_PAGE.test(lines)) return `화면마다 다르게 보이는 부분을 바꿈: ${f.filename}`;
  }
  return null;
}
/** 바뀐 파일 중 화면 파일(uiPaths) — 화면 밖으로 옮긴 파일은 옛 이름으로도 본다. */
function changedScreens(changed, impact) {
  const ui = new Set(screenGateFiles([...new Set(changed.flatMap((x) => [x.filename, ...(typeof x.previous_filename === "string" ? [x.previous_filename] : [])]))], impact, true));
  return changed.filter((f) => ui.has(f.filename) || ui.has(f.previous_filename));
}
export function samePhotosVerdict({ head, base, headSha, baseSha, files = [], fileCount = null, impact = null }) {
  const no = (why) => ({ ok: false, why });
  const must = mustLook({ files, fileCount, impact });
  if (must) return no(must);
  if (!head || !base) return no(!head ? "고친 뒤 사진 묶음 없음" : "고치기 전(main) 사진 묶음 없음");
  // 폴더 이름은 커밋 앞 7자뿐이라, 묶음에 적힌 커밋 전체가 기대한 것과 같은지 본다
  if (!headSha || !baseSha || head.sha !== headSha || base.sha !== baseSha) return no("사진 묶음의 커밋이 다름");
  // 비교는 shots(찍은 사진 전부)로 — 갈래에 못 올린 사진·넓은 폭 사진도 들어 있다. 없으면(옛 묶음·너무 많음) 묻는다.
  const ok = (x) => typeof x?.pixels === "string" && HEX64_RE.test(x.pixels);
  if (!Array.isArray(head.shots) || !Array.isArray(base.shots)) return no("사진 비교 목록 없음");
  const hs = head.shots, bs = base.shots;
  if (!hs.length || !bs.length || !(head.files ?? []).length) return no("사진 0장");
  const names = (l) => l.map((f) => f?.name).filter((n) => typeof n === "string").sort();
  const hn = names(hs), bn = names(bs);
  if (hn.length !== hs.length || new Set(hn).size !== hn.length || hn.join("\n") !== bn.join("\n")) return no("사진 목록이 다름(새 화면·없어진 화면)");
  const byName = new Map(bs.map((f) => [f.name, f])), seen = new Map();
  for (const f of hs) {
    const b = byName.get(f.name);
    if (!ok(f) || !ok(b)) return no(`픽셀 지문 없음(빈 화면이거나 못 읽은 사진): ${f.name}`);
    if (f.pixels !== b.pixels) return no(`화면이 다름: ${f.name}`);
    // 다른 화면인데 사진이 같으면(로그인으로 튕김·오류 화면) 그 사진은 화면을 보여 주지 못한 것이다
    const screen = f.name.replace(/-?webkit-?/i, "-").replace(/-?\d{3,4}\.png$/, "");
    if (seen.has(f.pixels) && seen.get(f.pixels) !== screen) return no(`서로 다른 화면의 사진이 같음(제대로 안 찍힘): ${seen.get(f.pixels)}, ${screen}`);
    seen.set(f.pixels, screen);
  }
  const covers = new Set(Array.isArray(head.covers) ? head.covers : []);
  const unseen = changedScreens(files, impact).find((f) => !covers.has(f.filename));
  if (unseen) return no(`바뀐 화면이 사진에 없음: ${unseen.filename}`);
  return { ok: true, why: `사진 ${hs.length}장이 모두 main과 같음`, count: hs.length };
}

/** 2.217.0: '사진이 같아 넘어감' 기록 댓글(계획 Issue). 같은 head에 두 번 쓰지 않게 표식에 커밋을 넣는다. */
export const SAME_MARK = "orch-screen-same:v1";
export const samePhotosMark = (sha) => `<!-- ${SAME_MARK} ${String(sha).toLowerCase()} -->`;
export function samePhotosText({ sha, baseSha, count, files = [] }) {
  return `${samePhotosMark(sha)}\n🖼 **사진이 고치기 전과 같아 확인 없이 넘어갑니다 (엔진 2.217.0)** — 화면 파일(${files.slice(0, 5).map((f) => `\`${f}\``).join(", ")}${files.length > 5 ? ` 외 ${files.length - 5}개` : ""})이 바뀌었지만, 이 커밋(\`${String(sha).slice(0, 7)}\`)의 CI 사진 ${count}장이 고치기 전 main(\`${String(baseSha).slice(0, 7)}\`) 사진과 모든 화면·모든 너비에서 픽셀까지 같아요. 눌러야 나오는 모습(실패 안내·열린 창 등)이나 사진에 찍히지 않은 폭에서만 보이는 부분은 이 비교로는 알 수 없어요. 사진이 하나라도 다르거나, 앞 사진이 없거나, 새 화면이 생기면 지금처럼 확인을 부탁해요. \`${SCREEN_OK}\` 라벨은 붙이지 않았어요.`;
}
