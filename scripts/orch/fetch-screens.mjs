#!/usr/bin/env node
// 엔진 2.153.0: PR의 폰 폭 화면 사진을 갈래 `orch-screens`에서 받아 폴더에 저장한다(PM용).
// PM 작업 환경은 artifact 주소(blob)를 못 열지만 api.github.com은 된다 — contents API로 목록을, git blobs API로 사진을 받는다
// (contents API는 1MB 넘는 파일의 내용을 비워 주므로 사진은 언제나 blobs API: 100MB까지 base64).
//
//   node scripts/orch/fetch-screens.mjs <owner/repo> <PR 번호> [저장 폴더] [--sha <커밋 7~40자>]
//   저장 폴더 기본: /mnt/project-files/screens/<repo>-<PR>/   (gh CLI 로그인 또는 GH_TOKEN/GITHUB_TOKEN 필요)
// 화면을 바꾼 일은 보고 전에 이걸로 받아 사진을 직접 본다(docs/PM_HANDOFF.md '화면 수정 보고 전').
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BRANCH, safeName } from "./screens-publish.mjs";

export const DEFAULT_ROOT = "/mnt/project-files/screens";
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 인자 읽기 → { repo, pr, out, sha } 또는 { error }. */
export function parseArgs(argv, { root = DEFAULT_ROOT } = {}) {
  const pos = [];
  let sha = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sha") { sha = argv[++i] ?? ""; continue; }
    if (a.startsWith("--sha=")) { sha = a.slice(6); continue; }
    if (a.startsWith("--")) return { error: `모르는 옵션: ${a}` };
    pos.push(a);
  }
  const [repo, prText, out] = pos;
  if (!repo || !prText) return { error: "쓰는 법: fetch-screens.mjs <owner/repo> <PR 번호> [저장 폴더] [--sha <커밋>]" };
  if (pos.length > 3) return { error: `인자가 너무 많음: ${pos.slice(3).join(" ")}` };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split("/").some((x) => x === "." || x === "..")) return { error: `저장소 형식 아님(owner/repo): ${repo}` };
  // 2.210.0: 'main'은 main 묶음(main push CI 사진, pr 0)
  if (prText !== "main" && (!/^\d{1,9}$/.test(prText) || Number(prText) < 1)) return { error: `PR 번호 형식 아님: ${prText}` };
  if (sha != null && !/^[0-9a-f]{7,40}$/i.test(sha)) return { error: `--sha 형식 아님(16진수 7~40자): ${sha}` };
  const pr = prText === "main" ? 0 : Number(prText);
  return { repo, pr, out: out || path.join(root, `${repo.split("/")[1]}-${pr || "main"}`), sha: sha ? sha.toLowerCase() : null };
}

/** manifest 항목 중 고를 묶음: sha가 있으면 앞자리가 맞는 것, 없으면 그 PR의 가장 최근. 없으면 null. */
export function pickEntry(manifest, pr, sha = null) {
  const list = (Array.isArray(manifest?.entries) ? manifest.entries : [])
    .filter((e) => e?.pr === pr && typeof e.dir === "string" && (pr === 0 ? /^main\/[0-9a-f]{7}$/ : /^pr-\d+\/[0-9a-f]{7}$/).test(e.dir) && typeof e.sha === "string")
    .filter((e) => !sha || e.sha.toLowerCase().startsWith(sha.toLowerCase()))
    .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
  return list[0] ?? null;
}

/** gh api로 JSON GET. 404는 null. */
export function ghApi(p) {
  try {
    return JSON.parse(execFileSync("gh", ["api", "-H", "Accept: application/vnd.github+json", p], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 << 20 }));
  } catch (e) {
    const err = String(e.stderr ?? e.message);
    if (/HTTP 404|Not Found/i.test(err)) return null;
    throw new Error(`gh api ${p.split("?")[0]} 실패: ${err.split("\n")[0]}`);
  }
}

/** contents API로 글 파일 하나 읽기. 1MB 넘어 내용이 비면(encoding none) git blobs API로 다시. 없으면 null. */
export async function readText(get, repo, p) {
  const f = await get(`repos/${repo}/contents/${p}?ref=${BRANCH}`);
  if (!f) return null;
  if (Array.isArray(f) || f.type !== "file") throw new Error(`${p}가 파일이 아님`);
  if (f.encoding === "base64" && f.content) return Buffer.from(f.content, "base64").toString("utf8");
  const b = await get(`repos/${repo}/git/blobs/${f.sha}`);
  if (!b?.content) throw new Error(`${p} 내용을 못 받음`);
  return Buffer.from(b.content, "base64").toString("utf8");
}

