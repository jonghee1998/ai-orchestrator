import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { cardState, isCard, parseCardRun } from "./card";
import { nowText, parseFigure, stepName, usageText } from "./figure";

const body = "### 무엇을\n테두리\n\n### 지금 → 바뀐 뒤\n- 회색 → 파랑\n";
const say = (state: object, login = "o") => ({ body: `<!-- orch-card ${JSON.stringify(state)} -->\n- 시작`, user: { login } });
const issue = (labels: string[], state = "open", b = body) => ({ number: 7, html_url: "u", title: "[카드] 테두리", body: b, state, labels: labels.map((name) => ({ name })), user: { login: "o" } });
const run = (labels: string[], state: object | null, open = "open") => parseCardRun("o/r", issue(labels, open), state ? [say(state)] : [], 1000)!;

type Sample = { now: number; issue: { title: string; body: string; state: string; labels: { name: string }[] }; comments: { body: string; user: { login: string } }[] };
// 엔진이 실제로 쓴 댓글과 라벨(scripts/card-samples.mjs가 받아 적고, 자동 검사가 지금 엔진과 견준다).
const SAMPLES = JSON.parse(fs.readFileSync("scripts/card-samples.json", "utf8")) as Record<string, Sample>;
const seen = (name: string) => { const s = SAMPLES[name]; return parseCardRun("o/r", { ...s.issue, number: 7, html_url: "u", user: { login: "o" } }, s.comments, s.now)!; };

test("엔진이 내는 상태마다 화면에 보이는 것", () => {
  // [상태, 이름표, 사용자가 할 일이 있나, 승인으로 시작하나, 멈춘 까닭]
  const want: Record<string, [string, string, boolean, boolean, string | null]> = {
    "시작 안 함": ["waiting", "승인 대기", false, true, null],
    "시작 시킴": ["waiting", "시작 전", false, false, null],
    "잠겨서 시작 못 함": ["waiting", "대기 · 시작 전", false, false, "이번 주 사용량 60%가 잠금 60%에 닿아 새 일을 시작하지 않아요"],
    "꺼져서 시작 못 함": ["waiting", "대기 · 시작 전", false, false, "상황판에서 쓸 모델을 모두 껐어요"],
    "만드는 중": ["implementing", "구현 중", false, false, null],
    "검수 중": ["reviewing", "검수 중", false, false, null],
    "마무리 중": ["finalizing", "최종 확인 중", false, false, null],
    "두 번째로 고치는 중": ["fixing", "수정 중", false, false, null],
    "한도를 기다림": ["implementing", "대기 · 구현 중", false, false, "Claude 사용량 한도"],
    "물음 card": ["waiting", "카드 고칠 곳 확인", true, false, null],
    "물음 before": ["waiting", "시작 전 확인", true, false, null],
    "물음 stop": ["blocked", "답을 기다림", true, false, null],
    "물음 rise": ["blocked", "일이 커져 확인", true, false, null],
    "물음 stuck": ["blocked", "나아지지 않아 멈춤", true, false, null],
    "물음 big": ["blocked", "더 할지 확인", true, false, null],
    "물음 final 사진": ["finalizing", "사진 확인 대기", true, false, null],
    "물음 final 위험": ["finalizing", "합치기 확인 대기", true, false, null],
    "물음에 답함": ["waiting", "답을 받음", false, false, null],
    "사진에 답함": ["finalizing", "답을 받음", false, false, null],
    "사용자가 멈춤": ["blocked", "사용자가 멈춤", true, false, null],
    "멈춤을 떼기만 함": ["waiting", "멈춘 뒤 시작 안 함", false, true, null],
    "취소함": ["cancelled", "취소", false, false, null],
    "끝남": ["done", "완료", false, false, null],
  };
  const got = Object.fromEntries(Object.keys(SAMPLES).map((k) => { const r = seen(k); return [k, [r.status, r.statusLabel, r.needsUser, !!r.approve, r.held]]; }));
  assert.deepEqual(got, want);
});

