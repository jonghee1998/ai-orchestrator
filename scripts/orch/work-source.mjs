// 2.245.0: 자동 모드가 저절로 시작해도 되는 일인가 — 판단은 이 파일 한 곳.
// 계기(사용자 12-24): "자동모드는 내가 일일히 승인할필요없이 하려고 만든거였는데 왜 일을 알아서 시작부터 하는거지". 로드맵이 끝난 뒤에도 자동 모드가 검수 지적·
// 인수인계·실패 알림에서 일을 골라 계속 시작했다(허브 #991). 승인은 자동으로 두고, 저절로 시작하는 일을 둘로 줄인다:
//   (1) 시킨 일 — 사람이나 사람 대신 PM 대화가 쓴 계획(자동 계획 표시 PLAN_MARK가 없음)
//   (2) 로드맵 일 — 자동 모드가 쓴 계획 중, 적힌 단계(phase)가 docs/roadmap.json에 아직 남아 있고(엔진이 직접 읽음) 감사도 그 단계의 일이라고 본 것
//   2.246.0(사용자 12-24 "지금 하던거 끝나고 새로 시작만 안하면 되는데"): (2)는 사용자가 진행하기로 한 프로젝트만(docs/roadmap.json 맨 위 "auto": "on"). 기본은 꺼짐이라
//   로드맵 일도 새로 쓰지 않고, 시작 전인 것은 닫는다. 이미 시작한 계획은 끝까지 간다.
// 그 밖의 일은 시작하지 않고 아이디어함([idea] Issue, 라벨 orch:found)에 목록으로만 남긴다. 사용자가 고르면 PM이 orch:ask를 붙이고 엔진이 계획을 써 (1)이 된다(2.250.0, ask.mjs).
// 엔진이 계획에 시작 라벨을 붙이는 곳(감사 뒤·수정 뒤·순찰 G7)은 모두 startPlan을 거친다(work-source.test가 다른 길이 생기면 실패).
// 사람이 직접 붙인 orch:go는 고른 것이므로 여기서 보지 않는다.
import * as C from "./core.mjs";
import { PLAN_MARK, planBase } from "./prewrite.mjs";
import { writeMarker, readMarker } from "./markers.mjs";

export const FOUND_LABEL = "orch:found";
/** 열린 채 답을 기다리는 '찾은 일'의 상한. 차면 고르거나 닫을 때까지 새로 찾지 않는다(쌓이기만 하고 토큰을 쓰지 않게). */
export const FOUND_MAX = 5;
export const ROADMAP = "docs/roadmap.json";
const LEFT = ["doing", "todo"];

/** 자동 모드가 스스로 쓴 계획인가. */
export const selfWritten = (issue) => String(issue?.body ?? "").includes(PLAN_MARK);

async function readText(gh, ref) {   // 파일이 없으면 null
  const f = await gh.get(`/contents/${ROADMAP}?ref=${encodeURIComponent(ref)}`, { allow404: true });
  if (f && typeof f.content !== "string") throw new Error("내용 없음");
  return f && Buffer.from(f.content, "base64").toString("utf8");
}
const parseRoadmap = (text) => { try { const j = JSON.parse(text); return j && typeof j === "object" && !Array.isArray(j) ? j : null; } catch { return null; } };
/** 이 프로젝트의 로드맵 일을 저절로 해도 되나(맨 위 `auto` 칸): "on"(사용자가 진행하기로 함) · "hold"(칸이 없어도) · null(깨졌거나 모르는 값). */
export function roadmapAuto(text) {
  const raw = parseRoadmap(text);
  return !raw ? null : raw.auto === undefined ? "hold" : ["on", "hold"].includes(raw.auto) ? raw.auto : null;
}
/** 그 값을 GitHub에서: "on" · "hold" · null(못 읽음·모르는 값). 언제나 main의 것 — 앞 계획의 갈래는 값을 바꾸기 전에 갈라졌을 수 있다. 파일이 없으면 "hold". */
export async function readAuto(gh) {
  try { const text = await readText(gh, "main"); return text === null ? "hold" : roadmapAuto(text); } catch { return null; }
}
/** 로드맵 글에서 남은 단계(status가 doing·todo). phases가 없으면 [](남은 단계 없음), 글이 깨졌거나 모양이 다르면 null(모름). */
export function openPhases(text) {
  const raw = parseRoadmap(text);
  if (!raw) return null;
  if (raw.phases === undefined || raw.phases === null) return [];
  if (!Array.isArray(raw.phases)) return null;
  return raw.phases.filter((p) => LEFT.includes(p?.status) && ["string", "number"].includes(typeof p.id))
    .map((p) => ({ id: String(p.id).trim(), title: C.oneLine(p.title, 80), status: p.status, note: C.oneLine(p.note, 600) })).filter((p) => p.id);
}

