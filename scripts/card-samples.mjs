#!/usr/bin/env node
// 상황판 시험과 가짜 화면 자료가 쓰는 카드 상태. 손으로 짓지 않고 새 엔진이 실제로 쓴 댓글과 라벨을 받아 적는다.
//   ORCH=<엔진 폴더> node scripts/card-samples.mjs          → scripts/card-samples.json을 새로 쓴다
//   ORCH=<엔진 폴더> node scripts/card-samples.mjs --check  → 단계·물음·라벨·칸이 적어 둔 것과 다르거나(글과 숫자는 안 봄), 엔진이 내는 이름 가운데 안 돌려 본 것이 있으면 실패
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const ORCH = process.env.ORCH, OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "card-samples.json");
if (!ORCH) throw new Error("ORCH(엔진 폴더)가 없음: 자동 검사에서는 engine의 run: tools가 알려 준다");
const load = (f) => import(pathToFileURL(path.join(path.resolve(ORCH), f)).href);
const T0 = Date.parse("2026-12-20T00:00:00Z");
let clock = T0; Date.now = () => clock;
const later = (min) => { clock += min * 60_000; };
for (const k of Object.keys(process.env)) if (k.startsWith("ORCH_")) delete process.env[k];
const { LABEL, ask, finalText, newState, readState, saveState } = await load("state.mjs");
const { desk, wake } = await load("desk.mjs"), { BIG, goOn } = await load("next.mjs");

const CARD = "### 무엇을\n\"테두리가 잘 보이게 진하게\"\n\n### 지금 → 바뀐 뒤\n- 연한 회색 → 보조 글자색\n- 없을 때: 빈칸 → '확인하지 못했어요'\n\n### 네 답\n- 보이는 것: 예, 테두리 색\n- 하는 일: 아니오\n- 저장된 것: 아니오\n- 되돌리기 어려운 것: 아니오\n\n### 바꿀 곳\n- `app/globals.css`\n- 보일 곳: 첫 화면\n\n### 그대로 둘 것\n- 고른 뒤 모양";

/** 카드 하나짜리 가짜 저장소. 엔진이 부르는 GitHub 자리만 흉내 낸다. */
function world(body = CARD, labels = []) {
  const issue = { number: 7, title: "[카드] 시험", body, state: "open", labels: labels.map((name) => ({ name })), user: { login: "o" } }, comments = [];
  let id = 1, week = 20;
  const memo = (used) => ({ "orch:claude-cap": `60@${new Date(T0 + 3 * 864e5).toISOString()}`, "orch:claude-week": `7일 ${used}% · 초기화 ${new Date(T0 + 3 * 864e5).toISOString()} · 확인 ${new Date(T0).toISOString()}` });
  const gh = {
    repo: "o/r",
    async all(p) { return gh.get(p); },
    async get(p) {
      let m;
      if ((m = /^\/issues\?state=(\w+)&labels=([^&]+)/.exec(p))) return issue.state === m[1] && issue.labels.some((l) => l.name === decodeURIComponent(m[2])) ? [issue] : [];
      if (/^\/issues\/7\/comments/.test(p)) return comments;
      if ((m = /\/labels\/(.+)$/.exec(p))) return { description: memo(week)[decodeURIComponent(m[1])] };
      if (p.includes("/contents/")) return { content: Buffer.from('{"projects":[]}').toString("base64") };
      if (p.includes("/runs?")) return { workflow_runs: [] };
      throw new Error(`안 흉내 낸 자리: ${p}`);
    },
    async post(p, b) { if (!/^\/issues\/7\/comments/.test(p)) return {}; const c = { id: id++, user: { login: "o" }, body: b.body, created_at: new Date(clock).toISOString() }; comments.push(c); return c; },
    async patch(p, b) { const m = /^\/issues\/comments\/(\d+)/.exec(p); if (m) comments.find((c) => c.id === Number(m[1])).body = b.body; else Object.assign(issue, { state: b.state ?? issue.state }); },
    async del() {}, async dispatch() {},
    async label(n, add = [], drop = []) { issue.labels = [...issue.labels.filter((l) => !drop.includes(l.name) && !add.includes(l.name)), ...add.map((name) => ({ name }))]; },
    say: (n, text) => gh.post(`/issues/${n}/comments`, { body: `🤖 ${text}` }),
  };
  const w = {
    gh, issue, comments, week: (v) => { week = v; }, state: () => readState(comments, "o"),
    desk: (min = 1) => { later(min); return desk(gh, { owner: "o", now: clock, log: (t) => { if (t.includes("::warning::")) throw new Error(t); } }); },
    mark: (...add) => gh.label(7, add), unmark: (...drop) => gh.label(7, [], drop),
    async started() { await w.mark(LABEL.go); await w.desk(); later(6); return w; },
    async at(phase) { await w.started(); await wake(gh, 7, Object.assign(w.state(), phase === "make" ? {} : { pr: 12 }), phase, clock); return w; },
    async ask(kind, text, label) { await w.started(); await ask(gh, 7, Object.assign(w.state(), kind === "final" ? { pr: 12, sha: "abc" } : {}), kind, text, label); return w; },
  };
  return w;
}
const STORE = CARD.replace("- 저장된 것: 아니오", "- 저장된 것: 예, 칸을 더함. 되돌리는 법: 칸을 지움");
const left = ["첫째", "둘째"], final = (o) => finalText({ photo: null, risk: null, ...o });

