#!/bin/sh
# Use a private bridge and only the container IDs allocated by this run.
set -eu
root=$(mktemp -d)
name="bw-image-$(basename "$root" | tr '[:upper:]' '[:lower:]')"
network=
tag=
# shellcheck disable=SC2317,SC2329
cleanup() {
  for file in "$root"/cid-*; do
    if [ -s "$file" ]; then docker rm -f "$(cat "$file")" >/dev/null; fi
  done
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null; fi
  if [ -n "$tag" ]; then docker image rm "$tag" >/dev/null; fi
  rm -rf "$root"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
if [ "$#" -gt 0 ]; then
  image=$1
else
  docker build -t "$name" .
  image=$name
  tag=$name
fi
# Internal-only bridges suppress published ports. Use a disposable bridge
# with inter-container traffic and address masquerading disabled instead.
network=$(docker network create --driver bridge \
  --opt com.docker.network.bridge.enable_icc=false \
  --opt com.docker.network.bridge.enable_ip_masquerade=false "$name")

check_health() {
  for _ in $(seq 1 45); do
    state=$(docker inspect -f '{{.State.Status}}:{{.State.Health.Status}}' "$cid")
    case "$state" in
      running:healthy) break ;;
      running:starting) sleep 1 ;;
      *) echo "Image on $port reached $state" >&2; return 1 ;;
    esac
  done
  test "$state" = running:healthy
  docker exec "$cid" bloodwaffle status | grep -Fq "http://127.0.0.1:$port (pid "
  test "$(docker port "$cid" "$port/tcp")" = "127.0.0.1:$port"
  curl --noproxy '*' -fsS --max-time 4 "http://127.0.0.1:$port/health" | grep -qx bloodwaffle
}

exercise() {
  port=$1
  shift
  docker run --detach --init --network "$network" --cap-drop ALL \
    --security-opt no-new-privileges:true --cidfile "$root/cid-$port" \
    --health-interval 1s --health-start-period 2s --health-retries 3 \
    --publish "127.0.0.1:$port:$port" "$image" "$@" >/dev/null
  cid=$(cat "$root/cid-$port")
  check_health
  docker exec "$cid" sh -ec '
    test "$(id -u)" = 1000
    test -s "$HOME/.bloodwaffle/site.json"
    test ! -x /usr/bin/node
    echo saved > /workspace/fixture
  '
  before=$(docker exec "$cid" sha256sum /home/waffle/.bloodwaffle/site.json)
  docker restart "$cid" >/dev/null
  check_health
  test "$before" = "$(docker exec "$cid" sha256sum /home/waffle/.bloodwaffle/site.json)"
  docker exec "$cid" grep -qx saved /workspace/fixture
  echo "Image listener, health and restart passed on loopback port $port"
}

exercise 8798 &
pid1=$!
exercise 18797 server --host 0.0.0.0 --no-login-link --folder /workspace --port 18797 &
pid2=$!
status=0
wait "$pid1" || status=1
wait "$pid2" || status=1
exit "$status"
