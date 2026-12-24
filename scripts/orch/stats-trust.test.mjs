// 2.157.0 통계도 판정과 같은 작성자 확인. 계기: 12-22 구조 점검 — 계획 감사·아이디어 검수 판정은 Actions 봇 글만 믿는데,
// 주간 회고(감사 라운드·아이디어 검수됨·진행 기록)와 속도 기록(감사 수·진행 기록)은 표식만 있으면 누가 썼든 셌다.
// 공개 저장소라 남의 댓글이나, 설명하며 표식을 인용한 댓글도 '감사 1회'·'고치기 1번'으로 들어갈 수 있었다.
// 이 파일: 믿지 않는 작성자 글을 통계가 안 세는지 + 봇 판정이 한 곳(core.isActionsBot)인지 소스 검사.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { previousReviews } from "./plan-review.mjs";
import { latestReview } from "./idea-review.mjs";
import { summarizeRepo, ideaReviewed } from "../retro.mjs";
import { planTimeline, logEvents, collectRepo } from "../speed.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(HERE, "..");
const OWNER = { login: "o", id: 1, type: "User" };
const BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const STRANGER = { login: "x", id: 99, type: "User" };
const FAKE_BOT = { login: "github-actions[bot]", id: 5, type: "Bot" };      // 이름만 흉내
const BOT_AS_USER = { login: "github-actions[bot]", id: 41898282, type: "User" };
const OWNER_BOT = { login: "o", id: 1, type: "Bot" };                        // 소유자 이름의 봇(앱)은 소유자가 아님
const W = { since: "2026-11-28T16:00:00.000Z", until: "2026-12-05T16:00:00.000Z" };
const audit = (round, user, at = "2026-12-01T01:00:00Z") => ({ user, created_at: at, body: `### 계획 감사\n\n<!-- orch-plan-review:v1 {"round":${round},"hash":"h${round}","verdict":"REVISE"} -->` });
const log = (user, text, at = "2026-12-01T03:00:00Z") => ({ user, created_at: at, body: `${C.LOG_MARK}\n${text}` });

test("2.157.0 회고: 감사 라운드·진행 기록은 믿는 작성자 것만(남·흉내 봇·사람인 척하는 봇 이름은 안 셈)", () => {
  const untrusted = [STRANGER, FAKE_BOT, BOT_AS_USER, OWNER_BOT, null, undefined, {}];
  const items = [{ number: 1, title: "[plan] A", html_url: "u1", created_at: "2026-12-01T00:00:00Z", comments: [
    audit(1, BOT), ...untrusted.map((u) => audit(2, u)),
    log(OWNER, "🚀 시작: 2개 스텝"), log(BOT, "🔁 Step 1 검증 실패: CI 실패: test. Claude에게 수정을 맡겼습니다 (1/3)."),
    ...untrusted.map((u) => log(u, "🚀 시작: 2개 스텝")),
    ...untrusted.map((u) => log(u, "⛔ **중단** (Step 1): 가짜")),
    { user: OWNER, created_at: "2026-12-01T04:00:00Z", body: `인용: ${C.LOG_MARK}\n🏁 완료` },   // 표식이 글 첫머리가 아님
  ] }];
  const m = summarizeRepo("o/r", items, W.since, W.until);
  assert.equal(m.planAuditRounds, 1);
  assert.equal(m.plansAudited, 1);
  assert.equal(m.runsStarted, 1);
  assert.equal(m.events.start, 1);
  assert.equal(m.events.verify_fail_ci, 1);
  assert.equal(m.events.blocked, undefined);
  assert.equal(m.events.done, undefined);
  assert.equal(m.runsDone, 0);
});

test("2.157.0 회고: [없음]·[빈 값] 댓글 없음·작성자 없음·깨진 감사 JSON·round 없는 감사는 0", () => {
  const items = [{ number: 2, title: "[plan] B", html_url: "u2", created_at: "2026-12-01T00:00:00Z", comments: [
    { user: BOT, created_at: "2026-12-01T01:00:00Z", body: "<!-- orch-plan-review:v1 {} -->" },
    { user: BOT, created_at: "2026-12-01T01:00:00Z", body: "<!-- orch-plan-review:v1 {깨짐 -->" },
    { user: BOT, created_at: "2026-12-01T01:00:00Z", body: null },
  ] }, { number: 3, title: "[plan] C", html_url: "u3", created_at: "2026-12-01T00:00:00Z" }];
  const m = summarizeRepo("o/r", items, W.since, W.until);
  assert.equal(m.planAuditRounds, 0);
  assert.equal(m.plansAudited, 0);
  assert.deepEqual(summarizeRepo("", [], W.since, W.until).events, {});
});

test("2.157.0 회고 아이디어: 검수됨은 Actions 봇의 검수 기록만(판정 latestReview와 같은 답)", () => {
  const mark = '<!-- orch-idea:v1 {"hash":"h","verdict":"지금 하자"} -->';
  const cases = [
    [[{ user: BOT, body: mark }], true],
    [[{ user: STRANGER, body: mark }], false],
    [[{ user: FAKE_BOT, body: mark }], false],
    [[{ user: OWNER, body: `PM 설명: ${mark}` }], false],
    [[{ user: BOT, body: "<!-- orch-idea:v1 {깨짐} -->" }], false],
    [[], false], [null, false], [undefined, false],
  ];
  for (const [cs, want] of cases) {
    assert.equal(ideaReviewed(cs), want, JSON.stringify(cs));
    assert.equal(latestReview(cs) !== null, want, "판정과 같은 답");
  }
});

