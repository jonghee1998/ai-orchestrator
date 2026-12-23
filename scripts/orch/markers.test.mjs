// 2.159.0: 표식(`<!-- orch-…:v1 {json} -->`) 쓰기·읽기 한 곳(markers.mjs)과 한국 날짜·시각 한 곳(iso-time.mjs)의 경우 표.
// (1) 막기 왕복 (2) 각 쓰는 곳의 옛 형식 기록이 그대로 읽힘 (3) 새 기록이 옛 엔진·상황판의 읽기 정규식으로도 읽힘
// (4) 한국 날짜·시각이 옛 계산과 글자 하나까지 같음 (5) 부르는 곳이 예전과 같은 글을 만듦.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeMarker, markerJson, markerTag, readMarkers, readMarker, commentMarkers, lastMarker, stripMarkers, replaceMarker, planState } from "./markers.mjs";
import { kst, kstDay, kstDate, kstHour, kstWall, KST_OFFSET, KST_DAY_START_HOUR } from "./iso-time.mjs";
import * as C from "./core.mjs";
import { cancelledState } from "./reconcile.mjs";
import { latestReview, reviewComment as ideaComment } from "./idea-review.mjs";
import { previousReviews, reviewComment as planReviewComment } from "./plan-review.mjs";
import { readNextState } from "./plan-next.mjs";
import { readAlertData, alertBody } from "./repeat-guard.mjs";
import { readUsage, usageBody } from "./usage.mjs";
import { readCanary, canaryMarker } from "../canary.mjs";
import * as health from "../health.mjs";
import { readState as retroState, parseClaudeFromBody, parseCodexFromBody } from "../retro.mjs";
import { readPlanState, prevTokenTotals, shouldPublish, SPEED_MARK } from "../speed.mjs";
import { kstDate as ledgerDate } from "../pm-ledger.mjs";
import { isMorningTick } from "../keeper.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const FAKE = { login: "github-actions[bot]", id: 1, type: "User" };
const SHA = "a".repeat(40);
// 어려운 글: HTML 주석을 일찍 끝내거나 새로 여는 글, 겹친 따옴표, 역슬래시, 줄바꿈, 유니코드(한글·이모지·U+2028/2029·짝 없는 대리쌍), $ 치환 글.
const NASTY = "끝 --> 다시 <!-- orch-state:v1 {\"v\":1} --> --!> <b>\"'`\\ \n\r\t 한글 😀 \u2028\u2029 \ud800 $& $1 $$ } -->";

// ---------------------------------------------------------------- 옛 쓰기(2.158.0까지) — 이미 GitHub에 남아 있는 기록 모양
const old = {
  ltgt: (tag, o) => `<!-- ${tag} ${JSON.stringify(o).replace(/</g, "\\u003c").replace(/>/g, "\\u003e")} -->`,        // state·claude-review·final-sync·canary·health·retro·idea
  arrowOnly: (tag, o) => `<!-- ${tag} ${JSON.stringify(o).replace(/-->/g, "--\\u003e")} -->`,                            // plan-review
  ltgtDash: (tag, o) => `<!-- ${tag} ${JSON.stringify(o).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/--/g, "-\\u002d")} -->`, // retro-save
  raw: (tag, o) => `<!-- ${tag} ${JSON.stringify(o)} -->`,                                                                // orch-next·repeat-alert-data·usage·speed
};
// 옛 읽기 정규식(옛 엔진 사본·상황판 src/lib/orch가 아직 이렇게 읽는다)
const OLD_READ = {
  "orch-state:v1": /<!-- orch-state:v1 (\{[^<>\n]*\}) -->/,
  "orch-canary:v1": /<!-- orch-canary:v1 (\{[^<>\n]*\}) -->/,
  "orch-health:v1": /<!-- orch-health:v1 (\{[^<>\n]*\}) -->/,
  "orch-retro:v1": /<!-- orch-retro:v1 (\{[^<>\n]*\}) -->/,
  "orch-idea:v1": /<!-- orch-idea:v1 (\{[^<>\n]*\}) -->/,
  "orch-final-sync:v1": /<!-- orch-final-sync:v1 (\{[^<>\n]*\}) -->/,
  "orch-claude-review:v1": /<!-- orch-claude-review:v1 ([\s\S]*?) -->/,
  "orch-plan-review:v1": /<!-- orch-plan-review:v1 ([\s\S]*?) -->/,
  "orch-usage:v1": /<!-- orch-usage:v1 ([\s\S]*?) -->/,
  "orch-retro-save:v1": /<!-- orch-retro-save:v1 (\{[^\n]*\}) -->/,
  "orch-next:v1": /<!-- orch-next:v1 (\{[^\n]*?\}) -->/,
  "orch-repeat-alert-data": /<!-- orch-repeat-alert-data (\{[^\n]*?\}) -->/,
};

