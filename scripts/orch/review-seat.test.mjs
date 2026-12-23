// 2.214.0: "이 커밋을 지금 누가 검수하나, 언제까지 기다리나"(core.reviewSeat)와 '로그인 없음' 메모(codexNoLogin)·PM 진단 대기(pmWaiting)의 표.
// 재발 방지: 이 판단이 evaluatePR 안에 흩어져 있을 때 한 길을 고치면 옆길이 어긋나 #919가 검수에서 여덟 번 되돌아왔다.
// 여기서는 상태 조합을 모두 돌리고(전수), 가짜 GitHub 흐름의 조합은 flow.test '2.214.0 [조합]'이 지킨다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as C from "./core.mjs";
import { TIMERS } from "./reconcile.mjs";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const at = (h) => new Date(NOW + h * 3600e3).toISOString();
const HEAD = "a".repeat(40), OLD = "b".repeat(40);
const AXES = {
  codex: [true, false], opus: [true, false], hasKey: [true, false], impl: [null, "codex"],
  claude: [null, -1, 4],                        // Claude 한도: 없음·지남·4시간 남음
  memo: [null, "limit", "login", "free"],       // 저장소 메모(살아 있는 것·한도 없음)
  asked: [null, "claude", "codex", "both"],     // 이 커밋에 이미 부른 검수(판정을 기다리거나 이미 나옴). both = 예전 엔진이 둘 다 남긴 상태
  fell: [null, "limit", "login", "error", undefined, "old"],   // 이 커밋을 Claude로 넘긴 까닭(undefined = 예전 상태, old = 다른 커밋)
};
function* combos(keys = Object.keys(AXES), cur = {}) {
  if (!keys.length) { yield cur; return; }
  for (const v of AXES[keys[0]]) yield* combos(keys.slice(1), { ...cur, [keys[0]]: v });
}
const run = (c) => {
  const st = { impl: c.impl, claudeLimitedUntil: c.claude == null ? null : at(c.claude), codexFallbackFor: c.fell === null ? null : c.fell === "old" ? OLD : HEAD, claudeReviewFor: ["claude", "both"].includes(c.asked) ? HEAD : OLD, codexReviewFor: ["codex", "both"].includes(c.asked) ? HEAD : OLD, codexFallbackWhy: c.fell === "old" ? "error" : c.fell ?? null };
  const memo = c.memo === "free" ? { until: null, why: null, free: true } : c.memo ? { until: at(2), why: c.memo, free: false } : { until: null, why: null, free: false };
  return C.reviewSeat({ sw: { codex: c.codex, opus: c.opus }, hasKey: c.hasKey, st, memo, head: HEAD, nowMs: NOW });
};

test("2.214.0 reviewSeat 전수: 모든 상태 조합에서 자리·대기 규칙이 지켜짐(#919)", () => {
  let n = 0;
  for (const c of combos()) {
    n++;
    const r = run(c), why = JSON.stringify(c);
    const claudeCan = c.opus && !(c.claude > 0);
    // 이미 부른 검수가 있으면 한도·메모가 어떻게 바뀌든 그 자리에 머문다(넘긴 Codex·Codex가 만든 스텝은 빼고)
    const fellHere = c.fell !== null && c.fell !== "old";
    if (((c.asked === "claude" || (c.asked === "both" && fellHere)) && c.opus) || (c.asked === "codex" && c.codex && !fellHere && !(c.impl === "codex" && claudeCan))) {
      assert.deepEqual([r.route, r.appOnly, r.waitUntil], [c.asked === "both" ? "claude" : c.asked, false, null], why);
      continue;
    }
    const healed = c.fell === "login" && c.hasKey && ["free", "limit"].includes(c.memo);   // 메모가 바뀜 = 로그인이 되살아남 → '한도로 넘김'과 같음
    const fell = healed ? "limit" : c.fell;
    const noLogin = !c.hasKey || c.memo === "login" || fell === "login";
    const codexCan = c.codex && !noLogin && c.memo !== "limit";   // 지금 직접 Codex가 돌 수 있나
    // 대기 시각은 Claude를 기다릴 때만, 그리고 Claude가 검수할 자리면서 한도면 반드시 있다
    assert.equal(r.waitUntil, c.opus && c.claude > 0 && (r.appOnly || r.route === "claude") ? at(4) : null, why);
    if (r.route === "claude") assert.ok(claudeCan || r.waitUntil, `한도 중인 Claude를 대기 시각 없이 고르지 않음 ${why}`);
    if (r.route === "codex" && !r.appOnly) assert.ok(codexCan, `돌 수 없는 직접 Codex를 고르지 않음 ${why}`);
    if (r.appOnly) assert.ok(noLogin && !claudeCan && c.codex, `앱만 쓰는 것은 로그인·열쇠가 없고 Claude도 못 할 때만 ${why}`);
    if (noLogin && !claudeCan && c.codex && c.impl !== "codex") assert.ok(r.appOnly, `앱 판정을 받는다 — 메모가 지나도(넘긴 까닭 login) 묶이지 않음 ${why}`);
    if (c.impl === "codex" && claudeCan) assert.equal(r.route, "claude", `Codex가 만든 것은 Claude가 ${why}`);
    // 한도로 넘긴 커밋은 Claude가 못 하고 Codex가 풀렸으면 Codex로 돌아온다. 실행 오류·까닭 모름은 끝까지 Claude
    if (fell === "limit" && codexCan && !claudeCan) assert.equal(r.route, "codex", why);
    if ((fell === "error" || fell === undefined) && !noLogin) assert.equal(r.route, c.opus ? "claude" : null, why);
    if (fell === "limit" && claudeCan) assert.equal(r.route, "claude", `Claude가 할 수 있으면 넘긴 대로 ${why}`);
    // 아무도 못 하는 null은 정말 아무도 없을 때만
    if (r.route === null) assert.ok(!c.opus && !(codexCan && ![undefined, "error"].includes(fell)), why);
  }
  assert.equal(n, 2 * 2 * 2 * 2 * 3 * 4 * 4 * 6);
});

