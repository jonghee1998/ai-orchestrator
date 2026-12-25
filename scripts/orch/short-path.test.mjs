import "./test-env.mjs";
// 2.263.0 짧은 길: 스위치, 지금 길로 보낼 일, 감사 건너뛰기, 검수 지시와 물음(asks).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "./core.mjs";
import { shortOn, askAnswer, COMPARE, SHORT_CHECK } from "./short-path.mjs";
import { PLAN_MARK } from "./prewrite.mjs";
import { SHORT_SUMMARY, decide, previousReviews, reviewComment } from "./plan-review.mjs";

const mk = (o = {}, st = {}) => ({ goal: "카드에 날짜를 보인다", context: "", max_retries: 3, steps: [{ id: 1, title: "날짜 줄", task: "날짜를 한 줄 더한다", done_when: ["테스트 통과"], stop_if: [], paths: ["src/a.mjs"], ...st }], ...o });

test("2.263.0 [설정·빈 값] on일 때만 켬, 비었거나 모르는 값이면 끔", () => {
  for (const v of ["on", " ON ", "1", "true"]) assert.equal(shortOn({ ORCH_SHORT: v }), true, v);
  for (const v of [undefined, "", "off", "0", "maybe"]) assert.equal(shortOn({ ORCH_SHORT: v }), false, String(v));
});

test("2.263.0 [경로·없음] 돈·주문, 자료 지우기, DB 모양, 로그인·권한, 배포, 엔진 파일, 모르거나 넓은 경로, 시안은 지금 길로 간다", () => {
  for (const p of [mk(), mk({ goal: "기록 표를 접는다", context: "로그인한 뒤 보는 화면" }), mk({}, { stop_if: ["데이터를 지워야 하면 멈춘다"] }), mk({}, { paths: ["src/components/a/", "docs/"] })]) assert.equal(C.shortBlocked(p), null, JSON.stringify(p));
  for (const goal of ["매수 주문 크기를 바꾼다", "오래된 시세 자료 지우기", "옛 기록을 지웁니다", "prices 테이블에 컬럼 추가", "DB에 열 더하기", "세션 쿠키 기간 늘리기", "토큰 검사 바꾸기", "회원가입 고치기", "로그인 화면 고치기", "운영 배포 고치기", "delete old rows", "오래된 로그 지우기", "오래된 메모를 지운다", "purge old records", "Remove old rows"]) assert.ok(C.shortBlocked(mk({ goal })), goal);
  for (const task of ["오래된 기록을 지우고 새로 쓴다", "오래된 기록을 지우는 버튼을 넣는다", "30일 지난 행을 모두 없앤다", "사용자 데이터를 제거한다", "prisma.record.deleteMany 를 부른다", "DELETE FROM prices 를 돌린다",
    "prices에 컬럼을 추가한다", "prices 테이블에 열을 더한다", "새 마이그레이션 파일을 쓴다", "prisma schema를 바꾼다", "TRUNCATE prices", "오래된 로그를 지운다", "30일 지난 메모를 지운다", "계획을 모두 삭제한다", "redis.flushall()",
    "매매 수량을 바꾼다", "매수를 두 번 한다", "주문 두 배", "주문을 두 배로 낸다", "잔고를 0으로 한다", "출금 주소를 바꾼다", "로그인 검사를 뺀다", "권한 확인을 없앤다", "인증을 건너뛴다", "운영에 배포한다",
    "오래된 기록을 지운 뒤 새로 쓴다", "자료를 비운 다음 다시 넣는다", "파일을 버린 뒤 새로 쓴다", "이력을 없앤 뒤 다시 만든다", "DROP DATABASE x", "오래된 기록을 삭제하지만 최근 것은 남긴다", "캐시 데이터를 초기화하지만 설정은 둔다", "사용자 데이터를 제거하지만 이름은 둔다", "주문을 추가하지만 보내지는 않는다",
    "인증을 우회한다", "권한을 준다", "인증 검사를 주석 처리한다", "비밀번호를 평문으로 저장한다", "자동 배포를 켠다", "remove the login check", "disable auth", "place an order", "delete the old rows", "remove records older than 30 days",
    "권한 검사를 제거한다", "인증 확인을 삭제한다", "토큰 검사를 뺀다", "토큰 만료 시간을 늘린다", "회원가입을 고친다", "비밀값을 화면에 보인다", "인증 없이 부를 수 있게 한다", "관리자 권한을 부여한다", "배포 설정을 바꾼다", "배포 스크립트를 고친다", "거래 수량을 바꾼다", "계좌 번호를 바꾼다", "ALTER TABLE prices ADD COLUMN x", "주문 수량 계산을 두 배로 바꾼다"]) assert.ok(C.shortBlocked(mk({}, { task })), task);
  for (const p of ["src/lib/auth/x.ts", "src/app/api/_auth.ts", "src/lib/order.ts", "src/trading/x.ts", "scripts/orch/a.mjs", "supabase/migrations/1.sql", ".", "./", "src/", "src/**", "**", "src/**/*.ts", "src/*.ts", "**/*.ts", "app/**/*.tsx", "src/{app,lib}/**", "src//", "backend/", "web/", "apps/", "src/lib/", "src/app", "src/app/**",
    "src/components/LoginForm.tsx", "src/lib/orderService.ts", "src/lib/placeOrder.ts", "src/lib/useAuth.ts", "src/lib/sessionStore.ts", "src/lib/paymentClient.ts", "src/lib/oauth.ts", "src/OAuthClient.ts", "src/lib/tokens.ts", "src/lib/permissions.ts", "src/lib/password.ts", "src/app/signup/page.tsx", "src/app/sign-in/page.tsx", "quant/broker.py", "src/lib/authorize.ts", "src/lib/authenticate.ts", "src/lib/auth2.ts", "src/lib/authguard.ts", "src/lib/oauth2.ts", "src/OAuth2Client.ts", "src/lib/nextauth.ts", "src/lib/jwt.ts", "src/lib/deployer.ts"]) assert.ok(C.shortBlocked(mk({}, { paths: [p] })), p);
  for (const p of [mk({ context: "운영 데이터를 삭제한다" }), mk({}, { paths: undefined }), mk({ kind: "mockup" }), mk({ steps: [] }), null]) assert.ok(C.shortBlocked(p), JSON.stringify(p));
});

