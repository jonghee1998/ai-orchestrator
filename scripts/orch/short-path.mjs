// 짧은 길 (엔진 2.263.0, 기본 끔): 엔진의 시작과 끝은 그대로 두고 가운데만 건너뛴다. 결정적, AI 호출 없음.
//
// 문제: 계획 하나를 AI 여럿이 나눠 맡으며 저마다 저장소를 처음부터 다시 읽었다(두 단계 계획 28.3분·$5.31에 AI 9번).
// 고침: 단계를 모두 하나로 합쳐 AI 하나가 끝까지 만들고, 독립 검수 한 번과 CI 한 번으로 확인한다.
//   건너뛰는 것: 계획 감사·고치기, 단계 나누기, 경우 표 채우기, 미리 검수.
//   그대로인 것: 승인(orch:go)·취소·일시정지·한도 이어 가기·계획끼리 겹침 차례·경로와 명령 막기·독립 검수·CI·화면 사진 확인·반영.
// 계획 감사가 없으니 검수가 부탁 글에서 요구를 직접 뽑아 맞춰 보고(SHORT_CHECK), 뜻이 정말 갈리면 사용자에게 묻고 멈춘다(asks).
// 표시는 엔진 상태(orch-state)의 short: true이고 시작할 때마다 새로 정한다(plan-review.goesShort). 계획 글에 적혀 있어도 안 믿는다.
// 그 뒤 만들기·고치기·검수 지시는 이 표시만 본다 — 도중에 스위치를 바꿔도 하던 계획은 그대로.
import { onlyOn } from "./test-switches.mjs";

export const shortOn = (e = {}) => onlyOn(e, "ORCH_SHORT");

/**
 * 첫 체: 틀리면 되돌리기 어려운 일을 말과 경로로 거른다. 넓게 잡지만 말로 다 거를 수는 없다 — 뜻으로 보는 둘째 체는 검수다(SHORT_CHECK '위험한 일': 부탁에 적힌 일이어도 합치기 전에 사용자에게 묻는다).
 * 목표·제목은 낱말만 있어도(RISKY), 맥락·작업 설명·완료 기준은 그 일을 '하는' 말일 때만(ACTS) 걸린다. 작업 설명에는 '안 쓰는 import를 지운다', '토큰은 찍지 않는다' 같은
 * 말이 거의 늘 있어(지난 계획 51개 중 지우다 42개, 로그인·권한·토큰·배포 29개) 낱말만 보면 짧은 길로 갈 계획이 남지 않는다. 중단 조건은 '하지 말 일'이라 안 본다.
 */
