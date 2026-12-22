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

// npxPlan: 시도마다 "ok" | "fail" | "hang".
// apt: 남은 apt-get·dpkg 흉내 — "none"(없음) | "finishes:N"(pgrep N번 동안 남았다가 스스로 끝남)
//      | "term:K"(끄라는 신호를 받은 뒤에도 pgrep K번 동안 남음) | "kill"(끄라는 신호는 무시, 강제로만 끝남)
function run(args, { npxPlan = ["ok"], apt = "none", env = {}, mirrors = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-install-"));
  const mfile = path.join(dir, "apt-mirrors.txt");
  if (mirrors != null) fs.writeFileSync(mfile, mirrors);
  const log = path.join(dir, "log");
  const n = path.join(dir, "npx-count");
  const st = path.join(dir, "state");
  fs.writeFileSync(n, "0");
  const [mode, num = "0"] = apt.split(":");
  fs.writeFileSync(st, JSON.stringify({ mode, num: Number(num), calls: 0, term: false, kill: false, after: 0 }));
  const plan = npxPlan.join(" ");
  const w = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, `#!/usr/bin/env bash\n${body}\n`); fs.chmodSync(f, 0o755); };
  w("npx", `c=$(( $(cat '${n}') + 1 )); echo $c > '${n}'; echo "npx $*" >> '${log}'; set -- ${plan}; shift $(( c - 1 )); case "\${1:-fail}" in ok) exit 0;; hang) sleep 30;; *) exit 1;; esac`);
  const node = process.execPath;
  w("sudo", `echo "sudo $*" >> '${log}'; if [ "$1" = tee ]; then case "$2" in '${dir}'/*) cat > "$2";; *) cat > /dev/null;; esac; exit 0; fi; [ -n "\${FAKE_DPKG_HANG:-}" ] && [ "$1" = dpkg ] && exec /bin/sleep 30; '${node}' -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1]));const a=process.argv.slice(2).join(" ");if(a.includes("-TERM"))s.term=true;if(a.includes("-KILL"))s.kill=true;fs.writeFileSync(process.argv[1],JSON.stringify(s))' '${st}' "$@"; exit 0`);
  w("pgrep", `echo "pgrep $*" >> '${log}'; exec '${node}' -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1]));s.calls++;let busy=false;if(s.mode==="finishes")busy=s.calls<=s.num;else if(s.mode==="term"){if(!s.term)busy=true;else{s.after++;busy=s.after<=s.num;}}else if(s.mode==="kill")busy=!s.kill;fs.writeFileSync(process.argv[1],JSON.stringify(s));process.exit(busy?0:1)' '${st}'`);
  w("sleep", `[ "$1" = 30 ] && exec /bin/sleep 30; exit 0`);
  const r = spawnSync("bash", [script, ...args], { encoding: "utf8", timeout: 20000, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PW_TRY_SEC: "1", PW_APT_MIRRORS: mfile, ...env } });
  const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  const mirrorsAfter = fs.existsSync(mfile) ? fs.readFileSync(mfile, "utf8") : null;
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, lines, err: r.stderr, out: r.stdout, mirrorsAfter };
}
const NPX = "npx playwright install --with-deps chromium webkit";
const PG = "pgrep -x apt-get|apt|dpkg";
const count = (lines, l) => lines.filter((x) => x === l).length;

test("2.170.0 [경로] 첫 설치가 되면 정리·두 번째 설치 없이 끝", () => {
  const r = run(["chromium", "webkit"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, [NPX]);
});

test("2.170.0 [버그] 첫 설치가 멈춰 끊기면(#847) 남은 apt-get이 스스로 끝나길 기다렸다가 → dpkg 잠금 정리 → 한 번 더(끄지 않음)", () => {
  const r = run(["chromium", "webkit"], { npxPlan: ["hang", "ok"], apt: "finishes:2" });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.lines, [NPX, PG, PG, PG, PG, "sudo dpkg --configure -a", NPX]);
  assert.match(r.out, /::warning::/);
});

