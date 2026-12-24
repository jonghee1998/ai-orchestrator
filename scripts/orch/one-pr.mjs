// 마지막 스텝 PR을 그대로 최종 PR로 (엔진 2.252.0). 결정적, AI 호출 없음. main.mjs onPass가 쓴다.
//
// 문제: 마지막 스텝 PR이 검수와 CI를 통과한 뒤, 같은 코드로 최종 PR을 새로 열어 CI를 처음부터 한 번 더 기다렸다
// (12-22~24 계획 50개: 마무리 평균 4.9분). 2.115.0의 'CI 결과 재사용'은 main의 필수 검사가 새 커밋에 아직 없어 GitHub이 405로 막는다.
// 고침: 새 PR을 열지 않고 스텝 PR의 대상 갈래만 main으로 바꾼다. 커밋이 그대로라 이미 통과한 필수 검사도 그대로다(대상 바꾸기는 CI를 다시 부르지 않음).
// 최종 PR CI가 다르게 볼 것이 하나라도 있으면(main이 움직임, 앞 스텝 화면·데이터 검사 등) 예전처럼 새 최종 PR을 열고 CI를 기다린다 — 덜 검사하는 길은 없다.
import { withTestSwitches } from "./test-switches.mjs";
import { decide as screensDecide } from "./screens-needed.mjs";
import { DOCS_NOTICE } from "./ci-reuse.mjs";

/** 켜져 있나(ORCH_ONE_PR, 기본 켬). 읽을 수 없는 값은 끔 — 모르면 예전처럼 최종 PR을 새로 연다. */
export function onePrOn(e = {}) {
  const raw = String(withTestSwitches(e).ORCH_ONE_PR ?? "").trim().toLowerCase();
  return raw === "" || raw === "on" || raw === "true" || raw === "1";
}

/** GitHub PR 본문 상한(65,536자)보다 조금 작게. 넘으면 이 길을 쓰지 않는다. */
export const BODY_MAX = 60000;
const OPEN = "<!-- orch-step-body:v1 -->", CLOSE = "<!-- /orch-step-body -->";
const LIVE = /<!-- orch-run:(\d+):(\d+) -->/g, KEPT = /<!-- orch-was-run:(\d+):(\d+) -->/g;

/** 완공 보고서 아래에 스텝 PR 본문을 접어 남긴다. 스텝 표식은 이름을 바꿔 엔진이 이 PR을 최종 PR로만 읽게 한다. */
export const finalBodyWith = (report, stepBody) =>
  `${report}\n\n${OPEN}\n<details><summary>스텝 PR 본문</summary>\n\n${String(stepBody ?? "").replace(LIVE, "<!-- orch-was-run:$1:$2 -->")}\n\n</details>\n${CLOSE}`;

/** PR 본문에서 스텝 PR 본문만. 최종 PR로 바뀐 것이면 접어 둔 원래 본문(표식도 되돌림), 아니면 그대로. */
export function stepBodyOf(body) {
  const t = String(body ?? ""), a = t.indexOf(OPEN), b = t.lastIndexOf(CLOSE);
  if (a < 0 || b < a) return t;
  return t.slice(a + OPEN.length, b).replace(/^\n<details><summary>스텝 PR 본문<\/summary>\n\n/, "").replace(/\n\n<\/details>\n$/, "").replace(KEPT, "<!-- orch-run:$1:$2 -->");
}

/** main 규칙(/rules/branches/main 답)의 필수 검사 이름. 못 읽었으면 null. */
export function requiredContexts(rules) {
  if (!Array.isArray(rules)) return null;
  return [...new Set(rules.filter((r) => r?.type === "required_status_checks").flatMap((r) => (r.parameters?.required_status_checks ?? []).map((c) => c?.context)).filter(Boolean))];
}

/** 스텝 PR의 문서 검사가 main 대상으로도 통과했나(doc-sync가 남긴 알림). 알림이 없으면 모르는 것이라 false. */
export function docsPassMain(annotations) {
  let out = false;
  for (const a of Array.isArray(annotations) ? annotations : []) {
    if (a?.title !== DOCS_NOTICE) continue;
    try { const j = JSON.parse(String(a.message ?? "")); out = j?.v === 1 && j.main === true; } catch { out = false; }
  }
  return out;
}

