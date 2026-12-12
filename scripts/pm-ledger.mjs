// PM 지침 장부·주간 점검 기록 (상황판 2.62.0). 결정적, AI 호출 없음.
// docs/pm/rules.md(사용자가 PM에게 준 지침, 원문)와 docs/pm/weekly-review.md(매주 PM 점검 결과, 날짜 섹션)를 읽어
// 주간 회고(scripts/retro.mjs)에 두 숫자를 넣는다:
//   1) 지난 PM 제안 반영률 — 가장 최근 점검 섹션의 `### 추천`·`### 제안` 줄 상태([대기]·[진행]·[반영]·[접음])
//   2) 지침 어김 — `확인`이 `자동:`인 지침은 기록으로 세고, `수동`인 지침은 그 주 섹션 `### 지침 어김`에 PM이 적은 줄을 센다.
//      일요일 지침 준수 점검(R14)은 `### 지침 준수`에 장부의 모든 지침을 지킴/어김/확인 못 함으로 판정하고, 빠진 지침이 있으면 어김.
// 값·비밀은 읽지도 쓰지도 않는다(파일 이름·라벨·PR 본문의 '재발 방지' 글자만 본다).
import fs from "node:fs";
import { DRIFT_MARK } from "./health.mjs";

export const RULES_FILE = "docs/pm/rules.md";
export const REVIEW_FILE = "docs/pm/weekly-review.md";
const KST = 9 * 3600 * 1000;
export const kstDate = (ms) => new Date(ms + KST).toISOString().slice(0, 10);

/** 장부 표 → [{id, kind, said, date, until, how, check}]. 머리줄·구분줄·형식이 틀린 줄은 건너뛴다. */
export function parseRules(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (cells.length < 7 || !/^R\d+$/.test(cells[0])) continue;
    const [id, kind, said, date, until, how, check] = cells;
    out.push({ id, kind, said, date, until: /^\d{4}-\d{2}-\d{2}$/.test(until) ? until : null, how, check });
  }
  return out;
}

export const STATUS = { "대기": "waiting", "진행": "moving", "반영": "done", "접음": "dropped" };
/**
 * 점검 기록 → [{date, title, heads:Set, proposals:[{status, text}], violations:[text], allowed:[name]}] (날짜 내림차순).
 * 섹션은 `## YYYY-MM-DD ...`. 제안은 `### 추천`·`### 제안` 아래 `- [상태] ...` 줄. 지침 어김은 `### 지침 어김` 아래 `- ...`(없음 제외).
 * 지침 준수 판정은 `### 지침 준수` 아래 `- R1 지킴` · `- R5 어김: 이유` · `- R3 확인 못 함: 이유` 줄(verdicts).
 */
