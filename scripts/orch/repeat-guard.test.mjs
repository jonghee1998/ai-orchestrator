// 반복 중단 알림(2.25.0). 2026-12-06~10 퀀트에서 계획 10개가 같은 이유로 하나씩 멈춘 것을 아무도 몰랐던 일의 재발 방지.
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "./core.mjs";
import { TIMERS } from "./reconcile.mjs";
import { reasonKey, blockRecords, repeatsOf, openAlert, mergeItems, alertBody, readAlertData, nextBlocks, ALERT_LABEL, ALERT_MARK } from "./repeat-guard.mjs";
import { gate } from "./plan-next.mjs";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const issue = (n, st, extra = {}) => ({ number: n, state: "open", labels: [], body: `계획\n${C.stateMarker({ v: 1, ...st })}`, ...extra });

test("같은 원인이면 PR·스텝 번호·주소·커밋이 달라도 같은 열쇠, 다른 원인은 다른 열쇠", () => {
  const a = reasonKey("Claude 대체 검수가 판정을 내지 못했습니다 (PR #363, Step 4) https://github.com/x/y/actions/runs/123");
  const b = reasonKey("Claude 대체 검수가 판정을 내지 못했습니다 (PR #410, Step 1) https://github.com/x/y/actions/runs/999 abc1234def");
  assert.equal(a, b);
  assert.notEqual(a, reasonKey("2회 연속 실패: CI 실패: test"));
  assert.equal(reasonKey(""), "");
});

test("퀀트 12월 재현: 다른 계획이 같은 이유로 24시간 안에 두 번 멈추면 반복, 창 밖이면 아님", () => {
  const key = reasonKey("Claude 대체 검수가 판정을 내지 못했습니다.");
  const recs = blockRecords([
    issue(361, { status: "blocked", blocks: [{ key, at: ago(60) }] }),
    issue(368, { status: "blocked", reason: "Claude 대체 검수가 판정을 내지 못했습니다.", blockedAt: ago(TIMERS.repeatWindowMin + 30) }),   // 예전 run(blocks 없음)
    issue(400, { status: "blocked", blocks: [{ key: reasonKey("다른 이유"), at: ago(5) }] }),
    { number: 500, pull_request: {}, body: C.stateMarker({ v: 1, blocks: [{ key, at: ago(1) }] }) },   // PR은 run이 아님
  ]);
  assert.equal(repeatsOf(recs, key, NOW).length, 1, "창 안에는 #361 하나뿐");
  const now2 = [...recs, { n: 372, key, at: ago(0) }];
  assert.deepEqual(repeatsOf(now2, key, NOW).map((r) => r.n).sort(), [361, 372], "두 번째 중단 → 반복");
  assert.equal(repeatsOf(recs, key, NOW + (TIMERS.repeatWindowMin) * 60000).length, 0, "24시간이 지나면 반복 아님");
  assert.equal(repeatsOf(recs, "", NOW).length, 0);
});

test("같은 run이 같은 이유로 두 번 멈춰도 반복(최근 기록은 5개까지)", () => {
  let st = {};
  for (let i = 0; i < 7; i++) st = { blocks: nextBlocks(st, "k", ago(10 - i)) };
  assert.equal(st.blocks.length, 5);
  assert.equal(repeatsOf(blockRecords([issue(9, st)]), "k", NOW).length, 5);
});

test("열린 orch:alert만 계획을 멈춘다(닫힌 것·PR·다른 라벨은 아님)", () => {
  assert.equal(openAlert([{ number: 1, labels: [{ name: ALERT_LABEL }] }])?.number, 1);
  assert.equal(openAlert([{ number: 1, labels: [ALERT_LABEL] }])?.number, 1);
  assert.equal(openAlert([{ number: 1, state: "closed", labels: [{ name: ALERT_LABEL }] }]), null);
  assert.equal(openAlert([{ number: 1, pull_request: {}, labels: [{ name: ALERT_LABEL }] }]), null);
  assert.equal(openAlert([{ number: 1, labels: [{ name: "orch:setup" }] }]), null);
});

test("plan-next: 반복 알림이 열려 있으면 새 계획을 쓰지 않고, 닫히면 다시 씀", () => {
  const alert = { number: 7, state: "open", title: "[알림] 같은 이유로 또 멈춤", labels: [{ name: ALERT_LABEL }] };
  const held = gate({ auto: true, issues: [alert], human: null, mainSha: "m", nowMs: NOW, phases: [{ id: "1" }] });
  assert.equal(held.skip, true);
  assert.match(held.reason, /반복.*#7/);
  assert.equal(gate({ auto: true, issues: [{ ...alert, state: "closed" }], human: null, mainSha: "m", nowMs: NOW, phases: [{ id: "1" }] }).skip, false);
});

test("알림 본문: 주인 멘션, 같은 이유는 한 줄로 run 번호를 모음, 닫으면 다시 시작한다는 안내", () => {
  let items = mergeItems([], { key: "k", reason: "판정 못 함", runs: [361, 368], at: ago(5) });
  items = mergeItems(items, { key: "k", reason: "판정 못 함", runs: [372, 368], at: ago(1) });
  items = mergeItems(items, { key: "j", reason: "다른 이유", runs: [9, 10], at: ago(0) });
  const body = alertBody({ owner: "jonghee1998", repo: "o/r", items });
  assert.ok(body.startsWith(ALERT_MARK));
  assert.match(body, /@jonghee1998/);
  assert.match(body, /\*\*판정 못 함\*\* — #361, #368, #372/);
  assert.match(body, /\*\*다른 이유\*\* — #9, #10/);
  assert.match(body, /닫으면/);
  assert.deepEqual(readAlertData(body).items.map((x) => x.key), ["k", "j"]);
  assert.deepEqual(readAlertData("엉뚱한 본문").items, []);
});
