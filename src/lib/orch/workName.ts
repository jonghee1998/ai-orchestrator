// 화면에 보여 주는 작업 이름. 순수 함수만 둔다(화면과 서버가 같이 씀).
// 차례: 계획 JSON 맨 위 "plain"(쉬운 설명 한 문장) → Issue 제목 → goal.

/** plain 최대 글자 수. 넘으면 자르지 않고 쓰지 않는다(자르면 이름이 다시 '…'로 끝난다). */
const PLAIN_MAX = 200;

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/** 계획의 쉬운 설명. 글자가 아니거나, 비었거나, 200자를 넘으면 null. */
export function plainOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = tidy(v);
  return s && [...s].length <= PLAIN_MAX ? s : null;
}

/** 머리표('[plan]'·'[idea]'·'[orch]') 하나를 뺀 Issue 제목. 비었거나 엔진이 줄인 제목(plan-next.mjs shortTitle, '…'로 끝남)이면 null. */
export function issueName(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const s = tidy(tidy(title).replace(/^\[(plan|idea|orch)\]/, ""));
  return s && !/(…|\.\.\.)$/.test(s) ? s : null;
}

export function workName({ plain, title, goal }: { plain?: unknown; title?: unknown; goal: string }): string {
  return plainOf(plain) ?? issueName(title) ?? goal;
}

/** 계획 밖 AI 작업의 이름: 실행 이름에 한글이 있으면 실행 이름, 없으면('plan-next' 등) 활동. */
export function jobName(title: string, activity: string): string {
  const s = issueName(title);
  return s && /\p{Script=Hangul}/u.test(s) ? s : activity;
}
