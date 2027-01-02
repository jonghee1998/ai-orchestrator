// 상황판 '구조' 탭의 그림. 내용은 여기 한 곳이고, 숫자·이름·거치는 단계는 다시 적지 않고 엔진 값에서 끼워 넣는다.
// 엔진에 생기거나 없어진 것이 그림과 어긋나면 figure()가 멈추어 시험과 내보내기(release.sh)가 실패한다.
//   node figure.mjs    화면이 읽을 자료(JSON)
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { HEADS } from "./card.mjs";
import { JOB, MODES, PRECHECK, SAVE } from "./claude.mjs";
import { EFFORT, LOGIN_DAYS } from "./codex.mjs";
import { LOST_MS } from "./desk.mjs";
import { PRICE } from "./meter.mjs";
import { BIG, CI_WAIT, STUCK, WHERES } from "./next.mjs";
import { KEEP, SHOW } from "./photos.mjs";
import { CHECKS, EXAMPLES, MOST, QUESTIONS, STORE, needed as must, route } from "./scope.mjs";
import { SHIP_LOST } from "./runs.mjs";
import { RULES } from "./secrets.mjs";
import { NEED } from "./shots.mjs";
import { ASKS } from "./state.mjs";
import { REVIEWS, SEATS, company, isClaude, nameOf, usable } from "./switches.mjs";
import { MINUTES } from "./tests.mjs";
import { CAP } from "./week.mjs";

const time = (m) => [m >= 60 && `${Math.floor(m / 60)}시간`, m % 60 && `${m % 60}분`].filter(Boolean).join(" ");
const times = (n) => ["", "한", "두", "세", "네", "다섯"][n] ?? n, many = (n) => ["", "하나", "둘", "셋", "넷", "다섯"][n] ?? `${n}가지`;
/** 엔진에 있는 것과 그림이 설명하는 것이 꼭 같아야 한다. */
export function match(what, engine, told) {
  const only = (a, b) => [...new Set(a)].filter((x) => !b.includes(x)), lack = only(engine, told), old = only(told, engine);
  if (lack.length || old.length) throw new Error(`구조 그림(engine/figure.mjs)이 엔진과 달라요. ${what}: ${[lack.length && `그림에 설명이 없음 ${lack.join(", ")}`, old.length && `엔진에 없는데 그림에 남음 ${old.join(", ")}`].filter(Boolean).join(" / ")}`);
}

