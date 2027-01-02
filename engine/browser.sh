#!/usr/bin/env bash
# 화면을 찍을 브라우저를 깐다. 만드는 자리(setup.sh)와 자동 검사(ci.yml)가 같이 쓴다: bash browser.sh chromium [webkit]
# 우분투 서버가 느려 드물게 멈춘다. 6분에서 끊고, 남은 설치를 치우고, 서버 차례를 바꿔 한 번만 더 한다. 두 번째도 안 되면 실패다.
set -u
[ "$#" -gt 0 ] || { echo "쓰는 법: browser.sh chromium [webkit]" >&2; exit 2; }
debs=${APT_DEBS:-/var/cache/apt/archives} mirrors=${APT_MIRRORS:-/etc/apt/apt-mirrors.txt} keep=${PW_APT_CACHE:-}
keep=${keep/#\~/$HOME}   # 받은 시스템 패키지를 두는 폴더(actions/cache). 없어도 된다
limit() { timeout --kill-after=10 "${TRY_SEC:-360}" "$@"; }
install() {
  limit npx playwright install --with-deps "$@" || return 1
  [ -z "$keep" ] || cp -n "$debs"/*.deb "$keep"/ 2>/dev/null || true
}
busy() { pgrep -x 'apt-get|apt|dpkg' >/dev/null; }
quiet() { for _ in $(seq "$1"); do busy || return 0; sleep "${TICK_SEC:-1}"; done; ! busy; }
if [ -n "$keep" ] && mkdir -p "$keep"; then
  echo 'Binary::apt-get::APT::Keep-Downloaded-Packages "true";' | sudo tee /etc/apt/apt.conf.d/99orch-keep-debs >/dev/null || true
  sudo cp -n "$keep"/*.deb "$debs"/ 2>/dev/null || true
  # 보관한 것으로 다 깔리면 우분투 서버에 묻지 않는다: 받을 것이 없어도 목록 7MB를 새로 받다가 1분 넘게 걸리곤 했다(티칭 2027-01-02, 화면 작업 20개 중 2개).
  # 더 필요한 것이 있으면 dry-run이 실패해 아래의 보통 설치로 간다.
  limit sudo apt-get install -y --no-install-recommends "$keep"/*.deb >/dev/null 2>&1 && npx playwright install-deps --dry-run "$@" >/dev/null 2>&1 && limit npx playwright install "$@" && exit 0
fi
install "$@" && exit 0
echo "::warning::브라우저 깔기가 멈추거나 실패함. 남은 설치를 치우고 한 번 더 해요"
# 끊은 설치 안의 apt-get은 따로 살아 남아 잠금을 쥔다: 끝나기를 기다리고, 안 끝나면 끄고, 끊긴 설정을 마저 한다.
quiet 120 || { sudo pkill -TERM -x 'apt-get|apt|dpkg'; quiet 15; } || { sudo pkill -KILL -x 'apt-get|apt|dpkg'; quiet 15; }
timeout --kill-after=10 60 sudo dpkg --configure -a || true
if head -n 1 "$mirrors" 2>/dev/null | grep -q azure; then   # 앞 서버가 느리기만 하면 다음으로 안 넘어가므로 맨 뒤로 보낸다
  { grep -v azure "$mirrors"; grep azure "$mirrors"; } | awk '{ sub(/priority:[0-9]+/, "priority:" NR); print }' | sudo tee "$mirrors.new" >/dev/null && sudo cp "$mirrors.new" "$mirrors"
fi
install "$@"
