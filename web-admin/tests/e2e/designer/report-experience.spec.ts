import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { id, post, save } from './report-dataset-support';
import { seedSales, salesDocument } from './report-drill-sales';

test('UX10–13 present, inspect, undo and restore sales selections with keyboard and pointer', async ({
  page,
  request,
}, info) => {
  test.setTimeout(120000);
  const code = id();
  await seedSales(request, code);
  const { pid } = await save(request, code, salesDocument('block', code));
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const area = page.getByTestId('native-chart').first();
  const cards = page.getByTestId('chart-insights');
  await expect(cards).toContainText('1,010', { timeout: 35000 });
  const action = (name: RegExp) => page.getByRole('button', { name }).first();
  const metric = page.getByTestId('metric-comparison');
  await metric.getByRole('button', { name: /趋势与目标|Trend and target/ }).click();
  await metric.getByRole('textbox').fill('2020');
  await expect(metric).toContainText('50.0%');
  await expect(metric).toContainText('-2.0%');
  await metric.screenshot({ path: info.outputPath('trend.png') });
  await metric.getByRole('button', { name: /趋势与目标|Trend and target/ }).click();
  await action(/沉浸阅读|Focus mode/).click();
  await expect(page.locator('[data-immersive=true]')).toBeVisible();
  await action(/演示模式|^Present$/).click();
  await expect(page.locator('[data-presentation=true]')).toBeVisible();
  await page.screenshot({ path: info.outputPath('present.png') });
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-presentation]')).toHaveCount(0);
  await expect(page.locator('[data-immersive]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-immersive]')).toHaveCount(0);
  const menu = area.getByRole('button', { name: /分析此图|Analyze chart/ });
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  const mark = (s: string) =>
    area
      .locator('[data-mark]')
      .and(area.getByRole('button', { name: new RegExp(s) }))
      .locator('rect')
      .first();
  await mark('华东').click({ button: 'right' });
  await page.screenshot({ path: info.outputPath('actions.png') });
  await action(/下钻至|Drill into/).click();
  await expect(cards.locator('strong').first()).toHaveText('500');
  await action(/图表视图|Chart view/).click();
  await action(/保存到本机|Save locally/).click();
  await expect(page.getByRole('dialog')).toContainText(/已保存到此浏览器|Saved on this browser/);
  await page.keyboard.press('Escape');
  await action(/^上一步$|Undo selection/).click();
  await expect(cards.locator('strong').first()).toHaveText('1,010');
  await action(/图表视图|Chart view/).click();
  await action(/恢复本机视图|Restore local view/).click();
  await expect(cards.locator('strong').first()).toHaveText('500');
  await expect(mark('杭州店')).toBeVisible();
  await expect(cards).toContainText('49.5%');
  await action(/图表视图|Chart view/).click();
  await action(/复制图表链接|Copy chart link/).click();
  const url = await page.getByRole('dialog').getByRole('textbox').inputValue();
  await page.goto(url);
  await page.reload();
  await action(/核对分享条件|Review shared selection/).click();
  await expect(page.getByRole('dialog')).toContainText('华东');
  await action(/应用链接中的选择|Apply shared selection/).click();
  await expect(cards.locator('strong').first()).toHaveText('500');
  await page.setViewportSize({ width: 390, height: 844 });
  await cards.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('narrow.png') });
  expect(await cards.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('UX19 check the live lease after a dropped response and deny a withdrawn release', async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  const code = id();
  await seedSales(request, code);
  const { pid } = await save(request, code, salesDocument('block', code));
  const api = '/api/report-publications/' + pid;
  await post(request, api, { action: 'PUBLISH', revision: 1, expected: 0, role: '*' });
  await page.goto('/reports/view/' + pid);
  const cards = page.getByTestId('chart-insights');
  await expect(cards).toContainText('1,010', { timeout: 45000 });
  let actual = 0;
  const path = /\/api\/report-runs\/[^/?]+\/access$/;
  await page.route(path, async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    expect((await response.json()).data).toBe(true);
    actual++;
    if (actual === 1) await route.abort('connectionreset');
    else await route.fulfill({ response });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => actual, { timeout: 9000 }).toBeGreaterThanOrEqual(2);
  await expect(cards).toBeVisible();
  await page.unroute(path);
  await post(request, api, { action: 'WITHDRAW', expected: 1, revision: 1 });
  await expect(page.getByTestId('reader-shield')).toBeVisible({ timeout: 9000 });
  await expect(cards).toHaveCount(0);
});

test('UX20 restore a shared CellGrid amount interval using freshly authorized data', async ({
  page,
  request,
}, info) => {
  test.setTimeout(120000);
  const code = id();
  await seedSales(request, code);
  const { pid } = await save(request, code, salesDocument('cellgrid', code));
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const action = (name: RegExp) => page.getByRole('button', { name }).first();
  const region = page
    .getByTestId('global-panel')
    .getByRole('button', { name: '华东', exact: true });
  await expect(page.getByTestId('analysis-tabs')).toBeVisible({ timeout: 30000 });
  await region.click();
  await action(/^查询$|^Run query$/).click();
  await expect(region).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('analysis-tabs').getByRole('button').first().click({ timeout: 30000 });
  const host = page.getByTestId('live-analysis');
  const total = page.getByTestId('analysis-total');
  await expect(total).toContainText('500');
  await host.getByLabel(/最小值|Minimum/).fill('120');
  await host.getByLabel(/最大值|Maximum/).fill('130');
  await action(/应用范围|Apply range/).click();
  await expect(total).toContainText('125');
  for (const whole of [false, true]) {
    await action(/导出分析明细|Export analysis details/).click();
    const dialog = page.getByRole('dialog');
    if (whole) await dialog.getByRole('radio').last().check();
    const pending = page.waitForEvent('download', { timeout: 12000 });
    await dialog.getByRole('button', { name: /下载 CSV|Download CSV/ }).click();
    const csv = await readFile(await (await pending).path(), 'utf8');
    expect(csv.split('\r\n')).toHaveLength(whole ? 4 : 2);
    expect(csv).toContain('125');
    expect(csv).not.toContain('深圳店');
    if (whole) expect(csv).toContain('175');
    await expect(total).toContainText('125');
  }
  await action(/保存与分享现场|Save or share view/).click();
  await action(/复制现场链接|Copy view link/).click();
  const url = await page.getByRole('dialog').getByRole('textbox').inputValue();
  await page.goto('about:blank');
  await page.goto(url);
  await action(/核对分享现场|Review shared view/).click();
  await expect(page.getByRole('dialog')).toContainText('120');
  await action(/按我的权限重新查询|Requery with my access/).click();
  await expect(total).toContainText('125', { timeout: 20000 });
  await expect(host.getByLabel(/最大值|Maximum/)).toHaveValue('130');
  await expect(region).toHaveAttribute('aria-pressed', 'true');
  await host.screenshot({ path: info.outputPath('range.png') });
});
