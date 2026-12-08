import { createServer } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { BACKEND_URL, BASE_URL } from '../../helpers/environments';
import { expect, test, type Locator } from '@playwright/test';
import { loginViaUI, ensureBusinessSpace } from '../../helpers/auth-fixtures';
import { installOpenPlatformSession, openPlatformSession } from '../../helpers/open-platform-session';
import { DEFAULT_TEST_ACCOUNT } from '../../helpers/test-accounts';
import { ensureQuoteRoleUser, makeQuoteRoleUser, openQuoteRolePage } from '../pcba-solution/quote-e2e-helpers';

test.setTimeout(90_000);
test.use({ storageState: { cookies: [], origins: [] }, locale: 'zh-CN', viewport: { width: 1440, height: 1000 }, trace: 'off', video: 'off', screenshot: 'off' });
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

async function openDirectory(parent: Locator, name: string) {
  const toggle = parent.getByRole('button', { name, exact: true });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  return toggle.locator('..');
}

test('saves Open Platform links independently from the role menu checklist', async ({ page, browser }, info) => {
  await installOpenPlatformSession(page, await openPlatformSession(DEFAULT_TEST_ACCOUNT));
  await ensureBusinessSpace(page);
  const stamp = Date.now().toString(36);
  const code = `e2e_open_platform_nav_${stamp}`;
  const created = await page.request.post('/api/roles', {
    data: { code, name: code, type: 'custom' },
  });
  expect(created.ok()).toBe(true);
  const { pid } = (await created.json()).data;
  const actor = makeQuoteRoleUser('open-platform-nav', stamp, [code]);
  await ensureQuoteRoleUser(page, actor);

  const draftPath = `/api/permission/roles/${pid}/draft`;
  const response = await page.request.get(draftPath);
  expect(response.ok()).toBe(true);
  const { navigation } = (await response.json()).data;
  const choices = navigation.menus as Array<{ pid: string; name: string; parentPid?: string }>;
  const system = choices.find((item) => item.name === '系统管理');
  const directory = choices.find((item) => item.parentPid === system?.pid && item.name === '开放平台');
  expect(directory, 'Open Platform is a child of System Management').toBeDefined();
  const applications = choices.find((item) => item.parentPid === directory?.pid && item.name === '应用管理');
  const calls = choices.find((item) => item.parentPid === directory?.pid && item.name === '接口调用日志');
  const deliveries = choices.find((item) => item.parentPid === directory?.pid && item.name === 'Webhook 投递');
  expect(applications).toBeDefined();
  expect(calls).toBeDefined();
  expect(deliveries).toBeDefined();

  async function openRole() {
    const nav = page.getByTestId('sidebar');
    const roles = nav.locator('a[href="/enterprise/permissions"]');
    if (!(await roles.isVisible())) await openDirectory(nav, '组织管理');
    await roles.click();
    await page.getByTestId('role-search-input').fill(code);
    await page.getByTestId(`role-item-${code}`).click();
    await expect(page.getByTestId('capability-role-editor')).toHaveAttribute('data-role-pid', pid);
    await page.getByTestId(`role-menu-expand-${system!.pid}`).click();
    await page.getByTestId(`role-menu-expand-${directory!.pid}`).click();
  }

  async function save(expected: string[]) {
    await page.getByTestId('capability-save').click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    const saved = page.waitForResponse((res) =>
      new URL(res.url()).pathname === draftPath && res.request().method() === 'PUT',
    );
    await page.getByTestId('confirm-ok').click();
    const result = await saved;
    expect(result.status()).toBe(200);
    expect(result.request().postDataJSON().menuPids.slice().sort()).toEqual(expected.slice().sort());
    expect((await result.json()).data.navigation.selectedMenuPids.slice().sort()).toEqual(expected.slice().sort());
    await expect(page.getByTestId('capability-save')).toBeDisabled();
  }

  await page.goto('/home');
  await openRole();
  const application = page.getByTestId(`role-menu-${applications!.pid}`);
  const callLog = page.getByTestId(`role-menu-${calls!.pid}`);
  const delivery = page.getByTestId(`role-menu-${deliveries!.pid}`);
  await expect(application).not.toBeChecked();
  await expect(callLog).not.toBeChecked();
  await expect(delivery).not.toBeChecked();
  await application.check();
  await callLog.check();
  await delivery.check();
  await save([applications!.pid, calls!.pid, deliveries!.pid]);
  await page.goto('/home');
  await openRole();
  await expect(application).toBeChecked();
  await expect(callLog).toBeChecked();
  await expect(delivery).toBeChecked();
  await delivery.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('role-selection.png') });

  const member = await openQuoteRolePage(browser, actor);
  try {
    const nav = member.page.getByTestId('sidebar');
    await member.page.goto('/home');
    let open = await openDirectory(await openDirectory(nav, '系统管理'), '开放平台');
    await expect(open.locator('a[href="/settings/api-docs?view=applications"]')).toBeVisible();
    await expect(open.locator('a[href="/settings/api-docs?view=calls"]')).toBeVisible();
    await expect(open.locator('a[href="/settings/api-docs?view=webhooks"]')).toBeVisible();
    await expect(nav.getByTestId('platform-console-link')).toHaveCount(0);
    const selectedMenus = await member.page.request.get('/api/menu/user');
    expect(selectedMenus.ok()).toBe(true);
    expect((await selectedMenus.json()).data).toContainEqual(expect.objectContaining({
      code: 'system_management',
      children: expect.arrayContaining([expect.objectContaining({
        code: 'open_platform_entry',
        children: expect.arrayContaining([
          expect.objectContaining({ code: 'open_platform_applications' }),
          expect.objectContaining({ code: 'open_platform_call_logs' }),
          expect.objectContaining({ code: 'open_platform_deliveries' }),
        ]),
      })]),
    }));

    await delivery.uncheck();
    await save([applications!.pid, calls!.pid]);
    await member.page.reload();
    open = await openDirectory(await openDirectory(nav, '系统管理'), '开放平台');
    await expect(open.locator('a[href="/settings/api-docs?view=applications"]')).toBeVisible();
    await expect(open.locator('a[href="/settings/api-docs?view=webhooks"]')).toHaveCount(0);
    await nav.screenshot({ path: info.outputPath('role-sidebar.png') });

    await application.uncheck();
    await callLog.uncheck();
    await save([]);
    await member.page.reload();
    await expect(nav.getByRole('button', { name: '开放平台', exact: true, includeHidden: true })).toHaveCount(0);
    const rawMenus = await member.page.request.get('/api/menu/user');
    expect(rawMenus.ok()).toBe(true);
    const menus = (await rawMenus.json()).data;
    expect(menus).not.toContainEqual(expect.objectContaining({
      code: 'platform_management_navigation',
    }));
    expect(menus).not.toContainEqual(expect.objectContaining({
      code: 'open_platform_entry',
    }));
  } finally {
    await member.context.close();
  }
});

