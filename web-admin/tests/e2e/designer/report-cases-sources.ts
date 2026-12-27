import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { openAsRole } from '../rbac/rbac-helpers';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  preview,
  seed,
  block,
  actor,
  sealBlock,
  command,
  studio,
} from './report-dataset-support';

export const checkR06ThreeScopedNamedQueriesJoinAt: Scenario = async ({ request, page }) => {
  const { doc } = await seed(request);
  const { pid } = await save(request, id(), doc);
  const result = await post(request, preview(pid), {});
  expect(result.totals).toMatchObject({
    actual: 1008,
    amount: 1008,
    paid: 680,
    'cell/balance': 328,
  });
  expect(result.groups).toHaveLength(4);
  expect(result.groups.find((g: { key: string[] }) => g.key[1] === 'S01').values.amount).toBe(325);
  expect(result.sources.find((s: { id: string }) => s.id === 'sales').strategy).toBe(
    'SOURCE_GROUP',
  );
  expect((await post(request, preview(pid), { region: 'R2' })).totals).toMatchObject({
    actual: 285,
    amount: 285,
    paid: 270,
    'cell/balance': 15,
  });
  await page.goto('/report-designer/' + pid);
  await page.getByRole('button', { name: /预览数据|Preview data/ }).click();
  await expect(page.getByTestId('report-dataset')).toContainText('328');
  expect(result.calendar.months).toEqual(['2026-09', '2026-10', '2026-11']);
  const first = result.calendar.rows.find((row: { key: string[] }) => row.key[1] === 'S01');
  expect(first.values).toEqual(['102', '103', '120']);
  expect(first.windows).toMatchObject({
    yoy: ['0.2'],
    running: ['325'],
    position: ['1'],
    priorVisible: ['103'],
  });
  const second = result.calendar.rows.find((row: { key: string[] }) => row.key[1] === 'S02');
  expect(second.values).toEqual(['80', null, '120']);
  expect(second.windows).toMatchObject({ mom: [null], yoy: [null], priorVisible: ['80'] });
  const calendar = page.getByTestId('report-calendar');
  const seller = calendar.getByRole('row').filter({ hasText: 'S01' });
  await expect(seller).toContainText('16.50%');
  await expect(seller).toContainText('20.00%');
  await expect(calendar).not.toContainText('2025-11');
  await page.screenshot({ path: test.info().outputPath('reconciliation.png') });
  const panel = page.getByTestId('report-dataset');
  await panel.getByRole('combobox', { name: /区域|Region/ }).selectOption('R2');
  await panel.getByRole('button', { name: /预览数据|Preview data/ }).click();
  await expect(panel.locator('tfoot').locator('td').last()).toHaveText('15');
  await panel.locator('input[type=date]').first().fill('2026-12-01');
  await panel.getByRole('button', { name: /预览数据|Preview data/ }).click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.locator('tfoot')).toHaveCount(0);
};

