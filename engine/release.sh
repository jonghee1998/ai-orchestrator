#!/usr/bin/env bash
# 시험장에서 확인한 engine-next를 프로젝트들이 쓰는 engine-live로 내보낸다. 되돌리기: release.sh <앞 커밋>
set -euo pipefail
from=${1:-origin/engine-next}
git fetch -q origin engine-next engine-live 2>/dev/null || git fetch -q origin engine-next
tree=$(mktemp -d); git worktree add -q --detach "$tree" "$from"; trap 'git worktree remove -f "$tree"' EXIT
cd "$tree"
node --test engine/test/*.test.mjs >/dev/null
sed -i 's/@engine-next/@engine-live/' .github/workflows/next.yml engine/caller/orch.yml
git commit -qam "엔진 내보내기: $(git rev-parse --short HEAD)"
git push -q --force origin HEAD:refs/heads/engine-live
git log --oneline -1
