// 상황판 구조 그림이 엔진을 따라오는지. 어긋나면 내보내지 못한다.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { figure, jobs, match } from "../figure.mjs";
import { ASKS } from "../state.mjs";

const root = new URL("..", import.meta.url), read = (f) => fs.readFileSync(new URL(f, root), "utf8");
/** 엔진 폴더를 베껴 한 곳을 바꾼 뒤 그림을 뽑는다. */
function after(file, from, to) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "figure-"));
  fs.cpSync(root, dir, { recursive: true });
  const text = read(file); assert.ok(text.includes(from), `${file}에 ${from}이 없음`);
  fs.writeFileSync(path.join(dir, file), text.replace(from, () => to));
  return JSON.parse(execFileSync("node", [path.join(dir, "figure.mjs")], { encoding: "utf8", stdio: "pipe" }));
}
const said = (f) => JSON.stringify(f);

test("워크플로의 자리와 여쭙는 경우가 모두 그림에 있다", () => {
  const yml = read("../.github/workflows/next.yml");
  match("워크플로의 자리", [...yml.slice(yml.indexOf("\njobs:")).matchAll(/^ {2}(\w+):$/gm)].map((m) => m[1]), jobs());
  const code = fs.readdirSync(root).filter((f) => f.endsWith(".mjs") && !["state.mjs", "figure.mjs"].includes(f)).map(read).join("\n");
  assert.deepEqual(ASKS.filter((k) => !new RegExp(`ask\\(gh, [^\\n]*"${k}"`).test(code)), [], "엔진이 더는 묻지 않는 물음");
});
test("엔진 값을 바꾸면 그림이 따라 바뀐다", () => {
  const now = said(figure());
  for (const [file, from, to, want] of [
    ["claude.mjs", "make: 150", "make: 90", "한 번에 최대 1시간 30분"], ["tests.mjs", "MINUTES = 8", "MINUTES = 12", "최대 12분 실행"], ["next.mjs", "CI_WAIT = 35", "CI_WAIT = 50", "한 번에 최대 50분"],
    ["next.mjs", "dollars: 80", "dollars: 70", "$140에서"], ["next.mjs", "STUCK = 2", "STUCK = 3", "세 번 연속"], ["switches.mjs", "gpt-6.3-", "gpt-9.9-", "검수: GPT-9.9 Astra"], ["switches.mjs", "opus-5-6", "opus-9-9", "Opus 9.9"], ["codex.mjs", "LOGIN_DAYS = 5", "LOGIN_DAYS = 6", "6일마다 자동으로 갱신"], ["switches.mjs", 'make: "sonnet"', 'make: "opus"', "구현: Opus"],
    ["caller/orch.yml", "*/20 ", "*/30 ", "30분마다 멈춘 작업"], ["secrets.mjs", '["주민등록번호"', '["여권번호"', "여권번호"], ["meter.mjs", "opus: [4,", "opus: [7,", "입력 $7"], ["photos.mjs", "SHOW = 6", "SHOW = 9", "최대 9장"], ["shots.mjs", '"크롬", 390', '"크롬", 412', "크롬 412"], ["week.mjs", "CAP = 50", "CAP = 45", "않으면 45%"],
    ["scope.mjs", "a.do ? 6", "a.do ? 8", "새 테스트 최대 8개"], ["scope.mjs", '".sql"', '".ddl"', ".ddl"], ["scope.mjs", "more: 3", "more: 5", "완료 조건을 최대 5개"],
  ]) { assert.ok(!now.includes(want), want); assert.ok(said(after(file, from, to)).includes(want), want); }
  const f = after("scope.mjs", "askMerge: !!a.risk", "askMerge: !!(a.risk || a.store)");   // 거치는 단계도 route에서 셈한다
  assert.deepEqual(f.sections[0].steps.find((s) => s.id === "final").on, ["see", "store", "risk"]);
  assert.match(f.sections[0].paths.store.summary, /^승인 2번/);
});
test("엔진에 생긴 것이 그림에 없으면 멈춘다", () => {
  for (const [file, from, to] of [
    ["scope.mjs", "askMerge: !!a.risk,", "askMerge: !!a.risk, askLegal: false,"], ["scope.mjs", '{ key: "risk"', '{ key: "speed", name: "빠르기", ask: "" },\n  { key: "risk"'], ["scope.mjs", '4: { name:', '5: { name: "새 까닭", how: "" },\n  4: { name:'], ["scope.mjs", '그대로: { what:', '느림: { what: "" },\n  그대로: { what:'],
    ["state.mjs", 'final: "좋으면" }', 'final: "좋으면", late: "" }'], ["card.mjs", '"그대로 둘 것"]', '"그대로 둘 것", "마감"]'],
    ["next.mjs", "export const STUCK = 2;", "export const STUCK = 2, LATE = 3;"], ["photos.mjs", "const rank", "const TOO_MANY = 4;\nconst rank"], ["next.mjs", '"gone", "lost"]', '"gone", "lost", "sleep"]'], ["pixels.mjs", "UNSEEN", "FAINT"],
    ["switches.mjs", 'review: "astra" }', 'review: "astra", plan: "opus" }'], ["claude.mjs", "\n  review: {", "\n  plan: { allow: [], deny: [] },\n  review: {"],
  ]) assert.throws(() => after(file, from, to), /구조 그림/, `${file}: ${to}`);
});
