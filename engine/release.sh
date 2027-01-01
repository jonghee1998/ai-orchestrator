#!/usr/bin/env bash
# 시험장에서 확인한 engine-next를 프로젝트들이 쓰는 engine-live로 내보낸다. 되돌리기: release.sh <앞 커밋>(내보내기 전 것이든 내보낸 것이든)
set -euo pipefail
from=${1:-origin/engine-next}
git fetch -q origin engine-next engine-live 2>/dev/null || git fetch -q origin engine-next
tree=$(mktemp -d); git worktree add -q --detach "$tree" "$from"; trap 'git worktree remove -f "$tree"' EXIT
cd "$tree"
node --test engine/test/*.test.mjs >/dev/null
# 상황판이 읽는 카드 상태와 맞는지는 여기서만 본다. 어긋나면 허브의 scripts/card-samples.json과 card.ts를 먼저 맞춘다. 되돌릴 때는 보지 않는다.
if [ -z "${1:-}" ]; then
  git fetch -q origin main; mkdir .hub; git archive FETCH_HEAD scripts/card-samples.mjs scripts/card-samples.json docs/projects.json | tar -x -C .hub
  git show FETCH_HEAD:src/lib/orch/week.js | diff -q - engine/week.mjs || { echo "주간 잠금을 읽는 파일이 상황판 것과 다름: engine/week.mjs를 허브의 src/lib/orch/week.js에 그대로 옮긴다"; exit 1; }
  ORCH="$tree/engine" node .hub/scripts/card-samples.mjs --check
fi
sed -i 's/@engine-next/@engine-live/' .github/workflows/next.yml engine/caller/orch.yml
node engine/figure.mjs > engine/figure.json   # 상황판의 구조 그림은 이 자료만 읽는다. 그림에 설명이 빠졌으면 여기서 멈춘다
git add engine/figure.json
# 도는 작업은 자리마다 엔진을 새로 받으니, 도중에 바꾸면 앞 자리가 남긴 것을 뒤 자리가 못 읽을 수 있다. 기다리는 작업은 카드 상태의 모양이 지금 쓰는 엔진과 달라질 때만 기다린다.
# 되돌릴 때는 급하니 보지 않는다: 앞 엔진은 모르는 칸을 없는 것으로 보아 검수와 물음을 한 번 더 한다.
if [ -z "${1:-}" ]; then
  mkdir .live; git archive origin/engine-live engine | tar -x -C .live
  same=$(ORCH="$tree/.live/engine" node .hub/scripts/card-samples.mjs --check >/dev/null 2>&1 || echo wait)
  node engine/active.mjs .hub/docs/projects.json $same
fi
git commit -qam "엔진 내보내기: $(git rev-parse --short HEAD)" --allow-empty   # 이미 내보낸 커밋으로 되돌릴 때는 바뀌는 글자가 없다
git push -q --force origin HEAD:refs/heads/engine-live
git log --oneline -1
