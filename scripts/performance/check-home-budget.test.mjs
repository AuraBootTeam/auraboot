import { brotliCompressSync, gzipSync } from "node:zlib";
import test from 'node:test';
import assert from 'node:assert/strict';
import { openSync, closeSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqlDelta } from './sql-snapshot.mjs';
import { bundleBudget, runtimeBudget, listBudget, productionBudget, interactionBudget } from './check-home-budget.mjs';

test('deduplicates shared assets and rejects eager dependencies and budget regressions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'home-budget-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'assets'));
  const entry = { module: '/assets/main.js', imports: ['/assets/shared.js'] };
  const root = { ...entry, id: 'root' };
  const home = { ...entry, id: 'home', parentId: 'root', path: '/home' };
  const emit = () => writeFileSync(join(dir,'assets/manifest-test.js'), JSON.stringify({ entry, routes: { root, home } }));
  for (const name of [entry.module, ...entry.imports]) writeFileSync(join(dir,name), 'export {}');
  emit();
  assert.equal(bundleBudget(dir).files, 3);
  assert.throws(() => bundleBudget(dir, 1), /exceed/);
  home.imports = ['/assets/ajv-test.js'];
  emit();
  assert.throws(() => bundleBudget(dir), /Eager/);
  home.path = '/other';
  emit();
  assert.throws(() => bundleBudget(dir), /Missing home/);
});

test('warm gate excludes warmup and checks actual samples', () => {
  const sample = { requests: ['/api/notifications/stream'], sql: { reads: 18, background: 12, foreground: 6 }, readyMs: 90, ttfbMs: 35, htmlBytes: 24000, dictionaryHit: true };
  const runs = [{ warmup: true }, ...Array(20).fill(sample)];
  const report = { conditions: { browserCache: 'warm', delivery: 'unified' }, status: 'measured', runs };
  assert.equal(runtimeBudget(report).samples, 20);
  for (const key of ['readyMs', 'ttfbMs', 'htmlBytes', 'dictionaryHit', 'requests', 'sql']) {
    assert.throws(() => runtimeBudget({ ...report, runs: Array(20).fill({ ...sample, [key]: 99999 }) }));
  }
  runs.pop();
  assert.throws(() => runtimeBudget(report), /Incomplete/);
});

test('isolated SQL counters and list probes reject missing, reset or inflated samples', () => {
  const before = { reset: 'a', writes: 0, workerWrites: 0, reads: 100, background: 40, model: 10, counts: 3 };
  const after = { ...before, reads: 109, background: 43, model: 11 };
  const sql = sqlDelta(before, after);
  const row = { ms: 12, records: 20, total: null, sql };
  const run = sample => listBudget(Array(20).fill(sample));
  assert.deepEqual(run(row), { p50: 6, p95: 6, raw95: 9 });
  for (const change of [{ model: 2 }, { counts: 1 }, { reads: 20, background: 14 },
    { reads: 10, foreground: 7 }, { foreground: 0 }]) {
    assert.throws(() => run({ ...row, sql: { ...sql, ...change } }));
  }
  for (const change of [{ total: 1000 }, { records: 19 }, { ms: 101 }, { sql: null }])
    assert.throws(() => run({ ...row, ...change }));
  assert.throws(() => sqlDelta(before, { ...after, reset: 'b' }));
  assert.throws(() => sqlDelta(after, before));
  assert.throws(() => listBudget([]));
});

