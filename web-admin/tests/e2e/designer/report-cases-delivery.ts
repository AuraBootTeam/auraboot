import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  preview,
  seed,
  actor,
  sealBlock,
  orderEntry,
  publishEntry,
  adminApi,
  regionalChart,
} from './report-dataset-support';

export const checkAC02MapRoutesAndDirectedFlowsCross: Scenario = async ({ request, page }) => {
  const doc = load('charts.block'),
    code = id(),
    ds = doc.datasets[0];
  for (const [region, amount, qty] of [
    ['East', 13, 1],
    ['West', 10, 359],
    ['North', 15, 2],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: 'Zone' + region,
      e2et_order_amount: amount,
      e2et_order_qty: qty,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  ds.filters[0].value.value = code;
  ds.source = { kind: 'namedQuery', queryCode: code, args: [] };
  for (const field of ['longitude', 'destination']) {
    ds.fields.push({ id: field, type: 'decimal', label: field, nullable: true });
  }
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    fromSql:
      "SELECT pid,e2et_order_title,e2et_order_remark,e2et_order_desc,e2et_order_amount,e2et_order_qty - 180 AS longitude,180 - e2et_order_qty AS destination FROM mt_e2et_order WHERE e2et_order_title='" +
      code +
      "'",
    fields: ds.fields.map((f: { id: string; type: string }) => ({
      fieldCode: f.id,
      columnExpr: f.id,
      dataType: f.type === 'decimal' ? 'number' : f.type,
      sortable: true,
      operators: ['eq'],
    })),
  });
  doc.panel.rules = [];
  const y = 'e2et_order_amount',
    x = 'longitude';
  doc.charts = ['track', 'flow'].map((mark) => ({
    ...doc.charts[0],
    id: mark,
    title: mark === 'track' ? 'Pacific route' : 'Crossing direction',
    mark,
    channels: mark === 'track' ? { x, y, order: y } : { x, y, toX: 'destination', toY: y },
  }));
  const { pid } = await save(request, code, doc);
  await page.goto('/report-designer/' + pid);
  await sealBlock(page);
  const board = page.getByTestId('native-board'),
    tiles = board.getByTestId('native-chart');
  await expect(tiles).toHaveCount(2);
  const route = tiles.first(),
    flow = tiles.last();
  await expect(route.locator('[data-mark]')).toHaveCount(3);
  const points = await route.locator('polyline').getAttribute('points');
  const xs = points!.split(' ').map((pair) => Number(pair.split(',')[0]));
  expect(xs).toHaveLength(3);
  expect(xs[1] - xs[0]).toBeCloseTo((2 * 196) / 5);
  expect(xs[2] - xs[1]).toBeCloseTo(196 / 5);
  const lines = await flow
    .locator('[data-mark] line')
    .evaluateAll((nodes) =>
      nodes.map((node) => Number(node.getAttribute('x2')) - Number(node.getAttribute('x1'))),
    );
  expect(lines).toHaveLength(3);
  for (const [i, dx] of lines.sort((a, b) => a - b).entries())
    expect(dx).toBeCloseTo(([-4, -2, 2][i] * 196) / 5);
  const arrows = await flow
    .locator('[data-mark] path[transform]')
    .evaluateAll((nodes) =>
      nodes.map((n) => n.getAttribute('transform')?.split('rotate(')[1].split(')')[0]),
    );
  expect(arrows.sort()).toEqual(['0', '180', '180']);
  const file = page.waitForEvent('download');
  await route.getByRole('button', { name: /导出图形 SVG|Export SVG/ }).click();
  expect(readFileSync(await (await file).path(), 'utf8')).toContain('points="' + points + '"');
  await board.screenshot({ path: test.info().outputPath('dateline.png') });
  await route.locator('[data-mark]').first().locator('circle').click();
  await expect(flow.locator('[data-mark]')).toHaveCount(1);
  await expect(flow.locator('[data-mark]')).toContainText('West');
};

