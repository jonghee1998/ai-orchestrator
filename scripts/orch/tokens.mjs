#!/usr/bin/env node
// Claude 토큰 사용량 한 줄 (엔진 2.19.0, 개선 6번). claude-code-action 실행 기록의 result 메시지에서 읽는다.
//   node scripts/orch/tokens.mjs <역할> <execution-output.json>
//   → 로그에 `[orch-tokens] {"role":…}` 한 줄(형식 고정 — 나중에 회고가 모을 때 이 줄을 읽는다),
//     실행 요약($GITHUB_STEP_SUMMARY)에 표 한 줄, GITHUB_OUTPUT tokens=<한 줄>.
//   2.90.0: GITHUB_OUTPUT artifact=<이름>와 $RUNNER_TEMP/orch-tokens.json — 워크플로가 아티팩트로 올리고 허브 속도 기록이 모은다.
// 실패해도 워크플로를 멈추지 않는다(기록용). 프롬프트·응답 내용은 담지 않고 숫자만 쓴다.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { writeOutput } from "./gh-output.mjs";   // 2.152.0: GitHub 출력 쓰기 한 곳
import { safeShape, deniedCalls, commandNames, WRITE_TOOLS } from "./tools.mjs";
import { isTestPath, inTestDir } from "./test-files.mjs";

/** 실행 기록의 마지막 result 메시지(한 파일에 이어 붙인 기록이면 가장 늦은 실행). */
const lastResult = (messages) => (Array.isArray(messages) ? [...messages].reverse().find((m) => m?.type === "result") : undefined);

/** 2.197.0: 이 실행의 지문. 같은 잡에서 앞 Claude 단계가 이미 적은 기록과 같은지 볼 때 쓴다. */
export const resultKey = (messages) => {
  const r = lastResult(messages);
  return r ? crypto.createHash("sha256").update(JSON.stringify(r)).digest("hex") : "";
};

const num = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

/** @returns {null | {role: string, models: string[], input: number, output: number, cacheRead: number, cacheWrite: number, cacheWrite1h?: number, turns: number|null, seconds: number|null}} */
export function summarizeTokens(role, messages) {
  const result = lastResult(messages);
  const u = result?.usage;
  if (!u || typeof u !== "object") return null;
  const models = Object.keys(result.modelUsage ?? {}).filter((k) => /^[\w.\-[\]]{1,60}$/.test(k)).slice(0, 4);
  return {
    role: String(role ?? "").replace(/[^\w-]/g, "").slice(0, 30) || "unknown",
    models,
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
    // 2.197.0: 그중 1시간 보관으로 쓴 몫(값이 입력의 2배, 5분 보관은 1.25배). 기록에 구분이 없으면 넣지 않는다.
    ...(Number.isFinite(u.cache_creation?.ephemeral_1h_input_tokens) ? { cacheWrite1h: Math.min(num(u.cache_creation.ephemeral_1h_input_tokens), num(u.cache_creation_input_tokens)) } : {}),
    turns: Number.isFinite(result.num_turns) ? result.num_turns : null,
    seconds: Number.isFinite(result.duration_ms) ? Math.round(result.duration_ms / 1000) : null,
  };
}

const k = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : String(n));

/** 모델 묶음: 보조(haiku)가 아닌 첫 모델로 정한다. opus·sonnet·fable·haiku·other. */
export function modelFamily(models) {
  const list = Array.isArray(models) ? models : [];
  const main = list.find((m) => !/haiku/i.test(m)) ?? list[0] ?? "";
  const m = /(opus|sonnet|fable|mythos|haiku)/i.exec(main);
  return m ? m[1].toLowerCase().replace("mythos", "fable") : "other";
}