test('cold and interaction gate rejects partial, slow, duplicate and uninstrumented runs', () => {
  const row = { ms: 50, requests: 1, listRequests: 1, commits: 4, errors: 0, bytes: 100, responses: 1,
    canceled: 0, ttfb: 20, api: 1, sql: { foreground: 3, foregroundWrites: 0, model: 1, counts: 0 } };
  const form = { ...row, sql: { ...row.sql, model: 0 } };
  const sample = { home: { ...row, sql: { ...row.sql, model: 0 } }, list: row, search: row, next: row, previous: row, large: row, form };
  const run = changes => interactionBudget(Array(20).fill({ ...sample, ...changes }));
  assert.equal(run({}).large.ready, 50);
  assert.throws(() => interactionBudget([sample]));
  for (const changes of [{ commits: 5 }, { requests: 2 }, { listRequests: 0 }, { commits: 0 },
    { ms: NaN }, { ms: 110 }, { errors: 1 }, { sql: { ...row.sql, counts: 1 } }]) {
    assert.throws(() => run({ large: { ...row, ...changes } }));
  }
  for (const changes of [{ api: 2 }, { bytes: 60001 }, { bytes: undefined }, { requests: 21 }, { canceled: 1 },
    { sql: { ...form.sql, foregroundWrites: 1 } }, { sql: { ...form.sql, foreground: 6 } }])
    assert.throws(() => run({ form: { ...form, ...changes } }));
  const completed = { ...form, canceled: 1, canceledTypes: ['fetch-create-route'], editable: true,
    route: { requests: 1, status: 200, chunks: 1, eof: true },
    wire: [{ client: true, kind: 'router', bytes: 653, status: 200 }] };
  assert.equal(run({ form: completed }).form.canceled, 20);
  for (const changes of [{ canceled: 2 }, { canceledTypes: ['fetch'] }, { editable: false }, { wire: [] },
    { wire: [...completed.wire, ...completed.wire] }, { wire: [{ ...completed.wire[0], status: 500 }] },
    ...[{ requests: 2 }, { status: 403 }, { chunks: 0 }, { eof: false }].map(r => ({ route: { ...completed.route, ...r } }))])
    assert.throws(() => run({ form: { ...completed, ...changes } }));
  assert.throws(() => run({ next: undefined }));
  assert.throws(() => run({ list: undefined }));
  assert.throws(() => run({ home: { ...sample.home, ms: 300 } }));
});

test('production gate requires both matching variants and an actual list route', t => {
  const dir = mkdtempSync(join(tmpdir(), 'production-budget-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'assets'));
  const entry = { module: '/assets/shared.js', imports: [] };
  const root = { ...entry, id: 'root' };
  const home = { ...entry, id: 'home', parentId: 'root', path: '/home' };
  const list = { ...home, id: 'list', path: '/p/:pageKey' };
  const emit = routes => writeFileSync(join(dir,'assets/manifest-test.js'), JSON.stringify({ entry, routes }));
  const file = join(dir, entry.module);
  const bytes = Buffer.alloc(1024, 65);
  writeFileSync(file, bytes);
  emit({ root, home });
  assert.throws(() => productionBudget(dir), /Missing list/);
  emit({ root, home, list });
  assert.throws(() => productionBudget(dir), /Missing form/);
  const form = { ...home, id: 'form', path: '/p/:pageKey/new' };
  emit({ root, home, list, form });
  assert.throws(() => productionBudget(dir), /Missing form control manifest/);
  form.imports = ['/assets/runtime-component-loaders-test.js'];
  writeFileSync(join(dir, form.imports[0]), 'export {}');
  emit({ root, home, list, form });
  writeFileSync(file + '.br', brotliCompressSync(bytes));
  assert.throws(() => productionBudget(dir), /ENOENT/);
  writeFileSync(file + '.gz', gzipSync('stale'));
  assert.throws(() => productionBudget(dir), /Stale/);
  writeFileSync(file + '.gz', gzipSync(bytes));
  assert.equal(productionBudget(dir).variants, 1);
  emit({ root, home, list, form: { ...form, imports: ['/assets/FilePreviewModal-test.js'] } });
  assert.throws(() => productionBudget(dir), /Eager/);
  emit({ root, home, list: { ...list, imports: ['/assets/runtime-component-loaders-test.js'] }, form });
  assert.throws(() => productionBudget(dir), /Eager form manifest/);
  list.imports = ['/assets/echarts-test.js'];
  emit({ root, home, list, form });
  assert.throws(() => productionBudget(dir), /Eager/);
});

test('wire gate measures only completed Chromium traffic, including worker fetches', async t => {
  const { wireSnapshot } = await import('./wire-snapshot.mjs');
  const log = mkdtempSync(join(tmpdir(), 'http-meter-'));
  t.after(() => rmSync(log, { recursive: true, force: true }));
  const path = join(log, 'wire');
  const fd = openSync(path, 'wx+', 0o600);
  t.after(() => closeSync(fd));
  const read = wireSnapshot(fd);
  assert.throws(read);
  const client = { t: Date.now(), kind: 'router', status: 200, client: true, bytes: 653 };
  const loopback = { ...client, kind: 'api', client: false, bytes: 1700 };
  writeFileSync(fd, [client, loopback].map(r => JSON.stringify(r)).join('\n') + '\n');
  assert.deepEqual(read(), { bytes: 653, responses: 1, loopbacks: 1, wire: [client, loopback] });
  for (const changes of [{ bytes: 0 }, { status: 500 }, { client: false }]) {
    const check = wireSnapshot(fd);
    writeFileSync(fd, JSON.stringify({ ...client, ...changes, t: Date.now() }) + '\n');
    assert.throws(check);
  }
});
