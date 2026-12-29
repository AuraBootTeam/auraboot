import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selection, checkRegistry } from './npm-candidate.mjs';
import { groups, registryURL } from './toolchain.mjs';

const workflow = readFileSync('.github/workflows/npm-toolchain.yml', 'utf8');
const [build, stage] = workflow.split('\n  stage:\n');
test('dispatch only, safe default, exact package choices and main-only staging', () => {
  assert.deepEqual(workflow.split('\non:\n')[1].split('\npermissions:')[0].match(/^  [\w-]+:/gm), ['  workflow_dispatch:']);
  assert.match(workflow, /options: \[prepare, stage, verify\]\s+default: prepare/);
  assert.ok(workflow.includes('options: [' + Object.values(groups).flat().join(', ') + ']'));
  assert.match(stage, /needs: candidate/);
  assert.match(stage, /refs\/heads\/main.*workflow_dispatch.*inputs.mode == 'stage'/);
  assert.match(stage, /environment: npm-staging/);
  for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) assert.match(action, /^actions\/[\w-]+@[a-f0-9]{40}$/);
});
test('OIDC confined to the staging job without checkout, long-lived tokens or approval', () => {
  assert.doesNotMatch(build, /id-token/);
  assert.match(stage, /id-token: write/);
  assert.doesNotMatch(stage, /checkout|npm install|npm ci|npm run|npm exec/);
  assert.doesNotMatch(workflow, /secrets\.|npm publish|npm stage approve|npm dist-tag/);
  assert.ok(stage.indexOf('openssl dgst -sha512') >= 0 && stage.indexOf('openssl dgst -sha512') < stage.indexOf('npm stage publish'));
  assert.match(stage, /npm stage publish "\$ARCHIVE" --ignore-scripts --access=public --tag=latest --registry=https:\/\/registry.npmjs.org/);
});
test('selection rejects unknown packages and mismatched versions', () => {
  assert.throws(() => selection('../cli', '2.0.0'), /Unsupported/);
  assert.throws(() => selection('cli', 'latest'), /differs/);
});
test('staging requires an existing package, a free version and published SDK dependencies', async () => {
  const pkg = { name: '@auraboot/nav-model', version: '1.2.3', dependencies: { '@auraboot/dsl-types': '1.0.0' } };
  const mock = (versions, deps = {}) => async url => {
    const name = decodeURIComponent(new URL(url).pathname.slice(1));
    return Response.json({ name, versions: name === pkg.name ? versions : deps });
  };
  await assert.rejects(checkRegistry(pkg, async () => new Response(null, { status: 404 })), /existing package/);
  await assert.rejects(checkRegistry(pkg, mock({ '1.2.3': {} })), /already published/);
  await assert.rejects(checkRegistry(pkg, mock({})), /published first/);
  await checkRegistry(pkg, mock({}, { '1.0.0': { dist: { integrity: 'sha512-test' } } }));
});

test('registry URLs accept only one known scoped name', () => {
  for (const key of Object.values(groups).flat()) {
    assert.equal(registryURL('@auraboot/' + key), 'https://registry.npmjs.org/@auraboot%2f' + key);
  }
  for (const invalid of ['@auraboot/cli/extra', '@auraboot/cli%2fother', '@other/cli', '@auraboot/cli?x']) {
    assert.throws(() => registryURL(invalid), /Unsupported registry package/);
  }
});
