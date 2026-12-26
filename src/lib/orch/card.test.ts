import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { cardState, isCard, parseCardRun, pastRun } from "./card";
import past from "./past-plans.json";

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

test("지난 계획은 뽑아 둔 파일에서만 읽는다: 끝난 것만, 로드맵 단계와 함께", () => {
  const url = "https://github.com/x", repo = "jonghee1998/ai-teaching";
  const p = pastRun(repo, { number: 347, html_url: url })!;
  assert.deepEqual([p.status, p.phase, p.url, p.needsUser], ["done", "7", url, false]);
  assert.deepEqual([pastRun(repo, { number: 1, html_url: url }), pastRun("o/r", { number: 347, html_url: url })], [null, null]);
  const stopped = past["jonghee1998/Quant-Auto-Trade"].find((x) => x.status === "cancelled")!;
  assert.equal(pastRun("jonghee1998/Quant-Auto-Trade", { number: stopped.number, html_url: url }), null);
});
