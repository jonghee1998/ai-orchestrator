// 가짜 GitHub API 응답 (결과 화면 테스트용). 실제 엔진이 쓰는 Issue 본문 형식(계획 JSON + orch-state 마커)을 그대로 쓴다.
// 토큰·개인정보 없음. 저장소 이름도 가짜(example/orch-screens).
import { parsePlan } from "../orch/core.mjs";
import { planHash } from "../orch/plan-review.mjs";
import { ideaHash } from "../orch/idea-review.mjs";
import { foundBody, FOUND_LABEL } from "../orch/work-source.mjs";
import { writeMarker } from "../orch/markers.mjs";   // 2.159.0 표식은 엔진과 같은 쓰기로

export const REPO = "example/orch-screens";
export const REPO2 = "example/orch-second"; // 두 번째 가짜 저장소: 여러 저장소에 걸친 '지금 일하는 AI' 예시용
export const REPO3 = "example/orch-third"; // 구조 탭 전용 가짜 저장소: docs/architecture.json 404 → '구조 문서 없음'
export const REPO4 = "example/orch-fourth"; // 구조 탭 전용 가짜 저장소: docs/architecture.json 조회 500 → '구조 읽기 실패'
const OWNER = { login: "example" }; // REPO owner — the engine and the dashboard only accept owner-authored plans
const ACTIONS_BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };

// tag: 스텝 제목·할 일 문구를 화면의 다른 문구와 겹치지 않게 만드는 고유 접두어. plain: 계획의 짧은 이름(화면의 작업 이름). 없으면 Issue 제목이 이름이 된다.
const plan = (goal, steps = 2, tag = "베타", phase = undefined, plain = undefined) => "```json\n" + JSON.stringify({
  goal,
  ...(plain ? { plain } : {}),
  ...(phase ? { phase } : {}),
  steps: Array.from({ length: steps }, (_, i) => ({ id: i + 1, title: `${tag}공정 ${i + 1}단계 제목`, task: "x", done_when: [`${tag}공정 ${i + 1}단계 확인항목`] })),
}, null, 2) + "\n```";
const state = (s) => writeMarker("state", { v: 1, ...s });
const issue = (number, title, body, extra = {}) => ({ number, title, body, html_url: `https://github.com/${REPO}/issues/${number}`, state: "open", user: OWNER, ...extra });

/** 사용량 이슈 하나(기본 가짜 데이터와 같은 값)에서 codex 칸만 덮어쓴 응답 목록. run.mjs 의 labels=orch:usage 덮어쓰기용. 기본 가짜 데이터는 건드리지 않는다. */
export function usageIssuesWithCodex(repo, now, codexPatch) {
  const iso = (minAgo) => new Date(now.getTime() - minAgo * 60_000).toISOString();
  const usage = {
    v: 1, updatedAt: iso(1), claudeCheckedAt: iso(5), claudeError: null,
    claude: { status: "allowed", fiveHour: { pct: 42, resetsAt: iso(-120) }, sevenDay: { pct: 30, resetsAt: iso(-3000) } },
    codex: { limited: false, lastReviewAt: iso(30), needsLogin: false, quotaCheckedAt: iso(5), quotaError: null,
      quota: { allowed: true, fiveHour: { pct: 10, resetsAt: iso(-200) }, weekly: { pct: 55, resetsAt: iso(-5000) } }, ...codexPatch },
  };
  return [{ number: 5, title: "AI 사용량", body: `엔진이 갱신하는 AI 사용량입니다.\n\n${writeMarker("usage", usage)}`, html_url: `https://github.com/${repo}/issues/5`, state: "open", user: OWNER }];
}

/**
 * 멈춘 작업 Issue 둘(REPO): #14 는 PM 진단을 기다리는 멈춤(pmWaitUntil 2시간 뒤 → 저절로 이어짐), #15 는 사람 확인이 필요한 멈춤(pmWaitUntil 없음).
 * run.mjs 의 labels=orch:run 덮어쓰기용이다. 기본 가짜 데이터(githubFixtures)에는 넣지 않는다(다른 화면의 개수 검사가 달라짐).
 */
