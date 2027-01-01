#!/usr/bin/env node
// 카드 한 장이 지나는 길. 워크플로(next.yml)의 잡마다 하나씩 부른다.
//   desk → (prep → make) → publish → review → settle
import fs from "node:fs";
import path from "node:path";
import { github } from "./gh.mjs";
import { parseCard } from "./card.mjs";
import { LOOKS, MOST, REASONS, needsReview, route } from "./scope.mjs";
import { PRECHECK, left, startClock, talk } from "./claude.mjs";
import { mask } from "./codex.mjs";
import { OUT, pay, spentOf } from "./meter.mjs";
import { CI_WAIT, few, goOn, passed, track } from "./next.mjs";
import { againPrompt, cardCheckPrompt, makePrompt, reviewPrompt, wrapPrompt } from "./prompts.mjs";
import { OUTSIDE, gate, git, lay, raise, readJson, restore } from "./gate.mjs";
import { SHIP_LOST, shipped, waitCi } from "./runs.mjs";
import { MINUTES, linked } from "./tests.mjs";
import { REVIEWS, allow, company, models, nameOf, paused, remember } from "./switches.mjs";
import { hide, hideLines, scan } from "./secrets.mjs";
import { compare, placesOf, publish as publishPhotos } from "./photos.mjs";
import { desk, wake } from "./desk.mjs";
import { LABEL, ask, branchOf, finalText, note, readState, saveState, spent } from "./state.mjs";

