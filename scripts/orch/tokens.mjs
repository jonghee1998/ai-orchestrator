#!/usr/bin/env node
// Claude 토큰 사용량 한 줄 (엔진 2.19.0, 개선 6번). claude-code-action 실행 기록의 result 메시지에서 읽는다.
//   node scripts/orch/tokens.mjs <역할> <execution-output.json>
//   → 로그에 `[orch-tokens] {"role":…}` 한 줄(형식 고정 — 나중에 회고가 모을 때 이 줄을 읽는다),
//     실행 요약($GITHUB_STEP_SUMMARY)에 표 한 줄, GITHUB_OUTPUT tokens=<한 줄>.
//   2.90.0: GITHUB_OUTPUT artifact=<이름>와 $RUNNER_TEMP/orch-tokens.json — 워크플로가 아티팩트로 올리고 허브 속도 기록이 모은다.
// 실패해도 워크플로를 멈추지 않는다(기록용). 프롬프트·응답 내용은 담지 않고 숫자만 쓴다.
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const num = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

/** @returns {null | {role: string, models: string[], input: number, output: number, cacheRead: number, cacheWrite: number, turns: number|null, seconds: number|null}} */
export function summarizeTokens(role, messages) {
  const list = Array.isArray(messages) ? messages : [];
  const result = [...list].reverse().find((m) => m?.type === "result");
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
 *   orch-tokens_<역할>_<모델묶음>_<입력>_<출력>_<캐시읽기>_<캐시쓰기>_<턴>_<초>_<job>_<시도>
 */
export function artifactName(s, env = {}) {
  if (!s) return "";
  const n = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const job = String(env.GITHUB_JOB ?? "job").replace(/[^\w-]/g, "").slice(0, 30) || "job";
  const attempt = String(env.GITHUB_RUN_ATTEMPT ?? "1").replace(/\D/g, "") || "1";
  return ["orch-tokens", s.role, modelFamily(s.models), n(s.input), n(s.output), n(s.cacheRead), n(s.cacheWrite), n(s.turns ?? 0), n(s.seconds ?? 0), job, attempt].join("_");
}

export function formatTokens(s) {
  if (!s) return "";
  return `🔢 토큰(${s.role}${s.models.length ? `, ${s.models.join("·")}` : ""}): 입력 ${k(s.input)} · 출력 ${k(s.output)} · 캐시 읽기 ${k(s.cacheRead)} · 캐시 쓰기 ${k(s.cacheWrite)}${s.turns != null ? ` · 턴 ${s.turns}` : ""}${s.seconds != null ? ` · ${s.seconds}초` : ""}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [role, file] = process.argv.slice(2);
  let s = null;
  try {
    if (file && fs.existsSync(file)) s = summarizeTokens(role, JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (e) {
    console.error(`[orch-tokens] could not read: ${e.message}`);
  }
  if (!s) {
    console.log("[orch-tokens] (no record)");
  } else {
    console.log(`[orch-tokens] ${JSON.stringify(s)}`);
    const line = formatTokens(s);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${line}\n`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `tokens=${line}\n`);
    // 2.90.0: 매일 속도 기록이 모으는 작은 아티팩트(숫자는 이름에, 파일엔 같은 한 줄). 올리기는 워크플로의 다음 단계.
    if (process.env.GITHUB_OUTPUT && process.env.RUNNER_TEMP) {
      fs.writeFileSync(`${process.env.RUNNER_TEMP}/orch-tokens.json`, JSON.stringify(s));
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `artifact=${artifactName(s, process.env)}\n`);
    }
  }
}
