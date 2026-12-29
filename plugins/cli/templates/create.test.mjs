import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('required input, create and persisted values for ' + fixture.model, async () => {
  const { AURA_API_URL: origin, AURA_TEST_TENANT: tenant, AURA_TOKEN: token } = process.env;
  assert.ok(token && tenant && origin && new URL(origin).origin === origin);
  assert.ok(origin.startsWith('https://') || ['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
  async function call(path, payload, expected = [200]) {
    const response = await fetch(origin + '/api/' + path, {
      headers: { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      method: payload ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      body: payload && JSON.stringify({ payload }),
    });
    assert.ok(expected.includes(response.status), path + ' HTTP ' + response.status);
    const result = await response.json();
    if (response.ok) assert.equal(String(result.code), '0');
    return result.data;
  }
  assert.equal(String((await call('auth/me')).user.tenantId), tenant);
  const list = () => call('dynamic/' + fixture.model + '/list?pageSize=100&pageNum=1');
  const create = 'meta/commands/execute/' + fixture.command;
  const before = await list();
  const values = Object.fromEntries(fixture.fields.map(f => [f.code, randomUUID().slice(0, f.length)]));
  for (const field of fixture.fields) {
    const invalid = { ...values };
    delete invalid[field.code];
    await call(create, invalid, [400, 422]);
    assert.equal((await list()).total, before.total);
  }
  const pid = (await call(create, values)).data.recordPid;
  assert.ok(pid);
  const after = await list();
  assert.equal(after.total, before.total + 1);
  const row = after.records.find(r => r.pid === pid);
  assert.ok(row);
  for (const [key, value] of Object.entries(values)) assert.equal(row[key], value);
});