const env = process.env, n = Number(env.ISSUE || 0), owner = env.GITHUB_REPOSITORY_OWNER;
const out = (o) => { for (const [k, v] of Object.entries(o)) { console.log(`${k}=${v}`); if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${k}=${v}\n`); } };
const save = (name, v) => { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), Buffer.isBuffer(v) ? v : mask(typeof v === "string" ? v : JSON.stringify(v))); };   // 공개되는 자리라 로그인 값은 가린다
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

/** 이 카드를 아직 검수해야 하나. */
const toReview = (card, s) => needsReview({ ...s, answers: answersOf(card, s) });
const whole = (v) => v?.unseen.length === 0;   // 끝까지 본 판정
/** next.yml의 검수 자리 목록. */
const seatsFor = (go) => (go ? "[1]" : "[]");
/** 이번에 낸 것의 검수를 마감한다: 끝까지 봤으면 이 카드는 본 것이고, 판정은 비운다. */
function closeLook(card, s) {
  if (toReview(card, s) && whole(s.verdict)) s.checked = true;
  delete s.verdict;
}

/** 낸 것을 만들기로 돌려보낸다. 횟수와 까닭은 여기서만 센다. */
function sendBack(gh, card, s, { review = [], ci = [], photo = [], again = [], tests = [] }, to) {
  const before = (k, x) => s.fails?.some((f) => f[k]?.includes(x)), runs = [...ci.map((x) => `자동 검사 '${x}' 실패`), ...tests];
  const still = [...again, ...photo.filter((x) => before("photo", x)), ...(ci.some((x) => before("ci", x)) ? runs : [])];   // 검수의 지적은 말이 바뀌어 검수자가 가린다
  s.findings = [...review, ...photo]; s.fails = [...(s.fails ?? []), { sha: s.sha, round: s.round, review, ci, photo }]; s.round += 1; closeLook(card, s);
  return goOn(gh, n, s, { phase: "make", left: [...s.findings, ...runs], again: still, ...to });
}
/** 사용량 한도가 풀릴 때까지 그대로 둔다. desk가 그때 이어서 한다. */
const hold = (gh, s, until, when) => { Object.assign(s, { until, held: Date.now() }); return saveState(gh, n, note(s, `${when} 사용량 한도. ${kst(until)}에 풀리면 이어서 해요`)); };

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
    out({ go: !stopped && !!state, browser: !!a.see, python: [...card.paths, ...linked(card.paths, process.cwd())].some((p) => /\.py$/.test(p) || !/\.[\w-]+$/.test(p)) });   // 바꿀 곳이나 거기 이어진 시험에 파이썬이 있나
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
     * 공개 저장소의 보관함은 누구나 받을 수 있으니, 비밀값이 보이는 줄은 가리고 넘긴다. 이 자리의 파일은 그대로 둔다.
     */
    const diff = () => { git(["add", "-A"]); return git(["diff", "--cached", "--binary", base, ...mine]); }, before = diff();
    const put = (x) => {
      git(["add", "-A"]);
      const hits = scan(git(["diff", "--cached", "--unified=0", base, ...mine])), done = readJson(".orch/done.json");
      const real = new Map(hits.map((h) => [h.file, fs.readFileSync(h.file)]));
      for (const [f, text] of real) fs.writeFileSync(f, hideLines(String(text), hits.filter((h) => h.file === f).map((h) => h.line)));
      save("work.patch", diff());
      for (const [f, text] of real) fs.writeFileSync(f, text);
      if (done) save("done.json", hide(done));
      save("result.json", { hits, base, more, until: r?.until, auth: r?.auth, left: null, returns: rounds, ...x });
      return hits;
    };
    if (route(answers).cardCheck && !s.more) {
      const file = ".orch/card-check.json", c = await talk("review", cardCheckPrompt(card, s), file, { minutes: Math.min(PRECHECK, left("make") / 2), wrap: wrapPrompt(file) }), found = readJson(file);
      if (!found) return save("result.json", { until: c.until, auth: c.auth, why: "카드 점검이 안 끝남" });
      more = (found.missing ?? []).slice(0, MOST.more).map(String);
      if (found.unclear) return save("result.json", { stop: String(found.unclear), more });
    }
    let prompt = makePrompt(card, { ...s, answers }, { more, conflict, started });
    const work = () => left("make") - MINUTES;   // 마지막 시험에 쓸 것은 남겨 둔다
    let hits = [];
    for (let t; ; rounds++) {   // 프로그램이 거른 것은, 줄어드는 동안 같은 대화에서 고친다
      r = await talk("make", prompt, ".orch/done.json", { resume: r?.session, minutes: work(), look: diff });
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
    if (g && !g.stop && s.findings?.length && s.sha && s.fails?.at(-1)?.sha === s.sha && diff() === before)   // 검수나 자동 검사가 돌려보낸 코드 그대로면, 또 보내지 않고 여쭌다
      return put({ same: true, stop: `돌려보낸 것을 고칠 수 없었어요. ${readJson(".orch/done.json")?.summary ?? ""}\n${few(s.findings, 5).map((f) => `- 돌려보낸 것: ${String(f).split("\n")[0]}`).join("\n")}` });
    if (r.quit) return put({ why: `만드는 AI가 낼 것을 안 쓰고 끝냄: ${hide(r.text).slice(0, 200)}` });
    put(g && { answers: g.answers, look: g.look, open: g.open, left: hide(g.problems.filter((p) => !p.startsWith(OUTSIDE))) });
  },

  /** 새 컴퓨터에서 다시 걸러 올린다. 만든 AI가 돌던 자리에는 GitHub 쓰기 토큰이 없다. */
  async publish() {
    const gh = github(), { card, state: s, stopped } = await load(gh);   // 내보내는 값(go) 없이 끝나면 뒤 자리는 돌지 않는다
    if (stopped || !s) return;
    if (env.PHASE === "check") return out({ go: true, who: seatsFor(toReview(card, s) && !whole(s.verdict)) });
    const r = readJson(path.join(OUT, "result.json")); await remember(gh, pay(s));
    if (!r) return goOn(gh, n, s, { phase: "make", where: "lost", why: "만드는 자리가 결과를 못 남기고 끝남" });
    if (r.more) s.more = r.more;
    if (!r.reused) delete s.reuse;   // AI가 손댔으면 이미 본 코드가 아니다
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
    if (hits.length) return ask(gh, n, s, "stop", `비밀값이나 개인정보처럼 보이는 것이 있어 올리지 않았어요: ${hitWords(hits)}\n\n어떻게 할지 댓글로 적고 \`${LABEL.go}\`를 붙여 주세요.`);
    const files = git(["diff", "--cached", "--name-only", base]).split("\n").filter(Boolean);
    if (files.length) {
      commit();
      git(["push", "-q", "--force", pushUrl(gh), `HEAD:refs/heads/${branchOf(n)}`]);
      s.sha = git(["rev-parse", "HEAD"]).trim(); s.base = base;
    }
    // 어디서 멈췄든, 가리고 올린 줄은 다음에 만드는 AI에게 꼭 알린다
    const cut = (r.hits ?? []).map((h) => `${h.file} ${h.line}번째 줄이 ${h.name}처럼 보여 그 줄만 가렸음. 드러나지 않게 다시 쓰기(가짜 값이 분명하면 그 줄에 pii-allow)`), left = r.left && [...cut, ...r.left];
    if (cut.length || left?.length) s.findings = few([...new Set(left ?? [...cut, ...(s.findings ?? [])])]);   // 덜 만들고 끊겼으면 고치던 것도 그대로 남는다
    if (r.until) return hold(gh, s, r.until, "만드는 중");
    if (r.auth) return ask(gh, n, s, "stop", `Claude 로그인 열쇠가 거절됐어요. 컴퓨터에서 \`claude setup-token\`으로 새 값을 만들어 https://github.com/${gh.repo}/settings/secrets/actions 의 CLAUDE_CODE_OAUTH_TOKEN에 넣고 \`${LABEL.go}\`를 붙여 주세요.`);
    const stat = git(["diff", "--shortstat", base]).trim(), lines = { add: Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0), del: Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0) };
    if (r.why) return goOn(gh, n, s, { phase: "make", where: "ready", why: r.why, size: lines.add + lines.del });
    if (!left && !r.stop) return goOn(gh, n, s, { phase: "make", why: "만드는 시간이 다 돼 이어서 만듦", size: lines.add + lines.del });
    if (r.stop || g.stop) {
      if (r.same && s.pr) s.back = "check";   // 그대로 이어 가라고 하시면 만들지 않고 검수부터
      if (!r.stop && !done.stop) { s.answers = g.answers; s.done = done; }
      return ask(gh, n, s, r.stop || done.stop ? "stop" : "rise", `${r.stop || g.stop}${!r.stop && !done.stop && done.summary ? `\n- 만든 것: ${done.summary}` : ""}\n\n답을 댓글로 적고 \`${LABEL.go}\`를 붙여 주세요. 그대로 이어 가려면 \`${LABEL.go}\`만 붙이면 돼요.`);
    }
    if (left.length) return goOn(gh, n, s, { phase: "make", where: "gate", why: "프로그램 확인에서 남은 것이 있음", left });
    if (both.length) { s.findings = both.map((f) => `${f}: 그사이 main이 바뀌어 겹쳤음. 둘 다 살려 푼다`); return goOn(gh, n, s, { phase: "make", where: "both", why: "그사이 바뀐 main과 겹친 곳을 풀러 감", left: both }); }
    passed(s, "make", "gate", "ready", "lost", "both"); closeLook(card, s);
    if (r.open?.length) note(s, `오래 걸리는 시험 ${r.open.length}개는 자동 검사가 끝까지 봄`);
    s.answers = raise(g.answers, r); if (r.look) note(s, `검수도 받음: ${r.look}`);
    if (g.outside.length) note(s, `카드에 없는 파일 ${g.outside.length}개를 되돌림`);
    s.untouched = !!r.reused && s.reuse === "moved";
    if (s.untouched && s.ok.final) s.ok.final = s.sha;
    delete s.reuse;
    const look = toReview(card, s);
    Object.assign(s, { phase: look ? "check" : "settle", done, returns: (s.returns ?? 0) + (r.returns ?? 0), lines });
    const body = prBody(card, done);
    const pr = (await gh.get(`/pulls?state=open&head=${owner}:${branchOf(n)}`))[0];
    s.pr = pr ? (await gh.patch(`/pulls/${pr.number}`, { body }), pr.number) : (await gh.post("/pulls", { title: `${card.title} (#${n})`, head: branchOf(n), base: "main", body })).number;
    note(s, `${s.round}번째로 냄: 파일 ${files.length}개, +${s.lines.add} −${s.lines.del} (PR #${s.pr})`);
    await saveState(gh, n, s);
    out({ go: true, who: seatsFor(look) });
  },

  async review() {
    const { card, state: s } = await load(github()), base = git(["merge-base", "origin/main", "HEAD"]).trim();
    fs.mkdirSync(".orch", { recursive: true });
    const file = ".orch/verdict.json", had = s.verdict;   // 앞서 본 데까지는 다시 보지 않는다
    if (whole(had)) return;
    const seats = (id) => (had ? [Object.keys(LOOKS)] : REVIEWS[company(id)]), list = (x) => (Array.isArray(x) ? x : []), parts = had ? [{ ...had, unseen: [] }] : [];
    let who = models("review"), i = 0, passed = "", r, v;
    do {
      r = await talk("review", (id) => reviewPrompt(card, { ...s, answers: answersOf(card, s) }, seats(id)[i], { base, unseen: had?.unseen }), file, { who, minutes: left("review"), wrap: wrapPrompt(file, 'findings와 notes에는 지금까지 확인한 것만, "unseen": ["아직 못 본 것"]에는 남은 것을') });
      v = readJson(file); fs.rmSync(file, { force: true }); passed ||= r.passed; who = who.slice(who.indexOf(r.by));   // 막힌 회사는 다시 부르지 않는다
      if (!Array.isArray(v?.findings)) break;
      parts.push(v);
    } while (++i < seats(r.by).length);
    const after = had ? [] : seats(r.by).slice(i).flat().map((k) => LOOKS[k]);   // 차례가 안 온 것
    save("verdict.json", { ...(i ? { findings: parts.flatMap((p) => list(p.findings)), notes: parts.flatMap((p) => list(p.notes)), unseen: [...parts.flatMap((p) => list(p.unseen)), ...after].map(String) } : {}), by: `${nameOf(r.by)}${i > 1 ? ` ${i}개` : ""}${passed ? `(${passed})` : ""}`, until: r.until });
  },

  async settle() {
    const gh = github(), end = Date.now() + CI_WAIT * 60_000, first = await load(gh), s = first.state, card = first.card;
    if (first.stopped || !s?.sha) return;
    const a = answersOf(card, s), r = route(a), need = toReview(card, s);
    await remember(gh, pay(s));
    if (s.merged) return ship(gh, s, end);
    const got = need && readJson(path.join(OUT, "verdict.json"));
    if (got?.findings) s.verdict = { findings: got.findings, notes: got.notes, unseen: got.unseen, by: got.by };
    const verdict = need ? s.verdict : { findings: [], notes: [], unseen: [] };
    if (!whole(verdict)) {
      if (got?.until) return hold(gh, s, got.until, "검수 중");
      return goOn(gh, n, s, { phase: "check", why: "검수가 안 끝나 남은 데부터 이어서 봄", left: verdict?.unseen });
    }
    const real = verdict.findings.filter((f) => REASONS[f?.reason]), findings = real.map((f) => `[${REASONS[f.reason]}] ${f.where ?? ""} ${f.what}`);
    s.notes = [...(s.notes ?? []), ...(verdict.notes ?? []), ...verdict.findings.filter((f) => !REASONS[f?.reason]).map((f) => f?.what)].filter(Boolean).map((x) => String(x).slice(0, 300)).slice(-12);
    const ci = await waitCi(gh, s, findings.length ? 0 : end), failed = ci.ok === false;   // 돌려보낼 것이 있으면 자동 검사를 기다리지 않는다
    if (findings.length && ci.open && ci.run) await gh.post(`/actions/runs/${ci.run}/cancel`, {}, { token: env.READ_TOKEN }).catch(() => null);
    if (!findings.length && ci.moved) return moved(gh, s);
    if (!findings.length && ci.open) return goOn(gh, n, s, { phase: "settle", where: "ci", why: ci.open, size: ci.size });
    const now = await load(gh);   // 기다리는 동안 멈추거나 취소하셨을 수 있다
    if (now.stopped) return;
    if (need) note(s, findings.length ? `검수에서 ${findings.length}개로 돌아옴: ${[...new Set(findings.map((f) => /\[(.+?)\]/.exec(f)[1]))].join(", ")} · ${verdict.by}` : `검수 통과 · ${verdict.by}`);
    if (failed) note(s, `자동 검사 실패: ${ci.names.join(", ")}`);
    if (findings.length || failed) {
      s.ci = failed ? ci.log : "";
      return sendBack(gh, card, s, { review: findings, again: findings.filter((_, i) => real[i].again === true), ...(failed && { ci: ci.names, tests: ci.failed }) }, { where: "fix", why: `${s.round + 1}번째로 고치러 감` });
    }
    s.findings = []; s.ci = ""; passed(s, "check", "ci", "lost");
    if (s.ok.final !== s.sha) {   // 합치기 전 물음은 한 번에: 달라진 사진과 되돌리기 어려운 일
      const shot = await compare(gh, ci.run, s.base, a.see ? placesOf(s.done) : [], end), photo = shot.changed.length && (shot.base || a.see);
      if (shot.unseen.length) return sendBack(gh, card, s, { photo: shot.unseen }, { where: "photo", why: "바뀐 화면이 사진에 안 찍혀 찍는 장면을 더하러 감" });   // 사진에 없으면 여쭐 수 없다
      if (photo || r.askMerge) return ask(gh, n, s, "final", finalText({
        photo: photo && `${a.see ? "바뀐 화면을 봐 주세요." : "화면이 그대로일 줄 알았는데 달라졌어요. 봐 주세요."}\n\n${await publishPhotos(gh, n, s.sha, shot)}\n\n${changedWords(first.card, s)}`,
        risk: r.askMerge && `되돌리기 어려운 일이라 합치기 전에 여쭤요.\n- ${s.done.summary}\n- 바뀐 것: https://github.com/${gh.repo}/pull/${s.pr}/files`,
      }), photo ? LABEL.photo : LABEL.human);
      note(s, shot.found ? "화면 사진이 전과 같음" : "화면 사진 없음");
    }
    if ((await load(gh)).stopped) return;   // 합치기 바로 앞에서 한 번 더
    for (let again = false; !s.merged; again = true) {
      try { s.merged = (await gh.put(`/pulls/${s.pr}/merge`, { merge_method: "squash", sha: s.sha, commit_title: `${card.title} (#${s.pr})`, commit_message: `카드 #${n}` })).sha; }
      catch (e) {
        if (![405, 409].includes(e.status)) throw e;
        let pr, i = 0;   // main이 막 바뀌면 GitHub가 합칠 수 있는지 다시 셈하는 동안에도 거절한다(mergeable이 null). 다 셀 때까지 기다려 한 번 더 해 본다
        do { await sleep(3000); pr = await gh.get(`/pulls/${s.pr}`); } while (!pr.merged && pr.mergeable === null && ++i < 10);
        if (pr.merged) s.merged = pr.merge_commit_sha;   // 합쳐졌는데 답만 못 받았다
        else if (again || pr.mergeable === false) {
          if ((await gh.get("/git/ref/heads/main")).object.sha !== s.base) return moved(gh, s);
          s.back = "settle"; return ask(gh, n, s, "stop", `GitHub가 합치기를 거절했어요: ${e.message}\n\n막는 것을 풀고 \`${LABEL.go}\`를 붙여 주세요.`);   // main이 그대로면 다시 내도 같다
        }
      }
    }
    s.mergedAt = Date.now();
    await saveState(gh, n, note(s, "합침"));   // 여기서 끊겨도 다시 합치지 않고 배포부터 본다
    await gh.del(`/git/refs/heads/${branchOf(n)}`);
    await ship(gh, s, end);
  },
};

