#!/bin/sh
# Run from a full checkout after npm ci, blood pkg fetch and npm run build.
set -eu
PATH=$(sh tests/fixture-toolchain.sh)
export PATH
root=$PWD
stage=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/bloodwaffle-upgrade.XXXXXX")
trap 'rm -rf "$stage"' EXIT

rehearse() {
  version=$1
  revision=$2
  source_dir="$stage/$version"
  mkdir "$source_dir"
  git archive "$revision" -- src scripts package.blood package.lock package.json package-lock.json web > "$stage/source.tar"
  tar -xf "$stage/source.tar" -C "$source_dir"
  (
    cd "$source_dir"
    npm ci --ignore-scripts --no-audit --no-fund
    blood pkg fetch
    npm run build
  )
  previous="$source_dir/bloodwaffle"
  test "$("$previous" --version)" = "bloodwaffle $version"
  echo "Testing recovery from v$version"
  BW_OLD_BINARY="$previous" BW_BINARY="$root/bloodwaffle" node --test tests/upgrade.mjs
}

rehearse 0.1.5 bd8df1e3c4b645f837320a6dc1891bef0d5ce66a
rehearse 0.1.6 5d204d73e00189eae75249f25e06cd8226cccf36
