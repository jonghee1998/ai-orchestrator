// Minimal GitHub REST/GraphQL client on Node's built-in fetch (no dependencies).

export const API = "https://api.github.com";
/** 저장소 이름(owner/repo) 모양 · 아직 안 끝난 Actions 실행의 상태. */
export const REPO_RE = /^[\w.-]+\/[\w.-]+$/, RUN_ACTIVE = ["in_progress", "queued"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Methods that are safe to repeat (same result if the first call actually landed). */
export const RETRYABLE = new Set(["GET", "PATCH", "PUT", "DELETE"]);
/**
 * Waits before each retry on 5xx·429·network errors (env ORCH_RETRY_WAITS_MS="0,0,0" in tests).
 * 2.90.1: read at call time, not at import. A test file that imported this module (through core·plan-next) before
 * setting the env kept the real 2+5+10 s waits — the hub's own `npm test` spent ~170 s of its ~190 s sleeping there.
 */
// 2.198.0 [시간]: 2·5·10초(17초)에 30초를 더해 47초까지(잠금 안에서 세 번 실패해도 잠금 만료 5분 안 — 검수) — 12-22 15:17 GitHub 503 한 번에 퀀트·ai-teaching·대시보드 순찰이
// 17초 만에 모두 실패해 다음 순찰(20분)까지 일이 밀렸다(퀀트 51093420780: GET /issues 503). 쓰기는 지금처럼 같은 메서드만(POST는 다시 안 함).
export const retryWaits = () => (process.env.ORCH_RETRY_WAITS_MS ?? "2000,5000,10000,30000").split(",").map(Number);

/**
 * 2.100.7: GitHub 사용량 제한 응답이면 기다릴 시간(ms), 아니면 null. 2차 제한(짧은 시간 많은 요청·댓글)과 1차 제한(시간당 5000)은
 * 429뿐 아니라 403으로도 오고, GitHub은 retry-after(초)만큼 — 없으면 최소 1분 — 기다린 뒤 다시 하라고 한다.
 * 전에는 403을 바로 실패로, 429는 2·5·10초만 기다려 다시 해 같은 제한에 또 걸렸다. 제한으로 거절된 요청은
 * 실행되지 않았으므로 POST(댓글·디스패치)도 다시 해도 중복이 생기지 않는다.
 */
export function rateLimitWaitMs(status, headers, text = "", nowMs = Date.now()) {
  if (status !== 403 && status !== 429) return null;
  const h = (k) => headers?.get?.(k) ?? null;
  const secondary = /secondary rate limit|abuse detection/i.test(text);
  const primary = h("x-ratelimit-remaining") === "0" || /API rate limit exceeded/i.test(text);
  if (status === 403 && !secondary && !primary) return null;   // 권한 없음 같은 진짜 403은 그대로 실패
  const ra = Number(h("retry-after"));
  if (Number.isFinite(ra) && ra > 0) return ra * 1000;
  const reset = Number(h("x-ratelimit-reset"));
  if (primary && Number.isFinite(reset) && reset > 0) return Math.max(1000, reset * 1000 - nowMs + 1000);
  return 60_000;
}
/** 2.100.7: 사용량 제한 한 번에 이보다 오래 기다려야 하면 기다리지 않고 실패(작업 시간 낭비 대신 순찰이 나중에 다시). */
export const rateLimitMaxWaitMs = () => Number(process.env.ORCH_RATE_WAIT_MAX_MS ?? 120_000);
export const RATE_LIMIT_RETRIES = 2;

/**
 * 2.218.0: 이 실행이 GitHub API를 몇 번 불렀고 몫이 얼마나 남았는지 끝날 때 한 줄로 남긴다. 12-23 21:12 BOT_PAT의 시간당 5000번이 차
 * 카나리가 403으로 멈췄는데, 어느 작업이 많이 부르는지 기록이 없어 찾을 수 없었다. 값은 응답 머리글의 숫자만 — 토큰·주소는 남기지 않는다.
 * 몫은 토큰 종류마다 따로라 한도 크기와 종류(core·graphql)로 나누고, 저장소 GITHUB_TOKEN으로 부른 것은 (저장소)를 붙인다
 * (2.240.0 — 둘 다 한도가 5000이라 한 줄에 섞여 어느 몫이 줄었는지 알 수 없었다). 어느 토큰인지는 tokenWho 한 곳이 토큰 앞 글자로 정한다.
 */
export const tokenWho = (token) => (!token ? "토큰 없음" : /^ghs_/.test(String(token)) ? "저장소" : null);   // ghs_ = 앱 설치 토큰(워크플로의 GITHUB_TOKEN)
export function apiCounter() {
  const rows = new Map(), kinds = new Map();
  let same = 0;   // 2.224.0: 304(바뀐 것 없음) — 부른 횟수에는 세지만 몫은 쓰지 않음
  return {
    add(headers, status, what = null, who = null) {
      if (what && status !== 304) kinds.set(what, (kinds.get(what) ?? 0) + 1);
      if (status === 304) same++;
      const num = (k) => { const v = headers?.get?.(k); return v != null && /^\d+$/.test(v) ? Number(v) : null; };
      const limit = num("x-ratelimit-limit"), kind = /^[a-z_]{1,30}$/.test(headers?.get?.("x-ratelimit-resource") ?? "") ? headers.get("x-ratelimit-resource") : "core";
      const key = `${kind}/${limit ?? "?"}${who ? `(${who})` : ""}`;
      const r = rows.get(key) ?? { calls: 0, remaining: null };
      r.calls++;
      r.remaining = num("x-ratelimit-remaining") ?? r.remaining;
      rows.set(key, r);
    },
    line() {
      if (!rows.size) return null;
      return `[github] API 호출 ${[...rows.values()].reduce((n, r) => n + r.calls, 0)}번${same ? `(${same}번은 그대로라 몫을 안 씀)` : ""} — ${[...rows].map(([k, r]) => `${k}: ${r.calls}번, 남은 몫 ${r.remaining ?? "?"}`).join(" · ")}${topKinds(kinds)}`;
    },
  };
}
/** 2.233.0: 많이 부른 주소 모양 네 가지(몫을 쓴 것만, 다섯 번 넘게 부른 것). 어디를 줄일지 고를 때 본다. */
function topKinds(kinds) {
  const top = [...kinds].filter(([, n]) => n > 5).sort((a, b) => b[1] - a[1]).slice(0, 4);
  return top.length ? ` — 많이 부른 것: ${top.map(([k, n]) => `${k} ${n}번`).join(", ")}` : "";
}
const PATH_WORDS = new Set("issues pulls commits comments labels git ref refs heads trees blobs actions workflows runs jobs logs dispatches artifacts caches contents compare check-runs annotations reviews files merge events reactions branches search code user graphql orch-lock".split(" "));
/** 주소 → 모양("GET /issues/N/comments"). 아는 낱말만 남기고 번호는 N, 나머지(이름·커밋·갈래·파일)는 *로 — 주소를 기록에 남기지 않는다. */
export function apiKind(method, url) {
  const path = String(url).replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, "").replace(/^\/repos\/[^/]+\/[^/]+/, "");
  const segs = path.split("/").filter(Boolean).map((s) => (PATH_WORDS.has(s) ? s : /^\d+$/.test(s) ? "N" : "*")).slice(0, 5);
  return `${/^[A-Z]{3,7}$/.test(method) ? method : "?"} /${segs.join("/")}`;
}
const COUNTER = apiCounter();
/** client를 거치지 않고 GitHub API를 직접 부르는 곳도 쓴 토큰과 받은 응답을 여기 넘겨 같이 센다. 응답을 그대로 돌려준다. */
export const countApi = (token, res, counter = COUNTER) => { counter.add(res?.headers, undefined, null, tokenWho(token)); return res; };
// 시험 실행에서는 조용히(가짜 응답이라 뜻이 없음)
if (!process.env.NODE_TEST_CONTEXT) process.once("exit", () => { const l = COUNTER.line(); if (l) console.error(l); });   // stderr: 출력을 $(node …)로 받아 쓰는 단계에 섞이지 않게

