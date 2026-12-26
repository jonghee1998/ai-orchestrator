# 새 엔진

할 일 카드 한 장을 받아 만들고, 확인하고, 합친다. 기준은 `scope.mjs` 한 곳에만 있다.

```
Issue에 카드 + orch:go
  → desk     다음 할 일을 정하는 단 한 곳
  → make     AI 하나가 끝까지 만든다. 프로그램이 거른 것은 그 자리에서 고친다
  → publish  새 컴퓨터에서 카드 밖 파일을 되돌리고, 비밀값을 보고, PR을 연다
  → review   하는 일이 바뀌면 검수 둘이 동시에. 자동 검사도 같이 돈다
  → settle   모아서 정한다: 돌려보내기, 한 번에 여쭙기(사진, 되돌리기 어려운 일), 합치기
```

| 라벨 | 뜻 |
|---|---|
| `orch:go` | 시작, 또는 여쭌 것에 "이어서" |
| `orch:screen-ok` | 합치기 전 물음에 "좋음"(`orch:go`와 같음) |
| `orch:human` | 엔진이 여쭙고 기다림. 직접 붙이면 멈춤이고, 떼고 `orch:go`를 붙여야 다시 한다 |
| `orch:cancel` | 그만둠 |

라벨은 사용자가 아니라 Claude가 붙인다. 사용자의 답이 필요한 물음에는 채팅에서 받은 답이 있을 때만.

문제가 생기면 규칙을 더하지 않고 샌 자리를 고쳐 쓴다. 기준 글 1,500자와 엔진 5,500줄이 상한이고 `test/size.test.mjs`가 막는다.

프로젝트들은 `engine-live`를, 시험장은 `engine-next`를 쓴다. 시험장에서 확인한 뒤 `engine/release.sh`로 내보낸다.

시험: `node --test engine/test/*.test.mjs`. 프로젝트에 넣을 때는 `caller/orch.yml`을 `.github/workflows/`에 둔다.
