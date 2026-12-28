#!/bin/sh
set -eu
root="$(mktemp -d)"
export BLOODWAFFLE_FOLDER="$root/project" BLOODWAFFLE_DIR="$root/data"
export BLOODWAFFLE_PORT="${BLOODWAFFLE_PORT:-18793}"
app=build/Bloodwaffle.app/Contents/MacOS/Bloodwaffle
cleanup() {
  if [ -n "${pid:-}" ]; then
    ./bloodwaffle stop --dir "$root/data" >/dev/null 2>&1 || true
    wait "$pid" || true
  fi
  rm -rf "$root"
}
trap cleanup EXIT
clang -fobjc-arc -Wall -Wextra -Werror -framework AppKit -framework WebKit \
  tests/mac-window.m -o "$root/mac-window"
"$root/mac-window" "$PWD/bloodwaffle" "$root" "$BLOODWAFFLE_PORT"
"$app" --smoke-test
test -f "$root/data/site.json"
test ! -e "$root/data/server.json"
echo "WebKit signed in to the bundled server and it exited cleanly"
./bloodwaffle server --dir "$root/data" --folder "$root/project" --port "$BLOODWAFFLE_PORT" >"$root/output" &
pid=$!
for _ in $(seq 1 50); do
  test ! -s "$root/output" || break
  sleep 0.1
done
test -s "$root/output"
"$app" --smoke-test
./bloodwaffle status --dir "$root/data" | grep -F "(pid $pid)"
curl -fsS "http://127.0.0.1:$BLOODWAFFLE_PORT/health"
echo "An independently started server survived app exit"
node --test tests/mac-lifecycle.mjs
