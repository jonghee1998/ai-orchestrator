// 2.143.0 '화면 시안' 계획 종류(kind: "mockup"). 사용자 결정 12-19 (퀀트 채널): "지금 나오는 시안, 데이터 건드릴거 없이 금방 나와야하는거아니야?"
// 시안 = 사용자가 폰 사진으로 보고 고를 화면 모양. 고정 글로 화면만 그리는 한 단계이고, 데이터·로직은 시안 확인 뒤 따로 계획한다.
// 계기: 퀀트 #567(실험실 시안)이 2단계(글 데이터 → 화면) + 지도 파일 수정으로 전체 테스트 + 정식 검수 반복이라 사진까지 40분 넘게 걸림.
//  - 계획 검수: 한 단계가 아니거나, 화면 파일 밖(데이터·테스트·DB·설정)을 바꾸면 자동 검사가 막는다(mockupProblems → lintPlan).
//    문제없으면 AI 감사를 건너뛰고 바로 OK(plan-review.mjs).
//  - 구현: 짧은 시안 지시(mockupPrompt), 경우 표·미리 검수·정식 검수 없음. 금지 문구 검사는 그대로(case-check).
//  - 판정: 화면 파일만 바꿨고 CI(화면 검사·사진)가 통과하면 바로 통과(main.mjs evaluateMockup). 최종 반영은 여전히 orch:screen-ok 뒤.
// 재발 방지: mockup.test.mjs, flow.test.mjs(시안 계획 끝까지).
// core.mjs가 불러 쓰므로 무거운 모듈(doc-sync 등)을 끌어오지 않는다 — 화면 테스트 의존 목록이 넓어지지 않게(허브 점검 U2).
// 2.151.0: '데이터 파일인가'는 data-files.mjs 한 규칙(테스트 고르기와 같은 답). globRe도 거기로 옮기고 여기선 다시 내보낸다.
import { globRe, isDataFile, normPath, pathHit } from "./data-files.mjs";
import { isTestPath, inTestDir } from "./test-files.mjs";   // 2.157.0 테스트 판정 한 규칙
export { globRe };

export const MOCKUP_KIND = "mockup";
/** RUNNER_TEMP 안 표시 파일: 이번 구현 잡이 화면 시안이다(case-check가 경우 표를 요구하지 않음, prereview는 검수 지시가 없어 건너뜀). */
export const MOCKUP_MARK = "orch-mockup";

/** 화면 시안 계획인가. */
export const isMockup = (plan) => plan?.kind === MOCKUP_KIND;

/**
 * 2.151.0 화면 시안만의 추가 규칙: 데이터 파일은 아니지만 **화면 파일도 아닌 것**(데이터라서 막는 게 아님).
 * 테스트(test-files.mjs 규칙: test/·tests/·__tests__/·spec/·e2e/ 폴더, .test.·.spec. 파일), 의존성·설정(package.json·package-lock.json·pyproject.toml·.env*),
 * scripts/ 아래 코드(화면 목록 scripts/screens/ 빼고). 2.143.0~2.149.x에는 이것들이 시안의 예전 데이터 목록 안에 섞여 있었다.
 * 데이터 파일 판단은 isDataFile(data-files.mjs)만 쓴다 — 여기에 데이터 규칙을 다시 적지 않는다(data-files.test 원본 검사).
 */
// 2.157.0: 테스트 부분은 test-files.mjs 한 규칙(테스트 폴더 — 폴더 경로 'tests'·'src/__tests__' 자체 포함 — 또는 테스트 파일). e2e/도 테스트로 막는다.
const NOT_SCREEN_RE = /(^|\/)scripts\/(?!screens\/)|(^|\/)(package(-lock)?\.json|pyproject\.toml|\.env[^/]*)$|\.test\.|\.spec\./i;
export const isNotScreenFile = (p) => { const s = normPath(p); return !!s && (inTestDir(`${s}/`) || isTestPath(s) || NOT_SCREEN_RE.test(s)); };

/** 시안이 바꾸면 안 되는 경로인가: 데이터 파일(공통 규칙) 또는 화면 파일이 아님(시안 규칙). */
export const mockupForbidden = (p, impact = {}) => isDataFile(p, impact) || isNotScreenFile(p);

const globsOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []);
/** 경로(파일 또는 'src/ui/' 같은 폴더 접두)가 glob 목록에 걸리는가(data-files.mjs pathHit과 같은 맞추기). */
const hits = (p, globs) => pathHit(p, globs) !== null;

/** 이 경로가 화면 파일인가(impact-map uiPaths). uiPaths가 없으면 모름 → null. */
export function isUiPath(p, impact = {}) {
  const ui = globsOf(impact?.uiPaths);
  if (!ui.length) return null;
  return hits(p, ui);
}

/**
 * 시안 계획의 자동 검사 지적(lintPlan과 같은 모양). 시안이 아니면 [].
 * @returns {{step:number|null, severity:"high", body:string}[]}
 */
export function mockupProblems(plan, impact = {}) {
  if (!isMockup(plan)) return [];
  const out = [];
  const steps = plan.steps ?? [];
  if (steps.length !== 1) {
    out.push({ step: null, severity: "high", body: `[자동 검사] 화면 시안은 한 단계다(지금 ${steps.length}개). 고정 글로 화면만 그리는 스텝 하나로 합친다 — 글 데이터 파일·계산·연결은 시안을 사용자가 확인한 뒤 별도 계획으로 뺀다(엔진 2.143.0).` });
  }
  for (const s of steps) {
    if (!s.paths?.length) {
      out.push({ step: s.id, severity: "high", body: "[자동 검사] 시안 스텝은 paths에 바꿀 화면 파일(또는 화면 폴더)만 적는다. 엔진이 이 밖의 파일 변경을 막는다." });
      continue;
    }
    const data = s.paths.filter((p) => isDataFile(p, impact));
    if (data.length) out.push({ step: s.id, severity: "high", body: `[자동 검사] 시안은 데이터를 건드리지 않는다: ${data.slice(0, 5).map((p) => `\`${p}\``).join(", ")}는 데이터 파일이다(DB·API·데이터 폴더·데이터 테스트·dataPaths). 화면에 보일 글·숫자는 화면 파일 안에 고정 글로 적는다.` });
    const notScreen = s.paths.filter((p) => !isDataFile(p, impact) && isNotScreenFile(p));
    if (notScreen.length) out.push({ step: s.id, severity: "high", body: `[자동 검사] 시안은 화면 파일만 바꾼다: ${notScreen.slice(0, 5).map((p) => `\`${p}\``).join(", ")}는 테스트·설정·스크립트 파일이라 화면 파일이 아니다.` });
    const notUi = s.paths.filter((p) => !isScreensListPath(p) && !mockupForbidden(p, impact) && isUiPath(p, impact) === false);   // 2.143.3: 화면 목록은 주소 줄 더하기로 허용
    if (notUi.length) out.push({ step: s.id, severity: "high", body: `[자동 검사] 시안은 화면 파일만 바꾼다: ${notUi.slice(0, 5).map((p) => `\`${p}\``).join(", ")}는 \`docs/impact-map.json\`의 uiPaths 밖이다.` });
  }
  return out;
}

