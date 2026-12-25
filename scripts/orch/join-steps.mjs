// 2.249.0 [시간]: 한 줄로 이어지는 작은 스텝을 한 번에 만든다.
// 계기(12-22~24에 끝난 계획 50개): 스텝이 하나인 계획은 가운데값 22분, 둘 이상이면 51분. 스텝 둘 이상 계획 33개 중 27개가 한 줄로 섰고, 스텝마다
// 준비·저장소 읽기·미리 검수·PR·검수·검사를 처음부터 되풀이했다. Sonnet 구현 78번은 지시가 1천 자 늘 때 0.5분 늘었지만 지시와 상관없이 7분이 들었다.
// 언제: 새로 시작할 때 한 번(main.mjs freshStart). 계획 본문의 steps를 합친 것으로 바꿔 쓰므로 그 뒤(지시·검수·상황판·최종 PR)는 원래 한 스텝이던 것과 같다.
// 무엇이 그대로인가: 작업 설명·완료 기준·중단 조건은 한 글자도 빼지 않는다. 검수·미리 검수·CI도 그대로 — 합친 스텝의 PR 하나를 모든 완료 기준으로 본다.
// 합치지 않는 때: 함께 돌 수 있던 스텝이 줄을 서게 될 때, 너무 커질 때(아래 상한), 모델이 다를 때(가벼운 스텝이 작으면 큰 모델 쪽에 붙임), 계획에 "join": false, ORCH_JOIN_STEPS=off.
// 재발 방지: join-steps.test, flow.test 2.249.0.
import * as C from "./core.mjs";
import { withTestSwitches } from "./test-switches.mjs";

/** 합친 스텝의 상한. 글자 수 = 작업 설명 + 완료 기준 + 중단 조건. Opus는 지시 1천 자에 약 3분이라 더 작게(12-22~24 구현 35번). */
export const JOIN_MAX_STEPS = 3, JOIN_MAX_DONE = 30, JOIN_MAX_PATHS = 20;
export const JOIN_MAX_CHARS = Object.freeze({ [C.MODEL_LIGHT]: 12000, [C.MODEL_HEAVY]: 9000 });
/** 가벼운 모델 스텝을 큰 모델 스텝에 붙일 때 그 가벼운 스텝의 글자 수 상한. */
export const JOIN_LIGHT_INTO_HEAVY = 3000;
/** 합친 본문의 상한. GitHub Issue 본문은 65,536자까지이고 엔진 상태도 같이 들어가니 넉넉히 남긴다. */
export const JOIN_MAX_BODY = 58000;

/** 켜져 있나(ORCH_JOIN_STEPS, 기본 켬). 읽을 수 없는 값은 끔 — 모르면 예전처럼 한 스텝씩. */
export function joinOn(e = {}) {
  const raw = String(withTestSwitches(e).ORCH_JOIN_STEPS ?? "").trim().toLowerCase();
  return raw === "" || raw === "on" || raw === "true" || raw === "1";
}

const size = (s) => [s.task, ...s.done_when, ...(s.stop_if ?? [])].reduce((n, x) => n + x.length, 0);
const cut = (t, n) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
const uniq = (xs) => [...new Set(xs)];

/** id → 그 스텝이 (거쳐서라도) 기다리는 스텝 모두. */
function ancestors(nodes) {
  const by = new Map(nodes.map((n) => [n.key, n])), out = new Map();
  const of = (k) => {
    if (!out.has(k)) { const s = new Set(); out.set(k, s); for (const d of by.get(k)?.needs ?? []) { s.add(d); for (const x of of(d)) s.add(x); } }
    return out.get(k);
  };
  for (const n of nodes) of(n.key);
  return out;
}

/** 두 묶음을 합쳤을 때 쓸 모델. 합치면 안 되면 null. */
function joinModel(a, b) {
  if (a.pick === b.pick) return { pick: a.pick, model: a.model === b.model ? a.model : a.pick };
  const [light, heavy] = a.pick === C.MODEL_LIGHT ? [a, b] : [b, a];
  if (light.pick !== C.MODEL_LIGHT || heavy.pick !== C.MODEL_HEAVY || light.chars > JOIN_LIGHT_INTO_HEAVY) return null;
  return { pick: C.MODEL_HEAVY, model: C.MODEL_HEAVY };
}

