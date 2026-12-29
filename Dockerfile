FROM node:24-bookworm-slim AS node
FROM rust:1.99.1-bookworm
COPY --from=node /usr/local/ /usr/local/

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    pkg-config \
    libssl-dev \
    libgtk-3-dev \
    libxdo-dev \
    libsoup-3.0-dev \
    libwebkit2gtk-4.1-dev \
    libayatana-appindicator3-dev \
    librsvg2-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /web

ENV DATABASE_URL=sqlite:/web/geocode_web.sqlite
ENV CREATEDATABASE_PATH=/web/geocode_web.sqlite
ENV VITE_IP_ADDRESS=
ENV VITE_ASSET_PATH=/assets/

COPY . .

# コンテナ内の新規 dist に集約する。PC版の型検査より先に共有TSの依存を準備する。
RUN npm ci --prefix src_frontend/template-scripts \
    && bash src_frontend/scripts/frontends-builder.sh

RUN rustc --version && cargo --version && node --version && npm --version

RUN cargo install sqlx-cli --version 0.9.1 --locked --no-default-features --features sqlite

RUN sqlx database create

RUN sqlx migrate run

RUN cargo sqlx prepare

# Docker は開発用の Linux バイナリだけを生成する。.deb は Ubuntu で別途作成する。
RUN cargo build --locked --release

CMD ["/bin/sh"]
