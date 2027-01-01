import { test, expect } from '@playwright/test';
import {
  type Scenario,
  id,
  post,
  preview,
  block,
  actor,
  budgetQuery,
  catalogApi,
  command,
  studio,
  project,
  quality,
  publishData,
  consumeData,
} from './report-dataset-support';

export const checkDS01IndependentDesignerJoinsCustomersToOrders: Scenario = async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1560, height: 1390 });
  const code = id();
  await post(request, '/api/dynamic/e2et_customer/create', {
    e2et_cust_code: code,
    e2et_cust_name: 'Customer ' + code,
    e2et_cust_region: 'north',
  });
  for (const amount of [11, 29])
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: code,
      e2et_order_amount: amount,
      e2et_order_type: 'normal',
      e2et_order_status: 'draft',
      e2et_order_urgent: false,
    });
  await studio(page, code);
  await project(
    page,
    'customers',
    'e2et_customer',
    ['e2et_cust_code', 'e2et_cust_name'],
    ['e2et_cust_code'],
    'e2et_cust_code',
    code,
  );
  await project(
    page,
    'orders',
    'e2et_order',
    ['e2et_order_title', 'e2et_order_remark', 'e2et_order_amount'],
    ['e2et_order_remark', 'e2et_order_amount'],
    'e2et_order_title',
    code,
  );
  const suggestions = page.getByTestId('join-guidance');
  await suggestions.getByRole('button', { name: /推荐关联键|Suggest join keys/ }).click();
  await suggestions.getByRole('button', { name: /e2et_cust_code.*e2et_order_remark/ }).click();
  await expect(page.getByLabel(/明细键|Detail key/)).toHaveValue('e2et_order_remark');
  await suggestions.getByRole('button', { name: /撤销推荐映射|Undo suggested mapping/ }).click();
  await page.getByLabel(/明细键|Detail key/).selectOption('e2et_order_remark');
  await command(page, /设置汇总|Set aggregate/).click();
  const unique = page.getByLabel(/要求一对一|One to one/);
  await unique.check();
  expect((await quality(page)).issues).toContain('orders/CARDINALITY');
  await expect(command(page, /发布数据集|Publish dataset/)).toBeDisabled();
  await unique.uncheck();
  await command(page, /保存草稿|Save draft/).click();
  await expect(page.getByText(/v1 · 草稿|v1 · Draft/)).toBeVisible();
  const data = await quality(page);
  expect(data.quality[0]).toMatchObject({ rows: 2, matched: 1, duplicateKeys: 1, orphans: 0 });
  expect(data.sample[0][data.fields.at(-1).id]).toBe(40);
  await expect(page.getByTestId('quality')).toContainText('40');
  await page.getByTestId('quality').screenshot({ path: test.info().outputPath('quality.png') });
  await page.screenshot({ path: test.info().outputPath('dataset-join.png'), fullPage: true });
  await publishData(page, 2);
  const v2 = (await (await request.get(catalogApi + '/' + code + '/2')).json()).data;
  expect(
    (
      await request.post(catalogApi, { data: { code, expected: 1, recipe: v2, action: 'DRAFT' } })
    ).status(),
  ).toBe(409);
  const invalid = structuredClone(v2);
  invalid.joins[0].unique = true;
  expect(
    (
      await request.post(catalogApi, {
        data: { code, expected: 2, action: 'PUBLISH', recipe: invalid },
      })
    ).status(),
  ).toBe(422);
  expect((await request.get(catalogApi + '/' + code + '/1/check')).status()).toBe(409);
  const pid = await consumeData(page, request, code, false, 2);
  await expect(page.getByTestId('sealed-preview')).toContainText('40');
  await consumeData(page, request, code, true, 2);
  await expect(page.getByTestId('sealed-preview')).toContainText('40');
  await page.goto('/report-designer?workspace=datasets');
  await command(page, new RegExp(code)).first().click();
  await page.getByLabel(/数据集名称|Dataset name/).fill('新口径');
  await page.getByLabel(/汇总方式|Aggregation/).selectOption('avg');
  await command(page, /设置汇总|Set aggregate/).click();
  const avg = await quality(page);
  expect(avg.sample[0][avg.fields.at(-1).id]).toBe(20);
  await publishData(page, 3);
  const pinned = await post(request, preview(pid), {});
  expect(Object.values(pinned.totals)).toContain(40);
  const editor = await page.context().newPage();
  try {
    await editor.goto('/report-designer/' + pid);
    const model = editor.getByTestId('data-model');
    await model.locator('summary').click({ timeout: 25000 });
    await command(editor, /检查新版本|Check version/).click();
    await command(editor, /升级到 v3|Upgrade to v3/).click();
    await expect(model).toContainText(code + ' v3');
    await command(editor, /^撤销$|^Undo$/).click();
    await expect(model).toContainText(code + ' v2');
    await command(editor, /^重做$|^Redo$/).click();
    await command(editor, /重新编译|Recompile/).click();
    await expect(editor.getByTestId('report-plan')).toBeVisible();
    const saved = editor.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/report-definitions/' + pid),
    );
    await command(editor, /保存报表|Save report/).click();
    expect((await saved).ok()).toBeTruthy();
    expect(Object.values((await post(request, preview(pid), {})).totals)).toContain(20);
  } finally {
    await editor.close();
  }

  page.on('dialog', (d) => d.accept());
  await command(page, /恢复为新版本 v2|Restore v2/).click();
  await expect(page.getByRole('status').filter({ hasText: 'v4' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('dataset-history.png'), fullPage: true });
  await command(page, /撤回发布|Withdraw/).click();
  await expect(page.getByText(/v5 · 撤回|v5 · Withdraw/)).toBeVisible();
  expect((await request.post(preview(pid), { data: {} })).status()).toBe(410);
};

