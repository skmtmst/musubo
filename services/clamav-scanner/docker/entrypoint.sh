#!/bin/sh
set -eu

MODE="${SCANNER_MODE:-scanner}"

if [ "$MODE" = "updater" ]; then
  exec node /app/dist/updater-cli.js
fi

DB_DIR="${CLAMAV_DB_DIR:-/var/lib/clamav}"
SOCKET_PATH="${CLAMD_SOCKET_PATH:-/var/run/clamav/clamd.sock}"
CLAMD_CONFIG_PATH="${CLAMD_CONFIG_PATH:-/etc/clamav/clamd.conf}"
CLAMD_AUTO_START="${CLAMD_AUTO_START:-1}"
export CLAMD_CONFIG_PATH CLAMD_AUTO_START

# 起動前にミラー同期と bundleId canary 署名を準備する
node /app/dist/prepare-defs-cli.js || true

# main / daily / bytecode の 3 点がそろっている場合のみ起動時に clamd を立ち上げる
# （起動時に定義が無い場合でも、後続の定期同期で定義到着後に Node 側が clamd を起動・準備確認する）
CLAMD_PID=""
NODE_PID=""
cleanup() {
  if [ -n "${NODE_PID}" ] && kill -0 "${NODE_PID}" 2>/dev/null; then
    kill "${NODE_PID}" 2>/dev/null || true
  fi
  if [ -n "${CLAMD_PID}" ] && kill -0 "${CLAMD_PID}" 2>/dev/null; then
    kill "${CLAMD_PID}" 2>/dev/null || true
  fi
}
trap cleanup TERM INT

if ls "${DB_DIR}"/main.c[vl]d >/dev/null 2>&1 \
  && ls "${DB_DIR}"/daily.c[vl]d >/dev/null 2>&1 \
  && ls "${DB_DIR}"/bytecode.c[vl]d >/dev/null 2>&1; then
  clamd --config-file="${CLAMD_CONFIG_PATH}" >&2 &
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
