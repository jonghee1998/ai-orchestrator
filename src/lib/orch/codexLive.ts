// Codex (ChatGPT plan) usage read live from the dashboard server, with its OWN Codex login.
//   Login : device code, the same flow as `codex login --device-auth` (auth.openai.com, Codex CLI client id).
//           A separate session from the engine's Actions-cache login, so refresh-token rotation never collides.
//   Store : repository variable CODEX_LIVE_AUTH on the dashboard repo, AES-256-GCM encrypted with a key
//           derived (HKDF) from the server secret CONTROL_ADMIN_TOKEN. Rotating that secret = log in again.
//   Read  : GET chatgpt.com/backend-api/wham/usage (what Codex CLI polls), primary = 5h, secondary = weekly.
// None of these are documented public APIs: every failure returns a short Korean note and the panel keeps
// the hourly orch:usage snapshot. Tokens never leave this module (not logged, not returned to the browser).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { UsageWindow } from "./model";
import { SELF_REPO } from "./model";
import { readVariable, writeVariable } from "./github";

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = typeof fetch;

export const CODEX_VAR = "CODEX_LIVE_AUTH";
export const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const ISSUER = "https://auth.openai.com";
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
export const CODEX_DEVICE_URL = `${ISSUER}/codex/device`;
const TIMEOUT_MS = 8_000;
/** Codex CLI refreshes after 8 days; refresh earlier if the access token expires within 5 minutes. */
const REFRESH_AFTER_MS = 8 * 24 * 3600_000;
const EXPIRY_SLACK_MS = 5 * 60_000;
export const CODEX_CACHE_MS = 60_000;

export interface CodexAuth { v: 1; idToken: string; accessToken: string; refreshToken: string; accountId: string | null; lastRefresh: string }

export type CodexLiveResult =
  | { ok: true; fiveHour: UsageWindow | null; weekly: UsageWindow | null; allowed: boolean | null; checkedAt: string }
  | { ok: false; error: string; needsLogin: boolean };

const selfRepo = (env: Env) => env.ORCH_SELF_REPO?.trim() || SELF_REPO;
const timed = (f: Fetch, url: string, init: RequestInit) => f(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });

// ------------------------------------------------------------------ encryption

function key(env: Env): Buffer | null {
  const secret = env.CONTROL_ADMIN_TOKEN?.trim();
  if (!secret) return null;
  return Buffer.from(hkdfSync("sha256", secret, "orch-codex-live", "CODEX_LIVE_AUTH v1", 32));
}

export function seal(auth: CodexAuth, env: Env): string {
  const k = key(env);
  if (!k) throw new Error("no key");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k, iv);
  const body = Buffer.concat([c.update(JSON.stringify(auth), "utf8"), c.final()]);
  return `v1.${Buffer.concat([iv, body, c.getAuthTag()]).toString("base64url")}`;
}

export function unseal(value: string | null, env: Env): CodexAuth | null {
  const k = key(env);
  if (!k || !value?.startsWith("v1.")) return null;
  try {
    const raw = Buffer.from(value.slice(3), "base64url");
    if (raw.length < 12 + 16 + 2) return null;
    const d = createDecipheriv("aes-256-gcm", k, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(raw.length - 16));
    const j = JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8")) as Partial<CodexAuth>;
    if (j.v !== 1 || typeof j.accessToken !== "string" || typeof j.refreshToken !== "string" || typeof j.idToken !== "string") return null;
    return { v: 1, idToken: j.idToken, accessToken: j.accessToken, refreshToken: j.refreshToken, accountId: typeof j.accountId === "string" ? j.accountId : null, lastRefresh: typeof j.lastRefresh === "string" ? j.lastRefresh : new Date(0).toISOString() };
  } catch { return null; }
}

// ------------------------------------------------------------------ tokens

function jwtPayload(t: string): Record<string, unknown> | null {
  const part = t.split(".")[1];
  if (!part) return null;
  try { const j = JSON.parse(Buffer.from(part, "base64url").toString("utf8")); return j && typeof j === "object" ? j : null; } catch { return null; }
}

