// 허브 점검(건강검진·하루 기록)이 새 엔진의 카드를 읽는 단 한 곳. 상태를 읽는 법과 라벨 이름은 엔진의 state.mjs 것을 그대로 쓴다.
// $ORCH = 엔진 폴더(jonghee1998/ai-orchestrator/engine의 run: tools가 알려 준다).
import path from "node:path";
import { pathToFileURL } from "node:url";

/** 엔진의 { LABEL, readState, spent }. */
export const engineState = (dir) => engineFile("state.mjs", dir);
/** 엔진 폴더의 모듈 하나. */
export function engineFile(name, dir = process.env.ORCH) {
  if (!dir) throw new Error("ORCH(엔진 폴더)가 없음: 워크플로에 engine의 run: tools가 먼저 있어야 함");
  return import(pathToFileURL(path.join(dir, name)).href);
}

const names = (i) => (i.labels ?? []).map((l) => l.name);
const about = (i) => ({ number: i.number, url: i.html_url, title: String(i.title ?? "").replace(/^\s*\[카드\]\s*/, "").slice(0, 60) });
const stateOf = async (gh, repo, i, E) => E.readState(await gh.all(`/repos/${repo}/issues/${i.number}/comments`), repo.split("/")[0]);

/** 사용자의 답을 기다리는 카드. open = 그 저장소의 열린 Issue. 사용자가 스스로 멈춘 카드(엔진이 여쭌 것이 아님)와 이미 답한 카드는 뺀다. */
export async function askingCards(gh, repo, open, E) {
  const out = [];
  for (const i of open.filter((x) => names(x).some((n) => n === E.LABEL.human || n === E.LABEL.photo))) {
    const s = await stateOf(gh, repo, i, E);
    if (s?.phase === "ask" && !names(i).some((n) => n === E.LABEL.go || n === E.LABEL.photoOk)) out.push({ ...about(i), at: s.ask?.at ?? null });
  }
  return out;
}

/** 기간 안에 닫힌 카드. done = 끝까지 감(아니면 취소). 걸린 분(기다린 시간 뺌), 기다린 분, 몇 번 만들었나, 쓴 달러(API 값으로 바꾼 값). 옛 엔진의 계획은 카드 상태가 없어 빠진다. */
export async function closedCards(gh, repo, sinceMs, untilMs, E) {
  const issues = await gh.all(`/repos/${repo}/issues?state=closed&sort=updated&direction=desc&since=${encodeURIComponent(new Date(sinceMs).toISOString())}`);
  const out = [];
  for (const i of issues.filter((x) => !x.pull_request && Date.parse(x.closed_at) >= sinceMs && Date.parse(x.closed_at) < untilMs)) {
    const s = await stateOf(gh, repo, i, E);
    if (s?.end) out.push({ repo, ...about(i), done: s.phase === "done", minutes: E.spent(s, s.end), waited: Math.round((s.waited ?? 0) / 6000) / 10, round: s.round ?? 1, cost: Math.round((s.cost ?? 0) * 100) / 100 });
  }
  return out;
}
