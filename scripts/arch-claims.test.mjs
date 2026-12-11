// 2.78.0: 허브 구조 탭 그림·표에 적힌 숫자와 이름이 실제 코드와 맞는지 확인한다.
// 다른 프로젝트는 doc-sync '구조 지도'(2.33.0)가 architecture.json을 지키지만, 허브는 구조 그림을 화면 코드에 직접
// 넣어(archDiagrams.ts·ArchitectureScreen.tsx) 아무도 지키지 않았다. 엔진 숫자(감사·수정 횟수, 하루 계획 수, 스텝 수,
// 배포 주기)나 환경변수가 바뀌면 이 테스트가 깨져 그림도 같이 고치게 한다(재발 방지).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_MAX_RETRIES, MAX_STEPS } from "./orch/core.mjs";
import { MAX_ROUNDS } from "./orch/plan-review.mjs";
import { DEFAULT_DAILY_CAP } from "./orch/plan-next.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const DIAGRAMS = "src/components/workspace/archDiagrams.ts";
const SCREEN = "src/components/workspace/ArchitectureScreen.tsx";
const diagrams = read(DIAGRAMS);
const screen = read(SCREEN);
const svg = (name) => diagrams.split(`export const ${name} = `)[1]?.split("\nexport const ")[0] ?? "";
const nums = (text, re) => [...text.matchAll(re)].map((m) => Number(m[1]));

export function deployEvery() {
  const m = /EVERY:\s*\$\{\{\s*vars\.ORCH_DEPLOY_EVERY\s*\|\|\s*'(\d+)'\s*\}\}/.exec(read(".github/workflows/deploy.yml"));
  return m ? Number(m[1]) : null;
}

/** DEPLOY_SVG에 글자(고정폭)로 적힌 환경변수 이름. 'ORCH_SONNET · OPUS · CODEX'는 ORCH_SONNET·ORCH_OPUS·ORCH_CODEX. */
export function diagramEnvNames(deploySvg) {
  const out = [];
  for (const m of deploySvg.matchAll(/monospace[^>]*>([^<]+)</g)) {
    const parts = m[1].split(/\s*·\s*/);
    const prefix = /^([A-Z]+_)/.exec(parts[0])?.[1] ?? "";
    parts.forEach((p, i) => out.push(i > 0 && !p.includes("_") ? prefix + p : p));
  }
  return out;
}

test("구조 그림: 계획 감사 최대 횟수 = plan-review MAX_ROUNDS", () => {
  const audit = nums(svg("LAYER2_SVG"), />최대<\/text><text[^>]*>(\d+)회</g);
  assert.deepEqual(audit, [MAX_ROUNDS], "2층 그림 '계획 감사' 옆 '최대 N회'");
  assert.match(screen, new RegExp(`"감사 · 시작"[^\\n]*최대 ${MAX_ROUNDS}회`));
});

test("구조 그림: 자동 수정 최대 횟수 = DEFAULT_MAX_RETRIES", () => {
  assert.deepEqual(nums(svg("LAYER3_SVG"), /자동 수정<\/text><text[^>]*>최대 (\d+)회</g), [DEFAULT_MAX_RETRIES]);
  assert.deepEqual(nums(svg("LAYER3_SVG"), />(\d+)회 초과</g), [DEFAULT_MAX_RETRIES]);
  const screenFix = nums(screen, /최대 (\d+)회 자동 수정/g);
  assert.ok(screenFix.length >= 2, "표 두 곳(스텝 실행·재시도)");
  for (const n of screenFix) assert.equal(n, DEFAULT_MAX_RETRIES);
});

test("구조 그림: 하루 자동 계획 수·스텝 수 = 엔진 상수", () => {
  assert.deepEqual(nums(svg("LAYER2_SVG"), /하루 자동 계획 최대 (\d+)개/g), [DEFAULT_DAILY_CAP]);
  assert.deepEqual(nums(svg("LAYER3_SVG"), /최대 (\d+)개 반복/g), [MAX_STEPS]);
});

