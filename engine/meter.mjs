// 쓴 토큰과 비용을 세는 단 한 곳. AI가 답 하나를 마칠 때마다 파일에 적어 두니, 어디서 끊겨도(시간, 한도, 컴퓨터 꺼짐) 그때까지 쓴 것이 남는다.
import fs from "node:fs";
import path from "node:path";

export const OUT = path.join(process.env.RUNNER_TEMP ?? "/tmp", "out");
/** 100만 토큰의 값(달러): 새로 읽음, 저장하며 읽음(5분), 저장된 것 읽음, 씀. Claude Code가 주는 비용은 쓰지 않는다: 고정해 둔 판이 모르는 새 모델은 틀린 값으로 셈한다(Opus 5.6은 절반). */
export const PRICE = { opus: [4, 5, 0.2, 20], sonnet: [2, 2.5, 0.1, 10], fable: [8, 10, 0.2, 40], haiku: [0.1, 0.125, 0.01, 0.5] };
const KINDS = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"];
const size = (u) => KINDS.reduce((n, k) => n + (u[k] ?? 0), 0);
const family = (model) => Object.keys(PRICE).find((k) => model.includes(k)) ?? "opus";
const price = (model, u) => { const p = PRICE[family(model)]; return KINDS.reduce((n, k, i) => n + (u[k] ?? 0) * p[i], 0) / 1e6; };

/** Claude가 알려 주는 이번 주 사용량. → { pct, resetsAt } */
function weekOf(e) {
  const w = e?.type === "rate_limit_event" && e.rate_limit_info?.unifiedWindows?.seven_day;
  return w && w.utilization >= 0 && w.resetsAt > 0 ? { pct: Math.round(w.utilization * 1000) / 10, resetsAt: w.resetsAt * 1000 } : null;
}

/** 자리(seat)에서 돈 실행 하나를 센다. → total() = { cost, used: { 자리: 종류마다의 토큰(KINDS의 차례) }, week } */
export function meter(seat = "make") {
  const seen = new Map(), now = {}; let week = null;
  const put = (id, m) => seen.set(id, { model: m.model ?? seen.get(id)?.model ?? "", usage: { ...seen.get(id)?.usage, ...m.usage } });
  const sum = (f) => [...seen.values()].reduce((n, m) => n + f(m), 0);
  return {
    /** 답 하나가 끝났으면 true */
    add(e) {
      const who = e.parent_tool_use_id ?? "", x = e.event;
      if (weekOf(e)) { week = weekOf(e); return true; }
      if (e.type === "assistant" && e.message?.usage && !seen.has(e.message.id)) { put(e.message.id, e.message); return true; }
      if (x?.type === "message_start") { now[who] = x.message.id; put(x.message.id, x.message); }
      if (x?.type !== "message_delta" || !x.usage || !now[who]) return false;
      put(now[who], { usage: Object.fromEntries(Object.entries(x.usage).filter(([, v]) => v != null)) });   // 쓴 토큰은 답이 끝날 때 나온다
      return true;
    },
    total: () => ({ cost: sum((m) => price(m.model, m.usage)), used: { [seat]: KINDS.map((k) => sum((m) => m.usage[k] ?? 0)) }, week }),
  };
}

const plus = (l) => l.reduce((a, b) => {
  const used = { ...a.used };
  for (const [seat, u] of Object.entries(b.used ?? {})) used[seat] = u.map((n, i) => n + (used[seat]?.[i] ?? 0));
  return { cost: a.cost + (b.cost ?? 0), used, week: b.week ?? a.week };
}, { cost: 0, used: {}, week: null });
const runs = [];
/** 이 자리에서 쓴 것 모두를 적어 둔다. */
export function keep(m, dir = OUT, name = process.env.WHO ?? "make") {
  if (!runs.includes(m)) runs.push(m);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `spent-${name}.json`), JSON.stringify(plus(runs.map((r) => r.total()))));
}
/** 앞 자리들이 적어 둔 것을 카드에 더한다. → 그때 본 이번 주 사용량 */
export function pay(s, dir = OUT) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^spent-\w+\.json$/.test(f)) : [];
  const { week, ...sum } = plus([s, ...files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))]);
  Object.assign(s, sum);
  return week;
}

/** 카드 밖에서 돈 실행의 기록(JSON 배열이나 줄마다 JSON) → { text: 사람이 읽는 한 줄, artifact: 하루 기록이 이름으로 모으는 숫자, week } */
export function spentOf(role, raw, env = process.env) {
  const parse = (t) => { try { return [JSON.parse(t)].flat(); } catch { return []; } };
  const whole = parse(raw), events = whole.length ? whole : raw.split("\n").flatMap(parse);
  const r = events.findLast((e) => e?.type === "result"), week = events.map(weekOf).findLast(Boolean) ?? null;
  if (!r?.usage) return { text: "", artifact: "", week };
  const models = Object.entries(r.modelUsage ?? {}).map(([m, u]) => [m, { input_tokens: u.inputTokens, cache_creation_input_tokens: u.cacheCreationInputTokens, cache_read_input_tokens: u.cacheReadInputTokens, output_tokens: u.outputTokens }]);
  const sum = (f) => models.reduce((n, [m, u]) => n + f(m, u), 0), main = family((models.find(([m]) => !m.includes("haiku")) ?? models[0] ?? [""])[0]);
  const u = r.usage, turns = r.num_turns ?? 0, sec = Math.round((r.duration_ms ?? 0) / 1000);
  return {
    text: `${role}: ${main} · $${sum(price).toFixed(2)} · 토큰 ${Math.round(sum((_, x) => size(x)) / 1000)}천 · ${turns}번 · ${sec}초`,
    artifact: !role ? "" : ["orch-tokens", role, main, ...KIND_ORDER.map((k) => u[k] ?? 0), turns, sec, env.GITHUB_JOB ?? "job", env.GITHUB_RUN_ATTEMPT ?? 1, `w1h${u.cache_creation?.ephemeral_1h_input_tokens ?? 0}`].join("_"),
    week,
  };
}
const KIND_ORDER = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];   // 하루 기록(scripts/speed.mjs)이 읽는 차례
