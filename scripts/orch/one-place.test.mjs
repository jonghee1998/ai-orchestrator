// 2.160.0: '이미 시작된 계획' 라벨 목록 한 곳 — JS 판정(감사·지적 반영·G7)과 워크플로 gate 목록이 같은지 지킨다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import * as R from "./reconcile.mjs";
import { decide } from "./plan-review.mjs";
import { decideRevise } from "./plan-revise.mjs";

const BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const PLAN = "[plan] x";
const body = "```json\n" + JSON.stringify({ goal: "g", steps: [{ title: "a", detail: "b" }] }) + "\n```";
const issue = (labels) => ({ number: 7, title: PLAN, state: "open", user: { login: "o" }, body, labels });

test("2.160.0 [겹침] 워크플로 gate의 '시작된 계획' 목록 = PLAN_STOP_LABELS (orch:wait 포함)", () => {
  const yml = fs.readFileSync(new URL("../../.github/workflows/engine-plan-review.yml", import.meta.url), "utf8");
  const gate = yml.slice(yml.indexOf("gate:"), yml.indexOf("runs-on:", yml.indexOf("gate:")));
  const listed = [...gate.matchAll(/!contains\(github\.event\.issue\.labels\.\*\.name, '([^']+)'\)/g)].map((m) => m[1]);
  assert.deepEqual([...listed].sort(), [...C.PLAN_STOP_LABELS].sort());
  assert.ok(listed.includes(C.LABELS.wait));
});

test("2.160.0 [경로] core·reconcile가 같은 목록·같은 함수를 내보냄(사본 없음)", () => {
  assert.equal(C.PLAN_STOP_LABELS, R.PLAN_STOP_LABELS);
  assert.equal(C.labelNames, R.labelNames);
  assert.deepEqual([...C.PLAN_STOP_LABELS].sort(), [C.LABELS.go, C.LABELS.starting, C.LABELS.wait, C.LABELS.run, C.LABELS.done, C.LABELS.blocked, C.LABELS.cancel].sort());
  for (const f of ["plan-review.mjs", "plan-revise.mjs", "idea-review.mjs"]) {
    const src = fs.readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.ok(!/STOP_LABELS\s*=\s*\[/.test(src), `${f}: 라벨 목록 사본`);
    assert.ok(!/ACTIONS_BOT_ID\s*=/.test(src), `${f}: Actions 봇 id 사본`);
  }
  assert.ok(!/ACTIONS_BOT_ID\s*=/.test(fs.readFileSync(new URL("./core.mjs", import.meta.url), "utf8")));
});

test("2.160.0 [빈 값] labelNames: 문자열·객체 섞임, 이름 없는 라벨·라벨 없음", () => {
  assert.deepEqual(C.labelNames({ labels: ["a", { name: "b" }, {}, { name: "" }, null] }), ["a", "b"]);
  assert.deepEqual(C.labelNames({}), []);
  assert.deepEqual(C.labelNames(null), []);
  assert.equal(C.planStopLabel({ labels: [] }), null);
  assert.equal(C.planStopLabel({ labels: [{ name: "orch:wait" }] }), "orch:wait");
  assert.equal(C.hasLabel({ labels: ["orch:go"] }, "orch:go"), true);
  assert.equal(C.hasLabel({ labels: [{}] }, undefined), false);
});

test("2.160.0 [없음] orch:wait만 붙은 계획: 감사·지적 반영 둘 다 건너뜀 (전에는 사본에 wait가 없었음)", () => {
  const d = decide({ issue: issue([{ name: "orch:wait" }]), comments: [], env: {}, hasCodexKey: true });
  assert.equal(d.skip, true);
  assert.match(d.reason, /orch:wait/);
  const r = decideRevise({ issue: issue([{ name: "orch:wait" }]), comments: [], owner: "o", auto: true });
  assert.equal(r.skip, true);
  assert.match(r.reason, /orch:wait/);
});

test("2.160.0 [실패] Actions 봇 흉내(봇 이름, 다른 id·사람 종류)는 감사·아이디어·동기화 기록으로 안 셈", async () => {
  const { previousReviews } = await import("./plan-review.mjs");
  const { latestReview } = await import("./idea-review.mjs");
  const fakes = [{ login: "github-actions[bot]", id: 1, type: "Bot" }, { login: "github-actions[bot]", id: 41898282, type: "User" }];
  const mark = '<!-- orch-plan-review:v1 {"round":1,"hash":"h","verdict":"OK","findings":[]} -->';
  for (const fake of fakes) assert.equal(previousReviews([{ user: fake, body: mark }]).length, 0);
  assert.equal(previousReviews([{ user: BOT, body: mark }]).length, 1);
  const idea = '<!-- orch-idea:v1 {"verdict":"OK"} -->';
  for (const fake of fakes) assert.equal(latestReview([{ user: fake, body: idea }]), null);
  assert.ok(latestReview([{ user: BOT, body: idea }]));
  const sync = C.finalSyncMarker({ head: "h", ok: true, files: [] });
  for (const fake of fakes) assert.equal(C.finalSyncResult([{ user: fake, body: sync }], "h"), null);
  assert.equal(C.finalSyncResult([{ user: BOT, body: sync }], "h").ok, true);
});

test("2.160.0 [경계] Codex 리뷰 스레드 작성자: 로그인 전체가 같아야 (앞부분만 같은 이름은 아님)", () => {
  assert.equal(C.isCodexThreadAuthor({ login: "chatgpt-codex-connector" }), true);
  assert.equal(C.isCodexThreadAuthor({ login: "chatgpt-codex-connector-evil" }), false);
  assert.equal(C.isCodexThreadAuthor({ login: "chatgpt-codex-connector[bot]x" }), false);
  assert.equal(C.isCodexThreadAuthor(null), false);
  assert.equal(C.isCodexThreadAuthor({}), false);
});

test("2.160.0 [되풀이] planBlockRe: g 플래그를 여러 번 써도 lastIndex가 새지 않음, 사본 없음", async () => {
  const body = "a\n```json\n{\"x\":1}\n```\nb\n```json\n{\"y\":2}\n```";
  assert.equal([...body.matchAll(C.planBlockRe("g"))].length, 2);
  assert.equal([...body.matchAll(C.planBlockRe("g"))].length, 2);
  assert.equal(C.planBlockRe().exec(body)[1].trim(), '{"x":1}');
  const { replacePlan } = await import("./plan-revise.mjs");
  assert.equal(replacePlan("no block", { a: 1 }), null);
  assert.match(replacePlan(body, { z: 3 }), /"z": 3[\s\S]*"y":2/);
  for (const f of ["plan-next.mjs", "plan-revise.mjs"]) {
    const src = fs.readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.ok(!src.includes("/```json"), `${f}: 계획 블록 정규식 사본`);
  }
});

test("2.160.0 [잘림] readImpactMap: 없는 파일·깨진 JSON·null·배열이면 {} (한 곳)", async () => {
  const os = await import("node:os");
  const path = await import("node:path");
  const TG = await import("./tool-guide.mjs");
  const PR = await import("./plan-review.mjs");
  assert.equal(PR.readImpactMap, TG.readImpactMap);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "impact-"));
  assert.deepEqual(TG.readImpactMap(dir), {});
  fs.mkdirSync(path.join(dir, "docs"));
  for (const bad of ["null", "[1,2]", "{\"a\":", "7"]) {
    fs.writeFileSync(path.join(dir, "docs/impact-map.json"), bad);
    assert.deepEqual(TG.readImpactMap(dir), {}, bad);
  }
  fs.writeFileSync(path.join(dir, "docs/impact-map.json"), '{"uiPaths":["app/**"]}');
  assert.deepEqual(TG.readImpactMap(dir), { uiPaths: ["app/**"] });
});

