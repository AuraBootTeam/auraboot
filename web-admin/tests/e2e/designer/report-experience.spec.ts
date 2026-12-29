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
