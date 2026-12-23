import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseRules, parseReview, reviewAdoption, ruleChecks, enabledPlugins, ledgerSection, loadPmLedger, DRIFT_MARK, RULES_FILE, REVIEW_FILE, missingWhy, pluginSettings, pluginInstalls, screenWarnedStepPr } from "./pm-ledger.mjs";
import { SCREEN_HEADING } from "./orch/tool-rules.mjs";

const RULES = `| ID | 종류 | 사용자 말(원문) | 받은 날 | 기한 | 지키는 방법 | 확인 |
|---|---|---|---|---|---|---|
| R1 | 일정 | 매주 점검 | 2026-12-11 | - | 루틴 | 자동:주간-점검 |
| R2 | 일정 | 밤샘 | 2026-12-11 | 2026-12-12 | 스레드 | 수동 |
| R4 | 하지마 | 허락 없는 설치 | 2026-12-11 | - | 제안만 | 자동:플러그인-설치 |
| R7 | 방식 | "반복하지 않게" | 2026-12-11 | - | 재발 방지 | 자동:재발-방지 |
| R9 | 방식 | "개별로 놀면안돼" | 2026-12-11 | - | 공통 엔진 | 자동:일괄-적용 |
| R11 | 방식 | 전체프로세스 | 2026-12-11 | - | 점검 | 자동:구조-반영 |
| R12 | 방식 | 양식 | 2026-12-11 | - | 네 칸 | 자동:점검-양식 |
| 설명 줄 | x | y | z | w | v | u |
`;

const REVIEW = `# PM 주간 점검 기록

## 2026-12-12 (토) 플러그인 점검
### 실험한 것
- context7: 문서 찾기
### 통과한 것
- 없음
### 추천
- [반영] context7 MCP
- [대기] .env 지키기 훅
- [접음] Codeburn
### 탈락
- Codeburn: 우리 러너엔 기록이 없음
### 지침 어김
- R3: 아침 요약에 남은 작업을 넣음
- 설치 허락: context7
- 설치 허락: serena@official

## 2026-12-05 (토) 지난 점검
### 제안
- [진행] 예전 제안
### 지침 어김
- 없음
`;

const DAY = 24 * 3600 * 1000;
const since = Date.parse("2026-12-05T16:00:00Z"); // 12-06 01:00 KST
const until = Date.parse("2026-12-12T16:00:00Z"); // 12-13 01:00 KST

test("parseRules: 표의 R 줄만, 기한은 날짜일 때만", () => {
  const r = parseRules(RULES);
  assert.deepEqual(r.map((x) => x.id), ["R1", "R2", "R4", "R7", "R9", "R11", "R12"]);
  assert.equal(r[1].until, "2026-12-12");
  assert.equal(r[0].until, null);
  assert.equal(r[3].said, '"반복하지 않게"');
});

test("parseReview: 날짜 내림차순, 제안 상태, 지침 어김(없음 제외), 설치 허락", () => {
  const s = parseReview(REVIEW);
  assert.deepEqual(s.map((x) => x.date), ["2026-12-12", "2026-12-05"]);
  assert.deepEqual(s[0].proposals.map((p) => p.status), ["done", "waiting", "dropped"]);
  assert.deepEqual(s[0].violations, ["R3: 아침 요약에 남은 작업을 넣음"]);
  assert.deepEqual(s[0].allowed, ["context7", "serena@official"]);
  assert.ok(s[0].heads.has("실험한 것") && s[0].heads.has("탈락"));
  assert.deepEqual(s[1].violations, []);
});

test("reviewAdoption: 회고 시각까지의 가장 최근 섹션", () => {
  const a = reviewAdoption(parseReview(REVIEW), until);
  assert.deepEqual({ ...a }, { date: "2026-12-12", total: 3, done: 1, moving: 0, dropped: 1, waiting: 1, adopted: 1 });
  // 회고가 12-12 섹션보다 먼저면 12-05 섹션
  assert.equal(reviewAdoption(parseReview(REVIEW), Date.parse("2026-12-10T00:00:00Z")).date, "2026-12-05");
  assert.equal(reviewAdoption([], until), null);
});