test("2.160.0 [순서] 사용량 읽기: 줄마다 JSON·JSON 배열 둘 다 마지막 rate_limit_event", async () => {
  const { claudeFromStream } = await import("./usage.mjs");
  const ev = (u) => ({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { seven_day: { utilization: u, resetsAt: 1766000000, status: "allowed" } } } });
  const lines = [JSON.stringify(ev(0.1)), "{broken", JSON.stringify(ev(0.42))].join("\n");
  assert.equal(claudeFromStream(lines).sevenDay.pct, 42);
  assert.equal(claudeFromStream(JSON.stringify([ev(0.2), { type: "x" }, ev(0.55)])).sevenDay.pct, 55);
  assert.equal(claudeFromStream(""), null);
});

// 2.242.0: 같은 값을 이름만 달리해 여러 파일에 적은 것이 서른 가지쯤 있었다(실패 판정 목록·PM 라벨·한도 상한·표식 …). 한쪽만 고치면 판단이 갈린다.
/**
 * 두 파일 이상에 같은 글자로 적힌 이름 붙인 글자·정규식(어느 자리에 있든)·글자 목록. src = { 파일: 내용 }
 * 안 보는 것(한계): 숫자·계산식, 짧은 것(정규식·목록 16자 미만), 이름을 붙이지 않은 글자(라벨 이름 등), 순서만 다른 목록, 여러 줄에 걸친 값.
 */
