import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { talk } from "../claude.mjs";
import { approve, mask, readRun, resetOf } from "../codex.mjs";
import { MODELS } from "../switches.mjs";

const NOW = Date.parse("2026-12-26T23:00:00Z"), at = (h) => NOW / 1000 + h * 3600;
const started = { type: "thread.started", thread_id: "t1" }, failed = (message) => [started, { type: "turn.failed", error: { message } }];

test("Codex 실행 기록: 한도, 로그인, 그 밖의 실패, 시간이 다 됨을 가른다", () => {
  assert.deepEqual(readRun([started, { type: "turn.completed", usage: { input_tokens: 5, cached_input_tokens: 4, output_tokens: 2 } }], 0), { ok: true, session: "t1", shut: null, tokens: 7, again: 4 });
  assert.equal(readRun(failed("You've hit your usage limit. Try again at 8:40 AM."), 1).shut, "limit");
  assert.equal(readRun(failed("unexpected status 401 Unauthorized"), 1).shut, "login");
  assert.equal(readRun([], 1).shut, "none");
  assert.equal(readRun([started], null).shut, null);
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
  const { by, passed, until, end } = await talk("review", "검수해", file, { minutes: 30, run, who }); return { by, passed, until, end, asked };
};
test("검수: Codex가 보고, 막히면 같은 일을 Claude가 처음부터 이어받고, 누가 봤는지 남는다", async () => {
  assert.deepEqual(await look({ [astra]: "씀" }), { by: astra, passed: "", until: null, end: "done", asked: [[astra, "검수해", undefined]] });
  for (const [stop, why] of [[{ session: "c", shut: "limit", until: at(2) * 1000 }, "Codex 사용량 한도"], [{ session: null, shut: "login" }, "Codex 로그인 안 됨"]])
    assert.deepEqual(await look({ [astra]: stop, [opus]: "씀" }), { by: opus, passed: why, until: stop.until ?? null, end: "done", asked: [[astra, "검수해", undefined], [opus, "검수해", undefined]] });
});
test("검수: 둘 다 한도면 먼저 풀리는 때까지만 기다린다", async () => {
  const codex = { session: "c", shut: "limit", until: 1 }, claude = { session: "d", shut: "limit", until: 2 };
  const both = await look({ [astra]: codex, [opus]: claude }); assert.deepEqual([both.end, both.until], ["limit", 1]); assert.equal(both.asked.length, 2);   // Opus의 한도는 Sonnet의 한도이기도 하다
  assert.equal((await look({ [astra]: { ...codex, until: 3 }, [opus]: claude })).until, 2); assert.equal((await look({ [astra]: codex }, [astra])).until, 1);
});

test("로그인 값은 어느 토막이든 자리 밖으로 나가지 않는다", async () => {
  const b = (n, k) => Array.from({ length: n }, (_, i) => "abcDEF0123456789-_xyzQRS"[(i * k + n) % 24]).join("");
  const tokens = { id_token: `eyJ${b(40, 7)}.eyJ${b(300, 5)}.${b(80, 11)}`, access_token: `eyJ${b(40, 13)}.${b(200, 17)}.${b(80, 19)}`, refresh_token: `rt_${b(43, 5)}.${b(43, 7)}`, account_id: "12345678-90ab-cdef-1234-567890abcdef" };
  const phone = ["010", "1234", "5678"].join("-"), home = fs.mkdtempSync(path.join(os.tmpdir(), "home-")), bin = path.join(home, "codex"), was = process.env.HOME;
  fs.mkdirSync(path.join(home, ".codex")); fs.writeFileSync(path.join(home, ".codex/auth.json"), JSON.stringify({ tokens, last_refresh: "2026-12-26T00:00:00Z" }));
  fs.writeFileSync(bin, `#!/bin/sh\necho '${tokens.refresh_token} ${phone}' >&2\nexit 1\n`, { mode: 0o755 });
  const said = [], log = console.log; console.log = (x) => said.push(x);
  try {   // 로그인 자리는 불러올 때 정해지므로 따로 부른다
    process.env.HOME = home;
    const one = await import(`../codex.mjs?${home}`);
    await one.codex("review", "검수해", { model: "m", minutes: 1, cwd: home, bin });
    const leak = Object.values(tokens).flatMap((t) => [t, t.slice(0, 40), t.slice(9, 30), `앞 글자 ${t}뒤`]);
    const text = one.mask(JSON.stringify({ findings: leak, where: "scripts/a-long-file-name.mjs:12" }));
    for (const t of Object.values(tokens)) for (let i = 0; i + 20 <= t.length; i++) assert.ok(!text.includes(t.slice(i, i + 20)) && !said.join("").includes(t.slice(i, i + 20)));
    assert.match(text, /a-long-file-name/); assert.ok(!said.join("").includes(phone));
  } finally { console.log = log; process.env.HOME = was; }
  assert.equal(mask("eyJ 그대로", []), "eyJ 그대로");
});

test("휴대폰 로그인: 주소와 코드를 한 번만 알리고, 승인됐을 때만 됐다고 한다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-")), bin = path.join(dir, "codex");
  const run = async (end) => { fs.writeFileSync(bin, `#!/bin/sh\nprintf 'open \\033[94mhttps://example.test/device\\033[0m\\n'; sleep 0.2; printf 'code \\033[94mAB12-CD34E\\033[0m\\n'; sleep 0.1; echo wait; exit ${end}\n`, { mode: 0o755 }); const said = []; return [await approve((u, c) => said.push([u, c]), { bin }), said]; };
  assert.deepEqual(await run(0), [true, [["https://example.test/device", "AB12-CD34E"]]]);
  assert.deepEqual(await run(1), [false, [["https://example.test/device", "AB12-CD34E"]]]);
  assert.equal(await approve(() => {}, { bin: path.join(dir, "none") }), false);
});
