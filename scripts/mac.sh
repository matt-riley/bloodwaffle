#!/bin/sh
# Build both executables for the same architecture. The server embeds the UI.
set -eu
node scripts/verify-terminal.mjs --lock-only
mkdir -p build
exec 9>>build/mac-build.lock
lockf -st 0 9 || { echo "A Mac build or package is already in progress in this checkout." >&2; exit 1; }
stage="$(mktemp -d build/bundle.XXXXXX)"
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' HUP INT TERM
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
# Snapshot the binary before verification. A concurrent standalone build
# can publish a replacement while Swift is compiling.
stage_server() {
  cp "${BW_BINARY:-bloodwaffle}" "$stage/bloodwaffle"
  lipo "$stage/bloodwaffle" -verify_arch "$arch"
  version=$(cat version.txt)
  digest=$(shasum -a 256 "$stage/bloodwaffle" | cut -d' ' -f1)
  if [ "$host" = "$arch" ]; then
    if [ "$("$stage/bloodwaffle" --version)" != "bloodwaffle $version" ]; then
      echo "Wrong server version. Run npm run build:mac for $version." >&2
      exit 1
    fi
  elif [ ! -f "build/$TARGET.cli" ] || [ "$(cat "build/$TARGET.cli")" != "$digest $version" ]; then
    echo "Unverified cross-built server version. Run TARGET=$TARGET npm run build:mac." >&2
    exit 1
  fi
  printf '%s\n' "$digest" > "$contents/Resources/BuildInput.sha256"
  cp "$stage/bloodwaffle" "$contents/MacOS/bloodwaffle-server"
}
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
  stage_server
else
  stage_server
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
sh scripts/notices.sh "$stage/legal"
cp mac/Bloodwaffle.icns "$stage/legal/NOTICE.txt" "$contents/Resources/"
codesign --force --sign - --timestamp=none "$contents/MacOS/bloodwaffle-server"
codesign --force --sign - --timestamp=none "$app"
sh scripts/check-mac-bundle.sh "$app" "$arch" "$stage/bloodwaffle" "$stage/legal/NOTICE.txt"
if [ -L "$dest" ] || { [ -e "$dest" ] && [ "$(plutil -extract CFBundleIdentifier raw "$dest/Contents/Info.plist")" != me.mattriley.bloodwaffle ]; }; then
  echo "Refusing to replace an unexpected app at $dest" >&2
  exit 1
fi
xcrun clang -Wall -Wextra -Werror scripts/install-mac.c -o "$stage/install"
"$stage/install" "$app" "$dest"
echo "Built $dest"
