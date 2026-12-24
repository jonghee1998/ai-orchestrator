// Codex 한도 배지 화면 검사의 가짜 데이터와 연결을 test 잡에서 늘 본다(브라우저 검사는 npm run screens).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { githubFixtures, usageIssuesWithCodex, REPO, REPO2 } from "./fixtures.mjs";
import { readMarker } from "../orch/markers.mjs";

const NOW = new Date("2026-12-20T00:00:00Z");
const codexOf = (issues) => readMarker(issues[0].body, "usage").codex;
const get = (fx, p) => fx("GET", new URL(`https://api.github.com${p}`));
const until = () => new Date(Date.UTC(NOW.getUTCFullYear() + 1, 11, 26, 22, 17)).toISOString();

test("codex-badge: 기본 가짜 데이터는 두 저장소 모두 limited:false 그대로", () => {
  const fx = githubFixtures(NOW);
  for (const r of [REPO, REPO2]) assert.equal(codexOf(get(fx, `/repos/${r}/issues?labels=orch:usage`).body).limited, false);
});

test("codex-badge: 긴 배지 데이터는 limited·limit·now 뒤 12/26 22:17 UTC(월일 두 자리)", () => {
  const c = codexOf(usageIssuesWithCodex(REPO, NOW, { limited: true, limitWhy: "limit", limitedUntil: until() }));
  assert.equal(c.limited, true);
  assert.equal(c.limitWhy, "limit");
  assert.ok(Date.parse(c.limitedUntil) > NOW.getTime(), "now보다 뒤");
  assert.match(c.limitedUntil, /^\d{4}-12-26T22:17:00\.000Z$/);
});

test("codex-badge: 짧은 배지 데이터는 login·limitedUntil null", () => {
  const c = codexOf(usageIssuesWithCodex(REPO2, NOW, { limited: true, limitWhy: "login", limitedUntil: null }));
  assert.equal(c.limited, true);
  assert.equal(c.limitWhy, "login");
  assert.equal(c.limitedUntil, null);
});

test("codex-badge: 덮어쓴 값을 만든 뒤에도 기본 가짜 데이터에 limited가 남지 않음(값→지움)", () => {
  usageIssuesWithCodex(REPO, NOW, { limited: true, limitWhy: "limit", limitedUntil: until() });
  const fx = githubFixtures(NOW);
  assert.equal(codexOf(get(fx, `/repos/${REPO}/issues?labels=orch:usage`).body).limited, false);
});

test("codex-badge: run.mjs 덮어쓰기는 labels=orch:usage에만 걸리고 finally에서 지운 뒤 fresh=1", () => {
  const src = fs.readFileSync(new URL("./run.mjs", import.meta.url), "utf8");
  assert.match(src, /searchParams\.get\("labels"\) === "orch:usage" && usageOverrides\.has/);
  assert.match(src, /finally \{\s*usageOverrides\.clear\(\);\s*await refreshOrchCache\(pg\);/);
  assert.match(src, /api\/orch\?fresh=1/);
  assert.match(src, /for \(const w of \[360, 390\]\) await checkCodexBadge\(page, w, kind, "chrome"\)/);
  assert.match(src, /for \(const w of \[360, 390\]\) await checkCodexBadge\(wp, w, kind, "webkit"\)/);
  assert.match(src, /배지\(codex-limited-badge\)가 보이지 않음/);
  assert.match(src, /agents-codex-limited-390\.png/);
});

test("codex-badge: 머리 모양은 OrchPanels.tsx 안 하나이고 Codex 카드가 씀", () => {
  const src = fs.readFileSync(new URL("../../src/components/orch/OrchPanels.tsx", import.meta.url), "utf8");
  assert.equal(src.split("const TITLE_BADGE_ROW =").length - 1, 1);
  assert.match(src, /TITLE_BADGE_ROW = "flex flex-wrap items-start justify-between gap-x-2 gap-y-1"/);
  assert.match(src, /TITLE_FIXED = `\$\{CARD_TITLE\} whitespace-nowrap shrink-0`/);
  assert.match(src, /<TitleWithBadge title="Codex"/);
  assert.match(src, /min-w-0 break-words rounded-full bg-warn\/10[^"]*" data-testid="codex-limited-badge"/);
});
