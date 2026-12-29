// Exercise the public package graph without workspace resolution or a registry.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const consumer = mkdtempSync(join(tmpdir(), 'aura-sdk-'));
const packages = ['dsl-types', 'nav-model', 'plugin-sdk'];
try {
  const inputs = process.argv.slice(2);
  assert.ok(inputs.length === 0 || inputs.length === packages.length);
  if (!inputs.length) for (const name of packages) {
    execFileSync('pnpm', ['pack', '--pack-destination', consumer], {
      cwd: join(root, 'packages', name), stdio: 'inherit',
    });
  }
  const archives = inputs.length ? inputs.map(file => resolve(file)) :
    readdirSync(consumer).filter(file => file.endsWith('.tgz')).map(file => join(consumer, file));
  assert.equal(archives.length, packages.length);
  writeFileSync(join(consumer, 'package.json'), '{"type":"module","private":true}');
  execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', ...archives],
    { cwd: consumer, stdio: 'inherit' });
  const docs = readFileSync(join(root, 'packages/plugin-sdk/README.md'), 'utf8');
  const example = docs.match(/```ts\n([\s\S]*?)```/)?.[1];
  assert.ok(example?.includes('definePlugin'));
  writeFileSync(join(consumer, 'extension.ts'), example);
  const next = example.replace("version: '0.1.0'", "version: '0.2.0'").replace("path: '/my-page'", "path: '/next'");
  writeFileSync(join(consumer, 'next.ts'), next);
  const tsc = join(root, 'packages/plugin-sdk/node_modules/.bin/tsc');
  execFileSync(tsc, ['--strict', '--module', 'NodeNext', '--target', 'es2022', 'extension.ts', 'next.ts'],
    { cwd: consumer, stdio: 'inherit' });
  const { default: extension } = await import(pathToFileURL(join(consumer, 'extension.js')).href);
  const registered = new Map();
  async function load(plugin) {
    await plugin.setup({ registerNavigationResource(entry) {
      assert.equal(entry.plugin, plugin.manifest.code);
      assert.ok(!registered.has(entry.key));
      registered.set(entry.key, entry);
    } });
    return () => {
      for (const [key, entry] of registered) if (entry.plugin === plugin.manifest.code) registered.delete(key);
    };
  }
  const unload = await load(extension);
  assert.equal(extension.manifest.code, 'my-plugin');
  assert.equal(registered.get('my.page').path, '/my-page');
  assert.equal(registered.get('my.page').menu, true);
  unload();
  assert.equal(registered.size, 0);
  const upgraded = (await import(pathToFileURL(join(consumer, 'next.js')).href)).default;
  assert.equal(upgraded.manifest.version, '0.2.0');
  const dispose = await load(upgraded);
  assert.equal(registered.get('my.page').path, '/next');
  dispose();
  assert.equal(registered.size, 0);
  console.log('S10 PASS: installed three public packages offline, compiled and loaded the documented plugin.');
} finally {
  rmSync(consumer, { recursive: true, force: true });
}
