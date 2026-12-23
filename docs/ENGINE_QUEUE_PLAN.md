# 엔진 대기열 개선 설계 (ENGINE_QUEUE_PLAN)

> 상태: 종료 — 엔진 2.17.0(#475)에서 `orch-usage` 그룹을 모두 없애고 Codex 스텝 앞뒤 잠금 `refs/orch-lock/codex`(`scripts/orch/codex-lock.mjs`)로 대체해 PR-A~C는 진행하지 않는다. 이 문서는 종료된 설계 기록으로 보존한다. 아래 (A)~(F)의 "PM이 PR로 올린다"·"PR마다 넣을 것" 같은 실행 지시는 당시 계획이며 지금은 따르지 않는다.

목표: Codex 작업만 `orch-usage`로 직렬화하고, Claude 감사·수정은 따로 돌리며, 대기열에서 취소(cancelled)된 요청은 자동으로 한 번 다시 시도한다.

- (당시 계획) 이 문서는 **설계 명세**였다. 실제 변경 대상인 `.github/workflows/`·`scripts/orch/`는 구현 Claude가 고칠 수 없으므로(CLAUDE.md, ORCH_MANUAL 5장), 당시에는 PM이 PR-A·PR-B·PR-C 세 건으로 올릴 계획이었으나 2.17.0 Codex 잠금으로 대체되어 진행하지 않는다. 반영 조건은 (F)절(기록).
- 줄 번호는 이 문서를 쓸 때(엔진 `scripts/orch/VERSION` 2.9.0, main `da09105`) 실제 파일을 열어 확인한 값이다. 계획 맥락에 적힌 줄 번호와 다른 경우 실제 줄을 쓰고 "(맥락 표기 a~b)"로 함께 적었다.
- "Actions 봇"은 `github-actions[bot]`(user.id 41898282, type `Bot`)이다. `scripts/orch/plan-review.mjs:15` `ACTIONS_BOT_ID`, 작성자 검사는 `plan-review.mjs:24`.
- 표기: `파일:줄` 또는 `파일:시작~끝`.

---

## (A) 대기열 정책과 보장 범위

### 현재 상태

- GitHub Actions `concurrency`는 **그룹마다 실행 중 1개 + 대기 1개**만 둔다. `cancel-in-progress: false`여도 새 실행이 대기열에 들어오면 **기존 대기 실행이 취소(cancelled)** 된다. 그래서 같은 그룹에 세 건 이상이 몰리면 가운데 것이 사라진다.
- `orch-usage`가 실제로 지켜야 하는 것은 Codex 로그인 캐시(`codex-auth-*`) 하나뿐이다. 이 캐시를 복원(`actions/cache/restore` key `codex-auth-latest`, restore-keys `codex-auth-`)하고, 토큰이 바뀌면 다시 암호화해 저장(`codex-auth-<run_id>`)한 뒤 옛 항목을 지우는(prune) 단계가 동시에 돌면 갱신된 토큰이 덮여 로그인이 깨질 수 있다. 예: `plan-review.yml:59~107`, `claude-work.yml:83~116`(진단), `claude-work.yml:134~172`(Codex 구현).
- 그런데 지금은 Claude 단계까지 같은 잡/워크플로 안에 있어서, Claude(Opus) 감사·수정이 도는 동안에도 `orch-usage`를 붙잡고 있다. 대기 시간이 길어지고, 그만큼 뒤 요청이 대기 칸에서 밀려 취소될 가능성이 커진다.

### orch-usage 사용처 전체 표

| 사용처 | 현재 그룹(파일:줄) | Codex 외 단계가 그룹을 점유하는가 | 목표 그룹 | 이번 PR 대상 | 남은 취소 위험 / 후속 과제 |
|---|---|---|---|---|---|
| plan-review | 잡 `review` 단위 `orch-usage` (`plan-review.yml:26~28`) | 예: Claude 대체 감사 `plan-review.yml:109~136`, 게시·후속 `138~165`가 같은 잡 | `codex-review` 잡만 `orch-usage`; `claude-review` 잡 `plan-review-<issue>`, `publish` 잡 `plan-review-publish-<issue>` | **PR-A** (+ 재시도 PR-C) | 대기 중 Codex 잡이 밀려 취소될 수 있음 → PR-C의 취소 1회 재시도로 결과 또는 '감사 실행 취소 2회' 댓글에 도달 |
| idea-review | 잡 `review` 단위 `orch-usage` (`idea-review.yml:27~29`) | 예: Claude 단계 `idea-review.yml:108~126`과 게시 `128~135`까지 그룹 점유 | (후속) Codex 단계만 별도 잡 | 아니오 | 대기 중 취소되면 의견 댓글 없음. **후속 과제: Codex 단계만 잡 분리 + 재시도 감지 추가** |
| pm-unblock | 잡 `unblock` 단위 `orch-usage` (`pm-unblock.yml:17~19`) | 예 (같은 잡) | (후속) Codex 단계만 별도 잡 | 아니오 | 대기 중 취소되면 해제 제안 없음. **후속 과제: Codex 단계만 잡 분리 + 재시도 감지 추가** |
| plan-next | 워크플로 전체 `orch-usage` (`plan-next.yml:14~16`) | 예: Claude PM 단계 `plan-next.yml:69~86` | (후속) Codex 단계만 별도 잡 | 아니오 | 대기 중 취소되면 다음 계획 없음(자동 모드 순찰 `main.mjs:582~586`이 다시 부르기는 함). **후속 과제: Codex 단계만 잡 분리 + 재시도 감지 추가** |
| plan-revise | 워크플로 전체 `orch-usage` (`plan-revise.yml:15~17`) | 예: Claude 단계 `plan-revise.yml:44~` | (후속) Codex 대체 단계만 별도 잡 | 아니오 (PR-A의 recover가 '디스패치됐는지'만 확인) | 디스패치된 plan-revise가 대기 중 취소되면 계획 수정이 안 됨. **후속 과제: Codex 단계만 잡 분리 + 재시도 감지 추가** |
| usage | 워크플로 전체 `orch-usage` (`usage.yml:17~19`) | 예: Claude 사용량 조회 `usage.yml:39~` | (후속) Codex 조회만 별도 잡 | 아니오 | 정기 실행이라 한 번 취소돼도 다음 주기에 갱신됨. **후속 과제: Codex 단계만 잡 분리 + 재시도 감지 추가** |
| codex-login | 워크플로 전체 `orch-usage` (`codex-login.yml:13~15`) | 아니오 (로그인 자체가 캐시 쓰기) | 유지 | 아니오 | 사람이 수동 실행 → 취소되면 다시 실행. **후속 과제: 재시도 감지 추가 여부 검토** |
| claude-work | 잡 `work` 단위: `impl==codex` 또는 `diag==true`(Codex 원인 분석이 붙는 fix, `main.mjs:157`)면 `orch-usage`, 아니면 `work-<run_id>` (`claude-work.yml:25~27`, 2.9.1 #416) | 예: 진단이 붙은 fix면 Claude 수정 단계(`claude-work.yml:124~`)까지 그룹 점유. 진단 없는 일반 fix는 2.9.1부터 `work-<run_id>` | `impl==codex` → `orch-usage`; 진단 실행 → `diagnose` 잡만 `orch-usage`; 그 밖의 fix·implement → `work-<run_id>` | **PR-B** (+ 재시도 PR-C) | 진단 잡·Codex 구현 잡이 대기 중 취소될 수 있음 → PR-C 재시도로 결과 또는 '대기열 취소 2회' block에 도달 |
| orchestrator advance (참고: orch-usage 아님) | 잡 단위 `orch-${{ workflow_run.pull_requests[0].number \|\| pull_request.number \|\| issue.number \|\| inputs.pr \|\| event_name }}` (`orchestrator.yml:34~36`, 맥락 표기 33~35) | — | workflow_run 이벤트는 `orch-wr-<display_title>` | **PR-C** | 지금 PR이 없는 claude-work 완료 이벤트는 모두 `orch-workflow_run` 한 그룹이라 서로 다른 Issue의 완료 이벤트가 대기 1칸을 두고 서로 밀어낸다. 순찰은 `orch-schedule`·`orch-push`로 따로라 완료 처리와 직렬화되지 않는다 → (D)절 |

### 목표 상태와 보장 범위

- 정책: `orch-usage` 그룹은 **Codex 로그인 캐시를 복원·사용·갱신하는 잡에만** 붙인다. Claude 단계, 댓글 게시, 후속 디스패치는 Issue별 또는 실행별 그룹으로 옮긴다.
- **보장 범위**: PR-A~C가 "취소 없이, 또는 요청당 1회 재시도로 결과에 도달"을 보장하는 대상은 **plan-review와 claude-work뿐**이다.
- idea-review·pm-unblock·plan-next·plan-revise·usage·codex-login은 위 표의 '남은 취소 위험'이 그대로 남는다. 후속 과제는 "Codex 단계만 잡 분리 + 재시도 감지 추가"이며 이 계획 범위 밖이다. **PR-C의 재시도는 이들을 덮지 않는다.**
- 등록 프로젝트 반영(sync-engine)도 이 계획 밖이다.

---

## (B) PR-A plan-review 분리

### 현재 상태

- `plan-review.yml:5` run-name `plan-review #<issue>`. 트리거는 `issues` opened·edited와 `workflow_dispatch`(입력 `issue` 하나) (`plan-review.yml:7~12`). 그래서 실행 시작 시점에는 해시·라운드가 없고 prepare가 정한다.
- 잡 하나(`review`)가 `orch-usage`를 잡고(`26~28`), prepare(`44~56`) → Codex 감사(`59~107`) → 'Decide Claude fallback'(`110~122`): `REVIEWER==claude`이거나, Codex 결과가 유효하지 않고(`CODEX_OK!=true`) `ORCH_OPUS`가 꺼짐(off·false·0·no·disable(d))이 아닐 때 Claude(Opus) 실행(`123~136`) → 게시(`138~151`) → Auto start(`153~158`, BOT_PAT으로 `orch:go` 라벨) · Auto revise(`159~165`, `plan-revise.yml` 디스패치).
- `plan-review.mjs`
  - `previousReviews`(`20~33`): Actions 봇(`24`) 댓글의 `orch-plan-review:v1` 마커를 verdict(ERROR 포함)와 상관없이 모두 라운드로 센다.
  - `decide`(`39~55`, 맥락 표기 38~54): STOP 라벨이면 skip(`40~42`), 마지막 마커 해시가 같으면 skip(`48`), 마커 수가 3 이상이면 skip(`49`).
  - `reviewComment`(`114~132`): review가 없으면 verdict `ERROR` 마커를 만든다(`118`).
  - `autoNext`(`141~145`): 자동 모드에서 OK→go, REVISE→revise(마지막 라운드면 final), 그 밖→none.
  - `prepare`(`157~169`): 라운드·해시를 정하고 프롬프트·스키마를 `RUNNER_TEMP`에 쓴다(`166~167`).
  - `publish`(`171~193`, 맥락 표기 170~191): 결과 파일을 읽고, 리뷰가 있을 때만 Issue를 다시 읽어 lint(`181~186`), 준비 당시 `HASH`로 댓글 게시(`187~188`) 후 `autoNext` 결과를 출력(`189~191`).
- 문제: (1) Claude 감사·게시·후속이 `orch-usage`를 점유한다. (2) 게시(`188`)와 후속 단계(`153~165`) 사이에 취소되면 후속이 빠지고, 다시 돌려도 `decide`(`48`)가 "이미 감사함"으로 skip한다. (3) ERROR 댓글도 라운드를 하나 써 버린다(`previousReviews`가 verdict를 보지 않음). (4) 감사 도중 본문이 바뀌어도 옛 `HASH`로 판정 댓글을 달고 자동 후속까지 실행한다.

### 목표 상태 — 잡 구성

```
prepare (concurrency 없음)
  └─ codex-review   if: prepare.skip=='false' && prepare.mode=='review' && prepare.reviewer=='codex'
  │                 concurrency: orch-usage (cancel-in-progress: false)
  └─ claude-review  needs: [prepare, codex-review], if: always() && 아래 조건
  │                 concurrency: plan-review-<issue> (cancel-in-progress: false)
  └─ publish        needs: [prepare, codex-review, claude-review], if: always() && prepare.skip=='false'
                    concurrency: plan-review-publish-<issue> (cancel-in-progress: false)
```

- 워크플로 단위 `concurrency`는 두지 않는다(건너뛰는 이벤트가 대기 칸을 차지하지 않게 — 지금 `plan-review.yml:24~25` 주석의 이유 유지).
- `<issue>` = `inputs.issue || github.event.issue.number`.
- **claude-review 실행 조건** (지금 `110~122`의 규칙 유지, 3가지 중 하나 + ORCH_OPUS):
  1. `prepare.reviewer == 'claude'` (Codex OFF·로그인 키 없음 → 주 감사가 Claude), 또는
  2. `codex-review` 잡 결과가 `skipped` 또는 `failure`, 또는
  3. `codex-review`가 `success`지만 유효한 판정 파일이 없음(잡 출력 `ok != 'true'`; 지금 `84~85`의 `parseReview` 검사와 같은 기준),
  - 그리고 (1이 아닌 경우) `ORCH_OPUS`가 꺼짐(off·false·0·no·disable(d), 대소문자·공백 무시)이 아님. 1번은 지금처럼 ORCH_OPUS와 상관없이 실행한다(`decide` `52`가 이미 Opus 가능 여부로 reviewer를 정함).
  - `codex-review`가 `cancelled`면 claude-review를 돌리지 않는다(취소는 (D)절 재시도로 처리; Claude 대체로 덮으면 '취소 감지'가 사라짐).
- **잡 간 전달**
  - prepare → 뒤 잡: 출력 `skip`·`reason`·`mode`(review|recover)·`round`·`reviewer`·`hash`, 그리고 프롬프트·스키마. Claude용 프롬프트는 지금처럼 출력(`prompt`, `168`)으로, Codex용 프롬프트 파일과 스키마(`plan-review-prompt.md`, `plan-review-schema.json`)는 artifact `plan-review-input-<run_id>`로.
  - codex-review → publish: `codex-plan-review.json`을 artifact `plan-review-codex-<run_id>`로, 출력 `ok`·`note`.
  - claude-review → publish: `.orch/PLAN_REVIEW.json`을 artifact `plan-review-claude-<run_id>`로, 출력 `ran`.
  - **전달하지 않는 것**: `~/.orch/codex-auth.enc`·`~/.codex/auth.json`, `CODEX_AUTH_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `BOT_PAT`, `github.token`. 자격 증명은 각 잡이 자기 `secrets`/`github.token`에서 직접 읽고, artifact에는 판정 JSON·프롬프트만 올린다. Codex 로그인 제거(`91~93`)·캐시 저장·정리(`94~107`)는 `codex-review` 잡 안에서 끝낸다.

### 목표 상태 — 발행 규칙 (먼저 게시하고 나중에 고치는 방식은 쓰지 않는다)

① **Issue별 발행은 `publish` 잡 하나뿐**이고, 그룹 `plan-review-publish-<issue>`로 같은 Issue의 발행을 직렬화한다. 댓글 게시·라벨·디스패치는 모두 이 잡에서만 한다.

② **게시 전 중복 확인**: 같은 그룹 안에서 댓글 목록을 다시 읽는다. Actions 봇(`previousReviews` `24`와 같은 작성자 검사: `user.id === 41898282 && user.type === "Bot"`)이 단, 같은 `hash`·`round`의 **유효 판정**(kind=verdict, verdict OK·REVISE) 댓글이 이미 있으면 새 판정 댓글을 달지 않고 ⑤ 후속 복구로 간다.

③ **발행 직전 해시 재확인**: 게시 전에 Issue 본문을 다시 읽어 `planHash(parsePlan(body).plan)`가 prepare의 `HASH`와 다르면, 판정 댓글 대신 `kind=stale` 마커 댓글("오래된 판정 — 자동 실행 없음")만 달고 후속(go·revise)을 하지 않는다. (본문 수정 이벤트가 새 plan-review를 이미 부르므로 새 해시 감사는 그쪽이 한다.)

④ **마커 v2와 라운드 계산**
- 새 마커: `<!-- orch-plan-review:v2 {"hash","round","run_id","run_attempt","kind":"verdict|stale|error","verdict","reviewer","findings"} -->`.
- 라운드 계산(`previousReviews` `20~33`, `decide` `48~49`)은 **kind=verdict이고 verdict가 OK·REVISE인 댓글만** 센다. **같은 hash는 가장 작은 댓글 ID 하나만** 센다.
- stale·error·중복 댓글은 라운드 수와 "이미 감사함"(`48`) 판단에서 빠진다.
- **호환**: 기존 v1 마커(kind 없음)는 verdict가 ERROR가 아니면 kind=verdict로 본다(ERROR v1은 error로 봄).
- error가 라운드를 쓰지 않아서 같은 해시로 감사가 무한 반복될 위험은 (D)절의 **해시당 재시도 1회 예산**으로 막는다. 취소가 아닌 오류(error 판정)는 재시도하지 않는다(⑥·(D)⑤g). 같은 해시로 다시 감사하려면 사람이 재실행하거나 본문을 고친다.

⑤ **판정 게시와 후속 완료를 나눈다**
- publish는 판정 댓글을 단 뒤 `autoNext`(`141~145`) 결과(go·revise·none)를 실행하고, 그다음 Actions 봇 마커 댓글 `<!-- orch-plan-review-next hash=<H> round=<R> next=<go|revise|none> -->`를 단다. 자동 모드가 꺼져 있어도 `next=none`으로 단다.
- 현재 해시의 유효 판정은 있는데 next 마커가 없으면 **'후속 미완료'** 로 보고 복구한다:
  - go: Issue에 `orch:go` 라벨이 이미 있으면 라벨 추가를 생략.
  - revise: 판정 댓글 `created_at` 이후에 만들어진 `plan-revise #<issue>` 실행(run-name `plan-revise.yml:5`)이 있으면(상태 무관) 디스패치를 생략. final 여부는 판정 마커의 round로 `autoNext`를 다시 계산.
  - 그다음 next 마커를 단다.
- 후속 실행에 BOT_PAT이 필요하므로(`plan-review.yml:156`, 소유자 라벨이어야 엔진이 시작) publish 잡만 BOT_PAT을 받는다.

⑥ **복구 진입로 (mode=recover)**
- `decide`(`39~55`)에 경우를 더한다: STOP 라벨 검사(`40~42`) 뒤, "현재 해시의 유효 판정이 있고 next 마커가 없고 자동 모드" → `{skip:false, mode:"recover", hash, round(그 판정의 round)}`. 그 밖에 현재 해시의 유효 판정이 있으면 지금처럼 skip("이미 감사함").
- prepare가 `mode=recover`를 출력하면 `codex-review`·`claude-review`는 건너뛰고(`if`에 `mode=='review'`), publish는 ⑤만 한다(판정 댓글을 새로 달지 않음).
- 이 경로를 쓰는 곳: 워크플로 재시도, 사람의 수동 재실행(`workflow_dispatch`), (D)절의 recover 재요청. 모두 같은 경로.
- `orch:go`가 이미 붙은 Issue는 STOP 라벨로 skip되므로 go 후속은 이미 끝난 것으로 본다.

⑦ **방어**: 그래도 같은 hash·round 유효 판정이 2개 이상이면 가장 작은 댓글 ID만 유효로 본다. 후속은 next 마커가 없을 때만 한 번 한다(⑤·⑥이 그룹 `plan-review-publish-<issue>` 안에서 next 마커를 다시 읽고 판단).

- publish 잡 자체가 그룹 대기열에서 밀려 취소되는 경우는 (D)절 plan-review 처리(⑤ reconcilePlanReview)가 맡는다.
- **기존 테스트 변경**: `scripts/orch/plan-next.test.mjs:86~94`는 지금 plan-review·idea-review 둘 다 "워크플로 단위 concurrency 없음 + 잡 단위 `group: orch-usage`"를 단언한다(`91~92`). PR-A는 plan-review에 대해서만 "**codex-review 잡만 orch-usage, 워크플로 단위 concurrency 없음, claude-review·publish 잡은 issue별 그룹**"으로 바꾸고, idea-review 단언은 그대로 둔다.

---

## (C) PR-B claude-work fix 분리

### 현재 상태

- `claude-work.yml:5` run-name `claude-work #<issue> <mode> step <N>[ (codex)]`. 입력은 issue·mode·step·impl(`10~13`).
- `work` 잡 그룹은 `impl=='codex' || diag=='true'`면 `orch-usage`, 아니면 `work-<run_id>`(`claude-work.yml:25~27`, 2.9.1 #416). `diag`는 `main.mjs:157`이 fix이고 retries ≥ 2(Codex 원인 분석 대상)일 때만 넘긴다. 그래서 진단 없는 일반 fix는 더 이상 `orch-usage`를 쓰지 않지만, **진단이 붙은 fix**는 Claude 수정 단계까지 `orch-usage`를 점유한다.
- 실제 Codex 진단 조건: `steps.prep.outputs.skip != 'true' && steps.prep.outputs.diagnose == 'true' && steps.prep.outputs.impl != 'codex' && vars.ORCH_CODEX != 'off'` (`claude-work.yml:84`·`92`, 맥락 표기 82~93). 진단 단계(`90~110`)는 `continue-on-error`라 실패해도 프롬프트 합치기(`117~120`, `diag.mjs`가 `codex-diag.md`가 있을 때만 붙임)와 Claude(`121~132`)가 돈다(맥락 표기 90~128).
- `main.mjs` `prepare`(`746~811`, 맥락 표기 746~808): 상태·스텝만 확인(`748~754`)하고, 대상 브랜치를 `origin/<branch>`로 체크아웃(implement `757~761`, fix `763~766`), `start_sha`(`787`), `impl`(`788~789`), `work-prompt.md`(`790`), `diagnose`(= fix이고 retries ≥ 2, `792~794`, `diag-prompt.md`), `model_args`·`model`(`795~810`)을 정한다.
- `commitAndPush`(`821~858`): `START_SHA` 기준으로 커밋을 만들고 `git push <url> HEAD:refs/heads/<branch>`(`856`) — 원격 브랜치가 그사이 바뀌었는지는 확인하지 않는다(일반 push라 fast-forward가 아니면 거부되지만 그 경우 단계 실패 → WORK_RESULT=failure → block).
- `publish` 잡(`claude-work.yml:203~246`, 맥락 표기 203~244)은 concurrency 없음, `needs.work.result`·출력(`229~238`, 맥락 표기 221~238)을 받는다.

### 목표 상태 — 잡 구성과 그룹

```
prepare   (concurrency 없음)  — main.mjs prepare, 출력과 artifact를 만든다
diagnose  needs: prepare, if: prepare.skip!='true' && prepare.diagnose=='true' && prepare.impl!='codex' && vars.ORCH_CODEX!='off'
          concurrency: orch-usage
work      needs: [prepare, diagnose], if: always() && prepare.skip!='true' && needs.diagnose.result != 'cancelled' && needs.prepare.result=='success'
          concurrency: impl=='codex' → orch-usage, 그 밖 → work-<run_id>
publish   needs: [prepare, diagnose, work], if: always()  (concurrency 없음 — 지금 208~209 주석 유지)
```

- 그룹 선택: `impl==codex` → `work` 잡이 `orch-usage`. 진단 실행 → `diagnose` 잡만 `orch-usage`(work는 `work-<run_id>`). 그 밖의 fix·implement → `work-<run_id>`.

### 확정할 것

① **체크아웃 SHA**: prepare가 정한 `start_sha`(`main.mjs:787`)를 출력하고, `diagnose`·`work` 잡은 브랜치 최신(`origin/<branch>`)이 아니라 **`start_sha`를 체크아웃**한 뒤 `git checkout -B <branch> <start_sha>`로 같은 브랜치 이름에서 작업한다. (prepare와 work 사이에 다른 실행이 브랜치를 움직여도 프롬프트를 만든 코드와 작업 코드가 같다.)

② **브랜치 전진 시 푸시 거부**: `work` 잡이 푸시 전에 `git ls-remote origin refs/heads/<branch>`로 원격 head를 읽어 `start_sha`와 다르면 **푸시하지 않고** 출력 `blocked='작업 중 브랜치가 바뀜 (start <sha7> → 원격 <sha7>)'`, `changed=false`로 publish에 넘긴다(publish는 지금 `928`처럼 block). **force push는 하지 않는다.** implement의 새 스텝 브랜치(원격에 아직 없음)는 "원격 없음"을 정상으로 본다.

③ **전달 항목**
- prepare 출력: `skip`·`branch`·`start_sha`·`impl`·`diagnose`·`model_args`·`model`·`request`((D)절 requestId; prepare가 상태와 비교해 통과한 값).
- 프롬프트 파일: `work-prompt.md`, `diag-prompt.md`는 artifact `work-input-<run_id>`. (Claude용 `prompt` 출력은 지금처럼 `diag.mjs`가 work 잡 안에서 다시 만든다 — `diag.mjs:10~15`.)
- 자격 증명(BOT_PAT·CODEX_AUTH_KEY·Codex 캐시·Claude 토큰)은 artifact·출력으로 넘기지 않는다. 각 잡이 `secrets`에서 직접 읽는다. 신뢰 스크립트 복사(`claude-work.yml:49~50`)는 각 잡이 main에서 다시 한다.

④ **진단 결과 전달**: `diagnose` 잡의 result(success·failure·skipped·cancelled)와 `codex-diag.md` artifact(파일이 없으면 업로드 생략)를 `work`에 넘긴다.
- success → artifact를 받아 `diag.mjs`로 합친다.
- failure·skipped → 지금처럼 **진단 없이 work를 실행**한다(`claude-work.yml:93` continue-on-error, `117~132` 동작 유지). 진단 잡에서 Codex가 실패해도 잡 자체는 success로 끝나게 둔다(지금 단계 동작과 같게).
- **cancelled → work를 돌리지 않는다.** publish가 `WORK_RESULT=cancelled`로 받아 (D)절로 넘긴다.

⑤ **skip**: `prepare.skip=='true'`면 diagnose·work 모두 건너뛰고, publish는 지금처럼 `SKIP=true`로 바로 끝(`main.mjs:916`, 맥락 표기 915).

⑥ **publish 입력**: work 잡 result·출력(`WORK_RESULT`, `SKIP`, `BRANCH`, `CHANGED`, `BLOCKED`, `SUMMARY`, `TOOLS`, `MODEL`, `LIMIT_UNTIL`, `IMPL` — 지금 `claude-work.yml:229~238`)을 지금처럼 받고, 더해서 `DIAG_RESULT=needs.diagnose.result`와 `REQUEST`를 받는다. `SKIP`은 prepare 출력에서 받는다. `WORK_RESULT` 계산: diagnose가 cancelled면 `cancelled`, 아니면 `needs.work.result`.

---

## (D) PR-C cancelled 자동 재시도

### 현재 상태

- 실행 상태는 Issue 본문에 있고 `save`(`main.mjs:74~82`)는 읽어 둔 본문에 패치를 덮어쓴다(비교 후 쓰기 없음) → 동시에 쓰면 나중 쓴 쪽이 이긴다.
- `dispatchWork`(`137~156`, 맥락 표기 137~155) 입력은 issue·mode·step·선택 impl뿐(`153`). 요청을 구분하는 키가 없다.
- fix 요청 때 `fixFrom`(PR head)을 저장(`482`, `566`).
- 완료 이벤트 처리(`702~713`, 맥락 표기 702~711): `display_title`에서 issue를 읽고(`704`) `conclusion==success`면 무시(`705`), 그 밖은 `recoverPushedWork` 후 block(`709~710`). 잡만 취소되고 always() publish가 success로 끝나면 감지되지 않는다.
- `recoverPushedWork`(`894~913`, 맥락 표기 891~912)는 implementing에서만 동작(`896`).
- 순찰: `watchdog`(`573~587`)은 `orch:run` Issue만 돌고, `watchOne`(`589~668`)이 implementing 10분 후 1회 재디스패치(`617~632`, 필드 `redispatchedAt`). 이 판단도 본문 상태 필드뿐이라 완료 처리와 겹치면 두 번 나갈 수 있다.
- `orchestrator.yml` workflow_run 구독은 `[ci, claude-work, claude-review]`(`10~11`), 잡 필터의 workflow_run 조건(`44~47`). plan-review 완료는 받지 않는다.
- 쓰기 클라이언트: `main.mjs:20` `gh()`=BOT_PAT(소유자 계정으로 기록), `21` `ro()`=`GITHUB_TOKEN`. advance 잡 권한은 `issues: read`(`orchestrator.yml:60`), claude-work publish 잡은 `contents: read`·`actions: write`(`claude-work.yml:210~212`)뿐이다.

### 목표 상태

#### ① 요청 연결

- **claude-work**: `dispatchWork`가 요청마다 `requestId`(예: `Date.now().toString(36)` + 랜덤 4자, 영숫자만)를 만들어 run 상태 `requestId`에 저장하고, dispatch 입력 `request`로 넘긴다. run-name(`claude-work.yml:5`)에 ` req <id>`를 **끝에** 붙인다 → `claude-work #12 fix step 2 req lq3x9a-7f2k`. (기존 매칭 `main.mjs:621`·`626`·`638`의 `#<n> `·`#<n> implement step <k>` 부분 문자열과 `704` 정규식은 그대로 맞는다.)
  - 재시도 디스패치는 `dispatchWork(run, mode, { requestId })`로 **같은 requestId**를 넘긴다. 그 밖의 디스패치(onFail `566~568`, 재검수 FAIL `482~484`, 다음 스텝 `361`, orch:go 재개 `225`, 한도 → Codex 전환 `119~123`, 스위치 대기 해제 `612~614`)는 새 requestId.
  - **requestId 검사는 세 곳 모두에서 한다**:
    1. `prepare`(`746~811`): 상태·스텝 확인(`748~754`)에 더해 입력 `REQUEST`가 상태 `requestId`와 다르면 `skip=true`.
    2. `publish`(`915~947`): `917~922` 확인에 더해 `REQUEST`가 다르면 아무것도 쓰지 않음(로그만).
    3. 완료 이벤트 처리: `display_title`의 `req <id>`가 상태 `requestId`와 다르면 무시.
  - 그래서 늦게 온 이전 실행이 같은 모드·스텝의 새 요청을 처리하지 않는다. 상태에 `requestId`가 없는 옛 run(엔진 업그레이드 직전 디스패치)은 입력 `request`도 비어 있으므로 "둘 다 없음 = 일치"로 본다.
- **plan-review**: Issue 이벤트·수동 실행에는 해시가 없으므로(`plan-review.yml:7~12`) 실행을 prepare의 해시에 연결하지 않는다. `display_title`(`plan-review.yml:5` `plan-review #<issue>`)로 Issue를 찾은 뒤, **처리 시점의 Issue 본문으로 현재 계획 해시 H**를 계산해 키 `(issue, H)`로 처리한다.

#### ② 완료 처리 공통 함수와 중복 방지

- 완료 이벤트 처리와 순찰이 같은 함수 `reconcileWork(issue)`·`reconcilePlanReview(issue)`를 부른다. 두 함수는 이벤트 내용이 아니라 **매번 GitHub의 현재 상태**(Issue 본문·댓글·Actions 실행·잡 목록)를 읽어 판단한다.
- 지금 advance 그룹(`orchestrator.yml:34~36`)은 PR 없는 완료 이벤트가 모두 `orch-workflow_run` 한 그룹이고 순찰(`orch-schedule`·`orch-push`)과도 따로라 이벤트가 밀리거나 겹칠 수 있다.
- **(a) 그룹 키 변경**: workflow_run 이벤트의 그룹 키를 `orch-wr-` + `github.event.workflow_run.display_title`로 바꾼다(제목에 issue·requestId가 들어가므로 다른 Issue·다른 요청의 완료 이벤트가 서로 밀리지 않음). 그 밖의 이벤트 키는 지금 식을 유지. ci·claude-review 완료 이벤트도 제목별 그룹이 된다(제목에 PR 번호·브랜치가 들어감; 같은 제목끼리만 대기 칸을 나눔).
- **(b) 선점 댓글(claim)**: 그룹이 달라도 재요청이 두 번 나가지 않도록, 재요청·소진 처리 전에 Issue에 Actions 봇 마커 댓글을 단다.
  - claude-work: `<!-- orch-retry-claim request=<id> kind=retry|exhausted origin_run=<run_id> origin_attempt=<n> -->`
  - plan-review: `<!-- plan-review-cancel-retry hash=<H> kind=retry|exhausted|recover origin_run=<run_id> origin_attempt=<n> -->`
  - `origin_run`·`origin_attempt`는 **이 처리를 일으킨 실행 시도**(취소된 시도, recover면 후속이 빠진 판정을 낸 시도, 순찰 재디스패치면 멈춘 시도; 실행을 못 찾으면 `none`)다. 선점 승패 키는 지금처럼 (request·kind) 또는 (hash·kind)이고, origin은 '같은 취소를 다시 처리하는 것인지, 재시도 뒤 새로 취소된 것인지'를 가르는 데만 쓴다(④-1 참고).
  - 단 뒤 댓글 목록을 **다시 읽어**, 같은 키(request·kind 또는 hash·kind)의 신뢰 작성자(Actions 봇: id 41898282·type Bot) 마커 중 **가장 작은 댓글 ID가 방금 단 것일 때만** 디스패치·block·소진 댓글을 한다. 진 쪽은 자기 마커 댓글을 `중복 — 무시`로 고치고(PATCH) 아무것도 하지 않는다.
  - 상태 본문(`save` `74~82`)은 나중 쓴 쪽이 이기므로 **상태 필드만으로 중복을 막지 않는다.**
  - 신뢰 작성자를 Actions 봇으로 하려면 마커를 `GITHUB_TOKEN`으로 써야 한다. 그래서 advance 잡 `issues: read` → `issues: write`(`orchestrator.yml:60`), claude-work publish 잡에 `issues: write`를 더하고, 마커는 `ro()` 계열(GITHUB_TOKEN) 클라이언트로 쓴다. (BOT_PAT으로 쓰면 작성자가 소유자 계정이 되어 사람이 단 댓글과 구별되지 않는다.) GITHUB_TOKEN 댓글은 다른 워크플로를 트리거하지 않는다.
  - 순찰의 기존 1회 재디스패치(`617~632`)도 같은 선점 키(`kind=retry`)를 쓴다 → 순찰 재디스패치와 취소 재시도가 **합쳐서 요청당 1회**만 나간다. `redispatchedAt`은 로그·표시용으로만 남긴다.
- **(c) 누락 이벤트 재조회**: 순찰이 `orch:run` Issue(`watchdog` `573~587`)에 더해 **STOP 라벨 없는 열린 `[plan]` Issue**도 돈다. Actions API로 최근 claude-work·plan-review 실행(`/actions/workflows/<file>/runs`, run-name에서 issue·requestId 확인)과 attempt별 잡 목록(`/actions/runs/<run_id>/attempts/<attempt>/jobs`)을 다시 읽어, 처리되지 않은 취소를 같은 함수로 처리한다. 그래서 완료 처리 잡이 대기열에서 밀려도 재시도 경로가 사라지지 않는다.

#### ③ '취소 관측'과 '재시도 처리' 상태를 나눈다

- **취소 관측**: claude-work publish 잡이 `WORK_RESULT==cancelled`(진단 잡 cancelled 포함)일 때 block하지 않고, Issue에 Actions 봇 마커 댓글 `<!-- orch-cancel-observed request=<id> run=<run_id> attempt=<run_attempt> -->`를 남긴다(본문 덮어쓰기 경합을 피하려고 댓글로). publish는 재요청하지 않는다 — 재요청은 완료 처리가 한다.
- **재시도 처리**: ②(b)의 선점 마커.
- 완료 처리는 "이번 시도가 취소됐는지"만 (이벤트의 `run_id`, `run_attempt`)와 같은 취소 관측 마커, 또는 그 attempt의 잡 목록에 `cancelled` 잡이 있는지로 판단한다. **처리했는지는 선점 마커로만** 판단한다. 그래서 publish의 취소 관측 마커가 있어도 완료 처리가 "이미 처리됨"으로 건너뛰지 않는다.
- 같은 완료 이벤트가 다시 와도 선점 마커가 이미 있으므로 재시도 횟수·소진 댓글은 한 번만 반영된다.

#### ④ 재시도 예산과 초기화

- claude-work: **requestId당 재요청 1회**(선점 마커 `kind=retry` 1개). 새 requestId(onFail·재검수 FAIL·다음 스텝·orch:go 재개 등 새 디스패치)는 새 예산. 재시도 디스패치는 같은 requestId를 유지하므로 예산을 공유한다. 사람이 Actions에서 '재실행'한 새 `run_attempt`도 같은 run-name(=같은 requestId)이라 같은 예산을 쓴다.
- plan-review: **해시 H당 1회**. 해시가 바뀌면 새 예산. 다른 해시(이전 계획)의 마커·취소는 H의 예산에 세지 않는다(마커 키에 hash가 있음). recover 실행이 취소된 경우도 이 1회 예산을 쓴다(⑤ (e) 참고).

#### ④-1 '두 번째 취소' 판정 — retry 마커만으로 소진하지 않는다

완료 처리와 순찰이 **같은 취소**를 동시에 처리하면, 한쪽이 retry 선점을 단 직후 다른 쪽은 아직 재시도 실행이 생기기 전 상태를 본다. 이때 "retry 마커가 이미 있음 = 두 번째 취소"로 판단하면 취소가 한 번뿐인데 소진(block)된다. 그래서 소진은 **재시도 뒤에 따로 취소된 시도**가 있을 때만 한다.

관측한 취소 시도를 `(R, A)`(run_id, run_attempt), 이긴 retry 선점 마커를 `C`(origin `(R0, A0)`, 댓글 시각 `t_C`)라 할 때:

1. `C`가 없음 → retry 선점(origin=`(R, A)`) 시도. 이기면 재요청, 지면 아무것도 하지 않음.
2. `C`가 있고 `(R, A) == (R0, A0)` → **같은 취소를 다시 처리하는 것**. 아무것도 하지 않음(재요청은 선점에서 이긴 쪽이 이미 함). 소진 아님.
3. `C`가 있고 `(R, A) != (R0, A0)`이며 시도 `(R, A)`의 시작 시각(`run_started_at`, attempt별 조회)이 `t_C` **이후** → 재시도 뒤에 생긴 별개 시도의 취소 = **두 번째 취소** → ⑦ `kind=exhausted` 선점.
4. `C`가 있고 `(R, A)`가 `t_C` 이전에 시작한 다른 시도 → 이미 처리한 취소보다 오래된 시도. 아무것도 하지 않음.
5. `C`가 있는데 `t_C` 이후 시작한 같은 키(claude-work는 같은 requestId run-name, plan-review는 같은 Issue)의 실행이 아직 없거나 queued·in_progress → 보류(기록 없음). 재시도 실행이 끝나면 그 완료 이벤트나 순찰이 다시 부른다.
   - 재시도 디스패치 뒤 실행이 생기지 않는 경우(디스패치는 성공했지만 실행 누락)는 순찰이 `t_C`로부터 10분(기존 순찰 재디스패치 기준 `617~632`와 같은 값) 지나도 `t_C` 이후 시작한 실행이 없으면 ⑦ 소진으로 처리한다(사유 `재시도 실행이 생기지 않음`).

사람이 Actions에서 원래 실행을 '재실행'한 새 attempt도 `t_C` 이후 시작했으면 3번(두 번째 취소)으로 센다(같은 requestId 예산 공유, ④와 같음). 순찰 재디스패치(`617~632`)가 이긴 retry 선점도 같은 규칙을 따른다.

#### ⑤ 완료 이벤트 수신

- **claude-work**: `705`의 `conclusion==success` 무시 규칙을 바꿔, 워크플로가 success로 끝나도 이번 attempt의 잡 목록에 cancelled 잡이 있거나 취소 관측 마커가 있으면 `reconcileWork`로 처리한다. `reconcileWork` 순서:
  1. 상태가 implementing·fixing이고 `display_title`의 requestId가 상태 requestId와 같은지 확인(다르면 무시).
  2. 같은 requestId 실행이 queued·in_progress면 보류(기록 없음).
  3. 이번 attempt가 취소가 아니면 지금처럼(성공은 publish가 처리, 실패는 ⑥ 확인 후 block).
  4. 취소면 ⑥(이미 푸시한 작업) 확인 → 복구되면 끝.
  5. `orch:cancel` 라벨이 있으면 재시도하지 않고 로그.
  6. ④-1 규칙으로 분기: retry 마커가 없으면 선점 `kind=retry`(origin=이번 `(run_id, run_attempt)`) 시도 → 이기면 `dispatchWork(run, mode, { requestId })`, Issue 로그 `↻ 대기열 취소로 다시 시도 (Step k, <mode>)`. retry 마커가 있으면 **그 origin과 다른 시도이고 retry 선점 이후 시작한 시도의 취소일 때만** ⑦. origin과 같은 시도(같은 취소를 다시 처리)거나 선점 이전 시도면 아무것도 하지 않는다. retry 마커 존재만으로 소진하지 않는다.
- **plan-review**: `orchestrator.yml` workflow_run 목록(`10~11`)에 `plan-review`를 추가하고, 잡 필터(`44~47`)에 `github.event.workflow.name == 'plan-review'`를 **결론과 상관없이** 더한다(감사 잡만 취소되고 always() publish가 success로 끝나는 경우 때문). plan-review는 모든 Issue 수정에서 실행이 생기므로(대부분 잡 skip) 이벤트 수가 늘어난다 — `reconcilePlanReview`의 (a)가 첫 단계에서 거른다. (모든 잡이 skip된 실행의 workflow_run 결론 값이 `skipped`인지는 **미확인**이라 필터에 결론 조건을 넣지 않는다.)
- `reconcilePlanReview(issue)` 순서:
  - (a) 제목이 `[plan]`으로 시작하고 STOP 라벨(`plan-review.mjs:16`) 없음 확인. 아니면 끝.
  - (b) 현재 해시 H 계산(`planHash`, 형식 오류면 끝).
  - (c) H의 유효 판정과 next 마커가 모두 있으면 끝.
  - (d) 같은 Issue의 plan-review 실행이 queued·in_progress면 **아무 기록 없이 보류**. 그 실행의 완료 이벤트나 순찰(②c)이 다시 부르므로 버려지지 않는다.
  - (e) 유효 판정은 있고 next 마커가 없으면 (B)⑥ recover 경로. recover 선점은 **첫 복구 디스패치에만** 쓰고, 그 뒤의 recover 실행 결과는 반드시 재시도 또는 종료로 넘긴다(recover 선점에서 멈추지 않음):
    - (e1) H의 `kind=recover` 선점이 없음 → 선점 `kind=recover`(origin=판정을 낸 시도, 모르면 `none`) 후 `workflow_dispatch` plan-review(입력 issue). 재시도 예산과 별개로 해시당 1회.
    - (e2) recover 선점 `C_r`(시각 `t_r`)이 있음 → `t_r` 이후 시작한 이 Issue의 plan-review 실행 중 가장 최근 것(최신 attempt)을 본다.
      - 없음 → 보류(기록 없음). 순찰이 `t_r`로부터 10분 지나도 없으면 '취소'와 같게 본다(실행 누락).
      - 워크플로 cancelled이거나 publish 잡이 cancelled(issue별 그룹 대기에서 밀린 경우 포함) → **recover 실행의 취소**. (f)와 같은 H 재시도 예산·④-1 규칙으로 처리: retry 선점이 없으면 선점 `kind=retry`(origin=그 recover 시도) 후 재디스패치(다시 prepare가 `mode=recover`를 냄), retry 선점이 있고 그 뒤 시작한 별개 시도가 또 취소됐으면 ⑦ 소진 댓글.
      - 취소 없이 끝났는데 next 마커가 여전히 없음(후속 실행 오류) → 재시도하지 않고 ⑦과 같은 방식으로 선점 `kind=exhausted` 후 `감사 후속 실행 실패 — 수동 확인 필요(orch:go 라벨 또는 plan-revise 실행)` 댓글로 끝.
    - 그래서 recover 실행이 취소돼도 다음 reconcile은 (e2)에서 재시도 또는 소진 댓글로 끝나고, '후속도 소진 안내도 없는' 상태로 남지 않는다.
  - (f) 판정이 없고, 이 Issue의 가장 최근 plan-review 실행(최신 attempt 포함)이 워크플로 cancelled이거나 codex-review·claude-review·publish 잡 중 cancelled가 있으면 '취소'로 본다. ④-1 규칙으로 분기: retry 선점이 없으면 선점 `kind=retry`(origin=그 시도) 후 `workflow_dispatch`로 재요청; retry 선점이 있고 그 시도가 origin과 다르며 선점 이후 시작했으면 ⑦ 소진 댓글; origin과 같거나 선점 이전 시도면 아무것도 하지 않음.
  - (g) 취소가 아닌 실패(error 판정 댓글)는 지금처럼 오류 댓글로 끝. 재시도 없음.

#### ⑥ 이미 푸시한 작업

- **implement**: 기존 `recoverPushedWork`(`894~913`)에 requestId 확인을 더한다(스텝 브랜치 마지막 커밋의 `Orch-Request` 트레일러가 현재 requestId이거나, 트레일러가 없는 옛 커밋이면 지금 동작).
- **fix — 새 복구 경로**: `commitAndPush`(`821~858`)가 푸시하는 **마지막 커밋에 `Orch-Request: <requestId>` 트레일러**를 남긴다(엔진 커밋 메시지 `838`에 추가; Claude가 직접 커밋해 엔진 커밋이 없으면 `--allow-empty` 빈 커밋으로 트레일러만 단다 — 지금 `840`은 summary가 있을 때만 빈 커밋을 만듦).
- 복구 조건은 **세 가지 모두**:
  - (a) 상태 fixing의 `fixFrom`(`482`·`566`)이 현재 PR head의 조상 — `GET /compare/<fixFrom>...<head>`의 status가 `ahead` 또는 `identical`이고 `behind_by == 0`.
  - (b) 현재 PR head **커밋 자체**의 트레일러가 현재 requestId.
  - (c) `head != fixFrom`.
- 만족하면 재요청하지 않고 지금의 fix 성공 publish(`936~947`; 재검수면 `936~941`, 아니면 `942~946`)와 같은 다음 단계(검수 요청)로 넘긴다.
- 다음은 복구도 재요청도 하지 않고 block(`요청 밖 커밋 발견`): `fixFrom..head` 안에 이 요청 트레일러 커밋이 있지만 head가 아님(이 요청 푸시 위에 다른 커밋), head에 트레일러가 없거나 다른 requestId(다른 실행이 올린 커밋), `fixFrom`이 조상이 아님(force push).
- head가 `fixFrom`과 같으면(아무것도 푸시 안 됨) 일반 취소 재시도로 간다.

#### ⑦ 두 번째 cancelled와 예외

- claude-work: 같은 requestId에서 두 번째 취소 → 선점 `kind=exhausted` 후 `block(run, "대기열 취소 2회", <run url>, "work")`.
- plan-review: 같은 해시에서 두 번째 취소 → 선점 `kind=exhausted` 후 Issue에 `감사 실행 취소 2회 — 다시 감사하려면 계획을 수정하거나 재실행` 댓글(계획 Issue에는 run 중단 상태가 없으므로 댓글로).
- 여기서 '두 번째 취소'는 ④-1의 3번(retry 선점의 origin과 다른 시도이고 선점 이후 시작한 시도의 취소) 또는 5번의 실행 누락만 뜻한다. retry 선점 마커가 있다는 사실만으로는 소진하지 않는다.
- plan-review recover 실행이 취소 없이 끝났는데 next 마커가 없으면 ⑤ (e2)대로 `kind=exhausted` 선점 후 `감사 후속 실행 실패 — 수동 확인 필요` 댓글.
- 둘 다 `kind=exhausted` 선점으로 **한 번만** 한다.
- `orch:cancel`이 붙었거나 재요청 디스패치가 실패(HTTP 오류)하면 재시도하지 않고 이유를 Issue 로그에 남긴다(디스패치 실패 시 claude-work는 block, plan-review는 댓글).
- Issue 로그 문구: `↻ 대기열 취소로 다시 시도`.

---

## (E) 테스트 표

실제 있는 테스트 파일: `scripts/orch/plan-review.test.mjs`, `scripts/orch/plan-next.test.mjs`, `scripts/orch/flow.test.mjs`(가짜 GitHub로 이벤트 흐름 검사), `scripts/orch/core.test.mjs`. 워크플로 YAML 구조 검사는 지금처럼 `plan-next.test.mjs`(`86~94`와 같은 방식)에 둔다.

### PR-A (plan-review)

| 파일 | 경우 | 기대 |
|---|---|---|
| plan-next.test.mjs | 구조: plan-review | 워크플로 단위 `concurrency:` 없음, `codex-review` 잡만 `group: orch-usage`, `claude-review` 잡 `plan-review-<issue>`·`publish` 잡 `plan-review-publish-<issue>`, 모두 `cancel-in-progress: false`. idea-review 기존 단언 유지 |
| plan-next.test.mjs | 구조: 자격 증명 비전달 | `upload-artifact` 경로에 `codex-auth`·`.codex` 없음, 잡 `outputs`에 secrets 참조 없음 |
| plan-review.test.mjs | claude-review 조건 | 주 감사 Codex 성공 → Claude 안 돎; Codex failure·skipped·유효 판정 없음 → Claude; reviewer=claude → Claude; ORCH_OPUS off + Codex 실패 → Claude 안 돎(대체 비활성), ERROR 댓글; Codex cancelled → Claude 안 돎 |
| plan-review.test.mjs | 댓글·후속 | 주 감사 Codex·대체 Claude·대체 비활성 각각 판정 댓글 1개 + next 마커, 자동 모드 OK→go 라벨, REVISE→plan-revise 디스패치 |
| plan-review.test.mjs | 게시 전 중복 확인 | 같은 hash·round 유효 판정(Actions 봇)이 이미 있으면 새 판정 댓글 없음; 사람이 단 같은 마커는 무시 |
| plan-review.test.mjs | 라운드 계산 | stale·error·중복(같은 hash 두 번째) 댓글은 라운드·"이미 감사함"에서 빠짐; v1 OK·REVISE는 verdict로, v1 ERROR는 제외(호환) |
| plan-review.test.mjs | **게시 직후 취소 복구** | 판정 댓글 게시 후 autoNext 전 취소 → 재실행 prepare가 `mode=recover`, 후속만 1회 실행; `orch:go` 이미 있음·판정 이후 `plan-revise #<issue>` 실행 이미 있음이면 생략하고 next 마커만 |
| plan-review.test.mjs | **동시 발행 1회** | 같은 Issue 발행 잡 두 개가 차례로 도착(같은 그룹) → 유효 판정 댓글·autoNext 각각 1번 |
| plan-review.test.mjs | 감사 중 본문 수정 | 게시 직전 해시 불일치 → `kind=stale` 마커만, 자동 실행 없음 |
| plan-review.test.mjs | 방어 | 유효 판정 2개 → 가장 작은 댓글 ID만 유효, 후속 1회 |

### PR-B (claude-work fix 분리)

| 파일 | 경우 | 기대 |
|---|---|---|
| plan-next.test.mjs | 구조: claude-work | 워크플로 단위 concurrency 없음; `diagnose` 잡만 `orch-usage`(조건 `impl!='codex' && ORCH_CODEX!='off'`), `work` 잡 그룹은 `impl=='codex'`일 때만 `orch-usage` 아니면 `work-<run_id>`; publish 잡 concurrency 없음 |
| flow.test.mjs | 그룹·전달 4경우 | 일반 수정(진단 없음 → `work-<run_id>`), 진단 비활성(ORCH_CODEX off → diagnose skipped, work 진행), 진단 실패(diagnose failure → 진단 없이 work), Codex 구현(work가 `orch-usage`, diagnose 없음) |
| flow.test.mjs | 진단 cancelled | work 안 돎, publish가 `WORK_RESULT=cancelled` → 취소 관측 마커, block 없음 |
| flow.test.mjs | skip | prepare skip → diagnose·work 건너뜀, publish SKIP 종료 |
| flow.test.mjs | start_sha·브랜치 전진 | work는 start_sha 체크아웃; 원격 head ≠ start_sha면 푸시 거부·`작업 중 브랜치가 바뀜` block, force push 없음 |

### PR-C (취소 재시도)

| 파일 | 경우 | 기대 |
|---|---|---|
| plan-next.test.mjs | 구조: orchestrator | workflow_run 목록에 plan-review 포함; 잡 필터에 plan-review 무조건; advance 그룹 키가 workflow_run일 때 `display_title` 기반; advance 잡 `issues: write` |
| flow.test.mjs | cancelled → 재시도 → 성공 | `↻ 대기열 취소로 다시 시도` 1회, 같은 requestId로 재디스패치, 성공 publish 정상 |
| flow.test.mjs | cancelled 2회 | `kind=exhausted` 선점 1개, block `대기열 취소 2회` |
| flow.test.mjs | **prepare 전 취소** | prepare 잡 없이 워크플로 cancelled → run-name의 requestId로 연결해 재시도 |
| flow.test.mjs | **run_attempt** | 같은 run의 attempt 2(사람 재실행)가 취소 → 같은 requestId 예산 공유(retry 선점 이후 시작한 attempt 2가 취소되면 exhausted, retry 선점의 origin이 attempt 2 자체면 소진 아님) |
| flow.test.mjs | 새 요청 시 예산 초기화 | 재시도 소진 뒤 onFail로 새 requestId → 다시 1회 재시도 가능 |
| flow.test.mjs | 잡만 취소 vs 워크플로 취소 | 워크플로 success + 잡 목록에 cancelled → 처리; 워크플로 cancelled → 처리; 둘 다 재시도 1회 |
| flow.test.mjs | 지연·중복 이벤트 | 이전 requestId의 prepare(skip)·publish(기록 없음)·완료 처리(무시) 모두 무시 |
| flow.test.mjs | **같은 완료 이벤트 두 번** | 재시도 디스패치·소진 댓글 각각 1회 |
| flow.test.mjs | 취소 관측 마커 + 완료 처리 | 관측 마커가 있어도 완료 처리가 건너뛰지 않고 재시도 1회 |
| flow.test.mjs | 순찰·완료 처리 동시 도착 | 선점 댓글 둘 중 작은 ID만 디스패치, 진 쪽은 `중복 — 무시`로 수정; 순찰 1회 재디스패치(`617~632`)와 합쳐 1회 |
| flow.test.mjs | **같은 취소 동시 처리 — 소진 아님** | 완료 처리가 retry 선점(origin=`(R,1)`)을 단 직후, 재시도 실행이 생기기 전에 순찰이 같은 `(R,1)` 취소를 처리 → origin 일치로 아무것도 안 함; `kind=exhausted` 마커·block 없음 |
| flow.test.mjs | 재시도 뒤 별개 시도 취소 → 소진 | retry 선점(origin=`(R,1)`) 이후 시작한 재시도 실행 `(R2,1)` 취소 → `kind=exhausted` 1개, block `대기열 취소 2회` |
| flow.test.mjs | 선점 이전 시도 | retry 선점 시각 이전에 시작한 다른 취소 시도가 늦게 처리됨 → 아무것도 안 함 |
| flow.test.mjs | 재시도 실행 누락 | retry 선점 후 10분 지나도 선점 이후 시작한 실행 없음 → 순찰이 소진(`재시도 실행이 생기지 않음`) |
| flow.test.mjs | **다른 Issue 완료 이벤트 동시 도착·누락** | 두 Issue 완료 이벤트가 서로 다른 그룹 키 → 둘 다 처리; 완료 이벤트가 누락돼도 순찰 재조회로 처리 |
| flow.test.mjs | orch:cancel | 재시도 없음, 로그 |
| flow.test.mjs | 디스패치 실패 | 재시도 없음, block + 이유 로그 |
| flow.test.mjs | 이미 푸시한 implement | requestId 트레일러 일치 → PR 복구, 재요청 없음 |
| flow.test.mjs | **같은 요청 fix 푸시 복구** | head가 이 요청 트레일러 커밋, fixFrom이 조상, head≠fixFrom → 검수 요청으로 넘김 |
| flow.test.mjs | **같은 요청 푸시 위 다른 커밋** | fixFrom..head에 이 요청 커밋이 있으나 head 아님 → block `요청 밖 커밋 발견` |
| flow.test.mjs | fixFrom이 조상 아님 | force push → block, 재요청 없음 |
| flow.test.mjs | **다른 실행 커밋** | head 트레일러가 다른 requestId(또는 없음) → 복구 안 함, block |
| plan-review.test.mjs | **감사 잡만 취소** | codex-review cancelled, publish success → reconcilePlanReview가 재시도 1회 |
| plan-review.test.mjs | **진행 중 보류** | 다른 plan-review 실행이 in_progress → 기록 없이 보류; 그 실행이 판정 없이 끝난 뒤 처리 |
| plan-review.test.mjs | **다른 해시 예산 분리** | 이전 해시의 cancel-retry·exhausted 마커가 있어도 현재 해시 예산 남음 |
| plan-review.test.mjs | recover 선점 | 유효 판정 + next 마커 없음 → recover 디스패치 해시당 1회 |
| plan-review.test.mjs | **recover 실행 취소 → 재시도** | recover 선점 후 시작한 실행의 publish 잡이 cancelled → (e2)에서 retry 선점(origin=그 recover 시도) 후 재디스패치 1회; recover 선점을 다시 얻으려다 멈추지 않음 |
| plan-review.test.mjs | recover 재시도도 취소 → 소진 | retry 선점 이후 시작한 별개 시도도 cancelled → `kind=exhausted` 1개 + `감사 실행 취소 2회` 댓글 |
| plan-review.test.mjs | recover 실행 오류 | recover 실행이 취소 없이 끝났는데 next 마커 없음 → `kind=exhausted` + `감사 후속 실행 실패 — 수동 확인 필요` 댓글, 재시도 없음 |
| plan-review.test.mjs | 같은 취소 동시 처리 — 소진 아님 | 완료 처리·순찰이 같은 취소 시도를 동시에 처리 → retry 1회, 소진 댓글 없음 |
| plan-review.test.mjs | 감사 취소 2회 | `감사 실행 취소 2회 — …` 댓글 1회 |
| plan-review.test.mjs | error 판정 | 재시도 없음 |

---

## (F) PR마다 함께 바꿀 파일과 반영 조건

> 종료된 계획의 기록: 아래 "목표 상태"·반영 조건은 PR-A~C를 올릴 때의 지시였고 2.17.0에서 대체되어 따르지 않는다.

### 현재 상태

- `docs/impact-map.json` 규칙: '엔진 버전'(`scripts/orch/**`·`.github/workflows/plan-*.yml`·`claude-*.yml`·`orchestrator.yml` 등 → `docs/changes/*.json`, 2.196.0 전에는 `scripts/orch/VERSION`), '엔진·워크플로 문서'(`scripts/orch/**`·`.github/workflows/**` → `docs/ORCH_MANUAL.md`·`docs/NEW_PROJECT.md`·`docs/PM_HANDOFF.md`). 테스트 파일(`scripts/orch/*.test.mjs`)은 예외. CI `ci.yml` test 잡의 `node scripts/orch/doc-sync.mjs`가 확인한다.
- 엔진 버전: 2.196.0부터 `docs/changes/`의 기록에서 나온다(`node scripts/orch/changes.mjs version`). 이 설계가 살아 있던 때의 기록(2.23.4: 호출 파일에서 막힌 `pull_request_target`을 뺌 — 잠금과 무관. 2.23.3: 동시 실행 기본 2 — 잠금과 무관. 2.23.2: 순찰이 BOT_PAT 권한·만료를 점검 — 잠금과 무관. 2.23.1: run 잠금을 풀 때 잠금 기록에 레인 상태 번호(`rev`)를 남겨 다음 잠금이 낡은 Issue 본문을 덮어쓰지 않게 함 — 엔진 잠금과 별개. 2.23.0: `ORCH_PARALLEL`≥2면 `paths`가 안 겹치는 스텝을 레인으로 동시에 진행, 레인 저장은 run 잠금(`refs/orch-lock/run-<n>`) 안에서 — 엔진 잠금(`refs/orch-lock/engine`)과 별개. 2.22.0: 순찰이 관문이 열린 뒤 PM 진단·열린 PM PR의 pm-merge를 부르고 pm-merge cron 삭제, PR 빈 CI 실행은 브랜치로 찾음 — 잠금과 무관. 2.21.0: 순찰의 타이머·판단을 `scripts/orch/reconcile.mjs` 규칙 표 한 곳으로 모으고 잠자는 `wait.yml`을 뺌 — 잠금과 무관. 2.20.0: 구현 도구 규칙(검증 명령·화면 파일은 impeccable)을 실행 기록으로 확인해 위반이면 검수 FAIL, 쓰이지 않던 검수·계획 에이전트 6종 제거 — 잠금과 무관. 2.19.0: Claude 역할별 모델을 `scripts/orch/models.mjs` 정책 표 한 곳에서 정하고 Claude 실행마다 토큰 수를 실행 요약에 남김 — 잠금과 무관. 2.18.1: Codex 직접 검수가 사용량 한도에 걸리면 풀리는 시각을 기억해 그때까지 검수를 바로 Claude로 — 잠금과 무관. 2.18.0: 엔진 워크플로의 Codex·Claude CLI를 고정 버전(`scripts/orch/cli-versions.json`)으로 캐시 설치, CI 화면 테스트 건너뛰기 — 잠금 설계와 무관. 2.17.0: `orch-usage` 그룹을 모두 없애고 Codex 스텝 앞뒤 잠금 `refs/orch-lock/codex`(`scripts/orch/codex-lock.mjs`)로 대체 — 이 문서의 대기열 설계(PR-A~C)와 남은 과제는 이 잠금으로 끝남. 2.16.0: 엔진 한 곳 관리 — 호출 파일 + 허브 본문 `engine-*.yml`, 카나리, 실행 엔진 고정, Codex 로그인 지킴이. 대기열(orch-usage)은 같은 그룹을 호출 파일(워크플로 단위)·본문(잡 단위)에 그대로 둠. 2.15.1: 취소한 대기 계획에 취소 상태를 남기고 대기 계획을 깨움, 취소했던 계획 재시작은 새 시작처럼 — 대기열 무관. 2.15.0: plan-review는 gate 잡(그룹 없음)이 거른 뒤 review 잡만 orch-usage, 자동 시작 직렬화는 orch-usage 대신 `refs/orch-lock/start` 잠금. 2.14.1: orch:wait 계획 취소. 2.14.0: GitHub 일시 오류 재시도·합쳐진 스텝 PR 순찰 복구(합쳐진 지 10분 뒤)·판정 불가 검수 중단·pm-unblock Claude 대체(관문 적용) — pm-unblock도 orch-usage 대기열 그대로. 2.13.0: 수정 회차 SUMMARY만 고친 빈 커밋 반영, SUMMARY 자리표시자 금지·검수는 커밋 메시지로 SUMMARY 확인, 계획 `after`+`orch:wait`. 2.12.1: PM PR 새 커밋에 @codex review 요청, 30분 무응답이면 Claude 대체 검수. 2.12.0: Codex 지적 Claude 재판정, 사람 판단 대기 run은 다음 계획을 막지 않음. 2.11.1: pm-merge 대체 검수 디스패치를 워크플로 토큰으로. 2.11.0: PM PR 자동 반영 `pm-merge` 추가, 대기열 무관. #416: 일반 Claude 수정은 orch-usage 밖. 2.10.0: 최종 PR 충돌을 Claude가 푸는 fix도 `work-<run_id>` — 진단이 붙지 않음). 허브 전용 주간 회고 `retro`도 2.17.0부터 Codex 잠금을 쓴다(엔진 밖 `scripts/retro.mjs`).

### 목표 상태 — PR-A·PR-B·PR-C 각각에 함께 넣을 것

| 파일 | 내용 |
|---|---|
| `scripts/orch/VERSION` | PR마다 올림(예: A 2.10.0, B 2.11.0, C 2.12.0 — 순서대로 반영 시) |
| `docs/ORCH_MANUAL.md` | 대기열 설명: orch-usage는 Codex 잡만, Claude 잡 그룹, 취소 재시도(요청당·해시당 1회), 마커 종류(v2 판정·next·claim·cancel-observed), 로그 문구 |
| `docs/NEW_PROJECT.md` | 연결·점검 문서의 워크플로·권한 변경(advance `issues: write` 등) |
| `docs/PM_HANDOFF.md` | 엔진 버전·변경 요약, '다음 할 일' 진행 표시 |
| `src/lib/patchnotes.ts` | 패치노트 항목(ORCH_MANUAL 11장 3번) |

- 반영 조건: `ci.yml` test 잡(doc-sync 포함) 통과 **그리고** Codex(불가 시 Opus) 독립 검수에서 지적 없음 → PM이 반영(PM_HANDOFF '반영 권한' 2026-12-03).
- 등록 프로젝트 반영(sync-engine)은 이 계획 밖.

---

## (G) 실전 검증 절차

PR-A~C를 모두 반영한 뒤, 같은 저장소에서 다음을 한다. **기대치는 '취소 0'이 아니라 '취소된 요청은 1회 재시도 후 결과 또는 명시된 소진 상태'** 다.

1. **계획 3개 동시 등록**: 자동 모드에서 `[plan]` Issue 3개를 1분 안에 연다(Codex 감사가 `orch-usage` 대기열에 3건 → 하나는 밀려 취소되는 상황을 일부러 만든다).
   - 확인: 각 Issue가 (a) 해시·라운드당 유효 감사 댓글 1개 + `orch-plan-review-next` 마커, 또는 (b) `감사 실행 취소 2회` 댓글에 도달한다. stale 마커가 있으면 그 사이 본문이 바뀐 것이므로 새 해시 기준으로 다시 본다.
2. **fix 동시 진입**: 세 계획에 `orch:go`(자동이면 자동) 후 세 run이 fix에 들어갔을 때.
   - 확인: 각 fix 요청(requestId)이 검수 단계 진입(`🔍 Step k 수정 커밋을 푸시하고 재검증…` 로그) 또는 `대기열 취소 2회` block에 도달한다.
3. **세는 방법**
   - Actions 취소 수: `gh run list --workflow claude-work.yml --status cancelled --json databaseId,displayTitle,createdAt` 및 `--workflow plan-review.yml`; 잡만 취소된 경우는 `gh api repos/<repo>/actions/runs/<id>/attempts/<n>/jobs --jq '.jobs[]|select(.conclusion=="cancelled")|.name'`.
   - 재시도 수: 각 Issue 댓글에서 `↻ 대기열 취소로 다시 시도` 수 — requestId(또는 해시)당 **최대 1회**여야 한다.
   - 선점 마커: `orch-retry-claim`·`plan-review-cancel-retry` 마커 수와 그중 `중복 — 무시`로 바뀐 수. 같은 키에서 유효(무시 아님) 마커는 kind별 1개여야 한다.
   - 대조: 취소된 요청 수 ≤ 재시도 수 + 소진(exhausted) 수 + 복구(이미 푸시) 수. 맞지 않는 요청은 run Issue 로그와 Actions 실행을 열어 원인을 PM_HANDOFF에 적는다.
4. 결과를 `docs/PM_HANDOFF.md`에 기록한다(날짜, 취소 수, 재시도 수, 소진 수, 중복 무시 수).

---

## 미확인 사항

- 모든 잡이 skip된 워크플로 실행의 `workflow_run.conclusion` 값(`skipped`인지 `success`인지)은 확인하지 못했다. 설계는 이 값에 의존하지 않게 했다((D)⑤: 필터에 결론 조건을 넣지 않고 `reconcilePlanReview` (a)에서 거름).
- 핵심 경로(그룹·잡 구성, 상태 확인, 완료 이벤트 처리, 순찰, 커밋·푸시, 마커 작성자 검사)는 모두 위에 적은 파일·줄에서 확인했다.