function sameValues(src) {
  const seen = new Map(), put = (k, f) => seen.set(k, (seen.get(k) ?? new Set()).add(f));
  for (const [f, text] of Object.entries(src)) for (const raw of text.replace(/'([^'"\\\n]*)'/g, '"$1"').split("\n")) {
    if (/^\s*(\/\/|\/?\*)/.test(raw)) continue;
    const line = raw.replace(/\s\/\/ .*$/, "");
    for (const m of line.matchAll(/(?:\b(?:const|let)|,) ([A-Za-z][\w$]*) = ("[^"]{5,}")/g)) if (/^[A-Z][A-Z0-9_]+$/.test(m[1]) || /[^\w ]/.test(m[2].slice(1, -1))) put(m[2], f);   // 소문자 이름에 넣은 낱말("claude" 등)은 값이 아니라 고른 결과
    for (const m of line.matchAll(/(?<=(?:^|[=(,:!&|?[{;>)])\s*|\b(?:return|typeof) )\/(?![/*])(?:[^/\\\n[]|\\.|\[(?:[^\]\\]|\\.)*\])+\/[a-z]*/g)) if (m[0].length >= 16) put(m[0], f);
    for (const m of line.matchAll(/\[\s*((?:"[^"]*"|0x[0-9a-f]{2})(?:,\s*(?:"[^"]*"|0x[0-9a-f]{2}))+),?\s*\]/g)) if (m[1].length >= 16) put(`[${m[1].replace(/,\s*/g, ", ")}]`, f);
  }
  return [...seen].filter(([, fs]) => fs.size > 1).map(([k, fs]) => `${[...fs].join(" · ")}: ${k}`);
}
test("2.242.0 [겹침] 같은 값(글자·정규식·목록)을 두 파일에 적지 않음 — 한 곳에서 내보내 함께 씀", () => {
  const root = new URL("../../", import.meta.url), src = {};
  for (const d of ["scripts/", "scripts/orch/"]) for (const f of fs.readdirSync(new URL(d, root))) if (f.endsWith(".mjs") && !f.endsWith(".test.mjs")) src[d + f] = fs.readFileSync(new URL(d + f, root), "utf8");
  // 글자는 같지만 함께 바뀔 까닭이 없는 것: 명령을 부르는 방식(입출력·git 인자), AI 답 양식의 칸 모양(양식마다 따로)
  const OK = ['["ignore", "pipe", "ignore"]', '["ignore", "pipe", "pipe"]', '["rev-parse", "HEAD"]', '["integer", "null"]', '["verdict", "summary", "findings"]'];
  assert.deepEqual(sameValues(src).filter((l) => !OK.some((o) => l.endsWith(`: ${o}`))), []);
  // 모아 둔 값의 사본을 어떤 모양으로 다시 적어도 잡음
  const Q = String.raw`/'[^']*'|"(?:\\.|[^"\\])*"/g`, H = String.raw`/<<-?\s*['"]?\w+['"]?[\s\S]*$/`, E = String.raw`/[.*+?^${"$"}{}()|[\]\\]/g`, HEX = "/^[0-9a-f]{40}$/", FAIL = '["failure", "startup_failure", "timed_out"]';
  for (const v of [Q, H, E, HEX]) for (const copy of [`const Q_RE = ${v};`, `const q = 1, qRe = ${v};`, `x.replace(${v}, "S")`, `if (${v}.test(x)) y();`, `return ${v}.exec(x);`, `a && !${v}.test(x)`, `const f = (x) => ${v}.test(x);`, `  ${v}.test(x) && y();`, `  ${v},`, `if (x) ${v}.test(y);`, `typeof ${v}`]) assert.equal(sameValues({ ...src, "새.mjs": copy }).filter((l) => l.includes("새.mjs")).length, 1, copy);
  for (const copy of [`const F = ${FAIL};`, `new Set(${FAIL})`, `${FAIL}.includes(x)`, `f(${FAIL.replaceAll(", ", ",")})`, FAIL.replaceAll('"', "'"), FAIL.replace("[", "[ ").replace("]", " ]"), FAIL.replace("]", ",]"), "const hub = 'jonghee1998/ai-orchestrator';", 'const api = "https://api.github.com";', 'const a = 1, hub = "jonghee1998/ai-orchestrator";', "Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])"]) assert.equal(sameValues({ ...src, "새.mjs": copy }).filter((l) => l.includes("새.mjs")).length, 1, copy);
  for (const none of [{}, { a: "" }, { a: 'const A_B = "orch:pm";\nconst C_D = "orch:pm";' }, { a: "const N_A = 60_000;", b: "const N_B = 60_000;" }, { a: '// const A_B = "orch:pm";', b: 'const A_B = "orch:pm";' }, { a: "const p = a / b.length / total;", b: "const p = a / b.length / total;" }]) assert.deepEqual(sameValues(none), []);
});
test("2.242.0 [경계·되풀이] 한도가 풀리는 시각: 상태(core)·기록(limit)·지킴이(keeper)가 같은 상한 8일 — 이미 지난 시각·딱 그 시각·아주 먼 값은 안 믿고, 뒤에 '허용'이 오면 앞 한도는 지움", async () => {
  const { limitUntil, LIMIT_MAX_MS } = await import("./limit.mjs"), { limitWakes, LIMIT_MARGIN_SEC } = await import("../keeper.mjs"), now = Date.parse("2026-12-24T00:00:00Z"), M = LIMIT_MARGIN_SEC * 1000;
  const ev = (ms, status = "rejected") => JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status, resetsAt: ms / 1000 } }), iso = (ms) => new Date(ms).toISOString();
  for (const [at, ok] of [[-1000, false], [0, false], [1000, true], [LIMIT_MAX_MS, true], [LIMIT_MAX_MS + 1000, false], [8e15 - now, false]]) {
    assert.equal(limitUntil(ev(now + at), now), ok ? iso(now + at) : null, `기록 ${at}`); assert.equal(C.validLimitUntil(iso(now + at), now), ok ? iso(now + at) : null, `상태 ${at}`);
    assert.equal(limitWakes({ a: iso(now + at - M) }, null, now).nextAt, ok ? now + at : null, `지킴이 ${at}`);
  }
  assert.equal(limitUntil(ev(1e300), now), null); assert.equal(limitUntil(`${ev(now + 1000)}\n${ev(0, "allowed")}`, now), null, "뒤에 온 허용"); assert.equal(limitUntil("", now), null);
});
