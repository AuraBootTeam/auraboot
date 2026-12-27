import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  preview,
  seed,
  actor,
  budgetQuery,
  exportFixture,
  jobStatus,
  monthlyOrders,
} from './report-dataset-support';

export const checkR07BudgetMatrixExpandsParentKeysAnd: Scenario = async ({ request, page }) => {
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
};

export const checkR07SelfScopeCannotUseAnotherOwner: Scenario = async ({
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
};

export const checkR06StreamingExportChecksAllMillionRows: Scenario = async ({ request }) => {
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
    if (rows[i].seq !== i + 1 || rows[i].amount !== 1) throw new Error('incorrect export row ' + i);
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
};

export const checkR06ExportSourceOverflowNeverProducesA: Scenario = async ({ request }) => {
  const { jobId } = await exportFixture(request, 10001, 10000);
  const url = '/api/report-detail-exports/' + jobId;
  await expect.poll(async () => (await jobStatus(request, url)).state).toBe('FAILED');
  expect((await request.get(url + '/download')).ok()).toBe(false);
  expect((await request.delete(url)).ok()).toBe(true);
};

export const checkR06SubmitADurableExportForThe: Scenario = async ({ request }) => {
  const { jobId } = await exportFixture(request, 1000000);
  console.log('REPORT_RESTART_JOB', jobId);
};

export const checkR06DesignerExportSurvivesRefreshAndInvalidates: Scenario = async ({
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
};

export const checkR06SignedStagingBatchMustMatchAll: Scenario = async ({ request }) => {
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
};

export const checkR06ConcurrentAdmissionsKeepMillionRowArtifacts: Scenario = async ({
  request,
}) => {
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
};

export const checkC05C06R08R16AuthorizedChildAnd: Scenario = async ({ request, page }) => {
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
};

export const checkR15GrowTheMonthlySellerMatrixAnd: Scenario = async ({ page, request }) => {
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
};
