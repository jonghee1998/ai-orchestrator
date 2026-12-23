import "./orch/test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.48.0 재발 방지: 비밀값·권한은 실제로 쓰는 곳에만.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasCodexKey } from "./orch/core.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const wfDir = path.join(root, ".github/workflows");
const workflows = fs.readdirSync(wfDir).filter((f) => f.endsWith(".yml")).map((f) => [f, fs.readFileSync(path.join(wfDir, f), "utf8")]);

// 워크플로 텍스트를 "- " 로 시작하는 단계 덩어리로 자른다.
export function steps(text) {
  const out = [];
  let cur = null;
  for (const line of text.split("\n")) {
    if (/^\s{4,8}- (name|uses|run|id|if)\b/.test(line)) { if (cur) out.push(cur); cur = [line]; }
    else if (/^\s{0,3}\S/.test(line) || /^  [a-z_-]+:\s*$/.test(line)) { if (cur) out.push(cur); cur = null; }
    else if (cur) cur.push(line);
  }
  if (cur) out.push(cur);
  return out.map((l) => l.join("\n"));
}

test("Codex 로그인 열쇠 값은 셸에서 직접 쓰는 단계(openssl·길이 확인)에만 들어간다", () => {
  let seen = 0;
  for (const [f, y] of workflows) {
    for (const s of steps(y)) {
      if (!/:\s*\$\{\{\s*secrets\.CODEX_AUTH_KEY\s*\}\}/.test(s)) continue;
      seen++;
      assert.match(s, /\$\{?#?CODEX_AUTH_KEY\b|env:CODEX_AUTH_KEY|openssl/, `${f}: CODEX_AUTH_KEY 값을 받는데 쓰지 않는 단계 →\n${s.split("\n")[0]}\n있다/없다만 필요하면 ORCH_HAS_CODEX_KEY를 쓰세요`);
    }
  }
  assert.ok(seen > 0, "점검 대상 단계를 하나도 못 찾음(자르는 규칙이 깨짐)");
});

test("steps() 자르기: 값만 받고 안 쓰는 단계를 찾아낸다", () => {
  const y = "jobs:\n  a:\n    steps:\n      - name: gate\n        run: node x.mjs\n        env:\n          CODEX_AUTH_KEY: ${{ secrets.CODEX_AUTH_KEY }}\n      - name: open\n        run: openssl enc -d\n        env:\n          CODEX_AUTH_KEY: ${{ secrets.CODEX_AUTH_KEY }}\n";
  const s = steps(y).filter((x) => x.includes("secrets.CODEX_AUTH_KEY"));
  assert.equal(s.length, 2);
  assert.doesNotMatch(s[0], /openssl/);
  assert.match(s[1], /openssl/);
});

test("hasCodexKey: 있다/없다 표시를 먼저 보고, 없으면 옛 방식(값)", () => {
  assert.equal(hasCodexKey({ ORCH_HAS_CODEX_KEY: "yes" }), true);
  assert.equal(hasCodexKey({ ORCH_HAS_CODEX_KEY: "no", CODEX_AUTH_KEY: "x" }), false);
  assert.equal(hasCodexKey({ CODEX_AUTH_KEY: "x" }), true);
  assert.equal(hasCodexKey({ ORCH_HAS_CODEX_KEY: "" }), false);
});

const perms = (f) => {
  const y = workflows.find(([n]) => n === f)?.[1];
  assert.ok(y, `${f} 없음`);
  return y;
};
test("필요 없는 권한이 다시 붙지 않는다 (2.48.0에서 뺀 것)", () => {
  assert.doesNotMatch(perms("engine-final-sync.yml"), /^\s+issues:\s*write/m, "final-sync는 PR 댓글만 씀 — pull-requests: write로 충분");
  assert.doesNotMatch(perms("engine-codex-keepalive.yml"), /^\s+actions:\s*(read|write)/m, "캐시 꺼내기는 러너 자체 권한 — actions 권한 불필요");
});

test("스크립트는 열쇠 값을 직접 보지 않고 hasCodexKey로 있다/없다만 본다", () => {
  const files = [...fs.readdirSync(path.join(root, "scripts")).map((f) => `scripts/${f}`), ...fs.readdirSync(path.join(root, "scripts/orch")).map((f) => `scripts/orch/${f}`)]
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs") && f !== "scripts/orch/core.mjs");
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(root, f), "utf8"), /env\.CODEX_AUTH_KEY/, `${f}: env.CODEX_AUTH_KEY 대신 C.hasCodexKey(env)`);
});
