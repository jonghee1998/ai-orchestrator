// 만드는 자리: AI가 만들고, 프로그램이 거른 것을 같은 대화에서 고친다. GitHub 쓰기 토큰이 없어 만든 것을 남기기만 한다(올리는 것은 publish.mjs).
import fs from "node:fs";
import { github } from "./gh.mjs";
import { MOST } from "./scope.mjs";
import { PRECHECK, left, talk } from "./claude.mjs";
import { track } from "./next.mjs";
import { againPrompt, cardCheckPrompt, makePrompt, wrapPrompt } from "./prompts.mjs";
import { OUTSIDE, gate, git, lay, readJson } from "./gate.mjs";
import { MINUTES } from "./tests.mjs";
import { company } from "./switches.mjs";
import { ADDED, hideLines, scan } from "./secrets.mjs";
import { branchOf, did } from "./state.mjs";
import { n, save, load, answersOf, checksCard, edited, specOf } from "./seat.mjs";

export async function make() {
  const { card, state: s } = await load(github(), "make");
  const base = git(["rev-parse", "HEAD"]).trim(), branch = `origin/${branchOf(n)}`;
  const started = git(["ls-remote", "--heads", "origin", `refs/heads/${branchOf(n)}`]).trim() !== "";   // 갈래가 없는 것과 못 읽은 것은 다르다: 못 읽었으면 여기서 멈춰 다시 한다(없는 줄 알고 새로 만들면 앞서 만든 것을 덮는다)
  if (started) git(["fetch", "-q", "origin", `+refs/heads/${branchOf(n)}:refs/remotes/${branch}`]);
  const conflict = started && lay(branch).length > 0;
  if (did(s, "made") && !edited(card, s) && started && !conflict && git(["rev-parse", branch]).trim() === s.sha) {   // 더 만들 것이 없다: 지금 main에 얹기만 한다. 갈래가 적어 둔 것과 다르면 올린 뒤 적기 전에 끊긴 것이라 AI가 다시 본다
    save("work.patch", git(["diff", "--cached", "--binary", base]));
    save("done.json", s.done); return save("result.json", { end: "done", base, reused: true, spec: s.spec, left: [], answers: s.answers });
  }
  const answers = answersOf(card, s);
  let more = s.more ?? [];
  fs.mkdirSync(".orch", { recursive: true });
  const mine = ["--", ".", ":(exclude).orch", ":(exclude).screens"];
  /**
   * 여기까지 만든 것을 남긴다. AI가 손을 뗄 때마다 부르니, 뒤에서 무엇이 끊겨도 만든 것은 남는다. → 남은 것(올리면 안 되는 값이 먼저)
   * 공개 저장소의 보관함은 누구나 받을 수 있으니, 비밀값이 보이는 줄은 가리고 넘긴다. 이 자리의 파일은 그대로 둔다.
   */
  const diff = () => { git(["add", "-A"]); return git(["diff", "--cached", "--binary", base, ...mine]); }, before = diff();
  const put = (x) => {
    git(["add", "-A"]);
    const hits = scan(git([...ADDED, "--cached", base, ...mine])), done = readJson(".orch/done.json");
    const real = new Map(hits.map((h) => [h.file, fs.readFileSync(h.file)])), left = [...hits.map(hitItem), ...(x.left ?? [])];
    for (const [f, text] of real) fs.writeFileSync(f, hideLines(String(text), hits.filter((h) => h.file === f).map((h) => h.line)));
    save("work.patch", diff());
    for (const [f, text] of real) fs.writeFileSync(f, text);
    if (done) save("done.json", done);
    save("result.json", { base, more, spec: specOf(card), ...x, left });
    return left;
  };
  if (checksCard(answers, s)) {
    const file = ".orch/card-check.json", c = await talk("review", cardCheckPrompt(card, s), file, { minutes: Math.min(PRECHECK, left("make") / 2), wrap: wrapPrompt(file) }), found = readJson(file);
    if (!found) return save("result.json", { ...c, end: c.end === "more" ? "none" : c.end, why: `카드 점검이 안 끝남(${c.why})`, who: company(c.by) });
    more = (found.missing ?? []).slice(0, MOST.more).map(String);
    if (found.unclear) return save("result.json", { end: "ask", why: String(found.unclear), more });
  }
  let prompt = makePrompt(card, { ...s, answers }, { more, conflict, started }), r, t;
  const work = () => left("make") - MINUTES;   // 마지막 시험에 쓸 것은 남겨 둔다
  for (let i = 1; ; i++) {   // 프로그램이 거른 것은, 줄어드는 동안 같은 대화에서 고친다
    r = await talk("make", prompt, ".orch/done.json", { resume: r?.session, minutes: work(), look: diff });
    const end = { end: r.end, why: r.why, until: r.until, who: company(r.by) }, hits = put(r.end === "done" ? { end: "more", why: "프로그램 확인을 못 마침" } : end);
    if (r.end !== "done") return;
    const done = readJson(".orch/done.json"), g = gate({ card, answers, done, base }), bad = [...hits, ...g.problems];
    const rest = { answers: g.answers, look: g.look, open: g.open, left: g.problems.filter((p) => p.kind !== OUTSIDE) };
    if (!hits.length && done?.stop) return put({ ...rest, end: "ask", why: String(done.stop) });
    // 올리면 안 되는 값과, 만들다 네 답이 바뀐 일에서 남은 것은 여쭙기 전에 먼저 고친다: 좋다고 하시면 만든 그대로 낸다
    t = track(t, { left: bad });
    if (bad.length && !t.stuck && work() >= 15) { console.log(`[gate] 돌려줌 ${i}: ${bad.map((p) => p.kind).join(", ")}`); prompt = againPrompt(bad); continue; }   // 한 대화는 한 번만 안 나아져도 접고, 새 대화에서 잇는다
    if (hits.length || rest.left.length) return put({ ...rest, end: "left", why: "프로그램 확인에서 남은 것이 있음" });
    if (s.findings?.length && s.fails?.at(-1)?.sha === s.sha && diff() === before) return put({ ...rest, end: "same", why: "돌려보낸 코드 그대로라 나아진 것이 없음", left: s.findings });
    return put({ ...rest, end: "done" });
  }
}

const hitItem = (h) => ({ kind: "공개 저장소에 올릴 수 없는 값", text: `${h.file} ${h.line}번째 줄이 ${h.name}처럼 보여, 올릴 때 그 줄만 가려짐. 지우거나 드러나지 않게 다시 쓰기(가짜 값이 분명하면 그 줄에 pii-allow를, 진짜인데 꼭 있어야 하면 stop에)` });
