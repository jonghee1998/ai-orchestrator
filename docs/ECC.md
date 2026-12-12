# ECC 보조 도구

## 도입 버전

- 패키지: `ecc-universal@2.2.3` (GitHub `affaan-m/ECC` 태그 `v2.2.3` = `c05b2d6`, MIT)
- 파일 원문을 수정 없이 복사했고, 버전·해시는 `ecc/ecc.lock.json`에 고정합니다 (`scripts/ecc-lock.test.mjs`가 검증).

## 들어간 파일

| 종류 | 경로 |
| --- | --- |
| 스킬 | `.claude/skills/verification-loop/SKILL.md` |
| 스킬 | `.claude/skills/tdd-workflow/SKILL.md` |
| 에이전트 | `.claude/agents/build-error-resolver.md` |
| 에이전트 | `.claude/agents/react-build-resolver.md` |

**정리(엔진 2.20.0, 개선 4번):** 검수 에이전트 4종(code-reviewer·security-reviewer·typescript-reviewer·react-reviewer)과 계획 에이전트 2종(planner·architect)은 뺐습니다. 2026-11-01 이후 스텝 PR 336개의 도구 기록에서 보조 에이전트 호출이 한 번도 없었고, 검수 댓글에도 없었습니다. 검수·계획 감사 지시에서도 안내를 지웠습니다.

**도구 규칙(엔진 2.20.0):** 구현 Claude는 끝내기 전에 검증 명령을 실행하고(`verification-loop` 권장), 화면 파일(`docs/impact-map.json`의 `uiPaths`)을 바꾸면 impeccable 스킬을 따라야 합니다. 엔진이 실행 기록으로 확인해 빠지면 커밋·스텝 PR에 '도구 규칙 위반'을 붙이고, 검수자는 그 절이 있으면 FAIL합니다(`scripts/orch/tool-rules.mjs`).

보류: ECC 2.2.3에는 `change-impact` 스킬이 없고, `security-scan`은 외부 패키지(AgentShield)를 `npx`로 내려받아야 해서 넣지 않았습니다. 보안 점검은 검수 지시(보안 문제 찾기)에 들어 있습니다.

사용 규칙은 [CLAUDE.md](../CLAUDE.md)의 'ECC 보조 도구' 절을 따릅니다.

## 넣지 않은 것과 이유

훅, 메모리, rules 전체 설치는 하지 않았습니다. 훅·메모리는 오케스트레이터 동작과 충돌하거나 상태를 몰래 바꿀 수 있고, rules 전체는 이 저장소의 CLAUDE.md 규칙과 겹쳐 지시 우선순위를 흐립니다. npm 설치도 `--ignore-scripts --no-save`로만 하여 `package.json`·`package-lock.json`을 바꾸지 않습니다. 배경과 결정은 [#198](https://github.com/jonghee1998/ai-orchestrator/issues/198)을 참고합니다.

## 효과 측정 방법

도입 전후 같은 기간·비슷한 크기의 run을 비교합니다.

- 검수 실패율: 스텝 중 검수에서 반려된 비율
- 수정 횟수: 스텝당 수정 요청·재시도 횟수

도입 후 두 값이 낮아지지 않으면 규칙을 줄이거나 제거합니다.
