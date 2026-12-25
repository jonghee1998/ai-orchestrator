// 엔진 호출 파일 만들기 (엔진 2.16.0, docs/IMPROVE_2026-12.md PR2).
// 허브의 .github/workflows/<이름>.yml 은 같은 저장소의 engine-<이름>.yml 을 부르는 얇은 호출 파일이다.
// 프로젝트에 넣는 호출 파일은 그 글자를 그대로 두고 세 군데만 바꾼다:
//   uses: ./.github/workflows/engine-x.yml  →  uses: <허브>/.github/workflows/engine-x.yml@<ref>
//   engine_ref: main                        →  engine_ref: <ref>
//   types: [requested, completed]           →  types: [completed]   (2.239.0: PM PR 검수를 CI와 같이 여는 것은 PM PR이 몰리는 허브만)
// ref: 프로젝트 = engine-stable, 엔진 시험장(카나리) = engine-canary. 시험장은 정기 실행(schedule)도 뺀다.
// sync-engine.mjs(쓰기)와 check-projects.mjs(E2 비교)가 같은 함수를 써서, 쓴 것과 점검하는 것이 어긋나지 않는다.

import { REPO_RE } from "./orch/github.mjs";

/** 옛 방식(저장소에 복사한 엔진)을 부르는 줄. */
export const OLD_ENGINE_RE = /(^|[\s"'/])scripts\/orch\//;

/** 허브 호출 파일 글자 → 프로젝트 호출 파일 글자. */
export function projectCaller(text, { hub, ref, noSchedule = false }) {
  if (!REPO_RE.test(hub)) throw new Error(`허브 저장소 이름 형식 아님: ${hub}`);
  if (!/^[\w./-]+$/.test(ref)) throw new Error(`엔진 ref 형식 아님: ${ref}`);
  let out = text
    .replace(/^(\s*uses: )\.\/\.github\/workflows\/(engine-[\w-]+\.ya?ml)\s*$/gm, `$1${hub}/.github/workflows/$2@${ref}`)
    .replace(/^(\s*engine_ref: )main\s*$/gm, `$1${ref}`)
    .replace(/^(\s*types: )\[requested, completed\].*$/gm, "$1[completed]");
  if (noSchedule) out = dropSchedule(out);
  return out;
}

/** on: 아래 schedule: 블록을 뺀다(엔진 시험장은 정기 실행 없이 카나리가 깨울 때만 돈다). */
export function dropSchedule(text) {
  const lines = text.split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s+)schedule:\s*(#.*)?$/.exec(lines[i]);
    if (!m) { out.push(lines[i]); continue; }
    const ind = m[1].length;
    while (i + 1 < lines.length && lines[i + 1].trim() !== "" && lines[i + 1].search(/\S/) > ind) i++;
  }
  return out.join("\n");
}

/** 호출 파일이 부르는 엔진 본문 파일 이름들(engine-*.yml). */
export const calleesOf = (text) => [...text.matchAll(/uses: (?:\.|[\w.-]+\/[\w.-]+)\/\.github\/workflows\/(engine-[\w-]+\.ya?ml)/g)].map((m) => m[1]);

/** 워크플로가 pull_request_target으로 깨어나는지(on: 아래 키 또는 on: 한 줄 목록). 공개 저장소에서는 2026-12-02부터 GitHub이 막는다. */
export const usesPrTarget = (text) => /^\s+pull_request_target\s*:|^on:.*\bpull_request_target\b/m.test(text.replace(/#.*$/gm, ""));

/** 새 엔진(engine/)으로 옮긴 저장소인가 — 호출 파일이 orch.yml 하나라 옛 호출 파일 13개를 견주지 않는다. */
export const usesNext = (registry, repo) => (repo === registry?.engine?.canaryRepo ? registry.engine.canaryEngine : registry?.projects?.find((p) => p?.repo === repo)?.engine) === "next";
export const patrolFileOf = (registry, repo) => (usesNext(registry, repo) ? "orch.yml" : "orchestrator.yml");
