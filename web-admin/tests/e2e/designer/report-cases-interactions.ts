import { test, expect, type APIRequestContext } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  seed,
  block,
  actor,
  sealBlock,
  command,
  reconcileFiveFacts,
  regionalChart,
  sealedLineage,
} from './report-dataset-support';

export const checkSplitPG09CP03NestedCellGridKeepsCorrelated =
  (split: boolean): Scenario =>
  async ({ page, request }) => {
    await page.setViewportSize({ width: 1640, height: 1280 });
    const { doc, key } = await seed(request, request, true);
    const child = load('orderList.block'),
      code = id();
    child.datasets[0].source.queryCode = key + 'orders';
    child.measures[0].format = { kind: 'number', scale: 0 };
    const none = { mode: 'none' };
    const cell = (
      id: string,
      row: string,
      column: string,
      content: object,
      style: string,
      left?: string,
    ) => ({
      id,
      row,
      column,
      content,
      style,
      scope: { left: left ? { mode: 'explicit', cell: left } : none, top: none },
    });
    const ref = (cell: string) => ({
      kind: 'cell',
      cell,
      columnMode: 'relative',
      rowMode: 'relative',
    });
    child.layout = {
      kind: 'cellGrid',
      dataset: 'orders',
      rows: ['head', 'ordersLine', 'summary'].map((id) => ({ id, heightMm: 8 })),
      columns: ['order', 'amountCol', 'doubleCol'].map((id) => ({ id, widthMm: 22 })),
      freeze: { rows: 1, columns: 0 },
      repeatHeaderRows: 1,
      merges: [],
      cells: [
        cell('orderLabel', 'head', 'order', { kind: 'text', text: '订单号' }, 'header'),
        cell('amountLabel', 'head', 'amountCol', { kind: 'text', text: '金额' }, 'header'),
        cell('doubleLabel', 'head', 'doubleCol', { kind: 'text', text: '两倍金额' }, 'header'),
        cell(
          'ref',
          'ordersLine',
          'order',
          { kind: 'dimension', field: 'orderId', expand: 'down', order: 'asc' },
          'note',
        ),
        cell(
          'value',
          'ordersLine',
          'amountCol',
          { kind: 'measure', measure: 'amount' },
          'money',
          'ref',
        ),
        cell(
          'computed',
          'ordersLine',
          'doubleCol',
          {
            kind: 'formula',
            expr: { kind: 'binary', op: 'add', left: ref('value'), right: ref('value') },
          },
          'money',
          'ref',
        ),
        cell('totalLabel', 'summary', 'order', { kind: 'text', text: '订单小计' }, 'total'),
        cell('sum', 'summary', 'amountCol', { kind: 'measure', measure: 'amount' }, 'total'),
      ],
    };
    if (split) {
      child.page.maxDataRows = 2;
      child.page.keepTotal = true;
    }
    await save(request, code, child);
    doc.layout.cells.find((c: { id: string }) => c.id === 'orderDetail').content.reportCode = code;
    doc.layout.merges.push({ anchor: 'orderDetail', rowSpan: 1, columnSpan: 4 });
    const { pid } = await save(request, id(), doc);
    await page.goto('/report-designer/' + pid);
    const panel = page.getByTestId('paper-panel');
    await panel.locator('summary').click({ timeout: 35000 });
    await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
    const nested = panel.getByTestId('nested-grid').first();
    if (split) {
      await expect(nested).toContainText('125', { timeout: 16000 });
      const nav = panel.getByRole('navigation', { name: /页面缩略图|Page thumbnails/ });
      await nav.getByRole('button', { name: '2', exact: true }).click();
      await expect(nested).toContainText('200');
      await expect(nested).not.toContainText('125');
    }
    await expect(nested).toContainText('订单小计', { timeout: 12000 });
    for (const value of split ? ['200', '400', '325'] : ['125', '250', '200', '400', '325'])
      await expect(nested).toContainText(value);
    await panel
      .getByTestId('paper-sheet')
      .first()
      .screenshot({ path: test.info().outputPath('nested.png') });
    for (const format of ['pdf', 'xlsx']) {
      const download = page.waitForEvent('download');
      await panel
        .getByRole('button', {
          name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
        })
        .click();
      const f = test.info().outputPath('nested.' + format);
      await (await download).saveAs(f);
      if (format === 'pdf') {
        const { execFileSync } = await import('node:child_process');
        const text = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' });
        expect(text).toMatch(/125.*250/);
        if (split) {
          const pages = text.trim().split('\f');
          expect(pages[0]).toMatch(/125.*250/);
          expect(pages[1]).toMatch(/200.*400/);
          expect(pages[1]).toContain('325');
          expect(pages[1]).not.toMatch(/125.*250/);
        }
      } else {
        const XLSX = await import('xlsx');
        const book = XLSX.read(readFileSync(f), { type: 'buffer' });
        const names = book.SheetNames.filter((n) => n.startsWith('Detail '));
        if (split) {
          expect(names.length).toBeGreaterThan(4);
          const a = book.Sheets[names[0]],
            b = book.Sheets[names[1]];
          expect([a.B2.v, a.C2.v, b.B2.v, b.C2.v, b.B3.v]).toEqual([125, 250, 200, 400, 325]);
          continue;
        }
        expect(names).toHaveLength(4);
        const first = book.Sheets[names[0]];
        expect([first.B2.v, first.C2.v, first.B3.v, first.C3.v, first.B4.v]).toEqual([
          125, 250, 200, 400, 325,
        ]);
      }
    }
    const sealed = await sealBlock(page);
    const graph = await sealedLineage(request, sealed.runId);
    const instances = graph.instances!.instances!;
    writeFileSync(test.info().outputPath('nested-reads.json'), JSON.stringify(graph.instances));
    expect(instances.filter((v) => v.truncated)).toEqual([]);
    expect(graph.instances!.truncated).toBe(false);
    const months = instances.filter((v) => v.target === 'month');
    expect(months.map((v) => instances[v.parents![0]].column)).toEqual([1, 2, 2]);
    expect(months.every((v) => instances[v.parents![0]].target === 'quarter')).toBe(true);
    const owners = instances.filter((v) => v.target === 'orderDetail').slice(0, 2);
    expect(
      owners.map(
        (v) => v.parents!.map((i) => instances[i]).find((x) => x.target === 'agentKey')!.row,
      ),
    ).toEqual([1, 2]);
    const paper = page.getByTestId('sealed-preview');
    const trace = paper.getByTestId('result-lineage');
    await trace.locator('summary').first().click();
    await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
    await paper.getByTestId('nested-grid').first().getByText('250', { exact: true }).click();
    const trail = trace.getByTestId('instance-trail');
    await expect(trail.getByTestId('instance-possible')).toContainText('B2');
    await expect(trail.getByTestId('instance-reads')).toContainText('B2');
    await trail.screenshot({ path: test.info().outputPath('nested-trail.png') });
    const hosts = instances.filter((v) => v.target === 'orderDetail');
    expect(hosts.length).toBeGreaterThanOrEqual(2);
    for (const host of hosts.slice(0, 2)) {
      const child = instances.filter(
        (v) => v.container === instances.indexOf(host) && v.target === 'computed',
      );
      expect(child.length).toBeGreaterThan(0);
      for (const v of child) {
        expect(v.childAddress).toBe('C2');
        expect(v.possibleCells).toContain('B2');
        expect(v.reads).toHaveLength(1);
        expect(instances[v.reads![0]]).toMatchObject({
          target: 'value',
          row: v.row,
          container: v.container,
        });
        expect(instances[v.parents![0]]).toMatchObject({
          target: 'ref',
          row: v.row,
          container: v.container,
        });
      }
    }
    await expect(
      page.getByTestId('sealed-preview').getByTestId('nested-grid').first(),
    ).toContainText(split ? '125' : '325');
  };

