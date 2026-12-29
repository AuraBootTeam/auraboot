// Compare the publishable archive with a clean compilation and the checked-in public interface.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'plugins/cli');
const text = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(text(path));
const list = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
  .map(f => join(f.parentPath ?? f.path, f.name).slice(dir.length + 1)).sort();

export function verifyBundle(dir, built) {
  const manifest = json(join(cli, 'package.json'));
  const { version } = manifest;
  assert.deepEqual(json(join(dir, 'package.json')), manifest, 'package metadata');
  const lock = json(join(cli, 'package-lock.json'));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  for (const [source, packaged] of [[built, 'dist'], [join(cli, 'templates'), 'templates'], [join(root, 'plugins/schemas'), 'schemas'], [join(cli, 'skills'), 'skills']]) {
    const target = join(dir, packaged);
    const files = list(source);
    assert.deepEqual(list(target), files, packaged + ' inventory');
    for (const file of files) {
      assert.ok(readFileSync(join(target, file)).equals(readFileSync(join(source, file))), packaged + '/' + file);
    }
  }
  for (const doc of ['README.md', 'CHANGELOG.md', 'LIFECYCLE.md']) assert.equal(text(join(dir, doc)), text(join(cli, doc)), doc);
  for (const file of ['program', 'mcp/server', 'mcp/http-server', 'mcp/client']) {
    const js = text(join(dir, 'dist', file + '.js'));
    assert.ok(js.includes(file === 'program' ? ".version('" + version + "')" : "version: '" + version + "'"), 'version in ' + file);
  }
  const docs = text(join(dir, 'README.md'));
  assert.ok(text(join(dir, 'CHANGELOG.md')).includes('## ' + version + ' '));
  for (const file of ['LICENSE.txt', 'NOTICE', 'LICENSE-SCOPE.md', 'LICENSE-LEGACY-2.0.txt']) {
    assert.equal(text(join(dir, file)), text(join(root, file)), file);
  }
  const skills = list(join(dir, 'skills')).filter(f => f.endsWith('/SKILL.md'));
  assert.ok(skills.length > 0 && docs.includes('the ' + skills.length + ' bundled skills'));
  for (const file of skills) {
    const name = file.split('/')[0];
    const content = text(join(dir, 'skills', file));
    assert.ok(content.startsWith('---\nname: ' + name + '\ndescription: ') && content.includes('\n## '), file);
    assert.ok(docs.includes(name), 'Missing skill index entry ' + name);
  }
  for (const route of ['schema list', 'plugin validate', 'test plan', 'test generate', 'test run', 'plugin deps', 'plugin plan',
    'plugin verify', 'plugin migrate-data', 'plugin restore-data', 'diagnose command', 'trace', 'skills find', 'doctor --development']) {
    assert.ok(docs.includes('aura ' + route), 'Missing public command ' + route);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const temp = mkdtempSync(join(tmpdir(), 'aura-release-'));
  try {
    const built = join(temp, 'compiled');
    const dir = join(temp, 'package');
    const run = (cmd, args) => execFileSync(cmd, args, { cwd: cli, encoding: 'utf8', timeout: 120000 });
    run('node_modules/.bin/tsc', ['--outDir', built]);
    const [pack] = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temp]));
    run('tar', ['-xzf', join(temp, pack.filename), '-C', temp]);
    verifyBundle(dir, built);
    const cases = ['templates/create.test.mjs', 'schemas/dsl-registry.json', 'skills/auraboot-testing/SKILL.md', 'dist/index.js', 'README.md', 'package.json', 'LICENSE.txt', 'NOTICE'];
    for (const file of cases) {
      const path = join(dir, file);
      const original = text(path);
      writeFileSync(path, file === 'package.json' ? JSON.stringify({ ...json(path), version: '0.0.0' }) : original + 'changed');
      assert.throws(() => verifyBundle(dir, built), undefined, file);
      writeFileSync(path, original);
    }
    console.log('Verified ' + pack.filename + ' and ' + cases.length + ' drift controls.');
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
