#!/usr/bin/env bash
# Local PostgreSQL acceptance. Retain every database, dump and log for inspection.
set -euo pipefail
umask 077
: "${PGHOST:?}" "${PGPORT:?}" "${PGUSER:?}" "${1:?joint release}" "${2:?offline legacy test template}" "${3:?new evidence directory}"
[[ "$PGHOST" == 127.0.0.1 && "$2" =~ ^aura_bpm_procure_[a-z0-9_]+$ ]] || exit 2
root=$(cd "$1" && pwd)
mkdir "$3"
out=$(cd "$3" && pwd)
export AURA_MIGRATION_BACKUP_DIR="$out"
prefix=aura_bpm_procure_it_$(date +%s)_$$
driver="$root/bin/application/module-migrate.mjs"
run() { node "$driver" "$root" "$@"; }
query() { psql -XAt -v ON_ERROR_STOP=1 -c "$1"; }
snapshot() {
  for t in ab_flyway_schema_history ab_bpm_change_request se_process_instance mt_pr_purchase mt_ct_contract mt_py_payment mt_ex_expense; do
    query "select '$t',count(*),md5(string_agg(h,'' order by h)) from (select md5(row_to_json(x)::text) h from public.$t x) s"
  done
}
repeat_check() {
  run migrate >"$out/$1-repeat.log" 2>&1
  run plan >"$out/$1-final.log" 2>&1
  [[ $(grep -c '"pending":0}' "$out/$1-final.log") == 2 ]]
  ! grep -q 'Successfully applied' "$out/$1-repeat.log" || exit 1
}
echo "$prefix" >"$out/database-prefix"
export PGDATABASE=${prefix}_fresh
createdb "$PGDATABASE"
run migrate >"$out/fresh.log" 2>&1
repeat_check fresh
# Use the isolated build entry point for an unpublished test migration.
# Never add a probe to the application payload or to the legacy template.
cp -R "$root/migrations/bpm" "$out/bpm"
probe="$out/bpm/V99999999999999__transaction_probe.sql"
[[ ! -e "$probe" ]]
echo 'CREATE TABLE ab_partial_probe(id int); SELECT 1/0;' >"$probe"
if run migrate "$out/bpm" >"$out/failure.log" 2>&1; then exit 1; fi
grep -q '22012' "$out/failure.log"
[[ $(query "select to_regclass('public.ab_partial_probe') is null") == t ]]
echo 'CREATE TABLE ab_partial_probe(id int);' >"$probe"
run migrate "$out/bpm" >"$out/retry.log" 2>&1
[[ $(query "select count(*) from ab_bpm_flyway_history where success and version='99999999999999'") == 1 ]]
run plan "$out/bpm" >"$out/recovered.log" 2>&1
[[ $(grep -c '"pending":0}' "$out/recovered.log") == 2 ]]
export PGDATABASE=${prefix}_upgrade
createdb -T "$2" "$PGDATABASE"
snapshot >"$out/before"
run plan >"$out/upgrade-plan.log" 2>&1
run migrate >"$out/upgrade.log" 2>&1
repeat_check upgrade
snapshot >"$out/after"
cmp "$out/before" "$out/after"
export PGDATABASE=${prefix}_restore
createdb "$PGDATABASE"
pg_restore --exit-on-error --no-owner -d "$PGDATABASE" "$out"/"${prefix}_upgrade"-*/before.dump
snapshot >"$out/restored"
cmp "$out/before" "$out/restored"
# Only corrupt the disposable restore after its integrity check.
query "update public.ab_flyway_schema_history set checksum=checksum+1 where installed_rank=1"
if run migrate >"$out/drift.log" 2>&1; then exit 1; fi
grep -q 'checksum mismatch' "$out/drift.log"
[[ $(query "select to_regclass('public.ab_core_flyway_history') is null") == t ]]
echo "PASS databases retained under $prefix"
