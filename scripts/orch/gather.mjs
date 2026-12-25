// 여러 단계 계획: 단계는 나눠 쓰고, 검수·CI·마무리는 모아서 한 번 (엔진 2.259.0). 결정적, AI 호출 없음. main.mjs openStepPR·evaluatePR·onPass가 쓴다.
//
// 문제: 스텝마다 정식 검수와 CI를 기다린 뒤에야 다음 스텝을 쓰기 시작하고, 끝에 최종 PR의 CI를 또 기다렸다(12-24 두 단계 계획 38.6분 중 검수·CI·마무리 14분).
// 고침: 마지막이 아닌 스텝은 PR을 열자마자 통합 갈래에 넣고 바로 다음 스텝을 쓴다('모음', 임시 통과). 마지막 스텝의 PR에서 모은 스텝 전부를 정식 검수 한 번과 CI 한 번으로 본다.
// 검수를 빼지 않는다: 모은 것이 있으면 다음에 검수하는 스텝 PR이 언제나 함께 본다. 그 PR이 판정 없이 합쳐진 때처럼 그러고도 못 본 것은 임시 통과(provisional)로 남아, 예전의 최종 PR 재검수(evaluateRecheck)를 거쳐야 반영된다.
// 상한의 근거(12-25, 지난 퀀트 계획 셋을 모아 다시 검수): 더한 줄 910·1,548·2,763에서 예전 지적 8개 중 7개를 다시 찾고 새 문제 7개를 더 찾았다.
import * as C from "./core.mjs";
import { withTestSwitches } from "./test-switches.mjs";
import { SHA_RE } from "./ci-reuse.mjs";

/** 검수 없이 먼저 모아 둘 수 있는 더한 줄 수의 합. 넘으면 그 스텝에서 여태 모은 것까지 검수한다. */
export const GATHER_MAX = 1500;

/** 켜져 있나(ORCH_GATHER, 기본 켬). 읽을 수 없는 값은 끔 — 모르면 예전처럼 스텝마다 검수한다. */
export function gatherOn(e = {}) {
  const raw = String(withTestSwitches(e).ORCH_GATHER ?? "").trim().toLowerCase();
  return raw === "" || raw === "on" || raw === "true" || raw === "1";
}

/** 모아 두었고 아직 검수받지 않은 스텝 번호들(차례대로). */
export const gathered = (stepInfo) => Object.entries(stepInfo ?? {}).filter(([, i]) => i?.provisional && i.reviewer === "gathered").map(([k]) => Number(k)).sort((a, b) => a - b);

/**
 * 이 계획에 모아서 넣은 스텝이 하나라도 있었나 — 그 뒤 함께 검수받았거나 최종 재검수를 통과한 것까지. 그 스텝은 자기 PR에서 CI도 Codex 앱 검수도 받지 않았으므로, '스텝마다 이미 받았다'를
 * 근거로 최종 PR에서 아끼는 것(CI 재사용, 앱을 안 기다림, 마지막 스텝만 재검수, 마지막 스텝만 고침)은 모두 이 답이 false일 때만 한다(#1017 일곱 번째 검수).
 */
export const everGathered = (stepInfo) => Object.values(stepInfo ?? {}).some((i) => i?.gathered || i?.reviewer === "gathered" || i?.recheckedFrom === "gathered");

/**
 * 스텝 PR을 어떻게 할까.
 * lines: 이 스텝이 더한 줄 수(모르면 null). attempt: 몇 번째로 만드는가 — 다시 만드는 스텝은 앞에서 문제가 있었으니 모으지 않고 바로 검수한다.
 * @returns {{gather: boolean, group: number[]|null}} gather: 검수 없이 통합 갈래에 넣고 다음 스텝으로. group: 이 PR에서 함께 검수할 스텝(이 스텝 포함), 없으면 이 스텝만.
 */
export function gatherPlan({ on, steps, step, stepInfo = {}, lines = null, lane = null, mockup = false, attempt = 1 }) {
  const no = { gather: false, group: null };
  if (lane != null || mockup) return no;
  const before = gathered(stepInfo), known = Number.isFinite(lines) && before.every((k) => Number.isFinite(stepInfo[k].lines));
  const sum = known ? before.reduce((n, k) => n + stepInfo[k].lines, lines) : null;
  if (on && step !== steps.at(-1).id && attempt === 1 && known && sum <= GATHER_MAX) return { gather: true, group: null };
  // 모은 것이 있으면 언제나 여기서 함께 검수한다: 스위치를 그새 껐어도, 이 스텝이 커도, 줄 수를 몰라도. 최종 PR의 재검수로 미루는 길을 남기지 않는다(그 길에서 #1017 지적이 되풀이됐다)
  return before.length ? { gather: false, group: [...before, step] } : no;
}

