import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqlDelta } from './sql-snapshot.mjs';
import { bundleBudget, runtimeBudget, listBudget } from './check-home-budget.mjs';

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
  const before = { reset: 'a', reads: 100, background: 40, model: 10, counts: 3 };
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
