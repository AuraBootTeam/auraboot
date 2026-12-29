import { cliEntry } from './cli-entry.mjs';
// Opt-in fixture for an isolated development tenant. Never print generated credentials.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { api } from './bridge.mjs';

const { AURA_TOKEN: admin, AURA_API_URL, AURA_TEST_TENANT, POFX_ALLOW_WRITE } = process.env;
assert.equal(POFX_ALLOW_WRITE, 'yes');
const client = api(AURA_API_URL, AURA_TEST_TENANT);
await client.identify(admin);
const created = [];
const env = { AURA_API_URL, AURA_TEST_TENANT, POFX_ALLOW_WRITE };
try {
  for (const role of ['buyer', 'reviewer']) {
    const account = {
      email: randomUUID() + '@fixture.test',
      name: 'Sample ' + role,
      password: randomUUID() + 'Aa4!',
    };
    const member = await client.request(admin, '/api/meta/commands/execute/admin:create_member', {
      payload: { ...account, roleCodes: ['pofx_' + role] },
    });
    assert.ok(member.data.memberPid);
    created.push(member.data.memberPid);
    const resp = await fetch(AURA_API_URL + '/api/auth/login', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(account),
    });
    assert.equal(resp.status, 200);
    const jwt = (await resp.json()).data.jwt;
    await client.identify(jwt);
    env['POFX_' + role.toUpperCase()] = jwt;
  }
  const generated = process.argv[2] === '--generated';
  if (generated)
    Object.assign(env, {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      AURA_TEST_AUTHOR: env.POFX_BUYER,
      AURA_TEST_REVIEWER: env.POFX_REVIEWER,
      PLAYWRIGHT_BASE_URL: process.env.PLAYWRIGHT_BASE_URL,
      PW_STORAGE_DIR: process.env.PW_STORAGE_DIR,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
    });
  const result = spawnSync(
    process.execPath,
    generated
      ? [
          cliEntry,
          'test',
          'run',
          'examples/procurement',
          '--model',
          'pofx_request',
          '--out',
          'web-admin/.aura-tests/approval',
          '--yes',
        ]
      : ['--test', fileURLToPath(new URL('acceptance.test.mjs', import.meta.url))],
    { env, stdio: 'inherit', timeout: 120000 },
  );
  assert.equal(result.status, 0);
} finally {
  const cleanup = await Promise.allSettled(
    created.map(async (pid) => {
      await client.request(admin, '/api/meta/commands/execute/admin:suspend_member', {
        targetRecordPid: pid,
        data: { reason: 'End of purchase fixture' },
      });
      assert.equal((await client.request(admin, '/api/tenant/members/' + pid)).status, 'suspended');
    }),
  );
  assert.ok(
    cleanup.every((item) => item.status === 'fulfilled'),
    'Review sample member suspension in the test tenant.',
  );
}
