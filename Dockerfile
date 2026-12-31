# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS builder
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git build-essential clang libssl-dev libcurl4-openssl-dev \
 && rm -rf /var/lib/apt/lists/*
RUN set -eu; case "$TARGETARCH" in \
    arm64) arch=arm64; sha=657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce ;; \
    amd64) arch=x86_64; sha=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b ;; \
    *) exit 1 ;; esac; \
    curl -fLsS --retry 3 "https://github.com/anomalyco/blood/releases/download/v0.0.28/blood-0.0.28-linux-$arch.tar.gz" -o /tmp/blood.tar.gz; \
    echo "$sha  /tmp/blood.tar.gz" | sha256sum -c -; \
    mkdir /opt/blood; tar xzf /tmp/blood.tar.gz -C /opt/blood; rm /tmp/blood.tar.gz
ENV PATH=/opt/blood:$PATH
WORKDIR /build
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY package.blood package.lock ./
RUN blood pkg fetch
COPY src ./src
ARG RUN_TESTS=1
RUN --mount=type=cache,target=/root/.cache/blood/objs \
    if [ "$RUN_TESTS" = "1" ]; then blood check && blood test; fi
COPY web ./web
COPY scripts/assets.mjs scripts/build.mjs ./scripts/
RUN --mount=type=cache,target=/root/.cache/blood/objs \
    BLOOD_CPU=generic node scripts/build.mjs
COPY LICENSE ./
COPY notices ./notices
COPY scripts/notices.sh ./scripts/
RUN sh scripts/notices.sh /build/legal
COPY tests ./tests
RUN --network=none \
    if [ "$RUN_TESTS" = "1" ]; then node --test tests/ci-server.mjs tests/sampling.test.mjs; fi

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git ripgrep bash \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -u 1000 -s /bin/bash waffle
ENV HOME=/home/waffle PATH=/opt/bloodwaffle:$PATH
RUN install -d -m 0700 -o waffle -g waffle /workspace /home/waffle/.bloodwaffle
COPY --from=builder /build/bloodwaffle /opt/bloodwaffle/bloodwaffle
COPY --from=builder /build/legal/ /opt/bloodwaffle/
COPY --chmod=755 scripts/image-health.sh /opt/bloodwaffle/image-health
USER waffle
WORKDIR /workspace
EXPOSE 8798
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s --retries=3 CMD ["/opt/bloodwaffle/image-health"]
ENTRYPOINT ["bloodwaffle"]
CMD ["server","--host","0.0.0.0","--no-login-link","--folder","/workspace"]
