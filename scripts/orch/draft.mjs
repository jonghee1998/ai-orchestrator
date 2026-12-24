// 2.253.0 [시간]: 계획을 감사받는 동안 첫 스텝의 초안을 미리 쓴다(스위치 ORCH_DRAFT, 기본 끔 — 시험장에서 앞뒤를 잰 뒤 정한다).
// 계기: 감사와 고치기가 끝날 때까지 구현 AI가 기다렸다(12-24 끝난 계획 11개 평균 29.7분 중 감사·고치기 5.5분).
// 어떻게: 1라운드 감사와 나란히 도는 잡이 지금 계획으로 첫 스텝을 써서 갈래 orch/draft-N에 올린다(구현 워크플로를 스텝 이름 draft로 부름 — 권한·도구·설치가 구현과 똑같다). 계획이 시작되면 구현 준비(main.mjs prepare)가
// 그 초안을 작업 폴더에 풀어 놓고, 구현 AI에게 '감사로 바뀐 곳만 맞추고 완료 기준을 하나씩 확인하라'고 한다.
// 무엇이 그대로인가: 초안은 어디에도 합쳐지지 않는다. 감사·미리 검수·정식 검수·CI·반영 조건은 그대로이고, 엔진 상태도 바뀌지 않는다.
// 초안이 없거나 실패했거나 지금 코드에 안 얹히면 예전처럼 처음부터 쓴다. 재발 방지: draft.test.
//   준비 = main.mjs prepare가 startDraft를 부름, node draft.mjs save = 쓴 것을 갈래에 올림(실패해도 '실패' 표시를 올려 구현 준비가 기다리지 않게)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as C from "./core.mjs";
import { readMarker, writeMarker } from "./markers.mjs";
import { TIMERS } from "./reconcile.mjs";
import { joinBody, joinOn } from "./join-steps.mjs";
import { withTestSwitches } from "./test-switches.mjs";
import { selfWritten } from "./work-source.mjs";

export function draftOn(e = {}) {
  return /^(on|true|1)$/i.test(String(withTestSwitches(e).ORCH_DRAFT ?? "").trim());
}
/** 구현 워크플로에 넘기는 스텝 이름. 숫자가 아니라서 진짜 스텝의 실행과 섞이지 않는다. */
export const DRAFT_STEP = "draft";
export const isDraftTitle = (title) => /^claude-work #\d+ implement step draft\b/.test(title ?? "");
/** 설치에 쓰이는 파일. 구현 AI를 부르기 전에 설치하므로, 확인하지 않은 변경이 미리 들어 있으면 진짜 구현의 설치부터 깨진다. */
const DEPS_FILE = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|\.npmrc|(requirements|constraints)[^/]*\.txt|pyproject\.toml)$|(^|\/)requirements\/[^/]+\.txt$/;
export const draftBranch = (n) => `orch/draft-${n}`;

/** 시작할 때 쓸 계획(이어지는 스텝을 합친 뒤)과 그 첫 스텝. 못 읽으면 null. */
export function firstStep(body, e = {}) {
  const p = (joinOn(e) ? joinBody(body)?.plan : null) ?? ((x) => (x.ok ? x.plan : null))(C.parsePlan(body));
  return p ? { plan: p, step: p.steps[0] } : null;
}

/** 초안을 쓰지 않는 까닭. 써도 되면 null. running: 지금 도는 다른 계획 수(모르면 null). */
export function draftWhyNot({ on, auto, issue, round, running, e = {} }) {
  if (!on) return "스위치 꺼짐";
  if (!auto) return "자동 모드가 아니라 언제 시작할지 모름";
  if (round !== 1) return "첫 감사가 아님";
  if (selfWritten(issue)) return "시킨 일이 아니라 시작하지 않을 수 있음";
  const f = firstStep(issue.body, e);
  if (!f || f.plan.kind) return "계획을 못 읽거나 화면 시안";
  if (f.plan.after?.length) return "먼저 끝나야 하는 계획이 있음";
  if (running !== 0) return running === null ? "도는 계획이 있는지 모름" : "도는 계획이 있어 차례를 기다림(그사이 코드가 바뀜)";
  return null;
}

export const draftMessage = (data) => `초안 (엔진, 합치지 않음)\n\n${writeMarker("draft", data)}`;
export function parseDraft(message) {
  const j = readMarker(String(message ?? ""), "draft");
  return j && ["writing", "done", "failed"].includes(j.state) && Date.parse(j.at) > 0 ? j : null;
}