export const checkDS02SemanticSemanticMetricNamedQueryCatalog =
  (semantic: boolean): Scenario =>
  async ({ page, request }) => {
    const code = id();
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: 'East',
      e2et_order_amount: 731,
      e2et_order_type: 'normal',
      e2et_order_status: 'draft',
      e2et_order_urgent: false,
    });
    if (semantic) {
      const yaml = `version: "0.1"
semantic_model:
  code: ${code}
  label: { en-US: Dataset reconciliation }
  model_ref: e2et_order
  primary_entity: order_id
entities:
  - name: order_id
    type: primary
    field_ref: id
dimensions:
  - code: region
    field_ref: e2et_order_remark
    type: categorical
  - code: fixture
    field_ref: e2et_order_title
    type: categorical
measures:
  - code: amount
    agg: SUM
    expr: e2et_order_amount
metrics:
  - code: turnover
    label: { en-US: Revenue }
    type: simple
    type_params:
      measure: amount
`;
      await post(request, '/api/semantic/publish', { yaml, pluginCode: 'test-fixtures' });
    } else await budgetQuery(request, code);
    await studio(page, code);
    await command(page, semantic ? /语义指标|Semantic metric/ : /命名查询|Named query/).click();
    await page
      .getByLabel(semantic ? /语义模型|Semantic model/ : /已发布查询|Published query/)
      .selectOption(code, { timeout: 15000 });
    for (const f of semantic ? ['region', 'fixture'] : ['regionId', 'actual']) {
      await page.locator('input[type=checkbox][value="' + f + '"]').check();
    }
    if (semantic) {
      await page.getByLabel(/turnover v/).check();
      await page.getByLabel(/限定字段|Restrict field/).selectOption('fixture');
      await page.getByLabel(/匹配值|Match value/).fill(code);
    } else await page.getByLabel(/regionId · (粒度键|Key)/).check();
    await page.screenshot({
      path: test.info().outputPath(semantic ? 'semantic.png' : 'query.png'),
      fullPage: true,
    });
    await command(page, /添加来源|Add source/).click();
    const result = await quality(page);
    expect(result.count).toBe(1);
    expect(Object.values(result.sample[0])).toContain(731);
    await publishData(page, 1);
    await consumeData(page, request, code, false, 1);
    await expect(page.getByTestId('sealed-preview')).toContainText('731');
  };