test("2.170.0 [순서] 기다려도 남으면 끄라고 알리고, 실제로 끝날 때까지 기다린 뒤에야 잠금 정리·다시 깔기(#850 검수 지적)", () => {
  const r = run(["chromium", "webkit"], { npxPlan: ["fail", "ok"], apt: "term:3", env: { PW_WAIT_ROUNDS: "2" } });
  assert.equal(r.code, 0, r.err);
  const term = r.lines.indexOf("sudo pkill -TERM -x apt-get|apt|dpkg");
  const fix = r.lines.indexOf("sudo dpkg --configure -a");
  assert.ok(term > 0 && fix > term);
  // 신호 뒤 pgrep: 3번 남음 + 1번 없음(기다림 끝) + 강제로 끌지 확인 1번, 그 뒤에야 정리
  assert.equal(count(r.lines.slice(term, fix), PG), 5);
  assert.equal(count(r.lines, "sudo pkill -KILL -x apt-get|apt|dpkg"), 0, "끝났으면 강제로 끄지 않음");
  assert.equal(r.lines.at(-1), NPX);
});

test("2.170.0 [경계] 끄라는 신호를 무시하면 PW_KILL_ROUNDS번 기다린 뒤 강제로 끄고, 끝난 걸 본 뒤 정리", () => {
  const r = run(["chromium"], { npxPlan: ["fail", "ok"], apt: "kill", env: { PW_WAIT_ROUNDS: "3", PW_KILL_ROUNDS: "4" } });
  assert.equal(r.code, 0, r.err);
  const term = r.lines.indexOf("sudo pkill -TERM -x apt-get|apt|dpkg");
  const kill = r.lines.indexOf("sudo pkill -KILL -x apt-get|apt|dpkg");
  const fix = r.lines.indexOf("sudo dpkg --configure -a");
  assert.ok(term > 0 && kill > term && fix > kill);
  assert.equal(count(r.lines.slice(0, term), PG), 3 + 1, "기다림 3번 + 남았는지 확인 1번");
  assert.equal(count(r.lines.slice(term, kill), PG), 4 + 1, "신호 뒤 4번 기다림 + 남았는지 확인 1번");
  assert.equal(count(r.lines.slice(kill, fix), PG), 1, "강제로 끈 뒤 끝난 것 확인");
});

test("2.170.0 [경계] 아무것도 끝나지 않아도 기다림은 상한까지만 하고 설치로 넘어감(멈추지 않음)", () => {
  // 강제로 꺼도 끝나지 않는 경우(남은 설치가 아주 오래 남음)
  const r = run(["chromium"], { npxPlan: ["fail", "ok"], apt: "finishes:999", env: { PW_WAIT_ROUNDS: "2", PW_KILL_ROUNDS: "2" } });
  assert.equal(r.code, 0);
  assert.equal(count(r.lines, PG), 2 + 1 + 2 + 1 + 2, "기다림 2 + 확인 1 + 신호 뒤 2 + 확인 1 + 강제 뒤 2");
  assert.equal(r.lines.at(-1), "npx playwright install --with-deps chromium");
});

test("2.170.0 [실패] 잠금 정리(dpkg --configure -a)가 멈추면 PW_FIX_SEC에서 끊고 두 번째 설치로(#851 검수 지적)", () => {
  const t0 = Date.now();
  const r = run(["chromium", "webkit"], { npxPlan: ["fail", "ok"], env: { PW_FIX_SEC: "1", FAKE_DPKG_HANG: "1" } });
  assert.equal(r.code, 0, r.err);
  assert.ok(Date.now() - t0 < 15000, "정리가 30초 멈춰도 기다리지 않음");
  assert.deepEqual(r.lines.slice(-2), ["sudo dpkg --configure -a", NPX]);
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
    assert.ok(min * 60 >= 2 * (360 + 10) + 24 * 5 + 2 * 15 + (60 + 10), `${name} 단계 ${min}분`);
  }
  assert.doesNotMatch(ci, /npx playwright install/, "허브 CI에 따로 된 설치 명령이 남지 않음");
});

// 2.178.0: 시스템 패키지(.deb) 보관 — 12-23 퀀트 #671: 우분투 미러가 약 100KB/s라 webkit용 140MB를 두 번 다 6분 안에 못 받아 화면 검사 실패.
function cacheDirs(cached = [], downloaded = []) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pw-cache-"));
  const cache = path.join(d, "cache"), arch = path.join(d, "arch");
  fs.mkdirSync(cache); fs.mkdirSync(arch);
  for (const f of cached) fs.writeFileSync(path.join(cache, f), "c");
  for (const f of downloaded) fs.writeFileSync(path.join(arch, f), "d");
  return { d, cache, arch, env: { PW_APT_CACHE: cache, PW_APT_ARCHIVES: arch } };
}

