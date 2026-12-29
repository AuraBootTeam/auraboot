// Unprivileged release preparation and post-approval registry verification.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groups, inspect, verifyPublic } from './toolchain.mjs';

const registry = 'https://registry.npmjs.org';
export function selection(name, version) {
  const group = Object.keys(groups).find(key => groups[key].includes(name));
  assert.ok(group, 'Unsupported package');
  const dir = group === 'cli' ? 'plugins/cli' : 'packages/' + name;
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@auraboot/' + name);
  assert.equal(version, pkg.version, 'Requested version differs from source');
  return { group, pkg };
}

export async function checkRegistry(pkg, request = fetch) {
  const read = async name => {
    const res = await request(registry + '/' + name.replace('/', '%2f'), {
      redirect: 'error', signal: AbortSignal.timeout(30000),
    });
    assert.equal(res.status, 200, name + ' needs an existing package and stage-only trust before OIDC staging');
    const data = await res.json();
    assert.equal(data.name, name);
    return data.versions;
  };
  const versions = await read(pkg.name);
  assert.ok(!Object.hasOwn(versions, pkg.version), 'Version already published');
  for (const [dep, spec] of Object.entries(pkg.dependencies ?? {})) {
    if (!dep.startsWith('@auraboot/')) continue;
    const required = spec === 'workspace:*'
      ? JSON.parse(readFileSync(join('packages', dep.split('/')[1], 'package.json'), 'utf8')).version : spec;
    assert.ok((await read(dep))[required]?.dist?.integrity, dep + '@' + required + ' must be published first');
  }
}

async function main() {
  const { PACKAGE: name, VERSION: version, MODE: mode, INTEGRITY: integrity, RUNNER_TEMP: tmp,
    GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = process.env;
  const { group, pkg } = selection(name, version);
  if (mode === 'verify') {
    assert.match(integrity ?? '', /^sha512-[A-Za-z0-9+/]{86}==$/);
    await verifyPublic({ name: pkg.name, version, integrity, file: 'auraboot-' + name + '-' + version + '.tgz' });
    appendFileSync(summary, 'Verified public latest and SHA-512 for ' + pkg.name + '@' + version + '\n');
    return;
  }
  assert.ok(['prepare', 'stage'].includes(mode));
  if (mode === 'stage') await checkRegistry(pkg);
  const out = join(tmp, 'toolchain');
  for (const action of ['prepare', 'verify']) {
    execFileSync(process.execPath, ['scripts/release/toolchain.mjs', action, group, out], { stdio: 'inherit',
      env: { ...process.env, AURA_RELEASE_PACKAGE: name } });
  }
  const item = inspect(name, out);
  const target = join(tmp, 'selected');
  mkdirSync(target);
  copyFileSync(join(out, item.file), join(target, 'candidate.tgz'));
  copyFileSync(join(out, 'manifest.json'), join(target, 'manifest.json'));
  execFileSync('npm', ['stage', 'publish', './candidate.tgz', '--dry-run', '--ignore-scripts',
    '--access=public', '--tag=latest', '--registry=' + registry], { cwd: target, stdio: 'inherit' });
  appendFileSync(output, 'integrity=' + item.integrity + '\n');
  appendFileSync(summary, ['### ' + item.name + '@' + version, 'Commit: ' + process.env.GITHUB_SHA,
    'Mode: ' + mode, 'SHA-512: `' + item.integrity + '`',
    'This step only prepares a candidate. Approval on npm makes a staged version public. Verify separately.'].join('\n\n') + '\n');
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
