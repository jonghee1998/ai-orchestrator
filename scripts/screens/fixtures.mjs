// 가짜 GitHub API 응답 (결과 화면 테스트용). 작업은 새 엔진의 카드(Issue 본문의 「지금 → 바뀐 뒤」 칸 + 소유자 댓글의 상태 한 줄)다.
// 토큰·개인정보 없음. 저장소 이름도 가짜(example/orch-screens).
import { ideaHash } from "../orch/idea-review.mjs";
import { foundBody, FOUND_LABEL } from "../orch/work-source.mjs";
import { writeMarker } from "../orch/markers.mjs";   // 2.159.0 표식은 엔진과 같은 쓰기로

export const REPO = "example/orch-screens";
export const REPO2 = "example/orch-second"; // 두 번째 가짜 저장소: 여러 저장소에 걸친 '지금 일하는 AI' 예시용
export const REPO3 = "example/orch-third"; // 구조 탭 전용 가짜 저장소: docs/architecture.json 404 → '구조 문서 없음'
export const REPO4 = "example/orch-fourth"; // 구조 탭 전용 가짜 저장소: docs/architecture.json 조회 500 → '구조 읽기 실패'
const OWNER = { login: "example" }; // REPO owner — the engine and the dashboard only accept owner-authored cards
const ACTIONS_BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };

/** 카드 Issue 하나. 라벨이 없으면 승인 대기, orch:run 이면 하는 중, orch:done 이면 끝남. */
const cardIn = (repo) => (number, name, label, extra = {}) => ({ number, title: `[카드] ${name}`, body: "### 무엇을\n시험용 카드\n\n### 지금 → 바뀐 뒤\n- 회색 → 파랑\n", html_url: `https://github.com/${repo}/issues/${number}`,
  state: label === "orch:done" ? "closed" : "open", user: OWNER, labels: label ? [{ name: label }] : [], ...extra });
const card = cardIn(REPO), card2 = cardIn(REPO2);
/** 카드 상태 댓글(engine/state.mjs 와 같은 모양): 소유자가 단 댓글 하나. */
const cardState = (s) => {
  const text = JSON.stringify(s);
  return [{ id: 1, body: `<!-- orch-card ${text} -->`, user: OWNER }];
};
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
 * 기다리는 카드 둘(REPO)과 그 상태 댓글: #14 는 사용량 한도가 풀리면 저절로 이어지는 카드, #15 는 사용자의 답을 기다리는 카드.
 * run.mjs 가 열린 목록에 덧붙여 쓴다. 기본 가짜 데이터(githubFixtures)에는 넣지 않는다(다른 화면의 개수 검사가 달라짐).
 */
export function waitingCards(now) {
  const ms = (minAgo) => now.getTime() - minAgo * 60_000;
  return {
    issues: [card(14, "한도 기다리는 시험 작업", "orch:run"), card(15, "답 기다리는 시험 작업", "orch:run")],
    comments: { 14: cardState({ phase: "make", round: 1, sent: ms(10), until: ms(-120) }), 15: cardState({ phase: "ask", round: 1, ask: { kind: "question", at: ms(10) } }) },
  };
}