test('opens applications, API call logs and Webhook deliveries from System Management', async ({ page }, info) => {
  await installOpenPlatformSession(page, await openPlatformSession(DEFAULT_TEST_ACCOUNT));
  await ensureBusinessSpace(page);
  await page.goto('/home');
  const nav = page.getByTestId('sidebar');
  await expect(nav.getByRole('button', { name: '平台管理', exact: true })).toHaveCount(0);
  const system = await openDirectory(nav, '系统管理');
  const open = await openDirectory(system, '开放平台');
  await open.getByRole('link', { name: 'Webhook 投递', exact: true }).scrollIntoViewIfNeeded();
  await nav.screenshot({ path: info.outputPath('sidebar.png') });
  await open.getByRole('link', { name: '应用管理', exact: true }).click();
  await expect(page).toHaveURL(/view=applications/);
  await open.getByRole('link', { name: '接口调用日志', exact: true }).click();
  await expect(page).toHaveURL(/view=calls/);
  await expect(page.getByRole('heading', { name: '接口调用日志', exact: true })).toBeVisible();
  await expect(page.getByTestId('open-platform-operations-panel')).toHaveCount(0);
  await open.getByRole('link', { name: 'Webhook 投递', exact: true }).click();
  await expect(page).toHaveURL(/view=webhooks/);
  await expect(page.getByRole('heading', { name: 'Webhook 投递', level: 1, exact: true })).toBeVisible();
  await expect(page.getByTestId('open-platform-call-audit')).toHaveCount(0);
  await expect(nav.getByRole('link', { name: '平台控制台', exact: true })).toHaveCount(0);
  await expect(nav.getByTestId('platform-console-link')).toHaveCount(0);

  const spacesResponse = await page.request.get('/api/tenant-selection/my-spaces');
  expect(spacesResponse.ok()).toBe(true);
  const spaces = (await spacesResponse.json()).data as Array<{ tenantId: string; spaceType: string }>;
  const platform = spaces.find((space) => space.spaceType === 'platform');
  expect(platform).toBeDefined();
  const beforeSwitch = await page.request.get('/api/auth/me');
  expect(beforeSwitch.ok()).toBe(true);
  const businessTenantId = String((await beforeSwitch.json()).data.user.tenantId);
  expect(businessTenantId).not.toBe(String(platform!.tenantId));

  async function switchWorkspace(tenantId: string, screenshot?: string) {
    await expect(page.locator('header[data-hydrated="true"]')).toBeVisible();
    const avatar = page.locator('[data-testid="user-menu"] button').first();
    const dropdown = page.getByTestId('user-dropdown');
    await expect.poll(async () => {
      if (!(await dropdown.isVisible())) await avatar.click();
      return dropdown.isVisible();
    }).toBe(true);
    const selector = dropdown.getByTestId(`tenant-switch-${tenantId}`);
    await expect(selector).toBeVisible();
    if (screenshot) await page.screenshot({ path: info.outputPath(screenshot) });
    const switched = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/_action/switch-space' && response.request().method() === 'POST',
    );
    await selector.click();
    expect((await switched).status()).toBe(302);
    await expect.poll(async () => {
      const user = await page.request.get('/api/auth/me');
      return String((await user.json()).data?.user?.tenantId);
    }).toBe(tenantId);
  }

  await switchWorkspace(String(platform!.tenantId), 'platform-space-selection.png');
  const platformMenus = await page.request.get('/api/menu/user');
  expect(platformMenus.ok()).toBe(true);
  expect((await platformMenus.json()).data).not.toContainEqual(expect.objectContaining({
    code: 'platform_management_navigation',
  }));
  await switchWorkspace(businessTenantId);
});


