import "./test-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { codexOpen, memoFix, memoRepos, quotaUntil, syncMemos } from "./codex-memo.mjs";
const { CODEX_FREE_DESC } = C;

const NOW = Date.parse("2026-12-20T00:00:00Z"), OLD = "2026-12-25T01:11:57.000Z", NEW = "2026-12-26T22:17:40.000Z";
const win = (pct, resetsAt = NEW) => ({ pct, windowMins: 10080, resetsAt });
const quota = (o = {}) => ({ ok: true, allowed: true, fiveHour: win(3, "2026-12-20T03:00:00.000Z"), weekly: win(10), byLimit: [], ...o });
const label = (description) => ({ name: C.CODEX_LIMIT_LABEL, description });

// 재발 방지: 12-20·12-22 Codex가 되는데 퀀트 메모(12-25까지)만 남아 검수 59번을 Claude가 대신 함.
test("2.206.0 [순서] memoFix: 한도가 일찍 풀렸으면 메모를 비우고, 시각이 바뀌었으면 앞당기든 미루든 맞춘다", () => {
  assert.equal(memoFix(label(C.codexLimitDesc(OLD)), null, NOW), CODEX_FREE_DESC);
  assert.equal(C.codexLimitMemo(label(CODEX_FREE_DESC), NOW), null, "비운 메모는 한도로 읽히지 않음");
  assert.equal(C.codexUsable({ sw: { codex: true }, memoLabel: label(CODEX_FREE_DESC), nowMs: NOW }).ok, true);
  assert.equal(memoFix(label(C.codexLimitDesc(OLD)), NEW, NOW), C.codexLimitDesc(NEW), "미룸");
  assert.equal(memoFix(label(C.codexLimitDesc(NEW)), OLD, NOW), C.codexLimitDesc(OLD), "앞당김");
  assert.ok(CODEX_FREE_DESC.length <= 100, "GitHub 라벨 설명은 100자까지");
});

test("2.206.0 [경계·없음] memoFix: 라벨이 없거나 지난 메모면 잰 대로 새로 적고, 1분 안 차이와 로그인 없음 메모는 그대로", () => {
  assert.equal(memoFix(label(CODEX_FREE_DESC), null, NOW), null);
  for (const l of [null, undefined, label(""), label(null), label(C.codexLimitDesc("2026-12-01T00:00:00.000Z")), label(C.codexLimitDesc("2026-12-01T00:00:00.000Z", "login")), label(CODEX_FREE_DESC)]) {
    if (l?.description !== CODEX_FREE_DESC) assert.equal(memoFix(l, null, NOW), CODEX_FREE_DESC, "지난 메모·없는 메모도 '한도 없음'으로 적어 도는 계획이 옛 시각을 버리게");
    assert.equal(memoFix(l, NEW, NOW), C.codexLimitDesc(NEW));
  }
  assert.equal(memoFix(label(C.codexLimitDesc(NEW)), new Date(Date.parse(NEW) + 59_999).toISOString(), NOW), null);
  assert.ok(memoFix(label(C.codexLimitDesc(NEW)), new Date(Date.parse(NEW) + 60_000).toISOString(), NOW));
  assert.equal(memoFix(label(C.codexLimitDesc(OLD, "login")), null, NOW), null);
  assert.equal(memoFix(label(C.codexLimitDesc(OLD, "login")), NEW, NOW), null);
});

test("2.206.0 [빈 값·잘림·경계] quotaUntil: 못 쟀거나, 사용률이 하나도 없거나, 다 쓴 창의 풀리는 시각을 모르면 메모를 안 건드림", async () => {
  assert.deepEqual(quotaUntil(quota(), NOW), { until: null });
  assert.deepEqual(quotaUntil(quota({ allowed: false, weekly: win(100) }), NOW), { until: NEW });
  assert.deepEqual(quotaUntil(quota({ byLimit: [{ id: "other", primary: null, secondary: win(100) }] }), NOW), { until: null }, "다른 모델만의 한도는 검수를 막지 않음");
  assert.deepEqual(quotaUntil(quota({ byLimit: [{ id: "codex", primary: null, secondary: win(100) }] }), NOW), { until: NEW });
  // [경계] 아주 큰 값·아주 작은 값: 넘치면 다 쓴 것, 작으면 안 쓴 것
  assert.deepEqual(quotaUntil(quota({ weekly: win(1e308) }), NOW), { until: NEW }); assert.deepEqual(quotaUntil(quota({ weekly: win(1e-300) }), NOW), { until: null });
  for (const q of [null, undefined, {}, { ok: false, error: "login" }, quota({ ok: undefined }), quota({ fiveHour: null, weekly: null }), quota({ weekly: win(100, null) }), quota({ fiveHour: { pct: "x" }, weekly: { pct: NaN } }),
    quota({ allowed: false, fiveHour: win(3, null), weekly: win(90, null) }), quota({ allowed: false, fiveHour: null, weekly: win(100, "2026-12-19T23:59:00.000Z") })]) {
    assert.equal(quotaUntil(q, NOW), null, JSON.stringify(q));
    assert.deepEqual(await syncMemos({ gh: { get: () => assert.fail("읽지 않아야 함") }, repos: ["o/a"], quota: q, nowMs: NOW, log: () => {} }), []);
  }
});

