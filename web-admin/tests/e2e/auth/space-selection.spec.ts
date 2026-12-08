/**
 * Space Selection & SpaceSwitcher E2E Tests
 *
 * Tests the multi-tenant space selection infrastructure:
 *   - my-spaces API returns correct platform + business spaces
 *   - Selecting a space returns a new JWT with tenantId
 *   - SpaceSwitcher component visibility
 *   - /_action/switch-space route properly switches tenants
 *
 * NOTE: Tests for login → /tenant-selection redirect require MULTI mode.
 * In SINGLE mode, getTenantIdByUserId auto-selects the default tenant
 * so users never see the space selection page.
 *
 * Prerequisites:
 *   - admin@auraboot.com belongs to both System Tenant and a Business Tenant
 *   - This is the default state after reset-and-init.sh
 */

import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { BACKEND_URL } from '../../helpers/environments';
import { DEFAULT_TEST_ACCOUNT } from '../../helpers/test-accounts';

test.describe('Space Selection API', () => {
  // Each successful selection revokes the old session. Own one isolated session
  // and carry forward its replacement token, without invalidating auth.setup state
  // or spending three credential logins against the real ten-per-minute limiter.
  test.describe.configure({ mode: 'serial' });
  let currentToken: string;
  test.beforeAll(async ({ request }) => {
    const response = await request.post('/api/auth/login', {
      data: { email: DEFAULT_TEST_ACCOUNT.email, password: DEFAULT_TEST_ACCOUNT.password },
    });
    expect(response.ok()).toBe(true);
    const body = await response.json();
    expect(body.data?.jwt, `Space fixture login failed: code=${body.code}`).toBeTruthy();
    currentToken = body.data.jwt;
  });
  test('my-spaces API returns platform + business spaces', async ({ page }) => {
    const token = currentToken;

    // Fetch spaces
    const spacesRes = await page.request.get('/api/tenant-selection/my-spaces', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(spacesRes.ok()).toBeTruthy();

    const spaces = (await spacesRes.json()).data;
    expect(spaces.length).toBeGreaterThanOrEqual(2);

    // Should have both platform and business spaces
    const platformSpaces = spaces.filter((s: any) => s.spaceType === 'platform');
    const businessSpaces = spaces.filter((s: any) => s.spaceType === 'business');
    expect(platformSpaces.length).toBeGreaterThanOrEqual(1);
    expect(businessSpaces.length).toBeGreaterThanOrEqual(1);

    // Verify space data structure — tenantId is string (safe from JS precision loss)
    for (const space of spaces) {
      expect(space.tenantId).toBeTruthy();
      expect(typeof space.tenantId).toBe('string');
      expect(space.tenantName).toBeTruthy();
      expect(space.spaceType).toMatch(/^(platform|business)$/);
      expect(space.roleCodes).toBeDefined();
    }
  });

  test('selecting a space returns new JWT with tenantId', async ({ page }) => {
    const token = currentToken;

    // Get business space
    const spacesRes = await page.request.get('/api/tenant-selection/my-spaces', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const spaces = (await spacesRes.json()).data;
    const businessSpace = spaces.find((s: any) => s.spaceType === 'business');
    expect(businessSpace).toBeTruthy();

    // Select the business space — call backend directly to avoid BFF precision issues
    const backendUrl = BACKEND_URL;
    const selectRes = await page.request.fetch(`${backendUrl}/api/tenant-selection/process`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      data: `{"action":"select","tenantId":${businessSpace.tenantId}}`,
    });
    expect(selectRes.ok()).toBeTruthy();

    const selectBody = await selectRes.json();
    expect(selectBody.data.status).toBe('success');
    expect(selectBody.data.jwt).toBeTruthy();
    currentToken = selectBody.data.jwt;
    // tenantId is now serialized as string from backend
    expect(String(selectBody.data.tenantId)).toBe(String(businessSpace.tenantId));
    const claims = Buffer.from(selectBody.data.jwt.split('.')[1], 'base64url').toString();
    // Preserve Snowflake identifiers instead of rounding them through JSON.parse numbers.
    expect(claims.match(/"tenantId"\s*:\s*"?(\d+)"?(?=\s*[,}])/)?.[1]).toBe(String(businessSpace.tenantId));

    // JWT should be valid (may be same as original in SINGLE mode where login already has tenantId)
    expect(selectBody.data.jwt.length).toBeGreaterThan(50);
  });

  test('selecting platform space returns JWT with system tenant', async ({ page }) => {
    const token = currentToken;

    // Get platform space
    const spacesRes = await page.request.get('/api/tenant-selection/my-spaces', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const spaces = (await spacesRes.json()).data;
    const platformSpace = spaces.find((s: any) => s.spaceType === 'platform');
    expect(platformSpace).toBeTruthy();

    // Select the platform space — call backend directly to avoid BFF precision issues
    const backendUrl = BACKEND_URL;
    const selectRes = await page.request.fetch(`${backendUrl}/api/tenant-selection/process`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      data: `{"action":"select","tenantId":${platformSpace.tenantId}}`,
    });
    expect(selectRes.ok()).toBeTruthy();

    const selectBody = await selectRes.json();
    expect(selectBody.data.status).toBe('success');
    expect(selectBody.data.jwt).toBeTruthy();
    currentToken = selectBody.data.jwt;
    expect(String(selectBody.data.tenantId)).toBe(String(platformSpace.tenantId));
    const claims = Buffer.from(selectBody.data.jwt.split('.')[1], 'base64url').toString();
    expect(claims.match(/"tenantId"\s*:\s*"?(\d+)"?(?=\s*[,}])/)?.[1]).toBe(String(platformSpace.tenantId));
  });
});