export const checkDS03IndependentDatasetRevisionsEnforceAuthorPermissions: Scenario = async ({
  page,
  request,
  browser,
}) => {
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: 'East',
    e2et_order_amount: 727,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  const document = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  const ds = document.datasets[0];
  ds.fields.push({ id: 'e2et_order_title', label: 'Key', type: 'string', nullable: false });
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  const recipe = { document, joins: [] };
  const data = { code, expected: 0, action: 'PUBLISH', recipe };
  const writes = await Promise.all([
    request.post(catalogApi, { data }),
    request.post(catalogApi, { data }),
  ]);
  expect(writes.map((r) => r.status()).sort()).toEqual([200, 409]);
  const denied = await actor(page, browser, [], 'all', false);
  try {
    for (const suffix of ['', '/published', '/' + code + '/1', '/' + code + '/1/check'])
      expect((await denied.page.request.get(catalogApi + suffix)).status()).toBe(403);
    expect(
      (
        await denied.page.request.post(catalogApi, {
          data: { ...data, expected: 1, action: 'WITHDRAW' },
        })
      ).status(),
    ).toBe(403);
  } finally {
    await denied.context.close();
  }
  const restricted = await actor(page, browser, []);
  try {
    const res = await restricted.page.request.get(catalogApi + '/' + code + '/1/check');
    expect(res.status()).toBe(403);
  } finally {
    await restricted.context.close();
  }
  const rows = (await (await request.get(catalogApi + '?code=' + code)).json()).data;
  expect(rows).toHaveLength(1);
};

