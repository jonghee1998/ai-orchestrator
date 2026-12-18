import assert from "node:assert/strict";
import test from "node:test";
import { refreshSucceeded, usageRefreshMessage, usageRefreshingNote } from "./refresh";

test("refreshSucceeded: ok 이고 error 없으면 성공", () => {
  assert.equal(refreshSucceeded({ state: { kind: "ok" }, error: null }), true);
});
test("refreshSucceeded: 클릭 전 ok 였어도 reload 뒤 error 가 생기면 실패", () => {
  assert.equal(refreshSucceeded({ state: { kind: "ok" }, error: "network" }), false);
});
test("refreshSucceeded: 클릭 전 error 였어도 reload 뒤 error 가 사라지고 ok 면 성공", () => {
  assert.equal(refreshSucceeded({ state: { kind: "ok" }, error: null }), true);
});
test("refreshSucceeded: ok 가 아닌 상태는 실패", () => {
  for (const kind of ["loading", "error", "unauth", "notoken", "unconfigured"]) assert.equal(refreshSucceeded({ state: { kind }, error: null }), false);
});

const has = (s: string, ...yes: string[]) => yes.forEach((y) => assert.ok(s.includes(y), `${y} ⊂ ${s}`));
const no = (s: string, ...nos: string[]) => nos.forEach((n) => assert.ok(!s.includes(n), `${n} ⊄ ${s}`));
const U = (b: unknown, httpOk = true, status = 200) => usageRefreshMessage(httpOk, status, b as never);

test("usageRefreshMessage: Codex 실시간만 성공", () => {
  const m = U({ ok: true, claudeLive: null, codexLive: { ok: true }, results: [{ result: "unavailable" }] });
  has(m, "Codex 바로 반영"); no(m, "요청 실패", "1~2분");
});
test("usageRefreshMessage: Claude 실패 + Codex 성공", () => {
  has(U({ ok: true, claudeLive: { ok: false, error: "x" }, codexLive: { ok: true }, results: [] }), "Claude 실시간 실패(x)", "Codex 바로 반영");
});
test("usageRefreshMessage: Claude ok + running", () => {
  const m = U({ ok: true, claudeLive: { ok: true }, codexLive: null, results: [{ result: "running" }] });
  has(m, "Claude 바로 반영", "최근 확인 있음"); no(m, "1~2분", "방금 확인 시작");
});
test("usageRefreshMessage: running 만", () => {
  const m = U({ ok: true, claudeLive: null, codexLive: null, results: [{ result: "running" }] });
  has(m, "최근 확인 있음"); no(m, "1~2분");
});
test("usageRefreshMessage: Claude ok + requested", () => {
  has(U({ ok: true, claudeLive: { ok: true }, codexLive: null, results: [{ result: "requested" }] }), "Claude 바로 반영", "1~2분 뒤 반영 예상");
});
test("usageRefreshMessage: Claude ok + unavailable/빈 results", () => {
  for (const results of [[{ result: "unavailable" }], []]) {
    const m = U({ ok: true, claudeLive: { ok: true }, codexLive: null, results });
    has(m, "Claude 바로 반영"); no(m, "1~2분", "최근 확인");
  }
});
test("usageRefreshMessage: requested 가 running 보다 우선", () => {
  const m = U({ ok: true, claudeLive: null, codexLive: null, results: [{ result: "requested" }, { result: "running" }] });
  has(m, "확인 요청함 · 1~2분 뒤 반영 예상"); no(m, "최근 확인 있음");
});
test("usageRefreshMessage: 실패", () => {
  assert.ok(U({ ok: false, error: "write_unconfigured" }).startsWith("요청 실패 · "));
  assert.ok(U({ ok: true }, false, 500).startsWith("요청 실패 · "));
  assert.equal(U(null, false, 502), "요청 실패 · 502");
});
test("usageRefreshingNote: requested", () => {
  for (const r of [[{ usageRefresh: "requested" }], [{ usageRefresh: "running" }, { usageRefresh: "requested" }]]) has(usageRefreshingNote(r)!, "1~2분", "예상");
});
test("usageRefreshingNote: running 만", () => {
  const m = usageRefreshingNote([{ usageRefresh: "running" }])!;
  has(m, "최근 시작된 확인 실행"); no(m, "1~2분", "반영됩니다");
});
test("usageRefreshingNote: 그 외는 null", () => {
  for (const r of [[{ usageRefresh: "fresh" }], [{ usageRefresh: "unavailable" }], [{}], []]) assert.equal(usageRefreshingNote(r), null);
});
test("오래된 스냅샷 + running 상태에서 버튼 갱신", () => {
  const a = usageRefreshMessage(true, 200, { ok: true, claudeLive: { ok: true }, codexLive: null, results: [{ result: "running" }] });
  const b = usageRefreshingNote([{ usageRefresh: "running" }])!;
  for (const s of [a, b]) no(s, "1~2분", "반영됩니다", "새로고침하면 반영");
});

// 2.104.0 재발 방지: 실시간 값이 보이는데 '값이 1시간 넘게 지났어요'가 떴다(12-18 화면).
test("2.104.0 usageRefreshingNote: Claude·Codex 둘 다 실시간이면 숨김, 하나만 실시간이면 나머지 이름으로", () => {
  for (const r of [[{ usageRefresh: "requested" }], [{ usageRefresh: "running" }]]) {
    assert.equal(usageRefreshingNote(r, { claudeLive: true, codexLive: true }), null);
    assert.match(usageRefreshingNote(r, { claudeLive: true, codexLive: false })!, /^Codex 값이/);
    assert.match(usageRefreshingNote(r, { claudeLive: false, codexLive: true })!, /^Claude 값이/);
    assert.match(usageRefreshingNote(r)!, /^값이/);
  }
});
