// ACP-22 live variant. The Spring fixture validates the persisted actor, calls and CRM graph.
import { chromium, expect, _electron } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const env = process.env;
const port = Number(env.AURA_RESUME_WEB_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535 || !env.AURA_TEST_TITLE) {
  throw new Error('Run via AgentResumeLiveIT with an isolated local Web runtime.');
}
const baseURL = 'http://127.0.0.1:' + port;
const desktop = { width: 1344, height: 872 };
const password = env.AURA_ASYNC_TEST_PASSWORD;
delete env.AURA_ASYNC_TEST_PASSWORD;
const electron = !!env.AURA_RESUME_DESKTOP;
if (electron !== !!env.AURA_RESUME_ELECTRON)
  throw new Error('Desktop tests require both the app and Electron executable.');
const app = electron
  ? await _electron.launch({
      executablePath: env.AURA_RESUME_ELECTRON,
      args: [
        '--lang=zh-CN',
        '--user-data-dir=' + mkdtempSync(join(tmpdir(), 'aura-checkpoint-')),
        env.AURA_RESUME_DESKTOP,
      ],
      env: { PATH: env.PATH, HOME: env.HOME, AURABOOT_URL: baseURL },
      locale: 'zh-CN',
    })
  : null;
const browser = app ? null : await chromium.launch();
try {
  const context = app
    ? app.context()
    : await browser.newContext({ baseURL, locale: 'zh-CN', viewport: desktop });
  const page = app ? await app.firstWindow() : await context.newPage();
  if (app) {
    await page.waitForURL((url) => url.origin === baseURL, { waitUntil: 'domcontentloaded' });
    expect(await app.evaluate(({ app }) => app.getName())).toBe('auraboot-desktop');
  }
  const headers = { Origin: baseURL, Referer: baseURL + '/login' };
  const login = await context.request.post(baseURL + '/login', {
    headers,
    form: { identifier: env.AURA_TEST_EMAIL, password },
    maxRedirects: 0,
  });
  expect(login.status()).toBe(302);
  const selection = await context.request.post(baseURL + '/tenant-selection', {
    headers,
    form: { action: 'select', tenantId: env.AURA_TEST_TENANT },
    maxRedirects: 0,
  });
  expect(selection.status()).toBe(302);
  await page.goto(baseURL + '/aurabot/runs', { waitUntil: 'domcontentloaded' });
  await page
    .getByRole('button', { name: '查看运行详情 ' + env.AURA_TEST_TITLE, exact: true })
    .click();
  const panel = page.getByTestId('run-progress');
  const button = (name) => panel.getByRole('button', { name, exact: true });
  const note = panel.getByRole('textbox');
  const evidence = env.AURA_RESUME_EVIDENCE;
  const matrix =
    evidence && JSON.parse(readFileSync(join(evidence, 'acceptance-matrix.json'), 'utf8'));
  async function capture(id, target = panel) {
    if (!matrix) return;
    const entry = matrix.find((r) => r.ID === 'ACP-22-' + id);
    expect(entry['screenshot ID']).toBe(id);
    await panel.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await target.screenshot({ path: join(evidence, id + '.png'), animations: 'disabled' });
    if (id === 'narrow' || id === 'running') {
      await page.screenshot({ path: join(evidence, id + '-context.png'), animations: 'disabled' });
    }
    console.log('Captured ACP-22-' + id);
  }
  await expect(button('暂停执行')).toBeEnabled({ timeout: 15000 });
  await expect(panel).toContainText('第 1 步');
  await expect(panel.locator('..').getByText(env.AURA_TEST_TITLE, { exact: true })).toBeVisible();
  await capture('running');
  await button('暂停执行').click();
  await expect(note).toBeVisible({ timeout: 20000 });
  await expect(button('暂停执行')).toHaveCount(0);
  await expect(button('保存指令')).toBeDisabled();
  await capture('paused');
  if (!app) await page.setViewportSize({ width: 390, height: 844 });
  const taskLabel = page
    .getByTestId('run-log')
    .getByText(env.AURA_TEST_TITLE, { exact: true })
    .first();
  await expect(taskLabel).toBeVisible();
  expect((await taskLabel.boundingBox()).width).toBeGreaterThan(100);
  await note.click();
  await note.fill(
    '再分别读取一次转化后的客户、联系人和商机，核对两者是否关联同一客户。用简短中文列出公司全名、联系人姓名和完整商机编号，不展示内部字段和PID，结尾附上 ABX-RESUMED。',
  );
  await expect(button('恢复执行')).toBeDisabled();
  await expect(button('保存指令')).toBeInViewport({ ratio: 1 });
  await button('保存指令').click({ trial: true });
  await capture(app ? 'edit' : 'narrow');
  await button('保存指令').click();
  await expect(panel.getByText('指令已保存，恢复后生效。')).toBeVisible();
  await expect(button('恢复执行')).toBeEnabled();
  if (!app) await page.setViewportSize(desktop);
  await capture('saved');
  await button('恢复执行').click();
  await expect(panel.getByText('已完成', { exact: true })).toBeVisible({ timeout: 90000 });
  const detail = panel.locator('..');
  await expect(detail.getByText(/已切换到恢复后的运行/)).toBeVisible();
  await expect(detail.getByText(/工具调用链.*4/)).toBeVisible();
  await expect(detail).toContainText('ABX-RESUMED');
  await expect(button('恢复执行')).toHaveCount(0);
  await capture('success', detail);
} finally {
  await (app ?? browser).close();
}