test("2.178.0 [경로] 보관한 .deb가 있으면 설치 전에 apt 받기 폴더로 꺼내고, 설치가 되면 받은 .deb를 보관 폴더에 모은다", () => {
  const c = cacheDirs(["a.deb", "b.deb"], ["b.deb", "new.deb"]);
  const r = run(["chromium", "webkit"], { env: c.env });
  assert.equal(r.code, 0, r.err);
  const cp = r.lines.findIndex((l) => l.startsWith("sudo cp -n "));
  assert.ok(cp >= 0 && cp < r.lines.indexOf(NPX), "꺼내기가 설치보다 먼저");
  assert.match(r.lines[cp], new RegExp(`a\\.deb .*b\\.deb ${c.arch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/$`));
  assert.ok(r.lines.some((l) => l === "sudo tee /etc/apt/apt.conf.d/99orch-keep-debs"), "apt-get이 받은 .deb를 지우지 않게");
  assert.match(r.out, /보관한 시스템 패키지 2개를 꺼냄/);
  assert.deepEqual(fs.readdirSync(c.cache).sort(), ["a.deb", "b.deb", "new.deb"], "받은 것 모음(있던 것은 그대로)");
  assert.equal(fs.readFileSync(path.join(c.cache, "b.deb"), "utf8"), "c", "있던 파일은 덮지 않음(-n)");
  fs.rmSync(c.d, { recursive: true, force: true });
});

test("2.178.0 [없음] 보관한 .deb가 없으면 꺼내기 없이 설치하고 받은 것을 모은다, PW_APT_CACHE가 없으면 예전과 같다", () => {
  const c = cacheDirs([], ["x.deb"]);
  const r = run(["chromium"], { env: c.env });
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.lines.some((l) => l.startsWith("sudo cp")), "꺼낼 것 없음");
  assert.match(r.out, /보관한 시스템 패키지 없음/);
  assert.deepEqual(fs.readdirSync(c.cache), ["x.deb"]);
  fs.rmSync(c.d, { recursive: true, force: true });
  const plain = run(["chromium"]);
  assert.deepEqual(plain.lines, ["npx playwright install --with-deps chromium"], "보관 폴더를 안 주면 sudo·cp 없음");
});

test("2.178.0 [실패] 두 번 다 설치가 안 되면 보관 폴더에 모으지 않는다(덜 받은 .deb를 보관하지 않음), 두 번째에 되면 모은다", () => {
  const bad = cacheDirs([], ["half.deb"]);
  const r = run(["chromium"], { npxPlan: ["fail", "fail"], env: { ...bad.env, PW_WAIT_ROUNDS: "1" } });
  assert.notEqual(r.code, 0);
  assert.deepEqual(fs.readdirSync(bad.cache), [], "실패면 안 모음");
  fs.rmSync(bad.d, { recursive: true, force: true });
  const ok2 = cacheDirs([], ["full.deb"]);
  const r2 = run(["chromium"], { npxPlan: ["fail", "ok"], env: { ...ok2.env, PW_WAIT_ROUNDS: "1" } });
  assert.equal(r2.code, 0, r2.err);
  assert.deepEqual(fs.readdirSync(ok2.cache), ["full.deb"]);
  fs.rmSync(ok2.d, { recursive: true, force: true });
});

