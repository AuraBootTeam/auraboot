import './report-receipt';
import { sealedRun } from './report-seal';
import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 } });
test.setTimeout(120000);
const slot = (page: Page, key: string) => page.locator('[data-slot="' + key + '"]');
const action = (page: Page, name: RegExp) => page.getByRole('button', { name });
async function enter(page: Page, key: string, value: string) {
  await slot(page, key).click();
  await expect(slot(page, key)).toHaveAttribute('aria-selected', 'true');
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await bar.fill(value);
  await bar.press('Enter');
}
const snap = async (page: Page, id: string) => {
  await page
    .getByTestId('grid-editor')
    .screenshot({ path: test.info().outputPath('RPT-' + id + '.png') });
};

async function modelGrid(
  page: Page,
  code: string,
  calendar = false,
  block = false,
  summary = false,
  teamGrain = false,
  title = '区域销售核算',
) {
  await page.goto('/report-designer');
  await action(page, /导入报表模板|Import report template/).click({ timeout: 45000 });
  await page.getByLabel(/报表编码|Report code/).fill(code);
  await action(
    page,
    block ? /新建区块报表|New block report/ : /新建空白表格|New blank grid/,
  ).click();
  await page.getByLabel(/报表标题|Report title/).fill(title);
  await page.getByLabel(/业务模型|Business model/).selectOption('e2et_order', { timeout: 20000 });
  for (const field of [
    'title',
    'remark',
    'amount',
    ...(summary ? ['desc'] : []),
    ...(calendar ? ['date'] : []),
  ]) {
    const check = page.locator('input[type=checkbox][value="e2et_order_' + field + '"]');
    await check.check();
    if (field === 'remark' || field === 'date' || (teamGrain && field === 'desc'))
      await check.locator('../..').getByRole('checkbox').last().check();
  }
  await page.getByLabel(/筛选字段|Filter field/).selectOption('e2et_order_title');
  await page.getByLabel(/等于|Equals/).fill(code);
  await action(page, /开始设计|Start designing/).click();
}
test('UX16 navigate a formula reference and return to its source', async ({ page }, info) => {
  await modelGrid(page, 'grid' + randomUUID().replaceAll('-', '').slice(0, 12));
  const editor = page.getByTestId('grid-editor');
  const bar = editor.getByLabel(/公式栏|Formula bar/);
  for (const [ref, text] of [
    ['A1', '125'],
    ['B1', '=A1+2'],
  ]) {
    await slot(page, ref).click();
    await bar.fill(text);
    await bar.press('Enter');
  }
  const address = editor.getByLabel(/定位单元格或区域|Go to cell or range/);
  await address.fill('A1:B1');
  await address.press('Enter');
  await slot(page, 'B1').click();
  const menu = editor.locator('summary').filter({ hasText: /追踪引用|References/ });
  await menu.click();
  await editor.screenshot({ path: info.outputPath('formula.png') });
  await editor.getByRole('button', { name: /^(公式|Formula) · A1$/ }).click();
  await expect(bar).toHaveValue('125');
  await editor.getByRole('button', { name: /回到来源|Go back/ }).click();
  await expect(bar).toHaveValue('=A1+2');
});
test('C01 blank model grid, merge history, drag, parent, formula, save and real calculation', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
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
  await expect(slot(page, 'B3')).toHaveAttribute('aria-selected', 'true');
  const display = editor.getByLabel(/数据展示|Display/);
  await display.selectOption('sum');
  await expect(display).toHaveValue('sum');
  const parent = editor.getByLabel(/左父格|Left parent/);
  await parent.selectOption({ label: 'A3' });
  await expect(parent.locator('option:checked')).toHaveText('A3');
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

async function calendarBook(
  page: Page,
  request: Parameters<typeof seedModel>[0],
  code = 'cal' + randomUUID().replaceAll('-', '').slice(0, 10),
  history: [string, string, number][] = [],
) {
  for (const [region, month, amount] of [
    ['East', '09', 100],
    ['East', '10', 125],
    ['East', '11', 150],
    ['West', '09', 60],
    ['West', '11', 80],
    ['East', '12', 50],
    ...history,
  ]) {
    const res = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: region,
        e2et_order_date: (String(month).length === 2 ? '2026-' : '') + month + '-01',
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
  const drag = async (field: string, pos: string) => {
    const source = grid.locator('[data-binding="field:e2et_order_' + field + '"]');
    const target = slot(page, pos);
    await source.hover();
    await target.scrollIntoViewIfNeeded();
    await expect(source).toBeInViewport();
    await expect(target).toBeInViewport();
    await source.dragTo(target, { steps: 12 });
    await expect(target).toHaveAttribute('aria-selected', 'true');
  };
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
  return grid;
}
test('C04 reconcile rolling and fiscal windows across sparse months and year boundaries', async ({
  page,
  request,
}) => {
  const code = 'fiscal' + randomUUID().replaceAll('-', '').slice(0, 10);
  const grid = await calendarBook(page, request, code, [
    ['East', '2025-12', 75],
    ['East', '2026-01', 50],
    ['West', '2025-12', 20],
    ['West', '2026-01', 0],
    ['West', '2026-10', 0],
    ['Historic', '2025-12', 999],
    ['East', '2025-11', 999],
  ]);
  for (const [address, month] of [
    ['D3', '12'],
    ['E3', '12'],
    ['F3', '1'],
  ] as const) {
    await slot(page, address).click();
    const section = grid.locator('details').filter({
      has: page.locator(':scope > summary').filter({ hasText: /窗口计算|Window function/ }),
    });
    const rolling = address === 'D3';
    const picker = section.getByLabel(
      rolling ? /移动窗口月数|Rolling months/ : /财年起始月|Fiscal start month/,
    );
    if (!(await picker.isVisible())) await section.locator('summary').click();
    await picker.selectOption(month);
    await section
      .getByRole('button', { name: rolling ? /移动平均|Moving average/ : /年内累计|Year to date/ })
      .click();
  }
  await slot(page, 'E3').click();
  await expect(grid.getByLabel(/财年起始月|Fiscal start month/)).toHaveValue('12');
  const calculate = async () => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/report-definitions/calculate') && r.request().method() === 'POST',
    );
    await action(page, /增量试算|Recalculate/).click();
    const result = await response;
    const data = (await result.json()).data;
    expect(data?.preview).toBeDefined();
    const cells = result.request().postDataJSON().dsl.layout.cells as {
      id: string;
      content: { kind: string; operation?: { op: string; startMonth?: number } };
    }[];
    const values = (op: string, startMonth?: number) => {
      const cell = cells.find(
        (c) =>
          c.content.kind === op ||
          (c.content.operation?.op === op && c.content.operation.startMonth === startMonth),
      );
      expect(cell).toBeDefined();
      return data.preview.instances
        .filter((x: { id: string }) => x.id === cell!.id)
        .map((x: { value: string | null }) => (x.value === null ? null : Number(x.value)));
    };
    return [
      values('movingAverage'),
      values('yearToDate', 12),
      values('yearToDate', 1),
      values('growth'),
      values('formula'),
    ];
  };
  const actual = await calculate();
  expect(actual).toEqual([
    [100, 32],
    [500, 160],
    [425, 140],
    [0.2, null],
    [375, 140],
  ]);
  await expect(grid.getByTestId('instance-matrix')).toContainText('500');
  await expect(grid.getByTestId('instance-matrix')).toContainText(/财年累计（12 月起）|Fiscal YTD/);
  await grid.getByTestId('trial-panel').screenshot({ path: test.info().outputPath('RPT-C04.png') });
  if (process.env.REPORT_SNAPSHOT_TEST === '1') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const { rows } = await db.query(
        `WITH months AS (
        SELECT e2et_order_remark region,date_trunc('month',e2et_order_date) m,sum(e2et_order_amount) total
        FROM mt_e2et_order WHERE e2et_order_title=$1 AND e2et_order_date BETWEEN DATE '2025-12-01' AND DATE '2026-11-30'
        GROUP BY 1,2
      ) SELECT region,avg(total) rolling,sum(total) fiscal,sum(total) FILTER (WHERE m>=DATE '2026-01-01') natural_total,
        (sum(total) FILTER (WHERE m=DATE '2026-11-01') / nullif(sum(total) FILTER (WHERE m=DATE '2026-10-01'),0))-1 growth,
        sum(total) FILTER (WHERE m>=DATE '2026-09-01') subtotal
        FROM months GROUP BY region HAVING max(m)>=DATE '2026-09-01' ORDER BY region`,
        [code],
      );
      expect(rows.map((r) => r.region)).toEqual(['East', 'West']);
      expect(actual).toEqual(
        ['rolling', 'fiscal', 'natural_total', 'growth', 'subtotal'].map((k) =>
          rows.map((r) => (r[k] === null ? null : Number(r[k]))),
        ),
      );
    } finally {
      await db.end();
    }
  }
  await grid
    .getByTestId('trial-panel')
    .locator('summary')
    .filter({ hasText: /试算参数|Trial parameters/ })
    .click();
  await grid.getByLabel(/期间结束|Period end/).fill('2026-12-31');
  expect(await calculate()).toEqual([
    [95, 35],
    [50, null],
    [475, 140],
    [-2 / 3, null],
    [425, 140],
  ]);
});

test('C03 create grouped calendar from blank, fill missing months and extend with December', async ({
  page,
  request,
}) => {
  const grid = await calendarBook(page, request);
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

async function seedModel(request: import('@playwright/test').APIRequestContext) {
  const code = 'grid' + randomUUID().replaceAll('-', '').slice(0, 12);
  for (const [region, amount] of [
    ['East', 325],
    ['West', 285],
  ]) {
    const response = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: region,
        e2et_order_desc: '合计',
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      },
    });
    expect(response.ok()).toBeTruthy();
    expect((await response.json()).data).toBeTruthy();
  }

  return code;
}
for (const block of [true, false])
  test(
    'M01 ' + (block ? 'Block' : 'CellGrid') + ' builds a metric and a parameter from a blank model',
    async ({ page, request }) => {
      const code = await seedModel(request);
      await modelGrid(page, code, false, block);
      const panel = page.getByTestId('data-model');
      await panel.locator('summary').click();
      const button = (name: RegExp) => panel.getByRole('button', { name });
      if (!block) {
        await panel.getByLabel(/指标名称|Measure name/).fill('总销售');
        await button(/添加指标|Add measure/).click();
      }
      await panel.getByLabel(/指标名称|Measure name/).fill('双倍销售');
      await panel.getByLabel(/计算方式|Calculation/).selectOption('derived');
      const nodes = panel.getByLabel(/公式节点|Formula node/);
      await nodes.first().selectOption('mul');
      await nodes.nth(2).selectOption('number');
      await panel.getByLabel(/常数值|Constant value/).fill('2');
      await panel.screenshot({
        path: test.info().outputPath(block ? 'block-model.png' : 'grid-model.png'),
      });
      await button(/添加指标|Add measure/).click();
      await button(/参数筛选|Filters/).click();
      await panel.getByLabel(/条件字段|Condition field/).selectOption('e2et_order_remark');
      await panel.getByLabel(/参数名称|Parameter name/).fill('业务区域');
      await panel.getByLabel(/参数默认值|Default value/).fill('East');
      await button(/应用筛选|Apply filter/).click();
      await expect(panel).toContainText('业务区域');
      await panel.locator('summary').click();
      if (block) {
        await page.getByTestId('add-cards').click();
        await page.getByTestId('block-editor').getByLabel('双倍销售').check();
      } else {
        await slot(page, 'A1').click();
        await page.locator('[data-binding]').filter({ hasText: '双倍销售' }).click();
      }
      await action(page, /重新编译|Recompile/).click();
      await expect(page.getByTestId('report-plan')).toBeVisible();
      await action(page, /保存报表|Save report/).click();
      await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
      await page.reload();
      const pid = page.url().split('/').pop();
      const doc = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
      expect(doc.measures.at(-1).expr).toMatchObject({
        kind: 'binary',
        op: 'mul',
        left: { measure: doc.measures[0].id },
        right: { value: '2' },
      });
      expect(doc.datasets[0].filters.at(-1).value.param).toBe(doc.parameters[0].id);
      const runtime = page.getByTestId('report-runtime');
      await runtime.locator(':scope > summary').click({ timeout: 30000 });
      const seal = () => runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
      await seal();
      await expect(runtime.getByTestId('sealed-preview')).toContainText('650', { timeout: 15000 });
      if (!block)
        await page
          .getByTestId('trial-panel')
          .locator('summary')
          .filter({ hasText: /试算参数|Trial parameters/ })
          .click();
      await page.getByLabel('业务区域', { exact: true }).first().fill('West');
      await seal();
      await expect(runtime.getByTestId('sealed-preview')).toContainText('570', { timeout: 15000 });
      await expect(runtime.getByTestId('sealed-preview')).not.toContainText('650');
    },
  );

test('M02 Block binds independent model projections and retains measure identity on edit', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code, false, true);
  const panel = await addRegional(page, code);
  await page.getByTestId('add-cards').click();
  await page
    .getByLabel(/绑定数据集|Dataset/)
    .last()
    .selectOption('regional');
  await expect(page.getByTestId('canvas-cards')).toContainText('区域金额');
  await panel.getByRole('button', { name: /编辑指标 区域金额|Edit measure 区域金额/ }).click();
  await panel.getByLabel(/计算方式|Calculation/).selectOption('avg');
  await panel.getByLabel(/指标名称|Measure name/).fill('平均订单金额');
  await panel.getByRole('button', { name: /更新指标|Update measure/ }).click();
  await expect(page.getByTestId('canvas-cards')).toContainText('平均订单金额');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  await page.reload();
  const runtime = page.getByTestId('report-runtime');
  await runtime.locator(':scope > summary').click({ timeout: 30000 });
  await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  for (const text of ['610', '平均订单金额', '305'])
    await expect(runtime.getByTestId('sealed-preview')).toContainText(text, { timeout: 15000 });
  await runtime
    .getByTestId('paper-sheet')
    .screenshot({ path: test.info().outputPath('model-output.png') });
});

async function addRegional(page: Page, code: string, many = false) {
  const panel = page.getByTestId('data-model');
  await panel.locator('summary').click();
  await panel.getByRole('button', { name: /追加业务模型|Add model/ }).click();
  await panel.getByLabel(/数据集编码|Dataset code/).fill('main');
  await expect(panel.getByRole('alert')).toBeVisible();
  await panel.getByLabel(/数据集编码|Dataset code/).fill('regional');
  await panel
    .getByRole('combobox', { name: /^(业务模型|Business model)/ })
    .selectOption('e2et_order', { timeout: 20000 });
  for (const field of ['title', 'remark', 'amount']) {
    const check = panel.locator('input[type=checkbox][value="e2et_order_' + field + '"]');
    await check.check();
    if (field === 'remark' || (many && field === 'amount'))
      await check.locator('../..').getByRole('checkbox').last().check();
  }
  await panel.getByLabel(/筛选字段|Filter field/).selectOption('e2et_order_title');
  await panel.getByLabel(/等于|Equals/).fill(code);
  await panel.getByRole('button', { name: /添加数据集|Add dataset/ }).click();
  await panel.getByLabel(/指标名称|Measure name/).fill('区域金额');
  await panel.getByRole('button', { name: /添加指标|Add measure/ }).click();
  return panel;
}
async function relationBook(page: Page, request: Parameters<typeof seedModel>[0]) {
  const code = await seedModel(request);
  const detail = code + 'detail';
  for (const amount of [40, 83]) {
    const response = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: detail,
        e2et_order_remark: 'East',
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      },
    });
    expect((await response.json()).data).toBeTruthy();
  }
  await modelGrid(page, code);
  await page.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A1'));
  await page
    .getByTestId('grid-editor')
    .locator('summary')
    .filter({ hasText: /重复带|Repeat band/ })
    .click();
  await page.getByLabel(/结束行|Last row/).selectOption({ label: '2' });
  await action(page, /按此字段分组|Group by field/).click();
  const panel = await addRegional(page, detail, true);
  await panel.locator('summary').click();
  await slot(page, 'B1').click();
  const bind = page.getByTestId('relation-binding');
  await expect(bind.getByRole('checkbox', { name: /一对一|One to one/ })).toBeDisabled();
  await bind.screenshot({ path: test.info().outputPath('join.png') });
  await action(page, /绑定明细汇总|Bind detail total/).click();
  await expect(slot(page, 'B1')).toContainText('区域金额');
  await action(page, /^撤销$|^Undo$/).click();
  await expect(bind).toBeVisible();
  await action(page, /^重做$|^Redo$/).click();
}
test('M03 CellGrid aggregates two matching details and zero-fills an unmatched group', async ({
  page,
  request,
}) => {
  await relationBook(page, request);
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  await page.reload();
  await expect(slot(page, 'B1')).toContainText('区域金额', { timeout: 20000 });
  await action(page, /预览数据|Preview data/).click();
  const matrix = page.getByTestId('report-dataset');
  await expect(matrix.getByRole('row').filter({ hasText: 'East' })).toContainText('123', {
    timeout: 15000,
  });
  await expect(
    matrix
      .getByRole('row')
      .filter({ hasText: 'West' })
      .getByRole('cell')
      .filter({ hasText: /^0([.]0+)?$/ }),
  ).toHaveCount(1);
  const run = page.getByTestId('report-runtime');
  await run.locator('summary').click();
  await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  for (const label of ['East', '123', 'West'])
    await expect(run.getByTestId('sealed-preview')).toContainText(label, { timeout: 15000 });
  await matrix.screenshot({ path: test.info().outputPath('joined-data.png') });
});

test('CX01 independent sales lanes, multi-range forms, brush and drag fill survive export', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1580, height: 1280 });
  const code = await seedModel(request);
  await modelGrid(page, code, false, false, true);
  const editor = page.getByTestId('grid-editor'),
    tools = editor.getByTestId('sheet-tools');
  const click = (a: string) => slot(page, a).click();
  const extend = (a: string) => slot(page, a).click({ modifiers: ['Shift'] });
  const add = (a: string) => slot(page, a).click({ modifiers: ['ControlOrMeta'] });
  const button = (name: RegExp) => tools.getByRole('button', { name });
  await enter(page, 'A1', '销售结算单');
  await enter(page, 'D1', '财务复核');
  await click('A1');
  await extend('C1');
  await add('D1');
  await extend('E2');
  await expect(editor.locator('td[aria-selected=true]')).toHaveCount(7);
  await button(/^套表$|Form layout/).click();
  await button(/生成套表栏位|Create form fields/).click();
  await expect(slot(page, 'A1')).toHaveAttribute('colspan', '3');
  await expect(slot(page, 'D1')).toHaveAttribute('rowspan', '2');
  await click('A1');
  await add('D1');
  await page.keyboard.press('Control+b');
  for (const a of ['A1', 'D1']) await expect(slot(page, a)).toHaveCSS('font-weight', '700');
  await enter(page, 'A2', '区域');
  await enter(page, 'B2', '销售额');
  await click('A1');
  await button(/格式刷|Format painter/).click();
  await click('A2');
  await expect(slot(page, 'A2')).toHaveCSS('font-weight', '700');
  await expect(slot(page, 'A2')).toHaveText('区域');
  await click('A1');
  await add('D1');
  await editor.getByRole('combobox', { name: /^样式$|^Style$/ }).selectOption('title');
  await enter(page, 'A5', '基数');
  await enter(page, 'B5', '调整后');
  await click('A2');
  await extend('B2');
  await add('A5');
  await extend('B5');
  await editor.getByRole('combobox', { name: /^样式$|^Style$/ }).selectOption('header');
  await enter(page, 'A6', '10');
  await enter(page, 'A7', '20');
  await enter(page, 'B6', '=A6+1');
  await click('B6');
  await editor.getByTestId('fill-handle').dragTo(slot(page, 'B7'));
  await expect(slot(page, 'B7')).toHaveText('21');
  await click('B7');
  await expect(editor.getByLabel(/公式栏|Formula bar/)).toHaveValue('=A7+1');
  await page.keyboard.press('Control+z');
  await expect(slot(page, 'B7')).toHaveText('');
  await page.keyboard.press('Control+y');
  await expect(slot(page, 'B7')).toHaveText('21');
  for (const [pos, field] of [
    ['A3', 'remark'],
    ['B3', 'amount'],
    ['D3', 'desc'],
    ['E3', 'amount'],
  ]) {
    await editor.locator('[data-binding="field:e2et_order_' + field + '"]').dragTo(slot(page, pos));
    if (field === 'amount') await editor.getByLabel(/数据展示|Display/).selectOption('sum');
  }
  await button(/独立区域与分栏|Regions and lanes/).click();
  await click('A3');
  await extend('B3');
  await tools.getByLabel(/栏数|Lanes/).selectOption('2');
  await button(/应用独立区域|Apply regions/).click();
  await click('D3');
  await extend('E3');
  await tools.getByLabel(/栏数|Lanes/).selectOption('1');
  await button(/应用独立区域|Apply regions/).click();
  await expect(tools).toContainText('D3–E3');
  await click('D3');
  await extend('E3');
  await editor.getByRole('combobox', { name: /^样式$|^Style$/ }).selectOption('total');
  await snap(page, 'CX01-canvas');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  const pid = page.url().split('/').pop();
  await page.reload();
  await expect(slot(page, 'B7')).toHaveText('21', { timeout: 20000 });
  const stored = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  expect(stored.layout.regions.map((r: { lanes: number }) => r.lanes)).toEqual([2, 1]);
  const panel = editor.getByTestId('paper-panel');
  await panel.locator('summary').click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet').first();
  for (const v of ['East', 'West', '325', '285', '610', '21']) await expect(sheet).toContainText(v);
  await sheet.screenshot({ path: test.info().outputPath('lanes.png') });
  for (const format of ['pdf', 'xlsx']) {
    const downloaded = page.waitForEvent('download');
    await panel
      .getByRole('button', {
        name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
      })
      .click();
    const file = test.info().outputPath('lanes.' + format);
    await (await downloaded).saveAs(file);
    if (format === 'pdf') {
      const { execFileSync } = await import('node:child_process');
      const text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
      expect(text).toMatch(/East.*West.*610|West.*East.*610/);
    } else {
      const XLSX = await import('xlsx');
      const book = XLSX.read(readFileSync(file), { type: 'buffer' });
      const ws = book.Sheets[book.SheetNames[0]];
      expect([ws.A3.v, ws.C3.v].sort()).toEqual(['East', 'West']);
      expect([ws.B3.v, ws.D3.v].sort()).toEqual([285, 325]);
      expect(ws.G3.v).toBe(610);
    }
  }
});

test('CP01 calibrate a printable form and switch between proof and preprinted stock', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1580, height: 1280 });
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '销售结算单');
  await enter(page, 'B1', '125');
  await enter(page, 'C1', '=B1+200');
  const panel = page.getByTestId('paper-panel');
  const form = panel.getByTestId('imprint');
  const open = async () => {
    await panel.locator('summary').first().click();
    await form.getByRole('button', { name: /套打与校准|Form printing/ }).click();
  };
  await open();
  await action(page, /启用套打|Enable form printing/).click();
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1188;
    c.height = 840;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#edf4fa';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = '#155e75';
    ctx.lineWidth = 2;
    ctx.strokeRect(36, 32, 1116, 760);
    ctx.font = 'bold 26px sans-serif';
    ctx.fillStyle = '#155e75';
    ctx.fillText('财务专用联', 870, 85);
    ctx.font = '20px sans-serif';
    ctx.fillText('金额（元）', 70, 178);
    ctx.strokeRect(188, 140, 310, 56);
    return c.toDataURL().split(',')[1];
  });
  await form.locator('input[type=file]').setInputFiles({
    name: 'receipt.png',
    mimeType: 'image/png',
    buffer: Buffer.from(data, 'base64'),
  });
  await form.getByLabel(/PDF 印底图|Include background/).check();
  const place = async (a: string) => {
    await form.getByLabel(/套打来源格|Form cell/).selectOption({ label: a });
    await action(page, /放置字段|Place field/).click();
  };
  await action(page, /放置字段|Place field/).click();
  await place('C1');
  const field = form.locator('[data-imprint="C1"]');
  const before = (await field.boundingBox())!;
  await field.hover();
  await page.mouse.down();
  await page.mouse.move(before.x + 165, before.y + 42, { steps: 8 });
  await page.mouse.up();
  expect((await field.boundingBox())!.x).toBeGreaterThan(before.x + 60);
  const set = async (label: RegExp, v: string) => {
    const input = form.getByLabel(label);
    await input.fill(v);
    await input.press('Tab');
  };
  await set(/左距|Left$/, '48');
  await set(/顶距|Top$/, '36');
  await set(/水平校准|Horizontal offset/, '1.2');
  await set(/垂直校准|Vertical offset/, '-0.5');
  await form.getByLabel(/本机校准方案|Local calibration/).fill('采购针式');
  await form.getByRole('button', { name: /保存校准|Save calibration/ }).click();
  await form.getByRole('button', { name: /校准归零|Reset offsets/ }).click();
  await expect(form.getByLabel(/水平校准|Horizontal offset/)).toHaveValue('0');
  await form.getByRole('button', { name: /采购针式 ·/ }).click();
  await expect(form.getByLabel(/水平校准|Horizontal offset/)).toHaveValue('1.2');
  await form.getByRole('button', { name: /删除方案 采购针式|Delete profile 采购针式/ }).click();
  await form.screenshot({ path: test.info().outputPath('calibrate.png') });
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await open();
  await expect(form.getByLabel(/水平校准|Horizontal offset/)).toHaveValue('1.2');
  for (const proof of [true, false]) {
    if (!proof) await form.getByLabel(/PDF 印底图|Include background/).uncheck();
    await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
    const sheet = panel.getByTestId('paper-sheet');
    await expect(sheet).toContainText('325');
    await expect(sheet.locator('img')).toHaveCount(proof ? 1 : 0);
    await expect(sheet.locator('[data-stamp]')).toHaveCount(2);
    const loc = sheet.locator('[data-stamp]').filter({ hasText: '325' });
    expect(await loc.evaluate((el) => (el as HTMLElement).style.left)).toBe('49.2mm');
    expect(await loc.evaluate((el) => (el as HTMLElement).style.top)).toBe('35.5mm');
    const name = proof ? 'proof' : 'stock';
    await sheet.screenshot({ path: test.info().outputPath(name + '.png') });
    const download = page.waitForEvent('download');
    await action(page, /下载 PDF|Download PDF/).click();
    const f = test.info().outputPath(name + '.pdf');
    await (await download).saveAs(f);
    const { execFileSync } = await import('node:child_process');
    const text = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' });
    expect(text).toContain('325');
    expect(text).not.toContain('125');
    expect(execFileSync('pdfimages', ['-list', f], { encoding: 'utf8' }).includes('1188')).toBe(
      proof,
    );
  }
});

test('CP02 multi-row record lanes rebalance at physical page boundaries', async ({
  page,
  request,
}) => {
  const code = 'lanes' + randomUUID().replaceAll('-', '').slice(0, 10);
  for (let i = 1; i <= 7; i++) {
    const r = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: 'Store' + i,
        e2et_order_amount: i * 100,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      },
    });
    expect(r.ok()).toBeTruthy();
  }
  await modelGrid(page, code);
  const grid = page.getByTestId('grid-editor'),
    panel = page.getByTestId('paper-panel');
  await enter(page, 'A1', '分店业绩');
  await enter(page, 'B1', '收入');
  await enter(page, 'A3', '经办人');
  await enter(page, 'B3', '签名留存');
  await grid.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A2'));
  await grid.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'B2'));
  await grid.getByLabel(/数据展示|Display/).selectOption('sum');
  await slot(page, 'A2').click();
  await slot(page, 'B3').click({ modifiers: ['Shift'] });
  await action(page, /独立区域与分栏|Regions and lanes/).click();
  await grid.getByLabel(/栏数|Lanes/).selectOption('2');
  await action(page, /应用独立区域|Apply regions/).click();
  await expect(grid.getByTestId('sheet-tools')).toContainText('A2–B3');
  await slot(page, 'A1').click();
  await action(page, /打印排版|Print layout/).click();
  await action(page, /重复表头至第|Repeat through row/).click();
  await panel.locator('summary').first().click();
  await panel.getByLabel(/每页数据行|Rows per page/).fill('5');
  await panel.getByLabel(/每页数据行|Rows per page/).press('Tab');
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await panel.getByLabel(/连续|Continuous/).check();
  const sheets = panel.getByTestId('paper-sheet');
  await expect(sheets).toHaveCount(2);
  const first = sheets.first(),
    second = sheets.nth(1);
  await expect(first).toContainText('Store');
  await expect(second).toContainText('Store');
  for (const [i, s] of [first, second].entries()) {
    await expect(s.getByText('签名留存', { exact: true })).toHaveCount(i === 0 ? 4 : 3);
    await s.screenshot({ path: test.info().outputPath('cards' + i + '.png') });
  }
  const pdf = page.waitForEvent('download');
  await panel.getByRole('button', { name: /下载 PDF|Download PDF/ }).click();
  const output = test.info().outputPath('cards.pdf');
  await (await pdf).saveAs(output);
  const { execFileSync } = await import('node:child_process');
  expect(execFileSync('pdfinfo', [output], { encoding: 'utf8' })).toMatch(/^Pages:\s+2$/m);
  const download = page.waitForEvent('download');
  await action(page, /下载 Excel|Download Excel/).click();
  const f = test.info().outputPath('cards.xlsx');
  await (await download).saveAs(f);
  const XLSX = await import('xlsx');
  const book = XLSX.read(readFileSync(f), { type: 'buffer' });
  expect(book.SheetNames).toHaveLength(2);
  const rows = book.SheetNames.map((name) =>
    ['A2', 'A4', 'C2', 'C4'].map((k) => book.Sheets[name][k]?.v),
  );
  const all = rows.flat().filter(Boolean);
  expect([...all].sort()).toEqual(Array.from({ length: 7 }, (_, i) => 'Store' + (i + 1)));
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    for (const key of ['A2', 'A4', 'C2', 'C4'])
      if (sheet[key])
        expect(sheet[key[0] === 'A' ? 'B' + key[1] : 'D' + key[1]].v).toBe(
          Number(sheet[key].v.slice(-1)) * 100,
        );
  }
});