export const checkIA02ReaderScopeAppliesToChoicesTotals: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.create', 'model.e2et_order.read', 'e2et.order.read', 'e2et.order.manage'],
    'self',
    false,
  );
  try {
    const self = reader.page.request,
      key = id();
    expect(reader.permissions).not.toContain('report.definition.manage');
    async function record(client: APIRequestContext, area: string, team: string, amount: number) {
      await post(client, '/api/dynamic/e2et_order/create', {
        e2et_order_title: key,
        e2et_order_remark: area,
        e2et_order_desc: team,
        e2et_order_amount: amount,
        e2et_order_type: 'normal',
        e2et_order_status: 'draft',
        e2et_order_urgent: false,
      });
    }
    await record(request, 'West', 'HiddenChannel', 500);
    await record(self, 'East', 'Retail', 125);
    const d = load('interactive.cellgrid');
    d.datasets[0].filters[0].value.value = key;
    const { pid } = await save(request, id(), d);
    const pub = '/api/report-publications/' + pid;
    await post(request, pub, { action: 'PUBLISH', revision: 1, expected: 0, role: '*' });
    const seal = async (client: APIRequestContext) => {
      const response = await client.post('/api/report-runs', {
        headers: { 'Idempotency-Key': id() },
        data: {
          pid,
          revision: 1,
          publication: 1,
          parameters: {},
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
        },
      });
      const job = (await response.json()).data;
      expect(job?.state).toBe('SUCCEEDED');
      return '/api/report-runs/' + job.runId;
    };
    const mine = await seal(self),
      all = await seal(request);
    const query = { sheet: 0, path: [], page: 0, details: true };
    const result = await post(self, mine + '/analysis', query);
    expect(result.data.total).toBe('125');
    expect(result.data.options).toEqual([['East'], ['Retail']]);
    expect(result.data.rows).toEqual([['Retail', '125']]);
    expect(JSON.stringify(result)).not.toContain('HiddenChannel');
    expect(JSON.stringify(result)).not.toContain(key);
    expect((await post(request, all + '/analysis', query)).data.total).toBe('625');
    expect((await self.post(all + '/analysis', { data: query })).status()).toBe(404);
    expect((await request.post(mine + '/analysis', { data: query })).status()).toBe(404);
    expect(
      (await self.post(mine + '/analysis', { data: { ...query, path: ['West'] } })).status(),
    ).toBe(400);
    expect((await self.post(mine + '/analysis', { data: { ...query, sheet: 1 } })).status()).toBe(
      422,
    );
    await record(self, 'East', 'Online', 25);
    expect((await post(self, mine + '/analysis', query)).data.total).toBe('150');
    const frozen = await (await self.get(mine + '/pages/1')).json();
    expect(JSON.stringify(frozen.data)).toContain('125');
    await post(self, mine + '/revoke', {});
    expect((await self.post(mine + '/analysis', { data: query })).status()).toBe(410);
    await post(request, pub, { action: 'WITHDRAW', expected: 1 });
    expect((await request.post(all + '/analysis', { data: query })).status()).toBe(403);
  } finally {
    await reader.context.close();
  }
};

