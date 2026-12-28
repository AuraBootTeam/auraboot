// Run from web-admin. Only use a disposable, authorized local tenant.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { authenticateBffSession } from '../tests/helpers/bff-auth-session.ts';
import { chromium, expect } from '@playwright/test';
const { AURA_API_URL: api, AURA_TOKEN: token, AURA_TEST_TENANT: tenant,
  PLAYWRIGHT_BASE_URL: web, PW_STORAGE_DIR: state, AURA_EVIDENCE_ROOT: root } = process.env;
for (const origin of [api, web]) {
  const url = new URL(origin);
  assert.ok(url.origin === origin && ['localhost','127.0.0.1'].includes(url.hostname));
}
assert.ok(tenant && token && root && state);
mkdirSync(root, { recursive: false, mode: 0o700 });
const { AURA_REPLAY_TOKEN: target, AURA_REPLAY_TENANT: targetId } = process.env;
assert.ok(target && targetId && targetId !== tenant, 'Provide a distinct disposable replay tenant');
const ns = 'dx' + randomUUID().replaceAll('-', '').slice(0, 9);
const model = ns + '_sample';
const cli = resolve('../plugins/cli/dist/index.js');
function invoke(jwt, ...args) {
  return execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8',
    env: { HOME: root, PATH: process.env.PATH, AURA_API_URL: api, AURA_TOKEN: jwt }, timeout: 60000 });
}
const aura = (...args) => invoke(token, ...args);
function read(path) { return JSON.parse(readFileSync(join(root, path), 'utf8')); }
function save(path, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2));
  assert.ok(bytes.length <= 1024 * 1024, 'Unexpected evidence size');
  const flags = constants.O_CREAT | constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW;
  const fd = openSync(join(root, path), flags, 0o600);
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}
async function request(path, data, jwt = token, expected = 200) {
  const res = await fetch(api + path, { method: data ? 'POST' : 'GET', redirect: 'error',
    headers: { ...(jwt ? { Authorization: 'Bearer ' + jwt } : {}), 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(30000) });
  assert.equal(res.status, expected, path + ' HTTP ' + res.status);
  const body = await res.json();
  if (expected === 200 && Object.hasOwn(body, 'code')) assert.equal(String(body.code), '0');
  return body.data ?? body;
}
async function models() {
  const response = await request('/api/meta/models?currentOnly=true&page=1&size=10&keyword=' + model);
  return response.records.filter(row => row.code === model).map(row => row.pid);
}
assert.equal(String((await request('/api/auth/me')).user.tenantId), tenant);
assert.equal(String((await request('/api/auth/me', undefined, target)).user.tenantId), targetId);
invoke(target, 'doctor', '--development', '--expect-tenant', targetId);
aura('doctor', '--development', '--expect-tenant', tenant);
aura('--agent-mode', 'plugin', 'init', ns, '--namespace', ns, '--plugin-id', 'org.example.' + ns);
const dict = read(ns + '/config/dicts.json');
Object.assign(dict[0].items[1], { value: 'done', label: 'Done', 'label:zh-CN': '已完成' });
save(ns + '/config/dicts.json', dict);
for (const type of ['commands', 'pages']) aura('dsl', 'scaffold', type, model, '-d', ns);
const plan = JSON.parse(aura('test', 'plan', ns));
assert.ok(!plan.executed && plan.cases.some(c => c.resource === model + '_name'));
save('checks.json', plan);
const pkg = {};
function build() {
  aura('plugin', 'validate', ns, '--strict');
  const { outputFile } = JSON.parse(aura('--agent-mode', 'plugin', 'build', ns));
  const bytes = readFileSync(outputFile);
  const { version, dependencies, pluginId } = JSON.parse(bytes);
  assert.equal(pluginId, 'org.example.' + ns);
  pkg[version] = { pluginId, dependencies, sha256: createHash('sha256').update(bytes).digest('hex') };
  save('release.json', pkg);
}
build();
assert.deepEqual(await models(), []);
aura('plugin', 'import', ns, '--dry-run');
assert.deepEqual(await models(), []);
aura('plugin', 'import', ns, '--yes');
const installed = await models();
assert.equal(installed.length, 1);
assert.ok(installed[0]);
assert.throws(() => aura('plugin', 'import', ns, '--yes'), error => error.status === 1 && /already exists|conflict|duplicate/i.test(error.stdout + error.stderr));
assert.deepEqual(await models(), installed);
console.log('S05 PASS', ns);
const records = async (jwt = token) => (await request('/api/dynamic/' + model + '/list?pageNum=1&pageSize=10', undefined, jwt)).records;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ storageState: join(state, 'admin.json') });
  page.setDefaultTimeout(12000);
  await page.context().addCookies([{ name: 'locale', value: 'zh-CN', url: web }]);
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  const actor = await page.request.get(web + '/api/auth/me');
  assert.equal(actor.status(), 200);
  assert.equal(String((await actor.json()).data.user.tenantId), tenant);
  const button = name => page.getByRole('button', { name, exact: true }).first();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const title = 'Ticket ' + ns;
  const row = page.getByRole('row').filter({ hasText: title });
  await page.goto(web + '/p/' + model);
  await button('新建').click();
  await button('提交').click();
  await expect(page.getByText('请填写Name', { exact: false }).first()).toBeVisible();
  assert.deepEqual(await records(), []);
  await name.fill(title);
  async function select(status) {
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: status, exact: true }).click();
    await button('提交').click();
    await expect(row.getByRole('cell', { name: status, exact: true })).toBeVisible({ timeout: 12000 });
  }
  await select('草稿');
  await page.reload();
  await row.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '编辑' }).click();
  await expect(name).toHaveValue(title);
  await name.fill(title + ' edited');
  await select('已完成');
  await page.reload();
  await expect(row).toContainText('edited');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('已完成');
  await page.screenshot({ path: join(root, 'completed.png'), animations: 'disabled' });
} finally { await browser.close(); }
const rows = await records();
assert.equal(rows.length, 1);
assert.equal(rows[0][model + '_status'], 'done');
assert.equal(rows[0][model + '_name'], 'Ticket ' + ns + ' edited');
const account = { email: ns + '@fixture.test', name: 'Test ' + ns, password: randomUUID() + 'Ax1!' };
const run = '/api/meta/commands/execute/';
const create = run + ns + ':create_sample';
const payload = { [model + '_name']: 'Delivery ' + ns, [model + '_status']: 'draft' };
const member = (await request(run + 'admin:create_member', { payload: account })).data.memberPid;
assert.ok(member);
try {
  const ordinary = (await request('/api/auth/login', account, '')).jwt;
  const me = await request('/api/auth/me', undefined, ordinary);
  assert.equal(me.user.email, account.email);
  assert.equal(String(me.user.tenantId), tenant);
  assert.ok(!me.permissions.permissionCodes.includes(ns.toUpperCase() + '.sample.manage'));
  const viewer = await chromium.launch();
  try {
    const page = await viewer.newPage();
    await page.context().addCookies([{ name: 'locale', value: 'zh-CN', url: web }]);
    await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
    const session = await authenticateBffSession(page.request, web, account.email, account.password);
    assert.equal(session.tenantId, tenant);
    await page.goto(web + '/p/' + model);
    await expect(page.locator('main')).toContainText(/无权限访问此页面|Access denied|Forbidden/i, { timeout: 12000 });
    await expect(page.getByRole('button', { name: /^(新建|Create)$/ })).toHaveCount(0);
    await page.screenshot({ path: join(root, 'ordinary.png'), animations: 'disabled' });
  } finally { await viewer.close(); }
  await request(create, { payload }, ordinary, 403);
  assert.deepEqual(await records(), rows);
} finally {
  await request(run + 'admin:suspend_member', { targetRecordPid: member, data: { reason: 'End of isolated delivery test' } });
}
console.log('S06 PASS');

