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
otool -L "$app" >"$root/libraries"
grep -q 'SwiftUI.framework/' "$root/libraries"
# Ghostty is linked statically. Its SwiftPM resources must also ship in the app.
nm -gU "$app" >"$root/symbols"
grep -q ' _ghostty_surface_write_buffer$' "$root/symbols"
test -d build/Bloodwaffle.app/Contents/Resources/GhosttyKit_GhosttyTerminal.bundle
test -f build/Bloodwaffle.app/Contents/Resources/Licenses/manifest.json
if grep -q 'WebKit.framework/' "$root/libraries"; then exit 1; fi
if [ -z "${BW_WINDOW_TEST:-}" ]; then
  BW_WINDOW_TEST="$root/mac-window"
  xcrun swiftc -swift-version 6 -parse-as-library mac/Swift/App/ServerQuit.swift tests/mac-window.swift -o "$BW_WINDOW_TEST"
fi
echo "Checking quit choices with AppKit"
"$BW_WINDOW_TEST"
echo "Launching the SwiftUI workspace with its bundled server"
node tests/mac-smoke.mjs "$app"
test -f "$root/data/site.json"
test ! -e "$root/data/native-workspace-v1.json"
test ! -e "$root/data/native-drafts-v1"
test ! -e "$root/data/server.json"
echo "SwiftUI signed in to the bundled server and it exited cleanly"
./bloodwaffle server --dir "$root/data" --folder "$root/project" --port "$BLOODWAFFLE_PORT" >"$root/output" &
pid=$!
for _ in $(seq 1 50); do
  test ! -s "$root/output" || break
  sleep 0.1
done
test -s "$root/output"
# A launcher check must never replace the user's saved editor session.
printf '%s' '[{"selection":1,"who":1}]' > "$root/data/native-workspace-v1.json"
mkdir -m 700 "$root/data/native-drafts-v1"
printf '%s' 'untouched' > "$root/data/native-drafts-v1/sentinel.json"
node tests/mac-smoke.mjs "$app"
test "$(cat "$root/data/native-drafts-v1/sentinel.json")" = 'untouched'
test "$(cat "$root/data/native-workspace-v1.json")" = '[{"selection":1,"who":1}]'
./bloodwaffle status --dir "$root/data" | grep -F "(pid $pid)"
curl -fsS "http://127.0.0.1:$BLOODWAFFLE_PORT/health"
echo "An independently started server survived app exit"
node --test tests/mac-lifecycle.mjs
