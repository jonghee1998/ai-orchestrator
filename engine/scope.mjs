// 기준 한 곳. 만들기·검수 지시와 프로그램 확인이 모두 이 파일만 읽는다. 문제가 생기면 규칙을 더하지 않고 여기 문장이나 표의 칸을 고쳐 쓴다.

/**
 * 만든 것이 맞나를 보는 넷. 만드는 AI는 내기 전에, 검수하는 AI는 그 뒤에 같은 것을 같은 방법으로 보고, 돌려보내는 종류도 이 넷이다.
 * 샌 자리가 나오면 지시 글에 문장을 더하지 않고 여기 how를 고쳐 쓴다: 그래야 한쪽만 아는 기준이 안 생긴다.
 */
export const CHECKS = {
  1: { name: "카드의 예가 안 됨", how: "'지금 → 바뀐 뒤'의 예와 '무엇을'의 말에서 카드가 바라는 조건을 모두 뽑아, 하나마다 실제로 들어올 값을 넣어 돌린다. 사실을 말하는 글이면 문장마다 코드나 자료에서 근거를 찾는다." },
  2: { name: "되던 다른 것이 망가짐", how: "바꾸거나 지운 것을 같이 쓰는 다른 곳을 모두 찾아, 옛 코드와 새 코드에 같은 값을 넣어 비교한다. 새로 읽는 칸·표·파일·설정값은 누가 언제 만드는지 따라가, 올리는 순간 아직 없으면 그때까지 전처럼 도는지 본다. '그대로 둘 것'도 본다." },
  3: { name: "돈·삭제·비밀값이 위험함", how: "잘못 나가거나, 지워지거나, 드러날 수 있는지 본다." },
  4: { name: "네 답이 실제와 다름", how: "저장이나 위험한 일인데 카드에는 '아니오'로 적혀 가벼운 길로 왔는지 본다." },
};
export const mark = (k) => "①②③④"[k - 1];
/** 만드는 AI가 돌려 적는 예의 종류(카드의 예도 이 이름으로 적는다). need: 이 답이면 하나는 꼭 있어야 한다. */
export const EXAMPLES = {
  바뀜: { what: "바뀌어야 하는 것. 꼭 그 경계인 값을 넣는다" },
  "없을 때": { what: "값이 없거나, 못 읽거나, 일부만 되거나, 끊긴 뒤 다시 돌 때", need: (a) => a.do },
  그대로: { what: "카드가 전과 같다고 적은 것" },
  "다른 곳": { what: `${mark(2)}에서 찾은, 바꾼 것을 같이 쓰는 파일 하나. 옛 코드와 새 코드에 같은 값을 넣은 결과를 적고, 어긋나면 '바꿀 곳' 밖이어도 고친다. 하나도 없으면 무엇으로 찾았는지`, need: () => true },
};
export const needed = (answers) => Object.keys(EXAMPLES).filter((k) => EXAMPLES[k].need?.(answers));

/** 기준 한 장 (모두가 보는 글). */
export const SHEET = `1. 카드에 적힌 일만, 가장 단순한 방법으로 한다. 카드에 없는 드문 경우는 다루지 않는다.
2. 짜기 전에 카드의 '지금'이 정말 그런지 확인하고, 빈 예를 실제 값으로 채운다. 카드만으로 정할 수 없으면 여쭌다: '지금'이 달라 '바뀐 뒤'도 달라져야 할 때, 두 가지로 읽혀 결과가 크게 달라질 때, 카드에 없는 일이나 못 고치는 곳까지 바꿔야만 될 때. 그 밖에는 실제에 맞춰 만들고 적는다.
3. 새 테스트는 카드의 예마다 하나. 보이는 것만 바꾸면 쓰지 않는다. 메모(.md)는 부탁이 메모일 때만 고친다.
4. 모르면 숫자나 '정상' 대신 '확인하지 못했어요'로 보인다.
5. 만드는 AI는 내기 전에, 검수하는 AI는 그 뒤에 같은 넷을 같은 방법으로 본다. 돌려보내는 까닭도 이 넷뿐이다.
${Object.entries(CHECKS).map(([k, c]) => `   ${mark(k)} ${c.name}: ${c.how}`).join("\n")}
   테스트가 약함, 메모, 이름, 더 좋은 방법은 모두 '참고'로 적고 통과시킨다.`;