export const checkDS04DragModelsConnectTwoHopsInspect: Scenario = async ({ page, request }) => {
  await page.setViewportSize({ width: 1640, height: 1350 });
  const code = id();
  for (const customer of ['A', 'B'])
    await post(request, '/api/dynamic/e2et_customer/create', {
      e2et_cust_code: code + customer,
      e2et_cust_name: code,
      e2et_cust_region: 'north',
    });
  for (const [index, customer] of ['A', 'A', 'B'].entries()) {
    for (const paid of [false, true])
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code + (paid ? 'paid' : 'sale'),
        e2et_order_remark: paid ? code + index : code + customer,
        e2et_order_desc: code + index,
        e2et_order_date: ['2025-12-31', '2026-02-01', '2026-02-01'][index],
        e2et_order_amount: (paid ? [1, 5, 44] : [10, 20, 70])[index],
        e2et_order_type: 'normal',
        e2et_order_status: 'draft',
        e2et_order_urgent: false,
      });
  }
  await studio(page, code);
  const board = page.getByTestId('model-board');
  await page.getByRole('button', { name: /关联画布|Model canvas/ }).click();
  await expect(page.getByTestId('model-canvas')).toBeFocused();
  await page.getByLabel(/搜索模型|Find models/).fill('e2et_customer');
  await page
    .getByTestId('palette-e2et_customer')
    .dragTo(board, { targetPosition: { x: 110, y: 80 } });
  await expect(page.getByLabel(/业务模型|Business model/)).toHaveValue('e2et_customer');
  await page.getByLabel(/数据集编码|Dataset code/).fill('buyers');
  for (const name of ['e2et_cust_code', 'e2et_cust_name']) {
    const box = page.locator('input[type=checkbox][value="' + name + '"]');
    await box.check();
    if (name === 'e2et_cust_code') await box.locator('../..').getByRole('checkbox').last().check();
  }
  await page.getByLabel(/筛选字段|Filter field/).selectOption('e2et_cust_name');
  await page.getByLabel(/等于|Equals/).fill(code);
  await command(page, /添加数据集|Add dataset/).click();
  const first = page.getByTestId('node-buyers');
  const before = await first.boundingBox();
  await first
    .getByRole('button')
    .first()
    .dragTo(board, { targetPosition: { x: 125, y: 165 } });
  expect((await first.boundingBox())!.y).toBeGreaterThan(before!.y + 35);
  const fields = [
    'e2et_order_title',
    'e2et_order_remark',
    'e2et_order_amount',
    'e2et_order_status',
  ];
  await project(
    page,
    'orders',
    'e2et_order',
    [...fields, 'e2et_order_desc', 'e2et_order_date'],
    ['e2et_order_remark', 'e2et_order_desc', 'e2et_order_status'],
    'e2et_order_title',
    code + 'sale',
  );
  await page
    .getByTestId('port-buyers-e2et_cust_code')
    .dragTo(page.getByTestId('port-orders-e2et_order_remark'));
  await command(page, /设置汇总|Set aggregate/).click();
  await project(
    page,
    'paid',
    'e2et_order',
    fields,
    ['e2et_order_remark', 'e2et_order_status'],
    'e2et_order_title',
    code + 'paid',
  );
  await page
    .getByTestId('port-orders-e2et_order_desc')
    .dragTo(page.getByTestId('port-paid-e2et_order_remark'));
  await command(page, /设置汇总|Set aggregate/)
    .last()
    .click();
  await command(page, /自动布局|Arrange/).click();
  await expect(page.getByTestId('execution-plan')).toContainText('orders → paid', {
    timeout: 15000,
  });
  await expect(board).toContainText('1:N');
  await expect(board).toContainText('1:1');
  await page.getByTestId('port-paid-e2et_order_remark').click();
  await page.getByTestId('port-orders-e2et_order_desc').click();
  await expect(page.getByTestId('model-canvas')).toContainText(/无法连接|Choose matching/);
  await command(page, /自动布局|Arrange/).click();
  await page.getByLabel(/指标名称|Measure name/).fill('PaidShare');
  await page.getByLabel(/分子|Numerator/).selectOption({ index: 2 });
  await page.getByLabel(/分母|Denominator/).selectOption({ index: 1 });
  await command(page, /添加计算|Add calculation/).click();
  await page.getByLabel(/计算方式|Calculation/).selectOption('distinct');
  await page.getByLabel(/指标名称|Measure name/).fill('Titles');
  await page.getByLabel(/去重字段|Distinct field/).selectOption('orders.e2et_order_title');
  await command(page, /添加计算|Add calculation/).click();
  for (const method of ['opening', 'closing', 'weighted']) {
    await page.getByLabel(/计算方式|Calculation/).selectOption(method);
    await page.getByLabel(/指标名称|Measure name/).fill(method);
    await page.getByLabel(/计量字段|Measure field/).selectOption('orders.e2et_order_amount');
    if (method === 'weighted')
      await page.getByLabel(/权重字段|Weight field/).selectOption('e2et_order_amount');
    else await page.getByLabel(/快照日期|Snapshot date/).selectOption('e2et_order_date');
    await command(page, /添加计算|Add calculation/).click();
  }
  const result = await quality(page);
  if (process.env.REPORT_SNAPSHOT_TEST === '1') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const check = await db.query(
        'WITH a AS (SELECT e2et_order_date AS d,e2et_order_amount AS n FROM mt_e2et_order WHERE e2et_order_title=$1) SELECT sum(n) FILTER(WHERE d=(SELECT min(d) FROM a)) AS opening, sum(n) FILTER(WHERE d=(SELECT max(d) FROM a)) AS closing,sum(n*n)/nullif(sum(n),0) AS weighted FROM a',
        [code + 'sale'],
      );
      expect(['opening', 'closing', 'weighted'].map((k) => Number(check.rows[0][k]))).toEqual([
        10, 90, 54,
      ]);
    } finally {
      await db.end();
    }
  }
  const buyerA = result.sample.find((r: Record<string, string>) => r.e2et_cust_code === code + 'A');
  for (const [label, value] of [
    ['opening', 10],
    ['closing', 20],
    ['weighted', 500 / 30],
  ] as const) {
    const key = result.fields.find((f: { label: string }) => f.label === label).id;
    expect(buyerA[key]).toBeCloseTo(value);
  }
  expect(result.count).toBe(2);
  expect(result.plan.map((s: { dataset: string }) => s.dataset)).toEqual([
    'buyers',
    'orders',
    'paid',
  ]);
  const ratio = result.fields.find((f: { label: string }) => f.label === 'PaidShare').id;
  expect(
    result.sample.find((r: Record<string, string>) => r.e2et_cust_code === code + 'A')[ratio],
  ).toBeCloseTo(0.2);
  const parentKey = page.getByLabel(/主表键|Master key/).last();
  const detailKey = page.getByLabel(/明细键|Detail key/).last();
  const split = page.getByLabel(/桥表均摊|Split by bridge/).last();
  await parentKey.selectOption('e2et_order_status');
  await detailKey.selectOption('e2et_order_status');
  expect((await quality(page)).issues).toContain('MASTER_DUPLICATE');
  const weight = page.getByLabel(/桥表分摊权重|Bridge weight/).last();
  await weight.selectOption('e2et_order_amount');
  await expect(page.getByText(/同一归属的权重不一致|conflicting weights/)).toBeVisible({
    timeout: 12000,
  });
  await expect(command(page, /发布数据集|Publish dataset/)).toBeDisabled();
  await split.check();
  await expect(weight).toHaveValue('');
  const allocated = await quality(page);
  expect(allocated.issues).toEqual([]);
  await expect(page.getByTestId('execution-plan')).toContainText(
    /归属去重与均摊|Deduplicate and split/,
  );
  const lineage = page.getByTestId('measure-lineage');
  await lineage.locator('summary').click();
  await expect(lineage).toContainText(/最晚有效日期合计|Sum on last valid date/);
  expect(allocated.quality.at(-1).cardinality).toBe('N:N');
  const paidField = allocated.plan.at(-1).outputs[0];
  expect(allocated.sample.map((r: Record<string, number>) => r[paidField])).toEqual([25, 25]);
  await split.uncheck();
  await parentKey.selectOption('e2et_order_desc');
  await detailKey.selectOption('e2et_order_remark');
  expect((await quality(page)).issues).toEqual([]);
  await page.getByTestId('model-canvas').screenshot({ path: test.info().outputPath('canvas.png') });
  await page.getByTestId('quality').screenshot({ path: test.info().outputPath('plan.png') });
  await publishData(page, 1);
  const saved = (await (await request.get(catalogApi + '/' + code + '/1')).json()).data;
  expect(saved.positions.paid.x).toBeGreaterThan(saved.positions.orders.x);
  const cycle = {
    ...saved,
    joins: saved.joins.map((j: { dataset: string }) =>
      j.dataset === 'orders' ? { ...j, parent: 'paid' } : j,
    ),
  };
  expect((await request.post(catalogApi + '/preflight', { data: cycle })).status()).toBe(422);
  for (const grid of [false, true]) {
    const pid = await consumeData(page, request, code, grid, 1);
    await expect(page.getByTestId('sealed-preview')).toContainText('0.63');
    await page
      .getByTestId('sealed-preview')
      .screenshot({ path: test.info().outputPath(grid ? 'canvas-grid.png' : 'canvas-block.png') });
    const doc = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    const totals = (await post(request, preview(pid), {})).totals;
    for (const [label, value] of [
      ['PaidShare', 0.5],
      ['Titles', 1],
      ['opening', 10],
      ['closing', 90],
      ['weighted', 54],
    ] as const) {
      const key = doc.measures.find((m: { label: string }) => m.label === label).id;
      expect(totals[key]).toBe(value);
    }
  }
};

