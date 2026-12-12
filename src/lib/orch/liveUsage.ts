// Claude subscription usage read live from the dashboard server (no GitHub Actions round trip).
//   1) GET  /api/oauth/usage        — what Claude Code's /usage shows (utilization 0–100, resets_at ISO).
//   2) POST /v1/messages (1 token)  — fallback when the token lacks that scope: read the
//      anthropic-ratelimit-unified-5h/7d-* response headers (utilization 0–1, reset epoch seconds),
//      the same values usage.yml gets from Claude Code's rate_limit_event.
// Both paths are what Claude Code itself uses, not a documented public API, so any failure returns
// { ok: false } and the dashboard keeps showing the hourly orch:usage snapshot.
// The token (ORCH_CLAUDE_TOKEN, Vercel server env) is never logged or returned.
import type { UsageWindow } from "./model";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export interface ClaudeLive {
  ok: true;
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  checkedAt: string;
  source: "usage" | "headers";
}
export type ClaudeLiveResult = ClaudeLive | { ok: false; error: string };

const API = "https://api.anthropic.com";
const BETA = "oauth-2025-04-20";
export const LIVE_PROBE_MODEL = "claude-haiku-5-5";
export const LIVE_TIMEOUT_MS = 5_000;
/** Reuse a good read for this long (GET polls); the 지금 확인 button forces a new one. */
export const LIVE_CACHE_MS = 60_000;

export function claudeToken(env: Env): string | null {
  const t = env.ORCH_CLAUDE_TOKEN?.trim();
  return t ? t : null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const okPct = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1000;

/** /api/oauth/usage window: { utilization: 0–100, resets_at: ISO|null } */
function usageWindow(v: unknown): UsageWindow | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const u = typeof o.utilization === "number" ? o.utilization : NaN;
  const r = typeof o.resets_at === "string" && Number.isFinite(Date.parse(o.resets_at)) ? new Date(o.resets_at).toISOString() : null;
  return okPct(u) ? { pct: round1(u), resetsAt: r } : null;
}

export function parseUsageResponse(j: unknown): { fiveHour: UsageWindow | null; sevenDay: UsageWindow | null } | null {
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  const fiveHour = usageWindow(o.five_hour);
  const sevenDay = usageWindow(o.seven_day);
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

/** anthropic-ratelimit-unified-{5h,7d}-utilization (0–1) and -reset (epoch seconds). */
export function parseRateLimitHeaders(h: Headers): { fiveHour: UsageWindow | null; sevenDay: UsageWindow | null } | null {
  const win = (k: "5h" | "7d"): UsageWindow | null => {
    const raw = h.get(`anthropic-ratelimit-unified-${k}-utilization`);
    if (raw === null || raw.trim() === "") return null;
    const u = Number(raw) * 100;
    if (!okPct(u)) return null;
    const s = Number(h.get(`anthropic-ratelimit-unified-${k}-reset`));
    return { pct: round1(u), resetsAt: Number.isFinite(s) && s > 0 ? new Date(s * 1000).toISOString() : null };
  };
  const fiveHour = win("5h");
  const sevenDay = win("7d");
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

async function timed(f: Fetch, url: string, init: RequestInit): Promise<Response> {
  return f(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(LIVE_TIMEOUT_MS) });
}

/** One live read. Never throws; error strings are short Korean notes without URLs or token text. */
export async function readClaudeLive(env: Env, nowMs = Date.now(), f: Fetch = fetch): Promise<ClaudeLiveResult> {
  const token = claudeToken(env);
  if (!token) return { ok: false, error: "실시간 토큰 없음" };
  const auth = { authorization: `Bearer ${token}`, "anthropic-beta": BETA };
  const checkedAt = new Date(nowMs).toISOString();
  try {
    const r = await timed(f, `${API}/api/oauth/usage`, { method: "GET", headers: auth });
    if (r.ok) {
      const w = parseUsageResponse(await r.json().catch(() => null));
      if (w) return { ok: true, ...w, checkedAt, source: "usage" };
    }
  } catch { /* fall through to the header probe */ }
  try {
    const r = await timed(f, `${API}/v1/messages`, {
      method: "POST",
      headers: { ...auth, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: LIVE_PROBE_MODEL,
        max_tokens: 1,
        system: "You are Claude Code, Anthropic's official CLI for Claude.",
        messages: [{ role: "user", content: "OK" }],
      }),
    });
    // A 429 still carries the rate-limit headers, so read them whatever the status.
    const w = parseRateLimitHeaders(r.headers);
    await r.body?.cancel().catch(() => undefined);
    if (w) return { ok: true, ...w, checkedAt, source: "headers" };
    return { ok: false, error: r.status === 401 || r.status === 403 ? "실시간 토큰 거부" : `실시간 조회 실패(${r.status})` };
  } catch {
    return { ok: false, error: "실시간 조회 실패(연결)" };
  }
}

let cache: { at: number; value: ClaudeLiveResult } | null = null;

/**
 * Cached read for GET polling; force = true for the 지금 확인 button. Failures are cached too, so a
 * rejected token does not add two slow calls to every poll (per server instance, best effort).
 */
export async function claudeLive(env: Env, force = false, nowMs = Date.now(), f: Fetch = fetch): Promise<ClaudeLiveResult | null> {
  if (!claudeToken(env)) return null; // not configured → the panel shows the snapshot as before
  if (!force && cache && nowMs - cache.at >= 0 && nowMs - cache.at < LIVE_CACHE_MS) return cache.value;
  const r = await readClaudeLive(env, nowMs, f);
  // A slower read that started earlier must not replace a newer one (e.g. a poll racing 지금 확인).
  if (!cache || nowMs >= cache.at) cache = { at: nowMs, value: r };
  return r;
}

export function resetLiveCacheForTest(): void { cache = null; }
