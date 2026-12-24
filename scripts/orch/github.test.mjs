import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

process.env.ORCH_RETRY_WAITS_MS = "0,0,0";
const { client, RETRYABLE, rateLimitWaitMs, apiCounter, apiKind, etagStore, ETAG_MAX_CHARS, OWN_READ_MS, tokenWho, countApi } = await import("./github.mjs");

function fakeFetch(statuses) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(init.method);
    const s = statuses.shift();
    if (s === "net") throw new TypeError("fetch failed");
    // { status, text, headers }: 사용량 제한 같은 응답을 그대로 흉내(2.100.7)
    if (typeof s === "object") return new Response(s.text ?? "err", { status: s.status, headers: { "content-type": "application/json", ...(s.headers ?? {}) } });
    return new Response(s === 200 ? JSON.stringify({ ok: true }) : "err", { status: s, headers: { "content-type": "application/json" } });
  };
  return calls;
}

test("idempotent calls retry on 5xx·429·network errors, up to 3 retries (2.13.0)", async () => {
  const gh = client("t", "o/r");
  for (const m of ["GET", "PATCH", "PUT", "DELETE"]) assert.ok(RETRYABLE.has(m));
  let calls = fakeFetch([500, 200]);
  assert.deepEqual(await gh.patch("/issues/1", { body: "x" }), { ok: true });
  assert.equal(calls.length, 2);
  calls = fakeFetch(["net", 503, 502, 200]);
  assert.deepEqual(await gh.put("/pulls/1/merge", {}), { ok: true });
  assert.equal(calls.length, 4);
  calls = fakeFetch([500, 500, 500, 500]);
  await assert.rejects(gh.get("/x"), /-> 500/);
  assert.equal(calls.length, 4);
});

test("POST is never retried; 4xx is never retried", async () => {
  const gh = client("t", "o/r");
  let calls = fakeFetch([500, 200]);
  await assert.rejects(gh.post("/issues/1/comments", { body: "x" }), /-> 500/);
  assert.equal(calls.length, 1);
  calls = fakeFetch(["net", 200]);
  await assert.rejects(gh.post("/issues/1/comments", { body: "x" }), /fetch failed/);
  assert.equal(calls.length, 1);
  calls = fakeFetch([422, 200]);
  await assert.rejects(gh.patch("/issues/1", {}), /-> 422/);
  assert.equal(calls.length, 1);
});

test("retry waits are read when a call is made, not when the module is imported (2.90.1)", async () => {
  // 허브 npm test가 ~190초 중 ~170초를 실제 2+5+10초 재시도 대기로 보냈다: 테스트 파일이 환경값을 넣기 전에
  // core·plan-next를 통해 이 모듈을 먼저 불러 기본 대기가 굳었다. 이제 부를 때마다 읽는다.
  const saved = process.env.ORCH_RETRY_WAITS_MS;
  try {
    process.env.ORCH_RETRY_WAITS_MS = "60000,60000,60000";
    process.env.ORCH_RETRY_WAITS_MS = "0,0,0";   // changed after import, as flow.test does
    const gh = client("t", "o/r");
    const calls = fakeFetch(["net", 500, 502, 200]);
    const t0 = Date.now();
    assert.deepEqual(await gh.get("/x"), { ok: true });
    assert.equal(calls.length, 4);
    assert.ok(Date.now() - t0 < 1000, "no real sleeping");
  } finally { process.env.ORCH_RETRY_WAITS_MS = saved; }
});

const SECONDARY = { status: 403, text: '{"message":"You have exceeded a secondary rate limit. Please wait a few minutes before you try again."}', headers: { "retry-after": "61" } };

