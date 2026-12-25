// Auto mode: when a run stops (status blocked), Codex acts as PM right away instead of waiting for the hourly
// Claude PM check (which cannot run while Claude is usage-limited). When Codex is OFF, limited or writes no decision,
// Claude (Opus) takes the same PM seat in the same workflow (2.14.0) — before, a Codex usage limit meant every stop
// waited for a person.
//   node pm-unblock.mjs prepare  → outputs: skip, reason; writes $RUNNER_TEMP/pm-unblock-prompt.md (context + task)
//   node pm-unblock.mjs publish  → reads .orch/PM_DECISION.json and either appends "[PM 지시]" notes to the plan's
//                                  steps and resumes (orch:go, owner PAT), or leaves a "사람 판단 필요" comment.
// Codex never edits code, .github/ or scripts/orch/ here: its only lever is a note appended to a step's task.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codexOpen } from "./codex-memo.mjs";
import * as C from "./core.mjs";
import { client } from "./github.mjs";
import { replacePlan } from "./plan-revise.mjs";
import { giveGo } from "./work-source.mjs";
import { applyWeeklyLock } from "./weekly-lock.mjs";
import { HUB_REPO } from "./test-switches.mjs"; export { HUB_REPO };
import { outputWriter } from "./gh-output.mjs";

export const RESUME_MARK = "<!-- orch:pm-resume -->";
export const HUMAN_MARK = "<!-- orch:pm -->";
export const MAX_AUTO_RESUMES = 3;
/** PM 자동 재개 댓글 수(엔진 2.105.0: 고치기 2번째 새 반례를 PM 재설계로 앞당길 때 엔진도 같은 셈을 쓴다). 믿을 수 있는 댓글만 넘긴다. */
export const countAutoResumes = (comments) => (comments ?? []).filter((c) => (c.body ?? "").startsWith(RESUME_MARK) && /PM 자동 재개/.test(c.body ?? "")).length;
/** 이번 중단을 PM이 처리했다는 표시(중단 시각으로 묶음). */
export const unblockTag = (blockedAt) => `<!-- pm-unblock:${blockedAt} -->`;

/**
 * 2.193.0: 이번 중단(blockedAt)에 PM이 '사람 판단 필요'로 결론 낸 댓글이 있나 — 믿을 수 있는 작성자(소유자·봇) 것만.
 * 건강검진이 이런 계획은 3시간을 기다리지 않고 바로 알린다(퀀트 #693: 01:35 결론, 3시간 규칙이면 04:33 넘어 알림).
 */
export function pmSaysHuman(comments, blockedAt, owner) {
  if (!blockedAt) return false;
  return C.trustedOnly(comments ?? [], owner).some((c) => {
    const b = String(c.body ?? "");
    return b.startsWith(HUMAN_MARK) && b.includes(unblockTag(blockedAt)) && b.includes("사람 판단 필요");
  });
}

/** 2.193.0: 댓글로 본 '사람 몫' 이유 — PM 결론, 또는 PM 자동 재개를 다 써서(decideUnblock이 댓글 없이 건너뜀) 사람만 남음. 아니면 null.
 * 이번 중단(blockedAt)에 PM 자동 재개 댓글이 이미 있으면 재개가 진행 중(orch:go를 붙인 뒤 시작 전)이라 null — 앞 중단들에서 다 쓴 뒤 새로 멈춘 경우만 사람 몫(#903 검수). */
export function humanReason(comments, blockedAt, owner) {
  if (pmSaysHuman(comments, blockedAt, owner)) return "PM이 사람 판단 필요로 결론";
  const trusted = C.trustedOnly(comments ?? [], owner);
  const resumes = trusted.filter((c) => (c.body ?? "").startsWith(RESUME_MARK) && /PM 자동 재개/.test(c.body ?? ""));
  if (blockedAt && resumes.some((c) => String(c.body ?? "").includes(unblockTag(blockedAt)))) return null;
  const n = countAutoResumes(trusted);
  return n >= MAX_AUTO_RESUMES ? `PM 자동 재개 ${n}번을 다 씀` : null;
}

/**
 * 2.194.0: 이번 중단(blockedAt) 뒤에 달린, 엔진 표식(<!-- …)으로 시작하지 않는 믿을 작성자 댓글이 있으면 그 작성자 이름, 없으면 null.
 * 호출하는 쪽이 trustedOnly로 거른 댓글을 넘긴다. 시각을 모르는 댓글·중단 시각을 모르면 답으로 치지 않는다(예전처럼 자동 PM이 진단).
 */
