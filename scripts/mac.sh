#!/bin/sh
# Build both executables for the same architecture. The server embeds the UI.
set -eu
node scripts/verify-terminal.mjs --lock-only
mkdir -p build
stage="$(mktemp -d build/bundle.XXXXXX)"
trap 'rm -rf "$stage"' EXIT
dest=build/Bloodwaffle.app
app="$stage/Bloodwaffle.app"
contents="$app/Contents"
mkdir -p mac/build "$contents/MacOS" "$contents/Resources"
export SDKROOT
SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
mode=${1:-}
set -- --release
host="$(uname -m)"
case "${TARGET:-$host}" in
  x86_64|darwin_amd64)
    arch=x86_64
    export TARGET=darwin_amd64
    set -- "$@" --target x86_64-apple-darwin --lto full ;;
  arm64|darwin_arm64)
    arch=arm64
    export TARGET=darwin_arm64
    if [ "$host" != arm64 ]; then set -- "$@" --target aarch64-apple-darwin; fi ;;
  *) echo "Choose darwin_arm64 or darwin_amd64 for TARGET." >&2; exit 2 ;;
esac
# Archive the Swift targets and link the macOS slice of the pinned XCFramework.
build_ui() {
  xcrun swift build --package-path mac/Swift --scratch-path build/ghostty \
    --disable-automatic-resolution -c release --arch "$arch" --product WaffleUI "$@"
}
# The CLI embeds the web assets independently of the Swift build. Wait for
# both compilers to succeed before staging anything from either one.
if [ "$mode" = --build-cli ]; then
  build_ui &
  ui_pid=$!
  cli_status=0
  npm run build || cli_status=$?
  wait "$ui_pid"
  if [ "$cli_status" -ne 0 ]; then exit "$cli_status"; fi
else
  build_ui
fi
products="$(build_ui --show-bin-path)"
node scripts/verify-terminal.mjs
ghostty=build/ghostty/artifacts/libghostty-spm/libghostty/GhosttyKit.xcframework/macos-arm64_x86_64
cp "$products/libWaffleUI.a" mac/build/libWaffleUI.a
install -m 644 "$ghostty/libghostty.a" mac/build/libghostty.a
for archive in mac/build/libWaffleUI.a mac/build/libghostty.a; do
  lipo "$archive" -verify_arch "$arch"
done
ditto "$ghostty/Headers/Licenses" "$contents/Resources/Licenses"
install -m 644 build/ghostty/checkouts/DisplayLink/LICENSE "$contents/Resources/Licenses/DisplayLink.txt"
ditto "$products/GhosttyKit_GhosttyTerminal.bundle" "$contents/Resources/GhosttyKit_GhosttyTerminal.bundle"
# The Blood linker drives clang, which needs Swift's back-deployment archives.
swift_lib="$(dirname "$(xcrun --find swiftc)")/../lib/swift/macosx"
(cd mac && LIBRARY_PATH="$swift_lib${LIBRARY_PATH:+:$LIBRARY_PATH}" blood build "$@" -o "../$contents/MacOS/Bloodwaffle")
cp mac/Info.plist "$contents/Info.plist"
plutil -lint "$contents/Info.plist"
for key in CFBundleShortVersionString CFBundleVersion; do
  test "$(plutil -extract "$key" raw "$contents/Info.plist")" = "$(cat version.txt)"
done
sh scripts/notices.sh "$stage/legal"
cp mac/Bloodwaffle.icns "$stage/legal/NOTICE.txt" "$contents/Resources/"
cp "${BW_BINARY:-bloodwaffle}" "$contents/MacOS/bloodwaffle-server"
for binary in "$contents/MacOS/"*; do
  lipo "$binary" -verify_arch "$arch"
done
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