test("2.100.7 사용량 제한 판정: 2차 제한·1차 제한은 기다릴 시간, 권한 없음 403은 null", () => {
  const H = (o) => new Headers(o);
  assert.equal(rateLimitWaitMs(403, H({ "retry-after": "61" }), SECONDARY.text), 61_000);
  assert.equal(rateLimitWaitMs(403, H({}), "You have exceeded a secondary rate limit"), 60_000, "retry-after 없으면 최소 1분");
  assert.equal(rateLimitWaitMs(403, H({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1030" }), "API rate limit exceeded", 1_000_000), 31_000);
  assert.equal(rateLimitWaitMs(429, H({}), ""), 60_000, "429는 언제나 제한");
  assert.equal(rateLimitWaitMs(403, H({ "x-ratelimit-remaining": "4999" }), '{"message":"Resource not accessible by personal access token"}'), null);
  assert.equal(rateLimitWaitMs(404, H({}), "rate limit"), null);
});

test("2.100.7 사용량 제한이면 retry-after만큼 기다렸다 다시 — POST도(거절된 요청은 실행 안 됨), 최대 2번", async () => {
  const slept = [];
  const gh = client("t", "o/r", { sleepFn: async (ms) => { slept.push(ms); } });
  let calls = fakeFetch([SECONDARY, 200]);
  assert.deepEqual(await gh.post("/issues/1/comments", { body: "x" }), { ok: true });
  assert.equal(calls.length, 2);
  assert.deepEqual(slept, [61_000]);
  slept.length = 0;
  calls = fakeFetch([{ status: 429, text: "" }, 500, 200]);
  assert.deepEqual(await gh.get("/x"), { ok: true }, "제한 대기와 5xx 재시도는 따로 셈");
  assert.equal(calls.length, 3);
  slept.length = 0;
  calls = fakeFetch([SECONDARY, SECONDARY, SECONDARY, 200]);
  await assert.rejects(gh.get("/x"), (e) => e.rateLimited === true && e.status === 403 && /사용량 제한/.test(e.message));
  assert.equal(calls.length, 3);
  assert.deepEqual(slept, [61_000, 61_000]);
});

test("2.100.7 너무 오래 기다려야 하면(기본 2분 넘게) 기다리지 않고 바로 실패, 권한 없음 403은 다시 안 함", async () => {
  const slept = [];
  const gh = client("t", "o/r", { sleepFn: async (ms) => { slept.push(ms); } });
  let calls = fakeFetch([{ status: 403, text: "API rate limit exceeded", headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1800) } }]);
  await assert.rejects(gh.get("/x"), (e) => e.rateLimited && e.retryAfterMs > 120_000);
  assert.equal(calls.length, 1);
  assert.deepEqual(slept, []);
  calls = fakeFetch([{ status: 403, text: '{"message":"Resource not accessible"}' }]);
  await assert.rejects(gh.post("/issues", {}), (e) => e.status === 403 && !e.rateLimited);
  assert.equal(calls.length, 1);
});

test("2.198.0 [시간] 기본 재시도 대기는 2·5·10·30초(47초) — GitHub 503 한 번에 17초 만에 포기하지 않음", async () => {
  // 재발 방지: 12-22 15:17 GitHub 503 한 번에 세 저장소 순찰이 17초 재시도 뒤 모두 실패해 다음 순찰(20분)까지 밀렸다.
  const { retryWaits } = await import("./github.mjs");
  const saved = process.env.ORCH_RETRY_WAITS_MS;
  try {
    delete process.env.ORCH_RETRY_WAITS_MS;
    assert.deepEqual(retryWaits(), [2000, 5000, 10000, 30000]);
    process.env.ORCH_RETRY_WAITS_MS = "0,0,0,0";
    const gh = client("t", "o/r");
    // 503이 네 번 이어져도 다섯째에 되면 성공(예전에는 넷째에서 포기)
    const calls = fakeFetch([503, 503, 503, 503, 200]);
    assert.deepEqual(await gh.get("/x"), { ok: true });
    assert.equal(calls.length, 5);
    // 다섯 번 다 실패하면 그때 오류
    fakeFetch([503, 503, 503, 503, 503]);
    await assert.rejects(gh.get("/x"), /503/);
    // POST는 여전히 다시 보내지 않음(중복 댓글 방지)
    const posts = fakeFetch([503, 200]);
    await assert.rejects(gh.post("/x", { a: 1 }), /503/);
    assert.equal(posts.length, 1);
  } finally { if (saved === undefined) delete process.env.ORCH_RETRY_WAITS_MS; else process.env.ORCH_RETRY_WAITS_MS = saved; }
});

test("2.212.0 [되풀이·실패] post retry: 켰을 때만 5xx에 다시 하고(4xx는 아님), 토큰 만료 값은 다음 응답에 없어도 앞 값을 지킴", async () => {
  const real = globalThis.fetch, waits = process.env.ORCH_RETRY_WAITS_MS;
  process.env.ORCH_RETRY_WAITS_MS = "0,0,0";
  try {
    const queue = [];
    globalThis.fetch = async () => { const [status, headers] = queue.shift(); return new Response(status === 204 ? null : "{}", { status, headers: { "content-type": "application/json", ...headers } }); };
    const c = client("t", "o/r");
    queue.push([503], [201, { "github-authentication-token-expiration": "2027-01-01 00:00:00 UTC" }]); await c.post("/x", {}, { retry: true }); assert.equal(queue.length, 0);
    queue.push([200]); await c.get("/y"); assert.equal(c.expiry, "2027-01-01 00:00:00 UTC", "없는 응답이 앞 값을 지우면 만료 알림이 사라짐");
    queue.push([503], [201]); await assert.rejects(c.post("/x", {}), /503/); assert.equal(queue.length, 1, "기본은 다시 안 함(글·실행이 두 번 생김)"); queue.length = 0;
    queue.push([422], [201]); await assert.rejects(c.post("/x", {}, { retry: true }), /422/); assert.equal(queue.length, 1);
    queue.length = 0; queue.push([503], [503], [503], [503], [201]); await assert.rejects(c.post("/x", {}, { retry: true }), /503/); assert.equal(queue.length, 1, "네 번까지만");
  } finally { globalThis.fetch = real; if (waits === undefined) delete process.env.ORCH_RETRY_WAITS_MS; else process.env.ORCH_RETRY_WAITS_MS = waits; }
});

test("2.218.0 API 호출 수: 다시 시도까지 모두 세고 토큰 종류별 남은 몫을 한 줄로, 토큰·주소는 남기지 않음", async () => {
  const counter = apiCounter();
  assert.equal(counter.line(), null, "[빈 값] 한 번도 안 부름");
  const gh = client("secret-token", "o/r", { counter, sleepFn: async () => {} });
  const h = (limit, left, res = "core") => ({ "x-ratelimit-limit": String(limit), "x-ratelimit-remaining": String(left), "x-ratelimit-resource": res });
  fakeFetch([{ status: 500, headers: h(5000, 90) }, { status: 200, text: "{}", headers: h(5000, 89) }, { status: 404, headers: h(1000, 7) }, { status: 200, text: '{"data":{}}', headers: h(5000, 4999, "graphql") }]);
  await gh.get("/private/path");
  await gh.get("/x", { allow404: true });
  await gh.graphql("q", {});
  assert.equal(counter.line(), "[github] API 호출 4번 — core/5000: 2번, 남은 몫 89 · core/1000: 1번, 남은 몫 7 · graphql/5000: 1번, 남은 몫 4999");
  assert.doesNotMatch(counter.line(), /secret|private/);
  // [되풀이·경계] 남은 몫 0은 0으로, 다음 응답에 남은 몫만 없으면(값→null) 같은 칸으로 세고 앞 값은 그대로, 머리글이 모두 없으면 어느 토큰인지 몰라 '?' 칸
  const seq = apiCounter();
  seq.add(new Headers(h(5000, 3))); seq.add(new Headers(h(5000, 0))); seq.add(new Headers({ "x-ratelimit-limit": "5000" }));
  assert.equal(seq.line(), "[github] API 호출 3번 — core/5000: 3번, 남은 몫 0");
  seq.add(new Headers());
  assert.equal(seq.line(), "[github] API 호출 4번 — core/5000: 3번, 남은 몫 0 · core/?: 1번, 남은 몫 ?");
  // [없음] 머리글이 없거나 이상해도 세기만 하고 멈추지 않음
  const odd = apiCounter();
  odd.add(null); odd.add(new Headers({ "x-ratelimit-limit": "abc", "x-ratelimit-resource": "<b>" }));
  assert.equal(odd.line(), "[github] API 호출 2번 — core/?: 2번, 남은 몫 ?");
});

test("2.218.0 [경로] 끝날 때 한 줄은 stderr로 — 출력을 받아 쓰는 단계의 값에 섞이지 않음", async () => {
  const { spawnSync } = await import("node:child_process");
  const code = `globalThis.fetch = async () => new Response("{}", { status: 200, headers: { "content-type": "application/json", "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "12" } });
const { client } = await import(${JSON.stringify(new URL("./github.mjs", import.meta.url).href)}); await client("t", "o/r").get("/x"); console.log("OUT");`;
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
  assert.equal(r.stdout, "OUT\n");
  assert.match(r.stderr, /\[github\] API 호출 1번 — core\/5000: 1번, 남은 몫 12/);
});

test("2.218.0 [경로] client를 거치지 않는 호출(주간 잠금 읽기·주간 기록)도 같은 줄에 셈 — 센 수가 실제 부른 수와 같음", async () => {
  const { spawnSync } = await import("node:child_process");
  const url = (f) => JSON.stringify(new URL(f, import.meta.url).href);
  const code = `let n = 0;
globalThis.fetch = async (u, o) => { n++; if (o?.method === "PATCH") return new Response("{}", { status: 404, headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "12" } }); const reg = String(u).includes("projects.json");
  return new Response(JSON.stringify(reg ? { content: Buffer.from(JSON.stringify({ projects: [{ repo: "o/a" }, { repo: "o/b" }] })).toString("base64") } : {}), { status: 200, headers: { "content-type": "application/json", "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "12" } }); };
const { client } = await import(${url("./github.mjs")}); const { readWeeklyLock } = await import(${url("./weekly-lock.mjs")}); const { recordWeek } = await import(${url("./weekly-record.mjs")});
await readWeeklyLock({ READ_TOKEN: "t", GITHUB_REPOSITORY: "o/r" }); const lock = n;
await recordWeek(process.env.TRANSCRIPT, { BOT_PAT: "t", GITHUB_REPOSITORY: "o/r" }); const rec = n - lock;
await client("t", "o/r").get("/x"); console.log(JSON.stringify({ n, lock, rec }));`;
  const TRANSCRIPT = JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.5, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } } }]);
  const env = { ...process.env, TRANSCRIPT }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
  const { n, lock, rec } = JSON.parse(r.stdout);
  assert.ok(lock >= 4, `잠금 읽기가 저장소마다 부름(${lock})`);
  assert.equal(rec, 2, "라벨이 없어 PATCH 404 → POST, 두 번 모두 셈");
  assert.match(r.stderr, new RegExp(`API 호출 ${n}번 — core/5000: ${n}번, 남은 몫 12`));
});

