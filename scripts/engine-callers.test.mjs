import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { projectCaller, dropSchedule, calleesOf, usesPrTarget } from "./engine-callers.mjs";

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** git에 기록된 파일인가(git이 없으면 파일이 있는지로). */
function tracked(rel) {
  try {
    return execFileSync("git", ["ls-files", "--", rel], { cwd: HUB, encoding: "utf8" }).trim() !== "";
  } catch {
    return fs.existsSync(path.join(HUB, rel));
  }
}
const reg = JSON.parse(fs.readFileSync(path.join(HUB, "docs/projects.json"), "utf8"));
const wf = (f) => fs.readFileSync(path.join(HUB, ".github/workflows", f), "utf8");

test("엔진 호출 파일: 모든 엔진 워크플로가 허브의 engine-<이름>.yml 하나를 부르고, 본문이 있음", () => {
  for (const f of reg.engine.workflows) {
    const y = wf(f);
    assert.deepEqual(calleesOf(y), [`engine-${f}`], f);
    assert.ok(fs.existsSync(path.join(HUB, ".github/workflows", `engine-${f}`)), `engine-${f}`);
    assert.match(y, /^      engine_ref: main$/m, `${f}: 허브는 같은 커밋의 엔진(main)`);
    assert.match(y, /^permissions: \{\}$/m, `${f}: 호출 파일 자체는 권한 없음`);
  }
});

