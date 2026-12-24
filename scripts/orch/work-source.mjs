// 2.245.0: 자동 모드가 저절로 시작해도 되는 일인가 — 판단은 이 파일 한 곳.
// 계기(사용자 12-24): "자동모드는 내가 일일히 승인할필요없이 하려고 만든거였는데 왜 일을 알아서 시작부터 하는거지". 로드맵이 끝난 뒤에도 자동 모드가 검수 지적·
// 인수인계·실패 알림에서 일을 골라 계속 시작했다(허브 #991). 승인은 자동으로 두고, 저절로 시작하는 일을 둘로 줄인다:
//   (1) 시킨 일 — 사람이나 사람 대신 PM 대화가 쓴 계획(자동 계획 표시 PLAN_MARK가 없음)
//   (2) 로드맵 일 — 자동 모드가 쓴 계획 중, 적힌 단계(phase)가 docs/roadmap.json에 아직 남아 있고(엔진이 직접 읽음) 감사도 그 단계의 일이라고 본 것
//   2.246.0(사용자 12-24 "지금 하던거 끝나고 새로 시작만 안하면 되는데"): (2)는 사용자가 진행하기로 한 프로젝트만(docs/roadmap.json 맨 위 "auto": "on"). 기본은 꺼짐이라
//   로드맵 일도 새로 쓰지 않고, 시작 전인 것은 닫는다. 이미 시작한 계획은 끝까지 간다.
// 그 밖의 일은 시작하지 않고 아이디어함([idea] Issue, 라벨 orch:found)에 목록으로만 남긴다. 사용자가 고르면 PM이 계획을 새로 써 (1)이 된다.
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

/** 로드맵 일을 저절로 하지 않는 프로젝트(hold)의 로드맵 계획은 시작하지 않고 닫는다. 켜면 자동 모드가 그때의 코드와 로드맵으로 새로 쓴다(오래 기다린 계획이 이미 끝난 단계를 다시 하지 않게). */
export async function closeHeld(gh, n) {
  await gh.post(`/issues/${n}/comments`, { body: "⏸ 로드맵 일은 시키셔야 시작하므로 이 계획은 시작하지 않고 닫습니다. 하시려면 PM에게 말씀해 주시거나, 다시 열고 `orch:go`를 붙여 주세요." });
  await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "not_planned" });
}
const PICKED = "<!-- orch-picked -->";
/** hold인 동안 자동 계획에 붙은 orch:go는 사람이 고른 것이다(엔진은 hold거나 모르면 붙이지 않는다) → 기록해 두고, 차례를 기다리게 되어도 시작한다. 못 적으면 던진다(순찰 G13이 다시). */
export async function notePicked(gh, issue) {
  if (!selfWritten(issue) || (await readAuto(gh)) === "on" || (await wasPicked(gh, issue.number))) return;
  await gh.post(`/issues/${issue.number}/comments`, { body: `▶️ 고르신 계획이라 시킨 일로 보고 끝까지 진행합니다.\n${PICKED}` });
}
export const wasPicked = async (gh, n) => (await gh.all(`/issues/${n}/comments`)).some((c) => String(c.body ?? "").includes(PICKED));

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
      if (now.state !== "open" || C.planStopLabel(now)) return "held";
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
      if (now.state !== "open" || C.planStopLabel(now)) return "held";
      await closeHeld(gh, n);
      return "closed";
    }
  }
  await gh.post(`/issues/${n}/labels`, { labels: [C.LABELS.go] });
  return "started";
}

// ---------------------------------------------------------------- 찾은 일(아이디어함)

/** 겹침 판정용: 기호·띄어쓰기를 뺀 글자만(말만 조금 바뀐 같은 줄을 거른다). */
export const letters = (s) => String(s ?? "").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
const HEAD_RE = /^\[(idea|plan)\]\s*/i;
export const foundKey = (title) => letters(String(title ?? "").replace(HEAD_RE, ""));
/** 라벨 orch:found가 붙은 Issue 전부(닫힌 것 = 하기로 했거나 안 하기로 한 것). */
export const readFound = async (gh) => (await gh.all(`/issues?labels=${encodeURIComponent(FOUND_LABEL)}&state=all`)).filter((i) => !i.pull_request);
export const openFound = (found) => (found ?? []).filter((i) => i.state === "open");

