#!/bin/sh
# Stage just the deliverables and notices, independent of other local builds.
set -eu
case "${TARGET:-}" in
  linux_amd64|linux_arm64|darwin_amd64|darwin_arm64) ;;
  *) echo "Set TARGET to the release platform." >&2; exit 1 ;;
esac
case "$TARGET" in
  darwin_*)
    exec 9>>build/mac-build.lock
    lockf -st 0 9 || { echo "A Mac build or package is already in progress in this checkout." >&2; exit 1; }
    ;;
esac
mkdir -p dist
stage="$(mktemp -d dist/package.XXXXXX)"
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
    cp -R build/Bloodwaffle.app "$stage/"
    sh scripts/check-mac-bundle.sh "$stage/Bloodwaffle.app" "$arch" "$stage/bloodwaffle" "$stage/NOTICE.txt"
    set -- "$@" Bloodwaffle.app
    ;;
esac
COPYFILE_DISABLE=1 tar -czf "$stage/archive.tar.gz" -C "$stage" "$@"
mv "$stage/archive.tar.gz" "dist/bloodwaffle_$TARGET.tar.gz"
