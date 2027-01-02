// 사용량 스냅샷(usage.yml, 3시간마다). Claude는 Claude Code가 알려 주는 5시간·7일 사용률, Codex는 codex.mjs가 읽은 5시간·주간 사용률.
// 라벨 orch:usage인 Issue 하나에 <!-- orch-usage:v1 {...} -->로 적고, 상황판 AI 팀 화면과 건강검진이 읽는다.
//   node scripts/lib/usage.mjs publish <stream-json 파일 | ->
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { client } from "./github.mjs";
import { codexStatus } from "./codex.mjs";
import { writeMarker, readMarker } from "./markers.mjs";
import { kst as kstText } from "./time.mjs";

export const USAGE_LABEL = "orch:usage";

// rate_limit_event utilization is a 0–1 fraction (same as the anthropic-ratelimit-unified-* headers).
const pct = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 1000) / 10 : null);
const iso = (sec) => (typeof sec === "number" && sec > 0 ? new Date(sec * 1000).toISOString() : null);

/** Last rate_limit_event in a Claude Code stream-json transcript → {fiveHour, sevenDay, status} or null. */
export function claudeFromStream(text) {
  let info = null;
  for (const j of String(text ?? "").split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } })) if (j?.type === "rate_limit_event" && j.rate_limit_info) info = j.rate_limit_info;
  if (!info) return null;
  const w = info.unifiedWindows ?? {};
  const win = (x) => (x ? { pct: pct(x.utilization), resetsAt: iso(x.resetsAt), status: String(x.status ?? "") || null } : null);
  return { status: String(info.status ?? "") || null, fiveHour: win(w.five_hour), sevenDay: win(w.seven_day) };
}

/** Merge this run's Codex quota read (or its absence) with the previous snapshot. */
export function codexQuota(read, prev, nowIso, note) {
  if (read?.ok) return { quota: { allowed: read.allowed ?? null, fiveHour: read.fiveHour ?? null, weekly: read.weekly ?? null, byLimit: read.byLimit ?? [] }, quotaCheckedAt: nowIso, quotaError: null, needsLogin: false };
  return {
    quota: prev?.quota ?? null,
    quotaCheckedAt: prev?.quotaCheckedAt ?? null,
    quotaError: read?.error ?? note ?? prev?.quotaError ?? null,
    // 2.219.0: 풀림은 읽기에 성공했을 때만 지운다 — 시간 초과 같은 실패를 "정상"으로 적으면 건강검진이 나은 것으로 알렸다
    needsLogin: !!read?.needsLogin || note === "로그인 필요" || !!prev?.needsLogin,
  };
}

export const readUsage = (body) => readMarker(body, "usage");

const kst = (isoStr) => kstText(isoStr, "short");

export function usageBody(u) {
  const c = u.claude;
  const row = (name, w) => `| ${name} | ${w?.pct ?? "?"}% | ${kst(w?.resetsAt)} |`;
  return [
    "3시간마다 갱신하는 AI 사용량입니다. 상황판 AI 팀 탭에 표시됩니다. 직접 수정하지 마세요.",
    "",
    "### Claude (구독 전체, 직접 대화 포함)",
    c ? ["| 구간 | 사용률 | 리셋 (한국시간) |", "| --- | --- | --- |", row("5시간", c.fiveHour), row("7일", c.sevenDay)].join("\n")
      : `확인 불가${u.claudeError ? ` (${u.claudeError})` : ""}`,
    `_확인: ${kst(u.claudeCheckedAt)}_`,
    "",
    "### Codex",
    u.codex.quota ? ["| 구간 | 사용률 | 리셋 (한국시간) |", "| --- | --- | --- |", row("5시간", u.codex.quota.fiveHour), row("주간", u.codex.quota.weekly)].join("\n")
      : "사용률 확인 불가",
    `_확인: ${kst(u.codex.quotaCheckedAt)}${u.codex.quotaError ? ` · 이번 조회: ${u.codex.quotaError}` : ""}_`,
    u.codex.needsLogin ? "- 🔑 **폰 로그인 필요** — Actions → `orch` → Run workflow에서 phase에 `login`을 적어 돌리고, 실행 화면에 나오는 주소와 코드로 승인" : "",
    `- 상태: ${u.codex.limited ? `⚠️ 한도 소진${u.codex.limitedUntil ? ` (${kst(u.codex.limitedUntil)}에 풀림)` : ""}` : "정상"}`,
    "",
    writeMarker("usage", u),
  ].join("\n");
}

async function publish(file) {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY;
  const gh = client(env.GH_WRITE_TOKEN || env.READ_TOKEN, repo);
  const now = new Date();
  const text = file && file !== "-" && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const claude = claudeFromStream(text);

  const issues = await gh.get(`/issues?labels=${encodeURIComponent(USAGE_LABEL)}&state=open&per_page=5`);
  const existing = (issues ?? []).find((i) => !i.pull_request) ?? null;
  const prev = readUsage(existing?.body);

  let read = null;
  try { if (env.CODEX_LIMITS_FILE && fs.existsSync(env.CODEX_LIMITS_FILE)) read = JSON.parse(fs.readFileSync(env.CODEX_LIMITS_FILE, "utf8")); } catch { read = null; }
  const q = codexQuota(read, prev?.codex, now.toISOString(), env.CODEX_NOTE || null);
  const st = codexStatus(q.quota, now.getTime()), codex = { ...q, ...st, limitWhy: st.limited ? "limit" : null };

  // Keep the last good Claude value when this probe could not read one (skipped or failed).
  const u = {
    v: 1,
    updatedAt: now.toISOString(),
    claude: claude ?? prev?.claude ?? null,
    claudeCheckedAt: claude ? now.toISOString() : prev?.claudeCheckedAt ?? null,
    claudeError: claude ? null : env.PROBE_NOTE || "이번 확인에서 한도 정보를 받지 못함",
    codex: { ...codex, checkedAt: now.toISOString() },
  };
  const body = usageBody(u);
  if (existing) await gh.patch(`/issues/${existing.number}`, { body });
  else {
    try { await gh.post("/labels", { name: USAGE_LABEL, color: "c2e0c6", description: "AI 사용량 스냅샷 (자동)" }); } catch (e) { if (e.status !== 422) throw e; }
    await gh.post("/issues", { title: "[orch] AI 사용량 (자동 갱신)", body, labels: [USAGE_LABEL] });
  }
  console.log(`[usage] claude=${claude ? `${claude.fiveHour?.pct}%/5h ${claude.sevenDay?.pct}%/7d` : "none"} codex.limited=${codex.limited}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "publish") { console.error("usage: usage.mjs publish <stream-json file|->"); process.exit(2); }
  publish(process.argv[3]).catch((e) => { console.error(e); process.exit(1); });
}
