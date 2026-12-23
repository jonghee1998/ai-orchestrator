import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 경로 점검(12-13): 워크플로가 CLI로만 부르는 엔진 갈래(plan-next publish·final-sync report·pm-unblock publish·pm-merge run)를
// 실제 CLI 그대로 돌린다. 네트워크 대신 --import로 넣은 가짜 fetch가 정해 둔 응답을 주고, 받은 요청을 줄마다 적는다.
// 엔진 코드는 바꾸지 않는다 — 각 갈래가 실제로 돌았는지(보낸 요청·출력)만 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as C from "./core.mjs";
import { humanBody, HUMAN_LABEL } from "./plan-next.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orch-cli-"));

// 가짜 fetch: routes = [{ method, path(정규식, /repos/o/r 뒤 경로), status, body }]. 못 찾으면 404. 2쪽부터는 빈 배열(페이지 끝).
const STUB = path.join(tmp, "fetch-stub.mjs");
fs.writeFileSync(STUB, `import fs from "node:fs";
const routes = JSON.parse(fs.readFileSync(process.env.STUB_ROUTES, "utf8"));
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const method = init.method ?? "GET";
  const p = u.pathname.replace(/^\\/repos\\/o\\/r/, "");
  fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ method, path: p, query: u.search, body: init.body ? JSON.parse(init.body) : null }) + "\\n");
  const r = routes.find((x) => x.method === method && new RegExp(x.path).test(p));
  const status = r ? r.status ?? 200 : 404;
  let body = r ? r.body ?? {} : { message: "Not Found" };
  if (Array.isArray(body) && Number(u.searchParams.get("page") ?? 1) > 1) body = [];
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
};
`);

