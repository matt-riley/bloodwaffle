#!/bin/sh
# Stage just the deliverables and notices, independent of other local builds.
set -eu
case "${TARGET:-}" in
  linux_amd64|linux_arm64|darwin_amd64|darwin_arm64) ;;
  *) echo "Set TARGET to the release platform." >&2; exit 1 ;;
esac
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cp "${BW_BINARY:-bloodwaffle}" "$stage/bloodwaffle"
cp -R docs "$stage/"
cp README.md version.txt "$stage/"
sh scripts/notices.sh "$stage"
# A draft retry checks out the exact tag commit from a workflow running on main.
git rev-parse HEAD > "$stage/COMMIT"
set -- bloodwaffle COMMIT version.txt LICENSE NOTICE.txt README.md docs notices
case "$TARGET" in
  darwin_*)
    arch=arm64
    if [ "$TARGET" = darwin_amd64 ]; then arch=x86_64; fi
    for binary in "$stage/bloodwaffle" build/Bloodwaffle.app/Contents/MacOS/*; do
      lipo "$binary" -verify_arch "$arch"
    done
    cmp "$stage/NOTICE.txt" build/Bloodwaffle.app/Contents/Resources/NOTICE.txt
    cp -R build/Bloodwaffle.app "$stage/"
    codesign --verify --strict --deep "$stage/Bloodwaffle.app"
    set -- "$@" Bloodwaffle.app
    ;;
esac
mkdir -p dist
COPYFILE_DISABLE=1 tar -czf "dist/bloodwaffle_$TARGET.tar.gz" -C "$stage" "$@"
