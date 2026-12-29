# Release smoke tests use the extracted binary on each native architecture.
FROM ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f AS previous
RUN apt-get update && apt-get install -y --no-install-recommends libcurl4 libssl3 bash
COPY bloodwaffle /usr/local/bin/
USER nobody
RUN --network=none if bloodwaffle --version >/tmp/out 2>&1; then cat /tmp/out; exit 1; fi && grep -F 'GLIBC_ABI_DT_RELR' /tmp/out

FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS baseline
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libcurl4t64 libssl3t64 bash
COPY bloodwaffle /usr/local/bin/
COPY version.txt /
USER nobody
RUN --network=none test "$(bloodwaffle --version)" = "bloodwaffle $(cat /version.txt)"