test("ruleChecks: 자동 지침은 기록으로, 수동 지침은 PM이 적은 어김으로 센다", () => {
  const rules = parseRules(RULES);
  const sections = parseReview(REVIEW);
  const clean = ruleChecks({ rules, sections, sinceMs: since, untilMs: until, facts: { pmPrs: [{ number: 1, body: "## 재발 방지\n- 테스트" }], plugins: [{ repo: "a/b", name: "context7" }, { repo: "a/b", name: "serena@official" }], drift: [], checkProjects: "" } });
  assert.deepEqual(clean.violations.map((v) => v.id), ["R3"], "수동 어김 1건만");
  assert.equal(clean.counted, 6);
  assert.deepEqual(clean.unchecked, []);
  const bad = ruleChecks({ rules, sections, sinceMs: since, untilMs: until, facts: { pmPrs: [{ number: 5, body: "고침" }, { number: 6, body: "재발 방지: x" }], plugins: [{ repo: "a/b", name: "codeburn" }], drift: [77], checkProjects: "❌ x / ⚠️ D4 구조 지도: 빠진 모듈 2개" } });
  const ids = bad.violations.map((v) => v.id);
  for (const id of ["R7", "R4", "R9", "R11", "R3"]) assert.ok(ids.includes(id), id);
  assert.match(bad.violations.find((v) => v.id === "R7").why, /#5/);
  assert.doesNotMatch(bad.violations.find((v) => v.id === "R7").why, /#6/);
  assert.match(bad.violations.find((v) => v.id === "R4").why, /codeburn/);
});

test("ruleChecks: 이번 주 점검 기록이 없으면 R1, 플러그인 섹션 칸이 빠지면 R12, 못 읽은 사실은 '확인 못 함', 기한 지난 일정은 안 셈", () => {
  const rules = parseRules(RULES);
  const old = parseReview(REVIEW).filter((s) => s.date === "2026-12-05");
  const r = ruleChecks({ rules, sections: old, sinceMs: since, untilMs: until, facts: {} });
  assert.deepEqual(r.violations.map((v) => v.id), ["R1"]);
  assert.deepEqual(r.unchecked.sort(), ["R11", "R4", "R7", "R9"]);
  const thin = parseReview("## 2026-12-12 플러그인 점검\n### 실험한 것\n- a\n### 추천\n- [대기] b\n");
  const t = ruleChecks({ rules, sections: thin, sinceMs: since, untilMs: until, facts: { pmPrs: [], plugins: [], drift: [], checkProjects: "" } });
  assert.deepEqual(t.violations.map((v) => v.id), ["R12"]);
  assert.match(t.violations[0].why, /통과한 것·탈락/);
  // 기한 2026-12-12가 지난 다음 주 회고: R2(수동)는 원래 안 셈, 기한 있는 자동 지침도 안 셈
  const later = parseRules(RULES.replace("| 수동 |", "| 자동:주간-점검 |"));
  const nx = ruleChecks({ rules: later, sections: [], sinceMs: since + 7 * DAY, untilMs: until + 7 * DAY, facts: { pmPrs: [], plugins: [], drift: [], checkProjects: "" } });
  assert.deepEqual(nx.violations.map((v) => v.id), ["R1"], "R2는 기한이 지나 안 셈");
});

test("ruleChecks: 일요일 지침 준수 점검(R14) — 판정 칸이 없거나 빠진 지침이 있으면 어김, 판정의 '어김'도 센다", () => {
  const rules = parseRules(RULES + "| R14 | 일정 | 매주 지침 준수 점검 | 2026-12-11 | - | 판정 | 자동:준수-점검 |\n");
  const facts = { pmPrs: [], plugins: [], drift: [], checkProjects: "" };
  const none = ruleChecks({ rules, sections: parseReview("## 2026-12-12 점검\n### 지침 어김\n- 없음\n"), sinceMs: since, untilMs: until, facts });
  assert.deepEqual(none.violations.map((v) => v.id), ["R14"]);
  assert.match(none.violations[0].why, /지침 준수.*없음/);
  assert.doesNotMatch(none.violations[0].why, /빠진/, "판정 칸이 없으면 '빠진 지침'이 아니라 '없음'");
  const ids = ["R1", "R2", "R4", "R7", "R9", "R11", "R12", "R14"];
  const all = (skip, extra = "") => "## 2026-12-12 지침 준수 점검\n### 지침 준수\n" + ids.filter((i) => i !== skip).map((i) => `- ${i} 지킴`).join("\n") + "\n" + extra;
  const full = ruleChecks({ rules, sections: parseReview(all("")), sinceMs: since, untilMs: until, facts });
  assert.deepEqual(full.violations, [], "모든 지침을 판정하면 어김 없음");
  const miss = ruleChecks({ rules, sections: parseReview(all("R9")), sinceMs: since, untilMs: until, facts });
  assert.deepEqual(miss.violations.map((v) => v.id), ["R14"]);
  assert.match(miss.violations[0].why, /R9/);
  // 2.232.0 [경계]: 판정한 날(12-12)이나 그 뒤에 받은 지침은 빠져도 되고, 하루 앞에 받은 것은 판정해야 함
  const plus = (date) => ruleChecks({ rules: parseRules(RULES + "| R14 | 일정 | 매주 지침 준수 점검 | 2026-12-11 | - | 판정 | 자동:준수-점검 |\n" + `| R99 | 방식 | 새 지침 | ${date} | - | - | 수동 |\n`), sections: parseReview(all("")), sinceMs: since, untilMs: until, facts }).violations;
  assert.deepEqual(plus("2026-12-13"), []); assert.deepEqual(plus("2026-12-12"), []); assert.match(plus("2026-12-11")[0].why, /R99/);
  const real = (f) => fs.readFileSync(new URL(`../docs/pm/${f}`, import.meta.url), "utf8"), wk = { sinceMs: Date.parse("2026-12-19T16:00:00Z"), untilMs: Date.parse("2026-12-26T16:00:00Z") };
  const r29 = ruleChecks({ rules: parseRules(real("rules.md")).filter((r) => r.date <= "2026-12-22"), sections: parseReview(real("weekly-review.md")).filter((s) => s.date <= "2026-12-22"), ...wk, facts }).violations.find((v) => v.id === "R14");
  assert.doesNotMatch(r29?.why ?? "", /R29/, "실제 기록: 12-22 판정 뒤에 받은 R29");
  // 기한 지난 일정(R2)은 판정에서 빠져도 됨
  const later = ruleChecks({ rules, sections: parseReview(all("R2").replace("2026-12-12", "2026-12-19")), sinceMs: since + 7 * DAY, untilMs: until + 7 * DAY, facts });
  assert.deepEqual(later.violations, []);
  // 판정의 '어김'은 어김으로 센다, 확인 못 함은 세지 않음
  const sec = parseReview(all("", "").replace("- R11 지킴", "- R11 어김: 화면 점검 경고 남음").replace("- R2 지킴", "- R2 확인 못 함: 진행 중"));
  assert.deepEqual(sec[0].verdicts.find((v) => v.id === "R2").verdict, "확인 못 함");
  const bad = ruleChecks({ rules, sections: sec, sinceMs: since, untilMs: until, facts });
  assert.deepEqual(bad.violations.map((v) => v.id), ["R11"]);
  assert.match(bad.violations[0].why, /화면 점검/);
  // 같은 지침을 '지침 어김'에도 적었으면 한 번만
  const both = ruleChecks({ rules, sections: parseReview(all("", "### 지침 어김\n- R11: 화면 점검 경고\n").replace("- R11 지킴", "- R11 어김: 화면")), sinceMs: since, untilMs: until, facts });
  assert.equal(both.violations.filter((v) => v.id === "R11").length, 1);
  // 같은 주에 다시 판정하면 나중 판정이 이긴다(2.62.0): 1차 어김 → 고친 뒤 2차 지킴이면 세지 않음, 반대는 셈
  const fixed = ruleChecks({ rules, sections: parseReview(all("").replace("- R11 지킴", "- R11 어김: 화면") + "\n" + all("").replace("점검", "다시 판정")), sinceMs: since, untilMs: until, facts });
  assert.deepEqual(fixed.violations, [], "고친 뒤 다시 판정해 지킴이면 어김 아님");
  const worse = ruleChecks({ rules, sections: parseReview(all("") + "\n" + all("").replace("- R11 지킴", "- R11 어김: 다시 깨짐")), sinceMs: since, untilMs: until, facts });
  assert.deepEqual(worse.violations.map((v) => v.id), ["R11"]);
  assert.match(worse.violations[0].why, /다시 깨짐/);
  // 날짜가 다른 판정: 섹션이 날짜 내림차순으로 정렬돼도 뒷 날짜 판정이 이긴다(검수 지적)
  const day2 = (s) => s.replace("2026-12-12", "2026-12-13");
  const fixedLater = ruleChecks({ rules, sections: parseReview(all("").replace("- R11 지킴", "- R11 어김: 화면") + "\n" + day2(all(""))), sinceMs: since, untilMs: until + DAY, facts });
  assert.deepEqual(fixedLater.violations, [], "12일 어김 → 13일 지킴이면 어김 아님");
  const brokeLater = ruleChecks({ rules, sections: parseReview(all("") + "\n" + day2(all("").replace("- R11 지킴", "- R11 어김: 13일에 깨짐"))), sinceMs: since, untilMs: until + DAY, facts });
  assert.deepEqual(brokeLater.violations.map((v) => v.id), ["R11"]);
  // 파일에 뒷 날짜를 먼저 적어도 날짜로 판단
  const reversedFile = ruleChecks({ rules, sections: parseReview(day2(all("")) + "\n" + all("").replace("- R11 지킴", "- R11 어김: 12일")), sinceMs: since, untilMs: until + DAY, facts });
  assert.deepEqual(reversedFile.violations, []);
});

test("실제 장부·주간 기록: 지침 준수 섹션마다 판정 줄이 `### 지침 준수` 바로 아래에 모두 있다", () => {
  // 재발 방지: 12/12 1차 판정에서 `### 재발 방지 보충` 제목을 판정 목록 중간에 넣어 R8~R14 판정이 읽히지 않았다.
  const root = new URL("..", import.meta.url);
  const rules = parseRules(fs.readFileSync(new URL(RULES_FILE, root), "utf8"));
  const secs = parseReview(fs.readFileSync(new URL(REVIEW_FILE, root), "utf8")).filter((s) => s.heads.has("지침 준수"));
  assert.ok(secs.length >= 1);
  for (const s of secs) {
    const seen = new Set(s.verdicts.map((v) => v.id));
    // 그 섹션을 쓴 날이나 그 뒤에 받은 지침은 그 섹션에 판정이 없어도 된다(받은 날 당일 섹션은 지침을 받기 전에 썼을 수 있음 — R16과 같은 기준).
    // 재발 방지(12-13): R22~R24를 장부에 더하자 12-12 섹션에 판정이 없다고 실패했다. 주간 판정은 ruleChecks가 그 주 섹션을 합쳐서 본다.
    const miss = rules.filter((r) => !(r.until && r.until < s.date) && !(r.date && r.date >= s.date) && !seen.has(r.id)).map((r) => r.id);
    assert.deepEqual(miss, [], `${s.date} ${s.title}: 판정이 읽히지 않는 지침`);
  }
});

test("실제 주간 기록: R16을 받은 뒤의 플러그인·도구 점검 섹션은 후보 줄마다 세 칸이 있다", () => {
  // 재발 방지(12-13): 플러그인 점검 섹션의 `### 추천` 아래에 플러그인과 무관한 제안 줄을 적어 회고가 R16 어김을 하나 더 셌다(지침 준수 칸엔 'R16 지킴').
  const root = new URL("..", import.meta.url);
  const r16 = parseRules(fs.readFileSync(new URL(RULES_FILE, root), "utf8")).find((r) => r.id === "R16");
  assert.ok(r16?.date);
  const secs = parseReview(fs.readFileSync(new URL(REVIEW_FILE, root), "utf8")).filter((s) => /플러그인|도구 후보|도구 점검/.test(s.title) && s.date > r16.date);
  const bad = secs.flatMap((s) => s.candidates.map((c) => ({ s, c, m: missingWhy(c.text) })).filter((x) => x.m.length).map(({ s, c, m }) => `${s.date} ${c.head} '${c.text.slice(0, 30)}' (${m.join("·")})`));
  assert.deepEqual(bad, [], "후보 칸에 세 칸이 없는 줄(플러그인과 무관한 추천은 후보 칸 밖에 적기)");
});

test("enabledPlugins: 켜진 이름만, 형식이 틀리면 없음", () => {
  assert.deepEqual(enabledPlugins('{"enabledPlugins":{"a@m":true,"b@m":false}}'), ["a@m"]);
  assert.deepEqual(enabledPlugins('{"enabledPlugins":["x"]}'), ["x"]);
  assert.deepEqual(enabledPlugins("{"), []);
  assert.deepEqual(enabledPlugins('{"permissions":{}}'), []);
});

test("ledgerSection: 어김·확인 못 함·반영률을 한 단락으로", () => {
  const s = ledgerSection({ rules: 13, adoption: { date: "2026-12-12", total: 3, done: 1, moving: 1, dropped: 0, waiting: 1, adopted: 2 }, checks: { counted: 6, unchecked: ["R4"], violations: [{ id: "R7", why: "재발 방지 없음 #5" }] } });
  assert.match(s, /지침 13개 \(자동 확인 6개, 이번엔 확인 못 함 R4\) · 어김 1건/);
  assert.match(s, /R7: 재발 방지 없음 #5/);
  assert.match(s, /지난 PM 제안 반영 \(2026-12-12\): 2\/3/);
  assert.match(ledgerSection({ error: "없음" }), /_없음_/);
  assert.equal(ledgerSection(null), "");
});

test("loadPmLedger: 파일·PR·플러그인·호출 파일 차이를 읽어 합친다 (가짜 GitHub)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pmledger-"));
  fs.mkdirSync(path.join(root, "docs/pm"), { recursive: true });
  fs.writeFileSync(path.join(root, RULES_FILE), RULES);
  fs.writeFileSync(path.join(root, REVIEW_FILE), REVIEW);
  const gh = {
    all: async (p) => (p.startsWith("/pulls") ? [
      { number: 9, merged_at: "2026-12-10T00:00:00Z", labels: [{ name: "orch:pm" }], body: "재발 방지: 테스트" },
      { number: 8, merged_at: "2026-12-10T00:00:00Z", labels: [{ name: "orch:pm" }], body: "고침만" },
      { number: 7, merged_at: "2026-12-10T00:00:00Z", labels: [], body: "사람 PR" },
      { number: 6, merged_at: "2026-11-01T00:00:00Z", labels: [{ name: "orch:pm" }], body: "기간 밖" },
      { number: 5, merged_at: null, labels: [{ name: "orch:pm" }], body: "닫힘" },
    ] : [{ number: 40, body: `x ${DRIFT_MARK}` }, { number: 41, body: "다른 설정" }, { number: 42, pull_request: {}, body: DRIFT_MARK }]),
  };
  const ghFor = (repo) => ({ get: async () => (repo === "o/p1" ? { content: Buffer.from('{"enabledPlugins":{"context7@m":true,"x@m":true}}').toString("base64") } : null) });
  const l = await loadPmLedger({ gh, ghFor, registry: { projects: [{ repo: "o/p1" }, { repo: "o/p2" }] }, sinceMs: since, untilMs: until, checkProjects: "", root });
  assert.equal(l.rules, 7);
  const v = Object.fromEntries(l.checks.violations.map((x) => [x.id, x.why]));
  assert.match(v.R7, /#8/);
  assert.doesNotMatch(v.R7, /#9|#7|#6|#5/);
  assert.match(v.R4, /o\/p1 x@m/);
  assert.doesNotMatch(v.R4, /context7/, "설치 허락: context7 은 context7@m 도 허락");
  assert.match(v.R9, /#40/);
  assert.doesNotMatch(v.R9, /#41|#42/);
  assert.equal(l.adoption.total, 3);
  // 장부가 없으면 오류 문구
  const none = await loadPmLedger({ gh, ghFor, registry: {}, sinceMs: since, untilMs: until, root: os.tmpdir() + "/nope-" + Date.now() });
  assert.match(none.error, /지침 장부/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("ruleChecks 2.90.0: 속도-기록·토큰-기록은 [speed] 댓글로 센다", () => {
  const rules = parseRules("| R18 | 방식 | 상황별 속도 | 2026-12-12 | - | 매일 기록 | 자동:속도-기록 |\n| R20 | 방식 | 토큰 | 2026-12-12 | - | 매일 기록 | 자동:토큰-기록 |");
  const run = (speed) => ruleChecks({ rules, sections: [], sinceMs: since, untilMs: until, facts: { speed } });
  assert.deepEqual(run([{ at: "x", tokens: true }]).violations, []);
  assert.deepEqual(run([{ at: "x", tokens: false }]).violations.map((v) => v.id), ["R20"]);
  assert.deepEqual(run([]).violations.map((v) => v.id), ["R18", "R20"]);
  assert.deepEqual(run(undefined).unchecked, ["R18", "R20"]);
});

// 2.93.1: R16(후보 보고 양식)·R17(플러그인 없이 화면 확인)·수동 지침 표시
const R1617 = `| R15 | 방식 | 긍정적으로 평가 | 2026-12-12 | - | 시험장 비교 | 수동 |
| R16 | 방식 | "뭘봤고, 왜봤고, 왜 채택/별로" | 2026-12-12 | - | 후보마다 세 칸 | 자동:보고-이유 |
| R17 | 방식 | "지시만넣기"(플러그인 없이) | 2026-12-12 | - | 지시만 | 자동:화면-지시 |`;
const since2 = since + 7 * DAY, until2 = until + 7 * DAY;   // 12-13 01:00 ~ 12-20 01:00 KST (지침 받은 다음 주)
const FULL = { pmPrs: [], plugins: [], drift: [], checkProjects: "", pluginSetup: [], screen: { count: 0, prs: [] } };

test("R16 보고-이유: 후보마다 뭘 봤나·왜 봤나·왜 채택/별로 — 통과·어김·해당 없음", () => {
  const rules = parseRules(R1617);
  const run = (text, facts = FULL) => ruleChecks({ rules, sections: parseReview(text), sinceMs: since2, untilMs: until2, facts });
  // 통과: 한 줄로 쓰거나, 후보 아래 들여 쓴 줄로 써도 된다. `없음` 줄은 후보가 아님.
  const good = `## 2026-12-19 플러그인 점검
### 실험한 것
- 시험장에서 같은 일 비교
### 통과한 것
- 없음. 나아진 것 없음
### 추천
- [대기] context7: 뭘 봤나: 문서 찾기 실패 수 · 왜 봤나: 사용법 착오가 있었음 · 왜 채택: 실패 3→0
### 탈락
- Serena
  - 뭘 봤나: 타입 오류 실패 수
  - 왜 봤나: 코드 찾기가 느렸음
  - 왜 별로: 시험장 비교에서 시간 차이 없음
`;
  const ok = run(good);
  assert.deepEqual(ok.violations, []);
  assert.deepEqual(ok.na, []);
  assert.deepEqual(parseReview(good)[0].candidates.map((c) => c.head), ["추천", "탈락"]);
  // 어김: 한 칸이라도 빠진 후보를 이름과 빠진 칸으로 알려 준다.
  const bad = run(good.replace("  - 왜 봤나: 코드 찾기가 느렸음\n", "") + "\n### 탈락 (더)\n- Codeburn: 비용 도구\n");
  assert.deepEqual(bad.violations.map((v) => v.id), ["R16"]);
  assert.match(bad.violations[0].why, /Serena'\(왜 봤나\)/);
  assert.match(bad.violations[0].why, /Codeburn'\(뭘 봤나·왜 봤나·왜 채택\/별로\)/);
  assert.match(bad.violations[0].why, /3개 중 2개/);
  // 해당 없음: 이번 주 후보 보고가 없거나(다른 섹션뿐), 받은 날 당일 보고뿐이면 실패가 아니라 해당 없음.
  for (const text of ["## 2026-12-19 지침 준수\n### 지침 어김\n- 없음\n", "## 2026-12-19 플러그인 점검\n### 통과한 것\n- 없음\n", ""]) {
    const r = run(text);
    assert.deepEqual(r.violations, [], text);
    assert.deepEqual(r.na.map((x) => x.id), ["R16"], text);
  }
  const sameDay = ruleChecks({ rules, sections: parseReview(REVIEW), sinceMs: since, untilMs: until, facts: FULL });
  assert.ok(!sameDay.violations.some((v) => v.id === "R16"), "지침 받은 날(12-12) 보고는 세지 않음");
  assert.deepEqual(sameDay.na.map((x) => x.id), ["R16"]);
  assert.match(ledgerSection({ rules: 3, adoption: null, checks: run("") }), /R16 해당 없음: 이번 주 플러그인·도구 후보 보고 없음/);
  assert.deepEqual(missingWhy("뭘봤나 왜봤나 왜 별로"), []);
});

test("R17 화면-지시: 플러그인 설정·설치가 있으면 어김, 화면 확인 경고 수는 숫자로, 못 읽으면 확인 못 함", () => {
  const rules = parseRules(R1617);
  const run = (facts, sections = []) => ruleChecks({ rules, sections, sinceMs: since2, untilMs: until2, facts: { ...FULL, ...facts } });
  const ok = run({ screen: { count: 2, prs: ["Quant-Auto-Trade#470", "ai-teaching#290"] } });
  assert.deepEqual(ok.violations, []);
  assert.match(ok.info.find((x) => x.id === "R17").text, /화면 확인 경고.*2건 — Quant-Auto-Trade#470, ai-teaching#290/);
  const bad = run({ pluginSetup: [{ repo: "o/p", file: ".claude/settings.json", what: "enabledPlugins: playwright@m" }, { repo: "o/hub", file: ".github/workflows/w.yml", what: "plugins: playwright" }] });
  assert.deepEqual(bad.violations.map((v) => v.id), ["R17"]);
  assert.match(bad.violations[0].why, /o\/p \.claude\/settings\.json\(enabledPlugins: playwright@m\).*o\/hub/);
  // 사용자가 나중에 설치 허락한 이름은 R4처럼 빼 준다
  const allowed = run({ pluginSetup: [{ repo: "o/p", file: ".claude/settings.json", what: "enabledPlugins: playwright@m" }] }, parseReview("## 2026-12-19 허락\n- 설치 허락: playwright\n"));
  assert.deepEqual(allowed.violations, []);
  // 검수 지적: 워크플로 `plugins: |` 블록으로 설치한 것도 이름으로 허락을 맞춰 본다(허락 안 된 이름은 그대로 어김).
  const wfSetup = pluginInstalls("with:\n  plugins: |\n    playwright@official\n    other@m\n").map((what) => ({ repo: "o/hub", file: ".github/workflows/w.yml", what }));
  const partly = run({ pluginSetup: wfSetup }, parseReview("## 2026-12-19 허락\n- 설치 허락: playwright\n"));
  assert.deepEqual(partly.violations.map((v) => v.id), ["R17"]);
  assert.match(partly.violations[0].why, /plugins: other@m/);
  assert.doesNotMatch(partly.violations[0].why, /playwright/);
  const both = run({ pluginSetup: wfSetup }, parseReview("## 2026-12-19 허락\n- 설치 허락: playwright, other@m\n"));
  assert.deepEqual(both.violations, []);
  // 못 읽음: 플러그인 설정을 못 읽으면 확인 못 함, 경고 수를 못 읽으면 그렇다고 적음
  const blind = run({ pluginSetup: undefined, screen: undefined });
  assert.deepEqual(blind.unchecked, ["R17"]);
  assert.match(blind.info[0].text, /읽지 못함/);
});

test("R17 pluginSettings·pluginInstalls: 설정의 켜진 플러그인·마켓, 워크플로의 설치 줄(주석 제외)", () => {
  assert.deepEqual(pluginSettings('{"enabledPlugins":{"a@m":true,"b@m":false},"extraKnownMarketplaces":{"m":{"source":{}}}}'), ["enabledPlugins: a@m", "extraKnownMarketplaces: m"]);
  assert.deepEqual(pluginSettings('{"permissions":{}}'), []);
  assert.deepEqual(pluginSettings("{"), []);
  const wf = `jobs:\n  x:\n    steps:\n      # plugins: 쓰지 않음\n      - uses: anthropics/claude-code-action@v1\n        with:\n          plugins: "playwright@claude-plugins"\n          plugin_marketplaces: "https://example.invalid/m.git"\n      - run: claude plugin install foo@bar\n      - run: echo /plugin marketplace add x\n      - run: npx playwright test\n`;
  assert.deepEqual(pluginInstalls(wf), ["plugins: playwright@claude-plugins", "plugin_marketplaces: https://example.invalid/m.git", "plugin install: foo@bar", "- run: echo /plugin marketplace add x"]);
  // 검수 지적: `plugins: |` 블록·목록·쉼표 값에서도 이름을 하나씩 뽑는다. 값이 비면 설치가 아니라 세지 않음.
  assert.deepEqual(pluginInstalls("with:\n  plugins: |\n    playwright@official\n    # 주석\n    context7@m\n  prompt: x\n"), ["plugins: playwright@official", "plugins: context7@m"]);
  assert.deepEqual(pluginInstalls("with:\n  plugins: >-\n    a@m, b@m\n"), ["plugins: a@m", "plugins: b@m"]);
  assert.deepEqual(pluginInstalls("with:\n  plugins:\n    - a@m\n  prompt: x\n"), ["plugins: a@m"]);
  assert.deepEqual(pluginInstalls('with:\n  plugins: ""\n  prompt: x\n'), []);
  assert.deepEqual(pluginInstalls("steps:\n  - run: npx playwright test\n  # claude plugin install x\n"), []);
});

test("실제 허브 워크플로·설정: R17 — 플러그인 설정·설치 줄이 없다", () => {
  // 재발 방지: 사용자 결정 2026-12-12 "지시만넣기"(플러그인 없이). 허브 워크플로에 플러그인 설치가 들어오면 여기서 먼저 막힌다.
  const root = new URL("..", import.meta.url);
  const dir = new URL(".github/workflows/", root);
  const hits = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).flatMap((f) => pluginInstalls(fs.readFileSync(new URL(f, dir), "utf8")).map((l) => `${f}: ${l}`));
  assert.deepEqual(hits, []);
  const settings = new URL(".claude/settings.json", root);
  if (fs.existsSync(settings)) assert.deepEqual(pluginSettings(fs.readFileSync(settings, "utf8")), []);
});

test("수동 지침(R15 등)은 조용히 빠지지 않고 '수동 확인'으로 보고서에 적힌다", () => {
  const rules = parseRules(RULES + R1617);
  const r = ruleChecks({ rules, sections: [], sinceMs: since, untilMs: until, facts: FULL });
  assert.deepEqual(r.manual, ["R2", "R15"]);
  const later = ruleChecks({ rules, sections: [], sinceMs: since2, untilMs: until2, facts: FULL });
  assert.deepEqual(later.manual, ["R15"], "기한 지난 수동 일정(R2)은 빠짐");
  const text = ledgerSection({ rules: rules.length, adoption: null, checks: r });
  assert.match(text, /수동 확인.*PM이 판정\): R2, R15/);
  assert.match(text, /R17: 이번 주 화면 확인 경고/);
});

test("loadPmLedger 2.93.1: 허브·프로젝트 설정·워크플로의 플러그인과 기간 안 화면 확인 경고 PR을 읽는다 (가짜 GitHub)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pmledger-"));
  fs.mkdirSync(path.join(root, "docs/pm"), { recursive: true });
  fs.writeFileSync(path.join(root, RULES_FILE), RULES + R1617);
  fs.writeFileSync(path.join(root, REVIEW_FILE), REVIEW);
  const b64 = (t) => Buffer.from(t).toString("base64");
  const gh = { all: async () => [] };
  const calls = [];
  const ghFor = (repo) => ({
    get: async (p) => {
      calls.push(`${repo} ${p}`);
      if (p === "/contents/.claude/settings.json") return repo === "o/hub" ? { content: b64('{"enabledPlugins":{"pw@m":true}}') } : null;
      if (p === "/contents/.github/workflows") return repo === "o/p1" ? [{ name: "a.yml" }, { name: "notes.txt" }] : null;
      if (p.startsWith("/contents/.github/workflows/")) return { content: b64("with:\n  plugins: pw@m\n") };
      if (p.startsWith("/pulls")) return repo === "o/p1" ? [
        { number: 4, created_at: "2026-12-10T00:00:00Z", body: `PM PR: 엔진이 \`${SCREEN_HEADING}\`를 붙여요` },
        { number: 3, created_at: "2026-12-10T00:00:00Z", body: `<!-- orch-run:12:2 -->\n요약\n\n${SCREEN_HEADING}\n- 화면 안 열음` },
        { number: 2, created_at: "2026-12-09T00:00:00Z", body: "경고 없음" },
        { number: 1, created_at: "2026-11-01T00:00:00Z", body: SCREEN_HEADING },
      ] : [];
      return null;
    },
  });
  const l = await loadPmLedger({ gh, ghFor, registry: { hub: "o/hub", projects: [{ repo: "o/hub" }, { repo: "o/p1" }] }, sinceMs: since, untilMs: until, checkProjects: "", root });
  const v = Object.fromEntries(l.checks.violations.map((x) => [x.id, x.why]));
  assert.match(v.R17, /o\/hub \.claude\/settings\.json\(enabledPlugins: pw@m\)/);
  assert.match(v.R17, /o\/p1 \.github\/workflows\/a\.yml\(plugins: pw@m\)/);
  assert.ok(!calls.some((c) => c.includes("notes.txt")), "yml만 읽음");
  assert.equal(calls.filter((c) => c === "o/hub /contents/.claude/settings.json").length, 1, "허브는 목록에 두 번 있어도 한 번만");
  assert.match(l.checks.info.find((x) => x.id === "R17").text, /1건 — p1#3/);
  assert.deepEqual(l.checks.manual, ["R2", "R15"]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("R17 screenWarnedStepPr: 엔진 스텝 PR의 실제 경고 제목 줄만 센다(글 속 인용·스텝 표시 없는 PR은 아님)", () => {
  const step = "<!-- orch-run:7:3 -->\nRun #7 · Step 3/4: **화면**\n\n요약";
  assert.equal(screenWarnedStepPr(`${step}\n\n${SCREEN_HEADING}\n- 화면 안 열음`), true);
  assert.equal(screenWarnedStepPr(`${step}\r\n\r\n${SCREEN_HEADING}\r\n- 화면 안 열음`), true);
  assert.equal(screenWarnedStepPr(`${step}\n\n엔진은 \`${SCREEN_HEADING}\`를 붙인다`), false, "줄 가운데 인용");
  assert.equal(screenWarnedStepPr(`PM PR\n\n${SCREEN_HEADING}\n- x`), false, "스텝 PR 표시 없음");
  assert.equal(screenWarnedStepPr(step), false);
  assert.equal(screenWarnedStepPr(null), false);
});

test("전체 점검 기준(12-13): R23은 12항목, 9~12는 실제로 돌린 결과로만 통과, R24 일요일 점검도 9~12를 돈다", () => {
  const text = fs.readFileSync(new URL("../docs/pm/rules.md", import.meta.url), "utf8");
  const r23 = text.split("\n").find((l) => l.startsWith("| R23 |")) ?? "";
  const r24 = text.split("\n").find((l) => l.startsWith("| R24 |")) ?? "";
  for (const item of ["1 엔진 버전", "2 재발 방지", "3 검수 무시", "4 멈춤", "5 예약", "6 진행 중 계획", "7 더 좋아질 점", "8 근본 해결", "9 실제로 돌려 보기", "10 병목 찾기", "11 모든 코드 돌리기", "12 스위치·화면"]) {
    assert.ok(r23.includes(item), `R23에 '${item}'`);
  }
  assert.match(r23, /9~12는 실제로 돌려 본 결과로만/);
  assert.match(r23, /다섯 저장소/);
  assert.match(r24, /9~12번/);
});
