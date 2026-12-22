// pw-install.sh(엔진 2.170.0)를 가짜 npx·sudo·pgrep로 실제로 돌려 본다. 진짜 설치·sudo는 하지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "pw-install.sh");
const root = path.join(here, "..", "..");

// npxPlan: 시도마다 "ok" | "fail" | "hang". pgrepBusy: pgrep가 '남아 있음'을 몇 번 답할지.
function run(args, { npxPlan = ["ok"], pgrepBusy = 0, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-install-"));
  const log = path.join(dir, "log");
  const n = path.join(dir, "npx-count");
  const p = path.join(dir, "pgrep-count");
  fs.writeFileSync(n, "0"); fs.writeFileSync(p, "0");
  const plan = npxPlan.join(" ");
  const w = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, `#!/usr/bin/env bash\n${body}\n`); fs.chmodSync(f, 0o755); };
  w("npx", `c=$(( $(cat '${n}') + 1 )); echo $c > '${n}'; echo "npx $*" >> '${log}'; set -- ${plan}; shift $(( c - 1 )); case "\${1:-fail}" in ok) exit 0;; hang) sleep 30;; *) exit 1;; esac`);
  w("sudo", `echo "sudo $*" >> '${log}'; exit 0`);
  w("pgrep", `c=$(( $(cat '${p}') + 1 )); echo $c > '${p}'; echo "pgrep $*" >> '${log}'; [ $c -le ${pgrepBusy} ] && exit 0; exit 1`);
  w("sleep", `[ "$1" = 30 ] && exec /bin/sleep 30; exit 0`);
  const r = spawnSync("bash", [script, ...args], { encoding: "utf8", timeout: 20000, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PW_TRY_SEC: "1", ...env } });
  const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, lines, err: r.stderr, out: r.stdout };
}

test("2.170.0 [경로] 첫 설치가 되면 정리·두 번째 설치 없이 끝", () => {
  const r = run(["chromium", "webkit"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ["npx playwright install --with-deps chromium webkit"]);
});

test("2.170.0 [버그] 첫 설치가 멈춰 끊기면(#847) 남은 apt-get을 기다리고 → 끄고 → dpkg 잠금 정리 → 한 번 더", () => {
  const r = run(["chromium", "webkit"], { npxPlan: ["hang", "ok"], pgrepBusy: 2 });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.lines, [
    "npx playwright install --with-deps chromium webkit",
    "pgrep -x apt-get|apt|dpkg",
    "pgrep -x apt-get|apt|dpkg",
    "pgrep -x apt-get|apt|dpkg",
    "sudo pkill -x apt-get|apt|dpkg",
    "sudo dpkg --configure -a",
    "npx playwright install --with-deps chromium webkit",
  ]);
  assert.match(r.out, /::warning::/);
});

test("2.170.0 [경계] 남은 설치를 기다리는 건 PW_WAIT_ROUNDS번까지만, 그 뒤엔 끄고 진행", () => {
  const r = run(["chromium"], { npxPlan: ["fail", "ok"], pgrepBusy: 99, env: { PW_WAIT_ROUNDS: "3" } });
  assert.equal(r.code, 0);
  assert.equal(r.lines.filter((l) => l.startsWith("pgrep")).length, 3);
  assert.ok(r.lines.indexOf("sudo pkill -x apt-get|apt|dpkg") > r.lines.lastIndexOf("pgrep -x apt-get|apt|dpkg"));
});

test("2.170.0 [실패] 두 번째도 안 되면 실패로 끝남(부르는 쪽이 예전처럼 처리), 세 번째는 없음", () => {
  const r = run(["chromium", "webkit"], { npxPlan: ["fail", "fail", "ok"] });
  assert.notEqual(r.code, 0);
  assert.equal(r.lines.filter((l) => l.startsWith("npx")).length, 2);
});

test("2.170.0 [빈 값]·[없음] 브라우저 없음·모르는 이름·옵션 흉내는 설치하지 않고 2로 끝", () => {
  for (const args of [[], ["safari"], ["--force"], ["chromium", "webkit; rm -rf /"], [""]]) {
    const r = run(args);
    assert.equal(r.code, 2, JSON.stringify(args));
    assert.deepEqual(r.lines, [], JSON.stringify(args));
  }
});

test("2.170.0 [경로] 허브 CI·구현 잡이 이 스크립트를 쓰고, 단계 시간 제한이 두 번 시도 + 기다림을 덮음", () => {
  const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const work = fs.readFileSync(path.join(root, ".github/workflows/engine-claude-work.yml"), "utf8");
  assert.match(ci, /run: bash scripts\/orch\/pw-install\.sh chromium webkit/);
  assert.match(work, /run: bash "\$RUNNER_TEMP\/orch\/pw-install\.sh" chromium/);
  for (const [name, y] of [["ci", ci], ["work", work]]) {
    const at = y.search(/run: bash \S*pw-install\.sh/);
    const step = y.slice(y.lastIndexOf("- name:", at), at);
    const min = Number(/timeout-minutes: (\d+)/.exec(step)?.[1]);
    assert.ok(min * 60 >= 2 * 360 + 120 + 20, `${name} 단계 ${min}분`);
  }
  assert.doesNotMatch(ci, /npx playwright install/, "허브 CI에 따로 된 설치 명령이 남지 않음");
});
