#!/bin/sh
# Build both executables for the same architecture. The server embeds the UI.
set -eu
mkdir -p build
stage="$(mktemp -d build/bundle.XXXXXX)"
trap 'rm -rf "$stage"' EXIT
dest=build/Bloodwaffle.app
app="$stage/Bloodwaffle.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
set -- --release
if [ "${TARGET:-}" = darwin_amd64 ]; then
  set -- "$@" --target x86_64-apple-darwin --lto full
fi
(cd mac && blood build "$@" -o "../$contents/MacOS/Bloodwaffle")
cp mac/Info.plist "$contents/Info.plist"
plutil -lint "$contents/Info.plist"
for key in CFBundleShortVersionString CFBundleVersion; do
  test "$(plutil -extract "$key" raw "$contents/Info.plist")" = "$(cat version.txt)"
done
sh scripts/notices.sh "$stage/legal"
cp mac/Bloodwaffle.icns "$stage/legal/NOTICE.txt" "$contents/Resources/"
cp "${BW_BINARY:-bloodwaffle}" "$contents/MacOS/bloodwaffle-server"
codesign --force --sign - --timestamp=none "$contents/MacOS/bloodwaffle-server"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict --deep "$app"
# Replace the generated bundle only after a clean build passes verification.
if [ -e "$dest" ] || [ -L "$dest" ]; then mv "$dest" "$stage/previous"; fi
if ! mv "$app" "$dest"; then
  if [ -e "$stage/previous" ] || [ -L "$stage/previous" ]; then mv "$stage/previous" "$dest"; fi
  exit 1
fi
echo "Built $dest"