export function accountIdFrom(...tokens: (string | undefined)[]): string | null {
  for (const t of tokens) {
    const a = t ? (jwtPayload(t)?.["https://api.openai.com/auth"] as Record<string, unknown> | undefined) : undefined;
    if (a && typeof a.chatgpt_account_id === "string" && a.chatgpt_account_id) return a.chatgpt_account_id;
  }
  return null;
}

export function needsRefresh(a: CodexAuth, nowMs: number): boolean {
  const exp = jwtPayload(a.accessToken)?.exp;
  if (typeof exp === "number" && exp * 1000 - nowMs < EXPIRY_SLACK_MS) return true;
  const last = Date.parse(a.lastRefresh);
  return !Number.isFinite(last) || nowMs - last > REFRESH_AFTER_MS;
}

type TokenResp = { id_token?: unknown; access_token?: unknown; refresh_token?: unknown };

/** Refresh (refresh tokens rotate: the stored copy must be replaced right away). null = login needed. */
async function refresh(a: CodexAuth, nowMs: number, f: Fetch): Promise<CodexAuth | "login" | "error"> {
  let r: Response;
  try {
    r = await timed(f, `${ISSUER}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: CODEX_CLIENT_ID, grant_type: "refresh_token", refresh_token: a.refreshToken }),
    });
  } catch { return "error"; }
  if (r.status === 400 || r.status === 401) return "login";
  if (!r.ok) return "error";
  const j = (await r.json().catch(() => null)) as TokenResp | null;
  if (typeof j?.access_token !== "string") return "error";
  const idToken = typeof j.id_token === "string" ? j.id_token : a.idToken;
  return {
    v: 1, idToken, accessToken: j.access_token,
    refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : a.refreshToken,
    accountId: accountIdFrom(idToken, j.access_token) ?? a.accountId,
    lastRefresh: new Date(nowMs).toISOString(),
  };
}

// ------------------------------------------------------------------ usage

const round1 = (n: number) => Math.round(n * 10) / 10;
function usageWindow(v: unknown): UsageWindow | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const p = typeof o.used_percent === "number" && Number.isFinite(o.used_percent) && o.used_percent >= 0 && o.used_percent <= 1000 ? round1(o.used_percent) : null;
  const s = typeof o.reset_at === "number" && o.reset_at > 0 ? new Date(o.reset_at * 1000).toISOString() : null;
  return p === null ? null : { pct: p, resetsAt: s };
}

/** wham/usage body → numbers only (no email, plan or account fields). */
export function parseWham(j: unknown): { fiveHour: UsageWindow | null; weekly: UsageWindow | null; allowed: boolean | null } | null {
  const rl = j && typeof j === "object" ? (j as Record<string, unknown>).rate_limit : null;
  if (!rl || typeof rl !== "object") return null;
  const o = rl as Record<string, unknown>;
  const fiveHour = usageWindow(o.primary_window);
  const weekly = usageWindow(o.secondary_window);
  if (!fiveHour && !weekly) return null;
  return { fiveHour, weekly, allowed: typeof o.allowed === "boolean" ? o.allowed : null };
}

async function wham(a: CodexAuth, f: Fetch): Promise<Response> {
  const headers: Record<string, string> = { authorization: `Bearer ${a.accessToken}`, "user-agent": "codex-cli", accept: "application/json" };
  if (a.accountId) headers["chatgpt-account-id"] = a.accountId;
  return timed(f, USAGE_URL, { method: "GET", headers });
}

/** Rotated login that could not be saved yet (GitHub write failed): used and re-saved before the stale copy. */
let unsaved: CodexAuth | null = null;

/** One live read. Never throws. */
export async function readCodexLive(env: Env, nowMs = Date.now(), f: Fetch = fetch): Promise<CodexLiveResult> {
  if (!key(env)) return { ok: false, error: "암호화 키 없음(CONTROL_ADMIN_TOKEN)", needsLogin: false };
  const repo = selfRepo(env);
  let stored: string | null;
  try { stored = await readVariable(repo, CODEX_VAR, env, f); } catch { return { ok: false, error: "로그인 정보 읽기 실패", needsLogin: false }; }
  let a = unseal(stored, env);
  const save = async (x: CodexAuth): Promise<void> => {
    try { await writeVariable(repo, CODEX_VAR, seal(x, env), env, f); unsaved = null; } catch { unsaved = x; }
  };
  if (unsaved) {
    if (a && a.refreshToken === unsaved.refreshToken) unsaved = null;          // saved meanwhile
    else if (!a || unsaved.lastRefresh > a.lastRefresh) { a = unsaved; await save(a); }
  }
  if (!a) return { ok: false, error: stored ? "로그인 정보 해독 실패" : "실시간 로그인 전", needsLogin: true };

  const doRefresh = async (): Promise<CodexLiveResult | null> => {
    const n = await refresh(a!, nowMs, f);
    if (n === "login") {
      // Another server instance may have rotated it just now: use the newer stored copy instead of giving up.
      const again = await readVariable(repo, CODEX_VAR, env, f).catch(() => null);
      const b = unseal(again, env);
      if (b && b.refreshToken !== a!.refreshToken) { a = b; return null; }
      return { ok: false, error: "로그인 만료", needsLogin: true };
    }
    if (n === "error") return { ok: false, error: "토큰 갱신 실패", needsLogin: false };
    a = n;
    await save(n);
    return null;
  };
  if (needsRefresh(a, nowMs)) { const stop = await doRefresh(); if (stop) return stop; }

  try {
    let r = await wham(a, f);
    if (r.status === 401) {
      await r.body?.cancel().catch(() => undefined);
      const stop = await doRefresh();
      if (stop) return stop;
      r = await wham(a, f);
    }
    if (!r.ok) {
      await r.body?.cancel().catch(() => undefined);
      return { ok: false, error: r.status === 401 ? "로그인 만료" : `조회 실패(${r.status})`, needsLogin: r.status === 401 };
    }
    const w = parseWham(await r.json().catch(() => null));
    if (!w) return { ok: false, error: "조회 형식 바뀜", needsLogin: false };
    return { ok: true, ...w, checkedAt: new Date(nowMs).toISOString() };
  } catch {
    return { ok: false, error: "조회 실패(연결)", needsLogin: false };
  }
}

let cache: { at: number; no: number; value: CodexLiveResult } | null = null;
/** One read at a time per server instance, so overlapping requests never refresh the same token twice. */
let inflight: { no: number; promise: Promise<CodexLiveResult> } | null = null;
/** Read start number (each new read gets ++started). */
let started = 0;
/** started at the last login completed on this instance: reads numbered <= loginNo began before that login. */
let loginNo = 0;

/**
 * Cached for GET polling (60 s, failures too); force for 지금 확인 and ?fresh=1. null = cannot store a login here.
 * Normal calls reuse the cache or join a running read only when it started after the last login on this instance.
 * force never reuses the cache or a read started before the call; it waits for such a read and then starts (or joins)
 * a newer one, so two reads never run at once on one instance and a token refresh never overlaps.
 */
export async function codexLive(env: Env, force = false, nowMs = Date.now(), f: Fetch = fetch): Promise<CodexLiveResult | null> {
  if (!env.ORCH_GITHUB_TOKEN?.trim() || !key(env)) return null;
  const need = started;
  for (;;) {
    const running = inflight;
    if (force) {
      if (running && running.no > need) return running.promise;
    } else {
      if (cache && cache.no > loginNo && nowMs - cache.at >= 0 && nowMs - cache.at < CODEX_CACHE_MS) return cache.value;
      if (running && running.no > loginNo) return running.promise;
    }
    if (!running) break;
    await running.promise.catch(() => undefined);
    // An awaiting caller resumes only after the finally below cleared inflight, so the loop sees the next state.
  }
  const no = ++started;
  const promise = readCodexLive(env, nowMs, f);
  const mine = { no, promise };
  inflight = mine;
  try {
    const r = await promise;
    if (no > loginNo && (!cache || no > cache.no)) cache = { at: nowMs, no, value: r };
    return r;
  } finally {
    if (inflight === mine) inflight = null;
  }
}

export function resetCodexCacheForTest(): void { cache = null; inflight = null; unsaved = null; started = 0; loginNo = 0; }

// ------------------------------------------------------------------ device login (admin only)

export type DeviceStart = { ok: true; deviceAuthId: string; userCode: string; url: string; interval: number } | { ok: false; error: string };
export type DevicePoll = { ok: true; status: "pending" } | { ok: true; status: "done" } | { ok: false; error: string };

export async function startDeviceLogin(f: Fetch = fetch): Promise<DeviceStart> {
  try {
    const r = await timed(f, `${ISSUER}/api/accounts/deviceauth/usercode`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: CODEX_CLIENT_ID }) });
    if (!r.ok) return { ok: false, error: `코드 요청 실패(${r.status})` };
    const j = (await r.json().catch(() => null)) as { device_auth_id?: unknown; user_code?: unknown; usercode?: unknown; interval?: unknown } | null;
    const code = typeof j?.user_code === "string" ? j.user_code : typeof j?.usercode === "string" ? j.usercode : null;
    if (typeof j?.device_auth_id !== "string" || !code) return { ok: false, error: "코드 응답 형식 바뀜" };
    const iv = Number(j.interval);
    return { ok: true, deviceAuthId: j.device_auth_id, userCode: code, url: CODEX_DEVICE_URL, interval: Number.isFinite(iv) && iv >= 1 && iv <= 60 ? iv : 5 };
  } catch { return { ok: false, error: "코드 요청 실패(연결)" }; }
}

/** One poll. On approval: exchange the code, encrypt and store the login, drop the GET cache. */
export async function pollDeviceLogin(deviceAuthId: string, userCode: string, env: Env, nowMs = Date.now(), f: Fetch = fetch): Promise<DevicePoll> {
  if (!key(env)) return { ok: false, error: "암호화 키 없음(CONTROL_ADMIN_TOKEN)" };
  let r: Response;
  try {
    r = await timed(f, `${ISSUER}/api/accounts/deviceauth/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device_auth_id: deviceAuthId, user_code: userCode }) });
  } catch { return { ok: false, error: "확인 실패(연결)" }; }
  if (r.status === 403 || r.status === 404) { await r.body?.cancel().catch(() => undefined); return { ok: true, status: "pending" }; }
  if (!r.ok) return { ok: false, error: `확인 실패(${r.status})` };
  const c = (await r.json().catch(() => null)) as { authorization_code?: unknown; code_verifier?: unknown } | null;
  if (typeof c?.authorization_code !== "string" || typeof c.code_verifier !== "string") return { ok: false, error: "확인 응답 형식 바뀜" };
  let t: TokenResp | null;
  try {
    const form = new URLSearchParams({ grant_type: "authorization_code", client_id: CODEX_CLIENT_ID, code: c.authorization_code, redirect_uri: `${ISSUER}/deviceauth/callback`, code_verifier: c.code_verifier });
    const x = await timed(f, `${ISSUER}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    if (!x.ok) return { ok: false, error: `토큰 교환 실패(${x.status})` };
    t = (await x.json().catch(() => null)) as TokenResp | null;
  } catch { return { ok: false, error: "토큰 교환 실패(연결)" }; }
  if (typeof t?.id_token !== "string" || typeof t.access_token !== "string" || typeof t.refresh_token !== "string") return { ok: false, error: "토큰 응답 형식 바뀜" };
  const auth: CodexAuth = { v: 1, idToken: t.id_token, accessToken: t.access_token, refreshToken: t.refresh_token, accountId: accountIdFrom(t.id_token, t.access_token), lastRefresh: new Date(nowMs).toISOString() };
  try { await writeVariable(selfRepo(env), CODEX_VAR, seal(auth, env), env, f); } catch { return { ok: false, error: "로그인 정보 저장 실패" }; }
  cache = null;
  loginNo = started;
  return { ok: true, status: "done" };
}
