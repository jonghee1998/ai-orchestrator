// 검수 전에 프로그램이 거르는 것. 만드는 자리에서 한 번(돌려주기), 올리는 자리에서 다시 한 번(되돌리기·멈추기) 본다.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inCard } from "./card.mjs";
import { MADE, refresh } from "./explain.mjs";
import { notOnlyLook } from "./look.mjs";
import { BEYOND, ENGINE_FILE, EXAMPLES, FIGURE_FILE, MEMO_FILE, PROTECTED, QUESTIONS, STORE_FILE, TEST_FILE, asks, needed, route } from "./scope.mjs";
import { linked, runTests } from "./tests.mjs";

export const git = (args, { cwd, input, ok = false } = {}) => {
  try { return execFileSync("git", args, { cwd, input, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"] }); }
  catch (e) { if (ok) return null; throw new Error(`git ${args[0]}: ${String(e.stderr || e.message).slice(0, 400)}`); }
};
/** 커밋을 만드는 이름. */
export const BOT = ["-c", "user.name=orch-bot", "-c", "user.email=orch-bot@users.noreply.github.com"];
const show = (ref, f, cwd) => git(["show", `${ref}:${f}`], { cwd, ok: true });
export const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

/** 바뀐 파일(작업 폴더 전체를 담은 뒤 base와 견줌). */
export function changed(base, cwd) {
  git(["add", "-A"], { cwd });
  return git(["diff", "--cached", "--name-only", "--no-renames", "-z", base], { cwd }).split("\0").filter((f) => f && !ENGINE_FILE.test(f));
}

/** 카드 밖 파일. 구조 그림과, 까닭을 적은 것(메모 빼고)과, 테스트를 써도 되는 일의 테스트 파일은 안이다. */
export function outside(files, card, done, answers) {
  const extra = (Array.isArray(done?.extra) ? done.extra : []).filter((e) => e?.path && String(e.why ?? "").trim() && !MEMO_FILE.test(e.path)).map((e) => e.path);
  const tests = route(answers).maxTests > 0;
  return files.filter((f) => PROTECTED.some((d) => f.startsWith(d)) || !(inCard(card.paths, f) || FIGURE_FILE.test(f) || extra.includes(f) || (tests && TEST_FILE.test(f) && !MEMO_FILE.test(f))));
}

const countTests = (diff) => (diff.match(/^[+-]\s*(?:(?:test|it)(?:\.\w+)?\(|(?:async\s+)?def test_)/gm) ?? []).reduce((n, l) => n + (l[0] === "+" ? 1 : -1), 0);

/** 네 답: 아니오 → 예로만. 도중에 카드를 고쳐 답이 안 읽히면 모르는 것이라 예로 본다. */
export const raise = (answers, done) => Object.fromEntries(QUESTIONS.map(({ key: k }) => [k, (answers[k] ?? true) || done?.answers?.[k] === true]));
/** 앞의 답에서는 예가 아니었는데 예가 된 것. */
export const risen = (from, to) => QUESTIONS.map((q) => q.key).filter((k) => to[k] && !from[k]);

function formProblems(card, answers, done) {
  if (!done) return ["`.orch/done.json`이 없거나 JSON이 아니에요"];
  const ex = Array.isArray(done.examples) ? done.examples : [], out = [];
  const full = ex.filter((e) => e?.example && String(e.input ?? "").trim() && String(e.result ?? "").trim());
  if (full.length < ex.length) out.push("예 가운데 넣은 값이나 나온 결과가 빈 것이 있어요. 실제로 돌려 적어 주세요");
  const want = card.examples.length;   // 수만 본다. 카드에는 그냥 적힌 예도 '문제 0개 → 그대로 0개'나 '값이 없으면'의 일이면 만드는 AI는 그렇게 이름 붙인다(돌려보낸 18번 가운데 9번이 그것이었다: 퀀트 #861, 867, 868, 888)
  if (full.length < want) out.push(`카드의 예 ${want}개를 모두 돌려 적어 주세요. 지금 ${full.length}개예요`);
  for (const k of needed(answers)) if (!full.some((e) => e.kind === k)) out.push(`'${k}' 예(${EXAMPLES[k].what})를 하나 돌려 적어 주세요`);
  if (route(answers).photo && !(Array.isArray(done.places) && done.places.length && done.places.every((p) => p?.screen && p.shot))) out.push("places에 바뀌어 보이는 화면마다 screen과, 자동 검사가 그 화면을 찍는 사진 파일 이름 shot을 적어 주세요. 찍는 장면이 없으면 더해 주세요");
  return out;
}

/**
 * → { answers, problems, outside, stop, look }
 * problems: 만드는 AI에게 돌려줄 것({ kind, text }). stop: 사용자에게 여쭐 것. look: 겉만이 아니라서 검수로 보내는 까닭.
 */
/** 올리는 자리가 스스로 되돌리는 것이라, 남아도 돌려보내지 않는 종류. */
export const OUTSIDE = "카드에 없는 파일";
export function gate({ card, answers: before, agreed = before, done, base, cwd = process.cwd(), tests = true }) {
  const problems = [], add = (kind, ...texts) => problems.push(...texts.map((text) => ({ kind, text })));
  let answers = raise(before, done);
  const now = () => { const files = changed(base, cwd), outs = outside(files, card, done, answers); return { outs, inside: files.filter((f) => !outs.includes(f)) }; };
  add("구조 그림", ...refresh(cwd));
  const first = now(), ran = tests && !done?.stop && first.inside.length ? runTests(linked(first.inside, cwd), cwd) : { failed: [], open: [] };
  const { outs, inside } = now(), out = { look: null, stop: null, open: ran.open };   // 시험이 코드를 다시 쓰기도 하니, 무엇이 바뀌었는지는 시험이 끝난 뒤의 것으로 본다. 시험이 남긴 카드 밖 파일은 AI 탓이 아니라 말하지 않고 되돌리기만 한다
  if (done?.stop) return { ...out, answers, problems, outside: outs, stop: String(done.stop) };
  add("적은 것", ...formProblems(card, answers, done));
  if (!inside.length) add("적은 것", "바뀐 파일이 없어요");
  if (first.outs.length) add(OUTSIDE, `${first.outs.slice(0, 10).join(", ")}를 바꿨어요. 원래대로 되돌린다. ${BEYOND}`);
  if (!answers.store && inside.some((f) => STORE_FILE.test(f) && !TEST_FILE.test(f))) answers.store = true;
  const newer = risen(agreed, answers).filter((k) => asks(route({ [k]: true })));
  if (newer.length) out.stop = `만들어 보니 ${newer.map((k) => QUESTIONS.find((q) => q.key === k).change).join("과 ")}도 바뀌어요. 이대로 이어 갈까요?`;
  if (tests && !route(answers).review) {
    out.look = notOnlyLook(inside.map((file) => ({ file, before: show(base, file, cwd), after: show(":0", file, cwd) })), cwd);
    if (out.look) answers = { ...answers, do: true };
  }
  const max = route(answers).maxTests, made = countTests(git(["diff", "--cached", "--unified=0", base, "--", ...(inside.length ? inside : ["."])], { cwd }));
  if (made > max) add("새 테스트", max ? `새 테스트가 ${made}개예요. 많아야 ${max}개로 줄여 주세요` : `이 일에는 새 테스트를 쓰지 않아요(${made}개 더함)`);
  add("테스트", ...ran.failed);
  return { ...out, answers, problems, outside: outs };
}

/** 만든 것(갈래의 끝)을 지금 자리 위에 얹는다. 갈래에 누가 커밋을 더했거나 main을 합쳐 두었어도, main에서 갈라진 뒤의 것을 모두 하나로 본다. 구조 그림은 합친 글과 코드에서 늘 다시 만든다. → 겹친 파일(충돌 표시가 남아 있다) */
export function lay(commit, cwd) {
  const list = (args) => (git(args, { cwd, ok: true }) ?? "").split("\0").filter(Boolean);
  const one = git([...BOT, "commit-tree", `${commit}^{tree}`, "-p", git(["merge-base", "HEAD", commit], { cwd }).trim(), "-m", "만든 것"], { cwd }).trim();
  const clean = git(["cherry-pick", "-n", one], { cwd, ok: true }) !== null, both = list(["diff", "--name-only", "--diff-filter=U", "-z"]);
  if (!clean && !both.length) throw new Error("만든 것을 지금 main에 얹지 못함");
  const remade = !refresh(cwd).length;
  git(["add", "-A"], { cwd });
  const mine = list(["diff", "--cached", "--name-only", "--diff-filter=d", "-z", "HEAD"]);
  return [...new Set([...both.filter((f) => f !== MADE || !remade), ...(mine.length ? list(["grep", "--cached", "-lzE", "^<{7} ", "--", ...mine.map((f) => `:(literal)${f}`)]) : [])])];
}

/** 카드 밖 파일을 base의 모습으로 되돌린다. */
export function restore(base, files, cwd = process.cwd()) {
  for (const f of files) {
    if (git(["cat-file", "-e", `${base}:${f}`], { cwd, ok: true }) !== null) git(["checkout", base, "--", f], { cwd });
    else git(["rm", "-q", "-f", "--cached", "--", f], { cwd, ok: true }), fs.rmSync(path.join(cwd, f), { force: true });
  }
}
