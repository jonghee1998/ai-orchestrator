import "./test-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { docsNotice } from "./ci-reuse.mjs";
import { onePrOn, onePrWhyNot, finalBodyWith, stepBodyOf, requiredContexts, screensSame, docsPassMain, baseFiltered, BODY_MAX, cancelLive } from "./one-pr.mjs";
import { parsePrMarker, parseFinalMarker, prMarker, finalMarker, runBranch, stepBranch, composeBody, extractSummary } from "./core.mjs";
import { nearlyDone } from "./prewrite.mjs";

const OK = { on: true, lane: null, mockup: false, reviewer: "claude", autoMerge: true, runBehind: 0, covers: { ok: true }, screensSame: true, docs: true, baseFiltered: false, required: ["test"], checks: ["test"], bodySize: 10 };

test("2.252.0 [설정] 스위치: 없으면 켬, off·읽을 수 없는 값은 끔", () => {
  for (const on of [undefined, "", " ", "on", "ON", "true", "1"]) assert.equal(onePrOn({ ORCH_ONE_PR: on }), true, String(on));
  for (const off of ["off", "0", "false", "no", "x"]) assert.equal(onePrOn({ ORCH_ONE_PR: off }), false, off);
});

test("2.252.0 [없음]·[빈 값] 조건을 하나라도 모르면 새 최종 PR로 간다", () => {
  assert.equal(onePrWhyNot(OK), null);
  assert.ok(onePrWhyNot());
  for (const k of ["on", "autoMerge", "covers", "screensSame", "required", "runBehind", "reviewer", "docs", "baseFiltered"]) assert.ok(onePrWhyNot({ ...OK, [k]: undefined }), k);
  for (const bad of [{ lane: 2 }, { mockup: true }, { triedHead: true }, { reviewer: "merged" }, { reviewer: "screen" }, { provisional: true }, { screenGate: true }, { foreign: true }, { runBehind: 1 },
    { runBehind: null }, { covers: { ok: false, why: "main이 1커밋 앞서감" } }, { light: "화면만" }, { required: ["test", "db"] }, { checks: [] }, { earlier: ["test", "db"] }, { docs: false }, { baseFiltered: true }]) assert.ok(onePrWhyNot({ ...OK, ...bad }), JSON.stringify(bad));
  assert.equal(onePrWhyNot({ ...OK, required: [] }), null, "필수 검사가 없는 저장소는 됨");
});

test("2.252.0 [경계] 본문 상한까지는 되고 넘으면 안 된다", () => {
  assert.equal(onePrWhyNot({ ...OK, bodySize: BODY_MAX }), null);
  assert.ok(onePrWhyNot({ ...OK, bodySize: BODY_MAX + 1 }));
});

test("2.252.0 [경로] 최종 PR 본문에서 스텝 본문을 한 글자도 안 바뀌게 되찾고, 두 PR로 함께 읽히지 않는다", () => {
  for (const step of [`${prMarker(12, 3)}\n## 변경 요약\n- 가\n\n## 못 한 것\n- 없음`, "", "표식 없음", `${prMarker(1, 1)}\n<details>\n\n</details>\n`, "끝 줄바꿈\n\n"]) {
    const body = finalBodyWith(`${finalMarker(12)}\n## 완공 보고서`, step);
    assert.equal(stepBodyOf(body), step);
    assert.equal(parseFinalMarker(body), 12);
    assert.equal(parsePrMarker(body), null);
    assert.deepEqual(extractSummary(stepBodyOf(body)), extractSummary(step));
  }
  for (const plain of ["", null, undefined, "보통 본문"]) assert.equal(stepBodyOf(plain), String(plain ?? ""));
});

test("2.252.0 [없음] main 필수 검사: 규칙이 없으면 빈 목록, 못 읽었으면 null", () => {
  assert.deepEqual(requiredContexts([]), []);
  assert.equal(requiredContexts(null), null);
  assert.equal(requiredContexts({ message: "no" }), null);
  const r = (cs) => ({ type: "required_status_checks", parameters: { required_status_checks: cs.map((context) => ({ context })) } });
  assert.deepEqual(requiredContexts([{ type: "deletion" }, r(["test", "db"]), r(["test"]), { type: "required_status_checks" }]), ["test", "db"]);
});

