import test from "node:test";
import assert from "node:assert/strict";
import { inCard, parseCard } from "../card.mjs";
import { route } from "../scope.mjs";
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
  assert.match(bad("`app/globals.css`", "`src`"), /좁혀/);
  assert.match(bad("`app/globals.css`", "`../x.css`"), /좁혀/);
  assert.match(bad("`app/globals.css`", "화면 파일"), /바꿀 곳/);
  assert.match(bad("- 연한 회색(#c3c9d3) → 보조 글자색(--sub)", "- 진하게"), /예가 한 줄/);
  assert.match(bad("- 저장된 것: 아니오", "- 저장된 것: 예, 칸 하나 더함"), /되돌리는 법/);
  assert.match(parseCard("t", "").problems.join(), /무엇을/);
});
test("네 답이 거치는 것을 정하고, 예가 여럿이면 더한다", () => {
  const r = (o) => route({ see: false, do: false, store: false, risk: false, ...o });
  assert.deepEqual(r({ see: true }), { maxTests: 0, reviewers: 0, photo: true, same: false, askBefore: false, cardCheck: false, askMerge: false });
  assert.deepEqual(r({ see: true, do: true }), { maxTests: 6, reviewers: 2, photo: true, same: false, askBefore: false, cardCheck: false, askMerge: false });
  assert.equal(r({ do: true, store: true }).maxTests, 7);
  assert.equal(r({ store: true }).askBefore, true);
  assert.deepEqual([r({ risk: true }).cardCheck, r({ risk: true }).askMerge, r({ risk: true }).maxTests], [true, true, 10]);
  assert.equal(r({}).same, true);
});
test("카드의 파일과 폴더", () => {
  assert.ok(inCard(["app/a.css"], "app/a.css"));
  assert.ok(inCard(["lib/lab"], "lib/lab/x.ts") && inCard(["lib/lab/"], "lib/lab/x.ts"));
  assert.ok(!inCard(["lib/lab"], "lib/labx.ts") && !inCard(["app/a.css"], "app/a.css.bak"));
});