/** 그림에 값을 쓰지 않는 엔진 값과 그 까닭. 엔진에 대문자 이름의 값이 새로 생기면 위에서 가져다 설명하거나 여기에 까닭을 적어야 한다. */
const QUIET = {
  "단계 설명에 말로 적음": ["SHEET", "ACTS", "LOOK", "OUTSIDE", "TEST_FILE", "MEMO_FILE", "PYTHON_FILE", "SCREEN_FILE", "LOOK_FILE", "CODE_FILE", "RUN_FILE", "STORE_FILE", "FIGURE_FILE", "COMMAND_MS", "RUN", "SWITCH", "SHUT", "SAID", "ENDS", "KEY", "BEYOND", "GO", "GUIDE"],
  "보안: 무엇을 어떤 모양으로 거르는지 알리면 피해 가기 쉬움": ["PROTECTED", "SKIP", "HASH", "ADDED", "PASS", "READ", "AUTH"],
  "프로그램끼리 쓰는 이름과 모양이라 볼 것이 없음": ["LABEL", "PHASES", "TURN", "BOT", "MARK", "RE", "WORKFLOW", "BRANCH", "HUB", "API", "OUT", "HOME", "LOCKED", "BIN", "STARTED", "OK", "ENGINE_FILE", "TESTS", "KINDS", "ONE_THREAD", "PNG_MAGIC", "CHANNELS", "SOURCE", "MADE", "NUMBER", "NAMED", "UNNAMED"],
  "잘못 읽은 값을 거르는 상한이라 평소에는 닿지 않음": ["WEEK", "AHEAD", "MAX", "MAX_PIXELS", "UNSEEN", "ROOM", "LAST"],
  "SEATS와 usable()로 이미 나옴": ["MODELS", "NEXT"],
};
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
/** 코드에 적힌 대문자 이름의 값. */
const named = (code) => code.split("\n").filter((l) => /^(export )?const /.test(l)).flatMap((l) => [...l.matchAll(/(?:^(?:export )?const |, )([A-Z][A-Z_]+) = /g)].map((m) => m[1]));
function matchValues() {
  const mine = read("figure.mjs"), used = [...mine.matchAll(/^import \{(.+)\} from "\.\//gm)].flatMap((m) => m[1].match(/\b[A-Z][A-Z_]+\b/g) ?? []).filter((x) => mine.split(new RegExp(`\\b${x}\\b`)).length > 2);
  const files = fs.readdirSync(new URL(".", import.meta.url)).filter((f) => f.endsWith(".mjs") && f !== "figure.mjs");
  match("엔진 값", files.flatMap((f) => named(read(f))), [...used, ...Object.values(QUIET).flat()]);
}
/** 놓친 작업을 찾는 간격(분). */
const patrol = () => Number(/cron: "\*\/(\d+) /.exec(read("caller/orch.yml"))[1]);

/** 변경 유형 = 카드의 네 질문. */
const TYPES = {
  see: { name: "화면", sub: "글·색·배치", ask: "사용자가 보는 화면이 달라지는가",
    yes: ["글, 색, 배치 변경", "화면에 나오는 숫자 변경", "예: 버튼 색, 문구, 목록 순서"],
    no: ["코드 정리처럼 화면이 그대로인 변경"],
    auto: "AI가 '화면은 안 바뀜'이라고 적었는데 실제로 화면이 바뀌면, 프로그램이 전후 사진을 비교해 알아채고 병합 전에 사용자에게 확인을 요청" },
  do: { name: "동작", sub: "계산·규칙", ask: "계산·조건·규칙 같은 로직 코드를 새로 만들거나 고치는가",
    yes: ["계산식, 조건, 규칙 변경", "버튼을 누르면 하는 일, 설정값 변경", "틀리면 안 되는 설명 글 변경 (레슨, 도움말)", "예: 합계 계산, 알림 조건, 저장 버튼 동작"],
    no: ["버튼 색이나 위치만 바꾸는 변경"],
    tests: (n) => `바뀐 동작을 확인하는 새 테스트 최대 ${n}개 추가`,
    auto: "'화면만 바뀜'이라고 적었는데 로직 코드도 바뀌면, 프로그램이 동작 변경으로 바꾸고 AI 검수를 추가" },
  store: { name: "저장", sub: "데이터 구조", ask: "데이터를 저장하는 틀(구조)이 달라지는가",
    yes: ["표(테이블)나 항목 추가, 삭제, 이름 변경", "저장 형식 변경", "예: 회원 표에 '생일' 칸 추가, 날짜 저장 형식 변경"],
    no: ["틀은 그대로 두고 값만 넣거나 고치는 변경"],
    tests: (n) => `새 테스트 ${n}개 추가`,
    auto: `저장 변경을 빠뜨려도 데이터 구조 파일(${Object.keys(STORE).join(", ")})이 바뀌면, 프로그램이 작업을 멈추고 사용자에게 질문` },
  risk: { name: "위험", sub: "돈·삭제", ask: "잘못되면 되돌리기 어렵거나, 잘못돼도 티가 안 나는가",
    yes: ["돈, 주문 처리", "데이터 삭제", "로그인, 비밀번호·키 같은 비밀값", "배포 과정 변경", "투자 판단용 계산 변경"],
    no: ["잘못돼도 화면에서 바로 보이고 쉽게 되돌릴 수 있는 변경"],
    tests: (n) => `새 테스트 최대 ${n}개 추가`,
    auto: "작업 도중 돈·삭제처럼 위험한 변경으로 드러나면, AI가 작업을 멈추고 사용자에게 질문" },
};
/** route의 칸이 켜는 단계와, 유형 설명에 나오는 글. */
const TURNS = {
  askBefore: { step: "before", then: () => "작업 전에 사용자가 되돌리는 방법을 확인하고 승인" },
  cardCheck: { step: "precheck", then: () => "구현 전에 다른 AI가 명세에 빠진 조건 검토" },
  review: { step: "review", then: () => "만든 AI와 다른 AI가 코드 검수" },
  maxTests: { then: (n, type) => type.tests(n) },
  photo: { step: "final", then: () => "사용자가 바뀌기 전후 화면 사진을 보고 병합을 승인" },
  askMerge: { step: "final", then: () => "사용자가 변경 내용을 보고 병합 승인" },
};
/** 카드의 칸 → 화면에서 부르는 이름과 설명. */
const FIELDS = {
  "무엇을": ["목표", "무엇을 바꾸는지"], "지금 → 바뀐 뒤": ["완료 조건", "지금 → 바뀐 뒤"], "네 답": ["변경 유형", `${Object.values(TYPES).map((t) => t.name).join(", ")}. 여러 개면 모두 표시`],
  "바꿀 곳": ["변경 범위", "바꿀 파일"], "그대로 둘 것": ["유지 사항", "그대로 둘 것"],
};
const RETURNS = { 1: "완료 조건 미충족", 2: "기존 기능 손상", 3: "돈·삭제·비밀값 위험", 4: "변경 유형 오류" };
const SHOWN = { 바뀜: "바뀌어야 하는 경우", "없을 때": "값이 없거나 일부만 된 경우", 그대로: "전과 같아야 하는 경우", "다른 곳": "바꾼 것을 같이 쓰는 다른 파일" };
/** 끝나지 않아 이어 가는 경우와 이어 가는 방법. */
const AGAIN = {
  make: "구현 시간이 다 됨: 만든 데까지 저장하고 이어서 구현", check: "검수 시간이 다 됨: 못 본 부분만 이어서 검수", gate: "사전 검사에서 남은 문제: 그 문제를 갖고 구현으로",
  both: "main과 충돌: 구현 AI가 정리", fix: "검수 반려나 CI 실패: 사유를 갖고 구현으로", photo: "바뀐 화면이 사진에 없음: 찍는 장면을 더하러 구현으로", ci: "CI가 늦거나 끊김: 더 기다리거나 끊긴 것만 재실행", ship: "배포가 늦음: 더 기다림",
  ready: "준비 실패: 처음부터 다시 준비", gone: "결과를 못 남기고 끊김: 그 단계를 다시 실행", lost: "실행이 사라짐: 끊긴 단계만 재실행",
};
/** 모델을 쓰는 자리: 화면에서 부르는 이름과 그 모델을 고른 까닭. */
const DESKS = { make: ["구현", "비용이 적은 모델"], review: ["검수", "버그를 더 잘 찾고 만든 AI와 회사가 다른 모델"] };
const models = (seat) => usable(SEATS[seat], {}).map(nameOf);
const uses = (seat) => { const [first, ...rest] = models(seat); return `${first}. ${isClaude(usable(SEATS[seat], {})[0]) ? "상황판에서 끄면" : "상황판에서 끄거나 한도가 차면"} ${rest.join(", ")}`; };
const costs = () => [...new Set(Object.keys(SEATS).flatMap((k) => usable(SEATS[k], {})))].filter(isClaude).map((id) => { const [input, output] = PRICE[Object.keys(PRICE).find((k) => id.includes(k))]; return `${nameOf(id)} 입력 $${input}, 출력 $${output}`; }).join(" / ");
const maker = (seat) => (isClaude(usable(SEATS[seat], {})[0]) ? "Claude" : "Codex");
const APP = "GitHub Actions", APART = "구현과 별도 세션";

/** 단계. asks = 여기서 여쭙는 물음, jobs = 여기서 도는 워크플로의 자리. */
function steps() {
  const only = (k) => route({ [k]: true });
  return {
    ask: { who: "user", name: "요청", sub: "채팅", by: "사용자",
      rules: ["채팅으로 요청", "GitHub 라벨은 Claude가 붙임", "저장소 주인이 올린 작업과 답만 처리. 다른 사람이 쓴 글은 무시"] },
    card: { who: "ai", name: "작업 명세 작성", sub: "변경 내용과 변경 유형", by: "Claude",
      rules: [...HEADS.map((h) => FIELDS[h].join(": ")), "완료 조건은 '지금 값 → 바뀐 뒤 값'으로 1개 이상", "변경 범위는 파일이나 하위 폴더까지 좁혀서 적음", `${TYPES.store.name} 변경이면 되돌리는 방법도 적음`, "쓰는 법은 엔진 저장소의 engine/card.md 하나. 어느 프로젝트에서 쓰든 이 글을 따름"],
      stuck: `완료 조건이 ${MOST.examples}개, 배경 설명이 ${MOST.facts}항목을 넘으면 작업을 나눔` },
    check: { who: "app", name: "착수 조건 확인", sub: "명세 양식 · AI 스위치 · 주간 사용량 잠금", by: APP, asks: ["card"], jobs: ["desk"],
      rules: [`작업 명세에 ${HEADS.map((h) => FIELDS[h][0]).join(", ")}이 모두 적혀 있는지 확인`, "일시정지, AI 스위치, 주간 사용량 잠금 확인", `시작 신호가 오면 바로 확인. 놓친 작업은 ${patrol()}분마다 다시 확인`],
      stuck: ["빠진 항목이 있거나 너무 크면 시작하지 않고, 명세를 쓴 Claude가 고침", "스위치나 잠금에 걸리면 대기하고, 풀리면 자동으로 시작"] },
    before: { who: "user", name: "착수 승인", sub: "되돌리는 방법 확인", by: "사용자", asks: ["before"],
      rules: ["데이터 구조를 바꾸기 전에 되돌리는 방법을 확인하고 승인"],
      stuck: "승인할 때까지 구현하지 않고 대기" },
    precheck: { who: "ai", name: "명세 검토", sub: "누락 조건 확인", by: `${maker("review")} (${APART})`,
      rules: [`명세대로 구현하면 틀릴 경우를 찾아 완료 조건을 최대 ${MOST.more}개 추가`, "코드는 수정하지 않음", `최대 ${time(PRECHECK)}`, `모델: ${uses("review")}`],
      stuck: "명세가 두 가지로 해석되거나 명세에 없는 일까지 해야 하면 멈추고 질문" },
    make: { who: "ai", name: "구현", sub: "AI 하나가 처음부터 끝까지", by: `${maker("make")} 1개`, asks: ["stop"], jobs: ["make"],
      rules: [`모델: ${uses("make")}`, "명세에 적힌 것만 변경. 명세에 없는 드문 경우는 다루지 않음", "명세의 '지금'이 실제와 같은지, 새 코드가 읽을 데이터가 올리는 순간 이미 있는지 먼저 확인", "사용자의 답이 명세와 다르면 답을 따름", `새 테스트는 ${TYPES.do.name} ${only("do").maxTests}개, ${TYPES.risk.name} ${only("risk").maxTests}개까지. ${TYPES.store.name}이면 ${only("store").maxTests}개 추가`, "화면 변경은 화면을 띄워 직접 확인", "문서는 문서 작업일 때만 수정", "확인하지 못한 값은 숫자 대신 '확인하지 못했어요'로 표시", `한 번에 최대 ${time(JOB.make)}. 넘으면 만든 데까지 저장하고 이어서 진행`],
      stuck: ["명세가 실제와 달라 결과가 달라지거나, 두 가지로 해석되거나, 명세에 없는 일까지 해야 하면 멈추고 질문. 계속하라고만 답해도 그 답을 AI가 받음", "필요한 프로그램을 설치하지 못하면 AI를 부르지 않고 다시 준비"] },
    gate: { who: "app", name: "사전 검사 · PR 생성", sub: "실패하면 같은 AI가 바로 수정", by: APP, asks: ["rise"], jobs: ["publish"],
      rules: [`관련된 테스트(바뀐 테스트와, 바뀐 코드를 부르거나 읽는 테스트)만 최대 ${time(MINUTES)} 실행. 못 끝낸 테스트는 CI가 확인`, "코드가 그대로면 이미 통과한 테스트는 다시 실행하지 않음", "문제가 줄어드는 동안만 같은 AI가 반복 수정",
        "완료 조건과 목표에 적힌 조건마다 실제로 넣은 값과 나온 결과를 적음. 완료 조건이 빠지면 돌려보냄", `${must({}).map((k) => SHOWN[k]).join(", ")} 1개도 확인. ${TYPES.do.name} 변경이면 ${must({ do: true }).filter((k) => !must({}).includes(k)).map((k) => SHOWN[k]).join(", ")} 1개도 확인`, "바뀐 파일이 없거나 새 테스트가 한도를 넘으면 돌려보냄", "한도 숫자, 예약, 저장하는 표, 화면이 바뀌었는데 그 프로젝트의 구조 그림에 설명이 없으면 돌려보냄. 그림의 숫자는 코드에서 다시 읽어 맞춤",
        "명세에 없는 파일 변경은 되돌림. 꼭 필요한 파일은 이유를 적으면 허용하고 완료 보고에 표시", "비밀값이나 개인정보가 있으면 올리지 않음", `찾는 것: ${[...new Set(RULES.map(([name]) => name))].join(", ")}`,
        "화면 작업인데 동작도 바뀌었으면 독립 검수 추가", "변경 유형은 추가만 가능. 구현 AI가 뺄 수는 없음", "PR을 올리기 전에 최신 main에 맞춰 새 컴퓨터에서 한 번 더 검사"],
      stuck: ["저장이나 위험에 해당하는 변경이 새로 나오면 멈추고 질문", "비밀값이 보이면 같은 AI가 바로 고침. 남으면 그 줄만 가리고 이어서 구현", "마지막 검사에서도 비밀값이 나오면 멈추고 질문"] },
    review: { who: "ai", name: "독립 검수", sub: "만든 AI와 다른 AI", by: `${maker("review")} ${REVIEWS[maker("review")].length}개 (${APART})`, jobs: ["review"],
      rules: [`모델: ${uses("review")}`, ...Object.entries(REVIEWS).map(([who, l]) => `${who}가 검수하면 ${l.length}개: ${l.map((ks) => ks.map((k) => RETURNS[k]).join(", ")).join(" / ")}`), "코드는 수정하지 않음. 실제로 돌려 봤거나 코드로 확인한 것만 반려", "구현 AI도 같은 기준과 확인 방법을 받아 PR을 내기 전에 스스로 확인", "이미 통과한 테스트는 다시 돌리지 않고, 조건마다 짧은 확인 프로그램을 짜서 돌림", `반려 사유는 ${many(Object.keys(CHECKS).length)}: ${Object.keys(CHECKS).map((k) => RETURNS[k]).join(", ")}`, "약한 테스트, 이름, 더 좋은 방법은 참고로만 남기고 통과", "명세의 조건을 스스로 모두 뽑아, 하나를 찾아도 멈추지 않고 끝까지 본 뒤 한 번에 반려", "구현 AI가 받은 명세, 추가된 조건, 사용자의 답을 똑같이 받음", "재검수는 지금까지의 반려 사유가 모두 고쳐졌는지부터 확인하고 전체를 다시 봄. 구현 AI도 같은 목록을 받음", `한 번에 최대 ${time(JOB.review)}. 넘으면 못 본 부분부터 이어서 검수`],
      stuck: ["반려되면 CI를 기다리지 않고 바로 사유를 갖고 구현으로", "수정하러 가서 바뀐 것이 없으면 다시 검수하지 않고 진전이 없는 것으로 셈", "AI가 고치지 않고 최신 main에 맞추기만 했으면 재검수 생략. CI는 다시 실행"] },
    ci: { who: "app", name: "자동 검사 (CI)", sub: "전체 테스트 · 화면 사진 촬영", by: APP, jobs: ["settle"],
      rules: ["전체 테스트 실행", "화면 사진을 찍어 main과 비교", `사진 크기: ${NEED.map(([who, w]) => `${who} ${w}`).join(", ")}. 하나라도 빠지면 실패`, "도중에 끊긴 검사는 끊긴 것만 재실행"],
      stuck: "실패하면 기록을 갖고 구현으로. 시간 초과나 취소는 실패로 치지 않고 이어서 진행" },
    final: { who: "user", name: "병합 승인", sub: "사진 · 변경 내용", by: "사용자", asks: ["final"],
      rules: ["화면: 달라진 화면의 전후 사진 확인", "위험: 변경 내용 확인", "둘 다 해당하면 한 번에 질문", "사진은 작업을 시작한 때의 main과 비교. 글자, 배치, 눈에 보이는 색이 다르면 질문", "눈에 안 보이는 색 차이는 같은 것으로 봄. 빈 화면이나 읽을 수 없는 사진은 다른 것으로 봄", `사진은 폰 화면부터 최대 ${SHOW}장. 더 있으면 전체 장수를 알림. 최근 작업 ${KEEP}개까지 보관`, "화면이 그대로여야 할 작업도 사진이 달라지면 질문", "비교할 main 사진이 없으면 화면 작업만 새 사진을 보여 주고 질문", "화면 작업은 바뀌었다고 적은 화면마다 달라진 사진이 있어야 함. 없으면 병합하지 않고, 그 화면을 찍는 장면을 더하러 구현으로", "승인은 그때 본 코드에만 유효. AI가 코드를 다시 고치면 다시 질문", "최신 main에 맞추기만 했으면 승인 유지"],
      stuck: "고칠 곳을 답하면 구현으로 돌아가고, 독립 검수도 처음부터 다시" },
    merge: { who: "app", name: "병합", sub: "main이 바뀌면 재검사", by: APP,
      rules: ["PR을 main에 병합", "병합 직전에 일시정지와 취소를 한 번 더 확인", "검사한 코드와 같은 코드만 병합", "GitHub가 병합을 거절하면 한 번 더 시도. 또 거절되면 main이 바뀐 것은 최신 main에 맞춰 CI 재실행, 브랜치가 바뀐 것은 구현으로, 그대로면 멈추고 질문"],
      stuck: "충돌하면 구현 AI가 정리하고 다시 검사" },
    ship: { who: "app", name: "배포 · 완료 보고", sub: "시간 · 비용 기록", by: APP,
      rules: ["병합한 코드의 배포가 끝나고 모두 성공한 것을 확인한 뒤에만 완료로 기록", "배포 성공은 그 저장소의 배포가 스스로 하는 확인까지 통과했다는 뜻. 화면 내용이 맞는지까지는 아님", "배포 시점은 저장소 설정에 따름. 배포할 것이 없는 변경이면 바로 완료", "더 새 배포에 밀려 취소되면 그 새 배포를 확인", "작업 기록에 시간, 비용, 변경 줄 수 기록", "반려 횟수, 검수 참고 사항, 명세에 없던 파일도 기록", "답과 한도를 기다린 시간은 작업 시간에서 제외. 배포를 기다린 시간은 포함하고 따로도 적음", `비용은 사용한 토큰에 모델 단가를 곱해 계산. 도중에 끊긴 실행도 포함`, `100만 토큰 단가: ${costs()}`, "Codex는 정액제라 비용에 넣지 않음"],
      stuck: [`배포가 실패하거나, 있어야 할 배포가 ${time(SHIP_LOST)} 넘게 안 보이면 완료로 적지 않고 질문`, "답에 따라 실패한 배포를 다시 돌리거나, 새로 고쳐서 다시 병합"] },
  };
}
/** 위에서 아래로. "types" = 변경 유형 단추, group = 동시에 도는 것, 한 줄에 둘이면 나란히. */
const FLOW = [["ask", "card"], "types", ["check"], ["before"], ["precheck"], ["make"], ["gate"], { group: ["review", "ci"], name: "동시 진행", note: "반려 · 실패하면 구현으로" }, ["final"], ["merge", "ship"]];
/** 되돌아가는 길: 이 줄들에서 구현으로, 사전 검사와는 바로 오간다. */
const BACK = { to: "make", from: ["review", "merge"], near: "gate" };

function common() {
  match("모델을 쓰는 자리", Object.keys(MODES), Object.keys(SEATS));
  match("모델을 쓰는 자리", Object.keys(SEATS), Object.keys(DESKS));
  match("이어 가는 경우", WHERES, Object.keys(AGAIN));
  const seats = Object.keys(SEATS);
  return {
    time: { name: "시간 제한", sub: "넘으면 저장하고 이어서", by: APP,
      rules: [`구현: 한 번에 최대 ${time(JOB.make)}`, `독립 검수: 한 번에 최대 ${time(JOB.review)}`, `관련 테스트: 최대 ${time(MINUTES)}`, `CI 결과 대기: 한 번에 최대 ${time(CI_WAIT)}`, "시간이 넘거나 실행이 끊겨도 실패로 치지 않고, 남긴 데부터 이어서 진행. 통과한 검수는 다시 하지 않음", `각 제한의 마지막 ${time(SAVE)}은 저장에 사용`, `한 번에 하는 동작은 ${seats.map((k) => `${DESKS[k][0]} ${MODES[k].turns}번`).join(", ")}까지. 넘으면 같은 대화를 이어서 진행`, `${patrol()}분마다 멈춘 작업을 찾아 이어서 진행. 시작한 실행이 ${time(LOST_MS / 60_000)} 넘게 안 보이면 다시 실행`, ...Object.values(AGAIN)] },
    limit: { name: "사용량 한도", sub: "풀리면 이어서 진행", by: APP,
      rules: ["검수 도중 Codex 한도가 차면 Claude가 그 검수를 처음부터 이어받음. 누가 검수했는지 작업 기록에 표시", "Claude 한도는 풀리면 멈춘 단계부터 이어서 진행", "한도를 기다리는 것은 실패로 치지 않음", "주간 사용량이 상황판에서 정한 잠금에 닿으면 새 작업을 시작하지 않음", "잠금 전에 시작한 작업은 끝까지 진행", `이번 주 잠금을 정하지 않으면 ${CAP}%`, "사용량을 읽지 못하면 잠그지 않음"] },
    stall: { name: "진전 없음", sub: "멈추고 질문", by: APP, asks: ["stuck", "big"],
      rules: [`남은 문제 수가 ${times(STUCK)} 번 연속 줄지 않으면 멈추고 질문`, "같은 종류의 문제끼리만 비교", "코드가 달라진 것만으로는 진전으로 치지 않음", `작업 하나가 ${time(BIG.minutes)}이나 $${BIG.dollars}에 닿으면 멈추고 질문`, `계속하기로 하면 ${time(BIG.minutes * 2)}이나 $${BIG.dollars * 2}에서 다시 질문`, "질문할 때 남은 문제와 지금까지의 반려 사유를 함께 알림"] },
    stop: { name: "일시정지 · 취소", sub: "도중 수정도 언제든 가능", by: "사용자",
      rules: ["도중에 명세를 고치거나 작업에 댓글을 달면 다음 단계가 읽음. 이미 구현한 뒤면 병합하지 않고 다시 구현. 명세와 댓글이 다르면 나중에 적은 쪽을 따름", "고친 명세에 빠진 항목이 있거나 착수 승인이 필요해지면 다시 질문", "PR을 직접 닫으면 새로 만들지 않고 질문. 작업용 브랜치에 직접 커밋하면 구현 AI가 그것까지 보고 이어서 진행", "일시정지: 모든 작업이 다음 단계로 넘어가지 않음. 풀면 멈춘 단계부터 이어서 진행", "작업 하나만 멈추기: 실행 중인 AI도 바로 중단. 사용자가 다시 시작시켜야 이어서 진행", "취소: PR을 닫고 병합하지 않음", "취소하면 실행을 중단하고 작업용 브랜치를 삭제. 이미 쓴 비용은 기록에 포함", "질문에 답하면 그 단계부터 이어서 진행. 고칠 내용을 답하면 구현부터 다시"] },
    power: { name: "AI 모델 · 권한", sub: seats.map((k) => `${DESKS[k][0]} ${models(k)[0]}`).join(" · "), by: APP, jobs: ["login"],
      rules: [...seats.map((k) => `${DESKS[k][0]}: ${uses(k)}`), `${seats.map((k) => `${DESKS[k][0]}${(DESKS[k][0].charCodeAt(DESKS[k][0].length - 1) - 0xac00) % 28 ? "은" : "는"} ${DESKS[k][1]}`).join(", ")}`, "쓸 모델을 모두 끄면 새 작업을 시작하지 않음", "AI에는 GitHub 권한이 없음. PR 생성과 병합은 프로그램이 처리", "자동 검사 설정과 엔진 파일은 AI가 수정할 수 없음", "구현 AI는 정해진 명령만 실행. 삭제, 이동, 복사 명령은 차단", "검수 AI는 읽기와 테스트만 가능. 정해진 것 밖의 명령은 모두 차단", "공개되는 실행 기록에 AI의 대화 내용은 남기지 않음", `Codex의 생각 깊이: ${EFFORT}`, "로그인이 만료되면 어느 단계든 멈추고 고치는 방법을 알림", `Codex 로그인은 ${LOGIN_DAYS}일마다 자동으로 갱신. 만료되면 Claude가 대신 검수. 다시 로그인하려면 GitHub Actions의 orch를 phase에 login을 넣어 실행하고, 휴대폰에서 승인`] },
    both: { name: "동시 작업", sub: "서로 기다리지 않음", by: APP,
      rules: ["여러 작업을 동시에 진행", "먼저 병합된 작업이 있으면 나중 작업이 최신 main에 맞춤", "같은 곳을 고쳐 충돌하면 구현 AI가 양쪽을 모두 살려 정리"] },
  };
}

/** 문장마다 줄을 바꾼다. */
const lines = (x) => [x].flat().map((s) => s.replace(/\. /g, "\n"));
const answers = (keys) => Object.fromEntries(keys.map((k) => [k, true]));

/** 고른 유형들이 거치는 길: 건너뛰는 단계, 단계 번호, 한 줄 요약. */
function pathOf(keys, all, on) {
  const r = route(answers(keys)), skip = Object.keys(on).filter((id) => !Object.entries(TURNS).some(([k, t]) => t.step === id && r[k]));
  const num = {}; let n = 0;
  for (const row of FLOW.slice(FLOW.indexOf("types") + 1)) {
    if (row.group) { n++; for (const id of row.group) if (!skip.includes(id)) num[id] = n; }
    else for (const id of row) if (!skip.includes(id)) num[id] = ++n;
  }
  const yes = Object.keys(on).filter((id) => all[id].who === "user" && !skip.includes(id)).length;
  return { skip, num, summary: `승인 ${yes ? `${yes}번` : "없음"} · 독립 검수 ${r.review ? "있음" : "없음"} · 새 테스트 ${r.maxTests ? `최대 ${r.maxTests}개` : "없음"}` };
}

/** 화면이 읽을 자료. 화면은 셈하지 않고 그리기만 한다. */
export function figure() {
  matchValues();
  match("네 질문", QUESTIONS.map((q) => q.key), Object.keys(TYPES));
  match("route의 칸", Object.keys(route({})), Object.keys(TURNS));
  match("카드의 칸", HEADS, Object.keys(FIELDS));
  match("돌아온 까닭", Object.keys(CHECKS), Object.keys(RETURNS));
  match("예의 종류", Object.keys(EXAMPLES), Object.keys(SHOWN));
  match("검수하는 회사", [...new Set(usable(SEATS.review, {}).map(company))], Object.keys(REVIEWS));
  const all = steps(), always = common(), keys = QUESTIONS.map((q) => q.key), names = (ks) => ks.map((k) => TYPES[k].name);
  match("물음", ASKS, [...Object.values(all), ...Object.values(always)].flatMap((s) => s.asks ?? []));
  match("그림의 줄", Object.keys(all), FLOW.flatMap((row) => (row === "types" ? [] : row.group ?? row)));
  const on = {};   // 단계 → 그 단계를 켜는 유형
  for (const { step } of Object.values(TURNS)) if (step) on[step] = keys.filter((k) => Object.entries(TURNS).some(([turn, t]) => t.step === step && route(answers([k]))[turn]));
  const sheet = (s, ks) => [ks && { name: "조건", chips: names(ks) }, { name: "규칙", list: lines(s.rules) }, s.stuck && { name: "예외 처리", list: lines(s.stuck) }].filter(Boolean);
  const type = (k) => {
    const t = TYPES[k], r = route(answers([k])), then = Object.entries(TURNS).filter(([turn]) => r[turn]).map(([turn, x]) => x.then(r[turn], t));
    if (!r.review && !r.maxTests) then[then.length - 1] += `. ${t.name}만 바뀌었으면 AI 독립 검수와 새 테스트는 생략`;
    return { key: k, name: t.name, sub: t.sub, by: "변경 유형", sheet: [{ name: "판단 기준", text: t.ask }, { name: "해당", list: lines(t.yes) }, { name: "해당 아님", list: lines(t.no) }, { name: "처리 방식", list: lines(then) }, { name: "안전장치", list: lines(t.auto) }] };
  };
  const paths = { "": { skip: [], summary: "변경 유형을 누르면 분류 기준과 해당 경로 표시" } };   // 고르지 않았을 때
  for (let i = 1; i < 2 ** keys.length; i++) { const ks = keys.filter((_, j) => (i >> j) & 1); paths[ks.join(",")] = pathOf(ks, all, on); }
  return {
    v: 2, title: "엔진 흐름", who: { user: "사용자", ai: "AI", app: "프로그램" },
    sections: [{   // 구역이 하나라 제목이 없고, 유형은 여럿 고른다
      name: "", note: "", pick: "many", types: keys.map(type),
      steps: Object.entries(all).map(([id, s]) => ({ id, who: s.who, name: s.name, sub: s.sub, by: s.by, ...(on[id] && { on: on[id] }), sheet: sheet(s, on[id]) })),
      flow: FLOW, back: BACK, paths,
    }],
    common: [{ name: "모든 단계 공통", items: Object.entries(always).map(([id, s]) => ({ id, name: s.name, sub: s.sub, by: s.by, sheet: sheet(s) })) }],
  };
}
/** 그림이 설명하는 워크플로의 자리(시험이 next.yml과 견준다). */
export const jobs = () => [...Object.values(steps()), ...Object.values(common())].flatMap((s) => s.jobs ?? []);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) console.log(JSON.stringify(figure(), null, 1));