export const checkR06PhysicalModelAndGovernedSemanticMetric: Scenario = async ({
  browser,
  request,
  page,
}) => {
  const code = id();
  for (const [region, amount] of [
    ['R1', 325],
    ['R2', 285],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  const physical = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  physical.datasets[0].fields.push({
    id: 'e2et_order_title',
    type: 'string',
    nullable: false,
    label: 'Title',
  });
  physical.datasets[0].filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  const model = await save(request, id(), physical);
  expect((await post(request, preview(model.pid), {})).totals.amount).toBe(610);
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
  const governed = block({ kind: 'semantic', modelCode: code, version: '0.1' }, 'region', 'amount');
  governed.datasets[0].fields.push({
    id: 'fixture',
    type: 'string',
    nullable: false,
    label: 'Fixture',
  });
  governed.datasets[0].grain.push('fixture');
  governed.datasets[0].filters = [
    {
      field: 'fixture',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  const m = governed.measures[0];
  delete m.op;
  delete m.field;
  Object.assign(m, { kind: 'metric', metricCode: 'turnover', version: '0.1' });
  const semantic = await save(request, id(), governed);
  const value = await post(request, preview(semantic.pid), {});
  expect(value.totals.amount).toBe(610);
  expect(value.sources[0].strategy).toBe('SEMANTIC_GROUP');
  await page.goto('/report-designer/' + semantic.pid);
  await page.getByRole('button', { name: /预览数据|Preview data/ }).click();
  await expect(page.getByTestId('report-dataset')).toContainText('610');
  await page.screenshot({ path: test.info().outputPath('metric.png') });
  const metricUser = await actor(page, browser, ['meta.semantic.use']);
  try {
    expect(metricUser.permissions).not.toContain('model.e2et_order.read');
    const permitted = await post(metricUser.page.request, preview(semantic.pid), {});
    expect(permitted.totals.amount).toBe(610);
    const denied = await metricUser.page.request.post(preview(model.pid), { data: {} });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).data).toBeFalsy();
  } finally {
    await metricUser.context.close();
  }
  m.version = '0.2';
  const drift = await save(request, id(), governed);
  const rejected = await request.post(preview(drift.pid), { data: {} });
  expect(rejected.status(), await rejected.text()).toBe(400);
  expect(await rejected.text()).toContain('METRIC_REVISION');
};

export const checkR06AMillionInputFactsAreGrouped: Scenario = async ({ request }) => {
  const marker = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: marker,
    e2et_order_amount: 1,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  for (const groups of [50, 501, 5000]) {
    const code = id();
    await post(request, '/api/meta/named-queries', {
      code,
      title: code,
      status: 'published',
      resourceCode: 'e2et_order',
      actionCode: 'read',
      fromSql:
        'SELECT pid, (i % ' +
        groups +
        ") AS bucket, e2et_order_amount AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,1000000) AS series(i) WHERE e2et_order_title = '" +
        marker +
        "'",
      fields: [
        {
          fieldCode: 'bucket',
          columnExpr: 'bucket',
          dataType: 'number',
          operators: ['eq'],
          sortable: true,
        },
        { fieldCode: 'amount', columnExpr: 'amount', dataType: 'number', operators: ['eq'] },
      ],
    });
    const d = block({ kind: 'namedQuery', queryCode: code, args: [] }, 'bucket', 'amount');
    d.datasets[0].fields[0].type = 'integer';
    const { pid } = await save(request, id(), d);
    const res = await request.post(preview(pid), { data: {}, timeout: 35000 });
    expect(res.status(), (await res.text()).slice(0, 450)).toBe(groups <= 1000 ? 200 : 400);
    if (groups <= 1000) {
      const { data } = await res.json();
      expect(data.totals.amount).toBe(1000000);
      expect(data.sources[0]).toMatchObject({ rows: groups, strategy: 'SOURCE_GROUP' });
    } else {
      expect(await res.text()).toContain('RESULT_LIMIT');
      expect((await res.json()).data).toBeNull();
    }
  }
};

export const checkR06ConcurrentPaymentCommitCannotSplitA: Scenario = async ({
  request,
  page,
  browser,
}) => {
  const { Client } = await import('pg');
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const { doc, key } = await seed(request);
  const { pid } = await save(request, id(), doc);
  const manager = await actor(page, browser, ['model.e2et_order.read', 'e2et.order.read']);
  try {
    const writer = new Client(PG_CONN);
    await writer.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
      await writer.query('LOCK TABLE mt_e2et_order IN ACCESS EXCLUSIVE MODE NOWAIT');
      const update = await writer.query(
        "UPDATE mt_e2et_order SET e2et_order_amount=110 WHERE e2et_order_title=$1 AND e2et_order_desc='S01' AND e2et_order_amount=100",
        [key + 'receipts'],
      );
      expect(update.rowCount).toBe(1);
      const inFlight = post(manager.page.request, preview(pid), {});
      try {
        await expect
          .poll(
            async () =>
              (
                await writer.query(
                  "SELECT EXISTS (SELECT FROM pg_locks WHERE relation='mt_e2et_order'::regclass AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting",
                )
              ).rows[0].waiting,
            { timeout: 9000 },
          )
          .toBe(true);
        await writer.query('COMMIT');
      } finally {
        await writer.query('ROLLBACK');
      }
      expect((await inFlight).totals['cell/balance']).toBe(328);
    } finally {
      await writer.end();
    }
    await manager.page.goto('/report-designer/' + pid);
    await manager.page.getByRole('button', { name: /预览数据|Preview data/ }).click();
    await expect(manager.page.getByTestId('report-dataset').locator('tfoot')).toContainText('318');
    await manager.page.screenshot({ path: test.info().outputPath('refreshed.png') });
  } finally {
    await manager.context.close();
  }
};

export const checkR06DeniedSemanticSourcesAndIncompatibleSnapshots: Scenario = async ({
  request,
  page,
}) => {
  const code = id();
  const yaml = `version: "0.1"
semantic_model:
  code: ${code}
  label: { en-US: Private source boundary }
  model_ref: core_dashboard_suggestion
  primary_entity: record
entities:
  - name: record
    type: primary
    field_ref: pid
dimensions:
  - code: title
    field_ref: core_dashboard_title
    type: categorical
measures:
  - code: records
    agg: SUM
    expr: id
metrics:
  - code: total
    label: { en-US: Total }
    type: simple
    type_params:
      measure: records
`;
  await post(request, '/api/semantic/publish', { yaml, pluginCode: 'test-fixtures' });
  const doc = block({ kind: 'semantic', modelCode: code, version: '0.1' }, 'title', 'amount');
  const m = doc.measures[0];
  delete m.field;
  delete m.op;
  Object.assign(m, { kind: 'metric', metricCode: 'total', version: '0.1' });
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const response = page.waitForResponse((r) => r.url().endsWith(preview(pid)));
  await page.getByRole('button', { name: /预览数据|Preview data/ }).click();
  expect((await response).status()).toBe(403);
  const panel = page.getByTestId('report-dataset');
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.locator('tfoot')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('denied.png') });
  doc.datasets[0].source = { kind: 'dataset', code: 'unsealed', version: '1' };
  const cross = await save(request, id(), doc);
  const refused = await request.post(preview(cross.pid), { data: {} });
  expect(refused.status()).toBe(400);
  expect(await refused.text()).toContain('NO_DETAIL_FALLBACK');
  const remote = block({ kind: 'dataset', code: 'unsealed', version: '1' }, 'title', 'amount');
  const external = await save(request, id(), remote);
  const invalid = await request.post(preview(external.pid), { data: {} });
  expect(invalid.status()).toBe(400);
  expect(await invalid.text()).toContain('SNAPSHOT_DOMAIN');
};

