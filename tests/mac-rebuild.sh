#!/bin/sh
# A failed rebuild must leave every executable of the previous app intact.
set -eu
app=build/Bloodwaffle.app
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
arch=x86_64
if [ "$(uname -m)" = x86_64 ]; then arch=arm64; fi
# Some macOS installations only include the host slice of system binaries.
printf 'int main(void) { return 0; }\n' | xcrun clang -arch "$arch" -x c - -o "$stage/wrong-architecture"
before=$(shasum -a 256 "$app/Contents/MacOS/"*)
printf 'int main(void) { __builtin_printf("bloodwaffle 0.0.0\\n"); return 0; }\n' | xcrun clang -x c - -o "$stage/stale"
if BW_BINARY="$stage/stale" sh scripts/mac.sh >"$stage/log" 2>&1; then
  echo "Accepted a stale server" >&2
  exit 1
fi
grep -q "server version" "$stage/log"
test "$before" = "$(shasum -a 256 "$app/Contents/MacOS/"*)"
if BW_BINARY="$stage/wrong-architecture" sh scripts/mac.sh; then
  echo "Accepted a mismatched server" >&2
  exit 1
fi
# Hold a real rebuild before compilation. A competing rebuild must refuse
# the shared directories and terminating the first must preserve the app.
mkdir "$stage/tools"
cat > "$stage/tools/xcrun" <<'STUB'
#!/bin/sh
touch "$TEST_STAGE/started"
for _ in $(seq 1 200); do
  if [ -f "$TEST_STAGE/stop" ]; then exit 1; fi
  sleep 0.1
done
exit 1
STUB
chmod +x "$stage/tools/xcrun"
TEST_STAGE="$stage" PATH="$stage/tools:$PATH" sh scripts/mac.sh >"$stage/first" 2>&1 &
builder=$!
for _ in $(seq 1 50); do
  if [ -f "$stage/started" ]; then break; fi
  kill -0 "$builder"
  sleep 0.1
done
test -f "$stage/started"
if sh scripts/mac.sh >"$stage/second" 2>&1; then
  echo "Concurrent build reached shared staging" >&2
  exit 1
fi
grep -q 'already in progress' "$stage/second"
kill -TERM "$builder"
touch "$stage/stop"
if wait "$builder"; then exit 1; fi
test "$before" = "$(shasum -a 256 "$app/Contents/MacOS/"*)"
codesign --verify --deep --strict "$app"
cp -R "$app" "$stage/incomplete.app"
mv "$stage/incomplete.app/Contents/Resources/Licenses/DisplayLink.txt" "$stage/held-license"
if sh scripts/check-mac-bundle.sh "$stage/incomplete.app" "$(uname -m)" bloodwaffle \
  "$app/Contents/Resources/NOTICE.txt" >"$stage/resources" 2>&1; then
  echo "Accepted an incomplete resource set" >&2
  exit 1
fi
grep -q 'Missing Mac resource Licenses/DisplayLink.txt' "$stage/resources"
if sh scripts/check-mac-bundle.sh "$app" "$(uname -m)" "$stage/stale" \
  "$app/Contents/Resources/NOTICE.txt" >"$stage/mixed" 2>&1; then
  echo "Accepted mixed CLI and app builds" >&2
  exit 1
fi
grep -q 'CLI does not match' "$stage/mixed"
echo "Rejected stale, incomplete and overlapping Mac builds without changing the app"