test("2.157.0 속도: 진행 기록·감사 수는 믿는 작성자 것만(planTimeline·logEvents·collectRepo)", async () => {
  const at = (m) => new Date(Date.parse("2026-12-12T00:00:00Z") + m * 60_000).toISOString();
  const c = (user, m, text) => ({ user, created_at: at(m), body: `${C.LOG_MARK}\n${text}` });
  const issue = { repo: "o/r", number: 9, title: "[plan] x", created_at: at(0), closed_at: at(60), state: "closed", body: "" };
  const comments = [c(OWNER, 1, "🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다"), c(STRANGER, 5, "🔁 Step 1 검증 실패: CI 실패: test"),
    c(FAKE_BOT, 6, "⛔ **중단** (Step 1): 가짜"), c(STRANGER, 7, "🔀 최종 PR #3 충돌"), c(BOT, 40, "🎉 전체 1개 스텝 통과. 자동 반영"), c(OWNER, 55, "🏁 반영")];
  const p = planTimeline({ issue, comments });
  assert.deepEqual(p.situations, ["clean"]);
  assert.equal(p.total, 55);
  assert.deepEqual(logEvents(comments, "o").map((e) => e.text), ["🚀 시작 — Step 1 구현을 Claude에게 맡겼습니다", "🎉 전체 1개 스텝 통과. 자동 반영", "🏁 반영"]);
  assert.equal(logEvents(comments, "").length, 1, "[빈 값] 소유자를 모르면 봇 글만");
  assert.deepEqual(logEvents(null, "o"), []);
  // collectRepo: 감사 2개 중 하나는 남이 표식을 흉내 → 1라운드(auditRounds 상황 아님)
  const gh = {
    all: async (url) => (url.includes("/issues?") ? [{ ...issue, labels: [] }] : url.includes("/comments") ? [...comments, audit(1, BOT, at(2)), audit(2, STRANGER, at(3))] : []),
    get: async () => null,
  };
  const rows = await collectRepo(gh, "o/r", Date.parse(at(0)) - 1, Date.parse(at(120)));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].auditRounds, 1);
  assert.ok(!rows[0].situations.includes("auditRounds"));
  assert.ok(!rows[0].situations.includes("fixRounds") && !rows[0].situations.includes("blocked"));
  // 둘 다 봇이면 2라운드
  gh.all = async (url) => (url.includes("/issues?") ? [{ ...issue, labels: [] }] : url.includes("/comments") ? [...comments, audit(1, BOT, at(2)), audit(2, BOT, at(3))] : []);
  assert.ok((await collectRepo(gh, "o/r", Date.parse(at(0)) - 1, Date.parse(at(120))))[0].situations.includes("auditRounds"));
});

test("2.157.0 판정 세 곳(계획 감사·아이디어·최종 동기화)과 통계가 같은 봇 기준(core.isActionsBot)", () => {
  for (const [u, want] of [[BOT, true], [{ id: "41898282", type: "Bot" }, true], [FAKE_BOT, false], [BOT_AS_USER, false], [STRANGER, false], [null, false], [undefined, false], [{}, false]]) {
    assert.equal(C.isActionsBot(u), want, JSON.stringify(u));
    assert.equal(previousReviews([audit(1, u)]).length, want ? 1 : 0, `감사 판정 ${JSON.stringify(u)}`);
    assert.equal(C.finalSyncResult([{ user: u, body: C.finalSyncMarker({ head: "h", ok: true, files: [] }) }], "h") !== null, want, `최종 동기화 ${JSON.stringify(u)}`);
  }
});

test("2.157.0 소스 검사: Actions 봇 id는 core.ACTIONS_BOT 한 곳, 통계는 표식을 includes로 세지 않음", () => {
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (f.name !== "node_modules") walk(p); } else if (f.name.endsWith(".mjs") && !f.name.endsWith(".test.mjs")) files.push(p); } };
  walk(SCRIPTS);
  // 시험 데이터(screens/fixtures)와 커밋 작성자 메일(screens-publish)만 예외 — 판정·통계 코드는 core.isActionsBot을 쓴다.
  const allowed = new Set(["orch/core.mjs", "screens/fixtures.mjs", "orch/screens-publish.mjs"]);
  for (const p of files) {
    const rel = path.relative(SCRIPTS, p).split(path.sep).join("/");
    const src = fs.readFileSync(p, "utf8");
    if (!allowed.has(rel)) assert.ok(!src.includes("41898282"), `${rel}: Actions 봇 id를 따로 적음 — core.isActionsBot을 쓰기`);
    assert.ok(!/ACTIONS_BOT_ID/.test(src), `${rel}: ACTIONS_BOT_ID 사본`);
  }
  for (const rel of ["retro.mjs", "speed.mjs"]) {
    const src = fs.readFileSync(path.join(SCRIPTS, rel), "utf8");
    assert.ok(!/includes\("<!-- orch-(plan-review|idea):v1/.test(src), `${rel}: 표식만 보고 셈 — 판정 함수(previousReviews·latestReview)를 쓰기`);
    assert.ok(!/includes\("<!-- orch:log -->"\)/.test(src) && !/startsWith\(C\.LOG_MARK\)/.test(src), `${rel}: 진행 기록을 작성자 확인 없이 읽음 — core.engineLogComments를 쓰기`);
  }
});