for (const hide of [false, true])
  test(
    hide
      ? 'CF02 formula hides individual expanded rows and columns before pagination'
      : 'CF01 conditional bars, scale, icons and priority survive sealing and exports',
    async ({ page, request }) => {
      await modelGrid(page, await seedModel(request));
      const grid = page.getByTestId('grid-editor'),
        editor = grid.getByTestId('rule-panel');
      await enter(page, 'A1', '区域');
      await enter(page, 'B1', '业绩');
      await enter(page, 'C1', 'Internal');
      await enter(page, 'D1', 'Target');
      await enter(page, 'D2', '300');
      await grid.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A2'));
      await grid.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'B2'));
      await grid.getByLabel(/数据展示|Display/).selectOption('sum');
      async function add(at: string, effect: string) {
        await slot(page, at).click();
        if (!(await editor.evaluate((el) => el.hasAttribute('open'))))
          await editor.locator('summary').click();
        await editor.getByRole('button', { name: /添加条件|Add rule/ }).click();
        const rule = editor.getByTestId('condition-rule').last();
        await rule.getByLabel(/可视效果|Visual effect/).selectOption(effect);
        return rule;
      }
      if (hide) {
        const col = await add('C1', '');
        await col.getByLabel(/行列显隐|Visibility/).selectOption('column');
        const row = await add('B2', '');
        await row.getByLabel(/行列显隐|Visibility/).selectOption('row');
        await row.getByLabel(/比较方式|Comparison/).selectOption('formula');
        const expr = row.getByLabel(/条件公式|Condition formula/);
        await expr.fill('=B2<D2');
        await expr.press('Enter');
        await expect(row.getByRole('alert')).toHaveCount(0);
      } else {
        await add('B2', 'bar');
        await add('B2', 'icons');
        await add('B2', 'scale');
        const rule = await add('B2', '');
        await rule.getByLabel(/命中样式|Matching style/).selectOption('total');
        await rule.getByLabel(/比较方式|Comparison/).selectOption('gt');
        await rule.getByLabel(/阈值|Threshold/).fill('300');
        await rule.getByLabel(/阈值|Threshold/).press('Tab');
        await rule.getByRole('button', { name: /上移规则|Move rule up/ }).click();
      }
      await editor.screenshot({ path: test.info().outputPath('rules.png') });
      await action(page, /重新编译|Recompile/).click();
      await expect(page.getByTestId('report-plan')).toBeVisible();
      await action(page, /保存报表|Save report/).click();
      await page.waitForURL(/report-designer\/[^/]+$/);
      await page.reload();
      const panel = page.getByTestId('paper-panel');
      await panel.locator('summary').first().click({ timeout: 35000 });
      await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
      const sheet = panel.getByTestId('paper-sheet').first();
      await expect(sheet).toContainText('325', { timeout: 12000 });
      if (hide) {
        await expect(sheet).not.toContainText('Internal');
        await expect(sheet).not.toContainText('West');
        await expect(sheet).toContainText('Target');
      } else {
        await expect(sheet.locator('[data-bar]')).toHaveCount(2);
        await expect(sheet.locator('[data-icon="up"]')).toHaveCount(1);
        await expect(sheet.locator('[data-icon="down"]')).toHaveCount(1);
        await expect(sheet.getByRole('button').filter({ hasText: '325' })).toHaveCSS(
          'background-color',
          'rgb(219, 234, 254)',
        );
        await expect(sheet.getByRole('button').filter({ hasText: '285' })).toHaveCSS(
          'background-color',
          'rgb(252, 224, 220)',
        );
      }
      await sheet.screenshot({ path: test.info().outputPath('sheet.png') });
      const { execFileSync } = await import('node:child_process');
      for (const format of ['pdf', 'xlsx']) {
        const download = page.waitForEvent('download');
        await panel
          .getByRole('button', {
            name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
          })
          .click();
        const f = test.info().outputPath('rules.' + format);
        await (await download).saveAs(f);
        if (format === 'pdf') {
          const text = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' });
          expect(text).toContain('325');
          expect(text.includes('West')).toBe(!hide);
          expect(text.includes('Internal')).toBe(!hide);
        } else {
          const x = await import('xlsx');
          const ws = x.read(readFileSync(f), { type: 'buffer', cellStyles: true }).Sheets['Page 1'];
          if (hide) {
            expect(ws.B2.v).toBe(325);
            expect(ws.C1.v).toBe('Target');
            expect(ws.B3?.v).toBeUndefined();
          } else {
            expect([ws.B2.v, ws.B3.v].sort()).toEqual([285, 325]);
            const drawing = execFileSync('unzip', ['-p', f, 'xl/drawings/drawing1.xml'], {
              encoding: 'utf8',
            });
            expect(drawing).toContain('upArrow');
            expect(drawing).toContain('downArrow');
            expect(drawing).toContain('rect');
            expect([ws.B2.s.fgColor.rgb, ws.B3.s.fgColor.rgb].sort()).toEqual(['DBEAFE', 'FCE0DC']);
          }
        }
      }
      const run = page.getByTestId('report-runtime');
      await run.locator('summary').click();
      await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
      const snapshot = run.getByTestId('sealed-preview');
      await expect(snapshot).toContainText('325', { timeout: 15000 });
      if (hide) await expect(snapshot).not.toContainText('West');
      else await expect(snapshot.locator('[data-bar]')).toHaveCount(2);
    },
  );

test('CF03 imported regional report recalculates colors, signs and shares after changing sales', async ({
  page,
}) => {
  const dsl = JSON.parse(
    readFileSync('../platform/src/test/resources/report/v2.1/conditions.cellgrid.json', 'utf8'),
  );
  await page.goto('/report-designer');
  await action(page, /导入报表模板|Import report template/).click({ timeout: 45000 });
  await page
    .getByLabel(/报表编码|Report code/)
    .fill('cf' + randomUUID().replaceAll('-', '').slice(0, 12));
  await page.getByLabel(/模板文件|Template file/).setInputFiles({
    name: 'conditions.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'auraboot.report-template', version: 2, dsl })),
  });
  await expect(page.getByTestId('report-plan')).toBeVisible({ timeout: 20000 });
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  const preview = async () => panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await preview();
  const sheet = panel.getByTestId('paper-sheet').first();
  await expect(sheet.locator('[data-icon]')).toHaveCount(14);
  await expect(sheet.locator('[data-bar]')).toHaveCount(14);
  await expect(sheet).toContainText('116.5%');
  await expect(sheet).toContainText('24.1%');
  await expect(sheet.locator('[data-icon="up"]')).toHaveCount(2);
  const east = sheet.getByRole('button').filter({ hasText: '华东' });
  await expect(east).toHaveCSS('background-color', 'rgb(204, 243, 229)');
  await sheet.screenshot({ path: test.info().outputPath('before.png') });
  await enter(page, 'B3', '200');
  await preview();
  await expect(sheet).toContainText('50.0%');
  await expect(sheet).toContainText('12.0%');
  await expect(sheet.locator('[data-icon="up"]')).toHaveCount(1);
  await expect(east).toHaveCSS('background-color', 'rgb(252, 224, 220)');
  await sheet.screenshot({ path: test.info().outputPath('after.png') });
});

test('WB01 import XLSX, rebind across sheets and print a sealed two-format report', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  const book = page.getByTestId('workbook');
  await book
    .getByLabel(/Excel 工作簿文件|Excel workbook file/)
    .setInputFiles('tests/e2e/designer/fixtures/quarterly.xlsx');
  const review = book.getByTestId('excel-review');
  await expect(review).toContainText('15');
  await expect(review.getByTestId('import-sheets').locator('li')).toHaveCount(2);
  await book.screenshot({ path: test.info().outputPath('review.png') });
  await book.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
  const tab = (name: string) => book.getByRole('tab', { name, exact: true }).click();
  await expect(slot(page, 'B3')).toContainText('1824');
  await expect(slot(page, 'A1')).toHaveAttribute('colspan', '4');
  await tab('华东 明细');
  await enter(page, 'B3', '425');
  await book.getByRole('button', { name: /重命名|Rename sheet/ }).click();
  await book.getByLabel(/工作表名称|Sheet name/).fill('订单 明细');
  await book.getByRole('button', { name: /确认操作|Confirm action/ }).click();
  await tab('经营汇总');
  await expect(slot(page, 'B3')).toContainText('1924');
  await slot(page, 'B3').click();
  await expect(page.getByLabel(/公式栏|Formula bar/)).toHaveValue(/订单 明细/);
  await page
    .getByTestId('grid-editor')
    .screenshot({ path: test.info().outputPath('designer.png') });
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click({ timeout: 35000 });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await panel.getByLabel(/连续|Continuous/).check();
  const sheets = panel.getByTestId('paper-sheet');
  await expect(sheets).toHaveCount(2);
  await expect(sheets.first()).toContainText('1,924.00');
  await expect(sheets.last()).toContainText('141.7%');
  await expect(sheets.last().locator('[data-bar]')).toHaveCount(6);
  await expect(sheets.last().locator('[data-icon]')).toHaveCount(6);
  await expect(sheets.last().locator('[data-icon="up"]')).toHaveCount(2);
  await expect(sheets.last().locator('[data-icon="down"]')).toHaveCount(2);
  await expect(sheets.last().locator('[data-icon="flat"]')).toHaveCount(2);
  await expect(sheets.first()).not.toContainText('Outside print area');
  await expect(sheets.first().getByRole('button').filter({ hasText: '-65' })).toHaveCSS(
    'background-color',
    'rgb(252, 224, 220)',
  );
  for (const [i, s] of [sheets.first(), sheets.last()].entries())
    await s.screenshot({ path: test.info().outputPath('sheet' + i + '.png') });
  const { execFileSync } = await import('node:child_process');
  for (const format of ['pdf', 'xlsx']) {
    const download = page.waitForEvent('download');
    await panel
      .getByRole('button', {
        name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
      })
      .click();
    const f = test.info().outputPath('report.' + format);
    await (await download).saveAs(f);
    if (format === 'pdf') {
      const txt = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' });
      expect(txt).toContain('1,924.00');
      expect(txt).toContain('141.7%');
      const sizes = execFileSync('pdfinfo', ['-f', '1', '-l', '2', f], { encoding: 'utf8' });
      expect(sizes).toMatch(/1 size:\s+595.* x 841/);
      expect(sizes).toMatch(/2 size:\s+841.* x 595/);
    } else {
      const x = await import('xlsx');
      const wb = x.read(readFileSync(f), { type: 'buffer', cellStyles: true });
      expect(wb.SheetNames).toEqual(['经营汇总', '订单 明细']);
      const ws = wb.Sheets['经营汇总'];
      expect(ws.B3.v).toBe(1924);
      expect(ws.B3.f).toContain('订单 明细');
      expect(ws['!merges']?.[0].e.c).toBe(3);
      expect(ws.A1.s.fgColor.rgb).toBe('183858');
      expect(ws.A7).toBeUndefined();
      const xml = execFileSync('unzip', ['-p', f, 'xl/worksheets/sheet1.xml'], {
        encoding: 'utf8',
      });
      expect(xml).toContain('ySplit="2.0"');
      expect(wb.Sheets['订单 明细'].B3.v).toBe(425);
      const details = wb.Sheets['订单 明细'];
      expect(details.D3.v).toBeCloseTo(425 / 300, 12);
      expect(details.D3.f).toContain('B3/C3');
      expect(
        Object.values(wb.Sheets)
          .flatMap((sheet) => Object.values(sheet))
          .filter((c) => c.f),
      ).toHaveLength(15);
      const drawing = execFileSync('unzip', ['-p', f, 'xl/drawings/drawing1.xml'], {
        encoding: 'utf8',
      });
      expect(drawing).not.toContain('prstDash val=""');
      expect(drawing).toContain('noFill');
    }
  }
  const run = page.getByTestId('report-runtime');
  await run.locator('summary').click();
  await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  const sealed = run.getByTestId('sealed-preview');
  await expect(sealed).toContainText('1,924.00', { timeout: 15000 });
  await sealed.getByRole('button', { name: /向后翻页|Next/ }).click();
  await expect(sealed).toContainText('141.7%');
});

test('WB02 create, copy, order, delete and protect cross-sheet references', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  const book = page.getByTestId('workbook');
  async function manage(op: RegExp, name?: string) {
    await book.getByRole('button', { name: op }).click();
    if (name) await book.getByLabel(/工作表名称|Sheet name/).fill(name);
    await book.getByRole('button', { name: /确认操作|Confirm action/ }).click();
  }
  await enter(page, 'A1', '25');
  await book.getByRole('button', { name: /将选区设为打印区域|Set print area/ }).click();
  await book.getByRole('button', { name: /清除打印区域|Clear print area/ }).click();
  await manage(/新增工作表|Add sheet/, 'Summary');
  await enter(page, 'A1', '=Sheet1!A1*4');
  await expect(slot(page, 'A1')).toContainText('100');
  await manage(/复制工作表|Duplicate sheet/, 'Copy');
  await expect(slot(page, 'A1')).toContainText('100');
  await book.getByRole('button', { name: /左移工作表|Move sheet left/ }).click();
  await expect(book.getByRole('tab')).toHaveText(['Sheet1', 'Copy', 'Summary']);
  await manage(/删除工作表|Delete sheet/);
  await book.getByRole('tab', { name: 'Sheet1' }).click();
  await manage(/删除工作表|Delete sheet/);
  await expect(book.getByRole('tab')).toHaveCount(2);
  await expect(
    page.getByText(/操作会删除现有引用|Would remove an existing reference/),
  ).toBeVisible();
});

test('WB03 reject unsupported Excel formulas without altering the draft', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', 'Keep my draft');
  const x = await import('xlsx');
  const wb = x.utils.book_new(),
    ws = x.utils.aoa_to_sheet([[123]]);
  ws.A1.f = 'UNSUPPORTED(1)';
  const other = x.utils.aoa_to_sheet([['', 1]]);
  other.B1.f = 'UNKNOWN(1)';
  x.utils.book_append_sheet(wb, ws, 'Forecast');
  x.utils.book_append_sheet(wb, other, 'Plan');
  const book = page.getByTestId('workbook');
  await book.getByLabel(/Excel 工作簿文件|Excel workbook file/).setInputFiles({
    name: 'unsupported.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: x.write(wb, { type: 'buffer', bookType: 'xlsx' }),
  });
  await expect(book.getByRole('alert')).toContainText('Forecast!A1');
  await expect(slot(page, 'A1')).toContainText('Keep my draft');
  await expect(book.getByRole('alert')).toContainText('Plan!B1');
  await expect(book.getByTestId('excel-review')).toHaveCount(0);
});

test('LK01 import advanced lookup formulas and reopen exported values', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  const book = page.getByTestId('workbook');
  await book
    .getByLabel(/Excel 工作簿文件|Excel workbook file/)
    .setInputFiles('tests/e2e/designer/fixtures/lookup.xlsx');
  await expect(book.getByTestId('excel-review')).toContainText('6');
  await book.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
  const expected = [325, 295, 620, 185, '待核对', 805];
  for (const [i, v] of expected.entries())
    await expect(slot(page, 'B' + (i + 2))).toHaveText(String(v));
  await slot(page, 'B4').click();
  await snap(page, 'LK01');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet').first();
  await expect(sheet).toContainText('805');
  await expect(sheet).toContainText('待核对');
  await sheet.screenshot({ path: test.info().outputPath('summary.png') });
  const pending = page.waitForEvent('download');
  await panel.getByRole('button', { name: /下载 Excel|Download Excel/ }).click();
  const path = test.info().outputPath('lookup.xlsx');
  await (await pending).saveAs(path);
  const x = await import('xlsx');
  const wb = x.read(readFileSync(path), { type: 'buffer' });
  const result = wb.Sheets['经营核算'];
  for (const [i, v] of expected.entries()) {
    const c = result['B' + (i + 2)];
    expect(c.v).toEqual(v);
    expect(c.f).toBeTruthy();
  }
  expect(result.B3.f).toContain('XLOOKUP');
  expect(result.B4.f).toContain('SUMIFS');
  expect(result.B5.f).toContain('MATCH');
  await book.getByLabel(/Excel 工作簿文件|Excel workbook file/).setInputFiles(path);
  await expect(book.getByTestId('excel-review')).toContainText('6');
  await book.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
  await expect(slot(page, 'B7')).toHaveText('805');
});

test('LK02 calculate two independently filtered sheets and reuse unaffected instances', async ({
  page,
  request,
}) => {
  const code = await seedModel(request),
    detail = code + 'target';
  for (const [region, amount] of [
    ['East', 400],
    ['West', 310],
  ]) {
    const response = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: detail,
        e2et_order_remark: region,
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      },
    });
    expect((await response.json()).data).toBeTruthy();
  }
  await modelGrid(page, code);
  const book = page.getByTestId('workbook'),
    editor = page.getByTestId('grid-editor');
  async function bind() {
    await editor.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A1'));
    await editor.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'B1'));
    await editor.getByLabel(/数据展示|Display/).selectOption('sum');
    await editor.getByLabel(/左父格|Left parent/).selectOption({ label: 'A1' });
  }
  await bind();
  const data = await addRegional(page, detail, false);
  await data.locator('summary').click();
  await book.getByRole('button', { name: /新增工作表|Add sheet/ }).click();
  await book.getByLabel(/工作表名称|Sheet name/).fill('Targets');
  await book.getByRole('button', { name: /确认操作|Confirm action/ }).click();
  const select = book.getByLabel(/工作表数据集|Sheet dataset/);
  await select.selectOption('regional');
  await expect(select).toHaveValue('regional');
  await bind();
  await book.getByRole('tab', { name: 'Sheet1' }).click();
  await expect(select).toHaveValue('main');
  await enter(page, 'C1', '=XLOOKUP(A1,Targets!A1:A1,Targets!B1:B1,0)');
  await enter(page, 'D1', '=C1-B1');
  await enter(page, 'B3', '=SUM(Targets!B1:B1)');
  await enter(page, 'A4', '5');
  await enter(page, 'B4', '=A4+B3');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await expect(select).toHaveValue('main', { timeout: 20000 });
  const compute = async (name: RegExp) => {
    const pending = page.waitForResponse(
      (r) => r.url().endsWith('/report-definitions/calculate') && r.request().method() === 'POST',
    );
    await action(page, name).click();
    const json = await (await pending).json();
    expect(json.data?.calculation, JSON.stringify(json).slice(0, 200)).toBeDefined();
    return json.data;
  };
  const base = await compute(/全量重算|Full calculation/);
  expect(base.preview.instances.map((x: { value: string }) => x.value)).toEqual(
    expect.arrayContaining(['325', '285', '400', '310', '75', '25', '710', '715']),
  );
  await enter(page, 'A4', '15');
  const next = await compute(/增量试算|Recalculate/);
  expect(next.calculation).toMatchObject({ resumed: true, evaluated: 1, reused: 5 });
  expect(next.preview.instances.map((x: { value: string }) => x.value)).toContain('725');
  const full = await compute(/全量重算|Full calculation/);
  expect(full.preview.instances).toEqual(next.preview.instances);
  const inserted = await request.post('/api/dynamic/e2et_order/create', {
    data: {
      e2et_order_title: detail,
      e2et_order_remark: 'North',
      e2et_order_amount: 100,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    },
  });
  expect((await inserted.json()).data).toBeTruthy();
  const refresh = await compute(/增量试算|Recalculate/);
  expect(refresh.calculation).toMatchObject({ resumed: true, evaluated: 4, reused: 2 });
  expect(refresh.preview.instances.map((x: { value: string }) => x.value)).toEqual(
    expect.arrayContaining(['810', '825']),
  );
  expect((await compute(/全量重算|Full calculation/)).preview.instances).toEqual(
    refresh.preview.instances,
  );
  await snap(page, 'LK02');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await expect(page.getByTestId('report-runtime')).toBeVisible();
  const paper = page.getByTestId('paper-panel');
  await paper.locator('summary').first().click();
  await paper.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(paper.getByTestId('paper-sheet').first()).toContainText('825');
  const pending = page.waitForEvent('download');
  await paper.getByRole('button', { name: /下载 Excel|Download Excel/ }).click();
  const file = test.info().outputPath('expanded.xlsx');
  await (await pending).saveAs(file);
  const x = await import('xlsx');
  const workbook = x.read(readFileSync(file), { type: 'buffer' });
  const first = workbook.Sheets.Sheet1;
  expect(first.C1.f).toContain("XLOOKUP(A1,'Targets'!A1:A3,'Targets'!B1:B3");
  expect(first.C2.f).toContain("XLOOKUP(A2,'Targets'!A1:A3,'Targets'!B1:B3");
  expect(first.D1.f).toBe('(C1-B1)');
  expect(first.D2.f).toBe('(C2-B2)');
  expect(first.B4.f).toBe("SUM('Targets'!B1:B3)");
  expect(first.B5.v).toBe(825);
  await paper.locator('summary').first().click();
  const runtime = page.getByTestId('report-runtime');
  await runtime.locator(':scope > summary').click();
  await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  await expect(runtime.getByTestId('sealed-preview')).toContainText('75', { timeout: 15000 });
});

async function importArrayBook(page: Page, path = 'tests/e2e/designer/fixtures/arrays.xlsx') {
  const book = page.getByTestId('workbook');
  await book.getByLabel(/Excel 工作簿文件|Excel workbook file/).setInputFiles(path);
  await book.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click({ timeout: 8000 });
  return book;
}
async function calculateBook(page: Page, name: RegExp) {
  const pending = page.waitForResponse(
    (r) => r.url().endsWith('/report-definitions/calculate') && r.request().method() === 'POST',
  );
  await action(page, name).click();
  const json = await (await pending).json();
  expect(json.data?.calculation, JSON.stringify(json).slice(0, 350)).toBeDefined();
  return json.data;
}
test('DA01 import, calculate, resize and round-trip cross-sheet dynamic arrays', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  const book = await importArrayBook(page);
  await expect(slot(page, 'A2')).toHaveText('华北');
  await expect(slot(page, 'B2')).toHaveText('410');
  await expect(slot(page, 'B4')).toHaveText('260');
  await expect(slot(page, 'D2')).toHaveText(/995/);
  await book.getByRole('tab', { name: '区域分析' }).click();
  await expect(slot(page, 'A3')).toHaveText('华北');
  await expect(slot(page, 'B2')).toHaveText(/410/);
  await book.getByRole('tab', { name: '经营看板' }).click();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await expect(slot(page, 'B3')).toHaveText('325', { timeout: 20000 });
  await slot(page, 'A2').click();
  await snap(page, 'DA01');
  const full = await calculateBook(page, /全量重算|Full calculation/);
  const values = (r: typeof full) => r.preview.instances.map((i: { value: string }) => i.value);
  expect(values(full)).toEqual(expect.arrayContaining(['华北', '995', '325', '410']));
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet').first();
  await expect(sheet).toContainText('995');
  await expect(sheet).toContainText('260');
  await sheet.screenshot({ path: test.info().outputPath('dashboard.png') });
  const pending = page.waitForEvent('download');
  await panel.getByRole('button', { name: /下载 Excel|Download Excel/ }).click();
  const path = test.info().outputPath('arrays.xlsx');
  await (await pending).saveAs(path);
  const x = await import('xlsx'),
    wb = x.read(readFileSync(path), { type: 'buffer' });
  const a = wb.Sheets['经营看板'];
  expect(a.A2.F).toBe('A2:B4');
  expect(a.B4.v).toBe(260);
  expect(a.D2.v).toBe(995);
  expect(a.D2.f).toContain('ANCHORARRAY');
  expect(wb.Sheets['区域分析'].B2.v).toBe(410);
  await panel.locator('summary').first().click();
  const runtime = page.getByTestId('report-runtime');
  await runtime.locator(':scope > summary').click();
  await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  const sealed = runtime.getByTestId('sealed-preview');
  for (const value of ['华北', '260', '995'])
    await expect(sealed).toContainText(value, { timeout: 15000 });
  await sealed.screenshot({ path: test.info().outputPath('sealed.png') });
  await runtime.locator(':scope > summary').click();
  await enter(page, 'C2', '300');
  await expect(slot(page, 'B4')).toHaveText('');
  await expect(slot(page, 'D2')).toHaveText(/735/);
  const next = await calculateBook(page, /增量试算|Recalculate/);
  expect(next.calculation.resumed).toBe(true);
  expect(values(next)).toContain('735');
  expect((await calculateBook(page, /全量重算|Full calculation/)).preview.instances).toEqual(
    next.preview.instances,
  );
  await importArrayBook(page, path);
  await expect(slot(page, 'B4')).toHaveText('260');
  await expect(slot(page, 'D2')).toHaveText(/995/);
});
test('DA02 reject a blocked range without overwriting authored content', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await importArrayBook(page);
  await enter(page, 'B4', '90');
  await expect(slot(page, 'A2')).toHaveText('#SPILL!');
  await expect(slot(page, 'B4')).toHaveText('90');
  await slot(page, 'A2').click();
  await snap(page, 'DA02');
  const pending = page.waitForResponse(
    (r) => r.url().endsWith('/report-definitions/calculate') && r.request().method() === 'POST',
  );
  await action(page, /全量重算|Full calculation/).click();
  expect(await (await pending).text()).toContain('SPILL_BLOCKED');
});
async function duplicatePlan(page: Page) {
  const book = page.getByTestId('workbook');
  await book.getByRole('button', { name: /复制工作表|Duplicate sheet/ }).click();
  await book.getByLabel(/工作表名称|Sheet name/).fill('December');
  await book.getByRole('button', { name: /确认操作|Confirm action/ }).click();
  await book.getByTestId('sheet-plans').locator('summary').click();
}
test('DA03 separate calendar periods and window state per sheet', async ({ page, request }) => {
  const grid = await calendarBook(page, request);
  await duplicatePlan(page);
  const original = await calculateBook(page, /全量重算|Full calculation/);
  const reads = grid.getByTestId('trial-reads');
  await reads.locator('summary').click();
  expect(original.preview).not.toHaveProperty('reads');
  const current = original.reads.filter((r: { history: boolean }) => !r.history);
  expect(current.map((r: { sheet: string }) => r.sheet)).toEqual(
    original.preview.sheets.map((s: { name: string }) => s.name),
  );
  for (const read of current) {
    expect(read.scanned).toBeGreaterThan(0);
    expect(read.elapsedMicros).toBeGreaterThanOrEqual(0);
  }
  await expect(reads.locator('tbody tr')).toHaveCount(original.reads.length);
  await expect(reads).toContainText('December');
  await reads.screenshot({ path: test.info().outputPath('DA03-reads.png') });
  expect(
    original.preview.sheets.map(
      (s: { calendar: { months: string[] } }) => s.calendar.months.length,
    ),
  ).toEqual([3, 3]);
  await grid
    .getByTestId('trial-panel')
    .locator('summary')
    .filter({ hasText: /试算参数|Trial parameters/ })
    .click();
  await grid.getByLabel(/December.*(结束|end)/).fill('2026-12-31');
  const next = await calculateBook(page, /增量试算|Recalculate/);
  const [first, second] = next.preview.sheets;
  expect(first).toEqual(original.preview.sheets[0]);
  expect(second.calendar.months).toHaveLength(4);
  expect(next.calculation.reused).toBeGreaterThan(0);
  await expect(grid.getByTestId('instance-matrix')).toContainText('425');
  await page.getByTestId('sheet-plans').screenshot({ path: test.info().outputPath('plans.png') });
  await page
    .getByTestId('trial-panel')
    .screenshot({ path: test.info().outputPath('RPT-DA03.png') });
  expect((await calculateBook(page, /全量重算|Full calculation/)).preview.instances).toEqual(
    next.preview.instances,
  );
});
test('DA04 isolate relation bindings and detail totals on two sheets', async ({
  page,
  request,
}) => {
  await relationBook(page, request);
  await duplicatePlan(page);
  const result = await calculateBook(page, /全量重算|Full calculation/);
  expect(result.preview.instances.filter((v: { value: string }) => v.value === '123')).toHaveLength(
    2,
  );
  expect(result.preview.sheets).toHaveLength(2);
  await page.getByTestId('sheet-plans').screenshot({ path: test.info().outputPath('plans.png') });
  await page
    .getByTestId('trial-panel')
    .screenshot({ path: test.info().outputPath('RPT-DA04.png') });
});

