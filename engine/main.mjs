#!/usr/bin/env node
// 카드 한 장이 지나는 길. 워크플로(next.yml)의 잡마다 하나씩 부른다.
//   desk → (prep → make) → publish → review ×2 → settle
import fs from "node:fs";
import path from "node:path";
import { github } from "./gh.mjs";
import { parseCard } from "./card.mjs";
import { MOST, REASONS, route, reviewersOf } from "./scope.mjs";
import { FIX, PRECHECK, claude, filed, left, startClock, talk, told } from "./claude.mjs";
import { OUT, pay, spentOf } from "./meter.mjs";
import { CI_WAIT, cutFirst, few, goOn, passed, track } from "./next.mjs";
import { againPrompt, cardCheckPrompt, makePrompt, readPrompt, reviewPrompt, waitPrompt, wrapPrompt } from "./prompts.mjs";
import { OUTSIDE, gate, git, lay, raise, readJson, restore } from "./gate.mjs";
import { reading } from "./reading.mjs";
import { MINUTES, failures, tail } from "./tests.mjs";
import { allow, paused, remember } from "./switches.mjs";
import { hide, scan } from "./secrets.mjs";
import { compare, publish as publishPhotos } from "./photos.mjs";
import { desk, wake } from "./desk.mjs";
import { LABEL, ask, branchOf, finalText, note, readState, saveState, spent } from "./state.mjs";