/**
 * GitHub에서 읽은 남은 단계. 파일이 없으면 [], 못 읽거나 깨졌으면 null.
 * @param ref 앞 계획이 끝나는 중이면 그 갈래(prewrite.lookAt). 갈래가 그새 합쳐져 지워졌으면 main을 본다.
 */
export async function readPhases(gh, ref = "main") {
  try {
    const text = await readText(gh, ref);
    return text !== null ? openPhases(text) : ref === "main" ? [] : await readPhases(gh);
  } catch (e) {
    console.log(`[work-source] 로드맵 읽기 실패 (${e?.status ?? e?.message ?? "오류"})`);
    return null;
  }
}

/**
 * 이 계획을 저절로 시작해도 되나.
 * @param phases openPhases 결과(null = 못 읽음)
 * @param review 마지막 감사(plan-review.previousReviews). 아직 감사 전(계획을 올릴 때)이면 null → 단계만 본다. 시작할 때는 startPlan이 감사의 답까지 확인한다
 * @returns {{ ok: boolean, unknown?: boolean, why: string }} unknown = 모름: 시작도 목록에 옮기기도 하지 않고 다음에 다시 본다
 */
export function mayStart(issue, phases, review = null) {
  if (!selfWritten(issue)) return { ok: true, why: "시킨 일" };
  if (!Array.isArray(phases)) return { ok: false, unknown: true, why: `${ROADMAP}을 읽지 못해 로드맵 일인지 확인할 수 없음` };
  if (!phases.length) return { ok: false, why: "로드맵에 남은 단계가 없음" };
  // 시안은 AI 감사를 거치지 않아 로드맵 일인지 답할 감사가 없다 — 자동 모드가 스스로 만든 시안은 시작하지 않는다
  if (C.isMockupIssue(issue)) return { ok: false, why: "화면 시안은 시키신 것만 시작함" };
  const id = String(C.boardFields(issue.body).phase ?? "").trim(), phase = phases.find((p) => p.id === id);
  if (!phase) return { ok: false, why: id ? `계획에 적힌 로드맵 단계 '${C.oneLine(id, 40)}'이 남은 단계가 아님` : "계획에 로드맵 단계가 적혀 있지 않음" };
  if (review?.inRoadmap === false) return { ok: false, why: `감사가 로드맵 단계 '${phase.id} ${phase.title}'의 남은 일이 아니라고 봄` };
  return { ok: true, why: `로드맵 단계 ${phase.id} ${phase.title}` };
}

/** hold인 프로젝트의 시작 전 자동 계획을 시작하지 않고 닫는다. 나중에 하게 되면 그때의 코드와 로드맵으로 새로 쓴다(오래 기다린 계획이 이미 끝난 단계를 다시 하지 않게). */
export async function closeHeld(gh, n) {
  await gh.post(`/issues/${n}/comments`, { body: `⏸ 로드맵 일은 시키셔야 시작하므로 이 계획은 시작하지 않고 닫습니다. 하시려면 PM에게 말씀해 주시거나, 다시 열고 \`orch:go\`를 붙여 주세요.` });
  await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "not_planned" });
}
/**
 * hold인 프로젝트의 자동 계획에 orch:go가 붙었으면 사람이 고른 것이다(엔진은 on일 때만 붙인다) → 자동 계획 표시를 떼어 그때부터 시킨 일로 다룬다.
 * 그래서 차례·앞 계획·알림을 기다리게 되어도 다른 시킨 일과 똑같이 시작한다. 댓글 표식으로 적지 않는 이유: 공개 저장소라 남도 댓글을 단다.
 * 값을 못 읽었으면(null) 고른 것으로 보지 않는다. @returns 바뀐 Issue(안 바뀌면 그대로). 못 고치면 던진다(순찰 G13이 다시)
 */
