// 엔진 2.141.0 재발 방지: 화면 시안 먼저(사파리 사진 + 사용자 확인 전 반영 안 함), 사파리 사진 확인, 엔진 밖 PR 찾기.
// 계기(12-19): 퀀트 채널이 엔진 밖에서 화면 시안을 크롬으로 찍고 계획·orch:pm 없이 PR을 직접 반영했다. 사파리 검사는 허브 CI에만 있었다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SCREEN_OK, screenGateFiles, screenApproved, screenAskText, screenAskMark, mustLook, samePhotosVerdict, samePhotosText, samePhotosMark } from "./screen-gate.mjs";
import { proofProblems } from "./screens-proof.mjs";
import { pickShots, encode, decode } from "./screens-log.mjs";
import { isEnginePr, outsidePrs, listedNumbers, outsideLine } from "./outside-work.mjs";
import { screenHold } from "./pm-merge.mjs";
import { safariGaps, setupProblems, aptCacheGap } from "./setup-check.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMPACT = { uiPaths: ["app/**/*.tsx", "app/**/*.css", "components/**"] };

test("2.141.0 화면 시안 대상: 화면 검사가 있고 uiPaths에 걸리는 파일만", () => {
  assert.deepEqual(screenGateFiles(["app/lab/page.tsx", "lib/a.ts"], IMPACT, true), ["app/lab/page.tsx"]);
  assert.deepEqual(screenGateFiles(["components/x/Y.tsx"], IMPACT, true), ["components/x/Y.tsx"]);
  assert.deepEqual(screenGateFiles(["lib/a.ts", "docs/x.md"], IMPACT, true), [], "화면 밖 파일");
  assert.deepEqual(screenGateFiles(["app/lab/page.tsx"], IMPACT, false), [], "화면 검사가 없으면 사진을 못 찍어 대상 아님");
  assert.deepEqual(screenGateFiles(["app/lab/page.tsx"], {}, true), [], "uiPaths 없음");
  assert.deepEqual(screenGateFiles(["app/lab/page.tsx"], null, true), []);
});

test("2.141.0 사용자 확인: 소유자가 마지막 커밋 뒤에 orch:screen-ok를 붙였을 때만(남이 붙임·옛 확인·뗌은 아님)", () => {
  const ev = (event, login, at, name = SCREEN_OK) => ({ event, actor: { login }, created_at: at, label: { name } });
  const since = "2026-12-19T10:00:00Z";
  assert.equal(screenApproved({ events: [ev("labeled", "o", "2026-12-19T10:05:00Z")], owner: "o", sinceIso: since }), true);
  assert.equal(screenApproved({ events: [ev("labeled", "x", "2026-12-19T10:05:00Z")], owner: "o", sinceIso: since }), false, "소유자가 아님");
  assert.equal(screenApproved({ events: [ev("labeled", "o", "2026-12-19T09:59:00Z")], owner: "o", sinceIso: since }), false, "커밋 전에 붙인 확인(사진이 바뀜)");
  assert.equal(screenApproved({ events: [ev("labeled", "o", "2026-12-19T10:05:00Z"), ev("unlabeled", "o", "2026-12-19T10:06:00Z")], owner: "o", sinceIso: since }), false, "뗌");
  assert.equal(screenApproved({ events: [ev("labeled", "o", "2026-12-19T10:05:00Z", "orch:go")], owner: "o", sinceIso: since }), false, "다른 라벨");
  assert.equal(screenApproved({ events: [], owner: "o", sinceIso: since }), false);
  assert.equal(screenApproved({ events: [ev("labeled", "o", "2026-12-19T10:05:00Z")], owner: null, sinceIso: since }), false, "소유자를 모르면 아님");
  const t = screenAskText({ sha: "abcdef1234", files: ["app/a.tsx"], where: "이 PR", repo: "o/r" });
  assert.ok(t.startsWith(screenAskMark("abcdef1234")), "커밋당 한 번 표시");
  assert.match(t, /사파리\(WebKit\) 폭 390·360과 크롬 390/);
  assert.match(t, /orch:screen-ok/);
});

test("2.141.0 사파리 사진 확인: 사파리 390·360과 크롬 390이 모두 있어야 통과", () => {
  assert.deepEqual(proofProblems(["home-webkit-390.png", "home-webkit-360.png", "home-390.png"]).problems, []);
  assert.equal(proofProblems(["home-390.png", "home-360.png"]).problems.length, 2, "크롬만(지금까지의 세 프로젝트)");
  assert.equal(proofProblems(["home-webkit-390.png", "home-webkit-360.png"]).problems.length, 1, "크롬 비교 없음");
  assert.equal(proofProblems([]).problems.length, 3, "사진 없음");
  assert.deepEqual(proofProblems(["agents-webkit-390.png", "agents-webkit-360.png", "projects-390.png"]).counts, { webkit390: 1, webkit360: 1, chrome390: 1 }, "허브 이름 규칙도 통과");
  // 실제 명령: 사진 없는 폴더면 실패(exit 1), 있으면 통과
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "proof-"));
  const run = () => { try { execFileSync(process.execPath, [path.join(HERE, "screens-proof.mjs"), dir], { stdio: "pipe" }); return 0; } catch (e) { return e.status; } };
  assert.equal(run(), 1);
  for (const n of ["a-webkit-390.png", "a-webkit-360.png", "a-390.png"]) fs.writeFileSync(path.join(dir, n), "x");
  assert.equal(run(), 0);
});

test("2.141.0 사진을 잡 로그로: 사파리 사진이 먼저 골라지고 되돌리기가 맞음", () => {
  const picked = pickShots(["z-390.png", "a-webkit-360.png", "a-webkit-390.png", "a-expanded-390.png", "a-430.png", "notes.txt"]);
  assert.deepEqual(picked, ["a-webkit-390.png", "a-webkit-360.png", "z-390.png", "a-expanded-390.png"]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("body")]);
  const back = decode(encode([{ name: "a-webkit-390.png", data: png }]));
  assert.ok(back.get("a-webkit-390.png").equals(png));
});

test("2.141.0 PM PR 화면 시안: 화면 파일을 바꾼 PR은 확인 전 합치지 않음(다른 결정은 그대로)", () => {
  const merge = { action: "merge", reason: "CI 통과" };
  assert.equal(screenHold(merge, { uiFiles: ["app/a.tsx"], approved: false }).action, "wait");
  assert.equal(screenHold(merge, { uiFiles: ["app/a.tsx"], approved: false }).screen, true);
  assert.equal(screenHold(merge, { uiFiles: ["app/a.tsx"], approved: true }), merge, "확인됨 → 합침");
  assert.equal(screenHold(merge, { uiFiles: [], approved: false }), merge, "화면 밖 PR은 그대로");
  const wait = { action: "wait", reason: "CI 대기" };
  assert.equal(screenHold(wait, { uiFiles: ["app/a.tsx"], approved: false }), wait, "아직 합칠 차례가 아니면 그대로");
  const src = fs.readFileSync(path.join(HERE, "pm-merge.mjs"), "utf8");
  assert.match(src, /d = screenHold\(d, \{ uiFiles, approved: screenApproved\(/, "실제 반영 경로에 연결");
});

test("2.141.0 계획 최종 PR 화면 시안: 자동 모드여도 합치기 바로 앞에서 확인을 봄", () => {
  const src = fs.readFileSync(path.join(HERE, "main.mjs"), "utf8");
  const gate = src.indexOf("if (gateNow && !(await screenOkFor(run.n, pr, st))) {\n    const same = await samePhotosPass(run, pr, photosSha, photosPr);\n    if (same === \"wait\") return;\n    if (!same) return askScreen(run, pr, photosSha, photosPr);\n  }");   // 2.189.0: 지문 비교용 st. 2.143.3: 시안 사진 커밋을 같이 넘김(2.153.0: 사진을 찍은 스텝 PR 번호도). 2.217.0: 사진이 main과 같으면 넘어감
  const merge = src.indexOf("await gh().put(`/pulls/${pr.number}/merge`", gate);
  assert.ok(gate > 0 && merge > gate && merge - gate < 500, "합치기 바로 앞");
  assert.match(src, /const impact = await readMainImpactMap\(\), hasScreens = await hasScreensOnMain\(\);\n  const screenGate = screenGateFiles\(C\.changedPaths\(files\), impact, hasScreens\)/);
  // 2.223.0: 바뀐 화면을 못 읽었으면(null) 화면 아님으로 보고 합치지 않는다
  const unknown = src.indexOf("const gateNow = st.screenGate || (await screenGateNow(pr));\n  if (gateNow === null) return log(");
  assert.ok(unknown > 0 && unknown < gate && gate - unknown < 300, "모름은 합치기 전에 끝냄");
  assert.match(src, /ev\.label\?\.name === SCREEN_OK && run\.state\?\.status === "finalizing"/, "라벨이 붙으면 다시 판정");
});

test("2.141.0 설정 점검: 화면 검사가 있는데 CI가 사파리를 설치·확인·기록하지 않으면 [설정] 알림", () => {
  const chromeOnly = "run: npx playwright install --with-deps chromium\nrun: npm run screens\n";
  assert.equal(safariGaps({ ci: chromeOnly, hasScreens: true }).length, 3);
  const good = 'run: npx playwright install --with-deps chromium webkit\nrun: node "$RUNNER_TEMP/orch/screens-proof.mjs" .screens\nrun: node "$RUNNER_TEMP/orch/screens-log.mjs" out .screens\n';
  assert.deepEqual(safariGaps({ ci: good, hasScreens: true }), []);
  // 2.170.0: 엔진 공통 설치 스크립트로 깔아도 사파리 설치로 셈, 크롬만 깔면 그대로 알림
  assert.deepEqual(safariGaps({ ci: good.replace("npx playwright install --with-deps chromium webkit", 'bash "$RUNNER_TEMP/orch/pw-install.sh" chromium webkit'), hasScreens: true }), []);
  assert.equal(safariGaps({ ci: good.replace("npx playwright install --with-deps chromium webkit", 'bash "$RUNNER_TEMP/orch/pw-install.sh" chromium'), hasScreens: true }).length, 1);
  assert.deepEqual(safariGaps({ ci: chromeOnly, hasScreens: false }), [], "화면 검사가 없는 저장소는 대상 아님");
  const p = setupProblems({ repo: "o/r", safari: safariGaps({ ci: chromeOnly, hasScreens: true }) });
  assert.equal(p.length, 1);
  assert.match(p[0], /사파리\(WebKit\)/);
  assert.match(p[0], /https:\/\/github\.com\/o\/r\/blob\/main\/\.github\/workflows\/ci\.yml/);
});

test("2.141.0 엔진 밖 PR: orch/ 갈래·orch:pm·봇은 엔진, 나머지 열린 것과 하루 안에 반영된 것만", () => {
  const now = Date.parse("2026-12-19T14:00:00Z");
  const pr = (n, ref, extra = {}) => ({ number: n, head: { ref }, labels: [], user: { login: "o", type: "User" }, state: "closed", merged_at: "2026-12-19T12:00:00Z", title: `t${n}`, ...extra });
  assert.equal(isEnginePr(pr(1, "orch/run-5-step-1")), true);
  assert.equal(isEnginePr(pr(2, "claude/x", { labels: [{ name: "orch:pm" }] })), true);
  assert.equal(isEnginePr(pr(3, "dependabot/npm", { user: { login: "dependabot[bot]", type: "Bot" } })), true);
  assert.equal(isEnginePr(pr(4, "pm/round21-a1")), false, "퀀트 #558 모양");
  const found = outsidePrs([
    pr(4, "pm/round21-a1"),
    pr(5, "pm/old", { merged_at: "2026-12-17T12:00:00Z" }),
    pr(6, "feature/x", { state: "open", merged_at: null }),
    pr(7, "fix/closed", { merged_at: null }),
    pr(8, "orch/run-9"),
  ], { nowMs: now });
  assert.deepEqual(found.map((p) => p.number), [4, 6], "하루 지난 것·닫히기만 한 것·엔진 PR은 뺌");
  const line = outsideLine(found[1], ["app/a.tsx"]);
  assert.match(line, /^- #6 /);
  assert.match(line, /orch:pm을 붙여/);
  assert.match(line, /화면 파일 1개/);
  assert.deepEqual([...listedNumbers(`x\n${line}\n- #4 t4 — …`)].sort(), [4, 6], "이미 적은 PR은 다시 안 적음");
});

test("2.141.0 허브 자기 ci.yml도 사파리 사진 점검을 통과(webkit 설치·screens-proof·사진 로그)", async () => {
  const { readFileSync } = await import("node:fs");
  const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.deepEqual(safariGaps({ ci, hasScreens: true }), []);
});

test("2.142.0 화면 검사 기준 한 곳(SCREEN_MATRIX): 사진 확인이 이 기준을 그대로 따르고, 기준을 바꾸면 어긋난 저장소가 실패", async () => {
  const { SCREEN_MATRIX, proofProblems: pp, matrixText } = await import("./screens-proof.mjs");
  assert.deepEqual(SCREEN_MATRIX.map((m) => [m.browser, m.widths]), [["webkit", [390, 360]], ["chromium", [390]]]);
  const shots = ["home-webkit-390.png", "home-webkit-360.png", "home-390.png"];
  assert.deepEqual(pp(shots).problems, []);
  const wider = [...SCREEN_MATRIX, { browser: "chromium", label: "크롬", widths: [360] }];
  assert.equal(pp(shots, wider).problems.length, 1, "기준에 크롬 360을 더하면 그 사진이 없는 저장소는 실패");
  assert.match(matrixText(), /사파리\(WebKit\) 390·360, 크롬 390/);
});

test("2.179.0 [경로] 설정 점검: 화면 검사 설치(pw-install.sh)가 시스템 패키지 보관을 안 쓰면 [설정] 알림(퀀트 #671 미러 느림)", () => {
  const without = 'run: bash "$RUNNER_TEMP/orch/pw-install.sh" chromium webkit\n';
  const withCache = '      - uses: actions/cache@v4\n        with:\n          path: ~/.orch-apt\n      - env:\n          PW_APT_CACHE: ~/.orch-apt\n        run: bash "$RUNNER_TEMP/orch/pw-install.sh" chromium webkit\n';
  assert.equal(aptCacheGap({ ci: without, hasScreens: true }), true);
  assert.equal(aptCacheGap({ ci: withCache, hasScreens: true }), false);
  assert.equal(aptCacheGap({ ci: withCache.replace("path: ~/.orch-apt", "path: ~/.x"), hasScreens: true }), true, "보관함 단계 없이 env만이면 알림");
  assert.equal(aptCacheGap({ ci: without, hasScreens: false }), false, "화면 검사 없는 저장소는 대상 아님");
  assert.equal(aptCacheGap({ ci: "run: npx playwright install --with-deps chromium webkit\n", hasScreens: true }), false, "pw-install.sh 전 설치는 사파리 점검이 맡음");
  assert.equal(aptCacheGap({ ci: null, hasScreens: true }), false);
  const p = setupProblems({ repo: "o/r", aptCache: true });
  assert.equal(p.length, 1);
  assert.match(p[0], /PW_APT_CACHE: ~\/\.orch-apt/);
  assert.match(p[0], /https:\/\/github\.com\/o\/r\/blob\/main\/\.github\/workflows\/ci\.yml/);
  assert.deepEqual(setupProblems({ repo: "o/r" }), [], "기본값은 알림 없음");
});

test("2.179.0 [경로] 허브 자기 ci.yml은 시스템 패키지 보관 점검을 통과한다(점검과 허브 설정이 어긋나지 않게)", () => {
  const ci = fs.readFileSync(path.join(HERE, "..", "..", ".github", "workflows", "ci.yml"), "utf8");
  assert.equal(aptCacheGap({ ci, hasScreens: true }), false);
});

test("2.183.0 [버그] 화면 확인 댓글: 사진이 실제로 올라갔는지 적고, 빠지면 '사진 실패'(허브 #803 패치노트 사진 셋이 빠졌는데 확인 부탁이 나감)", async () => {
  const { photoStatus, screenAskText } = await import("./screen-gate.mjs");
  // [빈 값] 묶음 없음·모양 이상
  for (const idx of [null, undefined, {}, { files: "x" }]) {
    const r = photoStatus(idx);
    assert.equal(r.ok, false);
    assert.equal(r.state, "pending", "2.183.1: 아직 없음은 실패가 아니라 올리는 중");
    assert.match(r.line, /사진 올리는 중/);
    assert.doesNotMatch(r.line, /사진 실패/);
  }
  // [실패] 0장
  assert.match(photoStatus({ files: [], skipped: [{ name: "a-390.png", reason: "PNG 아님" }] }).line, /사진 실패\(0장\)[\s\S]*빠짐 1장/);
  // [버그] #803 실제 모양: 패치노트 셋이 한 장 한도로 빠짐
  const r803 = photoStatus({ files: [{ name: "agents-390.png" }], skipped: ["360", "390", "430"].map((w) => ({ name: `patch-notes-${w}.png`, reason: "한 장 크기 한도(10485760바이트) 넘음" })) });
  assert.equal(r803.ok, false);
  assert.match(r803.line, /사진 실패\(빠진 사진 3장\)[\s\S]*`patch-notes-390\.png`\(한 장 크기 한도/);
  // [경계] 다 올라감 + 윗부분만 자른 사진(2.181.0)
  const ok = photoStatus({ files: [{ name: "agents-390.png" }, { name: "patch-notes-390.png", cropped: { rows: 4000, height: 30000 } }], skipped: [] });
  assert.equal(ok.ok, true);
  assert.match(ok.line, /사진 2장 올라감[\s\S]*윗부분만: `patch-notes-390\.png`\(4000\/30000줄\)/);
  // [잘림] 빠진 사진이 많으면 6장까지 적고 나머지 수
  const many = photoStatus({ files: [{ name: "a-390.png" }], skipped: Array.from({ length: 9 }, (_, i) => ({ name: `s${i}-390.png` })) });
  assert.match(many.line, /외 3장/);
  assert.match(many.line, /이유 모름/);
  // 댓글에 그 줄이 들어가고, 안 넘기면 예전 모양 그대로
  const t = screenAskText({ sha: "0e9ce3e2a9fc9525ce9042d8d6c57b708dcea067", files: ["src/x.tsx"], where: "#803", repo: "o/r", pr: 805, photos: r803 });
  assert.match(t, /사진 실패\(빠진 사진 3장\)/);
  assert.ok(t.indexOf("사진 실패") < t.indexOf("orch:screen-ok"), "확인 라벨 안내보다 먼저");
  assert.doesNotMatch(screenAskText({ sha: "0e9ce3e2a9fc9525ce9042d8d6c57b708dcea067", files: ["src/x.tsx"], where: "#803", repo: "o/r", pr: 805 }), /사진 실패|올라감/);
});

// 2.183.1 [버그] 검수 #872: 사진 묶음은 확인 부탁과 같은 때(또는 늦게) 올라오는데 한 번만 읽어, 정상 계획에도 '사진 실패(아직 없음)'이
// 남고 #803처럼 늦게 올라온 묶음의 빠진 사진 이름이 안 나왔다. 아직 없으면 '올리는 중'으로 쓰고, 다시 평가할 때 그 줄만 실제 결과로 고친다.
test("2.183.1 [버그] 화면 확인 글: 사진 줄이 '올리는 중'이면 다시 평가할 때 실제 결과로 고치고, 이미 결과면 그대로", async () => {
  const { photoStatus, screenAskText, refreshPhotoLine, screenAskStep, photoMark, screenAskMark } = await import("./screen-gate.mjs");
  const sha = "0e9ce3e2a9fc9525ce9042d8d6c57b708dcea067";
  const pending = photoStatus(null);
  const text = screenAskText({ sha, files: ["src/x.tsx"], where: "#803", repo: "o/r", pr: 805, photos: pending });
  assert.ok(text.includes(photoMark("pending")), "줄 맨 앞 표시");
  const r803 = photoStatus({ files: [{ name: "agents-390.png" }], skipped: ["360", "390", "430"].map((w) => ({ name: `patch-notes-${w}.png`, reason: "한 장 크기 한도 넘음" })) });
  // [순서] 처음: 글 없음 → 새로 씀
  assert.deepEqual(screenAskStep({ comments: [], sha, photos: pending, text: () => text }), { post: text });
  // [되풀이] 아직도 없음 → 그대로(같은 커밋에 두 번 안 씀)
  assert.equal(screenAskStep({ comments: [{ id: 7, body: text }], sha, photos: pending, text: () => "x" }), null);
  // [경로] 묶음이 올라옴(#803 모양) → 사진 줄만 고침, 나머지 그대로
  const st = screenAskStep({ comments: [{ id: 7, body: text }], sha, photos: r803, text: () => "x" });
  assert.equal(st.patch.id, 7);
  assert.match(st.patch.body, /사진 실패\(빠진 사진 3장\)[\s\S]*`patch-notes-390\.png`/);
  assert.doesNotMatch(st.patch.body, /사진 올리는 중/);
  assert.equal(st.patch.body.replace(/<!-- orch-screen-photos[^\n]*/, ""), text.replace(/<!-- orch-screen-photos[^\n]*/, ""), "다른 줄은 그대로");
  // [겹침] 이미 결과(fail·ok)인 글은 새 결과가 와도 고치지 않음(사용자가 본 글이 바뀌지 않게)
  assert.equal(refreshPhotoLine(st.patch.body, photoStatus({ files: [{ name: "a.png" }], skipped: [] })), null);
  // [없음] 예전 글(표시 없음)·빈 값은 그대로
  assert.equal(refreshPhotoLine(`${screenAskMark(sha)}\n옛 글`, r803), null);
  assert.equal(refreshPhotoLine(null, r803), null);
  assert.equal(refreshPhotoLine(text, null), null);
  // 다른 커밋 글은 내 글로 안 봄 → 새로 씀
  assert.ok(screenAskStep({ comments: [{ id: 7, body: text }], sha: "1".repeat(40), photos: pending, text: () => "new" }).post === "new");
});