test('IA01 configure a live hierarchy, cascade, drill, inspect, and open a mapped publication', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  const saveAndPublish = async () => {
    await action(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await action(page, /保存报表|Save report/).click();
    await page.waitForURL(/report-designer\/[^/]+$/);
    const pid = page.url().split('/').pop()!;
    const res = await request.post('/api/report-publications/' + pid, {
      data: { action: 'PUBLISH', revision: 1, expected: 0, role: '*' },
    });
    expect((await res.json()).data).toBeTruthy();
    return pid;
  };
  await modelGrid(page, code);
  const model = page.getByTestId('data-model');
  await model.locator('summary').click();
  await model.getByRole('button', { name: /参数筛选|Filters/ }).click();
  await model.getByLabel(/条件字段|Condition field/).selectOption('e2et_order_remark');
  await model.getByLabel(/参数名称|Parameter name/).fill('业务区域');
  await model.getByLabel(/参数默认值|Default value/).fill('West');
  await model.getByRole('button', { name: /应用筛选|Apply filter/ }).click();
  await model.locator('summary').click();
  const bind = (field: string, pos: string) =>
    page.locator('[data-binding="field:e2et_order_' + field + '"]').dragTo(slot(page, pos));
  await bind('remark', 'A1');
  await bind('amount', 'B1');
  const target = await saveAndPublish();
  const source = 'ia' + randomUUID().replaceAll('-', '').slice(0, 10);
  for (const [region, team, amount] of [
    ['East', 'Retail', 155],
    ['East', 'Online', 170],
    ['West', 'Direct', 285],
  ]) {
    const res = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: source,
        e2et_order_remark: region,
        e2et_order_desc: team,
        e2et_order_amount: amount,
        e2et_order_type: 'normal',
        e2et_order_status: 'draft',
        e2et_order_urgent: false,
      },
    });
    expect((await res.json()).data).toBeTruthy();
  }
  await modelGrid(page, source, false, false, true, true);
  await bind('remark', 'A1');
  await bind('amount', 'B1');
  await page
    .getByTestId('grid-editor')
    .getByLabel(/数据展示|Display/)
    .selectOption('sum');
  const setup = page.getByTestId('analysis-setup');
  await setup.locator('summary').click();
  await setup.getByLabel(/启用实时钻取|Enable live/).check();
  await setup.getByLabel(/钻取层级1|Drill level1/).selectOption('e2et_order_remark');
  await setup.getByRole('button', { name: /添加层级|Add level/ }).click();
  await setup.getByLabel(/钻取层级2|Drill level2/).selectOption('e2et_order_desc');
  await setup.getByLabel(/汇总值|Summary/).selectOption('e2et_order_amount');
  await setup.getByLabel(/钻取入口|Drill cell/).selectOption({ index: 1 });
  for (const f of ['desc', 'amount'])
    await setup.locator('input[value="e2et_order_' + f + '"]').check();
  await setup.getByLabel(/跳转报表|Linked report/).selectOption(target);
  await setup.getByLabel(/映射到业务区域|Map to业务区域/).selectOption('e2et_order_remark');
  await setup.screenshot({ path: test.info().outputPath('setup.png') });
  const pid = await saveAndPublish();
  await page.goto('/reports/view/' + pid);
  const run = page.getByTestId('report-runtime');
  await run.locator('summary').click();
  await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  const live = run.getByTestId('live-analysis'),
    tree = live.getByTestId('analysis-tree'),
    total = live.getByTestId('analysis-total');
  await run.getByTestId('analysis-tabs').getByRole('button').click({ timeout: 18000 });
  await expect(total).toContainText('610');
  await expect(tree.getByText('Retail')).toHaveCount(0);
  await tree.getByRole('button', { name: /展开East|Expand East/ }).click();
  await expect(tree.getByText('Retail')).toBeVisible();
  await live.screenshot({ path: test.info().outputPath('expanded.png') });
  await tree.getByRole('button', { name: /折叠East|Collapse East/ }).click();
  await expect(tree.getByText('Retail')).toHaveCount(0);
  await tree.getByRole('button', { name: 'East', exact: true }).click();
  await expect(total).toContainText('325');
  const level = (i: number) => live.getByLabel(new RegExp('级联参数' + i + '|Cascade ' + i));
  await expect(level(2).locator('option')).toHaveCount(3);
  await expect(level(2)).not.toContainText('Direct');
  await level(2).selectOption({ label: 'Retail' });
  await expect(total).toContainText('155');
  await level(1).selectOption({ label: 'West' });
  await expect(total).toContainText('285');
  await expect(level(2)).toHaveValue('');
  await expect(level(2)).toContainText('Direct');
  await live.getByLabel(/最小值|Minimum/).fill('160');
  await live.getByRole('button', { name: /应用范围|Apply range/ }).click();
  await expect(total).toContainText('455');
  await tree
    .getByRole('row')
    .filter({ hasText: 'East' })
    .getByRole('button', { name: /穿透明细|Drill through/ })
    .click();
  const lines = live.getByTestId('analysis-details');
  await expect(lines).toContainText('Online');
  await expect(lines).not.toContainText('Retail');
  await expect(lines.getByRole('columnheader')).toHaveCount(2);
  await live.screenshot({ path: test.info().outputPath('details.png') });
  await live.getByRole('button', { name: /打开报表|Open report/ }).click();
  const linked = run.getByTestId('linked-report');
  await expect(linked).toContainText('325', { timeout: 18000 });
  await expect(linked).not.toContainText('West');
  await linked.screenshot({ path: test.info().outputPath('linked.png') });
  await linked.getByRole('button', { name: /返回分析|Back to analysis/ }).click();
  await expect(total).toContainText('170');
  await run.locator('[data-drill=true]').filter({ hasText: 'West' }).first().click();
  await expect(total).toContainText('285');
  await live.getByRole('button', { name: /上钻|Drill up/ }).click();
  await expect(total).toContainText('610');
  const withdrawn = await request.post('/api/report-publications/' + target, {
    data: { action: 'WITHDRAW', expected: 1 },
  });
  expect(withdrawn.ok()).toBeTruthy();
  await tree.getByRole('button', { name: 'East', exact: true }).click();
  await expect(total).toContainText('325');
  await expect(live.getByRole('button', { name: /打开报表|Open report/ })).toHaveCount(0);
  await live.getByLabel(/最小值|Minimum/).fill('1000');
  await live.getByRole('button', { name: /应用范围|Apply range/ }).click();
  await expect(live).toContainText(/当前条件下没有记录|No matching records/);
  await expect(tree).toHaveCount(0);
  await live.getByRole('button', { name: /重置分析|Reset analysis/ }).click();
  await expect(total).toContainText('610');
});

test('UP01 author panel, pick an expanded cell and refresh two sheets', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  const saveAndPublish = async () => {
    await action(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await action(page, /保存报表|Save report/).click();
    await page.waitForURL(/report-designer\/[^/]+$/);
    const pid = page.url().split('/').pop()!;
    const res = await request.post('/api/report-publications/' + pid, {
      data: { action: 'PUBLISH', revision: 1, expected: 0, role: '*' },
    });
    expect((await res.json()).data).toBeTruthy();
    return pid;
  };
  await modelGrid(page, code);
  const bind = (field: string, pos: string) =>
    page.locator('[data-binding="field:e2et_order_' + field + '"]').dragTo(slot(page, pos));
  await bind('remark', 'A1');
  await bind('amount', 'B1');
  const setup = page.getByTestId('panel-designer');
  await setup.locator('summary').first().click();
  await setup.getByLabel(/启用统一面板|Enable panel/).check();
  await setup.getByRole('button', { name: /添加参数|Add input/ }).click();
  await setup.getByLabel(/控件标题|Control label/).fill('销售区域');
  await setup.getByLabel(/控件样式|Widget/).selectOption('chips');
  await setup.getByLabel(/候选值|Choices/).fill('East,West');
  await setup.getByLabel(/数据集 1|Dataset 1/).selectOption('e2et_order_remark');
  const add = setup.getByRole('button', { name: /添加规则|Add rule/ });
  await add.click();
  const rule = setup.getByTestId('panel-rule').first();
  await rule.getByLabel(/事件|Event/).selectOption('pick');
  await rule.getByLabel(/来源|Source/).selectOption({ label: 'A1' });
  await rule.getByLabel(/^动作$|^Action$/).selectOption('set');
  await add.click();
  const change = setup.getByTestId('panel-rule').nth(1);
  await change.getByRole('button', { name: /添加条件|Add condition/ }).click();
  await change.getByLabel(/比较|Compare/).selectOption('filled');
  await page.setViewportSize({ width: 1500, height: 1560 });
  await setup.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await setup.screenshot({ path: test.info().outputPath('panel-setup.png') });
  await page.setViewportSize({ width: 1440, height: 950 });
  await setup.locator('summary').first().click();
  const book = page.getByTestId('workbook');
  await book.getByRole('button', { name: /复制工作表|Duplicate sheet/ }).click();
  await book.getByLabel(/工作表名称|Sheet name/).fill('Summary');
  await book.getByRole('button', { name: /确认操作|Confirm action/ }).click();
  const pid = await saveAndPublish();
  await page.goto('/reports/view/' + pid);
  const run = page.getByTestId('report-runtime'),
    panel = page.getByTestId('global-panel'),
    sealed = run.getByTestId('sealed-preview');
  await run.locator('summary').click();
  await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  const east = sealed.locator('[data-panel-pick]').filter({ hasText: 'East' }).first();
  await expect(sealed).toContainText('285', { timeout: 15000 });
  await east.click();
  await expect(panel.getByRole('button', { name: 'East' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByTestId('event-trace')).toContainText('1 → 2');
  await expect(sealed).toContainText('325', { timeout: 15000 });
  await expect(sealed).not.toContainText('West');
  await sealed.getByRole('button', { name: /向后翻页|Forward/ }).click();
  await expect(sealed).toContainText('2 / 2');
  await expect(sealed).toContainText('325');
  await expect(sealed).not.toContainText('West');
  await panel.getByRole('button', { name: 'West' }).click();
  await expect(sealed).toContainText('285', { timeout: 15000 });
  await expect(sealed).not.toContainText('East');
  await expect(sealed.getByText(/正在读取授权数据|Loading authorized/)).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('panel-reader.png') });
  const queries = panel.getByTestId('personal-queries');
  await queries.locator('summary').click();
  await queries.getByLabel(/方案名称|Query name/).fill('西区月报');
  await queries.getByRole('button', { name: /保存当前条件|Save filters/ }).click();
  await expect(queries.getByRole('button', { name: '西区月报' })).toBeVisible();
  await page.reload();
  await queries.locator('summary').click();
  await queries.getByRole('button', { name: '西区月报' }).click();
  await expect(panel.getByRole('button', { name: 'West' })).toHaveAttribute('aria-pressed', 'true');
  const path = '/api/user-preferences/report.plans.' + pid + '.1.1';
  const getSaved = async () => (await (await request.get(path)).json()).data.value;
  const snapshot = await getSaved();
  expect(snapshot.version).toBe(1);
  await queries.getByRole('button', { name: /^置顶$|^Pin$/ }).click();
  await expect(queries.getByRole('button', { name: /取消置顶|Unpin/ })).toBeVisible();
  await queries.getByLabel(/方案名称|Query name/).fill('西区归档');
  await queries.getByRole('button', { name: /重命名|Rename/ }).click();
  await expect(queries.getByRole('button', { name: '西区归档' })).toBeVisible();
  await panel.getByRole('button', { name: 'East', exact: true }).click();
  await queries.getByRole('button', { name: /更新条件|Update filters/ }).click();
  await expect.poll(async () => (await getSaved()).version).toBe(4);
  const latest = await getSaved();
  expect(Object.values(latest.items[0].values)).toContain('East');
  const concurrent = await request.put(path, { data: { value: { ...latest, version: 5 } } });
  expect((await concurrent.json()).code.toString()).toBe('0');
  await queries.getByRole('button', { name: /取消置顶|Unpin/ }).click();
  await expect(queries.getByRole('alert')).toContainText(/其他窗口|changed elsewhere/);
  expect((await getSaved()).version).toBe(5);
  await queries.getByRole('button', { name: /重新读取|Reload queries/ }).click();
  await expect(queries.getByRole('alert')).toHaveCount(0);
  await queries.screenshot({ path: test.info().outputPath('UP06-plans.png') });
  await queries.getByRole('button', { name: /删除方案|Delete query/ }).click();
  await expect(queries.getByRole('button', { name: '西区归档' })).toHaveCount(0);
});

test('NC01 visually compose and publish two linked CellGrid charts', async ({ page, request }) => {
  const code = await seedModel(request);
  const saveAndPublish = async () => {
    await action(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await action(page, /保存报表|Save report/).click();
    await page.waitForURL(/report-designer\/[^/]+$/);
    const pid = page.url().split('/').pop()!;
    const res = await request.post('/api/report-publications/' + pid, {
      data: { action: 'PUBLISH', revision: 1, expected: 0, role: '*' },
    });
    expect((await res.json()).data).toBeTruthy();
    return pid;
  };
  await modelGrid(page, code);
  const bind = (field: string, pos: string) =>
    page.locator('[data-binding="field:e2et_order_' + field + '"]').dragTo(slot(page, pos));
  await bind('remark', 'A1');
  await bind('amount', 'B1');
  const setup = page.getByTestId('chart-designer');
  await setup.locator('summary').click();
  await setup.getByRole('button', { name: /新增图表|Add chart/ }).click();
  await setup.getByLabel(/图表标题|Chart title/).fill('订单金额');
  await setup.getByLabel(/钻取维度 1|Dimension 1/).selectOption('e2et_order_remark');
  await setup.getByLabel(/数值字段|Value field/).selectOption('e2et_order_amount');
  await setup.getByRole('button', { name: /添加层级|Add level/ }).click();
  await setup.getByLabel(/钻取维度 2|Dimension 2/).selectOption('e2et_order_title');
  await setup.getByRole('button', { name: /复制图表|Duplicate chart/ }).click();
  await setup.getByLabel(/图表标题|Chart title/).fill('区域占比');
  await setup.getByRole('button', { name: /环形图|Donut/ }).click();
  await setup.getByLabel(/动态刷新|Refresh interval/).selectOption('5');
  await expect(setup.locator('[data-mark] path')).toHaveCount(5);
  await setup.screenshot({ path: test.info().outputPath('native-designer.png') });
  await setup.locator('summary').click();
  const pid = await saveAndPublish();
  await page.goto('/reports/view/' + pid);
  const run = page.getByTestId('report-runtime');
  await run.locator('summary').click();
  await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  const board = run.getByTestId('native-board'),
    charts = board.getByTestId('native-chart');
  await expect(charts).toHaveCount(2, { timeout: 18000 });
  await expect(charts.first().locator('[data-mark] rect')).toHaveCount(2);
  await expect(charts.last().locator('[data-mark] path')).toHaveCount(2);
  const tick = page.waitForResponse((r) => r.url().endsWith('/charts') && r.ok(), {
    timeout: 13000,
  });
  await tick;
  await board.getByRole('button', { name: /暂停刷新|Pause/ }).click();
  await expect(board.getByRole('button', { name: /恢复刷新|Resume/ })).toBeVisible();
  await charts
    .first()
    .getByRole('button', { name: /East.*325/ })
    .click();
  await expect(charts.last().locator('[data-mark]')).toHaveCount(1);
  await expect(charts.last().locator('[data-mark]')).toHaveAttribute('aria-label', /East.*325/);
  await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
  await charts
    .last()
    .getByRole('button', { name: /West.*285/ })
    .focus();
  await page.keyboard.press('Enter');
  await expect(charts.first().locator('[data-mark]')).toHaveCount(1);
  await expect(charts.first().locator('[data-mark]')).toHaveAttribute('aria-label', /West.*285/);
  await board.screenshot({ path: test.info().outputPath('native-cellgrid.png') });
});

test('GC01 build and seal a floating dual-axis chart from a blank grid', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code);
  for (const [key, value] of [
    ['A1', '华东'],
    ['A2', '华西'],
    ['B1', '320'],
    ['B2', '-15'],
    ['C1', '=B1*2'],
    ['C2', '=B2*2'],
  ])
    await enter(page, key, value);
  await slot(page, 'A4').click();
  const editor = page.getByTestId('grid-chart-editor');
  await editor.locator('summary').click();
  await editor.getByLabel(/^标题$|^Title$/).fill('区域趋势');
  const field = async (name: RegExp, position: string, i = 0) => {
    const control = editor.getByLabel(name).nth(i);
    const value = await control
      .locator('option')
      .filter({ hasText: position + ' ·' })
      .getAttribute('value');
    await control.selectOption(value!);
  };
  await field(/分类起点|Category start/, 'A1');
  await field(/分类终点|Category end/, 'A2');
  await field(/取值起点|Value start/, 'B1');
  await field(/取值终点|Value end/, 'B2');
  await editor.getByRole('button', { name: /追加系列|Add series/ }).click();
  await field(/取值起点|Value start/, 'C1', 1);
  await field(/取值终点|Value end/, 'C2', 1);
  const leftLimit = editor.getByLabel(/左轴预警线|Left threshold/);
  const rightLimit = editor.getByLabel(/右轴预警线|Right threshold/);
  await leftLimit.fill('1e9');
  await expect(editor.getByTestId('apply-grid-chart')).toBeDisabled();
  await leftLimit.fill('200');
  await rightLimit.fill('-100.5');
  await editor.getByLabel(/数据标签|Data labels/).check();
  await editor.getByLabel(/浮动|Float/).check();
  await editor.getByTestId('apply-grid-chart').click();
  await expect(slot(page, 'A4')).toContainText('区域趋势');
  await slot(page, 'A4')
    .getByTitle(/移动图表|Move chart/)
    .dragTo(slot(page, 'B5'));
  await expect(slot(page, 'B5')).toContainText('区域趋势');
  await slot(page, 'B5')
    .getByTitle(/缩放图表|Resize chart/)
    .dragTo(slot(page, 'E10'));
  await expect(slot(page, 'B5')).toContainText('4×6');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await expect(page.getByTestId('report-runtime')).toBeVisible();
  await page.reload();
  await expect(slot(page, 'B5')).toContainText('区域趋势', { timeout: 30000 });
  const limits = slot(page, 'B5').getByTestId('grid-chart-limit');
  await expect(limits).toHaveText(['L 200', 'R -100.5']);
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const figure = panel.getByTestId('paper-grid-chart').first();
  await expect(figure.getByRole('button')).toHaveCount(4);
  await expect(figure.getByRole('button', { name: /华西.*-30/ })).toBeVisible();
  await figure.scrollIntoViewIfNeeded();
  await figure.screenshot({ path: test.info().outputPath('GC01.png') });
  const pending = page.waitForEvent('download');
  await panel.getByRole('button', { name: /下载 Excel|Download Excel/ }).click();
  const file = test.info().outputPath('chart.xlsx');
  await (await pending).saveAs(file);
  const pdf = page.waitForEvent('download');
  await panel.getByRole('button', { name: /下载 PDF|Download PDF/ }).click();
  const output = test.info().outputPath('chart.pdf');
  await (await pdf).saveAs(output);
  const { execFileSync } = await import('node:child_process');
  expect(execFileSync('pdfimages', ['-list', output], { encoding: 'utf8' })).toMatch(
    /image\s+800\s+400/,
  );
  await importArrayBook(page, file);
  await expect(slot(page, 'B5')).toContainText('区域趋势');
  await slot(page, 'B5').click();
  await editor.locator('summary').click();
  await expect(editor.getByTestId('grid-series')).toHaveCount(2);
  await expect(leftLimit).toHaveValue('200');
  await expect(rightLimit).toHaveValue('-100.5');
  await expect(editor.getByLabel(/数据标签|Data labels/)).toBeChecked();
  await expect(editor.getByLabel(/坐标轴|Axis/).last()).toHaveValue('right');
  await expect(editor.getByLabel(/图形|Mark/).last()).toHaveValue('line');
  await expect(
    editor
      .getByLabel(/取值终点|Value end/)
      .last()
      .locator('option:checked'),
  ).toContainText('C2');
});

test('GC02 verify grouped series and cross-sheet targets with independent datasets', async ({
  page,
  request,
}) => {
  const code = await seedModel(request),
    detail = code + 'target';
  for (const [region, amount] of [
    ['East', 400],
    ['West', 310],
  ]) {
    const res = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: detail,
        e2et_order_remark: region,
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      },
    });
    expect((await res.json()).data).toBeTruthy();
  }
  const dsl = JSON.parse(
    readFileSync('../platform/src/test/resources/report/v2.1/figures.cellgrid.json', 'utf8'),
  );
  dsl.datasets[0].filters[0].value.value = code;
  dsl.datasets[1].filters[0].value.value = detail;
  await page.goto('/report-designer');
  await action(page, /导入报表模板|Import report template/).click({ timeout: 45000 });
  await page.getByLabel(/报表编码|Report code/).fill(code);
  await page.getByLabel(/模板文件|Template file/).setInputFiles({
    name: 'figures.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'auraboot.report-template', version: 2, dsl })),
  });
  await expect(page.getByTestId('report-plan')).toBeVisible({ timeout: 20000 });
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const chart = panel.getByTestId('paper-grid-chart');
  await expect(chart).toHaveCount(2);
  await expect(chart.first().getByRole('button')).toHaveCount(6);
  for (const label of [/East.*销售.*325/, /West.*销售.*285/, /East.*差额.*75/, /West.*差额.*25/])
    await expect(chart.first().getByRole('button', { name: label })).toBeVisible();
  await expect(chart.last().getByRole('button', { name: /West.*目标.*310/ })).toBeVisible();
  await chart.first().screenshot({ path: test.info().outputPath('GC02.png') });
});

test('GC03 split the same chart by parent key and recalculate after a target changes', async ({
  page,
  request,
}) => {
  const code = await seedModel(request),
    detail = code + 'target';
  for (const [region, amount] of [
    ['East', 400],
    ['West', 310],
  ]) {
    const res = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: detail,
        e2et_order_remark: region,
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      },
    });
    expect((await res.json()).data).toBeTruthy();
  }
  const dsl = JSON.parse(
    readFileSync('../platform/src/test/resources/report/v2.1/figures.cellgrid.json', 'utf8'),
  );
  dsl.datasets[0].filters[0].value.value = code;
  dsl.datasets[1].filters[0].value.value = detail;
  dsl.datasets[1].grain.push('e2et_order_amount');
  const cells = dsl.layout.cells;
  const fig = cells[7].chart;
  cells.splice(7);
  delete fig.floating;
  fig.titleCell = cells[0].id;
  fig.stack = 'stacked';
  cells[3].chart = fig;
  dsl.layout.columns[3].widthMm = 90;
  await page.goto('/report-designer');
  await action(page, /导入报表模板|Import report template/).click({ timeout: 45000 });
  await page.getByLabel(/报表编码|Report code/).fill(code);
  await page.getByLabel(/模板文件|Template file/).setInputFiles({
    name: 'figures.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'auraboot.report-template', version: 2, dsl })),
  });
  await expect(page.getByTestId('report-plan')).toBeVisible({ timeout: 20000 });
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const chart = panel.getByTestId('paper-grid-chart');
  await expect(chart).toHaveCount(2);
  const east = chart.filter({ has: page.getByRole('img', { name: /区域达成East/ }) }),
    west = chart.filter({ has: page.getByRole('img', { name: /区域达成West/ }) });
  await expect(east.getByRole('button')).toHaveCount(3);
  await expect(west.getByRole('button')).toHaveCount(3);
  await expect(east.getByRole('button', { name: /差额.*75/ })).toBeVisible();
  const stats = panel.getByTestId('chart-preview-stats');
  const assertCounts = async (drawn: number, reused: number, removed: number) => {
    await expect(stats.locator('summary')).toHaveText(
      new RegExp(
        '(?:图表重绘|Charts drawn) ' +
          drawn +
          ' · (?:复用|Reused) ' +
          reused +
          ' · (?:移除|Removed) ' +
          removed,
      ),
    );
  };
  await assertCounts(2, 0, 0);
  const unchanged = await west.getByRole('img').getAttribute('src');
  await panel.locator('summary').first().click();
  await calculateBook(page, /全量重算|Full calculation/);
  const res = await request.post('/api/dynamic/e2et_order/create', {
    data: {
      e2et_order_title: detail,
      e2et_order_remark: 'East',
      e2et_order_amount: 50,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    },
  });
  expect((await res.json()).data).toBeTruthy();
  const update = await calculateBook(page, /增量试算|Recalculate/);
  expect(update.calculation.resumed).toBe(true);
  expect((await calculateBook(page, /全量重算|Full calculation/)).preview.instances).toEqual(
    update.preview.instances,
  );
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(east.getByRole('button', { name: /差额.*125/ })).toBeVisible();
  expect(await west.getByRole('img').getAttribute('src')).toBe(unchanged);
  await assertCounts(1, 1, 0);
  await stats.locator('summary').click();
  await expect(stats.getByRole('listitem').filter({ hasText: 'East' })).toContainText(/重绘|Drawn/);
  await expect(stats.getByRole('listitem').filter({ hasText: 'West' })).toContainText(
    /复用|Reused/,
  );
  const refresh = () => panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await refresh();
  await assertCounts(0, 2, 0);
  // Add a sales parent with no matching row on the targets sheet.
  const created = await request.post('/api/dynamic/e2et_order/create', {
    data: {
      e2et_order_title: code,
      e2et_order_remark: 'North',
      e2et_order_amount: 125,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    },
  });
  const pid = (await created.json()).data.pid;
  expect(pid).toBeTruthy();
  try {
    await refresh();
    await expect(chart).toHaveCount(3);
    await assertCounts(1, 2, 0);
    await expect(panel.getByRole('img', { name: /区域达成North/ })).toBeVisible();
  } finally {
    const removed = await request.delete('/api/dynamic/e2et_order/' + pid);
    expect(removed.ok()).toBeTruthy();
  }
  await refresh();
  await expect(chart).toHaveCount(2);
  await assertCounts(0, 2, 1);
  await expect(west.getByRole('img')).toHaveAttribute('src', unchanged!);
  await stats.locator('summary').click();
  await stats.screenshot({ path: test.info().outputPath('GC03-reuse.png') });
});

test('GC04 merged chart follows row and column sizing, zoom, undo and a page break', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code);
  await enter(page, 'A1', '华东');
  await enter(page, 'B1', '625');
  await slot(page, 'A2').click();
  await page.getByLabel(/行后分页|Break after row/).check();
  await enter(page, 'A3', '趋势');
  await slot(page, 'D7').click({ modifiers: ['Shift'] });
  await action(page, /^合并$|^Merge$/).click();
  const editor = page.getByTestId('grid-chart-editor');
  await editor.locator('summary').click();
  await editor.getByLabel(/^标题$|^Title$/).fill('合并区域');
  await editor.getByTestId('apply-grid-chart').click();
  const anchor = slot(page, 'A3').getByTestId('grid-chart-anchor');
  await expect(anchor).toBeVisible();
  await action(page, /^撤销$|^Undo$/).click();
  await expect(anchor).toHaveCount(0);
  await action(page, /^重做$|^Redo$/).click();
  await expect(anchor).toBeVisible();
  const before = await anchor.boundingBox();
  for (const name of [/行高 mm|Height mm/, /列宽 mm|Width mm/]) {
    const input = page.getByTestId('grid-editor').getByLabel(name).first();
    await input.fill('41');
    await input.blur();
  }
  await page
    .getByTestId('grid-editor')
    .getByLabel(/^缩放$|^Zoom$/)
    .selectOption('125');
  const after = await anchor.boundingBox();
  expect(after!.width).toBeGreaterThan(before!.width);
  expect(after!.height).toBeGreaterThan(before!.height);
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await expect(page.getByTestId('report-runtime')).toBeVisible();
  await page.reload();
  await expect(anchor).toContainText('合并区域', { timeout: 30000 });
  await expect(slot(page, 'A3')).toHaveAttribute('colspan', '4');
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await panel.getByLabel(/连续|Continuous/).check();
  const sheets = panel.getByTestId('paper-sheet');
  await expect(sheets.first().getByTestId('paper-grid-chart')).toHaveCount(0);
  await expect(
    sheets
      .nth(1)
      .getByTestId('paper-grid-chart')
      .getByRole('button', { name: /华东.*625/ }),
  ).toBeVisible();
});

for (const retail of [false, true])
  test(
    retail
      ? 'PP13 author a retail period including week 53 and calculate it'
      : 'PP01 author a fiscal quarter with a locked default and calculate it',
    async ({ page, request }) => {
      const code = await seedModel(request);
      await modelGrid(page, code);
      await enter(page, 'A1', '财季核对');
      const setup = page.getByTestId('panel-designer');
      await setup.locator('summary').first().click();
      await setup.getByLabel(/启用统一面板|Enable panel/).check();
      await setup.getByLabel(/参数类型|Input type/).selectOption('dateRange');
      await setup.getByRole('button', { name: /添加参数|Add input/ }).click();
      await setup.getByLabel(/控件标题|Control label/).fill('审计期');
      await setup
        .getByLabel(/期间粒度|Period unit/)
        .selectOption(retail ? 'fiscal445' : 'fiscalQuarter');
      await setup.getByLabel(/财年起始月|Fiscal start month/).selectOption(retail ? '1' : '11');
      await setup
        .getByLabel(/默认基准日|Default reference date/)
        .fill(retail ? '2023-12-31' : '2024-01-02');
      await setup.getByLabel(/固定只读|Read only/).check();
      await setup.getByLabel(/^必填$|^Required$/).check();
      await setup.locator('summary').first().click();
      await action(page, /重新编译|Recompile/).click();
      await expect(page.getByTestId('report-plan')).toBeVisible();
      await action(page, /保存报表|Save report/).click();
      await page.waitForURL(/report-designer\/[^/]+$/);
      await page.reload();
      const panel = page.getByTestId('global-panel').first();
      await expect(panel.getByTestId('selected-period')).toContainText(
        retail ? 'FY2023 P12 2023-11-20 – 2023-12-31' : 'FY2023 Q1 2023-11-01 – 2024-01-31',
        { timeout: 20000 },
      );
      await expect(panel.getByLabel(/审计期期间日期|审计期 period date/)).toBeDisabled();
      if (retail) await panel.screenshot({ path: test.info().outputPath('PP13.png') });
      await calculateBook(page, /全量重算|Full calculation/);
    },
  );

test('PP06 derive a leap fiscal year from a nested formula and lock it after reload', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code);
  await enter(page, 'A1', '财季核对');
  const setup = page.getByTestId('panel-designer');
  await setup.locator('summary').first().click();
  await setup.getByLabel(/启用统一面板|Enable panel/).check();
  await setup.getByLabel(/参数类型|Input type/).selectOption('dateRange');
  await setup.getByRole('button', { name: /添加参数|Add input/ }).click();
  await setup.getByLabel(/控件标题|Control label/).fill('审计期');
  await setup.getByLabel(/期间粒度|Period unit/).selectOption('fiscalYear');
  await setup.getByLabel(/财年起始月|Fiscal start month/).selectOption('3');
  await setup.getByLabel(/默认基准日|Default reference date/).fill('2024-03-31');
  const formula = setup.getByLabel(/默认日期公式|Default date formula/);
  await setup.getByRole('button', { name: /上月末|Prior month end/ }).click();
  await expect(formula).toHaveValue('EOMONTH(ANCHOR, -1)');
  await formula.fill('EDATE(ANCHOR, )');
  await expect(setup.getByRole('alert')).toBeVisible();
  await formula.fill('FYEND(EDATE(ANCHOR, -1))');
  await expect(setup.getByRole('alert')).toHaveCount(0);
  await expect(setup.getByText('2023-03-01 – 2024-02-29')).toBeVisible();
  await setup.getByLabel(/固定只读|Read only/).check();
  await setup.getByLabel(/^必填$|^Required$/).check();
  expect(await formula.evaluate((input) => input.scrollWidth <= input.clientWidth)).toBe(true);
  await setup.screenshot({ path: test.info().outputPath('PP06.png') });
  await setup.locator('summary').first().click();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  const panel = page.getByTestId('global-panel').first();
  await expect(panel.getByTestId('selected-period')).toContainText(
    'FY2023 2023-03-01 – 2024-02-29',
    { timeout: 20000 },
  );
  await expect(panel.getByLabel(/审计期期间日期|审计期 period date/)).toBeDisabled();
  await calculateBook(page, /全量重算|Full calculation/);
});

test('PP02 publish model-backed multiselect, narrow authorized options and run with both keys', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code);
  const editor = page.getByTestId('grid-editor');
  await editor.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A1'));
  await editor.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'B1'));
  const setup = page.getByTestId('panel-designer');
  await setup.locator('summary').first().click();
  await setup.getByLabel(/启用统一面板|Enable panel/).check();
  await setup.getByRole('button', { name: /添加参数|Add input/ }).click();
  await setup.getByLabel(/控件标题|Control label/).fill('销售分区');
  await setup.getByLabel(/控件样式|Widget/).selectOption('lookup');
  await setup.getByLabel(/选项键|Option key/).selectOption('e2et_order_remark');
  await setup.getByLabel(/选项标签|Option label/).selectOption('e2et_order_remark');
  await setup.getByLabel(/允许多选|Multiple selection/).check();
  await setup.getByLabel(/^数据集 1$|^Dataset 1$/).selectOption('e2et_order_remark');
  await setup.locator('summary').first().click();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  const pid = page.url().split('/').pop()!;
  const res = await request.post('/api/report-publications/' + pid, {
    data: { action: 'PUBLISH', revision: 1, expected: 0, role: '*' },
  });
  expect((await res.json()).data).toBeTruthy();
  await page.goto('/reports/view/' + pid);
  const picker = page.getByTestId('option-picker');
  await expect(picker.getByRole('checkbox')).toHaveCount(2, { timeout: 20000 });
  await picker.getByLabel('East').check();
  const run = page.getByTestId('report-runtime');
  await run.locator('summary').click();
  const execute = run.getByRole('button', { name: /运行并封存|Run and seal/ });
  await execute.click();
  const preview = run.getByTestId('sealed-preview');
  await expect(preview).toContainText('325', { timeout: 15000 });
  await expect(preview).not.toContainText('285');
  await picker.getByRole('searchbox').fill('W');
  await expect(picker.getByRole('checkbox')).toHaveCount(1);
  await picker.getByLabel('West').check();
  await execute.click();
  await expect(preview).toContainText('285', { timeout: 15000 });
  await expect(preview).toContainText('325');
});