test("구조 그림: 배포 주기 = deploy.yml 기본값", () => {
  const every = deployEvery();
  assert.ok(every, "deploy.yml에서 ORCH_DEPLOY_EVERY 기본값을 읽음");
  const all = [...nums(diagrams, /(\d+)건마다/g), ...nums(screen, /(\d+)건마다/g)];
  assert.ok(all.length >= 4);
  for (const n of all) assert.equal(n, every);
});

/** 설명 글·픽스처가 아니라 실제로 값을 읽거나 넘기는 자리: process.env.X·env.X·vars.X·secrets.X·$X·${X}·YAML 키 `X:`·env["X"]. */
export function readsEnv(text, name) {
  const n = name.replace(/[^A-Z0-9_]/g, "");
  return new RegExp(`(?:\\benv\\.|\\bvars\\.|\\bsecrets\\.|\\$\\{?|env\\[\\s*["'])${n}\\b|^\\s*${n}:`, "m").test(text);
}
// 근거에서 빼는 파일: 그림·화면 설명 글(같은 이름을 글로 적어 둠), 패치노트, 화면 픽스처, 테스트.
const NOT_EVIDENCE = new Set([DIAGRAMS, SCREEN, "src/lib/patchnotes.ts", "scripts/screens/fixtures.mjs"]);

test("구조 그림: 배포·비밀값 그림의 환경변수는 모두 실제 코드·워크플로가 읽는다", () => {
  const names = diagramEnvNames(svg("DEPLOY_SVG"));
  assert.ok(names.length >= 14, names.join(","));
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!["node_modules", ".next", ".test-build"].includes(e.name)) walk(p); }
      else if (/\.(ts|tsx|mjs|yml)$/.test(e.name) && !NOT_EVIDENCE.has(p) && !/\.test\./.test(e.name)) files.push(read(p));
    }
  };
  for (const d of ["src", "scripts", ".github/workflows"]) walk(d);
  const used = files.join("\n");
  const missing = names.filter((n) => !readsEnv(used, n));
  assert.deepEqual(missing, [], "그림에만 남은 이름 — 그림에서 빼거나 코드에 다시 연결");
});

test("readsEnv: 설정 참조만 사용으로 본다(설명 글 속 이름은 아님)", () => {
  assert.equal(readsEnv("const t = process.env.BOT_PAT;", "BOT_PAT"), true);
  assert.equal(readsEnv("token: ${{ secrets.BOT_PAT }}", "BOT_PAT"), true);
  assert.equal(readsEnv("if: vars.ORCH_PAUSED == 'on'", "ORCH_PAUSED"), true);
  assert.equal(readsEnv('echo "$ORCH_WINDOW"', "ORCH_WINDOW"), true);
  assert.equal(readsEnv("        ORCH_WINDOW: x", "ORCH_WINDOW"), true);
  assert.equal(readsEnv('const x = env["CODEX_AUTH_KEY"]', "CODEX_AUTH_KEY"), true);
  assert.equal(readsEnv('["BOT_PAT", "PR·라벨 작업을 하는 토큰"]', "BOT_PAT"), false);
  assert.equal(readsEnv("설정 화면의 ORCH_WINDOW 스위치", "ORCH_WINDOW"), false);
  assert.equal(readsEnv("process.env.BOT_PAT_OLD", "BOT_PAT"), false);
});

test("diagramEnvNames: 묶음 이름을 펼친다", () => {
  const s = '<text font-family="ui-monospace">ORCH_SONNET · OPUS · CODEX</text><text font-family="ui-monospace">BOT_PAT</text>';
  assert.deepEqual(diagramEnvNames(s), ["ORCH_SONNET", "ORCH_OPUS", "ORCH_CODEX", "BOT_PAT"]);
});
