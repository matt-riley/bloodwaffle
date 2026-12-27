#!/bin/sh
# Build both executables for the same architecture. The server embeds the UI.
set -eu
app=build/Bloodwaffle.app
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
set -- --release
if [ "${TARGET:-}" = darwin_amd64 ]; then
  set -- "$@" --target x86_64-apple-darwin --lto full
fi
(cd mac && blood build "$@" -o ../build/desktop)
cp mac/Info.plist "$contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$(cat version.txt)" "$contents/Info.plist"
plutil -replace CFBundleVersion -string "$(cat version.txt)" "$contents/Info.plist"
plutil -lint "$contents/Info.plist"
cp mac/Bloodwaffle.icns "$contents/Resources/"
cp build/desktop "$contents/MacOS/Bloodwaffle"
cp "${BW_BINARY:-bloodwaffle}" "$contents/MacOS/bloodwaffle-server"
codesign --force --sign - --timestamp=none "$contents/MacOS/bloodwaffle-server"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict --deep "$app"
echo "Built $app"