/**
 * 2.90.0: 아티팩트 이름에 숫자를 담아 둔다 — 허브의 매일 속도 기록(scripts/speed.mjs)이 로그를 하나씩 받지 않고
 * 아티팩트 목록 한 번으로 모은다. 이름 형식(바꾸면 speed.parseTokenArtifact도 같이):
 *   orch-tokens_<역할>_<모델묶음>_<입력>_<출력>_<캐시읽기>_<캐시쓰기>_<턴>_<초>_<job>_<시도>[_w1h<캐시쓰기 중 1시간 몫>]
 * 2.197.0: 맨 뒤 w1h — 없는 옛 기록은 모두 1시간 보관이었다(엔진이 5분으로 정하기 전).
 */
export function artifactName(s, env = {}) {
  if (!s) return "";
  const n = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const job = String(env.GITHUB_JOB ?? "job").replace(/[^\w-]/g, "").slice(0, 30) || "job";
  const attempt = String(env.GITHUB_RUN_ATTEMPT ?? "1").replace(/\D/g, "") || "1";
  return ["orch-tokens", s.role, modelFamily(s.models), n(s.input), n(s.output), n(s.cacheRead), n(s.cacheWrite), n(s.turns ?? 0), n(s.seconds ?? 0), job, attempt, ...(s.cacheWrite1h == null ? [] : [`w1h${n(s.cacheWrite1h)}`])].join("_");
}

export function formatTokens(s) {
  if (!s) return "";
  return `🔢 토큰(${s.role}${s.models.length ? `, ${s.models.join("·")}` : ""}): 입력 ${k(s.input)} · 출력 ${k(s.output)} · 캐시 읽기 ${k(s.cacheRead)} · 캐시 쓰기 ${k(s.cacheWrite)}${s.turns != null ? ` · 턴 ${s.turns}` : ""}${s.seconds != null ? ` · ${s.seconds}초` : ""}`;
}

const kc = (n) => (n >= 1000 ? `${Math.round(n / 1000)}천` : String(n));

/**
 * 2.197.0: 무엇을 읽느라 토큰을 썼나 — 도구 결과 글자 수를 파일·명령 모양별로 모은다(요청마다 다시 보내므로 큰 결과가 곧 비용).
 * 저장소 안 파일 이름과 명령 모양만 남긴다(내용·값·밖 경로는 안 남김).
 * @returns {null | {requests: number, chars: number, rows: {label: string, n: number, chars: number}[], denied: string[]}}
 */
export function readReport(messages, { cwd = process.cwd() } = {}) {
  if (!Array.isArray(messages)) return null;
  const label = new Map(), reqs = new Set(), rows = new Map();
  let chars = 0;
  const root = `${path.posix.resolve(cwd)}/`;
  // 저장소 안 경로만 이름을 남긴다: ../·~가 섞여도 펴서 본다(자체 검수 2.197.0)
  const inside = (f) => {
    if (f.startsWith("~")) return null;
    const abs = path.posix.resolve(cwd, f);
    return abs.startsWith(root) ? abs.slice(root.length) : null;
  };
  const name = (c) => {
    if (c.name === "Read" && typeof c.input?.file_path === "string") {
      return `Read ${inside(c.input.file_path)?.slice(0, 90) ?? "(저장소 밖)"}`.replace(/[^\p{L}\p{N} _./()[\]@-]/gu, "?");
    }
    if (c.name === "Bash") return `Bash(${safeShape(c.input?.command)})`;
    return String(c.name).replace(/[^\w.-]/g, "").slice(0, 40);
  };
  for (const m of messages) {
    const content = m?.message?.content;
    if (m?.type === "assistant") { if (m.message?.id) reqs.add(m.message.id); if (Array.isArray(content)) for (const c of content) if (c?.type === "tool_use" && c.id) label.set(c.id, name(c)); }
    if (m?.type !== "user" || !Array.isArray(content)) continue;
    for (const c of content) {
      if (c?.type !== "tool_result") continue;
      const text = typeof c.content === "string" ? c.content.length : Array.isArray(c.content) ? c.content.reduce((x, y) => x + (typeof y?.text === "string" ? y.text.length : 0), 0) : 0;
      const key = label.get(c.tool_use_id) ?? "?";
      const row = rows.get(key) ?? { label: key, n: 0, chars: 0 };
      row.n++; row.chars += text; chars += text;
      rows.set(key, row);
    }
  }
  if (!reqs.size) return null;
  return { requests: reqs.size, chars, rows: [...rows.values()].sort((a, b) => b.chars - a.chars), denied: deniedCalls(lastResult(messages)?.permission_denials) };
}

