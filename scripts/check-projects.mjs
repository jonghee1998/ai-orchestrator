#!/usr/bin/env node
// 등록 프로젝트 점검 — 새 프로젝트 연결(NEW_PROJECT.md 1장)과 PM 세션 시작(ORCH_MANUAL 0장) 때 돌린다.
//   node scripts/check-projects.mjs owner/repo=<checkout 경로> [owner/repo=<경로> …]
//   (이 저장소 = 허브는 인자로 주지 않아도 기준으로 쓰고 함께 점검한다.)
// 파일만 본다(네트워크 없음). GitHub 설정(변수·Secrets·보호 규칙)과 실제 실행은 사람이 상황판·NEW_PROJECT 체크리스트로 확인한다.
// 결과: 항목마다 OK / WARN / FAIL. FAIL이 하나라도 있으면 종료 코드 1.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { projectCaller, calleesOf, usesPrTarget } from "./engine-callers.mjs";
import { globRe, structureRootsOf, modulesOf, mentionsPath, envViolations } from "./orch/doc-sync.mjs";
import { engineVersion } from "./orch/changes.mjs";
import { runInterpolations } from "./orch/workflow-lint.mjs";
import { routesOf, routeCovered, skipped, screensTextOf, screensScriptProblem, SCREENS_RUNNER } from "./orch/screen-routes.mjs";
import { execFileSync } from "node:child_process";
import { ciJobsOf, gateNames } from "./orch/setup-check.mjs";
import { screensReads, DECIDER } from "./orch/screens-reads.mjs";
import { lightCoversData, heavyRefs, heavyDeps, lightModeOf } from "./orch/tests-needed.mjs";

const HUB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE_BODY = "engine-"; // 엔진 본문(재사용 워크플로) 파일 이름 앞부분 — 허브에만 있다(2.16.0)
/** 워크플로 글에서 AI를 부르는 곳: Claude 액션(GitHub는 저장소 이름의 대소문자를 가리지 않음, base-action 포함)과 Codex 명령(대소문자를 가림). */
const CLAUDE_ACTION_RE = /anthropics\/claude-code-(?:base-)?action/gi, CODEX_RE = /@openai\/codex|\bcodex exec\b/;
/**
 * Claude 액션이 적힌 줄 수. uses의 모양을 하나씩 알아맞히지 않는다(하위 경로·따옴표·묶음·앵커·들여쓰기마다 빠져나갔다) — 글 칸(지시문·셸)과 주석만 빼고
 * 이름이 적힌 줄을 모두 센다. 한 줄짜리 run·prompt 값도 글이라 뺀다.
 */
