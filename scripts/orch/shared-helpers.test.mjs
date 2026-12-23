// 2.152.0: 여러 곳에 복사돼 있던 작은 도우미 셋을 한 곳으로 모았다 — 시각 읽기(iso-time.mjs)·GitHub 출력 쓰기(gh-output.mjs)·AI JSON 답 읽기(core.mjs parseAiJson).
// 이 파일은 (1) 한 곳짜리 도우미 경우 표와 (2) 누가 같은 코드를 다시 만들면 깨지는 소스 검사.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isoTime } from "./iso-time.mjs";
import { outputBlock, writeOutput, writeOutputs, setOutput, outputWriter } from "./gh-output.mjs";
import * as C from "./core.mjs";
import * as health from "../health.mjs";
import { commitTime } from "../deploy-verify.mjs";
import { parseCodex, parseClaude } from "../retro.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(HERE, "..");

/** GitHub 러너가 $GITHUB_OUTPUT을 읽는 방식(한 줄 key=값, 여러 줄 key<<구분자 … 구분자)을 그대로 흉내 낸다. */
function parseGhOutput(text) {
  const o = {}, lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === "") continue;
    const eq = line.indexOf("="), hd = line.indexOf("<<");
    if (eq >= 0 && (hd < 0 || eq < hd)) { o[line.slice(0, eq)] = line.slice(eq + 1); continue; }
    const key = line.slice(0, hd), delim = line.slice(hd + 2);
    const end = lines.indexOf(delim, i + 1);
    if (end < 0) throw new Error(`구분자 ${delim} 닫힘 없음`);
    o[key] = lines.slice(i + 1, end).join("\n");
    i = end;
  }
  return o;
}

// ---------------------------------------------------------------- 시각 읽기

test("2.152.0 isoTime: 맞는 시각·깨진 시각·경계 경우 표", () => {
  const Z = Date.parse("2026-12-22T00:00:00Z");
  const ok = [
    ["2026-12-22T00:00:00Z", Z],
    ["2026-12-22T00:00:00.5Z", Z + 500],
    ["2026-12-22T00:00:00.123456789Z", Z + 123],
    ["2026-12-22T09:00:00+09:00", Z],
    ["2026-12-21T15:00:00-09:00", Z],
    ["2024-02-29T00:00:00Z", Date.parse("2024-02-29T00:00:00Z")],
    ["2000-02-29T00:00:00Z", Date.parse("2000-02-29T00:00:00Z")],
    ["2026-12-31T23:59:59Z", Date.parse("2026-12-31T23:59:59Z")],
    ["1970-01-01T00:00:00Z", 0],
    ["+275760-09-13T00:00:00.000Z", 8.64e15],    // [경계] Date가 표현하는 마지막 순간
    ["-271821-04-20T00:00:00.000Z", -8.64e15],   // [경계] 첫 순간
    ["+002026-12-22T00:00:00Z", Z],              // 6자리 확장 연도
    ["9999-12-31T23:59:59.999Z", Date.parse("9999-12-31T23:59:59.999Z")],
  ];
  for (const [v, want] of ok) assert.equal(isoTime(v), want, `읽어야 함: ${v}`);
  const bad = [
    "", "   ", null, undefined, NaN, 0, 1, -1, Infinity, -Infinity, Number.MAX_VALUE, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER,
    true, false, {}, [], ["2026-12-22T00:00:00Z"], new Date(Z), Symbol.iterator.description,
    "2026-12-22", "2026-12-22T00:00:00", "2026-12-22 00:00:00Z", "2026-12-22T00:00Z", "12/22/2026", "now", "2026",
    "2026-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-13-01T00:00:00Z", "2026-00-10T00:00:00Z", "2026-12-00T00:00:00Z",
    "2026-12-22T24:00:00Z", "2026-12-22T00:60:00Z", "2026-12-22T00:00:60Z", "2026-12-22T00:00:00+24:00", "2026-12-22T00:00:00+09:60",
    "+275760-09-13T00:00:00.001Z", "-271821-04-19T23:59:59.999Z", "-000000-01-01T00:00:00Z", "+999999-01-01T00:00:00Z",
    " 2026-12-22T00:00:00Z", "2026-12-22T00:00:00Z ", "2026-12-22T00:00:00Z\n", "2026-12-22T00:00:00.1234567890Z", "２０２６-12-22T00:00:00Z",
    "2026-12-22T00:00:00Z".repeat(1000),
  ];
  for (const v of bad) assert.ok(Number.isNaN(isoTime(v)), `깨진 시각이어야 함: ${String(typeof v === "string" ? JSON.stringify(v).slice(0, 60) : v)}`);
});

