import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { openAsRole } from '../rbac/rbac-helpers';
import { backendLoginForCommands } from '../../helpers/backend-auth';
import { BACKEND_URL } from '../../helpers/environments';
import { id } from './report-dataset-support';

// One foreign identity per worker. Reuse only the in-memory login state, never a
// live page. Creating a tenant during every test also reinitializes its policies.
const tenants = new WeakMap<Browser, Awaited<ReturnType<BrowserContext['storageState']>>>();

export async function inOtherTenant(
  page: Page,
  browser: Browser,
  verify: (other: APIRequestContext) => Promise<void>,
) {
  const state = tenants.get(browser);
  if (state) {
    const context = await browser.newContext({ storageState: state });
    try {
      expect((await context.request.get('/api/report-library')).status()).toBe(200);
      return await verify(context.request);
    } finally {
      await context.close();
    }
  }
  const account = await provisionOwnedTenantUser(page, id());
  const session = await openAsRole(browser, account.email, account.password, 'zh-CN');
  try {
    const other = session.page.request;
    // Provision only the fixture with the owned user's command session. Cold tenant
    // initialization can outlive the proxy request. Keep switching and all report
    // assertions on the browser session, with their original timeouts.
    const identity = await backendLoginForCommands(account);
    const created = await fetch(BACKEND_URL + '/api/tenant-selection/process', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + identity.jwt,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'create',
        clientRequestId: randomUUID(),
        tenantName: id(),
        displayName: 'Reports',
      }),
    });
    expect(created.status).toBe(200);
    const payload = await created.json();
    expect(String(payload.code)).toMatch(/^(0|200)$/);
    const space = payload.data;
    expect(space.status).toBe('success');
    const switched = await other.post('/_action/switch-space', {
      form: { tenantId: String(space.tenantId) },
      timeout: 35000,
    });
    expect(switched.ok()).toBeTruthy();
    // Require an authenticated, functioning catalog before checking denial.
    expect((await other.get('/api/report-library')).status()).toBe(200);
    tenants.set(browser, await session.context.storageState());
    await verify(other);
  } finally {
    await session.context.close();
  }
}

export async function probeIssuedLinks(
  page: Page,
  browser: Browser,
  links: { path: string; data?: unknown }[],
) {
  if (process.env.REPORT_MULTITENANT_TEST !== '1') return;
  await test.step('I15 foreign tenant cannot reuse issued links', async () => {
    expect(links.length).toBeGreaterThan(0);
    await inOtherTenant(page, browser, async (other) => {
      for (const { path, data } of links) {
        const result = data ? await other.post(path, { data }) : await other.get(path);
        expect([403, 404]).toContain(result.status());
        expect((await result.json()).data).toBeFalsy();
      }
    });
    test.info().annotations.push({ type: 'foreign-links', description: String(links.length) });
  });
}
