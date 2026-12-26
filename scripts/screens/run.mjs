#!/usr/bin/env node
// 결과 화면 테스트 (Playwright). 실제 빌드(`next start`)를 띄우고, 실제 관리자 로그인으로 4개 탭을 폰 크기로 열어 확인한다.
//   - GitHub API는 가짜 서버(fixtures.mjs)로 대체한다 (ORCH_GITHUB_API). 외부 네트워크 요청은 모두 차단·실패 처리.
//   - 운영 쿠키(__Host-, Secure)를 그대로 쓰기 위해 자체 서명 인증서의 HTTPS 프록시를 앞에 둔다.
//   - 스크린샷: SCREENS_DIR (기본 .screens/) 에 <탭>-<폭>.png. CI는 이 폴더를 artifact로 올린다.
// 사용: npm run build && node scripts/screens/run.mjs   (브라우저: CHROMIUM_PATH 또는 playwright 기본 chromium)
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import { githubFixtures, usageIssuesWithCodex, blockedRunIssues, unreadablePlanIssues, extraPendingPlanIssues, REPO, REPO2, REPO3, REPO4 } from "./fixtures.mjs";
import { maxVersion, takenVersions } from "../orch/changes.mjs";
import { buildFailures, writeFailures } from "./failures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.resolve(process.env.SCREENS_DIR || path.join(ROOT, ".screens"));
const WIDTHS = [360, 390, 430];
// 주간 잠금 선택 칸 높이 허용 범위(2.106.2): 얇으면(2.104.14 전 약 36px·아이폰 24px) 보기 안 좋고, 48px·44px도 높다는 사용자 12-18 → 40px.
const CAP_MIN_H = 40;
const CAP_MAX_H = 42;
/**
 * 재발 방지(사용자 12-24 "글자잘려서 무슨작업말하는건지 안보여", "설명3줄은 너무하잖니"): '지금 일하는 AI'의 작업은 이름 한 줄 + 작은 글 한 줄이다.
 * 어느 글이든 칸보다 길어 '…'로 잘리거나 두 줄로 늘어나면 그 글을 돌려준다.
 */
async function badWorkLines(page) {
  return page.evaluate(() => [...document.querySelectorAll('[data-testid="orch-agent-work"] summary > span')].flatMap((el) => {
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 20, pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
    const why = el.scrollWidth > el.clientWidth ? "잘림" : el.getBoundingClientRect().height - pad > lh * 1.5 ? "두 줄" : "";
    return why ? [`${(el.textContent ?? "").trim().slice(0, 60)} (${why})`] : [];
  }));
}
/** 사진은 바뀐 것만 달라 보여야 한다: 찍는 동안만 시각('… KST')의 숫자를 0으로 바꾸고 움직임을 멈춘다. */
async function shoot(target, opts) {
  const page = target.page?.() ?? target;   // 화면 전체 또는 한 칸(Locator)
  const clock = (undo) => {
    if (undo) { for (const [n, t] of window.shotClock) n.data = t; return; }
    window.shotClock = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (/\d KST/.test(n.data)) { window.shotClock.push([n, n.data]); n.data = n.data.replace(/\d/g, "0"); }
  };
  await page.evaluate(clock, false);
  await target.screenshot({ ...opts, animations: "disabled" });
  await page.evaluate(clock, true);
}
// 화면 글자 중 글자·숫자 덩어리(2~15글자, 문장부호에서 끊음)가 두 줄에 걸친 것을 찾는다. 긴 주소·파일 목록(break-all)은 제외.
async function brokenWords(page) {
  return page.evaluate(() => {
    const out = new Set();
    const root = document.querySelector("main") ?? document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || !el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.wordBreak === "break-all" || cs.whiteSpace.startsWith("pre")) continue;
      // 글자·숫자가 이어진 한 덩어리만 본다. '·' '(' '/' 같은 문장부호 자리에서 바뀌는 줄은 괜찮다.
      const re = /[\p{L}\p{N}]+/gu;
      for (let m = re.exec(n.textContent ?? ""); m; m = re.exec(n.textContent ?? "")) {
        if (m[0].length < 2 || m[0].length > 15) continue;
        range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
        const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top)));
        if (tops.size > 1) out.add(m[0]);
      }
    }
    return [...out].slice(0, 10);
  });
}
const CURRENT_VERSION = maxVersion(takenVersions(ROOT));   // 2.196.0: docs/changes + 옛 패치노트

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const listen = (srv) => new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv.address().port)));

// 스위치 쓰기 시나리오 (머지 전 확인용, 기본 읽기 전용 실행과 분리): SCREENS_SWITCH=ok|partial
//   ok      = 가짜 GitHub 가 두 저장소의 변수 PATCH·dispatch 를 모두 받아들임 → '4개 프로젝트에 적용'
//   partial = 두 번째 저장소 PATCH 만 403 → '일부 실패: orch-second · …'
//   Codex 다음에 Fable 토글도 검사: 저장 값 'on'(ghWrites·varOverrides), partial 은 orch-second 403·off 유지, 결과 문구 요소가 지워지고 새로 들어오는지(MutationObserver)
// 쓰기는 이 프로세스 안의 가짜 서버에만 간다 (운영 저장소 설정은 바꾸지 않음).
const SWITCH = process.env.SCREENS_SWITCH || "";
if (SWITCH && SWITCH !== "ok" && SWITCH !== "partial") { console.error(`SCREENS_SWITCH 는 ok 또는 partial (${SWITCH})`); process.exit(2); }

// ---- fake GitHub API
const gh = githubFixtures(new Date());
const ghCalls = [];
/** switch 시나리오의 쓰기 요청 결과: { call: "METHOD /path", status, value? } (응답 상태가 정해진 뒤 기록) */
const ghWrites = [];
/** switch 시나리오에서 저장된 변수: repo → { NAME: value }. GET variables 응답에 덮어쓴다. */
const varOverrides = new Map();
const setVar = (repo, name, value) => { const m = varOverrides.get(repo) ?? {}; m[name] = value; varOverrides.set(repo, m); };
/** 시나리오 전용 GET 응답 덮어쓰기: pathname → { status, body }. projects 의 캐시·새로고침 검사가 잠깐 쓰고 지운다. */
const ghOverrides = new Map();
/** Codex 한도 배지 검사 전용: 저장소 → labels=orch:usage 조회 응답(이슈 목록). 검사 뒤 finally 에서 비운다. */
const usageOverrides = new Map();
/** 멈춘 작업 배지 검사 전용: 저장소 → labels=orch:run 조회 응답(이슈 목록). 검사 뒤 finally 에서 비운다. */
const runOverrides = new Map();
/** 읽지 못한 계획 검사 전용: 저장소 → labels=orch:blocked 조회 응답(이슈 목록). 검사 뒤 finally 에서 비운다. */
const blockedOverrides = new Map();
/** 읽지 못한 계획 검사 전용: 저장소 → { mode: "append" | "replace", issues } — 라벨 없는 열린 목록(state=open&per_page=100) 응답에 덧붙이거나 통째로 바꾼다. 검사 뒤 finally 에서 비운다. */
const openOverrides = new Map();
function fakeWrite(method, p, body) {
  const v = /^\/repos\/([^/]+\/[^/]+)\/actions\/variables\/([A-Z_]+)$/.exec(p);
  if (method === "PATCH" && v) {
    if (SWITCH === "partial" && v[1] === REPO2) return { status: 403, body: { message: "Resource not accessible by integration" } };
    setVar(v[1], v[2], String(body?.value ?? ""));
    return { status: 204 };
  }
  if (method === "POST" && /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/orchestrator\.yml\/dispatches$/.test(p)) return { status: 204 };
  return null;
}
const ghServer = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  ghCalls.push(`${req.method} ${url.pathname}${url.search}`);
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let hit = null;
    if (SWITCH && req.method !== "GET") { let b = null; try { b = JSON.parse(raw || "null"); } catch {} hit = fakeWrite(req.method, url.pathname, b);
      ghWrites.push({ call: `${req.method} ${url.pathname}`, status: hit?.status ?? 404, ...(b && typeof b === "object" && "value" in b ? { value: b.value } : {}) }); }
    else hit = gh(req.method, url);
    const vm = /^\/repos\/([^/]+\/[^/]+)\/actions\/variables$/.exec(url.pathname);
    if (hit?.status === 200 && vm && req.method === "GET" && varOverrides.has(vm[1])) {
      const over = varOverrides.get(vm[1]);
      const list = (hit.body.variables ?? []).filter((x) => !(x.name in over)).concat(Object.entries(over).map(([name, value]) => ({ name, value })));
      hit = { status: 200, body: { total_count: list.length, variables: list } };
    }
    if (req.method === "GET" && ghOverrides.has(url.pathname)) hit = ghOverrides.get(url.pathname);
    // 사용량 조회(labels=orch:usage)만 덮어쓴다 — 같은 경로의 orch:run·orch:done·아이디어 조회는 그대로 둔다.
    const um = /^\/repos\/([^/]+\/[^/]+)\/issues$/.exec(url.pathname);
    if (req.method === "GET" && um && url.searchParams.get("labels") === "orch:usage" && usageOverrides.has(um[1])) hit = { status: 200, body: usageOverrides.get(um[1]) };
    if (req.method === "GET" && um && url.searchParams.get("labels") === "orch:run" && runOverrides.has(um[1])) hit = { status: 200, body: runOverrides.get(um[1]) };
    if (req.method === "GET" && um && url.searchParams.get("labels") === "orch:blocked" && blockedOverrides.has(um[1])) hit = { status: 200, body: blockedOverrides.get(um[1]) };
    if (req.method === "GET" && um && !url.searchParams.has("labels") && url.searchParams.get("state") === "open" && url.searchParams.get("per_page") === "100" && openOverrides.has(um[1])) {
      const o = openOverrides.get(um[1]);
      hit = { status: 200, body: o.mode === "replace" ? o.issues : [...(Array.isArray(hit?.body) ? hit.body : []), ...o.issues] };
    }
    if (hit?.status === 204) { res.writeHead(204); res.end(); return; }
    res.writeHead(hit ? hit.status : 404, { "content-type": "application/json" });
    res.end(hit?.body === undefined ? JSON.stringify({ message: "Not Found" }) : JSON.stringify(hit.body));
  });
});
// 2.104.0 주간 잠금: 허브 사용량 메모(라벨) 하나 — 초기화 시각이 화면 작은 줄에 그대로 나오는지 본다(고정값 아님).
const WEEK_RESET = new Date(Math.ceil((Date.now() + 3 * 86400_000) / 3600_000) * 3600_000).toISOString();
ghOverrides.set("/repos/jonghee1998/ai-orchestrator/labels/orch%3Aclaude-week", { status: 200, body: { name: "orch:claude-week", description: `7일 20% · 초기화 ${WEEK_RESET} · 확인 ${new Date(Date.now() - 60_000).toISOString()}` } });
const ghPort = await listen(ghServer);

// ---- app (real build) with throwaway admin credentials
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "screens-"));
const user = `u${crypto.randomBytes(8).toString("hex")}`, password = crypto.randomBytes(18).toString("hex");
const salt = crypto.randomBytes(16);
const key = crypto.scryptSync(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
const readToken = crypto.randomBytes(24).toString("hex");
const appPort = await freePort();
const log = fs.openSync(path.join(tmp, "server.log"), "w");
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(appPort)], {
  cwd: ROOT,
  stdio: ["ignore", log, log],
  env: {
    PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", VERCEL_ENV: "preview",
    ADMIN_USERNAME: user, ADMIN_PASSWORD_HASH: `scrypt$131072$8$1$${salt.toString("hex")}$${key.toString("hex")}`,
    CONTROL_ADMIN_TOKEN: crypto.randomBytes(24).toString("hex"),
    CONTROL_READ_TOKEN: readToken, // 읽기 세션 확인용 (일회용)
    ORCH_REPOS: [REPO, REPO2, REPO3, REPO4].join(","), ORCH_REGISTRY: "off", ORCH_GITHUB_TOKEN: "fixture-token", ORCH_GITHUB_API: `http://127.0.0.1:${ghPort}`,
    ORCH_SELF_REPO: REPO, // 자기 저장소 판정(서버): orch-screens 카드에는 '대시보드 열기' 링크가 없어야 함
    // 앱 링크 환경변수: 자기 저장소 항목은 무시돼야 하고, orch-third(로드맵 app 없음)에는 라벨 링크가 생겨야 함. orch-second 는 넣지 않음(roadmap app 그대로)
    ORCH_APP_URLS: `${REPO}=https://app.example.invalid/self, ${REPO3}=셋째화면|https://app.example.invalid/third`,
  },
});

// ---- HTTPS front so production cookies (__Host-, Secure) and the same-origin check behave as on Vercel
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
  "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", path.join(tmp, "key.pem"), "-out", path.join(tmp, "cert.pem")], { stdio: "ignore" });
