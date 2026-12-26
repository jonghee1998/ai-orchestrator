import "./test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.103.0 Claude 주간 사용량 잠금 재발 방지 (사용자 12-18 "주간한도에 따른 락 … 기본 50% … 10단위 … 초기화되면 다시 50%",
// "잠금걸린동안은 전체 멈춤임"). 잠금 넘김·초기화 후 50%·10단위 아닌 값 거부·낡은 기록 무시·모든 진입점이 잠금을 읽는지.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as C from "./core.mjs";
import { readWeeklyLock, applyWeeklyLock, lockRepos, HUB } from "./weekly-lock.mjs";
import { decideUnblock } from "./pm-unblock.mjs";
import { weekFromTranscript, recordWeek, recordLimit } from "./weekly-record.mjs";
import { SANDBOX_REPO } from "./test-switches.mjs";

const NOW = Date.parse("2026-12-18T06:00:00Z");
const RESET = "2026-12-24T15:00:00.000Z";          // 그 주 초기화(한국시간 12/25 00:00)
const iso = (min) => new Date(NOW + min * 60_000).toISOString();
const reading = (pct, extra = {}) => ({ pct, resetsAt: RESET, checkedAt: iso(-10), ...extra });

test("2.103.0 잠금: 지금 사용량이 잠금 % 이상이면 잠기고, 아래면 안 잠김", () => {
  assert.match(C.weeklyLockReason(reading(50), 50, NOW), /^Claude 주간 사용량 잠금\(지금 50% ≥ 잠금 50%\)/);
  assert.match(C.weeklyLockReason(reading(63), 50, NOW), /12\/25 00:00\(한국시간\) 주간 초기화 때 풀림/);
  assert.equal(C.weeklyLockReason(reading(49.9), 50, NOW), null);
  assert.equal(C.weeklyLockReason(reading(63), 70, NOW), null, "잠금 %를 올리면 풀림");
  assert.equal(C.weeklyLockReason(null, 50, NOW), null, "기록이 없으면 잠그지 않음(진짜 한도는 기존 한도 처리가 맡음)");
  assert.ok(C.isWeeklyLock(C.weeklyLockReason(reading(63), 50, NOW)));
  assert.equal(C.isWeeklyLock("일시정지"), false);
});

test("2.103.0 잠금 중에는 Claude·Codex 모두 멈춤: gateReason이 일시정지 다음으로 잠금 이유를 돌려줌", () => {
  const lock = C.weeklyLockReason(reading(63), 50, NOW);
  const sw = C.readSwitches({ ORCH_CLAUDE_LOCK: lock });
  assert.equal(sw.lock, lock);
  assert.equal(C.gateReason(sw), lock);
  assert.match(C.gateReason(C.readSwitches({ ORCH_CLAUDE_LOCK: lock, ORCH_PAUSED: "on" })), /일시정지/);
  assert.equal(C.gateReason(C.readSwitches({ ORCH_CODEX: "on" })), null);
});

test("2.103.0 초기화 뒤 50%: 저장한 잠금 %는 그 주 초기화 시각까지만, 지나면 기본 50", () => {
  assert.equal(C.WEEKLY_CAP_DEFAULT, 50);
  assert.equal(C.capFor(`70@${RESET}`, NOW), 70);
  assert.equal(C.capFor(`70@${RESET}`, Date.parse(RESET)), 50, "초기화 시각이 되면 50");
  assert.equal(C.capFor(`70@${RESET}`, Date.parse(RESET) + 1), 50);
  assert.equal(C.capFor("", NOW), 50, "저장값 없음");
  assert.equal(C.capFor(`70@${new Date(NOW + 9 * 24 * 3600_000).toISOString()}`, NOW), 50, "8일보다 먼 기한은 믿지 않음");
  // 저장할 때: 초기화 시각을 모르면(또는 지났거나 너무 멀면) 지금부터 7일
  assert.equal(C.capValue(70, RESET, NOW), `70@${RESET}`);
  assert.equal(C.capValue(70, iso(-1), NOW), `70@${new Date(NOW + 7 * 24 * 3600_000).toISOString()}`);
  assert.equal(C.capValue(70, null, NOW), `70@${new Date(NOW + 7 * 24 * 3600_000).toISOString()}`);
});

