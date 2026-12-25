// Claude 로그인 열쇠 알림 (엔진 2.89.0). claude-work가 열쇠를 거절당하면(limit.mjs authFailed) 사람 할 일(orch:human)에
// 새 열쇠를 넣으라는 줄을 한 번 넣는다. 열쇠는 1년짜리지만 만료·취소되면 전에는 '작업 실행 실패'만 남고 할 일이 없었다.
// 다음 Claude 실행이 성공하면 그 줄을 지운다(clearClaudeAuthTodo).
import { HUMAN_LABEL, humanBody, readNextState } from "./plan-next.mjs";
import { humanTodoIssue } from "./reconcile.mjs";

export const CLAUDE_AUTH_KEY = "Claude 로그인 열쇠 다시 넣기";
export const claudeAuthLine = (repo) =>
  `${CLAUDE_AUTH_KEY}: Claude가 이 저장소의 로그인 열쇠(CLAUDE_CODE_OAUTH_TOKEN)를 거절했어요(만료·취소). 컴퓨터에서 \`claude setup-token\`으로 새 값을 만들어 https://github.com/${repo}/settings/secrets/actions 의 CLAUDE_CODE_OAUTH_TOKEN에 넣고, 멈춘 계획에 orch:go를 다시 붙이세요.`;

/** 사람 할 일 본문: need=true면 줄을 (없을 때만) 넣고, false면 체크 안 된 그 줄을 지운다. 바뀐 게 없으면 null.
 *  2.92.2: 사람이 체크해 둔 줄(- [x])이 있으면 humanBody가 같은 글로 보고 새 줄을 안 넣었다 → 그 줄을 체크 안 된 줄로 되돌린다. */
export function claudeAuthBody(prev, { need, repo }) {
  const body = String(prev ?? "");
  const has = body.split("\n").some((l) => l.startsWith(`- [ ] ${CLAUDE_AUTH_KEY}`));
  if (need === has) return null;
  if (need) {
    const ticked = new RegExp(`^- \\[[xX]\\] ${CLAUDE_AUTH_KEY}`);
    if (body.split("\n").some((l) => ticked.test(l))) return body.split("\n").map((l) => ticked.test(l) ? `- [ ] ${claudeAuthLine(repo)}` : l).join("\n");
    return humanBody(body, { todos: [claudeAuthLine(repo)], state: readNextState(body) ?? {} });
  }
  return body.split("\n").filter((l) => !l.startsWith(`- [ ] ${CLAUDE_AUTH_KEY}`)).join("\n");
}

/** gh: github client for the repo. 실패해도 던지지 않는다(알림용). */
export async function noteClaudeAuth(gh, repo, need, log = console.log) {
  try {
    const human = humanTodoIssue(await gh.all(`/issues?labels=${encodeURIComponent(HUMAN_LABEL)}&state=open`));
    if (!human) {
      if (!need) return;
      try { await gh.post("/labels", { name: HUMAN_LABEL, color: "fbca04", description: "자동 모드가 건너뛴 사람 할 일" }); } catch (e) { if (e.status !== 422) throw e; }
      await gh.post("/issues", { title: "사람 할 일 (자동 모드)", body: claudeAuthBody("", { need, repo }), labels: [HUMAN_LABEL] });
      return log("Claude 로그인 열쇠 거절 → 사람 할 일 Issue를 만들고 줄을 넣음");
    }
    const next = claudeAuthBody(human.body, { need, repo });
    if (next !== null) {
      await gh.patch(`/issues/${human.number}`, { body: next });
      log(need ? `Claude 로그인 열쇠 거절 → #${human.number}에 줄 넣음` : `Claude 실행 성공 → #${human.number}에서 열쇠 줄 지움`);
    }
  } catch (e) {
    log(`claude-auth todo failed: ${e.message}`);
  }
}