export async function asPicked(gh, issue) {
  if (!selfWritten(issue) || (await readAuto(gh)) !== "hold") return issue;
  const body = String((await gh.get(`/issues/${issue.number}`)).body ?? "").replaceAll(PLAN_MARK, "").trimStart();   // 지금 본문에서 — 그 사이 저장된 취소를 옛 본문으로 덮지 않게(2.238.0)
  await gh.patch(`/issues/${issue.number}`, { body });
  console.log(`[work-source] #${issue.number}: 사람이 고른 자동 계획 → 시킨 일`);
  return { ...issue, body };
}

/**
 * 엔진이 계획을 시작시키는 유일한 길: 시작해도 되면 orch:go를 붙이고, 아니면 아이디어함에 옮기고 계획을 닫는다.
 * 모르면(로드맵 못 읽음) 던진다 — 실행이 실패로 남아 순찰 G7이 다시 부른다. 조용히 시작하거나 조용히 멈추지 않는다.
 * @param gh 소유자 토큰 client(엔진은 소유자의 라벨로만 시작)
 * @returns {Promise<"started"|"listed"|"held"|"closed">} held = 그새 사람이 시작·취소·닫음, closed = 로드맵 일을 저절로 하지 않는 프로젝트라 닫음
 */
export async function startPlan(gh, issue, review = null) {
  const n = issue.number;
  if (selfWritten(issue)) {
    const p = C.parsePlan(issue.body), base = p.ok ? await planBase(gh, issue, p.plan) : null;
    let j = mayStart(issue, await readPhases(gh, base?.ref ?? "main"), review);
    if (j.ok && review?.inRoadmap !== true) j = { ok: false, unknown: true, why: "감사가 로드맵 일인지(in_roadmap) 답한 기록이 없음" };
    if (j.unknown) throw new Error(`#${n}: ${j.why} — 시작하지 않음`);
    if (!j.ok) {
      const now = await gh.get(`/issues/${n}`);
      if (C.isCalledOff(now) || C.planStopLabel(now)) return "held";
      const idea = await fileFound(gh, planIdea({ title: issue.title, plan: p.ok ? p.plan : null, why: j.why, from: n }));
      await gh.post(`/issues/${n}/comments`, { body: `📋 시작하지 않고 아이디어함으로 옮겼습니다(#${idea}): ${j.why}. 자동 모드는 시키신 일만 시작합니다(로드맵 일은 진행하기로 하신 프로젝트만).\n\n하시려면 PM에게 말씀해 주세요. 이 계획 그대로면 Issue를 다시 열고 \`orch:go\`를 붙여도 됩니다.` });
      await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "not_planned" });
      console.log(`[work-source] #${n}: ${j.why} → #${idea}`);
      return "listed";
    }
    console.log(`[work-source] #${n}: ${j.why}`);
    const auto = await readAuto(gh);
    if (auto === null) throw new Error(`#${n}: ${ROADMAP}의 auto를 읽지 못함 — 시작하지 않음`);
    if (auto === "hold") {
      const now = await gh.get(`/issues/${n}`);
      if (C.isCalledOff(now) || C.planStopLabel(now)) return "held";
      await closeHeld(gh, n);
      return "closed";
    }
  }
  const now = await gh.get(`/issues/${n}`);
  if (C.isCalledOff(now)) return "held";   // 2.238.0: 그새 취소됐거나 닫힘(취소 라벨만 붙은 때도)
  return (await giveGo(gh, n, [], now)) ? "started" : "held";
}

/**
 * 2.265.0: 엔진(순찰·감사·PM 진단 AI의 결정)이 계획에 시작 라벨 orch:go를 붙이는 한 곳. 붙이기 직전에 다시 읽어, 그새 사람이 멈춰 둔 계획이면 붙이지 않는다.
 * @param now 부른 쪽이 바로 앞에서 읽은 Issue(취소도 같은 읽기로 봄 — 읽기를 하나 더 끼우면 그 사이 취소를 놓친다)
 * @returns {Promise<boolean>} 붙였나
 */
export async function giveGo(gh, n, also = [], now = null) {
  if (C.personHeld(now ?? (await gh.get(`/issues/${n}`)))) { console.log(`[orch] #${n}: ${C.HELD_WHY} — ${C.LABELS.go}를 붙이지 않음`); return false; }
  await gh.post(`/issues/${n}/labels`, { labels: [C.LABELS.go, ...also] }, { retry: true });
  return true;
}

// ---------------------------------------------------------------- 찾은 일(아이디어함)