test("2.218.0 [재발 방지] GitHub API를 직접 fetch하는 곳은 호출마다 countApi로 센다", async () => {
  const fs = await import("node:fs"), path = await import("node:path");
  const root = new URL("..", import.meta.url).pathname;
  const files = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs") && f !== path.join("orch", "github.mjs"));
  const NOT_GITHUB = /\?orch-verify=/;   // 운영 사이트를 열어 보는 호출
  let counted = 0; const missed = [];
  for (const f of files) {
    const s = fs.readFileSync(path.join(root, f), "utf8");
    if (!/api\.github\.com|\bAPI\b[^\n]*github\.mjs"/.test(s)) continue;   // 주소를 github.mjs에서 가져와 쓰는 곳도(2.242.0)
    for (const m of s.matchAll(/\bfetch(?:Fn|Impl)?\((?=[^)\s])/g)) {
      const line = s.slice(s.lastIndexOf("\n", m.index) + 1, s.indexOf("\n", m.index));
      if (NOT_GITHUB.test(line) || /^\s*(\/\/|\*)/.test(line)) continue;
      if (/countApi\([\w.]+, await $/.test(s.slice(0, m.index))) counted++; else missed.push(`${f}: ${line.trim().slice(0, 120)}`);
    }
  }
  assert.deepEqual(missed, []);
  assert.ok(counted >= 6, `찾는 방법이 깨지지 않았는지(${counted})`);
});

/** 주소마다 { body, etag }를 주는 GitHub: 묻는 etag가 지금 것과 같으면 304(본문 없음). */
function etagGitHub(db) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const p = new URL(url).pathname, ask = init.headers["If-None-Match"] ?? null, now = db[p];
    calls.push({ p, method: init.method, ask, auth: init.headers.Authorization });
    if (typeof now === "function") return now(ask);
    if (!now) return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    const headers = { "content-type": now.type ?? "application/json", ...(now.etag ? { etag: now.etag } : {}), "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "9", "x-ratelimit-resource": "core" };
    return init.method === "GET" && ask && ask === now.etag ? new Response(null, { status: 304, headers }) : new Response(now.body, { status: 200, headers });
  };
  return calls;
}

test("2.224.0 같은 주소를 다시 읽으면 바뀌었는지만 물어 그대로면 앞의 값, 바뀌었으면 새 값 — 매번 GitHub에 묻는다", async () => {
  const db = { "/repos/o/r/issues/1": { body: '{"n":1,"labels":["a"]}', etag: 'W/"1"' } }, calls = etagGitHub(db), counter = apiCounter(), etags = etagStore();
  const gh = () => client("t", "o/r", { counter, etags });   // 엔진은 부를 때마다 새 client를 만든다
  const first = await gh().get("/issues/1");
  first.labels.push("고침");
  assert.deepEqual(await gh().get("/issues/1"), { n: 1, labels: ["a"] }, "부른 쪽이 고친 값이 섞이지 않음");
  db["/repos/o/r/issues/1"] = { body: '{"n":2}', etag: 'W/"2"' };
  assert.deepEqual(await gh().get("/issues/1"), { n: 2 });
  assert.deepEqual(await gh().get("/issues/1"), { n: 2 });
  assert.deepEqual(calls.map((c) => c.ask), [null, 'W/"1"', 'W/"1"', 'W/"2"']);
  assert.equal(counter.line(), "[github] API 호출 4번(2번은 그대로라 몫을 안 씀) — core/5000: 4번, 남은 몫 9");
  // 목록(all)·글(json 아님)도 같음
  db["/repos/o/r/x"] = { body: "[1,2]", etag: '"l"' };
  assert.deepEqual([await gh().all("/x"), await gh().all("/x")], [[1, 2], [1, 2]]);
  db["/repos/o/r/raw"] = { body: "글", etag: '"g"', type: "text/plain" };
  assert.deepEqual([await gh().get("/raw"), await gh().get("/raw")], ["글", "글"]);
});

test("2.224.0 토큰이 다르거나 쓰기거나 etag가 없으면 전과 같고, 지워졌거나(404) 오류면 앞의 값을 쓰지 않는다", async () => {
  const db = { "/repos/o/r/a": { body: "{}", etag: '"a"' }, "/repos/o/r/b": { body: "{}" } }, calls = etagGitHub(db), etags = etagStore(), c = (t) => client(t, "o/r", { etags, sleepFn: async () => {} });
  await c("t1").get("/a"); await c("t2").get("/a"); await c("t1").patch("/a", { x: 1 }); await c("t1").get("/b"); await c("t1").get("/b");
  assert.ok(calls.every((x) => x.ask === null), "다른 토큰·쓰기·etag 없음은 묻지 않음");
  delete db["/repos/o/r/a"];
  assert.equal(await c("t1").get("/a", { allow404: true }), null);
  await assert.rejects(c("t1").get("/a"), /404/);
  db["/repos/o/r/a"] = () => new Response("no", { status: 500 });
  await assert.rejects(c("t1").get("/a"), /500/);
  // 묻지 않았는데 304가 오면(이상한 응답) 값이 없으므로 실패
  db["/repos/o/r/c"] = () => new Response(null, { status: 304 });
  await assert.rejects(c("t1").get("/c"), /304/);
  // 5xx 뒤 다시 시도에서도 바뀌었는지 묻고 앞의 값을 돌려준다
  let n = 0;
  db["/repos/o/r/d"] = (ask) => (n++ === 1 ? new Response("x", { status: 502 }) : ask === '"d"' ? new Response(null, { status: 304 }) : new Response('{"d":1}', { status: 200, headers: { "content-type": "application/json", etag: '"d"' } }));
  assert.deepEqual([await c("t1").get("/d"), await c("t1").get("/d")], [{ d: 1 }, { d: 1 }]);
  assert.equal(n, 3);
});

test("2.224.0 저장은 주소 300개·글 100만 자까지 — 넘으면 오래된 것부터 지우고, 큰 글은 저장하지 않는다", async () => {
  const s = etagStore(2);
  s.put("a", 1); s.put("b", 2); s.put("a", 3); s.put("c", 4);
  assert.deepEqual([s.get("a"), s.get("b"), s.get("c"), s.size], [3, null, 4, 2]);
  const big = JSON.stringify("가".repeat(ETAG_MAX_CHARS)), db = { "/repos/o/r/big": { body: '"작음"', etag: '"1"' } }, calls = etagGitHub(db), etags = etagStore(), gh = client("t", "o/r", { etags });
  await gh.get("/big");
  db["/repos/o/r/big"] = { body: big, etag: '"2"' };
  assert.equal((await gh.get("/big")).length, ETAG_MAX_CHARS);
  assert.equal(etags.size, 0, "앞에 저장한 작은 값도 지움");
  await gh.get("/big");
  assert.deepEqual(calls.map((c) => c.ask), [null, '"1"', null]);
});

test("2.233.0 [경로]·[경계] 많이 부른 주소 모양: 다섯 번 넘게 몫을 쓴 것만 네 가지까지, 바뀐 것 없음(304)은 빼고", () => {
  const c = apiCounter(), add = (n, what, status = 200) => { for (let i = 0; i < n; i++) c.add(null, status, what); };
  add(5, "GET /a"); add(9, "GET /same", 304);
  assert.doesNotMatch(c.line(), /많이 부른/);
  add(1, "GET /a"); add(9, "POST /b"); add(8, "GET /c"); add(7, "GET /d"); add(20, "GET /e"); add(3, null);
  assert.match(c.line(), / — 많이 부른 것: GET \/e 20번, POST \/b 9번, GET \/c 8번, GET \/d 7번$/);
});

test("2.233.0 [빈 값] 주소 모양에는 아는 낱말만: 저장소·이름·커밋·갈래·파일은 남기지 않음", () => {
  const R = "https://api.github.com/repos/owner/secret-repo", S = "a".repeat(40);
  for (const [url, want] of [
    [`${R}/issues/12/comments?per_page=100`, "GET /issues/N/comments"], [`${R}/git/ref/orch-lock/run-12`, "GET /git/ref/orch-lock/*"], [`${R}/contents/src/private.ts?ref=main`, "GET /contents/*/*"],
    [`${R}/commits/${S}/check-runs`, "GET /commits/*/check-runs"], [`${R}/labels/orch%3Ago`, "GET /labels/*"], ["https://api.github.com/graphql", "GET /graphql"], [R, "GET /"], ["", "GET /"], [undefined, "GET /*"],
    [`${R}/${"x/".repeat(50)}`, "GET /*/*/*/*/*"],
  ]) assert.equal(apiKind("GET", url), want);
  assert.equal(apiKind("이상함", R), "? /");
});

test("2.235.0 client.quota: 마지막으로 알려 준 core 남은 몫, graphql·머리글 없는 응답은 앞 값을 지우지 않음(값→null), 404·304도 읽음", async () => {
  const h = (left, res = "core") => ({ "x-ratelimit-limit": "5000", "x-ratelimit-remaining": String(left), "x-ratelimit-resource": res });
  const gh = client("t", "o/r", { counter: apiCounter(), sleepFn: async () => {} });
  assert.equal(gh.quota, null);
  fakeFetch([{ status: 200, text: "{}", headers: h(90) }, { status: 200, text: '{"data":{}}', headers: h(4999, "graphql") }, { status: 200, text: "{}" }, { status: 200, text: "{}", headers: h("many") }, { status: 404, headers: h(0) }]);
  const seen = [];
  for (const f of [() => gh.get("/a"), () => gh.graphql("q", {}), () => gh.get("/b"), () => gh.get("/c"), () => gh.get("/d", { allow404: true })]) { await f(); seen.push(gh.quota); }
  assert.deepEqual(seen, [90, 90, 90, 90, 0]);
  // 304(바뀐 것 없음)의 머리글도 읽는다 — 카나리는 같은 주소를 되풀이해 읽어 304가 흔하다
  const again = client("t", "o/r", { counter: apiCounter(), etags: etagStore(), sleepFn: async () => {} });
  const replies = [new Response('{"a":1}', { status: 200, headers: { ...h(700), "content-type": "application/json", etag: 'W/"1"' } }), new Response(null, { status: 304, headers: h(20) })];
  globalThis.fetch = async () => replies.shift();
  await again.get("/e");
  assert.equal(again.quota, 700);
  assert.deepEqual(await again.get("/e"), { a: 1 });
  assert.equal(again.quota, 20);
});

test("2.235.0 [경로]·[경계] 많이 부른 주소는 여섯 번째부터 적히고, client가 부른 주소를 넘긴다(#966 검수)", async () => {
  for (const [n, want] of [[5, false], [6, true]]) {
    const counter = apiCounter(), gh = client("t", "o/r", { counter, sleepFn: async () => {} });
    fakeFetch(Array.from({ length: n }, () => ({ status: 200, text: "{}" })));
    for (let i = 0; i < n; i++) await gh.get("/issues/7");
    assert.equal(/많이 부른 것: GET \/issues\/N 6번$/.test(counter.line()), want, String(n));
  }
});

// ---- 2.240.0 읽기는 저장소 토큰으로
function splitClient(db, o = {}) {
  let t = 1_000_000;
  const calls = etagGitHub(db), wrote = new Map(), counter = apiCounter(), etags = etagStore();
  const gh = (x = {}) => client("pat", "o/r", { readToken: "ro", counter, etags, wrote, now: () => t, sleepFn: async () => {}, ...o, ...x });   // 엔진은 부를 때마다 새 client를 만든다
  return { gh, calls, counter, who: () => calls.splice(0).map((c) => `${c.auth.slice(7)} ${c.method} ${c.p.replace("/repos/o/r", "")}`), pass: (ms) => { t += ms; } };
}
const j = (body, etag) => ({ body: JSON.stringify(body), etag });

test("2.240.0 [경로]·[순서] 읽기는 저장소 토큰, 쓰기·graphql·잠금·다른 저장소는 사용자 토큰, 쓴 뒤 10초는 읽기도 사용자 토큰", async () => {
  const P = "/repos/o/r", LOCK = "/git/ref/orch-lock/a";
  const { gh, who, pass, counter } = splitClient({ [`${P}/pulls/1`]: j({ n: 1 }), [`${P}/x`]: j([1]), [`${P}${LOCK}`]: j({}), [`${P}/git/commits/abc`]: j({}), [`${P}/git/commits`]: j({}), [`${P}/git/refs/orch-lock/a`]: j({}), "/repos/o/other/pulls/1": j({}), "/graphql": j({ data: {} }) });
  await gh().get("/pulls/1"); await gh().all("/x"); await gh().get("/pulls/1", { own: true }); await gh().get("/repos/o/other/pulls/1"); await gh().graphql("q");
  assert.deepEqual(who(), ["ro GET /pulls/1", "ro GET /x", "pat GET /pulls/1", "pat GET /repos/o/other/pulls/1", "pat POST /graphql"]);
  pass(OWN_READ_MS);
  // 잠금은 읽기도 쓰기도 사용자 토큰. 읽기만 한 것은 다른 읽기를 돌려세우지 않고, 잡은 것은 쓰기와 같다
  await gh().get(LOCK); await gh().get("/git/commits/abc"); await gh().get("/pulls/1"); await gh().post("/git/commits", {}); await gh().patch("/git/refs/orch-lock/a", {}); await gh().get("/pulls/1"); pass(OWN_READ_MS); await gh().get("/pulls/1");
  assert.deepEqual(who(), [`pat GET ${LOCK}`, "pat GET /git/commits/abc", "ro GET /pulls/1", "pat POST /git/commits", "pat PATCH /git/refs/orch-lock/a", "pat GET /pulls/1", "ro GET /pulls/1"]);
  // 쓴 뒤 잠깐은 새 client도 쓴 토큰으로 읽는다
  await gh().patch("/pulls/1", { body: "b" }); await gh().get("/pulls/1"); pass(OWN_READ_MS - 1); await gh().get("/x"); pass(1); await gh().get("/x");
  assert.deepEqual(who(), ["pat PATCH /pulls/1", "pat GET /pulls/1", "pat GET /x", "ro GET /x"]);
  assert.match(counter.line(), /core\/5000\(저장소\): 5번, 남은 몫 9/);
});

test("2.240.0 [실패]·[없음] 저장소 토큰이 못 읽거나(401·403·몫 다 참·429) '없음'(404)이면 사용자 토큰으로 다시 읽고, 그 답을 믿는다", async () => {
  const P = "/repos/o/r/pulls/1", h = { "content-type": "application/json", "x-ratelimit-limit": "5000" };
  for (const [status, extra] of [[401, {}], [403, {}], [403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3000) }], [404, {}], [429, {}]]) {
    const { gh, who, calls } = splitClient({ [P]: () => (calls.at(-1).auth === "Bearer ro" ? new Response("{}", { status, headers: { ...h, ...extra } }) : new Response('{"n":1}', { status: 200, headers: { ...h, "x-ratelimit-remaining": "77" } })) });
    const c = gh();
    assert.deepEqual(await c.get("/pulls/1", { allow404: true }), { n: 1 }, String(status));
    assert.deepEqual(who(), ["ro GET /pulls/1", "pat GET /pulls/1"]);
    assert.deepEqual([c.quota, c.quotaLow], [77, 77], "남은 몫은 사용자 토큰 것만");
  }
  const none = splitClient({});
  assert.equal(await none.gh().get("/pulls/1", { allow404: true }), null);
  await assert.rejects(none.gh().get("/pulls/1"), /404/);
  assert.equal(none.who().length, 4);
  // 5xx는 저장소 토큰으로 다시 시도
  let n = 0;
  const flaky = splitClient({ [P]: () => (n++ ? new Response('{"n":2}', { status: 200, headers: h }) : new Response("x", { status: 502 })) });
  assert.deepEqual(await flaky.gh().get("/pulls/1"), { n: 2 });
  assert.deepEqual(flaky.who(), ["ro GET /pulls/1", "ro GET /pulls/1"]);
});