test("2.103.0 10단위가 아닌 잠금 %는 거부(저장도, 읽기도 50으로)", () => {
  for (const v of [10, "20", 50, 100, " 90 "]) assert.equal(C.validCap(v), Number(String(v).trim()));
  for (const v of [0, 5, 55, 49, 110, 1000, -10, "abc", "", null, undefined, "50%", "5e1", 50.0001]) {
    assert.equal(C.validCap(v), null, `거부: ${JSON.stringify(v)}`);
  }
  assert.equal(C.capValue(55, RESET, NOW), null);
  assert.equal(C.capFor(`55@${RESET}`, NOW), 50);
  assert.equal(C.capFor(`abc@${RESET}`, NOW), 50);
  assert.deepEqual(C.WEEKLY_CAP_STEPS, [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
});

test("2.103.0 낡은 기록 무시: 초기화 시각이 지난 기록(지난주 100% 등)·미래 확인 시각은 버리고 가장 최근 유효 기록을 고름", () => {
  const old = { pct: 100, resetsAt: iso(-60), checkedAt: iso(-3 * 24 * 60) };   // 12-15 예비 기록 100% 같은 것
  assert.equal(C.pickWeekReading([old], NOW), null);
  assert.equal(C.weeklyLockReason(old, 50, NOW), null, "지난주 100%로 잠그지 않음");
  const a = reading(40, { checkedAt: iso(-30) }), b = reading(63, { checkedAt: iso(-5) });
  assert.deepEqual(C.pickWeekReading([a, old, b], NOW), b);
  assert.deepEqual(C.pickWeekReading([b, a], NOW), b);
  assert.equal(C.pickWeekReading([reading(90, { checkedAt: iso(30) })], NOW), null, "시계가 앞선 기록");
  assert.equal(C.pickWeekReading([reading(90, { resetsAt: new Date(NOW + 9 * 24 * 3600_000).toISOString() })], NOW), null);
});

test("2.103.0 사용량 메모 형식: 쓰고 다시 읽으면 같은 값, 틀린 형식은 버림", () => {
  const r = { pct: 63.4, resetsAt: RESET, checkedAt: iso(0) };
  const memo = C.weekMemo(r);
  assert.equal(memo, `7일 63.4% · 초기화 ${RESET} · 확인 ${iso(0)}`);
  assert.deepEqual(C.parseWeekMemo(memo), r);
  assert.ok(memo.length <= 100, "GitHub 라벨 설명은 100자까지");
  for (const bad of ["", "7일 % · 초기화 x · 확인 y", "7일 120% · 초기화 2026-12-24T15:00:00Z · 확인 2026-12-18T06:00:00Z", "hello"]) assert.equal(C.parseWeekMemo(bad), null);
});

test("2.103.0 Claude 실행 기록에서 7일 사용률·초기화 시각을 읽음(JSON 배열·줄마다 JSON, 마지막 이벤트)", () => {
  const ev = (u, resetSec) => ({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1 }, seven_day: { utilization: u, resetsAt: resetSec } } } });
  const sec = Date.parse(RESET) / 1000;
  const arr = JSON.stringify([{ type: "system" }, ev(0.41, sec), { type: "assistant" }, ev(0.634, sec), { type: "result" }]);
  assert.deepEqual(weekFromTranscript(arr), { pct: 63.4, resetsAt: RESET });
  const lines = [ev(0.2, sec), ev(0.5, sec)].map((e) => JSON.stringify(e)).join("\n");
  assert.deepEqual(weekFromTranscript(lines), { pct: 50, resetsAt: RESET });
  assert.equal(weekFromTranscript(JSON.stringify([{ type: "result" }])), null);
  assert.equal(weekFromTranscript(""), null);
});

// 가짜 GitHub: labels[repo][name] = description
function fakeGitHub(labels = {}, { projects = [] } = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    calls.push({ method, path: u.pathname, body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization });
    const m = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(u.pathname);
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (!m) return json(404, {});
    const [, repo, rest] = m;
    if (rest === "contents/docs/projects.json") return json(200, { content: Buffer.from(JSON.stringify({ projects })).toString("base64") });
    const lm = /^labels\/(.+)$/.exec(rest);
    if (lm && method === "GET") {
      const name = decodeURIComponent(lm[1]);
      const d = labels[repo]?.[name];
      return d == null ? json(404, {}) : json(200, { name, description: d });
    }
    if (lm && method === "PATCH") {
      const name = decodeURIComponent(lm[1]);
      if (labels[repo]?.[name] == null) return json(404, {});
      labels[repo][name] = JSON.parse(init.body).description;
      return json(200, {});
    }
    if (rest === "labels" && method === "POST") {
      const b = JSON.parse(init.body);
      (labels[repo] ??= {})[b.name] = b.description;
      return json(201, {});
    }
    return json(404, {});
  };
  return { f, calls, labels };
}

