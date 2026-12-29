import { sealedRun } from './report-seal';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  type Scenario,
  id,
  post,
  save,
  seed,
  actor,
  sealBlock,
  verifyOperations,
} from './report-dataset-support';

export const checkRT01RT02RT03RT04SealedRunFrozen: Scenario = async ({ page, request }) => {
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
  await expect(panel.getByTestId('schedule-preview')).toContainText(/\d{4}-\d\d-\d\d/);
  await panel
    .getByTestId('schedule-preview')
    .screenshot({ path: test.info().outputPath('calendar.png') });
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
};

export const checkRT05RunningCancellationStaleFencesRetentionAnd: Scenario = async ({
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
      await expect.poll(async () => (await history())[0]?.stage, { timeout: 9000 }).toBe('COMPUTE');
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
};

export const checkRT06IndependentSubscriptionInboxesEnforceRowScope: Scenario = async ({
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
};

export const checkR09PublishRunAsReaderRollBack: Scenario = async ({ page, request, browser }) => {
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
    await panel.getByRole('button', { name: /对比发布信息|Compare releases/ }).click();
    await expect(panel.getByTestId('release-comparison')).toContainText(/v1.*v2/);
    await panel.screenshot({ path: test.info().outputPath('comparison.png') });
    await panel.getByRole('button', { name: /恢复发布|Restore release/ }).click();
    await expect(panel).toContainText('#3');
    await panel.screenshot({ path: test.info().outputPath('rollback.png') });
    expect((await catalog())[0]).toMatchObject({ revision: 1, generation: 3, title: doc.title });
    expect((await (await request.get(draft)).json()).data.version).toBe(2);
    expect(
      (await (await request.get(api)).json()).data.map((r: { revision: number }) => r.revision),
    ).toEqual([1, 2, 1]);
    await panel.getByRole('button', { name: /撤回发布|Withdraw release/ }).click();
    await expect(panel.getByTestId('release-receipt')).toContainText(/无法收回|cannot be recalled/);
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
};

export const checkB01BlankBlockModelDragReorderUndo: Scenario = async ({ page, request }) => {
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
  await editor.getByTestId('canvas-groupedTable').dblclick();
  const title = editor.getByLabel(/画布标题|Canvas title/);
  await title.fill('区域小计');
  await editor.screenshot({ path: test.info().outputPath('inline.png') });
  await title.press('Escape');
  await expect(editor.getByLabel(/区块标题|Block title/)).toHaveValue('区域小计');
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
};

export const checkB02PublishNineBlocksReadSealedChart: Scenario = async ({ page, request }) => {
  await verifyOperations(page, request, false);
};

export const checkR12CompareSealedDonutPrintCopyPDF: Scenario = async ({ page, request }) => {
  await page.context().addInitScript(() => performance.setResourceTimingBufferSize(20000));
  await verifyOperations(page, request, true);
};