test('WS01 recover offline CellGrid edits, navigate by structure and preserve competing revisions', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code);
  await enter(page, 'A1', '原始标题');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await expect(slot(page, 'A1')).toHaveText('原始标题');
  const api = '/api/report-definitions/' + page.url().split('/').pop();
  const remote = (await (await request.get(api)).json()).data;
  await page.context().setOffline(true);
  try {
    await enter(page, 'B2', '离线更改');
    const status = page.getByTestId('draft-status');
    await expect(status).toContainText(/离线|Offline/);
    await expect(status).toContainText(/已在本标签页备份|Backed up/);
  } finally {
    await page.context().setOffline(false);
  }
  await page.reload();
  await page
    .getByTestId('draft-offer')
    .getByRole('button', { name: /恢复草稿|Restore draft/ })
    .click();
  await expect(slot(page, 'B2')).toHaveText('离线更改');
  const bar = page.getByTestId('report-workbench');
  await page.screenshot({ path: test.info().outputPath('workspace-wide.png') });
  await bar.getByRole('button', { name: /专注模式|Focus mode/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(bar).toBeVisible();
  expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await expect(bar.getByRole('button', { name: /退出专注|Exit focus/ })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('workspace-narrow.png') });
  await bar.getByRole('button', { name: /退出专注|Exit focus/ }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await bar.locator('summary').first().click();
  await bar.getByRole('searchbox').fill('离线');
  await bar.getByRole('button', { name: /B2.*离线/ }).click();
  await expect(slot(page, 'B2')).toHaveAttribute('aria-selected', 'true');
  await bar.getByRole('button', { name: /专注模式|Focus mode/ }).click();
  await expect(page.locator('main[data-focus=true]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('main[data-focus=true]')).toHaveCount(0);
  const changed = { ...remote.dsl, title: '另一位作者的标题' };
  const saved = await request.put(api, {
    data: { revision: remote.version, title: changed.title, dsl: changed },
  });
  expect((await saved.json()).data.version).toBe(remote.version + 1);
  await page.reload();
  await page
    .getByTestId('draft-offer')
    .getByRole('button', { name: /恢复草稿|Restore draft/ })
    .click();
  await expect(page.getByTestId('draft-conflict')).toBeVisible();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await expect(action(page, /保存报表|Save report/)).toBeDisabled();
  await page.reload();
  await page
    .getByTestId('draft-offer')
    .getByRole('button', { name: /放弃本地草稿|Discard local draft/ })
    .click();
  await expect(slot(page, 'B2')).toHaveText('');
  expect((await (await request.get(api)).json()).data.dsl).toEqual(changed);
});

test('WS02 restore Block draft and perform keyboard history, compile and save', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code, false, true);
  const editor = page.getByTestId('block-editor');
  await editor.getByTestId('add-groupedTable').click();
  await editor.getByLabel(/区块标题|Block title/).fill('大区合计');
  await expect(page.getByTestId('draft-status')).toContainText(/已在本标签页备份|Backed up/);
  await page.reload();
  await action(page, /导入报表模板|Import report template/).click();
  await page
    .getByTestId('draft-offer')
    .getByRole('button', { name: /恢复草稿|Restore draft/ })
    .click();
  await expect(editor.getByTestId('canvas-groupedTable')).toContainText('大区合计');
  await editor.getByTestId('add-cards').click();
  await page.keyboard.press('Control+z');
  await expect(editor.getByTestId('canvas-cards')).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(editor.getByTestId('canvas-cards')).toHaveCount(1);
  await page.keyboard.press('Control+Enter');
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await page.keyboard.press('Control+s');
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await expect(editor.getByTestId('canvas-groupedTable')).toContainText('大区合计');
  await expect(page.getByTestId('draft-offer')).toHaveCount(0);
});

test('PG01 paginate a calculated balance and compare the first and last footers across outputs', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '125');
  await enter(page, 'B1', '=A1+200');
  await enter(page, 'A2', '签收');
  await slot(page, 'B1').click();
  await page.getByLabel(/格值分页|Break on value/).selectOption('gt');
  const threshold = page.getByLabel(/分页阈值|Break threshold/);
  await threshold.fill('300');
  await threshold.blur();
  await page.locator('[data-report-tool="print"]').click();
  const bands = page.getByTestId('print-bands');
  for (const [rule, text] of [
    ['first', 'VoucherStart'],
    ['last', 'VoucherEnd'],
  ]) {
    await bands.getByLabel(/页脚适用页|Footer page rule/).selectOption(rule);
    await bands.getByLabel(/页脚1内容|Footer1 content/).selectOption('text');
    await bands.getByLabel(/页脚1文本|Footer1 text/).fill(text);
  }
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await expect(page.getByTestId('report-runtime')).toBeVisible();
  await page.reload();
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click({ timeout: 30000 });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet');
  await expect(sheet).toContainText('325');
  await expect(sheet).toContainText('VoucherStart');
  await expect(sheet).not.toContainText('签收');
  const pages = panel.getByRole('navigation', { name: /页面缩略图|Page thumbnails/ });
  await expect(pages.locator('svg')).toHaveCount(2);
  await pages.getByRole('button', { name: '2' }).click();
  await expect(sheet).toContainText('签收');
  await expect(sheet).toContainText('VoucherEnd');
  const jump = panel.getByLabel(/跳到页|Go to page/);
  await jump.fill('1');
  await jump.press('Enter');
  await expect(sheet).toContainText('VoucherStart');
  const { execFileSync } = await import('node:child_process');
  const add = panel.getByRole('button', { name: /加入打印队列|Queue for print/ });
  await add.click();
  await add.click();
  await panel
    .locator('summary')
    .filter({ hasText: /批量输出|Batch output/ })
    .click();
  const batch = page.waitForEvent('download');
  const requestBatch = page.waitForRequest((r) => r.url().endsWith('/paper/batch'));
  await panel.getByRole('button', { name: /下载合订本|Download combined file/ }).click();
  const merged = test.info().outputPath('batch.pdf');
  await (await batch).saveAs(merged);
  expect(execFileSync('pdfinfo', [merged], { encoding: 'utf8' })).toMatch(/Pages:\s+4/);
  const stale = (await requestBatch).postDataJSON();
  stale[1].digest = 'changed';
  const denied = await page.request.post('/api/report-definitions/paper/batch', { data: stale });
  expect(denied.headers()['content-type']).not.toContain('application/pdf');
  expect(await denied.text()).toContain('PAPER_CHANGED');
  for (const type of ['PDF', 'Excel']) {
    const pending = page.waitForEvent('download');
    await panel.getByRole('button', { name: new RegExp('(下载|Download) ' + type) }).click();
    const file = test.info().outputPath(type === 'PDF' ? 'receipt.pdf' : 'receipt.xlsx');
    await (await pending).saveAs(file);
    for (const [i, text] of ['VoucherStart', 'VoucherEnd'].entries()) {
      const n = String(i + 1);
      const data =
        type === 'PDF'
          ? execFileSync('pdftotext', ['-f', n, '-l', n, file, '-'], { encoding: 'utf8' })
          : execFileSync('unzip', ['-p', file, 'xl/worksheets/sheet' + n + '.xml'], {
              encoding: 'utf8',
            });
      expect(data).toContain(text);
      expect(data).not.toContain(i ? 'VoucherStart' : 'VoucherEnd');
    }
  }
});

test('GC05 align floating charts, reject group overflow and persist a zoomed drag', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code);
  await enter(page, 'A1', '华东');
  await enter(page, 'B1', '625');
  for (const [key, title] of [
    ['A3', '实际'],
    ['D9', '预算'],
  ]) {
    await slot(page, key).click();
    const editor = page.getByTestId('grid-chart-editor');
    await editor.locator('summary').click();
    await editor.getByLabel(/^标题$|^Title$/).fill(title);
    await editor.getByLabel(/浮动|Float/).check();
    await editor.getByTestId('apply-grid-chart').click();
    await expect(slot(page, key)).toContainText(title);
  }
  const grid = page.getByTestId('grid-editor');
  await grid.getByLabel(/^缩放$|^Zoom$/).selectOption('125');
  const title = (key: string, text: string) =>
    slot(page, key).getByTestId('grid-chart-anchor').getByText(text, { exact: true });
  await title('A3', '实际').click();
  await title('D9', '预算').click({ modifiers: ['ControlOrMeta'] });
  const bar = page.getByTestId('chart-arrangement');
  await bar.getByRole('button', { name: /左对齐|Align left/ }).click();
  await expect(title('A9', '预算')).toBeVisible();
  const drag = (key: string) =>
    slot(page, 'A3')
      .getByTitle(/移动图表|Move chart/)
      .dragTo(slot(page, key));
  await drag('C7');
  await expect(grid).toContainText(/操作超出表格范围|Outside the grid/);
  await expect(title('A3', '实际')).toBeVisible();
  await expect(title('A9', '预算')).toBeVisible();
  await drag('B4');
  await expect(title('B4', '实际')).toBeVisible();
  await expect(title('B10', '预算')).toBeVisible();
  await action(page, /^撤销$|^Undo$/).click();
  await expect(title('A9', '预算')).toBeVisible();
  await action(page, /^重做$|^Redo$/).click();
  await expect(title('B10', '预算')).toBeVisible();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await expect(page.getByTestId('report-runtime')).toBeVisible();
  await page.reload();
  await expect(title('B4', '实际')).toBeVisible({ timeout: 30000 });
  await expect(title('B10', '预算')).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 1300 });
  await grid.getByLabel(/^缩放$|^Zoom$/).selectOption('90');
  await title('B4', '实际').click();
  await title('B10', '预算').click({ modifiers: ['ControlOrMeta'] });
  await expect(bar).toBeVisible();
  await grid.screenshot({ path: test.info().outputPath('GC05.png') });
});

test('GC06 select a covered chart, change stacking and persist the actual paint order', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '华东');
  await enter(page, 'B1', '625');
  for (const [key, title] of [
    ['D9', '预测'],
    ['B3', '预算'],
    ['A3', '实际'],
  ]) {
    await slot(page, key).click();
    const editor = page.getByTestId('grid-chart-editor');
    await editor.locator('summary').click();
    await editor.getByLabel(/^标题$|^Title$/).fill(title);
    await editor.getByLabel(/浮动|Float/).check();
    await editor.getByTestId('apply-grid-chart').click();
    await expect(slot(page, key)).toContainText(title);
  }
  const grid = page.getByTestId('grid-editor');
  const list = grid.getByRole('combobox', { name: /选择浮图|Select floating chart/ });
  const front = grid.getByRole('button', { name: /^置顶$|^Bring to front$/ });
  const topTitle = () =>
    slot(page, 'B3')
      .getByTestId('grid-chart-anchor')
      .evaluate((el) => {
        const box = el.getBoundingClientRect();
        return document.elementFromPoint(box.left + 38, box.top + 8)?.textContent?.trim();
      });
  await list.selectOption({ label: '1 · A3 实际' });
  await slot(page, 'B3').scrollIntoViewIfNeeded();
  await expect.poll(topTitle).toBe('预算');
  await front.click();
  await expect(front).toBeDisabled();
  await expect.poll(topTitle).toBe('实际');
  await action(page, /^撤销$|^Undo$/).click();
  await expect.poll(topTitle).toBe('预算');
  await action(page, /^重做$|^Redo$/).click();
  await expect.poll(topTitle).toBe('实际');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await expect(page.getByTestId('report-runtime')).toBeVisible();
  await page.reload();
  await expect(list).toBeVisible({ timeout: 30000 });
  await list.selectOption({ label: '1 · B3 预算' });
  await slot(page, 'B3').scrollIntoViewIfNeeded();
  await expect.poll(topTitle).toBe('实际');
  await slot(page, 'D9')
    .getByText('预测', { exact: true })
    .click({ modifiers: ['ControlOrMeta'] });
  await expect(page.getByTestId('chart-arrangement')).toBeVisible();
  await grid.getByRole('button', { name: /上移一层|Bring forward/ }).click();
  await expect.poll(topTitle).toBe('预算');
  await expect(list.locator('option').filter({ hasText: /A3|B3|D9/ })).toHaveText([
    /D9 预测/,
    /B3 预算/,
    /A3 实际/,
  ]);
  await grid.getByRole('button', { name: /置底|Send to back/ }).click();
  await expect.poll(topTitle).toBe('实际');
  await grid.getByRole('button', { name: /置顶|Bring to front/ }).click();
  await expect.poll(topTitle).toBe('预算');
  await grid.screenshot({ path: test.info().outputPath('GC06.png') });
});

test('GC07 dense signed stacks keep per-axis targets clickable at equal percentages', async ({
  page,
  request,
  context,
}) => {
  await modelGrid(page, await seedModel(request));
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const rows = Array.from({ length: 12 }, (_, i) =>
    ['区域' + (i + 1), i === 2 ? 0 : i % 2 ? -25 : 75, i === 2 ? 0 : i % 2 ? -900 : 850].join('\t'),
  );
  await page.evaluate((text) => navigator.clipboard.writeText(text), rows.join('\n'));
  await slot(page, 'A1').click();
  await page.getByTestId('grid-editor').getByRole('grid').focus();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(slot(page, 'C12')).toContainText('-900');
  await slot(page, 'D2').click();
  const editor = page.getByTestId('grid-chart-editor');
  await editor.locator('summary').click();
  await editor.getByLabel(/^标题$|^Title$/).fill('区域达成');
  const choose = async (label: RegExp, addr: string, i = 0) => {
    const control = editor.getByLabel(label).nth(i);
    const value = await control
      .locator('option')
      .filter({ hasText: addr + ' ·' })
      .getAttribute('value');
    await control.selectOption(value!);
  };
  await choose(/分类起点|Category start/, 'A1');
  await choose(/分类终点|Category end/, 'A12');
  await choose(/取值起点|Value start/, 'B1');
  await choose(/取值终点|Value end/, 'B12');
  await editor.getByRole('button', { name: /追加系列|Add series/ }).click();
  await choose(/取值起点|Value start/, 'C1', 1);
  await choose(/取值终点|Value end/, 'C12', 1);
  await editor
    .getByLabel(/图形|Mark/)
    .last()
    .selectOption('bar');
  await editor
    .getByLabel(/系列名|Series name/)
    .first()
    .fill('实际');
  await editor
    .getByLabel(/系列名|Series name/)
    .last()
    .fill('预算');
  await editor.getByLabel(/堆叠|Stack/).selectOption('percent');
  await editor.getByLabel(/左轴预警线|Left threshold/).fill('50');
  await editor.getByLabel(/右轴预警线|Right threshold/).fill('50');
  await editor.getByLabel(/数据标签|Data labels/).check();
  await editor.getByLabel(/浮动|Float/).check();
  await editor.getByTestId('apply-grid-chart').click();
  await expect(slot(page, 'D2').getByTestId('grid-chart-limit')).toHaveText(['L 50', 'R 50']);
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const fig = panel.getByTestId('paper-grid-chart');
  await expect(fig.getByRole('button')).toHaveCount(24);
  for (const name of [/区域2.*实际.*-25/, /区域2.*预算.*-900/, /区域3.*预算.*0/]) {
    await fig.getByRole('button', { name }).click();
    await expect(panel.getByRole('button', { name: /定位模板格|Locate template cell/ })).toHaveText(
      name,
    );
  }
  await fig.screenshot({ path: test.info().outputPath('GC07.png') });
});

test('GC08 multi-page sources stay linked through native Excel and match printed chart placement', async ({
  page,
  request,
  context,
  browserName,
}) => {
  await modelGrid(page, await seedModel(request));
  const matrix = 'East\t100\t10\nWest\t-30\t20\nSouth\t250\t0\nNorth\t425\t45';
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate((data) => navigator.clipboard.writeText(data), matrix);
    await slot(page, 'A1').click();
    await page.getByTestId('grid-editor').getByRole('grid').focus();
    await page.keyboard.press('ControlOrMeta+v');
  } else {
    for (const [row, line] of matrix.split('\n').entries())
      for (const [col, value] of line.split('\t').entries())
        await enter(page, 'ABC'[col] + (row + 1), value);
  }
  await expect(slot(page, 'C4')).toContainText('45');
  await slot(page, 'A2').click();
  await page.getByLabel(/行后分页|Break after row/).check();
  await slot(page, 'D4').click();
  const editor = page.getByTestId('grid-chart-editor');
  await editor.locator('summary').click();
  await editor.getByLabel(/^标题$|^Title$/).fill('Regional totals');
  async function choose(label: RegExp, addr: string, i = 0) {
    const control = editor.getByLabel(label).nth(i);
    await control.selectOption(
      (await control
        .locator('option')
        .filter({ hasText: addr + ' ·' })
        .getAttribute('value'))!,
    );
  }
  await choose(/分类起点|Category start/, 'A1');
  await choose(/分类终点|Category end/, 'A4');
  await choose(/取值起点|Value start/, 'B1');
  await choose(/取值终点|Value end/, 'B4');
  await editor.getByRole('button', { name: /追加系列|Add series/ }).click();
  await choose(/取值起点|Value start/, 'C1', 1);
  await choose(/取值终点|Value end/, 'C4', 1);
  await editor
    .getByLabel(/系列名|Series name/)
    .first()
    .fill('Sales');
  await editor
    .getByLabel(/系列名|Series name/)
    .last()
    .fill('Units');
  await editor.getByLabel(/浮动|Float/).check();
  await editor.getByTestId('apply-grid-chart').click();
  await expect(slot(page, 'D4')).toContainText('Regional totals');
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  const preview = async () => {
    await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
    await panel.getByLabel(/连续|Continuous/).check();
  };
  await preview();
  const sheets = panel.getByTestId('paper-sheet');
  await expect(sheets).toHaveCount(2);
  await expect(panel.getByTestId('output-check')).toContainText(
    /Excel 为原生图表|native Excel chart/,
  );
  const figure = sheets.last().getByTestId('paper-grid-chart');
  await expect(sheets.first().getByTestId('paper-grid-chart')).toHaveCount(0);
  await expect(figure.getByRole('button')).toHaveCount(8);
  for (const name of [
    /East.*Sales.*100/,
    /West.*Sales.*-30/,
    /South.*Units.*0/,
    /North.*Units.*45/,
  ])
    await expect(figure.getByRole('button', { name })).toBeVisible();
  const bounds = await sheets.last().boundingBox(),
    chart = await figure.boundingBox();
  expect(chart!.x).toBeGreaterThanOrEqual(bounds!.x);
  expect(chart!.y).toBeGreaterThanOrEqual(bounds!.y);
  expect(chart!.x + chart!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1);
  expect(chart!.y + chart!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height + 1);
  const { writeFileSync } = await import('node:fs');
  const src = await figure.getByRole('img').getAttribute('src');
  writeFileSync(test.info().outputPath('web.png'), Buffer.from(src!.split(',')[1], 'base64'));
  await sheets.last().screenshot({ path: test.info().outputPath('GC08.png') });
  const path = test.info().outputPath('linked.xlsx');
  for (const [name, file] of [
    [/下载 Excel|Download Excel/, path],
    [/下载 PDF|Download PDF/, test.info().outputPath('paper.pdf')],
  ] as const) {
    const pending = page.waitForEvent('download');
    await panel.getByRole('button', { name }).click();
    await (await pending).saveAs(file);
  }
  const printed = page.waitForResponse(
    (r) => r.url().endsWith('/paper/pdf') && r.request().method() === 'POST',
  );
  await panel.getByRole('button', { name: /^打印$|^Print$/ }).click();
  const pdf = await printed;
  expect(pdf.ok()).toBeTruthy();
  const frame = page.locator('iframe[title="打印文档"],iframe[title="Print document"]');
  await expect(frame).toHaveAttribute('src', /^blob:/);
  const bytes = await frame.evaluate(async (el) => {
    const blob = await fetch((el as HTMLIFrameElement).src);
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  writeFileSync(test.info().outputPath('print.pdf'), Buffer.from(bytes));
  const { execFileSync } = await import('node:child_process');
  for (const file of ['paper.pdf', 'print.pdf']) {
    const images = execFileSync('pdfimages', ['-list', test.info().outputPath(file)], {
      encoding: 'utf8',
    });
    expect(images).toMatch(/^\s*2\s+\d+\s+image\s+800\s+400/m);
    expect(images).not.toMatch(/^\s*1\s+\d+\s+image\s+800\s+400/m);
    const prefix = test.info().outputPath(file + '-chart');
    execFileSync('pdfimages', ['-png', test.info().outputPath(file), prefix]);
    const actual = readFileSync(prefix + '-000.png').toString('base64');
    const match = await page.evaluate(
      async ([expected, observed]) => {
        async function pixels(url: string) {
          const image = new Image();
          image.src = url;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(image, 0, 0);
          return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        }
        const a = await pixels(expected),
          b = await pixels(observed);
        return (
          a.length === 800 * 400 * 4 && a.length === b.length && a.every((byte, i) => byte === b[i])
        );
      },
      [src!, 'data:image/png;base64,' + actual],
    );
    expect(match, file + ' should contain exactly the chart shown in preview').toBe(true);
  }
  const chartXml = execFileSync('unzip', ['-p', path, 'xl/charts/chart1.xml'], {
    encoding: 'utf8',
  });
  expect(chartXml).toContain('typeface="Noto Sans SC"');
  expect(chartXml).toContain('legendPos val="t"');
  let imported = path;
  if (process.env.REPORT_CHART_ROUNDTRIP === '1') {
    const { mkdirSync } = await import('node:fs');
    const { pathToFileURL } = await import('node:url');
    const dir = test.info().outputPath('calc');
    mkdirSync(dir, { recursive: true });
    execFileSync(
      'soffice',
      [
        '-env:UserInstallation=' + pathToFileURL(test.info().outputPath('lo-profile')).href,
        '--headless',
        '--convert-to',
        'xlsx',
        '--outdir',
        dir,
        path,
      ],
      { timeout: 45000 },
    );
    imported = test.info().outputPath('calc', 'linked.xlsx');
  }
  const book = await importArrayBook(page, imported);
  const tabs = book.getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await tabs.last().click();
  await expect(slot(page, 'D2')).toContainText('Regional totals');
  await slot(page, 'D2').click();
  await editor.locator('summary').click();
  await expect(editor.getByTestId('grid-series')).toHaveCount(2);
  await expect(editor.getByLabel(/坐标轴|Axis/).last()).toHaveValue('right');
  await expect(editor.getByLabel(/图形|Mark/).last()).toHaveValue('line');
  await tabs.first().click();
  await enter(page, 'B1', '175');
  if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open)))
    await panel.locator('summary').first().click();
  await preview();
  await expect(panel.getByRole('button', { name: /East.*Sales.*175/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /North.*Units.*45/ })).toBeVisible();
  const another = page.waitForEvent('download');
  await panel.getByRole('button', { name: /下载 Excel|Download Excel/ }).click();
  const revised = test.info().outputPath('revised.xlsx');
  await (await another).saveAs(revised);
  for (const workbook of [path, revised]) {
    const xml = (entry: string) =>
      execFileSync('unzip', ['-p', workbook, entry], { encoding: 'utf8' });
    const metadata = xml('xl/workbook.xml');
    expect(metadata).toContain("'Page 1'!$A$1:$J$2");
    expect(metadata).toContain("'Page 2'!$A$1:$J$14");
    const second = xml('xl/worksheets/sheet2.xml');
    expect(second).toContain("'Page 1'!$B$1");
    expect(second).toContain("'Page 2'!$B$2");
    const native = xml('xl/charts/chart1.xml');
    expect(native).toContain("'Page 2'!$L$1:$L$4");
    expect(native).toMatch(/plotVisOnly val="(?:0|false)"/);
  }
  await importArrayBook(page, revised);
  await tabs.first().click();
  await expect(slot(page, 'B1')).toContainText('175');
  await enter(page, 'A1', 'Updated');
  await enter(page, 'B1', '925');
  if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open)))
    await panel.locator('summary').first().click();
  await preview();
  await expect(panel.getByRole('button', { name: /Updated.*Sales.*925/ })).toBeVisible();
  await expect(panel.getByTestId('paper-grid-chart').getByRole('button')).toHaveCount(8);
});
test('PP07 bind an audit period to a date, require a note and lock the derived range', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '审计');
  const setup = page.getByTestId('panel-designer');
  await setup.locator('summary').first().click();
  await setup.getByLabel(/启用统一面板|Enable panel/).check();
  async function add(kind: string, label: string) {
    await setup.getByLabel(/参数类型|Input type/).selectOption(kind);
    await setup.getByRole('button', { name: /添加参数|Add input/ }).click();
    await setup.getByLabel(/控件标题|Control label/).fill(label);
  }
  await add('date', '业务日');
  await add('dateRange', '结算期');
  await setup.getByLabel(/期间粒度|Period unit/).selectOption('fiscalYear');
  await setup.getByLabel(/财年起始月|Fiscal start month/).selectOption('3');
  await setup.getByLabel(/默认基准日|Default reference date/).fill('2025-03-31');
  await setup.getByLabel(/默认日期公式|Default date formula/).fill('EDATE(ANCHOR, -1)');
  await setup.getByLabel(/基准日来源|Reference date source/).selectOption({ label: '业务日' });
  await setup.getByLabel(/^只读条件$|^Read only when$/).selectOption({ label: '业务日' });
  await setup.screenshot({ path: test.info().outputPath('PP07-rules.png') });
  await add('text', '调整原因');
  await setup.getByLabel(/^必填条件$|^Required when$/).selectOption({ label: '业务日' });
  await setup.getByLabel(/^可见条件$|^Visible when$/).selectOption({ label: '业务日' });
  await setup.locator('summary').first().click();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  const panel = page.getByTestId('global-panel').first();
  const basis = panel.getByLabel('业务日', { exact: true });
  const period = panel.getByLabel(/结算期期间日期|结算期 period date/);
  const note = panel.getByLabel('调整原因', { exact: true });
  await expect(period).toBeEnabled({ timeout: 20000 });
  await expect(note).toHaveCount(0);
  await expect(panel.getByTestId('selected-period')).toContainText('2024-03-01 – 2025-02-28');
  await basis.fill('2024-03-31');
  await expect(period).toBeDisabled();
  await expect(panel.getByTestId('selected-period')).toContainText('2023-03-01 – 2024-02-29');
  await expect(panel.getByText(/请填写必填项|Complete required/)).toBeVisible();
  await expect(action(page, /全量重算|Full calculation/)).toBeDisabled();
  await note.fill('闰日核对');
  await expect(panel.getByText(/请填写必填项|Complete required/)).toHaveCount(0);
  await panel.screenshot({ path: test.info().outputPath('PP07.png') });
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith('/report-definitions/calculate') && r.method() === 'POST',
  );
  await calculateBook(page, /全量重算|Full calculation/);
  const data = (await submitted).postDataJSON();
  expect(Object.values(data.parameters)).toContainEqual({ start: '2023-03-01', end: '2024-02-29' });
  const endpoint = (await submitted).url();
  const noteId = Object.keys(data.parameters).find((key) => data.parameters[key] === '闰日核对')!;
  const periodId = Object.keys(data.parameters).find(
    (key) => data.parameters[key]?.start === '2023-03-01',
  )!;
  expect(noteId).toBeTruthy();
  expect(periodId).toBeTruthy();
  for (const [key, value, reason] of [
    [noteId, null, 'PARAMETER_REQUIRED'],
    [periodId, { start: '2024-03-01', end: '2025-02-28' }, 'PARAMETER_READ_ONLY'],
  ] as const) {
    const rejected = await page.request.post(endpoint, {
      data: { ...data, parameters: { ...data.parameters, [key]: value } },
    });
    const body = await rejected.json();
    expect(JSON.stringify(body).slice(0, 500)).toContain(reason);
    expect(body.data?.calculation).toBeUndefined();
  }
  const omitted = { ...data.parameters };
  delete omitted[periodId];
  const derived = await page.request.post(endpoint, { data: { ...data, parameters: omitted } });
  expect((await derived.json()).data?.calculation).toBeDefined();
  await basis.fill('');
  await expect(period).toBeEnabled();
  await expect(note).toHaveCount(0);
  await expect(panel.getByTestId('selected-period')).toContainText('2024-03-01 – 2025-02-28');
});

test('PP08 require approval for large amounts in the East or flagged urgent', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '付款审批');
  const setup = page.getByTestId('panel-designer');
  await setup.locator('summary').first().click();
  await setup.getByLabel(/启用统一面板|Enable panel/).check();
  for (const [kind, label] of [
    ['number', '付款金额'],
    ['text', '所属地区'],
    ['text', '加急标记'],
    ['text', '审批说明'],
  ]) {
    await setup.getByLabel(/参数类型|Input type/).selectOption(kind);
    await setup.getByRole('button', { name: /添加参数|Add input/ }).click();
    await setup.getByLabel(/控件标题|Control label/).fill(label);
  }
  await setup.getByLabel(/^必填条件$|^Required when$/).selectOption({ label: '付款金额' });
  await setup.getByLabel(/^必填条件运算符$|^Required when operator$/).selectOption('gt');
  await setup.getByLabel(/^必填条件比较值$|^Required when value$/).fill('1000.01');
  await setup.getByRole('button', { name: /必填条件添加条件|Required when add condition/ }).click();
  await setup.getByRole('button', { name: /添加条件组|Add group/ }).click();
  await setup.getByLabel(/^必填条件 2$|^Required when 2$/).selectOption('');
  const group = setup.getByRole('group', { name: /^必填条件 2$|^Required when 2$/ });
  await group.getByRole('button', { name: /^添加条件$|^Add condition$/ }).click();
  for (const [i, label, value] of [
    ['1', '所属地区', '华东'],
    ['2', '加急标记', '是'],
  ]) {
    const name = '必填条件 2 ' + i,
      en = 'Required when 2 ' + i;
    await group.getByLabel(new RegExp('^(' + name + '|' + en + ')$')).selectOption({ label });
    await group.getByLabel(new RegExp(name + '运算符|' + en + ' operator')).selectOption('eq');
    await group.getByLabel(new RegExp(name + '比较值|' + en + ' value')).fill(value);
  }
  await setup.screenshot({ path: test.info().outputPath('PP08.png') });
  await setup.locator('summary').first().click();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  const panel = page.getByTestId('global-panel').first();
  const amount = panel.getByLabel('付款金额', { exact: true }),
    area = panel.getByLabel('所属地区', { exact: true }),
    urgent = panel.getByLabel('加急标记', { exact: true });
  const calculate = action(page, /全量重算|Full calculation/);
  await expect(amount).toBeVisible({ timeout: 20000 });
  await area.fill('华东');
  await amount.fill('1000.01');
  await expect(calculate).toBeEnabled();
  await amount.fill('1000.02');
  await expect(calculate).toBeDisabled();
  await area.fill('华南');
  await expect(calculate).toBeEnabled();
  await urgent.fill('是');
  await expect(calculate).toBeDisabled();
  await panel.getByLabel('审批说明', { exact: true }).fill('现场审批');
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith('/report-definitions/calculate') && r.method() === 'POST',
  );
  await calculateBook(page, /全量重算|Full calculation/);
  const req = await submitted,
    data = req.postDataJSON();
  const field = Object.keys(data.parameters).find((key) => data.parameters[key] === '现场审批')!;
  expect(field).toBeTruthy();
  delete data.parameters[field];
  const rejected = await page.request.post(req.url(), { data });
  expect(JSON.stringify(await rejected.json())).toContain('PARAMETER_REQUIRED');
});