export const checkDP01PrepareTwoModelProjectionsInspectFused: Scenario = async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1640, height: 1290 });
  const code = id();
  for (const [batch, region, sku, amount] of [
    ['a', 'north', 'web', 11],
    ['a', 'NORTH', 'web', 12],
    ['a', 'south', 'shop', 5],
    ['b', 'north', 'shop', 17],
    ['b', 'south', 'web', 7],
    ['b', 'south', 'shop', 1],
  ] as const)
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code + batch,
      e2et_order_remark: region,
      e2et_order_desc: sku,
      e2et_order_amount: amount,
      e2et_order_type: 'normal',
      e2et_order_status: 'draft',
      e2et_order_urgent: false,
    });
  await studio(page, code);
  const region = 'e2et_order_remark',
    sku = 'e2et_order_desc',
    amount = 'e2et_order_amount',
    title = 'e2et_order_title';
  for (const batch of ['a', 'b'])
    await project(
      page,
      'orders' + batch,
      'e2et_order',
      [title, region, sku, amount],
      [amount],
      title,
      code + batch,
    );
  const panel = page.getByTestId('preparation'),
    form = panel.getByTestId('step-form');
  const add = async (kind: string) => panel.getByTestId('add-' + kind).click();
  const apply = async () => form.getByRole('button', { name: /应用步骤|Apply step/ }).click();
  const col = async (key: string) =>
    form.locator('input[type=checkbox][value="' + key + '"]').check();
  const output = async (key: string) => {
    await form.getByLabel(/输出编码|Output code/).fill(key);
    await form.getByLabel(/显示名称|Display name/).fill(key);
  };
  await add('append');
  await form.getByLabel(/追加来源|Append source/).selectOption('ordersb');
  await apply();
  await add('clean');
  await form.getByLabel(/处理方式|Operation/).selectOption('upper');
  await form.getByLabel(/处理字段|Input field/).selectOption(region);
  await apply();
  await add('calculate');
  await output('net');
  const expr = form.getByLabel(/计算表达式|Expression/);
  await expr.fill('=@missing*2');
  await expect(form.getByRole('button', { name: /应用步骤|Apply step/ })).toBeDisabled();
  await expr.fill('=ROUND(@e2et_order_amount*2,2)');
  await expect(form).toContainText(/依赖字段|Dependencies/);
  await form.screenshot({ path: test.info().outputPath('prep-expression.png') });
  await apply();
  await add('filter');
  await form.getByLabel(/处理方式|Operation/).selectOption('gt');
  await form.getByLabel(/处理字段|Input field/).selectOption('net');
  await form.getByLabel(/处理值|Value/).fill('2');
  await apply();
  await add('dedupe');
  await col(amount);
  await apply();
  await panel.getByTestId('stage-5').dragTo(panel.getByTestId('stage-4'));
  await expect(panel.getByTestId('stage-4')).toContainText(/去重|Deduplicate/);
  await panel.getByRole('button', { name: /下移|Down/ }).click();
  await add('group');
  await col(region);
  await col(sku);
  await form.getByLabel(/值字段|Value field/).selectOption('net');
  await output('sales');
  await apply();
  await add('pivot');
  await col(region);
  await form.getByLabel(/类别字段|Category field/).selectOption(sku);
  await form.getByLabel(/值字段|Value field/).selectOption('sales');
  await form.getByLabel(/类别值|Category value/).fill('web');
  await form.getByLabel(/列编码|Column code/).fill('online');
  await form.getByRole('button', { name: /新增透视列|Add pivot column/ }).click();
  await form
    .getByLabel(/类别值|Category value/)
    .last()
    .fill('shop');
  await form
    .getByLabel(/列编码|Column code/)
    .last()
    .fill('store');
  await apply();
  await panel.getByRole('button', { name: /编辑步骤|Edit step/ }).click();
  await form
    .getByLabel(/类别值|Category value/)
    .last()
    .fill('missing');
  await apply();
  await expect(panel.getByRole('alert')).toContainText(/透视类别|pivot categories/, {
    timeout: 15000,
  });
  await expect(command(page, /发布数据集|Publish dataset/)).toBeDisabled();
  await panel.getByTestId('stage-6').click();
  await expect(panel.getByTestId('stage-preview')).toContainText('46');
  const qualityToggle = panel
    .getByTestId('stage-preview')
    .locator('summary')
    .filter({ hasText: /样本质量|Sample quality/ });
  await qualityToggle.click();
  await expect(panel.getByTestId('stage-preview').locator('meter').first()).toBeVisible();
  await panel
    .getByTestId('stage-preview')
    .screenshot({ path: test.info().outputPath('sample.png') });
  await qualityToggle.click();
  await panel.getByTestId('stage-7').click();
  await panel.getByRole('button', { name: /编辑步骤|Edit step/ }).click();
  await form
    .getByLabel(/类别值|Category value/)
    .last()
    .fill('shop');
  await apply();
  await add('unpivot');
  await col('online');
  await col('store');
  await output('turnover');
  await apply();
  const result = await quality(page);
  expect(result.stages.map((s: { output: number }) => s.output)).toEqual([
    3, 6, 6, 6, 5, 5, 4, 2, 4,
  ]);
  expect(result.stages.map((s: { pass: number }) => s.pass)).toEqual([0, 1, 2, 2, 2, 2, 3, 4, 5]);
  expect(result.grain).toEqual([region, 'category']);
  expect(
    result.sample.find(
      (r: Record<string, string>) => r[region] === 'NORTH' && r.category === 'online',
    ).turnover,
  ).toBe(46);
  await panel.getByTestId('stage-7').click();
  await expect(panel.getByTestId('stage-preview')).toContainText('46');
  await panel.screenshot({ path: test.info().outputPath('prep-pivot.png') });
  await panel.getByTestId('stage-8').click();
  await expect(panel.getByTestId('stage-preview')).toContainText('online');
  await expect(panel.getByTestId('step-changes')).toContainText('→');
  await panel.screenshot({ path: test.info().outputPath('prep-flow.png') });
  const trace = panel.getByTestId('field-trace');
  await trace.locator('summary').click();
  const selected = trace.getByLabel(/追溯输出字段|Trace output field/);
  await selected.selectOption('turnover');
  const values = trace.getByTestId('trace-values');
  const context = trace.getByTestId('trace-context');
  for (const text of ['web', 'shop', 'sales', 'net', 'ROUND', 'ordersa', 'ordersb'])
    await expect(values).toContainText(text);
  await expect(values).toContainText(/执行批次 5|Pass 5/);
  await expect(context).toContainText(/筛选|Filter/);
  await expect(context).toContainText(/去重|Deduplicate/);
  await expect(context).toContainText(/转大写|Uppercase/);
  await trace.screenshot({ path: test.info().outputPath('DP01-lineage.png') });
  await selected.selectOption('category');
  await expect(values).toContainText(/来自列名|From column names/);
  await expect(values).not.toContainText('ROUND');
  await panel.getByTestId('stage-6').click();
  await trace.locator('summary').click();
  await selected.selectOption('sales');
  await expect(values).toContainText('ROUND');
  await expect(values).not.toContainText('web');
  await trace.locator('summary').click();
  await panel.getByTestId('stage-8').click();
  await publishData(page, 1);
  const saved = (await (await request.get(catalogApi + '/' + code + '/1')).json()).data;
  expect(saved.steps[2].expr.kind).toBe('round');
  const bad = structuredClone(saved);
  bad.steps[6].columns[1].value = 'missing';
  const rejected = await request.post(catalogApi, {
    data: { code, expected: 1, action: 'PUBLISH', recipe: bad },
  });
  expect(rejected.status()).toBe(422);
  expect(await rejected.text()).toContain('PREP_7_CATEGORY');
  for (const grid of [false, true]) {
    const pid = await consumeData(page, request, code, grid, 1);
    const doc = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    const key = doc.measures.find((m: { label: string }) => m.label === 'turnover').id;
    expect((await post(request, preview(pid), {})).totals[key]).toBe(104);
    await expect(page.getByTestId('sealed-preview')).toContainText(grid ? '80.00' : '46.00');
    await page
      .getByTestId('sealed-preview')
      .screenshot({ path: test.info().outputPath(grid ? 'prep-grid.png' : 'prep-block.png') });
  }
};

