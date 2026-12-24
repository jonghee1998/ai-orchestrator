#!/usr/bin/env node
// 허브 엔진 호출 파일을 프로젝트 checkout에 쓴다 (엔진 2.16.0 — ORCH_MANUAL 11장 3번, NEW_PROJECT 1장 2번).
//   node scripts/sync-engine.mjs <프로젝트 경로> [--ui] [--canary]
// 쓰기: 엔진 호출 파일(docs/projects.json engine.workflows) — 허브 호출 파일에서 uses를 허브의 engine-<이름>.yml@engine-stable로 바꾼 것.
//       --canary(엔진 시험장)면 @engine-canary이고 정기 실행(schedule)을 빼며, 허브 전용 usage.yml이 있으면 지운다.
//       등록부(docs/projects.json)에서 ui:true이거나 --ui면 디자인 스킬(.claude/skills/impeccable)을 복사.
//       (2.24.0) 공통 도구(engine.commonTools — 검증·TDD 스킬, 빌드 오류 보조 에이전트)를 모든 프로젝트에 복사.
//       바뀐 게 있으면 docs/PM_HANDOFF.md '현재 상태' 끝에 날짜·엔진 버전 한 줄을 넣는다(CI doc-sync가 워크플로 변경에 문서 갱신을 요구).
// 지우기: 옛 방식 엔진 복사본 scripts/orch/ — 엔진 본문은 허브에만 있다.
// 건드리지 않음: ci.yml·package.json·엔진 밖 워크플로·문서 — scripts/orch를 부르는 곳은 목록으로 알려 주니 손으로 바꾼다.
// 커밋·푸시는 하지 않는다. 끝나면 그 저장소에서 브랜치 → PR(보호 경로라 PM이 올림), 그다음 check-projects.mjs.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectCaller, OLD_ENGINE_RE } from "./engine-callers.mjs";
import { engineVersion } from "./orch/changes.mjs";   // 2.196.0 엔진 버전은 docs/changes 기록에서
import { kstDate } from "./orch/iso-time.mjs";   // 2.159.0 한국 날짜 한 곳

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reg = JSON.parse(fs.readFileSync(path.join(HUB, "docs/projects.json"), "utf8"));
const eng = reg.engine;
const dest = process.argv[2];
const canary = process.argv.includes("--canary");
if (!dest || !fs.existsSync(dest)) { console.error("사용: node scripts/sync-engine.mjs <프로젝트 경로> [--ui] [--canary]"); process.exit(2); }
const ref = canary ? eng.canaryRef : eng.stableRef;

const wfDir = path.join(dest, ".github/workflows");
fs.mkdirSync(wfDir, { recursive: true });
for (const f of eng.workflows) {
  const text = projectCaller(fs.readFileSync(path.join(HUB, ".github/workflows", f), "utf8"), { hub: reg.hub, ref, noSchedule: canary });
  fs.writeFileSync(path.join(wfDir, f), text);
}
console.log(`엔진 호출 파일 ${eng.workflows.length}개 (@${ref}${canary ? ", 정기 실행 없음" : ""})`);
for (const f of fs.readdirSync(wfDir).filter((f) => f.startsWith("engine-"))) {
  fs.rmSync(path.join(wfDir, f));
  console.log(`지움 .github/workflows/${f} (엔진 본문은 허브에만)`);
}
if (canary && fs.existsSync(path.join(wfDir, "usage.yml"))) { fs.rmSync(path.join(wfDir, "usage.yml")); console.log("지움 .github/workflows/usage.yml (시험장은 정기 실행 없음)"); }
if (fs.existsSync(path.join(dest, eng.dir))) { fs.rmSync(path.join(dest, eng.dir), { recursive: true, force: true }); console.log(`지움 ${eng.dir}/ (옛 방식 엔진 복사본)`); }

