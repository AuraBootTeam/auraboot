#!/usr/bin/env bash
# Disposable local PostgreSQL 17 + pgvector, Flyway CLI and the normal platform
# toolchain. Requires a role allowed to create a database and its extensions.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${PGPORT:?Set PGPORT to the isolated local PostgreSQL port}"
: "${PGUSER:?Set PGUSER to the test owner}"
export PGHOST=127.0.0.1 PG_HOST=127.0.0.1 PG_PORT="$PGPORT" PG_USER="$PGUSER"
export PG_PASSWORD="${PGPASSWORD:-}"
export AURA_MIXED_DB="aura_native_test_${$}_${RANDOM}"
createdb -T template0 "$AURA_MIXED_DB"
trap 'dropdb "$AURA_MIXED_DB"' EXIT
PG_DB="$AURA_MIXED_DB" scripts/db/flyway-migrate.sh --edition oss
(
  cd platform
  ./gradlew :test --rerun --tests '*MixedListPostgresTest'
  report="build/reports/native-list/$AURA_MIXED_DB.log"
  grep -E '^(READ|MIX|POOLED|WORKLOAD)' "$report"
  test "$(grep -c '^POOLED ' "$report")" -eq 2
)
