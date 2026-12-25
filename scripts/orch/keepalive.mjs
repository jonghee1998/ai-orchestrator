// Codex 로그인 지킴이 (엔진 2.16.0, docs/IMPROVE_2026-12.md PR2 4번).
// codex-keepalive.yml이 일주일에 두 번 암호화된 Codex 로그인 캐시를 꺼내 본다. GitHub은 7일 동안 안 쓴 캐시를 지우므로
// 꺼내 보는 것만으로 로그인이 살아 있고, 없거나 풀리지 않으면 사람 할 일(orch:human Issue)에 다시 로그인하라는 줄을 넣는다.
// 다시 살아나면 그 줄을 지운다. 사람 할 일 Issue의 자동 모드 상태 표식(orch-next)은 건드리지 않는다.
//   STATUS=ok|missing|bad node keepalive.mjs
import { pathToFileURL } from "node:url";
import { client } from "./github.mjs";
import { HUMAN_LABEL, humanBody, readNextState } from "./plan-next.mjs";
import { humanTodoIssue } from "./reconcile.mjs";

export const TODO_KEY = "Codex 로그인 필요";
export const todoLine = (repo) => `${TODO_KEY}: 저장된 로그인이 없거나 풀리지 않아요. https://github.com/${repo}/actions/workflows/codex-login.yml 에서 Run workflow로 다시 로그인하세요.`;

/** 사람 할 일 본문을 고친다. need=true면 줄을 (없을 때만) 넣고, false면 체크 안 된 그 줄을 지운다. 바뀐 게 없으면 null.
 *  2.92.2: 사람이 체크해 둔 줄(- [x])이 있으면 humanBody가 같은 글로 보고 새 줄을 안 넣었다 → 그 줄을 체크 안 된 줄로 되돌린다. */
export function keepaliveBody(prev, { need, repo }) {
  const body = String(prev ?? "");
  const has = body.split("\n").some((l) => l.startsWith(`- [ ] ${TODO_KEY}`));
  if (need === has) return null;
  if (need) {
    const ticked = new RegExp(`^- \\[[xX]\\] ${TODO_KEY}`);
    if (body.split("\n").some((l) => ticked.test(l))) return body.split("\n").map((l) => ticked.test(l) ? `- [ ] ${todoLine(repo)}` : l).join("\n");
    return humanBody(body, { todos: [todoLine(repo)], state: readNextState(body) ?? {} });
  }
  return body.split("\n").filter((l) => !l.startsWith(`- [ ] ${TODO_KEY}`)).join("\n");
}

async function main() {
  const env = process.env;
  const status = env.STATUS ?? "";
  if (!["ok", "missing", "bad"].includes(status)) throw new Error(`STATUS는 ok|missing|bad: ${status}`);
  const repo = env.GITHUB_REPOSITORY;
  const gh = client(env.BOT_PAT || env.GITHUB_TOKEN, repo);
  const need = status !== "ok";
  const human = humanTodoIssue(await gh.all(`/issues?labels=${encodeURIComponent(HUMAN_LABEL)}&state=open`));
  if (!human) {
    if (!need) return console.log("[keepalive] Codex 로그인 살아 있음");
    try { await gh.post("/labels", { name: HUMAN_LABEL, color: "fbca04", description: "자동 모드가 건너뛴 사람 할 일" }); } catch (e) { if (e.status !== 422) throw e; }
    await gh.post("/issues", { title: "사람 할 일 (자동 모드)", body: keepaliveBody("", { need, repo }), labels: [HUMAN_LABEL] });
    return console.log(`[keepalive] Codex 로그인 ${status} → 사람 할 일 Issue를 만들고 다시 로그인 줄을 넣음`);
  }
  const next = keepaliveBody(human.body, { need, repo });
  if (next !== null) await gh.patch(`/issues/${human.number}`, { body: next });
  console.log(`[keepalive] Codex 로그인 ${status}${next === null ? " (사람 할 일 그대로)" : need ? ` → #${human.number}에 다시 로그인 줄 넣음` : ` → #${human.number}에서 다시 로그인 줄 지움`}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(e); process.exit(1); });