export const checkUP02BidirectionalDashboardFiltersAndChartAnd: Scenario = async ({
  page,
  request,
}) => {
  const code = id(),
    doc = load('panel.block');
  for (const [region, amount] of [
    ['East', 325],
    ['West', 285],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: '合计',
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  doc.datasets[0].filters[0].value.value = code;
  const field = 'e2et_order_remark',
    group = 'sales';
  const dash = await post(request, '/api/dashboards', {
    title: '区域联动 ' + code,
    scope: 'personal',
    layoutConfig: { columns: 12, rowHeight: 60 },
    widgets: [
      {
        id: 'w1',
        type: 'smart-filter-bar',
        x: 0,
        y: 0,
        w: 12,
        h: 2,
        title: '门店看板',
        config: {
          title: '门店看板',
          linkage: { enabled: true, groupId: group, emitFilter: true, receiveFilter: true },
          filterFields: [
            {
              id: 'region',
              field,
              type: 'select',
              label: '区域联动',
              options: doc.panel.controls[0].choices,
            },
          ],
        },
      },
    ],
  });
  await post(request, '/api/dashboards/' + dash.pid + '/publish', {});
  doc.parameters.push(
    { id: 'budget', label: '预算', kind: 'number', input: 'user', required: false, default: '100' },
    {
      id: 'reserve',
      label: '区域准备金',
      kind: 'number',
      input: 'user',
      required: false,
      defaultFormula: 'DIV($budget,4)',
      clearWhen: { source: 'region', op: 'eq', value: 'West' },
      disabledWhen: { source: 'region', op: 'present' },
    },
  );
  doc.panel.controls.push(
    { parameter: 'budget', widget: 'auto', span: 1 },
    { parameter: 'reserve', widget: 'auto', span: 1 },
  );
  doc.panel.dashboard = { pid: dash.pid, group, field, parameter: 'region' };
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  await sealBlock(page);
  const panel = page.getByTestId('global-panel'),
    bar = panel.getByTestId('linked-dashboard').locator('select'),
    view = page.getByTestId('sealed-preview'),
    chart = view.getByTestId('chart-choices');
  const reserve = panel.getByLabel('区域准备金', { exact: true });
  await expect(reserve).toHaveValue('25');
  await expect(reserve).toBeEnabled();
  await expect(view.getByTestId('block-art')).toBeVisible();
  await expect(chart.getByRole('button', { name: 'East' })).toBeVisible();
  await view
    .getByTestId('block-art')
    .locator('[data-mark]')
    .filter({ visible: true })
    .and(page.getByRole('button', { name: /East/ }))
    .first()
    .click({ timeout: 10000 });
  await expect(bar).toBeInViewport();
  await expect(bar).toHaveValue('East');
  await expect(reserve).toBeDisabled();
  await expect(reserve).toHaveValue('25');
  await expect(view).toContainText('325', { timeout: 15000 });
  await expect(view).not.toContainText('West');
  await bar.selectOption('West');
  await expect(reserve).toHaveValue('');
  await expect(reserve).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'West' })).toHaveAttribute('aria-pressed', 'true');
  await expect(view).toContainText('285', { timeout: 15000 });
  await expect(view).not.toContainText('East');
  await panel.getByRole('button', { name: '所有区域' }).click();
  await expect(bar).toHaveValue('');
  await expect(reserve).toBeEnabled();
  await expect(reserve).toHaveValue('25');
  await expect(chart).toContainText('East', { timeout: 15000 });
  await view
    .locator('[data-panel-pick]')
    .filter({ hasText: 'East' })
    .first()
    .click({ timeout: 8000 });
  await expect(bar).toBeInViewport();
  await expect(bar).toHaveValue('East');
  await expect(reserve).toBeDisabled();
  await expect(reserve).toHaveValue('25');
  await expect(view).toContainText('325', { timeout: 15000 });
  await expect(view).not.toContainText('West');
  await page.screenshot({ path: test.info().outputPath('panel-dashboard.png'), fullPage: true });
};

