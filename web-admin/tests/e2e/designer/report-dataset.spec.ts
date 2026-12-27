import { scoreQuestions } from './report-i03';
import { beginSegment, ladder } from './report-e08';
import { sealedRun } from './report-seal';
import { grantRolePermissionByCode } from '../../helpers/designer-role-fixtures';
import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { openAsRole, fetchRoleSnapshot } from '../rbac/rbac-helpers';
import {
  test,
  expect,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

import './report-receipt';
const facts = JSON.parse(readFileSync('tests/e2e/designer/reconciliation-facts.json', 'utf8'));

test.use({ locale: 'zh-CN' });
test.setTimeout(150000);
const id = () => 'ds' + randomUUID().replaceAll('-', '').slice(0, 10);
const load = (name: string) =>
  JSON.parse(readFileSync('../platform/src/test/resources/report/v2.1/' + name + '.json', 'utf8'));
async function post(request: APIRequestContext, path: string, data: unknown) {
  const res = await request.post(path, { data, timeout: 35000 });
  expect(res.status(), path + ' ' + (await res.text()).slice(0, 450)).toBe(200);
  const body = await res.json();
  expect(String(body.code), body.message).toMatch(/^(0|200)$/);
  return body.data;
}
const save = (request: APIRequestContext, code: string, dsl: unknown) =>
  post(request, '/api/report-definitions', { code, title: code, dsl });
const preview = (pid: string) => '/api/report-definitions/' + pid + '/datasets/preview';

async function seed(
  request: APIRequestContext,
  visibleOwner: APIRequestContext = request,
  useBusinessKeys = false,
) {
  const key = id(),
    child = id();
  const doc = load('reconciliation.cellgrid');
  for (const source of ['sales', 'orders', 'receipts'] as const) {
    const ds = doc.datasets.find((d: { id: string }) => d.id === source);
    const business = useBusinessKeys && source !== 'sales';
    ds.source.queryCode = key + source;
    for (const [region, seller, ref, value] of facts[source]) {
      await post(
        String(ref).startsWith('2025-') ? request : visibleOwner,
        '/api/dynamic/e2et_order/create',
        {
          e2et_order_title: key + source + (business ? ref : ''),
          e2et_order_remark: region,
          e2et_order_desc: seller,
          e2et_order_amount: value,
          e2et_order_type: 'normal',
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_date: source === 'sales' ? ref + '-01' : '2026-10-01',
        },
      );
    }
    const columns = [
      'e2et_order_remark',
      'e2et_order_desc',
      source === 'sales' ? 'e2et_order_date' : business ? 'business_key' : 'pid',
      'e2et_order_amount',
    ];
    await post(request, '/api/meta/named-queries', {
      code: ds.source.queryCode,
      title: key + source,
      status: 'published',
      resourceCode: 'e2et_order',
      actionCode: 'read',
      fromSql:
        'SELECT pid, ' +
        columns
          .filter((c) => c !== 'pid')
          .map((c) =>
            c === 'business_key'
              ? 'substring(e2et_order_title, ' +
                (key.length + source.length + 1) +
                ') AS business_key'
              : c,
          )
          .join(',') +
        (business
          ? " FROM mt_e2et_order WHERE e2et_order_title LIKE '"
          : " FROM mt_e2et_order WHERE e2et_order_title = '") +
        key +
        source +
        (business ? "%'" : "'") +
        (source === 'sales'
          ? ''
          : ' AND e2et_order_date BETWEEN #{params.period_start} AND #{params.period_end}'),
      fields: ds.fields.map((f: { id: string; type: string }, i: number) => ({
        fieldCode: f.id,
        columnExpr: columns[i],
        dataType: f.type === 'decimal' ? 'number' : f.type,
        sortable: true,
        operators: ['eq'],
      })),
    });
  }
  const order = load('orderList.block');
  order.datasets[0].source.queryCode = key + 'orders';
  const childReport = await save(request, child, order);
  doc.layout.cells.find((c: { id: string }) => c.id === 'orderDetail').content.reportCode = child;
  return { key, doc, childPid: childReport.pid as string };
}

test('R06 three scoped named queries join at seller grain without fan-out', async ({
  request,
  page,
}) => {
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
});

function block(source: object, dimension: string, amount: string) {
  const doc = load('orderList.block');
  doc.parameters = [];
  const ds = doc.datasets[0];
  ds.fields = [
    { id: dimension, label: 'Group', type: 'string', nullable: false },
    { id: amount, label: 'Value', type: 'decimal', nullable: false },
  ];
  ds.grain = [dimension];
  ds.orderBy = [{ field: dimension, direction: 'asc' }];
  ds.source = source;
  ds.filters = [];
  doc.measures[0].field = amount;
  doc.layout.blocks[0].columns[0].field = dimension;
  doc.layout.blocks[0].columns[1].field = amount;
  return doc;
}

test('R06 physical model and governed semantic metric give the same total', async ({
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
});

test('R06 a million input facts are grouped at source, incomplete group sets never yield totals', async ({
  request,
}) => {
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
});

// This opt-in exercise needs a dedicated disposable local DB. A table barrier makes the
// interleaving deterministic, without test hooks, sleeps or production changes.
if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  test('R06 concurrent payment commit cannot split a report snapshot', async ({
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
      await expect(manager.page.getByTestId('report-dataset').locator('tfoot')).toContainText(
        '318',
      );
      await manager.page.screenshot({ path: test.info().outputPath('refreshed.png') });
    } finally {
      await manager.context.close();
    }
  });
}

test('R06 denied semantic sources and incompatible snapshots do not fall back to detail', async ({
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
});

test('R06 reconciliation by seller is equivalent for model, named and semantic master reads', async ({
  request,
}) => {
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
});
async function actor(
  admin: Page,
  browser: Browser,
  grants: string[],
  scope = 'all',
  author = true,
  reader = true,
) {
  const code = id();
  const role = await post(admin.request, '/api/roles', {
    code,
    name: 'Dataset ' + code,
    type: 'custom',
    status: 'active',
    scopeType: 'tenant',
    defaultDataScopeType: scope,
  });
  for (const permission of [
    ...(reader ? ['report.definition.view'] : []),
    ...(author ? ['report.definition.manage'] : []),
    ...grants,
  ]) {
    await grantRolePermissionByCode(admin, code, permission);
  }
  const scopeResponse = await admin.request.put(
    '/api/permissions/matrix/' + role.pid + '/default-scope',
    { data: { scopeType: scope } },
  );
  expect(String((await scopeResponse.json()).code)).toBe('0');
  const user = await provisionOwnedTenantUser(admin, code, [code]);
  const session = await openAsRole(browser, user.email, user.password, 'zh-CN');
  const snapshot = await fetchRoleSnapshot(session.page);
  expect(snapshot.roleCodes).toContain(code);
  expect(snapshot.permissionCodes).toEqual(expect.arrayContaining(grants));
  return {
    ...session,
    memberPid: user.memberPid,
    userPid: user.userPid,
    rolePid: role.pid,
    roleCode: code,
    permissions: snapshot.permissionCodes,
  };
}

test('R06 manager reconciles authorized records and self scope excludes another owner', async ({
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
});

if (process.env.REPORT_MULTITENANT_TEST === '1')
  test('R06 identical report codes in distinct tenants do not share definitions or data', async ({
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
      expect((await (await readOwn(path + '/print')).body()).subarray(0, 5).toString()).toBe(
        '%PDF-',
      );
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
  });

test('R06 semantic totals recompute AVG, distinct and ratio across unequal groups', async ({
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
});

// Only enable on the dedicated, serial report sandbox. No pre-existing rule is modified.
if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test('R06 a protected amount blocks source grouping and clears totals', async ({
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
  });

async function budgetQuery(request: APIRequestContext, code: string) {
  const doc = load('budget.cellgrid'),
    ds = doc.datasets[0];
  ds.source = { kind: 'namedQuery', queryCode: code, args: [] };
  const columns = [
    'e2et_order_remark',
    'e2et_order_remark',
    'e2et_order_desc',
    'e2et_order_desc',
    'e2et_order_date',
    'e2et_order_amount',
    'planned',
    'cost',
    'orders',
  ];
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    fromSql:
      "SELECT pid,e2et_order_remark,e2et_order_desc,e2et_order_date,e2et_order_amount,100 AS planned,10 AS cost,1 AS orders FROM mt_e2et_order WHERE e2et_order_title='" +
      code +
      "'",
    fields: ds.fields.map((f: { id: string; type: string }, i: number) => ({
      fieldCode: f.id,
      columnExpr: columns[i],
      dataType: ['decimal', 'integer'].includes(f.type) ? 'number' : f.type,
      sortable: true,
      operators: ['eq'],
    })),
  });
  return doc;
}

test('R07 budget matrix expands parent keys and recalculates ratios after aggregation', async ({
  request,
  page,
}) => {
  const code = id();
  for (const [region, seller, month, amount] of [
    ['R1', 'A', '09', 60],
    ['R1', 'A', '10', 80],
    ['R1', 'B', '09', 30],
    ['R2', 'A', '10', 50],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: seller,
      e2et_order_date: '2026-' + month + '-01',
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  const doc = await budgetQuery(request, code);
  const { pid } = await save(request, id(), doc);
  const result = await post(request, preview(pid), {});
  expect(result.totals).toMatchObject({ actual: 220, budget: 400, margin: 180, rate: 0.55 });
  const values = (id: string) =>
    result.instances
      .filter((c: { id: string }) => c.id === id)
      .map((c: { value: string | null }) => c.value);
  expect(values('sellerTotal')).toEqual(['140', '30', '50']);
  expect(values('sellerRate')).toEqual(['0.7', '0.3', '0.5']);
  expect(values('monthTotal')).toEqual(['90', '130']);
  expect(values('sales')).toEqual(['60', '80', '30', null, null, '50']);
  expect(values('allRate')).toEqual(['0.55']);
  await page.goto('/report-designer/' + pid);
  await page.getByRole('button', { name: /预览数据|Preview data/ }).click();
  await expect(page.getByTestId('report-dataset').locator('tfoot')).toContainText('220');
  const matrix = page.getByTestId('instance-matrix');
  await expect(matrix.getByRole('row').filter({ hasText: 'R1 / A' })).toContainText('140');
  await expect(matrix.getByRole('row').filter({ hasText: 'R2 / A' })).toContainText('50');
  await expect(matrix.getByRole('row').last()).toContainText('55.0%');
  await matrix.scrollIntoViewIfNeeded();
  await matrix.screenshot({ path: test.info().outputPath('budget-matrix.png') });
});

test('R07 self scope cannot use another owner’s prior year even for matching seller keys', async ({
  browser,
  page,
  request,
}) => {
  const seller = await actor(
    page,
    browser,
    ['model.e2et_order.create', 'model.e2et_order.read', 'e2et.order.read', 'e2et.order.manage'],
    'self',
  );
  try {
    const { doc } = await seed(request, seller.page.request);
    const { pid } = await save(request, id(), doc);
    const manager = await post(request, preview(pid), {});
    expect(manager.calendar.rows[0].windows.yoy).toEqual(['0.2']);
    const result = await post(seller.page.request, preview(pid), {});
    expect(result.totals.amount).toBe(1008);
    const s01 = result.calendar.rows.find((r: { key: string[] }) => r.key[1] === 'S01');
    expect(s01.values).toEqual(['102', '103', '120']);
    expect(s01.windows.yoy).toEqual([null]);
    expect(s01.windows.running).toEqual(['325']);
    expect(JSON.stringify(result.instances)).not.toContain('2025-11');
  } finally {
    await seller.context.close();
  }
});

async function sequenceFixture(request: APIRequestContext, size: number, limit = size) {
  const code = id();
  const record = await post(request, '/api/dynamic/e2et_order/create', {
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
    policy: { exportMaxRows: limit, timeoutMs: 120000 },
    fromSql:
      'SELECT pid, i AS seq, e2et_order_amount AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,' +
      size +
      ") AS series(i) WHERE e2et_order_title = '" +
      code +
      "'",
    fields: [
      {
        fieldCode: 'seq',
        columnExpr: 'seq',
        dataType: 'number',
        operators: ['eq'],
        sortable: true,
      },
      { fieldCode: 'amount', columnExpr: 'amount', dataType: 'number', operators: ['eq'] },
    ],
  });
  return { code, record };
}

async function exportFixture(request: APIRequestContext, size: number, limit = size) {
  const { code, record } = await sequenceFixture(request, size, limit);
  const d = block({ kind: 'namedQuery', queryCode: code, args: [] }, 'seq', 'amount');
  d.datasets[0].fields[0].type = 'integer';
  d.execution = load('reconciliation.cellgrid').execution;
  const { pid } = await save(request, id(), d);
  const endpoint = '/api/report-definitions/' + pid + '/datasets/' + d.datasets[0].id + '/exports';
  const { jobId } = await post(request, endpoint, {});
  expect(jobId).toMatch(/^[0-9a-f]{32}$/);
  return { jobId, record, endpoint, pid, code };
}

async function jobStatus(request: APIRequestContext, url: string) {
  const response = await request.get(url);
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}

if (process.env.REPORT_EXPORT_TEST === '1') {
  test('R06 streaming export checks all million rows, checkpoints and authorization before delivery', async ({
    request,
  }) => {
    test.setTimeout(320000);
    const started = Date.now();
    const jobId = process.env.REPORT_RESUME_ID || (await exportFixture(request, 1000000)).jobId;
    const url = '/api/report-detail-exports/' + jobId;
    if (!process.env.REPORT_RESUME_ID) {
      await expect
        .poll(
          async () => {
            const status = await jobStatus(request, url);
            if (status.state === 'FAILED') throw new Error('Initial export failed');
            return status.parts;
          },
          { intervals: [100, 150, 200], timeout: 90000 },
        )
        .toBeGreaterThan(0);
      await post(request, url + '/pause', {});
      await expect.poll(async () => (await jobStatus(request, url)).state).toBe('PAUSED');
    }
    const paused = await jobStatus(request, url);
    expect(['PAUSED', 'INTERRUPTED']).toContain(paused.state);
    expect(paused.rows).toBeGreaterThan(0);
    expect(paused.rows).toBeLessThan(1000000);
    expect((await request.get(url + '/download')).ok()).toBe(false);
    await post(request, url + '/resume', {});
    await expect
      .poll(
        async () => {
          const state = (await jobStatus(request, url)).state;
          if (state === 'FAILED') throw new Error('Resume failed');
          return state;
        },
        { timeout: 160000 },
      )
      .toBe('READY');
    const status = await jobStatus(request, url);
    expect(status.rows).toBe(1000000);
    expect(status.reused).toBe(paused.parts);
    expect(status.parts).toBe(100);
    const ready = Date.now();
    const download = await request.get(url + '/download', { timeout: 135000 });
    expect(download.status()).toBe(200);
    const bytes = await download.body();
    const rows = JSON.parse(bytes.toString('utf-8'));
    expect(rows).toHaveLength(1000000);
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].seq !== i + 1 || rows[i].amount !== 1)
        throw new Error('incorrect export row ' + i);
    }
    const stats = {
      rows: rows.length,
      bytes: bytes.length,
      parts: status.parts,
      reused: status.reused,
      readyMs: ready - started,
      deliveryAndCheckMs: Date.now() - ready,
    };
    console.log('REPORT_CAPACITY', JSON.stringify(stats));
    await test
      .info()
      .attach('capacity', { body: JSON.stringify(stats), contentType: 'application/json' });
    expect((await request.delete(url)).ok()).toBe(true);
    expect((await request.get(url)).status()).toBe(404);
  });
  test('R06 export source overflow never produces a downloadable prefix', async ({ request }) => {
    const { jobId } = await exportFixture(request, 10001, 10000);
    const url = '/api/report-detail-exports/' + jobId;
    await expect.poll(async () => (await jobStatus(request, url)).state).toBe('FAILED');
    expect((await request.get(url + '/download')).ok()).toBe(false);
    expect((await request.delete(url)).ok()).toBe(true);
  });
}

// Handoff for an external process-restart drill on the dedicated sandbox.
if (process.env.REPORT_RESTART_DRILL === '1')
  test('R06 submit a durable export for the restart drill', async ({ request }) => {
    const { jobId } = await exportFixture(request, 1000000);
    console.log('REPORT_RESTART_JOB', jobId);
  });

if (process.env.REPORT_EXPORT_TEST === '1')
  test('R06 designer export survives refresh and invalidates on source drift', async ({
    page,
    request,
  }) => {
    const { pid, jobId, code } = await exportFixture(request, 100);
    const url = '/api/report-detail-exports/' + jobId;
    await expect.poll(async () => (await jobStatus(request, url)).state).toBe('READY');
    await page.goto('/report-designer/' + pid);
    const panel = page.getByTestId('detail-export');
    await panel.getByRole('button', { name: /导出 JSON|Export JSON/ }).click();
    await expect(panel.getByRole('status')).toContainText('100');
    await page.reload();
    await expect(panel.getByRole('status')).toContainText('100');
    const downloading = page.waitForEvent('download');
    await panel.getByRole('link').click();
    const download = await downloading;
    const path = await download.path();
    expect(JSON.parse(readFileSync(path!, 'utf8'))).toHaveLength(100);
    await panel.screenshot({ path: test.info().outputPath('detail-ready.png') });
    await panel.getByRole('button', { name: /删除任务|Delete job/ }).click();
    await expect(panel.getByRole('button', { name: /导出 JSON|Export JSON/ })).toBeVisible();
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_amount: 2,
      e2et_order_type: 'normal',
      e2et_order_status: 'draft',
      e2et_order_urgent: false,
    });
    const response = await request.get(url + '/download');
    expect(response.status()).toBe(400);
    expect((await response.json()).data).toBeFalsy();
    expect((await request.delete(url)).ok()).toBe(true);
  });

// The offline publisher runs only in an isolated integration deployment. The server
// has the test public key, never the signing key. Only synthetic records are signed.
if (process.env.REPORT_BATCH_SIGNER && process.env.REPORT_BATCH_DIRECTORY)
  test('R06 signed staging batch must match all three source revisions, watermarks and authorized rows', async ({
    request,
  }) => {
    const { sign, createHash } = await import('node:crypto');
    const { writeFileSync, unlinkSync } = await import('node:fs');
    const { join } = await import('node:path');
    const key = readFileSync(process.env.REPORT_BATCH_SIGNER!);
    const me = (await (await request.get('/api/auth/me')).json()).data;
    const tenant = String(me.user.tenantId);
    expect(tenant).toMatch(/^\d+$/);
    const version = id(),
      child = id();
    const manifest = {
      tenant,
      version,
      issuedAt: Date.now() - 5000,
      expiresAt: Date.now() + 120000,
      partitions: {} as Record<
        string,
        {
          origin: string;
          queryPid: string;
          revision: number;
          low: number;
          high: number;
          rows: number;
          sha256: string;
        }
      >,
    };
    const doc = load('reconciliation.cellgrid');
    for (const ds of doc.datasets) {
      const code = id(),
        sale = ds.id === 'sales',
        amount = ds.id === 'receipts' ? 20 : 100;
      const record = await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_remark: 'R1',
        e2et_order_desc: 'A',
        e2et_order_date: '2026-11-01',
        e2et_order_amount: amount,
        e2et_order_type: 'normal',
        e2et_order_status: 'draft',
        e2et_order_urgent: false,
      });
      const fields = [
        'e2et_order_remark',
        'e2et_order_desc',
        sale ? 'e2et_order_date' : 'pid',
        'e2et_order_amount',
      ];
      const query = await post(request, '/api/meta/named-queries', {
        code,
        title: code,
        status: 'published',
        resourceCode: 'e2et_order',
        actionCode: 'read',
        fromSql:
          "SELECT pid,e2et_order_remark,e2et_order_desc,e2et_order_date,e2et_order_amount FROM mt_e2et_order WHERE e2et_order_title='" +
          code +
          "'",
        fields: ds.fields.map((f: { id: string; type: string }, i: number) => ({
          fieldCode: f.id,
          columnExpr: fields[i],
          dataType: f.type === 'decimal' ? 'number' : f.type,
          sortable: true,
          operators: ['eq'],
        })),
      });
      const values = ['R1', 'A', sale ? '2026-11-01' : record.pid, String(amount)];
      const row = Object.fromEntries(
        ds.fields.map((f: { id: string }, i: number) => [f.id, values[i]]).sort(),
      );
      const sha256 = createHash('sha256')
        .update(JSON.stringify(row) + '\n')
        .digest('hex');
      manifest.partitions[code] = {
        origin: ds.id,
        queryPid: query.pid,
        revision: query.currentVersion ?? 0,
        low: 1,
        high: 1,
        rows: 1,
        sha256,
      };
      ds.source = { kind: 'dataset', code, version };
    }
    await save(request, child, load('orderList.block'));
    doc.layout.cells.find((c: { id: string }) => c.id === 'orderDetail').content.reportCode = child;
    const { pid } = await save(request, id(), doc);
    const path = join(process.env.REPORT_BATCH_DIRECTORY!, version + '.json');
    function publish(value: typeof manifest, corrupt = false) {
      const payload = Buffer.from(JSON.stringify(value));
      const signature = sign(null, payload, key);
      if (corrupt) signature[0] ^= 1;
      writeFileSync(
        path,
        JSON.stringify({
          payload: payload.toString('base64'),
          signature: signature.toString('base64'),
        }),
      );
    }
    async function denied(report: string, reason: string) {
      const r = await request.post(preview(report), { data: {} });
      expect(r.status()).toBe(400);
      expect(await r.text()).toContain(reason);
      expect((await r.json()).data).toBeNull();
    }
    publish(manifest);
    try {
      const result = await post(request, preview(pid), {});
      expect(result.totals['cell/balance']).toBe(80);
      expect(result.sources.map((s: { strategy: string }) => s.strategy)).toEqual(
        Array(3).fill('SEALED_BATCH'),
      );
      const wrong = structuredClone(doc);
      wrong.datasets[1].source.version = id();
      await denied((await save(request, id(), wrong)).pid, 'BATCH_MIXED');
      publish(manifest, true);
      await denied(pid, 'BATCH_SIGNATURE');
      publish({ ...manifest, expiresAt: Date.now() - 1 });
      await denied(pid, 'BATCH_EXPIRED');
      const part = Object.values(manifest.partitions)[0];
      part.low = 2;
      publish(manifest);
      await denied(pid, 'BATCH_PARTITION');
      part.low = 1;
      part.revision++;
      publish(manifest);
      await denied(pid, 'BATCH_REVISION');
      part.revision--;
      part.sha256 = '0'.repeat(64);
      publish(manifest);
      await denied(pid, 'BATCH_DIGEST');
    } finally {
      unlinkSync(path);
    }
  });

if (process.env.REPORT_VOLUME_TEST === '1')
  test('R06 concurrent admissions keep million-row artifacts isolated', async ({ request }) => {
    test.setTimeout(300000);
    const start = Date.now();
    const jobs = await Promise.all([0, 1, 2].map(() => exportFixture(request, 1000000)));
    expect(new Set(jobs.map((j) => j.jobId)).size).toBe(3);
    const times = await Promise.all(
      jobs.map(async (job) => {
        const url = '/api/report-detail-exports/' + job.jobId;
        await expect
          .poll(
            async () => {
              const s = await jobStatus(request, url);
              if (s.state === 'FAILED') throw new Error('admission failed');
              return s.state;
            },
            { timeout: 200000, intervals: [250, 500, 1000] },
          )
          .toBe('READY');
        const status = await jobStatus(request, url);
        expect(status.rows).toBe(1000000);
        expect(status.parts).toBe(100);
        return Date.now() - start;
      }),
    );
    const metrics = {
      concurrency: 3,
      rows: 3000000,
      readyMs: times,
      throughput: Math.floor(3000000000 / Math.max(...times)),
    };
    console.log('REPORT_LOAD', JSON.stringify(metrics));
    for (const job of jobs)
      expect((await request.delete('/api/report-detail-exports/' + job.jobId)).ok()).toBe(true);
  });

test('C05 C06 R08 R16 authorized child and reconciliation paper layout', async ({
  request,
  page,
}) => {
  const { doc } = await seed(request, request, true);
  const code = id();
  const api = '/api/report-definitions/paper';
  const trial = { code, dsl: doc, parameters: {} };
  const options = { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' };
  const plan = await post(request, api, { trial, options });
  expect(plan.pages).toHaveLength(2);
  const [first, last] = plan.pages;
  expect(first.widths).toHaveLength(15);
  expect(first.lines).toHaveLength(13);
  expect(last.lines).toHaveLength(7);
  expect(first.lines[0].boxes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ x: 0, colspan: 3 }),
      expect.objectContaining({ x: 4, colspan: 2 }),
    ]),
  );
  expect(first.lines[6].boxes.at(-1)).toMatchObject({ x: 14, id: 'balance', raw: '75' });
  const child = first.lines[6].boxes.find((b: { id: string }) => b.id === 'orderDetail');
  expect(child.raw).toContain('125');
  expect(child.raw).toContain('200');
  expect(child.raw).toContain('325');
  expect(first).toMatchObject({ subtotal: '313', cumulative: '313' });
  expect(last).toMatchObject({ brought: '313', subtotal: '15', cumulative: '328' });
  const slides = await post(request, api, {
    trial,
    options: { ...options, sliceMm: 120, repeatColumns: 3 },
  });
  expect(slides.pages).toHaveLength(8);
  expect(slides.pages.at(-1).cumulative).toBe('328');
  const stale = await request.post(api + '/pdf', { data: { trial, options, digest: 'stale' } });
  expect(stale.ok()).toBeFalsy();
  for (const format of ['pdf', 'xlsx']) {
    const result = await request.post(api + '/' + format, {
      data: { trial, options, digest: plan.digest },
    });
    if (!result.ok()) throw Error((await result.text()).slice(0, 320));
    const bytes = await result.body();
    expect(bytes.subarray(0, 2).toString()).toBe(format === 'pdf' ? '%P' : 'PK');
  }
  const { pid } = await save(request, code, doc);
  await page.goto('/report-designer/' + pid);
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').click({ timeout: 45000 });
  await panel
    .getByRole('combobox', { name: /页内合计|Page subtotal/ })
    .selectOption({ label: 'M6' });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet');
  await expect(sheet).toContainText('313');
  await expect(sheet.locator('[data-physical="O7"]')).toHaveText('75');
  await sheet.locator('[data-physical="O7"]').click();
  await expect(panel.getByRole('button', { name: /定位模板格|Locate template/ })).toContainText(
    'O7 ← M6',
  );
  await sheet.screenshot({ path: test.info().outputPath('RPT-R08-H-success.png') });
  await panel.getByRole('button', { name: /下一页|Next page/ }).click();
  await expect(sheet).toContainText('328');
  await expect(sheet).not.toContainText('S01');
  await sheet.screenshot({ path: test.info().outputPath('RPT-C06-H-success.png') });
  await panel.getByRole('checkbox', { name: /连续|Continuous/ }).check();
  await expect(sheet).toHaveCount(2);
  for (const format of ['pdf', 'xlsx']) {
    const delivery = page.waitForEvent('download');
    await panel
      .getByRole('button', {
        name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
      })
      .click();
    const file = await delivery;
    expect(file.suggestedFilename()).toBe(doc.title + '.' + format);
    const path = test.info().outputPath('reconciliation.' + format);
    await file.saveAs(path);
    const bytes = readFileSync(path);
    if (format === 'xlsx') {
      const XLSX = await import('xlsx');
      const book = XLSX.read(bytes, { type: 'buffer' });
      expect(book.SheetNames).toHaveLength(2);
      expect(book.Sheets[book.SheetNames[0]].O7).toMatchObject({ v: 75, t: 'n' });
      expect(book.Sheets[book.SheetNames[0]]['!merges']).toContainEqual({
        s: { r: 0, c: 4 },
        e: { r: 0, c: 5 },
      });
    } else {
      const { execFileSync } = await import('node:child_process');
      const text = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
      const pages = text.split('\f').filter((x) => x.trim());
      expect(pages).toHaveLength(2);
      expect(pages[0]).toMatch(/S01/);
      expect(pages[0]).toContain('313');
      expect(pages[1]).toContain('328');
      expect(pages[1]).not.toContain('S01');
    }
  }
  const printing = page.waitForResponse(
    (r) => r.url().endsWith('/paper/pdf') && r.request().method() === 'POST',
  );
  await panel.getByRole('button', { name: /^打印$|^Print$/ }).click();
  expect((await printing).ok()).toBeTruthy();
  await expect(
    page.locator('iframe[title="打印文档"],iframe[title="Print document"]'),
  ).toHaveAttribute('src', /^blob:/);
  await panel.getByLabel(/分片宽|Slice width/).fill('120');
  await panel.getByLabel(/重复列数|Repeat columns/).fill('3');
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(panel).toContainText('1 / 8');
  await expect(sheet).toHaveCount(8);
  await expect(sheet.last()).toContainText('328');
  await sheet.first().screenshot({ path: test.info().outputPath('RPT-R16-H-success.png') });
  await panel.getByLabel(/分片宽|Slice width/).fill('90');
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(panel.getByRole('alert')).toContainText(
    /合并区域或重复列过宽|merged and repeated columns/,
  );
  await expect(sheet).toHaveCount(0);
  await panel.screenshot({ path: test.info().outputPath('RPT-R16-N-boundary.png') });
  await panel.getByLabel(/分片宽|Slice width/).fill('0');
  await panel.getByLabel(/重复列数|Repeat columns/).fill('0');
  const limit = panel.getByLabel(/每页数据行|Rows per page/);
  const paginate = panel.getByRole('button', { name: /分页预览|Paper preview/ });
  await limit.fill('1');
  await paginate.click();
  await expect(panel.getByRole('alert')).toHaveText(
    /^(同页内容超出页面，请调整行高、列宽、每页行数或同页设置。|Adjust row heights, column widths, the row limit or keep settings\.)$/,
  );
  await expect(sheet).toHaveCount(0);
  await panel.screenshot({ path: test.info().outputPath('RPT-C06-N-boundary.png') });
  await limit.fill('12');
  await page.locator('[data-slot="A1"]').click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await bar.fill('对账单 🪁');
  await bar.press('Enter');
  await paginate.click();
  await expect(panel.getByRole('alert')).toContainText(/当前字体|unavailable in the report font/);
  await panel.screenshot({ path: test.info().outputPath('RPT-R08-N-boundary.png') });
  await bar.fill('销售与回款对账表');
  await bar.press('Enter');
  await paginate.click();
  await expect(sheet).toHaveCount(2);
  await expect(sheet.last()).toContainText('328');
});

async function monthlyOrders(request: APIRequestContext, code: string) {
  const add = async (line: string) => {
    const [region, , seller, , date, actual] = line.split(',');
    return post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: seller,
      e2et_order_date: date,
      e2et_order_amount: Number(actual),
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  };
  const rows = readFileSync(
    '../platform/src/test/resources/report/v2.1/monthlySellerBudget.csv',
    'utf8',
  )
    .trim()
    .split(/\r?\n/)
    .slice(1);
  for (const row of rows) await add(row);
  return add;
}
test('R15 grow the monthly seller matrix and compare every instance with a clean run', async ({
  page,
  request,
}) => {
  const code = id();
  const add = await monthlyOrders(request, code);
  const doc = await budgetQuery(request, code);
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const panel = page.getByTestId('trial-panel');
  async function calculate(name: RegExp) {
    const pending = page.waitForResponse(
      (r) => r.url().endsWith('/report-definitions/calculate') && r.request().method() === 'POST',
    );
    await panel.getByRole('button', { name }).click({ timeout: 45000 });
    const response = await pending;
    expect(response.ok(), (await response.text()).slice(0, 220)).toBeTruthy();
    return (await response.json()).data;
  }
  const full = /全量重算|Full calculation/;
  const original = await calculate(full);
  const sales = (x: { id: string }) => x.id === 'sales';
  expect(original.preview.instances.filter(sales)).toHaveLength(63);
  await expect(panel.getByTestId('instance-matrix')).toContainText('3512');
  await add('R1,华东,S01,沈宁,2026-12-01,100,100,55,1');
  await panel.locator('summary').first().click();
  await panel.getByLabel(/确认月份.*(结束|end)/).fill('2026-12-31');
  const next = await calculate(/增量试算|Recalculate/);
  const changed = next.preview.instances.filter(sales);
  expect(changed).toHaveLength(84);
  expect(changed.filter((c: { value: string | null }) => c.value === null)).toHaveLength(20);
  expect(next.calculation.reused).toBeGreaterThan(0);
  expect(next.calculation.evaluated).toBeGreaterThan(0);
  await expect(panel.getByTestId('instance-matrix')).toContainText('3612');
  await panel.screenshot({ path: test.info().outputPath('RPT-R15-H-success.png') });
  expect((await calculate(full)).preview.instances).toEqual(next.preview.instances);
  await panel.getByRole('combobox', { name: '区域' }).selectOption('R1');
  const restricted = await calculate(/增量试算|Recalculate/);
  expect(restricted.calculation.removed).toBeGreaterThan(0);
  expect(restricted.preview.instances.filter(sales)).toHaveLength(12);
  await expect(panel.getByTestId('instance-matrix')).not.toContainText('S04');
  await panel.screenshot({ path: test.info().outputPath('RPT-R15-N-boundary.png') });
  expect((await calculate(full)).preview.instances).toEqual(restricted.preview.instances);
});

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test('RT01 RT02 RT03 RT04 sealed run, frozen async files and subscription inbox', async ({
    page,
    request,
  }) => {
    const { key, doc } = await seed(request, request, true);
    const { pid, version } = await save(request, id(), doc);
    const input = {
      pid,
      revision: version,
      parameters: {},
      options: { version: 1, sliceMm: 0, repeatColumns: 0, contribution: 'balance' },
    };
    const headers = { 'Idempotency-Key': id() };
    const api = '/api/report-runs';
    const run = async () => {
      const res = await request.post(api, { headers, data: input, timeout: 15000 });
      expect(res.ok(), (await res.text()).slice(0, 420)).toBeTruthy();
      return sealedRun(request, res);
    };
    const original = await run();
    expect(original).toMatchObject({ state: 'SUCCEEDED', pages: 2 });
    const again = await run();
    expect(again.runId).toBe(original.runId);
    const base = api + '/' + original.runId;
    const first = await request.get(base + '/pages/1');
    expect(first.ok(), (await first.text()).slice(0, 350)).toBeTruthy();
    expect((await first.json()).data.pages[0].subtotal).toBe('313');
    expect(
      (await request.post(api, { headers, data: { ...input, revision: version + 1 } })).status(),
    ).toBe(409);
    await page.goto('/report-designer/' + pid);
    const panel = page.getByTestId('report-runtime');
    await panel.locator('summary').click({ timeout: 45000 });
    const paper = page.getByTestId('paper-panel');
    await paper.locator('summary').click();
    await paper
      .getByRole('combobox', { name: /页内合计|Page subtotal/ })
      .selectOption({ label: 'M6' });
    await paper.locator('summary').click();
    const button = (name: RegExp) => panel.getByRole('button', { name });
    await button(/运行并封存|Run and seal/).click();
    const shown = panel.getByTestId('sealed-preview');
    await expect(shown).toContainText('313', { timeout: 20000 });
    await button(/向后翻页|Forward/).click();
    await expect(shown).toContainText('328');
    await shown.screenshot({ path: test.info().outputPath('sealed.png') });
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const writer = new Client(PG_CONN);
    await writer.connect();
    try {
      const result = await writer.query(
        'update mt_e2et_order set e2et_order_amount=110 where e2et_order_title=$1 and e2et_order_amount=100',
        [key + 'receiptsP1'],
      );
      expect(result.rowCount).toBe(1);
    } finally {
      await writer.end();
    }
    for (const f of ['PDF', 'XLSX']) {
      await button(new RegExp('(?:后台导出|Queue) ' + f)).click();
    }
    await expect(panel.locator('[data-job]')).toHaveCount(4);
    await page.reload();
    await panel.locator('summary').click({ timeout: 45000 });
    const records = panel.getByTestId('run-history');
    await expect(records.locator('a')).toHaveCount(2, { timeout: 30000 });
    await records.screenshot({ path: test.info().outputPath('artifact.png') });
    const download = async (pattern: RegExp, name: string) => {
      const row = records.locator('[data-job]').filter({ hasText: pattern }).first();
      const event = page.waitForEvent('download', { timeout: 15000 });
      await row.locator('a').click({ timeout: 20000 });
      const file = await event;
      const path = test.info().outputPath(name);
      await file.saveAs(path);
      return path;
    };
    const pdf = async (pattern: RegExp, name: string) => {
      const path = await download(pattern, name);
      const { execFileSync } = await import('node:child_process');
      return execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })
        .split('\f')
        .filter((x) => x.trim());
    };
    const frozen = await pdf(/PDF/, 'sealed.pdf');
    expect(frozen).toHaveLength(2);
    expect(frozen[0]).toContain('313');
    expect(frozen[1]).toContain('328');
    const XLSX = await import('xlsx');
    const book = XLSX.read(readFileSync(await download(/XLSX/, 'sealed.xlsx')), { type: 'buffer' });
    expect(book.SheetNames).toHaveLength(2);
    expect(book.Sheets[book.SheetNames[0]].O7).toMatchObject({ v: 75, t: 'n' });
    await paper.locator('summary').click();
    await paper
      .getByRole('combobox', { name: /页内合计|Page subtotal/ })
      .selectOption({ label: 'M6' });
    await paper.locator('summary').click();
    await button(/创建订阅|Subscribe/).click();
    const schedule = panel.getByTestId('subscription').first();
    await schedule.getByRole('button', { name: /暂停订阅|Pause subscription/ }).click();
    await schedule.getByRole('button', { name: /恢复订阅|Resume subscription/ }).click();
    await schedule.getByRole('button', { name: /暂停订阅|Pause subscription/ }).click();
    page.once('dialog', (d) => d.accept());
    await schedule.getByRole('button', { name: /取消订阅|Unsubscribe/ }).click();
    await expect(panel.getByTestId('subscription')).toHaveCount(0);
    await panel.getByLabel(/订阅频率|Frequency/).selectOption('once');
    await button(/创建订阅|Subscribe/).click();
    await expect(records).toContainText(/已送达|Delivered/, { timeout: 30000 });
    await records.screenshot({ path: test.info().outputPath('inbox.png') });
    const latest = await pdf(/收件箱|Inbox/, 'inbox.pdf');
    expect(latest[0]).toContain('303');
    expect(latest[1]).toContain('318');
    const inbox = records.locator('[data-job]').filter({ hasText: /收件箱|Inbox/ });
    await expect(inbox).toHaveCount(1);
    await inbox.getByRole('button', { name: /执行详情|Run details/ }).click();
    await expect(inbox.getByTestId('attempts')).toContainText(/成功|Completed/);
    await inbox.screenshot({ path: test.info().outputPath('attempts.png') });
    const href = await inbox.locator('a').getAttribute('href');
    page.once('dialog', (d) => d.accept());
    await inbox.getByRole('button', { name: /撤销结果|Revoke result/ }).click();
    await expect(inbox).toContainText(/已撤销|Revoked/);
    expect((await request.get(href!)).status()).toBe(410);
    await records.screenshot({ path: test.info().outputPath('revoked.png') });
  });

if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  test('RT05 running cancellation, stale fences, retention and metadata invalidation', async ({
    request,
  }) => {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const writer = new Client(PG_CONN);
    const { doc, key } = await seed(request, request, true);
    const { pid, version } = await save(request, id(), doc);
    const data = {
      pid,
      revision: version,
      parameters: {},
      options: { version: 1, sliceMm: 0, repeatColumns: 0, contribution: 'balance' },
    };
    const api = '/api/report-runs';
    const start = async () => {
      const res = await request.post(api, {
        headers: { 'Idempotency-Key': id() },
        data,
        timeout: 20000,
      });
      expect(res.ok(), (await res.text()).slice(0, 180)).toBeTruthy();
      return (await res.json()).data;
    };
    const history = async () => (await (await request.get(api + '?pid=' + pid)).json()).data;
    await writer.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("SET LOCAL idle_in_transaction_session_timeout='20s'");
      await writer.query('LOCK TABLE mt_e2et_order IN ACCESS EXCLUSIVE MODE NOWAIT');
      const pending = start();
      try {
        await expect
          .poll(async () => (await history())[0]?.stage, { timeout: 9000 })
          .toBe('COMPUTE');
        const job = (await history())[0];
        const path = '/api/report-jobs/' + job.jobId;
        expect((await request.post(path + '/cancel?fence=0')).status()).toBe(409);
        for (let i = 0; i < 2; i++)
          expect((await request.post(path + '/cancel?fence=' + job.attempts)).ok()).toBeTruthy();
      } finally {
        await writer.query('ROLLBACK');
      }
      await pending;
      const cancelled = (await history())[0];
      expect(cancelled.state).toBe('CANCELLED');
      expect(cancelled.digest).toBeFalsy();
      const attempts = await request.get('/api/report-jobs/' + cancelled.jobId + '/attempts');
      expect((await attempts.json()).data).toMatchObject([{ number: 1, outcome: 'CANCELLED' }]);
      const expired = await start();
      expect(expired.state).toBe('SUCCEEDED');
      await writer.query(
        "update ab_report_run set expires_at=now()-interval '1 second' where id=$1 and report_pid=$2",
        [expired.runId, pid],
      );
      expect((await request.get(api + '/' + expired.runId + '/pages/1')).status()).toBe(410);
      expect(
        (
          await request.post(api + '/' + expired.runId + '/exports?format=pdf', {
            headers: { 'Idempotency-Key': id() },
          })
        ).status(),
      ).toBe(410);
      const current = await start();
      expect(current.state).toBe('SUCCEEDED');
      const schedulePath = '/api/report-schedules/runtime';
      const input = { input: data, format: 'xlsx', zone: 'Asia/Shanghai', cron: '0 0 8 * * *' };
      const registration = await request.post(schedulePath, {
        data: input,
        headers: { 'Idempotency-Key': id() },
      });
      const subscription = (await registration.json()).data;
      expect(subscription).toBeTruthy();
      const occurrence = async () =>
        (await history()).filter(
          (j: { subscriptionId: string }) => j.subscriptionId === subscription,
        );
      const advance = async () => {
        const update = await writer.query(
          "update ab_report_subscription set next_at=now()-interval '1 hour' where id=$1 and report_pid=$2",
          [subscription, pid],
        );
        expect(update.rowCount).toBe(1);
      };
      await advance();
      await expect
        .poll(async () => (await occurrence())[0]?.state, { timeout: 15000 })
        .toBe('SUCCEEDED');
      expect(await occurrence()).toHaveLength(1);
      const cursor = await writer.query(
        "select next_at>now() as future,extract(hour from next_at at time zone 'Asia/Shanghai')::int as hour from ab_report_subscription where id=$1",
        [subscription],
      );
      expect(cursor.rows[0]).toMatchObject({ future: true, hour: 8 });
      const revision = await request.put('/api/report-definitions/' + pid, {
        data: { revision: version, title: doc.title, dsl: { ...doc, title: '修订后的对账报表' } },
      });
      expect(revision.ok(), (await revision.text()).slice(0, 250)).toBeTruthy();
      expect((await revision.json()).data.version).toBe(version + 1);
      await advance();
      await expect
        .poll(async () => (await occurrence())[0]?.error, { timeout: 15000 })
        .toBe('REVISION_CHANGED');
      expect((await occurrence())[0].deliveredAt).toBeFalsy();
      expect((await request.delete(schedulePath + '/' + subscription)).ok()).toBeTruthy();
      // A sealed export must remain available even with the original fact table locked.
      await writer.query('BEGIN');
      await writer.query("SET LOCAL idle_in_transaction_session_timeout='25s'");
      await writer.query('LOCK TABLE mt_e2et_order IN ACCESS EXCLUSIVE MODE NOWAIT');
      const url = api + '/' + current.runId + '/exports?format=pdf';
      const headers = { 'Idempotency-Key': id() };
      const submit = async () => (await (await request.post(url, { headers })).json()).data;
      const jobs = await Promise.all([submit(), submit()]);
      expect(jobs[0].jobId).toBe(jobs[1].jobId);
      const jobPath = '/api/report-jobs/' + jobs[0].jobId;
      await expect
        .poll(async () => (await (await request.get(jobPath)).json()).data.state, {
          timeout: 20000,
        })
        .toBe('SUCCEEDED');
      const download = '/api/report-artifacts/' + jobs[0].jobId + '/content';
      expect((await request.get(download)).ok()).toBeTruthy();
      await writer.query('ROLLBACK');
      const updated = await writer.query(
        "update ab_named_query set status='deprecated' where code=$1 and status='published' returning id",
        [key + 'receipts'],
      );
      expect(updated.rowCount).toBe(1);
      expect((await request.get(download)).status()).toBe(403);
      expect((await request.get(api + '/' + current.runId + '/pages/1')).status()).toBe(403);
    } finally {
      await writer.end();
    }
  });
}

test('RT06 independent subscription inboxes enforce row scope and replay once per recipient', async ({
  request,
  browser,
  page,
}) => {
  const seller = await actor(
    page,
    browser,
    [
      'model.e2et_order.create',
      'model.e2et_order.read',
      'e2et.order.read',
      'e2et.order.manage',
      'report.export.execute',
      'report.schedule.manage',
    ],
    'self',
  );
  try {
    const self = seller.page.request;
    const { doc, key } = await seed(request, self, true);
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: key + 'receiptsP5',
      e2et_order_remark: 'R1',
      e2et_order_desc: 'S01',
      e2et_order_amount: 10,
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_date: '2026-10-01',
    });
    const { pid, version } = await save(request, id(), doc);
    const dispatch = process.env.REPORT_DELIVERY_TEST === '1';
    if (dispatch)
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        expected: 0,
        revision: version,
        role: '*',
      });
    const headers = { 'Idempotency-Key': id() };
    const data = {
      input: {
        pid,
        revision: version,
        publication: dispatch ? 1 : undefined,
        parameters: {},
        options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
      },
      format: 'pdf',
      zone: 'Asia/Shanghai',
      firstAt: new Date().toISOString(),
    };
    const path = '/api/report-schedules/runtime';
    const deliver = async (client: APIRequestContext) => {
      const channel = client === self ? 'WECOM' : 'EMAIL';
      const register = async () => {
        const response = await client.post(path, {
          headers,
          data: dispatch ? { ...data, channel } : data,
        });
        expect(response.ok(), (await response.text()).slice(0, 230)).toBeTruthy();
        return (await response.json()).data;
      };
      const subscription = await register();
      const history = async () =>
        (await (await client.get('/api/report-runs?pid=' + pid)).json()).data;
      await expect
        .poll(async () => (await history())[0]?.state, { timeout: 25000 })
        .toBe('SUCCEEDED');
      expect(await register()).toBe(subscription);
      const list = await history();
      expect(list).toHaveLength(1);
      expect(list[0].deliveredAt).toBeTruthy();
      expect(list[0].subscriptionId).toBe(subscription);
      const url = '/api/report-artifacts/' + list[0].jobId + '/content';
      const response = await client.get(url);
      expect(response.ok()).toBeTruthy();
      const { execFileSync } = await import('node:child_process');
      const text = execFileSync('pdftotext', ['-layout', '-', '-'], {
        input: await response.body(),
        encoding: 'utf8',
      });
      if (dispatch) {
        const check = async () =>
          (await (await client.get(path + '/delivery?pid=' + pid)).json()).data.entries;
        await expect
          .poll(async () => (await check())[0]?.state, { timeout: 20000 })
          .toBe('ACCEPTED');
        expect(await check()).toEqual([
          expect.objectContaining({ channel, job_id: list[0].jobId, attempts: 2 }),
        ]);
      }
      return { url, text };
    };
    const mine = await deliver(self);
    const all = await deliver(request);
    if (dispatch) {
      await seller.page.goto('/reports/view/' + pid + '?jobs=1');
      await expect(seller.page.getByTestId('dispatch-status')).toContainText(
        /网关已接收|Gateway accepted/,
        { timeout: 20000 },
      );
      await expect(seller.page.getByLabel(/到达提醒|Delivery notice/)).toBeVisible();
    }
    expect(mine.text).toContain('328');
    expect(mine.text).not.toContain('P5');
    expect(all.text).toContain('318');
    expect(all.text).toContain('P5');
    expect((await self.get(all.url)).status()).toBe(404);
    expect((await request.get(mine.url)).status()).toBe(404);
  } finally {
    await seller.context.close();
  }
});

test('R09 publish, run as reader, roll back and withdraw a sealed report', async ({
  page,
  request,
  browser,
}) => {
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read', 'report.export.execute'],
    'all',
    false,
  );
  try {
    expect(reader.permissions).not.toContain('report.definition.manage');
    const client = reader.page.request;
    const { doc } = await seed(request, request, true);
    const { pid } = await save(request, id(), doc);
    const draft = '/api/report-definitions/' + pid;
    const api = '/api/report-publications/' + pid;
    const catalog = async () =>
      (await (await client.get('/api/report-library?pid=' + pid)).json()).data;
    expect(await catalog()).toEqual([]);
    expect((await client.get(draft)).ok()).toBeFalsy();
    const change = (data: unknown) => request.post(api, { data });
    const submit = (publication?: number) =>
      client.post('/api/report-runs', {
        headers: { 'Idempotency-Key': id() },
        data: {
          pid,
          revision: 1,
          publication,
          parameters: {},
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
        },
      });
    expect((await submit()).status()).toBe(403);
    await page.goto('/report-designer/' + pid);
    const panel = page.getByTestId('publication');
    await panel.locator(':scope > summary').click({ timeout: 45000 });
    await panel.getByRole('textbox').fill(reader.roleCode);
    await panel.getByRole('button', { name: /发布当前版本|Publish revision/ }).click();
    await expect(panel).toContainText('#1', { timeout: 10000 });
    expect(
      (await change({ action: 'PUBLISH', expected: 0, revision: 1, role: '*' })).status(),
    ).toBe(412);
    expect(await catalog()).toMatchObject([{ revision: 1, generation: 1 }]);
    expect((await catalog())[0]).not.toHaveProperty('dsl');
    expect(
      (await client.post(api, { data: { action: 'WITHDRAW', expected: 1 } })).ok(),
    ).toBeFalsy();
    const edit = () =>
      request.put(draft, {
        data: { revision: 1, title: '修订版', dsl: { ...doc, title: '修订版' } },
      });
    const writes = await Promise.all([edit(), edit()]);
    expect(writes.map((w) => w.status()).sort()).toEqual([200, 412]);
    expect((await writes.find((w) => w.ok())!.json()).data.version).toBe(2);
    expect(
      (
        await request.put(
          '/api/report-definitions/' + randomUUID().replaceAll('-', '').slice(0, 26),
          { data: { revision: 1, title: doc.title, dsl: doc } },
        )
      ).status(),
    ).toBe(404);
    expect((await catalog())[0].title).toBe(doc.title);
    await reader.page.goto('/reports/view/' + pid);
    const runtime = reader.page.getByTestId('report-runtime');
    await runtime.locator('summary').click({ timeout: 45000 });
    await runtime.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
    await expect(runtime.getByTestId('sealed-preview')).toBeVisible({ timeout: 20000 });
    await expect(reader.page.getByTestId('grid-editor')).toHaveCount(0);
    await reader.page.screenshot({ path: test.info().outputPath('reader.png') });
    const res = await submit(1);
    expect(res.ok(), (await res.text()).slice(0, 220)).toBeTruthy();
    const run = (await res.json()).data;
    expect(run).toMatchObject({ state: 'SUCCEEDED', revision: 1, pages: 2 });
    const base = '/api/report-runs/' + run.runId;
    const file = await client.post(base + '/exports?format=pdf', {
      headers: { 'Idempotency-Key': id() },
    });
    const job = (await file.json()).data.jobId;
    await expect
      .poll(async () => (await (await client.get('/api/report-jobs/' + job)).json()).data.state, {
        timeout: 20000,
      })
      .toBe('SUCCEEDED');
    const download = '/api/report-artifacts/' + job + '/content';
    const pdf = await client.get(download);
    const { execFileSync } = await import('node:child_process');
    expect(
      execFileSync('pdftotext', ['-layout', '-', '-'], {
        input: await pdf.body(),
        encoding: 'utf8',
      }),
    ).toContain('328');
    expect(
      (await change({ action: 'PUBLISH', expected: 1, revision: 1, role: '*' })).status(),
    ).toBe(412);
    expect(
      (await change({ action: 'PUBLISH', expected: 1, revision: 2, role: reader.roleCode })).ok(),
    ).toBeTruthy();
    expect((await catalog())[0].title).toBe('修订版');
    expect((await submit(1)).status()).toBe(403);
    expect((await client.get(download)).ok()).toBeTruthy();
    await page.reload();
    await panel.locator(':scope > summary').click({ timeout: 45000 });
    await panel.getByRole('button', { name: /恢复发布|Restore release/ }).click();
    await expect(panel).toContainText('#3');
    await panel.screenshot({ path: test.info().outputPath('rollback.png') });
    expect((await catalog())[0]).toMatchObject({ revision: 1, generation: 3, title: doc.title });
    expect((await (await request.get(draft)).json()).data.version).toBe(2);
    expect(
      (await (await request.get(api)).json()).data.map((r: { revision: number }) => r.revision),
    ).toEqual([1, 2, 1]);
    await panel.getByRole('button', { name: /撤回发布|Withdraw release/ }).click();
    await expect(panel).toContainText('#4');
    expect(await catalog()).toEqual([]);
    expect((await client.get(download)).status()).toBe(403);
    expect((await client.get(base + '/pages/1')).status()).toBe(403);
    expect(
      (await change({ action: 'PUBLISH', expected: 4, revision: 2, role: '*' })).ok(),
    ).toBeTruthy();
    expect((await client.get(download)).status()).toBe(403);
  } finally {
    await reader.context.close();
  }
});

async function sealBlock(page: Page) {
  const panel = page.getByTestId('report-runtime');
  await panel.locator(':scope > summary').waitFor({ timeout: 45000 });
  if ((await panel.getAttribute('open')) === null)
    await panel.locator(':scope > summary').click({ timeout: 45000 });
  // A reader can already be running its defaults. Only observe the explicit rerun.
  const rerun = panel.getByRole('button', { name: /运行并封存|Run and seal/ });
  await expect(rerun).toBeEnabled({ timeout: 30000 });
  const response = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/api/report-runs'),
    { timeout: 30000 },
  );
  await rerun.click({ timeout: 20000 });
  const res = await response;
  expect(res.ok(), (await res.text()).slice(0, 280)).toBeTruthy();
  await expect(panel.getByTestId('sealed-preview')).toBeVisible({ timeout: 20000 });
  return sealedRun(page.request, res);
}
test('B01 blank block model, drag, reorder, undo, compile, save and seal', async ({
  page,
  request,
}) => {
  const code = id();
  for (const [region, amount] of [
    ['East', 325],
    ['West', 285],
  ])
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  const action = (page: Page, name: RegExp) => page.getByRole('button', { name });

  await page.goto('/report-designer');
  await action(page, /导入报表模板|Import report template/).click({ timeout: 45000 });
  await page.getByLabel(/报表编码|Report code/).fill(code);
  await action(page, /新建区块报表|New block report/).click();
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
  const editor = page.getByTestId('block-editor');
  await editor.getByTestId('add-cards').dragTo(editor.getByTestId('canvas-table'));
  await editor.getByTestId('add-groupedTable').click();
  await editor.getByLabel(/区块标题|Block title/).fill('区域小计');
  await editor.getByTestId('canvas-groupedTable').dragTo(editor.getByTestId('canvas-table'));
  await action(page, /撤销|Undo/).click();
  await expect(editor.locator('[data-testid^=canvas-]').last()).toHaveAttribute(
    'data-testid',
    'canvas-groupedTable',
  );
  await action(page, /重做|Redo/).click();
  await expect(editor.locator('[data-testid^=canvas-]').last()).toHaveAttribute(
    'data-testid',
    'canvas-table',
  );
  await editor.screenshot({ path: test.info().outputPath('block-editor.png') });
  await action(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await action(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 12000 });
  await page.reload();
  await expect(editor).toContainText('区域小计', { timeout: 20000 });
  await sealBlock(page);
  const preview = page.getByTestId('sealed-preview');
  for (const v of ['610', 'East', 'West', '区域小计']) await expect(preview).toContainText(v);
});
test('B02 publish nine blocks, read sealed chart and verify PDF and workbook', async ({
  page,
  request,
}) => {
  await verifyOperations(page, request, false);
});
test('R12 compare sealed donut, print copy, PDF and Excel with the web page', async ({
  page,
  request,
}) => {
  await page.context().addInitScript(() => performance.setResourceTimingBufferSize(20000));
  await verifyOperations(page, request, true);
});
async function fontTransfers(page: Page) {
  return page.evaluate(async () => {
    const entries = [];
    for (const weight of [400, 700]) {
      const faces = await document.fonts.load(weight + ' 9pt "Aura Report"', '销售');
      const url = new URL('/api/report-runs/fonts/' + weight, location.href);
      const records = (
        performance.getEntriesByType('resource') as PerformanceResourceTiming[]
      ).filter((r) => new URL(r.name, location.href).pathname === url.pathname);
      entries.push({
        weight,
        loaded: faces.some((face) => face.status === 'loaded'),
        requests: records.length,
        bytes: records.reduce((total, r) => total + r.transferSize, 0),
        decoded: records.reduce((total, r) => total + r.decodedBodySize, 0),
        milliseconds: records.reduce((total, r) => total + r.duration, 0),
      });
    }
    return entries;
  });
}

async function checkReportFonts(page: Page) {
  const cold = await fontTransfers(page);
  const tab = await page.context().newPage();
  let warm;
  try {
    await tab.goto(page.url());
    await sealBlock(tab);
    await expect(tab.getByTestId('sealed-preview').getByTestId('paper-sheet')).toBeVisible({
      timeout: 20000,
    });
    warm = await fontTransfers(tab);
  } finally {
    await tab.close();
  }
  writeFileSync(
    test.info().outputPath('font-transfers.json'),
    JSON.stringify({ cold, warm }, null, 2),
  );
  for (const [i, face] of cold.entries()) {
    expect(face.loaded).toBe(true);
    expect(face.requests).toBe(1);
    expect(face.bytes).toBeGreaterThan(0);
    expect(face.decoded).toBeGreaterThan(0);
    expect(warm[i].loaded).toBe(true);
    expect(warm[i].bytes).toBeLessThan(1024);
    expect(warm[i].decoded).toBe(face.decoded);
    const path = '/api/report-runs/fonts/' + face.weight;
    const response = await page.request.get(path);
    expect(response.status()).toBe(200);
    expect((await response.body()).length).toBe(face.decoded);
    expect(response.headers()['cache-control']).toContain('private');
    const tag = response.headers().etag;
    expect(tag).toMatch(/^"[a-f0-9]{64}"$/);
    const recheck = await page.request.get(path, { headers: { 'If-None-Match': tag } });
    expect(recheck.status()).toBe(304);
    expect((await recheck.body()).length).toBe(0);
  }
}
async function verifyOperations(page: Page, request: APIRequestContext, donut: boolean) {
  const code = id();
  await monthlyOrders(request, code);
  const master = await budgetQuery(request, code);
  const doc = load('operations.block');
  if (donut) {
    const chart = doc.layout.blocks.find((b: { kind: string }) => b.kind === 'chart');
    chart.shape = 'donut';
    chart.series = chart.series.slice(0, 1);
  }
  doc.datasets[0].source = master.datasets[0].source;
  doc.page.requireCharts = true;
  const { pid } = await save(request, id(), doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const run = await sealBlock(page);
  expect(run.pages).toBeGreaterThan(1);
  const shown = page.getByTestId('sealed-preview');
  await expect(shown.getByTestId('output-check')).toContainText(/静态图片|print image/);
  await expect(shown).toContainText('3,512');
  await expect(shown.getByTestId('block-art').first().getByTestId('native-plot')).toBeVisible();
  await expect
    .poll(() =>
      shown
        .getByTestId('print-plot')
        .first()
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  const sheet = shown.getByTestId('paper-sheet');
  expect(
    await sheet.evaluate(async (el) => {
      const faces = await document.fonts.load('400 9pt "Aura Report"', '销售');
      return [getComputedStyle(el).fontFamily.includes('Aura Report'), faces[0]?.status];
    }),
  ).toEqual([true, 'loaded']);
  if (donut && test.info().project.name === 'chromium') await checkReportFonts(page);
  const base = '/api/report-runs/' + run.runId;
  const plan = (await (await request.get(base + '/pages/1')).json()).data;
  const chart = plan.pages[0].lines.find((l: { plot?: unknown }) => l.plot);
  await expect(sheet.getByTestId('print-plot').first()).toHaveAttribute(
    'src',
    'data:image/png;base64,' + chart.png,
  );
  if (donut) {
    const plot = sheet.getByTestId('native-plot').first();
    await expect(plot).toHaveAttribute('data-shape', 'donut');
    await expect(plot).toContainText('3512');
    expect(chart.plot.slices.length).toBe(7);
    for (const [i, slice] of chart.plot.slices.entries()) {
      const key = plot.locator('[data-sector="' + i + '"]');
      await expect(key).toContainText(slice.share);
      await expect(key).toContainText(slice.label);
      await expect(key.locator('circle')).toHaveAttribute('fill', slice.color);
    }
    await expect(plot.locator('path').first()).toHaveAttribute('fill', '#2964EA');
  }
  if (!donut) {
    for (const axis of ['left', 'right']) {
      const ticks = chart.plot.scales[axis].ticks;
      expect(ticks).toHaveLength(5);
      for (const tick of ticks)
        await expect(sheet.getByTestId('native-plot').first()).toContainText(tick);
    }
  }
  await sheet.screenshot({ path: test.info().outputPath('block-reader.png') });
  const { execFileSync } = await import('node:child_process');
  const print = await request.get(base + '/print');
  expect(print.ok()).toBeTruthy();
  const file = test.info().outputPath('copy.pdf');
  writeFileSync(file, await print.body());
  const printed = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
  expect(printed.split('\f').length - 1).toBe(run.pages);
  expect(printed).toContain('3,512');
  await expect(sheet).toContainText('55.7%');
  expect(printed).toContain('55.7%');
  expect(execFileSync('pdffonts', [file], { encoding: 'utf8' })).toContain('NotoSansSC');
  for (const format of ['pdf', 'xlsx']) {
    const res = await request.post('/api/report-runs/' + run.runId + '/exports?format=' + format, {
      headers: { 'Idempotency-Key': id() },
    });
    const job = (await res.json()).data.jobId;
    await expect
      .poll(async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state, {
        timeout: 30000,
      })
      .toBe('SUCCEEDED');
    const bytes = await (await request.get('/api/report-artifacts/' + job + '/content')).body();
    const { writeFileSync } = await import('node:fs');
    writeFileSync(test.info().outputPath('operations.' + format), bytes);
    if (format === 'pdf') {
      const { execFileSync } = await import('node:child_process');
      const text = execFileSync(
        'pdftotext',
        ['-layout', test.info().outputPath('operations.pdf'), '-'],
        {
          encoding: 'utf8',
          timeout: 15000,
        },
      );
      expect(text).toContain('3,512');
      expect(text).toContain('55.7%');
      expect(text.split('\f').length - 1).toBe(run.pages);
    } else {
      const XLSX = await import('xlsx');
      const book = XLSX.read(bytes, { type: 'buffer' });
      expect(book.SheetNames.length).toBe(run.pages);
      expect(
        Object.values(book.Sheets[book.SheetNames[0]]).some((c) => c.v === 3512 && c.w === '3,512'),
      ).toBeTruthy();
      const ratios = Object.values(book.Sheets[book.SheetNames[0]]).filter((c) =>
        c.w?.endsWith('%'),
      );
      expect(ratios.length).toBeGreaterThan(10);
      expect(ratios.every((c) => c.t === 'n')).toBeTruthy();
      expect(ratios.find((c) => c.w === '55.7%')?.v).toBeCloseTo(3512 / 6300, 13);
      const xlsx = test.info().outputPath('operations.xlsx');
      const files = execFileSync('unzip', ['-Z1', xlsx], { encoding: 'utf8' }).split('\n');
      expect(
        files
          .filter((f) => f.startsWith('xl/media/'))
          .some((f) => execFileSync('unzip', ['-p', xlsx, f]).toString('base64') === chart.png),
      ).toBeTruthy();
    }
  }
}

const catalogApi = '/api/report-datasets';
const command = (page: Page, name: RegExp) => page.getByRole('button', { name });
async function studio(page: Page, code: string) {
  await page.goto('/report-designer');
  await page.getByRole('link', { name: /数据集设计器|Dataset designer/ }).click({ timeout: 45000 });
  await page.waitForURL('**/report-designer?workspace=datasets');
  await page.getByLabel(/共享编码|Shared code/).fill(code);
  await page.getByLabel(/数据集名称|Dataset name/).fill('销售核对 ' + code);
}
async function project(
  page: Page,
  id: string,
  model: string,
  fields: string[],
  grain: string[],
  filter: string,
  code: string,
) {
  await command(page, /业务模型|Business model/).click();
  await page.getByLabel(/数据集编码|Dataset code/).fill(id);
  await page.getByLabel(/业务模型|Business model/).selectOption(model, { timeout: 20000 });
  for (const name of fields) {
    const input = page.locator('input[type=checkbox][value="' + name + '"]');
    await input.check();
    if (grain.includes(name)) await input.locator('../..').getByRole('checkbox').last().check();
  }
  await page.getByLabel(/筛选字段|Filter field/).selectOption(filter);
  await page.getByLabel(/等于|Equals/).fill(code);
  await command(page, /添加数据集|Add dataset/).click();
}
async function quality(page: Page, timeout?: number) {
  // Ignore responses from automatic checks that began before the last edit.
  const pending = page.waitForRequest(
    (r) => r.url().endsWith(catalogApi + '/preflight') && r.method() === 'POST',
    { timeout },
  );
  await command(page, /质量预检|Preflight/).click();
  const res = await (await pending).response();
  if (!res) throw new Error('Preflight request failed');
  expect(res.ok(), (await res.text()).slice(0, 270)).toBeTruthy();
  const body = await res.json();
  expect(body.data, body.message).toBeTruthy();
  return body.data;
}
async function publishData(page: Page, rev: number) {
  await command(page, /发布数据集|Publish dataset/).click();
  await expect(page.getByRole('status').filter({ hasText: 'v' + rev })).toBeVisible({
    timeout: 12000,
  });
}
async function consumeData(
  page: Page,
  request: APIRequestContext,
  code: string,
  grid: boolean,
  rev: number,
) {
  await page.goto('/report-designer');
  await command(page, /导入报表模板|Import report template/).click({ timeout: 30000 });
  await page.getByLabel(/报表编码|Report code/).fill(id());
  await command(page, /引用共享数据集|Use shared dataset/).click();
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, grid ? /生成自由表格|Create CellGrid/ : /生成区块报表|Create Block/).click();
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  const pid = page.url().split('/').pop()!;
  const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  expect(saved.datasets[0].source).toEqual({ kind: 'shared', code, version: rev });
  await page.reload();
  await sealBlock(page);
  return pid;
}
test('DS01 independent designer joins customers to orders, rejects duplicates and pins both report modes', async ({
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
});

for (const semantic of [false, true])
  test(
    'DS02 ' +
      (semantic ? 'semantic metric' : 'named query') +
      ' catalog projection and shared report',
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
    },
  );

test('DS03 independent dataset revisions enforce author permissions, quality gate and concurrent writes', async ({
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
});

test('DS04 drag models, connect two hops, inspect cardinality and recompute ratios in both report modes', async ({
  page,
  request,
}) => {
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
});

test('DP01 prepare two model projections, inspect fused steps and publish a pivot round trip to both modes', async ({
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
});

test('DP02 million-row SQL partials spill and preserve the published result', async ({
  page,
  request,
}) => {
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
});

test('DP03 partial aggregates match row execution, enforce grain and feed both sealed layouts', async ({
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
});

test('DP04 materialized partitions refresh after an authorized insert and feed both layouts', async ({
  page,
  request,
}) => {
  test.setTimeout(180000);
  const code = id();
  const create = (n: number) =>
    post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_amount: n,
      e2et_order_type: 'normal',
      e2et_order_status: 'draft',
      e2et_order_urgent: false,
    });
  await create(1);
  const seq = '(i + (e2et_order_amount-1)*1536)';
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    fromSql:
      'SELECT pid,' +
      seq +
      ' AS seq, (i % 4) AS bucket,' +
      seq +
      " AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,1536) AS series(i) WHERE e2et_order_title = '" +
      code +
      "' AND (e2et_order_amount=1 OR i=1)",
    fields: ['seq', 'bucket', 'amount'].map((fieldCode) => ({
      fieldCode,
      columnExpr: fieldCode,
      dataType: 'number',
      operators: ['eq'],
      sortable: true,
    })),
  });
  await page.setViewportSize({ width: 1640, height: 1260 });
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
  const apply = () => form.getByRole('button', { name: /应用步骤|Apply step/ }).click();
  await panel.getByTestId('exchange-toggle').check();
  for (const [op, value] of [
    ['gt', '10'],
    ['lt', '2000'],
  ]) {
    await panel.getByTestId('add-filter').click();
    await form.getByLabel(/处理方式|Operation/).selectOption(op);
    await form.getByLabel(/处理字段|Input field/).selectOption('seq');
    await form.getByLabel(/处理值|Value/).fill(value);
    await apply();
  }
  await panel.getByTestId('add-sort').click();
  await form.getByLabel(/排序字段|Sort field/).selectOption('seq');
  await form.getByLabel(/排序方向|Direction/).selectOption('desc');
  await apply();
  await panel.getByTestId('add-dedupe').click();
  await form.locator('input[value="bucket"]').check();
  await apply();
  const first = await quality(page, 30000);
  expect(first.exchange).toMatchObject({
    partitions: 3,
    reused: 0,
    sqlOperators: 4,
    sqlStatements: 2,
    materialized: false,
  });
  expect(first.stages.map((s: { output: number }) => s.output)).toEqual([
    1536, 1526, 1526, 1526, 4,
  ]);
  expect(first.sample.map((r: { seq: number }) => r.seq)).toEqual([1536, 1535, 1534, 1533]);
  await publishData(page, 1);
  const read = async () =>
    (await (await request.get(catalogApi + '/' + code + '/1/check', { timeout: 30000 })).json())
      .data;
  const second = await read();
  expect(second.exchange).toMatchObject({ reused: 3, materialized: true });
  await create(2);
  const changed = await quality(page, 30000);
  expect(changed.exchange).toMatchObject({ partitions: 4, reused: 3, materialized: false });
  expect(changed.sample[0].seq).toBe(1537);
  await expect(panel.getByTestId('exchange-plan')).toContainText('3/4');
  await panel.screenshot({ path: test.info().outputPath('exchange.png') });
  for (const grid of [false, true]) {
    const pid = await consumeData(page, request, code, grid, 1);
    const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    const measure = saved.measures.find((m: { label: string }) => m.label === 'amount');
    expect((await post(request, preview(pid), {})).totals[measure.id]).toBe(6142);
    await expect(page.getByTestId('sealed-preview')).toContainText(/1,?537/);
  }
});

test('DP05 join 960 orders to 1920 details before partition calculations and global pivot', async ({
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
  const source = async (detail: boolean) => {
    const queryCode = id();
    const cols = detail ? ['seq', 'parentkey', 'amount'] : ['seq', 'regionkey', 'bucket', 'amount'];
    const expr = detail ? '((i+1)/2) AS parentkey' : '((i/2)%2) AS regionkey, (i%2) AS bucket';
    await post(request, '/api/meta/named-queries', {
      code: queryCode,
      title: queryCode,
      status: 'published',
      resourceCode: 'e2et_order',
      actionCode: 'read',
      fromSql:
        'SELECT pid,i AS seq,' +
        expr +
        ',e2et_order_amount AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,' +
        (detail ? 1920 : 960) +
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
    const doc = block({ kind: 'namedQuery', queryCode, args: [] }, 'seq', 'amount');
    doc.datasets[0].fields = cols.map((id) => ({
      id,
      label: id,
      type: id === 'amount' ? 'decimal' : 'integer',
      nullable: false,
    }));
    return doc;
  };
  const document = await source(false);
  const child = (await source(true)).datasets[0];
  child.id = 'lines';
  document.datasets.push(child);
  document.measures.push({ ...document.measures[0], dataset: 'lines', id: 'paid', label: 'Paid' });
  const recipe = {
    document,
    joins: [
      {
        dataset: 'lines',
        keys: [{ master: 'seq', detail: 'parentkey' }],
        unique: false,
        rejectOrphans: true,
        fillZero: false,
      },
    ],
    steps: [
      {
        kind: 'calculate',
        id: 'net',
        label: 'Net',
        expr: {
          kind: 'binary',
          op: 'add',
          left: { kind: 'measure', measure: 'amount' },
          right: { kind: 'measure', measure: 'paid' },
        },
      },
      {
        kind: 'pivot',
        keys: ['regionkey'],
        axis: 'bucket',
        field: 'net',
        op: 'sum',
        columns: [
          { id: 'even', value: '0' },
          { id: 'odd', value: '1' },
        ],
      },
      { kind: 'sort', field: 'regionkey', direction: 'asc' },
    ],
  };
  const local = await post(request, catalogApi + '/preflight', recipe);
  const distributed = await post(request, catalogApi + '/preflight', {
    ...recipe,
    distributed: true,
  });
  expect(distributed.quality[0]).toMatchObject({ matched: 960, orphans: 0 });
  expect(distributed.exchange.partitions).toBe(2);
  expect(distributed.sample).toEqual(local.sample);
  expect(distributed.sample).toEqual([
    { regionkey: 0, even: 720, odd: 720 },
    { regionkey: 1, even: 720, odd: 720 },
  ]);
});

test('CGP01 processed shared data expands two levels on each axis and prints actual totals', async ({
  request,
  page,
}) => {
  test.setTimeout(160000);
  await page.setViewportSize({ width: 1580, height: 1260 });
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_amount: 3,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  const keys = ['area', 'rep', 'period', 'channel'];
  const cols = ['seq', ...keys, 'amount'];
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    fromSql:
      "SELECT pid,i AS seq,CASE WHEN i%2=0 THEN '华东' ELSE '华南' END AS area,CASE WHEN (i/2)%2=0 THEN '一组' ELSE '二组' END AS rep,2025+((i/4)%2) AS period,CASE WHEN (i/8)%2=0 THEN '线上' ELSE '门店' END AS channel,e2et_order_amount AS amount FROM mt_e2et_order CROSS JOIN generate_series(1,960) AS series(i) WHERE e2et_order_title = '" +
      code +
      "'",
    fields: cols.map((fieldCode) => ({
      fieldCode,
      columnExpr: fieldCode,
      dataType: ['seq', 'period', 'amount'].includes(fieldCode) ? 'number' : 'string',
      operators: ['eq'],
      sortable: true,
    })),
  });
  const document = block({ kind: 'namedQuery', queryCode: code, args: [] }, 'seq', 'amount');
  document.title = '区域销售分析';
  document.datasets[0].fields = cols.map((id) => ({
    id,
    label:
      ({ area: '区域', rep: '销售组', period: '年度', channel: '渠道' } as Record<string, string>)[
        id
      ] ?? id,
    type: id === 'amount' ? 'decimal' : ['seq', 'period'].includes(id) ? 'integer' : 'string',
    nullable: false,
  }));
  const recipe = {
    document,
    joins: [],
    distributed: true,
    steps: [
      { kind: 'filter', field: 'seq', op: 'gt', value: '0' },
      {
        kind: 'group',
        keys,
        metrics: [{ op: 'sum', field: 'amount', id: 'revenue', label: '销售额' }],
      },
    ],
  };
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  await page.goto('/report-designer');
  await command(page, /导入报表模板|Import report template/).click({ timeout: 30000 });
  await page.getByLabel(/报表编码|Report code/).fill(id());
  await command(page, /引用共享数据集|Use shared dataset/).click();
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, /生成自由表格|Create CellGrid/).click();
  const pro = page.getByTestId('professional');
  await command(page, /业务模板|Business templates/).click();
  const wizard = pro.getByTestId('grid-templates');
  await wizard.getByRole('button', { name: /\+ 行维度|Row dimension/ }).click();
  await wizard.getByRole('button', { name: /\+ 列维度|Column dimension/ }).click();
  for (const [i, key] of keys.entries())
    await wizard
      .getByLabel((i < 2 ? '行维度' : '列维度') + (1 + (i % 2)), { exact: true })
      .selectOption(key);
  await wizard.getByLabel(/实际值字段|Actual field/).selectOption('revenue');
  await wizard.screenshot({ path: test.info().outputPath('blueprint.png') });
  await command(page, /应用到画布|Apply to canvas/).click();
  const graph = page.getByTestId('parent-graph');
  for (const address of ['A4', 'B4', 'C2', 'C3']) await expect(graph).toContainText(address);
  const slot = (address: string) => page.locator('[data-slot="' + address + '"]');
  await command(page, /点选左侧父格|Pick row parent/).click();
  await slot('A4').click();
  await expect(graph).not.toContainText('B4');
  await command(page, /点选左侧父格|Pick row parent/).click();
  await slot('B4').click();
  await expect(graph).toContainText('B4');
  await page.getByTestId('grid-editor').screenshot({ path: test.info().outputPath('parents.png') });
  await slot('D5').click();
  await command(page, /公式助手|Formula assistant/).click();
  await pro.getByRole('button', { name: /^SUM\b/ }).click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await expect(bar).toHaveValue('=SUM()');
  await slot('C4').click();
  await expect(bar).toHaveValue('=SUM(C4)');
  await bar.press('F4');
  await expect(bar).toHaveValue('=SUM($C$4)');
  await pro.screenshot({ path: test.info().outputPath('formula.png') });
  await bar.press('Enter');
  await command(page, /打印排版|Print layout/).click();
  await pro.getByRole('button', { name: /页眉 · 靠左|Header · Left/ }).click();
  await pro.getByLabel(/页眉1内容|Header1 content/).selectOption('text');
  await pro.getByLabel(/页眉1文本|Header1 text/).fill('销售核对表');
  await pro.screenshot({ path: test.info().outputPath('bands.png') });
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  const pid = page.url().split('/').pop()!;
  await page.reload();
  await expect(slot('D5')).toHaveText('=SUM($C$4)', { timeout: 20000 });
  const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  expect(saved.datasets[0].source).toEqual({ kind: 'shared', code, version: 1 });
  const cells = saved.layout.cells;
  const at = (r: number, c: number) =>
    cells.find(
      (cell: { row: string; column: string }) =>
        cell.row === saved.layout.rows[r].id && cell.column === saved.layout.columns[c].id,
    );
  const values = (await post(request, preview(pid), {})).instances;
  const numbers = (r: number, c: number) =>
    values
      .filter((v: { id: string }) => v.id === at(r, c).id)
      .map((v: { value: string }) => Number(v.value));
  expect(numbers(3, 2)).toEqual(Array(16).fill(180));
  expect(numbers(4, 2)).toEqual(Array(4).fill(720));
  expect(numbers(3, 3)).toEqual(Array(4).fill(720));
  expect(numbers(4, 3)).toEqual([2880]);
  await sealBlock(page);
  await expect(page.getByTestId('sealed-preview')).toContainText(/2,?880/);
  const panel = page.getByTestId('paper-panel');
  await panel.locator('summary').click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet');
  await expect(sheet).toContainText('销售核对表');
  await expect(sheet).toContainText(/2,?880/);
  await sheet.screenshot({ path: test.info().outputPath('sales.png') });
  for (const format of ['pdf', 'xlsx']) {
    const delivery = page.waitForEvent('download');
    await panel
      .getByRole('button', {
        name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
      })
      .click();
    const file = await delivery;
    const path = test.info().outputPath('sales.' + format);
    await file.saveAs(path);
    if (format === 'pdf') {
      const { execFileSync } = await import('node:child_process');
      expect(execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })).toMatch(
        /2,?880/,
      );
    } else {
      const XLSX = await import('xlsx');
      const book = XLSX.read(readFileSync(path), { type: 'buffer' });
      expect(Object.values(book.Sheets[book.SheetNames[0]]).some((c) => c?.v === 2880)).toBe(true);
    }
  }
});

test('CGP02 ledger and budget templates preserve bindings, guard zero and repeat headers', async ({
  request,
  page,
}) => {
  const code = id();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_amount: 3,
    e2et_order_type: 'normal',
    e2et_order_status: 'draft',
    e2et_order_urgent: false,
  });
  const fields = ['branch', 'actual', 'budget'];
  await post(request, '/api/meta/named-queries', {
    code,
    title: code,
    status: 'published',
    resourceCode: 'e2et_order',
    actionCode: 'read',
    fromSql:
      "SELECT pid,i AS branch,i*e2et_order_amount AS actual,(i-1)*5 AS budget FROM mt_e2et_order CROSS JOIN generate_series(1,5) AS series(i) WHERE e2et_order_title = '" +
      code +
      "'",
    fields: fields.map((fieldCode) => ({
      fieldCode,
      columnExpr: fieldCode,
      dataType: 'number',
      operators: ['eq'],
      sortable: true,
    })),
  });
  const document = block({ kind: 'namedQuery', queryCode: code, args: [] }, 'branch', 'actual');
  document.title = '门店预算执行表';
  document.datasets[0].fields = fields.map((id) => ({
    id,
    label:
      ({ branch: '门店', actual: '实际销售', budget: '预算金额' } as Record<string, string>)[id] ??
      id,
    type: id === 'branch' ? 'integer' : 'decimal',
    nullable: false,
  }));
  const recipe = { document, joins: [], steps: [] };
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  await page.goto('/report-designer');
  await command(page, /导入报表模板|Import report template/).click({ timeout: 30000 });
  await page.getByLabel(/报表编码|Report code/).fill(id());
  await command(page, /引用共享数据集|Use shared dataset/).click();
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, /生成自由表格|Create CellGrid/).click();
  const wizard = page.getByTestId('grid-templates');
  const panel = page.getByTestId('paper-panel');
  const slot = (address: string) => page.locator('[data-slot="' + address + '"]');
  await command(page, /业务模板|Business templates/).click();
  await wizard.getByRole('button', { name: /分组台账|Grouped ledger/ }).click();
  await wizard.getByLabel(/实际值字段|Actual field/).selectOption('actual');
  await command(page, /应用到画布|Apply to canvas/).click();
  await expect(slot('A1')).toHaveAttribute('colspan', '2');
  await command(page, /打印排版|Print layout/).click();
  await command(page, /行后分页|Break after row/).click();
  await expect(page.getByTestId('print-bands')).toContainText(/分页位置 3|Breaks 3/);
  await command(page, /移除分页符|Remove page break/).click();
  await panel.locator('summary').click();
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(panel.getByTestId('paper-sheet')).toContainText('45');
  await command(page, /业务模板|Business templates/).click();
  await wizard.getByRole('button', { name: /预算执行表|Budget tracking/ }).click();
  await wizard.getByLabel(/实际值字段|Actual field/).selectOption('actual');
  await wizard.getByLabel(/预算值字段|Budget field/).selectOption('budget');
  await command(page, /应用到画布|Apply to canvas/).click();
  await expect(slot('A1')).toHaveAttribute('colspan', '5');
  await command(page, /^撤销$|^Undo$/).click();
  await expect(slot('A1')).toHaveAttribute('colspan', '2');
  await command(page, /^重做$|^Redo$/).click();
  await slot('D3').click();
  await command(page, /公式助手|Formula assistant/).click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await bar.fill('=');
  await page
    .getByTestId('formula-help')
    .getByRole('button', { name: /^SUM\b/ })
    .click();
  await slot('B3').click();
  await slot('C3').click({ modifiers: ['Shift'] });
  await expect(bar).toHaveValue('=SUM(B3:C3)');
  await bar.press('Escape');
  await expect(bar).toHaveValue('=B3-C3');
  await panel.getByLabel(/每页数据行|Rows per page/).fill('3');
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  await page.reload();
  await panel.locator('summary').click({ timeout: 20000 });
  await expect(panel.getByLabel(/每页数据行|Rows per page/)).toHaveValue('3');
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await panel.getByLabel(/连续|Continuous/).check();
  const sheets = panel.getByTestId('paper-sheet');
  await expect(sheets).toHaveCount(2);
  for (const i of [0, 1]) await expect(sheets.nth(i)).toContainText(/达成率|Attainment/);
  await expect(sheets.first()).toContainText('0.0%');
  await expect(sheets.last()).toContainText('90.0%');
  await sheets.last().screenshot({ path: test.info().outputPath('budget.png') });
});

test('CX02 configure a versioned child in nested master groups and render correlated orders', async ({
  request,
  page,
}) => {
  await page.setViewportSize({ width: 1680, height: 1260 });
  const { doc } = await seed(request, request, true);
  const target = doc.layout.cells.find((c: { id: string }) => c.id === 'orderDetail');
  const expected = target.content;
  doc.layout.cells = doc.layout.cells.filter((c: { id: string }) => c.id !== 'orderDetail');
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const row = doc.layout.rows.findIndex((r: { id: string }) => r.id === target.row) + 1;
  const grid = page.getByTestId('grid-editor');
  await grid.locator('[data-slot="C' + row + '"]').click({ timeout: 30000 });
  await command(page, /嵌套子报表|Nested report/).click();
  const child = grid.getByTestId('child-editor');
  await child.getByLabel(/子报表编码|Child report code/).fill(expected.reportCode);
  await child.getByLabel(/关联数据集|Related dataset/).selectOption('orders');
  for (const entry of expected.bindings) {
    const field = entry.field
      ? doc.datasets
          .find((d: { id: string }) => d.id === doc.layout.dataset)
          .fields.find((f: { id: string }) => f.id === entry.field)
      : doc.parameters.find((p: { id: string }) => p.id === entry.param);
    await child.getByLabel('子参数 ' + field.label, { exact: true }).fill(entry.parameter);
  }
  await child.screenshot({ path: test.info().outputPath('bindings.png') });
  await child.getByRole('button', { name: /绑定子报表|Bind subreport/ }).click();
  await expect(grid.locator('[data-slot="C' + row + '"]')).toHaveText(/子报表|Subreport/);
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  const response = page.waitForResponse(
    (r) =>
      r.url().includes('/api/report-definitions/' + pid) &&
      ['PUT', 'PATCH', 'POST'].includes(r.request().method()),
  );
  await command(page, /保存报表|Save report/).click();
  expect((await response).ok()).toBeTruthy();
  await page.reload();
  const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  const bound = saved.layout.cells.find(
    (c: { content: { kind: string } }) => c.content.kind === 'subreport',
  );
  expect(bound.content).toMatchObject({
    ...expected,
    bindings: expect.arrayContaining(expected.bindings),
  });
  const plan = await post(request, '/api/report-definitions/paper', {
    trial: { code: id(), dsl: saved, parameters: {} },
    options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
  });
  const children = plan.pages.flatMap((p: { lines: { boxes: { id: string; raw: string }[] }[] }) =>
    p.lines.flatMap((line) => line.boxes.filter((b) => b.id === bound.id)),
  );
  expect(children).toHaveLength(4);
  expect(children.filter((box: { raw: string }) => box.raw.includes('325'))).toHaveLength(1);
  expect(children[0].raw).toContain('125');
  expect(children[0].raw).toContain('200');
  const panel = grid.getByTestId('paper-panel');
  await panel.locator('summary').click({ timeout: 20000 });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  await expect(panel.getByTestId('paper-sheet').first()).toContainText('325');
  await panel
    .getByTestId('paper-sheet')
    .first()
    .screenshot({ path: test.info().outputPath('child.png') });
});

for (const split of [false, true])
  test(
    (split ? 'PG09' : 'CP03') +
      ' nested CellGrid keeps correlated rows, typed amounts and formulas through PDF and Excel',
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
      doc.layout.cells.find((c: { id: string }) => c.id === 'orderDetail').content.reportCode =
        code;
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
    },
  );

test('IA02 reader scope applies to choices, totals, detail, ownership and revoked runs', async ({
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
});

test('UP02 bidirectional dashboard filters and chart and table picks use one published panel', async ({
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
});

test('UP03 compose and reorder Block inputs, derive an amount and restore the published layout', async ({
  page,
  request,
}) => {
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
});

test('UP04 one reader selection filters independent sheet datasets under owner scope', async ({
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
});

test('NC02 drag brush, drill down, refresh live values and keep the original sealed block', async ({
  page,
  request,
}) => {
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
});

test('NC03 chart refresh rechecks reader scope, ownership, revocation and publication', async ({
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
});

test('NC04 native brush and multi-select dashboard exchange regional filters in both directions', async ({
  page,
  request,
}) => {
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
  await sealBlock(page);
  const dashboard = page.getByTestId('linked-dashboard');
  const charts = page.getByTestId('native-chart'),
    marks = charts.first().locator('[data-mark] rect');
  await expect(marks).toHaveCount(3, { timeout: 15000 });
  await expect(dashboard.getByRole('button', { name: 'West' })).toBeVisible();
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
});

test('PP03 personal queries stay private and five lookup levels use reader scope on every page', async ({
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
});

test('DS05 align five business facts with unequal grains before computing cost share in both layouts', async ({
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
});

async function reconcileFiveFacts(
  page: Page,
  request: APIRequestContext,
  code: string,
  source: (name: string, count: number, unit: number) => Promise<ReturnType<typeof block>>,
) {
  const document = await source('sales', 2, 100);
  document.title = code;
  const field = (ds: { source: { modelCode?: string } }, key: string) =>
    ds.source.modelCode ? ds.source.modelCode + '_' + key : key;
  const customer = field(document.datasets[0], 'customer'),
    amount = field(document.datasets[0], 'amount');
  const joins = [];
  for (const [name, count, unit] of [
    ['receipts', 4, 10],
    ['budget', 2, 110],
    ['inventory', 1, 5],
    ['cost', 3, 20],
  ] as const) {
    const child = (await source(name, count, unit)).datasets[0];
    child.id = name;
    document.datasets.push(child);
    document.measures.push({
      ...document.measures[0],
      id: name + 'Total',
      label: name,
      dataset: name,
      field: field(child, 'amount'),
    });
    joins.push({
      dataset: name,
      keys: [{ master: customer, detail: field(child, 'customer') }],
      unique: count <= 2,
      rejectOrphans: true,
      fillZero: true,
    });
  }

  const recipe = {
    document,
    joins,
    ratios: [
      {
        id: 'costShare',
        label: 'costShare',
        numerator: 'costTotal',
        denominator: amount,
      },
    ],
  };
  const check = await post(request, catalogApi + '/preflight', recipe);
  expect(check.issues).toEqual([]);
  expect(check.count).toBe(2);
  expect(check.plan.map((s: { input: number }) => s.input)).toEqual([2, 4, 2, 1, 3]);
  expect(check.sample).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        [customer]: 1,
        [amount]: 100,
        receiptsTotal: 40,
        budgetTotal: 110,
        inventoryTotal: 5,
        costTotal: 80,
      }),
      expect.objectContaining({
        [customer]: 2,
        [amount]: 200,
        receiptsTotal: 60,
        budgetTotal: 220,
        inventoryTotal: 0,
        costTotal: 40,
      }),
    ]),
  );
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  for (const grid of [false, true]) {
    const pid = await consumeData(page, request, code, grid, 1);
    const doc = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    const totals = (await post(request, preview(pid), {})).totals;
    for (const [label, value] of Object.entries({
      sales: 300,
      receipts: 100,
      budget: 330,
      inventory: 5,
      cost: 120,
      costShare: 0.4,
    })) {
      const key = doc.measures.find((m: { label: string }) => m.label === label).id;
      expect(totals[key], label).toBe(value);
    }
    await expect(page.getByTestId('sealed-preview')).toContainText('0.80');
  }
}

function orderEntry(code: string, review = false) {
  const d = load('charts.cellgrid');
  d.title = code;
  delete d.panel;
  delete d.charts;
  d.measures = [];
  d.parameters = [];
  d.datasets = d.datasets.slice(0, 1);
  const ds = d.datasets[0];
  ds.filters = ds.filters.slice(0, 1);
  ds.filters[0].value.value = code;
  ds.grain = ['e2et_order_remark'];
  ds.fields = ds.fields.filter((f: { id: string }) => f.id !== 'e2et_order_desc');
  ds.fields.push(
    ...['status', 'type', 'urgent'].map((name) => ({
      id: 'e2et_order_' + name,
      type: name === 'urgent' ? 'boolean' : 'string',
      label: ({ status: '单据状态', type: '订单类型', urgent: '加急' } as Record<string, string>)[
        name
      ],
      nullable: true,
    })),
  );
  delete d.layout.tabs;
  delete d.layout.sheet;
  d.layout.cells = d.layout.cells.slice(0, 1);
  d.layout.merges = [];
  d.layout.repeatHeaderRows = 0;
  d.fill = {
    review,
    tables: [
      {
        dataset: 'main',
        title: '订单明细',
        single: false,
        unique: 'e2et_order_remark',
        columns: [
          { field: 'e2et_order_remark', required: true, cell: d.layout.cells[0].id },
          { field: 'e2et_order_amount', required: true, minimum: 0 },
          { field: 'e2et_order_title', required: true, initial: code },
          { field: 'e2et_order_type', required: true, initial: 'normal', choices: ['normal'] },
          { field: 'e2et_order_status', required: true, initial: 'draft' },
          { field: 'e2et_order_urgent', required: true, initial: 'false' },
        ],
      },
    ],
  };
  return d;
}
const entryApi = '/api/report-entries';
async function publishEntry(request: APIRequestContext, review = false) {
  const code = id(),
    dsl = orderEntry(code, review);
  const { pid } = await save(request, code, dsl);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  return { code, cmd: { pid, generation: 1, revision: 1, period: '2026-10' } };
}
// Native three-column budget form for installations with a user-defined order model.
function budgetEntry(code: string, review: boolean) {
  const doc = orderEntry(code, review);
  if (process.env.REPORT_BUDGET_SAMPLE !== '1') return doc;
  const title = '材料预算' + new Date().toTimeString().slice(0, 8).replaceAll(':', '');
  doc.title = '项目材料预算';
  doc.datasets[0].filters[0].value.value = title;
  doc.fill.tables[0].title = '材料采购预算明细';
  doc.fill.tables[0].columns = doc.fill.tables[0].columns.slice(0, 3);
  doc.fill.tables[0].columns[2].initial = title;
  const bound = new Set(doc.fill.tables[0].columns.map((c: { field: string }) => c.field));
  doc.datasets[0].fields = doc.datasets[0].fields.filter((f: { id: string }) => bound.has(f.id));
  return doc;
}

// Use the same isolated business database across a provider outage and recovery.
if (process.env.REPORT_RECOVERY_STEP) {
  test('FE06 preserve a real workflow draft across provider downtime', async ({ request }) => {
    const step = process.env.REPORT_RECOVERY_STEP;
    const receipt = process.env.REPORT_RECOVERY_FILE!;
    const port = '/api/approval-access';
    const access = await (await request.get(port)).json();
    expect(access.data.available).toBe(step !== 'offline');
    if (step === 'seed') {
      const code = 'rpa_' + randomUUID().replaceAll('-', '').slice(0, 12);
      const processKey = code + '_review';
      const def = await post(request, port + '/templates/create', {
        processKey,
        template: 'starter-review',
        processName: '预算复核',
      });
      await post(request, port + '/templates/deploy', { pid: def.pid, processKey });
      const doc = orderEntry(code, true);
      doc.fill.workflowKey = processKey;
      const { pid } = await save(request, code, doc);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      const rows = {
        main: [{ key: 'east', values: { e2et_order_remark: '工程部', e2et_order_amount: 4500 } }],
      };
      const base = { pid, generation: 1, revision: 1, period: '2026-10' };
      const draft = await post(request, entryApi, {
        ...base,
        action: 'SAVE',
        rows,
        expected: 0,
        requestId: randomUUID(),
      });
      writeFileSync(
        receipt,
        JSON.stringify({
          base,
          rows,
          id: draft.current.id,
          requestId: randomUUID(),
          binding: { pid: def.pid, processKey },
        }),
        { flag: 'wx', mode: 0o600 },
      );
      return;
    }
    const { base, rows, id: entry, requestId, binding } = JSON.parse(readFileSync(receipt, 'utf8'));
    const submit = { ...base, id: entry, action: 'SUBMIT', rows, expected: 1, requestId };
    if (step === 'offline') {
      expect((await request.get(port + '/catalog')).status()).toBe(503);
      expect((await request.post(entryApi, { data: submit })).status()).toBe(403);
      const draft = await post(request, entryApi, {
        ...base,
        id: entry,
        action: 'OPEN',
        requestId: randomUUID(),
        expected: 0,
      });
      expect(draft.current).toMatchObject({ state: 'DRAFT', revision: 1, id: entry });
      expect(draft.workflowInstance).toBeFalsy();
      return;
    }
    expect(step).toBe('recover');
    const submitted = await post(request, entryApi, submit);
    expect(submitted.current.state).toBe('PENDING');
    expect(submitted.workflowInstance).toBeTruthy();
    expect((await post(request, entryApi, submit)).workflowInstance).toBe(
      submitted.workflowInstance,
    );
    await post(request, entryApi, {
      ...base,
      id: entry,
      action: 'WITHDRAW',
      expected: 2,
      requestId: randomUUID(),
    });
    await post(request, port + '/templates/undeploy', binding);
    await post(request, port + '/templates/remove', binding);
  });
}

if (process.env.REPORT_CORE_ONLY_TEST === '1') {
  test('FE01 Core posts a native budget without a workflow provider', async ({ page, request }) => {
    const code = id();
    const { pid } = await save(request, code, budgetEntry(code, false));
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const receipt = await post(request, entryApi, {
      pid,
      generation: 1,
      revision: 1,
      period: '2026-10',
      action: 'SUBMIT',
      expected: 0,
      requestId: randomUUID(),
      rows: {
        main: ['项目一部', '项目二部', '工程管理部'].map((region, i) => ({
          key: 'r' + i,
          values: { e2et_order_remark: region, e2et_order_amount: [32000, 18000, 45000][i] },
        })),
      },
    });
    expect(receipt.current.state).toBe('POSTED');
    expect(receipt.workflowInstance).toBeFalsy();
    await page.goto('/reports/view/' + pid);
    const entry = page.getByTestId('report-entry');
    await entry.getByLabel(/填报期间|Entry period/).fill('2026-10', { timeout: 20000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
    await expect(entry.getByRole('status')).toContainText(/已入账|Posted/);
    await entry.screenshot({ path: test.info().outputPath('budget-posted.png') });
  });

  test('FE06 Core retains a missing workflow binding and blocks submission', async ({
    page,
    request,
  }) => {
    const access = await request.get('/api/approval-access');
    expect((await access.json()).data.available).toBe(false);
    const code = id();
    const doc = budgetEntry(code, true);
    doc.title = '项目预算填报';
    doc.fill.workflowKey = 'assigned_review';
    const { pid } = await save(request, code, doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const invoke = (action: string, expected: number) => ({
      pid,
      generation: 1,
      revision: 1,
      period: '2026-10',
      action,
      expected,
      requestId: randomUUID(),
      ...(action === 'OPEN'
        ? {}
        : {
            rows: {
              main: [
                { key: 'east', values: { e2et_order_remark: '项目一部', e2et_order_amount: 8200 } },
              ],
            },
          }),
    });
    const saved = await post(request, entryApi, invoke('SAVE', 0));
    expect(saved.current.revision).toBe(1);
    const denied = await request.post(entryApi, { data: invoke('SUBMIT', 1) });
    expect(denied.status()).toBe(403);
    expect(await denied.text()).toContain('ENTRY_WORKFLOW_DENIED');
    const reopened = await post(request, entryApi, invoke('OPEN', 0));
    expect(reopened.current.state).toBe('DRAFT');
    expect(reopened.current.revision).toBe(1);
    expect(reopened.workflowInstance).toBeFalsy();
    await page.goto('/report-designer/' + pid);
    const form = page.getByTestId('entry-designer');
    await form.locator('summary').click({ timeout: 25000 });
    await expect(form).toContainText(/已保留原流程绑定|Binding retained/);
    await expect(form.getByLabel(/审批流程|Approval workflow/)).toHaveValue('assigned_review');
    await expect(
      form.getByRole('button', { name: /加载已部署流程|Load deployed workflows/ }),
    ).toHaveCount(0);
    await form.screenshot({ path: test.info().outputPath('binding-retained.png') });
  });
}

test('FE01 submit approved model fields once, reject stale drafts and correct only owned records', async ({
  request,
}) => {
  const { cmd, code } = await publishEntry(request);
  const invoke = (action: string, expected: number, rows?: unknown) => ({
    ...cmd,
    action,
    expected,
    rows,
    requestId: randomUUID(),
  });
  const open = await post(request, entryApi, invoke('OPEN', 0));
  expect(open.submit).toBe(true);
  const row = (key: string, n: number) => ({
    key,
    values: { e2et_order_remark: key, e2et_order_amount: n },
  });
  const rows = { main: [row('East', 300), row('West', 120)] };
  const saved = await post(request, entryApi, invoke('SAVE', 0, rows));
  expect(saved.current.revision).toBe(1);
  const reject = async (data: unknown, status: number, reason: string) => {
    const res = await request.post(entryApi, { data });
    expect(res.status()).toBe(status);
    expect(await res.text()).toContain(reason);
  };
  await reject(invoke('SAVE', 0, rows), 409, 'ENTRY_REVISION');
  await reject(
    invoke('SUBMIT', 1, { main: [row('East', 100), row('West', -1)] }),
    422,
    'RANGE/1/2/2',
  );
  await reject(
    invoke('SUBMIT', 1, { main: [{ key: 'x', values: { tenant_id: 0 } }] }),
    422,
    'ENTRY_KEYS',
  );
  const submit = invoke('SUBMIT', 1, rows);
  const posted = await post(request, entryApi, submit);
  expect(posted.current.state).toBe('POSTED');
  expect((await post(request, entryApi, submit)).current.revision).toBe(2);
  const actual = async () => {
    const result = await post(request, preview(cmd.pid), {});
    return result.instances
      .filter((i: { id: string }) => i.id === open.form.config.tables[0].columns[0].cell)
      .map((i: { value: string }) => i.value)
      .sort();
  };
  expect(await actual()).toEqual(['East', 'West']);
  await post(request, entryApi, invoke('REOPEN', 2));
  const corrected = await post(
    request,
    entryApi,
    invoke('SUBMIT', 3, { main: [row('East', 200), row('North', 80)] }),
  );
  expect(corrected.current.revision).toBe(4);
  expect(await actual()).toEqual(['East', 'North']);
  await post(request, entryApi, invoke('LOCK', 0));
  await reject(invoke('REOPEN', 4), 409, 'ENTRY_LOCKED');
  await post(request, entryApi, invoke('UNLOCK', 0));
  expect((await post(request, entryApi, invoke('OPEN', 0))).history).toHaveLength(6);
  expect(code).toBeTruthy();
});

test('FE02 author an entry grid and paste, import, correct and post rows from the published reader', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1560, height: 1150 });
  const code = id(),
    doc = orderEntry(code);
  delete doc.fill;
  const { pid } = await save(request, code, doc);
  await page.goto('/report-designer/' + pid);
  const form = page.getByTestId('entry-designer');
  await form.locator('summary').click({ timeout: 25000 });
  await form.getByRole('button', { name: /添加填报区|Add entry area/ }).click();
  await form.getByLabel(/填报区标题|Area title/).fill('区域预算');
  await form.getByLabel(/唯一字段|Unique field/).selectOption('e2et_order_remark');
  const field = (s: string) => form.locator('[data-entry-field="e2et_order_' + s + '"]');
  await field('remark')
    .getByRole('button', { name: /绑定 |Bind / })
    .click();
  await field('amount')
    .getByLabel(/必填|Required/)
    .check();
  const min = field('amount').getByLabel(/下限|Min/);
  await min.fill('0');
  await min.blur();
  for (const [key, value] of Object.entries({
    title: code,
    type: 'normal',
    status: 'draft',
  }))
    await field(key)
      .getByLabel(/默认值|Default/)
      .fill(value);
  const urgent = field('urgent').getByLabel(/默认值|Default/);
  await urgent.selectOption('false');
  await expect(urgent.locator('option:checked')).toHaveText(/^(否|No)$/);
  await field('type')
    .getByLabel(/候选列表|Allowed choices/)
    .fill('normal');
  await field('type')
    .getByLabel(/候选列表|Allowed choices/)
    .blur();
  await form.screenshot({ path: test.info().outputPath('entry-design.png') });
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await expect
    .poll(
      async () => (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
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
  const open = async () => {
    await entry.getByLabel(/填报期间|Entry period/).fill('2026-11', { timeout: 20000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
    await expect(entry).toContainText('区域预算');
  };
  await open();
  await entry.getByLabel('区域 1').evaluate((node) => {
    const data = new DataTransfer();
    data.setData('text/plain', '华东\t125\n华北\t-5');
    // Firefox drops the supplied DataTransfer in synthetic ClipboardEvent constructors.
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: data });
    node.dispatchEvent(paste);
  });
  await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
  await expect(entry.getByLabel('订单总额 2')).toHaveValue('-5');
  await expect(entry.getByRole('alert')).toContainText(/2.*订单总额/);
  await entry.getByLabel('订单总额 2').fill('200');
  const XLSX = await import('xlsx'),
    book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['订单标题', '区域', '订单总额', '单据状态', '订单类型', '加急'],
      [code, '西南', 35, 'draft', 'normal', false],
    ]),
    '预算',
  );
  const upload = async (file: typeof book) =>
    entry.locator('input[type=file]:not([data-testid=entry-workbook])').setInputFiles({
      name: 'budget.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: XLSX.write(file, { type: 'buffer', bookType: 'xlsx', compression: true }),
    });
  const worksheet = book.Sheets['预算'];
  const amount = worksheet.C2;
  worksheet.C2 = { t: 'n', f: '1+1', v: 2 };
  await upload(book);
  await expect(entry.getByRole('alert')).toContainText(/预算!C2.*(公式|formula)/);
  await expect(entry.getByLabel('订单总额 2')).toHaveValue('200');
  await expect(entry.getByLabel('区域 3')).toHaveCount(0);
  worksheet.C2 = amount;
  const original = worksheet.B1;
  worksheet.B1 = { t: 's', v: 'Incorrect' };
  await upload(book);
  await expect(entry.getByRole('alert')).toContainText(/预算!B1.*区域/);
  worksheet.B1 = original;
  const oversized = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    oversized,
    XLSX.utils.aoa_to_sheet([
      ['订单标题', '区域', '订单总额', '单据状态', '订单类型', '加急'],
      ...Array.from({ length: 299 }, () => [code, '西南', 35, 'draft', 'normal', false]),
    ]),
    '批量预算',
  );
  await upload(oversized);
  await expect(entry.getByRole('alert')).toContainText(/批量预算!A300.*298/);
  await expect(entry.getByLabel('区域 3')).toHaveCount(0);
  await expect(entry.getByLabel('订单总额 2')).toHaveValue('200');
  await entry.screenshot({ path: test.info().outputPath('import-rejected.png') });
  await upload(book);
  await expect(entry.getByLabel('区域 3')).toHaveValue('西南');
  await entry.getByRole('button', { name: /暂存|Save draft/ }).click();
  await expect(entry.getByRole('status')).toContainText('v1');
  await page.reload();
  await open();
  await expect(entry.getByLabel('区域 3')).toHaveValue('西南');
  await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
  await expect(entry.getByRole('status')).toContainText(/已入账|Posted/);
  await entry.screenshot({ path: test.info().outputPath('entry-posted.png') });
  expect(
    (await post(request, preview(pid), {})).instances.map((x: { value: string }) => x.value).sort(),
  ).toEqual(['华东', '华北', '西南'].sort());
});

test('FE08 edit irregular merged entry slots and switch records without losing corrections', async ({
  request,
  page,
}) => {
  const code = id(),
    doc = orderEntry(code);
  const layout = doc.layout;
  const slot = (id: string, r: number, c: number, text: string) => ({
    id,
    row: layout.rows[r].id,
    column: layout.columns[c].id,
    content: { kind: 'text', text },
    scope: { left: { mode: 'none' }, top: { mode: 'none' } },
  });
  layout.cells.push(slot('heading', 0, 1, 'Sales budget'), slot('totalField', 2, 2, 'Amount'));
  layout.merges = [
    { anchor: 'heading', rowSpan: 1, columnSpan: 3 },
    { anchor: 'totalField', rowSpan: 2, columnSpan: 2 },
  ];
  doc.fill.tables[0].columns[1].cell = 'totalField';
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const entry = page.getByTestId('report-entry');
  const open = async () => {
    await entry.getByLabel(/填报期间|Entry period/).fill('2026-09', { timeout: 20000 });
    await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
    await entry.getByRole('button', { name: /按原位填报|Use template layout/ }).click();
  };
  await open();
  const canvas = entry.getByTestId('entry-canvas');
  await expect(canvas).toContainText('Sales budget');
  const merged = canvas.locator('[data-address="C3"]');
  await expect(merged).toHaveCSS('grid-column-end', 'span 2');
  await expect(merged).toHaveCSS('grid-row-end', 'span 2');
  await canvas.locator('[data-address="A1"] input').fill('East');
  await merged.getByRole('spinbutton').fill('-1');
  await entry.getByRole('button', { name: /新增明细行|Add detail row/ }).click();
  await canvas.locator('[data-address="A1"] input').fill('West');
  await merged.getByRole('spinbutton').fill('200');
  await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
  await expect(entry.getByRole('alert')).toContainText(/1.*订单总额/);
  await expect(merged.getByRole('spinbutton')).toBeFocused();
  await merged.getByRole('spinbutton').fill('125');
  await entry.getByRole('button', { name: /切换到明细表|Show table/ }).click();
  await expect(entry.getByLabel('订单总额 2')).toHaveValue('200');
  await entry.getByRole('button', { name: /暂存|Save draft/ }).click();
  await expect(entry.getByRole('status')).toContainText('v1');
  await page.reload();
  await open();
  await expect(merged.getByRole('spinbutton')).toHaveValue('125');
  await entry.getByLabel(/当前记录|Current record/).selectOption('1');
  await expect(merged.getByRole('spinbutton')).toHaveValue('200');
  await entry.screenshot({ path: test.info().outputPath('entry-canvas.png') });
  await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
  await expect(entry.getByRole('status')).toContainText(/已入账|Posted/);
  await expect(merged.getByRole('spinbutton')).toBeDisabled();
});

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test('FE10 recheck field masks and row scope for drafts, decisions, posted entries and replays', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(120000);
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const { cmd } = await publishEntry(request, true);
    const grants = [
      'model.e2et_order.read',
      'e2et.order.read',
      'e2et.order.manage',
      'model.e2et_order.create',
    ];
    const author = await actor(page, browser, [...grants, 'report.fill.submit'], 'all', false);
    const reviewer = await actor(page, browser, [...grants, 'report.fill.review'], 'all', false);
    const owner = author.page.request,
      client = reviewer.page.request;
    const path = '/api/field-mask/config',
      modelCode = 'e2et_order',
      fieldCode = 'e2et_order_amount';
    const existing = async () =>
      (await (await request.get(path + '?modelCode=' + modelCode)).json()).data.filter(
        (r: { fieldCode: string }) => r.fieldCode === fieldCode,
      );
    const marker = id();
    const rows = {
      main: [{ key: 'east', values: { e2et_order_remark: marker, e2et_order_amount: 128.75 } }],
    };
    const send = (action: string, expected: number, key?: string) => ({
      ...cmd,
      action,
      expected,
      id: key,
      requestId: randomUUID(),
      ...(['SAVE', 'SUBMIT'].includes(action) ? { rows } : {}),
    });
    const denied = async (api: APIRequestContext, data: unknown, reason: string) => {
      const res = await api.post(entryApi, { data });
      expect(res.status()).toBe(403);
      expect(await res.text()).toContain(reason);
      expect(await res.text()).not.toContain(marker);
      expect((await res.json()).data).toBeFalsy();
    };
    const masked = async (check: () => Promise<void>) => {
      expect(await existing()).toEqual([]);
      const mask = await post(request, path, {
        modelCode,
        fieldCode,
        maskType: 'FULL',
        enabled: true,
        applyToList: false,
        applyToDetail: true,
        applyToExport: false,
        replacementChar: '*',
      });
      try {
        await check();
      } finally {
        expect((await request.delete(path + '/' + mask.id)).ok()).toBeTruthy();
        expect(await existing()).toEqual([]);
      }
    };
    try {
      const save = send('SAVE', 0);
      const draft = await post(owner, entryApi, save);
      const key = draft.current.id;
      const open = () => send('OPEN', 0, key);
      const submit = send('SUBMIT', 1, key);
      await author.page.goto('/reports/view/' + cmd.pid);
      const panel = author.page.getByTestId('report-entry');
      await panel.getByLabel(/填报期间|Entry period/).fill(cmd.period, { timeout: 25000 });
      const openButton = panel.getByRole('button', { name: /打开填报|Open entry/ });
      await openButton.click();
      const amount = panel.getByLabel('订单总额 1');
      await expect(amount).toHaveValue('128.75');
      await masked(async () => {
        await panel.getByRole('button', { name: /重新加载填报|Reload entry/ }).click();
        await expect(panel.getByRole('alert')).toContainText(/已清空|cleared/);
        await expect(amount).toHaveCount(0);
        await expect(panel.getByRole('button', { name: /提交填报|Submit entry/ })).toHaveCount(0);
        await panel.screenshot({ path: test.info().outputPath('cleared.png') });
        await denied(owner, open(), 'ENTRY_FIELDS');
        await denied(owner, save, 'ENTRY_FIELDS');
        await denied(owner, submit, 'ENTRY_FIELDS');
      });
      await openButton.click();
      await expect(amount).toHaveValue('128.75');
      expect((await post(owner, entryApi, open())).current.revision).toBe(1);
      await post(owner, entryApi, submit);
      const approve = send('APPROVE', 2, key);
      await masked(async () => {
        await denied(client, open(), 'ENTRY_FIELDS');
        await denied(client, approve, 'ENTRY_FIELDS');
      });
      await post(client, entryApi, approve);
      const write = send('POST', 3, key);
      await masked(async () => {
        await denied(owner, write, 'ENTRY_FIELDS');
      });
      const policies = '/api/meta/data-permissions';
      const policy = await post(request, policies, {
        name: id(),
        modelCode,
        fieldCode,
        policyType: 'field_write',
        enabled: true,
        priority: 1,
      });
      const policyUrl = policies + '/' + policy.pid;
      try {
        await post(request, policyUrl + '/roles/' + author.rolePid, {});
        await denied(owner, write, 'ENTRY_FIELDS');
        expect((await post(client, entryApi, open())).current).toMatchObject({
          state: 'APPROVED',
          revision: 3,
        });
        const previewBefore = await post(request, preview(cmd.pid), {});
        expect(
          previewBefore.instances.some((cell: { value: string }) => cell.value === marker),
        ).toBeFalsy();
      } finally {
        const removed = await request.delete(policyUrl);
        expect(String((await removed.json()).code)).toMatch(/^(0|200)$/);
      }
      const posted = await post(owner, entryApi, write);
      expect(posted.current).toMatchObject({ state: 'POSTED', revision: 4 });
      expect((await post(client, entryApi, open())).rows).toEqual(posted.rows);
      const scope = async (scopeType: string) => {
        const res = await request.put(
          '/api/permissions/matrix/' + reviewer.rolePid + '/default-scope',
          { data: { scopeType } },
        );
        expect(String((await res.json()).code)).toBe('0');
      };
      await scope('self');
      await denied(client, open(), 'ENTRY_ROWS');
      await denied(client, approve, 'ENTRY_ROWS');
      expect((await post(owner, entryApi, open())).rows).toEqual(posted.rows);
      await scope('all');
      expect(
        (await post(client, entryApi, open())).history.map((e: { action: string }) => e.action),
      ).toEqual(['POST', 'APPROVE', 'SUBMIT', 'SAVE']);
    } finally {
      await reviewer.context.close();
      await author.context.close();
    }
  });

test('FE03 separate submitter and reviewer, reject self approval and preserve revision history', async ({
  page,
  request,
  browser,
}) => {
  const { cmd } = await publishEntry(request, true);
  const grants = [
    'model.e2et_order.read',
    'e2et.order.read',
    'e2et.order.manage',
    'model.e2et_order.create',
  ];
  const reviewer = await actor(page, browser, [...grants, 'report.fill.review'], 'all', false);
  const reader = await actor(page, browser, grants, 'all', false);
  try {
    const send = (action: string, expected: number, entry?: string) => ({
      ...cmd,
      action,
      expected,
      id: entry,
      requestId: randomUUID(),
      rows: {
        main: [{ key: 'east', values: { e2et_order_remark: '华东', e2et_order_amount: 120 } }],
      },
    });
    const submission = await post(request, entryApi, send('SUBMIT', 0));
    const key = submission.current.id;
    expect(submission.current.state).toBe('PENDING');
    expect((await request.post(entryApi, { data: send('APPROVE', 1, key) })).status()).toBe(403);
    expect(
      (await reader.page.request.post(entryApi, { data: send('OPEN', 0, key) })).status(),
    ).toBe(403);
    const client = reviewer.page.request;
    expect((await post(client, entryApi, send('REJECT', 1, key))).current.state).toBe('REJECTED');
    await post(request, entryApi, send('SUBMIT', 2, key));
    await post(request, entryApi, send('WITHDRAW', 3, key));
    await post(request, entryApi, send('SUBMIT', 4, key));
    expect((await post(client, entryApi, send('APPROVE', 5, key))).current.state).toBe('APPROVED');
    const posted = await post(request, entryApi, send('POST', 6, key));
    expect(posted.current.state).toBe('POSTED');
    expect(posted.history.map((h: { action: string }) => h.action)).toEqual([
      'POST',
      'APPROVE',
      'SUBMIT',
      'WITHDRAW',
      'SUBMIT',
      'REJECT',
      'SUBMIT',
    ]);
  } finally {
    await reader.context.close();
    await reviewer.context.close();
  }
});
if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test('FE04 rollback earlier rows when a later business write fails and serialize concurrent drafts', async ({
    request,
  }) => {
    const { code, cmd } = await publishEntry(request);
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const rows = {
        main: ['East', 'West'].map((key, i) => ({
          key,
          values: { e2et_order_remark: key, e2et_order_amount: i ? '10000000000000000' : '250' },
        })),
      };
      const send = (action: string) =>
        request.post(entryApi, {
          data: { ...cmd, action, expected: 0, rows, requestId: randomUUID() },
        });
      const result = await send('SUBMIT');
      expect(result.status()).toBe(422);
      expect(await result.text()).toContain('ENTRY_BUSINESS/1/2');
      expect(
        (
          await db.query('SELECT count(*)::int AS n FROM mt_e2et_order WHERE e2et_order_title=$1', [
            code,
          ])
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await db.query('SELECT count(*)::int AS n FROM ab_report_entry WHERE report_pid=$1', [
            cmd.pid,
          ])
        ).rows[0].n,
      ).toBe(0);
      rows.main[1].values.e2et_order_amount = '200';
      const writes = await Promise.all([send('SAVE'), send('SAVE')]);
      expect(writes.map((w) => w.status()).sort()).toEqual([200, 409]);
    } finally {
      await db.end();
    }
  });

function linkedEntry(code: string) {
  const dsl = orderEntry(code);
  const master = {
    id: 'customers',
    source: { kind: 'model', modelCode: 'e2et_customer' },
    filters: [],
    orderBy: [],
    grain: ['e2et_cust_code'],
    fields: ['code', 'name', 'region'].map((name) => ({
      id: 'e2et_cust_' + name,
      label: name,
      type: 'string',
      nullable: false,
    })),
  };
  dsl.datasets.push(master);
  const child = dsl.fill.tables[0];
  child.link = { master: 'e2et_cust_code', detail: 'e2et_order_title' };
  delete child.columns[2].initial;
  dsl.fill.tables.unshift({
    dataset: master.id,
    title: '客户',
    single: true,
    columns: master.fields.map((f) => ({ field: f.id, required: true })),
  });
  return dsl;
}

test('FE05 submit a customer and linked orders without trusting client links and reject changed source records', async ({
  request,
}) => {
  const code = id(),
    dsl = linkedEntry(code);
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
    main: [
      {
        key: 'e',
        values: { e2et_order_title: 'ignored', e2et_order_remark: 'East', e2et_order_amount: 35 },
      },
    ],
  };
  const data = (action: string, expected: number) => ({
    pid,
    generation: 1,
    revision: 1,
    period: '2026-09',
    action,
    expected,
    rows,
    requestId: randomUUID(),
  });
  const posted = await post(request, entryApi, data('SUBMIT', 0));
  expect(posted.rows.main[0].values.e2et_order_title).toBe(code);
  expect((await post(request, preview(pid), {})).instances[0].value).toBe('East');
  await post(request, entryApi, data('REOPEN', 1));
  if (process.env.REPORT_SNAPSHOT_TEST === '1') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const record = (
        await db.query('SELECT pid FROM mt_e2et_order WHERE e2et_order_title=$1', [code])
      ).rows[0];
      const response = await request.put('/api/dynamic/e2et_order/' + record.pid, {
        data: { e2et_order_amount: 42 },
      });
      expect(String((await response.json()).code)).toMatch(/^(0|200)$/);
      const conflict = await request.post(entryApi, { data: data('SUBMIT', 2) });
      expect(conflict.status()).toBe(409);
      expect(await conflict.text()).toContain('ENTRY_CHANGED');
      expect(
        Number(
          (await db.query('SELECT e2et_order_amount FROM mt_e2et_order WHERE pid=$1', [record.pid]))
            .rows[0].e2et_order_amount,
        ),
      ).toBe(42);
    } finally {
      await db.end();
    }
  }
});

const portalApi = '/api/report-portal';
const adminApi = portalApi + '/admin';
test('PO01 move a report, favorite, share, open, revisit and navigate to its jobs', async ({
  page,
  request,
}) => {
  const { cmd, code } = await publishEntry(request);
  const folder = code + '/华东';
  await page.goto('/report-designer');
  await page.getByText(/目录管理与访问统计|Folders and readership/).click({ timeout: 30000 });
  await page.getByLabel(/管理报表|Manage report/).selectOption(cmd.pid);
  await page.getByLabel(/移动到目录|Move to folder/).fill(folder);
  await page.getByRole('button', { name: /移动报表|Move report/ }).click();
  await expect(page.getByText(/已保存，读者|Saved and applied/)).toBeVisible();
  expect(
    (
      await request.post(adminApi, {
        data: { action: 'MOVE', pid: cmd.pid, folder: 'other', revision: 0 },
      })
    ).status(),
  ).toBe(409);
  await page.reload();
  await page.getByLabel(/业务目录|Folder/, { exact: true }).selectOption(code);
  const card = page.getByTestId('portal-' + cmd.pid);
  await expect(card).toContainText(folder);
  await card.getByRole('button', { name: /收藏报表|Favorite report/ }).click();
  await expect(card.getByRole('button', { name: /取消收藏|Unfavorite/ })).toBeVisible();
  await card.getByRole('button', { name: /复制分享链接|Copy link/ }).click();
  await expect(page.getByText(/链接已复制|Link copied|https?:.*reports\/view/)).toBeVisible();
  await page.getByRole('button', { name: /填报中心|Data entry/ }).click();
  const visit = page.waitForResponse(
    (r) => r.url().endsWith(portalApi) && r.request().method() === 'POST',
  );
  await card.getByRole('link').click();
  expect((await visit).ok()).toBeTruthy();
  await page.getByText(/返回目录|Back to library/).click();
  for (const name of [/最近访问|Recent/, /我的收藏|Favorites/]) {
    await page.getByRole('button', { name }).click();
    await expect(card).toBeVisible();
  }
  await page.screenshot({ path: test.info().outputPath('portal.png') });
  await card.getByRole('button', { name: /取消收藏|Unfavorite/ }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: /任务与订阅|Jobs and subscriptions/ }).click();
  await page.getByRole('searchbox').fill(code);
  await card.getByRole('link').click();
  await expect(page.getByTestId('report-runtime')).toHaveAttribute('open', '');
  const admin = (await (await request.get(adminApi)).json()).data;
  expect(admin.reports.find((r: { pid: string }) => r.pid === cmd.pid)).toMatchObject({
    readers: 1,
    folder,
  });
  expect(
    admin.events
      .filter((r: { report_pid: string }) => r.report_pid === cmd.pid)
      .map((r: { action: string }) => r.action),
  ).toEqual(expect.arrayContaining(['MOVE', 'OPEN', 'FAVORITE', 'SHARE']));
});
test('PO02 inherited audience and operation limits revoke old files and hide history across readers', async ({
  page,
  browser,
  request,
}) => {
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read', 'report.export.execute'],
    'all',
    false,
  );
  try {
    const client = reader.page.request,
      folder = id();
    const { doc } = await seed(request, request, true);
    const { pid } = await save(request, id(), doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    await post(request, adminApi, { action: 'MOVE', folder: folder + '/Orders', pid, revision: 0 });
    const policy = {
      action: 'POLICY',
      folder,
      revision: 0,
      kind: 'role',
      subject: reader.roleCode,
      print: false,
      share: false,
      export: true,
      entry: true,
      schedule: true,
    };
    expect((await client.post(adminApi, { data: policy })).ok()).toBeFalsy();
    await post(request, adminApi, policy);
    const list = async () =>
      (await (await client.get('/api/report-library?pid=' + pid)).json()).data;
    expect((await list())[0].place.export).toBe(true);
    await post(client, portalApi, { action: 'FAVORITE', pid, favorite: true });
    expect(
      (await (await request.get(portalApi)).json()).data.some(
        (r: { pid: string }) => r.pid === pid,
      ),
    ).toBe(false);
    const submit = () =>
      client.post('/api/report-runs', {
        headers: { 'Idempotency-Key': id() },
        data: {
          pid,
          revision: 1,
          publication: 1,
          parameters: {},
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
        },
      });
    const run = (await (await submit()).json()).data;
    const exportFile = (runId: string) =>
      client.post('/api/report-runs/' + runId + '/exports?format=pdf', {
        headers: { 'Idempotency-Key': id() },
      });
    const job = (await (await exportFile(run.runId)).json()).data.jobId;
    await expect
      .poll(async () => (await (await client.get('/api/report-jobs/' + job)).json()).data.state, {
        timeout: 25000,
      })
      .toBe('SUCCEEDED');
    const url = '/api/report-artifacts/' + job + '/content';
    expect((await client.get(url)).ok()).toBeTruthy();
    const printCopy = (rid: string) => client.get('/api/report-runs/' + rid + '/print');
    const share = () => client.post(portalApi, { data: { action: 'SHARE', pid } });
    expect((await printCopy(run.runId)).status()).toBe(403);
    expect((await share()).status()).toBe(403);
    await reader.page.goto('/report-designer');
    await reader.page.getByLabel(/业务目录|Folder/, { exact: true }).selectOption(folder);
    const card = reader.page.getByTestId('portal-' + pid);
    await expect(card).toBeVisible({ timeout: 25000 });
    await expect(card.getByRole('button', { name: /复制分享链接|Copy link/ })).toHaveCount(0);
    await post(request, adminApi, {
      ...policy,
      revision: 1,
      export: false,
      print: true,
      share: true,
    });
    expect((await list())[0].place.export).toBe(false);
    expect((await client.get(url)).ok()).toBeFalsy();
    const newRun = (await (await submit()).json()).data;
    expect(newRun.state).toBe('SUCCEEDED');
    expect((await exportFile(newRun.runId)).status()).toBe(403);
    expect((await share()).ok()).toBeTruthy();
    const printed = await printCopy(newRun.runId);
    expect(printed.headers()['content-disposition']).toContain('inline');
    expect(printed.headers()['cache-control']).toContain('no-store');
    expect((await printed.body()).subarray(0, 5).toString()).toBe('%PDF-');
    await reader.page.goto('/reports/view/' + pid + '?jobs=1');
    await reader.page
      .getByRole('button', { name: /运行并封存|Run and seal/ })
      .click({ timeout: 20000 });
    const sealed = reader.page.getByTestId('sealed-preview');
    await expect(sealed.getByRole('link', { name: /打印副本|print copy/ })).toBeVisible();
    await expect(sealed.getByRole('button', { name: /后台导出|Queue/ })).toHaveCount(0);
    const lineageUrl = '/api/report-runs/' + newRun.runId + '/lineage';
    await test.step('R7 reader gets an anonymous sealed graph only', async () => {
      const response = await client.get(lineageUrl);
      expect(response.ok()).toBeTruthy();
      expect(response.headers()['cache-control']).toContain('no-store');
      const graph = (await response.json()).data;
      expect(graph).toMatchObject({ detailed: false, publication: 1, revision: 1 });
      expect(graph.instances ?? null).toBeNull();
      expect(JSON.stringify(graph)).not.toMatch(
        /select\s|e2et_|\bNorth\b|\bSouth\b|positions|conditions/i,
      );
      expect(graph.nodes.length).toBeGreaterThan(1);
      expect(JSON.stringify(graph)).not.toContain('e2et_order');
      expect((await client.post('/api/report-definitions/lineage', { data: doc })).status()).toBe(
        403,
      );
      const trace = sealed.getByTestId('result-lineage');
      await trace.locator('summary').first().click();
      await expect(trace.getByTestId('lineage-access')).toContainText(/阅读权限|Reader view/);
      await trace.screenshot({ path: test.info().outputPath('reader.png') });
    });
    await post(request, adminApi, { ...policy, revision: 2 });
    expect((await client.get(lineageUrl)).status()).toBe(403);
    expect((await printCopy(newRun.runId)).status()).toBe(403);
    expect((await client.get(url)).ok()).toBeFalsy();
    const other = await actor(page, browser, [], 'all', false);
    try {
      await post(request, adminApi, {
        ...policy,
        revision: 3,
        subject: other.roleCode + ', ' + reader.roleCode,
      });
      expect((await list()).length).toBe(1);
      expect(
        (await (await other.page.request.get('/api/report-library?pid=' + pid)).json()).data.length,
      ).toBe(1);
      expect(
        (
          await request.post(adminApi, {
            data: { ...policy, revision: 4, subject: reader.roleCode + ',missing_' + id() },
          })
        ).status(),
      ).toBe(422);
      await post(request, adminApi, { ...policy, revision: 4, subject: other.roleCode });
    } finally {
      await other.context.close();
    }
    expect((await client.get('/api/report-library/embed?pid=' + pid)).status()).toBe(403);
    expect(await list()).toEqual([]);
    expect((await (await client.get(portalApi)).json()).data).toEqual([]);
    expect((await submit()).status()).toBe(403);
    expect((await client.post(portalApi, { data: { action: 'SHARE', pid } })).status()).toBe(403);
  } finally {
    await reader.context.close();
  }
});

test('PO06 choose directory audiences, reload names and recheck favorites in a fresh session', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(160000);
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read', 'dashboard.read'],
    'all',
    false,
  );
  const tag = id();
  const account = await provisionOwnedTenantUser(page, tag, [reader.roleCode]);
  const login = () => openAsRole(browser, account.email, account.password, 'zh-CN');
  let session = await login();
  try {
    const { cmd, code } = await publishEntry(request);
    const pid = cmd.pid;
    const folder = 'Region' + tag;
    const create = (code: string, name: string, parent?: string) =>
      post(request, '/api/dynamic/org_department/create', {
        org_dept_code: code,
        org_dept_name: name,
        org_dept_parent_id: parent,
      });
    const root = await create(tag, '销售中心' + tag);
    const team = await create(tag + 'e', '华东分部', root.pid);
    await post(request, adminApi, { action: 'MOVE', pid, folder, revision: 0 });
    const library = async (p: Page) =>
      (await (await p.request.get('/api/report-library?pid=' + pid)).json()).data;
    const favorites = async (p: Page) =>
      (await (await p.request.get(portalApi)).json()).data.filter(
        (r: { pid: string; favorite: boolean }) => r.pid === pid && r.favorite,
      );
    const load = async () => {
      await page.goto('/report-designer');
      await page.getByText(/目录管理与访问统计|Folders and readership/).click({ timeout: 30000 });
      await page.getByLabel(/授权目录|Policy folder/).fill(folder);
    };
    const kind = page.getByLabel(/授权对象|Grant type/);
    const picker = page.getByTestId('grant-picker');
    const chosen = picker.getByTestId('grant-selected');
    const apply = page.getByRole('button', { name: /保存目录授权|Apply policy/ });
    const pick = async (keyword: string, match: string) => {
      await picker.getByRole('searchbox').fill(keyword);
      const label = picker.locator('label').filter({ hasText: match });
      await expect(label).toHaveCount(1, { timeout: 15000 });
      await label.getByRole('checkbox').check();
    };
    const grant = async (subject: string) => {
      const saved = page.waitForResponse(
        (r) => r.url().endsWith(adminApi) && r.request().method() === 'POST',
      );
      await apply.click();
      const response = await saved;
      expect(response.request().postDataJSON().subject).toBe(subject);
      expect(response.status(), await response.text()).toBe(200);
      await expect(apply).toBeEnabled();
    };
    await load();
    await kind.selectOption('department');
    await expect(apply).toBeDisabled();
    await pick(tag, '华东分部');
    await expect(chosen).toContainText('销售中心' + tag + ' / 华东分部');
    await grant(team.pid);
    await kind.selectOption('department_tree');
    await expect(apply).toBeDisabled();
    await pick(tag, '华东分部');
    await grant(team.pid);
    await load();
    await expect(kind).toHaveValue('department_tree');
    await expect(chosen).toContainText('销售中心' + tag + ' / 华东分部');
    await picker.screenshot({ path: test.info().outputPath('subtree.png') });
    expect(await library(reader.page)).toEqual([]);
    await kind.selectOption('role');
    await pick(reader.roleCode, 'Dataset ' + reader.roleCode);
    await grant(reader.roleCode);
    expect(await library(reader.page)).toHaveLength(1);
    await kind.selectOption('user');
    await pick(reader.roleCode, reader.roleCode);
    await pick(tag, tag);
    await expect(chosen.getByRole('button')).toHaveCount(2);
    await grant(reader.userPid + ',' + account.userPid);
    await page.reload();
    await page.getByText(/目录管理与访问统计|Folders and readership/).click();
    await page.getByLabel(/授权目录|Policy folder/).fill(folder);
    await expect(chosen).toContainText(reader.roleCode);
    await expect(chosen).toContainText(tag);
    await picker.getByRole('searchbox').fill(tag);
    await expect(picker.getByRole('checkbox').first()).toBeChecked();
    await picker.screenshot({ path: test.info().outputPath('grant-picker.png') });
    expect(await library(reader.page)).toHaveLength(1);
    expect(await library(session.page)).toHaveLength(1);
    await post(session.page.request, portalApi, { action: 'FAVORITE', pid, favorite: true });
    await session.context.close();
    session = await login();
    expect(await favorites(session.page)).toHaveLength(1);
    expect(await favorites(reader.page)).toEqual([]);
    await session.page.goto('/home');
    const shelf = session.page.getByTestId('workbench-reports');
    await shelf.getByRole('button', { name: /我的报表|My reports/ }).click({ timeout: 25000 });
    await shelf.getByRole('searchbox').fill(code);
    const shortcut = shelf.getByRole('link', { name: new RegExp(code) });
    await expect(shortcut).toContainText(folder, { timeout: 15000 });
    await chosen.getByRole('button', { name: new RegExp(tag) }).click();
    await grant(reader.userPid);
    await shelf.getByRole('button', { name: /刷新报表|Refresh reports/ }).click();
    await expect(shelf.getByRole('status')).toContainText(/没有匹配|No matching/, {
      timeout: 15000,
    });
    await expect(shortcut).toHaveCount(0);
    expect(await library(session.page)).toEqual([]);
    expect(await favorites(session.page)).toEqual([]);
    expect(await library(reader.page)).toHaveLength(1);
    expect((await session.page.request.get('/api/report-library/embed?pid=' + pid)).status()).toBe(
      403,
    );
  } finally {
    await session.context.close();
    await reader.context.close();
  }
});

test('PO03 personal and department audiences follow concurrent assignments and team moves', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(145000);
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read', 'report.export.execute'],
    'all',
    false,
  );
  const folder = id();
  try {
    const { cmd, code } = await publishEntry(request);
    const pid = cmd.pid;
    const create = (model: string, data: Record<string, unknown>) =>
      post(request, '/api/dynamic/' + model + '/create', data);
    const root = await create('org_department', {
      org_dept_code: folder + 'r',
      org_dept_name: folder + 'r',
    });
    const dept = await create('org_department', {
      org_dept_code: folder,
      org_dept_name: folder,
      org_dept_parent_id: root.pid,
    });
    const other = await create('org_department', {
      org_dept_code: folder + 'b',
      org_dept_name: folder + 'b',
    });
    const position = await create('org_position', {
      org_pos_code: folder,
      org_pos_name: folder,
      org_pos_level: '1',
      org_pos_dept_id: dept.pid,
    });
    const employee = await create('org_employee', {
      org_emp_code: folder,
      org_emp_name: 'Report reader',
      org_emp_dept_id: dept.pid,
      org_emp_position_id: position.pid,
      org_emp_status: 'active',
      org_emp_type: 'human',
      org_emp_member_id: reader.memberPid,
      org_emp_user_id: reader.userPid,
    });
    const list = async () =>
      (await (await reader.page.request.get('/api/report-library?pid=' + pid)).json()).data;
    expect(await list()).toHaveLength(1);
    const target = folder + '/Orders';
    await post(request, adminApi, { action: 'MOVE', pid, folder: target, revision: 0 });
    const policy = {
      action: 'POLICY',
      folder,
      revision: 0,
      kind: 'department',
      subject: root.pid,
      print: true,
      share: true,
      export: true,
      schedule: true,
      entry: true,
    };
    await post(request, adminApi, policy);
    expect(await list()).toEqual([]);
    await post(request, adminApi, { ...policy, revision: 1, kind: 'department_tree' });
    expect(await list()).toHaveLength(1);
    await post(request, adminApi, {
      ...policy,
      folder: target,
      kind: 'user',
      subject: reader.userPid,
      share: false,
    });
    expect((await list())[0].place).toMatchObject({ print: true, share: false });
    const client = reader.page.request;
    await create('e2et_order', {
      e2et_order_title: code,
      e2et_order_remark: 'Office',
      e2et_order_amount: 80,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
    });
    const submit = () =>
      client.post('/api/report-runs', {
        headers: { 'Idempotency-Key': id() },
        data: {
          pid,
          revision: 1,
          publication: 1,
          parameters: {},
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
        },
      });
    const sealed = (await (await submit()).json()).data;
    expect(sealed.state).toBe('SUCCEEDED');
    const base = '/api/report-runs/' + sealed.runId;
    const exportRow = await client.post(base + '/exports?format=xlsx', {
      headers: { 'Idempotency-Key': id() },
    });
    const job = (await exportRow.json()).data.jobId;
    await expect
      .poll(async () => (await (await client.get('/api/report-jobs/' + job)).json()).data.state, {
        timeout: 25000,
      })
      .toBe('SUCCEEDED');
    const routes = [
      base + '/pages/1',
      base + '/print',
      '/api/report-artifacts/' + job + '/content',
    ];
    for (const route of routes) expect((await client.get(route)).status()).toBe(200);
    const alternative = await create('org_position', {
      org_pos_code: folder + 'b',
      org_pos_name: folder + 'b',
      org_pos_level: '1',
      org_pos_dept_id: other.pid,
    });
    const transfer = async (department: string, assignment: string) => {
      const result = await request.put('/api/dynamic/org_employee/' + employee.pid, {
        data: { org_emp_dept_id: department, org_emp_position_id: assignment },
      });
      expect(String((await result.json()).code)).toMatch(/^(0|200)$/);
    };
    const reorganize = async (parent: string) => {
      const result = await request.put('/api/dynamic/org_department/' + dept.pid, {
        data: { org_dept_parent_id: parent },
      });
      expect(String((await result.json()).code)).toMatch(/^(0|200)$/);
    };
    await reorganize(other.pid);
    expect(await list()).toEqual([]);
    expect((await submit()).status()).toBe(403);
    for (const route of routes) expect((await client.get(route)).status()).toBe(403);
    await reorganize(root.pid);
    expect(await list()).toHaveLength(1);
    for (const route of routes) expect((await client.get(route)).status()).toBe(200);
    await transfer(other.pid, alternative.pid);
    expect(await list()).toEqual([]);
    expect((await submit()).status()).toBe(403);
    for (const route of routes) {
      const denied = await client.get(route);
      expect(denied.status()).toBe(403);
      expect((await denied.json()).data).toBeFalsy();
    }
    // The first assignment stays outside the subtree while the second grants access.
    const secondary = await create('org_employee', {
      org_emp_code: folder + 's',
      org_emp_name: 'Report reader secondary',
      org_emp_dept_id: dept.pid,
      org_emp_position_id: position.pid,
      org_emp_status: 'active',
      org_emp_type: 'human',
      org_emp_member_id: reader.memberPid,
      org_emp_user_id: reader.userPid,
    });
    expect(secondary.pid).not.toBe(employee.pid);
    expect((await list())[0].place).toMatchObject({ print: true, share: false });
    await reader.page.goto('/report-designer');
    await reader.page.getByLabel(/业务目录|Folder/, { exact: true }).selectOption(folder);
    const card = reader.page.getByTestId('portal-' + pid);
    await expect(card).toBeVisible({ timeout: 25000 });
    await card.screenshot({ path: test.info().outputPath('secondary.png') });
    for (const route of routes) expect((await client.get(route)).status()).toBe(200);
    const moveSecondary = await request.put('/api/dynamic/org_employee/' + secondary.pid, {
      data: { org_emp_dept_id: other.pid, org_emp_position_id: alternative.pid },
    });
    expect(String((await moveSecondary.json()).code)).toMatch(/^(0|200)$/);
    expect(await list()).toEqual([]);
    expect((await submit()).status()).toBe(403);
    for (const route of routes) expect((await client.get(route)).status()).toBe(403);
    await reader.page.reload();
    const folders = reader.page.getByLabel(/业务目录|Folder/, { exact: true });
    await expect(folders).toBeVisible({ timeout: 25000 });
    await expect(folders.locator('option').filter({ hasText: folder })).toHaveCount(0);
    await expect(card).toHaveCount(0);
    await transfer(dept.pid, position.pid);
    expect((await list())[0].place).toMatchObject({ print: true, share: false });
    expect((await (await submit()).json()).data.state).toBe('SUCCEEDED');
    await post(request, adminApi, { ...policy, revision: 2 });
    expect(await list()).toEqual([]);
  } finally {
    await reader.context.close();
  }
});

test('RV01 request review in designer, require a separate authorized reviewer, stamp approved exports and review rollback', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(190000);
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const api = '/api/report-reviews/' + pid,
    pub = '/api/report-publications/' + pid;
  const grants = ['model.e2et_order.read', 'e2et.order.read'];
  const peer = await actor(page, browser, [...grants, 'report.publication.review']);
  const designer = await actor(page, browser, grants);
  try {
    const other = peer.page.request;
    await page.goto('/report-designer/' + pid);
    const panel = page.getByTestId('publication'),
      review = panel.getByTestId('review');
    await panel.locator('summary').first().click({ timeout: 35000 });
    await panel.getByRole('textbox').fill('*');
    await review.locator('summary').first().click();
    await review.getByLabel(/复核说明|Review note/).fill('核对月末余额');
    await review.getByRole('button', { name: /送审发布|Request approval/ }).click();
    await expect(review.getByRole('button', { name: /取消送审|Cancel request/ })).toBeVisible();
    await review.screenshot({ path: test.info().outputPath('review.png') });
    const overview = async (suffix = '') => (await (await request.get(api + suffix)).json()).data;
    const first = (await overview()).reviews[0];
    expect(first).toMatchObject({ mine: true, state: 'PENDING' });
    expect((await request.post(api, { data: { action: 'APPROVE', id: first.id } })).status()).toBe(
      403,
    );
    expect(
      (
        await request.post(pub, {
          data: { action: 'PUBLISH', expected: 0, revision: 1, role: '*' },
        })
      ).status(),
    ).toBe(409);
    const openReview = async (p: Page) => {
      await p.goto('/report-designer/' + pid);
      const publication = p.getByTestId('publication');
      await publication.locator('summary').first().click({ timeout: 35000 });
      const view = publication.getByTestId('review');
      await view.locator('summary').first().click();
      return view;
    };
    expect(designer.permissions).not.toContain('report.publication.review');
    const restricted = await openReview(designer.page);
    await expect(restricted.getByRole('status')).toContainText(
      /发布复核权限|publication review permission/,
    );
    await expect(
      restricted.getByRole('button', {
        name: /批准并发布|驳回变更|Approve and publish|Reject change/,
      }),
    ).toHaveCount(0);
    for (const action of ['APPROVE', 'REJECT', 'CANCEL']) {
      const denied = await designer.page.request.post(api, {
        data: { action, id: first.id, note: '核对' },
      });
      expect(denied.status()).toBe(403);
    }
    expect((await overview()).reviews[0]).toMatchObject({ id: first.id, state: 'PENDING' });
    const decision = await openReview(peer.page);
    await decision.getByLabel(/复核说明|Review note/).fill('同意');
    await expect(decision.getByTestId('change-sections')).toContainText(/数据集|Datasets/);
    await expect(decision.getByText(/新增 \/datasets|Added \/datasets/)).not.toBeVisible();
    await decision.screenshot({ path: test.info().outputPath('decision.png') });
    const approved = peer.page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'POST',
    );
    await decision.getByRole('button', { name: /批准并发布|Approve and publish/ }).click();
    expect((await approved).status()).toBe(200);
    expect((await overview()).reviews[0]).toMatchObject({
      id: first.id,
      state: 'APPROVED',
      author: expect.stringMatching(/\D/),
      reviewer: expect.stringMatching(/\D/),
      decision: '同意',
    });
    expect((await other.post(api, { data: { action: 'APPROVE', id: first.id } })).status()).toBe(
      409,
    );
    const result = await request.post('/api/report-runs', {
      headers: { 'Idempotency-Key': id() },
      data: {
        pid,
        revision: 1,
        publication: 1,
        parameters: {},
        options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
      },
    });
    const run = (await result.json()).data;
    expect(run.state).toBe('SUCCEEDED');
    const { execFileSync } = await import('node:child_process');
    for (const format of ['pdf', 'xlsx']) {
      const file = await request.post(
        '/api/report-runs/' + run.runId + '/exports?format=' + format,
        { headers: { 'Idempotency-Key': id() } },
      );
      const job = (await file.json()).data.jobId;
      await expect
        .poll(
          async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state,
          { timeout: 20000 },
        )
        .toBe('SUCCEEDED');
      const bytes = await (await request.get('/api/report-artifacts/' + job + '/content')).body();
      if (format === 'pdf') {
        const text = execFileSync('pdftotext', ['-raw', '-', '-'], {
          input: bytes,
          encoding: 'utf8',
        }).replace(/\s/g, '');
        expect(text).toContain('AuraBootM');
        expect(text).toContain(job.slice(0, 8));
      } else {
        const { writeFileSync } = await import('node:fs');
        const path = test.info().outputPath('marked.xlsx');
        writeFileSync(path, bytes);
        expect(
          execFileSync('unzip', ['-p', path, 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' }),
        ).toContain(job.slice(0, 8));
      }
    }
    const ticket = await post(request, api, { action: 'PACKAGE', expected: 1 });
    const propose = { action: 'REQUEST', expected: 1, revision: 1, role: '*', note: '更新标题' };
    expect((await request.post(api, { data: { ...propose, id: ticket } })).status()).toBe(409);
    const stale = await post(request, api, propose);
    expect(
      (
        await request.put('/api/report-definitions/' + pid, {
          data: { revision: 1, title: '复核版', dsl: { ...doc, title: '复核版' } },
        })
      ).ok(),
    ).toBeTruthy();
    expect((await other.post(api, { data: { action: 'APPROVE', id: stale } })).status()).toBe(412);
    await post(other, api, { action: 'REJECT', id: stale, note: '草稿已更改' });
    const second = await post(request, api, { ...propose, revision: 2 });
    await post(other, api, { action: 'APPROVE', id: second });
    expect((await overview('?from=1&to=2')).changes).toContainEqual({
      path: '/title',
      kind: 'CHANGE',
    });
    const rollback = await post(request, api, { ...propose, expected: 2, restore: 1 });
    await post(other, api, { action: 'APPROVE', id: rollback });
    const reader = async () =>
      (await (await other.get('/api/report-library?pid=' + pid)).json()).data;
    expect((await reader())[0]).toMatchObject({ revision: 1, generation: 3, title: doc.title });
    await post(request, pub, { action: 'WITHDRAW', expected: 3 });
    expect(await reader()).toEqual([]);
  } finally {
    await designer.context.close();
    await peer.context.close();
  }
});

test('RV02 transfer a release across environments, review it and enforce the target audience', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(200000);
  const env = id();
  await post(request, '/api/admin/environments', {
    code: env,
    name: 'Report ' + env,
    isDefault: false,
    sortOrder: 0,
  });
  const { doc, childPid, key } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const release = '/api/report-publications/' + pid;
  const api = '/api/report-reviews/' + pid;
  const library = '/api/report-library?pid=' + pid;
  const target = { 'X-Environment': env };
  const peer = await actor(page, browser, [
    'model.e2et_order.read',
    'e2et.order.read',
    'report.publication.review',
  ]);
  const outsider = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read'],
    'all',
    false,
  );
  const list = async (client: APIRequestContext, inTarget = true) => {
    const response = await client.get(library, { headers: inTarget ? target : {} });
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
  const open = async (p: Page, selected = pid) => {
    await p.goto('/report-designer/' + selected);
    const panel = p.getByTestId('publication');
    await panel.locator('summary').first().click({ timeout: 35000 });
    const review = panel.getByTestId('review');
    await review.locator('summary').first().click();
    await expect(review.getByLabel(/复核说明|Review note/)).toBeEnabled();
    return { panel, review };
  };
  try {
    await post(request, release, { action: 'PUBLISH', revision: 1, expected: 0, role: '*' });
    expect(await list(outsider.page.request, false)).toHaveLength(1);
    expect(await list(outsider.page.request)).toEqual([]);
    const downstream = async (live: boolean) => {
      const child = (await open(page, childPid)).review;
      const impact = child.getByTestId('review-impact');
      await impact.locator('summary').click();
      const link = impact.locator('a[href="/report-designer/' + pid + '"]');
      const stage = impact.getByLabel(/引用版本|Reference stage/);
      await stage.selectOption('draft');
      await expect(link).toHaveCount(1);
      await stage.selectOption('published');
      await expect(link).toHaveCount(live ? 1 : 0);
      if (live) {
        await expect(impact).toContainText(/子报表引用|Subreport/);
        await impact.screenshot({ path: test.info().outputPath('downstream.png') });
      }
    };
    await downstream(true);
    const source = await open(page);
    await source.review.getByText(/跨环境交接|Environment transfer/, { exact: true }).click();
    await source.review.getByRole('button', { name: /生成交接码|Issue transfer code/ }).click();
    const code = await source.review.locator('code').innerText({ timeout: 15000 });
    expect(code).toMatch(/^[a-f0-9-]{36}$/);
    const proposal = {
      action: 'REQUEST',
      expected: 0,
      revision: 1,
      role: peer.roleCode,
      note: 'Target release',
      id: code,
    };
    expect((await request.post(api, { data: { ...proposal, expected: 1 } })).status()).toBe(409);
    const query = (
      await (await request.get('/api/meta/named-queries/by-code/' + key + 'orders')).json()
    ).data;
    const changeStatus = async (status: string) => {
      const response = await request.put('/api/meta/named-queries/' + query.pid + '/status', {
        data: { status },
      });
      expect(String((await response.json()).code)).toMatch(/^(0|200)$/);
    };
    await page.setExtraHTTPHeaders(target);
    await downstream(false);
    const destination = await open(page);
    await expect(
      destination.panel.getByRole('button', { name: /发布当前版本|Publish revision/ }),
    ).toBeVisible();
    await destination.panel.getByLabel(/可读角色编码|Reader role code/).fill(peer.roleCode);
    await destination.review.getByText(/跨环境交接|Environment transfer/, { exact: true }).click();
    await destination.review.getByPlaceholder(/源环境交接码|Source transfer code/).fill(code);
    await destination.review.getByLabel(/复核说明|Review note/).fill(proposal.note);
    await changeStatus('deprecated');
    try {
      const attempted = page.waitForResponse(
        (r) => r.url().endsWith(api) && r.request().method() === 'POST',
      );
      await destination.review.getByRole('button', { name: /送审发布|Request approval/ }).click();
      const unavailable = await attempted;
      expect(unavailable.status(), await unavailable.text()).toBe(409);
      expect(await unavailable.text()).toContain('PROMOTION_DEPENDENCY');
      await expect(destination.review.getByRole('alert')).toContainText(
        /目标环境缺少可用的数据依赖|dependency is unavailable/,
      );
      await expect(
        destination.review.getByPlaceholder(/源环境交接码|Source transfer code/),
      ).toHaveValue(code);
      expect((await (await request.get(api, { headers: target })).json()).data.reviews).toEqual([]);
    } finally {
      await changeStatus('published');
    }
    const sent = page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'POST',
    );
    await destination.review.getByRole('button', { name: /送审发布|Request approval/ }).click();
    const submitted = await sent;
    expect(submitted.status(), await submitted.text()).toBe(200);
    const pending = (await submitted.json()).data;
    expect(await list(peer.page.request)).toEqual([]);
    expect((await (await request.get(api)).json()).data.reviews).toEqual([]);
    await peer.page.setExtraHTTPHeaders(target);
    const decision = (await open(peer.page)).review;
    await expect(
      decision.getByRole('button', { name: /批准并发布|Approve and publish/ }),
    ).toBeEnabled();
    await expect(decision.getByText(/跨环境送审|Environment transfer request/)).toBeVisible();
    await decision.screenshot({ path: test.info().outputPath('target-review.png') });
    const approved = peer.page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'POST',
    );
    await decision.getByRole('button', { name: /批准并发布|Approve and publish/ }).click();
    expect((await approved).status()).toBe(200);
    expect((await list(peer.page.request))[0]).toMatchObject({ generation: 1, revision: 1 });
    expect(await list(outsider.page.request)).toEqual([]);
    const targetReview = (await (await request.get(api, { headers: target })).json()).data
      .reviews[0];
    expect(targetReview).toMatchObject({
      id: pending,
      state: 'APPROVED',
      audience: peer.roleCode,
      origin: code,
    });
    const replay = await request.post(api, { headers: target, data: { ...proposal, expected: 1 } });
    expect(replay.status()).toBe(409);
    expect(await replay.text()).toContain('PROMOTION_INVALID');
    const next = await post(request, api, { action: 'PACKAGE', expected: 1 });
    const stale = await post(request, api + '?env=' + env, { ...proposal, expected: 1, id: next });
    await post(request, release, { action: 'WITHDRAW', expected: 1 });
    const blocked = await peer.page.request.post(api, {
      headers: target,
      data: { action: 'APPROVE', id: stale },
    });
    expect(blocked.status()).toBe(409);
    expect(await blocked.text()).toContain('PROMOTION_STALE');
    await post(request, api + '?env=' + env, { action: 'CANCEL', id: stale });
    expect(await list(outsider.page.request, false)).toEqual([]);
    expect(await list(peer.page.request)).toHaveLength(1);
    await downstream(true);
    await peer.page.goto('/reports/view/' + pid + '?jobs=1');
    await peer.page
      .getByRole('button', { name: /运行并封存|Run and seal/ })
      .click({ timeout: 30000 });
    await expect(peer.page.getByTestId('sealed-preview')).toBeVisible({ timeout: 30000 });
    await post(request, release + '?env=' + env, { action: 'WITHDRAW', expected: 1 });
    await downstream(false);
    expect(await list(peer.page.request)).toEqual([]);
  } finally {
    await page.setExtraHTTPHeaders({});
    await outsider.context.close();
    await peer.context.close();
  }
});

test('AC01 configure and reopen advanced charts, exercise linked marks, geographic drill and SVG export', async ({
  request,
  page,
}) => {
  const doc = load('charts.block'),
    code = id(),
    x = 'e2et_order_amount';
  for (const [region, amount] of [
    ['East', 40],
    ['West', 10],
    ['North', 65],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: 'Zone' + region,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  doc.datasets[0].filters[0].value.value = code;
  doc.panel.rules = [];
  const marks = [
    'scatter',
    'bubble',
    'radar',
    'funnel',
    'waterfall',
    'heatmap',
    'gauge',
    'region',
    'track',
    'flow',
    'region',
  ];
  // Three contiguous, equally wide regions straddle the antimeridian.
  const edges = [177, 179, -179, -177];
  const map = ['East', 'West', 'North'].map((key, i) => ({
    key,
    rings: [
      [
        [edges[i], 0],
        [edges[i + 1], 0],
        [edges[i + 1], 1],
        [edges[i], 1],
        [edges[i], 0],
      ],
    ],
  }));
  const axes = [
    { x },
    { x, size: x },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { x, y: x, order: x },
    { x, y: x, toX: x, toY: x },
    { x, y: x },
  ];
  doc.charts = marks.map((mark, i) => ({
    ...doc.charts[0],
    id: 'advanced' + i,
    title: 'Chart ' + i,
    mark,
    channels: axes[i],
    regions: i === 7 ? map : undefined,
    goal: i === 6 ? 120 : undefined,
  }));
  const { pid } = await save(request, code, doc);
  await page.goto('/report-designer/' + pid);
  const setup = page.getByTestId('chart-designer');
  await setup.locator('summary').first().click({ timeout: 30000 });
  const types = [
    /散点图|Scatter/,
    /气泡图|Bubble/,
    /雷达图|Radar/,
    /漏斗图|Funnel/,
    /瀑布图|Waterfall/,
    /热力图|Heat map/,
    /仪表图|Gauge/,
    /区域地图|Regions/,
    /轨迹图|Route/,
    /流向图|Flow/,
  ];
  for (const [index, name] of types.entries()) {
    await setup.getByRole('button', { name }).click();
    await expect(setup.getByTestId('native-plot')).toHaveAttribute('data-shape', marks[index]);
  }
  await setup.getByRole('button', { name: types[7] }).click();
  await setup.locator('input[type=file]').setInputFiles({
    name: 'regions.geojson',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        type: 'FeatureCollection',
        features: map.map((m) => ({
          type: 'Feature',
          properties: { name: m.key },
          geometry: { type: 'Polygon', coordinates: m.rings },
        })),
      }),
    ),
  });
  await expect(setup.getByText(/移除边界|Remove boundaries/)).toBeVisible();
  await setup.getByRole('button', { name: types[0] }).click();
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
    charts = board.getByTestId('native-chart');
  await expect(charts).toHaveCount(marks.length, { timeout: 20000 });
  for (const [i, name] of marks.entries()) {
    const tile = charts.nth(i),
      svg = tile.getByTestId('native-plot');
    await expect(svg).toHaveAttribute('data-shape', name);
    await expect(tile.locator('[data-mark]')).toHaveCount(3);
    await tile.scrollIntoViewIfNeeded();
    await tile.screenshot({ path: test.info().outputPath('plot-' + i + '.png') });
    const file = page.waitForEvent('download');
    await tile.getByRole('button', { name: /导出图形 SVG|Export SVG/ }).click();
    const bytes = readFileSync(await (await file).path(), 'utf8');
    expect(bytes).toContain('data-shape="' + name + '"');
    expect(bytes).not.toMatch(/NaN|Infinity/);
    if (i === 7) {
      const polygons = await tile.locator('[data-mark] path').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, width } = (node as SVGPathElement).getBBox();
          return { x, width, d: node.getAttribute('d') };
        }),
      );
      expect(polygons.map((p) => p.x).sort((a, b) => a - b)).toEqual([60, 220, 380]);
      for (const polygon of polygons) {
        expect(polygon.width).toBe(160);
        expect(bytes).toContain('d="' + polygon.d + '"');
      }
    }
    const shape =
      ['scatter', 'bubble', 'radar', 'track', 'flow'].includes(name) || i === 10
        ? 'circle'
        : name === 'gauge'
          ? 'text'
          : name === 'region'
            ? 'path'
            : name === 'funnel'
              ? 'polygon'
              : 'rect';
    const mark = tile.locator('[data-mark]').first();
    if (name === 'gauge') await mark.click();
    else await mark.locator(shape).first().click();
    const linked = charts.nth(i === 0 ? 1 : 0).locator('[data-mark]');
    await expect(linked).toHaveCount(1);
    await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
    await expect(linked).toHaveCount(3);
  }
  const route = charts.nth(8);
  await expect(route.locator('[data-mark]').first()).toContainText('West');
  const area = charts.nth(7);
  await area.getByRole('button', { name: /下钻|Drill down/ }).click();
  await area.locator('[data-mark]').first().click();
  await expect(charts.first().locator('[data-mark]')).toHaveCount(1);
});
test('AC02 map routes and directed flows cross the dateline using a governed query', async ({
  request,
  page,
}) => {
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
});

test('AC03 import coded administrative levels, publish, drill and reconcile unmapped rows', async ({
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
});

test('AC04 configure a sparse heatmap, brush exact pairs, drill and export the visible tile', async ({
  page,
  request,
}) => {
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
});

test('SC01 arrange and group chart tiles, rotate, pause, refresh and reflow on a phone', async ({
  page,
  request,
}) => {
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
});
test('PV01 drag measures and dimensions, pivot totals, drill, save and reopen a private view', async ({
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
});

test('PV02 compare reordered dimensions and recompute distinct counts, weighted means and ratios after reopening', async ({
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
});

test('CL01 local work calendar, gated delivery and idempotent make-up leave the normal cursor intact', async ({
  request,
  page,
}) => {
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
});

test('PF01 reuse is opt-in, scoped, idempotent and invalidated on a directory change', async ({
  page,
  request,
}) => {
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
});

async function regionalChart(request: APIRequestContext) {
  const code = id(),
    doc = load('charts.block');
  async function order(region: string, team: string, amount: number) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: team,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  await order('East', 'Retail', 125);
  await order('East', 'Online', 200);
  await order('West', 'Stores', 285);
  await order('North', 'Online', 410);
  doc.datasets[0].filters[0].value.value = code;
  doc.panel.rules.push(
    {
      event: 'brush',
      source: 'regional',
      conditions: [],
      actions: [{ kind: 'disable', parameter: 'region' }],
    },
    {
      event: 'drill',
      source: 'regional',
      conditions: [],
      actions: [{ kind: 'enable', parameter: 'region' }],
    },
  );
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  return { pid, order };
}
test.describe('Mobile reader', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('MB01 touch input, validation, landscape recovery and posting', async ({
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
  });
  test('MB02 tap marks, rotate and return to all levels', async ({ page, request }) => {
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
  });
});

test('EM01 embed via session, switch record, deny undeclared inputs and clear on logout', async ({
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
});

const industryCases = [
  ['finance', 'Rent', 'Payroll', 120, 80, 200, 'sum'],
  ['sales', 'East', 'West', 325, 285, 610, 'sum'],
  ['purchase', 'VendorA', 'VendorB', 190, 320, 255, 'avg'],
  ['inventory', 'Main', 'Transit', 142, 76, 218, 'sum'],
  ['people', 'Service', 'Support', 21, 36, 36, 'max'],
  ['project', 'Alpha', 'Beta', 48, 85, 48, 'min'],
] as const;
for (const [domain, a, b, x, y, total, op] of industryCases)
  test(
    'TM01 ' + domain + ' install, copy, compile, seal, compare outputs and uninstall',
    async ({ page, request }) => {
      const [dimension, metric] = {
        finance: ['account', 'movement'],
        sales: ['region', 'revenue'],
        purchase: ['supplier', 'order_amount'],
        inventory: ['warehouse', 'quantity'],
        people: ['department', 'overtime'],
        project: ['project', 'progress'],
      }[domain];
      const modelCode = await physicalSource(
        request,
        domain,
        { [dimension]: 'string', [metric]: 'decimal' },
        [
          { [dimension]: a, [metric]: x },
          { [dimension]: b, [metric]: y },
        ],
      );
      const document = block(
        { kind: 'model', modelCode },
        modelCode + '_' + dimension,
        modelCode + '_' + metric,
      );
      document.title = domain;
      document.datasets[0].fields[0].label = dimension;
      document.datasets[0].fields[1].label = metric;
      const { code, market, open } = await publishIndustry(page, request, id(), document);
      await market.getByTestId('industry-' + domain).click();
      await expect(market).toContainText(a);
      await market.getByRole('button', { name: /安装到个人模板|Install for me/ }).click();
      const copy = market.getByTestId('installed-' + domain);
      await copy.getByRole('button', { name: /创建可编辑副本|Create editable copy/ }).click();
      await command(page, /重新编译|Recompile/).click();
      await expect(page.getByTestId('report-plan')).toBeVisible();
      await command(page, /保存报表|Save report/).click();
      await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
      const pid = page.url().split('/').pop()!;
      const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
      expect(saved.datasets[0].source).toEqual({ kind: 'shared', code, version: 1 });
      expect(saved.measures[0].op).toBe(op);
      const { writeFileSync } = await import('node:fs');
      writeFileSync(test.info().outputPath(domain + '.json'), JSON.stringify(saved, null, 2));
      await page.reload();
      const run = await sealBlock(page);
      const shown = page.getByTestId('sealed-preview');
      for (const text of [a, b, String(total)]) await expect(shown).toContainText(text);
      await page.emulateMedia({ media: 'print' });
      await shown
        .getByTestId('paper-sheet')
        .screenshot({ path: test.info().outputPath('print.png'), timeout: 8000 });
      await page.emulateMedia({ media: 'screen' });
      for (const format of ['pdf', 'xlsx']) {
        const res = await request.post(
          '/api/report-runs/' + run.runId + '/exports?format=' + format,
          { headers: { 'Idempotency-Key': id() } },
        );
        const job = (await res.json()).data.jobId;
        await expect
          .poll(
            async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state,
            { timeout: 30000 },
          )
          .toBe('SUCCEEDED');
        const artifact = await request.get('/api/report-artifacts/' + job + '/content');
        expect(artifact.status()).toBe(200);
        const bytes = await artifact.body();
        const path = test.info().outputPath(domain + '.' + format);
        writeFileSync(path, bytes);
        if (format === 'pdf') {
          const { execFileSync } = await import('node:child_process');
          const text = execFileSync('pdftotext', ['-layout', path, '-'], {
            encoding: 'utf8',
            timeout: 15000,
          });
          expect(text.split('\f').length - 1).toBe(run.pages);
          for (const term of [a, b, String(total)]) expect(text).toContain(term);
        } else {
          const XLSX = await import('xlsx');
          const book = XLSX.read(bytes, { type: 'buffer' });
          expect(book.SheetNames.length).toBe(run.pages);
          const values = book.SheetNames.flatMap((n) =>
            Object.values(book.Sheets[n]).map((c) => c.v),
          );
          expect(values).toContain(total);
        }
      }
      await open();
      await copy.getByRole('button', { name: /卸载模板|Uninstall template/ }).click();
      await expect(copy).toHaveCount(0);
      expect((await request.get('/api/report-definitions/' + pid)).ok()).toBeTruthy();
    },
  );

async function industryData(page: Page, request: APIRequestContext, facts: [string, number][]) {
  const code = id();
  for (const [name, amount] of facts)
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: name,
      e2et_order_amount: amount,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
    });
  const document = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  document.datasets[0].fields.push({
    id: 'e2et_order_title',
    label: 'Key',
    type: 'string',
    nullable: false,
  });
  document.datasets[0].filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  return publishIndustry(page, request, code, document);
}
async function publishIndustry(
  page: Page,
  request: APIRequestContext,
  code: string,
  document: ReturnType<typeof block>,
  summaries: object[] = [],
) {
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'PUBLISH',
    recipe: { document, joins: [], summaries },
  });
  const open = async () => {
    await page.goto('/report-designer');
    await command(page, /导入报表模板|Import report template/).click({ timeout: 30000 });
    await page.getByLabel(/报表编码|Report code/).fill(id());
    await command(page, /引用共享数据集|Use shared dataset/).click();
    await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
    await command(page, /行业模板市场|Industry templates/).click();
  };
  await open();
  const market = page.getByTestId('industry-market');
  return { code, market, open };
}

test('AI01 match sheet headers, reject unknown fields, confirm a trial and trace an outlier', async ({
  page,
  request,
}) => {
  const { market, code } = await industryData(page, request, [
    ['High', 115],
    ['East', 1],
    ['North', 1],
    ['West', 2],
    ['South', 3],
  ]);
  const guide = market.getByTestId('report-guide');
  const prompt = guide.getByLabel(/分析需求|Analysis request/);
  await prompt.fill('按 不存在的列 汇总 错误 图表');
  const suggest = guide.getByRole('button', { name: /生成建议并试算|Suggest and run trial/ });
  await suggest.click();
  await expect(guide.getByRole('alert')).toBeVisible();
  const xlsx = await import('xlsx'),
    book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(
    book,
    xlsx.utils.aoa_to_sheet([
      ['业务月报'],
      ['e2et_order_remark', 'e2et_order_amount'],
      ['fake', 999999],
    ]),
    'data',
  );
  await guide.getByLabel(/匹配 Excel 表头|Match Excel headers/).setInputFiles({
    name: 'trial.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx.write(book, { type: 'buffer', bookType: 'xlsx', compression: true }),
  });
  await expect(prompt).toHaveValue(/e2et_order_remark.*e2et_order_amount/);
  await suggest.click();
  const answer = guide.getByTestId('answer');
  await expect(answer).toContainText('High · 115');
  await guide.getByLabel(/问数|Ask/).fill('异常');
  await expect(answer).toContainText('High · 115');
  await expect(answer).not.toContainText('999999');
  await guide.getByLabel(/问数|Ask/).fill('原因');
  await expect(answer).toContainText(/证据不足|Insufficient/);
  await guide.getByRole('button', { name: /放弃建议|Discard suggestion/ }).click();
  await expect(guide.getByTestId('advice')).toHaveCount(0);
  await prompt.fill('按 e2et_order_remark 每笔均值 e2et_order_amount 表格');
  await suggest.click();
  await expect(guide.getByTestId('advice')).toContainText('SUM / COUNT(*)');
  await guide.getByLabel(/问数|Ask/).fill('合计');
  await expect(answer).toContainText('24.4');
  await guide.getByRole('button', { name: /确认使用草稿|Use this draft/ }).click();
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  const pid = page.url().split('/').pop()!;
  const saved = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
  expect(saved.datasets[0].source.code).toBe(code);
  expect(saved.measures.at(-1).kind).toBe('derived');
  await page.reload();
  await sealBlock(page);
  await expect(page.getByTestId('sealed-preview')).toContainText('24.4');
});

if (process.env.REPORT_BLUEPRINT_TEST === '1') {
  test('FE09 annual budget requires department and finance approvals before posting and sealing', async ({
    page,
    request,
    browser,
  }) => {
    const grants = [
      'model.e2et_order.read',
      'e2et.order.read',
      'e2et.order.manage',
      'model.e2et_order.create',
      'bpm.process.execute',
    ];
    const owner = await actor(page, browser, [...grants, 'report.fill.submit'], 'all', false);
    const lead = await actor(page, browser, [...grants, 'report.fill.review'], 'all', false);
    const finance = await actor(page, browser, [...grants, 'report.fill.review'], 'all', false);
    try {
      const code = id();
      const create = (model: string, data: object) =>
        post(request, '/api/dynamic/' + model + '/create', data);
      const dept = await create('org_department', {
        org_dept_code: code,
        org_dept_name: 'Operating unit',
      });
      const position = await create('org_position', {
        org_pos_code: code,
        org_pos_name: code,
        org_pos_level: '1',
        org_pos_dept_id: dept.pid,
      });
      await create('org_employee', {
        org_emp_code: code,
        org_emp_name: 'Budget owner',
        org_emp_dept_id: dept.pid,
        org_emp_position_id: position.pid,
        org_emp_status: 'active',
        org_emp_type: 'human',
        org_emp_member_id: owner.memberPid,
        org_emp_user_id: owner.userPid,
      });
      const processKey = code + '_budget',
        root = '/api/bpm/process-definitions';
      const bpmnContent =
        '<?xml version="1.0" encoding="UTF-8"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:smart="http://smartengine.org/schema/process" targetNamespace="http://auraboot.com/bpm" id="def_' +
        code +
        '"><process id="' +
        processKey +
        '" name="Annual review" isExecutable="true"><startEvent id="start"/>' +
        '<userTask id="department" name="Department review" smart:assigneeType="user" smart:assigneeId="' +
        lead.userPid +
        '"/>' +
        '<userTask id="finance" name="Finance review" smart:assigneeType="user" smart:assigneeId="' +
        finance.userPid +
        '"/>' +
        '<endEvent id="end"/><sequenceFlow id="submit" sourceRef="start" targetRef="department"/><sequenceFlow id="forward" sourceRef="department" targetRef="finance"/><sequenceFlow id="confirm" sourceRef="finance" targetRef="end"/></process></definitions>';
      const flow = await post(request, root, { processKey, processName: code, bpmnContent });
      await post(request, root + '/' + flow.pid + '/deploy', {});
      const doc = orderEntry(code, true);
      doc.fill.workflowKey = processKey;
      const { pid } = await save(request, code, doc);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      const send = (action: string, expected: number, key?: string) => ({
        pid,
        revision: 1,
        generation: 1,
        period: '2027',
        requestId: randomUUID(),
        action,
        expected,
        id: key,
      });
      await post(request, entryApi, {
        ...send('DISPATCH', 0),
        dispatch: {
          employees: [code],
          due: '2027-06-30',
          dataset: 'main',
          field: 'e2et_order_amount',
        },
      });
      const client = owner.page.request;
      const submitted = await post(client, entryApi, {
        ...send('SUBMIT', 0),
        rows: {
          main: [{ key: 'row', values: { e2et_order_remark: code, e2et_order_amount: 81.25 } }],
        },
      });
      const key = submitted.current.id;
      async function open(p: Page) {
        await p.goto('/reports/view/' + pid);
        const panel = p.getByTestId('report-entry');
        await panel.getByLabel(/按年填报|Annual entry/).check({ timeout: 25000 });
        await panel.getByLabel(/填报期间|Entry period/).fill('2027');
        await panel.getByRole('button', { name: /打开填报|Open entry/ }).click();
        await panel
          .locator('nav button')
          .filter({ hasText: /待复核|Pending/ })
          .click();
        await expect(panel).toContainText(/待你审批|Assigned to you/);
        return panel;
      }
      const first = await open(lead.page);
      await first.getByLabel(/审批意见|Review comment/).fill('Department accepted');
      const sent = lead.page.waitForRequest(
        (r) =>
          r.url().endsWith(entryApi) &&
          r.method() === 'POST' &&
          r.postDataJSON().action === 'APPROVE',
      );
      await first.getByRole('button', { name: /复核通过|Approve/ }).click();
      await expect(first.getByRole('status')).toContainText('v2');
      await expect(first.getByRole('button', { name: /复核通过|Approve/ })).toBeDisabled();
      const accepted = (await sent).postDataJSON();
      const replay = await post(lead.page.request, entryApi, accepted);
      expect(replay.current).toMatchObject({ state: 'PENDING', revision: 2 });
      expect(replay.history.filter((h: { action: string }) => h.action === 'APPROVE')).toHaveLength(
        1,
      );
      expect(
        (
          await lead.page.request.post(entryApi, { data: { ...accepted, comment: 'altered' } })
        ).status(),
      ).toBe(409);
      const pending = await post(client, entryApi, send('OPEN', 2, key));
      expect(pending.current.state).toBe('PENDING');
      expect(pending.workflowInstance).toBe(submitted.workflowInstance);
      expect((await client.post(entryApi, { data: send('POST', 2, key) })).status()).toBe(409);
      expect((await request.post(entryApi, { data: send('SEAL', 1) })).status()).toBe(409);
      const final = await open(finance.page);
      await expect(final).toContainText('Department accepted');
      await expect(final.getByTestId('entry-approvals')).toContainText('1');
      await final.screenshot({ path: test.info().outputPath('finance.png') });
      await final.getByRole('button', { name: /复核通过|Approve/ }).click();
      await expect(final.getByRole('status')).toContainText(/待入账|Approved/);
      const done = await post(client, entryApi, send('POST', 3, key));
      expect(done.history.filter((h: { action: string }) => h.action === 'APPROVE')).toHaveLength(
        2,
      );
      const seal = await post(request, entryApi, send('SEAL', 1));
      expect(seal.budget.sealed).toBe(true);
      expect(seal.budget.totals[0].amount).toBe('81.25');
    } finally {
      await owner.context.close();
      await lead.context.close();
      await finance.context.close();
    }
  });
  test('FE06 bind an assigned workflow, return, resubmit and post only after approval', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(120000);
    const reviewer = await actor(
      page,
      browser,
      [
        'model.e2et_order.read',
        'e2et.order.read',
        'e2et.order.manage',
        'model.e2et_order.create',
        'report.fill.review',
        'bpm.process.execute',
      ],
      'all',
      false,
    );
    try {
      const code = id(),
        processKey = code + '_review',
        processName = '项目预算审批 · ' + new Date().toISOString().slice(5, 19).replace('T', ' '),
        root = '/api/bpm/process-definitions';
      const bpmnContent =
        '<?xml version="1.0" encoding="UTF-8"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:smart="http://smartengine.org/schema/process" targetNamespace="http://auraboot.com/bpm" id="def_' +
        code +
        '"><process id="' +
        processKey +
        '" name="Report review" isExecutable="true"><startEvent id="start"/><userTask id="approval" name="Review report draft" smart:assigneeType="user" smart:assigneeId="' +
        reviewer.userPid +
        '"/><endEvent id="end"/><sequenceFlow id="submit" sourceRef="start" targetRef="approval"/><sequenceFlow id="confirm" sourceRef="approval" targetRef="end"/></process></definitions>';

      const process = await post(request, root, { processKey, processName, bpmnContent });
      await post(request, root + '/' + process.pid + '/deploy', {});
      const { pid } = await save(request, code, budgetEntry(code, true));
      await page.goto('/report-designer/' + pid);
      const form = page.getByTestId('entry-designer');
      await form.locator('summary').click({ timeout: 25000 });
      await form.getByRole('button', { name: /加载已部署流程|Load deployed workflows/ }).click();
      await form.getByLabel(/审批流程|Approval workflow/).selectOption({ label: processName });
      await form.screenshot({ path: test.info().outputPath('workflow-bound.png') });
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
      const send = (action: string, expected: number, entry?: string) => ({
        pid,
        revision: 2,
        generation: 1,
        period: '2026-10',
        action,
        expected,
        id: entry,
        requestId: randomUUID(),
        rows: {
          main: [
            {
              key: 'east',
              values: { e2et_order_remark: '华东', e2et_order_amount: 120 + expected },
            },
          ],
        },
      });
      const first = send('SUBMIT', 0);
      const submission = await post(request, entryApi, first),
        key = submission.current.id;
      expect(submission.workflowInstance).toBeTruthy();
      expect((await post(request, entryApi, first)).workflowInstance).toBe(
        submission.workflowInstance,
      );
      const client = reviewer.page.request;
      const todo = async (instance: string) => {
        const tasks = (await (await client.get('/api/bpm/tasks/todo')).json()).data;
        const task = tasks.find(
          (x: { processInstanceId: string }) => x.processInstanceId === instance,
        );
        expect(task?.taskId).toBeTruthy();
        return task.taskId as string;
      };
      const original = await todo(submission.workflowInstance);
      const unrelated = await actor(
        page,
        browser,
        [
          'model.e2et_order.read',
          'e2et.order.read',
          'e2et.order.manage',
          'model.e2et_order.create',
          'report.fill.review',
          'bpm.process.execute',
        ],
        'all',
        false,
      );
      try {
        const forged = await unrelated.page.request.post(entryApi, {
          data: { ...send('APPROVE', 1, key), taskId: original },
        });
        expect([403, 409]).toContain(forged.status());
        expect(await todo(submission.workflowInstance)).toBe(original);
      } finally {
        await unrelated.context.close();
      }
      expect((await client.post(entryApi, { data: send('APPROVE', 1, key) })).status()).toBe(403);
      const entry = reviewer.page.getByTestId('report-entry');
      const open = async () => {
        await reviewer.page.goto('/reports/view/' + pid);
        await entry.getByLabel(/填报期间|Entry period/).fill('2026-10', { timeout: 20000 });
        await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
        await entry
          .locator('nav button')
          .filter({ hasText: /待复核|Pending/ })
          .click();
        await expect(entry).toContainText(/待你审批|Assigned to you/);
      };
      await open();
      const reject = entry.getByRole('button', { name: /^驳回$|^Reject$/ });
      await expect(reject).toBeDisabled();
      await entry.getByLabel(/审批意见|Review comment/).fill('请更正预算');
      await reject.click();
      await expect(entry.getByRole('status')).toContainText(/已驳回|Rejected/);
      expect((await post(request, entryApi, send('OPEN', 2, key))).reviewComment).toBe(
        '请更正预算',
      );
      expect((await request.post(entryApi, { data: send('POST', 2, key) })).ok()).toBeFalsy();
      const second = await post(request, entryApi, send('SUBMIT', 2, key));
      expect(second.workflowInstance).not.toBe(submission.workflowInstance);
      const stale = await client.post(entryApi, {
        data: { ...send('APPROVE', 3, key), taskId: original },
      });
      expect([403, 409]).toContain(stale.status());
      expect((await post(request, entryApi, send('WITHDRAW', 3, key))).current.state).toBe('DRAFT');
      const third = await post(request, entryApi, send('SUBMIT', 4, key));
      expect(third.workflowInstance).not.toBe(second.workflowInstance);
      await todo(third.workflowInstance);
      await open();
      await entry
        .getByLabel(/审批意见|Review comment/)
        .fill('预算调整已核对，同意按申请金额执行。');
      await entry.screenshot({ path: test.info().outputPath('entry-workflow.png') });
      await entry.getByRole('button', { name: /复核通过|Approve/ }).click();
      await expect(entry.getByRole('status')).toContainText(/待入账|Approved/);
      const result = await post(request, entryApi, send('POST', 6, key));
      expect(result.current.state).toBe('POSTED');
      expect(result.history.map((h: { action: string }) => h.action)).toEqual([
        'POST',
        'APPROVE',
        'SUBMIT',
        'WITHDRAW',
        'SUBMIT',
        'REJECT',
        'SUBMIT',
      ]);
      expect(
        (await post(request, preview(pid), {})).instances.map((x: { value: string }) => x.value),
      ).toEqual(['华东']);
      const period = '2026-11';
      const outside = await post(request, entryApi, { ...send('SUBMIT', 0), period });
      expect(outside.workflowPhase).toBe('RUNNING');
      const externalId = outside.current.id;
      const recover = {
        pid,
        revision: 2,
        generation: 1,
        period,
        action: 'RECOVER',
        expected: 1,
        id: externalId,
        requestId: randomUUID(),
      };
      expect((await request.post(entryApi, { data: recover })).status()).toBe(409);
      await post(client, '/api/bpm/tasks/' + (await todo(outside.workflowInstance)) + '/approve', {
        comment: 'External decision',
        variables: {},
      });
      expect(
        (
          await request.post(entryApi, { data: { ...send('POST', 1, externalId), period } })
        ).status(),
      ).toBe(409);
      expect((await client.post(entryApi, { data: recover })).status()).toBe(403);
      expect(
        (await request.post(entryApi, { data: { ...recover, rows: outside.rows } })).status(),
      ).toBe(422);
      expect((await request.post(entryApi, { data: { ...recover, expected: 0 } })).status()).toBe(
        409,
      );
      await page.goto('/reports/view/' + pid);
      const reader = page.getByTestId('report-entry');
      await reader.getByLabel(/填报期间|Entry period/).fill(period, { timeout: 25000 });
      await reader.getByRole('button', { name: /打开填报|Open entry/ }).click();
      await expect(reader.getByText(/流程已在填报外结束|workflow ended externally/)).toBeVisible();
      await reader.screenshot({ path: test.info().outputPath('recovery.png') });
      const sent = page.waitForRequest(
        (r) =>
          r.url().endsWith(entryApi) &&
          r.method() === 'POST' &&
          r.postDataJSON().action === 'RECOVER',
      );
      await reader.getByRole('button', { name: /恢复草稿|Recover draft/ }).click();
      await expect(reader.getByRole('status')).toContainText(/草稿|Draft/);
      const replay = await post(request, entryApi, (await sent).postDataJSON());
      expect(replay.current).toMatchObject({ state: 'DRAFT', revision: 2 });
      expect(replay.rows).toEqual(outside.rows);
      expect(replay.workflowInstance).toBeFalsy();
      expect(replay.history.map((h: { action: string }) => h.action)).toEqual([
        'RECOVER',
        'SUBMIT',
      ]);
      const again = await post(request, entryApi, {
        ...send('SUBMIT', 2, externalId),
        period,
        rows: replay.rows,
      });
      expect(again.workflowInstance).not.toBe(outside.workflowInstance);
      await post(client, entryApi, {
        ...send('APPROVE', 3, externalId),
        period,
        taskId: await todo(again.workflowInstance),
      });
      expect(
        (await post(request, entryApi, { ...send('POST', 4, externalId), period })).current.state,
      ).toBe('POSTED');
      await post(request, root + '/' + process.pid + '/undeploy', {});
      expect((await request.delete(root + '/' + process.pid)).ok()).toBeTruthy();
    } finally {
      await reviewer.context.close();
    }
  });
  test('AP01 model, process, approval and report draft lifecycle on a BPM-enabled host', async ({
    page,
    request,
    browser,
  }) => {
    const app = page.getByTestId('report-app');
    const open = async () => {
      await page.goto('/report-designer');
      await app
        .getByRole('button', { name: /报表应用向导|Report application wizard/ })
        .click({ timeout: 30000 });
    };
    await open();
    await app.getByLabel(/应用名称|App name/).fill('费用核对');
    await app.getByLabel(/分组名称|Group label/).fill('成本中心');
    await app.getByLabel(/指标名称|Metric label/).fill('金额');
    await app.getByRole('button', { name: /预览依赖|Preview dependencies/ }).click();
    const code = (await app.getByTestId('application-code').textContent())!.trim();
    const step = app.getByTestId('app-step');
    const advance = async (path: string) => {
      const done = page.waitForResponse(
        (r) => new URL(r.url()).pathname.endsWith(path) && r.request().method() === 'POST',
        { timeout: 20000 },
      );
      await step.click();
      const response = await done;
      expect(response.ok(), (await response.text()).slice(0, 160)).toBeTruthy();
      const body = await response.json();
      expect(String(body.code), body.message).toBe('0');
      return body.data;
    };
    const model = await advance('/api/meta/models');
    expect(model.status).toBe('draft');
    const flow = await advance('/api/approval-access/templates/create');
    expect(flow.status).toBe('draft');
    page.once('dialog', (d) => d.dismiss());
    await step.click();
    await expect(step).toContainText(/发布业务模型|Publish business model/);
    page.once('dialog', (d) => d.accept());
    expect((await advance('/publish')).status).toBe('published');
    page.once('dialog', (d) => d.accept());
    expect((await advance('/deploy')).status).toBe('deployed');
    const draft = await advance('/api/report-definitions');
    expect(draft.code).toBe(code + '_report');
    const row = await post(request, '/api/dynamic/' + code + '/create', {
      [code + '_name']: 'Operations',
      [code + '_amount']: 725,
    });
    const trial = await post(request, preview(draft.pid), {});
    expect(trial.totals.total).toBe(725);
    const instance = await advance('/api/approval-access/templates/start');
    expect(instance.status).toBe('running');
    await advance('/approve');
    await expect(app.getByRole('status')).toContainText(/复核完成|Review completed/);
    const other = await actor(page, browser, [], 'all', false);
    try {
      const denied = await other.page.request.post('/api/approval-access/templates/create', {
        data: {
          processKey: code + '_review',
          processName: 'Forbidden',
          template: 'starter-review',
        },
      });
      expect(denied.status()).toBe(403);
      expect(
        (await other.page.request.post('/api/bpm/process-definitions', { data: {} })).ok(),
      ).toBeFalsy();
      expect((await other.page.request.get('/api/report-definitions/' + draft.pid)).status()).toBe(
        403,
      );
    } finally {
      await other.context.close();
    }
    await open();
    await expect(app.getByRole('status')).toContainText(/复核完成|Review completed/);
    await app.screenshot({ path: test.info().outputPath('reviewed.png') });
    const history = await (await request.get('/api/report-publications/' + draft.pid)).json();
    expect(history.data).toEqual([]);
    const disposable = await post(request, '/api/dynamic/' + code + '/create', {
      [code + '_name']: 'Temporary',
      [code + '_amount']: 1,
    });
    expect((await request.delete('/api/dynamic/' + code + '/' + disposable.pid)).ok()).toBeTruthy();
    page.once('dialog', (d) => d.accept());
    await app.getByRole('button', { name: /卸载应用|Uninstall app/ }).click();
    await expect(app.getByLabel(/应用名称|App name/)).toBeVisible({ timeout: 15000 });
    expect((await request.get('/api/report-definitions/' + draft.pid)).ok()).toBeFalsy();
    const modelAfter = await request.get('/api/meta/models/' + model.pid);
    expect((await modelAfter.json()).data.status).toBe('archived');
    const check = await request.post('/api/plugins/import/verify-reference-integrity');
    expect(check.ok()).toBeTruthy();
    expect(await check.json()).toMatchObject({ valid: true, danglingReferences: [] });
    if (process.env.REPORT_SNAPSHOT_TEST === '1') {
      const { Client } = await import('pg');
      const { PG_CONN } = await import('../../helpers/environments');
      expect(PG_CONN.host).toMatch(/^(localhost|127[.]0[.]0[.]1)$/);
      expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
      expect(code).toMatch(/^rpa_[0-9a-f]{12}$/);
      const db = new Client(PG_CONN);
      await db.connect();
      try {
        const commands = await db.query(
          "select code,status,is_current from ab_command_definition where model_code=$1 and extension->>'platformSeed'='dynamicWrite' order by code",
          [code],
        );
        expect(commands.rows).toEqual(
          ['create', 'delete'].map((operation) => ({
            code: 'dynamic.' + operation + '.' + code,
            status: 'archived',
            is_current: false,
          })),
        );
        const retained = await db.query(
          'select "' + code + '_amount" as amount from "' + code + '" where pid=$1',
          [row.pid],
        );
        expect(Number(retained.rows[0].amount)).toBe(725);
      } finally {
        await db.end();
      }
    }
    const removed = await (await request.get('/api/bpm/process-definitions/' + flow.pid)).json();
    expect(removed).toMatchObject({
      code: '1',
      message: 'Process definition not found: ' + flow.pid,
    });
  });
}

for (const [domain, , , , , , op] of industryCases) {
  test(
    'TM02 ' + domain + ' reconcile each printed page and worksheet with the published reader',
    async ({ page, request }) => {
      const values = [101, 203, 307, 409, 511, 623];
      const target = { sum: 2154, avg: 359, max: 623, min: 101 }[op];
      const rows = values.map((v, i): [string, number] => ['Unit' + (i + 1), v]);
      const { market, open } = await industryData(page, request, rows);
      await market.getByTestId('industry-' + domain).click();
      await market.getByRole('button', { name: /安装到个人模板|Install for me/ }).click();
      const preset = market.getByTestId('installed-' + domain);
      await preset.getByRole('button', { name: /创建可编辑副本|Create editable copy/ }).click();
      await command(page, /重新编译|Recompile/).click();
      await expect(page.getByTestId('report-plan')).toBeVisible();
      await command(page, /保存报表|Save report/).click();
      await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
      const original = page.url().split('/').pop()!;
      const dsl = (await (await request.get('/api/report-definitions/' + original)).json()).data
        .dsl;
      dsl.page.maxDataRows = 2;
      const { pid } = await save(request, id(), dsl);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      await page.goto('/reports/view/' + pid + '?jobs=1');
      const pending = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/api/report-runs'),
      );
      await page.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 25000 });
      const run = (await (await pending).json()).data;
      expect(run.pages).toBeGreaterThan(1);
      const shown = page.getByTestId('sealed-preview');
      const { writeFileSync } = await import('node:fs');
      const { execFileSync } = await import('node:child_process');
      const url = '/api/report-runs/' + run.runId;
      const getPdf = (bytes: Buffer, name: string) => {
        const path = test.info().outputPath(domain + name + '.pdf');
        writeFileSync(path, bytes);
        const pages = execFileSync('pdftotext', ['-raw', path, '-'], {
          encoding: 'utf8',
          timeout: 10000,
        }).split('\f');
        expect(pages.pop()?.trim()).toBe('');
        expect(pages.length).toBe(run.pages);
        return pages;
      };
      async function output(format: string) {
        const res = await request.post(url + '/exports?format=' + format, {
          headers: { 'Idempotency-Key': id() },
        });
        const job = (await res.json()).data.jobId;
        await expect
          .poll(
            async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state,
            { timeout: 30000 },
          )
          .toBe('SUCCEEDED');
        return (await request.get('/api/report-artifacts/' + job + '/content')).body();
      }
      const printLink = shown.getByRole('link', { name: /打印副本|print copy/ });
      await expect(printLink).toHaveAttribute('href', url + '/print');
      const print = getPdf(await (await request.get(url + '/print')).body(), '-print');
      const pdf = getPdf(await output('pdf'), '-export');
      const XLSX = await import('xlsx');
      const bytes = await output('xlsx');
      writeFileSync(test.info().outputPath(domain + '.xlsx'), bytes);
      const book = XLSX.read(bytes, { type: 'buffer' });
      expect(book.SheetNames.length).toBe(run.pages);
      const labels: string[] = [];
      const all: string[][] = [];
      for (let i = 0; i < run.pages; i++) {
        if (i) {
          const response = page.waitForResponse((r) => r.url().endsWith(url + '/pages/' + (i + 1)));
          await shown.getByRole('button', { name: /向后翻页|Forward/ }).click();
          expect((await response).ok()).toBeTruthy();
        }
        const payload = (await (await request.get(url + '/pages/' + (i + 1))).json()).data.pages[0];
        const cells = payload.lines.flatMap((l: { boxes: { raw: string }[] }) =>
          l.boxes.map((c) => c.raw),
        );
        const grid = dsl.layout.kind === 'cellGrid';
        expect(run.pages).toBe(grid ? 4 : 3);
        const expected = grid && i >= 2 ? rows.slice(i + 2, i + 3) : rows.slice(i * 2, i * 2 + 2);
        expect(cells.filter((k: string) => /^Unit[1-6]$/.test(k))).toEqual(
          expected.map(([k]) => k),
        );
        const sheet = shown.getByTestId('paper-sheet');
        for (const [label] of expected) await expect(sheet).toContainText(label);
        await expect(shown).toContainText(i + 1 + ' / ' + run.pages);
        await sheet.screenshot({ path: test.info().outputPath('page-' + (i + 1) + '.png') });
        const tab = book.Sheets[book.SheetNames[i]];
        const excel = Object.entries(tab)
          .filter(([key]) => !key.startsWith('!'))
          .map(([, c]) => c.v)
          .join(' ');
        // Compare table data only. The first page chart has labels for all groups.
        const web = await sheet.evaluate((el) => {
          const copy = el.cloneNode(true) as HTMLElement;
          copy.querySelectorAll('svg,[data-testid="block-art"]').forEach((n) => n.remove());
          return copy.textContent ?? '';
        });
        const surfaces = [web, print[i], pdf[i], excel].map((s) => s.replaceAll(',', ''));
        all.push(surfaces);
        writeFileSync(
          test.info().outputPath('page-' + (i + 1) + '.json'),
          JSON.stringify({ cells, surfaces }, null, 2),
        );
        expect(print[i].replace(/\s/g, '')).toContain('AuraBootM');
        for (const [label, value] of rows) {
          const present = cells.includes(label);
          if (present) labels.push(label);
          for (const text of surfaces) {
            expect(
              text.includes(label),
              label + ' page ' + (i + 1) + ' ' + text.slice(0, 140),
            ).toBe(present);
            if (present) expect(text).toContain(String(value));
          }
        }
      }
      expect(labels.sort()).toEqual(rows.map(([k]) => k));
      for (const surface of all[all.length - 1]) expect(surface).toContain(String(target));
      await open();
      await preset.getByRole('button', { name: /卸载模板|Uninstall template/ }).click();
      await expect(preset).toHaveCount(0);
    },
  );
}

test('PO05 resume the exact draft, submit and review through the portal and retire old links', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(130000);
  const { cmd, code } = await publishEntry(request, true);
  const reviewer = await actor(
    page,
    browser,
    [
      'model.e2et_order.read',
      'e2et.order.read',
      'e2et.order.manage',
      'model.e2et_order.create',
      'report.fill.review',
    ],
    'all',
    false,
  );
  const path = portalApi + '/entries?query=' + code + '&kind=';
  const list = async (client: APIRequestContext, kind: string) => {
    const res = await client.get(path + kind);
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()).data.items;
  };
  const inbox = async (view: Page, kind: string) => {
    await view.goto('/report-designer');
    const hub = view.getByTestId('report-task-center');
    await hub.locator('summary').click({ timeout: 30000 });
    await hub.getByRole('searchbox').fill(code);
    await hub.getByRole('combobox').selectOption(kind);
    await expect(hub.getByRole('link', { name: code })).toHaveCount(1, { timeout: 15000 });
    return hub;
  };
  try {
    const client = reviewer.page.request;
    const saved = await post(request, entryApi, {
      ...cmd,
      action: 'SAVE',
      expected: 0,
      requestId: randomUUID(),
      rows: {
        main: [{ key: 'east', values: { e2et_order_remark: '华东', e2et_order_amount: 312.5 } }],
      },
    });
    expect(await list(client, 'review')).toEqual([]);
    expect((await client.get(path + 'mine')).status()).toBe(403);
    expect((await request.get(path + 'mine&offset=-1')).status()).toBe(422);
    const personal = await list(request, 'mine');
    expect(personal).toHaveLength(1);
    expect(personal[0]).toMatchObject({
      period: cmd.period,
      entryId: saved.current.id,
      state: 'DRAFT',
      entryRevision: 1,
    });
    expect(JSON.stringify(personal)).not.toContain('华东');
    const mine = await inbox(page, 'mine');
    await expect(mine).toContainText(cmd.period);
    const old = await mine.getByRole('link').getAttribute('href');
    await mine.getByRole('link').click();
    const editor = page.getByTestId('report-entry');
    await expect(editor.getByLabel('订单总额 1')).toHaveValue('312.5', { timeout: 20000 });
    await editor.getByRole('button', { name: /提交填报|Submit entry/ }).click();
    await expect(editor.getByRole('status')).toContainText(/待复核|Pending/);
    expect(await list(request, 'review')).toEqual([]);
    const pending = await inbox(reviewer.page, 'review');
    await expect(pending).toContainText(/待复核|Pending/);
    await pending.screenshot({ path: test.info().outputPath('review-inbox.png') });
    await pending.getByRole('link').click();
    const review = reviewer.page.getByTestId('report-entry');
    await expect(review.getByRole('status')).toContainText(/待复核|Pending/, { timeout: 20000 });
    await review.getByRole('button', { name: /复核通过|Approve/ }).click();
    await expect(review.getByRole('status')).toContainText(/待入账|Approved/);
    expect(await list(client, 'review')).toEqual([]);
    expect((await list(request, 'mine'))[0].state).toBe('APPROVED');
    await post(request, '/api/report-publications/' + cmd.pid, { action: 'WITHDRAW', expected: 1 });
    expect(await list(request, 'mine')).toEqual([]);
    await post(request, '/api/report-publications/' + cmd.pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 2,
      role: '*',
    });
    expect(await list(request, 'mine')).toEqual([]);
    await page.goto(old!);
    await expect(editor.getByRole('alert')).toContainText(/任务链接已失效|no longer valid/, {
      timeout: 20000,
    });
    await expect(editor.getByLabel('订单总额 1')).toHaveCount(0);
  } finally {
    await reviewer.context.close();
  }
});

test('PO04 task center limits history to authorized reports, owners and active subscriptions', async ({
  page,
  request,
  browser,
}) => {
  const tag = id();
  const { doc } = await seed(request, request, true);
  const publish = async (suffix: string) => {
    const { pid } = await save(request, id(), { ...doc, title: tag + suffix });
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const input = {
      pid,
      revision: 1,
      publication: 1,
      parameters: {},
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
    };
    const run = await request.post('/api/report-runs', {
      headers: { 'Idempotency-Key': id() },
      data: input,
    });
    expect(run.ok()).toBeTruthy();
    return { input, runId: (await run.json()).data.runId };
  };
  const first = await publish('North'),
    second = await publish('West');
  const api = portalApi + '/tasks?kind=';
  const jobs = async (client: APIRequestContext, kind: string) =>
    (await (await client.get(api + kind + '&query=' + tag)).json()).data.items;
  const other = await actor(page, browser, [], 'all', false);
  try {
    expect(await jobs(other.page.request, 'runs')).toEqual([]);
    expect((await other.page.request.get(api + 'exports')).status()).toBe(403);
    expect((await request.get(api + 'runs&offset=-1')).status()).toBe(422);
  } finally {
    await other.context.close();
  }
  expect(
    (
      await request.post('/api/report-runs/' + first.runId + '/exports?format=pdf', {
        headers: { 'Idempotency-Key': id() },
      })
    ).ok(),
  ).toBeTruthy();
  const schedule = '/api/report-schedules/runtime';
  const subscription = await request.post(schedule, {
    headers: { 'Idempotency-Key': id() },
    data: { input: second.input, format: 'xlsx', zone: 'Asia/Shanghai', cron: '0 0 0 * * *' },
  });
  expect(subscription.ok()).toBeTruthy();
  const key = (await subscription.json()).data;
  try {
    await page.goto('/report-designer');
    const hub = page.getByTestId('report-task-center');
    await hub.locator('summary').click({ timeout: 30000 });
    await hub.getByRole('searchbox').fill(tag);
    await expect(hub.getByRole('link')).toHaveCount(2);
    const kind = hub.getByRole('combobox');
    await kind.selectOption('exports');
    await expect(hub.getByRole('link')).toHaveCount(1);
    await expect(hub).toContainText('PDF');
    await expect(hub.getByRole('link')).toHaveText(tag + 'North');
    await kind.selectOption('subscriptions');
    await expect(hub.getByRole('link')).toHaveText(tag + 'West');
    await expect(hub).toContainText('XLSX');
    await hub.screenshot({ path: test.info().outputPath('tasks.png') });
    await hub.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(second.input.pid + '[?]jobs=1$'));
    await expect(page.getByTestId('report-runtime')).toBeVisible();
    await post(request, '/api/report-publications/' + first.input.pid, {
      action: 'WITHDRAW',
      expected: 1,
    });
    expect(await jobs(request, 'exports')).toEqual([]);
    expect(await jobs(request, 'runs')).toMatchObject([{ title: tag + 'West' }]);
  } finally {
    expect((await request.delete(schedule + '/' + key)).ok()).toBeTruthy();
  }
  expect(await jobs(request, 'subscriptions')).toEqual([]);
});

test('PP04 PP10 pick organization, child department and tenant member from live directories', async ({
  page,
  browser,
  request,
}) => {
  const user = await actor(
    page,
    browser,
    [
      'model.org_department.read',
      'model.org_employee.read',
      'org.hr.read',
      'model.e2et_order.read',
      'e2et.order.read',
    ],
    'all',
    false,
  );
  try {
    const fullTrees: string[] = [];
    user.page.on('request', (req) => {
      if (req.url().includes('/api/org/departments/tree')) fullTrees.push(req.url());
    });
    const code = id(),
      member = await provisionOwnedTenantUser(page, code);
    const create = (model: string, data: Record<string, unknown>) =>
      post(request, '/api/dynamic/' + model + '/create', data);
    const root = await create('org_department', {
      org_dept_code: code,
      org_dept_name: code + ' HQ',
    });
    const team = await create('org_department', {
      org_dept_code: code + 'b',
      org_dept_name: code + ' West',
      org_dept_parent_id: root.pid,
    });
    for (let i = 0; i < 20; i++) {
      await create('org_department', {
        org_dept_code: code + 'x' + i,
        org_dept_name: code + ' Office ' + i,
        org_dept_parent_id: root.pid,
      });
    }
    const doc = load('charts.cellgrid');
    const ds = doc.datasets[0];
    delete doc.charts;
    doc.parameters = [];
    doc.panel = { columns: 3, rules: [], controls: [] };
    ds.filters = [];
    const widgets = ['organization', 'department', 'member'];
    const fields = ['e2et_order_title', 'e2et_order_desc', 'e2et_order_remark'];
    const ids = [root.pid, team.pid, member.userPid];
    for (const [i, widget] of widgets.entries()) {
      const parameter = 'pick' + i;
      doc.parameters.push({
        id: parameter,
        label: widget,
        kind: 'text',
        input: 'user',
        required: false,
      });
      doc.panel.controls.push({ parameter, widget, span: 1 });
      ds.filters.push({
        field: fields[i],
        value: { kind: 'param', param: parameter },
        missing: 'omit',
        operator: 'eq',
      });
    }
    for (const [i, amount] of [371, 81, 82, 83].entries()) {
      await create('e2et_order', {
        ...Object.fromEntries(fields.map((key, j) => [key, j === i - 1 ? code : ids[j]])),
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      });
    }
    const { pid } = await save(request, code, doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    await user.page.goto('/reports/view/' + pid);
    const pickers = user.page.getByTestId('global-panel').getByTestId('option-picker');
    await expect(pickers).toHaveCount(3, { timeout: 25000 });
    for (let i = 0; i < 3; i++) {
      const picker = pickers.nth(i);
      await picker.getByRole('searchbox').fill(code);
      if (i === 1) {
        await expect(picker.getByRole('radio')).toHaveCount(20);
        await expect(picker.getByLabel(code + ' HQ')).toHaveCount(0);
        const inserted = await create('org_department', {
          org_dept_code: code + 'new',
          org_dept_name: code + ' AAA',
          org_dept_parent_id: root.pid,
        });
        const response = user.page.waitForResponse(
          (r) =>
            r.url().endsWith('/api/org/departments/options') &&
            r.request().postDataJSON().page === 1,
        );
        await picker.getByRole('button', { name: /下一页|Next/ }).click();
        const reply = await response;
        expect(reply.request().postDataJSON().after.value).toBeTruthy();
        expect((await reply.json()).data.rows).toHaveLength(1);
        expect(fullTrees).toEqual([]);
        const direct = await post(user.page.request, '/api/org/departments/options', {
          includeRoots: false,
          search: code,
          page: 1,
          selected: [root.pid, inserted.pid],
        });
        expect(direct.rows).toHaveLength(2);
        expect(direct.resolved).toHaveLength(1);
        expect(direct.resolved[0].value).toBe(inserted.pid);
        expect(direct.rows.map((row: { value: string }) => row.value)).not.toContain(inserted.pid);
        const last = picker.getByRole('radio');
        await expect(last).toHaveCount(1);
        const name = (await last.locator('..').innerText()).trim();
        await last.check();
        await picker.getByRole('button', { name: /上一页|Previous/ }).click();
        await expect(picker.getByTestId('directory-selection')).toContainText(name);
        await expect(picker.getByRole('radio')).toHaveCount(20);
        const other = name === code + ' West' ? code + ' Office 0' : code + ' West';
        await picker.getByRole('searchbox').fill(other);
        await expect(picker.getByRole('radio')).toHaveCount(1);
        await expect(picker.getByRole('radio', { name: other })).not.toBeChecked();
        await expect(picker.getByRole('radio', { name, exact: true })).toHaveCount(0);
        await expect(picker.getByTestId('directory-selection')).toContainText(name);
        await picker.screenshot({ path: test.info().outputPath('PP10.png') });
        await picker.getByRole('searchbox').fill(code + ' West');
      }
      const choice =
        i === 2
          ? picker.getByRole('radio').first()
          : picker.getByLabel(code + (i ? ' West' : ' HQ'));
      await choice.check({ timeout: 10000 });
      await expect(choice).toBeChecked();
    }
    const run = user.page.getByTestId('report-runtime');
    await run.locator('summary').first().click();
    const issued = user.page.waitForRequest(
      (r) => r.url().endsWith('/api/report-runs') && r.method() === 'POST',
    );
    await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
    expect((await issued).postDataJSON().parameters).toMatchObject({
      pick0: ids[0],
      pick1: ids[1],
      pick2: ids[2],
    });
    await expect(run.getByTestId('sealed-preview')).toContainText('371', { timeout: 15000 });
  } finally {
    await user.context.close();
  }
});

async function physicalSource(
  request: APIRequestContext,
  title: string,
  columns: Record<string, string>,
  rows: Record<string, string | number>[],
  optional: string[] = [],
) {
  const code = id();
  const model = await post(request, '/api/meta/models', {
    code,
    displayName: title + ' ' + code,
    tableName: code,
    modelType: 'entity',
    sourceType: 'physical',
    capabilities: {
      list: true,
      detail: true,
      create: true,
      update: true,
      delete: true,
      filter: true,
      sort: true,
      paginate: true,
    },
    fields: Object.entries(columns).map(([field, dataType]) => ({
      code: code + '_' + field,
      columnName: code + '_' + field,
      displayName: field,
      dataType,
      required: !optional.includes(field),
      editable: true,
      filterable: true,
      sortable: true,
    })),
  });
  expect(
    (
      await post(request, '/api/meta/models/' + model.pid + '/publish', {
        impactAcknowledged: true,
      })
    ).status,
  ).toBe('published');
  for (const row of rows)
    await post(
      request,
      '/api/dynamic/' + code + '/create',
      Object.fromEntries(Object.entries(row).map(([key, value]) => [code + '_' + key, value])),
    );
  return code;
}

test('PP05 cascade group, company, department, employee and customer across distinct models', async ({
  page,
  request,
}) => {
  const names = ['集团', '公司', '部门', '人员', '客户'];
  const models: string[] = [];
  for (const [level, label] of names.entries()) {
    models.push(
      await physicalSource(
        request,
        label,
        { key: 'string', name: 'string', parent: 'string', amount: 'decimal' },
        ['甲', '乙'].map((team, i) => ({
          key: 'k' + level + i,
          name: team + label,
          parent: level ? 'k' + (level - 1) + i : 'root',
          amount: i ? 425 : 350,
        })),
      ),
    );
  }
  expect(new Set(models).size).toBe(5);
  const customer = models[4];
  const doc = block(
    { kind: 'model', modelCode: customer },
    customer + '_name',
    customer + '_amount',
  );
  doc.panel = { columns: 3, controls: [], rules: [] };
  doc.datasets = [];
  for (const [level, modelCode] of models.entries()) {
    const parameter = 'scope' + level,
      dataset = level === 4 ? 'orders' : 'options' + level;
    const param = {
      id: parameter,
      label: names[level],
      kind: 'text',
      input: 'user',
      required: false,
    };
    doc.parameters.push(param);
    doc.datasets.push({
      id: dataset,
      source: { kind: 'model', modelCode },
      grain: [modelCode + '_key'],
      orderBy: [{ field: modelCode + '_key', direction: 'asc' }],
      fields: ['key', 'name', 'parent', 'amount'].map((key) => ({
        id: modelCode + '_' + key,
        label: key,
        type: key === 'amount' ? 'decimal' : 'string',
        nullable: false,
      })),
      filters:
        level === 4
          ? [
              {
                field: modelCode + '_key',
                operator: 'eq',
                value: { kind: 'param', param: parameter },
                missing: 'omit',
              },
            ]
          : [],
    });
    doc.panel.controls.push({
      parameter,
      widget: 'lookup',
      span: 1,
      lookup: {
        dataset,
        valueField: modelCode + '_key',
        labelField: modelCode + '_name',
        ...(level ? { dependsOn: 'scope' + (level - 1), filterField: modelCode + '_parent' } : {}),
      },
    });
  }
  const { pid } = await save(request, id(), doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const pickers = page.getByTestId('global-panel').getByTestId('option-picker');
  const run = page.getByTestId('report-runtime');
  await run.locator('summary').first().click({ timeout: 25000 });
  for (const team of ['甲', '乙']) {
    for (const [i, label] of names.entries()) {
      const picker = pickers.nth(i);
      if (i) await expect(picker.getByRole('radio')).toHaveCount(1);
      await picker.getByLabel(team + label).check();
      if (!i) await expect(pickers).toHaveCount(2);
    }
    await run.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
    const preview = run.getByTestId('sealed-preview');
    await expect(preview).toContainText(team + '客户', { timeout: 15000 });
    await expect(preview).toContainText(team === '甲' ? '350' : '425');
    await expect(preview).not.toContainText((team === '甲' ? '乙' : '甲') + '客户');
  }
});

test('DS06 reconcile five physical models at unequal grains through Block and CellGrid', async ({
  page,
  request,
}) => {
  const code = id();
  const models = new Set<string>();
  const source = async (name: string, count: number, unit: number) => {
    const modelCode = await physicalSource(
      request,
      name,
      { seq: 'decimal', customer: 'decimal', amount: 'decimal' },
      Array.from({ length: count }, (_, i) => ({
        seq: i + 1,
        customer: (i % 2) + 1,
        amount: unit * (i + 1),
      })),
    );
    models.add(modelCode);
    const d = block({ kind: 'model', modelCode }, modelCode + '_seq', modelCode + '_amount');
    d.datasets[0].fields = ['seq', 'customer', 'amount'].map((field) => ({
      id: modelCode + '_' + field,
      label: field === 'amount' ? name : field,
      type: 'decimal',
      nullable: false,
    }));
    return d;
  };
  await reconcileFiveFacts(page, request, code, source);
  expect(models.size).toBe(5);
});

for (const annual of [true, false])
  test(
    annual
      ? 'FE07 dispatch an annual budget, remind, roll up departments and seal posted amounts'
      : 'D10 monthly organization dispatch through archive',
    async ({ page, request, browser }) => {
      test.setTimeout(150000);
      const { cmd, code: reportCode } = await publishEntry(request, true);
      const year = { ...cmd, period: annual ? '2027' : '2027-09' };
      const grants = [
        'model.e2et_order.read',
        'e2et.order.read',
        'e2et.order.manage',
        'model.e2et_order.create',
        'report.fill.submit',
      ];
      const east = await actor(page, browser, grants, 'all', false);
      const west = await actor(page, browser, grants, 'all', false);
      const limited = await actor(page, browser, [...grants, 'report.fill.review'], 'self', false);
      const create = (model: string, data: Record<string, unknown>) =>
        post(request, '/api/dynamic/' + model + '/create', data);
      const code = id();
      const send = (action: string, expected = 0, key?: string) => ({
        ...year,
        action,
        expected,
        id: key,
        requestId: randomUUID(),
      });
      try {
        const parent = await create('org_department', {
          org_dept_code: code,
          org_dept_name: '年度事业部',
        });
        const other = await create('org_department', {
          org_dept_code: code + 'b',
          org_dept_name: '年度事业部',
        });
        let eastDept = '';
        const move = async (pid: string) => {
          const result = await request.put('/api/dynamic/org_department/' + eastDept, {
            data: { org_dept_parent_id: pid },
          });
          expect(String((await result.json()).code)).toMatch(/^(0|200)$/);
        };
        for (const [i, person] of [east, west].entries()) {
          const key = code + i;
          const dept = await create('org_department', {
            org_dept_code: key,
            org_dept_name: i ? '西区' : '东区',
            org_dept_parent_id: parent.pid,
          });
          if (!i) eastDept = dept.pid;
          const position = await create('org_position', {
            org_pos_code: key,
            org_pos_name: key,
            org_pos_level: '1',
            org_pos_dept_id: dept.pid,
          });
          await create('org_employee', {
            org_emp_code: key,
            org_emp_name: i ? '西区填报员' : '东区填报员',
            org_emp_dept_id: dept.pid,
            org_emp_position_id: position.pid,
            org_emp_status: 'active',
            org_emp_type: 'human',
            org_emp_member_id: person.memberPid,
            org_emp_user_id: person.userPid,
          });
        }
        await page.goto('/reports/view/' + cmd.pid);
        const entry = page.getByTestId('report-entry'),
          budget = entry.getByTestId('annual-budget');
        if (annual) await entry.getByLabel(/按年填报|Annual entry/).check({ timeout: 25000 });
        await entry.getByLabel(/填报期间|Entry period/).fill(year.period);
        await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
        await budget.getByLabel(/填报人工号|Employee codes/).fill(code + '0,' + code + '1');
        await budget.getByLabel(/截止日期|Due date/).fill('2027-09-30');
        const dispatch = page.waitForResponse(
          (r) => r.url().endsWith(entryApi) && r.request().method() === 'POST',
        );
        await budget
          .getByRole('button', {
            name: /下发年度预算|Dispatch budget|下发月度填报|Dispatch monthly entry/,
          })
          .click();
        const response = await dispatch;
        expect(response.status(), await response.text()).toBe(200);
        await expect(budget).toContainText('0 / 2');
        await budget.getByRole('button', { name: /催报未完成任务|Remind outstanding/ }).click();
        await expect(budget).toContainText(/催报次数 1|Reminders 1/);
        const inbox = async (client: APIRequestContext) => {
          const result = await client.get(portalApi + '/entries?kind=mine&query=' + reportCode);
          expect(result.status(), await result.text()).toBe(200);
          return (await result.json()).data.items;
        };
        expect(await inbox(east.page.request)).toMatchObject([
          { state: 'NEW', period: year.period, due: '2027-09-30', reminders: 1 },
        ]);
        await east.page.goto('/report-designer');
        const hub = east.page.getByTestId('report-task-center');
        await hub.locator('summary').click({ timeout: 30000 });
        await hub.getByRole('searchbox').fill(reportCode);
        await hub.getByRole('combobox').selectOption('mine');
        await expect(hub).toContainText('2027-09-30', { timeout: 15000 });
        await hub.screenshot({ path: test.info().outputPath('assigned.png') });
        await hub.getByRole('link', { name: reportCode }).click();
        const assigned = east.page.getByTestId('report-entry');
        await expect(assigned.getByLabel(/按年填报|Annual entry/)).toBeChecked({
          checked: annual,
          timeout: 20000,
        });
        await expect(assigned.getByLabel(/填报期间|Entry period/)).toHaveValue(year.period);
        await expect(assigned.getByRole('button', { name: /提交填报|Submit entry/ })).toBeVisible();
        expect(await inbox(request)).toEqual([]);
        expect((await request.post(entryApi, { data: send('SEAL', 2) })).status()).toBe(409);
        expect((await request.post(entryApi, { data: send('REMIND', 1) })).status()).toBe(409);
        expect((await request.post(entryApi, { data: send('SAVE') })).status()).toBe(403);
        for (const [i, person] of [east, west].entries()) {
          const client = person.page.request;
          const mine = await post(client, entryApi, send('OPEN'));
          expect(mine.budget).toMatchObject({
            assigned: true,
            reminders: i + 1,
            tasks: [],
            totals: [],
          });
          expect((await client.post(entryApi, { data: send('SEAL', 2) })).status()).toBe(403);
          const rows = {
            main: [
              {
                key: 'region',
                values: { e2et_order_remark: code + i, e2et_order_amount: i ? 201.75 : 100.25 },
              },
            ],
          };
          const submit = await post(client, entryApi, { ...send('SUBMIT'), rows });
          const key = submit.current.id;
          if (i === 0) {
            await move(other.pid);
            expect(await inbox(east.page.request)).toEqual([]);
            expect(await inbox(west.page.request)).toMatchObject([
              { state: 'NEW', period: year.period },
            ]);
            expect((await client.post(entryApi, { data: send('OPEN') })).status()).toBe(403);
            expect((await request.post(entryApi, { data: send('APPROVE', 1, key) })).status()).toBe(
              403,
            );
            expect((await request.post(entryApi, { data: send('REMIND', 2) })).status()).toBe(403);
            expect((await post(west.page.request, entryApi, send('OPEN'))).budget).toMatchObject({
              version: 2,
              reminders: 1,
              assigned: true,
            });
            await move(parent.pid);
          }
          const result = await post(request, entryApi, send('APPROVE', 1, key));
          expect(Number(result.budget.totals[0].amount)).toBe(i ? 100.25 : 0);
          const posted = await post(client, entryApi, send('POST', 2, key));
          expect(posted.current.state).toBe('POSTED');
          if (i === 0) {
            await post(request, entryApi, send('REMIND', 2));
            expect((await post(client, entryApi, send('OPEN'))).budget.reminders).toBe(1);
          }
        }
        await entry.getByRole('button', { name: /重新加载填报|Reload entry/ }).click();
        const subtotal = budget.getByRole('row').filter({ hasText: '年度事业部' });
        await expect(subtotal).toHaveCount(3);
        await expect(subtotal.first()).toContainText('2 / 2');
        await expect(subtotal.first()).toContainText('302');
        await expect(subtotal.filter({ hasText: '东区' })).toContainText('100.25');
        await expect(subtotal.filter({ hasText: '西区' })).toContainText('201.75');
        await move(other.pid);
        expect((await request.post(entryApi, { data: send('SEAL', 3) })).status()).toBe(403);
        expect((await post(request, entryApi, send('OPEN'))).budget).toMatchObject({
          version: 3,
          sealed: false,
        });
        await move(parent.pid);
        await budget
          .getByRole('button', { name: /封存预算|Seal budget|封存月度填报|Seal monthly entry/ })
          .click();
        await expect(budget).toContainText(/已封存|Sealed/);
        await budget.screenshot({ path: test.info().outputPath('sealed.png') });
        expect((await east.page.request.post(entryApi, { data: send('REOPEN', 3) })).status()).toBe(
          409,
        );
        await move(other.pid);
        const frozen = await post(request, entryApi, send('OPEN'));
        await move(parent.pid);
        {
          const denied = await limited.page.request.post(entryApi, { data: send('OPEN') });
          expect(denied.status()).toBe(403);
          expect(await denied.text()).toContain('ENTRY_ROWS');
          expect((await denied.json()).data).toBeFalsy();
        }
        expect(frozen.budget).toMatchObject({ version: 4, sealed: true });
        expect(Number(frozen.budget.totals[0].amount)).toBe(302);
        await entry.getByRole('button', { name: /解锁期间|Unlock period/ }).click();
        await expect(budget).toContainText('v5');
        await post(east.page.request, entryApi, send('REOPEN', 3));
        const revised = await post(request, entryApi, send('OPEN'));
        expect(Number(revised.budget.totals[0].amount)).toBe(201.75);
        expect(Number(revised.archives[0].totals[0].amount)).toBe(302);
        expect((await post(west.page.request, entryApi, send('OPEN'))).archives).toEqual([]);
        await entry.getByRole('button', { name: /重新加载填报|Reload entry/ }).click();
        await expect(budget.getByRole('table')).toContainText('201.75');
        const archive = entry.getByTestId('budget-archive');
        await archive.locator('summary').click();
        await expect(archive).toContainText('302');
        await expect(archive).toContainText('100.25');
        expect(revised.history.map((r: { action: string }) => r.action)).toEqual(
          expect.arrayContaining(['DISPATCH', 'REMIND', 'SEAL', 'UNLOCK']),
        );
        await expect(archive).toContainText('-100.25');
        const publishRevision = async (expected: number, revision: number, currency?: string) => {
          const changed = orderEntry(reportCode, true);
          changed.title = 'Annual revision ' + revision;
          if (currency) changed.policy.currency = currency;
          const updated = await request.put('/api/report-definitions/' + cmd.pid, {
            data: { revision: revision - 1, title: changed.title, dsl: changed },
          });
          expect(updated.ok(), (await updated.text()).slice(0, 250)).toBeTruthy();
          await post(request, '/api/report-publications/' + cmd.pid, {
            action: 'PUBLISH',
            revision,
            expected,
            role: '*',
          });
          year.generation = expected + 1;
          year.revision = revision;
        };
        await publishRevision(1, 2);
        const distribute = () =>
          post(request, entryApi, {
            ...send('DISPATCH'),
            dispatch: {
              employees: [code + '0'],
              due: '2027-09-30',
              dataset: 'main',
              field: 'e2et_order_amount',
            },
          });
        const next = await distribute();
        expect((await post(limited.page.request, entryApi, send('OPEN'))).archives).toEqual([]);
        expect(next.archives[0]).toMatchObject({ generation: 1, version: 4 });
        expect(Number(next.archives[0].differences[0].delta)).toBe(-302);
        const client = east.page.request;
        const newEntry = await post(client, entryApi, {
          ...send('SUBMIT'),
          rows: {
            main: [
              {
                key: 'next',
                values: { e2et_order_remark: code + 'next', e2et_order_amount: 350.25 },
              },
            ],
          },
        });
        await post(request, entryApi, send('APPROVE', 1, newEntry.current.id));
        const own = await post(client, entryApi, send('POST', 2, newEntry.current.id));
        expect(own.archives).toEqual([]);
        await page.reload();
        if (annual) await entry.getByLabel(/按年填报|Annual entry/).check({ timeout: 25000 });
        await entry.getByLabel(/填报期间|Entry period/).fill(year.period);
        await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
        await archive.locator('summary').click();
        await expect(
          archive.getByRole('row').filter({ hasText: /全部部门|All departments/ }),
        ).toContainText('48.25');
        await expect(archive.getByRole('row').filter({ hasText: '西区' })).toContainText('-201.75');
        await archive.screenshot({ path: test.info().outputPath('generation.png') });
        const otherCurrency =
          orderEntry(reportCode, true).policy.currency === 'USD' ? 'CNY' : 'USD';
        await publishRevision(2, 3, otherCurrency);
        expect((await distribute()).archives).toEqual([]);
        await post(request, '/api/report-publications/' + cmd.pid, {
          action: 'WITHDRAW',
          expected: 3,
        });
        await publishRevision(4, 4);
        expect((await distribute()).archives).toEqual([]);
      } finally {
        await limited.context.close();
        await east.context.close();
        await west.context.close();
      }
    },
  );

test('CL02 wait for both deliveries and compensate against today instead of the future cursor', async ({
  request,
  page,
}) => {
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
  test.setTimeout(90000);
  const create = async (data: unknown) => {
    const result = await request.post(api, { data, headers: headers() });
    expect(result.status(), (await result.text()).slice(0, 260)).toBe(200);
    return (await result.json()).data;
  };

  const schedules = async () => (await (await request.get(api + '?pid=' + pid)).json()).data;
  const jobs = async () => (await (await request.get('/api/report-runs?pid=' + pid)).json()).data;
  const trigger = async (key: string) =>
    request.post(api + '/' + key + '/compensate', { headers: headers() });
  const daily = { ...plan, cron: '0 0 0 * * *' };
  const first = await create(daily);
  const second = await create({ ...daily, format: 'xlsx' });
  let target: string | undefined;
  try {
    expect(
      (
        await request.post(api, {
          headers: headers(),
          data: { ...daily, upstreams: [first, first] },
        })
      ).status(),
    ).toBe(422);
    await page.goto('/report-designer/' + pid);
    const runtime = page.getByTestId('report-runtime');
    await runtime.locator('summary').click({ timeout: 30000 });
    await runtime.getByLabel(/订阅频率|Frequency/).selectOption('once');
    const group = runtime.getByTestId('schedule-dependencies');
    for (const upstream of [first, second])
      await group.getByLabel(new RegExp(upstream.slice(0, 8))).check();
    const response = page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'POST',
    );
    await runtime.getByRole('button', { name: /^创建订阅$|^Subscribe$/ }).click();
    const res = await response;
    expect(res.status(), await res.text()).toBe(200);
    const child = (await res.json()).data;
    target = child;
    const row = async () => (await schedules()).find((s: { id: string }) => s.id === child);
    expect((await row()).upstreams).toEqual([first, second]);
    expect((await trigger(child)).status()).toBe(409);
    const delivered = async (key: string) =>
      (await jobs()).filter(
        (x: { subscriptionId: string; deliveredAt?: string }) =>
          x.subscriptionId === key && x.deliveredAt,
      ).length;
    expect((await trigger(first)).status()).toBe(200);
    await expect.poll(() => delivered(first), { timeout: 20000 }).toBe(1);
    expect((await trigger(child)).status()).toBe(409);
    expect(await delivered(child)).toBe(0);
    expect((await trigger(second)).status()).toBe(200);
    await expect.poll(() => delivered(second), { timeout: 20000 }).toBe(1);
    await expect.poll(() => delivered(child), { timeout: 20000 }).toBe(1);
    const future = await create({ ...daily, upstreams: [first, second] });
    try {
      const cursor = (await schedules()).find((s: { id: string }) => s.id === future).nextAt;
      expect(new Date(cursor).getTime()).toBeGreaterThan(Date.now());
      expect((await trigger(future)).status()).toBe(200);
      await expect.poll(() => delivered(future), { timeout: 20000 }).toBe(1);
      expect((await schedules()).find((s: { id: string }) => s.id === future).nextAt).toBe(cursor);
    } finally {
      await request.delete(api + '/' + future);
    }
  } finally {
    for (const key of [target, second, first]) if (key) await request.delete(api + '/' + key);
  }
});

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test('CL03 recover an overdue schedule with bounded catch-up, no duplicate deliveries and a live cursor', async ({
    request,
  }) => {
    test.setTimeout(90000);
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    const { doc } = await seed(request, request, true);
    const { pid } = await save(request, id(), doc);
    const api = '/api/report-schedules/runtime';
    const hour = (new Date().getUTCHours() + 12) % 24;
    const input = {
      pid,
      revision: 1,
      parameters: {},
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
    };
    const data = {
      input,
      format: 'pdf',
      zone: 'UTC',
      catchUp: true,
      cron: '0 0 ' + hour + ' * * *',
    };
    const saved = await request.post(api, { headers: { 'Idempotency-Key': id() }, data });
    expect(saved.status(), await saved.text()).toBe(200);
    const key = (await saved.json()).data;
    await db.connect();
    try {
      const shifted = await db.query(
        "update ab_report_subscription set next_at=next_at-interval '46 days' where report_pid=$1 and id=$2 returning next_at",
        [pid, key],
      );
      expect(shifted.rowCount).toBe(1);
      const runs = async () =>
        (await (await request.get('/api/report-runs?pid=' + pid)).json()).data;
      await expect
        .poll(
          async () =>
            (await runs()).filter((j: { deliveredAt?: string }) => !!j.deliveredAt).length,
          { timeout: 40000 },
        )
        .toBe(2);
      const jobs = await db.query(
        'select scheduled_at,state from ab_report_job where subscription_id=$1 order by scheduled_at',
        [key],
      );
      expect(jobs.rowCount).toBe(2);
      expect(jobs.rows[0].scheduled_at.getTime()).toBe(shifted.rows[0].next_at.getTime());
      expect(jobs.rows[1].scheduled_at.getTime() - jobs.rows[0].scheduled_at.getTime()).toBe(
        45 * 86400000,
      );
      expect(jobs.rows.map((j) => j.state)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
      const schedules = (await (await request.get(api + '?pid=' + pid)).json()).data;
      expect(Date.parse(schedules.find((s: { id: string }) => s.id === key).nextAt)).toBe(
        shifted.rows[0].next_at.getTime() + 46 * 86400000,
      );
    } finally {
      await db.end();
      await request.delete(api + '/' + key);
    }
  });

for (const physical of [false, true])
  test(
    physical
      ? 'PP11 physical options enforce grants, masks and keyset paging'
      : 'PP09 page distinct named-query options within the reader scope above the storage budget',
    async ({ page, request, browser }) => {
      const user = await actor(
        page,
        browser,
        [
          'model.e2et_order.create',
          'model.e2et_order.read',
          'e2et.order.read',
          'e2et.order.manage',
        ],
        'self',
        false,
      );
      try {
        const self = user.page.request,
          marker = id(),
          code = id(),
          doc = load('charts.cellgrid');
        async function add(client: APIRequestContext, key: string, label: string) {
          await post(client, '/api/dynamic/e2et_order/create', {
            e2et_order_title: marker,
            e2et_order_remark: label,
            e2et_order_desc: key,
            e2et_order_amount: 1,
            e2et_order_urgent: false,
            e2et_order_status: 'draft',
            e2et_order_type: 'normal',
          });
        }
        await add(request, 'PrivateChannel', 'Hidden');
        for (let i = 0; i < 23; i++) await add(self, 'Store' + String(i).padStart(2, '0'), '门店');
        const ds = doc.datasets[0];
        if (physical) {
          for (let i = 0; i < 12; i++)
            await add(self, 'Store' + String(i).padStart(2, '0'), '门店');
        } else {
          await post(request, '/api/meta/named-queries', {
            code,
            title: code,
            status: 'published',
            resourceCode: 'e2et_order',
            actionCode: 'read',
            fromSql:
              "SELECT pid,e2et_order_title,e2et_order_remark,e2et_order_amount,e2et_order_desc FROM mt_e2et_order CROSS JOIN generate_series(1,4) AS copies(i) WHERE e2et_order_title = '" +
              marker +
              "'",
            fields: ds.fields.map((f: { id: string; type: string }) => ({
              fieldCode: f.id,
              columnExpr: f.id,
              dataType: f.type === 'decimal' ? 'number' : 'string',
              sortable: true,
              operators: ['eq'],
            })),
          });
          ds.source = { kind: 'namedQuery', queryCode: code, args: [] };
        }
        ds.filters[0].value.value = marker;
        doc.execution = { ...load('reconciliation.cellgrid').execution, maxStored: 30 };
        doc.parameters.push({
          id: 'shops',
          kind: 'text',
          input: 'user',
          required: false,
          label: '门店',
        });
        doc.panel.controls.push({
          parameter: 'shops',
          widget: 'lookup',
          span: 1,
          lookup: {
            dataset: 'main',
            valueField: 'e2et_order_desc',
            labelField: 'e2et_order_remark',
          },
        });
        const { pid } = await save(request, id(), doc);
        await post(request, '/api/report-publications/' + pid, {
          action: 'PUBLISH',
          revision: 1,
          expected: 0,
          role: '*',
        });
        const endpoint = '/api/report-library/options';
        const report = { pid, revision: 1, publication: 1 };
        const query = { parameter: 'shops', parents: [], search: '', page: 0 };
        const first = await post(self, endpoint, { report, query });
        expect(first.rows.map((r: { value: string }) => r.value)).toEqual(
          Array.from({ length: 20 }, (_, i) => 'Store' + String(i).padStart(2, '0')),
        );
        expect(first.more).toBe(true);
        const after = { value: 'Store19', label: '门店' };
        await add(self, 'Earlier', 'Before');
        const next = await post(self, endpoint, { report, query: { ...query, page: 1, after } });
        expect(next.rows.map((r: { value: string }) => r.value)).toEqual([
          'Store20',
          'Store21',
          'Store22',
        ]);
        expect(next.more).toBe(false);
        const search = async (client: APIRequestContext, term: string) =>
          (await post(client, endpoint, { report, query: { ...query, search: term } })).rows;
        expect(await search(self, 'privatechannel')).toEqual([]);
        expect(await search(request, 'privatechannel')).toMatchObject([
          { value: 'PrivateChannel' },
        ]);
        expect(await search(self, '门店 STORE21')).toMatchObject([{ value: 'Store21' }]);
        await user.page.goto('/reports/view/' + pid);
        const picker = user.page.getByTestId('global-panel').getByTestId('option-picker');
        await expect(picker.getByRole('radio')).toHaveCount(20, { timeout: 20000 });
        await picker.getByRole('button', { name: /下一页|Next/ }).click();
        await expect(picker.getByRole('radio')).toHaveCount(4);
        await picker.getByRole('searchbox').fill('store22');
        await expect(picker.getByRole('radio')).toHaveCount(1);
        await picker.getByRole('radio').check();
        await expect(picker.getByRole('radio')).toBeChecked();
        await picker.screenshot({
          path: test.info().outputPath(physical ? 'PP11.png' : 'PP09.png'),
        });
        if (physical) {
          const path = '/api/field-mask/config',
            modelCode = 'e2et_order',
            fieldCode = 'e2et_order_remark';
          const configs = async () =>
            (await (await request.get(path + '?modelCode=' + modelCode)).json()).data.filter(
              (r: { fieldCode: string }) => r.fieldCode === fieldCode,
            );
          expect(await configs()).toEqual([]);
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
            expect(await search(self, '门店')).toEqual([]);
            expect(await search(self, '** store22')).toMatchObject([
              { value: 'Store22', label: '**' },
            ]);
            expect(await search(self, 'privatechannel')).toEqual([]);
            await picker.getByRole('searchbox').fill('** store22');
            await expect(picker.getByRole('radio', { name: '**', exact: true })).toBeVisible();
          } finally {
            expect((await request.delete(path + '/' + mask.id)).ok()).toBeTruthy();
            expect(await configs()).toEqual([]);
          }
          expect(await search(self, '门店 store22')).toMatchObject([
            { value: 'Store22', label: '门店' },
          ]);
        }
        await add(self, 'Store00', 'Conflicting');
        const ambiguous = await self.post(endpoint, {
          data: { report, query: { ...query, page: 1, after } },
        });
        expect(await ambiguous.text()).toContain('LOOKUP_AMBIGUOUS');
        await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
        expect((await self.post(endpoint, { data: { report, query } })).status()).toBe(403);
      } finally {
        await user.context.close();
      }
    },
  );

test('DS07 allocate two payments by distinct bridge owners and reconcile both published layouts', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1640, height: 1350 });
  const code = id();
  for (const owner of ['A', 'B', 'C'])
    await post(request, '/api/dynamic/e2et_customer/create', {
      e2et_cust_code: code + owner,
      e2et_cust_name: code,
      e2et_cust_region: 'north',
    });
  for (const [index, [kind, owner, amount]] of (
    [
      ['bridge', 'A', 1],
      ['bridge', 'A', 1],
      ['bridge', 'B', 3],
      ['bridge', 'C', 0],
      ['payments', 'one', 100.01],
      ['payments', 'two', 0.02],
    ] as const
  ).entries()) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code + kind,
      e2et_order_remark: code + owner,
      e2et_order_desc: code + index,
      e2et_order_amount: amount,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
    });
  }
  await studio(page, code);
  await project(
    page,
    'buyers',
    'e2et_customer',
    ['e2et_cust_code', 'e2et_cust_name'],
    ['e2et_cust_code'],
    'e2et_cust_name',
    code,
  );
  const fields = [
    'e2et_order_title',
    'e2et_order_remark',
    'e2et_order_status',
    'e2et_order_amount',
  ];
  await project(
    page,
    'bridge',
    'e2et_order',
    [...fields, 'e2et_order_desc'],
    ['e2et_order_remark', 'e2et_order_desc', 'e2et_order_status'],
    'e2et_order_title',
    code + 'bridge',
  );
  await page
    .getByTestId('port-buyers-e2et_cust_code')
    .dragTo(page.getByTestId('port-bridge-e2et_order_remark'));
  await command(page, /设置汇总|Set aggregate/).click();
  await project(
    page,
    'payments',
    'e2et_order',
    fields,
    ['e2et_order_remark', 'e2et_order_status'],
    'e2et_order_title',
    code + 'payments',
  );
  await page
    .getByTestId('port-bridge-e2et_order_status')
    .dragTo(page.getByTestId('port-payments-e2et_order_status'));
  await command(page, /设置汇总|Set aggregate/)
    .last()
    .click();
  await command(page, /自动布局|Arrange/).click();
  expect((await quality(page)).issues).toContain('MASTER_DUPLICATE');
  const weight = page.getByLabel(/桥表分摊权重|Bridge weight/).last();
  await weight.selectOption('e2et_order_amount');
  const result = await quality(page);
  expect(result.issues).toEqual([]);
  expect(result.quality.at(-1).cardinality).toBe('N:N');
  const metric = result.plan.at(-1).outputs[0];
  const actual = result.sample
    .map((r: Record<string, number>) => [r.e2et_cust_code, Math.round(r[metric] * 100)])
    .sort();
  expect(actual).toEqual([
    [code + 'A', 2501],
    [code + 'B', 7502],
    [code + 'C', 0],
  ]);
  if (process.env.REPORT_SNAPSHOT_TEST === '1') {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    await db.connect();
    try {
      const sql = await db.query(
        `WITH owners AS (
 SELECT DISTINCT e2et_order_remark AS buyer,e2et_order_amount AS weight FROM mt_e2et_order WHERE e2et_order_title=$1
 ), quotas AS (
 SELECT buyer,e2et_order_remark AS payment,e2et_order_amount*100 AS cents,
 e2et_order_amount*100*weight/sum(weight) OVER (PARTITION BY e2et_order_remark) AS quota
 FROM owners CROSS JOIN mt_e2et_order WHERE e2et_order_title=$2
 ), ranked AS (
 SELECT buyer,floor(quota) AS whole,cents-sum(floor(quota)) OVER (PARTITION BY payment) AS residual,
 row_number() OVER (PARTITION BY payment ORDER BY quota-floor(quota) DESC,buyer) AS priority FROM quotas
 ) SELECT buyer,sum(whole+CASE WHEN priority<=residual THEN 1 ELSE 0 END)::int AS amount FROM ranked GROUP BY buyer ORDER BY buyer`,
        [code + 'bridge', code + 'payments'],
      );
      expect(sql.rows.map((r) => [r.buyer, r.amount])).toEqual(actual);
    } finally {
      await db.end();
    }
  }
  await expect(page.getByTestId('execution-plan')).toContainText(/加权分摊|allocate by weight/);
  const lineage = page.getByTestId('measure-lineage');
  await lineage.locator('summary').click();
  await expect(lineage).toContainText(/按权重分摊：bridge|Weighted by bridge/);
  await page.getByTestId('quality').screenshot({ path: test.info().outputPath('DS07-plan.png') });
  await publishData(page, 1);
  const saved = (await (await request.get(catalogApi + '/' + code + '/1')).json()).data;
  // F05: trace the allocated buyer amount, but never turn a bridge into a unique task.
  const followPath = '/api/report-portal/follow-up';
  const dataset = {
    id: 'buyers',
    source: { kind: 'shared', code, version: 1 },
    fields: result.fields,
    grain: result.grain,
    orderBy: [],
    filters: [
      {
        field: 'e2et_cust_code',
        operator: 'eq',
        value: { kind: 'literal', value: code + 'A' },
        missing: 'reject',
      },
    ],
    _trace: { field: metric, op: 'sum' },
  };
  const contributions = await post(request, followPath, { dataset, action: 'LIST', page: 1 });
  expect(contributions.length).toBeGreaterThanOrEqual(3);
  for (const row of contributions) {
    expect(row).toMatchObject({ _readOnly: true, _total: '25.01' });
    expect(row).not.toHaveProperty('pid');
  }
  expect(contributions).toContainEqual(expect.objectContaining({ _source: 3, _impact: '25' }));
  expect(
    (
      await request.post(followPath, { data: { dataset, action: 'CREATE', page: 1, pid: 'forged' } })
    ).status(),
  ).toBe(422);

  expect(saved.joins.at(-1)).toMatchObject({
    weightField: 'e2et_order_amount',
    splitEqually: false,
  });
  for (const grid of [false, true]) {
    const pid = await consumeData(page, request, code, grid, 1);
    const sealed = page.getByTestId('sealed-preview');
    for (const value of ['25.01', '75.02']) await expect(sealed).toContainText(value);
    const totals = (await post(request, preview(pid), {})).totals;
    expect(Object.values(totals)).toContain(100.03);
    await sealed.screenshot({
      path: test.info().outputPath(grid ? 'DS07-grid.png' : 'DS07-block.png'),
    });
  }

  // Revalidate an already published recipe against changed source rows.
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code + 'bridge',
    e2et_order_remark: code + 'A',
    e2et_order_desc: code + 'conflict',
    e2et_order_amount: 8,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
    e2et_order_urgent: false,
  });
  const denied = await request.post(catalogApi, {
    data: { code, action: 'PUBLISH', expected: 1, recipe: saved },
  });
  expect(denied.status()).toBe(422);
  expect(await denied.text()).toContain('BRIDGE_WEIGHT_CONFLICT');
  const history = (await (await request.get(catalogApi + '?code=' + code)).json()).data;
  expect(history.map((entry: { revision: number }) => entry.revision)).toEqual([1]);
});
async function publishOrderEmbed(request: APIRequestContext) {
  const first = id(),
    second = id(),
    doc = orderEntry(first);
  delete doc.fill;
  doc.parameters = [
    { id: 'recordKey', kind: 'text', input: 'route', required: true, label: '记录' },
  ];
  doc.datasets[0].filters[0].value = { kind: 'param', param: 'recordKey' };
  const records = [];
  for (const [key, area] of [
    [first, 'South'],
    [second, 'North'],
  ]) {
    records.push(
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: key,
        e2et_order_remark: area,
        e2et_order_amount: 24,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      }),
    );
  }
  const { pid } = await save(request, first, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  return { pid, first, second, records };
}
test('EM02 bind a published report on order detail and edit pages', async ({
  request,
  page,
}, testInfo) => {
  const { pid, second, records } = await publishOrderEmbed(request);
  const block = {
    id: 'sales',
    blockType: 'report-embed',
    props: { reportPid: pid, bindings: { recordKey: 'e2et_order_title' } },
  };
  const frame = page.getByTestId('record-report-sales');
  const run = async (expected: string) => {
    await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 30000 });
    await expect(frame.getByTestId('sealed-preview')).toContainText(expected, { timeout: 20000 });
  };
  for (const kind of ['detail', 'form']) {
    const key = 'e2et_order_' + kind;
    const response = await request.get('/api/pages/key/' + key);
    expect(response.status()).toBe(200);
    const { data: snap } = await response.json();
    const change = async (blocks: unknown[]) => {
      const { pageKey, name, title, modelCode, layout, extension } = snap;
      const res = await request.put('/api/pages/' + snap.pid, {
        data: { pageKey, name, title, modelCode, kind, layout, extension, blocks },
      });
      expect(res.status(), (await res.text()).slice(0, 220)).toBe(200);
    };
    try {
      await change([...snap.blocks, block]);
      await page.goto(
        '/p/e2et_order/' + (kind === 'detail' ? 'view' : 'edit') + '/' + records[0].pid,
      );
      await run('South');
      await frame.screenshot({ path: testInfo.outputPath(kind + '.png') });
      if (kind === 'detail') {
        await page.goto('/p/e2et_order/view/' + records[1].pid);
      } else {
        const input = page.getByTestId('form-field-e2et_order_title').locator('input');
        await input.fill('');
        await expect(frame).toHaveCount(0);
        await input.fill(second);
      }
      await run('North');
      await expect(frame.getByTestId('sealed-preview')).not.toContainText('South');
      if (kind === 'form') {
        await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
        await page.bringToFront();
        await expect(frame.getByRole('alert')).toContainText(/报表暂不可用|Report unavailable/, {
          timeout: 24000,
        });
        await expect(frame.getByTestId('sealed-preview')).toHaveCount(0);
        await expect(frame.getByRole('button', { name: /重试|Retry/ })).toBeVisible();
      }
    } finally {
      await change(snap.blocks);
      const restored = await request.get('/api/pages/key/' + key);
      expect((await restored.json()).data.blocks).toEqual(snap.blocks);
    }
  }
});

test('EM03 drag a related report onto the order form, save and run the mapped input', async ({
  page,
  request,
}, testInfo) => {
  const { pid, first, records } = await publishOrderEmbed(request);
  const key = 'e2et_order_form';
  const read = async () => (await (await request.get('/api/pages/key/' + key)).json()).data;
  const snap = await read();
  const designer = '/page-designer/' + snap.pid;
  await page.setViewportSize({ width: 1580, height: 990 });
  await page.goto(designer);
  await page.getByTestId('designer-tab-blocks').click({ timeout: 25000 });
  const source = page.getByTestId('block-palette-item-report-embed');
  await source.scrollIntoViewIfNeeded();
  const target = page.getByTestId('sortable-block').first();
  const dest = await target.boundingBox();
  if (!dest) throw Error('Missing canvas target');
  try {
    await source.hover();
    await page.mouse.down();
    await page.mouse.move(dest.x + 48, dest.y + 20, { steps: 24 });
    await page.mouse.move(dest.x + 76, dest.y + 20, { steps: 6 });
    await page.mouse.up();
    const inspector = page.getByTestId('report-bindings');
    await expect(inspector).toBeVisible({ timeout: 10000 });
    await page.getByTestId('toolbar-save').click();
    await expect(page.getByText('请先配置关联报表并应用关联')).toBeVisible();
    await expect(page.getByTestId('toolbar-save')).toBeEnabled();
    expect((await read()).blocks).toEqual(snap.blocks);
    await inspector.getByRole('searchbox').fill(first);
    await page.getByTestId('related-report').selectOption(pid, { timeout: 20000 });
    const input = page.getByTestId('report-input-recordKey');
    await expect(input).toBeVisible({ timeout: 15000 });
    await expect(inspector.getByLabel('记录', { exact: false })).toHaveCount(1);
    await expect(page.getByTestId('apply-report')).toBeDisabled();
    await input.selectOption('e2et_order_title');
    await inspector.screenshot({ path: testInfo.outputPath('bindings.png') });
    await page.getByTestId('apply-report').click();
    const saved = page.waitForResponse(
      (r) => r.url().includes('/api/pages/' + snap.pid) && r.request().method() === 'PUT',
      { timeout: 12000 },
    );
    await page.getByTestId('toolbar-save').click();
    expect((await saved).status()).toBe(200);
    const stored = (await read()).blocks.find(
      (b: { blockType: string }) => b.blockType === 'report-embed',
    );
    expect(stored).toMatchObject({
      props: { reportPid: pid, bindings: { recordKey: 'e2et_order_title' } },
    });
    await page.reload();
    await page
      .locator('[data-block-id="' + stored.id + '"][data-testid=sortable-block]')
      .click({ timeout: 20000 });
    await expect(input).toHaveValue('e2et_order_title', { timeout: 20000 });
    await page.goto('/p/e2et_order/edit/' + records[0].pid);
    const frame = page.getByTestId('record-report-' + stored.id);
    await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 30000 });
    await expect(frame.getByTestId('sealed-preview')).toContainText('South', { timeout: 20000 });
  } finally {
    const { pageKey, name, title, modelCode, layout, extension, blocks } = snap;
    const res = await request.put('/api/pages/' + snap.pid, {
      data: { pageKey, name, title, modelCode, kind: 'form', layout, extension, blocks },
    });
    expect(res.status()).toBe(200);
    expect((await read()).blocks).toEqual(blocks);
  }
});

test('EM04 map order keys and a date range in the unified designer and run both predicates', async ({
  page,
  request,
}, testInfo) => {
  const first = id(),
    second = id(),
    doc = orderEntry(first);
  delete doc.fill;
  doc.parameters = [
    { id: 'keys', kind: 'text', multiple: true, input: 'route', required: true, label: '关联订单' },
    { id: 'period', kind: 'dateRange', input: 'route', required: true, label: '订单期间' },
  ];
  const ds = doc.datasets[0];
  ds.fields.push({ id: 'e2et_order_date', type: 'date', label: '订单日期', nullable: true });
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'in',
      value: { kind: 'param', param: 'keys' },
      missing: 'reject',
    },
    {
      field: 'e2et_order_date',
      operator: 'between',
      value: { kind: 'param', param: 'period' },
      missing: 'reject',
    },
  ];
  const records = [];
  for (const [key, area, date] of [
    [first, 'East', '2026-10-01'],
    [second, 'West', '2026-10-01'],
    [second, 'Outside', '2026-10-02'],
    [id(), 'Unrelated', '2026-10-01'],
  ]) {
    records.push(
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: key,
        e2et_order_desc: second,
        e2et_order_remark: area,
        e2et_order_date: date,
        e2et_order_amount: 24,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      }),
    );
  }
  const { pid } = await save(request, first, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const read = async () =>
    (await (await request.get('/api/pages/key/e2et_order_form')).json()).data;
  const snap = await read();
  await page.setViewportSize({ width: 1580, height: 990 });
  await page.goto('/unified-designer?pageId=' + snap.pid);
  await page.getByTestId('resource-tab-blocks').click({ timeout: 30000 });
  await page.getByTestId('palette-add-report-embed').click({ timeout: 10000 });
  const inspector = page.getByTestId('report-bindings');
  await inspector.getByRole('searchbox').fill(first, { timeout: 12000 });
  await page.getByTestId('related-report').selectOption(pid, { timeout: 20000 });
  const source = (key: string) => page.getByTestId('report-input-' + key);
  await source('keys-0').selectOption('e2et_order_title', { timeout: 12000 });
  await inspector.getByRole('button', { name: /添加来源字段|Add source field/ }).click();
  await source('keys-1').selectOption('e2et_order_desc');
  await source('period-start').selectOption('e2et_order_date');
  await expect(page.getByTestId('apply-report')).toBeDisabled();
  await source('period-end').selectOption('e2et_order_date');
  await inspector.screenshot({ path: testInfo.outputPath('range.png') });
  await page.getByTestId('apply-report').click();
  try {
    const saved = page.waitForResponse(
      (r) => r.url().includes('/api/pages/' + snap.pid) && r.request().method() === 'PUT',
      { timeout: 15000 },
    );
    await page.getByTestId('designer-save').click();
    expect((await saved).status()).toBe(200);
    const stored = (await read()).blocks.find(
      (b: { blockType: string }) => b.blockType === 'report-embed',
    );
    expect(stored).toMatchObject({
      props: {
        reportPid: pid,
        bindings: {
          keys: ['e2et_order_title', 'e2et_order_desc'],
          period: { start: 'e2et_order_date', end: 'e2et_order_date' },
        },
      },
    });
    await page.reload();
    await page.getByTestId('canvas-block-' + stored.id).click({ timeout: 20000 });
    await expect(source('keys-1')).toHaveValue('e2et_order_desc', { timeout: 15000 });
    await expect(source('period-end')).toHaveValue('e2et_order_date');
    await page.goto('/p/e2et_order/edit/' + records[0].pid);
    const frame = page.getByTestId('record-report-' + stored.id);
    await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 30000 });
    const result = frame.getByTestId('sealed-preview');
    await expect(result).toContainText('East', { timeout: 20000 });
    await expect(result).toContainText('West');
    await expect(result).not.toContainText(/Outside|Unrelated/);
    const description = page
      .getByTestId('form-field-e2et_order_desc')
      .locator('textarea,input')
      .first();
    await description.fill('');
    await expect(frame).toHaveCount(0);
    await description.fill(first);
    await frame.getByRole('button', { name: /运行并封存|Run and seal/ }).click({ timeout: 20000 });
    await expect(result).toContainText('East', { timeout: 20000 });
    await expect(result).not.toContainText(/West|Outside|Unrelated/);
  } finally {
    const { pageKey, name, title, modelCode, layout, extension, blocks } = snap;
    const res = await request.put('/api/pages/' + snap.pid, {
      data: { pageKey, name, title, modelCode, kind: 'form', layout, extension, blocks },
    });
    expect(res.status()).toBe(200);
    expect((await read()).blocks).toEqual(blocks);
  }
});

test('PO07 workbench opens published reports and tasks, syncs favorites and drops withdrawals', async ({
  page,
  request,
}, testInfo) => {
  const { cmd, code } = await publishEntry(request);
  const { pid } = cmd;
  const folder = code + '/East';
  await post(request, adminApi, { action: 'MOVE', pid, folder, revision: 0 });
  await page.goto('/report-designer');
  await page
    .getByRole('searchbox', { name: /搜索报表|Search reports/, exact: true })
    .fill(code, { timeout: 30000 });
  const card = page.getByTestId('portal-' + pid);
  await card.getByRole('button', { name: /收藏报表|Favorite report/ }).click({ timeout: 20000 });
  await expect(card.getByRole('button', { name: /取消收藏|Unfavorite/ })).toBeVisible();
  const shelf = page.getByTestId('workbench-reports');
  const open = async () => {
    await page.goto('/home');
    await shelf.getByRole('button', { name: /我的报表|My reports/ }).click({ timeout: 25000 });
    await shelf.getByRole('searchbox').fill(code);
  };
  await open();
  const link = shelf.getByRole('link', { name: new RegExp(code) });
  await expect(link).toContainText(folder, { timeout: 15000 });
  await shelf.screenshot({ path: testInfo.outputPath('shelf.png') });
  const visit = page.waitForResponse(
    (r) => r.url().endsWith(portalApi) && r.request().method() === 'POST',
    { timeout: 20000 },
  );
  await link.click();
  expect((await visit).ok()).toBeTruthy();
  await expect(page.getByRole('heading', { name: new RegExp(code) })).toBeVisible();
  await open();
  await shelf
    .getByRole('button', { name: new RegExp('(取消收藏|Unfavorite) ' + code) })
    .click({ timeout: 15000 });
  await expect(shelf.getByRole('status')).toContainText(/没有匹配|No matching/);
  await shelf.getByRole('button', { name: /最近访问|Recently viewed/ }).click();
  await expect(link).toBeVisible();
  await shelf.getByRole('link', { name: /报表目录|Report library/ }).click();
  await page
    .getByRole('searchbox', { name: /搜索报表|Search reports/, exact: true })
    .fill(code, { timeout: 20000 });
  await expect(card.getByRole('button', { name: /收藏报表|Favorite report/ })).toBeVisible({
    timeout: 15000,
  });
  await open();
  await shelf.getByRole('link', { name: /报表任务|Report tasks/ }).click();
  await expect(page.getByTestId('report-task-center')).toHaveAttribute('open', '', {
    timeout: 20000,
  });
  await expect(page.getByTestId('report-task-center').getByRole('searchbox')).toBeVisible();
  await open();
  await shelf.getByRole('button', { name: /最近访问|Recently viewed/ }).click();
  await expect(link).toBeVisible({ timeout: 15000 });
  await shelf.getByRole('button', { name: new RegExp('^(收藏|Favorite) ' + code) }).click();
  await expect(
    shelf.getByRole('button', { name: new RegExp('(取消收藏|Unfavorite) ' + code) }),
  ).toBeVisible({ timeout: 15000 });
  expect((await (await request.get(portalApi)).json()).data).toContainEqual(
    expect.objectContaining({ pid, title: code, favorite: true, folder }),
  );
  await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
  await shelf.getByRole('button', { name: /刷新报表|Refresh reports/ }).click();
  await expect(shelf.getByRole('status')).toContainText(/没有匹配|No matching/, { timeout: 15000 });
  await expect(link).toHaveCount(0);
});

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test('PO08 manage a live export queue with partial cancellation, retry, audit and permission checks', async ({
    page,
    request,
    browser,
  }, testInfo) => {
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
    const db = new Client(PG_CONN);
    const { pid, first } = await publishOrderEmbed(request);
    const run = await request.post('/api/report-runs', {
      headers: { 'Idempotency-Key': id() },
      data: {
        pid,
        revision: 1,
        publication: 1,
        parameters: { recordKey: first },
        options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
      },
      timeout: 25000,
    });
    expect(run.ok(), (await run.text()).slice(0, 160)).toBeTruthy();
    const { runId } = (await run.json()).data;
    const job = async (key: string) =>
      (await (await request.get('/api/report-jobs/' + key)).json()).data;
    await expect.poll(async () => (await job(runId)).state, { timeout: 20000 }).toBe('SUCCEEDED');
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const api = '/api/report-operations/jobs';
    const reader = await actor(
      page,
      browser,
      ['model.e2et_order.read', 'e2et.order.read'],
      'all',
      false,
    );
    await db.connect();
    try {
      // Bind delayed export fixtures to a real sealed run so the worker cannot claim before selection.
      for (const [index, key] of ids.entries()) {
        const added = await db.query(
          `insert into ab_report_job(tenant_id,id,run_id,format,request_key,state,ready_at,fence,failure)
 select tenant_id,$1,id,'pdf',$2,$3,now()+interval '10 minutes',$4,$5 from ab_report_run where id=$6 and report_pid=$7`,
          [
            key,
            'e_' + key,
            index === 2 ? 'WAIT_RETRY' : 'QUEUED',
            index === 2 ? 1 : 0,
            index === 2 ? 'TRANSIENT' : null,
            runId,
            pid,
          ],
        );
        expect(added.rowCount).toBe(1);
      }
      const batch = {
        action: 'CANCEL',
        jobs: ids.slice(0, 2).map((key) => ({ id: key, state: 'QUEUED', fence: 0 })),
      };
      expect((await reader.page.request.get(api)).status()).toBe(403);
      expect((await reader.page.request.post(api, { data: batch })).status()).toBe(403);
      expect(
        (
          await request.post(api, { data: { ...batch, jobs: [batch.jobs[0], batch.jobs[0]] } })
        ).status(),
      ).toBe(422);
      await page.goto('/report-designer');
      const monitor = page.getByTestId('report-operations');
      await monitor.getByRole('button').first().click({ timeout: 30000 });
      const queue = monitor.getByTestId('job-queue');
      await queue
        .getByRole('button', { name: /查看任务队列|View queue/ })
        .click({ timeout: 15000 });
      await queue.getByRole('searchbox').fill(first, { timeout: 15000 });
      const state = queue.getByRole('combobox');
      await state.selectOption('QUEUED');
      const all = queue.getByRole('checkbox', { name: /全选当前结果|Select all results/ });
      await all.check();
      await expect(queue.getByRole('checkbox', { checked: true })).toHaveCount(3);
      const retry = queue.getByRole('button', { name: /立即重试|Retry now/ });
      await expect(retry).toBeDisabled();
      await queue.screenshot({ path: testInfo.outputPath('queue.png') });
      expect(
        (await request.post('/api/report-jobs/' + ids[1] + '/cancel?fence=0')).ok(),
      ).toBeTruthy();
      page.once('dialog', (dialog) => dialog.accept());
      await queue.getByRole('button', { name: /取消所选任务|Cancel selected jobs/ }).click();
      await expect(queue.getByRole('status')).toContainText(
        /(已处理|Applied) 1 · (已跳过|Skipped) 1/,
      );
      await queue.locator('summary').click();
      await expect(queue.getByRole('listitem')).toHaveCount(2);
      await expect(queue.getByRole('listitem').filter({ hasText: /已跳过|Skipped/ })).toHaveCount(
        1,
      );
      for (const key of ids.slice(0, 2)) expect((await job(key)).state).toBe('CANCELLED');
      expect(
        (await post(request, api, batch)).map((row: { result: string }) => row.result),
      ).toEqual(['CHANGED', 'CHANGED']);
      await state.selectOption('WAIT_RETRY');
      await all.check();
      page.once('dialog', (dialog) => dialog.accept());
      await retry.click();
      await expect(queue.getByRole('status')).toContainText(
        /(已处理|Applied) 1 · (已跳过|Skipped) 0/,
      );
      await expect
        .poll(async () => (await job(ids[2])).state, { timeout: 25000 })
        .toBe('SUCCEEDED');
      expect((await job(ids[2])).attempts).toBe(2);
      const download = await request.get('/api/report-artifacts/' + ids[2] + '/content');
      expect(download.status()).toBe(200);
      expect((await download.body()).subarray(0, 4).toString()).toBe('%PDF');
      const events = await db.query(
        "select action from ab_report_directory_event where report_pid=$1 and action like 'QUEUE_%' order by action",
        [pid],
      );
      expect(events.rows).toEqual([{ action: 'QUEUE_CANCEL' }, { action: 'QUEUE_RETRY' }]);
    } finally {
      await db.query(
        "update ab_report_job set state='CANCELLED',finished_at=now(),lease_until=null where run_id=$1 and id=any($2::uuid[]) and finished_at is null",
        [runId, ids],
      );
      await db.end();
      await reader.context.close();
    }
  });

function crossFactCharts() {
  const chart = load('charts.block').charts[0];
  return [
    ['planned', 'Sales', 'sales', 'actual', ['regionId', 'sellerId']],
    ['booked', 'Orders', 'orders', 'amount', ['sellerId', 'regionId', 'orderId']],
    ['received', 'Receipts', 'receipts', 'paid', ['sellerId', 'regionId', 'receiptId']],
    ['partial', 'Partial', 'orders', 'amount', ['regionId']],
  ].map(([id, title, dataset, field, levels]) => ({
    ...chart,
    id,
    title,
    dataset,
    field,
    levels,
    group: id,
  }));
}

test('PV03 three facts on one authenticated board', async ({ request, page }) => {
  await page.setViewportSize({ width: 1440, height: 1650 });
  const code = id();
  const { doc } = await seed(request);
  doc.charts = crossFactCharts();
  const { pid } = await save(request, code, doc);
  const previewTotals = (await post(request, preview(pid), {})).totals;
  expect(previewTotals).toMatchObject({ actual: 1008, amount: 1008, paid: 680 });
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  const run = await sealBlock(page);
  const res = await request.get('/api/report-runs/' + run.runId + '/charts');
  expect(res.ok()).toBeTruthy();
  const { charts } = (await res.json()).data;
  expect(
    charts.map((c: { leaves: { value: string }[] }) =>
      c.leaves.reduce((a, r) => a + Number(r.value), 0),
    ),
  ).toEqual([1008, 1008, 680, 1008]);
  const p = page.getByTestId('pivot');
  await p.locator('summary').click({ timeout: 18000 });
  await expect(p.getByTestId('pivot-total')).toHaveText('1008');

  expect(charts.map((c: { pivotKeys: number[] }) => c.pivotKeys)).toEqual([
    [0, 1],
    [1, 0],
    [1, 0],
    [],
  ]);
  const add = p.getByTestId('pivot-add');
  await expect(add.locator('option').filter({ hasText: /Partial/ })).toHaveCount(0);
  for (const name of ['Orders', 'Receipts'])
    await p.getByRole('button', { name, exact: true }).dragTo(p.locator('[data-drop="compare"]'));
  const ratio = add.locator('option').filter({ hasText: /Sales.*÷ Receipts.*(合计|Sum)$/ });
  await expect(ratio).toHaveCount(1);
  await add.selectOption({ label: (await ratio.textContent())! });
  const totals = p.getByTestId('comparison-total');
  const reconcile = async () => {
    await expect(totals).toHaveText(['1008', '680', '1.482352941176']);
    await expect(p.getByTestId('pivot-coverage').last()).toContainText('1/4');
    const sellers = await p.locator('thead button').allTextContents();
    expect(sellers.slice().sort()).toEqual(['S01', 'S02', 'S03', 'S04']);
    const row = p
      .locator('tbody tr[data-metric="2"]')
      .filter({ has: page.locator('td:last-child').filter({ hasText: /^410$/ }) });
    const bySeller: Record<string, string> = { S01: '250', S02: '160', S03: '—', S04: '—' };
    await expect(row.locator('td')).toHaveText([...sellers.map((key) => bySeller[key]), '410']);
  };
  await reconcile();
  await p.screenshot({ path: test.info().outputPath('cross-facts.png') });
  await p.getByLabel(/透视方案名|View name/).fill(code);
  await p.getByRole('button', { name: /保存透视|Save pivot/ }).click();
  await expect(p.getByRole('button', { name: code, exact: true })).toBeVisible();
  await page.goto('/reports/view/' + pid);
  await sealBlock(page);
  await p.locator('summary').click({ timeout: 18000 });
  await p.getByRole('button', { name: /读取方案|Load views/ }).click();
  await p.getByRole('button', { name: code, exact: true }).click();
  await reconcile();
  await p.getByRole('button', { name: 'R1', exact: true }).click();
  await expect(totals).toHaveText(['723', '410', '1.763414634146']);
  await p.getByRole('button', { name: /删除方案|Delete view/ }).click();
  await expect(p.getByRole('button', { name: code, exact: true })).toHaveCount(0);
});

test('PV04 self scope excludes a peer receipt on an otherwise visible key', async ({
  browser,
  page,
  request,
}) => {
  const seller = await actor(
    page,
    browser,
    ['model.e2et_order.create', 'model.e2et_order.read', 'e2et.order.read', 'e2et.order.manage'],
    'self',
    false,
  );
  try {
    const self = seller.page.request;
    const { doc, key } = await seed(request, self);
    doc.charts = crossFactCharts();
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: key + 'receipts',
      e2et_order_remark: 'R1',
      e2et_order_desc: 'S03',
      e2et_order_amount: 900,
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_date: '2026-10-01',
    });
    const { pid } = await save(request, id(), doc);
    expect((await post(request, preview(pid), {})).totals.paid).toBe(1580);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    await seller.page.goto('/reports/view/' + pid);
    const job = await sealBlock(seller.page);
    const run = '/api/report-runs/' + job.runId;
    const res = await self.get(run + '/charts');
    expect(res.ok()).toBeTruthy();
    expect(res.headers()['cache-control']).toContain('no-store');
    const receipts = (await res.json()).data.charts[2];
    expect(receipts.pivotKeys).toEqual([1, 0]);
    expect(receipts.leaves.some((r: { path: string[] }) => r.path[0] === 'S03')).toBe(false);
    const p = seller.page.getByTestId('pivot');
    await p.locator('summary').click({ timeout: 18000 });
    await p
      .getByRole('button', { name: 'Receipts', exact: true })
      .dragTo(p.locator('[data-drop="compare"]'));
    await expect(p.getByTestId('comparison-total')).toHaveText('680');
    await expect(p.getByTestId('pivot-coverage')).toContainText('1/4');
    expect((await request.get(run + '/charts')).status()).toBe(404);
    await post(self, run + '/revoke', {});
    expect((await self.get(run + '/charts')).status()).toBe(410);
  } finally {
    await seller.context.close();
  }
});

test('PG06 oversized receipt group keeps nested child totals across nine pages', async ({
  request,
  page,
}) => {
  const { doc, key } = await seed(request, request, true);
  for (let i = 1; i <= 37; i++) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: key + 'receiptsQ' + String(i).padStart(2, '0'),
      e2et_order_remark: 'R1',
      e2et_order_desc: 'S01',
      e2et_order_amount: 0,
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_date: '2026-10-01',
    });
  }
  doc.page.maxDataRows = 6;
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const trial = page.getByTestId('trial-panel');
  await trial.getByRole('button', { name: /全量重算|Full calculation/ }).click();
  const reads = trial.getByTestId('trial-reads');
  await reads.locator('summary').click();
  const rows = reads.locator('tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(
    rows
      .filter({ hasText: /本期|Current/ })
      .filter({ hasText: /数据集 3|Dataset 3/ })
      .locator('td')
      .nth(3),
  ).toHaveText('41');
  await expect(
    rows
      .filter({ hasText: /历史|History/ })
      .locator('td')
      .nth(1),
  ).toHaveText(/数据集 1|Dataset 1/);
  await reads.screenshot({ path: test.info().outputPath('PG06-reads.png') });
  const panel = page.getByTestId('paper-panel');
  await page.getByRole('button', { name: /纸面与输出|Paper and output/ }).click();
  await expect(panel).toHaveAttribute('open', '');
  await panel
    .getByRole('combobox', { name: /页内合计|Page subtotal/ })
    .selectOption({ label: 'M6' });
  await panel.getByRole('button', { name: /分页预览|Paper preview/ }).click();
  const sheet = panel.getByTestId('paper-sheet');
  const keys = (text: string) => text.match(/P[1-4]\b|Q\d\d\b/g) ?? [];
  const pages: string[][] = [];
  for (let i = 0; i < 9; i++) {
    await expect(sheet).toBeVisible();
    const rowKeys = keys((await sheet.locator('[data-physical]').allTextContents()).join(' '));
    pages.push(rowKeys);
    expect(rowKeys).toHaveLength([4, 6, 6, 6, 6, 6, 5, 1, 1][i]);
    if (i === 6) {
      await expect(sheet).toContainText('325');
      await expect(sheet).toContainText('75');
      await sheet.screenshot({ path: test.info().outputPath('PG06.png') });
    }
    if (i < 8) await panel.getByRole('button', { name: /下一页|Next page/ }).click();
  }
  await expect(sheet).toContainText('328');
  expect(pages.flat().sort()).toEqual([
    'P1',
    'P2',
    'P3',
    'P4',
    ...Array.from({ length: 37 }, (_, i) => 'Q' + String(i + 1).padStart(2, '0')),
  ]);
  for (const format of ['pdf', 'xlsx']) {
    const download = page.waitForEvent('download');
    await panel
      .getByRole('button', {
        name: format === 'pdf' ? /下载 PDF|Download PDF/ : /下载 Excel|Download Excel/,
      })
      .click();
    const path = test.info().outputPath('nested.' + format);
    await (await download).saveAs(path);
    if (format === 'xlsx') {
      const XLSX = await import('xlsx');
      const book = XLSX.read(readFileSync(path), { type: 'buffer' });
      expect(
        book.SheetNames.map((name) => keys(XLSX.utils.sheet_to_csv(book.Sheets[name]))),
      ).toEqual(pages);
    } else {
      const { execFileSync } = await import('node:child_process');
      const pdf = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })
        .split('\f')
        .filter((x) => x.trim());
      expect(pdf.map(keys)).toEqual(pages);
    }
  }
});

test('AI03 map a merged header and compare real budgets in both editors', async ({
  request,
  page,
}, testInfo) => {
  const code = id(),
    modelCode = await physicalSource(
      request,
      'Budget',
      { period: 'string', area: 'string', actual: 'decimal', budget: 'decimal' },
      [
        { period: 'Jan', area: 'East', actual: 30, budget: 10 },
        { period: 'Feb', area: 'East', actual: 40, budget: 50 },
        { period: 'Jan', area: 'West', actual: 5, budget: 45 },
      ],
    );
  const document = block({ kind: 'model', modelCode }, modelCode + '_area', modelCode + '_actual');
  const ds = document.datasets[0];
  ds.fields[0].label = '地区';
  ds.fields[1].label = '销售金额';
  ds.fields.push({ id: modelCode + '_period', label: '期间', type: 'string', nullable: false });
  ds.grain.push(modelCode + '_period');
  ds.fields.push({ id: modelCode + '_budget', label: '预算', type: 'decimal', nullable: false });
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'PUBLISH',
    recipe: { document, joins: [] },
  });
  await page.goto('/report-designer');
  await command(page, /导入报表模板|Import report template/).click({ timeout: 30000 });
  await page.getByLabel(/报表编码|Report code/).fill(id());
  await command(page, /引用共享数据集|Use shared dataset/).click();
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, /行业模板市场|Industry templates/).click();
  const guide = page.getByTestId('report-guide'),
    prompt = guide.getByLabel(/分析需求|Analysis request/);
  await prompt.fill('unknown');
  const xlsx = await import('xlsx'),
    book = xlsx.utils.book_new(),
    sheet = xlsx.utils.aoa_to_sheet([
      ['地区', '销售'],
      [null, '金额', '日期'],
      ['Fake', 999999],
    ]);
  sheet['!merges'] = ['A1:A2', 'B1:C1'].map((ref) => xlsx.utils.decode_range(ref));
  xlsx.utils.book_append_sheet(book, sheet, 'data');
  await guide.getByLabel(/匹配 Excel 表头|Match Excel headers/).setInputFiles({
    name: 'budget.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx.write(book, { type: 'buffer', bookType: 'xlsx', bookSST: true }),
  });
  await expect(prompt).toHaveValue(new RegExp(modelCode + '_area.*' + modelCode + '_actual'));
  const compare = guide.getByTestId('alternatives').getByRole('button', { name: /对比|compare/ });
  await compare.click();
  await guide.getByRole('button', { name: /撤销建议|Undo suggestion/ }).click();
  await compare.click();
  for (const kind of ['block', 'cellGrid']) {
    if (kind === 'cellGrid') await prompt.fill('按 地区 对比 销售金额 与 预算 表格');
    await guide.getByRole('button', { name: /生成建议并试算|Suggest and run trial/ }).click();
    await expect(guide.getByTestId('advice')).toContainText(kind);
    const ask = guide.getByLabel(/问数|Ask/),
      answer = guide.getByTestId('answer');
    await ask.fill('最高');
    await expect(answer).toContainText('East · 70');
    const target = guide.getByLabel(/分析指标|Metric to inspect/);
    await target.selectOption('comparison');
    await expect(answer).toContainText('East · 60');
    await target.selectOption('indicator');
    await ask.fill('最大差异');
    await expect(answer).toContainText('West · 5 − (45) · -40');
    await guide.screenshot({ path: testInfo.outputPath('AI03-' + kind + '.png') });
  }
  await guide.getByRole('button', { name: /确认使用草稿|Use this draft/ }).click();
  await command(page, /重新编译|Recompile/).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await command(page, /保存报表|Save report/).click();
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 15000 });
  const saved = (
    await (await request.get('/api/report-definitions/' + page.url().split('/').pop())).json()
  ).data.dsl;
  expect(saved.measures[1].field).toBe(modelCode + '_budget');
  expect(JSON.stringify(saved)).not.toContain('999999');
  await page.reload();
  await sealBlock(page);
  await expect(page.getByTestId('sealed-preview')).toContainText('105');
  const pid = page.url().split('/').pop()!;
  const { release, outputs } = await import('./report-output-c05');
  await release(request, pid, 1);
  await page.goto('/reports/view/' + pid);
  const run = await sealBlock(page);
  const { result } = await outputs(page, run, 'industry-budget');
  for (const pages of Object.values(result)) {
    const text = pages.join(' ');
    for (const expected of ['East', 'West', '105', '75']) expect(text).toContain(expected);
    expect(text).not.toContain('999999');
  }
});

test('R4 analysis center opens resources, favorites, operations and jobs from home', async ({
  page,
  request,
}, info) => {
  const { cmd, code } = await publishEntry(request);
  const document = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  document.title = code;
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'DRAFT',
    recipe: { document, joins: [] },
  });
  await page.goto('/home');
  await page.getByTestId('open-analysis-center').click();
  const center = page.getByTestId('analysis-center');
  const asset = center.getByTestId('asset-report-' + cmd.pid);
  await center.getByRole('searchbox').fill(code);
  await expect(asset).toBeVisible();
  await asset.getByRole('button').click();
  await expect(asset.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await center.getByTestId('center-favorite').click();
  // Navigation remounts the search input. Wait for the new section before typing.
  await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
  await center.getByRole('searchbox').fill(code);
  await expect(asset).toBeVisible();
  await page.screenshot({ path: info.outputPath('favorite.png') });
  const opened = page.waitForResponse(
    (r) =>
      r.url().endsWith(portalApi) &&
      r.request().method() === 'POST' &&
      r.request().postDataJSON().action === 'OPEN',
  );
  await asset.getByRole('link').click();
  expect((await opened).ok()).toBe(true);
  await expect(page.getByRole('heading', { name: new RegExp(code) })).toBeVisible();
  await page.goto('/home?workspace=analysis#recent');
  await center.getByRole('searchbox').fill(code);
  await expect(asset).toBeVisible();
  await center.getByTestId('center-tasks').click();
  await expect(center.getByTestId('report-task-center')).toHaveAttribute('open', '');
  await center.getByTestId('center-manage').click();
  await expect(center.getByTestId('report-operations')).toBeVisible();
  await center.getByTestId('center-dataset').click();
  await center.getByRole('searchbox').fill(code);
  await page.setViewportSize({ width: 390, height: 844 });
  const item = center.getByTestId('asset-dataset-' + code);
  await expect(item).toBeVisible();
  await expect.poll(() => center.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const overlay = page.getByTestId('sidebar-mobile-backdrop');
  if (await overlay.isVisible()) await overlay.click({ position: { x: 370, y: 380 } });
  await expect(overlay).not.toBeVisible();
  await item.getByRole('link').click({ trial: true });
  await page.screenshot({ path: info.outputPath('resources.png'), animations: 'disabled' });
  await item.getByRole('link').click();
  await expect(page.getByTestId('dataset-studio').getByLabel(/共享编码|Shared code/)).toHaveValue(
    code,
  );
});
test('R4 analysis center isolates readers and drops a revoked favorite and direct link', async ({
  page,
  browser,
  request,
}, info) => {
  const { doc } = await seed(request, request, true);
  const code = id();
  doc.title = code;
  const { pid } = await save(request, code, doc);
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
    const member = reader.page;
    const folder = id();
    await post(request, adminApi, { action: 'MOVE', folder, pid, revision: 0 });
    const policy = {
      action: 'POLICY',
      folder,
      revision: 0,
      kind: 'role',
      subject: reader.roleCode,
      print: false,
      share: false,
      export: false,
      entry: false,
      schedule: false,
    };
    await post(request, adminApi, policy);
    await member.goto('/home?workspace=analysis');
    const center = member.getByTestId('analysis-center');
    await expect(center.getByTestId('workspace-role')).toHaveText(/阅读工作区|Reader workspace/);
    await center.getByRole('searchbox').fill(code);
    await center.getByTestId('topics').getByRole('button', { name: folder, exact: true }).click();
    await expect(center.getByTestId('topics')).toContainText(folder + ' ×');
    await expect(center.getByTestId('discovery')).toHaveCount(0);
    const asset = center.getByTestId('asset-report-' + pid);
    await expect(asset).toBeVisible();
    await expect(center.getByTestId('center-manage')).toHaveCount(0);
    await expect(center.getByTestId('center-dataset')).toHaveCount(0);
    await asset.getByRole('button').click();
    await expect(asset.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
    await center.getByTestId('center-favorite').click();
    await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
    await expect(asset).toBeVisible();
    expect(
      (await (await request.get(portalApi)).json()).data.some(
        (row: { pid: string }) => row.pid === pid,
      ),
    ).toBe(false);
    await member.screenshot({ path: info.outputPath('reader.png') });
    await asset.getByRole('link').click();
    const compare = member.getByTestId('reading-analysis');
    await compare.getByRole('button', { name: /固定本页对照|Pin page/ }).click({ timeout: 25000 });
    await expect(compare.getByTestId('reference-page')).toBeVisible();
    const other = await actor(
      page,
      browser,
      ['model.e2et_order.read', 'e2et.order.read'],
      'all',
      false,
    );
    try {
      await post(request, adminApi, { ...policy, revision: 1, subject: other.roleCode });
      await expect(member.getByTestId('reader-shield')).toBeVisible({ timeout: 15000 });
      await expect(compare).toHaveCount(0);
      await member.goBack();
      await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
      await other.page.goto('/home?workspace=analysis');
      const second = other.page.getByTestId('analysis-center');
      await second.getByRole('searchbox').fill(code);
      const separate = second.getByTestId('asset-report-' + pid);
      await expect(separate.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
      await separate.getByRole('link').click();
      await expect(other.page.getByRole('heading', { name: new RegExp(code) })).toBeVisible();
    } finally {
      await other.context.close();
    }
    await center.getByTestId('center-refresh').click();
    await expect(center.getByRole('status')).toContainText(/没有匹配|No matching/);
    await expect(asset).toHaveCount(0);
    await member.goto('/reports/view/' + pid);
    await expect(
      member.getByRole('alert').filter({ hasText: /报表不可用|Check publication/ }),
    ).toBeVisible();
    await member.goto('/home?workspace=analysis#manage');
    await expect(center.getByRole('alert')).toBeVisible();
    await expect(center.getByTestId('report-operations')).toHaveCount(0);
  } finally {
    await reader.context.close();
  }
});

const exploreUrl = '/home?workspace=analysis#explore';
async function exploreOrders(request: APIRequestContext) {
  const code = id();
  for (const [region, amount] of [
    ['North', 11],
    ['North', 29],
    ['South', 50],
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
  return code;
}
test('R5 model pivot reconciles D04 ranked tuples, drill, formulas, private plans, live dashboard and both report layouts', async ({
  page,
  request,
}, info) => {
  const code = await exploreOrders(request);
  await page.setViewportSize({ width: 1500, height: 1300 });
  await page.goto('/home?workspace=analysis');
  await page.getByRole('link', { name: /自助分析|^Explore$/ }).click({ timeout: 45000 });
  await command(page, /选择业务模型|Choose business model/).click();
  await page.getByLabel(/报表标题|Report title/).fill(code);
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
    ['status', 'columns'],
    ['amount', 'measures'],
  ]) {
    await page.getByTestId('field-e2et_order_' + f).dragTo(page.getByTestId('axis-' + a));
  }
  await command(page, /交换行列|Swap axes/).click();
  for (const [label, op] of [
    ['Orders', 'countRows'],
    ['Mean', 'derived'],
  ]) {
    await command(page, /新增计算指标|New calculation/).click();
    await page.getByLabel(/指标名称|Measure name/).fill(label);
    await page.getByLabel(/计算方式|Calculation/).selectOption(op);
    await command(page, /添加指标|Add measure/).click();
  }
  const run = command(page, /运行分析|Run analysis/),
    result = page.getByTestId('explore-result');
  await run.click();
  await expect(result).toContainText('Mean 30', { timeout: 20000 });
  await expect(result.getByRole('table')).toContainText('North');
  await page.screenshot({ path: info.outputPath('pivot.png'), fullPage: true });
  await result.getByRole('button', { name: '20', exact: true }).click();
  await expect(result.getByRole('table')).toContainText('29');
  await expect(result.getByRole('table')).toContainText('11');
  await expect(result.getByRole('table')).not.toContainText('50');
  await command(page, /返回汇总|Back to summary/).click();
  await expect(result).toContainText('Mean 30');
  await page.getByLabel('Top N').fill('1');
  await expect(result.getByRole('table')).not.toContainText('North');
  await expect(result.getByRole('table')).toContainText('South');
  await command(page, /柱状图|Bars/).click();
  await expect(result.locator('svg')).toBeVisible();
  await command(page, /保存方案|Save plan/).click();
  await expect(page.getByText(/方案已保存|Plan saved/)).toBeVisible();
  const file = page.waitForEvent('download');
  await command(page, /导出方案|Export plan/).click();
  const path = await (await file).path();
  expect(readFileSync(path, 'utf8')).not.toContain('North');
  await page.reload();
  await page.getByRole('button', { name: code }).click();
  await expect(page.getByLabel('Top N')).toHaveValue('1');
  await run.click();
  await expect(result.locator('svg')).toBeVisible();
  await command(page, /返回方案|Back to plans/).click();
  await page.getByLabel(/导入方案|Import plan/).setInputFiles(path);
  await run.click();
  await expect(result).toContainText('Mean 30');
  const link = page.getByRole('link', { name: /打开生成结果|Open result/ });
  for (const [label, kind] of [
    [/生成区块报表|Create Block/, 'block'],
    [/生成自由表格|Create CellGrid/, 'cellGrid'],
  ] as const) {
    await command(page, label).click();
    await page.getByTestId('confirm-conversion').click({ timeout: 15000 });
    await expect(link).toBeVisible({ timeout: 15000 });
    const pid = (await link.getAttribute('href'))!.split('/').pop();
    const dsl = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
    expect(dsl.layout.kind).toBe(kind);
    const paper = await post(request, '/api/report-definitions/paper', {
      trial: { code, dsl, parameters: {} },
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
    });
    const values = paper.pages.flatMap((p: { lines: { boxes: { raw: unknown }[] }[] }) =>
      p.lines.flatMap((l) => l.boxes.map((b) => Number(b.raw))),
    );
    expect(dsl.analysisOrder).toMatchObject({ direction: 'desc', top: 1 });
    expect(values).toEqual(expect.arrayContaining([50, 90, 30]));
    expect(values).not.toContain(40);
    expect(values).not.toContain(20);
    const reversed = await post(request, '/api/report-definitions/paper', {
      trial: {
        code,
        dsl: { ...dsl, analysisOrder: { ...dsl.analysisOrder, direction: 'asc' } },
        parameters: {},
      },
      options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
    });
    const ascending = reversed.pages.flatMap((p: { lines: { boxes: { raw: unknown }[] }[] }) =>
      p.lines.flatMap((line) => line.boxes.map((box) => Number(box.raw))),
    );
    expect(ascending).toEqual(expect.arrayContaining([20, 40, 90, 30]));
    expect(ascending).not.toContain(50);
  }
  await command(page, /生成个人看板|Create dashboard/).click();
  await expect(link).toHaveAttribute('href', /dashboards\/view/);
  await link.click();
  await page.waitForURL('**/dashboards/view/*');
  await expect(command(page, /刷新分析|Refresh analysis/)).toBeVisible({ timeout: 15000 });
  await expect(result).toContainText('Mean 30', { timeout: 20000 });
  await expect(result.locator('svg')).toBeVisible();
  await page.screenshot({ path: info.outputPath('dashboard.png'), fullPage: true });
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: 'South',
    e2et_order_amount: 70,
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
  await command(page, /刷新分析|Refresh analysis/).click();
  await expect(result).toContainText('Mean 40');
});
test('R5 shared dataset pins the revision and refuses a reader deep link, D03 private exploration and withdrawal', async ({
  page,
  browser,
  request,
}) => {
  const code = await exploreOrders(request);
  const document = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  document.title = code;
  const ds = document.datasets[0];
  ds.fields.push({ id: 'e2et_order_title', type: 'string', nullable: false, label: 'Title' });
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  ds.grain = ['e2et_order_amount'];
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'PUBLISH',
    recipe: { document, joins: [] },
  });
  await page.goto(exploreUrl);
  await command(page, /引用共享数据集|Use shared dataset/).click({ timeout: 30000 });
  await page.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await command(page, /开始分析|Start analysis/).click();
  await page.getByTestId('field-e2et_order_remark').getByRole('button').first().click();
  await page.getByTestId('field-e2et_order_amount').getByRole('button').last().click();
  const trial = page.waitForRequest((r) => r.url().endsWith('/api/report-definitions/trial'));
  await command(page, /运行分析|Run analysis/).click();
  const payload = (await trial).postDataJSON();
  expect(payload.dsl.datasets[0].source).toEqual({ kind: 'shared', code, version: 1 });
  await expect(page.getByTestId('explore-result')).toContainText('90');
  await test.step('R7 follow the total into its pinned shared recipe', async () => {
    const trace = page.getByTestId('explore-result').getByTestId('result-lineage');
    await trace.locator('summary').first().click();
    await expect(trace.getByTestId('lineage-focus')).toContainText('90');
    await expect(trace.getByTestId('lineage-inputs')).toContainText(code + ' v1');
    await expect(trace.getByTestId('trace-values')).toBeVisible();
    await expect(trace.getByTestId('trace-context')).toBeVisible();
    await trace.screenshot({ path: test.info().outputPath('steps.png') });
  });
  await page.screenshot({ path: test.info().outputPath('shared.png'), fullPage: true });
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read'],
    'all',
    false,
  );
  try {
    await reader.page.goto(exploreUrl);
    await expect(reader.page.getByTestId('analysis-center')).toContainText(/权限|unavailable/);
    await expect(reader.page.getByLabel(/导入方案|Import plan/)).toHaveCount(0);
    expect(
      (await reader.page.request.post('/api/report-definitions/trial', { data: payload })).status(),
    ).toBe(403);
  } finally {
    await reader.context.close();
  }
  const analyst = await actor(
    page,
    browser,
    ['report.analysis.explore', 'model.e2et_order.read', 'e2et.order.read', 'dashboard.read', 'dashboard.update'],
    'all',
    false,
    false,
  );
  const denied = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    const tab = analyst.page;
    await tab.goto(exploreUrl);
    await command(tab, /浏览业务目录|Browse business data/).click({ timeout: 30000 });
    const directory = tab.getByTestId('business-catalog');
    await directory.getByRole('searchbox').fill(code);
    await directory.getByRole('button', { name: /分析与问数|Analyze and ask/ }).click();
    await tab.getByTestId('field-e2et_order_remark').getByRole('button').first().click();
    await tab.getByTestId('field-e2et_order_amount').getByRole('button').last().click();
    await command(tab, /运行分析|Run analysis/).click();
    await expect(tab.getByTestId('explore-result')).toContainText('90', { timeout: 20000 });
    await expect(tab.getByTestId('prepare-reader')).toHaveCount(0);
    await expect(command(tab, /生成区块报表|Create Block|导出方案|Export plan/)).toHaveCount(0);
    await tab.getByLabel('Top N', { exact: true }).fill('1');
    await command(tab, /保存方案|Save plan/).click();
    await expect(tab.getByText(/方案已保存|Plan saved/)).toBeVisible();
    await tab.reload();
    await tab.getByRole('button', { name: code, exact: true }).click();
    await expect(tab.getByLabel('Top N', { exact: true })).toHaveValue('1');
    await tab.getByTestId('center-all').click();
    const hub = tab.getByTestId('analysis-center');
    await expect(hub.getByTestId('workspace-role')).toHaveText(/分析工作区|Analyst workspace/);
    await hub.getByRole('searchbox').fill(code);
    const matches = hub.getByTestId('discovery');
    await expect(matches.getByRole('link')).toHaveCount(2);
    await matches.getByTestId('source-match-' + code).click();
    await expect(directory.getByRole('searchbox')).toHaveValue(code);
    await command(tab, /返回搜索结果|Back to search results/).click();
    await expect(hub.getByRole('searchbox')).toHaveValue(code);
    await matches.getByTestId('saved-match-' + code).click();
    await expect(tab.getByLabel('Top N', { exact: true })).toHaveValue('1');
    await command(tab, /运行分析|Run analysis/).click();
    await expect(tab.getByTestId('explore-result')).toContainText('South');
    await expect(tab.getByTestId('explore-result')).not.toContainText('North');
    const answer = await post(tab.request, '/api/aurabot/v2/skill/execute', {
      skillName: 'chat-bi',
      params: { action: 'shared', sharedPlan: payload.dsl },
      idempotencyKey: randomUUID(),
    });
    const live = await post(tab.request, '/api/report-datasets/explore', payload);
    expect(answer.payload.groups).toEqual(live.groups);
    expect(answer.payload.totals).toEqual(live.totals);
    await tab.getByTestId('explore-result').scrollIntoViewIfNeeded();
    await tab.screenshot({ path: test.info().outputPath('explorer.png'), fullPage: true });
    for (const path of [
      '/api/report-definitions/trial',
      '/api/report-definitions',
      '/api/report-publications/' + code,
    ]) {
      expect((await tab.request.post(path, { data: payload })).status()).toBe(403);
    }
    await command(tab, /生成个人看板|Create dashboard/).click();
    const link = tab.getByRole('link', { name: /打开生成结果|Open result/ });
    const board = await tab.context().newPage();
    await board.goto((await link.getAttribute('href', { timeout: 15000 }))!);
    await expect(board.getByTestId('explore-result')).toContainText('South', { timeout: 30000 });
    await expect(board.getByTestId('explore-result')).not.toContainText('North');
    await board.close();
    const other = denied.page;
    await other.goto('/home?workspace=analysis');
    await expect(other.getByTestId('center-explore')).toHaveAttribute('aria-current', 'page');
    await expect(other.getByTestId('center-manage')).toHaveCount(0);
    await expect(other.getByText(/保存方案后|Saved plans can/)).toBeVisible();
    await expect(other.getByRole('button', { name: code, exact: true })).toHaveCount(0);
    const base = '/api/report-datasets/explore';
    const catalog = await other.request.get(base + '/published');
    expect(catalog.ok()).toBeTruthy();
    expect(await catalog.text()).not.toContain(code);
    const blocked = await other.request.post(base, { data: payload });
    expect(blocked.status()).toBe(403);
    await post(request, catalogApi, { code, expected: 1, action: 'WITHDRAW' });
    await command(tab, /运行分析|Run analysis/).click();
    await expect(tab.getByTestId('explore-result')).toHaveCount(0);
    await expect(tab.getByText(/操作失败|Check fields/)).toBeVisible();
  } finally {
    await analyst.context.close();
    await denied.context.close();
  }
});

async function regionView(page: Page, code: string, title: string, quick = false) {
  await page.setViewportSize({ width: 1500, height: 1300 });
  await page.goto('/home?workspace=analysis');
  await page.getByRole('link', { name: quick ? /快速制表|Quick report/ : /自助分析|^Explore$/ }).click({ timeout: 45000 });
  await command(page, /选择业务模型|Choose business model/).click();
  await page.getByLabel(/报表标题|Report title/).fill(title);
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
}
test('R8 compose a live exploration, reuse, present, rotate, refresh, reflow and run a published report', async ({
  page,
  request,
}, info) => {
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
  const fitWidth=paperTile.getByRole('button',{name:/适宽|Fit width/});
  await expect(fitWidth).toBeVisible();
  await screen.screenshot({ path: info.outputPath('expanded-paper.png') });
  await fitWidth.click();
  await expect(paperTile.getByRole('button',{name:'100%'})).toBeVisible();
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
});

test('R8 plus shared versions, rules, mobile, concurrent merge and live model push', async ({
  page,
  request,
}, info) => {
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
});

test('R8 editors resolve conflicting titles and serialize simultaneous updates from two accounts', async ({
  browser,
  page,
  request,
}, info) => {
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
});

for (const block of [true, false])
  test(
    'R10 ' +
      (block ? 'Block' : 'CellGrid') +
      ' designs linked entry, checks a workbook, locates issues and posts both areas',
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
    },
  );

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test('R10 rollback a customer and its first order on failure of the last detail', async ({
    request,
  }) => {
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
  });

async function mapOrder(
  request: APIRequestContext,
  code: string,
  region: string,
  district: string,
  amount: number,
  qty = 1,
) {
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: region,
    e2et_order_desc: district,
    e2et_order_amount: amount,
    e2et_order_qty: qty,
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
}
for (const kind of ['block', 'cellgrid'])
  test(
    'R11 ' + kind + ' drills Census boundaries, identifies a wrong parent and reconciles values',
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
    },
  );

test('R11 reconciles distinct directed endpoints in one category and excludes out-of-range values', async ({
  page,
  request,
}, info) => {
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
});

async function readerBoard(request: APIRequestContext, pid: string) {
  const title = id();
  const board = await post(request, '/api/dashboards', {
    title,
    scope: 'global',
    widgets: [],
    layoutConfig: {
      columns: 12,
      rowHeight: 60,
      screen: {
        version: 1,
        ratio: 'wide',
        theme: 'ink',
        rotate: 0,
        refresh: 0,
        filter: '',
        choices: '',
        slides: [
          {
            title,
            items: [
              {
                source: 'report',
                ref: pid,
                publication: 1,
                title,
                field: '',
                x: 40,
                y: 40,
                w: 900,
                h: 510,
                locked: false,
              },
            ],
          },
        ],
      },
    },
  });
  await post(request, '/api/dashboards/' + board.pid + '/publish', {});
  return '/dashboards/view/' + board.code;
}

test('A04 two self-scoped readers consume one published pivot without its private source', async ({
  page,
  browser,
  request,
}, info) => {
  test.setTimeout(180000);
  const code = id();
  const setup = async (region: string, amount: number) => {
    const user = await actor(
      page,
      browser,
      [
        'model.e2et_order.create',
        'model.e2et_order.read',
        'e2et.order.read',
        'e2et.order.manage',
        'dashboard.read',
      ],
      'self',
      false,
    );
    await post(user.page.request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
    expect(user.permissions).not.toContain('report.definition.manage');
    return user;
  };
  const first = await setup('North', 183),
    second = await setup('South', 272);
  try {
    await regionView(page, code, code);
    await expect(page.getByTestId('explore-result')).toContainText('455');
    await page.getByTestId('prepare-reader').click();
    await page.getByRole('link', { name: /打开生成结果|Open result/ }).click();
    await page.waitForURL('**/report-designer/*');
    const pid = page.url().split('/').pop()!;
    const panel = page.getByTestId('publication');
    await panel.locator(':scope > summary').click({ timeout: 30000 });
    await panel.getByRole('textbox').fill('*');
    await panel.getByRole('button', { name: /发布当前版本|Publish revision/ }).click();
    await expect(panel).toContainText('#1', { timeout: 10000 });
    const definition = '/api/report-definitions/' + pid;
    const source = await jobStatus(request, definition);
    const title = 'Draft ' + id();
    const draft = { revision: source.version, title, dsl: { ...source.dsl, title } };
    expect((await request.put(definition, { data: draft })).ok()).toBeTruthy();
    const board = await readerBoard(request, pid);
    const consume = async (member: Page, own: string, amount: number, hidden: string) => {
      await member.goto('/home?workspace=analysis');
      await member.getByTestId('center-views').click({ timeout: 30000 });
      await member.getByRole('searchbox').fill(code);
      const projection = member.waitForResponse((r) => r.url().endsWith('/exploration'), {
        timeout: 25000,
      });
      await member
        .getByTestId('asset-report-' + pid)
        .getByRole('link')
        .click();
      const response = await projection;
      expect(response.ok()).toBeTruthy();
      const data = (await response.json()).data;
      expect(data.groups).toEqual([{ key: [own], values: { m0: amount } }]);
      expect(data.totals).toEqual({ m0: amount });
      expect(JSON.stringify(data)).not.toMatch(
        new RegExp(hidden + '|e2et_order_title|' + code + '|modelCode|filters'),
      );
      const view = member.getByTestId('published-analysis');
      await expect(view).toContainText(own);
      await expect(view).not.toContainText(hidden);
      await view.getByRole('button', { name: /柱状图|^Bar$/ }).click();
      await expect(view.locator('[data-mark]').first()).toHaveAttribute(
        'aria-label',
        new RegExp(own + '.*' + amount),
      );
      await expect(member.getByTestId('publication')).toHaveCount(0);
      await expect(member.getByTestId('prepare-reader')).toHaveCount(0);
      await expect(member.getByRole('heading', { name: new RegExp(code + '.*v1') })).toBeVisible();
      expect((await member.request.get(definition)).status()).toBe(403);
      expect(
        (await member.request.put(definition, { data: { ...draft, revision: 2 } })).status(),
      ).toBe(403);
      expect(
        (
          await member.request.post('/api/report-definitions', {
            data: { code: id(), title, dsl: source.dsl },
          })
        ).status(),
      ).toBe(403);
      expect(
        (
          await member.request.post('/api/report-definitions/trial', {
            data: { code: id(), dsl: source.dsl, parameters: {} },
          })
        ).status(),
      ).toBe(403);
      return new URL(response.url()).pathname;
    };
    const path = await consume(first.page, 'North', 183, 'South');
    await first.page.screenshot({ path: info.outputPath('reader.png') });
    await consume(second.page, 'South', 272, 'North');
    expect((await second.page.request.get(path)).status()).toBe(404);
    await second.page.goto(board);
    await second.page.getByTestId('screen-open').click();
    const view = second.page.getByTestId('published-analysis');
    await expect(view).toContainText('272', { timeout: 20000 });
    await expect(view).not.toContainText('North');
    await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
    await Promise.all(
      [first.page, second.page].map((p) =>
        expect(p.getByTestId('reader-shield')).toBeVisible({ timeout: 9500 }),
      ),
    );
    expect((await first.page.request.get(path)).ok()).toBeFalsy();
    await first.page.reload();
    await expect(
      first.page.getByRole('alert').filter({ hasText: /报表不可用|Check publication/ }),
    ).toBeVisible();
  } finally {
    await first.context.close();
    await second.context.close();
  }
});

test('A05 open CellGrid snapshot and dashboard lose access within ten seconds and stay closed on reconnect', async ({
  page,
  browser,
  request,
}, info) => {
  test.setTimeout(150000);
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const grants = [
    'model.e2et_order.read',
    'e2et.order.read',
    'report.export.execute',
    'dashboard.read',
  ];
  const reader = await actor(page, browser, grants, 'all', false);
  const peer = await actor(page, browser, grants, 'all', false);
  try {
    const tab = reader.page,
      client = tab.request;
    const folder = id();
    await post(request, adminApi, { action: 'MOVE', folder, pid, revision: 0 });
    const policy = {
      action: 'POLICY',
      folder,
      revision: 0,
      kind: 'role',
      subject: reader.roleCode,
      print: true,
      share: false,
      export: true,
      entry: false,
      schedule: false,
    };
    await post(request, adminApi, policy);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    const board = await readerBoard(request, pid);
    const link = '/reports/view/' + pid;
    await tab.goto(link);
    const run = await sealBlock(tab);
    const base = '/api/report-runs/' + run.runId;
    const file = await client.post(base + '/exports?format=pdf', {
      headers: { 'Idempotency-Key': id() },
    });
    const job = (await file.json()).data.jobId;
    await expect
      .poll(async () => (await jobStatus(client, '/api/report-jobs/' + job)).state, {
        timeout: 20000,
      })
      .toBe('SUCCEEDED');
    const url = '/api/report-artifacts/' + job + '/content';
    expect((await client.get(url)).ok()).toBeTruthy();
    const screen = await reader.context.newPage();
    await screen.goto(board);
    await screen.getByTestId('screen-open').click({ timeout: 30000 });
    await expect(screen.getByTestId('screen-report')).toBeVisible({ timeout: 20000 });
    await screen.screenshot({ path: info.outputPath('before.png') });
    const begin = Date.now();
    await post(request, adminApi, { ...policy, revision: 1, subject: peer.roleCode });
    await Promise.all(
      [tab, screen].map((p) =>
        expect(p.getByTestId('reader-shield')).toBeVisible({ timeout: 9500 }),
      ),
    );
    const elapsed = Date.now() - begin;
    expect(elapsed).toBeLessThan(10000);
    info.annotations.push({ type: 'revoke-ms', description: String(elapsed) });
    await expect(tab.getByTestId('report-runtime')).toHaveCount(0);
    await expect(screen.getByTestId('big-screen-mode')).toHaveCount(0);
    await screen.screenshot({ path: info.outputPath('shield.png') });
    for (const path of [url, base + '/access', base + '/pages/1', base + '/print'])
      expect((await client.get(path)).ok()).toBeFalsy();
    await peer.page.goto(link);
    await sealBlock(peer.page);
    await peer.context.setOffline(true);
    await expect(peer.page.getByTestId('reader-shield')).toBeVisible();
    await expect(peer.page.getByTestId('sealed-preview')).toHaveCount(0);
    await post(request, adminApi, { ...policy, revision: 2 });
    await peer.context.setOffline(false);
    await expect(peer.page.getByTestId('reader-shield')).toContainText(/重新打开|Reopen/);
    await expect(peer.page.getByTestId('report-runtime')).toHaveCount(0);
    await peer.page.goto(link);
    await expect(
      peer.page.getByRole('alert').filter({ hasText: /报表不可用|Check publication/ }),
    ).toBeVisible();
  } finally {
    await reader.context.close();
    await peer.context.close();
  }
});

async function publishGroupedOrders(
  request: APIRequestContext,
  code: string,
  area: string,
  time: string,
  value: string,
) {
  const document = block({ kind: 'model', modelCode: 'e2et_order' }, area, value);
  document.title = code;
  const ds = document.datasets[0];
  ds.fields[0].label = '区域';
  ds.fields[1].label = '原值';
  ds.fields.push(
    { id: time, type: 'string', label: '月份', nullable: false },
    { id: 'e2et_order_title', type: 'string', label: '批次', nullable: false },
  );
  ds.grain = [area, time];
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  const detail = structuredClone(ds);
  detail.id = 'lines';
  document.datasets.push(detail);
  document.measures.push({
    ...document.measures[0],
    id: 'paid',
    dataset: 'lines',
    label: '实付',
  });
  const recipe = {
    document,
    joins: [
      {
        dataset: 'lines',
        keys: [
          { master: area, detail: area },
          { master: time, detail: time },
        ],
        unique: true,
        rejectOrphans: true,
        fillZero: false,
      },
    ],
    steps: [
      { kind: 'clean', field: area, op: 'trim' },
      {
        kind: 'group',
        keys: [area, time],
        metrics: [{ id: 'sales', op: 'sum', field: 'paid', label: '金额' }],
      },
    ],
  };
  await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
  return recipe;
}

test('F05 replays joined, cleaned and grouped orders in the selected month and region', async ({
  request,
}) => {
  const code = id(),
    area = 'e2et_order_remark',
    value = 'e2et_order_amount',
    time = 'e2et_order_desc';

  for (const [region, amount] of [
    ['North', 183],
    ['South', 272],
  ] as const) {
    for (const [month, n] of [
      ['2026-03', amount],
      ['2026-02', amount + 50],
    ]) {
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_remark: region,
        e2et_order_desc: month,
        e2et_order_amount: n,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      });
    }
  }
  const recipe = await publishGroupedOrders(request, code, area, time, value);
  const shape = await post(request, catalogApi + '/preflight', recipe);
  const sources = await post(request, '/api/report-portal/follow-up', {
    action: 'LIST',
    page: 1,
    dataset: {
      source: { kind: 'shared', code, version: 1 },
      fields: shape.fields,
      grain: shape.grain,
      filters: [
        { field: area, operator: 'eq', value: { kind: 'literal', value: 'North' } },
        { field: time, operator: 'eq', value: { kind: 'literal', value: '2026-03' } },
      ],
      _trace: { field: 'sales', op: 'sum' },
    },
  });
  expect(sources[0]._proof).toMatchObject({ origins: 1, effects: 2, selected: 1 });
  expect(sources[0]._proof.reconciled == null).toBeTruthy();
  expect(sources[0]._proof.stages.map((stage: {kind: string}) => stage.kind))
    .toEqual(['main', 'join', 'source', 'clean', 'group', 'scope']);
  expect(sources[0]._origin).toBe(sources[1]._origin);
  expect(sources).toHaveLength(2);
  for (const row of sources) {
    expect(row).toMatchObject({
      _readOnly: true,
      _total: '183',
      _impact: '183',
      _evidence: 'MARGINAL',
    });
    expect(row).not.toHaveProperty('pid');
  }
});

if (process.env.REPORT_SHARED_LIVE === '1')
  test('P1 B01 shared recipe through Agent D04 ranked review, pivot, two layouts, two restricted readers and withdrawal', async ({
    request,
    page,
    browser,
  }, info) => {
    test.setTimeout(240000);
    const code = id(),
      area = 'e2et_order_remark',
      value = 'e2et_order_amount',
      time = 'e2et_order_desc';
    const create = async (region: string, amount: number) => {
      const u = await actor(
        page,
        browser,
        [
          'model.e2et_order.create',
          'model.e2et_order.read',
          'e2et.order.read',
          'e2et.order.manage',
          'dashboard.read',
        ],
        'self',
        false,
      );
      expect(u.permissions).not.toContain('report.definition.manage');
      for (const [month, n] of [
        ['2026-03', amount],
        ['2026-02', amount + 50],
      ]) {
        await post(u.page.request, '/api/dynamic/e2et_order/create', {
          e2et_order_title: code,
          e2et_order_remark: region,
          e2et_order_desc: month,
          e2et_order_amount: n,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
          e2et_order_urgent: false,
        });
      }
      return u;
    };
    const north = await create('North', 183),
      south = await create('South', 272);
    try {
      const recipe = await publishGroupedOrders(request, code, area, time, value);
      const {chat,ask}=await sharedChat(page,code);
      await ask.fill('按区域看看情况');
      await ask.press('Enter');
      await chat
        .getByRole('button', { name: /手动指定口径|Specify manually/ })
        .click({ timeout: 35000 });
      await expect(chat.getByTestId('ask-confirm')).toBeDisabled();
      await ask.fill('2026年3月各区域的订单数');
      const turn = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
      await ask.press('Enter');
      const suggestion = await (await turn).json();
      expect(suggestion.data.payload.tokens).toBeGreaterThan(0);
      await expect(chat.getByTestId('ask-axis')).toHaveValue(area);
      await expect(chat.getByTestId('ask-op')).toHaveValue('count');
      await expect(chat.getByTestId('ask-from')).toHaveValue('2026-03-01');
      await chat.getByTestId('ask-op').selectOption('sum');
      await chat.getByTestId('ask-field').selectOption('sales');
      await expect(chat.getByTestId('ask-until')).toHaveValue('2026-04-01');
      await chat.getByTestId('ask-sort').selectOption('desc');
      await chat.getByTestId('ask-top').fill('1');
      await chat.getByTestId('shared-review').screenshot({ path: info.outputPath('review.png') });
      const executed = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
      await chat.getByTestId('ask-confirm').click();
      const response = await executed,
        params = response.request().postDataJSON().params;
      expect(response.ok(), (await response.text()).slice(0, 280)).toBeTruthy();
      const answer = (await response.json()).data.payload;
      expect(answer.digest).toBeTruthy();
      expect(answer.analysisOrder).toEqual(params.sharedPlan.analysisOrder);
      expect(answer.analysisOrder).toMatchObject({top:1,direction:'desc',measure:'answer'});
      expect(answer.source).toEqual({ kind: 'shared', code, version: 1 });
      expect(answer.totals.answer).toBe(455);
      expect(answer.totals.sampleCount).toBe(2);
      expect(
        answer.groups
          .map((g: { key: string[]; values: { answer: number } }) => [g.key[0], g.values.answer])
          .sort(),
      ).toEqual([
        ['South', 272],
      ]);
      await expect(chat.getByTestId('explore-result')).toContainText('455');
      const trial = page.waitForResponse((r) => r.url().endsWith('/report-definitions/trial'));
      await chat.getByRole('button', { name: /运行分析|Run analysis/ }).click();
      const pivot = (await (await trial).json()).data;
      expect(pivot.groups).toEqual(answer.groups);
      expect(pivot.totals).toEqual(answer.totals);
      const table = chat.getByTestId('explore-result').getByRole('table');
      await expect(table).toContainText('South');
      await expect(table).not.toContainText('North');
      await chat.getByRole('button', { name: /生成个人看板|Create dashboard/ }).click();
      const href = await chat.getByRole('link', { name: /打开生成结果|Open result/ }).getAttribute('href', { timeout: 15000 });
      const board = await page.context().newPage();
      await board.goto(href!);
      const result = board.getByTestId('explore-result');
      await expect(result).toContainText('455', { timeout: 30000 });
      await expect(result.getByRole('table')).toContainText('272');
      await expect(result.getByRole('table')).not.toContainText('North');
      await board.close();
      const published: string[] = [];
      for (const label of [
        /发布只读分析|Publish read-only/,
        /生成区块报表|Create Block/,
        /生成自由表格|Create CellGrid/,
      ]) {
        const readerOnly = label.source.includes('Publish read-only');
        const created = page.waitForResponse(
          (r) => r.request().method() === 'POST' && (readerOnly
            ? r.url().endsWith('/report-definitions')
            : r.url().endsWith('/report-analysis/convert') && !!r.request().postDataJSON().token),
        );
        await chat.getByRole('button', { name: label }).click();
        if (!readerOnly) await chat.getByTestId('confirm-conversion').click();
        const saved = await created;
        const input = saved.request().postDataJSON()[readerOnly ? 'dsl' : 'target'];
        expect(input.datasets[0]).toEqual(params.sharedPlan.datasets[0]);
        expect(input.measures).toEqual(params.sharedPlan.measures);
        if (!input.readerView) {
          expect(input.analysisOrder).toMatchObject({ top: 1, direction: 'desc', measure: 'answer' });
          const paper = await post(request, '/api/report-definitions/paper', {
            trial: { code, dsl: input, parameters: {} },
            options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
          });
          const raw = paper.pages.flatMap((p: { lines: { boxes: { raw: unknown }[] }[] }) =>
            p.lines.flatMap((l) => l.boxes.map((b) => String(b.raw))),
          );
          expect(raw).toEqual(expect.arrayContaining(['South', '272', '455']));
          expect(raw).not.toContain('North');
          expect(raw).not.toContain('183');
        }
        const pid = (await saved.json()).data.pid;
        await post(request, '/api/report-publications/' + pid, {
          action: 'PUBLISH',
          expected: 0,
          revision: 1,
          role: '*',
        });
        published.push(pid);
      }
      for (const pid of published.slice(1)) {
        const response = await request.post('/api/report-schedules/runtime', {
          headers: { 'Idempotency-Key': id() },
          data: {
            input: { pid, revision: 1, publication: 1, parameters: {} },
            zone: 'UTC', format: 'xlsx', firstAt: new Date().toISOString(),
          },
        });
        expect(response.ok(), (await response.text()).slice(0, 220)).toBeTruthy();
        const subscription = (await response.json()).data;
        const job = async () => (await (await request.get('/api/report-runs?pid='+pid)).json())
          .data.find((run: {subscriptionId: string}) => run.subscriptionId === subscription);
        await expect.poll(async () => (await job())?.state, {timeout:45000}).toBe('SUCCEEDED');
        const file = await request.get('/api/report-artifacts/'+(await job()).jobId+'/content');
        expect(file.ok()).toBeTruthy();
        const XLSX = await import('xlsx');
        const book = XLSX.read(await file.body(), {type:'buffer'});
        const rows = book.SheetNames.map(name=>XLSX.utils.sheet_to_csv(book.Sheets[name])).join('\n');
        for (const expected of ['South','455','272']) expect(rows).toContain(expected);
        for (const hidden of ['North','183','322','233']) expect(rows).not.toContain(hidden);
      }
      await ask.fill('只看片区=North');
      await ask.press('Enter');
      await expect(chat.getByTestId('ask-top')).toHaveValue('1');
      await expect(chat.getByTestId('ask-from')).toHaveValue('2026-03-01');
      const follow = page.waitForResponse(r=>r.url().endsWith('/skill/execute'));
      await chat.getByTestId('ask-confirm').click();
      expect((await (await follow).json()).data.payload.totals.answer).toBe(183);
      await ask.fill('为什么下降');
      await ask.press('Enter');
      await expect(chat.getByTestId('ask-confirm')).toHaveCount(0);
      await expect(chat.getByTestId('shared-question').getByRole('alert')).toBeVisible();
      await ask.fill('清除筛选');
      await ask.press('Enter');
      const cleared = page.waitForResponse(r=>r.url().endsWith('/skill/execute'));
      await chat.getByTestId('ask-confirm').click();
      expect((await (await cleared).json()).data.payload.totals.answer).toBe(455);
      const runs: { api: APIRequestContext; run: string; isView: boolean }[] = [];
      for (const [user, own, hidden] of [
        [north, '183', '272'],
        [south, '272', '183'],
      ] as const) {
        const tab = user.page,
          api = tab.request;
        const denied = await api.post('/api/aurabot/v2/skill/execute', {
          data: { skillName: 'chat-bi', params, idempotencyKey: randomUUID() },
        });
        expect(denied.status()).toBe(403);
        for (const [i, pid] of published.entries()) {
          await tab.goto('/reports/view/' + pid);
          if (i === 0) {
            const view = tab.getByTestId('published-analysis');
            await expect(view).toContainText(own, { timeout: 30000 });
            await expect(view).not.toContainText(hidden);
            const verified = tab.waitForResponse((r) => r.url().endsWith('/skill/execute'));
            await view.getByTestId('verify-reader').click();
            const receipt = await verified;
            expect(receipt.ok(), (await receipt.text()).slice(0, 220)).toBeTruthy();
            const data = (await receipt.json()).data.payload;
            expect(data.totals.m0).toBe(Number(own));
            expect(data.totals.m1).toBe(1);
            expect(data.groups[0].key).toEqual([own === '183' ? 'North' : 'South']);
            expect(data.groups).toHaveLength(1);
            expect(JSON.stringify(data)).not.toContain('e2et_order');
            runs.push({
              api,
              run: receipt.request().postDataJSON().params.readerRun,
              isView: true,
            });
          } else {
            const job = await sealBlock(tab);
            runs.push({ api, run: job.runId, isView: false });
            const sheet = tab.getByTestId('sealed-preview');
            await expect(sheet).toContainText(own);
            await expect(sheet).not.toContainText(hidden);
            await expect(sheet).toContainText(own === '183' ? 'North' : 'South');
            await expect(sheet.getByText('1', { exact: true }).first()).toBeVisible();
          }
        }
      }
      const changed = structuredClone(recipe);
      changed.steps[1].metrics![0].id = 'netSales';
      await post(request, catalogApi, { code, expected: 1, action: 'PUBLISH', recipe: changed });
      const [inspection] = await Promise.all([
        page.waitForResponse(
          (response) => response.url().endsWith(catalogApi + '/' + code + '/2/check'),
          { timeout: 30000 },
        ),
        chat.getByRole('button', { name: /检查新版本|Check version/ }).click(),
      ]);
      expect(inspection.ok()).toBeTruthy();
      await expect(chat.getByText(/(字段已变更|Rebind changed fields).*金额/)).toBeVisible();
      for (const { api, run } of runs) {
        const sealed = await api.get('/api/report-runs/' + run + '/pages/1');
        expect(sealed.ok()).toBeTruthy();
        expect(await sealed.text()).toContain(api === north.page.request ? '183' : '272');
      }
      await post(request, catalogApi, { code, expected: 2, action: 'WITHDRAW' });
      for (const { api, run, isView } of runs) {
        expect((await api.get('/api/report-runs/' + run + '/pages/1')).ok()).toBeFalsy();
        if (isView)
          expect(
            (
              await api.post('/api/aurabot/v2/skill/execute', {
                data: {
                  skillName: 'chat-bi',
                  params: { action: 'shared', readerRun: run },
                  idempotencyKey: randomUUID(),
                },
              })
            ).ok(),
          ).toBeFalsy();
      }
      expect(
        (
          await request.post('/api/aurabot/v2/skill/execute', {
            data: { skillName: 'chat-bi', params, idempotencyKey: randomUUID() },
          })
        ).ok(),
      ).toBeFalsy();
      expect(
        (
          await request.post('/api/report-definitions/trial', {
            data: { code, dsl: params.sharedPlan },
          })
        ).ok(),
      ).toBeFalsy();
    } finally {
      await north.context.close();
      await south.context.close();
    }
  });

async function sealedLineage(request: APIRequestContext, run: string) {
  const response = await request.get('/api/report-runs/' + run + '/lineage');
  expect(response.status(), (await response.text()).slice(0, 200)).toBe(200);
  return (await response.json())
    .data as import('../../../app/plugins/core-designer/components/report-designer/contract/lineage').Graph;
}

test('P1 B02 sealed branch reads, scoped cross-sheet coordinates and shared chart provenance', async ({
  page,
  request,
}, info) => {
  const code = await exploreOrders(request);
  const region = 'e2et_order_remark',
    amount = 'e2et_order_amount';
  const document = block({ kind: 'model', modelCode: 'e2et_order' }, region, amount);
  document.title = code;
  const ds = document.datasets[0];
  ds.fields.push({ id: 'e2et_order_title', type: 'string', nullable: false, label: 'Batch' });
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  ds.grain = [amount];
  await post(request, catalogApi, {
    code,
    expected: 0,
    action: 'PUBLISH',
    recipe: { document, joins: [] },
  });
  const checked = (await (await request.get(catalogApi + '/' + code + '/1/check')).json()).data;
  const doc = structuredClone(document);
  doc.datasets = [
    {
      id: 'orders',
      fields: checked.fields,
      grain: checked.grain,
      orderBy: [],
      filters: [],
      source: { kind: 'shared', code, version: 1 },
    },
  ];
  doc.charts = [{ ...load('charts.block').charts[0], levels: [region], dataset: 'orders' }];
  const ref = (cell: string) => ({
    kind: 'cell',
    cell,
    columnMode: 'relative',
    rowMode: 'relative',
  });
  const dimension = { kind: 'dimension', field: region, expand: 'down', order: 'asc' };
  const grid = (position: number, items: [string, object][]) => ({
    kind: 'cellGrid',
    dataset: 'orders',
    sheet: { name: position ? 'Source' : 'Result', position },
    rows: [{ id: 'r' + position, heightMm: 9 }],
    columns: items.map(([id]) => ({ id: 'col' + id, widthMm: 34 })),
    freeze: { rows: 0, columns: 0 },
    repeatHeaderRows: 0,
    merges: [],
    cells: items.map(([id, content], i) => ({
      id,
      content,
      row: 'r' + position,
      column: 'col' + id,
      style: i ? 'money' : 'note',
      scope: {
        left: i ? { mode: 'explicit', cell: items[0][0] } : { mode: 'none' },
        top: { mode: 'none' },
      },
    })),
  });
  const source = grid(1, [
    ['groupB', dimension],
    ['salesB', { kind: 'measure', measure: 'amount' }],
    ['highB', { kind: 'number', value: '77' }],
    ['lowB', { kind: 'number', value: '77' }],
  ]);
  const result = grid(0, [
    ['groupA', dimension],
    [
      'decision',
      {
        kind: 'formula',
        expr: {
          kind: 'if',
          condition: {
            kind: 'binary',
            op: 'gt',
            left: ref('salesB'),
            right: { kind: 'number', value: '45' },
          },
          then: ref('highB'),
          else: ref('lowB'),
        },
      },
    ],
  ]);
  doc.layout = { ...result, tabs: [{ layout: source, page: doc.page }] };
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const job = await sealBlock(page);
  const graph = await sealedLineage(request, job.runId);
  expect(graph.instances?.truncated).toBe(false);
  const entries = graph.instances!.instances!;
  const decisions = entries.filter((v) => v.target === 'decision');
  expect(decisions).toHaveLength(2);
  const nodes = graph.nodes!;
  function ancestry(target: string) {
    const seen = new Set([nodes.findIndex((v) => v.target === target)]);
    for (const index of seen) for (const next of nodes[index].inputs ?? []) seen.add(next);
    return [...seen].map((i) => nodes[i]);
  }
  for (const target of ['regional', 'decision'])
    expect(ancestry(target)).toContainEqual(expect.objectContaining({ shared: code, version: 1 }));
  expect(ancestry('decision').map((v) => v.target)).toEqual(
    expect.arrayContaining(['highB', 'lowB', 'salesB']),
  );
  const sealed = page.getByTestId('sealed-preview'),
    trace = sealed.getByTestId('result-lineage');
  await trace.locator('summary').first().click();
  const cells = sealed.locator('[data-source="decision"]');
  await expect(cells).toHaveCount(2);
  for (const [i, v] of decisions.entries()) {
    expect(entries[v.parents![0]]).toMatchObject({ target: 'groupA', row: i + 1 });
    expect(v.reads!.map((j) => entries[j].target)).toEqual(['salesB', i ? 'highB' : 'lowB']);
    expect(v.reads!.map((j) => entries[j].row)).toEqual([i + 1, i + 1]);
    await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
    await expect(cells.nth(i)).toContainText('77');
    await cells.nth(i).click();
    const trail = trace.getByTestId('instance-trail');
    await expect(trail.locator('select')).toHaveValue(String(entries.indexOf(v)));
    for (const address of ['2!C1', '2!D1'])
      await expect(trail.getByTestId('instance-possible')).toContainText(address);
    await expect(trail.getByTestId('instance-reads')).toContainText(i ? '2!C1' : '2!D1');
    await expect(trail.getByTestId('instance-reads')).not.toContainText(i ? '2!D1' : '2!C1');
    await trail.screenshot({ path: info.outputPath('branch-' + i + '.png') });
  }
  await post(request, catalogApi, {
    code,
    expected: 1,
    action: 'PUBLISH',
    recipe: { document, joins: [] },
  });
  expect(await sealedLineage(request, job.runId)).toEqual(graph);
  await post(request, catalogApi, { code, expected: 2, action: 'WITHDRAW' });
  expect((await request.get('/api/report-runs/' + job.runId + '/lineage')).ok()).toBeFalsy();
});

test('P1 B02 truncates only the provenance of a 130-row reduction', async ({
  page,
  request,
}, info) => {
  const { code } = await sequenceFixture(request, 130);
  const doc = reductionFixture(code);
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const job = await sealBlock(page);
  const graph = await sealedLineage(request, job.runId);
  expect(graph.instances?.truncated).toBe(true);
  const total = graph.instances!.instances!.find((v) => v.target === 'allRows')!;
  expect(total.truncated).toBe(true);
  expect(total.reads).toHaveLength(128);
  const sealed = page.getByTestId('sealed-preview'),
    trace = sealed.getByTestId('result-lineage');
  await trace.locator('summary').first().click();
  await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
  const cell = sealed.locator('[data-source="allRows"]');
  await expect(cell).toContainText('130');
  await cell.click();
  const trail = trace.getByTestId('instance-trail');
  await expect(trail.getByRole('status')).toContainText(/上限|limit/);
  await expect(trail.getByText(/此实例的依赖已截断|This instance was truncated/)).toBeVisible();
  await trail.getByRole('status').screenshot({ path: info.outputPath('cap.png') });
});

function reductionFixture(code: string) {
  const doc = block({ kind: 'namedQuery', queryCode: code, args: [] }, 'seq', 'amount');
  doc.datasets[0].fields[0].type = 'integer';
  const none = { mode: 'none' },
    scope = { left: none, top: none };
  const ref = { kind: 'cell', cell: 'detail', columnMode: 'absolute', rowMode: 'absolute' };
  doc.layout = {
    kind: 'cellGrid',
    dataset: 'orders',
    freeze: { rows: 0, columns: 0 },
    repeatHeaderRows: 0,
    merges: [],
    rows: ['summary', 'line'].map((id) => ({ id, heightMm: 8 })),
    columns: ['a', 'b'].map((id) => ({ id, widthMm: 32 })),
    cells: [
      {
        id: 'allRows',
        row: 'summary',
        column: 'b',
        style: 'total',
        scope,
        content: {
          kind: 'formula',
          expr: { kind: 'reduce', op: 'sum', over: { kind: 'range', start: ref, end: ref } },
        },
      },
      {
        id: 'sequence',
        row: 'line',
        column: 'a',
        style: 'note',
        scope,
        content: { kind: 'dimension', field: 'seq', expand: 'down', order: 'asc' },
      },
      {
        id: 'detail',
        row: 'line',
        column: 'b',
        style: 'money',
        scope: { left: { mode: 'explicit', cell: 'sequence' }, top: none },
        content: { kind: 'measure', measure: 'amount' },
      },
    ],
  };
  return doc;
}
for (const mode of ['block', 'cellGrid']) {
  test(
    'P1 B03 ' + mode + ' compare, recheck and undo measure repairs',
    async ({ page, request, browser }, info) => {
      const { code, record } = await sequenceFixture(request, 4);
      const doc = reductionFixture(code);
      doc.parameters = [
        { id: 'batch', kind: 'text', label: 'Batch', required: true, input: 'user', default: code },
      ];
      if (mode === 'block')
        doc.layout = {
          kind: 'block',
          blocks: [
            {
              kind: 'groupedTable',
              id: 'grouped',
              dataset: 'orders',
              repeatHeader: true,
              grandTotal: true,
              groups: [{ field: 'seq', subtotal: true }],
              measures: ['amount'],
            },
          ],
        };
      const { pid } = await save(request, id(), doc);
      await page.goto('/report-designer/' + pid);
      const q = page.getByTestId('report-quality');
      await q.locator('summary').first().click();
      const path = '/api/report-definitions/quality/repair';
      if (mode === 'cellGrid')
        await page
          .getByTestId('trial-panel')
          .getByText(/试算参数|Trial parameters/)
          .click();
      const batch = page.getByRole('textbox', { name: 'Batch', exact: true }).first();
      await batch.fill(code + 'X');
      const field = q.getByTestId('repair-field');
      await field.selectOption('seq');
      const review = q.getByTestId('repair-review-results');
      const response = page.waitForResponse((r) => r.url().endsWith(path), { timeout: 20000 });
      await review.click();
      const first = await response;
      expect(first.status(), await first.text()).toBe(200);
      const data = first.request().postDataJSON();
      expect(data.parameters.batch).toBe(code + 'X');
      const proof = (await first.json()).data.proof;
      const table = q.getByTestId('repair-difference');
      const total = table.locator('[data-kind="total"] td');
      await expect(total).toHaveText([/Total|合计/, '4', '10', '6']);
      const cells = table.locator('[data-kind="' + (mode === 'block' ? 'block' : 'cell') + '"]');
      await expect(cells).toHaveCount(mode === 'block' ? 3 : 4);
      await expect(cells.filter({ hasText: /^[^←]*\[4, 1\]/ }).locator('td')).toHaveText([
        /.+/,
        '1',
        '4',
        '3',
      ]);
      if (mode === 'cellGrid')
        await expect(cells.filter({ hasText: /^1!B1/ }).locator('td')).toHaveText([
          /B1.*B2.*B2.*B2.*B2/,
          '4',
          '10',
          '6',
        ]);
      await table.screenshot({ path: info.outputPath(mode + '-diff.png') });
      const confirm = q.getByTestId('repair-confirm');
      await confirm.click();
      const receipt = q.getByTestId('repair-restored');
      await expect(receipt.locator('[data-kind="total"] td').last()).toHaveText('10');
      const api = '/api/report-definitions/' + pid;
      const original = (await (await request.get(api)).json()).data;
      expect(original.dsl.measures[0].field).toBe('amount');
      await q.getByTestId('repair-rollback').click();
      await expect(receipt.locator('[data-kind="total"] td').last()).toHaveText('4');
      await expect(field).toHaveValue('amount');
      await q.getByTestId('repair-operation').selectOption('avg');
      const again = page.waitForRequest((r) => r.url().endsWith(path), { timeout: 20000 });
      await review.click();
      expect((await again).postDataJSON().parameters.batch).toBe(code + 'X');
      await expect(total).toHaveText([/Total|合计/, '4', '1', '-3']);
      if (mode === 'cellGrid') {
        await confirm.click();
        await expect(receipt.locator('[data-kind="total"] td').last()).toHaveText('1');
        await q.getByTestId('repair-rollback').click();
        await expect(receipt.locator('[data-kind="total"] td').last()).toHaveText('4');
        const update = await request.put('/api/dynamic/e2et_order/' + record.pid, {
          data: { e2et_order_amount: 7 },
        });
        expect(String((await update.json()).code)).toMatch(/^(0|200)$/);
        const changed = await request.post(path, { data: { ...data, expected: proof } });
        expect(changed.status()).toBe(409);
        expect(await changed.text()).toContain('STALE_PROOF');
      } else {
        const denied = await actor(page, browser, [], 'all', false);
        try {
          expect(
            (await denied.page.request.post(path, { data: { ...data, expected: proof } })).status(),
          ).toBe(403);
        } finally {
          await denied.context.close();
        }
        expect(
          (
            await request.post(path, {
              data: { ...data, parameters: { batch: 'other' }, expected: proof },
            })
          ).status(),
        ).toBe(409);
        const changed = await request.put(api, {
          data: { revision: original.version, title: doc.title, dsl: doc },
        });
        expect(changed.ok()).toBeTruthy();
        await confirm.click();
        await expect(q.getByTestId('repair-review').getByRole('alert')).toContainText(
          /已变化|changed/,
        );
        await expect(confirm).toHaveCount(0);
      }
    },
  );
}

test('P1 B03 only repairs the zero instance in an expanded formula', async ({
  page,
  request,
}, info) => {
  const { code } = await sequenceFixture(request, 3);
  const doc = reductionFixture(code);
  doc.policy.divisionByZero = 'error';
  doc.measures[0].field = 'seq';
  const one = { kind: 'number', value: '1' };
  const ref = (cell: string) => ({
    kind: 'cell',
    cell,
    columnMode: 'relative',
    rowMode: 'relative',
  });
  for (const [id, column, op, left, right] of [
    ['denominator', 'c', 'sub', ref('detail'), one],
    ['ratio', 'd', 'div', one, ref('denominator')],
  ]) {
    doc.layout.columns.push({ id: column, widthMm: 32 });
    doc.layout.cells.push({
      id,
      row: 'line',
      column,
      scope: doc.layout.cells[2].scope,
      content: { kind: 'formula', expr: { kind: 'binary', op, left, right } },
    });
  }
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const quality = page.getByTestId('report-quality');
  await quality.locator('summary').first().click();
  await quality.getByTestId('repair-dynamic').click();
  const difference = quality.getByTestId('repair-difference');
  await expect(difference.locator('[data-kind="cell"] td')).toHaveText([
    /D2.*C2/,
    '#DIV/0!',
    '0',
    '—',
  ]);
  await expect(difference.locator('[data-kind="total"] td')).toHaveText([
    /Total|合计/,
    '6',
    '6',
    '0',
  ]);
  await difference.screenshot({ path: info.outputPath('expanded.png') });
  await quality.getByTestId('repair-confirm').click();
  await quality.getByTestId('repair-rollback').click();
  await expect(quality.getByTestId('repair-restored')).toContainText('#DIV/0!');
});

async function entryDatabase() {
  const { Client } = await import('pg');
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const db = new Client(PG_CONN);
  await db.connect();
  return db;
}

async function entryLedger(db: Awaited<ReturnType<typeof entryDatabase>>, pid: string) {
  return (
    await db.query(
      `select
 (select count(*)::int from ab_report_entry where report_pid=$1) as entries,
 (select coalesce(max(revision),0) from ab_report_entry where report_pid=$1) as revision,
 (select count(*)::int from ab_report_entry_event where report_pid=$1) as events,
 (select count(*)::int from ab_report_period where report_pid=$1) as periods`,
      [pid],
    )
  ).rows[0];
}

if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  for (const mode of ['broadcast', 'row', 'sum', 'count']) {
    test(
      'P1 B04 ' + mode + ' workbook, nulls, keys, reorder, writeback and replay',
      async ({ page, request, baseURL }, info) => {
        test.setTimeout(110000);
        const english = mode === 'count' || mode === 'row';
        if (!baseURL) throw new Error('Missing browser base URL');
        await page
          .context()
          .addCookies([{ name: 'locale', value: english ? 'en-US' : 'zh-CN', url: baseURL }]);
        const code = id(),
          doc = orderEntry(code),
          target = doc.fill.tables[0];
        const upstream = structuredClone(doc.datasets[0]);
        upstream.id = 'source';
        upstream.filters[0].value.value = code + 'src';
        doc.datasets.push(upstream);
        const source = structuredClone(target);
        source.dataset = 'source';
        source.title = 'Inputs';
        source.single = mode === 'broadcast';
        delete source.columns[0].cell;
        source.columns[1].required = false;
        source.columns[2].initial = code + 'src';
        target.columns[1].required = false;
        target.columns[1].region = { mode, dataset: 'source', field: 'e2et_order_amount' };
        doc.fill.tables.unshift(source);
        const { pid } = await save(request, code, doc);
        await post(request, '/api/report-publications/' + pid, {
          action: 'PUBLISH',
          revision: 1,
          expected: 0,
          role: '*',
        });
        await page.goto('/reports/view/' + pid);
        const entry = page.getByTestId('report-entry');
        await entry.getByLabel(/填报期间|Entry period/).fill('2026-11', { timeout: 20000 });
        await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
        const tools = entry.getByTestId('entry-tools');
        const download = page.waitForEvent('download');
        await tools.getByRole('button', { name: /下载填报模板|Download entry template/ }).click();
        const x = await import('xlsx');
        const book = x.read(readFileSync(await (await download).path()), { type: 'buffer' });
        const line = (k: string, n: number | null, title: string, b: string | boolean) => [
          k,
          n,
          title,
          'normal',
          'draft',
          b,
        ];
        x.utils.sheet_add_aoa(
          book.Sheets[book.SheetNames[0]],
          source.single
            ? [line('A', null, code + 'src', false)]
            : [
                line('A', 0.1, code + 'src', false),
                line('B', null, code + 'src', '是'),
                line('C', 0.2, code + 'src', true),
              ],
          { origin: 'A2' },
        );
        x.utils.sheet_add_aoa(
          book.Sheets[book.SheetNames[1]],
          [line('X', 777, code, 'No'), line('X', 777, code, '是'), line('Z', 777, code, false)],
          { origin: 'A2' },
        );
        await tools
          .getByTestId('entry-workbook')
          .setInputFiles({
            name: 'entry.xlsx',
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            buffer: x.write(book, { type: 'buffer', bookType: 'xlsx' }),
          });
        const staged = tools.getByTestId('entry-staged');
        await expect(staged).toBeVisible();
        await expect(staged).not.toContainText(/777|false|true/i);
        await expect(
          staged.getByRole('cell', { name: english ? 'No' : '否', exact: true }).first(),
        ).toBeVisible();
        await expect(
          staged.getByRole('cell', { name: english ? 'Yes' : '是', exact: true }).first(),
        ).toBeVisible();
        await staged.screenshot({ path: info.outputPath(mode + '-preview.png') });
        await staged.getByRole('button', { name: /载入并纠错|Load for correction/ }).click();
        const issues = tools.getByTestId('entry-issues');
        await expect(issues.getByRole('button')).toHaveCount(1);
        await issues.getByRole('button').click();
        await expect(entry.locator('#entry-2-2-1')).toBeFocused();
        await entry.locator('#entry-2-2-1').fill('Y');
        const amounts = async () =>
          Promise.all([1, 2, 3].map((i) => entry.locator('#entry-2-' + i + '-2').inputValue()));
        const initial = source.single
          ? ['', '', '']
          : mode === 'row'
            ? ['0.1', '', '0.2']
            : Array(3).fill(mode === 'sum' ? '0.3' : '2');
        expect(await amounts()).toEqual(initial);
        if (!source.single)
          await entry
            .locator('#entry-area-0')
            .getByRole('button', { name: /上移 2|Move up 2/ })
            .click();
        await entry
          .locator('#entry-area-1')
          .getByRole('button', { name: /上移 2|Move up 2/ })
          .click();
        await expect(entry.locator('#entry-2-1-1')).toHaveValue('Y');
        const expected = mode === 'row' ? ['', '0.1', '0.2'] : initial;
        expect(await amounts()).toEqual(expected);
        await expect(issues.getByRole('button')).toHaveCount(0);
        const submit = entry.getByRole('button', { name: /提交填报|Submit entry/ });
        const sending = page.waitForResponse(
          (r) => r.url().endsWith(entryApi) && r.request().postDataJSON().action === 'SUBMIT',
          { timeout: 35000 },
        );
        await submit.click();
        const response = await sending;
        expect(response.status(), (await response.text()).slice(0, 250)).toBe(200);
        const data = response.request().postDataJSON();
        const posted = (await response.json()).data;
        expect(posted.current.state).toBe('POSTED');
        expect(
          posted.rows.main.map((r: { values: { e2et_order_amount: number | null } }) =>
            String(r.values.e2et_order_amount ?? ''),
          ),
        ).toEqual(expected);
        const replay = await post(request, entryApi, data);
        expect(replay.current.revision).toBe(1);
        const conflicting = structuredClone(data);
        conflicting.rows.main[0].values.e2et_order_remark = 'Other';
        const conflict = await request.post(entryApi, { data: conflicting });
        expect(conflict.status()).toBe(409);
        expect(await conflict.text()).toContain('ENTRY_REPLAY');
        const bad = structuredClone(data);
        bad.period = '2026-10';
        bad.requestId = randomUUID();
        bad.rows.main[1].key = bad.rows.main[0].key;
        const duplicate = await request.post(entryApi, { data: bad });
        expect(duplicate.status()).toBe(422);
        expect(await duplicate.text()).toContain('ENTRY_KEYS/2/2');
        const db = await entryDatabase();
        try {
          expect(await entryLedger(db, pid)).toEqual({
            entries: 1,
            revision: 1,
            events: 1,
            periods: 1,
          });
          const stored = await db.query(
            'select e2et_order_remark as k,e2et_order_amount as n,e2et_order_urgent as flag from mt_e2et_order where e2et_order_title=$1 order by k',
            [code],
          );
          expect(stored.rows.map((r) => r.k)).toEqual(['X', 'Y', 'Z']);
          expect(stored.rows.map((r) => r.flag)).toEqual([false, true, false]);
          expect(stored.rows.map((r) => (r.n === null ? '' : String(Number(r.n))))).toEqual([
            expected[1],
            expected[0],
            expected[2],
          ]);

          // Reuse the exact workbook payload for every mode. A 501-character remark
          // passes form validation but exceeds the physical varchar(500) on the last row.
          const counts = async () =>
            (
              await db.query(
                `
            select
              (select count(*)::int from mt_e2et_order where e2et_order_title in ($1,$2)) as records,
              (select count(*)::int from ab_data_change_log where model_code='e2et_order'
                and snapshot_after->>'e2et_order_title' in ($1,$2)) as audits`,
                [code, code + 'src'],
              )
            ).rows[0];
          const size = data.rows.source.length + data.rows.main.length;
          expect(await counts()).toEqual({ records: size, audits: size });
          const ledger = await entryLedger(db, pid);
          const invalid = structuredClone(data);
          invalid.period = '2026-12';
          invalid.requestId = randomUUID();
          invalid.rows.main.at(-1).values.e2et_order_remark = 'Z'.repeat(501);
          const failure = await request.post(entryApi, { data: invalid });
          expect(failure.status(), (await failure.text()).slice(0, 160)).toBe(422);
          expect(await failure.text()).toContain('ENTRY_BUSINESS/2/3');
          expect(await entryLedger(db, pid)).toEqual(ledger);
          expect(await counts()).toEqual({ records: size, audits: size });

          for (const replay of [false, true]) {
            const left = {
              ...data,
              period: replay ? '2027-01' : '2026-12',
              requestId: randomUUID(),
            };
            const right = replay ? left : structuredClone(left);
            if (!replay) {
              right.requestId = randomUUID();
              right.rows.main[0].values.e2et_order_remark = 'competitor';
            }
            const race = await Promise.all(
              [left, right].map((payload) =>
                request.post(entryApi, { data: payload, timeout: 35000 }),
              ),
            );
            expect(race.map((r) => r.status()).sort()).toEqual(replay ? [200, 200] : [200, 409]);
            if (replay)
              expect((await race[0].json()).data.current.id).toBe(
                (await race[1].json()).data.current.id,
              );
            else expect(await race.find((r) => !r.ok())!.text()).toContain('ENTRY_REVISION');
            const total = replay ? 3 : 2;
            expect(await entryLedger(db, pid)).toEqual({
              entries: total,
              revision: 1,
              events: total,
              periods: total,
            });
            expect(await counts()).toEqual({ records: total * size, audits: total * size });
          }
        } finally {
          await db.end();
        }
      },
    );
  }
}

if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  test('P1 B04 concurrent requests replay a committed result and reject a competing version', async ({
    request,
  }) => {
    const db = await entryDatabase();
    try {
      for (const same of [true, false]) {
        const { cmd, code } = await publishEntry(request);
        const data = (amount: number) => ({
          ...cmd,
          action: 'SUBMIT',
          expected: 0,
          requestId: randomUUID(),
          rows: {
            main: [{ key: 'a', values: { e2et_order_remark: 'East', e2et_order_amount: amount } }],
          },
        });
        const left = data(11),
          right = same ? left : data(37);
        const results = await Promise.all(
          [left, right].map((data) => request.post(entryApi, { data, timeout: 35000 })),
        );
        expect(results.map((r) => r.status()).sort()).toEqual(same ? [200, 200] : [200, 409]);
        const winner = results[0].ok() ? 0 : 1;
        const posted = (await results[winner].json()).data;
        if (same) expect((await results[1].json()).data.current.id).toBe(posted.current.id);
        else expect(await results[1 - winner].text()).toContain('ENTRY_REVISION');
        expect(await entryLedger(db, cmd.pid)).toEqual({
          entries: 1,
          events: 1,
          revision: 1,
          periods: 1,
        });
        expect(
          (
            await db.query(
              'select e2et_order_amount::int as n from mt_e2et_order where e2et_order_title=$1',
              [code],
            )
          ).rows,
        ).toEqual([{ n: winner ? 37 : 11 }]);
      }
    } finally {
      await db.end();
    }
  });
  test('P1 B04 failed last row during revision preserves posted rows, version and history', async ({
    page,
    request,
  }, info) => {
    const { code, cmd } = await publishEntry(request);
    const db = await entryDatabase();
    try {
      const rows = {
        main: ['East', 'West'].map((key, i) => ({
          key,
          values: { e2et_order_remark: key, e2et_order_amount: i ? 20 : 10 },
        })),
      };
      const posted = await post(request, entryApi, {
        ...cmd,
        rows,
        action: 'SUBMIT',
        requestId: randomUUID(),
        expected: 0,
      });
      await post(request, entryApi, {
        ...cmd,
        id: posted.current.id,
        action: 'REOPEN',
        requestId: randomUUID(),
        expected: 1,
      });
      const before = await entryLedger(db, cmd.pid);
      expect(before).toEqual({ entries: 1, events: 2, revision: 2, periods: 1 });
      const records = async () =>
        (
          await db.query(
            'select pid,e2et_order_amount,updated_at from mt_e2et_order where e2et_order_title=$1 order by pid',
            [code],
          )
        ).rows;
      const previous = await records();
      expect(previous).toHaveLength(2);
      await page.goto('/reports/view/' + cmd.pid);
      const entry = page.getByTestId('report-entry');
      await entry.getByLabel(/填报期间|Entry period/).fill(cmd.period, { timeout: 20000 });
      await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
      const submit = entry.getByRole('button', { name: /提交填报|Submit entry/ });
      const last = entry.locator('#entry-1-2-2');
      await entry.locator('#entry-1-1-2').fill('70');
      await last.fill('-1');
      await submit.click();
      await expect(last).toBeFocused();
      await last.fill('10000000000000000');
      await submit.click();
      await expect(entry.locator('#entry-row-1-2')).toBeFocused();
      await expect(entry.getByRole('alert')).toContainText(/2.*业务校验|2.*business validation/);
      await entry.screenshot({ path: info.outputPath('row-error.png') });
      expect(await records()).toEqual(previous);
      expect(await entryLedger(db, cmd.pid)).toEqual(before);
      await last.fill('80');
      await submit.click();
      await expect(entry.getByRole('status').filter({ hasText: /已入账|Posted/ })).toContainText(
        'v3',
      );
      expect(await entryLedger(db, cmd.pid)).toEqual({ ...before, revision: 3, events: 3 });
      const changed = await records();
      expect(changed.map((r) => r.pid)).toEqual(previous.map((r) => r.pid));
      expect(changed.map((r) => Number(r.e2et_order_amount)).sort()).toEqual([70, 80]);
    } finally {
      await db.end();
    }
  });
}
test('B05 collaborators merge additions, removal and movement, then independently resolve two edits', async ({
  browser,
  page,
  request,
}, info) => {
  test.setTimeout(120000);
  const peer = await actor(page, browser, ['dashboard.read', 'dashboard.update']);
  const dash = await post(request, '/api/dashboards', {
    title: '协作 ' + id(),
    scope: 'global',
    layoutConfig: { columns: 12, rowHeight: 60, gap: 12 },
    widgets: [],
  });
  const api = '/api/dashboards/' + dash.pid;
  const mine = page.getByTestId('big-screen-mode'),
    other = peer.page.getByTestId('big-screen-mode');
  const heading = /标题内容|Heading text/;
  const add = async (root: Locator, title: string, y: number) => {
    await root.getByRole('button', { name: /＋ (标题|Heading)/ }).click();
    await root.getByLabel(heading).fill(title);
    await root.getByTestId('screen-y').fill(String(y));
  };
  try {
    await post(request, api + '/publish', {});
    for (const p of [page, peer.page]) {
      await p.setViewportSize({ width: 1480, height: 1060 });
      await p.goto('/dashboards/view/' + dash.code);
      await p.getByTestId('screen-open').click({ timeout: 20000 });
      await p.getByTestId('screen-edit').click({ timeout: 15000 });
      if (p === page) {
        await add(mine, '销售', 30);
        await add(mine, '旧数据', 200);
        await mine.getByTestId('screen-save').click();
        await mine.getByTestId('screen-edit').click();
      }
    }
    await mine.getByRole('button', { name: '2 · 旧数据' }).click();
    await mine.getByRole('button', { name: /^移除$|^Remove$/ }).click();
    await add(mine, '订单', 300);
    await other.getByTestId('screen-x').fill('170');
    await add(other, '库存', 480);
    await mine.getByTestId('screen-save').click();
    await expect(mine.getByTestId('screen-edit')).toBeVisible();
    await expect(other.getByRole('button', { name: '订单', exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(other.getByRole('button', { name: '旧数据', exact: true })).toHaveCount(0);
    await expect(other.getByLabel(heading)).toHaveValue('库存');
    await other.getByTestId('screen-save').click();
    await expect(other.getByTestId('screen-edit')).toBeVisible();
    const result = (await (await request.get(api)).json()).data.layoutConfig.screen;
    expect(result.slides[0].items).toHaveLength(3);
    expect(result.slides[0].items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: '销售', x: 170 }),
        expect.objectContaining({ title: '库存' }),
        expect.objectContaining({ title: '订单' }),
      ]),
    );
    await expect(mine.getByTestId('screen-tile')).toHaveCount(3, { timeout: 15000 });
    for (const [i, root] of [mine, other].entries()) {
      await root.getByTestId('screen-edit').click();
      await root.getByTestId('screen-x').fill(i ? '250' : '200');
      await root.getByTestId('screen-y').fill(i ? '120' : '80');
    }
    await mine.getByTestId('screen-save').click();
    const conflicts = other.getByTestId('merge-item');
    await expect(conflicts).toHaveCount(2, { timeout: 15000 });
    await expect(other.getByTestId('screen-save')).toBeDisabled();
    await conflicts.filter({ hasText: 'X' }).getByTestId('choose-mine').click();
    await expect(other.getByTestId('merge')).toBeDisabled();
    await conflicts.filter({ hasText: 'Y' }).getByTestId('choose-theirs').click();
    await other.getByTestId('coedit').screenshot({ path: info.outputPath('choices.png') });
    await other.getByTestId('merge').click();
    await other.getByTestId('screen-save').click();
    await expect(other.getByTestId('screen-edit')).toBeVisible();
    const saved = (await (await request.get(api)).json()).data.layoutConfig.screen;
    expect(saved.revision).not.toBe(result.revision);
    expect(saved.slides[0].items[0]).toMatchObject({ title: '销售', x: 250, y: 80 });
  } finally {
    await peer.context.close();
    await request.delete(api);
  }
});

test.describe('B05 mobile playback', () => {
  test.use({ hasTouch: true });
  for (const live of [false, true])
    test(
      'reconnects after 60 seconds offline, retaining filters, bound widget and paused slide ' +
        (live ? 'with SSE' : 'without SSE'),
      async ({ page, request }, info) => {
        test.setTimeout(155000);
        const dash = await post(request, '/api/dashboards', {
          title: '移动放映 ' + id(),
          scope: 'global',
          layoutConfig: { columns: 12, rowHeight: 60, gap: 12 },
          widgets: [
            {
              id: 'sales',
              type: 'smart-rich-text',
              title: '销售',
              x: 0,
              y: 0,
              w: 4,
              h: 2,
              config: { content: '销售经营总览' },
            },
          ],
        });
        const api = '/api/dashboards/' + dash.pid;
        const screen = page.getByTestId('big-screen-mode');
        try {
          await post(request, api + '/publish', {});
          await page.goto('/dashboards/view/' + dash.code);
          await page.getByTestId('screen-open').click({ timeout: 20000 });
          await screen.getByTestId('screen-edit').click({ timeout: 15000 });
          await screen.getByTestId('screen-filter').fill('区域');
          await screen.getByTestId('screen-choices').fill('North,South');
          await screen.getByTestId('screen-rotate-interval').selectOption('30');
          if (live) {
            await screen.getByTestId('studio-tab-5').click();
            await screen.getByTestId('live-model').fill('e2et_order');
          }
          await screen.getByTestId('copy-slide').click();
          await screen.getByTestId('slide-title').fill('区域分布');
          await screen.getByTestId('screen-save').click();
          await screen.getByTestId('screen-pause').click();
          const south = screen
            .getByTestId('global-panel')
            .getByRole('button', { name: 'South', exact: true });
          await south.click();
          await page.setViewportSize({ width: 390, height: 844 });
          await expect(screen.getByTestId('screen-canvas')).toHaveAttribute('data-flow', 'stack');
          await expect(screen.getByTestId('screen-tile')).toContainText('销售经营总览');
          await screen.screenshot({
            path: info.outputPath(live ? 'live-portrait.png' : 'portrait.png'),
          });
          await screen.getByTestId('screen-zoom').tap();
          await page.setViewportSize({ width: 844, height: 390 });
          await expect(screen.getByTestId('screen-zoom')).toHaveAttribute('aria-pressed', 'true');
          await screen.screenshot({
            path: info.outputPath(live ? 'live-expanded.png' : 'expanded.png'),
          });
          await screen.getByTestId('screen-zoom').tap();
          await expect(screen.getByTestId('screen-page')).toHaveText('2 / 2');
          if (live)
            await expect(screen.getByTestId('live-events')).toContainText(
              /推送订阅|Live subscription/,
              { timeout: 15000 },
            );
          if (live) {
            await page.evaluate(() =>
              window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })),
            );
            await expect(page.getByTestId('reader-shield')).toBeVisible();
            await page.evaluate(() =>
              window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
            );
            await expect(screen.getByTestId('screen-page')).toHaveText('2 / 2', { timeout: 10000 });
            await expect(south).toHaveAttribute('aria-pressed', 'true');
          }
          const layoutConfig = (await (await request.get(api)).json()).data.layoutConfig;
          if (!live) {
            // A discarded tab can remount between the offline event and the next probe.
            await page.evaluate(() => window.dispatchEvent(new Event('offline')));
            await expect(page.getByTestId('reader-shield')).toBeVisible();
            await page.reload();
            await expect(screen.getByTestId('screen-page')).toHaveText('2 / 2',{timeout:15000});
            await expect(south).toHaveAttribute('aria-pressed','true');
          }
          await page.context().setOffline(true);
          await expect(page.getByTestId('reader-shield')).toBeVisible();
          await expect(screen).toHaveCount(0);
          const start = Date.now();
          layoutConfig.screen.slides.reverse();
          layoutConfig.screen.slides[0].title = '区域分布 · 已更新';
          const saved = await request.put(api, { data: { layoutConfig } });
          expect(String((await saved.json()).code)).toMatch(/^(0|200)$/);
          await expect
            .poll(() => Date.now() - start, { intervals: [1000], timeout: 65000 })
            .toBeGreaterThanOrEqual(60000);
          await expect(screen).toHaveCount(0);
          await page.context().setOffline(false);
          await expect(screen.getByRole('heading', { name: '区域分布 · 已更新' })).toBeVisible({
            timeout: 20000,
          });
          if (live)
            await expect(screen.getByTestId('live-events')).toContainText(
              /推送订阅|Live subscription/,
              { timeout: 15000 },
            );
          await expect(screen.getByTestId('screen-page')).toHaveText('1 / 2');
          await expect(screen.getByTestId('screen-pause')).toHaveText(/继续轮播|Resume/);
          await expect(south).toHaveAttribute('aria-pressed', 'true');
          await expect(screen.getByTestId('screen-tile')).toContainText('销售经营总览');
          await page.setViewportSize({ width: 390, height: 844 });
          await screen.screenshot({
            path: info.outputPath(live ? 'live-resumed.png' : 'resumed.png'),
          });
        } finally {
          await page.context().setOffline(false);
          await request.delete(api);
        }
      },
    );
});

// Run on isolated report tenants. Each iteration revokes a real published report
// while an independent reader keeps an unrelated publication open as a control.
if (process.env.REPORT_ACCESS_GATE === '1') {
  for (const cause of ['withdraw', 'folder', 'model'] as const)
    test('C03 three reader surfaces ' + cause, async ({ page, browser, request }, info) => {
      const rounds = Number(process.env.REPORT_ACCESS_ROUNDS || '10');
      expect([1, 10]).toContain(rounds);
      test.setTimeout(90000 + rounds * 120000);
      const { doc } = await seed(request, request, true);
      const models = ['model.e2et_order.read', 'e2et.order.read'];
      const grants = [...models, 'report.export.execute', 'dashboard.read'];
      const reader = await actor(page, browser, grants, 'all', false);
      const peer = await actor(page, browser, grants, 'all', false);
      const receipts: unknown[] = [];
      const publish = async (target?: string) => {
        const title = id();
        const { pid } = await save(request, title, { ...doc, title });
        const policy = {
          action: 'POLICY',
          folder: id(),
          revision: 0,
          kind: 'role',
          subject: target,
          print: true,
          share: false,
          export: true,
          entry: false,
          schedule: false,
        };
        if (target) {
          await post(request, adminApi, {
            action: 'MOVE',
            folder: policy.folder,
            pid,
            revision: 0,
          });
          await post(request, adminApi, policy);
        }
        await post(request, '/api/report-publications/' + pid, {
          action: 'PUBLISH',
          revision: 1,
          expected: 0,
          role: '*',
        });
        return { pid, title, policy, board: await readerBoard(request, pid) };
      };
      async function surfaces(user: typeof reader) {
        const tab = user.page,
          host = await user.context.newPage(),
          screen = await user.context.newPage();
        return {
          tab,
          host,
          screen,
          async open({ pid, title, board }: Awaited<ReturnType<typeof publish>>) {
            const [run] = await Promise.all([
              (async () => {
                await tab.goto('/reports/view/' + pid);
                return sealBlock(tab);
              })(),
              (async () => {
                // A revoked host can be terminally shielded at the session boundary.
                // Re-enter after a grant and wait for this publication before mounting.
                await host.goto('/report-designer', { waitUntil: 'domcontentloaded', timeout: 45000 });
                await host
                  .getByRole('searchbox', { name: /搜索报表|Search reports/, exact: true })
                  .fill(title, { timeout: 35000 });
                await expect(host.getByTestId('portal-' + pid)).toBeVisible({ timeout: 35000 });
                await host.evaluate(async (pid) => {
                  const sdk = '/report-sdk.js';
                  const { mountReport } = await import(sdk);
                  const root =
                    document.getElementById('embed-test') ?? document.createElement('div');
                  root.id = 'embed-test';
                  root.dataset.state = 'loading';
                  root.style.cssText = 'position:fixed;inset:0;z-index:9999;background:white';
                  document.body.append(root);
                  mountReport(root, {
                    pid,
                    parameters: {},
                    onState: (s: string) => {
                      root.dataset.state = s;
                    },
                  });
                }, pid);
                const root = host.locator('#embed-test');
                await expect(root).toHaveAttribute('data-state', 'ready', { timeout: 35000 });
                await root.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
                await expect(root.getByTestId('sealed-preview')).toBeVisible({ timeout: 35000 });
              })(),
              (async () => {
                await screen.goto(board);
                await screen.getByTestId('screen-open').click({ timeout: 35000 });
                await expect(screen.getByTestId('screen-report')).toBeVisible({ timeout: 35000 });
              })(),
            ]);
            return run.runId as string;
          },
        };
      }
      try {
        const active = await surfaces(reader),
          control = await surfaces(peer);
        const controlRun = await control.open(await publish());
        const client = active.tab.request;
        const matrix = await request.get('/api/permissions/matrix');
        const actions = (await matrix.json()).data.modules.flatMap(
          (m: { resources: { actions: unknown[] }[] }) => m.resources.flatMap((r) => r.actions),
        );
        const ids = models.map(
          (code) => actions.find((a: { code: string }) => a.code === code).permissionId,
        );
        async function permission(granted: boolean) {
          const res = await request.put('/api/permissions/matrix/' + reader.rolePid + '/batch', {
            data: ids.map((permissionId) => ({ permissionId, granted })),
          });
          expect(String((await res.json()).code)).toBe('0');
        }
        for (let i = 0; i < rounds; i++) {
          if (i && cause === 'model') await permission(true);
          const report = await publish(cause === 'folder' ? reader.roleCode : undefined);
          const run = await active.open(report);
          const base = '/api/report-runs/' + run;
          const file = await client.post(base + '/exports?format=pdf', {
            headers: { 'Idempotency-Key': id() },
          });
          expect(file.ok()).toBeTruthy();
          const job = (await file.json()).data.jobId;
          await expect
            .poll(async () => (await jobStatus(client, '/api/report-jobs/' + job)).state, {
              timeout: 30000,
            })
            .toBe('SUCCEEDED');
          const url = '/api/report-artifacts/' + job + '/content';
          expect((await client.get(url)).ok()).toBeTruthy();
          const start = Date.now();
          if (cause === 'withdraw')
            await post(request, '/api/report-publications/' + report.pid, {
              action: 'WITHDRAW',
              expected: 1,
            });
          else if (cause === 'folder')
            await post(request, adminApi, {
              ...report.policy,
              revision: 1,
              subject: peer.roleCode,
            });
          else await permission(false);
          const times = await Promise.all(
            [
              active.tab.getByTestId('reader-shield'),
              active.host.locator('#embed-test[data-state="unavailable"]'),
              active.screen.getByTestId('reader-shield'),
            ].map(async (l) => {
              await l.waitFor({ state: 'visible', timeout: 10000 });
              return Date.now() - start;
            }),
          );
          expect(Math.max(...times)).toBeLessThan(10000);
          await expect(active.tab.getByTestId('sealed-preview')).toHaveCount(0);
          await expect(active.host.locator('[data-report-host]')).toHaveCount(0);
          await expect(active.screen.getByTestId('screen-report')).toHaveCount(0);
          for (const path of [url, base + '/access', base + '/pages/1', base + '/print']) {
            const response = await client.get(path);
            expect([403, 404, 410], path).toContain(response.status());
          }
          const denied = await client.post(base + '/exports?format=xlsx', {
            headers: { 'Idempotency-Key': id() },
          });
          expect([403, 404, 410], 'new export after revocation').toContain(denied.status());
          await expect(control.tab.getByTestId('sealed-preview')).toBeVisible();
          await expect(
            control.host.locator('#embed-test').getByTestId('sealed-preview'),
          ).toBeVisible();
          await expect(control.screen.getByTestId('screen-report')).toBeVisible();
          expect(
            (await control.tab.request.get('/api/report-runs/' + controlRun + '/access')).ok(),
          ).toBeTruthy();
          info.annotations.push({ type: 'revoke-ms', description: String(Math.max(...times)) });
          receipts.push({ cause, run, readerMs: times[0], embedMs: times[1], screenMs: times[2] });
          writeFileSync(info.outputPath('revoke.json'), JSON.stringify(receipts));
        }
      } finally {
        await peer.context.close();
        await reader.context.close();
      }
    });
}

async function sharedChat(page: Page, code: string) {
  await page.goto('/home', { waitUntil: 'domcontentloaded' });
  const panel = page.getByTestId('aurabot-panel');
  if (!(await panel.isVisible()))
    await page.getByTestId('ai-panel-toggle').click({ timeout: 30000 });
  await panel.getByTestId('aurabot-shared').click({ timeout: 30000 });
  const chat = panel.getByTestId('aurabot-report-chat');
  await chat.getByRole('button', { name: /引用共享数据集|Use shared dataset/ }).click();
  await chat.getByLabel(/共享数据集|Shared dataset/).selectOption(code);
  await chat.getByRole('button', { name: /开始问数|Ask about data/ }).click();
  const ask = chat.getByTestId('shared-input');
  await expect(ask).toBeVisible({ timeout: 20000 });

  return { chat, ask };
}
if (process.env.REPORT_SHARED_LIVE === '1')
  test('I03 real Agent projection, term and calendar benchmark', async ({page,request},info)=>{
    test.setTimeout(600000);
    const code=id();
    await publishGroupedOrders(request,code,'e2et_order_remark','e2et_order_desc','e2et_order_amount');
    try {
      const {chat,ask}=await sharedChat(page,code);
      await scoreQuestions(page,chat,ask,info);
    } finally {
      await post(request,catalogApi,{code,expected:1,action:'WITHDRAW'});
    }
  });
if (process.env.REPORT_SHARED_LIVE === '1')
  test('C02 cross-year review distinguishes original orders from processed rows', async ({
    page,
    request,
  }) => {
    test.setTimeout(150000);
    const code = id(),
      area = 'e2et_order_remark',
      value = 'e2et_order_amount',
      time = 'e2et_order_desc';
    for (const [month, amount] of [
      ['2025-12', 31],
      ['2025-12', 32],
      ['2026-01', 33],
      ['2026-02', 34],
    ] as const)
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_remark: 'North',
        e2et_order_desc: month,
        e2et_order_amount: amount,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
      });
    const document = block({ kind: 'model', modelCode: 'e2et_order' }, area, value);
    document.title = code;
    const ds = document.datasets[0];
    ds.fields[0].label = '区域';
    ds.fields.push(
      { id: time, type: 'string', label: '月份', nullable: false },
      { id: 'e2et_order_title', type: 'string', label: '批次', nullable: false },
    );
    ds.grain = [area, time, value];
    ds.filters = [
      {
        field: 'e2et_order_title',
        operator: 'eq',
        value: { kind: 'literal', value: code },
        missing: 'reject',
      },
    ];
    const recipe = {
      document,
      joins: [],
      steps: [
        {
          kind: 'group',
          keys: [area, time],
          metrics: [{ id: 'volume', op: 'count', field: value, label: '原始订单笔数' }],
        },
      ],
    };
    await post(request, catalogApi, { code, expected: 0, action: 'PUBLISH', recipe });
    try {
      const { chat, ask } = await sharedChat(page, code);
      let executions = 0;
      page.on('request', (r) => {
        if (r.url().endsWith('/skill/execute') && r.postDataJSON()?.params?.action === 'shared')
          executions++;
      });
      for (const [metric, field, count] of [
        ['原始订单笔数', 'volume', 3],
        ['加工后行数', '', 2],
      ] as const) {
        await ask.fill('按区域统计2025年12月至2026年1月的' + metric);
        await ask.press('Enter');
        await expect(chat.getByTestId('ask-field')).toHaveValue(field, { timeout: 35000 });
        await expect(chat.getByTestId('ask-op')).toHaveValue(field ? 'sum' : 'count');
        await expect(chat.getByTestId('ask-from')).toHaveValue('2025-12-01');
        await expect(chat.getByTestId('ask-until')).toHaveValue('2026-02-01');
        await expect(chat.getByTestId('ask-scope')).toContainText(metric);
        expect(executions).toBe(field ? 0 : 1);
        const done = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
        await chat.getByTestId('ask-confirm').click();
        const result = (await (await done).json()).data.payload;
        expect(result.source).toEqual({ kind: 'shared', code, version: 1 });
        expect(result.totals.answer).toBe(count);
        expect(result.groups.map((g: { key: string[] }) => g.key)).toEqual([['North']]);
      }
      expect(executions).toBe(2);
    } finally {
      await post(request, catalogApi, { code, expected: 1, action: 'WITHDRAW' });
    }
  });

test('C04 repeatable query cost replay', async ({ page, browser, request }, info) => {
  test.skip(process.env.REPORT_SNAPSHOT_TEST !== '1' || process.env.REPORT_COST_GATE !== '1');
  test.setTimeout(2400000);
  const { measureReportCost } = await import('./report-cost');
  await measureReportCost(info, async (measure) => {
    for (const n of process.env.REPORT_COST_AGENT_ONLY === '1' ? [] : [1, 10, 100]) {
      const { cmd, code } = await publishEntry(request);
      const rows = {
        main: Array.from({ length: n }, (_, k) => ({
          key: 'r' + k,
          values: { e2et_order_remark: 'East' + k, e2et_order_amount: 11 + k },
        })),
      };
      let i = 0;
      await measure(
        'entry-' + n,
        () =>
          request.post(entryApi, {
            timeout: 90000,
            data: {
              ...cmd,
              period: 2030 + i++ + '-01',
              expected: 0,
              action: 'SUBMIT',
              requestId: randomUUID(),
              rows,
            },
          }),
        (data) => expect(data.current.revision).toBe(1),
      );
      const db = await entryDatabase();
      try {
        expect(
          (
            await db.query(
              'select count(*)::int n,sum(e2et_order_amount)::int total from mt_e2et_order where e2et_order_title=$1',
              [code],
            )
          ).rows,
        ).toEqual([{ n: n * i, total: (i * n * (21 + n)) / 2 }]);
      } finally {
        await db.end();
      }
    }
    const user = await actor(page, browser, [], 'all', false);
    try {
      const api = '/api/ai/aurabot/conversations';
      const client = user.context.request;
      await user.page.close();
      const expected: string[] = [];
      expect((await (await client.get(api)).json()).data).toEqual([]);
      for (const n of [1, 10, 50]) {
        while (expected.length < n) {
          const item = await post(client, api, { newConversation: true });
          expected.push(String(item.conversationId));
        }
        await measure(
          'agent-' + n,
          () => client.get(api),
          (data) => {
            expect(
              data.map((x: { conversationId: unknown }) => String(x.conversationId)).sort(),
            ).toEqual([...expected].sort());
            for (const item of data) expect(item.messageCount).toBe(0);
          },
        );
      }
      const peer = (await (await request.get(api)).json()).data;
      for (const row of peer) expect(expected).not.toContain(String(row.conversationId));
    } finally {
      await user.context.close();
    }
  });
});

if (process.env.REPORT_C05 === '1' && process.env.REPORT_SNAPSHOT_TEST === '1') {
  test('P1 C05 generated chart capacities and published detail fallbacks', async ({
    page,
    request,
  }) => {
    test.setTimeout(420000);
    const { outputs, release, revise } = await import('./report-output-c05');
    const { analysisReport } =
      await import('~/plugins/core-designer/components/report-designer/contract/analysis');
    const { bindAnalysis } =
      await import('~/plugins/core-designer/components/report-designer/contract/analysisBinding');
    const { analysisSpec } = await import('~/framework/smart/charts/analysis-chart');
    const { code: key, cmd } = await publishEntry(request);
    const records = Array.from({ length: 81 }, (_, k) => ({
      label: 'K' + String(k + 1).padStart(3, '0'),
      amount: (10101 + 100 * k) / 100,
    }));
    await post(request, entryApi, {
      ...cmd,
      action: 'SUBMIT',
      expected: 0,
      requestId: randomUUID(),
      rows: {
        main: records.map(({ label, amount }) => ({
          key: label,
          values: { e2et_order_remark: label, e2et_order_amount: amount },
        })),
      },
    });
    for (const [mark, max] of [
      ['pie', 14],
      ['horizontalBar', 27],
      ['line', 80],
    ] as const) {
      const generate = (limit: number) => {
        const query = {
          type: 'aggregate' as const,
          modelCode: 'e2et_order',
          dimensions: ['e2et_order_remark'],
          metrics: [{ field: 'e2et_order_amount', aggregation: 'sum' as const, alias: 'gross' }],
          orderBy: [{ field: 'gross', direction: 'asc' as const }],
          filters: [{ field: 'e2et_order_title', operator: 'eq' as const, value: key }],
          limit,
        };
        return analysisReport(
          bindAnalysis(query, ['e2et_order_remark', 'gross'])!,
          { e2et_order_remark: 'Key', gross: 'Gross' },
          'Orders ' + limit,
          'block',
          analysisSpec(query, mark),
          'No.',
          '',
        );
      };
      const invalid = generate(max);
      invalid.page.requireCharts = true;
      const source = invalid.datasets[0].source;
      if (source.kind !== 'analysis') throw new Error('Missing analysis source');
      source.query.limit = max + 1;
      const rejected = await save(request, id(), invalid);
      const pub = '/api/report-publications/' + rejected.pid;
      const denied = await request.post(pub, {
        data: { action: 'PUBLISH', expected: 0, revision: 1, role: '*' },
      });
      expect(denied.status()).toBe(422);
      expect(await denied.text()).toContain('CHART_CAPACITY');
      expect((await (await request.get(pub)).json()).data).toHaveLength(0);
      const initial = generate(max);
      initial.page.requireCharts = true;
      const { pid } = await save(request, id(), initial);
      for (const revision of [1, 2]) {
        const limit = max + revision - 1;
        if (revision === 2) await revise(request, pid, generate(limit));
        await release(request, pid, revision);
        await page.goto('/reports/view/' + pid);
        // The default rendering inserts a full chart above the history disclosure.
        await expect(page.getByTestId('reader-query').getByTestId('sealed-preview')).toBeVisible({
          timeout: 30000,
        });
        const run = await sealBlock(page);
        const check = page.getByTestId('sealed-preview').getByTestId('output-check');
        await expect(check).toContainText(
          revision === 1 ? /静态图片|print image/ : /容量|超限|上限|capacity/i,
        );
        const { result, excel, document } = await outputs(page, run, mark + limit);
        for (const [kind, pages] of Object.entries(result)) {
          const matches = [...pages.join('\n').matchAll(/(K\d{3})[\s,]+(\d+\.\d+)/g)];
          expect(
            matches.map((m) => [m[1], Math.round(Number(m[2]) * 100)]),
            kind + mark + limit,
          ).toEqual(records.slice(0, limit).map((r) => [r.label, Math.round(r.amount * 100)]));
        }
        expect(excel.includes(Buffer.from('xl/media/'))).toBe(revision === 1);
        expect(document.includes(Buffer.from('/Subtype /Image'))).toBe(revision === 1);
      }
    }
  });

  test('P1 C05 cross expansion, nested orders, consecutive releases and historical print', async ({
    request,
    page,
  }) => {
    test.setTimeout(270000);
    const { outputs, release, revise, read, pdf } = await import('./report-output-c05');
    const { doc, key } = await seed(request, request, true);
    doc.page.maxDataRows = 6;
    doc.page.subtotalSource = 'balance';
    for (const cell of doc.layout.cells)
      if (['paidLine', 'balance', 'receiptsSum'].includes(cell.id))
        cell.format = { kind: 'number', scale: 2 };
    const add = async (n: number) =>
      post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: key + 'receiptsQ' + String(n).padStart(2, '0'),
        e2et_order_remark: 'R1',
        e2et_order_desc: 'S01',
        e2et_order_amount: n / 100,
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_date: '2026-10-01',
      });
    for (let i = 1; i <= 8; i++) await add(i);
    const { pid } = await save(request, id(), doc);
    let original: string[] = [];
    let history = '';
    for (const revision of [1, 2]) {
      const n = revision === 1 ? 8 : 9;
      if (revision === 2) {
        await add(n);
        doc.page.maxDataRows = 5;
        doc.title = 'Release two';
        await revise(request, pid, doc);
      }
      await release(request, pid, revision);
      await page.goto('/reports/view/' + pid);
      const run = await sealBlock(page);
      expect(run.revision).toBe(revision);
      expect(run.pages).toBeGreaterThan(3);
      const { result, root } = await outputs(page, run, 'cross' + revision);
      const expected = Array.from({ length: n }, (_, k) => 'Q' + String(k + 1).padStart(2, '0'));
      const balances = [7500 - (n * (n + 1)) / 2, 4000, 19800, 1500];
      let running = 0;
      const observed: number[] = [];
      for (let i = 1; i <= run.pages; i++) {
        const p = (await read(request, root + '/pages/' + i)).pages[0];
        const amounts = p.lines.flatMap((l: { boxes: { id: string; raw: string }[] }) =>
          l.boxes.filter((b) => b.id === 'balance').map((b) => Math.round(Number(b.raw) * 100)),
        );
        observed.push(...amounts);
        const subtotal = amounts.reduce((a: number, b: number) => a + b, 0);
        expect(
          [p.brought, p.subtotal, p.cumulative].map((v) => Math.round(Number(v) * 100)),
        ).toEqual([running, subtotal, running + subtotal]);
        for (const [kind, pages] of Object.entries(result)) {
          const totals = pages[i - 1].match(/承前\s*([\d.]+)\s*本页\s*([\d.]+)\s*累计\s*([\d.]+)/);
          expect(
            totals?.slice(1).map((s) => Math.round(Number(s) * 100)),
            kind + ' totals page ' + i,
          ).toEqual([running, subtotal, running + subtotal]);
        }
        running += subtotal;
      }
      expect(observed).toEqual(balances);
      for (const [kind, pages] of Object.entries(result)) {
        const text = pages.join('\n');
        expect((text.match(/Q\d\d/g) || []).sort(), kind).toEqual(expected);
        expect((text.match(/P[1-4]\b/g) || []).sort(), kind).toEqual(['P1', 'P2', 'P3', 'P4']);
        const amounts = Array.from(text.matchAll(/(P[1-4]|Q\d{2})[\s,]+(\d+(?:\.\d+)?)/g), (m) => [
          m[1],
          Math.round(Number(m[2]) * 100),
        ]).sort();
        expect(amounts, kind).toEqual([
          ['P1', 10000],
          ['P2', 15000],
          ['P3', 16000],
          ['P4', 27000],
          ...expected.map((label, i) => [label, i + 1]),
        ]);
        const children = Array.from(text.matchAll(/(O\d)\s*·\s*(\d+)/g), (m) => [
          m[1],
          Number(m[2]),
        ]).sort();
        expect(children, kind).toEqual([
          ['O1', 125],
          ['O2', 200],
          ['O3', 200],
          ['O4', 198],
          ['O5', 285],
        ]);
        expect(text, kind).toContain((balances[0] / 100).toFixed(2));
        expect(text, kind).toContain((325 - balances[0] / 100).toFixed(2));
        for (const page of pages)
          for (const month of ['2026-09', '2026-10', '2026-11'])
            expect(page, kind).toContain(month);
      }
      if (revision === 1) {
        original = result.print;
        history = root;
      } else expect(result.print).not.toEqual(original);
    }
    const repeated = await request.get(history + '/print');
    expect(repeated.status()).toBe(200);
    expect(pdf(await repeated.body())).toEqual(original);
    writeFileSync(test.info().outputPath('reprint.pdf'), await repeated.body());
    await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 2 });
    expect([403, 404, 409, 410]).toContain((await request.get(history + '/print')).status());
  });

  test('P1 C05 natural inbox delivery and retry from the same sealed snapshot', async ({
    request,
    page,
  }, info) => {
    test.setTimeout(230000);
    const { release, token, read, download, workbook, checksum } =
      await import('./report-output-c05');
    const { doc, key } = await seed(request, request, true);
    doc.page.subtotalSource = 'balance';
    const { pid } = await save(request, id(), doc);
    await release(request, pid, 1);
    const db = await entryDatabase();
    const path = '/api/report-schedules/runtime';
    const jobPath = '/api/report-jobs/';
    const subscriptions: string[] = [];
    const name = 'c05_' + randomUUID().replaceAll('-', '');
    const receipts = [];
    try {
      const now = Date.now();
      const due = new Date(Math.ceil((now + 30000) / 60000) * 60000);
      const input = { pid, revision: 1, publication: 1, parameters: {} };
      const registration = async (timing: object) => {
        const headers = token();
        const data = { input, zone: 'UTC', format: 'xlsx', ...timing };
        const register = async () => {
          const result = await request.post(path, { headers, data });
          expect(result.status(), (await result.text()).slice(0, 240)).toBe(200);
          return (await result.json()).data as string;
        };
        const subscription = await register();
        subscriptions.push(subscription);
        expect(subscription).toMatch(/^[0-9a-f-]{36}$/);
        expect(await register()).toBe(subscription);
        return subscription;
      };
      const scheduled = await registration({
        cron: '0 ' + due.getUTCMinutes() + ' ' + due.getUTCHours() + ' * * *',
      });
      const once = new Date(Date.now() + 9000);
      const retry = await registration({ firstAt: once.toISOString() });
      // Local rpt_* fixtures only. Reject the first artifact commit for this one
      // subscription. All scheduling, checkpointing, retries and writes use real workers.
      await db.query(`
    create function ${name}() returns trigger language plpgsql as $$
    begin raise exception 'test serialization failure' using errcode='40001'; end $$;
    create trigger ${name} before update of artifact on ab_report_job
    for each row when (new.subscription_id='${retry}'::uuid and new.fence=1 and new.state='SUCCEEDED')
    execute function ${name}()`);
      const history = async () => await read(request, '/api/report-runs?pid=' + pid);
      const jobs = async (id: string) =>
        (await history()).filter((v: { subscriptionId: string }) => v.subscriptionId === id);
      expect(await jobs(scheduled)).toEqual([]);
      expect(await jobs(retry)).toEqual([]);
      await expect
        .poll(async () => (await jobs(retry))[0]?.state, { timeout: 32000, intervals: [300, 600] })
        .toBe('WAIT_RETRY');
      const failed = (await jobs(retry))[0];
      expect(failed.digest).toBeTruthy();
      expect(failed.deliveredAt).toBeFalsy();
      expect(failed.checksum).toBeFalsy();
      expect((await request.get('/api/report-artifacts/' + failed.jobId + '/content')).ok()).toBe(
        false,
      );
      // A newly committed receipt must not be included in the sealed retry.
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: key + 'receiptsZ99',
        e2et_order_remark: 'R1',
        e2et_order_desc: 'S01',
        e2et_order_amount: 9,
        e2et_order_type: 'normal',
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_date: '2026-10-01',
      });
      for (const id of [retry, scheduled]) {
        await expect
          .poll(async () => (await jobs(id))[0]?.state, {
            timeout: 95000,
            intervals: [500, 1000, 1500],
          })
          .toBe('SUCCEEDED');
        const list = await jobs(id);
        expect(list).toHaveLength(1);
        const job = list[0];
        const expected = id === retry ? once : due;
        expect(new Date(job.scheduledAt).getTime()).toBe(expected.getTime());
        expect(new Date(job.deliveredAt).getTime()).toBeGreaterThanOrEqual(expected.getTime());
        const attempts = await read(request, jobPath + job.jobId + '/attempts');
        expect(attempts.map((a: { outcome: string }) => a.outcome)).toEqual(
          id === retry ? ['TRANSIENT', 'SUCCEEDED'] : ['SUCCEEDED'],
        );
        if (id === retry) {
          expect(job.jobId).toBe(failed.jobId);
          expect(job.digest).toBe(failed.digest);
          expect(job.sealedAt).toBe(failed.sealedAt);
        }
        const bytes = await download(request, job.jobId);
        expect(checksum(bytes)).toBe(job.checksum);
        const body = workbook(bytes).join('\n');
        expect(body).toContain(id === retry ? '328' : '319');
        expect(body.includes('Z99')).toBe(id === scheduled);
        expect(
          (
            await db.query(
              'select count(*)::int n,count(artifact)::int files from ab_report_job where subscription_id=$1',
              [id],
            )
          ).rows,
        ).toEqual([{ n: 1, files: 1 }]);
        receipts.push({
          expected,
          attempts,
          digest: job.digest,
          checksum: job.checksum,
          delivered: job.deliveredAt,
        });
        writeFileSync(info.outputPath(id === retry ? 'retry.xlsx' : 'scheduled.xlsx'), bytes);
      }
      writeFileSync(info.outputPath('delivery.json'), JSON.stringify(receipts));
      await page.goto('/reports/view/' + pid + '?jobs=1');
      await expect(page.getByTestId('run-history').locator('a')).toHaveCount(2, { timeout: 30000 });
      await page.getByTestId('run-history').screenshot({ path: info.outputPath('inbox.png') });
      const manual = await registration({ firstAt: new Date(Date.now() + 8000).toISOString() });
      await db.query(`drop trigger ${name} on ab_report_job;
      create trigger ${name} before update of artifact on ab_report_job for each row
      when(new.subscription_id='${manual}'::uuid and new.fence<=3 and new.state='SUCCEEDED')
      execute function ${name}()`);
      await expect
        .poll(async () => (await jobs(manual))[0]?.state, { timeout: 48000 })
        .toBe('FAILED');
      const original = (await jobs(manual))[0];
      expect(original.digest).toBeTruthy();
      await page.goto('/home?workspace=analysis&task=failures#tasks');
      const hub = page.getByTestId('report-task-center');
      const delivery = hub.locator('[data-job="' + original.jobId + '"]');
      await expect(delivery).toContainText(/临时故障|Transient error/, { timeout: 20000 });
      await delivery.screenshot({ path: info.outputPath('failed.png') });
      const endpoint = '/api/report-portal/tasks/' + original.jobId + '/retry';
      const response = page.waitForResponse((r) => r.url().endsWith(endpoint));
      const end_retry = await beginSegment(page, 'retry');
      await delivery.getByRole('button', { name: /重试本次交付|Retry delivery/ }).click();
      expect((await response).status()).toBe(200);
      expect((await request.post(endpoint)).status()).toBe(409);
      await expect
        .poll(async () => (await jobs(manual))[0]?.state, { timeout: 30000 })
        .toBe('SUCCEEDED');
      const recovered = await jobs(manual);
      expect(recovered).toHaveLength(1);
      expect(recovered[0]).toMatchObject({
        jobId: original.jobId,
        digest: original.digest,
        attempts: 4,
      });
      expect(checksum(await download(request, original.jobId))).toBe(recovered[0].checksum);
      await hub.getByRole('button', { name: /刷新任务|Refresh tasks/ }).click();
      await expect(delivery.getByTestId('delivery-receipt')).toHaveText(new RegExp(original.jobId));
      await end_retry();
      await delivery.screenshot({ path: info.outputPath('receipt.png') });
    } finally {
      try {
        await db.query(
          'drop trigger if exists ' +
            name +
            ' on ab_report_job; drop function if exists ' +
            name +
            '()',
        );
      } finally {
        await db.end();
        for (const id of subscriptions) await request.delete(path + '/' + id);
      }
    }
  });
}

if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  test('P1 C06 group membership follows the printed row even for identical totals', async ({
    page,
    request,
  }, info) => {
    const { code } = await sequenceFixture(request, 4);
    const doc = reductionFixture(code);
    doc.layout = {
      kind: 'block',
      blocks: [
        {
          kind: 'groupedTable',
          id: 'grouped',
          dataset: 'orders',
          repeatHeader: true,
          grandTotal: true,
          groups: [{ field: 'seq', subtotal: true }],
          measures: ['amount'],
        },
      ],
    };
    const { pid } = await save(request, id(), doc);
    await page.goto('/report-designer/' + pid);
    const run = await sealBlock(page);
    const graph = await sealedLineage(request, run.runId);
    const items = graph.instances!.instances!;
    expect(items.map((e) => e.sourceRows)).toEqual([
      [1],
      [1],
      [2],
      [2],
      [3],
      [3],
      [4],
      [4],
      [1, 2, 3, 4],
    ]);
    expect(items.map((e) => e.ranges?.[0])).toEqual([
      ...Array(4).fill(['group/1', 'subtotal/1']).flat(),
      'total/0',
    ]);
    const sealed = page.getByTestId('sealed-preview'),
      trace = sealed.getByTestId('result-lineage');
    await trace.locator('summary').first().click();
    for (const i of [0, 2, 5, 8]) {
      await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
      const cell = sealed.locator('[data-instance="' + items[i].positions!.at(-1) + '"]');
      await expect(cell).toContainText(i === 8 ? '4' : '1');
      await cell.click();
      await expect(trace.getByTestId('instance-trail').locator('select')).toHaveValue(String(i));
      await expect(trace.getByTestId('instance-ranges')).toContainText(
        items[i].sourceRows!.join(', '),
      );
    }
    await trace.getByTestId('instance-trail').screenshot({ path: info.outputPath('group.png') });
  });

  test('P1 C06 matrix hit is positional and unsupported independent review cannot apply', async ({
    page,
    request,
  }, info) => {
    const { code } = await sequenceFixture(request, 4);
    const doc = reductionFixture(code);
    const cell = doc.layout.cells[0];
    cell.content.expr = {
      kind: 'lookup',
      op: 'index',
      args: [cell.content.expr.over, { kind: 'number', value: '3' }],
    };
    const { pid } = await save(request, id(), doc);
    await page.goto('/report-designer/' + pid);
    const run = await sealBlock(page);
    const graph = await sealedLineage(request, run.runId);
    const entry = graph.instances!.instances!.find((v) => v.target === 'allRows')!;
    expect(entry.ranges).toEqual(['matrix/B2:B2/4/1', 'hit/B2:B2/4/1/3/1/value']);
    const sealed = page.getByTestId('sealed-preview'),
      trace = sealed.getByTestId('result-lineage');
    await trace.locator('summary').first().click();
    await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
    await sealed.locator('[data-source="allRows"]').click();
    await expect(trace.getByTestId('instance-ranges')).toContainText('B2:B2 [3, 1]');
    await trace.getByTestId('instance-trail').screenshot({ path: info.outputPath('matrix.png') });
    const q = page.getByTestId('report-quality');
    await q.locator('summary').first().click();
    await q.getByTestId('repair-field').selectOption('seq');
    const response = page.waitForResponse((r) =>
      r.url().endsWith('/api/report-definitions/quality/repair'),
    );
    await q.getByTestId('repair-review-results').click();
    const result = await response;
    expect(result.status()).toBe(422);
    expect(await result.text()).toContain('NO_EVIDENCE');
    await expect(q.getByTestId('repair-confirm')).toHaveCount(0);
  });

  test('P1 C06 window scopes distinguish calendar history and missing months', async ({
    page,
    request,
  }, info) => {
    const { doc } = await seed(request, request, true);
    const { pid } = await save(request, id(), doc);
    await page.goto('/report-designer/' + pid);
    const run = await sealBlock(page);
    const items = (await sealedLineage(request, run.runId)).instances!.instances!;
    const months = items.filter((v) => v.target === 'mom');
    expect(months.map((v) => v.ranges?.[0])).toEqual(
      expect.arrayContaining(['window/growth/2026-11/2026-10/2026-11/null']),
    );
    expect(items.find((v) => v.target === 'running')?.ranges).toEqual([
      'window/runningSum/2026-11/2026-09/2026-11/value',
    ]);
    expect(items.find((v) => v.target === 'yoy')?.ranges).toEqual([
      'window/growth/2026-11/2025-11/2026-11/value',
    ]);
    const sealed = page.getByTestId('sealed-preview'),
      trace = sealed.getByTestId('result-lineage');
    await trace.locator('summary').first().click();
    await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
    await sealed.locator('[data-source="mom"]').nth(1).click();
    await expect(trace.getByTestId('instance-ranges')).toContainText(/空值|Null/);
    await trace.getByTestId('instance-trail').screenshot({ path: info.outputPath('window.png') });
  });
}

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  for (const mode of ['cellGrid', 'block'])
    for (const english of [false, true])
      test(
        'P1 C08 ' +
          mode +
          (english ? ' English' : ' Chinese') +
          ' dictionary import, correct, post and reload',
        async ({ page, request, baseURL }, info) => {
          test.setTimeout(90000);
          const db = await entryDatabase(),
            code = id(),
            doc = orderEntry(code);
          const inserted: string[] = [];
          try {
            // Hold the session lock until fixture cleanup closes this connection.
            await db.query("select pg_advisory_lock(hashtextextended('report-c08-dictionary', 0))");
            // Existing local fixtures may predate the bilingual plugin resources.
            for (const [key, value] of [
              ['e2et_order_type.normal', 'Normal'],
              ['e2et_order_status.draft', 'Draft'],
            ]) {
              const pid = randomUUID().replaceAll('-', '').slice(0, 24);
              const setup = await db.query(
                `insert into ab_i18n_resource(pid,tenant_id,i18n_key,lang,value,source,status)
     select $1,d.tenant_id,$2::varchar,'en-US',$3,'import','approved' from ab_dict d where code='e2et_order_type' and is_current and not deleted_flag
     and not exists (select 1 from ab_i18n_resource where tenant_id=d.tenant_id and i18n_key=$2 and lang='en-US' and not deleted_flag)
     returning pid`,
                [pid, 'dict.' + key + '.label', value],
              );
              if (setup.rowCount) inserted.push(pid);
            }
            if (mode === 'block') {
              const chart = load('charts.block');
              doc.layout = { kind: 'block', blocks: chart.layout.blocks.slice(0, 1) };
              doc.measures = chart.measures.slice(0, 1);
              delete doc.fill.tables[0].columns[0].cell;
            }
            const { pid } = await save(request, code, doc);
            await post(request, '/api/report-publications/' + pid, {
              action: 'PUBLISH',
              revision: 1,
              expected: 0,
              role: '*',
            });
            await page
              .context()
              .addCookies([{ name: 'locale', value: english ? 'en-US' : 'zh-CN', url: baseURL! }]);
            const entry = page.getByTestId('report-entry'),
              tools = entry.getByTestId('entry-tools');
            const open = async () => {
              await page.goto('/reports/view/' + pid);
              await entry.getByLabel(/填报期间|Entry period/).fill('2026-10', { timeout: 30000 });
              await entry.getByRole('button', { name: /打开填报|Open entry/ }).click();
            };
            await page.setViewportSize({ width: 390, height: 844 });
            await open();
            const download = page.waitForEvent('download');
            await tools
              .getByRole('button', { name: /下载填报模板|Download entry template/ })
              .click();
            const x = await import('xlsx'),
              book = x.read(readFileSync(await (await download).path()), { type: 'buffer' }),
              sheet = book.Sheets[book.SheetNames[0]];
            expect(sheet.D1.v).toBe(english ? 'Order Type' : '订单类型');
            const amount = '123456789012.34';
            x.utils.sheet_add_aoa(
              sheet,
              [
                ['A', amount, code, '普通', 'bad', '是'],
                ['A', '100', code, 'Normal', 'bad', 'No'],
                ['C', '12', code, 'normal', english ? 'Draft' : '草稿', true],
              ],
              { origin: 'A2' },
            );
            await tools
              .getByTestId('entry-workbook')
              .setInputFiles({
                name: 'orders.xlsx',
                mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                buffer: x.write(book, { type: 'buffer', bookType: 'xlsx' }),
              });
            const staged = tools.getByTestId('entry-staged'),
              issues = tools.getByTestId('entry-issues');
            await expect(
              staged.getByRole('cell', { name: english ? 'Normal' : '普通', exact: true }),
            ).toHaveCount(3);
            await expect(issues.getByRole('button')).toHaveCount(3);
            await issues
              .getByRole('button')
              .filter({ hasText: /列 5|Column 5/ })
              .first()
              .click();
            const correction = tools.getByTestId('entry-correction');
            await correction
              .getByRole('combobox')
              .selectOption({ label: english ? 'Draft' : '草稿' });
            await correction
              .getByRole('button', { name: /更正本列相同错误|Correct matching errors/ })
              .click();
            await expect(issues.getByRole('button')).toHaveCount(1);
            await expect(
              staged.getByRole('cell', { name: english ? 'Draft' : '草稿', exact: true }),
            ).toHaveCount(3);
            await staged.screenshot({ path: info.outputPath('preview.png') });
            await staged.getByRole('button', { name: /载入并纠错|Load for correction/ }).click();
            await issues.getByRole('button').click();
            const duplicate = entry.locator('#entry-1-2-1');
            await expect(duplicate).toBeFocused();
            await duplicate.fill('B');
            await expect(issues.getByRole('button')).toHaveCount(0);
            await page.setViewportSize({ width: 390, height: 844 });
            const exact = entry.getByTestId('entry-exact').first();
            await expect(exact).toHaveText(amount);
            expect(
              await exact.evaluate(
                (e) =>
                  e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth,
              ),
            ).toBe(true);
            await exact.locator('..').screenshot({ path: info.outputPath('mobile.png') });
            const sending = page.waitForResponse(
              (r) => r.url().endsWith(entryApi) && r.request().postDataJSON().action === 'SUBMIT',
            );
            await entry.getByRole('button', { name: /提交填报|Submit entry/ }).click();
            const result = await sending;
            expect(result.status(), (await result.text()).slice(0, 154)).toBe(200);
            expect((await result.json()).data.current.state).toBe('POSTED');
            const stored = await db.query(
              'select e2et_order_type as kind,e2et_order_status as state,e2et_order_amount::text as amount from mt_e2et_order where e2et_order_title=$1 order by e2et_order_remark',
              [code],
            );
            expect(stored.rows).toEqual(
              [amount, '100.00', '12.00'].map((amount) => ({
                kind: 'normal',
                state: 'draft',
                amount,
              })),
            );
            await open();
            await expect(entry.locator('#entry-1-1-5 option:checked')).toHaveText(
              english ? 'Draft' : '草稿',
            );
            await expect(entry.getByTestId('entry-exact').first()).toHaveText(amount);
          } finally {
            try {
              for (const id of inserted)
                await db.query('delete from ab_i18n_resource where pid=$1', [id]);
            } finally {
              await db.end();
            }
          }
        },
      );
test('G02 bounded reader search rechecks live publication and favorite visibility', async ({
  page,
  request,
}) => {
  const code = id();
  const doc = orderEntry(code);
  delete doc.fill;
  doc.title = code;
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const path = '/api/report-library/page?section=favorite&query=' + code;
  const favorites = async () => (await (await request.get(path)).json()).data.items;
  expect(await favorites()).toEqual([]);
  await page.goto('/home?workspace=analysis');
  const center = page.getByTestId('analysis-center');
  const event = page.waitForResponse(
    (r) =>
      r.url().includes('/api/report-library/page?') &&
      new URL(r.url()).searchParams.get('query') === code,
  );
  await center.getByRole('searchbox').fill(code);
  const response = await event;
  expect((await response.body()).byteLength).toBeLessThanOrEqual(65536);
  expect(
    (await response.json()).data.items.map((x: { report: { pid: string } }) => x.report.pid),
  ).toEqual([pid]);
  const card = center.getByTestId('asset-report-' + pid);
  await card.getByRole('button', { name: /收藏|Favorite/ }).click();
  await expect.poll(favorites).toHaveLength(1);
  await center.getByTestId('center-favorite').click();
  await expect(center.getByTestId('center-favorite')).toHaveAttribute('aria-current', 'page');
  await center.getByRole('searchbox').fill(code);
  await expect(card).toBeVisible();
  await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
  await center.getByTestId('center-refresh').click();
  await expect.poll(favorites).toEqual([]);
  await expect(card).toHaveCount(0);
});

for (const mode of ['block', 'cellGrid'])
  test(
    'D01 D02 ' + mode + ' from catalog to results, export and return',
    async ({ page, request }, info) => {
      const code = id(),
        key = id();
      for (const [title, area, amount] of [
        [code, 'West', 325],
        [key, 'North', 285],
      ]) {
        await post(request, '/api/dynamic/e2et_order/create', {
          e2et_order_title: title,
          e2et_order_remark: area,
          e2et_order_amount: amount,
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
        });
      }
      const doc = orderEntry(code);
      delete doc.fill;
      if (mode === 'cellGrid') doc.layout.cells.push(load('charts.cellgrid').layout.cells[1]);
      const measure = id();
      const automatic = mode === 'block';
      if (automatic) {
        const table = block(
          { kind: 'model', modelCode: 'e2et_order' },
          'e2et_order_remark',
          'e2et_order_amount',
        );
        table.measures[0].label = measure;
        table.datasets[0].fields.push({
          id: 'e2et_order_title',
          type: 'string',
          nullable: false,
          label: 'Title',
        });
        table.datasets[0].filters = doc.datasets[0].filters;
        Object.assign(doc, table, { title: code });
      }
      doc.parameters = [
        {
          id: 'recordKey',
          kind: 'text',
          input: 'user',
          required: true,
          label: '订单编号',
          ...(automatic ? { default: code } : {}),
        },
      ];
      doc.datasets[0].filters[0].value = { kind: 'param', param: 'recordKey' };
      const { pid } = await save(request, code, doc);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      let starts = 0;
      page.on('request', (r) => {
        if (r.url().endsWith('/api/report-runs') && r.method() === 'POST') starts++;
      });
      await page.goto('/home');
      await page.getByTestId('open-analysis-center').click();
      const center = page.getByTestId('analysis-center');
      await center
        .getByTestId('center-shortcuts')
        .getByRole('button', { name: /查看报表|Reports/ })
        .click();
      await expect(center.getByTestId('workspace-role')).toHaveText(/管理工作区|Administration/);
      if (automatic) {
        await center.getByRole('searchbox').fill(measure);
        await expect(center.getByTestId('asset-report-' + pid)).toContainText(
          /命中报表指标|Matched report measure/,
        );
      }
      await center.getByRole('searchbox').fill(code);
      const link = center.getByTestId('asset-report-' + pid).getByRole('link');
      await expect(link).toBeVisible();
      await center.screenshot({ path: info.outputPath('center.png') });
      await link.click();
      const reader = page.getByTestId('reader-query'),
        run = reader.getByRole('button', { name: /^查询$|^Run query$/ });
      const input = page.getByLabel('订单编号');
      const result = reader.getByTestId('sealed-preview');
      if (!automatic) {
        await expect(run).toBeDisabled({ timeout: 20000 });
        expect(starts).toBe(0);
        await input.fill(code);
        await run.click();
      }
      await expect(result).toContainText('West', { timeout: 30000 });
      expect(starts).toBe(1);
      const personal = page.getByTestId('personal-queries');
      await personal.locator('summary').click();
      await personal.getByLabel(/方案名称|Query name/).fill('West orders');
      await personal.getByRole('button', { name: /保存当前条件|Save filters/ }).click();
      await expect(personal.getByRole('button', { name: 'West orders' })).toBeVisible();
      const comparison = reader.getByTestId('reading-analysis');
      await comparison.getByRole('button', { name: /固定本页对照|Pin page/ }).click();
      await comparison.getByLabel(/对照页内查找|Reference page search/).fill('325');
      await comparison
        .getByTestId('reference-page')
        .getByRole('button')
        .filter({ hasText: /325.*West/ })
        .click();
      await input.fill(key);
      await expect(result).toHaveCount(0);
      await run.click();
      await expect(result).toContainText('North', { timeout: 30000 });
      expect(starts).toBe(2);
      await expect(result).not.toContainText('West');
      await expect(comparison).toContainText('West');
      await expect(comparison).toContainText('North');
      await expect(
        comparison.getByTestId('reference-page').getByRole('button', { pressed: true }),
      ).toContainText('325');
      await comparison
        .getByTestId('current-page')
        .getByRole('button')
        .filter({ hasText: /285.*North/ })
        .click();
      await expect(comparison.getByRole('status')).toContainText('-40');
      await comparison.screenshot({ path: info.outputPath('compare.png') });
      await comparison.getByRole('button', { name: /定位到当前报表|Locate in report/ }).click();
      await expect(
        result
          .locator(automatic ? '[data-physical="Y2"]' : '[data-physical="B1"]')
          .filter({ hasText: '285' }),
      ).toBeInViewport();
      await comparison.getByRole('button', { name: /取消对照|Unpin/ }).click();
      await expect(comparison).not.toContainText('West');
      await comparison.getByRole('button', { name: /继续分析|Analyze results/ }).click();
      await personal.getByRole('button', { name: 'West orders' }).click();
      await expect(input).toHaveValue(code);
      await expect(result).toHaveCount(0);
      await input.fill(key);
      await expect(result).toContainText('North');
      await reader.screenshot({ path: info.outputPath('results.png') });
      const queued = page.waitForResponse(
        (r) => r.url().includes('/exports?format=xlsx') && r.request().method() === 'POST',
      );
      await result.getByRole('button', { name: /XLSX/ }).click();
      const accepted = await queued;
      expect(accepted.status()).toBe(202);
      const task = (await accepted.json()).data;
      await expect(reader.getByRole('link', { name: /查看我的任务|View tasks/ })).toBeVisible();
      const ready = reader.getByTestId('reader-download');
      await expect(ready).toBeVisible({ timeout: 30000 });
      const download = page.waitForEvent('download');
      await ready.click();
      const xlsx = await import('xlsx');
      const book = xlsx.read(readFileSync(await (await download).path()), { type: 'buffer' });
      const cells = book.SheetNames.map((name) => xlsx.utils.sheet_to_csv(book.Sheets[name])).join(
        ' ',
      );
      expect(cells).toContain('North');
      expect(cells).not.toContain('West');
      expect(cells).toContain('285');
      const diagnostics = reader.getByTestId('download-diagnostics');
      await diagnostics.getByRole('button').click();
      await expect(diagnostics).toContainText(task.jobId);
      await expect(diagnostics).toContainText(/文件连接等待|Artifact connection/);
      await expect(diagnostics).toContainText(/权限复验|Access recheck/);
      await expect(diagnostics).toContainText(/客户端核验|Client verification/);
      await expect(diagnostics).not.toContainText(key);
      await expect(diagnostics).not.toContainText('North');
      const replay = page.waitForEvent('download');
      await ready.click();
      expect(readFileSync(await (await replay).path())).toEqual(readFileSync(await (await download).path()));
      await page.setViewportSize({ width: 390, height: 844 });
      await expect.poll(() => reader.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
      const detail = reader.getByTestId('readable-detail');
      await expect(detail).toContainText('North');
      await expect(detail).not.toContainText('West');
      await expect.poll(() => detail.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
      await detail.screenshot({ path: info.outputPath('detail.png') });
      await reader.getByRole('button', { name: /纸面排版|Paper layout/ }).click();
      const viewport = reader.getByTestId('paper-viewport');
      const fits = () => viewport.evaluate((n) => n.scrollWidth <= n.clientWidth + 1);
      await expect.poll(fits).toBe(true);
      await reader.getByRole('button', { name: /原始大小|Actual size/ }).click();
      await expect.poll(fits).toBe(false);
      await reader.getByRole('button', { name: /适应宽度|Fit width/ }).click();
      await expect.poll(fits).toBe(true);
      await viewport.screenshot({ path: info.outputPath('paper-fit.png') });
      await page.screenshot({ path: info.outputPath('reader-mobile.png') });
      await diagnostics.screenshot({ path: info.outputPath('timing.png') });
      const revoked = await request.post('/api/report-runs/' + task.runId + '/revoke');
      expect(revoked.ok()).toBeTruthy();
      const unavailable = await request.get('/api/report-artifacts/' + task.jobId + '/content');
      expect(unavailable.status()).toBe(410);
      expect(unavailable.headers()['server-timing']).toBeUndefined();
      await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();
      await expect(center.getByRole('searchbox')).toHaveValue(code);
      await expect(
        center.getByTestId('center-shortcuts').getByRole('button', { name: /查看报表|Reports/ }),
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(link).toBeVisible();
      await center.getByRole('link', { name: /导出文件|Exports/ }).click();
      await expect(center.getByLabel(/任务分类|Task category/)).toHaveValue('exports');
    },
  );
for (const mode of ['block', 'grid'] as const) {
  test(
    'D05 D06 quick ' +
      mode +
      ' from orders to scoped publication, simulation, export and withdrawal',
    async ({ page, request, browser }, info) => {
      test.setTimeout(165000);
      const reader = await actor(
        page,
        browser,
        ['model.e2et_order.read', 'e2et.order.read', 'report.export.execute'],
        'all',
        false,
      );
      const tag = id(),
        tab = reader.page,
        client = tab.request;
      try {
        const other = await provisionOwnedTenantUser(page, tag, [reader.roleCode]);
        const code = await exploreOrders(request);
        await regionView(page, code, code, true);
        const result = page.getByTestId('explore-result');
        for (const amount of ['40', '50', '90']) await expect(result).toContainText(amount);
        await result.screenshot({ path: info.outputPath('totals.png') });
        await command(
          page,
          mode === 'grid' ? /生成自由表格|Create CellGrid/ : /生成区块报表|Create Block/,
        ).click();
        await page.getByTestId('confirm-conversion').click({ timeout: 15000 });
        await page
          .getByRole('link', { name: /选择分享对象|Choose readers/ })
          .click({ timeout: 25000 });
        await page.waitForURL('**/report-designer/*#publish');
        const pid = new URL(page.url()).pathname.split('/').pop()!;
        const api = '/api/report-publications/' + pid;
        const panel = page.getByTestId('publication');
        const kind = panel.getByLabel(/分享对象|Share with/);
        const publish = panel.getByRole('button', { name: /发布当前版本|Publish revision/ });
        await expect(kind).toBeVisible({ timeout: 30000 });
        const simulate = panel.getByTestId('simulate-reader');
        const pick = async (target: typeof panel, keyword: string) => {
          await target.getByRole('searchbox').fill(keyword);
          await target
            .locator('label')
            .filter({ hasText: keyword })
            .getByRole('checkbox')
            .check({ timeout: 15000 });
        };
        await kind.selectOption('user');
        await expect(publish).toBeDisabled();
        await pick(panel.getByTestId('share-target'), reader.roleCode);
        await panel.getByRole('button', { name: /模拟读者|Simulate reader/ }).click();
        const check = async (key: string, allow: boolean) => {
          await pick(simulate, key);
          await simulate.getByRole('button', { name: /检查权限|Check access/ }).click();
          const state = simulate.getByRole('status');
          await expect(state).toContainText(
            allow ? /阅读 · 允许|View · Allowed/ : /阅读 · 拒绝|View · Denied/,
          );
          await expect(state).toContainText(
            allow ? /导出 · 允许|Export · Allowed/ : /导出 · 拒绝|Export · Denied/,
          );
        };
        await check(tag, false);
        await check(reader.roleCode, true);
        if (mode === 'grid') {
          const create = (name: string, data: Record<string, unknown>) =>
            post(request, '/api/dynamic/' + name + '/create', data);
          const root = await create('org_department', { org_dept_code: tag, org_dept_name: tag });
          const dept = await create('org_department', {
            org_dept_code: tag + 's',
            org_dept_name: 'Sub',
            org_dept_parent_id: root.pid,
          });
          const pos = await create('org_position', {
            org_pos_code: tag,
            org_pos_name: tag,
            org_pos_level: '1',
            org_pos_dept_id: dept.pid,
          });
          await create('org_employee', {
            org_emp_code: tag,
            org_emp_name: 'Reader',
            org_emp_dept_id: dept.pid,
            org_emp_position_id: pos.pid,
            org_emp_status: 'active',
            org_emp_type: 'human',
            org_emp_member_id: reader.memberPid,
            org_emp_user_id: reader.userPid,
          });
          for (const k of ['department', 'department_tree']) {
            await kind.selectOption(k);
            await expect(simulate.getByRole('status')).toHaveCount(0);
            await panel.getByTestId('share-target').getByRole('searchbox').fill(tag);
            await panel
              .getByTestId('share-target')
              .locator('label')
              .filter({ hasText: tag, hasNotText: 'Sub' })
              .getByRole('checkbox')
              .check();
            await check(reader.roleCode, k === 'department_tree');
          }
        }
        await simulate.screenshot({ path: info.outputPath('simulation.png') });
        const data = { user: other.userPid, revision: 1, role: '@user:' + reader.userPid };
        expect((await client.post(api + '/simulate', { data })).status()).toBe(403);
        expect(
          (await request.post(api + '/simulate', { data: { ...data, revision: 99 } })).status(),
        ).toBe(412);
        expect(
          (await request.post(api + '/simulate', { data: { ...data, role: '@user:' } })).status(),
        ).toBe(422);
        await publish.click();
        await expect(panel).toContainText('#1', { timeout: 15000 });
        await page.reload();
        await expect(page.getByTestId('publication').getByLabel(/分享对象|Share with/)).toHaveValue(
          mode === 'grid' ? 'department_tree' : 'user',
          { timeout: 30000 },
        );
        const peer = await openAsRole(browser, other.email, other.password, 'zh-CN');
        try {
          const library = await peer.page.request.get('/api/report-library?pid=' + pid);
          expect((await library.json()).data).toEqual([]);
          expect((await peer.page.request.get('/api/report-library/embed?pid=' + pid)).status()).toBe(403);
          await peer.page.goto('/home?workspace=analysis#quick');
          await expect(peer.page.getByRole('link', { name: /快速制表|Quick report/ })).toHaveCount(0);
        } finally {
          await peer.context.close();
        }
        await tab.goto('/reports/view/' + pid);
        const run = await sealBlock(tab);
        for (const amount of ['40', '50', '90'])
          await expect(tab.getByTestId('sealed-preview')).toContainText(amount);
        const file = await client.post('/api/report-runs/' + run.runId + '/exports?format=pdf', {
          headers: { 'Idempotency-Key': id() },
        });
        const job = (await file.json()).data.jobId;
        await expect
          .poll(async () => (await jobStatus(client, '/api/report-jobs/' + job)).state, {
            timeout: 20000,
          })
          .toBe('SUCCEEDED');
        const url = '/api/report-artifacts/' + job + '/content';
        expect((await client.get(url)).ok()).toBeTruthy();
        await panel.getByRole('button', { name: /撤回发布|Withdraw release/ }).click();
        await expect(panel).toContainText('#2');
        await expect(tab.getByTestId('reader-shield')).toBeVisible({ timeout: 10000 });
        expect((await client.get(url)).status()).toBe(403);
      } finally {
        await reader.context.close();
      }
    },
  );
}
function periodOrders(code: string) {
  const doc = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  doc.title = code;
  doc.layout.blocks[0].columns[1].format = doc.measures[0].format = {
    kind: 'number',
    scale: 2,
    grouping: true,
  };
  doc.parameters = [
    { id: 'period', kind: 'dateRange', input: 'user', label: '订单期间', required: true },
  ];
  const ds = doc.datasets[0];
  ds.fields.push(
    { id: 'e2et_order_date', label: '订单日期', type: 'date', nullable: true },
    { id: 'e2et_order_title', label: '批次', type: 'string', nullable: false },
  );
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
    {
      field: 'e2et_order_date',
      operator: 'between',
      value: { kind: 'param', param: 'period' },
      missing: 'reject',
    },
  ];
  return doc;
}

async function anomalyOrders(request: APIRequestContext, processed: boolean) {
  const code = await exploreOrders(request),
    area = 'e2et_order_remark',
    amount = 'e2et_order_amount';
  for (const [region, n] of [
    ['East', 41],
    ['West', 42],
    [processed ? ' Central ' : 'Central', 400],
  ])
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_amount: n,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  const document = block({ kind: 'model', modelCode: 'e2et_order' }, area, amount);
  document.title = '区域销售' + code;
  const ds = document.datasets[0];
  ds.fields[0].label = '区域';
  ds.fields[1].label = '金额';
  ds.fields.push({ id: 'e2et_order_title', type: 'string', nullable: false, label: '批次' });
  ds.grain = [amount];
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  const publish = (expected: number) =>
    post(request, catalogApi, {
      code,
      expected,
      action: 'PUBLISH',
      recipe: {
        document,
        joins: [],
        steps: processed ? [{ kind: 'clean', field: area, op: 'trim' }] : [],
      },
    });
  await publish(0);
  return { code, area, amount, document, publish };
}

async function confirmPersonalTask(
  page: Page,
  request: APIRequestContext,
  listed: import('@playwright/test').Response,
  expected: string,
) {
  const followPath = '/api/report-portal/follow-up';
  const sourceRow = (await listed.json()).data[0];
  const payload = { ...listed.request().postDataJSON(), action: 'CREATE', pid: sourceRow.pid };
  const created = await Promise.all([
    post(request, followPath, payload),
    post(request, followPath, payload),
  ]);
  const ref = created[0][0]._task;
  expect(ref).toMatch(/^report-[a-f0-9]{64}$/);
  expect(created[1][0]._task).toBe(ref);
  const inbox = await page.context().newPage();
  await inbox.goto('/inbox');
  const item = inbox.locator('[data-testid^="inbox-row-"]').filter({ hasText: ref.slice(7, 15) });
  await expect(item).toHaveCount(1, { timeout: 20000 });
  await item.locator('[data-testid^="inbox-item-"]').click();
  const follow = inbox.getByTestId('follow-record');
  await expect(follow).toContainText(expected, { timeout: 15000 });
  expect(inbox.url()).toContain('follow=' + ref);
  expect(inbox.url()).not.toContain(sourceRow.pid);
  await follow.screenshot({ path: test.info().outputPath('follow.png') });
  inbox.once('dialog', (d) => d.accept());
  await follow.getByRole('button', { name: /标记完成|Mark complete/ }).click();
  await expect(follow).toContainText(/已完成|Completed/);
  await inbox.reload();
  await expect(follow).toContainText(/已完成|Completed/);
  await inbox.close();
  const taskData = { pid: ref, action: 'OPEN' };
  expect((await post(request, followPath, taskData))[0].pid).toBe(sourceRow.pid);
  expect(
    (
      await request.post(followPath, { data: { ...taskData, pid: 'report-' + '0'.repeat(64) } })
    ).status(),
  ).toBe(404);
  return { taskData, payload };
}

function anomalyQuestion(page: Page, code: string) {
  const question = page.getByTestId('shared-input');
  const ask = async (text: string) => {
    await question.fill(text);
    await question.press('Enter');
  };
  const run = async (op: string) => {
    await expect(page.getByTestId('ask-op')).toHaveValue(op);
    const executed = page.waitForResponse((r) => r.url().endsWith('/skill/execute'));
    await page.getByTestId('ask-confirm').click();
    const response = await executed;
    expect(response.ok(), (await response.text()).slice(0, 220)).toBeTruthy();
    const answer = (await response.json()).data.payload;
    expect(answer.source).toEqual({ kind: 'shared', code, version: 1 });
    await expect(page.getByTestId('explore-result')).toBeVisible();
    return answer;
  };
  return { ask, run };
}

test('D07 D08 certified business data, follow-ups and outlier evidence stay scoped to the live release', async ({
  request,
  page,
  browser,
}, info) => {
  test.setTimeout(185000);
  const {code,area,amount,document,publish} = await anomalyOrders(request,false);
  const endpoint = catalogApi + '/' + code + '/1/certification';
  const url = '/home?workspace=analysis#business';
  const directory = page.getByTestId('business-catalog');
  const card = directory.getByRole('article').filter({ hasText: code });
  await page.goto(url);
  await directory.getByRole('searchbox').fill(document.title, { timeout: 35000 });
  await expect(card).toContainText(/未认证|Uncertified/);
  const details = card.locator('summary');
  await details.click();
  await card.getByLabel(/业务负责人|Steward/).fill('华北财务' + code);
  await card.getByLabel(/每行代表|One row represents/).fill('一条订单');
  const stamp = new Date(Date.now() - 3 * 3600000);
  await card
    .locator('input[type=datetime-local]')
    .fill(new Date(stamp.getTime() - stamp.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  await card.getByLabel(/有效小时数|Valid hours/).fill('1');
  await card.getByRole('button', { name: /校验并认证|Validate and certify/ }).click();
  await expect(card).toContainText(/已过期|Stale/, { timeout: 20000 });
  expect((await request.post(endpoint, { data: { expected: 0, certified: false } })).status()).toBe(
    409,
  );
  await details.click();
  await card.getByLabel(/有效小时数|Valid hours/).fill('24');
  await card.getByRole('button', { name: /校验并认证|Validate and certify/ }).click();
  await expect(card).toContainText(/时效内|Current/);
  await directory.getByRole('searchbox').fill('华北财务' + code);
  await directory.getByRole('combobox').selectOption('certified');
  await card.screenshot({ path: info.outputPath('catalog.png') });
  const denied = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    const list = await denied.page.request.get(catalogApi + '/explore/published', {
      timeout: 20000,
    });
    expect(list.ok()).toBeTruthy();
    expect(await list.text()).not.toContain(code);
    expect(
      (
        await denied.page.request.post(endpoint, { data: { expected: 2, certified: false } })
      ).status(),
    ).toBe(403);
  } finally {
    await denied.context.close();
  }
  await card.getByRole('button', { name: /用此数据制表|Build report/ }).click();
  const {ask,run} = anomalyQuestion(page,code);
  await ask('按区域金额合计');
  expect((await run('sum')).totals.answer).toBe(573);
  const evidence = page.getByTestId('answer-evidence');
  const end_trace = await beginSegment(page, 'trace');
  await evidence.locator('summary').click();
  await expect(evidence).toContainText('Central = 400');
  await expect(evidence).toContainText('+358');
  await expect(evidence).toContainText(/异常候选|Potential outlier/);
  await expect(evidence).toContainText(code + ' v1');
  await evidence.getByRole('button', { name: /核对来源版本|Verify source revision/ }).click();
  await expect(evidence.getByTestId('source-proof')).toContainText('华北财务' + code);
  await evidence.screenshot({ path: info.outputPath('explain.png') });
  const followPath = '/api/report-portal/follow-up';
  const list = page.waitForResponse((r) => r.url().endsWith(followPath) && r.request().postDataJSON().action === 'LIST');
  await evidence
    .getByRole('button', { name: /核查原始记录|Inspect source records/ })
    .first()
    .click();
  const records = evidence.getByTestId('record-actions');
  await expect(records.locator('tbody tr')).toHaveCount(1);
  await expect(records).toContainText('Central');
  await expect(records).not.toContainText('West');
  const listed = await list;
  await end_trace();
  const {taskData} = await confirmPersonalTask(page,request,listed,'Central');
  await ask('改成平均值');
  expect((await run('avg')).totals.answer).toBe(95.5);
  await ask('改成最高还是最低');
  await expect(page.getByTestId('ask-confirm')).toHaveCount(0);
  await command(page, /手动指定口径|Specify manually/).click();
  await page.getByTestId('ask-axis').selectOption(area);
  await page.getByTestId('ask-field').selectOption(amount);
  await page.getByTestId('ask-op').selectOption('max');
  expect((await run('max')).totals.answer).toBe(400);
  await page.getByTestId('shared-question').locator('summary').filter({hasText:/最近问数|Recent questions/}).click();
  await page
    .getByTestId('shared-question')
    .getByRole('button', { name: /按区域金额合计/ })
    .click();
  expect((await run('sum')).totals.answer).toBe(573);
  await command(page, /生成区块报表|Create Block/).click();
  const conversion = page.waitForResponse(
    (r) => r.url().endsWith('/api/report-analysis/convert') && !!r.request().postDataJSON().token,
  );
  await page.getByTestId('confirm-conversion').click({ timeout: 15000 });
  const outputPid = (await (await conversion).json()).data.pid;
  await post(request, '/api/report-publications/' + outputPid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const trust = async () =>
    (await (await request.get('/api/report-library?pid=' + outputPid)).json()).data[0];
  expect(await trust()).toMatchObject({ sourceTrust: 'CURRENT' });
  expect((await trust()).dataAsOf).toBeTruthy();
  await expect(page.getByRole('link', { name: /选择分享对象|Choose readers/ })).toBeVisible({
    timeout: 20000,
  });
  await page.goto(exploreUrl);
  await command(page, /浏览业务目录|Browse business data/).click();
  await directory.getByRole('searchbox').fill(code);
  await card.getByRole('button', { name: /分析与问数|Analyze and ask/ }).click();
  await ask('按区域金额合计');
  expect((await run('sum')).totals.answer).toBe(573);
  await page.goto(url);
  await directory.getByRole('searchbox').fill(code);
  await details.click();
  await card.getByRole('button', { name: /撤销认证|Revoke certification/ }).click();
  await expect(card).toContainText(/未认证|Uncertified/);
  await post(request, endpoint, {
    expected: 3,
    certified: true,
    steward: 'Sales',
    grain: 'Order',
    dataAsOf: stamp.toISOString(),
    freshnessHours: 24,
  });
  await publish(1);
  expect((await trust()).sourceTrust).toBe('UNVERIFIED');
  expect((await trust()).dataAsOf).toBeFalsy();
  expect((await request.post(endpoint, { data: { expected: 2, certified: false } })).status()).toBe(
    409,
  );
  // Publishing in another session must invalidate an already visible card.
  await card.getByRole('button', { name: /分析与问数|Analyze and ask/ }).click();
  await expect(directory.getByRole('alert')).toBeVisible();
  await expect(card).toContainText('v2');
  await expect(page.getByTestId('shared-question')).toHaveCount(0);
  await expect(card).toContainText(/未认证|Uncertified/);
  await post(request, catalogApi, { code, action: 'WITHDRAW', expected: 2 });
  const removed = await request.post(followPath, { data: taskData });
  expect(removed.status()).toBe(410);
  expect(await removed.text()).not.toContain('Central');
  await directory.getByRole('button', { name: /刷新目录|Refresh catalog/ }).click();
  await expect(directory).toContainText(/没有匹配|No accessible/);
});
test('D09 drill, confirm once, replay and resolve a personal task', async ({
  page,
  request,
  browser,
}) => {
  const code = await exploreOrders(request);
  await regionView(page, code, code);
  const rows = page.getByTestId('record-actions');
  await page
    .getByTestId('explore-result')
    .getByRole('button', { name: /^40(\.00)?$/ })
    .first()
    .click();
  await expect(rows.locator('tbody tr')).toHaveCount(2);
  await expect(rows).not.toContainText('South');
  const add = rows.getByRole('button', { name: /发起跟进|Follow up/i }).first();
  page.once('dialog', (d) => d.dismiss());
  await add.click();
  await expect(rows.getByRole('button', { name: /发起跟进|Follow up/i })).toHaveCount(2);
  page.on('dialog', (d) => d.accept());
  const path = '/api/report-portal/follow-up';
  const response = page.waitForResponse((r) => r.url().endsWith(path));
  await add.click();
  const data = (await response).request().postDataJSON();
  const replay = await post(request, path, data);
  expect(replay.filter((r: any) => r._followUp !== 'none')).toHaveLength(1);
  const taskRef = replay.find((r: { _task?: string }) => r._task)._task;
  expect(taskRef).toMatch(/^report-[a-f0-9]{64}$/);
  expect((await request.post(path, { data: { ...data, pid: 'invalid' } })).status()).toBe(403);
  await rows.getByRole('button', { name: /跟进中|Resolve/ }).click();
  await expect(rows).toContainText(/已完成|Completed/);
  await rows.getByRole('button', { name: /刷新跟进|Refresh follow/ }).click();
  await expect(rows).toContainText(/已完成|Completed/);
  const denied = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    const foreign = await denied.page.request.post('/api/report-portal/explore/follow-up', {
      data: { action: 'OPEN', pid: taskRef },
    });
    expect(foreign.status()).toBe(404);
    expect(await foreign.text()).not.toContain('North');
    expect(
      (await denied.page.request.post('/api/report-portal/explore/follow-up', { data })).status(),
    ).toBe(403);
  } finally {
    await denied.context.close();
  }
});
test('F03 concurrent export replay returns one job and one verified file', async ({ request }) => {
  const { doc } = await seed(request, request, true);
  const { pid, version } = await save(request, id(), doc);
  const run = await request.post('/api/report-runs', {
    headers: { 'Idempotency-Key': id() },
    data: { pid, revision: version, parameters: {} },
  });
  const sealed = (await run.json()).data;
  expect(sealed.state).toBe('SUCCEEDED');
  const url = '/api/report-runs/' + sealed.runId + '/exports?format=';
  const headers = { 'Idempotency-Key': id() };
  const submit = async () => {
    const response = await request.post(url + 'xlsx', { headers });
    expect(response.status()).toBe(202);
    return (await response.json()).data.jobId;
  };
  const jobs = await Promise.all([submit(), submit(), submit()]);
  expect(new Set(jobs).size).toBe(1);
  expect((await request.post(url + 'pdf', { headers })).status()).toBe(409);
  const { read, download, checksum } = await import('./report-output-c05');
  const job = () => read(request, '/api/report-jobs/' + jobs[0]);
  await expect.poll(async () => (await job()).state, { timeout: 30000 }).toBe('SUCCEEDED');
  expect(await submit()).toBe(jobs[0]);
  const status = await job();
  expect(status.attempts).toBe(1);
  const bytes = await download(request, jobs[0]);
  expect(checksum(bytes)).toBe(status.checksum);
  const xlsx = await import('xlsx');
  const book = xlsx.read(bytes, { type: 'buffer' });
  expect(book.SheetNames).toHaveLength(2);
  const balances = book.SheetNames.flatMap((name) =>
    xlsx.utils
      .sheet_to_json<unknown[]>(book.Sheets[name], { header: 1 })
      .map((row) => row[14])
      .filter((value): value is number => typeof value === 'number'),
  );
  expect(balances).toEqual([75, 40, 198, 15]);
  expect(balances.reduce((sum, value) => sum + value, 0)).toBe(328);
});

test('D12 transfer without grants and reject a stale decision', async ({
  page,
  request,
  browser,
}) => {
  const { cmd } = await publishEntry(request, true);
  const reader = await actor(page, browser, [], 'all', false, false);
  try {
    await page.goto('/home?workspace=analysis#manage');
    const box = page.getByTestId('asset-stewards');
    await box.locator('summary').click({ timeout: 30000 });
    const next = box.getByRole('button', { name: /下一页|Next page/ });
    await next.click();
    await expect(box.getByText(/第 2|Page 2/)).toBeVisible();
    await box.getByLabel(/搜索资产|Find asset/).fill(cmd.pid);
    await box.getByLabel(/选择资产|Select asset/).selectOption(cmd.pid);
    const picker = box.getByTestId('grant-picker');
    await picker.getByRole('searchbox').fill(reader.roleCode);
    await picker
      .locator('label')
      .filter({ hasText: reader.roleCode })
      .getByRole('checkbox')
      .check();
    page.once('dialog', (d) => d.accept());
    const path = '/api/report-portal/stewards';
    const sent = page.waitForResponse(
      (r) => r.url().endsWith(path) && r.request().method() === 'POST',
    );
    await box.getByRole('button', { name: /转交负责人|Transfer responsibility/ }).click();
    const response = await sent;
    expect(response.status(), await response.text()).toBe(200);
    await expect(box.locator('p').first()).toContainText(reader.roleCode);
    expect((await request.post(path, { data: response.request().postDataJSON() })).status()).toBe(
      409,
    );
    expect((await reader.page.request.get(path)).status()).toBe(403);
    expect((await reader.page.request.get(path + '/mine')).status()).toBe(403);
    const owner = await actor(page, browser, [], 'all', false, true);
    try {
      await post(request, path, { report: cmd.pid, user: owner.userPid, expected: 1 });
      await owner.page.goto('/inbox');
      const notice = owner.page
        .locator('[data-testid^="inbox-row-"]')
        .filter({ hasText: 'Report handover' });
      await expect(notice).toHaveCount(1, { timeout: 20000 });
      await expect(notice).not.toContainText(cmd.pid);
      await notice.locator('[data-testid^="inbox-item-"]').click();
      const list = owner.page.getByTestId('my-responsibilities');
      await expect(list.getByRole('link')).toHaveAttribute('href', '/reports/view/' + cmd.pid);
      await list.screenshot({ path: test.info().outputPath('assigned.png') });
      expect((await owner.page.request.get(path)).status()).toBe(403);
      await post(request, path, { ...response.request().postDataJSON(), expected: 2 });
      expect((await (await owner.page.request.get(path + '/mine')).json()).data.items).toEqual([]);
    } finally {
      await owner.context.close();
    }
  } finally {
    await reader.context.close();
  }
});

test('D14 D11 reconcile six templates after switching releases and undo a trial', async ({
  page,
  request,
}) => {
  test.setTimeout(210000);
  const code = id();
  const modelCode = await physicalSource(
    request,
    'Industry',
    { area: 'string', line: 'string', amount: 'decimal', replacement: 'decimal' },
    [
      { area: 'North', line: 'a', amount: 12.25, replacement: 2 },
      { area: 'North', line: 'b', amount: -3.25, replacement: 3 },
      { area: 'East', line: 'c', amount: 21, replacement: 5 },
      { area: 'East', line: 'd', replacement: 6 },
    ],
    ['amount'],
  );
  const doc = block({ kind: 'model', modelCode }, modelCode + '_area', modelCode + '_amount');
  const ds = doc.datasets[0];
  ds.fields[1].nullable = true;
  ds.fields.push({ id: modelCode + '_line', label: 'Line', type: 'string', nullable: false });
  ds.grain.push(modelCode + '_line');
  const { market: edge, open } = await publishIndustry(page, request, code, doc);
  for (const [domain, total] of Object.entries({
    sales: '30.00',
    purchase: '10.00',
    inventory: '30.00',
    people: '21.00',
    project: '-3.25',
    finance: '30.00',
  })) {
    await edge.getByTestId('industry-' + domain).click();
    await edge.getByRole('button', { name: /核对模板|Verify template/ }).click();
    const proof = edge.getByTestId('template-proof');
    await expect(proof).toContainText(total, { timeout: 12000 });
    await expect(proof).toContainText(/(?:空值|Missing) 1 · (?:负数|Negative) 1/);
  }
  await edge.screenshot({ path: test.info().outputPath('controls.png') });
  await edge.getByRole('button', { name: /安装到个人模板|Install for me/ }).click();
  await expect(edge.getByTestId('installed-finance')).toBeVisible();
  const replacement = modelCode + '_replacement';
  ds.fields[1].id = replacement;
  ds.fields[1].nullable = false;
  doc.measures[0].field = replacement;
  doc.layout.blocks[0].columns[1].field = replacement;
  await post(request, catalogApi, {
    code,
    expected: 1,
    action: 'PUBLISH',
    recipe: { document: doc, joins: [] },
  });
  await open();
  await edge.getByRole('button', { name: /从上一版迁入模板|Import previous templates/ }).click();
  const stale = edge.getByTestId('installed-finance');
  await expect(stale.getByRole('alert')).toContainText(modelCode + '_amount');
  await expect(
    stale.getByRole('button', { name: /创建可编辑副本|Create editable copy/ }),
  ).toBeDisabled();
  const end_remap = await beginSegment(page, 'remap');
  await stale.getByRole('button', { name: /重新映射|Remap fields/ }).click();
  await edge.getByLabel(/数值字段|Numeric field/).selectOption(replacement);
  await edge.getByRole('button', { name: /核对模板|Verify template/ }).click();
  await expect(edge.getByTestId('template-proof')).toContainText('16.00');
  await end_remap();
  for (const factor of [1, 2]) {
    const { market } = await industryData(page, request, [
      ['East', 10 * factor],
      ['North', 30 * factor],
    ]);
    for (const [domain, value] of Object.entries({
      sales: 40,
      purchase: 20,
      inventory: 40,
      people: 30,
      project: 10,
      finance: 40,
    })) {
      await market.getByTestId('industry-' + domain).click();
      await market.getByRole('button', { name: /核对模板|Verify template/ }).click();
      await expect(market.getByTestId('template-proof')).toContainText(' ' + value * factor, {
        timeout: 12000,
      });
    }
    if (factor === 1) continue;
    await market.getByRole('button', { name: /安装到个人模板|Install for me/ }).click();
    await market
      .getByTestId('installed-finance')
      .getByRole('button', { name: /创建可编辑副本|Create editable copy/ })
      .click();
    const panel = page.getByTestId('batch-bindings');
    await panel.locator('summary').click();
    const op = panel.locator('select[name=opindicator]');
    await op.selectOption('avg');
    await panel.getByRole('button', { name: /对比两次|Compare live/ }).click();
    const total = panel.locator('tr').filter({ hasText: 'Σ · indicator' });
    await expect(total.locator('td').nth(1)).toHaveText('80');
    await expect(total.locator('td').nth(2)).toHaveText('40');
    await panel.getByRole('button', { name: /确认整批|Apply batch/ }).click();
    await expect(op).toHaveValue('avg');
    await command(page, /^撤销$|^Undo$/).click();
    await expect(op).toHaveValue('sum');
    await command(page, /^重做$|^Redo$/).click();
    await expect(op).toHaveValue('avg');
  }
});

if (process.env.REPORT_COST_GATE === '1')
  test('D13 compare serial and concurrent model preview under current grants', async ({
    request,
    page,
    browser,
  }, info) => {
    const extended = process.env.REPORT_E08 === '1';
    test.setTimeout(extended ? 900000 : 300000);
    const { measureReportCost } = await import('./report-cost');
    const reader = await actor(page, browser, [], 'all', false, false);
    try {
      const assets: string[] = [];
      for (let i = 0; i < 4; i++) {
        const key = id();
        for (let k = 1; k <= 24; k++)
          await post(request, '/api/dynamic/e2et_order/create', {
            e2et_order_title: key,
            e2et_order_remark: 'Line ' + k,
            e2et_order_amount: k,
            e2et_order_urgent: false,
            e2et_order_status: 'draft',
            e2et_order_type: 'normal',
          });
        const doc = block(
          { kind: 'model', modelCode: 'e2et_order' },
          'e2et_order_remark',
          'e2et_order_amount',
        );
        const ds = doc.datasets[0];
        ds.fields.push({ id: 'e2et_order_title', label: 'Key', type: 'string', nullable: false });
        ds.filters = [
          {
            field: 'e2et_order_title',
            operator: 'eq',
            value: { kind: 'literal', value: key },
            missing: 'reject',
          },
        ];
        assets.push((await save(request, id(), doc)).pid);
      }
      if (extended && process.env.REPORT_F123 === '1' && process.env.REPORT_G05 !== '1') {
        const { verifyPages } = await import('./report-cost');
        await verifyPages(request, assets[0], async () => {
          await save(
            request,
            id(),
            block(
              { kind: 'model', modelCode: 'e2et_order' },
              'e2et_order_remark',
              'e2et_order_amount',
            ),
          );
        });
      }
      if (extended && process.env.REPORT_G05 === '1') {
        expect(process.env.REPORT_F123).toBe('1');
        const db = await entryDatabase();
        try {
          const depth = async () =>
            Number(
              (await db.query('select count(*) n from ab_report_job where finished_at is null'))
                .rows[0].n,
            );
          const baseline = await depth();
          await measureReportCost(info, async (measure) =>
            ladder(measure, request, reader.page.request, assets[0]),
          );
          await expect.poll(depth, { timeout: 120000 }).toBeLessThanOrEqual(baseline);
        } finally {
          await db.end();
        }
        return;
      }
      await measureReportCost(info, async (measure) => {
        for (const concurrency of extended ? [1, 2, 4] : [1, 4]) {
          let i = 0;
          await measure(
            'D13-' + concurrency,
            () => request.post(preview(assets[i++ % assets.length]), { data: {} }),
            (data) => {
              expect(data.sources[0].rows).toBe(24);
              expect(Object.values(data.totals)).toContain(300);
            },
            concurrency,
          );
          for (const pid of assets)
            expect((await reader.page.request.post(preview(pid), { data: {} })).status()).toBe(403);
        }
        if (extended) await ladder(measure, request, reader.page.request, assets[0]);
      });
    } finally {
      await reader.context.close();
    }
  });

test('D11 batch field and expanded formula edits share one reversible history entry', async ({
  page,
  request,
}) => {
  const { code } = await sequenceFixture(request, 3);
  const { pid } = await save(request, id(), reductionFixture(code));
  await page.goto('/report-designer/' + pid);
  const panel = page.getByTestId('batch-bindings');
  await panel.locator('summary').click({ timeout: 25000 });
  const field = panel.locator('select[name=fieldamount]');
  const expr = panel.locator('input[name=cellallRows]');
  const original = await expr.inputValue();
  await field.selectOption('seq');
  await expr.fill('=SUM(');
  const trial = panel.getByRole('button', { name: /对比两次|Compare live/ });
  await trial.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expr.fill(original + '+1');
  await trial.click();
  const cell = panel.locator('tr').filter({ hasText: 'allRows' });
  await expect(cell.locator('td').nth(1)).toHaveText(/^3(\.0+)?$/);
  await expect(cell.locator('td').nth(2)).toHaveText(/^7(\.0+)?$/);
  await panel.getByRole('button', { name: /确认整批|Apply batch/ }).click();
  await expect(field).toHaveValue('seq');
  await command(page, /^撤销$|^Undo$/).click();
  await expect(field).toHaveValue('amount');
  await expect(expr).toHaveValue(original);
});

async function driftFixture(request:APIRequestContext){
  const code = await exploreOrders(request);
  const document = block(
    { kind: 'model', modelCode: 'e2et_order' },
    'e2et_order_remark',
    'e2et_order_amount',
  );
  const ds = document.datasets[0];
  ds.grain = ['e2et_order_amount'];
  ds.fields.push({ id: 'e2et_order_title', type: 'string', nullable: false, label: 'Batch' });
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  const publish = (expected: number) =>
    post(request, catalogApi, {
      code,
      expected,
      action: 'PUBLISH',
      recipe: { document, joins: [] },
    });
  await publish(0);
  const checked = (await (await request.get(catalogApi + '/' + code + '/1/check')).json()).data;
  const doc = structuredClone(document);
  doc.datasets = [
    {
      id: 'orders',
      fields: checked.fields,
      grain: checked.grain,
      orderBy: [],
      filters: [],
      source: { kind: 'shared', code, version: 1 },
    },
  ];
return {doc,code,document,publish};
}

test('D12 detect idle reports and shared version drift without rebinding', async ({
  request,
  page,
}, info) => {
  const {doc,code,document,publish}=await driftFixture(request);
  const { pid } = await save(request, id(), doc);
  const asset = async () =>
    (await (await request.get('/api/report-portal/stewards?query=' + pid)).json()).data.find(
      (a: { pid: string }) => a.pid === pid,
    );
  const path = '/api/report-portal/follow-up';
  const data = { dataset: doc.datasets[0], page: 1, action: 'LIST' };
  const records = await post(request, path, data);
  expect(records).toHaveLength(3);
  expect(
    records.map((r: any) => Number(r.e2et_order_amount)).sort((a: number, b: number) => a - b),
  ).toEqual([11, 29, 50]);
  expect((await asset()).idle).toBe(false);
  expect((await asset()).impact).toBeFalsy();
  const db = await entryDatabase();
  try {
    await db.query("update ab_report set created_at=now()-interval '91 days' where pid=$1", [pid]);
  } finally {
    await db.end();
  }
  document.title = code + ' updated';
  await publish(1);
  expect(await asset()).toMatchObject({ idle: true, impact: code });
  expect(
    (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl.datasets[0].source
      .version,
  ).toBe(1);
  await page.goto('/home?workspace=analysis#manage');
  const assets = page.getByTestId('asset-stewards');
  await assets.locator('summary').click({ timeout: 30000 });
  await assets.getByLabel(/搜索资产|Find asset/).fill(pid);
  await assets.getByLabel(/治理范围|Asset scope/).selectOption('impact');
  await assets.getByLabel(/选择资产|Select asset/).selectOption(pid);
  const upgrade = assets.getByTestId('upgrade-binding');
  const end_upgrade = await beginSegment(page, 'upgrade');
  await upgrade.getByRole('button', { name: /核对升级|Review upgrade/ }).click();
  await expect(upgrade).toContainText('v1 → v2');
  await end_upgrade();
  await upgrade.screenshot({ path: info.outputPath('review.png') });
  const binding = async () =>
    (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl.datasets[0].source
      .version;
  expect(await binding()).toBe(1);
  await upgrade.getByRole('button', { name: /确认升级草稿|Upgrade draft only/ }).click();
  await expect.poll(binding).toBe(2);
  await expect(upgrade).toHaveCount(0);
  await post(request, catalogApi, { code, expected: 2, action: 'WITHDRAW' });
  await assets.getByLabel(/治理范围|Asset scope/).selectOption('');
  await assets.getByLabel(/选择资产|Select asset/).selectOption(pid);
  await assets.getByRole('button', { name: /刷新资产|Reload assets/ }).click();
  await upgrade.getByRole('button', { name: /核对升级|Review upgrade/ }).click();
  await expect(upgrade.getByRole('alert')).toBeVisible();
  expect(await binding()).toBe(2);
  expect(
    (
      await request.post(path, { data: { ...data, action: 'CREATE', pid: records[0].pid } })
    ).status(),
  ).toBe(410);
});

for (const mode of ['grid', 'block'] as const)
  test(
    mode === 'block'
      ? 'F02 Block private draft return resubmit and publish'
      : 'E02 scoped private report draft, review, return and release',
    async ({ page, request, browser }, info) => {
      test.setTimeout(165000);
      const code = await exploreOrders(request);
      const grants = [
        'report.analysis.explore',
        'report.analysis.draft',
        'model.e2et_order.read',
        'e2et.order.read',
      ];
      const user = await actor(page, browser, grants, 'all', false, false);
      const other = await actor(page, browser, grants, 'all', false, false);
      const url = '/api/report-analysis/drafts';
      const queue = '/api/report-analysis/reviews';
      const tab = user.page;
      try {
        await regionView(tab, code, code, true);
        const panel = tab.getByTestId('personal-draft');
        await expect(tab.getByTestId('explore-result')).toContainText('40');
        await expect(command(tab, /生成区块报表|Create Block/)).toHaveCount(0);
        await panel.getByRole('combobox').selectOption(mode);
        const saveDraft = panel.getByRole('button', { name: /保存个人草稿|Save private/ });
        const capture = tab.waitForResponse(
          (r) => r.url().endsWith(url) && r.request().method() === 'POST',
        );
        const end_draft = await beginSegment(tab, 'draft');
        await saveDraft.click();
        const saved = await capture;
        expect(saved.status(), await saved.text()).toBe(200);
        const draft = (await saved.json()).data;
        expect(draft).toMatchObject({ status: 'PRIVATE', revision: 1, mode });
        await end_draft();
        await panel.screenshot({ path: info.outputPath('private.png') });
        const path = url + '/' + draft.id + '?revision=1';
        expect((await other.page.request.get(path)).status()).toBe(404);
        expect((await request.get(queue + '/' + draft.id + '?revision=1')).status()).toBe(404);
        expect((await tab.request.get(queue)).status()).toBe(403);
        const source = saved.request().postDataJSON().proposal.source;
        expect(
          (
            await tab.request.post('/api/report-definitions', {
              data: { code, title: code, dsl: source },
            })
          ).status(),
        ).toBe(403);
        expect(
          (
            await tab.request.post('/api/report-analysis/convert', {
              data: { source, target: source },
            })
          ).status(),
        ).toBe(403);
        const back = command(tab, /返回方案|Back to plans/);
        await back.click();
        const shelf = tab.getByTestId('analysis-drafts');
        const open = async () => {
          await shelf.locator('summary').click();
          await shelf
            .locator('div')
            .filter({ hasText: code })
            .getByRole('button', { name: /打开草稿|Open draft/ })
            .click();
          await command(tab, /运行分析|Run analysis/).click();
          await expect(panel.getByRole('combobox')).toHaveValue(mode);
        };
        await open();
        tab.on('dialog', (d) => d.accept());
        const submit = async () => {
          await panel.getByRole('button', { name: /申请发布|Request publication/ }).click();
          await expect(panel).toContainText(/申请已提交|Submitted for review/);
        };
        await submit();
        await panel.screenshot({ path: info.outputPath('submitted.png') });
        expect(
          (
            await tab.request.post(url, { data: { action: 'SUBMIT', id: draft.id, revision: 1 } })
          ).status(),
        ).toBe(409);
        await page.goto('/home?workspace=analysis#quick');
        const reviews = page.getByTestId('analysis-reviews');
        await reviews.locator('summary').click({ timeout: 20000 });
        const row = reviews.locator('div').filter({ hasText: code }).last();
        page.once('dialog', (d) => d.accept());
        await row.getByRole('button', { name: /退回修改|Return for changes/ }).click();
        await expect(row).toHaveCount(0);
        await back.click();
        await open();
        await saveDraft.click();
        await expect(panel).toContainText('v4');
        await submit();
        await reviews.getByRole('button', { name: /刷新列表|Reload list/ }).click();
        await row.getByRole('button', { name: /核对申请|Review request/ }).click();
        await expect(reviews.getByTestId('confirm-conversion')).toBeEnabled({ timeout: 15000 });
        await reviews.screenshot({ path: info.outputPath('review.png') });
        await reviews.getByTestId('confirm-conversion').click();
        await reviews
          .getByRole('link', { name: /选择读者并发布|Choose readers and publish/ })
          .click();
        await page.waitForURL('**/report-designer/*#publish');
        const pid = new URL(page.url()).pathname.split('/').pop()!;
        const pub = '/api/report-publications/' + pid;
        const data = { action: 'PUBLISH', expected: 0, revision: 1, role: user.roleCode };
        expect((await tab.request.post(pub, { data })).status()).toBe(403);
        const doc = (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl;
        expect(doc.layout.kind).toBe(mode === 'grid' ? 'cellGrid' : 'block');
        await post(request, pub, data);
        expect((await (await tab.request.get(url)).json()).data[0]).toMatchObject({
          status: 'ACCEPTED',
          reportPid: pid,
        });
        const actions = (
          await (await request.get('/api/permissions/matrix')).json()
        ).data.modules.flatMap((m: { resources: { actions: unknown[] }[] }) =>
          m.resources.flatMap((r) => r.actions),
        );
        const permissionId = actions.find(
          (a: { code: string }) => a.code === 'report.analysis.draft',
        ).permissionId;
        const removal = await request.put('/api/permissions/matrix/' + user.rolePid + '/batch', {
          data: [{ permissionId, granted: false }],
        });
        expect(String((await removal.json()).code)).toBe('0');
        expect((await tab.request.get(url)).status()).toBe(403);
      } finally {
        await other.context.close();
        await user.context.close();
      }
    },
  );

test('E03 conversion snapshot recheck, refusal and cancellation', async ({
  page,
  request,
}, info) => {
  const key = await exploreOrders(request);
  await regionView(page, key, key, true);
  const review = page.getByTestId('conversion-review');
  const create = command(page, /生成区块报表|Create Block/);
  const cancel = review.getByRole('button', { name: /取消核对|Cancel review/ });
  const confirm = review.getByTestId('confirm-conversion');
  const url = '/api/report-analysis/convert';
  let writes = 0;
  page.on('request', (r) => {
    if (
      r.method() === 'POST' &&
      (r.url().endsWith('/api/report-definitions') ||
        (r.url().endsWith(url) && r.postDataJSON().token))
    )
      writes++;
  });
  const preview = page.waitForResponse((r) => r.url().endsWith(url));
  const end_conversion = await beginSegment(page, 'conversion');
  await create.click();
  const res = await preview;
  const data = res.request().postDataJSON();
  const { before, after, token } = (await res.json()).data;
  expect(before).toEqual(after);
  expect(before.rows).toHaveLength(2);
  await expect(review).toContainText('90');
  await end_conversion();
  await review.screenshot({ path: info.outputPath('reconcile.png') });
  await cancel.click();
  await expect(review).toHaveCount(0);
  expect(writes).toBe(0);
  const changed = structuredClone(data);
  changed.target.datasets[0].filters = [];
  expect((await request.post(url, { data: changed })).status()).toBe(422);
  await create.click();
  await expect(confirm).toBeEnabled();
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: key,
    e2et_order_remark: 'South',
    e2et_order_amount: 8,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
    e2et_order_urgent: false,
  });
  expect((await request.post(url, { data: { ...data, token } })).status()).toBe(409);
  await confirm.click();
  await expect(review.getByRole('alert')).toBeVisible();
  await cancel.click();
  await create.click();
  await expect(confirm).toBeDisabled();
  await expect(review).toContainText(/来源数据已变化|Source changed/);
  await review.screenshot({ path: info.outputPath('stale.png') });
  await cancel.click();
  await command(page, /运行分析|Run analysis/).click();
  await create.click();
  await expect(review).toContainText('98');
  const finalSave = page.waitForRequest((r) => r.url().endsWith(url) && !!r.postDataJSON().token);
  await confirm.click();
  await expect(page.getByRole('link', { name: /选择分享对象|Choose readers/ })).toBeVisible();
  expect((await request.post(url, { data: (await finalSave).postDataJSON() })).status()).toBe(409);
});

test('E05 calendar lookup, mobile amounts and scoped file', async ({ page, request }, info) => {
  test.setTimeout(135000);
  const code = id();
  const { current, last, end } = await page.evaluate(() => {
    const day = new Date();
    const month = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    return {
      current: month(day),
      last: month(new Date(day.getFullYear(), day.getMonth() - 1, 1)),
      end: new Date(day.getFullYear(), day.getMonth(), 0).getDate(),
    };
  });
  for (const [month, name, amount] of [
    [current, 'Current', 24],
    [last, 'Previous', 1234567890.12],
  ] as const) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_date: month + '-01',
      e2et_order_remark: name,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  const doc = periodOrders(code);
  const { pid } = await save(request, code, doc);
  const publication = '/api/report-publications/' + pid;
  await post(request, publication, { action: 'PUBLISH', revision: 1, expected: 0, role: '*' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/home?workspace=analysis#all');
  const center = page.getByTestId('analysis-center');
  const end_find = await beginSegment(page, 'find');
  await center.getByRole('searchbox').fill(code, { timeout: 25000 });
  const asset = center.getByTestId('asset-report-' + pid);
  await expect(asset).toContainText(/未认证|Unverified/);
  await center.getByLabel(/业务月份|Business month/).fill(current);
  const trusted = center.getByRole('checkbox', { name: /仅已认证|Certified and current/ });
  await trusted.check();
  await expect(asset).toHaveCount(0);
  await trusted.uncheck();
  await asset.getByRole('link').click();
  const reader = page.getByTestId('reader-query'),
    detail = page.getByTestId('readable-detail');
  await expect(detail).toContainText('Current', { timeout: 30000 });
  await expect(detail).not.toContainText('Previous');
  await end_find();
  const end_query = await beginSegment(page, 'query');
  await command(page, /^上月$|^Last month$/).click();
  await expect(page.getByLabel('订单期间开始')).toHaveValue(last + '-01');
  await expect(page.getByLabel('订单期间结束')).toHaveValue(last + '-' + end);
  await expect(detail).toHaveCount(0);
  await reader.getByRole('button', { name: /^查询$|^Run query$/ }).click();
  await expect(detail).toContainText('Previous', { timeout: 25000 });
  await expect(detail).not.toContainText('Current');
  expect((await detail.innerText()).replaceAll(',', '')).toContain('1234567890.12');
  expect(
    await detail.evaluate((n) =>
      [n, ...n.querySelectorAll('span')].every((el) => el.scrollWidth <= el.clientWidth + 1),
    ),
  ).toBeTruthy();
  await end_query();
  await page.screenshot({ path: info.outputPath('calendar.png') });
  const end_download = await beginSegment(page, 'download');
  await reader.getByRole('button', { name: /XLSX/ }).click();
  const ready = reader.getByTestId('reader-download');
  await expect(ready).toBeVisible({ timeout: 30000 });
  const download = page.waitForEvent('download');
  await expect(reader.getByTestId('export-timing')).toContainText(/ms/);
  await ready.click();
  await expect(reader.getByTestId('reader-verification')).toContainText(/ms/);
  const xlsx = await import('xlsx');
  const book = xlsx.read(readFileSync(await (await download).path()), { type: 'buffer' });
  const cells = book.SheetNames.map((n) => xlsx.utils.sheet_to_csv(book.Sheets[n])).join(' ');
  expect(cells).toContain('Previous');
  expect(cells.replaceAll(',', '')).toContain('1234567890.12');
  expect(cells).not.toContain('Current');
  await end_download();
  await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();
  await expect(center.getByLabel(/业务月份|Business month/)).toHaveValue(current);
  await expect(center.getByRole('searchbox')).toHaveValue(code);
  await expect(asset.getByRole('link')).toBeFocused();
  await post(request, publication, { action: 'WITHDRAW', expected: 1, revision: 1, role: '*' });
  await expect(asset).toHaveCount(0, { timeout: 20000 });
});

test('F05 processed anomaly, personal follow-up and withdrawal', async ({
  request,
  page,
  browser,
}, info) => {
  test.setTimeout(185000);
  const { code, area, document } = await anomalyOrders(request, true);
  const url = '/home?workspace=analysis#business';
  const directory = page.getByTestId('business-catalog');
  const card = directory.getByRole('article').filter({ hasText: code });
  await page.goto(url);
  await directory.getByRole('searchbox').fill(document.title, { timeout: 35000 });
  await expect(directory.getByRole('status').filter({ hasText: /正在校验|Checking/ })).toHaveCount(0, {
    timeout: 20000,
  });
  await expect(card).toContainText(/未认证|Uncertified/);
  await card.getByRole('button', { name: /用此数据制表|Build report/ }).click();
  const { ask, run } = anomalyQuestion(page, code);
  await ask('按区域金额合计');
  expect((await run('sum')).totals.answer).toBe(573);
  const evidence = page.getByTestId('answer-evidence');
  await evidence.locator('summary').click();
  await expect(evidence).toContainText('Central = 400');
  await expect(evidence).toContainText('+358');
  await expect(evidence).toContainText(/异常候选|Potential outlier/);
  await expect(evidence).toContainText(code + ' v1');
  const followPath = '/api/report-portal/follow-up';
  const list = page.waitForResponse(
    (r) => r.url().endsWith(followPath) && r.request().postDataJSON().action === 'LIST',
  );
  await evidence
    .getByRole('button', { name: /核查原始记录|Inspect source records/ })
    .first()
    .click();
  const records = evidence.getByTestId('record-actions');
  await expect(records.locator('tbody tr')).toHaveCount(1);
  await expect(records.getByTestId('trace-evidence')).toContainText(/可加贡献|Additive/);
  await expect(records.getByTestId('contribution')).toContainText('400 → 0');
  await expect(records.getByTestId('contribution')).toContainText('金额 · 400');
  await expect(records).not.toContainText('West');
  const listed = await list;
  await records.screenshot({ path: info.outputPath('effects.png') });
  const { taskData, payload } = await confirmPersonalTask(page, request, listed, '400 → 0');

  const other = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    expect(
      (
        await other.page.request.post('/api/report-portal/explore/follow-up', { data: taskData })
      ).status(),
    ).toBe(404);
  } finally {
    await other.context.close();
  }
  const path = '/api/field-mask/config';
  const mask = await post(request, path, {
    modelCode: 'e2et_order',
    fieldCode: area,
    maskType: 'FULL',
    enabled: true,
    applyToList: true,
    applyToDetail: true,
    applyToExport: true,
    replacementChar: '*',
  });
  try {
    for (const data of [taskData, listed.request().postDataJSON(), payload]) {
      const refusal = await request.post(followPath, { data });
      expect(refusal.status()).toBe(403);
      expect(await refusal.text()).not.toContain('Central');
    }
  } finally {
    expect((await request.delete(path + '/' + mask.id)).ok()).toBeTruthy();
  }
  await post(request, catalogApi, { code, action: 'WITHDRAW', expected: 1 });
  expect((await request.post(followPath, { data: taskData })).status()).toBe(410);
});

for (const layout of ['block', 'cellGrid']) {
  test('F04 fiscal period and mobile amount ' + layout, async ({ page, request }, info) => {
    test.setTimeout(130000);
    const code = id();
    for (const [month, name, amount] of [
      ['2024-02-29', 'Previous', 1234567890.12],
      ['2024-04-01', 'Current', 24],
    ] as const) {
      await post(request, '/api/dynamic/e2et_order/create', {
        e2et_order_title: code,
        e2et_order_date: month,
        e2et_order_remark: name,
        e2et_order_amount: amount,
        e2et_order_urgent: false,
        e2et_order_status: 'draft',
        e2et_order_type: 'normal',
      });
    }
    const doc = periodOrders(code);
    if (layout === 'cellGrid') {
      const none = { mode: 'none' };
      const cell = (id: string, row: string, column: string, content: object, left?: string) => ({
        id,
        row,
        column,
        content,
        scope: { left: left ? { mode: 'explicit', cell: left } : none, top: none },
      });
      doc.layout = {
        kind: 'cellGrid',
        dataset: doc.datasets[0].id,
        rows: ['header', 'groups', 'total'].map((id) => ({ id, heightMm: 8 })),
        columns: ['area', 'sales'].map((id) => ({ id, widthMm: 45 })),
        freeze: { rows: 1, columns: 0 },
        repeatHeaderRows: 1,
        merges: [],
        cells: [
          cell('areaLabel', 'header', 'area', { kind: 'text', text: 'Region' }),
          cell('salesLabel', 'header', 'sales', { kind: 'text', text: 'Amount' }),
          cell('areaMember', 'groups', 'area', {
            kind: 'dimension',
            field: 'e2et_order_remark',
            expand: 'down',
            order: 'asc',
          }),
          cell(
            'areaValue',
            'groups',
            'sales',
            { kind: 'measure', measure: doc.measures[0].id },
            'areaMember',
          ),
          cell('allLabel', 'total', 'area', { kind: 'text', text: 'Overall' }),
          cell('allValue', 'total', 'sales', { kind: 'measure', measure: doc.measures[0].id }),
        ],
      };
    }
    const { pid } = await save(request, code, doc);
    const publication = '/api/report-publications/' + pid;
    await post(request, publication, { action: 'PUBLISH', revision: 1, expected: 0, role: '*' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/home?workspace=analysis#all');
    const center = page.getByTestId('analysis-center');
    await center.getByRole('searchbox').fill(code, { timeout: 25000 });
    const asset = center.getByTestId('asset-report-' + pid);
    await expect(asset).toContainText(/未认证|Unverified/);

    await center.getByLabel(/期间类型|Period type/).selectOption('fiscalQuarter');
    await center.getByLabel(/财年起始月|Fiscal start month/).selectOption('4');
    const date = center.getByLabel(/业务日期|Business date/);
    await date.fill('2024-02-29');
    await center.getByLabel(/业务时区|Business time zone/).selectOption('America/New_York');
    await expect(date).toHaveValue('2024-02-29');
    await expect(center).toContainText('2024-01-01 – 2024-03-31');
    const issued = page.waitForResponse(
      (r) => r.url().endsWith('/api/report-runs') && r.request().method() === 'POST',
    );
    await asset.getByRole('link').click();
    const reader = page.getByTestId('reader-query'),
      detail = page.getByTestId('readable-detail');
    await expect(detail).toContainText('Previous', { timeout: 25000 });
    const deadline = (await (await issued).json()).data.expiresAt;
    const time = reader.getByTestId('sealed-preview').getByTestId('result-expiry');
    await expect(time).toHaveAttribute('datetime', deadline);
    await expect(time).toContainText(/GMT/);
    await expect(reader).not.toContainText(/保留 24 小时|kept for 24 hours/);
    await expect(detail).not.toContainText('Current');
    expect((await detail.innerText()).replaceAll(',', '')).toContain('1234567890.12');
    expect(
      await detail.evaluate((n) =>
        [n, ...n.querySelectorAll('span')].every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
    ).toBeTruthy();

    await page.screenshot({ path: info.outputPath('mobile.png') });
    const amount = detail.getByText(/1,?234,?567,?890\.12/).first();
    const rect = await amount.boundingBox();
    expect(rect!.y).toBeGreaterThanOrEqual(0);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(844);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
    await reader.getByRole('button', { name: /XLSX/ }).click();
    const ready = reader.getByTestId('reader-download');
    await expect(ready).toBeVisible({ timeout: 30000 });
    const download = page.waitForEvent('download');
    await expect(reader.getByTestId('export-timing')).toContainText(/ms/);
    await ready.click();
    await expect(reader.getByTestId('reader-verification')).toContainText(/ms/);
    const xlsx = await import('xlsx');
    const book = xlsx.read(readFileSync(await (await download).path()), { type: 'buffer' });
    const cells = book.SheetNames.map((n) => xlsx.utils.sheet_to_csv(book.Sheets[n])).join(' ');
    expect(cells).toContain('Previous');
    expect(cells.replaceAll(',', '')).toContain('1234567890.12');
    expect(cells).not.toContain('Current');
    await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();

    await expect(date).toHaveValue('2024-02-29');
    await center.getByLabel(/期间类型|Period type/).selectOption('day');
    await date.fill('2025-01-01');
    await asset.getByRole('link').click();
    await expect(page.getByTestId('empty-period')).toBeVisible({ timeout: 30000 });
  });
}

test('F04 choose the date field before starting a multi-period report', async ({ page, request }) => {
  const code = id();
  const doc = periodOrders(code);
  doc.parameters.push({ ...doc.parameters[0], id: 'delivery', label: '交付期间', required: false });
  const { pid } = await save(request, code, doc);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH', revision: 1, expected: 0, role: '*',
  });
  await page.goto('/home?workspace=analysis#all');
  const center = page.getByTestId('analysis-center');
  await center.getByRole('searchbox').fill(code, { timeout: 25000 });
  await center.getByLabel(/业务月份|Business month/).fill('2024-02');
  await center.getByTestId('asset-report-' + pid).getByRole('link').click();
  const axis = page.getByLabel(/业务日期字段|Business date field/);
  await expect(axis).toHaveValue('');
  await expect(page.getByLabel('订单期间开始')).toHaveValue('');
  await axis.selectOption('delivery');
  await expect(page.getByLabel('交付期间结束')).toHaveValue('2024-02-29');
  await expect(page.getByLabel('订单期间开始')).toHaveValue('');
  await axis.selectOption('period');
  await expect(page.getByLabel('交付期间结束')).toHaveValue('');
  await expect(page.getByLabel('订单期间开始')).toHaveValue('2024-02-01');
});

test('F06 representative cases invalidate on result, revision or publication changes', async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  const { doc, code, publish } = await driftFixture(request);
  doc.parameters = [{ id: 'region', kind: 'text', label: 'Region', required: true, input: 'user' }];
  doc.datasets[0].filters = [
    {
      field: 'e2et_order_remark',
      operator: 'eq',
      value: { kind: 'param', param: 'region' },
      missing: 'reject',
    },
  ];
  const { pid } = await save(request, id(), doc);
  const stale = await save(request, id(), doc);
  await publish(1);
  const url = '/api/report-definitions/upgrade-review';
  const current = async (pid: string) =>
    (await (await request.get('/api/report-definitions/' + pid)).json()).data.dsl.datasets[0].source
      .version;
  const input = {
    pid,
    code,
    target: 2,
    revision: 1,
    cases: [{ region: 'North' }, { region: 'South' }],
  };
  expect((await request.post(url, { data: { ...input, cases: [{}] } })).status()).toBe(422);
  await page.goto('/home?workspace=analysis#manage');
  const assets = page.getByTestId('asset-stewards');
  await assets.locator('summary').click({ timeout: 30000 });
  await assets.getByLabel(/搜索资产|Find asset/).fill(pid);
  await assets.getByLabel(/选择资产|Select asset/).selectOption(pid);
  const review = assets.getByTestId('upgrade-binding');
  const compare = review.getByRole('button', { name: /核对升级|Review upgrade/ });
  await compare.click();
  await review.getByLabel('Region').fill('North');
  await review.getByRole('button', { name: /添加参数组合|Add parameter set/ }).click();
  await review.getByLabel('Region').last().fill('South');
  await compare.click();
  await expect(review.getByTestId('upgrade-result')).toHaveCount(2);
  await post(request, '/api/dynamic/e2et_order/create', {
    e2et_order_title: code,
    e2et_order_remark: 'North',
    e2et_order_amount: 99,
    e2et_order_urgent: false,
    e2et_order_status: 'draft',
    e2et_order_type: 'normal',
  });
  const apply = review.getByRole('button', { name: /确认升级草稿|Upgrade draft only/ });
  await apply.click();
  await expect(review.getByRole('alert')).toBeVisible();
  expect(await current(pid)).toBe(1);
  await compare.click();
  const old = await post(request, url, input);
  await apply.click();
  await expect.poll(() => current(pid)).toBe(2);
  expect((await request.post(url, { data: { ...input, confirm: old.proof } })).status()).toBe(409);
  const next = { ...input, pid: stale.pid };
  const proof = (await post(request, url, next)).proof;
  await post(request, catalogApi, { code, expected: 2, action: 'WITHDRAW' });
  expect((await request.post(url, { data: { ...next, confirm: proof } })).status()).toBe(409);
  expect(await current(stale.pid)).toBe(1);
});

if (process.env.REPORT_RECEIVER_PORT)
  test('F06 external timeout, duplicate acknowledgment, refusal, throttling and manual redelivery', async ({
    request,
    page,
  }) => {
    test.setTimeout(120000);
    const { createServer } = await import('node:http');
    const attempts = new Map<string, number>(),
      credited = new Set<string>();
    const port = Number(process.env.REPORT_RECEIVER_PORT);
    const server = createServer(async (req, res) => {
      let payload = '';
      for await (const chunk of req) payload += chunk;
      const key = String(req.headers['idempotency-key']);
      if (req.url != '/receipts' || JSON.parse(payload).event !== key) {
        res.writeHead(400).end();
        return;
      }
      const n = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, n);
      const scenario = [...attempts.keys()].indexOf(key);
      if (credited.has(key)) {
        res.writeHead(409, { 'Idempotency-Key': key, 'Delivery-Receipt': 'accepted' }).end();
        return;
      }
      if (scenario === 1) {
        res.writeHead(409, { 'Idempotency-Key': 'other', 'Delivery-Receipt': 'accepted' }).end();
        return;
      }
      if ((scenario === 2 || scenario === 3) && n <= 3) {
        res.writeHead(n === 1 ? 429 : 503).end();
        return;
      }
      credited.add(key);
      if (scenario === 0) return;
      res.writeHead(202).end();
    });
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(port, '127.0.0.1', resolve),
    );
    try {
      const { doc } = await seed(request);
      const { pid } = await save(request, id(), doc);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        expected: 0,
        revision: 1,
        role: '*',
      });
      const path = '/api/report-schedules/runtime';
      const entries = async () =>
        (await (await request.get(path + '/delivery?pid=' + pid)).json()).data.entries;
      for (const [index, state] of ['ACCEPTED', 'FAILED', 'FAILED', 'FAILED'].entries()) {
        const res = await request.post(path, {
          headers: { 'Idempotency-Key': id() },
          data: {
            input: { pid, revision: 1, publication: 1, parameters: {} },
            channel: 'EMAIL',
            format: 'xlsx',
            zone: 'UTC',
            firstAt: new Date().toISOString(),
          },
        });
        expect(res.ok(), (await res.text()).slice(0, 210)).toBeTruthy();
        await expect
          .poll(
            async () => {
              const rows = await entries();
              return rows.length === index + 1 && rows[0].state;
            },
            { timeout: 35000 },
          )
          .toBe(state);
        const row = (await entries())[0];
        expect(attempts.get(row.job_id)).toBe([2, 1, 3, 3][index]);
        expect(Boolean(row.accepted_at)).toBe(index === 0);
        const retry = '/api/report-portal/tasks/' + row.job_id + '/retry';
        if (index === 2) {
          const pair = await Promise.all([request.post(retry), request.post(retry)]);
          expect(pair.map((r) => r.status()).sort()).toEqual([200, 409]);
          await expect
            .poll(async () => (await entries())[0].state, { timeout: 15000 })
            .toBe('ACCEPTED');
          expect(attempts.get(row.job_id)).toBe(4);
        }
        if (index === 3) {
          await page.goto('/reports/view/' + pid + '?jobs=1');
          const notice = page.getByTestId('dispatch-status').filter({ hasText: row.job_id });
          await expect(notice).toHaveAttribute('role', 'alert', { timeout: 20000 });
          page.once('dialog', (d) => d.accept());
          await notice
            .getByRole('button', { name: /按原交付键补发|Retry with the same key/ })
            .click();
          await expect(notice).toContainText(/未确认阅读|reading unconfirmed/, { timeout: 15000 });
          expect(attempts.get(row.job_id)).toBe(4);
          const time = page.getByLabel(/订阅时间|Schedule time/);
          await time.fill('08:55');
          await page.getByRole('button', { name: /错峰|Stagger/ }).click();
          await expect(time).toHaveValue('08:02');
        }
        expect((await request.post(retry)).status()).toBe(409);
      }
      expect(credited.size).toBe(3);
      expect(attempts.size).toBe(4);
      await page.goto('/reports/view/' + pid + '?jobs=1');
      await expect(page.getByTestId('dispatch-status').first()).toContainText(
        (await entries())[0].job_id,
        { timeout: 20000 },
      );
      await expect(page.getByTestId('dispatch-status').first()).toContainText(
        /未确认阅读|reading unconfirmed/,
        { timeout: 20000 },
      );
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

test('F07 full controls for weighted and closing balances and workbook migration', async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  const code = id(),
    area = 'e2et_order_remark',
    amount = 'e2et_order_amount',
    date = 'e2et_order_date';
  for (let i = 1; i <= 24; i++)
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: i % 2 ? 'North' : 'South',
      e2et_order_amount: i,
      e2et_order_date: '2026-02-' + String(i).padStart(2, '0'),
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  const document = block({ kind: 'model', modelCode: 'e2et_order' }, area, amount),
    ds = document.datasets[0];
  ds.fields.push(
    { id: date, type: 'date', nullable: false, label: 'Date' },
    { id: 'e2et_order_title', type: 'string', nullable: false, label: 'Batch' },
  );
  ds.grain = [area, date];
  ds.filters = [
    {
      field: 'e2et_order_title',
      operator: 'eq',
      value: { kind: 'literal', value: code },
      missing: 'reject',
    },
  ];
  const summaries = ['closing', 'weighted'].map((op) => ({
    id: op,
    label: op,
    dataset: ds.id,
    field: amount,
    op,
    basis: op === 'closing' ? date : amount,
  }));
  const { market } = await publishIndustry(page, request, code, document, summaries);
  await market.getByTestId('industry-finance').click();
  for (const [field, total] of [
    [amount, '300.00'],
    ['weighted', (4900 / 300).toFixed(2)],
    ['closing', '24.00'],
  ]) {
    await market.getByLabel(/数值字段|Numeric field/).selectOption(field);
    await market.getByRole('button', { name: /核对模板|Verify template/ }).click();
    const proof = market.getByTestId('template-proof');
    await expect(proof).toContainText(total, { timeout: 15000 });
    await expect(proof).toContainText(/24 (条|rows)/);
    await expect(proof).toContainText(/独立验算|Independent check/);
  }
  const workbook = market.getByTestId('template-workbook');
  await workbook.locator('summary').click();
  const buffer = execFileSync('python3', [
    '-c',
    `
from zipfile import ZipFile
import io,sys
data=io.BytesIO()
with ZipFile('tests/e2e/designer/fixtures/quarterly.xlsx') as src,ZipFile(data,'w') as out:
 for name in src.namelist():
  value=src.read(name)
  if name.startswith('xl/worksheets/sheet') and name.endswith('.xml'):
   value=value.replace(b'</worksheet>',b'<rowBreaks count="1" manualBreakCount="1"><brk id="4" man="1" max="16383"/></rowBreaks></worksheet>')
  out.writestr(name,value)
sys.stdout.buffer.write(data.getvalue())`,
  ]);
  await workbook
    .locator('input[type=file]')
    .setInputFiles({
      name: 'annual.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    });
  for (const i of [0, 1])
    await expect(workbook.getByTestId('import-sheets').locator('li').nth(i)).toContainText(
      /(手动分页|Page breaks) 1 .*?(重复表头|Header rows) 2/,
    );
  await expect(workbook.getByTestId('import-sheets').locator('li')).toHaveCount(2);
  await workbook.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
  await expect(page.getByTestId('workbook').getByRole('tab', { name: '华东 明细' })).toBeVisible();
});

test('G06 trace limit is explicit and source-safe filtering restores evidence', async ({
  request,
  page,
}) => {
  test.setTimeout(180000);
  const code = id(),
    area = 'e2et_order_remark',
    amount = 'e2et_order_amount';
  const create = (n: number) =>
    post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: n === 129 ? 'Other' : 'North',
      e2et_order_amount: n,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  for (let i = 1; i <= 128; i++) await create(i);
  const document = block({ kind: 'model', modelCode: 'e2et_order' }, area, amount);
  const ds = document.datasets[0];
  ds.grain = [amount];
  ds.fields.push({ id: 'e2et_order_title', label: 'Batch', type: 'string', nullable: false });
  const eq = (field: string, value: string) => ({
    field,
    operator: 'eq',
    value: { kind: 'literal', value },
    missing: 'reject',
  });
  ds.filters = [eq('e2et_order_title', code)];
  const recipe = {
    document,
    joins: [],
    steps: [{ kind: 'sort', field: amount, direction: 'asc' }],
  };
  const shape = await post(request, catalogApi + '/preflight', recipe);
  await post(request, catalogApi, { code, action: 'PUBLISH', expected: 0, recipe });
  const url = '/api/report-portal/follow-up';
  const input = (filters: unknown[]) => ({
    action: 'LIST',
    page: 1,
    dataset: {
      source: { kind: 'shared', code, version: 1 },
      fields: shape.fields,
      grain: shape.grain,
      filters,
      _trace: { field: amount, op: 'sum' },
    },
  });
  const check = async (filters: unknown[]) => {
    const rows = await post(request, url, input(filters));
    expect(rows).toHaveLength(20);
    expect(rows[0]._proof).toMatchObject({
      inputs: 128,
      origins: 128,
      selected: 128,
      reconciled: '8256',
    });
    expect(rows[0]).toMatchObject({ _total: '8256', _readOnly: true, _evidence: 'ADDITIVE' });
    expect(rows[0]).not.toHaveProperty('pid');
  };
  await check([]);
  const ambiguous = await request.post(url, {
    data: { ...input([]), action: 'CREATE', pid: id() },
  });
  expect(ambiguous.status()).toBe(422);
  expect(await ambiguous.text()).toContain('AMBIGUOUS_RECORD');
  await create(129);
  const limited = await request.post(url, { data: input([]) });
  expect(limited.status()).toBe(413);
  expect(await limited.text()).toContain('TRACE_INPUT_LIMIT');
  await check([eq(area, 'North')]);
  const { chat, ask } = await sharedChat(page, code);
  await ask.fill('按BatchValue合计');
  await ask.press('Enter');
  await chat.getByTestId('ask-confirm').click();
  const result = chat.getByTestId('explore-result');
  await result.getByRole('button', { name: /^8,?385(\.00)?$/ }).click({ timeout: 20000 });
  const review = chat.getByTestId('record-actions');
  await expect(review.getByRole('alert')).toContainText('128');
  await review.getByLabel(/限定字段|Narrow field/).selectOption(area);
  await review.getByLabel(/匹配值|Match value/).fill('North');
  await review.getByRole('button', { name: /缩小范围并重查|Narrow and retry/ }).click();
  await expect(review.getByTestId('trace-proof')).toContainText('8256');
  await expect(review).toContainText('Group = North');
  await expect(review.getByRole('button', { name: /发起跟进|Follow up/i })).toHaveCount(0);
  await review.getByRole('button', { name: /恢复原范围|Restore scope/ }).click();
  await expect(review.getByRole('alert')).toContainText('128');
  // Unpivot 64×8 and 57×9. Both stay within the input cap.
  const expanded = async (count: number, width: number) => {
    const copy = structuredClone(document);
    copy.datasets[0].filters.push({
      field: amount,
      operator: 'le',
      value: { kind: 'literal', value: count },
      missing: 'reject',
    });
    const columns = Array.from({ length: width }, (_, n) => 'copy' + n);
    const work = {
      document: copy,
      joins: [],
      steps: [
        ...columns.map((id) => ({
          kind: 'calculate',
          id,
          label: id,
          expr: { kind: 'measure', measure: amount },
        })),
        { kind: 'unpivot', columns, id: 'expanded', label: 'Expanded', axis: 'series' },
      ],
    };
    const key = id();
    const shape = await post(request, catalogApi + '/preflight', work);
    await post(request, catalogApi, { code: key, action: 'PUBLISH', expected: 0, recipe: work });
    const query = (filters: unknown[]) =>
      request.post(url, {
        data: {
          action: 'LIST',
          page: 1,
          dataset: {
            source: { kind: 'shared', code: key, version: 1 },
            fields: shape.fields,
            grain: shape.grain,
            filters,
            _trace: { op: 'countRows', field: '' },
          },
        },
      });
    const response = await query([]);
    if (count === 64) {
      expect(response.status(), (await response.text()).slice(0, 120)).toBe(200);
      expect((await response.json()).data[0]).toMatchObject({
        _total: '512',
        _impact: '8',
        _evidence: 'MARGINAL',
      });
    } else {
      expect(response.status(), (await response.text()).slice(0, 120)).toBe(413);
      expect(await response.text()).toContain('TRACE_OUTPUT_LIMIT');
      const narrowed = await query([eq('series', columns[0])]);
      expect(narrowed.status()).toBe(200);
      expect((await narrowed.json()).data[0]._total).toBe('57');
    }
  };
  await expanded(64, 8);
  await expanded(57, 9);
});
if (process.env.REPORT_G05_PAIR === '1')
  test('G05 tenant subscription delivers while another tenant exports', async ({
    request,
    browser,
  }) => {
    const { release, token, read, download, workbook, checksum } =
      await import('./report-output-c05');
    const { resolve } = await import('node:path');
    const { request: factory } = await import('@playwright/test');
    const { requireRuntimeUrl } = await import('../../helpers/environments');
    const baseURL = requireRuntimeUrl('backend');
    const web = requireRuntimeUrl('base');
    for (const url of [baseURL, web])
      expect(new URL(url).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    const db = await entryDatabase();
    let foreign: APIRequestContext | undefined;
    try {
      const original = (await read(request, '/api/auth/me')).user;
      const context = await browser.newContext({
        storageState: await request.storageState(),
        baseURL: web,
      });
      const tenant = await (async () => {
        try {
          const join = await context.request.post('/api/tenant-selection/process', {
            timeout: 60000,
            data: { action: 'create', tenantName: 'report_' + id(), displayName: 'Report testing' },
          });
          expect(join.status()).toBe(200);
          return (await join.json()).data;
        } finally {
          await context.close();
        }
      })();
      expect(String(tenant.tenantId)).not.toEqual(String(original.tenantId));
      expect(Boolean(tenant.jwt)).toBeTruthy();
      const subscriber = await factory.newContext({
        baseURL,
        extraHTTPHeaders: { Authorization: 'Bearer ' + tenant.jwt },
      });
      foreign = subscriber;
      const me = await read(subscriber, '/api/auth/me');
      expect(String(me.user.tenantId)).toBe(String(tenant.tenantId));
      for (const plugin of ['core-dashboard', 'test-fixtures']) {
        const response = await subscriber.post('/api/plugins/import/import-directory-sync', {
          timeout: 90000,
          data: {
            path: resolve('../plugins', plugin),
            conflictStrategy: 'OVERWRITE',
            validateReferences: true,
            autoPublishModels: true,
            autoPublishFields: true,
            autoPublishCommands: true,
            autoPublishPages: true,
            createResourcePermissions: true,
          },
        });
        expect(response.status(), plugin).toBe(200);
        expect((await response.json()).success, plugin).toBe(true);
      }
      const prepare = async (client: APIRequestContext, label: string) => {
        const marker = id();
        await post(client, '/api/dynamic/e2et_order/create', {
          e2et_order_title: marker,
          e2et_order_remark: label,
          e2et_order_amount: 81,
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
        });
        const doc = block(
          { kind: 'model', modelCode: 'e2et_order' },
          'e2et_order_remark',
          'e2et_order_amount',
        );
        const ds = doc.datasets[0];
        ds.fields.push({ id: 'e2et_order_title', type: 'string', label: 'Batch', nullable: false });
        ds.filters = [
          {
            field: 'e2et_order_title',
            operator: 'eq',
            value: { kind: 'literal', value: marker },
            missing: 'reject',
          },
        ];
        const { pid } = await save(client, id(), doc);
        await release(client, pid, 1);
        return { pid, revision: 1, publication: 1, parameters: {} };
      };
      const input = await prepare(subscriber, 'Subscribed');
      const burst = await prepare(request, 'Exported');
      const run = await request.post('/api/report-runs', { headers: token(), data: burst });
      expect(run.status()).toBe(200);
      const { runId } = (await run.json()).data;
      // Local rpt_* only. Hold publication of this run, but allow FK checks and
      // both claims. This removes the polling gap between successive bursts.
      const jobs: string[] = [];
      let delivery: string;
      await db.query('begin');
      try {
        await db.query("set local idle_in_transaction_session_timeout='45s'");
        expect(
          (await db.query('select id from ab_report_run where id=$1 for no key update', [runId]))
            .rowCount,
        ).toBe(1);
        await Promise.all(
          Array.from({ length: 4 }, async () => {
            const created = await request.post(
              '/api/report-runs/' + runId + '/exports?format=xlsx',
              { headers: token() },
            );
            expect(created.status()).toBe(202);
            jobs.push((await created.json()).data.jobId);
          }),
        );
        await expect
          .poll(
            async () =>
              (
                await db.query(
                  "select id from ab_report_job where id=any($1::uuid[]) and state='RUNNING'",
                  [jobs],
                )
              ).rowCount,
            { timeout: 10000 },
          )
          .toBe(2);
        const registration = await subscriber.post('/api/report-schedules/runtime', {
          headers: token(),
          data: {
            input,
            zone: 'UTC',
            format: 'xlsx',
            firstAt: new Date(Date.now() + 900).toISOString(),
          },
        });
        expect(registration.status(), (await registration.text()).slice(0, 120)).toBe(200);
        const subscription = (await registration.json()).data;
        const occurrence = async () =>
          (
            await db.query('select id,state from ab_report_job where subscription_id=$1', [
              subscription,
            ])
          ).rows[0];
        await expect
          .poll(async () => (await occurrence())?.state, { timeout: 20000 })
          .toBe('SUCCEEDED');
        delivery = (await occurrence()).id;
        // Observe committed states before unlocking. Postgres now() records
        // transaction start, which can predate the actual commit by seconds.
        const overlap = await db.query(
          `select a.state from ab_report_job a join ab_report_job b on a.tenant_id<>b.tenant_id
           where a.id=any($1::uuid[]) and a.finished_at is null and b.id=$2 and b.state='SUCCEEDED'`,
          [jobs, delivery],
        );
        expect(overlap.rows.map((r) => r.state).sort()).toEqual([
          'QUEUED',
          'QUEUED',
          'RUNNING',
          'RUNNING',
        ]);
      } finally {
        await db.query('rollback');
      }
      await Promise.all(
        jobs.map((job) =>
          expect
            .poll(async () => (await read(request, '/api/report-jobs/' + job)).state, {
              timeout: 30000,
            })
            .toBe('SUCCEEDED'),
        ),
      );
      const file = await download(subscriber, delivery);
      expect(checksum(file)).toBe(
        (await read(subscriber, '/api/report-jobs/' + delivery)).checksum,
      );
      expect(workbook(file).join(' ')).toContain('Subscribed');
      expect(workbook(await download(request, jobs[0])).join(' ')).toContain('Exported');
      for (const [client, key] of [
        [request, delivery],
        [subscriber, jobs[0]],
      ] as const) {
        const forbidden = await client.get('/api/report-artifacts/' + key + '/content');
        expect([403, 404]).toContain(forbidden.status());
      }
    } finally {
      await foreign?.dispose();
      await db.end();
    }
  });

if (process.env.REPORT_G08 === '1')
  test('G08 seven business days, historical replay, receipt retention and fenced cleanup', async ({
    request,
    page,
    browser,
  }, info) => {
    test.setTimeout(900000);
    const { createServer } = await import('node:http');
    const { read, download, release, checksum, workbook, token, pdf } =
      await import('./report-output-c05');
    const db = await entryDatabase();
    const refused = await actor(page, browser, [], 'all', false, false);
    const denied = refused.page.request;
    const { Client } = await import('pg');
    const { PG_CONN } = await import('../../helpers/environments');
    const { loadavg } = await import('node:os');
    const monitor = new Client({ ...PG_CONN, database: 'postgres' });
    await monitor.connect();
    const counter = async () =>
      (
        await monitor.query(
          `select sum(calls)::float8 calls,sum(total_exec_time) ms,sum(shared_blks_hit+shared_blks_read)::float8 blocks
 from pg_stat_statements where dbid=(select oid from pg_database where datname=$1)
 and query like 'select artifact from ab_report_job where tenant_id=%'`,
          [PG_CONN.database],
        )
      ).rows[0];
    const received = new Set<string>();
    const server = createServer(async (req, res) => {
      let data = '';
      for await (const chunk of req) data += chunk;
      const key = String(req.headers['idempotency-key']);
      if (req.url !== '/receipts' || JSON.parse(data).event !== key) {
        res.writeHead(400).end();
        return;
      }
      received.add(key);
      res.writeHead(202).end();
    });
    try {
      await new Promise<void>((resolve, reject) =>
        server
          .once('error', reject)
          .listen(Number(process.env.REPORT_RECEIVER_PORT), '127.0.0.1', resolve),
      );
      const inventory = async () => (await read(request, adminApi)).retention;
      const base = await inventory();
      expect(base.hours).toBe(168);
      expect(base.dry_run).toBe(false);
      expect((await denied.get(adminApi)).status()).toBe(403);
      const code = id(),
        doc = block(
          { kind: 'model', modelCode: 'e2et_order' },
          'e2et_order_remark',
          'e2et_order_amount',
        );
      const ds = doc.datasets[0];
      ds.fields.push({ id: 'e2et_order_title', label: 'Batch', type: 'string', nullable: false });
      ds.filters = [
        {
          field: 'e2et_order_title',
          operator: 'eq',
          value: { kind: 'literal', value: code },
          missing: 'reject',
        },
      ];
      const days: {
        day: number;
        ledger: Record<string, number>;
        latencies: Record<string, number[]>;
        diagnostics: Record<string, unknown>;
      }[] = [];
      let firstHash = '';
      const runs: string[] = [],
        files: string[] = [],
        receipts: string[] = [];
      const path = '/api/report-runs/';
      for (let day = 1; day <= 7; day++) {
        await post(request, '/api/dynamic/e2et_order/create', {
          e2et_order_title: code,
          e2et_order_remark: 'Day ' + day,
          e2et_order_amount: day * 10,
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
        });
        doc.title = code + ' Day ' + day;
        await post(request, catalogApi, {
          action: 'PUBLISH',
          code,
          expected: day - 1,
          recipe: { document: doc, joins: [] },
        });
        const { pid } = await save(request, id(), doc);
        await release(request, pid, 1);
        const retired = await save(request, id(), doc);
        await release(request, retired.pid, 1);
        await post(request, '/api/report-publications/' + retired.pid, {
          action: 'WITHDRAW',
          expected: 1,
        });
        const input = { pid, revision: 1, publication: 1, parameters: {} };
        const run = await request.post('/api/report-runs', { headers: token(), data: input });
        expect([200, 202], (await run.text()).slice(0, 130)).toContain(run.status());
        if (run.status() === 202) {
          const { jobId } = (await run.json()).data;
          await expect
            .poll(async () => (await read(request, '/api/report-jobs/' + jobId)).state, {
              timeout: 60000,
            })
            .toBe('SUCCEEDED');
        }
        const { runId } = (await run.json()).data;
        runs.push(runId);
        const file = await request.post(path + runId + '/exports?format=xlsx', {
          headers: token(),
        });
        expect(file.status()).toBe(202);
        const job = (await file.json()).data.jobId;
        files.push(job);
        const register = await request.post('/api/report-schedules/runtime', {
          headers: token(),
          data: {
            input,
            channel: 'EMAIL',
            format: 'xlsx',
            zone: 'UTC',
            firstAt: new Date().toISOString(),
          },
        });
        expect(register.status(), (await register.text()).slice(0, 180)).toBe(200);
        const sub = (await register.json()).data;
        const delivery = async () =>
          (
            await db.query(
              'select j.id,j.run_id,d.state from ab_report_job j join ab_report_dispatch d on d.tenant_id=j.tenant_id and d.job_id=j.id where j.subscription_id=$1',
              [sub],
            )
          ).rows[0];
        await expect
          .poll(async () => (await delivery())?.state, { timeout: 30000 })
          .toBe('ACCEPTED');
        const receipt = await delivery();
        expect(received.has(receipt.id)).toBe(true);
        receipts.push(receipt.id);
        await expect
          .poll(async () => (await read(request, '/api/report-jobs/' + job)).state, {
            timeout: 20000,
          })
          .toBe('SUCCEEDED');
        const bytes = await download(request, job);
        expect(checksum(bytes)).toBe((await read(request, '/api/report-jobs/' + job)).checksum);
        expect(workbook(bytes).join(' ')).toContain('Day ' + day);
        // Advance only this fixture's clock. Keep the original TTL and all server-issued identities.
        const scoped = [runId, receipt.run_id];
        await db.query(
          "update ab_report_run set created_at=created_at-$2*interval '1 day',expires_at=expires_at-$2*interval '1 day' where id=any($1::uuid[])",
          [scoped, 7 - day],
        );
        await db.query(
          "update ab_report_job set created_at=created_at-$2*interval '1 day' where run_id=any($1::uuid[])",
          [scoped, 7 - day],
        );
        const ledger = await inventory();
        expect(ledger.datasets).toBe(Number(base.datasets) + day);
        expect(ledger.publications).toBe(Number(base.publications) + 3 * day);
        expect(ledger.receipts).toBe(Number(base.receipts) + day);
        expect(ledger.files).toBe(Number(base.files) + 2 * day);
        expect(ledger.seals).toBe(Number(base.seals) + 2 * day);
        expect(ledger.runs).toBe(Number(base.runs) + 2 * day);
        expect(ledger.jobs).toBe(Number(base.jobs) + 3 * day);
        const historical = await request.get(path + runs[0] + '/print');
        expect(historical.status()).toBe(200);
        expect(pdf(await historical.body()).join(' ')).toContain('Day 1');
        expect(pdf(await historical.body()).join(' ')).not.toContain('Day 2');
        const target = '/api/report-artifacts/' + files[0] + '/content';
        expect([403, 404]).toContain((await denied.get(target)).status());
        if (day === 1) firstHash = checksum(bytes);
        const latencies: Record<string, number[]> = {};
        const diagnostics: Record<string, unknown> = {};
        for (const n of [1, 2, 4]) {
          const before = await counter();
          const samples: number[] = [];
          latencies[n] = samples;
          // Repeat both endpoints without further growth, preserving the first pass for the daily comparison.
          const passes = day === 1 || day === 7 ? 3 : 1;
          for (let batch = -3; batch < 20 * passes; batch++)
            await Promise.all(
              Array.from({ length: n }, async () => {
                const start = performance.now();
                const data = await download(request, files[0]);
                expect(checksum(data)).toBe(firstHash);
                if (batch >= 0) samples.push(performance.now() - start);
              }),
            );
          const after = await counter();
          const calls = after.calls - before.calls;
          expect(calls).toBeGreaterThanOrEqual(n * 23);
          const p95 = (values: number[]) =>
            [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
          const fixedSize = Array.from({ length: passes }, (_, i) =>
            p95(samples.slice(i * 20 * n, (i + 1) * 20 * n)),
          );
          const latency = fixedSize[0];
          const baseline = day === 1 ? latency : p95(days[0].latencies[n].slice(0, 20 * n));
          diagnostics[n] = {
            p95: latency,
            fixedSize,
            deltaPercent: (latency / baseline - 1) * 100,
            review: latency > baseline * 1.2,
            lookupMs: (after.ms - before.ms) / calls,
            blocks: (after.blocks - before.blocks) / calls,
            load: loadavg()[0],
          };
        }
        days.push({ day, ledger, latencies, diagnostics });
        writeFileSync(info.outputPath('growth.json'), JSON.stringify(days));
      }
      const expired = runs[0],
        first = files[0];
      const age = async (days: number) =>
        db.query(
          "update ab_report_run set expires_at=now()-$2*interval '1 day'-interval '1 second' where id=$1 or id=(select run_id from ab_report_job where id=$3)",
          [expired, days, receipts[0]],
        );
      await age(0);
      expect([403, 404, 410]).toContain(
        (await request.get('/api/report-artifacts/' + first + '/content')).status(),
      );
      expect([403, 404, 410]).toContain((await request.get(path + expired + '/print')).status());
      const audit = async () =>
        (
          await db.query(
            'select j.artifact is null scrubbed,r.revoked,r.checkpoint is null cleared,d.state from ab_report_job j join ab_report_run r on r.tenant_id=j.tenant_id and r.id=j.run_id left join ab_report_dispatch d on d.tenant_id=j.tenant_id and j.id=d.job_id where j.id=any($1::uuid[])',
            [[first, receipts[0]]],
          )
        ).rows;
      await expect
        .poll(
          async () => (await audit()).filter((r) => r.scrubbed && r.cleared && r.revoked).length,
          { timeout: 40000 },
        )
        .toBe(2);
      expect((await audit()).some((r) => r.state === 'ACCEPTED')).toBe(true);
      await age(8);
      await expect.poll(audit, { timeout: 30000 }).toEqual([]);
      expect(
        (await db.query('select 1 from ab_report_dispatch where job_id=$1', [receipts[0]]))
          .rowCount,
      ).toBe(0);
      expect(workbook(await download(request, files[6])).join(' ')).toContain('Day 7');
      await page.goto('/home?workspace=analysis#manage');
      await page.getByText(/目录管理与访问统计|Folders and readership/).click({ timeout: 30000 });
      const review = page.getByTestId('retention');
      await expect(review).toContainText('168', { timeout: 25000 });
      await review.getByRole('button', { name: /重新演练|Refresh dry run/ }).click();
      await expect(review.getByRole('button')).toBeEnabled({ timeout: 15000 });
      expect((await inventory()).receipts).toEqual(Number(base.receipts) + 6);
    } finally {
      server.closeAllConnections();
      server.close();
      await refused.context.close();
      await monitor.end();
      await db.end();
    }
  });

test('G07 imported two-sheet workbook maps business measures, upgrades and reprints one seal', async ({
  page,
  request,
}, info) => {
  test.setTimeout(280000);
  const { outputs, read, pdf, workbook } = await import('./report-output-c05');
  const code = id(),
    area = 'e2et_order_remark',
    amount = 'e2et_order_amount',
    date = 'e2et_order_date';
  const facts = [
    ['2023-12-31', 65],
    ['2024-01-01', 25],
    ['2024-02-01', 10],
    ['2024-02-15', 0],
    ['2024-02-29', 20],
    ['2024-02-29', 30],
    ['2024-03-01', 90],
  ] as const;
  for (const [day, value] of facts)
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: 'North',
      e2et_order_date: day,
      e2et_order_amount: value,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  const doc = periodOrders(code);
  doc.parameters = [];
  const ds = doc.datasets[0];
  ds.filters = ds.filters.slice(0, 1);
  ds.grain = [area, date, amount];
  const summaries = ['weighted', 'closing'].map((op) => ({
    id: op,
    label: op,
    dataset: ds.id,
    field: amount,
    op,
    basis: op === 'closing' ? date : amount,
  }));
  const { market } = await publishIndustry(page, request, code, doc, summaries);
  const migration = market.getByTestId('template-workbook');
  await migration.locator('summary').click();
  const buffer = execFileSync('python3', [
    '-c',
    `
from openpyxl import Workbook
from openpyxl.worksheet.pagebreak import Break
import io,sys
w=Workbook()
a=w.active
a.title='Source'
b=w.create_sheet('Balance')
for s,lines in [(a,[['SourceHeader','Value'],['Gross',0],['Weighted',0],['Closing',0]]),(b,[['BalanceHeader','Value'],['Budget',100],['Variance','=Source!B2-B2'],['Last','=Source!B4']])]:
 for line in lines:s.append(line)
 s.print_title_rows='1:1'
 s.column_dimensions['A'].width=32
 s.column_dimensions['B'].width=24
 s.row_breaks.append(Break(id=3))
out=io.BytesIO()
w.save(out)
sys.stdout.buffer.write(out.getvalue())`,
  ]);
  await migration.locator('input[type=file]').setInputFiles({
    name: 'balance.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  });
  const bindings = migration.getByTestId('import-bindings');
  for (const [i, f] of [amount, 'weighted', 'closing'].entries()) {
    await bindings.getByRole('button', { name: /添加映射|Add mapping/ }).click();
    await bindings
      .getByLabel(/目标格|Target cell/)
      .nth(i)
      .fill('B' + (i + 2));
    await bindings
      .getByLabel(/汇总数值|Sum field/)
      .nth(i)
      .selectOption(f);
  }
  await bindings.getByLabel(/业务期间|Business period/).selectOption(date);
  const apply = migration.getByRole('button', { name: /应用工作簿|Apply workbook/ });
  await bindings
    .getByLabel(/目标格|Target cell/)
    .first()
    .fill('A2');
  await apply.click();
  await expect(migration.getByRole('alert')).toContainText('Source!A2');
  await bindings
    .getByLabel(/目标格|Target cell/)
    .first()
    .fill('B2');
  await apply.click();
  const tabs = page.getByTestId('workbook');
  await tabs.getByRole('tab', { name: 'Balance' }).click();
  await page.locator('[data-slot="B2"]').click();
  const bar = page.getByLabel(/公式栏|Formula bar/);
  await bar.fill('120');
  await bar.press('Enter');
  await tabs.getByRole('tab', { name: 'Source' }).click();
  await command(page, /重新编译|Recompile/).click();
  await command(page, /保存报表|Save report/).click({ timeout: 20000 });
  await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 30000 });
  const pid = page.url().split('/').at(-1)!;
  const definition = '/api/report-definitions/' + pid;
  const draft = await read(request, definition);
  expect(draft.dsl.layout.tabs).toHaveLength(1);
  expect(draft.dsl.measures).toHaveLength(3);
  await post(request, catalogApi, {
    code,
    expected: 1,
    action: 'PUBLISH',
    recipe: { document: doc, joins: [], summaries },
  });
  const cases = [
    { period: { start: '2024-02-01', end: '2024-02-29' } },
    { period: { start: '2023-12-31', end: '2024-01-01' } },
  ];
  const upgrade = { pid, code, target: 2, revision: draft.version, cases };
  const url = '/api/report-definitions/upgrade-review';
  const proof = await post(request, url, upgrade);
  expect(proof.proof).toBeTruthy();
  await post(request, url, { ...upgrade, confirm: proof.proof });
  const current = await read(request, definition);
  expect(current.dsl.datasets[0].source.version).toBe(2);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: current.version,
    expected: 0,
    role: '*',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/home?workspace=analysis#all');
  const center = page.getByTestId('analysis-center');
  await center.getByRole('searchbox').fill(draft.title, { timeout: 30000 });
  const asset = center.getByTestId('asset-report-' + pid);
  const anchor = center.getByLabel(/业务日期|Business date/);
  const zone = center.getByLabel(/业务时区|Business time zone/);
  await center.getByLabel(/期间类型|Period type/).selectOption('fiscalMonth');
  await anchor.fill('2024-02-29');
  await zone.selectOption('America/New_York');
  await asset.getByRole('link').click();
  const run = await sealBlock(page);
  expect(run.pages).toBe(4);
  await page.getByRole('button', { name: /纸面排版|Paper layout/ }).click();
  const { result, root } = await outputs(page, run, 'crossG07');
  const selected = facts.filter(([day]) => day.startsWith('2024-02'));
  const total = selected.reduce((sum, [, v]) => sum + v, 0);
  const weighted = selected.reduce((sum, [, v]) => sum + v * v, 0) / total;
  const closing = selected
    .filter(([d]) => d === selected.at(-1)![0])
    .reduce((sum, [, v]) => sum + v, 0);
  const expected = [
    ['SourceHeader', 'Gross', String(total), 'Weighted', weighted.toFixed(2)],
    ['SourceHeader', 'Closing', String(closing)],
    ['BalanceHeader', 'Budget', '120', 'Variance', String(total - 120)],
    ['BalanceHeader', 'Last', String(closing)],
  ];
  for (const [channel, pages] of Object.entries(result))
    for (const [i, values] of expected.entries())
      for (const value of values)
        expect(
          pages[i],
          channel + ' ' + (i < 2 ? 'Source' : 'Balance') + ' page ' + (i + 1),
        ).toContain(value);
  const print = await request.get(root + '/print');
  expect(pdf(await print.body())).toEqual(result.print);
  await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();
  await expect(anchor).toHaveValue('2024-02-29');
  await expect(zone).toHaveValue('America/New_York');
  for (const [day, gross] of [
    ['2023-12-31', '65'],
    ['2024-01-01', '25'],
    ['2024-03-01', '90'],
  ]) {
    await anchor.fill(day);
    await asset.getByRole('link').click();
    const reader = page.getByTestId('reader-query');
    await reader.getByRole('button', { name: /XLSX/ }).click({ timeout: 25000 });
    const ready = reader.getByTestId('reader-download');
    await expect(ready).toBeVisible({ timeout: 30000 });
    const download = page.waitForEvent('download');
    await ready.click();
    const sheets = workbook(readFileSync(await (await download).path()));
    expect(sheets[0]).toContain(gross);
    await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();
    await expect(anchor).toHaveValue(day);
  }
  expect(pdf(await (await request.get(root + '/print')).body())).toEqual(result.print);
  writeFileSync(info.outputPath('workbook.json'), JSON.stringify({ expected, pages: run.pages }));
});

test('H01 business and exploration pages reauthorize tied titles, filters and stale cursors', async ({
  request,
  page,
  browser,
}, info) => {
  test.setTimeout(150000);
  const { document } = await driftFixture(request);
  const title = id();
  const codes = Array.from({ length: 10 }, () => id()).sort();
  for (const code of codes)
    await post(request, catalogApi, {
      action: 'PUBLISH',
      code,
      expected: 0,
      recipe: { document: { ...document, title }, joins: [] },
    });
  const path = catalogApi + '/business?query=' + title;
  const first = await request.get(path);
  expect((await first.body()).length).toBeLessThanOrEqual(65536);
  const page1 = (await first.json()).data;
  expect(page1.items.map((x: { code: string }) => x.code)).toEqual(codes.slice(0, 8));
  expect(page1.next).toBeTruthy();
  const last = path + '&cursor=' + encodeURIComponent(page1.next);
  const page2 = (await (await request.get(last)).json()).data;
  expect(page2.items.map((x: { code: string }) => x.code)).toEqual(codes.slice(8));
  expect(page2.next).toBeFalsy();
  expect((await request.get(path + '&size=51')).status()).toBe(422);
  const explorer = await actor(
    page,
    browser,
    ['report.analysis.explore', 'model.e2et_order.read', 'e2et.order.read'],
    'all',
    false,
    false,
  );
  const denied = await actor(page, browser, ['report.analysis.explore'], 'all', false, false);
  try {
    const explore = catalogApi + '/explore/published?query=' + title;
    expect((await (await explorer.page.request.get(explore)).json()).data.items).toHaveLength(8);
    const empty = (await (await denied.page.request.get(explore)).json()).data;
    expect(empty.items).toEqual([]);
    expect(empty.next).toBeFalsy();
    expect(
      (
        await denied.page.request.get(explore + '&cursor=' + encodeURIComponent(page1.next))
      ).status(),
    ).toBe(409);
    expect((await denied.page.request.get(path)).status()).toBe(403);
    const user = explorer.page;
    const explorerCursor = (await (await user.request.get(explore)).json()).data.next;
    await user.goto(exploreUrl);
    await command(user, /浏览业务目录|Browse business data/).click({ timeout: 30000 });
    const directory = user.getByTestId('business-catalog');
    await directory.getByRole('searchbox').fill(title);
    await expect(directory.getByRole('article').first()).toContainText(title);
    const actions = (
      await (await request.get('/api/permissions/matrix')).json()
    ).data.modules.flatMap((m: { resources: { actions: unknown[] }[] }) =>
      m.resources.flatMap((r) => r.actions),
    );
    const permissionId = actions.find(
      (a: { code: string }) => a.code === 'report.analysis.explore',
    ).permissionId;
    async function grant(granted: boolean) {
      const change = await request.put('/api/permissions/matrix/' + explorer.rolePid + '/batch', {
        data: [{ permissionId, granted }],
      });
      expect(String((await change.json()).code)).toBe('0');
    }
    await grant(false);
    expect(
      (await user.request.get(explore + '&cursor=' + encodeURIComponent(explorerCursor))).status(),
    ).toBe(403);
    expect(
      (await user.request.get(catalogApi + '/explore/' + codes[0] + '/1/check')).status(),
    ).toBe(403);
    await expect(directory.getByRole('article')).toHaveCount(0, { timeout: 12000 });
    await grant(true);
    await expect.poll(async () => (await user.request.get(explore)).status()).toBe(200);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/home?workspace=analysis#business');
    const catalog = page.getByTestId('business-catalog');
    await catalog.getByRole('searchbox').fill(title, { timeout: 30000 });
    await expect(catalog.getByRole('article').first()).toContainText(title);
    await catalog.getByRole('button', { name: /下一页|Next/ }).click();
    await expect(catalog.getByRole('article')).toHaveCount(2);
    await expect(catalog.getByText(/搜索全部可用数据|Search all available data/)).toBeVisible();
    await expect(catalog.getByRole('article').last()).toContainText(codes[9]);
    await expect(catalog.getByRole('searchbox')).toHaveValue(title);
    expect(await catalog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await catalog.screenshot({ path: info.outputPath('last.png') });
    await post(request, catalogApi, { action: 'WITHDRAW', expected: 1, code: codes[9] });
    expect((await request.get(last)).status()).toBe(409);
    await catalog.getByRole('button', { name: /刷新目录|Refresh catalog/ }).click();
    await expect(catalog.getByText(/目录已变化|Catalog changed/)).toBeVisible();
    await catalog.getByRole('searchbox').fill(codes[9]);
    await expect(catalog.getByText(/没有匹配|No accessible/)).toBeVisible();
    expect(
      (await (await explorer.page.request.get(explore + '&code=' + codes[9])).json()).data.items,
    ).toEqual([]);
  } finally {
    await explorer.context.close();
    await denied.context.close();
  }
});

test('H02 owner handover changes a bounded responsibility window and invalidates the old cursor', async ({
  page,
  request,
  browser,
}, info) => {
  test.setTimeout(220000);
  const owner = await actor(page, browser, [], 'all', false, true),
    other = await actor(page, browser, [], 'all', false, true);
  const title = id(),
    path = '/api/report-portal/stewards',
    pids: string[] = [];
  try {
    for (let i = 0; i < 25; i++) {
      const code = id(),
        doc = orderEntry(code);
      delete doc.fill;
      doc.title = title + ' ' + i;
      const { pid } = await save(request, code, doc);
      await post(request, '/api/report-publications/' + pid, {
        action: 'PUBLISH',
        revision: 1,
        expected: 0,
        role: '*',
      });
      await post(request, path, { report: pid, user: owner.userPid, expected: 0 });
      pids.push(pid);
    }
    pids.sort();
    const api = owner.page.request;
    const first = await api.get(path + '/mine');
    expect((await first.body()).length).toBeLessThanOrEqual(65536);
    const data = (await first.json()).data;
    expect(data.items.map((x: { pid: string }) => x.pid)).toEqual(pids.slice(0, 24));
    const next = path + '/mine?cursor=' + encodeURIComponent(data.next);
    expect(
      (await (await api.get(next)).json()).data.items.map((x: { pid: string }) => x.pid),
    ).toEqual(pids.slice(24));
    expect((await (await other.page.request.get(path + '/mine')).json()).data.items).toEqual([]);
    expect((await other.page.request.get(next)).status()).toBe(409);
    await owner.page.goto('/home?workspace=analysis&steward=mine#manage');
    const panel = owner.page.getByTestId('my-responsibilities');
    await panel.getByRole('button', { name: /下一页|Next/ }).click({ timeout: 30000 });
    await expect(panel.getByRole('link')).toHaveAttribute('href', '/reports/view/' + pids[24]);
    await panel.screenshot({ path: info.outputPath('handover.png') });
    await post(request, path, { report: pids[24], user: other.userPid, expected: 1 });
    expect((await api.get(next)).status()).toBe(409);
    await panel.getByRole('button', { name: /刷新|Refresh/ }).click();
    await expect(panel.getByRole('link')).toHaveCount(24);
    await expect(panel.locator('a[href$="' + pids[24] + '"]')).toHaveCount(0);
    await post(request, '/api/report-publications/' + pids[24], {
      action: 'WITHDRAW',
      expected: 1,
    });
    const revoked = (await (await other.page.request.get(path + '/mine')).json()).data;
    expect(revoked.items).toEqual([]);
    expect(revoked.assigned).toBe(true);
  } finally {
    await owner.context.close();
    await other.context.close();
  }
});

if (process.env.REPORT_H02 === '1')
  test('H02 deep catalog returns to page twenty without replaying previous pages', async ({
    page,
  }) => {
    test.setTimeout(120000);
    let reads = 0;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/report-library/page') reads++;
    });
    await page.goto('/home?workspace=analysis');
    const center = page.getByTestId('analysis-center');
    await center
      .getByTestId('center-shortcuts')
      .getByRole('button', { name: /查看报表|Reports/ })
      .click();
    const pager = center.getByRole('navigation', { name: /目录分页|Catalog pages/ });
    for (let i = 2; i <= 20; i++) {
      await pager.getByRole('button', { name: /下一页|Next/ }).click({ timeout: 15000 });
      await expect(pager).toContainText(new RegExp('第 ' + i + ' 页|Page ' + i));
    }
    const link = center.locator('[data-testid^="asset-report-"]').first().getByRole('link');
    const href = await link.getAttribute('href');
    await link.click();
    await page.waitForURL('**/reports/view/**');
    const start = reads;
    await page.goBack();
    await expect(pager).toContainText(/第 20 页|Page 20/, { timeout: 15000 });
    await expect(link).toHaveAttribute('href', href!);
    expect(reads - start).toBeGreaterThan(0);
    expect(reads - start).toBeLessThanOrEqual(3);
  });

for (const mode of ['block', 'cellGrid'])
  for (const lang of ['zh-CN', 'en-US']) {
    test(
      'H00 deadline matches the sealed result in designer and reader ' + mode + ' ' + lang,
      async ({ page, request, baseURL }) => {
        test.setTimeout(120000);
        const code = id();
        await page.context().addCookies([{ name: 'locale', value: lang, url: baseURL! }]);
        await post(request, '/api/dynamic/e2et_order/create', {
          e2et_order_title: code,
          e2et_order_remark: code,
          e2et_order_amount: 73,
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
        });
        const doc = orderEntry(code);
        delete doc.fill;
        if (mode === 'block') {
          const table = block(
            { kind: 'model', modelCode: 'e2et_order' },
            'e2et_order_remark',
            'e2et_order_amount',
          );
          table.datasets[0].fields.push({
            id: 'e2et_order_title',
            type: 'string',
            nullable: false,
            label: 'Title',
          });
          table.datasets[0].filters = doc.datasets[0].filters;
          Object.assign(doc, table, { title: code });
        }
        const { pid } = await save(request, code, doc);
        await post(request, '/api/report-publications/' + pid, {
          action: 'PUBLISH',
          revision: 1,
          expected: 0,
          role: '*',
        });
        for (const design of [true, false]) {
          await page.setViewportSize({ width: 1366, height: 850 });
          const issue = page.waitForResponse(
            (r) => r.url().endsWith('/api/report-runs') && r.request().method() === 'POST',
            { timeout: 60000 },
          );
          await page.goto((design ? '/report-designer/' : '/reports/view/') + pid);
          const root = page.getByTestId(design ? 'report-runtime' : 'reader-query');
          if (design) {
            await root.locator('summary').first().click({ timeout: 30000 });
            await root.getByRole('button', { name: /运行并封存|Run and seal/ }).click();
          }
          const job = (await (await issue).json()).data;
          const time = root.getByTestId('sealed-preview').getByTestId('result-expiry');
          await expect(time).toHaveAttribute('datetime', job.expiresAt, { timeout: 25000 });
          const expected = await page.evaluate(
            ({ lang, deadline }) =>
              new Intl.DateTimeFormat(lang, {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                timeZoneName: 'longOffset',
              }).format(new Date(deadline)),
            { lang, deadline: job.expiresAt },
          );
          for (const width of [1366, 390]) {
            await page.setViewportSize({ width, height: 844 });
            await expect(time).toBeVisible();
            await expect(time).toHaveText((lang === 'zh-CN' ? '有效期至 ' : 'Expires ') + expected);
            await expect(root).not.toContainText(/保留 24 小时|kept for 24 hours/);
          }
        }
      },
    );
  }

test('H02 dynamic library rejects a shifted favorite, title or publication boundary', async ({
  request,
}) => {
  const prefix = id();
  const ids = [];
  for (const suffix of ['a', 'b', 'c']) {
    const code = prefix + suffix,
      doc = orderEntry(code);
    delete doc.fill;
    const { pid } = await save(request, code, doc);
    ids.push(pid);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
  }
  const first = '/api/report-library/page?size=2&section=all&query=' + prefix;
  async function boundary() {
    const { items, next } = (await (await request.get(first)).json()).data;
    expect(items).toHaveLength(2);
    expect(next).toBeTruthy();
    return first + '&cursor=' + encodeURIComponent(next);
  }
  const pid = ids[2],
    url = '/api/report-publications/' + pid;
  let old = await boundary();
  await post(request, portalApi, { action: 'FAVORITE', pid, favorite: true });
  expect((await request.get(old)).status()).toBe(409);
  await post(request, portalApi, { action: 'FAVORITE', pid, favorite: false });
  old = await boundary();
  const doc = orderEntry(prefix + '0');
  delete doc.fill;
  const edit = await request.put('/api/report-definitions/' + pid, {
    data: { revision: 1, title: doc.title, dsl: doc },
  });
  expect((await edit.json()).data.version).toBe(2);
  await post(request, url, { action: 'PUBLISH', revision: 2, expected: 1, role: '*' });
  expect((await request.get(old)).status()).toBe(409);
  old = await boundary();
  await post(request, url, { action: 'WITHDRAW', expected: 2 });
  expect((await request.get(old)).status()).toBe(409);
  expect((await (await request.get(first)).json()).data.next).toBeFalsy();
  await post(request, url, { action: 'PUBLISH', revision: 2, expected: 3, role: '*' });
  const last = await boundary();
  expect((await (await request.get(last)).json()).data.items).toHaveLength(1);
});

for (const sheet of ['Budget', 'GroupedOrders']) {
  test(
    'H07 verify imported ' + sheet + ' against live totals before release',
    async ({ page: admin, browser, request: setup }, info) => {
      test.setTimeout(180000);
      const { read } = await import('./report-output-c05');
      const code = id();
      for (const amount of [25, 15]) {
        await post(setup, '/api/dynamic/e2et_order/create', {
          e2et_order_title: code,
          e2et_order_remark: 'North',
          e2et_order_date: '2024-02-01',
          e2et_order_amount: amount,
          e2et_order_urgent: false,
          e2et_order_status: 'draft',
          e2et_order_type: 'normal',
        });
      }
      const doc = periodOrders(code);
      doc.parameters = [];
      const ds = doc.datasets[0];
      ds.filters = ds.filters.slice(0, 1);
      ds.grain = ['e2et_order_remark', 'e2et_order_amount'];
      const designer = await actor(admin, browser, ['model.e2et_order.read', 'e2et.order.read']);
      try {
        const page = designer.page;
        const request = page.request;
        expect(designer.permissions).not.toContain('report.publication.review');
        const { market } = await publishIndustry(page, setup, code, doc);
        const wizard = market.getByTestId('template-workbook');
        await wizard.locator('summary').click();
        const upload = async (root: Locator, sample: number, cycle = false, chart = false) => {
          const buffer = execFileSync('python3', [
            '-c',
            `
import io,sys
from openpyxl import Workbook
w=Workbook()
s=w.active
s.title='${sheet}'
s.append(['${sheet === 'Budget' ? 'Budget variance' : 'North orders'}'])
s.merge_cells('A1:B1')
s.append(['Value',${sample}])
s.append(['${sheet === 'Budget' ? 'Variance' : 'North total'}','${cycle ? '=B3' : sheet === 'Budget' ? '=B2-30' : '=B2'}'])
s.print_title_rows='1:1'
if ${chart ? 'True' : 'False'}:
 from openpyxl.chart import PieChart,Reference
 pie=PieChart()
 pie.add_data(Reference(s,min_col=2,min_row=2,max_row=3))
 s.add_chart(pie,'D1')
out=io.BytesIO()
w.save(out)
sys.stdout.buffer.write(out.getvalue())`,
          ]);
          await root.locator('input[type=file]').setInputFiles({
            name: sheet + '.xlsx',
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            buffer,
          });
        };
        await upload(wizard, 35, true);
        await expect(wizard.getByRole('alert')).toContainText(sheet + '!B3');
        await upload(wizard, 35);
        await wizard.getByRole('button', { name: /采用推荐映射|Apply suggested mappings/ }).click();
        await expect(wizard.getByLabel(/目标格|Target cell/)).toHaveValue('B2');
        await wizard.locator('details summary').click();
        await wizard.getByRole('checkbox').check();
        await wizard.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
        const proof = page.getByTestId('workbook-proof');
        const compare = proof.getByRole('button', { name: /重新验算|Recalculate and compare/ });
        await compare.click();
        await expect(proof.getByRole('alert')).toContainText(/关键差异|Critical differences/);
        await expect(proof.getByRole('row').filter({ hasText: sheet + '!B2' })).toContainText('40');
        await proof.screenshot({ path: info.outputPath('mismatch.png') });
        const save = async () => {
          await command(page, /重新编译|Recompile/).click();
          await command(page, /保存报表|Save report/).click({ timeout: 20000 });
        };
        await save();
        await page.waitForURL(/report-designer\/[^/]+$/, { timeout: 30000 });
        const pid = page.url().split('/').at(-1)!;
        const definition = '/api/report-definitions/' + pid;
        const draft = await read(request, definition);
        const publish = '/api/report-publications/' + pid;
        const release = { action: 'PUBLISH', revision: draft.version, expected: 0, role: '*' };
        const denied = await request.post(publish, { data: release });
        expect(denied.status(), await denied.text()).toBe(422);
        expect(await denied.text()).toContain('WORKBOOK_VALUE');
        await page.reload();
        const book = page.getByTestId('workbook');
        if (sheet === 'GroupedOrders') {
          await upload(book, 40, false, true);
          await book.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
          await expect(proof.getByRole('alert')).toBeVisible();
          await expect(proof).toContainText(/原对象未还原|Object omitted/);
          await command(page, /^撤销$|^Undo$/).click();
        }
        await upload(book, 40);
        await expect(book.getByTestId('mapping-plan')).toContainText(/已复用映射|Reused matching/);
        await expect(book.getByLabel(/目标格|Target cell/)).toHaveValue('B2');
        await book.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
        await expect(book.getByTestId('excel-review')).toHaveCount(0);
        await page.locator('[data-slot="B3"]').click();
        const bar = page.getByLabel(/公式栏|Formula bar/);
        await bar.fill('123');
        await bar.press('Enter');
        await expect(proof.getByRole('alert')).toBeVisible();
        await expect(proof).toContainText(sheet + '!B3');
        await command(page, /^撤销$|^Undo$/).click();
        await compare.click();
        await expect(proof).toContainText(/已验算|Calculated/);
        await expect(proof.getByRole('alert')).toHaveCount(0);
        const saved = page.waitForResponse(
          (r) => r.url().endsWith(definition) && r.request().method() === 'PUT',
        );
        await save();
        expect((await saved).ok()).toBeTruthy();
        const current = await read(request, definition);
        expect(current.version).toBeGreaterThan(draft.version);
        const approved = { ...release, revision: current.version };
        if (sheet === 'Budget') {
          const review = '/api/report-reviews/' + pid;
          const peer = await actor(admin, browser, [
            'model.e2et_order.read',
            'e2et.order.read',
            'report.publication.review',
          ]);
          try {
            const submit = () =>
              post(request, review, { ...approved, action: 'REQUEST', note: '核对预算差异' });
            const first = await submit();
            await post(peer.page.request, review, {
              action: 'REJECT',
              id: first,
              note: '重新复核总额',
            });
            const second = await submit();
            expect(second).not.toBe(first);
            await post(peer.page.request, review, {
              action: 'APPROVE',
              id: second,
              note: '已核对',
            });
            expect(
              (await read(request, review)).reviews.map((r: { state: string }) => r.state),
            ).toEqual(expect.arrayContaining(['REJECTED', 'APPROVED']));
          } finally {
            await peer.context.close();
          }
        } else {
          const changed = structuredClone(current.dsl);
          changed.layout.repeatHeaderRows = 0;
          const update = async (revision: number, dsl: unknown) => {
            const res = await request.put(definition, {
              data: { revision, dsl, title: current.dsl.title },
            });
            expect(res.status(), await res.text()).toBe(200);
            return (await res.json()).data.version;
          };
          const revision = await update(current.version, changed);
          const blocked = await request.post(publish, { data: { ...approved, revision } });
          expect(blocked.status()).toBe(422);
          expect(await blocked.text()).toContain('WORKBOOK_PAGE');
          await post(request, publish, {
            ...approved,
            revision: await update(revision, current.dsl),
          });
        }
      } finally {
        await designer.context.close();
      }
    },
  );
}
test('H07x I07 group mapping across reports, locked period and immutable layout reference', async ({
  request,
  page,
  browser,
}, info) => {
  test.setTimeout(210000);
  const { read } = await import('./report-output-c05');
  const code = id();
  for (const [area, day, amount] of [
    ['North', '2024-02-01', 15],
    ['North', '2024-02-01', 10],
    ['North', '2024-02-02', 20],
    ['South', '2024-02-01', 35],
    ['South', '2024-03-01', 90],
  ] as const) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: area,
      e2et_order_date: day,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  const doc = periodOrders(code);
  doc.parameters = [];
  const ds = doc.datasets[0];
  ds.filters = ds.filters.slice(0, 1);
  ds.grain = ['e2et_order_remark', 'e2et_order_date', 'e2et_order_amount'];
  const designer = await actor(page, browser, ['model.e2et_order.read', 'e2et.order.read']);
  try {
    const tab = designer.page,
      client = tab.request;
    const { market, open } = await publishIndustry(tab, request, code, doc);
    const wizard = market.getByTestId('template-workbook');
    const upload = async (value: number) => {
      await wizard.locator('summary').click();
      const buffer = execFileSync('python3', [
        '-c',
        `
from openpyxl import Workbook
from openpyxl.styles import Font
import io,sys
w=Workbook()
s=w.active
s.title='Sales'
s.append(['Group','订单日期','Value'])
s.append(['North','2024-02-01',${value}])
s.append([None,'2024-02-02',20])
s.append(['South','2024-02-01',35])
s.append(['Total',None,'=C2+C3+C4'])
s.merge_cells('A2:A3')
s['C1'].font=Font(bold=True)
s.column_dimensions['B'].width=24
s.print_title_rows='1:1'
o=io.BytesIO()
w.save(o)
sys.stdout.buffer.write(o.getvalue())`,
      ]);
      await wizard.locator('input[type=file]').setInputFiles({
        name: 'sales.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer,
      });
    };
    await upload(25);
    await wizard.getByRole('button', { name: /采用推荐映射|Apply suggested mappings/ }).click();
    await expect(wizard.getByLabel(/目标格|Target cell/)).toHaveCount(3);
    await expect(wizard.getByText('Group = North', { exact: true })).toHaveCount(2);
    await wizard.getByLabel(/业务期间|Business period/).selectOption('e2et_order_date');
    await wizard.locator('details summary').click();
    for (const c of await wizard.getByRole('checkbox').all()) await c.check();
    const date = wizard.getByTestId('locked-input').locator('input');
    await date.nth(0).fill('2024-02-01');
    await date.nth(1).fill('2024-02-29');
    const archive = tab.waitForResponse(
      (r) => r.url().endsWith('/api/report-workbooks') && r.request().method() === 'POST',
    );
    await wizard.getByRole('button', { name: /应用工作簿|Apply workbook/ }).click();
    const saved = await archive;
    expect(saved.ok(), await saved.text()).toBeTruthy();
    const input = saved.request().postDataJSON();
    for (const kind of ['omission', 'width', 'unlocked', 'merge', 'literal']) {
      const data = structuredClone(input);
      const reference = data.proof.sheets[0];
      const at = (ref: string) => reference.checks.find((c: { ref: string }) => c.ref === ref);
      if (kind === 'omission')
        reference.checks = reference.checks.filter((c: { ref: string }) => c.ref !== 'C3');
      if (kind === 'width') reference.widths[1]++;
      if (kind === 'unlocked') delete at('C2').locked;
      if (kind === 'merge') reference.merges = [];
      if (kind === 'literal') at('A2').content.text = 'South';
      const denied = await client.post('/api/report-workbooks', { data });
      expect(denied.status(), kind).toBe(422);
    }
    const forged = await client.post('/api/report-workbooks', {
      data: { ...input, digest: '0'.repeat(64) },
    });
    expect(forged.status()).toBe(422);
    const proof = tab.getByTestId('workbook-proof');
    await expect(proof.getByTestId('proof-inputs')).toContainText('2024-02-29');
    await proof.getByRole('button', { name: /重新验算|Recalculate and compare/ }).click();
    await expect(proof).toContainText(/已验算|Calculated/);
    await expect(proof.getByRole('alert')).toHaveCount(0);
    const visual = proof.getByTestId('layout-proof');
    await visual.locator('summary').click();
    await expect(visual.locator('canvas')).toHaveCount(3);
    await expect(visual.locator('p')).toContainText(/· 0$/);
    await proof.screenshot({ path: info.outputPath('locked.png') });
    await command(tab, /重新编译|Recompile/).click();
    await command(tab, /保存报表|Save report/).click({ timeout: 20000 });
    await tab.waitForURL(/report-designer\/[^/]+$/, { timeout: 30000 });
    const pid = tab.url().split('/').at(-1)!;
    const path = '/api/report-definitions/' + pid;
    const draft = await read(client, path);
    const pub = '/api/report-publications/' + pid;
    let revision = draft.version;
    const update = async (dsl: unknown) => {
      const response = await client.put(path, { data: { revision, dsl, title: draft.dsl.title } });
      expect(response.ok(), await response.text()).toBeTruthy();
      revision = (await response.json()).data.version;
    };
    const release = () =>
      client.post(pub, { data: { action: 'PUBLISH', expected: 0, revision, role: '*' } });
    for (const kind of ['dimension', 'cross', 'global', 'formula', 'page']) {
      const data = structuredClone(input);
      const cells = data.proof.sheets[0].checks;
      const target = cells.find((c: { ref: string }) => c.ref === 'C2');
      const changed = structuredClone(draft.dsl);
      if (kind === 'page') {
        data.proof.sheets[0].page.orientation = 'landscape';
        changed.page.orientation = 'landscape';
      } else if (kind === 'formula') {
        const formula = cells.find((c: { ref: string }) => c.ref === 'C5');
        const expr = formula.content.expr;
        expr.op = 'sub';
        changed.layout.cells.find((c: { id: string }) => c.id === formula.id).content =
          formula.content;
      } else {
        if (kind === 'dimension') target.groupMatch[0].field = 'e2et_order_title';
        if (kind === 'cross') target.groupMatch[1].value = '2024-02-02';
        if (kind === 'global') delete target.groupMatch;
        changed.measures.find((m: { id: string }) => m.id === target.content.measure).groupMatch =
          target.groupMatch;
      }
      const receipt = await post(client, '/api/report-workbooks', data);
      changed.workbookProof = { ...data.proof, ...receipt };
      await update(changed);
      const denied = await release();
      expect(denied.status(), kind + (await denied.text())).toBe(422);
      expect(await denied.text()).toContain(
        kind === 'page'
          ? 'WORKBOOK_PAGE'
          : kind === 'formula'
            ? 'WORKBOOK_VALUE'
            : 'WORKBOOK_GROUP',
      );
    }
    const stripped = structuredClone(draft.dsl);
    delete stripped.workbookProof;
    const bypass = await client.put(path, {
      data: { revision, dsl: stripped, title: draft.dsl.title },
    });
    expect(bypass.status(), await bypass.text()).toBe(400);
    expect(await bypass.text()).toContain('WORKBOOK_ARCHIVE_REQUIRED');
    for (const kind of ['archive', 'layout', 'inputs']) {
      const changed = structuredClone(draft.dsl);
      if (kind === 'archive') changed.workbookProof.digest = '0'.repeat(64);
      if (kind === 'inputs') changed.workbookProof.inputs[0].value = '{}';
      if (kind === 'layout') changed.layout.columns[1].widthMm += 2;
      await update(changed);
      if (kind === 'layout') {
        await tab.reload();
        await expect(proof).toContainText(/列宽变化|Column width/);
        await visual.locator('summary').click();
        await expect(visual.locator('p')).toContainText(/· [1-9]\d*$/);
        await proof.screenshot({ path: info.outputPath('overlay.png') });
      }
      const denied = await release();
      expect(denied.status(), await denied.text()).toBe(422);
      expect(await denied.text()).toContain(
        kind === 'layout' ? 'WORKBOOK_LAYOUT' : 'WORKBOOK_ARCHIVE',
      );
    }
    await update(draft.dsl);
    const ok = await release();
    expect(ok.status(), await ok.text()).toBe(200);
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: 'North',
      e2et_order_date: '2024-02-01',
      e2et_order_amount: 5,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
    await update(draft.dsl);
    const stale = await client.post(pub, {
      data: { action: 'PUBLISH', expected: 1, revision, role: '*' },
    });
    expect(stale.status(), await stale.text()).toBe(422);
    expect(await stale.text()).toContain('WORKBOOK_VALUE');
    const mapping = '/api/report-workbooks/mappings/' + input.structure;
    expect(await read(request, mapping)).toEqual([]);
    const shared = await read(client, mapping);
    expect(shared).toHaveLength(3);
    expect(Object.keys(shared[0]).sort()).toEqual(['field', 'fieldType', 'ref', 'tab']);
    await open();
    await upload(99);
    await expect(wizard.getByTestId('mapping-plan')).toContainText(/其他报表|another report/);
    await expect(wizard.getByLabel(/目标格|Target cell/)).toHaveCount(3);
    await wizard.locator('details summary').click();
    await expect(wizard.getByRole('checkbox').first()).toBeChecked();
    await expect(wizard.getByRole('checkbox').first()).toBeDisabled();
    await wizard.getByLabel(/业务期间|Business period/).selectOption('e2et_order_date');
    await expect(wizard.getByTestId('locked-input').locator('input').first()).toHaveValue('');
    await expect(wizard).toContainText('Sales!C2 · 99');
  } finally {
    await designer.context.close();
  }
});

for (const kind of ['block', 'cellGrid'] as const) {
  test(
    'I05 sealed ' + kind + ' contribution, source correction and inbox verification',
    async ({ request, page }, info) => {
      test.setTimeout(150000);
      const { code, area, document } = await anomalyOrders(request, true);
      const checked = (await (await request.get(catalogApi + '/' + code + '/1/check')).json()).data;
      const doc = structuredClone(document);
      doc.datasets = [
        {
          id: 'orders',
          fields: checked.fields,
          grain: checked.grain,
          filters: [],
          orderBy: [],
          source: { kind: 'shared', code, version: 1 },
        },
      ];
      const chart = load('charts.block').layout.blocks.find(
        (b: { kind: string }) => b.kind === 'chart',
      );
      chart.series[0].measure = 'amount';
      chart.dataset = 'orders';
      if (kind === 'block') {
        doc.layout.blocks = [
          {
            id: 'byArea',
            kind: 'groupedTable',
            dataset: 'orders',
            groups: [{ field: area, subtotal: false }],
            measures: ['amount'],
            grandTotal: true,
            repeatHeader: true,
          },
          chart,
        ];
      } else {
        doc.layout = {
          kind,
          dataset: 'orders',
          sheet: { name: 'Check', position: 0 },
          rows: [{ id: 'row', heightMm: 9 }],
          columns: [
            { id: 'region', widthMm: 42 },
            { id: 'total', widthMm: 42 },
          ],
          freeze: { rows: 0, columns: 0 },
          repeatHeaderRows: 0,
          merges: [],
          cells: ['region', 'total'].map((key, i) => ({
            id: key,
            row: 'row',
            column: key,
            style: i ? 'money' : 'note',
            content: i
              ? { kind: 'measure', measure: 'amount' }
              : { kind: 'dimension', field: area, expand: 'down', order: 'asc' },
            scope: {
              left: i ? { mode: 'explicit', cell: 'region' } : { mode: 'none' },
              top: { mode: 'none' },
            },
          })),
        };
      }
      const { pid } = await save(request, id(), doc);
      await page.goto('/report-designer/' + pid);
      const job = await sealBlock(page);
      const sealed = page.getByTestId('sealed-preview'),
        trace = sealed.getByTestId('result-lineage');
      await trace.locator('summary').first().click();
      await trace.getByRole('button', { name: /在纸面点选结果|Pick a printed result/ }).click();
      const cell = sealed.locator('[data-instance]').filter({ hasText: '400' }).first();
      const position = await cell.getAttribute('data-instance');
      await cell.click();
      const review = trace.getByTestId('instance-review');
      const path = '/api/report-portal/follow-up';
      const listed = page.waitForResponse(
        (r) => r.url().endsWith(path) && r.request().postDataJSON().action === 'LIST',
      );
      await review
        .getByRole('button', { name: /核查该实例贡献|Inspect instance contributions/ })
        .click();
      const response = await listed;
      expect(response.ok(), (await response.text()).slice(0, 240)).toBeTruthy();
      const source = (await response.json()).data[0];
      expect(source._instance).toEqual({ run: job.runId, position, value: '400' });
      expect(source._proof).toMatchObject({
        origins: 1,
        effects: 1,
        selected: 1,
        reconciled: '400',
      });
      await expect(review.getByTestId('trace-proof')).toContainText('Central');
      const opening = page.waitForResponse(
        (r) => r.url().endsWith(path) && r.request().postDataJSON().action === 'CREATE',
      );
      page.once('dialog', (d) => d.accept());
      await review.getByRole('button', { name: /发起跟进|Follow up/ }).click();
      const task = (await (await opening).json()).data[0]._task;
      expect(task).toMatch(/^report-[a-f0-9]{64}$/);
      if (kind === 'block') {
        const line = (
          await (await request.get('/api/report-runs/' + job.runId + '/pages/1')).json()
        ).data.pages[0].lines;
        const y = line.findIndex((l: { component: string }) => l.component === chart.id);
        const index = line[y].categories.indexOf('Central');
        const result = await post(request, path, {
          page: 1,
          action: 'LIST',
          dataset: { _instance: { run: job.runId, position: [1, y, index, 0].join('/') } },
        });
        expect(result[0]._total).toBe('400');
        expect(result[0]._task).toBeUndefined();
        const graph = await sealedLineage(request, job.runId);
        const chartNode = graph.nodes!.findIndex(
          (n) => n.kind === 'BLOCK' && n.target === chart.id,
        );
        expect(chartNode).toBeGreaterThanOrEqual(0);
        await trace
          .getByLabel(/选择结果或依赖|Select result or dependency/)
          .selectOption(String(chartNode));
        await review.getByLabel(/核查分组|Review group/).selectOption({ label: 'Central' });
        await review
          .getByRole('button', { name: /核查该实例贡献|Inspect instance contributions/ })
          .click();
        await expect(review.getByTestId('contribution')).toContainText('400 → 0');
        await expect(review.getByRole('link', { name: /查看跟进|View follow-up/ })).toHaveCount(0);
      }
      const change = await request.put('/api/dynamic/e2et_order/' + source.pid, {
        data: { e2et_order_amount: 325 },
      });
      expect(String((await change.json()).code)).toMatch(/^(0|200)$/);
      const staleCheck = await request.post(path, {
        data: { pid: task, action: 'RESOLVE', dataset: { _expected: '400' } },
      });
      expect(staleCheck.status()).toBe(409);
      await page.goto('/inbox');
      const item = page
        .locator('[data-testid^="inbox-row-"]')
        .filter({ hasText: task.slice(7, 15) });
      await item.locator('[data-testid^="inbox-item-"]').click({ timeout: 20000 });
      const follow = page.getByTestId('follow-record');
      await expect(follow.getByTestId('trace-verification')).toContainText('-75', {
        timeout: 20000,
      });
      await expect(follow).toContainText(position!);
      await expect(follow).toContainText('Central');
      page.once('dialog', (d) => d.accept());
      await follow.getByRole('button', { name: /标记完成|Mark complete/ }).click();
      await expect(follow).toContainText(/完成时|At resolution/);
      await page.reload();
      await expect(follow).toContainText(/完成时|At resolution/);
      await follow.getByRole('button', { name: /回看原封存页|View original page/ }).click();
      const original = follow.getByTestId('trace-page').locator('[data-review-target=true]');
      await expect(original).toHaveAttribute('data-instance', position!);
      await expect(original).toContainText('400');
      await follow.screenshot({ path: info.outputPath('verified.png') });
      const [record] = await post(request, path, { pid: task, action: 'OPEN' });
      expect(record._resolved).toBe('325');
      expect(record._verification).toEqual({ before: '400', current: '325', delta: '-75' });
      expect(record._instance).toEqual(source._instance);
      const stale = await request.post(path, {
        data: {
          action: 'CREATE',
          page: 1,
          pid: source.pid,
          dataset: { _instance: source._instance },
        },
      });
      expect(stale.status()).toBe(422);
      await post(request, catalogApi, { code, expected: 1, action: 'WITHDRAW' });
      expect((await request.post(path, { data: { pid: task, action: 'OPEN' } })).ok()).toBeFalsy();
    },
  );
}

test('I06 review missing references, reject stale repair and reconcile a rebind and rollback', async ({
  request,
  page,
  browser,
}, info) => {
  test.setTimeout(120000);
  const { doc, code, publish } = await driftFixture(request);
  const { pid } = await save(request, id(), doc);
  const path = '/api/report-definitions/' + pid;
  const url = '/api/report-portal/stewards/dependencies';
  const get = async () => (await (await request.get(path)).json()).data;
  const before = await get();
  const review = (version: number, repairToken?: string) =>
    post(request, url, { report: pid, version, repairToken });
  const db = await entryDatabase();
  try {
    const lose = async () =>
      expect(
        (
          await db.query(
            'delete from ab_report_source_ref where report_pid=$1 and source_code=$2',
            [pid, code],
          )
        ).rowCount,
      ).toBe(1);
    await lose();
    await db.query(
      `insert into ab_report_source_ref(tenant_id,report_pid,source_code,source_version)
 select -1,pid,'isolated','7' from ab_report where pid=$1`,
      [pid],
    );
    await db.query(
      `insert into ab_report_dataset_revision(tenant_id,env_id,code,revision,action,title,definition,author)
 select tenant_id,-1,code,98,action,title,definition,author from ab_report_dataset_revision where code=$1 and revision=1`,
      [code],
    );
    const stale = await review(before.version);
    const reader = await actor(page, browser, [], 'all', false, true);
    try {
      for (const repairToken of [undefined, stale.token]) {
        const res = await reader.page.request.post(url, {
          data: { report: pid, version: before.version, repairToken },
        });
        expect(res.status()).toBe(403);
      }
    } finally {
      await reader.context.close();
    }
    expect(stale.indexed).toEqual([]);
    expect(stale.available).toEqual([{ code, version: '1' }]);
    expect(stale.state).toBe('drift');
    await publish(1);
    const update = async (revision: number, version: number) => {
      const dsl = structuredClone(before.dsl);
      dsl.datasets[0].source.version = version;
      const res = await request.put(path, { data: { revision, dsl, title: before.title } });
      expect(res.ok(), await res.text()).toBeTruthy();
      return (await res.json()).data.version;
    };
    expect(
      (
        await request.post(url, {
          data: { report: pid, version: before.version, repairToken: stale.token },
        })
      ).status(),
    ).toBe(409);
    const second = await update(before.version, 2);
    expect(
      (
        await request.post(url, {
          data: { report: pid, version: before.version, repairToken: stale.token },
        })
      ).status(),
    ).toBe(409);
    expect((await review(second)).indexed).toEqual([{ code, version: '2' }]);
    const reverted = await update(second, 1);
    await lose();
    const check = await review(reverted);
    expect(check.available).toEqual([{ code, version: '2' }]);
    expect(
      (
        await request.post(url, {
          data: { report: pid, version: reverted, repairToken: 'invalid' },
        })
      ).status(),
    ).toBe(409);
    await page.goto('/home?workspace=analysis#manage');
    const assets = page.getByTestId('asset-stewards');
    await assets.locator('summary').click({ timeout: 30000 });
    await assets.getByLabel(/搜索资产|Find asset/).fill(pid);
    await assets.getByLabel(/治理范围|Asset scope/).selectOption('impact');
    await assets.getByLabel(/选择资产|Select asset/).selectOption(pid);
    const panel = assets.getByTestId('dependency-review');
    await panel.getByRole('button', { name: /复核来源依赖|Review dependencies/ }).click();
    await expect(panel).toContainText(code + ' · v1');
    await expect(panel).toContainText(code + ' · v2');
    await panel.screenshot({ path: info.outputPath('repair.png') });
    await panel.getByRole('button', { name: /确认修复引用|Confirm index repair/ }).click();
    await expect.poll(async () => (await review(reverted)).state).toBe('aligned');
    expect((await review(reverted, check.token)).state).toBe('aligned');
    expect((await get()).version).toBe(reverted);
    expect(
      (
        await db.query(
          "select detail from ab_report_directory_event where report_pid=$1 and action='REF_REPAIR'",
          [pid],
        )
      ).rows,
    ).toEqual([{ detail: { version: reverted, before: [], after: [{ code, version: '1' }] } }]);
    expect(
      (
        await db.query(
          'select source_code from ab_report_source_ref where tenant_id=-1 and report_pid=$1',
          [pid],
        )
      ).rows,
    ).toEqual([{ source_code: 'isolated' }]);
  } finally {
    await db.query('delete from ab_report_source_ref where tenant_id=-1 and report_pid=$1', [pid]);
    await db.query('delete from ab_report_dataset_revision where env_id=-1 and code=$1', [code]);
    await db.end();
  }
});
