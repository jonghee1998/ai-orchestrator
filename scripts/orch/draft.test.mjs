import "./test-env.mjs";
// 엔진 2.253.0: 계획을 감사받는 동안 첫 스텝 초안을 써 두고(main.mjs prepare가 startDraft, draft.mjs save), 구현 준비가 이어받는다(takeDraft).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { draftOn, draftWhyNot, draftBranch, draftMessage, parseDraft, draftNote, takeDraft, firstStep, startDraft, save, isDraftTitle } from "./draft.mjs";
import { TIMERS } from "./reconcile.mjs";
import { PLAN_MARK } from "./prewrite.mjs";

const stepOf = (o = {}) => ({ id: 1, title: "더하기", task: "src/a.mjs를 만든다", done_when: ["src/a.mjs가 있다", "테스트가 통과한다"], ...o });
const bodyOf = (o = {}) => "계획\n\n```json\n" + JSON.stringify({ goal: "더하기를 만든다", steps: [stepOf()], ...o }) + "\n```\n";

test("2.253.0 [설정] 스위치: 켰을 때만", () => {
  for (const v of [undefined, "", "off", "x"]) assert.equal(draftOn({ ORCH_DRAFT: v }), false, String(v));
  for (const v of ["on", "ON", "1", "true"]) assert.equal(draftOn({ ORCH_DRAFT: v }), true, v);
});

test("2.253.0 [경로·없음] 초안을 쓰는 때: 자동 모드·시킨 일·첫 감사·도는 계획 없음일 때만, 하나라도 모르면 안 쓴다", () => {
  const base = { on: true, auto: true, issue: { body: bodyOf() }, round: 1, running: 0 };
  assert.equal(draftWhyNot(base), null);
  for (const x of [{ on: false }, { auto: false }, { round: 2 }, { running: 1 }, { running: null }, { issue: { body: `${PLAN_MARK}\n${bodyOf()}` } }, { issue: { body: bodyOf({ after: [3] }) } }, { issue: { body: "계획 없음" } }]) assert.ok(draftWhyNot({ ...base, ...x }), JSON.stringify(x));
});

test("2.253.0 [순서] 첫 스텝은 시작할 때처럼 이어지는 스텝을 합친 뒤의 것이고, 합치기를 끄면 원래 첫 스텝", () => {
  const body = bodyOf({ steps: [stepOf(), stepOf({ id: 2, title: "빼기", task: "src/b.mjs", needs: [1] })] });
  assert.match(firstStep(body, {}).step.task, /src\/b\.mjs/);
  assert.equal(firstStep(body, { ORCH_JOIN_STEPS: "off" }).step.task, "src/a.mjs를 만든다");
  assert.equal(firstStep("없음", {}), null);
});

test("2.253.0 [빈 값] 표시: 넣은 것을 되읽고, 깨졌거나 모르는 값이면 null", () => {
  const d = { state: "done", at: new Date().toISOString(), step: stepOf({ task: "줄\n바꿈 } {" }) };
  assert.deepEqual(parseDraft(draftMessage(d)), d);
  for (const x of [null, "", "보통 커밋", "orch-draft:v1 {깨짐}", draftMessage({ ...d, state: "x" }), draftMessage({ ...d, at: null })]) assert.equal(parseDraft(x), null, String(x));
});

test("2.253.0 [순서] 이어받는 지시: 바뀐 완료 기준과 작업 설명을 알려 주고, 안 바뀌었으면 그렇게 말한다", () => {
  assert.match(draftNote(stepOf(), stepOf()), /글은 바뀌지 않았다/);
  assert.match(draftNote(stepOf(), stepOf()), /git rm -f/);   // rm은 막혀 있고 git rm만으로는 추적 안 된 파일을 못 지운다
  const t = draftNote(stepOf(), stepOf({ task: "src/a.mjs를 만들고 0도 받는다", done_when: ["src/a.mjs가 있다", "0도 더한다"] }));
  assert.match(t, /새로 생기거나 고쳐진 완료 기준:\n    - 0도 더한다/); assert.match(t, /없어지거나[^\n]*\n    - 테스트가 통과한다/); assert.match(t, /> src\/a\.mjs를 만든다/);
  assert.doesNotMatch(draftNote(stepOf(), stepOf({ done_when: ["하나"] })), /작업 설명도 바뀌었다/);
  assert.ok(draftNote(undefined, stepOf()).includes("(모름)"));
});

