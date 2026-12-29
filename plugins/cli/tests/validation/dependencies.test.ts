import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveGraph } from '../../src/validation/dependencies.js';
import { loadPlugin } from '../../src/utils/plugin-loader.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true }); });
function make(pluginId: string, version: string, dependencies: unknown[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'deps-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ pluginId, version, dependencies }));
  return dir;
}
it('resolves diamonds with backtracking in stable dependency order', () => {
  const root = loadPlugin(make('orders', '1.0.0', ['vendor', 'base']));
  const candidates = [make('base', '2.0.0'), make('base', '1.2.0'), make('vendor', '1.0.0', [{ pluginId: 'base', version: '^1' }])];
  for (const list of [candidates, [...candidates].reverse()]) {
    expect(resolveGraph(root, list).map(p => p.manifest.pluginId + p.manifest.version))
      .toEqual(['base1.2.0', 'vendor1.0.0', 'orders1.0.0']);
  }
  expect(() => resolveGraph(root, [candidates[0], candidates[2]])).toThrow('Incompatible');
  expect(() => resolveGraph(root, [candidates[0]])).toThrow('Missing');
  expect(() => resolveGraph(root, [...candidates, candidates[0]])).toThrow('Ambiguous');
});
it('rejects transitive cycles before installation', () => {
  const root = loadPlugin(make('a', '1.0.0', ['b']));
  expect(() => resolveGraph(root, [make('b', '1.0.0', ['c']), make('c', '1.0.0', ['a'])])).toThrow('a -> b -> c -> a');
});
