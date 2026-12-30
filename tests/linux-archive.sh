#!/bin/sh
# Run only on the matching native builder after packaging, before uploading.
set -eu
case "$TARGET/$(uname -m)" in
  linux_amd64/x86_64) machine='Advanced Micro Devices X86-64' ;;
  linux_arm64/aarch64) machine='AArch64' ;;
  *) echo "Unexpected Linux runner for $TARGET" >&2; exit 1 ;;
esac
export LC_ALL=C
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
tar -xzf "dist/bloodwaffle_$TARGET.tar.gz" -C "$root" bloodwaffle version.txt
cli="$root/bloodwaffle"
test -x "$cli"
readelf -h "$cli" | grep -F "$machine"
readelf --version-info "$cli" > "$root/versions"
for name in GLIBC_ABI_DT_RELR CURL_OPENSSL_4 OPENSSL_3.0.0; do
  grep -F "Name: $name " "$root/versions"
done
test "$("$cli" --version)" = "bloodwaffle $(cat version.txt)"
build_stage() {
  stage=$1
  if [ -n "${BW_ARCHIVE_CACHE_SCOPE:-}" ]; then
    scope="${BW_ARCHIVE_CACHE_SCOPE}-${stage}"
    if [ "${BW_ARCHIVE_CACHE_SAVE:-true}" = "true" ]; then
      docker buildx build \
        --cache-from "type=gha,scope=${scope}" \
        --cache-to "type=gha,mode=max,scope=${scope}" \
        --target "$stage" \
        -f tests/linux-runtime.Dockerfile "$root"
    else
      docker buildx build \
        --cache-from "type=gha,scope=${scope}" \
        --target "$stage" \
        -f tests/linux-runtime.Dockerfile "$root"
    fi
  else
    docker build --target "$stage" -f tests/linux-runtime.Dockerfile "$root"
  fi
}

build_stage baseline &
baseline_pid=$!
build_stage previous &
previous_pid=$!

baseline_status=0
wait "$baseline_pid" || baseline_status=$?
previous_status=0
wait "$previous_pid" || previous_status=$?

if [ "$baseline_status" -ne 0 ] || [ "$previous_status" -ne 0 ]; then
  echo "linux-archive docker build failed: baseline=$baseline_status previous=$previous_status" >&2
  exit 1
fi
