#!/usr/bin/env bash
# 만들기·검수 자리에 저장소의 부품을 깐다. 못 깔면 AI를 부르지 않는다: 까닭을 남기고 실패하면 뒤 단계가 돌지 않고, 안 끝난 일로 다시 온다.
set -uo pipefail
log="$RUNNER_TEMP/setup.log"
need() {   # need <이름> <분> <명령...> : 한 번 더 해 보고, 그래도 안 되면 멈춘다
  local what=$1 minutes=$2; shift 2
  for _ in 1 2; do timeout "${minutes}m" "$@" >"$log" 2>&1 && return 0; done
  tail -n 15 "$log"
  mkdir -p "$RUNNER_TEMP/out"
  printf '{"why":"부품(%s)을 깔지 못함"}' "$what" > "$RUNNER_TEMP/out/result.json"
  exit 1
}
if [ -f package-lock.json ]; then need npm 8 npm ci --no-audit --no-fund; fi
if [ "${PYTHON:-}" = true ] && [ -f requirements.txt ]; then
  venv="$HOME/.orch-venv"
  if ! [ -f "$venv/ok" ]; then
    need 파이썬 3 python3 -m venv --clear "$venv"
    need 파이썬 15 "$venv/bin/pip" install -q -r requirements.txt
    touch "$venv/ok"
  fi
  echo "$venv/bin" >> "$GITHUB_PATH"; echo "VIRTUAL_ENV=$venv" >> "$GITHUB_ENV"
fi
if [ "${BROWSER:-}" = true ]; then
  if ! [ -d node_modules/@playwright/test ]; then need 화면도구 5 npm install --no-save --no-package-lock @playwright/test@1.66.0; fi
  need 크롬 16 bash "$(dirname "$0")/browser.sh" chromium
fi
