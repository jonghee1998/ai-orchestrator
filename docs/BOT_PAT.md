# BOT_PAT 권한표·교체 순서

`BOT_PAT`은 저장소 소유자 계정으로 발급한 fine-grained PAT입니다. 엔진은 이 토큰으로 PR·라벨·Issue를 쓰고 ref(잠금·작업 브랜치·`engine-canary`·`engine-stable`)를 만듭니다. 이 문서는 [IMPROVE_2026-12.md](IMPROVE_2026-12.md) 13번의 준비물입니다. 토큰 교체·저장소 공개 여부는 사용자가 정합니다(4절).

- 토큰 값은 어디에도 적지 않습니다. 이 문서에도 예시 값이 없습니다.
- 근거는 `.github/workflows/*.yml`의 `secrets.BOT_PAT` 사용처와 그 워크플로가 부르는 `scripts/orch/*.mjs`·`scripts/canary.mjs`·`scripts/retro.mjs`입니다. 표 1은 문서 테스트(docs W)가 실제 워크플로 목록과 대조합니다.
- 다른 워크플로를 부르는 일(디스패치)은 `BOT_PAT`이 아니라 워크플로 토큰(`github.token`, `actions: write`)이 합니다(`scripts/orch/main.mjs`의 `ro()`, `scripts/orch/pm-merge.mjs` 주석 "BOT_PAT에는 Actions 권한이 없음", `scripts/retro.mjs`의 `GITHUB_TOKEN` 클라이언트). 그래서 `BOT_PAT`에 Actions **쓰기**는 필요 없습니다.
- 다만 Codex 잠금(`scripts/orch/codex-lock.mjs`)은 `BOT_PAT`으로 `GET /actions/runs/{id}`를 불러 잠금 주인 실행이 끝났는지 봅니다(`makeOwnerDone`). 이 조회가 실패하면 '아직 안 끝남'으로 처리해 묵은 잠금을 회수하지 못하고, 기다리다(`WAIT_MIN`, 기본 20분) 그 실행은 Codex를 건너뜁니다. 그래서 Codex 잠금을 쓰는 저장소의 `BOT_PAT`에는 **Actions 읽기**가 필요합니다. `scripts/canary.mjs`의 `permissionHint`와 매뉴얼 8장은 Contents·Issues·Pull requests만 안내하므로, 이 차이는 사람이 확인할 항목입니다.

## 1. 어디에 쓰나

호출 파일(엔진 이름이 없는 것)은 `secrets.BOT_PAT`을 같은 이름의 `engine-*.yml`에 넘기기만 합니다. 실제로 쓰는 곳은 엔진 본문과 허브 전용 워크플로입니다.

