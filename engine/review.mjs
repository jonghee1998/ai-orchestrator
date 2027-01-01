// 검수하는 자리: 기준대로 보고 판정만 남긴다. 고치지 않는다.
import fs from "node:fs";
import { github } from "./gh.mjs";
import { CHECKS } from "./scope.mjs";
import { left, talk } from "./claude.mjs";
import { reviewPrompt, wrapPrompt } from "./prompts.mjs";
import { git, readJson } from "./gate.mjs";
import { REVIEWS, company, models, nameOf } from "./switches.mjs";
import { save, load, answersOf, begun, whole } from "./seat.mjs";

export async function review() {
  const { card, state: s, stopped } = await load(github(), "review");
  if (stopped) return;
  const base = git(["merge-base", "origin/main", "HEAD"]).trim();
  fs.mkdirSync(".orch", { recursive: true });
  const file = ".orch/verdict.json", had = begun(s);   // 앞서 본 데까지는 다시 보지 않는다
  const seats = (id) => (had ? [Object.keys(CHECKS)] : REVIEWS[company(id)]), list = (x) => [x].flat().filter(Boolean), parts = had ? [{ ...had, unseen: [] }] : [];
  let who = models("review"), i = 0, passed = "", r, v;
  fs.rmSync(file, { force: true });   // 판정은 이 자리의 AI가 쓴 것뿐이다
  do {
    r = await talk("review", (id) => reviewPrompt(card, { ...s, answers: answersOf(card, s) }, seats(id)[i], { base, unseen: had?.unseen }), file, { who, minutes: left("review"), wrap: wrapPrompt(file, 'findings와 notes에는 지금까지 확인한 것만, "unseen": ["아직 못 본 것"]에는 남은 것을') });
    v = readJson(file); fs.rmSync(file, { force: true }); passed ||= r.passed; who = who.slice(who.indexOf(r.by));   // 막힌 회사는 다시 부르지 않는다
    if (!Array.isArray(v?.findings)) break;
    parts.push(r.ok ? v : { ...v, unseen: seats(r.by)[i].map((k) => CHECKS[k].name) });   // 적은 뒤라도 도중에 끊긴 것은 끝까지 본 것이 아니다
  } while (++i < seats(r.by).length);
  const after = had ? [] : seats(r.by).slice(i).flat().map((k) => CHECKS[k].name);   // 차례가 안 온 것
  const verdict = i ? { code: s.code, findings: parts.flatMap((p) => list(p.findings)), notes: parts.flatMap((p) => list(p.notes)), unseen: [...parts.flatMap((p) => list(p.unseen)), ...after].map(String), by: `${nameOf(r.by)}${i > 1 ? ` ${i}개` : ""}${passed ? `(${passed})` : ""}` } : null;
  save("result.json", { verdict, ...(whole(verdict) ? { end: "done" } : { end: r.end === "done" ? "more" : r.end, why: r.end === "done" ? "아직 못 본 것이 있음" : r.why, until: r.until, who: company(r.by) }) });
}
