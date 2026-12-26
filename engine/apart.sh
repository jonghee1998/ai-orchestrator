#!/usr/bin/env bash
# 명령을 지금 폴더의 제 사본 위에서 돌린다: apart.sh <쓴 것을 둘 폴더> <명령...>
# 폴더 이름이 그대로라 앞 대화를 이을 수 있고, 쓴 것은 <폴더>/new에만 남아 같이 도는 다른 명령에는 보이지 않는다. 임시 폴더도 따로다.
set -euo pipefail
export APART=$1 APART_PATH=$PATH APART_HOME=$HOME; shift
mkdir -p "$APART"/{new,work,tmp}
exec sudo --preserve-env="$(compgen -e | paste -sd,)" unshare --mount bash -c '
  set -euo pipefail
  mount -t overlay overlay -o "lowerdir=$1,upperdir=$APART/new,workdir=$APART/work" "$1"
  cd "$1"; user=$2 group=$3; shift 3
  exec setpriv --reuid "$user" --regid "$group" --init-groups env HOME="$APART_HOME" PATH="$APART_PATH" TMPDIR="$APART/tmp" "$@"
' apart "$PWD" "$(id -u)" "$(id -g)" "$@"
