import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { CODEX_FREE_DESC, memoFix, quotaKnown, syncMemos } from "./codex-memo.mjs";

const NOW = Date.parse("2026-12-20T00:00:00Z"), OLD = "2026-12-25T01:11:57.000Z", NEW = "2026-12-26T22:17:40.000Z";
const win = (pct, resetsAt = NEW) => ({ pct, windowMins: 10080, resetsAt });
const quota = (o = {}) => ({ ok: true, allowed: true, fiveHour: win(3, "2026-12-20T03:00:00.000Z"), weekly: win(10), byLimit: [], ...o });
const label = (description) => ({ name: C.CODEX_LIMIT_LABEL, description });

// 재발 방지: 12-20·12-22 Codex가 되는데 퀀트 메모(12-25까지)만 남아 검수 59번을 Claude가 대신 함.
test("2.203.0 [순서] memoFix: 한도가 일찍 풀렸으면 메모를 비우고, 시각이 바뀌었으면 앞당기든 미루든 맞춘다", () => {
  assert.equal(memoFix(label(C.codexLimitDesc(OLD)), null, NOW), CODEX_FREE_DESC);
  assert.equal(C.codexLimitMemo(label(CODEX_FREE_DESC), NOW), null, "비운 메모는 한도로 읽히지 않음");
  assert.equal(C.codexUsable({ sw: { codex: true }, memoLabel: label(CODEX_FREE_DESC), nowMs: NOW }).ok, true);
  assert.equal(memoFix(label(C.codexLimitDesc(OLD)), NEW, NOW), C.codexLimitDesc(NEW), "미룸");
  assert.equal(memoFix(label(C.codexLimitDesc(NEW)), OLD, NOW), C.codexLimitDesc(OLD), "앞당김");
  assert.ok(CODEX_FREE_DESC.length <= 100, "GitHub 라벨 설명은 100자까지");
});

test("2.203.0 [경계·없음] memoFix: 라벨이 없거나 지난 메모면 한도일 때만 새로 적고, 1분 안 차이와 로그인 없음 메모는 그대로", () => {
  for (const l of [null, undefined, label(""), label(null), label(C.codexLimitDesc("2026-12-01T00:00:00.000Z")), label(CODEX_FREE_DESC)]) {
    assert.equal(memoFix(l, null, NOW), null);
    assert.equal(memoFix(l, NEW, NOW), C.codexLimitDesc(NEW));
  }
  assert.equal(memoFix(label(C.codexLimitDesc(NEW)), new Date(Date.parse(NEW) + 59_999).toISOString(), NOW), null);
  assert.ok(memoFix(label(C.codexLimitDesc(NEW)), new Date(Date.parse(NEW) + 60_000).toISOString(), NOW));
  assert.equal(memoFix(label(C.codexLimitDesc(OLD, "login")), null, NOW), null);
  assert.equal(memoFix(label(C.codexLimitDesc(OLD, "login")), NEW, NOW), null);
});

test("2.203.0 [빈 값·잘림·경계] quotaKnown: 못 쟀거나, 사용률이 하나도 없거나, 다 쓴 창의 풀리는 시각을 모르면 메모를 안 건드림", async () => {
  assert.equal(quotaKnown(quota()), true);
  // [경계] 아주 큰 값·아주 작은 값: 넘치면 다 쓴 것, 작으면 안 쓴 것
  assert.equal(quotaKnown(quota({ weekly: win(1e308) })), true); assert.equal(C.exhaustedUntil(quota({ weekly: win(1e308) }), NOW), NEW);
  assert.equal(C.exhaustedUntil(quota({ weekly: win(1e-300) }), NOW), null);
  for (const q of [null, undefined, {}, { ok: false, error: "login" }, quota({ ok: undefined }), quota({ fiveHour: null, weekly: null }), quota({ weekly: win(100, null) }), quota({ fiveHour: { pct: "x" }, weekly: { pct: NaN } })]) {
    assert.equal(quotaKnown(q), false, JSON.stringify(q));
    assert.deepEqual(await syncMemos({ gh: { get: () => assert.fail("읽지 않아야 함") }, repos: ["o/a"], quota: q, nowMs: NOW, log: () => {} }), []);
  }
});

test("2.203.0 [실패·되풀이] syncMemos: 저장소마다 고치거나 새로 만들고, 하나가 실패해도 나머지는 계속, 두 번째는 할 일 없음", async () => {
  const db = { "o/q": label(C.codexLimitDesc(OLD)), "o/new": null, "o/ok": label(C.codexLimitDesc(NEW)) }, log = [];
  const repoOf = (p) => /^\/repos\/(o\/\w+)\//.exec(p)[1];
  const gh = {
    get: async (p, o) => { assert.deepEqual(o, { allow404: true }); if (repoOf(p) === "o/bad") throw Object.assign(new Error("x"), { status: 403 }); return db[repoOf(p)]; },
    patch: async (p, b) => { assert.match(p, /labels\/orch%3Acodex-limit$/); db[repoOf(p)] = label(b.description); },
    post: async (p, b) => { assert.equal(b.name, C.CODEX_LIMIT_LABEL); db[repoOf(p)] = b; },
  };
  const go = (q) => syncMemos({ gh, repos: ["o/bad", "o/q", "o/new", "o/ok"], quota: q, nowMs: NOW, log: (x) => log.push(x) });
  const full = quota({ allowed: false, weekly: win(100) });
  assert.deepEqual(await go(full), ["o/q", "o/new"]);
  for (const r of ["o/q", "o/new", "o/ok"]) assert.equal(C.codexLimitMemo(db[r], NOW), NEW);
  assert.match(log[0], /o\/bad 못 맞춤: 403/);
  assert.deepEqual(await go(full), []);
  assert.deepEqual(await go(quota()), ["o/q", "o/new", "o/ok"], "풀리면 모두 비움");
  assert.deepEqual(await go(quota()), []);
});

test("2.203.0 [경로] usage.yml: 한도를 읽은 실행만, 등록부를 받은 뒤 메모를 맞춤", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/usage.yml", import.meta.url), "utf8");
  assert.match(y, /sparse-checkout: \|\n\s+scripts\/orch\n\s+docs\n/);
  const step = y.slice(y.indexOf("- name: Codex limit memo"), y.indexOf("- name: Publish snapshot"));
  assert.match(step, /if: steps\.codexread\.outcome == 'success'/);
  assert.match(step, /continue-on-error: true/);
  assert.match(step, /node scripts\/orch\/codex-memo\.mjs "\$RUNNER_TEMP\/codex-limits\.json"/);
  assert.match(step, /BOT_PAT: \$\{\{ secrets\.BOT_PAT \}\}/);
});