test("2.152.0 isoTime 한 벌: 건강검진·카나리·배포 확인이 같은 함수를 쓴다", () => {
  assert.equal(health.isoTime, isoTime, "health.mjs는 iso-time.mjs 것을 그대로 내보냄");
  const now = Date.parse("2026-12-22T12:00:00Z");
  // commitTime = isoTime + 미래 5분 이내는 now로, 넘으면 NaN, now가 숫자가 아니면 NaN — 앞 동작 그대로
  assert.equal(commitTime("2026-12-22T11:00:00Z", now), Date.parse("2026-12-22T11:00:00Z"));
  assert.equal(commitTime(new Date(now + 300000).toISOString(), now), now);
  assert.ok(Number.isNaN(commitTime(new Date(now + 300001).toISOString(), now)));
  assert.ok(Number.isNaN(commitTime("2026-02-30T00:00:00Z", now)));
  assert.ok(Number.isNaN(commitTime("2026-12-22T11:00:00Z", NaN)));
  // 달라진 점 하나: 6자리 확장 연도의 과거 시각도 읽는다(건강검진과 같게). 미래 확장 연도는 여전히 NaN.
  assert.equal(commitTime("+002026-12-22T11:00:00Z", now), Date.parse("2026-12-22T11:00:00Z"));
  assert.ok(Number.isNaN(commitTime("+275760-09-13T00:00:00.000Z", now)));
  for (const v of ["", null, undefined, 0, Number.MAX_VALUE]) assert.ok(Number.isNaN(commitTime(v, now)), String(v));
});

// ---------------------------------------------------------------- GitHub 출력 쓰기

test("2.152.0 outputBlock: 늘 여러 줄 형식, 값이 그대로 돌아옴(한 줄·여러 줄·빈 값·유니코드·아주 긴 값)", () => {
  const cases = {
    one: "true",
    multi: "첫 줄\n둘째 줄\n\n넷째 줄",
    empty: "",
    nul: null,
    undef: undefined,
    num: 0,
    bool: false,
    uni: "한글 ✅ 🚀 \u200b 𝔘𝔫𝔦",
    long: "가".repeat(1_000_000),
    longLines: Array.from({ length: 5000 }, (_, i) => `줄 ${i}`).join("\n"),
    eqs: "a=b=c",
    arrows: "x<<y",
    trailing: "끝에 줄바꿈\n",
    leading: "\n앞에 줄바꿈",
  };
  let text = "";
  for (const [k, v] of Object.entries(cases)) {
    const b = outputBlock(k, v);
    assert.match(b, new RegExp(`^${k}<<(ORCH_[0-9a-f]{16})\\n[\\s\\S]*\\n\\1\\n$`), k);
    text += b;
  }
  const o = parseGhOutput(text);
  for (const [k, v] of Object.entries(cases)) assert.equal(o[k], String(v ?? ""), k);
});

test("2.152.0 outputBlock: 값에 줄바꿈·가짜 출력·구분자 모양 줄이 있어도 다른 출력이 끼어들지 않음", () => {
  const evil = "정상\nevil=1\nrun<<X\nX\nORCH_0000000000000000\n끝";
  const o = parseGhOutput(outputBlock("prompt", evil) + outputBlock("run", "false"));
  assert.deepEqual(Object.keys(o), ["prompt", "run"]);
  assert.equal(o.prompt, evil);
  assert.equal(o.run, "false");
  // 구분자가 값의 한 줄과 겹치면 새로 뽑는다(\r\n·\r 줄도 한 줄로 봄)
  const seq = ["ORCH_aaaa", "ORCH_bbbb", "ORCH_cccc"];
  let i = 0;
  const b = outputBlock("k", "ORCH_aaaa\r\nORCH_bbbb\nx", () => seq[i++]);
  assert.equal(b, "k<<ORCH_cccc\nORCH_aaaa\r\nORCH_bbbb\nx\nORCH_cccc\n");
  // 구분자 줄과 같은 글자가 줄 가운데 있는 건 괜찮다(러너는 줄 전체를 비교)
  assert.equal(outputBlock("k", "앞 ORCH_aaaa 뒤", () => "ORCH_aaaa"), "k<<ORCH_aaaa\n앞 ORCH_aaaa 뒤\nORCH_aaaa\n");
  // 10번 다 겹치면 조용히 깨진 출력을 쓰지 않고 예외
  assert.throws(() => outputBlock("k", "ORCH_same", () => "ORCH_same"), /구분자/);
  // 이름이 형식을 깨면 예외(줄바꿈·=·<<·빈 이름·공백)
  for (const k of ["", "a b", "a\nb", "a=b", "a<<b", "1a", "가", null, undefined]) assert.throws(() => outputBlock(k, "v"), /출력 이름/, String(k));
  for (const k of ["run", "model_args", "limit_until", "tool-rules", "_x"]) assert.doesNotThrow(() => outputBlock(k, "v"), k);
});

