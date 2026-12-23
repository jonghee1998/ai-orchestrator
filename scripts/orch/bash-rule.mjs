// 2.210.0: 계획·검수 AI에게 셸에서 되는 것과 거절되는 것을 미리 알린다.
// 12-23 하루 기록(시험장 뺌): 거절된 명령이 계획 쓰기 4번에 27번(절반이 gh), 계획 감사 11번에 32번(절반이 python3), PM PR 검수 24번에 62번(절반이 저장소 밖 임시 파일).
// 지시에 목록이 없어 불러 보고 거절당한 뒤에야 다른 길로 갔다. 거절 한 번마다 그때까지 읽은 글 전체를 다시 싣는다.
// 계획 쓰기의 gh는 지시 때문이었다: '최근 닫힌 [plan] Issue와 머지된 PR'을 읽으라면서 볼 길을 주지 않았다 → 엔진이 목록을 만들어 넣는다(plan-next.recentDone).
// 권한을 바꾸지 않는다 — 워크플로 --allowedTools에 이미 있는 것만 적는다(bash-rule.test가 두 곳이 같은지 봄).

/** 계획 쓰기·감사·고치기(engine-plan-next·plan-review·plan-revise)의 Bash 허용 목록. */
export const PLAN_BASH = ["ls", "git log", "mkdir"];
/** PM PR 검수(engine-pm-merge)의 Bash 허용 목록. */
export const PM_REVIEW_BASH = ["git diff", "git log", "git show", "node", "ls", "mkdir"];
/** 스텝 검수(engine-claude-review)의 Bash 허용 목록(2.216.0). 12-23 기록: 17번에 20번 거절, 거의 다 저장소 밖 경로와 `> 파일`. */
export const STEP_REVIEW_BASH = ["git diff", "git log", "git show", "npm test", "npm run", "npx tsc", "node", "pytest", "python -m pytest", "python3", "ls", "mkdir"];
/** 미리 검수(engine-claude-work의 prereview)의 Bash 허용 목록. 스텝 검수 지시를 그대로 쓰지만 목록이 다르다. */
export const PREREVIEW_BASH = ["node", "npm test", "python3", "ls", "cat", "head", "tail", "grep", "wc", "git status", "git diff", "git log", "git show"];
/** Claude Code가 목록과 상관없이 받아 주는 읽기 명령(12-23 기록에서 실제로 통과한 것). */
export const READ_BASH = ["cat", "sed -n", "grep", "head", "tail", "wc", "cut"];
/** 목록 밖이라 거절되는데 자주 부른 것. 그 단계 목록에 있으면 빠진다. */
const OFTEN_REFUSED = ["gh", "python3", "npm", "npx", "node", "cp", "rm"];

const ticks = (l) => l.map((x) => `\`${x}\``).join("·");
/** Claude에게만 넣는다 — Codex는 권한 방식이 달라(-s workspace-write) 여기 적은 거절이 맞지 않는다. */
export function bashRule(allowed) {
  const node = allowed.includes("node");
  return [
    "## 셸 명령 (되는 것만 부른다)",
    `- 되는 것: ${ticks(allowed)}, 읽기 ${ticks(READ_BASH.filter((x) => !allowed.includes(x)))}. 저장소 폴더에서 바로 부른다(\`cd\` 없이).`,
    `- 거절되는 것: ${ticks(OFTEN_REFUSED.filter((x) => !allowed.some((a) => a.split(" ")[0] === x)))}, \`> 파일\`로 쓰기, \`/tmp\` 같은 저장소 밖 경로, \`FOO=1 명령\`처럼 앞에 값을 붙인 명령. 부르지 말고, 거절되면 모양만 바꿔 다시 부르지 않는다.`,
    node ? "- 작은 확인 코드는 `node -e`로 돌리거나, Write로 `.orch/check.mjs`에 쓰고 `node .orch/check.mjs`로 돌린다. 만든 확인용 파일은 지우지 않고 둔다." : "- 파일은 Write로 쓴다. Issue·PR은 이 지시에 적힌 만큼만 볼 수 있다. 더 필요하면 코드와 `docs/`에서 찾는다(`git log`에는 최근 커밋 하나만 있을 수 있다).",
  ].join("\n");
}