export function humanAnswer(comments, blockedAt) {
  const at = Date.parse(blockedAt ?? "");
  if (!Number.isFinite(at)) return null;
  const c = (comments ?? []).find((x) => {
    const t = Date.parse(x.created_at ?? "");
    return Number.isFinite(t) && t > at && !/^\s*<!--/.test(String(x.body ?? ""));
  });
  return c ? (c.user?.login ?? "?") : null;
}

/** Should Codex try to unblock this run now? */
export function decideUnblock({ issue, comments, owner, auto, codex, opus = false, gate = null }) {
  comments = C.trustedOnly(comments, owner);   // 2.30.0: 남이 단 '처리함'·'재개' 표시로 멈추게 할 수 없게
  if (!auto) return { skip: true, reason: "자동 모드 꺼짐" };
  if (C.personHeld(issue)) return { skip: true, reason: C.HELD_WHY };   // 2.265.0: publish도 이 판단을 다시 한다(진단하는 사이 사람이 멈춘 것)
  // 상황판 관문(전체 일시정지·주간 사용량 잠금)은 엔진의 다른 AI 호출과 똑같이 PM 진단에도 적용 — 닫혀 있으면 사람 몫.
  if (gate) return { skip: true, reason: `관문 닫힘: ${gate}` };
  if (!codex && !opus) return { skip: true, reason: "Codex·Opus 모두 꺼짐" };
  const st = C.readState(issue.body, issue.number);
  if (!st || st.status !== "blocked") return { skip: true, reason: `중단 상태가 아님 (${st?.status ?? "-"})` };
  if (C.HUMAN_BLOCK_KINDS.includes(st.blockKind)) return { skip: true, reason: ({ final: "최종 PR 문제는 사람이 판단", start: "시작이 세 번 끊긴 계획은 사람이 판단(2.226.0)", ask: "사용자에게 물은 것(2.263.0)" })[st.blockKind] ?? "지워진 통합 브랜치는 사람이 판단(2.100.6)" };
  const parsed = C.parsePlan(issue.body);
  if (!parsed.ok) return { skip: true, reason: `계획 형식 오류: ${parsed.error}` };
  const autoResumes = countAutoResumes(comments);
  if (autoResumes >= MAX_AUTO_RESUMES) return { skip: true, human: humanReason(comments, st.blockedAt ?? st.updatedAt ?? "", owner) != null, reason: `PM AI 가 이 run 을 이미 ${autoResumes}번 재개함 — 사람 판단` };
  const blockedAt = st.blockedAt ?? st.updatedAt ?? "";   // 2.21.0: block()이 남기는 중단 시각, 예전 run은 updatedAt
  if (comments.some((c) => (c.body ?? "").includes(`pm-unblock:${blockedAt}`))) return { skip: true, reason: "이번 중단은 이미 처리함" };
  // 2.194.0: 이번 중단 뒤 사람(또는 사람 대신 PM 세션)이 믿을 수 있는 계정으로 이미 답했으면(엔진 표식 없는 댓글) 자동 PM은 끼어들지 않는다.
  // 퀀트 #595(12-20): PM 세션이 01:48:41에 선택지 ①로 정하고 계획 본문까지 고쳤는데, 2초 뒤 자동 PM이 ②로 정해 [PM 지시]를 붙이고 재개 →
  // 두 지시가 부딪쳐 다시 구현했지만 검수 FAIL·고치기 반복. 같은 중단에 결정은 하나만. publish도 이 판단을 새 댓글로 다시 한다.
  const answered = humanAnswer(comments, blockedAt);
  if (answered) return { skip: true, reason: `이번 중단에 이미 답이 달림(${answered}) — 그 답대로 orch:go로 재개` };
  return { skip: false, state: st, plan: parsed.plan, blockedAt };
}