async function setupByKeyboard(page: Page, code: string, block: boolean) {
  const press = (key: string) => page.keyboard.press(key);
  // Observe focus only. Every move must work with the actual page tab order.
  async function tabTo(target: import('@playwright/test').Locator) {
    await expect(target).toBeEnabled({ timeout: 30000 });
    for (let i = 0; i < 120; i++) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      await press('Tab');
    }
    await expect(target).toBeFocused();
  }
  async function pick(label: RegExp, value: string) {
    const control = page.getByLabel(label);
    await tabTo(control);
    const option = control.locator('option[value="' + value + '"]');
    await expect(option).toHaveCount(1);
    const name =
      value === 'e2et_order'
        ? /按模型名称查找|Find by model name/
        : /按字段名称查找|Find by field name/;
    const find = page.getByRole('button', { name });
    await press('Tab');
    await expect(find).toBeFocused();
    await press('Enter');
    const search = page.getByRole('searchbox', { name });
    await expect(search).toBeFocused();
    await page.keyboard.insertText('NoSuchEntry_' + code);
    await press('Enter');
    await expect(control).toHaveValue('');
    await press('Escape');
    await expect(find).toBeFocused();
    await press('Enter');
    await expect(search).toBeFocused();
    await page.keyboard.insertText(await option.innerText());
    await expect(
      page.getByRole('status').filter({ hasText: /回车选择|Enter to select/ }),
    ).toBeVisible();
    if (value === 'e2et_order') {
      const title = page.getByLabel(/报表标题|Report title/);
      const size = await title.boundingBox();
      expect(size?.height).toBeLessThan(56);
    }
    await page.screenshot({
      path: test.info().outputPath(value === 'e2et_order' ? 'model.png' : 'field.png'),
    });
    await press('Enter');
    await expect(find).toBeFocused();
    await expect(control).toHaveValue(value);
  }
  await page.goto('/report-designer');
  await tabTo(action(page, /导入报表模板|Import report template/));
  await press('Enter');
  await tabTo(page.getByLabel(/报表编码|Report code/));
  await page.keyboard.insertText(code);
  await tabTo(
    action(page, block ? /新建区块报表|New block report/ : /新建空白表格|New blank grid/),
  );
  await press('Enter');
  await tabTo(page.getByLabel(/报表标题|Report title/));
  await expect(page.getByLabel(/报表标题|Report title/)).toBeFocused();
  await page.keyboard.type('区域销售核算');
  await expect(page.getByLabel(/报表标题|Report title/)).toHaveValue('区域销售核算');
  await pick(/业务模型|Business model/, 'e2et_order');
  const fields = page.locator(
    'input[type=checkbox]:is([value="e2et_order_title"],[value="e2et_order_remark"],[value="e2et_order_amount"])',
  );
  await expect(fields).toHaveCount(3);
  for (const field of await fields.all()) {
    await tabTo(field);
    await press('Space');
    await expect(field).toBeChecked();
    if ((await field.inputValue()) === 'e2et_order_remark') {
      const key = field.locator('../..').getByRole('checkbox').last();
      await tabTo(key);
      await press('Space');
      await expect(key).toBeChecked();
    }
  }
  await pick(/筛选字段|Filter field/, 'e2et_order_title');
  await tabTo(page.getByLabel(/等于|Equals/));
  await page.keyboard.insertText(code);
  await tabTo(action(page, /开始设计|Start designing/));
  await press('Enter');
}

for (const block of [false, true]) {
  test(`WS03 keyboard workbench from blank ${block ? 'Block' : 'CellGrid'} canvas to publication`, async ({
    page,
    request,
  }) => {
    await setupByKeyboard(page, await seedModel(request), block);
    const bar = page.getByTestId('report-workbench');
    const canvas = bar.getByRole('button', { name: /设计画布|Design canvas/ });
    const press = (key: string) => page.keyboard.press(key);
    const home = async () => {
      await press('Alt+F10');
      await expect(canvas).toBeFocused();
    };
    await expect(bar).toBeVisible();
    await home();
    await press('ArrowRight');
    await press('ArrowRight');
    await press('Enter');
    await expect(page.getByTestId('data-model').locator('summary').first()).toBeFocused();
    await home();
    await press('ArrowLeft');
    await expect(bar.getByRole('button', { name: /专注模式|Focus mode/ })).toBeFocused();
    await press('Enter');
    await press('Home');
    await press('ArrowRight');
    await press('Enter');
    await expect(bar.getByRole('searchbox')).toBeFocused();
    await press('Escape');
    await expect(bar.locator('summary').first()).toBeFocused();
    await expect(page.locator('main[data-focus=true]')).toBeVisible();
    await press('Escape');
    await expect(page.locator('main[data-focus=true]')).toHaveCount(0);
    await home();
    for (let i = 0; i < 3; i++) await press('ArrowRight');
    await press('Enter');
    if (block) {
      await expect(page.getByTestId('block-library').getByRole('button').first()).toBeFocused();
      await press('Enter');
      await home();
      await press('F6');
      await expect(page.locator('button[id^="block-source-"][aria-pressed="true"]')).toBeFocused();
    } else {
      await expect(page.locator('[data-report-tool="templates"]')).toBeFocused();
      await home();
      await press('F6');
      await expect(slot(page, 'A1')).toBeFocused();
      await press('ArrowRight');
      await press('ArrowDown');
      await expect(slot(page, 'B2')).toBeFocused();
      await press('F2');
      await page.keyboard.insertText('键盘验收');
      await press('Enter');
      await expect(slot(page, 'B2')).toHaveText('键盘验收');
      for (let n = 0; n < 2; n++) {
        await home();
        await press('ArrowRight');
        await press('Enter');
        await expect(bar.getByRole('searchbox')).toBeFocused();
        await page.keyboard.insertText('键盘验收');
        await press('ArrowDown');
        await expect(bar.getByRole('button', { name: /B2.*键盘验收/ })).toBeFocused();
        await press('Enter');
        await expect(slot(page, 'B2')).toBeFocused();
        if (!n) {
          await press('ArrowRight');
          await expect(slot(page, 'C2')).toBeFocused();
        }
      }
    }
    await press('F6');
    await expect(page.getByTestId('report-properties').locator(':focus')).toHaveCount(1);
    await press('Shift+F6');
    await expect(
      block ? page.locator('button[id^="block-source-"][aria-pressed="true"]') : slot(page, 'B2'),
    ).toBeFocused();
    await page.screenshot({ path: test.info().outputPath('WS03.png') });
    await press('Control+Enter');
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await press('Control+s');
    await page.waitForURL(/report-designer\/[^/]+$/);
    const publication = page.getByTestId('publication');
    await expect(publication).toBeVisible();
    await home();
    await press('End');
    await press('ArrowLeft');
    await press('ArrowLeft');
    await expect(
      bar.getByRole('button', { name: /发布与授权|Publication and access/ }),
    ).toBeFocused();
    await press('Enter');
    await expect(publication.locator(':scope > summary')).toBeFocused();
    const reader = publication.getByLabel(/可读角色编码|Reader role code/);
    const audience = publication.getByLabel(/分享对象|Share with/);
    await expect(reader).toBeEnabled();
    await press('Tab');
    await expect(audience).toBeFocused();
    await press('Tab');
    await expect(reader).toBeFocused();
    await page.keyboard.insertText('*');
    await expect(audience).toHaveValue('all');
    await expect(reader).toHaveCount(0);
    await press('Tab');
    await expect(
      publication.getByRole('button', { name: /模拟读者|Simulate reader/ }),
    ).toBeFocused();
    await press('Tab');
    await expect(
      publication.getByRole('button', { name: /发布当前版本|Publish revision/ }),
    ).toBeFocused();
    await press('Enter');
    await expect(publication.getByRole('link', { name: /打开阅读器|Open reader/ })).toBeVisible();
  });
}

async function copyGridText(page: Page, browserName: string, matrix: string) {
  const context = page.context();
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate((text) => navigator.clipboard.writeText(text), matrix);
  } else {
    // Firefox and WebKit do not expose Chromium's clipboard permissions.
    const source = await context.newPage();
    await source.setContent('<textarea></textarea>');
    const text = source.locator('textarea');
    await text.fill(matrix);
    await text.selectText();
    await text.press('ControlOrMeta+c');
    await source.close();
    await page.bringToFront();
  }
}

test('WS04 keyboard pages past one hundred cells and filters the outline in narrow focus mode', async ({
  page,
  browserName,
}) => {
  await modelGrid(page, 'grid' + randomUUID().replaceAll('-', '').slice(0, 12));
  const matrix = Array.from({ length: 11 }, (_, r) =>
    Array.from({ length: 10 }, (_, c) => '明细' + (10 * r + c + 1)).join('\t'),
  ).join('\n');
  await copyGridText(page, browserName, matrix);
  const bar = page.getByTestId('report-workbench');
  const press = (key: string) => page.keyboard.press(key);
  await slot(page, 'A1').click();
  await press('ControlOrMeta+v');
  await expect(slot(page, 'J11')).toHaveText('明细110');
  await bar.getByRole('button', { name: /专注模式|Focus mode/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await press('Alt+F10');
  await press('ArrowRight');
  await press('Enter');
  const search = bar.getByRole('searchbox');
  await expect(search).toBeFocused();
  const items = bar.locator('[data-outline-item]');
  await expect(items).toHaveCount(100);
  await press('ArrowUp');
  await expect(bar.getByRole('button', { name: /下一页|Next/ })).toBeFocused();
  await press('Enter');
  await expect(items).toHaveCount(10);
  await expect(items.first()).toBeFocused();
  await expect(items.first()).toContainText('A11');
  await press('ArrowUp');
  await expect(search).toBeFocused();
  await page.keyboard.insertText('明细110');
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('J11');
  await expect(items.first()).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath('WS04.png') });
  await press('Enter');
  await expect(slot(page, 'J11')).toBeFocused();
  await expect(slot(page, 'J11')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('report-properties')).toContainText('J11');
});

test('WS05 recover both sides of a multi-step history across formulas, inputs and charts', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  const history = page.getByTestId('report-history');
  const panel = page.getByTestId('panel-designer');
  const enabled = panel.getByLabel(/启用统一面板|Enable panel/);
  const charts = page.getByTestId('chart-designer');
  await enter(page, 'A1', '28');
  await enter(page, 'B1', '=A1+14');
  await panel.locator('summary').first().click();
  await enabled.check();
  await charts.locator('summary').first().click();
  await charts.getByRole('button', { name: /新增图表|Add chart/ }).click();
  await expect(history.locator('option[value="-1"]')).toContainText(/图表|Charts/);
  await expect(history.locator('option[value="-2"]')).toContainText(/参数与事件|Inputs and events/);
  await history.selectOption('-3');
  await expect(slot(page, 'A1')).toHaveText('28');
  await expect(slot(page, 'B1')).toHaveText('');
  await expect(enabled).not.toBeChecked();
  await expect(history.locator('option[value="3"]')).toContainText(/图表|Charts/);
  await page.reload();
  await action(page, /导入报表模板|Import report template/).click();
  await page
    .getByTestId('draft-offer')
    .getByRole('button', { name: /恢复草稿|Restore draft/ })
    .click();
  await expect(history.locator('option[value="-1"]')).toHaveCount(1);
  await history.selectOption('3');
  await expect(slot(page, 'B1')).toHaveText('42');
  await slot(page, 'B1').click();
  await expect(page.getByLabel(/公式栏|Formula bar/)).toHaveValue('=A1+14');
  await panel.locator('summary').first().click();
  await expect(enabled).toBeChecked();
  await charts.locator('summary').first().click();
  await expect(charts.getByRole('button', { name: /复制图表|Duplicate chart/ })).toBeVisible();
  await history.selectOption('-2');
  await enter(page, 'C1', '=B1+1');
  await expect(history.locator('option[value="1"]')).toHaveCount(0);
  await expect(action(page, /^重做$|^Redo$/)).toBeDisabled();
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('WS05.png') });
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  const doc = (
    await (await request.get('/api/report-definitions/' + page.url().split('/').pop())).json()
  ).data.dsl;
  expect(doc.layout.cells).toHaveLength(3);
  expect(doc.charts ?? []).toHaveLength(0);
  expect(doc.panel).toBeUndefined();
  await page.reload();
  await expect(slot(page, 'C1')).toHaveText('43');
  await slot(page, 'C1').click();
  await expect(page.getByLabel(/公式栏|Formula bar/)).toHaveValue('=B1+1');
  await expect(page.getByTestId('draft-offer')).toHaveCount(0);
});

test('WS06 undo a layout replacement after leaving the editor and restore a Block branch', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request), false, true);
  const editor = page.getByTestId('block-editor');
  const history = page.getByTestId('report-history');
  await editor.getByTestId('add-groupedTable').click();
  await editor.getByLabel(/区块标题|Block title/).fill('销售汇总');
  const fixture = readFileSync('../platform/src/test/resources/report/v2.1/budget.cellgrid.json');
  await page
    .getByLabel(/模板文件|Template file/)
    .setInputFiles({ name: 'budget.json', mimeType: 'application/json', buffer: fixture });
  await expect(page.getByTestId('grid-editor')).toBeVisible();
  await expect(history.locator('option[value="-1"]')).toContainText(/导入模板|Import template/);
  await action(page, /返回报表目录|Back to library/).click();
  await action(page, /导入报表模板|Import report template/).click();
  await page
    .getByTestId('draft-offer')
    .getByRole('button', { name: /恢复草稿|Restore draft/ })
    .click();
  await expect(page.getByTestId('grid-editor')).toBeVisible();
  await action(page, /^撤销$|^Undo$/).click();
  await expect(editor.getByTestId('canvas-groupedTable')).toContainText('销售汇总');
  await action(page, /^重做$|^Redo$/).click();
  await expect(page.getByTestId('grid-editor')).toBeVisible();
  await history.selectOption('-1');
  await editor.getByTestId('add-cards').click();
  await expect(editor.getByTestId('canvas-cards')).toHaveCount(1);
  await expect(action(page, /^重做$|^Redo$/)).toBeDisabled();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await expect(editor.getByTestId('canvas-groupedTable')).toContainText('销售汇总');
  await expect(editor.getByTestId('canvas-cards')).toHaveCount(1);
  await editor.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('WS06.png') });
});

test('WS07 competing tabs reject a stale save and keep the local history exportable', async ({
  page,
  request,
  context,
}) => {
  await modelGrid(page, await seedModel(request));
  const compileAndSave = async (editor: Page) => {
    await action(editor, /重新编译|Recompile/).click();
    await expect(editor.getByTestId('report-plan')).toBeVisible();
    await action(editor, /保存报表|Save report/).click();
  };
  await enter(page, 'A1', '原始版本');
  await compileAndSave(page);
  await page.waitForURL(/report-designer\/[^/]+$/);
  await expect(slot(page, 'A1')).toHaveText('原始版本');
  const pid = page.url().split('/').pop()!;
  const other = await context.newPage();
  try {
    await other.goto(page.url());
    await expect(slot(other, 'A1')).toHaveText('原始版本');
    await enter(page, 'A1', '本地一稿');
    await enter(page, 'A1', '本地二稿');
    await enter(other, 'A1', '已提交版本');
    const saved = other.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/api/report-definitions/' + pid),
    );
    await compileAndSave(other);
    expect((await (await saved).json()).data.version).toBe(2);
    const rejected = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/api/report-definitions/' + pid),
    );
    await compileAndSave(page);
    expect((await rejected).status()).toBe(412);
    await expect(page.getByTestId('draft-conflict')).toBeVisible();
    await page.reload();
    const offer = page.getByTestId('draft-offer');
    await expect(offer).toContainText(/服务器版本已变化|Server revision changed/);
    await expect(page.getByTestId('grid-editor')).toHaveCount(0);
    await offer.getByRole('button', { name: /恢复草稿|Restore draft/ }).click();
    await expect(slot(page, 'A1')).toHaveText('本地二稿');
    await action(page, /^撤销$|^Undo$/).click();
    await expect(slot(page, 'A1')).toHaveText('本地一稿');
    await action(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await expect(action(page, /保存报表|Save report/)).toBeDisabled();
    const download = page.waitForEvent('download');
    await action(page, /导出模板|Export template/).click();
    const copy = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    expect(copy.dsl.layout.cells[0].content.text).toBe('本地一稿');
    const server = (await (await request.get('/api/report-definitions/' + pid)).json()).data;
    expect(server.version).toBe(2);
    expect(server.dsl.layout.cells[0].content.text).toBe('已提交版本');
    await page
      .getByTestId('draft-conflict')
      .screenshot({ path: test.info().outputPath('WS07.png') });
    await page.reload();
    await offer.getByRole('button', { name: /放弃本地草稿|Discard local draft/ }).click();
    await expect(slot(page, 'A1')).toHaveText('已提交版本');
  } finally {
    await other.close();
  }
});

test('WS09 follows a formula dependency in both directions and focuses its source', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '28');
  await enter(page, 'B1', '=A1+14');
  await enter(page, 'C1', '=B1+1');
  await action(page, /重新编译|Recompile/).click();
  const inspector = page.getByTestId('plan-inspector');
  await inspector.locator('summary').click();
  await inspector.getByRole('searchbox').fill('B1');
  const step = inspector.getByTestId('plan-step');
  await expect(step.getByTestId('plan-inputs')).toContainText('A1');
  await step.getByTestId('plan-outputs').getByRole('button', { name: /C1/ }).click();
  await step.getByTestId('plan-inputs').getByRole('button', { name: /B1/ }).click();
  await inspector.screenshot({ path: test.info().outputPath('WS09.png') });
  await step.getByRole('button', { name: /定位来源|Locate source/ }).click();
  await expect(slot(page, 'B1')).toBeFocused();
});

test('WS10 repair a rejected event and compare a full trial with the published reader', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '28');
  await enter(page, 'B1', '=A1+14');
  const panel = page.getByTestId('panel-designer');
  const toggle = panel.locator('summary').first();
  await toggle.click();
  await panel.getByLabel(/启用统一面板|Enable panel/).check();
  await panel.getByRole('button', { name: /添加参数|Add input/ }).click();
  await panel.getByRole('button', { name: /添加规则|Add rule/ }).click();
  const rule = panel.getByTestId('panel-rule');
  const source = rule.getByLabel(/^来源$|^Source$/);
  await source.selectOption('');
  await toggle.click();
  await action(page, /重新编译|Recompile/).click();
  const missing = page.getByRole('alert').filter({ hasText: /事件来源|event source/ });
  await missing.getByRole('button', { name: /事件规则 1|Event rule 1/ }).click();
  await expect(source).toBeFocused();
  await source.selectOption({ index: 1 });
  await rule.getByLabel(/^事件$|^Event$/).selectOption('click');
  const label = rule.getByLabel(/按钮标题|Button label/);
  await label.fill(' ');
  await toggle.click();
  await action(page, /重新编译|Recompile/).click();
  const alert = page.getByRole('alert').filter({ hasText: /按钮的标题|button label/ });
  await alert.getByRole('button', { name: /事件规则 1|Event rule 1/ }).click();
  await expect(label).toBeFocused();
  const focus = page
    .getByTestId('report-workbench')
    .getByRole('button', { name: /专注模式|Focus mode/ });
  await rule.screenshot({ path: test.info().outputPath('WS10-desktop.png') });
  await focus.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await toggle.click();
  await alert.getByRole('button', { name: /事件规则 1|Event rule 1/ }).click();
  await expect(label).toBeFocused();
  await expect(label).toBeInViewport();
  await rule.screenshot({ path: test.info().outputPath('WS10-mobile.png') });
  expect(await rule.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await label.fill('核对明细');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.keyboard.press('Escape');
  await action(page, /重新编译|Recompile/).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByTestId('report-plan')).toBeVisible();
  const trial = await calculateBook(page, /全量重算|Full calculation/);
  const values = trial.preview.instances.map((x: { value: string }) => x.value);
  expect(values).toEqual(['28', '42']);
  await expect(page.getByTestId('trial-panel')).toContainText(/试算往返|Trial round trip/);
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  const publication = page.getByTestId('publication');
  await publication.locator(':scope > summary').click();
  await publication.getByLabel(/可读角色编码|Reader role code/).fill('*');
  await publication.getByRole('button', { name: /发布当前版本|Publish revision/ }).click();
  await publication.getByRole('link', { name: /打开阅读器|Open reader/ }).click();
  await action(page, /核对明细/).click();
  const run = page.getByTestId('report-runtime');
  const preview = run.getByTestId('sealed-preview');
  for (const value of values)
    await expect(preview.getByText(value, { exact: true })).toBeVisible({ timeout: 15000 });
});

test('PG02 a four-page contract keeps the signature pair together and repeats the heading across outputs', async ({
  page,
  request,
  browserName,
}) => {
  await modelGrid(page, await seedModel(request));
  const rows = [
    'ContractTerms',
    'Term01',
    'Term02',
    'Term03',
    'Signatory',
    'Signature',
    'Term06',
    'Term07',
    'Term08',
    'Term09',
    'Term10',
    'Term11',
    'Term12',
    'Term13',
    'Term14',
    'Term15',
  ];
  await copyGridText(page, browserName, rows.join('\n'));
  await slot(page, 'A1').click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(slot(page, 'A16')).toContainText('Term15');
  await slot(page, 'A5').click();
  await page.getByLabel(/与下一行同页|Keep with next row/).check();
  await page.locator('[data-report-tool="print"]').click();
  const bands = page.getByTestId('print-bands');
  await expect(
    bands.getByRole('button', { name: /与下一行同页|Keep with next row/ }),
  ).toHaveAttribute('aria-pressed', 'true');
  await bands.getByRole('button', { name: /\+ 页眉 · 靠左|\+ Header · Left/ }).click();
  const titles = ['Opening', 'Reverse', 'Obverse', 'Closing'];
  for (const [i, rule] of ['first', 'even', 'odd', 'last'].entries()) {
    await bands.getByLabel(/页眉适用页|Header page rule/).selectOption(rule);
    await bands.getByLabel(/页眉1内容|Header1 content/).selectOption('text');
    await bands.getByLabel(/页眉1文本|Header1 text/).fill(titles[i]);
  }
  const panel = page.getByTestId('paper-panel');
  const summary = panel.locator('summary').first();
  await summary.click();
  await panel.getByLabel(/每页数据行|Rows per page/).fill('4');
  await panel.getByLabel(/重复表头行|Header rows/).fill('1');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  await summary.click({ timeout: 30000 });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet');
  const nav = panel.getByRole('navigation', { name: /页面缩略图|Page thumbnails/ });
  await expect(nav.locator('svg')).toHaveCount(4);
  const expected = [rows.slice(1, 4), rows.slice(4, 8), rows.slice(8, 12), rows.slice(12)];
  function check(text: string, i: number) {
    expect(text).toContain(rows[0]);
    for (const [n, title] of titles.entries()) {
      expect(text.includes(title)).toBe(n === i);
      for (const row of expected[n])
        expect(text.includes(row), row + ' on page ' + (i + 1)).toBe(n === i);
    }
  }
  for (const [i, title] of titles.entries()) {
    await nav.getByRole('button', { name: String(i + 1), exact: true }).click();
    await expect(sheet).toContainText(title);
    check(await sheet.innerText(), i);
    if (i === 1) await sheet.screenshot({ path: test.info().outputPath('PG02.png') });
  }
  const { execFileSync } = await import('node:child_process');
  for (const type of ['PDF', 'Excel']) {
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: new RegExp('(下载|Download) ' + type) }).click();
    const file = test.info().outputPath(type === 'PDF' ? 'contract.pdf' : 'contract.xlsx');
    await (await download).saveAs(file);
    if (type === 'Excel') {
      const x = await import('xlsx');
      const book = x.read(readFileSync(file));
      expect(book.SheetNames).toHaveLength(4);
      for (const [i, name] of book.SheetNames.entries()) {
        const data = x.utils.sheet_to_json(book.Sheets[name], { header: 1 });
        expect(data).toEqual([rows[0], ...expected[i]].map((value) => [value]));
        const xml = execFileSync('unzip', ['-p', file, 'xl/worksheets/sheet' + (i + 1) + '.xml'], {
          encoding: 'utf8',
        });
        const font = '&amp;09&amp;"Noto Sans SC,Regular"';
        expect(xml).toContain('<oddHeader>&amp;L' + font + titles[i] + '</oddHeader>');
        expect(xml).toContain('<oddFooter>&amp;R' + font + (i + 1) + '</oddFooter>');
      }
    } else {
      const pages = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' })
        .trim()
        .split('\f');
      expect(pages).toHaveLength(4);
      for (const [i, text] of pages.entries()) {
        check(text, i);
        expect(text.trim().split(/\s+/)).toEqual([
          titles[i],
          rows[0],
          ...expected[i],
          String(i + 1),
        ]);
      }
    }
  }
});

test('PG03 reconcile two-lane payroll slips with signatures and net pay in both flow directions', async ({
  page,
  request,
}) => {
  const code = 'salary' + randomUUID().replaceAll('-', '').slice(0, 10);
  for (let i = 1; i <= 7; i++) {
    const response = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: 'Staff0' + i,
        e2et_order_amount: i * 1000,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      },
    });
    expect(response.ok()).toBeTruthy();
  }
  await modelGrid(page, code);
  const editor = page.getByTestId('grid-editor');
  const panel = page.getByTestId('paper-panel');
  await enter(page, 'A1', 'Payroll');
  await enter(page, 'B1', 'Gross');
  await enter(page, 'C1', 'Net');
  await enter(page, 'A3', 'Acknowledged');
  await editor.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A2'));
  await editor.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'B2'));
  await editor.getByLabel(/数据展示|Display/).selectOption('sum');
  await enter(page, 'C2', '=B2-50');
  await action(page, /独立区域与分栏|Regions and lanes/).click();
  await editor.getByLabel(/栏数|Lanes/).selectOption('2');
  await panel.locator('summary').first().click();
  await panel.getByLabel(/每页数据行|Rows per page/).fill('5');
  await panel.getByLabel(/重复表头行|Header rows/).fill('1');
  const order: string[][] = [];
  for (const flow of ['down', 'across']) {
    await slot(page, 'A2').click();
    await slot(page, 'C3').click({ modifiers: ['Shift'] });
    await editor.getByLabel(/排列顺序|Flow/).selectOption(flow);
    await action(page, /应用独立区域|Apply regions/).click();
    await expect(editor.getByTestId('sheet-tools')).toContainText('A2–C3');
    await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
    await panel.getByLabel(/连续|Continuous/).check();
    const sheets = panel.getByTestId('paper-sheet');
    await expect(sheets).toHaveCount(2);
    const file = async (type: string, ext: string) => {
      const pending = page.waitForEvent('download');
      await panel.getByRole('button', { name: new RegExp('(下载|Download) ' + type) }).click();
      const path = test.info().outputPath('payroll-' + flow + '.' + ext);
      await (await pending).saveAs(path);
      return path;
    };
    const { execFileSync } = await import('node:child_process');
    const pages = execFileSync('pdftotext', ['-layout', await file('PDF', 'pdf'), '-'], {
      encoding: 'utf8',
    })
      .trim()
      .split('\f');
    expect(pages).toHaveLength(2);
    const x = await import('xlsx');
    const book = x.read(readFileSync(await file('Excel', 'xlsx')));
    expect(book.SheetNames).toHaveLength(2);
    const names: string[] = [];
    for (const [i, name] of book.SheetNames.entries()) {
      const sheet = book.Sheets[name];
      const text = await sheets.nth(i).innerText();
      const count = i === 0 ? 4 : 3;
      for (const data of [text, pages[i]]) {
        expect(data).toContain('Payroll');
        expect(data.match(/Acknowledged/g)).toHaveLength(count);
        expect(data.match(/Staff0\d/g)).toHaveLength(count);
      }
      const people: string[] = [];
      for (const row of [2, 4])
        for (const col of ['A', 'D']) {
          const employee = sheet[col + row]?.v;
          if (!employee) continue;
          const gross = Number(employee.slice(-1)) * 1000;
          expect(sheet[(col === 'A' ? 'B' : 'E') + row].v).toBe(gross);
          expect(sheet[(col === 'A' ? 'C' : 'F') + row].v).toBe(gross - 50);
          expect(sheet[col + (row + 1)].v).toBe('Acknowledged');
          for (const data of [text, pages[i]]) {
            expect(data).toContain(employee);
            expect(data).toContain(String(gross - 50));
          }
          people.push(employee);
        }
      expect(people).toHaveLength(count);
      names.push(...people);
      await sheets.nth(i).screenshot({ path: test.info().outputPath('PG03-' + flow + i + '.png') });
    }
    expect([...names].sort()).toEqual(Array.from({ length: 7 }, (_, i) => 'Staff0' + (i + 1)));
    order.push(names);
  }
  expect(order[1].slice(0, 4)).toEqual([order[0][0], order[0][2], order[0][1], order[0][3]]);
});

