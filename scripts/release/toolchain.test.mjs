import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { verifyPublic } from './toolchain.mjs';

const item = {
  name: '@auraboot/cli', version: '2.0.0', file: 'auraboot-cli-2.0.0.tgz', bytes: 4,
  integrity: 'sha512-' + createHash('sha512').update('demo').digest('base64'),
};
const tarball = 'https://registry.npmjs.org/@auraboot/cli/-/cli-2.0.0.tgz';
function registry({ latest = item.version, integrity = item.integrity, url = tarball, bytes = 'demo' } = {}) {
  return async (address, options) => {
    assert.equal(options.redirect, 'error');
    if (address === tarball) return new Response(bytes);
    assert.equal(address, 'https://registry.npmjs.org/@auraboot%2fcli');
    return Response.json({
      'dist-tags': { latest }, versions: { [item.version]: { dist: { tarball: url, integrity } } },
    });
  };
}
test('checks the tag, public URL, metadata and exact archive', async () => {
  await verifyPublic(item, registry());
  for (const change of [{ latest: '1.0.0' }, { integrity: 'bad' }, { url: 'https://example.org' },
    { bytes: 'diff' }, { bytes: 'truncated' }]) await assert.rejects(verifyPublic(item, registry(change)));
  await assert.rejects(verifyPublic(item, async () => new Response(null, { status: 404 })), /404/);
});
test('rejects accidental writes and unknown groups', () => {
  for (const args of [['publish', 'cli'], ['prepare', 'unknown']]) {
    const result = spawnSync(process.execPath, ['scripts/release/toolchain.mjs', ...args, '.'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
  }
});
test('no fallback to a checkout when a consumer install is requested', () => {
  const result = spawnSync(process.execPath, ['examples/procurement/cli-entry.mjs'], {
    encoding: 'utf8', env: { AURA_CLI_PROJECT: 'relative' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /absolute consumer/);
});