const env = process.env, n = Number(env.ISSUE || 0), owner = env.GITHUB_REPOSITORY_OWNER;
const out = (o) => { for (const [k, v] of Object.entries(o)) { console.log(`${k}=${v}`); if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${k}=${v}\n`); } };
const save = (name, v) => { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), typeof v === "string" || Buffer.isBuffer(v) ? v : JSON.stringify(v)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 지금 모습을 GitHub에서 읽는다. */
async function load(gh) {
  const issue = await gh.get(`/issues/${n}`);
  const state = readState(await gh.all(`/issues/${n}/comments`), owner);
  const { card } = parseCard(issue.title, issue.body);
  const labels = issue.labels.map((l) => l.name);
  return { issue, card, state, labels, stopped: issue.state !== "open" || labels.includes(LABEL.cancel) || (labels.includes(LABEL.human) && state?.phase !== "ask") || paused() };
}
const answersOf = (card, s) => raise(card.answers, { answers: s?.answers });

/** 이 카드를 아직 봐야 하는 검수들. */
const reviewers = (card, s) => reviewersOf({ ...s, answers: answersOf(card, s) });
/** 이번에 낸 것의 검수를 마감한다: 볼 검수가 모두 끝까지 봤으면 이 카드는 본 것이고, 판정은 비운다. */
function closeLook(card, s) {
  const need = reviewers(card, s);
  if (need.length && need.every((w) => s.verdicts?.[w]?.unseen.length === 0)) s.checked = true;
  delete s.verdicts;
}

const steps = {
  desk: () => desk(github(), { owner }),

  /** 카드 밖에서 AI를 부르는 워크플로가 부르기 전에 묻고(MODEL), 부른 뒤에 적는다(ROLE, FILE). 주간 메모는 쓰기 토큰을 준 곳만 적는다. */
  allow: async () => out(await allow(github(), env.MODEL)),
  async spent() {
    const { text, artifact, week } = spentOf(env.ROLE, fs.existsSync(env.FILE) ? fs.readFileSync(env.FILE, "utf8") : "");
    console.log(text || "실행 기록 없음");
    if (text && env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
    if (env.BOT_PAT) await remember(github(), week);
    if (artifact) fs.writeFileSync(path.join(env.RUNNER_TEMP, "spent.txt"), text);
    out({ artifact });
  },

  /** 만들 자리를 준비할지, 무엇을 깔지. */
  async prep() {
    const { card, state, stopped } = await load(github());
    const a = answersOf(card, state);
    startClock();
    out({ go: !stopped && !!state, browser: !!a.see, python: card.paths.some((p) => /\.py$/.test(p) || !/\.[\w-]+$/.test(p)) });
  },

  async make() {
    const { card, state: s } = await load(github());
    const base = git(["rev-parse", "HEAD"]).trim(), branch = `origin/${branchOf(n)}`;
    const started = git(["fetch", "-q", "origin", `+refs/heads/${branchOf(n)}:refs/remotes/${branch}`], { ok: true }) !== null, conflict = started && lay(branch).length > 0;
    if (s.reuse && s.done && started && !conflict && git(["rev-parse", branch]).trim() === s.sha) {   // 만든 것은 그대로 두고 지금 main에 맞추기만 한다
      save("work.patch", git(["diff", "--cached", "--binary", base]));
      save("done.json", s.done); return save("result.json", { base, reused: true, left: [], answers: s.answers });
    }
    let answers = answersOf(card, s), more = s.more ?? [], r = null, g = null, rounds = 0;
    fs.mkdirSync(".orch", { recursive: true });
    const mine = ["--", ".", ":(exclude).orch", ":(exclude).screens"];
    /**
     * 여기까지 만든 것을 남긴다. AI가 손을 뗄 때마다 부르니, 뒤에서 무엇이 끊겨도 만든 것은 남는다. → 올리면 안 되는 값
     * 공개 저장소의 보관함은 누구나 받을 수 있으니, 비밀값이 보이는 파일과 글은 빼고 넘긴다.
     */
    const put = (x) => {
      git(["add", "-A"]);
      const hits = scan(git(["diff", "--cached", "--unified=0", base, ...mine])), done = readJson(".orch/done.json");
      save("work.patch", git(["diff", "--cached", "--binary", base, ...mine, ...new Set(hits.map((h) => `:(exclude,literal)${h.file}`))]));
      if (done) save("done.json", hide(done));
      save("result.json", { hits, base, more, until: r?.until, auth: r?.auth, left: null, returns: rounds, ...x });
      return hits;
    };
    if (route(answers).cardCheck && !s.more) {
      const file = ".orch/card-check.json", c = await talk("review", cardCheckPrompt(card), filed(file), { minutes: Math.min(PRECHECK, left("make") / 2), wrap: wrapPrompt(`\`${file}\`을`) }), found = readJson(file);
      if (!found) return save("result.json", { until: c.until, auth: c.auth, why: "카드 점검이 안 끝남" });
      more = (found.missing ?? []).slice(0, MOST.more).map(String);
      if (found.unclear) return save("result.json", { stop: String(found.unclear), more });
    }
    let prompt = makePrompt(card, { answers, findings: s.findings, ci: s.ci, said: s.said, more, conflict, started });
    const work = () => left("make") - MINUTES - FIX;   // 마지막 시험과 고치기에 쓸 것은 남겨 둔다
    let hits = [];
    for (let t; ; rounds++) {   // 프로그램이 거른 것은, 줄어드는 동안 같은 대화에서 고친다
      r = await talk("make", prompt, filed(".orch/done.json"), { resume: r?.session, minutes: work() });
      hits = put();
      if (r.until || r.auth || r.missing) break;
      g = gate({ card, answers, done: readJson(".orch/done.json"), base });
      const bad = hits.length ? [...g.problems, hitText(hits)] : g.problems;
      if (!hits.length && (g.stop || !bad.length)) break;   // 올리면 안 되는 값은 여쭙기 전에 먼저 고친다
      console.log(`[gate] 돌려줌 ${rounds + 1}: ${bad.map((p) => p.split("\n")[0]).join(" / ")}`);
      t = track(t, { left: bad });
      if (t.stuck || work() < 15) break;
      prompt = againPrompt(few(bad));
    }
    if (hits.length && r.session && !r.until && !r.auth)   // 시간이 다 됐어도, 올리면 안 되는 값은 만든 AI가 이 자리에서 고치고 끝낸다
      await claude("make", againPrompt([hitText(hits)]), { resume: r.session, minutes: Math.min(FIX, left("make")) });
    put(g && { answers: g.answers, look: g.look, open: g.open, left: hide(g.problems.filter((p) => !p.startsWith(OUTSIDE))) });
  },

  /** 새 컴퓨터에서 다시 걸러 올린다. 만든 AI가 돌던 자리에는 GitHub 쓰기 토큰이 없다. */
  async publish() {
    const gh = github(), { card, state: s, stopped } = await load(gh), stop = () => out({ go: false, who: "[]" });
    if (stopped || !s) return stop();
    if (env.PHASE === "check") return out({ go: true, who: JSON.stringify(reviewers(card, s).filter((w) => s.verdicts?.[w]?.unseen.length !== 0)) });
    const r = readJson(path.join(OUT, "result.json")); await remember(gh, pay(s));
    if (!r) { await goOn(gh, n, s, { phase: "make", where: "lost", why: "만드는 자리가 결과를 못 남기고 끝남" }); return stop(); }
    if (r.more) s.more = r.more;
    if (!r.reused) delete s.reuse;   // AI가 손댔으면 이미 본 코드가 아니다
    if (r.auth) { await askKey(gh, s, "make"); return stop(); }
    const done = readJson(path.join(OUT, "done.json")) ?? {}, patch = path.join(OUT, "work.patch"), before = answersOf(card, s);
    const base = git(["rev-parse", "HEAD"]).trim(), commit = () => git(["-c", "user.name=orch-bot", "-c", "user.email=orch-bot@users.noreply.github.com", "commit", "-q", "-m", `${card.title} (#${n})`]);
    let both = [];
    if (fs.existsSync(patch) && fs.statSync(patch).size) {   // 만든 자리에서 커밋 하나로 묶어, 언제나 지금 main 위에 올린다
      git(["checkout", "-q", "--detach", r.base]); git(["apply", "--index", "--binary", patch]); commit();
      const made = git(["rev-parse", "HEAD"]).trim();
      git(["checkout", "-q", "--detach", base]); both = lay(made);
    }
    const g = gate({ card, answers: before, done, base, tests: false });
    restore(base, g.outside);
    const hits = scan(git(["diff", "--cached", "--unified=0", base]));
    if (hits.length) { await ask(gh, n, s, "stop", `비밀값이나 개인정보처럼 보이는 것이 있어 올리지 않았어요: ${hitWords(hits)}\n\n어떻게 할지 댓글로 적고 \`${LABEL.go}\`를 붙여 주세요.`); return stop(); }
    const files = git(["diff", "--cached", "--name-only", base]).split("\n").filter(Boolean);
    if (files.length) {
      commit();
      git(["push", "-q", "--force", pushUrl(gh), `HEAD:refs/heads/${branchOf(n)}`]);
      s.sha = git(["rev-parse", "HEAD"]).trim(); s.base = base;
    }
    if (r.until) {
      s.until = r.until; s.held = Date.now(); note(s, `Claude 사용량 한도. ${kst(r.until)}에 풀리면 이어서 해요`);
      await saveState(gh, n, s); return stop();
    }
    const stat = git(["diff", "--shortstat", base]).trim(), lines = { add: Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0), del: Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0) };
    if (r.why) { await goOn(gh, n, s, { phase: "make", where: "ready", why: r.why }); return stop(); }
    if (!r.left && !r.stop) { await goOn(gh, n, s, { phase: "make", why: "만드는 시간이 다 돼 이어서 만듦", size: lines.add + lines.del }); return stop(); }
    if (r.stop || g.stop) {
      if (!r.stop && !done.stop) { s.answers = g.answers; s.done = done; }
      await ask(gh, n, s, r.stop || done.stop ? "stop" : "rise", `${r.stop || g.stop}${!r.stop && !done.stop && done.summary ? `\n- 만든 것: ${done.summary}` : ""}\n\n답을 댓글로 적고 \`${LABEL.go}\`를 붙여 주세요. 그대로 이어 가려면 \`${LABEL.go}\`만 붙이면 돼요.`); return stop();
    }
    if (r.hits?.length) r.left.push(...r.hits.map((h) => `${h.file} ${h.line}번째 줄이 ${h.name}처럼 보여 그 파일만 뺐음. 드러나지 않게 다시 만들기(가짜 값이 분명하면 그 줄에 pii-allow)`));
    if (r.left.length) { s.findings = few(r.left); await goOn(gh, n, s, { phase: "make", where: "gate", why: "프로그램 확인에서 남은 것이 있음", left: r.left }); return stop(); }
    if (both.length) { s.findings = both.map((f) => `${f}: 그사이 main이 바뀌어 겹쳤음. 둘 다 살려 푼다`); await goOn(gh, n, s, { phase: "make", where: "both", why: "그사이 바뀐 main과 겹친 곳을 풀러 감", left: both }); return stop(); }
    passed(s, "make", "gate", "ready", "lost", "both"); closeLook(card, s);
    if (r.open?.length) note(s, `오래 걸리는 시험 ${r.open.length}개는 자동 검사가 끝까지 봄`);
    s.answers = raise(g.answers, r); if (r.look) note(s, `검수도 받음: ${r.look}`);
    if (g.outside.length) note(s, `카드에 없는 파일 ${g.outside.length}개를 되돌림`);
    s.untouched = !!r.reused && s.reuse === "moved";
    if (s.untouched && s.ok.final) s.ok.final = s.sha;
    delete s.reuse;
    const who = reviewers(card, s);
    Object.assign(s, { phase: who.length ? "check" : "settle", done, returns: (s.returns ?? 0) + (r.returns ?? 0), lines });
    const body = prBody(card, done);
    const pr = (await gh.get(`/pulls?state=open&head=${owner}:${branchOf(n)}`))[0];
    s.pr = pr ? (await gh.patch(`/pulls/${pr.number}`, { body }), pr.number) : (await gh.post("/pulls", { title: `${card.title} (#${n})`, head: branchOf(n), base: "main", body })).number;
    note(s, `${s.round}번째로 냄: 파일 ${files.length}개, +${s.lines.add} −${s.lines.del} (PR #${s.pr})`);
    await saveState(gh, n, s);
    out({ go: true, who: JSON.stringify(who) });
  },

  /** 남은 검수들. 여럿이면 한 번 읽은 대화에서 저마다 갈라져, 서로의 판정을 모른 채 동시에 본다. */
  async review() {
    const { card, state: s } = await load(github()), who = JSON.parse(env.WHO), base = git(["merge-base", "origin/main", "HEAD"]).trim(), list = (x) => (Array.isArray(x) ? x : []);
    fs.mkdirSync(".orch", { recursive: true });
    const sheet = readPrompt(card, { base, done: s.done, read: reading(base) }), minutes = () => left("review");
    const first = who.length > 1 ? await claude("review", `${sheet}\n\n${waitPrompt}`, { minutes: minutes() }) : null;
    await Promise.all(who.map(async (w) => {
      const had = s.verdicts?.[w], say = reviewPrompt(answersOf(card, s), w, { findings: s.round > 1 ? s.findings : [], unseen: had?.unseen });   // 앞서 본 데까지는 다시 보지 않는다
      const own = path.join(env.RUNNER_TEMP, `review-${w}`);   // 저마다 저장소의 제 사본에서 돈다
      const r = first && !first.ok ? first : await talk("review", first ? say : `${sheet}\n\n${say}`, (x) => Array.isArray(told(x)?.findings), {
        resume: first?.session, fork: !!first, apart: own, minutes: minutes(), wrap: wrapPrompt("마지막 말에", 'findings와 notes에는 지금까지 확인한 것만, "unseen": ["아직 못 본 것"]에는 남은 것을') });
      const changed = git(["ls-files", "-z"]).split("\0").filter((f) => f && fs.existsSync(path.join(own, "new", f)) && !fs.readFileSync(path.join(own, "new", f)).equals(fs.readFileSync(f)));
      if (changed.length) console.log(`::warning::검수 ${w}이 코드를 바꿔 그 판정을 쓰지 않음: ${changed.slice(0, 5).join(", ")}`);
      const v = changed.length ? null : told(r);
      save(`verdict-${w}.json`, { ...(Array.isArray(v?.findings) ? { findings: [...list(had?.findings), ...v.findings], notes: [...list(had?.notes), ...list(v.notes)], unseen: list(v.unseen).map(String) } : {}), until: r.until, auth: r.auth });
    }));
  },

  async settle() {
    const gh = github(), first = await load(gh), s = first.state, card = first.card;
    if (first.stopped || !s?.sha) return;
    const a = answersOf(card, s), r = route(a), need = reviewers(card, s);
    s.verdicts ??= {}; await remember(gh, pay(s));
    let until = 0, auth = false;
    for (const w of need) {
      const v = readJson(path.join(OUT, `verdict-${w}.json`));
      until = Math.max(until, v?.until ?? 0); auth ||= !!v?.auth;
      if (v?.findings) s.verdicts[w] = { findings: v.findings, notes: v.notes, unseen: v.unseen };
    }
    const verdicts = need.map((w) => s.verdicts[w]), whole = verdicts.filter((v) => v && !v.unseen.length).length;
    if (whole < need.length) {
      if (auth) return askKey(gh, s, "check");
      if (until) { s.until = until; s.held = Date.now(); note(s, `검수 중 Claude 사용량 한도. ${kst(until)}에 풀리면 이어서 해요`); return saveState(gh, n, s); }
      return goOn(gh, n, s, { phase: "check", why: "검수가 안 끝나 남은 데부터 이어서 봄", ...(verdicts.every(Boolean) ? { left: verdicts.flatMap((v) => v.unseen) } : { size: verdicts.filter(Boolean).length }) });
    }
    const ci = await waitCi(gh, s);
    if (ci.moved) return moved(gh, s);
    if (ci.open) return goOn(gh, n, s, { phase: "settle", where: "ci", why: ci.open, size: ci.size });
    const now = await load(gh);   // 기다리는 동안 멈추거나 취소하셨을 수 있다
    if (now.stopped) return;
    const findings = verdicts.flatMap((v) => v.findings).filter((f) => REASONS[f?.reason]).map((f) => `[${REASONS[f.reason]}] ${f.where ?? ""} ${f.what}`);
    s.notes = [...(s.notes ?? []), ...verdicts.flatMap((v) => [...(v.notes ?? []), ...v.findings.filter((f) => !REASONS[f?.reason]).map((f) => f?.what)])].filter(Boolean).map((x) => String(x).slice(0, 300)).slice(-12);
    if (need.length) note(s, findings.length ? `검수에서 ${findings.length}개로 돌아옴: ${[...new Set(findings.map((f) => /\[(.+?)\]/.exec(f)[1]))].join(", ")}` : "검수 통과");
    if (!ci.ok) note(s, `자동 검사 실패: ${ci.names.join(", ")}`);
    if (findings.length || !ci.ok) {
      s.findings = findings; s.ci = ci.ok ? "" : ci.log; s.fails = [...(s.fails ?? []), { round: s.round, review: findings, ci: ci.names }];
      s.round += 1; closeLook(card, s);
      return goOn(gh, n, s, { phase: "make", where: "fix", why: `${s.round}번째로 고치러 감`, left: [...findings, ...ci.names.map((x) => `자동 검사 '${x}' 실패`), ...(ci.failed ?? [])] });
    }
    s.findings = []; s.ci = ""; passed(s, "check", "ci", "lost");
    if (s.ok.final !== s.sha) {   // 합치기 전 물음은 한 번에: 달라진 사진과 되돌리기 어려운 일
      const shot = await compare(gh, ci.run, s.base), photo = shot.changed.length && (shot.base || a.see);
      if (!photo && a.see && !r.reviewers) {   // 사진으로 볼 수 없으니 검수로 본다
        s.answers = { ...a, do: true }; note(s, "사진에 달라진 것이 안 찍혀 검수로 봄");
        return wake(gh, n, s, "check");
      }
      if (photo || r.askMerge) return ask(gh, n, s, "final", finalText({
        photo: photo && `${a.see ? "바뀐 화면을 봐 주세요." : "화면이 그대로일 줄 알았는데 달라졌어요. 봐 주세요."}\n\n${await publishPhotos(gh, n, s.sha, shot)}\n\n${changedWords(first.card, s)}`,
        risk: r.askMerge && `되돌리기 어려운 일이라 합치기 전에 여쭤요.\n- ${s.done.summary}\n- 바뀐 것: https://github.com/${gh.repo}/pull/${s.pr}/files`,
      }), photo ? LABEL.photo : LABEL.human);
      note(s, shot.found ? "화면 사진이 전과 같음" : "화면 사진 없음");
    }
    if ((await load(gh)).stopped) return;   // 합치기 바로 앞에서 한 번 더
    try { await gh.put(`/pulls/${s.pr}/merge`, { merge_method: "squash", sha: s.sha, commit_title: `${card.title} (#${s.pr})`, commit_message: `카드 #${n}` }); }
    catch (e) {
      if (![405, 409].includes(e.status)) throw e;
      if (!(await gh.get(`/pulls/${s.pr}`)).merged) return moved(gh, s);   // 합쳐졌는데 답만 못 받았을 수 있다
    }
    Object.assign(s, { phase: "done", end: Date.now() });
    note(s, "합침");
    await gh.say(n, `끝났어요. ${s.done.summary}\n\n일한 시간 ${spent(s, s.end)}분, 비용 $${s.cost.toFixed(2)}, 바뀐 줄 +${s.lines.add} −${s.lines.del}, 돌아온 횟수 ${(s.fails ?? []).length}번${s.notes?.length ? `\n\n참고:\n${s.notes.map((x) => `- ${x}`).join("\n")}` : ""}${s.done.extra?.length ? `\n\n카드에 없던 파일: ${s.done.extra.map((e) => `${e.path}(${e.why})`).join(", ")}` : ""}`);
    await gh.label(n, [LABEL.done], [LABEL.run]);
    await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "completed" });
    await saveState(gh, n, s);   // 마무리까지 된 뒤에 적는다: 도중에 끊기면 이 단계가 다시 돌아 마저 한다
    await gh.del(`/git/refs/heads/${branchOf(n)}`);
    await gh.dispatch("orch.yml", {});
  },
};

