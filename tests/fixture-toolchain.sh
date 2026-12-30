#!/bin/sh
# Resolve all three tools in the checkout. The Node and npm shims can also
# rebuild PATH and drop the project-selected compiler outside this directory.
set -eu
dirs=
for tool in blood node npm; do
  if [ "$tool" = blood ] && [ -n "${BLOOD_TOOLCHAIN_DIR:-}" ] && [ -x "$BLOOD_TOOLCHAIN_DIR/blood" ]; then
    selected=$BLOOD_TOOLCHAIN_DIR/blood
  else
    selected=$(command -v "$tool") || { echo "Add $tool to PATH." >&2; exit 1; }
  fi
  if command -v mise >/dev/null 2>&1 && [ "$(realpath "$selected")" = "$(realpath "$(command -v mise)")" ]; then
    selected=$(mise which "$tool")
  fi
  test -x "$selected"
  # Keep the executable name intact, including npm's symlink to npm-cli.js.
  dir=$(realpath "$(dirname "$selected")")
  dirs="$dirs$dir:"
done
printf '%s\n' "$dirs$PATH"
