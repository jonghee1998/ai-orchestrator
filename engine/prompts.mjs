// AI에게 주는 글. 기준 한 장(scope.mjs)과 카드가 전부이고, 여기서는 맡은 일과 낼 모양만 말한다.
import { fileURLToPath } from "node:url";
import { few } from "./next.mjs";
import { LOOKS, MOST, SHEET, REASONS, route, QUESTIONS } from "./scope.mjs";

const ASKS = QUESTIONS.map((q) => `${q.key}=${q.name}(${q.ask})`).join(", ");
const TESTS = `node ${fileURLToPath(new URL("tests.mjs", import.meta.url))}`;
const list = (l) => l.map((x) => `- ${x}`).join("\n");
/** 일의 재료. 만들기, 명세 검토, 검수가 모두 이것 하나를 받는다: 한쪽만 아는 답이나 예가 생기지 않게. */
const material = (card, { more = [], said = "" }) => [
  `## 기준\n${SHEET}\n\n## 할 일 카드: ${card.title}\n${card.text}`,
  more.length && `## 다른 AI가 더한 예 (이것도 되어야 한다)\n${list(more)}`,
  said && `## 사용자의 답 (카드와 다르면 이 답이 맞다)\n${said}`,
].filter(Boolean).join("\n\n");

/** 검수에서 돌아온 것 모두, 최근 것부터. 만드는 쪽과 검수하는 쪽이 같은 것을 본다. */
const past = (s) => few((s.fails ?? []).flatMap((f) => f.review ?? []).reverse().map((x) => x.slice(0, 600)), 20);

export function makePrompt(card, s, { more = s.more, conflict = false, started = false } = {}) {
  const { answers = card.answers, findings = [], ci = "" } = s, r = route(answers), old = past(s).filter((x) => !findings.some((f) => f.startsWith(x)));
  return [
    "너는 이 저장소의 개발자다. 아래 카드 하나를 끝까지 만든다.",
    material(card, { ...s, more }),
    started && "## 이어서 하기\n앞서 만들던 것이 이미 들어 있다. `git diff`로 보고 이어서 한다.",
    conflict && "## 충돌\n그사이 다른 일이 들어와 충돌 표시(<<<<<<<)가 남아 있다. 둘 다 살려 푼다.",
    findings.length && `## 돌아온 까닭 (모두 고친다)\n${list(findings)}`,
    old.length && `## 앞서 검수에서 돌아왔던 것 (최근 것부터. 사용자의 답으로 정해진 것은 끝났다)\n${list(old)}\n\n고친 것을 다시 망가뜨리지 않는다. 같은 곳에서 새 문제가 이어졌으면 그 방법이 틀린 것이니, 덧대지 말고 카드에 적힌 것만 남는 더 단순한 방법으로 바꾼다.`,
    ci && `## 자동 검사에서 실패한 곳\n\`\`\`\n${ci}\n\`\`\``,
    `## 일하는 방법
- 바꿔도 되는 곳: ${card.paths.map((p) => `\`${p}\``).join(", ")}${r.maxTests ? `와 테스트(새 테스트는 많아야 ${r.maxTests}개)` : ""}.
- 필요한 곳을 한꺼번에 읽고, 테스트는 늘 \`${TESTS}\`로 돌린다(바꾼 것과 이어진 것만, 뒤에 파일을 적으면 그것만). 전체 테스트는 자동 검사가 돌린다.
${answers.see ? "- 보이는 것이 바뀌니, 자동 검사(`npm run screens`)가 찍는 사진에 바뀐 모습이 나와야 한다. 사용자는 그 사진만 보고 정한다. 지금 찍는 장면에 안 나오면 장면과 가짜 자료를 더한다(이 파일들은 카드에 없어도 extra에 적으면 된다). 바꾼 화면은 직접 열어 사진을 찍어 본다(크롬이 깔려 있다. 화면 서버는 확인 프로그램 안에서 띄우고 끈다. 이 저장소로 화면을 띄울 수 없으면 건너뛴다. 임시 파일은 `.orch/`에).\n" : ""}- 커밋·푸시·PR은 프로그램이 한다. \`.github/\`와 \`.claude/\`는 고칠 수 없다.

## 낼 것
\`.orch/done.json\`을 쓴다. examples에는 카드가 바라는 조건마다 하나: '지금 → 바뀐 뒤'의 예와, '무엇을'에 적힌 지켜야 할 말. 짜기 전에 이 목록부터 세운다. 조건마다 꼭 그 경계인 값, 실패한 답, 도중에 끊긴 뒤 다시 돌 때처럼 틀리기 쉬운 값을 넣어 돌린다. '그대로 둘 것'에서 같이 걸리지만 지금 맞는 것 하나${answers.do ? "와 값이 없을 때 하나" : ""}도 적는다. 이어서 하거나 고치러 온 때에도 모두 적는다. 돌아온 까닭 가운데 여기서 고칠 수 없는 것(\`.github/\` 같은 곳)이 있으면 stop에 적는다.
{"stop": null 또는 "카드의 '지금'이 실제와 다른 점이나 여쭐 것 하나",
 "answers": {${QUESTIONS.map((q) => `"${q.key}": ${!!answers[q.key]}`).join(", ")}}  // 만들어 보니 '예'가 맞으면 true로. ${ASKS},
 "places": [{"screen": "바뀌어 보이는 화면", "shot": "자동 검사가 그 화면을 찍는 사진 파일 이름 하나(예: home-webkit-390.png)"}],  // 보이는 것이 안 바뀌면 []
 "examples": [{"kind": "바뀜|없을 때|그대로", "example": "카드의 예나 조건", "input": "넣은 값", "result": "실제로 나온 결과", "how": "돌린 명령이나 근거 자리"}],
 "extra": [{"path": "카드에 없지만 꼭 필요해 바꾼 파일", "why": "까닭"}],
 "summary": "무엇이 어떻게 바뀌었는지 쉬운 말 한두 문장"}`,
  ].filter(Boolean).join("\n\n");
}

