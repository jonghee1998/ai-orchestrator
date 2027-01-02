// 커밋 하나에 GitHub가 돌린 것을 보는 단 한 곳: 합치기 전의 자동 검사, 견줄 main의 사진, 합친 뒤의 배포.
import path from "node:path";
import { WORKFLOW } from "./gh.mjs";
import { hide } from "./secrets.mjs";
import { failures, plain, tail } from "./tests.mjs";

/** 합친 커밋에 있어야 할 배포가 이만큼(분) 지나도 안 붙으면 확인하지 못한 것으로 본다. */
export const SHIP_LOST = 5;

const sleep = (ms) => new Promise((f) => setTimeout(f, ms));
/** look이 답을 낼 때까지 10초마다 본다. 때가 지나면 null(적어도 한 번은 본다). */
async function until(end, look) {
  for (;;) {
    const r = await look();
    if (r || Date.now() >= end) return r ?? null;
    await sleep(10_000);
  }
}
const passed = (x) => ["success", "skipped"].includes(x.conclusion), jobsOf = (gh, id) => gh.all(`/actions/runs/${id}/jobs?filter=latest`, "jobs");
/** 자동 검사가 틀려서가 아니라 끊겨서 멈췄나: 맨 먼저 멈춘 것을 본다(하나가 끊기면 뒤에 모으는 검사는 실패로 적힌다). */
export const cutFirst = (jobs) => jobs.filter((j) => !passed(j)).sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at))[0]?.conclusion !== "failure";

/** PR의 자동 검사를 end까지 기다린다(0이면 지금 모습만 보고 아무것도 안 건드린다). → { ok, run, names, log } 또는 main과 충돌해 안 뜨면 { moved }, 아직이면 { open: 까닭, size: 된 검사 수, run } */
export async function waitCi(gh, { sha, pr }, end) {
  let run;
  const r = await until(end, async () => {
    run = (await gh.get(`/actions/workflows/${WORKFLOW.ci}/runs?head_sha=${sha}&event=pull_request&per_page=5`)).workflow_runs[0];
    if (!run && (await gh.get(`/pulls/${pr}`)).mergeable === false) return { moved: true };
    return run?.status === "completed" ? {} : null;
  });
  if (r?.moved) return r;
  const all = run && run.conclusion !== "success" ? await jobsOf(gh, run.id) : [], size = all.filter(passed).length;
  if (!r) return { open: "자동 검사가 아직 안 끝나 더 기다림", size, run: run?.id };
  if (run.conclusion === "success") return { ok: true, run: run.id, names: [], log: "" };
  if (cutFirst(all)) {   // 틀린 것이 아니라 취소되거나 시간이 넘은 것
    if (end) await gh.rerun(run.id);
    return { open: "자동 검사가 도중에 끊겨 끊긴 것만 다시 돌림", size, run: run.id };
  }
  const bad = all.filter((j) => j.conclusion === "failure"), logs = await Promise.all(bad.map((j) => gh.get(`/actions/jobs/${j.id}/logs`, { raw: true }).then((b) => plain(b).replace(/^\S+Z /gm, ""), () => "기록을 못 읽음")));
  return { ok: false, run: run.id, names: bad.map((j) => j.name), failed: [...new Set(logs.flatMap(failures))].map(hide), log: bad.slice(0, 3).map((j, i) => `[${j.name}]\n${tail(hide(logs[i]), 2000)}\n`).join("") };   // 자르기 전에 가린다: 잘린 뒤에는 앞부분만 남은 값을 못 알아본다
}

/** PR을 합친다. 지금 낸 커밋(sha)과 같을 때만. → { merged: 커밋 } 또는 main이나 PR이 바뀌어 다시 내야 하면 { moved }, 다 그대로인데 거절하면 { refused: 까닭 } */
export async function merge(gh, { pr, sha, base }, { title, message }) {
  for (let again = false; ; again = true) {
    try { return { merged: (await gh.put(`/pulls/${pr}/merge`, { merge_method: "squash", sha, commit_title: title, commit_message: message })).sha }; }
    catch (e) {
      if (![405, 409].includes(e.status)) throw e;
      let now, i = 0;   // main이 막 바뀌면 GitHub가 합칠 수 있는지 다시 셈하는 동안에도 거절한다(mergeable이 null). 다 셀 때까지 기다려 한 번 더 해 본다
      do { await sleep(3000); now = await gh.get(`/pulls/${pr}`); } while (!now.merged && now.mergeable === null && ++i < 10);
      if (now.merged) return { merged: now.merge_commit_sha };   // 합쳐졌는데 답만 못 받았다
      if (now.state === "closed" || now.head.sha !== sha) return { moved: true };   // 손으로 닫거나 갈래에 더한 것: 다시 낼 때 본다
      if (again || now.mergeable === false) return (await gh.get("/git/ref/heads/main")).object.sha !== base ? { moved: true } : { refused: e.message };
    }
  }
}