// ---------------------------------------------------------------- 쓰기·읽기 왕복

test("2.159.0 writeMarker: 어려운 글도 HTML 주석이 일찍 끝나지 않고 원래 값으로 돌아옴", () => {
  const cases = [
    { s: "-->" }, { s: "<!--" }, { s: "--!>" }, { s: "a--b---c" }, { s: "\"따옴표 '안' \\\"겹친\\\" `것`\"" },
    { s: NASTY }, { nested: { arr: [NASTY, 1, -2.5, null, true, { deep: "-->" }] } }, { s: "" }, {},
    { s: "\u2028\u2029" }, { emoji: "👩‍👩‍👧 🇰🇷" }, { lone: "\udfff\ud800" }, { neg: -1, dash: "-", dd: "--" },
  ];
  for (const o of cases) {
    const m = writeMarker("state", o);
    assert.ok(m.startsWith("<!-- orch-state:v1 {") && m.endsWith("} -->"), m);
    const inner = m.slice("<!-- ".length, -" -->".length);
    assert.equal(inner.includes("-->"), false, "주석 안에 --> 없음");
    assert.equal(inner.includes("<!--"), false, "주석 안에 <!-- 없음");
    const json = m.slice("<!-- orch-state:v1 ".length, -" -->".length);
    assert.doesNotMatch(json, /[<>\n\r\u2028\u2029]|--/, "JSON 안에 < > 줄바꿈 U+2028/2029 -- 없음");
    assert.deepEqual(readMarkers(`앞\n${m}\n뒤`, "state"), [JSON.parse(JSON.stringify(o))]);
  }
});

test("2.159.0 writeMarker: 1MB 글·태그 이름·객체 아닌 값", () => {
  const big = { text: `${"가-->나<".repeat(150_000)}`, n: 1 };
  const m = writeMarker("usage", big);
  assert.ok(m.length > 1_000_000);
  const t0 = Date.now();
  assert.deepEqual(readMarker(`머리\n${m}\n꼬리`, "usage"), big);
  assert.ok(Date.now() - t0 < 2000, "1MB도 금방 읽음");
  assert.equal(markerTag("state"), "orch-state:v1");
  assert.equal(markerTag("orch-repeat-alert-data"), "orch-repeat-alert-data");
  for (const bad of [null, undefined, 1, "x", [], [1]]) assert.throws(() => markerJson(bad), TypeError);
});

test("2.159.0 readMarkers: 빈 값·말로만 쓴 표식·깨진 표식·여러 개", () => {
  for (const empty of [null, undefined, "", "   ", 0, false, {}]) assert.deepEqual(readMarkers(empty, "state"), []);
  assert.equal(readMarker(null, "state"), null);
  const mention = "설명: <!-- orch-state:v1 --> 마커를 읽는다\n<!-- orch-state:v1 {not json} -->\n<!-- orch-state:v1 [1,2] -->\n<!-- orch-state:v1 {\"a\":1}-->";
  assert.deepEqual(readMarkers(mention, "state"), [], "말로만·깨짐·배열·공백 없는 끝은 안 읽음");
  // 줄을 넘어 붙지 않음
  assert.deepEqual(readMarkers('<!-- orch-state:v1 {"a":\n1} -->', "state"), []);
  // 한 줄에 둘
  assert.deepEqual(readMarkers(`${writeMarker("state", { a: 1 })} ${writeMarker("state", { a: 2 })}`, "state"), [{ a: 1 }, { a: 2 }]);
  // 다른 이름은 안 섞임
  assert.deepEqual(readMarkers(writeMarker("state-x", { a: 1 }), "state"), []);
  // 옛 '안 막은' 기록에 --> 가 들어 있어도 원래 JSON 전체를 읽음(전에는 기록 전체가 안 읽힘)
  const rawArrow = old.raw("orch-repeat-alert-data", { items: [{ key: "k", reason: "빌드 } --> 실패", runs: [1] }] });
  assert.equal(readMarkers(rawArrow, "orch-repeat-alert-data")[0].items[0].reason, "빌드 } --> 실패");
  // 끝 후보 상한: 꾸민 글도 오래 돌지 않음
  const evil = `<!-- orch-state:v1 {"a":"${"} -->".repeat(100_000)}`;
  const t0 = Date.now();
  assert.deepEqual(readMarkers(evil, "state"), []);
  assert.ok(Date.now() - t0 < 2000);
});

