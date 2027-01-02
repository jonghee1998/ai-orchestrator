# 새 프로젝트 시작 절차

새 저장소를 오케스트레이터에 올리는 순서입니다. 운영 방법은 [ORCH_MANUAL.md](ORCH_MANUAL.md)에 있습니다. 1→2→3을 끝낸 뒤에 첫 작업을 맡깁니다.

| 단계 | 누가 | 끝난 기준 |
| --- | --- | --- |
| 1. 기본 환경 | 사용자(저장소·Secrets·설정) + Claude(파일) | `ci`가 통과하고, 아래 '연결 판정'을 등록부에 적음 |
| 2. 진행 단계 | Claude | 상황판 프로젝트 탭에 로드맵 줄이 보임 |
| 3. 구조 확인 | Claude가 쓰고 사용자가 확인 | 구조 탭에서 사용자가 확인함 |
| 4. 작업 시작 | 사용자가 시킴 | 첫 카드가 `orch:done` |

## 1. 기본 환경

1. **저장소 생성**: 개인정보·실제 주소·키가 들어갈 수 있으면 비공개, 아니면 공개. 공개 저장소는 GitHub Actions 시간이 무제한입니다. 공개로 할 때는 문서와 시험 자료에 실데이터를 쓰지 않습니다.
2. **엔진 연결**: 허브 `engine-live` 갈래의 `engine/caller/orch.yml`을 그대로 `.github/workflows/orch.yml`에 둡니다. 프로젝트에 두는 엔진 파일은 이것 하나입니다.
3. **자동 검사**: `.github/workflows/ci.yml`(이름은 `ci`, 파일 이름을 바꾸지 않음). 기존 프로젝트의 것을 본으로 씁니다. 공통 도구는 `uses: jonghee1998/ai-orchestrator/engine@engine-live`에 `run: tools`로 받고, 공개 저장소는 `secrets.mjs`(비밀값·개인정보)를, 구조 그림이 있으면 `explain.mjs`를 돌립니다. 화면이 있으면 화면 사진을 찍는 `screens`를 둡니다.
4. **엔진 밖에서 Claude를 부르는 워크플로**(예약된 일)는 앞에 `run: allow`, 뒤에 `run: spent`를 둡니다. 그래야 상황판 스위치와 주간 잠금이 똑같이 걸리고 사용량이 남습니다.

   ```yaml
   - id: gate
     uses: jonghee1998/ai-orchestrator/engine@engine-live
     with: { run: allow, model: opus }
     env:
       READ_TOKEN: ${{ github.token }}
       ORCH_PAUSED: ${{ vars.ORCH_PAUSED }}
       ORCH_FABLE: ${{ vars.ORCH_FABLE }}
       ORCH_OPUS: ${{ vars.ORCH_OPUS }}
       ORCH_SONNET: ${{ vars.ORCH_SONNET }}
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
     if: always() && steps.gate.outputs.run == 'true'
     continue-on-error: true
     uses: jonghee1998/ai-orchestrator/engine@engine-live
     with: { run: spent, role: <역할> }
     env:
       BOT_PAT: ${{ secrets.BOT_PAT }}
   ```

5. **문서 묶음**: 기존 프로젝트를 본으로 스택과 고유 규칙만 바꿉니다.
   - `CLAUDE.md`(만들 때 규칙)·`AGENTS.md`(검수 기준). 화면이 있으면 `PRODUCT.md`·`DESIGN.md`와 `.claude/skills/impeccable`.
   - `docs/ORCH_MANUAL.md`: 허브 매뉴얼 링크와 **'## 이 저장소 설정'** 표(형식은 허브 매뉴얼 5장 표. 이름과 위치만, 값은 쓰지 않음).
   - `docs/impact-map.json`: 설정표 위치(`envDoc`)와 앱 코드 폴더(`codeDirs`). 안 쓰는 환경변수를 찾는 데 씁니다.
   - `docs/PM_HANDOFF.md`: 현재 상태·결정한 것·장애와 원인·다음 할 일.
   - Next 앱은 `next.config`의 `headers()`에 허브 `next.config.mjs`의 `securityHeaders` 네 가지를 그대로 넣습니다.