export const checkUP03ComposeAndReorderBlockInputsDerive: Scenario = async ({ page, request }) => {
  const doc = load('panel.block');
  doc.panel.rules = [];
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const setup = page.getByTestId('panel-designer'),
    panel = page.getByTestId('global-panel');
  await setup.locator('summary').first().click({ timeout: 25000 });
  for (const [kind, name, widget] of [
    ['number', '金额', 'slider'],
    ['dateRange', '期间', 'monthRange'],
  ]) {
    await setup.getByLabel(/参数类型|Input type/).selectOption(kind);
    await setup.getByRole('button', { name: /添加参数|Add input/ }).click();
    await setup.getByLabel(/控件标题|Control label/).fill(name);
    await setup.getByLabel(/控件样式|Widget/).selectOption(widget);
  }
  await setup.getByLabel(/占用列数|Span/).selectOption('2');
  await setup
    .getByRole('button', { name: /期间/ })
    .dragTo(setup.getByRole('button', { name: /销售区域/ }));
  await expect(panel.locator('fieldset').first()).toContainText('期间');
  await setup.getByRole('button', { name: /销售区域/ }).click();
  await setup.getByRole('button', { name: /添加规则|Add rule/ }).click();
  const rule = setup.getByTestId('panel-rule');
  await rule.getByRole('button', { name: /添加条件|Add condition/ }).click();
  await rule.getByLabel(/常量值|Constant/).fill('East');
  await rule.getByLabel(/^动作$|^Action$/).selectOption('set');
  await rule.getByLabel(/目标参数|Target/).selectOption({ label: '金额' });
  await rule
    .getByLabel(/^取值$|^Value$/)
    .last()
    .selectOption('literal');
  await rule
    .getByLabel(/常量值|Constant/)
    .last()
    .fill('12.5');
  await rule
    .getByLabel(/^函数$|^Transform$/)
    .last()
    .selectOption('multiply');
  await rule.getByLabel(/运算数|Operand/).fill('2');
  await rule.getByRole('button', { name: /添加动作|Add action/ }).click();
  await rule
    .getByLabel(/^动作$|^Action$/)
    .last()
    .selectOption('disable');
  await rule
    .getByLabel(/目标参数|Target/)
    .last()
    .selectOption({ label: '期间' });
  await rule.getByLabel(/规则名称|Rule name/).fill('东区核算');
  await rule.getByLabel(/命中后停止|Stop matching/).check();
  await rule.getByRole('button', { name: /复制规则|Duplicate rule/ }).click();
  await expect(rule).toHaveCount(2);
  const copy = rule.nth(1);
  await expect(copy.getByLabel(/启用规则|Enable rule/)).not.toBeChecked();
  await copy.getByLabel(/规则名称|Rule name/).fill('备用核算');
  await copy.getByLabel(/启用规则|Enable rule/).check();
  await copy.getByRole('button', { name: /上移规则|Move rule up/ }).click();
  await expect(rule.first().getByLabel(/规则名称|Rule name/)).toHaveValue('备用核算');
  await rule
    .first()
    .getByRole('button', { name: /下移规则|Move rule down/ })
    .click();
  const graph = setup.getByTestId('event-flow');
  await graph.locator('summary').click();
  await expect(graph).toContainText('东区核算');
  await graph
    .getByRole('button', { name: /东区核算/ })
    .first()
    .click();
  await expect(rule.first()).toBeFocused();
  await graph.screenshot({ path: test.info().outputPath('UP05-graph.png') });
  await setup.locator('summary').first().click();
  await panel.getByRole('button', { name: 'East', exact: true }).click();
  const debug = panel.getByTestId('event-debugger');
  await debug.locator('summary').click();
  await expect(debug).toContainText('25');
  await expect(debug).toContainText(/已阻断|Stopped/);
  await debug.screenshot({ path: test.info().outputPath('UP05-debug.png') });
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  const updated = page.waitForResponse(
    (r) =>
      r.url().includes('/api/report-definitions/' + pid) &&
      ['PUT', 'POST'].includes(r.request().method()),
    { timeout: 12000 },
  );
  await command(page, /保存报表|Save report/).click();
  expect((await updated).ok()).toBeTruthy();
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 2,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  await expect(panel.locator('fieldset').first()).toContainText('期间');
  await panel.locator('input[type=month]').fill('2024-02');
  await expect(panel.locator('input[type=date]').last()).toHaveValue('2024-02-29');
  await panel.getByRole('button', { name: 'West' }).click();
  await expect(panel.locator('input[type=number]')).toHaveValue('');
  await panel.getByRole('button', { name: 'East' }).click();
  await expect(panel.locator('input[type=range]')).toHaveValue('25');
  await expect(panel.locator('input[type=number]')).toHaveValue('25');
  await expect(panel.locator('input[type=month]')).toBeDisabled();
  await panel.screenshot({ path: test.info().outputPath('panel-controls.png') });
  await panel.getByRole('button', { name: /恢复默认值|Reset defaults/ }).click();
  await expect(panel.locator('input[type=month]')).toBeEnabled();
  await expect(panel.locator('input[type=number]')).toHaveValue('');
};

export const checkUP04OneReaderSelectionFiltersIndependentSheet: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.create', 'model.e2et_order.read', 'e2et.order.read', 'e2et.order.manage'],
    'self',
    false,
  );
  try {
    const doc = load('panel.cellgrid'),
      primary = doc.datasets[0],
      secondary = structuredClone(primary);
    secondary.id = 'summaryRows';
    doc.datasets.push(secondary);
    doc.layout.dataset = secondary.id;
    for (const [ds, east, west] of [
      [primary, 125, 255],
      [secondary, 175, 355],
    ] as const) {
      const key = id();
      ds.filters[0].value.value = key;
      for (const [client, region, amount] of [
        [reader.page.request, 'East', east],
        [reader.page.request, 'West', west],
        [request, 'East', 975],
      ] as const) {
        await post(client, '/api/dynamic/e2et_order/create', {
          e2et_order_title: key,
          e2et_order_remark: region,
          e2et_order_desc: '按本人',
          e2et_order_amount: amount,
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
        });
      }
    }
    const { pid } = await save(request, id(), doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const client = reader.page;
    const catalog = await (await client.request.get('/api/report-library')).json();
    expect(catalog.data.find((r: { pid: string }) => r.pid === pid).panel ?? null).toBeNull();
    await client.goto('/reports/view/' + pid);
    const panel = client.getByTestId('global-panel'),
      view = client.getByTestId('sealed-preview');
    for (const [area, first, second] of [
      ['East', '125', '175'],
      ['West', '255', '355'],
    ]) {
      await panel.getByRole('button', { name: area }).click({ timeout: 25000 });
      await expect(view).toContainText(first, { timeout: 15000 });
      await expect(view).not.toContainText('975');
      await expect(view).not.toContainText(area === 'East' ? 'West' : 'East');
      await view.getByRole('button', { name: /向后翻页|Forward/ }).click();
      await expect(view).toContainText(second, { timeout: 15000 });
      await expect(view).not.toContainText('975');
      await expect(view).not.toContainText(area === 'East' ? 'West' : 'East');
    }
  } finally {
    await reader.context.close();
  }
};

