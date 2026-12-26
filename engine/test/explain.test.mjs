// 프로젝트 구조 그림: 코드에 있는 규칙이 그림에서 빠지지 않는지.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refresh } from "../explain.mjs";

const cell = (id, ...list) => ({ id, who: "app", name: "로그인", sub: "{SESSION_DAYS}일 유지", by: "앱", sheet: [{ name: "규칙", list }] });
const SOURCE = {
  figure: { v: 2, title: "시험", who: {}, sections: [{ name: "", note: "", types: [], steps: [cell("login", "최대 {WAIT_MS / 60000}분 대기", "{RATIO * 100}%가 차면 알림", "10분에 5번까지", "매일 07:00에 정리", "회원 표에 저장", "로그인 화면")], flow: [["login"]] }], common: [] },
  code: { numbers: ["lib/**/*.ts"], tables: ["db/*.sql"] },
  rules: { "lib/auth.ts:max=5": ["login", "5번까지"], "lib/auth.ts:PAGE_W": "화면의 폭", "예약 clean.yml=0 22 * * *": ["login", "매일 07:00"], "표 users": ["login", "회원 표"], "화면 /login": ["login", "로그인 화면"] },
};
const FILES = {
  "lib/auth.ts": 'export const SESSION_DAYS = 30;\nconst WAIT_MS = 10 * 60_000;\nexport const RATIO = 0.8;\nconst PAGE_W = 320;\nlimit({ max: 5 });\nexport const NAME = "x";\n', "lib/auth.test.ts": "const LOST = 9;\n",
  ".github/workflows/clean.yml": 'on:\n  schedule:\n    - cron: "0 22 * * *"\n', "db/1.sql": "CREATE TABLE IF NOT EXISTS public.users (id int);\n", "app/login/page.tsx": "", "docs/figure-source.json": JSON.stringify(SOURCE),
};
function repo(change = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "explain-"));
  for (const [f, t] of Object.entries({ ...FILES, ...change })) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), t); }
  return cwd;
}
const made = (cwd) => fs.readFileSync(path.join(cwd, "docs/figure.json"), "utf8");
const edit = (f, from, to) => { assert.ok(FILES[f].includes(from)); return { [f]: FILES[f].replace(from, to) }; };

test("코드의 값을 글에 끼워 그림을 만들고, 값이 바뀌면 그림도 바뀐다", () => {
  const a = repo(), b = repo(edit("lib/auth.ts", "10 * 60_000", "90_000"));
  assert.deepEqual([refresh(a), refresh(b)], [[], []]);
  for (const t of ["30일 유지", "최대 10분 대기", "80%가 차면"]) assert.ok(made(a).includes(t), t);
  assert.ok(made(b).includes("최대 1.5분 대기"));
});
test("설명 없는 규칙, 바뀐 값, 없어진 규칙, 빠진 글을 모두 알린다", () => {
  const source = (from, to) => edit("docs/figure-source.json", from, to);
  for (const [change, why] of [
    [edit("lib/auth.ts", "const PAGE_W", "const TRIES = 3;\nconst PAGE_W"), /'lib\/auth\.ts:TRIES'\(지금 값 3\): 구조 그림에 설명이 없어요/], [edit("lib/auth.ts", "max: 5", "max: 8"), /'lib\/auth\.ts:max=5': 코드에서 없어졌거나/],
    [edit("lib/auth.ts", "SESSION_DAYS", "LOGIN_DAYS"), /\{SESSION_DAYS\}: 코드에 없는 이름/], [{ "lib/b.ts": "const RATIO = 1;\n" }, /같은 이름이 lib\/auth\.ts:RATIO, lib\/b\.ts:RATIO에/],
    [edit(".github/workflows/clean.yml", "0 22", "0 21"), /'예약 clean\.yml=0 21 \* \* \*': 구조 그림에 설명이 없어요/], [edit("db/1.sql", "users", "notes"), /'표 notes'/], [{ "app/admin/page.tsx": "" }, /'화면 \/admin'/],
    [source("5번까지", "여러 번"), /'login' 칸에 '5번까지'이 없어요/], [source('"화면의 폭"', '""'), /까닭이 비어/], [source('"lib/auth.ts:PAGE_W":"화면의 폭"', '"lib/auth.ts:PAGE_W":["login","규칙"]'), /PAGE_W=320'처럼 값까지/], [source('"code"', "code"), /읽지 못해요/],
  ]) { const cwd = repo(change); assert.match(refresh(cwd).join(), why); assert.ok(!fs.existsSync(path.join(cwd, "docs/figure.json")), "빠진 채로 만들지 않는다"); }
  const none = repo(); fs.rmSync(path.join(none, "docs"), { recursive: true });
  assert.deepEqual(refresh(none), [], "그림이 없는 저장소");
});
test("저장소의 자동 검사: 올린 그림이 지금 코드와 다르면 실패한다", () => {
  const cwd = repo(), run = () => spawnSync("node", [fileURLToPath(new URL("../explain.mjs", import.meta.url))], { cwd, encoding: "utf8" });
  assert.equal(run().status, 1);
  assert.equal(run().status, 0);
  fs.writeFileSync(path.join(cwd, "lib/auth.ts"), FILES["lib/auth.ts"].replace("= 30", "= 7"));
  const r = run();
  assert.equal(r.status, 1); assert.match(r.stdout, /같이 올려 주세요/); assert.match(made(cwd), /7일 유지/);
});