/** 구현 준비(prepare)가 미리 검수 관문(prereview gate)에 넘기는 판단 자료 파일 이름(RUNNER_TEMP 안). */
export const PRE_FILE = "gather-pre.json";
/**
 * 2.261.0: 올리기 전 미리 검수도 정식 검수와 같은 자리에서 한 번. 구현이 끝난 뒤에야 줄 수를 알아 관문이 정한다. data가 없으면(모으지 않는 계획·못 읽음) 예전처럼 이 스텝만 본다.
 * @param data 준비가 적은 것: gatherPlan의 자료 + start(main과 갈라진 커밋)
 * @param lines 이 스텝이 더한 줄 수
 * @returns {{skip: boolean, group: number[]|null, start: string|null}} skip: 뒤 스텝과 모아 미리 검수. group·start: 이 스텝들을 start부터 함께 본다
 */
export function gatherPre(data, lines) {
  if (!data || !Array.isArray(data.steps) || !data.steps.length || !SHA_RE.test(String(data.start ?? ""))) return { skip: false, group: null, start: null };
  const { gather, group } = gatherPlan({ ...data, lines });
  return { skip: gather, group, start: group ? data.start : null };
}

const uniq = (xs) => [...new Set(xs)];

/**
 * 모아 검수하는 동안의 계획 보기: 지금 스텝을, 모은 스텝들의 지시·완료 기준·경로를 모두 더한 것으로 바꾼다. 검수·고치기 지시가 그대로 이 보기를 읽는다.
 * 스텝 수와 번호는 그대로다. 새로 만드는 중(implementing)에는 그 스텝만 만들어야 하므로 바꾸지 않는다.
 */
export function groupView(plan, st) {
  const ids = st?.group;
  if (!plan || !Array.isArray(ids) || ids.length < 2 || st.status === "implementing" || !ids.includes(st.step)) return plan;
  const parts = ids.map((id) => plan.steps.find((s) => s.id === id));
  if (parts.some((p) => !p)) return plan;
  const tag = (key) => parts.flatMap((p) => (p[key] ?? []).map((x) => `[스텝 ${p.id}] ${x}`));
  const others = plan.steps.filter((s) => s.id < st.step && !ids.includes(s.id) && st.stepInfo?.[s.id] && !st.stepInfo[s.id].provisional).map((s) => s.id);   // 임시 통과는 아직 검수받지 않은 것
  // 고치기 모델: 스텝에 적은 큰 모델이 있으면 그 이름 그대로, 모두 적었으면 마지막 것, 아니면 비워 두어 평소 규칙(계획에 적은 모델·위험도)대로 고른다. 위험도(risk)는 적지 않은 스텝 가운데 하나라도 위험하면 위험
  const named = parts.map((p) => p.model).filter(Boolean), model = named.find((m) => C.isHeavy(m)) ?? (named.length === parts.length ? named.at(-1) : null), risk = parts.filter((p) => !p.model).map(C.riskOf).find(Boolean);
  const { paths, model: _, ...last } = parts.at(-1);
  const one = {
    ...last,
    title: parts.map((p) => p.title).join(" + "),
    task: [`스텝 ${ids.join("·")}은 차례로 따로 만들었고 검수는 여기서 한 번에 한다. 아래 지시와 완료 기준을 모두 본다. 앞 스텝이 "바꾸지 않는다"고 한 것을 뒤 스텝이 바꾸라고 하면 뒤 스텝이 맞다.`
      + ` 앞 스텝의 요약과 경우 표는 \`git log origin/main..HEAD\`의 '[run' 커밋 메시지에 있다.${others.length ? ` 스텝 ${others.join("·")}은 이미 검수를 통과했으니, 그 변경은 이 스텝들과 부딪히는지만 본다.` : ""}`,
      ...parts.map((p) => `### 스텝 ${p.id}: ${p.title}\n${p.task}`)].join("\n\n"),
    done_when: tag("done_when"),
    stop_if: tag("stop_if"),
    ...(parts.every((p) => p.paths) ? { paths: uniq(parts.flatMap((p) => p.paths)) } : {}),
    ...(model ? { model } : {}), ...(risk ? { risk } : {}),
  };
  return { ...plan, steps: plan.steps.map((s) => (s.id === st.step ? one : s)) };
}

/**
 * 이 스텝 PR 하나로 계획을 끝내도 되는가: 단계가 하나이거나, 모은 스텝을 여기서 함께 검수하고 나머지 스텝도 모두 검수를 통과했다.
 * 모아 검수하지 않는 여러 단계 계획은 아니다 — PR에는 앞 스텝의 변경도 보이는데 검수 지시에는 이 스텝만 있어, 범위 밖이라고 돌려보낼 수 있다.
 */
export const coversPlan = (steps, st) => (steps?.length === 1 || !!st.group?.includes(st.step)) && steps.every((s) => s.id === st.step || (st.passed?.[s.id] && (!st.stepInfo?.[s.id]?.provisional || (st.group ?? []).includes(s.id))));
