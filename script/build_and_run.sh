#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:-run}"
app="$PWD/build/Bloodwaffle.app"
binary="$app/Contents/MacOS/Bloodwaffle"
case "$mode" in
  run|--verify|--debug|--logs|--telemetry) ;;
  *) echo "usage: $0 [run|--verify|--debug|--logs|--telemetry]" >&2; exit 2 ;;
esac
# Never terminate an installed copy, another worktree, or a standalone server.
running() {
  ps -ax -o comm= | awk -v exe="$binary" '$0 == exe { found = 1 } END { exit !found }'
}
if running; then
  echo "Quit the running copy in $app before rebuilding." >&2
  exit 1
fi
# Keep development state out of the installation and the checked-out project.
workspace=$(printf '%s' "$PWD" | shasum -a 256 | cut -c1-16)
dev="$HOME/Library/Application Support/Bloodwaffle Development/$workspace"
export BLOODWAFFLE_DIR="${BLOODWAFFLE_DIR:-$dev/data}"
export BLOODWAFFLE_FOLDER="${BLOODWAFFLE_FOLDER:-$dev/project}"
export BLOODWAFFLE_PORT="${BLOODWAFFLE_PORT:-18798}"
if command -v mise >/dev/null; then
  mise exec -- npm run build:mac
else
  npm run build:mac
fi
if [ "$mode" = --debug ]; then exec lldb -- "$binary"; fi
args=()
for key in BLOODWAFFLE_DIR BLOODWAFFLE_FOLDER BLOODWAFFLE_PORT; do
  if [[ -n "${!key:-}" ]]; then args+=(--env "$key=${!key}"); fi
done
open -n "${args[@]+"${args[@]}"}" "$app"
case "$mode" in
  --verify)
    sleep 2
    running
    echo "Running $app" ;;
  --logs) /usr/bin/log stream --info --style compact --predicate 'process == "Bloodwaffle"' ;;
  --telemetry) /usr/bin/log stream --info --style compact --predicate 'subsystem == "me.mattriley.bloodwaffle"' ;;
esac
