import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Hermetic shell/API contract only. This fixture does not prove product installation.
async function runQuickstart(spaces, args = [], envOverrides = {}, initialized = true) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    const body = input ? JSON.parse(input) : null;
    calls.push({ path: req.url, authorization: req.headers.authorization, body });
    let result;
    if (req.url === '/api/bootstrap/status') result = { code: '0', data: { initialized } };
    else if (req.url === '/api/bootstrap/setup') result = { code: '0', data: { success: true } };
    else if (req.url === '/api/auth/login') result = { code: '0', data: { jwt: 'fixture-onboarding-token' } };
    else if (req.url === '/api/tenant-selection/my-spaces') result = { code: '0', data: spaces };
    else if (req.url === '/api/tenant-selection/process') {
      assert.equal(body.tenantId, '365088088063610880');
      assert.equal(body.action, 'select');
      result = { code: '0', data: { jwt: 'fixture-business-token', tenantId: body.tenantId } };
    } else if (req.url === '/api/plugins/import/import-directory-sync') {
      result = { success: req.headers.authorization === 'Bearer fixture-business-token' };
    } else if (req.url === '/api/plugins/import/verify-reference-integrity') {
      result = { valid: req.headers.authorization === 'Bearer fixture-business-token' };
    } else { res.statusCode = 404; result = { error: 'unexpected fixture route' }; }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(result));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const script = process.env.AURA_QUICKSTART_TEST_SCRIPT || fileURLToPath(new URL('./quickstart.sh', import.meta.url));
    const child = spawn('bash', [script, ...args], { env: { ...process.env, BACKEND_URL: `http://127.0.0.1:${server.address().port}`, ADMIN_EMAIL: 'fixture-admin@example.test', ADMIN_PASSWORD: 'fixture-private-password', AURA_ADMIN_TENANT_ID: '', NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1', FRONTEND_BASE_URL: '', ...envOverrides } });
    let output = ''; child.stdout.on('data', chunk => output += chunk); child.stderr.on('data', chunk => output += chunk);
    const code = await new Promise((resolve, reject) => { child.on('exit', resolve); child.on('error', reject); });
    return { code, output, calls, baseURL: `http://127.0.0.1:${server.address().port}` };
  } finally { await new Promise(resolve => server.close(resolve)); }
}
const business = { tenantId: '365088088063610880', spaceType: 'business' };
test('quickstart selects the exact business space before all plugin imports and does not print secrets', async () => {
  const result = await runQuickstart([{ tenantId: '1', spaceType: 'platform' }, business]);
  assert.equal(result.code, 0, result.output);
  const imports = result.calls.filter(call => call.path === '/api/plugins/import/import-directory-sync');
  assert.deepEqual(imports.map(call => call.body.path.split('/').at(-1)),
    ['core-meta', 'platform-admin', 'core-decisionops', 'page-manager', 'org-management', 'showcase']);
  assert.ok(!imports.some(call => /core-aurabot|agent-control-plane/.test(call.body.path)));
  assert.ok(result.output.includes(`${result.baseURL} `));
  assert.ok(imports.every(call => call.authorization === 'Bearer fixture-business-token'));
  assert.ok(result.calls.findIndex(call => call.path === '/api/tenant-selection/process') < result.calls.findIndex(call => call.path === '/api/plugins/import/import-directory-sync'));
  for (const secret of ['fixture-private-password', 'fixture-onboarding-token', 'fixture-business-token']) assert.ok(!result.output.includes(secret));
});
test('quickstart refuses ambiguous business memberships before any plugin writes', async () => {
  const result = await runQuickstart([business, { tenantId: '2', spaceType: 'business' }]);
  assert.notEqual(result.code, 0);
  assert.match(result.output, /exactly one business space/);
  assert.equal(result.calls.filter(call => call.path.startsWith('/api/plugins/import/')).length, 0);
  assert.ok(!result.output.includes('fixture-private-password'));
});

test('project delivery opt-in imports the template with a business-space session', async () => {
  const result = await runQuickstart([business], ['--project-delivery']);
  assert.equal(result.code, 0, result.output);
  const imports = result.calls.filter(call => call.path === '/api/plugins/import/import-directory-sync');
  assert.equal(imports.length, 6);
  assert.ok(imports.at(-1).body.path.endsWith('/customer-delivery-extension'));
  assert.ok(!imports.some(call => call.body.path.endsWith('/component-atlas')));
  assert.ok(!imports.some(call => call.body.path.endsWith('/agent-control-plane')));
  assert.ok(imports.some(call => call.body.path.endsWith('/project-management')));
  assert.ok(imports.every(call => call.authorization === 'Bearer fixture-business-token'));
});
test('fresh delivery demo imports the linked quotation sample with a business-space session', async () => {
  const result = await runQuickstart([business], ['--project-delivery'], { AURA_DEMO_REQUIRE_EMPTY: '1' }, false);
  assert.equal(result.code, 0, result.output);
  const imports = result.calls.filter(call => call.path === '/api/plugins/import/import-directory-sync');
  assert.equal(imports.length, 9);
  assert.ok(imports.at(-4).body.path.endsWith('/customer-delivery-extension'));
  assert.ok(imports.at(-3).body.path.endsWith('/showcase'));
  assert.ok(imports.at(-2).body.path.endsWith('/core-decisionops'));
  assert.ok(imports.at(-1).body.path.endsWith('/component-atlas'));
  assert.ok(!imports.some(call => call.body.path.endsWith('/agent-control-plane')));
  assert.ok(imports.some(call => call.body.path.endsWith('/project-management')));
  assert.ok(imports.every(call => call.authorization === 'Bearer fixture-business-token'));
});
test('unknown quickstart options are rejected before contacting the backend', async () => {
  const result = await runQuickstart([business], ['--unknown']);
  assert.equal(result.code, 2);
  assert.equal(result.calls.length, 0);
});


test('host-first quickstart distinguishes a configured web app from the API endpoint', async () => {
  const result=await runQuickstart([business],[],{FRONTEND_BASE_URL:'http://127.0.0.1:5187'});
  assert.equal(result.code,0,result.output);
  assert.ok(result.output.includes('API endpoint: '+result.baseURL));
  assert.ok(result.output.includes('Web app: http://127.0.0.1:5187'));
  assert.ok(!result.output.includes('(configured frontend URL)'));
});
test('quickstart never invents a web app URL when only an API endpoint is known', async () => {
  const result=await runQuickstart([business]);assert.equal(result.code,0,result.output);
  assert.ok(result.output.includes('API endpoint: '+result.baseURL));
  assert.ok(!result.output.includes('Web app: '));
  assert.ok(result.output.includes('Open your configured web app URL'));
});

test('demo refuses existing or indeterminate state before any writes', async () => {
  for (const initialized of [true, null, 'False', 'false']) {
    const result = await runQuickstart([business], ['--project-delivery'], { AURA_DEMO_REQUIRE_EMPTY: '1' }, initialized);
    assert.equal(result.code, 2, result.output);
    assert.deepEqual(result.calls.map(call => call.path), ['/api/bootstrap/status']);
    assert.match(result.output, /uninitialized instance/);
  }
});

test('demo initializes an empty instance before importing the project', async () => {
  const result = await runQuickstart([business], ['--project-delivery'], { AURA_DEMO_REQUIRE_EMPTY: '1' }, false);
  assert.equal(result.code, 0, result.output);
  assert.equal(result.calls[1].path, '/api/bootstrap/setup');
  assert.ok(result.calls.some(call => call.body?.path?.endsWith('/project-management')));
});

test('demo rejects invalid schedules and unusable output before bootstrap', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'delivery-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const server = http.createServer((req, res) => { calls++; res.end('{}'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const script = fileURLToPath(new URL('./project-delivery-demo.sh', import.meta.url));
  for (const [date, dir, error] of [['2026-02-30', root, 'DELIVERY_REFERENCE_DATE'],
    ['2026-01-01', script, 'DELIVERY_EVIDENCE_ROOT']]) {
    const child = spawn('bash', [script], {env: {...process.env,
      BACKEND_URL:'http://127.0.0.1:' + server.address().port,
      DELIVERY_REFERENCE_DATE:date, DELIVERY_EVIDENCE_ROOT:dir}});
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const status = await new Promise(resolve => child.on('close', resolve));
    assert.notEqual(status, 0);
    assert.ok(stderr.includes(error));
  }
  assert.equal(calls, 0);
});

test('blank trial preserves quoted owner input, without importing sample plugins', async () => {
  const company = '华辰 "Studio"';
  const password = 'test-"pass\\word!';
  const result = await runQuickstart([business], ['--platform-only'],
    { COMPANY_NAME: company, ADMIN_PASSWORD: password }, false);
  assert.equal(result.code, 0, result.output);
  const setup = result.calls.find(call => call.path === '/api/bootstrap/setup');
  assert.equal(setup.body.companyName, company);
  assert.equal(setup.body.adminPassword, password);
  assert.ok(!result.output.includes(password));
  const imports = result.calls.filter(call => call.path === '/api/plugins/import/import-directory-sync');
  assert.deepEqual(imports.map(call => call.body.path.split('/').at(-1)),
    ['core-meta', 'platform-admin', 'core-decisionops', 'page-manager', 'org-management']);
});
