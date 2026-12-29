import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { api } from '../examples/procurement/bridge.mjs';

const { AURA_API_URL, AURA_TEST_TENANT: tenant, AURA_TOKEN: admin } = process.env;
assert.equal(process.env.AURA_UPGRADE_WRITE, 'yes');
const client = api(AURA_API_URL, tenant);
await client.identify(admin);
const root = mkdtempSync(join(tmpdir(), 'role-upgrade-'));
const ns = 'ru' + randomUUID().slice(0, 8);
const role = ns + '_buyer';
const [read, edit] = ['read', 'edit'].map((a) => ns.toUpperCase() + '.order.' + a);
mkdirSync(join(root, 'config'));
function save(path, value) {
  writeFileSync(join(root, path + '.json'), JSON.stringify(value));
}
function release(version, permissions) {
  save('plugin', {
    pluginId: 'org.example.' + ns,
    namespace: ns,
    displayName: ns,
    version,
    pluginType: 'config',
    dslVersion: 1,
  });
  save('config/roles', [{ code: role, 'name:zh-CN': '测试采购员', 'name:en': 'Test buyer', permissions }]);
  save(
    'config/permissions',
    [read, edit].map((code) => ({ code, 'name:zh-CN': code, 'name:en': code, resourceType: 'operation' })),
  );
}
function cli(mode, opts = [], ok = true) {
  const r = spawnSync(
    process.execPath,
    ['plugins/cli/dist/index.js', '--json', 'plugin', mode, root, '--expect-tenant', tenant, ...opts],
    { encoding: 'utf8', timeout: 60000 },
  );
  const data = JSON.parse(r.stdout);
  assert.equal(data.ok, ok, JSON.stringify(data.errors));
  return data;
}
function apply(plan, sync = false, ok = true) {
  return cli('apply', ['--yes', '--approve', plan.planDigest, ...(sync ? ['--sync-role-grants'] : [])], ok);
}
release('1.0.0', [read]);
apply(cli('plan'));
const account = {
  email: randomUUID() + '@fixture.test',
  name: 'Upgrade sample',
  password: randomUUID() + 'Aa3!',
};
const member = (
  await client.request(admin, '/api/meta/commands/execute/admin:create_member', {
    payload: { ...account, roleCodes: [role] },
  })
).data.memberPid;
try {
  const login = await fetch(AURA_API_URL + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(account),
    redirect: 'error',
  });
  const jwt = (await login.json()).data.jwt;
  const check = async (expected) =>
    assert.deepEqual(
      (await client.identify(jwt)).filter((p) => [read, edit].includes(p)).sort(),
      [...expected].sort(),
    );
  await check([read]);
  release('1.1.0', [read, edit]);
  const plan = cli('plan');
  const step = plan.steps[0];
  assert.equal(step.blocked, false, JSON.stringify(step));
  assert.equal(step.grantUpgrades.length, 1);
  assert.match(apply(plan, false, false).errors[0].message, /sync-role-grants/);
  await check([read]);
  const body = {
    tenant,
    pluginId: step.pluginId,
    pluginPid: step.pluginPid,
    version: step.installed,
    changes: step.grantUpgrades,
  };
  const endpoint = '/api/plugins/role-grants/upgrade';
  await client.request(jwt, endpoint, body, 403);
  await client.request(admin, endpoint, { ...body, tenant: 'wrong' }, 403);
  // A failure after the first role was written must roll back both bindings and the receipt.
  const invalid = { ...step.grantUpgrades[0], code: ns + '_unknown' };
  const failed = await fetch(AURA_API_URL + endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, changes: [...step.grantUpgrades, invalid] }),
  });
  assert.equal(failed.ok, false);
  assert.equal(cli('plan').planDigest, plan.planDigest);
  await check([read]);
  apply(plan, true);
  await check([read, edit]);
  assert.equal(cli('verify').verified, true);
  assert.equal(apply(plan, true, false).ok, false);
  release('1.2.0', [edit]);
  apply(cli('plan'), true);
  await check([edit]);
  assert.deepEqual(apply(cli('plan'), true).applied, []);
  // Reproduce an older import that committed the version but preserved the original role.
  release('1.2.1', [read, edit]);
  const legacy = spawnSync(process.execPath, ['plugins/cli/dist/index.js','--json','plugin','import',root,
    '--yes','--conflict-strategy','overwrite_safe'], {encoding:'utf8',timeout:60000});
  assert.equal(legacy.status,0);
  await check([edit]);
  const repair = cli('plan');
  assert.equal(repair.steps[0].installed, '1.2.1');
  assert.equal(repair.steps[0].grantUpgrades.length,1);
  apply(repair,true);
  await check([read,edit]);
  assert.equal(cli('verify').verified,true);
  const rolePath = '/api/roles/' + step.grantUpgrades[0].rolePid + '/permissions';
  await client.request(admin, rolePath, []);
  await check([]);
  release('1.3.0', [read, edit]);
  const drift = cli('plan');
  assert.deepEqual(drift.steps[0].grantDrift, [role]);
  assert.equal(drift.steps[0].blocked, true);
  apply(drift, true, false);
  await check([]);
  console.log(
    'PASS existing session grant, revoke, batch rollback, same-version repair, idempotence, denied member, tenant mismatch, stale plan and manual revocation preservation',
  );
} finally {
  await client.request(admin, '/api/meta/commands/execute/admin:suspend_member', {
    targetRecordPid: member,
    data: { reason: 'End of upgrade test' },
  });
  assert.equal((await client.request(admin, '/api/tenant/members/' + member)).status, 'suspended');
  rmSync(root, { recursive: true });
}
