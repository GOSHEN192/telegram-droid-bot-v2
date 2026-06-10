#!/usr/bin/env bash
set -euo pipefail

ROOT="${1:-/home/qinc/telegram-droid-bot-instances}"

if [ ! -d "$ROOT" ]; then
  echo "No instances root: $ROOT"
  exit 0
fi

for instance in "$ROOT"/*; do
  [ -d "$instance" ] || continue
  name="$(basename "$instance")"
  pid_file="$instance/bot.pid"
  if [ ! -f "$pid_file" ]; then
    echo "$name: stopped"
    continue
  fi
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  if [ "$pid" != "" ] && ps -p "$pid" >/dev/null 2>&1; then
    rss="$(ps -o rss= -p "$pid" | tr -d ' ')"
    echo "$name: running pid=$pid rss_kb=$rss"
  else
    echo "$name: stale pid=$pid"
  fi
done
