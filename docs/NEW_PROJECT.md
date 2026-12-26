# 새 프로젝트 시작 절차

> **원칙: 아래 1→2→3→4 순서를 지키지 않으면 작업(계획 Issue 승인 요청·구현)을 시작하지 않습니다.**

공통 운영 방법은 [ORCH_MANUAL.md](ORCH_MANUAL.md)에 있고, 이 문서는 새 저장소를 오케스트레이터에 올리는 순서만 적습니다. 참고 예시: [jonghee1998/Personal-dashboard](https://github.com/jonghee1998/Personal-dashboard). 기존 프로젝트도 같은 기준으로 `node scripts/check-projects.mjs`가 점검합니다([ORCH_MANUAL 0장](ORCH_MANUAL.md#0-새-pm-세션-시작-필수-조회)).

**모든 프로젝트 공통 표준(필수)**: 같은 저장소 구조(엔진·워크플로·문서 위치), 개발 룰북(`CLAUDE.md`·`AGENTS.md`), AI 팀 연결(엔진 + 스위치 관문 `scripts/orch/gate.mjs`), 디자인 방법론(Impeccable + `PRODUCT.md`·`DESIGN.md`), 로드맵(`docs/roadmap.json`)·아키텍처(`docs/architecture.json`) 양식, 환경변수 명세('이 저장소 설정' 표), 구조 변경 정합성 규칙(`docs/impact-map.json`, [ORCH_MANUAL 11장](ORCH_MANUAL.md#11-구조정책-변경은-하나의-작업)).

| 단계 | 누가 | 끝난 기준 |
| --- | --- | --- |
| 1. 기본 환경 | 사용자(저장소·Secrets·설정) + PM(파일 설치) | 엔진·CI가 돌고 상황판에 프로젝트 카드가 보이며 AI 팀 탭에 '값이 다름'이 없음(8번 스위치를 기존 프로젝트와 같게 넣은 뒤 확인), main 보호 규칙에 CI 잡이 필수 검사로 지정됨, **연결 판정(아래) 통과** |
| 2. 상황판 진행 단계 | PM | 프로젝트 탭에 인프라 체크리스트와 진행 단계가 보임 |
| 3. 아키텍처 확인 | PM 작성 → 사용자 확인 | 구조 탭에서 사용자가 "확인"이라고 답함 |
| 4. 작업 시작 | PM → 사용자 승인 → AI 팀 | 진행 단계 순서대로 계획이 반영됨, `docs/PM_HANDOFF.md`가 최신 |

## 1. 기본 환경

- **누가**: 저장소 생성·Secrets·GitHub 설정·상황판 서버 설정은 사용자, 엔진·문서 파일 복사는 PM.
- **끝난 기준**: 첫 PR에서 `ci`가 통과하고, 아래 '연결 판정' 세 가지가 끝나 `docs/projects.json`에 기록되고, main 보호 규칙에 CI 잡이 필수 검사(required status checks)로 지정되어 있고, 8번의 스위치 변수(`ORCH_AUTO` 포함)를 기존 프로젝트와 같게 넣은 뒤 상황판 프로젝트 탭에 새 카드가, AI 팀 탭에 '일부 프로젝트 값이 다름' 표시가 없음.

1. **저장소 생성** — 공개/비공개를 정합니다.
   - 실데이터(개인정보·실제 주소·키)가 들어갈 수 있으면 비공개.
   - 공개 저장소는 GitHub Actions 시간이 무제한, 비공개는 월 한도가 있으므로 엔진이 자주 도는 프로젝트는 공개가 유리합니다. 공개로 할 때는 문서·테스트 픽스처에 실데이터를 쓰지 않습니다.
2. **엔진 설치** — 허브에서 `node scripts/sync-engine.mjs 새저장소경로`로 엔진 호출 파일을 씁니다(지금 엔진 버전은 `node scripts/orch/changes.mjs version`, 엔진 2.16.0부터, 목록은 `docs/projects.json`의 `engine`). 엔진 본문(`scripts/orch/`와 `.github/workflows/engine-*.yml`)은 **허브에만** 있고, 프로젝트는 허브의 `engine-stable` 브랜치가 가리키는 엔진을 그때그때 받아 씁니다. 같은 명령이 공통 도구(검증·TDD 스킬, 빌드 오류 보조 에이전트, 등록부 `engine.commonTools`)와 화면 프로젝트의 디자인 스킬도 복사하고, 바뀐 것을 `docs/PM_HANDOFF.md`에 한 줄로 남깁니다(2.24.0). 프로젝트 전용 스킬이 있으면 그 저장소 `.claude/skills`에 두고 `docs/impact-map.json`의 `skillPaths`에 담당 경로를 적습니다 — 엔진이 그 경로를 바꾸는 스텝에 그 스킬을 필수로 지정합니다. 그래서 엔진을 고쳐도 프로젝트마다 동기화 PR을 낼 필요가 없고, 새 엔진은 엔진 시험장에서 카나리를 통과한 뒤에만 `engine-stable`로 옮겨집니다([ORCH_MANUAL 11장](ORCH_MANUAL.md#11-구조정책-변경은-하나의-작업)).
   - 프로젝트에 쓰는 것: `.github/workflows/`의 공통 엔진 호출 파일 13개: `claude-review.yml`, `claude-work.yml`, `cleanup-branches.yml`, `codex-keepalive.yml`, `codex-login.yml`, `final-sync.yml`, `orchestrator.yml`, `plan-next.yml`, `plan-review.yml`, `plan-revise.yml`, `pm-merge.yml`, `pm-unblock.yml`, `wait.yml`. 각 파일은 트리거·동시 실행 그룹만 갖고 `uses: jonghee1998/ai-orchestrator/.github/workflows/engine-<이름>.yml@engine-stable`로 허브 본문을 부릅니다. 직접 고치지 않습니다(점검 E2가 허브와 글자 단위로 비교). 엔진이 호출 파일의 입력을 늘리면(예: 2.17.0 `claude-review.yml`의 `reviewer` 입력과 Codex 잠금용 `BOT_PAT`) 호출 파일을 다시 써서 반영한 뒤 그 엔진이 `engine-stable`이 되어야 합니다 — 순서가 바뀌면 엔진이 없는 입력으로 검수를 불러 실패합니다.
     - `scripts/orch/`는 두지 않습니다(옛 방식 복사본이 있으면 `sync-engine`이 지움). 관문 `gate.mjs`, 정합성 검사 `doc-sync.mjs`, 개인정보 검사 `pii-scan.mjs`는 허브 엔진 액션으로 받습니다: 단계 `- uses: jonghee1998/ai-orchestrator/.github/actions/orch-engine@engine-stable` 다음에 `node "$RUNNER_TEMP/orch/doc-sync.mjs"`처럼 부릅니다.
     - 허브 전용(프로젝트에는 설치하지 않음): `orch.yml`(허브 자신의 일은 새 엔진이 함), `old-engine.yml`(옛 엔진 시험), `usage.yml`(사용량은 계정 전체라 한 곳에서만), `idea-review.yml`(아이디어함은 허브에만), `retro.yml`(주간 회고 — 등록부 `docs/projects.json`의 모든 프로젝트를 허브에서 한 번에 보므로, 10번 등록부에 올리면 다음 회고부터 자동 포함), `canary.yml`(엔진 카나리 — 허브 main의 엔진을 시험장에서 돌려 보고 `engine-stable`을 옮김), `keeper.yml`(순찰 지킴이, 2.26.0 — 20분마다 등록부의 모든 저장소 순찰을 `repository_dispatch`로 깨움. 10번 등록부에 올리면 다음 깨우기부터 포함, 새 저장소에 따로 할 일 없음), `health.yml`(매일 건강검진, 2.47.0 — 등록부의 모든 저장소의 열린 알림·순찰 횟수·오래 멈춘 계획·실행 실패를 읽기만 해서 `[health]` Issue 하나에 적음. 새 저장소도 등록부에 올리면 자동 포함).
     - 엔진 밖에서 AI(claude-code-action·Codex)를 부르는 프로젝트 워크플로는 AI 단계 앞에 엔진 액션과 `node "$RUNNER_TEMP/orch/gate.mjs" <sonnet|opus|fable|codex>`를 두고 `run`이 `true`일 때만 실행하며 모델은 출력 `args`를 씁니다. 그래야 상황판 스위치(일시정지·모델 OFF·주간 사용량 잠금)가 엔진과 똑같이 적용됩니다. Claude 단계마다 아래처럼 토큰 절약 설정과 사용량 기록도 넣습니다(엔진 2.209.0). 엔진 액션(`orch-engine`)은 같은 작업 안에서 먼저 받습니다. 허브는 아티팩트 이름으로 사용량을 모으므로 올리기 단계의 `name`은 그대로 둡니다. 한 작업에 Claude 단계가 둘이면 둘째 기록 단계의 `id`와 그것을 쓰는 두 곳을 다른 이름으로 바꿉니다. `check-projects` E5는 이 글자들이 파일에 있는지만 봅니다(통째로 빠뜨린 것을 알림). 단계마다 맞게 있는지는 그 저장소의 시험으로 지킵니다(예: Quant-Auto-Trade `tests/workflow-ai-cost.test.mjs`).

       ```yaml
             - uses: anthropics/claude-code-action@v1
               if: steps.gate.outputs.run == 'true'
               env:
                 CLAUDE_CODE_PROMPT_CACHE_TTL: 5m
                 CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1'
               with:
                 prompt: …
                 claude_args: >-
                   ${{ steps.gate.outputs.args }}
                   --tools "Read,Glob,Grep,Write,Agent"
                   --allowedTools "Read,Glob,Grep,Write"
             - name: AI 사용량 기록 (<역할>)
               id: tokens
               if: always() && steps.gate.outputs.run == 'true'
               continue-on-error: true
               run: node "$RUNNER_TEMP/orch/tokens.mjs" <역할> "$RUNNER_TEMP/claude-execution-output.json"
             - name: AI 사용량 올리기
               if: always() && steps.tokens.outputs.artifact != ''
               continue-on-error: true
               uses: actions/upload-artifact@v4
               with:
                 name: ${{ steps.tokens.outputs.artifact }}
                 path: ${{ runner.temp }}/orch-tokens.json
                 retention-days: 30
                 if-no-files-found: ignore
       ```

     - 선택: `deploy.yml` — Vercel Deploy Hook으로 운영 배포하는 프로젝트만 설치하고, 이때 저장소 Secret `VERCEL_DEPLOY_HOOK`을 함께 설정합니다. 시크릿 없이 설치하면 main 반영 때 배포 잡이 실패합니다.
   - `ci.yml`: 워크플로 `name`을 **`ci`**로 둡니다. `test` 잡에 엔진 액션과 `node "$RUNNER_TEMP/orch/doc-sync.mjs" "$BASE"`(구조 변경 정합성·환경변수 명세, [ORCH_MANUAL 11장](ORCH_MANUAL.md#11-구조정책-변경은-하나의-작업))를, 공개 저장소면 `pii` 잡(`"$RUNNER_TEMP/orch/pii-scan.mjs"`)을 넣습니다. `package.json`의 `test`에는 `scripts/orch/*.test.mjs`를 넣지 않습니다(엔진 테스트는 허브 CI가 돌림). `orchestrator.yml`의 `workflow_run`이 이 이름의 워크플로가 끝날 때 엔진을 깨우기 때문입니다. 최종 판정은 이름이 아니라 PR head 커밋(head SHA)에 생긴 check run 결과(엔진 자체 검사 advance·work·publish 제외 — 2.16.0부터 이름 앞에 `engine / `가 붙어도 같음)로 하므로, `ci.yml`은 `pull_request`에서 돌아 PR head SHA에 check run을 남겨야 합니다(check run이 하나도 없으면 엔진이 계속 기다립니다). 테스트와 함께 개인정보 검사 단계(실데이터·키 값이 커밋되지 않았는지)를 넣습니다. 화면 테스트(`screens` 잡)가 있으면 잡 맨 앞에 엔진 액션과 `node "$RUNNER_TEMP/orch/screens-needed.mjs" "origin/$BASE"`(id `need`, `fetch-depth: 0`)를 두고 뒤 단계마다 `if: steps.need.outputs.run != 'false'`를 붙입니다. 잡 단위 `if`는 쓰지 않습니다(필수 검사가 skipped로 남음). 건너뛸 경로는 그 저장소 `docs/impact-map.json`의 `screensSkipPaths`에 적고(화면 테스트가 읽거나 import하는 파일은 걸려도 언제나 돎 — 엔진 2.144.0 `screens-reads.mjs`, 줄 더하기만 하는 기록 파일은 `screensAddOnlyPaths`), 없으면 항상 돕니다(엔진 2.18.0, [ORCH_MANUAL](ORCH_MANUAL.md) 화면 테스트 건너뛰기). 화면 파일 경로는 같은 파일의 `uiPaths`에 적습니다. 이 파일을 바꾼 스텝은 디자인 스킬 impeccable을 따라야 하고, 엔진이 실행 기록으로 확인합니다(엔진 2.20.0 도구 규칙, ORCH_MANUAL 7장). 화면이 없는 저장소는 비워 둡니다. 화면 검사가 페이지 수백 개를 한 줄로 차례로 여는 부분이 있으면(ai-teaching 2026-12: 레슨 순회 크기마다 약 370초), 검사 수는 그대로 두고 여러 브라우저 컨텍스트로 나눠 동시에 엽니다(갈래마다 원래 컨텍스트의 `storageState`를 복사해 같은 상태에서 시작, 갈래 수는 CPU 수·최대 4, 1로 되돌릴 수 있게). ai-teaching은 이렇게 1038초 → 440초가 됐습니다(반영 후 main 실행 기준). 이때 '대상 목록을 빠짐없이 나눠 가져간다'는 테스트를 같이 넣습니다. 긴 데이터 테스트(예: 파이썬 테스트 수백 개)가 있으면 `test` 잡 맨 앞에 엔진 액션과 `node "$RUNNER_TEMP/orch/tests-needed.mjs" "origin/$BASE"`(id `need`, `fetch-depth: 0`, 스크립트가 없으면 `full=true`)를 두고 무거운 단계에 `if: steps.need.outputs.full != 'false'`를, 가벼운 테스트에 `if: steps.need.outputs.full == 'false'`를, 고른 파이썬 테스트는 `env: TESTS: ${{ steps.need.outputs.tests }}`로 `node "$RUNNER_TEMP/orch/light-pytest.mjs"`를 부르고(pytest만 설치해 먼저 돌리고, 패키지가 없어 못 돈 흔적이 있으면 그때 전체 설치 — 엔진 2.102.0) `requirements.txt` 전체 설치 단계는 `full != 'false'`에만 두고, `impact-map.json`에 `lightTestPaths`·`dataPaths`를 적습니다(엔진 2.101.0, [ORCH_MANUAL](ORCH_MANUAL.md) 데이터 테스트 나누기, `check-projects` U4). 테스트가 몇 초면 하지 않습니다. 데이터 테스트 위치는 `heavyTestPaths`(예: `["tests/**/*.py"]`, `["test-data/**"]`)에 적습니다 — 2.130.0부터 `lightMode`를 안 적으면 자동으로 '데이터만 기준'(데이터와 무관한 코드도 가볍게 검사)이 켜지는데, 데이터 테스트가 불러 쓰는 목록을 만들려면 이 위치가 필요하고, 못 켜지면 `check-projects` U4가 이유와 함께 ⚠️로 알립니다.
   - Python 패키지가 필요한 프로젝트: 저장소 루트에 `requirements.txt`를 두면 구현·검수 환경(claude-work·claude-review)이 Python 3.12를 준비하고 `pip install -r requirements.txt`를 실행합니다. 구현 AI는 `python3`를 실행할 수 있고, `npm test`가 pytest를 함께 돌리게 하면 CI·검수가 같은 기준을 씁니다. `requirements.txt`가 없으면 이 단계는 건너뜁니다. CI가 오래 걸리지 않게(퀀트 2026-12: pytest 차례 실행 497초 → 병렬 355초): `ci.yml`의 `actions/setup-python`에 `cache: pip`·`cache-dependency-path: requirements.txt`를, `requirements.txt`에 `pytest-xdist`를 넣고 `npm test`에서 `python3 -m pytest -q -n auto tests`로 돌립니다. numpy·torch 같은 수학 라이브러리를 쓰면 그 단계에 `OMP_NUM_THREADS`·`OPENBLAS_NUM_THREADS`·`MKL_NUM_THREADS`를 `'1'`로 둬 병렬 작업끼리 CPU를 다투지 않게 합니다. 테스트를 빼거나 건너뛰어(-k·-m·--deselect 등) 빠르게 만들지 않습니다. Node 쪽은 `actions/setup-node`에 `cache: npm`.
3. **문서 묶음** — 기존 프로젝트(Personal-dashboard)를 본으로 스택·금지 경로·고유 규칙만 바꿉니다.
   - `CLAUDE.md`·`AGENTS.md`: 구현·검수 규칙. 공통 절 '구조 변경'(코드와 영향 문서를 같은 계획에서 갱신)과, 화면이 있으면 '디자인 스킬 Impeccable' 절.
   - 디자인(화면이 있는 프로젝트): `.claude/skills/impeccable`을 허브와 같은 내용으로 두고(sync-engine이 복사, check-projects가 대조), `PRODUCT.md`·`DESIGN.md`는 첫 화면 계획의 첫 스텝에서 Impeccable 형식으로 씁니다.
   - 보안 헤더(Next 앱, 2.41.0): `next.config`의 `headers()`에 허브 `next.config.mjs`의 `securityHeaders` 네 가지를 그대로 넣습니다. 빠지면 매일 점검 S3가 알립니다.
   - `docs/ORCH_MANUAL.md`: 허브 매뉴얼 링크 + 이 저장소만의 차이 + **'## 이 저장소 설정'** 표(형식은 허브 매뉴얼 8장 표, 고유 Secrets·Variables·외부 서비스 환경변수의 이름·위치·쓰는 곳 — 값은 쓰지 않음, 확인 안 된 설정은 '미확인').
   - `docs/impact-map.json`: 구조 변경 ↔ 문서 규칙(`rules`), 설정표 위치(`envDoc`), 앱 코드 폴더(`codeDirs`), 모듈 폴더 `structureRoots`(예 `["app/*/", "lib/*/"]` — 이 폴더가 새로 생기면 `docs/architecture.json` '코드 지도'에 경로가 있어야 반영됨, 엔진 2.33.0, 없으면 `check-projects` D4 WARN), 프로젝트 예외.
   - `docs/PM_HANDOFF.md`: 절 '## 현재 상태'·'## 결정한 것'·'## 장애·원인'·'## 다음 할 일'.
4. **Secrets** — `BOT_PAT`은 모든 저장소에 같은 토큰(All repositories·No expiration)을 넣는 것을 권장합니다(2026-12-11). 넣은 뒤 첫 순찰(G4)이 쓰기 권한을 확인하고, 빠졌으면 `orch:token` Issue를 엽니다. `CLAUDE_CODE_OAUTH_TOKEN`·`CODEX_AUTH_KEY`가 빠졌으면 순찰 G5가 넣을 곳 링크와 함께 `orch:setup` Issue를 엽니다(2.23.7). 설정 위치와 권한은 [ORCH_MANUAL 8장 '처음 한 번 설정'](ORCH_MANUAL.md#8-처음-한-번-설정-저장소마다) 표를 따릅니다: `CLAUDE_CODE_OAUTH_TOKEN`, `BOT_PAT`, `CODEX_AUTH_KEY`(Codex 검수·사용량). `CODEX_AUTH_KEY`를 넣은 뒤 그 저장소 Actions → `codex-login` → Run workflow를 한 번 돌리고 실행 요약의 주소에 코드를 넣어 승인합니다(폰으로 됨, 순서는 [사용량](ORCH_MANUAL.md#사용량은-어떻게-재나요) 절). 이 로그인은 저장소마다 따로라, 안 하면 그 저장소는 Codex 없이 Opus가 검수합니다.
5. **외부 PR 승인 설정** — Settings → Actions → General에서 외부 기여자 PR의 워크플로는 승인 후에만 실행되게 둡니다(공개 저장소 필수).
6. **라벨** — `orch:*` 라벨은 첫 순찰(G5, 2.23.7)과 첫 실행 때 자동 생성됩니다. `orch:alert`(같은 이유로 24시간 안에 두 번 멈춤 알림, 2.25.0)는 처음 알릴 때 만들어집니다 — 설정할 것은 없고, 열리면 원인을 고친 뒤 닫으면 됩니다. 사용자가 첫 순찰 전에 `orch:go`를 붙이려면 미리 있어야 하니 **라벨이 없으면 PM이 만듭니다.**
7. **상황판 등록** — 10번 등록부(`docs/projects.json`)에 올리면 허브 배포 뒤 상황판에 카드가 생깁니다. 서버 설정 `ORCH_REPOS`는 고치지 않습니다(2026-12-11). `ORCH_GITHUB_TOKEN`이 All repositories가 아니면 새 저장소 권한을 더합니다. 필요한 권한은 [ORCH_MANUAL 10장 토큰 권한 표](ORCH_MANUAL.md#10-모바일-상황판-ai-orchestrator-앱)를 따릅니다.
8. **스위치 초기화** — 새 저장소의 `ORCH_SONNET`·`ORCH_OPUS`·`ORCH_FABLE`·`ORCH_CODEX`·`ORCH_PAUSED`·`ORCH_AUTO`·`ORCH_CODEX_DEV`는 **상황판 스위치(전체 쓰기)를 쓰지 않고**, 그 저장소의 Settings → Secrets and variables → Actions → Variables([ORCH_MANUAL 4장](ORCH_MANUAL.md#4-끄고-켜기-onoff))에서만 기존 프로젝트와 같은 값으로 넣습니다. 상황판 스위치는 등록된 모든 프로젝트에 적용되어 기존 프로젝트 설정까지 바꾸기 때문입니다. 넣은 뒤 상황판 AI 팀 탭에서 '값이 다름' 표시가 없는지 확인합니다. `ORCH_AUTO`는 기본이 off이므로 기존 프로젝트가 on이면 새 저장소에도 on으로 넣어야 값이 같아지고 4장의 자동 시작이 동작합니다. `ORCH_FABLE`는 기본이 on이므로 기존 프로젝트가 off면 새 저장소에도 off로 넣어야 값이 같아집니다. 동시 실행 `ORCH_PARALLEL`은 넣지 않습니다(엔진 기본 2, 2.23.3).
9. **main 보호·필수 검사** — 저장소 Settings → Rules(또는 Branches)에서 main 규칙을 만들어 삭제·강제 push를 막고, 필수 검사(required status checks)에 그 프로젝트 `ci.yml`의 잡 이름을 지정합니다(이 저장소 예: `test`·`screens`). 엔진은 최종 PR head SHA에 그 시점까지 등록된 check run만 보고 판정하므로(`scripts/orch/main.mjs` evaluateFinal → `core.mjs` ciVerdict), 프로젝트 CI가 아직 등록되지 않았을 때 다른 검사만 성공해 있으면 머지를 시도할 수 있고, 필수 검사가 이 머지를 막습니다. 사람이 확인하는 항목은 [보안 점검표](SECURITY_CHECKLIST.md)의 'main 브랜치 보호 (필수 검사 포함)'입니다. 등록부(10번)에 올린 뒤에는 순찰 G5가 이 규칙을 등록부 `requiredChecks`와 비교해, 빠진 것이 있으면 설정 링크와 함께 `orch:setup` Issue로 알립니다(2.23.7).

10. **등록부** — 허브 `docs/projects.json`에 저장소·역할·공개 여부·화면 여부·필수 검사를 추가합니다(상황판도 이 목록을 읽음, 7번).
11. **화면 링크 (화면이 있는 프로젝트, 첫 운영 배포 직후 PM)** — 저장소 Website(About → Website, API `PATCH /repos/{owner}/{repo}` `homepage`)에 운영 주소(`https://…`)를 넣습니다. 상황판 프로젝트 카드의 '대시보드 열기'가 이 값을 자동으로 읽어요(`ORCH_APP_URLS`가 있으면 그게 먼저). 비어 있으면 `check-projects` A1이 ⚠️로 알리고 주간 회고에도 올라갑니다. 세션 권한이 막으면 사용자에게 저장소 설정 링크를 줍니다.

### 연결 판정 (등록만으로는 완료가 아님)

아래 세 가지를 모두 통과해야 "연결 완료"이고, 결과(실행 Issue 번호·날짜)를 `docs/projects.json`의 `connection`에 적습니다. 기존 프로젝트도 같은 기준입니다.

1. **정적 점검**: 허브에서 `node scripts/check-projects.mjs owner/repo=경로`를 실행해 대상 저장소의 `## owner/repo` 블록에서 C1을 뺀 항목에 ❌ 없음(엔진 버전·워크플로·CI·스위치 관문·문서·디자인·공통 도구 T1). 블록에 `❌ R0 등록`이 나오면 10번 등록부에 아직 없다는 뜻이라 10번부터 합니다(2026-12-13). 맨 아래 전체 요약과 종료 코드 1은 다른 프로젝트·경로를 주지 않은 프로젝트·C1까지 합친 것이라 이 판정에 쓰지 않음. C1은 2·3번을 `docs/projects.json`의 `connection`(`run`·`control`)에 적기 전에는 ❌(실행 기록 없음) 또는 ⚠️(제어 기록 없음)가 정상이며, 2·3번을 기록한 뒤 다시 실행해 같은 블록에서 C1 ✅가 나오면 연결 완료.
2. **실제 AI 팀 실행**: 작은 연결 테스트 계획(문서 한 줄·테스트 하나 수준, 스텝 1~2개)이 계획 감사 → 시작 → Claude 구현 → Codex(또는 Opus) 검수 → CI → 최종 반영까지 가서 Issue에 `orch:done`이 붙음. 상황판 '지금 일하는 AI'에 그 프로젝트가 보였는지도 확인합니다.
3. **스위치 제어**: 상황판 AI 팀 탭에서 **전체 일시정지**를 켠 상태로 새 계획에 `orch:go`를 붙이면 Issue에 '⏸️ 대기'가 남고(엔진 밖 AI 워크플로는 실행 요약에 '⏸️ AI 단계 건너뜀'), 끄면 다음 순찰 또는 상황판의 엔진 깨우기로 이어서 진행됨. AI 팀 탭에 '일부 프로젝트 값이 다름'이 없어야 합니다.

## 2. 상황판 진행 단계

- **누가**: PM.
- **끝난 기준**: 프로젝트 탭 카드에 '0 인프라 완료/전체'와 '단계 완료/전체', 진행 단계 목록이 보임.

1. `docs/roadmap.json`을 만듭니다(형식은 [ORCH_MANUAL 10장](ORCH_MANUAL.md#10-모바일-상황판-ai-orchestrator-앱)).
   - `setup`: 인프라 체크리스트 — 1단계에서 한 일(저장소·엔진·토큰·Codex·CI 등)을 항목마다 done·doing·todo·na로.
   - `phases`: 프로젝트 단계. 각 단계 `note`에 **'AI: … · 나: …'**(AI 팀이 할 일과 사용자가 할 일), 사용자 몫의 세부 할 일은 `tasks`(owner `me`·`ai`).
2. 작업 연결: 계획 JSON 최상위에 `"phase": "단계 id"`를 적으면 그 단계 묶음에 들어갑니다. `phase`로만 이어진 단계는 자동 완료되지 않으므로 끝나면 PM이 `status`를 done으로 바꿉니다.

## 3. 아키텍처 확인

- **누가**: PM이 쓰고, 사용자가 상황판 구조 탭에서 확인.
- **끝난 기준**: 사용자가 구조 탭의 이 프로젝트 카드를 보고 확인함. **확인 전에는 작업 계획을 승인 요청하지 않습니다.**

`docs/architecture.json`을 씁니다. 구조 탭이 contents API로 읽어 프로젝트 카드(머리 = `purpose`, 펼치면 섹션)로 보여 줍니다. 섹션 `01`은 **목표 구조**이고, 오케스트레이터 팀(PM·구현·검수·CI)이 어디서 일하는지(예: GitHub Actions에서 구현·검수, 반영은 `main`)를 포함합니다.

### 형식 요약

```text
{ "version": 1,
  "purpose": 프로젝트 목적 한 줄,
  "sections": [ { "no": "01", "kicker": 분류, "title": 제목, "blocks": [블록…] } ] }

블록:
  { "type": "text",  "lines": [문장…] }
  { "type": "table", "head": [열…], "rows": [[칸…]…] }
  { "type": "diagram", "width": 300, "height": 정수, "label": 그림 설명,
    "boxes":  [{ "x", "y", "w", "h", "lines": [1~3줄], "tone": "plain" | "accent" | "deep" }],
    "arrows": [{ "points": [[x, y], [x, y]…] }],
    "caption": 범례 한 줄 }
```

| 제한 | 값 (넘으면) |
| --- | --- |
| 파일 크기 | 65,536바이트 초과 → 형식 오류 |
| 글자 수 | 목적 60·분류 12·제목 40·문장 120·표 칸 40·그림 설명 120·범례 80자 (자름), 상자 줄 18자 (말줄임표) |
| 개수 | 섹션 12·섹션당 블록 6·text 8줄·table 열 4×행 20·상자 24·화살표 30·화살표당 점 2~6 (넘는 것은 버림) |
| 좌표 | 유한한 숫자, `x ≥ 0`·`y ≥ 0`, `w`·`h` 양수, `x+w ≤ 300`, `y+h ≤ height`, `height`는 40~1200 정수, 점도 그림 안 → 아니면 그 상자·화살표만 버림 |
| 렌더 | 모든 문자열은 텍스트로만 표시 (HTML 해석 안 함) |

섹션 번호는 두 자리 오름차순으로 `01`(목표 구조)부터 시작합니다. **외부에서 데이터를 받는 프로젝트**(수집기·예약 수집·동기화가 있는 경우)는 맨 위에 `00` '수집 일정' 섹션을 둡니다. 형식은 표 `데이터 | 수집 | 반영`(데이터 종류마다 한 줄)만 둡니다. 시각은 화면의 '지연' 판정 코드와 같은 값을 쓰고 테스트로 대조합니다(예: Personal-dashboard `SYNC_SCHEDULE`). `check-projects.mjs`는 첫 섹션이 `00` 또는 `01`인지 확인합니다.

짧은 가짜 예시:

```json
{
  "version": 1,
  "purpose": "예시 앱: 할 일을 모아 보여 주는 화면",
  "sections": [
    {
      "no": "01", "kicker": "목표 구조", "title": "폰에서 보고 AI 팀이 만든다",
      "blocks": [
        { "type": "text", "lines": ["사용자는 폰으로 화면을 본다.", "AI 팀은 GitHub Actions에서 구현·검수하고 main에 반영한다."] },
        { "type": "diagram", "width": 300, "height": 80, "label": "요청에서 반영까지",
          "boxes": [
            { "x": 10, "y": 20, "w": 120, "h": 40, "lines": ["사용자", "요청·승인"], "tone": "plain" },
            { "x": 170, "y": 20, "w": 120, "h": 40, "lines": ["AI 팀", "Actions"], "tone": "accent" }
          ],
          "arrows": [{ "points": [[130, 40], [170, 40]] }],
          "caption": "화살표 = 요청 방향" },
        { "type": "table", "head": ["구성", "위치"], "rows": [["화면", "예시 호스팅"], ["엔진", "GitHub Actions"]] }
      ]
    }
  ]
}
```

## 4. 작업 시작

- **누가**: PM(계획·인수인계), Codex(계획 감사), 사용자(승인), AI 팀(구현·검수·CI).
- **끝난 기준**: 각 진행 단계의 계획이 반영되어 roadmap `phases`가 done이 되고, `docs/PM_HANDOFF.md`가 마지막 대화 내용으로 갱신됨.

1. 진행 단계 순서대로 진행합니다: **계획 → 감사 → 사용자 승인(`orch:go`) → 구현·검수 → 반영** ([ORCH_MANUAL 2장](ORCH_MANUAL.md#2-새-작업-시작하기)).
   - **자동 모드**(`ORCH_AUTO` 켜짐, [ORCH_MANUAL 자동 모드 절](ORCH_MANUAL.md#자동-모드-orch_auto-상황판-ai-팀-탭-스위치)): 감사 OK면 바로 시작합니다(시키신 계획. AI가 스스로 쓴 로드맵 계획은 `docs/roadmap.json` 맨 위 `"auto": "on"`인 프로젝트만, 기본은 시작하지 않음, 엔진 2.246.0). 감사가 '수정 필요'면 PM이 계획을 고칩니다. (가) 계획을 실제로 바꾸면 다시 감사하고, (나) PM이 바꿀 것이 없다고 판단해 같은 계획을 내면 마지막 라운드 전이라도 기존 계획 그대로 시작하며, (다) 고친 계획을 제대로 쓰지 못하면(형식 오류 등) 마지막 라운드 전에는 멈추고 Issue에 사람 판단을 남깁니다. 마지막(3) 라운드에서는 고쳤든 못 고쳤든(못 고치면 기존 계획) 재감사 없이 시작합니다. 즉 감사가 '수정 필요'여도 기존 계획이 자동으로 시작될 수 있습니다. 이때 `orch:go`는 사람이 아니라 엔진이 소유자 계정 토큰 `BOT_PAT`로 붙이므로 아래 소유자 확인 규칙을 그대로 통과합니다. 최종 PR은 위험 등급과 상관없이 CI 통과 뒤 자동 반영됩니다.
2. 계획 Issue는 **저장소 소유자 계정으로 게시**해야 엔진이 시작합니다. 엔진은 Issue 작성자와 라벨을 붙인 사람이 모두 소유자인지 확인하므로, **승인 라벨 `orch:go`는 저장소 소유자만 붙입니다.**
3. PM은 프로젝트 시작 때 `docs/PM_HANDOFF.md`를 처음 만들고(현재 상태·결정한 것·장애·원인·다음 할 일), 대화가 끝날 때마다 갱신합니다. 멈춤·실패가 있었으면 '장애·원인'에 날짜·증상·원인·조치를 한 줄씩 남깁니다(다음 세션이 같은 원인을 다시 찾지 않게).
4. 구조·정책을 바꾸는 작업은 [ORCH_MANUAL 11장](ORCH_MANUAL.md#11-구조정책-변경은-하나의-작업)대로 코드·설정·문서·상황판을 한 작업으로 끝냅니다.
