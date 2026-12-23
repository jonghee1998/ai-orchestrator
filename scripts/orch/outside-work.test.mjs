// 2.204.0: 엔진 밖 작업 알림을 언제 닫나(순수 판단). 실제 순찰 흐름은 flow.test "순찰 G11".
import test from "node:test";
import assert from "node:assert/strict";
import { noticeSettled, outsideBody } from "./outside-work.mjs";
import { TIMERS } from "./reconcile.mjs";

const NOW = Date.parse("2026-12-23T06:40:00Z");
const at = (min) => new Date(NOW - min * 60_000).toISOString();
const notice = (min) => ({ body: outsideBody(["- #562 21차 확인 — 갈래 `a` · 반영됨", "- #560 21차 결과 — 갈래 `b` · 열림"]), updated_at: at(min) });
const closed = (n) => ({ number: n, state: "closed" });

test("2.204.0 [경계] 엔진 밖 알림: 적힌 PR이 모두 닫히고 딱 3일이 되면 닫고, 1분 모자라면 둠", () => {
  assert.equal(noticeSettled(notice(TIMERS.outsideCloseMin), [closed(562), closed(560)], NOW), true);
  assert.equal(noticeSettled(notice(TIMERS.outsideCloseMin - 1), [closed(562), closed(560)], NOW), false);
});

test("2.204.0 [실패·없음·빈 값] 엔진 밖 알림: PR 하나를 못 읽었거나 열려 있거나 적힌 번호·시각이 없으면 닫지 않음", () => {
  const old = notice(99999);
  assert.equal(noticeSettled(old, [closed(562), null], NOW), false);
  assert.equal(noticeSettled(old, [closed(562), { number: 560, state: "open" }], NOW), false);
  const cut = (min) => ({ ...closed(560), closed_at: new Date(NOW - min * 60_000).toISOString() });
  assert.equal(noticeSettled(old, [closed(562), cut(TIMERS.outsideWindowMin - 1)], NOW), false, "순찰 창 안에 닫힌 PR은 새 알림으로 다시 적힘");
  assert.equal(noticeSettled(old, [closed(562), cut(TIMERS.outsideWindowMin)], NOW), true);
  for (const prs of [[], null, undefined]) assert.equal(noticeSettled(old, prs, NOW), false);
  for (const i of [null, {}, { body: "번호 없음", updated_at: at(99999) }, { ...old, updated_at: undefined }, { ...old, updated_at: "깨짐" }]) assert.equal(noticeSettled(i, [closed(562), closed(560)], NOW), false);
});