test('PG04 isolate calibration profiles and printed batches by stock and orientation', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', 'Purchase');
  const panel = page.getByTestId('paper-panel');
  const form = panel.getByTestId('imprint');
  await panel.locator('summary').first().click();
  await form.getByRole('button', { name: /套打与校准|Form printing/ }).click();
  await action(page, /启用套打|Enable form printing/).click();
  await action(page, /放置字段|Place field/).click();
  const horizontal = form.getByLabel(/水平校准|Horizontal offset/);
  const vertical = form.getByLabel(/垂直校准|Vertical offset/);
  const stock = panel.getByRole('combobox', { name: /纸型|Paper/ });
  const orientation = panel
    .locator('select')
    .filter({ has: page.locator('option[value="portrait"]') });
  const profile = async (name: string, x: string, y: string) => {
    await horizontal.fill(x);
    await horizontal.blur();
    await vertical.fill(y);
    await vertical.blur();
    await form.getByLabel(/本机校准方案|Local calibration/).fill(name);
    await form.getByRole('button', { name: /保存校准|Save calibration/ }).click();
  };
  const verify = async (x: string, y: string) => {
    await expect(horizontal).toHaveValue(x);
    await expect(vertical).toHaveValue(y);
  };
  const preview = panel.getByRole('button', { name: /分页预览|Paper preview/ });
  const queue = panel.getByRole('button', { name: /加入打印队列|Queue for print/ });
  const place = async () => {
    await preview.click();
    await expect(panel.getByTestId('paper-sheet')).toContainText('Purchase');
    await expect(queue).toContainText('0/12');
    await queue.click();
    await expect(queue).toContainText('1/12');
  };
  await profile('PurchaseA4', '1.2', '0.5');
  await place();
  await stock.selectOption('A5');
  await verify('0', '0');
  await expect(form.getByText(/PurchaseA4/)).toHaveCount(0);
  await profile('ReceiptA5', '2.3', '1.5');
  await place();
  await orientation.selectOption('portrait');
  await verify('0', '0');
  await expect(form.getByText(/ReceiptA5/)).toHaveCount(0);
  await profile('DispatchA5', '0.2', '0.7');
  await orientation.selectOption('landscape');
  await verify('0', '0');
  await form.getByRole('button', { name: /ReceiptA5 ·/ }).click();
  await verify('2.3', '1.5');
  await stock.selectOption('custom');
  await verify('0', '0');
  await expect(form.getByText(/PurchaseA4/)).toHaveCount(0);
  await stock.selectOption('A4');
  await form.getByRole('button', { name: /PurchaseA4 ·/ }).click();
  await verify('1.2', '0.5');
  await place();
  await panel
    .locator('summary')
    .filter({ hasText: /批量输出|Batch output/ })
    .click();
  const payload = page.waitForRequest((r) => r.url().endsWith('/paper/batch'));
  const pending = page.waitForEvent('download');
  await panel.getByRole('button', { name: /下载合订本|Download combined file/ }).click();
  const items = (await payload).postDataJSON();
  expect(items).toHaveLength(1);
  const path = test.info().outputPath('purchase.pdf');
  await (await pending).saveAs(path);
  const { execFileSync } = await import('node:child_process');
  const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
  expect(info).toMatch(/Pages:\s+1\b/);
  expect(info).toMatch(/Page size:.*A4/);
  expect(execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' })).toContain('Purchase');
});

test('PG05 reconcile a signed balance sheet across preview, PDF and Excel print areas', async ({
  page,
  request,
}) => {
  const code = 'balance' + randomUUID().replaceAll('-', '').slice(0, 10);
  const cents = new Map([
    ['Cash', 12535],
    ['Receivables', 7015],
    ['Inventory', 30050],
    ['Payables', -8365],
    ['Debt', -20010],
    ['Equity', -21225],
  ]);
  for (const [account, value] of cents) {
    const res = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: account,
        e2et_order_desc: value < 0 ? 'Credit' : 'Debit',
        e2et_order_amount: Math.abs(value) / 100,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      },
    });
    expect((await res.json()).data).toBeTruthy();
  }
  await modelGrid(page, code, false, false, true, true);
  const editor = page.getByTestId('grid-editor');
  await enter(page, 'A1', '资产负债表');
  await enter(page, 'B1', '原值');
  await enter(page, 'C1', '借正贷负');
  await enter(page, 'D1', '方向');
  await slot(page, 'A3').click();
  for (let i = 0; i < 14; i++) await editor.getByLabel(/行操作|Row actions/).selectOption('delete');
  await editor.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A2'));
  await editor.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'B2'));
  await editor.getByLabel(/数据展示|Display/).selectOption('sum');
  await editor.locator('[data-binding="field:e2et_order_desc"]').dragTo(slot(page, 'D2'));
  await enter(page, 'C2', '=B2-2*SUMIFS(B2,D2,"Credit")');
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByLabel(/每页数据行|Rows per page/).fill('2');
  await panel.getByLabel(/重复表头行|Header rows/).fill('1');
  await panel.getByLabel(/页内合计|Page subtotal/).selectOption({ label: 'C2' });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await panel.getByLabel(/连续|Continuous/).check();
  const sheets = panel.getByTestId('paper-sheet');
  await expect(sheets).toHaveCount(3);
  const { execFileSync } = await import('node:child_process');
  const file = async (type: string, ext: string) => {
    const pending = page.waitForEvent('download');
    await panel.getByRole('button', { name: new RegExp('(下载|Download) ' + type) }).click();
    const path = test.info().outputPath('balance.' + ext);
    await (await pending).saveAs(path);
    return path;
  };
  const pdf = await file('PDF', 'pdf');
  const pages = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' })
    .trim()
    .split('\f');
  expect(pages).toHaveLength(3);
  const fonts = execFileSync('pdffonts', [pdf], { encoding: 'utf8' }).trim().split('\n').slice(2);
  expect(fonts.length).toBeGreaterThan(0);
  for (const font of fonts) expect(font).toMatch(/yes\s+(?:yes|no)\s+yes\s+\d+\s+\d+$/);
  const x = await import('xlsx');
  const book = x.read(readFileSync(await file('Excel', 'xlsx')));
  expect(book.SheetNames).toHaveLength(3);
  const areas = book.Workbook?.Names?.filter((n) => n.Name.endsWith('Print_Area'));
  expect(areas).toHaveLength(3);
  const seen: string[] = [];
  let previous = 0;
  for (const [i, name] of book.SheetNames.entries()) {
    const sheet = book.Sheets[name];
    const screen = await sheets.nth(i).innerText();
    expect(areas?.find((n) => n.Sheet === i)?.Ref).toContain('$A$1:$J$4');
    expect(sheet.A1.v).toBe('资产负债表');
    let subtotal = 0;
    for (const row of [2, 3]) {
      const account = sheet['A' + row].v;
      const amount = cents.get(account);
      expect(amount).toBeDefined();
      expect(sheet['B' + row].v).toBe(Math.abs(amount!) / 100);
      expect(sheet['C' + row].v).toBe(amount! / 100);
      expect(sheet['D' + row].v).toBe(amount! < 0 ? 'Credit' : 'Debit');
      for (const text of [screen, pages[i]]) expect(text).toContain(account);
      subtotal += amount!;
      seen.push(account);
    }
    for (const text of [screen, pages[i], sheet.A4.v]) {
      const totals = text.match(/承前\s*(-?[\d.]+)\s*本页\s*(-?[\d.]+)\s*累计\s*(-?[\d.]+)/);
      expect(totals?.slice(1).map(Number)).toEqual([
        previous / 100,
        subtotal / 100,
        (previous + subtotal) / 100,
      ]);
    }
    await sheets.nth(i).screenshot({ path: test.info().outputPath('PG05-' + i + '.png') });
    previous += subtotal;
  }
  expect(seen.sort()).toEqual([...cents.keys()].sort());
  expect(previous).toBe(0);
});

test('PV05 keyboard model setup through published charts, private pivot and a fresh run', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 1600 });
  const code = await seedModel(request);
  await setupByKeyboard(page, code, false);
  const editor = page.getByTestId('grid-editor');
  for (const [field, position] of [
    ['remark', 'A1'],
    ['amount', 'B1'],
  ]) {
    await editor
      .locator('[data-binding="field:e2et_order_' + field + '"]')
      .dragTo(slot(page, position));
    await expect(slot(page, position)).toHaveAttribute('aria-selected', 'true');
  }
  const setup = page.getByTestId('chart-designer');
  await setup.locator('summary').click();
  await setup.getByRole('button', { name: /新增图表|Add chart/ }).click();
  await setup.getByLabel(/图表标题|Chart title/).fill('区域金额');
  await setup.getByLabel(/钻取维度 1|Dimension 1/).selectOption('e2et_order_remark');
  await setup.getByLabel(/数值字段|Value field/).selectOption('e2et_order_amount');
  await setup.getByRole('button', { name: /复制图表|Duplicate chart/ }).click();
  await setup.getByLabel(/图表标题|Chart title/).fill('订单笔数');
  await setup.getByLabel(/聚合方式|Aggregation/).selectOption('count');
  await setup.locator('summary').click();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  const publication = page.getByTestId('publication');
  await publication.locator(':scope > summary').click();
  await publication.getByLabel(/可读角色编码|Reader role code/).fill('*');
  await publication.getByRole('button', { name: /发布当前版本|Publish revision/ }).click();
  await publication.getByRole('link', { name: /打开阅读器|Open reader/ }).click();
  const runtime = page.getByTestId('report-runtime'),
    pivot = page.getByTestId('pivot');
  const open = async () => {
    await runtime.locator(':scope > summary').click();
    const response = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/report-runs'),
    );
    await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
    const job = (await (await response).json()).data;
    expect(job.state).toBe('SUCCEEDED');
    await pivot.locator('summary').click({ timeout: 18000 });
    return job.runId as string;
  };
  const first = await open();
  await pivot
    .getByRole('button', { name: '订单笔数', exact: true })
    .dragTo(pivot.locator('[data-drop="compare"]'));
  const ratio = pivot
    .getByTestId('pivot-add')
    .locator('option')
    .filter({ hasText: /区域金额.*÷ 订单笔数/ });
  await expect(ratio).toHaveCount(1);
  await pivot.getByTestId('pivot-add').selectOption({ label: (await ratio.textContent())! });
  const verify = async (amount: number, count: number) => {
    await expect(pivot.getByTestId('pivot-total')).toHaveText(String(amount));
    await expect(pivot.getByTestId('comparison-total')).toHaveText([
      String(count),
      String(amount / count),
    ]);
  };
  await verify(325 + 285, 2);
  await pivot.getByLabel(/透视方案名|View name/).fill(code);
  await pivot.getByRole('button', { name: /保存透视|Save pivot/ }).click();
  const view = pivot.getByRole('button', { name: code, exact: true });
  await expect(view).toBeVisible();
  // Reopening a saved view must recompute totals from current data.
  const extra = await request.post('/api/dynamic/e2et_order/create', {
    data: {
      e2et_order_title: code,
      e2et_order_remark: 'South',
      e2et_order_desc: '合计',
      e2et_order_amount: 290,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    },
  });
  expect(extra.ok()).toBeTruthy();
  expect((await extra.json()).data).toBeTruthy();
  await page.reload();
  const second = await open();
  expect(second).not.toBe(first);
  await pivot.getByRole('button', { name: /读取方案|Load views/ }).click();
  await view.click();
  await verify(325 + 285 + 290, 3);
  await pivot.screenshot({ path: test.info().outputPath('PV05.png') });
  await pivot.getByTestId('pivot-grid').getByRole('button', { name: 'East', exact: true }).click();
  await expect(pivot.getByTestId('pivot-total')).toHaveText('325');
  await expect(pivot.getByTestId('comparison-total')).toHaveText(['1', '325']);
  await pivot.getByRole('button', { name: /删除方案|Delete view/ }).click();
  await expect(view).toHaveCount(0);
});

test('WS11 repair nested condition and action operands in order', async ({ page, request }) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '42');
  const panel = page.getByTestId('panel-designer');
  const toggle = panel.locator('summary').first();
  await toggle.click();
  await panel.getByLabel(/启用统一面板|Enable panel/).check();
  await panel.getByRole('button', { name: /添加参数|Add input/ }).click();
  await panel.getByRole('button', { name: /添加规则|Add rule/ }).click();
  const rule = panel.getByTestId('panel-rule');
  await rule.getByRole('button', { name: /添加条件|Add condition/ }).click();
  await rule.getByRole('button', { name: /添加动作|Add action/ }).click();
  await rule
    .getByLabel(/^动作$|^Action$/)
    .nth(1)
    .selectOption('set');
  const transforms = rule.getByLabel(/^函数$|^Transform$/);
  await transforms.nth(0).selectOption('add');
  await transforms.nth(1).selectOption('multiply');
  await transforms.nth(2).selectOption('add');
  const operands = rule.getByLabel(/^运算数$|^Operand$/);
  await operands.nth(1).fill('bad');
  await operands.nth(2).fill('1.2.3');
  for (const [index, label] of [
    [1, /条件 1|Condition 1/],
    [2, /动作 2|Action 2/],
  ] as const) {
    await toggle.click();
    await action(page, /重新编译|Recompile/).click();
    const alert = page.getByRole('alert').filter({ hasText: /有效数字|Enter a number/ });
    await alert.getByRole('button', { name: label }).click();
    await expect(operands.nth(index)).toBeFocused();
    await expect(operands.nth(index)).toBeInViewport();
    await operands.nth(index).fill(index === 1 ? '2' : '-0.5');
  }
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
});

test('PP12 calculate conditional tax, trace dependencies and reject an over-budget total', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '税额试算');
  const setup = page.getByTestId('panel-designer');
  await setup.locator('summary').first().click();
  await setup.getByLabel(/启用统一面板|Enable panel/).check();
  for (const label of ['计税金额', '税额上限', '应付税额']) {
    await setup.getByLabel(/参数类型|Input type/).selectOption('number');
    await setup.getByRole('button', { name: /添加参数|Add input/ }).click();
    await setup.getByLabel(/控件标题|Control label/).fill(label);
  }
  const formula = setup.getByLabel('默认值公式', { exact: true });
  await setup.getByRole('button', { name: '插入 计税金额' }).click();
  const ref = await formula.inputValue();
  expect(ref).toContain('计税金额');
  await formula.fill('ROUND(MUL(' + ref + ',0.13),2)');
  const pick = async (name: string, label: string) =>
    setup.getByLabel(name, { exact: true }).selectOption({ label });
  await pick('校验通过条件', '应付税额');
  await pick('校验通过条件运算符', '小于等于');
  await pick('校验通过条件比较来源', '税额上限');
  await setup.getByLabel('校验提示', { exact: true }).fill('税额超出本期上限');
  await pick('禁用条件', '计税金额');
  await setup.getByRole('button', { name: '禁用条件添加条件' }).click();
  await setup.getByRole('button', { name: '添加条件组', exact: true }).click();
  const nested = setup.getByRole('group', { name: '禁用条件 3', exact: true });
  await nested.getByRole('button', { name: '添加条件组', exact: true }).click();
  await pick('禁用条件 3 2匹配方式', '均不满足');
  await setup.screenshot({ path: test.info().outputPath('PP12-rules.png') });
  await setup.locator('summary').first().click();
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await page.reload();
  const panel = page.getByTestId('global-panel').first();
  const field = (label: string) => panel.getByLabel(label, { exact: true });
  await field('税额上限').fill('12');
  await field('计税金额').fill('100.5');
  await expect(field('应付税额')).toHaveValue('13.07');
  await expect(field('应付税额')).toBeDisabled();
  await expect(panel.getByText('税额超出本期上限')).toBeVisible();
  const calculate = action(page, /全量重算|Full calculation/);
  await expect(calculate).toBeDisabled();
  const debug = panel.getByTestId('parameter-debug');
  await debug.locator('summary').click();
  await expect(debug).toContainText('重算');
  await expect(debug).toContainText('校验失败');
  await debug.screenshot({ path: test.info().outputPath('PP12-debug.png') });
  await field('税额上限').fill('14');
  await expect(calculate).toBeEnabled();
  await expect(debug).not.toContainText('重算');
  const sent = page.waitForRequest(
    (r) => r.url().endsWith('/report-definitions/calculate') && r.method() === 'POST',
  );
  await calculateBook(page, /全量重算|Full calculation/);
  const req = await sent,
    data = req.postDataJSON();
  const key = (value: string) =>
    Object.keys(data.parameters).find((k) => data.parameters[k] === value)!;
  const cap = key('14'),
    tax = key('13.07');
  expect(cap && tax).toBeTruthy();
  data.parameters[cap] = '12';
  expect(JSON.stringify(await (await page.request.post(req.url(), { data })).json())).toContain(
    'PARAMETER_VALIDATION',
  );
  data.parameters[tax] = '0';
  expect(JSON.stringify(await (await page.request.post(req.url(), { data })).json())).toContain(
    'PARAMETER_READ_ONLY',
  );
});

for (const block of [false, true]) {
  test(`WS12 ${block ? 'Block' : 'CellGrid'} bind a resource, edit the selection and preview real draft data without saving`, async ({
    page,
    request,
  }) => {
    const code = await seedModel(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await modelGrid(page, code, false, block);
    const first = block ? page.locator('button[id^="block-source-"]').first() : slot(page, 'A1');
    await expect(first).toBeInViewport({ ratio: 1 });
    if (!block) await expect(slot(page, 'A10')).toBeInViewport({ ratio: 1 });
    await first.click();
    await expect(first).toHaveAttribute(block ? 'aria-pressed' : 'aria-selected', 'true');
    await expect(page.getByTestId('report-properties').locator('h3')).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(block ? 'UX04.png' : 'UX05.png') });
    const model = page.getByTestId('data-model');
    await model.locator('summary').first().click();
    const source = model.locator('[data-dataset-selector]');
    await expect(source).toHaveValue('main');
    await expect(source.locator('option:checked')).toHaveText(
      /数据集 1 · 业务模型|Dataset 1 · Model/,
    );
    await expect(source.locator('option:checked')).not.toContainText('main');
    await model.locator('summary').first().click();
    const tools = page.getByTestId('studio-tools');
    const selected = tools.locator('[data-studio="canvas"]');
    const press = (key: string) => page.keyboard.press(key);
    if (!block) await slot(page, 'B2').click();
    await press('Alt+F1');
    const resources = tools.getByTestId('studio-resources');
    const search = resources.getByRole('searchbox');
    await expect(search).toBeFocused();
    await search.fill('absent_' + code);
    await expect(resources.getByRole('button')).toHaveCount(0);
    await search.fill('');
    await expect(resources).not.toContainText('e2et_order');
    const field = resources.locator('[data-resource$=":e2et_order_remark"]');
    await expect(field).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('WS12-resources.png') });
    await field.click();
    if (block) {
      await expect(page.getByTestId('canvas-table')).toHaveCount(2);
      await expect(
        page
          .getByTestId('report-properties')
          .getByLabel(/^绑定数据集$|^Dataset$/)
          .locator('option:checked'),
      ).toHaveText(/数据集 1 · 业务模型|Dataset 1 · Model/);
      await tools.getByRole('button', { name: /创建副本|Duplicate block/ }).click();
      await expect(page.getByTestId('canvas-table')).toHaveCount(3);
      await press('Alt+F2');
      await press('Alt+ArrowUp');
      await expect(page.getByTestId('canvas-table').first()).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    } else {
      await expect(selected).toContainText('B2');
      await expect(slot(page, 'B2')).not.toBeEmpty();
      await tools.getByRole('button', { name: /选区加粗|Bold selection/ }).click();
      await expect(tools.getByRole('button', { name: /选区加粗|Bold selection/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
    await tools.getByRole('button', { name: /^撤销$|^Undo$/ }).click();
    await tools.getByRole('button', { name: /^重做$|^Redo$/ }).click();
    await press('Alt+F3');
    await expect(page.getByTestId('report-properties').locator(':focus')).toHaveCount(1);
    const before = await selected.innerText();
    const preview = page.getByTestId('studio-preview');
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/api/report-definitions/paper') && r.request().method() === 'POST',
    );
    if (block) await tools.getByRole('button', { name: /预览草稿|Preview draft/ }).click();
    else await press('Shift+F5');
    const result = await response;
    expect(result.ok()).toBeTruthy();
    await expect(preview.getByTestId('paper-sheet')).toContainText('East', { timeout: 15000 });
    await expect(preview.getByTestId('paper-sheet')).toContainText('West');
    await preview.getByRole('combobox', { name: /预览比例|Preview scale/ }).selectOption('65');
    await page.screenshot({ path: test.info().outputPath('WS12-preview.png') });
    await press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(selected).toHaveText(before);
    await expect(block ? page.getByTestId('canvas-table').first() : slot(page, 'B2')).toBeFocused();
    await expect(page.getByTestId('publication')).toHaveCount(0);
  });
}

test('WS13 author a chart and event, filter the draft and run the saved revision', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  const tools = page.getByTestId('studio-tools');
  const tree = tools.getByTestId('studio-resources');
  const open = () => tools.locator('[data-studio="tree"]').click();
  await open();
  await tree.locator('[data-resource="field:e2et_order_remark"]').dragTo(slot(page, 'D3'));
  await expect(slot(page, 'D3')).not.toBeEmpty();
  const panel = page.getByTestId('panel-designer');
  await panel.locator('summary').first().click();
  await panel.getByLabel(/启用统一面板|Enable panel/).check();
  await panel.getByRole('button', { name: /添加参数|Add input/ }).click();
  await panel.getByLabel(/控件标题|Control label/).fill('销售区域');
  await panel.getByLabel(/控件样式|Widget/).selectOption('chips');
  await panel.getByLabel(/候选值|Choices/).fill('East,West');
  await panel.getByLabel(/数据集 1|Dataset 1/).selectOption('e2et_order_remark');
  await panel.getByRole('button', { name: /添加规则|Add rule/ }).click();
  const rule = panel.getByTestId('panel-rule');
  await rule.getByLabel(/规则名称|Rule name/).fill('点选区域');
  await rule.getByLabel(/^事件$|^Event$/).selectOption('pick');
  await rule.getByLabel(/^来源$|^Source$/).selectOption({ label: 'D3' });
  await rule.getByLabel(/^动作$|^Action$/).selectOption('set');
  await panel.locator('summary').first().click();
  await open();
  await tree.getByRole('button', { name: /点选区域/ }).click();
  await expect(rule.locator(':focus')).toHaveCount(1);
  const chart = page.getByTestId('chart-designer');
  await chart.locator('summary').first().click();
  await chart.getByRole('button', { name: /新增图表|Add chart/ }).click();
  await chart.getByLabel(/图表标题|Chart title/).fill('区域收入分析');
  await chart.getByLabel(/钻取维度 1|Dimension 1/).selectOption('e2et_order_remark');
  await chart.getByLabel(/数值字段|Value field/).selectOption('e2et_order_amount');
  await chart.locator('summary').first().click();
  await open();
  await tree.getByRole('button', { name: /区域收入分析/ }).click();
  await expect(chart.getByTestId('report-chart')).toBeFocused();
  await page.keyboard.press('Shift+F5');
  const preview = page.getByTestId('studio-preview');
  const paper = preview.getByTestId('paper-sheet');
  await expect(paper).toContainText('West');
  await paper.locator('[data-panel-pick]').filter({ hasText: 'East' }).first().click();
  await expect(
    preview.getByTestId('global-panel').getByRole('button', { name: 'East', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(paper).toContainText('East');
  await expect(paper).not.toContainText('West');
  await page.screenshot({ path: test.info().outputPath('WS13-filter.png') });
  await page.keyboard.press('Shift+F5');
  await tools.getByRole('button', { name: /校验设计|Validate design/ }).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await tools.getByRole('button', { name: /提交设计|Commit design/ }).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  await expect(page.getByTestId('publication')).toBeVisible();
  await tools.getByRole('button', { name: /预览草稿|Preview draft/ }).click();
  await expect(paper).toContainText('East');
  await preview.getByRole('button', { name: /转到已保存版本运行|Open saved runtime/ }).click();
  const runtime = page.getByTestId('report-runtime');
  await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  await expect(runtime.getByTestId('native-chart')).toContainText('区域收入分析', {
    timeout: 20000,
  });
  await expect(runtime.getByTestId('paper-sheet')).toContainText('West');
});

test('WS14 close an offline Block tab and recover the full timeline on device', async ({
  browserName,
  context,
  request,
}) => {
  const code = await seedModel(request);
  // Playwright WebKit needs a live client to deliver the online transition
  // to the service worker. The editor still closes offline on every browser.
  if (browserName === 'webkit') {
    const workspace = await context.newPage();
    await workspace.goto('/report-designer');
    await action(workspace, /导入报表模板|Import report template/).waitFor({ timeout: 45000 });
  }
  const tab = await context.newPage();
  await modelGrid(tab, code, false, true);
  const editor = tab.getByTestId('block-editor');
  await context.setOffline(true);
  try {
    await editor.getByTestId('add-groupedTable').click();
    await editor.getByLabel(/区块标题|Block title/).fill('离线月度合计');
    await editor.getByTestId('add-cards').click();
    await expect(tab.getByTestId('draft-status')).toContainText(/离线|Offline/);
    await expect(tab.getByTestId('autosave-time')).toContainText(/本机自动保存|Saved on device/);
    await expect(tab.getByTestId('draft-status')).toContainText(/已在本标签页备份|Backed up/);
    await tab.close();
  } finally {
    await context.setOffline(false);
  }
  const page = await context.newPage();
  await page.goto('/report-designer');
  await action(page, /导入报表模板|Import report template/).click({ timeout: 45000 });
  await page.getByTestId('open-revisions').click();
  const desk = page.getByTestId('revision-desk');
  await desk
    .getByRole('button', { name: /区域销售核算.*Block/ })
    .first()
    .click();
  await desk.getByRole('button', { name: /恢复此副本|Recover copy/ }).click();
  await expect(page.getByLabel(/报表编码|Report code/)).toHaveValue(code);
  await expect(page.getByTestId('canvas-groupedTable')).toContainText('离线月度合计');
  await expect(page.getByTestId('canvas-cards')).toHaveCount(1);
  await page.getByTestId('open-revisions').click();
  await desk.locator('[data-step="-1"]').click();
  await expect(desk.getByTestId('revision-diff')).toContainText(/区块|Block/);
  await desk.screenshot({ path: test.info().outputPath('WS14-timeline.png') });
  await desk.getByRole('button', { name: /跳到此状态|Jump to state/ }).click();
  await expect(page.getByTestId('canvas-cards')).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(page.getByTestId('canvas-cards')).toHaveCount(1);
});

test('WS15 compare concurrent revisions, inspect a snapshot and save the losing draft separately', async ({
  page,
  context,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code);
  await enter(page, 'A1', '原始月报');
  async function save(p: Page) {
    await action(p, /重新编译|Recompile/).click();
    await expect(p.getByTestId('report-plan')).toBeVisible();
    await action(p, /保存报表|Save report/).click();
  }
  await save(page);
  await page.waitForURL(/report-designer\/[^/]+$/);
  const original = page.url(),
    pid = original.split('/').pop()!;
  await expect(slot(page, 'A1')).toHaveText('原始月报');
  const other = await context.newPage();
  try {
    await other.goto(original);
    await expect(slot(other, 'A1')).toHaveText('原始月报');
    await enter(page, 'A1', '本机月报');
    await expect(other.getByTestId('parallel-edit')).toBeVisible();
    await enter(other, 'A1', '总部修订');
    await save(other);
    await expect(page.getByTestId('new-revision')).toContainText('2', { timeout: 15000 });
    await page.getByTestId('open-revisions').click();
    const desk = page.getByTestId('revision-desk'),
      diff = desk.getByTestId('revision-diff');
    await expect(diff).toContainText('总部修订');
    await expect(diff).toContainText('本机月报');
    await expect(desk.locator('[data-version-item]')).toHaveCount(2);
    await desk.screenshot({ path: test.info().outputPath('WS15-compare.png') });
    await desk.getByRole('button', { name: /历史版本 1|Version 1/ }).click();
    await expect(diff).toContainText('原始月报');
    await desk.getByRole('button', { name: /设为对比基准|Pin for comparison/ }).click();
    await expect(diff).toContainText('总部修订');
    await expect(diff).toContainText('原始月报');
    await expect(diff).not.toContainText('本机月报');
    await desk.getByRole('button', { name: /与当前稿对比|Compare with draft/ }).click();
    await desk.getByRole('button', { name: /历史版本 1|Version 1/ }).click();
    await desk.getByRole('button', { name: /作为草稿载入|Load as draft/ }).click();
    await expect(slot(page, 'A1')).toHaveText('原始月报');
    await action(page, /^撤销$|^Undo$/).click();
    await expect(slot(page, 'A1')).toHaveText('本机月报');
    await page.getByLabel(/副本编码|Copy code/).fill(code + '_copy');
    await action(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await action(page, /另存为新报表|Save as new report/).click();
    await page.waitForURL(
      (url) => url.href !== original && url.pathname.includes('/report-designer/'),
    );
    const copy = page.url().split('/').pop()!;
    const load = async (key: string) =>
      (await (await request.get('/api/report-definitions/' + key)).json()).data;
    const server = await load(pid);
    expect(server.version).toBe(2);
    expect(server.dsl.layout.cells[0].content.text).toBe('总部修订');
    expect((await load(copy)).dsl.layout.cells[0].content.text).toBe('本机月报');
  } finally {
    await other.close();
  }
});
test('WS16 resume an unfinished formula at its original address after reload', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '28');
  await slot(page, 'B1').click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await bar.fill('=A1+');
  await expect(page.getByTestId('draft-status')).toContainText(/已在本标签页备份|Backed up/);
  await page.reload();
  await action(page, /导入报表模板|Import report template/).click();
  await page
    .getByTestId('draft-offer')
    .getByRole('button', { name: /恢复草稿|Restore draft/ })
    .click();
  await expect(bar).toHaveValue('=A1+');
  await expect(slot(page, 'B1')).toHaveAttribute('aria-selected', 'true');
  await bar.fill('=A1+14');
  await bar.press('Enter');
  await expect(slot(page, 'B1')).toHaveText('42');
});

test('WS17 diagnose an unfinished formula and a broken event, locate and undo a safe repair', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '28');
  await slot(page, 'B1').click();
  const q = page.getByTestId('report-quality'),
    issue = q.getByTestId('quality-issue');
  await q.locator('summary').click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await bar.fill('=A1+');
  await expect(issue).toContainText('B1');
  await expect(issue).toContainText(/字符|Character/);
  await issue.getByRole('button', { name: /定位问题|Locate issue/ }).click();
  await expect(bar).toBeFocused();
  await bar.fill('=A1+14');
  await bar.press('Enter');
  await expect(slot(page, 'B1')).toHaveText('42');
  const panel = page.getByTestId('panel-designer');
  const toggle = panel.locator('summary').first();
  await toggle.click();
  await panel.getByLabel(/启用统一面板|Enable panel/).check();
  await panel.getByRole('button', { name: /添加参数|Add input/ }).click();
  await panel.getByRole('button', { name: /添加规则|Add rule/ }).click();
  const source = panel.getByTestId('panel-rule').getByLabel(/^来源$|^Source$/);
  const original = await source.inputValue();
  expect(original).toBeTruthy();
  await source.selectOption('');
  await toggle.click();
  const broken = issue.filter({ hasText: /来源缺失|Missing event source/ });
  await expect(broken).toHaveCount(1);
  await broken.getByRole('button', { name: /定位问题|Locate issue/ }).click();
  await expect(source).toBeFocused();
  await q.getByRole('searchbox').fill('1');
  await q.screenshot({ path: test.info().outputPath('WS17-desktop.png') });
  await page
    .getByTestId('report-workbench')
    .getByRole('button', { name: /专注模式|Focus mode/ })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await q.screenshot({ path: test.info().outputPath('WS17-mobile.png') });
  await broken.getByRole('button', { name: /定位问题|Locate issue/ }).click();
  await expect(source).toBeFocused();
  expect(await q.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await broken.getByRole('button', { name: /预览修复|Preview fix/ }).click();
  await q.getByTestId('repair-confirm').click({ timeout: 15000 });
  await expect(source).toHaveValue(original);
  await expect(q.getByTestId('quality-status')).toContainText(/检查通过|Checks passed/);
  await action(page, /^撤销$|^Undo$/).click();
  await expect(broken).toBeVisible();
  await action(page, /^重做$|^Redo$/).click();
  await expect(broken).toHaveCount(0);
  await expect(slot(page, 'B1')).toHaveText('42');
});

