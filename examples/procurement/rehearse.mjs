import { runSuite } from './run-suite.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { build } from './build-full.mjs';
import { withActors, purchaseCycle, evaluate } from './full-cycle.mjs';
import { api } from './bridge.mjs';

const {
  AURA_TEST_TENANT: tenant,
  AURA_API_URL: origin,
  AURA_TOKEN: admin,
  AURA_REPLAY_TOKEN: other,
  AURA_REPLAY_TENANT: second,
} = process.env;
assert.equal(process.env.AURA_PROCUREMENT_WRITE, 'yes');
const client = api(origin, tenant);
await client.identify(admin);
if (other || second) {
  assert.notEqual(tenant, second);
  await api(origin, second).identify(other);
}
const sandbox = process.argv.includes('--award-suite');
if (sandbox) assert.ok(other && second, 'Provide a second tenant for the award suite');
const root = mkdtempSync(join(tmpdir(), 'aura-procurement-'));
const ns = 'pp' + randomBytes(3).toString('hex');
function cli(mode, dir, ...args) {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('../../plugins/cli/dist/index.js', import.meta.url)),
      '--json',
      'plugin',
      mode,
      dir,
      '--expect-tenant',
      tenant,
      ...args,
    ],
    { encoding: 'utf8', maxBuffer: 8000000 },
  );
  assert.equal(result.status, 0, mode + ' ' + result.stdout.slice(-450) + result.stderr.slice(-320));
  return JSON.parse(result.stdout);
}
function install(dir, previous = null) {
  const plan = cli('plan', dir);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].installed, previous);
  assert.equal(plan.steps[0].blocked, false);
  cli('apply', dir, '--yes', '--approve', plan.planDigest);
  assert.equal(cli('verify', dir).verified, true);
  return plan.steps[0].changes;
}
async function absent(token, m) {
  const result = await fetch(
    origin + '/api/plugins/' + m.pluginId + '/rules/' + m.namespace + '_route/evaluate',
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: m.version, facts: { [m.namespace + '_total']: 200 } }),
    },
  );
  assert.equal(result.status, 404);
}
async function uninstallProbe() {
  const dir = join(root, 'probe'),
    m = build(dir, ns + 'x');
  delete m.metadata;
  m.requiredPermissions = ['meta.command.execute'];
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(m));
  for (const f of [
    'commands',
    'roles',
    'permissions',
    'pages',
    'menus',
    'models',
    'bindings',
    'fields',
    'dicts',
  ])
    rmSync(join(dir, 'config', f + '.json'));
  install(dir);
  const [{ pluginPid }] = cli('verify', dir).steps;
  assert.ok(pluginPid);
  const url = origin + '/api/plugins/' + pluginPid + '/uninstall';
  const request = async (body) => {
    const response = await fetch(url + (body ? '' : '/preview'), {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const preview = await request();
  assert.equal(preview.pluginId, m.pluginId);
  assert.equal(preview.policyKeys.length, 3);
  assert.equal(preview.totalResources, 3);
  assert.equal((await request({ removeData: false })).deletedCount, 3);
  await absent(admin, m);
  assert.equal((await request()).totalResources, 0);
}
try {
  await uninstallProbe();
  const dir = join(root, 'initial'),
    next = join(root, 'next');
  const v1 = build(dir, ns, '1.0.0', sandbox),
    v2 = build(next, ns, '1.1.0', sandbox);
  const types = [...new Set(install(dir).map((x) => x.type))];
  if (other) await absent(other, v1);
  await withActors(ns, async (client, actors) => {
    const check = (total, time) => evaluate(client, actors.reviewer, v1, total, time);
    assert.equal((await check(99, 35)).route, 'standard');
    assert.equal((await check(100, 29)).warnings.length, 0);
    assert.equal((await check(100, 30)).warnings.length, 1);
    assert.equal((await check(100, 60)).breached, true);
    await evaluate(client, actors.reviewer, v1, undefined, 0, 422);
    await evaluate(client, actors.reviewer, v1, 200, -1, 422);
    const before = await check(200, 35);
    assert.equal(before.deadlineMinutes, 60);
    assert.equal(before.breached, false);
    const totals = await purchaseCycle(client, actors, v1);
    const inventory = () =>
      Promise.all(
        ['supplier', 'material', 'award', 'split', 'parcel'].map(async (model) => {
          const result = await client.request(
            actors.buyer,
            '/api/dynamic/' + ns + '_' + model + '/list?pageNum=1&pageSize=100',
          );
          assert.ok(!result.hasNext);
          return result.records.map((r) => r.pid).sort();
        }),
      );
    const baseline = sandbox ? await inventory() : undefined;
    function negative(reason, created) {
      assert.throws(
        () => runSuite(ns, actors, dir),
        (error) => {
          assert.match(error.message, reason);
          assert.ok(error.message.includes('"created":' + created + ','), 'Unexpected fixture count');
          assert.match(error.message, /"remaining":0/);
          return true;
        },
      );
    }
    if (sandbox) {
      runSuite(ns, actors, dir, 2);
      assert.deepEqual(await inventory(), baseline);
      const file = join(dir, 'award-suite.json'),
        original = readFileSync(file, 'utf8'),
        sample = JSON.parse(original);
      sample.checks[0].value++;
      writeFileSync(file, JSON.stringify(sample));
      try {
        negative(/Readback mismatch for split1/, sample.rows.length);
      } finally {
        writeFileSync(file, original);
      }
      assert.deepEqual(await inventory(), baseline);
    }
    const payments = () =>
      client.request(actors.cashier, '/api/dynamic/' + ns + '_payment/list?pageNum=1&pageSize=100');
    const original = await payments();
    assert.equal(original.records.length, 1);
    const updates = install(next, v1.version);
    assert.deepEqual(updates.map((x) => x.type).sort(), ['rule', 'sla_config']);
    await evaluate(client, actors.reviewer, v2, 200, 35, 409, v1.version);
    const after = await evaluate(client, actors.reviewer, v2, 200, 35);
    assert.equal(after.deadlineMinutes, 30);
    assert.equal(after.warnings.length, 2);
    assert.equal(after.breached, true);
    assert.deepEqual((await payments()).records, original.records);
    if (sandbox) {
      negative(/route\/evaluate expected 200 got 409/, 0);
      assert.deepEqual(await inventory(), baseline);
    }
    const plan = cli('plan', next);
    assert.equal(plan.verified, true);
    console.log(
      JSON.stringify({
        ns,
        types,
        totals,
        before,
        after,
        updates,
        otherTenant: other ? '404' : 'skipped',
        uninstalledPolicies: 3,
        ...(sandbox ? { wrongTotalCleanup: true, staleSuiteWrites: 0, unchangedInventories: 5 } : {}),
      }),
    );
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}