/**
 * 계획(parsePlan 결과)에서 한 줄로 이어지는 스텝을 합친다. 합칠 것이 없으면 null.
 * a → b를 합치는 조건: b가 (줄인 뒤) a만 기다리고, a를 기다리는 스텝이 b뿐이고, 둘과 앞뒤 관계가 없는 스텝과는 합친 경로도 겹치지 않는다
 * (그래서 함께 돌 수 있던 스텝이 줄을 서게 되지 않는다).
 * @returns {{plan: object, groups: number[][]}|null} groups: 새 스텝마다 원래 스텝 번호
 */
/** all(2.263.0 짧은 길): 상한·모델과 상관없이 모두 하나로. */
export function joinSteps(plan, { all = false } = {}) {
  if (!plan || plan.kind || (plan.steps?.length ?? 0) < 2) return null;
  let nodes = plan.steps.map((s) => ({ key: s.id, ids: [s.id], needs: new Set(C.stepNeeds(s)), chars: size(s), done: s.done_when.length, model: s.model ?? null, pick: C.pickModel(plan, s.id).model, paths: s.paths ?? null }));
  const tryOnce = () => {
    const anc = ancestors(nodes);
    const direct = (n) => [...n.needs].filter((d) => ![...n.needs].some((x) => x !== d && anc.get(x).has(d)));
    for (const b of nodes) {
      const d = direct(b);
      if (d.length !== 1) continue;
      const a = nodes.find((n) => n.key === d[0]);
      if (nodes.some((n) => n !== b && direct(n).includes(a.key))) continue;
      if (a.ids.length + b.ids.length > JOIN_MAX_STEPS || a.done + b.done > JOIN_MAX_DONE) continue;
      const m = joinModel(a, b);
      if (!m || a.chars + b.chars > (JOIN_MAX_CHARS[m.pick] ?? JOIN_MAX_CHARS[C.MODEL_HEAVY])) continue;
      const paths = a.paths && b.paths ? uniq([...a.paths, ...b.paths]) : null;
      if (paths && paths.length > JOIN_MAX_PATHS) continue;
      const side = nodes.filter((n) => n !== a && n !== b && !anc.get(a.key).has(n.key) && !anc.get(n.key).has(b.key));
      if (side.length && (!paths || side.some((n) => !n.paths || C.pathsOverlap(n.paths, paths)))) continue;
      const joined = { key: a.key, ids: [...a.ids, ...b.ids], needs: a.needs, chars: a.chars + b.chars, done: a.done + b.done, paths, ...m };
      nodes = nodes.filter((n) => n !== b).map((n) => (n === a ? joined : { ...n, needs: new Set([...n.needs].map((x) => (x === b.key ? a.key : x))) }));
      return true;
    }
    return false;
  };
  let any = all;
  if (all) nodes = [{ key: 1, ids: nodes.map((n) => n.key), needs: new Set(), pick: C.MODEL_HEAVY, model: C.MODEL_HEAVY, paths: nodes.every((n) => n.paths) ? uniq(nodes.flatMap((n) => n.paths)) : null }];
  else while (tryOnce()) any = true;
  if (!any) return null;

  const groups = nodes.map((n) => n.ids);
  const newId = new Map(groups.flatMap((ids, i) => ids.map((id) => [id, i + 1])));
  const where = (id) => { const g = groups[newId.get(id) - 1]; return `원래 스텝 ${id} = 지금 스텝 ${newId.get(id)}${g.length > 1 ? `의 ${g.indexOf(id) + 1}부` : ""}`; };
  const map = `스텝 번호(엔진이 이어지는 스텝을 합침, 2.249.0): ${plan.steps.map((s) => where(s.id)).join(", ")}. 작업 설명·완료 기준·중단 조건의 '스텝 N'·'Step N'·'앞 스텝'·'다음 스텝'은 원래 번호와 순서로 읽는다.`;
  const by = new Map(plan.steps.map((s) => [s.id, s]));
  const steps = nodes.map((n, i) => {
    const parts = n.ids.map((id) => by.get(id));
    const needs = uniq([...n.needs].map((x) => newId.get(x))).sort((x, y) => x - y);
    const base = { id: i + 1, needs, ...(n.paths ? { paths: n.paths } : {}) };
    if (parts.length === 1) return { ...parts[0], ...base };
    const tag = (k) => (xs) => (xs ?? []).map((x) => `[${k + 1}부] ${x}`);
    return {
      ...base,
      title: cut(parts.map((p) => cut(p.title, 90)).join(" + "), 200),
      task: [`이 스텝은 이어지는 ${parts.length}부로 되어 있다. 1부부터 차례로 모두 만든 뒤 한 번에 마친다(뒤 부가 앞 부의 결과를 쓴다). 완료 기준은 부마다 모두 지킨다. 앞 부가 "바꾸지 않는다"고 한 것을 뒤 부가 바꾸라고 하면 뒤 부가 맞다 — 앞 부의 그 말은 뒤 부를 만들기 전 상태를 가리킨다.`,
        ...parts.map((p, k) => `### ${k + 1}부 (원래 스텝 ${p.id}): ${p.title}\n${p.task}`)].join("\n\n"),
      done_when: parts.flatMap((p, k) => tag(k)(p.done_when)),
      stop_if: parts.flatMap((p, k) => tag(k)(p.stop_if)),
      model: n.model,
    };
  });
  const out = { ...plan, context: [plan.context, map].filter(Boolean).join("\n\n"), steps };
  // 합친 제목·경로 때문에 자동 고르기가 다른 모델을 고르면 합치기 전에 정한 모델로 못박는다.
  for (const [i, s] of steps.entries()) if (C.pickModel(out, s.id).model !== nodes[i].pick) s.model = nodes[i].pick;
  return { plan: out, groups };
}

