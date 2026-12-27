#!/usr/bin/env bash
# Run from web-admin after starting the four isolated stacks and logging in.
set -euo pipefail
dir=${1:?private run directory}
f=$(cd "$(dirname "$0")" && pwd)
export H03_EXCLUSIVE=1
test -f "$dir/ip/profiles"
test ! -e "$dir/stop-observer"
test ! -e "$dir/database.jsonl"
test ! -e "$dir/baseline.json"
test ! -e "$dir/ladder/batches.jsonl"
children=()
cleanup() {
  for pid in "${children[@]}"; do
    if jobs -pr | grep -qx "$pid"; then kill "$pid" || true; fi
  done
}
trap cleanup EXIT
node "$f/observe.cjs" "$dir/ip/profiles" "$dir" & observer=$!
children+=("$observer")
until test -s "$dir/database.jsonl"; do kill -0 "$observer"; sleep 1; done
node "$f/ladder.cjs" "$dir" "$dir/ladder" & trial=$!
children+=("$trial")
until test -s "$dir/baseline.json"; do kill -0 "$trial"; sleep 1; done
node "$f/soak.cjs" "$dir" "$dir/soak" & soak=$!
children+=("$soak")
wait "$trial"
node "$f/backlog.cjs" "$dir" "$dir/ladder"
node "$f/paired.cjs" "$dir" "$dir/ladder"
node "$f/paired.cjs" "$dir" "$dir/ladder" historical
node "$f/windows.cjs" "$dir"
wait "$soak"
touch "$dir/stop-observer"
wait "$observer"
