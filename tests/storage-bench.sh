#!/bin/sh
# Run from a full checkout with the pinned Blood toolchain and Node.
set -eu
PATH=$(sh tests/fixture-toolchain.sh)
export PATH
root=$PWD
BW_BASELINE=5d204d73e00189eae75249f25e06cd8226cccf36
BW_CANDIDATE=$(git rev-parse HEAD)
BW_STAGE=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/bloodwaffle-storage.XXXXXX")
trap 'rm -rf "$BW_STAGE"' EXIT
export BW_STAGE BW_BASELINE BW_CANDIDATE
mkdir -p build

build_fixture() {
  output="$BW_STAGE/$1"
  mkdir "$output"
  git archive "$2" -- src scripts package.blood package.lock package.json package-lock.json web > "$BW_STAGE/source.tar"
  tar -xf "$BW_STAGE/source.tar" -C "$output"
  (
    cd "$output"
    # Only the pinned v0.1.6 baseline needs the historical compiler.
    if [ "$2" = "$BW_BASELINE" ]; then
      export BLOOD_TOOLCHAIN=0.0.23 BLOOD_TOOLCHAIN_AUTO=1
    fi
    npm ci --ignore-scripts --no-audit --no-fund
    blood pkg fetch
    # The HTTP workload always uses the unmodified release build.
    npm run build
    # A separate, non-shipping executable measures individual phases.
    sed '/^pub fn main()/,$d' src/main.blood > "$BW_STAGE/main.blood"
    mv "$BW_STAGE/main.blood" src/main.blood
    cp "$root/tests/storage-probe.blood" src/
    blood build --release -o "$output/probe"
  )
}

if [ "$(uname -s)" = Darwin ]; then
  BW_MEMORY="$BW_STAGE/storage-memory"
  export BW_MEMORY
  clang -Wall -Wextra -Werror tests/storage-memory.c -o "$BW_MEMORY"
fi
build_fixture baseline "$BW_BASELINE"
build_fixture candidate "$BW_CANDIDATE"
node tests/storage-bench.mjs
node tests/storage-bench-report.mjs