test("2.103.0 엔진은 등록된 모든 저장소+허브+시험장의 메모 중 최신 유효값과 허브 잠금 %로 판정", async () => {
  const Q = "jonghee1998/Quant-Auto-Trade";
  const g = fakeGitHub({
    [HUB]: { [C.WEEKLY_CAP_LABEL]: `60@${RESET}`, [C.WEEKLY_MEMO_LABEL]: C.weekMemo(reading(40, { checkedAt: iso(-120) })) },
    [Q]: { [C.WEEKLY_MEMO_LABEL]: C.weekMemo(reading(62, { checkedAt: iso(-3) })) },
  }, { projects: [{ repo: Q }, { repo: "bad repo name" }] });
  assert.deepEqual((await lockRepos({ fetchFn: g.f })).sort(), [HUB, SANDBOX_REPO, Q].sort());
  const r = await readWeeklyLock({ GITHUB_REPOSITORY: Q, GITHUB_TOKEN: "t" }, { fetchFn: g.f, nowMs: NOW });
  assert.equal(r.cap, 60);
  assert.equal(r.reading.pct, 62);
  assert.match(r.lock, /지금 62% ≥ 잠금 60%/);
  // 잠금 %가 없으면 기본 50
  const g2 = fakeGitHub({ [Q]: { [C.WEEKLY_MEMO_LABEL]: C.weekMemo(reading(45)) } }, { projects: [{ repo: Q }] });
  const r2 = await readWeeklyLock({ GITHUB_REPOSITORY: Q }, { fetchFn: g2.f, nowMs: NOW });
  assert.equal(r2.cap, 50);
  assert.equal(r2.lock, "");
});

test("2.103.0 읽기 실패는 잠그지 않음(fail open), 이미 넘겨받은 잠금 값은 그대로", async () => {
  const env = { GITHUB_REPOSITORY: "o/r" };
  const r = await applyWeeklyLock(env, { fetchFn: async () => { throw new Error("network"); }, nowMs: NOW });
  assert.equal(env.ORCH_CLAUDE_LOCK, "");
  assert.equal(r.lock, "");
  const env2 = { ORCH_CLAUDE_LOCK: "Claude 주간 사용량 잠금(테스트)" };
  await applyWeeklyLock(env2, { fetchFn: async () => { throw new Error("불리면 안 됨"); } });
  assert.equal(env2.ORCH_CLAUDE_LOCK, "Claude 주간 사용량 잠금(테스트)");
});

test("2.103.0 Claude 작업 뒤 사용량 메모를 자기 저장소 라벨에 씀(없으면 만듦), 기록·토큰 없으면 안 씀", async () => {
  const sec = Date.parse(RESET) / 1000;
  const text = JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.55, resetsAt: sec } } } }]);
  const g = fakeGitHub({});
  const env = { GITHUB_REPOSITORY: "o/r", BOT_PAT: "pat" };
  const a = await recordWeek(text, env, { fetchFn: g.f, nowMs: NOW });
  assert.equal(a.wrote, true);
  assert.deepEqual(C.parseWeekMemo(g.labels["o/r"][C.WEEKLY_MEMO_LABEL]), { pct: 55, resetsAt: RESET, checkedAt: iso(0) });
  assert.deepEqual(g.calls.map((c) => c.method), ["PATCH", "POST"]);
  const b = await recordWeek(text, env, { fetchFn: g.f, nowMs: NOW + 60_000 });
  assert.equal(b.wrote, true);
  assert.equal(g.calls.at(-1).method, "PATCH");
  assert.equal((await recordWeek("", env, { fetchFn: g.f })).wrote, false);
  assert.equal((await recordWeek(text, { GITHUB_REPOSITORY: "o/r" }, { fetchFn: g.f })).wrote, false);
});

test("2.241.0 Claude 단계가 한도로 끝나면 풀리는 시각을 라벨에 적음 — 엔진 고침 검수·계획 쓰기도 풀린 1분 뒤 깨어남", async () => {
  const until = iso(15), sec = Date.parse(until) / 1000;
  const cut = (at = sec, pct = 0.55) => JSON.stringify([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: at, unifiedWindows: {
    five_hour: { status: "rejected", utilization: 1, resetsAt: at }, seven_day: { status: "allowed", utilization: pct, resetsAt: Date.parse(RESET) / 1000 } } } }]);
  const env = { GITHUB_REPOSITORY: "o/r", BOT_PAT: "pat" }, L = C.CLAUDE_LIMIT_LABEL;
  const run = (labels, text = cut(), nowMs = NOW) => { const g = fakeGitHub(labels); return recordLimit(text, env, { fetchFn: g.f, nowMs }).then((r) => ({ r, g, memo: { description: g.labels["o/r"]?.[L] } })); };

  // 라벨 없음 → 만듦, 걸린 시각도. 지킴이는 이 글에서 풀리는 시각을 그대로 읽는다
  const a = await run({});
  assert.equal(a.r.wrote, true);
  assert.deepEqual(a.g.calls.map((c) => c.method), ["GET", "PATCH", "POST"]);
  assert.equal(C.limitMemoAt(a.memo), until);
  assert.equal(C.limitMemoSince(a.memo), iso(0));
  // [되풀이] 같은 한도를 또 적지 않음
  const b = await run({ "o/r": { [L]: a.memo.description } }, cut(), NOW + 60_000);
  assert.deepEqual([b.r.wrote, b.g.calls.length], [false, 1]);
  // [순서] 12-24 퀀트: 걸린 시각 없는 옛 메모(하루 뒤까지)가 있어도 새 5시간 한도를 적음
  const c = await run({ "o/r": { [L]: C.claudeLimitDesc(iso(24 * 60)) } });
  assert.equal(C.limitMemoAt(c.memo), until);
  // 걸린 시각이 있는 더 늦은 한도(주간이 아직 100%)는 덮지 않음
  const later = C.claudeLimitDesc(iso(24 * 60), iso(-60));
  assert.equal((await run({ "o/r": { [L]: later } }, cut(sec, 1))).memo.description, later);
  // [빈 값]·[경계] 한도가 아닌 기록·지난 한도·토큰 없음은 부르지도 않음
  for (const [text, e] of [["", env], [cut(Date.parse(iso(-1)) / 1000), env], [cut(NOW / 1000), env], [cut(), { GITHUB_REPOSITORY: "o/r" }]]) {
    const g = fakeGitHub({});
    assert.equal((await recordLimit(text, e, { fetchFn: g.f, nowMs: NOW })).wrote, false);
    assert.equal(g.calls.length, 0);
  }
  // [실패] 메모를 못 읽으면(404 말고) 덮어쓰지 않음, 쓰기 실패는 적었다고 하지 않음
  const calls = [];
  const bad = await recordLimit(cut(), env, { fetchFn: async (u, i) => { calls.push(i.method); return new Response("{}", { status: 503 }); }, nowMs: NOW });
  assert.deepEqual([bad.wrote, calls], [false, ["GET"]]);
  const half = await recordLimit(cut(), env, { fetchFn: async (u, i) => new Response("{}", { status: i.method === "GET" ? 200 : 403 }), nowMs: NOW });
  assert.deepEqual([half.wrote, half.why], [false, "HTTP 403"]);
});

