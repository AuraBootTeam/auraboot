#!/usr/bin/env bash
# Run with PG* pointing to a PostgreSQL test database. No permanent tables.
set -euo pipefail
cd "$(dirname "$0")"
source <(sed -n '/^verify_latest_import_statuses() {$/,/^}$/p' import-plugins.sh)

run_import_history_query() {
  psql -XqAt -v ON_ERROR_STOP=1 <<SQL
BEGIN;
SET LOCAL search_path = pg_temp, pg_catalog;
CREATE TEMP TABLE ab_plugin (pid text PRIMARY KEY, plugin_id text, tenant_id bigint);
CREATE TEMP TABLE ab_plugin_import_history (
    id bigint, tenant_id bigint, plugin_id text, plugin_pid text, status text);
INSERT INTO ab_plugin VALUES ('alpha','inventory',10),('beta','inventory',11),('gamma','catalog',11),
 ('delta','sales',10),('epsilon','sales',11),('new','product',10);
INSERT INTO ab_plugin_import_history VALUES
 (1,10,'inventory','alpha','success'), (2,11,'inventory','beta','success'),
 (3,11,'inventory',NULL,'failed'), (4,11,'catalog','gamma','success'),
 (5,10,'sales',NULL,'failed'), (6,11,'sales','epsilon','success'),
 (7,10,'product','old','success');
$1;
ROLLBACK;
SQL
}

successful_plugin_ids=(inventory)
successful_plugin_pids=(alpha)
verify_latest_import_statuses
expect_failure() {
  local output
  if output="$(verify_latest_import_statuses 2>&1)"; then
    echo 'unexpected success' >&2
    exit 1
  fi
  [[ "$output" == *"$1"* ]] || { echo "unexpected failure: $output" >&2; exit 1; }
}
successful_plugin_pids=(beta)
expect_failure "success: failed"
successful_plugin_pids=(absent)
expect_failure "success: missing"
successful_plugin_ids=(inventory catalog)
successful_plugin_pids=(alpha gamma)
expect_failure "success: missing"
successful_plugin_pids=(alpha)
expect_failure "incomplete import receipts"
successful_plugin_ids=(sales)
successful_plugin_pids=(delta)
expect_failure "success: failed"
successful_plugin_pids=(epsilon)
verify_latest_import_statuses
successful_plugin_ids=(product)
successful_plugin_pids=(new)
expect_failure "receipt mismatch"
echo 'Tenant-specific import history passed'
