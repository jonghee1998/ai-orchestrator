import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { GUIDE, HEADS, inCard, parseCard } from "../card.mjs";
import { MOST, QUESTIONS, route } from "../scope.mjs";
import { CARD } from "./fixture.mjs";

test("다섯 칸을 읽는다", () => {
  const { card, problems } = parseCard("[카드] 테두리", CARD);
  assert.deepEqual(problems, []);
  assert.equal(card.title, "테두리");
  assert.deepEqual(card.answers, { see: true, do: false, store: false, risk: false });
  assert.deepEqual(card.paths, ["app/globals.css"]);
  assert.deepEqual(card.places, ["첫 설문"]);
  assert.deepEqual(card.examples.map((e) => e.kind), ["바뀜", "없을 때"]);
});
test("빠지거나 넓은 카드는 시작하지 않는다", () => {
  const bad = (from, to) => parseCard("t", CARD.replace(from, to)).problems.join("\n");
  assert.match(bad("- 하는 일: 아니오\n", ""), /하는 일/);
  assert.match(bad("`app/globals.css`", "`src/`"), /좁혀.*src\//); assert.match(bad("`app/globals.css`", "`src`"), /파일이나 폴더를/);
  assert.match(bad("`app/globals.css`", "`../x.css`"), /좁혀/);
  assert.match(bad("`app/globals.css`", "화면 파일"), /바꿀 곳/);
  assert.match(bad("- 연한 회색(#c3c9d3) → 보조 글자색(--sub)", "- 진하게"), /예가 한 줄/);
  assert.match(bad("- 저장된 것: 아니오", "- 저장된 것: 예, 칸 하나 더함"), /되돌리는 법/);
  assert.match(parseCard("t", "").problems.join(), /무엇을/);
});
test("'바꿀 곳'의 설명에 적은 함수나 명령은 자리로 보지 않는다", () => {   // 퀀트 #900이 `window_rows` 때문에 세 번 돌아왔다
  const { card, problems } = parseCard("t", CARD.replace("`app/globals.css`", "`app/globals.css`: `window_rows`의 `on=True`, `REC_*`, `npm run check -- --all`, `lib/orch`"));
  assert.deepEqual([problems, card.paths], [[], ["app/globals.css", "lib/orch"]]);
});
test("'무엇을'이 너무 길면 나누라고 하고, 상한까지는 그대로 시작한다", () => {
  const long = (n, mark = (i) => "-") => parseCard("t", CARD.replace("### 무엇을\n", `### 무엇을\n${Array.from({ length: n }, (_, i) => `${mark(i)} 사실 ${i}`).join("\n")}\n`)).problems;
  assert.deepEqual(long(MOST.facts), []); assert.match(long(MOST.facts + 1).join(), /'무엇을'이 14항목/); assert.equal(long(MOST.facts + 1, (i) => `${i + 1}.`).length, 1);
});
test("명세 쓰는 법의 모양과 예가 지금 엔진이 읽는 것과 같다", () => {
  const text = fs.readFileSync(new URL("../card.md", import.meta.url), "utf8"), [shape, sample] = [...text.matchAll(/^```\n([\s\S]+?)\n```$/gm)].map((m) => m[1]);
  assert.ok(GUIDE.endsWith("/engine-live/engine/card.md"));
  for (const t of [shape, sample]) assert.deepEqual([...t.matchAll(/^### (.+)$/gm)].map((m) => m[1]), HEADS);
  for (const q of QUESTIONS) assert.ok(shape.includes(`- ${q.name}: 예/아니오`), q.name);
  assert.ok(shape.includes(`많아야 ${MOST.facts}개`) && shape.includes(`많아야 ${MOST.examples}줄`)); assert.deepEqual(parseCard("[카드] 예", sample).problems, []);
});
test("네 답이 거치는 것을 정하고, 예가 여럿이면 더한다", () => {
  const r = (o) => route({ see: false, do: false, store: false, risk: false, ...o });
  assert.deepEqual(r({ see: true }), { maxTests: 0, review: false, photo: true, askBefore: false, cardCheck: false, askMerge: false });
  assert.deepEqual(r({ see: true, do: true }), { maxTests: 6, review: true, photo: true, askBefore: false, cardCheck: false, askMerge: false });
  assert.equal(r({ do: true, store: true }).maxTests, 7);
  assert.equal(r({ store: true }).askBefore, true);
  assert.deepEqual([r({ risk: true }).cardCheck, r({ risk: true }).askMerge, r({ risk: true }).maxTests], [true, true, 10]);
});
test("카드의 파일과 폴더", () => {
  assert.ok(inCard(["app/a.css"], "app/a.css"));
  assert.ok(inCard(["lib/lab"], "lib/lab/x.ts") && inCard(["lib/lab/"], "lib/lab/x.ts"));
  assert.ok(!inCard(["lib/lab"], "lib/labx.ts") && !inCard(["app/a.css"], "app/a.css.bak"));
});