export const checkAC03ImportCodedAdministrativeLevelsPublishDrill: Scenario = async ({
  request,
  page,
}) => {
  const doc = load('charts.block'),
    code = id();
  doc.panel.rules = [];
  doc.datasets[0].filters[0].value.value = code;
  for (const [district, amount] of [
    ['330102', 15],
    ['330106', 30],
    ['unknown', 5],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: '330100',
      e2et_order_desc: district,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_type: 'normal',
      e2et_order_status: 'draft',
    });
  }
  const { pid } = await save(request, code, doc);
  await page.goto('/report-designer/' + pid);
  const setup = page.getByTestId('chart-designer');
  await setup.locator('summary').first().click({ timeout: 30000 });
  await setup.getByRole('button', { name: /区域地图|Regions/ }).click();
  await setup.getByTestId('boundary-key').selectOption('adcode');
  // Codes identify Hangzhou and two districts. Rectangles are schematic test geometry.
  const upload = async (rows: [number, string][]) =>
    setup.locator('input[type=file]').setInputFiles({
      name: 'districts.geojson',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          type: 'FeatureCollection',
          features: rows.map(([adcode, name], i) => ({
            type: 'Feature',
            properties: { adcode, name },
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [119 + i, 29],
                  [120 + i, 29],
                  [120 + i, 30],
                  [119 + i, 30],
                  [119 + i, 29],
                ],
              ],
            },
          })),
        }),
      ),
    });
  await upload([[330100, '杭州市']]);
  await expect(setup.getByTestId('boundary-summary')).toContainText('330100');
  await expect(setup.getByTestId('native-plot')).toContainText('杭州市');
  await setup.getByTestId('boundary-level').selectOption('e2et_order_desc');
  await upload([
    [330102, '上城区'],
    [330106, '西湖区'],
  ]);
  await expect(setup.getByTestId('boundary-summary')).toContainText('330106');
  await expect(setup.getByTestId('native-plot')).toContainText('西湖区');
  await upload([
    [330102, '上城区'],
    [330102, '西湖区'],
  ]);
  await expect(setup.getByRole('alert')).toContainText(/未替换边界|Boundaries unchanged/);
  await expect(setup.getByTestId('boundary-summary')).toContainText('330106');
  await expect(setup.getByTestId('native-plot')).toContainText('西湖区');
  await setup.getByTestId('boundary-level').selectOption('e2et_order_remark');
  await expect(setup.getByTestId('boundary-summary')).toContainText('330100');
  await page.getByRole('button', { name: /重新编译|Recompile/ }).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await page.getByRole('button', { name: /保存报表|Save report/ }).click();
  await expect
    .poll(
      async () => (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
    )
    .toBe(2);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    expected: 0,
    revision: 2,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const keyWarnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('same key'))
      keyWarnings.push(message.text());
  });
  const run = await sealBlock(page);
  const area = page.getByTestId('native-board').getByTestId('native-chart').first();
  const marks = area.locator('[data-mark]');
  await expect(marks).toHaveCount(1);
  await expect(marks.first()).toHaveAccessibleName(/330100.*50/);
  await expect(marks.first()).toContainText('杭州市');
  await area.getByRole('button', { name: /下钻|Drill down/ }).click();
  await marks.first().locator('path').click();
  await expect(marks).toHaveCount(2);
  await expect(area.getByTestId('native-plot')).toContainText('西湖区');
  await expect(area.getByTestId('native-plot')).not.toContainText('杭州市');
  await expect(area.getByTestId('missing-boundaries')).toContainText('1 / 3 · unknown');
  await area.locator('summary').click();
  await expect(
    area.locator('details').getByRole('button', { name: /上城区.*330102.*15/ }),
  ).toBeVisible();
  await expect(area.getByRole('button', { name: /unknown.*5/ })).toBeVisible();
  await expect(area.getByRole('button', { name: '杭州市' })).toBeVisible();
  await area.screenshot({ path: test.info().outputPath('districts.png') });
  const download = page.waitForEvent('download');
  await area.getByRole('button', { name: /导出图形 SVG|Export SVG/ }).click();
  const svg = readFileSync(await (await download).path(), 'utf8');
  expect(svg).toContain('上城区');
  expect(svg).toContain('330102');
  expect(svg).not.toContain('杭州市');
  await marks.filter({ hasText: '上城区' }).locator('path').click();
  const sibling = page
    .getByTestId('native-board')
    .getByTestId('native-chart')
    .last()
    .locator('[data-mark]');
  await expect(sibling).toHaveCount(1);
  await expect(sibling).toHaveAccessibleName(/330102.*15/);
  await area.getByRole('button', { name: /返回全部|All levels/ }).click();
  await expect(marks).toHaveCount(1);
  await expect(marks.first()).toContainText('杭州市');
  await expect(area.getByTestId('missing-boundaries')).toHaveCount(0);
  expect(keyWarnings.filter((message) => message.includes(run.runId))).toEqual([]);
};

