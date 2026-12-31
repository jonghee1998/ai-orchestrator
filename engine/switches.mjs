// 상황판의 스위치와 주간 사용량 잠금. 새 일을 시작해도 되는지와 어느 모델로 할지를 여기서만 읽는다. 하던 일은 끝까지 간다.
// 카드(desk)도, 카드 밖에서 AI를 부르는 워크플로(`run: allow`)도 여기에 묻는다.
export const MODELS = { fable: "claude-fable-5-2", opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-5", astra: "gpt-6.3-astra", sol: "gpt-6.2-sol" };
/** 상황판 스위치의 이름(ORCH_…). 없으면 모델 이름 그대로. */
const SWITCH = { astra: "codex", sol: "codex" };
export const isClaude = (id) => id.startsWith("claude-");
export const company = (id) => (isClaude(id) ? "Claude" : "Codex");
/** 카드의 자리마다 바라는 모델. 자리 이름은 claude.mjs의 MODES와 같다. review는 만들기 전에 명세를 보는 일도 한다. 누가 검수하나는 이 표와 NEXT, 스위치로만 정한다. */
export const SEATS = { make: "sonnet", review: "astra" };
/** 어느 회사의 AI가 검수하면 몇 개가 무엇을 보나. 묶음 하나가 검수 하나이고, 안의 이름은 scope.mjs의 LOOKS. */
export const REVIEWS = { Codex: [["works", "broke"]], Claude: [["works"], ["broke"]] };
/** 바라는 모델이 꺼져 있거나 그 회사의 한도가 찼으면 차례로 다음 것. */
const NEXT = { fable: ["fable", "opus", "sonnet"], opus: ["opus", "sonnet"], sonnet: ["sonnet", "opus"], astra: ["astra", "opus", "sonnet"], sol: ["sol", "opus", "sonnet"] };
/** 이번 주 잠금을 정하지 않았을 때의 %. */
export const CAP = 50;
const HUB = "/repos/jonghee1998/ai-orchestrator", WEEK = 8 * 864e5;
const on = (v, d = true) => (v == null || String(v).trim() === "" ? d : ["on", "true", "1"].includes(String(v).trim().toLowerCase()));

export const paused = (env = process.env) => on(env.ORCH_PAUSED, false);
export const usable = (want, env) => NEXT[want].filter((m) => on(env[`ORCH_${(SWITCH[m] ?? m).toUpperCase()}`])).map((m) => MODELS[m]);
/** 카드의 자리가 지금 쓸 모델, 바라는 차례로. 앞의 것이 한도에 닿으면 claude.mjs의 talk가 다른 회사의 다음 것으로 잇는다. 하던 일은 끝까지 가므로, 도는 동안 모두 껐어도 바라던 것을 쓴다. */
export const models = (seat, env = process.env) => { const l = usable(SEATS[seat], env); return l.length ? l : [MODELS[SEATS[seat]]]; };
/** claude-opus-1-2 → Opus 1.2, gpt-1.2-name → GPT-1.2 Name */
export const nameOf = (id) => {
  const [, kind, a, b] = /^claude-(\w+)-(\d+)-(\d+)$/.exec(id) ?? [], [, v, x] = /^gpt-([\d.]+)-(\w+)$/.exec(id) ?? [], big = (w) => w[0].toUpperCase() + w.slice(1);
  return kind ? `${big(kind)} ${a}.${b}` : v ? `GPT-${v} ${big(x)}` : id;
};

/** 잠금 %(허브 라벨 "60@초기화 시각", 지난 주 것이면 CAP)와 저장소마다 적힌 사용량 가운데 가장 새것. */
export function weekly(cap, memos, now = Date.now()) {
  const soon = (t) => Number.isFinite(t) && t > now && t - now <= WEEK;
  const [, pct, until] = /^(\d{1,3})@(\S+)$/.exec(cap ?? "") ?? [], limit = soon(Date.parse(until)) ? Number(pct) : CAP;
  const used = memos.map((d) => /^7일 (\d{1,3}(?:\.\d)?)% · 초기화 (\S+) · 확인 (\S+)$/.exec(d ?? ""))
    .filter((m) => m && soon(Date.parse(m[2]))).sort((a, b) => Date.parse(b[3]) - Date.parse(a[3]))[0];
  return { limit, used: used ? Number(used[1]) : null, resetsAt: used?.[2] ?? null, shut: !!used && Number(used[1]) >= limit };
}

/** 사용량 메모(위가 읽는 글)를 이 저장소에 적는다. 못 적어도 하던 일은 그대로 간다. */
export async function remember(gh, week, now = Date.now()) {
  if (!week) return;
  const name = "orch:claude-week", description = `7일 ${week.pct}% · 초기화 ${new Date(week.resetsAt).toISOString()} · 확인 ${new Date(now).toISOString()}`;
  await gh.patch(`/labels/${encodeURIComponent(name)}`, { description }).catch((e) => (e.status === 404 ? gh.post("/labels", { name, color: "ededed", description }) : Promise.reject(e)))
    .catch((e) => console.log(`사용량 메모를 못 적음: ${e.message}`));
}

/** 지금의 주간 사용량과 잠금(weekly)을 읽는다. 카드도, 카드 밖의 일도, 허브의 지킴이도 여기로 읽는다. */
export async function week(gh, now = Date.now()) {
  const label = (repo, name) => gh.get(`${repo}/labels/${encodeURIComponent(name)}`).then((l) => l.description, () => null);
  const list = await gh.get(`${HUB}/contents/docs/projects.json?ref=main`).then((f) => JSON.parse(Buffer.from(f.content, "base64")).projects.map((p) => `/repos/${p.repo}`), () => []);
  const [cap, ...memos] = await Promise.all([label(HUB, "orch:claude-cap"), ...[HUB, ...list].map((r) => label(r, "orch:claude-week"))]);
  return weekly(cap, memos, now);
}

/** 새 일을 시작하면 안 되는 까닭. 없으면 null. 사용량을 못 읽으면 막지 않는다(진짜 한도는 Claude가 알려 준다). */
export async function closed(gh, env = process.env, now = Date.now(), want = SEATS.make) {
  if (paused(env)) return "전체 멈춤이 켜져 있어요";
  if (!usable(want, env).length) return "상황판에서 쓸 모델을 모두 껐어요";
  const w = await week(gh, now);
  console.log(w.used === null ? "이번 주 사용량을 못 읽어 잠그지 않음" : `이번 주 사용량 ${w.used}%, 잠금 ${w.limit}%`);
  return w.shut ? `이번 주 사용량 ${w.used}%가 잠금 ${w.limit}%에 닿아 새 일을 시작하지 않아요` : null;
}

/** 카드 밖에서 AI를 부르기 전에. → { run, args: Claude Code에 줄 모델, reason: 안 되는 까닭 } */
export async function allow(gh, want, env = process.env, now = Date.now()) {
  if (!NEXT[want]) throw new Error(`모르는 모델: ${want}`);
  const reason = await closed(gh, env, now, want), [first, second] = usable(want, env);
  if (reason) return { run: false, args: "", reason };
  return { run: true, args: `--model ${first}${first === MODELS.fable && second ? ` --fallback-model ${second}` : ""}`, reason: "" };   // Fable이 붐비면 다음 것으로
}
