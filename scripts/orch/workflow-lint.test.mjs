import "./test-env.mjs";   // 2.186.0: 이 파일도 ORCH_ 값을 글로 다룸
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInterpolations, hiddenArtifactUploads, blockIfHashes } from "./workflow-lint.mjs";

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

test("엔진 내려받기는 실패하면 다섯 번까지 다시 시도한다(엔진 2.74.0·2.139.0 재발 방지)", () => {
  // 계기: 2026-12-11 허브·개인 대시보드 순찰이 허브 엔진 내려받기에서 잠깐 생긴 403 한 번에 그대로 실패했다. 쉬는 시간은 고정값(변수만큼 잠자기는 2.21.0 규칙이 막음).
  // 2.139.0: 12-19 시험장 #837 라벨 이벤트 실행은 10초 간격 세 번(20초) 모두 403 — 15초 간격 다섯 번(약 1분)으로 늘림.
  const dir = path.join(ROOT, ".github/workflows");
  const bad = [];
  let seen = 0;
  for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    fs.readFileSync(path.join(dir, f), "utf8").split("\n").forEach((l, i) => {
      if (!/git (?:-c \S+ )*-C "\$d" fetch .*ai-orchestrator\.git/.test(l)) return;
      seen++;
      if (!/^\s*for i in 1 2 3 4 5; do git (?:-c \S+ )*-C "\$d" fetch .*&& break; \[ "\$i" = 5 \] && exit 1;.*sleep 15; done/.test(l)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.ok(seen >= 10, `엔진 내려받기 줄을 찾아야 함 (찾은 수 ${seen})`);
  assert.deepEqual(bad, [], "엔진 내려받기는 for i in 1 2 3 4 5 … && break … sleep 15 로 감싸기");
});

test("다시 시도 고리는 실제로 다섯 번째에 성공하면 이어가고, 다섯 번 다 실패하면 멈춘다", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const line = fs.readFileSync(path.join(ROOT, ".github/workflows/engine-orchestrator.yml"), "utf8").split("\n").find((l) => /for i in 1 2 3 4 5; do git (?:-c \S+ )*-C "\$d" fetch/.test(l)).trim();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "retry-"));
  const run = (failTimes) => {
    // 가짜 git: 앞의 failTimes번은 실패, 그 다음 성공. sleep은 바로 끝나게.
    const script = `set -euo pipefail\nc=0\ngit(){ c=$((c+1)); [ "$c" -gt ${failTimes} ]; }\nsleep(){ :; }\nd=x; ENGINE_REF=main\n${line}\necho "ok $c"`;
    try { return execFileSync("bash", ["-c", script], { cwd: tmp, stdio: "pipe" }).toString().trim().split("\n").pop(); } catch (e) { return `exit ${e.status}`; }
  };
  assert.equal(run(0), "ok 1");
  assert.equal(run(2), "ok 3");
  assert.equal(run(4), "ok 5");
  assert.equal(run(5), "exit 1");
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
  const python = (f) => steps(f).filter((s) => /uses: actions\/setup-python|pip install (-q )?-r requirements\.txt|path: ~\/\.orch-venv/.test(s));
  const review = python("engine-claude-review.yml");
  assert.equal(review.length, 4, "검수 잡의 파이썬 단계(설치 준비·보관본 꺼내기·패키지 설치·보관) 넷을 찾아야 함(2.109.0)");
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
      if (!/git (?:-c \S+ )*-C "\$d" fetch .*ai-orchestrator\.git/.test(line)) continue;
      fetches++;
      if (/--filter=/.test(line)) bad.push(`${f}: ${line.trim().slice(0, 80)}`);
      if (!/--depth 1/.test(line)) bad.push(`${f}: depth 1 아님`);
    }
  }
  assert.ok(fetches >= 11, `엔진 받기 줄을 찾아야 함(${fetches})`);
  assert.deepEqual(bad, []);
});