/** 겹침 판정용: 기호·띄어쓰기를 뺀 글자만(말만 조금 바뀐 같은 줄을 거른다). */
export const letters = (s) => String(s ?? "").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
/** 제목의 앞머리([idea]·[plan], 엔진이 붙이는 '로드맵 N단계:')를 뗀 것. AI가 앞머리를 따라 써도, 같은 일이 다음 할 일과 찾은 일로 따로 올라와도 하나로 본다. */
export const bareTitle = (title) => { let t = String(title ?? "").trim(); for (let was; was !== t;) { was = t; t = t.replace(/^\[(idea|plan)\]\s*/i, "").replace(/^로드맵\s[^:]{1,60}단계\s*:\s*/, ""); } return t; };
export const foundKey = (title) => letters(bareTitle(title));
/** 라벨 orch:found가 붙은 Issue 전부(닫힌 것 = 하기로 했거나 안 하기로 한 것). */
export const readFound = async (gh) => (await gh.all(`/issues?labels=${encodeURIComponent(FOUND_LABEL)}&state=all`)).filter((i) => !i.pull_request);
/**
 * 로드맵의 다음 할 일(2.246.0, 사용자 12-24 "쟤가 자동으로 원래 찾던걸 이제 내가 인지하고 시켜야 작동하는거 아니냐"): 로드맵 일을 저절로 시작하지 않는 프로젝트(hold)는
 * AI가 다음 할 일을 하나 골라 아이디어함에 올리고 사용자는 고르기만 한다. 열린 것은 저장소에 하나, 찾은 일 상한(FOUND_MAX)에 세지 않는다. 제목이 아니라 엔진이 쓴 표식(step)으로 알아본다.
 */
const stepId = (i) => i?.step ?? readMarker(i?.body, "found")?.step ?? null;   // 단계 번호(찾은 일이면 null)
export const isNextStep = (i) => !!stepId(i);
export const nextStep = (item, phase) => ({ ...item, title: `로드맵 ${phase.id}${/단계$/.test(phase.id) ? "" : "단계"}: ${item.title}`, step: phase.id });
/** 상한에 세는 열린 '찾은 일'. */
export const openFound = (found) => (found ?? []).filter((i) => i.state === "open" && !isNextStep(i));
export const openNext = (found) => (found ?? []).filter((i) => i.state === "open" && isNextStep(i));

/**
 * 끝난 계획에 적는 다음 후보(2.248.0, 사용자 12-24 "내가 매번 아이디어함을 볼거같징낳은데"): 로드맵의 다음 할 일 먼저, 찾은 일은 오래된 것부터, 둘까지. 없으면 빈 글.
 * 시작하지 않는다 — PM이 끝났다고 알릴 때 함께 말하고, 사용자가 고르면 계획을 쓴다. 로드맵 일을 이어 하는 프로젝트(auto가 on)와 모를 때는 로드맵 일을 뺀다(엔진이 스스로 이어 함).
 */
export function nextUpText(found, auto) {
  const free = (found ?? []).filter((i) => !C.hasLabel(i, "orch:ask"));   // 이미 시키신 것(계획을 쓰는 중)은 후보가 아니다
  const pick = [auto === "hold" ? openNext(free) : [], openFound(free)].flatMap((l) => l.sort((a, b) => a.number - b.number)).slice(0, 2);
  return pick.length ? ["**다음에 할 만한 일** (저절로 시작하지 않습니다. 골라 주시면 시작합니다)", ...pick.map((i) => `- #${i.number} ${C.oneLine(String(i.title).replace(/^\[idea\]\s*/i, ""), 100)}`)].join("\n") : "";
}

const FOUND_KEYS = [["why", "왜"], ["how", "무엇을 어떻게"]];
/** 계획을 쓰는 AI가 적은 .orch/FOUND.json([{title, why, how}]) → 쓸 수 있는 것만. */
export function parseFound(text) {
  const j = C.parseAiJson(text);
  return (Array.isArray(j) ? j : []).filter((x) => typeof x?.title === "string" && foundKey(x.title))
    .map((x) => ({ title: C.oneLine(bareTitle(x.title), 80), ...Object.fromEntries(FOUND_KEYS.map(([k]) => [k, String(x[k] ?? "").trim().slice(0, 1500)])) }))
    .slice(0, FOUND_MAX);
}
const plainId = (s) => letters(String(s ?? "").replace(/단계|phase/gi, ""));
/**
 * .orch/NEXT_STEP.json({phase, title, why, how}) → 아이디어함에 올릴 항목. 단계는 엔진이 읽은 로드맵의 것만(번호 그대로 → '1단계'·'단계 1 "이름"'처럼 적은 것 → 남은 단계가 하나뿐이면 그것).
 * @returns {{ item: object|null, why: string|null }} why = 글은 있는데 올리지 못하는 이유(글이 없으면 둘 다 null)
 */