/** 합친 뒤. 배포까지 본 다음에만 끝났다고 한다. 초록은 그 저장소의 배포가 스스로 하는 확인까지만이다: 화면이 맞는지는 모른다. */
async function ship(gh, s, end) {
  if (s.again) { for (const id of s.again) await gh.post(`/actions/runs/${id}/rerun-failed-jobs`, {}, { token: env.READ_TOKEN }).catch(() => null); delete s.again; await sleep(10_000); }
  const r = await shipped(gh, s.merged, end);
  if (r.open) return goOn(gh, n, s, { phase: "settle", where: "ship", why: r.open, size: r.size });
  if (!r.ok) {
    const bad = r.all.filter((x) => x.done && !x.ok); s.back = "settle"; s.again = bad.flatMap((x) => x.run ?? []);
    return ask(gh, n, s, "stop", `${r.lost ? `합쳤는데 배포를 확인하지 못했어요. ${SHIP_LOST}분이 지나도 안 보임: ${r.lost.join(", ")}` : `합쳤는데 배포가 실패했어요: ${bad.map((x) => x.name).join(", ")}`}${bad.map((x) => `\n- ${x.name}: ${x.url}`).join("")}\n\n실패한 배포를 다시 돌리고 확인하려면 \`${LABEL.go}\`, 코드를 고쳐야 하면 댓글로 적고 \`${LABEL.go}\`, 이대로 끝내려면 \`${LABEL.cancel}\`. 합친 것은 그대로 있어요.`);
  }
  Object.assign(s, { phase: "done", end: Date.now() });
  note(s, r.all.length ? `배포 초록: ${r.all.map((x) => x.name).join(", ")}` : "배포할 것이 없는 변경");
  await gh.say(n, `끝났어요. ${s.done.summary}\n\n${s.log.at(-1)}\n일한 시간 ${spent(s, s.end)}분(합친 뒤 배포까지 ${Math.round((s.end - s.mergedAt) / 6000) / 10}분), 비용 $${s.cost.toFixed(2)}, 바뀐 줄 +${s.lines.add} −${s.lines.del}, 돌아온 횟수 ${(s.fails ?? []).length}번${s.notes?.length ? `\n\n참고:\n${s.notes.map((x) => `- ${x}`).join("\n")}` : ""}${s.done.extra?.length ? `\n\n카드에 없던 파일: ${s.done.extra.map((e) => `${e.path}(${e.why})`).join(", ")}` : ""}`);
  await gh.label(n, [LABEL.done], [LABEL.run]);
  await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "completed" });
  await saveState(gh, n, s);   // 마무리까지 된 뒤에 적는다: 도중에 끊기면 이 단계가 다시 돌아 마저 한다
  await gh.dispatch("orch.yml", {});
}

const moved = (gh, s) => { s.reuse = "moved"; note(s, "그사이 main이 바뀌어 맞춰서 다시 냄"); return wake(gh, n, s, "make"); };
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

const step = steps[process.argv[2]];
if (!step) { console.error(`모르는 단계: ${process.argv[2]}`); process.exit(2); }
await step();
