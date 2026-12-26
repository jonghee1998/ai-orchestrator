// 하루 기록 (health.yml이 부른다, AI 안 씀). 등록된 저장소에서 하루에 끝난 카드의 시간·비용과 예약된 AI 실행이 쓴 토큰을 읽어
// 허브의 [speed] Issue에 날마다 댓글 하나(표 + 기계용 JSON)로 쌓는다. 방법과 옛 기준치: docs/pm/speed.md.
// 카드의 시간과 비용은 새 엔진이 카드에 적어 둔 것을 그대로 쓴다(cards.mjs).
//   node scripts/speed.mjs            (ORCH=엔진 폴더, GITHUB_TOKEN, GITHUB_REPOSITORY; 직접 볼 때 SPEED_HOURS=24 SPEED_DRY=1)
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { client } from "./orch/github.mjs";
import { isActionsBot } from "./orch/core.mjs";
import { writeMarker, readMarker } from "./orch/markers.mjs";
import { kstDay, kstHour, KST_DAY_START_HOUR } from "./orch/iso-time.mjs";
import { closedCards, engineState } from "./cards.mjs";

export const SPEED_LABEL = "orch:speed";
export const SPEED_MARK = "<!-- orch-speed:v1 ";
const t = (s) => (s ? Date.parse(s) : null);
const short = (r) => String(r).split("/")[1];
const round2 = (x) => Math.round(x * 100) / 100;