| 워크플로 | 하는 일 | 필요한 권한 |
|---|---|---|
| `canary.yml` | 허브 전용. `scripts/canary.mjs`: 허브 기록 Issue(`orch:canary`)·라벨·댓글·`[canary] 중단` Issue 쓰기, `engine-canary`·`engine-stable` ref 만들기·옮기기, compare 읽기. 시험장에서는 계획 Issue 열기, `orch:go`·`orch:cancel` 라벨 붙이기·떼기, Issue 읽기, 호출 파일(`.github/workflows/orchestrator.yml`) 읽기 | 허브: Contents 읽기·쓰기, Issues 읽기·쓰기 / 시험장: Issues 읽기·쓰기, Contents 읽기 |
| `claude-review.yml` | 호출 파일 → `engine-claude-review.yml`에 넘김 | 엔진 본문과 같음 |
| `claude-work.yml` | 호출 파일 → `engine-claude-work.yml`에 넘김 | 엔진 본문과 같음 |
| `engine-claude-review.yml` | Codex 검수 앞뒤 Codex 잠금 ref(`refs/orch-lock/codex`, `codex-lock.mjs`) 잡기·풀기, 묵은 잠금 회수 전 주인 실행 조회(`/actions/runs/{id}`). 순찰 디스패치는 워크플로 토큰 | Contents 읽기·쓰기, Actions 읽기 |
| `engine-claude-work.yml` | 소유자 토큰으로 checkout·push(CI·Codex 검수가 붙게), `main.mjs prepare/commit/publish`(작업 브랜치 ref, PR 만들기·고치기, Issue 댓글·라벨), Claude 액션의 `github_token`, Codex 잠금 | Contents·Issues·Pull requests 읽기·쓰기, Actions 읽기(잠금) |
| `engine-final-sync.yml` | 소유자 토큰으로 PR 브랜치를 checkout해 main을 합치고 push(새 head에 CI가 돌게) | Contents 읽기·쓰기 |
| `engine-orchestrator.yml` | 순찰 `main.mjs event`: 계획 Issue 상태 저장·라벨·댓글, run 잠금 ref(`refs/orch-lock/*`), 작업 브랜치 ref, PR 고치기·반영(merge). 디스패치는 `READ_TOKEN`(워크플로 토큰) | Contents·Issues·Pull requests 읽기·쓰기 |
| `engine-plan-next.yml` | `plan-next.mjs`: 소유자 이름으로 계획 Issue 열기·고치기, 라벨 만들기. Codex 잠금 | Contents 읽기·쓰기·Actions 읽기(잠금), Issues 읽기·쓰기 |
| `engine-plan-review.yml` | 자동 모드에서 `orch:go` 라벨을 소유자로 붙이기(엔진은 소유자 라벨에만 시작). Codex 잠금 | Contents 읽기·쓰기·Actions 읽기(잠금), Issues 읽기·쓰기 |
| `engine-plan-revise.yml` | `plan-revise.mjs`: 계획 Issue 본문 고치기·댓글·라벨. Codex 잠금 | Contents 읽기·쓰기·Actions 읽기(잠금), Issues 읽기·쓰기 |
| `engine-pm-merge.yml` | `pm-merge.mjs`: PR 댓글, 소유자 토큰으로 squash 반영(`PUT /pulls/N/merge`). 검수 잡 디스패치는 워크플로 토큰 | Contents·Issues·Pull requests 읽기·쓰기 |
| `engine-pm-unblock.yml` | `pm-unblock.mjs`: 계획 Issue 읽기·고치기·댓글·라벨, 연결된 PR의 PR 인라인 리뷰 댓글 조회(`prepare`: `/pulls/{pr}/comments` — 실패하면 빈 목록으로 넘어가 PM이 인라인 지적 없이 판단함)와 PR 대화 댓글 읽기. Codex 잠금 | Contents 읽기·쓰기·Actions 읽기(잠금), Issues 읽기·쓰기, Pull requests 읽기 |
| `final-sync.yml` | 호출 파일 → `engine-final-sync.yml`에 넘김 | 엔진 본문과 같음 |
| `idea-review.yml` | 허브 전용. Codex 잠금만 | Contents 읽기·쓰기, Actions 읽기 |
| `orchestrator.yml` | 호출 파일 → `engine-orchestrator.yml`에 넘김 | 엔진 본문과 같음 |
| `plan-next.yml` | 호출 파일 → `engine-plan-next.yml`에 넘김 | 엔진 본문과 같음 |
| `plan-review.yml` | 호출 파일 → `engine-plan-review.yml`에 넘김 | 엔진 본문과 같음 |
| `plan-revise.yml` | 호출 파일 → `engine-plan-revise.yml`에 넘김 | 엔진 본문과 같음 |
| `pm-merge.yml` | 호출 파일 → `engine-pm-merge.yml`에 넘김 | 엔진 본문과 같음 |
| `pm-unblock.yml` | 호출 파일 → `engine-pm-unblock.yml`에 넘김 | 엔진 본문과 같음 |
| `retro.yml` | 허브 전용. `retro.mjs`: 소유자 이름으로 `[idea]` Issue 올리기(아이디어 검토가 바로 붙게). Codex 잠금. 회고 Issue·디스패치는 워크플로 토큰 | Contents 읽기·쓰기·Actions 읽기(잠금), Issues 읽기·쓰기 |
| `usage.yml` | Codex 잠금만(스냅샷 Issue·PR 조회는 워크플로 토큰) | Contents 읽기·쓰기, Actions 읽기 |

## 2. 저장소별 권한표

