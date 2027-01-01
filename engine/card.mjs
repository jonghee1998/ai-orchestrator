// 할 일 카드(다섯 칸) 읽기. 글이 곧 카드이고, 빠진 칸이 있으면 시작하지 않고 무엇이 빠졌는지 알린다.
import { EXAMPLES, MOST, QUESTIONS } from "./scope.mjs";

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

/** → { card, problems }. problems가 있으면 시작하지 않는다. */
export function parseCard(title, body) {
  const s = sections(body), problems = [];
  for (const h of HEADS) if (!s[h] || !s[h].join("").trim()) problems.push(`'${h}' 칸이 비어 있어요`);
  const examples = items(s["지금 → 바뀐 뒤"]).map(example);
  if (s["지금 → 바뀐 뒤"] && !examples.some((e) => e.kind === "바뀜" && e.now && e.after)) problems.push("'지금 → 바뀐 뒤'에 '- 지금 값 → 바뀐 뒤 값' 모양의 예가 한 줄은 있어야 해요");
  if (examples.length > MOST.examples) problems.push(`예가 ${examples.length}줄이에요. ${MOST.examples}줄을 넘으면 일을 나눠 주세요`);
  const answers = {}, why = {};
  for (const q of QUESTIONS) {
    const line = items(s["네 답"]).find((l) => l.startsWith(q.name));
    const m = line && /^[^:：]+[:：]\s*(예|아니오)\s*[,.·—-]*\s*(.*)$/.exec(line);
    if (!m) { if (s["네 답"]) problems.push(`네 답에 '${q.name}: 예' 또는 '아니오'가 없어요`); continue; }
    answers[q.key] = m[1] === "예"; why[q.key] = m[2];
  }
  const spots = items(s["바꿀 곳"]);
  const places = spots.filter((l) => /^보일 곳/.test(l)).map((l) => l.replace(/^보일 곳\s*[:：]?\s*/, ""));
  const paths = [...new Set(spots.filter((l) => !/^보일 곳/.test(l)).flatMap((l) => [...l.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/^\.\//, ""))))];
  if (s["바꿀 곳"] && !paths.length) problems.push("'바꿀 곳'에 파일이나 폴더를 `이렇게` 적어 주세요");
  if (paths.some((p) => /^[/~]|\.\.|[*?]/.test(p) || /^[\w-]+\/?$/.test(p) && !/\./.test(p))) problems.push("'바꿀 곳'은 저장소 안의 파일이나 두 칸 아래 폴더로 좁혀 주세요");
  if (answers.store && !/되돌/.test(why.store)) problems.push("저장된 것이 바뀌면 되돌리는 법을 '네 답'의 까닭에 적어 주세요");
  return { card: { title: String(title ?? "").replace(/^\[[^\]]*\]\s*/, ""), what: (s["무엇을"] ?? []).join("\n").trim(), examples, answers, why, paths, places, keep: items(s["그대로 둘 것"]), text: HEADS.map((h) => `### ${h}\n${(s[h] ?? []).join("\n").trim()}`).join("\n") }, problems };
}

/** 카드가 허락한 파일인가. 폴더는 '/'로 끝나거나 확장자가 없는 것. */
export const inCard = (paths, file) => paths.some((p) => file === p || (p.endsWith("/") || !/\.[\w-]+$/.test(p)) && file.startsWith(p.replace(/\/?$/, "/")));