/**
 * 2.224.0: 같은 실행이 같은 주소를 다시 읽을 때 "지난번 뒤로 바뀌었나"(If-None-Match)만 묻는다. 그대로면 GitHub이 304를 주고 시간당 몫을 쓰지 않는다.
 * 매번 GitHub에 물으므로 값은 전과 똑같이 최신이다(저장한 것을 안 묻고 쓰는 일은 없음). 새 엔진 시험은 15초마다 같은 것을 읽어 15분에 319번을 썼다(12-24 02시).
 * 토큰마다 따로 두고, 글로 저장했다가 매번 새로 풀어 부른 쪽이 고쳐도 다음 읽기에 섞이지 않게 한다. 이 프로세스 안에서만 산다.
 */
export const ETAG_MAX = 300, ETAG_MAX_CHARS = 1_000_000;
export function etagStore(max = ETAG_MAX) {
  const m = new Map();
  return {
    get: (key) => m.get(key) ?? null,
    put(key, hit) { m.delete(key); m.set(key, hit); if (m.size > max) m.delete(m.keys().next().value); },
    drop: (key) => m.delete(key),
    get size() { return m.size; },
  };
}
const ETAGS = etagStore();
const parsed = ({ text, json }) => (json ? JSON.parse(text) : text);

/**
 * 2.240.0: 읽기는 저장소 GITHUB_TOKEN(readToken)으로 — 저장소마다 따로 있는 몫이라, 사용자 토큰(BOT_PAT)의 한 시간 5000번을 쓰지 않는다.
 * 그 5000번은 모든 저장소의 엔진과 상황판, PM 대화가 같이 써서 12-23~24에 세 번 다 찼고, 찰 때마다 계획이 19분 안팎 멈췄다.
 *  - 쓰기·graphql은 지금처럼 사용자 토큰(그래야 CI·Codex가 깬다). 잠금(orch-lock) 읽기도 — 겹쳐 잡지 않으려면 쓴 쪽과 같은 눈으로 봐야 한다.
 *  - Issue 본문·라벨(/issues, /issues/N)도 사용자 토큰: 계획의 상태가 여기 있고, 다른 실행이 방금 취소·멈춤·끝으로 바꿨는지 잠금 없이 보고 바로 쓰는 자리가 많다
 *    (main.mjs save·finishRun). 이 실행이 쓴 때만 아는 아래 10초 규칙으로는 못 지킨다. 저장소 토큰으로 옮기는 것은 나머지(PR·검사·댓글·파일·실행 목록)다.
 *  - 이 실행이 방금 쓴 것을 바로 다시 읽을 때(OWN_READ_MS) 옛 값을 볼 수 있어, 쓴 뒤 잠깐은 쓴 토큰으로 읽는다. 쓰기가 연결 오류로 끝나도 실제로는 됐을 수 있어 부르기 전에 적는다.
 *  - 잠금을 잡은 것도 쓰기로 센다. 앞서 잠금을 쥔 다른 실행이 방금 쓴 것을 이어받아 읽는 자리라, 잡은 뒤 잠깐은 쓴 토큰으로 읽어야 한다.
 *  - 권한이 없거나 저장소 몫이 찼거나(401·403·429) '없음'(404)이면 그 자리에서 사용자 토큰으로 다시 읽는다. 권한 때문에 안 보이는 것을 없는 것으로 치지 않는다.
 */