/** 2.143.3: 화면 테스트(사진) 폴더 — 새 주소 화면 시안은 여기 화면 목록에 주소 한 줄을 더해야 그 화면이 찍힌다. */
export const SCREENS_LIST_DIR = "scripts/screens/";
export const isScreensListPath = (p) => String(p ?? "").replace(/^\.\//, "").startsWith(SCREENS_LIST_DIR);

/**
 * 2.143.3: 화면 목록 파일 변경이 '주소 줄 더하기'뿐인가(git patch). 지운 줄이 하나라도 있거나, 더한 줄에 따옴표로 싼 '/주소'가 없으면(주석·빈 줄 빼고) 아님.
 * 퀀트 #578: 시안 양식이 화면 파일만 허용해서 새 주소(/lab/preview)를 사진 목록(scripts/screens/routes.mjs)에 넣지 못해 일반 계획으로 돌았다.
 */
export function routeLinesOnly(patch) {
  if (typeof patch !== "string" || !patch) return { ok: false, why: "바뀐 내용(patch)을 못 읽음" };
  const lines = patch.split("\n");
  if (lines.some((l) => l.startsWith("-") && !l.startsWith("---"))) return { ok: false, why: "지운·바꾼 줄이 있음(주소 줄 더하기만 됨)" };
  const added = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1).trim()).filter((l) => l && !l.startsWith("//"));
  if (!added.length) return { ok: false, why: "더한 주소 줄이 없음" };
  const bad = added.find((l) => !/["'`]\/[^"'`\s]*["'`]/.test(l));
  if (bad) return { ok: false, why: `주소가 아닌 줄을 더함: ${bad.slice(0, 80)}` };
  return { ok: true, why: `주소 줄 ${added.length}개 더함` };
}

/**
 * 시안 스텝 PR이 바꾼 파일 중 허용 밖(데이터·테스트·설정이거나 화면 밖)인 것. 엔진이 자동으로 쓰는 파일은 뺀다.
 * uiPaths가 없는 저장소는 스텝 paths 밖도 허용 밖으로 본다. files는 파일 이름 또는 GitHub PR 파일({filename, status, patch}).
 * 2.143.3: 화면 목록 폴더(scripts/screens/)의 기존 파일은 '주소 줄 더하기'뿐이면 허용(새 파일·지우기·다른 변경은 허용 밖).
 */
export function mockupOutside(files, impact = {}, step = {}) {
  const own = (f) => /^\.orch\//.test(f);
  const inPaths = (f) => (step?.paths ?? []).some((p) => f === p || f.startsWith(p.endsWith("/") ? p : `${p}/`) || hits(f, [p]));
  return (files ?? []).filter(Boolean).flatMap((x) => (typeof x === "string" ? [{ filename: x }] : x.previous_filename ? [x, { filename: x.previous_filename, status: "removed" }] : [x]))   // 옮긴 파일의 옛 자리도 본다(2.223.0)
    .filter((x) => x.filename && !own(x.filename)).filter((x) => {
    const f = x.filename;
    if (isScreensListPath(f)) return !(x.status === "modified" && routeLinesOnly(x.patch).ok);
    if (mockupForbidden(f, impact)) return true;
    const ui = isUiPath(f, impact);
    return ui === null ? !inPaths(f) : !ui;
  }).map((x) => x.filename);
}

/** 2.143.3: 화면 목록 파일에서 더한 줄 글자(새 주소가 들어갔는지 볼 때). */
export function addedScreensText(files) {
  return (files ?? []).filter((x) => x && typeof x === "object" && isScreensListPath(x.filename) && typeof x.patch === "string")
    .flatMap((x) => x.patch.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1))).join("\n");
}

/** 계획 쓰기·감사·양식이 같이 보는 한 줄. */
export const MOCKUP_PLAN_RULE = "- **화면 시안(2.143.0)**: 사용자가 '시안'·'화면 먼저 보여 줘'를 요청하면 계획에 `\"kind\": \"mockup\"`을 넣고 **스텝 하나**로 쓴다 — 고정 글(예시 숫자·문구를 화면 파일에 직접)로 화면만 그린다. `paths`는 화면 파일(`docs/impact-map.json` uiPaths)만, 데이터·테스트·DB·설정 파일은 넣지 않는다. 새 주소 화면이면 사진 목록(`scripts/screens/`의 화면 목록 파일)도 paths에 넣고 그 주소 한 줄만 더한다(지우기·다른 줄 고치기는 막힘). 시안 계획은 데이터 검사·전체 테스트·정식 검수 없이 화면 검사(사파리 390·360, 크롬 390)와 폰 사진만 돌아 빨리 나오고, 사용자가 사진을 보고 `orch:screen-ok`를 붙여야 반영된다. 데이터 연결은 시안 확인 뒤 보통 계획으로.";

/** 시안 구현 지시(보통 구현 지시보다 짧음: 경우 표·전체 테스트·자기 검수 절차 없음). */
export function mockupRules(step, { wording = "", shellOne = "" } = {}) {
  return [
    "## 시안 규칙 (엔진 2.143.0 — 이것이 전부다)",
    "- 이 일은 **화면 시안**이다. 사용자가 폰 사진으로 보고 모양을 고른다. 데이터·계산·API·DB 연결은 만들지 않는다.",
    "- 화면에 보일 숫자·문구는 화면 파일 안에 **고정 글**로 직접 적는다. 데이터 파일·테스트·DB·설정 파일은 읽을 필요도 바꿀 필요도 없다.",
    `- 바꿀 수 있는 파일: ${(step.paths ?? []).map((p) => `\`${p}\``).join(", ") || "(paths 없음)"} 안의 화면 파일뿐. 다른 파일이 꼭 필요하면 멈추고 \`.orch/BLOCKED.md\`에 적는다(엔진이 화면 밖 변경은 통과시키지 않는다).`,
    "- 새 주소 화면(새 page 파일)이면 사진 목록(`scripts/screens/`의 화면 목록 파일, 예 routes.mjs)에 그 주소 한 줄만 더한다 — 지우거나 다른 줄을 고치면 엔진이 통과시키지 않고, 줄이 없으면 그 화면이 사진에 안 찍혀 통과시키지 않는다.",
    "- `.claude/skills/impeccable/SKILL.md`가 있으면 먼저 읽고 따른다(디자인 규칙).",
    "- 끝내기 전에 검증 명령 **하나만** 돌린다: 타입 검사나 빌드(`npm run typecheck`·`npm run build`·`npx tsc --noEmit` 중 저장소에 있는 것). 전체 테스트·데이터 테스트는 돌리지 않는다. 폰 사진(사파리 390·360, 크롬 390)은 CI가 찍는다.",
    "- 경우 표(`.orch/CASES.md`)·새 테스트는 만들지 않는다.",
    wording,
    "- `.github/`·`scripts/orch/`·`.claude/`는 고치지 않는다. git push·브랜치·PR은 하지 않는다(오케스트레이터가 한다).",
    shellOne,
    "- 끝나면 `.orch/SUMMARY.md`에 `## 변경 요약`(2~3줄: 어떤 화면을 어떤 모양으로)과 `## 완료 기준 확인`(done_when별 ✅/❌, 돌린 검증 명령과 결과)을 쓴다.",
  ].filter(Boolean);
}