test('filters real incoming calls from the application and opens their messages', async ({ page }, testInfo) => {
  await page.context().addCookies([{ name: 'locale', value: 'zh-CN', url: BASE_URL }]);
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  await loginViaUI(page, DEFAULT_TEST_ACCOUNT.email, DEFAULT_TEST_ACCOUNT.password);
  await ensureBusinessSpace(page);

  const name = `接口日志验收 ${Date.now()}`;
  const created = await page.request.post('/api/open-platform/applications', { data: { name } });
  expect(created.status()).toBe(200);
  const application = (await created.json()).data;
  expect(application.pid).toBeTruthy();

  const installed = await page.request.post(`/api/open-platform/applications/${application.pid}/installations`, {
    data: { environment: 'development', scopes: ['openapi.profile.read'] },
  });
  expect(installed.status()).toBe(200);
  const installation = (await installed.json()).data;
  expect(installation.pid).toBeTruthy();

  const issued = await page.request.post(`/api/open-platform/installations/${installation.pid}/integration-tokens`, {
    headers: { 'Idempotency-Key': `log-check-${installation.pid}` },
    data: { name: 'Call log fixture', expirationMode: 'never' },
  });
  expect(issued.status()).toBe(200);
  const token = (await issued.json()).data.token;
  const requestId = `log-check-${installation.pid}`;
  const called = await page.request.get(`${BACKEND_URL}/api/open/v1/whoami`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Request-Id': requestId },
  });
  expect(called.status()).toBe(200);
  expect((await called.json()).installationPid).toBe(installation.pid);

  const sidebar = page.getByTestId('sidebar');
  await sidebar.getByRole('link', { name: '应用管理', exact: true }).click();
  const card = page.getByTestId('open-platform-application-list').locator('article').filter({ hasText: name });
  await expect(card).toBeVisible();
  await expect(page.getByTestId('open-platform-integration-guide')).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('applications.png') });
  await page.getByTestId('open-platform-docs-menu').click();
  await expect(page.getByTestId('open-platform-integration-guide')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('integration-docs.png') });
  await page.getByTestId('open-platform-docs-menu').click();

  await card.getByRole('link', { name: '接口调用日志', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`view=calls.*installation=${installation.pid}`));
  await expect(page.getByRole('combobox', { name: '应用', exact: true })).toHaveValue(application.pid);
  await expect(page.getByRole('combobox', { name: '环境', exact: true })).toHaveValue(installation.pid);
  const row = page.getByRole('row').filter({ hasText: requestId });
  await expect(row).toContainText('/api/open/v1/whoami');
  await expect(row).toContainText('200');

  await page.getByRole('textbox', { name: '搜索请求 ID 或接口路径' }).fill('/api/open/v1/whoami');
  await page.getByRole('combobox', { name: '时间范围' }).selectOption('1');
  await page.getByRole('combobox', { name: '调用状态' }).selectOption('success');
  await page.locator('select[name="method"]').selectOption('GET');
  const searched = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === `/api/open-platform/installations/${installation.pid}/audits`
      && url.searchParams.get('keyword') === '/api/open/v1/whoami';
  });
  await page.getByRole('button', { name: '查询', exact: true }).click();
  const response = await searched;
  const params = new URL(response.url()).searchParams;
  expect(Object.fromEntries(params)).toMatchObject({ method: 'GET', statusClass: 'success', windowHours: '1', offset: '0' });
  expect((await response.json()).data).toEqual(expect.arrayContaining([expect.objectContaining({ requestId })]));
  await expect(row).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('call-filters.png') });

  await row.getByRole('button', { name: /whoami/ }).click();
  await page.getByTestId('call-audit-messages-toggle').click();
  await expect(page.getByTestId('call-audit-messages')).toContainText(installation.pid);
  await page.screenshot({ path: testInfo.outputPath('call-messages.png') });

  await page.getByRole('combobox', { name: '调用状态' }).selectOption('error');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByText('没有符合条件的调用', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('no-matching-calls.png') });
  await page.getByRole('button', { name: '重置', exact: true }).click();
  await expect(row).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('call-reset.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('header-sidebar-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => sidebar.evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: '查询', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.screenshot({ path: testInfo.outputPath('calls-narrow.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });

  const additionalCalls = await Promise.all(Array.from({ length: 25 }, (_, i) =>
    page.request.get(`${BACKEND_URL}/api/open/v1/whoami`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Request-Id': `${requestId}-page-${i}` },
    }),
  ));
  expect(additionalCalls.map(call => call.status())).toEqual(Array(25).fill(200));
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(page.getByRole('row').filter({ has: page.getByText(requestId, { exact: true }) })).toBeVisible();
  await expect(page.getByRole('button', { name: '上一页' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '下一页' })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('call-pagination.png') });

  await page.getByRole('navigation', { name: '开放平台导航' }).getByRole('link', { name: 'Webhook 投递', exact: true }).click();
  await expect(page.getByTestId('open-platform-operations-panel')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByTestId('open-platform-call-audit')).toHaveCount(0);
  await expect(page.getByText('没有符合筛选条件的投递', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '环境', exact: true })).toHaveValue(installation.pid);
  await page.screenshot({ path: testInfo.outputPath('webhook-deliveries.png') });
});