export function formatRead(r, top = 8) {
  if (!r) return "";
  const big = r.rows.slice(0, top).filter((x) => x.chars > 0).map((x) => `${x.label} ${kc(x.chars)}자${x.n > 1 ? `(${x.n}번)` : ""}`);
  return `요청 ${r.requests}번 · 도구 결과 ${kc(r.chars)}자${big.length ? ` · 큰 것: ${big.join(", ")}` : ""}${r.denied.length ? ` · 막힌 호출: ${r.denied.slice(0, 8).join(", ")}` : ""}`;
}

/** 2.197.0: 이 실행이 쓴 명령 이름과 횟수(많은 순). 허용 목록을 실제로 막기 전에 꼭 필요한 읽기 명령을 가려내고, 수상한 명령이 있었는지 보는 기록. */
export function commandReport(messages) {
  const n = new Map();
  let calls = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    const content = m?.type === "assistant" ? m.message?.content : null;
    for (const c of Array.isArray(content) ? content : []) {
      if (c?.type !== "tool_use" || c.name !== "Bash") continue;
      calls++;
      for (const w of commandNames(c.input?.command)) n.set(w, (n.get(w) ?? 0) + 1);
    }
  }
  if (!calls) return "";
  return `Bash ${calls}번 · ${[...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([w, x]) => `${w} ${x}`).join(", ")}`;
}

/**
 * 2.249.0 [시간]: AI가 어디에 글을 쓰나 — 쓴 글자 수를 종류별로 모은다. 구현 시간의 대부분은 AI가 글을 쓰는 시간인데(12-22~24 구현 85번, 한 번에 출력 약 2만 6천 토큰)
 * 그 글이 경우 표·요약인지, 테스트인지, 코드인지 기록이 없었다. 종류 이름과 글자 수만 남긴다(내용·파일 이름은 안 남김).
 * 실행 기록에 안 보이는 생각은 글자 수로 셀 수 없다 — 출력 토큰([orch-tokens])과 견줘서 본다.
 * solo/calls: 도구를 부른 요청 중 하나만 부른 요청 수(한 번에 여러 개를 부르면 요청이 줄어든다).
 */