test("2.103.0 시험장만: fakeClaudeWeek·claudeCap 으로 덮어 실제 잠금을 시험, 다른 저장소는 무시", async () => {
  const sw = JSON.stringify({ until: iso(60), fakeClaudeWeek: { pct: 40, resetsAt: RESET }, claudeCap: "30" });
  const g = fakeGitHub({});
  const box = await readWeeklyLock({ GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: sw }, { fetchFn: g.f, nowMs: NOW });
  assert.equal(box.cap, 30);
  assert.match(box.lock, /지금 40% ≥ 잠금 30%/);
  const other = await readWeeklyLock({ GITHUB_REPOSITORY: "jonghee1998/Quant-Auto-Trade", ORCH_TEST_SWITCHES: sw }, { fetchFn: g.f, nowMs: NOW });
  assert.equal(other.lock, "");
  assert.equal(other.cap, 50);
});

test("2.103.0 끝난 결과 올리기는 잠금으로 버리지 않고(finishGate), 새 작업 판단은 그대로 잠김(gateReason)", async () => {
  const sw = JSON.stringify({ until: iso(60), fakeClaudeWeek: { pct: 90, resetsAt: RESET } });
  const env = { GITHUB_REPOSITORY: SANDBOX_REPO, ORCH_TEST_SWITCHES: sw };
  await applyWeeklyLock(env, { fetchFn: fakeGitHub({}).f, nowMs: NOW });   // 결과 올리는 단계도 잠금을 읽는다
  const s = C.readSwitches(env);
  assert.match(C.gateReason(s), /지금 90% ≥ 잠금 50%/);   // 그 중에 보내는 검수·다음 스텝은 대기
  assert.equal(C.finishGate(s), null);                    // 끝난 결과는 올림
  assert.equal(C.finishGate({ ...s, paused: true }), C.gateReason({ ...s, lock: "", paused: true }));   // 일시정지 등 다른 관문은 그대로
  // pm-unblock: 끝난 PM 진단(publish)은 잠금이어도 반영, 새 진단 시작(prepare)은 멈춤
  const plan = { goal: "g", steps: [{ id: 1, title: "t1", task: "k1", done_when: ["d"] }] };
  const issue = { body: "계획\n\n```json\n" + JSON.stringify(plan) + "\n```\n" + C.stateMarker({ v: 1, status: "blocked", step: 1, reason: "r", blockedAt: "T1" }) };
  const base = { issue, comments: [], owner: "o", auto: true, codex: true, opus: true };
  assert.equal(decideUnblock({ ...base, gate: C.gateReason(s) }).skip, true);
  const fin = decideUnblock({ ...base, gate: C.finishGate(s) });
  assert.equal(fin.skip, false, fin.reason);
});

// ---- 빠짐 방지(정적 점검)
const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, "../..");

