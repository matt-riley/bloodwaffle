#!/bin/sh
# Keep the separate originals for tarball users. Homebrew installs a top-level
# NOTICE.txt with a formula, and the cask takes the app bundle alone.
set -eu
dest=$1
mkdir -p "$dest/notices"
cp LICENSE "$dest/"
cp -R notices/. "$dest/notices/"
toolchain="$(dirname "$(command -v blood)")"
if [ ! -f "$toolchain/UNICODE-LICENSE.txt" ]; then
  toolchain="$(dirname "$(mise which blood)")"
fi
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
