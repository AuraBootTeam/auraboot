import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 } });
test.setTimeout(120000);
const slot = (page: Page, key: string) => page.locator('[data-slot="' + key + '"]');
const action = (page: Page, name: RegExp) => page.getByRole('button', { name });
async function enter(page: Page, key: string, value: string) {
  await slot(page, key).click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await bar.fill(value);
  await bar.press('Enter');
}
const snap = async (page: Page, id: string) => {
  await page
    .getByTestId('grid-editor')
    .screenshot({ path: test.info().outputPath('RPT-' + id + '.png') });
};

async function modelGrid(page: Page, code: string) {
  await page.goto('/report-designer');
  await action(page, /导入报表模板|Import report template/).click({ timeout: 45000 });
  await page.getByLabel(/报表编码|Report code/).fill(code);
  await action(page, /新建空白表格|New blank grid/).click();
  await page.getByLabel(/报表标题|Report title/).fill('区域销售核算');
  await page.getByLabel(/业务模型|Business model/).selectOption('e2et_order', { timeout: 20000 });
  for (const field of ['title', 'remark', 'amount']) {
    const check = page.locator('input[type=checkbox][value="e2et_order_' + field + '"]');
    await check.check();
    if (field === 'remark') await check.locator('../..').getByRole('checkbox').last().check();
  }
  await page.getByLabel(/筛选字段|Filter field/).selectOption('e2et_order_title');
  await page.getByLabel(/等于|Equals/).fill(code);
  await action(page, /开始设计|Start designing/).click();
}
test('C01 blank model grid, merge history, drag, parent, formula, save and real calculation', async ({
  page,
  request,
}) => {
  const code = 'grid' + randomUUID().replaceAll('-', '').slice(0, 12);
  for (const [region, amount] of [
    ['East', 325],
    ['West', 285],
  ]) {
    const response = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: region,
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      },
    });
    expect(response.ok()).toBeTruthy();
    expect((await response.json()).data).toBeTruthy();
  }
  await modelGrid(page, code);
  const editor = page.getByTestId('grid-editor');
  await enter(page, 'A1', '区域销售核算');
  await slot(page, 'C1').click({ modifiers: ['Shift'] });
  await action(page, /^合并$|^Merge$/).click();
  await expect(slot(page, 'A1')).toHaveAttribute('colspan', '3');
  await snap(page, 'C01-H-merge');
  await action(page, /^拆分$|^Split$/).click();
  await expect(slot(page, 'C1')).toBeVisible();
  await snap(page, 'C01-H-split');
  await action(page, /^撤销$|^Undo$/).click();
  await expect(slot(page, 'A1')).toHaveAttribute('colspan', '3');
  await action(page, /^重做$|^Redo$/).click();
  await expect(slot(page, 'C1')).toBeVisible();
  await snap(page, 'C01-H-redo');
  await action(page, /^撤销$|^Undo$/).click();
  await editor.getByRole("combobox",{name:/样式|Style/}).selectOption('title');
  await enter(page, 'A2', '区域');
  await enter(page, 'B2', '销售额');
  await enter(page, 'C2', '扣减后');
  await editor.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A3'));
  await editor.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'B3'));
  await editor.getByLabel(/数据展示|Display/).selectOption('sum');
  await editor.getByLabel(/左父格|Left parent/).selectOption({ label: 'A3' });
  await enter(page, 'C3', '=B3-25');
  await expect(slot(page, 'C3')).toHaveText('=B3-25');
  await editor.getByLabel(/缩放|Zoom/).selectOption('125');
  await slot(page, 'C3').click();
  await expect(editor.getByLabel(/公式栏|Formula bar/)).toHaveValue('=B3-25');
  await snap(page, 'C01-UI-zoom');
  await enter(page, 'C3', '=SUM(A3:C3)');
  await expect(editor.getByRole('alert')).toContainText(/循环|Circular/);
  await snap(page, 'C02-N-boundary');
  await editor.getByLabel(/公式栏|Formula bar/).press('Escape');
  await expect(slot(page, 'C3')).toHaveText('=B3-25');
  const delivered = page.waitForEvent('download');
  await action(page, /导出模板|Export template/).click();
  const download = await delivered;
  expect(download.suggestedFilename()).toBe('区域销售核算.json');
  const template = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(template).toMatchObject({
    format: 'auraboot.report-template',
    version: 2,
    dsl: { layout: { kind: 'cellGrid', merges: [{ rowSpan: 1, columnSpan: 3 }] } },
  });
  const [title, , , , region, amount, formula] = template.dsl.layout.cells;
  expect(template.dsl.layout.merges[0].anchor).toBe(title.id);
  expect(amount.scope.left).toEqual({ mode: 'explicit', cell: region.id });
  expect(formula.content.expr.left.cell).toBe(amount.id);
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await expect(slot(page, 'A1')).toHaveAttribute('colspan', '3');
  await expect(slot(page, 'C3')).toHaveText('=B3-25');
  const pid = page.url().split('/').pop();
  const saved = await request.get('/api/report-definitions/' + pid);
  expect((await saved.json()).data.dsl).toEqual(template.dsl);
  await action(page, /预览数据|Preview data/).click();
  const matrix = page.getByTestId('instance-matrix');
  await expect(matrix.getByRole('row').filter({ hasText: 'East' })).toContainText('300');
  await expect(matrix.getByRole('row').filter({ hasText: 'West' })).toContainText('260');
  await matrix.screenshot({ path: test.info().outputPath('regional-values.png') });
  await page
    .getByLabel(/模板文件|Template file/)
    .setInputFiles({
      name: download.suggestedFilename(),
      mimeType: 'application/json',
      buffer: readFileSync(await download.path()),
    });
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await expect(slot(page, 'C3')).toHaveText('=B3-25');
  await snap(page, 'C01-H-import');
});
