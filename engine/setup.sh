#!/usr/bin/env bash
# 만들기·검수 자리에 저장소의 부품을 깐다. 실패해도 일은 이어 간다(자동 검사가 다시 본다).
set -u
[ -f package-lock.json ] && npm ci --no-audit --no-fund >/dev/null 2>&1
if [ "${PYTHON:-}" = true ] && [ -f requirements.txt ]; then
  [ -x ~/.orch-venv/bin/python ] || { python3 -m venv ~/.orch-venv && ~/.orch-venv/bin/pip install -q -r requirements.txt || rm -rf ~/.orch-venv; }
  echo "$HOME/.orch-venv/bin" >> "$GITHUB_PATH"; echo "VIRTUAL_ENV=$HOME/.orch-venv" >> "$GITHUB_ENV"
fi
if [ "${BROWSER:-}" = true ]; then
  [ -d node_modules/@playwright/test ] || npm install --no-save --no-package-lock @playwright/test@1.66.0 >/dev/null 2>&1
  timeout 360 npx playwright install --with-deps chromium >/dev/null 2>&1 || echo "::warning::크롬을 못 깔아 화면을 열어 보지 못할 수 있음"
fi
exit 0
