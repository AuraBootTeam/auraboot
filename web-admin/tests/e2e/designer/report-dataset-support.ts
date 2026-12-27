import { sealedRun } from './report-seal';
import { grantRolePermissionByCode } from '../../helpers/designer-role-fixtures';
import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { openAsRole, fetchRoleSnapshot } from '../rbac/rbac-helpers';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  test,
  expect,
  type APIRequestContext,
  type Browser,
  type Page,
  type PlaywrightTestArgs,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
  type TestInfo,
} from '@playwright/test';
export type Scenario = (
  fixtures: PlaywrightTestArgs &
    PlaywrightTestOptions &
    PlaywrightWorkerArgs &
    PlaywrightWorkerOptions,
  info: TestInfo,
) => Promise<void>;

export const facts = JSON.parse(
  readFileSync('tests/e2e/designer/reconciliation-facts.json', 'utf8'),
);

export const id = () => 'ds' + randomUUID().replaceAll('-', '').slice(0, 10);

export const load = (name: string) =>
  JSON.parse(readFileSync('../platform/src/test/resources/report/v2.1/' + name + '.json', 'utf8'));

export async function post(request: APIRequestContext, path: string, data: unknown) {
  const res = await request.post(path, { data, timeout: 35000 });
  expect(res.status(), path + ' ' + (await res.text()).slice(0, 450)).toBe(200);
  const body = await res.json();
  expect(String(body.code), body.message).toMatch(/^(0|200)$/);
  return body.data;
}

export const save = (request: APIRequestContext, code: string, dsl: unknown) =>
  post(request, '/api/report-definitions', { code, title: code, dsl });

export const preview = (pid: string) => '/api/report-definitions/' + pid + '/datasets/preview';

export async function seed(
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

export function block(source: object, dimension: string, amount: string) {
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

export async function actor(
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

export async function budgetQuery(request: APIRequestContext, code: string) {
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

export async function sequenceFixture(request: APIRequestContext, size: number, limit = size) {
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

export async function exportFixture(request: APIRequestContext, size: number, limit = size) {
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

export async function jobStatus(request: APIRequestContext, url: string) {
  const response = await request.get(url);
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}

export async function monthlyOrders(request: APIRequestContext, code: string) {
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

export async function sealBlock(page: Page) {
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

export async function fontTransfers(page: Page) {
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

export async function checkReportFonts(page: Page) {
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

export async function verifyOperations(page: Page, request: APIRequestContext, donut: boolean) {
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

export const catalogApi = '/api/report-datasets';

export const command = (page: Page, name: RegExp) => page.getByRole('button', { name });

export async function studio(page: Page, code: string) {
  await page.goto('/report-designer');
  await page.getByRole('link', { name: /数据集设计器|Dataset designer/ }).click({ timeout: 45000 });
  await page.waitForURL('**/report-designer?workspace=datasets');
  await page.getByLabel(/共享编码|Shared code/).fill(code);
  await page.getByLabel(/数据集名称|Dataset name/).fill('销售核对 ' + code);
}

export async function project(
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

export async function quality(page: Page, timeout?: number) {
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

export async function publishData(page: Page, rev: number) {
  await command(page, /发布数据集|Publish dataset/).click();
  await expect(page.getByRole('status').filter({ hasText: 'v' + rev })).toBeVisible({
    timeout: 12000,
  });
}

export async function consumeData(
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

export async function reconcileFiveFacts(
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

export function orderEntry(code: string, review = false) {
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

export const entryApi = '/api/report-entries';

export async function publishEntry(request: APIRequestContext, review = false) {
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

export function budgetEntry(code: string, review: boolean) {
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

export function linkedEntry(code: string) {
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

export const portalApi = '/api/report-portal';

export const adminApi = portalApi + '/admin';

export async function regionalChart(request: APIRequestContext) {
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

export const industryCases = [
  ['finance', 'Rent', 'Payroll', 120, 80, 200, 'sum'],
  ['sales', 'East', 'West', 325, 285, 610, 'sum'],
  ['purchase', 'VendorA', 'VendorB', 190, 320, 255, 'avg'],
  ['inventory', 'Main', 'Transit', 142, 76, 218, 'sum'],
  ['people', 'Service', 'Support', 21, 36, 36, 'max'],
  ['project', 'Alpha', 'Beta', 48, 85, 48, 'min'],
] as const;

export async function industryData(
  page: Page,
  request: APIRequestContext,
  facts: [string, number][],
) {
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

export async function publishIndustry(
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

export async function physicalSource(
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

export async function publishOrderEmbed(request: APIRequestContext) {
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

export function crossFactCharts() {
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

export const exploreUrl = '/home?workspace=analysis#explore';

export async function exploreOrders(request: APIRequestContext) {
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

export async function regionView(page: Page, code: string, title: string, quick = false) {
  await page.setViewportSize({ width: 1500, height: 1300 });
  await page.goto('/home?workspace=analysis');
  await page
    .getByRole('link', { name: quick ? /快速制表|Quick report/ : /自助分析|^Explore$/ })
    .click({ timeout: 45000 });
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

export async function mapOrder(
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

export async function readerBoard(request: APIRequestContext, pid: string) {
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

export async function publishGroupedOrders(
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

export async function sealedLineage(request: APIRequestContext, run: string) {
  const response = await request.get('/api/report-runs/' + run + '/lineage');
  expect(response.status(), (await response.text()).slice(0, 200)).toBe(200);
  return (await response.json())
    .data as import('../../../app/plugins/core-designer/components/report-designer/contract/lineage').Graph;
}

export function reductionFixture(code: string) {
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

export async function entryDatabase() {
  const { Client } = await import('pg');
  const { PG_CONN } = await import('../../helpers/environments');
  expect(PG_CONN.host).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(PG_CONN.database).toMatch(/^rpt_[a-z0-9_]+$/);
  const db = new Client(PG_CONN);
  await db.connect();
  return db;
}

export async function entryLedger(db: Awaited<ReturnType<typeof entryDatabase>>, pid: string) {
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

export async function sharedChat(page: Page, code: string) {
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

export function periodOrders(code: string) {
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

export async function anomalyOrders(
  request: APIRequestContext,
  processed: boolean,
  inventory = false,
) {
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
  document.title = (inventory ? '仓库盘点' : '区域销售') + code;
  const ds = document.datasets[0];
  ds.fields[0].label = inventory ? '仓库' : '区域';
  ds.fields[1].label = inventory ? '数量' : '金额';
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

export async function confirmPersonalTask(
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

export function anomalyQuestion(page: Page, code: string) {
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

export async function driftFixture(request: APIRequestContext) {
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
  return { doc, code, document, publish };
}
