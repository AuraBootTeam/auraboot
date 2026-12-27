#!/usr/bin/env bash
# Create a private PostgreSQL cluster from two local synthetic snapshots.
set -euo pipefail
umask 077
root=${1:?new absolute load directory}
export PGPORT=${2:?private port}
[[ $root = /* && ! -e $root && $PGPORT =~ ^[0-9]+$ ]]
((PGPORT > 1024 && PGPORT <= 65535 && PGPORT != 5432))
for ed in oss enterprise; do
  test -r "${3:?snapshot directory}/$ed.dump"
done
mkdir "$root"
mkdir "$root"/{ip,ladder,soak,fault}
export PGHOST="$root"
openssl rand -hex 24 > "$root/password"
initdb -D "$root/pg" -E UTF8 --locale=C --auth-host=scram-sha-256 --auth-local=trust --pwfile="$root/password" > "$root/init.log"
cat >> "$root/pg/postgresql.conf" <<EOF
shared_preload_libraries = 'pg_stat_statements'
port = $PGPORT
listen_addresses = 'localhost'
max_connections = 160
shared_buffers = '384MB'
random_page_cost = 1.1
jit = off
EOF
pg_ctl -D "$root/pg" -o "-k $root" -l "$root/pg.log" start
trap 'pg_ctl -D "$root/pg" stop' ERR
psql -X -v ON_ERROR_STOP=1 -d postgres -c 'create extension pg_stat_statements'
for ed in oss enterprise; do
  createdb "seed_$ed"
  pg_restore -e -O -x -d "seed_$ed" "$3/$ed.dump"
  vacuumdb -z -d "seed_$ed"
  for variant in history control fault; do
    db="rpt_h03_${variant}_$ed"
    createdb -T "seed_$ed" "$db"
    if [[ $variant = fault ]]; then continue; fi
    for table in ab_report_job ab_report_run ab_report_attempt ab_report ab_role_permission; do
      psql -XAtq -v ON_ERROR_STOP=1 -d "$db" -c "copy (select row_to_json(t)::text from $table t order by 1) to stdout" |
        shasum -a 256 | awk -v t="$table" '{print t,$1}'
    done > "$root/$db.hash"
  done
  cmp "$root/rpt_h03_history_$ed.hash" "$root/rpt_h03_control_$ed.hash"
done
