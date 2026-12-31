#!/usr/bin/env node
// 저장소 파일 점검: 등록된 저장소의 파일만 보고 고칠 것을 글로 돌려준다(네트워크 없음). 매일 점검(health.mjs)이 부르고, 새 저장소를 붙일 때 사람이 부른다.
//   node scripts/repo-files.mjs owner/repo=<받아 둔 경로> [...]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { envViolations } from "./lib/env-vars.mjs";
import { runInterpolations, jobsOf } from "./lib/workflow.mjs";
import { screensProblem } from "./lib/screen-routes.mjs";

/** 모든 Next 앱에 있어야 하는 보안 헤더. 허브 next.config.mjs의 securityHeaders와 같음. */
export const SEC_HEADERS = ["X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Permissions-Policy"];
/** AI와 상황판이 읽는 문서. 구조 그림(figure.json)은 허브 것만 엔진이 따로 만든다. */
export const DOCS = ["CLAUDE.md", "AGENTS.md", "docs/roadmap.json"];
/** 엔진 밖에서 Claude를 부르는 워크플로에 있어야 하는 글자: 스위치와 주간 잠금, 토큰 절약 둘, 사용량 기록. */
export const AI_NEEDS = ["run: allow", "CLAUDE_CODE_PROMPT_CACHE_TTL: 5m", "--tools ", "run: spent"];

/** 없는 파일은 null, 그 밖의 읽기 오류는 던진다(부르는 쪽이 '읽기 실패'로 보임). */
const readAt = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch (e) { if (e?.code === "ENOENT") return null; throw e; } };
const list = (a, n = 4) => `${a.slice(0, n).join(", ")}${a.length > n ? " 등" : ""}`;

/** 설정표와 예시 env에만 있고 어디서도 안 읽는 이름(값은 안 봄). 설정표를 적지 않은 저장소는 볼 것이 없다. */
export function unusedEnvAt(dir) {
  const map = readAt(dir, "docs/impact-map.json");
  if (map === null) return [];
  const cfg = JSON.parse(map);
  if (!cfg.envDoc) return [];
  const ev = envViolations(dir, cfg);
  return [...new Set([...(ev.unused ?? []), ...(ev.exampleOnly ?? []).map(([n]) => n)])].filter((n) => !n.startsWith("("));
}

/**
 * @param {string} dir 받아 둔 저장소
 * @param {{ role?: string, ui?: boolean, requiredChecks?: string[] }} proj docs/projects.json의 그 저장소
 * @returns {string[]} 고칠 것마다 한 줄. 없으면 빈 목록
 */
export function fileProblems(dir, proj = {}) {
  const out = [];
  const files = execFileSync("git", ["-C", dir, "ls-files"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }).split("\n").filter(Boolean);
  const read = (f) => readAt(dir, f);

  const docs = [...DOCS, ...(proj.role === "hub" ? [] : ["docs/figure.json"])];
  const gone = docs.filter((f) => !files.includes(f));
  if (gone.length) out.push(`문서 없음: ${gone.join(", ")}`);

  const workflows = files.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)).map((f) => [f.split("/").pop(), read(f) ?? ""]);
  const raw = workflows.flatMap(([f, y]) => runInterpolations(y).map((h) => `${f} ${h.line}줄`));
  if (raw.length) out.push(`워크플로 명령에 바로 쓴 값 ${raw.length}곳 (${list(raw)}): env로 넘기고 "$이름"으로 읽기`);
  const ai = workflows.filter(([, y]) => /anthropics\/claude-code-action/.test(y)).map(([f, y]) => [f, AI_NEEDS.filter((x) => !y.includes(x)).map((x) => x.trim())]).filter(([, lacks]) => lacks.length);
  if (ai.length) out.push(`Claude를 부르는데 빠진 것이 있는 워크플로: ${ai.map(([f, lacks]) => `${f}(${lacks.join(", ")})`).join(", ")}`);
  const jobs = jobsOf(workflows.find(([f]) => f === "ci.yml")?.[1]);
  const lost = (proj.requiredChecks ?? []).filter((j) => !jobs.includes(j));
  if (lost.length) out.push(`합치기 전에 꼭 통과해야 하는 검사가 ci.yml에 없음: ${lost.join(", ")}`);

  const env = unusedEnvAt(dir);
  if (env.length) out.push(`안 쓰는 환경변수 ${env.length}개 (${list(env)}): 안 쓰면 설정표·예시와 GitHub 설정에서 지우고, 외부 서비스용이면 impact-map envExternal에 추가`);

  const next = ["next.config.ts", "next.config.mjs", "next.config.js"].find((f) => files.includes(f));
  const heads = next ? SEC_HEADERS.filter((h) => !read(next).includes(h)) : [];
  if (heads.length) out.push(`${next}에 보안 헤더 없음: ${heads.join(", ")}`);

  const screens = proj.ui ? screensProblem(files, read) : null;
  if (screens) out.push(screens);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { projects } = JSON.parse(fs.readFileSync(new URL("../docs/projects.json", import.meta.url), "utf8"));
  for (const a of process.argv.slice(2)) {
    const [repo, dir] = [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)];
    const proj = projects.find((p) => p.repo === repo);
    const found = [...(proj ? [] : ["docs/projects.json에 없음"]), ...fileProblems(dir, proj)];
    console.log(`${repo}: ${found.length ? "" : "고칠 것 없음"}${found.map((x) => `\n  - ${x}`).join("")}`);
    if (found.length) process.exitCode = 1;
  }
}
