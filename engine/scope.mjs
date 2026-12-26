// 기준 한 곳. 만들기·검수 지시와 프로그램 확인이 모두 이 파일만 읽는다. 문제가 생기면 규칙을 더하지 않고 여기 문장이나 표의 칸을 고쳐 쓴다.

/** 기준 한 장 (모두가 보는 글). */
export const SHEET = `1. 카드에 적힌 것만 바꾼다. 더 필요하면 '더 필요한 것'에 한 줄 적는다.
2. 카드와 카드가 가리킨 문서는 '무엇을'에 적힌 목적을 이루는 방법이다. 짜기 전에 판단하거나 사실을 말하는 문장마다 실제 값을 하나씩 넣어 본다: 지금 정말 그런가, 그 값을 그때 알 수 있는가, 나온 결과가 목적에 맞는가. 목적에 안 맞거나 '바뀐 뒤'가 달라져야 하면 고쳐 쓰지 말고 멈추고 알린다. 그 밖에 다른 것은 실제에 맞춰 만들고 적는다.
3. 새 테스트는 카드의 예마다 하나. 보이는 것만 바꾸면 쓰지 않는다. 메모(.md)는 부탁이 메모일 때만 고친다.
4. 모르면 숫자나 '정상' 대신 '확인하지 못했어요'로 보인다. 카드에 없는 드문 경우는 다루지 않는다.
5. 내기 전에 카드의 예를 돌려 넣은 값과 나온 결과를 적는다. 사실을 말하는 글이면 문장마다 근거 자리를 적는다.
6. 검수는 하나만 본다: 원하는 조건이 코드에서 실제로 되는가. 돌려보내는 까닭은 넷뿐이다.
   ① 실제로 들어오는 값에서 카드의 예나, '무엇을'에 글로 적힌 목적이 안 된다 ② 되던 다른 것이 망가졌다 ③ 돈·삭제·비밀값이 위험하다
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
    reviewers: judged ? 2 : 0,
    photo: !!a.see,
    askBefore: !!a.store,       // 만들기 전에 되돌리는 법을 확인받기
    cardCheck: !!a.risk,        // 만들기 전에 다른 AI가 카드에 빠진 예가 있나 봄
    askMerge: !!a.risk,         // 합치기 전에 여쭙기
  };
}
/**
 * 지금 낸 것을 보아야 할 검수들. 정하는 곳은 여기뿐이고, 부를 때마다 카드의 상태에서 다시 셈한다.
 * checked: 두 검수가 이 카드를 한 번 끝까지 봤나. untouched: 그 뒤로 AI가 손대지 않고 새 main에 얹기만 했나.
 */
export const reviewersOf = ({ answers, checked, untouched }) => (!route(answers).reviewers ? [] : !checked ? [1, 2] : untouched ? [] : [1]);

export const REASONS = { 1: "원하는 조건이 안 됨", 2: "되던 다른 것이 망가짐", 3: "돈·삭제·비밀값이 위험함", 4: "네 답이 실제와 다름" };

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
