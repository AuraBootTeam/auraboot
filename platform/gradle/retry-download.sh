#!/bin/bash
# Keep the original Gradle exit code and stream build output to BuildKit.
set -euo pipefail
log=$(mktemp)
trap 'rm -f "$log"' EXIT
attempt=1
while :; do
  if "$@" 2>&1 | tee "$log"; then
    exit 0
  else
    status=$?
  fi
  if [ "$attempt" -ge 3 ] ||
     grep -Eiq 'compilation failed|error: |status code (401|403|404)|verification failed' "$log" ||
     ! grep -Eiq 'could not resolve plugin artifact|could not (GET|HEAD|download) |connection (reset|timed out)|read timed out|status code (429|5[0-9][0-9])' "$log"; then
    exit "$status"
  fi
  delay=$((attempt * 5))
  echo "Gradle download failed. Retrying in ${delay}s (attempt $((attempt + 1))/3)." >&2
  sleep "$delay"
  attempt=$((attempt + 1))
done
