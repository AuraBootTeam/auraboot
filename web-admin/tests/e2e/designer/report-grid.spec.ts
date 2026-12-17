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

async function modelGrid(page: Page, code: string, calendar = false) {
  await page.goto('/report-designer');
  await action(page, /导入报表模板|Import report template/).click({ timeout: 45000 });
  await page.getByLabel(/报表编码|Report code/).fill(code);
  await action(page, /新建空白表格|New blank grid/).click();
  await page.getByLabel(/报表标题|Report title/).fill('区域销售核算');
  await page.getByLabel(/业务模型|Business model/).selectOption('e2et_order', { timeout: 20000 });
  for (const field of ['title', 'remark', 'amount', ...(calendar ? ['date'] : [])]) {
    const check = page.locator('input[type=checkbox][value="e2et_order_' + field + '"]');
    await check.check();
    if (field === 'remark' || field === 'date')
      await check.locator('../..').getByRole('checkbox').last().check();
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
  await editor.getByRole('combobox', { name: /样式|Style/ }).selectOption('title');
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
  await page.getByLabel(/模板文件|Template file/).setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'application/json',
    buffer: readFileSync(await download.path()),
  });
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await expect(slot(page, 'C3')).toHaveText('=B3-25');
  await snap(page, 'C01-H-import');
});

test('C02 finance edits trace only the selected formula and incremental results match full evaluation', async ({
  page,
}) => {
  const code = 'calc' + randomUUID().replaceAll('-', '').slice(0, 10);
  await modelGrid(page, code);
  for (const [key, value] of [
    ['B4', '270'],
    ['C4', '286'],
    ['B5', '930'],
    ['C5', '998'],
    ['D4', '=C4-B4'],
    ['D5', '=C5-B5'],
    ['B11', '=SUM(B4:B5)'],
    ['C11', '=SUM(C4:C5)'],
    ['E11', '=IF(B11=0,0,C11/B11)'],
  ])
    await enter(page, key, value);
  const panel = page.getByTestId('trial-panel');
  const editor = page.getByTestId('grid-editor');
  await editor.getByLabel(/^格式|^Format/).selectOption('percent');
  await editor.getByLabel(/小数位|Decimals/).selectOption('1');
  async function compute(name: RegExp) {
    const pending = page.waitForResponse(
      (r) => r.url().endsWith('/report-definitions/calculate') && r.request().method() === 'POST',
    );
    await action(page, name).click();
    const response = await pending;
    const json = await response.json();
    expect(response.ok(), JSON.stringify(json).slice(0, 300)).toBeTruthy();
    expect(json.data?.calculation, JSON.stringify(json).slice(0, 300)).toBeDefined();
    return json.data;
  }
  const cold = await compute(/全量重算|Full calculation/);
  expect(cold.calculation.evaluated).toBe(5);
  await expect(panel).toContainText('107.0%');
  await enter(page, 'B4', '300');
  await expect(panel.getByTestId('instance-matrix')).toHaveCount(0);
  const changed = await compute(/增量试算|Recalculate/);
  expect(changed.calculation).toMatchObject({ resumed: true, evaluated: 3, reused: 2, removed: 0 });
  await expect(panel).toContainText('104.4%');
  await expect(panel.getByTestId('instance-matrix')).toContainText('-14');
  expect(changed.preview.instances.map((x: { value: string }) => x.value)).toEqual(
    expect.arrayContaining(['-14', '1230', '1284']),
  );
  await panel.screenshot({ path: test.info().outputPath('RPT-C02-H-success.png') });
  const full = await compute(/全量重算|Full calculation/);
  expect(changed.preview.instances).toEqual(full.preview.instances);
  await slot(page, 'E11').click();
  const debug = await compute(/调试公式|Debug formula/);
  expect(debug.calculation.traces[0].steps.map((e: { operator: string }) => e.operator)).toEqual([
    'cell',
    'number',
    'eq',
    'cell',
    'cell',
    'div',
    'if',
  ]);
  const trace = panel.getByTestId('formula-trace');
  await expect(trace).toContainText('1230');
  await action(page, /下一步|Next step/).click();
  await expect(trace).toContainText('2 / 7');
  await trace.screenshot({ path: test.info().outputPath('debug.png') });
  await trace
    .getByRole('button', { name: /定位|Locate/ })
    .first()
    .click();
  await expect(slot(page, 'B11')).toHaveAttribute('aria-selected', 'true');
});

