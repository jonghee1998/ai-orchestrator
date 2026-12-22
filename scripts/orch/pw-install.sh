#!/usr/bin/env bash
# 화면 검사용 Playwright 브라우저 설치 (엔진 2.170.0). 허브 CI·구현 잡·모든 프로젝트 CI가 같은 이 파일을 쓴다.
#   쓰는 법: bash "$RUNNER_TEMP/orch/pw-install.sh" chromium webkit
# 설치는 보통 1분 안인데 드물게 Ubuntu 패키지 받기에서 11~20분 멈춘다(2.158.0). 그래서
#   1) PW_TRY_SEC(기본 360초)에서 끊고
#   2) 끊긴 설치 안의 apt-get은 sudo로 따로 살아 남아 dpkg 잠금을 쥐므로(#847: 두 번째 설치가 바로 exit 100),
#      남은 apt-get·dpkg가 끝나길 최대 PW_WAIT_ROUNDS×5초(기본 2분) 기다리고, 그래도 남으면 끄라고 알린 뒤 실제로 끝날 때까지
#      (최대 15초, 안 끝나면 강제로 끄고 15초 더) 기다렸다가 잠금을 정리하고(최대 60초) 
#   3) 한 번 더 깐다. 두 번째도 안 되면 실패로 끝난다(부르는 쪽이 예전처럼 처리 — CI는 잡 실패, 구현 잡은 계속).
# 재발 방지: pw-install.test.mjs(가짜 npx·sudo·pgrep로 실제 실행).
set -u
if [ "$#" -eq 0 ]; then echo "쓰는 법: pw-install.sh chromium [webkit]" >&2; exit 2; fi
for b in "$@"; do
  case "$b" in chromium|webkit|firefox) ;; *) echo "모르는 브라우저: $b" >&2; exit 2 ;; esac
