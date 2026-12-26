# CLAUDE.md

할 일은 카드(Issue) 한 장씩 오고, 카드에 적힌 것만 바꿉니다. 일하는 기준은 엔진(갈래 `engine-next`의 `engine/scope.mjs`)이 카드와 함께 줍니다.

- `.github/`, `.claude/`, `scripts/orch/`(옛 엔진)는 고치지 않습니다. 커밋·푸시·PR은 엔진이 합니다.
- 메모(.md)는 카드가 메모를 고치라고 할 때만 고칩니다.

## 이 저장소 추가 규칙 (공개 저장소 · 상황판)

- Next.js 15 + TypeScript. 화면은 `src/`, 화면 시험은 `scripts/screens/`(가짜 GitHub 자료 `fixtures.mjs`)에 있습니다.
- 인증(`src/lib/session`, `src/app/api/_auth.ts`, `src/lib/control/auth.ts`)과 DB(지금은 없음)는 카드에 적힌 경우에만 바꿉니다.
- 토큰·비밀번호·개인정보를 코드, 시험 자료, 로그에 넣지 않습니다.
- 운영 방식은 [docs/ORCH_MANUAL.md](docs/ORCH_MANUAL.md)에 있습니다.

## 디자인 스킬 Impeccable (4.10.0, Apache-2.0)

`.claude/skills/impeccable/`에 원문 그대로 들어 있습니다(`ecc/third-party.lock.json`에 고정).

1. 화면(UI) 일은 impeccable 스킬을 따릅니다. 이 상황판은 **Operate 모드**입니다: 훑어보기 쉬움·일관성·모바일 우선이 표현보다 먼저입니다.
2. 기존 화면을 고치는 일은 **refinement**입니다. 카드에 '새 디자인'이 없으면 기존 색·컴포넌트·문구를 유지합니다.
3. 엔진 실행 환경에서는 스킬의 실행 파일(`scripts/impeccable`)을 돌리지 않습니다. 스킬의 "Launcher unavailable" 절차대로 `PRODUCT.md`·`DESIGN.md`를 직접 읽고 따릅니다. 문서와 코드가 다르면 코드(`src/components/ui.tsx`, `globals.css`, `tailwind.config`)가 기준입니다.
