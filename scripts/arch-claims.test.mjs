import "./orch/test-env.mjs";   // 2.186.0: node --test로 이 파일만 돌려도 바깥 ORCH_* 값(엔진 러너가 넣음)을 지우고 시작 — npm test의 --import와 같음
// 2.78.0: 허브 구조 탭 그림·표에 적힌 숫자와 이름이 실제 코드와 맞는지 확인한다.
// 다른 프로젝트는 doc-sync '구조 지도'(2.33.0)가 architecture.json을 지키지만, 허브는 구조 그림을 화면 코드에 직접
// 넣어(archDiagrams.ts·ArchitectureScreen.tsx) 아무도 지키지 않았다. 엔진 숫자(감사·수정 횟수, 하루 계획 수, 스텝 수,
// 배포 주기)나 환경변수가 바뀌면 이 테스트가 깨져 그림도 같이 고치게 한다(재발 방지).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_MAX_RETRIES, MAX_STEPS, ESCALATE_AFTER, MODEL_HEAVY, MODEL_LIGHT, MODEL_FABLE } from "./orch/core.mjs";
import { POLICY } from "./orch/models.mjs";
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
  assert.equal(readsEnv('echo "$ORCH_AUTO"', "ORCH_AUTO"), true);
  assert.equal(readsEnv("        ORCH_AUTO: x", "ORCH_AUTO"), true);
  assert.equal(readsEnv('const x = env["CODEX_AUTH_KEY"]', "CODEX_AUTH_KEY"), true);
  assert.equal(readsEnv('["BOT_PAT", "PR·라벨 작업을 하는 토큰"]', "BOT_PAT"), false);
  assert.equal(readsEnv("설정 화면의 ORCH_AUTO 스위치", "ORCH_AUTO"), false);
  assert.equal(readsEnv("process.env.BOT_PAT_OLD", "BOT_PAT"), false);
});

test("diagramEnvNames: 묶음 이름을 펼친다", () => {
  const s = '<text font-family="ui-monospace">ORCH_SONNET · OPUS · CODEX</text><text font-family="ui-monospace">BOT_PAT</text>';
  assert.deepEqual(diagramEnvNames(s), ["ORCH_SONNET", "ORCH_OPUS", "ORCH_CODEX", "BOT_PAT"]);
});

// 2.89.0: 구조 탭의 'AI 역할' 표가 12-05(2.10.0) 뒤로 그대로라 모델 정책과 어긋났다(사용자 12-12 "구조 탭 지금 고쳐").
// 역할·모델·주기·필수 검사가 코드에서 바뀌면 여기서 깨져 표도 같이 고치게 한다(재발 방지).
/** models.mjs POLICY 역할 → 구조 탭 표에 적는 말. 역할을 더하면 여기에도 한 줄(아래 테스트가 빠짐을 잡음). */
export const ROLE_LABEL = {
  "plan-write": "다음 계획 작성",
  "plan-audit": "계획 감사",
  "step-review": "검수",
  "plan-revise": "계획 고치기",
  "idea-review": "아이디어 의견",
  "pm-unblock": "멈춤 진단",
  "pm-merge": "PM PR 검수",
  "retro": "주간 회고",
};
const roleRow = (who) => new RegExp(`\\{ who: "${who}", does: "([^"]*)"`).exec(screen)?.[1] ?? "";

test("구조 탭 AI 역할: models.mjs 역할마다 정책 모델(Sonnet·Opus) 줄에 적혀 있고 다른 모델 줄엔 없다", () => {
  assert.deepEqual(Object.keys(ROLE_LABEL).sort(), Object.keys(POLICY).sort(), "새 역할은 ROLE_LABEL에 표 문구를 더함");
  const rows = { [MODEL_LIGHT]: roleRow("Claude Sonnet"), [MODEL_HEAVY]: roleRow("Claude Opus") };
  assert.ok(rows[MODEL_LIGHT] && rows[MODEL_HEAVY], "Sonnet·Opus 줄이 있음");
  for (const [role, p] of Object.entries(POLICY)) {
    assert.ok(rows[p.model]?.includes(ROLE_LABEL[role]), `${role}(${p.model}) → '${ROLE_LABEL[role]}'가 ${p.model} 줄에`);
    for (const [m, row] of Object.entries(rows)) if (m !== p.model) assert.ok(!row.includes(ROLE_LABEL[role]), `${role}이 ${m} 줄에도 있음`);
  }
  assert.match(rows[MODEL_LIGHT], /일반 구현 \(기본/, "자동 구현 기본은 Sonnet(core.pickModel)");
  assert.match(rows[MODEL_HEAVY], /위험 작업 구현/);
});

test("구조 탭: Opus 승격 횟수 = ESCALATE_AFTER, Fable 줄은 MODEL_FABLE이 있을 때만", () => {
  const n = nums(screen, /(\d+)회 실패(?:하면| 시) (?:Opus|승격)/g);
  assert.ok(n.length >= 3, "역할·흐름·재시도 세 곳");
  for (const x of n) assert.equal(x, ESCALATE_AFTER);
  assert.equal(Boolean(roleRow("Claude Fable")), Boolean(MODEL_FABLE));
  assert.match(screen, /\["스위치", "Sonnet · Opus · Fable · Codex/);
});

test("구조 탭: 필수 검사 = docs/projects.json requiredChecks", () => {
  const reg = JSON.parse(read("docs/projects.json"));
  const line = /\["필수 검사", "([^"]*)"\]/.exec(screen)?.[1] ?? "";
  const shown = Object.fromEntries(line.split(" / ").map((x) => x.split(": ")).map(([r, c]) => [r, c.split(" · ")]));
  const want = Object.fromEntries(reg.projects.filter((p) => p.repo !== reg.engine?.canaryRepo).map((p) => [p.repo.split("/")[1], p.requiredChecks]));
  assert.deepEqual(shown, want);
});

test("구조 탭: 주기 = 워크플로 cron, 화면 폭 = screens 시험 폭", () => {
  const cron = (f) => /cron:\s*"([^"]+)"/.exec(read(`.github/workflows/${f}`))?.[1];
  assert.equal(cron("orchestrator.yml"), "7,27,47 * * * *");
  assert.match(screen, /"매시 7·27·47분"/);
  assert.equal(cron("health.yml"), "29 23 * * *");
  assert.match(screen, /"매일 08:29"/);
  assert.equal(cron("codex-keepalive.yml"), "17 3 * * 1,4");
  assert.match(screen, /"월·목 12:17"/);
  const widths = /const WIDTHS = \[([^\]]+)\]/.exec(read("scripts/screens/run.mjs"))?.[1].split(",").map((x) => x.trim()).join(" · ");
  assert.ok(screen.includes(`폰 폭 ${widths}px`), widths);
});

test("구조 탭에 옛 순찰 문구가 없음 — 화면 테스트(scripts/screens/run.mjs)와 같은 기준을 npm test에서 먼저 봄 (2.89.2)", () => {
  const src = fs.readFileSync(path.join(root, "src/components/workspace/ArchitectureScreen.tsx"), "utf8");
  const screens = fs.readFileSync(path.join(root, "scripts/screens/run.mjs"), "utf8");
  for (const old of ["20분마다", "예약 작업"]) {
    assert.ok(screens.includes(`getByText("${old}"`), `화면 테스트가 '${old}'를 더는 보지 않으면 이 목록도 고칠 것`);
    assert.ok(!src.includes(old), `구조 탭에 옛 문구 '${old}'`);
  }
});
