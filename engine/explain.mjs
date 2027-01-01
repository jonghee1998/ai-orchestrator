// 프로젝트의 구조 그림. 사람이 읽을 글(docs/figure-source.json)에 코드의 값을 끼워 docs/figure.json을 만들고, 코드에 있는 규칙의 설명이 빠졌으면 알린다. 상황판은 docs/figure.json만 읽는다.
//   node explain.mjs    docs/figure.json을 새로 만든다. 설명이 빠졌거나, 있던 파일이 새로 만든 것과 다르면 실패(저장소의 자동 검사). 카드 일에서는 gate가 만든다
// 글의 {이름}은 코드에 적힌 그 이름의 값이 된다. {이름 / 60000}, {이름 * 100}처럼 셈할 수 있고, 이름이 여러 파일에 있으면 {lib/a.ts:이름}으로 적는다.
// 글에 끼우지 않은 규칙은 rules에 적는다: "이름=값": ["칸", "그 칸에 있는 글"], 또는 "이름": "그림에서 빼는 까닭". 두 파일 모두 자료로만 읽고 실행하지 않는다.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { TEST_FILE } from "./scope.mjs";

export const MADE = "docs/figure.json";
const SOURCE = "docs/figure-source.json", ROOM = 65_536;   // ROOM: 상황판이 읽는 크기
const NUMBER = String.raw`-?[\d_]+(?:\.\d+)?(?:e\d+)?(?:\s*\*\s*[\d_]+)*`;
const NAMED = new RegExp(String.raw`^(?:export )?(?:const )?([A-Z][A-Z0-9_]{2,})(?:\s*:\s*\w+)?\s*=\s*(${NUMBER})\s*(?:;|#|//|$|as const)`, "gm");
const UNNAMED = /\.(max)\((\d+)\)|\b(max|min|retentionHours|windowMinutes|limit):\s*(\d+)/g;
const count = (s) => s.replaceAll("_", "").split("*").reduce((n, x) => n * Number(x), 1);

