#!/usr/bin/env bash
set -euo pipefail

if [ "${1:-}" = "" ]; then
  echo "Usage: $0 <instance-dir>" >&2
  exit 2
fi

INSTANCE_DIR="$1"
ENV_FILE="$INSTANCE_DIR/.env"

if [ -f "$ENV_FILE" ]; then
  set -a
  . "$ENV_FILE"
  set +a
fi

PID_FILE="${BOT_PID_FILE:-$INSTANCE_DIR/bot.pid}"

if [ ! -f "$PID_FILE" ]; then
  echo "No pid file: $PID_FILE"
  exit 0
fi

pid="$(cat "$PID_FILE" 2>/dev/null || true)"
if [ "$pid" = "" ] || ! ps -p "$pid" >/dev/null 2>&1; then
  echo "Instance is not running"
  rm -f "$PID_FILE"
  exit 0
fi

kill "$pid"
for _ in {1..20}; do
  if ! ps -p "$pid" >/dev/null 2>&1; then
    rm -f "$PID_FILE"
    echo "Stopped pid $pid"
    exit 0
  fi
  sleep 0.5
done

echo "Process did not stop cleanly, sending SIGKILL: $pid"
kill -KILL "$pid" 2>/dev/null || true
rm -f "$PID_FILE"