test("2.103.0 스위치를 읽는 모든 엔진 진입점은 먼저 applyWeeklyLock을 부른다(새 진입점이 잠금을 빼먹지 않게)", () => {
  const files = [...fs.readdirSync(HERE).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs")).map((f) => path.join(HERE, f)), path.join(ROOT, "scripts/retro.mjs")];
  const missing = [];
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    const usesGate = /\breadSwitches\(|\bdecideGate\(/.test(src) && /process\.argv\[1\]/.test(src);
    // ALLOW_RUN을 읽는 곳은 새 엔진의 run: allow가 앞에서 잠금까지 보고 답한다. models.mjs CLI는 모델 이름만 고른다(관문은 그 앞 단계 plan-next·plan-revise·gate.mjs가 잠금을 읽고 판정).
    if (!usesGate || /ALLOW_RUN/.test(src) || /(weekly-lock|core|models)\.mjs$/.test(f)) continue;
    if (!/applyWeeklyLock\(process\.env\)/.test(src)) missing.push(path.relative(ROOT, f));
  }
  assert.deepEqual(missing, []);
});

test("2.103.0 Claude를 돌리고 토큰을 세는 워크플로는 모두 주간 사용량 메모도 남긴다", () => {
  const dir = path.join(ROOT, ".github/workflows");
  const missing = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".yml"))) {
    const y = fs.readFileSync(path.join(dir, f), "utf8");
    const tok = (y.match(/tokens\.mjs/g) ?? []).length;
    const rec = (y.match(/weekly-record\.mjs/g) ?? []).length;
    if (tok > rec) missing.push(`${f} (토큰 ${tok}, 메모 ${rec})`);
  }
  assert.deepEqual(missing, []);
  assert.match(fs.readFileSync(path.join(dir, "usage.yml"), "utf8"), /BOT_PAT: \$\{\{ secrets\.BOT_PAT \}\}\n\s+uses: jonghee1998\/ai-orchestrator\/engine@engine-live\n\s+with: \{ run: spent, file: "\$\{\{ runner\.temp \}\}\/usage\.jsonl" \}/, "3시간마다 확인도 메모를 고침(잠긴 동안에도 값이 새로워지게)");
});

test("2.103.0 결과 올리기 단계(사용량 메모 뒤)는 잠금 관문으로 결과를 버리지 않는다 — gateReason은 finishGate로만", () => {
  const FIN = { publish: "publish", commit: "commitAndPush", "review-publish": "reviewPublish", start: "start" };
  const dir = path.join(ROOT, ".github/workflows");
  const fns = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".yml"))) {
    const lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n");
    const at = lines.findIndex((l) => /weekly-record\.mjs/.test(l));
    if (at < 0) continue;
    for (const l of lines.slice(at + 1)) {
      const m = /(?:orch\/|scripts\/)(main|plan-next|plan-review|plan-revise|pm-merge|pm-unblock|idea-review|retro)\.mjs"?\s+([\w-]+)/.exec(l);
      if (!m) continue;
      assert.ok(FIN[m[2]], `${f}: 메모 뒤 '${m[1]} ${m[2]}'은 결과 올리기 단계가 아님 — 새 단계면 이 표에 넣고 잠금 처리를 확인할 것`);
      fns.add(`${m[1]}:${FIN[m[2]]}`);
    }
  }
  assert.ok(fns.size >= 8, [...fns].join(","));
  const body = (src, name) => { const i = src.indexOf(`async function ${name}(`); if (i < 0) return ""; const rest = src.slice(i + 1); const j = rest.search(/\n(async )?function |\nexport /); return src.slice(i, j < 0 ? undefined : i + 1 + j); };
  const bad = [];
  for (const k of fns) {
    const [script, fn] = k.split(":");
    const src = fs.readFileSync(script === "retro" ? path.join(ROOT, "scripts/retro.mjs") : path.join(HERE, `${script}.mjs`), "utf8");
    let b = body(src, fn);
    const load = /await load\(\{ finishing: true \}\)/.test(b) ? body(src, "load").replace(/finishing \? C\.finishGate\(sw\) : C\.gateReason\(sw\)/, "") : /await load\(/.test(b) ? body(src, "load") : "";
    if (/gateReason\(|\bsw\.lock\b/.test(b + load)) bad.push(k);
  }
  assert.deepEqual(bad, []);
});

