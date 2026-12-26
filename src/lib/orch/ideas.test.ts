import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ideaHash, parseIdea, type IdeaComment, type IdeaIssue } from "./ideas";
import { readRepo } from "./github";

const REPO = "o/r";
const BOT = { id: 41898282, type: "Bot", login: "github-actions[bot]" };
const HUMAN = { id: 1, type: "User", login: "o" };
const issue = (extra: Partial<IdeaIssue> = {}): IdeaIssue => ({
  number: 9, title: "[idea] 상황판 채팅", body: "폰에서 바로 물어보고 싶음", html_url: `https://github.com/${REPO}/issues/9`,
  state: "open", created_at: "2026-11-20T01:00:00Z", user: { login: "o" }, ...extra,
});
const H = "57e1f32b956025f9";
const op = { value: "high", effort: "S", risk: "low", steps: 2, recommend: "now", reasons: "<바로> 쓸모 있음" };
/** Same escaping as idea-review.mjs reviewComment. */
const marker = (m: Record<string, unknown>) =>
  `<!-- orch-idea:v1 ${JSON.stringify(m).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/\n/g, "\\n")} -->\n### 💡 종합 의견`;
const review = (extra: Record<string, unknown> = {}) =>
  ({ hash: H, recommend: "now", summary: "지금 하자\n두 의견 같음", agree: "가치 높음", disagree: "", claude: op, codex: op, codexPending: false, ...extra });
const comment = (m: Record<string, unknown>, user: IdeaComment["user"] = BOT, at = "2026-11-20T02:00:00Z"): IdeaComment => ({ user, body: marker(m), created_at: at });

type Engine = { ideaHash: (t: string, b: string | null) => string };
const load = (rel: string) => (new Function("p", "return import(p)") as (p: string) => Promise<Engine>)(pathToFileURL(path.resolve(rel)).href);

test("ideas: hash matches the fixed vectors and scripts/orch/idea-review.mjs ideaHash", async () => {
  assert.equal(ideaHash("[idea] 상황판 채팅", "폰에서 바로 물어보고 싶음"), "57e1f32b956025f9");
  assert.equal(ideaHash("[idea] 빈 본문", null), "b8a97170da4301be");
  assert.equal(ideaHash("[idea] 빈 본문", undefined), "b8a97170da4301be");
  const engine = await load("scripts/orch/idea-review.mjs");
  for (const [t, b] of [["[idea] 상황판 채팅", "폰에서 바로 물어보고 싶음"], ["[idea] 빈 본문", null], ["[idea] x", "a\r\nb\n"], ["[idea]붙임", ""]] as [string, string | null][]) {
    assert.equal(ideaHash(t, b), engine.ideaHash(t, b), JSON.stringify([t, b]));
  }
});

test("ideas: four statuses — collecting, done, codex_pending, stale", () => {
  const c = parseIdea(REPO, issue(), [])!;
  assert.deepEqual(c, {
    repo: REPO, number: 9, url: `https://github.com/${REPO}/issues/9`, title: "상황판 채팅", mine: "폰에서 바로 물어보고 싶음",
    createdAt: "2026-11-20T01:00:00Z", closed: false, status: "collecting", review: null,
  });
  const d = parseIdea(REPO, issue(), [comment(review())])!;
  assert.equal(d.status, "done");
  assert.deepEqual(d.review, {
    recommend: "now", summary: "지금 하자\n두 의견 같음", agree: "가치 높음", disagree: "", at: "2026-11-20T02:00:00Z",
    claude: op, codex: op,
  }, "escaped < > and \\n come back as text");
  const p = parseIdea(REPO, issue(), [comment(review({ codex: null, codexPending: true }))])!;
  assert.equal(p.status, "codex_pending");
  assert.equal(p.review!.codex, null);
  assert.equal(parseIdea(REPO, issue({ body: "본문을 고침" }), [comment(review())])!.status, "stale");
  assert.equal(parseIdea(REPO, issue({ title: "[idea] 제목을 고침" }), [comment(review())])!.status, "stale");
  assert.equal(parseIdea(REPO, issue({ title: "[idea] 빈 본문", body: null }), [comment(review({ hash: "b8a97170da4301be" }))])!.status, "done");
});

test("ideas: only the Actions bot's last marker counts; people's markers are ignored", () => {
  assert.equal(parseIdea(REPO, issue(), [comment(review(), HUMAN)])!.status, "collecting", "forged by a person");
  assert.equal(parseIdea(REPO, issue(), [comment(review(), { id: 41898282, type: "User" })])!.status, "collecting", "bot id but not Bot type");
  const late = parseIdea(REPO, issue(), [comment(review({ hash: "0000000000000000" })), comment(review({ recommend: "hold" }), HUMAN), comment(review({ recommend: "later" }), BOT, "2026-11-21T00:00:00Z")])!;
  assert.deepEqual([late.status, late.review!.recommend, late.review!.at], ["done", "later", "2026-11-21T00:00:00Z"]);
  const humanLast = parseIdea(REPO, issue(), [comment(review()), comment(review({ hash: "0000000000000000" }), HUMAN)])!;
  assert.equal(humanLast.status, "done", "a later human marker does not make it stale");
  const broken = parseIdea(REPO, issue(), [{ user: BOT, body: "<!-- orch-idea:v1 {broken} -->" }])!;
  assert.equal(broken.status, "collecting");
});