/** 이름 → 그 상태까지 엔진으로 가 보는 길. */
const PATHS = {
  "시작 안 함": async () => world(),
  "시작 시킴": async () => world(CARD, [LABEL.go]),
  "잠겨서 시작 못 함": async () => { const w = world(); w.week(60); await w.mark(LABEL.go); await w.desk(); return w; },
  "꺼져서 시작 못 함": async () => { const w = world(); process.env.ORCH_OPUS = process.env.ORCH_SONNET = "off"; await w.mark(LABEL.go); await w.desk(); delete process.env.ORCH_OPUS; delete process.env.ORCH_SONNET; return w; },
  "만드는 중": () => world().at("make"),
  "검수 중": () => world().at("check"),
  "마무리 중": () => world().at("settle"),
  "두 번째로 고치는 중": async () => { const w = await world().at("settle"); await goOn(w.gh, 7, Object.assign(w.state(), { round: 3 }), { phase: "make", where: "fix", why: "3번째로 고치러 감", left }, clock); return w; },
  "한도를 기다림": async () => { const w = await world().at("make"); await saveState(w.gh, 7, Object.assign(w.state(), { until: clock + 90 * 60_000, held: clock })); return w; },
  "물음 card": async () => { const w = world("### 지금 → 바뀐 뒤\n아무 글", [LABEL.go]); await w.desk(); return w; },
  "물음 before": async () => { const w = world(STORE, [LABEL.go]); await w.desk(); return w; },
  "물음 stop": () => world().ask("stop", "어느 색으로 할까요?"),
  "물음 rise": () => world().ask("rise", "저장된 것도 바뀌게 됐어요."),
  "물음 stuck": async () => { const w = await world().at("make"); for (let i = 0; i < 3; i++) await goOn(w.gh, 7, w.state(), { phase: "make", where: "gate", why: "프로그램 확인에서 남은 것이 있음", left }, clock); return w; },
  "물음 big": async () => { const w = await world().at("make"); await goOn(w.gh, 7, Object.assign(w.state(), { cost: BIG.dollars }), { phase: "make", where: "gate", why: "프로그램 확인에서 남은 것이 있음", left }, clock); return w; },
  "물음 final 사진": () => world().ask("final", final({ photo: "바뀐 화면을 봐 주세요." }), LABEL.photo),
  "물음 final 위험": () => world().ask("final", final({ risk: "되돌리기 어려운 일이라 합치기 전에 여쭤요." })),
  "물음에 답함": async () => { const w = await PATHS["물음 stop"](); await w.mark(LABEL.go); return w; },
  "사진에 답함": async () => { const w = await PATHS["물음 final 사진"](); await w.mark(LABEL.photoOk); return w; },
  "사용자가 멈춤": async () => { const w = await world().at("make"); await w.mark(LABEL.human); await w.desk(); return w; },
  "멈춤을 떼기만 함": async () => { const w = await PATHS["사용자가 멈춤"](); await w.unmark(LABEL.human); return w; },
  "취소함": async () => { const w = await world().at("make"); await w.mark(LABEL.cancel); await w.desk(); return w; },
  "끝남": async () => { const w = await world().at("settle"); await saveState(w.gh, 7, Object.assign(w.state(), { phase: "done", end: clock, cost: 1.25 })); await w.gh.label(7, [LABEL.done], [LABEL.run]); await w.gh.patch("/issues/7", { state: "closed" }); return w; },
};