export const checkNC02DragBrushDrillDownRefreshLive: Scenario = async ({ page, request }) => {
  await page.setViewportSize({ width: 1630, height: 1100 });
  const { pid, order } = await regionalChart(request);
  await page.goto('/reports/view/' + pid);
  await sealBlock(page);
  const board = page.getByTestId('native-board'),
    charts = board.getByTestId('native-chart'),
    bars = charts.first(),
    pie = charts.nth(1),
    area = charts.last();
  await expect(charts).toHaveCount(3, { timeout: 15000 });
  const marks = bars.locator('[data-mark] rect');
  await expect(marks).toHaveCount(3);
  await bars.scrollIntoViewIfNeeded();
  const a = (await marks.first().boundingBox())!,
    b = (await marks.nth(1).boundingBox())!;
  await page.mouse.move(a.x + 4, a.y + a.height - 5);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 4, b.y + b.height - 30, { steps: 10 });
  await page.mouse.up();
  await expect(pie.locator('[data-mark]')).toHaveCount(2);
  await expect(area.locator('[data-mark]')).toHaveCount(2);
  const panel = page.getByTestId('global-panel');
  await expect(panel.getByRole('button', { name: 'East' })).toBeDisabled();
  await board.screenshot({ path: test.info().outputPath('native-brush.png') });
  await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
  await bars.getByRole('button', { name: /下钻|Drill down/ }).click();
  await bars.getByRole('button', { name: /East.*325/ }).click();
  await expect(pie.locator('[data-mark]')).toHaveCount(2);
  await expect(area.getByRole('button', { name: /Retail.*125/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'East' })).toBeEnabled();
  await board.screenshot({ path: test.info().outputPath('native-drill.png') });
  await bars.getByRole('button', { name: /返回全部|All levels/ }).click();
  await pie.locator('[data-mark] path').first().click({ timeout: 5000 });
  await expect(marks).toHaveCount(1);
  await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
  await area.locator('[data-mark] circle').last().click({ timeout: 5000 });
  await expect(pie.locator('[data-mark]')).toHaveCount(1);
  await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
  await order('East', 'Direct', 75);
  await board.getByRole('button', { name: /刷新图表|Refresh charts/ }).click();
  await expect(bars.getByRole('button', { name: /East.*400/ })).toBeVisible();
  await expect(
    page.getByTestId('block-art').getByRole('button', { name: /East.*325/ }),
  ).toBeVisible();
  await board.screenshot({ path: test.info().outputPath('native-live.png') });
  await bars.getByRole('button', { name: /East.*400/ }).click();
  await expect(panel.getByRole('button', { name: 'East' })).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByTestId('block-art').getByRole('button', { name: /East.*400/ }),
  ).toBeVisible({ timeout: 15000 });
};

export const checkNC03ChartRefreshRechecksReaderScopeOwnership: Scenario = async ({
  page,
  browser,
  request,
}) => {
  const user = await actor(
    page,
    browser,
    ['model.e2et_order.create', 'model.e2et_order.read', 'e2et.order.read', 'e2et.order.manage'],
    'self',
    false,
  );
  try {
    const self = user.page.request,
      code = id(),
      doc = load('charts.cellgrid');
    doc.datasets[0].filters[0].value.value = code;
    // This dataset is only used by a live chart, not by a sheet or relation.
    doc.datasets.push({ ...structuredClone(doc.datasets[0]), id: 'chartOnly' });
    doc.charts[0].dataset = 'chartOnly';
    async function add(client: APIRequestContext, team: string, amount: number) {
      await post(client, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_remark: 'East',
        e2et_order_desc: team,
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      });
    }
    await add(self, 'Stores', 125);
    await add(request, 'PrivateChannel', 900);
    const { pid } = await save(request, id(), doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const seal = async () => {
      const res = await self.post('/api/report-runs', {
        headers: { 'Idempotency-Key': id() },
        data: {
          pid,
          revision: 1,
          publication: 1,
          parameters: {},
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
        },
      });
      const job = (await res.json()).data;
      expect(job?.state).toBe('SUCCEEDED');
      return '/api/report-runs/' + job.runId;
    };
    const run = await seal();
    const read = async () => {
      const res = await self.get(run + '/charts');
      expect(res.ok()).toBeTruthy();
      expect(res.headers()['cache-control']).toContain('no-store');
      const data = (await res.json()).data;
      expect(JSON.stringify(data)).not.toContain('PrivateChannel');
      expect(JSON.stringify(data)).not.toContain(code);
      expect(data.charts[0].spec.dataset).toBe('chartOnly');
      expect(data.charts[0].leaves).toEqual(data.charts[1].leaves);
      return data.charts[0].leaves;
    };
    expect(await read()).toEqual([
      { path: ['East', 'Stores'], count: 1, value: '125', channels: {} },
    ]);
    expect((await request.get(run + '/charts')).status()).toBe(404);
    await add(self, 'Direct', 35);
    expect(await read()).toHaveLength(2);
    await post(self, run + '/revoke', {});
    expect((await self.get(run + '/charts')).status()).toBe(410);
    const next = await seal();
    await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
    expect((await self.get(next + '/charts')).status()).toBe(403);
  } finally {
    await user.context.close();
  }
};