export function parseReview(text) {
  const secs = [];
  let cur = null;
  let head = "";
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trimEnd();
    const m = /^## (\d{4}-\d{2}-\d{2})\b\s*(.*)$/.exec(line);
    if (m) { cur = { date: m[1], order: secs.length, title: m[2].trim(), heads: new Set(), proposals: [], violations: [], allowed: [], verdicts: [] }; secs.push(cur); head = ""; continue; }
    if (!cur) continue;
    const h = /^### (.+)$/.exec(line);
    if (h) { head = h[1].trim(); cur.heads.add(head.replace(/\s*\(.*\)$/, "")); continue; }
    const allow = /^- 설치 허락:\s*(.+)$/.exec(line);
    if (allow) { cur.allowed.push(...allow[1].split(/[,\s]+/).filter(Boolean)); continue; }
    const item = /^- (.+)$/.exec(line);
    if (!item) continue;
    if (/^(추천|제안)/.test(head)) {
      const s = /^\[(대기|진행|반영|접음)\]\s*(.+)$/.exec(item[1]);
      if (s) cur.proposals.push({ status: STATUS[s[1]], text: s[2].slice(0, 120) });
    } else if (/^지침 어김/.test(head) && !/^없음(\s|$|[.(])/.test(item[1])) cur.violations.push(item[1].slice(0, 160));
    else if (/^지침 준수/.test(head)) {
      const v = /^(R\d+)\s*[:·-]?\s*(지킴|어김|확인 못 함)\s*[:·-]?\s*(.*)$/.exec(item[1]);
      if (v) cur.verdicts.push({ id: v[1], verdict: v[2], why: v[3].slice(0, 160) });
    }
  }
  return secs.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** 회고 시각(untilMs)까지의 가장 최근 점검 섹션의 제안 반영률. 섹션이 없거나 제안이 없으면 null. */
export function reviewAdoption(sections, untilMs) {
  const last = (sections ?? []).find((s) => s.date <= kstDate(untilMs) && s.proposals.length);
  if (!last) return null;
  const a = { date: last.date, total: last.proposals.length, done: 0, moving: 0, dropped: 0, waiting: 0 };
  for (const p of last.proposals) a[p.status]++;
  a.adopted = a.done + a.moving;
  return a;
}

export const PLUGIN_HEADS = ["실험한 것", "통과한 것", "추천", "탈락"];

/**
 * 지침 어김 판정. facts = { pmPrs:[{number, body}] 기간 안 반영된 orch:pm PR, plugins:[{repo, name}] 프로젝트에 켜진 플러그인,
 *   drift:[number] 열린 호출 파일 차이 Issue, checkProjects: 점검 경고 줄(문자열) }. 못 읽은 사실은 undefined → 그 지침은 '확인 못 함'.
 * @returns {{violations:{id, why}[], unchecked:string[], counted:number}}
 */
export function ruleChecks({ rules, sections, sinceMs, untilMs, facts = {} }) {
  const since = kstDate(sinceMs), until = kstDate(untilMs);
  const week = (sections ?? []).filter((s) => s.date >= since && s.date <= until);
  const allowed = new Set((sections ?? []).flatMap((s) => s.allowed));
  const violations = [];
  const unchecked = [];
  let counted = 0;
  for (const r of rules ?? []) {
    if (r.until && r.until < since) continue;   // 기한 지난 일정은 세지 않음
    const check = String(r.check);
    if (!check.startsWith("자동:")) continue;
    const kind = check.slice(3);
    counted++;
    const bad = (why) => violations.push({ id: r.id, why });
    if (kind === "주간-점검") { if (!week.length) bad("이번 주 PM 점검 기록(weekly-review.md 날짜 섹션)이 없음"); }
    else if (kind === "준수-점검") {
      const judged = week.filter((s) => s.heads.has("지침 준수"));
      if (!judged.length) { bad("이번 주 지침 준수 판정(weekly-review.md `### 지침 준수`)이 없음"); continue; }
      const seen = new Set(judged.flatMap((s) => s.verdicts.map((v) => v.id)));
      const miss = (rules ?? []).filter((x) => !(x.until && x.until < since) && !seen.has(x.id)).map((x) => x.id);
      if (miss.length) bad(`지침 준수 판정에서 빠진 지침: ${miss.join(", ")}`);
    }
    else if (kind === "점검-양식") {
      for (const s of week.filter((x) => /플러그인/.test(x.title))) {
        const miss = PLUGIN_HEADS.filter((h) => !s.heads.has(h));
        if (miss.length) bad(`${s.date} 플러그인 점검에 ${miss.join("·")} 칸이 없음`);
      }
    } else if (kind === "재발-방지") {
      if (!facts.pmPrs) { unchecked.push(r.id); continue; }
      const miss = facts.pmPrs.filter((p) => !/재발\s*방지/.test(String(p.body ?? "")));
      if (miss.length) bad(`재발 방지를 적지 않은 PM PR ${miss.map((p) => `#${p.number}`).join(", ")}`);
    } else if (kind === "플러그인-설치") {
      if (!facts.plugins) { unchecked.push(r.id); continue; }
      const miss = facts.plugins.filter((p) => !allowed.has(p.name) && !allowed.has(p.name.split("@")[0]));   // "이름@마켓" 은 이름만으로도 허락
      if (miss.length) bad(`허락 기록 없이 켜진 플러그인: ${miss.map((p) => `${p.repo} ${p.name}`).join(", ")}`);
    } else if (kind === "일괄-적용") {
      if (!facts.drift) { unchecked.push(r.id); continue; }
      if (facts.drift.length) bad(`프로젝트 호출 파일이 엔진과 다름(열린 [설정] Issue ${facts.drift.map((n) => `#${n}`).join(", ")})`);
    } else if (kind === "구조-반영") {
      if (facts.checkProjects == null) { unchecked.push(r.id); continue; }
      const hits = String(facts.checkProjects).split(" / ").filter((l) => /D4 구조 지도|U3/.test(l));
      if (hits.length) bad(`구조 그림·화면 반영 점검 경고 ${hits.length}건`);
    } else if (kind === "속도-기록" || kind === "토큰-기록") {
      // 2.90.0: 건강검진이 매일 [speed] Issue에 남기는 댓글(scripts/speed.mjs). speed = [{at, tokens}] 기간 안 댓글.
      if (!facts.speed) { unchecked.push(r.id); continue; }
      if (!facts.speed.length) bad("이번 주 상황별 속도 기록([speed] 댓글)이 없음");
      else if (kind === "토큰-기록" && !facts.speed.some((x) => x.tokens)) bad("이번 주 속도 기록에 토큰 사용이 없음");
    } else { unchecked.push(r.id); counted--; }
  }
  // 수동 지침: 이번 주 섹션에 PM이 적은 어김
  for (const s of week) for (const v of s.violations) violations.push({ id: /^(R\d+)/.exec(v)?.[1] ?? "수동", why: v.replace(/^R\d+\s*[:·-]?\s*/, "") });
  // 준수 판정의 '어김'도 센다(같은 지침을 `### 지침 어김`에 이미 적었으면 한 번만).
  // 한 주에 여러 번 판정하면 아래(나중) 판정이 이긴다 — 어김을 고친 뒤 다시 판정하면 그 지침은 더 세지 않음(2.62.0).
  const last = new Map();
  // 섹션은 날짜 내림차순이라, 날짜 오름차순·같은 날은 파일 순서로 다시 줄 세워 가장 나중 판정이 남게 한다.
  const chrono = [...week].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.order ?? 0) - (b.order ?? 0)));
  for (const s of chrono) for (const v of s.verdicts) last.set(v.id, v);
  for (const v of last.values()) {
    if (v.verdict === "어김" && !violations.some((x) => x.id === v.id)) violations.push({ id: v.id, why: v.why || "준수 판정에서 어김" });
  }
  return { violations, unchecked, counted };
}