/** 초안을 이어받는 구현 AI에게 줄 말. old = 초안을 쓸 때의 스텝, step = 지금 스텝. */
export function draftNote(old, step) {
  const had = new Set(old?.done_when ?? []), now = new Set(step.done_when);
  const added = step.done_when.filter((x) => !had.has(x)), gone = [...had].filter((x) => !now.has(x)), same = old?.task === step.task;
  return [
    "## 이 스텝의 초안이 이미 작업 폴더에 있다 (엔진 2.253.0)",
    "- 계획을 감사받는 동안 다른 AI가 감사 전 글로 이 스텝을 미리 썼다. 아직 커밋되지 않은 변경으로 들어 있다. `git status`와 `git diff`, 새 파일부터 읽는다. `.orch/`에 그 AI의 경우 표와 요약이 있으면 이어서 고쳐 쓴다.",
    "- 처음부터 다시 쓰지 않는다. **지금 계획**의 작업 설명과 완료 기준을 하나씩 초안과 맞춰 보고, 빠졌거나 틀린 것만 고친다. 초안이 지금 계획과 다르면 지금 계획이 맞다. 초안에만 있고 계획에 없는 변경은 되돌린다(초안이 새로 만든 파일을 없앨 때는 `git add <파일>` 뒤 `git rm -f <파일>`).",
    "- 초안을 믿고 넘어가지 않는다. 완료 기준마다 실제 코드나 이어진 테스트로 확인한다. 끝날 때 낼 파일(경우 표·SUMMARY)과 규칙은 아래와 같다.",
    same && !added.length && !gone.length ? "- 감사에서 이 스텝의 글은 바뀌지 않았다." : [
      "- 감사로 바뀐 곳:",
      ...(added.length ? [`  - 새로 생기거나 고쳐진 완료 기준:\n${added.map((x) => `    - ${x}`).join("\n")}`] : []),
      ...(gone.length ? [`  - 없어지거나 고쳐진 완료 기준(초안은 이것을 보고 씀):\n${gone.map((x) => `    - ${x}`).join("\n")}`] : []),
      ...(same ? [] : [`  - 작업 설명도 바뀌었다. 초안을 쓸 때의 글:\n\n${String(old?.task ?? "(모름)").split("\n").map((l) => `    > ${l}`).join("\n")}`]),
    ].join("\n"),
  ].join("\n");
}

/**
 * 구현 준비가 부른다: 초안이 있으면 지금 폴더(통합 갈래 최신)에 커밋하지 않은 채로 풀고 { note }를 준다. 없음·실패·늦음·안 얹힘이면 null이고 폴더는 그대로다.
 * @param git 실패하면 던지는 git, sleep·now는 시험용
 */
export async function takeDraft({ n, step, git, pushTo = "origin", log = () => {}, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMs = TIMERS.draftWaitMin * 60_000 }) {
  const branch = draftBranch(n), ref = `refs/remotes/orch-draft/${n}`, from = now();
  const no = (why) => { log(`초안 안 씀: ${why}`); return null; };
  // 오류 글에는 열쇠가 든 푸시 주소가 있어 남기지 않는다
  const drop = () => { try { git("push", "-q", pushTo, `:refs/heads/${branch}`); } catch { log("초안 갈래를 지우지 못함"); } };
  let d;
  for (;;) {
    try { git("fetch", "-q", "origin", `+refs/heads/${branch}:${ref}`); } catch { return no("초안 갈래가 없음"); }
    d = parseDraft(git("log", "-1", "--format=%B", ref));
    if (!d) { drop(); return no("초안 표시를 못 읽음"); }
    if (d.state !== "writing") break;
    // 포기할 때는 언제나 갈래를 지운다: 뒤늦게 끝나도 올리지 않게(save). 초안이 구현보다 5분 넘게 먼저 시작했으면 기다리다 앞 줄(시작부터 25분)에 먼저 걸린다.
    if (now() - Date.parse(d.at) > TIMERS.draftStaleMin * 60_000) { drop(); return no("쓰다가 끊긴 초안"); }
    if (now() - from >= waitMs) { drop(); return no(`${Math.round(waitMs / 60_000)}분을 기다려도 안 끝남`); }
    await sleep(10_000);
  }
  if (now() - Date.parse(d.at) > TIMERS.draftKeepMin * 60_000) { drop(); return no("오래된 초안"); }
  if (d.state !== "done") { drop(); return no("초안 쓰기가 실패함"); }
  const start = git("rev-parse", "HEAD");
  try {
    git("cherry-pick", "--no-commit", ref);
    git("reset", "-q");   // 커밋하지 않은 변경으로만 남긴다 — 검수·검사의 기준 커밋은 초안 앞 그대로
  } catch (e) {
    git("reset", "-q", "--hard", start);
    drop();
    return no(`지금 코드에 얹히지 않음 (${C.oneLine(e.message, 120)})`);
  }
  drop();
  log(`초안 이어 쓰기: ${git("status", "--porcelain").split("\n").filter(Boolean).length}개 파일, 기다린 시간 ${Math.round((now() - from) / 1000)}초`);
  return { note: draftNote(d.step, step) };
}