// 2.175.0 [버그] 12-23 퀀트 #666: 02:53 주간 100%로 12/25 00:00까지 대기를 걸었는데 05:16 실제 호출은 주간 1%였다.
// 엔진이 저장된 풀리는 시각만 보고 이틀 가까이 멈춰 있지 않게, 대기 뒤에 잰 사용량이 100% 미만이면 일찍 푼다.
const HELD = { since: iso(-120), until: RESET };   // 주간 한도로 건 대기(풀리는 시각 = 그 주 초기화)
test("2.175.0 [버그] 한도 대기 뒤에 새로 잰 주간 사용량이 100% 미만이면 한도가 일찍 풀린 것으로 본다", () => {
  assert.equal(C.limitLiftedEarly(HELD, reading(1, { checkedAt: iso(-5) }), NOW), true);
  assert.equal(C.limitLiftedEarly(HELD, reading(99.9, { checkedAt: iso(-5) }), NOW), true);
});
test("2.175.0 [경계] 아직 100%이거나, 대기를 건 시각보다 먼저 잰 기록이면 풀지 않는다", () => {
  assert.equal(C.limitLiftedEarly(HELD, reading(100, { checkedAt: iso(-5) }), NOW), false);
  assert.equal(C.limitLiftedEarly(HELD, reading(1, { checkedAt: iso(-121) }), NOW), false, "대기 전 기록");
  assert.equal(C.limitLiftedEarly(HELD, reading(1, { checkedAt: HELD.since }), NOW), false, "같은 시각은 풀지 않음");
});
test("2.175.0 [없음] 기록이 없거나 낡았거나(지난 주), 대기 시각이 없거나 이미 지났으면 false(지금과 같이 기다림/이미 풀림)", () => {
  assert.equal(C.limitLiftedEarly(HELD, null, NOW), false);
  assert.equal(C.limitLiftedEarly(HELD, reading(1, { checkedAt: iso(-5), resetsAt: iso(-1) }), NOW), false, "지난 주 기록");
  assert.equal(C.limitLiftedEarly({}, reading(1, { checkedAt: iso(-5) }), NOW), false);
  assert.equal(C.limitLiftedEarly({ since: iso(-120) }, reading(1, { checkedAt: iso(-5) }), NOW), false);
  assert.equal(C.limitLiftedEarly({ since: iso(-120), until: iso(-1) }, reading(1, { checkedAt: iso(-5) }), NOW), false);
  assert.equal(C.limitLiftedEarly({ until: RESET }, reading(1, { checkedAt: iso(-5) }), NOW), false, "언제 건 대기인지 모르면 풀지 않음");
});
test("2.175.0 [경로] 5시간 한도로 건 짧은 대기는 주간 기록으로 풀지 않는다(5시간 값은 기록에 없음), 주간 초기화가 앞당겨진 경우는 푼다", () => {
  const short = { since: iso(-60), until: iso(180) };   // 4시간짜리 대기, 그 주 초기화와 다름
  assert.equal(C.limitLiftedEarly(short, reading(1, { checkedAt: iso(-5) }), NOW), false);
  const newWeek = { since: iso(-60), until: iso(180) };
  assert.equal(C.limitLiftedEarly(newWeek, reading(1, { checkedAt: iso(-5), resetsAt: iso(180 + 30) }), NOW), true, "풀리는 시각 = 그 주 초기화(1시간 안쪽)면 주간 대기");
  assert.equal(C.limitLiftedEarly({ since: iso(-60), until: iso(5 * 60 + 31) }, reading(1, { checkedAt: iso(-5) }), NOW), true, "5시간 반보다 긴 대기는 주간");
});
test("2.175.0 [순서] 엔진은 시작 때 읽은 주간 기록으로 구현 맡기기·Claude 재검수 전에 한도 기록을 먼저 지우고, 대기를 걸 때 건 시각을 남긴다", () => {
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "main.mjs"), "utf8");
  assert.match(src, /applyWeeklyLock\(process\.env\)\.then\(\(r\) => \{ WEEK_READING = r\?\.reading \?\? null;/);
  const body = (name) => src.slice(src.indexOf(`async function ${name}(`), src.indexOf("\n}\n", src.indexOf(`async function ${name}(`)));
  assert.match(body("workDecision"), /^async function workDecision\(run, mode\) \{\n  await clearLiftedLimit\(run\);/);
  const recheck = body("evaluateRecheck");
  assert.ok(recheck.indexOf("await clearLiftedLimit(run)") >= 0 && recheck.indexOf("await clearLiftedLimit(run)") < recheck.indexOf("C.claudeLimited(st)"));
  const clear = body("clearLiftedLimit");
  assert.match(clear, /C\.limitLiftedEarly\(\{ until, since \}, WEEK_READING\)/);
  assert.match(clear, /claudeLimitedUntil: null/);
  for (const m of body("holdUntilLimit").matchAll(/save\(run, \{ claudeLimitedUntil: until,([^}]*)/g)) assert.match(m[1], /claudeLimitedAt: now\(\)/);
});

test("2.214.0 [순서] 일찍 풀린 주간 한도는 검수 대기·PM 진단 대기도 풀고, 저장소 메모를 지금으로 당긴다", () => {
  // 재발 방지(2.214.0 독립 검토): 검수 대기(evaluatePR)와 PM 진단 대기(pmSeatWait)가 일찍 풀린 주간 한도를 몰라 원래 초기화(며칠 뒤)까지 기다릴 뻔함.
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "main.mjs"), "utf8");
  const body = (name) => src.slice(src.indexOf(`async function ${name}(`), src.indexOf("\n}\n", src.indexOf(`async function ${name}(`)));
  // #919 검수: 일찍 풀림은 검수할 자리(claudeCan·appOnly·route)를 정하기 전에 본다
  const ev = body("evaluatePR");
  const lift = ev.indexOf("if (C.claudeLimited(st) && (await clearLiftedLimit(run))) st = run.state;");
  assert.ok(lift > 0 && lift < ev.indexOf("C.reviewSeat("), "일찍 풀림을 자리 정하기 앞에서");
  assert.match(body("clearLiftedLimit"), /const \{ until, since \} = C\.limitPair\(st\);/, "since는 한도와 짝(#919 검수)");
  assert.match(body("clearLiftedLimit"), /await forgetClaudeLimit\(until, run\.n\);\n  return true;/);
  const forget = body("forgetClaudeLimit");
  assert.match(forget, /Date\.parse\(memo\) > Date\.parse\(until\)\) return;/, "더 늦은 다른 한도 메모는 그대로");
  assert.match(forget, /const next = C\.liveLimitAmong\(states, WEEK_READING\);/, "다른 계획에 걸린 한도로 당김(#919 검수)");
  assert.match(forget, /next \? C\.claudeLimitDesc\(next\.until, next\.since\) : C\.claudeLimitDesc\(now\(\)\)/);
  const seat = body("pmSeatWait");
  assert.match(seat, /C\.pmClaudeWait\(\{ memo: C\.limitMemoAt\(label\), memoSince: C\.limitMemoSince\(label\), mine: C\.validLimitUntil\(pair\.until\), since: pair\.since, reading: WEEK_READING \}\)/);
});