export const checkAC04ConfigureASparseHeatmapBrushExact: Scenario = async ({ page, request }) => {
  await page.setViewportSize({ width: 1560, height: 1100 });
  const code = id(),
    doc = load('charts.block');
  doc.datasets[0].filters[0].value.value = code;
  doc.panel.rules = [];
  for (const [region, channel, value] of [
    ['East', 'Direct', 10],
    ['East', 'Store', 90],
    ['North', 'Direct', 20],
    ['North', 'Store', 30],
    ['West', 'Web', 0],
    ['Z1', 'Z1', 5],
    ['Z2', 'Z2', 1],
    ['Z3', 'Z3', 2],
    ['Z4', 'Z4', 500],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: channel,
      e2et_order_amount: value,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  const { pid } = await save(request, code, doc);
  await page.goto('/report-designer/' + pid);
  const setup = page.getByTestId('chart-designer');
  await setup.locator('summary').first().click({ timeout: 30000 });
  await setup.getByRole('button', { name: /热力图|Heat map/ }).click();
  await expect(setup.getByTestId('heat-matrix')).toBeVisible();
  await expect(setup.getByLabel(/热力行|Heatmap rows/)).toHaveValue('e2et_order_remark');
  await expect(setup.getByLabel(/热力列|Heatmap columns/)).toHaveValue('e2et_order_desc');
  await page.getByRole('button', { name: /重新编译|Recompile/ }).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await page.getByRole('button', { name: /保存报表|Save report/ }).click();
  await expect
    .poll(
      async () => (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
    )
    .toBe(2);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    expected: 0,
    revision: 2,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  await sealBlock(page);
  const board = page.getByTestId('native-board'),
    tiles = board.getByTestId('native-chart');
  const heat = tiles.first(),
    matrix = heat.getByTestId('heat-matrix'),
    peer = tiles.last().locator('[data-mark]');
  await expect(matrix).toBeVisible();
  await expect(matrix.locator('[data-mark]')).toHaveCount(8);
  await expect(matrix.locator('[data-empty]')).toHaveCount(28);
  await expect(matrix.getByRole('button', { name: /West \/ Web.* 0$/ })).toBeVisible();
  await heat.screenshot({ path: test.info().outputPath('heatmap.png') });
  const east = matrix.getByRole('button', { name: /East \/ Direct.* 10$/ }),
    north = matrix.getByRole('button', { name: /North \/ Direct.* 20$/ });
  await east.click();
  await expect(peer).toHaveCount(1);
  await expect(peer).toHaveAccessibleName(/East.* 10$/);
  await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
  await heat.scrollIntoViewIfNeeded();
  const a = (await east.locator('rect').boundingBox())!,
    b = (await north.locator('rect').boundingBox())!;
  await page.mouse.move(a.x + 5, a.y + 5);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 5, b.y + b.height - 5, { steps: 8 });
  await page.mouse.up();
  await expect(peer).toHaveCount(2);
  await expect(peer.nth(0)).toHaveAccessibleName(/East.* 10$/);
  await expect(peer.nth(1)).toHaveAccessibleName(/North.* 20$/);
  await expect(matrix.locator('[aria-pressed=true]')).toHaveCount(2);
  const action = (name: RegExp) => page.getByRole('button', { name }).first();
  await action(/保存与分享现场|Save or share view/).click();
  await action(/复制现场链接|Copy view link/).click();
  const url = await page.getByRole('dialog').getByRole('textbox').inputValue();
  await page.goto('about:blank');
  await page.goto(url);
  await action(/核对分享现场|Review shared view/).click();
  await action(/按我的权限重新查询|Requery with my access/).click();
  await expect(matrix.locator('[aria-pressed=true]')).toHaveCount(2, { timeout: 20000 });
  await expect(peer).toHaveCount(2);
  await expect(peer.nth(0)).toHaveAccessibleName(/East.* 10$/);
  await expect(peer.nth(1)).toHaveAccessibleName(/North.* 20$/);
  await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
  await heat.getByRole('button', { name: /行下一页|Rows next/ }).click();
  await expect(matrix.locator('[data-mark]')).toHaveCount(0);
  await heat.getByRole('button', { name: /列下一页|Columns next/ }).click();
  await expect(matrix.getByRole('button', { name: /Z4 \/ Z4.* 500$/ })).toBeVisible();
  const file = page.waitForEvent('download');
  await heat.getByRole('button', { name: /导出图形 SVG|Export SVG/ }).click();
  const svg = readFileSync(await (await file).path(), 'utf8');
  expect(svg).toContain('Z4 / Z4');
  expect(svg).not.toContain('East / Direct');
  await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
  await heat.getByRole('button', { name: /下钻|Drill down/ }).click();
  await east.click();
  await expect(heat.locator('[data-mark]')).toHaveCount(2);
  await expect(heat.getByRole('button', { name: /Store.* 90$/ })).toBeVisible();
  await heat.getByRole('button', { name: /返回全部|All levels/ }).click();
  await expect(east).toBeVisible();
};

export const checkSC01ArrangeAndGroupChartTilesRotate: Scenario = async ({ page, request }) => {
  const doc = load('charts.block'),
    code = id();
  doc.datasets[0].filters[0].value.value = code;
  for (const [region, amount] of [
    ['North', 100],
    ['South', 200],
  ])
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: 'A',
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  const { pid } = await save(request, code, doc);
  await page.setViewportSize({ width: 1650, height: 1120 });
  await page.goto('/report-designer/' + pid);
  const designer = page.getByTestId('chart-designer');
  await designer.locator('summary').click({ timeout: 30000 });
  await designer.getByRole('button', { name: /设计大屏|Design screen/ }).click();
  const editor = page.getByTestId('stage-editor'),
    tiles = editor.locator('[data-frame]');
  await expect(tiles).toHaveCount(3);
  await editor.getByLabel(/轮播秒数|Interval/).fill('3');
  await editor.getByLabel(/大屏主题|Screen theme/).selectOption('ocean');
  await editor.getByLabel(/切换动效|Transition/).selectOption('slide');
  await tiles.nth(2).scrollIntoViewIfNeeded();
  const box = (await tiles.nth(2).boundingBox())!;
  await page.mouse.move(box.x + 32, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7 + 32, box.y + 20, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await editor.getByLabel('X', { exact: true }).inputValue()))
    .toBeGreaterThan(0);
  await tiles.first().click();
  await tiles.nth(1).click({ modifiers: ['Shift'] });
  await editor.getByRole('button', { name: /组合组件|Group tiles/ }).click();
  await editor.getByLabel(/移至页|Move to page/).selectOption('2');
  await expect(tiles).toHaveCount(2);
  await editor.screenshot({ path: test.info().outputPath('stage-editor.png') });
  await page.getByRole('button', { name: /重新编译|Recompile/ }).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await page.getByRole('button', { name: /保存报表|Save report/ }).click();
  await expect
    .poll(
      async () => (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
    )
    .toBe(2);
  const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl.stage;
  expect(saved.items.map((r: { page: number }) => r.page)).toEqual([2, 2, 1]);
  expect(saved.items[0].bundle).toBe(1);
  expect(saved.items[1].bundle).toBe(1);
  expect(saved.items[2].x).toBeGreaterThan(0);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 2,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  await sealBlock(page);
  const view = page.getByTestId('stage-view'),
    cards = view.locator('[data-tile]');
  await expect(view).toHaveAttribute('data-page', '1', { timeout: 18000 });
  await expect(view).toHaveAttribute('data-page', '2', { timeout: 8500 });
  await view.getByRole('button', { name: /暂停轮播|Pause rotation/ }).click();
  await expect(cards).toHaveCount(2);
  await expect
    .poll(
      async () => (await cards.nth(1).boundingBox())!.x - (await cards.first().boundingBox())!.x,
    )
    .toBeGreaterThan(200);
  await view.screenshot({ path: test.info().outputPath('stage-wide.png') });
  const linkedRun = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/api/report-runs'),
  );
  await cards.first().locator('[data-mark] rect').first().click();
  expect((await linkedRun).ok()).toBeTruthy();
  await expect(view.getByRole('button', { name: /恢复轮播|Resume rotation/ })).toBeVisible({
    timeout: 15000,
  });
  await expect(cards.nth(1).locator('[data-mark]')).toHaveCount(1);
  const refresh = page.waitForResponse((r) => r.url().endsWith('/charts') && r.ok());
  await page.getByRole('button', { name: /刷新图表|Refresh charts/ }).click();
  await refresh;
  await expect(view).toHaveAttribute('data-page', '2');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(
      async () => (await cards.nth(1).boundingBox())!.y - (await cards.first().boundingBox())!.y,
    )
    .toBeGreaterThan(100);
  await expect
    .poll(async () => view.evaluate((e) => e.scrollWidth - e.clientWidth))
    .toBeLessThan(2);
  await cards.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('stage-mobile.png') });
  await view.getByRole('button', { name: /恢复轮播|Resume rotation/ }).click();
  await expect(view).toHaveAttribute('data-page', '1', { timeout: 8500 });
};

