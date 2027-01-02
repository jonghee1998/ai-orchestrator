// 올리는 자리: 만든 것을 지금 main 위에 얹고, 한 번 더 걸러 PR로 낸다.
import fs from "node:fs";
import path from "node:path";
import { github } from "./gh.mjs";
import { OUT, pay } from "./meter.mjs";
import { few, goOn, passed, say, take } from "./next.mjs";
import { gate, git, lay, raise, readJson, restore } from "./gate.mjs";
import { remember } from "./switches.mjs";
import { ADDED, scan } from "./secrets.mjs";
import { LABEL, ask, branchOf, did, mark, note, saveState, unmake } from "./state.mjs";
import { n, owner, out, load, answersOf, remake, toReview } from "./seat.mjs";

const env = process.env;
/** 새 컴퓨터에서 다시 걸러 올린다. 만든 AI가 돌던 자리에는 GitHub 쓰기 토큰이 없다. */
export async function publish() {
  const gh = github(), at = await load(gh, env.PHASE === "check" ? "recheck" : "publish"), { card, state: s, stopped } = at;   // 내보내는 값(go) 없이 끝나면 뒤 자리는 돌지 않는다
  if (stopped || !s) return;
  if (env.PHASE === "check") return await remake(gh, at, s) ? null : out({ go: true, review: toReview(card, s) });
  const r = readJson(path.join(OUT, "result.json")); await remember(gh, pay(s));
  if (r?.more) s.more = r.more;
  if (r?.spec) s.spec = r.spec;   // 도중에 끊겨도: 더한 예가 남는다
  const done = readJson(path.join(OUT, "done.json")) ?? {}, patch = path.join(OUT, "work.patch"), before = answersOf(card, s);
  const base = git(["rev-parse", "HEAD"]).trim(), commit = () => git(["-c", "user.name=orch-bot", "-c", "user.email=orch-bot@users.noreply.github.com", "commit", "-q", "-m", `${card.title} (#${n})`]);
  let both = [];
  if (fs.existsSync(patch) && fs.statSync(patch).size) {   // 만든 자리에서 커밋 하나로 묶어, 언제나 지금 main 위에 올린다
    git(["checkout", "-q", "--detach", r.base]); git(["apply", "--index", "--binary", patch]); commit();
    const made = git(["rev-parse", "HEAD"]).trim();
    git(["checkout", "-q", "--detach", base]); both = lay(made);   // 겹치면 표시가 든 채로 올린다: 옛 main 위의 것을 올리면 그사이 main의 워크플로가 바뀌었을 때 GitHub가 거절한다
  }
  const g = gate({ card, answers: before, agreed: raise(card.answers, { answers: s.ok.rise }), done: { ...done, answers: r?.answers ?? done.answers }, base, tests: false });
  restore(base, g.outside);
  const hits = scan(git([...ADDED, "--cached", base]));
  if (hits.length) return ask(gh, n, s, "stop", `비밀값이나 개인정보처럼 보이는 것이 있어 올리지 않았어요: ${hitWords(hits)}`, LABEL.human, { go: "그대로 다시 만들려면" });
  const files = git(["diff", "--cached", "--name-only", base]).split("\n").filter(Boolean);
  if (files.length) {
    commit();
    git(["push", "-q", "--force", pushUrl(gh), `HEAD:refs/heads/${branchOf(n)}`]);
    s.sha = git(["rev-parse", "HEAD"]).trim(); s.base = base;
    if (!(r?.reused && did(s, "made"))) s.code = s.sha;   // AI가 손댔으면 새 이름: 앞서 한 검수와 승낙은 이 코드의 것이 아니다
  }
  s.answers = g.answers;   // 다 못 만들고 끝나도 예가 된 답은 남는다
  // 덜 만들고 끊겼으면 고치던 것도 그대로 남는다. 가리고 올린 줄은 어디서 멈췄든 다음에 만드는 AI가 안다
  const count = ["left", "same"].includes(r?.end);   // 남은 것을 다 세고 끝났나
  if (r?.left?.length) s.findings = few(count ? r.left : [...r.left, ...(s.findings ?? [])]);
  const stat = git(["diff", "--shortstat", base]).trim(), lines = { add: Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0), del: Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0) };
  if (!await take(gh, n, s, r && { ...r, left: count ? r.left.map(say) : null }, { phase: "make", name: "만들기", size: lines.add + lines.del })) return;
  Object.assign(s, { done, findings: [], ci: "" }); mark(s, "made");
  if (await remake(gh, at, s)) return;   // 만드는 사이에 고치셨으면 검수하지 않고 바로 다시 만든다
  if (g.stop) return ask(gh, n, s, "rise", `${g.stop}${done.summary ? `\n- 만든 것: ${done.summary}` : ""}`);
  if (both.length) { unmake(s); return goOn(gh, n, s, { phase: "make", where: "both", why: "그사이 바뀐 main과 겹친 곳을 풀러 감", left: both }); }
  passed(s, "make", "gate", "lost", "both");
  if (r.open?.length) note(s, `오래 걸리는 시험 ${r.open.length}개는 자동 검사가 끝까지 봄`);
  if (r.look) note(s, `검수도 받음: ${r.look}`);
  if (g.outside.length) note(s, `카드에 없는 파일 ${g.outside.length}개를 되돌림`);
  const look = toReview(card, s);
  Object.assign(s, { phase: look ? "check" : "settle", lines });
  const body = prBody(card, done), pr = (await gh.get(`/pulls?state=open&head=${owner}:${branchOf(n)}`))[0], old = !pr && s.pr ? await gh.get(`/pulls/${s.pr}`) : null;
  if (old && !old.merged) { const was = s.pr; delete s.pr; return ask(gh, n, s, "stop", `PR #${was}을 누가 손으로 닫아서 멈췄어요. 만든 것은 그대로 있어요.`, LABEL.human, { go: "PR을 새로 열어 이어 가려면" }); }
  s.pr = pr ? (await gh.patch(`/pulls/${pr.number}`, { body }), pr.number) : (await gh.post("/pulls", { title: `${card.title} (#${n})`, head: branchOf(n), base: "main", body })).number;
  note(s, `${s.round}번째로 냄: 파일 ${files.length}개, +${s.lines.add} −${s.lines.del} (PR #${s.pr})`);
  await saveState(gh, n, s);
  out({ go: true, review: look });
}

const hitWords = (hits) => hits.slice(0, 10).map((h) => `${h.file} ${h.line}번째 줄 ${h.name}`).join(", ");
function pushUrl(gh) {
  // 토큰은 주소나 명령 줄이 아니라 git 설정 환경 변수로.
  Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${env.BOT_PAT}`).toString("base64")}` });
  return `https://github.com/${gh.repo}.git`;
}
const cell = (x) => String(x ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").slice(0, 300);
const prBody = (card, done) => `카드 #${n}\n\n${done.summary ?? ""}\n\n| | 예 | 넣은 값 | 나온 결과 |\n|---|---|---|---|\n${(done.examples ?? []).map((e) => `| ${cell(e.kind)} | ${cell(e.example)} | ${cell(e.input)} | ${cell(e.result)} |`).join("\n")}`;
