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
  block,
  actor,
  sealBlock,
  command,
  entryApi,
  linkedEntry,
  exploreOrders,
  regionView,
  mapOrder,
  entryLedger,
} from './report-dataset-support';

export const checkR8ComposeALiveExplorationReusePresent: Scenario = async (
  { page, request },
  info,
) => {
  test.setTimeout(150000);
  const code = await exploreOrders(request);
  await regionView(page, code, '区域销售看板');
  await expect(page.getByTestId('explore-result')).toContainText('90');
  const report = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  report.title = '区域订单明细';
  report.parameters = [
    { id: 'region', label: '区域', input: 'route', kind: 'text', required: false },
  ];
  report.datasets[0].grain = ['e2et_order_amount'];
  report.datasets[0].fields.push({
    id: 'e2et_order_title',
    label: 'Order',
    type: 'string',
    nullable: false,
  });
  report.datasets[0].filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
    {
      field: 'e2et_order_remark',
      operator: 'eq',
      value: { kind: 'param', param: 'region' },
      missing: 'omit',
    },
  ];
  const { pid } = await save(request, id(), report);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await command(page, /生成个人看板|Create dashboard/).click();
  await page.getByRole('link', { name: /打开生成结果|Open result/ }).click();
  await page.waitForURL('**/dashboards/view/*');
  const screen = page.getByTestId('big-screen-mode');
  const open = async () => {
    await page.getByTestId('screen-open').click({ timeout: 20000 });
    await expect(screen).toBeVisible({ timeout: 15000 });
  };
  await open();
  const result = screen.getByTestId('explore-result');
  await expect(result).toContainText('90', { timeout: 15000 });
  await screen.getByTestId('screen-edit').click();
  await screen.getByTestId('slide-title').fill('区域销售概览');
  await screen.getByTestId('screen-filter').fill('销售区域');
  await screen.getByTestId('screen-choices').fill('North,South');
  await screen.getByTestId('screen-field').selectOption('e2et_order_remark');
  const grip = screen.getByTestId('screen-resize');
  const box = (await grip.boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x - 320, box.y - 55, { steps: 8 });
  await page.mouse.up();
  expect(Number(await screen.getByTestId('screen-w').inputValue())).toBeLessThan(950);
  const tile = screen.getByTestId('screen-move').first();
  const rect = (await tile.boundingBox())!;
  await page.mouse.move(rect.x + 15, rect.y + 15);
  await page.mouse.down();
  await page.mouse.move(rect.x + 59, rect.y + 33, { steps: 6 });
  await page.mouse.up();
  expect(Number(await screen.getByTestId('screen-x').inputValue())).toBeGreaterThan(15);
  await tile.press('ArrowRight');
  const x = await screen.getByTestId('screen-x').inputValue();
  await screen.getByRole('button', { name: /撤销|Undo/ }).click();
  expect(await screen.getByTestId('screen-x').inputValue()).not.toBe(x);
  await screen.getByRole('button', { name: /重做|Redo/ }).click();
  await expect(screen.getByTestId('screen-x')).toHaveValue(x);
  await screen.getByTestId('screen-w').fill('550');
  await screen.getByTestId('copy-slide').click();
  await screen.getByTestId('slide-title').fill('区域销售复核');
  await screen.getByTestId('screen-view').selectOption('bar');
  await screen.getByTestId('screen-x').fill('20');
  await screen.getByTestId('add-report').selectOption(pid);
  await expect(screen.getByTestId('screen-tile')).toHaveCount(2);
  await screen.getByTestId('screen-field').fill('region');
  await screen.getByTestId('screen-x').fill('640');
  await screen.getByTestId('screen-refresh-interval').selectOption('5');
  await screen.getByTestId('screen-rotate-interval').selectOption('10');
  await screen.screenshot({ path: info.outputPath('editor.png') });
  const saving = page.waitForResponse(
    (r) => r.url().includes('/api/dashboards/') && r.request().method() === 'PUT',
    { timeout: 20000 },
  );
  await screen.getByTestId('screen-save').click();
  expect((await saving).ok()).toBeTruthy();
  await expect(screen.getByRole('status').first()).toContainText(/已保存|saved/);
  await screen.getByTestId('big-screen-exit').click();
  await page.reload();
  await open();
  await screen.getByTestId('screen-pause').click();
  await expect(screen.getByTestId('screen-page')).toHaveText('1 / 2');
  await result.getByRole('button', { name: '40', exact: true }).click({ timeout: 15000 });
  await expect(screen.getByRole('button', { name: 'North', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(result.getByRole('table')).not.toContainText('South');
  await screen
    .getByTestId('global-panel')
    .getByRole('button', { name: 'South', exact: true })
    .click();
  await expect(result.getByRole('table')).toContainText('50');
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: 'South',
    e2et_order_amount: 70,
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
  await expect(result.getByRole('table')).toContainText('120', { timeout: 16000 });
  await expect(screen.getByTestId('screen-page')).toHaveText('1 / 2');
  await screen.screenshot({ path: info.outputPath('filtered.png') });
  await screen.getByTestId('screen-pause').click();
  await expect(screen.getByTestId('screen-page')).toHaveText('2 / 2', { timeout: 16000 });
  await screen.getByTestId('screen-pause').click();
  await expect(screen.getByTestId('screen-report').getByTestId('paper-sheet').first()).toBeVisible({
    timeout: 18000,
  });
  await expect(result.locator('[data-mark]').first()).toHaveAttribute('aria-label', /South.*120/, {
    timeout: 15000,
  });
  await expect(screen.getByTestId('screen-report')).toContainText('South');
  await expect(screen.getByTestId('screen-report')).not.toContainText('North');
  await screen.screenshot({ path: info.outputPath('published.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(screen.getByTestId('screen-canvas')).toHaveAttribute('data-flow', 'stack');
  await expect(
    screen.getByTestId('global-panel').getByRole('button', { name: 'South', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(result.locator('[data-mark]').first()).toHaveAttribute('aria-label', /South.*120/, {
    timeout: 15000,
  });
  expect(await screen.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy();
  const paperTile = screen
    .getByTestId('screen-tile')
    .filter({ has: page.getByTestId('screen-report') });
  const expand = paperTile.getByTestId('screen-zoom');
  await expand.click();
  await expect(expand).toHaveAttribute('aria-pressed', 'true');
  await expect(paperTile).toHaveCSS('position', 'fixed');
  await expect(paperTile.getByTestId('paper-sheet').first()).toBeVisible();
  const fitWidth = paperTile.getByRole('button', { name: /适宽|Fit width/ });
  await expect(fitWidth).toBeVisible();
  await screen.screenshot({ path: info.outputPath('expanded-paper.png') });
  await fitWidth.click();
  await expect(paperTile.getByRole('button', { name: '100%' })).toBeVisible();
  await expand.click();
  await expect(expand).toHaveAttribute('aria-pressed', 'false');
  await expect(
    screen.getByTestId('global-panel').getByRole('button', { name: 'South', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(paperTile).toContainText('South');
  await expect(paperTile).not.toContainText('North');
  await screen.screenshot({ path: info.outputPath('mobile.png') });
  await result.locator('[data-mark] rect').first().click();
  await expect(result.locator('[data-mark]')).toHaveCount(2);
  await screen
    .getByTestId('global-panel')
    .getByRole('button', { name: 'South', exact: true })
    .click();
  await screen.getByTestId('screen-prev').click();
  await screen.getByTestId('screen-refresh').click();
  await expect(result.getByRole('table')).toContainText('120');
  await page.keyboard.press('Escape');
  await expect(screen).toHaveCount(0);
};

export const checkR8PlusSharedVersionsRulesMobileConcurrent: Scenario = async (
  { page, request },
  info,
) => {
  test.setTimeout(200000);
  const code = await exploreOrders(request);
  await page.setViewportSize({ width: 1500, height: 1300 });
  await page.goto('/home?workspace=analysis');
  await page.getByRole('link', { name: /自助分析|^Explore$/ }).click({ timeout: 45000 });
  await command(page, /选择业务模型|Choose business model/).click();
  await page.getByLabel(/报表标题|Report title/).fill('销售总览 ' + code);
  await page.getByLabel(/业务模型|Business model/).selectOption('e2et_order', { timeout: 20000 });
  for (const name of ['title', 'remark', 'amount', 'status']) {
    const field = page.locator('input[type=checkbox][value="e2et_order_' + name + '"]');
    await field.check();
    if (name === 'amount') await field.locator('../..').getByRole('checkbox').last().check();
  }
  await command(page, /开始设计|Start designing/).click();
  await page.getByLabel(/筛选字段|Filter field/).selectOption('e2et_order_title');
  await page.getByLabel(/筛选值|Filter value/).fill(code);
  await command(page, /添加筛选|Add filter/).click();
  for (const [f, a] of [
    ['remark', 'rows'],

    ['amount', 'measures'],
  ]) {
    await page.getByTestId('field-e2et_order_' + f).dragTo(page.getByTestId('axis-' + a));
  }
  await command(page, /运行分析|Run analysis/).click();
  await expect(page.getByTestId('explore-result')).toContainText('90');
  await command(page, /生成个人看板|Create dashboard/).click();
  await page.getByRole('link', { name: /打开生成结果|Open result/ }).click();
  await page.waitForURL('**/dashboards/view/*');
  const screen = page.getByTestId('big-screen-mode');
  const open = async () => {
    await page.getByTestId('screen-open').click({ timeout: 20000 });
    await expect(screen).toBeVisible({ timeout: 15000 });
  };
  await open();
  const result = screen.getByTestId('explore-result');
  await expect(result).toContainText('90', { timeout: 15000 });
  await screen.getByTestId('screen-edit').click();
  await screen.getByTestId('slide-title').fill('区域销售概览');
  await screen.getByTestId('screen-filter').fill('销售区域');
  await screen.getByTestId('screen-choices').fill('North,South');
  await screen.getByTestId('screen-field').selectOption('e2et_order_remark');
  const tab = async (n: number) => screen.getByTestId('studio-tab-' + n).click();
  const commit = async () => {
    const response = page.waitForResponse(
      (r) => r.url().includes('/api/dashboards/') && r.request().method() === 'PUT',
      { timeout: 15000 },
    );
    await screen.getByTestId('screen-save').click();
    const responseBody = await (await response).json();
    expect(String(responseBody.code)).toMatch(/^(0|200)$/);
    await expect(screen.getByTestId('screen-edit')).toBeVisible({ timeout: 12000 });
    return responseBody.data;
  };
  await tab(1);
  await screen.getByTestId('template-focus').click();
  await screen.getByTestId('template-publish').click();
  await screen.screenshot({ path: info.outputPath('templates.png') });
  await tab(2);
  await screen.getByTestId('asset-publish').click();
  await screen.getByTestId('asset-publish').click();
  await tab(3);
  await screen.getByTestId('dimension-add').click();
  await screen.getByTestId('dimension-label').fill('订单状态');
  await screen.getByTestId('dimension-options').fill('draft,closed');
  await screen.getByTestId('dimension-map').fill('e2et_order_status');
  await screen.getByTestId('rule-add').click();
  await screen.getByTestId('rule-test').fill('South');
  await screen.getByTestId('rule-action').selectOption('set');
  await screen.getByTestId('rule-value').fill('draft');
  await screen.screenshot({ path: info.outputPath('orchestration.png') });
  await tab(4);
  await screen.getByTestId('mobile-height').fill('456');
  await expect(screen.getByTestId('mobile-preview').getByTestId('screen-tile')).toHaveCSS(
    'height',
    '456px',
  );
  await tab(5);
  await screen.getByLabel(/刷新动画|Refresh effect/).selectOption('rise');
  await screen.getByTestId('live-model').fill('e2et_order');
  const source = await commit();
  expect(source.layoutConfig.screen.assets).toHaveLength(2);
  const altered = structuredClone(source.layoutConfig);
  altered.screen.assets[0].widget.config.title = 'Altered';
  const mutation = await request.put('/api/dashboards/' + source.pid, {
    data: { layoutConfig: altered },
  });
  expect(String((await mutation.json()).code)).not.toMatch(/^(0|200)$/);
  const panel = screen.getByTestId('global-panel');
  await panel.getByRole('button', { name: 'South', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'draft', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(result.getByRole('table')).toContainText('50');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(screen.getByTestId('screen-tile')).toHaveCSS('height', '456px');
  await page.setViewportSize({ width: 1500, height: 1150 });
  await expect(screen.getByTestId('live-events')).toContainText(/推送订阅|Live subscription/, {
    timeout: 18000,
  });
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: 'South',
    e2et_order_amount: 70,
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
  await expect(screen.getByTestId('live-events')).toContainText(/· [1-9]/, { timeout: 18000 });
  await expect(result.getByRole('table')).toContainText('120', { timeout: 15000 });
  await screen.screenshot({ path: info.outputPath('live.png') });
  await post(request, '/api/dashboards/' + source.pid + '/publish', {});
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByTestId('screen-open').click({ timeout: 30000 });
  await other.getByTestId('screen-edit').click();
  await other.getByTestId('slide-title').fill('协作经营看板');
  await screen.getByTestId('screen-edit').click();
  await screen.getByTestId('screen-rotate-interval').selectOption('30');
  const current = await commit();
  const stale = await request.put('/api/dashboards/' + source.pid, {
    data: { layoutConfig: source.layoutConfig },
  });
  expect(String((await stale.json()).code)).not.toMatch(/^(0|200)$/);
  await expect(other.getByTestId('screen-rotate-interval')).toHaveValue('30', { timeout: 15000 });
  await expect(other.getByTestId('slide-title')).toHaveValue('协作经营看板');
  await other.getByTestId('screen-save').click();
  await expect(other.getByTestId('screen-edit')).toBeVisible();
  await other.close();
  const target = await post(request, '/api/dashboards', {
    title: '引用看板 ' + code,
    scope: 'personal',
    layoutConfig: { columns: 12, rowHeight: 60 },
    widgets: current.widgets,
  });
  await page.goto('/dashboards/view/' + target.code);
  await open();
  await screen.getByTestId('screen-edit').click();
  await tab(1);
  await screen.getByTestId('template-use').filter({ hasText: code }).click({ timeout: 15000 });
  await tab(2);
  const versions = screen.getByTestId('asset-use').filter({ hasText: code });
  await expect(versions).toHaveCount(2, { timeout: 15000 });
  await versions.last().click();
  await versions.first().click();
  await screen.screenshot({ path: info.outputPath('library.png') });
  const stored = await commit();
  expect(stored.layoutConfig.screen.theme).toBe('marine');
  expect(stored.layoutConfig.screen.slides[0].items[1].shared.version).toBe(1);
  await expect(result).toHaveCount(2, { timeout: 15000 });
  await post(request, '/api/dashboards/' + source.pid + '/unpublish', {});
  await screen.getByTestId('screen-refresh').click();
  await expect(screen.getByRole('alert')).toContainText(/组件已下架|retired/, { timeout: 15000 });
};

export const checkR8EditorsResolveConflictingTitlesAndSerialize: Scenario = async (
  { browser, page, request },
  info,
) => {
  const dash = await post(request, '/api/dashboards', {
    title: '经营简报 ' + id(),
    scope: 'global',
    layoutConfig: { columns: 12, rowHeight: 60 },
    widgets: [],
  });
  await post(request, '/api/dashboards/' + dash.pid + '/publish', {});
  const peer = await actor(page, browser, ['dashboard.read', 'dashboard.update']);
  const api = '/api/dashboards/' + dash.pid;
  const layoutConfig = {
    ...dash.layoutConfig,
    screen: {
      version: 1,
      theme: 'marine',
      filter: '',
      choices: '',
      rotate: 0,
      refresh: 0,
      ratio: 'wide',
      slides: [
        {
          title: 'Overview',
          items: [
            {
              source: 'heading',
              ref: '',
              title: '经营情况',
              x: 0,
              y: 0,
              w: 900,
              h: 80,
              locked: false,
              field: '',
            },
          ],
        },
      ],
    },
  };
  try {
    const editors = [page, peer.page];
    const compete = async (layout: typeof layoutConfig) => {
      const results = await Promise.all(
        editors.map(async (actor, i) => {
          const response = await actor.request.put(api, {
            data: {
              layoutConfig: {
                ...layout,
                screen: { ...layout.screen, refresh: layout.screen.refresh + (i ? 30 : 15) },
              },
            },
          });
          return response.json();
        }),
      );
      const winners = results.filter((r) => ['0', '200'].includes(String(r.code)));
      expect(winners).toHaveLength(1);
      expect(
        results.some((r) => JSON.stringify(r).includes('SCREEN_REVISION_CONFLICT')),
      ).toBeTruthy();
      return winners[0].data.layoutConfig;
    };
    const next = await compete(layoutConfig);
    await compete(next);
    for (const p of editors) {
      await p.goto('/dashboards/view/' + dash.code);
      await p.getByTestId('screen-open').click({ timeout: 20000 });
      await p.getByTestId('screen-edit').click({ timeout: 15000 });
    }
    await page.getByTestId('slide-title').fill('管理层简报');
    await peer.page.getByTestId('slide-title').fill('运营简报');
    await page.getByTestId('screen-save').click();
    await expect(page.getByTestId('screen-edit')).toBeVisible();
    const conflicts = peer.page.getByTestId('coedit');
    await expect(conflicts).toContainText(/1 处冲突|1 conflicts/, { timeout: 16000 });
    await conflicts.screenshot({ path: info.outputPath('conflict.png') });
    await conflicts.getByTestId('choose-mine').click();
    await conflicts.getByTestId('merge').click();
    await peer.page.getByTestId('screen-save').click();
    await expect(peer.page.getByTestId('screen-edit')).toBeVisible();
    const stored = await (await request.get(api)).json();
    expect(stored.data.layoutConfig.screen.slides[0].title).toBe('运营简报');
  } finally {
    await peer.context.close();
    await request.delete(api);
  }
};

export const checkR10BlockBlockCellGridDesignsLinkedEntry =
  (block: boolean): Scenario =>
  async ({ page, request }, info) => {
    test.setTimeout(120000);
    const code = id(),
      dsl = linkedEntry(code);
    const detail = dsl.fill.tables[1];
    delete detail.link;
    if (block) {
      const chart = load('charts.block');
      dsl.layout = { kind: 'block', blocks: chart.layout.blocks.slice(0, 1) };
      dsl.measures = chart.measures.slice(0, 1);
      delete detail.columns[0].cell;
    }
    const { pid } = await save(request, code, dsl);
    await page.goto('/report-designer/' + pid);
    const designer = page.getByTestId('entry-designer');
    await designer.locator('summary').click({ timeout: 25000 });
    await designer
      .locator('[data-entry-field="e2et_order_title"]')
      .getByLabel(/跨区联动|Region link/)
      .selectOption('customers|e2et_cust_code|broadcast');
    await designer.screenshot({ path: info.outputPath('regions.png') });
    await command(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await command(page, /保存报表|Save report/).click();
    await expect
      .poll(
        async () =>
          (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
      )
      .toBe(2);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 2,
      expected: 0,
      role: '*',
    });
    await page.goto('/reports/view/' + pid);
    const entry = page.getByTestId('report-entry');
    await entry.getByLabel(/填报期间|Entry period/).fill('2026-11', { timeout: 20000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
    const tools = entry.getByTestId('entry-tools');
    const downloading = page.waitForEvent('download');
    await tools.getByRole('button', { name: /下载填报模板|Download entry template/ }).click();
    const x = await import('xlsx');
    const book = x.read(readFileSync(await (await downloading).path()), { type: 'buffer' });
    expect(book.SheetNames).toEqual(['1-客户', '2-订单明细']);
    const orders = book.Sheets[book.SheetNames[1]];
    x.utils.sheet_add_aoa(book.Sheets[book.SheetNames[0]], [[code, code, 'north']], {
      origin: 'A2',
    });
    x.utils.sheet_add_aoa(
      orders,
      [
        ['East', -8, 'untrusted', 'normal', 'draft', false],
        ['East', 30, 'untrusted', 'normal', 'draft', false],
      ],
      { origin: 'A2' },
    );
    const upload = () =>
      tools.getByTestId('entry-workbook').setInputFiles({
        name: 'entry.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: x.write(book, { type: 'buffer', bookType: 'xlsx' }),
      });
    orders.B3.f = '15+15';
    await upload();
    await expect(tools.getByRole('alert')).toContainText('2-订单明细!B3');
    const master = entry.locator('#entry-1-1-1');
    await expect(master).toHaveValue('');
    delete orders.B3.f;
    await upload();
    const staged = tools.getByTestId('entry-staged');
    await expect(staged).toContainText('2-订单明细');
    await expect(master).toHaveValue('');
    await expect(staged.getByRole('cell', { name: 'East', exact: true })).toHaveCount(2);
    await expect(staged).not.toContainText('untrusted');
    await tools.screenshot({ path: info.outputPath('staged.png') });
    await staged.getByRole('button', { name: /放弃导入|Discard import/ }).click();
    await expect(master).toHaveValue('');
    await upload();
    await expect(staged).toBeVisible();
    await staged.getByRole('button', { name: /载入并纠错|Load for correction/ }).click();
    const issues = tools.getByTestId('entry-issues');
    await expect(issues.getByRole('button')).toHaveCount(2);
    await issues.getByRole('button').last().click();
    await expect(entry.locator('#entry-2-2-1')).toBeFocused();
    await entry.locator('#entry-2-2-1').fill('West');
    await issues.getByRole('button').first().click();
    await expect(entry.locator('#entry-2-1-2')).toBeFocused();
    await entry.locator('#entry-2-1-2').fill('15');
    await expect(issues.getByRole('button')).toHaveCount(0);
    await master.fill(code + 'x');
    await expect(entry.locator('#entry-2-2-3')).toHaveValue(code + 'x');
    await master.fill(code);
    await expect(entry.locator('#entry-2-1-3')).toHaveValue(code);
    await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
    await expect(entry.getByRole('status').filter({ hasText: /已入账|Posted/ })).toBeVisible();
    await entry.screenshot({ path: info.outputPath('posted.png') });
    const result = await post(request, preview(pid), {});
    if (!block)
      expect(result.instances.map((x: { value: string }) => x.value).sort()).toEqual([
        'East',
        'West',
      ]);
    else expect(Number(result.totals.actual)).toBe(45);
  };

export const checkR10RollbackACustomerAndItsFirst: Scenario = async ({ request }) => {
  const code = id(),
    dsl = linkedEntry(code);
  const detail = dsl.fill.tables[1];
  delete detail.link;
  detail.columns[2].region = { dataset: 'customers', field: 'e2et_cust_code', mode: 'broadcast' };
  const { pid } = await save(request, code, dsl);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const rows = {
    customers: [
      {
        key: 'a',
        values: { e2et_cust_code: code, e2et_cust_name: code, e2et_cust_region: 'north' },
      },
    ],
    main: ['East', 'West'].map((key, i) => ({
      key,
      values: {
        e2et_order_title: 'ignored',
        e2et_order_remark: key,
        e2et_order_amount: i ? '10000000000000000' : '250',
      },
    })),
  };
  const cmd = () => ({
    pid,
    generation: 1,
    revision: 1,
    period: '2026-09',
    action: 'SUBMIT',
    expected: 0,
    rows,
    requestId: randomUUID(),
  });
  const { Client } = await import('pg');
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const db = new Client(PG_CONN);
  await db.connect();
  try {
    const result = await request.post(entryApi, { data: cmd() });
    expect(result.status()).toBe(422);
    expect(await result.text()).toContain('ENTRY_BUSINESS/2/2');
    const counts = async () =>
      (
        await db.query(
          'select (select count(*)::int from mt_e2et_customer where e2et_cust_code=$1) customers,(select count(*)::int from mt_e2et_order where e2et_order_title=$1) orders',
          [code],
        )
      ).rows[0];
    expect(await counts()).toEqual({ customers: 0, orders: 0 });
    expect(await entryLedger(db, pid)).toEqual({
      entries: 0,
      revision: 0,
      events: 0,
      periods: 0,
    });
    rows.main[1].values.e2et_order_amount = '45';
    const posted = await post(request, entryApi, cmd());
    expect(posted.rows.main[1].values.e2et_order_title).toBe(code);
    expect(await counts()).toEqual({ customers: 1, orders: 2 });
    expect(await entryLedger(db, pid)).toEqual({
      entries: 1,
      revision: 1,
      events: 1,
      periods: 1,
    });
  } finally {
    await db.end();
  }
};

export const checkR11KindDrillsCensusBoundariesIdentifiesA =
  (kind: string): Scenario =>
  async ({ page, request }, info) => {
    const doc = load('charts.' + kind),
      code = id();
    doc.panel.rules = [];
    doc.datasets[0].filters[0].value.value = code;
    await mapOrder(request, code, '25', '25017', 15);
    await mapOrder(request, code, '25', '25025', 30);
    await mapOrder(request, code, '25', '44007', 3);
    await mapOrder(request, code, '25', 'unknown', 2);
    const { pid } = await save(request, code, doc);
    await page.goto('/report-designer/' + pid);
    const setup = page.getByTestId('chart-designer');
    await setup.locator('summary').first().click({ timeout: 30000 });
    await setup.getByRole('button', { name: /区域地图|Regions/ }).click();
    await setup.getByTestId('map-example').click();
    await expect(setup.getByTestId('boundary-summary')).toContainText('6 ');
    await setup.getByTestId('boundary-level').selectOption('e2et_order_desc');
    await expect(setup.getByTestId('boundary-summary')).toContainText('68 ');
    await command(page, /重新编译|Recompile/).click();
    await expect(page.getByTestId('report-plan')).toBeVisible();
    await command(page, /保存报表|Save report/).click();
    await expect
      .poll(
        async () =>
          (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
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
      area = board.getByTestId('native-chart').first(),
      marks = area.locator('[data-mark]');
    await expect(marks).toHaveCount(1);
    await expect(marks.first()).toHaveAccessibleName(/Massachusetts.*25.*50/);
    await expect(area.getByTestId('geo-mapped')).toHaveText('50');
    await area.screenshot({ path: info.outputPath('state.png') });
    await area.getByRole('button', { name: /下钻|Drill down/ }).click();
    await marks.first().focus();
    await page.keyboard.press('Enter');
    await expect(marks).toHaveCount(2);
    await expect(area.getByTestId('geo-all')).toHaveText('50');
    await expect(area.getByTestId('geo-mapped')).toHaveText('45');
    await expect(area.getByTestId('geo-excluded')).toHaveText('5');
    await area.getByRole('button', { name: /展开核对|Inspect audit/ }).click();
    const audit = area.getByTestId('geo-summary');
    await expect(audit).toContainText(/44007.*(父区|Wrong parent).*3/);
    await expect(audit).toContainText(/unknown.*(未匹配|Unknown code).*2/);
    await expect(area.getByTestId('native-plot')).toContainText('Middlesex');
    await expect(area.getByTestId('native-plot')).not.toContainText('Providence');
    await area.screenshot({ path: info.outputPath('county.png') });
    await audit.getByRole('searchbox').fill('440');
    await expect(audit).not.toContainText('unknown');
    await audit.getByRole('button', { name: /44007/ }).click();
    await expect(area.getByTestId('chart-selection')).toContainText('44007');
    await expect(board.getByTestId('native-chart').last().locator('[data-mark]')).toHaveCount(1);
    await area.getByRole('button', { name: /返回全部|All levels/ }).click();
    await expect(area.getByTestId('geo-excluded')).toHaveText('0');
  };

export const checkR11ReconcilesDistinctDirectedEndpointsInOne: Scenario = async (
  { page, request },
  info,
) => {
  await page.setViewportSize({ width: 1500, height: 1450 });
  const doc = load('charts.block'),
    code = id();
  doc.panel.rules = [];
  doc.datasets[0].filters[0].value.value = code;
  doc.datasets[0].fields.push({
    id: 'e2et_order_qty',
    label: 'Qty',
    type: 'decimal',
    nullable: true,
  });
  const x = 'e2et_order_qty',
    y = 'e2et_order_amount';
  doc.charts = doc.charts.slice(0, 1);
  Object.assign(doc.charts[0], {
    levels: ['e2et_order_remark'],
    mark: 'flow',
    channels: { x, y: x, toX: y, toY: y },
  });
  for (const [index, [origin, dest]] of [
    [10, 20],
    [10, 20],
    [20, 10],
    [10, 99],
  ].entries())
    await mapOrder(request, code, 'East', 'A' + index, dest, origin);
  const { pid } = await save(request, code, doc);
  const trial = await post(request, preview(pid), {});
  expect(Number(trial.totals.actual)).toBe(149);
  await page.goto('/report-designer/' + pid);
  await sealBlock(page);
  const area = page.getByTestId('native-board').getByTestId('native-chart').first();
  await expect(area.locator('[data-mark]')).toHaveCount(2);
  const lines = await area
    .locator('[data-mark] line')
    .evaluateAll((nodes) =>
      nodes.map((n) => [Number(n.getAttribute('x1')), Number(n.getAttribute('x2'))]),
    );
  expect(Math.abs(lines[0][0] - lines[1][1])).toBeGreaterThan(5);
  await expect(area.getByTestId('geo-all')).toHaveText('149');
  await expect(area.getByTestId('geo-mapped')).toHaveText('50');
  await expect(area.getByTestId('geo-excluded')).toHaveText('99');
  await area.getByRole('button', { name: /展开核对|Inspect audit/ }).click();
  await expect(area.getByTestId('geo-summary')).toContainText(/终点坐标|Invalid destination/);
  const balances = area.getByTestId('flow-balances');
  await expect(balances.getByRole('row').filter({ hasText: '10, 10' }).locator('td')).toHaveText([
    '10, 10',
    '10',
    '40',
    '-30',
  ]);
  await expect(balances.getByRole('row').filter({ hasText: '20, 20' }).locator('td')).toHaveText([
    '20, 20',
    '40',
    '10',
    '30',
  ]);
  await area.locator('summary').click();
  await expect(area.locator('details')).toContainText('10, 10 → 20, 20');
  await area.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await area.screenshot({ path: info.outputPath('flows.png') });
};
