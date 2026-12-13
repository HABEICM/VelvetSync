# Multi-stage ultra-lightweight Docker image for VelvetSync Rust Sync & Auth Server
FROM rust:slim AS builder
WORKDIR /app

# Copy workspace manifests and server crates
COPY Cargo.toml ./
COPY crates/protocol ./crates/protocol
COPY crates/sync-server ./crates/sync-server

# Create a minimal workspace manifest without src-tauri for fast server-only build
RUN printf '[workspace]\nmembers = ["crates/protocol", "crates/sync-server"]\nresolver = "2"\n' > Cargo.toml

RUN cargo build --release -p sync-server

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl python3 ffmpeg \
    && curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod +x /usr/local/bin/yt-dlp \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /app/target/release/sync-server /usr/local/bin/sync-server

ENV PORT=7878
EXPOSE 7878
CMD ["sync-server"]