test("2.252.0 [겹침] 최종 PR의 화면 검사가 더 볼 것이 있으면 같다고 하지 않는다", () => {
  const impact = { screensSkipPaths: ["docs/**", "scripts/orch/**", "data/**"] }, any = { ...impact, screensSameForAnyBase: true };
  const f = (o) => screensSame({ impact, single: true, ...o });
  assert.equal(f({ files: ["docs/a.md"], last: ["docs/a.md"] }), true, "화면 검사를 돌 일이 없음");
  assert.equal(f({ files: ["src/a.ts"], last: ["src/a.ts"] }), false, "main 대상이면 전체를 볼 수 있는 저장소");
  assert.equal(f({ files: ["src/a.ts"], last: ["src/a.ts"], impact: any }), true);
  assert.equal(f({ single: false, files: ["src/a.ts", "docs/a.md"], last: ["docs/a.md"], impact: any }), false, "앞 스텝 화면을 마지막 스텝 PR이 안 봄");
  assert.equal(f({ single: false, files: ["src/a.ts", "src/b.ts"], last: ["src/b.ts"], impact: any }), true);
  assert.equal(f({ single: false, files: ["data/prices.json", "docs/a.md"], last: ["docs/a.md"], screensText: 'read("data/prices.json")' }), false, "화면 검사가 읽는 파일");
  assert.equal(f({ files: ["docs/a.md"], last: ["docs/a.md"], impact: null }), false, "기준 파일이 없음");
  assert.equal(f({ files: [], last: [] }), false, "바뀐 파일을 모름");
});

test("2.252.0 [순서] 미리 쓰는 다음 계획은 최종 PR로 쓰는 스텝 갈래를 본다", () => {
  const plan = { goal: "g", steps: [{ id: 1, title: "a", task: "t", done_when: ["x"] }, { id: 2, title: "b", task: "t", done_when: ["x"] }] };
  const issue = (st) => ({ number: 7, state: "open", labels: [{ name: "orch:run" }], body: composeBody(`\`\`\`json\n${JSON.stringify(plan)}\n\`\`\``, plan, { v: 1, issue: 7, status: "finalizing", step: 2, attempt: 2, passed: { 1: 10, 2: 11 }, finalPr: 11, updatedAt: new Date().toISOString(), ...st }) });
  assert.equal(nearlyDone(issue({ onePr: "a".repeat(40) }))?.branch, stepBranch(7, 2, 2));
  assert.equal(nearlyDone(issue({ onePr: null }))?.branch, stepBranch(7, 2, 2), "새 커밋 뒤 재검수를 거쳐 표시가 지워졌어도 최종 PR이 스텝 PR이면 스텝 갈래");
  assert.equal(nearlyDone(issue({ onePr: null, finalPr: 12 }))?.branch, null);
  assert.equal(nearlyDone(issue({ onePr: "a".repeat(40), finalPr: 12 }))?.branch, null, "옛 표시가 남았어도 최종 PR이 따로 있으면 통합 갈래");
  assert.notEqual(stepBranch(7, 2, 2), runBranch(7));
});

test("2.252.0 [빈 값] 문서 검사 알림: main 대상으로 통과했다는 마지막 알림만 믿는다", () => {
  const n = (message, title = "orch-doc-sync") => ({ title, message });
  const line = docsNotice(true), msg = line.split("::")[2];
  assert.match(line, /^::notice title=orch-doc-sync::/);
  assert.equal(docsPassMain([n(msg)]), true);
  assert.equal(docsPassMain([n(msg), n(docsNotice(false).split("::")[2])]), false);
  for (const bad of [null, [], [n("{")], [n('{"main":true}')], [n(msg, "다른 알림")]]) assert.equal(docsPassMain(bad), false, JSON.stringify(bad));
});