test("2.263.0 [경우] 위험한 일을 하는 말이 아니거나 좁은 경로면 짧은 길로 간다(낱말만 보고 다 막지 않는다)", () => {
  for (const task of ["안 쓰는 import를 지운다", "기존 테스트를 지우지 않는다", "토큰은 출력하지 않는다", "로그인 화면은 바꾸지 않는다", "저장된 기록은 지우지 않는다", "로그인한 뒤 보는 화면에 날짜를 보인다", "배포 뒤 화면을 본다", "표의 두 열 사이를 좁힌다", "매수 신호 표에 날짜를 보인다"]) assert.equal(C.shortBlocked(mk({}, { task })), null, task);
  for (const p of ["src/components/a/", "src/components/a/**", "docs/changes/**", "src/app/ideas/page.tsx", "src/app/ideas/[id]/page.tsx", "src/lib/author.ts", "src/lib/border.ts", "Makefile.txt"]) assert.equal(C.shortBlocked(mk({}, { paths: [p] })), null, p);
  assert.match(C.implementPrompt(mk({ short: true }, { paths: undefined }), 1, {}), /작업 설명에 적힌 곳/, "경로가 없어도 지시를 만들다 죽지 않는다");
});

test("2.263.0 [되풀이] 짧은 길 라운드는 그 본문에만 감사로 친다: 고친 계획은 1라운드부터 다시 세고, AI 감사와 화면 시안의 라운드는 그대로 센다", () => {
  const c = (o, summary = "s") => ({ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, body: reviewComment({ round: 1, hash: "a", reviewer: "mechanical", review: { verdict: "OK", summary, findings: [] }, runUrl: "u", ...o }) }), short = c({}, SHORT_SUMMARY), ai = c({ hash: "b", reviewer: "claude" });
  const seen = (cs, hash) => previousReviews(cs, hash).map((r) => [r.hash, r.round]);
  assert.deepEqual([seen([short], "a"), seen([short], "b"), seen([short, ai], "c"), seen([short, ai]), seen([c({})], "b")], [[["a", 1]], [], [["b", 1]], [["a", 1], ["b", 1]], [["a", 1]]]);
});

