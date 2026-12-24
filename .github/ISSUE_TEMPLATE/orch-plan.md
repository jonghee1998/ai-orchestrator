---
name: Orchestrator 계획
about: 스텝 단위 자동 진행 계획 (orch:go 라벨로 시작)
title: "[plan] "
labels: []
---

목표 설명을 자유롭게 적습니다.

```json
{
  "plain": "처음 보는 사람도 아는 쉬운 설명 한 문장 (상황판의 작업 이름)",
  "goal": "한 줄 목표",
  "context": "기술 스택, 제약 등 (선택)",
  "max_retries": 2,
  "auto_merge": true,
  "try": "완성 후 사람이 직접 확인해 볼 방법 (선택)",
  "steps": [
    {
      "id": 1,
      "title": "스텝 제목",
      "task": "무엇을 구현하는지",
      "done_when": ["기계가 확인할 수 있는 완료 기준", "npm test 통과"],
      "stop_if": ["사람 판단이 필요한 상황 (선택)"]
    }
  ]
}
```

**화면 시안**(사진 먼저 보고 고르기)은 `"kind": "mockup"`을 넣고 스텝 **하나**로 씁니다. 고정 글로 화면만 그리고, `paths`에는 화면 파일만 적습니다(데이터·테스트·설정 파일 금지 — 계획 검수가 자동으로 막음). AI 감사·정식 검수·전체 테스트 없이 화면 검사와 폰 사진(사파리 390·360, 크롬 390)만 돌고, `orch:screen-ok`를 붙여야 반영됩니다.

```json
{
  "kind": "mockup",
  "plain": "실험실 화면을 어떻게 바꿀지 그림으로 먼저 보여 줘요",
  "goal": "실험실 화면 시안",
  "steps": [
    { "id": 1, "title": "실험실 화면 시안", "task": "고정 글로 카드 3개를 그린다", "done_when": ["npm run typecheck 통과"], "paths": ["app/lab/"] }
  ]
}
```