let seq = 0;
/** scripts/orch/<script> <args>를 새 node로 돌린다. cwd는 매번 새 빈 폴더(files = { 상대경로: 내용 }). */
function runCli(script, args, routes, { files = {}, env = {} } = {}) {
  const dir = path.join(tmp, `run-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, s] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), s);
  }
  const routesFile = path.join(dir, "routes.json"), logFile = path.join(dir, "calls.log");
  fs.writeFileSync(routesFile, JSON.stringify(routes));
  fs.writeFileSync(logFile, "");
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ORCH_") && k !== "GITHUB_OUTPUT"));
  const res = spawnSync(process.execPath, ["--import", pathToFileURL(STUB).href, path.join(HERE, script), ...args], {
    cwd: dir, encoding: "utf8",
    env: { ...base, GITHUB_REPOSITORY: "o/r", BOT_PAT: "pat", READ_TOKEN: "ro", ORCH_RETRY_WAITS_MS: "0,0,0", RUNNER_TEMP: dir,
      STUB_ROUTES: routesFile, STUB_LOG: logFile, ...env },
  });
  const calls = fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { status: res.status, out: `${res.stdout}${res.stderr}`, calls };
}
const sent = (calls, method, re) => calls.filter((c) => c.method === method && re.test(c.path));

// ---------------------------------------------------------------- plan-next publish (A3·A4)

const planNextRoutes = (human = null) => [
  { method: "GET", path: "^/issues$", body: human ? [human] : [] },
  { method: "GET", path: "^/git/ref/heads/main$", body: { object: { sha: "a".repeat(40) } } },
  { method: "POST", path: "^/labels$", status: 201 },
  { method: "POST", path: "^/issues$", status: 201, body: { number: 900 } },
  { method: "PATCH", path: "^/issues/\\d+$", body: {} },
];

test("경로 점검(12-13) A3: plan-next publish — 할 일이 없으면(NEXT_NONE.md) '다음 계획 없음'을 사람 할 일 Issue에 남김", () => {
  const r = runCli("plan-next.mjs", ["publish"], planNextRoutes(), { files: { ".orch/NEXT_NONE.md": "로드맵이 모두 끝남\n" }, env: { ORCH_AUTO: "on" } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /🤖 자동 모드: 다음 계획 없음 — 로드맵이 모두 끝남/);
  const made = sent(r.calls, "POST", /^\/issues$/);
  assert.equal(made.length, 1, "계획 Issue는 만들지 않고 사람 할 일 Issue 하나만");
  assert.equal(made[0].body.title, "사람 할 일 (자동 모드)");
  assert.deepEqual(made[0].body.labels, [HUMAN_LABEL]);
  assert.match(made[0].body.body, /<!-- orch-next:v1 \{[^\n]*"none":true[^\n]*"reason":"로드맵이 모두 끝남"/);
});

test("경로 점검(12-13) A4: plan-next publish — 계획 쓰기 실패는 첫 번째면 10분, 3시간 안 연속이면 60분 뒤 다시", () => {
  const bad = { ".orch/NEXT_PLAN.md": "계획을 쓰지 못했습니다 (한도)\n" };
  const first = runCli("plan-next.mjs", ["publish"], planNextRoutes(), { files: bad, env: { ORCH_AUTO: "on" } });
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /🤖 자동 모드: 다음 계획 작성 실패\(1번째\) — .* \(10분 뒤 다시 시도\)/);
  assert.match(sent(first.calls, "POST", /^\/issues$/)[0].body.body, /"failCount":1/);

  // 30분 전 첫 실패(쉬는 10분은 지남)가 적힌 사람 할 일 Issue가 있으면 두 번째 실패로 세고 기존 Issue를 고친다
  const prevFail = new Date(Date.now() - 30 * 60_000).toISOString();
  const human = { number: 41, title: "사람 할 일 (자동 모드)", labels: [{ name: HUMAN_LABEL }], state: "open",
    body: humanBody("", { todos: [], state: { none: false, at: prevFail, mainSha: "a".repeat(40), failAt: prevFail, failCount: 1, reason: "x" } }) };
  const second = runCli("plan-next.mjs", ["publish"], planNextRoutes(human), { files: bad, env: { ORCH_AUTO: "on" } });
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /다음 계획 작성 실패\(2번째\) — .* \(60분 뒤 다시 시도\)/);
  assert.equal(sent(second.calls, "POST", /^\/issues$/).length, 0, "새 Issue 없음");
  const patched = sent(second.calls, "PATCH", /^\/issues\/41$/);
  assert.equal(patched.length, 1);
  assert.match(patched[0].body.body, /"failCount":2/);
});

// ---------------------------------------------------------------- final-sync report (G9·G10)

test("경로 점검(12-13) G9: final-sync report — 자동 정리 성공 댓글(표식 ok:true, 정리한 파일)", () => {
  const head = "c".repeat(40);
  const r = runCli("final-sync.mjs", ["report"], [{ method: "POST", path: "^/issues/7/comments$", status: 201, body: { id: 1 } }],
    { env: { GITHUB_TOKEN: "t", PR: "7", HEAD: head, OK: "true", FILES: "docs/PATCH_NOTES.md docs/a.md", RUN_URL: "https://gh/run/1" } });
  assert.equal(r.status, 0, r.out);
  const posted = sent(r.calls, "POST", /^\/issues\/7\/comments$/);
  assert.equal(posted.length, 1);
  const body = posted[0].body.body;
  assert.ok(body.startsWith(C.finalSyncMarker({ head, ok: true, files: ["docs/PATCH_NOTES.md", "docs/a.md"] })));
  assert.match(body, /🔀 main을 합쳐 충돌을 자동으로 정리했습니다 \(docs\/PATCH_NOTES\.md, docs\/a\.md\)\. CI를 다시 확인합니다\./);
  assert.match(body, /\[실행 로그\]\(https:\/\/gh\/run\/1\)/);
});

test("경로 점검(12-13) G10: final-sync report — 자동 정리 실패 댓글(표식 ok:false, 사람이 풀 파일)", () => {
  const head = "d".repeat(40);
  const r = runCli("final-sync.mjs", ["report"], [{ method: "POST", path: "^/issues/8/comments$", status: 201, body: { id: 1 } }],
    { env: { GITHUB_TOKEN: "t", PR: "8", HEAD: head, OK: "false", FILES: "src/x.mjs", RUN_URL: "https://gh/run/2" } });
  assert.equal(r.status, 0, r.out);
  const body = sent(r.calls, "POST", /^\/issues\/8\/comments$/)[0].body.body;
  assert.ok(body.startsWith(C.finalSyncMarker({ head, ok: false, files: ["src/x.mjs"] })));
  assert.match(body, /⚠️ main과의 충돌을 자동으로 정리하지 못했습니다: src\/x\.mjs\. 사람이 풀어야 합니다\./);
});

// ---------------------------------------------------------------- pm-unblock publish (H12)

const unblockPlan = { goal: "g", steps: [{ id: 1, title: "t1", task: "k1", done_when: ["d"] }] };
const blockedIssue = (n) => ({ number: n, state: "open", labels: [{ name: "orch:blocked" }],
  body: "계획\n\n```json\n" + JSON.stringify(unblockPlan) + "\n```\n" + C.stateMarker({ v: 1, status: "blocked", step: 1, reason: "검수 3번 실패", blockKind: "review", blockedAt: "2026-12-13T00:00:00.000Z" }) });
const unblockRoutes = (n) => [
  { method: "GET", path: `^/issues/${n}$`, body: blockedIssue(n) },
  { method: "GET", path: `^/issues/${n}/comments$`, body: [] },
  { method: "POST", path: `^/issues/${n}/comments$`, status: 201, body: { id: 1 } },
];

test("경로 점검(12-13) H12: pm-unblock publish — 결정 파일이 없거나 '사람'이면 재개하지 않고 '사람 판단 필요' 댓글", () => {
  const none = runCli("pm-unblock.mjs", ["publish"], unblockRoutes(12), { env: { ORCH_AUTO: "on", ISSUE: "12" } });
  assert.equal(none.status, 0, none.out);
  const c1 = sent(none.calls, "POST", /^\/issues\/12\/comments$/);
  assert.equal(c1.length, 1);
  assert.match(c1[0].body.body, /^<!-- orch:pm -->\n<!-- pm-unblock:2026-12-13T00:00:00\.000Z -->\n### 🤖 Codex PM 점검 — 사람 판단 필요\n자동으로 풀지 못함: Codex·Claude 모두 결정 파일을 쓰지 못함/);
  assert.equal(sent(none.calls, "POST", /\/labels$/).length, 0, "orch:go를 붙이지 않음");
  assert.equal(sent(none.calls, "PATCH", /./).length, 0, "계획을 고치지 않음");

  const human = runCli("pm-unblock.mjs", ["publish"], unblockRoutes(13), {
    files: { ".orch/PM_DECISION.json": JSON.stringify({ action: "human", cause: "운영 DB 접속 정보가 필요함" }) },
    env: { ORCH_AUTO: "on", ISSUE: "13", PM_BY: "claude" } });
  assert.equal(human.status, 0, human.out);
  const c2 = sent(human.calls, "POST", /^\/issues\/13\/comments$/);
  assert.equal(c2.length, 1);
  assert.match(c2[0].body.body, /### 🤖 Claude\(Opus\) PM 점검 — 사람 판단 필요\n운영 DB 접속 정보가 필요함$/);
  assert.equal(sent(human.calls, "POST", /\/labels$/).length, 0);
});

// ---------------------------------------------------------------- pm-merge run (K8)

test("경로 점검(12-13) K8: pm-merge run — CI 통과·Codex 지적 없는 orch:pm PR을 실제로 합치고 반영 댓글", () => {
  const head = "e".repeat(40);
  const pr = { number: 5, title: "PM: 문서 정리", state: "open", merged: false, draft: false, user: { login: "o" }, labels: [{ name: "orch:pm" }],
    head: { sha: head, repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, mergeable: true, body: "## 재발 방지\n- 테스트" };
  const codexPass = { id: 1, user: { login: C.CODEX_BOT.login, id: C.CODEX_BOT.id, type: "Bot" }, created_at: "2026-12-13T00:00:00Z",
    body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${head}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"}} -->` };
  const r = runCli("pm-merge.mjs", ["run"], [
    { method: "GET", path: "^/pulls$", body: [pr] },
    { method: "GET", path: "^/labels/", status: 404 },
    { method: "GET", path: "^/pulls/5$", body: pr },
    { method: "GET", path: "^/pulls/5/files$", body: [{ filename: "docs/a.md" }] },
    { method: "GET", path: `^/commits/${head}/check-runs$`, body: { check_runs: [{ name: "test", status: "completed", conclusion: "success" }] } },
    { method: "GET", path: "^/issues/5/comments$", body: [codexPass] },
    { method: "PUT", path: "^/pulls/5/merge$", body: { merged: true } },
    { method: "POST", path: "^/issues/5/comments$", status: 201, body: { id: 2 } },
  ]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\[pm-merge\] #5 merge: CI 통과 \+ Codex 지적 없음/);
  const merged = sent(r.calls, "PUT", /^\/pulls\/5\/merge$/);
  assert.equal(merged.length, 1, "실제로 합치기 요청");
  assert.deepEqual(merged[0].body, { merge_method: "squash", sha: head, commit_title: "PM: 문서 정리 (#5)" }, "판정한 head로 고정해 squash");
  const posted = sent(r.calls, "POST", /^\/issues\/5\/comments$/);
  assert.equal(posted.length, 1);
  assert.match(posted[0].body.body, /🏁 PM PR 자동 반영 \(CI 통과 \+ Codex 지적 없음\)\./);
  assert.match(posted[0].body.body, /pm-preflight:' 줄 없음/, "2.106.0: 검사 줄 없는 PR은 반영 댓글에 경고 한 줄(댓글을 따로 더 달지 않음)");
  assert.ok(sent(r.calls, "GET", /^\/pulls$/)[0].query.includes("base=main"));
});

test("2.202.0 [경로·실패·없음·잘림] pm-merge review-publish 실제 실행: 확인한 함수 수를 요약 끝에 적고, 표가 없어도 판정은 그대로, 못 읽는 판정은 예전처럼 ERROR", () => {
  const sha = "c".repeat(40), f = [{ path: "a.mjs", line: 1, body: "틀림" }];
  const run = (file) => {
    const r = runCli("pm-merge.mjs", ["review-publish"], [{ method: "POST", path: "^/issues/5/comments$", status: 201, body: {} }], { files: file == null ? {} : { ".orch/REVIEW.json": file }, env: { PR: "5", SHA: sha, READ_TOKEN: "t", RUN_URL: "u", GITHUB_REPOSITORY: "o/r" } });
    assert.equal(r.status, 0, r.out);
    const body = sent(r.calls, "POST", /^\/issues\/5\/comments$/)[0].body.body;
    return { body, ...C.parseClaudeReview(body) };
  };
  const a = run(JSON.stringify({ verdict: "FAIL", summary: "본 파일 2/2개.", findings: f, probes: [{ at: "a.mjs:x", tried: ["null → 터짐"] }] }));
  assert.equal(a.verdict, "FAIL"); assert.equal(a.findings.length, 1); assert.match(a.body, /본 파일 2\/2개\.\n함수별 확인 1곳\./);
  const b = run(JSON.stringify({ verdict: "PASS", summary: "", findings: [] }));
  assert.equal(b.verdict, "PASS"); assert.match(b.body, /⚠️ 함수별 확인 표 없음/);
  assert.match(run(JSON.stringify({ verdict: "PASS", summary: "가".repeat(5000), findings: [], probes: [{ at: "a", tried: ["x"] }] })).body, /가\n함수별 확인 1곳\./, "[잘림] 긴 요약이 잘려도 수는 남음");
  for (const bad of [null, "깨짐", '{"verdict":"FAIL","findings":[],"probes":[{"at":"a","tried":["x"]}]}']) { const c = run(bad); assert.equal(c.verdict, "ERROR"); assert.doesNotMatch(c.body, /함수별 확인/); }
});