export const checkPV01DragMeasuresAndDimensionsPivotTotals: Scenario = async ({
  page,
  request,
}) => {
  const code = id(),
    doc = load('charts.block');
  doc.datasets[0].grain.push('e2et_order_amount');
  doc.datasets[0].filters[0].value.value = code;
  const rows = [
    ['East', 'Online', 100],
    ['East', 'Online', 200],
    ['East', 'Shop', 450],
    ['West', 'Shop', 50],
  ] as const;
  for (const [region, team, amount] of rows)
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: team,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  doc.charts[1].aggregate = 'avg';
  doc.charts[1].title = 'Average order';
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const p = page.getByTestId('pivot'),
    total = p.getByTestId('pivot-total');
  const open = async () => {
    await page.goto('/reports/view/' + pid);
    await sealBlock(page);
    await p.locator('summary').click({ timeout: 18000 });
  };
  await open();
  await expect(total).toHaveText(String(rows.reduce((a, b) => a + b[2], 0)));
  await p.locator('[data-dim="1"]').dragTo(p.locator('[data-drop="rows"]'));
  await expect(p.locator('[data-drop="rows"]')).toContainText('渠道');
  await p.locator('[data-dim="1"]').dragTo(p.locator('[data-drop="columns"]'));
  await p.getByRole('button', { name: /交换行列|Swap axes/ }).click();
  await expect(p.locator('thead')).toContainText('East');
  await p.getByRole('button', { name: 'Average order' }).dragTo(p.locator('[data-drop="metric"]'));
  await expect(total).toHaveText('200');
  await p.locator('tbody').getByRole('button', { name: 'East' }).click();
  await expect(total).toHaveText('250');
  await p.getByLabel(/透视聚合|Aggregation/).selectOption('count');
  await expect(total).toHaveText('3');
  await p.getByLabel(/透视聚合|Aggregation/).selectOption('sum');
  await expect(total).toHaveText('750');
  await p.getByRole('button', { name: /交换行列|Swap axes/ }).click();
  await p.getByLabel(/透视方案名|View name/).fill(code);
  await p.getByRole('button', { name: /保存透视|Save pivot/ }).click();
  await expect(p.getByRole('button', { name: code, exact: true })).toBeVisible();
  await open();
  await p.getByRole('button', { name: /读取方案|Load views/ }).click();
  await p.getByRole('button', { name: code, exact: true }).click();
  await expect(total).toHaveText('750');
  await expect(p.locator('thead')).toContainText('East');
  await expect(p.locator('tbody')).toContainText('Online');
  await p.screenshot({ path: test.info().outputPath('pivot.png') });
  await p.getByLabel(/筛选成员|Filter member/).selectOption({ label: 'West' });
  await expect(total).toHaveText('50');
  await p.getByRole('button', { name: /删除方案|Delete view/ }).click();
  await expect(p.getByRole('button', { name: code, exact: true })).toHaveCount(0);
};