/** 네 질문. */
export const QUESTIONS = [
  { key: "see", name: "보이는 것", ask: "글·색·배치·화면에 나오는 숫자가 바뀌나", change: "보이는 것" },
  { key: "do", name: "하는 일", ask: "계산·규칙·버튼·설정값이나, 레슨·설명처럼 사실을 말하는 글이 바뀌나", change: "하는 일" },
  { key: "store", name: "저장된 것", ask: "저장된 것의 모양이 바뀌나", change: "저장된 것의 모양" },
  { key: "risk", name: "되돌리기 어려운 것", ask: "틀리면 되돌리기 어렵거나 틀려도 눈에 안 보이나(돈·주문, 지우기, 로그인, 비밀값, 배포, 투자 판단용 계산)", change: "되돌리기 어려운 것" },
];

/** 네 답 → 거치는 것. '예'가 여럿이면 더한다. 답이 무엇을 뜻하는지는 여기서만 정하고, 쓰는 곳은 이 칸을 본다. */
export function route(a) {
  const judged = !!(a.do || a.store || a.risk);
  return {
    maxTests: (a.risk ? 10 : a.do ? 6 : 0) + (a.store ? 1 : 0),
    review: judged,             // 다른 AI 하나가 코드를 검수
    photo: !!a.see,            // 바뀐 화면을 자동 검사가 찍고, 그 사진으로 여쭙기
    askBefore: !!a.store,       // 만들기 전에 되돌리는 법을 확인받기
    cardCheck: !!a.risk,        // 만들기 전에 다른 AI가 카드에 빠진 예가 있나 봄
    askMerge: !!a.risk,         // 합치기 전에 여쭙기
  };
}

/** 사용자께 여쭙고 가는 일인가. */
export const asks = (r) => r.askBefore || r.askMerge;

/** 카드에 적는 예와 '무엇을'의 항목의 상한(넘으면 나눈다. 13을 넘은 지난 카드 셋은 모두 돌아왔고, 한 번에 통과한 것은 13까지였다), 카드 점검이 더할 수 있는 예. */
export const MOST = { examples: 4, facts: 13, more: 3 };

/** 저장 모양을 바꾸는 파일(이름은 구조 그림에 그대로 나온다). */
export const STORE = { migration: /(^|\/)migrations?\//, schema: /(^|\/)schema\.[a-z]+$/, ".sql": /\.sql$/, ".prisma": /\.prisma$/ };
export const STORE_FILE = new RegExp(Object.values(STORE).map((r) => r.source).join("|"), "i");
/** 프로젝트의 구조 그림. 코드의 규칙을 설명하는 자료라, 코드가 바뀌면 카드에 없어도 따라 바뀐다. */
export const FIGURE_FILE = /^docs\/figure(-source)?\.json$/;
/** AI가 못 고치는 곳. */
export const PROTECTED = [".github/", ".claude/", "scripts/orch/", "engine/"];
/** 일하면서 생기는 임시 파일. 올리지 않는다. */
export const ENGINE_FILE = /^\.(orch|screens)\//;

/** 파일의 종류. 이름을 보고 가리는 것은 여기뿐이다. */
export const MEMO_FILE = /\.md$/i;
export const PYTHON_FILE = /\.py$/;
export const SCREEN_FILE = /\.[jt]sx$/;
/** 모양뿐인 것. */
export const LOOK_FILE = /\.(css|svg|png|webp|ico)$/;
/** 시험이 부르거나 읽을 수 있는 것. */
export const CODE_FILE = /\.(m?[jt]sx?|cjs|py|css|sql)$/;
/** 돌리는 시험. 시험 폴더에 있는 도우미는 시험이 아니라 코드지만, 시험을 써도 되는 일이면 같이 고칠 수 있다(TEST_FILE). */
export const RUN_FILE = /(^|\/)test_[^/]+\.py$|_test\.py$|\.(test|spec)\.(m?[jt]sx?|cjs)$/i;
export const TEST_FILE = new RegExp(`(^|/)tests?(-[\\w]+)?/|\\.(test|spec)\\.[a-z]+$|${RUN_FILE.source}`, "i");
/** 카드의 '바꿀 곳'은 폴더일 수도 있다: '/'로 끝나거나 확장자가 없는 것. 그 안에는 무엇이든 있을 수 있다. */
export const isFolder = (p) => p.endsWith("/") || !/\.[\w-]+$/.test(p);
/** npm 부품을 쓰는 일인가: 파이썬과 글 말고 다른 것을 바꾸나. */
export const needsNpm = (f) => !/^(docs|\.github)\//.test(f) && !PYTHON_FILE.test(f) && !MEMO_FILE.test(f);

/** '바꿀 곳' 밖의 파일. 만들 때 알리는 말과 거를 때 돌려주는 말이 같다. */
export const BEYOND = `꼭 필요하면 extra에 까닭을 적는다(메모 .md와 ${PROTECTED.map((d) => `\`${d}\``).join(", ")}는 그래도 못 고친다)`;
