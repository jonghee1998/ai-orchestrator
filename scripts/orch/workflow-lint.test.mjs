import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInterpolations, hiddenArtifactUploads } from "./workflow-lint.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("workflow-lint: run 셸 안의 입력·출력·이벤트 값은 잡고, env·outputs·안전한 실행 정보는 넘김", () => {
  const wf = [
    "jobs:",
    "  a:",
    "    outputs:",
    "      run: ${{ steps.x.outputs.y }}",
    "    steps:",
    "      - name: n",
    "        run: echo ${{ github.event.issue.title }}",
    "      - run: |",
    "          echo ok",
    "          git push origin HEAD:${{ steps.pr.outputs.ref }}",
    "        env:",
    "          A: ${{ inputs.a }}",
    "      - run: echo ${{ github.run_id }} ${{ runner.temp }} ${{ github.token }}",
    "      - run: >-",
    "          echo ${{ github.head_ref }}",
    "      - uses: x/y@v1",
    "        with:",
    "          run: ${{ inputs.b }}",
  ].join("\n");
  assert.deepEqual(runInterpolations(wf), [
    { line: 7, expr: "github.event.issue.title" },
    { line: 10, expr: "steps.pr.outputs.ref" },
    { line: 15, expr: "github.head_ref" },
  ]);
});

test("workflow-lint: 허브 워크플로에는 run 셸 안에 바로 쓴 값이 없다(엔진 2.30.0 재발 방지)", () => {
  const dir = path.join(ROOT, ".github/workflows");
  const bad = [];
  for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    for (const h of runInterpolations(fs.readFileSync(path.join(dir, f), "utf8"))) bad.push(`${f}:${h.line} ${h.expr}`);
  }
  assert.deepEqual(bad, [], "값은 env:로 넘기고 셸에서 \"$이름\"으로 읽기");
});

test("엔진 내려받기는 실패하면 세 번까지 다시 시도한다(엔진 2.74.0 재발 방지)", () => {
  // 계기: 2026-12-11 허브·개인 대시보드 순찰이 허브 엔진 내려받기에서 잠깐 생긴 403 한 번에 그대로 실패했다. 쉬는 시간은 고정값(변수만큼 잠자기는 2.21.0 규칙이 막음).
  const dir = path.join(ROOT, ".github/workflows");
  const bad = [];
  let seen = 0;
  for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    fs.readFileSync(path.join(dir, f), "utf8").split("\n").forEach((l, i) => {
      if (!/git -C "\$d" fetch .*ai-orchestrator\.git/.test(l)) return;
      seen++;
      if (!/^\s*for i in 1 2 3; do git -C "\$d" fetch .*&& break; \[ "\$i" = 3 \] && exit 1;.*sleep .*; done/.test(l)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.ok(seen >= 10, `엔진 내려받기 줄을 찾아야 함 (찾은 수 ${seen})`);
  assert.deepEqual(bad, [], "엔진 내려받기는 for i in 1 2 3 … && break … sleep 으로 감싸기");
});

test("다시 시도 고리는 실제로 세 번째에 성공하면 이어가고, 세 번 다 실패하면 멈춘다", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const line = fs.readFileSync(path.join(ROOT, ".github/workflows/engine-orchestrator.yml"), "utf8").split("\n").find((l) => /for i in 1 2 3; do git -C "\$d" fetch/.test(l)).trim();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "retry-"));
  const run = (failTimes) => {
    // 가짜 git: 앞의 failTimes번은 실패, 그 다음 성공. sleep은 바로 끝나게.
    const script = `set -euo pipefail\nc=0\ngit(){ c=$((c+1)); [ "$c" -gt ${failTimes} ]; }\nsleep(){ :; }\nd=x; ENGINE_REF=main\n${line}\necho "ok $c"`;
    try { return execFileSync("bash", ["-c", script], { cwd: tmp, stdio: "pipe" }).toString().trim().split("\n").pop(); } catch (e) { return `exit ${e.status}`; }
  };
  assert.equal(run(0), "ok 1");
  assert.equal(run(2), "ok 3");
  assert.equal(run(3), "exit 1");
});

