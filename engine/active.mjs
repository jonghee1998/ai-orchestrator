// 내보내기(release.sh) 전에: 프로젝트마다 지금 도는 작업과 답이나 한도를 기다리는 작업.
//   node active.mjs <허브의 docs/projects.json> [wait]   도는 작업이 있으면 실패. wait를 붙이면 기다리는 작업이 있어도 실패
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { runName } from "./desk.mjs";
import { WORKFLOW } from "./gh.mjs";
import { LABEL, readState } from "./state.mjs";

const names = Object.values(LABEL);
/** → { run, wait }: "저장소 #번호"들. get(주소) = GitHub에서 읽은 것. */
export function active(repos, get) {
  const out = { run: [], wait: [] };
  for (const repo of repos) {
    const runs = ["queued", "in_progress"].flatMap((q) => get(`repos/${repo}/actions/workflows/${WORKFLOW.engine}/runs?status=${q}&per_page=100`).workflow_runs).flatMap((r) => runName.exec(r.display_title)?.[1] ?? []);
    out.run.push(...new Set(runs.map((n) => `${repo} #${n}`)));
    for (const i of get(`repos/${repo}/issues?state=open&per_page=100`).filter((x) => !x.pull_request && x.labels.some((l) => names.includes(l.name)))) {
      const s = readState(get(`repos/${repo}/issues/${i.number}/comments?per_page=100`), repo.split("/")[0]);
      if (s && !["done", "cancelled"].includes(s.phase) && !runs.includes(String(i.number))) out.wait.push(`${repo} #${i.number}`);
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { run, wait } = active(JSON.parse(fs.readFileSync(process.argv[2], "utf8")).projects.map((p) => p.repo), (p) => JSON.parse(execFileSync("gh", ["api", p], { encoding: "utf8", maxBuffer: 1 << 28 })));
  console.log(`도는 작업: ${run.join(", ") || "없음"}\n기다리는 작업: ${wait.join(", ") || "없음"}`);
  if (run.length || (process.argv[3] && wait.length)) { console.log("끝난 뒤에 다시 내보낸다"); process.exitCode = 1; }
}