function claudeLines(yml) {
  let textCol = -1, n = 0;
  for (const l of String(yml).split("\n")) {
    const col = l.length - l.trimStart().length;
    if (textCol >= 0) { if (!l.trim() || col > textCol) continue; textCol = -1; }
    if (/^\s*#/.test(l)) continue;
    const key = /^(\s*(?:-\s+)?)["']?([\w-]+)["']?\s*:\s*(.*)$/.exec(l);
    if (key && key[2] !== "uses" && /^[|>][+-]?\d?[+-]?\s*(?:#.*)?$/.test(key[3])) { textCol = key[1].length; continue; }
    if (key && ["run", "prompt", "name"].includes(key[2])) continue;
    if (l.replace(/\s#.*$/, "").match(CLAUDE_ACTION_RE)) n++;
  }
  return n;
}

const exists = (p) => fs.existsSync(p);
/** S3: 모든 Next 프로젝트가 붙일 기본 보안 헤더(허브 next.config.mjs의 securityHeaders와 같음). */
export const SEC_HEADERS = ["X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Permissions-Policy"];
const read = (p) => fs.readFileSync(p, "utf8");
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

/**
 * E5(2.209.0): 엔진 밖 워크플로가 Claude를 직접 부를 때 토큰 절약 설정과 사용량 기록이 있나. 엔진 단계는 engine-callers.test가 지키지만 프로젝트가 직접
 * 부르는 곳은 아무도 안 봐서 Quant의 brief·lab이 하루 $17~21을 쓰면서도 기록에 한 줄도 없었다.
 * YAML은 같은 뜻을 여러 모양으로 적을 수 있어 하나씩 받아 주지 않는다: NEW_PROJECT.md 1장에 적은 모양 하나와 글자 그대로 비교하고, 다르게 적은
 * Claude 액션 단계는 '정해진 모양이 아님'으로 알린다(명령으로 바로 부르는 Claude는 보지 않는다). 허브는 아티팩트 '이름'만 읽으므로(speed.mjs parseTokenArtifact) 올리기 단계의 name까지 본다.
 */
export const AI_ENV = `        env:
          CLAUDE_CODE_PROMPT_CACHE_TTL: 5m
          CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1'
        with:
`;
/** id: 한 작업에 Claude 단계가 둘이면 둘째부터 tokens_<역할>(GitHub는 한 작업 안의 같은 id를 거절). */
export const aiRecordSteps = (role, cond = "", id = "tokens") => `      - name: AI 사용량 기록 (${role})
        id: ${id}
        if: always()${cond ? ` && ${cond}` : ""}
        continue-on-error: true
        run: node "$RUNNER_TEMP/orch/tokens.mjs" ${role} "$RUNNER_TEMP/claude-execution-output.json"
      - name: AI 사용량 올리기
        if: always() && steps.${id}.outputs.artifact != ''
        continue-on-error: true
        uses: actions/upload-artifact@v4
        with:
          name: \${{ steps.${id}.outputs.artifact }}
          path: \${{ runner.temp }}/orch-tokens.json
          retention-days: 30
          if-no-files-found: ignore
`;
export function aiCostGaps(yml) {
  // 빈 줄과 줄 전체 주석은 빼고, 줄 끝 주석은 설정 줄에서만 뺀다(지시문 속 #은 그대로).
  const text = `${String(yml ?? "").split(/\r?\n/).filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => (/^\s*(?:-\s+)?[\w-]+:/.test(l) ? l.replace(/\s+#.*$/, "") : l)).join("\n")}\n`;
  const gaps = new Map(), add = (why) => gaps.set(why, (gaps.get(why) ?? 0) + 1);
  let steps = 0;
  for (const job of text.split(/^(?=  \S.*:\s*$)/m)) {
    const parts = job.split(/^(?=      - )/m), ids = new Set();
    parts.forEach((step, i) => {
      if (!step.startsWith("      - uses: anthropics/claude-code-action@v1\n")) return;
      steps++;
      if (!step.includes(AI_ENV)) add("env의 토큰 절약 설정");
      if (!parts.slice(0, i).some((s) => /^      (?:- |  )uses: jonghee1998\/ai-orchestrator\/\.github\/actions\/orch-engine@engine-stable$/m.test(s) && !/^        if:/m.test(s))) add("같은 작업에서 먼저(조건 없이) 받는 엔진 액션(tokens.mjs)");
      const args = /^          claude_args: >-\n((?:            .*\n)+)/m.exec(step)?.[1] ?? "";
      if (!/^            --tools "[A-Z][^"]*"$/m.test(args)) add("claude_args의 --tools");
      const cond = /^        if: (.*)$/m.exec(step)?.[1] ?? "";
      const next = `${parts[i + 1] ?? ""}${parts[i + 2] ?? ""}`, [, role, id] = /^      - name: AI 사용량 기록 \(([a-z][a-z-]*)\)\n        id: (tokens(?:_[a-z0-9_-]+)?)\n/.exec(next) ?? [];
      if (/["`]|\$\{\{/.test(cond)) add("큰따옴표와 ${{ }} 없이 적은 if 조건");
      else if (!role || !next.startsWith(aiRecordSteps(role, cond, id))) add("바로 다음의 사용량 기록·올리기 단계");
      else if (ids.has(id)) add(`한 작업 안에서 겹치지 않는 기록 단계 id(${id})`);
      ids.add(id);
    });
  }
  const other = claudeLines(text) - steps;
  return [...[...gaps].map(([why, n]) => `${why} 없거나 모양이 다름 ${n}/${steps}`), ...(other > 0 ? [`정해진 모양이 아닌 Claude 단계 ${other}개`] : [])];
}

/** dir 아래 파일 목록(상대 경로, 정렬). */
export function listFiles(dir) {
  if (!exists(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}

/** 두 폴더 비교 → { missing, extra, changed } (상대 경로). */
export function diffDirs(refDir, dir) {
  const a = listFiles(refDir), b = new Set(listFiles(dir));
  const missing = [], changed = [];
  for (const f of a) {
    if (!b.has(f)) missing.push(f);
    else if (sha(path.join(refDir, f)) !== sha(path.join(dir, f))) changed.push(f);
    b.delete(f);
  }
  return { missing, extra: [...b].sort(), changed };
}

/** 저장소의 추적 파일(git ls-files). git이 아니면 폴더를 걷는다(node_modules 등 제외). */
function trackedFiles(dir) {
  try { return execFileSync("git", ["-C", dir, "ls-files"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }).split("\n").filter(Boolean); }
  catch {
    const out = [];
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        if ([".git", "node_modules", ".next", "__pycache__", ".venv"].includes(e.name)) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r); else out.push(r);
      }
    };
    try { walk(""); } catch { /* 없음 */ }
    return out;
  }
}
const readJson = (p) => { try { return { ok: true, v: JSON.parse(read(p)) }; } catch (e) { return { ok: false, err: exists(p) ? "JSON 형식 오류" : "없음" }; } };

/**
 * U2 (2.144.0): 화면 테스트가 쓰는 파일(screens-reads.mjs: 화면 스크립트가 가리키는 파일·그 import, screens 잡이 직접 돌리는 스크립트).
 * 예전(2026-12-11, 대시보드 #165)에는 이 파일이 screensSkipPaths에 걸리면 FAIL이었지만, 2.144.0부터 screens-needed가 같은 목록을
 * 직접 읽어 '걸려도 돈다'. 그래서 여기서는 개수만 알리고, 그 판단이 없는 옛 screens-needed 사본이 있으면 FAIL.
 * @returns {{ skip: string[], reads: number, covered: {file:string, by:string, glob:string}[], bad: {file:string, by:string, glob:string}[] }}
 */
export function screensSkipReads(dir, screensDir = "scripts/screens") {
  let skip = [];
  try { skip = JSON.parse(read(path.join(dir, "docs/impact-map.json"))).screensSkipPaths ?? []; } catch { /* 없음 */ }
  if (!Array.isArray(skip) || !skip.length) return { skip: [], reads: 0, covered: [], bad: [] };
  const reads = screensReads(dir, { screensDir });
  const covered = [];
  for (const [file, by] of reads) {
    const glob = skip.find((g) => globRe(g).test(file));
    if (glob) covered.push({ file, by, glob });
  }
  const decider = path.join(dir, DECIDER);
  const oldDecider = exists(decider) && !/screensReads/.test(read(decider));
  return { skip, reads: reads.size, covered, bad: oldDecider ? covered : [] };
}

/**
 * U4 데이터 테스트 나누기 (엔진 2.101.0): lightTestPaths(화면만, 데이터 테스트 건너뜀)가 데이터를 덮지 않는지.
 * ① 목록이 데이터 파일(data-files.mjs 한 규칙: 엔진 기본 + dataPaths + heavyTestPaths, 2.151.0)에 걸리는 추적 파일을 덮음 ② 데이터 테스트(.py)가 글자로 읽는 화면 경로 파일이 있는데
 * ci.yml이 그 테스트만 돌리는 outputs.tests를 안 씀(퀀트 test_checks.py가 docs/PM_HANDOFF.md 문구를 확인) ③ 목록만 있고 ci.yml이 판단을 안 씀.
 * ④ (2.102.0) 고른 파이썬 테스트를 돌리면서 requirements 전체를 설치(light-pytest.mjs 안 씀) → 가벼운 검사가 설치에 45~50초(퀀트 #542~#544) — warn.
 * ⑤ (2.130.0) 데이터만 기준 모드가 꺼졌거나 못 켜지면(목록을 못 만듦) — warn.
 * @returns {{ light: string[], bad: string[], warn: string[], ciUses: boolean, refs: number, dataOnly: "on"|"off" } | null} 목록이 없으면 null
 */
export function lightTestProblems(dir, files = trackedFiles(dir)) {
  let map = {};
  try { map = JSON.parse(read(path.join(dir, "docs/impact-map.json"))); } catch { return null; }
  const light = Array.isArray(map.lightTestPaths) ? map.lightTestPaths : [];
  if (!light.length) return null;
  const bad = lightCoversData(files, light, Array.isArray(map.dataPaths) ? map.dataPaths : [], Array.isArray(map.heavyTestPaths) ? map.heavyTestPaths : []).map((b) => `${b.file}(${b.glob}가 데이터 ${b.data}를 덮음)`);
  // 데이터 테스트가 읽는 화면 경로 파일: tests-needed가 그 테스트만 돌리므로 ci.yml이 outputs.tests를 써야 한다.
  const refs = [...heavyRefs(files, (f) => read(path.join(dir, f)), Array.isArray(map.heavyTestPaths) ? map.heavyTestPaths : [])].filter(([f]) => light.some((g) => globRe(g).test(f)));
  let ci = "";
  try { ci = read(path.join(dir, ".github/workflows/ci.yml")); } catch { /* 없음 */ }
  const ciUses = /tests-needed\.mjs/.test(ci) && /outputs\.full/.test(ci);
  if (ciUses && refs.length && !/outputs\.tests/.test(ci))
    bad.push(`데이터 테스트가 읽는 화면 경로 파일 ${refs.length}개(${refs.slice(0, 3).map(([f, t]) => `${f}←${t[0]}`).join(", ")}) — ci.yml이 그 테스트만 돌리는 outputs.tests를 쓰지 않음`);
  const warn = [];
  if (ciUses && /outputs\.tests/.test(ci) && !/light-pytest\.mjs/.test(ci))
    warn.push("고른 파이썬 테스트(outputs.tests)를 돌리려고 requirements 전체를 설치함 — light-pytest.mjs로 pytest만 먼저 설치(엔진 2.102.0)");
  // ⑤ (2.130.0) 데이터만 기준 모드가 실제로 켜지는지: 끔(lightMode "allow")이나 데이터 테스트가 불러 쓰는 목록을 못 만들면(heavyTestPaths 없음,
  // 무엇을 읽는지 글자로 못 정하는 읽기 등) 화면 경로 기준으로만 나눈다 — 안전하지만 데이터와 무관한 코드도 전체를 돈다. 사람 지침 "개별로 놀면 안돼".
  const mode = lightModeOf(map);
  let dataOnly = "on";
  if (mode === "allow") { dataOnly = "off"; warn.push('데이터만 기준 모드를 끔(lightMode "allow") — 지우면 자동으로 켜짐(엔진 2.130.0)'); }
  else {
    const deps = heavyDeps(files, (f) => read(path.join(dir, f)), Array.isArray(map.heavyTestPaths) ? map.heavyTestPaths : []);
    if (deps.unknown) { dataOnly = "off"; warn.push(`데이터만 기준 모드가 못 켜짐(${deps.unknown}) — 화면 경로 기준으로만 나눔`); }
  }
  return { light, bad, warn, ciUses, refs: refs.length, dataOnly };
}

/**
 * 한 프로젝트 점검.
 * @param {{repo:string, role:string, public?:boolean, ui?:boolean, requiredChecks?:string[]}} proj
 * @returns {{id:string, level:"OK"|"WARN"|"FAIL", text:string}[]}
 */
export function checkProject(proj, dir, registry, hubRoot = HUB_ROOT) {
  const r = [];
  const add = (id, level, text) => r.push({ id, level, text });
  const isHub = proj.role === "hub";
  const eng = registry.engine;

  // E1 엔진 — 2.16.0부터 엔진(scripts/orch)은 허브에만 있다. 프로젝트는 복사본을 두지 않고, 어디서도 scripts/orch를 부르지 않는다.
  const hubVer = engineVersion(hubRoot);
  const wfDir = path.join(dir, ".github/workflows");
  if (!isHub) {
    const e1 = [];
    if (exists(path.join(dir, eng.dir))) e1.push(`옛 방식 복사본 ${eng.dir}/ 남음 — node scripts/sync-engine.mjs로 호출 파일 방식으로 바꿈`);
    const users = [...listFiles(wfDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`), "package.json"]
      .filter((f) => exists(path.join(dir, f)) && /(^|[\s"'/])scripts\/orch\//.test(read(path.join(dir, f))));
    if (users.length) e1.push(`없어진 ${eng.dir}/를 부르는 파일: ${users.join(", ")} — 허브 엔진 액션(${registry.hub}/${eng.action}@${eng.stableRef})과 $RUNNER_TEMP/orch로 바꿈`);
    add("E1 엔진", e1.length ? "FAIL" : "OK", e1.length ? e1.join(" / ") : `허브 엔진 ${eng.stableRef} 사용 (허브 main ${hubVer})`);
  } else add("E1 엔진", "OK", `기준 엔진 ${hubVer}`);

  // E2 엔진 워크플로 — 허브: 호출 파일 + 본문(engine-*.yml) + 허브 전용 + 엔진 액션. 프로젝트: 호출 파일이 허브 것을 바꾼 글자와 같고, 본문·허브 전용은 없음.
  const need = isHub ? [...eng.workflows, ...eng.hubOnlyWorkflows] : eng.workflows;
  const wfBad = [];
  for (const f of need) {
    const p = path.join(wfDir, f);
    if (!exists(p)) { wfBad.push(`없음 ${f}`); continue; }
    if (isHub) {
      for (const c of calleesOf(read(p))) if (!exists(path.join(wfDir, c))) wfBad.push(`본문 없음 ${c}(${f})`);
    } else {
      const want = projectCaller(read(path.join(hubRoot, ".github/workflows", f)), { hub: registry.hub, ref: eng.stableRef });
      if (read(p) !== want) wfBad.push(`다름 ${f}`);
    }
  }
  if (isHub && !exists(path.join(dir, eng.action, "action.yml"))) wfBad.push(`엔진 액션 없음 ${eng.action}`);
  if (!isHub) {
    for (const f of eng.hubOnlyWorkflows) if (exists(path.join(wfDir, f))) wfBad.push(`허브 전용 ${f}`);
    for (const f of listFiles(wfDir)) if (f.startsWith(ENGINE_BODY)) wfBad.push(`엔진 본문은 허브에만 ${f}`);
  }
  // 공개 저장소는 2026-12-02부터 pull_request_target이 막혀 startup_failure만 남는다(2026-12-11 허브·3개 프로젝트에서 12-03부터 모두 실패한 걸 늦게 앎).
  for (const f of listFiles(wfDir).filter((f) => /\.ya?ml$/.test(f))) if (usesPrTarget(read(path.join(wfDir, f)))) wfBad.push(`pull_request_target 씀 ${f}(공개 저장소에서 막힘 — push·workflow_run·순찰로)`);
  add("E2 워크플로", wfBad.length ? "FAIL" : "OK", wfBad.length ? wfBad.join(", ") : `엔진 호출 파일 ${eng.workflows.length}개${isHub ? "·본문" : ` 허브와 일치(@${eng.stableRef})`}`);

  // E3 CI
  const ciP = path.join(wfDir, "ci.yml");
  if (!exists(ciP)) add("E3 CI", "FAIL", "ci.yml 없음");
  else {
    const ci = read(ciP);
    const jobs = ciJobsOf(ci);
    const miss = [];
    if (!/^name:\s*ci\s*$/m.test(ci)) miss.push("name: ci 아님");
    if (!/^\s*pull_request:/m.test(ci)) miss.push("pull_request 트리거 없음");
    for (const j of proj.requiredChecks ?? []) if (!jobs.includes(j)) miss.push(`필수 검사 잡 ${j} 없음`);
    // 2.84.0 반대 방향: CI에 검사 잡이 있는데 목록에 없으면 main 규칙 점검(setup-check)이 그 검사를 안 본다(12-12 ai-teaching screens·db).
    const unlisted = jobs.filter((j) => gateNames(registry).includes(j) && !(proj.requiredChecks ?? []).includes(j));
    if (unlisted.length) miss.push(`CI에 있는 검사 잡 ${unlisted.join("·")}이 docs/projects.json requiredChecks에 없음`);
    if (!/orch\/doc-sync\.mjs/.test(ci)) miss.push("구조 변경 정합성 검사(doc-sync) 없음");
    if (proj.public && !isHub && !/pii-scan\.mjs/.test(ci)) miss.push("공개 저장소인데 개인정보 검사(pii-scan) 없음");
    add("E3 CI", miss.length ? "FAIL" : "OK", miss.length ? miss.join(", ") : `잡 ${jobs.join("·")} / 필수 ${(proj.requiredChecks ?? []).join("·")}`);
  }

  // E4 스위치 준수: 엔진 밖 워크플로가 AI를 부르면 관문(orch/gate.mjs)을 거쳐야 함
  const engineSet = new Set([...eng.workflows, ...eng.hubOnlyWorkflows]);
  const unguarded = [], costly = [];
  for (const f of listFiles(wfDir).filter((f) => /\.ya?ml$/.test(f) && !engineSet.has(f) && !f.startsWith(ENGINE_BODY))) {
    const y = read(path.join(wfDir, f));
    if (y.search(CLAUDE_ACTION_RE) < 0 && !CODEX_RE.test(y)) continue;
    const gaps = aiCostGaps(y);
    if (gaps.length) costly.push(`${f}(${gaps.join("·")})`);
    // 2.209.0: 예전 셈(이름이 적힌 수)은 그대로 두고, 그 식이 못 보던 base-action·대문자 Claude 단계만 더 본다.
    const named = y.match(/anthropics\/claude-code-action|@openai\/codex|\bcodex exec\b/g) ?? [], codex = named.filter((m) => m === "codex exec").length;
    const ai = Math.max(named.filter((m) => m !== "@openai/codex").length, claudeLines(y) + codex);
    const gates = (y.match(/orch\/gate\.mjs/g) ?? []).length;
    if (gates === 0 || gates < ai) unguarded.push(`${f}(AI 단계 ${ai}·관문 ${gates})`);
  }
  add("E4 스위치", unguarded.length ? "FAIL" : "OK", unguarded.length ? `상황판 스위치를 안 따르는 AI 워크플로: ${unguarded.join(", ")}` : "엔진 밖 AI 워크플로 모두 관문(gate.mjs) 사용");
  add("E5 AI 사용량", costly.length ? "FAIL" : "OK", costly.length ? `토큰 절약 설정·사용량 기록이 빠진 AI 워크플로(모양은 NEW_PROJECT.md 1장): ${costly.join(", ")}` : "엔진 밖 Claude 액션 단계 모두 토큰 절약 설정과 사용량 기록 있음");

  // D1 필수 문서
  const docs = ["CLAUDE.md", "AGENTS.md", "docs/ORCH_MANUAL.md", "docs/PM_HANDOFF.md", "docs/roadmap.json", "docs/impact-map.json"];
  if (!isHub) docs.push("docs/architecture.json");
  const dMiss = docs.filter((f) => !exists(path.join(dir, f)));
  add("D1 문서", dMiss.length ? "FAIL" : "OK", dMiss.length ? `없음: ${dMiss.join(", ")}` : `${docs.length}개 있음`);

  // D2 규칙·매뉴얼 연결
  const d2 = [];
  if (exists(path.join(dir, "CLAUDE.md"))) {
    const c = read(path.join(dir, "CLAUDE.md"));
    if (!c.includes("`.github/`") || !c.includes("`scripts/orch/`")) d2.push("CLAUDE.md에 보호 경로 규칙 없음");
    if (!c.includes(".orch/SUMMARY.md")) d2.push("CLAUDE.md에 SUMMARY 규칙 없음");
  }
  if (!isHub && exists(path.join(dir, "docs/ORCH_MANUAL.md"))) {
    const m = read(path.join(dir, "docs/ORCH_MANUAL.md"));
    if (!m.includes(`github.com/${registry.hub}/blob/main/docs/ORCH_MANUAL.md`)) d2.push("ORCH_MANUAL이 허브 매뉴얼을 가리키지 않음");
    if (!/## 이 저장소 설정/.test(m)) d2.push("ORCH_MANUAL에 '이 저장소 설정' 표 없음");
  }
  if (exists(path.join(dir, "docs/PM_HANDOFF.md"))) {
    const h = read(path.join(dir, "docs/PM_HANDOFF.md"));
    for (const s of ["## 현재 상태", "## 결정한 것", "## 장애·원인", "## 다음 할 일"]) if (!h.includes(s)) d2.push(`PM_HANDOFF에 '${s.slice(3)}' 절 없음`);
  }
  add("D2 규칙", d2.length ? "FAIL" : "OK", d2.length ? d2.join(", ") : "규칙·매뉴얼·인수인계 양식 일치");

  // D3 로드맵·구조 형식
  const d3 = [];
  const rm = readJson(path.join(dir, "docs/roadmap.json"));
  if (!rm.ok) d3.push(`roadmap.json ${rm.err}`);
  else if (!Array.isArray(rm.v.setup)) d3.push("roadmap.json에 setup 없음");
  else if (!isHub && !Array.isArray(rm.v.phases)) d3.push("roadmap.json에 phases 없음");
  if (!isHub) {
    const ar = readJson(path.join(dir, "docs/architecture.json"));
    if (!ar.ok) d3.push(`architecture.json ${ar.err}`);
    else if (ar.v.version !== 1 || typeof ar.v.purpose !== "string" || !Array.isArray(ar.v.sections) || !ar.v.sections.length || !ar.v.sections.every((s, i, a) => /^\d{2}$/.test(s?.no ?? "") && (i === 0 || s.no > a[i - 1].no)) || !["00", "01"].includes(ar.v.sections[0].no)) d3.push("architecture.json 형식(version 1·purpose·섹션 번호 00 또는 01부터 오름차순) 아님");
  }
  add("D3 로드맵·구조", d3.length ? "FAIL" : "OK", d3.length ? d3.join(", ") : "형식 맞음");

  // D4 구조 지도 (2.33.0): impact-map structureRoots의 모듈 폴더가 모두 architecture.json에 경로로 있는가.
  // 새 모듈은 doc-sync가 반영 때 막고, 여기서는 원래부터 빠진 것과 규칙이 없는 프로젝트를 알린다.
  if (!isHub) {
    const im = readJson(path.join(dir, "docs/impact-map.json"));
    const roots = im.ok ? structureRootsOf(im.v) : [];
    if (!roots.length) add("D4 구조 지도", "WARN", "docs/impact-map.json에 structureRoots(모듈 폴더 glob, 예 \"app/*/\") 없음 — 새 모듈이 구조 문서에 들어갔는지 확인하지 못함(NEW_PROJECT.md 1장 3번)");
    else {
      const arch = exists(path.join(dir, "docs/architecture.json")) ? read(path.join(dir, "docs/architecture.json")) : "";
      const mods = modulesOf(trackedFiles(dir), roots);
      const miss = mods.filter((m) => !mentionsPath(arch, m));
      add("D4 구조 지도", miss.length ? "WARN" : "OK", miss.length ? `docs/architecture.json에 없는 모듈 ${miss.length}개: ${miss.slice(0, 10).join(", ")}${miss.length > 10 ? " …" : ""} — '코드 지도' 표에 경로와 하는 일 추가` : `모듈 ${mods.length}개 모두 구조 문서에 있음`);
    }
  }

  // U1 디자인 방법론 (화면이 있는 프로젝트)
  if (proj.ui) {
    const skill = registry.engine.designSkill;
    const u = [];
    if (!isHub) {
      const d = diffDirs(path.join(hubRoot, skill), path.join(dir, skill));
      if (d.missing.length || d.changed.length) u.push(`디자인 스킬 ${skill} 허브와 다름(없음 ${d.missing.length}·다름 ${d.changed.length})`);
    }
    const c = exists(path.join(dir, "CLAUDE.md")) ? read(path.join(dir, "CLAUDE.md")) : "";
    if (!/Impeccable/.test(c)) u.push("CLAUDE.md에 디자인 스킬 규칙 없음");
    if (u.length) add("U1 디자인", "FAIL", u.join(", "));
    else {
      const docsMissing = ["PRODUCT.md", "DESIGN.md"].filter((f) => !exists(path.join(dir, f)));
      add("U1 디자인", docsMissing.length ? "WARN" : "OK", docsMissing.length ? `기준 문서 ${docsMissing.join("·")} 아직 없음 — 다음 화면 계획 첫 스텝에서 작성` : "Impeccable + PRODUCT·DESIGN");
    }
  }

  // T1 공통 도구 (2.24.0): 모든 프로젝트가 허브와 같은 검증·TDD 스킬과 빌드 오류 보조 에이전트를 갖는다.
  // 엔진이 스텝마다 쓸 도구를 이 목록으로 정하고(tool-guide.mjs) 사용을 확인하므로, 빠지면 그 프로젝트만 따로 놀게 된다.
  if (!isHub && (eng.commonTools ?? []).length) {
    const t1 = [];
    for (const t of eng.commonTools) {
      const ref = path.join(hubRoot, t), mine = path.join(dir, t);
      if (!exists(mine)) { t1.push(`${t} 없음`); continue; }
      if (fs.statSync(ref).isDirectory()) {
        const d = diffDirs(ref, mine);
        if (d.missing.length || d.changed.length) t1.push(`${t} 허브와 다름(없음 ${d.missing.length}·다름 ${d.changed.length})`);
      } else if (sha(ref) !== sha(mine)) t1.push(`${t} 허브와 다름`);
    }
    add("T1 공통 도구", t1.length ? "FAIL" : "OK", t1.length ? `${t1.join(", ")} — 허브에서 node scripts/sync-engine.mjs <경로>로 맞춘 뒤 PR` : `${eng.commonTools.length}개 허브와 같음`);
  }

  // U2 화면 테스트 건너뛰기 (2026-12-11): 화면 테스트 스크립트(scripts/screens/)가 읽는 저장소 파일이 screensSkipPaths에 걸리면
  // 그 파일만 바뀐 PR이 화면 테스트 없이 통과한다(대시보드 #165: docs/**가 api-ingest.mjs가 읽는 docs/INGEST_V2.md를 덮음).
  const skipFiles = screensSkipReads(dir);
  if (skipFiles.skip.length) {
    add("U2 화면 건너뛰기", skipFiles.bad.length ? "FAIL" : "OK", skipFiles.bad.length
      ? `화면 테스트가 읽는데 screensSkipPaths에 걸린 파일: ${skipFiles.bad.map((b) => `${b.file}(${b.by}, ${b.glob})`).join(", ")} — ${DECIDER}가 옛 사본이라 이 파일만 바뀐 PR은 화면 테스트 없이 지나감. 허브 엔진과 맞추거나 docs/impact-map.json에서 빼기`
      : `화면 테스트가 읽는 파일 ${skipFiles.reads}개 모두 바뀌면 화면 테스트를 돎${skipFiles.covered.length ? `(그중 ${skipFiles.covered.length}개는 목록에 걸려도 screens-needed가 돌림)` : ""}`);
  }

  // U4 데이터 테스트 나누기 (2.101.0, 사람 결정 12-18 "데이터를 건들때를 기준으로 나눠야지"): 화면만 바꾼 스텝은 데이터 테스트를 건너뛰는데,
  // 그 목록이 데이터 파일이나 데이터 테스트가 읽는 파일을 덮으면 데이터 변경이 가벼운 검사만 받고 지나간다.
  const lt = lightTestProblems(dir);
  if (lt) {
    const probs = [...lt.bad, ...lt.warn, ...(lt.ciUses ? [] : ["ci.yml이 tests-needed.mjs 판단(steps.need.outputs.full)을 쓰지 않음 — 목록만 있고 나누지 않음"])];
    add("U4 데이터 테스트 나누기", lt.bad.length ? "FAIL" : probs.length ? "WARN" : "OK", probs.length
      ? `${probs.join(", ")}${lt.bad.length ? " — docs/impact-map.json lightTestPaths에서 그 파일이 빠지게(또는 dataPaths에 넣게) 고침" : ""}`
      : `화면만 경로 ${lt.light.length}개, 데이터 파일·데이터 테스트가 읽는 파일을 덮지 않음, 데이터만 기준 모드 켜짐`);
  }

  // U3 새 화면은 화면 테스트에 (2.46.0): 화면이 있는 프로젝트는 화면 테스트(scripts/screens/run.mjs)가 있고,
  // 모든 화면 경로(app/**/page.*)를 그 테스트가 연다. 새 화면은 doc-sync가 반영 때 막고, 여기서는 원래 빠진 것과 테스트가 없는 프로젝트를 알린다.
  if (proj.ui) {
    const files = trackedFiles(dir);
    const routes = routesOf(files);
    if (!files.includes(SCREENS_RUNNER)) add("U3 화면 테스트", "WARN", `화면 테스트(${SCREENS_RUNNER}) 없음 — 화면 ${routes.size}개가 실제로 보이는지 CI가 확인하지 못함(새 기능이 화면에 들어갔는지 자동 확인 불가)`);
    else {
      const im = readJson(path.join(dir, "docs/impact-map.json"));
      const skip = im.ok ? im.v.screensSkipRoutes : [];
      const text = screensTextOf(files, (f) => read(path.join(dir, f)));
      const miss = [...routes.keys()].filter((r) => !skipped(r, skip) && !routeCovered(r, text)).sort();
      const sp = screensScriptProblem(exists(path.join(dir, "package.json")) ? read(path.join(dir, "package.json")) : "");
      if (sp) add("U3 화면 테스트", "FAIL", sp);
      else add("U3 화면 테스트", miss.length ? "WARN" : "OK", miss.length
        ? `화면 테스트가 열지 않는 화면 ${miss.length}개: ${miss.slice(0, 10).join(", ")}${miss.length > 10 ? " …" : ""} — scripts/screens/에 그 경로를 여는 검사 추가, 열 수 없는 화면은 impact-map screensSkipRoutes`
        : `화면 ${routes.size}개 모두 화면 테스트가 엶`);
    }
  }

  // C1 연결 판정 기록 (NEW_PROJECT.md 1장 '연결 판정')
  const c1 = [];
  if (!proj.connection?.run) c1.push("실제 AI 팀 실행 판정 없음");
  if (!proj.connection?.control) c1.push("스위치 제어 테스트 기록 없음");
  add("C1 연결 판정", c1.length ? (proj.connection?.run ? "WARN" : "FAIL") : "OK", c1.length ? `${c1.join(", ")} — NEW_PROJECT.md 1장 '연결 판정' 2·3번을 끝내고 docs/projects.json connection에 기록` : `실행 ${proj.connection.run} · 제어 ${proj.connection.control}`);

  // S1 워크플로 셸 삽입 (엔진 2.30.0): run: 셸 안에 ${{ 입력·출력·이벤트 값 }}을 바로 쓰면 그 값이 셸 코드가 된다 → env로 넘기기
  const s1Dir = path.join(dir, ".github/workflows");
  const s1 = [];
  for (const f of exists(s1Dir) ? fs.readdirSync(s1Dir).filter((x) => /\.ya?ml$/.test(x)).sort() : []) {
    for (const h of runInterpolations(read(path.join(s1Dir, f)))) s1.push(`${f}:${h.line} \`\${{ ${h.expr} }}\``);
  }
  add("S1 셸 삽입", s1.length ? "WARN" : "OK", s1.length ? `run: 안에 바로 쓴 값 ${s1.length}곳: ${s1.slice(0, 6).join(", ")}${s1.length > 6 ? " …" : ""} — env:로 넘기고 셸에서 "$이름"으로 읽기` : "run: 안에 바로 쓴 입력·출력 값 없음");

  // S2 안 쓰는 환경변수 (엔진 2.35.0) — 설정표·예시 env 파일에만 있고 워크플로·코드·엔진 어디서도 안 읽는 이름. 값은 보지 않고 이름만.
  let s2 = null;
  try {
    const cfg = JSON.parse(read(path.join(dir, "docs/impact-map.json")));
    if (cfg.envDoc) { const ev = envViolations(dir, cfg); s2 = [...ev.unused.map((n) => `${n}(설정표)`), ...(ev.exampleOnly ?? []).map(([n, f]) => `${n}(${f})`)]; }
  } catch { /* impact-map 없음 — E/D 항목이 따로 알림 */ }
  if (s2) add("S2 안 쓰는 환경변수", s2.length ? "WARN" : "OK", s2.length ? `지울 후보(어디서도 안 읽음): ${s2.join(", ")} — 쓰지 않으면 표·예시에서 지우고 GitHub Secrets·Variables·배포 설정의 같은 이름도 사람이 확인해 지움. 외부 서비스용이면 impact-map.json envExternal에 추가` : "설정표·예시 env 이름 모두 쓰임");

  // S3 보안 헤더 (2.41.0) — Next 앱이면 next.config에 기본 보안 헤더 네 가지(SEC_HEADERS)가 있어야 함. CSP는 사람이 정함.
  const nc = ["next.config.ts", "next.config.mjs", "next.config.js"].map((f) => path.join(dir, f)).find(exists);
  if (nc) {
    const text = read(nc);
    const miss = SEC_HEADERS.filter((h) => !text.includes(h));
    add("S3 보안 헤더", miss.length ? "WARN" : "OK", miss.length ? `${path.basename(nc)}에 보안 헤더 없음: ${miss.join(", ")} — headers()로 모든 경로에 붙이기(허브 next.config.mjs 참고)` : `보안 헤더 ${SEC_HEADERS.length}가지 있음`);
  }
  return r;
}

/**
 * A1 '대시보드 열기' 링크: 화면이 있는 프로젝트(허브 제외)는 저장소 Website(About → homepage)에 운영 주소(https)가 있어야
 * 상황판 카드에 링크가 자동으로 붙는다(NEW_PROJECT.md 1장 11번). homepage === undefined = 확인 못 함(네트워크·한도).
 */
export function appLinkCheck(proj, homepage) {
  if (!proj.ui || proj.role === "hub") return null;
  if (homepage === undefined) return { id: "A1 화면 링크", level: "WARN", text: "저장소 Website를 확인하지 못함(네트워크)" };
  const ok = typeof homepage === "string" && /^https:\/\/\S+$/.test(homepage.trim());
  return ok ? { id: "A1 화면 링크", level: "OK", text: homepage.trim() }
    : { id: "A1 화면 링크", level: "WARN", text: "저장소 Website(About → Website)에 운영 주소가 없음 — 운영 배포 뒤 PM이 넣는다(NEW_PROJECT.md 1장 11번), 그래야 상황판 카드에 '대시보드 열기'가 붙음" };
}

async function homepageOf(repo) {
  try {
    const headers = { accept: "application/vnd.github+json", ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };
    const r = await fetch(`https://api.github.com/repos/${repo}`, { headers });
    if (!r.ok) return undefined;
    const j = await r.json();
    return j?.homepage ?? null;
  } catch { return undefined; }
}

/**
 * 2026-12-13 시나리오 SC10: 인자로 받은 저장소 중 등록부에 없는 것(점검 없이 조용히 빠지던 것)과,
 * 등록부에 있는데 경로를 못 받은 것(❌ 줄 없이 FAIL 수만 늘던 것)을 골라 낸다.
 * @returns {{ unknown: string[], skipped: string[] }}
 */
export function targetProblems(registry, dirs) {
  const known = new Set([registry.hub, ...registry.projects.map((p) => p.repo)].map((r) => r.toLowerCase()));
  const given = new Set(Object.keys(dirs).map((r) => r.toLowerCase()));
  return {
    unknown: [...given].filter((r) => !known.has(r)).sort(),
    skipped: registry.projects.map((p) => p.repo).filter((r) => !given.has(r.toLowerCase())),
  };
}

async function main(argv) {
  const registry = JSON.parse(read(path.join(HUB_ROOT, "docs/projects.json")));
  const dirs = { [registry.hub]: HUB_ROOT };
  for (const a of argv) {
    const i = a.indexOf("=");
    if (i < 1) { console.error(`인자 형식: owner/repo=경로 (${a})`); process.exit(2); }
    dirs[a.slice(0, i).toLowerCase()] = path.resolve(a.slice(i + 1));
  }
  const lower = Object.fromEntries(Object.entries(dirs).map(([k, v]) => [k.toLowerCase(), v]));
  let fail = 0;
  const probs = targetProblems(registry, dirs);
  for (const repo of probs.unknown) {
    console.log(`\n## ${repo}\n❌ R0 등록: docs/projects.json 등록부에 없어 점검하지 못함 — docs/NEW_PROJECT.md 1장 10번대로 등록부에 넣은 뒤 다시 점검`);
    fail++;
  }
  for (const proj of registry.projects) {
    const dir = lower[proj.repo.toLowerCase()];
    console.log(`\n## ${proj.repo}${dir ? "" : " — 경로를 주지 않아 건너뜀"}`);
    if (!dir) { console.log(`❌ R0 경로: 이 저장소 경로(owner/repo=경로)를 받지 못해 점검하지 못함`); fail++; continue; }
    const a1 = appLinkCheck(proj, proj.ui && proj.role !== "hub" ? await homepageOf(proj.repo) : null);
    for (const x of [...checkProject(proj, dir, registry), ...(a1 ? [a1] : [])]) {
      if (x.level === "FAIL") fail++;
      console.log(`${x.level === "OK" ? "✅" : x.level === "WARN" ? "⚠️" : "❌"} ${x.id}: ${x.text}`);
    }
  }
  console.log(`\n${fail ? `❌ FAIL ${fail}개` : "✅ 모두 통과(WARN은 할 일)"}`);
  process.exit(fail ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