test("ideas: owner-authored '[idea]' Issues only (no PRs); closed and long bodies", () => {
  assert.equal(parseIdea(REPO, issue({ user: { login: "someone" } }), []), null, "not the repo owner");
  assert.equal(parseIdea(REPO, issue({ user: null }), []), null);
  assert.equal(parseIdea(REPO, issue({ pull_request: {} }), []), null);
  assert.equal(parseIdea(REPO, issue({ title: "[plan] x" }), []), null);
  assert.equal(parseIdea(REPO, issue({ title: "아이디어 [idea]" }), []), null);
  const closed = parseIdea(REPO, issue({ state: "closed", body: "가".repeat(5000) }), [])!;
  assert.equal(closed.closed, true);
  assert.equal(closed.mine.length, 4000);
  assert.equal(parseIdea(REPO, issue({ body: null }), [])!.mine, "");
});

const FOUND = [{ name: "orch:found" }];
/** What scripts/orch/work-source.mjs foundBody writes, plus the signature line. */
const FOUND_BODY = [
  "자동 모드가 찾은 일입니다. **아직 시작하지 않았고, 저절로 시작하지 않습니다.** 하시려면 PM에게 번호로 말씀해 주세요. 안 하실 거면 '계획 안 함(not planned)'으로 닫아 주세요.",
  "**왜**\n값이 비면 멈춥니다",
  "**무엇을 어떻게**\n`src/**/*.ts`, scripts/**/*.mjs 에서 **빈 값**이면 건너뜁니다",
  "<!-- orch-found:v1 {\"from\":null} -->",
  "---\n_Generated by [Claude Code](https://claude.ai/code)_",
].join("\n\n");

test("ideas: 라벨 orch:found가 붙은 아이디어는 자동 모드가 찾은 일이다", () => {
  assert.equal(parseIdea(REPO, issue({ labels: FOUND }), [])!.by, "found");
});

test("ideas: 주간 회고 본문으로 시작하면 주간 회고 제안이고, 안내 첫 줄은 빠진다", () => {
  const body = "주간 회고에서 올린 개선안입니다: https://github.com/o/r/issues/7\n\n- 역할: PM";
  const v = parseIdea(REPO, issue({ body }), [])!;
  assert.deepEqual([v.by, v.mine], ["retro", "- 역할: PM"]);
});

test("ideas: 찾은 일의 본문은 안내 첫 줄·별표·표식·서명 없이 '왜: …'부터 보인다", () => {
  assert.equal(parseIdea(REPO, issue({ body: FOUND_BODY, labels: FOUND }), [])!.mine,
    "왜: 값이 비면 멈춥니다\n\n무엇을 어떻게\n`src/**/*.ts`, scripts/**/*.mjs 에서 빈 값이면 건너뜁니다");
});

test("ideas: 해시는 보이는 글이 아니라 원문 제목과 본문으로 계산한다", () => {
  const i = issue({ body: FOUND_BODY, labels: FOUND });
  assert.equal(parseIdea(REPO, i, [comment(review({ hash: ideaHash(i.title!, FOUND_BODY) }))])!.status, "done");
});

test("ideas: 둘 다 아니거나 본문이 비면 올린 이 칸이 없고 본문은 그대로다", () => {
  const body = "**왜**\n내 생각 <!-- orch-x -->\n";
  const v = parseIdea(REPO, issue({ body, labels: [{ name: "orch:ask" }] }), [])!;
  assert.deepEqual([v.by, v.mine], [undefined, body]);
  const empty = parseIdea(REPO, issue({ body: null }), [])!;
  assert.deepEqual([empty.by, empty.mine], [undefined, ""]);
});

/** Fake repo: open list (no labels, state=open) and state=all list; no comments, everything else empty. */
const listRepo = (open: unknown[], all: unknown[]) => (async (url: string) => {
  const u = new URL(url);
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  if (u.pathname.endsWith("/issues") && !u.searchParams.get("labels")) return json(u.searchParams.get("state") === "all" ? all : open);
  if (u.pathname.endsWith("/issues")) return json([]);
  if (u.pathname.endsWith("/actions/variables")) return json({ variables: [] });
  return new Response("{}", { status: 404 });
}) as typeof fetch;
const idea = (n: number, extra: Partial<IdeaIssue> = {}) => issue({ number: n, title: `[idea] 항목 ${n}`, comments: 0, ...extra } as Partial<IdeaIssue>);
const nums = (v: { ideas: { number: number }[] }) => v.ideas.map((i) => i.number);