const MONEY = "주문|매매|매수|매도|체결|거래|결제|송금|입금|출금|잔고|계좌", ACCESS = "로그인|로그아웃|회원|가입|세션|쿠키|토큰|인증|비밀번호|비밀값|권한|보안", SHAPE = "마이그레이션|스키마|schema|데이터베이스|테이블|컬럼|칼럼";
const RISKY = new RegExp(`${MONEY}|${ACCESS}|${SHAPE}|배포|삭제|초기화|(?<![\\w./-])(?:orders?|trad(?:e|ing)|payments?|billing|migrations?|schema|sql|supabase|prisma|database|db|tables?|columns?|o?auth\\w*|log-?(?:in|out)|sign-?(?:in|up|out)|sessions?|cookies?|tokens?|password|secrets?|permissions?|security|deploy\\w*|delete|remove|purge|wipe|truncate|reset)(?![\\w-])`, "i");
const near = (nouns, n, verbs) => `(?:${nouns})[^\\n.]{0,${n}}(?:${verbs})`;
// 동사는 줄기만: '지우는·지운다·지운 뒤·지울·지워'가 다 걸리고 '지우지 않는다'만 뺀다
const WIPE = "삭제(?!하지(?!만)|된)|초기화(?!하지(?!만))|지우(?!지)|지운|지울|지웁|지워(?!지)|비우(?!지)|비운|비울|비워|없애(?!지)|없앤|없앨|제거(?!하지(?!만)|된)|버리(?!지)|버린|버릴|버려";
const CHANGE = "추가(?!하지(?!만))|더하(?!지)|더한|더해|넣(?!지)|빼(?!지)|뺀|뺄|바꾸(?!지)|바꾼|바꿔|바꿀|만들(?!지)|만든|늘리(?!지)|늘린|늘려|줄이(?!지)|줄인|줄여|고치(?!지)|고친|고쳐|옮기(?!지)|옮긴";
const ACTS = new RegExp([
  near(MONEY, 12, `수량|금액|가격|크기|비율|주소|한도|번호|두 번|번 한다|배(?![가-힣])|배로|취소|계산|보내(?!지)|보낸|내는|낸다|한다|${CHANGE}|${WIPE}`),
  near(SHAPE, 14, CHANGE), near("(?<![가-힣])열[을를도]", 8, CHANGE), "마이그레이션", "\\bmigrat(?:e|ions?)\\b",
  "\\b(?:alter|create|drop)\\s+(?:table|index|column|database|schema)\\b", "\\b(?:add|drop)\\s+column\\b", "\\btruncate\\b",
  near("데이터|자료|기록|이력|시세|테이블|행|DB|사용자|계정|파일|백업|저장된 값|로그(?!인|아웃)|메모|댓글|사진|(?:모든|열린|지난|옛) 계획|계획을 (?:모두|전부|다)", 12, WIPE), near("오래된|\\d+일 (?:지난|넘은|된)", 14, WIPE),
  "\\bdelete\\s+from\\b", "\\bdelete(?:Many|All)\\b", "\\.delete\\(\\)", "\\bflush(?:all|db)\\b", "\\b(?:purge|wipe)\\b",
  "\\b(?:delete|remove|drop|clear)\\s+(?:the\\s+)?(?:all|old|stale|expired|every|data|records?|rows?|users?|files?)\\b",
  near(ACCESS, 3, "없이"), near(ACCESS, 12, `부여|허용|보인다|보여|건너뛰(?!지)|건너뛴|끄(?!지)|끈|푼|풀(?!지)|열어|우회|준다|주기|주석 처리|평문|넓히(?!지)|넓힌|${CHANGE}|${WIPE}`),
  "\\b(?:remove|disable|skip|bypass|drop)\\s+(?:the\\s+)?(?:auth\\w*|log-?in|permission|token|session)", "\\bplace\\s+(?:an?\\s+|the\\s+)?orders?\\b",
  near("배포", 10, `배포한다|켜(?!지)|켠|끄(?!지)|끈|돌리(?!지)|돌린|${CHANGE}`), "배포(?:한다|하고|하는|해서)",
].join("|"), "i");
const RISKY_WORDS = new Set("login logout signin signup signout session sessions cookie cookies token tokens jwt csrf acl role roles password passwords permission permissions secret secrets security credential credentials order orders trade trades trading trader broker payment payments billing checkout migration migrations schema schemas sql deploy deploys deployer deployment deployments admin".split(" "));
/** 경로의 낱말: 폴더·점·밑줄·붙임표·숫자와 대소문자가 바뀌는 자리에서 자른다(useAuth.ts → use·auth·ts, oauth2 → oauth). */
const pathWords = (p) => String(p).replace(/OAuth/g, "Oauth").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter(Boolean);
const riskyPath = (p) => pathWords(p).some((w) => RISKY_WORDS.has(w) || (/^auth|auth$/.test(w) && !/^author(?:s|ed|ing|ship)?$/.test(w))) || /(?:^|[/_-])(?:log-in|sign-(?:in|up|out)|log-out)(?=$|[/_.-])/i.test(p);
/** 무엇을 바꾸는지 모를 만큼 넓은 경로. 폴더는 끝에 /나 /**가 있거나 확장자가 없는 것. 글 폴더(docs)와 그림 폴더(public)가 아니면 세 칸 아래 폴더만, 서버·공용 코드 폴더는 통째로 안 된다(그 안에 로그인·권한 파일이 있을 수 있다). */
const SHARED = /^(?:src|app|apps|lib|libs|api|server|backend|control|core|common|shared|utils?|services?|db|scripts|packages|quant|web)$/;
const widePath = (raw, isGlob) => {
  const p = String(raw).trim().replace(/^(?:\.\/)+/, "").replace(/^\.$/, "").replace(/\/{2,}/g, "/").replace(/\/\*\*?$/, "/");
  const parts = p.split("/").filter(Boolean), last = parts.at(-1) ?? "";
  if (!parts.length || isGlob(p)) return true;
  if (!p.endsWith("/") && /\.[\w-]+$/.test(last)) return false;   // 파일 하나
  return !/^(?:docs|public)$/.test(parts[0]) && (parts.length < 3 || SHARED.test(last.toLowerCase()));
};