export const checkDP02MillionRowSQLPartialsSpillAnd: Scenario = async ({ page, request }) => {
  test.setTimeout(180000);
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_amount: 1,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    policy: { exportMaxRows: 1000000, timeoutMs: 120000 },
    fromSql:
      "SELECT pid,i AS seq, (i % 1250) AS bucket,e2et_order_amount AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,1000000) AS series(i) WHERE e2et_order_title = '" +
      code +
      "'",
    fields: ['seq', 'bucket', 'amount'].map((fieldCode) => ({
      fieldCode,
      columnExpr: fieldCode,
      dataType: 'number',
      operators: ['eq'],
      sortable: true,
    })),
  });
  await page.setViewportSize({ width: 1640, height: 1290 });
  await studio(page, code);
  await command(page, /命名查询|Named query/).click();
  await page.getByLabel(/已发布查询|Published query/).selectOption(code, { timeout: 15000 });
  for (const f of ['seq', 'bucket', 'amount']) {
    await page.locator('input[type=checkbox][value="' + f + '"]').check();
    if (f !== 'amount')
      await page.getByLabel(new RegExp(f + '(类型| type)')).selectOption('integer');
  }
  await page.getByLabel(/seq · (粒度键|Key)/).check();
  await command(page, /添加来源|Add source/).click();
  const panel = page.getByTestId('preparation'),
    form = panel.getByTestId('step-form');
  await panel.getByTestId('add-group').click();
  await form.locator('input[value="bucket"]').check();
  await form.getByLabel(/值字段|Value field/).selectOption('amount');
  await form.getByLabel(/输出编码|Output code/).fill('sales');
  await form.getByLabel(/显示名称|Display name/).fill('Sales');
  await form.getByLabel(/SQL /).check();
  await form.getByRole('button', { name: /应用步骤|Apply step/ }).click();
  const started = Date.now();
  const result = await quality(page, 35000);
  console.log('DP02', Date.now() - started, JSON.stringify(result.cost));
  expect(result.count).toBe(1250);
  expect(result.cost.inputRows).toBe(1000000);
  expect(result.cost.partialRows).toBeLessThan(310000);
  expect(result.cost.spillBytes).toBeGreaterThan(0);
  expect(result.stages[0].sample[9]).toMatchObject({ seq: 10, bucket: 10, amount: 1 });
  expect(result.sample[0]).toEqual({ bucket: 1, sales: 800 });
  await expect(panel.getByTestId('scale-cost')).toContainText('1000000');
  await panel.screenshot({ path: test.info().outputPath('scale.png') });
  await publishData(page, 1);
  const pinned = await (
    await request.get(catalogApi + '/' + code + '/1/check', { timeout: 35000 })
  ).json();
  expect(pinned.data.count).toBe(1250);
  expect(pinned.data.sample).toEqual(result.sample);
};

