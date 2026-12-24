// PM 지침 장부·주간 점검 기록 (상황판 2.62.0). 결정적, AI 호출 없음.
// docs/pm/rules.md(사용자가 PM에게 준 지침, 원문)와 docs/pm/weekly-review.md(매주 PM 점검 결과, 날짜 섹션)를 읽어
// 주간 회고(scripts/retro.mjs)에 두 숫자를 넣는다:
//   1) 지난 PM 제안 반영률 — 가장 최근 점검 섹션의 `### 추천`·`### 제안` 줄 상태([대기]·[진행]·[반영]·[접음])
//   2) 지침 어김 — `확인`이 `자동:`인 지침은 기록으로 세고, `수동`인 지침은 그 주 섹션 `### 지침 어김`에 PM이 적은 줄을 센다.
//      일요일 지침 준수 점검(R14)은 `### 지침 준수`에 장부의 모든 지침을 지킴/어김/확인 못 함으로 판정하고, 빠진 지침이 있으면 어김(판정한 날이나 그 뒤에 받은 지침은 빼고).
//   3) (2.93.1) 플러그인·도구 후보 보고 양식(R16: 후보마다 뭘 봤나·왜 봤나·왜 채택/별로), 플러그인 없이 화면 확인(R17: 허브·프로젝트에
//      플러그인 설정·설치가 없는지 + 그 주 스텝 PR의 '화면 확인 경고' 수). 보고가 없던 주는 '해당 없음', 수동 지침은 '수동 확인'으로 보고서에 적는다.
// 값·비밀은 읽지도 쓰지도 않는다(파일 이름·라벨·PR 본문의 '재발 방지' 글자, 설정의 플러그인 이름만 본다).
import fs from "node:fs";
import { DRIFT_MARK, STEP_PR_RE } from "./health.mjs";
import { stepBodyOf } from "./orch/one-pr.mjs";
import { SCREEN_HEADING } from "./orch/tool-rules.mjs";
import { kstDate, DAY_RE } from "./orch/iso-time.mjs";   // 2.159.0 한국 날짜 한 곳
import { escRe } from "./orch/data-files.mjs";
import { SETUP_LABEL } from "./orch/setup-check.mjs";
import { PM_LABEL } from "./orch/outside-work.mjs";
import { SPEED_MARK } from "./speed.mjs";

export const RULES_FILE = "docs/pm/rules.md";
export const REVIEW_FILE = "docs/pm/weekly-review.md";
export { kstDate };

/** 장부 표 → [{id, kind, said, date, until, how, check}]. 머리줄·구분줄·형식이 틀린 줄은 건너뛴다. */
export function parseRules(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (cells.length < 7 || !/^R\d+$/.test(cells[0])) continue;
    const [id, kind, said, date, until, how, check] = cells;
    out.push({ id, kind, said, date, until: DAY_RE.test(until) ? until : null, how, check });
  }
  return out;
}

export const STATUS = { "대기": "waiting", "진행": "moving", "반영": "done", "접음": "dropped" };
/**
 * 점검 기록 → [{date, title, heads:Set, proposals:[{status, text}], violations:[text], allowed:[name]}] (날짜 내림차순).
 * 섹션은 `## YYYY-MM-DD ...`. 제안은 `### 추천`·`### 제안` 아래 `- [상태] ...` 줄. 지침 어김은 `### 지침 어김` 아래 `- ...`(없음 제외).
 * 지침 준수 판정은 `### 지침 준수` 아래 `- R1 지킴` · `- R5 어김: 이유` · `- R3 확인 못 함: 이유` 줄(verdicts).
 * 후보 보고(2.93.1, R16)는 `### 추천`·`### 제안`·`### 통과한 것`·`### 탈락` 아래 `- 후보` 줄과 그 아래 들여 쓴 줄(candidates, `없음` 제외).
 */
