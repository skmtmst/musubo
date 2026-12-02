#!/bin/sh
set -eu

MODE="${SCANNER_MODE:-scanner}"

if [ "$MODE" = "updater" ]; then
  exec node /app/dist/updater-cli.js
fi

DB_DIR="${CLAMAV_DB_DIR:-/var/lib/clamav}"
SOCKET_PATH="${CLAMD_SOCKET_PATH:-/var/run/clamav/clamd.sock}"

# 起動前にミラー同期と bundleId canary 署名を準備する
node /app/dist/prepare-defs-cli.js || true

# main / daily / bytecode の 3 点がそろっている場合のみ clamd を起動する
CLAMD_PID=""
cleanup() {
  if [ -n "${CLAMD_PID}" ] && kill -0 "${CLAMD_PID}" 2>/dev/null; then
    kill "${CLAMD_PID}" 2>/dev/null || true
  fi
}
trap cleanup TERM INT

if ls "${DB_DIR}"/main.c[vl]d >/dev/null 2>&1 \
  && ls "${DB_DIR}"/daily.c[vl]d >/dev/null 2>&1 \
  && ls "${DB_DIR}"/bytecode.c[vl]d >/dev/null 2>&1; then
  clamd --config-file=/etc/clamav/clamd.conf >&2 &
  CLAMD_PID="$!"
  waited=0
  while [ ! -S "${SOCKET_PATH}" ] && [ "$waited" -lt 60 ]; do
    if ! kill -0 "${CLAMD_PID}" 2>/dev/null; then
      break
    fi
    sleep 1
    waited=$((waited + 1))
  done
fi

node /app/dist/index.js &
NODE_PID="$!"
wait "${NODE_PID}"
STATUS=$?
cleanup
exit "${STATUS}"