/** 프로젝트 .claude/settings.json 에서 켜진 플러그인 이름(enabledPlugins true). 값은 이름만. */
export function enabledPlugins(settingsText) {
  try {
    const j = JSON.parse(String(settingsText ?? ""));
    const e = j?.enabledPlugins;
    if (Array.isArray(e)) return e.filter((x) => typeof x === "string");
    if (e && typeof e === "object") return Object.entries(e).filter(([, v]) => v === true).map(([k]) => k);
  } catch { /* 형식 틀림 → 없음 */ }
  return [];
}

export { DRIFT_MARK };   // 2.88.0: health.mjs 한 곳에서 정의

/** 보고서 한 단락. ledger = { rules, adoption, checks, error } */
export function ledgerSection(l) {
  if (!l) return "";
  if (l.error) return `### PM 지침·제안\n_${l.error}_`;
  const a = l.adoption;
  const c = l.checks;
  return [
    "### PM 지침·제안",
    `- 지침 ${l.rules}개 (자동 확인 ${c.counted}개${c.unchecked.length ? `, 이번엔 확인 못 함 ${c.unchecked.join(", ")}` : ""}) · 어김 ${c.violations.length}건`,
    ...c.violations.slice(0, 8).map((v) => `  - ${v.id}: ${v.why}`),
    a ? `- 지난 PM 제안 반영 (${a.date}): ${a.adopted}/${a.total} — 반영 ${a.done} · 진행 ${a.moving} · 접음 ${a.dropped} · 대기 ${a.waiting}` : "- 지난 PM 제안: 기록 없음",
  ].join("\n");
}

/**
 * 회고 준비 단계에서 부른다. gh(허브)·ghFor(repo) 클라이언트로 PM PR·플러그인·호출 파일 차이를 읽는다. 한 사실을 못 읽어도 나머지는 계속.
 */
export async function loadPmLedger({ gh, ghFor, registry, sinceMs, untilMs, checkProjects, root = ".", log = console.log }) {
  let rulesText, reviewText;
  try { rulesText = fs.readFileSync(`${root}/${RULES_FILE}`, "utf8"); } catch { return { error: `${RULES_FILE} 없음 — 지침 장부를 만들어야 해요` }; }
  try { reviewText = fs.readFileSync(`${root}/${REVIEW_FILE}`, "utf8"); } catch { reviewText = ""; }
  const rules = parseRules(rulesText);
  const sections = parseReview(reviewText);
  const facts = { checkProjects };
  try {
    const prs = await gh.all(`/pulls?state=closed&sort=updated&direction=desc&per_page=100`);
    facts.pmPrs = prs.filter((p) => p.merged_at && Date.parse(p.merged_at) >= sinceMs && Date.parse(p.merged_at) <= untilMs
      && (p.labels ?? []).some((x) => (x?.name ?? x) === "orch:pm")).map((p) => ({ number: p.number, body: p.body }));
  } catch (e) { log(`[pm-ledger] pm prs: ${e.status ?? e.message}`); }
  try {
    const plugins = [];
    for (const { repo } of registry?.projects ?? []) {
      const f = await ghFor(repo).get(`/contents/.claude/settings.json`, { allow404: true });
      if (f?.content) for (const name of enabledPlugins(Buffer.from(f.content, "base64").toString("utf8"))) plugins.push({ repo, name });
    }
    facts.plugins = plugins;
  } catch (e) { log(`[pm-ledger] plugins: ${e.status ?? e.message}`); }
  try {
    const open = await gh.all(`/issues?labels=${encodeURIComponent("orch:setup")}&state=open&per_page=50`);
    facts.drift = open.filter((i) => !i.pull_request && String(i.body ?? "").includes(DRIFT_MARK)).map((i) => i.number);
  } catch (e) { log(`[pm-ledger] drift: ${e.status ?? e.message}`); }
  try {
    const issue = (await gh.all(`/issues?labels=${encodeURIComponent("orch:speed")}&state=open`)).find((i) => !i.pull_request);
    const cs = issue ? await gh.all(`/issues/${issue.number}/comments?since=${encodeURIComponent(new Date(sinceMs).toISOString())}`) : [];
    facts.speed = cs.filter((c) => String(c.body ?? "").includes("<!-- orch-speed:v1 ") && Date.parse(c.created_at) <= untilMs)
      .map((c) => ({ at: c.created_at, tokens: /"tokens":\{/.test(c.body) }));
  } catch (e) { log(`[pm-ledger] speed: ${e.status ?? e.message}`); }
  return { rules: rules.length, adoption: reviewAdoption(sections, untilMs), checks: ruleChecks({ rules, sections, sinceMs, untilMs, facts }) };
}
