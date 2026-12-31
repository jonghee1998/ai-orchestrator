# BOT_PAT 권한과 바꾸는 순서

`BOT_PAT`은 저장소 소유자 계정으로 만든 fine-grained PAT입니다. 엔진이 이 토큰으로 갈래, PR, 라벨, Issue를 씁니다. 토큰 값은 어디에도 적지 않습니다.

## 1. 어디에 쓰나

| 워크플로 | 하는 일 | 필요한 권한 |
|---|---|---|
| `orch.yml` | 엔진: 갈래 올리기, PR 열고 합치기, Issue 댓글과 라벨 | 그 저장소 Contents·Issues·Pull requests 읽기·쓰기 |
| `keeper.yml` | 허브 전용. 20분마다 등록된 저장소를 깨움(`repository_dispatch`) | 등록된 모든 저장소 Contents 읽기·쓰기 |
| `usage.yml` | 허브 전용. 주간 사용량 라벨(`orch:claude-week`) 쓰기 | 허브 Issues 읽기·쓰기 |

이 표는 문서 테스트(docs W)가 실제 워크플로와 대조합니다. 다른 워크플로를 부르거나 실행 상태를 읽는 일은 `BOT_PAT`이 아니라 워크플로 토큰(`github.token`)이 합니다.

## 2. 만들 때 고르는 것

- 저장소 소유자 계정으로 만듭니다. 엔진은 소유자가 쓴 Issue와 소유자가 붙인 라벨만 받습니다.
- Repository access **All repositories**, 만료 **No expiration**(2026-12-11 사용자 결정). 토큰 하나를 모든 저장소의 Secret `BOT_PAT`에 넣습니다.
- Repository permissions: Contents·Issues·Pull requests **읽기·쓰기**.
- fine-grained PAT의 권한은 저장소마다 다르게 줄 수 없고, 고른 저장소 모두에 똑같이 붙습니다.

## 3. 바꾸는 순서

GitHub는 넣은 Secret을 다시 보여 주지 않고, 실행은 **큐에 등록될 때**의 값을 씁니다. 그래서 바꾼 뒤에 새로 시작한 실행만 확인으로 칩니다(다시 실행은 치지 않음).

1. 이전 토큰이 아직 살아 있고 되돌릴 수 있는지 봅니다. 아니면 바꾸지 않습니다.
2. https://github.com/settings/personal-access-tokens 에서 2절대로 새 토큰을 만듭니다.
3. 저장소 Settings → Secrets and variables → Actions → `BOT_PAT`을 허브, 프로젝트 차례로 바꾸고 시각을 적어 둡니다. 이전 토큰은 아직 없애지 않습니다.
4. 저장소마다 바꾼 뒤 시작한 `orch` 실행이 성공하고, 허브는 `keeper`가 모든 저장소를 깨웠는지 봅니다. 합치기까지 보려면 다음 카드가 끝날 때까지 **검증 대기**로 둡니다.
5. 모두 확인한 뒤에만 이전 토큰을 폐기합니다. 하나라도 안 되면 그 저장소의 Secret을 되돌립니다.

## 4. 사용자가 정하는 것

저장소 공개 여부, 토큰의 범위와 만료, 바꾸는 때는 사용자가 정합니다. 비공개로 바꾸면 Actions 과금이 달라집니다([과금 안내](https://docs.github.com/en/actions/concepts/billing-and-usage)).
