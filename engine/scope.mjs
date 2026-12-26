// 기준 한 곳. 만들기·검수 지시와 프로그램 확인이 모두 이 파일만 읽는다. 문제가 생기면 규칙을 더하지 않고 여기 문장이나 표의 칸을 고쳐 쓴다.

/** 기준 한 장 (모두가 보는 글). */
export const SHEET = `1. 카드에 적힌 것만 바꾼다. 더 필요하면 '더 필요한 것'에 한 줄 적는다.
2. 짜기 전에 카드의 '지금'이 정말 그런지 확인하고, 빈 예를 실제 값으로 채운다. 카드와 달라 '바뀐 뒤'가 달라져야 하면 멈추고 알린다. 그렇지 않으면 실제에 맞춰 만들고 적는다.
3. 새 테스트는 카드의 예마다 하나. 보이는 것만 바꾸면 쓰지 않는다. 메모(.md)는 부탁이 메모일 때만 고친다.
4. 모르면 숫자나 '정상' 대신 '확인하지 못했어요'로 보인다. 카드에 없는 드문 경우는 다루지 않는다.
5. 내기 전에 카드의 예를 돌려 넣은 값과 나온 결과를 적는다. 사실을 말하는 글이면 문장마다 근거 자리를 적는다.
6. 검수는 하나만 본다: 원하는 조건이 코드에서 실제로 되는가. 돌려보내는 까닭은 넷뿐이다.
   ① 실제로 들어오는 값에서 카드의 예가 안 된다 ② 되던 다른 것이 망가졌다 ③ 돈·삭제·비밀값이 위험하다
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
    same: !a.see && !judged,
    askBefore: !!a.store,       // 만들기 전에 되돌리는 법을 확인받기
    cardCheck: !!a.risk,        // 만들기 전에 다른 AI가 카드에 빠진 예가 있나 봄
    askMerge: !!a.risk,         // 합치기 전에 여쭙기
  };
}
/** 이번에 낸 것을 볼 검수들. AI가 새로 손댄 것은 반드시 다시 본다(이미 본 것을 새 main에 그대로 얹기만 했으면 untouched). */
export const reviewersOf = ({ answers, round, untouched }) => untouched || !route(answers).reviewers ? [] : round > 1 ? [1] : [1, 2];

export const REASONS = { 1: "카드의 예가 안 됨", 2: "되던 다른 것이 망가짐", 3: "돈·삭제·비밀값이 위험함", 4: "네 답이 실제와 다름" };

/** 저장 모양을 바꾸는 파일. */
export const STORE_FILE = /(^|\/)migrations?\/|(^|\/)schema\.[a-z]+$|\.(sql|prisma)$/i;
/** AI가 못 고치는 곳. */
export const PROTECTED = [/^\.github\//, /^\.claude\//, /^scripts\/orch\//, /^engine\//];
export const TEST_FILE = /(^|\/)tests?(-[\w]+)?\/|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.py$/i;
export const MEMO_FILE = /\.md$/i;
/** 일하면서 생기는 임시 파일. 올리지 않는다. */
export const ENGINE_FILE = /^\.(orch|screens)\//;

/** 늘지 않게 막는 상한(engine/test/size.test.mjs가 지킨다). */
export const LIMITS = { sheetChars: 1500, engineLines: 5500 };
/** 되돌아오기를 이만큼 되풀이해도 안 되면 사용자에게 여쭌다. */
export const MAX_ROUNDS = 3;
export const MODEL = "claude-opus-5-6";