test("2.214.0 [경계] PM 진단 대기의 Claude 시각: 일찍 풀림은 이 계획의 한도에만 since를 짝지음(#919 검수)", () => {
  const now = Date.parse("2026-12-23T08:00:00Z");
  const iso = (h) => new Date(now + h * 3600e3).toISOString();
  const reading = { pct: 40, checkedAt: iso(-0.5), resetsAt: iso(72) };
  // 다른 계획이 방금 건 5시간 메모 + 이 계획은 어제 한도(since 24시간 전, 이미 지난 한도) → 메모를 그대로 셈(옛 판단은 '일찍 풀림'으로 무시)
  assert.equal(C.pmClaudeWait({ memo: iso(1), mine: null, since: iso(-24), reading, nowMs: now }), iso(1));
  // 이 계획 한도와 같은 메모이고 주간 한도가 일찍 풀림(건 시각 뒤 기록 40%) → 세지 않음
  assert.equal(C.pmClaudeWait({ memo: iso(40), mine: iso(40), since: iso(-2), reading, nowMs: now }), null);
  // 이 계획 한도가 일찍 풀렸어도, 다른(더 늦은) 메모는 그대로
  assert.equal(C.pmClaudeWait({ memo: iso(50), mine: iso(40), since: iso(-2), reading, nowMs: now }), iso(50));
  // 아직 100%면 풀리지 않음
  assert.equal(C.pmClaudeWait({ memo: iso(40), mine: iso(40), since: iso(-2), reading: { ...reading, pct: 100 }, nowMs: now }), iso(40));
  // [빈 값]
  assert.equal(C.pmClaudeWait({ nowMs: now }), null);
});

