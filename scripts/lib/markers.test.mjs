import test from "node:test";
import assert from "node:assert/strict";
import { isActionsBot, lastMarker, readMarker, replaceMarker, writeMarker } from "./markers.mjs";
import { isoTime, kst, kstDate, kstDay, kstHour } from "./time.mjs";

const NASTY = "끝 --> 다시 <!-- orch-speed:v1 {} --> \"'`\\ \n\u2028 😀 $& $1 }", BOT = { id: 41898282, type: "Bot" };
test("표식: 어려운 글도 주석이 일찍 끝나지 않고 그대로 돌아온다", () => {
  const m = writeMarker("speed", { v: 1, t: NASTY });
  assert.equal(m.indexOf("-->"), m.length - 3); assert.deepEqual(readMarker(`앞\n${m}\n뒤`, "speed"), { v: 1, t: NASTY });
  assert.deepEqual(readMarker(replaceMarker(`앞 ${m} 뒤`, "speed", { v: 2, t: NASTY }), "speed"), { v: 2, t: NASTY });
  assert.equal(readMarker("<!-- orch-speed:v1 {깨짐 -->", "speed"), null);
});
test("표식: Actions 봇이 쓴 것만 믿는다", () => {
  const c = (user, n) => ({ user, body: writeMarker("idea", { n }) });
  assert.equal(lastMarker([c(BOT, 1), c({ id: 1, type: "User" }, 2), c({ ...BOT, type: "User" }, 3)], "idea", { trust: isActionsBot }).data.n, 1);
});
test("한국 날짜와 시각: 자정과 아침 8시 경계, 깨진 값", () => {
  assert.equal(kstDate(Date.parse("2026-12-26T14:59:59Z")), "2026-12-26"); assert.equal(kstDate(Date.parse("2026-12-26T15:00:00Z")), "2026-12-27");
  assert.equal(kstDay(Date.parse("2026-12-26T22:59:59Z"), { dayStartHour: 8 }), "2026-12-26"); assert.equal(kstHour(Date.parse("2026-12-26T23:00:00Z")), 8);
  assert.match(kst("2026-12-26T11:05:00Z"), /20:05/);
  for (const v of ["2026-02-30T00:00:00Z", "2026-12-26T11:05:00", 5, null]) assert.ok(Number.isNaN(isoTime(v)), String(v));
});
