// Codex를 쓰는 곳은 허브의 셋뿐이다: 사용량 읽기(usage.yml), 아이디어 의견(idea-review.yml), 주간 회고(retro.yml).
// 지금 써도 되는지는 3시간마다 읽어 orch:usage Issue에 적어 두는 사용량 하나로 정한다. 로그인을 차례로 쓰는 잠금은 codex-lock.mjs.
//   node scripts/lib/codex.mjs <out.json>   codex app-server에 남은 양을 물어 숫자만 적는다(로그인된 ~/.codex/auth.json이 있어야 함)
import fs from "node:fs";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const DAY = 864e5, FAR = 8 * DAY;   // 가장 긴 한도 창은 7일: 더 먼 시각은 잘못 읽은 값
const iso = (sec) => (typeof sec === "number" && sec > 0 ? new Date(sec * 1000).toISOString() : null);
const win = (x) =>
  x && typeof x === "object"
    ? { pct: typeof (x.usedPercent ?? x.used_percent) === "number" ? (x.usedPercent ?? x.used_percent) : null,
        windowMins: x.windowDurationMins ?? x.window_minutes ?? null,
        resetsAt: iso(x.resetsAt ?? x.resets_at) }
    : null;

/** app-server result → dashboard shape. Never includes account ids or tokens. */
export function normalizeLimits(result) {
  const r = result?.rateLimits ?? result ?? {};
  const byId = result?.rateLimitsByLimitId && typeof result.rateLimitsByLimitId === "object" ? result.rateLimitsByLimitId : {};
  const extra = Object.entries(byId).slice(0, 6).map(([id, v]) => ({
    id: String(id).slice(0, 40),
    name: typeof v?.limitName === "string" ? v.limitName.slice(0, 60) : null,
    primary: win(v?.primary),
    secondary: win(v?.secondary),
  }));
  return {
    allowed: typeof result?.ordinaryUsageAllowed === "boolean" ? result.ordinaryUsageAllowed : null,
    fiveHour: win(r.primary),
    weekly: win(r.secondary),
    byLimit: extra,
  };
}

export function readLimits({ bin = "codex", timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ["app-server"], { stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    const timer = setTimeout(() => { p.kill(); reject(new Error("app-server timeout")); }, timeoutMs);
    const finish = (fn, v) => { clearTimeout(timer); p.kill(); fn(v); };
    const send = (m) => p.stdin.write(JSON.stringify(m) + "\n");
    p.on("error", (e) => finish(reject, e));
    p.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 0) {
          send({ method: "initialized" });
          setTimeout(() => send({ id: 1, method: "account/rateLimits/read", params: {} }), 500);
        } else if (m.id === 1) {
          if (m.error) finish(reject, Object.assign(new Error(String(m.error.message ?? "rpc error").slice(0, 200)), { rpc: true }));
          else finish(resolve, normalizeLimits(m.result));
        }
      }
    });
    send({ id: 0, method: "initialize", params: { clientInfo: { name: "orch-usage", title: "orch usage", version: "1.0" } } });
  });
}

/** 검수와 의견에 쓰는 창만(5시간·주간, id가 codex인 묶음). 다른 모델만의 한도가 차도 Codex는 돈다. */
const windows = (q) => [q.fiveHour, q.weekly, ...(Array.isArray(q.byLimit) ? q.byLimit : []).filter((b) => b?.id === "codex").flatMap((b) => [b.primary, b.secondary])].filter(Boolean);

/**
 * 남은 양 → { limited, limitedUntil }. 다 쓴 창이 여럿이면 모두 풀려야 하므로 가장 늦은 때, 어느 창인지 모르고 못 쓴다고만 하면 가장 이른 때.
 * 다 쓴 창 하나라도 풀리는 때를 모르면 limitedUntil은 null(언제인지 모름)이다. 풀리는 때가 지난 옛 값은 다 쓴 것으로 치지 않는다.
 */
export function codexStatus(quota, now = Date.now()) {
  if (!quota || typeof quota !== "object") return { limited: false, limitedUntil: null };
  const at = (w) => Date.parse(w.resetsAt ?? ""), soon = (l) => l.map(at).filter((t) => t > now), all = windows(quota);
  const full = all.filter((w) => typeof w.pct === "number" && w.pct >= 100 && !(at(w) <= now)), limited = quota.allowed === false || full.length > 0;
  if (!limited || full.some((w) => !Number.isFinite(at(w)))) return { limited, limitedUntil: null };
  const until = full.length ? Math.max(...full.map(at)) : Math.min(...soon(all));
  return { limited, limitedUntil: until - now <= FAR ? new Date(until).toISOString() : null };
}

/** 지금 Codex를 불러도 되나. usage = orch:usage Issue에 적힌 것(없으면 막지 않는다: 실패해도 Claude가 이어서 한다). */
export function codexOpen(usage, env = process.env, now = Date.now()) {
  if (/^(off|false|0|no|disabled?)$/i.test(String(env.ORCH_CODEX ?? "").trim()) || env.ORCH_HAS_CODEX_KEY !== "yes") return false;
  return !usage?.codex?.needsLogin && !codexStatus(usage?.codex?.quota, now).limited;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv[2];
  readLimits()
    .then((v) => { fs.writeFileSync(out, JSON.stringify({ ok: true, ...v })); console.log(`[codex] 5h=${v.fiveHour?.pct}% weekly=${v.weekly?.pct}%`); })
    .catch((e) => {
      const login = /auth|login|token|unauthor|401|403/i.test(e.message);
      fs.writeFileSync(out, JSON.stringify({ ok: false, needsLogin: login, error: login ? "로그인 필요" : "조회 실패" }));
      console.log(`[codex] failed: ${login ? "login required" : "error"}`);
    });
}
