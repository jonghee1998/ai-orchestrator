#!/usr/bin/env bash
# 시험장에서 확인한 engine-next를 프로젝트들이 쓰는 engine-live로 내보낸다. 되돌리기: release.sh <앞 커밋>
set -euo pipefail
from=${1:-origin/engine-next}
git fetch -q origin engine-next engine-live 2>/dev/null || git fetch -q origin engine-next
tree=$(mktemp -d); git worktree add -q --detach "$tree" "$from"; trap 'git worktree remove -f "$tree"' EXIT
cd "$tree"
node --test engine/test/*.test.mjs >/dev/null
# 상황판이 읽는 카드 상태와 맞는지는 여기서만 본다. 어긋나면 허브의 scripts/card-samples.json과 card.ts를 먼저 맞춘다. 되돌릴 때는 보지 않는다.
if [ -z "${1:-}" ]; then
  git fetch -q origin main; mkdir .hub; git archive FETCH_HEAD scripts/card-samples.mjs scripts/card-samples.json | tar -x -C .hub
  ORCH="$tree/engine" node .hub/scripts/card-samples.mjs --check
fi
sed -i 's/@engine-next/@engine-live/' .github/workflows/next.yml engine/caller/orch.yml
node engine/figure.mjs > engine/figure.json   # 상황판의 구조 그림은 이 자료만 읽는다. 그림에 설명이 빠졌으면 여기서 멈춘다
git add engine/figure.json
git commit -qam "엔진 내보내기: $(git rev-parse --short HEAD)"
git push -q --force origin HEAD:refs/heads/engine-live
git log --oneline -1
