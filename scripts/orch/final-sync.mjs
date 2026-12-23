// final-sync.yml helpers.
//   node final-sync.mjs resolve <file...>   → resolve allowed conflicts in place (exit 1 if not safe)
//   node final-sync.mjs diff3                → exit 0: this engine resolves diff3 markers (2.81.0)
//   node final-sync.mjs report               → one PR comment with the result marker (GITHUB_TOKEN, PR, HEAD, OK, FILES, RUN_URL)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as C from "./core.mjs";
import { resolveConflicts } from "./changes.mjs";
import { client } from "./github.mjs";

const [cmd, ...args] = process.argv.slice(2);
const env = process.env;

if (cmd === "resolve") {
  // 2.196.0: 같은 번호의 변경 기록(docs/changes) 충돌은 main 것을 두고 우리 기록을 다음 번호로 옮긴다(새 파일은 여기서 git add).
  const r = resolveConflicts(args, { resolver: C.autoResolver, read: (f) => fs.readFileSync(f, "utf8") });
  if (!r.ok) { console.error(`${r.why}: ${r.file}`); process.exit(1); }
  for (const w of r.writes) { fs.mkdirSync(path.dirname(w.file), { recursive: true }); fs.writeFileSync(w.file, w.text); }
  if (r.added.length) execFileSync("git", ["add", "--", ...r.added], { stdio: "inherit" });
} else if (cmd === "diff3") {
  // 2.81.0: engine-final-sync.yml asks this before merging; older engines exit 2 here → the yml keeps the default style.
  process.exit(0);
} else if (cmd === "report") {
  const ok = env.OK === "true";
  const files = (env.FILES ?? "").split(/\s+/).filter(Boolean).slice(0, 20);
  const body = [
    C.finalSyncMarker({ head: env.HEAD, ok, files }),
    ok
      ? `🔀 main을 합쳐 충돌을 자동으로 정리했습니다${files.length ? ` (${files.join(", ")})` : ""}. CI를 다시 확인합니다.`
      : `⚠️ main과의 충돌을 자동으로 정리하지 못했습니다${files.length ? `: ${files.join(", ")}` : ""}. 사람이 풀어야 합니다.`,
    "",
    `[실행 로그](${env.RUN_URL})`,
  ].join("\n");
  await client(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY).post(`/issues/${env.PR}/comments`, { body });
} else {
  console.error("usage: final-sync.mjs resolve <file...> | report");
  process.exit(2);
}