/** 원격(bare)과 작업 폴더 둘(초안 잡·구현 잡). */
function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "draft-")), remote = path.join(root, "r.git");
  const g = (cwd) => (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const seed = path.join(root, "seed"); execFileSync("git", ["clone", "-q", remote, seed], { stdio: "ignore" });
  const put = (dir, f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  put(seed, "src/x.mjs", "하나\n둘\n셋\n"); put(seed, ".gitignore", ".orch/\n");
  const s = g(seed); s("checkout", "-q", "-B", "main"); s("add", "-A"); s("commit", "-qm", "처음"); s("push", "-q", "origin", "main");
  const clone = (name) => { const d = path.join(root, name); execFileSync("git", ["clone", "-q", remote, d], { stdio: "ignore" }); return d; };
  const has = (n) => !!g(root)("ls-remote", remote, `refs/heads/${draftBranch(n)}`);
  return { root, seed, s, g, put, clone, has, end: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const start = () => startDraft(stepOf());
/** startDraft·save를 작업 폴더에서 진짜로 부른다. */
async function cli(fn, dir, vars = {}) {
  const cwd = process.cwd(), keep = { ...process.env };
  const tmp = path.join(dir, "..", "tmp"); fs.mkdirSync(tmp, { recursive: true });
  Object.assign(process.env, { ISSUE: "7", GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t", RUNNER_TEMP: tmp, ...vars.env });
  delete process.env.BOT_PAT;
  process.chdir(dir);
  try { await fn(); } finally { process.chdir(cwd); for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
}

test("2.253.0 [순서] 끝까지: 초안을 쓰고 올리면 구현 준비가 커밋하지 않은 변경으로 풀어 놓고 갈래를 지운다(AI가 스스로 커밋했어도)", async () => {
  for (const commits of [false, true]) {
    const w = world();
    try {
      const a = w.clone("a"); await cli(start, a);
      w.put(a, "src/a.mjs", "export const a = 1;\n"); w.put(a, "src/x.mjs", "하나\n둘!\n셋\n"); w.put(a, ".orch/CASES.md", "| 경우 |");
      if (commits) { w.g(a)("add", "-A"); w.g(a)("commit", "-qm", "AI 커밋"); w.put(a, "src/b.mjs", "뒤에 더 씀\n"); }
      await cli(save, a, { env: { CLAUDE_OK: "success" } });
      const b = w.clone("b"), git = w.g(b), before = git("rev-parse", "HEAD");
      const d = await takeDraft({ n: 7, step: stepOf({ done_when: ["새 기준"] }), git });
      assert.match(d.note, /새 기준/);
      assert.equal(git("rev-parse", "HEAD"), before, "커밋은 그대로");
      assert.equal(git("diff", "--cached", "--name-only"), "");
      assert.equal(fs.readFileSync(path.join(b, "src/a.mjs"), "utf8"), "export const a = 1;\n");
      assert.match(git("diff"), /둘!/); assert.ok(fs.existsSync(path.join(b, ".orch/CASES.md")));
      if (commits) assert.ok(fs.existsSync(path.join(b, "src/b.mjs")));
      assert.equal(w.has(7), false, "쓴 갈래는 지움");
      assert.equal(await takeDraft({ n: 7, step: stepOf(), git }), null, "두 번째는 없음");
    } finally { w.end(); }
  }
});

test("2.253.0 [실패·없음] AI가 실패했거나 아무것도 안 썼거나 멈춤을 적었으면 실패로 올리고, 구현 준비는 폴더를 그대로 둔다", async () => {
  for (const [k, prep, ok] of [["AI 실패", (w, a) => w.put(a, "src/a.mjs", "반쯤"), "failure"], ["안 씀", () => {}, "success"], ["멈춤", (w, a) => { w.put(a, "src/a.mjs", "x"); w.put(a, ".orch/BLOCKED.md", "사람 판단"); }, "success"]]) {
    const w = world();
    try {
      const a = w.clone("a"); await cli(start, a); prep(w, a); await cli(save, a, { env: { CLAUDE_OK: ok } });
      const b = w.clone("b"), git = w.g(b);
      assert.equal(await takeDraft({ n: 7, step: stepOf(), git }), null, k);
      assert.equal(git("status", "--porcelain"), "", k); assert.equal(w.has(7), false, k);
    } finally { w.end(); }
  }
});

test("2.253.0 [겹침] 그사이 main이 같은 곳을 고쳐 초안이 안 얹히면 폴더를 되돌리고 처음부터 쓴다", async () => {
  const w = world();
  try {
    const a = w.clone("a"); await cli(start, a); w.put(a, "src/x.mjs", "하나\n둘 초안\n셋\n"); w.put(a, "src/new.mjs", "새 파일"); await cli(save, a, { env: { CLAUDE_OK: "success" } });
    w.put(w.seed, "src/x.mjs", "하나\n둘 main\n셋\n"); w.s("commit", "-qam", "main이 먼저"); w.s("push", "-q", "origin", "main");
    const b = w.clone("b"), git = w.g(b);
    assert.equal(await takeDraft({ n: 7, step: stepOf(), git }), null);
    assert.equal(git("status", "--porcelain"), ""); assert.equal(fs.readFileSync(path.join(b, "src/x.mjs"), "utf8"), "하나\n둘 main\n셋\n"); assert.ok(!fs.existsSync(path.join(b, "src/new.mjs")));
  } finally { w.end(); }
});

test("2.253.0 [경계·잘림] 쓰는 중이면 끝날 때까지 기다리되, 상한이 넘거나 끊긴 초안이면 기다리지 않는다", async () => {
  const w = world();
  try {
    const a = w.clone("a"); await cli(start, a);
    const b = w.clone("b"), git = w.g(b), t0 = Date.now(); let t = t0, naps = 0;
    const args = { n: 7, step: stepOf(), git, now: () => t };
    assert.equal(await takeDraft({ ...args, sleep: async (ms) => { t += ms; naps++; } }), null, "안 끝남");
    assert.equal(naps, TIMERS.draftWaitMin * 6); assert.equal(w.has(7), false, "포기하면 갈래를 지움");
    w.put(a, "src/a.mjs", "늦게 씀\n"); await cli(save, a, { env: { CLAUDE_OK: "success" } }); assert.equal(w.has(7), false, "뒤늦게 끝난 초안은 올리지 않음");
    w.g(a)("reset", "-q", "--hard", "origin/main"); await cli(start, a); const t1 = Date.now(); t = t1;
    t = t1 + (TIMERS.draftStaleMin + 1) * 60_000; naps = 0;
    assert.equal(await takeDraft({ ...args, sleep: async () => { naps++; } }), null, "끊김"); assert.equal(naps, 0); assert.equal(w.has(7), false, "끊긴 것도 갈래를 지움");
    w.g(a)("reset", "-q", "--hard", "origin/main"); await cli(start, a); t = Date.now(); w.put(a, "src/a.mjs", "다 씀\n");
    const d = await takeDraft({ ...args, sleep: async (ms) => { t += ms; await cli(save, a, { env: { CLAUDE_OK: "success" } }); } });
    assert.ok(d?.note); assert.equal(fs.readFileSync(path.join(b, "src/a.mjs"), "utf8"), "다 씀\n");
  } finally { w.end(); }
});

test("2.253.0 [겹침] 초안이 구현보다 몇 분 먼저 시작했든, 기다리다 포기하면 갈래를 지워 뒤늦게 끝난 초안이 올라가지 않고 다시 시작한 구현이 줍지 않는다", async () => {
  for (const age of [4, 6, 10]) {
    const w = world();
    try {
      const a = w.clone("a"), b = w.clone("b"), git = w.g(b); await cli(start, a);
      let t = Date.now() + age * 60_000; const t0 = t;
      assert.equal(await takeDraft({ n: 7, step: stepOf(), git, now: () => t, sleep: async (ms) => { t += ms * 12; } }), null, `${age}분`);   // 2분씩 건너뛰며 기다림
      assert.ok(t - t0 >= 14 * 60_000, `${age}분: 끝까지 기다림`); assert.equal(w.has(7), false, `${age}분: 갈래를 지움`);
      w.put(a, "src/a.mjs", "늦게 씀\n"); await cli(save, a, { env: { CLAUDE_OK: "success" } });
      assert.equal(w.has(7), false, `${age}분: 늦은 초안을 올리지 않음`); assert.equal(await takeDraft({ n: 7, step: stepOf({ task: "다시 쓴 계획" }), git }), null);
    } finally { w.end(); }
  }
});

test("2.253.0 [빈 값] 표시가 없는 초안 갈래는 쓰지 않고 지운다", async () => {
  const w = world();
  try { w.s("push", "-q", "origin", `main:refs/heads/${draftBranch(7)}`); assert.equal(await takeDraft({ n: 7, step: stepOf(), git: w.g(w.clone("b")) }), null); assert.equal(w.has(7), false); } finally { w.end(); }
});

test("2.253.0 [되풀이·겹침] 첫 감사가 다시 불려도 쓰는 중이거나 같은 글로 써 둔 초안이 있으면 또 쓰지 않고, 글이 바뀌었거나 실패했으면 다시 쓴다", async () => {
  const w = world();
  try {
    const a = w.clone("a"), b = w.clone("b"), again = async (o) => { let r; await cli(() => { r = startDraft(stepOf(o)); }, b); return r; };
    await cli(start, a); assert.match(await again(), /쓰는 중/);
    w.put(a, "src/a.mjs", "첫째\n"); await cli(save, a, { env: { CLAUDE_OK: "success" } });
    assert.match(await again(), /이미 써 둔/);
    assert.equal(await again({ done_when: ["src/a.mjs가 있다", "테스트가 통과한다", "0도 받는다"] }), null, "완료 기준만 바뀜");
    w.put(b, "src/a.mjs", "완료 기준\n"); await cli(save, b, { env: { CLAUDE_OK: "success" } }); w.g(b)("reset", "-q", "--hard", "origin/main");
    assert.equal(await again({ task: "다른 일" }), null, "글이 바뀜");
    w.put(b, "src/a.mjs", "둘째\n"); await cli(save, b, { env: { CLAUDE_OK: "success" } });
    const c = w.clone("c"); await takeDraft({ n: 7, step: stepOf(), git: w.g(c) });
    assert.equal(fs.readFileSync(path.join(c, "src/a.mjs"), "utf8"), "둘째\n");
  } finally { w.end(); }
});

test("2.253.0 [겹침] 모든 순서: 초안 부르기 셋(A, 다른 글 B, 다시 A)이 앞 부르기가 쓰는 중·성공·실패인 모든 때에 와도, 쓰는 중이거나 같은 글이 있을 때만 건너뛰고 마지막에 올라간 초안의 글을 이어받는다", async () => {
  for (const one of ["writing", "done", "failed"]) for (const two of ["writing", "done", "failed"]) {
    const w = world(), label = `${one} → ${two}`;
    try {
      let left = null;   // 갈래에 남은 것: [상태, 글]
      const texts = ["A", "B", "A"], ends = [one, two, "done"];
      for (let i = 0; i < 3; i++) {
        const dir = w.clone(`c${i}`), task = texts[i]; let why;
        await cli(() => { why = startDraft(stepOf({ task })); }, dir);
        const skip = left?.[0] === "writing" || (left?.[0] === "done" && left[1] === task);
        assert.equal(why === null, !skip, `${label}: ${i + 1}번째 (${why})`);
        if (skip) continue;
        left = ["writing", task]; if (ends[i] === "writing") continue;
        w.put(dir, "src/a.mjs", `${task}${i}\n`); await cli(save, dir, { env: { CLAUDE_OK: ends[i] === "done" ? "success" : "failure" } }); left = [ends[i], task];
      }
      const b = w.clone("b"); let t = Date.now(); const d = await takeDraft({ n: 7, step: stepOf({ task: "A" }), git: w.g(b), now: () => t, waitMs: 20_000, sleep: async (ms) => { t += ms; } });
      assert.equal(!!d, left[0] === "done", label); if (d) assert.equal(/글은 바뀌지 않았다/.test(d.note), left[1] === "A", label);
    } finally { w.end(); }
  }
});

test("2.253.0 [경계] 딱 그 시각: 쓴 지 딱 25분·딱 3시간이면 아직 쓰고, 1밀리초라도 지나면 안 쓴다", async () => {
  const w = world();
  try {
    const a = w.clone("a"), b = w.clone("b"), git = w.g(b), at = () => { git("fetch", "-q", "origin", draftBranch(7)); return Date.parse(parseDraft(git("log", "-1", "--format=%B", "FETCH_HEAD")).at); };
    await cli(start, a); let naps = 0; const wait = (now) => takeDraft({ n: 7, step: stepOf(), git, now: () => now, waitMs: 1, sleep: async () => { naps++; throw new Error("기다림"); } });
    await assert.rejects(wait(at() + TIMERS.draftStaleMin * 60_000), /기다림/); assert.equal(await wait(at() + TIMERS.draftStaleMin * 60_000 + 1), null); assert.equal(naps, 1);
    await cli(start, a); w.put(a, "src/a.mjs", "x\n"); await cli(save, a, { env: { CLAUDE_OK: "success" } }); const done = at();
    assert.ok(await takeDraft({ n: 7, step: stepOf(), git, now: () => done + TIMERS.draftKeepMin * 60_000 }));
  } finally { w.end(); }
});

test("2.253.0 [경계] 다 쓴 지 3시간이 넘은 초안은 버린다(취소하고 다시 쓴 계획이 옛 초안을 줍지 않게)", async () => {
  const w = world();
  try {
    const a = w.clone("a"); await cli(start, a); w.put(a, "src/a.mjs", "옛것\n"); await cli(save, a, { env: { CLAUDE_OK: "success" } });
    const b = w.clone("b"), git = w.g(b);
    assert.equal(await takeDraft({ n: 7, step: stepOf(), git, now: () => Date.now() + (TIMERS.draftKeepMin + 1) * 60_000 }), null);
    assert.equal(git("status", "--porcelain"), ""); assert.equal(w.has(7), false);
  } finally { w.end(); }
});

test("2.253.0 [실패] 보호 경로나 의존성 목록을 바꾼 초안은 이름에 한글이 있어도 올리지 않고 실패로 남긴다", async () => {
  for (const f of [".github/workflows/x.yml", "package.json", "requirements.txt", "requirements/base.txt", ".npmrc", ".github/workflows/한글.yml", "scripts/orch/메모.mjs", "앱/package.json", "서버/requirements.txt"]) {
    const w = world();
    try {
      const a = w.clone("a"); await cli(start, a); w.put(a, "src/a.mjs", "x"); w.put(a, f, "on: push\n"); await cli(save, a, { env: { CLAUDE_OK: "success" } });
      const b = w.clone("b"), git = w.g(b); git("fetch", "-q", "origin", draftBranch(7));
      assert.equal(parseDraft(git("log", "-1", "--format=%B", "FETCH_HEAD")).state, "failed", f);
      assert.equal(git("diff", "--name-only", "origin/main", "FETCH_HEAD"), "", f);
    } finally { w.end(); }
  }
});

test("2.253.0 [경로·겹침] 초안은 구현 워크플로를 스텝 draft로 부르고, 커밋·미리 검수·경우 표와 엔진 상태는 건드리지 않는다", () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  const pr = read("../../.github/workflows/engine-plan-review.yml"), work = read("../../.github/workflows/engine-claude-work.yml"), main = read("./main.mjs");
  assert.match(pr, /if: steps\.prep\.outputs\.draft == 'true'\n\s+continue-on-error: true[\s\S]*?inputs\[step\]=draft/);
  const steps = work.split(/\n      - /), named = (n) => steps.find((s) => s.startsWith(`name: ${n}`));
  for (const n of ["Case check", "Pre-review gate", "Commit and push"]) assert.match(named(n), /if: [^\n]*inputs\.step != 'draft'/, n);
  assert.match(named("Push the draft"), /if: always\(\) && inputs\.step == 'draft'/);
  assert.match(main, /draftOn\(env\) && \(st\.attempt \?\? 1\) === 1 && step === run\.plan\.steps\[0\]\.id/);
  assert.match(main, /async function prepare\(\) \{\n  if \(env\.STEP === DRAFT_STEP\) return prepareDraft/);
  assert.match(main, /if \(env\.STEP === DRAFT_STEP\) return log\(/);
  assert.equal(isDraftTitle("claude-work #12 implement step draft"), true);
  for (const t of ["claude-work #12 implement step 1", "claude-work #12 fix step 2 (codex)", null]) assert.equal(isDraftTitle(t), false, String(t));
});