test("2.159.0 readMarker·planState: 마지막이 깨지면 앞의 정상값(speed는 전에 null)", () => {
  const good = writeMarker("state", { v: 1, status: "implementing", issue: 7 });
  const broken = "<!-- orch-state:v1 {\"v\":1,\"status\": -->";
  const body = `${good}\n${broken}`;
  assert.deepEqual(readMarker(body, "state", { last: true }), { v: 1, status: "implementing", issue: 7 });
  assert.equal(planState(body).status, "implementing");
  assert.equal(readPlanState(body).status, "implementing", "speed 읽기도 같은 답");
  assert.equal(C.readState(body).status, "implementing");
  assert.equal(C.readState(body, 7).status, "implementing");
  assert.equal(C.readState(body, 8), null, "다른 Issue 번호면 null");
  assert.equal(planState(writeMarker("state", { status: "done" })), null, "v=1 아님");
  const twice = `${writeMarker("state", { v: 1, status: "a" })}\n${writeMarker("state", { v: 1, status: "cancelled" })}`;
  assert.equal(planState(twice).status, "cancelled", "마지막 유효값");
  assert.equal(cancelledState(twice), true);
  assert.equal(cancelledState(`${twice}\n${broken}`), true);
  assert.equal(cancelledState(null), false);
});

test("2.159.0 commentMarkers·lastMarker: 믿는 작성자만·accept·빈 목록", () => {
  const cs = [
    { user: BOT, created_at: "1", body: writeMarker("idea", { hash: "a" }) },
    { user: FAKE, created_at: "2", body: writeMarker("idea", { hash: "fake" }) },
    { user: BOT, created_at: "3", body: "<!-- orch-idea:v1 {broken -->" },
    null,
    { user: BOT, created_at: "4", body: `${writeMarker("idea", { hash: "skip" })}\n${writeMarker("idea", { hash: "b" })}` },
  ];
  const trust = (u) => u?.id === 41898282 && u?.type === "Bot";
  assert.equal(lastMarker(cs, "idea").data.hash, "skip", "trust 없으면 아무 글이나, 댓글마다 첫 유효값");
  assert.equal(lastMarker(cs, "idea", { trust }).data.hash, "skip");
  assert.equal(lastMarker(cs, "idea", { trust, accept: (d) => d.hash !== "skip" }).data.hash, "b");
  assert.equal(lastMarker(cs.slice(0, 3), "idea", { trust }).comment.created_at, "1", "깨진 마지막 댓글은 건너뜀");
  assert.equal(lastMarker(cs.slice(1, 2), "idea", { trust }), null, "흉내 낸 작성자는 무시");
  assert.deepEqual(commentMarkers(cs, "idea", { trust }).map((x) => x.data.hash), ["a", "skip"]);
  for (const e of [null, undefined, []]) assert.equal(lastMarker(e, "idea"), null);
});