test("2.252.0 [경로] 대상 갈래로 거르는 PR 워크플로만 찾는다", () => {
  const wf = (on) => `name: x\non:\n${on}\njobs:\n  a:\n    runs-on: ubuntu-latest\n`;
  for (const yes of ["  pull_request:\n    branches: [main]", "  pull_request:\n    types: [opened]\n    branches:\n      - main", "  pull_request: { branches: [main] }", "  pull_request_target:\n    branches-ignore: [x]", "  pull_request:\n    \"branches\": [main]", "  pull_request:\n  push:\nenv:\n  if: github.base_ref == 'main'"]) assert.equal(baseFiltered([wf("  push:"), wf(yes)]), true, yes);
  for (const cond of [">-\n      github.base_ref == 'main'", "|\n      github.event_name == 'pull_request' &&\n      github.event.pull_request.base.ref == 'main'", "\n      github.base_ref == 'main'"]) assert.equal(baseFiltered([`on:\n  pull_request:\njobs:\n  a:\n    if: ${cond}\n    runs-on: x\n`]), true, cond);
  assert.equal(baseFiltered(["on:\n  pull_request:\njobs:\n  a:\n    if: >-\n      github.event_name == 'push'\n    env:\n      BASE: origin/${{ github.base_ref }}\n"]), false, "조건 밖의 값");
  for (const no of ["  pull_request:\n  push:\n    branches: [main]", "  push:\n    branches: [main]", "  # pull_request:\n  #   branches: [main]\n  pull_request:"]) assert.equal(baseFiltered([wf(no)]), false, no);
  assert.equal(baseFiltered(["on: { pull_request: { branches: [main] } }\njobs: {}"]), true);
  assert.equal(baseFiltered([wf("  pull_request:") + "    env:\n      BASE: origin/${{ github.base_ref || 'main' }}\n"]), false, "값으로만 쓰는 것은 괜찮음");
  assert.equal(baseFiltered([]), false);
});

test("2.252.0 [경로] 대상 갈래: 허브의 실제 워크플로는 모두 괜찮고(단계 출력 base_ref는 대상 갈래가 아님), 명령 안에서 대상 갈래를 보면 모르는 것으로 본다", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url), all = fs.readdirSync(dir).map((f) => [f, fs.readFileSync(new URL(f, dir), "utf8")]);
  assert.ok(all.length > 10);
  assert.deepEqual(all.filter(([, t]) => baseFiltered([t])).map(([f]) => f), []);
  const wf = (body, on = "  pull_request:") => `on:\n${on}\njobs:\n  a:\n${body}\n`, run = (cmd) => `    steps:\n      - run: |\n          ${cmd}`;
  const O = "origin/${{ github.base_ref || 'main' }}", F = "${{ github.event_name == 'pull_request' && format('origin/{0}', github.base_ref) || github.event.before }}";
  // 우리 저장소들의 PR 검사가 쓰는 꼴만 괜찮다
  for (const [name, v] of [["BASE", O], ["PII_BASE", F]]) for (const use of [`node "$RUNNER_TEMP/orch/doc-sync.mjs" "$${name}"`, `node scripts/orch/doc-sync.mjs "$${name}"`]) assert.equal(baseFiltered([wf(`    env:\n      ${name}: ${v}\n${run(use)}`)]), false, use);
  assert.equal(baseFiltered([wf(run('echo "$PGDATABASE"'))]), false, "낱말 속 글자는 아님");
  assert.equal(baseFiltered([wf(run('[ "$GITHUB_BASE_REF" = main ]'), "  push:")]), false, "PR로 돌지 않음");
  for (const yes of ['if [ "$GITHUB_BASE_REF" = "main" ]; then npm run e2e; fi', '[ "${{ github.base_ref }}" = "main" ] && npm run e2e', 'echo "${{ github.event.pull_request.base.ref }}"', 'B=$(gh pr view "$PR" --json baseRefName -q .baseRefName)', "if (context.payload.pull_request?.base?.ref === 'main') run()",
    'if test "$BASE" = origin/main; then npm run e2e; fi', 'echo "$BASE" | grep -qx origin/main && npm run e2e', 'node scripts/orch/doc-sync.mjs "$BASE" && npm run e2e', 'node scripts/orch/doc-sync.mjs "$BASE" \\\n            && npm run e2e', 'BASE=origin/${{ github.base_ref }}; if [ "$BASE" = origin/main ]; then npm run e2e; fi']) assert.equal(baseFiltered([wf(run(yes))]), true, yes);
  for (const yes of ["    env:\n      TARGET: ${{ github.base_ref }}", `    env:\n      TARGET: ${O}`, "    outputs:\n      target: ${{ github.base_ref }}", "    if: github['base_ref'] == 'main'", "    if: github.BASE_REF == 'main'", "    if: github.event.pull_request.base.label == 'o:main'", "    if: github.event.pull_request['base'].ref == 'main'", "    uses: ./.github/workflows/check.yml"]) assert.equal(baseFiltered([wf(yes)]), true, yes);
  assert.equal(baseFiltered(["on: [push, pull_request]\njobs:\n  a:\n    if: github.base_ref == 'main'\n"]), true); assert.equal(baseFiltered(["on:\n  - pull_request\njobs:\n  a:\n    if: github.base_ref == 'main'\n"]), true);
});

