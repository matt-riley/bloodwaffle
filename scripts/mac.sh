#!/bin/sh
# Build both executables for the same architecture. The server embeds the UI.
set -eu
case "$(uname -m)/${TARGET:-darwin_arm64}" in
  arm64/arm64|arm64/darwin_arm64) ;;
  *) echo "Mac builds require Apple silicon and TARGET=darwin_arm64." >&2; exit 2 ;;
esac
arch=arm64
export TARGET=darwin_arm64 MACOSX_DEPLOYMENT_TARGET=26.0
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
# Snapshot the binary before verification. A concurrent standalone build
# can publish a replacement while Swift is compiling.
stage_server() {
  cp "${BW_BINARY:-bloodwaffle}" "$stage/bloodwaffle"
  lipo "$stage/bloodwaffle" -verify_arch "$arch"
  version=$(cat version.txt)
  digest=$(shasum -a 256 "$stage/bloodwaffle" | cut -d' ' -f1)
  if [ "$("$stage/bloodwaffle" --version)" != "bloodwaffle $version" ]; then
    echo "Wrong server version. Run npm run build:mac for $version." >&2
    exit 1
  fi
  printf '%s\n' "$digest" > "$contents/Resources/BuildInput.sha256"
  cp "$stage/bloodwaffle" "$contents/MacOS/bloodwaffle-server"
}
# Archive the Swift targets and link the macOS slice of the pinned XCFramework.
swift_package() {
  subcommand=$1
  shift
  xcrun swift "$subcommand" --package-path mac/Swift --scratch-path build/ghostty \
    --disable-automatic-resolution "$@"
}
# No dSYM ships, so skip debug info. The native harness passes the same flag,
# which lets the two builds share WaffleCore (tests/native-build.mjs).
swift_build() {
  swift_package build -debug-info-format none -c release --arch "$arch" \
    --product WaffleUI "$@"
}
# The app archive alone cannot satisfy 'import WaffleCore' on a fresh runner.
# Keep just the module and its objects, never SwiftPM's path-dependent build state.
cache_core() {
  core="$BW_SWIFT_CACHE/core/$BW_SWIFT_CACHE_KEY"
  mkdir -p "$core" || return 1
  if [ -f "$products/Modules/WaffleCore.swiftmodule" ]; then
    module="$products/Modules/WaffleCore.swiftmodule"
    set -- "$products"/WaffleCore.build/*.o
  else
    # Swift Build emits a module directory and a single object per target.
    module="$products/WaffleCore.swiftmodule/$arch-apple-macos.swiftmodule"
    set -- "$products/WaffleCore.o"
  fi
  cp "$module" "$core/WaffleCore.swiftmodule" &&
    xcrun libtool -static -o "$core/libWaffleCore.a" "$@" &&
    (cd "$core" && shasum -a 256 WaffleCore.swiftmodule libWaffleCore.a > checksums)
}
products=
if [ -n "${BW_SWIFT_CACHE:-}" ] && [ -f "$BW_SWIFT_CACHE/libWaffleUI.a" ] &&
    [ -d "$BW_SWIFT_CACHE/GhosttyKit_GhosttyTerminal.bundle" ]; then
  products=$BW_SWIFT_CACHE
fi
build_ui() {
  if [ -n "$products" ]; then
    # Always resolve the pinned sources, licences and XCFramework for verification.
    swift_package package resolve
    echo "Reusing compiled WaffleUI"
  else
    swift_build
  fi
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
node scripts/verify-terminal.mjs
if [ -z "$products" ]; then
  products="$(swift_build --show-bin-path)"
  if [ -n "${BW_SWIFT_CACHE:-}" ]; then
    mkdir -p "$BW_SWIFT_CACHE"
    cp "$products/libWaffleUI.a" "$BW_SWIFT_CACHE/"
    ditto "$products/GhosttyKit_GhosttyTerminal.bundle" "$BW_SWIFT_CACHE/GhosttyKit_GhosttyTerminal.bundle"
    if [ -n "${BW_SWIFT_CACHE_KEY:-}" ]; then
      cache_core || echo "WaffleCore export unavailable. The harness will use the source target." >&2
    fi
  fi
fi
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
# Keep the checked-in legacy icon even when Icon Composer is unavailable.
mkdir "$stage/icon"
# Do not let a long-lived asset compiler service inherit the bundle lock.
if sh scripts/compile-icon.sh "$stage/icon" 9>&- && [ -s "$stage/icon/Assets.car" ]; then
  cp "$stage/icon/Assets.car" "$contents/Resources/"
  plutil -insert CFBundleIconName -string Bloodwaffle "$contents/Info.plist"
else
  echo "Using the legacy Bloodwaffle icon." >&2
fi
plutil -lint "$contents/Info.plist"
sh scripts/notices.sh "$stage/legal"
cp mac/Bloodwaffle.icns web/computer.svg "$stage/legal/NOTICE.txt" "$contents/Resources/"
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
