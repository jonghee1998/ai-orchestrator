// 문서의 생성 구간(<!-- gen:이름 -->값<!-- /gen:이름 -->)을 계산해 써 넣는 허브 전용 스크립트 (IMPROVE_2026-12 PR5 10번).
// 사용: node scripts/gen-docs.mjs [--check] [--root <폴더>]
// 오류 메시지에는 파일 경로·필드 경로·줄 번호·고정 사유만 쓴다(입력 값·하위 예외 message·표식 이름은 쓰지 않는다).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const GEN_FILES = ["docs/PM_HANDOFF.md", "docs/NEW_PROJECT.md", "docs/ENGINE_QUEUE_PLAN.md"];
const VERSION_FILE = "scripts/orch/VERSION";
const REG_FILE = "docs/projects.json";
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const okField = (x) => x === undefined || x === null || typeof x === "string";
const truthy = (x) => typeof x === "string" && x.length > 0;

export function computeValues({ version, registry }) {
  const ver = typeof version === "string" ? version.trim() : "";
  if (!/^\d+\.\d+\.\d+$/.test(ver)) throw new Error(`${VERSION_FILE}: x.y.z 형식 아님`);
  const projects = isObj(registry) ? registry.projects : undefined;
  if (!Array.isArray(projects)) throw new Error(`${REG_FILE}: projects 배열 아님`);
  if (projects.length === 0) throw new Error(`${REG_FILE}: projects 배열이 비었음`);
  projects.forEach((p, i) => {
    if (!isObj(p)) throw new Error(`${REG_FILE}: projects[${i}] 객체 아님`);
    if (typeof p.repo !== "string" || !REPO_RE.test(p.repo)) throw new Error(`${REG_FILE}: projects[${i}].repo 형식 오류`);
    if (p.connection === undefined) return;
    if (!isObj(p.connection)) throw new Error(`${REG_FILE}: projects[${i}].connection 객체 아님`);
    for (const k of ["run", "control"]) {
      if (!okField(p.connection[k])) throw new Error(`${REG_FILE}: projects[${i}].connection.${k} 타입 오류`);
    }
  });
  const T = projects.length;
  const R = projects.filter((p) => truthy(p.connection?.run)).length;
  const C = projects.filter((p) => truthy(p.connection?.control)).length;
  const rank = { OK: 0, WARN: 1, FAIL: 2 };
  let worst = "OK";
  for (const p of projects) {
    const lv = !truthy(p.connection?.run) ? "FAIL" : !truthy(p.connection?.control) ? "WARN" : "OK";
    if (rank[lv] > rank[worst]) worst = lv;
  }
  const m = { OK: "✅", WARN: "⚠️", FAIL: "❌" }[worst];
  return {
    "engine-version": ver,
    projects: projects.map((p) => `\`${p.repo}\``).join(", "),
    connection: `연결 판정(check-projects C1): 실행 기록 ${R}/${T}곳, 제어 기록 ${C}/${T}곳, 제어 미확인 ${T - C}곳, C1 ${m}`,
  };
}

const MARK_RE = /<!-- (\/?)gen:([a-z-]+) -->/g;

/** 한 줄을 왼쪽부터 검사한다. 오류면 { error: 고정 사유 }, 아니면 { pairs: [{name, from, to}] } (from~to = 값 구간). */
function scanLine(line, values) {
  const pairs = [];
  let open = null;
  for (const m of line.matchAll(MARK_RE)) {
    const closing = m[1] === "/";
    const name = m[2];
    if (!closing) {
      if (open) return { error: "중첩" };
      open = { name, from: m.index + m[0].length };
    } else {
      if (!open) return { error: "단독 닫힘" };
      if (open.name !== name) return { error: "교차" };
      if (!Object.hasOwn(values, name)) return { error: "모르는 이름" };
      pairs.push({ name, from: open.from, to: m.index });
      open = null;
    }
  }
  if (open) return { error: "닫힘 없음" };
  return { pairs };
}

export function applyGen(text, values) {
  const changed = [];
  const errors = [];
  const lines = text.split("\n").map((line, i) => {
    const r = scanLine(line, values);
    if (r.error) {
      errors.push(`${i + 1}줄 ${r.error}`);
      return line;
    }
    let out = "";
    let pos = 0;
    for (const p of r.pairs) {
      out += line.slice(pos, p.from);
      const v = values[p.name];
      if (line.slice(p.from, p.to) !== v) changed.push(p.name);
      out += v;
      pos = p.to;
    }
    return out + line.slice(pos);
  });
  return { text: lines.join("\n"), changed, errors };
}

function main(argv) {
  const check = argv.includes("--check");
  const ri = argv.indexOf("--root");
  const root = ri >= 0 && argv[ri + 1] ? path.resolve(argv[ri + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const errs = [];
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(root, rel), "utf8");
    } catch {
      errs.push(`${rel}: 읽기 실패`);
      return null;
    }
  };
  const version = read(VERSION_FILE);
  const regText = read(REG_FILE);
  const docs = GEN_FILES.map((f) => [f, read(f)]);
  let registry = null;
  if (regText !== null) {
    try {
      registry = JSON.parse(regText);
    } catch {
      errs.push(`${REG_FILE}: JSON 파싱 실패`);
    }
  }
  let values = null;
  if (version !== null && registry !== null) {
    try {
      values = computeValues({ version, registry });
    } catch (e) {
      // computeValues 의 메시지는 파일·필드 경로와 고정 사유뿐이다.
      errs.push(e instanceof Error ? e.message : "검증 실패");
    }
  }
  const results = [];
  if (values) {
    for (const [f, t] of docs) {
      if (t === null) continue;
      const r = applyGen(t, values);
      for (const e of r.errors) errs.push(`${f}: ${e}`);
      results.push({ f, r });
    }
  }
  if (errs.length) {
    console.error(errs.join("\n"));
    process.exit(2);
  }
  const stale = results.filter((x) => x.r.changed.length);
  const list = (x) => [...new Set(x.r.changed)].join(", ");
  if (check) {
    if (stale.length) {
      console.error(stale.map((x) => `${x.f}: ${list(x)}`).join("\n"));
      console.error("node scripts/gen-docs.mjs 를 실행하세요");
      process.exit(1);
    }
    console.log("생성 구간 모두 최신");
    return;
  }
  for (const x of stale) {
    fs.writeFileSync(path.join(root, x.f), x.r.text);
    console.log(`${x.f}: ${list(x)}`);
  }
  if (!stale.length) console.log("변경 없음");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