test("workflow-lint: 숨김 경로(.screens/ 등)를 올리면 include-hidden-files: true가 있어야 한다", () => {
  const wf = [
    "jobs:",
    "  a:",
    "    steps:",
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          name: screens",
    "          path: .screens/",
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          path: .screens/",
    "          include-hidden-files: true",
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          path: ${{ runner.temp }}/orch-tokens.json",
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          path: |",
    "            ${{ runner.temp }}/a.json",
    "            out/.cache/b.json",
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          path: ./out/",
    "      - name: keep",
    "        if: always()",
    "        uses: actions/upload-artifact@v4",
    "        with:",
    "          path: .shots/",
    "      - run: echo .hidden/",
  ].join("\n");
  assert.deepEqual(hiddenArtifactUploads(wf), [
    { line: 4, path: ".screens/" },
    { line: 15, path: "out/.cache/b.json" },
    { line: 25, path: ".shots/" },
  ]);
});

test("허브 워크플로는 숨김 폴더를 빠뜨리고 올리지 않는다(엔진 2.104.1 재발 방지)", () => {
  // 계기: 2026-12-18 CI 화면 테스트가 스크린샷 26장을 찍었는데 .screens/가 숨김 폴더라 아티팩트가 비었다.
  const dir = path.join(ROOT, ".github/workflows");
  const bad = [];
  for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    for (const h of hiddenArtifactUploads(fs.readFileSync(path.join(dir, f), "utf8"))) bad.push(`${f}:${h.line} ${h.path}`);
  }
  assert.deepEqual(bad, [], "숨김 경로를 올리는 upload-artifact에는 include-hidden-files: true");
});

test("2.106.0 Codex 직접 검수 잡은 파이썬을 설치하지 않고, 구현·수정 잡과 Claude 검수는 그대로 설치한다", () => {
  // 계기(speed-1218): 퀀트·시험장 Codex CLI 검수마다 파이썬 설치 40~53초. 검수 자체는 평균 33초, Codex는 파이썬 테스트를 돌리지 않음.
  const steps = (f) => fs.readFileSync(path.join(ROOT, ".github/workflows", f), "utf8").split(/\n(?=      - )/);
  const python = (f) => steps(f).filter((s) => /uses: actions\/setup-python|pip install -r requirements\.txt/.test(s));
  const review = python("engine-claude-review.yml");
  assert.equal(review.length, 2, "검수 잡의 파이썬 단계(설치 준비·패키지 설치) 둘을 찾아야 함");
  for (const s of review) assert.match(s, /if: .*inputs\.reviewer != 'codex'/, `Codex 검수는 건너뛰어야 함:\n${s}`);
  const work = python("engine-claude-work.yml");
  assert.ok(work.length >= 2, "구현·수정 잡은 파이썬 단계가 있어야 함");
  for (const s of work) assert.doesNotMatch(s, /reviewer/, "구현·수정 잡은 검수자와 상관없이 설치");
});

test("2.108.0 엔진 받기는 부분 받기(--filter=blob:none)를 쓰지 않는다 — 파일을 하나씩 다시 받아 잡마다 약 20초", () => {
  // 계기(12-19 시험장 #606 구현 잡): 'Engine scripts' 단계가 잡마다 20초(구현 잡 + PR 올리기 잡 = 40초).
  // blob:none 으로 받으면 scripts/orch 를 꺼낼 때 파일 내용을 따로따로 다시 받는다(로컬 재현 32초). 한 커밋 전체를 받으면 1초 안.
  const dir = path.join(ROOT, ".github/workflows");
  const bad = [];
  let fetches = 0;
  for (const f of fs.readdirSync(dir).filter((x) => /^engine-.*\.ya?ml$/.test(x))) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    for (const line of src.split("\n")) {
      if (!/git -C "\$d" fetch .*ai-orchestrator\.git/.test(line)) continue;
      fetches++;
      if (/--filter=/.test(line)) bad.push(`${f}: ${line.trim().slice(0, 80)}`);
      if (!/--depth 1/.test(line)) bad.push(`${f}: depth 1 아님`);
    }
  }
  assert.ok(fetches >= 11, `엔진 받기 줄을 찾아야 함(${fetches})`);
  assert.deepEqual(bad, []);
});
