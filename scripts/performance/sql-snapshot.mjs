import { execFileSync } from 'node:child_process';

// Only a dedicated DB can attribute deltas to one serial workload. Report all
// top-level SELECTs, including background reads, without resetting server stats.
export function sqlSnapshot() {
  const db = process.env.PERF_SQL_DATABASE;
  if (!db) return null;
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(db)) throw new Error('Invalid PERF_SQL_DATABASE');
  const sql = `
    SELECT json_build_object(
      'reset', (SELECT stats_reset FROM pg_stat_statements_info),
      'reads', coalesce(sum(calls),0),
      -- Keep the raw total. Track named scheduler polls and lock operations
      -- separately because they also run with no logged-in browser.
      'background', coalesce(sum(calls) FILTER (WHERE query ~*
        '(^select pg_advisory_xact_lock|from ab_report_exchange where state=|from ab_webhook_receiver_lane l[[:space:]]+where|from ab_behavior_outcome_outbox where status|from ab_report_subscription s where not paused|from ab_report_job where [(]state in|select distinct tenant_id from ab_drt_outbox where status|from ab_outbox o where [(][(]o.status|from ab_async_task where status = .*and task_type in)'),0),
      'model', coalesce(sum(calls) FILTER (WHERE query ILIKE '%mt_showcase_all_fields%'),0),
      'counts', coalesce(sum(calls) FILTER (WHERE query ILIKE '%mt_showcase_all_fields%'
        AND query ~* 'count[[:space:]]*[(]'),0))
    FROM pg_stat_statements
    WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND toplevel AND query ~* '^[[:space:]]*(select|with)[[:space:]]'
      AND query NOT ILIKE '%pg_stat_statements%'`;
  return JSON.parse(execFileSync('psql', ['-XAtw', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', sql],
    { encoding: 'utf8', timeout: 10000 }));
}

export function sqlDelta(before, after) {
  if (!before && !after) return undefined;
  if (!before || !after || !before.reset || before.reset !== after.reset) throw new Error('SQL statistics reset');
  const delta = {};
  for (const key of ['reads', 'background', 'model', 'counts']) {
    const value = after[key] - before[key];
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid SQL counter: ' + key);
    delta[key] = value;
  }
  delta.foreground = delta.reads - delta.background;
  if (delta.foreground < 0 || delta.model > delta.reads || delta.counts > delta.model)
    throw new Error('Inconsistent SQL counters');
  return delta;
}
