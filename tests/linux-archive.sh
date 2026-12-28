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
for stage in baseline previous; do
  docker build --target "$stage" -f tests/linux-runtime.Dockerfile "$root"
done