test("2.252.0 [경로] 대상 갈래: on을 어떻게 쓰든 PR로 도는 워크플로를 알아보고, 따옴표 안의 # 뒤도 보고, 안을 모르는 액션은 모르는 것으로 본다", () => {
  const e2e = "jobs:\n  e2e:\n    if: github.base_ref == 'main'\n";
  for (const on of ["on: [push, pull_request]", "on:\n  [push, pull_request]", "on: [push,\n  pull_request]", "on: [\n  push,\n  pull_request,\n]", "on: pull_request", "'on':\n  pull_request:", "on:\n  push:\n  pull_request_target:", "on:\n- pull_request"]) {
    assert.equal(baseFiltered([`name: x\n${on}\n${e2e}`]), true, on); assert.equal(baseFiltered([`name: x\n${on}\njobs:\n  a:\n    runs-on: x\n`]), false, on);
  }
  assert.equal(baseFiltered([`env: &t\n  pull_request:\non: *t\n${e2e}`]), true, "별칭");
  // PR로 돌지 않는 워크플로는 무엇을 읽든 상관없다(다른 칸에 pull_request라는 글자가 있어도)
  for (const on of ["on:\n  push:", "on: { workflow_run: { workflows: [ci], branches: [main] } }", "on:\n  pull_request_review:"]) assert.equal(baseFiltered([`${on}\n${e2e}    # pull_request\n    env:\n      X: pull_request\n`]), false, on);
  const pr = (body) => baseFiltered([`on:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  a:\n    steps:\n${body}\n`]);
  for (const yes of ['      - run: echo "PR #$N"; if [ "$GITHUB_BASE_REF" = main ]; then npm run e2e; fi', '      - run: |\n          echo "## 결과 #$N" && [ "$GITHUB_BASE_REF" = main ] && npm run e2e',
    "      - uses: o/check@v1\n        with:\n          BASE: origin/${{ github.base_ref }}", "      - uses: ./.github/actions/e2e", "      - uses: \"./.github/actions/e2e\"", "      - { uses: ./.github/actions/e2e }", "      [{ uses: actions/checkout@v4 }, { uses: ./e2e }]", "      - uses:\n          ./e2e", "      - uses: >-\n          ./.github/actions/e2e", "      - uses: docker://x/y",
    "      - uses: evil/actions/checkout@v4", "      - run: jq . \"$GITHUB_EVENT_PATH\" | grep -q main && npm run e2e", "      - if: contains(toJSON(github.event), 'refs/heads/main')\n        run: x", "          fetch-depth: ${{ github.base_ref == 'main' && 0 || 1 }}"]) assert.equal(pr(yes), true, yes);
  for (const no of ["      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 0   # doc-sync가 base와 비교", "      - uses: 'actions/cache/restore@v4'", "      - uses: jonghee1998/ai-orchestrator/.github/actions/orch-engine@engine-stable"]) assert.equal(pr(no), false, no);
  // push 말고 다른 곳의 branches는 한 줄이든 아니든 모르는 것으로
  for (const on of ["  pull_request:\n    branches:\n      - main", "  pull_request: { branches: [main] }\n  push:", "  push: { branches: [main] }\n  pull_request:", "  push:\n  pull_request:\n    paths: [a]\n    branches: [main]"]) assert.equal(baseFiltered([`on:\n${on}\njobs: {}\n`]), true, on);
});