test("여쭌 것은 무엇을 기다리는지 한 줄로 보이고, 라벨을 붙이라는 글은 없다", () => {
  const all = Object.keys(SAMPLES).map(seen);
  const asks = Object.keys(SAMPLES).filter((k) => k.startsWith("물음 ")).map(seen);
  assert.equal(new Set(asks.map((r) => r.reason)).size, 8, "물음마다 다른 까닭");
  assert.ok(asks.every((r) => r.reason && r.next === "채팅에서 답하면 이어서 진행"));
  assert.match(seen("물음 stop").reason!, /어느 색으로 할까요/);
  assert.equal(seen("사용자가 멈춤").next, "채팅에서 다시 하라고 하면 이어서 진행");
  for (const r of all) assert.doesNotMatch([r.statusLabel, r.reason, r.next, r.held].join(" "), /orch:|라벨/, r.statusLabel);
  assert.equal(seen("두 번째로 고치는 중").retries, 2);
});

test("엔진이 모르는 이름을 내면 다른 상태인 척하지 않는다", () => {
  assert.equal(run(["orch:human"], { phase: "ask", ask: { kind: "photo" } }).statusLabel, "모르는 상태 photo");
  assert.equal(run(["orch:run"], { phase: "plan" }).statusLabel, "모르는 상태 plan");
  assert.equal(run(["orch:run"], null).status, "waiting", "상태 댓글이 없으면 아직 시작 전");
});

test("소유자가 아닌 댓글과 옛 계획은 읽지 않는다", () => {
  assert.equal(cardState([say({ phase: "done" }, "x")], "o"), null);
  assert.equal(cardState([say({ phase: "make" }), { body: "<!-- orch-card {깨짐 -->", user: { login: "o" } }], "o")?.phase, "make");
  assert.equal(isCard({ body: "```json\n{}\n```" }), false);
  assert.equal(parseCardRun("o/r", issue([], "open", "계획"), []), null);
  assert.equal(parseCardRun("o/r", { ...issue([]), user: { login: "x" } }, []), null, "공개 저장소라 남이 연 같은 모양의 Issue도 온다");
});

test("승인: 시작을 시키지 않은 카드에만 값이 있고, 카드 글이 바뀌면 값도 바뀐다", () => {
  const a = run([], null).approve;
  assert.match(a!, /^[0-9a-f]{16}$/);
  assert.notEqual(parseCardRun("o/r", issue([], "open", `${body}\n더함`), [])!.approve, a);
  for (const r of [run(["orch:go"], null), run(["orch:human"], null), run([], null, "closed")]) assert.equal(r.approve, undefined);
});

const NOW = 10_000_000, ago = (min: number) => NOW - min * 60_000;
const at = (labels: string[], state: object | null, b = body) => parseCardRun("o/r", issue(labels, "open", b), state ? [say(state)] : [], NOW)!;

test("구현 시작 8분, $1.10: 유형 화면·동작, 지금 단계 make, 걸린 분 8, 비용 1.1, 기록은 마지막 5줄", () => {
  const log = ["만들기 시작", "가", "나", "다", "라", "마", "바"];
  const r = at(["orch:run"], { phase: "make", round: 1, t0: ago(8), waited: 0, cost: 1.1, answers: { see: true, do: true, store: false, risk: false }, log });
  assert.deepEqual([r.show, r.at, r.kinds, r.minutes, r.cost, r.retries], ["work", "make", ["see", "do"], 8, 1.1, 0]);
  assert.deepEqual(r.log, log.slice(-5));
  // 상태에 answers가 없으면 카드 본문의 네 답(보이는 것 예 · 하는 일 아니오 …)
  assert.deepEqual(at(["orch:run"], { phase: "make", t0: ago(1), log: [] }, SAMPLES["만드는 중"].issue.body).kinds, ["see"]);
  assert.equal(at(["orch:run"], { phase: "make", t0: ago(1), log: [] }, "### 지금 → 바뀐 뒤\n- 가 → 나").kinds, null, "네 답을 읽을 수 없으면 유형을 모른다");
  // 걸린 분: 물은 때까지만 세고(ask.at), 기다린 시간(waited)은 뺀다
  const asked = at([], { phase: "ask", t0: ago(30), waited: 5 * 60_000, ask: { kind: "stop", at: ago(10) }, log: [] });
  assert.equal(asked.minutes, 15);
  assert.equal(at(["orch:run"], { phase: "make", cost: 0 }).minutes, null, "시작 때를 모르면 분을 만들지 않는다");
});

