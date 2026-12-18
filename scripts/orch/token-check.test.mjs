import { test } from "node:test";
import assert from "node:assert/strict";
import { probeResult, parseExpiry, tokenProblems, probeWrite, PROBES, EXPIRY_WARN_DAYS } from "./token-check.mjs";

test("probeResult: 422 = has the permission, 401/403/404 = missing, others unknown", () => {
  assert.equal(probeResult(422), "ok");
  for (const s of [401, 403, 404]) assert.equal(probeResult(s), "missing");
  assert.equal(probeResult(500), "unknown");
  assert.equal(probeResult(undefined), "unknown");
});

test("probes never carry a valid body (nothing can be created)", () => {
  assert.deepEqual(PROBES.map((p) => p.perm), ["Issues", "Pull requests", "Contents"]);
  assert.equal(PROBES.find((p) => p.path === "/issues").body.title, undefined);
  assert.equal(PROBES.find((p) => p.path === "/pulls").body.head, undefined);
  assert.match(PROBES.find((p) => p.path === "/git/refs").body.sha, /^0{40}$/);
});

test("probeWrite reads each status; another repo goes under /repos/", async () => {
  const seen = [];
  const gh = { post: async (p) => { seen.push(p); const e = new Error("x"); e.status = p.endsWith("/pulls") ? 403 : p.endsWith("/git/refs") ? 502 : 422; throw e; } };
  assert.deepEqual(await probeWrite(gh, "o/box"), { missing: ["Pull requests"], unknown: ["Contents(502)"] });
  assert.deepEqual(seen, ["/repos/o/box/issues", "/repos/o/box/pulls", "/repos/o/box/git/refs"]);
});

test("parseExpiry reads GitHub's header; tokenProblems warns 14 days ahead, after expiry and on missing permissions", () => {
  const now = Date.parse("2027-02-01T00:00:00Z");
  assert.equal(parseExpiry("2027-02-22 00:00:00 UTC"), Date.parse("2027-02-22T00:00:00Z"));
  assert.equal(parseExpiry(null), null);
  assert.equal(parseExpiry("nope"), null);
  assert.deepEqual(tokenProblems({ repo: "o/r", expiry: "2027-02-22 00:00:00 UTC", nowMs: Date.parse("2027-02-07T00:00:00Z") }), [], `more than ${EXPIRY_WARN_DAYS} days left`);
  assert.match(tokenProblems({ repo: "o/r", expiry: "2027-02-22 00:00:00 UTC", nowMs: Date.parse("2027-02-09T00:00:00Z") })[0], /2027-02-22에 만료됩니다\(13일 남음\)/);
  assert.match(tokenProblems({ repo: "o/r", expiry: "2027-01-22 00:00:00 UTC", nowMs: now })[0], /만료됐습니다/);
  assert.deepEqual(tokenProblems({ repo: "o/r", nowMs: now }), [], "no expiry header (no expiration) -> nothing");
  const miss = tokenProblems({ repo: "o/r", missing: ["Contents"], unknown: ["Issues(500)"], nowMs: now });
  assert.equal(miss.length, 1, "unknown results are only logged");
  assert.match(miss[0], /o\/r의 Contents 쓰기 권한이 없습니다/);
  assert.match(miss[0], /Repository access에 r를 넣고/);
});

test("2.100.7 probeResult: GitHub 사용량 제한(403)은 권한 없음이 아니라 모름", () => {
  assert.equal(probeResult(403, true), "unknown");
  assert.equal(probeResult(403), "missing");
});