test("2.178.0 [경로] 워크플로 env의 '~/…'(펼쳐지지 않은 글자)는 집 폴더로 바꿔 쓴다 — actions/cache가 보관하는 곳과 같게", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pw-home-"));
  const arch = path.join(home, "arch"); fs.mkdirSync(arch); fs.writeFileSync(path.join(arch, "z.deb"), "d");
  const r = run(["chromium"], { env: { HOME: home, PW_APT_CACHE: "~/.orch-apt", PW_APT_ARCHIVES: arch } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(fs.readdirSync(path.join(home, ".orch-apt")), ["z.deb"], "집 폴더 아래에 모음('~'라는 폴더를 만들지 않음)");
  fs.rmSync(home, { recursive: true, force: true });
});

test("2.178.0 [순서] 허브 CI·구현 잡은 설치 앞에서 시스템 패키지 보관함을 열고(실패해도 계속) 설치에 PW_APT_CACHE를 넘긴다", () => {
  for (const [f, browsers, tag] of [[".github/workflows/ci.yml", "chromium webkit", "wk"], [".github/workflows/engine-claude-work.yml", "chromium", "c"]]) {
    const y = fs.readFileSync(path.join(root, f), "utf8");
    const iKey = y.indexOf("id: aptkey"), iCache = y.indexOf("path: ~/.orch-apt"), iInstall = y.indexOf(`pw-install.sh" ${browsers}`) >= 0 ? y.indexOf(`pw-install.sh" ${browsers}`) : y.indexOf(`pw-install.sh ${browsers}`);
    assert.ok(iKey > 0 && iKey < iCache && iCache < iInstall, `${f}: 열쇠 → 보관함 → 설치`);
    const cacheStep = y.slice(y.lastIndexOf("- name:", iCache), iCache);
    assert.match(cacheStep, /continue-on-error: true/, `${f}: 보관함 실패해도 계속`);
    assert.match(y.slice(iCache, iCache + 200), new RegExp(`key: \\$\\{\\{ steps\\.aptkey\\.outputs\\.key \\}\\}-${tag}-`));
    assert.match(y.slice(iCache, iCache + 300), /restore-keys: \$\{\{ steps\.aptkey\.outputs\.key \}\}-/);
    const installStep = y.slice(y.lastIndexOf("- name:", iInstall), iInstall);
    assert.match(installStep, /PW_APT_CACHE: ~\/\.orch-apt/, `${f}: 설치에 보관 폴더를 넘김`);
  }
});

const RUNNER_MIRRORS = "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n";

test("2.181.0 [버그] 첫 설치가 끊기면(퀀트 #678: azure 미러 약 90KB/s) 두 번째 시도 전에 미러 순서를 바꿔 archive.ubuntu.com 먼저", () => {
  const r = run(["chromium", "webkit"], { npxPlan: ["hang", "ok"], mirrors: RUNNER_MIRRORS });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.mirrorsAfter, "https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://security.ubuntu.com/ubuntu/\tpriority:2\nhttps://azure.archive.ubuntu.com/ubuntu/\tpriority:3\n".replace("https://azure", "http://azure"));
  const tee = r.lines.findIndex((l) => l.startsWith("sudo tee ") && l.endsWith("apt-mirrors.txt"));
  assert.ok(tee > r.lines.indexOf("sudo dpkg --configure -a") && tee < r.lines.lastIndexOf(NPX), "잠금 정리 뒤·두 번째 설치 전에 바꿈");
  assert.match(r.out, /archive\.ubuntu\.com\) 먼저/);
});

test("2.181.0 [경로·없음·되풀이] 첫 설치가 되면 미러를 안 건드리고, 파일이 없거나 이미 azure가 맨 앞이 아니면 그대로", () => {
  const ok = run(["chromium"], { mirrors: RUNNER_MIRRORS });
  assert.equal(ok.mirrorsAfter, RUNNER_MIRRORS);
  assert.ok(!ok.lines.some((l) => l.startsWith("sudo tee ")));
  const none = run(["chromium"], { npxPlan: ["fail", "ok"] });
  assert.equal(none.code, 0);
  assert.equal(none.mirrorsAfter, null);
  assert.ok(!none.lines.some((l) => l.startsWith("sudo tee ")));
  const already = "https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://azure.archive.ubuntu.com/ubuntu/\tpriority:2\n";
  const again = run(["chromium"], { npxPlan: ["fail", "ok"], mirrors: already });
  assert.equal(again.mirrorsAfter, already);
  const noAzure = "http://mirror.example/ubuntu/\n";
  assert.equal(run(["chromium"], { npxPlan: ["fail", "fail"], mirrors: noAzure }).mirrorsAfter, noAzure);
});

test("2.181.0 [경계] priority 칸 없는 목록도 순서만 바꾼다", () => {
  const r = run(["webkit"], { npxPlan: ["fail", "ok"], mirrors: "http://azure.archive.ubuntu.com/ubuntu/\nhttp://archive.ubuntu.com/ubuntu/\n" });
  assert.equal(r.mirrorsAfter, "http://archive.ubuntu.com/ubuntu/\nhttp://azure.archive.ubuntu.com/ubuntu/\n");
});
