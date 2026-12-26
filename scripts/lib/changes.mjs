// 패치노트 한 곳: docs/changes/<버전>.json 파일 하나가 버전 하나다. 화면(next.config.mjs)은 빌드 때 여기서 읽는다. 깨진 기록이 있으면 빌드가 멈춘다.
import fs from "node:fs";
import path from "node:path";
import { DAY_RE } from "./time.mjs";

const DIR = "docs/changes", OLD = "src/lib/patchnotes.ts", VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
/** "2.106.0" 비교. a>b면 양수. 형식이 틀리면 NaN. */
export function cmpVersion(a, b) {
  const p = (v) => (/^\d+\.\d+\.\d+$/.test(String(v ?? "").trim()) ? String(v).trim().split(".").map(Number) : null);
  const x = p(a), y = p(b);
  if (!x || !y) return NaN;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
export const maxVersion = (vs) => (vs ?? []).filter((v) => VERSION_RE.test(String(v))).reduce((m, v) => (m == null || cmpVersion(v, m) > 0 ? v : m), null);


const realDay = (d) => DAY_RE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const str = (x) => typeof x === "string" && x.trim().length > 0;
/** 기록 하나 읽기: { version, date, title, items[], pr? }. 옛 기록의 engine·dev·docs 칸은 보지 않는다. */
export function parseChange(name, text) {
  const file = `${DIR}/${name}`, ver = name.replace(/\.json$/, ""), bad = (m) => { throw new Error(`${file}: ${m}`); };
  if (!name.endsWith(".json") || !VERSION_RE.test(ver)) bad("파일 이름은 <x.y.z>.json이어야 함");
  let j;
  try { j = JSON.parse(text); } catch { bad("JSON을 읽지 못함"); }
  if (j?.version !== ver) bad("version이 파일 이름과 다름");
  if (!str(j.date) || !realDay(j.date)) bad("date는 실제 날짜 YYYY-MM-DD");
  if (!str(j.title)) bad("title 없음");
  if (!Array.isArray(j.items) || !j.items.length || !j.items.every(str) || new Set(j.items).size !== j.items.length) bad("items는 빈 글과 겹친 글이 없는 목록");
  if (j.pr !== undefined && !(Number.isInteger(j.pr) && j.pr > 0)) bad("pr은 PR 번호");
  return { version: ver, date: j.date, ...(j.pr ? { pr: j.pr } : {}), title: j.title, items: j.items };
}
const names = (root) => fs.readdirSync(path.join(root, DIR)).filter((n) => n !== "README.md");
/** 화면에 보일 기록 전부, 새 버전 먼저. */
export const screenNotes = (root = ".") => names(root).map((n) => parseChange(n, fs.readFileSync(path.join(root, DIR, n), "utf8"))).sort((a, b) => cmpVersion(b.version, a.version));
/** 쓴 번호 전부: 기록 파일과 옛 패치노트(2.194.x까지)의 맨 위. */
export const takenVersions = (root = ".") => [...names(root).map((n) => n.replace(/\.json$/, "")), /version:\s*"(\d+\.\d+\.\d+)"/.exec(fs.readFileSync(path.join(root, OLD), "utf8"))?.[1]].filter(Boolean);
