// 내보내기(release.sh) 전에: 프로젝트마다 지금 도는 작업과 쉬는 작업.
//   node active.mjs <허브의 docs/projects.json> [wait]   도는 작업이 있으면 실패. wait를 붙이면 쉬는 작업이 있어도 실패
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { LABEL, idle, readState } from "./state.mjs";

/**
 * → { run, wait }: "저장소 #번호"들. all(주소) = GitHub 목록을 끝까지 읽은 것.
 * 카드의 상태만 본다: 쉬기 시작한 때가 적힌 것(idle)만 쉬는 것이고, 안 끝난 나머지는 도는 것이다. 실행 목록은 안 본다(앞 자리가 끝나고 다음 실행이 보이기 전에는 비어 있다).
 */
export function active(repos, all) {
  const out = { run: [], wait: [] };
  for (const repo of repos) {
    const open = new Set(Object.values(LABEL).flatMap((l) => all(`repos/${repo}/issues?state=open&labels=${encodeURIComponent(l)}`)).filter((i) => !i.pull_request).map((i) => i.number));
    for (const n of open) {
      const s = readState(all(`repos/${repo}/issues/${n}/comments?`), repo.split("/")[0]);
      if (s && !["done", "cancelled"].includes(s.phase)) out[idle(s) ? "wait" : "run"].push(`${repo} #${n}`);
    }
  }
  return out;
}

const pages = (p, page = 1) => {
  const list = JSON.parse(execFileSync("gh", ["api", `${p}&per_page=100&page=${page}`], { encoding: "utf8", maxBuffer: 1 << 28 }));
  return list.length < 100 ? list : [...list, ...pages(p, page + 1)];
};
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { run, wait } = active(JSON.parse(fs.readFileSync(process.argv[2], "utf8")).projects.map((p) => p.repo), pages);
  console.log(`도는 작업: ${run.join(", ") || "없음"}\n쉬는 작업: ${wait.join(", ") || "없음"}`);
  if (run.length || (process.argv[3] && wait.length)) { console.log("끝난 뒤에 다시 내보낸다"); process.exitCode = 1; }
}
