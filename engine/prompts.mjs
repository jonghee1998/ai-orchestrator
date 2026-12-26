// AI에게 주는 글. 기준 한 장(scope.mjs)과 카드가 전부이고, 여기서는 맡은 일과 낼 모양만 말한다.
import { fileURLToPath } from "node:url";
import { MOST, SHEET, REASONS, route, QUESTIONS } from "./scope.mjs";

const base = (card) => `## 기준\n${SHEET}\n\n## 할 일 카드: ${card.title}\n${card.text}`;
const ASKS = QUESTIONS.map((q) => `${q.key}=${q.name}(${q.ask})`).join(", ");
const TESTS = `node ${fileURLToPath(new URL("tests.mjs", import.meta.url))}`;
const list = (l) => l.map((x) => `- ${x}`).join("\n");

export function makePrompt(card, { answers = card.answers, findings = [], ci = "", said = "", more = [], conflict = false, started = false } = {}) {
  const r = route(answers);
  return [
    "너는 이 저장소의 개발자다. 아래 카드 하나를 끝까지 만든다.",
    base(card),
    more.length && `## 다른 AI가 더한 예 (이것도 되어야 한다)\n${list(more)}`,
    said && `## 사용자의 답 (카드와 다르면 이 답이 맞다)\n${said}`,
    started && "## 이어서 하기\n앞서 만들던 것이 이미 들어 있다. `git diff`로 보고 이어서 한다.",
    conflict && "## 충돌\n그사이 다른 일이 들어와 충돌 표시(<<<<<<<)가 남아 있다. 둘 다 살려 푼다.",
    findings.length && `## 돌아온 까닭 (모두 고친다)\n${list(findings)}`,
    ci && `## 자동 검사에서 실패한 곳\n\`\`\`\n${ci}\n\`\`\``,
    `## 일하는 방법
- 바꿔도 되는 곳: ${card.paths.map((p) => `\`${p}\``).join(", ")}${r.maxTests ? `와 테스트(새 테스트는 많아야 ${r.maxTests}개)` : ""}.
- 필요한 곳을 한꺼번에 읽고, 테스트는 늘 \`${TESTS}\`로 돌린다(바꾼 것과 이어진 것만, 뒤에 파일을 적으면 그것만). 전체 테스트는 자동 검사가 돌린다.
${answers.see ? "- 보이는 것이 바뀌니, 바꾼 화면을 열어 사진을 찍고 직접 본다(크롬이 깔려 있다. 화면 서버는 확인 프로그램 안에서 띄우고 끈다. 이 저장소로 화면을 띄울 수 없으면 건너뛴다. 임시 파일은 `.orch/`에).\n" : ""}- 커밋·푸시·PR은 프로그램이 한다. \`.github/\`와 \`.claude/\`는 고칠 수 없다.

## 낼 것
\`.orch/done.json\`을 쓴다. 카드의 예마다 하나, 그리고 '그대로 둘 것'에서 같이 걸리지만 지금 맞는 것 하나${answers.do ? ", 값이 없을 때 하나" : ""}.
{"stop": null 또는 "카드의 '지금'이 실제와 다른 점이나 여쭐 것 하나",
 "answers": {${QUESTIONS.map((q) => `"${q.key}": ${!!answers[q.key]}`).join(", ")}}  // 만들어 보니 '예'가 맞으면 true로. ${ASKS},
 "places": ["바뀌어 보이는 화면"],
 "examples": [{"kind": "바뀜|없을 때|그대로", "example": "카드의 예", "input": "넣은 값", "result": "실제로 나온 결과", "how": "돌린 명령이나 근거 자리"}],
 "extra": [{"path": "카드에 없지만 꼭 필요해 바꾼 파일", "why": "까닭"}],
 "summary": "무엇이 어떻게 바뀌었는지 쉬운 말 한두 문장"}`,
  ].filter(Boolean).join("\n\n");
}

export const againPrompt = (problems) => `프로그램이 걸러 낸 것이 있다. 모두 고치고 \`.orch/done.json\`도 맞게 고친다.\n${list(problems)}`;