test("사진 확인을 기다리는 작업: 병합 승인 단계에서 답 필요, 물은 것과 이어갈 길이 있다. 시작 전은 분·비용이 없다", () => {
  const photo = seen("물음 final 사진");
  assert.deepEqual([photo.show, photo.at, photo.reason, photo.next], ["ask", "final", "바뀐 화면 사진을 보고 합칠지 여쭤요", "채팅에서 답하면 이어서 진행"]);
  // 그 밖의 상태가 어느 단계에서 어떤 모양인가: [모양, 그림의 단계, 분이 있나]
  const want: Record<string, [string, string | null, boolean]> = {
    "시작 안 함": ["approve", "check", false], "시작 시킴": ["queue", "check", false], "잠겨서 시작 못 함": ["queue", "check", false],
    "만드는 중": ["work", "make", true], "검수 중": ["work", "review", true], "마무리 중": ["work", "merge", true], "두 번째로 고치는 중": ["work", "make", true],
    "한도를 기다림": ["limit", "make", true], "사용자가 멈춤": ["stop", "make", true],
    "물음 card": ["ask", "check", true], "물음 before": ["ask", "before", true], "물음 stop": ["ask", "make", true], "물음 rise": ["ask", "make", true],
    "물음 stuck": ["ask", "make", true], "물음 big": ["ask", "make", true], "물음 final 위험": ["ask", "final", true], "물음에 답함": ["got", "make", true],
  };
  const got = Object.fromEntries(Object.keys(want).map((k) => { const r = seen(k); return [k, [r.show, r.at, r.minutes !== null]]; }));
  assert.deepEqual(got, want);
  assert.equal(seen("시작 시킴").cost, null);
  assert.deepEqual([run(["orch:run"], { phase: "plan" }).show, run(["orch:run"], { phase: "plan" }).at], ["unknown", null]);
});

test("시안에 없는 상태의 글: 한도 기다림·멈춤은 '· 단계', 시작 전은 분·비용 없음, 모르는 상태는 상태 글, 비용이 0이면 분만", () => {
  const f = parseFigure(fs.readFileSync("scripts/screens/figure.json", "utf8"));
  const text = (name: string) => { const r = seen(name); return [nowText(r, stepName(f, r.at)), usageText(r)]; };
  assert.deepEqual(text("한도를 기다림"), ["한도 기다림 · 구현", "6분"]);
  assert.deepEqual(text("사용자가 멈춤"), ["멈춤 · 구현", "7분"]);
  assert.deepEqual(text("시작 안 함"), ["승인 대기", null]);
  assert.deepEqual(text("시작 시킴"), ["차례 기다림", null]);
  assert.deepEqual(text("물음 final 사진"), ["답 필요 · 병합 승인", "6분"]);
  const odd = run(["orch:run"], { phase: "plan" });
  assert.deepEqual([nowText(odd, null), usageText(odd)], ["모르는 상태 plan", null]);
  assert.deepEqual([usageText({ show: "work", minutes: 8.2, cost: 1.1 }), usageText({ show: "work", minutes: null, cost: 0 }), nowText({ show: "limit", statusLabel: "x" }, null)], ["8분 · $1.10", "확인하지 못했어요", "한도 기다림"]);
});
