// 마무리하는 자리: 판정과 자동 검사를 받아 돌려보내거나, 여쭙거나, 합치고 배포까지 본다.
import path from "node:path";
import { github } from "./gh.mjs";
import { CHECKS, route } from "./scope.mjs";
import { OUT, pay } from "./meter.mjs";
import { CI_WAIT, goOn, passed, say, take } from "./next.mjs";
import { readJson } from "./gate.mjs";
import { SHIP_LOST, merge, shipped, waitCi } from "./runs.mjs";
import { remember } from "./switches.mjs";
import { compare, publish as publishPhotos } from "./photos.mjs";
import { wake } from "./desk.mjs";
import { LABEL, ask, branchOf, did, finalText, mark, min, note, saveState, spent, unmake } from "./state.mjs";
import { n, load, about, answersOf, toReview, remake, begun, whole } from "./seat.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 낸 것을 만들기로 돌려보낸다. 횟수와 까닭은 여기서만 센다. */
function sendBack(gh, s, { review = [], ci = [], photo = [], tests = [] }, to) {
  s.findings = [...review, ...photo]; s.fails = [...(s.fails ?? []), { sha: s.sha, round: s.round, review, ci, photo }]; s.round += 1; unmake(s);
  return goOn(gh, n, s, { phase: "make", left: [...s.findings.map(say), ...ci.map((x) => `자동 검사 '${x}' 실패`), ...tests], ...to });
}

export async function settle() {
  const gh = github(), end = Date.now() + CI_WAIT * 60_000, first = await load(gh, "settle"), s = first.state, card = first.card;
  if (first.stopped || !s?.sha) return;
  const r = route(answersOf(card, s)), need = toReview(card, s);
  await remember(gh, pay(s));
  if (s.merged) return ship(gh, s, end);
  const sent = need && readJson(path.join(OUT, "result.json")), got = sent?.verdict && !about(s, sent.verdict) ? null : sent;   // 다른 코드의 판정은 못 받은 것과 같다
  if (got?.verdict) s.verdict = got.verdict;
  const verdict = need ? begun(s) : { findings: [], notes: [], unseen: [] };
  if (!whole(verdict)) return take(gh, n, s, got && { ...got, left: verdict?.unseen }, { phase: "check", name: "검수" });
  delete s.verdict;   // 끝까지 본 것은 아래에서 지적이나 통과로 남는다
  const findings = verdict.findings.map((f) => ({ kind: CHECKS[f?.reason]?.name ?? "검수 지적", text: `${f?.where ?? ""} ${f?.what ?? JSON.stringify(f)}` }));   // 참고는 notes에 적게 했으니, 번호를 달리 적었어도 지적은 지적이다
  s.notes = [...(s.notes ?? []), ...(verdict.notes ?? [])].filter(Boolean).map((x) => String(x).slice(0, 300)).slice(-12);
  if (need && !findings.length) mark(s, "review");
  if (need) note(s, findings.length ? `검수에서 ${findings.length}개로 돌아옴: ${[...new Set(findings.map((f) => f.kind))].join(", ")} · ${verdict.by}` : `검수 통과 · ${verdict.by}`);
  if (!findings.length && await remake(gh, first, s)) return;   // 다시 만들 것이면 자동 검사를 기다리지 않는다
  if (need && !findings.length) await saveState(gh, n, s);   // 기다리는 동안 멈추거나 끊겨도 통과한 검수는 남는다
  const ci = await waitCi(gh, s, findings.length ? 0 : end), failed = ci.ok === false;   // 돌려보낼 것이 있으면 자동 검사를 기다리지 않는다
  if (findings.length && ci.open && ci.run) await gh.stop(ci.run).catch(() => null);
  if (!findings.length && ci.moved) return moved(gh, s);
  if (!findings.length && ci.open) return goOn(gh, n, s, { phase: "settle", where: "ci", why: ci.open, size: ci.size });
  const now = await load(gh, "settle");   // 기다리는 동안 멈추거나 취소하셨을 수 있다
  if (now.stopped) return;
  if (failed) note(s, `자동 검사 실패: ${ci.names.join(", ")}`);
  if (findings.length || failed) {
    s.ci = failed ? ci.log : "";
    return sendBack(gh, s, { review: findings, ...(failed && { ci: ci.names, tests: ci.failed }) }, { where: "fix", why: `${s.round + 1}번째로 고치러 감` });
  }
  passed(s, "check", "ci", "lost");
  const shot = !did(s, "final") && await compare(gh, ci.run, s.base, r.photo ? s.done.places : [], end);
  const last = await load(gh, "settle");   // 여쭙거나 합치기 바로 앞에서 한 번 더
  if (last.stopped) return;
  if (await remake(gh, last, s)) return;
  if (shot) {   // 합치기 전 물음은 한 번에: 달라진 사진과 되돌리기 어려운 일
    const photo = shot.changed.length && (shot.base || r.photo);
    if (shot.unseen.length) return sendBack(gh, s, { photo: shot.unseen }, { where: "photo", why: "바뀐 화면이 사진에 안 찍혀 찍는 장면을 더하러 감" });   // 사진에 없으면 여쭐 수 없다
    if (photo || r.askMerge) return ask(gh, n, s, "final", finalText({
      photo: photo && `${r.photo ? "바뀐 화면을 봐 주세요." : "화면이 그대로일 줄 알았는데 달라졌어요. 봐 주세요."}\n\n${await publishPhotos(gh, n, s.sha, shot)}\n\n${changedWords(s)}`,
      risk: r.askMerge && `되돌리기 어려운 일이라 합치기 전에 여쭤요.\n- ${s.done.summary}\n- 바뀐 것: https://github.com/${gh.repo}/pull/${s.pr}/files`,
    }), photo ? LABEL.photo : LABEL.human, { then: "settle" });
    note(s, shot.found ? "화면 사진이 전과 같음" : "화면 사진 없음");
  }
  const m = await merge(gh, s, { title: `${card.title} (#${s.pr})`, message: `카드 #${n}` });
  if (m.moved) return moved(gh, s);
  if (m.refused) return ask(gh, n, s, "stop", `GitHub가 합치기를 거절했어요: ${m.refused}`, LABEL.human, { then: "settle", go: "막는 것을 푼 뒤 다시 합치려면" });   // main이 그대로면 다시 내도 같다
  s.merged = m.merged;
  s.mergedAt = Date.now();
  await saveState(gh, n, note(s, "합침"));   // 여기서 끊겨도 다시 합치지 않고 배포부터 본다
  await gh.del(`/git/refs/heads/${branchOf(n)}`);
  await ship(gh, s, end);
}