test("2.206.0 [실패·되풀이] syncMemos: 저장소마다 고치거나 새로 만들고, 하나가 실패해도 나머지는 계속, 두 번째는 할 일 없음", async () => {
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

// 이미 도는 계획은 자기 상태에 옛 시각을 적어 두어, 메모를 비워도 그 계획은 계속 Claude로 갔다(올리기 전 검수 지적).
test("2.206.0 [순서·없음] limitByMemo: 도는 계획의 한도 시각보다 나중에 잰 메모를 믿고, 메모가 없거나 로그인 문제면 그대로", () => {
  const st = { codexLimitedUntil: OLD, step: 2 }, sw = { codex: true }, free = { until: null, why: null, free: true };
  assert.equal(C.codexUsable({ sw, st, nowMs: NOW }).ok, false);
  assert.equal(C.codexUsable({ sw, st: C.limitByMemo(st, free, NOW), nowMs: NOW }).ok, true, "풀렸으면 바로 Codex로");
  assert.equal(C.limitByMemo(st, { until: NEW, why: "limit" }, NOW).codexLimitedUntil, NEW);
  assert.equal(C.limitByMemo({ codexLimitedUntil: NEW }, { until: OLD, why: "limit" }, NOW).codexLimitedUntil, OLD);
  for (const m of [null, undefined, {}, { until: null, why: null, free: false }, { until: NEW, why: "login" }]) assert.equal(C.limitByMemo(st, m, NOW), st);
  const login = { codexLimitedUntil: OLD, codexLimitWhy: "login" }; assert.equal(C.limitByMemo(login, free, NOW), login);
  for (const s of [null, undefined, {}, { codexLimitedUntil: "2026-12-01T00:00:00Z" }]) assert.equal(C.limitByMemo(s, free, NOW), s);
  assert.equal(C.codexMemoFree(label(CODEX_FREE_DESC), NOW), true); for (const l of [null, label(null), label("다른 글"), label(C.codexLimitDesc(OLD)), label(C.codexLimitDesc("2026-12-01T00:00:00Z", "login"))]) assert.equal(C.codexMemoFree(l, NOW), false);
  // 5시간 한도만 찬 것으로 재서 메모를 앞당긴 뒤 그 시각이 지남: 계획의 옛 시각으로 되돌아가지 않음
  const at = Date.parse("2026-12-20T05:01:00Z"), gone = label(C.codexLimitDesc("2026-12-20T05:00:00.000Z"));
  assert.equal(C.codexMemoFree(gone, at), true); assert.equal(C.codexMemoFree(gone, Date.parse("2026-12-20T05:00:00Z") - 1), false);
  assert.equal(C.codexUsable({ sw, st: C.limitByMemo(st, { until: null, free: C.codexMemoFree(gone, at) }, at), nowMs: at }).ok, true);
  const src = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.equal(src.match(/C\.limitByMemo\(/g).length, 2, "구현 맡기기(implNow)·미리 검수 준비"); assert.match(src, /C\.reviewSeat\(\{[^}]*memo/, "검수 자리(core.reviewSeat 안에서 limitByMemo, 2.214.0)"); assert.equal(/codexUsable\(\{(?:[^}]*,)? ?st,/.test(src), false, "run 상태를 그대로 넘기는 곳이 없음");
});

// 예약이 정각을 넘겨 시작되면 '3으로 나눠지는 시각'이 아니라며 한도를 안 읽었다(11-28~12-23 예약 60번 중 18번만 읽음).
test("2.206.0 [순서] usage.yml: 예약이 늦게 시작돼도 한도를 읽음 — 시각으로 건너뛰는 조건이 없음", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/usage.yml", import.meta.url), "utf8");
  assert.match(y, /cron: "17 \*\/3 \* \* \*"/, "차례는 예약 시각이 이미 3시간마다로 정함");
  assert.doesNotMatch(y, /date -u \+%H|% 3/);
});

test("2.206.0 [경로] usage.yml: 한도를 읽은 실행만, 등록부를 받은 뒤 메모를 맞춤", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/usage.yml", import.meta.url), "utf8");
  assert.match(y, /sparse-checkout: \|\n\s+scripts\/orch\n\s+docs\n/);
  const step = y.slice(y.indexOf("- name: Codex limit memo"));
  assert.match(step, /if: steps\.codexread\.outcome == 'success'/);
  assert.match(step, /continue-on-error: true/); assert.match(step, /timeout-minutes: 2/);
  assert.ok(y.indexOf("- name: Codex limit memo") < y.indexOf("- name: Publish snapshot"), "사용량 표시가 메모를 읽으므로 먼저 맞춤. 2분 제한이라 느려도 표시는 나감");
  assert.match(step, /node scripts\/orch\/codex-memo\.mjs "\$RUNNER_TEMP\/codex-limits\.json"/);
  assert.match(step, /BOT_PAT: \$\{\{ secrets\.BOT_PAT \}\}/);
});

test("2.206.0 [겹침] 다른 모델만의 한도가 찼을 때 메모와 상황판 표시가 같게 본다", async () => {
  const { codexStatus } = await import("./usage.mjs");
  const full = { pct: 100, resetsAt: OLD }, quota = (id) => ({ ok: true, allowed: true, fiveHour: { pct: 3, resetsAt: OLD }, weekly: { pct: 10, resetsAt: OLD }, byLimit: [{ id, primary: full }] });
  assert.deepEqual(quotaUntil(quota("other_model"), NOW), { until: null }); assert.equal(codexStatus({ quota: quota("other_model"), nowMs: NOW }).limited, false);
  assert.ok(quotaUntil(quota("codex"), NOW).until); assert.equal(codexStatus({ quota: quota("codex"), nowMs: NOW }).limited, true);
  assert.equal(codexStatus({ quota: null, nowMs: NOW }).limited, false);
});

test("2.219.0 [빈 값·겹침] memoRepos: 허브·프로젝트에 시험장도 넣고, 겹치거나 빈 것은 뺌", () => {
  assert.deepEqual(memoRepos({ hub: "o/h", projects: [{ repo: "o/h" }, { repo: "o/a" }, {}], engine: { canaryRepo: "o/s" } }), ["o/h", "o/a", "o/s"]);
  assert.deepEqual(memoRepos({ projects: [{ repo: "o/a" }] }), ["o/a"]); assert.deepEqual(memoRepos(null), []);
});

test("2.213.0 [경로·실패] codexOpen: 스위치가 꺼졌거나 한도 메모가 남아 있으면 부르지 않고, 메모가 없거나 못 읽으면 부른다", async () => {
  const now = Date.parse("2026-12-23T12:00:00Z"), read = [];
  const gh = (label) => ({ get: async (p) => { read.push(p); if (label instanceof Error) throw label; return label; } });
  const memo = (iso) => label(`Codex 한도 ${iso}`);
  const open = (g, sw = { codex: true }, env = { ORCH_HAS_CODEX_KEY: "yes" }) => codexOpen(g, sw, env, now);
  assert.equal(await open(gh(null), { codex: false }), false); assert.equal(read.length, 0, "꺼졌으면 읽지도 않음");
  for (const env of [{ ORCH_HAS_CODEX_KEY: "no" }, {}]) assert.equal(await open(gh(null), { codex: true }, env), false, "로그인 열쇠가 없는 저장소");
  assert.equal(await open(gh(null)), true);
  assert.equal(await open(gh(new Error("502"))), true);
  assert.equal(await open(gh(memo("2026-12-26T22:17:00.000Z"))), false);
  assert.equal(await open(gh(memo("2026-12-23T11:00:00.000Z"))), true, "지난 메모");
});

/** 한도까지 본 스크립트가 낸 답. codex exec이 든 단계는 그 단계나 잡의 한 줄짜리 if가 `A && B && …`이고 그 조각 하나가 이 글과 똑같아야 한다. */
const CODEX_OK = ["steps.prep.outputs.codex == 'true'", "steps.prep.outputs.reviewer == 'codex'", "steps.prep.outputs.impl == 'codex'", "steps.prep.outputs.diagnose == 'true'", "steps.prereview.outputs.codex == 'true'", "steps.prereview2.outputs.run == 'true'", "needs.prepare.outputs.codex == 'true'",
  "inputs.reviewer == 'codex'"];   // claude-review는 부르는 쪽(main·plan-review)이 codexUsable로 정해 넘긴다
/** 한도를 안 보고 Codex를 부르는 단계("파일:단계 이름"). */
function blindCodexSteps(file, text) {
  // 맨 바깥 &&로만 나눈다. 괄호로 묶은 것·부정은 똑같지 않아서, 맨 바깥 '또는'이 있으면 통째로 불합격
  const parts = (cond) => { let depth = 0; const out = [""]; for (const t of cond.split(/(\(|\)|&&|\|\|)/)) { depth += (t === "(") - (t === ")"); if (!depth && t === "||") return []; if (!depth && t === "&&") out.push(""); else out[out.length - 1] += t; } return out.map((x) => x.trim()); };
  const bad = [], ok = (block) => parts(/^\s*(?:- )?if: (.*?)(?:\s+#.*)?$/m.exec(block)?.[1] ?? "").some((x) => CODEX_OK.includes(x));
  for (const job of text.split(/\n(?=  [\w-]+:\n)/)) {
    const [head, ...steps] = job.split(/\n(?=      - )/);
    if (ok(head)) continue;
    for (const s of steps) if (/^\s*(?!#).*\bcodex exec\b/m.test(s) && !ok(s)) bad.push(`${file}:${/name: (.*)/.exec(s)?.[1]}`);
  }
  return bad;
}
test("2.213.0 [경로] 어느 워크플로도 Codex를 스위치 값만 보고 부르지 않는다 — 한도까지 본 스크립트의 답이 조건에 있어야 함", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url), bad = []; let runs = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".yml"))) { const text = fs.readFileSync(new URL(f, dir), "utf8"); runs += text.split("codex exec").length - 1; bad.push(...blindCodexSteps(f, text)); }
  assert.ok(runs >= 8, `codex exec ${runs}`); assert.deepEqual(bad, []);
  // 검사 자체: 스위치만 보거나, 조건이 없거나, '또는'으로 빠져나가는 단계는 잡는다
  const wf = (cond) => `jobs:\n  a:\n    runs-on: x\n    steps:\n      - name: S\n${cond ? `        if: ${cond}\n` : ""}        run: |\n          codex exec -s read-only x\n`;
  for (const cond of ["", "steps.prep.outputs.skip == 'false'", "(env.ORCH_GATE_CODEX_DEV || vars.ORCH_CODEX_DEV) != 'off'", "steps.who.outputs.codex == 'true'", "steps.prep.outputs.codex == 'true' || always()",
    "steps.prep.outputs.skip == 'false' && (steps.prep.outputs.codex == 'true' || vars.ORCH_CODEX != 'off')", "(vars.ORCH_CODEX != 'off' || steps.prep.outputs.codex == 'true') && steps.prep.outputs.skip == 'false'", "(steps.prep.outputs.codex == 'true' || vars.X == 'y')", "!(steps.prep.outputs.codex == 'true')", ">-"]) assert.equal(blindCodexSteps("t.yml", wf(cond)).length, 1, cond);
  assert.deepEqual(blindCodexSteps("t.yml", wf("steps.prep.outputs.codex == 'true' && (env.A || vars.A) != 'off'")), []);
  for (const [f, cmd] of [["engine-plan-next.yml", "plan-next.mjs"], ["engine-plan-revise.yml", "plan-revise.mjs"], ["engine-pm-unblock.yml", "pm-unblock.mjs"]]) {
    const yml = fs.readFileSync(new URL(f, dir), "utf8"), code = fs.readFileSync(new URL(cmd, import.meta.url), "utf8");
    // 그 답을 내는 단계마다 로그인 열쇠가 있는지(yes/no)를 넘긴다
    for (const step of yml.split(/\n      - /).filter((x) => new RegExp(`${cmd}" (prepare${cmd === "plan-next.mjs" ? "|publish" : ""})`).test(x) && x.includes("ORCH_CODEX: "))) assert.match(step, /ORCH_HAS_CODEX_KEY: /, f);
    assert.match(yml, /ORCH_HAS_CODEX_KEY: /); assert.match(code, /setOutput\("codex", String\(/); assert.match(code, /codexOpen\(gh, /);
  }
});
