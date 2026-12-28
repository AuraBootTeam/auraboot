import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

test.use({ storageState: resolve(process.env.PW_STORAGE_DIR, 'admin.json'), baseURL: process.env.PLAYWRIGHT_BASE_URL });
test('required input and reload for ' + fixture.model, async ({ page }) => {
  const origin = process.env.PLAYWRIGHT_BASE_URL;
  expect(new URL(origin).origin).toBe(origin);
  expect(origin.startsWith('https://') || ['localhost', '127.0.0.1'].includes(new URL(origin).hostname)).toBeTruthy();
  const who = await page.request.get('/api/auth/me', { maxRedirects: 0 });
  expect(who.status()).toBe(200);
  expect(process.env.AURA_TEST_TENANT).toBeTruthy();
  expect(String((await who.json()).data.user.tenantId)).toBe(process.env.AURA_TEST_TENANT);
  await page.goto(fixture.path);
  await page.getByRole('button', { name: fixture.open, exact: true }).first().click();
  const submit = page.getByRole('button', { name: '提交', exact: true });
  await submit.click();
  const values = [];
  for (const field of fixture.fields) {
    await expect(page.getByText('请填写' + field.label).first()).toBeVisible();
    const value = randomUUID().slice(0, field.length);
    values.push(value);
    await page.getByRole('textbox', { name: field.label, exact: true }).fill(value);
  }
  const saved = page.waitForResponse(r => r.request().method() === 'POST' &&
    decodeURIComponent(r.url()).endsWith('/execute/' + fixture.command));
  await submit.click();
  expect((await saved).status()).toBe(200);
  await page.goto(fixture.path);
  await page.reload();
  await expect(page.getByText(values[0], { exact: true }).first()).toBeVisible();
});
