import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JOB, MODES, args, readRun } from "../claude.mjs";
import { PRICE, keep, meter, pay, spentOf } from "../meter.mjs";
import { artifactName, summarizeTokens } from "../../scripts/orch/tokens.mjs";
import { PRICE as OLD } from "../../scripts/speed.mjs";
import { notOnlyLook } from "../look.mjs";

let hasTs = true; try { createRequire(path.resolve("package.json")).resolve("typescript"); } catch { hasTs = false; }

const NOW = 1_800_000_000_000, sec = NOW / 1000;
const limit = (status, resetsAt, unifiedWindows) => ({ type: "rate_limit_event", rate_limit_info: { status, resetsAt, unifiedWindows } });
const fail = (result) => ({ type: "result", is_error: true, result });
const week = (utilization) => limit("allowed", sec + 60, { seven_day: { status: "allowed", utilization, resetsAt: sec + 9e5 } });
test("한도가 풀리는 때를 읽는다", () => {
  const u = (...e) => readRun(e, 1, NOW).until;
  assert.equal(u(limit("rejected", sec + 60), fail("limit")), NOW + 60_000);
  assert.equal(u(limit("rejected", sec + 60, { five: { status: "rejected", resetsAt: sec + 300 }, week: { status: "allowed", resetsAt: sec + 9e5 } }), fail("x")), NOW + 300_000);
  assert.equal(u(limit("rejected", sec + 60), limit("allowed", sec + 60)), null);
  assert.equal(u(limit("rejected", sec + 60), { type: "result", is_error: false }), null);
  assert.equal(u(limit("rejected", sec + 30 * 86400), fail("x")), null);
});
test("자리의 시계는 워크플로의 한도와 같다", () => {
  const yml = fs.readFileSync(new URL("../../.github/workflows/next.yml", import.meta.url), "utf8");
  for (const [job, minutes] of Object.entries(JOB)) assert.equal(Number(new RegExp(`\\n  ${job}:[^]*?timeout-minutes: (\\d+)`).exec(yml)[1]), minutes, job);
});
test("로그인 거절", () => {
  const r = readRun([{ type: "system", session_id: "s1" }, { type: "result", is_error: false }]);
  assert.deepEqual([r.ok, r.session], [true, "s1"]);
  assert.equal(readRun([fail("OAuth token has expired")]).shut, "login");
});
test("비용: 토큰으로 셈해, 도중에 끊겨도 그때까지 쓴 것이 남는다", () => {
  const start = (id, model, u, who) => ({ type: "stream_event", parent_tool_use_id: who ?? null, event: { type: "message_start", message: { id, model, usage: u } } });
  const end = (u, who) => ({ type: "stream_event", parent_tool_use_id: who ?? null, event: { type: "message_delta", usage: u } });
  const m = meter(), dir = fs.mkdtempSync(path.join(os.tmpdir(), "spent-"));
  const talk = [start("a", "claude-opus-5-6", { input_tokens: 1000, cache_read_input_tokens: 1e6, output_tokens: 1 }), start("b", "claude-sonnet-5-6", { input_tokens: 1e6, output_tokens: 1 }, "t1"),
    end({ output_tokens: 10_000, input_tokens: null }), end({ output_tokens: 1000 }, "t1"), { type: "assistant", message: { id: "a", usage: { input_tokens: 1000, output_tokens: 1 } } }];
  for (const e of talk) if (m.add(e)) keep(m, dir);
  m.add(week(0.531)); keep(m, dir);
  const s = { cost: 1, tokens: 5 }; assert.deepEqual(pay(s, dir), { pct: 53.1, resetsAt: NOW + 9e8 });   // 4×0.001 + 0.2 + 20×0.01 + 2 + 10×0.001
  assert.equal(s.cost.toFixed(3), "3.414"); assert.equal(s.tokens, 2_012_005);
  assert.ok(pay(s, dir)); assert.equal(s.tokens, 2_012_005);   // 받는 자리가 끊겨 다시 돌아도 같은 것은 한 번만
  keep(m, dir, { GITHUB_RUN_ID: "2", GITHUB_RUN_ATTEMPT: "1", GITHUB_JOB: "make" }); pay(s, dir); assert.equal(s.tokens, 4_024_005);   // 같은 만큼 썼어도 다른 실행이면 더한다
});
test("값 표가 상황판의 것과 같다(옛 엔진을 지울 때 하나로)", () => {
  for (const [k, [i, o, r, w]] of Object.entries(PRICE)) { const p = OLD[k]; assert.deepEqual([i, w, r, o], [p.in, p.cw, p.cr, p.out]); }
});
test("카드 밖에서 돈 것: 하루 기록이 모으는 이름은 옛 도구와 같고, 비용은 보조 AI까지 토큰으로 센다", () => {
  const usage = { input_tokens: 18, output_tokens: 72185, cache_read_input_tokens: 797180, cache_creation_input_tokens: 770307, cache_creation: { ephemeral_1h_input_tokens: 0 } };
  const result = { type: "result", num_turns: 31, duration_ms: 737_400, usage, total_cost_usd: 99, modelUsage: {
    "claude-haiku-5-5": { inputTokens: 1e6, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }, "claude-fable-5-2": { inputTokens: 18, outputTokens: 72185, cacheReadInputTokens: 797180, cacheCreationInputTokens: 770307 } } };
  const events = [week(0.4), { type: "assistant" }, week(0.55), result], env = { GITHUB_JOB: "design" };
  const x = spentOf("lab-design", JSON.stringify(events), env);
  assert.equal(x.artifact, artifactName(summarizeTokens("lab-design", events), env));
  assert.match(x.text, /^lab-design: fable · \$10\.85 · 토큰 2640천 · 31번 · 737초$/);   // 8×0.000018 + 10×0.770307 + 0.2×0.79718 + 40×0.072185 + 0.1
  assert.equal(x.week.pct, 55);
  assert.deepEqual(spentOf("usage", events.map((e) => JSON.stringify(e)).join("\n"), env).week, x.week);   // 줄마다 JSON
  for (const raw of ["", "{", "[]", JSON.stringify([{ type: "result", is_error: true }])]) assert.deepEqual(spentOf("a", raw), { text: "", artifact: "", week: null });
});
test("명령 막기: 지우기·옮기기·올리기는 어디에도 없고, 검수는 목록 밖을 모두 거절한다", () => {
  for (const m of Object.values(MODES)) {
    for (const c of ["rm", "mv", "cp"]) assert.ok(m.deny.includes(`Bash(${c}:*)`));
    assert.ok(!m.allow.some((a) => /Bash\((git push|gh|curl|wget|sudo|bash|sh)\b/.test(a) || a === "Bash"));
  }
  const a = args("review", "m"); assert.equal(a[a.indexOf("--permission-mode") + 1], "dontAsk"); assert.ok(MODES.review.deny.includes("Edit"));
});
test("겉만: 스타일 파일만이면 예, 가릴 수 없으면 아니오", () => {
  assert.equal(notOnlyLook([{ file: "a.css", before: "a", after: "b" }]), null);
  assert.match(notOnlyLook([{ file: "a.mjs", before: "a", after: "b" }]), /가릴 수 없음/);
});
test("겉만: 단추를 폼 밖으로 옮긴 것은 겉만이 아니다", { skip: !hasTs && "typescript를 안 깐 자리" }, () => {
  const page = (a, b) => `export const A = () => <div><form onSubmit={send}>${a}</form>${b}</div>;\n`, see = (after) => notOnlyLook([{ file: "a.tsx", before: page("<button>보내기</button>", ""), after }]);
  assert.ok(see(page("", "<button>보내기</button>"))); assert.equal(see(page("<button className=\"b\">보내기</button>", "")), null);
});