export function parseReview(text) {
  const secs = [];
  let cur = null;
  let head = "";
  let cand = null;   // 들여 쓴 줄을 이어 붙일 마지막 후보
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trimEnd();
    const m = /^## (\d{4}-\d{2}-\d{2})\b\s*(.*)$/.exec(line);
    if (m) { cur = { date: m[1], order: secs.length, title: m[2].trim(), heads: new Set(), proposals: [], violations: [], allowed: [], verdicts: [], candidates: [] }; secs.push(cur); head = ""; cand = null; continue; }
    if (!cur) continue;
    const h = /^### (.+)$/.exec(line);
    if (h) { head = h[1].trim(); cur.heads.add(head.replace(/\s*\(.*\)$/, "")); cand = null; continue; }
    if (cand && /^\s+\S/.test(line)) { cand.text += `\n${line.trim()}`; continue; }
    const allow = /^- 설치 허락:\s*(.+)$/.exec(line);
    if (allow) { cur.allowed.push(...allow[1].split(/[,\s]+/).filter(Boolean)); cand = null; continue; }
    const item = /^- (.+)$/.exec(line);
    if (!item) { if (line) cand = null; continue; }
    cand = null;
    if (CANDIDATE_HEADS.test(head) && !/^없음(\s|$|[.(])/.test(item[1])) { cand = { head: head.replace(/\s*\(.*\)$/, ""), text: item[1] }; cur.candidates.push(cand); }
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
/** 2.93.1 R16: 후보 줄이 있는 칸, 후보 보고 섹션 제목, 후보마다 적을 세 가지(사용자 말 "뭘봤고, 왜봤고, 왜 채택/별로"). */
const CANDIDATE_HEADS = /^(추천|제안|통과한 것|탈락)/;
export const REPORT_TITLE = /플러그인|도구 후보|도구 점검/;
export const WHY_LABELS = [["뭘 봤나", /뭘\s*봤나/], ["왜 봤나", /왜\s*봤나/], ["왜 채택/별로", /왜\s*(채택|별로)/]];
/** 후보 글에서 빠진 칸 이름들(없으면 빈 배열). */
export const missingWhy = (text) => WHY_LABELS.filter(([, re]) => !re.test(String(text ?? ""))).map(([name]) => name);

/**
 * 2.93.1 R17: 엔진 스텝 PR(본문 `<!-- orch-run:N:S -->` 표시, core.mjs prMarker)이고 '화면 확인 경고' 제목이 줄 하나로 있는 본문인가.
 * 글 속에 제목을 인용만 한 PM·문서 PR은 세지 않는다(검수 지적: 이 PR 본문 자체가 1건으로 셈).
 */
const SCREEN_LINE = new RegExp(`^${escRe(SCREEN_HEADING)}\\s*$`, "m");
export const screenWarnedStepPr = (body) => STEP_PR_RE.test(String(body ?? "")) && SCREEN_LINE.test(stepBodyOf(body));

/** 2.93.1 R17: `.claude/settings.json` 에서 플러그인을 켜거나 마켓을 더한 설정 → ["enabledPlugins: a@m", "extraKnownMarketplaces: m"]. */
export function pluginSettings(settingsText) {
  const out = enabledPlugins(settingsText).map((n) => `enabledPlugins: ${n}`);
  try {
    const m = JSON.parse(String(settingsText ?? ""))?.extraKnownMarketplaces;
    if (m && typeof m === "object") out.push(...Object.keys(m).map((k) => `extraKnownMarketplaces: ${k}`));
  } catch { /* 형식 틀림 → 없음 */ }
  return out;
}
/**
 * 2.93.1 R17: 워크플로 글에서 플러그인·마켓 설치(주석 줄 제외) → 80자 글 목록.
 * claude-code-action `plugins:`·`plugin_marketplaces:` 입력은 이름마다 `plugins: 이름`으로 뽑는다 — 한 줄 값(쉼표·빈칸으로 나눔)과
 * `|`·`>` 블록·목록(키보다 더 들여 쓴 다음 줄들) 모두. 값이 비면 설치가 없으니 세지 않는다. `plugin install 이름`은 `plugin install: 이름`.
 * 이름 단위로 뽑아야 `설치 허락: 이름`과 맞춰 볼 수 있다(검수 지적: 블록 입력에서 이름이 버려져 허락받은 설치도 어김으로 셌음).
 */
const INSTALL_RE = /^\s*(plugins|plugin_marketplaces)\s*:|\bplugin\s+(install|enable|marketplace\s+add)\b|\/plugin\s+(install|marketplace)|enabledPlugins|extraKnownMarketplaces/;
export function pluginInstalls(workflowText) {
  const lines = String(workflowText ?? "").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*#/.test(l) || !INSTALL_RE.test(l)) continue;
    const key = /^(\s*)(plugins|plugin_marketplaces)\s*:\s*(.*)$/.exec(l);
    if (key) {
      let vals = key[3].replace(/(^|\s)#.*$/, "").trim();
      if (vals === "" || /^[|>][-+]?$/.test(vals)) {
        vals = "";
        while (i + 1 < lines.length && (!lines[i + 1].trim() || lines[i + 1].search(/\S/) > key[1].length)) {
          i++;
          if (!/^\s*#/.test(lines[i])) vals += `\n${lines[i]}`;
        }
      }
      const names = vals.split(/[\s,]+/).map((x) => x.replace(/^["'[]+|["'\]]+$/g, "")).filter((x) => x && x !== "-");
      for (const n of names) out.push(`${key[2]}: ${n}`.slice(0, 80));
      continue;
    }
    const inst = /\bplugin\s+(?:install|enable)\s+([^\s"']+)/.exec(l);
    out.push(inst ? `plugin install: ${inst[1]}`.slice(0, 80) : l.trim().slice(0, 80));
  }
  return out;
}

/**
 * 지침 어김 판정. facts = { pmPrs:[{number, body}] 기간 안 반영된 orch:pm PR, plugins:[{repo, name}] 프로젝트에 켜진 플러그인,
 *   drift:[number] 열린 호출 파일 차이 Issue, checkProjects: 점검 경고 줄(문자열),
 *   pluginSetup:[{repo, file, what}] 허브·프로젝트의 플러그인 설정·설치(R17), screen:{count, prs:[string]} 기간 안 '화면 확인 경고' 스텝 PR(R17) }.
 *   못 읽은 사실은 undefined → 그 지침은 '확인 못 함'.
 * @returns {{violations:{id, why}[], unchecked:string[], counted:number, manual:string[], na:{id, why}[], info:{id, text}[]}}
 *   manual = 기록으로 못 세는 수동 지침(일요일 준수 점검에서 PM이 판정), na = 이번 주 볼 거리가 없던 자동 지침, info = 어김은 아닌 숫자.
 */
export function ruleChecks({ rules, sections, sinceMs, untilMs, facts = {} }) {
  const since = kstDate(sinceMs), until = kstDate(untilMs);
  const week = (sections ?? []).filter((s) => s.date >= since && s.date <= until);
  const allowed = new Set((sections ?? []).flatMap((s) => s.allowed));
  const violations = [];
  const unchecked = [];
  const manual = [];
  const na = [];
  const info = [];
  let counted = 0;
  for (const r of rules ?? []) {
    if (r.until && r.until < since) continue;   // 기한 지난 일정은 세지 않음
    const check = String(r.check);
    if (!check.startsWith("자동:")) { manual.push(r.id); continue; }
    const kind = check.slice(3);
    counted++;
    const bad = (why) => violations.push({ id: r.id, why });
    if (kind === "주간-점검") { if (!week.length) bad("이번 주 PM 점검 기록(weekly-review.md 날짜 섹션)이 없음"); }
    else if (kind === "준수-점검") {
      const judged = week.filter((s) => s.heads.has("지침 준수"));
      if (!judged.length) { bad("이번 주 지침 준수 판정(weekly-review.md `### 지침 준수`)이 없음"); continue; }
      const seen = new Set(judged.flatMap((s) => s.verdicts.map((v) => v.id)));
      // 2.232.0: 판정한 날이나 그 뒤에 받은 지침은 그 판정에 있을 수 없다 — 받은 다음 날 판정부터(아래 보고-이유와 같은 기준. 12-22 16:34 판정 뒤 16:38에 받은 R29를 빠졌다고 셈)
      const judgedOn = judged.map((s) => s.date).sort().at(-1);
      const miss = (rules ?? []).filter((x) => !(x.until && x.until < since) && !(x.date >= judgedOn) && !seen.has(x.id)).map((x) => x.id);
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
    } else if (kind === "보고-이유") {
      // R16: 받은 날 다음 날부터의 후보 보고만 본다(받은 날 당일 보고는 지침을 받기 전에 쓴 것일 수 있음 — 12-12 플러그인 점검).
      const cands = week.filter((s) => REPORT_TITLE.test(s.title) && (!r.date || s.date > r.date))
        .flatMap((s) => (s.candidates ?? []).map((c) => ({ date: s.date, ...c })));
      if (!cands.length) { na.push({ id: r.id, why: "이번 주 플러그인·도구 후보 보고 없음" }); continue; }
      const miss = cands.map((c) => ({ c, m: missingWhy(c.text) })).filter((x) => x.m.length);
      if (miss.length) bad(`후보 보고 ${cands.length}개 중 ${miss.length}개에 칸이 빠짐: ${miss.slice(0, 4).map(({ c, m }) => `${c.date} ${c.head} '${c.text.split(/[:\n(]/)[0].trim().slice(0, 24)}'(${m.join("·")})`).join(", ")}${miss.length > 4 ? " 외" : ""}`);
    } else if (kind === "화면-지시") {
      // R17: 화면 확인은 지시만(플러그인 없이). 설정·설치가 있으면 어김, 화면 확인 경고 수는 숫자로만 보고(경고는 어김이 아님 — tool-rules.mjs).
      if (facts.screen) info.push({ id: r.id, text: `이번 주 화면 확인 경고(화면 안 열고 바꾼 스텝 PR) ${facts.screen.count}건${facts.screen.prs?.length ? ` — ${facts.screen.prs.slice(0, 6).join(", ")}${facts.screen.prs.length > 6 ? " 외" : ""}` : ""}` });
      else info.push({ id: r.id, text: "이번 주 화면 확인 경고 수를 읽지 못함" });
      if (!facts.pluginSetup) { unchecked.push(r.id); continue; }
      // 사용자가 나중에 `설치 허락`한 이름은 R4처럼 빼 준다("이름@마켓"은 이름만으로도 허락).
      const ok = (what) => {
        const name = /^(enabledPlugins|extraKnownMarketplaces|plugins|plugin_marketplaces|plugin install): (.+)$/.exec(what)?.[2];
        return name ? allowed.has(name) || allowed.has(name.split("@")[0]) : [...allowed].some((n) => n.length > 2 && what.includes(n));
      };
      const hits = facts.pluginSetup.filter((p) => !ok(p.what));
      if (hits.length) bad(`플러그인 없이 하기로 했는데 플러그인 설정·설치가 있음: ${hits.slice(0, 5).map((p) => `${p.repo} ${p.file}(${p.what})`).join(", ")}${hits.length > 5 ? " 외" : ""}`);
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
  return { violations, unchecked, counted, manual, na, info };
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
    ...(c.manual?.length ? [`- 수동 확인(기록으로 못 셈 — 일요일 지침 준수 점검에서 PM이 판정): ${c.manual.join(", ")}`] : []),
    ...(c.na ?? []).map((x) => `- ${x.id} 해당 없음: ${x.why}`),
    ...(c.info ?? []).map((x) => `- ${x.id}: ${x.text}`),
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
  // .claude/settings.json 은 R4·R17이 같이 본다 — 저장소마다 한 번만 읽는다(못 읽으면 예외를 그대로 넘겨 그 지침만 '확인 못 함').
  const settingsCache = new Map();
  const settingsOf = (repo) => {
    if (!settingsCache.has(repo)) settingsCache.set(repo, ghFor(repo).get(`/contents/.claude/settings.json`, { allow404: true })
      .then((f) => (f?.content ? Buffer.from(f.content, "base64").toString("utf8") : null)));
    return settingsCache.get(repo);
  };
  try {
    const prs = await gh.all(`/pulls?state=closed&sort=updated&direction=desc&per_page=100`);
    facts.pmPrs = prs.filter((p) => p.merged_at && Date.parse(p.merged_at) >= sinceMs && Date.parse(p.merged_at) <= untilMs
      && (p.labels ?? []).some((x) => (x?.name ?? x) === PM_LABEL)).map((p) => ({ number: p.number, body: p.body }));
  } catch (e) { log(`[pm-ledger] pm prs: ${e.status ?? e.message}`); }
  try {
    const plugins = [];
    for (const { repo } of registry?.projects ?? []) {
      const text = await settingsOf(repo);
      if (text) for (const name of enabledPlugins(text)) plugins.push({ repo, name });
    }
    facts.plugins = plugins;
  } catch (e) { log(`[pm-ledger] plugins: ${e.status ?? e.message}`); }
  try {
    const open = await gh.all(`/issues?labels=${encodeURIComponent(SETUP_LABEL)}&state=open&per_page=50`);
    facts.drift = open.filter((i) => !i.pull_request && String(i.body ?? "").includes(DRIFT_MARK)).map((i) => i.number);
  } catch (e) { log(`[pm-ledger] drift: ${e.status ?? e.message}`); }
  try {
    const issue = (await gh.all(`/issues?labels=${encodeURIComponent("orch:speed")}&state=open`)).find((i) => !i.pull_request);
    const cs = issue ? await gh.all(`/issues/${issue.number}/comments?since=${encodeURIComponent(new Date(sinceMs).toISOString())}`) : [];
    facts.speed = cs.filter((c) => String(c.body ?? "").includes(SPEED_MARK) && Date.parse(c.created_at) <= untilMs)
      .map((c) => ({ at: c.created_at, tokens: /"tokens":\{/.test(c.body) }));
  } catch (e) { log(`[pm-ledger] speed: ${e.status ?? e.message}`); }
  // 2.93.1 R17: 허브와 등록 프로젝트(허브 포함 목록)의 .claude/settings.json 플러그인 설정과 워크플로의 플러그인 설치 줄.
  const repos = [...new Set([registry?.hub, ...(registry?.projects ?? []).map((p) => p.repo)].filter(Boolean))];
  try {
    const found = [];
    for (const repo of repos) {
      const c = ghFor(repo);
      const text = await settingsOf(repo);
      if (text) for (const what of pluginSettings(text)) found.push({ repo, file: ".claude/settings.json", what });
      const list = await c.get(`/contents/.github/workflows`, { allow404: true });
      for (const w of Array.isArray(list) ? list : []) {
        if (!/\.ya?ml$/.test(w?.name ?? "")) continue;
        const wf = await c.get(`/contents/.github/workflows/${encodeURIComponent(w.name)}`, { allow404: true });
        if (wf?.content) for (const what of pluginInstalls(Buffer.from(wf.content, "base64").toString("utf8"))) found.push({ repo, file: `.github/workflows/${w.name}`, what });
      }
    }
    facts.pluginSetup = found;
  } catch (e) { log(`[pm-ledger] plugin setup: ${e.status ?? e.message}`); }
  // 2.93.1 R17: 기간 안에 만든 스텝 PR 중 본문에 엔진의 '화면 확인 경고' 절이 있는 것(tool-rules.mjs SCREEN_HEADING).
  try {
    const prs = [];
    for (const repo of repos) {
      const c = ghFor(repo);
      for (let page = 1; page <= 5; page++) {
        const list = await c.get(`/pulls?state=all&sort=created&direction=desc&per_page=100&page=${page}`);
        for (const p of list ?? []) {
          const at = Date.parse(p.created_at);
          if (at >= sinceMs && at <= untilMs && screenWarnedStepPr(p.body)) prs.push(`${repo.split("/")[1]}#${p.number}`);
        }
        if (!list?.length || list.length < 100 || Date.parse(list[list.length - 1].created_at) < sinceMs) break;
      }
    }
    facts.screen = { count: prs.length, prs };
  } catch (e) { log(`[pm-ledger] screen warnings: ${e.status ?? e.message}`); }
  return { rules: rules.length, adoption: reviewAdoption(sections, untilMs), checks: ruleChecks({ rules, sections, sinceMs, untilMs, facts }) };
}
