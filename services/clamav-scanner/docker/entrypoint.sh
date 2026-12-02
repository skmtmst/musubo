#!/bin/sh
set -eu

MODE="${SCANNER_MODE:-scanner}"

if [ "$MODE" = "updater" ]; then
  exec node /app/dist/updater-cli.js
fi

DB_DIR="${CLAMAV_DB_DIR:-/var/lib/clamav}"
SOCKET_PATH="${CLAMD_SOCKET_PATH:-/var/run/clamav/clamd.sock}"

# 外部ミラーからローカル作業領域へ定義を同期する場合に利用する
if [ -n "${MIRROR_SOURCE_DIR:-}" ] && [ -d "${MIRROR_SOURCE_DIR}" ]; then
  cp -f "${MIRROR_SOURCE_DIR}"/*.c[vl]d "${DB_DIR}/" 2>/dev/null || true
  if [ -f "${MIRROR_SOURCE_DIR}/manifest.json" ]; then
    cp -f "${MIRROR_SOURCE_DIR}/manifest.json" "${DB_DIR}/manifest.json"
  fi
fi

# 定義が存在する場合のみ clamd を起動する（未存在時はサーバー側が 503 で止める）
if ls "${DB_DIR}"/main.c[vl]d >/dev/null 2>&1 && ls "${DB_DIR}"/daily.c[vl]d >/dev/null 2>&1; then
  clamd --config-file=/etc/clamav/clamd.conf
  waited=0
  while [ ! -S "${SOCKET_PATH}" ] && [ "$waited" -lt 30 ]; do
    sleep 1
    waited=$((waited + 1))
  done
fi

exec node /app/dist/index.js
