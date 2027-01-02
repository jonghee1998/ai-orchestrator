// 자동 검사(ci.yml)가 쓰는 도구: 비밀값 찾기, 브라우저 깔기, 사진이 다 있나.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scan } from "../secrets.mjs";
import { missing } from "../shots.mjs";

const diff = (lines, file = "x.ts") => [`diff --git a/${file} b/${file}`, `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n");
const names = (l, file) => scan(diff([l], file)).map((h) => h.name);
const card = ["4111", "1111", "1111", "1111"].join("");   // 카드 회사가 공개한 시험 번호

test("옛 검사(pii-scan)가 잡던 예를 모두 잡고, 넘기던 예는 그대로 넘긴다", () => {
  for (const [l, name] of [["1234-5678-9012-3456", "카드번호"], [`x = "${card}"`, "카드번호"], [`a 0000000000000090 b ${card}`, "카드번호"], ["010-1234-5678", "휴대폰 번호"], ["900101-1234567", "주민등록번호"],   // pii-allow
    ["총 12,500원", "금액(원)"], ["1234567원", "금액(원)"], ["1,000원 아니고 12,500원", "금액(원)"], ["sb_secret_abcdefghijkl", "비밀 열쇠"], [`k=sk-ant-${"a1".repeat(20)}`, "비밀 열쇠"], [`eyJ${"a".repeat(24)}.${"b".repeat(24)}`, "로그인 토큰"]]) assert.deepEqual(names(l), [name], l);   // pii-allow
  for (const l of ["id:'00000000-0000-4000-8000-000000000001'", "1,000원 차이", "'12,500원' // pii-allow 가짜 예시", "0000000000000090", "1766486400000000", `${card.slice(0, 15)}2`, "https://a.kr/market-risk-and-the-equity-premium-2026-report", "postgres://postgres:postgres@localhost/x"]) assert.deepEqual(names(l), [], l);
});
test("건너뛰는 파일은 받아 온 그대로인 것 둘뿐이다", () => {
  const l = "전화 010-1234-5678";   // pii-allow
  for (const f of ["package-lock.json", ".claude/skills/impeccable/data/a.json"]) assert.deepEqual(names(l, f), [], f);
  for (const f of [".claude/skills/other/SKILL.md", "engine/test/a.mjs", "engine/secrets.mjs", "docs/package-lock.json"]) assert.deepEqual(names(l, f), ["휴대폰 번호"], f);
});
test("머리글처럼 보이는 줄(++ 로 시작)과, 지운 줄 뒤의 줄 번호", () => {
  assert.deepEqual(names("++ 010-1234-5678"), ["휴대폰 번호"]);   // pii-allow
  assert.deepEqual(scan(["diff --git a/a.md b/a.md", "+++ b/a.md", "@@ -1,2 +1,2 @@", "-12,500원", " keep", "+010-1111-2222"].join("\n")), [{ file: "a.md", line: 2, name: "휴대폰 번호" }]);   // pii-allow
});
test("사진은 사파리 390·360과 크롬 390이 모두 있어야 한다", () => {
  const all = ["home-webkit-390.png", "home-webkit-360.png", "home-390.png"];
  assert.deepEqual(missing(all), []);
  assert.deepEqual(missing(all.slice(1)), ["사파리 폭 390"]);
  assert.deepEqual(missing([]), ["사파리 폭 390", "사파리 폭 360", "크롬 폭 390"]);
});

/** 가짜 npx·sudo·pgrep로 browser.sh를 돌린다. plan: 시도마다 ok·fail·hang, busy: 남은 설치가 몇 번 보이나(999는 강제로 끌 때까지). */
function browser(plan, busy = 0, mirrors = "", kept = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "browser-")), f = (n) => path.join(dir, n);
  const bin = (name, body) => fs.writeFileSync(f(name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  fs.writeFileSync(f("plan"), plan.join("\n") + "\n"); fs.writeFileSync(f("busy"), String(busy)); fs.writeFileSync(f("mirrors"), mirrors); fs.writeFileSync(f("log"), ""); if (kept) { fs.mkdirSync(f("keep")); fs.writeFileSync(f("keep/a.deb"), ""); }
  bin("npx", `echo "npx $*" >> ${f("log")}; p=$(head -1 ${f("plan")}); sed -i 1d ${f("plan")}; [ "$p" = hang ] && exec /bin/sleep 20; [ "$p" = ok ]`);
  bin("sudo", `echo "sudo $*" >> ${f("log")}; case "$1 $2" in "pkill -KILL") echo 0 > ${f("busy")};; tee*) cat > "$2";; cp*) "$@";; esac; exit 0`);
  bin("pgrep", `n=$(cat ${f("busy")}); [ "$n" -gt 0 ] || exit 1; echo $((n - 1)) > ${f("busy")}`);
  const x = spawnSync("bash", [fileURLToPath(new URL("../browser.sh", import.meta.url)), "chromium", "webkit"], { encoding: "utf8", timeout: 30000, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TRY_SEC: "1", TICK_SEC: "0", APT_MIRRORS: f("mirrors"), PW_APT_CACHE: kept ? f("keep") : "" } });
  return { code: x.status, log: fs.readFileSync(f("log"), "utf8").trim().split("\n"), mirrors: fs.readFileSync(f("mirrors"), "utf8") };
}
const NPX = "npx playwright install --with-deps chromium webkit";
test("브라우저 깔기: 되면 한 번에 끝나고, 멈추면 남은 설치를 치우고 한 번 더, 두 번 안 되면 실패", () => {
  assert.deepEqual(browser(["ok"]), { code: 0, log: [NPX], mirrors: "" });
  assert.deepEqual(browser(["hang", "ok"], 3).log, [NPX, "sudo dpkg --configure -a", NPX]);
  const stuck = browser(["fail", "ok"], 999).log;
  assert.deepEqual(stuck.map((l) => l.split(" ").slice(0, 3).join(" ")), ["npx playwright install", "sudo pkill -TERM", "sudo pkill -KILL", "sudo dpkg --configure", "npx playwright install"]);
  assert.equal(browser(["fail", "fail"]).code, 1);
});
test("보관한 시스템 패키지로 다 되면 우분투 서버에 묻지 않고, 더 필요하면 보통 설치로 간다", () => {
  const asks = (plan) => browser(plan, 0, "", true).log.filter((l) => l.startsWith("npx"));
  assert.deepEqual(asks(["ok", "ok"]), ["npx playwright install-deps --dry-run chromium webkit", "npx playwright install chromium webkit"]);
  assert.deepEqual(asks(["fail", "ok"]), ["npx playwright install-deps --dry-run chromium webkit", NPX]);
});
test("두 번째는 느린 서버를 맨 뒤로 보낸다", () =>
  assert.equal(browser(["fail", "ok"], 0, "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://archive.ubuntu.com/ubuntu/\tpriority:2\n").mirrors, "http://archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://azure.archive.ubuntu.com/ubuntu/\tpriority:2\n"));
test("GitHub가 읽는 엔진 파일은 YAML로 읽힌다", () => {   // 설명 글의 [ ]나 쉼표 하나로도 모든 자리가 5초 만에 멈춘다
  for (const f of ["action.yml", "caller/orch.yml", "../.github/workflows/next.yml"]) execFileSync("python3", ["-c", "import sys, yaml; assert yaml.safe_load(open(sys.argv[1]))", fileURLToPath(new URL(`../${f}`, import.meta.url))], { stdio: "pipe" });
});