export const OWN_READ_MS = 10_000;
const OWN_PATH = /\/git\/(?:ref|refs|matching-refs)\/orch-lock|\/git\/commits(?:$|[/?])|\/issues(?:\/\d+)?(?:$|\?)/;
const WROTE = new Map();   // 저장소 → 이 프로세스가 마지막으로 쓴 때

export function client(token, repo, { sleepFn = sleep, counter = COUNTER, etags = ETAGS, readToken = null, wrote = WROTE, now = Date.now } = {}) {
  if (!token) throw new Error("GitHub token is missing");
  const splitReads = !!readToken && readToken !== token;

  // 2.23.2: GitHub이 PAT 응답마다 붙이는 만료 시각(github-authentication-token-expiration). 없으면(만료 없음·앱 토큰) null.
  let expiry = null;
  // 2.235.0: quota = 마지막 응답이 알려 준 이 토큰의 남은 시간당 몫(core, 모르면 null). quotaLow = 그동안 본 가장 작은 값(부른 쪽이 Infinity로 되돌림).
  // 아래 req는 몫이 다 차면 안에서 기다렸다 다시 부르므로, 밖에서는 마지막 값만으로 다 찼던 것을 알 수 없다.
  let quota = null, quotaLow = Infinity;
  async function req(method, path, body, { allow404 = false, retry = RETRYABLE.has(method), own = false } = {}) {
    const url = path.startsWith("http") ? path : path.startsWith("/repos/") || path === "/graphql" ? `${API}${path}` : `${API}/repos/${repo}${path}`;
    const RETRY_WAITS = retryWaits();
    let rateWaits = 0;
    let viaRead = splitReads && method === "GET" && !own && url.startsWith(`${API}/repos/${repo}/`) && !OWN_PATH.test(url) && now() - (wrote.get(repo) ?? -Infinity) >= OWN_READ_MS;
    for (let attempt = 0; ; attempt++) {
      const tok = viaRead ? readToken : token;
      const key = method === "GET" ? `${tok}\n${url}` : null, seen = key ? etags.get(key) : null;
      const mark = () => { if (splitReads && method !== "GET") wrote.set(repo, now()); };
      let res;
      mark();
      try {
        res = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${tok}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(seen ? { "If-None-Match": seen.etag } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        mark();
        // Network error (reset, DNS, timeout): same retry rule as a 5xx.
        if (retry && attempt < RETRY_WAITS.length) { await sleepFn(RETRY_WAITS[attempt]); continue; }
        throw e;
      }
      mark();
      counter.add(res.headers, res.status, apiKind(method, url), viaRead ? "저장소" : tokenWho(tok));
      const exp = res.headers?.get?.("github-authentication-token-expiration");
      if (exp) expiry = exp;
      const left = res.headers?.get?.("x-ratelimit-remaining");
      if (/^\d+$/.test(left ?? "") && (res.headers.get("x-ratelimit-resource") ?? "core") === "core" && !viaRead) quotaLow = Math.min(quotaLow, quota = Number(left));
      if (viaRead && [401, 403, 404, 429].includes(res.status)) { viaRead = false; attempt--; continue; }   // 저장소 토큰으로 못 읽음 → 사용자 토큰으로 처음부터
      if (res.status === 304 && seen) return parsed(seen);
      if (res.status === 404 && allow404) return null;
      if (res.ok) {
        if (res.status === 204) return null;
        const ct = res.headers.get("content-type") ?? "";
        const etag = key && !res.redirected ? res.headers.get("etag") : null;
        if (!etag) return ct.includes("json") ? res.json() : res.text();
        const hit = { etag, text: await res.text(), json: ct.includes("json") };
        if (hit.text.length <= ETAG_MAX_CHARS) etags.put(key, hit); else etags.drop(key);
        return parsed(hit);
      }
      if (res.status === 403 || res.status === 429) {
        const text = await res.text();
        const wait = rateLimitWaitMs(res.status, res.headers, text);
        if (wait != null) {
          if (rateWaits < RATE_LIMIT_RETRIES && wait <= rateLimitMaxWaitMs()) {
            rateWaits++;
            attempt--;   // 제한 대기는 일반 재시도 횟수와 따로 센다
            console.log(`[github] ${method} ${path}: 사용량 제한(${res.status}) — ${Math.ceil(wait / 1000)}초 뒤 다시 (${rateWaits}/${RATE_LIMIT_RETRIES})`);
            await sleepFn(wait);
            continue;
          }
          const err = new Error(`${method} ${path} -> ${res.status} (GitHub 사용량 제한, ${Math.ceil(wait / 1000)}초 뒤 풀림): ${text.slice(0, 200)}`);
          err.status = res.status;
          err.rateLimited = true;
          err.retryAfterMs = wait;
          throw err;
        }
        const err = new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
        err.status = res.status;
        throw err;
      }
      // Retry idempotent calls (GET·PATCH·PUT·DELETE) on transient errors. POST (comments, dispatches) is not
      // retried blindly — a duplicate comment or run is worse than a stop. A one-off 500 on PATCH /issues once left
      // a run stuck for days with its step PR merged (Quant-Auto-Trade #213), hence writes are retried too (2.14.0).
      // 2.212.0: a POST whose second call changes nothing (adding a label, creating a branch) opts in with { retry: true }.
      if (retry && attempt < RETRY_WAITS.length && res.status >= 500) {
        await sleepFn(RETRY_WAITS[attempt]);
        continue;
      }
      const text = await res.text();
      const err = new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
  }

  /** Paginated GET of an array endpoint (or {check_runs}/{workflow_runs} wrappers). Bounded at 10 pages. */
  async function all(path) {
    const out = [];
    for (let page = 1; page <= 10; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const data = await req("GET", `${path}${sep}per_page=100&page=${page}`);
      const items = Array.isArray(data) ? data : data.check_runs ?? data.workflow_runs ?? [];
      out.push(...items);
      if (items.length < 100) break;
    }
    return out;
  }

  async function graphql(query, variables) {
    const res = await req("POST", "/graphql", { query, variables });
    if (res.errors?.length) throw new Error(`GraphQL: ${res.errors.map((e) => e.message).join("; ")}`);
    return res.data;
  }

  return {
    req,
    all,
    graphql,
    get: (p, o) => req("GET", p, undefined, o),
    post: (p, b, o) => req("POST", p, b, o),
    patch: (p, b) => req("PATCH", p, b),
    put: (p, b) => req("PUT", p, b),
    del: (p) => req("DELETE", p),
    get expiry() { return expiry; },
    get quota() { return quota; },
    get quotaLow() { return quotaLow; },
    set quotaLow(v) { quotaLow = v; },
  };
}
