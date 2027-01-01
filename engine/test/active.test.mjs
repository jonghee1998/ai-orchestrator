import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { active } from "../active.mjs";
import { LABEL, newState, render } from "../state.mjs";

test("내보내기 전에: 도는 작업과 쉬는 작업을 카드 상태로 가르고, 끝난 것과 남이 쓴 것은 안 센다", () => {
  const card = (label, x, login = "o") => ({ label, comments: x && [{ user: { login }, body: render({ ...newState(0), ...x }) }] });
  const cards = {
    1: card(LABEL.run, { phase: "check", sent: 0 }),   // 실행이 목록에 아직 안 보여도 도는 것
    2: card(LABEL.photo, { phase: "ask", ask: { at: 1 } }), 3: card(LABEL.run, { phase: "make", held: 1 }),   // 물음, 한도나 멈춤
    4: card(LABEL.done, { phase: "done" }), 5: card(LABEL.human, { phase: "make" }, "남"), 6: card(LABEL.go), 7: { ...card(LABEL.run, { phase: "make" }), pull_request: {} },
  };
  const all = (p) => (/comments/.test(p) ? cards[/issues\/(\d+)/.exec(p)[1]].comments ?? [] : Object.entries(cards).filter(([, c]) => p.endsWith(`labels=${encodeURIComponent(c.label)}`)).map(([n, c]) => ({ number: Number(n), labels: [{ name: c.label }], pull_request: c.pull_request })));
  assert.deepEqual(active(["o/r"], all), { run: ["o/r #1"], wait: ["o/r #3", "o/r #2"] });
});

test("되돌리기: 내보내기 전 커밋을 주든 이미 내보낸 커밋을 주든 그 내용이 engine-live에 올라간다", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "rel-")), w = path.join(d, "w"), env = { ...process.env, GIT_AUTHOR_NAME: "o", GIT_AUTHOR_EMAIL: "o@x", GIT_COMMITTER_NAME: "o", GIT_COMMITTER_EMAIL: "o@x" };
  delete env.NODE_TEST_CONTEXT;   // 안에서 도는 시험이 이 시험의 일부로 세어지지 않게
  const git = (...a) => execFileSync("git", a, { cwd: w, env, encoding: "utf8" }).trim(), put = (f, t) => { fs.mkdirSync(path.dirname(path.join(w, f)), { recursive: true }); fs.writeFileSync(path.join(w, f), t); };
  execFileSync("git", ["init", "-q", "--bare", path.join(d, "o.git")]); execFileSync("git", ["init", "-q", w]); git("remote", "add", "origin", path.join(d, "o.git"));
  put("engine/release.sh", fs.readFileSync(new URL("../release.sh", import.meta.url))); put("engine/test/a.test.mjs", ""); put("engine/figure.mjs", "console.log(1)"); put("engine/figure.json", "1\n");
  for (const f of [".github/workflows/next.yml", "engine/caller/orch.yml"]) put(f, "uses: a@engine-next\n");
  git("add", "-A"); git("commit", "-qm", "앞 엔진"); const before = git("rev-parse", "HEAD");
  const back = (to) => { execFileSync("bash", ["engine/release.sh", to], { cwd: w, env, stdio: "pipe" }); return git("ls-remote", "origin", "refs/heads/engine-live").split("\t")[0]; };
  git("push", "-q", "origin", "HEAD:refs/heads/engine-next"); const live = back(before);
  assert.equal(git("show", `${live}:engine/caller/orch.yml`), "uses: a@engine-live");
  put("engine/caller/orch.yml", "uses: a@engine-next # 새 엔진\n"); git("commit", "-qam", "새 엔진"); back(git("rev-parse", "HEAD"));
  for (const to of [before, live]) assert.equal(git("rev-parse", `${back(to)}^{tree}`), git("rev-parse", `${live}^{tree}`));
});
