FROM node:22-alpine AS web-builder
WORKDIR /web
COPY web/ ./
RUN if [ -f package.json ]; then npm ci && npm run build; else mkdir -p dist && cp -r * dist/ 2>/dev/null || true; fi

FROM rust:1-alpine AS rust-builder
RUN apk add --no-cache musl-dev ca-certificates
WORKDIR /build
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
ENV RUSTFLAGS="-C target-feature=+crt-static"
RUN cargo build --release

FROM scratch
COPY --from=rust-builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=rust-builder /build/target/release/barrier-zero /app/barrier-zero
COPY --from=web-builder /web/dist /app/web/dist
USER 65532:65532
ENV PORT=8080
ENV STATIC_DIR=/app/web/dist
EXPOSE 8080
ENTRYPOINT ["/app/barrier-zero"]