// ---------------------------------------------------------------- CLI (engine-claude-work.yml, 스텝 이름이 draft일 때)

const env = process.env;
const run = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const pushTo = () => (env.BOT_PAT ? `https://x-access-token:${env.BOT_PAT}@github.com/${env.GITHUB_REPOSITORY}.git` : "origin");
const stateFile = () => path.join(env.RUNNER_TEMP ?? ".", "orch-draft.json");
const put = (data, ...args) => {
  run("-c", "user.name=orch-bot", "-c", "user.email=orch-bot@users.noreply.github.com", "commit", "-q", "--allow-empty", "--no-verify", "-m", draftMessage(data), ...args);
  run("push", "-q", "--force", pushTo(), `HEAD:refs/heads/${draftBranch(env.ISSUE)}`);
};

const remoteHead = () => run("ls-remote", "origin", `refs/heads/${draftBranch(env.ISSUE)}`).split(/\s/)[0];
/**
 * 준비(main.mjs prepare)가 AI를 부르기 전에: '쓰는 중' 표시를 올린다. 같은 첫 감사가 다시 불려 초안이 이미 있거나 쓰는 중이면 올리지 않고 그 까닭을 돌려준다.
 */
export function startDraft({ id, title, task, done_when }) {
  if (remoteHead()) {
    run("fetch", "-q", "origin", `refs/heads/${draftBranch(env.ISSUE)}`);
    const d = parseDraft(run("log", "-1", "--format=%B", "FETCH_HEAD")), age = d ? (Date.now() - Date.parse(d.at)) / 60_000 : Infinity;
    if (d?.state === "writing" && age < TIMERS.draftStaleMin) return "다른 실행이 쓰는 중";
    if (d?.state === "done" && age < TIMERS.draftKeepMin && d.step?.task === task && JSON.stringify(d.step.done_when) === JSON.stringify(done_when)) return "이미 써 둔 초안이 있음";
  }
  const data = { state: "writing", at: new Date().toISOString(), step: { id, title, task, done_when } };
  put(data);
  fs.writeFileSync(stateFile(), JSON.stringify({ data, mark: run("rev-parse", "HEAD") }));
  return null;
}
/** 초안을 쓰는 AI의 지시 끝에 붙이는 말. */
export const DRAFT_RULE = "## 초안 (엔진 2.253.0)\n- 이 계획은 지금 감사를 받는 중이라 세부가 조금 바뀔 수 있다. 다른 AI가 이 폴더를 이어받아 바뀐 곳을 맞추고 마무리한다. 코드와 테스트, 경우 표를 끝까지 쓰되 글을 다듬는 데 시간을 쓰지 않는다.";

export async function save() {
  let data, mark;
  try { ({ data, mark } = JSON.parse(fs.readFileSync(stateFile(), "utf8"))); } catch { return console.log("[draft] 시작 표시가 없어 올리지 않음"); }
  const ok = env.CLAUDE_OK === "success" && !fs.existsSync(".orch/BLOCKED.md");
  run("reset", "-q", "--soft", mark);   // AI가 스스로 커밋했어도 초안은 표시 위의 커밋 하나로
  if (ok) { run("add", "-A"); if (fs.existsSync(".orch")) run("add", "-A", "-f", ".orch"); }
  const files = ok ? run("diff", "--cached", "--name-only", "--no-renames", "-z").split("\0").filter(Boolean) : [];
  // -z: 한글이 든 이름은 git이 따옴표로 감싸 내어 아래 검사를 비켜 간다. 검수받지 않은 코드라 보호 경로(워크플로 등)는 올리지도 않고, 의존성 목록을 바꾼 초안은 진짜 구현의 설치를 깨뜨릴 수 있어 버린다.
  const bad = [...C.touchesProtected(files), ...files.filter((f) => DEPS_FILE.test(f))];
  if (bad.length) console.log(`[draft] 버림: ${bad.slice(0, 5).join(", ")} 변경`);
  const has = files.length > 0 && !bad.length;
  if (!has) run("reset", "-q", "--hard");
  if (remoteHead() !== mark) return console.log("[draft] 구현이 먼저 시작했거나 새 초안이 있어 올리지 않음");
  put({ ...data, state: has ? "done" : "failed", at: new Date().toISOString() });
  console.log(`[draft] #${env.ISSUE}: ${has ? "초안을 올림" : "초안 없음"}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "save") { console.error("usage: draft.mjs save"); process.exit(2); }
  save().catch((e) => { console.error(`[draft] ${e.message}`); process.exit(1); });
}