export const WRITE_KINDS = ["경우 표", "요약", "검수 결과", "기타 .orch", "테스트", "문서", "코드", "명령", "읽기·찾기", "말", "생각", "기타"];
export function writeKind(file) {
  const f = String(file ?? "").replace(/\\/g, "/");
  const o = /(?:^|\/)\.orch\/(.+)$/.exec(f)?.[1];
  if (o) return /^CASES\.md$/i.test(o) ? "경우 표" : /^SUMMARY\.md$/i.test(o) ? "요약" : /^(?:PRE)?REVIEW(?:-2)?\.json$/i.test(o) ? "검수 결과" : "기타 .orch";
  if (!f) return "기타";
  if (isTestPath(f) || inTestDir(f)) return "테스트";
  return /\.(?:mdx?|txt)$/i.test(f) || /(?:^|\/)docs\//i.test(f) ? "문서" : "코드";
}
export function writeReport(messages) {
  const chars = new Map(), tools = new Map();
  const len = (v) => (typeof v === "string" ? v.length : v == null ? 0 : (JSON.stringify(v) ?? "").length);
  const add = (k, n) => { if (n > 0) chars.set(k, (chars.get(k) ?? 0) + n); };
  let seq = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    const content = m?.type === "assistant" ? m.message?.content : null;
    if (!Array.isArray(content)) continue;
    const id = m.message?.id ?? `?${seq++}`;   // 한 요청의 글·도구 호출은 같은 id로 나뉘어 온다
    for (const c of content) {
      if (c?.type === "text") add("말", len(c.text));
      else if (c?.type === "thinking") add("생각", len(c.thinking));
      else if (c?.type === "tool_use") {
        tools.set(id, (tools.get(id) ?? 0) + 1);
        const i = c.input ?? {};
        if (WRITE_TOOLS.has(c.name)) add(writeKind(i.file_path ?? i.notebook_path), len(i));
        else add(c.name === "Bash" ? "명령" : ["Read", "Grep", "Glob", "LS"].includes(c.name) ? "읽기·찾기" : "기타", len(i));
      }
    }
  }
  if (!chars.size) return null;
  const n = [...tools.values()];
  return { total: [...chars.values()].reduce((a, b) => a + b, 0), rows: WRITE_KINDS.filter((k) => chars.has(k)).map((k) => [k, chars.get(k)]), calls: n.length, solo: n.filter((x) => x === 1).length };
}
export const formatWrite = (w) => (w ? `쓴 글 ${w.total}자 · ${w.rows.map(([k, n]) => `${k} ${n}`).join(", ")}${w.calls ? ` · 도구 부른 요청 ${w.calls}번 중 하나만 부른 것 ${w.solo}번` : ""}` : "");

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [role, file] = process.argv.slice(2);
  let s = null, again = false, read = "", cmds = "", wrote = "";
  // 2.197.0: Claude 단계가 시작도 못 하고 실패하면(사용량 한도) 앞 단계의 실행 기록이 그대로 남아 있다 — 같은 기록을 두 번 세지 않는다
  // (12-22 퀀트 #634 3단계: 구현 $2.37이 '미리 검수'로 한 번 더 적힘).
  const seenFile = process.env.RUNNER_TEMP ? `${process.env.RUNNER_TEMP}/orch-tokens-seen` : "";
  try {
    if (file && fs.existsSync(file)) {
      const messages = JSON.parse(fs.readFileSync(file, "utf8"));
      s = summarizeTokens(role, messages);
      try { read = formatRead(readReport(messages)); } catch (e) { console.error(`[orch-read] ${e.message}`); }
      try { cmds = commandReport(messages); } catch (e) { console.error(`[orch-cmd] ${e.name}`); }
      try { wrote = formatWrite(writeReport(messages)); } catch (e) { console.error(`[orch-write] ${e.name}`); }
      const key = s ? resultKey(messages) : "";
      const seen = seenFile && fs.existsSync(seenFile) ? fs.readFileSync(seenFile, "utf8").split("\n") : [];
      again = Boolean(key) && seen.includes(key);
      if (key && !again && seenFile) fs.appendFileSync(seenFile, `${key}\n`);
    }
  } catch (e) {
    console.error(`[orch-tokens] could not read: ${e.message}`);
  }
  if (again) {
    console.log("[orch-tokens] (앞 단계와 같은 기록 — 이번 Claude 실행 기록이 없어 다시 적지 않음)");
  } else if (!s) {
    console.log("[orch-tokens] (no record)");
  } else {
    console.log(`[orch-tokens] ${JSON.stringify(s)}`);
    if (read) console.log(`[orch-read] ${read}`);
    if (cmds) console.log(`[orch-cmd] ${s.role}: ${cmds}`);
    if (wrote) console.log(`[orch-write] ${s.role}: ${wrote}`);
    const line = formatTokens(s);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${line}\n`);
    writeOutput("tokens", line);
    // 2.90.0: 매일 속도 기록이 모으는 작은 아티팩트(숫자는 이름에, 파일엔 같은 한 줄). 올리기는 워크플로의 다음 단계.
    if (process.env.GITHUB_OUTPUT && process.env.RUNNER_TEMP) {
      fs.writeFileSync(`${process.env.RUNNER_TEMP}/orch-tokens.json`, JSON.stringify(s));
      writeOutput("artifact", artifactName(s, process.env));
    }
  }
}
