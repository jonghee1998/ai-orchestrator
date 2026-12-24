// 이미 main에 합쳐진 갈래만 고르기 (엔진 2.86.0). 수동 실행 cleanup-branches(engine-cleanup-branches.yml)가 부른다.
// 2026-12-12 사용자: 옛 갈래는 "불필요한건 싹" 지우되, main·engine-*·열린 PR·안 합쳐진 갈래는 절대 건드리지 않는다.
// 전에는 main·엔진·열린 PR·진행 중 run만 남기고 나머지를 모두 지웠다(안 합쳐진 갈래도 지워짐).
//
// 지우는 갈래(끝 커밋이 정확히 합쳐진 그 커밋일 때만 — 합친 뒤 새 커밋이 생겼으면 남긴다):
//   1) main으로 합쳐진 PR의 head
//   2) 다른 갈래(예: 작업 묶음 orch/run-N)로 합쳐진 PR의 head인데, 그 갈래가 이 PR보다 나중에 main으로 합쳐진 경우
//   3) 2.252.0: 마지막 스텝 PR이 그대로 main에 들어간 계획(one-pr.mjs)은 통합 갈래 orch/run-N의 PR이 없다. 그 PR 안에 통합 갈래가 다 들어 있으면(GitHub 비교 앞선 커밋 0)
//      통합 갈래와 거기로 먼저 합쳐진 스텝 갈래도 main에 닿은 것으로 본다. 비교를 못 읽으면 남긴다.
// 남기는 갈래: keep 목록(main·engine-stable·engine-canary·진행 중 run), 보호된 갈래, 이름이 engine으로 시작, 열린 PR의 head·base.
//
//   node prune-branches.mjs <branches.tsv> <prs.tsv> <keep.txt>
//     branches.tsv: name \t sha \t protected      prs.tsv: number \t state \t head.ref \t head.sha \t base.ref \t merged_at
//   표준 출력: 지울 갈래 이름 한 줄씩. $GITHUB_STEP_SUMMARY가 있으면 남긴 이유별 수를 적는다.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { client } from "./github.mjs";

export const BASE = "main";

/** TSV 글 → 칸 배열 목록(빈 줄 무시). */
export const readTsv = (text) => String(text ?? "").split("\n").filter((l) => l.trim()).map((l) => l.split("\t"));

/**
 * @param {{branches:{name:string,sha:string,protected?:boolean}[], prs:{number:number,state:string,head:string,sha:string,base:string,mergedAt:string|null}[], keep?:string[]}} a
 * @param {Map<string,{pr:number,at:number}>} [a.inside] 통합 갈래 → 그것을 다 담고 main에 들어간 스텝 PR(landedRuns)
 * @returns {{del:{name:string,pr:number,via:string|null}[], kept:Record<string,number>}}
 */
export function prunable({ branches, prs, keep = [], inside = new Map() }) {
  const keepSet = new Set([BASE, ...keep]);
  const openRefs = new Set(prs.filter((p) => p.state === "open").flatMap((p) => [p.head, p.base]));
  const merged = prs.filter((p) => p.mergedAt);
  // 갈래 → main으로 합쳐진 가장 늦은 시각
  const toBase = new Map();
  for (const p of merged) if (p.base === BASE) { const t = Date.parse(p.mergedAt); if (!(toBase.get(p.head) >= t)) toBase.set(p.head, t); }
  for (const [run, { at }] of inside) if (!(toBase.get(run) >= at)) toBase.set(run, at);
  const del = [], kept = {};
  const keepIt = (why) => { kept[why] = (kept[why] ?? 0) + 1; };
  for (const b of branches) {
    if (keepSet.has(b.name) || b.protected || b.name.startsWith("engine")) { keepIt("main·엔진·보호·진행 중"); continue; }
    if (openRefs.has(b.name)) { keepIt("열린 PR"); continue; }
    const mine = merged.filter((p) => p.head === b.name && p.sha === b.sha);
    const direct = mine.find((p) => p.base === BASE);
    if (direct) { del.push({ name: b.name, pr: direct.number, via: null }); continue; }
    if (inside.has(b.name)) { del.push({ name: b.name, pr: inside.get(b.name).pr, via: null }); continue; }
    const viaRun = mine.find((p) => p.base !== BASE && toBase.get(p.base) >= Date.parse(p.mergedAt));
    if (viaRun) { del.push({ name: b.name, pr: viaRun.number, via: viaRun.base }); continue; }
    keepIt(merged.some((p) => p.head === b.name) ? "합친 뒤 새 커밋·main에 안 닿음" : "안 합쳐짐");
  }
  return { del, kept };
}

/** main에 그대로 들어간 스텝 PR 가운데 통합 갈래를 다 담은 것. ahead(sha, 갈래) → 갈래가 앞선 커밋 수. */
export async function landedRuns({ branches, prs, ahead }) {
  const out = new Map(), names = new Set(branches.map((b) => b.name));
  for (const p of prs) {
    const run = p.base === BASE && p.mergedAt ? /^(orch\/run-\d+)-step-\d+/.exec(p.head)?.[1] : null;
    if (!run || !names.has(run)) continue;
    let n = null;
    try { n = await ahead(p.sha, run); } catch { /* 못 읽으면 남긴다 */ }
    if (n === 0) out.set(run, { pr: p.number, at: Date.parse(p.mergedAt) });
  }
  return out;
}

async function main([brFile, prFile, keepFile]) {
  const branches = readTsv(fs.readFileSync(brFile, "utf8")).map(([name, sha, prot]) => ({ name, sha, protected: prot === "true" }));
  const prs = readTsv(fs.readFileSync(prFile, "utf8")).map(([n, state, head, sha, base, m]) => ({ number: Number(n), state, head, sha, base, mergedAt: m || null }));
  const keep = keepFile && fs.existsSync(keepFile) ? fs.readFileSync(keepFile, "utf8").split("\n").map((s) => s.trim()).filter(Boolean) : [];
  // 물을 것이 있을 때만 GitHub을 부른다(열쇠가 없으면 landedRuns가 남김으로 처리)
  const inside = await landedRuns({ branches, prs, ahead: async (sha, run) => (await client(process.env.GH_TOKEN ?? "", process.env.GITHUB_REPOSITORY ?? "").get(`/compare/${sha}...${encodeURIComponent(run)}`)).ahead_by });
  const { del, kept } = prunable({ branches, prs, keep, inside });
  for (const d of del) console.log(d.name);
  const sum = process.env.GITHUB_STEP_SUMMARY;
  if (sum) {
    const lines = [`지울 갈래(이미 main에 합쳐짐) ${del.length}개 · 남길 갈래 ${Object.values(kept).reduce((a, b) => a + b, 0)}개`, "",
      ...Object.entries(kept).map(([k, v]) => `- 남김(${k}) ${v}개`), "", "<details><summary>지울 갈래 목록</summary>", "",
      ...del.map((d) => `- ${d.name} (#${d.pr}${d.via ? ` → ${d.via}` : ""})`), "", "</details>", ""];
    fs.appendFileSync(sum, lines.join("\n") + "\n");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv.slice(2));