/**
 * 사진 받기. get(p): GitHub API 경로 → JSON(404면 null). → { dir, index, saved: [경로], problems: [글] }
 * 갈래·manifest·묶음이 없으면 무엇이 없는지 알려 주는 오류를 던진다.
 */
export async function fetchScreens({ repo, pr, out, sha = null, get = ghApi }) {
  const mtext = await readText(get, repo, "manifest.json");
  if (mtext == null) throw new Error(`${repo}에 사진 갈래 \`${BRANCH}\`(또는 manifest.json)가 없음 — CI 'ci'가 끝난 뒤 엔진 screens-publish 잡이 올림(엔진 2.153.0 이상, 화면 검사가 돈 PR만)`);
  let manifest;
  try { manifest = JSON.parse(mtext); } catch { throw new Error("manifest.json이 깨짐(JSON 아님)"); }
  const entry = pickEntry(manifest, pr, sha);
  if (!entry) {
    const have = (manifest.entries ?? []).filter((e) => e?.pr === pr).map((e) => e.sha?.slice(0, 7)).filter(Boolean);
    throw new Error(`PR #${pr}${sha ? ` 커밋 ${sha.slice(0, 7)}` : ""}의 사진 묶음이 없음${have.length ? ` (있는 커밋: ${have.join(", ")})` : " — 화면 검사를 건너뛰었거나 아직 안 올라옴, 14일 지나 지워졌을 수 있음"}`);
  }
  const itext = await readText(get, repo, `${entry.dir}/index.json`);
  if (itext == null) throw new Error(`${entry.dir}/index.json이 없음`);
  let index;
  try { index = JSON.parse(itext); } catch { throw new Error(`${entry.dir}/index.json이 깨짐`); }
  const listing = await get(`repos/${repo}/contents/${entry.dir}?ref=${BRANCH}`);
  const bySha = new Map((Array.isArray(listing) ? listing : []).filter((x) => x?.type === "file").map((x) => [x.name, x]));
  fs.mkdirSync(out, { recursive: true });
  const saved = [], problems = [];
  for (const f of Array.isArray(index.files) ? index.files : []) {
    const name = f?.name;
    if (!safeName(name)) { problems.push(`이름 규칙 밖이라 건너뜀: ${String(name).slice(0, 60)}`); continue; }
    const item = bySha.get(name);
    if (!item?.sha) { problems.push(`${name}: 갈래에 없음`); continue; }
    const b = await get(`repos/${repo}/git/blobs/${item.sha}`);
    const data = b?.content ? Buffer.from(b.content, b.encoding === "utf-8" ? "utf8" : "base64") : null;
    if (!data || data.length < 8 || !data.subarray(0, 8).equals(PNG_MAGIC)) { problems.push(`${name}: PNG가 아니거나 못 받음`); continue; }
    if (Number.isFinite(item.size) && item.size !== data.length) { problems.push(`${name}: 크기가 다름(${data.length}/${item.size})`); continue; }
    const dest = path.join(out, name);
    fs.writeFileSync(dest, data);
    saved.push(dest);
  }
  return { dir: entry.dir, index, saved, problems };
}

async function main(argv) {
  const a = parseArgs(argv);
  if (a.error) { console.error(a.error); return 2; }
  try {
    const r = await fetchScreens(a);
    console.log(`PR #${a.pr} 커밋 ${r.index.sha?.slice(0, 7) ?? "?"} (${r.index.publishedAt ?? "?"}) — 갈래 ${BRANCH}/${r.dir}`);
    for (const p of r.saved) console.log(p);
    for (const p of r.problems) console.log(`⚠️ ${p}`);
    if ((r.index.skipped ?? []).length) console.log(`ℹ️ 올릴 때 뺀 사진 ${r.index.skipped.length}장: ${r.index.skipped.slice(0, 8).map((s) => `${s.name}(${s.reason})`).join(", ")}`);
    console.log(`저장 ${r.saved.length}장 → ${a.out}`);
    return r.saved.length ? 0 : 1;
  } catch (e) {
    console.error(`❌ ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