test("2.240.0 [겹침] 앞 실행이 잠금 안에서 쓰고 푼 뒤 바로 이어받은 다른 실행은 그 쓴 값을 본다", async () => {
  // 가짜 GitHub: 방금 쓴 것은 쓴 토큰에만 보이고, 다른 토큰은 옛 값을 본다. 두 실행은 서로 쓴 때를 모른다(wrote가 따로)
  const P = "/repos/o/r", L = `${P}/git/refs/orch-lock/start`; let run = "없음"; const calls = [], S = [`${P}/issues/1`, `${P}/pulls/1`];
  globalThis.fetch = async (url, init) => {
    const p = new URL(url).pathname, me = init.headers.Authorization.slice(7); calls.push(`${me} ${init.method} ${p.slice(P.length)}`);
    if (init.method === "PATCH" && S.includes(p)) run = "#1 진행 중";
    return new Response(JSON.stringify(S.includes(p) ? { run: me === "ro" ? "없음" : run } : {}), { status: 200, headers: { "content-type": "application/json" } });
  };
  const other = () => client("pat", "o/r", { readToken: "ro", counter: apiCounter(), etags: etagStore(), wrote: new Map(), now: () => 1_000_000 });
  const a = other(), b = other();
  await a.patch(L.slice(P.length), {}); await a.patch("/issues/1", {}); await a.del(L.slice(P.length));
  await b.patch(L.slice(P.length), {});
  assert.deepEqual(await b.get("/pulls/1"), { run: "#1 진행 중" });
  assert.equal(calls.at(-1), "pat GET /pulls/1");
  // 잠금 없이 '다른 실행이 방금 바꿨나'를 보는 계획 상태(Issue 본문·라벨)는 언제나 쓴 토큰(#976 검수: 취소한 계획이 되살아날 수 있었음)
  const c = other(), none = (p) => c.get(p);
  await none("/pulls/1"); assert.equal(calls.at(-1), "ro GET /pulls/1", "이 실행은 쓴 것도 잡은 것도 없음");
  assert.deepEqual(await none("/issues/1"), { run: "#1 진행 중" });
  for (const p of ["/issues/1?x=1", "/issues?labels=orch%3Arun&state=open", "/issues"]) { await none(p); assert.match(calls.at(-1), /^pat GET \/issues/, p); }
  for (const p of ["/issues/1/comments?per_page=100", "/issues/1/labels", "/issues/comments/5"]) { await none(p); assert.match(calls.at(-1), /^ro GET \/issues/, p); }
});