test("2.263.0 [순서] 켜면 시킨 계획은 AI 감사 없이 바로 넘어가고, 끄거나 위험한 일이거나 엔진이 스스로 찾은 일이면 지금처럼 감사한다", () => {
  const issue = (p, o = {}) => ({ number: 1, state: "open", title: "[plan] x", labels: [], body: "```json\n" + JSON.stringify(p) + "\n```", ...o }), who = (i, env) => decide({ issue: i, comments: [], env, hasCodexKey: false }).reviewer;
  assert.equal(who(issue(mk()), { ORCH_SHORT: "on" }), "mechanical"); assert.equal(who(issue(mk()), {}), "claude"); assert.equal(who(issue(mk({ goal: "주문 취소" })), { ORCH_SHORT: "on" }), "claude");
  assert.equal(who(issue(mk(), { body: `${PLAN_MARK}\n${issue(mk()).body}` }), { ORCH_SHORT: "on" }), "claude");
  // 합칠 수 없는 계획(경로 20개 넘음, 본문이 너무 김)은 처음부터 AI 감사를 받는다
  const wide = (k, task = "한다") => mk({ steps: Array.from({ length: 2 }, (_, i) => ({ ...mk().steps[0], id: i + 1, task, paths: Array.from({ length: k }, (_, j) => `src/s${i}/f${j}.mjs`) })) });
  assert.equal(who(issue(wide(10)), { ORCH_SHORT: "on" }), "mechanical"); for (const p of [wide(11), wide(1, "가".repeat(30_000))]) assert.equal(who(issue(p), { ORCH_SHORT: "on" }), "claude");
  // 자동 검사만 한 라운드는 감사로 세지 않는다: 위험한 일로 고친 계획은 AI 감사를 받는다
  const round = (reviewer) => [{ user: { login: "github-actions[bot]", id: 41898282, type: "Bot" }, body: reviewComment({ round: 1, hash: "x", reviewer, review: { verdict: "OK", summary: reviewer === "mechanical" ? SHORT_SUMMARY : "s", findings: [] }, runUrl: "u" }) }];
  const next = (reviewer) => decide({ issue: issue(mk({ goal: "주문 취소를 고친다" })), comments: round(reviewer), env: { ORCH_SHORT: "on" }, hasCodexKey: false });
  assert.deepEqual([next("mechanical").reviewer, next("mechanical").round, next("claude").skip], ["claude", 1, true]);
});

