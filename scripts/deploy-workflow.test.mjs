// 운영 배포: 부르고, 실제 주소가 이 커밋이나 그 뒤의 빌드로 바뀌었는지 보고, 아니면 알린다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WAIT_MIN, buildOf, call, deploy, includes, report } from "./deploy-verify.mjs";

const A = "a".repeat(40), B = "b".repeat(40), OLD = "0".repeat(40), url = "https://board.example";
/** 시계를 손으로 돌리는 배포 한 번. builds: 확인할 때마다 실제 주소가 돌려주는 빌드(마지막 것이 되풀이됨. Error면 못 읽음). after: A 뒤의 커밋들. */
async function run(builds, { ask = async () => {}, after = [] } = {}) {
  let t = 0, reads = 0;
  const r = await deploy({
    url, expect: A, ask, now: () => t, sleep: async (ms) => { t += ms; }, has: (expect, seen) => seen === expect || after.includes(seen),
    build: async () => { const b = builds[Math.min(reads++, builds.length - 1)]; if (b instanceof Error) throw b; return b; },
  });
  return { ...r, minutes: t / 60_000, reads };
}

test("실제 주소가 이 커밋으로 바뀌면 성공, 그때까지는 옛 빌드와 못 읽은 때를 모두 기다린다", async () => {
  const r = await run([OLD, new Error("timeout"), null, A]);
  assert.equal(r.ok, true);
  assert.match(r.line, /aaaaaaa 빌드로 바뀜/);
  assert.equal(r.reads, 4);
});

test("연달아 합쳐져 그 뒤 커밋의 빌드가 나와도 성공", async () => {
  assert.equal((await run([OLD, B], { after: [B] })).ok, true);
});

test("배포 실패·안 바뀌는 주소: 정한 시간만 기다리고 지금 빌드를 적어 실패", async () => {
  const r = await run([OLD]);
  assert.equal(r.ok, false);
  assert.equal(r.minutes, WAIT_MIN);
  assert.match(r.line, /빌드가 0000000/);
  assert.match((await run([null])).line, /빌드가 확인 안 됨/);
});

test("배포를 부르지 못하면 기다리지 않고 실패", async () => {
  const r = await run([A], { ask: async () => { throw new Error("응답 429"); } });
  assert.equal(r.ok, false);
  assert.match(r.line, /배포를 부르지 못함\(aaaaaaa\): 응답 429/);
  assert.equal(r.reads, 0);
});

test("call: 실패 글에 부른 주소가 새지 않는다(Deploy Hook 주소는 비밀, 실패 글은 공개 Issue에 적힘)", async () => {
  const secret = "prj_SECRET/hookSECRET", real = globalThis.fetch;
  const failed = async (to) => { const r = await run([A], { ask: () => call(to, { method: "POST" }) }); assert.equal(r.ok, false); assert.ok(!r.line.includes("SECRET"), r.line); return r.line; };
  assert.match(await failed(`api.vercel.com/${secret}`), /연결 실패$/);      // 진짜 fetch: 모양이 틀린 주소는 오류 글에 주소를 통째로 싣는다
  await assert.rejects(real(`api.vercel.com/${secret}`), (e) => `${e.message} ${e.cause?.message} ${e.cause?.input}`.includes("SECRET"));
  try {
    globalThis.fetch = async () => { throw new DOMException(`${secret} timed out`, "TimeoutError"); };
    assert.match(await failed(`https://x.invalid/${secret}`), /시간 초과$/);
    globalThis.fetch = async () => new Response(`${secret} not found`, { status: 404 });
    assert.match(await failed(`https://x.invalid/${secret}`), /응답 404$/);
  } finally { globalThis.fetch = real; }
});

test("buildOf: 실제 주소 HTML의 빌드 커밋", () => {
  assert.equal(buildOf(`<head><meta name="orch-build" content="${A}"/></head>`), A);
  for (const none of ["", "<html></html>", '<meta name="orch-build" content="local"/>']) assert.equal(buildOf(none), null);
});

test("includes: 진짜 git으로 같은 커밋·그 뒤 커밋(되돌린 커밋도)은 예, 앞 커밋·모르는 커밋은 아니오", () => {
  const origin = mkdtempSync(join(tmpdir(), "deploy-")), here = mkdtempSync(join(tmpdir(), "deploy-"));
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: origin, encoding: "utf8", stdio: "pipe" }).trim();
  const commit = (text) => { writeFileSync(join(origin, "a"), text); git("add", "a"); git("commit", "-qm", text); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "main");
  const first = commit("1"), second = commit("2");
  execFileSync("git", ["clone", "-q", origin, here], { stdio: "pipe" });
  git("revert", "--no-edit", "HEAD");   // here에는 아직 없는 커밋. 스스로 받아 와야 한다
  const reverted = git("rev-parse", "HEAD");
  assert.equal(includes(second, second, here), true);
  assert.equal(includes(second, second.slice(0, 7), here), true);
  assert.equal(includes(second, reverted, here), true);
  assert.equal(includes(second, first, here), false);
  assert.equal(includes(reverted, second, here), false);
  assert.equal(includes(second, A, here), false);
});

test("report: 실패는 [deploy] Issue 하나에 모으고, 성공하면 닫는다", async () => {
  const play = async (open, result) => {
    const calls = [];
    await report({ req: async (method, path, body) => { calls.push([method, path.split("?")[0], body]); return method === "GET" ? open : null; } }, result);
    return calls.slice(1);
  };
  const bad = { ok: false, line: "안 바뀜" }, good = { ok: true, line: "바뀜" };
  const [made] = await play([], bad);
  assert.deepEqual([made[0], made[1], made[2].body, made[2].labels], ["POST", "/issues", "안 바뀜", ["orch:deploy"]]);
  assert.deepEqual(await play([{ number: 7 }], bad), [["POST", "/issues/7/comments", { body: "안 바뀜" }]]);
  assert.deepEqual(await play([{ number: 7 }], good), [["POST", "/issues/7/comments", { body: "해결: 바뀜" }], ["PATCH", "/issues/7", { state: "closed" }]]);
  assert.deepEqual(await play([], good), []);
});

test("deploy.yml: main에 합칠 때마다 조건 없이 돌고, 도는 배포는 끊지 않는다", () => {
  const yml = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8");
  assert.match(yml, /push:\n    branches: \[main\]\n  workflow_dispatch:/);
  assert.match(yml, /cancel-in-progress: false/);
  assert.match(yml, /run: node scripts\/deploy-verify\.mjs\n/);
  assert.ok(!/^\s+(if|paths|paths-ignore):/m.test(yml), "건너뛰는 조건이 없어야 함");
});