/** 합친 뒤. 배포까지 본 다음에만 끝났다고 한다. 초록은 그 저장소의 배포가 스스로 하는 확인까지만이다: 화면이 맞는지는 모른다. */
async function ship(gh, s, end) {
  if (s.again) { for (const id of s.again) await gh.rerun(id).catch(() => null); delete s.again; await sleep(10_000); }
  const r = await shipped(gh, s.merged, end);
  if (r.open) return goOn(gh, n, s, { phase: "settle", where: "ship", why: r.open, size: r.size });
  if (!r.ok) {
    const bad = r.all.filter((x) => x.done && !x.ok); s.again = bad.flatMap((x) => x.run ?? []);
    return ask(gh, n, s, "stop", `${r.lost ? `합쳤는데 배포를 확인하지 못했어요. ${SHIP_LOST}분이 지나도 안 보임: ${r.lost.join(", ")}` : `합쳤는데 배포가 실패했어요: ${bad.map((x) => x.name).join(", ")}`}${bad.map((x) => `\n- ${x.name}: ${x.url}`).join("")}\n\n합친 것은 그만두어도 그대로 있어요.`, LABEL.human, { then: "settle", go: "실패한 배포를 다시 돌리고 확인하려면" });
  }
  Object.assign(s, { phase: "done", end: Date.now() });
  note(s, r.all.length ? `배포 초록: ${r.all.map((x) => x.name).join(", ")}` : "배포할 것이 없는 변경");
  await gh.say(n, `끝났어요. ${s.done.summary}\n\n${s.log.at(-1)}\n일한 시간 ${spent(s, s.end)}분(합친 뒤 배포까지 ${min(s.end - s.mergedAt)}분), 비용 $${s.cost.toFixed(2)}, 바뀐 줄 +${s.lines.add} −${s.lines.del}, 돌아온 횟수 ${(s.fails ?? []).length}번${s.notes?.length ? `\n\n참고:\n${s.notes.map((x) => `- ${x}`).join("\n")}` : ""}${s.done.extra?.length ? `\n\n카드에 없던 파일: ${s.done.extra.map((e) => `${e.path}(${e.why})`).join(", ")}` : ""}`);
  await gh.label(n, [LABEL.done], [LABEL.run]);
  await gh.patch(`/issues/${n}`, { state: "closed", state_reason: "completed" });
  await saveState(gh, n, s);   // 마무리까지 된 뒤에 적는다: 도중에 끊기면 이 단계가 다시 돌아 마저 한다
  await gh.dispatch({});
}

const moved = (gh, s) => { note(s, "그사이 main이나 PR이 바뀌어 맞춰서 다시 냄"); return wake(gh, n, s, "make"); };
const changedWords = (s) => s.done.examples.filter((e) => e.kind === "바뀜").slice(0, 4).map((e) => `- ${e.example}`).join("\n");
