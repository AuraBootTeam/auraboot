/**
 * Golden-stack warm spec — host-first visual-golden harness pre-warm.
 *
 * Run by scripts/oss-golden-stack.sh's internal `warm` step (after the
 * `setup` + `auth` projects have produced tests/storage/admin.json) to make
 * the FIRST real golden run reliable:
 *
 *   - Drives a real authenticated headless navigation to the heavy lazy
 *     designer and form routes (/report-designer, /dashboard, /p/c/.../edit/...) so the client lazy
 *     chunk + Vite client-dep graph is hot (compiled + cached) before any
 *     golden spec runs. web-admin/vite.config.ts already pre-bundles the
 *     heavy deps via optimizeDeps.include (#947); this is the
 *     belt-and-suspenders client-side warm for the route chunks themselves.
 *   - Asserts the designer actually mounted (block-library visible) so the
 *     warm is a real load, not a 302-to-/login (which would mean auth is
 *     broken and the operator should see it now, not mid-golden).
 *
 * It runs in the `chromium` project (storageState = admin.json) and is
 * targeted by the harness with `--grep @golden-warm --no-deps`. It is NOT
 * part of any golden suite's assertions — it only primes the dev server.
 */
import { test, expect } from '@playwright/test';
import { uniqueId } from './helpers';
import { createEditablePageRecord, createPublishedRefreshFormPage } from './page-designer/form-buttons-runtime-fixtures';

test.describe('@golden-warm host-first golden stack pre-warm', () => {
  test('warm /report-designer (heavy lazy chunk)', async ({ page }) => {
    await page.goto('/report-designer', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /导入报表模板|Import report template/ }).click({ timeout: 30000 });
    await page.getByLabel(/报表编码|Report code/).fill(uniqueId('warm').replace(/-/g, '_'));
    await page.getByRole('button', { name: /新建区块报表|New block report/ }).click();
    await page.getByLabel(/报表标题|Report title/).fill('Warmup');
    await page.getByLabel(/业务模型|Business model/).selectOption('e2et_order');
    await page.locator('input[value="e2et_order_title"]').check();
    await page.locator('input[value="e2et_order_amount"]').check();
    const group = page.locator('input[value="e2et_order_remark"]');
    await group.check();
    await group.locator('../..').getByRole('checkbox').last().check();
    await page.getByRole('button', { name: /开始设计|Start designing/ }).click();
    // A real authenticated mount — block-library only renders when the
    // designer chunk loaded AND the session was accepted (no /login bounce).
    await expect(page.getByTestId('block-library')).toBeVisible({ timeout: 30000 });
    await page.getByTestId('add-cards').click();
    await expect(page.getByTestId('canvas-cards')).toBeVisible();
    await expect(page.getByTestId('block-editor')).toBeVisible({ timeout: 30000 });
  });

  test('warm /dashboard', async ({ page }) => {
    const resp = await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    // Don't over-assert on dashboard structure (it varies by seed); just
    // confirm we did not get bounced to /login and the chunk compiled.
    expect(page.url()).not.toContain('/login');
    expect(resp?.ok() ?? true).toBeTruthy();
  });

  test('warm the custom edit form with a fresh published schema and record', async ({ page }) => {
    const pageKey = await createPublishedRefreshFormPage(page);
    const recordKey = uniqueId('golden_warm_form_record').replace(/-/g, '_');
    const name = `Golden warm form ${recordKey}`;
    const pid = await createEditablePageRecord(page, name, recordKey);
    await page.goto(`/p/c/${pageKey}/edit/${pid}`, { waitUntil: 'domcontentloaded' });
    // Readiness has the same 30s preparation bound as the existing designer warm.
    // Business journeys still create their own records and keep their original 5s assertions.
    await expect(page.getByTestId('dynamic-form')).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('field-name').locator('input, textarea').first()).toHaveValue(name);
    await expect(page.getByTestId('form-btn-refresh')).toBeVisible();
  });

});
