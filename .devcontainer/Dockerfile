# Keep both stages on the same Debian release. Trixie ships Git with
# --no-lazy-fetch, required for offline verification of release sources.
FROM node:22.24.0-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS node
FROM rust:1.100.1-slim-trixie@sha256:bdf548b9314415469f081d13981d641e7720fb716ca288af2006993cdf8fd819

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential ca-certificates curl file gh git libatomic1 openssh-client pkg-config procps python3 \
        libayatana-appindicator3-dev libgtk-3-dev librsvg2-dev libssl-dev libwebkit2gtk-4.1-dev \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && rustup component add rustfmt clippy \
    && useradd --create-home --uid 1000 --shell /bin/bash vscode

# Keep the image's rustup proxies on PATH, but write caches as the workspace user.
ENV CARGO_HOME=/home/vscode/.cargo
USER vscode
RUN node --version && npm --version && cargo --version && cargo fmt --version && cargo clippy --version \
    && git --no-lazy-fetch --version && gh --version \
    && pkg-config --modversion gtk+-3.0 webkit2gtk-4.1 ayatana-appindicator3-0.1 librsvg-2.0