export function readNextStep(text, phases) {
  if (!String(text ?? "").trim()) return { item: null, why: null };
  const j = C.parseAiJson(text), [item] = parseFound(JSON.stringify([Array.isArray(j) ? j[0] : j]));
  if (!item) return { item: null, why: "다음 할 일 글(.orch/NEXT_STEP.json)을 읽지 못함" };
  const said = String((Array.isArray(j) ? j[0] : j).phase ?? "").trim(), same = (v) => plainId(v) && plainId(v) === plainId(said);
  const phase = phases.find((p) => p.id === said) ?? phases.find((p) => same(p.id) || same(`${p.id}${p.title}`)) ?? (phases.length === 1 ? phases[0] : null);
  return phase ? { item: nextStep(item, phase), why: null } : { item: null, why: `다음 할 일에 적은 단계('${C.oneLine(said, 30)}')가 남은 단계에 없음` };
}
/** FOUND.json 읽기 → { items, state }: absent(글 없음) · empty(빈 목록 = 찾은 일 없음) · items · broken(글은 있는데 쓸 수 있는 항목이 없음 = 모름). */
export function readFinds(text) {
  if (!String(text ?? "").trim()) return { items: [], state: "absent" };
  const items = parseFound(text), j = C.parseAiJson(text);
  return { items, state: items.length ? "items" : Array.isArray(j) && !j.length ? "empty" : "broken" };
}
/** 쓴 계획을 찾은 일 하나로. from이 있으면 그 Issue 번호(같은 계획을 두 번 올리지 않게). */
export function planIdea({ title, plan, why, from = null }) {
  const steps = (plan?.steps ?? []).map((s, i) => `${i + 1}. ${C.oneLine(s.title, 160)}`).join("\n");
  return { title: C.oneLine(bareTitle(title), 80), why: `${why}.`, how: [plan?.goal, steps, from ? `써 둔 계획: #${from}` : ""].filter(Boolean).join("\n"), ...(from ? { from } : {}) };
}
// 찾은 일의 글은 AI가 쓴다 — 자동 계획 표시·엔진 표식을 흉내 낸 글이 섞이지 않게 HTML 주석은 지운다.
// 한 번만 지우면 겹쳐 쓴 글("<!<!----")이 지운 뒤 다시 주석이 되므로 더 없을 때까지.
const plainText = (s) => { let t = String(s ?? ""); while (/<!--|-->/.test(t)) t = t.replace(/<!--|-->/g, ""); return t; };
export function foundBody(item) {
  return [
    `${item.step ? "로드맵의 다음 할 일입니다." : "자동 모드가 찾은 일입니다."} **아직 시작하지 않았고, 저절로 시작하지 않습니다.** 하시려면 PM에게 번호로 말씀해 주세요. 안 하실 거면 '계획 안 함(not planned)'으로 닫아 주세요.`,
    ...FOUND_KEYS.filter(([k]) => item[k]).map(([k, name]) => `**${name}**\n${plainText(item[k])}`),
    writeMarker("found", { from: item.from ?? null, ...(item.step ? { step: item.step } : {}) }),
  ].join("\n\n");
}
/** 찾은 일 하나를 아이디어함에. 같은 계획(from)이나 같은 제목(둘 다 다음 할 일인데 단계가 다르면 다른 일)이 이미 있으면(닫힌 것 포함) 새로 만들지 않고 그 번호. */
export async function fileFound(gh, item, found = null) {
  const list = found ?? (await readFound(gh)), key = foundKey(item.title);
  const same = list.find((i) => (item.from && readMarker(i.body, "found")?.from === item.from) || (foundKey(i.title) === key && !(item.step && stepId(i) && stepId(i) !== item.step)));
  if (same) return same.number;
  try { await gh.post("/labels", { name: FOUND_LABEL, color: "c2e0c6", description: "자동 모드가 찾은 일(시작 안 함)" }); } catch (e) { if (e.status !== 422) throw e; }
  const made = await gh.post("/issues", { title: `[idea] ${plainText(item.title)}`, body: foundBody(item), labels: [FOUND_LABEL] });
  list.push(made);
  return made.number;
}

