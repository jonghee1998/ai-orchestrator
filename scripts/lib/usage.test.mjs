import "./test-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { claudeFromStream, codexQuota, readUsage, usageBody } from "./usage.mjs";
import { codexOpen, codexStatus, normalizeLimits } from "./codex.mjs";

const NOW = Date.parse("2026-12-26T12:00:00Z"), at = (h) => new Date(NOW + h * 3600_000).toISOString(), w = (pct, h) => ({ pct, resetsAt: h == null ? null : at(h) });

test("Claude 사용률: 마지막 한도 기록을 읽고, 깨진 줄은 건너뛴다", () => {
  const ev = (u) => JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { five_hour: { utilization: u, resetsAt: NOW / 1000 }, seven_day: { utilization: 0.56, resetsAt: NOW / 1000 } } } });
  const r = claudeFromStream(`${ev(0.1)}\n{깨짐\n${ev(0.255)}\n`);
  assert.deepEqual([r.fiveHour.pct, r.sevenDay.pct, r.sevenDay.resetsAt], [25.5, 56, at(0)]);
  assert.equal(claudeFromStream(""), null);
});
test("Codex 한도: 다 쓴 창이 여럿이면 늦은 때, 풀리는 때를 모르면 비움, 지난 값은 안 침", () => {
  for (const [q, want] of [
    [null, [false, null]], [{ fiveHour: w(20, 1), weekly: w(40, 90) }, [false, null]],
    [{ fiveHour: w(100, 2), weekly: w(100, 90) }, [true, at(90)]], [{ fiveHour: w(100, 2), weekly: w(40, 90) }, [true, at(2)]],
    [{ fiveHour: w(100, null), weekly: w(100, 90) }, [true, null]], [{ fiveHour: w(100, -1), weekly: w(40, 90) }, [false, null]],
    [{ allowed: false, fiveHour: w(20, 2), weekly: w(40, 90) }, [true, at(2)]], [{ allowed: false }, [true, null]],
    [{ weekly: w(100, 24 * 30) }, [true, null]], [{ fiveHour: w(1, 1), byLimit: [{ id: "codex", primary: w(100, 5) }, { id: "other", primary: w(100, 9) }] }, [true, at(5)]],
  ]) { const r = codexStatus(q, NOW); assert.deepEqual([r.limited, r.limitedUntil], want, JSON.stringify(q)); }
});
test("Codex를 불러도 되나: 스위치, 열쇠, 로그인, 한도", () => {
  const env = { ORCH_HAS_CODEX_KEY: "yes" }, use = (quota, needsLogin = false) => ({ codex: { quota, needsLogin } });
  assert.equal(codexOpen(null, env, NOW), true); assert.equal(codexOpen(use({ weekly: w(40, 9) }), env, NOW), true);
  assert.equal(codexOpen(use({ weekly: w(100, 9) }), env, NOW), false); assert.equal(codexOpen(use(null, true), env, NOW), false);
  assert.equal(codexOpen(null, { ...env, ORCH_CODEX: "off" }, NOW), false); assert.equal(codexOpen(null, { ORCH_HAS_CODEX_KEY: "no" }, NOW), false);
});
test("스냅샷은 적은 그대로 다시 읽히고, 읽기에 실패하면 앞 값을 지킨다", () => {
  const read = { ok: true, ...normalizeLimits({ rateLimits: { primary: { usedPercent: 100, resetsAt: NOW / 1000 + 7200 }, secondary: { usedPercent: 30 } } }) };
  const q = codexQuota(read, null, at(0), null), u = { v: 1, claude: null, claudeError: "a --> b", codex: { ...q, ...codexStatus(q.quota, NOW) } }, body = usageBody(u);
  assert.deepEqual(readUsage(body), u); assert.match(body, /한도 소진/);
  assert.deepEqual(codexQuota({ ok: false, error: "조회 실패" }, u.codex, at(3), null).quota, q.quota);
  assert.equal(codexQuota({ ok: false, needsLogin: true, error: "로그인 필요" }, u.codex, at(3), null).needsLogin, true);
});
