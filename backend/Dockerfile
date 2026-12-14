# Build
FROM rust:1-slim AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

# Execução
FROM debian:bookworm-slim
RUN mkdir -p /data
COPY --from=build /app/target/release/diario-de-bordo /usr/local/bin/diario-de-bordo
ENV DATABASE_PATH=/data/diario.db \
    PORT=8080 \
    STATIC_DIR=""
EXPOSE 8080
VOLUME ["/data"]
CMD ["diario-de-bordo"]
