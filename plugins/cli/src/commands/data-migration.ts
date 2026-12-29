import { closeSync, fsyncSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import type { Command } from 'commander';
import { localFailure, localReport } from '../output/local-report.js';
import { digest, planDelivery } from './delivery.js';

type Row = { pid: string; row_version: number; [key: string]: any };
type Entry = { pid: string; version: number; value: string };

export async function migrateData(dir: string, opts: any, restore: boolean) {
  const { client, plan, manifests } = await planDelivery(dir, opts);
  if (!plan.verified) throw new Error('Resolve plugin drift before moving data.');
  const { model, from, to, command, backup } = opts;
  const manifest = manifests.at(-1);
  const update = manifest.commands.find((c: any) => c.code === command && c.modelCode === model);
  if (
    from === to ||
    !manifest.models.some((m: any) => m.code === model) ||
    ![from, to].every(
      (code) =>
        manifest.fields.some((f: any) => f.code === code && f.dataType === 'text') &&
        manifest.modelFieldBindings.some((b: any) => b.fieldCode === code && b.modelCode === model),
    ) ||
    update?.type !== 'update' ||
    update.inputFields?.length !== 1 ||
    update.inputFields[0] !== to ||
    update.sideEffects?.length ||
    update.handler ||
    update.computedFields ||
    update.preActions?.length
  )
    throw new Error('Use two bound text fields and a dedicated single-field update command without effects.');
  const context = {
    plan: plan.planDigest,
    origin: client.origin,
    tenant: client.tenant,
    model,
    from,
    to,
    command,
  };
  async function inventory() {
    const rows = new Map<string, Row>();
    for (let page = 1; ; page++) {
      const result = await client.request(
        '/api/dynamic/' + encodeURIComponent(model) + '/list?pageSize=100&pageNum=' + page,
      );
      if (result.page !== page || (result.records.length === 0 && result.hasNext))
        throw new Error('Incomplete page.');
      for (const row of result.records as Row[]) {
        if (!row.pid || rows.has(row.pid) || !Number.isSafeInteger(row.row_version))
          throw new Error('Invalid row identity.');
        rows.set(row.pid, row);
      }
      if (!result.hasNext) {
        if (rows.size !== result.total) throw new Error('Unstable inventory.');
        return rows;
      }
    }
  }
  const rows = await inventory();
  let entries: Entry[] = [];
  if (restore) {
    const journal = JSON.parse(readFileSync(backup, 'utf8'));
    if (digest(journal.context) !== digest(context)) throw new Error('Backup target or release mismatch.');
    entries = journal.entries;
  } else {
    for (const row of rows.values()) {
      if (row[to] != null || row[from] == null) continue;
      if (typeof row[from] !== 'string') throw new Error('Source must be plain text.');
      entries.push({ pid: row.pid, version: row.row_version, value: row[from] });
    }
    entries.sort((a, b) => a.pid.localeCompare(b.pid, 'en'));
  }
  const journal = { context, entries };
  const backupDigest = digest(journal);
  function check(row: Row | undefined, entry: Entry) {
    if (!row || row[from] !== entry.value) throw new Error('Source changed or inaccessible.');
    if (restore && row[to] == null) return false;
    if (
      row.row_version !== entry.version + Number(restore) ||
      (row[to] ?? null) !== (restore ? entry.value : null)
    )
      throw new Error('Concurrent change. Review backup and current row versions.');
    return true;
  }
  const pending = entries.filter((entry) => check(rows.get(entry.pid), entry));
  const summary = { ...context, backupDigest, count: pending.length, restore };
  if (opts.dryRun) return { ...summary, written: 0 };
  if (!opts.yes || opts.approve !== backupDigest)
    throw new Error('Run --dry-run and pass --yes --approve <backupDigest>.');
  if (!restore) {
    const fd = openSync(backup, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(journal));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  let written = 0;
  try {
    for (const entry of pending) {
      const value = restore ? null : entry.value;
      const expectedVersion = entry.version + Number(restore);
      await client.request('/api/meta/commands/execute/' + encodeURIComponent(command), {
        targetRecordPid: entry.pid,
        expectedVersion,
        payload: { [to]: value },
      });
      const row = (await inventory()).get(entry.pid);
      if (
        !row ||
        (row[to] ?? null) !== value ||
        row[from] !== entry.value ||
        row.row_version !== expectedVersion + 1
      )
        throw new Error('Readback mismatch.');
      written++;
    }
  } catch (error) {
    throw new Error(
      'Verified ' + written + ' rows before failure. Review restore-data --dry-run. ' + String(error),
    );
  }
  return { ...summary, written };
}

export function registerMigration(plugin: Command) {
  for (const mode of ['migrate-data', 'restore-data'])
    plugin
      .command(mode + ' [dir]')
      .description(
        'Copy required source text into empty fields or restore those fields using a private journal',
      )
      .requiredOption('--expect-tenant <id>')
      .requiredOption('--model <code>')
      .requiredOption('--command <code>')
      .requiredOption('--from <field>')
      .requiredOption('--to <field>')
      .requiredOption('--backup <path>')
      .option('--dependency <dir>', 'Local candidate', (v: string, a: string[]) => [...a, v], [])
      .option('--dry-run')
      .option('--yes')
      .option('--approve <backupDigest>')
      .action(async (dir, opts) => {
        try {
          localReport(
            'plugin.' + mode,
            await migrateData(dir ?? '.', { ...plugin.parent!.opts(), ...opts }, mode === 'restore-data'),
          );
        } catch (error) {
          localFailure('plugin.' + mode, 'E-MIGRATION', error);
        }
      });
}
