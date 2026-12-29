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
if BW_BINARY="$stage/wrong-architecture" sh scripts/mac.sh; then
  echo "Accepted a mismatched server" >&2
  exit 1
fi
test "$before" = "$(shasum -a 256 "$app/Contents/MacOS/"*)"
codesign --verify --deep --strict "$app"