/** 시간이 다 되어 갈 때: 본 데까지 적는다. */
export const wrapPrompt = (where, how = "지금까지 확인한 것만") => `시간이 다 되어 간다. 더 확인하지 말고, 지금 ${where} 앞서 말한 모양으로 쓴다. ${how} 적는다.`;

/** 검수들이 함께 읽을 글. 누가 읽어도 같아야 한 번만 값을 치른다. */
export const readPrompt = (card, { base: from, done, read }) => `너는 독립 검수자다. 코드는 고치지 않는다.

${base(card)}

## 바뀐 것
\`git diff ${from}...HEAD\`에 바뀐 함수를 통째로 실은 것이다.${read.more.length ? ` 길어서 못 실은 파일: ${read.more.join(", ")}` : ""}
\`\`\`diff
${read.diff}
\`\`\`
${read.uses ? `\n## 위에 나온 이름을 쓰는 다른 곳\n\`\`\`\n${read.uses}\`\`\`\n` : ""}
## 만든 AI가 적은 결과 (주장일 뿐 근거가 아니다)
${list((done?.examples ?? []).map((e) => `${e.kind}: ${e.example} — ${e.input} → ${e.result}`))}

이미 실린 것은 다시 읽지 않는다. 모자라면 파일을 더 찾아 읽는다. 확인은 \`.orch/\` 아래의 짧은 프로그램으로 하고, 테스트가 필요하면 \`${TESTS} 파일...\`로 돌린다. 전체 테스트는 자동 검사가 돌린다.`;
/** 갈라지기 전에. */
export const waitPrompt = "여기까지는 읽을 것이다. 맡은 일은 다음 말에 온다. 아직 아무것도 하지 말고 '읽음'이라고만 답한다.";

export function reviewPrompt(answers, who, { findings = [], unseen = [] } = {}) {
  const look = who === 1
    ? "카드의 예가 정말 되는지 본다. 예마다 실제로 들어올 값을 직접 넣어 돌려 본다. 사실을 말하는 글이면 문장마다 코드나 자료와 맞는지 본다."
    : "되던 것이 망가졌는지 본다. 바뀐 값·규칙·저장된 것을 같이 쓰는 다른 곳을 모두 찾아, 옛 코드와 새 코드에 같은 값을 넣어 견준다. '그대로 둘 것'이 지켜졌는지, 돈·삭제·비밀값과 네 답이 맞는지도 본다.";
  return `## 맡은 것
${look}
다른 검수자가 나머지를 보고 있으니 맡은 것만 본다.
${findings.length ? `\n앞서 돌려보낸 까닭이 고쳐졌는지부터 본다:\n${list(findings)}\n` : ""}${unseen.length ? `\n앞서 보다가 시간이 다 됐다. 남은 이것만 본다:\n${list(unseen)}\n` : ""}
## 낼 것
마지막 말에 아래 모양의 JSON 하나만 적는다. findings에는 돌려 봤거나 코드 줄로 확실한 것만, 어떤 값에서 무엇이 나오고 무엇이어야 하는지 적는다.
{"findings": [{"reason": 1~4, "where": "파일:줄", "what": "쉬운 말로"}], "notes": ["참고"]}
네 답: ${QUESTIONS.map((q) => `${q.key}=${answers[q.key] ? "예" : "아니오"}`).join(", ")}. 뜻은 ${ASKS}.
reason: ${Object.entries(REASONS).map(([k, v]) => `${k}=${v}`).join(", ")}. 넷에 안 맞으면 notes에 적는다.`;
}

export const cardCheckPrompt = (card) => `틀리면 되돌리기 어려운 일이라, 만들기 전에 카드에 빠진 예가 있는지만 본다. 코드는 고치지 않는다.

${base(card)}

## 맡은 것
'바꿀 곳'과 그 값을 같이 쓰는 곳을 읽고, 카드대로 만들면 틀리게 될 실제 경우 가운데 예에 없는 것을 찾는다. 테스트나 메모를 더하라는 말은 적지 않는다.

## 낼 것
\`.orch/card-check.json\`: {"missing": ["지금 → 바뀐 뒤 모양의 예. 많아야 ${MOST.more}개"], "unclear": "카드가 두 가지로 읽혀 결과가 크게 달라질 때만 물음 하나, 아니면 null"}`;