export const checkPV02CompareReorderedDimensionsAndRecomputeDistinct: Scenario = async ({
  request,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1450 });
  const code = id(),
    doc = load('charts.block'),
    ds = doc.datasets[0];
  ds.grain.push('e2et_order_amount');
  ds.fields.push({ id: 'e2et_order_qty', label: 'Units', type: 'decimal', nullable: true });
  ds.filters[0].value.value = code;
  const rows = [
    ['East', 'Online', 100, 1],
    ['East', 'Online', 200, 2],
    ['East', 'Shop', 450, 3],
    ['West', 'Shop', 50, 4],
  ] as const;
  for (const [region, team, amount, qty] of rows) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: team,
      e2et_order_amount: amount,
      e2et_order_qty: qty,
      e2et_order_urgent: false,
      e2et_order_type: 'normal',
      e2et_order_status: 'draft',
    });
  }
  doc.charts[0].title = 'Revenue';
  doc.charts[1].title = 'Units';
  doc.charts[1].field = 'e2et_order_qty';
  doc.charts[1].levels.reverse();
  doc.charts[2].aggregate = 'avg';
  doc.charts[2].title = 'Average';
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const p = page.getByTestId('pivot'),
    add = p.getByTestId('pivot-add'),
    grid = p.getByTestId('pivot-grid');
  const open = async () => {
    await page.goto('/reports/view/' + pid);
    await sealBlock(page);
    await p.locator('summary').click({ timeout: 18000 });
  };
  await open();
  await p
    .getByRole('button', { name: 'Units', exact: true })
    .dragTo(p.locator('[data-drop="compare"]'));
  await p
    .getByRole('button', { name: 'Average', exact: true })
    .dragTo(p.locator('[data-drop="compare"]'));
  const select = async (re: RegExp) => {
    const option = add.locator('option').filter({ hasText: re });
    await expect(option).toHaveCount(1);
    await add.selectOption({ label: (await option.textContent())! });
  };
  await select(/渠道.*(去重计数|Distinct count)/);
  await select(/Revenue.*÷ Units.*(合计|Sum)$/);
  const reconcile = async (subset: (typeof rows)[number][]) => {
    const amount = subset.reduce((a, r) => a + r[2], 0),
      units = subset.reduce((a, r) => a + r[3], 0);
    await expect(p.getByTestId('pivot-total')).toHaveText(String(amount));
    await expect(p.getByTestId('comparison-total')).toHaveText(
      [units, amount / subset.length, new Set(subset.map((r) => r[1])).size, amount / units].map(
        String,
      ),
    );
  };
  await reconcile([...rows]);
  await expect(grid.locator('tbody tr[data-metric="4"] td:last-child')).toHaveText(['125', '12.5']);
  await expect(grid.locator('tbody tr[data-metric="3"] td:last-child')).toHaveText(['2', '1']);
  await p.screenshot({ path: test.info().outputPath('comparisons.png') });
  await p.getByRole('button', { name: /交换行列|Swap axes/ }).click();
  await expect(grid.locator('thead')).toContainText('East');
  await expect(grid.locator('tbody tr[data-metric="4"] td:last-child')).toHaveText([
    '100',
    '71.428571428571',
  ]);
  await p.getByLabel(/透视方案名|View name/).fill(code);
  await p.getByRole('button', { name: /保存透视|Save pivot/ }).click();
  await expect(p.getByRole('button', { name: code, exact: true })).toBeVisible();
  await open();
  await p.getByRole('button', { name: /读取方案|Load views/ }).click();
  await p.getByRole('button', { name: code, exact: true }).click();
  await reconcile([...rows]);
  await grid.getByRole('button', { name: 'East', exact: true }).click();
  await reconcile(rows.filter((r) => r[0] === 'East'));
  await p.getByLabel(/筛选成员|Filter member/).selectOption({ label: 'West' });
  await reconcile(rows.filter((r) => r[0] === 'West'));
  await p.getByRole('button', { name: /删除方案|Delete view/ }).click();
  await expect(p.getByRole('button', { name: code, exact: true })).toHaveCount(0);
};