/**
 * 계획 Issue 본문의 계획 블록을 합친 것으로 바꾼다. 바꾼 블록에는 "join": false를 적어, 취소했다 다시 시작해도 또 합쳐 상한(3스텝)을 넘지 않는다. 합칠 것이 없거나(계획에 "join": false 포함) 바꾼 본문을 다시 읽지 못하면 null — 그때는 원래대로 한 스텝씩.
 */
export function joinBody(body, { short = false } = {}) {
  const p = C.parsePlan(body);
  if (!p.ok) return null;
  const raw = JSON.parse(C.planBlockRe().exec(body)[1]);
  if (raw.join === false && !short) return null;
  const j = joinSteps(p.plan, { all: short }) ?? (short ? { plan: { ...p.plan, steps: [{ ...p.plan.steps[0], model: C.MODEL_HEAVY }] }, groups: [[1]] } : null);
  if (!j) return null;
  // 빈 칸(model null, stop_if [])은 적지 않는다 — 계획 형식 검사가 model: null을 받지 않는다. needs는 []도 뜻이 있어 남긴다.
  const steps = j.plan.steps.map(({ model, stop_if, ...s }) => ({ ...s, ...(stop_if?.length ? { stop_if } : {}), ...(model ? { model } : {}) }));
  const out = body.replace(C.planBlockRe(), () => "```json\n" + JSON.stringify({ ...raw, join: false, ...(short ? { short: true } : {}), context: j.plan.context, steps }, null, 2) + "\n```");
  if (out.length > JOIN_MAX_BODY) return null;
  const back = C.parsePlan(out);
  return back.ok && back.plan.steps.length === steps.length ? { body: out, plan: back.plan, groups: j.groups } : null;
}

/** 시작 글에 붙일 한 줄. */
export const joinedText = (groups) => `🔗 이어지는 스텝을 한 번에 만듭니다(엔진 2.249.0): ${groups.map((g, i) => [g, i + 1]).filter(([g]) => g.length > 1).map(([g, i]) => `원래 스텝 ${g.join("·")} → 스텝 ${i}`).join(", ")}. 작업 설명과 완료 기준은 그대로이고 검수도 그대로 받습니다.`;
