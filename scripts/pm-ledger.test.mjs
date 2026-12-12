import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseRules, parseReview, reviewAdoption, ruleChecks, enabledPlugins, ledgerSection, loadPmLedger, DRIFT_MARK, RULES_FILE, REVIEW_FILE } from "./pm-ledger.mjs";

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
    const miss = rules.filter((r) => !(r.until && r.until < s.date) && !seen.has(r.id)).map((r) => r.id);
    assert.deepEqual(miss, [], `${s.date} ${s.title}: 판정이 읽히지 않는 지침`);
  }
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
