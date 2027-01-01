// 기준 한 곳. 만들기·검수 지시와 프로그램 확인이 모두 이 파일만 읽는다. 문제가 생기면 규칙을 더하지 않고 여기 문장이나 표의 칸을 고쳐 쓴다.

/** 기준 한 장 (모두가 보는 글). */
export const SHEET = `1. 카드에 적힌 것만 바꾼다. 더 필요하면 '더 필요한 것'에 한 줄 적는다.
2. 짜기 전에 카드의 '지금'이 정말 그런지 확인하고, 빈 예를 실제 값으로 채운다. 카드와 달라 '바뀐 뒤'가 달라져야 하면 멈추고 알린다. 그렇지 않으면 실제에 맞춰 만들고 적는다. 새 코드가 읽는 칸·표·파일·설정값이 올리는 순간 이미 있는지도 본다. 나중에 생기는 것이면 그때까지 전처럼 돌게 만든다.
3. 새 테스트는 카드의 예마다 하나. 보이는 것만 바꾸면 쓰지 않는다. 메모(.md)는 부탁이 메모일 때만 고친다.
4. 모르면 숫자나 '정상' 대신 '확인하지 못했어요'로 보인다. 카드에 없는 드문 경우는 다루지 않는다.
5. 내기 전에 카드의 예와 '무엇을'에 적힌 조건을 하나씩 돌려 넣은 값과 나온 결과를 적는다. 사실을 말하는 글이면 문장마다 근거 자리를 적는다.
6. 검수는 하나만 본다: 원하는 조건이 코드에서 실제로 되는가. 돌려보내는 까닭은 넷뿐이다.
   ① 실제로 들어오는 값에서 카드의 예나 조건이 안 된다 ② 되던 다른 것이 망가졌다 ③ 돈·삭제·비밀값이 위험하다
   ④ 네 답이 실제와 달라, 저장이나 위험한 일인데 가벼운 길로 왔다
   테스트가 약함, 메모, 이름, 더 좋은 방법은 모두 '참고'로 적고 통과시킨다.`;

/** 네 질문. */
export const QUESTIONS = [
  { key: "see", name: "보이는 것", ask: "글·색·배치·화면에 나오는 숫자가 바뀌나" },
  { key: "do", name: "하는 일", ask: "계산·규칙·버튼·설정값이나, 레슨·설명처럼 사실을 말하는 글이 바뀌나" },
  { key: "store", name: "저장된 것", ask: "저장된 것의 모양이 바뀌나" },
  { key: "risk", name: "되돌리기 어려운 것", ask: "틀리면 되돌리기 어렵거나 틀려도 눈에 안 보이나(돈·주문, 지우기, 로그인, 비밀값, 배포, 투자 판단용 계산)" },
];

/** 네 답 → 거치는 것. '예'가 여럿이면 더한다. */
export function route(a) {
  const judged = !!(a.do || a.store || a.risk);
  return {
    maxTests: (a.risk ? 10 : a.do ? 6 : 0) + (a.store ? 1 : 0),
    review: judged,             // 다른 AI 하나가 코드를 검수
    photo: !!a.see,
    askBefore: !!a.store,       // 만들기 전에 되돌리는 법을 확인받기
    cardCheck: !!a.risk,        // 만들기 전에 다른 AI가 카드에 빠진 예가 있나 봄
    askMerge: !!a.risk,         // 합치기 전에 여쭙기
  };
}
/**
 * 지금 낸 것을 검수해야 하나. 정하는 곳은 여기뿐이고, 부를 때마다 카드의 상태에서 다시 셈한다.
 * checked: 이 카드를 한 번 끝까지 검수했나. untouched: 그 뒤로 AI가 손대지 않고 새 main에 얹기만 했나.
 */
export const needsReview = ({ answers, checked, untouched }) => route(answers).review && !(checked && untouched);

/** 검수가 보는 것. 누가 몇 개로 나눠 보나는 switches.mjs의 REVIEWS. */
export const LOOKS = {
  works: "카드가 바라는 조건을 예와 '무엇을'의 말에서 스스로 모두 뽑아 정말 되는지 본다. 하나마다 실제로 들어올 값을 직접 넣어 돌려 보고, 만든 AI의 목록에 빠진 것부터 본다. 사실을 말하는 글이면 문장마다 코드나 자료와 맞는지 본다.",
  broke: "되던 것이 망가졌는지 본다. 전에 안 읽던 칸·표·파일·설정값을 읽기 시작했으면, 누가 언제 만드는지 따라가 올리는 순간 운영에 이미 있는지 본다(만드는 파일이 저장소에 있다는 것만으로는 모른다). 바뀐 값·규칙·저장된 것을 같이 쓰는 다른 곳을 모두 찾아, 옛 코드와 새 코드에 같은 값을 넣어 견준다. '그대로 둘 것'이 지켜졌는지, 돈·삭제·비밀값과 네 답이 맞는지도 본다.",
};
export const REASONS = { 1: "카드의 예가 안 됨", 2: "되던 다른 것이 망가짐", 3: "돈·삭제·비밀값이 위험함", 4: "네 답이 실제와 다름" };

/** 카드에 적는 예의 상한과, 카드 점검이 더할 수 있는 예. */
export const MOST = { examples: 4, more: 3 };

/** 저장 모양을 바꾸는 파일(이름은 구조 그림에 그대로 나온다). */
export const STORE = { migration: /(^|\/)migrations?\//, schema: /(^|\/)schema\.[a-z]+$/, ".sql": /\.sql$/, ".prisma": /\.prisma$/ };
export const STORE_FILE = new RegExp(Object.values(STORE).map((r) => r.source).join("|"), "i");
/** 프로젝트의 구조 그림. 코드의 규칙을 설명하는 자료라, 코드가 바뀌면 카드에 없어도 따라 바뀐다. */
export const FIGURE_FILE = /^docs\/figure(-source)?\.json$/;
/** AI가 못 고치는 곳. */
export const PROTECTED = [/^\.github\//, /^\.claude\//, /^scripts\/orch\//, /^engine\//];
export const TEST_FILE = /(^|\/)tests?(-[\w]+)?\/|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.py$/i;
export const MEMO_FILE = /\.md$/i;
/** 일하면서 생기는 임시 파일. 올리지 않는다. */
export const ENGINE_FILE = /^\.(orch|screens)\//;

/** 늘지 않게 막는 상한(engine/test/size.test.mjs가 지킨다). */
export const LIMITS = { sheetChars: 1500, engineLines: 5500 };
