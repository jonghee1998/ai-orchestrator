import "./test-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { docsNotice } from "./ci-reuse.mjs";
import { onePrOn, onePrWhyNot, finalBodyWith, stepBodyOf, requiredContexts, screensSame, docsPassMain, baseFiltered, BODY_MAX } from "./one-pr.mjs";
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
  assert.equal(nearlyDone(issue({ onePr: null }))?.branch, null);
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
  for (const no of ["  pull_request:\n  push:\n    branches: [main]", "  push:\n    branches: [main]", "  # pull_request:\n  #   branches: [main]\n  pull_request:"]) assert.equal(baseFiltered([wf(no)]), false, no);
  assert.equal(baseFiltered(["on: { pull_request: { branches: [main] } }\njobs: {}"]), true);
  assert.equal(baseFiltered([wf("  pull_request:") + "    env:\n      BASE: origin/${{ github.base_ref || 'main' }}\n"]), false, "값으로만 쓰는 것은 괜찮음");
  assert.equal(baseFiltered([]), false);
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