// Rehearse only a reversible metadata change. No destructive migrations.
const history = '/api/plugins/import/history/plugin/org.example.' + ns;
const targetGet = path => request(path, undefined, target);
assert.deepEqual(await targetGet(history), []);
const modelList = await targetGet('/api/meta/models?currentOnly=true&page=1&size=10&keyword=' + model);
assert.ok(!modelList.records.some(item => item.code === model));
function artifact(version) {
  const bytes = readFileSync(join(root, ns, 'dist', ns + '-' + version + '.json'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), read('release.json')[version].sha256);
  const manifest = JSON.parse(bytes);
  assert.equal(manifest.namespace, ns);
  assert.equal(manifest.version, version);
  return manifest;
}
async function install(version, strategy, expected = 200) {
  const path = '/api/plugins/import/execute-direct?conflictStrategy=' + strategy;
  const result = await request(path, artifact(version), target, expected);
  if (expected !== 200) {
    assert.match(result.message, /already exists/);
    return;
  }
  assert.equal(result.success, true);
  const current = await targetGet('/api/plugins/' + result.pluginPid);
  assert.equal(current.version, version);
  assert.equal(current.displayName, artifact(version).displayName);
  return result.importId;
}
const v1 = '1.0.0';
const v2 = '2.0.0';
const initial = await install(v1, 'error');
assert.deepEqual(await records(target), []);
const seeded = await request(create, { payload }, target);
const before = await records(target);
assert.equal(before.length, 1);
assert.equal(before[0].pid, seeded.data.recordPid);
const grants = async () => (await targetGet('/api/auth/me')).permissions.permissionCodes.slice().sort();
const permissions = await grants();
// Persist only the locally generated fixture. Verify server-managed fields in memory.
const digest = value => createHash('sha256').update(value).digest('hex');
const rowDigest = row => digest(JSON.stringify(row, Object.keys(row).sort()));
for (const [key, value] of Object.entries(payload)) assert.equal(before[0][key], value);
save('fixture-backup.json', { payload, rowSha256: rowDigest(before[0]) });
const metadata = read(ns + '/plugin.json');
save(ns + '/plugin.json', { ...metadata, version: v2, displayName: 'Ticket delivery v2' });
build();
const { version, displayName, ...unchanged } = artifact(v2);
assert.deepEqual({ ...unchanged, version: v1, displayName: metadata.displayName }, artifact(v1));
const upgrade = await install(v2, 'overwrite_safe');
assert.deepEqual(await records(target), before);
assert.deepEqual(await grants(), permissions);
await install(v2, 'error', 422);
const failure = (await targetGet(history)).find(item => item.status === 'failed');
assert.ok(failure?.importId);
assert.deepEqual(await records(target), before);
const recovered = await install(v1, 'overwrite_safe');
const restored = await records(target);
const backup = read('fixture-backup.json');
assert.deepEqual(restored, before);
assert.deepEqual(backup.payload, payload);
assert.equal(rowDigest(restored[0]), backup.rowSha256);
assert.deepEqual(await grants(), permissions);
const verify = await request(create, { payload: { ...payload, [model + '_name']: 'Recovered ' + ns } }, target);
assert.ok((await records(target)).some(row => row.pid === verify.data.recordPid));
assert.deepEqual(await records(), rows);
save('acceptance.json', { scenarios: ['S05', 'S06', 'S09'], namespace: ns,
  importIdSha256: { initial: digest(initial), upgrade: digest(upgrade),
    expectedConflict: digest(failure.importId), recovered: digest(recovered) },
  verified: ['version', 'displayName', 'data', 'installer grants', 'write'] });
console.log('S09 PASS');
