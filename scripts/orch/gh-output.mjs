// 2.152.0: GitHub Actions 출력($GITHUB_OUTPUT) 쓰기 한 곳. 전에는 스크립트마다 setOutput을 따로 가졌다(11벌 + 한 줄 쓰기 여러 곳).
// 의존 없음(node 기본 모듈만) — 허브 스크립트·엔진(scripts/orch를 $RUNNER_TEMP/orch로 복사) 어디서든 그대로 읽힌다.
// 같은 코드를 다시 만들면 scripts/orch/shared-helpers.test.mjs가 막는다.
//
// 가장 안전한 방식 하나로 맞춤:
// - 값은 늘 여러 줄 형식(key<<구분자 … 구분자)으로 쓴다. 한 줄 형식(key=값)은 값에 줄바꿈이 섞이면 다른 출력을 끼워 넣을 수 있다.
// - 구분자는 crypto 난수(Math.random 아님)이고, 값 안에 같은 줄이 있으면 새로 뽑는다(값이 구분자 줄에서 잘리지 않게).
// - 출력 이름은 글자·숫자·_·- 만 받는다(이름에 줄바꿈·=·<< 가 들어가면 형식이 깨짐).
import fs from "node:fs";
import crypto from "node:crypto";

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const newDelim = () => `ORCH_${crypto.randomBytes(8).toString("hex")}`;

/** 출력 한 개의 글(파일에 그대로 덧붙임). makeDelim은 시험용. 구분자가 값의 한 줄과 겹치면 다시 뽑고, 10번 겹치면 예외. */
export function outputBlock(key, value, makeDelim = newDelim) {
  const k = String(key ?? "");
  if (!KEY_RE.test(k)) throw new Error(`잘못된 출력 이름: ${JSON.stringify(k)}`);
  const v = String(value ?? "");
  const lines = new Set(v.split(/\r\n|\r|\n/));
  for (let i = 0; i < 10; i++) {
    const d = makeDelim();
    if (KEY_RE.test(d) && !lines.has(d)) return `${k}<<${d}\n${v}\n${d}\n`;
  }
  throw new Error(`출력 ${k}: 값과 겹치지 않는 구분자를 만들지 못함`);
}

/** $GITHUB_OUTPUT이 있으면 덧붙이고 true, 없으면 아무것도 안 하고 false. */
export function writeOutput(key, value, env = process.env) {
  const block = outputBlock(key, value);
  if (!env.GITHUB_OUTPUT) return false;
  fs.appendFileSync(env.GITHUB_OUTPUT, block);
  return true;
}

/** 여러 출력을 한 번에(순서대로). */
export function writeOutputs(pairs, env = process.env) {
  let wrote = false;
  for (const [k, v] of Object.entries(pairs)) wrote = writeOutput(k, v, env) || wrote;
  return wrote;
}

/** 쓰거나, $GITHUB_OUTPUT이 없으면(내 컴퓨터에서 돌릴 때) 앞 200자를 표준 출력에. tag가 있으면 "[tag] " 머리. */
export function setOutput(key, value, { tag = "", env = process.env } = {}) {
  if (writeOutput(key, value, env)) return;
  console.log(`${tag ? `[${tag}] ` : ""}${key}=${String(value ?? "").slice(0, 200)}`);
}

/** 스크립트마다 머리만 다른 setOutput. */
export const outputWriter = (tag = "") => (key, value) => setOutput(key, value, { tag });
