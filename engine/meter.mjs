// 쓴 토큰과 비용을 세는 단 한 곳. AI가 답 하나를 마칠 때마다 파일에 적어 두니, 어디서 끊겨도(시간, 한도, 컴퓨터 꺼짐) 그때까지 쓴 것이 남는다.
import fs from "node:fs";
import path from "node:path";

export const OUT = path.join(process.env.RUNNER_TEMP ?? "/tmp", "out");
/** 100만 토큰의 값(달러): 새로 읽음, 저장하며 읽음(5분), 저장된 것 읽음, 씀. 끝까지 간 실행은 Claude Code가 준 값을 쓰고, 끊긴 실행만 이 표로 셈한다. */
export const PRICE = { opus: [4, 5, 0.2, 20], sonnet: [2, 2.5, 0.1, 10] };
const KINDS = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"];
const size = (u) => KINDS.reduce((n, k) => n + (u[k] ?? 0), 0);
const price = (model, u) => { const p = PRICE[/sonnet/.test(model) ? "sonnet" : "opus"]; return KINDS.reduce((n, k, i) => n + (u[k] ?? 0) * p[i], 0) / 1e6; };

/** 실행 하나를 센다. → total() = { cost, tokens, guess(비용 가운데 토큰으로 셈한 몫), counted(견줘 보려고 토큰으로 셈한 값) } */
export function meter() {
  const seen = new Map(), now = {};
  let real = null;
  const put = (id, m) => seen.set(id, { model: m.model ?? seen.get(id)?.model ?? "", usage: { ...seen.get(id)?.usage, ...m.usage } });
  const sum = (f) => [...seen.values()].reduce((n, m) => n + f(m), 0);
  return {
    /** 답 하나가 끝났으면 true */
    add(e) {
      const who = e.parent_tool_use_id ?? "", x = e.event;
      if (e.type === "result") { real = e.total_cost_usd ?? null; return true; }
      if (e.type === "assistant" && e.message?.usage && !seen.has(e.message.id)) { put(e.message.id, e.message); return true; }
      if (x?.type === "message_start") { now[who] = x.message.id; put(x.message.id, x.message); }
      if (x?.type !== "message_delta" || !x.usage || !now[who]) return false;
      put(now[who], { usage: Object.fromEntries(Object.entries(x.usage).filter(([, v]) => v != null)) });   // 쓴 토큰은 답이 끝날 때 나온다
      return true;
    },
    total() {
      const counted = sum((m) => price(m.model, m.usage));
      return { cost: real ?? counted, tokens: sum((m) => size(m.usage)), guess: real == null ? counted : 0, counted };
    },
  };
}

const plus = (l) => l.reduce((a, b) => ({ cost: a.cost + (b.cost ?? 0), tokens: a.tokens + (b.tokens ?? 0), guess: a.guess + (b.guess ?? 0) }), { cost: 0, tokens: 0, guess: 0 });
const runs = [];
/** 이 자리에서 쓴 것 모두를 적어 둔다. */
export function keep(m, dir = OUT, name = process.env.WHO ?? "make") {
  if (!runs.includes(m)) runs.push(m);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `spent-${name}.json`), JSON.stringify(plus(runs.map((r) => r.total()))));
}
/** 앞 자리들이 적어 둔 것을 카드에 더한다. */
export function pay(s, dir = OUT) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^spent-\w+\.json$/.test(f)) : [];
  return Object.assign(s, plus([s, ...files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))]));
}
export const money = (s) => `$${s.cost.toFixed(2)}${s.guess >= 0.005 ? `(그중 $${s.guess.toFixed(2)}는 도중에 끊겨 토큰으로 셈한 값)` : ""}`;
