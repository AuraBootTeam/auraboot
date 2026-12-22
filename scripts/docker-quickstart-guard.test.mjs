import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installAgentGitHooks } from './install-agent-git-hooks.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'quickstart-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('retry transient resolution only, preserving the final status', t => {
  const cwd = fixture(t);
  writeFileSync(join(cwd, 'sleep'), '#!/bin/sh\necho "$1" >> delays\n');
  chmodSync(join(cwd, 'sleep'), 0o755);
  const run = script => spawnSync('bash', [join(root, 'platform/gradle/retry-download.sh'), 'bash', '-c', script],
    { cwd, encoding: 'utf8', env: { ...process.env, PATH: cwd + ':' + process.env.PATH } });
  const failure = 'echo "could not resolve plugin artifact" >&2; exit 17';
  assert.equal(run('echo "Compilation failed"; exit 2').status, 2);
  assert.equal(run('echo "Could not GET url. Received status code 403"; exit 3').status, 3);
  assert.equal(run('test -f delays && exit 0; ' + failure).status, 0);
  assert.equal(run(failure).status, 17);
  assert.equal(readFileSync(join(cwd, 'delays'), 'utf8'), '5\n5\n10\n');
});

test('hook reads the index, checks a capture and preserves unmanaged hooks', t => {
  const cwd = fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q');
  git('config', 'core.hooksPath', '.git/hooks');
  const snapshot = 'contracts/internal-web-admin/openapi.json';
  const types = 'web-admin/app/generated/internal-api/schema.d.ts';
  const java = 'platform/src/main/java/PaperLayout.java';
  for (const file of [snapshot, types, java, 'scripts/internal-api/staged.mjs']) {
    mkdirSync(join(cwd, file, '..'), { recursive: true });
  }
  for (const file of [snapshot, types]) copyFileSync(join(root, file), join(cwd, file));
  const check = 'scripts/internal-api/staged.mjs';
  writeFileSync(join(cwd, check), `import '${new URL('./internal-api/staged.mjs', import.meta.url).href}';`);
  const hook = join(cwd, '.git/hooks/pre-commit');
  installAgentGitHooks(cwd);
  const run = (env = {}) => spawnSync(hook, [], { cwd, encoding: 'utf8', env: { ...process.env, AURA_INTERNAL_API_CAPTURE: '', ...env } });
  git('add', '.');
  writeFileSync(join(cwd, types), 'stale');
  assert.equal(run().status, 0);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  git('add', types);
  assert.match(run().stderr, /types are stale/);
  git('restore', '--staged', types);
  for (const declaration of ['public record Plot(boolean legend) {}', '@PostMapping("/quality")']) {
    writeFileSync(join(cwd, java), declaration);
    git('add', java);
    writeFileSync(join(cwd, java), '// unrelated');
    assert.match(run().stderr, /API declaration changed/);
  }
  const env = { AURA_INTERNAL_API_CAPTURE: snapshot };
  assert.equal(run(env).status, 0);
  const doc = JSON.parse(readFileSync(join(cwd, snapshot)));
  doc.info.title += ' changed';
  writeFileSync(join(cwd, snapshot), JSON.stringify(doc));
  assert.match(run(env).stderr, /contract drift/);
  writeFileSync(hook, 'custom');
  installAgentGitHooks(cwd);
  assert.equal(readFileSync(hook, 'utf8'), 'custom');
});
