// claude-work: merge the Codex root-cause analysis into the developer prompt.
//   node diag.mjs → reads $RUNNER_TEMP/work-prompt.md (+ codex-diag.md), writes `prompt` to $GITHUB_OUTPUT and the file back.
import fs from "node:fs";
import path from "node:path";
import { withDiagnosis } from "./core.mjs";
import { writeOutput } from "./gh-output.mjs";   // 2.152.0: GitHub 출력 쓰기 한 곳

const dir = process.env.RUNNER_TEMP ?? ".";
const read = (f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch { return ""; } };
const prompt = withDiagnosis(read("work-prompt.md"), read("codex-diag.md"));
fs.writeFileSync(path.join(dir, "work-prompt.md"), prompt);
writeOutput("prompt", prompt);
console.log(`[diag] prompt ${prompt.length} chars${read("codex-diag.md") ? " (+ Codex diagnosis)" : ""}`);
