#!/usr/bin/env bash
set -euo pipefail

if [ "${1:-}" = "" ]; then
  echo "Usage: $0 <instance-dir>" >&2
  exit 2
fi

INSTANCE_DIR="$1"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$INSTANCE_DIR/.env"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing instance env file: $ENV_FILE" >&2
  exit 1
fi

mkdir -p "$INSTANCE_DIR"

set -a
. "$ENV_FILE"
set +a

PID_FILE="${BOT_PID_FILE:-$INSTANCE_DIR/bot.pid}"
LOG_FILE="${BOT_LOG_FILE:-$INSTANCE_DIR/bot.log}"
export SESSION_FILE="${SESSION_FILE:-$INSTANCE_DIR/sessions.json}"
export REMINDER_FILE="${REMINDER_FILE:-$INSTANCE_DIR/reminders.json}"
export BOT_INSTANCE_NAME="${BOT_INSTANCE_NAME:-$(basename "$INSTANCE_DIR")}"

if [ "${TELEGRAM_BOT_TOKEN:-}" = "" ]; then
  echo "TELEGRAM_BOT_TOKEN is required in $ENV_FILE" >&2
  exit 1
fi

if [ -f "$PID_FILE" ]; then
  old_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ "$old_pid" != "" ] && ps -p "$old_pid" >/dev/null 2>&1; then
    echo "Instance already running: $BOT_INSTANCE_NAME (pid $old_pid)"
    exit 0
  fi
fi

touch "$LOG_FILE"
cd "$REPO_DIR"
nohup node index.js >> "$LOG_FILE" 2>&1 &
pid="$!"
echo "$pid" > "$PID_FILE"
echo "Started $BOT_INSTANCE_NAME (pid $pid)"
echo "Log: $LOG_FILE"