/** @param {Date} now — usage snapshot is "fresh" relative to this, so the dashboard never asks for a refresh. */
export function githubFixtures(now) {
  const ms = (minAgo) => now.getTime() - minAgo * 60_000;
  const iso = (minAgo) => new Date(ms(minAgo)).toISOString();
  const runsOpen = [card(11, "상황판 시험 작업", "orch:run"), card(12, "사진 기다리는 시험 작업", "orch:run")];
  // 끝난 작업 #10·#9: 프로젝트 탭에는 나오지 않는다(끝난 일은 패치노트 탭). 남은 할 일·4칸 셈에서도 빠진다.
  const runsDone = [card(10, "끝난 시험 작업", "orch:done"), card(9, "배포된 시험 작업", "orch:done")];
  const pending = card(13, "승인 기다리는 시험 카드", null); // 승인 대기: 소유자 작성 + 라벨 없음
  const comments = {
    11: cardState({ phase: "make", round: 1, sent: ms(3) }),
    12: cardState({ phase: "ask", round: 1, pr: 99, ask: { kind: "photo", at: ms(10) } }),
  };
  const openUnlabeled = [pending, ...runsOpen];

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

  const second = secondRepoFixtures(iso, ms, usage);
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

// 두 번째 저장소(example/orch-second): 구현 중 #31 · 검수 중 #32 · 사진 확인 대기(사용자) #33. 진행 중 idea-review 실행 하나(Codex 단계 → Codex 줄).
// 끝난 #30 (orch:done 에만) + roadmap phases 6개 → 카드 머리 '단계 2/6 완료'.
function secondRepoFixtures(iso, ms, usage) {
  const mk = (number, title, body) => ({ number, title, body, html_url: `https://github.com/${REPO2}/issues/${number}`, state: "open", user: OWNER });
  const runs = [card2(31, "의견 보내기 멈춤 고치기", "orch:run"), card2(32, "둘째저장소 검수 작업", "orch:run"), card2(33, "구조 탭 설명 글 고치기", "orch:run")];
  const comments = {
    31: cardState({ phase: "make", round: 1, sent: ms(2) }),
    32: cardState({ phase: "check", round: 1, pr: 78, sent: ms(4) }),
    33: cardState({ phase: "ask", round: 1, pr: 77, ask: { kind: "photo", at: ms(8) } }),
  };
  // 끝난 #30: orch:done(state=closed) 응답에만 있음. 진행 단계 P2(ref 30)가 이것으로 자동 완료된다.
  const runsDone = [card2(30, "둘째저장소 끝난 단계", "orch:done")];
  const usageIssue = mk(5, "AI 사용량", `엔진이 갱신하는 AI 사용량입니다.\n\n${writeMarker("usage", usage)}`);
  const variables = [{ name: "ORCH_FABLE", value: "off" }, { name: "ORCH_CODEX", value: "on" }, { name: "ORCH_PAUSED", value: "off" }];
  // app: 다른 프로젝트 화면 링크 (문구는 항상 '대시보드 열기')
  // phases 6개: P1 완료 · P2 ref 30(끝난 run) → 자동 완료 · P3 ref 31(구현 중) → 자동 진행(굵게) · P4 는 ref 32(검수 중)
  // · P5(tasks)·P6 은 item 없는 '예정' · #33 은 단계 미지정 → '단계 2/6 완료'
  const roadmap = {
    version: 1, setup: [{ id: "0.1", title: "둘째로드맵 저장소", status: "done", note: null }], expansion: [], app: { url: "https://example.com/" },
    phases: [
      { id: "P1", title: "둘째진행 기초 공사", status: "done", note: null },
      { id: "P2", title: "둘째진행 연결 완료", status: "todo", note: "끝난 작업으로 자동 완료", ref: 30 },
      { id: "P3", title: "둘째진행 연결 구현", status: "todo", note: null, ref: 31 },
      { id: "P4", title: "둘째진행 마무리", status: "todo", note: null, ref: 32 },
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
      if (label === "orch:done" && q.get("state") === "closed") return { status: 200, body: runsDone };
      if (label === "orch:usage") return { status: 200, body: [usageIssue] };
      if (label === null && q.get("state") === "open" && q.get("per_page") === "100") return { status: 200, body: runs };
      if (label === null && q.get("state") === "all") return { status: 200, body: runs };
      return { status: 200, body: [] };
    }
    const cm = /\/issues\/(\d+)\/comments$/.exec(p);
    if (cm) return { status: 200, body: comments[cm[1]] ?? [] };
    if (p === `/repos/${REPO2}/actions/variables`) return { status: 200, body: { total_count: variables.length, variables } };
    if (p === `/repos/${REPO2}/contents/docs/roadmap.json`) return { status: 200, body: roadmapContent };
    if (p === `/repos/${REPO2}/compare/prod-deployed...main`) return { status: 200, body: { status: "identical", commits: [] } };
    if (p === `/repos/${REPO2}/actions/workflows/usage.yml/runs`) return { status: 200, body: { workflow_runs: [{ created_at: iso(5) }] } };
    // 진행 중인 실행은 idea-review 하나(Codex 단계 → '지금 일하는 AI' Codex 줄에 '아이디어 검토 중'), 대기 중은 없음.
    if (p === `/repos/${REPO2}/actions/runs` && q.has("status")) return q.get("status") === "in_progress" ? { status: 200, body: { total_count: 1, workflow_runs: [IDEA_REVIEW_RUN(iso)] } } : NO_RUNS;
    if (p === `/repos/${REPO2}/actions/runs/${IDEA_REVIEW_RUN_ID}/jobs`) return { status: 200, body: IDEA_REVIEW_JOBS };
    if (p === `/repos/${REPO2}`) return NO_HOMEPAGE;
    return null;
  };
}

const CARD = cardIn(REPO3)(41, "셋째저장소 카드 작업", "orch:run");

// 구조 탭 전용 가짜 저장소 둘(example/orch-third · example/orch-fourth): 작업은 third 의 새 엔진 카드 하나뿐이고 나머지 목록은 빈 응답이다.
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
    if (p === `/repos/${repo}/issues`) return { status: 200, body: repo === REPO3 && url.searchParams.get("state") === "open" && label === null ? [CARD] : [] };
    if (p === `/repos/${REPO3}/issues/${CARD.number}/comments`) return { status: 200, body: cardState({ phase: "check", round: 1, pr: 42 }) };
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
const IDEA_REVIEW_RUN_ID = 901;
/** 둘째 저장소의 진행 중 idea-review 실행. */
const IDEA_REVIEW_RUN = (iso) => ({ id: IDEA_REVIEW_RUN_ID, path: ".github/workflows/idea-review.yml", display_title: "idea-review", status: "in_progress", html_url: `https://github.com/${REPO2}/actions/runs/${IDEA_REVIEW_RUN_ID}`, run_started_at: iso(1) });
/** GET /repos/example/orch-second/actions/runs/901/jobs — 'Codex opinion' 단계가 진행 중. */
const IDEA_REVIEW_JOBS = { total_count: 1, jobs: [{ status: "in_progress", steps: [{ name: "Codex login lock", status: "completed" }, { name: "Codex opinion", status: "in_progress" }] }] };
/** GET /repos/{repo}/actions/runs?status=in_progress|queued&per_page=100 — 진행·대기 중 AI 작업 없음(둘째 저장소의 in_progress 만 idea-review 하나). */
const NO_RUNS = { status: 200, body: { total_count: 0, workflow_runs: [] } };
/** GET /repos/{repo} (자기 저장소가 아닌 저장소의 Website) — 비어 있음. */
const NO_HOMEPAGE = { status: 200, body: { homepage: null } };
