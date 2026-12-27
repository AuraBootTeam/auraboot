import { execFileSync } from 'node:child_process';

// Dedicated, serial M0 database only. Match known worker operations, never
// subtract an entire table (e.g. a foreground session lookup or task insert).
const polls = [
  '^select pg_advisory_xact_lock', 'from ab_report_exchange where state=',
  'from ab_webhook_receiver_lane l where', 'from ab_behavior_outcome_outbox where status',
  'from ab_report_subscription s where not paused', 'from ab_report_job where [(]state in',
  'select distinct tenant_id from ab_drt_outbox where status', 'from ab_outbox o where [(][(]o.status',
  'from ab_async_task where status = .*and task_type in',
  '^select pid, tenant_id, parent_id from ab_agent_task where task_status in .*and parent_id is not null and created_at <',
  '^select .*from ab_domain_export_attempt where next_cleanup_at',
  '^select [*] from ab_notification_digest where flushed = .*for update skip locked',
  '^select [*] from ab_email_sequence_enrollment where status = .*and next_send_at <= now',
  '^select [*] from ab_email_account where status = .*and sync_mode =',
  '^select [*] from ab_user_session where session_kind = .*and revoked = .*and impersonation_expires_at <= now',
  '^select .*from ab_announcement_reminder_plan p join .*and p.next_scan_at<=clock_timestamp',
  '^select [*] from ab_automation where trigger_type = .*and enabled = .*and deleted_flag = .*order by created_at$',
  '^select .*from ab_agent_approval_notification_outbox where status = .*and next_retry_at <= now',
  '^select tenant_id, client_request_id, status, outcome::text as outcome from ab_idempotency_record where command_code like .*order by created_at asc limit',
  '^select a.tenant_id, a.pid, a.active_version_pid as version from ab_announcement a join ab_announcement_version',
  '^select [*] from ab_semantic_preagg where deleted_flag = .*order by pid$',
  '^select exists [(]select .*from ab_report_exchange where [(]state=',
  '^select [*] from ab_drt_policy_exec_log where status = .*next_retry_at <= current_timestamp',
  '^with (inactive|unused) as [(]select tenant_id,id from ab_report_subscription (s )?where next_at is null',
  '^with (due|old) as [(]select tenant_id,id from ab_report_run where (revoked and )?expires_at<=now',
  '^with expired as [(]select id from ab_outbox where status = .*and lease_until < .*for update skip locked',
  '^with stale as [(] select id from ab_plugin_import_history where status in',
];
const workers = [
  '^update ab_report_exchange set state=.*expires_at=now',
  '^update ab_webhook_receiver_lane l set lease_token=.*where l.lease_token=',
  '^update ab_scheduled_task set last_run_at =', '^(insert into|update) ab_scheduled_task_log ',
  '^update ab_announcement_release set status = .*lease_until = clock_timestamp',
  '^update ab_announcement_approval_submission set sync_state = .*lease_until = current_timestamp',
  '^update ab_async_task set status = .*(completed_at|started_at) = .*execution_token is not null and lease_until <= clock_timestamp',
  '^update ab_idempotency_record set status = .*outcome = outcome .*jsonb_build_object.*expires_at = greatest.*where command_code like .*extract',
  '^delete from ab_report_exchange where .*from ab_report_exchange where expires_at<=now',
  '^insert into ab_integration_dead_letter .*select .*from ab_outbox ',
  '^delete from ab_announcement_reminder_preview where expires_at<=clock_timestamp',
];

export function sqlSnapshot() {
  const db = process.env.PERF_SQL_DATABASE;
  if (!db) return null;
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(db)) throw new Error('Invalid PERF_SQL_DATABASE');
  // Never persist SQL text, literals or bind values in benchmark artifacts.
  const sql = `
    WITH stats AS (
      SELECT queryid::text AS id, calls, lower(regexp_replace(trim(query),'[[:space:]]+',' ','g')) AS q
      FROM pg_stat_statements
      WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND toplevel AND query ~* '^[[:space:]]*(select|with|update|insert|delete|merge)[[:space:]]'
        AND query NOT ILIKE '%pg_stat_statements%'
    ), classified AS (
      SELECT *, q ~ '^(select|with) ' AS reading, q LIKE '%mt_showcase_all_fields%' AS model,
        q ~ '${polls.join('|')}' AS poll, q ~ '${workers.join('|')}' AS worker FROM stats
    )
    SELECT json_build_object(
      'reset', (SELECT stats_reset FROM pg_stat_statements_info),
      'dealloc', (SELECT dealloc FROM pg_stat_statements_info),
      'reads', coalesce(sum(calls) FILTER (WHERE reading),0),
      'writes', coalesce(sum(calls) FILTER (WHERE NOT reading),0),
      'background', coalesce(sum(calls) FILTER (WHERE reading AND poll),0),
      'workerWrites', coalesce(sum(calls) FILTER (WHERE NOT reading AND worker),0),
      'model', coalesce(sum(calls) FILTER (WHERE reading AND model),0),
      'counts', coalesce(sum(calls) FILTER (WHERE reading AND model AND q ~ 'count *[(]'),0),
      'fingerprints', (SELECT json_object_agg(id,n) FROM (SELECT id,sum(calls) n FROM stats GROUP BY id) f))
    FROM classified`;
  return JSON.parse(execFileSync('psql', ['-XAtw', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', sql],
    { encoding: 'utf8', timeout: 10000 }));
}

export function sqlDelta(before, after) {
  if (!before && !after) return undefined;
  if (!before || !after || !before.reset || before.reset !== after.reset || before.dealloc !== after.dealloc)
    throw new Error('SQL statistics reset or eviction');
  const delta = {};
  for (const key of ['reads', 'writes', 'background', 'workerWrites', 'model', 'counts']) {
    const value = after[key] - before[key];
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid SQL counter: ' + key);
    delta[key] = value;
  }
  delta.foreground = delta.reads - delta.background;
  delta.foregroundWrites = delta.writes - delta.workerWrites;
  if (delta.foreground < 0 || delta.foregroundWrites < 0 || delta.model > delta.reads || delta.counts > delta.model)
    throw new Error('Inconsistent SQL counters');
  delta.fingerprints = Object.entries(after.fingerprints ?? {})
    .map(([id, calls]) => [id, calls - (before.fingerprints?.[id] ?? 0)]).filter(([, n]) => n);
  return delta;
}
