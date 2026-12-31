FROM node:22-alpine AS web-builder
WORKDIR /web
COPY web/ ./
RUN if [ -f package.json ]; then \
      if [ -f package-lock.json ]; then npm ci; else npm install; fi && npm run build; \
    else \
      mkdir -p dist && cp -r * dist/ 2>/dev/null || true; \
    fi

FROM rust:1-slim-bookworm AS rust-builder
RUN apt-get update && apt-get install -y --no-install-recommends \
    musl-tools build-essential cmake pkg-config ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN rustup target add x86_64-unknown-linux-musl
WORKDIR /build
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
ENV CC_x86_64_unknown_linux_musl=musl-gcc
RUN cargo build --release --target x86_64-unknown-linux-musl

FROM scratch
WORKDIR /app
COPY --from=rust-builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=rust-builder /build/target/x86_64-unknown-linux-musl/release/barrier-zero /app/barrier-zero
COPY --from=web-builder /web/dist /app/web/dist
USER 65532:65532
ENV PORT=8080
ENV STATIC_DIR=/app/web/dist
EXPOSE 8080
ENTRYPOINT ["/app/barrier-zero"]