const moved = (gh, s) => { s.reuse = "moved"; note(s, "그사이 main이 바뀌어 맞춰서 다시 냄"); return wake(gh, n, s, "make"); };
const askKey = (gh, s, back) => { s.back = back; return ask(gh, n, s, "stop", `Claude 로그인 열쇠가 거절됐어요. 컴퓨터에서 \`claude setup-token\`으로 새 값을 만들어 https://github.com/${gh.repo}/settings/secrets/actions 의 CLAUDE_CODE_OAUTH_TOKEN에 넣고 \`${LABEL.go}\`를 붙여 주세요.`); };
const hitText = (hits) => `공개 저장소에 올릴 수 없는 값이 있어요. 지우거나 드러나지 않게 바꿔 주세요. 가짜 값이 분명하면 그 줄에 pii-allow를, 진짜인데 꼭 있어야 하면 stop에 적어요: ${hitWords(hits)}`;
const hitWords = (hits) => hits.slice(0, 10).map((h) => `${h.file} ${h.line}번째 줄 ${h.name}`).join(", ");
const kst = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(5, 16).replace("T", " ");
const changedWords = (card, s) => (s.done?.examples ?? []).filter((e) => e.kind === "바뀜").slice(0, 4).map((e) => `- ${e.example}`).join("\n") + "\n";
function pushUrl(gh) {
  // 토큰은 주소나 명령 줄이 아니라 git 설정 환경 변수로.
  Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${env.BOT_PAT}`).toString("base64")}` });
  return `https://github.com/${gh.repo}.git`;
}
const cell = (x) => String(x ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").slice(0, 300);
const prBody = (card, done) => `카드 #${n}\n\n${done.summary ?? ""}\n\n| | 예 | 넣은 값 | 나온 결과 |\n|---|---|---|---|\n${(done.examples ?? []).map((e) => `| ${cell(e.kind)} | ${cell(e.example)} | ${cell(e.input)} | ${cell(e.result)} |`).join("\n")}`;

/** 이 커밋의 ci가 끝나기를 기다린다. → { ok, run, names, log } 또는 main과 충돌해 안 뜨면 { moved }, 아직이면 { open: 까닭, size: 된 검사 수 } */
async function waitCi(gh, { sha, pr }, limit = CI_WAIT * 60_000) {
  const jobs = async (run) => (run ? gh.all(`/actions/runs/${run.id}/jobs?filter=latest`, "jobs") : []), good = (l) => l.filter((j) => ["success", "skipped"].includes(j.conclusion)).length;
  let run;
  for (const end = Date.now() + limit; Date.now() < end; await sleep(10_000)) {
    run = (await gh.get(`/actions/workflows/ci.yml/runs?head_sha=${sha}&event=pull_request&per_page=5`)).workflow_runs[0];
    if (!run && (await gh.get(`/pulls/${pr}`)).mergeable === false) return { moved: true };
    if (run?.status !== "completed") continue;
    if (run.conclusion === "success") return { ok: true, run: run.id, names: [], log: "" };
    const all = await jobs(run), bad = all.filter((j) => j.conclusion === "failure");
    if (cutFirst(all)) {   // 틀린 것이 아니라 취소되거나 시간이 넘은 것
      await gh.post(`/actions/runs/${run.id}/rerun-failed-jobs`, {}, { token: env.READ_TOKEN });
      return { open: "자동 검사가 도중에 끊겨 끊긴 것만 다시 돌림", size: good(all) };
    }
    const logs = await Promise.all(bad.map((j) => gh.get(`/actions/jobs/${j.id}/logs`, { raw: true }).then((b) => b.toString().replace(/^\S+Z /gm, ""), () => "기록을 못 읽음")));
    return { ok: false, run: run.id, names: bad.map((j) => j.name), failed: [...new Set(logs.flatMap(failures))], log: bad.slice(0, 3).map((j, i) => `[${j.name}]\n${tail(logs[i], 2000)}\n`).join("") };
  }
  return { open: "자동 검사가 아직 안 끝나 더 기다림", size: good(await jobs(run)) };
}

const step = steps[process.argv[2]];
if (!step) { console.error(`모르는 단계: ${process.argv[2]}`); process.exit(2); }
await step();
