import { expect, type Page } from '@playwright/test';

export async function navigateToShowcaseListViaMenu(page: Page): Promise<void> {
  await page.goto('/dashboards', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.removeItem('sidebar-collapsed'));
  await page.reload({ waitUntil: 'domcontentloaded' });

  const parent = page.locator('button, [role="menuitem"]', {
    hasText: /字段展示|能力展示|Field Showcase|Showcase|menu\.sc_root/i,
  }).first();
  const leaf = page.locator('a[href="/p/showcase_all_fields"]').first();
  await expect(parent).toBeVisible({ timeout: 10_000 });
  if (!(await leaf.isVisible())) await parent.click();

  // The initial dataset can arrive with the schema. Custom views may load it separately.
  const initial = page.waitForResponse(r =>
    new URL(r.url()).pathname === '/api/dynamic/showcase_all_fields_list/page-initial',
  );
  await leaf.click();
  const response = await initial;
  expect(response.status()).toBe(200);
  expect((await response.json()).code).toBe('0');
  await expect(page).toHaveURL(/\/p\/showcase_all_fields(?:$|\?)/);
  await expect(page.getByTestId('dynamic-list').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('toolbar-btn-create')).toBeVisible();
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
}