export function blockedRunIssues(now) {
  const iso = (minAgo) => new Date(now.getTime() - minAgo * 60_000).toISOString();
  const blocked = (extra) => ({ status: "blocked", step: 1, passed: {}, reason: "시험용 멈춤 이유", blockedAt: iso(10), updatedAt: iso(10), ...extra });
  return [
    issue(14, "[plan] PM 진단 기다리는 시험 작업", `${plan("PM 진단 기다리는 시험 작업", 1, "제타")}\n${state(blocked({ pmWaitUntil: iso(-120) }))}`),
    issue(15, "[plan] 사람 확인 시험 작업", `${plan("사람 확인 시험 작업", 1, "에타")}\n${state(blocked({}))}`),
  ].map((i) => ({ ...i, labels: [{ name: "orch:run" }] }));
}

/** 형식이 깨진 계획 본문: 계획 JSON 블록이 끝나지 않는 글(엔진 parsePlan이 실패한다). */
const brokenBody = (what) => `${what}\n\n\`\`\`json\n{ "goal": "깨진 계획", "steps": [\n\`\`\``;

/**
 * 읽지 못한 계획 Issue(REPO)를 { blocked, open } 으로 돌려준다. 기본 가짜 데이터(githubFixtures)에는 넣지 않는다(다른 화면의 개수 검사가 달라짐).
 *  - blocked: run.mjs 의 labels=orch:blocked 덮어쓰기용. #16 은 계획 형식이 정상이고 멈춤 라벨(orch:blocked)만 붙은 시작 전 멈춤(blockKind start, step null),
 *    #17 은 계획 JSON이 깨졌고 orch:run·orch:blocked 가 붙은 진행 중 멈춤(blockKind plan, step 2).
 *  - open: 라벨 없는 열린 목록(state=open, per_page=100) 덮어쓰기용. #18 은 계획 JSON이 깨졌고 라벨·상태가 없는 시작 전 계획.
 */
export function unreadablePlanIssues(now) {
  const iso = (minAgo) => new Date(now.getTime() - minAgo * 60_000).toISOString();
  const lab = (...names) => ({ labels: names.map((name) => ({ name })) });
  return {
    blocked: [
      issue(16, "[plan] 시작 끊긴 시험 계획", `${plan("시작 끊긴 시험 계획", 1, "파이")}\n${state({ status: "blocked", step: null, passed: {}, reason: "시험용 시작 끊김", blockKind: "start", blockedAt: iso(10), updatedAt: iso(10) })}`, lab("orch:blocked")),
      issue(17, "[plan] 형식 깨진 멈춤 시험 계획", `${brokenBody("형식 깨진 멈춤 시험 계획")}\n${state({ status: "blocked", step: 2, passed: { 1: true }, reason: "시험용 형식 오류", blockKind: "plan", blockedAt: iso(10), updatedAt: iso(10) })}`, lab("orch:run", "orch:blocked")),
    ],
    open: [issue(18, "[plan] 형식 깨진 시험 계획", brokenBody("형식 깨진 시험 계획"), { labels: [] })],
  };
}

/** 승인 대기 계획(라벨 없음, 엔진 형식으로 정상)을 기본 후보 수와 합쳐 6개 이상이 되게 더한 목록. 숨은 수(상한 5개 초과) 시험용이며 githubFixtures 기본 응답에는 넣지 않는다. */
export function extraPendingPlanIssues(now) {
  const base = githubFixtures(now)("GET", new URL(`https://api.github.com/repos/${REPO}/issues?state=open&per_page=100`)).body
    .filter((i) => i.title.startsWith("[plan]") && !(i.labels ?? []).length && parsePlan(i.body).ok).length;
  const count = Math.max(1, 6 - base);
  return Array.from({ length: count }, (_, k) => issue(41 + k, `[plan] 숨은수 시험 계획 ${k + 1}`, plan(`숨은수 시험 계획 ${k + 1}`, 1, "뮤"), { labels: [] }));
}