test("엔진 본문: scripts/orch는 허브에서 받은 $RUNNER_TEMP/orch로만 부르고, 정기 실행·작업 공간 scripts/orch를 쓰지 않음", () => {
  for (const f of fs.readdirSync(path.join(HUB, ".github/workflows")).filter((f) => f.startsWith("engine-"))) {
    const y = wf(f);
    assert.match(y, /^  workflow_call:$/m, f);
    assert.doesNotMatch(y, /^\s+schedule:/m, `${f}: 트리거는 호출 파일에`);
    assert.doesNotMatch(y, /(^|[\s"'])(\.\/)?scripts\/orch\/[\w-]+\.mjs/m, `${f}: 작업 공간의 scripts/orch를 부름`);
    if (/\$RUNNER_TEMP\/orch\//.test(y)) assert.match(y, /Engine scripts \(hub, pinned ref\)/, `${f}: 엔진을 받는 단계 없음`);
  }
});

test("projectCaller: 허브 호출 파일 → 프로젝트(engine-stable)·시험장(engine-canary, 정기 실행 없음)", () => {
  const y = wf("orchestrator.yml");
  const p = projectCaller(y, { hub: reg.hub, ref: reg.engine.stableRef });
  assert.match(p, new RegExp(`uses: ${reg.hub}/\\.github/workflows/engine-orchestrator\\.yml@engine-stable$`, "m"));
  assert.match(p, /^      engine_ref: engine-stable$/m);
  assert.match(p, /^  schedule:$/m);
  assert.equal(p.split("\n").length, y.split("\n").length, "나머지 글자는 그대로");
  const c = projectCaller(y, { hub: reg.hub, ref: reg.engine.canaryRef, noSchedule: true });
  assert.match(c, /@engine-canary$/m);
  assert.doesNotMatch(c, /schedule:|cron:/);
  assert.match(c, /^  workflow_dispatch:$/m);
  assert.throws(() => projectCaller(y, { hub: "x; rm", ref: "main" }));
});

test("2.239.0 pm-merge: 허브만 CI 시작(requested)에도 깨고, 그때는 계획 갈래가 아닌 PR만 본다. 프로젝트·시험장 호출 파일은 전과 같다", () => {
  const y = wf("pm-merge.yml");
  assert.match(y, /^    types: \[requested, completed\]/m);
  for (const [ref, noSchedule] of [[reg.engine.stableRef, false], [reg.engine.canaryRef, true]]) {
    const p = projectCaller(y, { hub: reg.hub, ref, noSchedule });
    assert.match(p, /^  workflow_run:\n    workflows: \[ci\]\n    types: \[completed\]\n  issue_comment:\n    types: \[created, edited\]/m);
    assert.doesNotMatch(p, /requested/);
  }
  const job = /^  merge:[\s\S]*?^    concurrency:/m.exec(wf("engine-pm-merge.yml"))[0];
  assert.match(job, /github\.event\.action != 'requested' \|\|\s+\(github\.event\.workflow_run\.event == 'pull_request' && !startsWith\(github\.event\.workflow_run\.head_branch, 'orch\/'\)\)/);
});

test("dropSchedule: schedule 블록만 빼고 다음 트리거는 남김", () => {
  const y = "on:\n  push:\n    branches: [main]\n  schedule:\n    - cron: \"1 * * * *\"   # a\n    - cron: \"2 * * * *\"\n  workflow_dispatch:\n    inputs: {}\n\npermissions: {}\n";
  assert.equal(dropSchedule(y), "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n    inputs: {}\n\npermissions: {}\n");
});

test("브랜치 정리: 엔진이 기대는 브랜치(main·engine-stable·engine-canary, 호출 파일의 @engine-*)는 지우지 않음", () => {
  const y = wf("engine-cleanup-branches.yml");
  const keepLine = y.split("\n").find((l) => /> "\$keep"$/.test(l.trim()) && !/>>/.test(l));
  assert.ok(keepLine, "keep 목록을 처음 쓰는 줄 없음");
  const names = new Set(["main", reg.engine.stableRef, reg.engine.canaryRef]);
  // 허브 어디서든 @engine-<이름>으로 부르는 브랜치도 모두 포함(새 승격 브랜치를 추가하고 keep을 빠뜨리는 것을 막음)
  for (const f of fs.readdirSync(path.join(HUB, ".github/workflows"))) for (const m of wf(f).matchAll(/@(engine-[a-z]+)\b/g)) names.add(m[1]);
  for (const n of names) assert.match(keepLine, new RegExp(`(^|\\s)${n}(\\s|$)`), `keep 목록에 ${n} 없음`);
});

test("Codex 로그인 잠금(2.17.0): 암호화 로그인 캐시를 여는 워크플로는 모두 그 앞에서 잠그고, 끝에 항상 풀며, orch-usage 공유 그룹은 아무도 안 씀", () => {
  const files = fs.readdirSync(path.join(HUB, ".github/workflows")).filter((f) => f.endsWith(".yml"));
  const users = [];
  for (const f of files) {
    const y = wf(f);
    assert.doesNotMatch(y, /group: orch-usage/, `${f}: orch-usage 공유 그룹은 2.17.0에서 없앰(잠금으로 대체)`);
    if (!/key: codex-auth-latest/.test(y)) continue;
    // codex-login 은 로그인을 새로 만드는 쪽(자기 그룹 codex-login 으로 한 번에 하나) — 잠그지 않음(IMPROVE_2026-12.md 차이점)
    if (f === "codex-login.yml") { assert.match(y, /^  group: codex-login\b/m, f); continue; }
    // 꺼내서 풀리는지만 보는 지킴이(codex-keepalive)는 Codex를 돌리지도, 새 로그인을 저장하지도 않으므로 잠그지 않음 — 그 성질을 지킴
    if (f === "engine-codex-keepalive.yml") {
      assert.doesNotMatch(y, /codex exec|actions\/cache\/save|key: codex-auth-\$\{\{/, `${f}: 읽기만`);
      continue;
    }
    users.push(f);
    const lines = y.split("\n");
    const at = (re) => lines.findIndex((l) => re.test(l));
    const acquire = at(/codex-lock\.mjs"? acquire/);
    const restore = at(/key: codex-auth-latest/);
    const save = lines.reduce((k, l, i) => (/key: codex-auth-\$\{\{ github\.run_id \}\}/.test(l) ? i : k), -1);
    const release = lines.reduce((k, l, i) => (/codex-lock\.mjs"? release/.test(l) ? i : k), -1);
    assert.ok(acquire >= 0 && acquire < restore, `${f}: 로그인 캐시를 열기 전에 잠금`);
    assert.ok(release > save, `${f}: 새 로그인을 저장한 뒤에 잠금 해제`);
    const releaseIf = lines.slice(0, release).reverse().find((l) => /^\s+if:/.test(l));
    assert.match(releaseIf ?? "", /always\(\)/, `${f}: 실패해도 잠금은 풀림(if: always())`);
    for (const k of [acquire, release]) {
      const block = lines.slice(k, k + 6).join("\n");
      assert.match(block, /BOT_PAT: \$\{\{ secrets\.BOT_PAT \}\}/, `${f}: 잠금은 BOT_PAT 로 ref 를 씀`);
    }
  }
  // 예전 orch-usage 줄에 서던 Codex 작업이 빠짐없이 잠금으로 옮겨졌는지
  for (const f of ["engine-claude-review.yml", "engine-claude-work.yml", "engine-plan-next.yml", "engine-plan-review.yml", "engine-plan-revise.yml", "engine-pm-unblock.yml", "idea-review.yml", "retro.yml", "usage.yml"]) assert.ok(users.includes(f), `${f}: Codex 로그인 잠금 대상`);
});

test("CLI 설치(2.18.0, S4): 엔진 워크플로는 고정 버전(scripts/orch/cli-versions.json)만 캐시로 설치하고, 버전 없는 npm i -g 는 없음", () => {
  const V = JSON.parse(fs.readFileSync(path.join(HUB, "scripts/orch/cli-versions.json"), "utf8"));
  const PKG = { codex: "@openai/codex", claude: "@anthropic-ai/claude-code" };
  for (const f of fs.readdirSync(path.join(HUB, ".github/workflows")).filter((x) => x.endsWith(".yml"))) {
    const y = wf(f);
    for (const m of y.matchAll(/npm (?:i|install) -g [^\n]*/g)) {
      assert.match(m[0], /--prefix ~\/\.orch-cli\/(codex|claude) "@[^"]+@\$CLI_VERSION"/, `${f}: 버전 없는 전역 설치 — ${m[0]}`);
    }
    for (const m of y.matchAll(/key: orch-cli-(codex|claude)-([^-\s]+)-/g)) assert.equal(m[2], V[m[1]], `${f}: ${m[1]} 캐시 키 버전 ≠ cli-versions.json`);
    for (const m of y.matchAll(/name: (codex|claude) CLI ([\d.]+) \(install if not cached\)[\s\S]*?CLI_VERSION: '([\d.]+)'/g)) {
      assert.equal(m[3], V[m[1]], `${f}: ${m[1]} 설치 버전 ≠ cli-versions.json`);
      assert.equal(m[2], V[m[1]], `${f}: 단계 이름 버전`);
    }
    // codex 명령을 쓰는 워크플로는 그 전에 고정 버전 CLI 단계가 있어야 함(설치 단계를 빼먹고 runner에 있을지 모르는 codex에 기대지 않게)
    const firstUse = y.search(/^\s+(?:env -u \S+ )?codex (?:exec|login)\b|codex-limits\.mjs/m);
    if (firstUse >= 0) {
      const inst = y.indexOf("name: codex CLI ");
      assert.ok(inst >= 0 && inst < firstUse, `${f}: codex 를 쓰기 전에 고정 버전 설치 단계`);
    }
    for (const t of Object.keys(PKG)) if (y.includes(`name: ${t} CLI `)) assert.ok(y.includes(PKG[t]), f);
  }
});

test("화면 테스트 건너뛰기(2.18.0, S2): screens 잡은 잡 단위로 건너뛰지 않고(필수 검사가 성공으로 남게) 판단 단계 뒤 단계만 건너뜀", () => {
  const y = fs.readFileSync(path.join(HUB, ".github/workflows/ci.yml"), "utf8");
  const job = y.slice(y.indexOf("\n  screens:\n"));
  assert.doesNotMatch(job.split("\n    steps:")[0], /\n    if:/, "잡 단위 if 금지 — 건너뛴 잡은 skipped 로 남아 엔진이 판정을 못 함");
  assert.match(job, /screens-needed\.mjs/);
  const steps = job.split(/\n      - /).slice(1);
  const needAt = steps.findIndex((s) => /id: need/.test(s));
  assert.ok(needAt >= 0);
  for (const s of steps.slice(needAt + 1)) assert.match(s, /steps\.need\.outputs\.run != 'false'/, `판단 뒤 단계는 모두 run != 'false' 조건(빈 값이면 실행): ${s.split("\n")[0]}`);
});

test("테스트 환경 격리(2.18.0): npm test 는 test-env.mjs 를 먼저 불러 바깥 ORCH_* 변수(엔진 러너의 ORCH_ENGINE_SHA 등)를 지움", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(HUB, "package.json"), "utf8"));
  assert.match(pkg.scripts.test, /node --test (?:--\S+ )*--import \.\/scripts\/orch\/test-env\.mjs /);
  // 2.90.1: 숨은 재시도 대기로 허브 npm test가 3분 넘게 걸리던 일(재발 방지) — 시간 상한을 둔다.
  // 2.92.2: node 22는 이 상한을 파일 하나 전체에도 걸어 30초면 느린 파일이 통째로 취소됐다 → 120초 → 2.263.0 240초(test-list.test가 아래 한도와 까닭을 지킴).
  assert.match(pkg.scripts.test, /node --test --test-timeout=240000 /);
  assert.deepEqual(Object.keys(process.env).filter((k) => k.startsWith("ORCH_")), [], "테스트 시작 시 ORCH_* 가 남아 있음");
});

test("Codex 한도 기억(2.18.1): 직접 검수가 실패하면 한도가 풀리는 시각을 읽어(codex-limits --until) 판정 댓글로 넘김", () => {
  const y = wf("engine-claude-review.yml");
  const step = y.slice(y.indexOf("- name: Codex review\n"), y.indexOf("- name: Remove Codex credentials"));
  assert.match(step, /codex exec[\s\S]*\|\| \{[\s\S]*codex-limits\.mjs" --until/, "Codex 실패 때만 한도 조회");
  assert.match(step, /env -u CODEX_AUTH_KEY timeout \d+ node "\$RUNNER_TEMP\/orch\/codex-limits\.mjs" --until \|\| true/, "키를 넘기지 않고, 조회 실패가 단계를 깨지 않음");
  const pub = y.slice(y.indexOf("- name: Post verdict"));
  assert.match(pub, /CODEX_LIMIT_UNTIL: \$\{\{ steps\.codex\.outputs\.limit_until \}\}/);
});

test("모델 정책 한 곳(2.19.0, 개선 6번): 워크플로는 모델 이름을 직접 쓰지 않고 models.mjs POLICY 역할로 받음", async () => {
  const { POLICY } = await import(path.join(HUB, "scripts/orch/models.mjs"));
  const used = new Set();
  for (const f of fs.readdirSync(path.join(HUB, ".github/workflows")).filter((x) => x.endsWith(".yml"))) {
    const y = wf(f);
    for (const m of y.matchAll(/--model[ =]+([^\s"'$]+)/g)) {
      // 허용: usage.yml 의 사용량 조회용 haiku 한 줄(일이 아니라 한도 확인용 '핑')
      assert.ok(f === "usage.yml" && m[1] === "haiku", `${f}: 모델을 직접 씀(--model ${m[1]}) — scripts/orch/models.mjs 역할로`);
    }
    for (const m of y.matchAll(/(?:models|gate)\.mjs"? ([a-z-]+)/g)) {
      if (["sonnet", "opus", "fable"].includes(m[1])) assert.fail(`${f}: gate.mjs ${m[1]} — 모델 종류 대신 역할 이름으로`);
      if (m[1] !== "codex") { assert.ok(POLICY[m[1]], `${f}: 정책에 없는 역할 ${m[1]}`); used.add(m[1]); }
    }
    // claude-code-action 단계의 claude_args 에는 정책(steps.model·gate·prep)에서 온 모델 조각이 있어야 함
    for (const blk of y.split(/\n      - /).filter((s) => s.includes("anthropics/claude-code-action"))) {
      // 2.182.0: 미리 검수는 정책 역할(step-review)을 고르는 prereview_model 단계 — 못 고르면 prep(구현 모델)로
      assert.match(blk, /claude_args:[\s\S]*\$\{\{ (?:steps\.(?:model|gate|og|prep|prereview_model)\.outputs\.(?:args|model_args)(?: \|\| steps\.prep\.outputs\.model_args)?|needs\.\w+\.outputs\.claude_args) \}\}/, `${f}: Claude 단계 모델이 정책에서 오지 않음`);
    }
  }
  for (const r of Object.keys(POLICY).filter((r) => r !== "retro")) assert.ok(used.has(r), `정책 역할 ${r}을 쓰는 워크플로가 없음(죽은 항목)`);
  assert.match(fs.readFileSync(path.join(HUB, "scripts/retro.mjs"), "utf8"), /decideGate\("retro"/);
});

test("토큰 기록(2.19.0, 개선 6번): Claude 실행 단계마다 바로 다음에 tokens.mjs가 같은 조건으로 붙음", async () => {
  const { POLICY } = await import(path.join(HUB, "scripts/orch/models.mjs"));
  const roles = new Set([...Object.keys(POLICY), "step-impl"]);
  let n = 0;
  for (const f of fs.readdirSync(path.join(HUB, ".github/workflows")).filter((x) => x.endsWith(".yml"))) {
    const steps = wf(f).split(/\n      - /);
    steps.forEach((blk, i) => {
      if (!blk.includes("anthropics/claude-code-action")) return;
      n++;
      const cond = /\n        if: (.*)/.exec(blk)?.[1];
      const next = steps[i + 1] ?? "";
      const m = /tokens\.mjs"? ([a-z-]+) "\$RUNNER_TEMP\/claude-execution-output\.json"/.exec(next);
      assert.ok(m, `${f}: Claude 단계 바로 다음에 토큰 기록 단계가 없음`);
      assert.ok(roles.has(m[1]), `${f}: 토큰 기록 역할 ${m[1]}이 정책에 없음`);
      assert.match(next, /continue-on-error: true/, `${f}: 토큰 기록 실패가 실행을 멈출 수 있음`);
      assert.equal(/\n        if: (.*)/.exec(next)?.[1], cond ? `always() && ${cond}` : "always()", `${f}: 토큰 기록 조건이 Claude 단계와 다름`);
    });
  }
  assert.ok(n >= 9, `Claude 실행 단계 ${n}개만 찾음`);
});

test("2.197.0 토큰 절약: Claude 단계마다 5분 보관·쓰는 도구 설명만·묶음 스킬 끔", () => {
  const list = (s) => s.split(/,(?![^(]*\))/).map((t) => t.replace(/\(.*/, "")).map((t) => (t === "Task" ? "Agent" : t)).filter((t) => t !== "LS");
  let n = 0;
  for (const f of fs.readdirSync(path.join(HUB, ".github/workflows")).filter((x) => x.endsWith(".yml"))) {
    const toolSets = new Set();
    for (const blk of wf(f).split(/\n      - /).filter((s) => s.includes("uses: anthropics/claude-code-action"))) {
      n++;
      const name = `${f} "${/name: (.*)/.exec(blk)?.[1]}"`;
      assert.match(blk, /\n        env:\n(?: {10}.*\n)* {10}CLAUDE_CODE_PROMPT_CACHE_TTL: 5m(?:\s|$)/, `${name}: 1시간 보관(저장 값 1.6배)으로 돌아감`);
      assert.match(blk, /\n {10}CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1'/, name);
      const tools = /--tools "([\w,]+)"/.exec(blk)?.[1]?.split(",");
      assert.ok(tools, `${name}: --tools 없음 — 안 쓰는 도구 설명(약 1만 2천 토큰)이 요청마다 붙음`);
      // 허용한 도구가 목록에서 빠지면 AI가 그 도구를 아예 못 쓴다
      const allowed = list(/--allowedTools "([^"]*)"/.exec(blk)[1]);
      for (const t of allowed) assert.ok(tools.includes(t), `${name}: 허용한 ${t}이 --tools에 없음`);
      // 허용 안 한 도구 설명은 붙이지 않는다. 예외: 구현 대화를 이어 가는 단계는 앞 대화와 같은 목록이라 Skill·Agent가 남는다
      for (const t of tools) assert.ok(allowed.includes(t) || (tools.includes("Edit") && ["Skill", "Agent"].includes(t)), `${name}: 허용하지 않은 ${t} 설명이 붙음`);
      if (/--resume|resume_args/.test(blk) || tools.includes("Edit")) toolSets.add(tools.join());
    }
    // 이어 가는 대화는 도구 목록까지 같아야 (5분 안이면) 앞 대화의 보관분을 다시 쓴다
    assert.ok(toolSets.size <= 1, `${f}: 이어 가는 Claude 단계의 --tools가 서로 다름`);
  }
  assert.ok(n >= 14, `Claude 실행 단계 ${n}개만 찾음`);
});

test("도구 규칙(2.20.0, 개선 4번): 커밋 단계 위반 → 커밋 메시지·PR 본문·수정 댓글, 검수는 FAIL, 안 쓰던 에이전트는 다시 들어오지 않음", () => {
  const y = wf("engine-claude-work.yml");
  assert.match(y, /\n      tool_rules: \$\{\{ steps\.commit\.outputs\.tool_rules \}\}/, "work 잡이 위반 절을 내보내야 함");
  assert.match(y, /\n          TOOL_RULES: \$\{\{ needs\.work\.outputs\.tool_rules \}\}/, "publish 단계가 위반 절을 받아야 함");
  const main = fs.readFileSync(path.join(HUB, "scripts/orch/main.mjs"), "utf8");
  const commit = main.slice(main.indexOf("async function commitAndPush()"), main.indexOf("async function resolveCodexThreads"));
  assert.match(commit, /toolRulesReport\(startSha/);
  assert.match(commit, /setOutput\("tool_rules", rules\)/);
  assert.match(commit, /\$\{rules \? `\\n\\n\$\{rules\}` : ""\}`/, "위반 절이 커밋 메시지에 들어가야 검수자가 git log 로 봄");
  assert.equal((main.match(/withRules\(env\.SUMMARY\)/g) ?? []).length, 3, "새 스텝 PR·수정 댓글·재검수 수정 댓글");
  for (const a of ["code-reviewer", "security-reviewer", "typescript-reviewer", "react-reviewer", "planner", "architect"]) {
    // 저장소에 기록된 파일만 본다(2.21.0): 검수 작업 폴더에 남은 추적 안 되는 복사본이 거짓 실패를 내지 않게.
    assert.equal(tracked(`.claude/agents/${a}.md`), false, `${a}: 쓰이지 않아 뺀 에이전트(2.20.0)`);
    for (const f of fs.readdirSync(path.join(HUB, "scripts/orch")).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs"))) {
      assert.doesNotMatch(fs.readFileSync(path.join(HUB, "scripts/orch", f), "utf8"), new RegExp(`\`${a}\``), `${f}: 뺀 에이전트 ${a}를 지시에 다시 넣음`);
    }
  }
  const map = JSON.parse(fs.readFileSync(path.join(HUB, "docs/impact-map.json"), "utf8"));
  assert.ok(Array.isArray(map.uiPaths) && map.uiPaths.length, "허브 화면 경로(uiPaths)");
});

test("pull_request_target 없음(2.23.4): 공개 저장소에서 2026-12-02부터 막혀 startup_failure만 남으므로 허브 워크플로는 이 이벤트로 깨어나지 않음", () => {
  const dir = path.join(HUB, ".github/workflows");
  const users = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f) && usesPrTarget(fs.readFileSync(path.join(dir, f), "utf8")));
  assert.deepEqual(users, []);
  // 최종 PR 반영은 push(main)로, PM PR은 CI 완료(workflow_run)·Codex 댓글로 바로 깨어남 — 이 경로가 빠지면 순찰까지 늦어짐
  const orch = fs.readFileSync(path.join(dir, "orchestrator.yml"), "utf8"), pm = fs.readFileSync(path.join(dir, "pm-merge.yml"), "utf8");
  assert.match(orch, /^  push:\n    branches: \[main\]/m);
  assert.match(pm, /^  workflow_run:\n    workflows: \[ci\]/m);
  assert.ok(usesPrTarget("on:\n  pull_request_target:\n    types: [closed]\n") && usesPrTarget("on: [push, pull_request_target]\n"));
  assert.ok(!usesPrTarget("on:\n  # pull_request_target:\n  push:\n") && !usesPrTarget("    if: github.event_name == 'pull_request_target'\n"));
});

// 2.98.0 재발 방지(12-13 스위치 점검): engine-orchestrator.yml이 ORCH_CODEX_DEV를 넘기지 않아 '개발 대체 OFF'가 기본 ON으로 읽혔고,
// 계획 쓰기·수정은 일시정지·시간대 변수를 받지 않았다. 스위치를 읽는 스크립트를 부르는 단계는 readSwitches가 읽는 변수를 모두 받아야 한다.
test("2.98.0 스위치를 읽는 엔진 단계는 readSwitches가 읽는 ORCH_* 변수를 모두 넘긴다", () => {
  const core = fs.readFileSync("scripts/orch/core.mjs", "utf8");
  const body = /export function readSwitches[\s\S]*?\n}\n/.exec(core)[0];
  // 2.103.0: ORCH_CLAUDE_LOCK 은 저장소 변수가 아니라 엔진이 실행 중에 채우는 값(weekly-lock.mjs applyWeeklyLock)이라 넘길 필요 없음.
  const need = [...new Set([...body.matchAll(/e\.(ORCH_[A-Z_]+)/g)].map((m) => m[1]))].filter((v) => v !== "ORCH_CLAUDE_LOCK");
  assert.ok(need.includes("ORCH_CODEX_DEV") && need.includes("ORCH_PAUSED"), need.join(","));
  const steps = [
    [".github/workflows/engine-orchestrator.yml", "main.mjs"],
    [".github/workflows/engine-plan-next.yml", "plan-next.mjs\" prepare"],
    [".github/workflows/engine-plan-revise.yml", "plan-revise.mjs\" prepare"],
  ];
  for (const [file, marker] of steps) {
    const y = fs.readFileSync(file, "utf8");
    const at = y.indexOf(marker);
    assert.ok(at > 0, `${file}: ${marker} 단계 없음`);
    const step = y.slice(y.lastIndexOf("- name:", at), y.indexOf("- name:", at + 1) === -1 ? undefined : y.indexOf("- name:", at + 1));
    // 2.100.0: 시험 스위치용 (env.ORCH_GATE_X || vars.ORCH_X) 형태도 같은 변수를 넘긴 것.
    const missing = need.filter((v) => !new RegExp(`\\b${v}: \\$\\{\\{ (vars\\.${v}|\\(env\\.${v.replace("ORCH_", "ORCH_GATE_")} \\|\\| vars\\.${v}\\)) \\}\\}`).test(step));
    assert.deepEqual(missing, [], `${file} (${marker}) 단계에 빠진 스위치 변수`);
  }
});

// 2.104.0 재발 방지: 작업 시간대(ORCH_WINDOW)를 없앴다. 워크플로가 다시 넘기거나 엔진 코드가 다시 읽으면,
// 어느 저장소에 변수가 남아 있을 때 AI 작업이 조용히 멈춘다(사용자가 끈 기능이 되살아남).
test("2.104.0 재발 방지: 워크플로와 엔진 코드 어디에도 ORCH_WINDOW가 없음", () => {
  const hits = [];
  const wf = path.join(HUB, ".github/workflows");
  for (const f of fs.readdirSync(wf).filter((x) => /\.ya?ml$/.test(x))) if (fs.readFileSync(path.join(wf, f), "utf8").includes("ORCH_WINDOW")) hits.push(`.github/workflows/${f}`);
  const orch = path.join(HUB, "scripts/orch");
  for (const f of fs.readdirSync(orch).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs"))) if (fs.readFileSync(path.join(orch, f), "utf8").includes("ORCH_WINDOW")) hits.push(`scripts/orch/${f}`);
  assert.deepEqual(hits, [], `ORCH_WINDOW가 남은 파일: ${hits.join(", ")}`);
});

// 2.197.0 재발 방지(사용자 12-23 '막아줘'): plan-next만 Codex 사전 분석 뒤 풀린 로그인 파일(~/.codex/auth.json)을 남긴 채 Claude를 돌렸다.
test("2.197.0 [보안] Claude 단계가 시작할 때 풀린 Codex 로그인 파일이 남아 있지 않다(모든 워크플로)", () => {
  const openAtClaude = (yml) => {
    const bad = [];
    for (const job of yml.split(/\n  (?=[\w-]+:\n    )/)) {
      let open = false;
      for (const step of job.split(/\n      (?=- (?:name|uses|run|id):)/).slice(1)) {
        const code = step.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
        if (/uses: anthropics\/claude-code-action@/.test(code) && open) bad.push(step.split("\n")[0].trim());
        const put = code.lastIndexOf("-out ~/.codex/auth.json"), del = code.lastIndexOf("rm -rf ~/.codex");
        const always = /\n        if: always\(\)/.test(code) || /trap '[^']*rm -rf ~\/\.codex/.test(code);
        if (put >= 0) open = !(del > put || /trap '[^']*rm -rf ~\/\.codex/.test(code));
        else if (del >= 0 && always) open = false;
      }
    }
    return bad;
  };
  const dir = path.join(HUB, ".github/workflows");
  let withLogin = 0;
  for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    const y = fs.readFileSync(path.join(dir, f), "utf8");
    if (y.includes("-out ~/.codex/auth.json") && y.includes("claude-code-action@")) withLogin++;
    assert.deepEqual(openAtClaude(y), [], `${f}: Codex 로그인 파일을 지우기 전에 Claude가 돈다`);
  }
  assert.ok(withLogin >= 5, `로그인과 Claude가 같이 있는 워크플로 ${withLogin}개 — 검사가 못 읽고 있음`);
  // 검사 자체: 지우는 단계를 빼면 잡는다
  const next = fs.readFileSync(path.join(dir, "engine-plan-next.yml"), "utf8");
  const gone = next.replace(/      - name: Put the Codex login away before Claude\n[\s\S]*?(?=\n      # ---- Claude PM writes)/, "");
  assert.notEqual(gone, next);
  assert.deepEqual(openAtClaude(gone), ["- name: Claude writes the next plan"]);
  // 새로 고친 로그인은 지우기 전에 암호화해 두고, 뒤에서 저장까지 이어진다
  const away = next.slice(next.indexOf("- name: Put the Codex login away"), next.indexOf("# ---- Claude PM writes"));
  assert.ok(away.indexOf("openssl enc -aes-256-cbc") < away.indexOf('echo "changed=true"') && /trap 'rm -rf ~\/\.codex' EXIT/.test(away));
  assert.equal(next.split("steps.putaway.outputs.changed == 'true' || steps.relogin.outputs.changed == 'true'").length - 1, 2);
});

// 2.245.0: 로드맵이 끝난 저장소의 실행은 FOUND.json만 쓴다 — 그것을 '아무것도 못 씀'으로 보면 Codex가 같은 일을 또 한다. 계획을 쓰는 실행에서는 FOUND.json만으로 결과라고 보지 않는다.
test("2.245.0 plan-next: Codex 대신 쓰기 두 단계는 찾은 일만 적는 실행이면 FOUND.json·NEXT_STEP.json(2.246.0)도 결과로 본다", () => {
  const yml = fs.readFileSync(new URL("../.github/workflows/engine-plan-next.yml", import.meta.url), "utf8");
  const line = 'if [ -f .orch/NEXT_PLAN.md ] || [ -f .orch/NEXT_NONE.md ] || { [ "$LIST" = true ] && { [ -f .orch/FOUND.json ] || [ -f .orch/NEXT_STEP.json ]; }; }; then';
  assert.equal(yml.split(line).length - 1, 2);
  assert.equal(yml.split("-f .orch/NEXT_NONE.md").length - 1, 2, "다른 모양의 검사가 남지 않음");
  assert.equal(yml.split("LIST: ${{ steps.prep.outputs.list }}").length - 1, 2);
});
