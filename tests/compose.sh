#!/bin/sh
# Only probe the port reported by our disposable server and published by
# its own Compose project. Compose resolves .env and shell overrides itself.
set -eu
script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
compose_file="compose.yaml"
override_file="$script_dir/compose.test-override.yaml"
image_override=
work=
COMPOSE_PROJECT_NAME="bloodwaffle-test-$(date +%s)-$$"
export COMPOSE_PROJECT_NAME
dc() {
  if [ -n "$image_override" ]; then
    docker compose -f "$compose_file" -f "$override_file" -f "$image_override" "$@"
  else
    docker compose -f "$compose_file" -f "$override_file" "$@"
  fi
}
cleanup() {
  if [ -n "$image_override" ]; then
    dc down --volumes >/dev/null 2>&1 || true
  else
    dc down --volumes --rmi local >/dev/null 2>&1 || true
  fi
  if [ -n "$work" ]; then rm -rf "$work"; fi
}
trap cleanup EXIT
if [ -n "${BW_IMAGE:-}" ]; then
  work=$(mktemp -d)
  image_override="$work/image-override.yaml"
  cat > "$image_override" <<EOF
services:
  bloodwaffle:
    image: ${BW_IMAGE}
    pull_policy: never
EOF
  dc config --quiet
  dc up --no-build --detach --wait --wait-timeout 75
else
  dc config --quiet
  dc up --build --detach --wait --wait-timeout 75
fi
port=$(dc exec -T bloodwaffle bloodwaffle status |
  sed -nE '1s|^http://127[.]0[.]0[.]1:([0-9]+) .*|\1|p')
test -n "$port"
if [ "$#" -gt 0 ]; then test "$port" = "$1"; fi
test "$(dc port bloodwaffle "$port")" = "127.0.0.1:$port"
echo "Checking disposable Compose listener 127.0.0.1:$port"
curl --noproxy '*' -fsS "http://127.0.0.1:$port/health" | grep -qx bloodwaffle
if dc logs | grep -q '#owner='; then
  echo "Unexpected owner link in container logs" >&2
  exit 1
fi
dc exec -T bloodwaffle bloodwaffle login | grep -Eq "^http://127[.]0[.]0[.]1:$port/#owner=[a-f0-9]{64}$"
# shellcheck disable=SC2016
dc exec -T bloodwaffle sh -ec '
  test "$(id -u)" = 1000
  test -w /workspace
  test "$(stat -c %u /workspace)" = "$(id -u)"
  test -s "$HOME/.bloodwaffle/site.json"
  test ! -x /usr/bin/node
  for source in /opt/bloodwaffle/LICENSE /opt/bloodwaffle/notices/*; do
    test -s "$source"
    grep -Fqx -- "----- ${source##*/} -----" /opt/bloodwaffle/NOTICE.txt
  done
  test -s /opt/bloodwaffle/notices/Blood-LICENSE
  test -s /opt/bloodwaffle/notices/LICENSE-xterm
  echo ready > /workspace/smoke
'
dc stop
before=$(dc run --rm --no-deps --entrypoint sha256sum bloodwaffle /home/waffle/.bloodwaffle/site.json)
dc up --force-recreate --detach --wait --wait-timeout 75
after=$(dc exec -T bloodwaffle sha256sum /home/waffle/.bloodwaffle/site.json)
test "$after" = "$before"
dc exec -T bloodwaffle grep -qx ready /workspace/smoke
dc exec -T bloodwaffle bloodwaffle status
echo "Compose health, owner login and workspace persistence passed"
