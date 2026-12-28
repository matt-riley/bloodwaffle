#!/bin/sh
# Use unique disposable volumes and the normal loopback mapping. Requires
# a free loopback port. Never target a developer's volumes.
port=${BLOODWAFFLE_PORT:-8798}
set -eu
COMPOSE_PROJECT_NAME="bloodwaffle-test-$(date +%s)-$$"
export COMPOSE_PROJECT_NAME
trap 'docker compose down --volumes --rmi local' EXIT
docker compose config --quiet
docker compose up --build --detach --wait --wait-timeout 75
curl -fsS "http://127.0.0.1:$port/health" | grep -qx bloodwaffle
if docker compose logs | grep -q '#owner='; then
  echo "Unexpected owner link in container logs" >&2
  exit 1
fi
docker compose exec -T bloodwaffle bloodwaffle login | grep -Eq "^http://127[.]0[.]0[.]1:$port/#owner=[a-f0-9]{64}$"
docker compose exec -T bloodwaffle sh -ec '
  test "$(id -u)" != 0
  test -s "$HOME/.bloodwaffle/site.json"
  test ! -x /usr/bin/node
  echo ready > /workspace/smoke
'
docker compose stop
before=$(docker compose run --rm --no-deps --entrypoint sha256sum bloodwaffle /home/waffle/.bloodwaffle/site.json)
docker compose up --force-recreate --detach --wait --wait-timeout 75
after=$(docker compose exec -T bloodwaffle sha256sum /home/waffle/.bloodwaffle/site.json)
test "$after" = "$before"
docker compose exec -T bloodwaffle grep -qx ready /workspace/smoke
docker compose exec -T bloodwaffle bloodwaffle status
echo "Compose health, owner login and workspace persistence passed"
