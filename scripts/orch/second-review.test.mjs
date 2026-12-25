import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { start, wait, leftovers } from "./second-review.mjs";

const NODE = process.execPath;
/** 가짜 claude를 HOME에 두고 진짜 셸로 돌린다. */
function box(fake, first) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "second-")), bin = path.join(dir, ".orch-cli/claude/bin");
  fs.mkdirSync(bin, { recursive: true }); fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash\n${fake}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "second-prompt.md"), "지시 글");
  fs.mkdirSync(path.join(dir, ".orch")); if (first) fs.writeFileSync(path.join(dir, ".orch/REVIEW.json"), JSON.stringify({ verdict: first }));
  return { dir, env: { ...process.env, HOME: dir, RUNNER_TEMP: dir, ARGS: '--max-turns 40 --tools "Read,Bash"' }, json: () => JSON.parse(fs.readFileSync(path.join(dir, "second.json"), "utf8")) };
}
const inDir = async (dir, f) => { const back = process.cwd(); process.chdir(dir); try { return await f(); } finally { process.chdir(back); } };
const quick = { failMs: 300, passMs: 20_000, stepMs: 50 };

test("2.266.0 두 번째 검수: 지시와 인자를 그대로 받고, 끝나면 바로 기록을 모은다", async () => {
  const b = box(`echo "{\\"args\\":$#,\\"said\\":\\"$(cat)\\"}"`);
  start(b.env); const r = await inDir(b.dir, () => wait(b.env, quick));
  assert.deepEqual([r.started, r.code, r.left], [true, "0", 0]); assert.deepEqual(b.json(), [{ args: 8, said: "지시 글" }]);
});

test("2.266.0 [겹침·권한] 기다리기가 끝나면 둘째 검수의 프로세스가 하나도 남지 않는다: 세션을 새로 연 것, 부모가 살아 있고 환경을 비운 것까지", { skip: process.platform !== "linux" }, async () => {
  const b = box(`echo '{"ok":1}'\nsetsid sleep 300 &\n${JSON.stringify(NODE)} -e 'require("child_process").spawn("sleep",["301"],{env:{},detached:true,stdio:"ignore"}); setInterval(()=>{},1000)'`, "FAIL");
  const pid = start(b.env); for (let i = 0; i < 100 && leftovers(pid).length < 5; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(leftovers(pid).length >= 5, "가짜 프로세스가 떴는지");
  const r = await inDir(b.dir, () => wait(b.env, quick));
  assert.deepEqual([r.code, r.left, leftovers(pid)], [null, 0, []]); assert.deepEqual(b.json(), [{ ok: 1 }], "끊겨도 그때까지의 기록은 모은다");
});

test("2.266.0 [겹침·권한] 러너에서는 시작한 뒤 새로 생긴 같은 사용자의 프로세스를 모두 찾는다: 환경을 비우고 부모가 먼저 끝난 것도. 전부터 있던 것·다른 사용자·나와 내 부모는 아님", () => {
  const proc = fs.mkdtempSync(path.join(os.tmpdir(), "proc-")), put = (pid, ppid, born, env = "") => { const d = path.join(proc, String(pid)); fs.mkdirSync(d); fs.writeFileSync(path.join(d, "stat"), `${pid} (a) b) S ${ppid} ${Array(17).fill(0).join(" ")} ${born} 0`); fs.writeFileSync(path.join(d, "environ"), env); };
  put(1, 0, 1); put(10, 1, 5); put(20, 10, 90); put(21, 20, 91); put(30, 1, 50, "A=1\0ORCH_SECOND_REVIEW=1\0"); put(31, 30, 51); put(40, 1, 60); put(50, 1, 70); put(60, 1, 80);
  const at = (o) => leftovers(30, { proc, self: 21, uidOf: (d) => (d.endsWith("/60") ? 0 : 1000), ...o }).sort((a, b) => a - b);
  assert.deepEqual(at({}), [30, 31]); assert.deepEqual(at({ before: ["1:1", "10:5", "40:2"] }), [30, 31, 40, 50], "번호를 다시 쓴 것(40)은 새것");
});

test("2.266.0 [없음·잘림] 시작하지 못했으면 기다리지 않고, 잘린 줄은 건너뛰고 기록한다", async () => {
  const none = box("true"), at = Date.now(); assert.deepEqual(await inDir(none.dir, () => wait(none.env)), { started: false }); assert.ok(Date.now() - at < 1000);
  const cut = box(`printf '{"a":1}\\n{"b":'; exit 3`); start(cut.env); const r = await inDir(cut.dir, () => wait(cut.env, quick)); assert.deepEqual([r.code, cut.json()], ["3", [{ a: 1 }]]);
});

test("2.266.0 명령으로도 돈다(start·wait)", () => {
  const b = box("echo '{}'"), run = (c) => spawnSync(NODE, [fileURLToPath(new URL("./second-review.mjs", import.meta.url)), c], { cwd: b.dir, env: b.env, encoding: "utf8" });
  assert.equal(run("wait").status, 0); assert.match(run("start").stdout, /pid \d+/); const w = run("wait"); assert.equal(w.status, 0, w.stderr); assert.match(w.stdout, /종료 코드: 0/); assert.equal(run("x").status, 2);
});

test("2.266.0 [권한·순서] 워크플로: 둘째 검수가 도는 동안에는 첫 검수 말고 GitHub 토큰을 받는 단계가 돌지 않는다", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-claude-review.yml", import.meta.url), "utf8").replace(/^\s*#.*\n/gm, "");
  const steps = y.split(/\n(?=      - (?:name|uses):)/), at = (s) => steps.findIndex((x) => x.includes(s));
  const a = at("second-review.mjs\" start"), c = at("uses: anthropics/claude-code-action"), w = at("second-review.mjs\" wait");
  assert.deepEqual([c - a, w - c], [1, 2], "시작 → 첫 검수 → 토큰 양 기록(비밀 값 없음) → 기다리기가 바로 이어진다");
  for (const i of [a, w - 1, w]) assert.doesNotMatch(steps[i], /BOT_PAT|github\.token|GH_TOKEN|READ_TOKEN/);
  assert.match(steps[w], /wait --all$/m); assert.match(steps[w], /always\(\)[^\n]*steps\.second_start\.outcome == 'success'/); assert.match(steps[a], /CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1'/);
  assert.match(steps[at("step-review-2")], /set \+e/);
});