값은 '읽기·쓰기'·'읽기'·'필요 없음'·'미확인' 중 하나입니다. Metadata 읽기는 fine-grained PAT에 항상 붙으므로 따로 적지 않습니다.

**발급 계정은 저장소 소유자**입니다. 엔진은 `OWNER = GITHUB_REPOSITORY`의 소유자 부분(`scripts/orch/main.mjs` 20번째 줄)으로 정하고, `start()`는 계획 Issue 작성자와 시작 이벤트 발신자가 둘 다 `OWNER`일 때만 시작합니다(437번째 줄). 다른 계정으로 발급한 토큰이면 자동 시작 라벨·계획 Issue가 소유자 것이 아니어서 계획이 시작하지 않습니다.

### (가) 코드가 직접 쓰는 권한

토큰으로 실제로 부르는 API만 셉니다.

| 토큰이 있는 곳 | 접근할 저장소 | Contents | Issues | Pull requests | Actions | Workflows | 근거 |
|---|---|---|---|---|---|---|---|
| 허브 BOT_PAT | 허브 자신(`ai-orchestrator`) | 읽기·쓰기 | 읽기·쓰기 | 읽기·쓰기 | 읽기 | 미확인 | 1절 표: push·ref·잠금·반영, Issue·라벨·댓글, PR 만들기·반영·인라인 댓글 조회. Actions는 Codex 잠금의 주인 실행 조회(읽기)뿐, 디스패치는 워크플로 토큰 |
| 허브 BOT_PAT | `jonghee1998/orch-sandbox`(엔진 시험장, 카나리) | 읽기 | 읽기·쓰기 | 필요 없음 | 필요 없음 | 필요 없음 | `scripts/canary.mjs`의 `box` 클라이언트: `/issues` POST, `/issues/N/labels` POST·DELETE, `/issues/N` GET, `/contents/.github/workflows/orchestrator.yml` GET뿐. 시험장 PR·push는 시험장 자체 토큰이 함 |
| 프로젝트 BOT_PAT | 그 프로젝트 저장소 | 읽기·쓰기 | 읽기·쓰기 | 읽기·쓰기 | 읽기 | 미확인 | 호출 파일 → 엔진 본문(1절 `engine-*.yml` 행)과 같음. Actions 읽기는 Codex 잠금 회수용 |

### (나) 토큰 발급 때 고르는 권한 (Repository access에 넣은 모든 저장소에 공통 적용)

