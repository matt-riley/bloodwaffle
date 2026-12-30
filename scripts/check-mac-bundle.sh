#!/bin/sh
set -eu
contents=$1/Contents
resources=$contents/Resources
arch=$2
cli=$3
notice=$4
test "$(plutil -extract LSMinimumSystemVersion raw "$contents/Info.plist")" = 26.0
for key in CFBundleShortVersionString CFBundleVersion; do
  test "$(plutil -extract "$key" raw "$contents/Info.plist")" = "$(cat version.txt)"
done
for binary in "$cli" "$contents/MacOS/Bloodwaffle" "$contents/MacOS/bloodwaffle-server"; do
  if [ "$(lipo -archs "$binary")" != "$arch" ] ||
     [ "$(xcrun vtool -show-build "$binary" | awk '$1 == "minos" {print $2}')" != 26.0 ]; then
    echo "Expected a $arch binary targeting macOS 26.0 at $binary" >&2
    exit 1
  fi
done
if [ "$(shasum -a 256 "$cli" | cut -d' ' -f1)" != "$(cat "$resources/BuildInput.sha256")" ]; then
  echo "CLI does not match the bundle. Run npm run build:mac." >&2
  exit 1
fi
cmp "$notice" "$resources/NOTICE.txt"
cmp mac/Bloodwaffle.icns "$resources/Bloodwaffle.icns"
bundle=GhosttyKit_GhosttyTerminal.bundle
metadata=$bundle/Contents/Info.plist
data=$bundle/Contents/Resources
if [ -e "$resources/$bundle/Info.plist" ]; then
  if [ -e "$resources/$metadata" ]; then
    echo "Ambiguous terminal bundle metadata." >&2
    exit 1
  fi
  metadata=$bundle/Info.plist
  data=$bundle
fi
for path in Licenses/manifest.json Licenses/DisplayLink.txt Licenses/ghostty/LICENSE \
  Licenses/libghostty-spm/LICENSE Licenses/ghostty/source.patch \
  "$metadata" "$data/Ghostty/shell-integration/bash/ghostty.bash" \
  "$data/terminfo/78/xterm-ghostty" "$data/en.lproj/Localizable.strings"; do
  if [ ! -s "$resources/$path" ]; then
    echo "Missing Mac resource $path. Run npm run build:mac." >&2
    exit 1
  fi
done
codesign --verify --strict --deep "$1"
