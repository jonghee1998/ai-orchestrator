// 2.221.0 [시간]: 다음 계획 미리 쓰기 — 지금 계획의 마지막 스텝이 PR까지 열리면(남은 일은 검수·최종 확인뿐) 다음 자동 계획을 쓰고 감사까지 해 둔다.
// 전에는 지금 계획이 main에 합쳐진 뒤에야 쓰기 시작해, 그 뒤 쓰기(퀀트 중간 6.8분)와 감사(9.5분) 동안 아무것도 구현하지 않았다(12-23 퀀트 계획 10개).
// 미리 쓴 계획은 지금 계획을 after로 적는다. 그래서 (1) 시작은 지금 계획이 끝난 뒤에만 하고, (2) 쓰기·감사·고치기는 지금 계획의 결과가 든 갈래를 보고 한다.
// 지금 계획이 취소되거나 사람 판단 대기로 멈추면 없는 코드를 보고 쓴 계획이 되므로 엔진이 닫고 새로 쓴다(main.mjs dropPrewritten).
import * as C from "./core.mjs";

/** 자동 모드가 쓴 계획 표시. */
export const PLAN_MARK = "<!-- orch:auto-plan -->";
/** 미리 쓴 계획일 수 있는가: 자동 모드가 썼고 먼저 끝나야 하는 계획이 있다. 사람이 쓴 계획의 after는 사람의 판단이라 건드리지 않는다. */
export const prewritten = (issue, plan) => String(issue?.body ?? "").includes(PLAN_MARK) && !!plan?.after?.length;

/**
 * 이 계획이 다음 계획을 미리 써도 될 만큼 끝에 왔나. 통과하지 않은 스텝이 없거나, 하나뿐이고 그 스텝의 PR이 열려 있을 때만.
 * @returns {{number: number, branch: string|null}|null} branch: 아직 통합 갈래에 안 들어간 마지막 스텝의 갈래(없으면 통합 갈래에 다 있음)
 */
export function nearlyDone(issue, nowMs = Date.now()) {
  if (C.runState(issue, nowMs) !== "running" || C.isMockupIssue(issue)) return null;
  const p = C.parsePlan(issue.body), st = C.readState(issue.body, issue.number);
  if (!p.ok || !st) return null;
  const left = p.plan.steps.filter((s) => !st.passed?.[s.id]);
  // 2.252.0: 마지막 스텝 PR을 그대로 최종 PR로 쓰는 중이면(최종 PR이 곧 그 스텝의 PR) 그 스텝은 통합 갈래에 없다 → 스텝 갈래를 본다.
  if (!left.length) return { number: issue.number, branch: st.finalPr && st.finalPr === st.passed[p.plan.steps.at(-1).id] ? C.stepBranch(issue.number, p.plan.steps.at(-1).id, st.attempt ?? 1) : null };
  const at = st.lanes ? st.lanes[left[0].id] : st.step === left[0].id ? st : null;
  return left.length === 1 && Number.isInteger(at?.pr) && ["reviewing", "fixing"].includes(at.status) ? { number: issue.number, branch: C.stepBranch(issue.number, left[0].id, at.attempt ?? 1) } : null;
}

/**
 * 앞 계획의 결과를 볼 갈래와 거기에 아직 없는 스텝. 쓰기·감사·고치기가 모두 이것 하나로 정한다. 통합 갈래도 없으면 null.
 * 마지막 스텝의 갈래는 통합 갈래의 지금 커밋을 담고 있을 때만 쓴다. 같이 돈 스텝(레인)의 갈래는 시작할 때 갈라져, 그 뒤 먼저 합쳐진 스텝의 코드가 없다(#951 검수).
 * 담고 있지 않거나 마지막 스텝을 다시 만드는 중이면 통합 갈래를 보고 빠진 스텝을 글로 알린다.
 * PR은 읽지 않는다 — 계획 감사 워크플로의 토큰에는 PR 읽기 권한이 없어 비공개 저장소에서 403이 난다(갈래 비교는 contents: read면 됨).
 * @returns {{number: number, ref: string, missing: object[]}|null}
 */