/** @param {Date} now — usage snapshot is "fresh" relative to this, so the dashboard never asks for a refresh. */
export function githubFixtures(now) {
  const iso = (minAgo) => new Date(now.getTime() - minAgo * 60_000).toISOString();
  const runsOpen = [
    issue(11, "[plan] 상황판 시험 작업", `${plan("상황판 시험 작업", 3, "알파")}\n${state({ status: "implementing", step: 2, passed: { 1: true }, updatedAt: iso(3) })}`),
    issue(12, "[plan] 승인 대기 시험 작업", `${plan("승인 대기 시험 작업")}\n${state({ status: "awaiting_merge", step: 2, passed: { 1: true, 2: true }, finalPr: 99, updatedAt: iso(10) })}`),
  ];
  const runsDone = [
    // 끝난 작업 #10·#9: 프로젝트 탭에는 나오지 않는다(끝난 일은 패치노트 탭). 남은 할 일·4칸 셈에서도 빠진다.
    issue(10, "[plan] 끝난 시험 작업", `${plan("끝난 시험 작업", 1, "감마")}\n${state({ status: "done", step: 1, passed: { 1: true }, finalPr: 98, updatedAt: iso(120) })}`, { state: "closed" }),
    issue(9, "[plan] 배포된 시험 작업", `${plan("배포된 시험 작업", 1, "엡실론")}\n${state({ status: "done", step: 1, passed: { 1: true }, finalPr: 97, updatedAt: iso(60 * 26) })}`, { state: "closed" }),
  ];
  // 승인 대기 계획: 라벨 없음 + 소유자 작성 + 감사 OK 2/3 (마커 hash = 실제 planHash → stale 아님)
  const pendingBody = plan("승인 기다리는 시험 계획", 2, "델타");
  const pending = issue(13, "[plan] 승인 기다리는 시험 계획", pendingBody, { labels: [] });
  const parsed = parsePlan(pendingBody);
  if (!parsed.ok) throw new Error(`fixture plan invalid: ${parsed.error}`);
  const review = { round: 2, hash: planHash(parsed.plan), verdict: "OK", reviewer: "codex", findings: [] };
  const comments = {
    13: [{ id: 1301, user: ACTIONS_BOT, created_at: iso(20), body: `### ✅ 계획 감사 2/3 · OK\n\n${writeMarker("plan-review", review)}` }],
  };
  // 라벨 없이 조회(state=open, per_page=100)하면 실행 중 Issue(orch:run)도 함께 온다 — 화면은 승인 대기 계획만 골라야 함
  const openUnlabeled = [pending, ...runsOpen.map((i) => ({ ...i, labels: [{ name: "orch:run" }] }))];

  // 아이디어함: 소유자가 쓴 '[idea]' Issue(라벨 없음). 의견 완료 1개(Actions 봇 마커, 실제 hash) + 수집 중 1개(댓글 없음).
  const ideaDone = issue(21, "[idea] 상황판 채팅", "폰에서 바로 물어보고 싶음", { created_at: iso(90) });
  const op = (recommend, steps) => ({ value: "high", effort: "M", risk: "low", steps, recommend, reasons: "자주 쓰는 흐름이라 효과가 큼" });
  const ideaMarker = { hash: ideaHash(ideaDone.title, ideaDone.body), recommend: "now", summary: "묻고 답하는 흐름을 먼저 붙이면 효과가 큽니다", agree: "폰에서 쓰는 가치가 큼", disagree: "규모 추정이 다름", claude: op("now", 3), codex: op("later", 4), codexPending: false };
  comments[21] = [{ id: 2101, user: ACTIONS_BOT, created_at: iso(80), body: `### 💡 종합 의견: 지금 하자\n\n${writeMarker("idea", ideaMarker)}` }];
  const ideaCollecting = issue(22, "[idea] 알림 모아보기", "중요한 알림만 한곳에서 보고 싶음", { created_at: iso(5) });
  // 자동 모드가 찾은 일: 라벨 orch:found, 본문은 엔진이 쓰는 그대로(끝에 orch-found 표식)
  const ideaFound = issue(23, "[idea] 빈 값에서 멈춤 고치기", foundBody({ title: "빈 값에서 멈춤 고치기", why: "시험용 까닭: 값이 비면 멈춥니다", how: "빈 값이면 건너뜁니다" }), { created_at: iso(3), labels: [{ name: FOUND_LABEL }] });
  const allIssues = [ideaFound, ideaCollecting, ideaDone, ...runsOpen, ...runsDone, pending]; // state=all, 라벨 없음 (readIdeas)

  const usage = {
    v: 1, updatedAt: iso(5), claudeCheckedAt: iso(5), claudeError: null,
    claude: { status: "allowed", fiveHour: { pct: 42, resetsAt: iso(-120) }, sevenDay: { pct: 30, resetsAt: iso(-3000) } },
    codex: { limited: false, lastReviewAt: iso(30), needsLogin: false, quotaCheckedAt: iso(5), quotaError: null,
      quota: { allowed: true, fiveHour: { pct: 10, resetsAt: iso(-200) }, weekly: { pct: 55, resetsAt: iso(-5000) } } },
  };
  const usageIssue = issue(5, "AI 사용량", `엔진이 갱신하는 AI 사용량입니다.\n\n${writeMarker("usage", usage)}`);
  const variables = [{ name: "ORCH_FABLE", value: "off" }, { name: "ORCH_CODEX", value: "off" }, { name: "ORCH_PAUSED", value: "off" }];

  // 로드맵(docs/roadmap.json, contents API base64): 인프라 3개 + 확장 2개
  const roadmap = {
    version: 1,
    setup: [
      { id: "0.1", title: "로드맵시험 저장소", status: "done", note: "시험용 메모 · 아주 긴 설명이 들어가도 한 줄로 말줄임되어야 하는 메모 문구입니다" },
      { id: "0.2", title: "로드맵시험 배포", status: "doing", note: null },
      { id: "0.3", title: "로드맵시험 알림", status: "todo", note: null },
    ],
    expansion: [
      { id: "6.1", title: "확장시험 두번째 저장소", status: "todo", note: null },
      { id: "6.2", title: "확장시험 팀 공유", status: "na", note: "필요 없음" },
    ],
    // 자기 저장소(ORCH_SELF_REPO)라 app 이 있어도 '대시보드 열기' 링크가 없어야 함
    app: { label: "자기화면", url: "https://example.com/self" },
  };
  const roadmapContent = { type: "file", encoding: "base64", content: Buffer.from(JSON.stringify(roadmap, null, 2)).toString("base64") };
  // compare prod-deployed...main: first-parent 커밋 4개(일반 1 + 머지 3) → 카드 머리 배포 대기 4 (deploy.yml 기준)
  const sha = (n) => `${n}`.padStart(40, "0");
  const compare = { status: "ahead", commits: [
    { sha: sha(1), parents: [{ sha: sha(90) }], commit: { message: "docs: 메모 정리" } },
    { sha: sha(2), parents: [{ sha: sha(1) }, { sha: sha(91) }], commit: { message: "Merge pull request #98 from example/orch/run-10\n\n끝난 시험 작업" } },
    { sha: sha(3), parents: [{ sha: sha(2) }, { sha: sha(92) }], commit: { message: "Merge pull request #95 from example/topic-a" } },
    { sha: sha(4), parents: [{ sha: sha(3) }, { sha: sha(93) }], commit: { message: "Merge pull request #96 from example/topic-b" } },
  ] };

  const second = secondRepoFixtures(iso, usage);
  const archOnly = archOnlyFixtures(iso);
  /** @returns {{status:number, body:unknown} | null} */
  return (method, url) => {
    // 끝 슬래시 없는 GET /repos/{repo}(저장소 Website = homepage)도 그 저장소 분기로 보낸다.
    const under = (r) => url.pathname === `/repos/${r}` || url.pathname.startsWith(`/repos/${r}/`);
    if (under(REPO2)) return second(method, url);
    if (under(REPO3) || under(REPO4)) return archOnly(method, url);
    if (method !== "GET") return null; // the screens test is read-only; writes are reported as problems
    const p = url.pathname, q = url.searchParams;
    if (p === `/repos/${REPO}/issues`) {
      const label = q.get("labels");
      if (label === "orch:run") return { status: 200, body: runsOpen };
      if (label === "orch:done") return { status: 200, body: runsDone };
      if (label === "orch:usage") return { status: 200, body: [usageIssue] };
      if (label === null && q.get("state") === "open" && q.get("per_page") === "100") return { status: 200, body: openUnlabeled };
      if (label === null && q.get("state") === "all") return { status: 200, body: allIssues };
      return { status: 200, body: [] };
    }
    const cm = /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(p);
    if (cm && p.startsWith(`/repos/${REPO}/`)) return { status: 200, body: comments[cm[1]] ?? [] };
    if (p === `/repos/${REPO}/actions/variables`) return { status: 200, body: { total_count: variables.length, variables } };
    if (p === `/repos/${REPO}/contents/docs/roadmap.json`) return { status: 200, body: roadmapContent };
    if (p === `/repos/${REPO}/compare/prod-deployed...main`) return { status: 200, body: compare };
    if (p === `/repos/${REPO}/actions/workflows/usage.yml/runs`) return { status: 200, body: { workflow_runs: [{ created_at: iso(5) }] } };
    if (p === `/repos/${REPO}/actions/runs` && q.has("status")) return NO_RUNS;
    return null;
  };
}