test('C03 create grouped calendar from blank, fill missing months and extend with December', async ({
  page,
  request,
}) => {
  const code = 'cal' + randomUUID().replaceAll('-', '').slice(0, 10);
  for (const [region, month, amount] of [
    ['East', '09', 100],
    ['East', '10', 125],
    ['East', '11', 150],
    ['West', '09', 60],
    ['West', '11', 80],
    ['East', '12', 50],
  ]) {
    const res = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: region,
        e2et_order_date: '2026-' + month + '-01',
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      },
    });
    expect((await res.json()).data).toBeTruthy();
  }
  await modelGrid(page, code, true);
  const grid = page.getByTestId('grid-editor');
  const drag = (field: string, pos: string) =>
    grid.locator('[data-binding="field:e2et_order_' + field + '"]').dragTo(slot(page, pos));
  await drag('date', 'B2');
  await grid
    .locator('summary')
    .filter({ hasText: /月份轴|Month axis/ })
    .click();
  await grid.getByLabel(/期间开始|Period start/).fill('2026-09-01');
  await grid.getByLabel(/期间结束|Period end/).fill('2026-11-30');
  await grid.getByLabel(/上一行显示季度|Quarter above/).check();
  await action(page, /按自然月展开|Expand calendar/).click();
  await expect(slot(page, 'B1')).toContainText(/季度|Quarter/);
  await drag('remark', 'A3');
  await grid
    .locator('summary')
    .filter({ hasText: /重复带|Repeat band/ })
    .click();
  await grid.getByLabel(/结束行|Last row/).selectOption({ label: '4' });
  await action(page, /按此字段分组|Group by field/).click();
  await drag('amount', 'B3');
  await grid.getByLabel(/数据展示|Display/).selectOption('sum');
  await slot(page, 'C3').click();
  await grid
    .locator('summary')
    .filter({ hasText: /窗口计算|Window function/ })
    .click();
  await action(page, /^环比$|^Month over month$/).click();
  await enter(page, 'C4', '=SUM(B3)');
  await enter(page, 'A4', '小计');
  const calc = async () => {
    const wait = page.waitForResponse(
      (r) => r.url().endsWith('/report-definitions/calculate') && r.request().method() === 'POST',
    );
    await action(page, /增量试算|Recalculate/).click();
    const res = await wait;
    const response = await res.json();
    expect(response.data?.preview, JSON.stringify(response).slice(0, 300)).toBeDefined();
    const body = res.request().postDataJSON();
    const values = (kind: string) =>
      response.data.preview.instances.filter(
        (cell: { id: string }) =>
          cell.id ===
          body.dsl.layout.cells.find((c: { content: { kind: string } }) => c.content.kind === kind)
            .id,
      );
    return {
      sales: values('measure'),
      totals: values('formula'),
      rates: values('window'),
      stats: response.data.calculation,
    };
  };
  const initial = await calc();
  expect(initial.sales).toHaveLength(6);
  expect(initial.sales.filter((x: { value: string | null }) => x.value == null)).toHaveLength(1);
  expect(initial.rates.map((x: { value: string | null }) => x.value)).toEqual(['0.2', null]);
  expect(initial.totals.map((x: { value: string }) => x.value)).toEqual(['375', '140']);
  await page
    .getByTestId('trial-panel')
    .locator('summary')
    .filter({ hasText: /试算参数|Trial parameters/ })
    .click();
  await grid.getByLabel(/期间结束|Period end/).fill('2026-12-31');
  const changed = await calc();
  expect(changed.sales).toHaveLength(8);
  expect(changed.totals.map((x: { value: string }) => x.value)).toEqual(['425', '140']);
  await expect(grid.getByTestId('instance-matrix')).toContainText('425');
  await grid
    .getByTestId('trial-panel')
    .screenshot({ path: test.info().outputPath('RPT-C03-H-success.png') });
});

test('C01 IME input, atomic clipboard and mixed reference fill', async ({ page, context }) => {
  await modelGrid(page, 'grid' + randomUUID().replaceAll('-', '').slice(0, 12));
  const editor = page.getByTestId('grid-editor');
  const bar = editor.getByLabel(/公式栏|Formula bar/);
  await slot(page, 'A1').click();
  await bar.focus();
  const ime = await context.newCDPSession(page);
  await ime.send('Input.imeSetComposition', {
    text: '区域核算',
    selectionStart: 4,
    selectionEnd: 4,
  });
  await ime.send('Input.insertText', { text: '区域核算' });
  await bar.press('Enter');
  await expect(slot(page, 'A1')).toHaveText('区域核算');
  await snap(page, 'C01-UI-ime');
  await action(page, /^撤销$|^Undo$/).click();
  await expect(slot(page, 'A1')).toHaveText('');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('10\t20\n5\t15'));
  const pasteAt = async (key: string) => {
    await slot(page, key).click();
    await editor.getByRole('grid').focus();
    await page.keyboard.press('ControlOrMeta+v');
  };
  await pasteAt('J16');
  await expect(editor.getByRole('alert')).toContainText(/超出表格范围|Outside the grid/);
  await expect(slot(page, 'J16')).toHaveText('');
  await snap(page, 'C01-N-boundary');
  await pasteAt('A1');
  await expect(slot(page, 'B2')).toHaveText('15');
  await enter(page, 'C1', '=A1+$B$1');
  await slot(page, 'C2').click({ modifiers: ['Shift'] });
  await action(page, /^填充$|^Fill$/).click();
  await slot(page, 'C2').click();
  await expect(bar).toHaveValue('=A2+$B$1');
  await bar.fill('=1+');
  await expect(action(page, /重新编译|Recompile/)).toBeDisabled();
  await bar.press('Escape');
  await expect(bar).toHaveValue('=A2+$B$1');
});