const FOUND_KEYS = [["why", "왜"], ["how", "무엇을 어떻게"]];
/** 계획을 쓰는 AI가 적은 .orch/FOUND.json([{title, why, how}]) → 쓸 수 있는 것만. */
export function parseFound(text) {
  const j = C.parseAiJson(text);
  return (Array.isArray(j) ? j : []).filter((x) => typeof x?.title === "string" && foundKey(x.title))
    .map((x) => ({ title: C.oneLine(x.title.replace(HEAD_RE, ""), 80), ...Object.fromEntries(FOUND_KEYS.map(([k]) => [k, String(x[k] ?? "").trim().slice(0, 1500)])) }))
    .slice(0, FOUND_MAX);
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
  return { title: C.oneLine(String(title ?? "").replace(HEAD_RE, ""), 80), why: `${why}.`, how: [plan?.goal, steps, from ? `써 둔 계획: #${from}` : ""].filter(Boolean).join("\n"), ...(from ? { from } : {}) };
}
// 찾은 일의 글은 AI가 쓴다 — 자동 계획 표시·엔진 표식을 흉내 낸 글이 섞이지 않게 HTML 주석은 지운다.
// 한 번만 지우면 겹쳐 쓴 글("<!<!----")이 지운 뒤 다시 주석이 되므로 더 없을 때까지.
const plainText = (s) => { let t = String(s ?? ""); while (/<!--|-->/.test(t)) t = t.replace(/<!--|-->/g, ""); return t; };
export function foundBody(item) {
  return [
    "자동 모드가 찾은 일입니다. **아직 시작하지 않았고, 저절로 시작하지 않습니다.** 하시려면 PM에게 번호로 말씀해 주세요. 안 하실 거면 '계획 안 함(not planned)'으로 닫아 주세요.",
    ...FOUND_KEYS.filter(([k]) => item[k]).map(([k, name]) => `**${name}**\n${plainText(item[k])}`),
    writeMarker("found", { from: item.from ?? null }),
  ].join("\n\n");
}
/** 찾은 일 하나를 아이디어함에. 같은 계획(from)이나 같은 제목이 이미 있으면(닫힌 것 포함) 새로 만들지 않고 그 번호. */
export async function fileFound(gh, item, found = null) {
  const list = found ?? (await readFound(gh)), key = foundKey(item.title);
  const same = list.find((i) => (item.from && readMarker(i.body, "found")?.from === item.from) || foundKey(i.title) === key);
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
/** 계획 감사에 붙이는 확인: 자동 모드가 쓴 계획일 때만. */
export const roadmapCheck = (phases, phase) => [
  phaseSection(phases),
  `이 계획은 자동 모드가 스스로 썼고, 단계 '${C.oneLine(phase ?? "(없음)", 40)}'의 일이라고 적었다. 자동 모드는 로드맵에 남은 단계의 일만 저절로 시작한다. 결과의 \`in_roadmap\`에 답한다:`,
  "- true: 계획의 목표와 스텝이 그 단계의 설명(위)이나 그 단계를 다루는 문서에 적힌, 아직 안 끝난 일이다. 끝난 단계를 done으로 바꾸고 다음 남은 단계를 이어 가는 것도 true.",
  "- false: 그 단계에 적혀 있지 않은 일이다 — 검수 지적 고치기, 인수인계의 다른 할 일, 실패 알림 고치기, 다듬기를 단계 이름만 빌려 적은 것. 로드맵에 단계를 새로 넣거나 끝난 단계를 다시 여는 스텝이 있어도 false. 확실한 근거를 찾지 못해도 false.",
  "- `in_roadmap`은 verdict와 따로 판단한다. false라는 이유로 REVISE 하거나 지적을 적지 않는다.",
].join("\n");