const samples = {}, seen = { phase: new Set(), kind: new Set() };
for (const [name, go] of Object.entries(PATHS)) {
  clock = T0;
  const w = await go(), s = w.state(), { title, body, state, labels } = w.issue;
  if (s) { seen.phase.add(s.phase); if (s.ask) seen.kind.add(s.ask.kind); }
  samples[name] = { now: clock, issue: { title, body, state, labels }, comments: w.comments.map(({ user, body }) => ({ user, body })) };
}
// 엔진 글자에서 물음과 단계의 이름을 모두 찾아, 위에서 안 가 본 것이 있으면 실패한다.
const code = fs.readdirSync(ORCH).filter((f) => f.endsWith(".mjs")).map((f) => fs.readFileSync(path.join(ORCH, f), "utf8")).join("\n").replace(/[!=]== "\w+"/g, "");   // 견주는 이름은 빼고 내는 이름만
const words = (re) => [...code.matchAll(re)].flatMap((m) => [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]));
const names = {
  kind: words(/\bask\(gh, [\w.]+, \w+, ([^,`]+),/g),
  phase: [...words(/\bphase(?: =|:) ([^,;`\n}]+)/g), ...words(/\bwake\(gh, [\w.]+, \w+, ("[a-z]+")/g)],
};
const missed = Object.entries(names).flatMap(([k, list]) => [...new Set(list)].filter((n) => !seen[k].has(n)).map((n) => `${k} ${n}`));
if (names.kind.length < 7 || names.phase.length < 6) throw new Error(`엔진에서 이름을 못 찾음: ${JSON.stringify(names)}`);
if (missed.length) throw new Error(`엔진이 내는데 여기서 안 가 본 상태: ${missed.join(", ")}`);
const shape = (all) => JSON.stringify(Object.entries(all).map(([name, { issue, comments }]) => {
  const s = readState(comments, "o");
  return [name, issue.state, issue.labels.map((l) => l.name).sort(), s && JSON.parse(JSON.stringify({ ...s, log: s.log.length }, (k, v) => (typeof v === "number" && !["round", "log"].includes(k) ? (v ? 1 : 0) : v)))];
}));
const text = `${JSON.stringify(samples, null, 1)}\n`;
if (!process.argv.includes("--check")) fs.writeFileSync(OUT, text);
else if (shape(JSON.parse(fs.readFileSync(OUT, "utf8"))) !== shape(samples)) throw new Error("엔진이 쓰는 카드 상태가 바뀜: ORCH=<엔진 폴더> node scripts/card-samples.mjs 로 다시 적고 src/lib/orch/card.ts를 맞춘다");
console.log(`카드 상태 ${Object.keys(samples).length}가지 · 단계 ${[...seen.phase].join("·")} · 물음 ${[...seen.kind].join("·")}\n엔진 글자에서 찾음: ${Object.values(names).map((l) => [...new Set(l)].sort().join("·")).join(" / ")}`);