export function quantile(xs, q) {
  const v = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = (v.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return Math.round((v[lo] + (v[hi] - v[lo]) * (i - lo)) * 100) / 100;
}

/** 속도를 나눠 보는 상황. docs/pm/rules.md '속도 상황 기준'과 같은 목록·같은 순서(speed.test가 견줌). [키, 이름, 판별] */
export const SITUATIONS = [
  ["clean", "깔끔", (c) => c.round === 1 && c.waited < 1],
  ["fixed", "다시 고침", (c) => c.round > 1],
  ["waited", "기다림", (c) => c.waited >= 1],
];

/** 끝난 카드 표: 저장소마다 한 줄, 상황마다 한 줄, 그 아래 카드 목록. 취소한 카드는 쓴 돈만 목록에 적는다. */
export function cardTable(all) {
  const cards = all.filter((c) => c.done), dropped = all.filter((c) => !c.done).map((c) => `- ${short(c.repo)} #${c.number} ${c.title}: 취소 · $${c.cost}`);
  if (!cards.length) return ["- 이 기간에 끝난 카드 없음", ...dropped].join("\n");
  const mid = (l, k) => `${quantile(l.map((c) => c[k]), 0.5)} / ${Math.max(...l.map((c) => c[k]))}`;
  const row = (name, l) => `| ${name} | ${l.length} | ${mid(l, "minutes")} | ${mid(l, "cost")} | ${l.filter((c) => c.round === 1).length} |`;
  const head = "| | 카드 | 걸린 분 (중간값 / 가장 큼) | 비용 $ (중간값 / 가장 큼) | 한 번에 끝남 |\n|---|---|---|---|---|";
  const by = [...new Set(cards.map((c) => c.repo))].map((r) => row(short(r), cards.filter((c) => c.repo === r)));
  const sit = SITUATIONS.map(([, name, is]) => [name, cards.filter(is)]).filter(([, l]) => l.length).map(([name, l]) => row(`상황: ${name}`, l));
  const list = cards.map((c) => `- ${short(c.repo)} #${c.number} ${c.title}: ${c.minutes}분 · $${c.cost} · ${c.round}번 만듦${c.waited >= 1 ? ` · 기다림 ${c.waited}분` : ""}`);
  return [head, ...by, ...sit, "", ...list, ...dropped].join("\n");
}

// ---- 토큰. 예약된 AI 실행이 올리는 작은 아티팩트의 이름(엔진 meter.mjs)만 읽는다. 로그는 받지 않는다. 카드의 비용은 카드에 적혀 있어 여기 없다.
/**
 * 100만 토큰당 달러(API 값으로 환산한 비교용, 구독이라 실제 청구액 아님). 캐시 쓰기는 5분 보관(cw) = 입력의 1.25배, 1시간 보관(cw1h) = 2배.
 */
export const PRICE = {
  opus: { in: 4, out: 20, cr: 0.2, cw: 5, cw1h: 8 },
  sonnet: { in: 2, out: 10, cr: 0.1, cw: 2.5, cw1h: 4 },
  fable: { in: 8, out: 40, cr: 0.2, cw: 10, cw1h: 16 },
  haiku: { in: 0.1, out: 0.5, cr: 0.01, cw: 0.125, cw1h: 0.2 },
};
/** 경고 기준. docs/pm/rules.md '토큰 효율' 줄과 같은 값. */
export const TOKEN_WARN = { runCost: 2, cacheRead: 2_500_000, dayRatio: 1.5 };

/** orch-tokens_<역할>_<모델묶음>_<입력>_<출력>_<캐시읽기>_<캐시쓰기>_<턴>_<초>_<job>_<시도>[_w1h<1시간 몫>] → 기록, 아니면 null. 옛 기록(w1h 없음)은 전부 1시간 보관. */
export function parseTokenArtifact(name) {
  const m = /^orch-tokens_([\w-]+?)_(opus|sonnet|fable|haiku|other)_(\d+)_(\d+)_(\d+)_(\d+)_(\d+)_(\d+)_([\w-]+)_(\d+)(?:_w1h(\d+))?$/.exec(String(name ?? ""));
  if (!m) return null;
  const [, role, fam, ...rest] = m;
  const [input, output, cacheRead, cacheWrite, turns, seconds] = rest.slice(0, 6).map(Number);
  return { role, fam, input, output, cacheRead, cacheWrite, cacheWrite1h: rest[8] === undefined ? cacheWrite : Math.min(+rest[8], cacheWrite), turns, seconds, job: rest[6], attempt: +rest[7] };
}

export function tokenCost(r) {
  const p = PRICE[r.fam] ?? PRICE.opus;
  const w1h = r.cacheWrite1h ?? r.cacheWrite;
  return Math.round(((r.input * p.in + r.output * p.out + r.cacheRead * p.cr + (r.cacheWrite - w1h) * p.cw + w1h * p.cw1h) / 1e6) * 100) / 100;
}

/** 한 저장소의 기간 안 토큰 기록. 아티팩트 목록은 새것부터라 기간보다 오래된 것이 나오면 멈춘다(최대 30쪽 — 놓친 날을 3일까지 채우므로). 다 못 읽으면 실패로 알려 모자란 합을 평소 값으로 쌓지 않는다. */
export async function collectTokens(gh, repo, sinceMs, untilMs) {
  const out = [];
  for (let page = 1; page <= 30; page++) {
    const data = await gh.get(`/repos/${repo}/actions/artifacts?per_page=100&page=${page}`, { allow404: true });
    const items = data?.artifacts ?? [];
    let older = false;
    for (const a of items) {
      const at = t(a.created_at);
      if (at < sinceMs) { older = true; continue; }
      if (at >= untilMs) continue;
      const r = parseTokenArtifact(a.name);
      if (r) out.push({ ...r, repo, run: a.workflow_run?.id ?? null, at: a.created_at, cost: tokenCost(r) });
    }
    if (older || items.length < 100) return out;
  }
  throw new Error("토큰 기록이 3000개를 넘어 기간 앞쪽을 못 읽음");
}

/** 카드와 예약 실행을 한 표로: 저장소 × 역할 × 모델 묶음. total은 둘을 더한 하루 합. */
export function tokenSummary(recs, cards = []) {
  const rows = {};
  const add = (repo, role, fam, cost, cacheRead = 0) => {
    const x = (rows[`${repo}|${role}|${fam}`] ??= { repo, role, fam, n: 0, cost: 0, cacheRead: 0 });
    x.n++; x.cost += cost; x.cacheRead += cacheRead;
  };
  for (const r of recs) add(short(r.repo), r.role, r.fam, r.cost, r.cacheRead);
  for (const c of cards) add(short(c.repo), "card", "-", c.cost);
  const list = Object.values(rows).map((x) => ({ ...x, cost: round2(x.cost) })).sort((a, b) => b.cost - a.cost);
  return {
    total: round2(list.reduce((n, x) => n + x.cost, 0)), runs: recs.length + cards.length, rows: list,
    big: recs.filter((r) => r.cost >= TOKEN_WARN.runCost || r.cacheRead >= TOKEN_WARN.cacheRead).sort((a, b) => b.cost - a.cost),
  };
}

/** 앞 [speed] 댓글들의 토큰 합 중간값과 비교해 오늘이 1.5배를 넘으면 경고 한 줄. */
export function dayWarning(total, prevTotals) {
  const med = quantile(prevTotals, 0.5);
  if (med == null || med <= 0 || total <= med * TOKEN_WARN.dayRatio) return null;
  return `⚠️ 오늘 토큰 사용이 평소(앞 기록 중간값 $${med})의 ${Math.round((total / med) * 10) / 10}배예요.`;
}

export function tokenTable(ts, warn = null) {
  if (!ts.runs && !ts.partial) return "- 이 기간 기록 없음";
  const lines = [`합계 환산 $${ts.total} (${ts.runs}번, API 값으로 바꾼 비교용)`];
  if (warn) lines.push(warn);
  if (ts.partial) lines.push("⚠️ 못 읽은 저장소가 있어 실제보다 적어요(평소 값에는 안 넣음).");
  if (ts.big.length) lines.push(`⚠️ 한 번에 많이 쓴 예약 실행 ${ts.big.length}개(≥$${TOKEN_WARN.runCost} 또는 캐시 읽기 ≥${TOKEN_WARN.cacheRead / 1e6}M): ${ts.big.slice(0, 5).map((r) => `${short(r.repo)} ${r.role}/${r.fam} $${r.cost}`).join(", ")}`);
  const rows = ts.rows.slice(0, 15).map((r) => `| ${r.repo} | ${r.role === "card" ? "카드" : r.role} | ${r.fam} | ${r.n} | ${r.cost} | ${r.role === "card" ? "-" : `${Math.round(r.cacheRead / 1000)}k`} |`);
  return `${lines.join("\n")}\n\n| 저장소 | 역할 | 모델 | 실행 | 환산 $ | 캐시 읽기 |\n|---|---|---|---|---|---|\n${rows.join("\n")}`;
}

/**
 * 앞 댓글의 기계용 JSON에서 토큰 합(tokens.total)만.
 * 2.180.0 [버그]: 기록이 하나도 없던 날(실행 0번·합 0 — 엔진 일시정지·기록 못 읽음)은 '평소'가 아니라 빼고 센다.
 * 전에는 0인 날이 중간값을 끌어내려(12-14~18 일시정지 5일) 12-22에 '평소($0.7)의 190배' 같은 거짓 경고가 떴다.
 */
export function prevTokenTotals(comments) {
  return (comments ?? []).map((c) => readMarker(c.body, "speed")?.tokens ?? null)
    .filter((tk) => tk != null && typeof tk.total === "number" && tk.total > 0 && !(tk.runs === 0) && !tk.partial)
    .map((tk) => tk.total);
}

/** 날마다 쌓는 댓글. v 4부터 카드 기록이다(3까지는 옛 엔진의 계획 단계 기록). */
export function dailyComment(cards, range, tokens = null, warn = null, missed = []) {
  const data = {
    v: 4, ...range,
    tokens: tokens ? { total: tokens.total, runs: tokens.runs, ...(tokens.partial ? { partial: true } : {}), rows: tokens.rows.map((r) => [r.repo, r.role, r.fam, r.n, r.cost]) } : null,
    cards: cards.map((c) => [short(c.repo), c.number, c.minutes, c.waited, c.round, c.cost, c.done]),
  };
  const gap = missed.length ? `⚠️ 못 읽은 저장소가 있어 실제보다 적어요: ${missed.map(short).join(", ")}\n\n` : "";
  return `${writeMarker("speed", data)}\n### ⏱ 단계별 시간 ${speedTitleDay(range.until)}\n\n${gap}기간: ${range.since} ~ ${range.until} (UTC, 끝난 카드)\n\n${cardTable(cards)}\n\n#### 토큰\n${tokens ? tokenTable(tokens, warn) : "- 읽지 못함"}`;
}

/** 열린 [speed] Issue의 최근 댓글(최대 30개). */
export async function previousComments(gh, hubRepo) {
  const issue = (await gh.all(`/repos/${hubRepo}/issues?labels=${encodeURIComponent(SPEED_LABEL)}&state=open`)).find((i) => !i.pull_request);
  return issue ? (await gh.all(`/repos/${hubRepo}/issues/${issue.number}/comments`)).filter(byEngine).slice(-30) : [];
}
/** 이 기록은 워크플로 토큰(github-actions)만 쓴다. 공개 저장소라 누구나 같은 모양의 댓글을 달 수 있어 그 밖의 글은 기록으로 치지 않는다. */
const byEngine = (c) => isActionsBot(c?.user);

export { kstDay };   // 2.159.0: iso-time.mjs 것을 예전 이름 그대로 내보냄
/** 2.98.0 기록 제목 날짜 = 한국 날짜. range.until은 UTC "YYYY-MM-DDTHH:MM"이라 08시 기록이 전날로 찍혔다(12-13 기록이 "12-12"). */
export const speedTitleDay = (untilUtc) => kstDay(Date.parse(`${String(untilUtc).slice(0, 16)}:00Z`));

/** 하루 한 번만: 건강검진은 매일 cron 말고도 keeper가 3시간마다 부른다. KST 08시 전이거나 오늘(KST) 기록이 이미 있으면 건너뜀. */
export function shouldPublish(comments, nowMs, day = kstDay(nowMs)) {
  if (day === kstDay(nowMs) && kstHour(nowMs) < KST_DAY_START_HOUR) return false;
  return !(comments ?? []).some((c) => recordDay(c) === day);
}
/** 속도 기록 댓글이 맡은 날(제목의 날짜, 없으면 올린 날). 속도 기록이 아니면 null. */
function recordDay(c) {
  if (!(c?.body ?? "").startsWith(SPEED_MARK)) return null;
  return /단계별 시간 (\d{4}-\d{2}-\d{2})/.exec(c.body)?.[1] ?? kstDay(t(c.created_at));
}

/** 놓친 날은 이만큼까지만 거슬러 쓴다. */
export const SPEED_CATCH_UP = 3;
/**
 * 2.204.0: 이제 쓸 기록들의 창 [{ day, since, until }](오래된 것부터). 하루 = 한국 시간 08시부터 다음 날 08시까지로 고정한다.
 * 전에는 '도는 때부터 24시간 앞'이라, 08:02에 돌고 다음 날 11:26에 돌면 3시간 24분이 빠지고 그 반대면 두 번 세졌다(12-19~21 기록).
 * 마지막 기록 뒤로 빠진 날이 있으면 그 날 것도 따로 쓴다(최대 SPEED_CATCH_UP). 기록이 하나도 없으면 오늘 것만.
 */
export function dueWindows(comments, nowMs) {
  const DAY = 86400_000;
  const end = (day) => Date.parse(`${day}T${String(KST_DAY_START_HOUR).padStart(2, "0")}:00:00+09:00`);
  let last = end(kstDay(nowMs));
  if (last > nowMs) last -= DAY;
  const done = (comments ?? []).map(recordDay).filter((d) => d && d <= kstDay(nowMs)).sort().at(-1) ?? null;   // 앞날로 적힌 것은 버림(기록이 영영 멈추지 않게)
  const out = [];
  for (let i = 0; i < SPEED_CATCH_UP; i++) {
    const until = last - i * DAY, day = kstDay(until);
    if (done ? day <= done : i > 0) break;
    out.unshift({ day, since: until - DAY, until });
  }
  return out;
}

export async function publishDaily(gh, hubRepo, body, log = console.log, nowMs = Date.now(), day = kstDay(nowMs)) {
  const list = (await gh.all(`/repos/${hubRepo}/issues?labels=${encodeURIComponent(SPEED_LABEL)}&state=all`)).filter((i) => !i.pull_request);
  let issue = list.find((i) => i.state === "open") ?? null;
  const prev = issue ? (await gh.all(`/repos/${hubRepo}/issues/${issue.number}/comments`)).filter(byEngine).slice(-10) : [];
  if (!shouldPublish(prev, nowMs, day)) {
    log(`speed: ${day} 기록이 이미 있거나 08시 전이라 건너뜀`);
    return null;
  }
  if (!issue) {
    try { await gh.post(`/repos/${hubRepo}/labels`, { name: SPEED_LABEL, color: "c5def5", description: "단계별 속도 기록 (자동, 매일)" }); } catch (e) { if (e.status !== 422) throw e; }
    issue = await gh.post(`/repos/${hubRepo}/issues`, { title: "[speed] 단계별 속도 기록", body: "건강검진이 매일 한 번, 하루(한국 시간 08시부터 08시까지)에 끝난 카드의 시간과 비용을 댓글로 쌓아요. 방법·기준치: docs/pm/speed.md", labels: [SPEED_LABEL] });
  }
  await gh.post(`/repos/${hubRepo}/issues/${issue.number}/comments`, { body });
  log(`speed: #${issue.number}에 기록`);
  return issue.number;
}

async function main() {
  const env = process.env, hubRepo = env.GITHUB_REPOSITORY, gh = client(env.GITHUB_TOKEN, hubRepo), E = await engineState();
  const reg = JSON.parse(fs.readFileSync("docs/projects.json", "utf8"));
  const repos = [...new Set([hubRepo, ...(reg.projects ?? []).map((p) => p.repo)])].filter((r) => r && r !== reg.engine?.canaryRepo);   // 시험장은 뺀다
  const now = Date.now();
  // 직접 볼 때(SPEED_DRY=1 또는 SPEED_HOURS)는 지금까지의 N시간, 매일 기록은 고정된 하루들. 쓸 날이 없으면 아무것도 읽지 않는다.
  const manual = env.SPEED_DRY === "1" || env.SPEED_HOURS;
  const windows = manual ? [{ day: kstDay(now), since: now - Number(env.SPEED_HOURS ?? 24) * 3600_000, until: now }] : dueWindows(await previousComments(gh, hubRepo), now);
  if (!windows.length) console.log("speed: 새로 쓸 날이 없음");
  for (const w of windows) await recordWindow({ gh, hubRepo, repos, E, dry: env.SPEED_DRY === "1", ...w });
}

export async function recordWindow({ gh, hubRepo, repos, E, dry = false, day, since, until }) {
  const cards = [], recs = [], missed = [];
  for (const r of repos) {
    try { cards.push(...await closedCards(gh, r, since, until, E)); recs.push(...await collectTokens(gh, r, since, until)); }
    catch (e) { missed.push(r); console.log(`::warning::speed: ${r} 읽기 실패 (${e.status ?? e.message})`); }
  }
  const tokens = missed.length < repos.length ? tokenSummary(recs, cards) : null;
  if (tokens && missed.length) tokens.partial = true;   // 표에 적고, 다음 날들의 평소 값에서 뺀다
  let warn = null;
  if (tokens) { try { warn = dayWarning(tokens.total, prevTokenTotals(await previousComments(gh, hubRepo))); } catch (e) { console.log(`::warning::speed: 앞 기록 읽기 실패 (${e.status ?? e.message})`); } }
  const range = { since: new Date(since).toISOString().slice(0, 16), until: new Date(until).toISOString().slice(0, 16) };
  const body = dailyComment(cards, range, tokens, warn, missed);
  console.log(body);
  if (!dry) await publishDaily(gh, hubRepo, body, console.log, Date.now(), day);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e); process.exit(1); });
