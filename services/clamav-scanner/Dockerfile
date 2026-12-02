FROM node:22-slim AS builder

WORKDIR /build
COPY package.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm install --no-save typescript@5.9.3 @types/node@22.19.15 \
  && ./node_modules/.bin/tsc -p tsconfig.build.json

FROM node:22-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends clamav-daemon clamav-freshclam ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /var/run/clamav /var/lib/clamav /app \
  && chown -R clamav:clamav /var/run/clamav /var/lib/clamav /app

WORKDIR /app
COPY --from=builder /build/package.json ./package.json
COPY --from=builder /build/dist ./dist
COPY docker/clamd.conf /etc/clamav/clamd.conf
COPY docker/freshclam.conf /etc/clamav/freshclam.conf
COPY docker/entrypoint.sh /app/entrypoint.sh

RUN chmod +x /app/entrypoint.sh \
  && chown -R clamav:clamav /app /etc/clamav/clamd.conf /etc/clamav/freshclam.conf

USER clamav

ENV PORT=8080 \
    SCANNER_MODE=scanner \
    CLAMAV_DB_DIR=/var/lib/clamav \
    CLAMD_SOCKET_PATH=/var/run/clamav/clamd.sock \
    MAX_SCAN_BYTES=8388608 \
    SCAN_TIMEOUT_MS=25000 \
    MAX_DEFINITION_AGE_SECONDS=86400

EXPOSE 8080

ENTRYPOINT ["/app/entrypoint.sh"]
