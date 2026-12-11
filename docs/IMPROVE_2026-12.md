# 엔진 개선 계획 (2026-12 진단 14개 + 속도 7개)

_작성: 2026-12-11 PM(Claude). 근거: 구조 진단 문서(2026-12-11), 회고 #453, 실행 기록. 사용자 결정: "하나씩 싹 해야지", "속도관련된 모든 개선사항도 다 작업에 붙여. 쿼트 저것도 고치구" (2026-12-11)._

순서는 **계획(이 문서) → Codex 감사(이 PR) → PR 단위 반영**이다. 각 PR은 `orch:pm` 라벨, CI + Codex(불가 시 Opus) 검수 통과 뒤 pm-merge가 반영한다.
모든 엔진 PR은 ORCH_MANUAL 11장대로 `scripts/orch/VERSION`·`docs/ORCH_MANUAL.md`·`docs/NEW_PROJECT.md`(해당 시)·`docs/PM_HANDOFF.md`·패치노트(`src/lib/patchnotes.ts`)·테스트를 같이 바꾼다.

## 진행 상황

| PR | 상태 | 반영 |
| --- | --- | --- |
| PR1 | 반영 | #461 (엔진 2.15.0·상황판 2.14.0) |
| PR2 | 반영 | #469 (엔진 2.16.0), 동기화 #465 (2.15.1) |
| PR3 | 반영 | 7·8·S5 검수 요청 #475 (엔진 2.17.0), 6번 #478 (엔진 2.19.0), 사용자 요청 Codex 한도 기억 #477 (2.18.1) |
| PR4 | 반영 | S2·S4 #476 (엔진 2.18.0), 4번 #479 (엔진 2.20.0) |
| PR5 | 반영 | 12번 #467 (상황판 2.15.0), 10번 #474 (`scripts/gen-docs.mjs`) |
| PR6 | 반영 | 14번 순찰 하나로 #480 (엔진 2.21.0), S5 나머지 #481 (엔진 2.22.0) |
| PR7 | 반영 | S7 스텝 동시 실행 (엔진 2.23.0) |

13번: 토큰 하나(All repositories·No expiration)로 통일하기로 결정(2026-12-11, GitHub App 은 미룸). 새 토큰 발급·5개 저장소 Secret 교체·옛 토큰 폐기는 사용자 작업 대기이고 [BOT_PAT.md](BOT_PAT.md) 3절 교체 순서를 따른다. 저장소 공개 여부는 별도 사용자 결정 대기.

## 번호 대응

| 번호 | 내용 | PR |
| --- | --- | --- |
| S1 | 재개해도 옛 ERROR 판정을 다시 읽고 멈추는 버그 + 대체 검수가 판정 파일을 못 남기는 문제 | PR1 |
| 2 | plan-review 헛실행 | PR1 |
| 5 | 같은 저장소 계획 동시 진행 → 충돌 | PR1 |
| 11 | 불필요 실행(usage 매시, sandbox 정기 실행) | PR1(usage)·PR2(sandbox) |
| 1 + 9 | 엔진 단일 소스화 + 카나리 | PR2 |
| 3 | Codex 로그인 7일 삭제 | PR2 |
| 7 | Codex 대기 1칸 → 잠금 + 재시도 | PR3 |
| 8 | 스텝 검수를 Actions 안 `codex exec`로 | PR3 |
| 6 | Claude 모델 정책 한 곳 + 사용량 기록 | PR3 다음(순서 변경, 아래) |
| 4 | 도구 사용 규칙(필수 호출 + 기록 확인) | PR4 |
| S2·S4 | CI 화면 테스트 시간, 실행마다 CLI 재설치 | PR4(엔진 2.18.0, 4번보다 먼저 — 아래) |
| S3 | Codex 검수 대기 (= 8번) | PR3 |
| 10 | 문서 값 자동 생성, 테스트는 구조만 | PR5 |
| 12 | 상황판 조회 캐시 | PR5 |
| 14 | 복구 타이머 → 순찰 하나(재조정) | PR6 |
| S5 | 다음 일 즉시 깨우기(순찰 20분·cron 누락 대기 제거) | PR3(검수 요청 부분)·PR6(나머지) |
| S6 | 작은 계획은 감사 1라운드 | PR1 |
| S7 | 서로 다른 파일을 건드리는 스텝 동시 실행 | PR7(마지막) |
| 13 | BOT_PAT 교체·저장소 공개 여부 | 토큰 통일 결정 완료 · 교체·공개 여부는 사용자 |

## PR1 — 엔진 2.15.0 "멈춤·헛실행 줄이기"

1. **S1 재개 버그**: `claudeReviewVerdict(comments, sha, since)`가 `since`(이번 검수 요청 시각 `reviewRequestedAt`) 이전 댓글을 무시한다. `main.mjs` 스텝 검수(307~333줄)와 최종 재검수(499줄)는 `st.claudeReviewFor === head`일 때만 판정을 읽고, 아니면 'none'으로 보고 새로 디스패치한다. 재개(225줄)는 이미 `claudeReviewFor: null`로 되돌리므로 스텝 검수는 재개 뒤 새 검수가 실제로 돈다.
   - **최종 재검수 재개**(감사 지적): 최종 PR 재검수가 `blockKind: review`로 멈춘 경우 지금 재개는 `reviewing`으로 돌려 `evaluateFinal`이 재검수로 넘기지 못한다. 재개 때 `st.finalPr === pr.number`면 `rechecking`으로 복원하고 새 Claude 재검수를 바로 요청한다.
   - 대체 검수 ERROR(판정 파일 없음)는 같은 커밋에 **자동 1회 재요청**, 두 번째 ERROR부터 중단.
   - `claude-review.yml` 허용 명령에 `npm run:*`·`npx tsc:*`·`python -m pytest:*`·`pytest:*`를 더하고, 검수 지시에 "명령이 막히거나 턴이 모자라면 확인한 범위로 판정하고 반드시 판정 파일을 먼저 쓴다"를 넣는다.
   - 테스트: core.test(옛 댓글 무시·since 경계), flow.test(재개 → 재디스패치, ERROR 1회 자동 재요청 → 2회째 block, '최종 재검수 ERROR → orch:go → 새 재검수 → 최종 반영').
2. **2번 plan-review 헛실행**: `plan-review.yml`을 `gate` 잡(그룹 없음, 몇 초) + `review` 잡(`needs: gate`, `orch-usage`)으로 나눈다. gate는 `plan-review.mjs gate`로 ① `[plan]` 블록 해시가 마지막 감사 해시와 같거나 ② 이미 시작(`orch:go`·run 상태)이면 skip. 상태 줄만 바뀐 편집은 대기 칸을 차지하지 않는다.
   - 테스트: plan-review.test(같은 해시 skip, 다른 해시 run, 시작된 계획 skip).
3. **5번 동시 진행**: 자동 시작(감사 OK·plan-next) 때 같은 저장소에 진행 중인 run이 있으면 시작하지 않고 `after`=그 run + `orch:wait`로 건다. `advance` 잡의 concurrency 그룹이 Issue별이라 조회만으로는 두 시작이 동시에 '없음'을 읽을 수 있으므로(감사 지적), **저장소 단위 시작 잠금** 안에서 '활성 run 재조회 → 새 run 상태 저장'을 한다. 잠금은 7번과 같은 `lock.mjs`(ref `refs/orch-lock/start`, 몇 초짜리, 5분 지나면 회수, 소유자 확인 후 해제)를 쓰고, 이 PR에서 먼저 들여온다. 사람 판단 대기(중단 30분 경과, 2.12.0)인 run은 막지 않는다. 선행 run이 끝나면 2.13.0 경로로 자동 시작.
   - 테스트: flow.test(진행 중 run 있으면 wait, 사람 대기 run만 있으면 시작, 두 시작 요청이 동시에 들어오면 하나만 시작), lock.test(원자 생성·소유자만 해제).
4. **S6 작은 계획 감사 1회**: 스텝 2개 이하이고 1라운드 지적에 high가 없으면, 자동 모드는 PM 자동 반영 뒤 재감사 없이 시작한다(감사 라운드 상한 1). 큰 계획은 지금처럼 최대 3라운드.
   - 테스트: plan-review.test(작은 계획 1라운드 뒤 시작, high 있으면 2라운드).
5. **11번 usage**: 허브 `usage.yml` 매시 → 3시간마다(`17 */3 * * *`). 상황판 실시간 조회(2.9.2·2.9.3)가 사이를 메운다.