export const checkCL01LocalWorkCalendarGatedDeliveryAnd: Scenario = async ({ request, page }) => {
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const api = '/api/report-schedules/runtime',
    headers = () => ({ 'Idempotency-Key': id() });
  const input = {
    pid,
    revision: 1,
    parameters: {},
    options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
  };
  const plan = { input, format: 'pdf', zone: 'Asia/Shanghai' };
  const start = new Date();
  const midday = new Date(start.getTime() + 8 * 3600000);
  const holiday = new Date(midday.getTime() + 86400000).toISOString().slice(0, 10);
  const create = async (data: unknown) => {
    const result = await request.post(api, { data, headers: headers() });
    expect(result.status(), (await result.text()).slice(0, 260)).toBe(200);
    return (await result.json()).data;
  };
  const parent = await create({
    ...plan,
    cron: '0 0 0 * * *',
    weekdaysOnly: true,
    holidays: [holiday],
    catchUp: true,
  });
  const schedules = async () => (await (await request.get(api + '?pid=' + pid)).json()).data;
  const jobs = async () => (await (await request.get('/api/report-runs?pid=' + pid)).json()).data;
  try {
    const scheduled = (await schedules())[0];
    const local = new Date(Date.parse(scheduled.nextAt) + 8 * 3600000);
    expect(local.toISOString().slice(0, 10) > holiday).toBeTruthy();
    expect([0, 6]).not.toContain(local.getUTCDay());
    expect(scheduled).toMatchObject({ weekdaysOnly: true, holidays: [holiday], catchUp: true });
    const once = { ...plan, firstAt: new Date().toISOString(), upstreams: [parent] };
    expect(
      (
        await request.post(api, {
          headers: headers(),
          data: { ...once, upstreams: [randomUUID()] },
        })
      ).status(),
    ).toBe(422);
    const child = await create(once);
    await expect
      .poll(async () => (await schedules()).find((s: { id: string }) => s.id === child)?.waiting)
      .toBe(true);
    expect(
      (await request.post(api + '/' + child + '/compensate', { headers: headers() })).status(),
    ).toBe(409);
    expect((await jobs()).length).toBe(0);
    const key = headers();
    const run = async () => {
      const res = await request.post(api + '/' + parent + '/compensate', { headers: key });
      expect(res.status(), (await res.text()).slice(0, 260)).toBe(200);
      return (await res.json()).data;
    };
    const trigger = await run();
    expect(await run()).toBe(trigger);
    await expect
      .poll(
        async () => (await jobs()).filter((j: { state: string }) => j.state === 'SUCCEEDED').length,
        { timeout: 25000 },
      )
      .toBe(2);
    const completed = await jobs();
    expect(completed.map((j: { subscriptionId: string }) => j.subscriptionId).sort()).toEqual(
      [parent, child].sort(),
    );
    expect(completed.every((j: { deliveredAt: string }) => !!j.deliveredAt)).toBeTruthy();
    expect((await schedules()).find((s: { id: string }) => s.id === parent).nextAt).toBe(
      scheduled.nextAt,
    );
    await page.goto('/report-designer/' + pid);
    const runtime = page.getByTestId('report-runtime');
    await runtime.locator('summary').click({ timeout: 30000 });
    const active = runtime.getByTestId('subscription');
    await expect(active).toHaveCount(1);
    await expect(active).toContainText(holiday);
    await active.getByRole('button', { name: /立即补跑|Run make-up/ }).click();
    await expect
      .poll(
        async () => (await jobs()).filter((j: { state: string }) => j.state === 'SUCCEEDED').length,
        { timeout: 20000 },
      )
      .toBe(3);
  } finally {
    await request.delete(api + '/' + parent);
  }
};

