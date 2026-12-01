#!/usr/bin/env node
// 허브 엔진을 프로젝트 checkout에 그대로 복사한다 (ORCH_MANUAL 11장 3번, NEW_PROJECT 1장 2번).
//   node scripts/sync-engine.mjs <프로젝트 경로> [--ui]
// 복사: scripts/orch/ 전체(허브에 없는 파일은 지움), 공통 엔진 워크플로(docs/projects.json engine.workflows),
//       등록부(docs/projects.json)에서 ui:true이거나 --ui면 디자인 스킬(.claude/skills/impeccable).
// 건드리지 않음: ci.yml, 엔진 밖 워크플로, 허브 전용 워크플로, 문서(impact-map.json 등) — 프로젝트별 예외 보존.
// 커밋·푸시는 하지 않는다. 끝나면 그 저장소에서 브랜치 → PR(보호 경로라 PM이 올림).
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reg = JSON.parse(fs.readFileSync(path.join(HUB, "docs/projects.json"), "utf8"));
const dest = process.argv[2];
if (!dest || !fs.existsSync(dest)) { console.error("사용: node scripts/sync-engine.mjs <프로젝트 경로> [--ui]"); process.exit(2); }

function mirror(rel) {
  const src = path.join(HUB, rel), dst = path.join(dest, rel);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
  console.log(`복사 ${rel}/`);
}
mirror(reg.engine.dir);
for (const f of reg.engine.workflows) {
  fs.mkdirSync(path.join(dest, ".github/workflows"), { recursive: true });
  fs.copyFileSync(path.join(HUB, ".github/workflows", f), path.join(dest, ".github/workflows", f));
}
console.log(`복사 엔진 워크플로 ${reg.engine.workflows.length}개`);
// 저장소 이름: git remote(origin)의 owner/repo → 등록부에서 ui 여부를 찾는다.
let repo = "";
try { repo = (execFileSync("git", ["-C", dest, "remote", "get-url", "origin"], { encoding: "utf8" }).match(/github\.com[/:]([^/]+\/[^/.\s]+)/) ?? [])[1] ?? ""; } catch { /* git 아님 */ }
const proj = reg.projects.find((p) => p.repo.toLowerCase() === repo.toLowerCase());
if (!proj) console.log(`⚠️ 등록부(docs/projects.json)에 ${repo || "이 경로"}가 없음 — 먼저 등록하세요(NEW_PROJECT 1장 10번).`);
if (process.argv.includes("--ui") || proj?.ui) mirror(reg.engine.designSkill);
console.log(`엔진 ${fs.readFileSync(path.join(HUB, reg.engine.dir, "VERSION"), "utf8").trim()} — 이제 check-projects.mjs로 확인하고 PR을 여세요.`);
