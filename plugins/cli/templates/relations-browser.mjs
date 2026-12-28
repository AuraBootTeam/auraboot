import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
test.use({
  storageState: resolve(process.env.PW_STORAGE_DIR, 'admin.json'),
  baseURL: process.env.PLAYWRIGHT_BASE_URL,
});
test('related record and state after reload', async ({ page }) => {
  const origin = process.env.PLAYWRIGHT_BASE_URL;
  assert.equal(new URL(origin).origin, origin);
  assert.ok(origin.startsWith('https://') || ['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
  const who = await page.request.get('/api/auth/me', { maxRedirects: 0 });
  expect(who.status()).toBe(200);
  expect(String((await who.json()).data.user.tenantId)).toBe(process.env.AURA_TEST_TENANT);
  const row = await exercise();
  await page.goto(fixture.path);
  await page.reload();
  const line = page.getByRole('row').filter({ hasText: row[fixture.primary] }).first();
  await expect(line).toBeVisible();
  if (fixture.flow?.label) await expect(line).toContainText(fixture.flow.label);
});