test('WS18 block release gate rejects a blank heading until repaired, saved and rechecked', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request), false, true);
  const editor = page.getByTestId('block-editor');
  await editor.getByTestId('add-groupedTable').click();
  await editor.getByLabel(/区块标题|Block title/).fill('   ');
  const q = page.getByTestId('report-quality');
  await q.locator('summary').click();
  const bad = q.getByTestId('quality-issue').filter({ hasText: /标题仅含空白|Whitespace-only/ });
  await expect(bad).toBeVisible();
  await bad.getByRole('button', { name: /定位问题|Locate issue/ }).click();
  await expect(editor.getByTestId('canvas-groupedTable')).toBeFocused();
  async function save() {
    await action(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await action(page, /保存报表|Save report/).click();
  }
  await save();
  await page.waitForURL(/report-designer\/[^/]+$/);
  const pid = page.url().split('/').pop()!;
  const pub = page.getByTestId('publication');
  await pub.locator(':scope > summary').click();
  const role = pub.getByLabel(/可读角色编码|Reader role code/);
  await role.fill('*');
  const publish = pub.getByRole('button', { name: /发布当前版本|Publish revision/ });
  await expect(pub.getByTestId('release-quality')).toContainText(/发布受阻|Release blocked/);
  await expect(publish).toBeDisabled();
  const url = '/api/report-publications/' + pid;
  const response = await request.post(url, {
    data: { action: 'PUBLISH', revision: 1, expected: 0, role: '*' },
  });
  expect(response.status()).toBe(422);
  expect((await (await request.get(url)).json()).data).toEqual([]);
  await pub.screenshot({ path: test.info().outputPath('WS18-blocked.png') });
  await q.locator('summary').click();
  await bad.getByRole('button', { name: /预览修复|Preview fix/ }).click();
  await q.getByTestId('repair-confirm').click({ timeout: 15000 });
  await expect(q.getByTestId('quality-status')).toContainText(/检查通过|Checks passed/);
  await save();
  await pub.locator(':scope > summary').click();
  await role.fill('*');
  await expect(publish).toContainText('v2');
  await publish.click();
  await expect(pub.getByRole('link', { name: /打开阅读器|Open reader/ })).toBeVisible();
  const entries = (await (await request.get(url)).json()).data;
  expect(entries).toHaveLength(1);
  expect(entries[0].revision).toBe(2);
});

test('WS19 check a strict division policy across two formulas and recover a valid release', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '42');
  await enter(page, 'B1', '=A1/0');
  await enter(page, 'C1', '=B1+1');
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  const pid = page.url().split('/').pop()!,
    api = '/api/report-definitions/' + pid;
  const { dsl, version } = (await (await request.get(api)).json()).data;
  dsl.policy.divisionByZero = 'error';
  const changed = await request.put(api, { data: { revision: version, title: dsl.title, dsl } });
  expect((await changed.json()).data.version).toBe(2);
  await page.reload();
  const q = page.getByTestId('report-quality');
  await q.locator('summary').click();
  await q.getByLabel(/诊断筛选|Filter diagnostics/).selectOption('formula');
  const issue = q.getByTestId('quality-issue');
  await expect(issue).toHaveCount(1);
  await expect(issue).toContainText('B1');
  await expect(issue).toContainText(/除数为零|zero divisor/);
  await issue.getByRole('button', { name: /定位问题|Locate issue/ }).click();
  await expect(slot(page, 'B1')).toBeFocused();
  const release = await request.post('/api/report-publications/' + pid, {
    data: { action: 'PUBLISH', revision: 2, expected: 0, role: '*' },
  });
  expect(release.status()).toBe(422);
  await enter(page, 'B1', '=A1/2');
  await expect(slot(page, 'C1')).toHaveText('22');
  await expect(issue).toHaveCount(0);
  await expect(q.getByTestId('quality-status')).toContainText(/检查通过|Checks passed/);
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  const pub = page.getByTestId('publication');
  await pub.locator(':scope > summary').click();
  await pub.getByLabel(/可读角色编码|Reader role code/).fill('*');
  await pub.getByRole('button', { name: /发布当前版本|Publish revision/ }).click();
  await expect(pub.getByRole('link', { name: /打开阅读器|Open reader/ })).toBeVisible();
});

const qualityApi = '/api/report-definitions/quality';
for (const block of [false, true])
  test(
    'WS20 ' +
      (block ? 'Block' : 'CellGrid') +
      ' execute an authorized data inspection with a sanitized physical plan',
    async ({ page, request }) => {
      const code = await seedModel(request);
      await modelGrid(page, code, false, block);
      if (!block)
        await page.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A1'));
      const audit = page.getByTestId('audit-panel');
      await audit.locator(':scope > summary').click();
      const result = page.waitForResponse((r) => r.url().endsWith(qualityApi + '/inspect'));
      await audit.getByTestId('run-audit').click();
      const response = await result;
      expect(response.status()).toBe(200);
      const item = (await response.json()).data;
      expect(item.mode).toBe(block ? 'block' : 'cellGrid');
      expect(item.reads[0].rows).toBe(2);
      expect(item.reads[0].plan.length).toBeGreaterThan(0);
      expect(JSON.stringify(item)).not.toContain('e2et_order');
      expect(JSON.stringify(item)).not.toContain(code);
      expect(item.reads[0].plan[0].cost).toBeGreaterThanOrEqual(0);
      await expect(audit.getByTestId('audit-result')).toContainText(/评分|Score/);
      const plan = audit.getByTestId('audit-plan').first();
      await plan.locator('summary').click();
      await expect(plan.getByRole('table')).toContainText(/估算行数|Plan rows/);
      await audit.screenshot({
        path: test.info().outputPath(block ? 'WS20-Block.png' : 'WS20-Grid.png'),
      });
    },
  );

async function saveAuditReport(page: Page) {
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/);
  return page.url().split('/').pop()!;
}
test('WS21 inspect saved reports together and isolate a missing report', async ({
  page,
  request,
}) => {
  const prefix = '巡检' + randomUUID().slice(0, 8);
  const ids = [];
  for (const block of [false, true]) {
    await modelGrid(
      page,
      await seedModel(request),
      false,
      block,
      false,
      false,
      prefix + (block ? '销售' : '明细'),
    );
    if (!block)
      await page.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A1'));
    ids.push(await saveAuditReport(page));
  }
  const audit = page.getByTestId('audit-panel');
  await audit.locator(':scope > summary').click();
  await audit.getByRole('button', { name: /批量巡检|Batch inspection/ }).click();
  await audit.getByLabel(/查找巡检报表|Find reports/).fill(prefix);
  for (const label of ['销售', '明细'])
    await audit.getByRole('checkbox', { name: new RegExp(prefix + label) }).check();
  const result = page.waitForResponse((r) => r.url().endsWith(qualityApi + '/batch'));
  await audit.getByTestId('run-audit').click();
  const data = (await (await result).json()).data;
  expect(data.map((x: { mode: string }) => x.mode).sort()).toEqual(['block', 'cellGrid']);
  for (const row of data) expect(row.reads[0].rows).toBe(2);
  await expect(audit.getByTestId('audit-result')).toHaveCount(2);
  await audit.screenshot({ path: test.info().outputPath('WS21.png') });
  const partial = (
    await (
      await request.post(qualityApi + '/batch', {
        data: { pids: [ids[0], randomUUID()], parameters: {} },
      })
    ).json()
  ).data;
  expect(partial[0].reads[0].rows).toBe(2);
  expect(partial[1].failure).toBe('UNAVAILABLE');
});
test('WS22 version tenant checks and enforce a blocking rule in the runtime', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await page.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A1'));
  const pid = await saveAuditReport(page);
  const api = qualityApi + '/rules';
  const { editable, policy } = (await (await request.get(api)).json()).data;
  if (process.env.REPORT_QUALITY_EDITION)
    expect(editable).toBe(process.env.REPORT_QUALITY_EDITION === 'enterprise');
  const audit = page.getByTestId('audit-panel');
  await audit.locator(':scope > summary').click();
  await audit.getByRole('button', { name: /检查规则|Check rules/ }).click();
  const add = audit.getByRole('button', { name: /添加检查规则|Add quality rule/ });
  if (!editable) {
    await expect(add).toHaveCount(0);
    expect((await request.put(api, { data: policy })).status()).toBe(403);
    return;
  }
  await add.click();
  const rule = audit.getByTestId('quality-rule').last();
  const title = '至少三行' + randomUUID().slice(0, 6);
  await rule.getByLabel(/规则名称|Rule name/).fill(title);
  await rule.getByLabel(/检查指标|Metric/).selectOption('ROWS');
  await rule.getByLabel(/比较|Compare/).selectOption('BELOW');
  await rule.getByLabel(/阈值|Threshold/).fill('3');
  await rule.getByLabel(/扣分|Deduction/).fill('30');
  await rule.getByLabel(/阻断运行|Block runs/).check();
  const run = async (state: string) => {
    const res = await request.post('/api/report-runs', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { pid, revision: 1, parameters: {} },
    });
    const view = (await res.json()).data;
    expect(view.runId).toBeTruthy();
    const read = async () =>
      (await (await request.get('/api/report-runs/' + view.runId)).json()).data;
    await expect.poll(async () => (await read()).state, { timeout: 35000 }).toBe(state);
    return read();
  };
  try {
    const saved = page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'PUT',
    );
    await audit.getByRole('button', { name: /保存检查规则|Save quality rules/ }).click();
    expect((await saved).status()).toBe(200);
    expect((await request.put(api, { data: policy })).status()).toBe(409);
    await audit.getByRole('button', { name: /当前稿|Draft/ }).click();
    await audit.getByTestId('run-audit').click();
    const result = audit.getByTestId('audit-result');
    await expect(result).toContainText(title);
    await expect(result).toContainText(/阻断运行|Run blocked/);
    await audit.screenshot({ path: test.info().outputPath('WS22.png') });
    expect((await run('FAILED')).error).toBe('DATA_QUALITY');
  } finally {
    const current = (await (await request.get(api)).json()).data.policy;
    if (current.revision === policy.revision + 1 && current.rules.at(-1)?.name === title)
      expect(
        (
          await request.put(api, { data: { revision: current.revision, rules: policy.rules } })
        ).status(),
      ).toBe(200);
  }
  await run('SUCCEEDED');
});
test('WS23 preview and undo a guarded division repair', async ({ page, request }) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '42');
  await enter(page, 'B1', '0');
  await enter(page, 'C1', '=A1/B1');
  const api = '/api/report-definitions/' + (await saveAuditReport(page));
  const { dsl, version } = (await (await request.get(api)).json()).data;
  dsl.policy.divisionByZero = 'error';
  expect(
    (await request.put(api, { data: { revision: version, title: dsl.title, dsl } })).ok(),
  ).toBeTruthy();
  await page.reload();
  const q = page.getByTestId('report-quality');
  await q.locator('summary').click();
  const fix = q.getByRole('button', { name: /分母为零时返回 0|Return zero for zero divisor/ });
  await expect(fix).toContainText(/IF/i);
  await q.screenshot({ path: test.info().outputPath('WS23.png') });
  await fix.click();
  const delta = q.getByTestId('repair-difference');
  await expect(delta).toContainText('#DIV/0!', { timeout: 20000 });
  await expect(delta.locator('[data-kind="cell"] td')).toHaveText([/C1.*B1/, '#DIV/0!', '0', '—']);
  await delta.screenshot({ path: test.info().outputPath('checked-division.png') });
  await q.getByTestId('repair-confirm').click({ timeout: 15000 });
  await expect(q.getByTestId('repair-restored').locator('[data-kind="cell"] td').last()).toHaveText(
    '0',
  );
  await expect(fix).toHaveCount(0);
  await action(page, /^撤销$|^Undo$/).click();
  await expect(fix).toBeVisible();
  await expect(q.getByTestId('repair-restored')).toContainText('#DIV/0!');
  await action(page, /^重做$|^Redo$/).click();
  await expect(fix).toHaveCount(0);
  await enter(page, 'B1', '2');
  await expect(slot(page, 'C1')).toContainText('21');
});

async function designProductionHeader(page: Page) {
  const form = page.getByTestId('header-designer');
  for (const [i, name] of ['Reference', 'Region', 'Sales'].entries()) {
    await form.getByLabel(new RegExp('(末级标题|Leaf label) ' + (i + 1) + '$')).fill(name);
    await form
      .getByLabel(new RegExp('(宽 mm|Width mm) ' + (i + 1) + '$'))
      .fill(String([53, 47, 55][i]));
    if (i)
      await form
        .getByLabel(new RegExp('(分组路径|Header path) ' + (i + 1) + '$'))
        .fill(i === 1 ? 'Operations' : 'Operations / Revenue');
  }
  await expect(
    form.getByTestId('header-preview').getByText('Operations', { exact: true }),
  ).toHaveCount(1);
  await form.getByLabel(/分组路径 1|Header path 1/).focus();
  await form.screenshot({ path: test.info().outputPath('grouped-header.png') });
  await form.getByRole('button', { name: /应用分级表头|Apply grouped header/ }).click();
}
test('PG07 compose and repeat a three-level Block header in sealed PDF and Excel', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request), false, true);
  const editor = page.getByTestId('block-editor');
  await editor.getByTestId('canvas-table').first().click();
  await editor.getByTestId('table-geometry').locator('summary').click();
  await designProductionHeader(page);
  await editor.getByLabel(/每页明细上限|Details per page/).fill('1');
  await expect(editor.getByTestId('canvas-table').first()).toContainText('Revenue');
  const pid = await saveAuditReport(page);
  await page.reload();
  const runtime = page.getByTestId('report-runtime');
  await runtime.locator(':scope > summary').click({ timeout: 30000 });
  const response = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/api/report-runs'),
  );
  await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
  const run = (await (await response).json()).data;
  await expect(runtime.getByTestId('sealed-preview')).toContainText('Operations', {
    timeout: 30000,
  });
  const path = '/api/report-runs/' + run.runId;
  for (const n of [1, 2]) {
    const sheet = (await (await request.get(path + '/pages/' + n)).json()).data.pages[0];
    const cells = sheet.lines.flatMap(
      (l: { boxes: { raw: string; rowspan: number }[] }) => l.boxes,
    );
    const label = cells.find((x: { raw: string }) => x.raw === 'Reference');
    expect(label.rowspan).toBe(3);
    expect(
      sheet.widths
        .slice(label.x, label.x + label.colspan)
        .reduce((a: number, b: number) => a + b, 0),
    ).toBeCloseTo(53, 2);
  }
  await runtime
    .getByTestId('paper-sheet')
    .first()
    .screenshot({ path: test.info().outputPath('PG07.png') });
  for (const format of ['pdf', 'xlsx']) {
    const res = await request.post(path + '/exports?format=' + format, {
      headers: { 'Idempotency-Key': randomUUID() },
    });
    const job = (await res.json()).data.jobId;
    await expect
      .poll(async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state, {
        timeout: 30000,
      })
      .toBe('SUCCEEDED');
    const bytes = await (await request.get('/api/report-artifacts/' + job + '/content')).body();
    if (format === 'pdf') {
      const { execFileSync } = await import('node:child_process');
      const pages = execFileSync('pdftotext', ['-layout', '-', '-'], {
        input: bytes,
        encoding: 'utf8',
      })
        .trim()
        .split('\f');
      expect(pages).toHaveLength(2);
      for (const text of pages)
        for (const title of ['Reference', 'Operations', 'Revenue', 'Region', 'Sales'])
          expect(text).toContain(title);
      expect(pages.join('')).toMatch(/East/);
      expect(pages.join('')).toMatch(/West/);
    } else {
      const x = await import('xlsx'),
        book = x.read(bytes);
      expect(book.SheetNames).toHaveLength(2);
      for (const name of book.SheetNames) {
        const sheet = book.Sheets[name];
        expect(sheet['!merges']?.some((m) => m.e.r - m.s.r === 2)).toBeTruthy();
        expect(x.utils.sheet_to_csv(sheet)).toContain('Revenue');
      }
    }
  }
  expect((await (await request.get('/api/report-definitions/' + pid)).json()).data.version).toBe(1);
});

test('PG08 build a repeating CellGrid masthead and size ranges without losing bindings', async ({
  page,
  request,
}) => {
  await modelGrid(page, await seedModel(request));
  await slot(page, 'A1').click();
  await slot(page, 'C1').click({ modifiers: ['Shift'] });
  await action(page, /精细排版|Precision layout/).click();
  await designProductionHeader(page);
  await expect(slot(page, 'A1')).toHaveAttribute('rowspan', '3');
  await expect(slot(page, 'B1')).toHaveAttribute('colspan', '2');
  await action(page, /^撤销$|^Undo$/).click();
  await expect(slot(page, 'B1')).not.toHaveAttribute('colspan', '2');
  await action(page, /^重做$|^Redo$/).click();
  await slot(page, 'A4').click();
  await slot(page, 'C5').click({ modifiers: ['Shift'] });
  await page.getByLabel(/批量行高 mm|Batch height mm/).fill('12.5');
  await action(page, /应用至选区|Size selection/).click();
  await page.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'B4'));
  await page.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'C4'));
  await page
    .getByTestId('grid-editor')
    .getByLabel(/数据展示|Display/)
    .selectOption('sum');
  const pid = await saveAuditReport(page);
  const grid = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl.layout;
  expect(grid.repeatHeaderRows).toBe(3);
  expect(grid.rows.slice(3, 5).map((r: { heightMm: number }) => r.heightMm)).toEqual([12.5, 12.5]);
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet');
  await expect(sheet).toContainText('Operations');
  await expect(sheet).toContainText('325');
  await sheet.screenshot({ path: test.info().outputPath('PG08.png') });
});

test('PG10 align two multi-row lane groups with unequal record counts and verify print outputs', async ({
  page,
  request,
}) => {
  const code = await seedModel(request);
  await modelGrid(page, code, false, false, true);
  const editor = page.getByTestId('grid-editor'),
    tools = editor.getByTestId('sheet-tools');
  await enter(page, 'A1', 'Control');
  await slot(page, 'E1').click({ modifiers: ['Shift'] });
  await action(page, /^合并$|^Merge$/).click();
  await enter(page, 'A2', 'Sales');
  await slot(page, 'B2').click({ modifiers: ['Shift'] });
  await action(page, /^合并$|^Merge$/).click();
  await enter(page, 'D2', 'Totals');
  await slot(page, 'E2').click({ modifiers: ['Shift'] });
  await action(page, /^合并$|^Merge$/).click();
  await enter(page, 'A4', 'Signed');
  await enter(page, 'D4', 'Reviewed');
  for (const [pos, field] of [
    ['A3', 'remark'],
    ['B3', 'amount'],
    ['D3', 'desc'],
    ['E3', 'amount'],
  ]) {
    await editor.locator('[data-binding="field:e2et_order_' + field + '"]').dragTo(slot(page, pos));
    if (field === 'amount') await editor.getByLabel(/数据展示|Display/).selectOption('sum');
  }
  await slot(page, 'A1').click();
  await slot(page, 'D2').click({ modifiers: ['Shift'] });
  await action(page, /精细排版|Precision layout/).click();
  await tools.getByRole('button', { name: /选区设为重复标题|Repeat selected rows/ }).click();
  await action(page, /独立区域与分栏|Regions and lanes/).click();
  await slot(page, 'A3').click();
  await slot(page, 'B4').click({ modifiers: ['Shift'] });
  await slot(page, 'D3').click({ modifiers: ['ControlOrMeta'] });
  await slot(page, 'E4').click({ modifiers: ['Shift'] });
  await tools.getByLabel(/栏数|Lanes/).selectOption('2');
  await tools.getByLabel(/每栏复制末级表头行数|Repeat bottom header rows/).selectOption('1');
  await action(page, /应用独立区域|Apply regions/).click();
  const remove = tools.getByRole('button', { name: /解除并排分栏|Unlink parallel lanes/ });
  await expect(remove).toHaveCount(2);
  await remove.first().click();
  await expect(remove).toHaveCount(0);
  await action(page, /^撤销$|^Undo$/).click();
  await expect(remove).toHaveCount(2);
  await saveAuditReport(page);
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet').first();
  await expect(sheet).toContainText('610');
  const check = (text: string) => {
    for (const marker of ['Control', 'East', 'West', '325', '285', '610', 'Reviewed'])
      expect(text.split(marker)).toHaveLength(2);
    for (const marker of ['Sales', 'Totals', 'Signed']) expect(text.split(marker)).toHaveLength(3);
  };
  check(await sheet.innerText());
  await sheet.screenshot({ path: test.info().outputPath('PG10.png') });
  for (const type of ['PDF', 'Excel']) {
    const dl = page.waitForEvent('download');
    await panel.getByRole('button', { name: new RegExp('(下载|Download) ' + type) }).click();
    const file = test.info().outputPath(type === 'PDF' ? 'lanes.pdf' : 'lanes.xlsx');
    await (await dl).saveAs(file);
    if (type === 'PDF') {
      const { execFileSync } = await import('node:child_process');
      check(execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }));
    } else {
      const x = await import('xlsx'),
        book = x.read(readFileSync(file));
      check(x.utils.sheet_to_csv(book.Sheets[book.SheetNames[0]]));
    }
  }
});

for (const block of [true, false]) {
  test(`R6 ${block ? 'Block' : 'CellGrid'} review two turns, reject, run on orders, undo and persist`, async ({
    page,
    request,
  }, info) => {
    const code = await seedModel(request);
    await modelGrid(page, code, false, block);
    const panel = page.getByTestId('report-dialog');
    await panel.locator('summary').first().click();
    const input = panel.getByRole('textbox');
    const diff = panel.getByTestId('dialog-diff');
    const submit = panel.getByRole('button', {
      name: /生成修改建议|Propose changes|追加修改|Refine proposal/,
    });
    const heading = page.locator('main h1').filter({ hasText: /区域销售核算|发布前核对/ });
    let writes = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/api/report-definitions')) writes++;
    });
    await input.fill('标题改为 不应生效；发布报表');
    await submit.click();
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(diff).toHaveCount(0);
    await input.fill(block ? '标题改为 不应生效' : '标题改为 不应生效；A1 写入 临时');
    await submit.click();
    await expect(diff).toContainText('不应生效');
    await panel.getByRole('button', { name: /拒绝全部|Reject all/ }).click();
    await expect(heading).toHaveText('区域销售核算');
    await input.fill(
      block
        ? '标题改为 发布前核对；添加柱状图 备注,订单总额'
        : '标题改为 发布前核对；A1 写入 区域；添加指标 销售=求和(订单总额)；A2 维度 备注；B2 指标 销售',
    );
    await submit.click();
    await expect(diff).toContainText('发布前核对');
    await expect(heading).toHaveText('区域销售核算');
    await input.fill(block ? '改为折线图；纵向打印' : 'C2 =B2*2；B列宽 36');
    await submit.click();
    await expect(diff.locator('ins').last()).toHaveText(block ? /纵向|Portrait/ : /36 mm/);
    await panel.screenshot({ path: info.outputPath('review.png') });
    const paper = page.waitForRequest((r) => r.url().endsWith('/api/report-definitions/paper'));
    await panel.getByRole('button', { name: /应用并预览|Apply and preview/ }).click();
    const preview = page.getByTestId('studio-preview');
    const sheet = preview.getByTestId('paper-sheet');
    await expect(sheet.first()).toContainText('East', { timeout: 15000 });
    await expect(sheet.first()).toContainText('West');
    const dsl = (await paper).postDataJSON().trial.dsl;
    expect(dsl.title).toBe('发布前核对');
    if (block) expect(dsl.layout.blocks.at(-1).series[0].mark).toBe('line');
    else {
      await expect(sheet.first()).toContainText('650');
      await expect(sheet.first()).toContainText('570');
    }
    await test.step('R7 trace the displayed result to order amount and back', async () => {
      const trace = preview.getByTestId('result-lineage');
      await trace.locator('summary').first().click();
      await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
      if (block) await preview.getByTestId('block-art').last().click();
      else {
        await sheet.first().locator('[data-source]').filter({ hasText: '650' }).first().click();
        await expect(trace.getByTestId('lineage-instance')).toContainText('650');
      }
      const focus = trace.getByTestId('lineage-focus');
      if (!block) {
        await expect(focus).toContainText('650');
        await expect(focus).toContainText('B2*2');
      }
      const inputs = trace.getByTestId('lineage-inputs');
      await expect(inputs).toContainText(/求和|Sum/);
      await inputs.getByRole('button').filter({ hasText: '订单总额' }).last().click();
      const impact = trace.getByTestId('lineage-impact');
      await expect(impact).toContainText(block ? /图表|Chart/ : /!C2/);
      await trace.screenshot({ path: info.outputPath('impact.png') });
      await trace.locator('summary').first().click();
    });
    await page.screenshot({ path: info.outputPath('runtime.png') });
    await preview.getByRole('button', { name: /返回设计|Back to design/ }).click();
    const tools = page.getByTestId('studio-tools');
    await tools.getByRole('button', { name: /^撤销$|^Undo$/ }).click();
    await expect(heading).toHaveText('区域销售核算');
    if (!block) await expect(slot(page, 'B2')).toBeEmpty();
    await tools.getByRole('button', { name: /^重做$|^Redo$/ }).click();
    await expect(heading).toHaveText('发布前核对');
    expect(writes).toBe(0);
    await input.fill(block ? '删除区块3' : 'C2 =B2*3');
    await submit.click();
    await expect(diff).toBeVisible();
    await tools.getByRole('button', { name: /^撤销$|^Undo$/ }).click();
    await expect(diff).toHaveCount(0);
    await tools.getByRole('button', { name: /^重做$|^Redo$/ }).click();
    await expect(diff).toHaveCount(0);
    await input.fill('每页20行');
    await submit.click();
    await panel.getByRole('button', { name: /应用到草稿|Apply to draft/ }).click();
    const saved = page.waitForResponse(
      (r) => r.url().endsWith('/api/report-definitions') && r.request().method() === 'POST',
    );
    await action(page, /保存报表|Save report/).click();
    const record = (await (await saved).json()).data;
    expect(writes).toBe(1);
    const actual = (await (await request.get('/api/report-definitions/' + record.pid)).json()).data
      .dsl;
    expect(actual.layout).toEqual(dsl.layout);
    expect(actual.page.maxDataRows).toBe(20);
  });
}

test('R6 window calculations and native chart compile on a real calendar and reconcile sparse periods', async ({
  page,
  request,
}, info) => {
  const code = 'cmp' + randomUUID().replaceAll('-', '').slice(0, 10);
  await calendarBook(page, request, code, [['East', '2025-11', 100]]);
  const panel = page.getByTestId('report-dialog');
  await panel.locator('summary').first().click();
  await panel
    .getByRole('textbox')
    .fill('D3 同比 B3；E3 环比 B3；添加交互柱状图 备注,订单总额；交互图1改为折线图');
  await panel.getByRole('button', { name: /生成修改建议|Propose changes/ }).click();
  await expect(panel.getByTestId('dialog-diff')).toContainText('D3');
  await panel.getByRole('button', { name: /应用到草稿|Apply to draft/ }).click();
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/report-definitions/calculate') && r.request().method() === 'POST',
  );
  await action(page, /增量试算|Recalculate/).click();
  const result = await response;
  const doc = result.request().postDataJSON().dsl;
  expect(doc.charts[0]).toMatchObject({
    mark: 'line',
    levels: ['e2et_order_remark'],
    field: 'e2et_order_amount',
  });
  const rows = (await result.json()).data.preview.instances;
  for (const [col, months, expected] of [
    [3, 12, 0.5],
    [4, 1, 0.2],
  ]) {
    const cell = doc.layout.cells.find(
      (c: { column: string; content: { kind: string } }) =>
        c.column === doc.layout.columns[col].id && c.content?.kind === 'window',
    );
    expect(cell.content.operation.months).toBe(months);
    expect(
      rows
        .filter((r: { id: string }) => r.id === cell.id)
        .map((r: { value: string | null }) => (r.value === null ? null : Number(r.value))),
    ).toEqual([expected, null]);
  }
  await page.getByTestId('instance-matrix').screenshot({ path: info.outputPath('growth.png') });
});
if (process.env.REPORT_AGENT_STUB === '1') {
  test('R6 stub Agent receives only display metadata and cannot apply an unsupported response', async ({
    page,
    request,
  }) => {
    const code = await seedModel(request);
    await modelGrid(page, code, false, true);
    const panel = page.getByTestId('report-dialog');
    await panel.locator('summary').first().click();
    await panel.getByRole('checkbox').check();
    await panel.getByRole('textbox').fill('给这份报表补一张销售趋势图');
    const pending = page.waitForResponse((r) => r.url().endsWith('/api/meta/ai/generate'));
    await panel.getByRole('button', { name: /生成修改建议|Propose changes/ }).click();
    const result = await pending;
    expect(result.status()).toBe(200);
    expect(result.request().postData()).not.toContain(code);
    expect(result.request().postData()).not.toContain('e2et_order');
    expect((await result.json()).data).toMatchObject({ success: true, content: '[stub response]' });
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(panel.getByTestId('dialog-diff')).toHaveCount(0);
    await expect(page.getByTestId('canvas-table')).toHaveCount(1);
  });
}