test("2.152.0 writeOutput·writeOutputs·setOutput: 파일이 있으면 덧붙이고, 없으면 쓰지 않거나 표준 출력에 앞 200자", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ghout-"));
  const f = path.join(d, "out");
  fs.writeFileSync(f, "before=1\n");
  assert.equal(writeOutput("a", "x\ny", { GITHUB_OUTPUT: f }), true);
  assert.equal(writeOutputs({ run: true, args: "--model m", why: "" }, { GITHUB_OUTPUT: f }), true);
  assert.deepEqual(parseGhOutput(fs.readFileSync(f, "utf8")), { before: "1", a: "x\ny", run: "true", args: "--model m", why: "" });
  assert.equal(writeOutput("a", "x", {}), false);
  assert.equal(writeOutput("a", "x", { GITHUB_OUTPUT: "" }), false);
  assert.throws(() => writeOutput("bad key", "x", {}), /출력 이름/, "파일이 없어도 이름 검사는 함(내 컴퓨터에서도 잡힘)");
  const logs = [], orig = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    setOutput("k", "v".repeat(500), { tag: "retro", env: {} });
    setOutput("k2", "w", { env: {} });
    const saved = process.env.GITHUB_OUTPUT;
    delete process.env.GITHUB_OUTPUT;
    try { outputWriter("plan-next")("k3", null); } finally { if (saved !== undefined) process.env.GITHUB_OUTPUT = saved; }
  } finally { console.log = orig; }
  assert.deepEqual(logs, [`[retro] k=${"v".repeat(200)}`, "k2=w", "[plan-next] k3="]);
  setOutput("z", "1", { tag: "t", env: { GITHUB_OUTPUT: f } });
  assert.equal(parseGhOutput(fs.readFileSync(f, "utf8")).z, "1");
});

test("2.152.0 실제 CLI: 엔진처럼 scripts/orch를 다른 폴더로 복사해 돌려도 출력 쓰기를 찾고, 구분자 모양 줄이 든 지시도 그대로 넘김", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ghout-cli-"));
  const orch = path.join(d, "orch");
  fs.cpSync(HERE, orch, { recursive: true, filter: (s) => !s.endsWith(".test.mjs") });
  const out = path.join(d, "out");
  const prompt = "지시 첫 줄\nprompt<<EOF\nEOF\nrun=true\nORCH_deadbeefdeadbeef\n끝";
  fs.writeFileSync(path.join(d, "work-prompt.md"), prompt);
  fs.writeFileSync(out, "");
  const env = { ...process.env, RUNNER_TEMP: d, GITHUB_OUTPUT: out };
  execFileSync(process.execPath, [path.join(orch, "diag.mjs")], { cwd: d, env, stdio: "pipe" });
  execFileSync(process.execPath, [path.join(orch, "tools.mjs"), path.join(d, "none.json")], { cwd: d, env, stdio: "pipe" });
  execFileSync(process.execPath, [path.join(orch, "models.mjs"), "step-review"], { cwd: d, env, stdio: "pipe" });
  const o = parseGhOutput(fs.readFileSync(out, "utf8"));
  assert.equal(o.prompt, fs.readFileSync(path.join(d, "work-prompt.md"), "utf8"));
  assert.ok(o.prompt.includes("ORCH_deadbeefdeadbeef"));
  assert.equal(o.run, undefined, "값 속 run=true가 출력으로 새지 않음");
  assert.equal(o.tools, "");
  assert.ok(o.model && "args" in o && "why" in o, JSON.stringify(o).slice(0, 200));
});