test("2.109.0 파이썬 패키지는 보관본(가상 환경)을 다시 쓰고, 보관은 AI가 돌기 전에만 한다 — 전에는 작업마다 pip 설치 43~52초", () => {
  const cases = [
    ["engine-claude-work.yml", /^      - name: Claude$/],
    ["engine-claude-review.yml", /^      - name: Claude review$/],
  ];
  for (const [f, aiStep] of cases) {
    const lines = fs.readFileSync(path.join(ROOT, ".github/workflows", f), "utf8").split("\n");
    const at = (re) => lines.findIndex((l) => re.test(l));
    const venvAt = (re) => lines.findIndex((l, i) => re.test(l) && lines.slice(i, i + 3).some((x) => /path: ~\/\.orch-venv/.test(x)));
    const restore = venvAt(/uses: actions\/cache\/restore@v4/);
    const install = at(/orch-venv\/bin\/python -m pip install -q -r requirements\.txt/);
    const save = venvAt(/uses: actions\/cache\/save@v4/);
    const ai = at(aiStep);
    assert.ok(restore > 0 && install > restore, `${f}: 보관본 꺼내기가 설치보다 먼저`);
    assert.ok(save > install, `${f}: 보관은 설치 뒤`);
    assert.ok(ai > save, `${f}: 보관은 AI 단계(${aiStep}) 전 — AI가 만든 파일이 보관본에 섞이면 안 됨`);
    const saveBlock = lines.slice(save - 3, save + 4).join("\n");
    assert.match(saveBlock, /cache-hit != 'true'/, `${f}: 보관본을 찾았으면 다시 저장하지 않음`);
    const keys = lines.filter((l) => /key: orch-venv-/.test(l));
    assert.equal(keys.length, 2, `${f}: 꺼내기·보관 키 두 줄`);
    assert.equal(keys[0], keys[1], `${f}: 꺼내기·보관 키가 같아야 함`);
    assert.match(keys[0], /python-version/, `${f}: 파이썬 버전이 키에 있어야 함(버전 바뀌면 가상 환경 깨짐)`);
    assert.match(keys[0], /hashFiles\('requirements\.txt'\)/, `${f}: requirements.txt가 바뀌면 새로`);
    assert.ok(!lines.some((l) => /run: python -m pip install -r requirements\.txt/.test(l)), `${f}: 맨 설치 줄이 남으면 안 됨`);
    assert.ok(lines.some((l) => /VIRTUAL_ENV=\$HOME\/\.orch-venv/.test(l)), `${f}: 뒤 단계가 가상 환경 파이썬을 쓰게`);
  }
});

test("2.124.0 엔진 내려받기는 느린 연결에서 멈추지 않는다: git -c http.lowSpeedLimit·lowSpeedTime + 'Engine scripts' 단계 timeout-minutes", () => {
  // 계기(12-19 시험장 #706 스텝 2 구현 잡): GitHub 연결이 나쁜 동안 'Engine scripts' 단계의 git fetch가 7분 넘게 멈춰 있었다.
  // 다시 시도 고리는 실패해야 도는데 멈추면 잡 시간(60분)까지 서 있다. 느리면 끊고(20초에 1KB 미만), 단계도 4분이면 끝낸다(→ 2.117.0이 다시 맡김).
  const dir = path.join(ROOT, ".github/workflows");
  const bad = [];
  let seen = 0;
  for (const f of fs.readdirSync(dir).filter((x) => /^engine-.*\.ya?ml$/.test(x))) {
    const lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n");
    lines.forEach((l, i) => {
      if (/^\s*- name: Engine scripts/.test(l)) {
        seen++;
        if (!/^\s*timeout-minutes: \d+/.test(lines[i + 1] ?? "")) bad.push(`${f}:${i + 1} timeout-minutes 없음`);
      }
      if (/fetch .*ai-orchestrator\.git/.test(l) && !/git -c http\.lowSpeedLimit=\d+ -c http\.lowSpeedTime=\d+ -C/.test(l)) bad.push(`${f}:${i + 1} lowSpeed 없음`);
    });
  }
  assert.ok(seen >= 10, `Engine scripts 단계를 찾아야 함 (${seen})`);
  assert.deepEqual(bad, []);
});

test("2.137.0 #748 검수: if 식에 접두사 없는 대문자 이름(ORCH_GATE_CODEX 등)이 없다 — env.·vars.·secrets. 없이 쓰면 워크플로 검증 오류로 잡 전체가 안 돈다", () => {
  const bad = [];
  for (const f of fs.readdirSync(path.join(ROOT, ".github/workflows")).filter((x) => x.endsWith(".yml"))) {
    fs.readFileSync(path.join(ROOT, ".github/workflows", f), "utf8").split("\n").forEach((line, i) => {
      const m = /^\s*if:\s*(.*)$/.exec(line);
      if (!m) return;
      const expr = m[1].replace(/'[^']*'/g, "''").replace(/\$\{\{|\}\}/g, "");
      for (const t of expr.matchAll(/(^|[^\w.])([A-Z][A-Z0-9_]{2,})\b/g)) bad.push(`${f}:${i + 1} ${t[2]}`);
    });
  }
  assert.deepEqual(bad, []);
});