/** 2.93.3: 이 스텝에 이미 붙은 [PM 지시] 수. 이만큼(NARROW_AT) 쌓였으면 지시를 더 붙이지 말고 범위를 좁힌다. */
export const NARROW_AT = 2;
export const pmNoteCount = (task) => (String(task ?? "").match(/\[PM 지시/g) ?? []).length;

// 2.93.3: 퀀트 #489 Step 2 — 검수가 회차마다 새 셸 반례를 찾았고 PM 자동 재개는 요구만 덧붙여(3번) 4번 떨어진 뒤 6시간 멈췄다.
// 끝없는 반례는 요구를 더할 게 아니라 범위를 정할 일이다. 재발 방지: pm-unblock.test(규칙 문구·쌓였을 때 경고).
export const NARROW_RULE = "- 지적이 회차마다 같은 기능의 새 반례(새 경계 사례)라면 범위가 끝없는 것이다. 요구를 더 붙이지 말고, 잡을 모양을 고정하고 나머지는 \"범위 밖\" 목록으로 적게 하는 지시를 쓴다(검수자는 범위 밖 모양으로 FAIL하지 않는다).";

// 2.105.0: 엔진이 '고치기 2번째도 새 반례'로 멈춘 것(C.REDESIGN_PREFIX)은 같은 방식을 한 번 더 고칠 일이 아니라 방식을 다시 정할 일이다(허브 #668).
export const REDESIGN_RULE = "- **재설계 요청(엔진 2.105.0)**: 멈춘 사유가 '고치기 2번째도 새 반례'면, 같은 방식에 반례 하나를 더 막으라는 지시를 쓰지 않는다. 반례가 계속 나오는 원인(손으로 만든 줄 세우기·상태 기계·추측 규칙 등)을 찾아, 더 단순한 방식(한 곳에서 순서를 정함, 이미 있는 검증된 도구, 범위를 좁힘)과 그 방식에서 지켜야 할 경우 표(순서 A→B·B→A, 실패·시간 초과 등)와 경우마다 테스트를 지시로 쓴다.";

export function unblockPrompt({ repo, plan, state, logs, review }) {
  const notes = pmNoteCount(plan.steps.find((s) => s.id === state.step)?.task);
  return [
    `너는 ${repo} 의 PM 이다. 자동 모드 run 이 멈췄다. 사람 없이 원인을 찾아 다시 돌게 하는 것이 일이다.`,
    "저장소 코드는 고치지 않는다. 결과 파일 하나만 쓴다: `.orch/PM_DECISION.json`.",
    "## 멈춘 상태",
    `- Step ${state.step} · 사유: ${C.oneLine(state.reason ?? "", 1500)}`,
    "## 최근 run 기록 (Issue 댓글)", logs || "(없음)",
    "## 스텝 PR 리뷰 지적", review || "(없음)",
    "## 계획 JSON", JSON.stringify(plan, null, 2).slice(0, 20000),
    "## 판단 방법",
    "- docs/PM_HANDOFF.md 와 docs/ORCH_MANUAL.md 가 있으면 읽는다. 지적·사유에 나온 파일을 실제로 열어 원인을 확인한다.",
    NARROW_RULE,
    String(state.reason ?? "").startsWith(C.REDESIGN_PREFIX) ? REDESIGN_RULE : "",
    notes >= NARROW_AT ? `- 주의: Step ${state.step}에는 이미 [PM 지시]가 ${notes}개 붙어 있다. 새 요구를 더 붙이지 않는다. 범위를 좁히는 지시(잡을 모양 고정, 범위 밖 목록, 앞 지시 중 범위 밖이 된 것은 따르지 않음)를 쓰거나, 좁힐 수 없으면 action 을 human 으로 한다.` : "",
    "- 같은 지적이 반복되거나 지시끼리 충돌하면: 구현 AI 가 다음 시도에서 피할 수 있게 해당 스텝 task 끝에 붙일 짧은 지시를 쓴다(무엇을 하고 무엇을 하지 말지, 근거 파일·줄).",
    "- 완료 기준이 실제로 불가능하면: 그 기준을 어떻게 바꿔야 하는지 지시로 쓴다(기준 자체는 PM 지시로 대신한다).",
    "- 구현 AI 가 할 수 없는 일(파일 반입, 비밀값, 외부 콘솔, .github/·scripts/orch/ 수정, 허용 안 된 명령)이 필요하면 action 을 human 으로 한다.",
    "- 계획 목표를 바꾸거나 스텝을 지우지 않는다. 실데이터·운영 주소를 쓰지 않는다.",
    "## 결과 (반드시 작성)",
    '`.orch/PM_DECISION.json`: {"action":"resume"|"human","cause":"원인 2~3줄","notes":[{"step":2,"text":"[PM 지시] ..."}]}',
    "- resume 이면 notes 가 1개 이상이어야 한다(멈춘 스텝 또는 그 뒤 스텝). human 이면 cause 에 사람이 할 일을 쉬운 말로 쓴다.",
  ].filter(Boolean).join("\n\n");
}

/** Apply the decision to the plan. Returns {ok, plan, error}. Notes are appended to existing steps only. */
export function applyDecision(plan, raw) {
  let d;
  try { d = JSON.parse(C.aiJsonText(raw)); } catch (e) { return { ok: false, error: `결정 파일 파싱 실패: ${e.message}` }; }
  if (!d || !["resume", "human"].includes(d.action)) return { ok: false, error: "action 은 resume 또는 human" };
  const cause = C.oneLine(String(d.cause ?? ""), 1200);
  if (d.action === "human") return { ok: true, action: "human", cause, plan };
  const notes = Array.isArray(d.notes) ? d.notes : [];
  const next = JSON.parse(JSON.stringify(plan));
  // parsePlan이 채운 null(지정 없음)은 원래 계획처럼 키를 빼야 검증·Issue 본문 재작성이 통과한다(#379).
  const dropNull = (o) => { for (const k of ["model", "context", "try"]) if (o[k] === null) delete o[k]; };
  dropNull(next);
  next.steps.forEach(dropNull);
  let applied = 0;
  for (const n of notes) {
    const step = next.steps.find((s) => s.id === Number(n?.step));
    const text = C.oneLine(String(n?.text ?? ""), 1500);
    if (!step || !text) continue;
    const t = text.startsWith("[PM 지시") ? text : `[PM 지시] ${text}`;
    if (!step.task.includes(t)) { step.task = `${step.task} ${t}`; applied++; }
  }
  if (!applied) return { ok: false, error: "적용할 지시가 없음" };
  const v = C.validatePlan(next);
  if (!v.ok) return { ok: false, error: v.error };
  return { ok: true, action: "resume", cause, plan: next, applied };
}

/** 2.193.0: 허브 health.yml이 받는 repository_dispatch 이름. */
export const HEALTH_EVENT = "orch-health";
/**
 * 2.193.0: 허브 health.yml을 한 번 돌린다. 실패는 기록만(알림은 다음 정기 점검이 함). @returns {Promise<boolean>}
 * workflow_dispatch(Actions 쓰기 필요)가 아니라 repository_dispatch(Contents 쓰기)로 — BOT_PAT에는 Actions 쓰기가 없다(docs/BOT_PAT.md, 지킴이도 같은 방식).
 */
export async function tellHub(token, log = () => {}, { mk = client } = {}) {
  if (!token) { log("허브 건강검진 호출 건너뜀(토큰 없음)"); return false; }
  try {
    await mk(token, HUB_REPO).post("/dispatches", { event_type: HEALTH_EVENT, client_payload: { from: String(process.env.GITHUB_REPOSITORY ?? "").slice(0, 100) } });
    log("허브 건강검진을 바로 돌려 주인에게 알림");
    return true;
  } catch (e) { log(`허브 건강검진 호출 실패(다음 정기 점검이 알림): ${e?.status ?? e?.message ?? e}`); return false; }
}

// ---------------------------------------------------------------- CLI

const env = process.env;

const setOutput = outputWriter("pm-unblock");   // 2.152.0: GitHub 출력 쓰기는 gh-output.mjs 한 곳

async function load({ finishing = false } = {}) {
  const gh = client(env.BOT_PAT, env.GITHUB_REPOSITORY);
  const n = Number(env.ISSUE);
  const issue = await gh.get(`/issues/${n}`);
  const owner = String(env.GITHUB_REPOSITORY ?? "").split("/")[0];
  // 2.30.0: 공개 저장소 — 소유자·Actions 봇·Codex 봇 댓글만 PM 프롬프트와 판단에 쓴다(남의 댓글로 [PM 지시]를 심지 못하게)
  const comments = C.trustedOnly(await gh.all(`/issues/${n}/comments?per_page=100`), owner);
  const sw = C.readSwitches(env);
  return { gh, n, issue, owner, comments, d: decideUnblock({ issue, comments, owner, auto: sw.auto, codex: sw.codex, opus: sw.opus, gate: finishing ? C.finishGate(sw) : C.gateReason(sw) }) };   // 2.103.0: publish는 끝난 진단을 주간 잠금으로 버리지 않음
}

async function prepare() {
  const { gh, n, owner, comments, d } = await load();
  if (d.skip) { console.log(`[pm-unblock] skip #${n}: ${d.reason}`); setOutput("skip", "true"); if (d.human) await tellHub(env.BOT_PAT, (m) => console.log(`[pm-unblock] ${m}`)); return; }   // 2.196.0: 자동 재개를 다 쓴 중단도 바로 알림
  const logs = comments.filter((c) => /<!-- orch:/.test(c.body ?? "")).slice(-8).map((c) => `- ${C.oneLine(c.body.replace(/<!--[^>]*-->/g, ""), 600)}`).join("\n");
  let review = "";
  const prNum = d.state.pr;
  if (prNum) {
    const inline = C.trustedOnly(await gh.all(`/pulls/${prNum}/comments?per_page=100`).catch(() => []), owner);
    const issueComments = C.trustedOnly(await gh.all(`/issues/${prNum}/comments?per_page=100`).catch(() => []), owner);
    review = [...inline.map((c) => `- ${c.path}:${c.line ?? c.original_line ?? ""} ${C.oneLine(c.body, 700)}`),
      ...issueComments.filter((c) => /claude-review|REVIEW|FAIL/.test(c.body ?? "")).map((c) => `- ${C.oneLine(c.body, 700)}`)].slice(-10).join("\n");
  }
  const prompt = unblockPrompt({ repo: env.GITHUB_REPOSITORY, plan: d.plan, state: d.state, logs, review });
  fs.writeFileSync(path.join(env.RUNNER_TEMP ?? ".", "pm-unblock-prompt.md"), prompt);
  // Claude fallback reads the same task from the workspace (its Read tool stays inside the checkout).
  fs.mkdirSync(".orch", { recursive: true });
  fs.writeFileSync(path.join(".orch", "pm-unblock-prompt.md"), prompt);
  setOutput("codex", String(await codexOpen(gh, C.readSwitches(env), env)));   // 2.213.0: 한도·로그인 열쇠까지 보고 Codex를 부름(아니면 바로 Opus)
  setOutput("skip", "false");
}

async function publish() {
  const { gh, n, issue, d } = await load({ finishing: true });
  if (d.skip) return console.log(`[pm-unblock] skip #${n} at publish: ${d.reason}`);
  let raw = "";
  try { raw = fs.readFileSync(".orch/PM_DECISION.json", "utf8"); } catch { /* none */ }
  const who = env.PM_BY === "claude" ? "Claude(Opus)" : "Codex";
  const r = raw ? applyDecision(d.plan, raw) : { ok: false, error: "Codex·Claude 모두 결정 파일을 쓰지 못함(한도·오류)" };
  const tag = unblockTag(d.blockedAt);
  if (r.ok && r.action === "resume") {
    const body = replacePlan(issue.body, r.plan);
    if (body) await gh.patch(`/issues/${n}`, { body });
    const note = await gh.post(`/issues/${n}/comments`, { body: `${RESUME_MARK}\n${tag}\n### 🤖 ${who} PM 자동 재개\n${r.cause}\n\n계획에 [PM 지시] ${r.applied}건을 붙이고 재개합니다.` });
    if (!(await giveGo(gh, n))) {   // 2.265.0: 글을 쓰는 사이 사람이 멈춤 — 재개로 남기지 않는다(재개 표시는 자동 재개 횟수와 '이미 처리함'에 센다)
      await gh.patch(`/issues/comments/${note.id}`, { body: `${C.LOG_MARK}\n✋ ${C.HELD_WHY}이라 자동으로 재개하지 않았습니다. ${C.HELD_HOW}.` });
      return;
    }
    return console.log(`[pm-unblock] #${n} resumed with ${r.applied} note(s)`);
  }
  const why = r.ok ? r.cause : `자동으로 풀지 못함: ${r.error}`;
  await gh.post(`/issues/${n}/comments`, { body: `${HUMAN_MARK}\n${tag}\n### 🤖 ${who} PM 점검 — 사람 판단 필요\n${why}` });
  console.log(`[pm-unblock] #${n} needs a person: ${why}`);
  // 2.193.0: 허브 건강검진을 바로 돌려 주인에게 알린다(점검은 3시간마다라 기다리면 최대 3시간+ 늦음). 실패해도 다음 정기 점검이 알림.
  await tellHub(env.BOT_PAT, (m) => console.log(`[pm-unblock] ${m}`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = { prepare, publish }[process.argv[2]];
  if (!cmd) { console.error("usage: pm-unblock.mjs prepare|publish"); process.exit(2); }
  applyWeeklyLock(process.env).then(cmd).catch((e) => { console.error(e); process.exit(1); });   // 2.103.0: 주간 사용량 잠금
}