test("2.214.0 codexNoLogin: '로그인 없음' 메모는 기다림이 시작된 시각과 짝지어 본다 — 지난 지 몇 시간이든 유지, 훨씬 전 메모는 무시(#919)", () => {
  const label = (h, why = "login") => ({ description: C.codexLimitDesc(at(h), why) });
  const M = TIMERS.codexNoLoginMin / 60;
  const ask = (memo, st, extra = {}) => C.codexNoLogin({ label: typeof memo === "number" ? label(memo) : memo, st, nowMs: NOW, ...extra });
  const stop = { status: "blocked", blockedAt: at(-20) };                                        // 20시간 전에 멈춤
  const wait = { status: "fixing", claudeLimitedUntil: at(40), claudeLimitedAt: at(-20) };       // 20시간 전부터 Claude 한도 대기
  for (const st of [stop, wait, { ...wait, status: "blocked", blockedAt: at(-1) }, { status: "implementing", held: { until: at(40), since: at(-20) } }])
    for (const [memo, want] of [[2, true], [-1, true], [-4, true], [-20, true], [-20 - M + 0.1, true], [-20 - M - 0.1, false], [-240, false]]) assert.equal(ask(memo, st), want, `메모 ${memo}시간 ${JSON.stringify(st)}`);
  // 끝난 한도·풀린 멈춤의 시각은 쓰지 않음 → 지금 기준
  for (const st of [null, {}, { claudeLimitedUntil: at(-1), claudeLimitedAt: at(-20) }, { status: "implementing", blockedAt: at(-20) }, { status: "blocked", blockedAt: "x" }]) { assert.equal(ask(-4, st), false); assert.equal(ask(-1, st), true); }
  for (const m of [label(2, "limit"), { description: C.CODEX_FREE_DESC }, null, { description: "Codex 로그인 없음" }]) assert.equal(ask(m, stop), false);
  assert.equal(ask(null, {}, { hasKey: false }), true, "열쇠 없음");
  assert.equal(ask(null, { codexFallbackWhy: "login" }), false, "계획에 남은 옛 까닭은 근거가 아님 — 저장소 메모만");
  assert.equal(ask(null, { codexFallbackWhy: "limit" }), false);
  // 구현 넘김도 같은 답을 쓴다
  const sw = { codex: true, codexDev: true };
  assert.equal(C.pickImpl(wait, sw, NOW), "codex"); assert.equal(C.pickImpl(wait, sw, NOW, { noLogin: true }), "claude");
});

test("2.214.0 pmWaiting: 한도가 풀리기를 기다리는 진단만 사람 몫에서 뺌", () => {
  const st = { status: "blocked", unblockAt: null, pmWaitUntil: at(2) };
  assert.equal(C.pmWaiting(st, NOW), true);
  assert.equal(C.pmWaiting({ ...st, pmWaitUntil: at(-0.4) }, NOW), true, "풀린 뒤 30분 여유");
  assert.equal(C.pmWaiting({ ...st, pmWaitUntil: at(-0.6) }, NOW), false);
  assert.equal(C.pmWaiting({ ...st, unblockAt: at(0) }, NOW), false, "이미 부름");
  assert.equal(C.pmWaiting({ ...st, status: "reviewing" }, NOW), false);
  for (const v of [null, undefined, "", "x"]) assert.equal(C.pmWaiting({ ...st, pmWaitUntil: v }, NOW), false);
  assert.equal(C.pmWaiting(null, NOW), false);
});

test("2.214.0 한 곳만: evaluatePR은 자리를 reviewSeat로만 정하고, 검수 대기는 clearReviewHold·releaseHold로만 지운다(#919)", () => {
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "main.mjs"), "utf8");
  const body = (name) => { const i = src.indexOf(`async function ${name}(`); return src.slice(i, src.indexOf("\n}\n", i)); };
  const ev = body("evaluatePR");
  assert.match(ev, /C\.reviewSeat\(/);
  for (const bad of ["C.reviewRoute(", "C.codexUsable(", "held: null", "codexFallbackWhy ==="]) assert.ok(!ev.includes(bad), `evaluatePR에 ${bad} 없음`);
  assert.equal(ev.split("C.claudeLimited(").length - 1, 1, "일찍 풀림 확인 한 번뿐");
  for (const fn of ["onPass", "onFail"]) assert.match(body(fn), /^[^\n]*\n  await clearReviewHold\(run\);\n/, `${fn} 맨 앞에서 검수 대기를 지움`);
  assert.ok(ev.indexOf("await clearReviewHold(run);") > 0 && ev.indexOf("await clearReviewHold(run);") < ev.indexOf("C.decide(review"), "판정이 나오면 CI를 기다리는 동안에도");
  assert.match(body("workDecision"), /C\.limitPair\(run\.state\)/, "구현·수정 맡기기는 대기 기록이 없어도 계획의 한도를 봄");
});