test("readRepo: state=all 50개가 모두 PR이어도 열린 목록의 열린 아이디어가 나온다", async () => {
  const prs = Array.from({ length: 50 }, (_, i) => issue({ number: 900 + i, title: "PR", pull_request: {} }));
  const v = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, listRepo([idea(3)], prs));
  assert.equal(v.ideasError, null);
  assert.deepEqual(nums(v), [3]);
});

test("readRepo: 열린 아이디어 14개와 닫힌 3개면 열린 14개 + 닫힌 1개다", async () => {
  const open = Array.from({ length: 14 }, (_, i) => idea(100 - i));
  const closed = [idea(50, { state: "closed" }), idea(49, { state: "closed" }), idea(48, { state: "closed" })];
  const v = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, listRepo(open, [...open, ...closed]));
  assert.deepEqual(nums(v), [...Array.from({ length: 14 }, (_, i) => 100 - i), 50]);
  assert.equal(v.ideas.at(-1)!.closed, true);
});

test("readRepo: 열린 아이디어 16개면 목록 앞쪽 열린 15개만이고 닫힌 것은 없다", async () => {
  const open = Array.from({ length: 16 }, (_, i) => idea(100 - i));
  const v = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, listRepo(open, [idea(50, { state: "closed" }), ...open]));
  assert.deepEqual(nums(v), Array.from({ length: 15 }, (_, i) => 100 - i));
  assert.ok(v.ideas.every((i) => !i.closed));
});

test("readRepo: 두 목록에 다 있는 번호는 한 번만 나온다", async () => {
  const v = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, listRepo([idea(5), idea(4)], [idea(8, { state: "closed" }), idea(9), idea(5), idea(4)]));
  assert.deepEqual(nums(v), [5, 4, 9, 8], "open list first, then open only in state=all, then closed; each in list order");
});

test("readRepo: 열린 목록과 state=all이 모두 비면 ideas는 빈 배열이고 ideasError는 null이다", async () => {
  const v = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, listRepo([], []));
  assert.deepEqual(v.ideas, []);
  assert.equal(v.ideasError, null);
});

test("readRepo: ideas + ideasError; newest 15 '[idea]' Issues from one list request; failure leaves the rest intact", async () => {
  const calls: string[] = [];
  const ideas = Array.from({ length: 20 }, (_, i) => issue({ number: 200 - i, title: `[idea] 항목 ${i}` }));
  const list = [issue({ number: 300, title: "[plan] 계획" }), issue({ number: 301, user: { login: "x" } }), issue({ number: 302, pull_request: {} }), ...ideas];
  const mk = (failIdeas: boolean) => (async (url: string, init?: RequestInit) => {
    const u = new URL(url); const m = init?.method ?? "GET";
    calls.push(`${m} ${u.pathname}${u.search}`);
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
    if (m !== "GET") return json(500, {});
    if (u.pathname.endsWith("/issues") && u.searchParams.get("labels")) return json(200, []);
    if (u.pathname.endsWith("/issues") && u.searchParams.get("state") === "all") return failIdeas ? json(403, {}) : json(200, list);
    if (u.pathname.endsWith("/issues")) return json(200, []);
    if (u.pathname.endsWith("/issues/200/comments")) return json(200, [comment(review({ hash: ideaHash("[idea] 항목 0", ideas[0].body) }))]);
    if (u.pathname.endsWith("/comments")) return json(200, []);
    if (u.pathname.endsWith("/actions/variables")) return json(200, { variables: [] });
    return json(404, {});
  }) as typeof fetch;

  const v = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, mk(false));
  assert.equal(v.ideasError, null);
  assert.deepEqual(v.ideas.map((i) => i.number), Array.from({ length: 15 }, (_, i) => 200 - i), "non-ideas skipped, at most 15, list order kept");
  assert.deepEqual([v.ideas[0].status, v.ideas[1].status], ["done", "collecting"]);
  assert.ok(calls.includes(`GET /repos/${REPO}/issues?state=all&sort=created&direction=desc&per_page=50`));
  assert.ok(calls.includes(`GET /repos/${REPO}/issues/200/comments?per_page=100`));
  assert.equal(calls.filter((c) => /\/issues\/\d+\/comments/.test(c)).length, 15);
  assert.ok(calls.every((c) => c.startsWith("GET ")), "reads only");

  const bad = await readRepo(REPO, { ORCH_GITHUB_TOKEN: "t" }, mk(true));
  assert.deepEqual(bad.ideas, []);
  assert.match(bad.ideasError!, /권한/);
  assert.ok(bad.switches);
  assert.deepEqual([bad.runsError, bad.switchesError, bad.plansError], [null, null, null]);
});