test("2.141.0 검수 지적: main.mjs가 issues 라벨 이벤트로 처리하는 엔진 라벨은 모두 engine-orchestrator 잡 조건을 통과", async () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/engine-orchestrator.yml"), "utf8");
  const { SCREEN_OK } = await import("./screen-gate.mjs");
  for (const label of ["orch:go", "orch:cancel", SCREEN_OK]) {
    assert.ok(wf.includes(`github.event.label.name == '${label}'`), `${label} 라벨 이벤트가 잡 조건에서 걸러짐 — main.mjs 분기가 실제로 안 돎`);
  }
});

/** 잡 조건(if)을 그 이벤트로 계산한다. 이 조건이 쓰는 함수만 안다(contains 라벨·startsWith·==). */
function jobRuns(yml, event) {
  const cond = /\n    if: >-\n((?: {6,}.*\n)+)/.exec(yml)[1];
  const get = (p) => p.split(".").reduce((o, k) => o?.[k.replace(/\[0\]$/, "")], { event_name: event.name, event, repository: "o/r" });
  const js = cond.replace(/contains\(github\.event\.issue\.labels\.\*\.name, ('[^']*')\)/g, "labels.includes($1)").replace(/startsWith\(([^,]+), ('[^']*')\)/g, "String($1 ?? '').startsWith($2)").replace(/github\.([\w.]+)/g, (_, p) => `get("${p}")`);
  return !!new Function("get", "labels", `return ${js.replace(/\n/g, " ")}`)(get, (event.issue?.labels ?? []).map((l) => l.name));
}
test("2.253.0 [경로·없음] 감사 중이거나 차례를 기다리는 계획의 닫힘도 엔진 잡 조건을 통과한다(도는 초안을 멈추게), 계획이 아닌 Issue의 닫힘은 아니다", () => {
  const yml = fs.readFileSync(path.join(ROOT, ".github/workflows/engine-orchestrator.yml"), "utf8"), closed = (title, ...labels) => jobRuns(yml, { name: "issues", action: "closed", issue: { title, labels: labels.map((name) => ({ name })) } });
  assert.equal(closed("[plan] 일", "orch:plan"), true); assert.equal(closed("[plan] 일"), true); assert.equal(closed("[plan] 일", "orch:wait"), true); assert.equal(closed("이름 바꿈", "orch:run"), true);
  assert.equal(closed("버그 제보"), false); assert.equal(jobRuns(yml, { name: "issues", action: "labeled", label: { name: "x" }, issue: { title: "[plan] 일", labels: [] } }), false);
});

test("2.141.0 검수 지적: if 블록 문자열(>- 또는 세로줄) 안에 # 주석이 없다 — 있으면 워크플로 전체가 무효", () => {
  const bad = "jobs:\n  a:\n    if: >-\n      (x == 'a') ||   # 설명\n      y\n    runs-on: u\n";
  assert.deepEqual(blockIfHashes(bad).map((h) => h.line), [4]);
  const ok = "jobs:\n  a:\n    # 설명은 블록 밖에\n    if: >-\n      (x == 'a') ||\n      y\n    runs-on: u  # 블록 밖 주석은 괜찮음\n      - if: steps.a.outputs.b != 'x'   # 한 줄 if 뒤 주석도 YAML 주석\n";
  assert.deepEqual(blockIfHashes(ok), []);
  const dir = path.join(ROOT, ".github/workflows");
  const found = [];
  for (const f of fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) for (const h of blockIfHashes(fs.readFileSync(path.join(dir, f), "utf8"))) found.push(`${f}:${h.line} ${h.text}`);
  assert.deepEqual(found, []);
});

test("2.214.0 engine-claude-work: main.mjs publish 단계에도 ORCH_HAS_CODEX_KEY(있다/없다만)를 넘김 — 멈출 때 PM 진단 자리 판단(#919 검수)", () => {
  const y = fs.readFileSync(new URL("../../.github/workflows/engine-claude-work.yml", import.meta.url), "utf8");
  const i = y.indexOf('node "$RUNNER_TEMP/orch/main.mjs" publish');
  assert.ok(i > 0);
  const end = y.indexOf("\n      - ", i + 1);
  const block = y.slice(i, end > 0 ? end : undefined);
  assert.match(block, /ORCH_HAS_CODEX_KEY: \$\{\{ secrets\.CODEX_AUTH_KEY != '' && 'yes' \|\| 'no' \}\}/);
});
