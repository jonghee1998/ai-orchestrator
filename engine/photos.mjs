// 사진 확인: 자동 검사가 찍은 화면 사진을 main의 사진과 견주고, 다른 것만 전후로 나란히 올려 보여 드린다.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const BRANCH = "orch-photos";
const KEEP = 10, SHOW = 6, MAX = 8 * 1024 * 1024;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.isFile() && d.name.endsWith(".png") ? [path.join(dir, d.name)] : []));
}
/** 한 CI 실행의 사진 → Map(이름 → 내용). 사진이 없으면 null. */
async function shots(gh, runId) {
  const { artifacts } = await gh.get(`/actions/runs/${runId}/artifacts?per_page=100`);
  const mine = artifacts.filter((a) => a.name.startsWith("screens") && !a.expired);
  if (!mine.length) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shots-")), out = new Map();
  for (const a of mine) {
    const zip = path.join(dir, `${a.id}.zip`);
    fs.writeFileSync(zip, await gh.get(`/actions/artifacts/${a.id}/zip`, { raw: true }));
    execFileSync("unzip", ["-q", "-o", zip, "-d", path.join(dir, String(a.id))]);
    for (const f of walk(path.join(dir, String(a.id)))) out.set(path.basename(f), fs.readFileSync(f));
  }
  return out.size ? out : null;
}
const hash = (b) => createHash("sha256").update(b).digest("hex");
/** 폰 사파리 → 폰 크롬 → 나머지 차례. */
const rank = (n) => (/webkit/.test(n) ? 0 : 1) + (/-390\.png$/.test(n) ? 0 : /-3\d\d\.png$/.test(n) ? 2 : 4);

export function diffShots(before, after) {
  const names = [...new Set([...(before?.keys() ?? []), ...after.keys()])];
  return names.filter((n) => !before?.has(n) || !after.has(n) || hash(before.get(n)) !== hash(after.get(n))).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
}

/** 견줄 main 사진: 이 일이 시작한 바로 그 커밋의 것(찍는 중이면 기다림). 없으면 그 앞의 가장 새것. */
async function baseline(gh, base, wait = 12 * 60_000) {
  const runs = async () => (await gh.get("/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=30")).workflow_runs;
  let list = await runs();
  for (const end = Date.now() + wait; Date.now() < end && list.some((r) => r.head_sha === base && r.status !== "completed"); list = await runs()) await new Promise((r) => setTimeout(r, 10_000));
  const at = Math.max(0, list.findIndex((r) => r.head_sha === base));
  for (const r of list.slice(at)) { const s = r.status === "completed" && await shots(gh, r.id); if (s) return s; }
  return null;
}

/** → { found: 사진이 있나, base: main 사진이 있나, changed: [이름], before, after } */
export async function compare(gh, runId, base) {
  const after = await shots(gh, runId);
  if (!after) return { found: false, base: false, changed: [] };
  const before = await baseline(gh, base);
  return { found: true, base: !!before, changed: diffShots(before, after), before, after };
}

/** 다른 사진을 전용 갈래에 올리고 보여 드릴 글을 돌려준다. 갈래에는 최근 카드 열 개만 남긴다. */
export async function publish(gh, n, sha, { changed, before, after }) {
  const rows = [], tree = [], dir = `card-${n}/${sha.slice(0, 7)}`;
  const put = async (name, side, buf) => {
    if (!buf || buf.length > MAX || !/^[\w.-]+$/.test(name)) return null;
    const { sha: blob } = await gh.post("/git/blobs", { content: buf.toString("base64"), encoding: "base64" });
    tree.push({ path: `${dir}/${side}-${name}`, mode: "100644", type: "blob", sha: blob });
    return `${dir}/${side}-${name}`;
  };
  for (const name of changed.slice(0, SHOW)) rows.push([name, await put(name, "before", before?.get(name)), await put(name, "after", after.get(name))]);
  tree.push({ path: "vercel.json", mode: "100644", type: "blob", content: '{"git":{"deploymentEnabled":false}}\n' });
  const tip = await gh.get(`/git/ref/heads/${BRANCH}`, { missing: true });
  if (tip) {
    const old = (await gh.get(`/git/trees/${tip.object.sha}`)).tree.filter((t) => /^card-\d+$/.test(t.path) && t.path !== `card-${n}`);
    for (const t of old.sort((a, b) => Number(b.path.slice(5)) - Number(a.path.slice(5))).slice(0, KEEP - 1)) tree.push({ path: t.path, mode: t.mode, type: t.type, sha: t.sha });
  }
  const commit = await gh.post("/git/commits", { message: `photos: card #${n}`, tree: (await gh.post("/git/trees", { tree })).sha, parents: [] });
  if (tip) await gh.patch(`/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: true });
  else await gh.post("/git/refs", { ref: `refs/heads/${BRANCH}`, sha: commit.sha });
  const img = (p) => (p ? `<img src="https://raw.githubusercontent.com/${gh.repo}/${commit.sha}/${p}" width="260">` : "(없음)");
  return `| 전 | 뒤 |\n|---|---|\n${rows.map(([, a, b]) => `| ${img(a)} | ${img(b)} |`).join("\n")}${changed.length > SHOW ? `\n\n달라진 사진은 모두 ${changed.length}장이에요.` : ""}`;
}