/** 짧은 길로 가면 안 되는 이유. null이면 짧은 길. unwritable: 구현 AI가 못 고치는 경로인가, isGlob: core.isGlobPath. */
export function shortWhyNot(plan, { riskOf, isGlob, unwritable = () => false } = {}) {
  if (!plan?.steps?.length) return "계획을 읽지 못함";
  if (plan.kind) return "화면 시안";
  for (const s of plan.steps) {
    if (!s.paths?.length) return `스텝 ${s.id}에 바꿀 경로가 없어 위험한 일인지 모름`;
    const bad = s.paths.find(unwritable), wide = s.paths.find((p) => widePath(p, isGlob)), risky = s.paths.find(riskyPath);
    if (bad) return `구현 AI가 고칠 수 없는 경로 ${bad}`;
    if (wide !== undefined) return `경로 '${wide}'가 너무 넓어 위험한 일인지 모름`;
    if (risky) return `위험한 일일 수 있는 경로 ${risky}`;
    const risk = riskOf(s);
    if (risk) return risk;
  }
  const all = [plan.goal, plan.context, ...plan.steps.flatMap((s) => [s.title, s.task, ...s.done_when])].join("\n");
  const hit = RISKY.exec([plan.goal, ...plan.steps.map((s) => s.title)].join("\n")) ?? ACTS.exec(all);
  return hit ? `위험한 일일 수 있는 말 '${hit[0]}'` : null;
}

export const shortText = (n) => `⚡ 짧은 길(엔진 2.263.0): ${n > 1 ? `단계 ${n}개를 하나로 합쳐 ` : ""}AI 하나가 끝까지 만들고, 독립 검수 한 번과 CI 한 번으로 확인합니다. 계획 감사와 미리 검수는 하지 않습니다.`;

/** 만들기·고치기 지시의 일하는 방법(보통 작업 규칙 대신). shell·tools: 보통 지시와 같은 문장. */
export const shortRules = (step, { shell, tools, wording = "" }) => [
  "## 일하는 방법 (짧은 길, 엔진 2.263.0 — 이것이 전부다)",
  "1. 필요한 곳을 한꺼번에 읽는다(여러 Read·Grep을 한 번에). 긴 파일(400줄 넘음)은 통째로 읽지 말고 Grep으로 자리를 찾아 그 둘레만(offset·limit) 읽는다. 본 것을 다시 열지 않고, 명령 출력은 필요한 줄만 뽑는다(읽은 글은 끝까지 매번 다시 값이 든다). 지시가 본보기로 든 파일부터.",
  "2. 부탁 자체에 빠진 경우가 있는지 먼저 따진다: 빈 값·이상한 값·읽기 실패, 범위 밖, 순서, 경계. 읽지 못한 값이나 모르는 상태가 정상처럼 보이거나, 자료·대상이 조용히 빠지는 곳은 드러나는 쪽으로 정한다.",
  "3. 코드와 테스트를 같이 쓴다. 따져 본 경우마다 지키는 테스트가 있게, 비슷한 경우는 표 하나로 묶어 짧게 쓴다. 가장 중요한 테스트 하나만 코드를 잠깐 틀리게 바꿔 실패하는지 본다. 확인용 스크립트나 임시 파일은 만들지 않고, 명령은 짧게 쓴다(쓰는 글이 곧 시간이다).",
  "4. 바꾼 코드의 테스트만 돌리다가, 끝내기 전에 완료 기준에 적힌 테스트 명령을 한 번 돌린다. 저장소 전체 `npm test`는 돌리지 않는다(CI가 같은 커밋에서 돌린다).",
  "5. 처음 보는 검수자처럼 `git diff`와 완료 기준을 맞춰 보고 틀린 것을 고친다. 고쳐 쓴 함수는 옛 코드와 견줘 부탁하지 않은 동작(값이 없거나 실패할 때 남는 것 포함)이 달라지지 않았는지 본다. 이번 변경으로 틀린 말이 된 문서·주석·화면 글이 다른 곳에 남았는지 grep으로 찾는다.",
  "6. `.orch/SUMMARY.md`를 쓴다: `## 변경 요약`(3~5줄), `## 부탁 대조`(부탁 글의 요구를 하나도 빠짐없이 한 줄씩: 요구 — 지키는 코드 위치 — 지키는 테스트. '그대로 둔다'·'하지 않는다'도 요구다), `## 부탁과 다르게 정한 것`(없으면 없음, 있으면 이유), `## 완료 기준 확인`(항목별 ✅/❌와 근거). 전체 2,000자 안. 못 끝내면 `.orch/BLOCKED.md`에 이유와 사람이 정할 것을 적고 멈춘다.",
  "## 규칙",
  `- 바꿔도 되는 곳: ${(step.paths ?? []).map((p) => `\`${p}\``).join(", ") || "작업 설명에 적힌 곳"}와 그 변경에 꼭 따라오는 문서·테스트. \`.github/\`·\`scripts/orch/\`·\`.claude/\`는 고치지 않는다. 커밋·푸시·브랜치·PR은 엔진이 한다. 지울 파일은 \`git rm <경로>\`.`,
  shell, tools, wording,
].filter(Boolean);