test.describe('Tenant Switch in Avatar Menu', () => {
  test.use({ storageState: process.env.PW_ADMIN_STORAGE_STATE || 'tests/storage/admin.json' });

  test('header shows current tenant name', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('domcontentloaded');

    // The header surfaces the current tenant either as an explicit name span OR,
    // when the tenant name duplicates the env chip (e.g. "AuraBoot Dev" ending
    // with a "Dev" chip), it is deduped into brand + env chip on purpose
    // (Header.tsx tenantDuplicatesChip). Accept whichever rendering applies.
    const tenantName = page.locator('[data-testid="current-tenant-name"]');
    const envChip = page.locator('[data-testid="header-env-chip"]');
    // Settle the avatar (proxy for header hydration) before deciding the branch.
    await expect(page.locator('[data-testid="user-menu"] button').first()).toBeVisible({
      timeout: 15_000,
    });

    if (await tenantName.isVisible({ timeout: 5_000 }).catch(() => false)) {
      const text = await tenantName.textContent();
      expect(text?.trim().length ?? 0).toBeGreaterThan(0);
    } else {
      // Deduped path: the tenant is encoded by the brand + env chip.
      await expect(envChip).toBeVisible({ timeout: 5_000 });
      const chip = (await envChip.textContent())?.trim() ?? '';
      expect(chip.length).toBeGreaterThan(0);
    }
  });

  test('avatar menu respects deployment mode without a platform console shortcut', async ({ page }) => {
    const accessPolicyResponse = await page.request.get('/api/auth/access-policy');
    expect(accessPolicyResponse.ok()).toBeTruthy();
    const accessPolicy = (await accessPolicyResponse.json()).data as {
      deploymentMode: 'single' | 'multi' | 'hybrid';
    };

    await page.goto('/', { waitUntil: 'load' });

    // Wait for React hydration — avatar button must be interactive, and the
    // header marks data-hydrated once its click handlers are attached (slow CI
    // containers render the SSR avatar many seconds before hydration finishes).
    const avatarButton = page.locator('[data-testid="user-menu"] button').first();
    await expect(avatarButton).toBeVisible({ timeout: 15_000 });
    await page
      .locator('header[data-hydrated="true"]')
      .waitFor({ state: 'attached', timeout: 15_000 })
      .catch(() => null);

    const dropdown = page.locator('[data-testid="user-dropdown"]');
    await expect
      .poll(
        async () => {
          if (await dropdown.isVisible({ timeout: 250 }).catch(() => false)) {
            return true;
          }
          await avatarButton.click().catch(() => null);
          return dropdown.isVisible({ timeout: 500 }).catch(() => false);
        },
        { timeout: 5_000, intervals: [100, 250, 500, 1000] },
      )
      .toBe(true);
    await expect(dropdown).toBeVisible({ timeout: 5_000 });

    // Should show user email
    await expect(dropdown.locator('text=admin@auraboot.com')).toBeVisible();

    const tenantSwitches = dropdown.locator('button[data-testid^="tenant-switch-"]');
    if (accessPolicy.deploymentMode === 'single') {
      // SINGLE keeps tenant isolation internally but removes business-tenant
      // selection from the product surface. Party actors are the business context.
      await expect(tenantSwitches).toHaveCount(0);
    } else {
      // MULTI/HYBRID must retain the existing workspace switcher.
      await expect(tenantSwitches.first()).toBeVisible();
    }

    await expect(page.getByTestId('sidebar').getByRole('link', { name: /平台控制台|Platform Console/i })).toHaveCount(0);
    await expect(page.getByTestId('platform-console-link')).toHaveCount(0);
  });

  test('left sidebar account menu switches to another private school and marks it current', async ({ page }) => {
    // Multi-school campaign seed precondition: requires >=2 business spaces to
    // switch between. The OSS campaign DB provisions a single business space,
    // so the switch target is missing (spaces.length >= 2 assertion). Re-enable
    // when the multi-school seed runs in this stack.
    test.skip(true, 'seed precondition: needs >=2 business spaces (multi-school campaign seed)');

    const evidenceDir = resolve(
      process.env.MULTI_SCHOOL_PC_EVIDENCE_DIR || 'test-results/multi-school-pc',
    );
    mkdirSync(evidenceDir, { recursive: true });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: '工作台', exact: true })).toBeVisible({
      timeout: 15_000,
    });
    // 本空间 card removed in the workbench home redesign — the switch flow
    // assertions below carry the falsifiable core of this test.
    const avatarButton = page.locator('[data-testid="user-menu"] button').first();
    await expect(avatarButton).toBeVisible({ timeout: 15_000 });
    const dropdown = page.locator('[data-testid="user-dropdown"]');
    await page
      .locator('header[data-hydrated="true"]')
      .waitFor({ state: 'attached', timeout: 15_000 });
    await expect
      .poll(async () => {
        if (await dropdown.isVisible().catch(() => false)) return true;
        await avatarButton.click().catch(() => null);
        return dropdown.isVisible().catch(() => false);
      })
      .toBe(true);
    await expect(dropdown).toBeVisible();

    const spacesResponse = await page.request.get('/api/tenant-selection/my-spaces');
    expect(spacesResponse.ok()).toBeTruthy();
    const spaces = (await spacesResponse.json()).data as Array<{
      tenantId: string;
      tenantDisplayName: string;
      tenantName: string;
      spaceType: string;
    }>;
    const businessSpaces = spaces.filter((space) => space.spaceType === 'business');
    expect(businessSpaces.length).toBeGreaterThanOrEqual(2);

    const currentButton = dropdown.locator('button[data-testid^="tenant-switch-"]').filter({
      has: page.locator('span', { hasText: '✓' }),
    });
    await expect(currentButton).toHaveCount(1);
    const currentTestId = await currentButton.getAttribute('data-testid');
    const currentTenantId = currentTestId?.replace('tenant-switch-', '');
    const target = businessSpaces.find((space) => String(space.tenantId) !== currentTenantId);
    expect(target).toBeTruthy();

    await dropdown.screenshot({ path: resolve(evidenceDir, 'pc-school-menu-before.png') });
    const targetButton = dropdown.locator(`[data-testid="tenant-switch-${target!.tenantId}"]`);
    await expect(targetButton).toBeVisible();
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      targetButton.click(),
    ]);

    const meResponse = await page.request.get('/api/auth/me');
    expect(meResponse.ok()).toBeTruthy();
    const me = (await meResponse.json()).data;
    const activeTenantId = me?.user?.tenantId ?? me?.tenantId;
    expect(String(activeTenantId)).toBe(String(target!.tenantId));

    await expect(avatarButton).toBeVisible({ timeout: 15_000 });
    await page
      .locator('header[data-hydrated="true"]')
      .waitFor({ state: 'attached', timeout: 15_000 });
    await expect
      .poll(async () => {
        if (await dropdown.isVisible().catch(() => false)) return true;
        await avatarButton.click().catch(() => null);
        return dropdown.isVisible().catch(() => false);
      })
      .toBe(true);
    await expect(dropdown).toBeVisible();
    const switchedButton = dropdown.locator(`[data-testid="tenant-switch-${target!.tenantId}"]`);
    await expect(switchedButton.locator('span', { hasText: '✓' })).toBeVisible();
    await dropdown.screenshot({ path: resolve(evidenceDir, 'pc-school-menu-after.png') });
  });
});