test('R9 Block batches layout and chart fixes, compares, dismisses, invalidates and rolls back atomically', async ({
  page,
  request,
}, info) => {
  const code = await seedModel(request);
  await modelGrid(page, code, false, true);
  const editor = page.getByTestId('block-editor');
  await editor.getByTestId('add-groupedTable').click();
  const title = editor.getByLabel(/区块标题|Block title/);
  await title.fill('   ');
  const chart = page.getByTestId('chart-designer');
  await chart.locator('summary').first().click();
  await chart.getByRole('button', { name: /新增图表|Add chart/ }).click();
  await chart.getByLabel(/钻取维度 1|Dimension 1/).selectOption('e2et_order_remark');
  await chart.getByLabel(/数值字段|Value field/).selectOption('e2et_order_amount');
  await chart.getByLabel(/图表标题|Chart title/).fill('  ');
  const q = page.getByTestId('report-quality');
  await q.locator('summary').click();
  const batch = q.getByRole('button', { name: /批量预览|Review safe fixes/ });
  const review = q.getByTestId('repair-review');
  await expect(batch).toContainText('2');
  await batch.click();
  await expect(review.getByTestId('repair-confirm')).toBeEnabled();
  await expect(title).toHaveValue('   ');
  await review.getByRole('button', { name: /放弃建议|Discard proposal/ }).click();
  await expect(review).toHaveCount(0);
  await batch.click();
  await expect(review.getByTestId('repair-plans')).toBeVisible();
  await title.fill('有效标题');
  await expect(review).toHaveCount(0);
  await title.fill('   ');
  await batch.click();
  await expect(review.getByTestId('repair-confirm')).toBeEnabled();
  if (process.env.REPORT_AGENT_STUB === '1') {
    const pending = page.waitForResponse((r) => r.url().endsWith('/api/meta/ai/generate'));
    await review.getByTestId('repair-agent').click();
    const response = await pending;
    expect(response.ok()).toBeTruthy();
    const data = response.request().postDataJSON();
    expect(Object.keys(JSON.parse(data.sourceContent.context)).sort()).toEqual(
      ['compiled', 'dependents', 'issues', 'mode', 'remaining', 'semanticChange'].sort(),
    );
    expect(response.request().postData()).not.toContain(code);
    expect(response.request().postData()).not.toContain('e2et_order');
    await expect(review).toContainText(/未获得有效建议|No valid suggestion/);
  }
  await review.screenshot({ path: info.outputPath('batch.png') });
  const sidebar = page.getByTestId('header-sidebar-toggle');
  if ((await sidebar.getAttribute('aria-expanded')) === 'true') await sidebar.click();
  await expect(sidebar).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await review.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy();
  await expect(page.getByTestId('sidebar')).not.toBeInViewport();
  await review.screenshot({ path: info.outputPath('mobile.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await review.getByTestId('repair-confirm').click();
  await expect(q.getByTestId('quality-status')).toContainText(/检查通过|Checks passed/);
  await q.getByTestId('repair-rollback').click();
  await expect(batch).toContainText('2');
  await action(page, /^重做$|^Redo$/).click();
  await expect(q.getByTestId('quality-status')).toContainText(/检查通过|Checks passed/);
  const pid = await saveAuditReport(page);
  const stored = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  expect(stored.charts[0].title.trim()).toBeTruthy();
  expect(
    stored.layout.blocks.find((b: { kind: string }) => b.kind === 'groupedTable').title,
  ).toBeUndefined();
});

test('R9 CellGrid verifies dependency impact and rollback without changing the saved revision', async ({
  page,
  request,
}, info) => {
  await modelGrid(page, await seedModel(request));
  await enter(page, 'A1', '42');
  await enter(page, 'B1', '0');
  await enter(page, 'C1', '=A1/B1');
  await enter(page, 'D1', '=C1+1');
  const api = '/api/report-definitions/' + (await saveAuditReport(page));
  const { dsl, version } = (await (await request.get(api)).json()).data;
  dsl.policy.divisionByZero = 'error';
  const response = await request.put(api, { data: { revision: version, title: dsl.title, dsl } });
  expect((await response.json()).data.version).toBe(2);
  await page.reload();
  const q = page.getByTestId('report-quality');
  await q.locator('summary').click({ timeout: 30000 });
  const button = q.getByRole('button', { name: /分母为零时返回 0|Return zero for zero divisor/ });
  await button.click();
  const review = q.getByTestId('repair-review');
  await expect(review.getByTestId('repair-changes')).toContainText(/IF/i);
  const downstream = review.getByTestId('repair-impact').getByRole('button', { name: /D1/ });
  await downstream.click();
  await expect(slot(page, 'D1')).toBeFocused();
  await review.screenshot({ path: info.outputPath('formula.png') });
  await review.getByTestId('repair-confirm').click();
  await expect(slot(page, 'D1')).toHaveText('1');
  await q.getByTestId('repair-rollback').click();
  await expect(button).toBeVisible();
  expect((await (await request.get(api)).json()).data.dsl).toEqual(dsl);
  await button.click();
  await review.getByTestId('repair-confirm').click();
  await expect(q.getByTestId('repair-restored').locator('[data-kind="cell"] td').last()).toHaveText(
    '1',
  );
  await expect(slot(page, 'D1')).toHaveText('1');
  await enter(page, 'B1', '2');
  await expect(slot(page, 'D1')).toHaveText('22');
  await expect(q.getByTestId('repair-rollback')).toHaveCount(0);
});

async function releaseOutput(
  designer: Page,
  request: import('@playwright/test').APIRequestContext,
  block: boolean,
  expected: Map<string, number>,
) {
  const pid = await saveAuditReport(designer);
  const url = designer.url();
  // A fresh editor must recover the saved binding without in-memory state
  // or any local drafts left by the author. Keep only authenticated cookies.
  const original = designer.context();
  const context = await original.browser()!.newContext({
    baseURL: new URL(url).origin,
    storageState: { cookies: await original.cookies(), origins: [] },
  });
  try {
    await designer.close();
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await verifyRelease(page, request, block, expected, pid);
  } finally {
    await context.close();
  }
}

async function verifyRelease(
  page: Page,
  request: import('@playwright/test').APIRequestContext,
  block: boolean,
  expected: Map<string, number>,
  pid: string,
) {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const saved = page.getByLabel(/模板默认合计列|Template subtotal column/);
  await expect(saved).not.toHaveValue('', { timeout: 30000 });
  if (!block) await expect(saved.locator('option:checked')).toHaveText('C2');
  const pub = page.getByTestId('publication');
  await pub.locator(':scope > summary').click({ timeout: 30000 });
  await pub.getByLabel(/可读角色编码|Reader role code/).fill('*');
  await pub.getByRole('button', { name: /发布当前版本|Publish revision/ }).click();
  // Observe the reader's first query before navigation. A manual rerun would
  // create a second snapshot and invalidate the page and download assertions.
  const pending = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      r.url().endsWith('/api/report-runs') &&
      r.request().postDataJSON().pid === pid,
    { timeout: 30000 },
  );
  await pub.getByRole('link', { name: /打开阅读器|Open reader/ }).click({ timeout: 20000 });
  await page.waitForURL('**/reports/view/' + pid);
  const runtime = page.getByTestId('reader-query');
  const sealedResponse = await pending;
  const run = await sealedRun(page.request, sealedResponse);
  const command = sealedResponse.request().postDataJSON();
  const total = block ? 2 : 3;
  expect(run.pages).toBe(total);
  const view = runtime.getByTestId('sealed-preview'),
    sheet = view.getByTestId('paper-sheet');
  const output = (file: string) => test.info().outputPath(file);
  const screens: string[] = [];
  for (let n = 1; n <= total; n++) {
    if (n > 1) {
      const next = page.waitForResponse((r) => r.url().endsWith('/' + run.runId + '/pages/' + n));
      await view.getByRole('button', { name: /向后翻页|Forward/ }).click();
      await next;
    }
    await expect(view).toContainText(n + ' / ' + total, { timeout: 25000 });
    await expect(sheet).toContainText(block ? 'Revenue' : '资产负债表');
    await sheet.evaluate(() => document.fonts.ready.then(() => true));
    screens.push(await sheet.innerText());
    await sheet.screenshot({ path: output('sheet-' + n + '.png') });
  }
  const root = '/api/report-runs/' + run.runId;
  const link = view.getByRole('link', { name: /打开带水印打印副本|Open watermarked print copy/ });
  await expect(link).toHaveAttribute('href', root + '/print');
  // The fixture POSTs use the repository header. Let the browser honor
  // rel=noreferrer for this link, as it does outside Playwright.
  await page.context().setExtraHTTPHeaders({});
  const print = page.context().waitForEvent('response', {
    predicate: (r) => r.url().endsWith(root + '/print'),
    timeout: 30000,
  });
  const popup = page.waitForEvent('popup', { timeout: 30000 });
  await link.click();
  const [tab, response] = await Promise.all([popup, print]);
  expect(response.ok()).toBeTruthy();
  expect(response.headers()['content-type']).toContain('application/pdf');
  await tab.close();
  const copy = await page.request.get(root + '/print');
  expect(copy.ok()).toBeTruthy();
  writeFileSync(output('print.pdf'), await copy.body());
  for (const format of ['pdf', 'xlsx']) {
    const queued = page.waitForResponse(
      (r) => r.url().endsWith(root + '/exports?format=' + format),
      { timeout: 30000 },
    );
    await view
      .getByRole('button', { name: new RegExp('(导出 |Export )' + format.toUpperCase()) })
      .click();
    const job = (await (await queued).json()).data.jobId;
    const button = runtime
      .getByTestId('reader-download')
      .filter({ hasText: new RegExp(format, 'i') });
    await expect(button).toBeVisible({ timeout: 45000 });
    const artifact = page.waitForResponse((r) =>
      r.url().endsWith('/api/report-artifacts/' + job + '/content'),
    );
    const download = page.waitForEvent('download', { timeout: 30000 });
    await button.click();
    expect((await artifact).status()).toBe(200);
    await expect(runtime.getByTestId('reader-verification')).toContainText(/ms/);
    await (await download).saveAs(output('export.' + format));
  }
  const pdfs = ['export.pdf', 'print.pdf'].map((file) =>
    execFileSync('pdftotext', ['-layout', output(file), '-'], { encoding: 'utf8' })
      .trim()
      .split('\f'),
  );
  const x = await import('xlsx'),
    book = x.read(readFileSync(output('export.xlsx')));
  expect(book.SheetNames).toHaveLength(total);
  for (const pages of pdfs) expect(pages).toHaveLength(total);
  const seen: string[] = [];
  const totals = block
    ? [
        [0, 325, 325],
        [325, 285, 610],
      ]
    : [
        [0, -74.75, -74.75],
        [-74.75, 88.25, 13.5],
        [13.5, -13.5, 0],
      ];
  const check = (text: string, i: number) => {
    const match = text.match(/承前\s*(-?[\d.]+)\s*本页\s*(-?[\d.]+)\s*累计\s*(-?[\d.]+)/);
    expect(match?.slice(1).map(Number)).toEqual(totals[i]);
  };
  for (const [i, name] of book.SheetNames.entries()) {
    const ws = book.Sheets[name];
    const views = [screens[i], pdfs[0][i], pdfs[1][i], x.utils.sheet_to_csv(ws)];
    for (const text of views) check(text, i);
    if (block && i === total - 1) for (const text of views) expect(text).toContain('610');
    for (const text of views) expect(text).toContain(block ? 'Revenue' : '资产负债表');
    if (block) expect(ws['!merges']?.some((m) => m.e.r - m.s.r === 2)).toBeTruthy();
    const perPage = block ? 1 : 2;
    const keys = [...expected.keys()].sort().slice(i * perPage, (i + 1) * perPage);
    for (const text of views)
      for (const key of expected.keys())
        expect(text.split(key).length - 1, 'Row ' + key + ' on page ' + (i + 1)).toBe(
          keys.includes(key) ? 1 : 0,
        );
    for (const key of keys) {
      seen.push(key);
      const number = expected.get(key)! / 100;
      const rows = x.utils.sheet_to_json<unknown[]>(ws, { header: 1 });
      const row = rows.find((r) => r.includes(key))!.filter((c) => c != null);
      expect(row[2]).toBe(number);
      for (const text of views.slice(0, 3)) {
        const amounts = text.split(key)[1].match(/-?\d+(?:\.\d+)?/g);
        expect(Number(amounts?.[block ? 0 : 1])).toBe(number);
      }
    }
  }
  expect(seen.sort()).toEqual([...expected.keys()].sort());
  if (test.info().project.name === 'chromium') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const path = '/api/report-schedules/runtime';
    const registration = await request.post(path, {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { input: command, format: 'xlsx', zone: 'Asia/Shanghai', cron: '0 0 8 * * *' },
    });
    expect(registration.ok(), (await registration.text()).slice(0, 200)).toBeTruthy();
    const id = (await registration.json()).data;
    const db = new Client(PG_CONN);
    try {
      await db.connect();
      expect(
        (
          await db.query(
            "update ab_report_subscription set next_at=now()-interval '1 hour' where id=$1 and report_pid=$2",
            [id, pid],
          )
        ).rowCount,
      ).toBe(1);
      const job = async () =>
        (await (await request.get('/api/report-runs?pid=' + pid)).json()).data.find(
          (j: { subscriptionId: string }) => j.subscriptionId === id,
        );
      await expect.poll(async () => (await job())?.state, { timeout: 30000 }).toBe('SUCCEEDED');
      const task = await job();
      const file = await request.get('/api/report-artifacts/' + task.jobId + '/content');
      expect(file.ok()).toBeTruthy();
      const scheduled = x.read(await file.body());
      expect(scheduled.SheetNames).toHaveLength(total);
      scheduled.SheetNames.forEach((n, i) => check(x.utils.sheet_to_csv(scheduled.Sheets[n]), i));
    } finally {
      await db.end();
      expect((await request.delete(path + '/' + id)).ok()).toBeTruthy();
    }
  }
  const api = '/api/report-definitions/' + pid;
  const { dsl, version } = (await (await request.get(api)).json()).data;
  expect(dsl.page.subtotalSource).toBeTruthy();
  delete dsl.page.subtotalSource;
  const revision = await request.put(api, { data: { revision: version, title: dsl.title, dsl } });
  expect(revision.ok()).toBeTruthy();
  const original = await request.get(root + '/pages/' + total);
  expect((await original.json()).data.pages[0].cumulative).toBeDefined();
  const reprint = await request.get(root + '/print');
  expect(reprint.ok()).toBeTruthy();
  writeFileSync(output('reprint.pdf'), await reprint.body());
  execFileSync('pdftotext', ['-layout', output('reprint.pdf'), '-'], { encoding: 'utf8' })
    .trim()
    .split('\f')
    .forEach(check);
  writeFileSync(
    output('audit.json'),
    JSON.stringify({ pid, runId: run.runId, total, screens, totals }, null, 2),
  );
}
test('A03 Block compose and repeat a three-level Block header in sealed PDF and Excel', async ({
  page,
  request,
}) => {
  test.setTimeout(150000);
  await modelGrid(page, await seedModel(request), false, true);
  const editor = page.getByTestId('block-editor');
  await editor.getByTestId('canvas-table').first().click();
  await editor.getByTestId('table-geometry').locator('summary').click();
  await designProductionHeader(page);
  await editor.getByLabel(/每页明细上限|Details per page/).fill('1');
  await expect(editor.getByTestId('canvas-table').first()).toContainText('Revenue');
  await editor.screenshot({ path: test.info().outputPath('designer.png') });
  const source = page.getByLabel(/模板默认合计列|Template subtotal column/);
  await source.selectOption({ index: 1 });
  await expect(source.locator('option:checked')).toContainText('Sales');
  await releaseOutput(
    page,
    request,
    true,
    new Map([
      ['East', 32500],
      ['West', 28500],
    ]),
  );
});
test('A03 CellGrid reconcile a signed balance sheet across preview, PDF and Excel print areas', async ({
  page,
  request,
}) => {
  const code = 'balance' + randomUUID().replaceAll('-', '').slice(0, 10);
  test.setTimeout(150000);
  const cents = new Map([
    ['Cash', 12535],
    ['Receivables', 7015],
    ['Inventory', 30050],
    ['Payables', -8365],
    ['Debt', -20010],
    ['Equity', -21225],
  ]);
  for (const [account, value] of cents) {
    const res = await request.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: account,
        e2et_order_desc: value < 0 ? 'Credit' : 'Debit',
        e2et_order_amount: Math.abs(value) / 100,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      },
    });
    expect((await res.json()).data).toBeTruthy();
  }
  await modelGrid(page, code, false, false, true, true);
  const editor = page.getByTestId('grid-editor');
  await enter(page, 'A1', '资产负债表');
  await enter(page, 'B1', '原值');
  await enter(page, 'C1', '借正贷负');
  await enter(page, 'D1', '方向');
  await slot(page, 'A3').click();
  for (let i = 0; i < 14; i++) await editor.getByLabel(/行操作|Row actions/).selectOption('delete');
  await editor.locator('[data-binding="field:e2et_order_remark"]').dragTo(slot(page, 'A2'));
  await editor.locator('[data-binding="field:e2et_order_amount"]').dragTo(slot(page, 'B2'));
  await editor.getByLabel(/数据展示|Display/).selectOption('sum');
  await editor.locator('[data-binding="field:e2et_order_desc"]').dragTo(slot(page, 'D2'));
  await enter(page, 'C2', '=B2-2*SUMIFS(B2,D2,"Credit")');
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').first().click();
  await panel.getByLabel(/每页数据行|Rows per page/).fill('2');
  await panel.getByLabel(/重复表头行|Header rows/).fill('1');
  await panel.getByLabel(/模板默认合计列|Template subtotal column/).selectOption({ label: 'C2' });
  const override = panel.getByLabel(/页内合计|Page subtotal/);
  await override.selectOption('');
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(panel.getByTestId('paper-sheet').first()).toContainText('Cash');
  await expect(panel.getByTestId('paper-sheet').first()).not.toContainText('承前');
  await override.selectOption('@default');
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await panel.getByLabel(/连续|Continuous/).check();
  const sheets = panel.getByTestId('paper-sheet');
  await expect(sheets).toHaveCount(3);
  for (const [i, value] of ['-74.75', '88.25', '-13.5'].entries()) {
    await expect(sheets.nth(i)).toContainText('承前');
    await expect(sheets.nth(i)).toContainText(value);
    await sheets.nth(i).screenshot({ path: test.info().outputPath('trial-' + (i + 1) + '.png') });
  }
  await sheets.first().screenshot({ path: test.info().outputPath('designer.png') });
  await releaseOutput(page, request, false, cents);
});

for (const block of [true, false])
  test(
    'A02 ' +
      (block ? 'Block' : 'CellGrid') +
      ' discloses interactive-only visuals and rejects required charts before publication',
    async ({ page, request }) => {
      test.setTimeout(90000);
      await modelGrid(page, await seedModel(request), false, block);
      if (!block) {
        await enter(page, 'A1', '区域金额汇总');
        await page
          .getByTestId('grid-editor')
          .locator('[data-binding="field:e2et_order_amount"]')
          .dragTo(slot(page, 'A2'));
      }
      const setup = page.getByTestId('chart-designer');
      await setup.locator(':scope > summary').click();
      await setup.getByRole('button', { name: /新增图表|Add chart/ }).click();
      await setup.getByLabel(/图表标题|Chart title/).fill('季度区域分析');
      await setup.getByLabel(/钻取维度 1|Dimension 1/).selectOption('e2et_order_remark');
      await setup.getByLabel(/数值字段|Value field/).selectOption('e2et_order_amount');
      const check = page.getByTestId('output-check').first();
      await expect(check).toContainText('季度区域分析');
      await expect(check).toContainText(/仅运行时交互|Interactive only/);
      await page.getByLabel(/发布时要求所有图表|Require all charts/).check();
      await expect(check.getByRole('alert')).toBeVisible();
      const pid = await saveAuditReport(page);
      await page.reload();
      const pub = page.getByTestId('publication');
      await pub.locator(':scope > summary').click({ timeout: 30000 });
      await pub.getByLabel(/可读角色编码|Reader role code/).fill('*');
      await expect(
        pub.getByRole('button', { name: /发布当前版本|Publish revision/ }),
      ).toBeDisabled();
      await expect(check.getByRole('alert')).toBeVisible();
      await check.screenshot({ path: test.info().outputPath('blocked.png') });
      const api = '/api/report-publications/' + pid;
      const data = { action: 'PUBLISH', expected: 0, revision: 1, role: '*' };
      const denied = await request.post(api, { data });
      expect(denied.status()).toBe(422);
      expect(await denied.text()).toContain('CHART_REQUIRED');
      expect((await (await request.get(api)).json()).data).toHaveLength(0);
      await page.getByLabel(/发布时要求所有图表|Require all charts/).uncheck();
      await action(page, /重新编译|Recompile/).click();
      await expect(page.getByTestId('report-plan')).toBeVisible();
      await action(page, /保存报表|Save report/).click();
      const button = pub.getByRole('button', { name: /发布当前版本|Publish revision/ });
      await pub.locator(':scope > summary').click();
      await expect(button).toContainText('v2');
      await pub.getByLabel(/可读角色编码|Reader role code/).fill('*');
      await button.click();
      await pub.getByRole('link', { name: /打开阅读器|Open reader/ }).click();
      const runtime = page.getByTestId('report-runtime');
      await runtime.locator(':scope > summary').click({ timeout: 30000 });
      await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
      await expect(runtime.getByTestId('output-check')).toContainText('季度区域分析', {
        timeout: 30000,
      });
      await expect(runtime.getByTestId('output-check')).toContainText(
        /仅运行时交互|Interactive only/,
      );
    },
  );

test('A03 preserve long headings, 15 and 16 digits, zero, blanks and half-even ties', async ({
  page,
  request,
}) => {
  const gate = process.env.REPORT_SEAL_GATE === '1';
  test.setTimeout(gate ? 1200000 : 100000);
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  await modelGrid(page, await seedModel(request));
  const title = '华东地区季度应收账款核销明细及异常金额复核表';
  await enter(page, 'A1', title);
  await slot(page, 'F1').click({ modifiers: ['Shift'] });
  await action(page, /^合并$|^Merge$/).click();
  for (const [key, value] of [
    ['A2', '123456789012345'],
    ['A3', '1234567890123456'],
    ['A4', '0'],
    ['A6', '-2.345'],
  ]) {
    await enter(page, key, value);
  }
  const pid = await saveAuditReport(page);
  const api = '/api/report-definitions/' + pid;
  const { dsl, version } = (await (await request.get(api)).json()).data;
  // Rounding is a document policy. Preserve the authored cells and change only print settings.
  dsl.policy.rounding = 'halfEven';
  dsl.layout.columns[0].widthMm = 66;
  dsl.layout.cells.find((c: { row: string }) => c.row === dsl.layout.rows[5].id).format = {
    kind: 'number',
    scale: 2,
  };
  const update = await request.put(api, { data: { revision: version, title: dsl.title, dsl } });
  expect(update.ok(), (await update.text()).slice(0, 200)).toBeTruthy();
  const published = await request.post('/api/report-publications/' + pid, {
    data: { action: 'PUBLISH', revision: version + 1, expected: 0, role: '*' },
  });
  expect(published.ok(), (await published.text()).slice(0, 200)).toBeTruthy();
  const seen = new Set<string>();
  for (let i = 0; i < (gate ? 20 : 1); i++) {
    const asyncMode = i % 2 === 1;
    if (gate) await page.setExtraHTTPHeaders(asyncMode ? { Prefer: 'respond-async' } : {});
    await page.goto('/reports/view/' + pid);
    const runtime = page.getByTestId('report-runtime');
    await runtime.locator(':scope > summary').click({ timeout: 30000 });
    const pending = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/report-runs'),
    );
    await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
    const response = await pending;
    if (gate) expect(response.status()).toBe(asyncMode ? 202 : 200);
    const run = await sealedRun(page.request, response);
    expect(seen.has(run.runId)).toBe(false);
    seen.add(run.runId);
    test
      .info()
      .annotations.push({ type: 'seal', description: response.status() + ' ' + run.runId });
    expect(run.pages).toBe(1);
    const sheet = runtime.getByTestId('paper-sheet');
    await expect(sheet).toContainText(title, { timeout: 35000 });
    await expect(sheet.getByText('123456789012345', { exact: true })).toBeVisible();
    await expect(sheet.getByText('1234567890123456', { exact: true })).toBeVisible();
    await expect(sheet.getByText('0', { exact: true })).toBeVisible();
    await expect(sheet).toContainText('-2.34');
    const root = '/api/report-runs/' + run.runId;
    for (const format of ['print', 'pdf', 'xlsx']) {
      let url = root + '/print';
      if (format !== 'print') {
        const queued = await request.post(root + '/exports?format=' + format, {
          headers: { 'Idempotency-Key': randomUUID() },
        });
        const job = (await queued.json()).data.jobId;
        await expect
          .poll(
            async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state,
            { timeout: 30000 },
          )
          .toBe('SUCCEEDED');
        url = '/api/report-artifacts/' + job + '/content';
      }
      const res = await request.get(url);
      expect(res.ok()).toBeTruthy();
      const file = test
        .info()
        .outputPath(
          (gate ? i + '-' : '') + (format === 'print' ? 'print.pdf' : 'precision.' + format),
        );
      writeFileSync(file, await res.body());
      if (format === 'xlsx') {
        const x = await import('xlsx');
        const book = x.read(readFileSync(file), { cellNF: true });
        const ws = book.Sheets[book.SheetNames[0]];
        expect(ws.A1.v).toBe(title);
        expect(ws.A2.v).toBe(123456789012345);
        expect(ws.A3.v).toBe('1234567890123456');
        expect(ws.A4.v).toBe(0);
        expect(ws.A5?.v ?? '').toBe('');
        expect(ws.A6.v).toBe(-2.345);
        expect(ws.A6.z).toContain('-2.34');
      } else {
        const text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
        expect(text.replace(/\s/g, '')).toContain(title);
        for (const v of ['123456789012345', '1234567890123456', '0', '-2.34'])
          expect(text.split(/\s+/)).toContain(v);
      }
    }
  }
});

for (const block of [true, false])
  test(
    'A06 ' +
      (block ? 'Block' : 'CellGrid') +
      ' locates a broken subtotal binding and allows correction',
    async ({ page, request }) => {
      await modelGrid(page, await seedModel(request), false, block);
      const source = page.getByTestId('subtotal-source');
      if (block) {
        await page.getByTestId('canvas-table').first().click();
        await source.selectOption({ index: 1 });
        const fields = page.getByRole('group', { name: /显示字段|Fields/ });
        await fields.getByRole('checkbox').last().uncheck();
      } else {
        await enter(page, 'A2', '=1+2');
        await page.getByRole('button', { name: /纸面与输出|Paper and output/ }).click();
        await source.selectOption({ label: 'A2' });
        await enter(page, 'A2', '金额说明');
      }
      const issue = page.getByTestId('output-check').first();
      await expect(issue.getByRole('alert')).toBeVisible();
      await issue.screenshot({ path: test.info().outputPath('invalid.png') });
      await issue.getByRole('button', { name: /定位合计设置|Locate subtotal settings/ }).click();
      await expect(source).toBeFocused();
      await expect(source.locator('option:checked')).toHaveText(/来源已失效|Invalid source/);
      await source.selectOption('');
      await expect(issue).toHaveCount(0);
    },
  );

for (const orientation of ['portrait', 'landscape']) {
  test(
    'B06 generate A4 calibration PDF through the form print queue ' + orientation,
    async ({ page, request }, info) => {
      await modelGrid(page, await seedModel(request));
      await enter(page, 'A1', 'A4 ' + orientation);
      const panel = page.getByTestId('paper-panel');
      await panel.locator('summary').first().click();
      await panel.getByRole('combobox', { name: /纸型|Paper/ }).selectOption('A4');
      await panel
        .locator('select')
        .filter({ has: page.locator('option[value="portrait"]') })
        .selectOption(orientation);
      const form = panel.getByTestId('imprint');
      await form.getByRole('button', { name: /套打与校准|Form printing/ }).click();
      await action(page, /启用套打|Enable form printing/).click();
      await action(page, /放置字段|Place field/).click();
      const left = form.getByLabel(/左距|Left$/);
      await left.fill('50');
      await left.blur();
      const image = await page.evaluate((portrait) => {
        const canvas = document.createElement('canvas');
        canvas.width = portrait ? 1680 : 2376;
        canvas.height = portrait ? 2376 : 1680;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(8, 8);
        const w = canvas.width / 8,
          h = canvas.height / 8;
        ctx.fillStyle = '#000';
        for (const x of [20, w - 20])
          for (const y of [20, h - 20]) {
            ctx.fillRect(x - 4, y - 0.125, 8, 0.25);
            ctx.fillRect(x - 0.125, y - 4, 0.25, 8);
          }
        ctx.font = '4px sans-serif';
        ctx.fillText('100%  /  Actual size', 50, 34);
        ctx.fillText('Cross centers: 20 mm from each edge', 50, 42);
        ctx.fillText('100 mm', 90, 66);
        ctx.fillRect(50, 56, 100, 0.25);
        for (let i = 0; i <= 100; i += 10) ctx.fillRect(50 + i - 0.125, 54, 0.25, 4);
        return canvas.toDataURL().split(',')[1];
      }, orientation === 'portrait');
      await form.locator('input[type=file]').setInputFiles({
        name: 'marks.png',
        mimeType: 'image/png',
        buffer: Buffer.from(image, 'base64'),
      });
      await form.getByLabel(/PDF 印底图|Include background/).check();
      await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
      await expect(panel.getByTestId('paper-sheet')).toContainText('A4 ' + orientation);
      await panel.getByRole('button', { name: /加入打印队列|Queue for print/ }).click();
      await panel
        .locator('summary')
        .filter({ hasText: /批量输出|Batch output/ })
        .click();
      const download = page.waitForEvent('download');
      await panel.getByRole('button', { name: /下载合订本|Download combined file/ }).click();
      const file = info.outputPath(orientation + '.pdf');
      await (await download).saveAs(file);
      const { execFileSync } = await import('node:child_process');
      expect(execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' })).toContain(
        'A4 ' + orientation,
      );
      const dimensions = execFileSync('pdfinfo', [file], { encoding: 'utf8' }).match(
        /Page size:\s+([.\d]+) x ([.\d]+) pts.*A4/,
      );
      expect(dimensions).toBeTruthy();
      expect(Number(dimensions![1]) < Number(dimensions![2])).toBe(orientation === 'portrait');
    },
  );
}