/** 2.266.0: 알아보고도 '참고'로만 적고 넘긴 것을 막는다(12-25 다시 보기: 놓친 옛 지적 여럿이 참고에는 있었다). */
const NOT_MINOR = `- **작은 일로 넘기지 않기:** '참고:'로 적기 전에 하나씩 묻는다. 실제로 들어올 수 있는 입력에서 사용자가 틀린 값이나 사실과 다른 글을 보게 되는가? 실패했거나 모르는 상태가 정상처럼 보이는가? 하나라도 그렇고 이번 변경이 만든 것이면 참고가 아니라 findings에 적고 FAIL이다.
- **글의 모양만으로 돌려보내지 않기(2.268.0):** 문서·주석의 줄 순서, 표에서의 자리, 띄어쓰기, 말투처럼 읽는 사람이 틀린 사실을 믿게 되지 않는 것은 findings가 아니라 참고다. 부탁이나 저장소의 규칙(화면·문서 문구 규칙 포함)이 그 모양을 분명히 정했거나, 테스트가 그것 때문에 떨어지면 findings다.`;
/** 검수 지시에 더하는 말: 계획 감사가 없어 부탁과 결과가 맞는지는 이 검수가 마지막으로 본다. */
export const SHORT_CHECK = `## 부탁 대조 (이 검수에서 가장 먼저, 위 규칙보다 우선)
계획 검수가 따로 없으니 부탁과 결과가 맞는지는 이 검수가 마지막으로 본다.
1. 커밋 메시지와 만든 AI의 표를 읽기 전에, 위 목표·작업 설명·완료 기준에서 요구를 하나씩 직접 뽑는다(이름·숫자·문구, '그대로 둔다', '하지 않는다'까지).
2. 요구마다 지키는 코드 줄을 찾는다. 테스트 통과나 만든 AI의 ✅는 근거가 아니다. 이번에 바뀌거나 지워진 테스트의 기대값이 부탁과 같은지, 문서와 코드가 같은지도 본다. 고쳐 쓴 코드는 옛 코드(git show 시작커밋:파일)와 나란히 놓고, 부탁이 바꾸라고 하지 않은 동작이 달라졌는지 본다. 값이 없을 때·실패할 때·마지막 시도가 실패했을 때 무엇이 남고 무엇을 보여 주는지까지. 새 테스트가 그 차이를 맞다고 못박아 두었어도 근거가 아니다.
3. 그다음 만든 AI의 '부탁 대조' 표와 견준다. 표에 없는 요구, 표와 다른 코드가 있으면 적는다.
### 판정
- FAIL: 부탁한 것이 빠졌거나 다르게 됐거나, 부탁에 없는 동작이 바뀌었거나, 자료·대상·오류가 조용히 버려져 화면·결과에서 정상처럼 보인다(실제로 들어올 수 있는 입력일 때). 이미 있는 테스트가 까닭 없이 지워지거나 약해진 것도. 부탁에 없는데 아래 위험한 일이 바뀐 것은 작아 보여도 FAIL이다.
- PASS + asks: 부탁 글이 두 가지로 읽히고, **흔한 입력에서 사용자가 보는 결과가 달라지며**, 저장소나 부탁의 다른 말로도 어느 쪽인지 정할 수 없을 때만. "asks"에 사용자가 바로 고를 수 있는 물음 하나를 쉬운 말로, 두 경우의 결과 예와 함께 적고, 끝에 '지금은 ○○로 만들었습니다'라고 지금 코드가 어느 쪽인지 밝힌다.
- 드문 입력, 말투·이름·모양 차이, 한쪽이 더 자연스러운 해석, 부탁이 분명히 시킨 것은 asks가 아니다. summary 끝에 '참고:'로만 적는다.
${NOT_MINOR}
### 위험한 일 (asks와 따로, 판정과도 따로)
이 길에는 원래 로그인·권한 검사, 실제 주문·돈, 저장된 자료 지우기, DB 모양, 배포 방법을 **실제로 바꾸는** 일이 오지 않는다. 계획의 말만 보고 거르므로 샐 수 있어, 여기서 뜻으로 한 번 더 본다. 그런 변경이 들어 있으면 "danger"에 무엇이 어떻게 바뀌는지 쉬운 말로 한 줄씩 적는다. **부탁이 분명히 시킨 일이어도, 앞에서 사용자가 다른 물음에 답했어도 적는다.** 그런 말이 화면 글이나 이름에만 나오면 적지 않는다.
결과 JSON에 "asks":["…"]와 "danger":["…"]를 더한다(없으면 빈 배열).`;

