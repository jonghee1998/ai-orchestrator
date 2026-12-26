// GitHub Actions 출력($GITHUB_OUTPUT)을 쓰는 단 한 곳. 값은 늘 여러 줄 형식으로 쓴다(값에 줄바꿈이 섞여도 다른 출력이 끼어들지 않게).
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

/** 쓰거나, $GITHUB_OUTPUT이 없으면(내 컴퓨터에서 돌릴 때) 앞 200자를 표준 출력에. tag가 있으면 "[tag] " 머리. */
export function setOutput(key, value, { tag = "", env = process.env } = {}) {
  if (writeOutput(key, value, env)) return;
  console.log(`${tag ? `[${tag}] ` : ""}${key}=${String(value ?? "").slice(0, 200)}`);
}

/** 스크립트마다 머리만 다른 setOutput. */
export const outputWriter = (tag = "") => (key, value) => setOutput(key, value, { tag });