export const checkR06ReconciliationBySellerIsEquivalentFor: Scenario = async ({ request }) => {
  const { key, doc } = await seed(request);
  const expected = await post(request, preview((await save(request, id(), doc)).pid), {});
  const semanticCode = id();
  const yaml = `version: "0.1"
semantic_model:
  code: ${semanticCode}
  label: { en-US: Monthly sales }
  model_ref: e2et_order
  primary_entity: record
entities:
  - name: record
    type: primary
    field_ref: id
dimensions:
  - code: region_id
    field_ref: e2et_order_remark
    type: categorical
  - code: seller_id
    field_ref: e2et_order_desc
    type: categorical
  - code: month
    field_ref: e2et_order_date
    type: categorical
  - code: fixture
    field_ref: e2et_order_title
    type: categorical
measures:
  - code: amount
    agg: SUM
    expr: e2et_order_amount
metrics:
  - code: confirmed_revenue
    label: { en-US: Revenue }
    type: simple
    type_params:
      measure: amount
`;
  await post(request, '/api/semantic/publish', { yaml, pluginCode: 'test-fixtures' });
  const sales = doc.datasets[0];
  sales.fields.push({ id: 'fixture', label: 'Fixture', type: 'string', nullable: false });
  sales.filters.push({
    field: 'fixture',
    operator: 'eq',
    value: { kind: 'literal', value: key + 'sales' },
    missing: 'reject',
  });
  const sem = structuredClone(doc);
  sem.datasets[0].source = { kind: 'semantic', modelCode: semanticCode, version: '0.1' };
  sem.datasets[0].grain.push('fixture');
  const metric = sem.measures[0];
  delete metric.op;
  delete metric.field;
  Object.assign(metric, { kind: 'metric', metricCode: 'confirmed_revenue', version: '0.1' });
  sales.source = { kind: 'model', modelCode: 'e2et_order' };
  const physical: Record<string, string> = {
    regionId: 'e2et_order_remark',
    sellerId: 'e2et_order_desc',
    month: 'e2et_order_date',
    actual: 'e2et_order_amount',
    fixture: 'e2et_order_title',
  };
  function remap(doc: ReturnType<typeof load>, mapping: Record<string, string>) {
    const sales = doc.datasets[0];
    const bind = (field: string) => mapping[field] ?? field;
    sales.grain = sales.grain.map(bind);
    sales.fields.forEach((f: { id: string }) => (f.id = bind(f.id)));
    for (const f of [...sales.filters, ...sales.orderBy]) f.field = bind(f.field);
    if (doc.measures[0].field) doc.measures[0].field = bind('actual');
    const analytics = doc.layout.analytics;
    for (const rel of analytics.relations) for (const k of rel.keys) k.master = bind(k.master);
    analytics.axes[0].field = bind('month');
    for (const c of doc.layout.cells) {
      const n = c.content;
      if (n.kind === 'bandMember' && ['regionId', 'sellerId'].includes(n.field))
        n.field = bind(n.field);
      if (n.kind === 'window') {
        n.partitionBy = n.partitionBy.map(bind);
        n.orderBy = bind(n.orderBy);
      }
      if (n.kind === 'subreport') for (const b of n.bindings) if (b.field) b.field = bind(b.field);
    }
  }
  remap(sem, { regionId: 'region_id', sellerId: 'seller_id' });
  remap(doc, physical);
  for (const variant of [sem, doc]) {
    const { pid } = await save(request, id(), variant);
    const result = await post(request, preview(pid), {});
    expect(result.totals).toEqual(expected.totals);
    expect(result.groups).toHaveLength(4);
    expect(result.groups).toEqual(expect.arrayContaining(expected.groups));
  }
};

export const checkR06ManagerReconcilesAuthorizedRecordsAndSelf: Scenario = async ({
  browser,
  request,
  page,
}) => {
  const { doc } = await seed(request);
  const { pid } = await save(request, id(), doc);
  const manager = await actor(page, browser, ['model.e2et_order.read', 'e2et.order.read']);
  try {
    const result = await post(manager.page.request, preview(pid), {});
    expect(result.totals['cell/balance']).toBe(328);
    expect(result.groups.find((g: { key: string[] }) => g.key[1] === 'S01').values.amount).toBe(
      325,
    );
    await manager.page.goto('/report-designer/' + pid);
    await manager.page.getByRole('button', { name: /预览数据|Preview data/ }).click();
    await expect(manager.page.getByTestId('report-dataset').locator('tfoot td').last()).toHaveText(
      '328',
    );
  } finally {
    await manager.context.close();
  }
  const seller = await actor(page, browser, ['model.e2et_order.read', 'e2et.order.read'], 'self');
  try {
    const result = await post(seller.page.request, preview(pid), {});
    expect(result.groups).toEqual([]);
    expect(result.totals.amount).toBe(0);
  } finally {
    await seller.context.close();
  }
};