done
try() { timeout --kill-after=10 "${PW_TRY_SEC:-360}" npx playwright install --with-deps "$@"; }
# 2.178.0: 시스템 패키지(.deb) 보관 — PW_APT_CACHE(부르는 워크플로가 actions/cache로 보관하는 폴더)가 있으면
# 설치 전에 보관한 .deb를 apt 받기 폴더에 넣고, 설치가 되면 받은 .deb를 그 폴더에 모은다. 우분투 미러가 느릴 때(12-23 퀀트 #671:
# 약 100KB/s, webkit용 140MB를 두 번 다 6분 안에 못 받아 화면 검사 실패) 받기를 건너뛴다. 보관이 없거나 실패해도 설치는 예전 그대로.
ARCH_DIR="${PW_APT_ARCHIVES:-/var/cache/apt/archives}"
# 워크플로 env의 '~/…'는 펼쳐지지 않고 글자 그대로 온다 → 여기서 집 폴더로 바꾼다(actions/cache는 ~를 펼쳐 같은 곳을 보관).
[ -n "${PW_APT_CACHE:-}" ] && PW_APT_CACHE="${PW_APT_CACHE/#\~/$HOME}"
cache_in() {
  [ -n "${PW_APT_CACHE:-}" ] || return 0
  mkdir -p "$PW_APT_CACHE" 2>/dev/null || return 0
  echo 'Binary::apt-get::APT::Keep-Downloaded-Packages "true";' | sudo tee /etc/apt/apt.conf.d/99orch-keep-debs >/dev/null 2>&1 || true
  set -- "$PW_APT_CACHE"/*.deb
  [ -e "$1" ] || { echo "[pw-install] 보관한 시스템 패키지 없음 — 이번에 받아 보관"; return 0; }
  sudo cp -n "$@" "$ARCH_DIR"/ 2>/dev/null || true
  echo "[pw-install] 보관한 시스템 패키지 $#개를 꺼냄"
}
cache_out() {
  [ -n "${PW_APT_CACHE:-}" ] || return 0
  cp -n "$ARCH_DIR"/*.deb "$PW_APT_CACHE"/ 2>/dev/null || true
}
# 2.181.0: 두 번째 시도는 미러 순서를 바꿔 받는다. 러너의 apt는 /etc/apt/apt-mirrors.txt 순서(azure 먼저 → archive → security)로 받고
# 앞 미러가 '느리기만' 하면 다음으로 넘어가지 않는다. 12-23 퀀트 #678: azure 미러가 약 90KB/s라 두 시도 모두 6분 안에 못 받아 화면 검사 실패
# (보관함은 성공해야 저장돼서 첫 PR은 보관함도 비어 있음). azure 줄을 맨 뒤로 보내고 priority 번호를 새로 매긴다. 파일이 없거나 azure 줄이 없으면 그대로.
MIRRORS="${PW_APT_MIRRORS:-/etc/apt/apt-mirrors.txt}"
mirror_order() {   # 표준 입력의 미러 목록 → azure 줄을 뒤로, priority:N을 1부터 다시
  awk '{ if ($1 ~ /azure\.archive\.ubuntu\.com/) az[++a] = $0; else ot[++o] = $0 }
       END { n = 0; for (i = 1; i <= o; i++) { l = ot[i]; if (l ~ /priority:[0-9]+/) sub(/priority:[0-9]+/, "priority:" (++n), l); print l }
             for (i = 1; i <= a; i++) { l = az[i]; if (l ~ /priority:[0-9]+/) sub(/priority:[0-9]+/, "priority:" (++n), l); print l } }'
}
mirror_switch() {
  [ -f "$MIRRORS" ] || return 0
  grep -q 'azure\.archive\.ubuntu\.com' "$MIRRORS" 2>/dev/null || return 0
  head -n 1 "$MIRRORS" | grep -q 'azure\.archive\.ubuntu\.com' || return 0
  local fresh; fresh=$(mirror_order < "$MIRRORS") || return 0   # 다 읽은 뒤에 쓴다(읽으며 같은 파일에 쓰면 비워질 수 있음)
  [ -n "$fresh" ] || return 0
  printf '%s\n' "$fresh" | sudo tee "$MIRRORS" >/dev/null 2>&1 || return 0
  echo "[pw-install] 두 번째 시도는 우분투 기본 미러(archive.ubuntu.com) 먼저 받습니다(azure 미러가 느렸을 수 있음)"
}
cache_in
if try "$@"; then cache_out; exit 0; fi
echo "::warning::Playwright 설치 첫 시도가 실패하거나 멈춤 — 남은 apt-get·dpkg를 정리하고 한 번 더 깝니다"
for _ in $(seq 1 "${PW_WAIT_ROUNDS:-24}"); do
  pgrep -x 'apt-get|apt|dpkg' >/dev/null || break
  sleep "${PW_WAIT_SEC:-5}"
done
if pgrep -x 'apt-get|apt|dpkg' >/dev/null; then
  # 끄라고 알리기만 하면 끝나기 전에 잠금 정리·설치가 먼저 돌아 같은 잠금에 걸린다(#850 검수 지적) →
  # 끝날 때까지 최대 PW_KILL_ROUNDS×1초 기다리고, 그래도 남으면 강제로 끈 뒤 한 번 더 기다린다.
  sudo pkill -TERM -x 'apt-get|apt|dpkg' || true
  for _ in $(seq 1 "${PW_KILL_ROUNDS:-15}"); do pgrep -x 'apt-get|apt|dpkg' >/dev/null || break; sleep 1; done
  if pgrep -x 'apt-get|apt|dpkg' >/dev/null; then
    sudo pkill -KILL -x 'apt-get|apt|dpkg' || true
    for _ in $(seq 1 "${PW_KILL_ROUNDS:-15}"); do pgrep -x 'apt-get|apt|dpkg' >/dev/null || break; sleep 1; done
  fi
fi
# 잠금만 푸는 게 아니라 끊긴 패키지 설정을 마저 하므로 이것도 멈출 수 있다 → PW_FIX_SEC(기본 60초)에서 끊고 두 번째 설치로(#851 검수 지적).
timeout --kill-after=10 "${PW_FIX_SEC:-60}" sudo dpkg --configure -a || true
mirror_switch
try "$@"; rc=$?
[ "$rc" -eq 0 ] && cache_out
exit "$rc"