test("2.240.0 [실패] 쓰기가 연결 오류로 끝나도(실제로는 됐을 수 있음) 바로 다음 읽기는 쓴 토큰으로 — 합치기 실패 뒤 PR 다시 보기", async () => {
  const calls = []; let t = 1_000_000;
  globalThis.fetch = async (url, init) => {
    calls.push(`${init.headers.Authorization.slice(7)} ${init.method}`);
    if (init.method === "PUT") { t += 60_000; throw Object.assign(new Error("reset"), { code: "ECONNRESET" }); }
    return new Response('{"merged":true}', { status: 200, headers: { "content-type": "application/json" } });
  };
  const gh = client("pat", "o/r", { readToken: "ro", counter: apiCounter(), etags: etagStore(), wrote: new Map(), now: () => t, sleepFn: async () => {} });
  await assert.rejects(gh.put("/pulls/1/merge", {}), /reset/);
  assert.deepEqual(await gh.get("/pulls/1"), { merged: true });
  assert.equal(calls.at(-1), "pat GET");
});

test("2.240.0 호출 수 기록은 client와 직접 부르는 곳(주간 잠금 읽기)을 토큰마다 나눠 적는다", async () => {
  const counter = apiCounter(), h = (left) => ({ "content-type": "application/json", "x-ratelimit-limit": "5000", "x-ratelimit-remaining": String(left) });
  globalThis.fetch = async (url, init) => new Response("{}", { status: 200, headers: h(init.headers.Authorization === "Bearer ghs_a" ? 4900 : 12) });
  await client("ghp_b", "o/r", { counter }).patch("/pulls/1", {});
  await client("ghs_a", "o/r", { counter }).get("/pulls/1");   // 저장소 토큰만 쓰는 실행(계획 감사·건강검진 등)
  for (const tok of ["ghs_a", "ghs_a", "ghp_b", null]) countApi(tok, await fetch("x", { headers: { Authorization: `Bearer ${tok}` } }), counter);
  assert.match(counter.line(), /6번 — core\/5000: 2번, 남은 몫 12 · core\/5000\(저장소\): 3번, 남은 몫 4900 · core\/5000\(토큰 없음\): 1번, 남은 몫 12$/);
  assert.deepEqual(["ghs_x", "ghp_x", "github_pat_x", "", null, undefined].map(tokenWho), ["저장소", null, null, "토큰 없음", "토큰 없음", "토큰 없음"]);
});

