#!/bin/sh
# Run from a full checkout after npm ci, blood pkg fetch and npm run build.
set -eu
PATH=$(sh tests/fixture-toolchain.sh)
export PATH
root=$PWD
stage=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/bloodwaffle-upgrade.XXXXXX")
trap 'rm -rf "$stage"' EXIT

# Local rehearsals rebuild in the disposable stage unless explicitly opted in.
cache=${BW_UPGRADE_CACHE:-"$stage/bin"}
mkdir -p "$cache"

rehearse() {
  version=$1
  revision=$2
  previous="$cache/bloodwaffle-$revision"
  if [ ! -x "$previous" ]; then
    source_dir="$stage/$version"
    mkdir "$source_dir"
    if ! git cat-file -e "$revision^{commit}" 2>/dev/null; then
      git fetch --no-tags --depth=1 origin "$revision"
    fi
    git archive "$revision" -- src scripts package.blood package.lock package.json package-lock.json web > "$stage/source.tar"
    tar -xf "$stage/source.tar" -C "$source_dir"
    (
      cd "$source_dir"
      # Both pinned releases predate the minimum pin for automatic selection in Blood 0.0.28.
      export BLOOD_TOOLCHAIN=0.0.23 BLOOD_TOOLCHAIN_AUTO=1
      npm ci --ignore-scripts --no-audit --no-fund
      blood pkg fetch
      npm run build
    )
    mv "$source_dir/bloodwaffle" "$previous"
  fi
  test "$("$previous" --version)" = "bloodwaffle $version"
  echo "Testing recovery from v$version"
  BW_OLD_BINARY="$previous" BW_BINARY="$root/bloodwaffle" node --test tests/upgrade.mjs
}

rehearse 0.1.5 bd8df1e3c4b645f837320a6dc1891bef0d5ce66a
rehearse 0.1.6 5d204d73e00189eae75249f25e06cd8226cccf36