export const againPrompt = (problems) => `프로그램이 걸러 낸 것이 있다. 모두 고치고 \`.orch/done.json\`도 맞게 고친다.\n${list(problems)}`;

/** 시간이 다 되어 갈 때: 본 데까지 적는다. */
export const wrapPrompt = (file, how = "지금까지 확인한 것만") => `시간이 다 되어 간다. 더 확인하지 말고, 지금 \`${file}\`을 앞서 말한 모양으로 쓴다. ${how} 적는다.`;

export function reviewPrompt(card, s, looks, { base: from, unseen = [] }) {
  const { done, answers } = s, sent = past(s);
  return `너는 독립 검수자다. 코드는 고치지 않는다.

${material(card, s)}

## 맡은 것
${looks.length > 1 ? `두 가지를 모두 본다. 첫째, ${LOOKS[looks[0]]} 둘째, ${LOOKS[looks[1]]}` : `${LOOKS[looks[0]]} 나머지는 다른 검수자가 본다.`}
바뀐 것: \`git diff ${from}...HEAD\`. 확인은 \`.orch/check.mjs\` 같은 짧은 프로그램으로 한다. 이어진 테스트는 만든 자리에서 통과했고 전체는 자동 검사가 지금 돌리니, 있는 테스트는 돌리지 않는다.
하나를 찾아도 멈추지 말고 끝까지 본 뒤 한 번에 모두 적는다.
만든 AI가 적은 결과(주장일 뿐 근거가 아니다):
${list((done?.examples ?? []).map((e) => `${e.kind}: ${e.example} — ${e.input} → ${e.result}`))}
${sent.length ? `\n앞서 돌려보낸 것이 고쳐졌는지부터 본다(최근 것부터). 안 됐거나 되돌아간 것은 다시 적는다. 사용자의 답으로 정해진 것은 넘긴다:\n${list(sent)}\n` : ""}${unseen?.length ? `\n앞서 보다가 시간이 다 됐다. 남은 이것만 본다:\n${list(unseen)}\n` : ""}
## 낼 것
\`.orch/verdict.json\`을 쓴다. findings에는 돌려 봤거나 코드 줄로 확실한 것만, 어떤 값에서 무엇이 나오고 무엇이어야 하는지 적는다.
{"findings": [{"reason": 1~4, "where": "파일:줄", "what": "쉬운 말로"${sent.length ? ', "again": 앞서 돌려보낸 것이면 true' : ""}}], "notes": ["참고"]}
네 답: ${QUESTIONS.map((q) => `${q.key}=${answers[q.key] ? "예" : "아니오"}`).join(", ")}. 뜻은 ${ASKS}.
reason: ${Object.entries(REASONS).map(([k, v]) => `${k}=${v}`).join(", ")}. 넷에 안 맞으면 notes에 적는다.`;
}

export const cardCheckPrompt = (card, s) => `틀리면 되돌리기 어려운 일이라, 만들기 전에 카드에 빠진 예가 있는지만 본다. 코드는 고치지 않는다.

${material(card, s)}

## 맡은 것
'바꿀 곳'과 그 값을 같이 쓰는 곳을 읽고, 카드대로 만들면 틀리게 될 실제 경우 가운데 예에 없는 것을 찾는다. 테스트나 메모를 더하라는 말은 적지 않는다.

## 낼 것
\`.orch/card-check.json\`: {"missing": ["지금 → 바뀐 뒤 모양의 예. 많아야 ${MOST.more}개"], "unclear": "카드가 두 가지로 읽혀 결과가 크게 달라질 때만 물음 하나, 아니면 null"}`;
