# syntax=docker/dockerfile:1
FROM rust:1.94-slim-bookworm AS rust-engine
WORKDIR /source/rust
COPY rust/ ./
RUN cargo build --locked --release -p playmat-solving-engine

FROM node:22-bookworm-slim
WORKDIR /opt/playtesting
COPY ops/playtesting/product/package*.json ./product/
RUN npm ci --omit=dev --prefix product
COPY ops/playtesting/product/ ./product/
COPY Mage.Web.Client/src/core/decks/archetypes/ ./product/archetypes/
COPY ops/playtesting/bot-worker/ ./bot-worker/
COPY --from=rust-engine /source/rust/target/release/solving-engine /usr/local/bin/solving-engine
ARG PLAYMAT_COMMIT
RUN mkdir -p /opt/xmage \
    && printf '%s\n' "${PLAYMAT_COMMIT:-unknown}" > /opt/xmage/.commit
USER node
CMD ["node", "bot-worker/main.mjs"]
