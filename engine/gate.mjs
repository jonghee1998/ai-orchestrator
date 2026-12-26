// 검수 전에 프로그램이 거르는 것. 만드는 자리에서 한 번(돌려주기), 올리는 자리에서 다시 한 번(되돌리기·멈추기) 본다.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inCard } from "./card.mjs";
import { notOnlyLook } from "./look.mjs";
import { ENGINE_FILE, MEMO_FILE, PROTECTED, STORE_FILE, TEST_FILE, route } from "./scope.mjs";

export const git = (args, { cwd, input, ok = false } = {}) => {
  try { return execFileSync("git", args, { cwd, input, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"] }); }
  catch (e) { if (ok) return null; throw new Error(`git ${args[0]}: ${String(e.stderr || e.message).slice(0, 400)}`); }
};
const show = (ref, f, cwd) => git(["show", `${ref}:${f}`], { cwd, ok: true });
export const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

/** 바뀐 파일(작업 폴더 전체를 담은 뒤 base와 견줌). */
export function changed(base, cwd) {
  git(["add", "-A"], { cwd });
  return git(["diff", "--cached", "--name-only", "--no-renames", "-z", base], { cwd }).split("\0").filter((f) => f && !ENGINE_FILE.test(f));
}

/** 카드 밖 파일. 까닭을 적은 것(메모 빼고)과, 테스트를 써도 되는 일의 테스트 파일은 안이다. */
export function outside(files, card, done, answers) {
  const extra = (Array.isArray(done?.extra) ? done.extra : []).filter((e) => e?.path && String(e.why ?? "").trim() && !MEMO_FILE.test(e.path)).map((e) => e.path);
  const tests = route(answers).maxTests > 0;
  return files.filter((f) => PROTECTED.some((p) => p.test(f)) || !(inCard(card.paths, f) || extra.includes(f) || (tests && TEST_FILE.test(f) && !MEMO_FILE.test(f))));
}

const countTests = (diff) => (diff.match(/^\+\s*(?:(?:test|it)(?:\.\w+)?\(|(?:async\s+)?def test_)/gm) ?? []).length - (diff.match(/^-\s*(?:(?:test|it)(?:\.\w+)?\(|(?:async\s+)?def test_)/gm) ?? []).length;

/** done.json의 네 답: 아니오 → 예로만. */
export const raise = (answers, done) => Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, v || done?.answers?.[k] === true]));

function formProblems(card, answers, done) {
  if (!done) return ["`.orch/done.json`이 없거나 JSON이 아니에요"];
  const ex = Array.isArray(done.examples) ? done.examples : [], out = [];
  const full = ex.filter((e) => e?.example && String(e.input ?? "").trim() && String(e.result ?? "").trim());
  if (full.length < ex.length) out.push("예 가운데 넣은 값이나 나온 결과가 빈 것이 있어요. 실제로 돌려 적어 주세요");
  const want = card.examples.filter((e) => e.kind === "바뀜").length;
  if (full.filter((e) => e.kind === "바뀜").length < want) out.push(`카드의 고칠 예 ${want}개를 모두 돌려 결과를 적어 주세요`);
  if (!full.some((e) => e.kind === "그대로")) out.push("'그대로'인 예(같이 걸리지만 지금 맞는 것)를 하나 돌려 적어 주세요");
  if (answers.do && !full.some((e) => e.kind === "없을 때")) out.push("'없을 때' 예(값이 없거나 일부만 있을 때)를 하나 돌려 적어 주세요");
  return out;
}

/** 바뀐 파일과 이어진 테스트만 고른다: 바뀐 테스트 파일과, 바뀐 코드의 이름이 나오는 테스트 파일. */
export function linkedTests(files, cwd) {
  const all = git(["ls-files"], { cwd }).split("\n").filter((f) => TEST_FILE.test(f) && /\.(m?[jt]sx?|cjs|py)$/.test(f) && fs.existsSync(path.join(cwd, f)));
  const names = files.filter((f) => !TEST_FILE.test(f)).map((f) => path.basename(f)).filter((n) => /\.(m?[jt]sx?|cjs|py|css|sql)$/.test(n)).map((n) => (n.endsWith(".py") ? n.slice(0, -3) : n));
  return all.filter((t) => files.includes(t) || (names.length && names.some((n) => new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w])`).test(fs.readFileSync(path.join(cwd, t), "utf8"))))).slice(0, 40);
}

function runTests(files, cwd) {
  const pkg = readJson(path.join(cwd, "package.json")) ?? {}, run = (cmd, a) => {
    const r = spawnSync(cmd, a, { cwd, encoding: "utf8", timeout: 6 * 60_000, maxBuffer: 1 << 26, env: { ...process.env, CI: "1", READ_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "", NODE_TEST_CONTEXT: undefined } });
    return r.status === 0 || r.error?.code === "ETIMEDOUT" ? null : tail(`${r.stdout}\n${r.stderr}`); // 6분을 넘는 시험은 자동 검사가 본다
  };
  const tests = linkedTests(files, cwd), out = [];
  if (pkg.scripts?.typecheck && files.some((f) => /\.[mc]?tsx?$/.test(f))) { const e = run("npm", ["run", "-s", "typecheck"]); if (e) out.push(`타입 오류:\n${e}`); }
  // 이 저장소가 `npm test`로 돌리는 것만 고른다(DB가 있어야 도는 시험 따위는 자동 검사의 몫).
  const cmd = (pkg.scripts?.test ?? "").replace(/npm run (?:-s )?([\w:-]+)/g, (_, name) => pkg.scripts[name] ?? "");
  const [, flags, rest] = /\bnode\s+((?:--\S+\s+)*)--test\s*([^&;]*)/.exec(cmd) ?? [], globs = (rest ?? "").replace(/["']/g, "").split(/\s+/).filter((g) => g.includes("*"));
  const js = tests.filter((t) => !t.endsWith(".py") && (!globs.length || globs.some((g) => path.matchesGlob(t, g)))), py = tests.filter((t) => t.endsWith(".py"));
  if (js.length && flags != null) { const e = run("node", [...flags.trim().split(/\s+/).filter(Boolean), "--test", ...js]); if (e) out.push(`이어진 테스트가 실패해요:\n${e}`); }
  if (py.length && spawnSync("python3", ["-m", "pytest", "--version"], { cwd }).status === 0) { const many = spawnSync("python3", ["-c", "import xdist"], { cwd }).status === 0 ? ["-n", "auto"] : []; const e = run("python3", ["-m", "pytest", "-q", ...many, ...py]); if (e) out.push(`이어진 파이썬 테스트가 실패해요:\n${e}`); }
  return out;
}
/** 긴 출력에서 실패한 곳만. */
export function tail(text, max = 2500) {
  const lines = String(text).replace(/\x1b\[[\d;]*m/g, "").split("\n").filter((l) => l.trim());
  const bad = lines.flatMap((l, i) => (/not ok|✖|AssertionError|\bError:|FAILED|error TS|❌|##\[error\]/.test(l) ? lines.slice(Math.max(0, i - 1), i + 7) : []));
  return [...new Set(bad.length ? bad : lines.slice(-30))].join("\n").slice(0, max);
}

/**
 * → { answers, problems, outside, stop, look }
 * problems: 만드는 AI에게 돌려줄 것. stop: 사용자에게 여쭐 것. look: 겉만이 아니라서 검수로 보내는 까닭.
 */
export const OUTSIDE = "카드에 없는 파일을 바꿨어요";
export function gate({ card, answers: before, done, base, cwd = process.cwd(), tests = true }) {
  const files = changed(base, cwd), problems = [], out = { files, look: null, stop: null };
  let answers = raise(before, done);
  if (done?.stop) return { ...out, answers, problems, outside: [], stop: String(done.stop) };
  problems.push(...formProblems(card, answers, done));
  if (!files.length) problems.push("바뀐 파일이 없어요");
  const outs = outside(files, card, done, answers);
  if (outs.length) problems.push(`${OUTSIDE}: ${outs.slice(0, 10).join(", ")}. 되돌리거나(git diff로 보고 원래대로), 꼭 필요하면 extra에 까닭을 적어 주세요(메모와 .github·.claude는 안 돼요)`);
  const inside = files.filter((f) => !outs.includes(f));
  if (!answers.store && inside.some((f) => STORE_FILE.test(f) && !TEST_FILE.test(f))) answers.store = true;
  const newer = ["store", "risk"].filter((k) => answers[k] && !before[k]);
  if (newer.length) out.stop = `만들어 보니 ${newer.map((k) => (k === "store" ? "저장된 것의 모양" : "되돌리기 어려운 것")).join("과 ")}도 바뀌어요. 이대로 이어 갈까요?`;
  if (tests && !answers.do && !answers.store && !answers.risk) {
    out.look = notOnlyLook(inside.map((file) => ({ file, before: show(base, file, cwd), after: show(":0", file, cwd) })), cwd);
    if (out.look) answers = { ...answers, do: true };
  }
  const max = route(answers).maxTests, made = countTests(git(["diff", "--cached", "--unified=0", base, "--", ...(inside.length ? inside : ["."])], { cwd }));
  if (made > max && !out.look) problems.push(max ? `새 테스트가 ${made}개예요. 많아야 ${max}개로 줄여 주세요` : `이 일에는 새 테스트를 쓰지 않아요(${made}개 더함)`);
  if (tests && inside.length) problems.push(...runTests(inside, cwd));
  return { ...out, answers, problems, outside: outs };
}

/** 카드 밖 파일을 base의 모습으로 되돌린다. */
export function restore(base, files, cwd) {
  for (const f of files) {
    if (git(["cat-file", "-e", `${base}:${f}`], { cwd, ok: true }) !== null) git(["checkout", base, "--", f], { cwd });
    else git(["rm", "-q", "-f", "--cached", "--", f], { cwd, ok: true }), fs.rmSync(path.join(cwd, f), { force: true });
  }
}