// 두 번째 저장소(example/orch-second): 동시 진행 #31(Step 1 구현 중 → Sonnet, Step 2 검수 중 → Codex 켜짐) · 검수 중(Codex 켜짐) #32 · 승인 대기(사용자) #33. 진행 중 plan-next 실행 하나(Codex 사전 분석 → Codex 줄). Opus는 쉬는 중.
// 끝난 #30 (orch:done 에만) + roadmap phases 4개 → 카드 머리 '단계 2/4 완료'.
function secondRepoFixtures(iso, usage) {
  const mk = (number, title, body) => ({ number, title, body, html_url: `https://github.com/${REPO2}/issues/${number}`, state: "open", user: OWNER });
  const runs = [
    mk(31, "[plan] 둘째저장소 구현 작업", `${plan("둘째저장소 구현 작업", 2, "시그마", undefined, "의견 보내기 멈춤 고치기")}\n${state({ status: "implementing", step: 1, passed: {}, lanes: { 1: { status: "implementing", retries: 0 }, 2: { status: "reviewing", retries: 0 } }, updatedAt: iso(2) })}`),
    mk(32, "[plan] 둘째저장소 검수 작업", `${plan("둘째저장소 검수 작업", 2, "오메가", "P4")}\n${state({ status: "reviewing", step: 2, passed: { 1: true }, updatedAt: iso(4) })}`),
    mk(33, "[plan] 둘째저장소 승인 작업", `${plan("둘째저장소 승인 작업", 1, "람다", undefined, "구조 탭 설명 글 고치기")}\n${state({ status: "awaiting_merge", step: 1, passed: { 1: true }, finalPr: 77, updatedAt: iso(8) })}`),
  ];
  // 끝난 run #30: orch:done(state=closed) 응답에만 있음. 진행 단계 P2(ref 30)가 이것으로 자동 완료된다.
  const runsDone = [
    { ...mk(30, "[plan] 둘째저장소 끝난 단계", `${plan("둘째저장소 끝난 단계", 1, "카파")}\n${state({ status: "done", step: 1, passed: { 1: true }, finalPr: 76, updatedAt: iso(90) })}`), state: "closed" },
  ];
  const usageIssue = mk(5, "AI 사용량", `엔진이 갱신하는 AI 사용량입니다.\n\n${writeMarker("usage", usage)}`);
  const variables = [{ name: "ORCH_FABLE", value: "off" }, { name: "ORCH_CODEX", value: "on" }, { name: "ORCH_PAUSED", value: "off" }];
  // app: 다른 프로젝트 화면 링크 (문구는 항상 '대시보드 열기')
  // phases 6개: P1 완료 · P2 ref 30(끝난 run) → 자동 완료 · P3 ref 31(구현 중) → 자동 진행(굵게) · P4 는 #32 계획 JSON phase 로 연결
  // · P5(tasks)·P6 은 item 없는 '예정' · #33 은 단계 미지정 → '단계 2/6 완료'
  const roadmap = {
    version: 1, setup: [{ id: "0.1", title: "둘째로드맵 저장소", status: "done", note: null }], expansion: [], app: { url: "https://example.com/" },
    phases: [
      { id: "P1", title: "둘째진행 기초 공사", status: "done", note: null },
      { id: "P2", title: "둘째진행 연결 완료", status: "todo", note: "끝난 작업으로 자동 완료", ref: 30 },
      { id: "P3", title: "둘째진행 연결 구현", status: "todo", note: null, ref: 31 },
      { id: "P4", title: "둘째진행 마무리", status: "todo", note: null },
      { id: "P5", title: "다섯째 단계", status: "todo", note: null, tasks: [{ title: "다섯째 직접 확인", owner: "me", status: "todo" }, { title: "다섯째 AI 정리", owner: "ai", status: "todo" }] },
      { id: "P6", title: "여섯째 단계", status: "todo", note: null },
    ],
  };
  const roadmapContent = { type: "file", encoding: "base64", content: Buffer.from(JSON.stringify(roadmap)).toString("base64") };
  // 구조 문서(docs/architecture.json): 섹션 2개(text+table / diagram). 긴 단일 문자열 칸(40자), 글자가 길어 말줄임되는 상자,
  // 좁은 상자(w 40), 말줄임표도 안 들어가는 상자(w 16), 낮은 상자(h 18)를 일부러 넣었다.
  const architecture = {
    version: 1,
    purpose: "둘째 프로젝트의 시험용 구조 문서",
    sections: [
      { no: "01", kicker: "개요", title: "둘째구조 글과 표 시험", blocks: [
        { type: "text", lines: ["둘째구조 첫 문장입니다.", "둘째구조 둘째 문장입니다."] },
        { type: "table", head: ["이름", "설명"], rows: [["둘째구조 칸", "짧은 설명"], ["ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd", "긴 단일 문자열 칸"]] },
      ] },
      { no: "02", kicker: "흐름", title: "둘째구조 그림 시험", blocks: [
        { type: "diagram", width: 300, height: 160, label: "둘째구조 시험 그림", caption: "범례: 진한 상자는 좁은 상자",
          boxes: [
            { x: 10, y: 10, w: 130, h: 44, lines: ["둘째구조 수집", "원본 데이터를 모으는 아주 긴 단계 이름"], tone: "accent" },
            { x: 10, y: 100, w: 40, h: 44, lines: ["좁은 상자 글자"], tone: "deep" },
            { x: 100, y: 100, w: 16, h: 44, lines: ["가"], tone: "plain" },
            { x: 160, y: 110, w: 120, h: 18, lines: ["낮은 상자"], tone: "plain" },
          ],
          arrows: [{ points: [[75, 54], [75, 80], [30, 80], [30, 100]] }, { points: [[75, 54], [75, 80], [108, 80], [108, 100]] }, { points: [[140, 32], [220, 32], [220, 110]] }] },
      ] },
    ],
  };
  const architectureContent = { type: "file", encoding: "base64", content: Buffer.from(JSON.stringify(architecture, null, 2)).toString("base64") };
  return (method, url) => {
    if (method !== "GET") return null;
    const p = url.pathname, q = url.searchParams;
    if (p === `/repos/${REPO2}/contents/docs/architecture.json`) return { status: 200, body: architectureContent };
    if (p === `/repos/${REPO2}/issues`) {
      const label = q.get("labels");
      if (label === "orch:run") return { status: 200, body: runs };
      if (label === "orch:done" && q.get("state") === "closed") return { status: 200, body: runsDone };
      if (label === "orch:usage") return { status: 200, body: [usageIssue] };
      if (label === null && q.get("state") === "open" && q.get("per_page") === "100") return { status: 200, body: runs.map((i) => ({ ...i, labels: [{ name: "orch:run" }] })) };
      if (label === null && q.get("state") === "all") return { status: 200, body: runs };
      return { status: 200, body: [] };
    }
    if (/^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(p)) return { status: 200, body: [] };
    if (p === `/repos/${REPO2}/actions/variables`) return { status: 200, body: { total_count: variables.length, variables } };
    if (p === `/repos/${REPO2}/contents/docs/roadmap.json`) return { status: 200, body: roadmapContent };
    if (p === `/repos/${REPO2}/compare/prod-deployed...main`) return { status: 200, body: { status: "identical", commits: [] } };
    if (p === `/repos/${REPO2}/actions/workflows/usage.yml/runs`) return { status: 200, body: { workflow_runs: [{ created_at: iso(5) }] } };
    // 진행 중인 실행은 plan-next 하나(Codex 사전 분석 단계 → '지금 일하는 AI' Codex 줄에 '다음 계획 쓰는 중'), 대기 중은 없음.
    if (p === `/repos/${REPO2}/actions/runs` && q.has("status")) return q.get("status") === "in_progress" ? { status: 200, body: { total_count: 1, workflow_runs: [PLAN_NEXT_RUN(iso)] } } : NO_RUNS;
    if (p === `/repos/${REPO2}/actions/runs/${PLAN_NEXT_RUN_ID}/jobs`) return { status: 200, body: PLAN_NEXT_JOBS };
    if (p === `/repos/${REPO2}`) return NO_HOMEPAGE;
    return null;
  };
}