export const checkNC04NativeBrushAndMultiSelectDashboard: Scenario = async ({ page, request }) => {
  await page.setViewportSize({ width: 1660, height: 1200 });
  const code = id(),
    doc = load('charts.block');
  const regions = ['East', 'North', 'West'];
  for (const [i, region] of regions.entries())
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: 'Direct',
      e2et_order_amount: 100 * (i + 1),
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  doc.datasets[0].filters[0].value.value = code;
  const field = 'e2et_order_remark',
    group = 'sales';
  const dash = await post(request, '/api/dashboards', {
    title: '区域筛选',
    scope: 'personal',
    layoutConfig: { columns: 12, rowHeight: 60, gap: 10 },
    widgets: [
      {
        id: 'filter',
        type: 'smart-filter-bar',
        x: 0,
        y: 0,
        w: 12,
        h: 2,
        title: '销售看板',
        config: {
          title: '销售看板',
          linkage: { enabled: true, groupId: group, emitFilter: true, receiveFilter: true },
          filterFields: [
            {
              id: 'area',
              field,
              type: 'multi-select',
              label: '联动区域',
              options: regions.map((value) => ({ value, label: value })),
            },
          ],
        },
      },
    ],
  });
  await post(request, '/api/dashboards/' + dash.pid + '/publish', {});
  doc.panel.dashboard = { pid: dash.pid, group, field, parameter: 'region' };
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const dashboard = page.getByTestId('linked-dashboard');
  await test.step('UX03 read and filter the primary chart before opening run history', async () => {
    const reader = page.getByTestId('reader-query');
    const first = reader.getByTestId('native-chart').first();
    const marks = first.locator('[data-mark] rect');
    await expect(marks).toHaveCount(3, { timeout: 25000 });
    await expect(first.locator('dl')).toContainText('East100');
    const board = reader.getByTestId('native-board');
    await expect(board.getByTestId('native-chart')).toHaveCount(2);
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect
      .poll(async () => (await first.getByTestId('native-plot').boundingBox())?.y)
      .toBeLessThanOrEqual(400);
    const layout = board.getByTestId('chart-layout');
    await layout.click();
    await expect(board.getByTestId('native-chart')).toHaveCount(3);
    await layout.click();
    const tools = page.getByRole('button', { name: /更多工具|More tools/ });
    await tools.click();
    await expect(board.getByTestId('metric-comparison')).toBeVisible();
    await page.getByRole('button', { name: /收起工具|Hide tools/ }).click();
    await expect(board.getByTestId('metric-comparison')).toBeHidden();
    await expect(first.locator('[data-mark] rect')).toHaveCount(3);
    const eastColor = await first
      .locator('[data-mark][aria-label*="East"] rect')
      .getAttribute('fill');
    expect(eastColor).toBeTruthy();
    await expect(board.locator('[data-mark][aria-label*="East"] path')).toHaveAttribute(
      'fill',
      eastColor!,
    );
    await expect(first.getByTestId('native-plot')).toBeInViewport({ ratio: 0.99 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(first.locator('dl')).toBeInViewport({ ratio: 0.99 });
    const dock = page.getByRole('navigation', { name: /阅读导航|Reading navigation/ });
    await expect(dock).toBeInViewport({ ratio: 0.99 });
    await expect(dock.getByRole('button')).toHaveCount(4);
    expect(
      await dock
        .getByRole('button')
        .evaluateAll((items) => items.every((el) => el.clientWidth >= 44 && el.clientHeight >= 44)),
    ).toBe(true);
    await dock.getByRole('button', { name: /结果|Results/ }).click();
    await expect(first.getByTestId('native-plot')).toBeInViewport({ ratio: 0.99 });
    await dock.getByRole('button', { name: /筛选|Filters/ }).click();
    await expect(page.getByTestId('global-panel')).toBeInViewport();
    await dock.getByRole('button', { name: /顶部|Top/ }).click();
    const east = dashboard.getByRole('button', { name: 'East', exact: true });
    await east.click();
    await expect(east).toHaveAttribute('aria-pressed', 'true');
    await expect(marks).toHaveCount(1, { timeout: 15000 });
    await expect(first.locator('dl')).toHaveText('East100');
    await expect(first.locator('[data-mark] rect')).toHaveAttribute('fill', eastColor!);
    await expect(board.getByTestId('scope-breakdown')).toContainText('East');
    await expect(reader.getByTestId('readable-detail')).toContainText('East');
    await expect(reader.getByTestId('readable-detail')).not.toContainText('West');
    await east.click();
    await expect(marks).toHaveCount(3, { timeout: 15000 });
    await page.setViewportSize({ width: 1660, height: 1200 });
  });
  await sealBlock(page);
  const charts = page.getByTestId('native-chart'),
    marks = charts.first().locator('[data-mark] rect');
  await expect(marks).toHaveCount(3, { timeout: 15000 });
  await expect(dashboard.getByRole('button', { name: 'West' })).toBeVisible();
  await charts.first().scrollIntoViewIfNeeded();
  const a = (await marks.first().boundingBox())!,
    b = (await marks.nth(1).boundingBox())!;
  await page.mouse.move(a.x + 2, a.y + a.height - 3);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 3, b.y + 2, { steps: 12 });
  await page.mouse.up();
  await expect(dashboard.locator('[aria-pressed=true]')).toHaveCount(2);
  await expect(charts.nth(1).locator('[data-mark]')).toHaveCount(2);
  await test.step('R8 presentation preserves a report brush and emits back into the panel', async () => {
    await dashboard.getByTestId('screen-open').click();
    const presentation = page.getByTestId('big-screen-mode');
    await expect(presentation.locator('[aria-pressed=true]')).toHaveCount(2);
    const hit = presentation.locator('[aria-pressed=true]').first();
    const removed = await hit.innerText();
    await hit.click();
    await expect(presentation.locator('[aria-pressed=true]')).toHaveCount(1);
    await presentation.getByTestId('big-screen-exit').click();
    await expect(marks).toHaveCount(1);
    await dashboard.getByRole('button', { name: removed.trim(), exact: true }).click();
    await expect(marks).toHaveCount(2);
  });
  await dashboard.locator('[aria-pressed=true]').first().click();
  await expect(marks).toHaveCount(1);
  await expect(charts.last().locator('[data-mark]')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('native-dashboard.png') });
  await dashboard.locator('[aria-pressed=true]').first().click();
  await expect(marks).toHaveCount(3);
  const single = page.getByTestId('global-panel').locator('.reader-single');
  await single.locator('summary').click();
  const area = single
    .locator('fieldset')
    .filter({ hasText: /销售区域/ })
    .first();
  const east = area.getByRole('button', { name: 'East', exact: true });
  await dashboard.getByRole('button', { name: 'East' }).click();
  await dashboard.getByRole('button', { name: 'West' }).click();
  await expect(east).toHaveAttribute('aria-pressed', 'false');
  await dashboard.getByTestId('screen-open').click();
  const screen = page.getByTestId('big-screen-mode');
  await screen.getByRole('button', { name: 'West', exact: true }).click();
  await screen.getByTestId('big-screen-exit').click();
  await expect(east).toHaveAttribute('aria-pressed', 'true');
  await expect(marks).toHaveCount(1);
  await area.getByRole('button', { name: 'West', exact: true }).click();
  await expect(dashboard.locator('[aria-pressed=true]')).toHaveText('West');
  await expect(marks).toHaveCount(1, { timeout: 5000 });
  await expect(charts.first()).toContainText('300', { timeout: 5000 });
  const selectedWest = area.getByRole('button', { name: 'West', exact: true });
  await expect(selectedWest).toHaveAttribute('aria-pressed', 'true');
  await expect(selectedWest).toHaveCSS('background-color', 'rgb(39, 90, 231)');
  await expect(selectedWest).toHaveCSS('color', 'rgb(255, 255, 255)');
  await test.step('Keep the reader’s paper view through mobile dashboard queries', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    const paper = page.getByRole('button', { name: /纸面排版|Paper layout/ });
    await expect(paper).toHaveAttribute('aria-pressed', 'false');
    await paper.click();
    await expect(marks).toHaveCount(1);
    await dashboard.getByRole('button', { name: 'East', exact: true }).click();
    await expect(marks).toHaveCount(2);
    await expect(paper).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /更多工具|More tools/ }).click();
    await dashboard.getByTestId('screen-open').click();
    await screen.getByRole('button', { name: 'West', exact: true }).click();
    await screen.getByTestId('big-screen-exit').click();
    await expect(east).toHaveAttribute('aria-pressed', 'true');
    await expect(marks).toHaveCount(1);
  });
};