fine-grained PAT의 권한은 저장소별로 다르게 줄 수 없고, Repository access에 넣은 모든 저장소에 똑같이 붙습니다. 그래서 허브 토큰은 허브에 필요한 권한 세트(Contents·Issues·Pull requests 읽기·쓰기, Actions 읽기)를 고르고 시험장도 저장소 목록에 넣습니다. 이 때문에 시험장에는 직접 쓰는 것(Issues 읽기·쓰기, Contents 읽기)보다 넓은 권한이 같이 붙습니다. `scripts/canary.mjs`의 `permissionHint`가 "Contents·Issues·Pull requests 읽기·쓰기"를 고르라고 안내하는 이유입니다(2026-12-11 카나리 403, #473). 이 안내에는 Actions 읽기가 없으므로 발급 때 따로 고릅니다(머리말의 Codex 잠금 설명).

| 토큰이 있는 곳 | 접근할 저장소 | Contents | Issues | Pull requests | Actions | Workflows | 근거 |
|---|---|---|---|---|---|---|---|
| 허브 BOT_PAT (발급 공통) | 허브 + `jonghee1998/orch-sandbox` | 읽기·쓰기 | 읽기·쓰기 | 읽기·쓰기 | 읽기 | 미확인 | 허브용 세트가 Repository access의 두 저장소에 공통 적용 |
| 프로젝트 BOT_PAT (발급 공통) | 그 프로젝트 저장소만 | 읽기·쓰기 | 읽기·쓰기 | 읽기·쓰기 | 읽기 | 미확인 | 프로젝트 하나에 토큰 하나(매뉴얼 8장 '저장소마다') |

### (다) 시험장 자체 BOT_PAT

시험장(`orch-sandbox`)에도 엔진 호출 파일이 있어 그 저장소 자체 Secret `BOT_PAT`으로 엔진이 돕니다. 허브 토큰과 별개이고, 시험장 자신에 대한 권한이 필요합니다.

| 토큰이 있는 곳 | 접근할 저장소 | Contents | Issues | Pull requests | Actions | Workflows | 근거 |
|---|---|---|---|---|---|---|---|
| 시험장 자체 BOT_PAT | `jonghee1998/orch-sandbox` 자신 | 읽기·쓰기 | 읽기·쓰기 | 읽기·쓰기 | 읽기 | 미확인 | 카나리 계획(`canary/LOG.md` 한 줄)을 엔진이 끝까지 돌림: 작업 브랜치·PR·반영·라벨. Actions 읽기는 엔진의 Codex 잠금 회수용 |

**Workflows가 '미확인'인 이유**: 엔진은 구현 AI가 `.github/`를 못 바꾸게 막지만, 소유자 토큰으로 push(`engine-claude-work.yml`·`engine-final-sync.yml`)하거나 PR을 반영(`main.mjs`·`pm-merge.mjs`의 `PUT /pulls/N/merge`)하는 커밋에 워크플로 파일 변경이 섞일 때 Workflows 권한이 필요한지 코드·시험으로 확인한 적이 없습니다. 3절 ④의 별도 확인 전에는 단정하지 않습니다.

## 3. 교체 순서

원칙: **새 토큰으로 실제로 일어난 일만 확인으로 인정합니다.** 교체 전 기록·이전 토큰으로 끝난 작업은 증거가 아닙니다.

**실행 시각이 아니라 큐에 등록된 시각으로 봅니다.** GitHub Actions는 Secret을 실행이 큐에 등록될 때 읽습니다([Secret을 읽는 시점](https://docs.github.com/en/actions/reference/security/secrets#when-github-actions-reads-secrets)). 그래서 교체 전에 큐에 등록된 실행은 댓글·반영이 교체 뒤에 일어나도 이전 토큰을 씁니다. 검증 증거로 쓰는 실행은 저장소마다 **그 저장소의 Secret 교체 시각보다 뒤에 큐에 등록된 실행**이어야 합니다(각 실행 화면이나 실행 정보의 생성 시각 `created_at`으로 확인). 교체 전에 만들어진 실행을 다시 실행(re-run)한 것도 증거로 쓰지 않습니다. 이 확인 전에는 그 저장소의 이전 토큰 폐기를 보류합니다.

- 토큰 설정: https://github.com/settings/personal-access-tokens
- Secret 위치: 각 저장소 Settings → Secrets and variables → Actions → `BOT_PAT`

1. **교체 전 준비 — 되돌릴 수 있는가.** GitHub Secret은 넣은 값을 다시 읽을 수 없습니다. 교체할 저장소(시험장·허브·프로젝트)마다 먼저 확인합니다: 이전 토큰이 아직 유효하고 그 값을 안전한 곳에 보관해 두었는가, 아니면 이전과 같은 권한의 토큰을 다시 발급해 넣을 수 있는가. 둘 다 아니면 그 저장소는 이번에 교체하지 않습니다.
2. **새 fine-grained PAT 발급.** 저장소 소유자 계정으로, 만료일을 지정하고, Repository access에는 2절 표의 저장소만 넣습니다(허브 토큰: 허브 + `orch-sandbox`, 프로젝트·시험장 토큰: 그 저장소만). 권한은 2절 (나)·(다)대로 고릅니다.
3. **Secret 교체: 시험장 → 허브 → 프로젝트 순서.** 이전 토큰은 아직 폐기하지 않습니다. 저장소마다 교체 시각을 적어 둡니다.
4. **검증(허브·시험장).**
   - 허브 교체 직후의 기존 카나리 성공 기록이나 `engine-stable` 위치는 이전 토큰의 결과일 수 있어 새 토큰의 증거가 아닙니다.
   - `canary.yml`은 엔진 파일(`scripts/orch/**`, `.github/workflows/engine-*.yml`, `.github/actions/**`)이 바뀔 때만 시험을 엽니다(`scripts/canary.mjs` `decide`: `engine-stable`이 main과 같으면 idle). 문서 변경이나 수동 실행만으로는 새 시험이 보장되지 않습니다.
   - 그러니 새 토큰 이후에 시작된 카나리 시험 — 허브 `orch:canary` 기록 Issue의 '카나리 시작' → '카나리 통과' 댓글 시각이 교체 시각보다 뒤인 것 — 이 있어야 허브 토큰(그리고 시험장 자체 토큰)이 검증된 것입니다.
   - 댓글 시각만으로는 부족합니다. 그 시험에 쓰인 실행이 각 저장소의 Secret 교체 뒤에 큐에 등록됐는지도 확인합니다: 허브는 '카나리 시작'·'카나리 통과' 댓글을 단 `canary.yml` 실행, 시험장은 그 카나리 계획을 처리한 시험장 엔진 실행(`orchestrator.yml`·`claude-work.yml`·`pm-merge.yml` 등)의 생성 시각이 각각 허브·시험장 교체 시각보다 뒤여야 합니다. 하나라도 교체 전에 큐에 등록된 실행이면 그 저장소는 검증 대기입니다.
   - 그런 시험이 아직 없으면 **검증 대기**로 두고 이전 토큰 폐기를 미룹니다. 필요하면 엔진 변경이 생길 때까지 기다립니다.
   - 카나리는 시험장의 `canary/LOG.md` 한 줄만 바꾸므로 워크플로 파일 변경 권한(Workflows)은 검증하지 못합니다. 그 권한은 워크플로 파일을 바꾸는 PR을 새 토큰이 반영하는 별도 작업으로 따로 확인하고, 확인 전에는 2절 표에 '미확인'으로 둡니다.
   - Actions 읽기도 카나리 통과만으로는 검증되지 않습니다. 이 권한은 Codex 잠금이 묵은 잠금을 회수하려 할 때(`/actions/runs/{id}` 조회)만 쓰이고, 실패해도 실행이 멈추지 않고 Codex를 건너뛰기만 합니다. 새 토큰 이후 실행 로그에 'Codex 잠금을 잡지 못했습니다'가 반복되면 이 권한부터 확인합니다.
5. **검증(프로젝트).** 프로젝트마다 새 토큰 이후에 순찰 한 번과 계획 하나가 끝까지 가는지 확인합니다. 이때도 그 순찰(`orchestrator.yml`)과 계획을 처리한 실행(`claude-work.yml`·`pm-merge.yml` 등)이 그 프로젝트의 Secret 교체 뒤에 큐에 등록된 것이어야 합니다. 교체 전에 큐에 들어가 있던 실행이 끝낸 순찰·계획은 증거가 아닙니다. 아직 없으면 그 프로젝트도 검증 대기입니다.
6. **이전 토큰 폐기.** ④·⑤가 모두 확인된 뒤에만(큐 등록 시각 확인 포함) 이전 토큰을 폐기합니다. 실패하면 ①에서 확인해 둔 방법으로 그 저장소의 Secret을 되돌립니다.

## 4. 사용자 결정

- **저장소 공개/비공개 전환**은 사용자가 정합니다. 비공개로 바꾸면 Actions 사용량 과금이 달라집니다. 플랜별 포함 사용량과 적용 조건(러너 종류 등)은 GitHub Actions 과금 안내 https://docs.github.com/en/actions/concepts/billing-and-usage 에서 확인합니다.
- **GitHub App 대안** (결정하지 않음, 장단점만):
  - 장점: 저장소마다 권한을 따로 줄 수 있고, 설치 토큰이 짧게 만료돼 개인 토큰 유출 위험이 줄어듭니다. 사람 계정 만료일 관리가 필요 없습니다.
  - 단점: App 이름으로 Issue·라벨·PR이 만들어지므로 '작성자·발신자가 저장소 소유자'라는 엔진 시작 조건(`main.mjs` `start()`)과 맞지 않아 엔진 변경이 필요합니다. App 개인 키(Secret)와 설치 토큰 발급 단계가 늘어납니다.
- **토큰 교체 시점**도 사용자가 정합니다. 교체할 때는 3절 순서를 따릅니다.
