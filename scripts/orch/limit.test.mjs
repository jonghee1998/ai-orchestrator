import test from "node:test";
import assert from "node:assert/strict";
import { limitUntil, events } from "./limit.mjs";
import * as LIMIT from "./limit.mjs";
import { exhaustedUntil } from "./codex-limits.mjs";

const NOW = Date.parse("2026-11-24T07:34:00Z");
const ev = (status, five, seven, extra = {}) => JSON.stringify({ type: "rate_limit_event", rate_limit_info: {
  status, resetsAt: five?.resetsAt, unifiedWindows: { five_hour: five, seven_day: seven }, ...extra } });
const at = (iso) => Date.parse(iso) / 1000;

test("rejected 5h window -> its reset time", () => {
  const t = ev("rejected", { status: "rejected", resetsAt: at("2026-11-24T09:00:00Z") }, { status: "allowed", resetsAt: at("2026-11-28T00:00:00Z") });
  assert.equal(limitUntil(t, NOW), "2026-11-24T09:00:00.000Z");
});

test("both windows rejected -> the later reset (7d)", () => {
  const t = ev("rejected", { status: "rejected", resetsAt: at("2026-11-24T09:00:00Z") }, { status: "rejected", resetsAt: at("2026-11-27T03:00:00Z") });
  assert.equal(limitUntil(t, NOW), "2026-11-27T03:00:00.000Z");
});

test("allowed / allowed_warning -> no limit; a later allowed clears an earlier rejection", () => {
  assert.equal(limitUntil(ev("allowed", { status: "allowed", resetsAt: at("2026-11-24T09:00:00Z") }), NOW), null);
  assert.equal(limitUntil(ev("allowed_warning", { status: "allowed_warning", resetsAt: at("2026-11-24T09:00:00Z") }), NOW), null);
  const t = [ev("rejected", { status: "rejected", resetsAt: at("2026-11-24T09:00:00Z") }), ev("allowed", { status: "allowed", resetsAt: at("2026-11-24T09:00:00Z") })].join("\n");
  assert.equal(limitUntil(t, NOW), null);
});

test("no window details -> rate_limit_info.resetsAt", () => {
  const t = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: at("2026-11-24T10:00:00Z") } });
  assert.equal(limitUntil(t, NOW), "2026-11-24T10:00:00.000Z");
});

test("older CLI: error result 'usage limit reached|<epoch>'", () => {
  const t = JSON.stringify({ type: "result", subtype: "success", is_error: true, result: `Claude AI usage limit reached|${at("2026-11-24T12:00:00Z")}` });
  assert.equal(limitUntil(t, NOW), "2026-11-24T12:00:00.000Z");
});

test("JSON array transcript (claude-code-action execution output) works too", () => {
  const arr = JSON.stringify([{ type: "system", subtype: "init" }, JSON.parse(ev("rejected", { status: "rejected", resetsAt: at("2026-11-24T09:00:00Z") })), { type: "result", is_error: true }]);
  assert.equal(limitUntil(arr, NOW), "2026-11-24T09:00:00.000Z");
  assert.equal(events(arr).length, 3);
});

test("past reset, absurd future, other errors, empty or broken input -> null", () => {
  assert.equal(limitUntil(ev("rejected", { status: "rejected", resetsAt: at("2026-11-24T07:00:00Z") }), NOW), null, "already lifted");
  assert.equal(limitUntil(ev("rejected", { status: "rejected", resetsAt: at("2026-12-30T00:00:00Z") }), NOW), null, "> 8 days");
  assert.equal(limitUntil(JSON.stringify({ type: "result", is_error: true, result: "API Error: 500" }), NOW), null);
  assert.equal(limitUntil("", NOW), null);
  assert.equal(limitUntil("not json\n{broken", NOW), null);
});

test("Codex (2.18.1): exhaustedUntil = latest reset of the windows at 100 %; not allowed without a full window -> earliest; else null", () => {
  const h = (x) => new Date(NOW + x * 3600e3).toISOString();
  assert.equal(exhaustedUntil({ allowed: true, fiveHour: { pct: 100, resetsAt: h(2) }, weekly: { pct: 40, resetsAt: h(100) } }, NOW), h(2));
  assert.equal(exhaustedUntil({ allowed: false, fiveHour: { pct: 100, resetsAt: h(2) }, weekly: { pct: 100, resetsAt: h(30) } }, NOW), h(30));
  assert.equal(exhaustedUntil({ allowed: false, fiveHour: { pct: 90, resetsAt: h(2) }, weekly: { pct: 40, resetsAt: h(100) } }, NOW), h(2));
  assert.equal(exhaustedUntil({ allowed: true, fiveHour: { pct: 99, resetsAt: h(2) }, weekly: { pct: 40, resetsAt: h(100) } }, NOW), null);
  assert.equal(exhaustedUntil({ allowed: true, fiveHour: { pct: 100, resetsAt: h(-1) } }, NOW), null, "already reset");
  assert.equal(exhaustedUntil({ allowed: true, weekly: { pct: 100, resetsAt: h(24 * 9) } }, NOW), null, "more than 8 days");
  assert.equal(exhaustedUntil({ allowed: true, fiveHour: null, weekly: null, byLimit: [{ id: "codex", primary: { pct: 100, resetsAt: h(3) } }] }, NOW), h(3));
  assert.equal(exhaustedUntil({ allowed: true, fiveHour: { pct: 3, resetsAt: h(1) }, weekly: { pct: 10, resetsAt: h(9) }, byLimit: [{ id: "other_model", primary: { pct: 100, resetsAt: h(3) } }] }, NOW), null, "2.206.0: 다른 모델만의 한도는 검수 한도가 아님(codex-limits --until도 이 함수를 씀)");
  assert.equal(exhaustedUntil(null, NOW), null);
});

test("authFailed (2.89.0): an expired or revoked Claude login key is told apart from other failures", () => {
  const { authFailed } = LIMIT;
  const res = (result) => JSON.stringify({ type: "result", is_error: true, result });
  assert.equal(authFailed(res("OAuth token has expired. Please obtain a new token or refresh your existing token.")), true);
  assert.equal(authFailed(res("Invalid API key · Please run /login")), true);
  assert.equal(authFailed(res('API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}')), true);
  assert.equal(authFailed(JSON.stringify({ type: "assistant", error: "authentication_failed", message: { content: [] } })), true);
  // 다른 실패는 아님
  assert.equal(authFailed(res("API Error: 500")), false);
  assert.equal(authFailed(res("Claude AI usage limit reached|1764000000")), false);
  assert.equal(authFailed(JSON.stringify({ type: "result", is_error: false, result: "please run /login 문서를 고쳤다" })), false, "성공한 실행의 글은 보지 않음");
  assert.equal(authFailed(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "authentication_error 처리 코드를 고친다" }] } })), false, "작업 내용 속 낱말은 아님");
  assert.equal(authFailed(""), false);
});