/**
 * 두 번째 검수(2.266.0): 부탁을 모르는 채 본다. 첫 검수와 동시에 돌고, 지적은 하나로 모아 한 번에 고친다. 고친 뒤 다시 볼 때는 첫 검수만 한다.
 * 2.267.0: '옛 코드와 새 코드만 견주기'에서 '겹치는 조건을 표로 다 돌려 보고, 같은 판단을 하는 다른 길을 찾기'로 바꿨다(옛 코드에도 같은 조합을 넣어 본다).
 * 계기(12-25): 예전에 정식 검수가 찾은 지적 22개를 다시 보니 둘(부탁 대조 + 옛 코드 견주기)이 12개를 막았고, 놓친 10개는 거의 모두 조건 둘이 겹칠 때(쓸 AI가 하나도 없음, 읽기 실패)나 같은 값을 쓰는 다른 길에서 났다.
 */
export const COMPARE = (base) => `너는 독립 검수자다. 방금 들어온 변경 하나에서, 부탁 글을 모르는 채로 **조건이 겹칠 때**와 **같은 판단을 하는 다른 길**을 본다. 부탁과 결과가 맞는지는 다른 검수자가 지금 따로 보고 있으니 하지 않는다. 코드는 고치지 않는다. \`.orch/\` 안에만 쓴다.

## 방법
0. 필요한 곳을 한꺼번에 읽는다(여러 명령을 한 번에). \`npm test\`나 테스트 파일은 돌리지 않는다. 확인은 \`.orch/check-2.mjs\` 하나로 실제 함수를 불러서만 한다.
1. \`git diff ${base}...HEAD\`에서 이번에 바뀌거나 새로 생긴 **판단**(할까 말까, 어느 쪽, 된 것인가)을 모두 적는다. 커밋 메시지와 새 테스트는 만든 사람의 주장이라 근거가 아니다.
2. **조합 표:** 판단마다 그 답을 바꾸는 것을 모두 찾는다. 설정과 스위치, 있음/없음, 한도나 멈춤, 읽기 실패, 목록이 비었음/일부만 옴/한 쪽만 읽음, 앞에 한 번 했음, 같은 것이 다시 옴, 규칙의 예외 칸. 이 판단이 쓰지 **않는** 것도 넣는다(이 값을 만드는 쪽이나 옆 판단은 보는데 여기서는 안 보는 것이 가장 잘 빠진다). \`.orch/check-2.mjs\`에서 그 조합을 빠짐없이 돌려 답을 표로 찍고, 줄마다 "그다음 단계에서 실제로 무엇이 일어나는가"를 따져 말이 안 되는 줄을 찾는다: 할 수 있는 것이 하나도 없는데 진행함, 실패했는데 됨으로 남음, 모르는데 정상으로 침, 예외인데 센 것, 같은 것인데 다르게 침. 같은 조합을 옛 코드(\`git show ${base}:파일\`)에도 넣어 나빠진 줄을 찾는다. 처음에는 되다가 그 뒤로 계속 실패하면 옛 값이 지금 값처럼 남는지도 본다.
3. **다른 길:** 같은 판단을 하거나 같은 값을 쓰고 읽는 자리를 저장소 전체에서 찾는다(함수 이름만이 아니라 같은 파일·라벨·필드·글자를 쓰는 곳, 워크플로, 명령줄 옵션, 비슷한 이름의 짝 파일). 이번 변경이 한 곳에만 들어가 길마다 답이 달라졌는가. 같은 입력을 두 길에 넣어 견준다. 이번에 바뀐 설명·기록 글이 실제 코드와 다르거나, 상관없는 글자가 바뀐 곳도 적는다.
4. 찾은 것을 다 적은 뒤 맨 마지막에만 \`.orch/request.md\`(부탁 글, 있으면 사용자의 답도)를 읽는다. 부탁이나 사용자의 답이 그 결과를 **분명히** 시킨 것만 뺀다. 부탁이 두 가지로 읽히고 답도 없으면 빼지 않는다.

## 판정
- findings(하나라도 있으면 FAIL): 실제로 있을 수 있는 조합이나 길에서 사람이 보는 것, 저장되는 것, 다음에 하는 일이 틀린다. 실행해 봤거나 코드 줄로 확실한 것만. 어떤 조합에서 무엇이 나오고 무엇이 나와야 하는지 적는다.
- 참고(summary 끝에 '참고:'로 한 줄씩, FAIL 아님): 실제로는 생기지 않는 조합, 테스트가 더 있으면 좋겠다는 것, 결과가 같은 정리, 이 변경과 상관없이 전부터 있던 문제.
- 문제를 하나 찾았다고 멈추지 않는다. 적어 둔 판단을 끝까지 본다.
${NOT_MINOR}`;