export const checkPF01ReuseIsOptInScopedIdempotent: Scenario = async ({ page, request }) => {
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const data = {
    pid,
    revision: 1,
    publication: 1,
    parameters: {},
    options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
  };
  const submit = (key = id(), warm = true) =>
    request.post('/api/report-runs' + (warm ? '?reuse=true' : ''), {
      data,
      headers: { 'Idempotency-Key': key },
    });
  async function run(key = id(), warm = true) {
    const response = await submit(key, warm);
    expect(response.ok(), await response.text()).toBeTruthy();
    const task = (await response.json()).data;
    expect(task.state).toBe('SUCCEEDED');
    return task.runId;
  }
  const first = await run(),
    key = id();
  expect(await run(key)).toBe(first);
  expect(await run(key)).toBe(first);
  const fresh = await run(id(), false);
  expect(fresh).not.toBe(first);
  const stats = (await (await request.get('/api/report-runs/statistics?pid=' + pid)).json()).data;
  expect(stats).toMatchObject({ hits: 1, jobs: 2, failures: 0 });
  await post(request, adminApi, { action: 'MOVE', pid, folder: id(), revision: 0 });
  expect((await submit(key)).status()).toBe(403);
  expect((await request.get('/api/report-runs/' + first + '/pages/1')).status()).toBe(403);
  expect(await run()).not.toBe(fresh);
  await page.goto('/report-designer');
  const monitor = page.getByTestId('report-operations');
  await monitor.getByRole('button').first().click({ timeout: 30000 });
  await expect(monitor).toContainText(/我的加工分区|My preparation partitions/);
  await page.goto('/reports/view/' + pid + '?jobs=1');
  const reuse = page.getByTestId('reuse-run');
  await expect(reuse).toBeVisible({ timeout: 30000 });
  const click = async () => {
    const done = page.waitForResponse((r) => r.url().endsWith('/api/report-runs?reuse=true'));
    await reuse.click();
    return (await (await done).json()).data.runId;
  };
  const before = await click();
  expect(before).toBeTruthy();
  expect(await click()).toBe(before);
  await page.getByTestId('my-stats').getByRole('button').first().click();
  await expect(page.getByTestId('reuse-count')).toHaveText(/^[2-9]$/);
};

export const checkMB01TouchInputValidationLandscapeRecoveryAnd: Scenario = async ({
  page,
  request,
}) => {
  const {
    cmd: { pid },
  } = await publishEntry(request);
  await page.goto('/reports/view/' + pid);
  const seal = async (contribution: string | null) => {
    const result = await request.post('/api/report-runs', {
      headers: { 'Idempotency-Key': id() },
      data: {
        pid,
        revision: 1,
        publication: 1,
        parameters: {},
        options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution },
      },
    });
    return (await result.json()).data;
  };
  expect((await seal(null)).state).toEqual('SUCCEEDED');
  expect((await seal('balance')).state).toEqual('FAILED');
  const entry = page.getByTestId('report-entry');
  const open = async () => {
    await entry.getByLabel(/填报期间|Entry period/).fill('2026-11', { timeout: 30000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).tap();
    await expect(entry).toContainText('订单明细');
  };
  await open();
  const amount = entry.getByLabel('订单总额 1');
  await entry.getByLabel('区域 1').fill('西北');
  await expect(amount).toHaveAttribute('inputmode', /decimal|numeric/);
  await amount.tap();
  await amount.fill('-5');
  const submit = entry.getByRole('button', { name: /提交填报|Submit entry/ });
  await submit.tap();
  await expect(entry.getByRole('alert')).toContainText('订单总额');
  await expect(amount).toBeFocused();
  await amount.fill('92');
  await expect
    .poll(() => entry.evaluate((e) => e.scrollWidth - e.clientWidth))
    .toBeLessThanOrEqual(1);
  await entry.screenshot({ path: test.info().outputPath('phone-entry.png') });
  await entry.getByRole('button', { name: /暂存|Save draft/ }).tap();
  await expect(entry.getByRole('status')).toContainText('v1');
  await page.setViewportSize({ width: 844, height: 390 });
  await page.reload();
  await open();
  await expect(amount).toHaveValue('92');
  await submit.tap();
  await expect(entry.getByRole('status')).toContainText(/已入账|Posted/);
  await expect(entry).toContainText('v2');
  expect(
    (await post(request, preview(pid), {})).instances.map((x: { value: string }) => x.value),
  ).toEqual(['西北']);
};