export async function lookAt(gh, issue) {
  const number = issue.number, run = C.runBranch(number), step = nearlyDone(issue)?.branch, p = C.parsePlan(issue.body);
  const has = async (ref) => !!(await gh.get(`/git/ref/heads/${ref}`, { allow404: true }));
  if (!p.ok || !(await has(run))) return null;
  // 2.252.0: 마지막 스텝 PR이 곧 최종 PR이면 그 스텝은 통합 갈래에 들어가지 않는다 — 스텝 갈래를 못 볼 때는 빠졌다고 알린다
  const st = C.readState(issue.body, number), passed = st?.passed ?? {}, last = p.plan.steps.at(-1), asFinal = !!st?.finalPr && st.finalPr === passed[last.id];
  if (step) {
    const there = await has(step);
    if (!there && !asFinal) return { number, ref: run, missing: [] };   // 상태를 읽은 뒤 합쳐져 갈래가 지워짐
    if (there && (await gh.get(`/compare/${run}...${step}`))?.behind_by === 0) return { number, ref: step, missing: [] };
  }
  return { number, ref: run, missing: p.plan.steps.filter((s) => !passed[s.id] || (asFinal && s === last)) };
}

/**
 * 감사·고치기가 볼 갈래: 미리 쓴 계획이고 앞 계획이 아직 안 끝났으면 lookAt의 갈래, 아니면 null(워크플로가 받아 둔 main 그대로).
 * GitHub 오류는 그대로 던진다(실행이 실패로 남아 순찰 G7이 다시 부름). 조용히 main을 보지 않는다.
 */
export async function planBase(gh, issue, plan) {
  if (!prewritten(issue, plan)) return null;
  for (const n of plan.after) {
    const it = await gh.get(`/issues/${n}`, { allow404: true });
    const base = it?.state === "open" && !baseLost(it) ? await lookAt(gh, it) : null;
    if (base) return base;
  }
  return null;
}

/** 앞 계획이 끝까지 가지 못했나. 끝났거나 아직 진행 중이면 null, 아니면 이유. 못 읽으면(null Issue) 모르는 것이라 null. */
export function baseLost(issue, nowMs = Date.now()) {
  if (!issue) return null;
  if (C.doneByLabel(issue) || C.readState(issue.body, issue.number)?.status === "done") return null;
  const st = C.runState(issue, nowMs);
  if (st === "parked") return "사람 판단을 기다리며 멈춤";
  return C.QUIT_STATES.includes(st) ? "취소됐거나 끝나지 않고 닫힘" : null;
}

/** 쓰기·감사·고치기 AI에게 알려 줄 말. 앞 계획의 갈래를 보는 것이 아니면 빈 글. */
export const baseNote = (base) => !base ? "" : [
  `## 앞 계획 #${base.number}이 끝나는 중 (이 폴더에 그 결과가 이미 들어 있음)`,
  `- 이 폴더는 main이 아니라 앞 계획의 갈래 \`${base.ref}\`다. ${base.missing?.length ? "앞 계획에서 아래 스텝만 아직 이 폴더에 없다." : "앞 계획의 스텝은 모두 만들어졌고 마지막 확인만 남았다."} **다음 계획은 #${base.number}이 main에 합쳐진 뒤에 시작하므로** 이 폴더의 코드가 main에 있다고 보고 판단한다.`,
  ...(base.missing ?? []).map((s) => `- 아직 없는 스텝 ${s.id} "${s.title}": ${C.oneLine(s.task, 600)} — 이 스텝이 끝난 코드가 있다고 보고 판단하고, 없다는 이유로 지적하지 않는다.`),
  `- 앞 계획 #${base.number}의 일은 이미 된 일이다. 다시 계획하지 않는다. 엔진이 \`after: [${base.number}]\`를 넣어 순서를 지키니 지우지 않는다.`,
].join("\n");

/** 계획 본문의 계획 블록에 after를 더한다(이미 있으면 그대로). 읽을 수 없는 본문이면 그대로. */
export function withAfter(body, n) {
  const p = C.parsePlan(body);
  if (!p.ok || p.plan.after?.includes(n)) return body;
  const raw = JSON.parse(C.planBlockRe().exec(body)[1]);
  return body.replace(C.planBlockRe(), () => "```json\n" + JSON.stringify({ ...raw, after: [...(raw.after ?? []), n] }, null, 2) + "\n```");
}
