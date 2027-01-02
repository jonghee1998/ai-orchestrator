// 할 일 카드(다섯 칸) 읽기. 글이 곧 카드이고, 빠진 칸이 있으면 시작하지 않고 무엇이 빠졌는지 알린다.
import { EXAMPLES, MOST, QUESTIONS, isFolder, route } from "./scope.mjs";

/** 명세 쓰는 법. 프로젝트가 쓰는 판의 글이다. */
export const GUIDE = "https://github.com/jonghee1998/ai-orchestrator/blob/engine-live/engine/card.md";
export const HEADS = ["무엇을", "지금 → 바뀐 뒤", "네 답", "바꿀 곳", "그대로 둘 것"];
const norm = (s) => s.replace(/\s|→|->/g, "");

function sections(body) {
  const out = {}; let cur = null;
  for (const line of String(body ?? "").replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const h = /^#{2,4}\s+(.+?)\s*$/.exec(line);
    if (h) { cur = HEADS.find((x) => norm(x) === norm(h[1])) ?? null; if (cur) out[cur] = []; continue; }
    if (cur) out[cur].push(line);
  }
  return out;
}
const items = (lines) => (lines ?? []).filter((l) => /^\s*[-*]\s+\S/.test(l)).map((l) => l.replace(/^\s*[-*]\s+/, "").trim());

/** 예 한 줄: "없을 때: 지금 → 뒤". 앞말(예의 종류)이 없으면 바뀌는 것. */
function example(text) {
  const [all, kind] = new RegExp(`^(${Object.keys(EXAMPLES).join("|")})\\s*[:：]\\s*`).exec(text) ?? ["", "바뀜"];
  const [now, ...after] = text.slice(all.length).split(/\s*(?:→|->)\s*/);
  return { kind, now: now.trim(), after: after.join(" → ").trim(), text };
}

/** → { card, problems, big }. problems(틀린 곳)가 있으면 만들러 가지 않고, big(나눌 만큼 큼)이 있으면 처음 시작하지 않는다. */
export function parseCard(title, body) {
  const s = sections(body), problems = [], big = [];
  for (const h of HEADS) if (!s[h] || !s[h].join("").trim()) problems.push(`'${h}' 칸이 비어 있어요`);
  const facts = (s["무엇을"] ?? []).filter((l) => /^\s*([-*]|\d+[.)])\s+\S/.test(l)).length;
  if (facts > MOST.facts) big.push(`'무엇을'이 ${facts}항목이에요. ${MOST.facts}항목을 넘으면 바라는 조건은 '지금 → 바뀐 뒤'로 옮기고, 그래도 넘으면 일을 나눠 주세요`);
  const examples = items(s["지금 → 바뀐 뒤"]).map(example);
  if (s["지금 → 바뀐 뒤"] && !examples.some((e) => e.kind === "바뀜" && e.now && e.after)) problems.push("'지금 → 바뀐 뒤'에 '- 지금 값 → 바뀐 뒤 값' 모양의 예가 한 줄은 있어야 해요");
  if (examples.length > MOST.examples) big.push(`예가 ${examples.length}줄이에요. ${MOST.examples}줄을 넘으면 일을 나눠 주세요`);
  const answers = {}, why = {};
  for (const q of QUESTIONS) {
    const line = items(s["네 답"]).find((l) => l.startsWith(q.name));
    const m = line && /^[^:：]+[:：]\s*(예|아니오)\s*[,.·—-]*\s*(.*)$/.exec(line);
    if (!m) { if (s["네 답"]) problems.push(`네 답에 '${q.name}: 예' 또는 '아니오'가 없어요`); continue; }
    answers[q.key] = m[1] === "예"; why[q.key] = m[2];
  }
  const spots = items(s["바꿀 곳"]);
  const places = spots.filter((l) => /^보일 곳/.test(l)).map((l) => l.replace(/^보일 곳\s*[:：]?\s*/, ""));
  const paths = [...new Set(spots.filter((l) => !/^보일 곳/.test(l)).flatMap((l) => [...l.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/^\.\//, ""))).filter((p) => /\/|\.[\w-]+$/.test(p)))];   // '/'나 확장자가 있는 것만 자리이고, 설명에 적은 함수나 칸 이름은 아니다
  if (s["바꿀 곳"] && !paths.length) problems.push("'바꿀 곳'에 파일이나 폴더를 `이렇게` 적어 주세요");
  const wide = paths.filter((p) => /^[/~]|\.\.|[*?]|^[\w-]+\/$/.test(p));
  if (wide.length) problems.push(`'바꿀 곳'은 저장소 안의 파일이나 두 칸 아래 폴더로 좁혀 주세요: ${wide.join(", ")}`);
  if (route(answers).askBefore && !/되돌/.test(why.store)) problems.push("저장된 것이 바뀌면 되돌리는 법을 '네 답'의 까닭에 적어 주세요");
  return { card: { title: String(title ?? "").replace(/^\[[^\]]*\]\s*/, ""), what: (s["무엇을"] ?? []).join("\n").trim(), examples, answers, why, paths, places, keep: items(s["그대로 둘 것"]), text: HEADS.map((h) => `### ${h}\n${(s[h] ?? []).join("\n").trim()}`).join("\n") }, problems, big };
}

/** 카드가 허락한 파일인가. */
export const inCard = (paths, file) => paths.some((p) => file === p || isFolder(p) && file.startsWith(p.replace(/\/?$/, "/")));