const proxy = https.createServer({ key: fs.readFileSync(path.join(tmp, "key.pem")), cert: fs.readFileSync(path.join(tmp, "cert.pem")) }, (req, res) => {
  const up = http.request({ host: "127.0.0.1", port: appPort, method: req.method, path: req.url, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on("error", () => { res.writeHead(502); res.end(); });
  req.pipe(up);
});
const base = `https://127.0.0.1:${await listen(proxy)}`;

const problems = [];
const shots = [];
let browser;
try {
  for (let i = 0; ; i++) {
    try { const r = await fetch(`http://127.0.0.1:${appPort}/api/session`); if (r.ok) break; } catch {}
    if (i > 150) throw new Error("server did not become ready (see server.log)");
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ko-KR" });
  let page = await context.newPage(); // 읽기 세션 확인 동안만 다른 page 로 바꿔 낀다
  const pageErrors = [], external = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : (external.push(r.request().url()), r.abort())));

  // login with the real form
  await page.goto(`${base}/projects`);
  await page.getByLabel("아이디", { exact: true }).fill(user);
  await page.getByLabel("비밀번호", { exact: true }).fill(password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.getByRole("navigation", { name: "주 메뉴" }).waitFor();
  await page.getByText("계정 · 로그인됨").first().waitFor({ timeout: 15000 });

  // [cache] 저장소별 60초 캐시(모든 시나리오 공통, 한 번): 같은 세션으로 GET 두 번 → 두 번째는 readRepo 용 GitHub 요청 0개,
  // GET ?fresh=1 은 다시 요청. usage.yml runs·dispatch·Codex 변수처럼 캐시 밖 요청과 구조 탭(architecture.json)은 세지 않는다.
  {
    const isRepoRead = (c) => {
      const [method, rest] = c.split(" ");
      if (method !== "GET") return false;
      const p = rest.split("?")[0];
      if (p.includes("/actions/workflows/") || p.endsWith("/contents/docs/architecture.json")) return false;
      return /^\/repos\/[^/]+\/[^/]+$/.test(p) || p.endsWith("/issues") || p.endsWith("/comments") || p.endsWith("/actions/variables")
        || p.includes("/contents/") || p.includes("/compare/") || rest.includes("/actions/runs?status=") || /\/actions\/runs\/\d+\/jobs$/.test(p);
    };
    const getOrch = async (q = "") => {
      const r = await page.request.get(`${base}/api/orch${q}`);
      const j = r.ok() ? await r.json().catch(() => null) : null;
      if (!j) problems.push(`[cache] GET /api/orch${q} 실패 (${r.status()})`);
      else if (!Array.isArray(j.repos) || !j.repos.length || !j.repos.every((x) => typeof x?.readAt === "number")) problems.push(`[cache] GET /api/orch${q} 의 repos[i].readAt 이 숫자가 아님`);
      return j;
    };
    await getOrch();
    const n1 = ghCalls.length;
    await getOrch();
    const second = ghCalls.slice(n1).filter(isRepoRead);
    if (second.length) problems.push("[cache] 두 번째 GET 이 캐시를 쓰지 않음: " + second.join(", "));
    const n2 = ghCalls.length;
    await getOrch("?fresh=1");
    if (!ghCalls.slice(n2).some(isRepoRead)) problems.push("[cache] fresh=1 이 캐시를 우회하지 않음");
  }

  /** Each tab: path, nav label, texts that must appear (from fixtures), texts that must not. */
  const TABS = [
    { name: "projects", path: "/projects", nav: "프로젝트", expect: ["남은 할 일", "배포 대기 4", "완료 기록", "인프라", "확장", "추가 검토", "계획", "개발", "통합"], forbid: ["설정되지 않았습니다", "로드맵 없음", "로드맵 읽기 실패", "흐름 보기", "5 완료", "다음 배포까지", "끝난 시험 작업", "배포된 시험 작업", "Vercel에 배포", "바로 배포"] },
    { name: "agents", path: "/agents", nav: "AI 팀", expect: ["AI 사용량", "42% 사용", "AI ON/OFF"], forbid: ["확인 불가"] },
    { name: "briefing", path: "/briefing", nav: "PM 브리핑", expect: ["결정 필요", "승인 대기 시험 작업", "orch-screens #12", "승인 대기 계획", "승인 기다리는 시험 계획", "감사 OK 2/3", "아이디어함", "상황판 채팅", "알림 모아보기", "묻고 답하는 흐름을 먼저 붙이면 효과가 큽니다", "의견 수집 중", "아이디어 적기"], forbid: ["승인 대기 계획 없음"] },
    { name: "architecture", path: "/architecture", nav: "구조", expect: ["요청만 하면 AI 팀이 계획부터 반영까지 알아서 개발", "둘째 프로젝트의 시험용 구조 문서", "구조 문서 없음", "구조 읽기 실패"], forbid: [] }, // 기존 문구 5개(아키텍처…Playwright)는 자기 카드를 펼친 뒤 검사
    { name: "patch-notes", path: "/patch-notes", nav: "패치노트", expect: [`v${CURRENT_VERSION}`, "ai-orchestrator", "v2.x", "v1.x", "새 디자인과 전체 흐름"], forbid: [] },
  ];
  const navLabels = (await page.getByRole("navigation", { name: "주 메뉴" }).getByRole("link").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  for (const t of TABS) if (!navLabels.some((l) => l.includes(t.nav))) problems.push(`하단 탭에 '${t.nav}' 없음 (${navLabels.join(", ")})`);

  // 스위치 카드: 카드 하나에 맨 위 주간 잠금 + 스위치 한 벌(작업 시간대는 2.104.0에 없앰), 저장소별 카드 없음, 두 가짜 저장소 Codex 값이 달라 '일부 프로젝트 값이 다름'
  const SWITCH_NAMES = ["Claude Sonnet", "Claude Opus", "Claude Fable", "Codex 검수", "Codex 대체 개발", "전체 일시정지", "자동 모드"];
  const SWITCH_HINTS = ["켜짐: 구현 담당 / 꺼짐: Opus가 대신 구현", "켜짐: 어려운 구현 담당 / 꺼짐: Sonnet이 대신 구현", "켜짐: 분석·설계 담당 / 꺼짐: Opus가 대신 분석", "켜짐: Codex가 검수 / 꺼짐: Opus가 대신 검수", "켜짐: Claude 한도 차면 Codex가 구현 / 꺼짐: Claude 한도 차면 멈춤", "운영 중: 평소대로 / 멈춤: 새 일 전부 멈춤", "켜짐: 시작·반영 자동 / 꺼짐: 직접 눌러야 시작·반영"];
  const checkSwitchCard = async (who) => {
    const sec = page.getByTestId("orch-switches");
    try { await sec.getByRole("switch").first().waitFor({ timeout: 15000 }); } catch { problems.push(`[${who}] 스위치가 보이지 않음`); return; }
    const cards = await sec.getByTestId("orch-switch-card").count();
    if (cards !== 1) problems.push(`[${who}] 스위치 카드가 1개가 아님 (${cards})`);
    const secText = ((await sec.textContent()) ?? "").replace(/\s+/g, " ");
    for (const want of ["AI ON/OFF", "등록된 모든 프로젝트에 한 번에 적용", "주간 잠금", ...SWITCH_NAMES, ...SWITCH_HINTS.flatMap((h) => h.split(" / "))]) if (!secText.includes(want)) problems.push(`[${who}] 스위치 영역에 '${want}' 이 없음`);
    for (const gone of ["작업 시간대", "끄면 새로 맡기는 일만 막아요", "지금: ", "넘으면", "풀림:"]) if (secText.includes(gone)) problems.push(`[${who}] 스위치 영역에 없앤 문구 '${gone}' 가 남음`);
    // 2.104.0 주간 잠금: 카드 맨 위(첫 스위치보다 앞), 현상태 한 줄 + 작은 초기화 줄, 사용량 카드에는 없음
    const lock = sec.getByTestId("weekly-lock");
    if ((await lock.count()) !== 1) problems.push(`[${who}] 주간 잠금이 AI ON/OFF 안에 1개가 아님 (${await lock.count()})`);
    else {
      const first = await sec.evaluate((el) => { const l = el.querySelector('[data-testid="weekly-lock"]'); const s0 = el.querySelector('[role="switch"]'); return !!l && !!s0 && !!(l.compareDocumentPosition(s0) & Node.DOCUMENT_POSITION_FOLLOWING); });
      if (!first) problems.push(`[${who}] 주간 잠금이 스위치 목록 맨 위가 아님`);
      const st = ((await lock.getByTestId("weekly-lock-state").textContent()) ?? "").trim();
      if (st !== "현상태: 운영 중") problems.push(`[${who}] 주간 잠금 상태가 '현상태: 운영 중' 이 아님 (${st})`);
      const hint = ((await lock.getByTestId("weekly-lock-hint").textContent()) ?? "").trim();
      if (!/^한도가 찼을 경우: % 올리거나 \d{1,2}\/\d{1,2} \d{1,2}시( \d{1,2}분)? 초기화 예정$/.test(hint)) problems.push(`[${who}] 주간 잠금 안내가 '한도가 찼을 경우: % 올리거나 {M/D H시} 초기화 예정' 이 아님 (${hint})`);
      const capShown = who.startsWith("agents-read") ? ((await lock.getByTestId("weekly-lock-cap-text").textContent()) ?? "").trim() : `${await lock.getByTestId("weekly-lock-cap").inputValue()}%`;
      if (capShown !== "50%") problems.push(`[${who}] 주간 잠금 값이 저장값(기본 50%)과 다름 (${capShown})`);
    }
    if ((await page.getByTestId("weekly-lock").count()) !== 1) problems.push(`[${who}] 주간 잠금이 화면에 1개가 아님 — AI 사용량 카드에 남아 있으면 안 됨`);
    const sw = sec.getByRole("switch");
    if ((await sw.count()) !== SWITCH_NAMES.length) problems.push(`[${who}] 스위치가 ${SWITCH_NAMES.length}개가 아님 (${await sw.count()}) — 저장소별로 반복되면 안 됨`);
    const FABLE = "Claude Fable";
    const fableSw = sec.getByRole("switch", { name: FABLE, exact: true });
    if ((await fableSw.getAttribute("aria-checked").catch(() => null)) !== "false") problems.push(`[${who}] Fable 스위치가 aria-checked=false 가 아님`);
    // 2.104.4: 스위치마다 켜짐 한 줄·꺼짐 한 줄(사용자 12-18). 각 줄이 따로 된 <p> 두 개여야 한다.
    const hintRows = await sec.locator('[data-testid^="orch-switch-hint-"]').evaluateAll((els) => els.map((e) => [...e.querySelectorAll(":scope > p")].map((p) => (p.textContent ?? "").trim())));
    if (hintRows.length !== SWITCH_NAMES.length) problems.push(`[${who}] 켜짐/꺼짐 묶음이 ${SWITCH_NAMES.length}개가 아님 (${hintRows.length})`);
    hintRows.forEach((rows, i) => { if (rows.join(" / ") !== SWITCH_HINTS[i]) problems.push(`[${who}] ${SWITCH_NAMES[i]} 켜짐/꺼짐이 두 줄로 나뉘지 않음 (${JSON.stringify(rows)})`); });
    if ((await sw.nth(2).getAttribute("aria-label").catch(() => null)) !== FABLE) problems.push(`[${who}] Fable 스위치가 Opus 바로 다음(index 2)이 아님`);
    for (const n of SWITCH_NAMES) if ((await sec.getByRole("switch", { name: n, exact: true }).count()) !== 1) problems.push(`[${who}] '${n}' 스위치가 1개가 아님`);
    if ((await sec.locator("h3").filter({ hasText: /orch-screens|orch-second/ }).count()) || (await sec.locator('[aria-label*="orch-"]').count())) problems.push(`[${who}] 저장소별 스위치 카드가 남아 있음`);
    if (await sec.locator("input").count()) problems.push(`[${who}] 없앤 작업 시간대 입력 칸이 남음`);
    const diff = sec.getByTestId("orch-switch-differs");
    const diffText = ((await diff.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
    if (!diffText.includes("일부 프로젝트 값이 다름: Codex 검수(orch-second)")) problems.push(`[${who}] '일부 프로젝트 값이 다름: Codex 검수(orch-second)' 가 없음 (${diffText})`);
    if (!/text-warn/.test((await diff.locator("p").getAttribute("class").catch(() => "")) ?? "")) problems.push(`[${who}] '일부 프로젝트 값이 다름' 줄이 warn 색이 아님`);
    return { sec, align: diff.getByRole("button", { name: "모두 맞추기" }) };
  };

  for (const t of SWITCH ? [] : TABS) {
    // reach the tab through the bottom nav, as a user would
    await page.getByRole("navigation", { name: "주 메뉴" }).getByRole("link", { name: new RegExp(t.nav) }).click();
    await page.waitForURL((u) => u.pathname.startsWith(t.path) || (t.path === "/projects" && u.pathname === "/"));
    for (const text of t.expect) {
      try { await page.getByText(text, { exact: false }).first().waitFor({ timeout: 15000 }); }
      catch { problems.push(`[${t.name}] '${text}' 가 보이지 않음`); }
    }
    if (t.name === "briefing" && !(await page.locator('a[href$="/issues/12"]').count())) problems.push("[briefing] 카드의 Issue(#12) 링크가 없음");
    if (t.name === "briefing") {
      // 승인 대기 계획 카드: 관리자 로그인이므로 '승인' 버튼이 보여야 함. 누르지는 않는다 (화면 테스트는 읽기 전용).
      try { await page.getByRole("button", { name: "승인", exact: true }).first().waitFor({ state: "visible", timeout: 15000 }); }
      catch { problems.push("[briefing] 승인 대기 계획의 '승인' 버튼이 보이지 않음"); }
      if (!(await page.locator('a[href$="/issues/13"]').count())) problems.push("[briefing] 승인 대기 계획(#13)의 '계획 보기' 링크가 없음");
    }
    if (t.name === "briefing") {
      // 아이디어함: 저장소가 2개(orch-screens·orch-second)라 프로젝트 칩 줄이 보임, 관리자에게 입력창(항목·내 의견·등록)이 보임. 등록은 누르지 않는다 (읽기 전용).
      {
        const chips = page.getByRole("group", { name: "프로젝트 필터" });
        if (!(await chips.count())) problems.push("[briefing] 프로젝트가 2개인데 필터 칩 줄이 없음");
        else for (const c of ["전체", "orch-screens", "orch-second"]) if (!(await chips.getByRole("button", { name: new RegExp(c) }).count())) problems.push(`[briefing] 프로젝트 필터 칩 '${c}' 이 없음`);
      }
      for (const [label, el] of [["항목", page.getByLabel("항목", { exact: false })], ["내 의견", page.getByLabel("내 의견", { exact: false })], ["등록", page.getByRole("button", { name: "등록", exact: true })]]) {
        try { await el.first().waitFor({ state: "visible", timeout: 5000 }); } catch { problems.push(`[briefing] 아이디어 입력창의 '${label}' 가 보이지 않음`); }
      }
      // 날짜는 요일 형식 (예: 11/21(토) 14:00 KST)
      const dates = await page.locator('article[data-testid^="orch-idea-"]').first().innerText();
      if (!/\d{1,2}\/\d{1,2}\([월화수목금토일]\) \d{2}:\d{2} KST/.test(dates)) problems.push(`[briefing] 아이디어 카드 날짜가 요일 형식이 아님: ${JSON.stringify(dates.slice(0, 200))}`);
      if (!(await page.locator('a[href$="/issues/21"]').count())) problems.push("[briefing] 아이디어(#21) '원문 보기' 링크가 없음");
      // 본문 앞 이름: 자동 모드가 찾은 일(#23)은 '내 의견'이 아니고, 본문은 같은 말·별표·엔진 표식 없이 '왜: …'부터 보임. 내가 쓴 것(#22)은 그대로 '내 의견'.
      const ideaText = async (n) => (await page.getByTestId(`orch-idea-orch-screens-${n}`).textContent()) ?? "";
      const found = await ideaText(23), own = await ideaText(22);
      if (found.split("자동 모드가 찾은 일").length !== 2 || !found.includes("왜: 시험용 까닭") || /내 의견|orch-found|\*\*/.test(found)) problems.push(`[briefing] 자동 모드가 찾은 아이디어(#23)의 이름·본문이 다름 (${found.slice(0, 400)})`);
      if (!own.includes("내 의견 · 중요한 알림만")) problems.push(`[briefing] 내가 쓴 아이디어(#22) 앞에 '내 의견' 이 없음 (${own.slice(0, 200)})`);
    }
    if (t.name === "agents") {
      // AI 팀 탭 맨 위 '지금 일하는 AI' 카드(사용자가 고른 시안, 12-24): 프로젝트마다 저장소 이름·개수, 작업마다 이름 한 줄 + 작은 글 한 줄, 쉬는 AI는 한 줄로 모음.
      const text1 = async (loc) => ((await loc.textContent()) ?? "").replace(/\s+/g, " ").trim();
      if (!(await page.getByRole("heading", { name: "지금 일하는 AI" }).count())) problems.push("[agents] '지금 일하는 AI' 제목이 없음");
      // 작업마다 [이름, 작은 글]. 프로젝트 이름은 줄이지 않은 저장소 이름.
      for (const [name, works] of [
        ["orch-screens", [["상황판 시험 작업", "Sonnet · 구현 중 2/3 · #11"], ["승인 대기 시험 작업", "나 · 반영 승인 대기 · #12"]]],
        ["orch-second", [["의견 보내기 멈춤 고치기", "Sonnet · 구현 중 1/2 · #31"], ["의견 보내기 멈춤 고치기", "Codex · 검수 중 2/2 · #31"], ["둘째저장소 검수 작업", "Codex · 검수 중 2/2 · #32"], ["구조 탭 설명 글 고치기", "나 · 반영 승인 대기 · #33"], ["다음 계획 쓰는 중", "Codex · Actions"]]],
        ["orch-third", [["셋째저장소 카드 작업", "Opus · 검수 중 1/1 · #41"]]],
      ]) {
        const row = page.getByTestId(`orch-agents-project-${name}`);
        const head = await text1(row.locator(":scope > div").first());
        if (head !== `${name} ${works.length}개`) problems.push(`[agents] '지금 일하는 AI' 줄 머리가 '${name} ${works.length}개' 가 아님 (${head})`);
        const got = await row.getByTestId("orch-agent-work").evaluateAll((els) => els.map((e) => [...e.querySelectorAll("summary > span")].map((x) => (x.textContent ?? "").replace(/\s+/g, " ").trim())));
        if (JSON.stringify(got) !== JSON.stringify(works)) problems.push(`[agents] '지금 일하는 AI' ${name} 작업이 ${JSON.stringify(works)} 가 아님 (${JSON.stringify(got)})`);
      }
      // 일이 없는 프로젝트도 일하는 프로젝트 아래에 '쉬는 중'으로(사용자 12-24 "보이게 하고 쉬는중 이렇게")
      const heads = await page.locator('[data-testid^="orch-agents-project-"] > div').evaluateAll((els) => els.map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim()));
      if (heads.join(" / ") !== "orch-screens 2개 / orch-second 5개 / orch-third 1개 / orch-fourth 쉬는 중") problems.push(`[agents] '지금 일하는 AI' 프로젝트 줄이 넷(일하는 셋, 쉬는 하나) 차례가 아님 (${heads.join(" / ")})`);
      const idle = await page.getByTestId("orch-agents-idle").locator("p").evaluateAll((els) => els.map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim()));
      if (idle.join(" / ") !== "OFF Fable") problems.push(`[agents] 쉬는 AI 줄이 'OFF Fable' 이 아님 (${idle.join(" / ")})`);
      // 긴 설명과 원문 링크는 눌렀을 때만
      const work = page.getByTestId("orch-agents-project-orch-second").getByTestId("orch-agent-work").nth(3);
      const goalText = work.getByText("둘째저장소 승인 작업"), issueLink = work.locator('a[href$="/issues/33"][target="_blank"]');
      if ((await goalText.isVisible()) || (await issueLink.isVisible())) problems.push("[agents] 작업 설명이 누르기 전에 보임");
      await work.locator("summary").click();
      if (!(await goalText.isVisible()) || !(await issueLink.isVisible())) problems.push("[agents] 작업을 눌러도 설명과 Issue 링크가 안 보임");
      await work.locator("summary").click();
      // 맨 위: 'AI 사용량' 보다 위
      const nowTop = await page.getByRole("heading", { name: "지금 일하는 AI" }).evaluate((h) => h.getBoundingClientRect().top);
      const usageTop = await page.getByRole("heading", { name: "AI 사용량" }).evaluate((h) => h.getBoundingClientRect().top);
      if (nowTop >= usageTop) problems.push("[agents] '지금 일하는 AI' 가 'AI 사용량' 보다 위에 있지 않음");
      // 스위치 카드 (관리자 + 쓰기 토큰): 스위치·'모두 맞추기'는 눌 수 있는 상태. 누르지는 않는다 (읽기 전용).
      const sc = await checkSwitchCard("agents");
      if (sc) {
        if (!(await sc.align.isEnabled().catch(() => false))) problems.push("[agents] 관리자 세션에서 '모두 맞추기' 가 비활성");
        if (!(await sc.sec.getByRole("switch", { name: "Codex 검수" }).isEnabled())) problems.push("[agents] 관리자 세션에서 Codex 스위치가 비활성");
      }
    }
    if (t.name === "projects") {
      // 홈에는 '지금 일하는 AI' 가 없다 (AI 팀 탭으로 옮김)
      if ((await page.getByRole("heading", { name: "지금 일하는 AI" }).count()) || (await page.getByTestId("orch-agents").count())) problems.push("[projects] 홈에 '지금 일하는 AI' 가 있음 (AI 팀 탭에만 있어야 함)");
      // 기본 상태: 인프라·확장 목록, 단계 줄 4개, 작업 항목 모두 접힘 (줄의 요약·개수만 보임).
      for (const hidden of ["로드맵시험 저장소", "확장시험 두번째 저장소", "알파공정 2단계 제목", "알파공정 3단계 확인항목", "3.10 독립 검수", "알림 모아보기", "승인 기다리는 시험 계획", "상황판 시험 작업", "전체 39과정 중", "개발 여부를 정함"]) {
        if (await page.getByText(hidden).first().isVisible()) problems.push(`[projects] 접힌 내용 '${hidden}' 이 기본 상태에서 보임`);
      }
      const card = page.getByTestId("orch-project-orch-screens");
      const flat = async (loc) => ((await loc.textContent()) ?? "").replace(/\s+/g, " ").trim();
      // 카드 머리: '배포 대기 4 · 완료 기록' (compare first-parent 커밋 4개), '완료 기록' 은 /patch-notes 링크
      const head = await flat(card.getByTestId("orch-deploy-pending"));
      if (!head.startsWith("배포 대기 4 · 완료 기록")) problems.push(`[projects] 카드 머리가 '배포 대기 4 · 완료 기록' 이 아님 (${head})`);
      const doneLink = card.getByRole("link", { name: "완료 기록" });
      if (!(await doneLink.isVisible()) || !/\/patch-notes$/.test((await doneLink.getAttribute("href")) ?? "")) problems.push("[projects] '완료 기록' 이 /patch-notes 로 가는 링크가 아님");
      // 남은 할 일 (fixtures, 지금 과정도 남은 것으로 셈, 아이디어는 '추가 검토'라 제외): 계획 #13 2.8→2+16+8=26, #11 3.7→10+8=18, #12 4.7→2 = 46
      const remain = await flat(card.getByTestId("orch-remaining"));
      if (remain !== "남은 할 일 46과정 · 단계별 · 직접 할 일 2건") problems.push(`[projects] '남은 할 일 46과정 · 단계별 · 직접 할 일 2건' 이 아님 (${remain})`);
      // 직접 할 일: 인프라 중 안 끝난 것(fixtures 0.2 진행 · 0.3 할 일), 확장은 넣지 않음
      const todoText = await flat(card.getByTestId("orch-todo"));
      if (!todoText.startsWith("직접 할 일 2") || !todoText.includes("0.2") || !todoText.includes("0.3") || todoText.includes("6.1")) problems.push(`[projects] '직접 할 일' 이 인프라 미완료 2건이 아님 (${todoText})`);
      // 3칸(계획·개발·통합): 단계 안 남은 과정(여럿이면 가장 많이 남은 값)/단계 세부 개수. 검토는 칸 없이 아래 '추가 검토'
      const CELLS = [[2, "계획2/9"], [3, "개발10/16"], [4, "통합2/8"]];
      for (const [n, want] of CELLS) {
        const got = (await flat(card.getByTestId(`orch-cell-${n}`))).replace(/ /g, "");
        if (got !== want) problems.push(`[projects] ${n}번 칸이 '${want}' 이 아님 (${got})`);
      }
      if (await card.getByTestId("orch-cell-5").count() || await card.getByTestId("orch-cell-1").count()) problems.push("[projects] 1번·5번 칸이 있음 (계획·개발·통합 3칸이어야 함)");
      // 추가 검토는 작업 흐름 아래 따로
      const reviewSec = card.getByTestId("orch-review");
      if (!(await reviewSec.count()) || !(await reviewSec.getByTestId("orch-stage-1").count())) problems.push("[projects] '추가 검토' 절에 1 검토 줄이 없음");
      if (await card.getByTestId("orch-flow").getByTestId("orch-stage-1").count()) problems.push("[projects] 1 검토 줄이 작업 흐름 안에 있음 (따로 있어야 함)");
      // 단계 줄 4개 '번호 단계 #번호… 상태 · 개수' (5 완료 없음), 기본 접힘
      const rowCount = await card.locator('[data-testid^="orch-stage-"]:not([data-testid^="orch-stage-process"])').count();
      if (rowCount !== 4) problems.push(`[projects] 단계 줄이 4개가 아님 (${rowCount})`);
      const ROWS = [[1, "검토", "#23 · #22 · #21 의견 수집 중", 3], [2, "계획", "#13 승인 대기", 1], [3, "개발", "#11 구현 중 · Step 2/3", 1], [4, "통합", "#12 반영 승인 대기", 1]];
      for (const [n, title, note, count] of ROWS) {
        const row = card.getByTestId(`orch-stage-${n}`);
        const line = await flat(row.locator(":scope > summary"));
        if (!line.startsWith(`${n} ${title} ${note}`) || !line.endsWith(`· ${count}`)) problems.push(`[projects] 단계 줄이 '${n} ${title} ${note} … · ${count}' 이 아님 (${line})`);
        if (n === 4 && !line.includes("확인 필요 1")) problems.push(`[projects] 4 통합 줄에 '확인 필요 1' 이 없음 (${line})`);
        if (await row.evaluate((el) => el.open)) problems.push(`[projects] '${n} ${title}' 줄이 기본 상태에서 펼쳐져 있음`);
      }
      // 항목이 제 줄에 있는지: 1 아이디어 3개, 2 계획, 3 구현 중 run, 4 반영 승인 대기 run (끝난 run 은 없음)
      const inStage = async (n) => card.getByTestId(`orch-stage-${n}`).locator('[data-testid^="orch-run-orch"], [data-testid^="orch-plan-"], [data-testid^="orch-idea-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
      const PLACED = { 1: "orch-idea-orch-screens-23,orch-idea-orch-screens-22,orch-idea-orch-screens-21", 2: "orch-plan-orch-screens-13", 3: "orch-run-orch-screens-11", 4: "orch-run-orch-screens-12" };
      for (const [n, want] of Object.entries(PLACED)) {
        const got = (await inStage(n)).join();
        if (got !== want) problems.push(`[projects] ${n}줄 항목이 '${want}' 이 아님 (${got})`);
      }
      // 작업 카드 (줄은 접혀 있으므로 textContent): '지금 S.K 세부이름 · Step k/N' 과 '전체 39과정 중 x 완료 · 남은 y (…)'
      const RUNS = [
        [3, 11, "#11 상황판 시험 작업", "지금 3.7 구현 · Step 2/3", "전체 39과정 중 21 완료 · 남은 18 (개발 10 · 통합 8)"],
        [4, 12, "#12 승인 대기 시험 작업", "지금 4.7 반영·승인 · Step 2/2", "전체 39과정 중 37 완료 · 남은 2 (통합 2)"],
      ];
      for (const [n, num, title, now, total] of RUNS) {
        const item = card.getByTestId(`orch-stage-${n}`).getByTestId(`orch-run-orch-screens-${num}`);
        const text = await flat(item);
        for (const want of [title, now, total]) if (!text.includes(want)) problems.push(`[projects] #${num} 작업 카드에 '${want}' 이 없음 (${text.slice(0, 200)})`);
        if (!(await item.locator('[role="progressbar"][aria-label="전체 과정"]').count())) problems.push(`[projects] #${num} 작업 카드에 전체 과정 막대가 없음`);
      }
      if (!(await page.getByTestId("orch-run-orch-screens-12").getByText("사용자 확인 필요").count())) problems.push("[projects] #12 작업 카드에 '사용자 확인 필요' 배지가 없음");
      if (!(await page.getByTestId("orch-plan-orch-screens-13").locator('a[href$="/issues/13"]').count())) problems.push("[projects] 계획(#13) 항목에 '열기' 링크가 없음");
      // 인프라 1/3 (완료 1개 / 3개) ─ 막대 ─ 확장 0/1 (na 제외) 한 줄
      const roadLine = await flat(card.getByTestId("orch-roadmap").locator(":scope > summary"));
      if (!/^인프라 1\/3 확장 0\/1$/.test(roadLine)) problems.push(`[projects] 로드맵 줄이 '인프라 1/3 ─ 확장 0/1' 이 아님 (${roadLine})`);
      // 기본 상태 높이: 360x800 에서 첫 프로젝트 카드 600px 이하
      await page.setViewportSize({ width: 360, height: 800 });
      await page.waitForTimeout(150);
      const cardH = await page.getByTestId("orch-project-orch-screens").evaluate((el) => (el.parentElement ?? el).getBoundingClientRect().height);
      console.log(`projects: 첫 프로젝트 카드 높이 ${Math.round(cardH)}px (360x800, 기본 상태)`);
      if (cardH > 600) problems.push(`[projects] 360x800 에서 첫 프로젝트 카드 높이 ${Math.round(cardH)}px > 600px`);
      await page.setViewportSize({ width: 390, height: 844 });
      // 'PM에게 말하기' 바로가기: 새 창 링크
      const pmLink = page.getByRole("link", { name: "PM에게 말하기" });
      if (!(await pmLink.isVisible())) problems.push("[projects] 'PM에게 말하기' 링크가 보이지 않음");
      else if ((await pmLink.getAttribute("target")) !== "_blank" || !/noreferrer/.test((await pmLink.getAttribute("rel")) ?? "") || !/^https?:\/\//.test((await pmLink.getAttribute("href")) ?? "")) problems.push("[projects] 'PM에게 말하기' 링크가 새 창(_blank, noreferrer, http 주소)이 아님");
      // 새로고침 버튼: 보이고, 누르면(GET 만 발생) '방금 갱신' 시각이 나와야 함
      const refreshBtn = page.getByRole("button", { name: "새로고침", exact: true });
      if (!(await refreshBtn.isVisible())) problems.push("[projects] '새로고침' 버튼이 보이지 않음");
      else {
        await refreshBtn.click();
        try { await page.getByText("방금 갱신", { exact: false }).first().waitFor({ state: "visible", timeout: 10000 }); }
        catch { problems.push("[projects] 새로고침을 눌러도 '방금 갱신' 이 안 보임"); }

        // 캐시 적중 + 새로고침 우회: 카드 orch-screens 머리의 '배포 대기 N'(compare prod-deployed...main 응답에서 옴)을 쓴다.
        // (1) 지금 표시 기록 (2) 가짜 GitHub compare 응답을 커밋 2개로 바꿈 (3) 일반 GET(페이지 다시 열기) → compare 조회 0회·값 그대로
        // (4) '새로고침' → URL 에 fresh=1 인 GET (5) '배포 대기 2' 표시. 끝에서 덮어쓰기를 지우고 다시 새로고침해 '배포 대기 4' 로 되돌린다.
        const comparePath = `/repos/${REPO}/compare/prod-deployed...main`;
        const pendingSel = '[data-testid="orch-project-orch-screens"] [data-testid="orch-deploy-pending"]';
        const pendingText = async () => ((await page.locator(pendingSel).first().textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
        const waitPending = (want) => page.waitForFunction(([sel, w]) => (document.querySelector(sel)?.textContent ?? "").includes(w), [pendingSel, want], { timeout: 15000 });
        const shown = await pendingText(); // (1)
        if (!shown.startsWith("배포 대기 4")) problems.push(`[projects] 캐시 검사 전 '배포 대기 4' 가 아님 (${shown})`);
        const sha = (n) => `${n}`.padStart(40, "0");
        ghOverrides.set(comparePath, { status: 200, body: { status: "ahead", commits: [ // (2) first-parent 2개 → '배포 대기 2'
          { sha: sha(1), parents: [{ sha: sha(90) }], commit: { message: "docs: 메모 정리" } },
          { sha: sha(2), parents: [{ sha: sha(1) }, { sha: sha(91) }], commit: { message: "Merge pull request #98 from example/orch/run-10" } },
        ] } });
        try {
          // (3) 일반 GET: 페이지를 다시 열어 fresh=1 없는 GET /api/orch 응답 하나를 기다린다
          const n0 = ghCalls.length;
          const plain = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === "/api/orch" && !new URL(r.url()).searchParams.has("fresh"), { timeout: 20000 });
          await page.reload();
          const resp = await plain.catch(() => null);
          let cacheOk = Boolean(resp);
          if (resp) {
            const j = await resp.json().catch(() => null);
            const mine = j?.repos?.find?.((x) => x?.repo === REPO);
            if (mine?.deployPending !== 4) cacheOk = false;
          }
          try { await waitPending("배포 대기"); } catch {}
          await page.waitForTimeout(300);
          const added = ghCalls.slice(n0).filter((c) => c.startsWith(`GET ${comparePath}`));
          if (!cacheOk || added.length || (await pendingText()) !== shown) problems.push(`[projects] 일반 GET 이 캐시를 쓰지 않음 (응답 ${resp ? "있음" : "없음"}, compare 조회 ${added.length}회, 표시 '${await pendingText()}')`);
          // (4) 새로고침 → fresh=1
          const freshReq = page.waitForRequest((r) => r.method() === "GET" && new URL(r.url()).pathname === "/api/orch" && new URL(r.url()).searchParams.get("fresh") === "1", { timeout: 10000 });
          await page.getByRole("button", { name: "새로고침", exact: true }).click();
          if (!(await freshReq.then(() => true, () => false))) problems.push("[projects] 새로고침이 fresh=1 을 보내지 않음");
          // (5) 바뀐 값
          try { await waitPending("배포 대기 2"); }
          catch { problems.push(`[projects] 새로고침 뒤 바뀐 값이 안 보임 (${await pendingText()})`); }
        } finally {
          ghOverrides.delete(comparePath);
        }
        await page.getByRole("button", { name: "새로고침", exact: true }).click();
        try { await waitPending("배포 대기 4"); }
        catch { problems.push(`[projects] compare 덮어쓰기를 되돌린 뒤 '배포 대기 4' 가 안 보임 (${await pendingText()})`); }
        try { await page.getByText("방금 갱신", { exact: false }).first().waitFor({ state: "visible", timeout: 10000 }); } catch {}
      }
    }
    for (const text of t.forbid) if (await page.getByText(text, { exact: false }).count()) problems.push(`[${t.name}] '${text}' 가 보임`);
    // 밝은 테마 + Pretendard: body 배경 rgb(246, 247, 249), 글꼴에 Pretendard
    const bodyStyle = await page.evaluate(() => { const cs = getComputedStyle(document.body); return { bg: cs.backgroundColor, font: cs.fontFamily }; });
    if (bodyStyle.bg !== "rgb(246, 247, 249)") problems.push(`[${t.name}] body 배경이 rgb(246, 247, 249) 가 아님 (${bodyStyle.bg})`);
    if (!bodyStyle.font.includes("Pretendard")) problems.push(`[${t.name}] body 글꼴에 Pretendard 가 없음 (${bodyStyle.font})`);
    // 하단 탭 아이콘은 SVG (글자 기호 아님)
    const navSvgs = await page.getByRole("navigation", { name: "주 메뉴" }).locator("a svg").count();
    if (navSvgs !== TABS.length) problems.push(`[${t.name}] 하단 탭 SVG 아이콘이 ${TABS.length}개가 아님 (${navSvgs})`);
    const active = await page.getByRole("navigation", { name: "주 메뉴" }).locator('[aria-current="page"]').allInnerTexts();
    if (!active.some((a) => a.includes(t.nav))) problems.push(`[${t.name}] 활성 탭 표시가 '${t.nav}' 아님 (${active.join(",")})`);
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: 844 });
      await page.waitForTimeout(150);
      if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`[${t.name}] ${w}px 에서 가로 넘침`);
      // 2.104.4 재발 방지: 단어 중간 줄바꿈("주/간/잠/금", "대신 구/현") 금지. 사진을 사람이 보기 전에 기계가 먼저 잡는다.
      for (const b of await brokenWords(page)) problems.push(`[${t.name}] ${w}px 에서 단어 중간 줄바꿈: '${b}'`);
      if (t.name === "agents") {
        for (const b of await badWorkLines(page)) problems.push(`[agents] ${w}px 에서 작업 글이 한 줄이 아님: '${b}'`);
        const one = await page.getByTestId("weekly-lock-label").evaluate((el) => { const lh = parseFloat(getComputedStyle(el).lineHeight) || 20; return el.getBoundingClientRect().height <= lh * 1.5; }).catch(() => false);
        if (!one) problems.push(`[agents] ${w}px 에서 '주간 잠금' 이름이 한 줄이 아님`);
        // 2.104.14·2.106.2 재발 방지: 주간 잠금 선택 칸이 얇아 보임 → 48px·44px도 높음(사용자 12-18). 40~42px 밖이면 실패.
        const capH = await page.getByTestId("weekly-lock-cap").evaluate((el) => el.getBoundingClientRect().height).catch(() => 0);
        if (capH && (capH < CAP_MIN_H || capH > CAP_MAX_H)) problems.push(`[agents] ${w}px 에서 '주간 잠금' 선택 칸 높이 ${Math.round(capH)}px (${CAP_MIN_H}~${CAP_MAX_H}px 이어야 함)`);
      }
      fs.mkdirSync(OUT, { recursive: true });
      const file = path.join(OUT, `${t.name}-${w}.png`);
      await shoot(page, { path: file, fullPage: true });
      shots.push(path.relative(ROOT, file));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    if (t.name === "architecture") {
      // 구조 탭: 카드 4개(자기 · orch-second · orch-third · orch-fourth), 처음엔 모두 접힘. 기존 구조 문구 검사는 자기 카드를 '펼친 뒤'에 한다.
      const cardOf = (n) => page.getByTestId(`arch-project-${n}`);
      const tog = (n) => cardOf(n).getByTestId("arch-toggle");
      const noteOf = async (n) => (((await cardOf(n).getByTestId("arch-note").textContent()) ?? "").replace(/\s+/g, " ").trim());
      const SELF = "self";
      if ((await page.getByTestId("arch-project-self").count()) !== 1) problems.push("[architecture] 자기 저장소 카드가 없음");
      for (const n of [SELF, "orch-second", "orch-third", "orch-fourth"]) {
        if (!(await cardOf(n).count())) { problems.push(`[architecture] '${n}' 카드가 없음`); continue; }
        if ((await tog(n).getAttribute("aria-expanded")) !== "false") problems.push(`[architecture] '${n}' 카드가 처음부터 펼쳐져 있음`);
        const ctl = await tog(n).getAttribute("aria-controls");
        if (!ctl || ctl !== (await cardOf(n).getByTestId("arch-body").getAttribute("id"))) problems.push(`[architecture] '${n}' aria-controls 가 본문 id 와 다름`);
        const box = await tog(n).boundingBox();
        if (!box || box.height < 44) problems.push(`[architecture] '${n}' 머리 버튼 높이 ${box?.height}px < 44px`);
      }
      if (await page.getByTestId("arch-diagram").count()) problems.push("[architecture] 접힌 상태인데 구조도(arch-diagram)가 있음");
      for (const h of ["배포 · 비밀값", "보조 도구", "둘째구조 글과 표 시험"]) if (await page.getByText(h, { exact: false }).count()) problems.push(`[architecture] 접힌 상태인데 섹션 머리 '${h}' 이 보임`);
      if ((await noteOf(SELF)) !== "요청만 하면 AI 팀이 계획부터 반영까지 알아서 개발") problems.push(`[architecture] 자기 카드 목적 문구가 다름 (${await noteOf(SELF)})`);
      if ((await noteOf("orch-second")) !== "둘째 프로젝트의 시험용 구조 문서") problems.push(`[architecture] orch-second purpose 가 다름 (${await noteOf("orch-second")})`);
      if (!(await noteOf("orch-third")).startsWith("구조 문서 없음")) problems.push(`[architecture] orch-third 문구가 '구조 문서 없음' 이 아님 (${await noteOf("orch-third")})`);
      if (!(await noteOf("orch-fourth")).startsWith("구조 읽기 실패")) problems.push(`[architecture] orch-fourth 문구가 '구조 읽기 실패' 가 아님 (${await noteOf("orch-fourth")})`);
      if (!/text-danger/.test((await cardOf("orch-fourth").getByTestId("arch-note").getAttribute("class")) ?? "")) problems.push("[architecture] 구조 읽기 실패 문구가 danger 색이 아님");
      // 자기 카드를 펼친다: 기존 구조 탭 문구 5개 + 구조도
      await tog(SELF).click();
      for (const text of ["아키텍처", "배포 · 비밀값", "보조 도구", "Impeccable", "Playwright", "매시 7·27·47분", "멈추면 바로", "자동 모드일 때 Codex PM", "자동으로 풀 수 있으면", "사람 판단 요청", "최종 PR 문제·3회 소진", "재감사 없이 시작", "deploy 워크플로"]) {
        try { await page.getByText(text, { exact: false }).first().waitFor({ timeout: 15000 }); }
        catch { problems.push(`[architecture] 자기 카드를 펼쳐도 '${text}' 가 보이지 않음`); }
      }
      if ((await page.getByText("20분마다", { exact: false }).count()) || (await page.getByText("예약 작업", { exact: false }).count())) problems.push("[architecture] 옛 순찰·점검 문구가 남아 있음");
      if (!(await page.getByTestId("arch-diagram").count())) problems.push("[architecture] 자기 카드를 펼쳐도 arch-diagram 이 없음");
      // orch-second 를 펼친다: 섹션 2개, 표, svg, 글자는 같은 g 의 rect 안
      await tog("orch-second").click();
      const sec2 = cardOf("orch-second");
      try { await sec2.locator("svg[role=img]").waitFor({ timeout: 10000 }); } catch { problems.push("[architecture] orch-second 를 펼쳐도 svg[role=img] 가 없음"); }
      if ((await sec2.locator("section").count()) !== 2) problems.push(`[architecture] orch-second 섹션이 2개가 아님 (${await sec2.locator("section").count()})`);
      if ((await sec2.locator("table").count()) !== 1) problems.push("[architecture] orch-second 표가 1개가 아님");
      if ((await sec2.locator("svg[role=img]").getAttribute("aria-label")) !== "둘째구조 시험 그림") problems.push("[architecture] 다이어그램 aria-label 이 다름");
      if ((await sec2.locator("svg[role=img] g").count()) !== 4) problems.push(`[architecture] 다이어그램 상자(g)가 4개가 아님 (${await sec2.locator("svg[role=img] g").count()})`);
      if ((await sec2.locator("svg[role=img] polyline").count()) !== 3) problems.push("[architecture] 다이어그램 화살표가 3개가 아님");
      const bad = await sec2.locator("svg[role=img]").evaluate((svg) => {
        const out = [];
        let withText = 0;
        svg.querySelectorAll("g").forEach((g, i) => {
          const rect = g.querySelector("rect"), r = rect.getBBox();
          g.querySelectorAll("text").forEach((t) => {
            withText++;
            const b = t.getBBox();
            if (b.x < r.x - 0.5 || b.y < r.y - 0.5 || b.x + b.width > r.x + r.width + 0.5 || b.y + b.height > r.y + r.height + 0.5) out.push(`상자 ${i + 1}: 글자 ${JSON.stringify(t.textContent)} (${b.x.toFixed(1)},${b.y.toFixed(1)},${b.width.toFixed(1)}×${b.height.toFixed(1)}) 가 상자 (${r.x},${r.y},${r.width}×${r.height}) 밖`);
          });
        });
        if (withText !== 3) out.push(`글자가 있는 줄이 3개가 아님 (${withText}): 폭 16 상자와 높이 18 상자는 글자가 없어야 함`);
        return out;
      });
      for (const b of bad) problems.push(`[architecture] ${b}`);
      const narrow = await sec2.locator("svg[role=img] g").nth(1).locator("text").allTextContents();
      if (narrow.join("") !== "좁…") problems.push(`[architecture] 좁은 상자(w 40) 글자가 '좁…' 이 아님 (${narrow.join("|")})`);
      const syncOpen = () => page.evaluate(() => localStorage.getItem("orch.arch.open"));
      for (const w of WIDTHS) {
        await page.setViewportSize({ width: w, height: 844 });
        await page.waitForTimeout(150);
        if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`[architecture-expanded] ${w}px 에서 가로 넘침`);
        const cell = await sec2.locator("td").filter({ hasText: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd" }).evaluate((td) => ({ r: td.getBoundingClientRect().right, tr: td.closest("table").getBoundingClientRect().right, vw: document.documentElement.clientWidth, sw: td.scrollWidth, cw: td.clientWidth }));
        if (cell.r > cell.vw || cell.r > cell.tr + 0.5 || cell.sw > cell.cw + 1) problems.push(`[architecture-expanded] ${w}px 에서 긴 단일 문자열 칸이 넘침 (${JSON.stringify(cell)})`);
        const file = path.join(OUT, `architecture-expanded-${w}.png`);
        await shoot(page, { path: file, fullPage: true });
        shots.push(path.relative(ROOT, file));
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const saved = JSON.parse((await syncOpen()) ?? "[]");
      if (![SELF, "example/orch-second"].every((x) => saved.includes(x))) problems.push(`[architecture] localStorage 'orch.arch.open' 값이 다름 (${JSON.stringify(saved)})`);
      await page.reload();
      try { await page.waitForFunction(() => document.querySelector('[data-testid="arch-project-orch-second"] [data-testid="arch-toggle"]')?.getAttribute("aria-expanded") === "true", null, { timeout: 15000 }); }
      catch { problems.push("[architecture] 새로고침 뒤 orch-second 펼침이 유지되지 않음"); }
      if ((await tog(SELF).getAttribute("aria-expanded")) !== "true") problems.push("[architecture] 새로고침 뒤 자기 카드 펼침이 유지되지 않음");
      if ((await tog("orch-third").getAttribute("aria-expanded")) !== "false") problems.push("[architecture] 새로고침 뒤 펼치지 않은 카드가 펼쳐져 있음");
    }
    if (t.name === "projects") {
      const card =page.getByTestId("orch-project-orch-screens"); // 저장소가 둘이므로 단계 줄·로드맵은 첫 카드 안에서만 찾는다
      // 펼친 상태: 인프라·확장 목록 · 단계 줄 4개(설명·세부 과정·항목 카드) · 작업 카드의 스텝 보기 · 대기 스텝
      const expand = async (summary, shown, what) => {
        await summary.click();
        try { await page.getByText(shown).first().waitFor({ state: "visible", timeout: 5000 }); }
        catch { problems.push(`[projects] ${what} 를 펼쳐도 '${shown}' 이 안 보임`); }
      };
      // ':scope > summary': 펼친 작업 카드 안에는 스텝 <summary> 도 있으므로 바로 아래 summary 만 고른다
      await expand(card.getByTestId("orch-roadmap").locator(":scope > summary"), "0.1 로드맵시험 저장소", "'인프라 · 확장' 줄");
      for (const item of ["0.2 로드맵시험 배포", "0.3 로드맵시험 알림", "6.1 확장시험 두번째 저장소"]) {
        if (!(await page.getByText(item).first().isVisible())) problems.push(`[projects] 인프라·확장 줄을 펼쳐도 '${item}' 이 안 보임`);
      }
      await expand(card.getByTestId("orch-stage-1").locator(":scope > summary"), "알림 모아보기", "'1 검토'");
      await expand(card.getByTestId("orch-stage-2").locator(":scope > summary"), "승인 기다리는 시험 계획", "'2 계획'");
      await expand(card.getByTestId("orch-stage-3").locator(":scope > summary"), "상황판 시험 작업", "'3 개발'");
      // 펼친 줄에는 단계 설명이 보임
      for (const d of ["개발 여부를 정함", "감사 후 사용자 승인", "독립 검수 → CI"]) {
        if (!(await page.getByText(d).first().isVisible())) problems.push(`[projects] 펼친 줄의 단계 설명 '${d}' 이 보이지 않음`);
      }
      // 세부 과정: 3 개발 16개, 지금 있는 3.7 은 굵게 + '#11' 꼬리표
      const proc3 = card.getByTestId("orch-stage-process-3").locator("li");
      if ((await proc3.count()) !== 16) problems.push(`[projects] 3 개발 세부 과정이 16개가 아님 (${await proc3.count()})`);
      if (!/font-bold/.test((await proc3.nth(6).getAttribute("class")) ?? "") || !((await proc3.nth(6).textContent()) ?? "").includes("#11")) problems.push("[projects] 3 개발 세부 과정에서 지금 위치(3.7 구현)가 굵게+'#11' 로 표시되지 않음");
      if (!(await page.getByText("전체 39과정 중 21 완료").first().isVisible())) problems.push("[projects] 3 개발을 펼쳐도 #11 작업 카드의 '전체 39과정 중' 이 안 보임");
      await expand(card.getByTestId("orch-stage-4").locator(":scope > summary"), "충돌 처리 후 main 반영", "'4 통합'");
      if (!(await card.getByTestId("orch-run-orch-screens-12").isVisible())) problems.push("[projects] 4 통합을 펼쳐도 #12 작업 카드가 안 보임");
      await expand(card.getByTestId("orch-run-steps-orch-screens-11").locator(":scope > summary"), "알파공정 2단계 확인항목", "#11 작업 카드의 '스텝 보기'");
      for (const text of ["스텝 1/3 통과", "지금 2번"]) {
        if (!(await page.getByText(text).first().isVisible())) problems.push(`[projects] #11 스텝 보기를 펼쳐도 '${text}' 이 안 보임`);
      }
      await page.getByText("Step 3. 알파공정 3단계 제목").click();
      try { await page.getByText("알파공정 3단계 확인항목").waitFor({ state: "visible", timeout: 5000 }); }
      catch { problems.push("[projects] 대기 스텝을 눌러도 할 일이 안 보임"); }
      for (const w of WIDTHS) {
        await page.setViewportSize({ width: w, height: 844 });
        await page.waitForTimeout(150);
        if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`[projects-expanded] ${w}px 에서 가로 넘침`);
        const file = path.join(OUT, `projects-expanded-${w}.png`);
        await shoot(page, { path: file, fullPage: true });
        shots.push(path.relative(ROOT, file));
      }
      await page.setViewportSize({ width: 390, height: 844 });

      // 다른 프로젝트 화면 링크: orch-second(roadmap app, label 없음) → '대시보드 열기' 새 탭, 자기 저장소(ORCH_SELF_REPO=orch-screens)는 app 이 있어도 링크 없음
      const second = page.getByTestId("orch-project-orch-second");
      const appLink = second.getByTestId("orch-app-link");
      if ((await appLink.count()) !== 1) problems.push(`[projects] orch-second 카드에 '대시보드 열기' 링크가 1개가 아님 (${await appLink.count()})`);
      else {
        const [href, target, rel, text, inButton] = [await appLink.getAttribute("href"), await appLink.getAttribute("target"), (await appLink.getAttribute("rel")) ?? "", ((await appLink.textContent()) ?? "").trim(), await appLink.evaluate((el) => !!el.closest("button"))];
        if (href !== "https://example.com/") problems.push(`[projects] orch-second '대시보드 열기' href 가 https://example.com/ 이 아님 (${href})`);
        if (text !== "대시보드 열기") problems.push(`[projects] orch-second 링크 글자가 '대시보드 열기' 가 아님 (${text})`);
        if (target !== "_blank" || !/noreferrer/.test(rel)) problems.push("[projects] '대시보드 열기' 링크가 새 탭(_blank, noreferrer)이 아님");
        if (inButton) problems.push("[projects] '대시보드 열기' 링크가 접기 버튼 안에 있음");
        if (!(await appLink.isVisible())) problems.push("[projects] '대시보드 열기' 링크가 보이지 않음");
      }
      if (await card.getByTestId("orch-app-link").count()) problems.push("[projects] 자기 저장소(orch-screens) 카드에 '대시보드 열기' 링크가 있음");

      // orch-third: compare 404(태그 prod-deployed 없음) → '배포 완료 · 완료 기록', ORCH_APP_URLS 항목 → '대시보드 열기' 새 탭 링크
      {
        const third = page.getByTestId("orch-project-orch-third");
        const head3 = ((await third.getByTestId("orch-deploy-pending").textContent()) ?? "").replace(/\s+/g, " ").trim();
        if (!head3.startsWith("배포 완료 · 완료 기록")) problems.push(`[projects] orch-third 카드 머리가 '배포 완료 · 완료 기록' 이 아님 (${head3})`);
        // orch-fourth: compare 200 · 대기 0 → '배포 완료 · 완료 기록'
        const head4 = ((await page.getByTestId("orch-project-orch-fourth").getByTestId("orch-deploy-pending").textContent()) ?? "").replace(/\s+/g, " ").trim();
        if (!head4.startsWith("배포 완료 · 완료 기록")) problems.push(`[projects] orch-fourth 카드 머리가 '배포 완료 · 완료 기록' 이 아님 (${head4})`);
        const link3 = third.getByTestId("orch-app-link");
        if ((await link3.count()) !== 1) problems.push(`[projects] orch-third 카드에 ORCH_APP_URLS 링크가 1개가 아님 (${await link3.count()})`);
        else {
          const [href, target, rel, text] = [await link3.getAttribute("href"), await link3.getAttribute("target"), (await link3.getAttribute("rel")) ?? "", ((await link3.textContent()) ?? "").trim()];
          if (href !== "https://app.example.invalid/third") problems.push(`[projects] orch-third 링크 href 가 https://app.example.invalid/third 가 아님 (${href})`);
          if (text !== "대시보드 열기") problems.push(`[projects] orch-third 링크 글자가 '대시보드 열기'(라벨 무시) 가 아님 (${text})`);
          if (target !== "_blank" || !/noreferrer/.test(rel)) problems.push("[projects] orch-third 링크가 새 탭(_blank, noreferrer)이 아님");
          if (!(await link3.isVisible())) problems.push("[projects] orch-third 링크가 보이지 않음");
        }
      }

      // 진행 단계(roadmap.json phases): orch-second 는 P1 완료 + P2(ref 30, 끝난 run) 자동 완료 → '단계 2/4 완료', P3(ref 31, 구현 중) 자동 진행(굵게).
      // orch-screens 는 phases 가 없으므로 블록도 머리 문구도 없음(위 머리 요약 '남은 할 일 46과정 · 확인 필요 1' 그대로).
      {
        const flat2 = async (loc) => ((await loc.textContent()) ?? "").replace(/\s+/g, " ").trim();
        const head2 = await flat2(second.getByTestId("orch-project-summary"));
        if (!head2.startsWith("단계 2/6 완료 · 남은 할 일")) problems.push(`[projects] orch-second 카드 머리가 '단계 2/6 완료 · 남은 할 일 …' 이 아님 (${head2})`);
        if (await second.getByTestId("orch-phases").count()) problems.push("[projects] orch-second 카드에 옛 '진행 단계' 단독 블록이 남아 있음");
        // 줄을 모두 펼친다 (기본은 접힘)
        await second.locator("details[data-testid^='orch-stage-']").evaluateAll((els) => els.forEach((e) => { e.open = true; }));
        const group = (id) => second.locator(`[data-testid^="orch-phase-group-"][data-testid$="-${id}"]`);
        const rowOf = (loc) => loc.evaluate((el) => el.closest("details")?.getAttribute("data-testid") ?? null);
        const p3 = group("P3");
        if ((await p3.count()) !== 1) problems.push(`[projects] 개발 줄에 'P3' 묶음이 1개가 아님 (${await p3.count()})`);
        else {
          if ((await rowOf(p3)) !== "orch-stage-3") problems.push(`[projects] 'P3' 묶음이 개발 줄에 없음 (${await rowOf(p3)})`);
          if (!/font-semibold/.test((await p3.locator(":scope > p").getAttribute("class")) ?? "")) problems.push("[projects] 진행 중 단계 P3 머리가 굵게 표시되지 않음");
          const a = p3.locator(`a[href="https://github.com/${REPO2}/issues/31"]`);
          if ((await a.count()) !== 1) problems.push("[projects] 'P3' 묶음에 '#31' 링크가 없음");
          else {
            if (((await a.textContent()) ?? "").trim() !== "#31") problems.push("[projects] 'P3' 묶음 링크 글자가 '#31' 이 아님");
            if ((await a.getAttribute("target")) !== "_blank" || !/noreferrer/.test((await a.getAttribute("rel")) ?? "")) problems.push("[projects] '#31' 링크가 새 탭이 아님");
            const box = await a.boundingBox();
            if (!box || box.height < 44) problems.push(`[projects] '#31' 링크 터치 높이 ${box?.height}px < 44px`);
          }
        }
        const p4 = group("P4");
        if ((await p4.count()) !== 1) problems.push(`[projects] 'P4' 묶음이 1개가 아님 (${await p4.count()})`);
        else {
          if ((await p4.locator(`a[href="https://github.com/${REPO2}/issues/32"]`).count()) !== 1) problems.push("[projects] 'P4' 묶음에 '#32' 링크가 없음 (계획 JSON phase)");
          if (/font-semibold/.test((await p4.locator(":scope > p").getAttribute("class")) ?? "")) problems.push("[projects] 할 일 단계 P4 머리가 굵게 표시됨");
          if (((await p4.locator(":scope > p").textContent()) ?? "").includes("예정")) problems.push("[projects] item 이 있는 'P4' 묶음에 '예정' 이 있음");
        }
        const none = group("none");
        if ((await none.count()) !== 1) problems.push(`[projects] '단계 미지정' 묶음이 1개가 아님 (${await none.count()})`);
        else {
          if (!(await flat2(none.locator(":scope > p"))).startsWith("단계 미지정")) problems.push("[projects] 미지정 묶음 머리가 '단계 미지정' 이 아님");
          if ((await none.locator(`a[href="https://github.com/${REPO2}/issues/33"]`).count()) !== 1) problems.push("[projects] '단계 미지정' 묶음에 '#33' 링크가 없음");
        }
        const p5 = group("P5"), p6 = group("P6");
        if ((await p5.count()) !== 1 || (await p6.count()) !== 1) problems.push("[projects] 'P5'·'P6' 예정 묶음이 없음");
        else {
          if ((await rowOf(p5)) !== "orch-stage-2") problems.push(`[projects] 'P5' 묶음이 계획 줄에 없음 (${await rowOf(p5)})`);
          for (const [id, g] of [["P5", p5], ["P6", p6]]) if (!(await flat2(g.locator(":scope > p"))).includes("예정")) problems.push(`[projects] '${id}' 묶음 머리에 '예정' 이 없음`);
          const tt = await p5.getByTestId("orch-phase-tasks").locator("li").evaluateAll((els) => els.map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim()));
          if (tt.join("|") !== "나다섯째 직접 확인|AI다섯째 AI 정리") problems.push(`[projects] 'P5' tasks 가 '나 칩·AI 칩' 이 아님 (${tt.join("|")})`);
          if (await p6.getByTestId("orch-phase-tasks").count()) problems.push("[projects] tasks 없는 'P6' 에 tasks 목록이 있음");
        }
        const cell2 = await flat2(second.getByTestId("orch-cell-2"));
        if (!cell2.includes("2단계")) problems.push(`[projects] 계획 칸에 '2단계'(P5·P6)가 없음 (${cell2})`);
        const cell34 = (await flat2(second.getByTestId("orch-cell-3"))) + (await flat2(second.getByTestId("orch-cell-4")));
        if (!/[1-9]단계/.test(cell34)) problems.push(`[projects] 개발·통합 칸에 'n단계' 가 없음 (${cell34})`);
        const done = second.getByTestId("orch-stage-done");
        if ((await done.count()) !== 1) problems.push("[projects] '완료' 줄이 1개가 아님");
        else {
          const sum = await flat2(done.locator("summary"));
          if (!sum.startsWith("완료")) problems.push(`[projects] '완료' 줄 머리가 '완료' 로 시작하지 않음 (${sum})`);
          const order = await second.locator("details[data-testid^='orch-stage-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")).join());
          if (!order.startsWith("orch-stage-2,orch-stage-3,orch-stage-4,orch-stage-done")) problems.push(`[projects] '완료' 줄이 통합 줄 바로 아래가 아님 (${order})`);
          for (const [id, n] of [["P1", null], ["P2", 30]]) {
            const li = done.getByTestId(`orch-done-phase-${id}`);
            if ((await li.count()) !== 1) { problems.push(`[projects] '완료' 줄에 '${id}' 가 없음`); continue; }
            if (n && (await li.locator(`a[href="https://github.com/${REPO2}/issues/${n}"]`).count()) !== 1) problems.push(`[projects] '완료' 줄 '${id}' 에 '#${n}' 링크가 없음`);
          }
        }
        if (await card.getByTestId("orch-phases").count()) problems.push("[projects] phases 가 없는 orch-screens 카드에 '진행 단계' 블록이 있음");
        if (await card.locator("[data-testid^='orch-phase-group-'], [data-testid='orch-stage-done'], [data-testid^='orch-cell-phases-']").count()) problems.push("[projects] phases 가 없는 orch-screens 카드에 phase 묶음·완료 줄·'n단계' 가 있음");
        if ((await flat2(card.getByTestId("orch-project-summary"))).includes("단계 ")) problems.push("[projects] phases 가 없는 orch-screens 카드 머리에 '단계' 문구가 있음");
        for (const w of WIDTHS) {
          await page.setViewportSize({ width: w, height: 800 });
          await page.waitForTimeout(150);
          if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`[projects-phases] ${w}x800 에서 가로 넘침`);
          const over = await second.getByTestId("orch-project-summary").evaluate((el) => el.scrollWidth > el.clientWidth);
          if (over) problems.push(`[projects-phases] ${w}px 에서 orch-second 카드 머리 요약 줄이 넘침`);
        }
        await second.scrollIntoViewIfNeeded();
        await page.setViewportSize({ width: 360, height: 800 });
        const file = path.join(OUT, "projects-phases-360.png");
        await shoot(second, { path: file });
        shots.push(path.relative(ROOT, file));
        await page.setViewportSize({ width: 390, height: 844 });
      }

      // 카드 접기/펼치기: 머리 버튼(aria-expanded·aria-controls), 기본 펼침, 접어도 머리 줄(이름·남은 할 일·확인 필요)은 보임, 새로고침 뒤 유지
      const toggle = (c) => c.getByTestId("orch-project-toggle");
      const body = (c) => c.getByTestId("orch-project-body");
      const expanded = async (c) => toggle(c).getAttribute("aria-expanded");
      if ((await expanded(card)) !== "true" || (await expanded(second)) !== "true") problems.push("[projects] 프로젝트 카드 기본 상태가 펼침(aria-expanded=true)이 아님");
      {
        const ctl = await toggle(card).getAttribute("aria-controls");
        const bodyId = await body(card).getAttribute("id");
        if (!ctl || ctl !== bodyId) problems.push(`[projects] 접기 버튼 aria-controls(${ctl})가 카드 본문 id(${bodyId})와 다름`);
        const box = await toggle(card).boundingBox();
        if (!box || box.height < 44) problems.push(`[projects] 접기 버튼 높이 ${box?.height}px < 44px`);
      }
      const headText = ((await card.getByTestId("orch-project-summary").textContent()) ?? "").replace(/\s+/g, " ").trim();
      if (headText !== "남은 할 일 46과정 · 확인 필요 1") problems.push(`[projects] 카드 머리 요약이 '남은 할 일 46과정 · 확인 필요 1' 이 아님 (${headText})`);
      await toggle(card).click();
      try { await body(card).waitFor({ state: "hidden", timeout: 5000 }); } catch { problems.push("[projects] 카드 머리를 눌러도 본문이 숨겨지지 않음"); }
      if ((await expanded(card)) !== "false") problems.push(`[projects] 접은 뒤 aria-expanded 가 false 가 아님 (${await expanded(card)})`);
      if (!(await card.getByText("orch-screens", { exact: true }).first().isVisible()) || !(await card.getByTestId("orch-project-summary").isVisible()) || !(await card.getByTestId("orch-deploy-pending").isVisible()))
        problems.push("[projects] 접힌 카드 머리에 이름·남은 할 일·배포 대기가 안 보임");
      if (!(await body(second).isVisible())) problems.push("[projects] orch-screens 를 접었는데 orch-second 본문도 숨겨짐");
      const saved = await page.evaluate(() => localStorage.getItem("orch.projects.collapsed"));
      if (saved !== JSON.stringify(["example/orch-screens"])) problems.push(`[projects] localStorage 'orch.projects.collapsed' 값이 다름 (${saved})`);
      await page.reload();
      try {
        await toggle(card).waitFor({ timeout: 15000 });
        await page.waitForFunction(() => document.querySelector('[data-testid="orch-project-orch-screens"] [data-testid="orch-project-toggle"]')?.getAttribute("aria-expanded") === "false", null, { timeout: 5000 });
      } catch { problems.push(`[projects] 새로고침 뒤 접힘이 유지되지 않음 (aria-expanded=${await expanded(card).catch(() => "?")})`); }
      if (await body(card).isVisible()) problems.push("[projects] 새로고침 뒤 접힌 카드 본문이 보임");
      if ((await expanded(second)) !== "true") problems.push("[projects] 새로고침 뒤 orch-second 카드가 펼침이 아님");
      for (const w of WIDTHS) {
        await page.setViewportSize({ width: w, height: 800 });
        await page.waitForTimeout(150);
        if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`[projects-collapsed] ${w}px 에서 가로 넘침`);
        const file = path.join(OUT, `projects-collapsed-${w}.png`);
        await shoot(page, { path: file, fullPage: true });
        shots.push(path.relative(ROOT, file));
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await toggle(card).click();
      try { await body(card).waitFor({ state: "visible", timeout: 5000 }); } catch { problems.push("[projects] 접힌 카드 머리를 다시 눌러도 본문이 보이지 않음"); }
      if ((await expanded(card)) !== "true") problems.push(`[projects] 다시 펼친 뒤 aria-expanded 가 true 가 아님 (${await expanded(card)})`);
      if ((await page.evaluate(() => localStorage.getItem("orch.projects.collapsed"))) !== "[]") problems.push("[projects] 다시 펼친 뒤 localStorage 가 비지 않음");
    }
  }
  if (!SWITCH) {
    // 읽기 세션 (CONTROL_READ_TOKEN 토큰 교환): 값이 달라도 '모두 맞추기'·스위치·시간대 저장은 비활성
    const rctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ko-KR" });
    const rpage = await rctx.newPage();
    rpage.on("pageerror", (e) => pageErrors.push(String(e)));
    await rpage.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : (external.push(r.request().url()), r.abort())));
    await rpage.goto(`${base}/agents`);
    const role = await rpage.evaluate(async (token) => {
      const r = await fetch("/api/session", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
      return (await r.json().catch(() => null))?.role ?? `HTTP ${r.status}`;
    }, readToken);
    if (role !== "read") problems.push(`[agents-read] 읽기 세션 로그인 실패 (${role})`);
    else {
      await rpage.reload();
      const main = page; // checkSwitchCard 는 page 를 쓰므로 잠시 바꿔 끼운다
      page = rpage;
      try {
        const sc = await checkSwitchCard("agents-read");
        if (sc) {
          if (!(await sc.align.count())) problems.push("[agents-read] '모두 맞추기' 버튼이 없음");
          else if (await sc.align.isEnabled()) problems.push("[agents-read] 읽기 세션에서 '모두 맞추기' 가 눌림 (비활성이어야 함)");
          for (const n of SWITCH_NAMES) if (await sc.sec.getByRole("switch", { name: n, exact: true }).isEnabled()) problems.push(`[agents-read] 읽기 세션에서 '${n}' 스위치가 눌림`);
          if (await sc.sec.getByTestId("weekly-lock-cap").count()) problems.push("[agents-read] 읽기 세션에서 주간 잠금 선택 칸이 보임");
          if (!(await sc.sec.getByText("관리자 로그인에서만 바꿀 수 있습니다.").count())) problems.push("[agents-read] '관리자 로그인에서만 바꿀 수 있습니다.' 안내가 없음");
        }
        const file = path.join(OUT, "agents-read-390.png");
        fs.mkdirSync(OUT, { recursive: true });
        await shoot(rpage, { path: file, fullPage: true });
        shots.push(path.relative(ROOT, file));
      } finally { page = main; }
    }
    await rctx.close();
  } else {
    // 쓰기 시나리오: 관리자 로그인 → AI 팀 탭 → Codex 토글 (기준 orch-screens 가 off → on 으로 모든 프로젝트에 저장)
    // ok 시나리오는 그 사이 다른 곳에서 자동 모드가 바뀐 것으로 두어, 저장 뒤 다시 읽을 때 그 스위치도 갱신되는지 본다.
    await page.getByRole("navigation", { name: "주 메뉴" }).getByRole("link", { name: /AI 팀/ }).click();
    await page.waitForURL((u) => u.pathname.startsWith("/agents"));
    const sc = await checkSwitchCard(`switch-${SWITCH}`);
    if (sc) {
      const before = ghCalls.length;
      const autoBefore = await sc.sec.getByRole("switch", { name: "자동 모드", exact: true }).getAttribute("aria-checked");
      const autoNext = autoBefore === "true" ? "off" : "on";
      if (SWITCH === "ok") for (const r of [REPO, REPO2, REPO3, REPO4]) setVar(r, "ORCH_AUTO", autoNext); // 화면이 읽은 뒤 바뀐 기준값
      // 저장 응답을 먼저 받고 문구를 읽는다: 응답 전 빈 문구를 읽어 흔들리던 문제(#379·주간 회고 #436). 거부는 만들 때 바로 처리한다.
      const resp = page.waitForResponse((r) => r.url().endsWith("/api/orch") && r.request().method() === "POST", { timeout: 15000 })
        .catch(() => { problems.push(`[switch-${SWITCH}] 저장 응답(POST /api/orch)이 오지 않음`); return null; });
      await sc.sec.getByRole("switch", { name: "Codex 검수" }).click();
      await resp;
      const msg = sc.sec.getByTestId("orch-switch-msg");
      try { await page.waitForFunction(() => (document.querySelector('[data-testid="orch-switches"] [data-testid="orch-switch-msg"]')?.textContent ?? "").trim() !== "", null, { timeout: 10000 }); }
      catch { problems.push(`[switch-${SWITCH}] 저장 결과 문구가 나오지 않음`); }
      const text = ((await msg.textContent().catch(() => "")) ?? "").trim();
      const cls = (await msg.getAttribute("class").catch(() => "")) ?? "";
      if (SWITCH === "ok") {
        if (text !== "4개 프로젝트에 적용") problems.push(`[switch-ok] 결과 문구가 '4개 프로젝트에 적용' 이 아님 (${text})`);
        if (/text-warn/.test(cls)) problems.push("[switch-ok] 전체 성공 문구가 warn 색");
      } else {
        if (!text.startsWith("일부 실패: orch-second · ")) problems.push(`[switch-partial] 결과 문구가 '일부 실패: orch-second · …' 이 아님 (${text})`);
        if (/프로젝트에 적용/.test(text)) problems.push(`[switch-partial] 일부 실패인데 전체 성공 문구가 보임 (${text})`);
        if (!/text-warn/.test(cls)) problems.push("[switch-partial] 일부 실패 문구가 warn 색이 아님");
      }
      const writes = ghCalls.slice(before).filter((c) => !c.startsWith("GET"));
      const want = [`PATCH /repos/${REPO}/actions/variables/ORCH_CODEX`, `POST /repos/${REPO}/actions/workflows/orchestrator.yml/dispatches`, `PATCH /repos/${REPO2}/actions/variables/ORCH_CODEX`, `PATCH /repos/${REPO3}/actions/variables/ORCH_CODEX`, `PATCH /repos/${REPO4}/actions/variables/ORCH_CODEX`];
      if (SWITCH === "ok") for (const r of [REPO2, REPO3, REPO4]) want.push(`POST /repos/${r}/actions/workflows/orchestrator.yml/dispatches`);
      for (const w of want) if (!writes.includes(w)) problems.push(`[switch-${SWITCH}] 가짜 GitHub 에 '${w}' 가 없음 (${writes.join(", ")})`);
      if (SWITCH === "partial" && writes.some((w) => w.startsWith(`POST /repos/${REPO2}/actions/workflows`))) problems.push("[switch-partial] 저장 실패한 저장소에 dispatch 를 보냄");
      // 재조회 GET 은 결과 문구 뒤(reload)에 오므로 기록될 때까지 최대 10초 기다린 뒤 검사한다 (단언 내용은 그대로)
      const reread = () => ghCalls.slice(before).some((c) => c.startsWith(`GET /repos/${REPO}/actions/variables`));
      for (let i = 0; i < 100 && !reread(); i++) await new Promise((r) => setTimeout(r, 100));
      if (!reread()) problems.push(`[switch-${SWITCH}] 저장 뒤 다시 읽지 않음`);
      // 다시 읽은 뒤: Codex 는 기준 값(ON), ok 는 자동 모드도 새 기준값으로 갱신
      try { await page.waitForFunction(() => document.querySelector('[data-testid="orch-switches"] [role="switch"][aria-label="Codex 검수"]')?.getAttribute("aria-checked") === "true", null, { timeout: 10000 }); }
      catch { problems.push(`[switch-${SWITCH}] 다시 읽은 뒤 Codex 가 ON 이 아님`); }
      if (SWITCH === "ok") {
        const want = autoNext === "on" ? "true" : "false";
        try { await page.waitForFunction((w) => document.querySelector('[data-testid="orch-switches"] [role="switch"][aria-label="자동 모드"]')?.getAttribute("aria-checked") === w, want, { timeout: 10000 }); }
        catch { problems.push(`[switch-ok] 기준값이 바뀌었는데 자동 모드 스위치가 갱신되지 않음`); }
      }
      // Fable 토글 (Codex 다음): 네 저장소 모두 off → on. 결과 문구·색이 Codex 와 같으므로 이전 요소 제거·새 요소 삽입을 DOM 관찰로 확인한다.
      {
        const P = `[switch-${SWITCH}-fable]`;
        const FABLE = "Claude Fable";
        const ALL = [REPO, REPO2, REPO3, REPO4];
        // ① 구간 시작
        const beforeFable = ghCalls.length;
        const beforeWrites = ghWrites.length;
        let clicked = false;
        // ② Codex 재조회가 끝나 busy 가 풀려야 활성
        let enabled = true;
        try { await page.waitForFunction((n) => { const b = document.querySelector(`[data-testid="orch-switches"] [role="switch"][aria-label="${n}"]`); return !!b && !b.disabled; }, FABLE, { timeout: 15000 }); }
        catch { enabled = false; problems.push(`${P} 버튼이 활성화되지 않음`); }
        if (enabled) {
          // ②-1 클릭 전에 이전 결과 문구(Codex) 요소를 잡고, 항상 마운트된 section 에 관찰 시작
          let observing = false;
          try {
            observing = await page.evaluate(() => {
              const old = document.querySelector('[data-testid="orch-switch-msg"]');
              const sec = document.querySelector('[data-testid="orch-switches"]');
              if (!old || !sec) return false;
              const SEL = '[data-testid="orch-switch-msg"]';
              const st = { old, removed: false, added: false, addedNode: null, observer: null };
              const msgIn = (n) => (n.nodeType !== 1 ? null : n.matches(SEL) ? n : n.querySelector(SEL));
              st.observer = new MutationObserver((records) => {
                for (const rec of records) {
                  for (const n of rec.removedNodes) if (n === old || (n.nodeType === 1 && n.contains(old))) st.removed = true;
                  if (st.removed) for (const n of rec.addedNodes) { const m = msgIn(n); if (m && m !== old) { st.added = true; st.addedNode = m; } }
                }
              });
              st.observer.observe(sec, { childList: true, subtree: true });
              window.__fableMsg = st;
              return true;
            });
          } catch (e) { problems.push(`${P} 결과 문구 관찰을 시작하지 못함 (${e?.message ?? e})`); }
          if (!observing) problems.push(`${P} 클릭 전 이전 결과 문구가 없음`);
          // ③ 관찰 시작 뒤 응답 대기 등록 (거부는 같은 식에서 처리)
          const resp = page.waitForResponse((r) => r.url().endsWith("/api/orch") && r.request().method() === "POST", { timeout: 15000 })
            .catch((e) => { problems.push(`${P} /api/orch POST 응답 없음 (${e?.message ?? e})`); return null; });
          // ④ 클릭 (fixture 네 저장소 모두 off → on)
          try { await sc.sec.getByRole("switch", { name: FABLE, exact: true }).click({ timeout: 10000 }); clicked = true; }
          catch (e) { problems.push(`${P} 클릭 실패 (${e?.message ?? e})`); await resp; }
          if (clicked) {
            // ⑤ 응답 (서버는 모든 PATCH·dispatch 를 await 한 뒤 응답)
            const res = await resp;
            if (res) {
              let body = null;
              try { body = await res.json(); } catch (e) { problems.push(`${P} /api/orch 응답 JSON 을 읽지 못함 (${e?.message ?? e})`); }
              if (body) {
                const results = Array.isArray(body.results) ? body.results : [];
                if (results.length !== ALL.length) problems.push(`${P} 응답 results 가 ${ALL.length}건이 아님 (${results.length})`);
                for (const r of ALL) {
                  const got = results.find((x) => x?.repo === r);
                  const want = !(SWITCH === "partial" && r === REPO2);
                  if (!got) problems.push(`${P} 응답 results 에 ${r} 가 없음 (${JSON.stringify(body).slice(0, 300)})`);
                  else if (got.saved !== want) problems.push(`${P} 응답 results 의 ${r} saved 가 ${want} 가 아님 (${JSON.stringify(got)})`);
                }
              }
            }
            // ⑥ 이전 문구 요소 제거 → 그 뒤 새 요소 삽입을 확인한 다음에만 문구·색 검사
            if (observing) {
              let swapped = false;
              try {
                await page.waitForFunction(() => {
                  const st = window.__fableMsg;
                  const cur = document.querySelector('[data-testid="orch-switch-msg"]');
                  return !!st && st.removed === true && st.added === true && st.old.isConnected === false && !!cur && cur !== st.old && cur === st.addedNode;
                }, null, { timeout: 10000 });
                swapped = true;
              } catch {
                const st = await page.evaluate(() => ({ removed: window.__fableMsg?.removed, added: window.__fableMsg?.added })).catch(() => ({}));
                problems.push(`${P} 이전 결과 문구가 지워지고 새 문구가 들어오지 않음 (removed=${st.removed}, added=${st.added})`);
              }
              await page.evaluate(() => window.__fableMsg?.observer?.disconnect()).catch(() => {});
              if (swapped) {
                const got = await page.evaluate(() => { const n = window.__fableMsg.addedNode; return { text: (n.textContent ?? "").trim(), cls: n.getAttribute("class") ?? "" }; }).catch(() => null);
                if (!got) problems.push(`${P} 새 결과 문구를 읽지 못함`);
                else if (SWITCH === "ok") {
                  if (got.text !== "4개 프로젝트에 적용") problems.push(`${P} 결과 문구가 '4개 프로젝트에 적용' 이 아님 (${got.text})`);
                  if (/text-warn/.test(got.cls)) problems.push(`${P} 전체 성공 문구가 warn 색`);
                } else {
                  if (!got.text.startsWith("일부 실패: orch-second · ")) problems.push(`${P} 결과 문구가 '일부 실패: orch-second · …' 이 아님 (${got.text})`);
                  if (/프로젝트에 적용/.test(got.text)) problems.push(`${P} 일부 실패인데 전체 성공 문구가 보임 (${got.text})`);
                  if (!/text-warn/.test(got.cls)) problems.push(`${P} 일부 실패 문구가 warn 색이 아님`);
                }
              }
            }
            // ⑦ 재조회 뒤 Fable ON
            try { await page.waitForFunction((n) => document.querySelector(`[data-testid="orch-switches"] [role="switch"][aria-label="${n}"]`)?.getAttribute("aria-checked") === "true", FABLE, { timeout: 10000 }); }
            catch { problems.push(`${P} 다시 읽은 뒤 Fable 이 ON 이 아님`); }
          } else await page.evaluate(() => window.__fableMsg?.observer?.disconnect()).catch(() => {});
        }
        if (clicked) {
          // ⑧ 요청 수: 모든 기다림이 끝난 뒤에만 센다
          const calls = ghCalls.slice(beforeFable);
          const fw = calls.filter((c) => !c.startsWith("GET"));
          const count = (c) => fw.filter((x) => x === c).length;
          for (const r of ALL) {
            const pc = count(`PATCH /repos/${r}/actions/variables/ORCH_FABLE`);
            if (pc !== 1) problems.push(`${P} ${r} ORCH_FABLE PATCH 가 1회가 아님 (${pc})`);
            const wantD = SWITCH === "partial" && r === REPO2 ? 0 : 1;
            const dc = count(`POST /repos/${r}/actions/workflows/orchestrator.yml/dispatches`);
            if (dc !== wantD) problems.push(`${P} ${r} orchestrator.yml dispatch 가 ${wantD}회가 아님 (${dc})`);
          }
          const codexN = fw.filter((c) => c.endsWith("/actions/variables/ORCH_CODEX")).length;
          if (codexN) problems.push(`${P} Fable 구간에 ORCH_CODEX PATCH 가 있음 (${codexN})`);
          if (!calls.some((c) => c.startsWith(`GET /repos/${REPO}/actions/variables`))) problems.push(`${P} 저장 뒤 다시 읽지 않음`);
          // (3) 저장 값: Fable 기본값이 on 이라 화면 표시만으로는 잘못된 값을 못 잡으므로 저장된 값 자체를 본다
          const writes = ghWrites.slice(beforeWrites).filter((w) => /\/actions\/variables\/ORCH_FABLE$/.test(w.call));
          for (const w of writes) if (w.value !== "on") problems.push(`${P} ${w.call} 의 value 가 'on' 이 아님 (${JSON.stringify(w.value)})`);
          for (const r of ALL) {
            const fail = SWITCH === "partial" && r === REPO2;
            const wantS = fail ? 403 : 204;
            const w = writes.filter((x) => x.call === `PATCH /repos/${r}/actions/variables/ORCH_FABLE`);
            if (w.length !== 1 || w[0].status !== wantS) problems.push(`${P} ${r} ORCH_FABLE PATCH status 가 ${wantS} 가 아님 (${w.map((x) => x.status).join(",") || "없음"})`);
            const saved = varOverrides.get(r)?.ORCH_FABLE;
            if (fail ? saved !== undefined : saved !== "on") problems.push(`${P} ${r} 저장된 ORCH_FABLE 이 ${fail ? "없어야 함(off 유지)" : "'on' 이 아님"} (${JSON.stringify(saved)})`);
          }
        }
      }
      for (const w of WIDTHS) {
        await page.setViewportSize({ width: w, height: 844 });
        await page.waitForTimeout(150);
        if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`[switch-${SWITCH}] ${w}px 에서 가로 넘침`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await sc.sec.scrollIntoViewIfNeeded();
      fs.mkdirSync(OUT, { recursive: true });
      const file = path.join(OUT, `switch-${SWITCH}.png`);
      await shoot(page, { path: file, fullPage: true });
      shots.push(path.relative(ROOT, file));
    }
  }
  // Codex 사용량 카드 머리: 긴 배지는 제목 아래로, 짧은 배지는 제목 오른쪽 같은 줄. 크롬·WebKit 360·390 에서 같은 함수로 본다.
  // limitedUntil 은 늘 now 뒤·월일 두 자리인 '다음 해 12/26 22:17 UTC(= 12/27 07:17 KST)'.
  const codexUntil = () => new Date(Date.UTC(new Date().getUTCFullYear() + 1, 11, 26, 22, 17)).toISOString();
  const CODEX_KINDS = { long: () => ({ limited: true, limitWhy: "limit", limitedUntil: codexUntil() }), short: () => ({ limited: true, limitWhy: "login", limitedUntil: null }),
    // 초기화 시각이 1시간 지난 값: 화면에 '100% 사용'·'37% 사용'이 아니라 '확인 불가'로 나와야 한다.
    expired: () => { const past = new Date(Date.now() - 3600_000).toISOString(); return { quota: { allowed: true, fiveHour: { pct: 37, resetsAt: past }, weekly: { pct: 100, resetsAt: past } } }; } };
  const refreshOrchCache = async (pg) => { const r = await pg.request.get(`${base}/api/orch?fresh=1`); if (!r.ok()) problems.push(`[agents-codex-badge] GET /api/orch?fresh=1 실패 (${r.status()})`); };
  /** 덮어쓰기를 걸고(저장소 두 곳 모두) 캐시를 새로 채운 뒤 fn 을 돌리고, 끝나면 반드시 지우고 다시 채운다. */
  const withCodexUsage = async (pg, kind, fn) => {
    const now = new Date();
    try {
      for (const r of [REPO, REPO2]) usageOverrides.set(r, usageIssuesWithCodex(r, now, CODEX_KINDS[kind]()));
      await refreshOrchCache(pg);
      await fn();
    } finally {
      usageOverrides.clear();
      await refreshOrchCache(pg);
    }
  };
  const checkCodexBadge = async (pg, w, kind, engine) => {
    const P = `[agents-codex-badge] ${engine} ${w}px ${kind}`;
    await pg.setViewportSize({ width: w, height: 844 });
    await pg.goto(`${base}/agents`);
    try { await pg.getByTestId("codex-limited-badge").waitFor({ state: "visible", timeout: 15000 }); }
    catch { problems.push(`${P}: 배지(codex-limited-badge)가 보이지 않음`); return; }
    await pg.waitForTimeout(150);
    const m = await pg.evaluate(() => {
      const t = document.querySelector('[data-testid="codex-title"]'), b = document.querySelector('[data-testid="codex-limited-badge"]');
      if (!t || !b) return null;
      const card = t.parentElement?.parentElement;
      const tr = t.getBoundingClientRect(), br = b.getBoundingClientRect(), cr = card.getBoundingClientRect(), cs = getComputedStyle(t);
      const lh = parseFloat(cs.lineHeight);
      return { text: t.textContent, badge: (b.textContent ?? "").trim(), th: tr.height, lh: Number.isFinite(lh) ? lh : parseFloat(cs.fontSize) * 1.2,
        tTop: tr.top, tBottom: tr.bottom, tRight: tr.right, bTop: br.top, bBottom: br.bottom, bLeft: br.left, bRight: br.right, cRight: cr.right };
    });
    if (!m) { problems.push(`${P}: 제목·배지 요소를 찾지 못함`); return; }
    const eps = 0.5;
    if (kind === "long") {
      if (m.text !== "Codex") problems.push(`${P}: 제목 글자가 '${m.text}' (Codex 이어야 함)`);
      if (!(m.th < m.lh * 1.5)) problems.push(`${P}: 제목 높이 ${m.th.toFixed(1)}px 가 줄 높이 ${m.lh}px × 1.5 이상 (제목이 줄바꿈됨)`);
      if (!(m.bTop >= m.tBottom - eps)) problems.push(`${P}: 배지가 제목 아래로 내려가지 않음 (배지 top ${m.bTop.toFixed(1)} < 제목 bottom ${m.tBottom.toFixed(1)})`);
      if (!(m.bRight <= m.cRight + eps)) problems.push(`${P}: 배지가 카드 밖으로 넘침 (배지 right ${m.bRight.toFixed(1)} > 카드 right ${m.cRight.toFixed(1)})`);
      if (!m.badge.includes("한도 소진") || !m.badge.includes("12/27")) problems.push(`${P}: 배지 문구가 예상과 다름 ('${m.badge}')`);
    } else {
      if (m.text !== "Codex") problems.push(`${P}: 제목 글자가 '${m.text}' (Codex 이어야 함)`);
      if (!(m.bTop < m.tBottom && m.bBottom > m.tTop)) problems.push(`${P}: 배지와 제목이 같은 줄이 아님 (세로 범위가 안 겹침)`);
      if (!(m.bLeft >= m.tRight - eps)) problems.push(`${P}: 배지가 제목 오른쪽이 아님 (배지 left ${m.bLeft.toFixed(1)} < 제목 right ${m.tRight.toFixed(1)})`);
      if (m.badge !== "로그인 없음 · Opus 대체 검수") problems.push(`${P}: 배지 문구가 '${m.badge}'`);
    }
    if (kind === "long" && w === 390 && engine === "chrome") {
      fs.mkdirSync(OUT, { recursive: true });
      const file = path.join(OUT, "agents-codex-limited-390.png");
      await shoot(pg, { path: file, fullPage: true });
      shots.push(path.relative(ROOT, file));
    }
  };
  /** 초기화가 지난 Codex 값은 '확인 불가'로 보이고 확인 줄에 이유가 있어야 한다(크롬 390px). */
  const checkCodexExpired = async (pg) => {
    const P = "[agents-codex-expired] chrome 390px";
    await pg.setViewportSize({ width: 390, height: 844 });
    await pg.goto(`${base}/agents`);
    try { await pg.getByTestId("codex-title").waitFor({ state: "visible", timeout: 15000 }); }
    catch { problems.push(`${P}: Codex 카드 제목(codex-title)이 보이지 않음`); return; }
    await pg.waitForTimeout(150);
    const card = (await pg.getByTestId("codex-title").evaluate((t) => t.parentElement?.parentElement?.textContent ?? "")).replace(/\s+/g, " ");
    const checked = ((await pg.getByTestId("usage-codex-checked").first().textContent().catch(() => null)) ?? "").replace(/\s+/g, " ");
    for (const bad of ["100% 사용", "37% 사용"]) if (card.includes(bad)) problems.push(`${P}: 초기화가 지난 값 '${bad}' 이 그대로 보임`);
    const unknown = card.split("확인 불가").length - 1;
    if (unknown < 2) problems.push(`${P}: '확인 불가' 가 ${unknown}번뿐(두 번 이상이어야 함)`);
    if (!checked.includes("지난 기록은 초기화 시각이 지나 표시하지 않음")) problems.push(`${P}: usage-codex-checked 줄에 이유가 없음 (${checked.slice(0, 120)})`);
  };
  /** 기준 저장소의 실행 목록을 멈춘 작업 #14·#15 둘로 덮어쓰고 캐시를 새로 채운 뒤 fn 을 돌리고, 끝나면 반드시 지우고 다시 채운다. */
  const withBlockedRuns = async (pg, fn) => {
    try {
      runOverrides.set(REPO, blockedRunIssues(new Date()));
      await refreshOrchCache(pg);
      await fn();
    } finally {
      runOverrides.clear();
      await refreshOrchCache(pg);
    }
  };
  const checkBlockedRuns = async (pg) => {
    const P = "[briefing-blocked] chrome 390px";
    await pg.setViewportSize({ width: 390, height: 844 });
    await pg.goto(`${base}/briefing`);
    const CARD = { 14: "orch-run-orch-screens-14", 15: "orch-run-orch-screens-15" };
    const card = (n) => pg.getByTestId(CARD[n]);
    try { await card(14).waitFor({ state: "visible", timeout: 15000 }); await card(15).waitFor({ state: "visible", timeout: 15000 }); }
    catch { problems.push(`${P}: #14 또는 #15 카드(orch-run-orch-screens-14/15)가 보이지 않음`); return; }
    await pg.waitForTimeout(150);
    const read = (n) => card(n).evaluate((el) => ({ text: (el.textContent ?? "").replace(/\s+/g, " "), badge: el.querySelector("span.rounded-full")?.className ?? "" }));
    const a = await read(14), b = await read(15);
    for (const want of ["멈춤 · PM 진단 대기", "PM이 원인을 자동으로 진단"]) if (!a.text.includes(want)) problems.push(`${P}: #14 카드에 '${want}' 이 없음 (${a.text.slice(0, 120)})`);
    if (a.text.includes("orch:go")) problems.push(`${P}: #14 카드에 orch:go 안내가 있음`);
    if (!a.badge.includes("text-text-muted")) problems.push(`${P}: #14 배지가 회색(text-text-muted)이 아님 (${a.badge})`);
    if (a.badge.includes("text-danger")) problems.push(`${P}: #14 배지가 빨간색(text-danger)임 (${a.badge})`);
    if (!b.text.includes("중단 · 판단 필요")) problems.push(`${P}: #15 카드에 '중단 · 판단 필요' 가 없음 (${b.text.slice(0, 120)})`);
    if (!b.badge.includes("text-danger")) problems.push(`${P}: #15 배지가 빨간색(text-danger)이 아님 (${b.badge})`);
    const head = ((await pg.getByTestId("orch-decisions").locator("h2").first().textContent()) ?? "").replace(/\s+/g, " ");
    const count = /·\s*(\S+)\s*$/.exec(head)?.[1];
    if (count !== "2") problems.push(`${P}: 결정 필요 제목 숫자가 '${count}' (2 이어야 함: #15와 둘째 저장소 #33) — ${head}`);
    if (await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`${P}: 가로 넘침`);
    await pg.goto(`${base}/agents`);
    // 사용자 차례인 작업은 작은 글이 '나 · '로 시작한다
    const mine = pg.getByTestId("orch-agent-work").filter({ hasText: /나 · (멈춤 확인 필요|반영 승인 대기|사진 확인 대기)/ });
    try { await mine.first().waitFor({ state: "visible", timeout: 15000 }); }
    catch { problems.push(`${P}: /agents 에 사용자 차례('나 · …') 작업이 보이지 않음`); return; }
    const user = (await mine.allTextContents()).join(" ").replace(/\s+/g, " ");
    if (!user.includes("#15")) problems.push(`${P}: /agents 사용자 차례 작업에 #15 가 없음 (${user.slice(0, 120)})`);
    if (user.includes("#14")) problems.push(`${P}: /agents 사용자 차례 작업에 #14 가 있음 (저절로 이어질 멈춤은 빠져야 함)`);
  };
  /**
   * 읽지 못한 계획 검사:기준 저장소에 멈춘 작업 #16·#17(labels=orch:blocked)과 형식이 깨진 시작 전 계획 #18(열린 목록)을 넣고 캐시를 새로 채운 뒤 fn 을 돌린다.
   * mode "append": 기본 열린 목록 뒤에 #18 과 정상 계획을 덧붙임(후보 6개 이상 → 숨은 수) · "replace": 열린 목록을 #18 하나로 통째로 바꿈(정상 계획 0개).
   * 끝나면 반드시 덮어쓰기를 비우고 캐시를 다시 채운다.
   */
  const withUnreadablePlans = async (pg, mode, extra, fn) => {
    try {
      const u = unreadablePlanIssues(new Date());
      blockedOverrides.set(REPO, u.blocked);
      openOverrides.set(REPO, { mode, issues: mode === "append" ? [...u.open, ...extra] : u.open });
      await refreshOrchCache(pg);
      await fn();
    } finally {
      blockedOverrides.clear();
      openOverrides.clear();
      await refreshOrchCache(pg);
    }
  };
  const checkUnreadablePlans = async (pg, scenario, w, want) => {
    const P = `[briefing-unreadable] ${scenario} chrome ${w}px`;
    const ID = "orch-broken-plan-orch-screens-18";
    const flat = (s) => (s ?? "").replace(/\s+/g, " ");
    const testText = (id) => pg.getByTestId(id).evaluate((el) => (el.textContent ?? "").replace(/\s+/g, " "));
    await pg.setViewportSize({ width: w, height: 844 });
    await pg.goto(`${base}/briefing`);
    try { await pg.getByTestId(ID).waitFor({ state: "visible", timeout: 15000 }); }
    catch { problems.push(`${P}: /briefing 에 깨진 계획 줄(${ID})이 보이지 않음`); return; }
    await pg.waitForTimeout(150);
    const broken = await pg.getByTestId(ID).evaluate((el) => ({ text: (el.textContent ?? "").replace(/\s+/g, " "), buttons: el.querySelectorAll("button").length }));
    for (const t of ["형식 깨진 시험 계획", "형식 오류", "계획 보기"]) if (!broken.text.includes(t)) problems.push(`${P}: 깨진 계획 줄에 '${t}' 이 없음 (${broken.text.slice(0, 120)})`);
    if (broken.buttons !== 0) problems.push(`${P}: 깨진 계획 줄 안에 버튼이 ${broken.buttons}개 (0개여야 함)`);
    const body = flat(await pg.evaluate(() => document.body.innerText));
    const head = flat(await pg.getByTestId("orch-decisions").locator("h2").first().textContent());
    const count = /·\s*(\S+)\s*$/.exec(head)?.[1];
    const plansHead = flat(await pg.getByTestId("orch-plans").locator("h2").first().textContent().catch(() => ""));
    const plansCount = /·\s*(\S+)\s*$/.exec(plansHead)?.[1];
    if (scenario === "①") {
      const c16 = await testText("orch-run-orch-screens-16").catch(() => ""), c17 = await testText("orch-run-orch-screens-17").catch(() => "");
      for (const t of ["중단 · 판단 필요", "시험용 시작 끊김"]) if (!c16.includes(t)) problems.push(`${P}: #16 카드에 '${t}' 이 없음 (${c16.slice(0, 120)})`);
      for (const t of ["스텝 수를 읽지 못함", "계획 형식을 고친 뒤 orch:go"]) if (!c17.includes(t)) problems.push(`${P}: #17 카드에 '${t}' 이 없음 (${c17.slice(0, 120)})`);
      const hiddenText = await testText("orch-plans-hidden-orch-screens").catch(() => "");
      if (!hiddenText.includes(`승인 대기 계획 ${want.hidden}개 더 있음`)) problems.push(`${P}: '승인 대기 계획 ${want.hidden}개 더 있음' 이 없음 (${hiddenText.slice(0, 120)})`);
      const href = await pg.getByTestId("orch-plans-hidden-orch-screens").locator("a", { hasText: "GitHub에서 보기" }).getAttribute("href").catch(() => null);
      if (href !== `https://github.com/${REPO}/issues?q=is%3Aissue+is%3Aopen+in%3Atitle+plan`) problems.push(`${P}: 'GitHub에서 보기' 링크 주소가 '${href}'`);
      const shown = await pg.evaluate(() => [...document.querySelectorAll('[data-testid^="orch-plan-"]')].filter((el) => /^orch-plan-.+-\d+$/.test(el.getAttribute("data-testid") ?? "")).length);
      if (plansCount !== String(shown + want.hidden)) problems.push(`${P}: 승인 대기 계획 제목 숫자가 '${plansCount}' (보이는 ${shown} + 숨은 ${want.hidden} = ${shown + want.hidden} 이어야 함, 깨진 계획은 세지 않음)`);
      if (plansCount !== String(want.candidates)) problems.push(`${P}: 승인 대기 계획 제목 숫자가 '${plansCount}' (후보 ${want.candidates}개여야 함)`);
      if (count !== "4") problems.push(`${P}: 결정 필요 제목 숫자가 '${count}' (4 이어야 함: #12·#16·#17과 둘째 저장소 #33) — ${head}`);
      if (/\d\/0(?!\d)/.test(body)) problems.push(`${P}: 본문에 '/0' 이 있음`);
    } else {
      if (body.includes("승인 대기 계획 없음")) problems.push(`${P}: 깨진 계획이 있는데 '승인 대기 계획 없음' 이 보임`);
      if (!plansHead.includes("승인 대기 계획")) problems.push(`${P}: orch-plans 안에 '승인 대기 계획' 제목이 없음 (${plansHead})`);
      if (plansCount !== "0") problems.push(`${P}: 승인 대기 계획 제목 숫자가 '${plansCount}' (0 이어야 함)`);
    }
    if (await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`${P}: /briefing 가로 넘침`);
    if (w === 390) {
      fs.mkdirSync(OUT, { recursive: true });
      const file = path.join(OUT, `briefing-unreadable-${scenario === "①" ? "1" : "2"}-390.png`);
      await shoot(pg, { path: file, fullPage: true });
      shots.push(path.relative(ROOT, file));
    }
    // 프로젝트 탭: 같은 덮어쓰기 안에서 깨진 계획 줄과 머리 '확인 필요 N'
    const PP = `${P} /projects`;
    await pg.goto(`${base}/projects`);
    try { await pg.getByTestId("orch-project-orch-screens").waitFor({ state: "attached", timeout: 15000 }); }
    catch { problems.push(`${PP}: orch-screens 카드가 없음`); return; }
    await pg.waitForTimeout(150);
    const card = await testText("orch-project-orch-screens");
    if (!card.includes("계획 #18 형식을 읽지 못함")) problems.push(`${PP}: orch-screens 카드에 '계획 #18 형식을 읽지 못함' 이 없음`);
    const summary = await pg.getByTestId("orch-project-orch-screens").getByTestId("orch-project-summary").evaluate((el) => (el.textContent ?? "").replace(/\s+/g, " "));
    const needs = /확인 필요\s*(\d+)/.exec(summary)?.[1];
    if (needs !== String(want.needs)) problems.push(`${PP}: 머리 '확인 필요' 가 '${needs}' (${want.needs} 이어야 함: #12·#16·#17 + 깨진 계획 #18) — ${summary}`);
    if (await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) problems.push(`${PP}: 가로 넘침`);
  };
  /** 시나리오 ①(후보 ≥ 6, 숨은 수 ≥ 1) · ②(정상 계획 0개)를 폭 360·390 에서 본다. 기대 숫자는 가짜 데이터에서 세어 계산한다. */
  const checkUnreadableScenarios = async (pg) => {
    const extra = extraPendingPlanIssues(new Date());
    const baseCandidates = gh("GET", new URL(`/repos/${REPO}/issues?state=open&per_page=100`, "http://x")).body
      .filter((i) => i.title.startsWith("[plan]") && !(i.labels ?? []).length).length;
    const candidates = baseCandidates + extra.length;
    const want = { candidates, hidden: candidates - 5, needs: 3 + 1 };
    if (want.hidden < 1) { problems.push(`[briefing-unreadable] 가짜 데이터 후보가 ${candidates}개뿐(6개 이상이어야 함)`); return; }
    await withUnreadablePlans(pg, "append", extra, async () => { for (const w of [360, 390]) await checkUnreadablePlans(pg, "①", w, want); });
    await withUnreadablePlans(pg, "replace", [], async () => { for (const w of [360, 390]) await checkUnreadablePlans(pg, "②", w, want); });
  };
  if (!SWITCH) {
    for (const kind of ["long", "short"]) {
      try { await withCodexUsage(page, kind, async () => { for (const w of [360, 390]) await checkCodexBadge(page, w, kind, "chrome"); }); }
      catch (e) { problems.push(`[agents-codex-badge] chrome ${kind} 확인 실패: ${String(e?.message ?? e).split("\n")[0]}`); }
    }
    try { await withCodexUsage(page, "expired", () => checkCodexExpired(page)); }
    catch (e) { problems.push(`[agents-codex-expired] chrome 확인 실패: ${String(e?.message ?? e).split("\n")[0]}`); }
    // 저절로 이어질 멈춤(#14)은 결정 필요 목록에 회색 배지로 남고 숫자에 세지 않고, 사람 확인 멈춤(#15)은 빨간 배지로 센다.
    try { await withBlockedRuns(page, () => checkBlockedRuns(page)); }
    catch (e) { problems.push(`[briefing-blocked] chrome 확인 실패: ${String(e?.message ?? e).split("\n")[0]}`); }
    // 읽지 못한 계획(#16 시작 끊김 · #17 형식 깨진 멈춤 · #18 형식 깨진 시작 전)과 상한에 가려진 계획 수는 말없이 빠지지 않고 보인다.
    try { await checkUnreadableScenarios(page); }
    catch (e) { problems.push(`[briefing-unreadable] chrome 확인 실패: ${String(e?.message ?? e).split("\n")[0]}`); }
    await page.setViewportSize({ width: 390, height: 844 });
  }
  // 2.104.14 재발 방지: 크롬 사진은 괜찮았는데 아이폰 사파리에서 주간 잠금 선택 칸이 얇게 나왔음(사파리가 기본 select 모양으로 높이를 무시).
  // 사파리와 같은 엔진(WebKit)으로도 AI 팀 화면을 열어 선택 칸 높이를 재고 사진을 남긴다. CI는 WebKit을 설치하므로 못 띄우면 실패, 로컬은 경고만.
  if (!SWITCH) {
    let wk;
    try {
      wk = await webkit.launch({ headless: true });
    } catch (e) {
      if (process.env.CI) problems.push(`[webkit] WebKit을 띄우지 못함(npx playwright install --with-deps webkit 필요): ${String(e?.message ?? e).split("\n")[0]}`);
      else console.warn(`[webkit] 건너뜀: ${String(e?.message ?? e).split("\n")[0]}`);
    }
    if (wk) {
      try {
        const wctx = await wk.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ko-KR" });
        const wp = await wctx.newPage();
        await wp.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
        await wp.goto(`${base}/projects`);
        await wp.getByLabel("아이디", { exact: true }).fill(user);
        await wp.getByLabel("비밀번호", { exact: true }).fill(password);
        await wp.getByRole("button", { name: "로그인", exact: true }).click();
        await wp.getByRole("navigation", { name: "주 메뉴" }).waitFor();
        await wp.goto(`${base}/agents`);
        await wp.getByTestId("weekly-lock-cap").waitFor({ timeout: 15000 });
        for (const w of [360, 390]) {
          await wp.setViewportSize({ width: w, height: 844 });
          await wp.waitForTimeout(150);
          const h = await wp.getByTestId("weekly-lock-cap").evaluate((el) => el.getBoundingClientRect().height);
          if (h < CAP_MIN_H || h > CAP_MAX_H) problems.push(`[webkit] ${w}px 에서 '주간 잠금' 선택 칸 높이 ${Math.round(h)}px (${CAP_MIN_H}~${CAP_MAX_H}px 이어야 함, 사파리 기본 모양이 높이를 무시하는지 확인)`);
          const ap = await wp.getByTestId("weekly-lock-cap").evaluate((el) => getComputedStyle(el).webkitAppearance || getComputedStyle(el).appearance);
          if (ap !== "none") problems.push(`[webkit] '주간 잠금' 선택 칸이 기본 모양(appearance ${ap})이라 아이폰에서 높이가 무시될 수 있음`);
          fs.mkdirSync(OUT, { recursive: true });
          const file = path.join(OUT, `agents-webkit-${w}.png`);
          await shoot(wp, { path: file, fullPage: true });
          shots.push(path.relative(ROOT, file));
        }
        for (const kind of ["long", "short"]) await withCodexUsage(wp, kind, async () => { for (const w of [360, 390]) await checkCodexBadge(wp, w, kind, "webkit"); });
      } catch (e) {
        problems.push(`[webkit] AI 팀 화면 확인 실패: ${String(e?.message ?? e).split("\n")[0]}`);
      } finally {
        await wk.close().catch(() => {});
      }
    }
  }
  if (pageErrors.length) problems.push(`페이지 오류: ${pageErrors.slice(0, 3).join(" | ")}`);
  if (external.length) problems.push(`외부 요청 차단됨: ${[...new Set(external)].slice(0, 3).join(", ")}`);
  if (!SWITCH && ghCalls.some((c) => c.startsWith("POST") || c.startsWith("PATCH"))) problems.push(`화면 조회 중 GitHub 쓰기 요청: ${ghCalls.filter((c) => !c.startsWith("GET")).join(", ")}`);
  if (SWITCH) {
    const allowed = /^(PATCH \/repos\/[^/]+\/[^/]+\/actions\/variables\/ORCH_(CODEX|FABLE)|POST \/repos\/[^/]+\/[^/]+\/actions\/workflows\/orchestrator\.yml\/dispatches)$/;
    const odd = ghCalls.filter((c) => !c.startsWith("GET") && !allowed.test(c));
    if (odd.length) problems.push(`쓰기 시나리오에서 예상 밖 GitHub 쓰기: ${odd.join(", ")}`);
  }
} catch (e) {
  problems.push(`실행 실패: ${e?.message ?? e}`);
  try { problems.push(`server.log 끝: ${fs.readFileSync(path.join(tmp, "server.log"), "utf8").slice(-800)}`); } catch {}
} finally {
  await browser?.close().catch(() => {});
  app.kill("SIGTERM");
  proxy.close(); ghServer.close();
}

// 실패 목록을 failures.json 으로도 남긴다 (통과면 이전 파일 삭제). 쓰기 실패는 종료 코드를 바꾸지 않도록 콘솔에만.
try { writeFailures(OUT, buildFailures(problems, { scenario: SWITCH || "tabs", widths: WIDTHS })); } catch (e) { console.error(`failures.json 쓰기 실패: ${e?.message ?? e}`); }

const report = [`## 결과 화면 테스트 (Playwright)`, "", problems.length ? `❌ 실패 ${problems.length}건` : SWITCH ? `✅ 통과 · 스위치 쓰기 시나리오 ${SWITCH}` : `✅ 통과 · 탭 5개 × 폭 ${WIDTHS.join("/")}px`, "",
  ...problems.map((p) => `- ${p}`), problems.length ? "" : "", `스크린샷 ${shots.length}장: ${path.relative(ROOT, OUT) || "."}/`].join("\n");
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
process.exit(problems.length ? 1 : 0);