// ---------------------------------------------------------------- AI JSON 답 읽기

test("2.152.0 parseAiJson 경우 표와 주간 회고가 같은 함수를 쓰는지", () => {
  const j = { summary: "요약", dataEnough: true, roles: [{ role: "PM", top: ["a"] }], proposals: [], agree: "", disagree: "" };
  const plain = JSON.stringify(j);
  const forms = {
    plain,
    fenced: "```json\n" + plain + "\n```",
    fencedUpper: "```JSON\n" + plain + "\n```",
    fencedBare: "```\n" + plain + "\n```",
    spaced: "\n\n  " + plain + "  \n",
    fencedSpaced: "  ```json\n" + plain + "\n```  \n",
  };
  for (const [k, t] of Object.entries(forms)) {
    assert.deepEqual(C.parseAiJson(t), j, k);
    assert.deepEqual(parseClaude(t), parseClaude(plain), `회고 Claude: ${k}`);
  }
  const broken = ["", "   ", null, undefined, "```json\n```", "```json\n" + plain.slice(0, 20), plain.slice(0, -1), plain + ",", "설명\n" + plain, plain + "\n설명", "{'a':1}", "```js\n" + plain + "\n```"];
  for (const t of broken) {
    assert.equal(C.parseAiJson(t), null, String(t).slice(0, 40));
    assert.equal(parseClaude(t), null, `회고 Claude: ${String(t).slice(0, 40)}`);
    assert.equal(parseCodex(t), null, `회고 Codex: ${String(t).slice(0, 40)}`);
  }
  const cx = { roles: [{ role: "검수", bottlenecks: ["b"], proposals: [] }], notes: "n" };
  assert.deepEqual(parseCodex("```json\n" + JSON.stringify(cx) + "\n```"), parseCodex(JSON.stringify(cx)));
  assert.equal(C.parseAiJson("```json\n" + JSON.stringify({ big: "x".repeat(500_000) }) + "\n```").big.length, 500_000);
  assert.equal(C.parseAiJson("123"), 123, "JSON이면 숫자도 그대로 — 모양 검사는 읽는 쪽 몫");
});

// ---------------------------------------------------------------- 같은 코드 다시 만들기 막기

function sources() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(p); }
      else if (e.name.endsWith(".mjs") && !e.name.endsWith(".test.mjs")) out.push(p);
    }
  };
  walk(SCRIPTS);
  return out.map((p) => ({ rel: path.relative(path.join(SCRIPTS, ".."), p).split(path.sep).join("/"), src: fs.readFileSync(p, "utf8") }));
}
const OUTPUT_ALLOW = new Set();   // 예외 없음(tests-needed.mjs도 #815 뒤 옮김)

