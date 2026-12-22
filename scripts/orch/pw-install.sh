#!/usr/bin/env bash
# 화면 검사용 Playwright 브라우저 설치 (엔진 2.170.0). 허브 CI·구현 잡·모든 프로젝트 CI가 같은 이 파일을 쓴다.
#   쓰는 법: bash "$RUNNER_TEMP/orch/pw-install.sh" chromium webkit
# 설치는 보통 1분 안인데 드물게 Ubuntu 패키지 받기에서 11~20분 멈춘다(2.158.0). 그래서
#   1) PW_TRY_SEC(기본 360초)에서 끊고
#   2) 끊긴 설치 안의 apt-get은 sudo로 따로 살아 남아 dpkg 잠금을 쥐므로(#847: 두 번째 설치가 바로 exit 100),
#      남은 apt-get·dpkg가 끝나길 최대 PW_WAIT_ROUNDS×5초(기본 2분) 기다리고, 그래도 남으면 끄고 잠금을 정리한 뒤
#   3) 한 번 더 깐다. 두 번째도 안 되면 실패로 끝난다(부르는 쪽이 예전처럼 처리 — CI는 잡 실패, 구현 잡은 계속).
# 재발 방지: pw-install.test.mjs(가짜 npx·sudo·pgrep로 실제 실행).
set -u
if [ "$#" -eq 0 ]; then echo "쓰는 법: pw-install.sh chromium [webkit]" >&2; exit 2; fi
for b in "$@"; do
  case "$b" in chromium|webkit|firefox) ;; *) echo "모르는 브라우저: $b" >&2; exit 2 ;; esac
done
try() { timeout --kill-after=10 "${PW_TRY_SEC:-360}" npx playwright install --with-deps "$@"; }
if try "$@"; then exit 0; fi
echo "::warning::Playwright 설치 첫 시도가 실패하거나 멈춤 — 남은 apt-get·dpkg를 정리하고 한 번 더 깝니다"
for _ in $(seq 1 "${PW_WAIT_ROUNDS:-24}"); do
  pgrep -x 'apt-get|apt|dpkg' >/dev/null || break
  sleep "${PW_WAIT_SEC:-5}"
done
sudo pkill -x 'apt-get|apt|dpkg' || true
sudo dpkg --configure -a || true
try "$@"