6. **Secrets**: `BOT_PAT`, `CLAUDE_CODE_OAUTH_TOKEN`, `CODEX_AUTH_KEY`([매뉴얼 5장](ORCH_MANUAL.md#5-처음-한-번-설정-저장소마다)). 그다음 Actions → `orch` → Run workflow에서 `phase`에 `login`을 적어 Codex에 로그인합니다. Vercel로 배포하는 프로젝트만 `VERCEL_DEPLOY_HOOK`과 `deploy.yml`을 둡니다.
7. **스위치**: Settings → Secrets and variables → Actions → Variables에 기존 프로젝트와 같은 값으로 넣습니다([매뉴얼 4장](ORCH_MANUAL.md#4-끄고-켜기-onoff)). 상황판 스위치는 모든 저장소를 한 번에 바꾸므로 여기서는 쓰지 않습니다.
8. **외부 PR 승인**: Settings → Actions → General에서 외부 기여자의 워크플로는 승인 뒤에만 돌게 둡니다(공개 저장소 필수).
9. **main 보호**: Settings → Rules에서 삭제와 강제 push를 막고, 필수 검사에 `ci.yml`의 잡 이름을 넣습니다. 빠지면 매일 건강검진이 [설정]으로 알립니다. 점검은 [보안 점검표](SECURITY_CHECKLIST.md)에 있습니다.
10. **등록부**: 허브 `docs/projects.json`에 저장소, 공개 여부, 화면 여부, 필수 검사를 더합니다. 상황판 카드, 20분마다 깨우기, 매일 건강검진이 이 목록을 읽습니다.
11. **화면 주소**(화면이 있으면 첫 배포 뒤): 저장소 About → Website에 운영 주소를 넣습니다. 상황판 카드의 '앱 열기'가 이 값을 읽습니다.

### 연결 판정

셋을 모두 통과해야 연결 완료이고, 결과를 `docs/projects.json`의 `connection`에 적습니다.

1. **파일 점검**: 허브에서 `node scripts/repo-files.mjs owner/repo=경로`를 돌려 고칠 것이 없음.
2. **실제 실행**(`run`): 작은 카드 하나가 만들기, 검수, 자동 검사, 합치기를 지나 `orch:done`이 됨.
3. **스위치**(`control`): **전체 일시정지**를 켜고 새 카드에 `orch:go`를 붙이면 기다리고, 끄면 이어 감.

## 2. 진행 단계

`docs/roadmap.json`을 만듭니다(칸 설명은 [매뉴얼 10장](ORCH_MANUAL.md#10-모바일-상황판-ai-orchestrator-앱)).

- `setup`: 인프라 체크리스트. 1단계에서 한 일을 항목마다 done·doing·todo·na로 적습니다.
- `phases`: 프로젝트 단계. 단계마다 `note`에 'AI: … · 나: …'를 적고, 사용자 몫은 `tasks`에 둡니다.

## 3. 구조 확인

`docs/figure-source.json`에 구조와 규칙의 설명을 적으면 엔진의 `explain.mjs`가 `docs/figure.json`(v 2)을 만듭니다. 숫자는 코드에서 읽어 끼우고, 코드에 새로 생긴 한도·예약·저장하는 표·화면의 설명이 빠졌으면 자동 검사가 알립니다. 사용자가 구조 탭에서 확인하기 전에는 작업을 시작하지 않습니다.

## 4. 작업 시작

작업 명세를 Issue로 쓰고 `orch:go`를 붙입니다([매뉴얼 2장](ORCH_MANUAL.md#2-일-맡기기)). 사용자가 시킨 일만 시작합니다.