반영 뒤: `sync-engine.mjs`로 Personal-dashboard·Quant-Auto-Trade·ai-teaching 동기화 PR(아이디어 #458 해결), 퀀트 중단 run 9개 재개(`orch:go`).

## PR2 — 엔진 2.16.0 "엔진 한 곳 + 카나리 + 로그인 유지"

1. **1번 단일 소스**: 엔진 워크플로를 허브의 재사용 워크플로(`on: workflow_call`)로 바꾸고, 엔진 스크립트는 허브를 체크아웃해 실행한다. 프로젝트 저장소에는 트리거만 있는 얇은 호출 파일(`uses: jonghee1998/ai-orchestrator/.github/workflows/<x>.yml@engine-stable`, `secrets: inherit`)만 남긴다. `scripts/orch/`는 프로젝트에서 지운다(CI의 doc-sync·gate는 허브 체크아웃에서 실행).
   - 허브 자신은 지금처럼 로컬 워크플로로 돈다.
   - `sync-engine.mjs`는 얇은 호출 파일만 쓰고, `check-projects` E1·E2는 '호출 파일이 표준과 같음 + 참조 ref = engine-stable'로 바뀐다.
2. **9번 카나리**: 프로젝트는 `@engine-stable`(허브 브랜치)를 쓴다. 허브 main에 엔진이 반영되면 `canary.yml`이 후보 SHA를 `engine-canary` ref에 **고정**하고(카나리가 끝날 때까지 움직이지 않음, 동시에 하나만), orch-sandbox(`@engine-canary` 사용)에 시험 계획 1건(파일 한 줄 추가, 1스텝)을 올리고 완료를 기다린다. 통과하면 `engine-stable`을 **바로 그 SHA**로 옮기고, 실패·2시간 초과면 옮기지 않고 허브에 `[canary]` 중단 Issue를 연다. 카나리 중 main에 들어온 다음 엔진 커밋은 다음 카나리에서 검증한다.
   - **실행 중 엔진 고정**(감사 지적): 재사용 워크플로는 허브 스크립트를 브랜치 이름이 아니라 SHA로 체크아웃한다. run 시작 때 그 시점 `engine-stable`(카나리는 `engine-canary`) SHA를 run 상태 `engineSha`에 저장하고, 이후 구현·검수·orchestrator 이벤트마다 이 SHA로 스크립트를 받는다. 한 계획은 처음부터 끝까지 같은 엔진으로 돈다. 워크플로 YAML 자체는 호출 시점 ref로 해석되므로, YAML의 입력·출력은 이전 버전과 호환되게 유지한다(버전 테스트로 확인).
   - 엔진 버그가 반영돼도 프로젝트는 이전 안정 엔진으로 계속 돈다.
3. **11번 sandbox**: orch-sandbox의 정기 실행(`orchestrator.yml` cron, `usage.yml`)을 끄고 카나리 전용으로 둔다(보관하지 않음 — 보관은 사용자에게 묻기).
4. **3번 Codex 로그인 유지**: 허브 재사용 워크플로 `codex-keepalive`(프로젝트는 주 2회 호출)가 저장소의 암호화 로그인 캐시를 복원만 해서 7일 무사용 삭제를 막는다. 로그인이 없으면 상황판 사람 할 일에 '그 저장소 Codex 로그인 필요'를 남긴다.

**구현에서 계획과 달라진 점 (2026-12-11, 허브 PR)**
- 엔진 본문 파일 이름은 `engine-<x>.yml`이고, 허브의 `<x>.yml`도 같은 본문을 `./`로 부르는 호출 파일이다(허브·프로젝트가 같은 본문을 씀). `secrets: inherit` 대신 쓰는 비밀값만 이름으로 넘긴다(개인 계정 저장소 간 동작이 문서로 확인되지 않아서).
- 실행 엔진 고정(`engineSha`)은 run 단위 작업인 구현·검수·최종 동기화(`claude-work`·`claude-review`·`final-sync`, 입력 `engine`)에만 건다. `orchestrator`는 순찰이 여러 run을 한 번에 다루므로 늘 `engine-stable`을 쓴다 — 상태 전환 코드는 이전 run 상태를 읽을 수 있게(하위 호환) 유지한다. 중단된 run을 재개하면 그때 엔진으로 다시 고정한다.
- CI의 doc-sync·pii-scan과 엔진 밖 AI 워크플로의 gate는 허브 엔진 액션 `.github/actions/orch-engine@engine-stable`(같은 ref의 `scripts/orch`를 `$RUNNER_TEMP/orch`에 둠)으로 부른다.
- 카나리 상태는 허브 `orch:canary` Issue 표식에 두고, 시험 계획이 시작 신호를 놓치면 15분 간격으로 두 번까지 `orch:go`를 다시 붙인다. 시험장 호출 파일이 아직 `@engine-canary`가 아니면 시험을 열지 않는다.
- 프로젝트 전환은 저장소마다 PR(`sync-engine` → `ci.yml`·`package.json`·엔진 밖 워크플로 손질): 시험장 → 카나리 통과로 `engine-stable` 생성 → Personal-dashboard·Quant-Auto-Trade·ai-teaching 순.

## PR3 — 엔진 2.17.0 "Codex 대기열·직접 검수·모델 정책"

1. **7번 잠금**: `orch-usage` concurrency 그룹을 없애고, Codex 로그인을 쓰는 단계 앞뒤에 `scripts/orch/lock.mjs acquire|release`(git ref `refs/orch-lock/codex` 생성 = 원자적 잠금)를 넣는다. 잠금을 못 잡으면 30초 간격으로 기다린다(최대 25분).
   - **소유자·임대**(감사 지적): 잠금 ref는 소유 Actions run id를 메시지에 담은 고유 커밋을 가리킨다. 잡은 작업은 5분마다 임대 시각을 갱신(heartbeat)한다. 다른 작업은 ① 임대가 15분 넘게 갱신되지 않았고 ② 소유 run이 Actions API에서 끝난 상태일 때만 회수한다(시간만으로 회수하지 않음 — claude-work 60분·plan-review 30분 정상 작업 보호). `release`는 ref가 아직 자기 커밋을 가리킬 때만 지운다(늦은 release가 새 소유자 잠금을 지우지 않음).
   - 테스트: lock.test(동시 획득 하나만, 살아 있는 소유자 잠금은 오래돼도 유지, 끝난 run 잠금만 회수, 남의 잠금 release 무시). 대기 중 취소가 없어진다. `ENGINE_QUEUE_PLAN.md` PR-A~C와 PM_HANDOFF 다음 할 일 4~7은 이걸로 대체(문서 정리).
2. **8번 직접 검수**: 스텝 검수 경로를 Codex 앱(`@codex review` 재촉) 대신 `codex-review.yml`(`codex exec -s read-only`, 판정 파일 `.orch/REVIEW.json`, claude-review와 같은 댓글 형식·출처 codex)로 바꾼다. 앱 리뷰가 먼저 오면 그것도 받는다. 재촉 15분·무판정 120분 타이머는 디스패치 실패 대비로만 남긴다.
3. **6번 모델 정책**: `scripts/orch/models.mjs` 정책 표(역할 → 모델) 한 곳. 계획 작성·감사 대체·스텝 검수 대체는 Opus, 계획 수정·아이디어 검토는 Sonnet. 워크플로는 prepare 출력으로 모델을 받는다(`--model opus` 하드코딩 5곳 제거). claude-code-action 실행 결과의 토큰 수를 실행 요약과 `orch:usage` 기록에 남기고 주간 회고가 워크플로별로 합산.

**구현에서 계획과 달라진 점 (2026-12-11, 허브 PR — 엔진 2.17.0)**
- 순서 변경(사용자 "우리 수정하기로 한 거 먼저", 2026-12-11): 2.17.0은 검수 대기 묶음(7·8·S5 검수 요청 부분)만 담는다. 6번 모델 정책은 CI 시간 묶음(S2·S4) 다음 엔진 PR로 옮긴다.
- 잠금은 새 `scripts/orch/codex-lock.mjs`(2.15.0 시작 잠금 `lock.mjs`의 fast-forward ref 갱신을 그대로 씀). 임대 갱신(heartbeat) 대신 '소유 run이 끝났는지'를 Actions API로 확인한다: 잠금이 2분보다 오래됐고 소유 run이 끝났을 때만 회수(살아 있는 run은 시간만으로 회수하지 않음). 기다림은 30초 간격, 최대 시간은 워크플로마다 3~20분. 못 잡으면 Codex 스텝을 건너뛰고 Codex를 못 쓴 것으로 처리한다.
- `codex-login`은 로그인을 새로 만드는 쪽이라 자기 동시 실행 그룹(`codex-login`)으로 하나씩만 돌고 잠그지 않는다. `codex-keepalive`는 캐시를 꺼내 보기만 해서 잠그지 않는다(둘 다 점검 테스트가 지킴).
- 직접 검수는 새 `codex-review.yml`이 아니라 기존 `claude-review` 워크플로의 `reviewer=codex` 입력으로 돈다(호출 파일·판정 댓글·실패 깨우기 경로를 하나로). Codex는 `codex exec -s workspace-write`(검수 중 테스트 실행 허용, 저장소 자격 증명 없는 체크아웃), 답은 JSON 스키마(`--output-schema`)로 받는다. 판정 댓글 표식에 `reviewer`를 넣어 Claude 판정과 섞이지 않는다.
- Codex 앱에 `@codex review`를 보내지 않는다. 앱이 PR을 열 때 스스로 남긴 판정은 먼저 오면 받는다. 앱의 실패·한도 메시지는 더 이상 Claude로 넘기는 근거가 아니다(2026-12-11 Personal-dashboard #162에서 앱 검수 한도 도달 확인). 직접 검수가 ERROR·실행 실패면 같은 커밋을 Claude(Opus)가 검수한다.
- 타이머: 15분 재촉 대신 '직접 검수 요청 뒤 40분 무판정이면 같은 커밋 1회 재요청', 120분 무판정 중단은 그대로.
- S5 중 검수 요청 부분: PR이 열릴 때·수정이 올라올 때·잃어버린 발행을 복구할 때·재개할 때 엔진이 그 자리에서 검수를 요청한다(CI 완료나 순찰을 기다리지 않음). 나머지 깨우기는 PR6.
- 호출 파일 `claude-review.yml`에 `reviewer` 입력과 `BOT_PAT`이 늘었다. 프로젝트는 아직 `@engine-stable` 전환 전이라 영향이 없고, 전환 PR이 새 호출 파일을 쓴다.
- 재발 방지: 잠금 앞뒤·`always()` 해제·`orch-usage` 금지(`scripts/engine-callers.test.mjs`, docs Q), 검수자별 판정 분리·40분 재요청 1회·일시정지 대기(`core.test`·`flow.test`).

## PR4 — 엔진 2.18.0 "도구 규칙·CI 속도"

1. **4번 도구 규칙**: 구현 지시를 규칙으로: 모든 스텝 끝 verification-loop 단계 실행(필수), 화면 파일(설정된 UI 경로)을 바꾼 스텝은 impeccable 필수. tools.mjs가 기록한 사용 내역으로 검사해 빠졌으면 검수 지시에 "도구 규칙 위반"을 넣어 FAIL 사유로 쓴다. 한 번도 쓰이지 않는 ECC 보조 에이전트(리뷰어 4종·planner·architect)는 엔진 지시에서 빼고 파일도 정리.
2. **S2 화면 테스트**: 각 프로젝트 `ci.yml` screens 잡 — 바뀐 파일이 UI 경로(`impact-map.json`의 `uiPaths`)에 없으면 건너뜀(체크는 성공으로), Playwright 브라우저 캐시. 프로젝트 PR로 반영.
3. **S4 CLI 캐시**: `npm i -g` 11곳을 고정 버전 + `actions/cache`(npm 전역 경로)로.

**구현에서 계획과 달라진 점 (2026-12-11, 허브 PR — 엔진 2.18.0)**
- 2.18.0은 S2·S4만 담는다. 4번 도구 규칙은 6번 모델 정책 다음 엔진 PR로 옮긴다(사용자 순서: 검수 대기 → CI 시간 → 6 → 4·10·14·S7).
- S2는 `uiPaths`(화면 경로) 대신 `screensSkipPaths`(화면과 무관한 경로)를 적는다. 목록에 없는 새 경로는 항상 화면 테스트를 돌려, 빠뜨려도 느려질 뿐 놓치지 않는다. `ci.yml`·`impact-map.json` 변경과 main push는 항상 돈다.
- 건너뛸 때 잡 대신 단계만 건너뛴다(잡 `if`는 필수 검사를 skipped로 남겨 엔진 판정이 멈춤).
- S4는 npm 전역 경로 대신 CLI마다 `~/.orch-cli/<이름>`에 `--prefix`로 설치해 그 폴더만 캐시한다(러너의 다른 전역 패키지와 섞이지 않음). 버전은 `scripts/orch/cli-versions.json` 한 곳.
- 허브 `ci.yml`은 이 PR에서, 프로젝트 `ci.yml`은 프로젝트를 `@engine-stable`로 바꾸는 PR에서 같이 바꾼다.
- 2.17.0 대체 검수(Claude)가 러너에서 13건 실패를 봤다: 엔진 러너가 `ORCH_ENGINE_SHA`를 GITHUB_ENV에 넣은 채 `npm test`를 돌려 디스패치 입력에 `engine`이 붙었다. `scripts/orch/test-env.mjs`가 테스트 시작 전에 `ORCH_*`를 모두 지운다(이 PR에 포함).
- 재발 방지: `scripts/engine-callers.test.mjs`(test-env 선로드·시작 시 `ORCH_*` 없음, 버전 없는 전역 설치 금지·버전 일치·Codex 사용 전 설치 단계·screens 잡 단위 if 금지·판단 뒤 단계 조건), `scripts/orch/screens-needed.test.mjs`(건너뛰기 목록에 화면 경로 금지).

**구현에서 계획과 달라진 점 (2026-12-11, 허브 PR — 엔진 2.19.0, 6번 모델 정책)**
- 6번은 2.18.1(사용자 요청 'Codex 한도 기억') 다음 2.19.0으로 나간다. 그래서 아래 PR6(순찰 하나로)의 엔진 번호는 하나씩 밀린다.
- 정책 표는 계획의 5개 역할에 PM 진단(`pm-unblock`)·PM PR 대체 검수(`pm-merge`)·주간 회고(`retro`)를 더해 8개. 세 곳도 `--model`/`gate.mjs opus` 대신 역할로 받는다. 스텝 구현·수정 모델은 계획·스텝 지정과 위험 작업 판단이 있어 지금처럼 `core.mjs pickModel`이 정한다(표와 별개).
- 워크플로는 prepare 출력 대신 Claude 단계 바로 앞의 `models.mjs <역할>` 단계(같은 조건)에서 모델을 받는다. 엔진 밖 AI 워크플로(pm-merge·pm-unblock·회고)는 `gate.mjs <역할>`.
- 토큰 기록은 실행 요약 한 줄과 로그의 고정 형식 `[orch-tokens] {…}` 한 줄까지. `orch:usage` 기록과 회고의 워크플로별 합산은 미룬다: 실행 요약은 REST로 읽을 수 없고, 로그를 run마다 받으면 회고 호출이 수백 번이 된다. 합산은 이 줄을 artifact로 모으는 방식으로 PR6에서 다시 정한다.
- 재발 방지: `scripts/engine-callers.test.mjs`(모델 이름 직접 쓰기·`gate.mjs opus|sonnet|fable` 금지, 정책에 없는 역할·안 쓰는 역할 금지, Claude 단계 모델이 정책 출력에서 옴, Claude 단계마다 바로 다음에 같은 조건의 토큰 기록), `scripts/orch/models.test.mjs`(역할별 모델·스위치 적용·매뉴얼 7장 표 = POLICY), `scripts/orch/tokens.test.mjs`(숫자만, 깨진 기록은 null).

**구현에서 계획과 달라진 점 (2026-12-11, 허브 PR — 엔진 2.20.0, 4번 도구 규칙)**
- 근거 자료(2026-11-01 이후 스텝 PR 336개의 '도구 사용' 기록): 검증 명령은 336개 모두 실행(typecheck 284·test 228·build 163), `verification-loop` 스킬 호출은 13개, 보조 에이전트 호출은 0개. 검수 댓글에도 에이전트 호출이 없었다.
- 그래서 필수 규칙 ①은 'verification-loop 호출'이 아니라 '검증 명령 실행'으로 확인한다(스킬은 권장). ②는 계획대로 `uiPaths` 화면 파일을 바꾸면 impeccable. 스킬을 Skill 도구 대신 파일로 읽어 따른 것(`.claude/skills/<이름>/` Read·Glob·Grep)도 사용으로 센다(impeccable 'Launcher unavailable' 절차).
- 확인은 검수 지시에서가 아니라 커밋 단계에서 한다(`tool-rules.mjs`, 결정적). 위반은 커밋 메시지에 들어가 검수자가 `git log -1`로 보고 FAIL한다. 화면 경로는 시작 커밋의 impact-map(구현자가 못 바꿈). Codex 구현(기록 없음)·요약만 고친 수정·main 충돌 해결은 판단하지 않는다.
- 검수 4종·planner·architect를 허브에서 지웠다(`ecc.lock.json`·지시·ECC.md·CLAUDE.md). build-error-resolver·react-build-resolver는 남긴다(계획 범위 밖). 프로젝트 저장소의 같은 파일과 `uiPaths`는 `@engine-stable` 전환 PR에서 정리한다.
- 재발 방지: `scripts/orch/tool-rules.test.mjs`(규칙 판단·시작 커밋 화면 경로·기록 없음은 막지 않음), `scripts/engine-callers.test.mjs`(커밋 출력 → PR 본문·수정 댓글 배선, 위반 절이 커밋 메시지에, 뺀 에이전트가 파일·지시에 다시 들어오지 않음), `scripts/orch/tools.test.mjs`(검수 지시에 위반 FAIL 줄, 구현 지시에 필수 규칙).

**구현에서 계획과 달라진 점 (2026-12-11, 허브 PR — 엔진 2.21.0, 14번 순찰 하나로)**
- 엔진 번호가 밀려 PR6은 2.21.0(14번)과 2.22.0(S5 나머지)로 나눈다. 2.21.0은 순찰의 판단만 옮기고 동작은 그대로다 — 예전 흐름 테스트(`flow.test.mjs`)가 바뀐 기대 3곳(잠자는 wait.yml 없음 2곳, 사람 판단 대기를 중단 시각으로 셈 1곳) 말고는 그대로 통과하는 것이 같은 동작이라는 증거.
- `scripts/orch/reconcile.mjs`: 타이머 표 `TIMERS`, 규칙 표 `RULES`(R1~R14·P·G1·G2), 읽을 사실을 고르는 `needs()`, 할 일을 정하는 `reconcile()`·`reconcileRepo()`(GitHub 호출·시계 없음). `main.mjs` 순찰은 사실을 모아 예전 처리 함수로 실행만 한다.
- `wait.yml` 수면을 뺐다: Claude 한도 대기·최종 재검수 대기·plan-next 쉬는 시간 뒤 깨우기는 다음 순찰(R5·R10·G2)이 맡는다. 예전 엔진에 고정된 run이 부를 수 있어 호출 파일 `wait.yml`은 남기고, 본문은 순찰을 바로 깨우고 끝난다. 한도가 풀린 뒤 이어지기까지 최대 순찰 한 번(20분, cron이 밀리면 더)이 늦어질 수 있다 — 2.22.0(S5)의 즉시 깨우기가 줄인다.
- 중단에 `blockedAt`을 남기고, 사람 판단 대기(P)·pm-unblock 중복 방지가 이 시각을 쓴다(중단 뒤 다른 저장이 30분 시계를 되돌리지 않게). 예전 run은 `updatedAt`.
- 판정 도우미(`claudeVerdictFor` 등)를 core.mjs로 옮기는 일과 pm-merge의 기다림 2개·cron은 2.22.0으로 미룬다(이번엔 순찰 판단만).
- 재발 방지: `scripts/orch/reconcile.test.mjs` — 규칙마다 걸리는 예·안 걸리는 예(빠지면 실패), 설명서 순찰 표에 모든 id, 엔진 안 분·밀리초 타이머 상수와 자체 `minutesSince` 금지(잠금·pm-merge·상한 제외), `wait.yml` 디스패치·잡 안 수면 금지, 정해진 워크플로 밖 cron 금지. `engine-callers.test.mjs`의 뺀 에이전트 점검은 git에 기록된 파일만 본다(2.20.0 대체 검수가 작업 폴더의 추적 안 되는 복사본으로 거짓 실패를 냄).

**구현에서 계획과 달라진 점 (2026-12-11, 허브 PR — 엔진 2.22.0, S5 나머지)**
- 계획의 '다음 일이 생기는 모든 지점에서 바로 디스패치'를 다시 확인해 보니 스텝 통과·수정 푸시·검수 판정·run 종료(기다리던 계획·plan-next)는 이미 그 자리에서 부른다(2.17.0·2.12.0). 남은 구멍만 막는다.
- R15: 중단 때 관문(일시정지·작업 시간대·자동 모드·Codex/Opus OFF)이 닫혀 PM 진단을 못 불렀으면, 관문이 열린 뒤 첫 순찰이 한 번 부른다(`unblockAt`으로 중단당 한 번). 디스패치가 실패해도 같은 길로 다시 부른다. `blockedAt`이 있는 run(2.21.0 이후 중단)만 — 업그레이드 뒤 예전 중단 run을 한꺼번에 깨우지 않는다.
- G3: `pm-merge`의 매시 37분 cron을 지우고 순찰(매시 7·27·47분)이 열린 `orch:pm` PR이 있을 때만 부른다. pm-merge의 기다림 2개(Codex 무응답 30분, 대체 검수 재요청 90분)는 `TIMERS`(`pmCodexWaitMin`·`pmReviewRetryMin`)로 옮겼다.
- CI `workflow_run`에 `pull_requests`가 비어 오면(소유자 토큰 푸시 등) `orch/` 브랜치의 열린 PR을 찾아 판정한다. 이벤트 실행은 PR 번호가 없어도 순찰(`patrol`)과 다른 동시 실행 그룹(`workflow_run`)을 써 순찰에 밀려 취소되지 않는다.
- '다음 일까지 대기 시간' 회고 지표는 분 대신 횟수로: 순찰이 이벤트가 놓친 일을 이어 가면(R1 다시 판정으로 상태가 바뀜, 회수·다시 맡기기·완료·취소) `🩺 순찰 보충` 로그를 남기고 회고가 `patrol_catch`로 센다. 한 건마다 최대 순찰 간격(20분)만큼 늦었다는 뜻이다. 정확한 분은 이벤트 시각을 알 수 없어 재지 않는다.
- Claude 한도가 풀린 뒤 이어지기는 여전히 다음 순찰까지 기다린다(잠자는 잡을 다시 두지 않음). 판정 도우미를 core.mjs로 옮기는 일은 동작과 무관해 하지 않는다.
- 재발 방지: `reconcile.test.mjs`에 R15·G3 걸림·안 걸림 예(설명서 표 대조에 자동 포함), pm-merge 기다림 = `TIMERS`, 동시 실행 그룹 식, 보충 행동이 실제 규칙에서 나오고 로그 문구가 회고 분류와 같음. `flow.test.mjs`에 일시정지 중 중단 → 관문 열린 뒤 순찰이 한 번만 진단, PM PR 있으면 순찰이 pm-merge, PR 빈 CI 실행 → 브랜치로 찾아 반영, 보충 로그 한 번. pm-merge 파일은 타이머 예외 목록과 cron 허용 목록에서 뺐다(다시 넣으면 실패).

**구현에서 계획과 달라진 점 (2026-12-11, 허브 PR — 엔진 2.23.0, S7 스텝 동시 실행)**
- 엔진 번호가 밀려 PR7은 2.23.0. 스텝 의존은 `after` 대신 `needs`로 쓴다(`after`는 이미 계획 단위 선행 Issue 번호). `needs`가 없으면 바로 앞 스텝을 기다려 예전 계획은 그대로 순서대로 돈다. `paths`·`needs`는 있을 때만 계획에 들어가 계획 해시가 바뀌지 않는다.
- `ORCH_PARALLEL` 기본은 계획의 2가 아니라 1(끔)이다(→ 2.23.3에서 사용자 결정으로 기본 2, 아래 참고). 켜는 것은 사용자 결정이고, 시작 때 값을 run에 저장(`parallel`)해 도중에 바뀌지 않는다. 최대 4.
- 상태: 스텝별 상태는 `lanes[step]`에, run의 `status`·`step`·`pr`은 가장 앞 레인(중단이면 멈춘 레인)을 비춘다. 그래서 PM 진단·상황판·순찰의 예전 코드가 그대로 읽힌다.
- 동시 저장: 레인 저장은 run 잠금(`refs/orch-lock/run-<n>`, 같은 실행 안에서는 다시 잡기 가능) 안에서 Issue를 다시 읽고 자기 레인 칸만 바꾼다. 두 레인이 같은 순간 통과해도 둘 다 기록되고 다음 스텝은 한 번만 열린다.
- 충돌: 계획은 '통합 브랜치 기준으로 다시 구현'이었고 그대로 하되 한 번만이다(`conflictRedo`). 두 번째 충돌은 중단 → PM 진단. GitHub의 update-branch는 쓰지 않는다(최종 PR CI가 합친 결과를 확인).
- 한 레인이 멈추면 run 전체를 중단한다(레인별 중단은 두지 않음 — 사람·PM이 볼 곳이 하나). 재개는 열린 레인 PR을 닫고 남은 레인을 새 시도로.
- 순찰은 레인마다 같은 규칙(R1~R8·R14)을 돌리고, 실행 중 판단은 실행 제목의 스텝 번호까지 맞춘다(예전 'step 1'이 'step 10'에 걸리던 것도 고침). 새 규칙 L1: 레인이 없는데 끝나지 않은 run은 다음 스텝·최종 PR을 연다.
- 재발 방지: `core.test.mjs`(paths·needs 검증·해시 유지, 경로 겹침, 같이 열 스텝 표, 레인 구현 지시), `reconcile.test.mjs`(L1 걸림·안 걸림, 설명서 표), `flow.test.mjs`(기본 꺼짐·paths 없는 계획은 순차, 두 레인 → 다음 스텝 → 최종 PR, 동시 통과 둘 다 기록·다음 스텝 한 번(잠금), 충돌 한 번 다시 → 두 번째 중단 → 재개, 한 레인 중단 시 다른 레인 결과 무시·취소 때 레인 PR 모두 닫힘, 실행 제목으로 레인 회수·레인별 순찰·L1), `model.test.ts`(상황판 '지금 1·2번').

**반영 뒤 보강 (2026-12-11, 엔진 2.23.1)**
- 대체 검수 참고 1: 레인 저장은 잠금 안에서 다시 읽지만 GitHub이 방금 쓴 본문 대신 예전 본문을 돌려주면 덮어쓸 수 있었다. 레인 run 상태에 `rev`를 두고, run 잠금을 풀 때 잠금 기록 메시지에 마지막 rev를 남긴다. 다음 잠금은 그보다 낡은 본문이면 다시 읽고(`ORCH_READ_RETRIES`), 끝내 낡으면 덮어쓰지 않고 멈춰 순찰에 맡긴다.
- 대체 검수 참고 2: 설명서 8장 설정표에서 `ORCH_PARALLEL`을 상황판 스위치 행에서 빼고 엔진 전용 행으로.
- 사용자 결정 "켜야지"(병렬 켜기)에 맞춰, 자동 PM(plan-next)·계획 수정(plan-revise)이 모든 스텝에 `paths`·`needs`를 적게 하고 계획 감사는 빠진 스텝을 low로 짚는다. 켰는데 순차면 시작 댓글에 이유.
- 카나리: 허브 토큰이 시험장에 Issue를 못 써(403) Actions 실패로만 남아 30분 동안 몰랐다. 권한 오류면 기록 Issue에 고칠 곳을 한 번 남기고 다음 차례에 다시 시도.
- 재발 방지: `lock.test.mjs`(해제 메모 → 다음 잠금), `flow.test.mjs`(낡은 읽기 한 번은 다시 읽고 진행, 끝내 낡으면 덮어쓰지 않음, 시작 댓글 이유), `core.test.mjs`(`parallelWhyNot`), `plan-next.test.mjs`·`plan-revise.test.mjs`(지시문·paths·needs 보존), `canary.test.mjs`(권한 안내).

**토큰 점검 (2026-12-11, 엔진 2.23.2)**
- 계기: 허브 BOT_PAT에 시험장 권한이 없어 카나리가 08:49에 403으로 멈췄는데 30분 뒤 사용자 질문으로 알았다. 사용자 원칙 "저런 걸 없도록".
- 순찰 G4: 저장소마다 자기 BOT_PAT의 Issues·Pull requests·Contents 쓰기를 틀린 본문 POST로 확인(422 = 권한 있음)하고, 응답 헤더의 만료가 14일 안이면 경고. 문제면 `orch:token` Issue 하나, 고치면 닫음. 카나리는 시작 전에 시험장 쓰기 확인.
- 사용자 결정: 토큰 하나(All repositories·No expiration)로 통일(13번 일부). GitHub App은 행동 주체가 봇이 되어 소유자 확인·Codex 요청을 고쳐야 해 미룸.
- 재발 방지: `token-check.test.mjs`(422/403 판정·확인 요청이 아무것도 못 만드는 본문·만료 14일·만료 없음), `flow.test.mjs`(Issue 하나·조용히 유지·고치면 닫음·Issues 권한 없으면 로그만·확인 못 함이면 안 닫음·기존 Issue 조회 실패면 새로 안 엶), `reconcile.test.mjs`(G4).

## PR5 — 문서 자동 생성·조회 캐시 (12번은 상황판 v2.15.0)

1. **10번**: `scripts/gen-docs.mjs`가 엔진 버전·등록 프로젝트 목록 같은 값을 문서의 `<!-- gen:이름 -->` 구간에 써 넣고, `docs.test.ts`는 문장 단언 대신 '구간이 최신과 같음 + 필수 절 존재'만 본다.
2. **12번** (#467, 상황판 2.15.0): 프로세스 메모리에 저장소별 60초 캐시(`src/lib/orch/repoCache.ts`의 `REPO_CACHE_MS`)를 쓰고, Next.js `revalidate`는 쓰지 않는다. `GET /api/orch?fresh=1`('지금 확인')은 이 캐시와 Codex 실시간 캐시를 우회한다. 같은 인스턴스는 쓰기 직후 캐시를 무효화하고, 응답의 저장소마다 `readAt`(읽은 시각)을 준다. 댓글 0개인 계획·아이디어는 댓글 조회를 생략하고, 댓글 조회는 저장소 한 번 읽기당 동시 4개로 제한한다(`src/lib/orch/github.ts`의 `readPendingPlans`·`readIdeas`가 `createLimiter(4)` 사용 — 대시보드 전체 제한이 아님). 인스턴스가 여러 개면 다른 화면은 최대 60초 늦을 수 있다.

## PR6 — 엔진 2.19.0 "순찰 하나로" (14번)

순찰(`orchestrator.yml` patrol)이 모든 열린 run의 상태를 읽고 '지금 할 일'을 계산하는 `reconcile()` 하나로 처리한다. 흩어진 타이머(검수 무응답, 스텝 복구 10분, 사람 판단 30분, pm-merge 매시 cron, `wait.yml` 수면)를 이 함수의 규칙 표로 옮기고 `wait.yml`·pm-merge cron은 지운다. 이벤트 처리는 그대로 두고, 순찰은 놓친 것을 맞추는 역할만.

## PR6 추가 — S5 다음 일 즉시 깨우기

스텝 통과·수정 푸시·검수 판정·run 종료·선행 계획 완료처럼 다음 일이 생기는 모든 지점에서 순찰을 기다리지 않고 해당 워크플로를 바로 디스패치한다(지금은 검수 판정 이벤트를 놓치거나 cron이 건너뛰어지면 20분~수 시간 대기). 디스패치 실패만 순찰이 받는다. 실행 기록으로 '다음 일까지 대기 시간'을 회고 지표에 넣는다.

## PR7 — 엔진 2.23.0 "스텝 동시 실행" (S7, 마지막)

계획 스텝에 `paths`(건드릴 경로)와 `needs`(선행 스텝 id)를 적을 수 있게 하고, 경로가 겹치지 않고 선행이 끝난 스텝은 동시에 구현·검수한다. 같은 통합 브랜치에 차례로 합치고, 합칠 때 충돌하면 그 스텝만 main 대신 통합 브랜치 기준으로 다시 구현한다. `paths`가 없으면 지금처럼 순서대로. 동시 수는 저장소 변수 `ORCH_PARALLEL`(기본 1=끔, 최대 4 — 2.23.3에서 기본으로 켜짐, 아래 '2.23.3 동시 실행 기본 켜기' 참고).

## 사용자 결정이 필요한 것 (멈춤)

- **13번**: 공개 저장소의 소유자 토큰(BOT_PAT) 교체와 저장소 공개/비공개 전환. 저장소별 fine-grained PAT(또는 GitHub App) 권한표·교체 순서 문서는 준비하고, 토큰 범위는 결정됨(아래). Secret 교체와 저장소 공개 설정 변경은 사용자가 한다. 퀀트를 비공개로 돌리면 Actions 사용량 과금이 달라질 수 있다(플랜별 포함 사용량·적용 조건은 GitHub Actions 과금 안내에서 확인). 권한표·교체 순서 문서: [BOT_PAT.md](BOT_PAT.md) (준비 완료). 결정(2026-12-11): 토큰 하나로 통일, GitHub App 은 미룸. 남은 것: 사용자가 새 토큰을 각 저장소 Secret 에 넣고, 저장소마다 BOT_PAT.md 3절 4~5의 검증(Secret 교체 뒤 큐에 등록된 새 실행 — 재실행 제외 — 과 4-1 Actions 실행 조회 200, 공개 저장소는 ⓐ 또는 ⓑ)을 모두 통과한 뒤에만 옛 토큰을 폐기한다. 카나리·프로젝트 실행 성공만으로는 폐기하지 않는다. 공개 여부는 별도 결정.
- orch-sandbox 보관(archive)은 하지 않는다. 카나리로 쓴다.

## 완료 기준

- 각 PR: CI(test·doc-sync) 통과, Codex(불가 시 Opus) 검수 지적 없음, 패치노트·매뉴얼·인수인계 갱신.
- 전체: `check-projects` E1·E2 FAIL 0, 퀀트 중단 run 재개, PM_HANDOFF 다음 할 일 4~7(PR-A~C) 정리(완료: 2.17.0 Codex 잠금으로 대체, 인수인계·설계 문서 정리).

## 2.23.3 동시 실행 기본 켜기 (2026-12-11)

- 사용자 결정: 저장소마다 `ORCH_PARALLEL` 변수를 넣지 않는다. 엔진 기본을 2로(`core.mjs` `PARALLEL_DEFAULT`), 끄려면 저장소에 `1`(`off`·`0`도 끔), 최대 4. 없거나 읽을 수 없는 값은 기본.
- 새 프로젝트는 동시 실행 설정이 필요 없다(NEW_PROJECT 8번에서 뺌).
- 카나리 시험 계획을 경로가 다른 두 스텝(`needs: []`)으로 바꿔 매 엔진이 동시 실행까지 거친 뒤에만 `engine-stable`이 된다. 시험장 run이 동시 실행(`parallel`≥2) 없이 끝나면 통과가 아니다.
- 재발 방지: `core.test` 기본값 2·끄는 값, `flow.test` 변수 없이 레인·`1`이면 순차·끝까지 `parallel` 유지, `canary.test` 시험 계획이 기본값으로 동시 실행되는지·동시 실행 없이 끝나면 실패.

## 화면 테스트 건너뛰기 점검 U2 (2026-12-11)

- 대시보드 전환 PR(#165)의 `screensSkipPaths`가 `docs/**`였는데 화면 테스트 `scripts/screens/api-ingest.mjs`가 `docs/INGEST_V2.md`를 읽었다. 그 문서만 바뀐 PR은 화면 테스트 없이 통과할 수 있었다(대시보드 #168에서 고침).
- 같은 점검을 허브에 돌리니 허브 `scripts/screens/fixtures.mjs`가 import하는 `scripts/orch/core.mjs`·`plan-review.mjs`·`idea-review.mjs`(와 그 import `reconcile.mjs`·`github.mjs`)가 `scripts/orch/**`에 걸려 있었다. 허브 목록을 엔진 파일 하나씩으로 바꾸고 이 다섯 개는 뺐다.
- 재발 방지: `check-projects` U2 — `scripts/screens/`의 스크립트가 문자열로 가리키는 저장소 파일과, import를 따라간 코드 파일이 `screensSkipPaths`에 걸리면 ❌. 테스트 `check-projects.test`(걸리면 FAIL·빼면 통과·URL과 없는 파일은 세지 않음), 허브 자신 점검 테스트.

## 상황판 저장소 목록 = 등록부 (2026-12-11)

- 새 프로젝트마다 Vercel 서버 설정 `ORCH_REPOS`를 고쳐야 상황판에 보였다. 등록부 `docs/projects.json`과 같은 목록을 두 곳에 적는 구조라 하나를 빼먹기 쉬웠다.
- 상황판이 빌드에 묶인 등록부를 읽어 `ORCH_REPOS`에 더한다(`src/lib/orch/registry.ts` `dashboardRepos`). 등록부는 PR로만 바뀌므로 허용 목록의 출처가 검토된 커밋이다. `ORCH_REPOS`는 선택, `ORCH_REGISTRY=off`는 화면 테스트 가짜 저장소용.
- 재발 방지: `model.test` — 실제 등록부의 모든 프로젝트가 목록에 들어가는지, `src/app` API가 `configuredRepos`를 직접 불러 등록부를 빼먹지 않는지.

## pull_request_target 빼기 (2026-12-11)

- GitHub이 2026-12-02부터 공개 저장소의 `pull_request_target`을 기본으로 막았다. 모든 저장소가 공개라 `orchestrator`(최종 PR 닫힘)·`pm-merge`(`orch:pm` 라벨)가 이 이벤트로 깰 때마다 startup_failure만 남았다(12-03부터 허브 44건 등).
- 저장소마다 정책으로 다시 허용하는 대신 엔진이 이 이벤트를 쓰지 않게 했다. 새 프로젝트마다 설정할 일이 하나 줄고, 같은 저장소 PR이라도 PR 쪽 이벤트에 비밀값을 주지 않는다.
- 잃는 것: 최종 PR을 반영 없이 닫으면 바로가 아니라 다음 순찰(20분 안)에 취소된다. 반영은 push(main)로 바로, PM PR은 CI 완료·Codex 댓글·순찰(G3)로 그대로.
- 재발 방지: `engine-callers.test`(허브 워크플로 전부), `check-projects` E2(프로젝트 워크플로 전부, 엔진 밖 파일 포함).

## 필요한 권한만 (2026-12-11 밤샘 점검)

- 진단(2026-12-11 밤): 워크플로 권한·비밀값을 잡별로 실제 호출과 대조. `CODEX_AUTH_KEY` 값이 `Boolean(...)`만 보는 단계 4곳에 그대로 들어감, `engine-final-sync`가 쓰지 않는 `issues: write`, `engine-codex-keepalive`가 쓰지 않는 `actions: read`.
- 엔진 2.48.0: 값 대신 `ORCH_HAS_CODEX_KEY`(yes/no), 위 두 권한 제거. 호출 파일 권한은 상한이라 그대로 둠(줄이면 옛 엔진과 어긋나 시작 실패 위험).
- 보류(다음 점검): claude-review·pm-merge 검수 잡의 `issues: write`, 순찰 잡 `issues: read`, claude-work work 잡 `pull-requests: read`도 안 쓰는 것으로 보이나, 검수·순찰은 핵심 경로라 실행 기록으로 한 번 더 확인한 뒤 줄인다.
- 재발 방지: `least-privilege.test` 5개(열쇠 값은 셸에서 쓰는 단계에만, 스크립트는 값 직접 읽기 금지, 뺀 권한 재부착 금지, 판정 함수, 단계 자르기), 변이 확인.

## 매일 건강검진 (2026-12-11)

- 진단(2026-12-11): 퀀트 순찰 부족·같은 이유 반복 멈춤을 주 1회 회고 말고는 볼 곳이 없었다. 회고는 일요일 하루라 그사이 5일을 놓쳤다.
- 상황판 2.47.0(`scripts/health.mjs`, `health.yml`, 허브 전용): 등록부 저장소마다 열린 알림 Issue·지난 24시간 순찰 횟수·24시간 넘게 멈춘 계획·실행 실패, 허브는 지킴이까지, 프로젝트는 엔진 호출 파일이 허브 것(`projectCaller`, sync-engine과 같은 함수)과 같은지까지 읽기만 해서 `[health]` Issue 하나에 적는다. 지킴이가 3시간마다, 매일 08:29 KST cron이 받친다. 🔴이 새로 생기면(또는 🔴인 채 다음 날 아침) 주인 멘션 댓글, 🟢으로 돌아오면 닫는다. 일시정지 중(지킴이가 일부러 안 돎)이거나 최근 6시간 순찰이 기대치 절반 이상이면 적은 순찰도 🟡(멘션 없음). 권한은 읽기 + Issue 쓰기만(`BOT_PAT` 안 씀).
- 사용자 승인(2026-12-11 "싹고쳐")의 다섯째.
- 재발 방지: `health.test` 9개(호출 파일 어긋남 포함 — 퀀트 `orchestrator.yml`에 지킴이 신호가 빠진 것을 실제로 잡음, 판정 기준·24시간 집계·알림 시점·본문·읽기·Issue 열고 닫기·워크플로 권한과 지킴이 연결, 일시정지·회복 중 순찰 부족은 🔴 아님 — 일시정지하면 모든 저장소가 🔴로 아침 멘션될 것을 검수가 잡음), `sparse-paths.test`(일부만 받는 허브 워크플로가 돌리는 스크립트의 읽는 파일이 다 받아지는지 — health가 `.github/workflows`를 안 받아 매번 실패할 뻔한 것을 검수가 잡음. 목록 줄에 `#`·공백이 있으면 실패 — `|` 블록이라 주석이 아니라 경로 글자가 됨), `reconcile.test` cron 허용 목록, 변이 확인.

## 주간 회고가 운영 문제도 세고 제안을 끝까지 따라감 (2026-12-11)

- 진단(2026-12-11): 회고는 매주 돌았지만 엔진 댓글만 셌다. 그래서 퀀트 순찰이 하루 72번 중 1~3번만 돈 것, `startup_failure`·실패한 실행이 숫자에 안 잡혔고, 일이 적은 주는 '데이터 부족'으로 [idea]도 올리지 않았다. 올린 [idea]도 결정할 사람에게 알림이 안 갔고(소유자 토큰으로 올려 본인 알림 없음), 다음 주에 어떻게 됐는지 아무도 세지 않았다.
- 상황판 2.27.0(`scripts/retro.mjs`, 엔진 코드는 그대로): 저장소마다 Actions 실행 기록에서 실패(`failure`·`startup_failure`·`timed_out`, 워크플로별)·취소·순찰 횟수(`orchestrator.yml`의 schedule·repository_dispatch, 하루 72회 기대)를 센다. 순찰이 절반도 못 돈 날이 있거나 실패가 3건 이상이면 '운영 경고'를 Claude 판단과 상관없이 숫자로 붙이고, 그런 주는 일이 적어도 데이터 충분으로 본다.
- '지금' 개선안은 계획 초안(목표·스텝 2~6개·바꿀 파일)을 [idea] 본문에 담고, 확정 때 회고 Issue에 주인 멘션 댓글로 결정을 묻는다. 다음 주 회고는 지난 [idea]를 반영·계획/PR 진행·접음·손 안 댐으로 세어 첫머리와 지표 표에 보이고, 제안이 있었는데 하나도 안 움직인 주가 2주 이어지면 경고한다.
- 사용자 승인(2026-12-11 "싹고쳐")의 셋째(회고가 실패·건너뛴 순찰도 세기)와 넷째(회고 → 계획 초안 + 반영률).
- 검수 반영(#500): Actions 상태 필터를 하나씩 따로 읽어 하나가 거절돼도 나머지 집계 유지. 반영률은 회고 Issue가 남긴 역참조(보고서·결정 요청 댓글)를 빼고 계획·PR 후속만 셈(`followRefs`). 결정 요청 댓글이 실패하면 `notifyPending`이 남아 다음 실행이 그 주를 끝난 것으로 보지 않고 다시 달며, 늦게 올라간 [idea]도 포함.
- 재발 방지: `retro.test` 10개 추가(퀀트 같은 주 재현: 순찰 14/504·실패 4건 → 경고 2개·데이터 충분, 중복·기간 밖 제외, 상태별 조회, 계획 초안 본문, 반영률·2주 경고, 주인 댓글 한 번·실패 시 재시도, prepare·publish 연결), 변이 확인.

## 순찰 지킴이 (2026-12-11)

- Quant-Auto-Trade `orchestrator.yml` 정기 실행 횟수(하루 72번 예정): 12-02 1, 12-03 1, 12-04 3, 12-05 3, 12-06 3, 12-07 2, 12-08 2, 12-09 2, 12-10 2, 12-11 1. 매일 도는 cron(ingest·ledger)은 정상. GitHub이 20분 간격 cron을 거의 건너뛴 것.
- 바깥 서비스(Cloudflare 등) 대신 설정이 필요 없는 길을 골랐다: 허브 `keeper.yml` 잡이 깨어 있으며 20분마다 `repository_dispatch`(`orch-patrol`, `BOT_PAT` Contents 쓰기)로 등록부 저장소 순찰을 깨운다. 카나리도 20분, 회고 따라잡기 3시간. 공개 저장소라 잡 시간 비용 없음.
- 이어 달리기 세 겹: 340분 뒤 자기 호출, 매시 3분 cron, 허브 순찰 G6. 겹치면 나중 것이 물러남(동시 실행 그룹은 기다리던 실행을 '취소'로 남겨 회고 숫자를 흐려서 쓰지 않음).
- 재발 방지: `keeper.test` 6개(대상 저장소·간격·실패 격리·겹침·호출 파일/엔진 연결·워크플로 모양), `reconcile.test` G6, `flow.test` 1개(`repository_dispatch` → 순찰), 변이 확인.
- 회고 집계(상황판 2.26.1): 주간 회고가 저장소별 정기·지킴이 순찰 수와 부족한 날을 표로 남김(scripts/retro.mjs summarizePatrol).

## 같은 이유로 또 멈추면 알림 (2026-12-11)

- Quant-Auto-Trade에서 12-06~10 계획 10개가 하나씩 같은 이유("Claude 대체 검수가 판정을 내지 못했습니다")로 멈췄다. run마다 ⛔ 댓글만 남았고 자동 모드는 다음 계획을 계속 시작해 같은 곳에서 또 멈췄다. 주간 회고(12-06)는 창이 닫힌 뒤 시작된 일이라 못 봤다.
- 엔진 2.25.0(`scripts/orch/repeat-guard.mjs`): 멈출 때 24시간 안에 같은 이유(주소·번호·해시를 지운 문장)로 멈춘 적이 있으면 `orch:alert` Issue 하나(주인 멘션). 열려 있는 동안 plan-next가 새 계획을 쓰지 않고 `startWaiting`이 자동 계획을 시작하지 않는다. 사람이 닫으면 다시.
- 사용자 승인(2026-12-11 "싹고쳐"): 같은 원인 반복 알림, 순찰 시계 보강, 회고가 실패·건너뛴 순찰도 세기, 회고 → 계획 초안, 매일 건강 점검. 이 절은 첫째.
- 재발 방지: `repeat-guard.test` 6개(퀀트 재현 포함), `flow.test` 1개(두 번째 중단에 알림 하나·주인 멘션·자동 계획 보류·닫으면 시작), 변이 6개 모두 잡힘.

## 빠진 설정 알림 (2026-12-11)

- 새 프로젝트를 붙일 때 Secret 넣기·main 보호 규칙은 사람이 한다. 사용자는 "설정 토큰을 만들어 자동으로 넣기" 대신 "직접 넣고, 빠진 것은 알려 주기"를 골랐다(2026-12-11).
- 실제로 규칙을 읽어 보니 Quant-Auto-Trade main의 필수 검사가 `test` 하나뿐이었다(등록부는 넷). 빠진 Secret은 AI 단계 실패로만, 빠진 필수 검사는 아예 드러나지 않는다.
- 엔진 2.23.7: 순찰 G5(`scripts/orch/setup-check.mjs`). (1) 호출 파일이 `check_secrets: true`로 두 Secret을 넘기면 엔진 워크플로가 값 대신 yes/no만 준다 — 예전 호출 파일은 "모름"으로 조용. (2) 등록부의 저장소만 main 규칙(삭제·강제 푸시 막기, `requiredChecks`)을 비교 — ruleset과 예전 방식 브랜치 보호를 둘 다 본다(Claude 대체 검수 지적: ruleset만 보면 예전 방식으로 제대로 보호한 저장소가 거짓 알림을 받음). (3) 엔진 라벨은 바로 만든다. 문제는 `orch:setup` Issue 하나에 고칠 곳 링크와 함께, 다 고치면 닫는다. 목록·규칙을 못 읽은 순찰은 닫지 않는다.
- 순서: 엔진이 `engine-stable`로 옮겨진 뒤 프로젝트 호출 파일을 바꾼다(먼저 바꾸면 예전 엔진이 `check_secrets` 입력을 몰라 실패).
- 재발 방지: `setup-check.test` 8개, `flow.test` 1개(Issue 하나·고치면 닫힘·예전 호출 파일 조용·목록 못 읽으면 유지), 변이 확인.

## 동시 진행 스텝 기록 지키기 (2026-12-11)

- 엔진 2.23.5 카나리(시험장 #52)에서 Step 1·2 PR이 같은 순간 열렸는데 Step 1 PR #54의 기록이 사라져, 검수 요청 없이 21분 뒤 순찰(R6)이 찾아 이어 갔다.
- 잠금 기록(`refs/orch-lock/run-52`)을 따라가 보니 Step 1의 두 번째 저장에는 잠금 커밋이 없었다. 두 레인이 같은 빈 잠금을 넘겨받았고 GitHub이 두 fast-forward 갱신을 둘 다 성공으로 답했다고 본다. 나중에 쓴 Step 2 저장이 같은 rev로 Step 1 기록을 덮었고, Step 1의 잠금 풀기는 조용히 거절됐다.
- 엔진 2.23.6: (1) 잠금을 넘겨받은 뒤 1초 기다려 ref가 자기 커밋인지 다시 읽는다. 다른 커밋이면 잡지 못한 것, 끝내 예전 커밋만 보이면 받은 메모(rev) 그대로 비워 두고 다시 시도. (2) 레인이 스텝 PR을 열면 저장 직후 다시 읽어 기록을 확인하고 없으면 다시 적는다. (3) 잠금 풀기가 거절되면 로그에 남긴다.
- 비용: 잠금을 넘겨받을 때마다 약 1초. 시작 잠금·Codex 잠금도 같은 모듈이라 같이 단단해진다.
- 재발 방지: `fake-git` racy 모드(확인과 쓰기 사이에 끼어들기)로 동시 넘겨받기·확인 못 한 잠금 돌려주기 테스트 2개, `flow.test` 덮인 PR 기록 다시 적기 1개. confirm을 빼거나 기록 확인을 빼면 해당 테스트가 실패하는 것을 확인했다.

## 멈춘 계획 재개도 하나씩 (2026-12-11)

- 자동 모드의 "계획은 저장소에 하나씩"(2.15.0)은 새 시작에만 걸렸고, 멈춘 run 재개(`orch:go`)는 그 앞에서 바로 진행됐다. Quant 멈춘 계획 9개에 한꺼번에 `orch:go`를 붙이면 9개가 동시에 돌아 서로 충돌할 상황이었다.
- 엔진 2.23.5: 자동 모드의 재개도 시작 잠금 안에서 진행 중 run을 확인하고, 있으면 `orch:wait`로 기다렸다가 그 run이 끝나면 대기열 순서대로 재개한다. 재개를 기다리는 run은 진행 중으로 치지 않고, 취소하면 대기열에서 빠진다.
- 같은 대기 run을 다른 run의 끝남·순찰·`orch:go`가 동시에 재개하려 할 수 있어(서로 다른 concurrency 그룹), 새 시작처럼 시작 잠금 안에서 run을 다시 읽고 이미 재개됐으면(중단 라벨이 빠짐·상태 바뀜) 그만둔다(검수 지적 반영).
- 재발 방지: `flow.test` 6개(재개 대기 후 차례 재개, 대기 중 취소, 막 멈춘 run이 차례를 잡음, 서로 다른 run 동시 재개 하나만, 같은 run 동시 재개 한 번만, 재개 대기끼리 서로 안 기다림)와 변이 확인(각 장치를 빼면 해당 테스트가 실패).

## 스텝별 도구 지정·30일 안 쓴 도구 (2026-12-11)

- 설치한 도구가 실제로 쓰이는지 보니, 도구 규칙(2.20.0) 뒤로 화면 파일을 바꾼 스텝이 없어 impeccable은 쓸 기회가 없었고, `tdd-workflow`·`react-build-resolver`는 어느 프롬프트에도 이름이 없었다. 기록에는 설치 안 된 스킬 호출(오류)이 '사용'으로 잡힌 것도 있었다(대시보드 #173 `verification-loop`).
- 사용자 결정(2026-12-11): 두 도구는 그대로 두고, 스텝마다 쓸 도구를 정해 주고, 30일 동안 안 쓴 도구는 뺄 후보로 올린다. 등록된 모든 프로젝트와 새 프로젝트에 똑같이 적용("개별로 놀면 안 돼").
- 엔진 2.24.0: (1) `tool-guide.mjs` — 그 저장소에 설치된 스킬·에이전트와 `impact-map`(`uiPaths`·새 `skillPaths`)으로 프롬프트에 `## 이 스텝에서 쓸 도구`(화면 스텝은 impeccable 필수, CI 실패 수정은 build-error-resolver 먼저). (2) 도구 규칙이 `skillPaths`도 확인, 오류로 끝난 호출은 사용에서 뺌. (3) `tool-usage.mjs` — 주간 회고에 30일 안 쓴 도구(뺄 후보). (4) 공통 도구 `engine.commonTools`를 `sync-engine`이 복사, `check-projects` T1·순찰 G5가 빠짐을 알림.
- 재발 방지: `tool-guide.test`·`tool-usage.test`·`tools.test`(오류 호출)·`tool-rules.test`(skillPaths)·`setup-check.test`·`check-projects.test`(T1)·`flow.test`(G5 공통 도구), 변이 확인.

## 거짓 경보·검증 인식·캐시 (2026-12-11, 밤샘 점검 1회차)

- 근거: 7일 동안 계획 99개·PR 135개 시간 분석(사용자 요청 "병목·불필요한 권한·새 개선점, 9시까지 반복").
- 엔진 2.26.1: ① `tools.mjs` `VERIFY_PATTERNS`가 `pytest`·`ruff check`·`mypy`·`unittest`·`make test`도 검증으로 셈(명령 자리에 있을 때만, `cat pytest.ini`는 아님). pytest만 돌린 Quant 스텝이 도구 규칙 '검증 안 함'으로 잘못 FAIL될 수 있던 것. ② 최종 PR 합치기 405 "Merge already in progress"는 다시 확인 후 안 막음(7일 거짓 ⛔ 5건). ③ 구현·검수·PM PR 검수의 npm 캐시.
- 잃는 것: 없음. pip 캐시는 해시 확인이 없어 일부러 뺌.
- 재발 방지: `tools.test`(Python 명령 인식·글자만 있는 명령 제외), `flow.test` "2.26.1"(곧 합쳐짐→완료, 아직→대기 후 다음 이벤트에 완료, ⛔ 없음). 변이 2개(pytest 줄 빼기, busy 대기 빼기) 모두 잡힘.

## 보안 점검 (2026-12-12, 밤샘 점검 — 사용자 "보안 점검 해")

- 근거: 허브·세 프로젝트 읽기 전용 점검. 네 저장소 모두 공개라 누구나 댓글을 달 수 있음. 워크플로 권한은 이미 최소, `pull_request_target` 없음, 시작·취소·반영은 소유자 확인이 있음, 비밀값이 코드·기록에 없음.
- 엔진 2.30.0: (1) `pm-unblock`이 PR의 모든 인라인 댓글과 `<!-- orch:` 표시가 있는 모든 댓글을 PM 프롬프트에 넣었고, 그 결과가 `[PM 지시]`로 계획에 붙어 소유자 토큰으로 재개됨 → 소유자·Actions 봇·Codex 봇 댓글만(`core.trustedOnly`). '이미 처리함'·재개 횟수·`plan-revise` '반영함' 표시도 같은 필터. (2) `engine-final-sync`가 PR 브랜치 이름을 `run:` 셸에 바로 넣음 → env + 이름 글자 검사. (3) `workflow-lint.mjs` + `check-projects` S1.
- 잃는 것: 소유자가 아닌 협업자의 댓글은 PM 진단에 들어가지 않음(지금 협업자 없음).
- 재발 방지: `pm-unblock.test`(남의 표시·소유자 이름 봇), `plan-revise.test`(남의 '반영함'), `workflow-lint.test`(허브 워크플로 전체 0곳, 블록·한 줄·outputs 구분), `check-projects.test` S1, 보안 점검표 필수 쌍 10개.
- 아침 제안(사용자 결정): 구현 잡 checkout `persist-credentials: false`(저장소를 비공개로 바꾸면 fetch에도 토큰이 필요해져 공개 범위 결정과 같이), `claude-code-action`을 커밋 SHA로 고정, `engine-stable` 태그 보호 규칙, 의존성 보안 업데이트.

## 구조가 바뀌면 구조 문서도 (2026-12-11, 밤샘 점검 2회차)

- 사용자 요청(2026-12-11): "구조가 바뀔 경우 아키텍처도 자동 반영이 되는 건가".
- 실측: 구조 탭은 main의 `architecture.json`을 바로 읽어 반영은 되지만, 문서 자체가 안 바뀌고 있었다. Quant는 11-25 이후 `quant/kr`·`quant/tax`·`quant/dl`·`quant/forecast`·`quant/brief`·`app/news`·`app/lab`이 생겼는데 구조 문서에 0건. 영향 규칙 `must`가 "그중 하나"라 다른 문서만 바꿔도 통과했고, 새 폴더를 보는 규칙이 없었다.
- 엔진 2.33.0: impact-map `structureRoots`(모듈 폴더 glob). doc-sync가 새로 생긴 모듈의 경로가 `architecture.json`에 없으면 main 대상 실패(스텝 PR 경고). 원래 빠진 것은 안내, `check-projects` D4가 WARN. 면제 `Arch-Impact: none - 이유`(새 모듈의 새 파일 전부가 면제일 때만). 경로 일치는 경계까지(`app/newsletter`가 `app/news`를 대신하지 않음). 구현 프롬프트에 '코드 지도' 규칙.
- 잃는 것: 새 폴더를 만드는 스텝은 구조 문서 한 줄을 더 쓴다. 폴더 단위라(파일 단위 아님) 잦지 않다.
- 재발 방지: `doc-sync.test`(모듈 판정·대조·면제, CLI로 main 실패·스텝 경고·넣으면 통과), `check-projects.test` D4. 변이(새 모듈 판정 끄기) 2개 테스트가 잡음.
- 이어서: 세 프로젝트에 `structureRoots`와 '코드 지도' 섹션을 넣는 PM PR(원래 빠진 모듈 채우기).

## 순찰 깨우기가 프로젝트에 안 닿던 일 (2026-12-12, 밤샘 점검)

- 근거: 12-11 10시(UTC) 뒤 프로젝트 `orchestrator` 실행을 이벤트별로 세니 `repository_dispatch`가 세 프로젝트 모두 0, 정기 실행은 0~1번. 지킴이(2.26.0)는 20분마다 깨웠지만 프로젝트 호출 파일에 `repository_dispatch: types: [orch-patrol]`이 없었다(2.26.0 인수인계의 'sync-engine으로 호출 파일 갱신 필요'를 아무도 안 함). `check-projects` E2가 '다름 orchestrator.yml'로 보였지만 주간 회고에서만 보였다.
- 바로 고침: 세 프로젝트 호출 파일 맞춤 PR(Personal-dashboard #184, ai-teaching #284, Quant-Auto-Trade #466).
- 엔진 2.34.0(재발 방지): 지킴이가 3시간마다 프로젝트 호출 파일을 허브 호출 파일의 `engine-stable` 판과 비교(`keeper.mjs` `callerDrift`·`reportDrift`), 다르면 허브 `[설정]` Issue 하나, 맞으면 닫음. 프로젝트 순찰이 죽어 있어도 허브에서 잡힌다.
- 잃는 것: 3시간마다 GitHub API 읽기 약 40번. `keeper.yml`에 `issues: write`.
- 재발 방지: `keeper.test`(engine-stable 판 비교·허브/시험장 제외·못 읽으면 판단 보류·Issue 열기/그대로/닫기·못 읽으면 안 닫음·3시간마다 부름·권한). 변이 6개 모두 잡힘. 실제 저장소에 돌려 세 프로젝트 `orchestrator.yml` 다름을 정확히 잡음.

## 안 쓰는 환경변수 (2026-12-12, 밤샘 점검)
- 요청: 모든 프로젝트(허브 포함)의 환경변수·비밀값 이름을 실제로 읽는 곳과 맞춰 보고, 안 쓰는 것은 지울 후보로. 앞으로 안 쌓이게 매일 점검에 넣기.
- 대조 결과(2026-12-12): 워크플로가 넘기는 이름, 앱 코드가 읽는 이름, 예시 env 파일, 설정표를 네 저장소에서 맞춰 봄. 코드·문서 안에 죽은 이름은 없었음. 전에 doc-sync가 PD·AI 수업·퀀트에서 '설정표에만 있다'고 보인 `ORCH_*`는 허브 엔진이 프로젝트 변수에서 읽는 이름이라 실제로는 쓰임(거짓 알림).
- 조치(엔진 2.35.0): `ENGINE_ENV`로 엔진이 읽는 이름을 '쓰는 이름'으로 셈(허브 엔진 워크플로와 같은지 테스트), 판정하지 않는 기본값(`GITHUB_*`·`SCREENS_*`)은 '안 씀'에서도 뺌, 예시 env 파일에만 있는 이름도 찾음. `check-projects` S2가 지울 후보를 ⚠️로 알림(주간 회고가 그대로 올림).
- 사람 할 일: GitHub Secrets·Variables와 Vercel·Cloudflare 설정의 실제 목록은 엔진이 못 읽음(이름 목록 API 권한 없음). 아침 보고의 저장소별 '쓰는 이름' 목록에 없는 이름이 설정에 있으면 지울 후보.



## Codex 한도를 저장소 전체가 기억 (2026-12-12, 밤샘 점검)

- 근거: 사용자 질문 "바로 클로드로 넘어가? 원래 대기있어서 느렸잖아". 기록을 보면 한 계획 안에서는 한도 오류 뒤 20~30초 만에 Claude로 넘어갔고(엔진 2.17 전 Quant #404·#410, 허브 #468), 2.18.1부터는 그 계획의 다음 스텝도 바로 Claude였다. 하지만 기억이 계획 하나에만 있어 **새 계획은 매번 Codex를 한 번 시도(1~3분)**했고, **PM PR은 `@codex review`를 부르고 답이 없으면 30분 기다렸다**.
- 엔진 2.36.0: 직접 Codex 검수가 한도로 실패하면 해제 시각을 저장소 라벨 `orch:codex-limit` 설명에 남김(`core.codexLimitMemo`·`codexLimitDesc`·`memoNeedsUpdate`·`withRepoLimit`). 스텝 검수·Codex 구현 대체(`main.mjs`), 계획 감사(`plan-review.mjs` decide), PM PR 반영(`pm-merge.mjs` decidePmMerge)이 모두 이 메모를 읽어 그 시각까지 Codex를 건너뜀. 더 늦은 시각만 메모를 늘림. 시각이 지나거나 8일 넘게 먼 값이면 무시 → 자동으로 Codex 복귀.
- 잃는 것: 없음. 한도 중 Codex가 이미 남긴 판정은 그대로 씀(메모는 빈자리만 채움). 라벨 하나가 저장소에 생김.
- 재발 방지: `flow.test` "Codex 한도 메모(2.36.0)"(계획 A가 한도 → 계획 B 첫 검수부터 Codex 시도 없음 → 메모 지나면 Codex 먼저), `pm-merge.test`(메모 중 바로 Claude 요청·지나면 @codex·이미 받은 판정 유지), `plan-review.test`(메모 중 Claude 감사·지나면 Codex), `core.test`(시각 읽기·지난 값·먼 값·줄이지 않기·라벨 설명 100자). 변이 6개(pm-merge·plan-review·스텝 검수 메모 끄기, 메모 저장 빼기, 줄이기 방지 빼기, 지난 시각 무시 빼기) 모두 잡힘.

## 기본 보안 헤더 (2026-12-12, 밤샘 점검 — 보안 점검 F8)

- 근거: 보안 점검에서 허브·Personal-dashboard·ai-teaching·Quant 모두 `next.config`에 보안 헤더가 0개(F8).
- 상황판 2.41.0: 허브 `next.config.mjs` `securityHeaders`(네 가지, 모든 경로). `check-projects` S3가 모든 Next 프로젝트를 같은 목록으로 확인(새 프로젝트 포함). 프로젝트 세 곳은 각 저장소 PM PR.
- 잃는 것: 다른 사이트에서 화면을 틀(iframe)로 띄울 수 없음(같은 사이트는 됨). 지금 그렇게 쓰는 곳 없음.
- 재발 방지: `check-projects.test` S3(Next 아님 → 항목 없음, 하나라도 빠지면 WARN, 허브 실제 설정 = 점검 목록), 보안 점검표 한 줄.
- 아침 제안: 콘텐츠 보안 정책(CSP)은 프로젝트마다 쓰는 외부 주소를 확인한 뒤 사람이 정함. HSTS는 도메인 설정과 같이 정함.

## 재발 방지 없으면 반영 안 함 (2026-12-12, 밤샘 점검 — 지침 준수 첫 판정)

- 실측: 지침 준수 첫 판정에서 12-11 반영된 PM PR 5건(#511·#503·#500·#498·#495) 본문에 `재발 방지` 표시가 없었다(테스트·변이 검사는 들어 있음). 주간 회고는 본문 표시로 지침 R7을 센다.
- 엔진 2.42.0: `pm-merge`가 본문에 `재발 방지`가 없으면 반영하지 않고 기다리며 댓글로 한 번 알린다. 모든 프로젝트의 PM PR에 같이 적용(공통 엔진). 같이: main과 충돌한 PM PR은 CI가 아예 돌지 않아 조용히 멈추던 병목(12-12 밤 퀀트 #468·ai-teaching #286) — 커밋마다 한 번 댓글(`orch-pm-conflict:v1 <sha>`)로 알려 PM이 PR 소식으로 바로 봄.
- 잃는 것: 본문만 빠뜨려도 반영이 늦어진다. 그래서 댓글로 바로 알린다.

## 새 화면은 화면 테스트에 (2026-12-11, 밤샘 점검 4회차)

- 사용자 요청(2026-12-11): "간단하게 기능이 화면에 포함되었는가"를 자동으로 확인.
- 실측: 화면 테스트(`scripts/screens/run.mjs`)는 PD·ai-teaching·허브에 있지만, 새 화면(page 파일)을 만들 때 테스트가 그 화면을 열도록 바꾸라는 규칙이 없었다. ai-teaching은 관리자 화면 3개(`/admin` 등)를 테스트가 열지 않고, Quant는 화면 9개인데 화면 테스트가 없다(배포 뒤 HTTP 200 확인만).
- 엔진 2.46.0: `screen-routes.mjs`가 Next.js app 라우터 page 파일 → 화면 경로를 만들고, 화면 테스트 코드에 그 경로가 따옴표 바로 뒤 글자로 있는지 본다(동적 경로는 고정 부분 + `/`). doc-sync 4번: 새로 생긴 화면이 빠지면 main 대상 실패, 스텝 PR 경고. 원래 빠진 화면은 안내. 열 수 없는 화면은 impact-map `screensSkipRoutes`(예 `"/admin/**"`) 또는 커밋 `Screens-Impact: none - 이유`. `check-projects` U3: 화면 프로젝트에 화면 테스트가 없거나 빠진 화면이 있으면 WARN. 구현 프롬프트에 규칙.
- 잃는 것: 새 화면 스텝은 화면 테스트에 한 줄(경로 열기)을 더 쓴다. 글자 대조라 테스트가 실제로 그 화면을 잘 검사하는지까지는 보지 않는다(그건 화면 테스트와 검수 몫).
- 재발 방지: `screen-routes.test`(경로 만들기·대조·예외·CLI로 main 실패·스텝 경고·넣으면 통과), `check-projects.test` U3.
- 같이(12-12 밤): 화면 테스트 파일이 있어도 package.json에 `screens` 스크립트가 없으면 CI `screens` 잡(`npm run screens`)이 "Missing script"로 실패한다(퀀트 #468 첫 CI). doc-sync가 화면 테스트가 있는 저장소에서 이 스크립트(`scripts/screens/run.mjs`를 부름)를 확인해 스텝 PR에서도 막고(어차피 CI가 실패하므로), `check-projects` U3는 FAIL. 재발 방지: `screensScriptProblem` 테스트 8줄, CLI·U3 테스트, 변이 4개 잡음.
- 이어서: 퀀트 화면 테스트(#468, 화면 9개)와 ai-teaching 관리자 화면 3개를 여는 검사(#286)를 올림 — 반영되면 U3 경고 0.

## 건강검진에 안 쓰는 환경변수 (2026-12-12, 밤샘 점검)

- 진단: 안 쓰는 환경변수(엔진 2.35.0 S2)는 주 1회 회고의 프로젝트 점검에서만 보여, 이름을 지우거나 새로 남긴 것을 일주일 뒤에야 알았다.
- 상황판 2.49.0: `health.yml`이 등록 저장소를 토큰 없이 얕게 받고(공개 저장소라 열쇠가 필요 없음), `health.mjs` `unusedEnvAt`이 S2와 같은 `envViolations`로 판정해 🟡. 받기 실패·impact-map 없음은 건너뜀. 지금 네 저장소 모두 0개.
- 재발 방지: `health.test`(같은 판정·받기 실패 건너뜀·🟡만·멘션 없음·main이 받은 폴더를 넘김·워크플로가 토큰 없이 받음), 변이 확인.

## PM 검수는 CI를 다시 돌리지 않음 (2026-12-12, 밤샘 점검)

- 진단: PM PR 대체 검수(Opus)가 이미 CI를 통과한 커밋에서 전체 테스트를 다시 돌리고, 허용 안 된 `npm run typecheck`를 시도해 거절됐다(#520: 거절 3번). 판정문에 "타입 검사를 못 돌렸다"는 군말이 섞여 읽는 사람이 헷갈리고, 시간·토큰도 더 든다. 검수는 `decidePmMerge`가 CI 통과 뒤에만 연다.
- 엔진 2.53.0: 프롬프트에 CI 통과 사실을 적고 전체 재실행 지시를 뺌. 의심 가는 곳만 `node`·테스트 파일 하나로 확인. 검수자 허용 명령에서 `npm test` 제거(권한 줄이기).
- 재발 방지: `pm-merge.test`(CI 대기·실패면 검수 요청 없음, 프롬프트에 재실행 지시 없음, 허용 명령에 npm 없음), 변이 확인(프롬프트·권한 각각 되돌리면 실패).

## 건강검진이 이미 고친 실패는 안 셈 (2026-12-12, 밤샘 점검)

- 진단: 건강검진을 실제 저장소에 돌려 보니 허브 48건·퀀트 39건·대시보드 19건 "실행 실패"로 🟡이었는데, 하나하나 보면 모두 그 뒤 다시 성공한 실패였다(오전 pull_request_target 시작 실패 46건은 엔진 2.23.4에서 이미 고침, 나머지는 같은 브랜치 다음 커밋에서 통과). 고칠 게 없는데 🟡이 하루 내내 남아 진짜 문제를 가린다.
- 상황판 2.54.0: `failGroups`가 실패를 묶고(startup_failure는 워크플로 단위, 그 밖은 워크플로·브랜치 단위), `fixedFailIds`가 묶음마다 가장 늦은 실패 뒤 성공한 실행을 한 번 물어 "다시 성공"이면 뺀다. 남은 실패만 3건 이상이면 🟡, 뺀 수는 괄호로. 확인은 최대 40번이고 모르면 실패로 둔다. 실측: 네 저장소 모두 실패 🟡이 사라짐(순찰 부족 🔴·퀀트 [설정] 알림은 그대로 남음).
- 재발 방지: `health.test`(묶는 규칙·늦은 시각 기준·24시간 밖 제외·다시 성공이면 빠짐·상한 초과와 읽기 실패는 실패로·checkRepo 전체 🟢/🟡·괄호 문구), 변이 2개(묶음 확인을 빼면·startup_failure도 브랜치로 묶으면) 잡음.

## 구현 단계 테스트 대기 (2026-12-12, 밤샘 점검 — 병목)
- 측정: 퀀트 구현 잡 6건 중 3건이 942~1309초인데 턴은 10~28번뿐. 전체 테스트가 CI 3분16초·로컬 4분43초라 Bash 기본 제한 2분에 잘림 → 백그라운드로 다시 돌리고 기다림(`TaskStop`), 한 건은 `ScheduleWakeup`으로 넘겨 35초 만에 결과 없이 끝남.
- 조치(엔진 2.61.0): 구현·수정 프롬프트 `IMPL_TESTS`(작업 중 관련 테스트만, 끝에 전체 한 번 앞에서 timeout 10분), Claude 단계 `BASH_DEFAULT_TIMEOUT_MS=600000`, `--disallowedTools "ScheduleWakeup,CronCreate"`.
- 재발 방지: 도구 규칙 4번(나중에 깨우기·결과 안 읽은 백그라운드 검증 = 위반, 검수 FAIL), `tools.test`·`tool-rules.test`·`core.test` 2.61.0. 변이 7종 확인.
- 다음에 볼 것: 반영 뒤 퀀트 구현 잡 시간(목표: 1회 10분 안쪽). 주간 회고 `[orch-tokens]` seconds로 확인.
