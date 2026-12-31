# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

ARG TARGETARCH
ARG NODE_VERSION=24.24.0
ARG BLOOD_VERSION=0.0.28

RUN env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l \
      sh -ec 'apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl git build-essential clang libclang-rt-dev \
        libcurl4-openssl-dev libssl-dev shellcheck tar xz-utils && \
        rm -rf /var/lib/apt/lists/*'

RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) node_arch=x64; node_sha=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;; \
      arm64) node_arch=arm64; node_sha=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fLsS --retry 3 "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" -o /tmp/node.tar.xz; \
    echo "${node_sha}  /tmp/node.tar.xz" | sha256sum -c -; \
    tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1; \
    rm /tmp/node.tar.xz

RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) blood_arch=x86_64; blood_sha=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b ;; \
      arm64) blood_arch=arm64; blood_sha=657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fLsS --retry 3 "https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-${blood_arch}.tar.gz" -o /tmp/blood.tar.gz; \
    echo "${blood_sha}  /tmp/blood.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/blood; \
    tar -xzf /tmp/blood.tar.gz -C /opt/blood; \
    rm /tmp/blood.tar.gz

ENV PATH=/opt/blood:$PATH