export const checkR06IdenticalReportCodesInDistinctTenants: Scenario = async ({
  browser,
  request,
  page,
}) => {
  const code = id();
  const doc = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  const first = await save(request, code, doc);
  const account = await provisionOwnedTenantUser(page, id());
  const session = await openAsRole(browser, account.email, account.password, 'zh-CN');
  try {
    const other = session.page.request;
    const space = await post(other, '/api/tenant-selection/process', {
      action: 'create',
      clientRequestId: randomUUID(),
      tenantName: id(),
      displayName: 'Reports',
    });
    expect(space.status).toBe('success');
    await other.post('/_action/switch-space', { form: { tenantId: String(space.tenantId) } });
    const second = await save(other, code, doc);
    expect(second.pid).not.toBe(first.pid);
    const scope = '/api/report-portal/stewards?query=';
    for (const [client, own, external] of [
      [request, first.pid, second.pid],
      [other, second.pid, first.pid],
    ] as const) {
      const list = async (query: string) => {
        const response = await client.get(scope + encodeURIComponent(query));
        expect(response.status()).toBe(200);
        return (await response.json()).data.map((row: { pid: string }) => row.pid);
      };
      expect(await list(code)).toEqual([own]);
      expect(await list(external)).toEqual([]);
    }
    for (const [client, pid] of [
      [other, first.pid],
      [request, second.pid],
    ] as const) {
      const inaccessible = await client.post(preview(pid), { data: {} });
      expect(inaccessible.status()).toBe(404);
      expect((await inaccessible.json()).data).toBeFalsy();
    }
    // Exercise a real, readable publication and sealed file in the first tenant.
    const fixture = await seed(request, request, true);
    const { pid } = await save(request, id(), fixture.doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const headers = () => ({ 'Idempotency-Key': id() });
    const run = await request.post('/api/report-runs', {
      headers: headers(),
      data: {
        pid,
        revision: 1,
        publication: 1,
        parameters: {},
        options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
      },
    });
    expect(run.ok()).toBeTruthy();
    const { runId, state } = (await run.json()).data;
    expect(state).toBe('SUCCEEDED');
    const path = '/api/report-runs/' + runId;
    const readOwn = async (route: string) => {
      const own = await request.get(route);
      expect(own.status()).toBe(200);
      const denied = await other.get(route);
      expect(denied.status()).toBe(404);
      expect((await denied.json()).data).toBeFalsy();
      return own;
    };
    await readOwn(path + '/pages/1');
    expect((await (await readOwn(path + '/print')).body()).subarray(0, 5).toString()).toBe('%PDF-');
    for (const format of ['pdf', 'xlsx']) {
      const url = path + '/exports?format=' + format;
      const foreign = await other.post(url, { headers: headers() });
      expect(foreign.status()).toBe(404);
      expect((await foreign.json()).data).toBeFalsy();
      const job = await request.post(url, { headers: headers() });
      expect(job.ok()).toBeTruthy();
      const { jobId } = (await job.json()).data;
      const status = '/api/report-jobs/' + jobId;
      await expect
        .poll(async () => (await (await request.get(status)).json()).data.state, {
          timeout: 25000,
        })
        .toBe('SUCCEEDED');
      await readOwn(status);
      const bytes = await (await readOwn('/api/report-artifacts/' + jobId + '/content')).body();
      if (format === 'pdf') expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      else {
        const XLSX = await import('xlsx');
        const book = XLSX.read(bytes, { type: 'buffer' });
        const values = book.SheetNames.flatMap((n) =>
          Object.values(book.Sheets[n]).map((c) => c.v),
        );
        expect(values).toEqual(expect.arrayContaining(['S01', 325]));
      }
    }
    expect((await (await other.get('/api/report-library?pid=' + pid)).json()).data).toEqual([]);
    expect((await (await other.get('/api/report-runs?pid=' + pid)).json()).data).toEqual([]);
  } finally {
    await session.context.close();
  }
};

export const checkR06SemanticTotalsRecomputeAVGDistinctAnd: Scenario = async ({
  request,
  page,
  browser,
}) => {
  const code = id();
  for (const [region, seller, value, posted] of [
    ['R1', 'A', 20, '2025-12-31'],
    ['R1', 'B', 40, '2026-01-01'],
    ['R2', 'A', 120, '2026-01-31'],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: seller,
      e2et_order_amount: value,
      e2et_order_date: posted,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  const yaml = `version: "0.1"
semantic_model:
  code: ${code}
  label: { en-US: Exact totals }
  model_ref: e2et_order
  primary_entity: order_id
entities:
  - { name: order_id, type: primary, field_ref: id }
dimensions:
  - { code: posted, label: { zh-CN: 入账日期, en-US: Posted }, field_ref: e2et_order_date, type: time, time_grains: [year,quarter,month,week,day] }
  - { code: region, label: { zh-CN: 区域, en-US: Region }, field_ref: e2et_order_remark, type: categorical }
  - { code: seller, label: { zh-CN: 销售员, en-US: Seller }, field_ref: e2et_order_desc, type: categorical }
  - { code: fixture, label: { zh-CN: 核算批次, en-US: Batch }, field_ref: e2et_order_title, type: categorical }
measures:
  - { code: mean_value, agg: AVG, expr: e2et_order_amount }
  - { code: salespeople, agg: COUNT_DISTINCT, expr: e2et_order_desc }
  - { code: revenue, agg: SUM, expr: e2et_order_amount }
metrics:
  - code: average_order
    label: { en-US: Average }
    type: simple
    type_params: { measure: mean_value }
  - code: people
    label: { en-US: Sellers }
    type: simple
    type_params: { measure: salespeople }
  - code: per_seller
    label: { zh-CN: 人均销售额, en-US: Sales per seller }
    type: ratio
    type_params: { numerator: revenue, denominator: salespeople }
`;
  await post(request, '/api/semantic/publish', { yaml, pluginCode: 'test-fixtures' });
  const doc = block({ kind: 'semantic', modelCode: code, version: '0.1' }, 'region', 'amount');
  const ds = doc.datasets[0];
  ds.fields.push({ id: 'fixture', label: 'Fixture', nullable: false, type: 'string' });
  ds.grain.push('fixture');
  ds.filters = [
    {
      field: 'fixture',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  doc.measures = ['average_order', 'people', 'per_seller'].map((metricCode, i) => ({
    kind: 'metric',
    id: ['amount', 'sellers', 'perSeller'][i],
    label: metricCode,
    metricCode,
    version: '0.1',
    dataset: ds.id,
    format: doc.measures[0].format,
  }));
  const { pid } = await save(request, id(), doc);
  const result = await post(request, preview(pid), {});
  expect(result.totals).toEqual({ amount: 60, sellers: 2, perSeller: 90 });
  if (process.env.REPORT_SNAPSHOT_TEST === '1') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const { rows } = await db.query(
        `SELECT e2et_order_remark AS region, avg(e2et_order_amount) AS amount,
                count(DISTINCT e2et_order_desc) AS sellers,
                sum(e2et_order_amount) / nullif(count(DISTINCT e2et_order_desc), 0) AS per_seller
         FROM mt_e2et_order WHERE e2et_order_title=$1
         GROUP BY ROLLUP(e2et_order_remark) ORDER BY region NULLS LAST`,
        [code],
      );
      expect(rows.map((row) => row.region)).toEqual(['R1', 'R2', null]);
      const weeks = await db.query(
        `SELECT to_char(date_trunc('week', e2et_order_date), 'YYYY-MM-DD') AS monday,
                sum(e2et_order_amount) / nullif(count(DISTINCT e2et_order_desc), 0) AS ratio
         FROM mt_e2et_order WHERE e2et_order_title=$1
           AND e2et_order_date >= DATE '2026-01-01' AND e2et_order_date < DATE '2026-02-01'
         GROUP BY 1 ORDER BY 1`,
        [code],
      );
      expect(weeks.rows.map((row) => [row.monday, Number(row.ratio)])).toEqual([
        ['2025-12-29', 40],
        ['2026-01-26', 120],
      ]);
      for (const row of rows) {
        let actual = result.totals;
        if (row.region !== null) {
          const scoped = structuredClone(doc);
          scoped.datasets[0].filters.push({
            field: 'region',
            operator: 'eq',
            value: { kind: 'literal', value: row.region },
            missing: 'reject',
          });
          const saved = await save(request, id(), scoped);
          actual = (await post(request, preview(saved.pid), {})).totals;
        }
        expect(actual).toEqual({
          amount: Number(row.amount),
          sellers: Number(row.sellers),
          perSeller: Number(row.per_seller),
        });
      }
    } finally {
      await db.end();
    }
  }
  const live = structuredClone(doc);
  const source = live.datasets[0];
  source.fields.push({ id: 'seller', label: 'Seller', type: 'string', nullable: false });
  source.grain.push('seller');
  source.fields[0].label = 'Region';
  live.parameters = [
    { id: 'batch', kind: 'text', label: 'Batch', required: true, input: 'user', default: code },
  ];
  source.filters[0].value = { kind: 'param', param: 'batch' };
  live.measures[2].label = 'Sales per seller';
  live.layout.blocks = [
    {
      kind: 'groupedTable',
      id: 'grouped',
      dataset: source.id,
      repeatHeader: true,
      grandTotal: true,
      groups: ['region', 'seller'].map((field) => ({ field, subtotal: true })),
      measures: ['perSeller'],
    },
  ];
  const savedLive = await save(request, id(), live);
  expect((await post(request, preview(savedLive.pid), {})).totals.perSeller).toBe(90);
  await page.goto('/report-designer/' + savedLive.pid);
  const run = await sealBlock(page);
  const panel = page.getByTestId('run-metrics');
  await panel.getByRole('button', { name: /实时指标下钻|Explore live metrics/ }).click();
  await panel.getByRole('button', { name: /Sales per seller/ }).click();
  await expect(panel.getByTestId('semantic-total')).toContainText('90');
  await expect(panel.getByTestId('semantic-definition')).toHaveCount(0);
  await panel.getByRole('button', { name: /· Region$/ }).click();
  await panel.getByRole('button', { name: /· R1$/ }).click();
  await panel.getByRole('button', { name: /· Seller$/ }).click();
  await expect(panel.getByTestId('semantic-total')).toContainText('30');
  await expect(panel.getByRole('row').filter({ hasText: 'B' }).getByRole('cell').last()).toHaveText(
    '40',
  );
  await panel.screenshot({ path: test.info().outputPath('live-drill.png') });
  const metricsUrl = '/api/report-runs/' + run.runId + '/metrics';
  const sealedPage = async () =>
    (await (await request.get('/api/report-runs/' + run.runId + '/pages/1')).json()).data.pages[0];
  const originalPage = await sealedPage();
  const printed = originalPage.lines.map((line: { boxes: { raw: string }[] }) =>
    line.boxes.map((b) => b.raw),
  );
  expect(
    printed.some(
      ([region, note, amount]: string[]) =>
        region === 'R1' && note === '小计' && Number(amount) === 30,
    ),
  ).toBe(true);
  expect(
    printed.some(([, note, amount]: string[]) => note === '合计' && Number(amount) === 90),
  ).toBe(true);
  const menu = await request.get(metricsUrl);
  expect(menu.headers()['cache-control']).toContain('no-store');
  expect((await menu.json()).data).toEqual([{ id: 'perSeller', label: 'Sales per seller' }]);
  const drillUrl = metricsUrl + '/drill';
  const baseQuery = { measure: 'perSeller', filters: {} };
  const level = await post(request, drillUrl, baseQuery);
  expect(level.available.sort()).toEqual(['region', 'seller']);
  expect(JSON.stringify(level)).not.toMatch(/e2et_order|fixture|per_seller/);
  for (const change of [
    { measure: 'sellers' },
    { filters: { fixture: 'other' } },
    { dimension: 'posted__year' },
  ]) {
    expect((await request.post(drillUrl, { data: { ...baseQuery, ...change } })).status()).toBe(
      422,
    );
  }
  const gridLive = structuredClone(live);
  const none = { mode: 'none' };
  const cell = (id: string, row: string, column: string, content: object, left?: string) => ({
    id,
    row,
    column,
    content,
    scope: { left: left ? { mode: 'explicit', cell: left } : none, top: none },
  });
  gridLive.layout = {
    kind: 'cellGrid',
    dataset: source.id,
    rows: ['header', 'groups', 'total'].map((id) => ({ id, heightMm: 8 })),
    columns: ['area', 'sales'].map((id) => ({ id, widthMm: 45 })),
    freeze: { rows: 1, columns: 0 },
    repeatHeaderRows: 1,
    merges: [],
    cells: [
      cell('areaLabel', 'header', 'area', { kind: 'text', text: 'Region' }),
      cell('salesLabel', 'header', 'sales', { kind: 'text', text: 'Sales per seller' }),
      cell('areaMember', 'groups', 'area', {
        kind: 'dimension',
        field: 'region',
        expand: 'down',
        order: 'asc',
      }),
      cell('areaValue', 'groups', 'sales', { kind: 'measure', measure: 'perSeller' }, 'areaMember'),
      cell('allLabel', 'total', 'area', { kind: 'text', text: 'Overall' }),
      cell('allValue', 'total', 'sales', { kind: 'measure', measure: 'perSeller' }),
    ],
  };
  const savedGrid = await save(request, id(), gridLive);
  await page.goto('/report-designer/' + savedGrid.pid);
  const gridRun = await sealBlock(page);
  const gridPage = (
    await (await request.get('/api/report-runs/' + gridRun.runId + '/pages/1')).json()
  ).data.pages[0];
  const gridRows = gridPage.lines.map((line: { boxes: { raw: string }[] }) =>
    line.boxes.map((b) => b.raw),
  );
  for (const [name, value] of [
    ['R1', 30],
    ['R2', 120],
    ['Overall', 90],
  ]) {
    expect(
      gridRows.some(([label, amount]: string[]) => label === name && Number(amount) === value),
      JSON.stringify(gridRows),
    ).toBe(true);
  }
  await panel.getByRole('button', { name: /实时指标下钻|Explore live metrics/ }).click();
  await panel.getByRole('button', { name: /Sales per seller/ }).click();
  await panel.getByRole('button', { name: /· Region$/ }).click();
  await expect(
    panel.getByRole('row').filter({ hasText: 'R1' }).getByRole('cell').last(),
  ).toHaveText('30');
  await expect(panel.getByRole('button', { name: /· Seller$/ })).toHaveCount(0);
  await panel.screenshot({ path: test.info().outputPath('live-grid.png') });
  const adjusted = {
    kind: 'derived',
    id: 'adjusted',
    label: 'Adjusted index',
    dataset: source.id,
    format: live.measures[0].format,
    expr: {
      kind: 'binary',
      op: 'div',
      left: { kind: 'measure', measure: 'perSeller' },
      right: { kind: 'measure', measure: 'sellers' },
    },
  };
  const calculated = structuredClone(live);
  calculated.measures.push(adjusted);
  calculated.layout.blocks[0].measures = ['adjusted'];
  const alternate = id();
  await post(request, '/api/semantic/publish', {
    yaml: yaml
      .replace('code: ' + code, 'code: ' + alternate)
      .replace('code: region,', 'code: district,'),
    pluginCode: 'test-fixtures',
  });
  const countSeller = (region: string, seller: string) =>
    post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: alternate,
      e2et_order_remark: region,
      e2et_order_desc: seller,
      e2et_order_amount: 1,
      e2et_order_date: '2026-01-01',
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  await countSeller('R1', 'A');
  await countSeller('R1', 'B');
  await countSeller('R2', 'C');
  const linked = structuredClone(gridLive);
  const detail = structuredClone(source);
  detail.id = 'counts';
  detail.source.modelCode = alternate;
  detail.filters[0].value = { kind: 'literal', value: alternate };
  detail.fields = [
    { id: 'district', label: 'District', type: 'string', nullable: false },
    detail.fields.find((f: { id: string }) => f.id === 'fixture'),
  ];
  detail.grain = ['district', 'fixture'];
  detail.orderBy = [{ field: 'district', direction: 'asc' }];
  linked.datasets.push(detail);
  linked.measures[1].dataset = detail.id;
  linked.measures.push(adjusted);
  linked.layout.analytics = {
    bands: [],
    axes: [],
    relations: [
      {
        id: 'regional',
        dataset: detail.id,
        keys: [{ master: 'region', detail: 'district' }],
        cardinality: 'oneToMany',
        orphans: 'reject',
        empty: 'null',
      },
    ],
  };
  for (const c of linked.layout.cells) {
    if (c.content.kind === 'measure') c.content.measure = 'adjusted';
    if (c.id === 'salesLabel') c.content.text = 'Adjusted index';
  }
  for (const [name, definition] of [
    ['block', calculated],
    ['grid', linked],
  ] as const) {
    const entry = await save(request, id(), definition);
    const previewData = await post(request, preview(entry.pid), {});
    const expectedTotal = name === 'grid' ? 30 : 45;
    expect(previewData.totals.adjusted).toBe(expectedTotal);
    await page.goto('/report-designer/' + entry.pid);
    const current = await sealBlock(page);
    const path = '/api/report-runs/' + current.runId + '/metrics';
    expect((await (await request.get(path)).json()).data).toEqual([
      { id: 'adjusted', label: 'Adjusted index' },
    ]);
    const hidden = await request.post(path + '/drill', {
      data: { measure: 'sellers', filters: {} },
    });
    expect(hidden.status()).toBe(422);
    const regional = await post(request, path + '/drill', {
      measure: 'adjusted',
      filters: {},
      dimension: 'region',
    });
    expect(regional.total).toBe(String(expectedTotal));
    expect(regional.groups).toEqual([
      { member: 'R1', value: '15' },
      { member: 'R2', value: '120' },
    ]);
    expect(JSON.stringify(regional)).not.toMatch(/fixture|district|per_seller|salespeople/);
    const explorer = page.getByTestId('run-metrics');
    await explorer.getByRole('button', { name: /实时指标下钻|Explore live metrics/ }).click();
    await explorer.getByRole('button', { name: /Adjusted index/ }).click();
    await expect(explorer.getByTestId('semantic-total')).toContainText(String(expectedTotal));
    await explorer.getByRole('button', { name: /· Region$/ }).click();
    await expect(
      explorer.getByRole('row').filter({ hasText: 'R1' }).getByRole('cell').last(),
    ).toHaveText('15');
    await explorer.screenshot({ path: test.info().outputPath('derived-' + name + '.png') });
    const scoped = await post(request, path + '/drill', {
      measure: 'adjusted',
      filters: { region: 'R1' },
    });
    expect(scoped.total).toBe('15');
    const readSeal = async () =>
      (await (await request.get('/api/report-runs/' + current.runId + '/pages/1')).json()).data
        .pages[0];
    const sealed = await readSeal();
    const amounts = sealed.lines.map((line: { boxes: { raw: string }[] }) =>
      line.boxes.map((box) => box.raw),
    );
    expect(
      amounts.some(
        (cells: string[]) =>
          cells.includes(name === 'grid' ? 'Overall' : '合计') &&
          Number(cells.at(-1)) === expectedTotal,
      ),
      JSON.stringify(amounts),
    ).toBe(true);
    if (name === 'grid') {
      for (const group of regional.groups) {
        expect(Number(amounts.find((cells: string[]) => cells[0] === group.member)?.at(-1))).toBe(
          Number(group.value),
        );
      }
      expect(regional.available).toEqual(['region']);
      for (const data of [
        { dimension: 'seller', filters: {} },
        { filters: { district: 'R1' } },
        { filters: { fixture: alternate } },
      ]) {
        expect(
          (
            await request.post(path + '/drill', { data: { measure: 'adjusted', ...data } })
          ).status(),
        ).toBe(422);
      }
      await countSeller('R3', 'D');
      await explorer.getByRole('button', { name: /· Region$/ }).click();
      await expect(explorer.getByRole('alert')).toContainText(
        /分组成员不一致|Group members differ/,
      );
      await expect(explorer.getByTestId('semantic-total')).toHaveCount(0);
      await expect(explorer.getByRole('row')).toHaveCount(0);
      expect(await readSeal()).toEqual(sealed);
    }
  }
  await studio(page, code);
  await command(page, /语义指标|Semantic metric/).click();
  await page.getByLabel(/语义模型|Semantic model/).selectOption(code, { timeout: 15000 });
  await page.locator('input[type=checkbox][value="fixture"]').check();
  await page.getByLabel(/per_seller v/).check();
  await page.getByLabel(/限定字段|Restrict field/).selectOption('fixture');
  await page.getByLabel(/匹配值|Match value/).fill(code);
  await command(page, /添加来源|Add source/).click();
  const explorer = page.getByTestId('semantic-explorer');
  const explore = (name: RegExp) => explorer.getByRole('button', { name }).click();
  await explore(/语义下钻|Explore metric/);
  await expect(explorer.getByTestId('semantic-total')).toContainText('90');
  await expect(explorer.getByTestId('semantic-definition')).toContainText(
    'SUM(e2et_order.e2et_order_amount)',
  );
  await expect(explorer.getByTestId('semantic-definition')).toContainText(
    'COUNT_DISTINCT(e2et_order.e2et_order_desc)',
  );
  await explorer.locator('summary').click();
  await expect(explorer.getByTestId('semantic-definition')).toBeVisible();
  await explore(/· (区域|Region)$/);
  const row = (v: string) => explorer.getByRole('row').filter({ hasText: v });
  await expect(row('R1').getByRole('cell').last()).toHaveText('30');
  await expect(row('R2').getByRole('cell').last()).toHaveText('120');
  await explore(/· R1$/);
  await expect(explorer.getByTestId('semantic-total')).toContainText('30');
  await explore(/· (销售员|Seller)$/);
  await expect(row('A').getByRole('cell').last()).toHaveText('20');
  await expect(row('B').getByRole('cell').last()).toHaveText('40');

  await explorer.locator('summary').click();
  await expect(explorer.getByTestId('semantic-definition')).toBeVisible();
  await explorer.screenshot({ path: test.info().outputPath('semantic-drill.png') });
  await explore(/返回|Back to/);
  await expect(explorer.getByTestId('semantic-total')).toContainText('90');
  await expect(row('R2')).toBeVisible();
  await explore(/· (入账日期 · 年|Posted · Year)$/);
  await expect(row('2025').getByRole('cell').last()).toHaveText('20');
  await expect(row('2026').getByRole('cell').last()).toHaveText('80');
  await explore(/下钻 · 2026$|Drill into · 2026$/);
  await expect(explorer.getByTestId('semantic-total')).toContainText('80');
  await explore(/· (入账日期 · 季度|Posted · Quarter)$/);
  await explore(/下钻 · 2026 Q1|Drill into · 2026 Q1/);
  await explore(/· (入账日期 · 月|Posted · Month)$/);
  await expect(row('2026-01').getByRole('cell').last()).toHaveText('80');
  await explore(/下钻 · 2026-01$|Drill into · 2026-01$/);
  await explore(/· (入账日期 · 周|Posted · Week)$/);
  await expect(row('2025-12-29').getByRole('cell').last()).toHaveText('40');
  await expect(row('2026-01-26').getByRole('cell').last()).toHaveText('120');
  await explorer.screenshot({ path: test.info().outputPath('semantic-time.png') });
  await explore(/下钻 · 周起始日 2025-12-29|Drill into · Week of 2025-12-29/);
  await explore(/· (入账日期 · 日|Posted · Day)$/);
  await expect(row('2026-01-01').getByRole('cell').last()).toHaveText('40');
  await expect(row('2025-12-31')).toHaveCount(0);
  await explore(/下钻 · 2026-01-01|Drill into · 2026-01-01/);
  await explore(/· (区域|Region)$/);
  await explore(/下钻 · R1|Drill into · R1/);
  await explore(/· (销售员|Seller)$/);
  await expect(explorer).toContainText(/没有更多可下钻|No further dimensions/);
  const endpoint = '/api/report-datasets/semantic/drill';
  const payload = {
    model: code,
    version: '0.1',
    metric: 'per_seller',
    metricVersion: '0.1',
    filters: { fixture: code },
    dimension: 'region',
  };
  for (const [change, status] of [
    [{ dimension: 'fixture' }, 422],
    [{ dimension: 'unpublished' }, 422],
    [{ dimension: 'posted__hour' }, 422],
    [{ filters: { fixture: code, posted__month: '2026-01-31' } }, 422],
    [{ metricVersion: 'stale' }, 409],
  ] as const) {
    const response = await request.post(endpoint, { data: { ...payload, ...change } });
    expect(response.status()).toBe(status);
  }
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: 'R1',
    e2et_order_desc: 'A',
    e2et_order_amount: 20,
    e2et_order_date: '2026-01-01',
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
  expect((await post(request, drillUrl, baseQuery)).total).toBe('100');
  expect(await sealedPage()).toEqual(originalPage);
  const denied = await actor(page, browser, ['model.e2et_order.read', 'e2et.order.read']);
  try {
    const blocked = await denied.page.request.post(drillUrl, { data: baseQuery });
    expect([403, 404]).toContain(blocked.status());
    expect(await blocked.text()).not.toContain('perSeller');
    const response = await denied.page.request.post(endpoint, { data: payload });
    expect(response.status()).toBe(403);
    expect(await response.text()).not.toContain('e2et_order_amount');
  } finally {
    await denied.context.close();
  }
  const edit = await request.put('/api/report-definitions/' + savedLive.pid, {
    data: { revision: 1, title: 'Revised', dsl: { ...live, title: 'Revised' } },
  });
  expect(edit.ok()).toBeTruthy();
  expect((await request.get(metricsUrl)).status()).toBe(409);
  expect((await request.post(drillUrl, { data: baseQuery })).status()).toBe(409);
};

export const checkR06AProtectedAmountBlocksSourceGrouping: Scenario = async ({
  page,
  browser,
  request,
}) => {
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const { doc } = await seed(request);
  const { pid } = await save(request, id(), doc);
  const manager = await actor(page, browser, ['model.e2et_order.read', 'e2et.order.read']);
  const path = '/api/field-mask/config';
  const modelCode = 'e2et_order',
    fieldCode = 'e2et_order_amount';
  async function existing() {
    const response = await request.get(path + '?modelCode=' + modelCode);
    expect(response.ok()).toBe(true);
    const { data } = await response.json();
    return data.filter((r: { fieldCode: string }) => r.fieldCode === fieldCode);
  }
  try {
    expect((await post(manager.page.request, preview(pid), {})).totals.amount).toBe(1008);
    expect(await existing()).toEqual([]);
    const mask = await post(request, path, {
      modelCode,
      fieldCode,
      maskType: 'FULL',
      enabled: true,
      applyToList: true,
      applyToDetail: true,
      applyToExport: true,
      replacementChar: '*',
    });
    try {
      const refused = await manager.page.request.post(preview(pid), { data: {} });
      expect(refused.status()).toBe(403);
      expect((await refused.json()).data).toBeFalsy();
    } finally {
      const removed = await request.delete(path + '/' + mask.id);
      expect(removed.ok()).toBe(true);
      expect(await existing()).toEqual([]);
    }
    expect((await post(manager.page.request, preview(pid), {})).totals.amount).toBe(1008);
  } finally {
    await manager.context.close();
  }
};
