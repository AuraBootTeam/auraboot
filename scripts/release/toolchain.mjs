// Build immutable local candidates, then independently compare public npm bytes.
// This runner never writes to a registry.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(import.meta.dirname, '../..');
const registry = 'https://registry.npmjs.org';
export const groups = { cli: ['cli'], open: ['open-platform-sdk'], plugin: ['dsl-types', 'nav-model', 'plugin-sdk'] };
const source = name => join(repo, name === 'cli' ? 'plugins' : 'packages', name);
const manifest = name => JSON.parse(readFileSync(join(source(name), 'package.json'), 'utf8'));
const capture = (cmd, args, cwd = repo) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
const run = (cmd, args, cwd = repo, env = process.env) => execFileSync(cmd, args, { cwd, env, stdio: 'inherit' });
const integrity = data => 'sha512-' + createHash('sha512').update(data).digest('base64');

export function inspect(name, out) {
  const pkg = manifest(name);
  assert.equal(pkg.name, '@auraboot/' + name);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const file = 'auraboot-' + name + '-' + pkg.version + '.tgz';
  const path = join(out, file);
  const contents = capture('tar', ['-tzf', path]).split('\n');
  const packed = JSON.parse(capture('tar', ['-xOzf', path, 'package/package.json']));
  assert.equal(packed.name, pkg.name);
  assert.equal(packed.version, pkg.version);
  assert.equal(packed.repository.url.replace(/^git\+/, ''), 'https://github.com/AuraBootTeam/auraboot.git');
  assert.equal(packed.repository.directory, name === 'cli' ? 'plugins/cli' : 'packages/' + name);
  assert.ok(!packed.private && packed.license === pkg.license && packed.license);
  assert.ok(!JSON.stringify(packed).includes('workspace:'));
  for (const entry of contents) {
    assert.match(entry, /^package\//);
    assert.doesNotMatch(entry, /(^|\/)(\.\.|\.git|\.npmrc|\.env[^/]*|node_modules)(\/|$)|\.(pem|key)$/i);
  }
  const required = name === 'cli' ? ['LICENSE.txt', 'NOTICE', 'LICENSE-SCOPE.md', 'LICENSE-LEGACY-2.0.txt',
    'dist/index.js', 'skills/auraboot-testing/SKILL.md', 'schemas/dsl-registry.json', 'templates/create.test.mjs']
    : ['LICENSE', 'dist/index.js', 'dist/index.d.ts'];
  for (const item of required) assert.ok(contents.includes('package/' + item), file + ': missing ' + item);
  if (name === 'cli') {
    assert.equal(contents.filter(f => /^package\/skills\/[^/]+\/SKILL.md$/.test(f)).length, 7);
  } else {
    assert.equal(packed.main, './dist/index.js');
    for (const [dep, spec] of Object.entries(pkg.dependencies ?? {})) {
      assert.equal(packed.dependencies[dep], spec === 'workspace:*' ? manifest(dep.split('/')[1]).version : spec);
    }
  }
  const bytes = readFileSync(path);
  return { name: pkg.name, version: pkg.version, file, bytes: bytes.length, integrity: integrity(bytes) };
}

export function registryURL(name) {
  const key = Object.values(groups).flat().find(key => name === '@auraboot/' + key);
  assert.ok(key, 'Unsupported registry package');
  return registry + '/@auraboot%2f' + key;
}

export async function verifyPublic(item, request = fetch) {
  const url = registryURL(item.name);
  const read = async address => {
    const res = await request(address, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    assert.equal(res.status, 200, address + ' HTTP ' + res.status);
    return res;
  };
  const meta = await (await read(url)).json();
  const dist = meta.versions[item.version]?.dist;
  assert.equal(meta['dist-tags'].latest, item.version, 'unexpected latest for ' + item.name);
  assert.equal(dist?.integrity, item.integrity, 'registry metadata differs');
  const archive = registry + '/' + item.name + '/-/' + item.file.replace(/^auraboot-/, '');
  assert.equal(dist.tarball, archive);
  const bytes = Buffer.from(await (await read(archive)).arrayBuffer());
  if (item.bytes !== undefined) assert.equal(bytes.length, item.bytes);
  assert.equal(integrity(bytes), item.integrity, 'download differs');
}

function testOpen(file) {
  const cwd = mkdtempSync(join(tmpdir(), 'open-consumer-'));
  try {
    writeFileSync(join(cwd, 'package.json'), '{"type":"module","private":true}');
    run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', file], cwd);
    writeFileSync(join(cwd, 'check.ts'), `
import { OpenPlatformClient } from '@auraboot/open-platform-sdk';
const client = new OpenPlatformClient({
  baseUrl: 'https://tenant.example', accessToken: 'fixture',
  fetch: async () => Response.json({ pid: 'demo', name: 'Example' }, { headers: { ETag: '"demo-v1"' } }),
});
const asset = await client.getAssetVersioned('demo');
if (asset.resource.pid !== 'demo' || asset.etag !== '"demo-v1"' || typeof client.listStockIns !== 'function')
  throw new Error('Unexpected SDK interface');
`);
    run(join(source('open-platform-sdk'), 'node_modules/.bin/tsc'),
      ['--strict', '--module', 'NodeNext', '--target', 'es2022', 'check.ts'], cwd);
    run(process.execPath, ['check.js'], cwd);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

async function main([mode, group, destination, ...extra]) {
  assert.ok(['prepare', 'verify', 'public'].includes(mode) && Object.hasOwn(groups, group) && destination && !extra.length,
    'Usage: node scripts/release/toolchain.mjs <prepare|verify|public> <cli|open|plugin> <directory>');
  const out = resolve(destination);
  const names = groups[group];
  const git = (...args) => capture('git', args);
  const commit = git('rev-parse', 'HEAD');
  const clean = () => {
    assert.equal(git('status', '--porcelain'), '', 'Use a clean checkout');
    assert.equal(git('rev-parse', 'HEAD'), commit);
  };
  clean();
  if (mode === 'prepare') {
    mkdirSync(out, { mode: 0o700 });
    if (group === 'cli') {
      run('npm', ['run', 'prepublishOnly'], source('cli'));
      run('npm', ['test'], source('cli'));
      run('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', out], source('cli'));
    } else {
      if (group === 'open') for (const step of ['typecheck', 'test']) run('pnpm', ['run', step], source(names[0]));
      for (const name of names) run('pnpm', ['pack', '--pack-destination', out], source(name));
    }
  }
  const packages = names.map(name => inspect(name, out));
  const receipt = { schemaVersion: 1, commit, group, packages };
  const path = join(out, 'manifest.json');
  if (mode !== 'prepare') assert.deepEqual(receipt, JSON.parse(readFileSync(path, 'utf8')));
  if (mode === 'public') for (const item of packages) await verifyPublic(item);
  if (mode === 'prepare') {
    const files = packages.map(p => join(out, p.file));
    // The workflow rebuilds the full SDK graph for testing. Already published
    // dependencies must not be submitted again, even for npm's version checks.
    const selection = process.env.AURA_RELEASE_PACKAGE;
    if (selection) assert.ok(names.includes(selection));
    const candidates = selection ? [files[names.indexOf(selection)]] : files;
    for (const file of candidates) run('npm', ['publish', '--dry-run', '--ignore-scripts', '--registry', registry,
      '--access', 'public', '--tag', 'latest', file], out);
    if (group === 'open') testOpen(files[0]);
    if (group === 'plugin') run(process.execPath, ['scripts/check-plugin-sdk-consumer.mjs', ...files]);
    if (group === 'cli') {
      const clients = ['codex', 'claude', 'cursor'];
      const results = await Promise.all(clients.map(client => new Promise((done, reject) => {
        const child = spawn(process.execPath, ['scripts/test-consumer.mjs', files[0]], {
          cwd: source('cli'), env: { ...process.env, AURA_SKILL_CLIENT: client }, stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('close', code => done({ client, code }));
      })));
      console.log(JSON.stringify(results));
      for (const result of results) assert.equal(result.code, 0, result.client);
    }
    clean();
    assert.deepEqual(names.map(name => inspect(name, out)), packages);
    writeFileSync(path, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(JSON.stringify({ mode, ...receipt }));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