// 저장소 이름: git remote(origin)의 owner/repo → 등록부에서 ui 여부를 찾는다.
let repo = "";
try { repo = (execFileSync("git", ["-C", dest, "remote", "get-url", "origin"], { encoding: "utf8" }).match(/github\.com[/:]([^/]+\/[^/.\s]+)/) ?? [])[1] ?? ""; } catch { /* git 아님 */ }
const proj = reg.projects.find((p) => p.repo.toLowerCase() === repo.toLowerCase());
if (!proj && !canary) console.log(`⚠️ 등록부(docs/projects.json)에 ${repo || "이 경로"}가 없음 — 먼저 등록하세요(NEW_PROJECT 1장 10번).`);
if (process.argv.includes("--ui") || proj?.ui) {
  const src = path.join(HUB, eng.designSkill), dst = path.join(dest, eng.designSkill);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
  console.log(`복사 ${eng.designSkill}/`);
}

// 2.24.0: 공통 도구 — 모든 프로젝트가 같은 스킬·보조 에이전트를 갖는다(엔진이 스텝마다 쓸 도구를 정하고 사용을 확인).
for (const t of eng.commonTools ?? []) {
  const src = path.join(HUB, t), dst = path.join(dest, t);
  if (!fs.existsSync(src)) { console.log(`⚠️ 허브에 공통 도구 ${t} 없음`); continue; }
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
  console.log(`복사 ${t}`);
}

// 바뀐 것을 인수인계에 한 줄로(같은 날·같은 버전이면 다시 넣지 않음).
const ver = engineVersion(HUB);
try {
  const changed = execFileSync("git", ["-C", dest, "status", "--porcelain", "--", ".github/workflows", ".claude", eng.dir], { encoding: "utf8" }).split("\n").filter(Boolean);
  const hp = path.join(dest, "docs/PM_HANDOFF.md");
  if (changed.length && fs.existsSync(hp)) {
    const day = kstDate(Date.now());
    const mark = `엔진 ${ver} 호출 파일·공통 도구 맞춤`;
    const text = fs.readFileSync(hp, "utf8");
    if (!text.includes(`${day}: ${mark}`)) {
      const what = [...new Set(changed.map((l) => l.slice(3).replace(/^(\.claude\/(?:skills|agents)\/[^/]+).*/, "$1").replace(/^\.github\/workflows\//, "")))].slice(0, 8).join(", ");
      const line = `- ${day}: ${mark}(허브 \`sync-engine\`): ${what}. 엔진 본문은 허브 @${ref}.`;
      const lines = text.split("\n");
      const h = lines.findIndex((l) => l.startsWith("## 현재 상태"));
      let at = h < 0 ? lines.length : lines.findIndex((l, i) => i > h && l.startsWith("## "));
      if (at < 0) at = lines.length;
      while (at > 0 && lines[at - 1].trim() === "") at--;
      lines.splice(at, 0, line);
      fs.writeFileSync(hp, lines.join("\n"));
      console.log(`인수인계 한 줄 추가 docs/PM_HANDOFF.md`);
    }
  }
} catch { /* git 아님 */ }

// scripts/orch를 아직 부르는 곳 — 허브 엔진 액션으로 바꿔야 한다.
const users = [];
for (const f of [...fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`), "package.json"]) {
  const p = path.join(dest, f);
  if (!fs.existsSync(p)) continue;
  fs.readFileSync(p, "utf8").split("\n").forEach((l, i) => { if (OLD_ENGINE_RE.test(l)) users.push(`${f}:${i + 1}  ${l.trim().slice(0, 120)}`); });
}
if (users.length) {
  console.log(`\n⚠️ 지운 ${eng.dir}/를 아직 부르는 줄 ${users.length}개 — 손으로 바꾸세요:\n  ${users.join("\n  ")}`);
  console.log(`  워크플로: 그 단계 앞에  - uses: ${reg.hub}/${eng.action}@${ref}  를 넣고 경로를 node "$RUNNER_TEMP/orch/X.mjs" 로.`);
  console.log(`  package.json: scripts/orch/*.test.mjs 를 test 명령에서 뺌(엔진 테스트는 허브 CI가 돌림).`);
}
console.log(`\n엔진 ${ver} (허브 main) — 프로젝트는 ${ref}가 가리키는 엔진을 씁니다. 이제 check-projects.mjs로 확인하고 PR을 여세요.`);