const CARD = { number: 41, title: "[카드] 셋째저장소 카드 작업", body: "### 무엇을\n카드\n\n### 지금 → 바뀐 뒤\n- 회색 → 파랑\n", html_url: `https://github.com/${REPO3}/issues/41`, state: "open", user: OWNER, labels: [{ name: "orch:run" }] };

// 구조 탭 전용 가짜 저장소 둘(example/orch-third · example/orch-fourth): 작업은 third 의 새 엔진 카드 하나뿐이고 계획·변수는 빈 응답이다.
// docs/architecture.json 만 다르다: third 는 404(파일 없음), fourth 는 500(조회 오류). third 는 compare 도 404(배포 완료).
function archOnlyFixtures(iso) {
  // 다른 탭의 기존 검사에 영향이 없도록 스위치 값은 기준 저장소(orch-screens)와 같게(Codex off), 로드맵은 빈 항목으로 둔다.
  const variables = [{ name: "ORCH_FABLE", value: "off" }, { name: "ORCH_CODEX", value: "off" }, { name: "ORCH_PAUSED", value: "off" }];
  const roadmapContent = { type: "file", encoding: "base64", content: Buffer.from(JSON.stringify({ version: 1, setup: [], expansion: [] })).toString("base64") };
  return (method, url) => {
    if (method !== "GET") return null;
    const p = url.pathname;
    if (p === `/repos/${REPO3}` || p === `/repos/${REPO4}`) return NO_HOMEPAGE;
    const repo = /^\/repos\/([^/]+\/[^/]+)\//.exec(p)?.[1];
    if (p === `/repos/${repo}/contents/docs/architecture.json`) return repo === REPO4 ? { status: 500, body: { message: "Server Error" } } : null;
    // third 는 새 엔진 프로젝트: 카드 하나(#41, 검수 중). 상태는 소유자 댓글에 있다.
    const label = url.searchParams.get("labels");
    if (p === `/repos/${repo}/issues`) return { status: 200, body: repo === REPO3 && url.searchParams.get("state") === "open" && (label === null || label === "orch:run") ? [CARD] : [] };
    if (p === `/repos/${REPO3}/issues/${CARD.number}/comments`) return { status: 200, body: [{ id: 411, body: '<!-- orch-card {"phase":"check","round":1,"pr":42} -->', user: OWNER }] };
    if (/^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(p)) return { status: 200, body: [] };
    if (p === `/repos/${repo}/actions/variables`) return { status: 200, body: { total_count: variables.length, variables } };
    if (p === `/repos/${repo}/contents/docs/roadmap.json`) return { status: 200, body: roadmapContent };
    // third 는 태그 prod-deployed 없음(compare 404) → 프로젝트 카드 '배포 완료', fourth 는 200(대기 0 → '배포 완료')
    if (p === `/repos/${repo}/compare/prod-deployed...main`) return repo === REPO3 ? { status: 404, body: { message: "Not Found" } } : { status: 200, body: { status: "identical", commits: [] } };
    if (p === `/repos/${repo}/actions/workflows/usage.yml/runs`) return { status: 200, body: { workflow_runs: [{ created_at: iso(5) }] } };
    if (p === `/repos/${repo}/actions/runs` && url.searchParams.has("status")) return NO_RUNS;
    return null;
  };
}

