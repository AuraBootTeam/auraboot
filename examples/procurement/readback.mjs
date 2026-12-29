import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { api } from './bridge.mjs';

const { chromium, expect } = createRequire(new URL('../../web-admin/package.json', import.meta.url))(
  '@playwright/test',
);
const {
  PLAYWRIGHT_BASE_URL: baseURL,
  PW_STORAGE_DIR: dir,
  AURA_TOKEN: token,
  AURA_TEST_TENANT: tenant,
  AURA_API_URL: origin,
} = process.env;
const ns = process.argv[2];
assert.match(ns, /^pp[a-f0-9]{6}$/);
assert.equal(new URL(baseURL).origin, baseURL);
assert.ok(baseURL.startsWith('https://') || ['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname));
const client = api(origin, tenant);
await client.identify(token);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ storageState: resolve(dir, 'admin.json'), baseURL });
  const who = await page.request.get('/api/auth/me', { maxRedirects: 0 });
  assert.equal(who.status(), 200);
  assert.equal(String((await who.json()).data.user.tenantId), tenant);
  for (const model of [
    'supplier',
    'request',
    'line',
    'order',
    'receipt',
    'inspection',
    'return',
    'stock',
    'bill',
    'payment',
  ]) {
    const key = ns + '_' + model;
    const { records } = await client.request(token, '/api/dynamic/' + key + '/list?pageSize=100&pageNum=1');
    assert.equal(records.length, ['receipt', 'inspection', 'stock'].includes(model) ? 2 : 1, model);
    await page.goto('/p/' + key);
    await page.reload();
    for (const row of records) {
      const title =
        row[
          ns + '_' + ({ supplier: 'supplier_name', request: 'title', line: 'item' }[model] ?? model + '_no')
        ];
      assert.ok(title);
      const line = page.getByRole('row').filter({ hasText: title }).first();
      await expect(line).toBeVisible({ timeout: 12000 });
      if (model === 'payment') await expect(line).toContainText('已付款');
      if (model === 'request') await expect(line).toContainText('已通过');
    }
    console.log(model, records.length);
  }
} finally {
  await browser.close();
}
