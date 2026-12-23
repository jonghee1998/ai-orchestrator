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

// 2.243.1: 구조 탭이 없어진 동작(작업 시간대·wait 워크플로)을 계속 적고 있었다(12-24). 스위치·건강검진 주기·통제 장치 개수·화면 확인을 코드와 대조한다.
/** readSwitches 키(lock 제외) = SWITCH_VARS 키 → 구조 탭 스위치 줄에 적는 말. 스위치를 더하면 여기와 화면 줄에도 한 줄. */
export const SWITCH_LABEL = {
  sonnet: "Sonnet",
  opus: "Opus",
  fable: "Fable",
  codex: "Codex",
  codexDev: "Codex 개발 대체",
  auto: "자동 모드",
  paused: "일시정지",
};
const controlRow = (name) => new RegExp(`\\["${name}", "([^"]*)"\\]`).exec(screen)?.[1] ?? "";

test("구조 탭 스위치 줄: 이름 = readSwitches 키에서 lock을 뺀 7개 = SWITCH_VARS", async () => {
  const { readSwitches } = await import("./orch/core.mjs");
  const keys = Object.keys(readSwitches({})).filter((k) => k !== "lock").sort();
  assert.equal(keys.length, 7);
  assert.deepEqual(Object.keys(SWITCH_LABEL).sort(), keys, "새 스위치는 SWITCH_LABEL과 화면 줄에 한 줄");
  const model = read("src/lib/orch/model.ts");
  const vars = /export const SWITCH_VARS = \{([^}]*)\}/.exec(model)?.[1] ?? "";
  assert.deepEqual([...vars.matchAll(/(\w+):\s*"ORCH_/g)].map((m) => m[1]).sort(), keys, "model.ts SWITCH_VARS 키");
  const row = controlRow("스위치");
  assert.ok(row, "'스위치' 줄이 있음");
  const names = row.split(". ")[0];   // 첫 문장: 이름 나열 (뒤는 '끄면 …' 설명)
  const listed = names.split(/\s*[·,]\s*/).map((x) => x.replace(/ ON\/OFF$/, "").trim()).filter(Boolean);
  // 2.243.2: includes로 보면 'Codex'가 'Codex 개발 대체'의 일부로 맞았다 — 이름 하나하나를 정렬해 표와 통째로 비교(빠짐·중복·모르는 이름 모두 실패)
  assert.deepEqual([...listed].sort(), Object.values(SWITCH_LABEL).sort(), "스위치 줄 이름 7개 = SWITCH_LABEL 값(빠짐·중복·모르는 이름 없음)");
  assert.ok(!screen.includes("시간대"), "작업 시간대는 엔진 2.104.0에서 없앰");
});

test("구조 탭 한도 해제 줄: 부르는 곳이 없는 wait 워크플로를 쓰지 않음", () => {
  assert.ok(!/wait가/.test(screen), "'wait가' — 대기 워크플로는 2.21.0부터 아무도 부르지 않음");
  const calls = [...fs.readdirSync(path.join(root, "scripts/orch")), "../keeper.mjs"].filter((f) => f.endsWith(".mjs") && !/\.test\./.test(f))
    .filter((f) => /wait\.yml\/dispatches/.test(fs.readFileSync(path.join(root, "scripts/orch", f), "utf8")));
  assert.deepEqual(calls, [], "엔진 코드가 wait.yml을 부르게 되면 이 시험과 화면 문장을 같이 고칠 것");
  assert.match(controlRow("한도 해제 시각"), /허브 지킴이\(scripts\/keeper\.mjs\)가 한도가 풀리는 시각에 순찰을 깨/);
});

test("구조 탭 건강검진 줄: 주기 = keeper TICK_MIN × RETRO_EVERY, tickActions가 health.yml을 부름", async () => {
  const { TICK_MIN, RETRO_EVERY, tickActions } = await import("./keeper.mjs");
  const minutes = TICK_MIN * RETRO_EVERY;
  assert.equal(minutes % 60, 0, "시간 단위로 떨어지지 않으면 화면 문구를 다시 정할 것");
  assert.ok(tickActions(RETRO_EVERY, ["o/r"]).some((a) => a.kind === "workflow" && a.file === "health.yml"), "RETRO_EVERY번째 깨우기가 health.yml을 부름");
  const line = /\["매일 08:29", "([^"]*)"\]/.exec(screen)?.[1] ?? "";
  assert.ok(line.includes(`${minutes / 60}시간마다`), `건강검진 줄에 '${minutes / 60}시간마다'`);
  assert.match(line, /지킴이가 \d+시간마다 부르고 매일 08:29 cron은 받침/);
  assert.ok(!line.includes("20분마다") && !line.includes("예약 작업"));
});

test("구조 탭 통제 장치: 제목의 개수 단어 = CONTROLS 실제 줄 수", () => {
  const WORDS = { 아홉: 9, 열: 10, 열한: 11, 열두: 12, 여덟: 8 };
  const body = /const CONTROLS: \[string, string\]\[\] = \[([\s\S]*?)\n\];/.exec(screen)?.[1] ?? "";
  const rows = (body.match(/^\s*\["/gm) ?? []).length;
  const word = /title="사고를 막는 (\S+) 가지 안전장치"/.exec(screen)?.[1];
  assert.ok(word && WORDS[word], `제목 개수 단어 '${word}'`);
  assert.equal(WORDS[word], rows, `제목 '${word} 가지'와 CONTROLS ${rows}줄`);
  assert.equal(rows, 10);
});

test("구조 탭: 화면 변경 계획의 사진 확인(orch:screen-ok) 문장이 있음", () => {
  const row = controlRow("화면 확인");
  assert.ok(row.includes("orch:screen-ok"), "통제 장치 '화면 확인' 줄에 orch:screen-ok");
  assert.ok(row.includes("전후 사진"), "계획 Issue의 전후 사진");
  assert.ok(row.includes("사진이 전과 똑같으면 생략"), "전후 사진이 같으면 생략(엔진 2.217.0)");
  assert.equal([...screen.matchAll(/화면이 바뀐 계획은 사진 확인/g)].length, 3, "KPI·반영 단계·자동 모드 줄");
  assert.ok(svg("LAYER3_SVG").includes("화면 변경은 사진 확인"), "3층 그림");
});

// 2.243.2: 구조 탭의 나머지 문장도 엔진과 대조(독립 검수 지적 — 없어진 보조 에이전트·배포·PM 대리·계획 미리 쓰기).
const eccFiles = () => JSON.parse(read("ecc/ecc.lock.json")).files;
const toolRow = (name) => new RegExp(`name: "${name}"[\\s\\S]*?files: "([^"]*)"`).exec(screen)?.[0] ?? "";

test("구조 탭 ECC 카드: 개수 = ecc.lock.json files, 없어진 에이전트 이름 금지", () => {
  const card = toolRow("ECC \\(Everything Claude Code\\)");
  assert.ok(card, "ECC 카드가 있음");
  assert.ok(card.includes(`(2.2.3, ${eccFiles().length}개)`), `ecc.lock.json files ${eccFiles().length}개`);
  const agents = eccFiles().filter((f) => f.dest.startsWith(".claude/agents/")).map((f) => path.basename(f.dest, ".md")).sort();
  assert.deepEqual(fs.readdirSync(path.join(root, ".claude/agents")).map((f) => f.replace(/\.md$/, "")).sort(), agents, "남은 에이전트 = lock의 에이전트");
  for (const gone of ["code-reviewer", "security-reviewer", "typescript-reviewer", "react-reviewer", "planner", "architect", "code · security"]) {
    const re = new RegExp(`(?<![\\w-])${gone}(?![\\w-])`);   // 'architect'가 'ArchitectureScreen'에 걸리지 않게
    assert.ok(!re.test(screen), `화면에 없어진 에이전트 '${gone}'`);
    assert.ok(!re.test(diagrams), `그림에 없어진 에이전트 '${gone}'`);
  }
  for (const a of agents) assert.ok(card.includes(a), `남은 에이전트 '${a}'가 카드에`);
  assert.ok(card.includes("쓴 도구는 PR과 완공 보고서에 기록"));
  assert.match(read("scripts/orch/plan-review.mjs"), /planner·architect 보조 에이전트 안내 제거/, "엔진이 제거를 적고 있음");
  assert.match(screen, /최대 3라운드, 승인하면 멈춤\. Codex를 못 쓰면 Opus가 대신"/);
});

test("구조 탭 운영 배포: 화면 변경은 바로 (deploy.yml screen-changed)", () => {
  assert.match(read(".github/workflows/deploy.yml"), /\[ "\$screen" = "true" \]/, "deploy.yml이 화면 변경이면 바로 배포");
  assert.match(/\["10건마다", "([^"]*)"\]/.exec(screen)?.[1] ?? "", /화면 변경은 바로/);
  const stage = /name: "반영 · 배포"[^\n]*/.exec(screen)?.[0] ?? "";
  assert.equal([...stage.matchAll(/화면 변경은 바로/g)].length, 2, "반영·배포 줄: 산출물·통제");
  assert.ok(svg("LAYER3_SVG").includes("화면 변경은 바로"), "3층 그림");
  assert.ok(svg("DEPLOY_SVG").includes("화면 변경은 바로"), "배포 그림");
});

test("구조 탭 멈춤 진단: Codex를 못 쓰면 Opus가 같은 자리 (pm-unblock)", () => {
  assert.match(read("scripts/orch/pm-unblock.mjs"), /if \(!codex && !opus\) return \{ skip: true/, "Codex·Opus 모두 꺼졌을 때만 건너뜀");
  assert.match(read(".github/workflows/engine-pm-unblock.yml"), /Claude \(Opus\) takes the same PM seat/);
  for (const row of [/\["멈추면 바로", "([^"]*)"\]/, /\["멈춤 해제", "([^"]*)"\]/]) {
    const t = row.exec(screen)?.[1] ?? "";
    assert.ok(t.includes("Codex를 못 쓰면 Opus가 대신"), `${row} 줄에 Opus 대신`);
    assert.ok(!t.includes("Codex 켜짐"), "2.14.0 이전 조건 'Codex 켜짐' 금지");
  }
});

test("구조 탭 자동 계획 상한: 미리 쓰기·사람 판단 대기 예외 (plan-next)", () => {
  const planNext = read("scripts/orch/plan-next.mjs");
  assert.match(planNext, /nearlyDone/, "끝나는 중인 계획 하나면 미리 씀");
  assert.match(planNext, /state\(i\) === "parked"/, "사람 판단 대기 run은 막지 않음");
  const t = /\["자동 계획 상한", "([^"]*)"\]/.exec(screen)?.[1] ?? "";
  assert.ok(t.includes(`하루 ${DEFAULT_DAILY_CAP}개`));
  assert.ok(/끝나는 중인 계획 하나뿐이면 다음 계획을 미리 쓰/.test(t), "미리 쓰기 예외");
  assert.ok(t.includes("사람 판단 대기 run은 막지 않음"), "사람 판단 대기 예외");
});

test("구조 탭: 화면 테스트(run.mjs) 기대 문구가 화면 소스에 있음", () => {
  const line = read("scripts/screens/run.mjs").split("\n").find((l) => l.includes('"자동으로 풀 수 있으면"')) ?? "";
  const texts = [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((x) => x !== "getByText");
  assert.ok(texts.length >= 10, line);
  for (const x of texts) assert.ok(screen.includes(x) || diagrams.includes(x), `run.mjs가 기다리는 '${x}'가 구조 탭 소스에 없음`);
});

test("ui.tsx에 안 쓰는 배지 컴포넌트가 없음", () => {
  const gone = ["ConnectionBadge", "TaskStatusBadge", "ProjectStatusBadge", "UnknownTag"];
  for (const f of ["src/components/ui.tsx", "DESIGN.md"]) for (const n of gone) assert.ok(!read(f).includes(n), `${f}에 ${n}`);
});

test("구조 탭에 옛 순찰 문구가 없음 — 화면 테스트(scripts/screens/run.mjs)와 같은 기준을 npm test에서 먼저 봄 (2.89.2)", () => {
  const src = fs.readFileSync(path.join(root, "src/components/workspace/ArchitectureScreen.tsx"), "utf8");
  const screens = fs.readFileSync(path.join(root, "scripts/screens/run.mjs"), "utf8");
  for (const old of ["20분마다", "예약 작업"]) {
    assert.ok(screens.includes(`getByText("${old}"`), `화면 테스트가 '${old}'를 더는 보지 않으면 이 목록도 고칠 것`);
    assert.ok(!src.includes(old), `구조 탭에 옛 문구 '${old}'`);
  }
});