// readRepo 가 complete(=60초 캐시 저장) 가 되도록 넣은 정상 응답. 404 였을 때와 화면 결과가 같다(aiJobs [], 카드 링크 대체 없음).
const PLAN_NEXT_RUN_ID = 901;
/** 둘째 저장소의 진행 중 plan-next 실행. */
const PLAN_NEXT_RUN = (iso) => ({ id: PLAN_NEXT_RUN_ID, path: ".github/workflows/plan-next.yml", display_title: "plan-next", status: "in_progress", html_url: `https://github.com/${REPO2}/actions/runs/${PLAN_NEXT_RUN_ID}`, run_started_at: iso(1) });
/** GET /repos/example/orch-second/actions/runs/901/jobs — 'Codex pre-analysis' 단계가 진행 중. */
const PLAN_NEXT_JOBS = { total_count: 1, jobs: [{ status: "in_progress", steps: [{ name: "Should we write a plan now?", status: "completed" }, { name: "Codex pre-analysis", status: "in_progress" }] }] };
/** GET /repos/{repo}/actions/runs?status=in_progress|queued&per_page=100 — 진행·대기 중 AI 작업 없음(둘째 저장소의 in_progress 만 plan-next 하나). */
const NO_RUNS = { status: 200, body: { total_count: 0, workflow_runs: [] } };
/** GET /repos/{repo} (자기 저장소가 아닌 저장소의 Website) — 비어 있음. */
const NO_HOMEPAGE = { status: 200, body: { homepage: null } };