test("2.159.0 stripMarkers·replaceMarker: 유효한 표식만, $ 글도 그대로", () => {
  const body = `본문 <!-- orch-state:v1 --> 설명\n${writeMarker("state", { v: 1 })}\n${writeMarker("retro", { a: 1 })}\n끝`;
  assert.equal(stripMarkers(body, "state"), `본문 <!-- orch-state:v1 --> 설명\n\n${writeMarker("retro", { a: 1 })}\n끝`);
  assert.equal(stripMarkers(null, "state"), "");
  const r = replaceMarker(body, "retro", { a: "$& $1 $$" });
  assert.deepEqual(readMarker(r, "retro"), { a: "$& $1 $$" }, "String.replace의 $ 치환이 일어나지 않음");
  assert.equal(replaceMarker("표식 없음", "retro", { a: 1 }), "표식 없음");
  assert.equal(C.stripManaged(`계획\n\n<!-- orch-board:start -->\n표\n<!-- orch-board:end -->\n${writeMarker("state", { v: 1 })}\n`), "계획");
});

// ---------------------------------------------------------------- 옛 기록이 그대로 읽힘

test("2.159.0 옛 기록: 쓰는 곳마다 2.158.0 형식 그대로 읽힘(어려운 글 포함)", () => {
  const state = { v: 1, issue: 5, status: "blocked", reason: "검수 <실패> & \"따옴표\" 한글 😀", step: 2 };
  assert.deepEqual(C.readState(`계획\n${old.ltgt("orch-state:v1", state)}`, 5), state);
  assert.equal(readPlanState(old.ltgt("orch-state:v1", state)).reason, state.reason);

  const cr = { commit_sha: SHA, verdict: "FAIL", summary: "<b>x</b> -->", findings: [{ body: "<!--" }] };
  assert.equal(C.parseClaudeReview(`### 검수\n${old.ltgt("orch-claude-review:v1", cr)}`).summary, cr.summary);
  assert.equal(C.parseClaudeReview(C.claudeReviewMarker(cr)).summary, cr.summary);

  const fs1 = { head: SHA, result: "ok", note: "<>" };
  assert.deepEqual(C.finalSyncResult([{ user: BOT, body: old.ltgt("orch-final-sync:v1", fs1) }, { user: FAKE, body: C.finalSyncMarker({ head: SHA, result: "fake" }) }], SHA), fs1);

  const can = { failed: [SHA], passed: SHA };
  assert.deepEqual(readCanary(old.ltgt("orch-canary:v1", can)).failed, [SHA]);
  assert.deepEqual(readCanary(canaryMarker(can)).failed, [SHA]);
  assert.deepEqual(readCanary("표식 없음"), { failed: [] });

  const hs = { level: "red", notifiedDay: "2026-12-22", told: ["<x>"] };
  assert.deepEqual(health.readState(old.ltgt("orch-health:v1", hs)), hs);

  const rs = { week: "2026-12-20", claude: "done", codexNote: "한도 --> 대기 <" };
  assert.deepEqual(retroState(old.ltgt("orch-retro:v1", rs)), rs);

  const idea = { hash: "h", recommend: "now", summary: "줄\n바꿈 <b>", claude: null, codex: null, codexPending: false };
  const ideaOld = `<!-- orch-idea:v1 ${JSON.stringify(idea).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/\n/g, "\\n")} -->`;
  assert.equal(latestReview([{ user: BOT, created_at: "t", body: ideaOld }]).summary, idea.summary);
  assert.equal(latestReview([{ user: BOT, created_at: "t", body: ideaComment({ hash: "h", claude: null, codex: null, summary: { recommend: "now", text: NASTY }, runUrl: "u" }) }]).summary, NASTY);

  const pr = { round: 1, hash: "abcd", verdict: "REVISE", reviewer: "claude", findings: [{ severity: "high", body: "a --> b <!-- c" }] };
  assert.deepEqual(previousReviews([{ user: BOT, body: old.arrowOnly("orch-plan-review:v1", pr) }])[0].findings, pr.findings);
  assert.deepEqual(previousReviews([{ user: BOT, body: planReviewComment({ round: 1, hash: "abcd", reviewer: "claude", review: { verdict: "OK", findings: pr.findings }, runUrl: "u" }) }])[0].findings, pr.findings);

  const save = { claude: { text: "a -- b --> c <" }, codex: null };
  assert.deepEqual(parseClaudeFromBody(old.ltgtDash("orch-retro-save:v1", save)), save.claude);
  assert.equal(parseCodexFromBody(old.ltgtDash("orch-retro-save:v1", save)), null);

  const next = { none: true, reason: "열린 PR과 겹침 <#3>", at: "2026-12-22T00:00:00Z" };
  assert.deepEqual(readNextState(`할 일\n\n${old.raw("orch-next:v1", next)}`), next);
  const nextArrow = { none: true, reason: "a } --> b" };
  assert.deepEqual(readNextState(old.raw("orch-next:v1", nextArrow)), nextArrow, "전에는 안 읽히던 --> 든 옛 기록도 읽힘");

  const items = [{ key: "k", reason: "CI 실패 <로그> \"x\"", runs: [1, 2], first: "2026-12-22T00:00:00Z", last: "2026-12-22T01:00:00Z" }];
  assert.deepEqual(readAlertData(`<!-- orch-repeat-alert -->\n${old.raw("orch-repeat-alert-data", { items })}`).items, items);
  assert.deepEqual(readAlertData(null), { items: [] });

  const u = { v: 1, updatedAt: "2026-12-22T00:00:00Z", claudeError: "a --> b", codex: { quotaError: "<html>" } };
  assert.deepEqual(readUsage(`표\n\n${old.raw("orch-usage:v1", u)}`).codex, u.codex);

  const sp = { v: 3, tokens: { total: 12.5 }, since: "2026-12-21T23:00", until: "2026-12-22T23:00" };
  assert.deepEqual(prevTokenTotals([{ body: `${SPEED_MARK}${JSON.stringify(sp)} -->\n### ⏱` }, { body: writeMarker("speed", sp) }, { body: "그냥 글" }]), [12.5, 12.5]);
});