export const checkDP03PartialAggregatesMatchRowExecutionEnforce: Scenario = async ({
  page,
  request,
}) => {
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_amount: 1,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  const source = async (seq: string, limit: number) => {
    const queryCode = id();
    await post(request, '/api/meta/named-queries', {
      code: queryCode,
      title: queryCode,
      status: 'published',
      resourceCode: 'e2et_order',
      actionCode: 'read',
      policy: { exportMaxRows: limit, timeoutMs: 120000 },
      fromSql:
        'SELECT pid,' +
        seq +
        " AS seq, CASE WHEN i<=5000 THEN 1 ELSE 2 END AS bucket,i AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,5001) AS series(i) WHERE e2et_order_title = '" +
        code +
        "'",
      fields: ['seq', 'bucket', 'amount'].map((fieldCode) => ({
        fieldCode,
        columnExpr: fieldCode,
        dataType: 'number',
        operators: ['eq'],
        sortable: true,
      })),
    });
    return { kind: 'namedQuery', queryCode, args: [] };
  };
  const doc = block(await source('i', 5001), 'seq', 'amount');
  const ds = doc.datasets[0];
  ds.fields[0].type = 'integer';
  ds.fields.push({ id: 'bucket', label: 'Bucket', type: 'integer', nullable: true });
  const metric = { id: 'sales', label: 'Sales', op: 'sum', field: 'amount' };
  const step = { kind: 'group', keys: ['bucket'], metrics: [metric], scaled: true };
  const recipe = { document: doc, joins: [], steps: [step] };
  for (const op of ['sum', 'count', 'min', 'max', 'avg']) {
    metric.op = op;
    step.scaled = false;
    const base = await post(request, catalogApi + '/preflight', recipe);
    step.scaled = true;
    const actual = await post(request, catalogApi + '/preflight', recipe);
    expect(actual.sample).toEqual(base.sample);
    if (op === 'avg')
      expect(actual.sample).toEqual([
        { bucket: 1, sales: 2500.5 },
        { bucket: 2, sales: 5001 },
      ]);
  }
  metric.op = 'sum';
  ds.source = await source('i', 5001);
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  for (const grid of [false, true]) {
    const pid = await consumeData(page, request, code, grid, 1);
    const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    const measure = saved.measures.find((m: { label: string }) => m.label === 'Sales');
    expect((await post(request, preview(pid), {})).totals[measure.id]).toBe(12507501);
    await expect(page.getByTestId('sealed-preview')).toContainText(/5,?001\.00/);
    await expect(page.getByTestId('sealed-preview')).toContainText(/12,?502,?500\.00/);
  }
  for (const [bad, status, reason] of [
    [await source('i / 2', 5001), 422, 'PREP_1_INVALID_INPUT'],
    [await source('i', 5000), 413, 'PREP_1_INPUT_LIMIT'],
  ] as const) {
    ds.source = bad;
    const res = await request.post(catalogApi + '/preflight', { data: recipe });
    expect(res.status()).toBe(status);
    expect(await res.text()).toContain(reason);
  }
};
