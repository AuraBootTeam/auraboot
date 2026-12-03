import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { loginViaUI, ensureBusinessSpace } from '../../helpers/auth-fixtures';
import { DEFAULT_TEST_ACCOUNT } from '../../helpers/test-accounts';
import { BACKEND_URL, BASE_URL } from '../../helpers/environments';

test.use({ storageState: { cookies: [], origins: [] }, locale: 'zh-CN', viewport: { width: 1440, height: 1000 }, trace: 'off', video: 'off', screenshot: 'off' });
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

test('opens applications, API call logs and Webhook deliveries from the platform navigation', async ({ page }) => {
  await page.context().addCookies([{ name: 'locale', value: 'zh-CN', url: BASE_URL }]);
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  await loginViaUI(page, DEFAULT_TEST_ACCOUNT.email, DEFAULT_TEST_ACCOUNT.password);
  await ensureBusinessSpace(page);
  await page.goto('/home');
  const nav = page.getByTestId('sidebar');
  await nav.getByRole('link', { name: '应用管理', exact: true }).click();
  await expect(page).toHaveURL(/view=applications/);
  await nav.getByRole('link', { name: '接口调用日志', exact: true }).click();
  await expect(page).toHaveURL(/view=calls/);
  await expect(page.getByRole('heading', { name: '接口调用日志', exact: true })).toBeVisible();
  await expect(page.getByTestId('open-platform-operations-panel')).toHaveCount(0);
  await nav.getByRole('link', { name: 'Webhook 投递', exact: true }).click();
  await expect(page).toHaveURL(/view=webhooks/);
  await expect(page.getByRole('heading', { name: 'Webhook 投递', level: 1, exact: true })).toBeVisible();
  await expect(page.getByTestId('open-platform-call-audit')).toHaveCount(0);
  await nav.getByTestId('platform-console-link').click();
  await expect(page).toHaveURL(/\/platform\/plugins/);
  await expect(page.getByRole('heading', { name: '内核插件管理', exact: true })).toBeVisible();
  for (const label of ['Overview', 'Tenants', 'Marketplace', 'Licenses', 'Cloud Config', 'Templates', 'Plugins', 'Audit Log', 'Settings'])
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveCount(0);
  for (const label of ['Commerce', 'Platform', 'System'])
    await expect(nav.getByRole('button', { name: label, exact: true })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: '应用管理', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Webhook 投递', exact: true })).toBeVisible();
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