/** main의 사진이 있을 실행들, 이 커밋의 것부터 옛것으로. 이 커밋을 찍는 중이면 사진을 찍는 작업만 기다린다. */
export async function shotRuns(gh, sha, end) {
  let list = [];
  await until(end, async () => {
    list = (await gh.get(`/actions/workflows/${WORKFLOW.ci}/runs?branch=main&event=push&per_page=30`)).workflow_runs;
    const mine = list.find((r) => r.head_sha === sha);
    if (!mine || mine.status === "completed") return true;
    const shooting = (await jobsOf(gh, mine.id)).filter((j) => /screens/.test(j.name));
    return shooting.length > 0 && shooting.every((j) => j.status === "completed");
  });
  const at = list.findIndex((r) => r.head_sha === sha);
  return list.filter((r, i) => i === at || (i > at && r.status === "completed")).map((r) => r.id);
}

/** vercel.json이 main 배포를 켜 두었나. 파일이 없으면 Vercel을 쓰지 않는 저장소다. */
function vercelOn(text) {
  if (text == null) return false;
  const on = JSON.parse(text).git?.deploymentEnabled ?? true, told = typeof on === "object" ? Object.entries(on).filter(([k]) => path.matchesGlob("main", k)) : [["", on]];
  return !told.length || told.some(([, v]) => v);
}
/**
 * main에 합쳐진 커밋의 배포. 배포는 그 커밋을 올린 일로 돈 워크플로(ci 빼고)와 Vercel의 상태다.
 * 무엇이 있어야 하나: 워크플로는 ci와 한꺼번에 생기니 ci가 보이면 나머지도 다 생긴 것이고(안 생긴 것은 배포할 것이 없는 변경), Vercel은 vercel.json이 말한다.
 * → { ok, all: [{ name, done, ok, url, run }] } 또는 있어야 할 것이 안 붙으면 { lost: [이름] }, 아직이면 { open: 까닭, size }
 */
export async function shipped(gh, sha, end, lost = Date.now() + SHIP_LOST * 60_000) {
  const file = await gh.get(`/contents/vercel.json?ref=${sha}`, { missing: true }), vercel = vercelOn(file && Buffer.from(file.content, "base64").toString());
  // 더 새 배포에 밀려 취소된 것은 그 새 배포에 이 커밋도 들어 있다.
  const last = async (r) => (r.conclusion !== "cancelled" ? r : (await gh.get(`/actions/workflows/${r.workflow_id}/runs?branch=main&event=push&per_page=30`)).workflow_runs.findLast((x) => x.created_at > r.created_at && x.conclusion !== "cancelled") ?? r);
  let all = [];
  const r = await until(end, async () => {
    const runs = (await gh.get(`/actions/runs?head_sha=${sha}&event=push&per_page=100`)).workflow_runs, isCi = (x) => x.path.startsWith(`.github/workflows/${WORKFLOW.ci}`), { statuses } = await gh.get(`/commits/${sha}/status`);
    all = [...(await Promise.all(runs.filter((x) => !isCi(x)).map(last))).map((x) => ({ name: x.name, done: x.status === "completed", ok: passed(x), url: x.html_url, run: x.id })),
      ...statuses.map((x) => ({ name: x.context, done: x.state !== "pending", ok: x.state === "success", url: x.target_url }))];
    const none = [!runs.some(isCi) && "GitHub 실행", vercel && !statuses.some((x) => /^vercel/i.test(x.context)) && "Vercel 배포"].filter(Boolean);
    if (none.length) return Date.now() >= lost ? { lost: none, all } : null;
    return all.every((x) => x.done) ? { ok: all.every((x) => x.ok), all } : null;
  });
  return r ?? { open: "배포가 아직 안 끝나 더 기다림", size: all.filter((x) => x.done).length };
}
