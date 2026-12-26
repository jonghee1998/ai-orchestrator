#!/usr/bin/env node
// 카드 한 장이 지나는 길. 워크플로(next.yml)의 잡마다 하나씩 부른다.
//   desk → (prep → make) → publish → review ×2 → settle
import fs from "node:fs";
import path from "node:path";
import { github } from "./gh.mjs";
import { parseCard } from "./card.mjs";
import { MAX_ROUNDS, REASONS, route, reviewersOf } from "./scope.mjs";
import { MODES, claude } from "./claude.mjs";
import { againPrompt, cardCheckPrompt, makePrompt, reviewPrompt } from "./prompts.mjs";
import { OUTSIDE, gate, git, raise, readJson, restore, tail } from "./gate.mjs";
import { scan } from "./secrets.mjs";
import { compare, publish as publishPhotos } from "./photos.mjs";
import { desk, wake } from "./desk.mjs";
import { LABEL, ask, branchOf, finalText, note, readState, saveState, spent } from "./state.mjs";

const env = process.env, n = Number(env.ISSUE || 0), owner = env.GITHUB_REPOSITORY_OWNER;
const OUT = path.join(env.RUNNER_TEMP ?? "/tmp", "out");
const out = (o) => { for (const [k, v] of Object.entries(o)) { console.log(`${k}=${v}`); if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${k}=${v}\n`); } };
const save = (name, v) => { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), typeof v === "string" || Buffer.isBuffer(v) ? v : JSON.stringify(v)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 지금 모습을 GitHub에서 읽는다. */
async function load(gh) {
  const issue = await gh.get(`/issues/${n}`);
  const state = readState(await gh.all(`/issues/${n}/comments`), owner);
  const { card } = parseCard(issue.title, issue.body);
  const labels = issue.labels.map((l) => l.name);
  return { issue, card, state, labels, stopped: issue.state !== "open" || labels.includes(LABEL.cancel) || (labels.includes(LABEL.human) && state?.phase !== "ask") || ["on", "true"].includes(env.ORCH_PAUSED) };
}
const answersOf = (card, s) => raise(card.answers, { answers: s?.answers });

/** 앞서 만들던 갈래를 지금 main 위에 얹는다. → { started, conflict } */
function replay(branch) {
  if (git(["fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { ok: true }) === null) return { started: false, conflict: false };
  const from = git(["merge-base", "HEAD", `origin/${branch}`]).trim(), patch = git(["diff", "--binary", from, `origin/${branch}`]);
  if (!patch) return { started: false, conflict: false };
  const clean = git(["apply", "--index", "--3way", "--binary", "-"], { input: patch, ok: true }) !== null;
  return { started: true, conflict: !clean };
}

const steps = {
  desk: () => desk(github(), { owner }),

  /** 만들 자리를 준비할지, 무엇을 깔지. */
  async prep() {
    const { card, state, stopped } = await load(github());
    const a = answersOf(card, state);
    out({ go: !stopped && !!state, browser: !!a.see, python: card.paths.some((p) => /\.py$/.test(p) || !/\.[\w-]+$/.test(p)) });
  },

  async make() {
    const { card, state: s } = await load(github());
    const base = git(["rev-parse", "HEAD"]).trim(), { started, conflict } = replay(branchOf(n));
    if (s.reuse && s.done && started && !conflict && git(["rev-parse", `origin/${branchOf(n)}`]).trim() === s.sha) {   // 만든 것은 그대로 두고 지금 main에 맞추기만 한다
      save("work.patch", git(["diff", "--cached", "--binary", base]));
      save("done.json", s.done); return save("result.json", { base, reused: true, left: [], answers: s.answers });
    }
    let answers = answersOf(card, s), more = s.more ?? [], cost = 0, tokens = 0, r = null, g = null, rounds = 0;
    const add = (x) => { cost += x.cost; tokens += x.tokens; return x; };
    fs.mkdirSync(".orch", { recursive: true });
    if (route(answers).cardCheck && !s.more) {
      const c = add(await claude("review", cardCheckPrompt(card))), found = readJson(".orch/card-check.json");
      if (c.until || c.auth) return save("result.json", { until: c.until, auth: c.auth, cost, tokens });
      more = (found?.missing ?? []).slice(0, 3).map(String);
      if (found?.unclear) return save("result.json", { stop: String(found.unclear), more, cost, tokens });
    }
    let prompt = makePrompt(card, { answers, findings: s.findings, ci: s.ci, said: s.said, more, conflict, started });
    const mine = ["--", ".", ":(exclude).orch", ":(exclude).screens"], from = Date.now(), left = () => MODES.make.minutes - (Date.now() - from) / 60_000; let told;
    const secrets = () => { told = readJson(".orch/done.json") ?? {}; return scan(`${git(["diff", "--cached", "--unified=0", base, ...mine])}\n+++ b/.orch/done.json\n@@ -0,0 +1 @@\n+${JSON.stringify(told)}`); };
    for (; rounds < 3 && left() > 15; rounds++) {   // 프로그램이 거른 것은 같은 대화에서 많아야 두 번, 시간이 남을 때만 고친다
      r = add(await claude("make", prompt, { resume: r?.session, minutes: left() }));
      if (r.until || r.auth || r.cut) break;
      g = gate({ card, answers, done: readJson(".orch/done.json"), base });
      const found = secrets();
      if (found.length) g.problems.push(`공개 저장소에 올릴 수 없는 값이 있어요. 지우거나 드러나지 않게 바꿔 주세요. 가짜 값이 분명하면 그 줄에 pii-allow를, 진짜인데 꼭 있어야 하면 stop에 적어요: ${hitWords(found)}`);
      if (g.stop || !g.problems.length) break;
      console.log(`[gate] 돌려줌 ${rounds + 1}: ${g.problems.map((p) => p.split("\n")[0]).join(" / ")}`);
      prompt = againPrompt(g.problems);
    }
    git(["add", "-A"]);
    const hits = secrets();
    // 공개 저장소의 보관함은 누구나 받을 수 있으니, 비밀값이 보이면 만든 것을 넘기지도 않는다.
    if (!hits.length) { save("work.patch", git(["diff", "--cached", "--binary", base, ...mine])); save("done.json", told); }
    save("result.json", { hits, base, more, cost, tokens, until: r.until, auth: r.auth, cut: r.cut, answers: g?.answers, look: g?.look, left: g ? g.problems.filter((p) => !p.startsWith(OUTSIDE)).map((p) => p.split("\n")[0]) : ["만들기가 도중에 끝남"], returns: rounds });
  },

  /** 새 컴퓨터에서 다시 걸러 올린다. 만든 AI가 돌던 자리에는 GitHub 쓰기 토큰이 없다. */
  async publish() {
    const gh = github(), { card, state: s, stopped } = await load(gh), stop = () => out({ go: false, who: "[]" });
    if (stopped || !s) return stop();
    const r = readJson(path.join(OUT, "result.json"));
    if (!r) { await again(gh, s, "만들기가 결과 없이 끝남"); return stop(); }
    s.cost += r.cost ?? 0; s.tokens = (s.tokens ?? 0) + (r.tokens ?? 0); if (r.more) s.more = r.more;
    if (!r.reused) delete s.reuse;   // AI가 손댔으면 이미 본 코드가 아니다
    if (r.auth) { await ask(gh, n, s, "stop", `Claude 로그인 열쇠가 거절됐어요. 컴퓨터에서 \`claude setup-token\`으로 새 값을 만들어 https://github.com/${gh.repo}/settings/secrets/actions 의 CLAUDE_CODE_OAUTH_TOKEN에 넣고 \`${LABEL.go}\`를 붙여 주세요.`); return stop(); }
    const done = readJson(path.join(OUT, "done.json")) ?? {}, patch = path.join(OUT, "work.patch"), before = answersOf(card, s);
    const base = r.base ?? git(["rev-parse", "HEAD"]).trim();
    if (r.base) git(["checkout", "-q", "--detach", r.base]);
    if (fs.existsSync(patch) && fs.statSync(patch).size) git(["apply", "--index", "--binary", patch]);
    const g = gate({ card, answers: before, done, base, tests: false });
    restore(base, g.outside);
    const hits = [...(r.hits ?? []), ...scan(git(["diff", "--cached", "--unified=0", base]))];
    if (hits.length) { await ask(gh, n, s, "stop", `비밀값이나 개인정보처럼 보이는 것이 있어 올리지 않았어요: ${hitWords(hits)}\n\n어떻게 할지 댓글로 적고 \`${LABEL.go}\`를 붙여 주세요.`); return stop(); }
    const files = git(["diff", "--cached", "--name-only", base]).split("\n").filter(Boolean);
    if (files.length) {
      git(["-c", "user.name=orch-bot", "-c", "user.email=orch-bot@users.noreply.github.com", "commit", "-q", "-m", `${card.title} (#${n})`]);
      git(["push", "-q", "--force", pushUrl(gh), `HEAD:refs/heads/${branchOf(n)}`]);
      s.sha = git(["rev-parse", "HEAD"]).trim(); s.base = base;
    }
    if (r.until) {
      s.until = r.until; s.held = Date.now(); note(s, `Claude 사용량 한도. ${kst(r.until)}에 풀리면 이어서 해요`);
      await saveState(gh, n, s); return stop();
    }
    if (r.cut && files.length) { await again(gh, s, "만드는 시간이 다 돼 이어서 만듦"); return stop(); }
    if (r.stop || g.stop) {
      if (!r.stop && !done.stop) { s.answers = g.answers; s.done = done; }
      await ask(gh, n, s, r.stop || done.stop ? "stop" : "rise", `${r.stop || g.stop}${!r.stop && !done.stop && done.summary ? `\n- 만든 것: ${done.summary}` : ""}\n\n답을 댓글로 적고 \`${LABEL.go}\`를 붙여 주세요. 그대로 이어 가려면 \`${LABEL.go}\`만 붙이면 돼요.`); return stop();
    }
    if (!files.length || r.left?.length) { await ask(gh, n, s, "rounds", `만들기를 끝내지 못했어요.\n${(r.left?.length ? r.left : ["바뀐 파일이 없어요"]).map((x) => `- ${x.split("\n")[0]}`).join("\n")}\n\n다시 하려면 \`${LABEL.go}\`를 붙여 주세요.`); return stop(); }
    s.answers = raise(g.answers, r); if (r.look) note(s, `검수도 받음: ${r.look}`);
    if (g.outside.length) note(s, `카드에 없는 파일 ${g.outside.length}개를 되돌림`);
    const stat = git(["diff", "--shortstat", base]).trim();
    const untouched = r.reused && s.reuse === "moved", who = reviewersOf({ answers: s.answers, round: s.round, untouched });
    if (untouched && s.ok.final) s.ok.final = s.sha;
    delete s.reuse;
    Object.assign(s, { phase: who.length ? "check" : "settle", tries: 0, done, returns: (s.returns ?? 0) + (r.returns ?? 0), lines: { add: Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0), del: Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0), files: files.length } });
    const body = prBody(card, done);
    const pr = (await gh.get(`/pulls?state=open&head=${owner}:${branchOf(n)}`))[0];
    s.pr = pr ? (await gh.patch(`/pulls/${pr.number}`, { body }), pr.number) : (await gh.post("/pulls", { title: `${card.title} (#${n})`, head: branchOf(n), base: "main", body })).number;
    note(s, `${s.round}번째로 냄: 파일 ${files.length}개, +${s.lines.add} −${s.lines.del} (PR #${s.pr})`);
    await saveState(gh, n, s);
    out({ go: true, who: JSON.stringify(who) });
  },

  async review() {
    const { card, state: s } = await load(github()), who = Number(env.WHO), base = git(["merge-base", "origin/main", "HEAD"]).trim();
    fs.mkdirSync(".orch", { recursive: true });
    const r = await claude("review", reviewPrompt({ ...card, answers: s.answers }, who, { base, done: s.done, findings: s.round > 1 ? s.findings : [] }));
    save(`verdict-${who}.json`, { ...(readJson(".orch/verdict.json") ?? { missing: true }), cost: r.cost, tokens: r.tokens, until: r.until });
  },

  async settle() {
    const gh = github(), first = await load(gh), s = first.state, card = first.card;
    if (first.stopped || !s?.sha) return;
    const need = env.PHASE === "settle" ? [] : JSON.parse(env.WHO_LIST || "[]"), a = answersOf(card, s), r = route(a);
    const verdicts = need.map((w) => readJson(path.join(OUT, `verdict-${w}.json`)));
    for (const v of verdicts) { s.cost += v?.cost ?? 0; s.tokens = (s.tokens ?? 0) + (v?.tokens ?? 0); }
    const until = Math.max(0, ...verdicts.map((v) => v?.until ?? 0));
    if (until) { s.until = until; s.held = Date.now(); note(s, `검수 중 Claude 사용량 한도. ${kst(until)}에 풀리면 이어서 해요`); return saveState(gh, n, s); }
    if (verdicts.some((v) => !Array.isArray(v?.findings))) return again(gh, s, "검수가 결과 없이 끝남");
    const ci = await waitCi(gh, s);
    if (ci.moved) return wake(gh, n, s, "make");
    const now = await load(gh);   // 기다리는 동안 멈추거나 취소하셨을 수 있다
    if (now.stopped) return;
    const findings = verdicts.flatMap((v) => v.findings).filter((f) => REASONS[f?.reason]).map((f) => `[${REASONS[f.reason]}] ${f.where ?? ""} ${f.what}`);
    s.notes = [...(s.notes ?? []), ...verdicts.flatMap((v) => [...(v.notes ?? []), ...v.findings.filter((f) => !REASONS[f?.reason]).map((f) => f?.what)])].filter(Boolean).map((x) => String(x).slice(0, 300)).slice(-12);
    if (need.length) note(s, findings.length ? `검수에서 ${findings.length}개로 돌아옴: ${[...new Set(findings.map((f) => /\[(.+?)\]/.exec(f)[1]))].join(", ")}` : "검수 통과");
    if (!ci.ok) note(s, `자동 검사 실패: ${ci.names.join(", ")}`);
    if (findings.length || !ci.ok) {
      s.findings = findings; s.ci = ci.ok ? "" : ci.log; s.fails = [...(s.fails ?? []), { round: s.round, review: findings, ci: ci.names }];
      if (s.round >= MAX_ROUNDS) return ask(gh, n, s, "rounds", `${s.round}번 고쳤지만 아직 안 돼요.\n${[...findings, ...ci.names.map((x) => `자동 검사 '${x}' 실패`)].map((f) => `- ${f}`).join("\n")}\n\n다시 하려면 \`${LABEL.go}\`를, 그만두려면 \`${LABEL.cancel}\`을 붙여 주세요. 댓글로 방향을 적어 주시면 그대로 고쳐요.`);
      s.round += 1; s.tries = 0;
      return wake(gh, n, s, "make");
    }
    s.findings = []; s.ci = "";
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
/** 결과 없이 끊긴 단계를 바로 다시 한다. 세 번째에는 여쭙는다. */
async function again(gh, s, text) {
  s.tries += 1; note(s, text);
  if (s.tries >= 3) return ask(gh, n, s, "rounds", `${text}. 세 번 되풀이돼 멈췄어요.\n\n다시 하려면 \`${LABEL.go}\`를 붙여 주세요.`);
  return wake(gh, n, s, s.phase);
}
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

/** 이 커밋의 ci가 끝나기를 기다린다. → { ok, run, names, log }. main과 충돌하면 ci가 아예 안 뜨므로 { moved } */
async function waitCi(gh, { sha, pr }, limit = 35 * 60_000) {
  for (const end = Date.now() + limit; Date.now() < end; await sleep(10_000)) {
    const run = (await gh.get(`/actions/workflows/ci.yml/runs?head_sha=${sha}&event=pull_request&per_page=5`)).workflow_runs[0];
    if (!run && (await gh.get(`/pulls/${pr}`)).mergeable === false) return { moved: true };
    if (run?.status !== "completed") continue;
    if (run.conclusion === "success") return { ok: true, run: run.id, names: [], log: "" };
    const bad = (await gh.all(`/actions/runs/${run.id}/jobs?filter=latest`, "jobs")).filter((j) => !["success", "skipped"].includes(j.conclusion));
    let log = "";
    for (const j of bad.slice(0, 3)) log += `[${j.name}]\n${tail((await gh.get(`/actions/jobs/${j.id}/logs`, { raw: true }).catch(() => Buffer.from("기록을 못 읽음"))).toString().replace(/^\S+Z /gm, ""), 2000)}\n`;
    return { ok: false, run: run.id, names: bad.map((j) => j.name), log };
  }
  return { ok: false, run: null, names: ["시간 안에 끝나지 않음"], log: "" };
}

const step = steps[process.argv[2]];
if (!step) { console.error(`모르는 단계: ${process.argv[2]}`); process.exit(2); }
await step();