test('tests one subscription, records HTTP failure and verifies the same delivery after replay', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const secret = randomBytes(32).toString('hex');
  const observed: { url?: string; delivery?: string; validSignature: boolean; marked: boolean }[] = [];
  let receiverStatus = 503;
  const receiver = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString();
    const signature = createHmac('sha256', secret).update(`${request.headers['x-webhook-timestamp']}.${body}`).digest('hex');
    const supplied = String(request.headers['x-webhook-signature']);
    observed.push({ url: request.url, delivery: String(request.headers['x-webhook-delivery']),
      validSignature: supplied === `sha256=${signature}` || supplied === signature,
      marked: request.headers['x-webhook-test'] === 'true' && JSON.parse(body).test === true });
    response.writeHead(receiverStatus, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ received: receiverStatus === 200 }));
  });
  await new Promise<void>(resolve => receiver.listen(0, '127.0.0.1', resolve));
  const target = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  try {
    await page.context().addCookies([{ name: 'locale', value: 'zh-CN', url: BASE_URL }]);
    await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
    await loginViaUI(page, DEFAULT_TEST_ACCOUNT.email, DEFAULT_TEST_ACCOUNT.password);
    await ensureBusinessSpace(page);

    const applicationResponse = await page.request.post('/api/open-platform/applications', { data: { name: `投递排障验收 ${Date.now()}` } });
    expect(applicationResponse.status()).toBe(200);
    const application = (await applicationResponse.json()).data;
    const installationResponse = await page.request.post(`/api/open-platform/applications/${application.pid}/installations`, {
      data: { environment: 'development', scopes: ['openapi.profile.read'] },
    });
    expect(installationResponse.status()).toBe(200);
    const installation = (await installationResponse.json()).data;
    const firstName = `定向测试 ${Date.now()}`;
    const subscriptions: Array<{ pid: string }> = [];
    for (const [name, suffix] of [[firstName, 'primary'], ['同事件对照订阅', 'other']]) {
      const response = await page.request.post('/api/webhooks', { data: {
        name, installationPid: installation.pid, targetUrl: `${target}/${suffix}`, eventType: 'assets.assignment.changed',
        eventVersion: 1, secret, maxRetries: 1, timeoutMs: 3000, enabled: true,
      } });
      expect(response.status()).toBe(200);
      const result = await response.json();
      expect(String(result.code)).toBe('0');
      subscriptions.push(result.data);
    }

    await page.goto('/home');
    await page.getByTestId('sidebar').getByRole('link', { name: 'Webhook 投递', exact: true }).click();
    await page.getByRole('combobox', { name: '应用', exact: true }).selectOption(application.pid);
    await expect(page).toHaveURL(new RegExp(`application=${application.pid}`));
    await expect(page.getByRole('combobox', { name: '环境', exact: true })).toHaveValue(installation.pid);
    await expect(page.locator('header[data-hydrated]')).toHaveAttribute('data-hydrated', 'true');
    await page.getByRole('button', { name: '订阅配置', exact: true }).click();
    const subscription = page.getByRole('article').filter({ has: page.getByRole('heading', { name: firstName, exact: true }) });
    await subscription.getByRole('button', { name: '发送测试', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '发送测试投递', exact: true });
    await expect(confirmation).toContainText(firstName);
    await page.screenshot({ path: testInfo.outputPath('webhook-test-confirmation.png') });
    const [queueResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith(`/webhook-subscriptions/${subscriptions[0].pid}/test`)
        && response.request().method() === 'POST'),
      confirmation.getByTestId('confirm-ok').click(),
    ]);
    expect(queueResponse.status()).toBe(200);
    const receipt = (await queueResponse.json()).data;
    expect(receipt.subscriptionPid).toBe(subscriptions[0].pid);
    expect(receipt.deliveryLogPid).toBeTruthy();
    const detail = page.getByRole('complementary', { name: '投递详情' });
    await expect(detail.getByText('失败 · HTTP 503', { exact: false })).toBeVisible({ timeout: 20_000 });
    expect(observed).toEqual([{ url: '/primary', delivery: receipt.deliveryLogPid, validSignature: true, marked: true }]);
    await page.screenshot({ path: testInfo.outputPath('webhook-dead-letter.png') });
    await detail.getByRole('button', { name: '请求与响应', exact: true }).click();
    await expect(detail).toContainText('received');
    await detail.getByRole('button', { name: '尝试记录', exact: true }).click();

    receiverStatus = 200;
    await detail.getByRole('button', { name: '重放投递', exact: true }).click();
    await page.getByRole('dialog', { name: '重放这次投递？' }).getByTestId('confirm-ok').click();
    await expect(detail.getByText('已送达 · HTTP 200 · 重放 1', { exact: false })).toBeVisible({ timeout: 20_000 });
    await expect(detail.getByText('失败 · HTTP 503', { exact: false })).toBeVisible();
    expect(observed).toHaveLength(2);
    expect(observed[1]).toEqual(observed[0]);
    await page.screenshot({ path: testInfo.outputPath('webhook-replayed.png') });

    const query = new URLSearchParams({ eventId: receipt.eventId, limit: '1', offset: '0' });
    const result = await page.request.get(`/api/open-platform/installations/${installation.pid}/webhook-deliveries?${query}`);
    expect((await result.json()).data).toEqual([expect.objectContaining({ pid: receipt.deliveryLogPid, replayCount: 1, testDelivery: true })]);

    const otherEnvironment = await page.request.post(`/api/open-platform/applications/${application.pid}/installations`, {
      data: { environment: 'staging', scopes: ['openapi.profile.read'] },
    });
    expect(otherEnvironment.status()).toBe(200);
    const other = (await otherEnvironment.json()).data;
    const wrongBase = `/api/open-platform/installations/${other.pid}`;
    const denied = await page.request.get(`${wrongBase}/webhook-deliveries/${receipt.deliveryLogPid}/messages`);
    expect(denied.status()).toBe(404);
    const wrongTarget = await page.request.post(`${wrongBase}/webhook-subscriptions/${subscriptions[0].pid}/test`);
    expect(wrongTarget.status()).toBe(404);
    expect(observed).toHaveLength(2);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => page.getByTestId('sidebar').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(1);
    await expect(detail.getByRole('heading', { name: firstName, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    await detail.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('webhook-narrow.png') });
  } finally {
    receiver.closeAllConnections();
    await new Promise<void>((resolve, reject) => receiver.close(error => error ? reject(error) : resolve()));
  }
});
