# PM 인수인계 (ai-orchestrator)

_마지막 갱신: 2026-12-11 (KST)_

새 대화를 시작하면 PM(Claude)은 이 파일, 사용자 지침 장부 `docs/pm/rules.md`, 각 프로젝트 저장소의 `docs/PM_HANDOFF.md`를 먼저 읽는다. 사용자가 새 지침(일정·하지 마·방식)을 주면 그 자리에서 장부에 원문으로 한 줄 넣고, 주간 점검은 `docs/pm/weekly-review.md`에 남긴다.

## 현재 상태
- 상황판 v2.79.0 (엔진 <!-- gen:engine-version -->2.79.0<!-- /gen:engine-version -->). 최근 반영 내용:
  - 2.79.0 / 엔진 2.79.0 "셸 명령 하나씩": 구현 규칙 `IMPL_SHELL_ONE`(cd·&&·파이프로 허용 밖 명령을 잇지 않기)과 막힌 명령 모양 기록 `bashShape`(`cd&&node`·`node|tail`). 근거: 12-11 스텝 PR 10개에 거부 15건, 대부분 허용 명령에 허용 밖 명령을 이어 붙인 것. `cd`·`head`·`tail`·`cp` 허용 추가는 권한 확대라 아침 제안으로 남김.
  - 2.78.0 "허브 구조 그림 숫자·이름 검사": `scripts/arch-claims.test.mjs`가 `archDiagrams.ts`·`ArchitectureScreen.tsx`의 감사 최대 횟수(`MAX_ROUNDS`), 자동 수정 최대 횟수(`DEFAULT_MAX_RETRIES`), 하루 자동 계획 수(`DEFAULT_DAILY_CAP`), 스텝 수(`MAX_STEPS`), 배포 주기(`deploy.yml` 기본값)와 배포 그림의 환경변수 이름(코드·워크플로가 실제로 읽는지)을 확인. 다른 프로젝트는 doc-sync 구조 지도(2.33.0)가 지키지만 허브 그림은 화면 코드라 지키는 게 없었음(구조 바뀌면 그림도 — 깊은 화면 반영).
  - 2.76.0 / 엔진 2.76.0 "허용 밖 명령 자동 검사": `lintPlan`이 코드 표시 안이나 done_when 맨 앞의 `grep`·`find`·`sed`·`pytest`(단독)·`git rev-parse/merge-base/fetch` 등 허용 목록 밖 명령을 지적(`offlistCommand`). 설명 속 이름("grep 대신")과 금지·바꾸기 문장("`git push`를 하지 않는다", "`pytest -q`를 `python3 -m pytest -q`로 바꾼다", "package.json scripts에 `pytest -q`를 추가한다")은 둠. 근거: 12-01 이후 계획 103개 중 22개가 감사를 통과해 그런 명령을 품고 실행, 감사 138번 중 약 20번이 이 지적에 회차를 씀.
  - 2.75.0 / 엔진 2.75.0 "구현 AI가 쓸 수 없는 경로": `lintPlan`이 스텝 `paths`의 `.claude/`·`.github/`·`scripts/orch/`와 `done_when` 글의 `.claude/`(읽기·실행, '바뀌지 않았다·없다' 조건 제외)를 자동 지적(REVISE). 12월 계획 103개 역검사: #384만 잡힘. 구현 규칙에 `.claude/`는 읽기만 되니 그 부분만 BLOCKED로, `plan-next` 계획 지시에 그런 일은 사람 할 일로. 계기: 퀀트 #384.
  - 2.74.0 / 엔진 2.74.0 "엔진 내려받기 다시 시도": `engine-*.yml` 13곳의 허브 엔진 `git fetch`를 `for i in 1 2 3 … && break … sleep` 고리로 감쌈(10초씩 쉼, 세 번 실패면 실패). 재발 방지: `workflow-lint.test` 2개(모든 줄이 고리인지, 가짜 git으로 고리 동작).
  - 2.73.0 "배포 실행 요약 첫 배포": `deploy.yml` 세기 단계가 태그 `prod-deployed`가 없으면 "첫 배포 … 기준을 잡아요"로 적음(전에는 업데이트 10개라고 거짓 표기). 재발 방지: `scripts/deploy-workflow.test.mjs`가 그 단계를 bash로 실제 실행(임시 git 저장소, 태그 있음·없음·기준 도달).
  - 2.72.0 / 엔진 2.72.0 "이미 된 일은 다시 계획 안 함": `plan-next` 분석·계획 지시가 후보마다 코드·`src/lib/patchnotes.ts`·최근 PR로 이미 됐는지 확인(됐으면 HUMAN_TODO에 '인수인계 N번 이미 됨 — 지워 주세요'), 로드맵이 비었거나 다 끝나면 인수인계·검수 지적에서 고르되 보호 경로 일은 빼고 없으면 NEXT_NONE. `plan-review`는 이미 있는 기능을 다시 만드는 계획을 high로. 계기: 허브 #508.
  - 2.71.0 "건강검진 멘션은 조용한 시간 뒤에": `decideNotify`가 KST 23~08시(사용자 앱 조용한 시간과 같음, `QUIET_FROM`·`QUIET_UNTIL`)엔 멘션하지 않음. 밤에 생긴 🔴은 아침 첫 점검(08:29 cron·지킴이)이 알림. 상태에 `told`(지금 🔴을 알렸는지)를 남겨, 안 알린 🔴이 나으면 "나아짐" 멘션도 없음. 계기: 지킴이가 20:25Z쯤 새로 뜨며 첫 건강검진을 부르면 퀀트 [설정] 🔴으로 05:25 KST에 멘션할 뻔함.
  - 2.70.0 / 엔진 2.70.0 "최종 PR CI 실패 자동 수정": 자동 모드에서 최종 PR CI가 실패하면 main을 합친 run 브랜치에서 Claude가 고치고(`core.finalCiFixable`·`finalCiFixPrompt`, 한 head 한 번·run당 2번), Claude 재검수 + CI 통과 뒤 반영. 못 고치면 최종 PR을 둔 채 'final' 중단. 계기: Quant #363 문서 한 줄 누락으로 5일 멈춤.
  - 2.63.0 / 엔진 2.63.0 "멈춘 자동 계획": 순찰 G7 — 시작 전 자동 계획이 2시간째 그대로면 마지막 감사대로 다시 부르고(2번), 안 되거나 24시간 넘으면 닫고 새 계획. 소유자 Issue만, 횟수는 소유자 댓글만, `orch:wait`은 제외, 일시정지·작업 시간대 밖에는 쉼, 감사 실패 뒤에는 바로 닫음(검토 반영).
  - 2.62.0 "사용자 지침 장부·PM 주간 점검": `docs/pm/rules.md`(지침 원문·지키는 방법·확인), `docs/pm/weekly-review.md`(날짜별 점검, 플러그인은 네 칸 양식). `scripts/pm-ledger.mjs`를 주간 회고가 읽어 지난 PM 제안 반영률·지침 어김(자동 6종 + 수동 기록)을 지표 표·본문에. 엔진 코드는 그대로.
  - 2.61.0 / 엔진 2.61.0 "구현 테스트 시간": 구현·수정 프롬프트 `core.IMPL_TESTS`(관련 테스트만, 끝에 전체 한 번 앞에서·timeout 10분), Claude 단계 `BASH_DEFAULT_TIMEOUT_MS` 10분·`ScheduleWakeup`/`CronCreate` 금지, 도구 규칙 4번(나중에 깨우기·안 읽은 백그라운드 검증 = 위반). 퀀트 구현 1회 16~20분 중 대부분이 전체 테스트 대기였음(12-11 로그 6건). 검수·재검수·Codex 검수 프롬프트도 `core.REVIEW_TESTS`(관련 테스트만, 전체는 CI). 스텝 PR "도구 사용" 줄에 `권한에 막힌 호출`(`tools.deniedCalls`, 도구·명령 첫 낱말만).
  - 2.54.0 "건강검진이 이미 고친 실패는 안 셈": `health.mjs` `failGroups`·`fixedFailIds` — 실패를 워크플로(시작조차 못 한 startup_failure)나 워크플로·브랜치(그 밖) 묶음으로 모아, 가장 늦은 실패 뒤 같은 묶음에 성공한 실행이 있으면 "다시 성공"으로 빼고 남은 실패만 3건 이상일 때 🟡(뺀 수는 괄호). 묶음 확인은 최대 40번, 읽기 실패·초과는 실패로 둠. 밤샘 실측: 허브 48·퀀트 39·대시보드 19건이 모두 이미 고친 실패(지난 오전 pull_request_target 시작 실패 등)라 🟡이 사라짐.
  - 2.53.0 / 엔진 2.53.0 "PM 검수는 CI를 다시 안 돌림": `pmReviewPrompt`에 `CI_PASSED_LINE`(필수 체크가 이 커밋에서 통과)을 넣고 전체 테스트·타입 검사 재실행 지시를 뺌, `engine-pm-merge.yml` allowedTools에서 `Bash(npm test:*)` 제거. 원인: #520 검수가 `npm run typecheck`를 시도해 거절 3번, "타입 검사 못 돌림" 군말이 판정에 섞임.
  - 2.49.0 "건강검진에 안 쓰는 환경변수": `health.yml`이 등록 저장소를 토큰 없이 얕게 받아 `HEALTH_CLONES`로 넘기고, `health.mjs` `unusedEnvAt`이 check-projects S2와 같은 `envViolations`로 안 쓰는 이름을 🟡(알림 없음). 주 1회 회고까지 기다리지 않고 3시간마다 보임.
  - 2.48.0 / 엔진 2.48.0 "필요한 권한만": `CODEX_AUTH_KEY` 값을 있음/없음만 보는 단계 4곳(plan-review gate·prepare, idea-review·retro prepare)에서 빼고 `ORCH_HAS_CODEX_KEY` yes/no로(`C.hasCodexKey`). `engine-final-sync`의 `issues: write`, `engine-codex-keepalive`의 `actions: read` 제거. 호출 파일은 상한이라 그대로(프로젝트 동기화 불필요). 재발 방지 `least-privilege.test`.
  - 2.47.0 "매일 건강검진": 허브 `health.yml`(`scripts/health.mjs`)이 등록부 저장소마다 열린 알림(`orch:alert`·`orch:setup`·`orch:token`)·24시간 순찰 횟수(36 미만 🔴)·24시간 넘게 멈춘 계획·실패 3건 이상·지킴이 꺼짐·프로젝트 호출 파일이 허브와 다름(🟡, sync-engine 필요)을 읽기만 해서 `[health]` Issue 하나(`orch:health`)에. 🔴 새로 생김·다음 날 아침에 주인 멘션 댓글, 🟢이면 닫음. 지킴이가 3시간마다, 08:29 KST cron이 받침.
  - 2.46.0 / 엔진 2.46.0 "새 화면은 화면 테스트에": 새 page 파일의 화면 경로를 `scripts/screens/`가 열어야 반영(doc-sync, 스텝 PR은 경고). 원래 빠진 화면·화면 테스트 없는 화면 프로젝트는 `check-projects` U3 WARN. 예외 impact-map `screensSkipRoutes`, 면제 `Screens-Impact: none - 이유`. 화면 테스트가 있으면 package.json `screens` 스크립트(`scripts/screens/run.mjs`를 부름)도 확인 — 없으면 CI 잡이 "Missing script"로 실패하므로 doc-sync가 스텝 PR에서도 막고 U3 FAIL(퀀트 #468 첫 CI).
  - 2.27.0 / 엔진 2.27.0 "구조 지도": impact-map `structureRoots`에 걸리는 새 모듈 폴더는 `architecture.json`에 경로가 있어야 반영(doc-sync, 스텝 PR은 경고). 원래 빠진 모듈은 `check-projects` D4 WARN. 면제 `Arch-Impact: none - 이유`.
  - 2.42.0 / 엔진 2.42.0 "재발 방지 없으면 반영 안 함": `pm-merge`가 `orch:pm` PR 본문에 `재발 방지`(띄어쓰기 상관없음)가 없으면 wait + 댓글 한 번(`orch-pm-recur:v1`). PM은 PR 본문에 꼭 `재발 방지:` 항목을 씀. 원인: 12-11 반영된 PM PR 5건(#511·#503·#500·#498·#495)이 장치는 넣고도 본문 표시가 빠져 주간 회고가 셀 수 없었음(지침 준수 첫 판정 R7 어김). 같이: main과 충돌한 PM PR은 커밋마다 한 번 충돌 댓글(`orch-pm-conflict:v1`) — 충돌하면 CI가 안 돌아 조용히 멈추던 병목.
  - 2.41.0 "기본 보안 헤더": 허브 `next.config.mjs` `securityHeaders` 네 가지(nosniff·Referrer-Policy·X-Frame-Options SAMEORIGIN·Permissions-Policy)를 모든 경로에. `check-projects` S3가 Next 프로젝트 next.config에 같은 네 이름이 있는지 WARN(`SEC_HEADERS`). CSP는 사람이 정함(아침 제안). 프로젝트 세 곳 PR로 넣음.
  - 2.36.0 / 엔진 2.36.0 "Codex 한도를 저장소 전체가 기억": 직접 Codex 검수가 한도면 해제 시각을 라벨 `orch:codex-limit` 설명에 남겨, 다른 계획 검수·Codex 구현 대체·계획 감사·PM PR 반영(`@codex` 30분 대기 없앰)도 그 시각까지 바로 Claude. 지나면 자동 복귀, 더 늦은 시각만 메모를 늘림.
  - 2.35.0 / 엔진 2.35.0 "안 쓰는 환경변수": doc-sync `ENGINE_ENV`(허브 엔진이 프로젝트 Variables·Secrets에서 읽는 이름, `doc-sync.test`가 engine-*.yml과 대조)·`exampleEnv`(예시 env 파일), `check-projects` S2 ⚠️ 지울 후보. 실제 Secrets·Variables·배포 설정 목록은 못 읽으므로 지우기는 사람.
  - 2.34.0 / 엔진 2.34.0 "호출 파일 확인": 지킴이가 3시간마다 프로젝트 엔진 호출 파일을 허브 호출 파일의 engine-stable 판과 비교, 다르면 허브 `[설정]` Issue(`orch:setup`) 하나·맞으면 닫음. 원인: 2.26.0 순찰 깨우기를 세 프로젝트 호출 파일이 받지 않아 12-11 반나절 순찰이 거의 안 돎(맞춤 PR PD #184·AT #284·Quant #466).
  - 2.33.0 / 엔진 2.33.0 "구조 지도": impact-map `structureRoots`에 걸리는 새 모듈 폴더는 `architecture.json`에 경로가 있어야 반영(doc-sync, 스텝 PR은 경고). 원래 빠진 모듈은 `check-projects` D4 WARN. 면제 `Arch-Impact: none - 이유`(새 모듈의 새 파일 전부가 면제 커밋일 때만). 경로는 경계까지 일치(`mentionsPath`, D4도 같은 함수).
  - 2.30.0 / 엔진 2.30.0 "보안 점검 반영": 공개 저장소라 PM 진단(`pm-unblock`)·계획 수정(`plan-revise`)은 소유자·Actions 봇·Codex 봇 댓글만 씀(`core.trustedOnly`). `engine-final-sync` 브랜치 이름을 env로. `workflow-lint.mjs` — run 셸 안 `${{ }}` 금지(허브 테스트), 프로젝트는 `check-projects` S1 WARN. 보안 점검표에 2행+운영 1행(engine-stable 보호).
  - 2.27.0 "주간 회고가 운영 문제도 세고 제안을 끝까지 따라감": `scripts/retro.mjs`가 저장소별 Actions 실패·취소·순찰 횟수(하루 72 기대)를 세고, 순찰 부족·실패 3건 이상이면 숫자로 '운영 경고'(그 주는 데이터 충분). '지금' 개선안 [idea]에 계획 초안(목표·스텝·파일), 확정 때 회고 Issue에 주인 멘션 댓글. 다음 회고가 지난 [idea] 반영률(반영·진행·접음·손 안 댐)을 첫머리에, 0 반영이 2주 이어지면 경고. 엔진 코드는 그대로.
  - 2.26.2 주간 회고 순찰 실행 수: 회고가 저장소별 정기(cron)·지킴이(`repository_dispatch`) 순찰 실행 수, 성공·실패·취소, 하루 72번 예정의 절반(36번) 미만인 날을 표로 남김(`scripts/retro.mjs` `summarizePatrol`·`collectPatrol`, 시험장 제외, 1000개 닿으면 '일부만 집계'·'판정 보류').
  - 2.26.1 / 엔진 2.26.1 "거짓 경보 줄이기": Python 검증 명령(pytest·ruff·mypy)을 검증으로 셈(도구 규칙 오탐 막음), 최종 PR 405 "Merge already in progress"는 다시 확인 후 안 막음, 구현·검수 npm 캐시.
  - 2.26.0 / 엔진 2.26.0 "순찰 지킴이": GitHub cron이 프로젝트 순찰을 하루 72번 중 1~3번만 돌려서, 허브 `keeper.yml` 잡이 20분마다 등록부 저장소 모두에 `repository_dispatch`(`orch-patrol`)로 순찰을 깨움(+카나리 20분, 회고 따라잡기 3시간). 이어 달리기: 자기 호출·매시 cron·허브 순찰 G6. 프로젝트 호출 파일에 `repository_dispatch` 트리거가 들어가므로 sync-engine으로 세 프로젝트·시험장 호출 파일 갱신 필요.
  - 2.25.0 / 엔진 2.25.0 "같은 이유로 또 멈추면 알림": run이 멈출 때 24시간 안에 같은 이유(주소·번호를 지운 문장)로 멈춘 적이 있으면 `orch:alert` Issue 하나(주인 멘션). 열려 있는 동안 자동 모드는 새 계획을 쓰지 않고 자동 계획도 시작하지 않음, 닫으면 다시. 퀀트 12-06~10 계획 10개가 같은 이유로 멈춘 것을 아무도 몰랐던 일의 재발 방지(`repeat-guard.mjs`).
  - 2.24.0 / 엔진 2.24.0 "스텝별 도구 지정": 엔진이 저장소에 설치된 스킬·에이전트로 스텝마다 쓸 도구를 프롬프트에 정해 줌(화면 스텝은 impeccable 필수, `impact-map` `skillPaths`로 프로젝트 전용 스킬 필수, CI 실패 수정은 build-error-resolver 먼저). 오류로 끝난 호출은 사용에서 뺌. 주간 회고에 30일 안 쓴 도구(뺄 후보). 공통 도구 `engine.commonTools`를 모든 프로젝트에(`sync-engine` 복사, `check-projects` T1·순찰 G5 확인). 사용자 결정(2026-12-11): tdd-workflow·react-build-resolver는 빼지 않음, 모든 프로젝트 공통.
  - 2.23.8 / 엔진 2.23.7 "빠진 설정 알림": 새 프로젝트 설정은 직접 넣기로 함(2026-12-11 사용자 결정). 순찰 G5가 Secret 있음/없음·main 보호 규칙(등록부 `requiredChecks` 비교)을 보고 고칠 곳 링크와 함께 `orch:setup` Issue 하나로 알림, 엔진 라벨은 바로 만듦. 프로젝트 호출 파일은 엔진이 `engine-stable`로 옮겨진 뒤 동기화 PR로 바꿈(먼저 바꾸면 예전 엔진이 모르는 입력이라 실패).
  - 2.23.7 / 엔진 2.23.6 "동시 진행 스텝 기록 지키기": 잠금을 넘겨받은 뒤 정말 자기 것인지 다시 확인(GitHub이 동시 넘겨받기 둘 다 성공으로 답함). 레인 PR 기록이 덮이면 바로 다시 적음.
  - 2.23.6 / 엔진 2.23.5 "멈춘 계획 재개도 하나씩": 자동 모드에서 멈춘 run 재개도 저장소에 하나씩. 다른 run이 진행 중이면 `orch:wait`로 기다렸다가 끝나면 차례로 재개. 멈춘 계획 여러 개에 한꺼번에 `orch:go`를 붙여도 됨.
  - 2.23.5 / 엔진 2.23.4 "막힌 PR 이벤트 빼기": 공개 저장소에서 2026-12-02부터 막힌 `pull_request_target`을 호출 파일에서 뺌. 반영 없이 닫은 최종 PR은 다음 순찰이 취소. `check-projects` E2가 다시 들어오는 걸 막음.
  - 2.23.4 "상황판 저장소 목록 = 등록부": 상황판이 `docs/projects.json`을 읽어 새 프로젝트는 `ORCH_REPOS` 수정 없이 보임.
  - 2.23.3 / 엔진 2.23.3 "동시 실행 기본 켜기": `ORCH_PARALLEL` 기본 2(변수 불필요, `1`·`off`면 끔). 카나리 시험 계획이 두 스텝 동시 실행이고, 동시 실행 없이 끝나면 통과 아님.
  - 2.23.2 / 엔진 2.23.2 "토큰 점검": 순찰 G4가 BOT_PAT 쓰기 권한(틀린 본문 POST — 422면 권한 있음, 아무것도 안 만들어짐)과 만료(응답 헤더, 14일 전)를 보고 문제면 `orch:token` Issue 하나(고치면 닫음, Issues 권한이 없으면 ::error:: 로그만). 카나리는 시작 전 시험장 쓰기 확인. 사용자 결정(2026-12-11): BOT_PAT을 토큰 하나(All repositories·No expiration)로 통일해 다섯 저장소 Secret에 넣기 — 사용자 설정 중.
  - 2.23.1 / 엔진 2.23.1 "동시 실행 보강": 레인 run 상태에 `rev`(저장마다 +1), run 잠금을 풀 때 잠금 기록에 rev를 남기고 다음 잠금은 그보다 낡은 Issue 본문이면 다시 읽고 끝내 낡으면 덮어쓰지 않고 멈춤(대체 검수 참고). plan-next·plan-revise가 모든 스텝에 `paths`·`needs`를 적고, 계획 감사는 빠지면 low, 켰는데 순차면 시작 댓글에 이유. 카나리가 시험장 권한 오류(401·403·404)면 기록 Issue에 고칠 곳을 한 번 남기고 다음 차례에 재시도(2026-12-11 08:49 403이 Actions 실패로만 남아 30분 놓친 일). `ORCH_PARALLEL`은 상황판 스위치가 아님(설명서 8장 바로잡음).
  - 2.23.0 / 엔진 2.23.0 "스텝 동시 실행"(S7): `ORCH_PARALLEL`(기본 1=끔, 최대 4)이 2 이상이고 계획 스텝에 `paths`·`needs`가 있으면 경로가 안 겹치고 서로 기다리지 않는 스텝을 레인으로 동시에 진행. run 상태는 가장 앞 레인을 비추고(`lanes`), 레인 저장은 run 잠금 안에서 다시 읽고 자기 칸만. 겹쳐 못 합치면 그 스텝만 한 번 다시, 두 번째는 중단. 한 레인 중단 = run 중단, 재개 때 레인 PR 닫고 새 시도. 순찰은 레인마다, 새 규칙 L1. 상황판은 "지금 1·2번". 켜기는 사용자 결정.
  - 2.22.0 / 엔진 2.22.0 "순찰 보강"(S5 나머지): 쉬는 시간·일시정지 중 중단된 run은 관문이 열린 뒤 첫 순찰이 PM 진단을 한 번 부름(R15, `unblockAt`). 열린 PM PR이 있으면 순찰이 `pm-merge`를 부름(G3) — 매시 37분 cron 삭제, pm-merge의 기다림 2개는 `TIMERS`로. CI `workflow_run`에 PR이 비면 `orch/` 브랜치로 열린 PR을 찾아 판정, 이벤트 실행은 순찰과 다른 동시 실행 그룹. 순찰이 놓친 일을 이어 가면 `🩺 순찰 보충` 로그 → 회고 `patrol_catch`. 재발 방지는 R15·G3 걸림·안 걸림 예와 흐름 테스트, 동시 실행 그룹 식 점검, pm-merge 기다림 = TIMERS, 보충 로그 문구 = 회고 분류 점검
  - 2.21.0 / 엔진 2.21.0 "순찰 하나로"(개선 14번): 순찰은 `scripts/orch/reconcile.mjs`의 규칙 표(R1~R14·P·G1·G2)와 타이머 표 한 곳으로 '지금 할 일'을 정하고 예전 처리 함수로 실행만 함. 잠자는 `wait.yml`은 순찰을 바로 깨우는 껍데기로(한도 풀린 뒤는 다음 순찰), 중단 시각 `blockedAt`으로 사람 판단 대기·PM 진단 중복 방지. 재발 방지는 규칙별 걸림·안 걸림 예, 설명서 표 대조, 흩어진 타이머·수면·새 cron 금지 테스트
  - 2.20.0 / 엔진 2.20.0 "도구 규칙"(개선 4번): 커밋 단계가 `tool-rules.mjs`로 구현 Claude 실행 기록을 확인 — 검증 명령 0회, `uiPaths` 화면 파일을 바꿨는데 impeccable 안 씀 → 커밋 메시지·스텝 PR·수정 댓글에 `## 도구 규칙 위반 (자동 확인)`, 검수 지시는 이 절이 있으면 FAIL. 화면 경로는 시작 커밋의 impact-map에서 읽음. 근거 자료: 11월 이후 스텝 PR 336개 — 검증 명령은 전부 실행, verification-loop 스킬 13회, 보조 에이전트 0회 → 검수·계획 에이전트 6종 제거(ecc.lock·지시·문서). 프로젝트의 같은 파일·`uiPaths`는 engine-stable 전환 PR에서. 재발 방지 점검: 규칙 판단(tool-rules.test), 배선·뺀 에이전트 재등장 금지(engine-callers.test), 검수 지시(tools.test).
  - 2.19.0 / 엔진 2.19.0 "모델 정책 한 곳 + 토큰 기록"(개선 6번): 계획 작성·감사·스텝 검수·PM 진단·PM PR 대체 검수·회고는 Opus, 계획 수정·아이디어 검토는 Sonnet — 표는 `scripts/orch/models.mjs` POLICY(매뉴얼 7장 표와 같아야 함). 워크플로는 `models.mjs <역할>`/`gate.mjs <역할>`로 모델을 받고 `--model` 직접 쓰기 금지(usage.yml haiku 핑만 예외). Claude 단계마다 `tokens.mjs`가 토큰 한 줄을 실행 요약과 로그 `[orch-tokens]`에 남김(주간 합산은 아직). 재발 방지 점검: 워크플로 모델 직접 쓰기·모델 종류로 gate 호출·정책에 없는 역할·안 쓰는 역할 금지, Claude 단계마다 같은 조건의 토큰 기록, 매뉴얼 표 = POLICY.
  - 2.18.1 / 엔진 2.18.1 "Codex 한도 기억"(사용자 요청 2026-12-11): 직접 Codex 검수가 실패하면 `codex-limits.mjs --until`로 한도가 찼는지·언제 풀리는지 읽어 판정 댓글 `limit_until` → 계획 상태 `codexLimitedUntil`. 그때까지 검수는 바로 Claude(`reviewRoute`), Codex가 구현을 넘겨받지 않음(`pickImpl`). 재발 방지 점검: 한도 기억·다음 커밋 바로 Claude·풀린 뒤 Codex 복귀(flow.test), Claude 판정은 한도를 못 씀·시각 검증(core.test), 한도 계산(limit.test), 워크플로 배선(engine-callers.test)
  - 2.18.0 / 엔진 2.18.0 "CI 시간 줄이기"(개선 S2·S4): ① 엔진 워크플로 10곳의 Codex·Claude CLI를 `scripts/orch/cli-versions.json` 고정 버전으로 `~/.orch-cli`에 설치하고 `actions/cache`로 재사용(실행마다 최신 재설치 없음) ② `ci.yml` screens 잡은 `scripts/orch/screens-needed.mjs`가 바뀐 파일이 모두 `impact-map.json` `screensSkipPaths`일 때 단계만 건너뜀(필수 검사 성공 유지), Playwright 캐시. 프로젝트 `ci.yml`은 엔진 전환 PR에서 같이 바꿈 ③ 2.17.0 검수에서 찾은 테스트 환경 의존(러너의 `ORCH_ENGINE_SHA`가 남아 13건 실패)을 `scripts/orch/test-env.mjs`(npm test가 먼저 불러 `ORCH_*` 삭제)로 막음. 재발 방지 점검: 버전 없는 `npm i -g` 금지·CLI 버전 일치·Codex 사용 전 설치 단계(engine-callers.test), screens 잡 단위 if 금지·판단 뒤 단계 조건(engine-callers.test), 건너뛰기 목록에 화면 경로 금지(screens-needed.test), npm test 의 test-env 선로드·시작 시 `ORCH_*` 없음(engine-callers.test)
  - **2026-12-11 개선 작업 진행 중**: 진단 14개 + 속도 7개를 PR1~PR7로 나눠 적용한다 — 계획·순서는 [docs/IMPROVE_2026-12.md](IMPROVE_2026-12.md). 반영된 것과 남은 것은 그 문서 표를 기준으로 본다.
- 엔진 대기열 PR-A~C: 엔진 2.17.0(#475) Codex 잠금(`refs/orch-lock/codex`)으로 대체되어 진행하지 않는다. idea-review·pm-unblock·plan-next·plan-revise·usage·codex-login(예전 7번 후속)도 같은 버전에서 orch-usage를 벗어났다. 설계는 종료된 기록으로 [ENGINE_QUEUE_PLAN.md](ENGINE_QUEUE_PLAN.md)에 남긴다.
  - PR5 10번: 문서 값 자동 생성 `scripts/gen-docs.mjs`(엔진 버전·등록 프로젝트·연결 판정), 테스트는 구간 최신·필수 구간만
  - 2.17.0 / 엔진 2.17.0 "검수 대기 줄이기"(PR3, 개선 7·8·S5): ① `orch-usage` 공유 그룹을 없애고 Codex 로그인을 쓰는 스텝 앞뒤에만 잠금(`scripts/orch/codex-lock.mjs`, `refs/orch-lock/codex`, 소유자 = Actions run id, 2분 넘고 소유 run이 끝났을 때만 회수) — 기다리던 작업이 취소되지 않음 ② 스텝 검수는 `claude-review`(`reviewer=codex`)로 Codex를 Actions에서 직접 실행, `@codex review`·15분 재촉 없음, 앱 한도·오류는 무시, 직접 검수 ERROR·실패면 Claude 대체, 40분 무판정이면 1회 재요청 ③ PR이 열리거나 수정이 올라오면 바로 검수 요청(S5 일부). 재발 방지 점검: 잠금 앞뒤·`always()` 해제·orch-usage 금지(engine-callers.test, docs Q), 검수자별 판정 분리(core.test·flow.test)
  - 2.16.0 / 엔진 2.16.0 "엔진 한 곳 관리"(PR2): 엔진 본문은 허브에만(`scripts/orch/`·`engine-*.yml`·엔진 액션), 프로젝트는 얇은 호출 파일이 `@engine-stable`을 부름 → 엔진을 고쳐도 프로젝트 동기화 PR 없음. 허브 main 엔진은 `canary.yml`이 시험장(orch-sandbox, `@engine-canary`)에서 1스텝 계획을 끝까지 돌린 뒤에만 `engine-stable`로 옮김(실패면 `[canary] 중단` Issue). run은 시작 때 엔진 커밋을 `engineSha`로 고정. `codex-keepalive`가 Codex 로그인 캐시를 살려 두고 없으면 사람 할 일에 적음. 프로젝트 전환(호출 파일·ci.yml·package.json)은 시험장부터 저장소마다 PR — ORCH_MANUAL 11장 3번
  - 2.15.1 / 엔진 2.15.1: 선행 계획을 기다리던 계획을 취소하면 취소 상태를 남기고 기다리던 다른 계획을 깨움(뒤 계획이 영영 기다리던 문제), 취소했던 계획에 orch:go를 다시 붙이면 새 시작처럼 선행 확인·대기열을 거침(Codex가 프로젝트 동기화 PR에서 찾음)
  - 2.15.0: 상황판 조회 가볍게 — 댓글 0개인 계획·아이디어는 댓글 조회 생략, 댓글 조회는 저장소 한 번 읽기당 동시 4개까지, GitHub 조회는 저장소별 60초 캐시(같은 서버는 쓰기 직후 무효화, `?fresh=1` 은 캐시·Codex 이전 조회 우회, 응답 저장소마다 `readAt`, 일부 조회 실패 결과는 저장 안 함. 인스턴스가 여러 개면 다른 화면은 최대 60초 늦을 수 있음)
  - 2.14.0 / 엔진 2.15.0 "멈춤·헛실행 줄이기"(PR1): ① 대체 검수 판정은 이번 검수 요청 이후 것만 읽음(재개 뒤 예전 ERROR로 다시 멈추던 Quant 9건), ERROR·판정 없는 실패는 같은 커밋 자동 1회 재요청, 검수 지시 '판정 파일 먼저'·허용 명령에 npm run·npx tsc·pytest ② 최종 재검수가 멈춘 run을 재개하면 rechecking으로 복원 ③ plan-review는 gate 잡이 먼저 걸러 공유 대기 칸 헛차지 없음 ④ 스텝 2개 이하 + high 지적 없음 → 감사 1회 ⑤ 자동 모드에서 새 계획은 저장소에 하나씩(시작 잠금 `scripts/orch/lock.mjs`, `refs/orch-lock/start`) ⑥ 허브 usage 3시간마다
  - 2.13.1 (2026-12-07 사용자 요청): 프로젝트 카드 링크 문구를 라벨과 상관없이 '대시보드 열기'로 통일. Personal-dashboard 운영 주소는 https://private-dashboard-ivory.vercel.app. 새 프로젝트는 첫 운영 배포 뒤 저장소 Website에 주소를 넣으면 링크 자동(NEW_PROJECT 11번).
  - 엔진 2.14.1: `after`로 기다리던(orch:wait) 계획에 orch:cancel을 붙이면 대기를 풀고 시작하지 않음(전에는 run 상태가 없어 아무 일도 안 일어남 — ai-teaching #217~#221)
  - 엔진 2.14.0: 조용한 멈춤 막기 — GitHub 500·429·연결 끊김에 되풀이해도 안전한 요청(GET·PATCH·PUT·DELETE)을 최대 3번 재시도, 스텝 PR이 합쳐진 지 10분이 지났는데 상태가 '검수 중'이면 순찰이 다음 스텝으로 넘김(Quant #213이 5일 멈춘 원인, 막 합쳐진 PR은 정상 처리와 겹치지 않게 그대로), 판정할 수 없는 검수는 2시간 뒤 중단, 자동 모드 중단 진단을 Codex 한도·OFF면 Claude(Opus)가 대신(pm-unblock, 일시정지·시간대 관문 적용)
  - 엔진 2.13.0 (ai-teaching 2026-12-06 지연 원인 정리): ① 수정 회차에 검수 지적이 SUMMARY뿐이면 빈 커밋으로 반영(전에는 '새 커밋 없음'으로 중단) ② 구현 지시에 SUMMARY 자리표시자 금지·못 돌린 검사는 'CI 결과로 확인'으로 적게, 검수 지시에 'SUMMARY는 커밋 메시지로 옮겨짐 — 파일 없음으로 FAIL 금지' ③ 계획 `after`(선행 계획 번호) + `orch:wait` 라벨: 선행 계획이 끝나면 자동 시작(전에는 선행 결과가 main에 없어 구현 AI가 중단)
  - 엔진 2.12.1: Codex는 PR을 열 때만 스스로 검수하므로, pm-merge가 PM PR의 새 커밋에 `@codex review`를 한 번 요청하고 30분 무응답이면 Claude(Opus) 대체 검수로 넘김(전에는 'Codex 검수 대기'로 무한 대기)
  - 엔진 2.12.0(2026-12-05 사용자 요청): ① pm-merge — Codex 지적을 Claude(Opus)가 재판정, 모두 오탐이면 자동 반영 ② 사람 판단을 기다리는 run(중단 30분 경과)은 다음 계획을 막지 않고, 다음 계획은 그 run과 겹치지 않는 일로 씀
  - 엔진 2.11.1: pm-merge가 Claude 대체 검수를 부를 때 BOT_PAT(Actions 권한 없음, 403) 대신 워크플로 토큰을 쓰고, 디스패치 성공 뒤에만 요청 표시, 90분 판정 없으면 재요청
  - 엔진 2.11.0 PM PR 자동 반영(`pm-merge.yml`, 2026-12-05 사용자 요청 "머지 자동이잖어"): PM이 올린 PR에 라벨 `orch:pm`을 붙이면 CI 통과 + 그 head의 Codex 검수 지적 없음일 때 엔진이 BOT_PAT로 squash 반영. 운영 DB 마이그레이션·주문 코드는 건너뛰고 사람 반영 댓글
  - 엔진 2.10.1: 충돌 해결(mergeMain) 실패는 최종 PR을 살린 final 중단, package.json·lock 충돌은 Claude에게 안 넘김
  - 엔진 2.10.0 (2026-12-05 PM 점검·회고 집계 결과): ① 자동 모드에서 final-sync가 못 푼 최종 PR 충돌은 Claude에게 한 번 맡김(main을 run 브랜치에 병합해 두고 양쪽 살려 해결 → 병합 커밋 → CI 재판정, 보호 경로 충돌은 제외) ② 충돌로 멈춘 run을 orch:go로 재개하면 자동 모드에서는 위험도와 무관하게 자동 반영 경로로(사용자 반영 대기로 바뀌던 버그) ③ 계획 단위 model은 첫 수정 회차에 안 씀 ④ lintPlan: 스텝이 계획 본문을 참조하면 REVISE ⑤ ntfy 알림 코드 제거
  - 2.10.0 주간 회고(#419): 허브 전용 `retro.yml`(일 01:00 KST + 3시간 점검) + `scripts/retro.mjs`(엔진 밖 허브 스크립트라 프로젝트 동기화 불필요). 등록부 전체 프로젝트 7일 지표 → Codex 의견 → Claude 종합 → `[retro]` Issue, 근거 충분한 개선안 최대 5개 `[idea]` 자동 등록, PM 브리핑 카드. Claude 한도면 해제 시각에 재실행(after), Codex는 48시간 유예
  - 2.9.3 Codex 사용량 실시간: 상황판 전용 Codex 로그인(기기 코드, `codex login --device-auth`와 같은 흐름)을 `CONTROL_ADMIN_TOKEN` 파생 키로 암호화해 허브 Variable `CODEX_LIVE_AUTH`에 보관, `wham/usage` 직접 조회(`src/lib/orch/codexLive.ts`). 엔진 Actions 로그인과 세션이 달라 갱신 충돌 없음. 비공식 경로라 운영 확인 필요
  - 2.9.2 Claude 사용량 실시간(2026-12-05 사용자 요청 "잘되면 반영, 안되면 말고", 운영 동작 확인됨): 상황판 서버가 `ORCH_CLAUDE_TOKEN`(Vercel)으로 `/api/oauth/usage` → 거절 시 Haiku 1토큰 응답 헤더로 바로 읽음(`src/lib/orch/liveUsage.ts`, GET 60초 캐시, '지금 확인'은 강제). 실패하면 정시 스냅샷 유지. 두 경로 모두 비공식
  - 2.9.1 수정 작업 대기열 정리(#416): 일반 Claude 수정은 `orch-usage` 대기열 밖. 수정 작업 중에는 Codex 원인 분석이 붙은 수정만 계속 대기열을 쓰고, 계획 감사·Codex 구현 등 다른 작업의 대기열 동작은 그대로(남은 분리는 2.17.0 Codex 잠금으로 대체)
  - 2.9.0 프로젝트 표준화(#398): 새 PM 세션 필수 조회(ORCH_MANUAL 0장), 등록부 `docs/projects.json` + 점검 `scripts/check-projects.mjs`, 엔진 동기화 `scripts/sync-engine.mjs`·버전 `scripts/orch/VERSION`, 스위치 관문 `scripts/orch/gate.mjs`, 구조 변경 정합성 CI `scripts/orch/doc-sync.mjs` + 저장소별 `docs/impact-map.json`(ORCH_MANUAL 11장), 설정 지도(8장 표), 연결 판정(NEW_PROJECT 1장)
  - 2.6.0 자동 모드(`ORCH_AUTO`): 감사 통과 시 바로 시작, 감사 지적은 PM이 자동 반영, 최종 반영도 자동. 사용량 한도면 풀릴 때까지 대기 후 재개
  - 2.7.0 다음 계획 자동 작성: run이 끝나면 Codex 사전 분석 → PM이 로드맵 기준으로 다음 계획을 써서 감사·시작까지. 사람 할 일은 '사람 할 일' Issue에 쌓음
  - 2.8.0 Codex 개발 대체·원인 분석·단계 통합 검수: Claude 한도 때 Codex가 구현·수정·계획을 이어서 함, 2번 떨어진 스텝은 Codex가 근본 원인 분석, 단계가 끝나 보이면 Codex 단계 통합 검수
  - 2.8.1 Codex 임시 통과 → Claude 재검수: Codex가 만들고 Codex가 검수한 스텝은 임시 통과, 최종 반영 전에 Claude(Opus)가 다시 검수
  - 2.8.2 멈춤 즉시 진단·보안 점검표: 멈춤 즉시 해제(#342)는 자동 모드(`ORCH_AUTO`)와 Codex(`ORCH_CODEX`)가 켜져 있을 때만 Codex PM이 바로 진단하고, 자동으로 풀 수 있다고 판단할 때만 재개(아니면 Issue에 사람 판단 요청). 최종 PR 문제와 run당 자동 재개 3회 소진은 사람 판단. 보안 정식 점검표 `docs/SECURITY_CHECKLIST.md`
  - 2.8.3 바로 배포 표시·앱 링크 환경변수: 서버 변수 `ORCH_APP_URLS`로 다른 프로젝트 카드의 '화면 열기' 주소를 받음(roadmap.json app 보다 우선), 태그 `prod-deployed`가 없는 저장소 표시를 따로 함
  - 2.8.4 배포 문구 통일: 프로젝트 카드 머리를 '배포 완료'(모두 배포된 상태)·'배포 대기 N'·'배포 대기 ?'(읽기 실패) 세 가지로 통일
  - 2.8.5 배포 대기 수 기준 통일: 카드의 '배포 대기 N'을 deploy 워크플로와 같은 first-parent 커밋 수(머지·squash·직접 커밋 각각 1개)로 셈
  - 2.8.6 Fable 스위치(ORCH_FABLE, #374 엔진 · #378 상황판)
  - 2.8.7 지금 일하는 AI에 Actions 작업(#393): 실험실 설계·판정·아이디어 검토(Fable)와 AI 브리프(Opus)도 표시, Fable OFF면 Opus 줄
  - 2.8.8 지금 일하는 AI 조회 보완: 진행 중·대기 중 조회 중 하나가 실패해도 나머지 표시, 같은 실행은 한 번만
  - 이전(2.5.0까지):
  - 홈 프로젝트 카드: 접기, 진행 단계 완료/전체 표시, 계획·개발·통합 칸 안에 단계별 세부 할 일 (#303 #308 #312)
  - AI 팀 탭: '지금 일하는 AI', 스위치를 모든 프로젝트에 한 번에 적용 (#317)
  - 구조 탭: 프로젝트별 접기 카드(머리 = 목적), 각 저장소 `docs/architecture.json`을 읽어 표시 (#317)
  - 새 프로젝트 표준 절차 `docs/NEW_PROJECT.md` (#317)
- ai-orchestrator 로드맵: setup 0.1~0.20 모두 done/na. 확장 6.1~6.5 는 사용자가 요청할 때만 계획한다(na). 그래서 이 저장소는 사용자 요청이나 검수 지적이 없으면 자동 다음 계획에서 고를 로드맵 일이 없다. 남은 일은 아래 다음 할 일을 따른다.
- 등록 프로젝트(`docs/projects.json` — 상황판도 이 목록을 읽음, 2026-12-11): <!-- gen:projects -->`jonghee1998/ai-orchestrator`, `jonghee1998/Personal-dashboard`, `jonghee1998/Quant-Auto-Trade`, `jonghee1998/ai-teaching`<!-- /gen:projects --> (`ai-teaching`은 2026-12-04 추가). 연결 판정 기록도 그 파일에 있다. <!-- gen:connection -->연결 판정(check-projects C1): 실행 기록 4/4곳, 제어 기록 0/4곳, 제어 미확인 4곳, C1 ⚠️<!-- /gen:connection --> (제어 = 스위치 전체 일시정지·재개 시험).
- 2026-11-24: `plan-review.mjs`가 정규화된 계획의 `null` 필드(`model: null`)를 감사 프롬프트에 그대로 보여 줘서 Codex가 매번 'high' 오탐을 냈다. 프롬프트에서 `null` 필드를 빼도록 고쳤다(이 커밋).
- 2026-11-24: 엔진에 `pull_request_target: closed`를 추가했다(#324, Personal-dashboard #21). orch/* PR을 사용자가 Merge하거나 닫으면 순찰을 기다리지 않고 바로 완료·취소 처리한다. 순찰은 7·27·47분으로 옮겼다. GitHub가 정기 실행을 자주 건너뛰기 때문이다(이 저장소는 하루 약 4회). Personal-dashboard #20 Merge 2초 뒤 완료되는 것을 확인했다. → 2026-12-11 뺐다: 공개 저장소에서 2026-12-02부터 GitHub이 이 이벤트를 막아 12-03부터 모든 저장소에서 startup_failure만 났다. 반영은 push(main)가 바로, 반영 없는 닫힘은 순찰이 챙긴다.
- Personal-dashboard #15(5단계 전반)가 끝났다(#20 반영).
- Personal-dashboard 5단계(CI Postgres로 개발 DB 검증 대체)·6단계(수신 API 재설계)는 그 저장소에서 끝났다(로드맵 1~12단계 done): https://github.com/jonghee1998/Personal-dashboard/blob/main/docs/roadmap.json
- 사용량: Claude 7일 구간 소모가 빠르다(하루 약 20%). Codex는 여유가 있다.
- Supabase 무료 플랜은 계정 전체에서 활성 프로젝트 2개까지다. 지금 활성: ai-orchestrator(Personal-os 조직), Personal-dashboard 운영. 개발용 프로젝트는 일시정지 상태다.

## 장애·원인
- 2026-12-11: 퀀트 #384 Step 2가 `.claude/skills/quant-research/SKILL.md` 8줄을 고치려다 쓰기 거부로 멈춤(16:40~, 사람 판단 대기). 원인: 계획이 구현 AI가 쓸 수 없는 `.claude/` 파일을 done_when에 넣었고, 감사·자동 검사가 이를 몰랐음. 조치: 엔진 2.75.0 `lintPlan`이 paths·done_when 속 `.claude/`·`.github/`·`scripts/orch/`를 잡고, 계획·구현 지시에 읽기만 된다고 적음. 쓰기 막힘은 그대로(보안). 재발 방지: `core.test`·`plan-next.test` 2.75.0.
- 2026-12-11: 허브(19:44)·개인 대시보드(18:30) 순찰이 엔진 내려받기 단계에서 403 한 번에 실패(12-08 이후 이 2건). 원인: 허브 엔진을 받는 `git fetch`에 다시 시도가 없었음. 조치: 엔진 2.74.0 — 엔진 워크플로 10개, 13곳에 세 번 다시 시도. 재발 방지: `workflow-lint.test`.
- 2026-12-11: 허브 자동 계획 #508이 이미 2.47.0으로 된 매일 건강 점검을 다시 계획함(감사·G7 다시 부르기까지 Claude 사용). 원인: 인수인계 '다음 할 일'이 낡았고, 계획 작성·감사가 이미 된 일인지 확인하지 않음. 조치: 엔진 2.72.0(plan-next·plan-review가 코드·패치노트로 확인, 낡은 항목은 사람 할 일로 알림), 낡은 항목 정리, #508 닫음. 재발 방지: `plan-next.test`·`plan-review.test` 2.72.0.
- 2026-12-05~11: ai-teaching 자동 계획 #155가 감사 '수정 필요' 뒤 수정 실행 취소로 6일 멈춰 다음 계획을 막음. 원인: 순찰이 시작 전 계획을 보지 않음. 조치: 엔진 2.63.0 G7. 재발 방지: `reconcile.test` G7, `flow.test` G7.
- 2026-12-11: Quant 구조 문서(`architecture.json`)가 11-25 이후 안 바뀌어 새 모듈 7개(kr·tax·dl·forecast·brief·app/news·app/lab)가 상황판 구조 탭에 없었음. PD도 `components/dashboard`·`lib/card-bill` 빠짐. 원인: 영향 규칙 `must`는 여러 문서 중 하나만 바뀌어도 통과하고, 새 폴더를 보는 규칙이 없었음. 조치: 엔진 2.27.0 구조 지도(새 모듈은 구조 문서에 경로 필수). 재발 방지: `doc-sync.test` 구조 지도 2개, `check-projects` D4.
- 2026-12-11: 새 화면을 만들 때 화면 테스트가 그 화면을 열도록 하는 규칙이 없었음(ai-teaching 관리자 화면 3개 안 엶, Quant는 화면 테스트 자체 없음). 조치: 엔진 2.46.0 새 화면은 화면 테스트에. 재발 방지: `screen-routes.test` 4개, `check-projects` U3.
- 2026-12-11: 7일 동안 최종 PR 합치기에서 ⛔ "405 Merge already in progress" 5건이 났고 곧 🏁 완료가 와서 거짓 경보였음. 원인: 같은 PR을 다른 실행이 합치는 중이면 GitHub이 405를 주는데 엔진이 바로 멈춤 처리. 조치: 엔진 2.26.1 잠깐 다시 확인 후 안 막음. 같은 판에서 pytest만 돌린 스텝이 도구 규칙 "검증 안 함"으로 잘못 걸릴 수 있던 것(2.20.0부터)도 고침. 재발 방지: `flow.test` "2.26.1", `tools.test` Python 명령, 변이 확인.
- 2026-12-11: 주간 회고가 매주 돌았는데도 퀀트 순찰 부족·실행 실패·계획 10개 연속 멈춤을 못 잡았고, 낸 [idea]도 아무도 결정하지 않은 채 쌓였음. 원인: 회고가 엔진 댓글만 셌고(Actions 실패·건너뛴 cron은 안 보임), 일이 적은 주를 '데이터 부족'으로 넘겼고, [idea]가 소유자 토큰으로 올라가 본인 알림이 없었고, 다음 주에 제안이 어떻게 됐는지 세지 않았음. 2.27.0에서 Actions 집계·운영 경고·계획 초안·주인 댓글·반영률로 고침
- 2026-12-11: Quant-Auto-Trade 순찰(`orchestrator.yml` 정기 실행)이 12-02~11 하루 72번 중 1~3번만 돌았음(GitHub cron 건너뜀). 원인: 순찰이 GitHub cron 하나에만 기대었음. 조치: 엔진 2.26.0 허브 순찰 지킴이(`keeper.yml`, 20분마다 `repository_dispatch`). 횟수 부족 알림은 매일 건강 점검에서.
- 2026-12-11: Quant-Auto-Trade에서 12-06~10 계획 10개가 하나씩 같은 이유("Claude 대체 검수가 판정을 내지 못했습니다")로 멈췄는데 5일 동안 아무도 몰랐음. 원인: 중단은 run마다 ⛔ 댓글만 남기고, 자동 모드는 다음 계획을 계속 시작했으며, 주간 회고는 주 1회라 창이 닫힌 뒤 시작된 일을 못 봄. 조치: 엔진 2.25.0 반복 중단 알림(`orch:alert`, 열려 있으면 자동 새 계획 멈춤). 나머지(순찰 시계·회고 보강·매일 점검)는 이어서.
- 2026-12-11: 설정 점검을 만들며 main 보호 규칙을 읽어 보니 Quant-Auto-Trade main의 필수 검사가 `test` 하나뿐이었음(등록부는 `test`·`pii`·`screens`·`db`). 원인: 새 프로젝트 설정이 사람 손 작업인데 빠진 것을 알려 주는 곳이 없었음. 조치: 엔진 2.23.7 순찰 G5(`setup-check.mjs`)가 Secret·main 보호 규칙·라벨을 보고 `orch:setup` Issue로 알림. 재발 방지: `setup-check.test`(규칙·Secret·라벨 판정, 엔진 워크플로가 Secret 값을 넘기지 않음), `flow.test`(Issue 하나 열고·유지·닫기, 예전 호출 파일은 조용, 목록 못 읽으면 안 닫음), 변이 확인.
- 2026-12-11: 엔진 카나리(시험장 #52)에서 동시에 연 Step 1·2 PR 중 Step 1 PR #54의 기록이 사라져 21분 동안 검수 요청이 없었음(순찰 R6이 복구). 원인: 두 레인이 같은 순간 빈 run 잠금을 넘겨받았고 GitHub이 두 ref 갱신을 둘 다 성공으로 답해 둘 다 저장, 나중 저장이 앞 레인 기록을 덮음(잠금 기록에 Step 1의 두 번째 잠금이 없음). 조치: 엔진 2.23.6 잠금 넘겨받기 확인(`lock.mjs` confirm), 레인 PR 기록 저장 뒤 확인·다시 적기, 잠금 풀기 거절을 로그에 남김. 재발 방지: `lock.test`(동시 넘겨받기 둘 다 성공하는 가짜 저장소, 확인 못 한 잠금 돌려주기), `flow.test`(덮인 PR 기록을 바로 다시 적음), 변이 확인.
- 2026-12-11: Quant-Auto-Trade 멈춘 계획 9개를 재개하려다, 자동 모드의 "계획은 저장소에 하나씩" 규칙이 새 시작에만 걸리고 재개(`orch:go`)는 그냥 지나가는 걸 발견(한꺼번에 붙이면 9개가 동시에 돌았을 것). 조치: 엔진 2.23.5에서 재개도 같은 시작 잠금·대기열을 거침. 재발 방지: `flow.test` 재개 대기·동시 재개·취소·서로 기다리기 테스트.
- 2026-12-11: 허브·3개 프로젝트·시험장의 `orchestrator`·`pm-merge`가 `pull_request_target`으로 깰 때마다 startup_failure(2026-12-03부터, 11-27까지는 성공). 원인: GitHub이 2026-12-02부터 공개 저장소의 `pull_request_target`을 기본으로 막음(github.blog changelog 2026-11-02). 다른 경로(push·CI 완료·댓글·순찰)가 대신 돌아 반영은 됐지만 실패 기록만 쌓였고 아무도 못 봄. 조치: 호출 파일에서 이 이벤트를 뺌. 재발 방지: `engine-callers.test`(허브 워크플로에 이 트리거 없음), `check-projects` E2(어느 저장소든 이 트리거를 쓰면 ❌).
- 2026-12-01: Quant-Auto-Trade #186 최종 PR #193이 main과 `docs/DATA_SOURCES.md`에서 충돌해 중단 → 원인: run 도중 다른 PR이 같은 문서 줄을 바꿈(문서 갱신이 같은 작업에 묶이지 않음). 조치: PM이 병합 해결 후 `orch:go`. 재발 방지: ORCH_MANUAL 11장(구조 변경 = 한 작업) + CI `doc-sync`.
- 2026-12-01: Quant-Auto-Trade 엔진 밖 AI 워크플로(`brief`·`lab-fable`·`lab-idea`)가 전체 일시정지·Opus OFF·시간대를 무시 → 원인: 스위치 판정이 엔진 안에만 있었음. 조치: 공통 관문 `scripts/orch/gate.mjs`, `check-projects.mjs` E4가 감시.

## 결정한 것 (사용자)
- 작업 순서는 계획 → 감사 → 시작 → 구현·검수 → 반영이고, 시작·반영 조건은 모드별로 다르다. 자동 모드 꺼짐: 사용자가 `orch:go`로 시작하고, 위험한 최종 PR은 사용자가 Merge한다. 자동 모드(`ORCH_AUTO`) 켜짐: 감사 OK, 고칠 것 없음 판단, 마지막 라운드 때 자동 시작한다(마지막 라운드는 고친 계획이 유효하지 않아도 원래 계획으로 시작, 그 전 라운드에서 고친 계획이 유효하지 않으면 멈춤). 최종 PR은 위험과 상관없이 CI 통과 후 자동 반영한다. 화면이나 구조는 먼저 보여 주고 확인받은 뒤 작업한다.
- 사용자에게 무언가 해 달라고 요청할 때는 항상 링크를 같이 준다.
- 새 프로젝트는 `docs/NEW_PROJECT.md` 4단계를 따른다: 기본 환경 → 진행 단계 → 구조 확인 → 작업 시작.
- AI ON/OFF 스위치는 상황판 한 곳에서 모든 프로젝트에 적용한다.
- 검수는 Codex가 기본이고, Codex를 쓸 수 없으면 Opus가 대신한다. 구현은 Claude(Sonnet·Opus)가 한다 — 단, Claude 사용량 한도일 때 `ORCH_CODEX`·`ORCH_CODEX_DEV` 가 둘 다 켜져 있으면 Codex가 구현·수정을 대신한다. 그 스텝은 Claude를 쓸 수 있으면 Claude(Opus)가 독립 검수하고, Claude도 한도라 Codex가 검수해 임시 통과한 스텝만 최종 반영 전에 Claude가 다시 검수한다.
- 토큰 절약은 일단 PM 쪽 낭비를 줄이는 방식으로 한다(2026-11-24). 계획을 처음부터 꼼꼼히 써서 감사 라운드를 줄이고, 쉬운 스텝은 Sonnet으로 지정한다. Codex 구현 참여는 보류 — 단, Claude 한도 때만 Codex가 구현 대체(#329, `ORCH_CODEX_DEV`).
- 보호 경로(`.github/`, `scripts/orch/`) 변경은 PM이 브랜치 → PR로 올린다(main 직접 push 금지, 2026-11-24).
- 반영 권한(2026-12-03 확정, 11-25 결정 반영): PM이 올린 PR(보호 경로·엔진 포함)은 CI 통과 + Codex(불가 시 Opus) 검수 지적 없음이면 **PM이 직접 반영**한다. Codex 지적이 있으면 Claude(Opus)가 재판정해 모두 오탐일 때 반영한다(2026-12-05 사용자 결정, 엔진 2.12.0). **PM PR에는 항상 라벨 `orch:pm`을 붙인다** — 대화 세션은 반영 권한이 막혀 있으므로 엔진(`pm-merge`)이 조건을 확인해 반영한다(2026-12-05). 사용자가 반영하는 경우는 (1) 실전 매매·주문 코드 변경, (2) 운영 DB 적용·운영 배포 되돌리기처럼 저장소 밖 운영 작업뿐이다. PR에 커밋을 더 올리기 전에 이미 반영됐는지 먼저 확인한다.
- 운영 배포는 반영 10개마다 한다. 바로 보려면 deploy 워크플로를 수동으로 실행한다.
- 주간 회고 개선안(2026-12-05): 회고가 올린 `[idea]`를 계획으로 반영할 때 패치노트 항목에 '(주간 회고)'를 붙이고 회고 Issue를 링크한다. 다음 회고가 효과를 확인한다.
- 확장 6.1~6.5 는 사용자가 요청할 때만 계획한다(2026-11-25 사용자 결정). 로드맵에서는 `na`(나중에)로 두었고 #355 는 진행하지 않고 닫았다.
- 새 프로젝트는 사용자 손을 최소로(2026-12-11): 동시 실행은 엔진 기본, 상황판 저장소 목록은 등록부 `docs/projects.json`에서 읽어 서버 설정 `ORCH_REPOS`를 고치지 않는다. 비밀값·main 보호는 설정 토큰으로 자동으로 넣지 않고 사람이 직접 넣으며, 빠진 것은 순찰 G5(`orch:setup` Issue)가 알린다(2026-12-11 사용자 결정, 엔진 2.23.7).

## 계획 작성 체크리스트 (감사 1라운드 통과 목표, 2026-11-24 결정)
계획 감사가 3라운드까지 가면 Claude 사용량이 많이 든다. 계획을 올리기 전에 PM이 아래를 직접 확인한다. 아래 항목은 오늘 감사에서 반복된 지적이다.
1. **실제 코드 확인**: 언급하는 파일·함수·줄 번호를 실제로 열어 보고 쓴다. 테스트 위치(`*.test.ts` 파일명), 기존 하네스(예: `github.test.ts`의 라우트 하네스), 화면 테스트 fixture 구조까지 확인한다.
2. **기존 테스트와 충돌**: 바뀌는 기대값을 `run.mjs`·fixture·forbid 문구에서 찾아서, '기존 검사는 위치만 옮기고 약화 금지, SUMMARY 기록'으로 미리 적는다.
3. **검증 가능한 완료 기준**: `done_when`은 기계로 확인 가능하게 쓴다. CI 잡 이름, 단언 내용, SQLSTATE, HTTP 코드, 호출 0회 같은 수준까지 적는다. 구현 환경에서 못 돌리는 것(psql 등)은 어느 CI 잡이 확인하는지 적는다.
4. **실패·경계 경우**: 부분 실패, 읽기 실패, 빈 입력, 토큰 없음, 재실행(멱등), 문자열 길이·좌표 상한을 미리 정한다.
5. **보호 경로와 선행 조건**: `.github/`·`scripts/orch/` 변경이 필요하면 PM이 먼저 PR로 반영하고, 계획에 '시작 조건: PR #N 반영(main SHA)'을 적는다.
6. **위험도**: DB·인증·워크플로·운영 설정을 건드리면 `auto_merge: false`로 한다(자동 모드 OFF일 때만 사람 머지를 강제하고, 자동 모드 ON이면 효과가 없다). 쉬운 스텝은 `"model": "claude-sonnet-…"` 대신 범위를 작게 나눠 Sonnet이 자동 선택되게 한다(위험 문구 남발 금지).
7. **보안·공개 저장소**: 로그·오류 메시지에 주소나 비밀값이 나오지 않게 하고, fixture·예시는 가짜 값만 쓴다.
8. 스텝 하나가 너무 크면(스키마+API+UI+문서) 나눈다. 데이터 계층과 화면은 분리한다.
9. **스텝 지시는 그 자체로 완결**(2026-12-05 회고): 구현 AI는 전체 목표와 자기 스텝 task만 받고 계획 Issue 본문은 받지 않는다. '이 계획 본문의 확정 구성' 같은 참조 대신 확정안·본보기·수치를 task에 직접 쓴다(`lintPlan`이 자동으로 걸러 REVISE).
10. **계획 전체 `model`은 쓰지 않는다**(2026-12-05 회고): 계획 단위 `"model": "opus"` 때문에 한 주 수정 41회 중 36회가 Opus였다. 어려운 스텝에만 스텝 단위 `model`을 쓴다. 엔진도 계획 단위 model은 첫 수정 회차에는 적용하지 않는다.
11. **주간 회고 개선안을 반영할 때** 패치노트 항목에 '(주간 회고)'를 붙이고 회고 Issue를 링크한다.
12. **`paths`·`needs`는 모든 스텝에**(2026-12-11, 엔진 2.23.1): 스텝이 바꿀 파일·폴더(테스트·문서 포함)를 `paths`에, 먼저 끝나야 할 스텝 id를 `needs`에(없으면 `[]`) 적는다. 같은 파일(공용 타입·설정·`package.json`·문서 목차)을 바꾸는 스텝·앞 스텝 결과를 쓰는 스텝은 `needs`로 잇는다. 빠지면 `ORCH_PARALLEL`을 켜도 한 스텝씩 돈다.

## 다음 할 일
1. 사소한 것(나중에): 상황판 화면 다듬기는 사용자가 정리해서 줄 예정이다.
- 지운 것(2026-12-12, 이미 됨): 회고 개선안 → 계획 초안(상황판 2.27.0 `retro.mjs`가 [idea] 본문에 계획 초안·반영률), 배포 실행 요약이 태그 없을 때 업데이트 N개라고 적던 것(상황판 2.73.0), plan-next 로드맵 끝난 경우 분기(엔진 2.72.0), 프로젝트 호출 파일 `orch-patrol` 동기화(세 프로젝트 호출 파일에 있음, 순찰 지킴이 깨우기 프로젝트마다 5/5), 매일 건강 점검 워크플로(2.47.0 `scripts/health.mjs`, 3시간마다 `[health]`), 회고 순찰 집계 코드 주석 버전 정정(2.26.2, docs T3로 고정). 낡은 항목 때문에 허브 자동 계획 #508이 2.47.0을 다시 만들려 했다.
