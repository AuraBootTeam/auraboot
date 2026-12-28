// Only use disposable tenants. The generated plugin and its test rows remain installed.
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fixture } from './agent-upgrade-fixture.mjs';
import { connect } from '../plugins/cli/dist/commands/delivery.js';
import { migrateData } from '../plugins/cli/dist/commands/data-migration.js';

const { AURA_TEST_TENANT: expectTenant, AURA_REPLAY_TENANT: other, AURA_REPLAY_TOKEN: token } = process.env;
assert.equal(process.env.AURA_UPGRADE_WRITE, 'yes');
assert.ok(token && other && other !== expectTenant);
const client = await connect({ expectTenant });
const replay = await connect({ expectTenant: other, token });
const root = mkdtempSync(join(tmpdir(), 'aura-upgrade-'));
const prefix = 'up' + randomBytes(4).toString('hex');
const f = fixture(root, prefix, false);
const args = [f.dir, '--dependency', f.dependency, '--expect-tenant', expectTenant];
function cli(mode, options = [], ok = true) {
  const { status, stdout } = spawnSync(
    process.execPath,
    ['plugins/cli/dist/index.js', '--json', 'plugin', mode, ...args, ...options],
    { encoding: 'utf8', timeout: 90000 },
  );
  const result = JSON.parse(stdout);
  assert.equal(result.ok, ok, JSON.stringify(result.errors));
  assert.equal(status, ok ? 0 : 1);
  return result;
}
const apply = (plan) => cli('apply', ['--approve', plan.planDigest, '--yes']);
const rows = async () => (await client.request('/api/dynamic/' + f.model + '/list')).records;
const create = (name) =>
  client.request('/api/meta/commands/execute/' + f.create, { payload: { [f.from]: name } });
async function isolated() {
  assert.ok(!(await replay.request('/api/plugins')).some((p) => p.namespace.startsWith(prefix)));
}
await isolated();
const first = cli('diff');
assert.ok(first.steps.every((s) => !s.installed));
assert.equal(cli('apply', ['--dry-run']).planDigest, first.planDigest);
assert.equal(apply(first).applied.length, 2);
for (const name of ['First', 'Second']) await create(name);
const original = await rows();
assert.equal(original.length, 2);
fixture(root, prefix, true);
const upgrade = cli('plan');
assert.equal(upgrade.steps[0].pending, false);
assert.ok(upgrade.steps[1].changes.some((c) => c.type === 'field' && c.action === 'create'));
cli('apply', ['--approve', first.planDigest, '--yes'], false);
assert.equal(apply(upgrade).applied.length, 1);
assert.deepEqual(await rows(), original);
assert.deepEqual(apply(cli('verify')).applied, []);
console.log('Verified dependency order, stale plan refusal, additive upgrade, historical rows and no-op.');
const backup = join(root, 'private.json');
const options = { ...f, dependency: [f.dependency], expectTenant, backup, yes: true };
const preview = await migrateData(f.dir, { ...options, dryRun: true }, false);
assert.equal(preview.count, 2);
const migrate = [
  '--model',
  f.model,
  '--command',
  f.command,
  '--from',
  f.from,
  '--to',
  f.to,
  '--backup',
  backup,
];
const real = globalThis.fetch;
let calls = 0;
try {
  globalThis.fetch = (url, init) => {
    if (init?.method === 'POST' && ++calls === 2) {
      const body = JSON.parse(init.body);
      body.expectedVersion++;
      init.body = JSON.stringify(body);
    }
    return real(url, init);
  };
  await assert.rejects(
    migrateData(f.dir, { ...options, approve: preview.backupDigest }, false),
    /Verified 1 rows.*HTTP 409/,
  );
} finally {
  globalThis.fetch = real;
}
assert.equal(statSync(backup).mode & 0o777, 0o600);
assert.equal((await rows()).filter((r) => r[f.to]).length, 1);
const restore = cli('restore-data', [...migrate, '--dry-run']);
assert.equal(restore.backupDigest, preview.backupDigest);
assert.equal(cli('restore-data', [...migrate, '--yes', '--approve', preview.backupDigest]).written, 1);
assert.ok(
  (await rows()).every(
    (r) => r[f.to] == null && original.some((o) => o.pid === r.pid && o[f.from] === r[f.from]),
  ),
);
await create('After recovery');
migrate[migrate.length - 1] = backup + '.second';
const second = cli('migrate-data', [...migrate, '--dry-run']);
assert.equal(cli('migrate-data', [...migrate, '--yes', '--approve', second.backupDigest]).written, 3);
assert.equal(cli('migrate-data', [...migrate, '--dry-run']).count, 0);
assert.ok((await rows()).every((r) => r[f.from] === r[f.to]));
const fieldsFile = join(f.dir, 'config', 'fields.json');
const fields = JSON.parse(readFileSync(fieldsFile));
fields[0].constraints.maxLength = 40;
writeFileSync(fieldsFile, JSON.stringify(fields));
assert.ok(cli('verify', [], false).steps[1].blocked);
await isolated();
rmSync(root, { recursive: true });
console.log(
  'Verified HTTP 409 after first write, private backup, restoration, new writes, three migrated rows, drift and second tenant isolation.',
);