/** 'base'가 있어도 괜찮은 줄 셋뿐: 비교할 커밋을 …BASE에 담는 줄, 그것을 엔진 검사 도구의 인자로 넘기는 줄, 받아올 깊이(설명에 base가 적혀 있음). 우리 저장소 넷의 PR 검사가 쓰는 꼴이다. */
const BASE_OK = [
  /^\s*(?:\w+_)?BASE:\s*(?:origin\/\$\{\{\s*github\.base_ref(?:\s*\|\|\s*'main')?\s*\}\}|\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*&&\s*format\('origin\/\{0\}',\s*github\.base_ref\)\s*\|\|\s*github\.event\.before\s*\}\})\s*$/,
  /^\s*(?:-\s+)?(?:run:\s*)?node\s+(?:"\$RUNNER_TEMP\/orch\/[\w-]+\.mjs"|scripts\/orch\/[\w-]+\.mjs)\s+"\$(?:\w+_)?BASE"\s*$/,
  /^\s*fetch-depth:\s*\d+\s*(?:#.*)?$/,
];

/** 안을 아는 액션만: GitHub 공식과 우리 엔진 받기. 저장소 안 액션(`./…`)·불러 쓰는 워크플로·남의 액션은 안에서 대상 갈래를 읽을 수 있다. */
const USES_OK = /^["']?(?:actions\/[\w./-]+|[\w.-]+\/ai-orchestrator\/\.github\/actions\/orch-engine)@/;

/**
 * 대상 갈래에 따라 돌지 말지가 달라질 수 있는 PR 워크플로가 있나. 있으면 스텝 PR의 검사만으로는 모자랄 수 있다.
 * 어떻게 읽는지는 따지지 않고, 아는 꼴이 아니면 모두 다르다고 본다(그러면 예전처럼 최종 PR을 새로 열 뿐이다). `on` 칸에 pull_request가 있는 워크플로에서
 * ① push 바로 아래가 아닌 `branches` ② USES_OK 아닌 `uses` ③ 'base'라는 낱말(대소문자 무관)이나 이벤트 통째(toJSON·GITHUB_EVENT_PATH)가 BASE_OK 아닌 줄에 있음.
 * 지우는 것은 통째로 설명인 줄뿐이다(줄 끝 `#`은 따옴표 안일 수 있다). 못 보는 것: 워크플로가 부르는 스크립트 안에서 GITHUB_BASE_REF를 읽는 것(엔진의 doc-sync는 docsPassMain이 따로 본다).
 */
export function baseFiltered(texts) {
  return (texts ?? []).some((text) => {
    const lines = String(text ?? "").split("\n").filter((l) => l.trim() && !l.trimStart().startsWith("#"));
    const on = lines.findIndex((l) => /^["']?on["']?\s*:/.test(l)), next = lines.findIndex((l, i) => i > on && /^[\w"'-]+\s*:/.test(l));
    const trigger = on < 0 ? lines : lines.slice(on, next < 0 ? lines.length : next);
    if (!/\bpull_request(?:_target)?\b|:\s*\*\w/.test(trigger.join("\n"))) return false;   // `*이름`은 다른 곳의 값을 가져다 쓰는 것이라 모름
    const ind = (l) => l.length - l.trimStart().length;
    const underPush = (i) => { let p = i - 1; while (p >= 0 && ind(trigger[p]) >= ind(trigger[i])) p--; return /^\s*branches(?:-ignore)?\s*:/.test(trigger[i]) && /^\s*push\s*:\s*$/.test(trigger[p] ?? ""); };
    if (trigger.some((l, i) => /\bbranches\b/.test(l) && !underPush(i))) return true;
    return lines.some((l) => {
      const uses = [...l.matchAll(/\buses["']?\s*:\s*([^\s,}]*)/g)].map((m) => m[1]);
      return uses.some((u) => !USES_OK.test(u)) || (/(?:^|[^a-z])base|tojson|event_path/i.test(l) && !BASE_OK.some((re) => re.test(l)));
    });
  });
}

/**
 * 최종 PR(main 대상)의 화면 검사가 스텝 PR의 화면 검사보다 더 볼 것이 있나.
 * files: 계획 전체가 바꾼 파일, last: 마지막 스텝 PR이 바꾼 파일, screensText: main의 화면 검사 코드 글(그 안에 이름이 나오는 파일은 화면 검사가 읽는 것으로 본다).
 */
export function screensSame({ single, files = [], last = [], impact = null, screensText = "" }) {
  const need = (changed) => screensDecide({ changed, skipPaths: impact?.screensSkipPaths, event: "pull_request" }).run;
  const read = files.some((f) => screensText.includes(f.split("/").at(-1)) || f.startsWith("scripts/screens/"));
  if (!need(files) && !read) return true;   // 어느 쪽에서도 화면 검사를 돌지 않는다
  return impact?.screensSameForAnyBase === true && (single || need(last));
}

/**
 * 이 스텝 PR을 그대로 최종 PR로 써도 되나. 하나라도 모르거나 다르면 이유를 준다(null이면 됨).
 * f.checks: 이 커밋의 검사 이름(통과한 것), f.earlier: 앞 스텝 PR들의 검사 이름, f.required: main의 필수 검사, f.covers: core.stepCiCovers 결과(main이 그대로인지·CI 통과).
 */
export function onePrWhyNot(f = {}) {
  if (!f.on) return "스위치 꺼짐";
  if (f.lane != null) return "동시에 진행한 스텝";
  if (f.mockup) return "화면 시안";
  if (f.triedHead) return "이 커밋으로 한 번 해 보고 되돌림";
  if (!["codex", "claude"].includes(f.reviewer)) return "검수 판정이 없는 통과";
  if (f.provisional) return "임시 통과라 최종 PR에서 다시 검수";
  if (!f.autoMerge) return "사람이 반영할 계획";
  if (f.screenGate) return "화면이 바뀌어 사진 확인이 필요";
  if (f.foreign) return "통합 갈래에 검수받지 않은 커밋이 있음";
  if (f.runBehind !== 0) return "스텝 PR이 통합 갈래의 최신이 아님";
  if (!f.covers?.ok) return f.covers?.why ?? "CI를 모름";
  if (f.baseFiltered !== false) return "main 대상 PR에서만 도는 검사가 있을 수 있음";
  if (!f.docs) return "문서 검사가 main 대상으로 통과했는지 모름";
  const gone = (f.earlier ?? []).find((c) => !(f.checks ?? []).includes(c));
  if (gone) return `앞 스텝 PR에서 돈 검사 ${gone}가 이 커밋에 없음`;
  if (!f.screensSame) return "화면 검사가 main 대상 PR에서 더 볼 수 있음";
  if (f.light) return `마지막 스텝 PR은 가벼운 검사만 돎(${f.light})`;
  if (!f.required) return "main의 필수 검사를 못 읽음";
  const miss = f.required.find((c) => !(f.checks ?? []).includes(c));
  if (miss) return `필수 검사 ${miss}가 이 커밋에 없음`;
  if ((f.bodySize ?? 0) > BODY_MAX) return "PR 본문이 너무 김";
  return null;
}

/**
 * 지금 붙어 있는 취소 라벨이 who가 이번 진행(since) 뒤에 붙인 것인가. 마지막으로 떼어진 뒤의 기록만 보니 남이 다시 붙인 라벨은 아니다.
 * 라벨은 보이는데 붙인 기록이 아직 하나도 없으면 취소로 본다(합치기 직전이라 되돌릴 수 없는 쪽을 피한다).
 */
export function cancelLive(events, who, since) {
  const on = (x, event) => x?.event === event && x.label?.name === "orch:cancel", all = events ?? [];
  if (!all.some((x) => on(x, "labeled"))) return true;
  const mine = all.slice(all.findLastIndex((x) => on(x, "unlabeled")) + 1).findLast((x) => on(x, "labeled") && x.actor?.login === who);
  return !!mine && !(Date.parse(mine.created_at) < Date.parse(since ?? ""));
}