/**
 * 2.143.3: 한 단계 시안의 최종 PR은 스텝 PR이 찍은 사진을 그대로 보여 준다 — 같은 코드를 다시 검사·촬영하던 약 1분 30초(시험장 #879)를 아낀다.
 * 처음 검사 뒤 코드가 바뀌었으면(트리 다름·main 앞서감·스텝 밖 커밋) 쓰지 않고 최종 PR 자기 사진을 기다린다.
 * @returns {{ok:boolean, why:string}}
 */
export function mockupPhotoReuse({ stepCount, covered, behindBy, stepTree, finalTree, stepChecks, exclude = [] } = {}) {
  if (stepCount !== 1) return { ok: false, why: `스텝 ${stepCount ?? "?"}개(시안은 한 단계만 재사용)` };
  if (!covered) return { ok: false, why: "최종 PR에 스텝 합치기 말고 다른 커밋이 있음" };
  if (behindBy !== 0) return { ok: false, why: `main이 ${behindBy ?? "?"}커밋 앞서감` };
  if (!stepTree || !finalTree || stepTree !== finalTree) return { ok: false, why: "스텝 PR과 최종 PR의 코드(트리)가 다름" };
  const base = (name) => String(name ?? "").replace(/^.* \/ /, "");
  const own = (stepChecks ?? []).filter((r) => !exclude.includes(base(r.name)));
  if (!own.length) return { ok: false, why: "스텝 PR 검사 없음" };
  const done = (r) => r.status === "completed" || (!!r.conclusion && !!r.completed_at);
  const ok = (r) => done(r) && ["success", "neutral", "skipped"].includes(r.conclusion);
  if (!own.every(ok)) return { ok: false, why: "스텝 PR 검사가 모두 통과한 상태가 아님" };
  if (!own.some((r) => /^screens$/i.test(base(r.name)))) return { ok: false, why: "스텝 PR에 화면 검사(screens)가 없음" };
  return { ok: true, why: "한 단계 시안: 최종 PR과 같은 코드를 스텝 PR 화면 검사가 이미 찍음" };
}