/** 코드에 적힌 규칙: 이름 붙은 숫자, 한도, 예약, 저장하는 표, 화면. → Map(이름 → 값. 이름만으로 정해지면 null) */
export function rulesOf(code, cwd) {
  const out = new Map(), files = (globs = []) => globs.flatMap((g) => fs.globSync(g, { cwd })).map((f) => f.replaceAll("\\", "/")).filter((f) => !TEST_FILE.test(f)).sort();
  const read = (f) => fs.readFileSync(path.join(cwd, f), "utf8");
  for (const f of files(code.numbers)) {
    const t = read(f);
    for (const m of t.matchAll(NAMED)) out.set(`${f}:${m[1]}`, count(m[2]));
    for (const m of t.matchAll(UNNAMED)) out.set(`${f}:${m[1] ?? m[3]}=${m[2] ?? m[4]}`, null);
  }
  for (const f of files([".github/workflows/*.yml"])) for (const m of read(f).matchAll(/^\s*- cron:\s*['"]([^'"]+)/gm)) out.set(`예약 ${path.basename(f)}=${m[1]}`, null);
  for (const f of files(code.tables)) for (const m of read(f).matchAll(/create table (?:if not exists )?(?:public\.)?(\w+)/gi)) out.set(`표 ${m[1]}`, null);
  for (const f of files(["app/**/page.tsx"])) out.set(`화면 /${path.dirname(f).split("/").slice(1).join("/")}`, null);
  return out;
}

/** → { text: docs/figure.json의 글, problems: 고칠 것 } */
export function explain(cwd = process.cwd()) {
  const { figure, code, rules } = JSON.parse(fs.readFileSync(path.join(cwd, SOURCE), "utf8")), found = rulesOf(code, cwd), told = new Set(), problems = new Set();
  const fill = (s) => s.replace(/\{(\S+)(?: ([*/]) ([\d.]+))?\}/g, (whole, name, op, by) => {
    const at = [...found].filter(([k, v]) => v !== null && (k === name || k.endsWith(`:${name}`)));
    if (at.length !== 1) { problems.add(at.length ? `${whole}: 같은 이름이 ${at.map(([k]) => k).join(", ")}에 있어요. 파일까지 적어 주세요` : `${whole}: 코드에 없는 이름이에요`); return whole; }
    told.add(at[0][0]);
    return String(Math.round(at[0][1] * (op === "*" ? by : op ? 1 / by : 1) * 1e6) / 1e6);
  });
  const walk = (x) => (typeof x === "string" ? fill(x) : Array.isArray(x) ? x.map(walk) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x);
  const made = walk(figure), cells = new Map([...made.sections.flatMap((s) => [...s.types, ...s.steps]), ...made.common.flatMap((c) => c.items)].map((x) => [x.id ?? x.key, [x.name, x.sub, x.by, ...x.sheet.flatMap((r) => [r.name, r.text ?? "", ...(r.list ?? []), ...(r.chips ?? [])])].join("\n")]));
  const plain = (s) => s.replace(/\s+/g, " ");
  for (const [key, how] of Object.entries(rules)) {
    const name = [...found].find(([k, v]) => k === key || (v !== null && `${k}=${v}` === key))?.[0];
    if (!name) problems.add(`'${key}': 코드에서 없어졌거나 값이 바뀌었어요. 설명한 글을 지금 코드에 맞추고 이 줄도 고쳐 주세요`);
    else if (Array.isArray(how) && name === key && found.get(name) !== null) problems.add(`'${key}': 글로 설명한 숫자는 '${key}=${found.get(name)}'처럼 값까지 적어 주세요`);
    else if (Array.isArray(how) && !plain(cells.get(how[0]) ?? "").includes(plain(how[1]))) problems.add(`'${key}': 그림의 '${how[0]}' 칸에 '${how[1]}'이 없어요`);
    else if (!Array.isArray(how) && !String(how).trim()) problems.add(`'${key}': 그림에서 빼는 까닭이 비어 있어요`);
    if (name) told.add(name);
  }
  for (const [k, v] of found) if (!told.has(k)) problems.add(`'${k}'${v === null ? "" : `(지금 값 ${v})`}: 구조 그림에 설명이 없어요`);
  const text = `${JSON.stringify(made, null, 1)}\n`;
  if (Buffer.byteLength(text) > ROOM) problems.add(`${MADE}이 ${ROOM}바이트를 넘어 상황판이 읽지 못해요`);
  return { text, problems: [...problems] };
}

/** 그림이 있는 저장소면 docs/figure.json을 지금 코드에 맞춘다. → 만드는 AI에게 돌려줄 것 */
export function refresh(cwd = process.cwd()) {
  if (!fs.existsSync(path.join(cwd, SOURCE))) return [];
  try {
    const { text, problems } = explain(cwd);
    if (!problems.length) fs.writeFileSync(path.join(cwd, MADE), text);
    return problems.length ? [`구조 그림의 설명이 코드와 달라요. ${SOURCE}에서 고쳐 주세요(쉬운 말로. ${MADE}은 프로그램이 만들어요. 적는 법은 rules의 다른 줄과 같아요)\n${problems.join("\n")}`] : [];
  } catch (e) { return [`${SOURCE}을 읽지 못해요: ${e.message}`]; }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const before = fs.existsSync(MADE) ? fs.readFileSync(MADE, "utf8") : "", problems = refresh();
  if (!problems.length && before !== fs.readFileSync(MADE, "utf8")) problems.push(`${MADE}이 지금 글과 코드로 만든 것과 달랐어요. 새로 만들었으니 같이 올려 주세요: node ${process.argv[1]}`);
  console.log(problems.length ? `::error file=${SOURCE}::${problems.join("\n").replaceAll("\n", "%0A")}\n${problems.join("\n")}` : "구조 그림: 코드에 있는 규칙이 모두 설명됨");
  process.exitCode = problems.length ? 1 : 0;
}