test("2.252.0 [겹침] 그대로 최종 PR이 된 스텝 PR도 도구 사용·막힌 호출·화면 경고를 셀 때 스텝 PR 하나로 똑같이 센다", async () => {
  const { countUses } = await import("./tool-usage.mjs"), { deniedTexts, deniedCount } = await import("../health.mjs"), { screenWarnedStepPr } = await import("../pm-ledger.mjs"), { SCREEN_HEADING } = await import("./tool-rules.mjs");
  const step = `${prMarker(7, 1)}\n## 변경 요약\n- 가\n\n### 도구 사용 (자동 기록)\n스킬: \`a\`, \`b\` | 보조 에이전트: \`c\` | 권한에 막힌 호출 5번: \`mv\`\n\n${SCREEN_HEADING}\n- 화면 안 열음`;
  const of = (body) => { const pr = { number: 9, created_at: "2026-12-25T00:00:00Z", body }, c = { issue_url: "https://x/issues/9", created_at: pr.created_at, body: "권한에 막힌 호출 2번: `rm`" }, t = deniedTexts([pr], [c], 0); return [countUses([pr], null), t, deniedCount(t), screenWarnedStepPr(body)]; };
  const was = of(step);
  assert.equal(was[0].prs, 1); assert.equal(was[2].total, 7); assert.equal(was[1].length, 2); assert.equal(was[3], true);
  assert.deepEqual(of(finalBodyWith(`${finalMarker(7)}\n## 완공 보고서\n### 도구 사용 (자동 기록)\n스킬: \`딴것\``, step)), was);
  assert.equal(of(`${finalMarker(7)}\n## 완공 보고서`)[0].prs, 0, "보통 최종 PR은 세지 않음");
});

test("2.252.0 [실패] doc-sync: 스텝 PR에서 경고만 한 것이 main 대상으로는 실패면 알림이 false, 문서를 고치면 true", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-notice-")), git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  const commit = (m) => { git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", m); };
  const sync = () => spawnSync(process.execPath, [fileURLToPath(new URL("./doc-sync.mjs", import.meta.url)), "origin/run"], { cwd: dir, encoding: "utf8", env: { ...process.env, GITHUB_BASE_REF: "orch/run-1" } });
  git("init", "-q", "-b", "main");
  put("docs/impact-map.json", JSON.stringify({ rules: [{ name: "코드", when: ["src/**"], must: ["docs/a.md"], why: "맞춤" }] }));
  put("src/a.js", "1"); put("docs/a.md", "가"); commit("처음");
  git("update-ref", "refs/remotes/origin/main", "HEAD"); git("update-ref", "refs/remotes/origin/run", "HEAD");
  put("src/a.js", "2"); commit("코드만");
  let r = sync();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(docsNotice(false)), r.stdout);
  git("update-ref", "refs/remotes/origin/run", "HEAD");
  put("src/b.js", "3"); put("docs/a.md", "나"); commit("뒤 스텝이 문서를 고침");
  r = sync();
  assert.ok(r.stdout.includes(docsNotice(true)), r.stdout);
  git("update-ref", "-d", "refs/remotes/origin/main");
  assert.ok(sync().stdout.includes(docsNotice(false)), "main을 모르면 통과라고 하지 않음");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("2.252.0 [경계] 지금 붙은 취소가 소유자의 이번 취소인가: 떼어진 뒤 남이 붙인 것·시작 전 것은 아니고, 딱 시작한 시각과 기록을 아직 못 읽은 것은 취소로 본다", () => {
  const e = (event, login, at) => ({ event, label: { name: "orch:cancel" }, actor: { login }, created_at: at }), T = ["2026-12-25T00:00:00Z", "2026-12-25T00:10:00Z", "2026-12-25T00:20:00Z"];
  assert.equal(cancelLive([e("labeled", "o", T[2])], "o", T[1]), true);
  assert.equal(cancelLive([e("labeled", "o", T[1])], "o", T[1]), true, "딱 그 시각");
  assert.equal(cancelLive([e("labeled", "o", T[0])], "o", T[1]), false, "지난 취소");
  assert.equal(cancelLive([e("labeled", "x", T[2])], "o", T[1]), false, "남이 붙임");
  assert.equal(cancelLive([e("labeled", "o", T[1]), e("unlabeled", "o", T[2]), e("labeled", "x", T[2])], "o", T[0]), false, "떼어진 뒤 남이 다시");
  assert.equal(cancelLive([e("labeled", "o", T[2]), e("labeled", "x", T[2])], "o", T[1]), true, "남의 라벨이 소유자의 것을 가리지 않음");
  assert.equal(cancelLive([{ event: "labeled", label: { name: "orch:go" } }], "o", T[1]), true, "기록 없음"); assert.equal(cancelLive([], "o", null), true);
});
