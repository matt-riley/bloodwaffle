#!/bin/sh
# Print only a DEVELOPER_DIR on stdout. Never switch the host's global Xcode.
set -eu
if [ "$#" -eq 0 ]; then
  set -- "${DEVELOPER_DIR:-}" /Applications/Xcode_26.3.app/Contents/Developer \
    "$(xcode-select -p 2>/dev/null || true)" /Applications/Xcode.app/Contents/Developer \
    /Applications/Xcode_26*.app/Contents/Developer /Applications/Xcode_27*.app/Contents/Developer
fi
for developer in "$@"; do
  [ -d "$developer" ] || continue
  export DEVELOPER_DIR="$developer"
  version=$(xcodebuild -version 2>/dev/null) || continue
  case "$version" in
    "Xcode 26."*|"Xcode 27."*) ;;
    *) continue ;;
  esac
  compiler=$(xcrun swiftc --version 2>/dev/null) || continue
  minor=$(printf '%s\n' "$compiler" | sed -n 's/.*Swift version 6\.\([0-9][0-9]*\).*/\1/p')
  if [ -n "$minor" ] && [ "$minor" -ge 2 ]; then
    printf '%s\n' "$version" "$compiler" >&2
    printf '%s\n' "$developer"
    exit 0
  fi
done
echo 'Use Xcode 26 or 27 with Swift 6.2 or newer in the Swift 6 series. Set DEVELOPER_DIR to its Contents/Developer directory.' >&2
exit 1