test("2.263.0 [없음·잘림] 검수 답의 asks만 받아 판정 댓글로 오가고, 짧은 길이 아니면 검수 지시와 답 모양이 그대로다", () => {
  const r = C.parseReviewFile(JSON.stringify({ verdict: "PASS", summary: "s", findings: [], danger: [], asks: [" 어느 쪽? ", "", null, "b", "c", "d"] }), { short: true }); assert.deepEqual(r.asks, ["어느 쪽?", "b", "c", "d"]);
  for (const asks of [undefined, [], "", 3, [""]]) assert.ok(!("asks" in C.parseReviewFile(JSON.stringify({ verdict: "PASS", summary: "s", findings: [], danger: [], asks }), { short: true })));
  const off = C.parseReviewFile(JSON.stringify({ verdict: "PASS", summary: "s", findings: [], asks: ["x"], danger: ["y"] })); assert.deepEqual([off.asks, off.danger], [undefined, undefined], "보통 길은 시키지 않은 칸을 받지 않는다");
  const sha = "a".repeat(40), body = C.claudeReviewComment({ sha, verdict: "PASS", summary: "s", findings: [], asks: r.asks, runUrl: "u" }); assert.deepEqual(C.parseClaudeReview(body).asks, r.asks); assert.match(body, /사용자에게 물을 것\*\*\n- 어느 쪽\?/);
  const long = C.reviewPrompt(mk(), 1, "origin/main"), short = C.reviewPrompt(mk({ short: true }), 1, "origin/main", { said: "답: MK" });
  assert.doesNotMatch(long, /asks|부탁 대조/); assert.match(short, /## 부탁 대조[\s\S]*asks[\s\S]*답: MK/); assert.match(short, /위험한 일[\s\S]*부탁이 분명히 시킨 일이어도[\s\S]*"danger":/); assert.doesNotMatch(long, /danger/); assert.ok(C.reviewSchema({ short: true }).required.includes("danger"));
  const d = C.parseReviewFile(JSON.stringify({ verdict: "PASS", summary: "s", findings: [], danger: [" 로그인 검사를 뺍니다 ", ""] }), { short: true }); assert.deepEqual([d.danger, "asks" in d], [["로그인 검사를 뺍니다"], false]);
  const db = C.claudeReviewComment({ sha, verdict: "PASS", summary: "s", findings: [], danger: d.danger, runUrl: "u" }); assert.deepEqual(C.parseClaudeReview(db).danger, d.danger); assert.match(db, /위험한 일[^\n]*\n- 로그인 검사를 뺍니다/);
  assert.match(short, /독립 검수자/); assert.equal(C.reviewSchema(mk()), C.REVIEW_SCHEMA); assert.ok(C.reviewSchema({ short: true }).required.includes("asks"));
});

test("2.263.0 [이름] 답은 멈춘 뒤 주인이 직접 쓴 댓글만 본다(다른 사람·엔진 글·멈추기 전 글은 아님)", () => {
  const c = (login, at, body) => ({ user: { login }, created_at: at, body }), o = { owner: "o", since: "2026-12-25T01:00:00Z", logMark: "<!-- L -->" };
  assert.equal(askAnswer([c("o", "2026-12-25T00:59:00Z", "전"), c("x", "2026-12-25T01:01:00Z", "남"), c("o", "2026-12-25T01:01:00Z", "<!-- L --> 엔진"), c("o", "2026-12-25T01:02:00Z", " MK ")], o), "MK"); assert.equal(askAnswer(null, o), "");
});

test("2.263.0 [설정] 워크플로: 시작과 감사가 스위치를 받는다", () => {
  for (const f of ["engine-orchestrator.yml", "engine-plan-review.yml"]) assert.match(fs.readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8"), /ORCH_SHORT: \$\{\{ \(env\.ORCH_GATE_SHORT \|\| vars\.ORCH_SHORT\) \}\}/, f);
});

// 2.268.0 재발 방지: ai-teaching #353의 첫 검수는 설명서 표의 줄 순서 하나만으로 돌려보내 고치기·재검수·검사에 12분이 더 들었다.
test("2.268.0 [시간·경계] 글의 모양만으로는 돌려보내지 않되, 틀린 사실·정한 규칙·떨어진 테스트는 그대로 막는다(두 검수 모두)", () => {
  for (const [name, t] of [["첫 검수", SHORT_CHECK], ["둘째 검수", COMPARE("origin/x")]]) {
    const line = t.split("\n").find((l) => l.includes("모양만으로 돌려보내지 않기")) ?? "";
    assert.match(line, /줄 순서[\s\S]*틀린 사실을 믿게 되지 않는 것은 findings가 아니라 참고/, name); assert.match(line, /규칙\(화면·문서 문구 규칙 포함\)이 그 모양을 분명히 정했거나, 테스트가 그것 때문에 떨어지면 findings/, name);
    assert.match(t, /사용자가 틀린 값이나 사실과 다른 글을 보게 되는가[\s\S]*FAIL이다/, `${name}: 앞의 막는 규칙은 그대로`);
  }
});

test("2.267.0 [경로·겹침·순서] 둘째 검수의 지시: 겹치는 조건을 표로 돌리고, 같은 판단을 하는 다른 길을 찾고, 옛 코드에도 넣어 본다. 부탁은 맨 마지막에만 읽고 첫 검수의 파일을 쓰지 않는다", () => {
  const t = COMPARE("origin/x");
  for (const re of [/\*\*조합 표:\*\*[\s\S]*읽기 실패[\s\S]*할 수 있는 것이 하나도 없는데 진행함/, /git show origin\/x:파일/, /\*\*다른 길:\*\*[\s\S]*저장소 전체에서 찾는다/, /git diff origin\/x\.\.\.HEAD/, /작은 일로 넘기지 않기/]) assert.match(t, re);
  assert.ok(t.indexOf("request.md") > t.indexOf("다른 길:**"), "부탁은 찾은 것을 다 적은 뒤에 읽는다");
  assert.doesNotMatch(t, /check\.mjs|REVIEW\.json|undefined|BASE|REQUEST/);
});

test("2.266.0 [없음·잘림] 위험한 일은 하나도 조용히 버리지 않는다: 글 하나도 받고, 많으면 남은 수를 적고, 칸이 없거나 읽을 수 없는 통과는 판정 없음이다", () => {
  const p = (o, opt = { short: true }) => C.parseReviewFile(JSON.stringify({ verdict: "PASS", summary: "s", findings: [], ...o }), opt);
  assert.deepEqual([p({ danger: "로그인 검사를 뺍니다" }).danger, p({ danger: ["a", "b", "c", "d", "e"] }).danger.length, "danger" in p({ danger: [] })], [["로그인 검사를 뺍니다"], 5, false]);
  const many = p({ danger: Array.from({ length: 20 }, (_, i) => `일 ${i}`) }).danger; assert.deepEqual([many.length, many.at(-1).startsWith("그 밖에 8개")], [13, true]);
  assert.match(p({ danger: [{ what: "표 칸을 지움" }] }).danger[0], /표 칸을 지움/);
  for (const o of [{}, { danger: null }, { danger: {} }, { danger: 3 }]) { assert.equal(p(o), null, JSON.stringify(o)); assert.ok(p(o, {}), "보통 길은 그대로"); }
  assert.ok(C.parseReviewFile(JSON.stringify({ verdict: "FAIL", summary: "s", findings: [{ path: "a", body: "b" }] }), { short: true }), "막는 판정은 칸이 없어도 받는다");
});
