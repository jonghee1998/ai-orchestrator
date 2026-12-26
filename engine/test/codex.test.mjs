import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { talk } from "../claude.mjs";
import { readRun, resetOf } from "../codex.mjs";
import { MODELS } from "../switches.mjs";

const NOW = Date.parse("2026-12-26T23:00:00Z"), at = (h) => NOW / 1000 + h * 3600;
const started = { type: "thread.started", thread_id: "t1" }, failed = (message) => [started, { type: "turn.failed", error: { message } }];

test("Codex 실행 기록: 한도, 로그인, 그 밖의 실패, 시간이 다 됨을 가른다", () => {
  assert.deepEqual(readRun([started, { type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } }], 0), { ok: true, session: "t1", shut: "", tokens: 7 });
  assert.equal(readRun(failed("You've hit your usage limit. Try again at 8:40 AM."), 1).shut, "사용량 한도");
  assert.equal(readRun(failed("unexpected status 401 Unauthorized"), 1).shut, "로그인 안 됨");
  assert.equal(readRun([], 1).shut, "실행 실패");
  assert.equal(readRun([started], null).shut, "");
});
test("Codex 한도가 풀리는 때는 다 찬 창에서만 읽는다", () => {
  const w = (usedPercent, h) => ({ usedPercent, resetsAt: at(h) });
  assert.equal(resetOf({ rateLimits: { primary: w(100, 2), secondary: w(40, 90) } }, NOW), at(2) * 1000);
  assert.equal(resetOf({ rateLimits: { primary: w(100, 2), secondary: w(100, 90) } }, NOW), at(90) * 1000);
  assert.equal(resetOf({ rateLimits: { primary: w(93, 2), secondary: w(41, 90) } }, NOW), null);
  assert.equal(resetOf(null, NOW), null);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-")), { astra, opus, sonnet } = MODELS;
/** 모델마다 정해 둔 답을 하는 가짜. 답이 "씀"이면 판정을 적고 끝난다. */
const look = async (answers, who = [astra, opus, sonnet]) => {
  const file = path.join(dir, `${Math.random()}.json`), asked = [];
  const run = async (mode, prompt, { model, resume }) => { asked.push([model, prompt, resume]); if (answers[model] === "씀") { fs.writeFileSync(file, "{}"); return { session: "s" }; } return answers[model]; };
  const { by, passed, until, missing } = await talk("review", "검수해", file, { minutes: 30, run, who }); return { by, passed, until, missing, asked };
};
test("검수: Codex가 보고, 막히면 같은 일을 Claude가 처음부터 이어받고, 누가 봤는지 남는다", async () => {
  assert.deepEqual(await look({ [astra]: "씀" }), { by: astra, passed: "", until: undefined, missing: false, asked: [[astra, "검수해", undefined]] });
  for (const [stop, why] of [[{ session: "c", shut: "사용량 한도", until: at(2) * 1000 }, "Codex 사용량 한도"], [{ session: null, shut: "로그인 안 됨" }, "Codex 로그인 안 됨"]])
    assert.deepEqual(await look({ [astra]: stop, [opus]: "씀" }), { by: opus, passed: why, until: undefined, missing: false, asked: [[astra, "검수해", undefined], [opus, "검수해", undefined]] });
});
test("검수: 둘 다 막히면 Claude가 풀리는 때를 기다리고, Claude를 껐으면 Codex가 풀리는 때를 기다린다", async () => {
  const codex = { session: "c", shut: "사용량 한도", until: 1 }, claude = { session: "d", until: 2 };
  const both = await look({ [astra]: codex, [opus]: claude }); assert.equal(both.until, 2); assert.equal(both.asked.length, 2);   // Opus의 한도는 Sonnet의 한도이기도 하다
  assert.equal((await look({ [astra]: codex }, [astra])).until, 1);
});
