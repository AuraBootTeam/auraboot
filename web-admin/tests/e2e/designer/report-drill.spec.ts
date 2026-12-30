import { test, expect } from '@playwright/test';
import { actor, id, post, save } from './report-dataset-support';
import { seedSales, salesDocument } from './report-drill-sales';

for (const mode of ['block', 'cellgrid'] as const)
  test(
    'UX09 ' + mode + ' sales hierarchy, live source documents and scope',
    async ({ page, request, browser }, info) => {
      test.setTimeout(150000);
      const code = id();
      await seedSales(request, code);
      const doc = salesDocument(mode, code);
      const { pid } = await save(request, code, doc);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      await page.goto('/reports/view/' + pid);
      const area = page.getByTestId('native-chart').first();
      await expect(area).toBeVisible({ timeout: 35000 });
      if (mode === 'block') {
        const mark = (s: string) =>
          area
            .locator('[data-mark]')
            .filter({ has: page.locator('rect') })
            .and(area.getByRole('button', { name: new RegExp(s) }));
        const descend = async (s: string) => {
          await area.getByRole('button', { name: /^下钻$|^Drill down$/ }).click();
          await mark(s).locator('rect').first().click();
        };
        await expect(mark('华东.*500')).toBeVisible();
        await descend('华东');
        await expect(mark('杭州店.*325')).toBeVisible();
        await descend('杭州店');
        await expect(mark('2026-03-01.*125')).toBeVisible();
        await mark('2026-03-01').locator('rect').first().click();
        await expect(area.getByTestId('drill-path')).toContainText('杭州店');
        await area.screenshot({ path: info.outputPath('sales.png') });
      } else {
        await page.getByTestId('analysis-tabs').getByRole('button').first().click();
        const live = page.getByTestId('live-analysis');
        const tree = live.getByTestId('analysis-tree');
        await expect(live.getByTestId('analysis-total')).toContainText('1010');
        for (const name of ['华东', '杭州店', '2026-03-01'])
          await tree.getByRole('button', { name, exact: true }).click();
        await expect(live.getByTestId('analysis-details')).toContainText('125');
        await expect(live.getByTestId('analysis-details')).not.toContainText('上海店');
        await expect(live.getByTestId('drill-path')).toContainText(/1010.*500.*325.*125/);
        const fold = page.getByRole('button', { name: /查看封存原表|View sealed report/ });
        await expect(fold).toHaveAttribute('aria-expanded', 'false');
        await fold.click();
        await expect(page.getByTestId('paper-viewport')).toBeVisible();
        await page.getByRole('button', { name: /收起封存原表|Hide sealed report/ }).click();
        await expect(page.getByTestId('paper-viewport')).toBeHidden();
        await expect(live.getByTestId('analysis-total')).toContainText('125');
        await live.screenshot({ path: info.outputPath('grid.png') });
      }
      const host = mode === 'block' ? area : page.getByTestId('live-analysis');
      const response = page.waitForResponse(
        (r) => r.url().endsWith('/follow-up') && r.request().postDataJSON()?.dataset?._drill,
      );
      await host.getByRole('button', { name: /查原单|Source documents/ }).click();
      const result = await response;
      expect(result.status(), (await result.text()).slice(0, 160)).toBe(200);
      const dialog = page.getByTestId('source-documents');
      await expect(dialog.locator('article')).toHaveCount(1);
      await expect(dialog).toContainText('杭州店');
      await expect(dialog).toContainText('125');
      await dialog.screenshot({ path: info.outputPath('documents.png') });
      const link = dialog.getByRole('link');
      await expect(link).toHaveAttribute('href', /^\/p\/e2et_order\/view\/[\w-]+$/);
      const opened = page.waitForEvent('popup');
      await link.click();
      const original = await opened;
      await original.bringToFront();
      await expect(original.getByText(code, { exact: false }).first()).toBeVisible({
        timeout: 25000,
      });
      await original.close();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      const trail = host.getByTestId('drill-path');
      await trail.getByRole('button', { name: /上钻|Drill up/ }).click();
      await expect(trail).not.toContainText(mode === 'block' ? '杭州店' : '2026-03-01');
      await trail.getByRole('button').first().click();
      await expect(trail).not.toContainText('华东');
      const payload = result.request().postDataJSON();
      const peer = await actor(
        page,
        browser,
        ['report.analysis.explore', 'model.e2et_order.read', 'e2et.order.read'],
        'all',
        false,
      );
      try {
        const denied = await peer.page.request.post('/api/report-portal/explore/follow-up', {
          data: payload,
        });
        expect([403, 404]).toContain(denied.status());
      } finally {
        await peer.context.close();
      }
      payload.dataset._drill.chart = 'undeclared';
      expect((await request.post('/api/report-portal/follow-up', { data: payload })).status()).toBe(
        422,
      );
    },
  );