test("2.159.0 새 기록이 옛 읽기 정규식(옛 엔진 사본·상황판)으로도 읽힘", () => {
  const values = [{ v: 1, s: NASTY }, { v: 1, s: "plain" }, { v: 1, deep: { a: ["-->", "<!--", "\u2028"] } }];
  for (const [tag, re] of Object.entries(OLD_READ)) {
    for (const o of values) {
      const m = re.exec(`앞 글\n${writeMarker(tag, o)}\n뒤 글 --> }`);
      assert.ok(m, `${tag}: 옛 정규식이 찾음`);
      assert.deepEqual(JSON.parse(m[1]), JSON.parse(JSON.stringify(o)), `${tag}: 같은 값`);
    }
  }
  // 상황판이 아직 이 정규식들로 읽는지(바뀌면 이 표를 같이 고친다)
  const src = ["model.ts", "ideas.ts", "plans.ts"].map((f) => fs.readFileSync(path.join(HERE, "../../src/lib/orch", f), "utf8")).join("\n");
  for (const tag of ["orch-state:v1", "orch-usage:v1", "orch-retro:v1", "orch-retro-save:v1", "orch-idea:v1", "orch-plan-review:v1"]) {
    assert.ok(src.includes(OLD_READ[tag].source.replace(/\\\//g, "/")), `상황판 ${tag} 읽기가 표와 같음`);
  }
});

test("2.159.0 쓰는 곳이 모두 같은 막기를 씀(멈춘 이유·오류 글에 -->가 있어도 기록이 읽힘)", () => {
  const items = [{ key: "k", reason: "빌드 --> 실패 <!-- x", runs: [3], first: "2026-12-22T00:00:00Z", last: "2026-12-22T00:00:00Z" }];
  const ab = alertBody({ owner: "o", repo: "o/r", items });
  assert.deepEqual(readAlertData(ab).items, items);
  assert.doesNotMatch(ab.split("\n")[1].slice(5, -4), /-->|<!--/);
  const u = { v: 1, updatedAt: "2026-12-22T00:00:00Z", claude: null, claudeError: "응답 --> 깨짐", codex: { quotaError: "<html> -->", limited: false } };
  const ub = usageBody(u);
  assert.deepEqual(readUsage(ub), u);
  const line = ub.split("\n").find((l) => l.startsWith("<!-- orch-usage:v1 "));
  assert.equal(line.match(/-->/g).length, 1, "표식 줄의 주석 끝은 하나뿐(글 속 -->는 막힘)");
});

// ---------------------------------------------------------------- 한국 날짜·시각

// 옛 계산(2.158.0) 그대로 — 바뀐 함수가 유효한 값에서 글자 하나까지 같아야 한다.
const OLD_KST = {
  day: (ms) => new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10),
  coreKst: (iso) => { const d = new Date(new Date(iso).getTime() + 9 * 3600 * 1000); const t = d.toISOString(); return `${t.slice(0, 10)}(${C.WEEKDAY_KO[d.getUTCDay()]}) ${t.slice(11, 16)} KST`; },
  usageKst: (s) => { if (!s) return "-"; const d = new Date(Date.parse(s) + 9 * 3600 * 1000); const t = d.toISOString(); return `${t.slice(5, 10)}(${C.WEEKDAY_KO[d.getUTCDay()]}) ${t.slice(11, 16)}`; },
  kstText: (iso) => { const d = new Date(Date.parse(String(iso)) + 9 * 3600_000); const p = (n) => String(n).padStart(2, "0"); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; },
  md: (iso) => { const d = new Date(Date.parse(iso) + 9 * 3600 * 1000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; },
  ymdhm: (ms) => new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " "),
  hour: (ms) => new Date(ms + 9 * 3600 * 1000).getUTCHours(),
};
const TIMES = [
  "2026-12-22T00:00:00Z", "2026-12-21T14:59:59.999Z", "2026-12-21T15:00:00Z", "2026-12-21T22:59:59Z", "2026-12-21T23:00:00Z",
  "2026-12-31T15:00:00Z", "2026-12-31T14:59:00Z", "2024-02-28T15:00:00Z", "2024-02-29T15:00:00Z", "2026-03-08T10:00:00Z", "2026-11-01T06:30:00Z",
  "1970-01-01T00:00:00Z", "1969-12-31T15:00:00Z", "2000-01-01T00:00:00+09:00", "2026-12-22T09:00:00+09:00", "9999-12-31T14:59:59Z",
  "2026-06-30T23:59:59.5Z",
];

test("2.159.0 한국 날짜·시각: 옛 계산과 글자 하나까지 같음(자정 UTC 경계·08시 경계·윤년·서머타임 무관·먼 미래)", () => {
  for (const iso of TIMES) {
    const ms = Date.parse(iso);
    assert.equal(kstDay(ms), OLD_KST.day(ms), `kstDay ${iso}`);
    assert.equal(kstDate(ms), OLD_KST.day(ms));
    assert.equal(kst(iso), OLD_KST.coreKst(iso), `kst full ${iso}`);
    assert.equal(kst(ms), OLD_KST.coreKst(iso), "밀리초도");
    assert.equal(kst(new Date(ms)), OLD_KST.coreKst(iso), "Date도");
    assert.equal(kst(iso, "short"), OLD_KST.usageKst(iso), `short ${iso}`);
    assert.equal(kst(iso, "mdhm"), OLD_KST.kstText(iso), `mdhm ${iso}`);
    assert.equal(kst(iso, "md"), OLD_KST.md(iso), `md ${iso}`);
    assert.equal(kst(ms, "ymdhm"), OLD_KST.ymdhm(ms), `ymdhm ${iso}`);
    assert.equal(kstHour(ms), OLD_KST.hour(ms));
    assert.equal(C.kst(iso), OLD_KST.coreKst(iso), "core.kst");
    assert.equal(health.kstDay(ms), OLD_KST.day(ms), "health.kstDay");
    assert.equal(ledgerDate(ms), OLD_KST.day(ms), "pm-ledger.kstDate");
  }
  assert.equal(kst("2026-12-21T15:00:00Z"), "2026-12-22(화) 00:00 KST");
  assert.equal(kst("2026-12-21T15:00:00Z", "short"), "12-22(화) 00:00");
  assert.equal(kst("2026-12-21T15:05:00Z", "mdhm"), "12/22 00:05");
  assert.equal(kstDay(Date.parse("2026-12-21T14:59:59Z")), "2026-12-21");
  assert.equal(KST_OFFSET, 9 * 3600_000);
  assert.equal(KST_DAY_START_HOUR, 8);
  assert.equal(health.QUIET_UNTIL, KST_DAY_START_HOUR, "조용한 시간 끝 = 하루 시작");
});

test("2.159.0 kstDay dayStartHour: 08시 전은 전날", () => {
  const at = (iso) => kstDay(Date.parse(iso), { dayStartHour: 8 });
  assert.equal(at("2026-12-21T22:59:59Z"), "2026-12-21", "07:59 KST");
  assert.equal(at("2026-12-21T23:00:00Z"), "2026-12-22", "08:00 KST");
  assert.equal(at("2026-12-21T15:00:00Z"), "2026-12-21", "00:00 KST");
  assert.equal(kstDay(Date.parse("2026-12-21T22:59:59Z")), "2026-12-22", "기본은 자정");
});

test("2.159.0 한국 시각: 값 없음·깨짐·너무 큰 값은 예외 없이 '-'·''·NaN", () => {
  const bad = [null, undefined, "", "없음", "2026-13-45", NaN, Infinity, -Infinity, Number.MAX_VALUE, -Number.MAX_VALUE, 8.64e15, {}, [], true];
  for (const v of bad) {
    for (const style of ["full", "short", "mdhm", "md", "ymdhm"]) assert.equal(kst(v, style), "-", `kst(${String(v)}, ${style})`);
    assert.equal(C.kst(v), "-", "core.kst가 이제 예외 대신 '-'");
  }
  for (const v of [null, undefined, NaN, Infinity, Number.MAX_VALUE, 8.64e15, "2026-12-22", {}]) {
    assert.equal(kstDay(v), "", `kstDay(${String(v)})`);
    assert.equal(kstWall(v), null);
    assert.ok(Number.isNaN(kstHour(v)));
  }
  // 표현할 수 있는 마지막 순간 - 9시간까지는 읽힘
  assert.equal(kstDay(8.64e15 - KST_OFFSET), OLD_KST.day(8.64e15 - KST_OFFSET), "확장 연도도 옛 계산과 같은 글자(앞 10자)");
  assert.equal(health.isQuiet(NaN), false);
  assert.equal(isMorningTick(NaN), false);
  assert.equal(usageBody({ v: 1, claude: null, codex: {} }).includes("_확인: -_"), true, "사용량 표: 없는 시각은 '-'");
});

test("2.159.0 부르는 곳: 08시 경계·아침 깨우기·조용한 시간이 예전과 같음", () => {
  const ms = (iso) => Date.parse(iso);
  // speed 하루 한 번 기록: 07:59 KST 건너뜀, 08:00부터
  assert.equal(shouldPublish([], ms("2026-12-21T22:59:59Z")), false);
  assert.equal(shouldPublish([], ms("2026-12-21T23:00:00Z")), true);
  assert.equal(shouldPublish([{ body: writeMarker("speed", { v: 3 }), created_at: "2026-12-21T23:30:00Z" }], ms("2026-12-22T05:00:00Z")), false, "오늘(KST) 기록 있음");
  assert.equal(shouldPublish([{ body: writeMarker("speed", { v: 3 }), created_at: "2026-12-21T14:59:00Z" }], ms("2026-12-21T23:00:00Z")), true, "어제(KST) 기록");
  // keeper 아침 깨우기 08:00~08:19, 조용한 시간 23~08시
  assert.equal(isMorningTick(ms("2026-12-21T23:00:00Z")), true);
  assert.equal(isMorningTick(ms("2026-12-21T22:59:00Z")), false);
  assert.equal(health.isQuiet(ms("2026-12-21T22:59:00Z")), true);
  assert.equal(health.isQuiet(ms("2026-12-21T23:00:00Z")), false);
  assert.equal(health.isQuiet(ms("2026-12-22T14:00:00Z")), true, "23:00 KST");
  // core 주간 잠금 이유의 초기화 시각 글
  const reason = C.weeklyLockReason({ pct: 70, resetsAt: "2026-12-25T01:10:00Z", checkedAt: "2026-12-22T00:00:00Z" }, 60, ms("2026-12-22T00:05:00Z"));
  assert.match(reason, /12\/25 10:10\(한국시간\)/);
  // 건강검진 마지막 점검 줄
  assert.match(health.reportBody([], ms("2026-12-21T23:04:00Z"), { level: "green" }), /마지막 점검: 2026-12-22 08:04 KST\./);
});