/** 사용자의 답. 그 뒤의 고치기·다시 만들기·검수 지시에 모두 들어간다. */
export const saidBlock = (said) => `## 사용자의 답 (부탁 글과 다르면 이 답이 맞고, 답끼리 다르면 아래에 있는 나중 답이 맞다. 같은 것을 asks로 다시 묻지 않는다)\n${said}`;
export const askText = (asks) => `부탁이 두 가지로 읽혀 확인이 필요합니다. 코드는 검수와 CI를 통과했습니다.\n${asks.map((a) => `- ${a}`).join("\n")}\n\n지금대로 좋으면 그냥 이어 가면 되고, 바꾸려면 이 Issue에 어느 쪽인지 댓글로 적은 뒤 이어 가면 그대로 고칩니다.`;
/** 물음과 답을 앞의 것 뒤에 붙인다(2.266.0). 길면 오래된 것부터 잘라 새 답이 남게. */
export const addSaid = (before, asked, said) => [before, `물음: ${String(asked ?? "").slice(0, 1200)}\n\n답: ${String(said).slice(0, 3000)}`].filter(Boolean).join("\n\n").slice(-9000);
/** 위험한 일의 물음에 단 댓글로 고칠 것이 없었을 때(2.266.0): "네, 넣어 주세요"일 수도 "넣지 마세요"일 수도 있어 다시 묻는다. */
export const DANGER_AGAIN = "댓글을 고칠 내용으로 읽었는데 바꿀 것이 없었습니다. 코드는 그대로이고 아직 합치지 않았습니다.\n\n이대로 넣으려면 댓글 없이 `orch:go`만 붙여 주세요. 넣지 않으려면 `orch:cancel`을 붙여 주세요.";
export const dangerText = (danger) => `되돌리기 어려운 일이 들어 있어 합치기 전에 확인이 필요합니다. 코드는 검수와 CI를 통과했습니다.\n${danger.map((a) => `- ${a}`).join("\n")}\n\n이대로 넣어도 되면 그냥 이어 가면 되고, 넣지 않으려면 \`orch:cancel\`을 붙여 주세요. 고쳐서 넣으려면 어떻게 고칠지 이 Issue에 댓글로 적은 뒤 이어 가면 그대로 고치고 다시 봅니다.`;
/** 멈춘 뒤 소유자가 단 댓글(엔진 글·표시 글은 뺌). 없으면 "". */
export const askAnswer = (comments, { owner, since, logMark }) => (comments ?? [])
  .filter((c) => c.user?.login === owner && Date.parse(c.created_at) >= Date.parse(since) && !String(c.body).startsWith(logMark) && !/^\s*<!--/.test(String(c.body)))
  .map((c) => String(c.body).trim()).filter(Boolean).join("\n\n");