test("2.240.0 [빈 값]·[되풀이] 저장소 토큰이 없거나 같으면 전과 같고, 토큰마다 앞의 값을 따로 둔다(304)", async () => {
  for (const readToken of [null, undefined, "", "pat"]) {
    const { gh, who } = splitClient({ "/repos/o/r/pulls/1": j({ n: 1 }) }, { readToken });
    await gh().get("/pulls/1"); await gh().patch("/pulls/1", {}); await gh().get("/pulls/1");
    assert.deepEqual(who(), ["pat GET /pulls/1", "pat PATCH /pulls/1", "pat GET /pulls/1"], String(readToken));
  }
  const { gh, calls, pass } = splitClient({ "/repos/o/r/pulls/1": j({ n: 1 }, '"e"') });
  await gh().get("/pulls/1"); assert.deepEqual(await gh().get("/pulls/1"), { n: 1 });
  await gh().patch("/pulls/1", {}); await gh().get("/pulls/1"); pass(OWN_READ_MS); await gh().get("/pulls/1");
  assert.deepEqual(calls.map((c) => [c.auth.slice(7), c.ask]), [["ro", null], ["ro", '"e"'], ["pat", null], ["pat", null], ["ro", '"e"']]);
});

test("2.240.0 엔진 상태 기계(main.mjs)의 쓰기 client가 저장소 토큰을 받고, main.mjs와 시작할 때 주간 잠금을 읽는 스크립트를 부르는 단계는 저장소 토큰을 준다", () => {
  const src = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(src, /const gh = \(\) => client\(env\.BOT_PAT, REPO, \{ readToken: env\.READ_TOKEN \}\);/);
  const seen = [], bare = [], dir = new URL("../../.github/workflows/", import.meta.url);
  // 시작할 때 주간 잠금을 읽는 스크립트(applyWeeklyLock, 부를 때마다 GET 8번)도 같이 본다: 저장소 토큰을 안 주면 그 읽기가 모두 BOT_PAT 몫이 된다
  const locks = fs.readdirSync(new URL("./", import.meta.url)).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs") && /^(?!\s*(?:\/\/|\*)).*\bapplyWeeklyLock\(process\.env\)/m.test(fs.readFileSync(new URL(x, import.meta.url), "utf8"))).map((x) => x.slice(0, -4));
  assert.ok(locks.includes("main") && locks.includes("gate") && locks.length >= 7, locks.join());
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".yml"))) {
    for (const s of fs.readFileSync(new URL(f, dir), "utf8").split(/^      - /m)) {
      const [, script, cmd] = /^\s*(?:- )?(?:run: )?node \S*orch\/([\w-]+)\.mjs"? ([\w-]+)/m.exec(s.replace(/^\s*#.*$/gm, "")) ?? [];
      if (!locks.includes(script)) continue;
      if (script === "main") seen.push(cmd);
      if (!/^\s+(READ_TOKEN|GITHUB_TOKEN): \$\{\{ github\.token \}\}/m.test(s)) bare.push(`${f} ${script} ${cmd}`);
      if (script === "main") assert.match(s, /READ_TOKEN: \$\{\{ github\.token \}\}/, `${f} ${cmd}`);
    }
  }
  assert.deepEqual(bare, []);
  assert.deepEqual(seen.sort(), ["commit", "event", "prepare", "publish", "review-prepare", "review-publish"]);
});
