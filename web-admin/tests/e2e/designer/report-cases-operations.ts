import { probeIssuedLinks } from './report-tenant-probe';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  type Scenario,
  id,
  post,
  save,
  seed,
  block,
  actor,
  sealBlock,
  catalogApi,
  command,
  orderEntry,
  adminApi,
  publishIndustry,
  exploreUrl,
  entryDatabase,
  sharedChat,
  periodOrders,
  driftFixture,
} from './report-dataset-support';

export const checkF06ExternalTimeoutDuplicateAcknowledgmentRefusalThrottling: Scenario = async ({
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
};

export const checkF07FullControlsForWeightedAndClosing: Scenario = async ({ page, request }) => {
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
  await workbook.locator('input[type=file]').setInputFiles({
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
};

export const checkG06TraceLimitIsExplicitAndSource: Scenario = async ({ request, page }) => {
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
};

export const checkG05TenantSubscriptionDeliversWhileAnotherTenant: Scenario = async ({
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
          const created = await request.post('/api/report-runs/' + runId + '/exports?format=xlsx', {
            headers: token(),
          });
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
    expect(checksum(file)).toBe((await read(subscriber, '/api/report-jobs/' + delivery)).checksum);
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
};

export const checkG08SevenBusinessDaysHistoricalReplayReceipt: Scenario = async (
  { request, page, browser },
  info,
) => {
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
      await expect.poll(async () => (await delivery())?.state, { timeout: 30000 }).toBe('ACCEPTED');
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
      (await db.query('select 1 from ab_report_dispatch where job_id=$1', [receipts[0]])).rowCount,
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
};

export const checkG07ImportedTwoSheetWorkbookMapsBusiness: Scenario = async (
  { page, request, browser },
  info,
) => {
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
  ds.fields[1].label = 'Gross';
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
for s,lines in [(a,[['SourceHeader','Actual'],['Gross',25],['Weighted',25],['Closing',25]]),(b,[['BalanceHeader','Actual'],['Budget','=120'],['Variance','=Source!B2-B2'],['Last','=Source!B4']])]:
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
  await expect(apply).toBeDisabled();
  await expect(bindings).toContainText('Source!B2');
  await bindings
    .getByLabel(/目标格|Target cell/)
    .first()
    .fill('B2');
  // Pin the original to January. February below must still evaluate the live period.
  await bindings.locator('details summary').click();
  const dates = bindings.getByTestId('locked-input').locator('input');
  await dates.nth(0).fill('2024-01-01');
  await dates.nth(1).fill('2024-01-31');
  await apply.click();
  const tabs = page.getByTestId('workbook');
  await tabs.getByRole('tab', { name: 'Balance' }).click();
  await page.locator('[data-slot="B2"]').click();
  await expect(page.getByLabel(/公式栏|Formula bar/)).toHaveValue('=120');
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
  await center.getByRole('button', { name: /期间与认证|Period and certification/ }).click();
  await center.getByLabel(/期间类型|Period type/).selectOption('fiscalMonth');
  await anchor.fill('2024-02-29');
  await zone.selectOption('America/New_York');
  await asset.getByRole('link').click();
  const run = await sealBlock(page);
  await expect(page).toHaveURL(new RegExp('/reports/view/' + pid));
  const february = page.url();
  await expect(page.getByText('2024年02月29日', { exact: true }).first()).toBeVisible();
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
    await page.mouse.move(0, 0);
    await expect(ready).toHaveCSS('background-color', 'rgb(85, 69, 206)');
    await ready.hover();
    await expect(ready).toHaveCSS('background-color', 'rgb(67, 50, 182)');
    await expect(ready).toHaveCSS('color', 'rgb(255, 255, 255)');
    await page.getByRole('link', { name: /返回分析中心|Back to analysis center/ }).click();
    await expect(anchor).toHaveValue(day);
  }
  expect(pdf(await (await request.get(root + '/print')).body())).toEqual(result.print);
  await probeIssuedLinks(page, browser, [{ path: root + '/print' }]);
  const consumer = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read', 'report.export.execute'],
    'all',
    false,
  );
  try {
    expect(consumer.permissions).not.toContain('report.definition.manage');
    const client = consumer.page.request;
    expect((await client.get(definition)).ok()).toBeFalsy();
    await consumer.page.goto(february);
    // Business dates belong to each reader's session, not to the shared URL.
    const range = consumer.page.locator('input[type=date]');
    await expect(range).toHaveCount(2, { timeout: 20000 });
    await range.first().fill('2024-02-01');
    await range.last().fill('2024-02-29');
    const sealed = await sealBlock(consumer.page);
    const link = '/api/report-runs/' + sealed.runId + '/print';
    const file = await client.get(link);
    expect(file.ok()).toBeTruthy();
    const compare = (pages: string[], runId: string) => {
      expect(pages).toHaveLength(4);
      const members = new Set<string>();
      const content = pages.map((text) => {
        const mark = text.match(/AuraBootM(\d+)R1([a-f0-9]{8})$/);
        expect(mark?.[2]).toBe(runId.slice(0, 8));
        members.add(mark![1]);
        return text.slice(0, mark!.index);
      });
      expect(members.size).toBe(1);
      return { member: [...members][0], content };
    };
    const publisher = compare(result.print, run.runId);
    const readerCopy = compare(pdf(await file.body()), sealed.runId);
    expect(readerCopy.member).not.toEqual(publisher.member);
    expect(readerCopy.content).toEqual(publisher.content);
    await post(request, '/api/report-publications/' + pid, { action: 'WITHDRAW', expected: 1 });
    for (const res of [await request.get(root + '/print'), await client.get(link)]) {
      expect([403, 404, 409, 410]).toContain(res.status());
      expect((await res.json()).data).toBeFalsy();
    }
  } finally {
    await consumer.context.close();
  }
  writeFileSync(info.outputPath('workbook.json'), JSON.stringify({ expected, pages: run.pages }));
};

export const checkH01BusinessAndExplorationPagesReauthorizeTied: Scenario = async (
  { request, page, browser },
  info,
) => {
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
};

export const checkH02OwnerHandoverChangesABoundedResponsibility: Scenario = async (
  { page, request, browser },
  info,
) => {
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
};

export const checkH02DeepCatalogReturnsToPageTwenty: Scenario = async ({ page }) => {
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
};