// ---------------------------------------------------------------- AI에게 주는 글

/** 남은 단계 목록(엔진이 읽은 것). */
export const phaseSection = (phases) => ["## 로드맵에 남은 단계 (엔진이 docs/roadmap.json에서 읽음)", ...(phases ?? []).map((p) => `- 단계 ${p.id} "${p.title}" (${p.status})${p.note ? `: ${p.note}` : ""}`)].join("\n");
/** 이미 목록에 있는 일. */
export function foundSection(found) {
  if (!found?.length) return "";
  const line = (i) => `- #${i.number} ${C.oneLine(i.title, 120)}${i.state === "open" ? "" : " (닫힘)"}`;
  return ["## 이미 아이디어함에 올린 찾은 일 (다시 적거나 계획하지 않는다. 닫힌 것은 하기로 했거나 안 하기로 한 것)", ...found.slice(0, 40).map(line)].join("\n");
}
export const foundRule = (room = FOUND_MAX) => [
  `- **찾은 일은 목록으로만(2.245.0)**: 로드맵 남은 단계의 일이 아닌 것 — 검수 지적, 인수인계 '다음 할 일', 실패 알림의 원인, 읽다가 본 버그 — 은 계획하지 않는다. \`.orch/FOUND.json\`에 적으면 엔진이 아이디어함에 올리고 사용자가 고른다. 최대 ${room}개, 중요한 것부터.`,
  "  형식: `[{\"title\":\"무엇을 고치는지(60자 안, 쉬운 한국어)\",\"why\":\"왜 문제인지와 근거(파일·줄, 알림 번호)\",\"how\":\"무엇을 어떻게\"}]`. 이미 아이디어함·사람 할 일에 있는 일과 이미 된 일은 적지 않는다.",
].join("\n");
/** hold인 프로젝트에서 로드맵의 다음 할 일 하나를 고르게 하는 지시. */
export const nextStepRule = [
  "- **로드맵의 다음 할 일 하나(2.246.0)**: 위 '로드맵에 남은 단계'에서 PM_HANDOFF.md 의 결정(예: 미룬 일)을 따라 다음에 할 일을 하나 골라 `.orch/NEXT_STEP.json`에 적는다. 사용자가 이것을 고르면 그대로 계획이 된다. 한 번에 할 만한 크기(스텝 2~4개)로, 사람만 할 수 있는 일이나 자료가 쌓이기를 기다려야 하는 일은 고르지 않는다. 이미 아이디어함에 있던 일(닫힌 것 포함)도 고르지 않는다. 고를 것이 없으면 이 파일을 쓰지 않는다.",
  "  형식: `{\"phase\":\"위 목록의 단계 번호\",\"title\":\"무엇을 하는지(60자 안, 쉬운 한국어)\",\"why\":\"왜 지금 이 일인지\",\"how\":\"무엇을 어떻게\"}`. `.orch/FOUND.json`(찾은 일)에는 적지 않는다.",
].join("\n");
/** 계획 감사에 붙이는 확인: 자동 모드가 쓴 계획일 때만. */
export const roadmapCheck = (phases, phase) => [
  phaseSection(phases),
  `이 계획은 자동 모드가 스스로 썼고, 단계 '${C.oneLine(phase ?? "(없음)", 40)}'의 일이라고 적었다. 자동 모드는 로드맵에 남은 단계의 일만 저절로 시작한다. 결과의 \`in_roadmap\`에 답한다:`,
  "- true: 계획의 목표와 스텝이 그 단계의 설명(위)이나 그 단계를 다루는 문서에 적힌, 아직 안 끝난 일이다. 끝난 단계를 done으로 바꾸고 다음 남은 단계를 이어 가는 것도 true.",
  "- false: 그 단계에 적혀 있지 않은 일이다 — 검수 지적 고치기, 인수인계의 다른 할 일, 실패 알림 고치기, 다듬기를 단계 이름만 빌려 적은 것. 로드맵에 단계를 새로 넣거나 끝난 단계를 다시 여는 스텝이 있어도 false. 확실한 근거를 찾지 못해도 false.",
  "- `in_roadmap`은 verdict와 따로 판단한다. false라는 이유로 REVISE 하거나 지적을 적지 않는다.",
].join("\n");