test("2.214.0 [겹침] 한도 짝·메모 걸린 시각·다른 계획의 남은 한도(#919 검수)", () => {
  const now = Date.parse("2026-12-23T08:00:00Z");
  const iso = (h) => new Date(now + h * 3600e3).toISOString();
  const reading = { pct: 3, checkedAt: iso(-0.5), resetsAt: iso(48) };
  // limitPair: 다른 이유의 대기(until 없음)의 since를 한도에 붙이지 않음 — 5시간 한도가 주간으로 보여 '일찍 풀림'이 되던 것
  const gateHeld = { held: { mode: "pause", since: iso(-24) }, claudeLimitedUntil: iso(3), claudeLimitedAt: iso(-2) };
  assert.deepEqual(C.limitPair(gateHeld), { until: iso(3), since: iso(-2) });
  assert.equal(C.limitLiftedEarly(C.limitPair(gateHeld), reading, now), false, "5시간 한도는 일찍 풀림 아님");
  assert.equal(C.limitLiftedEarly({ until: iso(3), since: iso(-24) }, reading, now), true, "옛 짝이면 잘못 풀림(되돌림 확인)");
  assert.deepEqual(C.limitPair({ held: { until: iso(5), since: iso(-1) }, claudeLimitedUntil: iso(5) }), { until: iso(5), since: iso(-1) });
  assert.deepEqual(C.limitPair({ held: { until: iso(-1), since: iso(-6) }, claudeLimitedUntil: iso(5), claudeLimitedAt: iso(-1) }), { until: iso(5), since: iso(-1) }, "지난 대기보다 더 늦은 한도(다른 레인이 적음)를 봄");
  assert.deepEqual(C.limitPair(null), { until: null, since: null });
  // 메모의 걸린 시각: 적고 읽기, 100자 제한, 옛 메모는 null
  const d = C.claudeLimitDesc(iso(40), iso(-30));
  assert.ok(d.length <= 100, `라벨 설명 100자 제한(${d.length})`);
  assert.equal(C.limitMemoAt({ description: d }), iso(40), "첫 시각은 풀림(지킴이)");
  assert.equal(C.limitMemoSince({ description: d }), iso(-30));
  assert.equal(C.limitMemoSince({ description: C.claudeLimitDesc(iso(40)) }), null);
  assert.equal(C.claudeLimitDesc(iso(40), "nope"), C.claudeLimitDesc(iso(40)));
  // [경계] 아주 큰·이상한 시각: 9999년은 그대로 읽고, 없는 날짜는 null(Date 범위 밖 값으로 깨지지 않음)
  assert.equal(C.limitMemoSince({ description: "Claude 사용량 한도 x까지 · 걸림 9999-12-31T23:59:59Z" }), "9999-12-31T23:59:59.000Z");
  assert.equal(C.limitMemoSince({ description: "· 걸림 2026-13-45T99:99:99Z" }), null);
  assert.equal(C.limitMemoSince(null), null);
  // pmClaudeWait: 닫힌 계획이 적은 주간 한도 메모도 메모 자신의 걸린 시각으로 일찍 풀림을 앎(옛 판단은 이틀 뒤까지 미룸)
  assert.equal(C.pmClaudeWait({ memo: iso(40), memoSince: iso(-30), mine: null, reading, nowMs: now }), null);
  assert.equal(C.pmClaudeWait({ memo: iso(3), memoSince: iso(-2), mine: null, reading, nowMs: now }), iso(3), "5시간 한도 메모는 그대로");
  // liveLimitAmong: 메모를 당길 때 다른 계획의 아직 걸린 5시간 한도를 남김(옛 코드는 지금으로 당겨 지워짐)
  const states = [
    { claudeLimitedUntil: iso(40), claudeLimitedAt: iso(-30) },   // 일찍 풀린 주간 한도 → 뺌
    { claudeLimitedUntil: iso(3), claudeLimitedAt: iso(-2) },     // 아직 걸린 5시간 한도 → 남김
    { claudeLimitedUntil: iso(-1), claudeLimitedAt: iso(-6) },    // 지난 한도 → 뺌
    {}, null,
  ];
  assert.deepEqual(C.liveLimitAmong(states, reading, now), { until: iso(3), since: iso(-2) });
  assert.equal(C.liveLimitAmong([states[0], states[2]], reading, now), null, "남은 한도 없음 → 지금으로");
  assert.equal(C.liveLimitAmong([], reading, now), null);
});

test("2.214.0 [순서] 닫힌 계획이 남긴 일찍 풀린 주간 메모는 새 5시간 한도로 바꾸고, PM 진단은 그 한도까지 기다림(#919 2차 검수)", () => {
  const now = Date.parse("2026-12-23T08:00:00Z");
  const iso = (h) => new Date(now + h * 3600e3).toISOString();
  const reading = { pct: 3, checkedAt: iso(-0.5), resetsAt: iso(48) };
  const oldMemo = { description: C.claudeLimitDesc(iso(48), iso(-30)) };   // 계획 A(닫힘)가 남긴 주간 메모 — 일찍 풀림
  assert.equal(C.claudeMemoNeedsUpdate(oldMemo, iso(4), reading, now), true, "더 이른 새 한도로도 바꿈(옛 판단은 안 바꿔 묻힘)");
  const newMemo = { description: C.claudeLimitDesc(iso(4), iso(0)) };
  assert.equal(C.pmClaudeWait({ memo: C.limitMemoAt(newMemo), memoSince: C.limitMemoSince(newMemo), mine: null, reading, nowMs: now }), iso(4), "계획 C의 진단은 B의 한도까지");
  // 아직 걸린 주간 메모(100%)는 더 이른 시각으로 줄이지 않음 — 예전 규칙 그대로
  assert.equal(C.claudeMemoNeedsUpdate(oldMemo, iso(4), { ...reading, pct: 100 }, now), false);
  // 걸린 시각 없는 옛 메모·메모 없음·더 늦은 시각·같은 시각·이상한 시각
  assert.equal(C.claudeMemoNeedsUpdate({ description: C.claudeLimitDesc(iso(48)) }, iso(4), reading, now), true, "2.241.0: 걸린 시각 없는 옛 메모는 새 한도에 자리를 내줌");
  assert.equal(C.claudeMemoNeedsUpdate(null, iso(4), reading, now), true);
  assert.equal(C.claudeMemoNeedsUpdate(newMemo, iso(6), reading, now), true);
  assert.equal(C.claudeMemoNeedsUpdate(newMemo, iso(4), reading, now), false);
  assert.equal(C.claudeMemoNeedsUpdate(oldMemo, iso(48), reading, now), false, "같은 시각이면 다시 안 씀");
  assert.equal(C.claudeMemoNeedsUpdate(oldMemo, "nope", reading, now), false);
});