test("2.152.0 소스 검사: GitHub 출력 쓰기는 gh-output.mjs 한 곳", () => {
  const hits = [];
  for (const { rel, src } of sources()) {
    if (rel === "scripts/orch/gh-output.mjs") continue;
    src.split("\n").forEach((line, i) => {
      const code = line.replace(/^\s*\/\/.*$/, "");
      if (/function\s+setOutput\b/.test(code)) hits.push(`${rel}:${i + 1} 자체 setOutput`);
      if (/appendFileSync\([^)]*GITHUB_OUTPUT/.test(code) && !OUTPUT_ALLOW.has(rel)) hits.push(`${rel}:${i + 1} $GITHUB_OUTPUT 직접 쓰기`);
      if (/<<\$\{/.test(code)) hits.push(`${rel}:${i + 1} 여러 줄 출력 구분자 직접 만들기`);
    });
  }
  assert.deepEqual(hits, [], "gh-output.mjs의 setOutput·writeOutput·writeOutputs를 쓴다");
  for (const rel of OUTPUT_ALLOW) {
    const src = fs.readFileSync(path.join(SCRIPTS, "..", rel), "utf8");
    assert.match(src, /appendFileSync\([^)]*GITHUB_OUTPUT/, `${rel}: 이제 직접 쓰지 않으면 OUTPUT_ALLOW에서 지운다`);
  }
});

test("2.152.0 소스 검사: 엄격한 시각 읽기는 iso-time.mjs 한 곳", () => {
  const hits = [];
  for (const { rel, src } of sources()) {
    if (rel === "scripts/orch/iso-time.mjs") continue;
    if (/daysInMonth\s*=|function\s+daysInMonth/.test(src)) hits.push(`${rel}: 달의 날 수 직접 계산`);
    if (src.includes(String.raw`(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?`)) hits.push(`${rel}: ISO 시각 정규식 복사`);
    if (/export function isoTime\b|const isoTime\s*=/.test(src)) hits.push(`${rel}: isoTime 재정의`);
  }
  assert.deepEqual(hits, [], "iso-time.mjs의 isoTime을 쓴다");
});

test("2.152.0 소스 검사: AI JSON 답 다듬기는 core.mjs aiJsonText 한 곳", () => {
  const hits = [];
  for (const { rel, src } of sources()) {
    if (rel === "scripts/orch/core.mjs") continue;
    // 답 전체를 감싼 코드 블록 벗기기(앞 ```json·뒤 ```). plan-next의 "다른 json 블록을 text로 바꾸기"는 다른 일이라 안 걸림.
    if (src.includes("replace(/^```(?:json)?") || /replace\(\/```\\s\*\$\//.test(src)) hits.push(`${rel}: 코드 블록 벗기기 복사`);
  }
  assert.deepEqual(hits, [], "core.mjs의 aiJsonText·parseAiJson을 쓴다");
  assert.match(fs.readFileSync(path.join(SCRIPTS, "retro.mjs"), "utf8"), /parseJsonText = \(t\) => C\.parseAiJson\(t\)/);
});

test("2.159.0 소스 검사: 표식 <!-- orch-…:v1 {json} --> 쓰기·읽기는 markers.mjs 한 곳", () => {
  const hits = [];
  for (const { rel, src } of sources()) {
    if (rel === "scripts/orch/markers.mjs") continue;
    src.split("\n").forEach((line, i) => {
      const code = line.replace(/^\s*(\/\/|\*).*$/, "");
      // 쓰기: 표식 안에 JSON을 직접 넣음(JSON.stringify 또는 미리 만든 json 변수)
      if (/<!-- orch-[\w-]+/.test(code) && /JSON\.stringify/.test(code)) hits.push(`${rel}:${i + 1} 표식 JSON 직접 쓰기`);
      if (/<!-- orch-[\w-]+(?::v\d+)? \$\{(?:json|save|data|marker)\b/.test(code)) hits.push(`${rel}:${i + 1} 표식 JSON 직접 쓰기`);
      if (/\$\{JSON\.stringify\(.*\)\} -->/.test(code)) hits.push(`${rel}:${i + 1} 표식 JSON 직접 쓰기(앞부분 상수 + JSON)`);
      // 읽기: 표식 뒤 JSON을 정규식으로 잡음 — (\{…}) 또는 ([\s\S]*?) 꼴. sha 표식([a-f0-9]{40})은 JSON이 아니라 해당 없음.
      if (/orch-[\w-]+(?::v\d+)? \((?:\\\{|\[\\s\\S\])/.test(code)) hits.push(`${rel}:${i + 1} 표식 JSON 직접 읽기`);
    });
  }
  assert.deepEqual(hits, [], "markers.mjs의 writeMarker·readMarker(s)·lastMarker·planState를 쓴다");
});

test("2.159.0 소스 검사: 한국 시각(UTC+9) 계산은 iso-time.mjs 한 곳", () => {
  const hits = [];
  for (const { rel, src } of sources()) {
    if (rel === "scripts/orch/iso-time.mjs") continue;
    src.split("\n").forEach((line, i) => {
      const code = line.replace(/^\s*(\/\/|\*).*$/, "");
      if (/\b9\s*\*\s*(?:3_?600(?:_?000|e3)?|60\s*\*\s*60)\b/.test(code)) hits.push(`${rel}:${i + 1} 9시간 직접 계산`);
      if (/\b32_?400(?:_?000)?\b/.test(code)) hits.push(`${rel}:${i + 1} 9시간(초·밀리초) 숫자`);
      if (/Asia\/Seoul/.test(code)) hits.push(`${rel}:${i + 1} 시간대 이름 직접 쓰기`);
    });
  }
  assert.deepEqual(hits, [], "iso-time.mjs의 kst·kstDay·kstDate·kstHour·kstWall·KST_OFFSET을 쓴다");
});
