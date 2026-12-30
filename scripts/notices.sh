#!/bin/sh
# Keep the separate originals for tarball users. Homebrew installs a top-level
# NOTICE.txt with a formula, and the cask takes the app bundle alone.
set -eu
dest=$1
mkdir -p "$dest/notices"
cp LICENSE "$dest/"
cp -R notices/. "$dest/notices/"
# Prefer the selected compiler, including a symlink outside mise. Never
# silently combine its notices with an unrelated installed toolchain.
toolchain=${BLOOD_TOOLCHAIN_DIR:-}
if [ -z "$toolchain" ]; then
  compiler=$(realpath "$(command -v blood)")
  if command -v mise >/dev/null 2>&1 && [ "$compiler" = "$(realpath "$(command -v mise)")" ]; then
    compiler=$(realpath "$(mise which blood)")
  fi
  toolchain=$(dirname "$compiler")
fi
for name in LICENSE THIRD-PARTY-NOTICES.md UNICODE-LICENSE.txt; do
  if [ ! -s "$toolchain/$name" ]; then
    echo "Missing Blood $name. Set BLOOD_TOOLCHAIN_DIR to the compiler distribution directory." >&2
    exit 1
  fi
done
cp "$toolchain/LICENSE" "$dest/notices/Blood-LICENSE"
cp "$toolchain/THIRD-PARTY-NOTICES.md" "$toolchain/UNICODE-LICENSE.txt" \
    web/vendor/LICENSE-xterm web/vendor/LICENSE-fit "$dest/notices/"
export LC_ALL=C
for path in "$dest/LICENSE" "$dest"/notices/*; do
  test -s "$path"
  printf '%s\n' "----- ${path##*/} -----"
  cat "$path"
  printf '\n'
done > "$dest/NOTICE.txt"
