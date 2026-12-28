// Opt-in. Creates and suspends one run-owned test member in an isolated tenant.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const { AURA_API_URL: base, AURA_TOKEN: admin, AURA_SECOND_TOKEN: other,
  AURA_TEST_TENANT: tenant, AURA_TEST_MODEL: model } = process.env;
assert.ok(base && admin && other && tenant && model, 'Set the five live test variables described in README.md');
const url = new URL(base);
assert.ok(url.origin === base && ['localhost', '127.0.0.1'].includes(url.hostname), 'Use an isolated local test server');
async function request(token, path, data) {
  const response = await fetch(base + path, { method: data ? 'POST' : 'GET', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, path + ' HTTP ' + response.status);
  const body = await response.json();
  assert.equal(String(body.code), '0', path + ' failed');
  return body.data;
}
const me = token => request(token, '/api/auth/me');
assert.equal(String((await me(admin)).user.tenantId), tenant);
const secondary = (await me(other)).user.tenantId;
assert.ok(secondary && String(secondary) !== tenant);
const dir = mkdtempSync(join(tmpdir(), 'aura-mcp-'));
const tag = randomUUID().replaceAll('-', '').slice(0, 12);
const probe = { code: 'dx_probe_' + tag, displayName: 'Test preview ' + tag, dryRun: true };
const query = { name: 'query_existing_models', arguments: { keyword: model, limit: 20 } };
const content = result => result.content[0].text;
const visible = result => !result.isError && JSON.parse(content(result)).records.some(row => row.code === model);
async function session(token, profile, exercise) {
  const client = new Client({ name: 'oss-consumer', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, stderr: 'ignore',
    args: [resolve(import.meta.dirname, '../dist/index.js'), 'mcp', 'serve', ...(profile ? ['--profile', profile] : [])],
    env: { HOME: dir, AURA_TOKEN: token, AURA_API_URL: base } });
  try {
    await client.connect(transport);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    assert.ok(names.includes('query_dsl_schema') && !names.includes('import_plugin'));
    assert.equal(names.includes('create_model'), profile === 'dsl-authoring');
    await exercise(client);
  } finally { await client.close(); }
}
const command = (name, data) => request(admin, '/api/meta/commands/execute/admin:' + name, data);
const account = { email: 'dx-' + tag + '@fixture.test', name: 'Agent test ' + tag, password: randomUUID() + 'Ax1!' };
let member;
async function suspend() {
  const pid = member;
  await command('suspend_member', { targetRecordPid: pid, data: { reason: 'End of isolated MCP test' } });
  assert.equal((await request(admin, '/api/tenant/members/' + pid)).status, 'suspended');
  member = undefined;
}
try {
  await session(admin, null, async client => {
    assert.ok(visible(await client.callTool(query)), 'Expected a model visible in the test tenant');
    assert.equal((await client.callTool({ name: 'create_model', arguments: probe })).isError, true);
  });
  await session(other, null, async client => {
    const result = await client.callTool(query);
    if (result.isError) {
      const response = await fetch(base + '/api/meta/models', { headers: { Authorization: 'Bearer ' + other } });
      assert.equal(response.status, 403);
    } else assert.ok(!visible(result));
  });
  const created = await command('create_member', { payload: account });
  member = created.data.memberPid;
  assert.ok(member);
  const token = (await request('', '/api/auth/login', account)).jwt;
  const user = await me(token);
  assert.equal(String(user.user.tenantId), tenant);
  assert.equal(user.user.email, account.email);
  assert.ok(!user.permissions.permissionCodes.includes('meta.model.create'));
  await session(token, 'dsl-authoring', async client => {
    assert.ok(visible(await client.callTool(query)));
    const preview = await client.callTool({ name: 'create_model', arguments: probe });
    assert.equal(JSON.parse(content(preview)).dryRun, true);
    const denied = await client.callTool({ name: 'create_model', arguments: { ...probe, dryRun: false } });
    assert.equal(denied.isError, true);
    assert.match(content(denied), /permission_denied/);
    const records = await request(admin, '/api/meta/models?keyword=' + probe.code);
    assert.ok(!records.records.some(row => row.code === probe.code));
    await suspend();
    assert.equal((await client.callTool(query)).isError, true, 'Revoked member still reads models');
    const audit = readFileSync(join(dir, '.aura/mcp-audit.log'), 'utf8');
    for (const value of [token, admin, other, account.password]) assert.ok(!audit.includes(value));
    const rows = audit.trim().split('\n').map(line => JSON.parse(line)).filter(row => String(row.tenantId) === tenant);
    assert.ok(rows.some(row => row.tool === 'create_model' && row.success));
    assert.ok(rows.some(row => row.tool === 'create_model' && !row.success));
    assert.ok(rows.some(row => row.tool === query.name && !row.success));
  });
  console.log('S08 PASS: profiles, tenant isolation, dry run, write denial, live revocation and audit');
} finally {
  if (member) await suspend();
  rmSync(dir, { recursive: true, force: true });
}