export const checkPP03PersonalQueriesStayPrivateAndFive: Scenario = async ({
  page,
  browser,
  request,
}) => {
  const user = await actor(
    page,
    browser,
    ['model.e2et_order.create', 'model.e2et_order.read', 'e2et.order.read', 'e2et.order.manage'],
    'self',
    false,
  );
  try {
    const self = user.page.request,
      code = id(),
      doc = load('charts.cellgrid');
    doc.datasets[0].filters[0].value.value = code;
    for (let i = 0; i < 5; i++) {
      const parameter = 'level' + i;
      doc.parameters.push({
        id: parameter,
        label: '层级' + i,
        kind: 'text',
        input: 'user',
        required: false,
      });
      doc.panel.controls.push({
        parameter,
        span: 1,
        widget: 'lookup',
        lookup: {
          dataset: 'main',
          valueField: 'e2et_order_desc',
          labelField: 'e2et_order_desc',
          ...(i ? { dependsOn: 'level' + (i - 1), filterField: 'e2et_order_desc' } : {}),
        },
      });
    }
    async function add(client: APIRequestContext, team: string) {
      await post(client, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_remark: 'East',
        e2et_order_desc: team,
        e2et_order_amount: 1,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      });
    }
    await add(request, 'PrivateChannel');
    for (let i = 0; i < 21; i++) await add(self, 'Store' + String(i).padStart(2, '0'));
    const { pid } = await save(request, id(), doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const data = {
      report: { pid, revision: 1, publication: 1 },
      query: { parameter: 'level0', search: '', parents: [], page: 0 },
    };
    const rows = await post(self, '/api/report-library/options', data);
    expect(rows.rows).toHaveLength(20);
    expect(rows.more).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('PrivateChannel');
    expect(
      (
        await post(self, '/api/report-library/options', {
          ...data,
          query: { ...data.query, page: 1 },
        })
      ).rows.map((x: { value: string }) => x.value),
    ).toEqual(['Store20']);
    const path = '/api/user-preferences/report.plans.' + pid + '.1.1';
    expect(
      (
        await request.put(path, {
          data: { value: { version: 1, items: [{ name: 'private', pinned: false, values: {} }] } },
        })
      ).ok(),
    ).toBeTruthy();
    expect((await (await self.get(path)).json()).data.value).toBeNull();
    await user.page.goto('/reports/view/' + pid);
    const panel = user.page.getByTestId('global-panel');
    const pickers = panel.getByTestId('option-picker');
    await expect(pickers).toHaveCount(1, { timeout: 20000 });
    const firstPage = pickers.first();
    await expect(firstPage.getByLabel('Store19')).toBeVisible();
    await add(self, 'BeforeFirstPage');
    const cursor = user.page.waitForRequest(
      (r) =>
        r.url().endsWith('/api/report-library/options') &&
        r.method() === 'POST' &&
        r.postDataJSON().query.page === 1,
    );
    await firstPage.getByRole('button', { name: /下一页|Next/ }).click();
    expect((await cursor).postDataJSON().query.after).toEqual({
      label: 'Store19',
      value: 'Store19',
    });
    await expect(firstPage.getByLabel('Store20')).toBeVisible();
    await expect(firstPage.getByRole('radio')).toHaveCount(1);
    await firstPage.getByRole('button', { name: /上一页|Previous/ }).click();
    await expect(firstPage.getByLabel('BeforeFirstPage')).toBeVisible();
    await firstPage.getByRole('searchbox').fill('privatechannel');
    await expect(firstPage).toContainText(/无匹配项|No matches/);
    await firstPage.getByRole('searchbox').fill('');
    await pickers.first().getByLabel('Store00').check();
    await pickers.first().getByLabel('Store01').check();
    for (let i = 1; i < 5; i++) {
      const child = pickers.nth(i);
      await expect(child.getByRole('radio')).toHaveCount(1);
      await child.getByLabel('Store01').check();
    }
    const queries = panel.getByTestId('personal-queries');
    await queries.locator('summary').click();
    await queries.getByLabel(/方案名称|Query name/).fill('五级门店');
    await queries.getByRole('button', { name: /保存当前条件|Save filters/ }).click();
    const saved = queries.getByRole('button', { name: '五级门店', exact: true });
    await expect(saved).toBeVisible();
    await pickers.first().getByLabel('Store02').check();
    await expect(pickers).toHaveCount(2);
    await expect(pickers.nth(1).getByLabel('Store02')).not.toBeChecked();
    await saved.click();
    await expect(pickers).toHaveCount(5, { timeout: 15000 });
    await expect(pickers.last().getByLabel('Store01')).toBeChecked();
    await expect(pickers.nth(1).getByLabel('Store02')).toHaveCount(0);
    const snapshot = (await (await self.get(path)).json()).data.value;
    expect(snapshot.items[0].values.level4).toBe('Store01');
    expect((await (await request.get(path)).json()).data.value.items[0].name).toBe('private');
    await pickers.first().getByLabel('Store00').check();
    await expect(pickers).toHaveCount(2);
    snapshot.items[0].values.level4 = 'PrivateChannel';
    snapshot.version++;
    expect((await self.put(path, { data: { value: snapshot } })).ok()).toBeTruthy();
    await queries.getByRole('button', { name: /重新读取|Reload queries/ }).click();
    await saved.click();
    await expect(queries.getByRole('alert')).toContainText(/失效条件|no longer available/);
    await expect(pickers).toHaveCount(2);
    await expect(pickers.first().getByLabel('Store00')).toBeChecked();
    await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
    expect((await self.post('/api/report-library/options', { data })).status()).toBe(403);
  } finally {
    await user.context.close();
  }
};

export const checkDS05AlignFiveBusinessFactsWithUnequal: Scenario = async ({ page, request }) => {
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_amount: 1,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  const source = async (name: string, count: number, unit: number) => {
    const queryCode = id();
    const cols = ['seq', 'customer', 'amount'];
    await post(request, '/api/meta/named-queries', {
      code: queryCode,
      title: name,
      status: 'published',
      resourceCode: 'e2et_order',
      actionCode: 'read',
      fromSql:
        'SELECT pid,i AS seq,((i-1)%2+1) AS customer,e2et_order_amount * ' +
        unit +
        ' * i AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,' +
        count +
        ") AS series(i) WHERE e2et_order_title = '" +
        code +
        "'",
      fields: cols.map((fieldCode) => ({
        fieldCode,
        columnExpr: fieldCode,
        dataType: 'number',
        operators: ['eq'],
        sortable: true,
      })),
    });
    const d = block({ kind: 'namedQuery', queryCode, args: [] }, 'seq', 'amount');
    d.datasets[0].fields = cols.map((id) => ({
      id,
      label: id === 'amount' ? name : id,
      type: id === 'amount' ? 'decimal' : 'integer',
      nullable: false,
    }));
    return d;
  };
  await reconcileFiveFacts(page, request, code, source);
};
