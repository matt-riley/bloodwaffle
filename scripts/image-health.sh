#!/bin/sh
# Follow the current listener. Never interpret a recorded URL as an
# arbitrary curl destination or inherit a proxy for this loopback request.
set -eu
status=$(bloodwaffle status "$@")
address=${status%% *}
port=${address#http://127.0.0.1:}
test "$port" != "$address" || exit 1
case "$port" in ''|*[!0-9]*) exit 1 ;; esac
test "$port" -gt 0 && test "$port" -le 65535 || exit 1
curl --noproxy '*' -fsS --max-time 3 "http://127.0.0.1:$port/health" | grep -qx bloodwaffle