test("2.183.1 readShotIndex: 갈래 orch-screens의 pr-<n>/<sha7>/index.json을 읽고, 없거나(404)·깨졌거나·오류면 null", async () => {
  const { readShotIndex } = await import("./screen-gate.mjs");
  const calls = [];
  const enc = (o) => ({ content: Buffer.from(JSON.stringify(o)).toString("base64") });
  const idx = { files: [{ name: "a.png" }], skipped: [] };
  assert.deepEqual(await readShotIndex(async (p, o) => (calls.push([p, o]), enc(idx)), 805, "a4fc2d8aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), idx);
  assert.match(calls[0][0], /^\/contents\/pr-805\/a4fc2d8\/index\.json\?ref=orch-screens$/);
  assert.deepEqual(calls[0][1], { allow404: true });
  assert.equal(await readShotIndex(async () => null, 805, "a4fc2d8"), null);
  assert.equal(await readShotIndex(async () => ({ content: Buffer.from("{깨짐").toString("base64") }), 805, "a4fc2d8"), null);
  assert.equal(await readShotIndex(async () => { throw new Error("500"); }, 805, "a4fc2d8"), null);
  assert.equal(await readShotIndex(async () => enc(null), 805, "a4fc2d8"), null);
});

import { screenFingerprint, screenApprovalSince } from "./screen-gate.mjs";
test("2.189.0 화면 확인 지문: main만 들어온 커밋(PR 파일 내용 그대로)은 같은 지문, 계획 파일이 바뀌면 다른 지문", () => {
  const a = [{ filename: "src/ui/a.tsx", sha: "b1", status: "modified" }, { filename: "src/lib/x.ts", sha: "b2", status: "added" }];
  assert.equal(screenFingerprint(a), screenFingerprint([...a].reverse()), "순서는 상관없음");
  assert.notEqual(screenFingerprint(a), screenFingerprint([{ ...a[0], sha: "b9" }, a[1]]), "내용이 바뀌면 다름");
  assert.notEqual(screenFingerprint(a), screenFingerprint([a[0]]), "파일이 빠지면 다름");
  assert.equal(screenFingerprint([]), null);
  assert.equal(screenFingerprint(null), null);
  assert.equal(screenFingerprint([{ sha: "x" }, null]), null, "이름 없는 줄은 셈하지 않음");
  const ui = ["src/ui/a.tsx"];
  assert.equal(screenFingerprint(a, ui), screenFingerprint([a[0], { ...a[1], sha: "b8" }], ui), "화면 파일만: 화면 밖 파일이 바뀌어도 같음");
  assert.notEqual(screenFingerprint(a, ui), screenFingerprint([{ ...a[0], sha: "b9" }, a[1]], ui), "화면 파일이 바뀌면 다름");
  assert.equal(screenFingerprint(a, []), null, "화면 파일이 없으면 null(예전처럼)");
});

test("2.189.0 화면 확인 기준 시각: 지문이 같으면 부탁 시각부터, 다르거나 모르면 마지막 커밋 시각", () => {
  const headDate = "2026-12-22T12:00:00Z", askAt = "2026-12-22T10:00:00Z";
  assert.equal(screenApprovalSince({ headDate, fp: "f", askFp: "f", askAt }), askAt, "main 합치기 뒤: 부탁 시각부터");
  assert.equal(screenApprovalSince({ headDate, fp: "g", askFp: "f", askAt }), headDate, "계획 파일이 바뀜");
  assert.equal(screenApprovalSince({ headDate, fp: null, askFp: "f", askAt }), headDate, "지문을 못 읽음");
  assert.equal(screenApprovalSince({ headDate, fp: "f", askFp: null, askAt: null }), headDate, "부탁 기록 없음(옛 상태)");
  assert.equal(screenApprovalSince({ headDate, fp: "f", askFp: "f", askAt: "깨진 값" }), headDate);
  assert.equal(screenApprovalSince({ headDate: "2026-12-22T09:00:00Z", fp: "f", askFp: "f", askAt }), "2026-12-22T09:00:00Z", "부탁이 커밋보다 뒤면 커밋 시각(더 이른 쪽)");
  assert.equal(screenApprovalSince({ headDate: null, fp: "f", askFp: "f", askAt }), askAt);
  assert.equal(screenApprovalSince({ headDate: null, fp: null, askFp: null, askAt: null }), null);
});

test("2.189.0 화면 확인 기준 시각 경계: 딱 같은 시각·이미 지난 부탁·아주 큰·작은 시각 값", () => {
  const t = "2026-12-22T10:00:00Z";
  assert.equal(screenApprovalSince({ headDate: t, fp: "f", askFp: "f", askAt: t }), t, "딱 그 시각: 같은 값");
  assert.equal(screenApprovalSince({ headDate: t, fp: "f", askFp: "f", askAt: "2020-01-01T00:00:00Z" }), "2020-01-01T00:00:00Z", "이미 지난(오래된) 부탁도 지문이 같으면 부탁 시각부터");
  const max = "+275760-09-13T00:00:00.000Z", min = "-271821-04-20T00:00:00.000Z";
  assert.equal(screenApprovalSince({ headDate: t, fp: "f", askFp: "f", askAt: max }), t, "아주 큰 시각(Date 최대) 부탁 → 더 이른 커밋 시각");
  assert.equal(screenApprovalSince({ headDate: t, fp: "f", askFp: "f", askAt: min }), min, "아주 작은 시각(Date 최소)");
  assert.equal(screenApprovalSince({ headDate: t, fp: "f", askFp: "f", askAt: "+275760-09-13T00:00:00.001Z" }), t, "범위를 넘는 시각은 깨진 값으로 봄");
  assert.equal(screenApprovalSince({ headDate: t, fp: "f", askFp: "f", askAt: 1e308 }), t, "숫자 값(1e308)도 깨진 값");
});

test("2.189.0 확인 부탁 글: 계획 최종 PR은 '화면 파일이 바뀐 커밋'일 때만 다시 확인, PM PR은 예전 문구", () => {
  const base = { sha: "a".repeat(40), files: ["src/a.tsx"], where: "x", repo: "o/r" };
  assert.match(screenAskText(base), /커밋이 더 생기면 다시 확인이 필요합니다\./, "기본(PM PR)");
  const plan = screenAskText({ ...base, again: "화면 파일이 바뀐 커밋이 더 생기면 다시 확인이 필요합니다(main만 들여온 커밋은 앞 확인을 그대로 씁니다)." });
  assert.match(plan, /화면 파일이 바뀐 커밋이 더 생기면/);
  const src = fs.readFileSync(path.join(HERE, "main.mjs"), "utf8");
  assert.match(src, /: PLAN_SCREEN_AGAIN \}/, "계획 최종 PR 부탁은 새 문구");
});

import { askPhotoMark } from "./screen-gate.mjs";
test("2.189.0 부탁 글의 사진 줄 표시 읽기(사진 묶음이 정리된 뒤)", () => {
  const sha = "c".repeat(40);
  const body = (st) => `${screenAskMark(sha)}\n- x\n<!-- orch-screen-photos:v1 ${st} -->📷 사진`;
  assert.equal(askPhotoMark([{ body: body("ok") }], sha), "ok");
  assert.equal(askPhotoMark([{ body: body("fail") }], sha), "fail");
  assert.equal(askPhotoMark([{ body: body("weird") }], sha), null, "모르는 표시");
  assert.equal(askPhotoMark([{ body: `${screenAskMark(sha)}\n줄 없음` }], sha), null);
  assert.equal(askPhotoMark([{ body: body("ok") }], "d".repeat(40)), null, "다른 커밋의 부탁");
  assert.equal(askPhotoMark(null, sha), null);
});

// 2.217.0 재발 방지: 사진이 고치기 전 main과 같으면 확인 없이 넘어감(사용자 12-23 "똑같으면 넘어가"). 규칙을 느슨하게 만들면 아래가 실패한다.
test("2.217.0 samePhotosVerdict: 모든 화면·너비가 픽셀까지 같을 때만 넘어가고, 하나라도 아니면 묻는다", () => {
  const px = (c) => c.repeat(64);
  const HS = "a1".repeat(20), BS = "b2".repeat(20);
  const COVERS = ["app/page.tsx", "app/start/StartSurvey.tsx", "components/AiSheet.tsx"];
  const shots = (list, extra = {}) => ({ sha: HS, covers: COVERS, files: list.map(([name, route]) => ({ name, route })), shots: list.map(([name, , pixels]) => ({ name, pixels })), skipped: [], ...extra });
  const same = [["home-390.png", "home", px("a")], ["home-webkit-360.png", "home", px("b")], ["start-390.png", "start", px("c")]];
  const UI = { uiPaths: ["app/**/*.tsx", "app/**/*.css", "components/**"] };
  const ch = (filename, patch = "@@ -1 +1 @@\n-  a\n+  b") => ({ filename, patch });
  const v = (head, base, files = ["components/AiSheet.tsx"], impact = {}) => samePhotosVerdict({ head, base: base && { ...base, sha: BS }, headSha: HS, baseSha: BS, files: files.map((f) => (typeof f === "string" ? ch(f) : f)), impact: { ...UI, ...impact } });
  assert.deepEqual(v(shots(same), shots(same)), { ok: true, why: "사진 3장이 모두 main과 같음", count: 3 });
  // [경계] 픽셀 하나라도 다름(지문이 다름)
  assert.equal(v(shots([...same.slice(0, 2), ["start-390.png", "start", px("d")]]), shots(same)).ok, false);
  // [없음] 앞 사진 없음·뒤 사진 없음·0장
  assert.equal(v(shots(same), null).ok, false);
  assert.equal(v(null, shots(same)).ok, false);
  assert.equal(v(shots([]), shots([])).ok, false);
  // 새 화면·없어진 화면·너비 하나 빠짐
  assert.equal(v(shots([...same, ["new-390.png", "new", px("e")]]), shots(same)).ok, false, "새 화면");
  assert.equal(v(shots(same.slice(0, 2)), shots(same)).ok, false, "없어진 화면");
  // [실패] 비교 목록 없음(옛 묶음·너무 많음)·지문 없음·지문 형식 아님
  assert.equal(v(shots(same, { shots: undefined }), shots(same)).ok, false, "뒤 묶음에 비교 목록 없음");
  assert.equal(v(shots(same), shots(same, { shots: null })).ok, false, "앞 묶음에 비교 목록 없음");
  // 갈래에 올리지 않은 사진(넓은 폭·폭 없는 이름·한도로 빠짐)이 달라도 묻는다
  for (const name of ["home-1280.png", "home-320.png", "switch-codex.png"]) {
    const w = (c) => ({ shots: [...same.map(([n, , pixels]) => ({ name: n, pixels })), { name, pixels: px(c) }], skipped: [{ name, reason: "x" }] });
    assert.equal(v(shots(same, w("e")), shots(same, w("e"))).count, 4, name);
    assert.equal(v(shots(same, w("e")), shots(same, w("f"))).ok, false, name);
  }
  assert.equal(v(shots(same.map(([n, r]) => [n, r, undefined])), shots(same.map(([n, r]) => [n, r, undefined]))).ok, false, "지문 없음끼리 같다고 보지 않음");
  assert.equal(v(shots(same.map(([n, r]) => [n, r, "x"])), shots(same.map(([n, r]) => [n, r, "x"]))).ok, false, "지문 형식 아님");
  // [겹침] 같은 이름이 두 번
  assert.equal(v(shots([...same, same[0]]), shots([...same, same[0]])).ok, false);
  // [경로] 자료 저장소(dataPaths)는 screensSameSkip true일 때만, screensSameSkip false면 안 씀, screensSameNeedLook에 든 파일을 바꾸면 물음
  assert.equal(v(shots(same), shots(same), ["components/AiSheet.tsx"], { dataPaths: ["lib/db/**"] }).ok, false, "자료 저장소 기본은 물음(퀀트 '데이터 연결 중')");
  assert.equal(v(shots(same), shots(same), ["components/AiSheet.tsx"], { dataPaths: ["lib/db/**"], screensSameSkip: true }).ok, true);
  assert.equal(v(shots(same), shots(same), ["components/AiSheet.tsx"], { screensSameSkip: false }).ok, false);
  assert.equal(v(shots(same), shots(same), ["app/stock/[code]/StockCard.tsx"], { screensSameNeedLook: ["app/stock/**"] }).ok, false, "사진에 안 나오는 화면");
  // 바뀐 화면 파일은 모두 사진에 실제로 나오는 것이어야 함(covers)
  const same1 = (files) => v(shots(same), shots(same), files).ok;
  assert.equal(same1(["app/page.tsx", "app/start/StartSurvey.tsx", "lib/learner.ts", "docs/x.md"]), true, "사진에 나오는 화면 파일 + 화면 밖 파일");
  for (const f of ["app/glossary/page.tsx", "components/OnlyProgress.tsx", "app/layout.tsx", "app/globals.css"]) assert.equal(same1(["app/page.tsx", f]), false, `사진으로 알 수 없음: ${f}`);
  assert.equal(v(shots(same, { covers: undefined }), shots(same)).ok, false, "[없음] 목록 없는 옛 묶음");
  assert.equal(v(shots(same), shots(same), []).ok, false, "[빈 값] 바뀐 파일을 모름");
  // 넓은 화면 전용 모양을 바꾸면 폰 사진으로 알 수 없음 — 바뀐 줄만 봄
  for (const line of ['+ <div className="p-2 md:grid">', "- <a className='max-lg:hidden'>", "+ const w = window.innerWidth;", "+ `lg:flex`"]) assert.equal(same1([ch("app/page.tsx", `@@ -1 +1 @@\n${line}`)]), false, line);
  for (const line of ['  <div className="md:grid">', '+ <p>form: a</p>', '+ const xl = 1;']) assert.equal(same1([ch("app/page.tsx", `@@ -1 +1 @@\n${line}`)]), true, line);
  assert.equal(same1([{ filename: "app/page.tsx" }]), false, "[잘림] 바뀐 내용(patch)이 없음");
  // 폰 사진에 안 나오는 모양(어두운 화면·인쇄·변형이 겹친 꼴), 화면마다 다른 갈림
  for (const line of ['+ <a className="hover:md:p-2">', '+ <a className="group-hover:lg:p-2">', '+ <a className="!md:p-2">', '+ <a className="min-md:p-2">', '+ <a className="@md:p-2">', '+ <a className="min-[900px]:p-2">', '+ <a className="tablet:p-2">', '+ <a className="dark:p-2">', '+ <a className="print:hidden">', '+ useMediaQuery("(min-width: 900px)")', '+ <source media="(min-width: 900px)">', '+ el.clientWidth', "+ if (pathname === '/progress') return null;"])
    assert.equal(same1([ch("app/page.tsx", `@@ -1 +1 @@\n${line}`)]), false, line);
  // 화면 밖 설정·모양 파일, 화면 밖으로 옮긴 파일
  for (const f of ["package.json", "package-lock.json", "next.config.mjs", "postcss.config.mjs", "styles/x.css"]) assert.equal(same1(["app/page.tsx", f]), false, f);
  assert.equal(same1([{ ...ch("lib/old.ts"), previous_filename: "app/old/page.tsx" }]), false, "화면 밖으로 옮긴 파일");
  // [실패] 서로 다른 화면의 사진이 같음(로그인으로 튕김) — 앞뒤가 같아도 묻는다. 같은 화면의 다른 브라우저는 같아도 됨
  const bounced = [["home-390.png", "home", px("a")], ["start-390.png", "start", px("a")]];
  assert.equal(v(shots(bounced), shots(bounced)).ok, false);
  const twin = [["home-390.png", "home", px("a")], ["home-webkit-390.png", "home", px("a")]];
  assert.equal(v(shots(twin), shots(twin)).ok, true);
  // 묶음에 적힌 커밋이 기대한 커밋과 다름(앞 7자만 같은 폴더)
  assert.equal(samePhotosVerdict({ head: shots(same), base: shots(same, { sha: BS.slice(0, 7) + "0".repeat(33) }), headSha: HS, baseSha: BS, files: [ch("app/page.tsx")], impact: UI }).ok, false);
  assert.equal(samePhotosVerdict({ head: shots(same), base: shots(same, { sha: BS }), files: [ch("app/page.tsx")], impact: UI }).ok, false, "기대한 커밋을 모름");
});

test("2.217.0 mustLook: 사진 없이도 묻는다가 정해지는 규칙 — 화면 설정을 못 읽거나 바뀐 파일을 다 모르면 묻는 쪽", () => {
  const UI = { uiPaths: ["app/**/*.tsx", "components/**"] };
  const ch = (filename, line = "+  b") => ({ filename, patch: `@@ -1 +1 @@\n-  a\n${line}` });
  const m = (files, impact = UI, fileCount = null) => mustLook({ files, impact, fileCount });
  assert.equal(m([ch("app/page.tsx"), ch("docs/x.md")]), null, "사진을 비교해 볼 만함");
  // [실패·없음·빈 값] 설정을 못 읽음·화면 파일 목록이 없음 → 화면 파일이 안 잡혀도 넘어가지 않음
  for (const impact of [null, undefined, "x", []]) assert.match(mustLook({ files: [ch("app/page.tsx")], impact }), /못 읽음/, JSON.stringify(impact));
  for (const impact of [{}, { uiPaths: [] }]) assert.match(m([ch("src/zzz.tsx")], impact), /화면 파일을 알 수 없음/, JSON.stringify(impact));
  assert.match(m([ch("docs/x.md")]), /화면 파일을 알 수 없음/);
  // [잘림] 목록이 1000개에서 잘림·PR에 적힌 수와 다름
  const many = (n) => Array.from({ length: n }, (_, i) => ch(i ? `docs/${i}.md` : "app/page.tsx"));
  assert.equal(m(many(999)), null);
  assert.match(m(many(1000)), /다 알 수 없음/);
  assert.equal(m(many(3), UI, 3), null);
  assert.match(m(many(3), UI, 4), /다 알 수 없음/);
  assert.match(m([]), /다 알 수 없음/);
  // [경계] 들여쓰기 없이 줄 맨 앞에 온 넓은 화면 전용 모양
  for (const line of ["+md:flex", "-md:flex", "+  md:flex"]) assert.match(m([ch("app/page.tsx", line)]), /폰 사진에 안 나오는/, line);
});

test("2.217.0 넘어간 기록 글: 커밋 표식, 비교한 main 커밋, 확인 라벨을 붙이지 않았다는 말", () => {
  const t = samePhotosText({ sha: "A".repeat(40), baseSha: "b".repeat(40), count: 9, files: ["app/start/StartSurvey.tsx"] });
  assert.ok(t.startsWith(samePhotosMark("a".repeat(40))));
  assert.match(t, /CI 사진 9장이 고치기 전 main\(`bbbbbbb`\) 사진과 모든 화면·모든 너비에서 픽셀까지 같아요/);
  assert.match(t, new RegExp(`\`${SCREEN_OK}\` 라벨은 붙이지 않았어요`));
  assert.match(t, /눌러야 나오는 모습.*찍히지 않은 폭에서만 보이는 부분은 이 비교로는 알 수 없어요/, "알 수 없는 것을 같이 적음");
});