export const checkMB02TapMarksRotateAndReturnTo: Scenario = async ({ page, request }) => {
  const { pid } = await regionalChart(request);
  await page.goto('/reports/view/' + pid);
  await sealBlock(page);
  const board = page.getByTestId('native-board'),
    bars = board.getByTestId('native-chart').first();
  await bars.getByRole('button', { name: /下钻|Drill down/ }).tap();
  await bars.getByRole('button', { name: /East.*325/ }).tap();
  await expect(board.getByRole('button', { name: /Retail.*125/ }).first()).toBeVisible();
  await board.screenshot({ path: test.info().outputPath('phone-drill.png') });
  await page.setViewportSize({ width: 844, height: 390 });
  await bars.getByRole('button', { name: /返回全部|All levels/ }).tap();
  await expect(bars.getByRole('button', { name: /East.*325/ })).toBeVisible();
};

export const checkEM01EmbedViaSessionSwitchRecordDeny: Scenario = async ({
  page,
  browser,
  request,
}) => {
  const first = id(),
    second = id(),
    doc = orderEntry(first);
  delete doc.fill;
  doc.parameters = [
    { id: 'recordKey', kind: 'text', input: 'route', required: true, label: '记录' },
  ];
  doc.datasets[0].filters[0].value = { kind: 'param', param: 'recordKey' };
  for (const [key, area] of [
    [first, 'South'],
    [second, 'North'],
  ])
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: key,
      e2et_order_remark: area,
      e2et_order_amount: 24,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
    });
  const { pid } = await save(request, id(), doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read'],
    'all',
    false,
  );
  try {
    const host = reader.page;
    await host.goto('/report-designer');
    await host
      .getByRole('searchbox', { name: /搜索报表|Search reports/, exact: true })
      .fill(first, { timeout: 30000 });
    await expect(host.getByTestId('portal-' + pid)).toBeVisible({ timeout: 30000 });
    const mount = async (params: Record<string, string>) =>
      host.evaluate(
        async ({ pid, params }) => {
          const sdk = '/report-sdk.js';
          const { mountReport } = await import(sdk);
          const root = document.getElementById('embed-test') ?? document.createElement('div');
          root.id = 'embed-test';
          root.style.cssText = 'position:fixed;inset:0;z-index:9999;background:white';
          document.body.append(root);
          const el = root as HTMLElement & {
            report?: { update: (values: Record<string, string>) => void };
          };
          root.dataset.state = 'pending';
          if (el.report) el.report.update(params);
          else
            el.report = mountReport(root, {
              pid,
              parameters: params,
              onState: (state: string) => {
                root.dataset.state = state;
              },
            });
        },
        { pid, params },
      );
    const root = host.locator('#embed-test'),
      frame = root.locator('[data-report-host]');
    const run = async (key: string, expected: string) => {
      await mount({ recordKey: key });
      await expect(root).toHaveAttribute('data-state', 'ready', { timeout: 35000 });
      expect(host.url()).not.toContain(key);
      await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
      await expect(frame.getByTestId('sealed-preview')).toContainText(expected, { timeout: 20000 });
    };
    await run(first, 'South');
    await run(second, 'North');
    await expect(frame.getByTestId('sealed-preview')).not.toContainText('South');
    await mount({ recordKey: first, tenant: '42' });
    await expect(root).toHaveAttribute('data-state', 'unavailable', { timeout: 15000 });
    await expect(root.locator('[data-report-host]')).toHaveCount(0);
    await run(first, 'South');
    const logout = await reader.context.newPage();
    await logout.goto('/logout');
    await logout.locator('button:has-text("确认退出"),button:has-text("Log Out")').first().click();
    await logout.waitForURL(/\/login/);
    await expect
      .poll(async () =>
        (
          await host.request.get('/api/report-library/embed?pid=' + pid, { maxRedirects: 0 })
        ).status(),
      )
      .not.toBe(200);
    await host.bringToFront();
    await expect(root.locator('[data-report-host]')).toHaveCount(0, { timeout: 25000 });
  } finally {
    await reader.context.close();
  }
};
